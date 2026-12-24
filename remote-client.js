/**
 * remote-client.js — the remote recording page (remote-client.html): start and stop motion
 * capture on a computer running Hand Tracker with Remote recording on (a camera rig on a
 * Raspberry Pi, say). Before the cameras start it lists the ones the computer can start (any
 * kind: OAK cameras and webcams), to pick and give roles; the mode says which it needs (Ego:
 * all four roles; Stereo: a head camera, the others picked too; Freeform: any). Then each
 * camera's live preview, its role, turn and flip, the take details and Start/Stop. Hidden until
 * the title is tapped five times: Sentry mode (watching the cameras for movement, with boxes
 * over each preview to leave parts of the picture out; while it's on, the hands aren't tracked
 * unless it's asked to, and the take details are hidden).
 *
 * Where it runs, and how it reaches the computer:
 *   - served by the computer itself (electron/remote-record.js), in any browser: plain requests
 *     to its own address, with the key from the QR code (#k=…, kept in this browser) unless
 *     it's opened over Tailscale;
 *   - in the Android and iPhone apps and the Windows, Mac and Linux app, as remote-client.html?rig=<name>:<port>
 *     (from remote.html): the app makes the requests (Remote.rigRequest on Android, RigLink.rigRequest
 *     on an iPhone, desktop.rig.request on Windows, Mac and Linux), since a page can't reach a device on your
 *     network by itself; a key comes with the address the same way and is kept per computer;
 *   - over Bluetooth Low Energy (bt-link-client.js, Web Bluetooth: the website in Chrome, the
 *     Windows, Mac and Linux app; the iPhone app's own, RemoteLink.swift), as
 *     remote-client.html?bt=<its name> from remote.html, or offered
 *     when a computer can't be reached over the network: each request over the link, sealed with
 *     a key made from its password (kept here as that key only, per computer). Bluetooth is slow
 *     (a few KB a second): its state is asked for less often, and a camera's picture only when
 *     its box is tapped (a tap on that picture then opens it full screen);
 *   - in the Android app, over a computer's Bluetooth network (a Raspberry Pi's, set up with
 *     pi/bluetooth-setup.sh; this phone paired with it in Android's Bluetooth settings, its
 *     Internet access on), as remote-client.html?rig=10.43.0.1:47821 from remote.html, or by itself
 *     when the computer can't be reached over the network and the phone is on its Bluetooth
 *     network: the app's requests go over that network, with the computer's Bluetooth password
 *     (asked for here the first time, then kept in the app, per computer). When the phone isn't on
 *     it, or a VPN (such as Tailscale) keeps the app off it: over Bluetooth Low Energy instead, by
 *     itself (the app's own Bluetooth, BtLinkPlugin.java, as above).
 */

