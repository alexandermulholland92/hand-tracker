/**
 * mobile-bridge.js
 * Android and iPhone support (Capacitor). When the page runs inside the Android app this
 * defines window.mobile with the same saveFiles() shape as the desktop bridge
 * (electron/preload.js), writing into Documents/Hand Tracker on the phone, plus
 * share() to hand a saved file to another app (Photos, Drive, email…).
 * In a browser or the desktop app it does nothing.
 *
 *   await mobile.saveFiles({ baseName, files: [{ format, suffix, ext, data: string | Uint8Array | Blob }] })
 *     -> { dir, results: [{ format, ok, path (file URI), size, error? }] }
 *   await mobile.share(path)
 */

(function (global) {
  const cap = global.Capacitor;
  if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return;

  // A plugin, as the app's own bridge has it: Capacitor.Plugins.<name> (registerPlugin belongs
  // to the @capacitor/core package, which this app doesn't load; on a phone it isn't there).
  // null when this app has no such plugin: most are the Android app's alone (the iPhone app
  // has Filesystem, Share, HandBrowser, RigLink, BtLink and RigServer).
  const available = (name) => (typeof cap.isPluginAvailable === "function" ? cap.isPluginAvailable(name) : !!(cap.Plugins && cap.Plugins[name]));
  const plugin = (name) => (!available(name) ? null : typeof cap.registerPlugin === "function" ? cap.registerPlugin(name) : cap.Plugins[name]);
  const Filesystem = plugin("Filesystem");
  const Share = plugin("Share");
  const DIRECTORY = "DOCUMENTS"; // public Documents folder; Android 11+ lets apps write files they create there
  const FOLDER = "Hand Tracker";
  const CHUNK_BYTES = 3 * 1024 * 1024; // binary data crosses the bridge as base64, a few MB at a time (mobile.chunkBytes)

  // Same rules as the desktop exporter: no path characters, no reserved names.
  function sanitize(name) {
    let base = String(name || "")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/^[\s.]+|[\s.]+$/g, "")
      .slice(0, 120);
    if (!base) base = "hand-tracker";
    return base;
  }

  async function exists(path) {
    try {
      await Filesystem.stat({ path, directory: DIRECTORY });
      return true;
    } catch {
      return false;
    }
  }

  // Never overwrite: "clip.mp4" -> "clip (1).mp4" -> ...
  async function uniquePath(base, ext) {
    let candidate = `${FOLDER}/${base}.${ext}`;
    for (let n = 1; await exists(candidate); n++) candidate = `${FOLDER}/${base} (${n}).${ext}`;
    return candidate;
  }

  function toBase64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function writeFile(path, data) {
    if (typeof data === "string") {
      await Filesystem.writeFile({ path, directory: DIRECTORY, data, encoding: "utf8", recursive: true });
      return new Blob([data]).size;
    }
    // Chunked so a long video never has to become one giant base64 string. A Blob (an
    // uncompressed video, made in parts) is read a chunk at a time, never all at once.
    const blob = data instanceof Blob ? data : null;
    const bytes = blob ? null : data instanceof Uint8Array ? data : new Uint8Array(data);
    const size = blob ? blob.size : bytes.length;
    const chunk = api.chunkBytes;
    for (let i = 0; i === 0 || i < size; i += chunk) {
      const piece = blob ? new Uint8Array(await blob.slice(i, i + chunk).arrayBuffer()) : bytes.subarray(i, i + chunk);
      const part = toBase64(piece);
      if (i === 0) await Filesystem.writeFile({ path, directory: DIRECTORY, data: part, recursive: true });
      else await Filesystem.appendFile({ path, directory: DIRECTORY, data: part });
    }
    return size;
  }

  async function saveFiles({ baseName, files }) {
    const base = sanitize(baseName);
    const results = [];
    for (const file of files) {
      try {
        const path = await uniquePath(base + (file.suffix || ""), file.ext);
        const size = await writeFile(path, file.data);
        const { uri } = await Filesystem.getUri({ path, directory: DIRECTORY });
        results.push({ format: file.format, ok: true, path: uri, size });
      } catch (err) {
        results.push({ format: file.format, ok: false, error: (err && err.message) || String(err) });
      }
    }
    return { dir: `Documents/${FOLDER}`, results };
  }

  // Sentry mode's photos and videos deleted from Documents/Hand Tracker: the ones named, or
  // every one there ({ all: true }). Only Sentry's own files (sentry.js names them); with baby: true, the baby
  // monitor's sound clips and videos instead (baby-monitor.js names them).
  const SENTRY_FILE = /^Sentry_[A-Za-z0-9-]{1,80}_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(-video)?( \(\d{1,4}\))?\.(jpg|webm|mp4)$/;
  const BABY_FILE = /^Baby_[A-Za-z0-9-]{1,80}_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d-(sound|video)( \(\d{1,4}\))?\.(wav|webm|mp4)$/;
  async function deleteSentry({ names, all, baby } = {}) {
    const ours = baby === true ? BABY_FILE : SENTRY_FILE;
    let list = [];
    if (all === true) {
      const { files } = await Filesystem.readdir({ path: FOLDER, directory: DIRECTORY }).catch(() => ({ files: [] }));
      list = (files || []).map((f) => (typeof f === "string" ? f : f.name)).filter((n) => ours.test(n));
    } else if (Array.isArray(names)) {
      const plain = (n) => {
        try {
          return decodeURIComponent(n); // a name from a file's address
        } catch {
          return n;
        }
      };
      list = names.filter((n) => typeof n === "string").map(plain).filter((n) => ours.test(n)).slice(0, 200);
    }
    let deleted = 0;
    const failed = [];
    for (const name of list) {
      const path = `${FOLDER}/${name}`;
      try {
        if (!(await exists(path))) continue;
        await Filesystem.deleteFile({ path, directory: DIRECTORY });
        deleted++;
      } catch (err) {
        failed.push(`${name}: ${(err && err.message) || err}`);
      }
    }
    return { deleted, failed };
  }

  async function share(uri) {
    await Share.share({ files: [uri] });
  }

  const fromBase64 = (b64) => {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  };

  // OptiTrack Motive's live stream, like the desktop app's desktop.natnet: the NatNet
  // plugin (NatNetPlugin.java) has the sockets, natnet-parse.js speaks the protocol.
  function createNatNet() {
    const P = global.NatNetParse;
    const NatNet = plugin("NatNet");
    if (!P || !NatNet) return null;
    const statusListeners = new Set(), frameListeners = new Set();
    const emit = (set, value) => {
      for (const cb of set) {
        try {
          cb(value);
        } catch (err) {
          console.error(err);
        }
      }
    };
    let session = null, timer = null, packets = null;

    async function stop() {
      clearInterval(timer);
      timer = null;
      const sub = packets;
      packets = null;
      if (sub) (await sub).remove();
      await NatNet.stop().catch(() => {});
      const was = session;
      session = null;
      if (was) emit(statusListeners, { ...was.lastStatus, state: "stopped" });
      return true;
    }

    async function start(opts = {}) {
      await stop();
      const server = String(opts.server || "127.0.0.1").trim();
      if (!/^[\w.-]+$/.test(server)) throw new Error("That isn't a valid address for Motive's PC.");
      const multicast = opts.multicast !== false;
      const s = new P.Session({
        server, multicast,
        send: (bytes) => NatNet.send({ data: toBase64(bytes) }).catch(() => {}),
        onStatus: (st) => emit(statusListeners, st),
        onFrame: (f) => emit(frameListeners, P.compactFrame(f)),
        onWarning: (warning) => emit(statusListeners, { ...s.lastStatus, warning }),
      });
      session = s;
      s.status({ state: "waiting" });
      packets = NatNet.addListener("packet", ({ data }) => {
        if (session === s) s.handle(fromBase64(data));
      });
      try {
        await NatNet.start({ server, multicast });
      } catch (err) {
        if (session === s) s.status({ state: "stopped", error: (err && err.message) || String(err) });
        return true;
      }
      if (session !== s) return true;
      s.hello();
      timer = setInterval(() => s.hello(), 1000);
      return true;
    }

    async function recordStart() {
      await NatNet.recordStart();
      return true;
    }

    // Every frame since recordStart, read back from the plugin a few MB at a time.
    async function recordStop() {
      const { bytes } = await NatNet.recordStop();
      const all = new Uint8Array(bytes || 0);
      let got = 0;
      while (got < all.length) {
        const { data } = await NatNet.recordRead({ offset: got, length: api.chunkBytes });
        const part = fromBase64(data || "");
        if (!part.length) break;
        all.set(part.subarray(0, all.length - got), got);
        got += part.length;
      }
      const frames = [];
      const dv = new DataView(all.buffer);
      for (let o = 0; session && o + 4 <= got; ) {
        const n = dv.getUint32(o, true);
        const packet = all.subarray(o + 4, o + 4 + n);
        o += 4 + n;
        try {
          frames.push(P.compactFrame(session.readFrame(packet)));
        } catch {
          // a packet this client can't read: already said so live
        }
      }
      return frames;
    }

    return {
      start, stop, recordStart, recordStop,
      onStatus: (cb) => (statusListeners.add(cb), () => statusListeners.delete(cb)),
      onFrame: (cb) => (frameListeners.add(cb), () => frameListeners.delete(cb)),
    };
  }

  // Capture Sessions and Live Rigs (hidden features), like the desktop app's desktop.ops and
  // desktop.fleet: remote-core.js has the logic, the Remote plugin (RemotePlugin.java) makes
  // the web requests (from the app, so no CORS), keeps the sign-in in the Android Keystore,
  // and answers the page's /__ops/<id> (session videos) and /__fleet/<rig>/<camera>.
  function createRemote() {
    const Core = global.RemoteCore;
    const Remote = plugin("Remote");
    if (!Core || !Remote) return {};
    // A fetch-like request; with cookies, the WebView's (a sign-in on the dashboard's page).
    const request = async (url, init = {}, { cookies = false, followRedirects = true } = {}) => {
      const r = await Remote.request({
        url, method: init.method || "GET", headers: init.headers || {}, body: init.body == null ? undefined : String(init.body), cookies, followRedirects,
      });
      const headers = r.headers || {};
      return {
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        headers: { get: (k) => (headers[String(k).toLowerCase()] === undefined ? null : headers[String(k).toLowerCase()]) },
        text: async () => r.body || "",
        json: async () => JSON.parse(r.body || "null"),
      };
    };
    const stored = (key) => ({
      load: () => {
        try {
          return JSON.parse(localStorage.getItem(key)) || {};
        } catch {
          return {};
        }
      },
      save: (value) => {
        try {
          localStorage.setItem(key, JSON.stringify(value));
        } catch {
          // storage full or blocked: kept for this run only
        }
      },
    });

    // ---------- Capture Sessions ----------
    const core = new Core.OpsCore({
      fetch: request,
      config: stored("hand-tracker-capture-ops"),
      secret: {
        seal: async (text) => {
          await Remote.secretSet({ key: "ops-refresh", value: text });
          return "keystore";
        },
        open: async () => (await Remote.secretGet({ key: "ops-refresh" })).value || null,
        clear: () => Remote.secretRemove({ key: "ops-refresh" }),
      },
    });
    const streams = new Map(); // id -> { sessionId, gsPath }
    // A video's signed link ran out while it played: sign a new one.
    Remote.addListener("streamExpired", async ({ id }) => {
      const s = streams.get(id);
      if (!s) return;
      try {
        const url = (await core.sign(s.sessionId, [s.gsPath]))[s.gsPath];
        if (url) await Remote.streamRegister({ id, url });
      } catch {
        // the player gets an error for that part
      }
    });
    const randomId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const ops = {
      status: async () => core.status(),
      configure: (site) => core.configure(site),
      sendCode: (email) => core.sendCode(email),
      verifyCode: (email, code) => core.verifyCode(email, code),
      signInWithPassword: (email, password) => core.signInWithPassword(email, password),
      signOut: async () => core.signOut(),
      // The dashboard's own sign-in page, in a window of its own; then the session it keeps.
      signInWithSite: async () => {
        const site = core.status().site;
        if (!site) throw new Error("Connect to the dashboard first.");
        const { session } = await Remote.signIn({ url: `${site}/`, mode: "supabase" });
        return core.adoptSession(JSON.parse(session || "null"));
      },
      sessions: (query) => core.sessions(query || {}),
      manifest: (sessionId) => core.manifest(String(sessionId)),
      stream: async (sessionId, path) => {
        const gsPath = core.videoPath(String(sessionId), String(path));
        const url = (await core.sign(String(sessionId), [gsPath]))[gsPath];
        if (!url) throw new Error("Couldn't get that video.");
        const id = randomId();
        streams.set(id, { sessionId: String(sessionId), gsPath });
        await Remote.streamRegister({ id, url });
        return { url: `/__ops/${id}` };
      },
      forget: async (url) => {
        const id = String(url || "").split("/__ops/")[1];
        if (!id) return;
        streams.delete(id);
        await Remote.streamForget({ id }).catch(() => {});
      },
    };

    // ---------- Live Rigs ----------
    const fleetCfg = stored("hand-tracker-capture-fleet");
    let fleetSite = fleetCfg.load().site || "";
    let fleetSignedIn = false;
    if (fleetSite) Remote.fleetConfigure({ site: fleetSite }).catch(() => {});
    const fleetState = () => ({ configured: !!fleetSite, site: fleetSite, signedIn: fleetSignedIn });
    // The dashboard's rig list, or null when it doesn't answer as signed in.
    const fleetStatus = async () => {
      if (!fleetSite) throw new Error("Enter the fleet dashboard's address first.");
      const res = await request(`${fleetSite}/api/fleet/status`, { headers: { "Cache-Control": "no-store" } }, { cookies: true, followRedirects: false });
      const type = res.headers.get("content-type") || "";
      const j = res.ok && type.includes("json") ? await res.json().catch(() => null) : null;
      fleetSignedIn = !!(j && Array.isArray(j.devices));
      return fleetSignedIn ? j : null;
    };
    const fleet = {
      status: async () => {
        if (fleetSite) await fleetStatus().catch(() => (fleetSignedIn = false));
        return fleetState();
      },
      configure: async (site) => {
        fleetSite = Core.siteOrigin(site);
        fleetSignedIn = false;
        fleetCfg.save({ site: fleetSite });
        await Remote.fleetConfigure({ site: fleetSite });
        return fleetState();
      },
      signIn: async () => {
        if (!fleetSite) throw new Error("Enter the fleet dashboard's address first.");
        await Remote.signIn({ url: `${fleetSite}/login`, mode: "cookie", checkUrl: `${fleetSite}/api/fleet/status` });
        await fleetStatus().catch(() => {});
        return fleetState();
      },
      signOut: async () => {
        await Remote.clearCookies();
        fleetSignedIn = false;
        return fleetState();
      },
      rigs: async () => {
        const j = await fleetStatus();
        if (!j) throw new Error("Sign in to the fleet dashboard first.");
        return Core.fleetRigs(j);
      },
      // The work rigs' Bluetooth password (rig-ble.js), kept by the app encrypted (the Keystore).
      blePassword: async () => ((await Remote.secretGet({ key: "rig-ble" }).catch(() => ({}))).value || ""),
      setBlePassword: async (password) => {
        const pw = String(password || "");
        if (!pw) await Remote.secretRemove({ key: "rig-ble" });
        else if (pw.length > 128) throw new Error("That's too long for a Bluetooth password.");
        else await Remote.secretSet({ key: "rig-ble", value: pw });
        return !!pw;
      },
      // A work rig's Bluetooth (the app's own: BtLinkPlugin.java), as rig-ble.js uses Web Bluetooth.
      bluetooth: (pick) => {
        const BtLink = plugin("BtLink");
        return BtLink && global.BtLinkClient && global.RigBle ? global.BtLinkClient.capacitorBluetooth(BtLink, { service: global.RigBle.SERVICE, pick }) : null;
      },
      // A rig's recent sessions (as electron/fleet.js sessions()): only read.
      sessions: async (host) => {
        if (!fleetSite) throw new Error("Enter the fleet dashboard's address first.");
        if (!Core.FLEET_HOST_RE.test(String(host || ""))) throw new Error("Which rig?");
        const get = async (p) => {
          const res = await request(`${fleetSite}/proxy/${host}/${p}?days=${Core.FLEET_SESSION_DAYS}`, { headers: { "Cache-Control": "no-store" } }, { cookies: true, followRedirects: false }).catch(() => null);
          if (!res) return null;
          if (res.status === 401 || (res.status >= 300 && res.status < 400)) {
            fleetSignedIn = false;
            throw new Error("Sign in to the fleet dashboard first.");
          }
          return res.ok && (res.headers.get("content-type") || "").includes("json") ? res.json().catch(() => null) : null;
        };
        const [history, local] = await Promise.all([get("api/sessions/history"), get("api/sessions")]);
        if (!Array.isArray(history) && !Array.isArray(local)) throw new Error("The rig didn't say what it has recorded (it may be offline).");
        return Core.fleetSessions(history, local);
      },
    };
    return { ops, fleet };
  }

  // Controlling a PC over Wi-Fi (the desktop app's electron/phone-link.js): mobile.link pairs
  // with the PC from the code it shows (the key is kept in the Android Keystore) and keeps the
  // connection; mobile.pc has the same calls as the desktop app's desktop.pc (hand mouse,
  // keyboard, gesture actions), carried out on that PC. Messages go by UDP (UdpPlugin.java),
  // signed as phone-link-protocol.js says.
  function createLink() {
    const L = global.PhoneLinkProtocol;
    const Udp = plugin("Udp");
    const Remote = plugin("Remote");
    if (!L || !Udp || !Remote) return {};
    const STORE = "hand-tracker-pc-link"; // { port, addresses, name }; the key is in the Keystore
    const statusListeners = new Set(), keyboardListeners = new Set(), toggleListeners = new Set();
    const state = { paired: false, connected: false, pc: "", address: "", error: "" };
    const set = (patch) => {
      Object.assign(state, patch);
      for (const cb of statusListeners) cb({ ...state });
    };
    let pairing = null; // { port, key, addresses, name }
    let peer = null; // { host, session, name }
    let seq = 1;
    let socket = null;
    let connecting = null;
    const pending = new Map(); // seq -> { resolve, reject, timer, tries }

    const save = () => {
      try {
        localStorage.setItem(STORE, JSON.stringify({ port: pairing.port, addresses: pairing.addresses, name: pairing.name || "" }));
      } catch {
        // kept for this run only
      }
    };
    const ready = (async () => {
      try {
        const saved = JSON.parse(localStorage.getItem(STORE) || "null");
        const key = saved && (await Remote.secretGet({ key: "pc-link" })).value;
        if (saved && key) {
          pairing = { ...saved, key };
          set({ paired: true, pc: saved.name || "", address: saved.addresses[0] });
        }
      } catch {
        // nothing paired
      }
    })();

    async function onPacket({ data, host }) {
      if (!pairing) return;
      const msg = await L.decode(pairing.key, fromBase64(data));
      if (!msg || msg.type !== "ack" || !pending.has(msg.seq)) return;
      const p = pending.get(msg.seq);
      pending.delete(msg.seq);
      clearTimeout(p.timer);
      p.resolve({ ...msg.data, host });
    }
    function open() {
      if (!socket) {
        socket = Udp.open().then(() => Udp.addListener("packet", (ev) => onPacket(ev).catch(() => {})));
        socket.catch(() => (socket = null));
      }
      return socket;
    }
    const encode = async (type, data, session) => {
      const s = seq++;
      return { s, data: toBase64(await L.encode(pairing.key, { session: session || L.NO_SESSION, seq: s, type, data })) };
    };
    // An answered message: sent (to each address) every 200 ms until it's answered, 2 s at most.
    async function request(type, data, hosts, session) {
      const msg = await encode(type, data, session);
      return new Promise((resolve, reject) => {
        const p = { resolve, reject, tries: 0 };
        const again = () => {
          if (++p.tries > 10) {
            pending.delete(msg.s);
            reject(new Error("The PC didn't answer"));
            return;
          }
          for (const host of hosts) Udp.send({ data: msg.data, host, port: pairing.port }).catch(() => {});
          p.timer = setTimeout(again, 200);
        };
        pending.set(msg.s, p);
        again();
      });
    }

    const deviceName = () => (/Android [^;]+; ([^;)]+)/.exec(navigator.userAgent) || [])[1] || "Android phone";
    function connect() {
      if (peer) return Promise.resolve(peer);
      if (!connecting) {
        connecting = (async () => {
          await ready;
          if (!pairing) throw new Error("Connect to a PC first: on the PC, open Control your PC and turn on Let a phone control this PC, then scan its code here.");
          await open();
          // (One id for this attempt: its hello is sent to every address, and again until answered.)
          const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
          const a = await request("hello", { name: deviceName(), id }, pairing.addresses).catch(() => {
            throw new Error(`The PC didn't answer at ${pairing.addresses.join(" or ")}. Is Let a phone control this PC on, and is this phone on the same Wi-Fi?`);
          });
          peer = { host: a.host, session: a.session, name: a.name || "" };
          // The address that answered first next time.
          pairing.addresses = [a.host, ...pairing.addresses.filter((x) => x !== a.host)];
          pairing.name = peer.name || pairing.name;
          save();
          set({ connected: true, pc: pairing.name, address: a.host, error: "" });
          return peer;
        })()
          .catch((err) => {
            set({ connected: false, error: err.message });
            throw err;
          })
          .finally(() => (connecting = null));
      }
      return connecting;
    }
    // Answered calls. When the PC stops answering (its link restarted: a new session) this
    // connects again once.
    async function call(type, data) {
      for (let attempt = 0; ; attempt++) {
        const p = await connect();
        try {
          const r = await request(type, data, [p.host], p.session);
          if (!r.ok) throw Object.assign(new Error(r.error || "The PC couldn't do that"), { fromPc: true });
          return r.result;
        } catch (err) {
          if (err.fromPc || attempt > 0) throw err;
          peer = null;
          set({ connected: false });
        }
      }
    }
    // Pointer moves: sent and forgotten (the next one replaces it).
    function move(data) {
      const p = peer;
      if (!p) return void connect().catch(() => {});
      encode("pointer", data, p.session).then((m) => Udp.send({ data: m.data, host: p.host, port: pairing.port })).catch(() => {});
    }
    // Still there? A PC that stops answering is shown as disconnected.
    setInterval(() => {
      const p = peer;
      if (p && !connecting) {
        request("ping", {}, [p.host], p.session).catch(() => {
          if (peer === p) peer = null;
          set({ connected: false, error: "The PC stopped answering." });
        });
      }
    }, 3000);

    const link = {
      status: async () => {
        await ready;
        return { ...state };
      },
      // The text in the PC's QR code (or typed in): pairs, then connects.
      pair: async (text) => {
        const p = L.parsePairing(text);
        await Remote.secretSet({ key: "pc-link", value: p.key });
        pairing = { ...p, name: "" };
        peer = null;
        save();
        set({ paired: true, connected: false, pc: "", address: p.addresses[0], error: "" });
        await connect();
        return { ...state };
      },
      connect: () => connect().then(() => ({ ...state })),
      forget: async () => {
        const p = peer;
        if (p) request("bye", {}, [p.host], p.session).catch(() => {});
        peer = null;
        pairing = null;
        try {
          localStorage.removeItem(STORE);
        } catch {
          // nothing kept
        }
        await Remote.secretRemove({ key: "pc-link" }).catch(() => {});
        set({ paired: false, connected: false, pc: "", address: "", error: "" });
      },
      onStatus: (cb) => (statusListeners.add(cb), () => statusListeners.delete(cb)),
    };

    const pc = {
      start: () => connect().then(() => true),
      pointer: (nx, ny, screen) => move({ nx, ny, screen }),
      button: (which, action) => call("button", { which, action }),
      wheel: (notches) => call("wheel", { notches }),
      key: (combo, action) => call("key", { combo, action }),
      text: (text) => call("text", { text }),
      // A gesture action's web request: from the phone itself (no browser cross-site limits).
      web: async ({ url, method = "GET", body = null } = {}) => {
        let target;
        try {
          target = new URL(String(url));
        } catch {
          throw new Error("That isn't a web address.");
        }
        if (!/^https?:$/.test(target.protocol)) throw new Error("Only http:// and https:// addresses can be called.");
        const m = String(method).toUpperCase();
        if (!["GET", "POST", "PUT"].includes(m)) throw new Error("Unknown request method.");
        const withBody = body !== null && m !== "GET";
        const r = await Remote.request({ url: target.href, method: m, headers: withBody ? { "Content-Type": "application/json" } : {}, body: withBody ? JSON.stringify(body) : undefined });
        return { ok: r.status >= 200 && r.status < 300, status: r.status };
      },
      // The PC's floating keyboard (its keys clicked with the hand mouse).
      setKeyboard: async (show) => {
        const r = await call("keyboard", { show: !!show });
        const shown = !!(r && r.shown);
        for (const cb of keyboardListeners) cb(shown);
        return shown;
      },
      status: () => {},
      onStatus: () => () => {},
      toggleMouse: () => toggleListeners.forEach((cb) => cb()),
      onToggleMouse: (cb) => (toggleListeners.add(cb), () => toggleListeners.delete(cb)),
      onKeyboard: (cb) => (keyboardListeners.add(cb), () => keyboardListeners.delete(cb)),
    };
    return { link, pc };
  }

  // This phone as a Bluetooth mouse and keyboard for an iPhone or iPad (BtHidPlugin.java; the
  // reports are hid-core.js's): the hand mouse, gesture actions and keys work it, with this
  // phone's camera, instead of the paired PC.
  function createBtHid() {
    const Hid = plugin("BtHid");
    if (!Hid || !global.HidCore) return null;
    const H = global.HidCore;
    let state = { state: "off", device: "", message: "" };
    const listeners = new Set();
    const device = H.create({ send: (id, bytes) => Hid.send({ id, data: toBase64(Uint8Array.from(bytes)) }).catch(() => {}) });
    const set = (s) => {
      if (s && s.state === "connected" && state.state !== "connected") device.rehome(); // a new connection: from the corner again
      state = { ...state, ...s };
      for (const cb of listeners) cb({ ...state });
    };
    Hid.addListener("status", set);
    let starting = null;
    return {
      device,
      status: () => ({ ...state }),
      onStatus: (cb) => (listeners.add(cb), () => listeners.delete(cb)),
      start() {
        if (!starting) {
          starting = Hid.start({ map: toBase64(Uint8Array.from(H.REPORT_MAP)) })
            .then((s) => set(s))
            .catch((err) => {
              starting = null;
              set({ state: "error", device: "", message: (err && err.message) || String(err) });
              throw err;
            });
        }
        return starting;
      },
      stop() {
        starting = null;
        try {
          device.release();
        } catch {}
        return Hid.stop().then(set).catch(() => {});
      },
      visible: () => Hid.visible(),
      setScreen: (kind, speed) => device.setScreen(H.screenFor(kind, speed)),
    };
  }
  // The pc object pc-control.js works, to the paired PC or to the iPhone or iPad: the same
  // calls (and setTarget, targetStatus, onTargetStatus) as the computer apps' desktop.pc.
  function withDevice(pc, hid) {
    if (!hid) return pc;
    let target = "computer";
    const toDevice = () => target === "device";
    const listeners = new Set();
    const tell = () => {
      const s = { target, ...hid.status() };
      for (const cb of listeners) cb(s);
    };
    hid.onStatus(tell);
    const via = (name) => async (...args) => {
      if (!toDevice()) return pc[name](...args);
      await hid.start();
      return hid.device[name](...args);
    };
    return {
      ...pc,
      platform: "android",
      start: () => (toDevice() ? hid.start().then(() => true) : pc.start()),
      pointer: (nx, ny, screen) => {
        if (!toDevice()) return pc.pointer(nx, ny, screen);
        if (hid.status().state === "connected") hid.device.pointer(nx, ny);
      },
      button: via("button"),
      wheel: via("wheel"),
      key: via("key"),
      text: via("text"),
      async setTarget({ target: t, screen, speed } = {}) {
        target = t === "device" ? "device" : "computer";
        if (target === "device") {
          hid.setScreen(screen, speed);
          await hid.start().catch(() => {}); // (its status says why not)
        } else await hid.stop();
        return { target, ...hid.status() };
      },
      targetStatus: async () => ({ target, ...hid.status() }),
      onTargetStatus: (cb) => (listeners.add(cb), () => listeners.delete(cb)),
      deviceVisible: () => hid.visible(),
    };
  }

  // On an iPhone or iPad, while the keyboard is up the app's screen (and the hand browser's
  // website) ends at its top (HandBrowser.swift): as a page gets shorter, the box being typed
  // into is scrolled back into view (one low in a panel would otherwise be just below its new
  // bottom edge). Self-contained: it's also put into each website the hand browser opens.
  function keepTypingInView(win) {
    var timer = 0;
    win.addEventListener("resize", function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        var e = win.document.activeElement;
        if (e && (e.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName))) e.scrollIntoView({ block: "nearest", inline: "nearest" });
      }, 60);
    });
  }

  // The iPhone and iPad app's hand mouse (HandBrowserPlugin, ios/App/App/HandBrowser.swift).
  // iOS lets no app tap inside other apps, so it works websites in a browser inside the app,
  // filling the screen with the app in a small window in a corner, with web-pc.js's page
  // pointer added to every page: the same calls as the computer apps' desktop.pc (pointer,
  // button, wheel, key, text) carried out there, and a drag scrolls, as a finger does.
  //   mobile.browser: open(url, aspect), show(app), back(), close(), status(), layout(), onPage(cb)
  function createHandBrowser() {
    const B = plugin("HandBrowser");
    if (!B) return null;
    const pageListeners = new Set();
    B.addListener("page", (s) => pageListeners.forEach((cb) => cb(s)));
    // Every page's pointer: web-pc.js's page pointer, with its look and a way to find an
    // element (for the self-test), made into a script the browser runs on each page.
    const script = () => {
      const make = global.WebPc && global.WebPc._pagePointer;
      if (!make) throw new Error("The hand browser's pointer isn't here.");
      const css = "#handPointer{position:fixed;left:-11px;top:-11px;width:22px;height:22px;border-radius:50%;z-index:2147483647;pointer-events:none;" +
        "border:2px solid #fff;background:rgba(77,171,247,.45);box-shadow:0 0 0 2px rgba(0,0,0,.45);transition:background .1s}#handPointer.down{background:rgba(255,146,43,.85)}";
      return `(function(){if(window.__htPointer)return;var s=document.createElement("style");s.textContent=${JSON.stringify(css)};(document.head||document.documentElement).appendChild(s);
var p=(${make.toString()})({dragScrolls:true});p.where=function(sel){var e=document.querySelector(sel);if(!e)return null;var r=e.getBoundingClientRect();return{x:(r.left+r.width/2)/innerWidth,y:(r.top+r.height/2)/innerHeight};};window.__htPointer=p;
(${keepTypingInView.toString()})(window);})();`;
    };
    const call = (method, ...args) => B.call({ method, args: JSON.stringify(args) }).then((r) => r && r.value);
    // Pointer moves come every frame: only the newest is sent once the last has arrived.
    let moving = false, nextMove = null;
    const flush = () => {
      if (moving || !nextMove) return;
      const [nx, ny] = nextMove;
      nextMove = null;
      moving = true;
      call("pointer", nx, ny)
        .catch(() => {})
        .finally(() => {
          moving = false;
          flush();
        });
    };
    const opened = async () => {
      const s = await B.status();
      if (!s.open) throw new Error("Open a website in the hand browser first.");
      return true;
    };
    const pc = {
      platform: "ios",
      start: opened,
      pointer: (nx, ny) => {
        nextMove = [nx, ny];
        flush();
      },
      button: (which, action) => call("button", which, action),
      wheel: (notches) => call("wheel", notches),
      swipe: (x1, y1, x2, y2, ms) => call("swipe", x1, y1, x2, y2, ms),
      key: (combo, action) => call("key", combo, action),
      text: (text) => call("text", text),
      web: async ({ url, method = "GET", body = null } = {}) => {
        const m = String(method).toUpperCase();
        const res = await fetch(String(url), { method: m, headers: body !== null && m !== "GET" ? { "Content-Type": "application/json" } : undefined, body: body !== null && m !== "GET" ? JSON.stringify(body) : undefined });
        return { ok: res.ok, status: res.status };
      },
      setKeyboard: async () => {
        throw new Error("On an iPhone, tap a box on the page (with the hand mouse or a finger) and type with its own keyboard, or with a gesture action's Type text.");
      },
      status: () => {},
      onStatus: () => () => {},
      toggleMouse: () => {},
      onToggleMouse: () => () => {},
      onKeyboard: () => () => {},
    };
    const browser = {
      open: (url, aspect) => B.open({ url, aspect, script: script() }),
      show: (app) => B.show({ app: !!app }),
      layout: () => B.layout(),
      keyboardTest: (height) => B.keyboardTest({ height }), // (the self-test only)
      back: () => B.back(),
      close: () => B.close(),
      status: () => B.status(),
      where: (selector) => call("where", selector),
      onPage: (cb) => (pageListeners.add(cb), () => pageListeners.delete(cb)),
    };
    return { pc, browser };
  }

  // Controlling the phone itself with your hand (PhoneControlPlugin.java): the pointer over
  // every app and the hand mouse's taps, swipes and keys, while Hand Tracker is in the background.
  function createPhoneControl() {
    const PhoneControl = plugin("PhoneControl");
    if (!PhoneControl) return null;
    const stopped = new Set();
    PhoneControl.addListener("stopped", () => stopped.forEach((cb) => cb()));
    return {
      status: () => PhoneControl.status(),
      openOverlaySettings: () => PhoneControl.openOverlaySettings(),
      openAccessibilitySettings: () => PhoneControl.openAccessibilitySettings(),
      openAppInfo: () => PhoneControl.openAppInfo(),
      start: (settings) => PhoneControl.start({ settings: JSON.stringify(settings || {}) }),
      stop: () => PhoneControl.stop(),
      mirror: (on) => PhoneControl.mirror({ on }), // (its window's picture, while it runs)
      onStopped: (cb) => (stopped.add(cb), () => stopped.delete(cb)),
    };
  }

  // Remote recording on the phone itself (the desktop app's desktop.remote, same shape): while
  // it's on, the PC's Hand Tracker (or any browser) starts and stops motion capture with this
  // phone's camera. The RigServer plugin (RigServerPlugin.java) is the web server; its key is
  // kept in the Android Keystore; remote-record-ui.js carries out what it's asked.
  function createRigServer() {
    const Rig = plugin("RigServer");
    // The key, kept: in the Android app's Keystore (Remote), the iPhone app's Keychain (RigServer.swift's own).
    const Secrets = plugin("Remote") || Rig;
    if (!Rig) return null;
    const listeners = { status: new Set(), wantPreviews: new Set(), command: new Set(), wantListen: new Set(), talk: new Set() };
    for (const name of Object.keys(listeners)) {
      Rig.addListener(name, (data) => {
        for (const cb of listeners[name]) {
          try {
            cb(data);
          } catch (err) {
            console.error(err);
          }
        }
      });
    }
    const on = (name) => (cb) => (listeners[name].add(cb), () => listeners[name].delete(cb));
    const newKey = () => toBase64(crypto.getRandomValues(new Uint8Array(16))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    async function key(fresh) {
      let k = fresh ? null : (await Secrets.secretGet({ key: "remote-rig" }).catch(() => ({}))).value;
      if (!k) {
        k = newKey();
        await Secrets.secretSet({ key: "remote-rig", value: k });
      }
      return k;
    }
    const bytes64 = (b) => toBase64(b instanceof Uint8Array ? b : new Uint8Array(b));
    return {
      status: () => Rig.status(),
      start: async () => Rig.start({ key: await key(false) }),
      stop: () => Rig.stop(),
      newKey: async () => Rig.setKey({ key: await key(true) }),
      settings: async () => ({ standby: false, phone: true, folder: `Documents/${FOLDER}`, autostart: { available: false, on: false } }),
      // Over Bluetooth Low Energy too (BtRigLink.java; RigBluetooth.swift), with a Bluetooth password set here.
      bluetooth: () => Rig.bluetooth(),
      setBluetoothPassword: (password) => Rig.setBluetoothPassword({ password }),
      onBluetooth: (cb) => {
        const h = Rig.addListener("bluetooth", cb);
        return () => Promise.resolve(h).then((x) => x && x.remove && x.remove());
      },
      setAutostart: async () => false,
      // Restart the app, on a phone: its page loaded again inside the app (the app itself isn't
      // closed: ending an Android app's process leaves its accessibility service, the hand mouse's,
      // switched on but not running until the app is installed again; OnePlus, 2026-11-13). Remote
      // recording comes back on as the page opens; the cameras stay off.
      system: async () => ({ restartApp: "yes" }),
      restartApp: async () => {
        setTimeout(() => location.reload(), 1200); // (after the answer has gone)
        return { ok: true, message: "Restarting the app… This page reconnects when it's back." };
      },
      // The room left in Documents, the battery and its temperature: { free, total, battery: {
      // level, charging, hoursToFull?, currentUa?, chargeUah? } | null, temperature?: { c, of:
      // "battery", overheat } (Android) | { state } (iPhone) } (null from an app from before it).
      storage: () => Rig.storage().catch(() => null),
      chooseFolder: async () => `Documents/${FOLDER}`,
      saveTake: ({ baseName, files }) => saveFiles({ baseName, files }),
      deleteSentry,
      onStatus: on("status"),
      setState: (state) => Rig.setState({ state: JSON.stringify(state) }).catch(() => {}),
      // Recording or saving a take, for Cluster on the same phone (it doesn't update the apps
      // meanwhile: AppStateProvider.java). Android only: elsewhere, and in an app from before it,
      // there's nothing to tell.
      setBusy: (busy) => (typeof Rig.setBusy === "function" ? Promise.resolve(Rig.setBusy({ busy: !!busy })).catch(() => {}) : Promise.resolve()),
      sendPreviews: (list) => {
        for (const p of list) Rig.setPreview({ i: p.i, jpeg: bytes64(p.jpeg) }).catch(() => {});
      },
      onWantPreviews: on("wantPreviews"),
      onCommand: on("command"),
      // The baby monitor's sound, live (baby-monitor.js): a tenth of a second of 16 kHz PCM at a time while someone
      // listens (RigServer's /api/listen; onWant says when); and its screen dimmed while it listens (dim).
      listen: {
        write: (bytes) => (typeof Rig.listenChunk === "function" ? Promise.resolve(Rig.listenChunk({ pcm: bytes64(bytes) })).catch(() => {}) : null),
        onWant: on("wantListen"),
      },
      // Someone talking to the baby (RigServer's /api/talk): { seq, data: base64 16 kHz µ-law } a quarter of a second
      // at a time, then { stop: true }, for baby-monitor.js to play.
      talk: {
        onChunk: (cb) => on("talk")((d) => cb(d && d.stop ? { stop: true } : { seq: d && d.seq, data: d && d.ulaw })),
      },
      dim: (dimmed) => (typeof Rig.dim === "function" ? Promise.resolve(Rig.dim({ on: !!dimmed })).catch(() => {}) : Promise.resolve()),
      result: (id, result) => Rig.result({ id, result: JSON.stringify(result || {}) }).catch(() => {}),
    };
  }

  // A file from the web as bytes, by the app's own request (Capacitor's, which both apps have): a
  // page can't fetch some sites' files itself (GitHub's release files don't allow it). Sentry's
  // second look's model, say (second-look.js).
  async function fetchBytes(url) {
    const http = plugin("CapacitorHttp");
    if (!http) throw Object.assign(new Error("this app can't download it"), { final: true });
    const res = await http.request({ url, method: "GET", responseType: "arraybuffer", connectTimeout: 30000, readTimeout: 120000 });
    if (!(res.status >= 200 && res.status < 300)) throw Object.assign(new Error(`its download failed (${res.status})`), { status: res.status }); // (its status: sentry-models.js's patiently)
    return fromBase64(typeof res.data === "string" ? res.data : "");
  }

  // An alert to Home Assistant's webhook (sentry.js's homeAssistant; the user, 2026-11-26): its words as JSON, by the
  // app's own request. (A phone doesn't serve its files, so there are no links to its photos and clips.)
  async function haWebhook({ url, payload } = {}) {
    const http = plugin("CapacitorHttp");
    if (!http) throw new Error("this app can't reach Home Assistant");
    if (!/^https?:\/\/[^\s/?#]+\/api\/webhook\/[A-Za-z0-9_-]{1,200}$/i.test(String(url || ""))) throw new Error("That isn't a Home Assistant webhook's address.");
    const res = await http.request({ url, method: "POST", headers: { "Content-Type": "application/json" }, data: { source: "hand_tracker", ...(payload || {}) }, connectTimeout: 10000, readTimeout: 10000 });
    return { ok: res.status >= 200 && res.status < 300, status: res.status };
  }

  const api = { platform: cap.getPlatform(), saveFiles, share, fetchBytes, chunkBytes: CHUNK_BYTES, sentry: { homeAssistant: haWebhook } };
  api.remote = createRigServer();
  api.natnet = createNatNet();
  Object.assign(api, createRemote(), createLink());
  if (api.pc) api.pc = withDevice(api.pc, createBtHid());
  else Object.assign(api, createHandBrowser() || {}); // the iPhone app
  if (api.platform === "ios") keepTypingInView(global);
  api.phoneControl = createPhoneControl();
  // Saving many results "into one folder" (the desktop app's chooseFolder / saveFilesTo):
  // on the phone that's always Documents/Hand Tracker.
  api.chooseFolder = async () => ({ token: "documents", dir: `Documents/${FOLDER}` });
  api.saveFilesTo = (token, job) => saveFiles(job);
  global.mobile = api;
})(window);
