/**
 * cluster-call-page.js — Cluster Call's page (cluster-call.html): your own devices on Tailscale, and calls between them.
 * A call's pictures and sound go straight between the two apps (WebRTC, over Tailscale: no server in between,
 * nothing looked up outside); its offer, answer and hang up go through each app's own service
 * (electron/cluster-call.js), as "signals".
 *
 *   calling: offer (this app's description, every address it can be reached at in it) -> the other app rings ->
 *            answer (its description) | decline | busy (already in a call); cancel (given up before an answer);
 *   in a call: hangup; state (muted, camera off), also over the call's own data channel.
 *   outside Tailscale, also: accept (answered, said at once, before this side's description is ready: the caller stops
 *   ringing and waits for it, its addresses from Cloudflare taking a few seconds to gather).
 *
 * Only a device that answers rings out (45 s); a call that isn't answered in that time is given up.
 *
 * On hand-tracker.com (the user, 2026-11-27: "can you add integrations to the website for cluster and cluster call?"):
 * the page goes through one of your devices with Use from hand-tracker.com on (electron/cluster-call.js: its own HTTPS
 * address on Tailscale), which lists your devices for it, passes its signals on, and keeps the ones for it until it
 * asks (webHost below). Which device: the link that switch shows (#via=<its address>), remembered; or typed in. It
 * rings only while it's open. A browser page is called through the device it's on: its device list entry names it
 * (to), and so does each signal to it.
 *
 * Outside Tailscale (the user, 2026-11-29: "Can you make cluster call work with a device outside the tailscale
 * network?"; cluster-call-outside.js, cloudflare/call/home.js): through the meeting point on hand-tracker.com —
 *   guests: someone you invited with a link (kept until you remove it) calls you from any browser or their own Cluster
 *     Call: a "knock", which rings each of your devices with Ring for guests on; the first to answer sends the call
 *     (its offer), the others stop ringing. You can call a guest while their link page (or app) is open.
 *   your own devices without Tailscale: paired once with a pairing link, then they call and are called as any other.
 *   (people with Tailscale of their own: calls straight over Tailscale, to the devices you share with them.)
 * Each outside call's addresses include Cloudflare's relay (its TURN credentials asked for that call), and a call to a
 * guest leaves this device's own network addresses out of what it sends.
 * Sound (the user, 2026-12-27): a volume for what you hear and one for your microphone; the microphone, the speaker or
 * headset, and this computer's own sound, chosen in a call.
 * window.__clusterCall: what the checks look at.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const device = Number(params.get("device")) || 0; // (which simulated device this page is, in the checks)
  // Cluster's Call tab (the user, 2026-11-29: "put a call tab in cluster", all of Cluster Call in it): this page in a
  // frame of Cluster's own page, using that app's bridge (a frame has none of its own) and telling Cluster's page when a
  // call rings, so it shows the tab.
  const up = (() => {
    try {
      return window.parent !== window && window.parent.location.origin === location.origin ? window.parent : null;
    } catch {
      return null;
    }
  })();
  const inCluster = params.get("in") === "cluster" && !!up;
  if (inCluster) document.documentElement.classList.add("embedded");
  // (Hand Tracker's own Cluster Call page on a phone, opened at the top of its page in place of it: a way back, as the
  // Recording Converter has)
  if (params.get("in") === "hand-tracker" && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
    const back = document.createElement("a");
    back.href = "index.html";
    back.textContent = "← Back to tracker";
    back.className = "back-link";
    document.querySelector("header").before(back);
  }
  const desktop = (window.desktop && window.desktop.call) || (inCluster && up.desktop && up.desktop.call) || null;
  // (on a phone: the app's own plugin, ClusterCallPlugin.java; an iPhone's, ClusterCallPlugin.swift)
  const cap = (inCluster && up.Capacitor) || window.Capacitor;
  const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const phone = !desktop && native && cap.Plugins && cap.Plugins.ClusterCall;
  const platform = native && cap.getPlatform ? cap.getPlatform() : "";
  const OUT = window.ClusterCallOutside || null;
  // (on hand-tracker.com: through one of your devices; none known yet, its address asked for: askForDevice())
  const VIA_KEY = "clusterCall.via";
  const onWebsite = !desktop && !native && /^https?:$/.test(location.protocol);
  // (an invite link or a pairing link opened: the page is a guest's, or pairs this browser; its secret out of the
  // address bar at once, kept in this browser instead)
  const openedLink = OUT ? OUT.parse(location.hash) : null;
  function viaDevice() {
    let via = "";
    const m = /(?:^#|&)via=([^&]+)/.exec(location.hash);
    try {
      via = m ? decodeURIComponent(m[1]) : localStorage.getItem(VIA_KEY) || "";
    } catch {}
    via = via.trim().replace(/^https:\/\//i, "").replace(/\/+$/, "");
    if (!/^[A-Za-z0-9.-]{1,200}(:\d{1,5})?$/.test(via)) return "";
    if (!/:\d+$/.test(via)) via += ":47865"; // (typed without its port)
    try {
      localStorage.setItem(VIA_KEY, via);
    } catch {}
    return via;
  }
  const via = onWebsite && !openedLink ? viaDevice() : "";
  // (the website with no device of yours to go through: only calls through hand-tracker.com, as a guest or a device paired)
  const outsideOnly = onWebsite && !via && !!OUT;
  const host = desktop
    ? {
        hello: () => desktop.hello(device),
        devices: () => desktop.devices(device),
        send: (address, signal) => desktop.send(device, address, signal),
        settings: (change) => desktop.settings(change),
        onSignal: (cb) => desktop.onSignal(cb),
        onShown: (cb) => desktop.onShown(cb),
        rig: (what) => (desktop.rig ? desktop.rig(device, what) : null),
        pull: (address, call, after) => (desktop.pull ? desktop.pull(device, address, call, after) : null),
        // (its app keeps this computer's calls while one goes on here: Cluster Call and Cluster both on it)
        inCall: (on) => (desktop.inCall ? desktop.inCall(device, on) : null),
        onHost: (cb) => (desktop.onHost ? desktop.onHost(cb) : null),
        showOther: () => (desktop.showOther ? desktop.showOther() : null),
      }
    : phone
      ? {
          hello: () => phone.hello(),
          devices: async () => ((await phone.devices()) || {}).devices || [],
          send: (address, signal) => phone.send({ address, signal }),
          settings: (change) => phone.settings(change || {}),
          onSignal: (cb) => phone.addListener("signal", cb),
          onShown: (cb) => phone.addListener("shown", (e) => cb(!!(e && e.on))),
          rig: async () => null, // (no Hand Tracker cameras on a phone)
          inCall: (on) => phone.inCall({ on }),
          pull: (address, call, after) => phone.pull({ address, call, after }),
          homeAsk: (address) => phone.home({ address }),
          homeTell: (address, home) => phone.home({ address, home }),
          // (Android: Cluster Call's own app, Cluster and Hand Tracker on one phone, one of them taking its calls)
          onHost: (cb) => phone.addListener("host", cb),
          showOther: () => (platform === "android" ? phone.showOther() : null),
        }
      : via
        ? webHost(`https://${via}`)
        : outsideOnly
          ? outsideOnlyHost()
          : null;

  // The page on hand-tracker.com, through that device: its id (kept in this browser), its signals picked up as they come.
  function webHost(base) {
    let id = "";
    try {
      id = localStorage.getItem("clusterCall.client") || "";
    } catch {}
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
      try {
        localStorage.setItem("clusterCall.client", id);
      } catch {}
    }
    const ask = async (method, path, body) => {
      const r = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}client=${id}`, {
        method, cache: "no-store", credentials: "omit",
        headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `It answered ${r.status}.`);
      return j;
    };
    const listeners = [];
    let seq = 0, polling = false;
    async function poll() {
      if (polling) return;
      polling = true;
      for (;;) {
        try {
          const r = await ask("GET", `/vc/web/inbox?after=${seq}`);
          seq = Number(r.seq) || seq;
          for (const sig of r.signals || []) for (const cb of listeners) cb(sig);
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
          await ask("GET", "/vc/web/hello").catch(() => {}); // (the device started again, say: hello again)
        }
      }
    }
    return {
      web: true,
      base,
      hello: async () => {
        const h = await ask("GET", "/vc/web/hello");
        poll();
        return { me: h.me, home: h.home, settings: { canRingWhenClosed: false }, shown: !document.hidden };
      },
      devices: async () => (await ask("GET", "/vc/web/devices")).devices || [],
      send: (address, signal) => ask("POST", "/vc/web/send", { address, signal }).catch((e) => ({ ok: false, error: e.message })),
      settings: async () => ({ canRingWhenClosed: false }),
      onSignal: (cb) => listeners.push(cb),
      onShown: (cb) => document.addEventListener("visibilitychange", () => cb(!document.hidden)),
      rig: async () => null,
    };
  }

  // The website with none of your Tailscale devices to go through: calls through hand-tracker.com only (outside, below).
  function outsideOnlyHost() {
    return {
      outsideOnly: true,
      hello: async () => ({ me: null, settings: { canRingWhenClosed: false }, shown: !document.hidden }),
      devices: async () => [],
      send: async () => ({ ok: false, error: "That device can't be reached from here." }),
      settings: async () => ({ canRingWhenClosed: false }),
      onSignal: () => {},
      onShown: (cb) => document.addEventListener("visibilitychange", () => cb(!document.hidden)),
      rig: async () => null,
    };
  }

  let shown = false; // (the window in view: told by the app; until then, a camera stays closed)
  // (in Cluster: whether its Call tab is the one showing, told by its page; a camera opens only while it is)
  let tabShown = !inCluster;
  let reloadWhenIdle = false; // (this app's calls taken by the other app, or given back: started again once idle)
  function toCluster() {
    if (!inCluster) return;
    try {
      up.postMessage({ clusterCall: "mode", mode: state.mode }, "*");
    } catch {}
  }
  if (inCluster) {
    window.addEventListener("message", (e) => {
      if (e.source !== up || !e.data || typeof e.data !== "object" || !("clusterCallTab" in e.data)) return;
      tabShown = !!e.data.clusterCallTab;
      if (state.mode === "idle") showPreview();
    });
  }
  const RING_MS = Number(params.get("ringMs")) || 45000;
  const NAMES = { windows: "Windows", linux: "Linux", macos: "Mac", android: "Android", ios: "iPhone", win32: "Windows", darwin: "Mac", guest: "Guest" };

  let me = null;
  let list = [];
  let state = { mode: "idle" }; // idle | calling | ringing | in-call
  let call = null; // { id, peer: { address, name, to?, outside?, pull? }, pc, dc, offer?, timer, started, remoteState, knock? }
  let local = null; // this app's camera and microphone while in a call (or showing its preview)
  let muted = false, cameraOff = false;
  // Zoom, and how sharp each picture is (below): the steps your camera's zoom goes in, the most bits a second each picture
  // may take (the connection's own estimate decides below that), your picture's Sharp / Smooth (remembered: Sharp to
  // start), your camera's zoom in this call, your view of theirs.
  const ZOOM_STEPS = [1, 1.5, 2, 3, 4];
  const MAX_BITRATE = { sharp: 6000000, smooth: 4000000 };
  let sendPref = (() => {
    try {
      return localStorage.getItem("clusterCall.send") === "smooth" ? "smooth" : "sharp";
    } catch {
      return "sharp";
    }
  })();
  let sendMode = sendPref;
  // Each picture's bitrate at most, in Mb/s (the user, 2026-11-30: "is there a way to change the bitrate to adjust
  // quality?", a slider for each picture, 0.5 to 10, with Automatic): null is Automatic (Sharp's or Smooth's own most).
  // Yours remembered on this device; the other side's ask for yours, that call only.
  const RATE_MIN = 0.5, RATE_MAX = 10;
  const cleanRate = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.max(RATE_MIN, Math.min(RATE_MAX, Math.round(Number(v) * 2) / 2)));
  let ratePref = (() => {
    try {
      return cleanRate(localStorage.getItem("clusterCall.rate"));
    } catch {
      return null;
    }
  })();
  let sendRate = ratePref;
  const mine = { level: 1, by: "", crop: null };
  const view = { s: 1, x: 0, y: 0 };

  const note = (text, err = false) => {
    $("note").textContent = text || "";
    $("note").className = "note" + (err ? " err" : "");
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

  // ---------- Outside Tailscale: the meeting point on hand-tracker.com (cluster-call-outside.js) ----------
  // A computer's app and an Android phone's keep their connections themselves (electron/cluster-call.js,
  // ClusterCallService.java), so a guest's call rings with the window closed; an iPhone's (which rings only while open)
  // and the website's are this page's own (a Manager here, what it keeps in this browser's storage).
  let outside = null;
  let outsideStatus = null;
  const outsideListeners = [];
  const isOutside = (address) => /^o:/.test(String(address || ""));
  function meetUrl() {
    const m = params.get("meet");
    if (m && /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^wss?:\/\//.test(m)) return m; // (the checks' stand-in)
    if (onWebsite && location.protocol === "https:") return `wss://${location.host}/call/ws`; // (a preview of the site has its own)
    return OUT ? OUT.URL_DEFAULT : "";
  }
  function nativeOutside(api) {
    const o = {
      native: true,
      status: () => outsideStatus,
      do: (action, args) => api.call(action, args || {}),
      // (a phone's plugin answers with an object: the servers in it)
      ice: async (address, callId) => {
        const r = await api.call("ice", { address, call: callId });
        return Array.isArray(r) ? r : r && Array.isArray(r.servers) ? r.servers : [];
      },
      onChange: (cb) => outsideListeners.push(cb),
    };
    api.onChange((st) => {
      outsideStatus = st;
      for (const cb of outsideListeners) cb(st);
    });
    return o;
  }
  function pageOutside() {
    const KEY = `clusterCall.outside${device ? `.${device}` : ""}`;
    const store = {
      get: () => {
        try {
          return JSON.parse(localStorage.getItem(KEY) || "null") || {};
        } catch {
          return {};
        }
      },
      set: (s) => {
        try {
          localStorage.setItem(KEY, JSON.stringify(s));
        } catch {}
      },
    };
    const mgr = new OUT.Manager({
      url: meetUrl(),
      store,
      me: () => ({ name: (me && me.name) || browserName(), os: platform || "web" }),
      onSignal: (s) => onSignal(s).catch(() => {}),
      onChange: (st) => {
        outsideStatus = st;
        for (const cb of outsideListeners) cb(st);
      },
    });
    return {
      native: false,
      mgr,
      start: () => mgr.start(),
      status: () => outsideStatus || mgr.status(),
      do: (action, args) => (action === "setup" ? pageSetup(mgr) : action === "status" ? Promise.resolve(mgr.status()) : mgr.do(action, args || {})),
      ice: (address, callId) => mgr.ice(address, callId),
      send: (address, signal) => mgr.send(address, signal),
      onChange: (cb) => outsideListeners.push(cb),
    };
  }
  // An iPhone, one of your devices on Tailscale, setting up calls from outside: your home from one of your computers (or
  // told by one already: hello's outside.home), or a new one, told to your computers.
  async function pageSetup(mgr) {
    const st = mgr.status();
    if (st.mode === "member") return { ok: true };
    if (!host.homeAsk) return { error: "Not here." };
    const computers = list.filter((d) => d.app && d.online && !d.to && !d.outside && !/^(android|ios|web)$/i.test(String(d.os)));
    for (const d of computers) {
      const r = await host.homeAsk(d.address).catch(() => null);
      if (r && r.home && r.home.id && r.home.key) return mgr.do("home", { id: r.home.id, key: r.home.key });
    }
    const made = OUT.newHome();
    await mgr.do("home", { ...made, create: true });
    for (const d of computers) await host.homeTell(d.address, made).catch(() => null);
    return { ok: true };
  }
  function browserName() {
    const ua = navigator.userAgent || "";
    const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
    const o = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone" : /Mac OS X/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux" : "";
    return o ? `${b} on ${o}` : b;
  }
  // (a signal to an outside device: through the app's own connection, or this page's)
  const sendOut = (address, signal) => (outside && !outside.native ? outside.send(address, signal) : host.send(address, signal));

  // ---------- Camera and microphone ----------
  const chosen = { camera: localStorage.getItem("vc.camera") || "", mic: localStorage.getItem("vc.mic") || "" };

  // The cameras and microphones here. A camera just let go of can be missing from the list for a moment: a look that
  // finds none is tried again, and until one is plugged in or out (changed) the cameras last listed are kept.
  let lastWebcams = [], lastMics = [];
  function fill(sel, items, none, value) {
    sel.innerHTML = "";
    for (const [v, label] of none ? [...items, ["none", none]] : items) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = label;
      sel.appendChild(o);
    }
    sel.value = [...sel.options].some((o) => o.value === value) ? value : sel.options[0] ? sel.options[0].value : "none";
  }
  const micsIn = (all) => all.filter((d) => d.kind === "audioinput" && d.deviceId !== "communications").map((d, i) => [d.deviceId, d.label || `Microphone ${i + 1}`]);
  async function fillDevices(changed = false) {
    let all = [];
    for (let i = 0; i < 3; i++) {
      try {
        all = await navigator.mediaDevices.enumerateDevices();
      } catch {}
      if (all.some((d) => d.kind === "videoinput")) break;
      await sleep(400);
    }
    let webcams = all.filter((d) => d.kind === "videoinput").map((d, i) => [d.deviceId, (window.Glasses && Glasses.cameraName(d.label)) || d.label || `Camera ${i + 1}`]);
    let mics = micsIn(all);
    if (!changed && !webcams.length) webcams = lastWebcams;
    if (!changed && !mics.length) mics = lastMics;
    [lastWebcams, lastMics] = [webcams, mics];
    // (Hand Tracker's cameras on this device too: an OAK, a Kinect, a PS4 camera, as "rig:<its number>")
    let rigCams = [];
    try {
      rigCams = (host && (await host.rig({ do: "list" }))) || [];
    } catch {}
    rigCount = rigCams.length;
    // (Default camera, first: this device's own camera when a call starts, else Hand Tracker's first: see openMedia)
    const cams = [["", "Default camera"], ...webcams, ...rigCams.map((c) => [`rig:${c.index}`, `${c.role || c.name} (Hand Tracker)`])];
    fill($("camera"), cams, "No camera", chosen.camera);
    fillSound(mics, all);
    fill($("callCamera"), cams, "No camera", $("camera").value);
  }
  let rigCount = 0;

  let rigUsed = false; // (this call started Hand Tracker's cameras: let go of after it)

  // One of Hand Tracker's cameras as a camera of this page's own: its pictures (asked for one after another) drawn
  // into a canvas, whose own video is what the call sends.
  async function rigTrack(index) {
    const r = await host.rig({ do: "start" });
    if (!r || !r.ok) throw new Error((r && r.message) || "Hand Tracker's cameras didn't start.");
    rigUsed = true;
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const g = canvas.getContext("2d");
    g.fillStyle = "#000";
    g.fillRect(0, 0, canvas.width, canvas.height);
    const track = canvas.captureStream(30).getVideoTracks()[0];
    (async () => {
      let after = -1;
      while (track.readyState === "live") {
        let f = null;
        try {
          f = await host.rig({ do: "frame", camera: index, after: after >= 0 ? after : undefined });
        } catch {}
        if (track.readyState !== "live") break;
        if (!f || !f.data) {
          await sleep(150); // (the camera starting, or no newer picture yet)
          continue;
        }
        after = f.seq;
        try {
          const bmp = await createImageBitmap(new Blob([f.data], { type: "image/jpeg" }));
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          g.drawImage(bmp, 0, 0);
          bmp.close();
        } catch {}
      }
    })();
    return track;
  }

  async function openMedia({ camera = $("camera").value, mic = $("mic").value, preview = false } = {}) {
    if (/^rig:\d+$/.test(camera)) {
      const video = await rigTrack(Number(camera.slice(4)));
      const sound = mic === "none" ? null : await openMedia({ camera: "none", mic }).catch(() => null);
      return new MediaStream([video, ...(sound ? sound.getAudioTracks() : [])]);
    }
    // Default camera: this device's own (whichever the system gives, however the list looks just now); none here, then
    // Hand Tracker's first (a Pi with only an OAK, say).
    if (camera === "" && rigCount > 0) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
        const sound = mic === "none" ? null : await openMedia({ camera: "none", mic }).catch(() => null);
        return new MediaStream([...s.getVideoTracks(), ...(sound ? sound.getAudioTracks() : [])]);
      } catch (e) {
        if (preview) throw e; // (Hand Tracker's cameras aren't started for a preview)
        return openMedia({ camera: "rig:0", mic });
      }
    }
    // (the chosen ones by name, "exact": Chromium gave the default one for an "ideal" one, so the lists did nothing)
    const want = {
      video: camera === "none" ? false : { deviceId: camera ? { exact: camera } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      audio: mic === "none" ? false : { deviceId: mic ? { exact: mic } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    };
    if (!want.video && !want.audio) return new MediaStream();
    try {
      return await navigator.mediaDevices.getUserMedia(want);
    } catch (first) {
      // (a camera just let go of may need a moment: once more, then the call goes on with sound only; or, the
      // microphone not allowed here, with the picture only)
      await new Promise((r) => setTimeout(r, 600));
      // (a chosen one that isn't plugged in any more: this device's own in its place)
      const here = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      for (const w of [want.video, want.audio]) if (w && w.deviceId && !here.some((d) => d.deviceId === w.deviceId.exact)) delete w.deviceId;
      try {
        return await navigator.mediaDevices.getUserMedia(want);
      } catch (e) {
        if (want.video && want.audio) {
          try {
            const s = await navigator.mediaDevices.getUserMedia({ audio: want.audio });
            note(`The camera couldn't be opened (${e.message}): sound only.`, true);
            return s;
          } catch (noSound) {
            const s = await navigator.mediaDevices.getUserMedia({ video: want.video });
            note(`The microphone couldn't be opened (${noSound.message}): the call goes on without your sound.`, true);
            return s;
          }
        }
        throw e;
      }
    }
  }

  // Safari (on a Mac, and every browser on an iPhone, the iPhone's app too) asks the person for the camera and
  // microphone only while a button's being pressed: asked a moment later, after the call's other waits, it turns the
  // request down ("not allowed by the user agent or the platform in the current context": a guest's call from an
  // iPhone, 2026-11-29). There they're asked for at once, as the button's pressed; the preview's camera let go of after.
  const ASK_AT_ONCE = /AppleWebKit/.test(navigator.userAgent) && !/(Chrome|Chromium|Edg|OPR)\//.test(navigator.userAgent);
  function mediaAtOnce() {
    if (!ASK_AT_ONCE) return null;
    const p = openMedia();
    p.catch(() => {});
    return p;
  }
  // (a call given up before its camera and microphone came: let go of once they do)
  const letGo = (early) => early && early.then(stopMedia, () => {});

  function stopMedia(stream) {
    if (stream) for (const t of stream.getTracks()) t.stop();
  }

  // The chosen camera's picture beside your devices: only while the window is in view and no call is going on (a
  // window hidden in the background, waiting for calls, never has a camera open).
  let previewStream = null, previewTurn = 0, previewOpening = Promise.resolve();
  function showPreview() {
    const turn = ++previewTurn;
    stopMedia(previewStream);
    previewStream = null;
    const cam = $("camera").value;
    const rig = /^rig:/.test(cam); // (Hand Tracker's cameras aren't started just for this: in a call only)
    $("previewOff").hidden = cam !== "none" && !rig;
    $("previewOff").textContent = rig ? "Hand Tracker's camera: its picture in a call" : "Camera off";
    if (cam === "none" || rig || state.mode !== "idle" || !shown || !tabShown) {
      $("preview").srcObject = null;
      return previewOpening;
    }
    previewOpening = (async () => {
      try {
        const s = await openMedia({ camera: cam, mic: "none", preview: true });
        // (a call started, or the window hidden, while it opened: let go at once)
        if (turn !== previewTurn || state.mode !== "idle" || !shown || !tabShown) return stopMedia(s);
        previewStream = s;
        $("preview").srcObject = s;
      } catch (e) {
        if (turn !== previewTurn) return;
        $("previewOff").hidden = false;
        $("previewOff").textContent = e.name === "NotFoundError" ? "No camera on this device: a call has your voice only" : `No picture: ${e.message}`;
      }
    })();
    return previewOpening;
  }

  // The preview's camera let go of (one still opening waited for first), before a call opens it.
  async function dropPreview() {
    previewTurn++;
    await previewOpening.catch(() => {});
    stopMedia(previewStream);
    previewStream = null;
    $("preview").srcObject = null;
  }

  // ---------- Your devices ----------
  let tailnet = [];
  async function refresh() {
    if (!host) return;
    try {
      tailnet = host.outsideOnly ? [] : await host.devices();
    } catch (e) {
      note(`Your devices couldn't be listed: ${e.message}`, true);
      tailnet = [];
    }
    showDevices();
  }

  // Your devices reached through hand-tracker.com, beside the ones on Tailscale (one of yours on both: listed once).
  function outsideDevices() {
    const st = outside && outside.status();
    if (!st || st.state !== "open" || !(st.mode === "member" || st.mode === "paired")) return [];
    return (st.people || [])
      .filter((p) => p.as !== "guest" && !(st.mode === "member" && p.as === "member"))
      .map((p) => ({ name: p.name, address: p.address, os: p.os, online: true, app: true, outside: p.as }));
  }

  function showDevices() {
    list = [...tailnet, ...outsideDevices()];
    const ul = $("devices");
    ul.innerHTML = "";
    $("devicesBox").hidden = !!host.outsideOnly && !(outsideStatus && outsideStatus.mode === "paired");
    if (!list.length) {
      const li = document.createElement("li");
      li.textContent = outsideStatus && outsideStatus.mode === "paired" ? "None of your other devices is connected just now." : "No other devices on your Tailscale network.";
      ul.appendChild(li);
    }
    for (const d of list) {
      const what = [NAMES[String(d.os).toLowerCase()] || d.os, d.owner ? `${d.owner}'s` : "", d.outside === "paired" ? "without Tailscale" : d.outside === "member" ? "through hand-tracker.com" : "",
        !d.online ? "offline" : d.app ? "ready for calls" : "no Cluster Call there"].filter(Boolean).join(" · ");
      ul.appendChild(row(d.name, what, "Call", !(d.online && d.app) || state.mode !== "idle", () => startCall(d), !(d.online && d.app)));
    }
    renderOutside();
  }

  // A row of a list: its name, a line under it, a button (and more, given).
  function row(name, what, label, disabled, onClick, off = false, extra = []) {
    const li = document.createElement("li");
    li.className = off ? "off" : "";
    const n = document.createElement("span");
    n.className = "name";
    n.textContent = name;
    const w = document.createElement("span");
    w.className = "what";
    w.textContent = what;
    li.append(n, w, ...extra);
    if (label) {
      const btn = document.createElement("button");
      btn.className = "go call";
      btn.textContent = label;
      btn.disabled = disabled;
      btn.addEventListener("click", onClick);
      li.append(btn);
    }
    return li;
  }
  const button = (label, onClick, cls = "") => {
    const b = document.createElement("button");
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener("click", onClick);
    return b;
  };

  // A link to hand on: copied, or shared where the device can (a phone's share sheet).
  async function handOn(link, title) {
    try {
      if (navigator.share && /Android|iPhone|iPad/.test(navigator.userAgent)) {
        await navigator.share({ title, url: link });
        return "Shared.";
      }
    } catch {}
    try {
      await navigator.clipboard.writeText(link);
      return "Copied: send it to them.";
    } catch {
      return "Select the link and copy it.";
    }
  }
  function showLink(box, link, title, lead) {
    box.hidden = false;
    box.replaceChildren();
    const p = document.createElement("div");
    p.textContent = lead;
    const input = Object.assign(document.createElement("input"), { type: "text", value: link, readOnly: true, className: "link" });
    input.addEventListener("focus", () => input.select());
    const said = document.createElement("span");
    said.className = "sub";
    box.append(p, input, button(navigator.share && /Android|iPhone|iPad/.test(navigator.userAgent) ? "Share" : "Copy", async () => (said.textContent = await handOn(link, title))), " ", said);
  }

  // The outside parts of the page: Ring for guests, your invites, your devices without Tailscale, invites you hold.
  function renderOutside() {
    const st = outside && outside.status();
    const box = $("outside");
    if (!st) {
      box.hidden = true;
      $("ringGuestsLabel").hidden = true;
      $("guestOf").hidden = true;
      $("addLink").hidden = !outsideOnly;
      return;
    }
    const yours = st.mode === "member" || st.mode === "paired";
    const onTailscale = !!(me && me.ips && me.ips.length) && !host.web;
    const canHave = yours || (st.mode === "none" && onTailscale);
    box.hidden = !canHave;
    $("ringGuestsLabel").hidden = !canHave;
    $("ringGuests").checked = !!st.ring;
    $("addLink").hidden = false;
    const line = $("outsideNote");
    line.className = "sub" + (st.why || st.error ? " err" : "");
    const ringing = !!st.ring || (st.people || []).some((p) => p.as !== "guest" && p.ring);
    line.textContent = st.why || st.error
      ? `⚠ ${st.why || st.error}`
      : yours && st.state !== "open" ? "Connecting to hand-tracker.com…" : st.mode === "none" ? "Not set up yet: invite someone or pair a device to start."
        : (st.invites || []).length && !ringing ? "None of your devices rings for guests yet: turn on Ring for guests on the ones that should." : "";
    // (your invites: who for, whether their link page is open now)
    const invites = $("invites");
    invites.replaceChildren();
    const guests = (st.people || []).filter((p) => p.as === "guest");
    for (const inv of yours ? st.invites || [] : []) {
      const here = guests.find((g) => g.invite === inv.id);
      const name = here && here.said && here.said !== inv.label ? `${inv.label} (${here.said})` : inv.label;
      const extra = [button("Copy link", async (e) => (e.target.textContent = (await handOn(inv.link, "Cluster Call")).startsWith("Copied") ? "Copied" : "Copy link")),
        button("Remove", () => removeInvite(inv))];
      invites.append(row(name, here ? "their link is open: you can call them" : "invited", here ? "Call" : "", state.mode !== "idle",
        () => here && startCall({ name, address: here.address, outside: "guest", os: "guest" }), !here, extra));
    }
    if (yours && !(st.invites || []).length) invites.append(row("No one invited yet.", "", "", true, null, true));
    // (your devices without Tailscale)
    const paired = $("pairedList");
    paired.replaceChildren();
    const people = st.people || [];
    for (const p of yours ? st.paired || [] : []) {
      const here = people.find((x) => x.as === "paired" && x.id === p.id);
      const mine = st.mode === "paired" && st.me && st.me.id === p.id;
      paired.append(row(mine ? `${p.name} (this device)` : p.name, mine ? "" : here ? "connected" : "not connected", here && !mine ? "Call" : "", state.mode !== "idle",
        () => startCall({ name: p.name, address: here.address, outside: "paired", os: here.os }), !here && !mine,
        [button(mine ? "Leave" : "Remove", () => removePaired(p, mine))]));
    }
    if (yours && !(st.paired || []).length) paired.append(row("None paired yet.", "", "", true, null, true));
    if (st.pairing && st.pairing.expires > Date.now() && $("pairMade").hidden) {
      showLink($("pairMade"), st.pairing.link, "Cluster Call", "Open this link on the device to pair (within 10 minutes, once):");
    }
    // (invites someone gave this device: call them)
    const g = $("guestList");
    g.replaceChildren();
    for (const i of st.guestOf || []) {
      const who = i.from || "them";
      const ready = i.state === "open" && i.available > 0;
      g.append(row(i.from || "An invite", i.why ? `⚠ ${i.why}` : i.state !== "open" ? "connecting…" : ready ? "ready for your call" : "no one's there to answer just now",
        `Call ${who}`, !ready || state.mode !== "idle", () => knockCall(i), !ready, [button("Remove", () => forgetInvite(i))]));
    }
    $("guestOf").hidden = !(st.guestOf || []).length;
    $("guestName").value = document.activeElement === $("guestName") ? $("guestName").value : st.guestName || "";
    $("guestNameLabel").hidden = !(st.guestOf || []).length;
    for (const b of document.querySelectorAll("button.call")) if (state.mode !== "idle") b.disabled = true;
  }

  async function ensureHome() {
    const st = outside.status();
    if (st && (st.mode === "member" || st.mode === "paired")) return true;
    const r = await outside.do("setup");
    if (r && r.error) {
      $("outsideNote").textContent = `⚠ ${r.error}`;
      return false;
    }
    for (let i = 0; i < 40; i++) {
      const s = outside.status();
      if (s && s.state === "open") return true;
      if (s && s.state === "denied") break;
      await sleep(250);
    }
    return !!(outside.status() && outside.status().state === "open");
  }

  async function makeInvite() {
    const label = $("inviteLabel").value.trim();
    if (!label) return $("inviteLabel").focus();
    const from = $("inviteFrom").value.trim();
    try {
      localStorage.setItem("clusterCall.from", from);
    } catch {}
    $("inviteMake").disabled = true;
    try {
      if (!(await ensureHome())) return;
      const r = await outside.do("invite", { label, from });
      if (!r || !r.ok) return void ($("outsideNote").textContent = `⚠ The invite couldn't be made: ${(r && r.error) || "no answer"}`);
      $("inviteForm").hidden = true;
      $("inviteLabel").value = "";
      showLink($("inviteMade"), r.link, "Cluster Call", `${label}'s link: they open it in any browser (or paste it into their Cluster Call) to call you.`);
    } finally {
      $("inviteMake").disabled = false;
    }
  }
  async function removeInvite(inv) {
    if (!confirm(`Remove ${inv.label}'s invite? Their link stops working.`)) return;
    const r = await outside.do("uninvite", { id: inv.id });
    if (r && r.error) $("outsideNote").textContent = `⚠ ${r.error}`;
  }
  async function makePairing() {
    $("pairBtn").disabled = true;
    try {
      if (!(await ensureHome())) return;
      const r = await outside.do("pair-code", {});
      if (!r || !r.ok) return void ($("outsideNote").textContent = `⚠ ${(r && r.error) || "No pairing link came."}`);
      showLink($("pairMade"), r.link, "Cluster Call", "Open this link on the device to pair (within 10 minutes, once):");
    } finally {
      $("pairBtn").disabled = false;
    }
  }
  async function removePaired(p, mine) {
    if (!confirm(mine ? "Leave your devices? This device won't be called or call through hand-tracker.com until it's paired again." : `Remove ${p.name}? It won't be able to call or be called until it's paired again.`)) return;
    const r = await outside.do(mine ? "leave" : "unpair", { id: p.id });
    if (r && r.error) $("outsideNote").textContent = `⚠ ${r.error}`;
  }
  async function forgetInvite(i) {
    if (!confirm(`Remove the invite from ${i.from || "them"}? You can't call them with it any more unless they send it again.`)) return;
    await outside.do("forget-invite", { key: i.key });
  }
  // A link pasted (or opened): an invite to someone's home, or a pairing link for this device.
  async function addLink(text, name) {
    const r = await outside.do("link", { text, name });
    if (!r || !r.ok) {
      $("linkNote").textContent = `⚠ ${(r && r.error) || "No answer."}`;
      return false;
    }
    $("linkText").value = "";
    $("linkNote").textContent = r.kind === "pair" ? "Paired: this device is one of yours now." : "Added: call them from Invites from others.";
    return true;
  }

  // ---------- Tones (made here: no sound files) ----------
  let tone = null;
  function playTone(kind) {
    stopTone();
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(ctx.destination);
    for (const hz of [440, 480]) {
      const o = ctx.createOscillator();
      o.frequency.value = hz;
      o.connect(gain);
      o.start();
    }
    if (kind !== "ring" && speakerNow() && ctx.setSinkId) ctx.setSinkId(speakerNow()).catch(() => {});
    const level = kind === "ring" ? 0.18 : 0.06;
    const beat = () => {
      const t = ctx.currentTime;
      gain.gain.setValueAtTime(level, t);
      gain.gain.setValueAtTime(0, t + 2);
    };
    beat();
    tone = { ctx, timer: setInterval(beat, 6000) };
  }
  function stopTone() {
    if (!tone) return;
    clearInterval(tone.timer);
    tone.ctx.close().catch(() => {});
    tone = null;
  }

  // ---------- Calls ----------
  function setMode(mode) {
    // (a phone: its screen kept on, and the call over the lock screen, only while it rings or goes on; a computer's app
    // keeps its calls meanwhile)
    if (host && host.inCall && (mode === "idle") !== (state.mode === "idle")) Promise.resolve(host.inCall(mode !== "idle")).catch(() => {});
    state.mode = mode;
    toCluster();
    if (mode === "idle" && reloadWhenIdle) location.reload();
    $("ringing").hidden = mode !== "ringing";
    $("calling").hidden = mode !== "calling";
    $("call").hidden = mode !== "in-call";
    for (const b of document.querySelectorAll("button.call")) b.disabled = mode !== "idle" || b.closest("li").classList.contains("off");
  }

  // Waits until the connection's addresses are all in its description (sent whole: no addresses after it).
  function gathered(pc, ms = 3000) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve();
      const done = () => {
        if (pc.iceGatheringState !== "complete") return;
        pc.removeEventListener("icegatheringstatechange", done);
        resolve();
      };
      pc.addEventListener("icegatheringstatechange", done);
      setTimeout(resolve, ms);
    });
  }

  // A call's addresses: over Tailscale each other's own addresses only; outside, Cloudflare's too (its STUN, and its
  // relay with this call's credentials, from the meeting point).
  async function iceFor(peer, callId) {
    if (!isOutside(peer.address) || !outside) return [];
    try {
      return (await outside.ice(peer.address, callId)) || [];
    } catch {
      return [];
    }
  }
  // (to a guest: this device's own network addresses left out of the description, its public one and the relay's kept;
  // nor said where those came from, nor given as the description's default address)
  function forGuest(sdp) {
    return sdp.split(/\r\n/)
      .filter((l) => !/^a=candidate:.* typ host( |$)/.test(l))
      .map((l) => (/^a=candidate:/.test(l) ? l.replace(/ raddr \S+ rport \d+/, " raddr 0.0.0.0 rport 0") : l))
      .map((l) => (/^c=IN IP4 /.test(l) ? "c=IN IP4 0.0.0.0" : /^c=IN IP6 /.test(l) ? "c=IN IP6 ::" : /^a=rtcp:\d+ IN IP[46] /.test(l) ? "a=rtcp:9 IN IP4 0.0.0.0" : l))
      .join("\r\n");
  }

  function connection(c, servers = []) {
    // (over Tailscale: each other's own addresses, nothing outside; outside Tailscale: the meeting point's too)
    const pc = new RTCPeerConnection({ iceServers: servers });
    pc.ontrack = (e) => {
      const stream = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
      if ($("remote").srcObject !== stream) $("remote").srcObject = stream;
      hear();
    };
    pc.onconnectionstatechange = () => {
      if (call !== c) return;
      if (pc.connectionState === "connected") {
        $("callNote").textContent = "";
        if (!c.started) startTimer(c);
      } else if (pc.connectionState === "disconnected") $("callNote").textContent = "The connection is struggling…";
      else if (pc.connectionState === "failed") end(`The call was lost: ${c.peer.name} couldn't be reached any more.`, true);
    };
    pc.ondatachannel = (e) => useChannel(c, e.channel);
    return pc;
  }

  function useChannel(c, dc) {
    c.dc = dc;
    dc.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m.type === "state") showRemoteState(c, m);
        if (m.type === "zoom") zoomAsked(c, m.level);
        if (m.type === "zoom-reply") zoomReplied(c, !!m.ok);
        if (m.type === "send-mode" && call === c) setSendMode(m.mode, false);
        if (m.type === "send-rate" && call === c) setSendRate(m.rate, false);
        // (hung up there: said over the call itself too, for when the other way doesn't get through)
        if (m.type === "hangup" && call === c) end(`${c.peer.name} hung up.`);
      } catch {}
    };
    dc.onopen = () => tellState();
  }

  function showRemoteState(c, s) {
    c.remoteState = { muted: !!s.muted, camera: s.camera !== false, ...(s.sound ? { sound: true } : {}), ...(typeof s.zoom === "number" && Number.isFinite(s.zoom) ? { zoom: s.zoom } : {}),
      ...(s.send === "sharp" || s.send === "smooth" ? { send: s.send } : {}),
      ...(typeof s.cap === "number" && Number.isFinite(s.cap) ? { cap: s.cap, rate: cleanRate(s.rate) } : {}) };
    $("remoteState").textContent = [c.remoteState.muted ? "🔇 muted" : "", c.remoteState.sound ? "🔊 computer sound" : "", c.remoteState.camera ? "" : "camera off", c.remoteState.zoom > 1 ? `camera zoomed ${level(c.remoteState.zoom)}` : ""]
      .filter(Boolean).join(" · ");
    if (c === call) showPic();
  }

  function tellState() {
    if (!call) return;
    const s = { type: "state", muted, camera: !cameraOff, zoom: mine.level, send: sendMode, rate: sendRate, cap: rateCap(), ...(shared ? { sound: true } : {}) };
    if (call.dc && call.dc.readyState === "open") call.dc.send(JSON.stringify(s));
  }

  function startTimer(c) {
    c.started = Date.now();
    clearInterval(c.clock);
    c.clock = setInterval(() => {
      const s = Math.floor((Date.now() - c.started) / 1000);
      $("callTime").textContent = $("barTabTime").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    }, 500);
  }

  // This app's camera and microphone added to the call. Without one, its place is kept all the same (sending
  // nothing), so a camera chosen during the call is sent without setting the call up again, and the other's still comes.
  function addLocal(pc, stream, answering) {
    for (const t of stream.getTracks()) pc.addTrack(t, stream);
    if (answering) {
      for (const t of pc.getTransceivers()) if (t.direction === "recvonly") t.direction = "sendrecv";
    } else {
      if (!stream.getVideoTracks().length) pc.addTransceiver("video", { direction: "sendrecv" });
      if (!stream.getAudioTracks().length) pc.addTransceiver("audio", { direction: "sendrecv" });
    }
  }

  const videoSender = (pc) => {
    const t = pc.getTransceivers().find((x) => (x.sender.track && x.sender.track.kind === "video") || (x.receiver.track && x.receiver.track.kind === "video"));
    return t ? t.sender : null;
  };

  // This page's offer for a call: its connection set up with this camera and microphone, its description whole.
  async function makeOffer(c) {
    const servers = await iceFor(c.peer, c.id);
    if (call !== c) return null;
    c.pc = connection(c, servers);
    addLocal(c.pc, local);
    useChannel(c, c.pc.createDataChannel("vc"));
    await c.pc.setLocalDescription(await c.pc.createOffer());
    await gathered(c.pc, isOutside(c.peer.address) ? 5000 : 3000);
    if (call !== c) return null;
    const sdp = c.pc.localDescription.sdp;
    return c.peer.outside === "guest" ? forGuest(sdp) : sdp;
  }

  async function startCall(d) {
    if (state.mode !== "idle" || !host) return;
    const early = mediaAtOnce();
    const c = { id: newId(), peer: { address: d.address, name: d.name, ...(d.to ? { to: d.to } : {}), ...(d.outside ? { outside: d.outside } : {}), ...(d.pull ? { pull: true } : {}) }, outgoing: true };
    call = c;
    $("callee").textContent = d.name;
    setMode("calling");
    note("");
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices(); // (the cameras and microphones there now)
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const sdp = await makeOffer(c);
      if (!sdp) return;
      const r = await tell(c.peer, { kind: "offer", call: c.id, sdp, video: local.getVideoTracks().length > 0, ...(c.peer.pull ? { pull: true } : {}) });
      if (call !== c) return;
      if (!r || !r.ok) return end(`${d.name} couldn't be called: ${(r && r.error) || "no answer"}`, true);
      if (c.peer.pull) pullFrom(c);
      playTone("ringback");
      c.timer = setTimeout(() => {
        if (call !== c || state.mode !== "calling") return;
        tell(c.peer, { kind: "cancel", call: c.id });
        end(`${d.name} didn't answer.`);
      }, RING_MS);
    } catch (e) {
      if (call === c) end(`The call couldn't start: ${e.message}`, true);
    }
  }

  // A guest calling the home that invited it: its knock rings their devices; the one that answers sends the call.
  async function knockCall(g) {
    if (state.mode !== "idle" || !outside) return;
    const early = mediaAtOnce();
    const c = { id: newId(), peer: { address: `o:${g.key}:`, name: g.from || "them", outside: "home" }, outgoing: true, knock: true };
    call = c;
    $("callee").textContent = c.peer.name;
    setMode("calling");
    note("");
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices();
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const r = await sendOut(c.peer.address, { kind: "knock", call: c.id, video: local.getVideoTracks().length > 0 });
      if (call !== c) return;
      if (!r || !r.ok) return end(r && r.error === "none" ? `No one's there to answer just now.` : `${c.peer.name} couldn't be called: ${(r && r.error) || "no answer"}`, true);
      playTone("ringback");
      c.timer = setTimeout(() => {
        if (call !== c || state.mode !== "calling") return;
        sendOut(c.peer.address, { kind: "unknock", call: c.id });
        end(`${c.peer.name} didn't answer.`);
      }, RING_MS);
    } catch (e) {
      if (call === c) end(`The call couldn't start: ${e.message}`, true);
    }
  }

  // A signal to a call's other side: one that's a browser page (to) named in each; one outside, through hand-tracker.com.
  const tell = (peer, signal) => (isOutside(peer.address) ? sendOut(peer.address, signal) : host.send(peer.address, peer.to ? { ...signal, to: peer.to } : signal));

  // A call to a device of someone else's Tailscale that can't call this one back (a device shared with you): its
  // answer and the rest picked up from it while the call lasts.
  async function pullFrom(c) {
    if (!host.pull) return;
    let after = 0;
    while (call === c) {
      let r = null;
      try {
        r = await host.pull(c.peer.address, c.id, after);
      } catch {}
      if (call !== c) return;
      if (!r || r.error) {
        await sleep(2000);
        continue;
      }
      after = Number(r.seq) || after;
      for (const s of r.signals || []) await onSignal({ ...s, from: { ...c.peer, ...(s.from || {}), address: c.peer.address } }).catch(() => {});
    }
  }

  function cancelCall() {
    if (!call || state.mode !== "calling") return;
    if (call.knock && !call.pc) sendOut(call.peer.address, { kind: "unknock", call: call.id });
    else tell(call.peer, { kind: call.answeringKnock ? "hangup" : "cancel", call: call.id });
    end("");
  }

  async function answer() {
    const c = call;
    if (!c || state.mode !== "ringing") return;
    const early = mediaAtOnce();
    stopTone();
    clearTimeout(c.timer);
    if (c.knocked) return answerKnock(c, early);
    // (outside Tailscale: answered, said at once; its description takes a few seconds more)
    if (isOutside(c.peer.address)) tell(c.peer, { kind: "accept", call: c.id });
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices(); // (the cameras and microphones there now)
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const servers = await iceFor(c.peer, c.id);
      if (call !== c) return stopMedia(local);
      c.pc = connection(c, servers);
      await c.pc.setRemoteDescription({ type: "offer", sdp: c.offer });
      addLocal(c.pc, local, true);
      await c.pc.setLocalDescription(await c.pc.createAnswer());
      await gathered(c.pc, isOutside(c.peer.address) ? 5000 : 3000);
      if (call !== c) return;
      const r = await tell(c.peer, { kind: "answer", call: c.id, sdp: c.pc.localDescription.sdp });
      if (!r || !r.ok) return end(`${c.peer.name} couldn't be reached: ${(r && r.error) || "no answer"}`, true);
      inCall(c);
    } catch (e) {
      if (call === c) {
        tell(c.peer, { kind: "hangup", call: c.id });
        end(`The call couldn't start: ${e.message}`, true);
      }
    }
  }

  // Answering a guest's call: this device sends it the call (its offer), the guest's page answers it.
  async function answerKnock(c, early = null) {
    c.answeringKnock = true;
    $("callee").textContent = c.peer.name;
    setMode("calling");
    $("callingWhat").textContent = "Connecting to";
    // (this device has it: said at once, so the guest stops ringing and the others stop too)
    const took = await tell(c.peer, { kind: "accept", call: c.id });
    if (call !== c) return letGo(early);
    if (!took || !took.ok) {
      letGo(early);
      return end(took && took.error === "taken" ? "Answered on another of your devices." : `${c.peer.name} couldn't be reached: ${(took && took.error) || "no answer"}`, !(took && took.error === "taken"));
    }
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices();
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const sdp = await makeOffer(c);
      if (!sdp) return;
      const r = await tell(c.peer, { kind: "offer", call: c.id, sdp, video: local.getVideoTracks().length > 0 });
      if (call !== c) return;
      if (!r || !r.ok) return end(r && r.error === "taken" ? "Answered on another of your devices." : `${c.peer.name} couldn't be reached: ${(r && r.error) || "no answer"}`, !(r && r.error === "taken"));
      c.timer = setTimeout(() => {
        if (call === c && state.mode === "calling") {
          tell(c.peer, { kind: "hangup", call: c.id });
          end(`${c.peer.name}'s side didn't answer.`, true);
        }
      }, 30000);
    } catch (e) {
      if (call === c) end(`The call couldn't start: ${e.message}`, true);
    }
  }

  // A guest's page: the call its knock brought (an offer from the device of theirs that answered), answered at once.
  async function takeKnockAnswer(c, s) {
    clearTimeout(c.timer);
    stopTone();
    c.peer = { ...c.peer, address: s.from.address, name: s.from.name || c.peer.name, outside: "home" };
    $("callee").textContent = c.peer.name;
    try {
      const servers = await iceFor(c.peer, c.id);
      if (call !== c) return;
      c.pc = connection(c, servers);
      await c.pc.setRemoteDescription({ type: "offer", sdp: s.sdp });
      addLocal(c.pc, local, true);
      await c.pc.setLocalDescription(await c.pc.createAnswer());
      await gathered(c.pc, 5000);
      if (call !== c) return;
      const r = await tell(c.peer, { kind: "answer", call: c.id, sdp: c.pc.localDescription.sdp });
      if (!r || !r.ok) return end(`${c.peer.name} couldn't be reached: ${(r && r.error) || "no answer"}`, true);
      inCall(c);
    } catch (e) {
      if (call === c) {
        tell(c.peer, { kind: "hangup", call: c.id });
        end(`The call couldn't start: ${e.message}`, true);
      }
    }
  }

  function decline() {
    if (!call || state.mode !== "ringing") return;
    if (call.knocked) sendOut(call.peer.address, { kind: "knock-reply", call: call.id, reply: "decline" });
    else tell(call.peer, { kind: "decline", call: call.id });
    end("");
  }

  function inCall(c) {
    stopTone();
    clearTimeout(c.timer);
    muted = false;
    cameraOff = false;
    mine.level = 1;
    mine.by = "";
    sendMode = sendPref;
    sendRate = ratePref;
    resetView();
    $("self").srcObject = local;
    $("remoteName").textContent = c.peer.name;
    $("remoteState").textContent = "";
    $("callTime").textContent = $("barTabTime").textContent = "0:00";
    $("callCamera").value = $("camera").value;
    micNow = $("mic").value;
    syncButtons();
    setMode("in-call");
    startSound(c);
    setBarSmall(false);
    setSelfSmall(false);
    sizeSelf();
    watchCamera();
    showScreenButtons();
    applySendMode(c);
    tellState();
    showPic();
    // (Android: the call goes small by itself as you leave the app, its buttons there)
    if (screen) screen.auto(true, { aspect: remoteAspect(), actions: callActions(), onAction: callAction });
    for (const t of local ? local.getVideoTracks() : []) if (t.readyState === "ended") recoverCamera(t);
  }

  // A camera that stops by itself during a call (unplugged and back, its driver starting over): opened again and its
  // picture sent in place of the old one's (three tries). (A track this page stops itself doesn't count.)
  function watchCamera() {
    for (const t of local ? local.getVideoTracks() : []) {
      if (t.__watched) continue;
      t.__watched = true;
      t.addEventListener("ended", () => recoverCamera(t));
    }
  }
  async function recoverCamera(old) {
    const id = $("callCamera").value;
    if (id === "none" || old.__recovering) return;
    old.__recovering = true;
    for (let i = 0; i < 3; i++) {
      await sleep(700);
      if (!call || state.mode !== "in-call" || !local || !local.getVideoTracks().includes(old)) return;
      try {
        await switchCamera(id, true);
        $("callNote").textContent = "The camera stopped by itself: it's been started again.";
        return;
      } catch {}
    }
    $("callNote").textContent = "The camera stopped and couldn't be started again: choose another.";
  }

  function hangup() {
    if (!call) return;
    if (call.dc && call.dc.readyState === "open") {
      try {
        call.dc.send(JSON.stringify({ type: "hangup" }));
      } catch {}
    }
    tell(call.peer, { kind: "hangup", call: call.id });
    end("Call ended.");
  }

  function end(text, err = false) {
    const c = call;
    call = null;
    stopTone();
    $("callingWhat").textContent = "Calling";
    if (window.GlassesView) GlassesView.close();
    if (screen) {
      screen.auto(false);
      // (a call that ends while small over other apps: that window goes; full screen ends with it)
      if (screen.inPip()) screen.leavePip({ toApp: false });
      if (screen.isFull()) screen.setFull(false).catch(() => {});
    }
    if (c) {
      clearTimeout(c.timer);
      clearInterval(c.clock);
      if (c.pc) c.pc.close();
    }
    stopCrop(false);
    mine.level = 1;
    mine.by = "";
    resetView();
    $("zoomAsk").hidden = true;
    togglePic(false);
    endSound();
    stopMedia(local);
    local = null;
    if (rigUsed) {
      rigUsed = false;
      Promise.resolve(host.rig({ do: "stop" })).catch(() => {}); // (Hand Tracker's cameras, if this call started them)
    }
    $("remote").srcObject = null;
    $("self").srcObject = null;
    setMode("idle");
    note(text, err);
    showPreview();
    refresh();
  }

  async function onSignal(s) {
    if (!s || !s.kind) return;
    const same = call && call.id === s.call;
    if (s.kind === "knock") {
      // (a guest calling: it rings here, as Ring for guests is on)
      if (state.mode !== "idle") return sendOut(s.from.address, { kind: "knock-reply", call: s.call, reply: "busy" });
      call = { id: s.call, peer: { ...s.from, outside: "guest" }, knocked: true };
      $("caller").textContent = `${s.from.name} (a guest)`;
      setMode("ringing");
      note("");
      playTone("ring");
      call.timer = setTimeout(() => {
        if (call && call.id === s.call && state.mode === "ringing") end(`Missed call from ${s.from.name}.`);
      }, RING_MS);
      return;
    }
    if (s.kind === "taken") {
      if (same && call.knocked && (state.mode === "ringing" || (state.mode === "calling" && !call.pc))) end(`${call.peer.name}'s call was answered on ${s.by || "another of your devices"}.`);
      return;
    }
    if (s.kind === "offer") {
      // (a guest's page: the call its knock brought)
      if (same && call.knock && state.mode === "calling" && !call.pc) return takeKnockAnswer(call, s);
      if (state.mode !== "idle") return tell(s.from, { kind: "busy", call: s.call });
      call = { id: s.call, peer: s.from, offer: s.sdp };
      $("caller").textContent = s.from.name;
      setMode("ringing");
      note("");
      playTone("ring");
      call.timer = setTimeout(() => {
        if (call && call.id === s.call && state.mode === "ringing") end(`Missed call from ${s.from.name}.`);
      }, RING_MS);
      return;
    }
    if (!same) return;
    if (s.kind === "accept" && state.mode === "calling") {
      // (answered there: no more ringing here, waiting for its description)
      clearTimeout(call.timer);
      stopTone();
      $("callingWhat").textContent = "Connecting to";
      const c = call;
      c.timer = setTimeout(() => {
        if (call !== c || state.mode !== "calling") return;
        tell(c.peer, { kind: c.knock ? "hangup" : "cancel", call: c.id });
        end(`The call with ${c.peer.name} couldn't connect.`, true);
      }, 30000);
      return;
    }
    if (s.kind === "answer" && state.mode === "calling") {
      try {
        await call.pc.setRemoteDescription({ type: "answer", sdp: s.sdp });
        inCall(call);
      } catch (e) {
        hangup();
        end(`The call couldn't start: ${e.message}`, true);
      }
    } else if (s.kind === "decline" && state.mode === "calling") end(call.knock ? `${call.peer.name} couldn't answer.` : `${call.peer.name} declined.`);
    else if (s.kind === "busy" && state.mode === "calling") end(`${call.peer.name} is in another call.`);
    else if (s.kind === "cancel" && state.mode === "ringing") end(`Missed call from ${call.peer.name}.`);
    else if (s.kind === "hangup") end(`${call.peer.name} hung up.`);
    else if (s.kind === "state" && s.state) showRemoteState(call, s.state);
  }

  // ---------- In a call ----------
  function syncButtons() {
    $("mute").textContent = muted ? "Unmute" : "Mute";
    $("mute").classList.toggle("on", muted);
    $("mute").setAttribute("aria-pressed", String(muted));
    $("cameraOff").textContent = cameraOff ? "Camera on" : "Camera off";
    $("cameraOff").classList.toggle("on", cameraOff);
    $("cameraOff").setAttribute("aria-pressed", String(cameraOff));
  }

  function setMuted(on) {
    muted = on;
    if (local) for (const t of local.getAudioTracks()) t.enabled = !on;
    syncButtons();
    tellState();
    screenFollows();
  }

  function setCameraOff(on) {
    cameraOff = on;
    if (local) for (const t of local.getVideoTracks()) t.enabled = !on;
    if (mine.crop) mine.crop.out.enabled = !on;
    syncButtons();
    tellState();
    screenFollows();
  }

  // ---------- Full screen, and picture-in-picture over other apps (screen-modes.js) ----------
  // (the user, 2026-11-27: "make a fullscreen mode as well as picture in picture to use over other apps")
  const screen = window.ScreenModes || null;
  const remoteAspect = () => {
    const v = $("remote");
    return v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
  };
  // Its buttons there: each shows how it is now (the microphone crossed out while muted), its title what it does.
  const callActions = () => [
    { id: "mute", title: muted ? "Unmute" : "Mute", icon: muted ? "micOff" : "mic" },
    { id: "camera", title: cameraOff ? "Camera on" : "Camera off", icon: cameraOff ? "cameraOff" : "camera" },
    { id: "hangup", title: "Hang up", icon: "hangup" },
  ];
  function callAction(id) {
    if (state.mode !== "in-call") return;
    if (id === "mute") setMuted(!muted);
    else if (id === "camera") setCameraOff(!cameraOff);
    else if (id === "hangup") hangup();
  }
  function screenFollows() {
    if (!screen || state.mode !== "in-call") return;
    screen.update({ actions: callActions() });
    screen.media({ mic: !muted, camera: !cameraOff });
  }
  async function showScreenButtons() {
    if (!screen) return;
    $("fullBtn").hidden = !screen.canFull();
    $("pipBtn").hidden = !(await screen.canPip());
    syncScreen();
    screen.media({ mic: !muted, camera: !cameraOff });
  }
  function syncScreen() {
    if (!screen) return;
    const on = screen.isFull();
    $("fullBtn").textContent = on ? "Leave full screen" : "Full screen";
    $("fullBtn").classList.toggle("on", on);
    $("fullBtn").setAttribute("aria-pressed", String(on));
  }
  async function toggleFull() {
    try {
      await screen.setFull(!screen.isFull());
    } catch (e) {
      $("callNote").textContent = `Full screen didn't start: ${e.message}`;
    }
    syncScreen();
  }
  async function startPip() {
    const r = await screen.pip({ source: $("remote"), aspect: remoteAspect(), actions: callActions(), onAction: callAction });
    if (!r || !r.ok) $("callNote").textContent = `Picture in picture didn't start: ${(r && r.error) || "no answer"}`;
  }

  // In XR glasses (glasses-view.js): their picture, with the call's own buttons; over when the call is (end()).
  if (window.GlassesView) {
    GlassesView.button($("glassesBtn"), () => ({
      title: "The call", picture: () => $("remote"),
      extra: [
        { label: () => (muted ? "Unmute" : "Mute"), key: "m", run: () => setMuted(!muted) },
        { label: () => (cameraOff ? "Camera on" : "Camera off"), run: () => setCameraOff(!cameraOff) },
        { label: () => "Hang up", run: hangup },
      ],
    }));
  }

  // Another camera for the call (or none): its picture sent in place of the last one's.
  async function switchCamera(id, recovering = false) {
    if (!call || !call.pc || !local) return;
    const c = call, sender = videoSender(call.pc), was = $("camera").value;
    const open = async (camera) => (await openMedia({ camera, mic: "none" })).getVideoTracks()[0] || null;
    let track = null;
    if (id !== "none") {
      // (a phone opens one camera at a time: the last one let go of first)
      const oneAtATime = native || /Android|iPhone|iPad/.test(navigator.userAgent);
      if (oneAtATime) for (const t of local.getVideoTracks()) t.stop();
      try {
        track = await open(id);
      } catch (e) {
        if (recovering) throw e;
        if (call === c) $("callNote").textContent = `That camera couldn't be opened: ${e.message}`;
        if (!oneAtATime || call !== c) return void ($("callCamera").value = was);
        track = was === "none" ? null : await open(was).catch(() => null);
        $("callCamera").value = id = was;
      }
      if (call !== c || !local) return void (track && track.stop()); // (the call over meanwhile)
      if (recovering && (!track || track.readyState !== "live")) throw new Error("not started");
    }
    if (track) track.enabled = !cameraOff;
    await stopCrop(false); // (the last camera's cut picture: the new one's, below, zoomed as it was)
    for (const t of local.getVideoTracks()) {
      t.stop();
      local.removeTrack(t);
    }
    if (track) local.addTrack(track);
    if (sender) await sender.replaceTrack(track);
    $("self").srcObject = local;
    $("camera").value = id;
    watchCamera();
    if (track && mine.level > 1) await setMyZoom(mine.level, mine.by);
    applySendMode();
  }

  // ---------- Sound: how loud, which microphone and speaker, and this computer's own ----------
  // (the user, 2026-12-27: "please add volume slider and audio source selection dropdown settings for cluster call"; their
  // answers: a volume for what you hear and one for your microphone; and to choose in a call the microphone, the speaker or
  // headset, and "Computer sound": what's playing on this computer, sent along with your voice.)
  // Your microphone goes out as it comes while its volume is 100% and nothing's added to it; else a mix made here (Web
  // Audio) goes in its place. Mute is your microphone's: the computer's sound goes on until it's turned off, and is off at
  // each call's start. The volumes, the speaker and the microphone are remembered on this device.
  const SOUND_KEY = "clusterCall.sound";
  const share = (x, most) => (typeof x === "number" && Number.isFinite(x) ? Math.min(most, Math.max(0, Math.round(x * 100) / 100)) : 1);
  const sound = (() => {
    let kept = {};
    try {
      kept = JSON.parse(localStorage.getItem(SOUND_KEY)) || {};
    } catch {}
    return { hear: share(kept.hear, 1), mic: share(kept.mic, 2), speaker: typeof kept.speaker === "string" ? kept.speaker : "" };
  })();
  const keepSound = () => {
    try {
      localStorage.setItem(SOUND_KEY, JSON.stringify(sound));
    } catch {}
  };
  // (a page on an iPhone can't set a video's volume: their voice goes through Web Audio there, unless it's at 100%)
  let canSetVolume = (() => {
    const v = document.createElement("video");
    v.volume = 0.5;
    return v.volume === 0.5;
  })();
  const canPickSpeaker = typeof HTMLMediaElement.prototype.setSinkId === "function";
  // (this computer's sound: the Windows and Mac apps give all of it but their own, so the other side doesn't hear itself
  // (electron/main.js); on Linux that can't be told apart; a browser asks which tab or screen)
  const canShareSound = !native && !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !(desktop && /Linux/.test(navigator.userAgent));
  let speakers = []; // [[id, name]] (none on phones: an Android phone's microphone and speaker go together)
  let micNow = ""; // (this call's microphone)
  let shared = null; // (this computer's sound while it's sent: its track)
  let mix = null, hearing = null;

  function fillSound(mics, all) {
    speakers = !canPickSpeaker ? [] : all.filter((d) => d.kind === "audiooutput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications").map((d, i) => [d.deviceId, d.label || `Speaker ${i + 1}`]);
    const list = [["", "Default microphone"], ...mics];
    fill($("mic"), list, "No microphone", chosen.mic);
    fill($("callMic"), list, "No microphone", state.mode === "in-call" ? micNow : chosen.mic);
    for (const id of ["speaker", "callSpeaker"]) fill($(id), [["", "Default speaker"], ...speakers], "", sound.speaker);
    $("speakerLabel").hidden = $("callSpeakerRow").hidden = !speakers.length;
    const together = !speakers.length && /Android/.test(navigator.userAgent);
    $("callMicName").textContent = together ? "Microphone and speaker" : "Microphone";
    $("pcSoundRow").hidden = !canShareSound;
    $("soundSub").textContent = canShareSound ? "Mute is for your microphone only: computer sound goes on until you stop sending it." : "";
    $("soundSub").hidden = !canShareSound;
    useSpeaker();
  }

  // Their voice: how loud, and where. (A speaker that's been unplugged: the default one, until it's back.)
  const speakerNow = () => (speakers.some(([id]) => id === sound.speaker) ? sound.speaker : "");
  async function useSpeaker() {
    const v = $("remote"), id = speakerNow();
    if (!canPickSpeaker || (v.sinkId || "") === id) return;
    try {
      await v.setSinkId(id);
      if (hearing && hearing.ctx.setSinkId) await hearing.ctx.setSinkId(id);
    } catch (e) {
      $("callNote").textContent = `That speaker couldn't be used: ${e.message}`;
    }
  }
  function hear() {
    const v = $("remote"), track = (v.srcObject && v.srcObject.getAudioTracks()[0]) || null;
    const through = !canSetVolume && track && sound.hear > 0 && sound.hear < 1 ? track : null;
    if (hearing && hearing.track !== through) {
      hearing.ctx.close().catch(() => {});
      hearing = null;
    }
    if (through && !hearing) {
      const ctx = new AudioContext(), gain = ctx.createGain();
      ctx.createMediaStreamSource(new MediaStream([through])).connect(gain).connect(ctx.destination);
      if (speakerNow() && ctx.setSinkId) ctx.setSinkId(speakerNow()).catch(() => {});
      ctx.onstatechange = () => hearing && hearing.ctx === ctx && hear();
      ctx.resume().catch(() => {});
      hearing = { ctx, gain, track: through };
    }
    if (hearing) hearing.gain.gain.value = sound.hear;
    if (canSetVolume) v.volume = sound.hear;
    v.muted = hearing ? hearing.ctx.state === "running" : !canSetVolume && sound.hear === 0; // (never both, never neither)
  }

  // Your side: the microphone, louder or quieter, and this computer's sound, as one track. (No speaker of its own: it
  // goes on whatever's plugged in or out. Held just under the loudest there is, so louder doesn't crackle.)
  function mixed(mic, computer) {
    if (!mix) {
      let ctx = null;
      try {
        ctx = new AudioContext({ sinkId: { type: "none" } });
      } catch {
        ctx = new AudioContext();
      }
      const out = ctx.createMediaStreamDestination(), limit = ctx.createDynamicsCompressor();
      for (const [k, v] of Object.entries({ threshold: -1, knee: 0, ratio: 20, attack: 0.003, release: 0.1 })) limit[k].value = v;
      limit.connect(out);
      mix = { ctx, limit, track: out.stream.getAudioTracks()[0], parts: {} };
    }
    const { ctx, limit, parts } = mix;
    for (const [name, track, level] of [["microphone", mic, sound.mic], ["computer", computer, 1]]) {
      if (parts[name] && parts[name].track !== track) {
        parts[name].from.disconnect();
        parts[name].gain.disconnect();
        parts[name] = null;
      }
      if (track && !parts[name]) {
        const from = ctx.createMediaStreamSource(new MediaStream([track])), gain = ctx.createGain();
        gain.gain.value = level;
        from.connect(gain).connect(limit);
        parts[name] = { track, from, gain };
      }
      if (parts[name]) parts[name].gain.gain.setTargetAtTime(level, ctx.currentTime, 0.02); // (no click)
    }
    ctx.resume().catch(() => {});
    return mix.track;
  }
  function dropMix() {
    if (mix) mix.ctx.close().catch(() => {});
    mix = null;
  }
  const soundSender = (pc) => {
    const t = pc.getTransceivers().find((x) => x.receiver.track && x.receiver.track.kind === "audio");
    return t ? t.sender : null;
  };
  let soundTurn = Promise.resolve(); // (one change at a time)
  const sendSound = (c = call) => (soundTurn = soundTurn.then(() => sendSoundNow(c)));
  async function sendSoundNow(c) {
    const sender = c && c === call && c.pc ? soundSender(c.pc) : null;
    if (!sender || !local) return;
    const mic = local.getAudioTracks()[0] || null;
    const track = shared || (mic && sound.mic !== 1) ? mixed(mic, shared) : mic;
    try {
      if (sender.track !== track) await sender.replaceTrack(track);
      if (mix && sender.track !== mix.track) dropMix();
      // (music: more bits a second than a voice is given)
      const p = sender.getParameters(), e = (p.encodings || [])[0];
      if (e && (e.maxBitrate || 0) !== (shared ? 128000 : 0)) {
        if (shared) e.maxBitrate = 128000;
        else delete e.maxBitrate;
        await sender.setParameters(p);
      }
    } catch {} // (the call over meanwhile)
  }

  function setHearing(level) {
    sound.hear = share(level, 1);
    keepSound();
    hear();
    showSound();
  }
  function setMicVolume(level) {
    sound.mic = share(level, 2);
    keepSound();
    if (mix && mix.parts.microphone) mix.parts.microphone.gain.gain.setTargetAtTime(sound.mic, mix.ctx.currentTime, 0.02);
    else sendSound();
    showSound();
  }
  function setSpeaker(id) {
    sound.speaker = id;
    keepSound();
    $("speaker").value = $("callSpeaker").value = id;
    useSpeaker();
  }

  // Another microphone for the call (or none, for this call): its sound sent in place of the last one's.
  let micTurn = 0;
  async function switchMic(id) {
    const c = call, turn = ++micTurn;
    if (!c || !c.pc || !local) return;
    const old = local.getAudioTracks();
    const open = async (mic) => (await openMedia({ camera: "none", mic })).getAudioTracks()[0] || null;
    let track = null;
    if (id !== "none") {
      try {
        track = await open(id);
      } catch {
        // (some phones have one microphone open at a time: the last one let go of, and once more)
        for (const t of old) t.stop();
        track = await open(id).catch(() => null);
        if (!track && call === c && turn === micTurn) {
          $("callNote").textContent = "That microphone couldn't be opened.";
          id = micNow;
          if (id !== "none") track = await open(id).catch(() => null);
        }
      }
      if (call !== c || turn !== micTurn || !local) return void (track && track.stop());
    }
    if (track) track.enabled = !muted;
    for (const t of old) {
      t.stop();
      local.removeTrack(t);
    }
    if (track) local.addTrack(track);
    micNow = id;
    $("callMic").value = id;
    if (id !== "none") {
      $("mic").value = chosen.mic = id;
      localStorage.setItem("vc.mic", id);
    }
    watchMic();
    await sendSound(c);
  }
  // A microphone that stops by itself in a call (a headset unplugged): opened again, or the default one in its place.
  function watchMic() {
    for (const t of local ? local.getAudioTracks() : []) {
      if (t.__watched) continue;
      t.__watched = true;
      t.addEventListener("ended", async () => {
        for (let i = 0; i < 3; i++) {
          await sleep(700);
          if (!call || state.mode !== "in-call" || !local || !local.getAudioTracks().includes(t)) return;
          const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
          const track = await openMedia({ camera: "none", mic: all.some((d) => d.deviceId === micNow) ? micNow : "" }).then((s) => s.getAudioTracks()[0], () => null);
          if (!track) continue;
          if (!call || !local || !local.getAudioTracks().includes(t)) return track.stop();
          track.enabled = !muted;
          local.removeTrack(t);
          local.addTrack(track);
          if (!all.some((d) => d.deviceId === micNow)) micNow = "";
          $("callMic").value = micNow;
          watchMic();
          $("callNote").textContent = micNow ? "" : "Your microphone stopped: the default one is on instead.";
          return sendSound();
        }
        $("callNote").textContent = "Your microphone stopped: choose another under Sound.";
      });
    }
  }

  // This computer's sound, sent along with your voice (or no more).
  async function shareSound(on) {
    const c = call;
    if (!on || !c || state.mode !== "in-call") return stopSharing();
    if (shared) return;
    let track = null, why = "";
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: true, systemAudio: "include", selfBrowserSurface: "exclude",
        audio: { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const seen = s.getVideoTracks()[0], what = seen && seen.getSettings ? seen.getSettings().displaySurface : "";
      track = s.getAudioTracks()[0] || null;
      for (const t of s.getVideoTracks()) t.stop(); // (only the sound: a page has to ask for a picture with it)
      if (!track) why = desktop ? "This computer's sound couldn't be sent." : "No sound came with that: choose a tab and turn on its sound (Chrome and Edge can; Firefox and Safari can't).";
      else if (!desktop && what !== "browser" && !track.getSettings().restrictOwnAudio) why = "With that choice they'd hear themselves: choose the tab that's playing instead.";
    } catch (e) {
      if (desktop || e.name !== "NotAllowedError") why = `This computer's sound couldn't be sent: ${e.message}`; // (else: the browser's question closed)
    }
    if (why || !track || call !== c || state.mode !== "in-call") {
      if (track) track.stop();
      if (why && call === c) $("callNote").textContent = why;
      return showSound();
    }
    shared = track;
    track.addEventListener("ended", () => shared === track && stopSharing()); // (stopped from the browser's own bar)
    $("callNote").textContent = "";
    await sendSound(c);
    tellState();
    showSound();
  }
  function stopSharing() {
    const was = shared;
    shared = null;
    if (was) was.stop();
    showSound();
    if (!was || !call) return;
    tellState();
    return sendSound();
  }

  function showSound() {
    for (const [id, level] of [["hearVolume", sound.hear], ["micVolume", sound.mic]]) {
      $(id).value = Math.round(level * 100);
      $(id + "Text").textContent = `${Math.round(level * 100)}%`;
    }
    $("pcSound").value = shared ? "on" : "off";
  }
  function toggleSound(open = $("soundPanel").hidden, small = false) {
    if (open || small) togglePic(false);
    $("soundPanel").hidden = !open;
    $("soundTab").hidden = !small;
    $("soundBtn").setAttribute("aria-expanded", String(open));
    $("soundBtn").classList.toggle("on", open || small);
    if (open) showSound();
    if (small) $("soundTab").focus();
  }
  function startSound(c) {
    hear();
    watchMic();
    sendSound(c);
    showSound();
    // (a browser says its microphones' and speakers' names once it's allowed the microphone: now)
    navigator.mediaDevices.enumerateDevices().then((all) => state.mode === "in-call" && fillSound((lastMics = micsIn(all)), all), () => {});
  }
  function endSound() {
    toggleSound(false);
    stopSharing();
    dropMix();
    if (hearing) hearing.ctx.close().catch(() => {});
    hearing = null;
  }
  function wireSound() {
    $("soundBtn").addEventListener("click", () => toggleSound());
    $("soundMin").addEventListener("click", () => toggleSound(false, true));
    $("soundTab").addEventListener("click", () => toggleSound(true));
    $("hearVolume").addEventListener("input", () => setHearing($("hearVolume").value / 100));
    $("micVolume").addEventListener("input", () => setMicVolume($("micVolume").value / 100));
    $("micVolume").addEventListener("change", () => sendSound()); // (let go of at 100%: the microphone as it comes again)
    $("callMic").addEventListener("change", () => switchMic($("callMic").value));
    $("pcSound").addEventListener("change", () => shareSound($("pcSound").value === "on"));
    for (const id of ["speaker", "callSpeaker"]) $(id).addEventListener("change", () => setSpeaker($(id).value));
  }

  // ---------- Zoom, and how sharp each picture is ----------
  // (the user, 2026-11-30: "can you add the ability to zoom in with cluster call, and try to clean up the connection it
  // was pretty blurry"; their answers: all three zooms — your view of their picture, your own camera, and their camera
  // from your side, which asks them first (Allow or Don't allow: "Ask each time", each call); and a Sharp / Smooth switch
  // for each way, what you send and what you receive. The blurry calls were the ones outside Tailscale.)
  // Each picture is sent with room to be sharp (more bits a second at most than the browser's own, and first in line on
  // the network): Sharp keeps its size and detail when the connection or the sending device can't keep up (fewer pictures
  // a second instead), Smooth keeps its pictures a second (less detail instead).
  const level = (z) => `${Math.abs(z - Math.round(z)) < 0.01 ? Math.round(z) : z.toFixed(1)}×`;
  const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];
  const nextStep = (z, up) => (up ? ZOOM_STEPS.find((x) => x > z + 0.01) || ZOOM_MAX : [...ZOOM_STEPS].reverse().find((x) => x < z - 0.01) || 1);
  const press = (id, on) => {
    $(id).classList.toggle("on", !!on);
    $(id).setAttribute("aria-pressed", String(!!on));
  };

  // How this side's picture is sent: as its Sharp / Smooth says (a browser without some of this: the rest).
  async function applySendMode(c = call) {
    if (!c || !c.pc) return;
    const sender = videoSender(c.pc);
    if (!sender) return;
    const sharp = sendMode === "sharp";
    if (sender.track && "contentHint" in sender.track) sender.track.contentHint = sharp ? "detail" : "motion";
    const set = async (all) => {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) return;
      for (const e of p.encodings) {
        e.maxBitrate = sendRate ? Math.round(sendRate * 1e6) : MAX_BITRATE[sendMode];
        if (all) Object.assign(e, { priority: "high", networkPriority: "high" });
      }
      if (all) p.degradationPreference = sharp ? "maintain-resolution" : "maintain-framerate";
      await sender.setParameters(p);
    };
    try {
      await set(true);
    } catch {
      await set(false).catch(() => {});
    }
  }
  // Your picture's: yours (remembered on this device for your calls after this one too), or as the other side asked for
  // it (this call only).
  function setSendMode(mode, yours = true) {
    if (mode !== "sharp" && mode !== "smooth") return;
    sendMode = mode;
    if (yours) {
      sendPref = mode;
      try {
        localStorage.setItem("clusterCall.send", mode);
      } catch {}
    }
    applySendMode();
    tellState();
    showPic();
  }
  // Their picture's: asked of their side, which sends it so (and says so).
  function askTheirMode(mode) {
    if (call && call.dc && call.dc.readyState === "open") call.dc.send(JSON.stringify({ type: "send-mode", mode }));
  }
  // Your picture's bitrate at most (Mb/s; null: Automatic), as you set it or as the other side asked for it; theirs asked
  // of them. Below it, the connection's own estimate decides.
  const rateCap = () => sendRate || MAX_BITRATE[sendMode] / 1e6;
  function setSendRate(rate, yours = true) {
    sendRate = cleanRate(rate);
    if (yours) {
      ratePref = sendRate;
      try {
        if (sendRate) localStorage.setItem("clusterCall.rate", String(sendRate));
        else localStorage.removeItem("clusterCall.rate");
      } catch {}
    }
    applySendMode();
    tellState();
    showPic();
  }
  function askTheirRate(rate) {
    if (call && call.dc && call.dc.readyState === "open") call.dc.send(JSON.stringify({ type: "send-rate", rate: cleanRate(rate) }));
  }
  // What's coming through each way just now (Mb/s), while the panel's open: from the connection's own counts.
  const flow = { at: 0, sent: 0, got: 0, out: null, in: null, timer: 0 };
  async function measureFlow() {
    if (!call || !call.pc) return;
    let sent = 0, got = 0;
    try {
      (await call.pc.getStats()).forEach((r) => {
        if (r.kind !== "video") return;
        if (r.type === "outbound-rtp") sent += r.bytesSent || 0;
        if (r.type === "inbound-rtp") got += r.bytesReceived || 0;
      });
    } catch {
      return;
    }
    const now = performance.now(), dt = (now - flow.at) / 1000;
    if (flow.at && dt > 0.2) {
      flow.out = Math.max(0, ((sent - flow.sent) * 8) / dt / 1e6);
      flow.in = Math.max(0, ((got - flow.got) * 8) / dt / 1e6);
    }
    Object.assign(flow, { at: now, sent, got });
    showPic();
  }
  function watchFlow(on) {
    clearInterval(flow.timer);
    Object.assign(flow, { at: 0, sent: 0, got: 0, out: null, in: null, timer: 0 });
    if (on) {
      measureFlow();
      flow.timer = setInterval(measureFlow, 1000);
    }
  }
  const mbps = (v) => `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10}`;
  // A slider's own text: its most (Automatic: Sharp's or Smooth's), and what's coming through now.
  const rateText = (rate, cap, now) => `${rate ? `${mbps(rate)} Mb/s` : `Automatic (${mbps(cap)})`}${typeof now === "number" ? ` · now ${mbps(now)}` : ""}`;
  // (a slider being moved isn't set back meanwhile)
  const sliding = new Set();

  // Your camera's zoom, as the call sends it: the camera's own zoom where it has one (an iPhone's), else its picture's
  // middle part cut out here and sent in place of the whole (the camera asked for a bigger picture meanwhile, so the part
  // keeps its detail). by: "them" when the other side zoomed it.
  const cameraTrack = () => (local ? local.getVideoTracks()[0] || null : null);
  let cutOnly = false; // (the checks: the cut picture even where the camera has a zoom of its own, as Chromium's test camera has)
  function nativeZoom(track) {
    if (cutOnly) return null;
    try {
      const z = track && track.getCapabilities ? track.getCapabilities().zoom : null;
      return z && typeof z.min === "number" && typeof z.max === "number" && z.max > z.min ? z : null;
    } catch {
      return null;
    }
  }
  async function setMyZoom(z, by = "") {
    if (!call || !local) return;
    mine.level = Math.max(1, Math.min(ZOOM_MAX, Number(z) || 1));
    mine.by = mine.level > 1 ? by : "";
    const track = cameraTrack(), n = nativeZoom(track);
    if (track && n) {
      await stopCrop();
      // (its own zoom's value: its least times the level where that's a factor, a phone's 1 for 1x; else, a range from 0
      // say, the level's share of it up to the most here; to its step)
      const raw = n.min > 0 ? Math.min(n.max, n.min * mine.level) : n.min + ((n.max - n.min) * (mine.level - 1)) / (ZOOM_MAX - 1);
      const value = n.step > 0 ? Math.min(n.max, n.min + Math.round((raw - n.min) / n.step) * n.step) : raw;
      await track.applyConstraints({ advanced: [{ zoom: value }] }).catch(() => {});
    } else if (track && mine.level > 1) await startCrop(track);
    else await stopCrop();
    if (by === "them") $("callNote").textContent = mine.level > 1 ? `${call.peer.name} zoomed your camera to ${level(mine.level)} (Zoom & picture changes it).` : "";
    tellState();
    showPic();
  }
  async function startCrop(track) {
    if (mine.crop && mine.crop.source === track) return;
    await stopCrop(false);
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.setAttribute("aria-hidden", "true");
    v.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
    v.srcObject = new MediaStream([track]);
    document.body.append(v);
    v.play().catch(() => {});
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const g = canvas.getContext("2d");
    const out = canvas.captureStream(30).getVideoTracks()[0];
    out.enabled = !cameraOff;
    const k = { source: track, v, out, alive: true, drawn: 0, timer: 0 };
    mine.crop = k;
    const draw = () => {
      const vw = v.videoWidth, vh = v.videoHeight;
      if (!k.alive || !vw || !vh) return;
      const W = Math.min(vw, 1280), H = Math.round((W * vh) / vw);
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      const sw = vw / mine.level, sh = vh / mine.level;
      g.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
      k.drawn = performance.now();
    };
    // (each of the camera's pictures as it comes; and ten a second at least, as a window out of sight gets none of those)
    const each = () => {
      if (!k.alive) return;
      draw();
      v.requestVideoFrameCallback(each);
    };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(each);
    k.timer = setInterval(() => performance.now() - k.drawn > 90 && draw(), 100);
    track.applyConstraints({ width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }).catch(() => {});
    const sender = call && call.pc ? videoSender(call.pc) : null;
    if (sender) await sender.replaceTrack(out).catch(() => {});
    showSelf();
    applySendMode();
  }
  // Back to the camera's own picture (back: its own size again, and its picture sent in place of the cut one).
  async function stopCrop(back = true) {
    const k = mine.crop;
    if (!k) return;
    mine.crop = null;
    k.alive = false;
    clearInterval(k.timer);
    if (back && call && call.pc) {
      const sender = videoSender(call.pc), track = cameraTrack();
      if (sender && sender.track === k.out) await sender.replaceTrack(track && track.readyState === "live" ? track : null).catch(() => {});
    }
    k.out.stop();
    k.v.srcObject = null;
    k.v.remove();
    if (back && k.source.readyState === "live") k.source.applyConstraints({ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }).catch(() => {});
    showSelf();
    if (back) applySendMode();
  }
  // Your own picture beside theirs: what the call sends (its middle part, while it's cut so).
  function showSelf() {
    if (call && local) $("self").srcObject = mine.crop ? new MediaStream([mine.crop.out]) : local;
  }

  // Their camera, from your side: asked of them; once they allow it, for the rest of the call.
  function zoomTheirs(up) {
    const c = call;
    if (!c || !c.dc || c.dc.readyState !== "open" || !c.remoteState || typeof c.remoteState.zoom !== "number") return;
    const z = nextStep(c.remoteState.zoom, up);
    if (Math.abs(z - c.remoteState.zoom) < 0.01) return;
    c.dc.send(JSON.stringify({ type: "zoom", level: z }));
    if (!c.theirZoomOk) $("callNote").textContent = `Asking ${c.peer.name} to let you zoom their camera…`;
  }
  // The other side asking to zoom your camera: Allow or Don't allow, asked each call.
  function zoomAsked(c, z) {
    if (c !== call || state.mode !== "in-call" || typeof z !== "number" || !Number.isFinite(z)) return;
    if (c.zoomAllowed) return setMyZoom(z, "them");
    c.zoomWanted = z;
    $("zoomAskText").textContent = `${c.peer.name} wants to zoom your camera to ${level(Math.max(1, Math.min(ZOOM_MAX, z)))}.`;
    $("zoomAsk").hidden = false;
  }
  function zoomAnswer(ok) {
    const c = call;
    $("zoomAsk").hidden = true;
    if (!c || !c.dc || c.dc.readyState !== "open") return;
    c.dc.send(JSON.stringify({ type: "zoom-reply", ok }));
    if (!ok) return;
    c.zoomAllowed = true;
    setMyZoom(c.zoomWanted, "them");
  }
  function zoomReplied(c, ok) {
    if (c !== call) return;
    if (ok) {
      c.theirZoomOk = true;
      if (/to let you zoom/.test($("callNote").textContent)) $("callNote").textContent = "";
    } else $("callNote").textContent = `${c.peer.name} didn't let you zoom their camera.`;
  }

  // The Zoom & picture panel as things are: their camera's zoom and picture as their side says (an app from before these
  // says neither: those rows can't be used then), yours.
  function showPic() {
    if (!call) return;
    const r = call.remoteState || {}, theirs = typeof r.zoom === "number";
    $("theirZoom").textContent = theirs ? level(r.zoom) : "—";
    $("theirOut").disabled = !theirs || r.zoom <= 1;
    $("theirIn").disabled = !theirs || r.zoom >= ZOOM_MAX;
    $("theirSharp").disabled = $("theirSmooth").disabled = !(r.send === "sharp" || r.send === "smooth");
    press("theirSharp", r.send === "sharp");
    press("theirSmooth", r.send === "smooth");
    $("mineZoom").textContent = level(mine.level);
    $("mineOut").disabled = mine.level <= 1;
    $("mineIn").disabled = mine.level >= ZOOM_MAX;
    press("mineSharp", sendMode === "sharp");
    press("mineSmooth", sendMode === "smooth");
    const theirRate = typeof r.cap === "number";
    $("theirRate").disabled = $("theirRateAuto").disabled = !theirRate;
    if (!sliding.has("theirRate")) {
      $("theirRate").value = theirRate ? r.rate || r.cap : 6;
      $("theirRateText").textContent = theirRate ? rateText(r.rate, r.cap, flow.in) : "—";
    }
    press("theirRateAuto", theirRate && !r.rate);
    if (!sliding.has("mineRate")) {
      $("mineRate").value = rateCap();
      $("mineRateText").textContent = rateText(sendRate, rateCap(), flow.out);
    }
    press("mineRateAuto", !sendRate);
  }
  function togglePic(open = $("picPanel").hidden) {
    if (open) toggleSound(false); // (one of the two at a time, in the same place)
    picSmall = false;
    $("picTab").hidden = true;
    $("picPanel").hidden = !open;
    watchFlow(open && !!call);
    $("picBtn").setAttribute("aria-expanded", String(open));
    $("picBtn").classList.toggle("on", open);
    showPic();
  }

  // Made small (the user, 2026-12-17: "can you make it so that in cluster call you can minimize the on screen setting?":
  // the button bar, Zoom & picture and your own picture, each to a small tab that brings it back; "Also make it so you
  // can expand your own picture": "Drag to any size"). Each call starts with all of them shown; the size your own
  // picture is dragged to is kept on this device (made to fit the call's window).
  let picSmall = false;
  function smallPic() {
    togglePic(false);
    picSmall = true;
    $("picTab").hidden = false;
    $("picBtn").classList.add("on"); // (still there: made small)
    $("picTab").focus();
  }
  function setBarSmall(small) {
    const bar = document.querySelector("#call .bar"), was = !bar.hidden;
    bar.hidden = small;
    $("barTab").hidden = !small;
    $("call").classList.toggle("bar-small", small);
    if (small && was) $("barTab").focus();
  }
  function setSelfSmall(small) {
    $("selfBox").hidden = small;
    $("selfTab").hidden = !small;
    if (small) $("selfTab").focus();
  }
  const SELF_KEY = "clusterCall.selfWidth", SELF_MIN = 72;
  // (the largest: the call's window less a margin, at its 4:3)
  function selfMax() {
    const b = $("call").getBoundingClientRect();
    return b.width ? Math.max(SELF_MIN, Math.min(b.width - 32, ((b.height - 32) * 4) / 3)) : 100000;
  }
  function setSelfWidth(w, keep) {
    w = Math.round(Math.max(SELF_MIN, Math.min(selfMax(), w)));
    $("selfBox").style.width = `${w}px`;
    $("selfBox").classList.add("sized");
    $("selfGrip").setAttribute("aria-valuenow", String(w));
    if (keep) localStorage.setItem(SELF_KEY, String(w));
  }
  function sizeSelf() {
    const w = Number(localStorage.getItem(SELF_KEY)) || 0;
    if (w) setSelfWidth(w, false);
    else {
      $("selfBox").style.width = "";
      $("selfBox").classList.remove("sized");
      $("selfGrip").setAttribute("aria-valuenow", String(Math.round($("selfBox").getBoundingClientRect().width)));
    }
    $("selfGrip").setAttribute("aria-valuemax", String(Math.round(selfMax())));
  }
  // (its corner away from the window's edge: dragged left or down, bigger; right or up, smaller; whichever it's moved
  // most. Arrow keys: up or right, bigger.)
  function wireSelf() {
    const grip = $("selfGrip"), box = $("selfBox");
    let drag = null;
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        grip.setPointerCapture(e.pointerId);
      } catch {}
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, w: box.getBoundingClientRect().width };
    });
    grip.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = drag.x - e.clientX, dy = ((e.clientY - drag.y) * 4) / 3;
      setSelfWidth(drag.w + (Math.abs(dx) >= Math.abs(dy) ? dx : dy), false);
    });
    const done = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      setSelfWidth(box.getBoundingClientRect().width, true);
    };
    grip.addEventListener("pointerup", done);
    grip.addEventListener("pointercancel", done);
    grip.addEventListener("keydown", (e) => {
      const step = { ArrowUp: 24, ArrowRight: 24, ArrowDown: -24, ArrowLeft: -24 }[e.key];
      if (!step) return;
      e.preventDefault();
      setSelfWidth(box.getBoundingClientRect().width + step, true);
    });
    addEventListener("resize", () => state.mode === "in-call" && sizeSelf());
    $("selfMin").addEventListener("click", () => setSelfSmall(true));
    $("selfTab").addEventListener("click", () => setSelfSmall(false));
    $("barMin").addEventListener("click", () => setBarSmall(true));
    $("barTab").addEventListener("click", () => setBarSmall(false));
    $("picMin").addEventListener("click", smallPic);
    $("picTab").addEventListener("click", () => togglePic(true));
  }

  // Your view of their picture: pinched, scrolled or dragged (double-tapped or double-clicked: zoomed in there, or back),
  // only on this screen.
  const viewBox = () => $("call").getBoundingClientRect();
  function showView() {
    $("remote").style.transform = view.s > 1 ? `translate(${view.x}px, ${view.y}px) scale(${view.s})` : "";
    $("viewZoom").hidden = view.s <= 1;
    $("viewZoom").textContent = `Your view ${level(view.s)} ✕`;
  }
  function resetView() {
    view.s = 1;
    view.x = view.y = 0;
    showView();
  }
  // Zoomed to s about the point (x, y) of the call's area (which stays put); moved by (dx, dy). Always covering it.
  function zoomView(s, x, y, dx = 0, dy = 0) {
    const b = viewBox();
    s = Math.max(1, Math.min(6, s));
    if (s <= 1.001) return resetView();
    view.x = x - (x - view.x) * (s / view.s) + dx;
    view.y = y - (y - view.y) * (s / view.s) + dy;
    view.s = s;
    view.x = Math.min(0, Math.max(b.width * (1 - s), view.x));
    view.y = Math.min(0, Math.max(b.height * (1 - s), view.y));
    showView();
  }
  function wireView() {
    const v = $("remote"), held = new Map();
    let pinch = null, tap = null, moved = 0;
    const at = (e) => {
      const b = viewBox();
      return { x: e.clientX - b.left, y: e.clientY - b.top };
    };
    const toggleAt = (p) => (view.s > 1 ? resetView() : zoomView(2.5, p.x, p.y));
    v.addEventListener("wheel", (e) => {
      if (state.mode !== "in-call") return;
      e.preventDefault();
      const p = at(e);
      zoomView(view.s * Math.exp(-e.deltaY / 400), p.x, p.y);
    }, { passive: false });
    v.addEventListener("dblclick", (e) => state.mode === "in-call" && toggleAt(at(e)));
    v.addEventListener("pointerdown", (e) => {
      if (state.mode !== "in-call") return;
      try {
        v.setPointerCapture(e.pointerId);
      } catch {}
      held.set(e.pointerId, at(e));
      moved = held.size > 1 ? 99 : 0;
      if (held.size === 2) {
        const [a, b] = [...held.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: view.s, m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      }
    });
    v.addEventListener("pointermove", (e) => {
      const was = held.get(e.pointerId);
      if (!was) return;
      const p = at(e);
      held.set(e.pointerId, p);
      moved += Math.abs(p.x - was.x) + Math.abs(p.y - was.y);
      if (held.size >= 2 && pinch) {
        const [a, b] = [...held.values()];
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        zoomView((pinch.s * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(pinch.d, 1), m.x, m.y, m.x - pinch.m.x, m.y - pinch.m.y);
        pinch.m = m;
      } else if (held.size === 1 && view.s > 1) zoomView(view.s, 0, 0, p.x - was.x, p.y - was.y);
    });
    const up = (e) => {
      if (!held.has(e.pointerId)) return;
      const p = held.get(e.pointerId);
      held.delete(e.pointerId);
      if (held.size < 2) pinch = null;
      // (a finger's double tap: a mouse has its double click)
      if (e.type !== "pointerup" || e.pointerType === "mouse" || moved > 12 || held.size) return;
      const now = performance.now();
      if (tap && now - tap.t < 350 && Math.hypot(p.x - tap.x, p.y - tap.y) < 40) {
        tap = null;
        toggleAt(p);
      } else tap = { t: now, x: p.x, y: p.y };
    };
    v.addEventListener("pointerup", up);
    v.addEventListener("pointercancel", up);
  }

  // ---------- Start ----------
  async function start() {
    $("refresh").addEventListener("click", refresh);
    $("answer").addEventListener("click", answer);
    $("decline").addEventListener("click", decline);
    $("cancel").addEventListener("click", cancelCall);
    $("hangup").addEventListener("click", hangup);
    $("mute").addEventListener("click", () => setMuted(!muted));
    $("cameraOff").addEventListener("click", () => setCameraOff(!cameraOff));
    $("callCamera").addEventListener("change", () => switchCamera($("callCamera").value));
    $("picBtn").addEventListener("click", () => togglePic());
    wireSound();
    // (Zoom & picture and Sound open above the button bar, however many rows of buttons it takes)
    const bar = document.querySelector("#call .bar");
    if (window.ResizeObserver) new ResizeObserver(() => bar.offsetHeight && $("call").style.setProperty("--bar", `${bar.offsetHeight}px`)).observe(bar);
    wireSelf();
    $("mineIn").addEventListener("click", () => setMyZoom(nextStep(mine.level, true)));
    $("mineOut").addEventListener("click", () => setMyZoom(nextStep(mine.level, false)));
    $("theirIn").addEventListener("click", () => zoomTheirs(true));
    $("theirOut").addEventListener("click", () => zoomTheirs(false));
    $("mineSharp").addEventListener("click", () => setSendMode("sharp"));
    $("mineSmooth").addEventListener("click", () => setSendMode("smooth"));
    $("theirSharp").addEventListener("click", () => askTheirMode("sharp"));
    $("theirSmooth").addEventListener("click", () => askTheirMode("smooth"));
    // (each picture's bitrate: its text follows the slider as it's moved, and it's set once let go)
    for (const [id, set] of [["mineRate", (v) => setSendRate(v)], ["theirRate", (v) => askTheirRate(v)]]) {
      const el = $(id), text = $(id + "Text");
      el.addEventListener("input", () => {
        sliding.add(id);
        text.textContent = `${mbps(cleanRate(el.value))} Mb/s`;
      });
      el.addEventListener("change", () => {
        sliding.delete(id);
        set(el.value);
      });
    }
    $("mineRateAuto").addEventListener("click", () => setSendRate(null));
    $("theirRateAuto").addEventListener("click", () => askTheirRate(null));
    $("zoomAllow").addEventListener("click", () => zoomAnswer(true));
    $("zoomDeny").addEventListener("click", () => zoomAnswer(false));
    $("viewZoom").addEventListener("click", resetView);
    wireView();
    if (screen) {
      $("fullBtn").addEventListener("click", toggleFull);
      $("pipBtn").addEventListener("click", startPip);
      screen.onChange(syncScreen);
    }
    $("camera").addEventListener("change", () => {
      chosen.camera = $("camera").value;
      localStorage.setItem("vc.camera", chosen.camera);
      showPreview();
    });
    $("mic").addEventListener("change", () => {
      chosen.mic = $("mic").value;
      localStorage.setItem("vc.mic", chosen.mic);
    });
    $("ringClosed").addEventListener("change", async () => {
      const s = await host.settings({ ringWhenClosed: $("ringClosed").checked });
      if (s && s.error) note(s.error, true);
    });
    if ($("webOn")) {
      $("webOn").addEventListener("change", async () => {
        showWebSwitch({ want: $("webOn").checked });
        const s = await host.settings({ web: $("webOn").checked });
        showWebSwitch(s && s.web);
      });
    }
    // (outside Tailscale)
    $("ringGuests").addEventListener("change", async () => {
      const on = $("ringGuests").checked;
      if (on && !(await ensureHome())) return void ($("ringGuests").checked = false);
      await outside.do("ring", { on });
    });
    $("inviteBtn").addEventListener("click", () => {
      $("inviteForm").hidden = false;
      $("inviteMade").hidden = true;
      try {
        $("inviteFrom").value = $("inviteFrom").value || localStorage.getItem("clusterCall.from") || "";
      } catch {}
      $("inviteLabel").focus();
    });
    $("inviteCancel").addEventListener("click", () => ($("inviteForm").hidden = true));
    $("inviteMake").addEventListener("click", makeInvite);
    $("inviteLabel").addEventListener("keydown", (e) => e.key === "Enter" && makeInvite());
    $("pairBtn").addEventListener("click", makePairing);
    $("linkAdd").addEventListener("click", () => addLink($("linkText").value, ""));
    $("linkText").addEventListener("keydown", (e) => e.key === "Enter" && addLink($("linkText").value, ""));
    $("guestName").addEventListener("change", () => outside && outside.do("guest-name", { name: $("guestName").value.trim() }));
    if (!host) {
      if (onWebsite) askForDevice();
      else note("Cluster Call works in its app, or on hand-tracker.com in a browser on your Tailscale network.", true);
      return;
    }
    host.onSignal((s) => onSignal(s).catch(() => {}));
    host.onShown((on) => {
      shown = on;
      if (state.mode === "idle") showPreview();
    });
    const hello = await host.hello();
    shown = !!hello.shown;
    me = hello.me;
    // (Cluster Call and Cluster's Call tab both on this device: the other app has its calls just now — this page points
    // to it; started again when that changes, once no call's going on here)
    const had = hello.host || null;
    if (host.onHost) {
      host.onHost((h) => {
        const changed = !!(h && h.host) !== !!(had && had.host) || (h && h.elsewhere) !== (had && had.elsewhere) || (!(h && h.host) && !!(h && h.otherInCall) !== !!(had && had.otherInCall));
        if (!changed) return;
        if (state.mode === "idle") location.reload();
        else reloadWhenIdle = true;
      });
    }
    if (had && !had.host && had.elsewhere) return showElsewhere(had);
    // (Ring when closed: said of the app this page is in — Cluster, in its Call tab)
    if (had && had.app && had.app !== "Cluster Call") {
      const label = $("ringClosed").closest("label");
      label.title = label.title.replace(/Cluster Call/g, had.app);
    }
    // (calls outside Tailscale: the app's own connection, or this page's: an iPhone's, the website's)
    if (OUT && !host.web) {
      if (desktop && desktop.outside) outside = nativeOutside({ call: (a, b) => desktop.outside(device, a, b), onChange: (cb) => desktop.onOutside(cb) });
      else if (phone && platform === "android") outside = nativeOutside({ call: (a, b) => phone.outside({ action: a, args: b }), onChange: (cb) => phone.addListener("outside", cb) });
      else {
        outside = pageOutside();
        outside.start();
        const h = hello.outside && hello.outside.home;
        if (h && h.id && h.key && outside.status().mode !== "member") await outside.do("home", { id: h.id, key: h.key });
      }
      outside.onChange(() => showDevices());
      if (outside.native) {
        outsideStatus = await outside.do("status").catch(() => null);
        if (!outsideStatus) outside = null; // (not in this app)
      }
    }
    $("me").textContent = host.web
      ? `${(me && me.name) || "This browser"}, through ${(hello.home && hello.home.name) || host.base.replace(/^https:\/\//, "")} · rings only while this page is open`
      : host.outsideOnly
        ? "Through hand-tracker.com · rings only while this page is open"
        : me && me.name ? `This device: ${me.name}` : "This device isn't on Tailscale: calls go through hand-tracker.com.";
    if (host.web) {
      const other = Object.assign(document.createElement("a"), { href: "#", textContent: " (through another device)" });
      other.onclick = (e) => {
        e.preventDefault();
        try {
          localStorage.removeItem(VIA_KEY);
        } catch {}
        location.hash = "";
        location.reload();
      };
      $("me").append(other);
    }
    showWebSwitch(hello.settings && hello.settings.web);
    $("ringClosed").checked = !!(hello.settings && hello.settings.ringWhenClosed);
    // (an iPhone rings only with the app open: no such choice there)
    if (hello.settings && hello.settings.canRingWhenClosed === false) $("ringClosed").closest("label").hidden = true;
    if (hello.error) note(hello.error, true);
    await fillDevices();
    navigator.mediaDevices.addEventListener("devicechange", () => fillDevices(true));
    showPreview();
    for (const s of hello.waiting || []) await onSignal(s).catch(() => {});
    // (an invite link or a pairing link this page was opened with)
    if (openedLink && outside) {
      history.replaceState(null, "", location.pathname + location.search);
      if (openedLink.kind === "pair") askToPair();
      else await addLink(`#guest=${openedLink.home}.${openedLink.invite}.${openedLink.secret}`, "");
    }
    // (the website, neither a guest's nor paired: how to use it through one of your devices on Tailscale, too)
    const st0 = outside && outside.status();
    if (host.outsideOnly && !openedLink && st0 && st0.mode === "none" && !(st0.guestOf || []).length) askForDevice();
    await refresh();
    setInterval(() => {
      if (state.mode === "idle" && !document.hidden) refresh();
    }, 30000);
  }

  // The other app on this device has its calls ("Point to Cluster Call", the user's choice for both open): said, with
  // its window a button away; nothing else here meanwhile.
  function showElsewhere(h) {
    const what = platform === "android" ? "phone" : "computer";
    $("elsewhereText").textContent = h.otherInCall
      ? `${h.elsewhere} is in a call on this ${what}: calls come here once it's over.`
      : `${h.elsewhere} is open on this ${what}, so calls ring there.`;
    $("elsewhereOpen").textContent = `Open ${h.elsewhere}`;
    $("elsewhereOpen").onclick = () => Promise.resolve(host.showOther && host.showOther()).catch(() => {});
    $("elsewhere").hidden = false;
    document.querySelector(".home").hidden = true;
    $("me").textContent = me && me.name ? `This device: ${me.name}` : "";
  }

  // (a pairing link opened in a browser: this browser named, then paired)
  function askToPair() {
    const box = $("pairHere");
    box.hidden = false;
    $("pairName").value = browserName();
    $("pairGo").onclick = async () => {
      $("pairGo").disabled = true;
      const ok = await addLink(`#pair=${openedLink.home}.${openedLink.code}`, $("pairName").value.trim());
      $("pairGo").disabled = false;
      if (ok) box.hidden = true;
    };
  }

  // (no device known to go through yet, on hand-tracker.com: its address asked for)
  function askForDevice() {
    const n = $("note");
    n.className = "note";
    n.textContent = "On hand-tracker.com, Cluster Call works through one of your computers or Pis on Tailscale: in its Cluster Call app, " +
      "turn on Use from hand-tracker.com and open the link it shows. Or type that device's Tailscale name here: ";
    const input = Object.assign(document.createElement("input"), { type: "text", placeholder: "pi.your-tailnet.ts.net", spellcheck: false, autocapitalize: "off" });
    input.setAttribute("aria-label", "Your device's Tailscale name");
    const go = Object.assign(document.createElement("button"), { textContent: "Use it" });
    go.onclick = () => {
      location.hash = `via=${encodeURIComponent(input.value.trim())}`;
      location.reload();
    };
    input.addEventListener("keydown", (e) => e.key === "Enter" && go.click());
    n.append(input, " ", go);
  }

  // A computer's Use from hand-tracker.com switch (electron/cluster-call.js): its HTTPS address, the link to open, or why not.
  function showWebSwitch(w) {
    const label = $("webLabel");
    if (!label) return;
    label.hidden = !w;
    if (!w) return;
    $("webOn").checked = !!w.want;
    const line = $("webLine");
    line.hidden = !w.want;
    line.replaceChildren();
    if (w.error) line.append(`⚠ ${w.error}`);
    else if (w.link) line.append(Object.assign(document.createElement("a"), { href: w.link, target: "_blank", rel: "noopener", textContent: "Open hand-tracker.com/cluster-call.html" }), ` (through https://${w.address})`);
    else if (w.want) line.append("Turning on…");
  }

  window.__clusterCall = {
    state: () => ({
      mode: state.mode,
      peer: call ? call.peer.name : null,
      muted,
      cameraOff,
      remote: call && call.remoteState ? { ...call.remoteState } : null,
      note: $("note").textContent,
      devices: list.map((d) => ({ name: d.name, app: d.app, online: d.online, ...(d.to ? { web: true } : {}), ...(d.outside ? { outside: d.outside } : {}), ...(d.owner ? { owner: d.owner } : {}) })),
      web: host && host.web ? { base: host.base, me: me && me.name } : null,
      connection: call && call.pc ? call.pc.connectionState : null,
      screen: screen ? { pip: screen.inPip(), full: screen.isFull(), pipButton: !$("pipBtn").hidden, fullButton: !$("fullBtn").hidden } : null,
      small: { bar: !$("barTab").hidden, pic: picSmall, sound: !$("soundTab").hidden, self: !$("selfTab").hidden, selfWidth: Math.round($("selfBox").getBoundingClientRect().width) },
      outside: outside ? (() => {
        const st = outside.status() || {};
        return { mode: st.mode, home: st.home || null, state: st.state, why: st.why || st.error || "", ring: !!st.ring, people: (st.people || []).map((p) => ({ name: p.name, as: p.as, said: p.said })),
          invites: (st.invites || []).map((i) => ({ id: i.id, label: i.label, from: i.from, online: i.online, link: i.link })),
          paired: (st.paired || []).map((p) => ({ id: p.id, name: p.name, online: p.online })),
          guestOf: (st.guestOf || []).map((g) => ({ from: g.from, state: g.state, available: g.available, why: g.why })), note: $("outsideNote").textContent, link: $("linkNote").textContent };
      })() : null,
    }),
    // (the checks: an outside action, as the page's buttons do it)
    outside: (action, args) => (outside ? (action === "add-link" ? addLink(args.text, args.name || "") : outside.do(action, args)) : null),
    call: (name) => {
      const d = list.find((x) => x.name === name);
      if (d) startCall(d);
      return !!d;
    },
    callGuest: (label) => {
      const st = outside && outside.status();
      const inv = st && (st.invites || []).find((i) => i.label === label);
      const here = inv && (st.people || []).find((p) => p.as === "guest" && p.invite === inv.id);
      if (here) startCall({ name: label, address: here.address, outside: "guest", os: "guest" });
      return !!here;
    },
    knock: (from) => {
      const st = outside && outside.status();
      const g = st && (st.guestOf || []).find((x) => !from || x.from === from);
      if (g) knockCall(g);
      return !!g;
    },
    // What's coming in: video frames decoded, sound packets received (and how loud, 0-1).
    async received() {
      if (!call || !call.pc) return null;
      const out = { frames: 0, width: 0, audioPackets: 0, audioLevel: 0, sent: 0, videoPackets: 0 };
      (await call.pc.getStats()).forEach((r) => {
        if (r.type === "outbound-rtp" && r.kind === "video") out.sent = r.framesEncoded || 0;
        if (r.type !== "inbound-rtp") return;
        if (r.kind === "video") {
          out.frames = r.framesDecoded || 0;
          out.width = r.frameWidth || 0;
          out.videoPackets = r.packetsReceived || 0;
        } else if (r.kind === "audio") {
          out.audioPackets = r.packetsReceived || 0;
          out.audioLevel = r.audioLevel || 0;
        }
      });
      return out;
    },
    // (what's set up, when something doesn't come)
    // (zoom and how sharp: your view of their picture; your camera's zoom and how it's done; your picture as it's sent)
    view: () => ({ s: view.s, x: view.x, y: view.y, transform: $("remote").style.transform }),
    zoom: () => {
      const t = cameraTrack(), own = nativeZoom(t);
      let now = null;
      try {
        now = own && t.getSettings ? t.getSettings().zoom : null;
      } catch {}
      return { level: mine.level, by: mine.by, sending: mine.crop ? "cut" : "camera", asked: !$("zoomAsk").hidden, askText: $("zoomAskText").textContent,
        selfCut: !!(mine.crop && $("self").srcObject && $("self").srcObject.getVideoTracks()[0] === mine.crop.out), own: own ? { min: own.min, max: own.max, now } : null };
    },
    cutOnly: (on) => (cutOnly = !!on),
    // (sound: the volumes, what's heard on, and what's sent; webOnly: their voice through Web Audio, as on an iPhone)
    sound: () => {
      const v = $("remote"), sender = call && call.pc ? soundSender(call.pc) : null, mic = local ? local.getAudioTracks()[0] : null, t = sender && sender.track;
      const e = sender ? (sender.getParameters().encodings || [])[0] || {} : {};
      return { hear: sound.hear, micVolume: sound.mic, speaker: sound.speaker, open: !$("soundPanel").hidden, volume: v.volume, quiet: v.muted, sink: v.sinkId || "", hearing: hearing ? hearing.gain.gain.value : null, micNow, mic: mic ? `${mic.label}:${mic.readyState}` : null,
        sends: !t ? "nothing" : t === mic ? "microphone" : mix && t === mix.track ? "mix" : "other", parts: mix ? Object.keys(mix.parts).filter((k) => mix.parts[k]) : [], shared: shared ? shared.readyState : null,
        maxBitrate: e.maxBitrate || null, mics: [...$("callMic").options].map((o) => [o.value, o.textContent]), speakers: [...$("callSpeaker").options].map((o) => [o.value, o.textContent]),
        rows: { speaker: !$("callSpeakerRow").hidden, computer: !$("pcSoundRow").hidden }, sub: $("soundSub").textContent };
    },
    webOnly: (on) => {
      canSetVolume = !on;
      hear();
    },
    sending() {
      const sender = call && call.pc ? videoSender(call.pc) : null;
      if (!sender) return null;
      const p = sender.getParameters(), e = (p.encodings || [])[0] || {};
      return { mode: sendMode, pref: sendPref, rate: sendRate, ratePref, degradation: p.degradationPreference || null, maxBitrate: e.maxBitrate || null, hint: sender.track ? sender.track.contentHint : null,
        cut: !!(mine.crop && sender.track === mine.crop.out) };
    },
    debug() {
      if (!call || !call.pc) return null;
      return {
        transceivers: call.pc.getTransceivers().map((t) => ({ mid: t.mid, dir: t.direction, cur: t.currentDirection, send: t.sender.track ? `${t.sender.track.kind}:${t.sender.track.readyState}:${t.sender.track.enabled}:${t.sender.track.muted}` : null, recv: t.receiver.track ? `${t.receiver.track.kind}:${t.receiver.track.readyState}:${t.receiver.track.muted}` : null })),
        local: local ? local.getTracks().map((t) => `${t.kind}:${t.label}:${t.readyState}`) : null,
        remote: $("remote").srcObject ? $("remote").srcObject.getTracks().map((t) => `${t.kind}:${t.readyState}:${t.muted}`) : null,
        sdp: call.pc.localDescription ? call.pc.localDescription.sdp : null,
        remoteSdp: call.pc.remoteDescription ? call.pc.remoteDescription.sdp : null,
      };
    },
  };

  start().catch((e) => note(`Cluster Call couldn't start: ${e.message}`, true));
})();
