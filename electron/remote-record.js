/**
 * remote-record.js — start and stop motion capture on this computer from a phone's browser
 * (Windows and Linux app; made for a camera rig, a Raspberry Pi say, with nobody at its
 * screen). While "Remote recording" is on, a small web server on the local network (and on
 * Tailscale, if this computer is on it) serves a page (remote-client.html and .js) with the
 * cameras it can start, the mode, Start/Stop, each camera's status and a live preview of each
 * camera; the Android app and the Windows and Linux app use the same page, asking through the
 * app. The main window does the work (remote-record-ui.js): this only passes things along.
 *
 * Over Tailscale no code is needed: only your own devices can reach this computer there, and
 * Tailscale encrypts everything, so a phone with Tailscale on just opens http://<name>:47821
 * (a Raspberry Pi with no screen, say). On the local network the page's address carries a
 * random key (shown here as a QR code), and every request must carry it, so only a phone that
 * has read the code can see the cameras or start anything. That page is plain HTTP, like most
 * devices' own pages on a home network: the key and the previews aren't encrypted on the way.
 * A phone on this computer's own hotspot (a Raspberry Pi's, pi/hotspot-setup.sh: the computer
 * is 10.42.0.1 on it) needs no code either: the hotspot's password is what keeps others out. Phones there
 * and over Tailscale (both encrypted on the way) can also see the Wi-Fi networks around and
 * have this computer join one (wifi, from main.js: NetworkManager's), password and all.
 * Without the key, a request must be addressed to this computer by its own name or address (so
 * a website can't reach it through a name of its own, "DNS rebinding"), and a command must
 * come from the page itself (JSON, from this address: not a form another website sends).
 *
 *   const remote = new RemoteRecordServer({ keyStore, page: (name) => text, host, ask, onWantPreviews, wifi, hotspot });
 *     wifi: { available(), status() -> { connecting, last }, list() -> { current, networks },
 *             connect(ssid, password) -> { ok, message } } or null; hotspot() -> its address or null
 *     (page("html") / page("js") / page("screen") / page("theme") / page("look") / page("namer") / page("glasses") /
 *     page("glasses-view"): remote-client.html / remote-client.js / screen-modes.js / view-zoom.js / theme.css /
 *     appearance.js / plant-namer-ui.js / glasses.js / glasses-view.js)
 *   await remote.start();   // -> status { on, port, addresses: [{ address, kind }], urls: [{ kind, url, keyed }], viewer }
 *   remote.on("status", (s) => …); remote.newKey(); remote.stop();
 *   remote.setState(state); // what the page shows, from the main window (about twice a second)
 *   remote.setPreview(i, jpeg); // camera i's latest preview (only sent while a page asks for them)
 *   remote.setVideo(source, { u, key }, data); // a camera's H.264, one picture: an OAK camera's own
 *   GET /api/depth?i=&widest= // camera i's next depth picture with its colour one (an OAK camera's: depth(source,
 *        widest), 3D Models' depth scan with a rig's camera): a 4-byte length, its JSON ({ w, h, fx, fy, cx, cy, u,
 *        colourW, colourH, depthBytes }), its depth (16-bit mm, little-endian), its colour picture (JPEG)
 *   /api/signs/... // a video's signs translated on this computer for another device (signs: sign-host.js; signsApi below)
 *   /api/model/... // a 3D model built on this computer from another device's pictures (model: photogrammetry.js's
 *        builder; modelApi below)
 *     (oak_bridge.py --h264), or a webcam's made by the app; source: the state's cameras[i].videoId
 *     (which pages aren't sent)
 *   remote.setOverlay(source, frame); remote.videoWatched(source) // its frames' hands and objects, while
 *     a page plays its video
 *   remote.on("video-watch", (on) => …) // a page is (or stopped) playing a camera's video
 *   remote.on("video-want", (sources) => …) // the cameras whose video pages are playing (a webcam's is
 *     made only then: the state's cameras[i].videoOnDemand)
 *
 * Full screen as video (a camera's H.264): a camera whose video is coming (or, a webcam with its own
 * switch on, would be made once asked for) says so in the state (cameras[i].stream "h264"), and a page
 * that can play it (WebCodecs: the apps; a browser only on a secure page, so not this plain-HTTP one)
 * asks /api/video?i=N&after=S instead of its pictures:
 * every picture after number S (from the last keyframe when S is 0 or too old, or the page is over
 * VIDEO_BEHIND pictures behind), waiting up to NEXT_WAIT_MS for one, as records (videoRecords): its
 * hands and objects come along (the frames' own, from the camera's helper), for the page to draw
 * over it. The group since the last keyframe (and the one before) is kept, so a page starts at once.
 * No previews are made for a page playing the video.
 *
 * ask(action, { details, camera, pick, mode, settings }) -> Promise<{ ok, message }>: the main
 * window carries out "cameras" (start the cameras), "record" (start recording, starting the
 * cameras first if need be), "stop" (stop and save the take), "close" (stop the cameras),
 * "details" (only the take details: { contributor, location, task }, which any request can
 * bring along, and which go into the takes), "camera" (one running camera's { index, role,
 * rotation, mirror }), "restartCamera" (one running camera's { index }: stopped and started
 * again, its USB off and on if that didn't bring it back), "scan" (look for the cameras it can start), "pick" (one of those:
 * { id, use, role, tracking, secondLook }), "mode" ("ego", "stereo" or "freeform") or "settings" ({ detailsRequired, screenPictures,
 * video, sound, videoQuality, photo }: whether the take details are needed, whether the OAK cameras' pictures
 * are drawn on its screen, each camera's video with a take, its sound and its quality, and each
 * camera's photo as a take starts),
 * "sentry" (Sentry mode's settings, boxes and on/off: cleanSentry), "baby" (the baby monitor's: cleanBaby),
 * "oak" (one OAK camera's own
 * settings: cleanOak), "kinect" (one Kinect's own settings: cleanKinect), "webcam" (one webcam's own settings:
 * cleanWebcam) or "ps4" (one PS4 camera's
 * own settings: cleanPs4).
 * onWantPreviews({ on, focus, light }): a page is (or stopped) looking at the previews; focus: the
 * camera one is looking at full screen (null for none), which then comes bigger
 * (/api/preview?i=N&full=1). Each preview request waits for that camera's next picture; each
 * picture is numbered (its type is "image/jpeg; seq=N"), and a page asking with &after=N gets the
 * first after that, so it can have a few requests on their way at once (full screen, faster):
 * none within NEXT_WAIT_MS, it gets nothing (204), never one it's had.
 * keyStore: { load() -> key | null, save(key) } (main.js keeps it encrypted by the OS).
 *
 * takes: () => the remote recording folder (or null: none listed). Its takes (each the files
 * saved for it) are listed at /api/takes, downloaded in slices (/api/take?f=<file>&at=<byte>:
 * every way of reaching this computer carries those, the apps' included), and deleted by the
 * "deleteTakes" command only with each file's size and CRC32 as a page received them, which
 * must match the files here (so a take is deleted only once it's safely on that device). A take's
 * details can be changed after recording: "takeDetails" ({ take: { id } }) gives them, and
 * "editTake" ({ take: { id, details } }) changes them in its files and renames them to match
 * (take-names.js); editTake(id, details) does the same for this computer's own screen.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const http = require("http");
const os = require("os");
const { EventEmitter } = require("events");
const TakeNames = require("../take-names.js");
// (MCAP files' metadata, read and changed only when a take's details are: mcap-video.js)
const readMetadata = (...a) => require("./mcap-video.js").readMetadata(...a);
const setMetadata = (...a) => require("./mcap-video.js").setMetadata(...a);

const FIRST_PORT = 47821;
const PORTS_TRIED = 10;
const PREVIEW_WANTED_MS = 3000; // previews are made while a page asked for one this recently
const FOCUS_MS = 1500; // a camera stays full screen while a page asked for it this recently
const NEXT_WAIT_MS = 400; // a preview request waits this long for that camera's next picture
// The baby monitor's live sound: the last 3 s kept (tenths of a second), sent while a page asked this recently; a
// request waits this long for more.
const LISTEN_KEEP = 30;
const LISTEN_WANTED_MS = 5000;
const LISTEN_WAIT_MS = 1500;
// Talking to the baby (the user, 2026-11-27: "two way communication so you can speak to the baby"): a quarter of a
// second of the page's microphone at a time, 16 kHz G.711 µ-law (4000 bytes), passed on to the page here to play.
const TALK_MAX_BYTES = 8000;
const PREVIEW_STALE_MS = 5000; // an older preview isn't shown (that camera stopped)
const VIDEO_FRESH_MS = 3000; // a camera's video is offered while a picture of it came this recently
const VIDEO_START_MS = 3000; // a webcam's video, made once asked for: its first picture waited for this long
const VIDEO_WANTED_MS = 3000; // its hands and objects are kept while a page asked for its video this recently
const VIDEO_KEEP = 4 * 1024 * 1024; // at most this much of a camera's video kept (its last two groups)
const VIDEO_MOST = 2 * 1024 * 1024; // at most this much (and VIDEO_MOST_PICTURES pictures) to one request
const VIDEO_MOST_PICTURES = 90;
const VIDEO_BEHIND = 45; // a page this many pictures behind (1.5 s at 30 a second) skips to the last keyframe
const OVERLAYS_KEPT = 120; // a camera's last frames' hands and objects (4 s at 30 a second)
const VIEWER_GONE_MS = 10000;
// While Cluster puts in a new Hand Tracker on this computer (cluster/node/modules/updates.py writes it, with the
// time it's good until, and takes it away once Hand Tracker has restarted), a recording isn't started: it would be
// cut off by the restart (the user, 2026-11-22: no recording during an update, no update during a recording).
const UPDATING_FLAG = process.env.HT_UPDATING_FLAG || path.join(os.tmpdir(), "hand-tracker-updating");

function beingUpdated() {
  try {
    const flag = JSON.parse(fs.readFileSync(UPDATING_FLAG, "utf8"));
    return Number(flag.until) > Date.now();
  } catch {
    return false;
  }
}
const ACTIONS = new Set(["cameras", "record", "stop", "close", "details", "camera", "scan", "pick", "mode", "settings", "wifi", "deleteTakes", "takeDetails", "editTake", "sentry", "baby", "oak", "kinect", "ps4", "webcam", "resetCameras", "restartCamera", "reboot", "powerOff", "restartApp", "upright", "forward", "timing", "plantName"]);
const DETAILS = ["contributor", "location", "task"];
const DETAIL_CHARS = 200;
const ROLES = ["", "head", "chest", "wrist_left", "wrist_right", "north", "south", "east", "west"]; // (camera-roles.js's)
const MODES = ["ego", "stereo", "freeform"];
const VIDEO_QUALITIES = ["low", "standard", "high", "best"]; // (camera-video.js's)
// The page's script and style are its own (nothing inline); pictures come as blobs.
// What the apps may ask another computer's Hand Tracker for, for its remote recording page
// (a page can't reach a device on the network itself): a computer by name or address and port,
// and only the page's own requests (its state, a command, a camera's preview, the Wi-Fi
// networks, the takes and a slice of one). The one list: main.js and the Android checks' stand-in
// use it, and the checks compare RemotePlugin.java's copy (Java can't load this) with it.
const RIG_HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*):(\d{1,5})$/i;
const RIG_PATH = /^\/api\/(state|command|imu(\?name=[A-Za-z0-9%._-]{1,60})?|wifi|takes|history\?span=(1h|24h|7d)(&after=\d{1,15})?|preview\?i=[0-3](&full=1)?(&after=\d{1,12})?|video\?i=[0-3]&after=\d{1,12}|take\?f=[A-Za-z0-9%._~!*'()-]{1,800}&at=\d{1,12}|listen(\?after=\d{1,12})?|talk|depth\?i=\d{1,2}&widest=\d{2,4}|model\/(tools|start|(state|add|build|cancel|finish)\?id=[0-9a-f]{12}|depth\?id=[0-9a-f]{12}&n=\d{1,4}&w=\d{1,4}&h=\d{1,4}&cw=\d{1,5}&ch=\d{1,5}|file\?id=[0-9a-f]{12}&name=[A-Za-z0-9._-]{1,80}&at=\d{1,10})|signs\/(tools|start|(add|read|state|finish)\?id=[0-9a-f]{12}))$/;
// A 3D model built here for another device (/api/model/...), or a video's signs translated (/api/signs/...): the requests
// sent with something (POST); the build's id
// (photogrammetry.js start's), a picture's or depth picture's most bytes, and a model file's piece (under the apps'
// links' 4 MB answers)
const MODEL_POST = /^\/api\/(model\/(start|add|depth|build|cancel|finish)|signs\/(start|add|read|finish))\b/;
const MODEL_UPLOAD = /^\/api\/(model\/(add|depth)|signs\/add)\b/; // (bytes, not JSON: MODEL_UPLOAD_MAX of them at most)
const MODEL_ID = /^[0-9a-f]{12}$/;
const MODEL_UPLOAD_MAX = 16 << 20;
const MODEL_FILE_PIECE = 2 << 20;
const MODEL_KEEP_MS = 60 * 60 * 1000; // (a finished build's model kept this long for its device to fetch)

const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src blob:; media-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";

// A camera's video for a page (/api/video): records one after another, each a 17-byte head (its kind: 1 a
// keyframe's picture, 2 another picture, 3 a frame's hands and objects as JSON; its picture number (32 bits;
// 0 for 3); when the camera took it, ms since 1970 as a 64-bit float; its length (32 bits); all little-endian),
// then that many bytes: a picture's H.264 (Annex B), or the JSON.
function videoRecords(packets, overlays) {
  const parts = [];
  const record = (kind, seq, u, data) => {
    const head = Buffer.alloc(17);
    head.writeUInt8(kind, 0);
    head.writeUInt32LE(seq >>> 0, 1);
    head.writeDoubleLE(u, 5);
    head.writeUInt32LE(data.length, 13);
    parts.push(head, data);
  };
  for (const o of overlays) record(3, 0, o.u, Buffer.from(JSON.stringify(o)));
  for (const p of packets) record(p.key ? 1 : 2, p.seq, p.u, p.data);
  return Buffer.concat(parts);
}

// The take details from a request: those three, as short single-line text.
function cleanDetails(d) {
  if (!d || typeof d !== "object") return null;
  return Object.fromEntries(DETAILS.map((k) => [k, String(d[k] == null ? "" : d[k]).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, DETAIL_CHARS)]));
}

// One camera's settings from a request: which (0-3), and any of role, rotation and mirror.
function cleanCamera(c) {
  if (!c || typeof c !== "object" || !Number.isInteger(c.index) || c.index < 0 || c.index > 3) return null;
  const out = { index: c.index };
  if (ROLES.includes(c.role)) out.role = c.role;
  if ([0, 90, 180, 270].includes(c.rotation)) out.rotation = c.rotation;
  if (typeof c.mirror === "boolean") out.mirror = c.mirror;
  return out;
}

// The plant namer's request (a beta: plant-namer.js): a running camera, and the spot to name ([x, y],
// 0-1 of its picture as shown; none: its middle).
function cleanPlant(p) {
  if (!p || typeof p !== "object" || !Number.isInteger(p.index) || p.index < 0 || p.index > 3) return null;
  const out = { index: p.index };
  const s = p.spot;
  if (Array.isArray(s) && s.length === 2 && s.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1)) out.spot = [s[0], s[1]];
  return out;
}

// A camera to start, from a request: its id ("oak:<id>", a webcam's, or on a phone "cam:" and its
// name: "cam:camera 0, facing back"), and whether to use it and its role. An id is any printable
// characters but quotes and angle brackets (RigServerPlugin.java's and RigServer.swift's PICK_ID
// are the same).
const PICK_ID = /^[^\x00-\x1f\x7f<>"'`]{1,200}$/;
function cleanPick(p) {
  if (!p || typeof p !== "object" || typeof p.id !== "string" || !PICK_ID.test(p.id)) return null;
  const out = { id: p.id };
  if (typeof p.use === "boolean") out.use = p.use;
  if (typeof p.tracking === "boolean") out.tracking = p.tracking;
  if (typeof p.secondLook === "boolean") out.secondLook = p.secondLook;
  if (typeof p.video === "boolean") out.video = p.video;
  if (ROLES.includes(p.role)) out.role = p.role;
  return out;
}
// One OAK camera's own settings, from a request: which ("oak:<id>"), and any of its hand model,
// one or two hands, depth, frame rate, finding objects, picture, night vision, infrared dots and motion sensor.
const OAK_CHOICES = { model: ["lite", "full"], hands: [1, 2], fps: [0, 60], zoom: [100, 150, 200, 300, 400], picture: ["color", "depth", "blend", "side", "left", "right"], night: ["auto", "on", "off"] };
function cleanOak(o) {
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !/^oak:[A-Za-z0-9._-]{1,64}$/.test(o.id) || !o.options || typeof o.options !== "object") return null;
  const options = {};
  for (const [k, allowed] of Object.entries(OAK_CHOICES)) if (allowed.includes(o.options[k])) options[k] = o.options[k];
  for (const k of ["depth", "detect", "dots", "imu", "showObjects"]) if (typeof o.options[k] === "boolean") options[k] = o.options[k];
  return Object.keys(options).length ? { id: o.id, options } : null;
}
// A Kinect's own settings (multi-camera.js's KINECT_OWN).
const KINECT_CHOICES = { model: ["lite", "full"], hands: [1, 2], picture: ["color", "depth", "blend", "side"], night: ["auto", "on", "off"], size: ["960x540", "1440x810", "1920x1080", "640x480", "1280x960"],
  people: [1, 2, 3, 4, 5, 6], exposure: [-2, -1, 0, 1, 2], led: ["on", "dim", "off"], range: [3, 4.5, 8], processing: ["auto", "gpu", "cpu"],
  tilt: [-27, -20, -15, -10, -5, 0, 5, 10, 15, 20, 27], light: ["green", "red", "yellow", "blink-green", "blink-red-yellow", "off"] };
const KINECT_SWITCHES = ["bodies", "faces", "depth", "filters", "saveDepth", "saveColor", "saveSound", "mics", "sentryDepth", "sentryPicture"];
function cleanKinect(o) {
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !/^kinect:[A-Za-z0-9._-]{1,64}$/.test(o.id) || !o.options || typeof o.options !== "object") return null;
  const options = {};
  for (const [k, allowed] of Object.entries(KINECT_CHOICES)) if (allowed.includes(o.options[k])) options[k] = o.options[k];
  for (const k of KINECT_SWITCHES) if (typeof o.options[k] === "boolean") options[k] = o.options[k];
  return Object.keys(options).length ? { id: o.id, options } : null;
}
// A PS4 camera's own settings (multi-camera.js's PS4_OWN).
const PS4_CHOICES = { picture: ["side", "merged", "anaglyph", "blend", "left", "right", "depth", "depth-blend", "depth-side"], night: ["auto", "on", "off"], model: ["lite", "full"], hands: [1, 2],
  size: ["1280x800", "640x400"], fps: [15, 30, 60, 120] };
const PS4_SWITCHES = ["depth"];
// A webcam's own settings (multi-camera.js's WEBCAM_OWN, every USB camera's, 2026-11-30): its hand model, hands,
// picture size, frame rate, picture, turn and mirror, night vision, finding and showing objects, and its own controls.
const WEBCAM_CHOICES = { model: ["lite", "full"], hands: [1, 2], size: ["auto", "1920x1080", "1280x1024", "1280x960", "1280x720", "1024x768", "800x600", "640x480", "352x288", "320x240"],
  fps: [0, 30, 15], zoom: [100, 150, 200, 300, 400], picture: ["color", "mono"], rotation: [0, 90, 180, 270], night: ["auto", "on", "off"] };
const WEBCAM_SWITCHES = ["mirror", "detect", "showObjects"];
const WEBCAM_CONTROLS = { brightness: "number", contrast: "number", sharpness: "number", gain: "number", exposureTime: "number", colorTemperature: "number", exposureAuto: "boolean", whiteBalanceAuto: "boolean" };
function cleanWebcam(o) {
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !PICK_ID.test(o.id) || /^(oak|kinect|ps4):/.test(o.id) || !o.options || typeof o.options !== "object") return null;
  const options = {};
  for (const [k, allowed] of Object.entries(WEBCAM_CHOICES)) if (allowed.includes(o.options[k])) options[k] = o.options[k];
  for (const k of WEBCAM_SWITCHES) if (typeof o.options[k] === "boolean") options[k] = o.options[k];
  const c = o.options.controls;
  if (c && typeof c === "object") {
    const controls = {};
    for (const [k, type] of Object.entries(WEBCAM_CONTROLS)) if (typeof c[k] === type && (type !== "number" || (Number.isFinite(c[k]) && Math.abs(c[k]) < 1e6))) controls[k] = c[k];
    if (Object.keys(controls).length) options.controls = controls;
  }
  return Object.keys(options).length ? { id: o.id, options } : null;
}
function cleanPs4(o) {
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !/^ps4:[0-9]{1,3}-[0-9.]{1,24}$/.test(o.id) || !o.options || typeof o.options !== "object") return null;
  const options = {};
  for (const [k, allowed] of Object.entries(PS4_CHOICES)) if (allowed.includes(o.options[k])) options[k] = o.options[k];
  for (const k of PS4_SWITCHES) if (typeof o.options[k] === "boolean") options[k] = o.options[k];
  return Object.keys(options).length ? { id: o.id, options } : null;
}
const cleanMode = (m) => (MODES.includes(m) ? m : null);
// A Wi-Fi network to join: its name (1 to 32 bytes) and password (none, or 8 to 63 characters).
// The Wi-Fi asked of it: join a network now, save one (to join by itself later), forget a saved
// one, or hotspot mode on or off.
function cleanWifi(w) {
  if (!w || typeof w !== "object") return null;
  const op = w.op === undefined ? "join" : w.op;
  if (op === "hotspot") return typeof w.on === "boolean" ? { op, on: w.on } : null;
  if (!["join", "save", "forget"].includes(op) || typeof w.ssid !== "string") return null;
  const ssid = w.ssid, password = op !== "forget" && typeof w.password === "string" ? w.password : "";
  if (!ssid || Buffer.byteLength(ssid) > 32 || /[\u0000-\u001f\u007f]/.test(ssid)) return null;
  if (password && (password.length < 8 || password.length > 63 || /[\u0000-\u001f\u007f]/.test(password))) return null;
  return { op, ssid, password };
}
function cleanSettings(s) {
  if (!s || typeof s !== "object") return null;
  const out = {};
  for (const k of ["detailsRequired", "screenPictures", "video", "sound", "photo", "sensors"]) if (typeof s[k] === "boolean") out[k] = s[k];
  if (VIDEO_QUALITIES.includes(s.videoQuality)) out.videoQuality = s.videoQuality;
  // A notification when the CPU, GPU or memory stays high: each on or off.
  if (s.alerts && typeof s.alerts === "object") {
    const a = {};
    for (const k of ["cpu", "gpu", "memory", "net"]) if (typeof s.alerts[k] === "boolean") a[k] = s.alerts[k]; // (net: the network's, 2026-11-16)
    if (Object.keys(a).length) out.alerts = a;
  }
  // The battery reminder (on or off, its hours) and the counts' Resets: the time on, the reminder's.
  if (typeof s.batteryReminder === "boolean") out.batteryReminder = s.batteryReminder;
  if (Number.isFinite(s.batteryHours) && s.batteryHours >= 1 / 60 - 1e-9 && s.batteryHours <= 99 + 59 / 60 + 1e-9) out.batteryHours = s.batteryHours;
  for (const k of ["resetOnTime", "resetReminder"]) if (s[k] === true) out[k] = true;
  return Object.keys(out).length ? out : null;
}

// Sentry mode from the page (sentry.js): shown or not, on or off, its settings, a box of a
// running camera left out or watched again, or every box watched; ntfy's server (a web address),
// a new topic or a test. Only those, each checked.
const SENTRY_FLAGS = ["shown", "armed", "ignoreAnimals", "trackAnimals", "animalsMotion", "handTracking", "photo", "video", "sound"];
function cleanSentry(s) {
  if (!s || typeof s !== "object") return null;
  const out = {};
  for (const k of SENTRY_FLAGS) if (typeof s[k] === "boolean") out[k] = s[k];
  if (Number.isInteger(s.rows) && s.rows >= 1 && s.rows <= 9) out.rows = s.rows;
  if (Number.isInteger(s.cols) && s.cols >= 1 && s.cols <= 16) out.cols = s.cols;
  if (["low", "medium", "high"].includes(s.sensitivity)) out.sensitivity = s.sensitivity;
  if (s.ntfy && typeof s.ntfy === "object") {
    const n = {};
    for (const k of ["on", "photo"]) if (typeof s.ntfy[k] === "boolean") n[k] = s.ntfy[k];
    for (const k of ["newTopic", "test"]) if (s.ntfy[k] === true) n[k] = true;
    if (typeof s.ntfy.server === "string" && s.ntfy.server.length <= 200 && /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(s.ntfy.server.trim())) n.server = s.ntfy.server.trim();
    if (Object.keys(n).length) out.ntfy = n;
  }
  const b = s.box;
  if (b && typeof b === "object" && Number.isInteger(b.camera) && b.camera >= 0 && b.camera < 16 && Number.isInteger(b.cell) && b.cell >= 0 && b.cell < 9 * 16 && typeof b.off === "boolean") {
    out.box = { camera: b.camera, cell: b.cell, off: b.off };
  }
  if (s.watchAll === true) out.watchAll = true;
  // Home Assistant's webhook (sentry.js's homeAssistant): on or off, its address (…/api/webhook/<id>), a test.
  if (s.ha && typeof s.ha === "object") {
    const h = {};
    if (typeof s.ha.on === "boolean") h.on = s.ha.on;
    if (s.ha.test === true) h.test = true;
    if (typeof s.ha.url === "string" && (s.ha.url.trim() === "" || (s.ha.url.length <= 400 && /^https?:\/\/[^\s/?#]+\/api\/webhook\/[A-Za-z0-9_-]{1,200}$/i.test(s.ha.url.trim())))) h.url = s.ha.url.trim();
    if (Object.keys(h).length) out.ha = h;
  }
  // Alerts deleted, with their photos and videos; or every Sentry photo and video.
  const ids = s.deleteAlerts;
  if (Array.isArray(ids) && ids.length >= 1 && ids.length <= 50 && ids.every((id) => typeof id === "string" && /^\d{1,15}-[a-z0-9]{1,8}$/.test(id))) out.deleteAlerts = [...ids];
  if (s.deleteAll === true) out.deleteAll = true;
  return Object.keys(out).length ? out : null;
}

// The baby monitor from the page (baby-monitor.js): on or off, what sets it off (loud sound, or crying only) and how
// readily, its switches (a sound clip, every camera's video, listening live), the microphone, alerts deleted (with
// their sound and videos), or every baby monitor clip; a test notification. Only those, each checked.
const BABY_FLAGS = ["armed", "soundClip", "videoClip", "listen"];
function cleanBaby(s) {
  if (!s || typeof s !== "object") return null;
  const out = {};
  for (const k of BABY_FLAGS) if (typeof s[k] === "boolean") out[k] = s[k];
  if (["loud", "crying"].includes(s.trigger)) out.trigger = s.trigger;
  if (["low", "medium", "high"].includes(s.sensitivity)) out.sensitivity = s.sensitivity;
  if (typeof s.mic === "string" && s.mic.length <= 200 && /^[\w+/=.:-]*$/.test(s.mic)) out.mic = s.mic;
  const ids = s.deleteAlerts;
  if (Array.isArray(ids) && ids.length >= 1 && ids.length <= 50 && ids.every((id) => typeof id === "string" && /^\d{1,15}-[a-z0-9]{1,8}$/.test(id))) out.deleteAlerts = [...ids];
  if (s.deleteAll === true) out.deleteAll = true;
  if (s.test === true) out.test = true;
  return Object.keys(out).length ? out : null;
}

// Tailscale's addresses: 100.64.0.0/10.
// ---------- the takes in the remote recording folder ----------
// A take is the files saved for it: its name, then "-left"/"-right" (BVH), "-motive" (Motive's
// markers), "-video-<role>" (a camera's video), "-photo-<role>" (its photo as the take started),
// and " (2)" if the name was taken; the formats
// Hand Tracker saves, and a Kinect's "-depth-<role>", "-infrared-<role>", "-colour-<role>" (.mkv),
// "-sound-<role>", "-sound-beam-<role>" (.wav) with their "-times" (.csv), "-kinect-<role>" (.mcap). Sentry mode's photo and
// video of a moment are a take too. A clip with its labels as a layer of their own (label-layers.js) is its .mkv
// and "<name> (labels).mp4"; never a hidden file (what's still being made: .labels-<id>.json, a .part).
const TAKE_FILE = /^(?!\.)[^/\\:*?"<>|\u0000-\u001f]{1,240}\.(json|csv|bvh|glb|c3d|trc|npz|mcap|webm|mp4|jpg|mkv|wav)$/i;
const TAKE_SLICE = 2 << 20; // bytes per download request (the apps carry up to 4 MB an answer)
const MAX_TAKES = 500;
const EDIT_QUIET_MS = 8000; // a take whose files were written this recently may still be being saved
const EDIT_MCAP_MAX = 400e6; // an MCAP file read for a take's details (one with its videos can be big)
const takeOf = (file) =>
  file.replace(/\.[a-z0-9]+$/i, "").replace(/ \(labels\)$/, "").replace(/ \(\d+\)$/, "").replace(/-(depth|infrared|colour|kinect|sound(-beam|-direction)?)-[a-z0-9-]+?(-times)?( \(\d+\))?$/i, "")
    .replace(/-(video|photo)(-[a-z0-9-]+)?$/i, "").replace(/(-motive)?(-left|-right)?$/, "");

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}
async function fileCrc(file) {
  let crc = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) crc = crc32(chunk, crc);
  return crc;
}

class Takes {
  constructor(folder) {
    this.folder = folder;
    this.edited = new Map(); // take -> when its files were last written by a change of its details here
    this.turn = Promise.resolve(); // changes to the takes (details, deleting), one at a time
    this.reads = new Map(); // file -> when a page last read some of it (slice)
  }
  // Whether a page has read some of this file (its name), or listed it, in the last ms: one may be playing or
  // downloading it (a clip's recording isn't deleted meanwhile, once its .mkv and labelled copy are made:
  // electron/label-layers.js).
  readLately(name, ms = 120000) {
    return Date.now() - (this.reads.get(String(name)) || 0) < ms;
  }
  // One change at a time: two at once to the same take would rename its files across each other.
  inTurn(change) {
    const done = this.turn.then(change);
    this.turn = done.catch(() => {});
    return done;
  }
  // -> [{ id, at (ms, its newest file), size, files: [{ name, size }] }], newest first.
  async all() {
    const dir = this.folder();
    let entries = [];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    // (a clip as recorded whose .mkv and labelled copy are made isn't listed any more, though it's there a while
    // longer for a page already playing it: electron/label-layers.js's removeAfter)
    const retired = new Set();
    for (const e of entries) {
      if (!e.isFile() || !/^\.labels-[\w-]{1,60}\.json$/.test(e.name)) continue;
      try {
        const m = JSON.parse(await fs.promises.readFile(path.join(dir, e.name), "utf8"));
        if (m && m.removeAfter && typeof m.video === "string") retired.add(path.basename(m.video));
      } catch {
        // (gone meanwhile)
      }
    }
    const byId = new Map();
    for (const e of entries) {
      if (!e.isFile() || !TAKE_FILE.test(e.name) || retired.has(e.name)) continue;
      let st;
      try {
        st = await fs.promises.stat(path.join(dir, e.name));
      } catch {
        continue;
      }
      const id = takeOf(e.name);
      const t = byId.get(id) || { id, at: 0, size: 0, files: [] };
      t.files.push({ name: e.name, size: st.size });
      t.size += st.size;
      t.at = Math.max(t.at, st.mtimeMs);
      byId.set(id, t);
    }
    for (const t of byId.values()) t.files.sort((a, b) => a.name.localeCompare(b.name));
    return [...byId.values()].sort((a, b) => b.at - a.at);
  }
  async list() {
    const all = await this.all();
    const takes = all.slice(0, MAX_TAKES);
    // (a page listing them may play or download one of them next: each counts as read now, readLately)
    const now = Date.now();
    for (const t of takes) for (const f of t.files || []) this.read(f.name, now);
    return { takes, more: Math.max(0, all.length - MAX_TAKES) };
  }
  read(name, at = Date.now()) {
    this.reads.delete(name);
    this.reads.set(name, at);
    if (this.reads.size > 5000) this.reads.delete(this.reads.keys().next().value);
  }
  // A file of a take, by its name (in the folder itself, nowhere else), from byte at.
  async slice(name, at) {
    if (!TAKE_FILE.test(name) || !Number.isInteger(at) || at < 0) return null;
    let fh;
    try {
      this.read(name);
      fh = await fs.promises.open(path.join(this.folder(), name), "r");
      const st = await fh.stat();
      if (!st.isFile() || at > st.size) return null; // (past its end: not there)
      const buf = Buffer.alloc(Math.max(0, Math.min(TAKE_SLICE, st.size - at)));
      const { bytesRead } = await fh.read(buf, 0, buf.length, at);
      return buf.subarray(0, bytesRead);
    } catch {
      return null;
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }
  // Its files: those listed for it, and the others named after it (Annotate's <take>.annotations.json).
  async filesOf(id) {
    let names = [];
    try {
      names = await fs.promises.readdir(this.folder());
    } catch {
      return [];
    }
    return names.filter((n) => TAKE_FILE.test(n) && (takeOf(n) === id || n.startsWith(`${id}.`)));
  }

  // The details a take was saved with: from its JSON (the capture's metadata), else its MCAP
  // file's ("hand_tracker"), else none. -> { ok, details } or { ok: false, message }
  async details(id) {
    const files = await this.filesOf(id);
    if (!files.length) return { ok: false, message: "That take isn't there any more." };
    const dir = this.folder();
    const pick = (m) => Object.fromEntries(DETAILS.map((k) => [k, String((m && m[k]) || "")]));
    for (const name of files.filter((n) => /\.json$/i.test(n)).sort((a, b) => a.length - b.length)) {
      try {
        const m = JSON.parse(await fs.promises.readFile(path.join(dir, name), "utf8")).metadata;
        if (m && typeof m === "object") return { ok: true, details: pick(m) };
      } catch {
        // (not a capture's JSON)
      }
    }
    for (const name of files.filter((n) => /\.mcap$/i.test(n))) {
      try {
        const st = await fs.promises.stat(path.join(dir, name));
        if (st.size > EDIT_MCAP_MAX) continue;
        const m = readMetadata(path.join(dir, name), "hand_tracker");
        if (m) return { ok: true, details: pick(m) };
      } catch {
        // (unreadable: none from it)
      }
    }
    return { ok: true, details: pick(null) };
  }

  // A take's details changed after recording: in its files (its JSON's metadata, its MCAP file's
  // "hand_tracker" record, a TRC file's own name inside it), then every file renamed to match
  // (take-names.js: its length and time kept). Not while it's being saved (busy: the computer is
  // in the middle of a step, or one of its files was written in the last few seconds).
  // -> { ok, id (its name now), message }
  edit(id, wanted, busy = false) {
    return this.inTurn(() => this.editNow(id, wanted, busy));
  }
  async editNow(id, wanted, busy = false) {
    const dir = this.folder();
    const files = await this.filesOf(id);
    if (!files.length) return { ok: false, message: "That take isn't there any more." };
    const d = Object.fromEntries(DETAILS.map((k) => [k, String((wanted && wanted[k]) || "")]));
    const next = TakeNames.renamed(id, d);
    if (!next) return { ok: false, message: "This take's name isn't one Hand Tracker gave it, so its details can't be changed here." };
    let all = [];
    try {
      all = await fs.promises.readdir(dir);
    } catch {
      return { ok: false, message: "The takes folder can't be read." };
    }
    const newest = Math.max(...(await Promise.all(files.map((n) => fs.promises.stat(path.join(dir, n)).then((s) => s.mtimeMs, () => 0)))));
    // (written just now by a change here, not a save: it can be changed again at once)
    const ours = newest <= (this.edited.get(id) || 0);
    // (its clips still being made into their .mkv and labelled copy, electron/label-layers.js: their labels waiting,
    // .labels-<n>.json naming the clip, or being made, .<clip>.part)
    let making = all.some((n) => n.startsWith(`.${id}`) && /\.(part|labels-lock)$/.test(n));
    for (const n of making ? [] : all.filter((x) => /^\.labels-[\w-]+\.json$/.test(x))) {
      try {
        const m = JSON.parse(await fs.promises.readFile(path.join(dir, n), "utf8"));
        if (m && typeof m.video === "string" && path.basename(m.video).startsWith(id)) making = true;
      } catch {
        // (gone meanwhile: made)
      }
    }
    if (busy || making || (!ours && Date.now() - newest < EDIT_QUIET_MS) || all.some((n) => n.startsWith(`.${id}`) && n.endsWith(".tmp"))) {
      return { ok: false, message: "It's still being saved: try again in a moment." };
    }
    const moves = files.map((n) => [n, next + n.slice(id.length)]);
    const taken = new Set(all);
    if (next !== id && moves.some(([, to]) => taken.has(to))) return { ok: false, message: "A take with those details and that time is there already." };
    try {
      for (const [from, to] of moves) {
        const file = path.join(dir, from);
        if (/\.json$/i.test(from)) {
          let data = null;
          try {
            data = JSON.parse(await fs.promises.readFile(file, "utf8"));
          } catch {
            data = null; // (not JSON Hand Tracker can read: renamed only)
          }
          if (data && data.metadata && typeof data.metadata === "object") {
            Object.assign(data.metadata, d);
            await writeInPlace(file, JSON.stringify(data, null, 2));
          }
        } else if (/\.mcap$/i.test(from)) {
          setMetadata(file, "hand_tracker", d);
        } else if (/\.trc$/i.test(from) && to !== from) {
          const text = await fs.promises.readFile(file, "utf8");
          const fixed = text.replace(/^(PathFileType\t4\t\(X\/Y\/Z\)\t).*$/m, (_, head) => head + to);
          if (fixed !== text) await writeInPlace(file, fixed);
        }
      }
    } catch (err) {
      return { ok: false, message: `Its details couldn't be changed: ${err.message}` };
    }
    const done = [];
    try {
      for (const [from, to] of moves) {
        if (from === to) continue;
        await fs.promises.rename(path.join(dir, from), path.join(dir, to));
        done.push([from, to]);
      }
    } catch (err) {
      // Put back as it was (its details inside are the new ones either way).
      for (const [from, to] of done.reverse()) await fs.promises.rename(path.join(dir, to), path.join(dir, from)).catch(() => {});
      return { ok: false, message: `Its files couldn't be renamed: ${err.message}` };
    }
    // (When its files were last written by a change here.)
    const at = Math.max(...(await Promise.all(moves.map(([, to]) => fs.promises.stat(path.join(dir, to)).then((s) => s.mtimeMs, () => 0)))));
    this.edited.delete(id);
    this.edited.set(next, at);
    if (this.edited.size > 50) this.edited.delete(this.edited.keys().next().value);
    return { ok: true, id: next, renamed: done.length, message: next === id ? "Its details are changed." : `Its details are changed, and it's now ${next}.` };
  }

  // Deletes the takes whose every file a page has, as it received them:
  // [{ id, files: [{ name, size, crc }] }]; each file's size and CRC32 must match the one here.
  // Not one that may still be being saved (busy: the computer is in the middle of a step, and its
  // files were written in the last few seconds), nor one changed while it was being checked.
  remove(wanted, busy = false) {
    return this.inTurn(() => this.removeNow(wanted, busy));
  }
  async removeNow(wanted, busy = false) {
    const all = new Map((await this.all()).map((t) => [t.id, t]));
    const deleted = [], refused = [];
    const written = (f) => fs.promises.stat(path.join(this.folder(), f.name)).then((s) => `${s.size} ${s.mtimeMs}`, () => "");
    for (const w of wanted) {
      const t = all.get(w.id);
      if (!t) {
        refused.push({ id: w.id, why: "It isn't there any more." });
        continue;
      }
      if (busy && Date.now() - t.at < EDIT_QUIET_MS) {
        refused.push({ id: w.id, why: "It's still being saved: try again in a moment." });
        continue;
      }
      const sent = new Map(w.files.map((f) => [f.name, f]));
      if (t.files.length !== sent.size || !t.files.every((f) => sent.has(f.name))) {
        refused.push({ id: w.id, why: "It has files this device didn't get: download it again." });
        continue;
      }
      let whole = true;
      const before = await Promise.all(t.files.map(written));
      for (const f of t.files) {
        const got = sent.get(f.name);
        if (got.size !== f.size || got.crc !== (await fileCrc(path.join(this.folder(), f.name)).catch(() => -1))) whole = false;
      }
      // (As they were when their check began: none written to meanwhile.)
      if (whole && (await Promise.all(t.files.map(written))).some((x, i) => !x || x !== before[i])) whole = false;
      if (!whole) {
        refused.push({ id: w.id, why: "Not every file arrived intact: download it again." });
        continue;
      }
      try {
        for (const f of t.files) await fs.promises.unlink(path.join(this.folder(), f.name));
        deleted.push(w.id);
      } catch (err) {
        refused.push({ id: w.id, why: err.message });
      }
    }
    const n = deleted.length;
    return { ok: !refused.length, deleted, refused, message: `Deleted ${n} take${n === 1 ? "" : "s"}${refused.length ? `; ${refused.length} not` : ""}.` };
  }
}
// A file written again: beside it first, then put in its place.
async function writeInPlace(file, text) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  await fs.promises.writeFile(tmp, text);
  await fs.promises.rename(tmp, file);
}

// A take whose details a page asks for, or changes: { id[, details] }.
function cleanTake(t) {
  if (!t || typeof t.id !== "string" || !t.id || t.id.length > 240 || /[/\\]/.test(t.id)) return null;
  return t.details === undefined ? { id: t.id } : { id: t.id, details: cleanDetails(t.details) || cleanDetails({}) };
}

// The takes a page asks to delete, with what it received of each file.
function cleanTakes(list) {
  if (!Array.isArray(list) || !list.length || list.length > 20) return null;
  const out = [];
  for (const t of list) {
    if (!t || typeof t.id !== "string" || !t.id || t.id.length > 240 || !Array.isArray(t.files) || !t.files.length || t.files.length > 24) return null;
    const files = [];
    for (const f of t.files) {
      if (!f || typeof f.name !== "string" || !TAKE_FILE.test(f.name) || !Number.isInteger(f.size) || f.size < 0 || !Number.isInteger(f.crc) || f.crc < 0 || f.crc > 0xffffffff) return null;
      files.push({ name: f.name, size: f.size, crc: f.crc });
    }
    out.push({ id: t.id, files });
  }
  return out;
}

function isTailscale(address) {
  const [p, q] = String(address || "").replace(/^::ffff:/, "").split(".").map(Number);
  return p === 100 && q >= 64 && q <= 127;
}
// A request that came in over Tailscale, from another device on it (needs no key).
const tailnetPeer = (localAddress, remoteAddress) => isTailscale(localAddress) && isTailscale(remoteAddress);

// This computer's hotspot (pi/hotspot-setup.sh makes it, on the Wi-Fi when that isn't on a
// network): its address while it's on, else null.
const HOTSPOT_ADDR = "10.42.0.1";
function hotspotAddress() {
  const on = Object.values(os.networkInterfaces()).some((list) => (list || []).some((a) => (a.family === "IPv4" || a.family === 4) && a.address === HOTSPOT_ADDR));
  return on ? HOTSPOT_ADDR : null;
}
// The same /24 (a phone on the hotspot, by the address it came from).
const sameNet = (a, b) => String(a).split(".").slice(0, 3).join(".") === String(b).split(".").slice(0, 3).join(".");

// This computer's Bluetooth network (pi/bluetooth-setup.sh makes it, for Android phones): its
// address. A phone on it gets in with the Bluetooth password (X-Bluetooth-Password), not the key.
const BLUETOOTH_ADDR = "10.43.0.1";
const BLUETOOTH_OK_MS = 10 * 60 * 1000; // a phone's password, once checked, for this long

// This computer's addresses a phone could use: the local network's first, then Tailscale's,
// which works from anywhere the phone has Tailscale on.
function addresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family !== "IPv4" && a.family !== 4) || a.internal || a.address.startsWith("169.254.")) continue;
      const [p, q] = a.address.split(".").map(Number);
      const local = p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168);
      if (!isTailscale(a.address) && !local) continue;
      const kind = a.address === HOTSPOT_ADDR ? "Hotspot" : a.address === BLUETOOTH_ADDR ? "Bluetooth" : isTailscale(a.address) ? "Tailscale" : /^(wl|wi-?fi|wlan)/i.test(name) ? "Wi-Fi" : "local network";
      out.push({ address: a.address, kind });
    }
  }
  const rank = { Hotspot: 1, Tailscale: 2 };
  return out.sort((a, b) => (rank[a.kind] || 0) - (rank[b.kind] || 0));
}
// The kinds of address a phone needs no code on.
const OPEN_KINDS = new Set(["Tailscale", "Hotspot"]);

// This computer's name on Tailscale ("pi.tailnet-name.ts.net"), from the tailscale command
// (null without it).
function tailscaleName() {
  return new Promise((resolve) => {
    execFile("tailscale", ["status", "--json"], { timeout: 4000, windowsHide: true, maxBuffer: 4 << 20 }, (err, out) => {
      try {
        resolve(err ? null : String(JSON.parse(out).Self.DNSName || "").replace(/\.$/, "") || null);
      } catch {
        resolve(null);
      }
    });
  });
}

const newKey = () => crypto.randomBytes(16).toString("base64url");

class RemoteRecordServer extends EventEmitter {
  constructor({ keyStore, page, host = os.hostname(), ask, onWantPreviews = () => {}, hotspot = hotspotAddress, wifi = null, takes = null, bluetoothPassword = null, imu = null, history = null, depth = null, model = null, signs = null }) {
    super();
    // Sign Reader's full translation done here for the user's other devices (the user, 2026-12-25: "Your computer does
    // it when it can be reached"): sign-host.js's SignHost, for /api/signs/...
    this.signs = signs;
    // 3D models built here for other devices (the user, 2026-12-02: phones, the website and other computers send their
    // pictures to this PC, "straight to this PC when it can be reached"): model() -> photogrammetry.js's builder
    // (COLMAP + OpenMVS), for /api/model/...; each build's progress and, once built, its model files, by its id.
    this.model = model;
    this.builds = new Map();
    // An OAK camera's depth pictures (by its id: depth(id, widest) -> { w, h, fx, fy, cx, cy, u, depth, colour,
    // colourW, colourH }), for GET /api/depth (3D Models' depth scan with a rig's camera, 2026-12-02).
    this.depth = depth;
    // The device settings page's graphs: history(span) -> { span, every, points } (room-history.js).
    this.history = history;
    // Motion sensors' readings sent to POST /api/imu (a phone's own, from the page; electron/imu-in.js):
    // (id, name, text) -> how many were understood.
    this.imu = imu;
    // Bluetooth: requests the link relays (bluetooth.js) carry this, known only in this app;
    // phones on the Bluetooth network give the password (bluetoothPassword(text) -> its check).
    this.relayToken = crypto.randomBytes(24).toString("hex");
    this.bluetoothPassword = bluetoothPassword;
    this.bluetoothOk = new Map(); // address -> until when its password holds
    this.takes = takes ? new Takes(takes) : null;
    this.hotspot = hotspot;
    this.wifi = wifi;
    this.keyStore = keyStore;
    this.page = page;
    this.host = host;
    this.ask = ask;
    this.onWantPreviews = onWantPreviews;
    // Full screen's lightness (judgeLight): 0 at first, and what was made and fetched since lightAt.
    this.light = 0;
    this.lightAt = Date.now();
    this.lightMade = this.lightServed = this.lightGood = this.lightSlow = 0;
    this.key = (keyStore && keyStore.load()) || null;
    this.server = null;
    this.port = null;
    this.state = {};
    this.previews = new Map(); // camera index -> { jpeg, at, seq }
    this.previewSeq = new Map(); // camera index -> its last picture's number
    this.focusFrom = new Map(); // camera index -> its first picture's number since full screen
    this.previewWaiters = new Set(); // requests waiting for a camera's next picture
    this.listening = { chunks: [], seq: 0, waiters: new Set(), wanted: false, until: 0, timer: null }; // the baby monitor's sound (listenChunk)
    this.videos = new Map(); // an OAK camera's id -> its H.264: { packets: [{ seq, u, key, data }], seq, at, bytes, overlays, wantUntil, waiters }
    this.watchingVideo = false; // a page is playing a camera's video
    this.videoWantKey = ""; // (the cameras whose video is wanted, as last told)
    this.wantUntil = 0;
    this.focus = null; // the camera a page is looking at full screen
    this.focusUntil = 0;
    this.lastSent = new Map(); // camera index -> when the picture last sent was made
    this.wanting = false;
    this.viewer = null; // { address, seen }
    this.timer = null;
    this.tsName = null;
  }

  // The page's addresses: over Tailscale by name (no key needed), then each address of this
  // computer (with the key, except Tailscale's).
  status() {
    const list = this.server ? addresses() : [];
    const urls = [];
    if (this.server && this.tsName && list.some((a) => a.kind === "Tailscale")) urls.push({ kind: "Tailscale", url: `http://${this.tsName}:${this.port}/`, keyed: false });
    for (const a of list) {
      const keyed = !OPEN_KINDS.has(a.kind);
      urls.push({ kind: a.kind, url: `http://${a.address}:${this.port}/${keyed ? `#k=${this.key}` : ""}`, keyed });
    }
    return {
      on: !!this.server,
      port: this.port,
      addresses: list,
      urls,
      viewer: this.viewer && Date.now() - this.viewer.seen < VIEWER_GONE_MS ? this.viewer : null,
    };
  }

  emitStatus() {
    this.emit("status", this.status());
  }

  // A take's details changed (from a page, or this computer's own screen): not while the main
  // window is in the middle of a step (saving a take, say). Every list of takes shown is told.
  async editTake(id, details) {
    const busy = !!(this.state && (this.state.pending || this.state.saving));
    const r = await this.takes.edit(id, details, busy);
    if (r.ok) this.emit("takes", { changed: id, id: r.id });
    return r;
  }

  // How to reach this computer straight over its local network: { addresses, port, key } (null
  // with none: on Tailscale only, say).
  directWay() {
    const list = addresses().filter((a) => a.kind === "Wi-Fi" || a.kind === "local network").map((a) => a.address);
    if (!list.length || !this.port) return null;
    this.ensureKey();
    return { addresses: list, port: this.port, key: this.key };
  }

  ensureKey() {
    if (this.key) return;
    this.key = newKey();
    if (this.keyStore) this.keyStore.save(this.key);
  }

  // A new key: pages opened with the old one stop working.
  newKey() {
    this.key = null;
    this.ensureKey();
    this.viewer = null;
    this.emitStatus();
    return this.status();
  }

  async start() {
    if (this.server) return this.status();
    this.ensureKey();
    let lastErr = null;
    for (let port = FIRST_PORT; port < FIRST_PORT + PORTS_TRIED; port++) {
      const server = http.createServer((req, res) => this.handle(req, res).catch((err) => this.send(res, 500, { error: err.message })));
      try {
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, "0.0.0.0", resolve);
        });
        this.server = server;
        this.port = port;
        break;
      } catch (err) {
        lastErr = err;
        server.close();
      }
    }
    if (!this.server) throw new Error(`No free port for the remote page (${lastErr && lastErr.code}).`);
    tailscaleName().then((name) => {
      this.tsName = name;
      if (name && this.server) this.emitStatus();
    });
    // Previews stop being made once no page has asked for one for a while; the viewer "goes".
    this.timer = setInterval(() => {
      if (this.focus !== null && Date.now() > this.focusUntil) this.setFocus(null);
      if (this.wanting && Date.now() > this.wantUntil) this.setWanting(false);
      if (this.watchingVideo && ![...this.videos.values()].some((v) => v.wantUntil > Date.now())) this.setWatchingVideo(false);
      this.tellVideoWant();
      if (this.viewer && Date.now() - this.viewer.seen > VIEWER_GONE_MS && !this.viewer.gone) {
        this.viewer.gone = true;
        this.emitStatus();
      }
    }, 1000);
    this.emitStatus();
    return this.status();
  }

  stop() {
    if (this.server) {
      this.server.close();
      this.server.closeAllConnections && this.server.closeAllConnections();
    }
    this.server = null;
    this.port = null;
    if (this.signs) this.signs.finish(); // (nobody's let in any more: what's being done for a device ends too)
    clearInterval(this.timer);
    this.timer = null;
    this.setWanting(false);
    this.setWatchingVideo(false);
    this.previews.clear();
    for (const v of this.videos.values()) for (const w of [...v.waiters]) w();
    this.videos.clear();
    this.tellVideoWant();
    this.viewer = null;
    this.focus = null; // (no page is looking at a camera full screen any more)
    this.focusUntil = 0;
    this.emitStatus();
    return this.status();
  }

  setState(state) {
    this.state = state && typeof state === "object" ? state : {};
  }

  // ---------- Home Assistant ----------
  // HTTP Basic auth (Home Assistant's MJPEG camera can't send X-Key): any username, this computer's key the password.
  basicOk(req) {
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(String(req.headers.authorization || ""));
    if (!m || !this.key) return false;
    const pass = Buffer.from(Buffer.from(m[1], "base64").toString("utf8").replace(/^[^:]*:/, ""));
    const key = Buffer.from(this.key);
    return pass.length === key.length && crypto.timingSafeEqual(pass, key);
  }
  // A file's signed link's token: only that file, with this computer's key now (a new key ends the links).
  haToken(name) {
    return crypto.createHmac("sha256", String(this.key || "")).update(`ha-file:${name}`).digest("hex").slice(0, 32);
  }
  haTokenOk(name, t) {
    if (!this.key || !/^[0-9a-f]{32}$/.test(t)) return false;
    return crypto.timingSafeEqual(Buffer.from(this.haToken(name)), Buffer.from(t));
  }
  // A file's signed link, by the address Home Assistant reaches this computer at: its Tailscale name, else its first
  // address on the network. -> "" while the server's off
  haLink(name) {
    if (!this.server || !name) return "";
    const st = this.status();
    const first = (st.urls || []).find((u) => u.kind === "Tailscale") || (st.urls || [])[0];
    if (!first) return "";
    const base = first.url.replace(/#.*$/, "").replace(/\/$/, "");
    return `${base}/api/ha/file?f=${encodeURIComponent(name)}&t=${this.haToken(name)}`;
  }

  // ---------- A 3D model built here for another device: COLMAP + OpenMVS (photogrammetry.js) ----------
  //   GET  /api/model/tools                              -> { ready, why, canGet, host, building }
  //   POST /api/model/start (JSON)                       -> { id } (one build at a time for other devices)
  //   POST /api/model/add?id= (a JPEG or PNG)            -> { n }: a picture, in the order filmed
  //   POST /api/model/depth?id=&n=&w=&h=&cw=&ch= (16-bit mm, little-endian) -> { ok }: an OAK camera's depth with
  //        picture n (w x h, covering the cw x ch picture: the model's real size)
  //   POST /api/model/build?id= (JSON)                   -> { ok }: built meanwhile
  //   GET  /api/model/state?id=                          -> { stage, progress, message, done, error, and once built:
  //        files: [{ name, size }], images, registered, seconds, upright, metresPerUnit, realPoints, realSpread }
  //   GET  /api/model/file?id=&name=&at=                 -> MODEL_FILE_PIECE bytes of a model file from at (its whole
  //        size in its type: "; size=")
  //   POST /api/model/cancel?id= | /api/model/finish?id= -> { ok }: stopped | forgotten (its folder deleted)
  // (Uploads only as application/octet-stream, the rest as JSON, and never from another website's page: as commands.)
  async modelApi(req, res, url) {
    if (!this.model) return this.send(res, 404, { error: "This computer doesn't build 3D models: Hand Tracker's computer app does." });
    const what = url.pathname.slice("/api/model/".length);
    if (!this.oursOnly(req, res, url, what === "add" || what === "depth")) return;
    let pg;
    try {
      pg = this.model();
    } catch (e) {
      return this.send(res, 503, { error: e.message || String(e) });
    }
    const now = Date.now();
    // (a finished build's model kept a while for its device; one whose device went quiet long ago forgotten)
    for (const [old, b] of this.builds) {
      if (now - b.at <= MODEL_KEEP_MS) continue;
      if (!b.done) pg.cancel(old);
      this.builds.delete(old);
      pg.finish(old);
    }
    if (what === "tools") {
      const t = pg.tools();
      // (a Mac without COLMAP and OpenMVS builds with Apple's Object Capture instead)
      return this.send(res, 200, { ready: !!(t.ready || t.apple), why: t.why || "", canGet: !!t.canGet, apple: !t.ready && !!t.apple, host: this.host, building: [...this.builds.values()].some((b) => !b.done) });
    }
    if (what === "start") {
      if ([...this.builds.values()].some((b) => !b.done)) return this.send(res, 409, { error: `${this.host} is building a model for another device now: try again once that's done.` });
      const t = pg.tools();
      if (!t.ready && !t.apple) return this.send(res, 409, { error: `${t.why || "COLMAP and OpenMVS aren't on that computer yet"}: build a model once in Hand Tracker on ${this.host} to get them.` });
      const id = pg.start();
      this.builds.set(id, { stage: "send", progress: 0, message: "Getting the pictures…", done: false, started: false, at: now, engine: t.ready ? "colmap" : "apple" });
      return this.send(res, 200, { id });
    }
    const id = String(url.searchParams.get("id") || "");
    const b = MODEL_ID.test(id) ? this.builds.get(id) : null;
    if (!b) return this.send(res, 404, { error: "That model isn't being built here (any more)." });
    b.at = now;
    if (what === "add" || what === "depth") {
      if (b.started || b.done) return this.send(res, 409, { error: "That model's pictures are all in already." });
      const bytes = await this.sent(req, res);
      if (!bytes) return;
      try {
        if (what === "add") {
          const png = bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50;
          if (!(png || (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8))) return this.send(res, 400, { error: "That isn't a JPEG or PNG picture." });
          const n = await pg.addImage(id, png ? "picture.png" : "picture.jpg", bytes);
          b.message = `Got ${n} pictures…`;
          return this.send(res, 200, { n });
        }
        const q = (k) => Number(url.searchParams.get(k));
        await pg.addDepth(id, q("n"), { w: q("w"), h: q("h"), colourW: q("cw"), colourH: q("ch") }, bytes);
        return this.send(res, 200, { ok: true });
      } catch (e) {
        return this.send(res, 400, { error: e.message || String(e) });
      }
    }
    if (what === "build") {
      if (b.started || b.done) return this.send(res, 409, { error: "That model is being built already." });
      Object.assign(b, { started: true, stage: "features", progress: 0.02, message: "Starting…" });
      pg.build(id, (p) => Object.assign(b, { stage: p.stage || b.stage, progress: Number.isFinite(p.progress) ? p.progress : b.progress, message: p.message || b.message }), { engine: b.engine }).then(
        (r) => {
          Object.assign(b, { done: true, stage: "done", progress: 1, message: "Built.", at: Date.now(), result: r });
          pg.finish(id);
        },
        (e) => {
          Object.assign(b, { done: true, stage: "error", error: e.message || String(e), at: Date.now() });
          pg.finish(id, { keepLog: true });
        },
      );
      return this.send(res, 200, { ok: true });
    }
    if (what === "state") {
      const r = b.result;
      return this.send(res, 200, { stage: b.stage, progress: b.progress, message: b.message, done: b.done, error: b.error || null,
        ...(r ? { files: r.files.map((f) => ({ name: f.name, size: f.data.length })), images: r.images, registered: r.registered, seconds: r.seconds, upright: !!r.upright,
          metresPerUnit: r.metresPerUnit || null, realPoints: r.realPoints || 0, realSpread: r.realSpread || null } : {}) });
    }
    if (what === "file") {
      const f = b.result && b.result.files.find((x) => x.name === url.searchParams.get("name"));
      if (!f) return this.send(res, 404, { error: "No such file." });
      const at = Math.max(0, Math.floor(Number(url.searchParams.get("at")) || 0));
      return this.send(res, 200, Buffer.from(f.data).subarray(at, at + MODEL_FILE_PIECE), `application/octet-stream; size=${f.data.length}`);
    }
    if (what === "cancel") {
      if (!b.done) {
        pg.cancel(id);
        if (!b.started) {
          Object.assign(b, { done: true, stage: "error", error: "Stopped." });
          pg.finish(id);
        }
      }
      return this.send(res, 200, { ok: true });
    }
    if (what === "finish") {
      if (!b.done) pg.cancel(id);
      this.builds.delete(id);
      pg.finish(id);
      return this.send(res, 200, { ok: true });
    }
    return this.send(res, 404, { error: "Not found" });
  }

  // Whether one of these requests is Hand Tracker's own (answered here if not): sent the way it should be, bytes as
  // application/octet-stream and the rest as JSON, and never from another website's page.
  oursOnly(req, res, url, binary) {
    const posted = req.method === "POST";
    if (posted !== MODEL_POST.test(url.pathname)) {
      this.send(res, 405, { error: "Not that way." });
      return false;
    }
    if (!posted) return true;
    const origin = req.headers.origin;
    const type = String(req.headers["content-type"] || "");
    if ((binary ? /^application\/octet-stream\b/i.test(type) : /^application\/json\b/i.test(type)) && (!origin || origin === `http://${req.headers.host}`)) return true;
    this.send(res, 403, { error: "Only Hand Tracker can do that." });
    return false;
  }
  // What a request sends (null: too much, and answered).
  async sent(req, res) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MODEL_UPLOAD_MAX) {
        this.send(res, 413, { error: "Too big." });
        return null;
      }
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  // ---------- A video's signs translated here for another device: Sign Reader's full translation (sign-host.js) ----------
  //   GET  /api/signs/tools                 -> { host, ready (its files are here), slow (a small computer), busy, cores }
  //   POST /api/signs/start (JSON: by)      -> { id } (one at a time; by: whose, so that it can be asked again)
  //   POST /api/signs/add?id=               -> { got }: the next pictures' face and hands, cut out there (sign-remote.js)
  //   POST /api/signs/read?id= (JSON: first, parts) -> { ok }: these sentences written, in turn
  //   GET  /api/signs/state?id=             -> { ready, getting, got, sentences: [{ text, sure }], error }
  //   POST /api/signs/finish?id=            -> { ok }: let go of
  async signsApi(req, res, url) {
    if (!this.signs) return this.send(res, 404, { error: "This computer doesn't translate signs: Hand Tracker's and Sign Reader's computer apps do." });
    const what = url.pathname.slice("/api/signs/".length), id = String(url.searchParams.get("id") || "");
    if (!this.oursOnly(req, res, url, what === "add")) return;
    try {
      const body = req.method === "POST" ? await this.sent(req, res) : null;
      if (req.method === "POST" && !body) return;
      if (what === "tools") return this.send(res, 200, { host: this.host, ...(await this.signs.tools()) });
      if (what === "start") return this.send(res, 200, await this.signs.start(String(JSON.parse(body.toString("utf8") || "{}").by || "").slice(0, 40)));
      if (what === "finish") {
        this.signs.finish(id);
        return this.send(res, 200, { ok: true });
      }
      if (what !== "add" && what !== "read" && what !== "state") return this.send(res, 404, { error: "Not found" });
      let data = null;
      if (what === "add") data = { bytes: new Uint8Array(body) };
      if (what === "read") {
        const { first, parts } = JSON.parse(body.toString("utf8") || "{}");
        const whole = (v) => Number.isInteger(v) && v >= 0 && v < 1e7;
        if (!whole(first) || !Array.isArray(parts) || !parts.length || !parts.every((p) => Array.isArray(p) && p.length === 2 && p.every(whole) && p[1] > p[0])) return this.send(res, 400, { error: "Which sentences?" });
        data = { first, parts };
      }
      return this.send(res, 200, await this.signs.ask(id, what, data));
    } catch (e) {
      return this.send(res, e.status || 500, { error: e.message || String(e) });
    }
  }

  // A whole file (a video can be asked for a part at a time: Range), its type by its name.
  sendFile(req, res, file) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return this.send(res, 404, { error: "No such file." });
    }
    if (!st.isFile()) return this.send(res, 404, { error: "No such file." });
    const ext = path.extname(file).toLowerCase();
    const type = { ".mp4": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".jpg": "image/jpeg", ".wav": "audio/wav" }[ext] || "application/octet-stream";
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
    let start = 0, end = st.size - 1;
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        end = range[2] ? Math.min(st.size - 1, Number(range[2])) : st.size - 1;
      } else {
        start = Math.max(0, st.size - Number(range[2])); // (a suffix: its last n bytes)
        end = st.size - 1;
      }
      if (start > end || start >= st.size) {
        res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
        return res.end();
      }
    }
    const partial = !!range && (start > 0 || end < st.size - 1);
    res.writeHead(partial ? 206 : 200, {
      "Content-Type": type, "Content-Length": end - start + 1, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      ...(partial ? { "Content-Range": `bytes ${start}-${end}/${st.size}` } : {}),
    });
    if (this.takes) this.takes.read(path.basename(file));
    fs.createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
  }
  // A camera for Home Assistant: one picture, or its pictures as they come (MJPEG). Previews are made while it's
  // watched, as for a page; &full=1 asks for the bigger one (that camera full screen).
  async haCamera(req, res, url) {
    const i = Number(url.searchParams.get("i") || 0);
    if (!Number.isInteger(i) || i < 0 || i >= 16) return this.send(res, 400, { error: "Which camera? (i=0 for the first)" });
    const full = url.searchParams.get("full") === "1";
    const want = () => {
      this.wantUntil = Date.now() + PREVIEW_WANTED_MS;
      if (full) {
        this.focusUntil = Date.now() + FOCUS_MS;
        this.setFocus(i);
      }
      this.setWanting(true);
    };
    if (url.pathname === "/api/ha/still") {
      want();
      await this.nextPreview(i, (p) => p && Date.now() - p.at < PREVIEW_STALE_MS, 3000);
      const p = this.previews.get(i);
      if (!p || Date.now() - p.at > PREVIEW_STALE_MS) return this.send(res, 503, { error: "That camera isn't running." });
      return this.send(res, 200, p.jpeg, "image/jpeg");
    }
    res.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=frame", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    let open = true, last = 0;
    res.on("close", () => (open = false));
    while (open) {
      want();
      await this.nextPreview(i, (p) => p && p.seq > last, 2000);
      const p = this.previews.get(i);
      if (!open || !p || p.seq <= last) continue;
      last = p.seq;
      res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${p.jpeg.length}\r\n\r\n`);
      res.write(p.jpeg);
      res.write("\r\n");
    }
  }

  // ---------- the baby monitor's sound, live (baby-monitor.js: 16 kHz mono 16-bit PCM) ----------
  // A tenth of a second of it, from the page while someone listens: the last LISTEN_KEEP kept, each numbered; a page
  // waiting for it is answered. Wanted while a page has asked in the last LISTEN_WANTED_MS ("want-listen" events).
  listenChunk(data) {
    if (!data || !data.length || data.length > 64000) return;
    const l = this.listening;
    l.chunks.push({ seq: ++l.seq, data: Buffer.from(data) });
    while (l.chunks.length > LISTEN_KEEP) l.chunks.shift();
    for (const check of [...l.waiters]) check();
  }
  listenWanted() {
    const l = this.listening;
    l.until = Date.now() + LISTEN_WANTED_MS;
    if (!l.wanted) {
      l.wanted = true;
      this.emit("want-listen", true);
    }
    clearTimeout(l.timer);
    l.timer = setTimeout(() => {
      l.wanted = false;
      this.emit("want-listen", false);
    }, LISTEN_WANTED_MS);
  }
  // The sound after chunk number after (none: the last half second), waiting up to ms for some.
  async listenAfter(after, ms) {
    const l = this.listening;
    const newer = () => l.chunks.filter((c) => c.seq > after);
    if (!newer().length) {
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          l.waiters.delete(check);
          resolve();
        };
        const check = () => newer().length && done();
        const timer = setTimeout(done, ms);
        l.waiters.add(check);
      });
    }
    const got = Number.isInteger(after) && after >= 0 ? newer() : l.chunks.slice(-5);
    return got.length ? { seq: got[got.length - 1].seq, data: Buffer.concat(got.map((c) => c.data)) } : null;
  }

  setPreview(i, jpeg) {
    if (!(Number.isInteger(i) && i >= 0 && i < 16 && jpeg && jpeg.length)) return;
    const seq = (this.previewSeq.get(i) || 0) + 1;
    this.previewSeq.set(i, seq);
    this.previews.set(i, { jpeg: Buffer.from(jpeg), at: Date.now(), seq });
    for (const check of [...this.previewWaiters]) check();
    if (i === this.focus) {
      this.lightMade++;
      this.judgeLight();
    }
  }

  // ---------- an OAK camera's own H.264 (oak_bridge.py --h264) ----------
  // One picture of it, as the camera's helper sent it: kept with the rest of its group (since its last
  // keyframe) and the group before, up to VIDEO_KEEP; a page waiting for it is answered.
  setVideo(source, { u, key } = {}, data) {
    if (!(typeof source === "string" && source && data && data.length)) return;
    let v = this.videos.get(source);
    if (!v) {
      v = { packets: [], seq: 0, at: 0, bytes: 0, overlays: [], wantUntil: 0, waiters: new Set() };
      this.videos.set(source, v);
    }
    const packet = { seq: ++v.seq, u: Number.isFinite(u) ? u : Date.now(), key: !!key, data: Buffer.from(data) };
    if (packet.key) {
      // (a new group: the one before it stays, for a page part way through; any older goes)
      const keys = v.packets.filter((p) => p.key);
      if (keys.length >= 2) v.packets = v.packets.slice(v.packets.indexOf(keys[keys.length - 1]));
    } else if (!v.packets.length) {
      return; // (no group started yet: nothing can be played from it)
    }
    v.packets.push(packet);
    v.bytes = v.packets.reduce((n, p) => n + p.data.length, 0);
    while (v.bytes > VIDEO_KEEP && v.packets.length > 1) {
      // (too big: from the next keyframe on, else the oldest pictures go)
      const next = v.packets.findIndex((p, k) => k > 0 && p.key);
      const cut = next > 0 ? next : 1;
      v.bytes -= v.packets.slice(0, cut).reduce((n, p) => n + p.data.length, 0);
      v.packets = v.packets.slice(cut);
    }
    v.at = Date.now();
    for (const w of [...v.waiters]) w();
  }

  // A frame's hands and objects (the helper's own: hands' points 0-1 of its picture, their side and
  // gesture; objects' boxes), kept while a page plays that camera's video, to be drawn over it.
  setOverlay(source, frame) {
    const v = this.videos.get(source);
    if (!v || v.wantUntil < Date.now() || !frame || typeof frame !== "object") return;
    const round = (x) => Math.round(Number(x) * 10000) / 10000;
    const hands = (Array.isArray(frame.hands) ? frame.hands : []).slice(0, 4).filter((h) => h && Array.isArray(h.lm)).map((h) => ({
      lm: h.lm.slice(0, 21).map((p) => [round(p[0]), round(p[1])]),
      label: h.label === "Left" || h.label === "Right" ? h.label : "",
      gesture: typeof h.gesture === "string" ? h.gesture.slice(0, 40) : null,
    }));
    const objects = (Array.isArray(frame.objects) ? frame.objects : []).slice(0, 20).filter((o) => o && Array.isArray(o.box) && o.box.length === 4).map((o) => ({
      label: String(o.label || "").slice(0, 40), score: round(o.score || 0), box: o.box.map(round),
    }));
    v.overlays.push({ u: Number.isFinite(frame.u) ? frame.u : Date.now(), w: frame.w, h: frame.h, hands, objects });
    if (v.overlays.length > OVERLAYS_KEPT) v.overlays.splice(0, v.overlays.length - OVERLAYS_KEPT);
  }

  // Whether a page is playing that camera's video (its frames' hands and objects are wanted).
  videoWatched(source) {
    const v = this.videos.get(source);
    return !!v && v.wantUntil > Date.now();
  }

  setWatchingVideo(on) {
    if (this.watchingVideo === on) return;
    this.watchingVideo = on;
    this.emit("video-watch", on);
  }

  // The cameras whose video a page asked for lately: told when that changes (a webcam's is made only then).
  tellVideoWant() {
    const now = Date.now();
    const list = [...this.videos].filter(([, v]) => v.wantUntil > now).map(([source]) => source).sort();
    const key = list.join("\n");
    if (key === this.videoWantKey) return;
    this.videoWantKey = key;
    this.emit("video-want", list);
  }

  // Camera i's video source (its videoId, from the state) and whether it's made only once asked for.
  videoSource(i) {
    const c = Number.isInteger(i) ? ((this.state && this.state.cameras) || [])[i] : null;
    return c && typeof c.videoId === "string" && c.videoId ? { source: c.videoId, onDemand: c.videoOnDemand === true } : null;
  }

  // Camera i's video, if a picture of it came lately.
  videoOf(i) {
    const src = this.videoSource(i);
    const v = src ? this.videos.get(src.source) : null;
    return v && v.packets.length && Date.now() - v.at < VIDEO_FRESH_MS ? v : null;
  }

  // Where a page that has had picture number after goes on: the next one, unless it's gone or the page
  // is too far behind (then from the last keyframe). -> an index of v.packets (its length: none yet).
  videoFrom(v, after) {
    const last = v.packets[v.packets.length - 1];
    if (!last || after >= last.seq) return v.packets.length;
    const lastKey = v.packets.map((p) => p.key).lastIndexOf(true);
    const next = v.packets.findIndex((p) => p.seq === after + 1);
    if (after > 0 && next >= 0 && !(v.packets.length - next > VIDEO_BEHIND && lastKey > next)) return next;
    return lastKey >= 0 ? lastKey : v.packets.length;
  }

  // Until camera's video has a picture after number after, or ms have gone.
  nextVideo(v, after, ms) {
    if (this.videoFrom(v, after) < v.packets.length) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        v.waiters.delete(check);
        resolve();
      };
      const check = () => this.videoFrom(v, after) < v.packets.length && done();
      const timer = setTimeout(done, ms);
      v.waiters.add(check);
    });
  }

  // Full screen's pictures lighter (light 1, 2: smaller and more squeezed) while they're fetched
  // far less often than they're made (a slow link: Tailscale on a phone, say), judged every 2 s:
  // after SLOW_TIMES slow looks in a row (a dip of a second or two isn't one), and after
  // GOOD_TIMES of keeping up, heavier again, to see if they still come as fast.
  judgeLight() {
    const now = Date.now(), s = (now - this.lightAt) / 1000;
    if (s < 2) return;
    const made = this.lightMade / s, served = this.lightServed / s;
    this.lightAt = now;
    this.lightMade = this.lightServed = 0;
    if (made < 8) return; // (too few made to tell: the computer busy)
    let light = this.light;
    const SLOW_TIMES = 3, GOOD_TIMES = 5;
    if (served < 0.7 * made) {
      this.lightGood = 0;
      if (++this.lightSlow >= SLOW_TIMES && light < 2) {
        this.lightSlow = 0;
        light++;
      }
    } else {
      this.lightSlow = 0;
      if (served >= 0.9 * made && ++this.lightGood >= GOOD_TIMES && light > 0) {
        this.lightGood = 0;
        light--;
      }
    }
    if (light === this.light) return;
    this.light = light;
    if (this.wanting) this.onWantPreviews({ on: true, focus: this.focus, light });
  }

  // Until camera i's preview is one that's wanted (wanted(preview) -> true), or ms have gone.
  nextPreview(i, wanted, ms) {
    if (wanted(this.previews.get(i))) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.previewWaiters.delete(check);
        resolve();
      };
      const check = () => wanted(this.previews.get(i)) && done();
      const timer = setTimeout(done, ms);
      this.previewWaiters.add(check);
    });
  }

  setFocus(i) {
    if (this.focus === i) return;
    this.focus = i;
    // Newly full screen: its next picture is the bigger one (not the small one already here).
    if (i !== null) {
      this.lastSent.set(i, Date.now());
      this.focusFrom.set(i, (this.previewSeq.get(i) || 0) + 1);
    }
    this.lightAt = Date.now();
    this.lightMade = this.lightServed = this.lightGood = this.lightSlow = 0;
    if (this.wanting) this.onWantPreviews({ on: true, focus: i, light: this.light });
  }

  setWanting(on) {
    if (this.wanting === on) return;
    this.wanting = on;
    this.onWantPreviews({ on, focus: on ? this.focus : null, light: this.light });
  }

  // The names this computer goes by: its addresses, its name, and its Tailscale name.
  ownHost(req) {
    const host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    if (!host) return false;
    const names = new Set(["localhost", os.hostname().toLowerCase(), `${os.hostname().toLowerCase()}.local`]);
    for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) names.add(String(a.address).toLowerCase());
    if (this.tsName) {
      names.add(this.tsName.toLowerCase());
      names.add(this.tsName.toLowerCase().split(".")[0]);
    }
    return names.has(host);
  }

  // Over Tailscale, or on this computer's own hotspot: trusted without the key (addressed to
  // this computer by its own name or address). On the hotspot: to its address, from a phone on it.
  // Over Bluetooth too: relayed by the link (which checked the password), or from a phone on the
  // Bluetooth network that gives the password.
  trusted(req) {
    const local = String(req.socket.localAddress || "").replace(/^::ffff:/, "");
    const remote = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    const hotspot = this.hotspot();
    return (tailnetPeer(req.socket.localAddress, req.socket.remoteAddress) || (!!hotspot && local === hotspot && sameNet(remote, hotspot)) ||
      this.relayed(req) || this.bluetoothPeer(req, local, remote)) && this.ownHost(req);
  }

  // A request the Bluetooth link relayed (from this computer itself, with its token).
  relayed(req) {
    const remote = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    if (remote !== "127.0.0.1" && remote !== "::1") return false;
    const given = Buffer.from(String(req.headers["x-ht-relay"] || ""));
    const token = Buffer.from(this.relayToken);
    return given.length === token.length && crypto.timingSafeEqual(given, token);
  }

  // A phone on this computer's Bluetooth network, with the Bluetooth password (checked once in a while).
  bluetoothPeer(req, local, remote) {
    if (!this.bluetoothPassword || local !== BLUETOOTH_ADDR || !sameNet(remote, BLUETOOTH_ADDR)) return false;
    const given = String(req.headers["x-bluetooth-password"] || "");
    const ok = this.bluetoothOk.get(remote);
    if (ok && ok.until > Date.now() && ok.password === given) return true;
    if (!given || !this.bluetoothPassword(given)) return false;
    this.bluetoothOk.set(remote, { password: given, until: Date.now() + BLUETOOTH_OK_MS });
    return true;
  }

  // One request from the Bluetooth link, to this server (as a phone's would be): -> { status, type, body }.
  relay({ method, path: where, body, peer }) {
    if (!this.server) return Promise.resolve({ status: 503, type: "application/json", body: Buffer.from('{"error":"Remote recording is off."}') });
    return new Promise((resolve, reject) => {
      const data = body ? Buffer.from(body) : null;
      const req = http.request({
        host: "127.0.0.1", port: this.port, path: where, method,
        headers: { Host: "localhost", "X-HT-Relay": this.relayToken, "X-HT-Peer": String(peer || "").slice(-17), ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) },
      }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"] || "", body: Buffer.concat(chunks) }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.setTimeout(60000, () => req.destroy(new Error("No answer")));
      if (data) req.write(data);
      req.end();
    });
  }

  authorized(req) {
    if (this.trusted(req)) return true;
    const given = Buffer.from(String(req.headers["x-key"] || ""));
    const key = Buffer.from(this.key || "");
    return key.length > 0 && given.length === key.length && crypto.timingSafeEqual(given, key);
  }

  send(res, code, body, type = "application/json; charset=utf-8") {
    if (res.headersSent) return;
    const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    res.writeHead(code, {
      "Content-Type": type,
      "Content-Length": data.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    res.end(data);
  }

  async handle(req, res) {
    const url = new URL(req.url, "http://remote");
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      // The page itself holds nothing: it shows anything only with the key.
      res.setHeader("Content-Security-Policy", PAGE_CSP);
      return this.send(res, 200, this.page("html"), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && url.pathname === "/remote-client.js") return this.send(res, 200, this.page("js"), "text/javascript; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/bt-link-client.js") return this.send(res, 200, this.page("bt"), "text/javascript; charset=utf-8");
    // (full screen and picture-in-picture for a camera: screen-modes.js)
    if (req.method === "GET" && url.pathname === "/screen-modes.js") return this.send(res, 200, this.page("screen"), "text/javascript; charset=utf-8");
    // (a camera's picture zoomed, on that screen only: view-zoom.js)
    if (req.method === "GET" && url.pathname === "/view-zoom.js") return this.send(res, 200, this.page("zoom"), "text/javascript; charset=utf-8");
    // (its look: theme.css and appearance.js, Appearance in the page's settings; 2026-11-28)
    if (req.method === "GET" && url.pathname === "/theme.css") return this.send(res, 200, this.page("theme"), "text/css; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/appearance.js") return this.send(res, 200, this.page("look"), "text/javascript; charset=utf-8");
    // (the plant namer's look, a beta: plant-namer-ui.js; the naming is done here, plantName below)
    if (req.method === "GET" && url.pathname === "/plant-namer-ui.js") return this.send(res, 200, this.page("namer"), "text/javascript; charset=utf-8");
    // (a camera in XR glasses: glasses.js, glasses-view.js; 2026-12-24)
    if (req.method === "GET" && url.pathname === "/glasses.js") return this.send(res, 200, this.page("glasses"), "text/javascript; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/glasses-view.js") return this.send(res, 200, this.page("glasses-view"), "text/javascript; charset=utf-8");
    if (!url.pathname.startsWith("/api/")) return this.send(res, 404, { error: "Not found" });
    // ---------- Home Assistant (the user, 2026-11-26: "make the video be able to be linked to home assistant") ----------
    // An alert's photo or clip by the signed link sent to Home Assistant's webhook with it (haLink): that file only.
    if (req.method === "GET" && url.pathname === "/api/ha/file") {
      const f = String(url.searchParams.get("f") || ""), t = String(url.searchParams.get("t") || "");
      if (!this.takes || !TAKE_FILE.test(f) || !this.haTokenOk(f, t)) return this.send(res, 403, { error: "That link isn't one this computer made." });
      // (a clip whose labels were made a layer of their own since: its labelled copy, electron/label-layers.js)
      let file = path.join(this.takes.folder(), f);
      const labelled = path.join(this.takes.folder(), f.replace(/\.mp4$/i, " (labels).mp4"));
      if (!fs.existsSync(file) && /\.mp4$/i.test(f) && fs.existsSync(labelled)) file = labelled;
      return this.sendFile(req, res, file);
    }
    // Each camera as Home Assistant's MJPEG camera: its live picture (/api/ha/mjpeg?i=N, as its previews are made) and
    // one picture (/api/ha/still?i=N); where it isn't trusted (Tailscale), any username and this computer's key as the
    // password.
    if (req.method === "GET" && (url.pathname === "/api/ha/mjpeg" || url.pathname === "/api/ha/still")) {
      if (!this.authorized(req) && !this.basicOk(req)) {
        res.setHeader("WWW-Authenticate", 'Basic realm="Hand Tracker"');
        return this.send(res, 401, { error: "This computer's key is the password." });
      }
      return this.haCamera(req, res, url);
    }
    if (!this.authorized(req)) return this.send(res, 401, { error: "This page's key isn't the one Hand Tracker shows now." });
    const address = this.relayed(req) ? "Bluetooth" : String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    const wasGone = !this.viewer || this.viewer.gone || this.viewer.address !== address;
    this.viewer = { address, seen: Date.now() };
    if (wasGone) this.emitStatus();

    // Changing this computer's Wi-Fi: only for phones on its hotspot or over Tailscale.
    const wifiHere = !!(this.wifi && this.wifi.available() && this.trusted(req));
    if (req.method === "GET" && url.pathname === "/api/state") {
      // Over Tailscale: this computer's own addresses on its local network, and its key, so the
      // phone app can come straight over that network when it's on the same one (Tailscale on a
      // phone carries far less: about 0.8 MB/s where the same Wi-Fi carries 2).
      const direct = !this.relayed(req) && tailnetPeer(req.socket.localAddress, req.socket.remoteAddress) ? this.directWay() : null;
      // (tailnet: its own Tailscale address, so a phone that reached it by name can find it again where the
      // name can't be looked up: on mobile data without Tailscale's DNS)
      const tailnet = (addresses().find((a) => a.kind === "Tailscale") || {}).address || null;
      // (Each camera whose H.264 is coming, or would be made once asked for (a webcam with its switch on):
      // stream "h264", for full screen. Its videoId stays here.)
      const cameras = Array.isArray(this.state.cameras) ? this.state.cameras.map((c, i) => {
        if (!c || typeof c !== "object" || !("videoId" in c || "depthId" in c)) return c;
        const { videoId, videoOnDemand, depthId, ...rest } = c; // (which camera's video and depth: kept here)
        return this.videoOf(i) || videoOnDemand === true ? { ...rest, stream: "h264" } : rest;
      }) : this.state.cameras;
      // (Sentry's alerts' videos shown to a page, and the baby monitor's: it may play one next, so each counts as read
      // now, Takes.readLately)
      const sentryEvents = this.state.sentry && Array.isArray(this.state.sentry.events) ? this.state.sentry.events : [];
      if (this.takes) for (const e of sentryEvents) if (e && typeof e.video === "string") this.takes.read(e.video);
      const babyEvents = this.state.baby && Array.isArray(this.state.baby.events) ? this.state.baby.events : [];
      if (this.takes) for (const e of babyEvents) for (const v of (e && e.videos) || []) if (typeof v === "string") this.takes.read(v);
      // (ha: its cameras can be Home Assistant's MJPEG cameras, /api/ha/mjpeg)
      return this.send(res, 200, { ...this.state, ...(cameras ? { cameras } : {}), host: this.host, ha: true, wifi: wifiHere ? { allowed: true, ...this.wifi.status() } : null, ...(direct ? { direct } : {}), ...(tailnet ? { tailnet } : {}) });
    }
    // A week of CPU, GPU, memory and space readings (room-history.js), for the device settings page's graphs.
    if (req.method === "GET" && url.pathname === "/api/history") {
      if (!this.history) return this.send(res, 404, { error: "No history here." });
      // (after: only the readings since then, ms, for a page that has the rest: the 1 h graph, every second)
      return this.send(res, 200, this.history(String(url.searchParams.get("span") || "1h"), Number(url.searchParams.get("after")) || 0));
    }
    if (req.method === "GET" && url.pathname === "/api/wifi") {
      if (!wifiHere) return this.send(res, 403, { error: "The Wi-Fi can be changed only from this computer's hotspot or over Tailscale." });
      return this.send(res, 200, await this.wifi.list());
    }
    // The takes saved here: listed, and downloaded a slice at a time.
    if (req.method === "GET" && url.pathname === "/api/takes") {
      if (!this.takes) return this.send(res, 404, { error: "No takes here." });
      return this.send(res, 200, await this.takes.list());
    }
    if (req.method === "GET" && url.pathname === "/api/take") {
      const data = this.takes && (await this.takes.slice(String(url.searchParams.get("f") || ""), Number(url.searchParams.get("at") || 0)));
      if (!data) return this.send(res, 404, { error: "No such file." });
      return this.send(res, 200, data, "application/octet-stream");
    }
    // The baby monitor's sound, live (baby-monitor.js, while its Listen live is on): what came after &after= (a
    // number), waiting a moment for it; 16 kHz mono 16-bit PCM, its last number in the type (as previews' are).
    if (req.method === "GET" && url.pathname === "/api/listen") {
      const baby = this.state && this.state.baby;
      if (!baby || !baby.armed || !baby.listen) return this.send(res, 409, { error: "The baby monitor isn't listening live." });
      this.listenWanted();
      const after = url.searchParams.has("after") ? Number(url.searchParams.get("after")) : -1;
      const got = await this.listenAfter(Number.isInteger(after) ? after : -1, LISTEN_WAIT_MS);
      if (!got) return this.send(res, 204, "");
      return this.send(res, 200, got.data, `application/octet-stream; seq=${got.seq}; rate=16000`);
    }
    // Camera i's next depth picture, lined up with its colour picture (an OAK camera's, measuring depth): 404 for
    // others, 503 if it doesn't send one.
    if (req.method === "GET" && url.pathname === "/api/depth") {
      const i = Number(url.searchParams.get("i")), widest = Math.max(32, Math.min(1280, Number(url.searchParams.get("widest")) || 640));
      // (an OAK camera's by its video's id; a Kinect's by its depthId: "kinect:<its id>")
      const cam = Number.isInteger(i) ? ((this.state && this.state.cameras) || [])[i] : null;
      const source = cam && typeof cam.depthId === "string" && cam.depthId ? cam.depthId : cam && cam.oak && typeof cam.videoId === "string" ? cam.videoId : null;
      if (!source || !this.depth) return this.send(res, 404, { error: "That camera doesn't measure depth here (an OAK-D's or a Kinect's does)." });
      let d;
      try {
        d = await this.depth(source, widest);
      } catch (e) {
        return this.send(res, /isn't running|no such|not an OAK/i.test(e.message || "") ? 404 : 503, { error: e.message || String(e) });
      }
      const depth = Buffer.isBuffer(d.depth) ? d.depth : Buffer.from(d.depth.buffer, d.depth.byteOffset, d.depth.byteLength);
      const colour = d.colour ? Buffer.from(d.colour) : Buffer.alloc(0);
      const head = Buffer.from(JSON.stringify({ w: d.w, h: d.h, fx: d.fx, fy: d.fy, cx: d.cx, cy: d.cy, u: d.u, colourW: d.colourW || null, colourH: d.colourH || null, depthBytes: depth.length }));
      const len = Buffer.alloc(4);
      len.writeUInt32LE(head.length, 0);
      return this.send(res, 200, Buffer.concat([len, head, depth, colour]), "application/octet-stream");
    }
    if (url.pathname.startsWith("/api/model/")) return this.modelApi(req, res, url);
    if (url.pathname.startsWith("/api/signs/")) return this.signsApi(req, res, url);
    if (req.method === "GET" && url.pathname === "/api/preview") {
      const i = Number(url.searchParams.get("i"));
      this.wantUntil = Date.now() + PREVIEW_WANTED_MS;
      // Full screen: that camera only, bigger. Each request waits for that camera's next picture
      // (so a page asks again as soon as it has one, and gets each picture once).
      const full = url.searchParams.get("full") === "1" && Number.isInteger(i) && i >= 0 && i < 16;
      if (full) {
        this.focusUntil = Date.now() + FOCUS_MS;
        this.setFocus(i);
      }
      this.setWanting(true);
      // The next picture after the one numbered &after= (full screen: a bigger one), else after
      // the one last sent to any page. None by then (the computer busy, say): nothing, rather than
      // one that page has had (it asks again).
      const after = Number(url.searchParams.get("after"));
      if (url.searchParams.has("after") && Number.isInteger(after) && after >= 0) {
        const from = full ? Math.max(after + 1, this.focusFrom.get(i) || 0) : after + 1;
        const wanted = (p) => p && p.seq >= from;
        await this.nextPreview(i, wanted, NEXT_WAIT_MS);
        if (!wanted(this.previews.get(i))) return this.send(res, 204, "");
      } else {
        const since = this.lastSent.get(i) || 0;
        await this.nextPreview(i, (p) => p && p.at > since, NEXT_WAIT_MS);
        if (this.previews.get(i)) this.lastSent.set(i, this.previews.get(i).at);
      }
      const p = this.previews.get(i);
      if (!p || Date.now() - p.at > PREVIEW_STALE_MS) return this.send(res, 204, "");
      if (full && i === this.focus) this.lightServed++;
      return this.send(res, 200, p.jpeg, `image/jpeg; seq=${p.seq}`);
    }
    // Full screen as video: camera i's own H.264 after picture number &after= (videoRecords), waiting for
    // one up to NEXT_WAIT_MS (none: 204). Not coming (not an OAK camera, its helper without it, or it
    // stopped): 404, and the page shows its pictures instead.
    if (req.method === "GET" && url.pathname === "/api/video") {
      const i = Number(url.searchParams.get("i")), after = Number(url.searchParams.get("after"));
      const src = this.videoSource(i);
      let v = this.videoOf(i);
      let wait = NEXT_WAIT_MS;
      if (!v && src && src.onDemand && Number.isInteger(after) && after >= 0) {
        // (a webcam's: made from now on, while it's asked for; its first picture, a keyframe, waited for)
        v = this.videos.get(src.source);
        if (!v) {
          v = { packets: [], seq: 0, at: 0, bytes: 0, overlays: [], wantUntil: 0, waiters: new Set() };
          this.videos.set(src.source, v);
        }
        wait = VIDEO_START_MS;
      }
      if (!v || !Number.isInteger(after) || after < 0) return this.send(res, 404, { error: "No video from that camera: its pictures are shown instead." });
      v.wantUntil = Date.now() + VIDEO_WANTED_MS;
      this.setWatchingVideo(true);
      this.tellVideoWant();
      await this.nextVideo(v, after, wait);
      if (!v.packets.length) return this.send(res, 404, { error: "That camera's video didn't start: its pictures are shown instead." });
      const from = this.videoFrom(v, after);
      if (from >= v.packets.length) return this.send(res, 204, "");
      const list = [];
      let bytes = 0;
      for (const p of v.packets.slice(from)) {
        if (list.length && (list.length >= VIDEO_MOST_PICTURES || bytes + p.data.length > VIDEO_MOST)) break;
        list.push(p);
        bytes += p.data.length;
      }
      const lo = list[0].u - 200, hi = list[list.length - 1].u + 200;
      return this.send(res, 200, videoRecords(list, v.overlays.filter((o) => o.u >= lo && o.u <= hi)), "application/octet-stream");
    }
    // A motion sensor's readings (the page on a phone sending its own; anything else that has the key):
    // JSON or text lines, as electron/imu-in.js reads them. ?name= names the sensor (else where they came from).
    if (req.method === "POST" && url.pathname === "/api/imu") {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return this.send(res, 403, { error: "Only Hand Tracker's own page can do that." });
      if (!this.imu) return this.send(res, 404, { error: "Not here" });
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536) return this.send(res, 413, { error: "Too long" });
      }
      const name = String(url.searchParams.get("name") || "").slice(0, 40) || String(req.socket.remoteAddress || "phone").replace(/^::ffff:/, "");
      const n = this.imu(`http:${name}`, name, body);
      if (n < 0) return this.send(res, 409, { error: "Separate motion sensors are off on that computer: turn them on on its remote recording page." });
      return this.send(res, n ? 200 : 400, n ? { ok: true, readings: n } : { error: "No motion sensor readings in that." });
    }
    // Talking to the baby: { seq, ulaw: base64 } a quarter of a second at a time, { stop: true } at the end; played
    // by the baby monitor on this computer (baby-monitor.js talk), its alerts paused meanwhile. JSON from the page
    // itself, as a command is.
    if (req.method === "POST" && url.pathname === "/api/talk") {
      const origin = req.headers.origin;
      if (!/^application\/json\b/i.test(String(req.headers["content-type"] || "")) || (origin && origin !== `http://${req.headers.host}`)) {
        return this.send(res, 403, { error: "Only Hand Tracker's own page can do that." });
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 16384) return this.send(res, 413, { error: "Too long" });
      }
      let msg = null;
      try {
        msg = JSON.parse(body);
      } catch {
        return this.send(res, 400, { error: "Not JSON" });
      }
      const baby = this.state && this.state.baby;
      if (!baby || !baby.armed) return this.send(res, 409, { error: "The baby monitor isn't on." });
      if (!baby.canTalk) return this.send(res, 409, { error: "This Hand Tracker can't play your voice: update it." });
      if (msg && msg.stop === true) {
        this.emit("talk", { stop: true });
        return this.send(res, 200, { ok: true });
      }
      const seq = msg && Number.isInteger(msg.seq) && msg.seq >= 0 ? msg.seq : -1;
      const data = msg && typeof msg.ulaw === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(msg.ulaw) ? Buffer.from(msg.ulaw, "base64") : null;
      if (seq < 0 || !data || !data.length || data.length > TALK_MAX_BYTES) return this.send(res, 400, { error: "That isn't a piece of sound." });
      this.emit("talk", { seq, data });
      return this.send(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/command") {
      // From the page itself: JSON (another website's form can't send that without asking
      // first, which this never allows) and, if the browser says where from, this address.
      const origin = req.headers.origin;
      if (!/^application\/json\b/i.test(String(req.headers["content-type"] || "")) || (origin && origin !== `http://${req.headers.host}`)) {
        return this.send(res, 403, { error: "Only Hand Tracker's own page can do that." });
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) return this.send(res, 413, { error: "Too long" });
      }
      let action = "", details = null, camera = null, pick = null, mode = null, settings = null, wifi = null, takes = null, take = null, sentry = null, oak = null, kinect = null, ps4 = null, webcam = null, baby = null, plant = null;
      try {
        const msg = JSON.parse(body);
        action = String(msg.action || "");
        details = cleanDetails(msg.details);
        camera = cleanCamera(msg.camera);
        pick = cleanPick(msg.pick);
        mode = cleanMode(msg.mode);
        settings = cleanSettings(msg.settings);
        wifi = cleanWifi(msg.wifi);
        takes = cleanTakes(msg.takes);
        take = cleanTake(msg.take);
        sentry = cleanSentry(msg.sentry);
        baby = cleanBaby(msg.baby);
        oak = cleanOak(msg.oak);
        kinect = cleanKinect(msg.kinect);
        ps4 = cleanPs4(msg.ps4);
        webcam = cleanWebcam(msg.webcam);
        plant = cleanPlant(msg.plant);
      } catch {
        return this.send(res, 400, { error: "Not JSON" });
      }
      if (!ACTIONS.has(action)) return this.send(res, 400, { error: `Unknown action: ${action}` });
      if (action === "record" && beingUpdated()) return this.send(res, 409, { error: "Hand Tracker is being updated on this computer: record again in a minute or two, once it has restarted." });
      if (action === "camera" && !camera) return this.send(res, 400, { error: "Which camera?" });
      if (action === "pick" && !pick) return this.send(res, 400, { error: "Which camera?" });
      if (action === "mode" && !mode) return this.send(res, 400, { error: "Which mode?" });
      if (action === "settings" && !settings) return this.send(res, 400, { error: "Which setting?" });
      if (action === "sentry" && !sentry) return this.send(res, 400, { error: "Which Sentry setting?" });
      if (action === "baby" && !baby) return this.send(res, 400, { error: "Which baby monitor setting?" });
      if (action === "oak" && !oak) return this.send(res, 400, { error: "Which OAK camera setting?" });
      if (action === "kinect" && !kinect) return this.send(res, 400, { error: "Which Kinect setting?" });
      if (action === "ps4" && !ps4) return this.send(res, 400, { error: "Which PS4 camera setting?" });
      if (action === "webcam" && !webcam) return this.send(res, 400, { error: "Which camera setting?" });
      if (action === "plantName" && !plant) return this.send(res, 400, { error: "Which camera?" });
      // Takes this page has safely: deleted here (checked file by file).
      if (action === "deleteTakes") {
        if (!this.takes) return this.send(res, 404, { error: "No takes here." });
        if (!takes) return this.send(res, 400, { error: "Which takes?" });
        return this.send(res, 200, await this.takes.remove(takes, !!(this.state && (this.state.pending || this.state.saving))));
      }
      // A take's details: asked for (to change them), or changed (its files renamed to match).
      if (action === "takeDetails" || action === "editTake") {
        if (!this.takes) return this.send(res, 404, { error: "No takes here." });
        if (!take || (action === "editTake" && !take.details)) return this.send(res, 400, { error: "Which take?" });
        return this.send(res, 200, action === "takeDetails" ? await this.takes.details(take.id) : await this.editTake(take.id, take.details));
      }
      if (action === "wifi") {
        if (!wifiHere) return this.send(res, 403, { error: "The Wi-Fi can be changed only from this computer's hotspot or over Tailscale." });
        if (!wifi) return this.send(res, 400, { error: "That isn't a Wi-Fi network's name and password (8 to 63 characters)." });
        if (wifi.op === "join") return this.send(res, 200, this.wifi.connect(wifi.ssid, wifi.password));
        try {
          if (wifi.op === "save") return this.send(res, 200, await this.wifi.save(wifi.ssid, wifi.password));
          if (wifi.op === "forget") return this.send(res, 200, await this.wifi.forget(wifi.ssid));
          return this.send(res, 200, await this.wifi.hotspotMode(wifi.on));
        } catch (err) {
          return this.send(res, 200, { ok: false, message: String((err && err.message) || err).split("\n")[0] });
        }
      }
      const extra = {};
      if (details) extra.details = details;
      if (camera) extra.camera = camera;
      if (pick) extra.pick = pick;
      if (mode) extra.mode = mode;
      if (settings) extra.settings = settings;
      if (sentry) extra.sentry = sentry;
      if (baby) extra.baby = baby;
      if (oak) extra.oak = oak;
      if (kinect) extra.kinect = kinect;
      if (ps4) extra.ps4 = ps4;
      if (webcam) extra.webcam = webcam;
      if (plant) extra.plant = plant;
      const result = await this.ask(action, extra);
      return this.send(res, 200, result || { ok: true });
    }
    return this.send(res, 404, { error: "Not found" });
  }
}

module.exports = { RemoteRecordServer, videoRecords, addresses, tailnetPeer, hotspotAddress, HOTSPOT_ADDR, BLUETOOTH_ADDR, cleanDetails, cleanCamera, cleanPick, cleanWifi, cleanSentry, cleanOak, cleanPlant, crc32, RIG_HOST, RIG_PATH, MODEL_POST, MODEL_UPLOAD, PICK_ID };
