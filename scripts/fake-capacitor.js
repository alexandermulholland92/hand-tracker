/**
 * fake-capacitor.js — preload for check-android.js. Stands in for Capacitor's
 * native bridge so the Android code paths (mobile-bridge.js and app.js) can run
 * in desktop Chromium: an in-memory Filesystem plugin and a Share plugin that
 * behave like the real ones' JavaScript API, recording every call.
 */

(function () {
  const files = new Map(); // "Hand Tracker/name.ext" -> Uint8Array
  const calls = [];
  const shared = [];
  const ROOT_URI = "file:///storage/emulated/0/Documents/";

  const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const decode = (data, encoding) => (encoding === "utf8" ? new TextEncoder().encode(data) : fromBase64(data));
  const uriFor = (path) => ROOT_URI + path.split("/").map(encodeURIComponent).join("/");
  const checkDir = (directory) => {
    if (directory !== "DOCUMENTS") throw new Error(`unexpected directory ${directory}`);
  };

  const Filesystem = {
    async stat({ path, directory }) {
      checkDir(directory);
      calls.push(["stat", path]);
      if (!files.has(path)) throw new Error("File does not exist");
      return { type: "file", size: files.get(path).length, uri: uriFor(path) };
    },
    async writeFile({ path, directory, data, encoding, recursive }) {
      checkDir(directory);
      calls.push(["writeFile", path, encoding || "base64", !!recursive]);
      if (!recursive && path.includes("/")) throw new Error("Parent folder doesn't exist");
      files.set(path, decode(data, encoding));
      return { uri: uriFor(path) };
    },
    async appendFile({ path, directory, data, encoding }) {
      checkDir(directory);
      calls.push(["appendFile", path, encoding || "base64"]);
      const prev = files.get(path) || new Uint8Array(0);
      const add = decode(data, encoding);
      const next = new Uint8Array(prev.length + add.length);
      next.set(prev);
      next.set(add, prev.length);
      files.set(path, next);
    },
    async getUri({ path, directory }) {
      checkDir(directory);
      return { uri: uriFor(path) };
    },
  };
  const Share = {
    async share(options) {
      shared.push(options);
      return {};
    },
  };

  // A plugin's listeners: addListener(event, cb) -> Promise<{ remove }>, as Capacitor's.
  const events = () => {
    const map = new Map();
    return {
      addListener(event, cb) {
        if (!map.has(event)) map.set(event, new Set());
        map.get(event).add(cb);
        return Promise.resolve({ remove: async () => map.get(event).delete(cb) });
      },
      emit(event, value) {
        for (const cb of map.get(event) || []) cb(value);
      },
    };
  };

  // NatNet (NatNetPlugin.java): real UDP sockets (Node's, in this preload), the same rules:
  // every packet but frames, which come at most 30 a second; every frame kept while recording.
  const NatNet = (() => {
    const dgram = require("dgram");
    const ev = events();
    let sockets = [], server = null, commandPort = 1510, lastFrame = 0, recording = null, finished = Buffer.alloc(0), count = 0;
    const handle = (msg) => {
      if (msg.length < 4) return;
      if (msg.readUInt16LE(0) === 7) {
        if (recording) {
          const head = Buffer.alloc(4);
          head.writeUInt32LE(msg.length);
          recording.push(head, Buffer.from(msg));
          count++;
        }
        const now = Date.now();
        if (now - lastFrame < 33) return;
        lastFrame = now;
      }
      ev.emit("packet", { data: msg.toString("base64") });
    };
    const stop = async () => {
      for (const s of sockets) {
        try {
          s.close();
        } catch {
          // closed
        }
      }
      sockets = [];
    };
    return {
      addListener: ev.addListener,
      async start({ server: host, multicast = true, multicastAddress = "239.255.42.99", commandPort: cp = 1510, dataPort = 1511 }) {
        await stop();
        calls.push(["natnet.start", host, multicast]);
        server = host;
        commandPort = cp;
        const cmd = dgram.createSocket({ type: "udp4", reuseAddr: true });
        sockets.push(cmd);
        cmd.on("message", handle);
        await new Promise((r) => cmd.bind(0, r));
        if (multicast) {
          const data = dgram.createSocket({ type: "udp4", reuseAddr: true });
          sockets.push(data);
          data.on("message", handle);
          await new Promise((r) => data.bind(dataPort, r));
          data.addMembership(multicastAddress, "127.0.0.1");
        }
        return { port: cmd.address().port };
      },
      async send({ data }) {
        if (!sockets[0]) throw new Error("Not started");
        sockets[0].send(Buffer.from(data, "base64"), commandPort, server);
      },
      stop,
      async recordStart() {
        recording = [];
        count = 0;
      },
      async recordStop() {
        finished = Buffer.concat(recording || []);
        recording = null;
        return { count, bytes: finished.length, full: false };
      },
      async recordRead({ offset = 0, length = 3 << 20 }) {
        calls.push(["natnet.recordRead", offset, length]);
        return { data: finished.subarray(offset, offset + length).toString("base64") };
      },
    };
  })();

  // Remote (RemotePlugin.java): web requests with a cookie jar (the WebView's, on a phone),
  // a sign-in "window" that loads the page (the stand-in dashboards sign in by themselves),
  // secrets in memory, and /__fleet/ pictures served by check-android.js's app:// handler
  // (it's told the site and the cookie, as the plugin's own handler knows them). A computer's
  // Bluetooth network (BtNet.java) as the check sets it in localStorage "__fakeBtNet" ({ on,
  // port, device }: 10.43.0.1 is then that port here, its requests marked X-Fake-Bt), with the
  // passwords kept there too (each page load is a new copy of this).
  const Remote = (() => {
    const BT_ADDR = "10.43.0.1";
    const btNet = () => {
      try {
        return JSON.parse(localStorage.getItem("__fakeBtNet") || "null") || { on: false };
      } catch {
        return { on: false };
      }
    };
    const btSlot = () => `__fakeBtPw:${(btNet().device && btNet().device.id) || "any"}`;
    const okPassword = (pw) => typeof pw === "string" && pw.length >= 8 && pw.length <= 63 && /^[\x20-\x7e]+$/.test(pw);
    const http = require("http"), https = require("https");
    const { ipcRenderer } = require("electron");
    const ev = events();
    const jar = new Map(); // origin -> Map(name -> value)
    const secrets = new Map();
    let fleetSite = null;
    const cookieFor = (url) => [...(jar.get(new URL(url).origin) || new Map())].map(([k, v]) => `${k}=${v}`).join("; ");
    const tellFleet = () => ipcRenderer.send("fake-remote:fleet", { site: fleetSite, cookie: fleetSite ? cookieFor(fleetSite) : "" });
    const request = ({ url, method = "GET", headers = {}, body, cookies = false, followRedirects = true }, hops = 0) =>
      new Promise((resolve, reject) => {
        const u = new URL(url);
        const h = { ...headers };
        if (cookies && cookieFor(url)) h.Cookie = cookieFor(url);
        const req = (u.protocol === "https:" ? https : http).request(u, { method, headers: h }, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            if (cookies) {
              for (const c of [].concat(res.headers["set-cookie"] || [])) {
                const [pair] = c.split(";");
                const i = pair.indexOf("=");
                if (!jar.has(u.origin)) jar.set(u.origin, new Map());
                jar.get(u.origin).set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
              }
              if (fleetSite) tellFleet();
            }
            if (followRedirects && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
              resolve(request({ url: new URL(res.headers.location, url).href, method: "GET", headers, cookies, followRedirects }, hops + 1));
              return;
            }
            const out = {};
            for (const [k, v] of Object.entries(res.headers)) if (k !== "set-cookie") out[k] = [].concat(v).join(", ");
            resolve({ status: res.statusCode, headers: out, body: Buffer.concat(chunks).toString("utf8") });
          });
        });
        req.on("error", reject);
        if (body != null) req.write(body);
        req.end();
      });
    return {
      addListener: ev.addListener,
      async request(opts) {
        calls.push(["remote.request", opts.url, !!opts.cookies]);
        return request(opts);
      },
      // The remote recording page's requests to a computer: plain HTTP to name:port, only its own.
      // connectMs: how long to wait for it to answer at all (500 ms to 10 s), as the apps' own.
      async rigRequest({ rig, path, method = "GET", body = "", bodyBase64 = "", key = "", connectMs = 10000 }) {
        calls.push(["remote.rigRequest", rig, path, method]);
        // The same rules as the app (remote-record.js's list, which RemotePlugin.java copies).
        const { RIG_HOST, RIG_PATH, MODEL_POST, MODEL_UPLOAD } = require("../electron/remote-record.js");
        const m = RIG_HOST.exec(rig || "");
        if (!m || !RIG_PATH.test(path) || (method === "POST") !== (path === "/api/command" || path === "/api/talk" || MODEL_POST.test(path))) throw new Error("Not a remote recording request.");
        const upload = MODEL_UPLOAD.test(path), sent = upload ? Buffer.from(bodyBase64, "base64") : Buffer.from(body);
        if (upload ? !bodyBase64 || sent.length > 16 << 20 : bodyBase64 || body.length > 8192) throw new Error("Too long.");
        let host = m[1].replace(/^\[|\]$/g, ""), port = Number(m[5]);
        const headers = {};
        let sentPassword = false;
        if (host === BT_ADDR) {
          const net = btNet();
          if (!net.on) throw Object.assign(new Error("This phone isn't on a computer's Bluetooth network."), { code: "BT_NETWORK_OFF" });
          if (net.blocked) throw Object.assign(new Error("A VPN on this phone (such as Tailscale) keeps Hand Tracker off the computer's Bluetooth network."), { code: "BT_NETWORK_BLOCKED" });
          host = "127.0.0.1";
          port = net.port;
          headers["X-Fake-Bt"] = "1";
          const pw = localStorage.getItem(btSlot());
          if (pw) {
            headers["X-Bluetooth-Password"] = pw;
            sentPassword = true;
          }
        }
        return new Promise((resolve, reject) => {
          if (/^[A-Za-z0-9_-]{8,64}$/.test(key)) headers["X-Key"] = key;
          if (method === "POST") Object.assign(headers, { "Content-Type": upload ? "application/octet-stream" : "application/json", "Content-Length": sent.length });
          const req = http.request({ host, port, path, method, headers, timeout: /^\/api\/(model|signs)\//.test(path) ? 60000 : 10000 }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode, type: String(res.headers["content-type"] || ""), body: Buffer.concat(chunks).toString("base64"), sentPassword }));
          });
          req.on("timeout", () => req.destroy(new Error("No answer.")));
          const connecting = setTimeout(() => req.destroy(new Error("Can't reach it.")), Math.max(500, Math.min(10000, Number(connectMs) || 10000)));
          req.on("socket", (sock) => (sock.connecting ? sock.once("connect", () => clearTimeout(connecting)) : clearTimeout(connecting)));
          req.on("close", () => clearTimeout(connecting));
          req.on("error", reject);
          if (method === "POST") req.write(sent);
          req.end();
        });
      },
      async signIn({ url, mode, checkUrl }) {
        calls.push(["remote.signIn", url, mode]);
        await request({ url, cookies: true });
        if (mode === "cookie") {
          for (let i = 0; i < 20; i++) {
            const r = await request({ url: checkUrl, cookies: true, followRedirects: false });
            if (r.status === 200 && /json/.test(r.headers["content-type"] || "")) return {};
            await new Promise((done) => setTimeout(done, 250));
          }
        }
        throw new Error("Sign-in window closed before signing in.");
      },
      async clearCookies() {
        jar.clear();
        tellFleet();
      },
      async secretSet({ key, value }) {
        secrets.set(key, value);
      },
      async secretGet({ key }) {
        return secrets.has(key) ? { value: secrets.get(key) } : {};
      },
      async secretRemove({ key }) {
        secrets.delete(key);
      },
      async bluetoothNetwork({ ask = false } = {}) {
        calls.push(["remote.bluetoothNetwork", !!ask]);
        const net = btNet();
        return { on: !!net.on, address: net.on ? "10.43.0.7" : "", device: net.on ? net.device || null : null, permission: true, password: !!(net.on && localStorage.getItem(btSlot())), blocked: !!(net.on && net.blocked) };
      },
      async bluetoothSetPassword({ password }) {
        calls.push(["remote.bluetoothSetPassword"]);
        if (!okPassword(password)) throw new Error("A Bluetooth password is 8 to 63 letters, digits, symbols or spaces.");
        localStorage.setItem(btSlot(), password);
      },
      async bluetoothForgetPassword() {
        calls.push(["remote.bluetoothForgetPassword"]);
        localStorage.removeItem(btSlot());
      },
      async openBluetoothSettings() {
        calls.push(["remote.openBluetoothSettings"]);
      },
      async streamRegister({ id, url }) {
        calls.push(["remote.streamRegister", id, url]);
      },
      async streamForget({ id }) {
        calls.push(["remote.streamForget", id]);
      },
      async fleetConfigure({ site }) {
        fleetSite = site || null;
        tellFleet();
      },
      _emit: ev.emit,
    };
  })();

  // Udp (UdpPlugin.java): a real UDP socket (Node's).
  const Udp = (() => {
    const dgram = require("dgram");
    const ev = events();
    let socket = null;
    return {
      addListener: ev.addListener,
      async open() {
        if (!socket) {
          socket = dgram.createSocket("udp4");
          socket.on("message", (msg, rinfo) => ev.emit("packet", { data: msg.toString("base64"), host: rinfo.address, port: rinfo.port }));
          await new Promise((r) => socket.bind(0, r));
        }
        return { port: socket.address().port };
      },
      async send({ data, host, port }) {
        if (!socket) throw new Error("Not open");
        calls.push(["udp.send", host, port]);
        socket.send(Buffer.from(data, "base64"), port, host);
      },
      async close() {
        if (socket) socket.close();
        socket = null;
      },
    };
  })();

  // PhoneControl (PhoneControlPlugin.java): both permissions given (unless a check says not), on
  // Android 14; start and stop recorded.
  const PhoneControl = (() => {
    const ev = events();
    let running = false, accessibility = true;
    const status = async () => ({ overlay: true, accessibility, running, sdk: 34 });
    return {
      addListener: ev.addListener,
      status,
      async openOverlaySettings() {
        calls.push(["phoneControl.openOverlaySettings"]);
      },
      async openAccessibilitySettings() {
        calls.push(["phoneControl.openAccessibilitySettings"]);
      },
      async openAppInfo() {
        calls.push(["phoneControl.openAppInfo"]);
      },
      _setAccessibility(on) {
        accessibility = on;
      },
      async start({ settings }) {
        calls.push(["phoneControl.start", settings]);
        running = true;
        return status();
      },
      async stop() {
        calls.push(["phoneControl.stop"]);
        running = false;
        ev.emit("stopped", {});
        return status();
      },
      async mirror({ on }) {
        calls.push(["phoneControl.mirror", on]);
        return status();
      },
      // As when the control window's × is tapped.
      _stoppedOutside() {
        running = false;
        ev.emit("stopped", {});
      },
    };
  })();

  // The control window's bridge (PhoneControlService.java's HandControl), on phone-control.html:
  // every call recorded, all carried out.
  if (/phone-control\.html$/.test(location.pathname)) {
    const did = (name) => (...args) => {
      calls.push([`hand.${name}`, ...args]);
      return "";
    };
    window.HandControl = {
      pointer: did("pointer"), button: did("button"), wheel: did("wheel"), swipe: did("swipe"), key: did("key"), text: did("text"),
      web: (json) => (calls.push(["hand.web", json]), JSON.stringify({ status: 200 })),
      status: () => {}, stop: did("stop"),
    };
  }

  // As Capacitor's own bridge on a phone has them: Capacitor.Plugins.<name>, and no
  // SentryWatch (SentryWatchPlugin.java): Sentry mode's alerts on this phone; here it only
  // remembers what it was asked (the service itself is the phone's).
  const SentryWatch = (() => {
    let state = { on: false, rigs: [] };
    return {
      start: async ({ rigs }) => {
        const list = (rigs || []).filter((r) => /^[A-Za-z0-9.\[\]:-]{1,200}:\d{1,5}$/.test(r.rig));
        if (!list.length) throw new Error("No computers to watch: open one in Remote recording first.");
        state = { on: true, rigs: list.map((r) => r.rig), keys: list.map((r) => r.key || "") };
        return { on: true, rigs: state.rigs };
      },
      stop: async () => ((state = { on: false, rigs: state.rigs }), { on: false, rigs: state.rigs }),
      status: async () => ({ on: state.on, rigs: state.rigs }),
      _state: () => state,
    };
  })();

  // RigServer (RigServerPlugin.java): remote recording on the phone itself. Played by the
  // desktop app's own server (electron/remote-record.js: the same rules), whose requests go to
  // the page as "command" events, answered with result().
  const RigServer = (() => {
    const fs = require("fs"), path = require("path");
    const { RemoteRecordServer } = require("../electron/remote-record.js");
    const ev = events();
    const pending = new Map();
    let server = null, asked = 0, btPassword = false, testLink = null;
    const kept = new Map(); // (the iPhone app's Keychain)
    const page = (name) => fs.readFileSync(path.join(__dirname, "..", name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8");
    const ask = (action, extra) => new Promise((resolve) => {
      const id = ++asked;
      pending.set(id, resolve);
      ev.emit("command", { ...extra, id, action });
      setTimeout(() => pending.delete(id) && resolve({ ok: false, message: "Hand Tracker didn't answer." }), 30000);
    });
    const off = { on: false, port: null, addresses: [], urls: [], viewer: null };
    return {
      addListener: ev.addListener,
      async start({ key }) {
        calls.push(["rig.start"]);
        if (!server) {
          server = new RemoteRecordServer({ keyStore: { load: () => key, save: () => {} }, host: "Test phone", hotspot: () => null, page, ask, onWantPreviews: (w) => ev.emit("wantPreviews", w) });
          server.on("status", (st) => ev.emit("status", st));
          await server.start();
        }
        return server.status();
      },
      async stop() {
        calls.push(["rig.stop"]);
        if (server) server.stop();
        server = null;
        return off;
      },
      async status() {
        return server ? server.status() : off;
      },
      // The room left in Documents and the battery: a phone with 52 GB of 128 free, its battery at
      // 62%, draining 400 mA with 2400 mAh left (6 hours), at 31.4 °C.
      async storage() {
        return { free: 52e9, total: 128e9, battery: { level: 0.62, charging: false, currentUa: -400000, chargeUah: 2400000 }, temperature: { c: 31.4, of: "battery", overheat: false } };
      },
      // Over Bluetooth (BtRigLink.java): its password kept, nothing advertised here.
      async bluetooth() {
        return { available: true, on: !!server && !!btPassword, error: "", password: btPassword ? "set" : null };
      },
      async setBluetoothPassword({ password }) {
        if (typeof password !== "string" || password.length < 8 || password.length > 63) throw new Error("A Bluetooth password is 8 to 63 characters.");
        calls.push(["rig.setBluetoothPassword"]);
        btPassword = true;
        return { available: true, on: !!server, error: "", password: "set" };
      },
      async setKey({ key }) {
        server.key = key;
        return server.status();
      },
      // The iPhone app keeps the key in its Keychain (RigServer.swift's secretGet / secretSet).
      async secretGet({ key }) {
        return kept.has(key) ? { value: kept.get(key) } : {};
      },
      async secretSet({ key, value }) {
        kept.set(key, value);
      },
      // The iPhone app's self-test of its Bluetooth link with no Bluetooth (RigServer.swift's
      // linkTest): the link here is bluetooth-link.js's, relayed to this server.
      async linkTest({ password }) {
        const { BluetoothLink, makeSecret } = require("../electron/bluetooth-link.js");
        const secret = makeSecret(password);
        testLink = new BluetoothLink({ name: "Test phone", secret: () => secret, relay: (r) => server.relay(r), send: (f) => ev.emit("linkTestFrame", { frame: Buffer.from(f).toString("base64") }) });
        return { info: testLink.info().toString("base64") };
      },
      async linkTestWrite({ device, frame, mtu }) {
        if (!testLink) throw new Error("No link test.");
        testLink.received(device, Buffer.from(frame, "base64"), mtu);
      },
      async setState({ state }) {
        if (server) server.setState(JSON.parse(state));
      },
      async setPreview({ i, jpeg }) {
        if (server) server.setPreview(i, Buffer.from(jpeg, "base64"));
      },
      async result({ id, result }) {
        const done = pending.get(id);
        if (done) {
          pending.delete(id);
          done(JSON.parse(result));
        }
      },
    };
  })();

  // BtHid (BtHidPlugin.java): this phone as a Bluetooth mouse and keyboard. Here an iPhone
  // ("Test iPhone") connects a moment after it starts; every report sent is kept.
  const BtHid = (() => {
    const ev = events();
    let state = { state: "off", device: "", message: "" };
    const set = (s) => ((state = { ...state, ...s }), ev.emit("status", { ...state }), { ...state });
    const reports = [];
    return {
      addListener: ev.addListener,
      async start({ map }) {
        calls.push(["btHid.start", (map || "").length]);
        set({ state: "waiting", device: "" });
        setTimeout(() => set({ state: "connected", device: "Test iPhone" }), 300);
        return { ...state };
      },
      async send({ id, data }) {
        reports.push([id, Array.from(atob(data), (c) => c.charCodeAt(0))]);
        return { sent: state.state === "connected" };
      },
      async stop() {
        calls.push(["btHid.stop"]);
        return set({ state: "off", device: "" });
      },
      async visible() {
        calls.push(["btHid.visible"]);
        return { ...state };
      },
      async status() {
        return { ...state };
      },
      _reports: reports,
    };
  })();

  // HandBrowser (the iPhone app's HandBrowser.swift), for ?fakeplatform=ios: the browser is an
  // iframe over the whole page showing stand-in websites (a long page with a link, the page it
  // leads to, with a text box), with the page's pointer script put in each, as the real one
  // does. A link clicked there opens the next stand-in page. The app's small window can't be
  // made here (the page is the app), so layout() reports where the real one puts it, worked out
  // the same way, and it moves away from the pointer the same way.
  const HandBrowser = (() => {
    const ev = events();
    let frame = null, script = "", url = "", history = [], app = true, aspect = 0.75, right = true, keyboard = 0;
    const PAGES = {
      "https://example.com/": '<title>Example Domain</title><h1>Example Domain</h1><p style="margin-top:40vh"><a id="more" href="https://www.iana.org/help/example-domains">Learn more</a></p><div style="height:300vh"></div>',
      "https://www.iana.org/help/example-domains": '<title>Example Domains</title><h1>Example Domains</h1><input id="box" style="margin-top:30vh;width:60vw;height:40px" />',
    };
    const state = () => ({ open: !!frame, app: !frame || app, url, title: frame && frame.contentDocument ? frame.contentDocument.title : "", loading: false, error: "" });
    const pip = () => {
      const sw = innerWidth, sh = innerHeight, a = Math.max(0.45, Math.min(aspect, 2.2));
      const w = Math.max(120, Math.sqrt(sw * sh * 0.09 * a)), h = w / a;
      return [right ? sw - 10 - w : 10, 10, w, h];
    };
    const load = (to) =>
      new Promise((resolve) => {
        url = new URL(to).href;
        frame.onload = () => {
          const w = frame.contentWindow;
          w.document.addEventListener("click", (e) => {
            const a = e.target.closest && e.target.closest("a");
            if (!a) return;
            e.preventDefault();
            history.push(url);
            load(a.href);
          }, true);
          w.eval(script);
          ev.emit("page", state());
          resolve();
        };
        frame.srcdoc = PAGES[url] || `<title>Not found</title><p>${url}</p>`;
      });
    return {
      addListener: ev.addListener,
      async open({ url: to, aspect: a, script: s }) {
        calls.push(["handBrowser.open", to, a, (s || "").length]);
        script = s;
        if (a > 0) aspect = a;
        if (!frame) {
          frame = document.createElement("iframe");
          Object.assign(frame.style, { position: "fixed", inset: "0", width: "100%", height: "100%", border: "0", zIndex: "2147483000", background: "#fff" });
          document.body.appendChild(frame);
        }
        frame.hidden = false;
        app = false;
        load(to);
        return state();
      },
      async show({ app: full }) {
        calls.push(["handBrowser.show", !!full]);
        app = !!full || !frame;
        if (frame) frame.hidden = app;
        ev.emit("page", state());
        return state();
      },
      // (The keyboard: the website and the app full end at its top, as the real one has them.)
      async layout() {
        const screen = [innerWidth, innerHeight], site = frame && !app, h = innerHeight - keyboard;
        return { screen, browser: site ? [0, 0, innerWidth, h] : null, app: site ? pip() : [0, 0, innerWidth, h], keyboard };
      },
      async keyboardTest({ height }) {
        keyboard = Math.max(0, Number(height) || 0);
        const screen = [innerWidth, innerHeight], site = frame && !app, h = innerHeight - keyboard;
        return { screen, browser: site ? [0, 0, innerWidth, h] : null, app: site ? pip() : [0, 0, innerWidth, h], keyboard };
      },
      async call({ method, args }) {
        const p = frame && frame.contentWindow.__htPointer;
        if (!p) throw new Error("The page is still loading.");
        const list = JSON.parse(args);
        if (method === "pointer" && !app) {
          const [x, y, w, h] = pip(), px = list[0] * innerWidth, py = list[1] * innerHeight;
          if (px > x - 24 && px < x + w + 24 && py > y - 24 && py < y + h + 24) right = !right;
        }
        const v = await p[method](...list);
        return v === undefined ? {} : { value: v };
      },
      async back() {
        if (history.length) await load(history.pop());
        return state();
      },
      async close() {
        if (frame) frame.remove();
        frame = null;
        app = true;
        ev.emit("page", state());
        return state();
      },
      async status() {
        return state();
      },
    };
  })();

  // BtLink (BtLinkPlugin.java): Bluetooth Low Energy to the check's stand-in computer, whose link
  // (electron/bluetooth-link.js) runs in check-android.js: the devices near by as the check sets
  // them in localStorage "__fakeBtLe" ([{ id, name }]); writes go there, notifications come back.
  const BtLink = (() => {
    const { ipcRenderer } = require("electron");
    const ev = events();
    let connected = "";
    // (As each app's does: one at a time on the iPhone, together within 10 ms on Android.)
    const TX = "48540004-6c69-6e6b-8000-68616e647472";
    let batch = null;
    ipcRenderer.on("fake-btlink:notify", (_e, value) => {
      if (!connected) return;
      if (ios) return ev.emit("notification", { id: connected, characteristic: TX, value });
      if (batch) return batch.push(value);
      batch = [value];
      setTimeout(() => {
        const values = batch;
        batch = null;
        if (connected) ev.emit("notifications", { id: connected, characteristic: TX, values });
      }, 10);
    });
    const near = () => {
      try {
        return JSON.parse(localStorage.getItem("__fakeBtLe") || "[]");
      } catch {
        return [];
      }
    };
    const mine = (id) => {
      if (!connected || id !== connected) throw new Error("Not connected.");
    };
    return {
      addListener: ev.addListener,
      async scan({ service, ms = 4000 }) {
        calls.push(["btlink.scan", service]);
        await new Promise((r) => setTimeout(r, Math.min(ms, 300)));
        return { devices: near() };
      },
      async connect({ id }) {
        calls.push(["btlink.connect", id]);
        if (!near().some((d) => d.id === id)) throw new Error("It didn't answer over Bluetooth.");
        connected = id;
        return { mtu: 247 };
      },
      async read({ id, characteristic }) {
        mine(id);
        if (!/^48540002/.test(characteristic)) throw new Error("Bluetooth didn't do that (-1).");
        return { value: await ipcRenderer.invoke("fake-btlink:info") };
      },
      async write({ id, characteristic, value }) {
        mine(id);
        if (!/^48540003/.test(characteristic)) throw new Error("Bluetooth didn't do that (-1).");
        await ipcRenderer.invoke("fake-btlink:write", value);
      },
      async notify({ id }) {
        mine(id);
      },
      async disconnect({ id }) {
        if (id === connected) {
          connected = "";
          ev.emit("disconnected", { id });
        }
      },
    };
  })();

  // registerPlugin (that's @capacitor/core's, which the app doesn't load). With ?fakeplatform=ios,
  // the iPhone app's: Filesystem, Share, HandBrowser, RigLink, BtLink and RigServer (and ?selftest=1, its self-test).
  // (Kept for the window's later pages: remote.html opens remote-client.html, say.)
  const ios = /[?&]fakeplatform=ios\b/.test(location.search) || sessionStorage.getItem("__fakePlatform") === "ios";
  if (ios) sessionStorage.setItem("__fakePlatform", "ios");
  // The iPhone app's RigLink (RemoteLink.swift): the remote recording page's requests, as Remote's.
  const RigLink = {
    rigRequest: (o) => (calls.push(["riglink.rigRequest", o.rig, o.path]), Remote.rigRequest(o)),
  };
  // ?fakeapp=mouse | remote | converter | models | plants | signs | recipes: the Android app of its own's plugins only
  // (MainActivity.java): Hand Mouse has no remote recording's, Remote Recording no hand mouse's,
  // Recording Converter neither, 3D Models neither, with Cluster's way to your devices (its builds there),
  // Plant & Fungus Namer, Sign Reader and Recipe Builder neither, with the app's own full screen (Screen: ScreenPlugin.java,
  // every app's, stood in for there).
  // (Kept for later pages too.)
  const fakeApp = (/[?&]fakeapp=(mouse|remote|converter|models|plants|signs|recipes)\b/.exec(location.search) || [])[1] || sessionStorage.getItem("__fakeApp") || "full";
  sessionStorage.setItem("__fakeApp", fakeApp);
  // Capacitor's own web requests (both apps have it): here a file from the checks' model cache (check-android.js puts the
  // plant namer's there, and hands it over as base64, as the app's bridge does: a big file read here, in the page's
  // own process, crashed it), by its name; anything else isn't found. (mobile.fetchBytes: models a page can't fetch.)
  const CapacitorHttp = {
    async request({ url, method, responseType }) {
      calls.push(["http.request", method, url, responseType]);
      const data = method === "GET" ? await require("electron").ipcRenderer.invoke("fake-http:get", new URL(url).pathname.split("/").pop()) : null;
      return data === null ? { status: 404, data: "" } : { status: 200, data };
    },
  };
  // Cluster Call's calls and Cluster's way to your devices, in Hand Tracker itself too (MainActivity.java: its Cluster Call
  // and Cluster pages at the top, 2026-11-29): this phone alone, none of your devices known, no one to call.
  const ClusterCall = {
    hello: async () => (calls.push(["clustercall.hello"]), {
      me: { name: "Phone", ips: ["100.100.1.2"] }, waiting: [], settings: { ringWhenClosed: true }, shown: true, error: "",
      host: { host: true, app: "Hand Tracker", elsewhere: null, otherInCall: false, taken: false },
    }),
    devices: async () => ({ devices: [], announcedAt: 0 }),
    send: async () => ({ ok: false, error: "No one's here." }),
    settings: async () => ({ ringWhenClosed: true }),
    inCall: async () => {},
    pull: async () => ({ error: "No one's here." }),
    home: async () => ({ error: "No one's here." }),
    outside: async ({ action }) => (action === "status" ? { mode: "none", invites: [], people: [], paired: [], guestOf: [], ring: false } : { ok: false, error: "No one's here." }),
    showOther: async () => ({ ok: false }),
    addListener: async () => ({ remove: async () => {} }),
  };
  const Cluster = {
    request: async () => {
      throw new Error("No device here.");
    },
    save: async () => {
      throw new Error("No device here.");
    },
  };
  const Screen = {
    fullScreen: async ({ on }) => (calls.push(["screen.fullScreen", !!on]), { on: !!on }),
    addListener: async () => ({ remove: async () => {} }),
  };
  // XR glasses plugged into the phone (GlassesPlugin.java, every app's): the stand-in ones of fake-glasses.js, where a check
  // has them in the page (window.FakeGlasses), what they send as the plugin has it (base64, a few at a time); their
  // screen, where window.__glassesScreen says there is one. glasses.neckband: as on VITURE's Pro Neckband.
  const Glasses = (() => {
    const ev = events(), base64 = (b) => btoa(String.fromCharCode(...b));
    let list = [], sentAt = 0, on = [];
    const report = (e) => {
      const now = performance.now();
      list.push([base64(new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength)), now]);
      if (now - sentAt < 11) return;
      sentAt = now;
      ev.emit("report", { list: list.splice(0).map(([d, at]) => ({ d, ago: Math.round(now - at) })) });
    };
    const theirs = () => (window.FakeGlasses ? window.FakeGlasses.devices : []);
    const shut = () => {
      for (const d of on.splice(0)) d.removeEventListener("inputreport", report);
      list = [];
    };
    const self = {
      emit: ev.emit, addListener: ev.addListener, neckband: false,
      open: async () => {
        calls.push(["glasses.open"]);
        if (self.neckband) return { neckband: true, found: false };
        if (!theirs().length) return { found: false, ok: false };
        shut();
        on = [...theirs()];
        for (const d of on) {
          await d.open();
          d.addEventListener("inputreport", report);
        }
        return { found: true, ok: true, productId: on[0].productId };
      },
      send: async ({ data }) => {
        for (const d of on) await d.sendReport(0, fromBase64(data));
        return { ok: on.length > 0 };
      },
      close: async () => (calls.push(["glasses.close"]), shut(), {}),
      screen: async () => ({ found: !!window.__glassesScreen && !self.neckband }),
      show: async (o) => (calls.push(["glasses.show", !!o.on, o.title || ""]), { ok: !o.on || !!window.__glassesScreen }),
      pad: async ({ buttons }) => (calls.push(["glasses.pad", buttons]), {}),
    };
    if (navigator.hid) {
      navigator.hid.addEventListener("disconnect", (e) => on.includes(e.device) && (shut(), ev.emit("gone", {})));
      navigator.hid.addEventListener("connect", () => ev.emit("here", {}));
    }
    return self;
  })();
  // ?nocamera=1: a device with no camera, or one it doesn't list (VITURE's Pro Neckband): none listed, and asking for one
  // answers as Android does.
  if (/[?&]nocamera=1\b/.test(location.search) && navigator.mediaDevices) {
    const media = navigator.mediaDevices, get = media.getUserMedia.bind(media), list = media.enumerateDevices.bind(media);
    media.getUserMedia = async (want) => {
      if (want && want.video) throw new DOMException("Requested device not found", "NotFoundError");
      return get(want);
    };
    media.enumerateDevices = async () => (await list()).filter((d) => d.kind !== "videoinput");
  }
  // &neckband=1: the Pro Neckband's own camera put into its pages with a line to it, as NeckbandCamera.java does
  // (check-android.js answers for it); &refused=1: Android's question about the camera answered with no. &neckband=listed:
  // its software lists it to apps too; &neckband=none: a neckband whose page didn't get it; &track=canvas: a WebView
  // without MediaStreamTrackGenerator.
  const neckband = (location.search.match(/[?&]neckband=(\w+)/) || [])[1], software = " (Neckband software 1, WebView 2)";
  const NeckbandCamera = {
    allow: async () => (calls.push(["camera.allow"]), { ok: !/[?&]refused=1\b/.test(location.search) }),
    missing: async () => ({ why: neckband ? `The page didn't take it.${software}` : "" }),
  };
  if (/[?&]track=canvas\b/.test(location.search)) delete window.MediaStreamTrackGenerator;
  if (neckband && neckband !== "none") {
    const line = (window.neckbandCamera = { postMessage: (text) => require("electron").ipcRenderer.invoke("fake-neckband", text).then((data) => data && line.onmessage({ data: typeof data === "string" ? data : new Uint8Array(data).buffer })) });
    const script = require("fs").readFileSync(require("path").join(__dirname, "../android/app/src/neckband/assets/neckband-camera.js"), "utf8");
    new Function("camera", script)({ id: "neckband-0", name: "Neckband's camera", listed: neckband === "listed", width: 1280, height: 960, frameRate: 30, software });
  }
  const androidPlugins = { Filesystem, Share, NatNet, Remote, Udp, PhoneControl, RigServer, SentryWatch, BtHid, BtLink, ...(fakeApp === "full" ? { ClusterCall, Cluster } : fakeApp === "models" ? { Cluster } : ["plants", "signs", "recipes"].includes(fakeApp) ? { Screen } : {}) };
  if (["mouse", "converter", "models", "plants", "signs", "recipes"].includes(fakeApp)) for (const k of ["NatNet", "RigServer", "SentryWatch", "BtLink"]) delete androidPlugins[k];
  if (["remote", "converter", "models", "plants", "signs", "recipes"].includes(fakeApp)) for (const k of ["Udp", "PhoneControl", "BtHid"]) delete androidPlugins[k];
  // (The self-test too: Remote Recording's goes from its first page to its rig, which runs it;
  // Recording Converter's from its first page to the converter.)
  const selfTest = /[?&]selftest=1\b/.test(location.search) || sessionStorage.getItem("__fakeSelfTest") === "1";
  if (selfTest) {
    sessionStorage.setItem("__fakeSelfTest", "1");
    window.__htSelfTest = "https://example.com/";
  }
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => (ios ? "ios" : "android"),
    isPluginAvailable: (name) => !!window.Capacitor.Plugins[name],
    Plugins: ios ? { Filesystem, Share, HandBrowser, RigLink, BtLink, RigServer } : androidPlugins,
  };
  // (Capacitor's own, in every app: there to use, but not among each app's own plugins, which the checks list)
  Object.defineProperty(window.Capacitor.Plugins, "CapacitorHttp", { value: CapacitorHttp, enumerable: false });
  if (!ios) Object.defineProperty(window.Capacitor.Plugins, "Glasses", { value: Glasses, enumerable: false });
  if (!ios) Object.defineProperty(window.Capacitor.Plugins, "NeckbandCamera", { value: NeckbandCamera, enumerable: false });
  // ?parts=1: Hand Tracker's Android app, whose APK leaves out a few big parts (app-parts.js, AppPartsPlugin.java): each
  // "downloaded" when it's asked for, and kept where check-android.js serves it from.
  if (/[?&]parts=1\b/.test(location.search)) {
    const parts = require(require("path").join(__dirname, "app-parts.json")).parts.map((p) => ({ name: p.name, title: p.title, url: `https://example.com/${p.name}.zip`, sha256: p.sha256, size: p.size, prefixes: p.folders }));
    const heard = new Set();
    const AppParts = {
      list: async () => ({ parts }),
      addListener: async (_name, cb) => (heard.add(cb), { remove: () => heard.delete(cb) }),
      get: async ({ name, size }) => {
        calls.push(["parts.get", name]);
        for (const got of [size / 2, size]) for (const cb of heard) cb({ name, got, size });
        return { dir: `/kept/${name}` };
      },
    };
    Object.defineProperty(window.Capacitor.Plugins, "AppParts", { value: AppParts, enumerable: false });
    window.Capacitor.convertFileSrc = (u) => u.replace(/^file:\/\//, `${location.origin}/_capacitor_file_`);
  }
  window.__fakeCapacitor = { files, calls, shared, btHidReports: BtHid._reports, stopPhoneControl: () => PhoneControl._stoppedOutside(), setAccessibility: (on) => PhoneControl._setAccessibility(on) };
})();