(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  // Cluster's Camera rigs tab (the user, 2026-12-12: a rig's ⚙ opens "the device settings page from remote recording in
  // the card for the device", inside the card): this page in a frame of Cluster's own page,
  // remote-client.html?rig=<its address>:47821&in=cluster&name=<the device's name>, its device settings page alone. It
  // reaches Hand Tracker through that app's bridge (a frame has none of its own), as Remote Recording does; in a browser
  // and on hand-tracker.com, through the device's Cluster service (Cluster's clusterRig: cluster/node/modules/rig.py
  // passes the requests on to Hand Tracker there).
  const up = (() => {
    try {
      return window.parent !== window && window.parent.location.origin === location.origin ? window.parent : null;
    } catch {
      return null;
    }
  })();
  const inCluster = params.get("in") === "cluster" && !!up;
  const clusterName = inCluster ? String(params.get("name") || "").slice(0, 120) : "";
  if (inCluster) document.documentElement.classList.add("embedded");
  // (its frame shown: Cluster's Camera rigs tab, not another)
  const inView = () => {
    try {
      return !!(window.frameElement && window.frameElement.getClientRects().length);
    } catch {
      return true;
    }
  };
  const away = () => document.hidden || (inCluster && !inView());
  // "pi:47821", "100.101.2.3:47821", "[fd7a::1]:47821" (see remote-launcher.js).
  const rig = /^[a-z0-9.\-[\]:]{1,260}$/i.test(params.get("rig") || "") ? params.get("rig") : "";
  const cap = inCluster ? up.Capacitor : window.Capacitor;
  const onPhoneApp = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const onIphone = onPhoneApp && typeof cap.getPlatform === "function" && cap.getPlatform() === "ios";
  const native = (name) => (typeof cap.registerPlugin === "function" ? cap.registerPlugin(name) : cap.Plugins && cap.Plugins[name]);
  const nativeRemote = rig && onPhoneApp ? native(onIphone ? "RigLink" : "Remote") : null;
  const desk = inCluster ? up.desktop : window.desktop; // (the Windows, Mac and Linux app's bridge)
  const desktopRig = rig && desk && desk.rig ? desk.rig : null;
  const clusterRig = rig && inCluster && !desktopRig && !nativeRemote && typeof up.clusterRig === "function" ? up.clusterRig : null;
  // Bluetooth: asked for (?bt=<its name>), or offered when the computer can't be reached.
  const btName = params.get("bt");
  // (The iPhone app: its own Bluetooth, below.)
  const btPossible = !inCluster && !!(window.BtLinkClient && (navigator.bluetooth || onIphone) && window.isSecureContext !== false);
  let bt = null; // { name, request, close } while connected
  // The Android app on a computer's Bluetooth network (its address there, BtNet.java).
  const BT_NET_RIG = "10.43.0.1:47821";
  const btNet = !!nativeRemote && !onIphone && rig.replace(/:\d+$/, "") === BT_NET_RIG.replace(/:\d+$/, "");
  // The phone apps' own Bluetooth Low Energy: the Android app's (BtLinkPlugin.java) when its
  // Bluetooth network can't be used; the iPhone app's (RemoteLink.swift), which has no other.
  const nativeBtLink = !inCluster && (btNet || onIphone) && window.BtLinkClient ? native("BtLink") : null;
  if ((rig || btName !== null) && !inCluster) $("back").hidden = false;

  // A Sentry alert to show the video of (#alert=<its id>, and its take's name as &take=… for when
  // it's no longer among the computer's latest alerts): a notification's link (ntfy's, or the
  // Android app's own, SentryWatchService.java).
  const alertHash = /[#&]alert=(\d{1,15}-[a-z0-9]{1,8})/.exec(location.hash);
  const takeHash = /[#&]take=([^&]{1,400})/.exec(location.hash);
  const decoded = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return "";
    }
  };
  let wantAlert = alertHash ? { id: alertHash[1], take: takeHash ? decoded(takeHash[1]) : "" } : null;

  // The key from the QR code's address (#k=…), kept for next time (per computer in the apps)
  // and taken out of the address bar.
  const KEY_NAME = rig ? `hand-tracker-remote-key:${rig.toLowerCase()}` : "hand-tracker-remote-key";
  let key = "";
  const fromHash = /[#&]k=([A-Za-z0-9_-]{8,64})/.exec(location.hash);
  try {
    if (fromHash) localStorage.setItem(KEY_NAME, fromHash[1]);
    key = fromHash ? fromHash[1] : localStorage.getItem(KEY_NAME) || "";
  } catch {
    key = fromHash ? fromHash[1] : "";
  }
  if (fromHash || wantAlert) history.replaceState(null, "", location.pathname + location.search);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fromBase64 = (b64) => {
    const s = atob(b64 || ""), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  };
  const answer = (status, type, bytes) => ({ status, type: type || "", bytes, json: () => JSON.parse(new TextDecoder().decode(bytes)) });
  // A picture the Android app saved for the page to show (rigRequest's toFile): its address here, no bytes.
  const fileAnswer = (r) => ({ status: r.status, type: r.type || "", bytes: null, url: cap.convertFileSrc(r.file), json: () => ({}) });
  // (Asked for where the app can save pictures: its own files served to this page.)
  const filesOk = !!(nativeRemote && cap && typeof cap.convertFileSrc === "function");

  // In the phone apps: the cameras' pictures and the takes' downloads straight over the local
  // network when the computer said how (over Tailscale its state has direct: its own addresses
  // there, its port and key) and it answers so; Tailscale on a phone carries far less (about
  // 0.8 MB/s where the same Wi-Fi carries 2), so its full screen comes faster. Not there within DIRECT_CONNECT_MS (another network), Tailscale
  // again, and tried again after DIRECT_AGAIN_MS.
  const DIRECT_CONNECT_MS = 1500, DIRECT_AGAIN_MS = 60000;
  let direct = null; // { rig: "192.168.1.116:47821", key, failedAt }
  function learnDirect(s) {
    const d = s && s.direct;
    if (!nativeRemote || !d || !Array.isArray(d.addresses) || !Number.isInteger(d.port) || typeof d.key !== "string") return;
    const address = d.addresses.find((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a));
    if (!address) return;
    const to = `${address}:${d.port}`;
    if (!direct || direct.rig !== to || direct.key !== d.key) direct = { rig: to, key: d.key, failedAt: 0 };
  }
  async function directCall(path, method, body, file) {
    const d = direct;
    // (Only the pictures, a camera's video and takes' downloads, the heavy part: its state and commands
    // still go over Tailscale, where it trusts the phone with more, its Wi-Fi among it.)
    if (!d || Date.now() - d.failedAt < DIRECT_AGAIN_MS || !/^\/api\/(preview|video|take)\?/.test(path)) return null;
    try {
      const r = await nativeRemote.rigRequest({ rig: d.rig, path, method, body: body || "", key: d.key, connectMs: DIRECT_CONNECT_MS, toFile: !!file && filesOk });
      if (r.status === 401) {
        if (direct === d) direct = null; // (its key changed: until it says again over Tailscale)
        return null;
      }
      return r.file ? fileAnswer(r) : answer(r.status, r.type, fromBase64(r.body));
    } catch {
      d.failedAt = Date.now();
      return null;
    }
  }

  // A computer reached by its name ("pi:47821") remembers its Tailscale address (its state's tailnet), and
  // where the name can't be reached (a phone on mobile data without Tailscale's DNS) that address is used
  // instead, for TAILNET_FOR_MS before the name is tried again.
  const TAILNET_FOR_MS = 60000;
  const byName = () => !!rig && !/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\]):\d+$/i.test(rig);
  const tailnetKey = () => `hand-tracker-tailnet:${String(rig).toLowerCase()}`;
  let tailnetUntil = 0;
  function learnTailnet(s) {
    if (!byName() || !s || typeof s.tailnet !== "string" || !/^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(s.tailnet)) return;
    try {
      localStorage.setItem(tailnetKey(), s.tailnet);
    } catch {
      // (not kept: found again next time)
    }
  }
  function tailnetRig() {
    if (!byName()) return null;
    try {
      const a = localStorage.getItem(tailnetKey());
      return a ? `${a}:${String(rig).split(":").pop()}` : null;
    } catch {
      return null;
    }
  }
  // The request by name, or by its Tailscale address where the name isn't reached (once, then for a while).
  async function nameOrTailnet(ask) {
    const other = tailnetRig();
    if (other && Date.now() < tailnetUntil) return ask(other);
    try {
      return await ask(rig);
    } catch (err) {
      if (!other || (err && /^BT_/.test(String(err.code || "")))) throw err;
      const r = await ask(other);
      tailnetUntil = Date.now() + TAILNET_FOR_MS;
      return r;
    }
  }

  // One request to the computer -> { status, type, bytes, json() }.
  // file: a picture, which the Android app may give as a file of its own to show (fileAnswer).
  async function call(path, { method = "GET", body = null, file = false } = {}) {
    if (bt) {
      const r = await bt.request({ path, method, body });
      return answer(r.status, r.type, r.bytes);
    }
    if (btName !== null) throw Object.assign(new Error("bluetooth"), { bluetooth: true });
    if (desktopRig) {
      const r = await nameOrTailnet((to) => desktopRig.request({ rig: to, path, method, body, key }));
      return answer(r.status, r.type, r.body instanceof Uint8Array ? r.body : new Uint8Array(r.body || []));
    }
    if (nativeRemote) {
      const near = await directCall(path, method, body, file);
      if (near) return near;
      let r;
      try {
        r = await nameOrTailnet((to) => nativeRemote.rigRequest({ rig: to, path, method, body: body || "", key, toFile: !!file && filesOk }));
      } catch (err) {
        if (err && err.code === "BT_NETWORK_OFF") throw Object.assign(new Error("bluetooth network"), { btNetworkOff: true });
        if (err && err.code === "BT_NETWORK_BLOCKED") throw Object.assign(new Error("bluetooth network"), { btNetworkBlocked: true });
        throw err;
      }
      // (Its Bluetooth password missing, or not the one: asked for here.)
      if (btNet && r.status === 401) throw Object.assign(new Error("bluetooth password"), { btPassword: true, sent: !!r.sentPassword });
      return r.file ? fileAnswer(r) : answer(r.status, r.type, fromBase64(r.body));
    }
    if (clusterRig) {
      const r = await clusterRig({ name: clusterName, path, method, body });
      // (not Hand Tracker's answer: the device's Cluster service's, saying why it couldn't ask it)
      if (!r.handTracker) throw Object.assign(new Error(unreachable({ why: String(r.why || "") })), { why: String(r.why || "") });
      const b = r.bytes;
      return answer(r.status, r.type, ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(0));
    }
    if (rig) throw new Error("app only");
    const res = await fetch(path, { method, cache: "no-store", headers: { "X-Key": key, ...(body ? { "Content-Type": "application/json" } : {}) }, body });
    return answer(res.status, res.headers.get("content-type"), new Uint8Array(await res.arrayBuffer()));
  }
  const api = async (path, opts) => {
    const r = await call(path, opts);
    if (r.status === 401) throw Object.assign(new Error("key"), { auth: true });
    if (path === "/api/state" && r.status === 200) {
      try {
        learnTailnet(r.json());
        learnDirect(r.json());
      } catch {
        // (not a state: nothing to learn)
      }
    }
    return r;
  };
  const post = async (body) => (await api("/api/command", { method: "POST", body: JSON.stringify(body) })).json();

  const clock = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // A camera's settings block's element id (a phone's camera id has spaces and commas: "cam:camera 0, facing back").
  const setId = (id) => `oakset-${String(id).replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const listOf = (words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : words[0] || "");

  // What a button did; it goes after a few seconds (the status line says how things are).
  let sayTimer = null;
  const say = (text, err = false) => {
    clearTimeout(sayTimer);
    // (On the device settings page too.)
    for (const id of ["message", "setMessage"]) {
      $(id).textContent = text || "";
      $(id).className = err ? "err" : "";
    }
    if (text && !err) sayTimer = setTimeout(() => say(""), 5000);
  };

  let state = null, stateAt = 0, sending = false, shownCams = -1; // stateAt: when state came
  const loops = [];

  // ---------- roles ----------
  // (camera-roles.js's: worn, then around the scene)
  const WORN = [["head", "Head"], ["chest", "Chest"], ["wrist_left", "Left wrist"], ["wrist_right", "Right wrist"]];
  const AROUND = [["north", "North"], ["south", "South"], ["east", "East"], ["west", "West"]];
  const ROLES = [...WORN, ...AROUND];
  const roleLabel = (id) => (ROLES.find((r) => r[0] === id) || [])[1] || "";
  const roleOptions = (selected) => `<option value=""${selected ? "" : " selected"}>No role</option>` + ROLES.map(([id, label]) => `<option value="${id}"${id === selected ? " selected" : ""}>${label}</option>`).join("");
  // The grid by role, as in Hand Tracker: head or north, chest or south, left wrist or east, right
  // wrist or west (two to a row; a single camera takes the whole grid); a camera with no role (or
  // whose place is taken) takes the first free place. The roles with no camera are listed under it.
  function blocks(roles) {
    const blockOf = (id) => {
      const w = WORN.findIndex((r) => r[0] === id);
      return w >= 0 ? w : AROUND.findIndex((r) => r[0] === id);
    };
    const used = new Set();
    const slots = roles.map((r) => {
      const b = blockOf(r);
      if (b < 0 || used.has(b)) return -1;
      used.add(b);
      return b;
    });
    slots.forEach((b, i) => {
      if (b >= 0) return;
      const free = [0, 1, 2, 3].find((k) => !used.has(k));
      slots[i] = free !== undefined ? free : 4 + i;
      if (free !== undefined) used.add(free);
    });
    const empty = [0, 1, 2, 3].filter((k) => !used.has(k));
    const set = roles.some((r) => AROUND.some((a) => a[0] === r)) && !roles.some((r) => WORN.some((w) => w[0] === r)) ? AROUND : WORN;
    return { slots, empty, emptyLabels: empty.map((k) => set[k][1]) };
  }

  // ---------- the mode ----------
  const MODE_NOTES = {
    ego: "Ego: all four cameras, Head, Chest, Left wrist and Right wrist.",
    stereo: "Stereo: a Head camera; any other cameras picked record with it.",
    freeform: "Freeform: any of the cameras picked, with any roles.",
  };
  $("modes").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-mode]");
    if (b && state && state.mode !== b.dataset.mode) command("mode", { mode: b.dataset.mode });
  });

  // ---------- the cameras the computer can start ----------
  let lastScanAsked = 0;
  function scan() {
    lastScanAsked = Date.now();
    command("scan", {}, { quiet: true });
  }
  $("scanBtn").addEventListener("click", scan);
  // Each OAK camera's own settings, opened under its row (Settings): it starts again with them if
  // it's running (not while recording).
  const openOak = new Set();
  // Sentry's second look (camera-settings.js has the same): its switch and what it does.
  const SECOND_LOOK = ["Second look at animals (Sentry)", "With Track animals, an animal found in this camera's picture is an alert only once a second model (of another kind than the object finder's, looking at it close up, as OAK cameras' animals always have) finds one there too, and not where it finds a person. Its model (9 MB) is downloaded the first time it's turned on."];
  const OAK_CHOICES = {
    model: ["Hand model", [["lite", "Lite"], ["full", "Full"]]],
    hands: ["Hands", [[1, "One"], [2, "Two"]]],
    fps: ["Frame rate", [[0, "Automatic"], [60, "60"]]],
    zoom: ["Zoom", [[100, "None"], [150, "1.5×"], [200, "2×"], [300, "3×"], [400, "4×"]]],
    picture: ["Picture", [["color", "Colour"], ["depth", "Depth"], ["blend", "Colour + depth"], ["side", "Colour | depth"], ["left", "Left mono"], ["right", "Right mono"]]],
    night: ["Night vision", [["auto", "Automatic"], ["on", "On"], ["off", "Off"]]],
  };
  const OAK_SWITCHES = { depth: "Depth (each hand's distance)", detect: "Find objects", showObjects: "Show objects", dots: "Infrared dots (better depth, day or night; dots on the black-and-white pictures)",
    imu: "Motion sensor (posture: lean, turn, walking; recorded with the takes)" };
  // A camera's ⚙: its own settings (settingsHtml), and last, for a camera that doesn't find objects
  // itself, Sentry's second look (an OAK camera's animals always have one).
  function camSettingsHtml(c, disabled) {
    const own = settingsHtml(c, disabled);
    if (c.oak || typeof c.secondLook !== "boolean") return own;
    const on = c.secondLook;
    return own.replace(/<\/div>$/, `<div class="row"><span class="grow">${SECOND_LOOK[0]}</span><button type="button" class="small${on ? " on" : ""}" data-second="${esc(c.id)}" aria-pressed="${on}"${disabled ? " disabled" : ""}>${on ? "On" : "Off"}</button></div>` +
      `<div class="sub">${SECOND_LOOK[1]}</div></div>`);
  }
  // A camera's own settings, under its ⚙: Hand tracking (every camera), then an OAK camera's.
  function settingsHtml(c, disabled) {
    const id = esc(c.id), on = c.tracking !== false;
    const track = `<div class="row"><span class="grow">Hand tracking</span><button type="button" class="small${on ? " on" : ""}" data-track="${id}" aria-pressed="${on}"${disabled ? " disabled" : ""}>${on ? "On" : "Off"}</button></div>`;
    if (c.oak) return oakSettingsHtml(c, disabled, track);
    if (c.kinect) return kinectSettingsHtml(c, disabled, track);
    if (c.ps4) return ps4SettingsHtml(c, disabled, track);
    // A webcam's full screen as video (a computer from before this has no such switch: none shown).
    const v = c.video === true;
    const video = typeof c.video === "boolean"
      ? `<div class="row"><span class="grow">${CAM_VIDEO[0]}</span><button type="button" class="small${v ? " on" : ""}" data-camvideo="${id}" aria-pressed="${v}"${disabled ? " disabled" : ""}>${v ? "On" : "Off"}</button></div><div class="sub">${CAM_VIDEO[1]}</div>`
      : "";
    return `<div class="oakset" id="${setId(c.id)}">${track}<div class="sub">Off: a take records this camera's video, without its hands.</div>${video}${c.webcam ? webcamSettingsHtml(c, disabled) : ""}</div>`;
  }
  // A webcam's own settings (camera-settings.js has the same tables; every USB camera's: the user, 2026-11-30, "set it
  // up with settings like the oaks have"): hand model and hands, picture size and frame rate (those start it again),
  // Picture, its turn and mirror, Night vision, Find and Show objects, and its own controls as its camera has them.
  const WEBCAM_CHOICES = {
    model: ["Hand model", [["lite", "Lite"], ["full", "Full"]]],
    hands: ["Hands", [[1, "One"], [2, "Two"]]],
    size: ["Picture size", [["auto", "Automatic"], ["1920x1080", "1920 × 1080"], ["1280x1024", "1280 × 1024"], ["1280x960", "1280 × 960"], ["1280x720", "1280 × 720"], ["1024x768", "1024 × 768"],
      ["800x600", "800 × 600"], ["640x480", "640 × 480"], ["352x288", "352 × 288"], ["320x240", "320 × 240"]]],
    fps: ["Frame rate", [[0, "Automatic"], [30, "30"], [15, "15"]]],
    zoom: ["Zoom", [[100, "None"], [150, "1.5×"], [200, "2×"], [300, "3×"], [400, "4×"]]],
    picture: ["Picture", [["color", "Colour"], ["mono", "Black and white"]]],
    rotation: ["Turned", [[0, "Not turned"], [90, "90° clockwise"], [180, "180°"], [270, "90° anticlockwise"]]],
    night: ["Night vision", [["auto", "Automatic"], ["on", "On"], ["off", "Off"]]],
  };
  const WEBCAM_SWITCHES = { mirror: "Mirrored", detect: "Find objects", showObjects: "Show objects" };
  const WEBCAM_CONTROLS = { brightness: "Brightness", contrast: "Contrast", sharpness: "Sharpness", gain: "Gain", exposureTime: "Exposure", colorTemperature: "White balance (warmth)" };
  const WEBCAM_AUTO = { exposureAuto: "Automatic exposure", whiteBalanceAuto: "Automatic white balance" };
  const WEBCAM_NUMBERS = new Set(["hands", "fps", "rotation", "zoom"]);
  const WEBCAM_NOTE = "Hand model, Hands, Picture size and Frame rate start it again (a few seconds); the rest change as it runs. Night vision: its picture made black and white and brightened " +
    "in the dark (Automatic: once it's dark, or once its own infrared light makes it grey). Find objects: people, animals and things found in its picture by this device's processor, " +
    "slower than an OAK camera finds them on its own chip.";
  const num = (v) => (Number.isInteger(v) ? String(v) : Number(v).toFixed(Math.abs(v) < 10 ? 2 : 1));
  function webcamSettingsHtml(c, disabled) {
    const o = c.webcam, ctl = o.controls || {}, id = esc(c.id), dis = disabled ? " disabled" : "";
    const choice = (k, options = WEBCAM_CHOICES[k][1]) => `<div class="row"><span class="grow">${WEBCAM_CHOICES[k][0]}</span><select data-camid="${id}" data-camset="${k}"${dis}>` +
      options.map(([v, t]) => `<option value="${v}"${String(o[k]) === String(v) ? " selected" : ""}>${t}</option>`).join("") + "</select></div>";
    const sw = (k, label, on, attr = `data-camset="${k}"`) => `<div class="row"><span class="grow">${label}</span><button type="button" class="small${on ? " on" : ""}" data-camid="${id}" ${attr} ` +
      `aria-pressed="${!!on}"${dis}>${on ? "On" : "Off"}</button></div>`;
    const sizes = Array.isArray(o.sizes) && o.sizes.length ? WEBCAM_CHOICES.size[1].filter(([v]) => v === "auto" || v === o.size || o.sizes.includes(v)) : WEBCAM_CHOICES.size[1];
    let out = choice("model") + choice("hands") + choice("size", sizes) + choice("fps") + choice("zoom") + choice("picture") + choice("rotation") + sw("mirror", WEBCAM_SWITCHES.mirror, o.mirror) + choice("night") +
      sw("detect", WEBCAM_SWITCHES.detect, o.detect) + sw("showObjects", WEBCAM_SWITCHES.showObjects, o.showObjects);
    const range = (k) => {
      const r = ctl[k];
      if (!r || typeof r.min !== "number") return "";
      const off = disabled || (k === "exposureTime" && ctl.exposureAuto === true) || (k === "colorTemperature" && ctl.whiteBalanceAuto === true) ? " disabled" : "";
      return `<div class="row"><span class="grow">${WEBCAM_CONTROLS[k]} <span class="val">${num(r.value)}</span></span><input type="range" min="${r.min}" max="${r.max}" step="${r.step || 1}" ` +
        `value="${r.value}" data-camid="${id}" data-camctl="${k}"${off} /></div>`;
    };
    const auto = (k) => (typeof ctl[k] === "boolean" ? sw(k, WEBCAM_AUTO[k], ctl[k], `data-camauto="${k}"`) : "");
    const own = ["brightness", "contrast", "sharpness", "gain"].map(range).join("") + auto("exposureAuto") + range("exposureTime") + auto("whiteBalanceAuto") + range("colorTemperature");
    out += own ? '<div class="sub">Its own controls:</div>' + own : `<div class="sub">${o.running ? "Its camera has no controls of its own here." : "Its own controls show here while it runs."}</div>`;
    return out + `<div class="sub">${WEBCAM_NOTE}${o.nightNow ? " Night vision is on now." : ""}</div>`;
  }
  // A webcam's full screen as video: its switch and what it does.
  const CAM_VIDEO = ["Full screen as video", "Full screen plays this camera as video (smoother, up to its own rate) on a phone or app that can, its hands drawn there. The video is made on the computer while it's played, which takes some of its processor (a Raspberry Pi has no chip for it). OAK cameras send their own, always."];
  // A Kinect's own settings (multi-camera.js's KINECT_OWN): what its picture shows and what's
  // found in it, its colour camera, and what each take keeps.
  const KINECT_CHOICES = {
    picture: ["Picture", [["color", "Colour (infrared at night)"], ["depth", "Depth"], ["blend", "Colour + depth"], ["side", "Colour | depth"]]],
    night: ["Night vision (its infrared camera)", [["auto", "Automatic"], ["on", "On"], ["off", "Off"]]],
    size: ["Picture size", [["960x540", "960 × 540"], ["1440x810", "1440 × 810"], ["1920x1080", "1920 × 1080"]]],
    model: ["Hand model", [["lite", "Lite"], ["full", "Full"]]],
    hands: ["Hands", [[1, "One"], [2, "Two"]]],
    people: ["People (bodies)", [[1, "1"], [2, "2"], [3, "3"], [4, "4"], [5, "5"], [6, "6"]]],
    exposure: ["Brightness", [[-2, "−2"], [-1, "−1"], [0, "Automatic"], [1, "+1"], [2, "+2"]]],
    led: ["Its light", [["on", "On"], ["dim", "Dim"], ["off", "Off"]]],
    range: ["Depth up to", [[3, "3 m"], [4.5, "4.5 m"], [8, "8 m"]]],
    processing: ["Depth worked out by", [["auto", "Automatic"], ["gpu", "The graphics chip"], ["cpu", "The processor"]]],
    // (a Kinect for Xbox 360's own)
    size360: ["Picture size", [["640x480", "640 × 480"], ["1280x960", "1280 × 960 (10 to 15 a second)"]]],
    tilt: ["Its tilt (the motor in its stand)", [[-27, "−27° (down)"], [-20, "−20°"], [-15, "−15°"], [-10, "−10°"], [-5, "−5°"], [0, "Level"], [5, "5°"], [10, "10°"], [15, "15°"], [20, "20°"], [27, "27° (up)"]]],
    light: ["Its light", [["green", "Green"], ["red", "Red"], ["yellow", "Yellow"], ["blink-green", "Blinking green"], ["blink-red-yellow", "Blinking red and yellow"], ["off", "Off"]]],
  };
  const KINECT_SWITCHES = { bodies: "Bodies (25 joints each)", faces: "Faces (which way each looks, and its expressions)", depth: "Depth (each hand's place)", filters: "Depth smoothing",
    mics: "Its microphones", saveDepth: "Keep the depth and infrared with each take", saveColor: "Keep its full-size colour (1920 × 1080) with each take", saveSound: "Keep its sound with each take",
    saveColor360: "Keep its colour camera's own pictures with each take", sentryPicture: "Movement in its picture (Sentry)", sentryDepth: "Movement in its depth (Sentry)" };
  // (Sentry's two switches, for both Kinects)
  const KINECT_SENTRY = "Sentry watches whichever of these are on, both at once when both are. Its depth sees movement in the dark, and light doesn't set it off; its picture sees past its depth's reach too (about 4.5 m).";
  const KINECT_NUMBERS = new Set(["hands", "people", "exposure", "range", "tilt"]);
  function kinectSettingsHtml(c, disabled, first = "") {
    const o = c.kinect, id = esc(c.id), dis = disabled ? " disabled" : "";
    const choice = (k, as = k) => `<div class="row"><span class="grow">${KINECT_CHOICES[k][0]}</span><select data-kinid="${id}" data-kinset="${as}"${dis}>` +
      KINECT_CHOICES[k][1].map(([v, t]) => `<option value="${v}"${String(o[as]) === String(v) ? " selected" : ""}>${t}</option>`).join("") + "</select></div>";
    const sw = (k, as = k, label = KINECT_SWITCHES[k]) => `<div class="row"><span class="grow">${label}</span><button type="button" class="small${o[as] ? " on" : ""}" data-kinid="${id}" data-kinset="${as}" aria-pressed="${!!o[as]}"${dis}>${o[as] ? "On" : "Off"}</button></div>`;
    if (o.k360) {
      // A Kinect for Xbox 360: its own picture sizes, its tilt motor, light and tilt sensor.
      const m = o.motion;
      const sensor = m && Array.isArray(m.accel) ? `Its tilt sensor: ${Number.isFinite(m.tilt) ? `tilted ${Math.round(m.tilt)}°, ` : ""}down is (${m.accel.map((v) => Number(v).toFixed(1)).join(", ")}) m/s². ` : "";
      return `<div class="oakset" id="${setId(c.id)}">` + first + choice("picture") + choice("night") + sw("bodies", "bodies", KINECT_SWITCHES.bodies.replace("25", "20")) + choice("people") + sw("faces") + sw("depth") +
        choice("model") + choice("hands") + choice("size360", "size") + choice("tilt") + choice("light") + choice("range") + sw("mics") + sw("saveDepth") + sw("saveColor360", "saveColor") + sw("saveSound") +
        `<div class="sub">Night vision: Automatic switches to its infrared camera when it's dark, which sees in the dark (its colour and infrared cameras can't both run at once). ${sensor}` +
        "Picture size and Its microphones start it again (a few seconds); the rest change as it runs.</div>" +
        sw("sentryPicture") + sw("sentryDepth") + `<div class="sub">${KINECT_SENTRY}</div></div>`;
    }
    // (Depth worked out by and Depth smoothing: only where libfreenect2 works the depth out, Linux.)
    const linux = o.linux !== false;
    return `<div class="oakset" id="${setId(c.id)}">` + first + choice("picture") + choice("night") + sw("bodies") + choice("people") + sw("faces") + sw("depth") + choice("model") + choice("hands") + choice("size") +
      choice("exposure") + choice("led") + choice("range") + (linux ? choice("processing") + sw("filters") : "") + sw("mics") + sw("saveDepth") + sw("saveColor") + sw("saveSound") +
      `<div class="sub">Night vision: Automatic switches to its infrared camera when it's dark, which sees in the dark. Bodies: each person's 25 joints, where they are, each hand open, closed or "lasso". ` +
      (linux ? "Depth smoothing evens out the depth, but on a Raspberry Pi it takes most of the graphics chip, which the hand model needs. " : "") +
      `${o.pipeline ? `Its depth is worked out ${o.pipeline === "opengl" ? "with the graphics chip" : o.pipeline === "cpu" ? "by the processor" : `by ${esc(o.pipeline)}`} now. ` : ""}` +
      "Picture size, Its microphones and Depth worked out by start it again (a few seconds); the rest change as it runs.</div>" +
      sw("sentryPicture") + sw("sentryDepth") + `<div class="sub">${KINECT_SENTRY}</div></div>`;
  }
  // A PS4 camera's own settings (multi-camera.js's PS4_OWN): what its picture shows (from its two
  // lenses), its depth, night vision and its pictures' size and rate.
  const PS4_CHOICES = {
    picture: ["Picture", [["side", "Both lenses side by side"], ["merged", "Merged into one"], ["anaglyph", "Red/cyan 3D"], ["blend", "Laid over each other"], ["left", "Left lens"], ["right", "Right lens"],
      ["depth", "Depth"], ["depth-blend", "Picture + depth"], ["depth-side", "Picture | depth"]]],
    night: ["Night vision (black and white, brightened)", [["auto", "Automatic"], ["on", "On"], ["off", "Off"]]],
    model: ["Hand model", [["lite", "Lite"], ["full", "Full"]]],
    hands: ["Hands", [[1, "One"], [2, "Two"]]],
    size: ["Picture size (each lens)", [["1280x800", "1280 × 800"], ["640x400", "640 × 400 (faster)"]]],
    fps: ["Frame rate", [[15, "15"], [30, "30"], [60, "60"], [120, "120 (640 × 400)"]]],
  };
  const PS4_SWITCHES = { depth: "Depth (each hand's distance)" };
  const PS4_NUMBERS = new Set(["hands", "fps"]);
  function ps4SettingsHtml(c, disabled, first = "") {
    const o = c.ps4, id = esc(c.id), dis = disabled ? " disabled" : "";
    const choice = (k) => `<div class="row"><span class="grow">${PS4_CHOICES[k][0]}</span><select data-ps4id="${id}" data-ps4set="${k}"${dis}>` +
      PS4_CHOICES[k][1].map(([v, t]) => `<option value="${v}"${String(o[k]) === String(v) ? " selected" : ""}>${t}</option>`).join("") + "</select></div>";
    const sw = (k) => `<div class="row"><span class="grow">${PS4_SWITCHES[k]}</span><button type="button" class="small${o[k] ? " on" : ""}" data-ps4id="${id}" data-ps4set="${k}" aria-pressed="${!!o[k]}"${dis}>${o[k] ? "On" : "Off"}</button></div>`;
    return `<div class="oakset" id="${setId(c.id)}">` + first + choice("picture") + choice("night") + sw("depth") + choice("model") + choice("hands") + choice("size") + choice("fps") +
      '<div class="sub">The hands are found on its left lens\'s picture; Merged and the depth pictures work the depth out too. Night vision: it has no light of its own, so in the dark its pictures are made black and white and brightened. ' +
      "Its firmware file is chosen on the computer it's plugged into (its ⚙ there). Picture size and Frame rate start it again (a few seconds); the rest change as it runs.</div></div>";
  }
  function oakSettingsHtml(c, disabled, first = "") {
    const o = c.oak, id = esc(c.id), dis = disabled ? " disabled" : "";
    const choice = (k) => `<div class="row"><span class="grow">${OAK_CHOICES[k][0]}</span><select data-oakid="${id}" data-oakset="${k}"${dis}>` +
      OAK_CHOICES[k][1].map(([v, t]) => `<option value="${v}"${String(o[k]) === String(v) ? " selected" : ""}>${t}</option>`).join("") + "</select></div>";
    const sw = (k) => `<div class="row"><span class="grow">${OAK_SWITCHES[k]}</span><button type="button" class="small${o[k] ? " on" : ""}" data-oakid="${id}" data-oakset="${k}" aria-pressed="${!!o[k]}"${dis}>${o[k] ? "On" : "Off"}</button></div>`;
    const depth = o.hasDepth !== false, infrared = o.infrared !== false;
    if (o.zoom === undefined) o.zoom = 100; // (a computer from before: none)
    return `<div class="oakset" id="${setId(c.id)}">` + first + choice("model") + choice("hands") + (depth ? sw("depth") : "") + choice("fps") + choice("zoom") + sw("detect") + (typeof o.showObjects === "boolean" ? sw("showObjects") : "") + (depth ? choice("picture") : "") +
      (infrared ? choice("night") + sw("dots") : "") + sw("imu") +
      `<div class="sub">${infrared ? (o.infrared === null ? "Night vision needs an infrared light (OAK-D Pro); Automatic turns it on when it's dark. " : "Night vision: Automatic turns it on when it's dark. ") : "This camera has no infrared light, so no night vision. "}` +
      (depth ? "Picture: Colour + depth lays the depth over the colour picture; Colour | depth puts them side by side; Left or Right mono is that black-and-white camera, the hands found on it (Night vision On lights it). " : "") +
      "Zoom: its picture's middle, on the camera, so hands further away come out bigger (its objects then have no distance). Changed while the camera runs, it starts again with them (a few seconds).</div></div>";
  }
  $("camRows").addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button");
    if (!b) return;
    if (b.dataset.oakopen) {
      if (openOak.has(b.dataset.oakopen)) openOak.delete(b.dataset.oakopen);
      else openOak.add(b.dataset.oakopen);
      const id = b.dataset.oakopen;
      shownRows = "";
      if (state) renderCameras(state);
      const again = [...$("camRows").querySelectorAll("button[data-oakopen]")].find((x) => x.dataset.oakopen === id);
      if (again) again.focus(); // (the row was drawn again)
    } else if (b.dataset.track) {
      command("pick", { pick: { id: b.dataset.track, tracking: b.getAttribute("aria-pressed") !== "true" } });
    } else if (b.dataset.second) {
      command("pick", { pick: { id: b.dataset.second, secondLook: b.getAttribute("aria-pressed") !== "true" } });
    } else if (b.dataset.camvideo) {
      command("pick", { pick: { id: b.dataset.camvideo, video: b.getAttribute("aria-pressed") !== "true" } });
    } else if (b.dataset.oakset) {
      command("oak", { oak: { id: b.dataset.oakid, options: { [b.dataset.oakset]: b.getAttribute("aria-pressed") !== "true" } } });
    } else if (b.dataset.kinset) {
      command("kinect", { kinect: { id: b.dataset.kinid, options: { [b.dataset.kinset]: b.getAttribute("aria-pressed") !== "true" } } });
    } else if (b.dataset.ps4set) {
      command("ps4", { ps4: { id: b.dataset.ps4id, options: { [b.dataset.ps4set]: b.getAttribute("aria-pressed") !== "true" } } });
    } else if (b.dataset.camset) {
      command("webcam", { webcam: { id: b.dataset.camid, options: { [b.dataset.camset]: b.getAttribute("aria-pressed") !== "true" } } });
    } else if (b.dataset.camauto) {
      command("webcam", { webcam: { id: b.dataset.camid, options: { controls: { [b.dataset.camauto]: b.getAttribute("aria-pressed") !== "true" } } } });
    }
  });
  $("camRows").addEventListener("change", (e) => {
    if (e.target.dataset.camset && e.target.tagName === "SELECT") {
      const k = e.target.dataset.camset, v = e.target.value;
      command("webcam", { webcam: { id: e.target.dataset.camid, options: { [k]: WEBCAM_NUMBERS.has(k) ? Number(v) : v } } });
      return;
    }
    if (e.target.dataset.camctl) {
      command("webcam", { webcam: { id: e.target.dataset.camid, options: { controls: { [e.target.dataset.camctl]: Number(e.target.value) } } } });
      return;
    }
    if (e.target.dataset.ps4set) {
      const k = e.target.dataset.ps4set, v = e.target.value;
      command("ps4", { ps4: { id: e.target.dataset.ps4id, options: { [k]: PS4_NUMBERS.has(k) ? Number(v) : v } } });
      return;
    }
    if (e.target.dataset.kinset) {
      const k = e.target.dataset.kinset, v = e.target.value;
      command("kinect", { kinect: { id: e.target.dataset.kinid, options: { [k]: KINECT_NUMBERS.has(k) ? Number(v) : v } } });
      return;
    }
    if (e.target.dataset.oakset) {
      const k = e.target.dataset.oakset, v = e.target.value;
      command("oak", { oak: { id: e.target.dataset.oakid, options: { [k]: k === "hands" || k === "fps" || k === "zoom" ? Number(v) : v } } });
      return;
    }
    const id = e.target.dataset.id;
    if (!id) return;
    if (e.target.matches("input[type=checkbox]")) command("pick", { pick: { id, use: e.target.checked } }, { quiet: true });
    else if (e.target.matches("select")) command("pick", { pick: { id, role: e.target.value } }, { quiet: true });
  });
  $("camRows").addEventListener("input", (e) => {
    if (!e.target.dataset.camctl) return;
    const v = e.target.closest(".row") && e.target.closest(".row").querySelector(".val");
    if (v) v.textContent = num(Number(e.target.value));
  });
  // Folded away to one line (which are ticked) until wanted; open or not is remembered on this device.
  let camsOpen = (() => {
    try {
      return localStorage.getItem("ht.camsOpen") === "1";
    } catch {
      return false;
    }
  })();
  function foldCameras() {
    $("camBody").hidden = !camsOpen;
    $("camSummary").hidden = camsOpen;
    $("camsShow").textContent = camsOpen ? "Hide" : "Show";
    $("camsShow").setAttribute("aria-expanded", String(camsOpen));
  }
  $("camsShow").addEventListener("click", () => {
    camsOpen = !camsOpen;
    try {
      localStorage.setItem("ht.camsOpen", camsOpen ? "1" : "0");
    } catch {
      // (not remembered here)
    }
    foldCameras();
  });
  foldCameras();
  // Sentry mode's settings and alerts folded away likewise (its switch and its line stay), closed at first.
  let sentryOpen = (() => {
    try {
      return localStorage.getItem("ht.sentryOpen") === "1";
    } catch {
      return false;
    }
  })();
  function foldSentry() {
    $("sentryBody").hidden = !sentryOpen;
    $("sentryShow").textContent = sentryOpen ? "Hide" : "Show";
    $("sentryShow").setAttribute("aria-expanded", String(sentryOpen));
  }
  $("sentryShow").addEventListener("click", () => {
    sentryOpen = !sentryOpen;
    try {
      localStorage.setItem("ht.sentryOpen", sentryOpen ? "1" : "0");
    } catch {
      // (not remembered here)
    }
    foldSentry();
  });
  foldSentry();
  let shownRows = "";
  function renderCameras(s) {
    const a = s.available || {};
    const list = a.cameras || [];
    // Shown while the cameras run too (which ones they are), to change once they're stopped.
    $("camPanel").hidden = false;
    const busy = !!(s.running || s.recording || s.pending);
    // Rebuilt only when something changed (so a select being used isn't swapped under a finger).
    // An OAK camera's settings can be changed while the cameras run, not while recording.
    const fixed = !!s.recording || sending;
    const sig = JSON.stringify(list) + busy + fixed + [...openOak].join();
    // (Not while one of its menus is open under a finger; a button tapped there, ⚙ say, has the
    // focus too, and mustn't hold it back.)
    const using = document.activeElement && (document.activeElement.tagName === "SELECT" || (document.activeElement.tagName === "INPUT" && document.activeElement.type === "range")) &&
      $("camRows").contains(document.activeElement);
    if (sig !== shownRows && !using) {
      shownRows = sig;
      // One ticked that isn't plugged in can be unticked (it's then off the list) while the others
      // run too: it isn't one of them.
      $("camRows").innerHTML = list.map((c) =>
        `<div class="camrow"><label><input type="checkbox" data-id="${esc(c.id)}"${c.use ? " checked" : ""}${(c.present ? !busy : c.use && !fixed) ? "" : " disabled"} /> ` +
        `<span>${esc(c.label)}${c.present ? "" : ' <span class="gone">not plugged in</span>'}</span></label>` +
        `<select data-id="${esc(c.id)}" aria-label="Role of ${esc(c.label)}"${busy ? " disabled" : ""}>${roleOptions(c.role)}</select>` +
        `<button type="button" class="small" data-oakopen="${esc(c.id)}" aria-expanded="${openOak.has(c.id)}" aria-controls="${setId(c.id)}" aria-label="Settings of ${esc(c.label)}">⚙</button>` +
        "</div>" + (openOak.has(c.id) ? camSettingsHtml(c, fixed) : "")).join("");
    }
    const note = $("camNote");
    note.className = "";
    if (busy) note.textContent = s.recording ? "Recording with the cameras ticked. Stop recording, then Stop cameras, to choose others." : "The cameras ticked are on. Stop cameras to choose others (each one's role can be changed under its picture).";
    else if (a.scanning) note.textContent = "Looking for cameras…";
    else if (!list.length) note.textContent = a.note || "No cameras found. Plug one in, then Refresh.";
    else note.textContent = a.note || "Tick the cameras to start; each one's role is where it's worn, or where it stands (north, south, east, west).";
    $("scanBtn").disabled = busy || !!a.scanning || sending;
    const ticked = list.filter((c) => c.use);
    // Folded: how many are ticked, then each camera found on a line of its own, ticked or not.
    $("camSummary").innerHTML = a.scanning && !list.length ? "Looking for cameras…" : !list.length ? "No cameras found."
      : `${ticked.length} of ${list.length} ticked<ul class="camlist">${list.map((c) => `<li>${esc(c.label)}${c.use ? "" : " (not ticked)"}</li>`).join("")}</ul>`;
  }

  // ---------- take details: kept by Hand Tracker (every phone sees the same), sent as typed ----------
  const FIELDS = ["contributor", "location", "task"];
  const LABELS = { contributor: "Contributor", location: "Location", task: "Task" };
  const NOTE = {
    required: "All three are needed to start recording. Each take is named after them, its time and its length, and keeps them in its files.",
    optional: "Optional. Each take is named after these, its time and its length (just its time and length without them), and keeps them in its files. They can be changed after recording too, under Takes.",
  };
  const LOCKED_NOTE = "Locked: this take is named after these; change them under Takes once it's saved.";
  let edits = 0, sentEdits = 0, detailsTimer = null, locked = false, required = false, savedNote = false;
  const readDetails = () => Object.fromEntries(FIELDS.map((k) => [k, $(k).value.trim()]));
  const showNote = () => ($("detailsNote").textContent = locked ? LOCKED_NOTE : savedNote ? "Saved: the next take is named after these." : NOTE[required ? "required" : "optional"]);
  // Folded away until wanted (they're optional), with what they are now in one line; open while
  // they're needed before recording, and opened by itself when a take can't start without them.
  // Open or not is remembered on this device.
  let detailsOpen = (() => {
    try {
      return localStorage.getItem("ht.detailsOpen") === "1";
    } catch {
      return false;
    }
  })();
  function foldDetails() {
    const open = detailsOpen || required;
    $("detailsBody").hidden = !open;
    $("detailsShow").hidden = required;
    $("detailsShow").textContent = open ? "Hide" : "Show";
    $("detailsShow").setAttribute("aria-expanded", String(open));
    const now = FIELDS.map((k) => $(k).value.trim()).filter(Boolean);
    $("detailsSummary").hidden = open;
    $("detailsSummary").textContent = now.length ? now.join(" · ") : "None: takes are named after their time and length.";
  }
  function showDetails(open, remember = true) {
    detailsOpen = open;
    if (remember) {
      try {
        localStorage.setItem("ht.detailsOpen", open ? "1" : "0");
      } catch {
        // (not remembered here)
      }
    }
    foldDetails();
  }
  $("detailsShow").addEventListener("click", () => showDetails(!detailsOpen));
  // All three are needed to start recording (when that's turned on): the empty ones are
  // marked, and the first gets the cursor.
  function markMissing(missing) {
    FIELDS.forEach((k) => $(k).classList.toggle("missing", missing.includes(k)));
    if (missing.length) {
      showDetails(true, false);
      $(missing[0]).focus();
    }
    return listOf(missing.map((k) => LABELS[k]));
  }
  // From Start recording until the take is saved the details are the take's (Hand Tracker says
  // so); the camera previews and controls stay as they are.
  function lockDetails(on) {
    if (on === locked) return;
    locked = on;
    FIELDS.forEach((k) => {
      $(k).disabled = on;
      if (on) $(k).classList.remove("missing");
    });
    savedNote = false;
    showNote();
  }
  // Hand Tracker's details into the boxes, except while some are typed and not yet sent.
  function fillDetails(d) {
    if (!d || edits !== sentEdits) return;
    for (const k of FIELDS) if (document.activeElement !== $(k) && $(k).value !== (d[k] || "")) $(k).value = d[k] || "";
  }
  async function sendDetails() {
    clearTimeout(detailsTimer);
    if (edits === sentEdits) return true;
    const upTo = edits;
    try {
      const res = await post({ action: "details", details: readDetails() }).catch(() => ({}));
      sentEdits = upTo;
      // A take started meanwhile (from another phone, say): it keeps its details, which come back here.
      if (res.locked) {
        lockDetails(true);
        return true;
      }
      if (edits === sentEdits && !locked) {
        savedNote = true;
        showNote();
      }
      return true;
    } catch {
      $("detailsNote").textContent = "Not saved yet: can't reach Hand Tracker.";
      return false;
    }
  }
  FIELDS.forEach((k, i) => {
    $(k).addEventListener("input", () => {
      if ($(k).value.trim()) $(k).classList.remove("missing");
      if (!FIELDS.some((f) => $(f).classList.contains("missing")) && /^Fill in/.test($("message").textContent)) say("");
      edits++;
      clearTimeout(detailsTimer);
      detailsTimer = setTimeout(sendDetails, 700);
    });
    $(k).addEventListener("change", sendDetails);
    $(k).addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (FIELDS[i + 1]) $(FIELDS[i + 1]).focus();
      else $(k).blur();
    });
  });
  // Hidden: tapping "Take details" five times in a row shows whether they're needed before
  // recording, and turns that on or off (for every phone; Hand Tracker keeps it).
  let taps = [];
  $("detailsTitle").addEventListener("click", () => {
    const now = Date.now();
    taps = taps.filter((t) => now - t < 3000).concat(now);
    if (taps.length >= 5) {
      taps = [];
      $("requiredRow").hidden = false;
      showDetails(true, false);
    }
  });
  $("requiredBtn").addEventListener("click", () => command("settings", { settings: { detailsRequired: !required } }));

  // The OAK cameras' pictures on the computer's own screen: off leaves its processor for the
  // hands (a Raspberry Pi with four cameras, nobody looking at its screen).
  let screenOn = true;
  $("screenBtn").addEventListener("click", () => command("settings", { settings: { screenPictures: !screenOn } }));

  // The plant namer (a beta: plant-namer-ui.js), behind its own switch here (off unless turned on,
  // remembered on this phone or browser): 🌿 on each camera names the plant or fungus in its picture,
  // its middle (again every second or so) or where it's tapped, worked out on the device the cameras
  // are on, from its full-size picture (an app that can says so: plantNamer in its state).
  let plantOn = (() => {
    try {
      return localStorage.getItem("ht.plantNamer") === "1";
    } catch {
      return false;
    }
  })();
  let plantView = null;
  const canName = () => !!(state && state.plantNamer && window.PlantNamerUI);
  function showPlant() {
    $("plantPanel").hidden = !canName();
    $("plantBtn").textContent = plantOn ? "On" : "Off";
    $("plantBtn").classList.toggle("on", plantOn);
    $("plantBtn").setAttribute("aria-pressed", String(plantOn));
    $("plantNote").textContent = `A beta, still being tested: 🌿 on each camera names the plant or fungus in its picture (its middle, or where you tap it), worked out on ${(state && state.host) || "the computer"}, which downloads its model (30 MB) the first time. Remembered on this ${window.Capacitor ? "phone" : "browser"}.`;
    document.querySelectorAll("#grid .cam button.plant").forEach((b) => (b.hidden = !(plantOn && canName())));
    if (plantView && !(plantOn && canName())) plantView.close();
  }
  $("plantBtn").addEventListener("click", () => {
    plantOn = !plantOn;
    try {
      localStorage.setItem("ht.plantNamer", plantOn ? "1" : "0");
    } catch {
      // (not remembered here)
    }
    showPlant();
  });
  function openPlantNamer(i) {
    const c = state && (state.cameras || [])[i];
    const pic = document.querySelector(`#cam${i} .pic`);
    if (!c || !pic) return;
    if (plantView) {
      const same = plantView.element.parentElement === pic;
      plantView.close();
      if (same) return;
    }
    const index = c.index;
    plantView = PlantNamerUI.open(pic, {
      target: () => pic.querySelector("img"),
      name: async (spot) => {
        const res = await post({ action: "plantName", plant: spot ? { index, spot } : { index } });
        if (typeof res.plant !== "string") return { error: res.message || res.error || "It didn't answer." };
        return JSON.parse(res.plant);
      },
      live: !bt, // (over Bluetooth, only when asked: each look is a request on a slow link)
      onClose: () => (plantView = null),
    });
  }

  // Each camera's video saved with the take (beside its motion capture), with sound or not.
  let videoOn = true, soundOn = true;
  $("videoBtn").addEventListener("click", () => command("settings", { settings: { video: !videoOn } }));
  $("soundBtn").addEventListener("click", () => command("settings", { settings: { sound: !soundOn } }));
  // ...and its quality: how much of the picture's detail is kept, and so how big the files are.
  $("qualitySel").addEventListener("change", () => command("settings", { settings: { videoQuality: $("qualitySel").value } }));
  // The battery reminder: on or off, and after how many hours on (for a rig on a battery).
  let reminderOn = false;
  // Its time: an hours menu (0-99) and a minutes menu (0-59); 0 h 0 min is 1 min.
  for (const [id, n] of [["batteryH", 100], ["batteryM", 60]]) for (let i = 0; i < n; i++) $(id).add(new Option(String(i), String(i)));
  const hoursPicked = () => Math.max(1 / 60, Number($("batteryH").value) + Number($("batteryM").value) / 60);
  $("batteryBtn").addEventListener("click", () => command("settings", { settings: { batteryReminder: !reminderOn, batteryHours: hoursPicked() } }));
  for (const id of ["batteryH", "batteryM"]) $(id).addEventListener("change", () => command("settings", { settings: { batteryHours: hoursPicked() } }));
  $("reminderReset").addEventListener("click", () => confirm("Count the battery reminder's hours from now?") && command("settings", { settings: { resetReminder: true } }));
  $("onTimeReset").addEventListener("click", () => confirm("Count its time on, and the battery reminder's, from now (a new or charged battery)?") && command("settings", { settings: { resetOnTime: true } }));
  // A photo from each camera as the take starts, saved with it too.
  let photoOn = true, sensorsOn = false;
  $("sensorsBtn").addEventListener("click", () => command("settings", { settings: { sensors: !sensorsOn } }));
  // A notification when the CPU, GPU or memory stays high: each its own switch (a rig from before has none).
  let alertsOn = {};
  for (const k of ["cpu", "gpu", "memory", "net"])
    $(`alert${k[0].toUpperCase()}${k.slice(1)}Btn`).addEventListener("click", () => command("settings", { settings: { alerts: { [k]: !alertsOn[k] } } }));
  $("photoBtn").addEventListener("click", () => command("settings", { settings: { photo: !photoOn } }));
  const QUALITY_NOTES = {
    low: " Small files: under half the size of Standard, with a softer picture.",
    standard: "",
    high: " High: sharper, about twice the size of Standard.",
    best: " Best: the sharpest, about four times the size of Standard.",
  };

  // ---------- Sentry mode (sentry.js on the computer) ----------
  // Hidden: tapping the page's title five times (or Ctrl+Alt+S) shows it, on every page the
  // computer serves, and hides it again. Then: on or off (on starts the cameras if they're off),
  // ignoring pets and animals, tracking hands while it's on (off: a take records videos only),
  // the boxes over each camera's preview (tap one to leave it out of what's watched; the grid and
  // the sensitivity for every camera), what an alert saves, the alerts on this phone (in the Hand
  // Tracker app) and through ntfy, and the alerts themselves, each with its photo (a slice of the
  // takes folder, as the takes come).
  let sentry = null; // the computer's Sentry state (null: it has none)
  let titleTaps = [];
  // (A Hand Tracker from before Sentry mode was set up here says nothing while it's hidden.)
  const toggleSentry = () => {
    if (!state) return;
    if (!sentry || (sentry.shown === undefined && !sentry.armed)) return say(`Sentry mode needs a newer Hand Tracker on ${state.host || "this computer"}: update it there.`, true);
    command("sentry", { sentry: { shown: !(sentry.shown || sentry.armed) } }, { quiet: true });
  };
  $("title").addEventListener("click", () => {
    const now = Date.now();
    titleTaps = titleTaps.filter((t) => now - t < 3000).concat(now);
    if (titleTaps.length >= 5) {
      titleTaps = [];
      toggleSentry();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      toggleSentry();
    }
  });
  const sentryCommand = (c, quiet = true) => command("sentry", { sentry: c }, { quiet });
  // Boxes shown over the previews (this page only: hide them to see the pictures).
  const BOXES_KEY = "hand-tracker-sentry-boxes";
  let boxesOn = true;
  try {
    boxesOn = localStorage.getItem(BOXES_KEY) !== "off";
  } catch {}
  const setToggle = (id, on, disabled = false) => {
    const b = $(id);
    b.textContent = on ? "On" : "Off";
    b.classList.toggle("on", !!on);
    b.setAttribute("aria-pressed", String(!!on));
    b.disabled = disabled;
  };
  for (let n = 1; n <= 9; n++) $("sentryRows").insertAdjacentHTML("beforeend", `<option value="${n}">${n}</option>`);
  for (let n = 1; n <= 16; n++) $("sentryCols").insertAdjacentHTML("beforeend", `<option value="${n}">${n}</option>`);
  $("sentryBtn").addEventListener("click", () => sentryCommand({ armed: !(sentry && sentry.armed) }, false));
  $("sentryPets").addEventListener("click", () => sentryCommand({ ignoreAnimals: !(sentry && sentry.ignoreAnimals) }));
  $("sentryTrack").addEventListener("click", () => sentryCommand({ trackAnimals: !(sentry && sentry.trackAnimals) }));
  $("sentryTrackMove").addEventListener("click", () => sentryCommand({ animalsMotion: !(sentry && sentry.animalsMotion) }));
  $("sentryHands").addEventListener("click", () => sentryCommand({ handTracking: !(sentry && sentry.handTracking) }, false));
  for (const [id, k] of [["sentryPhoto", "photo"], ["sentryVideo", "video"], ["sentrySound", "sound"]]) {
    $(id).addEventListener("click", () => sentryCommand({ [k]: !(sentry && sentry[k]) }));
  }
  $("sentryRows").addEventListener("change", () => sentryCommand({ rows: Number($("sentryRows").value) }));
  $("sentryCols").addEventListener("change", () => sentryCommand({ cols: Number($("sentryCols").value) }));
  $("sentrySens").addEventListener("change", () => sentryCommand({ sensitivity: $("sentrySens").value }));
  $("sentryAll").addEventListener("click", () => sentryCommand({ watchAll: true }, false));
  $("sentryBoxes").addEventListener("click", () => {
    boxesOn = !boxesOn;
    try {
      localStorage.setItem(BOXES_KEY, boxesOn ? "on" : "off");
    } catch {}
    if (state) renderSentry(state);
  });
  $("sentryNtfy").addEventListener("click", () => sentryCommand({ ntfy: { on: !(sentry && sentry.ntfy && sentry.ntfy.on) } }));
  $("sentryNtfyPhoto").addEventListener("click", () => sentryCommand({ ntfy: { photo: !(sentry && sentry.ntfy && sentry.ntfy.photo) } }));
  $("sentryServerSave").addEventListener("click", () => {
    const v = $("sentryServer").value.trim() || "https://ntfy.sh";
    if (!/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(v)) return say("That isn't a web address (https://…).", true);
    sentryCommand({ ntfy: { server: v } }, false);
  });
  $("sentryTest").addEventListener("click", () => sentryCommand({ ntfy: { test: true } }, false));
  // Home Assistant's webhook (sentry.js's homeAssistant): on, its address, a test.
  $("sentryHa").addEventListener("click", () => sentryCommand({ ha: { on: !(sentry && sentry.ha && sentry.ha.on) } }));
  $("sentryHaSave").addEventListener("click", () => {
    const v = $("sentryHaUrl").value.trim();
    if (v && !/^https?:\/\/[^\s/?#]+\/api\/webhook\/[A-Za-z0-9_-]{1,200}$/i.test(v)) return say("That isn't a Home Assistant webhook's address (http://…/api/webhook/…).", true);
    sentryCommand({ ha: { url: v } }, false);
  });
  $("sentryHaTest").addEventListener("click", () => sentryCommand({ ha: { test: true } }, false));
  $("sentryNewTopic").addEventListener("click", () => {
    if (confirm("Make a new topic? Phones subscribed to the old one stop getting alerts until they subscribe to the new one.")) sentryCommand({ ntfy: { newTopic: true } }, false);
  });

  // Alerts on this phone, from the Hand Tracker app (SentryWatchService.java): this computer
  // among the ones it watches, or not.
  const watcher = rig && onPhoneApp && !inCluster ? (typeof cap.registerPlugin === "function" ? cap.registerPlugin("SentryWatch") : cap.Plugins && cap.Plugins.SentryWatch) : null;
  let watching = null; // null: not known yet
  async function lookAtWatcher() {
    try {
      const s = await watcher.status();
      watching = !!s.on && (s.rigs || []).includes(rig.toLowerCase());
    } catch {
      watching = false;
    }
    if (state) renderSentry(state);
  }
  if (watcher) {
    $("sentryWatchRow").hidden = false;
    lookAtWatcher();
    $("sentryWatch").addEventListener("click", async () => {
      try {
        const s = await watcher.status();
        const me = rig.toLowerCase();
        const others = (s.on ? s.rigs || [] : []).filter((r) => r !== me);
        const keyOf = (r) => {
          try {
            return localStorage.getItem(`hand-tracker-remote-key:${r}`) || "";
          } catch {
            return "";
          }
        };
        const list = (watching ? others : [...others, me]).map((r) => ({ rig: r, key: keyOf(r) }));
        if (list.length) await watcher.start({ rigs: list });
        else await watcher.stop();
        say(watching ? "This phone no longer gets this computer's alerts." : "This phone gets this computer's alerts now, as notifications.");
      } catch (err) {
        say(String((err && err.message) || err), true);
      }
      lookAtWatcher();
    });
  }

  // Deleting: an alert (its photo and video too), or every Sentry photo and video on the
  // computer, older ones included. Two taps: the first arms it for a few seconds.
  let delArmed = "", delArmedAt = 0;
  const isArmed = (what) => delArmed === what && Date.now() - delArmedAt < 4000;
  async function sentryDelete(what) {
    if (!isArmed(what)) {
      delArmed = what;
      delArmedAt = Date.now();
      if (state) renderSentry(state);
      setTimeout(() => state && renderSentry(state), 4100);
      return;
    }
    delArmed = "";
    await sentryCommand(what === "all" ? { deleteAll: true } : { deleteAlerts: [what] }, false);
    loadTakes();
  }
  $("sentryDelAll").addEventListener("click", () => sentryDelete("all"));
  $("sentryAlerts").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-del]");
    if (b && !b.disabled) sentryDelete(b.dataset.del);
    const keep = e.target.closest("button[data-keep]"), give = e.target.closest("button[data-give]");
    if (keep) alertAct(keep.dataset.keep, keep.dataset.kind, false);
    if (give) alertAct(give.dataset.give, give.dataset.kind, true);
  });

  const sentryPhotos = new Map(); // photo's file name -> its picture here (or "" while it comes)
  async function sentryPhoto(name) {
    sentryPhotos.set(name, "");
    try {
      const r = await api(`/api/take?f=${encodeURIComponent(name)}&at=0`);
      if (r.status === 200 && r.bytes && r.bytes.length) sentryPhotos.set(name, URL.createObjectURL(new Blob([r.bytes], { type: "image/jpeg" })));
    } catch {
      sentryPhotos.delete(name); // tried again next time
    }
    if (state) renderSentry(state);
  }

  // The boxes over one camera's picture: rows by columns, each left out or watched, and moving.
  function drawBoxes(el, cam) {
    const show = !!(sentry && sentry.rows && (sentry.shown || sentry.armed) && boxesOn && cam);
    el.hidden = !show;
    if (!show) return;
    const sig = `${sentry.rows}x${sentry.cols}`;
    if (el.dataset.grid !== sig) {
      el.dataset.grid = sig;
      el.style.gridTemplateColumns = `repeat(${sentry.cols}, 1fr)`;
      el.style.gridTemplateRows = `repeat(${sentry.rows}, 1fr)`;
      el.innerHTML = Array.from({ length: sentry.rows * sentry.cols }, (_, n) => `<button type="button" data-cell="${n}" aria-pressed="false"></button>`).join("");
    }
    el.dataset.camera = String(cam.index);
    const off = new Set(cam.off || []), hot = new Set(cam.hot || []);
    for (const b of el.children) {
      const n = Number(b.dataset.cell);
      const isOff = b.dataset.pending ? b.dataset.pending === "off" : off.has(n);
      if (b.dataset.pending && b.dataset.pending === (off.has(n) ? "off" : "on")) delete b.dataset.pending; // the computer has it now
      b.classList.toggle("off", isOff);
      b.classList.toggle("hot", !isOff && hot.has(n));
      b.setAttribute("aria-pressed", String(isOff));
      b.title = isOff ? "Not watched: tap to watch this box" : "Watched: tap to leave this box out";
    }
  }
  // A box tapped: left out, or watched again (shown at once; the computer confirms).
  function tapBox(b) {
    const el = b.parentElement;
    const camera = Number(el.dataset.camera), cell = Number(b.dataset.cell);
    if (!Number.isInteger(camera) || !Number.isInteger(cell)) return;
    const off = !b.classList.contains("off");
    b.dataset.pending = off ? "off" : "on";
    b.classList.toggle("off", off);
    b.classList.remove("hot");
    sentryCommand({ box: { camera, cell, off } });
  }

  function renderSentry(s) {
    sentry = s.sentry || null;
    const st = sentry;
    const open = !!(st && (st.shown || st.armed));
    $("sentryPanel").hidden = !open;
    const cams = s.cameras || [];
    const camOf = (i) => (st && Array.isArray(st.cameras) ? st.cameras.find((c) => c.index === i) : null);
    cams.forEach((c, i) => {
      const el = document.querySelector(`#cam${i} .boxes`);
      if (el) drawBoxes(el, open ? camOf(i) : null);
    });
    drawBoxes($("fullBoxes"), open && full ? camOf(full.i) : null);
    if (!open) return;
    const where = s.host || "the computer";
    const newer = !!st.rows; // a Hand Tracker from before Sentry's settings came to this page has only on and off
    setToggle("sentryBtn", st.armed, sending);
    $("sentryNote").textContent = !newer
      ? (st.armed ? `Watching ${where}'s cameras for movement. ` : `Off. `) + `Update Hand Tracker on ${where} to set Sentry up from here.`
      : st.note || "";
    $("sentrySettings").hidden = !newer;
    if (newer) {
      setToggle("sentryPets", st.ignoreAnimals, sending);
      // (A Hand Tracker from before tracking animals doesn't have it.)
      $("sentryTrackBox").hidden = typeof st.trackAnimals !== "boolean";
      setToggle("sentryTrack", st.trackAnimals, sending);
      $("sentryTrackMoveBox").hidden = !st.trackAnimals;
      setToggle("sentryTrackMove", st.animalsMotion, sending);
      // (A Hand Tracker from before this switch tracks hands all the time.)
      $("sentryHandsBox").hidden = typeof st.handTracking !== "boolean";
      setToggle("sentryHands", st.handTracking, sending);
      setToggle("sentryPhoto", st.photo, sending);
      setToggle("sentryVideo", st.video, sending);
      setToggle("sentrySound", st.sound, sending || !st.video);
      setToggle("sentryBoxes", boxesOn);
      $("sentryBoxes").disabled = false;
      for (const [id, v] of [["sentryRows", st.rows], ["sentryCols", st.cols], ["sentrySens", st.sensitivity]]) {
        if (document.activeElement !== $(id)) $(id).value = String(v);
        $(id).disabled = sending;
      }
      const left = (st.cameras || []).reduce((n, c) => n + (c.off || []).length, 0);
      $("sentryAll").disabled = sending || !left;
      if (watcher) setToggle("sentryWatch", !!watching, watching === null);
      const n = st.ntfy || {};
      setToggle("sentryNtfy", n.on, sending);
      $("sentryNtfyBox").hidden = !n.on;
      if (n.on) {
        const server = String(n.server || "https://ntfy.sh").replace(/\/+$/, "");
        $("sentryTopic").textContent = n.topic || "";
        $("sentryServerName").textContent = server.replace(/^https?:\/\//, "");
        const link = $("sentryLink");
        link.href = `${server}/${encodeURIComponent(n.topic || "")}`;
        link.textContent = link.href;
        if (document.activeElement !== $("sentryServer")) $("sentryServer").value = server;
        setToggle("sentryNtfyPhoto", n.photo, sending);
        for (const id of ["sentryTest", "sentryNewTopic", "sentryServerSave"]) $(id).disabled = sending;
      }
      // (a Hand Tracker from before Home Assistant's webhook doesn't have it)
      const ha = st.ha && st.ha.can ? st.ha : null;
      $("sentryHa").closest(".row").hidden = !ha;
      $("sentryHaBox").hidden = !(ha && ha.on);
      if (ha) {
        setToggle("sentryHa", ha.on, sending);
        if (document.activeElement !== $("sentryHaUrl")) $("sentryHaUrl").value = ha.url || "";
        for (const id of ["sentryHaSave", "sentryHaTest"]) $(id).disabled = sending;
      }
    }
    const events = st.events || [];
    for (const e of events) if (e.photo && !sentryPhotos.has(e.photo)) sentryPhoto(e.photo);
    const p = (n) => String(n).padStart(2, "0");
    $("sentryAlerts").innerHTML = events.length
      ? events
          .map((e) => {
            const t = new Date(e.at);
            const when = `${t.toLocaleDateString()} ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;
            const img = e.photo && sentryPhotos.get(e.photo) ? `<img src="${esc(sentryPhotos.get(e.photo))}" alt="" />` : "";
            const video = e.video ? `<br />Video: ${esc(e.video)}${e.seconds ? ` (${clock(e.seconds)})` : ""}` : "";
            const problem = e.problem ? `<br /><span class="err">${esc(e.problem)}</span>` : "";
            const armed = isArmed(e.id);
            const del = st.canDelete
              ? `<button type="button" class="small del${armed ? " armed" : ""}" data-del="${esc(e.id)}"${sending ? " disabled" : ""} title="Delete this alert, with its photo and video">${armed ? "Tap again" : "Delete"}</button>`
              : "";
            // Its photo and its video, each to download or share by itself.
            const acts = ["photo", "video"].filter((k) => e[k]).flatMap((k) => [
              `<button type="button" class="small" data-keep="${esc(e.id)}" data-kind="${k}" title="Its ${k}, to this device">Download ${k}</button>`,
              canShare([{ name: e[k], blob: new Blob([], { type: typeOf(e[k]) }) }]) ? `<button type="button" class="small" data-give="${esc(e.id)}" data-kind="${k}" title="Its ${k}, to another app">Share ${k}</button>` : "",
            ]).join("");
            const animal = e.animal ? ` · ${esc(e.animal.replace(/^./, (c) => c.toUpperCase()))}` : "";
            return `<div class="alert">${img}<div><b>${esc(e.camera)}</b>${animal}<div class="meta">${esc(when)}${video}${problem}</div></div><div class="acts">${acts}${del}</div></div>`;
          })
          .join("")
      : '<div class="muted">No alerts yet.</div>';
    const delAll = $("sentryDelAll");
    delAll.hidden = !st.canDelete;
    delAll.disabled = sending;
    delAll.classList.toggle("armed", isArmed("all"));
    delAll.textContent = isArmed("all") ? `Tap again to delete them all from ${where}` : "Delete every Sentry photo and video";
  }

  // ---------- Home Assistant (the user, 2026-11-26): each camera as an MJPEG camera there ----------
  // Its addresses, by the device's Tailscale address where it has one (Home Assistant on pi reaches it so, with no
  // password); elsewhere any username and this device's key as the password.
  $("haCopyKey").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(key);
      say("The password (this device's key) is copied.");
    } catch {
      say("It couldn't be copied here.", true);
    }
  });
  function renderHa(s) {
    const panel = $("haPanel");
    panel.hidden = !s.ha;
    if (!s.ha) return;
    const port = rig ? String(rig).split(":").pop() : location.port || "80";
    const name = s.tailnet || (rig ? String(rig).replace(/:\d+$/, "") : location.hostname);
    const base = `http://${name}:${port}`;
    const cams = (s.cameras || []).map((c, i) => ({ c, i })).filter(({ c }) => c && !c.error);
    $("haCams").innerHTML = cams.length
      ? cams.map(({ c, i }) => `<div class="row"><span class="grow"><b>${esc(c.role || c.name || `Camera ${i + 1}`)}</b><br />MJPEG URL: <code>${esc(`${base}/api/ha/mjpeg?i=${i}`)}</code><br />Still image URL: <code>${esc(`${base}/api/ha/still?i=${i}`)}</code></span></div>`).join("")
      : '<div class="muted">No camera is running: start the cameras, then add them.</div>';
    $("haLogin").textContent = s.tailnet
      ? "Over Tailscale (as above) it needs no username or password. Elsewhere on the network: any username, and this device's key as the password."
      : "Username: anything (hand-tracker, say). Password: this device's key.";
    $("haCopyKey").hidden = !key || !(navigator.clipboard && navigator.clipboard.writeText);
  }

  // ---------- the baby monitor (baby-monitor.js): shown and hidden with Sentry's panel ----------
  // Its switch and settings, how loud the room is (and where it goes off), its alerts (each one's sound clip and
  // videos to play), and listening live: the computer's sound a moment behind (its /api/listen, 16 kHz PCM).
  const babyCommand = (c, quiet = true) => command("baby", { baby: c }, { quiet });
  let baby = null, babySettings = false, live = null;
  $("babyBtn").addEventListener("click", () => babyCommand({ armed: !(baby && baby.armed) }, false));
  $("babyShow").addEventListener("click", () => {
    babySettings = !babySettings;
    if (state) renderBaby(state);
  });
  $("babyTrigger").addEventListener("change", () => babyCommand({ trigger: $("babyTrigger").value }, false));
  $("babySens").addEventListener("change", () => babyCommand({ sensitivity: $("babySens").value }));
  $("babySound").addEventListener("click", () => babyCommand({ soundClip: !(baby && baby.soundClip) }));
  $("babyVideo").addEventListener("click", () => babyCommand({ videoClip: !(baby && baby.videoClip) }, false));
  $("babyListenOn").addEventListener("click", () => babyCommand({ listen: !(baby && baby.listen) }));
  $("babyTest").addEventListener("click", () => babyCommand({ test: true }, false));
  $("babyListen").addEventListener("click", () => (live ? stopLive() : startLive()));
  let babyDelArmed = "", babyDelAt = 0;
  const babyArmed = (what) => babyDelArmed === what && Date.now() - babyDelAt < 4000;
  async function babyDelete(what) {
    if (!babyArmed(what)) {
      babyDelArmed = what;
      babyDelAt = Date.now();
      if (state) renderBaby(state);
      setTimeout(() => state && renderBaby(state), 4100);
      return;
    }
    babyDelArmed = "";
    await babyCommand(what === "all" ? { deleteAll: true } : { deleteAlerts: [what] }, false);
    loadTakes();
  }
  $("babyDelAll").addEventListener("click", () => babyDelete("all"));
  $("babyAlerts").addEventListener("click", (e) => {
    const del = e.target.closest("button[data-babydel]");
    if (del && !del.disabled) babyDelete(del.dataset.babydel);
    const play = e.target.closest("button[data-play]");
    if (play) playVideo(play.dataset.play, play.dataset.title || "Baby monitor");
  });

  // Listening live: each answer the sound after the last one had, played a moment behind (so it's smooth).
  async function startLive() {
    if (live) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return say("This browser can't play live sound.", true);
    const ctx = new AC();
    await ctx.resume().catch(() => {});
    const l = (live = { ctx, next: 0, seq: -1, stop: false });
    if (state) renderBaby(state);
    let fails = 0;
    while (!l.stop) {
      try {
        const r = await api(`/api/listen${l.seq >= 0 ? `?after=${l.seq}` : ""}`);
        if (l.stop) break;
        if (r.status === 200 && r.bytes && r.bytes.length) {
          fails = 0;
          const m = /seq=(\d+)/.exec(r.type || "");
          if (m) l.seq = Number(m[1]);
          playPcm(l, r.bytes);
        } else if (r.status === 409) {
          say("The baby monitor isn't listening live any more.", true);
          break;
        } else if (r.status !== 204) {
          if (++fails > 5) throw new Error(`it answered ${r.status}`);
          await sleep(500);
        }
      } catch (err) {
        if (++fails > 5) {
          say(err.auth ? needsKey() : `Listening stopped: ${err.message || err}`, true);
          break;
        }
        await sleep(1000);
      }
    }
    if (live === l) stopLive();
  }
  function playPcm(l, bytes) {
    const n = bytes.length >> 1;
    if (!n) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    const buf = l.ctx.createBuffer(1, n, 16000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
    const src = l.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(l.ctx.destination);
    const now = l.ctx.currentTime;
    if (l.next < now + 0.05 || l.next > now + 2) l.next = now + 0.3;
    src.start(l.next);
    l.next += buf.duration;
  }
  function stopLive() {
    const l = live;
    live = null;
    if (!l) return;
    l.stop = true;
    l.ctx.close().catch(() => {});
    if (state) renderBaby(state);
  }

  // Talking to the baby (the user, 2026-11-27: "two way communication so you can speak to the baby"; tap to talk,
  // again to stop): this device's microphone (its echo cancelling on), 16 kHz G.711 µ-law a quarter of a second at a
  // time to the computer's /api/talk, which plays it (its alerts paused meanwhile). The room's live sound is paused
  // here while talking (no echo), and goes on again after if it was on.
  let talk = null;
  const TALK_PIECE = 4000; // samples: a quarter of a second
  const canMic = () => !!(window.isSecureContext !== false && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
  $("babyTalk").addEventListener("click", () => (talk ? stopTalk() : startTalk()));
  function ulawOf(s) {
    let x = Math.round(Math.max(-1, Math.min(1, s)) * 32767);
    const sign = x < 0 ? 0x80 : 0;
    if (sign) x = -x;
    x = Math.min(32635, x) + 0x84;
    let exp = 7;
    for (let mask = 0x4000; !(x & mask) && exp > 0; mask >>= 1) exp--;
    return ~(sign | (exp << 4) | ((x >> (exp + 3)) & 0x0f)) & 0xff;
  }
  async function startTalk() {
    if (talk) return;
    if (bt) return say("Talking needs Wi-Fi or Tailscale: Bluetooth is too slow for it.", true);
    if (!canMic()) return say("This page can't use the microphone here.", true);
    const t = (talk = { stop: false, seq: 0, sending: 0, fails: 0, resumeLive: !!live, stream: null, ctx: null, proc: null });
    if (live) stopLive();
    if (state) renderBaby(state);
    try {
      t.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
    } catch (err) {
      if (talk === t) talk = null;
      if (state) renderBaby(state);
      return say(`The microphone can't be used: ${err.message || err}`, true);
    }
    if (t.stop) return t.stream.getTracks().forEach((x) => x.stop());
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = (t.ctx = new AC());
    await ctx.resume().catch(() => {});
    const ratio = ctx.sampleRate / 16000;
    const piece = new Uint8Array(TALK_PIECE);
    let filled = 0, acc = 0, n = 0, phase = 0;
    // (averaged down to 16 kHz as it comes; a script processor: no module to load, on every browser)
    const proc = (t.proc = ctx.createScriptProcessor(4096, 1, 1));
    proc.onaudioprocess = (e) => {
      if (t.stop) return;
      const x = e.inputBuffer.getChannelData(0);
      for (let i = 0; i < x.length; i++) {
        acc += x[i];
        n++;
        if (++phase >= ratio) {
          phase -= ratio;
          piece[filled++] = ulawOf(acc / n);
          acc = 0;
          n = 0;
          if (filled === TALK_PIECE) {
            sendTalk(t, piece.slice());
            filled = 0;
          }
        }
      }
    };
    ctx.createMediaStreamSource(t.stream).connect(proc);
    proc.connect(ctx.destination); // (its output stays silent: nothing's written to it)
  }
  async function sendTalk(t, bytes) {
    if (t.stop || t.sending > 2) return; // (the computer slow to take it: dropped, so what it plays stays close to now)
    t.sending++;
    try {
      const r = await api("/api/talk", { method: "POST", body: JSON.stringify({ seq: t.seq++, ulaw: toBase64(bytes) }) });
      if (r.status === 200) t.fails = 0;
      else if (r.status === 409 || ++t.fails > 4) {
        let why = "";
        try {
          why = r.json().error || "";
        } catch {
          // (no words with it)
        }
        if (talk === t) {
          say(why || `Talking stopped: it answered ${r.status}.`, true);
          stopTalk(false);
        }
      }
    } catch (err) {
      if (++t.fails > 4 && talk === t) {
        say(err.auth ? needsKey() : `Talking stopped: ${err.message || err}`, true);
        stopTalk(false);
      }
    } finally {
      t.sending--;
    }
  }
  function stopTalk(tell = true) {
    const t = talk;
    talk = null;
    if (!t) return;
    t.stop = true;
    try {
      if (t.proc) t.proc.onaudioprocess = null;
      if (t.stream) t.stream.getTracks().forEach((x) => x.stop());
      if (t.ctx) t.ctx.close().catch(() => {});
    } catch {
      // (already gone)
    }
    // (after the pieces still on their way: the computer then knows it's over, not started again by a late one)
    if (tell) {
      (async () => {
        for (let i = 0; i < 40 && t.sending > 0; i++) await sleep(50);
        await api("/api/talk", { method: "POST", body: JSON.stringify({ stop: true }) });
      })().catch(() => {});
    }
    if (state) renderBaby(state);
    // (the room's sound again, as before: a moment later, once the last of the voice has been played there)
    if (t.resumeLive) setTimeout(() => !live && !talk && baby && baby.armed && baby.listen && startLive(), 800);
  }

  function renderBaby(s) {
    baby = s.baby || null;
    const b = baby;
    const open = !!(b && (b.shown || b.armed));
    $("babyPanel").hidden = !open;
    if (!open) {
      if (live) stopLive();
      if (talk) stopTalk(false);
      return;
    }
    const where = s.host || "the computer";
    const newer = typeof b.trigger === "string"; // (a Hand Tracker from before the baby monitor has none)
    setToggle("babyBtn", b.armed, sending);
    const what = (sound) => (sound === "crying" ? "Crying" : "A loud sound");
    $("babyNote").textContent = b.note || (b.armed
      ? b.episode ? `${what(b.episode.sound)} on ${where} now.` : `Listening on ${where}${b.trigger === "crying" ? " for crying" : ""}.`
      : `Off. On, ${where} listens and tells you when it hears ${b.trigger === "crying" ? "crying" : "a loud sound"}.`);
    const lv = b.level, meter = $("babyMeter");
    meter.hidden = !b.armed || !lv;
    if (lv) {
      const lo = lv.usual - 10, hi = lv.usual + 40;
      const at = (x) => `${Math.max(0, Math.min(100, ((x - lo) / (hi - lo)) * 100))}%`;
      meter.querySelector(".fill").style.width = at(lv.db);
      meter.querySelector(".mark").style.left = at(lv.over);
      meter.querySelector(".mark").hidden = b.trigger === "crying";
      meter.classList.toggle("on", !!b.episode);
    }
    $("babyShow").hidden = !newer;
    $("babyShow").setAttribute("aria-expanded", String(babySettings));
    $("babyShow").textContent = babySettings ? "Hide" : "Settings";
    $("babySettings").hidden = !(newer && babySettings);
    if (newer) {
      for (const [id, v] of [["babyTrigger", b.trigger], ["babySens", b.sensitivity]]) {
        if (document.activeElement !== $(id)) $(id).value = String(v);
        $(id).disabled = sending;
      }
      const model = String(b.model || "");
      $("babyTriggerSub").textContent = b.trigger === "crying"
        ? `Only crying sets it off: a sound model on ${where} tells it from other sound (its model is downloaded the first time, 4 MB)${model === "loading" ? ": getting it ready…" : /^error/.test(model) ? `: ${model.replace(/^error: /, "")}` : "."}`
        : "Sound louder than the room usually is (the red mark), for a second or more, sets it off.";
      setToggle("babySound", b.soundClip, sending);
      setToggle("babyVideo", b.videoClip, sending);
      setToggle("babyListenOn", b.listen, sending);
    }
    const canListen = !!(b.armed && b.listen);
    if (live && !canListen) stopLive();
    $("babyListen").hidden = !canListen;
    $("babyListen").textContent = live ? "⏹ Stop listening" : "🔊 Listen";
    $("babyListen").disabled = !!talk; // (paused while talking: no echo)
    // Talking: on a monitor that can play a voice (this one's Hand Tracker new enough), from a page with a microphone.
    const canTalk = !!(b.armed && b.canTalk);
    if (talk && !canTalk) stopTalk(false);
    const talkHere = canTalk && !bt && canMic();
    $("babyTalk").hidden = !talkHere;
    $("babyTalk").textContent = talk ? "⏹ Stop talking" : "🎙 Talk";
    $("babyTalk").setAttribute("aria-pressed", String(!!talk));
    $("babyTalk").classList.toggle("on", !!talk);
    $("babyTalkNote").hidden = !(canTalk && !talkHere) && !talk;
    $("babyTalkNote").textContent = talk
      ? `Talking to the room on ${where}: tap Stop talking when you're done. Its alerts are paused meanwhile.`
      : bt ? "Talking to the room needs Wi-Fi or Tailscale (Bluetooth is too slow for it)."
        : "Talking to the room needs a Hand Tracker app (a browser can't use the microphone on this page's address).";
    $("babyTest").hidden = !(newer && babySettings);
    $("babyTest").disabled = sending;
    const events = b.events || [];
    const p = (n) => String(n).padStart(2, "0");
    $("babyAlerts").innerHTML = events.length
      ? events.map((e) => {
        const t = new Date(e.at);
        const when = `${t.toLocaleDateString()} ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;
        const plays = [
          ...(e.audio ? [`<button type="button" class="small" data-play="${esc(e.audio)}" data-title="${esc(`${what(e.sound)} · ${when}`)}">▶ Sound</button>`] : []),
          ...(e.videos || []).map((v) => `<button type="button" class="small" data-play="${esc(v)}" data-title="${esc(`${what(e.sound)} · ${when}`)}">▶ ${esc(videoLabel(v) === "Video" ? (/^Baby_([^_]+)_/.exec(v) || [])[1] || "Video" : videoLabel(v))}</button>`),
        ].join("");
        const armed = babyArmed(e.id);
        const del = b.canDelete ? `<button type="button" class="small del${armed ? " armed" : ""}" data-babydel="${esc(e.id)}"${sending ? " disabled" : ""}>${armed ? "Tap again" : "Delete"}</button>` : "";
        const problem = e.problem ? `<br /><span class="err">${esc(e.problem)}</span>` : "";
        return `<div class="alert"><div><b>${esc(what(e.sound))}</b>${e.seconds ? ` · ${clock(e.seconds)}` : ""}<div class="meta">${esc(when)}${problem}</div></div><div class="acts">${plays}${del}</div></div>`;
      }).join("")
      : '<div class="muted">No alerts yet.</div>';
    const delAll = $("babyDelAll");
    delAll.hidden = !b.canDelete || !events.length;
    delAll.disabled = sending;
    delAll.classList.toggle("armed", babyArmed("all"));
    delAll.textContent = babyArmed("all") ? `Tap again to delete them all from ${where}` : "Delete every baby monitor clip";
  }

  // ---------- a video played here: a take's (its ▶ in the takes list) or a Sentry alert's ----------
  // Its file comes a slice at a time, as a download does (whichever way this page reaches the
  // computer; over Bluetooth that's slow, and said), then plays over everything; ✕, Escape or
  // Back closes it. The last one played stays ready. One too big for a phone's memory isn't
  // played: its take can be downloaded instead.
  const VIDEO_FILE = /\.(mp4|webm)$/i;
  const MAX_PLAY = 600e6;
  // "<take>-video-wrist-left.mp4" (or its copy with the labels drawn in, "… (labels).mp4") -> "Left wrist"; Sentry's "<take>-video.mp4" -> "Video".
  function videoLabel(name) {
    const role = (/-video-([a-z0-9-]+)(?: \(\d+\))?(?: \(labels\))?(?: \(\d+\))?\.[a-z0-9]+$/i.exec(name) || [])[1];
    if (!role) return "Video";
    const known = ROLES.find(([id]) => id.replace(/_/g, "-") === role.toLowerCase());
    return known ? known[1] : role.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  }
  // "<take>-photo-north.jpg" -> "North"; Sentry's "<take>.jpg" -> "Photo".
  function photoLabel(name) {
    const role = (/-photo-([a-z0-9-]+)(?: \(\d+\))?\.jpg$/i.exec(name) || [])[1];
    if (!role) return "Photo";
    const known = ROLES.find(([id]) => id.replace(/_/g, "-") === role.toLowerCase());
    return known ? known[1] : role.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  }
  let player = null; // { stop } while it's open
  let played = null; // { name, url, blob }: the last video, ready to play again
  let photoUrl = null;
  let showing = null; // the file the player shows, to download or share: { name, blob }
  function showingFile(f) {
    showing = f;
    $("playerSave").hidden = !f;
    $("playerShare").hidden = !f || !canShare([f]);
    $("playerSave").disabled = $("playerShare").disabled = false;
  }
  function showPlayer(title) {
    const wasOpen = !!player;
    if (player) player.stop = true;
    const p = { stop: false };
    player = p;
    const v = $("playerVideo");
    v.pause();
    v.removeAttribute("src");
    v.load();
    v.hidden = true;
    $("playerPhoto").hidden = true;
    $("playerName").textContent = title;
    $("playerNote").textContent = "";
    showingFile(null);
    $("player").hidden = false;
    if (!wasOpen) {
      try {
        history.pushState({ player: true }, "");
      } catch {}
    }
    return p;
  }
  function closePlayer(fromHistory) {
    if (!player) return;
    player.stop = true;
    player = null;
    const v = $("playerVideo");
    v.pause();
    v.removeAttribute("src");
    v.load();
    $("player").hidden = true;
    $("playerPhoto").removeAttribute("src");
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = null;
    showingFile(null);
    if (!fromHistory && history.state && history.state.player) history.back();
  }
  // (Back closes it; a Back that lands on a player's place in the history, a late one, doesn't.)
  window.addEventListener("popstate", (e) => {
    if (!(e.state && e.state.player)) closePlayer(true);
  });
  $("playerClose").addEventListener("click", () => closePlayer(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePlayer(false);
  });
  $("playerVideo").addEventListener("error", () => {
    if (player && $("playerVideo").getAttribute("src")) $("playerNote").textContent = "This device can't play that video: download its take instead.";
  });

  // The takes listed here if one of them is the one wanted, else as the computer lists them now.
  async function takeList(wanted) {
    if (takes.some(wanted)) return takes;
    try {
      const r = await api("/api/takes");
      return r.status === 200 ? r.json().takes || [] : [];
    } catch {
      return [];
    }
  }
  // A take's file by its name. A clip whose labelled copy has just taken its place (electron/label-layers.js),
  // before its alert says so: that copy, as Home Assistant's links find it (electron/remote-record.js).
  const fileOf = async (name) => {
    const names = [name, name.replace(/\.mp4$/i, " (labels).mp4")];
    const files = (await takeList((t) => t.files.some((f) => names.includes(f.name)))).flatMap((t) => t.files);
    return files.find((f) => f.name === names[0]) || files.find((f) => f.name === names[1]);
  };
  // A take's file, a slice at a time -> a Blob (null if the player was closed meanwhile).
  async function fetchFile(p, name, size, type, progress) {
    const parts = [];
    let at = 0;
    while (at < size) {
      if (p.stop) return null;
      const r = await api(`/api/take?f=${encodeURIComponent(name)}&at=${at}`);
      if (r.status !== 200 || !r.bytes.length) throw new Error("it stopped coming");
      parts.push(r.bytes);
      at += r.bytes.length;
      if (progress) progress(at);
    }
    return new Blob(parts, { type });
  }
  async function playVideo(name, title, size, p = showPlayer(title)) {
    const v = $("playerVideo"), note = $("playerNote");
    const show = (url) => {
      $("playerPhoto").hidden = true;
      note.textContent = "";
      v.src = url;
      v.hidden = false;
      showingFile({ name, blob: played.blob });
      v.play().catch(() => {}); // (if it may not start by itself: its ▶)
    };
    if (played && played.name === name) return show(played.url);
    if (!size) {
      const f = await fileOf(name);
      if (f) ({ name, size } = f);
    }
    if (p.stop) return;
    if (!size) {
      note.textContent = `That video isn't on ${hostName()} any more.`;
      return;
    }
    if (size > MAX_PLAY) {
      note.textContent = `It's ${sizeText(size)}: too big to play here. Download its take instead.`;
      return;
    }
    const slow = bt ? " Over Bluetooth this is slow." : "";
    note.textContent = `Loading the video… ${sizeText(size)}${slow}`;
    try {
      // (a baby monitor's sound clip too: a WAV)
      const type = /\.webm$/i.test(name) ? "video/webm" : /\.wav$/i.test(name) ? "audio/wav" : "video/mp4";
      const blob = await fetchFile(p, name, size, type, (at) => {
        if (!p.stop) note.textContent = `Loading the video… ${Math.min(99, Math.round((at / size) * 100))}% of ${sizeText(size)}${slow}`;
      });
      if (!blob || p.stop) return;
      if (played) URL.revokeObjectURL(played.url);
      played = { name, url: URL.createObjectURL(blob), blob };
      show(played.url);
    } catch (err) {
      if (!p.stop) note.textContent = err.auth ? needsKey() : `The video didn't come: ${err.message || err}. Try again.`;
    }
  }
  async function showPhoto(p, name) {
    try {
      const f = await fileOf(name);
      const blob = f ? await fetchFile(p, name, f.size, "image/jpeg") : null;
      if (!blob || p.stop) return;
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = URL.createObjectURL(blob);
      $("playerPhoto").src = photoUrl;
      $("playerPhoto").hidden = !$("playerVideo").hidden;
      if ($("playerVideo").hidden) showingFile({ name, blob });
    } catch {
      // (the note says why there's no video)
    }
  }
  // A take's photo (its 📷 in the takes list), over everything as a video is.
  async function openPhoto(name, title) {
    const p = showPlayer(title);
    $("playerNote").textContent = "Loading the photo…";
    await showPhoto(p, name);
    if (!p.stop) $("playerNote").textContent = showing ? "" : `That photo isn't on ${hostName()} any more.`;
  }

  // ---------- a photo or video kept, or handed to another app ----------
  // Download: as takes are (in the Android app into Documents/Hand Tracker/Takes from <computer>;
  // in the Windows, Mac and Linux app into a folder picked for it), in a browser as the file
  // itself (not a .zip). Share: the phone's share menu (Save to Photos, a message…), in the phone
  // apps and in browsers that can hand files over.
  const shareApp = onPhoneApp ? native("Share") : null;
  const filesApp = onPhoneApp ? native("Filesystem") : null;
  function canShare(list) {
    if (desktopRig) return false;
    if (shareApp && filesApp) return true;
    try {
      return !!(navigator.canShare && navigator.canShare({ files: list.map((f) => new File([], f.name, { type: f.blob.type || "application/octet-stream" })) }));
    } catch {
      return false;
    }
  }
  const PIECE = 2 << 20; // (written a few MB at a time: the apps carry them as text)
  // -> where they went (for the note), or "" if no place was picked. zipAs: in a browser, as one
  // .zip of that name (several takes' files) instead of each file by itself.
  async function keepFiles(list, zipAs = "") {
    const saver = await takeSaver();
    if (!saver) return "";
    for (const f of list) {
      if (saver.zip && !zipAs) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(f.blob);
        a.download = f.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        continue;
      }
      const bytes = new Uint8Array(await f.blob.arrayBuffer());
      const out = saver.file(f.name);
      for (let at = 0; at < bytes.length; at += PIECE) await out.write(bytes.subarray(at, at + PIECE));
      await out.close();
    }
    if (!saver.zip) await saver.finish();
    else if (zipAs) {
      await saver.finish(zipAs);
      return saver.where;
    }
    return saver.zip ? "this device's downloads" : saver.where;
  }
  async function shareFiles(list) {
    if (shareApp && filesApp) {
      const uris = [];
      for (const f of list) {
        const path = `Shared/${f.name}`;
        const bytes = new Uint8Array(await f.blob.arrayBuffer());
        if (!bytes.length) continue;
        for (let at = 0; at < bytes.length; at += PIECE) {
          const data = toBase64(bytes.subarray(at, at + PIECE));
          if (!at) await filesApp.writeFile({ path, directory: "CACHE", data, recursive: true });
          else await filesApp.appendFile({ path, directory: "CACHE", data });
        }
        uris.push((await filesApp.getUri({ path, directory: "CACHE" })).uri);
      }
      if (uris.length) await shareApp.share({ files: uris });
      return;
    }
    await navigator.share({ files: list.map((f) => new File([f.blob], f.name, { type: f.blob.type || "application/octet-stream" })) });
  }
  // (A share closed without picking anything isn't a problem.)
  const cancelled = (err) => err && (err.name === "AbortError" || /cancel/i.test(String(err.message || err)));
  $("playerSave").addEventListener("click", async () => {
    const f = showing;
    if (!f) return;
    $("playerSave").disabled = true;
    try {
      const where = await keepFiles([f]);
      if (where && showing === f) $("playerNote").textContent = `Saved ${f.name} (${where}).`;
    } catch (err) {
      if (showing === f) $("playerNote").textContent = `It wasn't saved: ${err.message || err}`;
    }
    $("playerSave").disabled = false;
  });
  $("playerShare").addEventListener("click", async () => {
    const f = showing;
    if (!f) return;
    $("playerShare").disabled = true;
    try {
      await shareFiles([f]);
    } catch (err) {
      if (!cancelled(err) && showing === f) $("playerNote").textContent = `It couldn't be shared: ${err.message || err}`;
    }
    $("playerShare").disabled = false;
  });
  // A Sentry alert's photo or video (kind), from the computer, then kept or shared.
  const typeOf = (name) => (/\.jpg$/i.test(name) ? "image/jpeg" : /\.webm$/i.test(name) ? "video/webm" : "video/mp4");
  async function alertFiles(e, kind) {
    const list = [];
    for (const name of [e[kind]].filter(Boolean)) {
      const f = await fileOf(name);
      if (!f) continue;
      const blob = await fetchFile({ stop: false }, name, f.size, typeOf(name));
      if (blob) list.push({ name, blob });
    }
    return list;
  }
  let alertBusy = false;
  async function alertAct(id, kind, share) {
    const e = ((sentry && sentry.events) || []).find((x) => x.id === id);
    if (!e || alertBusy) return;
    alertBusy = true;
    const say = (text) => ($("sentryAlertsNote").textContent = text);
    say(`Getting its ${kind} from ${hostName()}…`);
    try {
      const list = await alertFiles(e, kind);
      if (!list.length) say(`Its ${kind} isn't on ${hostName()} any more.`);
      else if (share) {
        say("");
        await shareFiles(list);
      } else {
        const where = await keepFiles(list);
        say(where ? `Saved ${list.map((f) => f.name).join(" and ")} (${where}).` : "");
      }
    } catch (err) {
      say(cancelled(err) ? "" : `${share ? "It couldn't be shared" : "It wasn't saved"}: ${err.message || err}`);
    }
    alertBusy = false;
  }

  // A Sentry alert's video, from a notification: once it's saved (Sentry records while there's
  // movement, then saves it), with the alert's photo meanwhile; from its take's own files once
  // the computer no longer lists the alert among its latest.
  async function openAlert({ id, take }) {
    const p = showPlayer("Sentry");
    const note = $("playerNote");
    let photo = false;
    for (let tries = 0; !p.stop; tries++) {
      const sentry = (state && state.sentry) || {};
      const e = (sentry.events || []).find((x) => x.id === id);
      if (!e) break;
      const title = `Sentry: ${e.camera} · ${whenText(e.at)}`;
      $("playerName").textContent = title;
      if (e.video) return playVideo(e.video, title, 0, p);
      if (e.photo && !photo) {
        photo = true;
        showPhoto(p, e.photo);
      }
      const none = /no video/.test(e.problem || "") || sentry.video === false;
      if (none || tries >= 150) {
        note.textContent = none ? "No video was saved for this alert." : "No video came for this alert.";
        return;
      }
      note.textContent = "Sentry is still recording this. Its video plays here once it's saved.";
      await sleep(2000);
    }
    if (p.stop) return;
    const t = take ? (await takeList((x) => x.id === take)).find((x) => x.id === take) : null;
    if (p.stop) return;
    const video = t && t.files.find((f) => VIDEO_FILE.test(f.name));
    if (t) $("playerName").textContent = `Sentry: ${t.id}`;
    if (video) return playVideo(video.name, $("playerName").textContent, video.size, p);
    const still = t && t.files.find((f) => /\.jpg$/i.test(f.name));
    if (still) showPhoto(p, still.name);
    note.textContent = t ? "No video was saved for this alert." : `That alert isn't on ${hostName()} any more.`;
  }

  // ---------- the takes on the computer: download them, then delete them from it ----------
  // Hand Tracker lists the takes in its remote recording folder (Hand Tracker on a phone keeps
  // its own, so none are listed there). The ones ticked come to this device a slice at a time
  // (as the apps can carry them too), each file checked by its length and a CRC32: in a browser
  // as one .zip in its downloads; in the Android app into Documents/Hand Tracker/Takes from
  // <computer>; in the Windows, Mac and Linux app into a folder picked for them. Only then can they
  // be deleted from the computer (two taps), which first checks every file against the same
  // CRC32s: one that didn't arrive whole, or changed since, stays.
  let takes = [], takesHere = false, takesAsked = false, takesBusy = false, takesArmed = 0, lastTakeAt = null;
  let editing = null; // a take whose details are being changed here: { id, details, loading, saving, note }
  const picked = new Set();
  const got = new Map(); // take id -> [{ name, size, crc }]: on this device, whole
  const failed = new Map(); // take id -> why it didn't come
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  const crc32 = (bytes, crc = 0) => {
    let c = ~crc >>> 0;
    for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return ~c >>> 0;
  };
  const sizeText = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`);
  const whenText = (ms) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const hostName = () => (state && state.host) || "the computer";
  const localStamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}-${String(d.getMinutes()).padStart(2, "0")}`;
  const concat = (parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  const toBase64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const takesNote = (text, err = false) => {
    $("takesNote").textContent = text || "";
    $("takesNote").className = err ? "err" : "";
  };

  // A .zip of files as they are (no compression: motion files are a small part of a phone's room).
  function zip(entries) {
    const enc = new TextEncoder(), parts = [], central = [];
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let offset = 0;
    for (const e of entries) {
      const name = enc.encode(e.name), crc = crc32(e.data);
      const head = (size, sig) => {
        const v = new DataView(new ArrayBuffer(size));
        v.setUint32(0, sig, true);
        return v;
      };
      const local = head(30, 0x04034b50);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // names in UTF-8
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, e.data.length, true);
      local.setUint32(22, e.data.length, true);
      local.setUint16(26, name.length, true);
      parts.push(new Uint8Array(local.buffer), name, e.data);
      const c = head(46, 0x02014b50);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(8, 0x0800, true);
      c.setUint16(12, time, true);
      c.setUint16(14, date, true);
      c.setUint32(16, crc, true);
      c.setUint32(20, e.data.length, true);
      c.setUint32(24, e.data.length, true);
      c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + e.data.length;
    }
    const size = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
  }

  // Where the downloaded files go: { where, file(name) -> { write(bytes), close() }, finish() }
  // (null if no folder was picked).
  async function takeSaver() {
    const host = hostName().replace(/[^\w.-]+/g, "_").slice(0, 60) || "computer";
    const files = nativeRemote ? (typeof cap.registerPlugin === "function" ? cap.registerPlugin("Filesystem") : cap.Plugins && cap.Plugins.Filesystem) : null;
    if (files) {
      const folder = `Hand Tracker/Takes from ${host}`;
      return {
        where: `Documents/${folder}`,
        file(name) {
          const at = `${folder}/${name}`;
          let first = true;
          return {
            async write(bytes) {
              if (first) await files.writeFile({ path: at, directory: "DOCUMENTS", data: toBase64(bytes), recursive: true });
              else await files.appendFile({ path: at, directory: "DOCUMENTS", data: toBase64(bytes) });
              first = false;
            },
            async close() {
              if (first) await files.writeFile({ path: at, directory: "DOCUMENTS", data: "", recursive: true });
            },
          };
        },
        async finish() {},
      };
    }
    if (desktopRig && desk.chooseFolder && desk.saveFilesTo) {
      const pick = await desk.chooseFolder(`Choose a folder for the takes from ${hostName()}`);
      if (!pick || pick.canceled) return null;
      const saver = {
        where: "",
        file(name) {
          const parts = [];
          return {
            async write(bytes) {
              parts.push(bytes);
            },
            async close() {
              const ext = name.replace(/^.*\./, "").toLowerCase();
              const r = await desk.saveFilesTo(pick.token, { baseName: name.slice(0, -(ext.length + 1)), files: [{ format: ext, suffix: "", ext, data: concat(parts) }] });
              const res = (r.results || [])[0];
              if (!res || !res.ok) throw new Error((res && res.error) || "it wasn't saved");
              saver.where = r.dir;
            },
          };
        },
        async finish() {},
      };
      return saver;
    }
    const entries = [];
    const saver = {
      zip: true,
      where: "",
      file(name) {
        const parts = [];
        return {
          async write(bytes) {
            parts.push(bytes);
          },
          async close() {
            entries.push({ name, data: concat(parts) });
          },
        };
      },
      async finish(label) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(zip(entries));
        a.download = label;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        saver.where = `${label}, in this device's downloads`;
      },
    };
    return saver;
  }

  async function loadTakes() {
    try {
      const r = await api("/api/takes");
      takesHere = r.status === 200;
      if (takesHere) {
        const list = r.json();
        takes = list.takes || [];
        const ids = new Set(takes.map((t) => t.id));
        for (const id of [...picked]) if (!ids.has(id)) picked.delete(id);
        for (const id of [...got.keys()]) if (!ids.has(id)) got.delete(id);
        if (editing && !ids.has(editing.id)) editing = null;
        if (list.more) takesNote(`The newest ${takes.length} are listed (${list.more} older not).`);
      }
    } catch {
      // the status line says when the computer can't be reached
    }
    renderTakes();
  }

  function renderTakes() {
    $("takesPanel").hidden = !takesHere;
    if (!takesHere) return;
    const host = hostName();
    $("takesTitle").textContent = `Takes on ${host}`;
    $("takeRows").innerHTML = takes.length
      ? takes.map((t) => {
        const kinds = [...new Set(t.files.map((f) => f.name.replace(/^.*\./, "").toUpperCase()))].join(", ");
        const status = got.has(t.id) ? ' · <span class="ok">✓ on this device</span>' : failed.has(t.id) ? ` · <span class="err">${esc(failed.get(t.id))}</span>` : "";
        // Each of its videos, to play here.
        const videos = t.files.filter((f) => VIDEO_FILE.test(f.name));
        const plays = videos.map((f) => `<button type="button" class="small" data-play="${esc(f.name)}"${takesBusy ? " disabled" : ""}>▶ ${esc(videoLabel(f.name))}</button>`).join("") +
          t.files.filter((f) => /\.jpg$/i.test(f.name)).map((f) => `<button type="button" class="small" data-photo="${esc(f.name)}"${takesBusy ? " disabled" : ""}>📷 ${esc(photoLabel(f.name))}</button>`).join("");
        const edit = `<button type="button" class="small" data-edit="${esc(t.id)}"${takesBusy || editing ? " disabled" : ""}>Edit details</button>`;
        // Its photos, or its videos, by themselves: downloaded or shared.
        const kindsOf = KINDS.filter((k) => kindFiles([t], k).length).flatMap((k) => [
          `<button type="button" class="small" data-tkeep="${esc(t.id)}" data-kind="${k}"${takesBusy ? " disabled" : ""}>Download ${kindFiles([t], k).length === 1 ? k : `${k}s`}</button>`,
          canShare(kindFiles([t], k).map((x) => ({ name: x.name, blob: new Blob([], { type: typeOf(x.name) }) }))) ? `<button type="button" class="small" data-tgive="${esc(t.id)}" data-kind="${k}"${takesBusy ? " disabled" : ""}>Share ${kindFiles([t], k).length === 1 ? k : `${k}s`}</button>` : "",
        ]).join("");
        return `<div class="takerow"><label><input type="checkbox" data-id="${esc(t.id)}"${picked.has(t.id) ? " checked" : ""}${takesBusy ? " disabled" : ""} /> <span>${esc(t.id)}</span></label>` +
          `<div class="meta">${esc(whenText(t.at))} · ${esc(sizeText(t.size))} · ${esc(kinds)}${status}</div><div class="plays">${plays}${edit}${kindsOf}</div>` +
          (editing && editing.id === t.id ? editorHtml() : "") + "</div>";
      }).join("")
      : '<div class="muted">None yet: each take is saved here when recording stops.</div>';
    const all = $("takesAll");
    all.checked = !!takes.length && takes.every((t) => picked.has(t.id));
    all.indeterminate = !all.checked && takes.some((t) => picked.has(t.id));
    all.disabled = takesBusy || !takes.length;
    const n = takes.filter((t) => picked.has(t.id)).length;
    const ready = takes.filter((t) => picked.has(t.id) && got.has(t.id)).length;
    $("takesGet").disabled = takesBusy || !n;
    $("takesGet").textContent = n ? `Download ${n} take${n === 1 ? "" : "s"}` : "Download";
    // The ticked takes' photos, or their videos, by themselves.
    const ticked = takes.filter((t) => picked.has(t.id));
    let anyKind = false;
    for (const k of KINDS) {
      const list = kindFiles(ticked, k), K = k === "photo" ? "Photos" : "Videos";
      anyKind = anyKind || !!list.length;
      $(`takesGet${K}`).hidden = !list.length;
      $(`takesShare${K}`).hidden = !list.length || !canShare(list.map((x) => ({ name: x.name, blob: new Blob([], { type: typeOf(x.name) }) })));
      $(`takesGet${K}`).disabled = $(`takesShare${K}`).disabled = takesBusy;
      $(`takesGet${K}`).textContent = `Download ${list.length} ${k}${list.length === 1 ? "" : "s"}`;
      $(`takesShare${K}`).textContent = `Share ${list.length} ${k}${list.length === 1 ? "" : "s"}`;
    }
    $("takesKinds").hidden = !anyKind;
    $("takesRefresh").disabled = takesBusy;
    const del = $("takesDel");
    del.hidden = !ready;
    del.disabled = takesBusy;
    const armed = Date.now() - takesArmed < 4000;
    del.textContent = `${armed ? "Tap again to delete" : "Delete"} ${ready} from ${host}`;
  }

  // A take's photos (.jpg) or its videos (.mp4, .webm): just those of its files.
  const KINDS = ["photo", "video"];
  const kindFiles = (list, kind) => list.flatMap((t) => t.files.filter((x) => (kind === "photo" ? /\.jpg$/i : VIDEO_FILE).test(x.name)));
  // Some takes' photos or videos: each from the computer (a slice at a time, its length checked),
  // then kept on this device (several takes' in a browser as one .zip) or shared.
  async function takeKind(list, kind, share) {
    const files = kindFiles(list, kind);
    if (!files.length || takesBusy) return;
    takesBusy = true;
    renderTakes();
    const total = files.reduce((n, x) => n + x.size, 0) || 1;
    let done = 0;
    try {
      const came = [];
      for (const x of files) {
        const blob = await fetchFile({ stop: false }, x.name, x.size, typeOf(x.name), (at) => takesNote(`Getting the ${kind}s… ${Math.min(99, Math.round(((done + at) / total) * 100))}%`));
        if (!blob || blob.size !== x.size) throw new Error(`${x.name} came the wrong size`);
        done += x.size;
        came.push({ name: x.name, blob });
      }
      if (share) {
        takesNote("");
        await shareFiles(came);
      } else {
        const zipAs = list.length > 1 ? `${hostName().replace(/[^\w.-]+/g, "_")} ${kind}s ${localStamp()}.zip` : "";
        const where = await keepFiles(came, zipAs);
        takesNote(where ? `${came.length} ${kind}${came.length === 1 ? "" : "s"} on this device (${where}).` : "");
      }
    } catch (err) {
      takesNote(cancelled(err) ? "" : `The ${kind}s ${share ? "couldn't be shared" : "didn't come"}: ${err.message || err}`, !cancelled(err));
    }
    takesBusy = false;
    renderTakes();
  }
  for (const k of KINDS) {
    const K = k === "photo" ? "Photos" : "Videos";
    $(`takesGet${K}`).addEventListener("click", () => takeKind(takes.filter((t) => picked.has(t.id)), k, false));
    $(`takesShare${K}`).addEventListener("click", () => takeKind(takes.filter((t) => picked.has(t.id)), k, true));
  }

  $("takeRows").addEventListener("change", (e) => {
    const id = e.target.dataset && e.target.dataset.id;
    if (!id) return;
    if (e.target.checked) picked.add(id);
    else picked.delete(id);
    takesArmed = 0;
    renderTakes();
  });
  // A take's details changed after recording, here: its details as saved (the computer reads them
  // from its files) in boxes under it; Save changes them in its files and renames them to match.
  function editorHtml() {
    const e = editing;
    if (e.loading) return '<div class="takeedit"><div class="enote">Reading its details…</div></div>';
    const field = (k) => `<label>${LABELS[k]} <input type="text" maxlength="200" autocomplete="off" data-ek="${k}" value="${esc(e.details[k] || "")}"${e.saving ? " disabled" : ""} /></label>`;
    return `<div class="takeedit">${FIELDS.map(field).join("")}<div class="erow"><button type="button" data-esave${e.saving ? " disabled" : ""}>${e.saving ? "Saving…" : "Save"}</button>` +
      `<button type="button" class="small" data-ecancel${e.saving ? " disabled" : ""}>Cancel</button></div>` +
      `<div class="enote">${esc(e.note || "Its files are renamed to match, and keep these inside them.")}</div></div>`;
  }
  async function startEdit(id) {
    editing = { id, details: {}, loading: true };
    renderTakes();
    try {
      const r = await post({ action: "takeDetails", take: { id } });
      if (!editing || editing.id !== id) return;
      if (r && r.ok) editing = { id, details: { ...r.details }, loading: false };
      else {
        editing = null;
        takesNote((r && (r.message || r.error)) || "Its details couldn't be read.", true);
      }
    } catch {
      editing = null;
      takesNote("Can't reach Hand Tracker.", true);
    }
    renderTakes();
    const first = $("takeRows").querySelector("input[data-ek]");
    if (first) first.focus();
  }
  async function saveEdit() {
    const e = editing;
    if (!e || e.loading || e.saving) return;
    e.saving = true;
    renderTakes();
    try {
      const r = await post({ action: "editTake", take: { id: e.id, details: e.details } });
      if (r && r.ok) {
        const here = got.has(e.id);
        editing = null;
        picked.delete(e.id);
        got.delete(e.id);
        failed.delete(e.id);
        takesNote(`${r.message}${here ? " The copy on this device keeps its old name." : ""}`);
        return loadTakes();
      }
      e.note = (r && (r.message || r.error)) || "Not changed.";
    } catch {
      e.note = "Can't reach Hand Tracker.";
    }
    e.saving = false;
    renderTakes();
  }
  $("takeRows").addEventListener("input", (e) => {
    const k = e.target.dataset && e.target.dataset.ek;
    if (k && editing && editing.details) editing.details[k] = e.target.value;
  });
  $("takeRows").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !(e.target.dataset && e.target.dataset.ek)) return;
    e.preventDefault();
    const boxes = [...$("takeRows").querySelectorAll("input[data-ek]")];
    const next = boxes[boxes.indexOf(e.target) + 1];
    if (next) next.focus();
    else saveEdit();
  });
  $("takeRows").addEventListener("click", (e) => {
    const tapped = e.target.closest && e.target.closest("button");
    if (tapped && !tapped.disabled && tapped.dataset.edit) return startEdit(tapped.dataset.edit);
    if (tapped && !tapped.disabled && tapped.hasAttribute("data-esave")) return saveEdit();
    if (tapped && !tapped.disabled && tapped.hasAttribute("data-ecancel")) {
      editing = null;
      return renderTakes();
    }
    const kb = e.target.closest && e.target.closest("button[data-tkeep], button[data-tgive]");
    if (kb && !kb.disabled) {
      const t = takes.find((x) => x.id === (kb.dataset.tkeep || kb.dataset.tgive));
      return t && takeKind([t], kb.dataset.kind, !!kb.dataset.tgive);
    }
    const shot = e.target.closest && e.target.closest("button[data-photo]");
    if (shot && !shot.disabled) {
      const t = takes.find((x) => x.files.some((f) => f.name === shot.dataset.photo));
      return openPhoto(shot.dataset.photo, `${t ? t.id : ""} · ${photoLabel(shot.dataset.photo)}`);
    }
    const b = e.target.closest && e.target.closest("button[data-play]");
    if (!b || b.disabled) return;
    const t = takes.find((x) => x.files.some((f) => f.name === b.dataset.play));
    const f = t && t.files.find((x) => x.name === b.dataset.play);
    if (f) playVideo(f.name, `${t.id} · ${videoLabel(f.name)}`, f.size);
  });
  $("takesAll").addEventListener("change", (e) => {
    for (const t of takes) {
      if (e.target.checked) picked.add(t.id);
      else picked.delete(t.id);
    }
    takesArmed = 0;
    renderTakes();
  });
  $("takesRefresh").addEventListener("click", () => {
    takesNote("");
    loadTakes();
  });

  $("takesGet").addEventListener("click", async () => {
    const chosen = takes.filter((t) => picked.has(t.id));
    if (!chosen.length || takesBusy) return;
    takesBusy = true;
    takesArmed = 0;
    renderTakes();
    let saver = null;
    try {
      saver = await takeSaver();
    } catch (err) {
      takesNote(`Couldn't save here: ${err.message || err}`, true);
    }
    if (!saver) {
      takesBusy = false;
      return renderTakes();
    }
    const total = chosen.reduce((n, t) => n + t.size, 0) || 1;
    let done = 0;
    const came = [];
    for (const t of chosen) {
      failed.delete(t.id);
      const files = [];
      try {
        for (const f of t.files) {
          const out = saver.file(f.name);
          let at = 0, crc = 0;
          while (at < f.size) {
            const r = await api(`/api/take?f=${encodeURIComponent(f.name)}&at=${at}`);
            if (r.status !== 200 || !r.bytes.length) throw new Error(`${f.name} stopped coming`);
            crc = crc32(r.bytes, crc);
            await out.write(r.bytes);
            at += r.bytes.length;
            done += r.bytes.length;
            takesNote(`Downloading… ${Math.min(99, Math.round((done / total) * 100))}%`);
          }
          if (at !== f.size) throw new Error(`${f.name} came the wrong size`);
          await out.close();
          files.push({ name: f.name, size: at, crc });
        }
        came.push({ id: t.id, files });
        if (!saver.zip) got.set(t.id, files);
      } catch (err) {
        failed.set(t.id, `didn't come: ${err.message || err}`);
      }
      renderTakes();
    }
    if (saver.zip && came.length) {
      try {
        await saver.finish(came.length === 1 ? `${came[0].id}.zip` : `${hostName().replace(/[^\w.-]+/g, "_")} takes ${localStamp()}.zip`);
        for (const c of came) got.set(c.id, c.files);
      } catch (err) {
        for (const c of came) failed.set(c.id, `didn't save: ${err.message || err}`);
      }
    }
    takesBusy = false;
    const lost = chosen.length - came.length;
    if (came.length) takesNote(`${came.length} take${came.length === 1 ? "" : "s"} on this device${saver.where ? ` (${saver.where})` : ""}${lost ? `; ${lost} didn't come` : ""}. They can now be deleted from ${hostName()}.`, !!lost);
    else takesNote("Nothing came: try again.", true);
    renderTakes();
  });

  $("takesDel").addEventListener("click", async () => {
    const ready = takes.filter((t) => picked.has(t.id) && got.has(t.id));
    if (!ready.length || takesBusy) return;
    if (Date.now() - takesArmed > 4000) {
      takesArmed = Date.now();
      renderTakes();
      setTimeout(renderTakes, 4100);
      return;
    }
    takesArmed = 0;
    takesBusy = true;
    renderTakes();
    let deleted = 0;
    const refused = [];
    try {
      for (let i = 0; i < ready.length; i += 5) {
        const batch = ready.slice(i, i + 5);
        const res = await post({ action: "deleteTakes", takes: batch.map((t) => ({ id: t.id, files: got.get(t.id) })) });
        for (const id of res.deleted || []) {
          got.delete(id);
          picked.delete(id);
          deleted++;
        }
        for (const r of res.refused || []) {
          failed.set(r.id, r.why);
          refused.push(r.why);
        }
        if (res.error) refused.push(res.error);
      }
    } catch (err) {
      refused.push(err.message || String(err));
    }
    takesBusy = false;
    takesNote(`Deleted ${deleted} from ${hostName()}${refused.length ? `; ${refused.length} not: ${refused[0]}` : "."}`, !!refused.length);
    await loadTakes();
  });

  // ---------- the device settings page ----------
  // Its takes, video, pictures on its screen and Wi-Fi, and restarting it (or its cameras): a page
  // of its own (#settings), from the link under Sentry; back to the cameras at its top (or the
  // phone's Back). The cameras' pictures pause meanwhile.
  let settingsOpen = false;
  function showSettingsPage(open) {
    settingsOpen = open;
    $("mainPage").hidden = open;
    $("settingsPage").hidden = !open;
    window.scrollTo(0, 0);
    if (open) {
      if (!$("takesPanel").hidden) loadTakes();
      if (!$("wifiPanel").hidden) loadSaved();
    }
    loadGraphs();
  }

  // ---------- How busy: CPU, GPU, memory and space over 1 h, 24 h or 7 days ----------
  // (the computer's room-history.js: [t, cpu, appCpu, gpu, appGpu, mem, appMem, disk, net] a minute,
  // averaged for the longer spans; net: { adapter: [down, up] } bytes a second, 2026-11-16: a graph
  // for each adapter, received and sent). A computer from before has none: the section stays hidden.
  // Read again every minute while the page is open.
  let graphSpan = "1h", graphTimer = null;
  const field = (f) => (p) => p[f];
  const GRAPHS = [
    { name: "CPU", all: field(1), app: field(2) },
    { name: "GPU", all: field(3), app: field(4) },
    { name: "Memory", all: field(5), app: field(6) },
    { name: "Space used", all: field(7), app: null },
  ];
  const NET = 8, NET_HIGH = 5e6; // (the computer's notification level: 5 MB/s, remote-record-ui.js)
  // Bytes a second as people read them: "350 KB/s", "1.2 MB/s".
  const rateText = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(b >= 1e7 ? 0 : 1)} MB/s` : `${Math.round(b / 1e3)} KB/s`);
  // A network adapter's graph: received (all's line) and sent (app's), scaled to the most in view.
  const netGraph = (name) => {
    const way = (i) => (p) => (p[NET] && p[NET][name] ? p[NET][name][i] : null);
    return { name: `Network: ${name}`, all: way(0), app: way(1), net: true };
  };
  function graphSvg(points, g, from, to) {
    const W = 300, H = 84, top = 12, bottom = 70;
    // (a percentage's out of 100; the network's out of a round number over its most: 100 KB/s at the least)
    let max = 100;
    if (g.net) {
      const most = Math.max(1e5, ...points.map((p) => Math.max(g.all(p) || 0, g.app(p) || 0)));
      const step = 10 ** Math.floor(Math.log10(most));
      max = [1, 2, 5, 10].map((m) => m * step).find((m) => m >= most);
    }
    const x = (t) => ((t - from) / (to - from)) * W;
    const y = (v) => bottom - (Math.min(v, max) / max) * (bottom - top);
    // A line with a gap wherever a reading is missing (or two readings are far apart).
    const line = (get, gapMs) => {
      let d = "", last = null;
      for (const p of points) {
        const v = get(p);
        if (v === null || v === undefined) { last = null; continue; }
        d += `${last === null || p[0] - last > gapMs ? "M" : "L"}${x(p[0]).toFixed(1)},${y(v).toFixed(1)}`;
        last = p[0];
      }
      return d;
    };
    const gap = Math.max(3 * 60000, ((to - from) / 360) * 3);
    const label = (v) => (g.net ? (v ? rateText(v) : "0") : `${v}%`);
    const grid = [0, max / 2, max].map((v) => `<line class="grid" x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${W - 2}" y="${y(v) - 2}" text-anchor="end">${label(v)}</text>`).join("");
    const app = g.app ? `<path class="app" d="${line(g.app, gap)}"/>` : "";
    const ago = { "1h": "1 h ago", "24h": "24 h ago", "7d": "7 days ago" }[graphSpan];
    const when = `<text class="axis" x="0" y="${H - 2}">${ago}</text><text class="axis" x="${W - 2}" y="${H - 2}" text-anchor="end">now</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(g.name)} over time">${grid}<path class="all" d="${line(g.all, gap)}"/>${app}${when}</svg>`;
  }
  // The 1 h graph is read every second (only what's new: after the last reading the page has), the
  // others every minute (their points are minutes); not while the page is in the background.
  let graphHave = { span: "", points: [], every: 60 };
  async function loadGraphs() {
    clearTimeout(graphTimer);
    if (!settingsOpen) return;
    const span = graphSpan, fast = span === "1h";
    const kept = graphHave.span === span && fast ? graphHave.points : [];
    const after = kept.length ? kept[kept.length - 1][0] : 0;
    let h = null;
    if (!away()) {
      try {
        // (each written out whole: check-android.js checks every request the page makes is one the apps allow)
        const asked = { "1h": "/api/history?span=1h", "24h": "/api/history?span=24h", "7d": "/api/history?span=7d" }[span];
        const r = await api(asked + (after ? "&after=" + after : ""));
        h = r.status === 200 ? await r.json() : null;
      } catch {
        h = null;
      }
    }
    graphTimer = setTimeout(loadGraphs, fast ? 1000 : 60000);
    if (away() || span !== graphSpan) return;
    if (!h || !Array.isArray(h.points)) {
      if (!kept.length) {
        // (the notification switches in it still shown, where the computer has them)
        $("graphsPanel").hidden = $("alertsBox").hidden;
        $("graphs").innerHTML = "";
        $("graphsNote").textContent = $("alertsBox").hidden ? "" : "Its graphs can't be read from here.";
      }
      return;
    }
    $("graphsPanel").hidden = false;
    const to = Date.now(), from = to - { "1h": 3600e3, "24h": 86400e3, "7d": 7 * 86400e3 }[span];
    const pts = [...kept, ...h.points].filter((p) => p[0] >= from);
    graphHave = { span, points: pts, every: h.every };
    const has = (v) => v !== null && v !== undefined;
    const lastOf = (get) => { for (let i = pts.length - 1; i >= 0; i--) if (has(get(pts[i]))) return get(pts[i]); return null; };
    // (each network adapter seen in the span, by name)
    const adapters = [...new Set(pts.flatMap((p) => (p[NET] && typeof p[NET] === "object" ? Object.keys(p[NET]) : [])))].sort();
    const shown = [...GRAPHS, ...adapters.map(netGraph)].filter((g) => pts.some((p) => has(g.all(p)) || (g.app && has(g.app(p)))));
    // In red once all of it has stayed over 90% for a minute (the last minute's seconds, or the last minute's
    // average); a network adapter's once its received or sent has stayed over 5 MB/s.
    const high = (g) => {
      const recent = fast ? pts.filter((p) => p[0] >= to - 60000) : pts.slice(-1);
      const over = g.net ? (p) => Math.max(g.all(p) || 0, g.app(p) || 0) > NET_HIGH : (p) => has(g.all(p)) && g.all(p) > 90;
      return recent.length > 0 && (!fast || recent[0][0] <= to - 55000) && recent.every(over);
    };
    $("graphs").innerHTML = shown.map((g) => {
      const all = lastOf(g.all), app = g.app ? lastOf(g.app) : null;
      const now = g.net
        ? [all !== null ? `↓${rateText(all)}` : "", app !== null ? `↑${rateText(app)}` : ""].filter(Boolean).join(" ")
        : [all !== null ? `${all}%` : "", app !== null ? `app ${app}%` : ""].filter(Boolean).join(" · ");
      const key = g.net ? '<div class="legend"><span><i class="sw all"></i>Received ↓</span><span><i class="sw app"></i>Sent ↑</span></div>' : "";
      return `<div class="graph"><div class="gh"><b>${esc(g.name)}</b><span${high(g) ? ' class="err"' : ""}>${esc(now)}</span></div>${graphSvg(pts, g, from, to)}${key}</div>`;
    }).join("");
    $("graphsNote").textContent = !pts.length
      ? "No readings yet: it takes one a second while the app is open."
      : fast
        ? "One reading a second. Gaps: the app was closed."
        : `Each minute's average${h.every > 60 ? `, averaged over ${h.every >= 3600 ? Math.round(h.every / 3600) + " h" : Math.round(h.every / 60) + " min"}` : ""}. Gaps: the app was closed.`;
  }
  $("graphsPanel").querySelectorAll("[data-span]").forEach((b) =>
    b.addEventListener("click", () => {
      graphSpan = b.dataset.span;
      $("graphsPanel").querySelectorAll("[data-span]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
      loadGraphs();
    }),
  );
  $("settingsOpen").addEventListener("click", () => {
    history.pushState({ settings: true }, "", "#settings");
    showSettingsPage(true);
  });
  $("settingsBack").addEventListener("click", () => {
    if (history.state && history.state.settings) history.back();
    else {
      history.replaceState(null, "", location.pathname + location.search);
      showSettingsPage(false);
    }
  });
  window.addEventListener("popstate", () => showSettingsPage(inCluster || location.hash === "#settings"));
  // In Cluster's card: the device settings page alone, from the start (no cameras' page to go back to), the frame as
  // tall as the page.
  if (inCluster) {
    $("settingsBack").parentElement.hidden = true;
    showSettingsPage(true);
    const frame = window.frameElement;
    if (frame && typeof ResizeObserver === "function") {
      const fit = () => {
        frame.style.height = `${Math.ceil(document.body.getBoundingClientRect().height)}px`;
      };
      new ResizeObserver(fit).observe(document.body);
      fit();
    }
  }

  // A button for something hard to undo asks once more: it says what, and a second tap within
  // 4 seconds does it.
  function tapAgain(btn, question, act) {
    if (btn.dataset.armed) {
      clearTimeout(Number(btn.dataset.armed));
      delete btn.dataset.armed;
      btn.textContent = btn.dataset.label;
      return act();
    }
    btn.dataset.label = btn.textContent;
    btn.textContent = question;
    btn.dataset.armed = String(setTimeout(() => {
      delete btn.dataset.armed;
      btn.textContent = btn.dataset.label;
    }, 4000));
  }

  // Restarting it, or its cameras (their USB off and on): what it can do, from its state.
  function renderRestart(s) {
    const sys = s.system || null;
    $("restartPanel").hidden = !sys || (!sys.reboot && !sys.cameraReset && !sys.restartApp);
    if ($("restartPanel").hidden) return;
    $("resetCamsRow").hidden = !sys.cameraReset;
    $("rebootRow").hidden = !sys.reboot && !sys.powerOff;
    $("restartAppRow").hidden = !sys.restartApp; // (a computer whose app says it can)
    $("rebootBtn").hidden = !sys.reboot;
    $("powerOffBtn").hidden = !sys.powerOff;
    const host = hostName();
    if (!$("rebootBtn").dataset.armed) $("rebootBtn").textContent = `Restart ${host}`;
    if (!$("powerOffBtn").dataset.armed) $("powerOffBtn").textContent = `Turn off ${host}`;
    $("resetCamsBtn").disabled = !!s.recording || !!s.pending;
    $("rebootBtn").disabled = $("powerOffBtn").disabled = !!s.recording;
    const notes = [];
    if (sys.cameraReset === "soft") notes.push("Restart cameras only resets them on the USB for now; a camera that's stopped answering needs its power off and on: run sudo bash restart-setup.sh on it once (pi/restart-setup.sh).");
    if (sys.cameraReset === "power") notes.push("On a Raspberry Pi 5 all its own USB ports go off and on together (a keyboard or hub on them too).");
    if (sys.reboot === "setup" || sys.powerOff === "setup") notes.push("To restart it or turn it off from here, run sudo bash restart-setup.sh on it (pi/restart-setup.sh).");
    if (sys.powerOff) notes.push("Turned off, it stays off until its power is turned on again (a Raspberry Pi 5: its power button, or unplug it and plug it back in): this page can't turn it on.");
    if (s.recording) notes.push("Stop recording first.");
    $("restartNote").textContent = notes.join(" ");
  }
  $("resetCamsBtn").addEventListener("click", (e) => tapAgain(e.currentTarget, "The cameras stop: tap again", () => command("resetCameras")));
  $("restartAppBtn").addEventListener("click", (e) => tapAgain(e.currentTarget, state && state.recording ? "Save the take and restart the app? Tap again" : "Restart the app? Tap again", () => command("restartApp")));
  $("rebootBtn").addEventListener("click", (e) => tapAgain(e.currentTarget, `Restart ${hostName()}? Tap again`, () => command("reboot")));
  $("powerOffBtn").addEventListener("click", (e) => tapAgain(e.currentTarget, `Turn off ${hostName()}? Tap again`, () => command("powerOff")));

  // ---------- the computer's Wi-Fi (from its own hotspot, or over Tailscale) ----------
  // Hand Tracker lists the networks around it; one tapped asks for its password (a saved one
  // doesn't need it), and the computer joins it. Its hotspot goes off while it's on a network,
  // so a phone on the hotspot then reaches it on that network (or over Tailscale).
  let networks = [], wifiOpen = false, lastWifiAt = null, wifiNow = "";
  // What Join, Save and Forget did: said in the Wi-Fi panel itself too (and shown), as the page's
  // message is at its top, out of sight from here.
  let wifiMsgTimer = null;
  function wifiSay(text, err = false) {
    say(text, err);
    clearTimeout(wifiMsgTimer);
    const el = $("wifiMsg");
    el.textContent = text || "";
    el.className = err ? "err" : "";
    if (text && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
    if (text && !err) wifiMsgTimer = setTimeout(() => (el.textContent = ""), 15000);
  }
  async function loadWifi() {
    $("wifiNote").textContent = "Looking for networks…";
    try {
      const r = await api("/api/wifi");
      const w = r.json();
      if (r.status !== 200) throw new Error(w.error || "The networks couldn't be listed.");
      networks = w.networks || [];
      wifiNow = w.current ? `On ${w.current.ssid} (signal ${w.current.signal}%).` : "Not on a Wi-Fi network.";
      $("wifiList").innerHTML = networks.length
        ? networks.map((n, i) => `<div class="net" data-i="${i}"><button type="button" class="pick" data-i="${i}"><b>${esc(n.ssid)}</b><span>${n.signal}%${n.secure ? " · locked" : ""}${n.saved ? " · saved" : ""}</span></button></div>`).join("")
        : '<div class="muted">No networks found.</div>';
      $("wifiNote").textContent = "";
      if (state) render();
    } catch (err) {
      $("wifiNote").textContent = err.auth ? needsKey() : (err && err.message) || unreachable();
    }
  }
  $("wifiBtn").addEventListener("click", () => {
    wifiOpen = !wifiOpen;
    $("wifiList").hidden = !wifiOpen;
    $("wifiBtn").textContent = wifiOpen ? "Close" : "Change";
    if (wifiOpen) loadWifi();
    else $("wifiNote").textContent = "";
  });
  $("wifiList").addEventListener("click", (e) => {
    const pickBtn = e.target.closest("button.pick");
    if (pickBtn) {
      const n = networks[Number(pickBtn.dataset.i)];
      if (!n) return;
      $("wifiList").querySelectorAll(".join").forEach((f) => f.remove());
      const row = pickBtn.parentElement;
      const form = document.createElement("form");
      form.className = "join";
      const ask = n.secure && !n.saved;
      form.innerHTML = (n.secure ? `<input type="password" autocomplete="off" aria-label="Password for ${esc(n.ssid)}" placeholder="${ask ? "Its password" : "Its password (blank: the saved one)"}" />` : "") +
        '<button type="submit">Join</button><button type="button" class="quiet">Cancel</button>';
      row.appendChild(form);
      const pw = form.querySelector("input");
      if (pw) pw.focus();
      form.querySelector(".quiet").addEventListener("click", () => form.remove());
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const password = pw ? pw.value : "";
        if (ask && password.length < 8) return wifiSay("A Wi-Fi password is at least 8 characters.", true);
        form.querySelector("button[type=submit]").disabled = true;
        try {
          const res = await post({ action: "wifi", wifi: { ssid: n.ssid, password } });
          wifiSay(res.message || res.error || "", res.ok === false || !!res.error);
          if (res.ok) {
            wifiOpen = false;
            $("wifiList").hidden = true;
            $("wifiBtn").textContent = "Change";
          }
        } catch (err) {
          wifiSay(err.auth ? needsKey() : unreachable(), true);
        } finally {
          if (pw) pw.value = "";
          form.remove();
        }
      });
    }
  });
  // The networks it has saved (it joins one by itself when it's in range): listed, forgotten, a
  // new one saved (not joined now).
  let savedNets = [];
  async function loadSaved() {
    try {
      const r = await api("/api/wifi");
      const w = r.json();
      if (r.status !== 200) throw new Error(w.error || "");
      savedNets = w.saved || [];
      $("wifiSaved").innerHTML = savedNets.length
        ? savedNets.map((n, i) => `<div class="row"><span class="grow">${esc(n)}</span><button type="button" class="small" data-forget="${i}">Forget</button></div>`).join("")
        : '<div class="muted">None yet.</div>';
    } catch (err) {
      $("wifiSaved").innerHTML = `<div class="muted">${esc(err.auth ? needsKey() : err.message || unreachable())}</div>`;
    }
  }
  async function wifiOp(wifi) {
    try {
      const res = await post({ action: "wifi", wifi });
      wifiSay(res.message || res.error || "", res.ok === false || !!res.error);
      return res;
    } catch (err) {
      wifiSay(err.auth ? needsKey() : unreachable(), true);
      return { ok: false };
    }
  }
  $("wifiSaved").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-forget]");
    const ssid = b && savedNets[Number(b.dataset.forget)];
    if (ssid) tapAgain(b, "Forget it? Tap again", async () => {
      await wifiOp({ op: "forget", ssid });
      loadSaved();
    });
  });
  $("wifiAdd").addEventListener("submit", async (e) => {
    e.preventDefault();
    const ssid = $("wifiAddSsid").value.trim(), password = $("wifiAddPw").value;
    if (!ssid) return wifiSay("Its network name, please.", true);
    if (password && password.length < 8) return wifiSay("A Wi-Fi password is at least 8 characters (or none, for an open network).", true);
    const res = await wifiOp({ op: "save", ssid, password });
    if (res.ok) {
      $("wifiAddSsid").value = "";
      $("wifiAddPw").value = "";
      loadSaved();
    }
  });
  // Hotspot mode: its hotspot on, and it stays on until switched back (or it restarts).
  function renderHotspot(h) {
    $("hotspotBox").hidden = !h || !h.available;
    if ($("hotspotBox").hidden) return;
    const btn = $("hotspotBtn");
    if (h.forced) {
      $("hotspotText").textContent = `Hotspot mode: ${h.ssid} stays on until you switch it back`;
      if (!btn.dataset.armed) btn.textContent = "Back to Wi-Fi";
    } else {
      $("hotspotText").textContent = h.on ? `Its hotspot ${h.ssid} is on (${h.beside ? "beside the network its USB Wi-Fi adapter is on" : "no saved network in range"})` : `Its hotspot ${h.ssid} comes on when it isn't on a network`;
      if (!btn.dataset.armed) btn.textContent = "Hotspot mode";
    }
    btn.dataset.on = h.forced ? "1" : "";
    $("hotspotNote").textContent = h.keeper ? (h.forced ? "" : "Hotspot mode keeps the hotspot on, even with a saved network in range, until you switch it back here (or it restarts).")
      : "Hotspot mode needs its hotspot updated first: run sudo bash hotspot-setup.sh --update on it.";
  }
  $("hotspotBtn").addEventListener("click", (e) => {
    const on = !e.currentTarget.dataset.on;
    tapAgain(e.currentTarget, on ? "It leaves its Wi-Fi: tap again" : "Back to Wi-Fi? Tap again", () => wifiOp({ op: "hotspot", on }));
  });

  function renderWifi(s) {
    const w = s.wifi;
    $("wifiPanel").hidden = !w;
    if (!w) return;
    renderHotspot(w.hotspot);
    // What became of the last network asked for, said once.
    const at = w.last ? w.last.at : 0;
    if (lastWifiAt !== null && at && at !== lastWifiAt) {
      wifiSay(w.last.message, !w.last.ok);
      wifiNow = "";
      if (wifiOpen) loadWifi();
    }
    lastWifiAt = at;
    $("wifiNow").textContent = w.connecting ? `Joining ${w.connecting}…` : wifiNow || "Change shows the networks around it.";
    $("wifiBtn").disabled = !!w.connecting;
  }

  // ---------- over Bluetooth ----------
  // Each computer's password's key, by its salt (what's kept, rather than the password).
  const KEYS = "hand-tracker-bluetooth-keys";
  const keys = () => {
    try {
      return JSON.parse(localStorage.getItem(KEYS) || "{}") || {};
    } catch {
      return {};
    }
  };
  function showBluetooth(why) {
    $("btPanel").hidden = !btPossible || !!bt;
    if ($("btPanel").hidden) return;
    if (!$("btDevices").onclick) $("btNote").textContent = why || ""; // (not while one is being picked)
    $("btJoin").hidden = false;
    $("btNetRow").hidden = true;
  }
  async function connectBluetooth() {
    const password = $("btPassword").value;
    $("btConnect").disabled = true;
    $("btDevices").textContent = "";
    say("Looking for it over Bluetooth…");
    try {
      // (The Windows, Mac and Linux app: which device it is, by name; or a list here to pick from.)
      if (window.desktop && desktop.bluetooth) desktop.bluetooth.prefer(btName || (rig ? rig.replace(/:\d+$/, "") : ""));
      bt = await BtLinkClient.connect({
        password: password || null,
        keys: keys(),
        // (The Android app: its own Bluetooth; the computer asked for by name, else a list here.)
        bluetooth: nativeBtLink ? BtLinkClient.capacitorBluetooth(nativeBtLink, { prefer: params.get("want") || btName || rig.replace(/:\d+$/, ""), pick: pickDevice }) : undefined,
        onGone: () => {
          if (!bt) return; // (not connected yet: the one asking for its password, say)
          bt = null;
          // (The Android app connects again by itself.)
          if (btNet) showBtNet("The Bluetooth connection ended: connecting again…", {});
          else showBluetooth("The Bluetooth connection ended: connect again.");
          say("");
        },
      });
      try {
        localStorage.setItem(KEYS, JSON.stringify({ ...keys(), [bt.saved.salt]: bt.saved.key }));
      } catch {}
      $("btPassword").value = "";
      $("btPanel").hidden = true;
      say(`Connected to ${bt.name} over Bluetooth.`);
      for (const l of loops) l.want = false;
    } catch (err) {
      bt = null;
      if (btNet) showLePassword(err);
      if (err.needPassword) say(`${err.name || "It"} needs its password (on a Raspberry Pi, its hotspot's).`, true);
      else if (err.password) say("That isn't its password (on a Raspberry Pi, its hotspot's).", true);
      else if (err.name === "NotFoundError") say("No Hand Tracker was picked over Bluetooth.", true);
      else say(`Bluetooth: ${err.message}`, true);
    } finally {
      $("btConnect").disabled = false;
    }
  }
  $("btConnect").addEventListener("click", () => (btNet && !leOn ? setBtNetPassword() : connectBluetooth()));

  // ---------- the Android app, over a computer's Bluetooth network ----------
  // The panel: its password (password), or the way to its Bluetooth network (offer: from a
  // computer out of reach; settings: Android's Bluetooth settings).
  function showBtNet(why, { password = false, offer = false, settings = false } = {}) {
    $("btPanel").hidden = false;
    if (!$("btDevices").onclick) $("btDevices").textContent = "";
    $("btNote").textContent = why;
    $("btJoin").hidden = !password;
    $("btNetRow").hidden = !(offer || settings);
    $("btNetOpen").hidden = !offer;
    $("btSettings").hidden = !settings;
  }
  const openBtNet = () => (location.href = `remote-client.html?rig=${encodeURIComponent(BT_NET_RIG)}&want=${encodeURIComponent(rig.replace(/:\d+$/, ""))}`);
  $("btNetOpen").addEventListener("click", openBtNet);
  $("btSettings").addEventListener("click", () => nativeRemote && nativeRemote.openBluetoothSettings().catch(() => {}));
  let btNetChecked = false; // a password just given: the next answer says whether it's the one
  async function setBtNetPassword() {
    const password = $("btPassword").value;
    if (password.length < 8) return say("Its password is 8 characters or more (on a Raspberry Pi, its hotspot's).", true);
    $("btConnect").disabled = true;
    try {
      await nativeRemote.bluetoothSetPassword({ password });
      $("btPassword").value = "";
      btNetChecked = true;
      say("Checking its password…");
    } catch (err) {
      say(err.message, true);
    } finally {
      $("btConnect").disabled = false;
    }
  }
  // Which computer the phone's Bluetooth network is with (asked once, with the Nearby devices
  // permission, so its password is kept for it alone).
  let btNetInfo = null, btNetAskedAt = 0;
  async function btNetwork(ask = false) {
    if (!nativeRemote || !nativeRemote.bluetoothNetwork) return null;
    if (!ask && btNetInfo && btNetInfo.on && Date.now() - btNetAskedAt < 5000) return btNetInfo;
    btNetAskedAt = Date.now();
    try {
      btNetInfo = await nativeRemote.bluetoothNetwork({ ask });
    } catch {
      btNetInfo = null;
    }
    return btNetInfo;
  }
  const sameName = (a, b) => !!a && !!b && String(a).toLowerCase().split(".")[0] === String(b).toLowerCase().split(".")[0];
  // Over Bluetooth Low Energy instead (the Android app's own), by itself: the computer asked for by
  // name, else the only one near by, else a list to pick from; its password the first time.
  let leOn = false, leBusy = false, leNextAt = 0, leWhy = "", leSettings = false;
  function pickDevice(devices) {
    return new Promise((resolve) => {
      if (btNet) showBtNet(`${leWhy} Which computer?`, { settings: leSettings });
      else {
        $("btPanel").hidden = false;
        $("btNote").textContent = "Which computer?";
      }
      $("btDevices").innerHTML = devices.map((d) => `<button type="button" data-leid="${esc(d.id)}">${esc(d.name || d.id)}</button>`).join("");
      $("btDevices").onclick = (e) => {
        const b = e.target.closest("button[data-leid]");
        if (!b) return;
        $("btDevices").textContent = "";
        $("btDevices").onclick = null;
        resolve(devices.find((d) => d.id === b.dataset.leid) || null);
      };
    });
  }
  function showLePassword(err) {
    if (err.needPassword || err.password) {
      showBtNet(`${leWhy} ${err.name && err.needPassword ? err.name : "It"} needs its Bluetooth password (on a Raspberry Pi, its hotspot's). It's kept in this app after the first time.`, { password: true, settings: leSettings });
    } else {
      showBtNet(`${leWhy} ${err.none ? "No Hand Tracker with remote recording on was found near by: trying again." : ""}`, { settings: leSettings });
      leNextAt = Date.now() + 8000;
    }
  }
  async function useLe(why, settings) {
    if (!nativeBtLink || bt || leBusy || Date.now() < leNextAt || (leOn && !$("btJoin").hidden)) return;
    leOn = true;
    leBusy = true;
    leWhy = why;
    leSettings = settings;
    showBtNet(`${why} Looking for it…`, { settings });
    try {
      await connectBluetooth();
    } finally {
      leBusy = false;
    }
  }

  // On it: the answer to each kind of trouble.
  async function btNetTrouble(err) {
    if ((err.btNetworkOff || err.btNetworkBlocked) && nativeBtLink) {
      say("");
      return useLe(err.btNetworkBlocked
        ? "A VPN on this phone (such as Tailscale) keeps Hand Tracker off its Bluetooth network, so it's over Bluetooth Low Energy instead (slower: a camera's picture when its box is tapped)."
        : "Over Bluetooth Low Energy (slower: a camera's picture when its box is tapped). Faster: pair this phone with it in Bluetooth settings and turn on Internet access for it there.", !!err.btNetworkOff);
    }
    if (err.btNetworkBlocked) {
      showBtNet("A VPN on this phone (such as Tailscale) keeps Hand Tracker off the computer's Bluetooth network: pause it while using Bluetooth.", {});
      return say("");
    }
    if (err.btNetworkOff) {
      showBtNet("This phone isn't on a computer's Bluetooth network. Pair it with the computer in Bluetooth settings (once), then turn on Internet access for it there (under its ⚙). Hand Tracker on the computer needs remote recording on.", { settings: true });
      return say("");
    }
    if (err.btPassword) {
      leOn = false; // (its Bluetooth network answers: that, not Bluetooth Low Energy)
      if (err.sent) await nativeRemote.bluetoothForgetPassword().catch(() => {});
      const net = await btNetwork();
      const who = net && net.device ? net.device.name : "The computer";
      showBtNet(`${who} needs its Bluetooth password (on a Raspberry Pi, its hotspot's). It's kept in this app after the first time.`, { password: true });
      return say(err.sent && btNetChecked ? "That isn't its password (on a Raspberry Pi, its hotspot's)." : "", true);
    }
    say(`Can't reach Hand Tracker over this Bluetooth network. Is it running there, with Remote recording on?`, true);
  }
  // A computer out of reach over the network: its Bluetooth network instead, by itself when the
  // phone is on that computer's, else offered.
  async function btNetFallback() {
    if (!nativeRemote || btNet) return;
    const net = await btNetwork();
    const name = rig.replace(/:\d+$/, "");
    if (net && net.on && net.device && sameName(net.device.name, name)) {
      say(`Can't reach ${name} over the network: over its Bluetooth network instead.`);
      return openBtNet();
    }
    showBtNet(`Can't reach ${name} over the network. If it's near by, connect over Bluetooth instead.`, { offer: true });
  }
  // (The Windows, Mac and Linux app: Hand Tracker computers near by, to pick from.)
  if (window.desktop && desktop.bluetooth) {
    desktop.bluetooth.onDevices((list) => {
      $("btDevices").innerHTML = list.map((d) => `<button type="button" data-btid="${esc(d.id)}">${esc(d.name || d.id)}</button>`).join("");
    });
    $("btDevices").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-btid]");
      if (b) {
        desktop.bluetooth.choose(b.dataset.btid);
        $("btDevices").textContent = "";
      }
    });
  }

  // ---------- the page ----------
  let lastNoticeAt = null;
  // The take's length, counted on each second from the rig's last answer (they come every 1-6 s).
  function showRecClock() {
    const t = clock(state.elapsed_s + (Date.now() - stateAt) / 1000);
    document.title = `● ${t} · Remote Recording`;
    $("status").innerHTML = `<span class="dot"></span>Recording ${t}`;
  }
  setInterval(() => state && state.recording && showRecClock(), 1000);
  function render() {
    const s = state;
    $("title").textContent = (s.host ? `Remote Recording on ${s.host}` : "Remote Recording") + (bt || btNet ? " (Bluetooth)" : "");
    document.title = "Remote Recording";
    const cams = s.cameras || [];
    const running = cams.filter((c) => c.fps > 0).length;
    const status = $("status");
    status.className = s.recording ? "rec" : "";
    if (s.recording) showRecClock();
    else if (s.pending) status.textContent = s.pending;
    else if (!s.running) status.textContent = "Cameras off.";
    else if (running < cams.length) status.textContent = `Starting cameras… ${running} of ${cams.length} running`;
    else status.textContent = `${cams.length} camera${cams.length === 1 ? "" : "s"} running`;
    // The space left where its takes are saved, the hours of takes it holds, its battery and its
    // temperature, in red when too hot (a rig from before says none of them).
    const room = [s.storage && s.storage.text && [`Space: ${s.storage.text}`, s.storage.low], s.battery && s.battery.text && [s.battery.text, s.battery.low],
      s.temperature && s.temperature.text && [s.temperature.text, s.temperature.hot], s.reserve && s.reserve.on && s.reserve.text && [s.reserve.text, true],
      s.memory && s.memory.text && [s.memory.text, s.memory.full], ...(s.busy ? (Array.isArray(s.busy.parts) ? s.busy.parts.filter((x) => Array.isArray(x) && x[0]) : s.busy.text ? [[s.busy.text, false]] : []) : []),
      s.batteryReminder && s.batteryReminder.due && [s.batteryReminder.text, true]].filter(Boolean);
    $("room").hidden = !room.length;
    $("room").innerHTML = room.map(([text, low]) => `<span${low ? ' class="err"' : ""}>${esc(text)}</span>`).join(" · ");

    // The mode, and whether the cameras (picked, or running) are what it needs.
    const mode = s.mode || "freeform";
    for (const b of $("modes").querySelectorAll("button")) {
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
      b.disabled = sending || !!s.recording || !!s.pending;
    }
    const need = s.requirement || { ok: true };
    $("modeNote").textContent = need.ok ? MODE_NOTES[mode] : need.message;
    $("modeNote").className = need.ok ? "" : "err";

    $("camsBtn").hidden = !!(s.running || s.recording);
    $("uprightBtn").hidden = !(s.cameras || []).some((c) => c.body) && !(s.sensors || []).length; // (a camera or sensor that knows its posture)
    $("uprightBtn").disabled = sending;
    $("forwardBtn").hidden = !(s.sensors || []).some((x) => !x.knowsForward);
    $("forwardBtn").disabled = sending;
    // Motion sensors other than the OAK cameras' (a board, a phone app, this phone): each one's posture.
    const sensors = (s.sensors || []).map((x) => `${esc(x.roleLabel || "Body")} sensor (${esc(x.name)}): ${x.quiet ? '<span class="err">no readings</span>' : esc(x.text || "starting…")}${x.gravityFree ? ' <span class="err">(it sends no gravity, so up can not be told)</span>' : ""}`);
    $("sensors").hidden = !sensors.length;
    $("sensors").innerHTML = sensors.join("<br />");
    $("camsBtn").disabled = sending || !!s.pending || !need.ok;
    $("offBtn").hidden = !s.running || !!s.recording;
    $("offBtn").disabled = sending || !!s.pending;
    // (A computer that has the timing check says how it went: "timing" in its state.)
    $("timingRow").hidden = !("timing" in s) || !s.running || !!s.recording;
    const tm = s.timing;
    if (beaconRun && tm && tm.phase === "done" && tm.until >= beaconRun.since) stopBeacon();
    $("timingNote").textContent = tm && tm.phase === "measuring" ? "Measuring…" : tm && tm.phase === "done" ? tm.text || "" : "";
    const rec = $("recBtn");
    rec.textContent = s.recording ? "Stop recording" : "Start recording";
    rec.className = s.recording ? "stop" : "record";
    rec.disabled = sending || (!!s.pending && !s.recording) || (!s.recording && !need.ok);

    renderCameras(s);
    renderWifi(s);
    renderSentry(s);
    renderBaby(s);
    renderHa(s);
    renderRestart(s);
    $("settingsOpen").hidden = false;
    $("settingsHost").textContent = s.host ? `On ${s.host}.` : "";
    $("videoPanel").hidden = typeof s.video !== "boolean";
    if (typeof s.video === "boolean") {
      videoOn = s.video;
      soundOn = s.sound !== false;
      for (const [id, on] of [["videoBtn", videoOn], ["soundBtn", soundOn]]) {
        $(id).textContent = on ? "On" : "Off";
        $(id).classList.toggle("on", on);
        $(id).setAttribute("aria-pressed", String(on));
        $(id).disabled = sending || !!s.recording;
      }
      $("soundBtn").disabled = $("soundBtn").disabled || !videoOn;
      // (A rig from before the quality setting doesn't say it.)
      const q = typeof s.videoQuality === "string" && s.videoQuality in QUALITY_NOTES ? s.videoQuality : null;
      $("qualityRow").hidden = !q;
      if (q && document.activeElement !== $("qualitySel")) $("qualitySel").value = q;
      $("qualitySel").disabled = sending || !!s.recording || !videoOn;
      // (A rig from before the battery reminder, or a phone, doesn't say it.)
      const br = s.batteryReminder;
      $("batteryRow").hidden = !br;
      if (br) {
        reminderOn = br.on;
        $("batteryBtn").textContent = reminderOn ? "On" : "Off";
        $("batteryBtn").classList.toggle("on", reminderOn);
        $("batteryBtn").setAttribute("aria-pressed", String(reminderOn));
        $("batteryBtn").disabled = $("batteryH").disabled = $("batteryM").disabled = sending;
        if (document.activeElement !== $("batteryH") && document.activeElement !== $("batteryM")) {
          const m = Math.round(br.hours * 60);
          $("batteryH").value = String(Math.floor(m / 60));
          $("batteryM").value = String(m % 60);
        }
        // (Its own count, from its own Reset: a rig from before it doesn't have them.)
        $("reminderCount").textContent = br.counted ? `(${br.counted})` : "";
        $("reminderReset").hidden = !br.counted;
        $("reminderReset").disabled = sending;
      }
      // Its time on since the battery was changed, through restarts, under Cameras' title (a rig
      // from before it, or a phone, doesn't say it).
      $("onTimeRow").hidden = !s.onTime;
      if (s.onTime) {
        $("onTimeText").textContent = s.onTime.text;
        $("onTimeReset").disabled = sending;
      }
      // (Only a computer that can take separate motion sensors says whether they're on.)
      $("sensorsRow").hidden = typeof s.sensorsOn !== "boolean";
      if (typeof s.sensorsOn === "boolean") {
        sensorsOn = s.sensorsOn;
        $("sensorsBtn").textContent = sensorsOn ? "On" : "Off";
        $("sensorsBtn").classList.toggle("on", sensorsOn);
        $("sensorsBtn").setAttribute("aria-pressed", String(sensorsOn));
      }
      // The high-use notifications' switches (a rig from before doesn't say them).
      $("alertsBox").hidden = !s.alerts || typeof s.alerts !== "object";
      if (!$("alertsBox").hidden) $("graphsPanel").hidden = false;
      if (s.alerts && typeof s.alerts === "object") {
        alertsOn = s.alerts;
        // (the network's only from a computer that has it, 2026-11-16)
        $("alertNetRow").hidden = typeof s.alerts.net !== "boolean";
        for (const k of ["cpu", "gpu", "memory", "net"]) {
          const b = $(`alert${k[0].toUpperCase()}${k.slice(1)}Btn`), on = s.alerts[k] === true;
          b.textContent = on ? "On" : "Off";
          b.classList.toggle("on", on);
          b.setAttribute("aria-pressed", String(on));
        }
      }
      // (A rig from before the photo setting doesn't say it.)
      const photos = typeof s.photo === "boolean";
      $("photoRow").hidden = !photos;
      if (photos) {
        photoOn = s.photo;
        $("photoBtn").textContent = photoOn ? "On" : "Off";
        $("photoBtn").classList.toggle("on", photoOn);
        $("photoBtn").setAttribute("aria-pressed", String(photoOn));
        $("photoBtn").disabled = sending || !!s.recording;
      }
      const withPhoto = photos && photoOn;
      $("videoNote").textContent = !videoOn
        ? withPhoto ? "No video with the takes: their motion capture, and a photo from each camera as each starts, in the Takes list below." : "Takes are motion capture only."
        : `Each camera's video is saved with the take, in the Takes list below${soundOn ? ", with sound from the computer's microphone" : ""}${withPhoto ? ", and its photo as the take starts" : ""}.${(q && QUALITY_NOTES[q]) || ""}`;
    }
    $("screenPanel").hidden = typeof s.screenPictures !== "boolean";
    if (typeof s.screenPictures === "boolean") {
      screenOn = s.screenPictures;
      const where = s.host || "the computer";
      $("screenBtn").textContent = screenOn ? "On" : "Off";
      $("screenBtn").classList.toggle("on", screenOn);
      $("screenBtn").setAttribute("aria-pressed", String(screenOn));
      $("screenBtn").disabled = sending;
      $("screenNote").textContent = screenOn
        ? `The OAK cameras' pictures are drawn on ${where}'s screen. Off leaves more of its processor for finding hands.`
        : `Not drawn on ${where}'s screen, leaving its processor for the hands: they're still tracked and recorded, and this page still shows the cameras.`;
    }
    // Something that went wrong in the background (cameras that couldn't start, say), said once.
    const noticeAt = s.notice ? s.notice.at : 0;
    if (lastNoticeAt !== null && noticeAt && noticeAt !== lastNoticeAt) say(s.notice.message, true);
    lastNoticeAt = noticeAt;

    if (full && !cams[full.i]) closeFull(false);
    if (cams.length !== shownCams) buildGrid(cams.length);
    const { slots, emptyLabels } = blocks(cams.map((c) => c.roleId));
    cams.forEach((c, i) => {
      const box = $(`cam${i}`);
      if (!box) return;
      box.style.order = slots[i];
      // (With hand tracking off, nothing about the hands.)
      const hands = c.tracking === false ? "" : c.hands && c.hands.length ? esc(c.hands.join(" + ")) : "no hands";
      // (An OAK camera's chip temperature, in red when too hot.)
      const chip = typeof c.chipC === "number" ? ` · <span${c.chipHot ? ' class="err"' : ""}>chip ${Math.round(c.chipC)} °C${c.chipHot ? ", too hot" : ""}</span>` : "";
      const what = c.error ? `<span class="err">${esc(c.error)}</span>` : c.fps > 0 ? `${c.fps} fps${hands ? ` · ${hands}` : ""}${chip}` : '<span class="muted">starting…</span>';
      // (Its posture, from its motion sensor: every OAK camera that has one.)
      const posture = c.body && c.body.text ? `<br />${esc(c.body.text)}` : "";
      box.querySelector(".what").innerHTML = `<span class="muted">${esc(c.label || c.name)}</span><br />${what}${posture}`;
      const role = box.querySelector("select");
      if (document.activeElement !== role) role.value = c.roleId || "";
      box.querySelector(".rot").textContent = `⟳ ${c.rotation || 0}°`;
      const flip = box.querySelector(".flip");
      flip.classList.toggle("on", !!c.mirror);
      flip.setAttribute("aria-pressed", String(!!c.mirror));
      // Restart: one camera stopped and started again (a rig that can: one that says whether it's
      // restarting each camera); not while recording.
      const restart = box.querySelector(".restart");
      restart.hidden = typeof c.restarting !== "boolean";
      restart.disabled = !!c.restarting || !!s.recording || sending;
    });
    $("grid").classList.toggle("one", cams.length === 1);
    $("missing").textContent = cams.length && emptyLabels.length ? `Not connected: ${emptyLabels.join(", ")}` : "";
    showPlant();

    required = s.detailsRequired === true;
    $("requiredBtn").textContent = required ? "On" : "Off";
    $("requiredBtn").setAttribute("aria-pressed", String(required));
    $("requiredBtn").disabled = sending || !!s.recording;
    lockDetails(!!s.detailsLocked);
    showNote();
    fillDetails(s.details);
    foldDetails();

    // The takes: listed once the page opens, and again when a take has been saved.
    const takeAt = s.lastTake ? s.lastTake.at : null;
    if ((!takesAsked || takeAt !== lastTakeAt) && !takesBusy) {
      takesAsked = true;
      lastTakeAt = takeAt;
      loadTakes();
    }
    const t = s.lastTake;
    $("take").hidden = !t;
    const named = t && t.details ? ["task", "contributor", "location"].map((k) => t.details[k]).filter(Boolean).join(" · ") : "";
    if (t) $("take").innerHTML = t.ok
      ? `Last take: ${clock(t.duration)} · ${t.hands} hand${t.hands === 1 ? "" : "s"}${named ? ` · ${esc(named)}` : ""}, saved on ${esc(s.host || "the computer")} as <b>${esc((t.files || []).join(", "))}</b><br /><span class="muted">${esc(t.dir || "")}</span>`
      : `Last take: <span class="err">${esc(t.message || "not saved")}</span>`;

    // The list of cameras is looked for when the page opens, again now and then while the
    // cameras are off (one plugged in meanwhile shows up), and after they're stopped.
    const a = s.available || {};
    if (!s.running && !s.recording && !s.pending && !a.scanning && !document.hidden && Date.now() - lastScanAsked > 30000) scan();
  }

  // A box per running camera (only those: Hand Tracker starts only the cameras plugged in),
  // each with its own preview loop (each picture as the computer makes it, up to about 15 a
  // second, only while this page is visible: the computer makes previews only while they're
  // asked for), its role, turn and flip.
  function buildGrid(n) {
    shownCams = n;
    loops.forEach((l) => (l.stop = true));
    loops.length = 0;
    const cams = Array.from({ length: n }, (_, i) =>
      `<div class="cam" id="cam${i}"><div class="pic" title="Full screen"><span>No picture yet</span><img alt="" hidden /><div class="boxes" hidden></div></div>` +
      `<div class="cap"><div class="tools"><select data-i="${i}" aria-label="Role">${roleOptions("")}</select>` +
      `<button type="button" class="rot" data-i="${i}" aria-label="Turn 90 degrees clockwise"></button>` +
      `<button type="button" class="flip" data-i="${i}" aria-pressed="false">Flip</button>` +
      `<button type="button" class="restart" data-i="${i}" hidden>Restart</button>` +
      `<button type="button" class="plant" data-i="${i}" hidden aria-label="Name the plant or fungus in this camera's picture" title="Name the plant or fungus in this camera's picture (Plant namer (beta), in Device settings)">🌿</button></div><div class="what"></div></div></div>`);
    $("grid").innerHTML = cams.join("");
    for (let i = 0; i < n; i++) {
      const loop = { stop: false };
      loops.push(loop);
      previewLoop(i, loop);
    }
    zoomBoxes();
  }
  // ---------- Zoom what you see (the user, 2026-11-30: "add zoom for hand tracker and remote recording too", "Zoom what
  // you see"; view-zoom.js): a camera's box pinched or Ctrl+scrolled (a tap there opens it full screen, so no double-tap),
  // and full screen pinched, scrolled and dragged about; only on this screen, the rig and its cameras unchanged ----------
  const picZooms = [];
  function zoomBoxes() {
    picZooms.forEach((z) => z && z.detach());
    picZooms.length = 0;
    if (!window.ViewZoom) return;
    document.querySelectorAll("#grid .cam .pic").forEach((pic, i) => {
      picZooms[i] = ViewZoom.attach(pic, pic.querySelector("img"), { wheel: "ctrl", double: false, also: [pic.querySelector(".boxes")] });
    });
  }
  // A running camera's role, turn or flip, from its box.
  $("grid").addEventListener("change", (e) => {
    if (e.target.matches("select")) command("camera", { camera: { index: Number(e.target.dataset.i), role: e.target.value } });
  });
  $("grid").addEventListener("click", (e) => {
    if (e.target.closest(".pn-overlay")) return; // (the plant namer's, over a picture: its own)
    const plant = e.target.closest("button.plant");
    if (plant) return openPlantNamer(Number(plant.dataset.i));
    const box = e.target.closest(".boxes button");
    if (box) return tapBox(box);
    const pic = e.target.closest(".cam .pic");
    // (a picture just dragged about in its box, zoomed: not a tap)
    if (pic && picZooms[Number(pic.parentElement.id.slice(3))] && picZooms[Number(pic.parentElement.id.slice(3))].dragged()) return;
    // (Over Bluetooth a picture comes only when asked for: the first tap asks, a tap on the one
    // that's there opens it full screen.)
    if (pic && bt && pic.querySelector("img").hidden) return (loops[Number(pic.parentElement.id.slice(3))] || {}).want = true;
    if (pic) return openFull(Number(pic.parentElement.id.slice(3)));
    const b = e.target.closest("button");
    const c = b && state && (state.cameras || [])[Number(b.dataset.i)];
    if (!c) return;
    if (b.matches(".rot")) command("camera", { camera: { index: c.index, rotation: ((c.rotation || 0) + 90) % 360 } });
    else if (b.matches(".flip")) command("camera", { camera: { index: c.index, mirror: !c.mirror } });
    else if (b.matches(".restart")) command("restartCamera", { camera: { index: c.index } });
  });
  // A preview's box in its camera's shape (a phone held upright: tall, not wide with black
  // bars), no taller than most of the screen.
  function shape(img) {
    const w = img.naturalWidth, h = img.naturalHeight, pic = img.parentElement;
    if (!w || !h || pic.dataset.ratio === `${w}/${h}`) return;
    pic.dataset.ratio = `${w}/${h}`;
    pic.style.aspectRatio = `${w} / ${h}`;
    pic.style.maxWidth = `calc(75vh * ${(w / h).toFixed(4)})`;
  }

  const PREVIEW_EVERY_MS = 66;
  async function previewLoop(i, loop) {
    const img = document.querySelector(`#cam${i} img`), note = document.querySelector(`#cam${i} .pic span`);
    let url = null;
    // Where the computer numbers its pictures ("image/jpeg; seq=N"), the next one after the last
    // this page had is asked for (&after=N), so each page looking gets every picture: asked for
    // without it, two pages looking at once got about half each (the computer gave each picture to
    // whichever asked first; pi, 2026-11-10). Not where that's refused (an app from before this,
    // passing the page's requests on), nor after the computer has none for that number (it
    // started again, counting from 1).
    let last = null, plain = false;
    while (!loop.stop) {
      if (document.hidden || full || settingsOpen) {
        await sleep(500);
        continue;
      }
      // Over Bluetooth a picture takes seconds: only when its box is tapped (asked again a few
      // times if the computer has none new yet).
      if (bt && !loop.want) {
        if (img.hidden) note.textContent = "Over Bluetooth: tap for its picture";
        await sleep(300);
        continue;
      }
      if (bt) loop.want = typeof loop.want === "number" ? loop.want - 1 : 4;
      try {
        const asked = performance.now();
        if (bt) note.textContent = "Getting its picture…";
        const numbered = last !== null && !plain && !bt;
        let res;
        try {
          res = await api(`/api/preview?i=${i}${numbered ? `&after=${last}` : ""}`);
        } catch (err) {
          if (!numbered) throw err;
          plain = true;
          continue;
        }
        const seq = /;\s*seq=(\d+)/.exec(res.type || "");
        last = res.status === 200 && seq ? Number(seq[1]) : null;
        if (res.status === 200 && !loop.stop) {
          const next = URL.createObjectURL(new Blob([res.bytes], { type: "image/jpeg" }));
          await new Promise((r) => { img.onload = img.onerror = r; img.src = next; });
          if (url) URL.revokeObjectURL(url);
          url = next;
          img.hidden = false;
          note.hidden = true;
          shape(img);
          loop.want = false;
          // (The computer waits for each new picture; one that doesn't is asked at most this often.)
          await sleep(Math.max(0, PREVIEW_EVERY_MS - (performance.now() - asked)));
        } else {
          await sleep(numbered ? 100 : 700); // (none after that number: asked for plainly next)
        }
      } catch {
        await sleep(1500);
      }
    }
    if (url) URL.revokeObjectURL(url);
  }

  // ---------- one camera, full screen ----------
  // Tapping a camera's picture shows it alone, as big as the screen and more often (about 15
  // pictures a second: Hand Tracker sends only that one meanwhile, and each request waits for
  // its next picture). An OAK camera whose own video comes (the state's stream "h264") plays as
  // video instead where this device can (videoLoop): up to the camera's 30 a second, its hands and
  // objects drawn over it here. Tapping it, ✕, Escape or Back goes back to every camera.
  let full = null; // { i, stop }
  function openFull(i) {
    if (full || !Number.isInteger(i)) return;
    showFull(i);
    $("full").hidden = false;
    if (state) renderSentry(state);
    try {
      history.pushState({ full: i }, "");
    } catch {}
    // (full screen: a phone's own, its bars hidden, or the browser's: screen-modes.js)
    const root = document.documentElement;
    if (window.ScreenModes && ScreenModes.canFull()) ScreenModes.setFull(true).catch(() => {});
    else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
    showPipButton();
  }
  // Camera i there, in place of another one shown (stopped).
  function showFull(i) {
    if (full) full.stop = true;
    const loop = (full = { i, stop: false });
    const c = ((state && state.cameras) || [])[i] || {};
    $("fullName").textContent = c.role || c.name || `Camera ${i + 1}`;
    $("fullRate").textContent = "";
    $("fullImg").removeAttribute("src");
    $("fullImg").hidden = false;
    $("fullVideo").hidden = true;
    runFull(loop);
  }
  // ---------- one camera in XR glasses (glasses-view.js) ----------
  if (window.GlassesView) {
    const many = () => ((state && state.cameras) || []).length;
    GlassesView.button($("fullGlasses"), () => full && {
      title: $("fullName").textContent, picture: visibleFull,
      extra: [{
        label: () => "Next camera", key: "n", show: () => many() > 1,
        run: () => {
          if (!full) return;
          showFull((full.i + 1) % many());
          if (state) renderSentry(state);
          GlassesView.say($("fullName").textContent);
        },
      }],
    });
    $("fullGlasses").addEventListener("click", (e) => e.stopPropagation()); // (a tap on the picture goes back to every camera)
  }
  // ---------- one camera over other apps: picture-in-picture (screen-modes.js) ----------
  // (the user, 2026-11-27: "make a fullscreen mode as well as picture in picture to use over other apps")
  const visibleFull = () => ($("fullVideo").hidden ? $("fullImg") : $("fullVideo"));
  const pipFollows = () => window.ScreenModes && ScreenModes.follow(visibleFull());
  async function showPipButton() {
    $("fullPip").hidden = !(window.ScreenModes && (await ScreenModes.canPip()));
  }
  $("fullPip").addEventListener("click", async (e) => {
    e.stopPropagation(); // (a tap on the picture goes back to every camera)
    const el = visibleFull();
    const w = el.naturalWidth || el.width, h = el.naturalHeight || el.height;
    const r = await ScreenModes.pip({ source: el, aspect: w && h ? w / h : 16 / 9 });
    if (!r || !r.ok) $("fullRate").textContent = `Picture in picture didn't start: ${(r && r.error) || "no answer"}`;
  });
  // Its video where it comes and plays here, else its pictures; the video again once it comes back (its
  // camera started again with new settings, say: a few seconds without it), not sooner than VIDEO_AGAIN_MS
  // after it last stopped.
  const VIDEO_AGAIN_MS = 3000;
  async function runFull(loop) {
    const cam = () => ((state && state.cameras) || [])[loop.i];
    let videoAfter = 0;
    while (!loop.stop) {
      if (canPlayVideo(cam())) {
        if (await videoLoop(loop)) return; // (closed)
        videoAfter = Date.now() + VIDEO_AGAIN_MS;
        if (loop.stop) return;
      }
      $("fullVideo").hidden = true;
      $("fullImg").hidden = false;
      pipFollows();
      const pictures = { i: loop.i, stop: false };
      const watch = setInterval(() => {
        if (loop.stop || (Date.now() > videoAfter && canPlayVideo(cam()))) pictures.stop = true;
      }, 1000);
      await fullLoop(pictures);
      clearInterval(watch);
    }
  }
  const fullZoom = window.ViewZoom ? ViewZoom.attach($("full"), $("fullBox"), { wheel: "always", double: false }) : null;
  function closeFull(fromHistory) {
    if (!full) return;
    full.stop = true;
    full = null;
    if (fullZoom) fullZoom.reset();
    $("full").hidden = true;
    if (window.ScreenModes) {
      if (ScreenModes.inPip()) ScreenModes.leavePip();
      if (ScreenModes.isFull()) ScreenModes.setFull(false).catch(() => {});
    } else if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    if (!fromHistory && history.state && history.state.full !== undefined) history.back();
  }
  window.addEventListener("popstate", () => closeFull(true));
  $("full").addEventListener("click", (e) => {
    const box = e.target.closest(".boxes button");
    if (box) return tapBox(box);
    // (zoomed in, or just dragged about: its ✕ or the zoom's own button, not a tap, goes back)
    if (fullZoom && (fullZoom.state().s > 1 || fullZoom.dragged())) return;
    closeFull(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeFull(false);
  });
  // Where the computer numbers its pictures ("image/jpeg; seq=N"), FULL_AT_ONCE requests are on
  // their way at once (FULL_AT_ONCE_BT over Bluetooth Low Energy, where the next is asked for
  // while a picture comes), each for the picture after the last one asked for: a new one each
  // time, and up to that many times as many a second over a link that takes a while each way (a
  // phone over Tailscale: ~100 ms; up to the camera's 30). One at a time otherwise (an older
  // Hand Tracker, a phone's own cameras). The newest picture that has come is shown; an older
  // one coming late isn't.
  const FULL_AT_ONCE = 4, FULL_AT_ONCE_BT = 2;
  async function fullLoop(loop) {
    const img = $("fullImg");
    let url = null, frames = 0, since = performance.now();
    let numbered = null, ask = 0, shown = 0, pending = null, drawing = false;
    const seqOf = (type) => {
      const m = /;\s*seq=(\d+)/.exec(type || "");
      return m ? Number(m[1]) : null;
    };
    async function show(bytes, seq, src) {
      pending = { bytes, seq, src };
      if (drawing) return;
      drawing = true;
      while (pending && !loop.stop) {
        const p = pending;
        pending = null;
        if (p.seq !== null && p.seq <= shown) continue;
        const next = p.src || URL.createObjectURL(new Blob([p.bytes], { type: "image/jpeg" }));
        await new Promise((r) => { img.onload = img.onerror = r; img.src = next; });
        if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
        url = next;
        if (p.seq !== null) shown = p.seq;
        frames++;
        const now = performance.now();
        if (now - since >= 1000) {
          $("fullRate").textContent = `${Math.round((frames * 1000) / (now - since))} fps`;
          frames = 0;
          since = now;
        }
      }
      drawing = false;
    }
    async function asking(first) {
      while (!loop.stop && (first || numbered)) {
        try {
          const res = await api(`/api/preview?i=${loop.i}&full=1&after=${ask++}`, { file: true });
          if (loop.stop) break;
          if (res.status === 200) {
            const seq = seqOf(res.type);
            if (numbered === null) {
              numbered = seq !== null;
              if (numbered) for (let n = 1; n < (bt ? FULL_AT_ONCE_BT : FULL_AT_ONCE); n++) asking(false);
            }
            if (seq !== null) ask = Math.max(ask, seq);
            show(res.bytes, seq, res.url);
          } else {
            await sleep(100);
          }
        } catch {
          await sleep(500);
        }
      }
    }
    await asking(true);
    if (url) URL.revokeObjectURL(url);
  }

  // ---------- full screen as video ----------
  // An OAK camera's own H.264 (Hand Tracker keeps the group since its last keyframe): asked for after
  // the last picture had (/api/video?i=N&after=S, waiting for the next), decoded here (WebCodecs) and
  // drawn as its time comes (a few that come at once aren't shown at once), turned and flipped as the
  // camera is, with its hands and objects (the camera's own, each frame's) drawn over it as on its tile.
  // Only where this device can: WebCodecs is there (the apps; a browser only on a secure page) and not
  // over Bluetooth (far too slow). Once it can't (no such video, or this device can't decode it), its
  // pictures again (videoOff: from then on here).
  let videoOff = false;
  const canPlayVideo = (c) => !videoOff && !bt && !!c && c.stream === "h264" && typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function";
  // The camera's records (electron/remote-record.js videoRecords): [{ kind (1 keyframe, 2 picture, 3 hands
  // and objects), seq, u, data }].
  function readVideoRecords(bytes) {
    const out = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 0; at + 17 <= bytes.length;) {
      const n = view.getUint32(at + 13, true);
      if (at + 17 + n > bytes.length) break;
      out.push({ kind: view.getUint8(at), seq: view.getUint32(at + 1, true), u: view.getFloat64(at + 5, true), data: bytes.subarray(at + 17, at + 17 + n) });
      at += 17 + n;
    }
    return out;
  }
  // Its codec, from a keyframe's SPS (its profile, constraints and level: "avc1.4d401f"), or null.
  function avcCodec(data) {
    const hex = (b) => b.toString(16).padStart(2, "0");
    for (let at = 0; at + 6 < data.length; at++) {
      if (data[at] === 0 && data[at + 1] === 0 && data[at + 2] === 1 && (data[at + 3] & 0x1f) === 7) return `avc1.${hex(data[at + 4])}${hex(data[at + 5])}${hex(data[at + 6])}`;
    }
    return null;
  }
  // MediaPipe's hand: which of its 21 points join (as its tiles draw them).
  const HAND_LINES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
  const objectColor = (label) => (label === "person" ? "#fcc419" : ["cat", "dog", "bird", "horse", "sheep", "cow"].includes(label) ? "#da77f2" : "#adb5bd");
  // One picture, turned (clockwise) and flipped as its camera is, with its hands and objects.
  function drawVideoFrame(canvas, frame, ov, c) {
    const W = frame.displayWidth, H = frame.displayHeight, r = [90, 180, 270].includes(c.rotation) ? c.rotation : 0;
    const CW = r % 180 ? H : W, CH = r % 180 ? W : H;
    if (canvas.width !== CW || canvas.height !== CH) {
      canvas.width = CW;
      canvas.height = CH;
    }
    const ctx = canvas.getContext("2d");
    // (the picture's own pixels to the canvas's: turned, then flipped)
    let [a, b, cc, d, e, f] = r === 90 ? [0, 1, -1, 0, H, 0] : r === 180 ? [-1, 0, 0, -1, W, H] : r === 270 ? [0, -1, 1, 0, 0, W] : [1, 0, 0, 1, 0, 0];
    if (c.mirror) [a, cc, e] = [-a, -cc, CW - e];
    const place = (x, y) => [a * x + cc * y + e, b * x + d * y + f];
    ctx.setTransform(a, b, cc, d, e, f);
    ctx.drawImage(frame, 0, 0, W, H);
    const unit = Math.max(1, W / 640);
    const tags = [];
    if (ov && c.tracking !== false) {
      for (const hand of ov.hands || []) {
        const pts = (hand.lm || []).map(([x, y]) => [x * W, y * H]);
        if (pts.length < 21) continue;
        ctx.strokeStyle = "#00FF88";
        ctx.lineWidth = 2 * unit;
        ctx.beginPath();
        for (const [i, j] of HAND_LINES) {
          ctx.moveTo(pts[i][0], pts[i][1]);
          ctx.lineTo(pts[j][0], pts[j][1]);
        }
        ctx.stroke();
        ctx.fillStyle = "#FF3355";
        for (const [x, y] of pts) {
          ctx.beginPath();
          ctx.arc(x, y, 3 * unit, 0, 2 * Math.PI);
          ctx.fill();
        }
        if (hand.label) tags.push({ at: place(...pts[0]), text: hand.label, color: "#00FF88" });
      }
    }
    if (ov && c.showObjects !== false) {
      for (const o of ov.objects || []) {
        const [x0, y0, x1, y1] = o.box;
        ctx.strokeStyle = objectColor(o.label);
        ctx.lineWidth = 2 * unit;
        ctx.strokeRect(x0 * W, y0 * H, (x1 - x0) * W, (y1 - y0) * H);
        // (its name at the box's top left as it's seen, upright)
        const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => place(x * W, y * H));
        tags.push({ at: [Math.min(...corners.map((q) => q[0])), Math.min(...corners.map((q) => q[1]))], text: o.label, color: objectColor(o.label), above: true });
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.font = `600 ${Math.round(14 * unit)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    for (const t of tags) {
      const tw = ctx.measureText(t.text).width + 12 * unit, th = 22 * unit;
      const x = Math.min(Math.max(0, t.at[0]), CW - tw), y = t.above ? (t.at[1] - th >= 0 ? t.at[1] - th : t.at[1]) : Math.min(CH - th, t.at[1] + 6 * unit);
      ctx.fillStyle = "rgba(14, 15, 18, 0.8)";
      ctx.fillRect(x, y, tw, th);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, x + 6 * unit, y + th / 2);
    }
  }
  // -> true once it's stopped (full screen closed), false when it can't play it (its pictures, then).
  async function videoLoop(loop) {
    const canvas = $("fullVideo");
    const cam = () => (((state && state.cameras) || [])[loop.i]) || {};
    let decoder = null, codec = "", after = 0, needKey = true, failed = false, shownOnce = false;
    let frames = 0, since = performance.now(), lead = null, timer = null;
    const waits = []; // how long the last pictures took to be ready here (from when the camera took them)
    let newest = 0; // when the newest picture come so far was taken
    // (Starting, or after a skip, from the last keyframe: the pictures since it come at once, older than the
    // newest by up to a second; they're decoded, as the rest need them, but not shown, nor counted in lead.)
    const CATCH_UP_MS = 250;
    // (what became of its pictures, on the canvas for the checks: decoded, shown, not shown as old, left behind)
    const counts = { decoded: 0, shown: 0, old: 0, behind: 0, asked: 0 };
    const tell = () => (canvas.dataset.counts = JSON.stringify(counts));
    const queue = []; // decoded pictures waiting for their time
    const overlays = []; // its frames' hands and objects, by when
    const overlayFor = (u) => {
      let best = null;
      for (const o of overlays) if (Math.abs(o.u - u) <= 50 && (!best || Math.abs(o.u - u) < Math.abs(best.u - u))) best = o;
      if (best) return best;
      for (const o of overlays) if (o.u <= u && u - o.u <= 300 && (!best || o.u > best.u)) best = o;
      return best;
    };
    // Each picture shown in turn as its time comes: lead after the camera took it, lead being about the
    // longest most of the last pictures took to be ready here (9 in 10 of the last 60, eased towards), so
    // pictures that come a few at once (a link that sends in bursts) are still shown evenly, each. Far
    // behind (over VIDEO_QUEUE waiting): the newest at once. By a timer, not the screen's frames (which a
    // page not in view barely gets).
    const VIDEO_QUEUE = 8;
    const later = (ms) => {
      if (timer === null) timer = setTimeout(tick, Math.max(0, Math.min(100, ms)));
    };
    function tick() {
      timer = null;
      if (loop.stop) return;
      const now = performance.now();
      const due = queue.length > VIDEO_QUEUE ? queue.length - 1 : queue.length && queue[0].timestamp / 1000 + lead <= now ? 0 : -1;
      if (due >= 0) {
        for (const old of queue.splice(0, due)) {
          old.close();
          counts.behind++;
        }
        const frame = queue.shift();
        try {
          drawVideoFrame(canvas, frame, overlayFor(frame.timestamp / 1000), cam());
          if (!shownOnce) {
            shownOnce = true;
            canvas.hidden = false;
            $("fullImg").hidden = true;
            pipFollows();
          }
          frames++;
          counts.shown++;
        } finally {
          frame.close();
        }
        tell();
        if (now - since >= 1000) {
          $("fullRate").textContent = `${Math.round((frames * 1000) / (now - since))} fps`;
          frames = 0;
          since = now;
        }
      }
      // (the next no sooner than 8 ms on: one shown at a time)
      if (queue.length) later(Math.max(8, queue[0].timestamp / 1000 + lead - performance.now()));
    }
    async function open(c) {
      const config = { codec: c, optimizeForLatency: true };
      const ok = await VideoDecoder.isConfigSupported(config).then((x) => !!(x && x.supported), () => false);
      if (!ok) return false;
      if (decoder && decoder.state !== "closed") decoder.close();
      decoder = new VideoDecoder({
        output: (frame) => {
          counts.decoded++;
          if (!loop.stop && frame.timestamp / 1000 < newest - CATCH_UP_MS) counts.old++;
          if (loop.stop || frame.timestamp / 1000 < newest - CATCH_UP_MS) return frame.close();
          const now = performance.now(), wait = now - frame.timestamp / 1000;
          waits.push(wait);
          if (waits.length > 60) waits.shift();
          const most = waits.slice().sort((x, y) => x - y)[Math.floor(0.9 * (waits.length - 1))];
          // (eased towards it; at once the first time, or when this computer's clock and the camera's jumped)
          lead = lead === null || Math.abs(most - lead) > 2000 ? most : lead + (most - lead) * 0.1;
          queue.push(frame);
          later(frame.timestamp / 1000 + lead - now);
        },
        error: () => (failed = true),
      });
      decoder.configure(config);
      codec = c;
      return true;
    }
    try {
      while (!loop.stop) {
        if (failed) return false;
        if (document.hidden) {
          // (not shown: nothing asked for; from its last keyframe once it's shown again)
          await sleep(500);
          after = 0;
          needKey = true;
          continue;
        }
        let res;
        try {
          counts.asked++;
          res = await api(`/api/video?i=${loop.i}&after=${after}`);
        } catch {
          if (loop.stop) break;
          await sleep(500);
          continue;
        }
        if (loop.stop) break;
        if (res.status === 204) continue;
        if (res.status !== 200) return false; // (no video from it now: its pictures)
        for (const r of readVideoRecords(res.bytes)) {
          if (r.kind === 3) {
            try {
              overlays.push(JSON.parse(new TextDecoder().decode(r.data)));
            } catch {
              // (not one: left out)
            }
            continue;
          }
          if (r.seq !== after + 1 && r.kind !== 1) needKey = true; // (a gap: from the next keyframe)
          after = r.seq;
          newest = Math.max(newest, r.u);
          if (r.kind === 1) {
            const c = avcCodec(r.data);
            if (c && c !== codec && !(await open(c))) {
              videoOff = true; // (this device can't decode it)
              return false;
            }
            needKey = false;
          }
          if (needKey || !decoder || decoder.state !== "configured") continue;
          try {
            decoder.decode(new EncodedVideoChunk({ type: r.kind === 1 ? "key" : "delta", timestamp: Math.round(r.u * 1000), data: r.data }));
          } catch {
            videoOff = true;
            return false;
          }
        }
        if (overlays.length > 150) overlays.splice(0, overlays.length - 150);
        // (decoding falling behind: from the next keyframe)
        if (decoder && decoder.decodeQueueSize > 30) {
          decoder.reset();
          codec = "";
          needKey = true;
        }
      }
      return true;
    } finally {
      clearTimeout(timer);
      for (const f of queue.splice(0)) f.close();
      if (decoder && decoder.state !== "closed") decoder.close();
      if (failed) videoOff = true; // (its decoder failed here: pictures from now on)
    }
  }

  // (err: what went wrong, if it says: in Cluster, the device's Cluster service's reason)
  const unreachable = (err) => (inCluster
    ? `Can't reach Hand Tracker on ${clusterName || rig.replace(/:\d+$/, "")}${err && err.why ? `: ${err.why.replace(/[.\s]+$/, "")}.` : ". Is it running there, with Remote recording on?"}`
    : rig
    ? `Can't reach Hand Tracker at ${rig}. Is it running there, with Remote recording on, and is this device on the same network (or on Tailscale)?`
    : "Can't reach Hand Tracker. Is it still running, with Remote recording on, and is this phone on the same network (or on Tailscale)?");
  const needsKey = () => (rig
    ? "This computer needs its code: use Tailscale, or paste the address under its QR code (with #k=…) on the Computers page."
    : "This page needs Hand Tracker's code: open it over Tailscale, or scan the QR code under Remote recording in Hand Tracker.");

  async function poll() {
    for (;;) {
      try {
        state = (await api("/api/state")).json();
        stateAt = Date.now();
        render();
        if (wantAlert) {
          const a = wantAlert;
          wantAlert = null;
          openAlert(a);
        }
        if ($("message").className === "err" && /reach|code|password/.test($("message").textContent)) say("");
        if (btNet && !bt) btConnected();
        else if (btNet && bt) await backToNetwork();
      } catch (err) {
        if (btNet && !bt) {
          await btNetTrouble(err);
        } else if (err.bluetooth) {
          showBluetooth(`Connect to ${btName || "a computer"} over Bluetooth: Hand Tracker on it needs remote recording on. Its password is kept here (as a key) after the first time.`);
          if (!$("message").textContent) say("");
        } else {
          say(err.auth ? needsKey() : unreachable(err), true);
          // Out of reach over the network: Bluetooth instead (if it's near by; not in Cluster's card).
          if (!err.auth && rig && !bt && !inCluster) {
            if (nativeRemote && !onIphone) await btNetFallback();
            else showBluetooth(`Can't reach ${rig.replace(/:\d+$/, "")} over the network. If it's near by, connect over Bluetooth instead.`);
          }
        }
      }
      // (Bluetooth is slow: its state less often. In Cluster, on another tab: as when hidden.)
      await sleep(away() ? (bt ? 6000 : 3000) : bt ? 2000 : 1000);
    }
  }

  // extra: what the action needs ({ camera }, { pick }, { mode }, { settings }). Details being
  // typed go first, so a take that's stopped (or started) has them.
  // -> its answer (null if it couldn't be sent).
  async function command(action, extra = {}, { quiet = false } = {}) {
    sending = true;
    if (state) render();
    let res = null;
    try {
      await sendDetails();
      res = await post({ action, ...extra });
      if (Array.isArray(res.missing)) markMissing(res.missing.filter((k) => FIELDS.includes(k)));
      if (!quiet || res.ok === false || res.error) say(res.message || (res.ok ? "" : res.error || "That didn't work."), res.ok === false || !!res.error);
    } catch (err) {
      say(err.auth ? "This page's code isn't Hand Tracker's any more: scan the QR code again." : unreachable(), true);
    } finally {
      sending = false;
      try {
        state = (await api("/api/state")).json();
        stateAt = Date.now();
        render();
      } catch {}
    }
    return res;
  }
  $("camsBtn").addEventListener("click", () => command("cameras"));
  $("uprightBtn").addEventListener("click", () => command("upright"));
  $("forwardBtn").addEventListener("click", () => command("forward"));

  // This phone as a motion sensor (worn on the chest): its accelerometer (with gravity, m/s²) and gyroscope
  // (rad/s) sent to the computer four times a second (POST /api/imu, electron/imu-in.js), while ticked and
  // the page is in sight. Browsers give them only on a secure page (as in the Hand Tracker app).
  const IMU_SEND_MS = 250;
  let phoneImu = null; // { buf, timer, on }
  const imuName = (() => {
    try {
      let n = localStorage.getItem("htPhoneImu");
      if (!n) localStorage.setItem("htPhoneImu", (n = `phone-${Math.random().toString(36).slice(2, 6)}`));
      return n;
    } catch {
      return "phone";
    }
  })();
  $("phoneImuRow").hidden = !(typeof DeviceMotionEvent !== "undefined" && window.isSecureContext);
  function onMotion(e) {
    const a = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!phoneImu || !a || a.x === null) return;
    const k = Math.PI / 180;
    phoneImu.buf.push({ t: Date.now(), ax: a.x, ay: a.y, az: a.z, gx: r ? (r.beta || 0) * k : 0, gy: r ? (r.gamma || 0) * k : 0, gz: r ? (r.alpha || 0) * k : 0 });
    if (phoneImu.buf.length > 200) phoneImu.buf.shift();
  }
  async function sendMotion() {
    if (!phoneImu || !phoneImu.buf.length || document.hidden) return;
    const batch = phoneImu.buf.splice(0);
    try {
      await api(`/api/imu?name=${encodeURIComponent(imuName)}`, { method: "POST", body: JSON.stringify(batch) });
    } catch {
      // (the computer not answering for now: the next batch tries again)
    }
  }
  $("phoneImu").addEventListener("change", async (e) => {
    if (e.target.checked) {
      try {
        if (typeof DeviceMotionEvent.requestPermission === "function" && (await DeviceMotionEvent.requestPermission()) !== "granted") throw new Error("not allowed");
      } catch {
        e.target.checked = false;
        return say("This phone didn't allow its motion sensors.", true);
      }
      phoneImu = { buf: [], timer: setInterval(sendMotion, IMU_SEND_MS) };
      window.addEventListener("devicemotion", onMotion);
    } else if (phoneImu) {
      clearInterval(phoneImu.timer);
      window.removeEventListener("devicemotion", onMotion);
      phoneImu = null;
    }
  });
  // The timing check: this screen flashes (white for the first half of each second) while every
  // camera films it, until the computer has measured them (its results come with its state).
  let beaconRun = null; // { since, frame, stop }
  function stopBeacon() {
    if (!beaconRun) return;
    cancelAnimationFrame(beaconRun.frame);
    beaconRun = null;
    $("beacon").hidden = true;
  }
  $("timingBtn").addEventListener("click", async () => {
    if (beaconRun) return;
    const run = (beaconRun = { since: Date.now(), frame: 0 });
    const el = $("beacon");
    el.hidden = false;
    const tick = () => {
      if (beaconRun !== run) return;
      el.style.background = Date.now() % 1000 < 500 ? "#fff" : "#000";
      if (Date.now() - run.since > 25000) return stopBeacon(); // (the computer didn't say it's done)
      run.frame = requestAnimationFrame(tick);
    };
    tick();
    const r = await command("timing");
    if (!r || r.ok === false) stopBeacon();
  });
  $("beacon").addEventListener("click", stopBeacon);
  $("offBtn").addEventListener("click", async () => {
    await command("close");
    scan();
  });
  $("recBtn").addEventListener("click", () => {
    if (state && state.recording) return command("stop");
    // Hand Tracker checks too (for every phone), but there's no need to ask it. (With the hands
    // not tracked, it says why there's no take.)
    if (required && !$("detailsPanel").hidden) {
      const d = readDetails();
      const missing = FIELDS.filter((k) => !d[k]);
      if (missing.length) return say(`Fill in ${markMissing(missing)} first: each take is named after them.`, true);
    }
    command("record");
  });
  // Over Bluetooth Low Energy, its Bluetooth network usable now (the VPN off, say): that instead,
  // faster (looked at every 10 s).
  let lookedAt = 0;
  async function backToNetwork() {
    if (Date.now() - lookedAt < 10000) return;
    lookedAt = Date.now();
    const net = await btNetwork();
    if (!net || !net.on || net.blocked || !bt) return;
    const was = bt;
    bt = null;
    was.close();
    leOn = false;
    say("Over its Bluetooth network now (faster).");
  }

  // On a computer's Bluetooth network: connected (the panel goes; the computer asked for by name
  // from remote.html, if this is another one, said once).
  let btNetSaid = false;
  function btConnected() {
    leOn = false;
    $("btPanel").hidden = true;
    if (btNetChecked) {
      btNetChecked = false;
      say(`Connected to ${state.host || "it"} over Bluetooth.`);
    }
    const want = params.get("want");
    if (!btNetSaid && want && state.host && !sameName(want, state.host)) say(`This phone's Bluetooth network is with ${state.host}, not ${want}.`, true);
    btNetSaid = true;
  }

  showNote();
  // (On a computer's Bluetooth network: which computer, asked for once, so its password is its own.)
  if (btNet) btNetwork(true).finally(poll);
  else poll();
})();
