/**
 * check-android.js — automated check of the Android app's web code.
 *   npm run check:android
 *
 * Runs the exact www/ bundle that goes into the APK in a phone-sized window,
 * with Chromium's fake camera and a simulated Capacitor bridge
 * (fake-capacitor.js), then:
 *  1. confirms the page runs in Android mode (mobile bridge, no desktop bridge),
 *  2. simulates two hands while recording motion capture and video,
 *  3. saves the video (MP4 on phones) and all 8 motion formats through the
 *     Android save path, in small chunks to exercise chunked writes,
 *  4. verifies every saved file with the same independent readers as check.js,
 *  5. checks Share and the Recording Converter's Back link,
 *  6. converts with ffmpeg.wasm as a phone would: the recording to other formats, an
 *     AVI opened for tracking, and a WMV (with sound) in the Recording Converter.
 * The native Filesystem/Share plugins themselves can only be tested on a device.
 */

const { app, BrowserWindow, protocol, session, ipcMain, nativeImage } = require("electron");
const { execSync, spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const validators = require("./motion-validators.js");
const { verifyExports } = require("./video-validators.js");
const { PAGE_SIMULATION, TAG_HEIGHTS, DRAWN_HAND } = require("./simulated-hands.js");
const { startNatNetSim } = require("./natnet-sim.js");
const { startFleetSim } = require("./fleet-sim.js");

const ROOT = path.join(__dirname, "..");
const WWW = path.join(ROOT, "www");
const HOST = "hand-tracker";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm" };

app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
// The fake camera plays a test pattern from a file: Chromium's own pattern crashes now and then (fake-camera.js).
const fakeCamera = require("./fake-camera.js").fakeCameraFile();
if (fakeCamera) app.commandLine.appendSwitch("use-file-for-fake-video-capture", fakeCamera);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-android-profile-")));
// Chromium's fake test camera sometimes crashes its capture process (an access violation
// inside Chromium, now and then at start-up or when the camera is reopened). After that it
// can't be reopened, so the camera checks from then on fail. The run then ends with
// CAMERA_CRASHED (at once if no check has run yet), and scripts/run-checks.js (npm run
// check) runs it again.
const CAMERA_CRASHED = 75;
let cameraCrashedAt = null;
app.on("child-process-gone", (event, details) => {
  // (Chromium also ends that process normally when no camera is open: only a crash counts.)
  if (details.type === "Utility" && /video.?capture/i.test(`${details.serviceName} ${details.name}`) && /crash|abnormal/.test(details.reason) && !cameraCrashedAt) {
    cameraCrashedAt = new Date().toLocaleTimeString();
    console.log(`NOTE  Chromium's fake test camera crashed (its capture process: ${details.reason}, exit code ${details.exitCode}, at ${cameraCrashedAt}); camera checks after this can't pass.`);
    if (!results.length) app.exit(CAMERA_CRASHED);
  }
});
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-android-check-"));
const MOUSE_WWW = path.join(outDir, "hand-mouse-www");
const PLAY_WWW = path.join(outDir, "play-www"); // (Hand Tracker for Google Play's: app://play/, checkPlayApp)
const PLANTS_WWW = path.join(outDir, "plants-www"); // (Plant & Fungus Namer's, its own app: app://plants/, checkOwnApps)
const SIGNS_WWW = path.join(outDir, "signs-www"); // (Sign Reader's, its own app: app://signs/, checkOwnApps)
const RECIPES_WWW = path.join(outDir, "recipes-www"); // (Recipe Builder's, its own app: app://recipes/, checkOwnApps)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// Copies the files the fake Filesystem holds (as the app saved them) to outDir, one at a
// time and a few MB per call (uncompressed videos are large), each only once.
const pulled = new Map(); // path -> file on disk
async function pullFiles(js) {
  const paths = await js("[...window.__fakeCapacitor.files.keys()]");
  const written = {};
  for (const p of paths) {
    if (!pulled.has(p)) {
      const size = await js(`window.__fakeCapacitor.files.get(${JSON.stringify(p)}).length`);
      const parts = [];
      for (let at = 0; at < size; at += 8 << 20) {
        parts.push(Buffer.from(await js(`(() => {
          const bytes = window.__fakeCapacitor.files.get(${JSON.stringify(p)}).subarray(${at}, ${at + (8 << 20)});
          let s = "";
          for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          return btoa(s);
        })()`), "base64"));
      }
      const file = path.join(outDir, path.basename(p));
      fs.writeFileSync(file, Buffer.concat(parts));
      pulled.set(p, file);
    }
    written[path.basename(p)] = pulled.get(p);
  }
  return written;
}

// The phone app's own copy of what it may ask another computer's Hand Tracker for
// (RemotePlugin.java's RIG and RIG_PATH: Java can't load remote-record.js) is the same as the
// list the desktop app and these checks use: the same paths, word for word, and the same
// answer for every address and path tried. (Java and JavaScript read these patterns alike.)
// The phone app's end of the Bluetooth link (BtRigProtocol.java, which BtRigLink.java carries
// over Bluetooth) speaks the link bt-link-client.js speaks (the website's and the apps' end): run
// on this computer's Java (Android Studio's, or JAVA_HOME's), a line each way instead of Bluetooth.
const isWin = process.platform === "win32";
const javaHome = () =>
  [process.env.JAVA_HOME, isWin && "C:\\Program Files\\Android\\Android Studio\\jbr", !isWin && "/Applications/Android Studio.app/Contents/jbr/Contents/Home", !isWin && path.join(os.homedir(), "android-studio/jbr")]
    .find((d) => d && fs.existsSync(path.join(d, "bin", isWin ? "javac.exe" : "javac")));
// The hand mouse's camera window over other apps (PictureWindow.java): where it is and how big, worked out by
// WindowPlace.java, run on this computer's Java.
function checkCameraWindow() {
  const home = javaHome();
  const name = "The hand mouse's camera window (WindowPlace.java): a finger moves it and its marked corner or a pinch sizes it, always all of it on the screen, also with the phone turned; it's there and that big the next time; a flick's swipe starts beside it, not on it";
  if (!home) return check(name, true, "no Java here: skipped");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-window-java-")), bin = (t) => path.join(home, "bin", isWin ? `${t}.exe` : t);
  const c = spawnSync(bin("javac"), ["-nowarn", "-encoding", "UTF-8", "-d", dir, path.join(ROOT, "android/app/src/main/java/com/handtracker/app/WindowPlace.java"),
    path.join(__dirname, "jvm/com/handtracker/app/WindowPlaceHarness.java")], { encoding: "utf8" });
  const r = c.status === 0 ? spawnSync(bin("java"), ["-Dstdout.encoding=UTF-8", "-cp", dir, "com.handtracker.app.WindowPlaceHarness"], { encoding: "utf8" }) : c;
  const said = `${r.stdout || ""}${r.stderr || ""}`.trim();
  check(name, r.status === 0 && /^done \d+$/.test(said), said.slice(0, 600));
}

async function checkRigProtocolJava() {
  const home = javaHome();
  const name = "The phone app as a rig over Bluetooth (BtRigProtocol.java) and bt-link-client.js speak the same link: the password's key made alike, a session, each request and answer sealed, a long answer deflated in frames that fit, a long request in frames, a picture whole; the wrong password told so; two devices at once";
  if (!home) return check(name, true, "no Java here: skipped");
  const out = {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-rig-java-"));
  const bin = (t) => path.join(home, "bin", isWin ? `${t}.exe` : t);
  const javac = spawnSync(bin("javac"), ["-nowarn", "-encoding", "UTF-8", "-d", dir,
    path.join(ROOT, "android/app/src/main/java/com/handtracker/app/BtRigProtocol.java"),
    path.join(__dirname, "jvm/org/json/JSONObject.java"), path.join(__dirname, "jvm/com/handtracker/app/RigProtocolHarness.java")], { encoding: "utf8" });
  out.compiles = javac.status === 0 || String(javac.stderr || javac.error).slice(0, 400);
  if (javac.status !== 0) return check(name, false, JSON.stringify(out));
  const BtLinkClient = require("../bt-link-client.js");
  const password = "correct horse 42";
  const java = spawn(bin("java"), ["-cp", dir, "com.handtracker.app.RigProtocolHarness", password], { stdio: ["pipe", "pipe", "pipe"] });
  let info = null, buf = "", frames = 0, frameMax = 0;
  const clients = [];
  const gotInfo = new Promise((resolve) => {
    java.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const [kind, data] = buf.slice(0, i).trim().split(" ");
        buf = buf.slice(i + 1);
        if (kind === "info") resolve((info = JSON.parse(Buffer.from(data, "base64").toString())));
        if (kind === "tx") {
          const f = Buffer.from(data, "base64");
          frames++;
          frameMax = Math.max(frameMax, f.length);
          for (const c of clients) c.received(new Uint8Array(f)); // (every device hears every notification)
        }
      }
    });
  });
  const MTU = 185;
  const client = (device, pw) => {
    const c = BtLinkClient.create({ password: pw, info, write: async (f) => { java.stdin.write(`rx ${device} ${MTU} ${Buffer.from(f).toString("base64")}\n`); } });
    clients.push(c);
    return c;
  };
  const dec = (r) => Buffer.from(r.bytes).toString();
  try {
    await Promise.race([gotInfo, sleep(30000).then(() => { throw new Error("No INFO from Java"); })]);
    out.info = { name: info.name, iter: info.iter, salt: !!info.salt, key: "key" in info };
    const a = client("AA", password);
    let t = Date.now();
    frames = 0;
    const st = await a.request({ path: "/api/state" });
    const state = JSON.parse(dec(st));
    out.state = { status: st.status, type: st.type, kind: state.kind, host: state.host, filler: state.filler.length, frames, frameMax, ms: Date.now() - t };
    const long = "x".repeat(2000);
    const cmd = await a.request({ method: "POST", path: "/api/command", body: JSON.stringify({ action: "scan", note: long }) });
    out.command = { status: cmd.status, echoed: JSON.parse(JSON.parse(dec(cmd)).got).note === long };
    const pic = await a.request({ path: "/api/preview?i=0" });
    out.picture = { status: pic.status, type: pic.type, bytes: pic.bytes.length, whole: [...pic.bytes].every((v, i) => v === (i * 31) % 251) };
    const b = client("BB", "wrong horse 42");
    out.wrong = await b.request({ path: "/api/state" }).then(() => "let in", (err) => (err.password ? "password" : err.message));
    // A second device with the password: its own session, both work.
    const c = client("CC", password);
    out.two = [(await c.request({ path: "/api/state" })).status, (await a.request({ path: "/api/state" })).status];
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    java.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  check(name,
    !out.error && out.compiles === true && out.info.name === "java-rig" && out.info.iter >= 100000 && out.info.salt && !out.info.key &&
      out.state.status === 200 && /json/.test(out.state.type) && out.state.kind === "rig" && out.state.host === "java-rig" && out.state.filler > 2000 &&
      out.state.frameMax <= MTU - 3 && out.state.frames < 10 &&
      out.command.status === 200 && out.command.echoed && out.picture.status === 200 && out.picture.type === "image/jpeg" && out.picture.bytes === 5000 && out.picture.whole &&
      out.wrong === "password" && out.two.join() === "200,200",
    JSON.stringify(out));
}

function checkRigRulesMatch() {
  const { RIG_HOST, RIG_PATH, MODEL_POST, MODEL_UPLOAD } = require("../electron/remote-record.js");
  const java = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/handtracker/app/RemotePlugin.java"), "utf8");
  const pattern = (name) => {
    const m = new RegExp(`Pattern ${name} = Pattern\\.compile\\("((?:[^"\\\\]|\\\\.)*)"\\)`).exec(java);
    return m ? m[1].replace(/\\\\/g, "\\") : null; // the Java string's \\ is one backslash
  };
  const out = { host: pattern("RIG"), path: pattern("RIG_PATH") };
  if (!out.host || !out.path) return check("The Android app's rules for reaching a computer match the desktop app's", false, JSON.stringify(out));
  const javaHost = new RegExp(out.host), javaPath = new RegExp(out.path);
  const hosts = ["pi:47821", "PI.tail1234.ts.net:47821", "100.101.2.3:47821", "[fd7a::1]:47821", "[FD7A::1]:1", "pi", "pi:", "pi:123456", "-pi:1", "pi-:1", "a..b:1", "pi :1", "pi:1/x"];
  const paths = ["/api/state", "/api/command", "/api/wifi", "/api/takes", "/api/history?span=1h", "/api/history?span=24h&after=1794772981575", "/api/history?span=2h", "/api/history?span=7d&after=x", "/api/preview?i=0", "/api/preview?i=3&full=1", "/api/preview?i=4", "/api/preview?i=0&full=2",
    "/api/preview?i=0&full=1&after=0", "/api/preview?i=3&full=1&after=123456789012", "/api/preview?i=0&full=1&after=1234567890123", "/api/preview?i=0&after=5",
    "/api/preview?i=0&full=1&after=-1", "/api/preview?i=0&full=1&after=", "/api/preview?i=0&full=1&after=1&x=1",
    "/api/video?i=0&after=0", "/api/video?i=3&after=123456789012", "/api/video?i=4&after=0", "/api/video?i=0", "/api/video?i=0&after=-1", "/api/video?i=0&after=1&full=1",
    "/api/take?f=Sam-Smith_2s.json&at=0", "/api/take?f=a%20b%2Fc.mcap&at=2097152", "/api/take?f=a/b.json&at=0", "/api/take?f=a.json", "/api/take?f=a.json&at=-1", "/api/take?f=&at=0",
    "/api/takes/x", "/api/state?x", "/api/../state", "/", "/remote-client.js", "/api/talk", "/api/talk?x=1", "/api/talks",
    "/api/signs/tools", "/api/signs/start", "/api/signs/add?id=0123456789ab", "/api/signs/read?id=0123456789ab", "/api/signs/state?id=0123456789ab", "/api/signs/finish?id=0123456789ab", "/api/signs/add", "/api/signs/add?id=../state", "/api/signs/state?id=0123456789abc", "/api/signs/", "/api/signs/tools?id=0123456789ab"];
  out.differ = [...hosts.filter((h) => javaHost.test(h) !== RIG_HOST.test(h)), ...paths.filter((p) => javaPath.test(p) !== RIG_PATH.test(p))];
  out.samePathText = out.path === RIG_PATH.source.replace(/\\\//g, "/");
  // The iPhone app's (RemoteLink.swift), written the same way.
  const swift = fs.readFileSync(path.join(ROOT, "ios/App/App/RemoteLink.swift"), "utf8");
  const swiftPattern = (name) => {
    const m = new RegExp(`static let ${name} = "((?:[^"\\\\]|\\\\.)*)"`).exec(swift);
    return m ? m[1].replace(/\\\\/g, "\\") : null;
  };
  out.swiftSame = swiftPattern("RIG") === out.host && swiftPattern("RIG_PATH") === out.path;
  // (which of them send something, and which of those bytes: main.js's own copy too, for the computer apps' pages)
  const plain = (re) => re.source.replace(/\\\//g, "/"), main = fs.readFileSync(path.join(ROOT, "electron/main.js"), "utf8");
  out.sending = [["MODEL_POST", MODEL_POST], ["MODEL_UPLOAD", MODEL_UPLOAD]].flatMap(([name, re]) => [
    pattern(name) === `${plain(re)}.*` ? "" : `${name} in Java`, swiftPattern(name) === plain(re) ? "" : `${name} in Swift`, main.includes(`const ${name} = ${re};`) ? "" : `${name} in main.js`]).filter(Boolean);
  check("The Android and iPhone apps' rules for reaching a computer (RemotePlugin.java, RemoteLink.swift) match the desktop app's (remote-record.js): the same paths, the same of them sending something, and the same answer for every address and path tried",
    out.samePathText && !out.differ.length && out.swiftSame && !out.sending.length, JSON.stringify({ differ: out.differ, samePathText: out.samePathText, swiftSame: out.swiftSame, sending: out.sending }));
  // A camera picked from another device: on a phone its id is "cam:" and its name, with spaces and
  // commas. The apps' servers (RigServerPlugin.java, RigServer.swift) take the same ids as the
  // desktop app's (PICK_ID).
  const { PICK_ID } = require("../electron/remote-record.js");
  const unquote = (s) => s && s.replace(/\\(.)/g, "$1"); // (a Java or Swift string's text)
  const javaPick = unquote((/String PICK_ID = "((?:[^"\\]|\\.)*)"/.exec(fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/handtracker/app/RigServerPlugin.java"), "utf8")) || [])[1]);
  const swiftPick = unquote((/static let pickId = "((?:[^"\\]|\\.)*)"/.exec(fs.readFileSync(path.join(ROOT, "ios/App/App/RigServer.swift"), "utf8")) || [])[1]);
  const names = ["cam:camera 0, facing back", "cam:camera 1, facing front", "cam:Back Camera", "cam:Caméra arrière", "cam:USB Camera (046d:0825)", "cam:Camera 1", "cam:C:\\cams\\fake.mjpeg", "oak:1944301011673B2E00", "kinect:000123", "a".repeat(64)];
  const bad = ["", "a\nb", "a\tb", "<b>", 'a"b', "a'b", "a`b", "x".repeat(201)];
  const pick = { java: !!javaPick, swift: !!swiftPick };
  if (javaPick && swiftPick) {
    const javaRe = new RegExp(`^(?:${javaPick})$`), swiftRe = new RegExp(swiftPick); // (Java's matches() is the whole string)
    pick.differ = [...names, ...bad].filter((id) => javaRe.test(id) !== PICK_ID.test(id) || swiftRe.test(id) !== PICK_ID.test(id));
    pick.taken = names.filter((id) => PICK_ID.test(id)).length;
    pick.refused = bad.filter((id) => !PICK_ID.test(id)).length;
  }
  check("A camera picked from another device by its name (a phone's: \"cam:camera 0, facing back\") is taken by the Android and iPhone apps as by the desktop app (PICK_ID); quotes, angle brackets, control characters, nothing and over 200 characters are refused by all three",
    pick.java && pick.swift && !pick.differ.length && pick.taken === names.length && pick.refused === bad.length, JSON.stringify(pick));
  // Every request the remote page and the list of computers make (each ${…} as 0): ones the apps
  // let through, or the page asks and the apps refuse it (as full screen's &after= once was).
  const asked = [];
  for (const file of ["remote-client.js", "remote-launcher.js"]) {
    // (a part added only sometimes, ${x ? `&after=${n}` : ""}, taken as added: its own `…` would end the match)
    const src = fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\$\{[^`{}]*\?\s*`([^`]*)`\s*:\s*""\}/g, "$1");
    for (const m of src.matchAll(/["`](\/api\/[^"`]*)["`]/g)) asked.push(m[1].replace(/\$\{[^}]*\}/g, "0"));
  }
  // (and a video's signs translated on a computer: sign-remote.js; ${…} there is the translation's id)
  for (const m of fs.readFileSync(path.join(ROOT, "sign-remote.js"), "utf8").matchAll(/["`](\/api\/[^"`]*)["`]/g)) asked.push(m[1].replace(/\$\{[^}]*\}/g, "0123456789ab"));
  const refused = asked.filter((p) => !RIG_PATH.test(p));
  check("Every request the remote page, the list of computers and Sign Reader's full translation make to a computer is one the apps allow (full screen's included)",
    asked.some((p) => p.includes("&after=")) && asked.some((p) => p.includes("/signs/add?id=")) && !refused.length, JSON.stringify({ asked: asked.length, refused }));
}

// Hand Tracker for Google Play (the "play" flavor, scripts/build-play.js; the user, 2026-11-30: its app bundle, Play-ready,
// without the hidden dashboard features): its own web files (build-web.js --play) start as the app's do, without Capture
// Sessions' and Live Rigs' scripts (nor the dashboard core they use), and tapping the version seven times, which shows
// them in the app you install yourself, shows neither; hand control's notice is there.
// (What only the website shows: the user, 2026-12-26, "Show it only in a web browser, not inside the Android, desktop or
// iPhone apps": Google Play's badge and the overview page. In a page of the apps: neither shown, nothing asked for; and
// neither is in the apps' files.)
const WEBSITE_ONLY = ["google-play-badge.png", "overview.html", "overview.js", "privacy-torc.html"];
const NOT_THE_WEBSITE = `(() => { const $ = (id) => document.getElementById(id); return $("playBadge").hidden && !$("playBadge").children.length && $("overviewLink").hidden && $("downloadMenu").hidden; })()`;
const withoutWebsiteFiles = (...folders) => folders.flatMap((dir) => WEBSITE_ONLY.filter((f) => fs.existsSync(path.join(dir, f))));
async function checkPlayApp() {
  execSync(`node scripts/build-web.js --play --out "${PLAY_WWW}"`, { cwd: ROOT, stdio: "inherit" });
  const win = new BrowserWindow({
    width: 412, height: 915, useContentSize: true, show: false,
    webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  const missing = [];
  win.webContents.session.webRequest.onCompleted({ urls: ["app://play/*"] }, (d) => d.statusCode === 404 && missing.push(d.url));
  try {
    await win.loadURL("app://play/index.html");
    const r = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 150 && !(window.HandTracker && HandTracker.getFPS() > 5); i++) await sleep(200);
      const out = { fps: HandTracker.getFPS(), android: !!window.mobile && mobile.platform === "android", ops: typeof OpsSessions, rigs: typeof RigLive, core: typeof RemoteCore, mobileOps: !!(window.mobile && mobile.ops) };
      const info = document.getElementById("buildInfo");
      for (let i = 0; i < 7; i++) {
        info.click();
        await sleep(60);
      }
      await sleep(400);
      out.shown = { ops: !document.getElementById("opsBtn").hidden, rigs: !document.getElementById("rigsBtn").hidden };
      out.notice = !!document.getElementById("selfNotice") && !!document.getElementById("selfNoticeAgree");
      out.privacy = (await fetch("privacy-hand-tracker.html")).ok;
      out.noWebsite = ${NOT_THE_WEBSITE};
      return out;
    })()`, true);
    check("Hand Tracker for Google Play: its page starts and tracks as the app's does, without Capture Sessions', Live Rigs' and their dashboard's scripts; tapping the version seven times shows neither; hand control's notice and its privacy policy are there; Google Play's badge and the overview, the website's, aren't",
      r.fps > 5 && r.android && r.ops === "undefined" && r.rigs === "undefined" && r.core === "undefined" && !r.mobileOps && !r.shown.ops && !r.shown.rigs && r.notice && r.privacy && r.noWebsite && !withoutWebsiteFiles(PLAY_WWW).length && !missing.length,
      JSON.stringify({ ...r, missing }));
  } finally {
    win.destroy();
  }
}

async function run() {
  checkRigRulesMatch();
  await checkRigProtocolJava();
  checkCameraWindow();
  execSync("node scripts/build-web.js", { cwd: ROOT, stdio: "inherit" });
  // Hand Mouse's files (its own app), served as app://hand-mouse/.
  execSync(`node scripts/build-web.js --hand-mouse --out "${MOUSE_WWW}"`, { cwd: ROOT, stdio: "inherit" });
  // ...Plant & Fungus Namer's, as app://plants/, Sign Reader's, as app://signs/, and Recipe Builder's, as app://recipes/.
  execSync(`node scripts/build-web.js --plants --out "${PLANTS_WWW}"`, { cwd: ROOT, stdio: "inherit" });
  execSync(`node scripts/build-web.js --signs --out "${SIGNS_WWW}"`, { cwd: ROOT, stdio: "inherit" });
  execSync(`node scripts/build-web.js --recipes --out "${RECIPES_WWW}"`, { cwd: ROOT, stdio: "inherit" });
  // Capacitor's web requests (fake-capacitor.js's CapacitorHttp): a file from the checks' model cache by its name, as
  // base64 (a model's part cut from the whole one kept, sentry-models.js saying where); null: not found.
  ipcMain.handle("fake-http:get", (_event, name) => {
    const model = Object.values(require("../sentry-models.js").MODELS).find((m) => m.parts && m.parts.includes(name));
    const file = path.join(os.tmpdir(), "hand-tracker-check-cache", model ? model.name : path.basename(String(name)));
    if (!fs.existsSync(file)) return null;
    const data = fs.readFileSync(file);
    const i = model ? model.parts.indexOf(name) : -1;
    return (i >= 0 ? data.subarray(i * model.partBytes, (i + 1) * model.partBytes) : data).toString("base64");
  });
  // The phone's /__fleet/<rig>/<camera> (RemotePlugin.java serveFleet): the fake Remote
  // plugin (fake-capacitor.js) says which dashboard and which cookie, as the WebView's would be.
  const fleet = { site: null, cookie: "" };
  // (Sign Reader's face and body finder, which Hand Tracker's APK leaves out: where the phone keeps it once it's downloaded,
  // AppPartsPlugin.java; its own place empty meanwhile)
  const LEFT_OUT = /^\/(vendor\/@mediapipe\/tasks-vision\/|models\/(pose|face)_landmarker)/;
  ipcMain.on("fake-remote:fleet", (_event, info) => Object.assign(fleet, info));
  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__fleet/")) {
      const fm = /^\/__fleet\/([A-Za-z0-9][A-Za-z0-9-]{0,62})\/([A-Za-z0-9_]{1,32})$/.exec(url.pathname);
      if (!fm || !fleet.site) return new Response("Not found", { status: 404 });
      const keyframe = url.searchParams.get("kind") === "keyframe";
      const endpoint = keyframe ? `keyframe/${fm[2]}?` : `frame/${fm[2]}?${url.searchParams.get("full") === "1" ? "quality=full" : "fps=2"}&`;
      const res = await fetch(`${fleet.site}/proxy/${fm[1]}/api/preview/${endpoint}t=${Date.now()}`, { headers: { Cookie: fleet.cookie }, redirect: "manual" });
      const type = res.headers.get("content-type") || "";
      if ((res.ok && !/^(image|video)\//.test(type)) || res.status === 401 || res.status < 200 || (res.status >= 300 && res.status < 400)) return new Response("Signed out", { status: 401 });
      const headers = { "content-type": type || "application/octet-stream", "cache-control": "no-store" };
      for (const h of ["x-codec-string", "x-frame-stale", "x-frame-age-ms", "x-frame-unix-ns"]) if (res.headers.get(h)) headers[h] = res.headers.get(h);
      return new Response(await res.arrayBuffer(), { status: res.status, headers });
    }
    const part = /^\/_capacitor_file_\/kept\/[a-z-]+(\/.+)$/.exec(decodeURIComponent(url.pathname));
    const rel = part ? part[1] : decodeURIComponent(url.pathname) === "/" ? "/index.html" : decodeURIComponent(url.pathname);
    if (partsKept && (part || LEFT_OUT.test(rel))) partsKept.push((part ? "" : "not ") + rel);
    if (partsKept && !part && LEFT_OUT.test(rel)) return new Response("Not found", { status: 404 });
    const root = { "hand-mouse": MOUSE_WWW, play: PLAY_WWW, plants: PLANTS_WWW, signs: SIGNS_WWW, recipes: RECIPES_WWW }[url.host] || WWW;
    const file = path.normalize(path.join(root, rel));
    if (![HOST, "hand-mouse", "play", "plants", "signs", "recipes"].includes(url.host) || !file.startsWith(root + path.sep) || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(file), { headers: { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" } });
  });
  ipcMain.handle("fake-neckband", (_event, text) => neckbandCamera(JSON.parse(text)));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));
  // npm run check:android -- --only iphone: just the iPhone app's check.
  const only = process.argv.includes("--only") ? String(process.argv[process.argv.indexOf("--only") + 1]) : "";
  if (/iphone/i.test(only)) {
    await checkIphoneApp();
    return checkIphoneRemote();
  }
  // npm run check:android -- --only own: just Hand Mouse's, Remote Recording's and Recording Converter's checks.
  if (/own/i.test(only)) return checkOwnApps();
  // (... -- --only tracker: just Hand Tracker's Cluster Call and Cluster pages)
  if (/tracker/i.test(only)) return checkTrackerPages();
  // (... -- --only play: just Hand Tracker for Google Play's page)
  if (/play/i.test(only)) return checkPlayApp();
  // (... -- --only neckband: just the Pro Neckband's own camera)
  if (/neckband/i.test(only)) return checkNeckbandCamera();

  // (... -- --only recipe: just Recipe Builder's page)
  if (/recipe/i.test(only)) return checkRecipeBuilderPhone();

  // Phone-sized window (a typical 412×915 dp Android screen).
  const win = new BrowserWindow({
    width: 412, height: 915, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code, true);
  // (a page that went away never answers: said, so a check waiting on it is seen for what it is)
  wc.on("render-process-gone", (_event, d) => console.log(`NOTE  The page's process ended (${d.reason}, ${d.exitCode}) at ${new Date().toLocaleTimeString()}.`));
  const errors = [];
  wc.on("console-message", (...args) => {
    const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
    if (/^PLANT-STEP /.test(d.message)) console.log(`NOTE  ${d.message} at ${new Date().toLocaleTimeString()}`);
    if (d.level === "error" || d.level === 3) errors.push(d.message);
  });
  wc.setUserAgent(`${wc.getUserAgent()} (Android)`); // (as its WebView says: hand-tracker.js's putOnPage goes by it)
  await win.loadURL(`app://${HOST}/index.html`);

  // 1. Android mode
  check("Runs in Android mode (mobile bridge on, desktop bridge off)", await js("!!window.mobile && !window.desktop && mobile.platform === 'android'"));
  {
    const shown = await js(NOT_THE_WEBSITE), files = withoutWebsiteFiles(WWW, MOUSE_WWW, PLANTS_WWW, SIGNS_WWW);
    check("...without what only the website shows: Google Play's badge, the overview and the Download menu", shown && !files.length, JSON.stringify({ shown, files }));
  }
  let fps = 0;
  for (let i = 0; i < 120 && fps < 15; i++) {
    await sleep(500);
    fps = await js("HandTracker.getFPS()");
  }
  check("MediaPipe loads from the APK bundle and tracks", fps >= 15, `${fps} fps`);
  // npm run check:android -- --only remote: just remote recording from the app (once the app's up).
  if (/remote/i.test(only)) {
    await checkPhoneAsRig(win, js);
    await checkRemoteFromPhone(win, js);
    return checkRemoteBluetoothNetwork(win, js);
  }
  // npm run check:android -- --only plant: just the plant namer on a phone (once the app's up).
  if (/plant/i.test(only)) return checkPlantNamerPhone(js);
  // (... -- --only sign: just Sign Reader on a phone)
  if (/sign/i.test(only)) return checkSignReaderPhone(js);
  // (... -- --only picture: just Picture in picture)
  if (/picture/i.test(only)) return checkSmallPicturePhone(win, js);
  // (... -- --only memory: just the models' memory on a 32-bit page)
  if (/memory/i.test(only)) return check32BitMemory(js);
  await check32BitMemory(js);
  await checkPlantNamerPhone(js);
  await checkSignReaderPhone(js);
  await checkRecipeBuilderPhone();
  check("Converter link opens in place and buttons say Save",
    await js("!document.querySelector('a[href=\"viewer.html\"]').hasAttribute('target') && exportBtn.textContent.startsWith('Save') && motionExportBtn.textContent.startsWith('Save')"));
  const build = await js("document.getElementById('buildInfo').textContent");
  check("Header shows which build is running", /^v\d+\.\d+\.\d+ · built /.test(build), build);
  // Readable text (all text) is optional and off by default, but times stay the right way
  // round either way: in mirrored view, the fake camera's clock (0:00:05:123) must be found
  // by OCR so it can be flipped back.
  const waitForRegions = async () => {
    let regions = 0;
    for (let i = 0; i < 40 && !regions; i++) { // text is shown once 3 scans agree
      await sleep(500);
      regions = await js("ReadableText.getRegions().length");
    }
    return regions;
  };
  const offLabel = await js("readableToggle.textContent");
  let regions = await waitForRegions();
  check("Readable text is off by default, and OCR from the APK bundle still keeps the camera's clock readable",
    /OFF/.test(offLabel) && regions > 0 && (await js("ReadableText.getStatus()")) === "ready", `${offLabel}, status ${await js("ReadableText.getStatus()")}, ${regions} text region(s)`);
  await js("readableToggle.click()");
  const onLabel = await js("readableToggle.textContent");
  regions = await waitForRegions();
  await js("readableToggle.click()");
  check("The Readable text button turns all-text un-mirroring on and off", /ON/.test(onLabel) && regions > 0 && /OFF/.test(await js("readableToggle.textContent")),
    `${onLabel}, ${regions} text region(s)`);
  check("Layout fits a phone screen (no sideways scrolling)", await js("document.documentElement.scrollWidth <= window.innerWidth + 1"),
    await js("`page ${document.documentElement.scrollWidth}px wide, screen ${window.innerWidth}px`"));

  // The Left/Right tag starts a little bigger on a phone (1.3x), then grows with distance
  // as on a PC, but only up to 1.6x (a PC's goes to 2x).
  const tags = await js(TAG_HEIGHTS);
  const near = (v, want) => Math.abs(v - want) <= Math.max(4, want * 0.12);
  check("Left/Right tag: a little bigger on a phone up close, bigger as the hand goes further away (up to 1.6x on a phone)",
    near(tags.veryClose, 32 * 1.3) && near(tags.armsLength, 32 * 1.3) && near(tags.further, 32 * 1.6) && near(tags.far, 32 * 1.6) && near(tags.veryFar, 32 * 1.6),
    JSON.stringify(tags));

  // 2. Record while two hands are simulated
  await js("mobile.chunkBytes = 64 * 1024"); // small chunks so saving exercises chunked writes
  await js("document.getElementById('motionBtn').click(); document.getElementById('videoBtn').click();");
  await js(PAGE_SIMULATION);
  await sleep(300);
  fs.writeFileSync(path.join(outDir, "phone-screenshot.png"), (await win.webContents.capturePage()).toPNG());
  await js("document.getElementById('videoBtn').click()");
  await js("document.getElementById('motionBtn').click()");
  await sleep(800);

  // 3a. Video
  const clipInfo = await js("document.getElementById('clipInfo').textContent");
  check("Video is recorded as MP4 on phones", /video\/mp4/.test(clipInfo), clipInfo);
  await js("document.getElementById('exportBtn').click()");
  for (let i = 0; i < 40 && !(await js("document.querySelectorAll('#exportResults li.ok').length")); i++) await sleep(250);
  // 3a'. The recording converted on the phone (ffmpeg.wasm) to formats the phone doesn't record in.
  const phoneFormats = ["webm", "mpg", "gif", "wmv", "ogv"];
  // ffmpeg.wasm's formats plus the six video-native.js makes with the device's encoders (all 36 where it has HEVC and AV1 ones, as here).
  const offeredOnPhones = require("../video-formats.js").FORMATS.length;
  const converted = await js(`(async () => {
    document.getElementById("exportName").value = "phone-converted";
    document.querySelectorAll("#formatGrid input").forEach((i) => { i.checked = ${JSON.stringify(phoneFormats)}.includes(i.value); });
    const before = document.querySelectorAll("#exportResults li").length;
    document.getElementById("exportBtn").click();
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 0; i < 600 && !document.getElementById("exportProgress").hidden; i++) await new Promise((r) => setTimeout(r, 250));
    return { offered: document.querySelectorAll("#formatGrid input:not(:disabled)").length, ok: document.querySelectorAll("#exportResults li.ok").length,
      note: document.getElementById("exportNote").textContent };
  })()`);
  check("The recording converts on the phone to WebM, MPG, GIF, WMV and OGV", converted.ok === phoneFormats.length && converted.offered === offeredOnPhones, `${converted.note} (${converted.offered} formats offered)`);

  // 3b. Motion capture, all formats
  await js("document.querySelectorAll('#motionFormatGrid input').forEach((i) => { i.checked = true; }); document.getElementById('motionExportBtn').click();");
  let saved = 0;
  for (let i = 0; i < 80 && saved < 9; i++) {
    await sleep(250);
    saved = await js("document.querySelectorAll('#motionResults li.ok').length");
  }
  check("All 8 motion formats saved to Documents/Hand Tracker (9 files)", saved === 9, await js("document.getElementById('motionNote').textContent"));

  const files = await pullFiles(js);
  const calls = await js("window.__fakeCapacitor.calls");
  const appends = calls.filter((c) => c[0] === "appendFile").length;
  const texts = calls.filter((c) => c[0] === "writeFile" && c[2] === "utf8").length;
  check("Large binary files are written in chunks, text files as UTF-8", appends > 0 && texts >= 4, `${appends} chunk appends, ${texts} text writes`);
  check("Every file lands in the Hand Tracker folder", (await js("[...window.__fakeCapacitor.files.keys()]")).every((p) => p.startsWith("Hand Tracker/")));

  // 4. Verify contents with the independent readers
  const phoneExports = verifyExports(outDir, "phone-converted", phoneFormats, false);
  check("…each decodes as the right format", phoneExports.ok, phoneExports.summary);
  const find = (ending) => {
    const name = Object.keys(files).find((n) => n.endsWith(ending));
    return name ? files[name] : null;
  };
  const video = find(".mp4") || find(".webm");
  if (video) {
    const probe = spawnSync(require("../electron/exporter.js").ffmpegPath, ["-hide_banner", "-i", video, "-f", "null", "-"], { encoding: "utf8" });
    const stream = /Stream #0:0.*Video: (\w+).*?, (\d+x\d+)/.exec(probe.stderr);
    check("Saved video decodes", probe.status === 0 && !!stream, stream ? `${path.basename(video)}: ${stream[1]} ${stream[2]}, ${(fs.statSync(video).size / 1024).toFixed(0)} KB` : probe.stderr.slice(-200));
  } else check("Saved video decodes", false, "no video file saved");

  const jsonPath = find(".json");
  if (jsonPath) {
    const data = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    check("Motion JSON has both hands", data.hands.map((h) => h.handedness).join("+") === "Left+Right");
    const report = (name, fn) => {
      try {
        const r = fn();
        check(name, r.ok, r.detail);
      } catch (err) {
        check(name, false, err.message);
      }
    };
    report("CSV matches the recording", () => validators.checkCSV(find(".csv"), data));
    report("BVH (left) replays correctly", () => validators.checkBVH(find("-left.bvh"), data, "Left"));
    report("BVH (right) replays correctly", () => validators.checkBVH(find("-right.bvh"), data, "Right"));
    let trc = null;
    report("TRC is well formed", () => validators.checkTRC((trc = validators.parseTRC(find(".trc")))));
    report("C3D matches TRC", () => validators.checkC3D(find(".c3d"), trc));
    report("NPZ loads in NumPy and matches JSON", () => validators.checkNPZ(find(".npz"), jsonPath, data));
    const glb = fs.readFileSync(find(".glb"));
    check("GLB is a valid glTF 2.0 binary", glb.readUInt32LE(0) === 0x46546c67 && glb.readUInt32LE(4) === 2 && glb.readUInt32LE(8) === glb.length);
  } else check("Motion JSON saved", false);

  // 5. Share + viewer
  await js("document.querySelector('#motionResults li.ok button').click()");
  await sleep(200);
  const shared = await js("window.__fakeCapacitor.shared");
  check("Share hands the saved file to Android's share sheet", shared.length === 1 && /^file:\/\/.*Hand%20Tracker\//.test(shared[0].files[0]), shared[0] && shared[0].files[0]);

  const relevant = errors.filter((m) => !/DevTools|Autofill/i.test(m));
  check("No errors in the page console", relevant.length === 0, relevant.slice(0, 3).join(" | "));

  // Video files on the phone: formats the phone plays itself open directly; others are converted (ffmpeg.wasm).
  await js("Hands.prototype.send = window.__realSend; true");
  const vids = {};
  for (const [name, opts] of [["phone.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]], ["phone.avi", ["-c:v", "mpeg4", "-q:v", "4"]]]) {
    vids[name] = path.join(outDir, name);
    spawnSync(require("../electron/exporter.js").ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-t", "2", ...opts, vids[name]]);
  }
  const openPhoneVideo = (name) => js(`(async () => {
    window.__videoFrames = [];
    if (!window.__videoHook) {
      window.__videoHook = true;
      HandTracker.onHandLandmarks(({ timestamp }) => { if (HandTracker.getSource() === "file") window.__videoFrames.push(timestamp); });
    }
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(vids[name]).toString("base64"))}), (c) => c.charCodeAt(0));
    const file = new File([bytes], ${JSON.stringify(name)}); // as the Open Video button passes it
    const ok = await HandTrackerApp.openVideo(${JSON.stringify(name)}, URL.createObjectURL(file), "", file);
    const v = document.getElementById("video");
    // (one pixel of the video is on the page while it's open, wherever that's scrolled to: hand-tracker.js, putOnPage)
    scrollTo(0, 5000);
    await new Promise((r) => setTimeout(r, 100));
    const at = v.getBoundingClientRect(), look = getComputedStyle(v);
    const pixel = [at.x, at.y, at.width, at.height, look.visibility, look.opacity, look.pointerEvents, scrollY > 0].join();
    scrollTo(0, 0);
    for (let i = 0; ok && i < 300 && !v.ended; i++) await new Promise((r) => setTimeout(r, 100));
    return { ok, pixel, frames: window.__videoFrames.length, note: document.getElementById("sourceNote").textContent,
      barFits: document.documentElement.scrollWidth <= window.innerWidth + 1 };
  })()`);
  const mp4 = await openPhoneVideo("phone.mp4");
  check("An MP4 opens on the phone and every frame is tracked", mp4.ok && mp4.frames === 60 && mp4.barFits, JSON.stringify(mp4));
  const pixel = [mp4.pixel];
  fs.writeFileSync(path.join(outDir, "phone-video.png"), (await win.webContents.capturePage()).toPNG());
  const avi = await openPhoneVideo("phone.avi");
  check("An AVI on the phone is converted and every frame is tracked", avi.ok && avi.frames === 60, JSON.stringify(avi));
  await js("HandTrackerApp.backToCamera()");
  pixel.push(await js("[getComputedStyle(document.getElementById('video')).visibility, document.getElementById('video').getAttribute('style') || ''].join()"));
  check("...one pixel of it, all but transparent, is on the page while it's open, wherever that's scrolled to (a video nobody can see gets only 4 pictures a second in Android's WebView), and none with the camera",
    pixel[0] === "0,0,1,1,visible,0.01,none,true" && pixel[1] === "hidden,", JSON.stringify(pixel));

  // 6. OptiTrack Motive's live data on the phone: the NatNet plugin's sockets (here Node's, in
  // fake-capacitor.js) and natnet-parse.js, from a stand-in Motive on this computer.
  const motive = {};
  const motiveHidden = await js("motiveCard.hidden && !motiveToggle.hidden");
  await js("motiveToggle.click(); true");
  check("The Motive panel is hidden on the phone until More settings → OptiTrack Motive shows it, asking for Motive's PC",
    motiveHidden && (await js("!motiveCard.hidden && motiveServer.value === '' && /Motive PC/.test(motiveServer.placeholder)")));
  const motiveState = () => js("({ status: motiveStatus.textContent, info: motiveInfo.textContent, button: motiveConnect.textContent })");
  const motiveWait = async (test) => {
    let st;
    for (let i = 0; i < 60; i++) {
      st = await motiveState();
      if (test(st)) break;
      await sleep(250);
    }
    return st;
  };
  for (const multicast of [true, false]) {
    const sim = await startNatNetSim({ rate: 100, multicast });
    await js(`(() => { motiveServer.value = "127.0.0.1"; motiveMulticast.checked = ${multicast}; motiveConnect.click(); return true; })()`);
    motive[multicast ? "multicast" : "unicast"] = await motiveWait((st) => /Connected to Motive 3\.5 \(NatNet 4\.1\)/.test(st.status) && /rigid body/.test(st.info));
    if (!multicast) {
      await js("document.getElementById('motionBtn').click(); true");
      await sleep(2000);
      await js("document.getElementById('motionBtn').click(); true");
      for (let i = 0; i < 20 && (await js("document.getElementById('motionExportCard').hidden")); i++) await sleep(250);
      motive.export = await js(`(async () => {
        document.getElementById("motionName").value = "phone-motive";
        document.querySelectorAll("#motionFormatGrid input").forEach((i) => { i.checked = i.value === "c3d"; });
        const before = document.querySelectorAll("#motionResults li").length;
        document.getElementById("motionExportBtn").click();
        for (let i = 0; i < 40 && document.querySelectorAll("#motionResults li").length <= before; i++) await new Promise((r) => setTimeout(r, 250));
        await new Promise((r) => setTimeout(r, 300));
        return { info: document.getElementById("motionInfo").textContent, note: document.getElementById("motionNote").textContent,
          reads: window.__fakeCapacitor.calls.filter((c) => c[0] === "natnet.recordRead").length };
      })()`);
    }
    await js("motiveConnect.click(); true");
    motive[multicast ? "stoppedMulticast" : "stoppedUnicast"] = await motiveWait((st) => st.button === "Connect");
    sim.stop();
  }
  check("Connects to Motive's NatNet stream on the phone over multicast and unicast",
    /3 labelled \+ 1 unlabelled markers · 1 rigid body · 1 skeleton \(2 bones\)/.test(motive.multicast.info) && /Connected/.test(motive.unicast.status) && motive.stoppedUnicast.button === "Connect",
    `${motive.multicast.status} ${motive.multicast.info} | ${motive.unicast.status}`);
  const motiveFiles = await pullFiles(js);
  const motiveC3d = Object.keys(motiveFiles).find((n) => /^phone-motive-motive.*\.c3d$/.test(n));
  let motiveDetail = JSON.stringify(motive.export), motiveOk = false;
  if (motiveC3d) {
    const c3d = validators.readC3D(motiveFiles[motiveC3d]);
    const labels = c3d.params["POINT:LABELS"];
    const pivot = labels.indexOf("Wand_pivot");
    const pts = c3d.data.map((f) => f[pivot]).filter((p) => p && p[3] >= 0);
    const radii = pts.map((p) => Math.hypot(p[0], p[1]));
    motiveOk = ["Wand_1", "Wand_pivot", "Performer_Hip"].every((l) => labels.includes(l)) && pts.length > 50 && radii.every((r) => Math.abs(r - 300) < 1) && motive.export.reads > 0;
    motiveDetail = `${labels.length} points, ${c3d.data.length} frames at ${c3d.header.rate.toFixed(1)} Hz; wand radius ${Math.min(...radii).toFixed(1)}–${Math.max(...radii).toFixed(1)} mm; read back in ${motive.export.reads} part(s)`;
  }
  check("Motive's data records with motion capture on the phone (every frame, read back from the plugin) and saves", motiveOk, motiveDetail);

  // 7. Capture Sessions and Live Rigs on the phone: hidden until the version under the title
  // is tapped 7 times; Live Rigs against the stand-in fleet dashboard (fleet-sim.js), through
  // the Remote plugin (here fake-capacitor.js) and the phone's /__fleet/ pictures.
  const fleetSim = await startFleetSim({ ffmpegPath: require("../electron/exporter.js").ffmpegPath, outDir });
  const rigs = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    const until = async (test, ms = 10000) => { for (let t = 0; t < ms && !test(); t += 100) await sleep(100); return test(); };
    const out = { hiddenAtStart: $("opsBtn").hidden && $("rigsBtn").hidden };
    for (let i = 0; i < 7; i++) $("buildInfo").click();
    await sleep(300);
    out.shown = !$("opsBtn").hidden && !$("rigsBtn").hidden;
    out.asksForSite = !$("opsSetup").hidden;
    $("opsDialog").hidden = true;
    $("rigsBtn").click();
    await until(() => !$("rigsSetup").hidden);
    $("rigsSite").value = ${JSON.stringify(fleetSim.site)};
    $("rigsConnect").click();
    await until(() => !$("rigsSignIn").hidden);
    $("rigsSignInBtn").click();
    await until(() => document.querySelectorAll("#rigsList .rig-row").length > 0, 15000);
    out.rows = [...document.querySelectorAll("#rigsList .rig-row")].map((row) => row.querySelector("b").textContent).join(",");
    const pick = async (host, cam = "head") => {
      if ($("rigsDialog").hidden) $("rigsBtn").click();
      const sel = '#rigsList button[data-host="' + host + '"][data-cam="' + cam + '"]';
      await until(() => document.querySelector(sel));
      document.querySelector(sel).click();
    };
    await pick("rig-a");
    await until(() => HandTracker.getCamera().stream && RigLive._state() && RigLive._state().frames >= 3, 10000);
    out.jpeg = { name: HandTracker.getCamera().name, frames: RigLive._state() && RigLive._state().frames };
    await pick("rig-d");
    await until(() => RigLive._state() && RigLive._state().host === "rig-d" && RigLive._state().frames >= 2, 10000);
    out.keyframes = { kind: RigLive._state() && RigLive._state().kind, size: HandTracker.getCamera().width + "x" + HandTracker.getCamera().height };
    await pick("rig-d");
    await until(() => !HandTracker.getCamera().stream, 10000);
    out.back = !HandTracker.getCamera().stream;
    $("rigsDialog").hidden = true;
    for (let i = 0; i < 7; i++) $("buildInfo").click();
    await sleep(300);
    out.hiddenAgain = $("opsBtn").hidden && $("rigsBtn").hidden;
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const remoteCalls = await js("window.__fakeCapacitor.calls.filter((c) => c[0].startsWith('remote.')).map((c) => c[0] + ' ' + (typeof c[2] === 'string' ? c[2] : c[2] === true ? 'cookies' : '')).join('; ')");
  check("Capture Sessions and Live Rigs show on the phone after 7 taps on the version (and hide again)", rigs.hiddenAtStart && rigs.shown && rigs.asksForSite && rigs.hiddenAgain, JSON.stringify(rigs));
  check("Live Rigs on the phone: signs in on the dashboard's page, lists the rigs (recording first) and watches a JPEG camera and a keyframe camera through /__fleet/",
    /^Rig A,Rig F/.test(rigs.rows || "") && rigs.jpeg && rigs.jpeg.frames >= 3 && rigs.keyframes && rigs.keyframes.kind === "keyframe" && rigs.keyframes.size === "640x360" && rigs.back &&
      /remote\.signIn cookie/.test(remoteCalls) && fleetSim.writes.length === 0,
    JSON.stringify({ ...rigs, calls: remoteCalls.slice(0, 200), writes: fleetSim.writes }));
  fleetSim.stop();

  // 8. Controlling a PC from the phone over Wi-Fi (mobile.link, mobile.pc): a PC's link
  // (electron/phone-link.js, with a stand-in for its mouse and keyboard) on this computer.
  const { PhoneLinkServer } = require("../electron/phone-link.js");
  const pcGot = [];
  const pcLink = new PhoneLinkServer({ handle: async (type, d) => {
    pcGot.push(`${type} ${JSON.stringify(d)}`);
    return type === "keyboard" ? { shown: !!d.show } : null;
  } });
  const pcCode = (await pcLink.start()).pairing.replace(/:[0-9.,]+$/, ":127.0.0.1");
  const linked = await js(`(async () => {
    const $ = (id) => document.getElementById(id);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = { card: !$("pcCard").hidden && !$("linkPhone").hidden && $("linkPc").hidden, before: $("linkPhoneStatus").textContent };
    $("linkEnter").click();
    $("linkCodeInput").value = ${JSON.stringify(pcCode)};
    $("linkConnect").click();
    for (let i = 0; i < 50 && !/Connected to/.test($("linkPhoneStatus").textContent); i++) await sleep(100);
    out.status = $("linkPhoneStatus").textContent;
    mobile.pc.pointer(0.25, 0.75, "primary");
    await mobile.pc.key("ctrl+c", "tap");
    await mobile.pc.button("left", "click");
    out.keyboard = await mobile.pc.setKeyboard(true);
    out.kept = !!localStorage.getItem("hand-tracker-pc-link") && !/[A-Za-z0-9_-]{22}/.test(localStorage.getItem("hand-tracker-pc-link"));
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  await sleep(300);
  pcLink.stop();
  linked.gone = await js(`mobile.pc.key("a", "tap").then(() => "carried out", (err) => err.message)`);
  linked.got = pcGot;
  check("The phone pairs with a PC from its code and controls it over Wi-Fi: pointer, keys, clicks and the PC's floating keyboard (the key kept in the Keystore)",
    linked.card && /Connected to/.test(linked.status || "") && pcGot.some((g) => g.startsWith('pointer {"nx":0.25')) && pcGot.includes('key {"combo":"ctrl+c","action":"tap"}') &&
      pcGot.includes('button {"which":"left","action":"click"}') && linked.keyboard === true && linked.kept && /didn't answer/.test(linked.gone || ""),
    JSON.stringify(linked));

  // 8b. This phone as an iPhone's Bluetooth mouse and keyboard (the BtHid plugin stood in for:
  // an iPhone connects a moment after it starts): "Controls: an iPhone or iPad" starts it, says
  // when it's connected, and the hand mouse, clicks, Home and typing go to it as HID reports,
  // not to the paired PC; back to the PC it stops.
  const iphone = await js(`(async () => {
    const $ = (id) => document.getElementById(id);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const pick = (v) => (($("pcTarget").value = v), $("pcTarget").dispatchEvent(new Event("change")));
    const out = { row: !$("deviceRow").hidden, pcLabel: $("pcTarget").options[0].textContent, visibleButton: !$("deviceVisible").hidden };
    pick("device");
    for (let i = 0; i < 50 && !/Connected to Test iPhone/.test($("deviceNote").textContent); i++) await sleep(100);
    out.note = $("deviceNote").textContent;
    const R = window.__fakeCapacitor.btHidReports;
    R.length = 0;
    mobile.pc.pointer(0.5, 0.5, "primary");
    await mobile.pc.button("left", "click");
    await mobile.pc.key("homescreen", "tap");
    await mobile.pc.text("Hi");
    await sleep(300);
    out.reports = R.map(([id, b]) => id + ":" + b.join(","));
    out.started = window.__fakeCapacitor.calls.filter((c) => c[0] === "btHid.start").map((c) => c[1]);
    pick("computer");
    await sleep(300);
    out.stopped = window.__fakeCapacitor.calls.some((c) => c[0] === "btHid.stop");
    out.noteAfter = $("deviceNote").hidden;
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const rep = iphone.reports || [];
  check("The phone as an iPhone's Bluetooth mouse and keyboard: it starts, says when the iPhone's connected, and the hand mouse, clicks, Home and typing go to it as HID reports; back to the PC it stops",
    iphone.row && iphone.pcLabel === "the paired PC" && iphone.visibleButton && /Connected to Test iPhone/.test(iphone.note || "") && iphone.started.length && iphone.started[0] > 100 &&
      rep.filter((r) => r === "2:0,129,129,0").length === 20 && rep.includes("2:1,0,0,0") && rep.includes("3:35,2") && rep.includes("1:2,0,11,0,0,0,0,0") && rep.includes("1:0,0,12,0,0,0,0,0") &&
      iphone.stopped && iphone.noteAfter,
    JSON.stringify({ ...iphone, reports: rep.length }));

  // 9. Controlling the phone itself: "Control this phone" hands the camera to the control
  // window (the PhoneControl plugin stood in for) and takes it back when that stops; and the
  // control window's page (phone-control.html) turns the hand mouse and gesture actions into
  // the accessibility service's taps, swipes and keys (here recorded).
  const self = await js(`(async () => {
    const $ = (id) => document.getElementById(id);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = { shown: !$("selfControl").hidden, ready: $("selfStatus").textContent };
    $("selfStart").click();
    for (let i = 0; i < 30 && !/Stop/.test($("selfStart").textContent); i++) await sleep(100);
    out.started = window.__fakeCapacitor.calls.filter((c) => c[0] === "phoneControl.start").map((c) => JSON.parse(c[1]));
    out.cameraReleased = HandTracker.getSource() === "external" && HandTracker.getCamera().name === "Controlling this phone";
    out.button = $("selfStart").textContent;
    window.__fakeCapacitor.stopPhoneControl(); // its × tapped
    for (let i = 0; i < 50 && HandTracker.getSource() !== "camera"; i++) await sleep(100);
    out.cameraBack = HandTracker.getSource() === "camera";
    out.buttonAfter = $("selfStart").textContent;
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("Control this phone: Start hands the camera to the control window (with the hand mouse's settings); when it stops, the app has its camera back",
    self.shown && /Ready/.test(self.ready) && self.started && self.started.length === 1 && self.started[0].hand && self.cameraReleased && /Stop/.test(self.button) &&
      self.cameraBack && /Start/.test(self.buttonAfter),
    JSON.stringify(self));
  // Android 13+'s "Restricted setting": back from Accessibility settings with hand control still
  // off, the card explains it and opens App info (where it's allowed); once on, it's gone.
  const restricted = await js(`(async () => {
    const $ = (id) => document.getElementById(id);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const back = async () => { document.dispatchEvent(new Event("visibilitychange")); await sleep(300); };
    window.__fakeCapacitor.setAccessibility(false);
    await back();
    const out = { before: !$("selfRestricted").hidden };
    // (Accessibility opens only once its notice is agreed to: Google Play's prominent disclosure, as Hand Mouse has it)
    const opens = () => window.__fakeCapacitor.calls.filter((c) => c[0] === "phoneControl.openAccessibilitySettings").length;
    const opened0 = opens();
    $("selfAccess").click();
    out.notice = { shown: !$("selfNotice").hidden, text: $("selfNotice").textContent.replace(/\\s+/g, " ").trim(), openedFirst: opens() - opened0 };
    $("selfNoticeNo").click();
    out.notice.closed = $("selfNotice").hidden && opens() === opened0;
    $("selfAccess").click();
    $("selfNoticeAgree").click();
    out.notice.openedAfterAgree = opens() - opened0;
    await back();
    out.shown = !$("selfRestricted").hidden;
    out.text = $("selfRestricted").textContent.replace(/\\s+/g, " ").trim();
    $("selfAppInfo").click();
    out.opened = window.__fakeCapacitor.calls.filter((c) => c[0] === "phoneControl.openAppInfo").length;
    window.__fakeCapacitor.setAccessibility(true);
    await back();
    out.after = !$("selfRestricted").hidden;
    out.button = $("selfAccess").textContent;
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("Hand control blocked by Android 13+'s Restricted setting: back from Accessibility with it still off, the card says how to allow it and opens App info; once it's on, the note goes",
    !restricted.error && restricted.before === false && restricted.shown && /Allow restricted settings/.test(restricted.text) && restricted.opened === 1 && restricted.after === false && /^✓/.test(restricted.button),
    JSON.stringify(restricted));
  const sn = restricted.notice || {};
  check("Hand Tracker's hand control: Accessibility opens only once its notice (what it does with that access) is agreed to; Not now closes it without opening",
    sn.shown && /Hand Tracker control this phone/.test(sn.text) && /reads the text box you're typing in, and only that/.test(sn.text) && sn.openedFirst === 0 && sn.closed && sn.openedAfterAgree === 1,
    JSON.stringify(sn));
  const controlWin = new BrowserWindow({
    show: false, width: 320, height: 240,
    webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  const controlSettings = { hand: "Right", reach: "0.55", actionsOn: true, allow: { keyboard: true, mouse: true, web: true },
    rules: [{ enabled: true, gesture: "Thumbs Up", hand: "any", action: "keys", value: "volumeup", method: "GET", trigger: "enter", hold: 0, every: 1 }] };
  await controlWin.loadURL(`app://${HOST}/phone-control.html?settings=${encodeURIComponent(JSON.stringify(controlSettings))}`);
  const cjs = (code) => controlWin.webContents.executeJavaScript(code, true);
  const controlled = await cjs(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 100 && !(HandTracker.getCamera().width > 0); i++) await sleep(200);
    const out = { camera: HandTracker.getCamera().width, mouse: PcControl.isMouseOn() };
    HandTracker.setPaused(true); // only these synthetic hands
    const calls = window.__fakeCapacitor.calls;
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],
      [0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    const hand = (cx, cy, curled = []) => ({ handedness: "Right", imageLandmarks: T.map(([x, y], i) => {
      const f = { 7: 5, 8: 5, 11: 9, 12: 9 }[i];
      const bent = f !== undefined && curled.includes(f === 5 ? "index" : "middle");
      const [bx, by] = bent ? [T[f][0] + (x - T[f][0]) * 0.2, T[f][1] + (y - T[f][1]) * 0.2] : [x, y];
      return { x: cx + bx, y: cy + by, z: 0 };
    }) });
    const none = () => ({ label: "—" });
    const frames = async (n, hands, gestureOf = none) => {
      for (let i = 0; i < n; i++) { PcControl.update(typeof hands === "function" ? hands(i) : hands, gestureOf, true, 4 / 3); await sleep(30); }
    };
    await frames(20, (i) => [hand(0.35 + i * 0.015, 0.6)]);
    out.pointers = calls.filter((c) => c[0] === "hand.pointer").length;
    await frames(10, [hand(0.6, 0.6)]);
    await frames(4, [hand(0.6, 0.6, ["index"])]); // a quick index curl: a tap
    await frames(15, [hand(0.6, 0.6)]);
    out.taps = calls.filter((c) => c[0] === "hand.button").map((c) => c.slice(1).join(" "));
    await frames(15, [hand(0.6, 0.6)], () => ({ label: "Thumbs Up" }));
    out.keys = calls.filter((c) => c[0] === "hand.key").map((c) => c.slice(1).join(" "));
    out.maxHands = HandTracker.getMaxHands(); // its one rule is for either hand

    // A touchscreen: a press held still is a long press, so a curl held still is a tap…
    const buttonsSince = (m) => calls.slice(m).filter((c) => c[0] === "hand.button").map((c) => c.slice(1).join(" "));
    let m = calls.length;
    await frames(20, [hand(0.6, 0.6, ["index"])]);
    await frames(10, [hand(0.6, 0.6)]);
    out.heldStill = buttonsSince(m);
    // …and it swipes once the hand moves with the finger curled.
    m = calls.length;
    await frames(4, [hand(0.6, 0.6, ["index"])]);
    await frames(10, (i) => [hand(0.6, 0.6 - i * 0.02, ["index"])]);
    await frames(10, [hand(0.6, 0.42)]);
    out.swipe = buttonsSince(m);
    // A hand kept low in the picture still reaches the top of the screen: pushed past the
    // bottom of the area it moves in, the area slides down with it.
    m = calls.length;
    await frames(10, (i) => [hand(0.6, 0.9 + i * 0.01)]);
    await frames(25, (i) => [hand(0.6, 1.0 - i * 0.022)]);
    await frames(8, [hand(0.6, 0.472)]);
    out.top = Math.min(...calls.slice(m).filter((c) => c[0] === "hand.pointer").map((c) => c[2]));
    // A flick: the open hand moved quickly up swipes up; brought back down just as quickly
    // straight after, it doesn't swipe down; a moment later, a flick down swipes down. Slow
    // movements don't swipe at all, nor does the hand jumping (here, between these steps).
    await frames(10, [hand(0.6, 0.6)]);
    m = calls.length;
    await frames(14, (i) => [hand(0.6, 0.6 - i * 0.02)]); // (as quick as moving the pointer up the screen in a second)
    await frames(10, [hand(0.6, 0.6)]);
    out.slowFlicks = calls.slice(m).filter((c) => c[0] === "hand.swipe").length;
    m = calls.length;
    await frames(5, (i) => [hand(0.6, 0.6 - i * 0.06)]);
    await frames(10, [hand(0.6, 0.36)]);
    await frames(5, (i) => [hand(0.6, 0.36 + i * 0.06)]);
    await frames(25, [hand(0.6, 0.6)]);
    await frames(5, (i) => [hand(0.6, 0.6 + i * 0.06)]);
    await frames(10, [hand(0.6, 0.84)]);
    const swipes = calls.slice(m).filter((c) => c[0] === "hand.swipe");
    out.flicks = swipes.map((c) => (c[2] > c[4] ? "up" : "down"));
    out.flickTaps = calls.slice(m).filter((c) => c[0] === "hand.button").length;
    out.flickInside = swipes.every((c) => [c[2], c[4]].every((y) => y >= 0.149 && y <= 0.851) && c[1] === c[3]);
    out.flickLength = Math.min(...swipes.map((c) => Math.abs(c[2] - c[4])));
    // Smaller flicks up straight one after the other, the hand coming back in between: each one
    // swipes up, coming back never swipes down.
    const swipesSince = (k) => calls.slice(k).filter((c) => c[0] === "hand.swipe").map((c) => (c[2] > c[4] ? "up" : "down"));
    await frames(25, [hand(0.6, 0.6)]);
    m = calls.length;
    for (let k = 0; k < 3; k++) {
      await frames(5, (i) => [hand(0.6, 0.6 - i * 0.04)]);
      await frames(6, (i) => [hand(0.6, 0.44 + i * 0.032)]);
    }
    await frames(5, [hand(0.6, 0.6)]);
    out.repeats = swipesSince(m);
    out.repeatTaps = buttonsSince(m).length;
    // The hand taken down and out of the picture isn't a flick, nor is it coming back in.
    m = calls.length;
    await frames(25, [hand(0.6, 0.6)]);
    await frames(9, (i) => [hand(0.6, 0.6 + i * 0.06)]);
    await frames(25, []);
    await frames(9, (i) => [hand(0.6, 1.08 - i * 0.06)]);
    await frames(25, [hand(0.6, 0.6)]);
    out.leaving = swipesSince(m);
    // The hand lifted for a flick down doesn't swipe up first; lifted and left there, it does (a slow
    // flick up). A flick down that ends out of the picture: coming back doesn't swipe up.
    await frames(25, [hand(0.6, 0.6)]);
    m = calls.length;
    await frames(6, (i) => [hand(0.6, 0.6 - i * 0.025)]);
    await frames(6, (i) => [hand(0.6, 0.475 + i * 0.06)]);
    await frames(30, [hand(0.6, 0.775)]);
    out.lifted = swipesSince(m);
    m = calls.length;
    await frames(6, (i) => [hand(0.6, 0.775 - i * 0.025)]);
    await frames(30, [hand(0.6, 0.65)]);
    out.slowUp = swipesSince(m);
    m = calls.length;
    await frames(5, (i) => [hand(0.6, 0.65 + i * 0.06)]);
    await frames(8, []);
    await frames(5, (i) => [hand(0.6, 0.89 - i * 0.06)]);
    await frames(25, [hand(0.6, 0.65)]);
    out.outOfView = swipesSince(m);
    // Tilted to the camera its fingers all look shorter: no curls, so the pointer goes on
    // following it; also while the camera takes it for the other hand for a moment.
    const tilted = (cx, cy, k, side = "Right") => ({ handedness: side, imageLandmarks: T.map(([x, y], i) => {
      const f = i < 5 ? i : i - ((i - 5) % 4);
      return { x: cx + T[f][0] + (x - T[f][0]) * k, y: cy + T[f][1] + (y - T[f][1]) * k, z: 0 };
    }) });
    await frames(10, (i) => [tilted(0.6, 0.6, 1 - i * 0.055)]);
    m = calls.length;
    await frames(12, (i) => [tilted(0.6 - i * 0.01, 0.6, 0.5)]);
    out.tiltedPointers = calls.slice(m).filter((c) => c[0] === "hand.pointer").length;
    await frames(8, (i) => [tilted(0.48 + i * 0.01, 0.6, 0.5, "Left")]);
    out.otherSidePointers = calls.slice(m).filter((c) => c[0] === "hand.pointer").length - out.tiltedPointers;
    out.tiltedTaps = buttonsSince(m).length;
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  // Any light (any-light.js): its rules on made-up cameras, their clock too; then on the page with a stand-in for its camera.
  const light = await cjs(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = { on: !!AnyLight.state() };
    // lit: how much of the light it needs for 30 pictures a second (as bright as they are now) there is.
    const scene = async ({ lit, seen = () => true, busy = false, behind = false }, looks) => {
      let t = 0, given = 0, at = { ev: 0, iso: null }, picture = { times: 1, soft: false };
      const sets = [], rate = () => (busy ? 15 : at.iso !== null ? 30 : Math.min(30, (30 * lit) / Math.pow(2, at.ev)));
      const rules = AnyLight.create({
        now: () => t, frames: () => Math.floor(given), treat: (p) => (picture = p),
        controls: () => ({ ev: { min: -2, max: 2 }, iso: { min: 100, max: 3200 } }),
        set: async (w) => { sets.push(w.iso === null ? w.ev : "by hand"); at = w; },
        measure: () => {
          const y = (behind ? 35 : 118) * Math.pow(2, at.ev / 2.2);
          return { mid: y, low: y / 2, bright: behind, seen: seen(at), hand: seen(at) ? y : null };
        },
      });
      for (let i = 0; i < looks; i++) { t += AnyLight.STEP_MS; given += (rate() * AnyLight.STEP_MS) / 1000; await rules.look(); }
      return [sets.join(), Math.round(rate()), Math.round(picture.times * 10) / 10, picture.soft ? "smoothed" : "as it is"].join(" | ");
    };
    out.lit = await scene({ lit: 2 }, 100);
    out.dim = await scene({ lit: 0.4 }, 100);
    out.dark = await scene({ lit: 0.15 }, 100);
    out.lost = await scene({ lit: 0.4, seen: (at) => at.ev === 0 }, 12);
    out.busy = await scene({ lit: 2, busy: true }, 100);
    out.behind = await scene({ lit: 20, behind: true }, 100);
    // The page's: 12 pictures a second until it's asked for darker ones. Its zoom is asked for again with them, and what
    // the hands are found in is brightened, its grain smoothed.
    const video = Object.assign(document.createElement("canvas"), { width: 64, height: 48, readyState: 4, videoWidth: 1280, videoHeight: 960 });
    const asked = [], told = [], c = video.getContext("2d");
    let given = 0, last = performance.now();
    const quick = () => asked.length > 0 && asked[asked.length - 1].exposureCompensation < 0;
    const paint = () => { c.fillStyle = quick() ? "#1e1e1e" : "#5a5a5a"; c.fillRect(0, 0, 64, 48); };
    video.getVideoPlaybackQuality = () => {
      const now = performance.now();
      given += ((now - last) * (quick() ? 30 : 12)) / 1000;
      last = now;
      return { totalVideoFrames: Math.floor(given) };
    };
    paint();
    const track = {
      getSettings: () => ({ frameRate: 30, zoom: 2 }),
      getCapabilities: () => ({ exposureMode: ["continuous", "manual"], exposureCompensation: { min: -2, max: 2, step: 0.1 } }),
      applyConstraints: async (w) => { asked.push(w.advanced[0]); paint(); },
    };
    AnyLight.start({ tracker: { ...HandTracker, getTrack: () => track, onHandLandmarks: (cb) => told.push(cb) }, video });
    const up = setInterval(() => told.forEach((cb) => cb({ hands: [hand(0.5, 0.6)] })), 100);
    const ready = () => quick() && /brightness/.test(HandTracker.getPictureFilter()) && AnyLight.state().fps >= 24;
    for (let i = 0; i < 100 && !ready(); i++) await sleep(100);
    await sleep(1000); // (nothing more is asked for after that)
    clearInterval(up);
    out.page = { asked, filter: HandTracker.getPictureFilter(), fps: Math.round(AnyLight.state().fps) };
    AnyLight.stop();
    HandTracker.setPictureFilter("");
    out.stopped = AnyLight.state() === null;
    return out;
    function hand(x, y) { return { imageLandmarks: Array.from({ length: 21 }, (_, i) => ({ x: x + (i % 5) * 0.02, y: y - (i % 4) * 0.03 })) }; }
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  controlWin.destroy();
  check("The hand mouse in any light: in a lit room the camera's left alone; in dim light it's asked for darker, quicker pictures, or set by hand; what loses the hand or doesn't help is taken back; with a window behind, brighter ones; grain's smoothed only where there's little light",
    light.on && light.lit === " | 30 | 1 | as it is" && light.dim === "-2 | 30 | 1 | smoothed" && /^-2,by hand[^|]* \| 30 \| 1 \| smoothed$/.test(light.dark) &&
      light.lost === "-2,0 | 12 | 1 | smoothed" && /^-2,by hand,0 \| 15 \| 1 \| as it is$/.test(light.busy) && /^1,2 \| 30 \| 1\.\d \| smoothed$/.test(light.behind),
    JSON.stringify(light));
  check("The hand mouse in any light, on the control window's page: a slow camera's asked for darker pictures (its zoom kept), and what the hands are found in is brightened, its grain smoothed",
    !!light.page && light.page.asked.length === 1 && JSON.stringify(light.page.asked[0]) === JSON.stringify({ exposureMode: "continuous", exposureCompensation: -2, zoom: 2 }) &&
      /^blur\(4\.0px\) brightness\((2\.[5-9]|3)/.test(light.page.filter) && light.page.fps >= 24 && light.stopped,
    JSON.stringify(light.page || light));
  check("The control window tracks with the camera and turns the hand mouse and gesture actions into taps and keys on the phone (a curl taps; Thumbs Up turns the volume up)",
    controlled.camera > 0 && controlled.mouse && controlled.pointers > 10 && (controlled.taps || []).includes("left click") && (controlled.keys || []).some((k) => /^volumeup/.test(k)),
    JSON.stringify(controlled));
  check("Control window on a touchscreen: one hand tracked (quicker); a curl held still taps rather than long-pressing; curled and moving drags; a hand low in the picture reaches the top",
    controlled.maxHands === 1 && (controlled.heldStill || []).join() === "left click" && (controlled.swipe || []).join() === "left down,left up" && controlled.top < 0.1,
    JSON.stringify({ maxHands: controlled.maxHands, heldStill: controlled.heldStill, swipe: controlled.swipe, top: controlled.top }));
  check("Control window: a quick flick of the open hand up swipes up and one down swipes down (inside the screen, away from its edges, no taps); the hand coming back doesn't swipe back, and slow movements or the hand jumping don't swipe",
    (controlled.flicks || []).join() === "up,down" && controlled.slowFlicks === 0 && controlled.flickTaps === 0 && controlled.flickInside,
    JSON.stringify({ flicks: controlled.flicks, slow: controlled.slowFlicks, taps: controlled.flickTaps, inside: controlled.flickInside }));
  check("Control window: lifting the hand for a flick down swipes down only, not up first; a slow flick up still swipes; a flick that ends out of the picture doesn't swipe up as the hand comes back",
    (controlled.lifted || []).join() === "down" && (controlled.slowUp || []).join() === "up" && (controlled.outOfView || ["?"]).length === 0,
    JSON.stringify({ lifted: controlled.lifted, slowUp: controlled.slowUp, outOfView: controlled.outOfView }));
  check("Control window: small flicks one after the other each swipe, more than a third of the screen, and the hand coming back or leaving the picture doesn't; tilted, or taken for the other hand, it's still followed, with no taps",
    (controlled.repeats || []).join() === "up,up,up" && controlled.repeatTaps === 0 && controlled.flickLength >= 0.4 && (controlled.leaving || ["?"]).length === 0 &&
      controlled.tiltedPointers >= 10 && controlled.otherSidePointers >= 6 && controlled.tiltedTaps === 0,
    JSON.stringify({ repeats: controlled.repeats, repeatTaps: controlled.repeatTaps, length: controlled.flickLength, leaving: controlled.leaving, tilted: controlled.tiltedPointers, otherSide: controlled.otherSidePointers, taps: controlled.tiltedTaps }));

  await js("document.querySelector('a[href=\"viewer.html\"]').click()");
  await sleep(1500);
  check("Recording Converter opens in place with a Back link", await js("location.pathname.endsWith('viewer.html') && !!document.querySelector('a.back-link[href=\"index.html\"]')"));

  // The converter on the phone: import the CSV and C3D just saved, convert, and save through Android.
  const viewerOpen = (name, file) => js(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(file).toString("base64"))}), (c) => c.charCodeAt(0));
    await RecordingViewer.openBytes(${JSON.stringify(name)}, bytes.buffer);
    await new Promise((r) => setTimeout(r, 300));
    return { hands: document.querySelectorAll(".hand-row").length, text: document.getElementById("results").innerText,
      error: (document.querySelector("#results .error") || {}).textContent || "" };
  })()`);
  const viewerSave = (name, count) => js(`(async () => {
    document.getElementById("exportName").value = ${JSON.stringify(name)};
    // Every motion format (not the videos: motion capture can be made into those too).
    document.querySelectorAll("#exportGrid input").forEach((i) => { i.checked = !i.disabled && !i.value.startsWith("video:"); });
    document.getElementById("exportBtn").click();
    for (let i = 0; i < 80 && document.querySelectorAll("#exportResults li").length < ${count}; i++) await new Promise((r) => setTimeout(r, 250));
    return { ok: document.querySelectorAll("#exportResults li.ok").length, share: document.querySelectorAll("#exportResults li button").length,
      label: document.getElementById("exportBtn").textContent };
  })()`);
  const csvView = await viewerOpen("rec.csv", find(".csv"));
  check("The converter imports the CSV on the phone", csvView.hands === 2 && !csvView.error, csvView.error);
  const csvSaved = await viewerSave("phone-from-csv", 9);
  check("…and saves all 8 formats from it through Android (9 files)", csvSaved.ok === 9 && csvSaved.share === 9 && csvSaved.label === "Save", JSON.stringify(csvSaved));
  // The app's own C3D and BVH hold hands: they open as those hands again, with every format.
  const c3dView = await viewerOpen("rec.c3d", find(".c3d"));
  check("The converter imports the app's C3D on the phone as both hands again", c3dView.hands === 2 && !c3dView.error, c3dView.error);
  const c3dSaved = await viewerSave("phone-from-c3d", 9);
  check("…and saves all 8 formats from it through Android (9 files)", c3dSaved.ok === 9, JSON.stringify(c3dSaved));
  const bvhView = await viewerOpen("rec-left.bvh", find("-left.bvh"));
  check("The converter imports a BVH on the phone (as its hand)", bvhView.hands === 1 && !bvhView.error, bvhView.error);
  const takMsg = await js(`(async () => {
    const input = document.getElementById("fileInput"), dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(8)], "Take1.tak"));
    input.files = dt.files;
    input.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 300));
    return (document.querySelector("#results .error") || {}).textContent || "";
  })()`);
  check("A .tak file on the phone explains it needs the Windows app with Motive", /Windows app/.test(takMsg) && /Motive/.test(takMsg), takMsg.slice(0, 90));

  // The converter on the phone: a WMV with sound (no phone plays it) previewed and converted with ffmpeg.wasm.
  const wmv = path.join(outDir, "phone-source.wmv");
  spawnSync(require("../electron/exporter.js").ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
    "-t", "2", "-c:v", "wmv2", "-b:v", "2M", "-c:a", "wmav2", "-shortest", wmv]);
  // …including the six video-native.js makes (the device's HEVC and AV1 encoders; uncompressed AVI and Y4M saved in parts).
  const viewerFormats = ["mp4", "avi", "mov", "mxf", "dv", "webp", "flv", "rm", "cfhd", "utvideo", "hevc", "av1", "av1mp4", "avif", "y4m", "rawavi"];
  const vv = await js(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(wmv).toString("base64"))}), (c) => c.charCodeAt(0));
    await RecordingViewer.openVideo(new File([bytes], "phone-source.wmv"));
    const v = document.getElementById("videoPreview");
    for (let i = 0; i < 200 && !(v.videoWidth > 0); i++) await new Promise((r) => setTimeout(r, 100));
    const preview = { width: v.videoWidth, meta: document.getElementById("videoMeta").textContent, label: document.getElementById("exportBtn").textContent };
    document.getElementById("exportName").value = "phone-viewer";
    document.querySelectorAll("#exportGrid input").forEach((i) => { i.checked = ${JSON.stringify(viewerFormats)}.includes(i.value); });
    document.getElementById("exportBtn").click();
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 0; i < 600 && !document.getElementById("exportProgress").hidden; i++) await new Promise((r) => setTimeout(r, 250));
    return { ...preview, ok: document.querySelectorAll("#exportResults li.ok").length, share: document.querySelectorAll("#exportResults li button").length,
      note: document.getElementById("exportNote").textContent };
  })()`);
  check(`The converter on the phone previews a WMV (converted) and converts it to ${viewerFormats.length} formats`, vv.width === 640 && vv.ok === viewerFormats.length && vv.share === viewerFormats.length,
    JSON.stringify(vv));
  const phoneFiles = await pullFiles(js);
  const viewerExports = verifyExports(outDir, "phone-viewer", viewerFormats, true);
  check("…each decodes as the right format, with the sound kept", viewerExports.ok && Object.keys(phoneFiles).some((n) => n.startsWith("phone-viewer")), viewerExports.summary);

  // A video chosen with the recordings picker (or dropped) opens as a video, not as motion data.
  const routed = await js(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(vids["phone.mp4"]).toString("base64"))}), (c) => c.charCodeAt(0));
    const input = document.getElementById("fileInput"), dt = new DataTransfer();
    dt.items.add(new File([bytes], "Holiday Clip.MP4", { type: "video/mp4" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change"));
    const v = () => document.getElementById("videoPreview");
    for (let i = 0; i < 100 && !(v() && v().videoWidth > 0); i++) await new Promise((r) => setTimeout(r, 100));
    return { video: !!v() && v().videoWidth, error: (document.querySelector("#results .error") || {}).textContent || "", accepts: /\.mp4/.test(input.accept) && /\.csv/.test(input.accept) };
  })()`);
  check("A video picked with Choose Recording opens as a video (no motion-data error)", routed.video === 640 && !routed.error && routed.accepts, JSON.stringify(routed));

  await checkRemoteFromPhone(win, js);
  await checkRemoteBluetoothNetwork(win, js);
  await checkPhoneAsRig(win, js);
  await checkIphoneApp();
  await checkIphoneRemote();
  await checkOwnApps();
  await checkTrackerPages();
  await checkNeckbandCamera();
}

// Hand Tracker on Android: Cluster Call and Cluster at the top of its page (the user, 2026-11-29: "add a page for cluster
// and cluster call in hand tracker both the site and the app the same way as recording converter and remote recording"),
// each opening in place with a way back, as the Recording Converter does; Cluster there without a Call tab of its own.
async function checkTrackerPages() {
  const win = new BrowserWindow({
    show: false, width: 412, height: 915, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  const errors = [];
  win.webContents.on("console-message", (...args) => {
    const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
    if (d.level === "error" || d.level === 3) errors.push(String(d.message).slice(0, 200));
  });
  win.webContents.on("preload-error", (_e, _p, err) => errors.push(String(err)));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const lands = (part) => new Promise((resolve) => {
    const done = () => {
      if (!win.webContents.getURL().includes(part)) return;
      win.webContents.off("did-finish-load", done);
      resolve(true);
    };
    win.webContents.on("did-finish-load", done);
    setTimeout(() => resolve(false), 15000);
  });
  const out = {};
  try {
    await win.loadURL(`app://${HOST}/index.html`);
    await sleep(2500);
    const link = (id) => `(() => { const a = document.getElementById(${JSON.stringify(id)}); return a && { shown: !a.hidden, href: a.getAttribute("href"), target: a.getAttribute("target"), text: a.textContent.trim() }; })()`;
    out.links = { call: await js(link("clusterCallLink")), cluster: await js(link("clusterLink")) };
    const back = `(() => { const b = document.querySelector("a.back-link"); return b ? { href: b.getAttribute("href"), text: b.textContent.trim() } : null; })()`;
    let landed = lands("cluster-call.html");
    await js('document.getElementById("clusterCallLink").click(); true');
    out.callOpened = await landed;
    await sleep(2000);
    out.call = await js(`({ at: location.pathname + location.search, back: ${back}, mode: window.__clusterCall ? window.__clusterCall.state().mode : null, me: document.getElementById("me").textContent, elsewhere: !document.getElementById("elsewhere").hidden })`);
    landed = lands("index.html");
    await js('document.querySelector("a.back-link").click(); true');
    out.callBack = await landed;
    await sleep(1500);
    landed = lands("cluster.html");
    await js('document.getElementById("clusterLink").click(); true');
    out.clusterOpened = await landed;
    await sleep(2000);
    out.cluster = await js(`({ at: location.pathname + location.search, back: ${back}, callTab: !document.getElementById("tabCall").hidden, title: document.querySelector("main > header h1").textContent,
      tracker: !document.getElementById("handTrackerLink").hidden })`);
    landed = lands("index.html");
    await js('document.querySelector("a.back-link").click(); true');
    out.clusterBack = await landed;
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    win.destroy();
  }
  out.errors = errors;
  const l = out.links || {}, c = out.call || {}, k = out.cluster || {};
  const tracker = { href: "index.html", text: "← Back to tracker" };
  check("Hand Tracker (Android): Cluster Call and Cluster at the top open in place (as the Recording Converter does), each with a way back to the tracker; Cluster there without a Call tab of its own (Hand Tracker's Cluster Call is beside it), nor a Hand Tracker ↗",
    !out.error && l.call && l.call.shown && l.call.target === null && l.call.href === "cluster-call.html?in=hand-tracker" && l.call.text === "Cluster Call" &&
      l.cluster && l.cluster.shown && l.cluster.target === null && l.cluster.href === "cluster.html?in=hand-tracker" && l.cluster.text === "Cluster" &&
      out.callOpened && c.at === "/cluster-call.html?in=hand-tracker" && JSON.stringify(c.back) === JSON.stringify(tracker) && c.mode === "idle" && c.me === "This device: Phone" && !c.elsewhere && out.callBack &&
      out.clusterOpened && k.at === "/cluster.html?in=hand-tracker" && JSON.stringify(k.back) === JSON.stringify(tracker) && !k.callTab && k.title === "Cluster" && k.tracker === false && out.clusterBack &&
      !errors.length,
    JSON.stringify(out));
}

// The camera of VITURE's Pro Neckband, which it doesn't list to apps (NeckbandCamera.java and assets/neckband-camera.js; the
// user, 2026-12-24: "make a way to bypass the limitations and make the camera usable"). Its Android half is stood in for
// here: what it sees is `picture`, packed as it hands it over (NV12, a JPEG's colours; whose it is, its width,
// its height and its time after it).
const neckband = { picture: null, size: [0, 0], status: 0, why: "", open: new Map(), asked: 0, place: null };
async function neckbandCamera({ who, w, place, close }) {
  neckband.asked++;
  if (!close) neckband.place = place;
  if (close || neckband.status) {
    neckband.open.delete(who);
    return close ? null : JSON.stringify({ who, status: neckband.status, why: neckband.why });
  }
  neckband.open.set(who, w);
  await sleep(33);
  if (!neckband.open.has(who)) return null;
  const end = Buffer.alloc(20);
  [who, ...neckband.size].forEach((n, i) => end.writeInt32BE(n, i * 4));
  end.writeBigInt64BE(BigInt(Math.round(performance.now() * 1000)), 12);
  return Buffer.concat([neckband.picture, end]);
}
function neckbandSees(dataUrl) {
  const image = nativeImage.createFromDataURL(dataUrl), { width: w, height: h } = image.getSize(), px = image.toBitmap({ scaleFactor: 1 }); // (blue, green, red, whole)
  const out = Buffer.alloc((w * h * 3) / 2);
  const mix = (i, r, g, b, plus) => Math.max(0, Math.min(255, Math.round(px[i + 2] * r + px[i + 1] * g + px[i] * b + plus)));
  for (let i = 0; i < w * h; i++) out[i] = mix(i * 4, 0.299, 0.587, 0.114, 0);
  for (let y = 0, at = w * h; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (y * w + x) * 4;
    out[at++] = mix(i, -0.168736, -0.331264, 0.5, 128);
    out[at++] = mix(i, 0.5, -0.418688, -0.081312, 128);
  }
  Object.assign(neckband, { picture: out, size: [w, h] });
}

async function checkNeckbandCamera() {
  // (seen through and clicked through: a window that's only hidden draws a picture a second)
  const open = async (url) => {
    const win = new BrowserWindow({
      show: false, width: 1098, height: 527, useContentSize: true, skipTaskbar: true,
      webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false },
    });
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.webContents.on("preload-error", (_e, _p, err) => console.log(`NOTE  ${err}`));
    await win.loadURL(url);
    win.showInactive();
    return { win, js: (code) => win.webContents.executeJavaScript(code, true) };
  };
  const until = `const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return null; }; const $ = (id) => document.getElementById(id);`;
  const page = (more = "") => `app://${HOST}/index.html?fakeapp=full&nocamera=1${more}`;
  const out = {}, colours = [[200, 40, 40], [40, 180, 60], [50, 60, 200], [230, 230, 230]];
  const says = `(async () => { ${until} return until(() => !$("stageMessage").hidden && $("stageMessage").querySelector("button") && [$("stageMessage").firstChild.textContent, ...[...$("stageMessage").querySelectorAll("button")].map((b) => b.textContent)]); })()`;
  const tracks = `(async () => { ${until} return !!(await until(() => HandTracker.getFPS() > 0 && $("stageMessage").hidden)); })()`;
  neckband.asked = 0;
  const main = await open(page());
  const { js } = main;
  try {
    // Any other phone or tablet: nothing of this is there.
    out.other = { says: await js(says), asked: neckband.asked };

    // Four colours, one to each corner; then a hand.
    const four = await js(`(() => { const c = document.createElement("canvas"); c.width = 640; c.height = 480; const g = c.getContext("2d");
      ${JSON.stringify(colours)}.forEach((rgb, i) => { g.fillStyle = "rgb(" + rgb + ")"; g.fillRect((i % 2) * 320, (i >> 1) * 240, 320, 240); }); return c.toDataURL(); })()`);
    neckbandSees(four);
    await main.win.loadURL(page("&neckband=1"));
    out.tracks = await js(tracks);
    const seenThere = `(async () => { const v = document.getElementById("video"), t = v.srcObject.getVideoTracks()[0], c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
      const g = c.getContext("2d"); g.drawImage(v, 0, 0); const at = (x, y) => [...g.getImageData(c.width * x, c.height * y, 1, 1).data].slice(0, 3);
      const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput").map((d) => d.label);
      return { size: [c.width, c.height], colours: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)], list, label: t.label, settings: t.getSettings(), asked: window.__fakeCapacitor.calls.filter((x) => x[0] === "camera.allow").length }; })()`;
    out.seen = await js(seenThere);
    const hand = await js(`(() => { ${DRAWN_HAND} const c = document.createElement("canvas"); c.width = 640; c.height = 480; drawHand(c.getContext("2d"), 640, 480); return c.toDataURL(); })()`);
    neckbandSees(hand);
    const foundThere = `(async () => { ${until} let n = 0; HandTracker.onHandLandmarks((p) => { n = p.hands.length ? n + 1 : 0; }); return !!(await until(() => n >= 5)); })()`;
    out.hand = await js(foundThere);

    // Opened a second time beside it, smaller, and let go of.
    const before = neckband.open.size;
    out.second = await js(`navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: "neckband-0" }, width: 320 } }).then((s) => (window.__second = s.getVideoTracks()[0]).readyState)`);
    out.both = [before, neckband.open.size, [...neckband.open.values()].pop()];
    out.stopped = await js(`(__second.stop(), __second.readyState)`);
    for (let i = 0; i < 30 && neckband.open.size > before; i++) await sleep(100);
    await sleep(300);
    out.left = neckband.open.size;

    // Taken by VITURE's hand gestures while it's used, and given back.
    Object.assign(neckband, { status: 409, why: "The neckband's own hand gestures are using it." });
    out.lost = await js(`(async () => { ${until} const t = $("video").srcObject.getVideoTracks()[0]; return !!(await until(() => t.readyState === "ended")); })()`);
    neckband.status = 0;
    out.again = await js(`(async () => { ${until} await new Promise((r) => setTimeout(r, 500)); let n = 0; HandTracker.onHandLandmarks((p) => { if (p.hands.length) n++; }); return !!(await until(() => n >= 3)); })()`);
    // (another app may have been given it: this one asks after it till it's touched)
    out.places = [neckband.place];
    await js(`document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
    await sleep(300);
    out.places.push(neckband.place);

    // Another app in front: taken by that one, the same track goes on when the page is back in view; and after 5 seconds out
    // of view it's let go of, not asked for again till then (Hand Tracker tries every few seconds), and hands are found again.
    const shown = (is) => js(`(Object.defineProperty(document, "hidden", { configurable: true, get: () => ${!is} }), document.dispatchEvent(new Event("visibilitychange")), true)`);
    const picture = `(async () => { ${until} const v = $("video"), at = v.currentTime, t = v.srcObject.getVideoTracks()[0]; return [t.readyState, !!(await until(() => v.currentTime > at, 3000))].join(); })()`;
    await shown(false);
    await sleep(300);
    out.places.push(neckband.place);
    neckband.status = 409;
    await sleep(500);
    out.behind = [neckband.open.size, await js(`document.getElementById("video").srcObject.getVideoTracks()[0].readyState`)].join();
    neckband.status = 0;
    await shown(true);
    out.back = await js(picture);
    out.places.push(neckband.place);
    await shown(false);
    const from = Date.now();
    while (neckband.open.size && Date.now() - from < 9000) await sleep(100);
    out.after = Date.now() - from;
    neckband.asked = 0;
    await sleep(6000);
    out.away = [neckband.open.size, neckband.asked];
    await shown(true);
    out.found = await js(`(async () => { ${until} const from = performance.now(); let n = 0; HandTracker.onHandLandmarks((p) => { if (p.hands.length) n++; }); return !!(await until(() => n >= 3, 6000)) && Math.round(performance.now() - from); })()`);

    // Taken before it's opened: said, and Retry opens it once it's free.
    neckband.status = 409;
    await main.win.loadURL(page("&neckband=1"));
    out.taken = await js(says);
    neckband.status = 0;
    const loaded = new Promise((r) => main.win.webContents.once("did-finish-load", r));
    await js(`(document.querySelector("#stageMessage button").click(), true)`);
    await loaded;
    out.retried = await js(tracks);

    // Not allowed.
    await main.win.loadURL(page("&neckband=1&refused=1"));
    out.refused = await js(says);

    // It can't be opened at all: what Android said is on the page, as it is. And a neckband whose page didn't get the
    // camera says why there.
    Object.assign(neckband, { status: 500, why: "The neckband's camera couldn't be opened: disabled (-10012); in Android's Java way: No available camera. (Neckband software 1, WebView 2)" });
    await main.win.loadURL(page("&neckband=1"));
    out.broken = await js(says);
    neckband.status = 0;
    await main.win.loadURL(page("&neckband=none"));
    out.without = await js(`(async () => { ${until} return until(() => /neckband/.test($("stageMessage").textContent) && [$("stageMessage").firstChild.textContent, ...[...$("stageMessage").querySelectorAll("button")].map((b) => b.textContent)]); })()`);

    // A WebView without MediaStreamTrackGenerator: a canvas's track, in its colours, and as many pictures.
    neckbandSees(four);
    await main.win.loadURL(page("&neckband=1&track=canvas"));
    out.canvas = { made: await js(`typeof MediaStreamTrackGenerator`), tracks: await js(tracks) };
    Object.assign(out.canvas, await js(seenThere));
    out.canvas.rate = await js(`(async () => { const v = $("video"); let n = 0; const count = () => (n++, v.requestVideoFrameCallback(count)); v.requestVideoFrameCallback(count); await new Promise((r) => setTimeout(r, 2000)); return n / 2; })()`.replace("$(", "document.getElementById("));
    neckbandSees(hand);
    out.canvas.hand = await js(foundThere);
    out.canvas.stopped = await js(`(async () => { ${until} const t = $("video").srcObject.getVideoTracks()[0]; t.stop(); return t.readyState; })()`);
    for (let i = 0; i < 30 && neckband.open.size; i++) await sleep(100);
    out.canvas.left = neckband.open.size;

    // Listed by its software after all: once in the list, and not twice.
    await main.win.loadURL(page("&neckband=listed").replace("&nocamera=1", ""));
    await js(tracks);
    out.listed = await js(`navigator.mediaDevices.enumerateDevices().then((all) => all.filter((d) => d.kind === "videoinput").map((d) => d.deviceId === "neckband-0"))`);
    await main.win.loadURL(page("&neckband=listed"));
    out.unseen = await js(`navigator.mediaDevices.enumerateDevices().then((all) => all.filter((d) => d.kind === "videoinput").map((d) => d.deviceId === "neckband-0"))`);

    // The other apps' pages open it as they do any.
    const other = async (url, press, video) => {
      const p = await open(`app://${HOST}/${url}&nocamera=1&neckband=1`);
      const got = await p.js(`(async () => { ${until} const b = ${JSON.stringify(press)} && (await until(() => { const e = document.querySelector(${JSON.stringify(press || "body")}); return e && e.offsetParent && !e.disabled && e; }, 8000)); if (b) b.click();
        return until(() => { const v = document.querySelector(${JSON.stringify(video)}); return v && v.videoWidth && [v.videoWidth, v.videoHeight, v.srcObject.getVideoTracks()[0].label].join(); }); })()`);
      p.win.destroy();
      return got;
    };
    [out.plants, out.call, out.signs] = await Promise.all([other("plant-namer.html?fakeapp=plants", "#plantStart [data-plant=camera]", "#plantBox video"), other("cluster-call.html?fakeapp=full", null, ".preview video"),
      other("sign-reader.html?fakeapp=signs", "#signStart [data-sign=camera]", "#signVideo")]);

    // Hand Mouse, and the window it controls the neckband itself in (the user, 2026-12-26: "Hand mouse for the neckband has
    // it's screen mirrored so your movements are flipped"): where the pointer is with the hand on the left of the picture,
    // then on its right.
    const handAt = (dx) => js(`(() => { ${DRAWN_HAND} const c = document.createElement("canvas"), g = c.getContext("2d"); c.width = 640; c.height = 480;
      g.fillStyle = "#4a525d"; g.fillRect(0, 0, 640, 480); g.translate(${dx}, 0); drawHand(g, 640, 480); return c.toDataURL(); })()`);
    const sides = [await handAt(-120), await handAt(120)];
    const mouse = async (url, start, turn = `$("mirrorToggle").click()`) => {
      const p = await open(url), begin = () => p.js(`(async () => { ${until} ${start} await until(() => HandTracker.getFPS() > 0); })()`);
      const shown = () => p.js(`[HandTracker.isMirrored(), (document.getElementById("mirrorToggle") || {}).textContent]`);
      try {
        await begin();
        const at = [];
        const pointer = async (side) => {
          neckbandSees(side);
          at.push(await p.js(`(async () => { ${until} let n = -5; HandTracker.onHandLandmarks((f) => { if (f.hands.length) n++; }); await until(() => n >= 15); return Math.round(window.__pointer() * 100) / 100; })()`));
        };
        if (url.includes("neckband")) for (const side of sides) await pointer(side);
        const mirrored = await shown();
        // Turned round with Mirrored: the pointer too; remembered for this camera; and back.
        const press = () => p.js(`(async () => { ${until} ${turn}; })()`);
        await press();
        const turned = await shown();
        if (url.includes("neckband")) await pointer(sides[1]);
        await p.win.loadURL(url);
        await begin();
        const again = await shown();
        await press();
        return { mirrored, at, turned, again, back: await shown() };
      } finally {
        p.win.destroy();
      }
    };
    const pc = `let x = -1; Object.assign(mobile.pc, { start: async () => true, pointer: (nx) => (x = nx) }); window.__pointer = () => x; $("mouseHand").value = "either"; $("mouseHand").dispatchEvent(new Event("change")); await HandMouse.choose("pc"); PcControl.setMouse(true);`;
    const itself = `window.__pointer = () => (__fakeCapacitor.calls.filter((c) => c[0] === "hand.pointer").pop() || [0, -1])[1];`;
    const window_ = `app://${HOST}/phone-control.html?settings=${encodeURIComponent(JSON.stringify({ hand: "either", reach: "0.55" }))}`;
    const turnItself = `PhoneControl.mirror(!HandTracker.isMirrored())`, there = "app://hand-mouse/index.html?fakeapp=mouse&nocamera=1&neckband=1";
    out.mouse = { pc: await mouse(there, pc), itself: await mouse(`${window_}&nocamera=1&neckband=1`, itself, turnItself),
      phone: await mouse("app://hand-mouse/index.html?fakeapp=mouse", pc), phoneItself: await mouse(window_, itself, turnItself) };
    // This phone's page: the choice goes to the window as it starts, and at once while it's on.
    const p = await open(there);
    out.window = await p.js(`(async () => { ${until} const said = () => $("mirrorToggle").hidden ? "hidden" : $("mirrorToggle").textContent, r = [said()];
      const started = (n) => until(() => { const c = __fakeCapacitor.calls.filter((c) => c[0] === "phoneControl.start"); return c.length === n && [JSON.parse(c[n - 1][1]).mirror]; });
      await HandMouse.choose("phone"); r.push((await started(1))[0], said());
      $("mirrorToggle").click(); r.push(...__fakeCapacitor.calls.filter((c) => c[0] === "phoneControl.mirror").pop(), said());
      history.back(); await until(() => !HandMouse.mode());
      HandMouse.choose("phone"); r.push(said(), (await started(2))[0]); $("mirrorToggle").click(); r.push(said());
      return r; })()`);
    p.win.destroy();
  } catch (err) {
    out.error = String((err && err.stack) || err).slice(0, 600);
  } finally {
    main.win.destroy();
    neckband.status = 0;
  }
  const { seen = {}, other = {}, canvas = {}, broken = [], without = [] } = out, detail = JSON.stringify(out);
  check("The Pro Neckband's own camera, which Android doesn't list there, is a camera of Hand Tracker's page like any other: listed, opened by itself, in its own colours, and hands are found in it",
    !out.error && out.tracks && JSON.stringify(seen.size) === "[640,480]" && seen.colours.every((c, i) => c.every((v, k) => Math.abs(v - colours[i][k]) <= 8)) && JSON.stringify(seen.list) === '["Neckband\'s camera"]' &&
      seen.label === "Neckband's camera" && seen.settings.facingMode === "environment" && seen.settings.width === 640 && seen.asked >= 1 && out.hand, detail);
  check("...opened twice at once and one let go of; taken by its own hand gestures and given back, it goes on by itself; taken or not allowed at the start, it says so, and Retry opens it",
    !out.error && out.second === "live" && out.both.join() === "1,2,320" && out.stopped === "ended" && out.left === 1 && out.lost && out.again && /own hand gestures are using it/.test(out.taken) && out.taken.includes("Retry") && out.retried && /denied/.test(out.refused), detail);
  check("...behind another app that wants it, it waits and goes on once it's in view again; out of view for 5 seconds it lets go of it, and is back with it as soon as it's looked at; put out of it, it asks after the other app till it's touched",
    !out.error && out.places.join() === "1,2,0,2" && out.behind === "0,live" && out.back === "live,true" && out.after > 4500 && out.after < 6500 && out.away[0] === 0 && out.away[1] <= 4 && out.found > 0 && out.found < 3000, detail);
  check("...when it can't be opened at all, the page says what Android answered and with which software; a page that didn't get it says so too, not that there's no camera",
    !out.error && broken[0] === "The neckband's camera couldn't be opened: disabled (-10012); in Android's Java way: No available camera. (Neckband software 1, WebView 2)" && broken.includes("Retry") &&
      without[0] === "The neckband's camera can't be used here. The page didn't take it. (Neckband software 1, WebView 2)" && without.includes("Retry"), detail);
  check("...in a WebView without MediaStreamTrackGenerator it's there all the same, in its own colours, and let go of when stopped; listed by its software after all, it's in the list once",
    !out.error && canvas.made === "undefined" && canvas.tracks && JSON.stringify(canvas.size) === "[640,480]" && canvas.colours.every((c, i) => c.every((v, k) => Math.abs(v - colours[i][k]) <= 8)) &&
      canvas.label === "Neckband's camera" && canvas.settings.width === 640 && canvas.rate >= 10 && canvas.hand && canvas.stopped === "ended" && canvas.left === 0 &&
      out.listed.length >= 1 && !out.listed.includes(true) && JSON.stringify(out.unseen) === "[true]", detail);
  check("...the plant namer, Sign Reader and Cluster Call open it too; on any other device nothing of it is there",
    !out.error && out.plants === "640,480,Neckband's camera" && /^\d+,\d+,Neckband's camera$/.test(out.signs || "") && out.call === "640,480,Neckband's camera" && other.asked === 0 && /No camera/.test(other.says), detail);
  const m = out.mouse || {}, follows = (r) => r && r.at[0] >= 0 && r.at[0] < 0.4 && r.at[1] > 0.6;
  check("...Hand Mouse, and the window it controls the neckband itself in, show it as it is, not mirrored: it looks where you do, so your hand moved right moves the pointer right; a phone's own camera is still shown as a mirror is",
    !out.error && follows(m.pc) && follows(m.itself) && !m.pc.mirrored[0] && !m.itself.mirrored[0] && m.phone.mirrored[0] && m.phoneItself.mirrored[0], JSON.stringify(out.error || m));
  const is = (state, on) => JSON.stringify(state) === JSON.stringify([on, `Mirrored: ${on ? "ON" : "OFF"}`]);
  check("...its Mirrored turns the picture and the pointer round, is remembered for that camera, and turns back; on This phone's page it goes to the window it's controlled in, at once while that's on",
    !out.error && [[m.pc, false], [m.phone, true]].every(([r, on]) => is(r.mirrored, on) && is(r.turned, !on) && is(r.again, !on) && is(r.back, on)) && m.pc.at[2] < 0.4 && m.pc.at[2] >= 0 &&
      m.itself.turned[0] && m.itself.at[2] < 0.4 && !m.phoneItself.turned[0] &&
      JSON.stringify(out.window) === JSON.stringify(["hidden", false, "Mirrored: OFF", "phoneControl.mirror", true, "Mirrored: ON", "Mirrored: ON", true, "Mirrored: OFF"]), JSON.stringify(out.error || { m, window: out.window }));
}

// The models on a 32-bit page (wasm-memory.js; found on VITURE's Pro Neckband, 2026-12-24). First ONNX Runtime itself, in a
// worker whose WebAssembly.Memory is as one has it there: 4 GB can't be set aside, so what may grow to that much can't grow
// at all, and no single piece is bigger than `room` MB. The model: MediaPipe's of a hand (28 MB). Or it's an iPhone's
// (refuses): what may grow past the room is refused outright (Sign Reader's networks there, 2026-12-25).
async function check32BitMemory(js) {
  // (as a 32-bit page's: such a page can't have a text of 2^28 characters, this one can't have one of 2^29)
  const file = fs.readFileSync(path.join(ROOT, "wasm-memory.js"), "utf8"), there = file.replace("i < 28", "i < 29");
  const reader = Number((fs.readFileSync(path.join(ROOT, "readable-text-worker.js"), "utf8").match(/self\.WASM_MB = (\d+);/) || [])[1]);
  const run = (helped, room, refuses = false) => js(`new Promise((resolve) => {
    const at = (f) => new URL(f, location.href).href, dist = at("vendor/onnxruntime-web/dist/");
    const code = "const Real = WebAssembly.Memory;" +
      "WebAssembly.Memory = function (d) { if (d.initial > ${room} * 16) throw new RangeError('WebAssembly.Memory(): could not allocate memory');" +
      "  if (${refuses} && d.maximum > ${room} * 16) throw new RangeError('Out of memory');" +
      "  return new Real(d.maximum > ${room} * 16 ? { ...d, maximum: d.initial } : d); };" +
      "self.ORT_MB = 96; importScripts(" + (${helped} ? JSON.stringify(at("wasm-memory.js")) + ", " : "") + JSON.stringify(dist + "ort.wasm.min.js") + ", " + JSON.stringify(at("tflite-onnx.js")) + ");" +
      "ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = " + JSON.stringify(dist) + ";" +
      "fetch(" + JSON.stringify(at("vendor/@mediapipe/hands/hand_landmark_lite.tflite")) + ").then((r) => r.arrayBuffer())" +
      "  .then((b) => ort.InferenceSession.create(TfliteOnnx.convert(new Uint8Array(b)).model, { executionProviders: ['wasm'] }))" +
      "  .then((s) => postMessage('loaded, ' + s.outputNames.length + ' outputs'), (e) => postMessage(String(e.message || e)));";
    const worker = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
    const done = (said) => (worker.terminate(), resolve(said));
    worker.onmessage = (e) => done(e.data);
    worker.onerror = (e) => done("error: " + e.message);
    setTimeout(() => done("no answer"), 30000);
  })`);
  const [before, plenty, little, none, refused, iphone] = await Promise.all([run(false, 200), run(true, 200), run(true, 70), run(true, 20), run(false, 200, true), run(true, 200, true)]);
  check("The models run on the processor get their memory on a 32-bit page too (many a phone's WebView, VITURE's neckband): all they ask for, or as near to it as there's room for; where there's none it's said",
    /bad_alloc/.test(before) && /^loaded, \d/.test(plenty) && little === plenty && /bad_alloc/.test(none), JSON.stringify({ before, plenty, little, none }));
  check("...and on an iPhone's, whose browser refuses memory that may grow to 4 GB once the trackers have theirs",
    /Out of memory/.test(refused) && iphone === plenty, JSON.stringify({ refused, iphone }));
  // Where such a page has room for more, no more is taken than that: ONNX Runtime's memory, and that of MediaPipe's own hand
  // tracker (128 MB at most, it asks for 2 GB), which finds a drawn hand in it. On this page nothing's changed.
  const kept = await js(`(async () => {
    const w = document.body.appendChild(document.createElement("iframe")).contentWindow, d = w.document, at = (f) => new URL(f, location.href).href;
    const plain = [w.WebAssembly.Memory, w.WebAssembly.instantiateStreaming], out = {};
    w.eval(${JSON.stringify(file)});
    out.untouched = w.WebAssembly.Memory === plain[0] && w.WebAssembly.instantiateStreaming === plain[1];
    w.ORT_MB = 96;
    w.eval(${JSON.stringify(there)});
    const asked = { initial: 256, maximum: 65536, shared: true }, m = new w.WebAssembly.Memory(asked);
    out.ort = m.buffer.byteLength / 2 ** 20;
    out.ortGrows = true;
    try { m.grow(1); } catch { out.ortGrows = false; }
    const was = w.WebAssembly.instantiate;
    let memory = null;
    w.WebAssembly.instantiate = async (...a) => {
      const got = await was.apply(w.WebAssembly, a);
      memory = Object.values(got.instance.exports).find((x) => x instanceof plain[0]) || memory;
      return got;
    };
    await new Promise((ok, no) => d.head.append(Object.assign(d.createElement("script"), { src: at("vendor/@mediapipe/hands/hands.js"), onload: ok, onerror: () => no(new Error("no hands.js")) })));
    const hands = new w.Hands({ locateFile: (f) => at("vendor/@mediapipe/hands/" + f) });
    hands.setOptions({ maxNumHands: 2, modelComplexity: 0, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
    hands.onResults((r) => (out.hands = r.multiHandLandmarks.length));
    ${DRAWN_HAND}
    const c = document.createElement("canvas");
    [c.width, c.height] = [640, 480];
    drawHand(c.getContext("2d"), 640, 480);
    for (let i = 0; i < 10 && !out.hands; i++) await hands.send({ image: c });
    out.mediapipe = memory && Math.round(memory.buffer.byteLength / 2 ** 20);
    out.mediapipeMost = 0;
    try { for (; memory; memory.grow(16)) out.mediapipeMost = Math.round(memory.buffer.byteLength / 2 ** 20); } catch {}
    w.frameElement.remove();
    // (the text reader, its file in its own script: its engine started in a worker)
    out.reader = await new Promise((resolve) => {
      const code = "self.WASM_MB = ${reader};" + ${JSON.stringify(there)} + ";const was = WebAssembly.instantiate; let memory = null;" +
        "WebAssembly.instantiate = async (...a) => { const got = await was.apply(WebAssembly, a); memory = Object.values(got.instance.exports).find((x) => x instanceof WebAssembly.Memory); return got; };" +
        "importScripts(" + JSON.stringify(at("vendor/tesseract.js-core/tesseract-core-simd-lstm.wasm.js")) + ");" +
        "TesseractCore({}).then(() => { try { for (;;) memory.grow(16); } catch {} postMessage(memory.buffer.byteLength / 2 ** 20); }).catch((e) => postMessage(String(e.message || e)));";
      const worker = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
      const done = (said) => (worker.terminate(), resolve(said));
      worker.onmessage = (e) => done(e.data);
      worker.onerror = (e) => done("error: " + e.message);
      setTimeout(() => done("no answer"), 20000);
    });
    return out;
  })()`).catch((e) => ({ error: String(e.message || e) }));
  check("...and take no more than that where there's more: ONNX Runtime 96 MB of the 4 GB it asks for, MediaPipe's hand tracker 128 of its 2 GB at most (a drawn hand's found), the text reader 256 of its 2; on a 64-bit page nothing changes",
    there !== file && kept.untouched && kept.ort === 96 && !kept.ortGrows && kept.hands === 1 && kept.mediapipe >= 16 && kept.mediapipeMost > 110 && kept.mediapipeMost <= 128 &&
      reader === 256 && kept.reader > 238 && kept.reader <= 256, JSON.stringify(kept));
  const first = { "index.html": 0, "hand-mouse.html": 0, "camera-tile.html": 0, "phone-control.html": 0, "body-finder-worker.js": 0, "sound-classifier-worker.js": 0, "readable-text-worker.js": 0 };
  for (const f of Object.keys(first)) first[f] = /(src="wasm-memory\.js"><\/script>\r?\n<script src="node_modules\/@mediapipe\/hands\/hands\.js"|importScripts\("wasm-memory\.js", "node_modules\/(@mediapipe|tesseract\.js)\/)/.test(fs.readFileSync(path.join(ROOT, f), "utf8"));
  // (the bodies' and faces' worker loads MediaPipe's library when it's first wanted, from where the app keeps it: app-parts.js)
  const bodies = fs.readFileSync(path.join(ROOT, "body-finder-worker.js"), "utf8").split(/^importScripts\("wasm-memory\.js"\);/m);
  first["body-finder-worker.js"] = bodies.length === 2 && !/importScripts\(/.test(bodies[0]) && bodies[1].includes("importScripts(here(`${at.tasks}vision_bundle.js`))");
  check("...it's loaded before MediaPipe by each page with its hand tracker, and by the workers with its bodies, faces and sounds, and before the text reader", Object.values(first).every(Boolean), JSON.stringify(first));
  // Each worker says how much, and loads it before ONNX Runtime.
  const workers = ["hands-cpu-worker.js", "object-finder-worker.js", "plant-namer-worker.js", "second-look-worker.js", "sign-reader-worker.js"];
  const asks = workers.map((f) => (fs.readFileSync(path.join(ROOT, f), "utf8").match(/self\.ORT_MB = (\d+);.*\r?\nimportScripts\("wasm-memory\.js", "node_modules\/onnxruntime-web\/dist\/ort\.wasm\.min\.js"/) || [])[1]);
  const lists = [path.join(ROOT, "www"), MOUSE_WWW, PLANTS_WWW, SIGNS_WWW].map((dir) => fs.existsSync(path.join(dir, "wasm-memory.js")));
  check("...each of their workers asks for what its model takes, in every app that has one", asks.every((mb) => Number(mb) >= 64) && Number(asks[2]) >= 176 && lists.every(Boolean), JSON.stringify({ asks, lists }));
}

// The plant namer's model and names and Sign Reader's models, in the checks' cache (filled once from their releases, each
// file checked), where fake-capacitor.js's CapacitorHttp finds them.
async function cacheModels() {
  const crypto = require("crypto");
  const { MODELS } = require("../sentry-models.js");
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const cache = path.join(os.tmpdir(), "hand-tracker-check-cache");
  for (const m of Object.values(MODELS).filter((m) => m.site)) {
    const file = path.join(cache, m.name);
    const have = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (have && sha(have) === m.sha256) continue;
    const res = await fetch(m.url);
    const got = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    if (!got || sha(got) !== m.sha256) throw new Error(`${m.name}: ${res.ok ? "not whole" : res.status}`);
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(file, got);
  }
  return MODELS;
}

// The plant namer (a beta: plant-namer.js) on a phone. Hand Tracker's page: its switch (for the 🌿 on its cameras) off at
// first, no card, and Plant & Fungus Namer's page linked at the top, opened in place. That page (plant-namer.html), with
// the way back to the tracker: a photo it never trained on (CC0, iNaturalist: Pacific poison oak) opened, its model and
// names downloaded by the app's own request (Capacitor's CapacitorHttp, stood in for by fake-capacitor.js) and kept in
// the app's storage, over a gap in the connection; run from the APK's bundle (its worker's ONNX Runtime from vendor/),
// the photo named; a tap opens the tall window full screen, where a tap names that spot, and Back goes back to the
// window; the camera, its back one asked for, and its other one.
// Picture in picture on a phone (small-picture.js: the user, 2026-12-23), with real touches: dragged with a finger, a
// corner pulled, pinched with two, the page standing still; where it was once the app's started again; inside a phone
// turned on its side; a camera's ⚙ (a phone has one camera at a time: the main picture waits, then carries on); ✕.
async function checkSmallPicturePhone(win, js) {
  const dbg = win.webContents.debugger, near = (x, y, tol = 1.5) => Math.abs(x - y) <= tol;
  dbg.attach("1.3");
  const touch = (type, points) => dbg.sendCommand("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (x, y, dx, dy) => {
    await touch("touchStart", [[x, y]]);
    for (let i = 1; i <= 6; i++) await touch("touchMove", [[x + (dx * i) / 6, y + (dy * i) / 6]]);
    await touch("touchEnd", []);
    await sleep(150);
    return js("({ ...SmallPicture.state().box, scrolled: scrollY })");
  };
  const shot = async (name) => {
    const dir = path.join(os.tmpdir(), "hand-tracker-check-phone");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `small-picture-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const HELP = `const $ = (id) => document.getElementById(id), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), st = () => SmallPicture.state();
    const until = async (fn, ms = 12000) => { for (let t = 0; t < ms; t += 50) { let v = null; try { v = fn(); } catch {} if (v) return v; await sleep(50); } return null; };`;
  const look = `(async () => {${HELP}
    await until(() => window.SmallPicture && HandTracker.getFPS() > 0, 30000);
    $("moreSettings").open = true;
    await sleep(100);
    $("showBar").scrollIntoView({ block: "center" });
    await until(() => st().shown);
    await sleep(250);
    return { ...st(), room: { w: document.documentElement.clientWidth, h: innerHeight }, scrolled: scrollY, wide: document.documentElement.scrollWidth, side: $("smallPicture").dataset.side, end: $("smallPicture").dataset.end };
  })()`;
  try {
    const off = await js(`(() => { const t = document.getElementById("smallPictureToggle"), was = t.textContent; t.click(); return was; })()`);
    const a = await js(look), b0 = a.box || {};
    await shot("phone");
    const moved = await swipe(b0.x + b0.w / 2, b0.y + b0.h / 2, -90, -260);
    // The corner towards the screen's middle pulled (its place says which: it's drawn there).
    const at = await js("({ side: document.getElementById('smallPicture').dataset.side, end: document.getElementById('smallPicture').dataset.end })");
    const left = at.side === "right", top = at.end === "bottom";
    const pulled = await swipe(left ? moved.x + 8 : moved.x + moved.w - 8, top ? moved.y + 8 : moved.y + moved.h - 8, left ? -48 : 48, top ? -27 : 27);
    const cx = pulled.x + pulled.w / 2, cy = pulled.y + pulled.h / 2;
    await touch("touchStart", [[cx, cy - 20]]);
    await touch("touchStart", [[cx, cy - 20], [cx, cy + 20]]);
    for (let i = 1; i <= 5; i++) await touch("touchMove", [[cx, cy - 20 - i], [cx, cy + 20 + i]]);
    await touch("touchEnd", []);
    await sleep(200);
    const pinched = await js("({ ...SmallPicture.state().box, scrolled: scrollY })");
    check("Picture in picture on a phone: about half the screen's width at first, inside it; dragged with a finger, a corner pulled, pinched with two, each as far as the fingers went, and the page doesn't scroll",
      off === "Picture in picture: OFF" && a.shown === "main" && a.wide <= a.room.w + 1 && b0.w > a.room.w * 0.35 && b0.w < a.room.w * 0.55 && near(b0.x + b0.w, a.room.w - 6) && near(b0.y + b0.h, a.room.h - 6) &&
        near(moved.x, b0.x - 90) && near(moved.y, b0.y - 260) && near(moved.w, b0.w) && near(pulled.w, moved.w + 48, 3) && near(left ? pulled.x + pulled.w : pulled.x, left ? moved.x + moved.w : moved.x) &&
        near(pinched.w, Math.min(a.room.w - 12, pulled.w * 1.25), 3) && [moved, pulled, pinched].every((x) => x.scrolled === a.scrolled), JSON.stringify({ a, moved, at, pulled, pinched }));

    // The app started again: on, where it was and as big. The phone on its side, and back.
    const loaded = new Promise((r) => win.webContents.once("did-finish-load", r));
    win.webContents.reload();
    await loaded;
    const again = await js(look), size = win.getContentSize();
    win.setContentSize(915, 412);
    await sleep(700);
    const side = await js(`(async () => {${HELP} await until(() => st().shown); return { ...st(), room: { w: document.documentElement.clientWidth, h: innerHeight } }; })()`);
    win.setContentSize(...size);
    await sleep(700);
    const back = await js(look), g = again.box || {}, s = side.box || {}, k = back.box || {};
    check("Picture in picture on a phone: still on once the app's started again, where it was and as big; inside the screen of a phone turned on its side, and back where it was upright again",
      again.on && again.shown === "main" && near(g.w, pinched.w, 2) && near(g.x, pinched.x, 2) && near(g.y, pinched.y, 2) && side.room.w > side.room.h && s.x >= 5 && s.y >= 5 && s.x + s.w <= side.room.w - 5 && s.y + s.h <= side.room.h - 5 &&
        near(k.w, g.w, 2) && near(k.x, g.x, 2) && near(k.y, g.y, 2), JSON.stringify({ pinched, again, side, back }));

    // A camera's ⚙: that camera in it, the main picture waiting; then on as it was. A main setting: likewise.
    const c = await js(`(async () => {${HELP}
      const out = {}, gear = () => document.querySelector("#camerasRows button[data-open]"), frames = () => document.querySelectorAll("#multiCamGrid iframe").length;
      const press = () => { gear().focus({ preventScroll: true }); gear().click(); };
      const count = async (ms) => { let n = 0; const stop = HandTracker.onHandLandmarks(() => n++); await sleep(ms); if (typeof stop === "function") stop(); return n; };
      $("camerasCard").scrollIntoView({ block: "start" });
      out.found = !!(await until(gear, 15000));
      if (!out.found) return out;
      press();
      out.open = await until(() => (st().shown === "camera" && HandTracker.isPaused() ? { id: st().id === gear().dataset.open, active: MultiCamera.isActive(), big: !$("wrap").hidden, frames: frames() } : null));
      await sleep(1500);
      press();
      out.closed = await until(() => (st().shown === "main" && !HandTracker.isPaused() && !frames() ? { previewing: MultiCamera.previewing() } : null));
      out.runs = await count(1500);
      // Paused by hand beforehand: it stays so.
      $("pauseToggle").click();
      await until(() => HandTracker.isPaused());
      press();
      await until(() => st().shown === "camera");
      press();
      await until(() => st().shown === "main" && !frames());
      out.stillPaused = HandTracker.isPaused();
      $("pauseToggle").click();
      out.resumed = !!(await until(() => !HandTracker.isPaused()));
      out.badge = { hidden: $("pauseBadge").hidden, button: $("pauseToggle").firstChild.textContent };
      await sleep(400); // (the screenshot after it: the page drawn again)
      return out;
    })()`).catch((err) => ({ error: String((err && err.message) || err) }));
    await shot("phone-camera");
    // ✕, tapped.
    const x = await js("(() => { const r = document.querySelector('#smallPicture button').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()");
    await touch("touchStart", [x]);
    await touch("touchEnd", []);
    await sleep(300);
    const ended = await js("({ on: SmallPicture.state().on, shown: SmallPicture.state().shown, label: document.getElementById('smallPictureToggle').textContent, kept: JSON.parse(localStorage.getItem('hand-tracker:prefs')).smallPicture.on })");
    await js("window.scrollTo(0, 0); document.getElementById('moreSettings').open = false; true");
    check("Picture in picture on a phone: a camera's ⚙ shows that camera, the main picture waiting meanwhile (a phone has one camera at a time) and carrying on after, or still paused if it was; ✕ tapped turns it off",
      c.found && c.open && c.open.id && c.open.active === false && c.open.big && c.open.frames === 1 && c.closed && c.closed.previewing === null && c.runs >= 5 && c.stillPaused && c.resumed &&
        !ended.on && ended.shown === null && /OFF/.test(ended.label) && ended.kept === false, JSON.stringify({ c, ended }));
  } finally {
    dbg.detach();
  }
}

async function checkPlantNamerPhone(js) {
  let out = {}, win = null, MODELS = null;
  const limit = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} didn't answer in ${ms / 1000} s`)), ms))]);
  try {
    MODELS = await cacheModels();
    const photo = fs.readFileSync(path.join(__dirname, "fixtures", "poison-oak-cc0.jpg")).toString("base64");
    win = new BrowserWindow({
      show: false, width: 412, height: 915, useContentSize: true,
      webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false, disableHtmlFullscreenWindowResize: true },
    });
    win.webContents.on("console-message", (...args) => {
      const d = args[0] && typeof args[0].message === "string" ? args[0] : { message: args[2] };
      if (/^PLANT-STEP /.test(d.message)) console.log(`NOTE  ${d.message} at ${new Date().toLocaleTimeString()}`);
    });
    win.webContents.on("render-process-gone", (_event, d) => console.log(`NOTE  The plant namer's page ended (${d.reason}, ${d.exitCode}) at ${new Date().toLocaleTimeString()}.`));
    await win.loadURL(`app://${HOST}/plant-namer.html`);
    const pjs = (code) => win.webContents.executeJavaScript(code, true);
    out = await limit(pjs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const step = (s) => (window.__plantStep = s, console.log("PLANT-STEP " + s));
      step("start");
      await until(() => window.PlantsPage);
      const appFetch = mobile.fetchBytes;
      let gap = 0, tries = 0; // (its lookups failing, as a phone's do while it changes its Wi-Fi)
      mobile.fetchBytes = async (url) => {
        tries++;
        if (gap-- > 0) throw new Error('Unable to resolve host "github.com": No address associated with hostname');
        step("fetch " + url.split("/").pop());
        const b = await appFetch(url);
        step("fetched " + b.length);
        return b;
      };
      // (a copy kept from a run before is let go: this one downloads it)
      await new Promise((resolve) => {
        const req = indexedDB.open("hand-tracker-models", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("files");
        req.onsuccess = () => {
          const tx = req.result.transaction("files", "readwrite");
          tx.objectStore("files").delete(${JSON.stringify(MODELS.plants.name)});
          tx.objectStore("files").delete(${JSON.stringify(MODELS.plantNames.name)});
          tx.oncomplete = tx.onerror = () => (req.result.close(), resolve());
        };
        req.onerror = () => resolve();
      });
      const back = document.querySelector("a.back-link");
      const out = { title: document.title, back: back && back.getAttribute("href"), ownApp: PlantsPage.ownApp, start: !$("plantStart").hidden };
      const res = () => ((document.querySelector("#plantView .pn-result") || {}).textContent || "").trim();
      const bar = () => [...document.querySelectorAll("#plantView .pn-bar button")].filter((b) => b.offsetParent).map((b) => b.textContent).join();
      const overlay = () => document.querySelector("#plantView .pn-overlay");
      const st = () => PlantsPage.state();
      const tapAt = (el, x, y) => {
        const r = PlantNamerUI.shownRect(el);
        overlay().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: r.left + r.width * x, clientY: r.top + r.height * y }));
      };
      // (the user, 2026-12-23: naming it, just as the phone changed its Wi-Fi, said this error and stayed at it until
      // Name the middle was tapped a minute later: a tap tries again at once, and it goes on by itself over the gap)
      step("gap");
      const patience = SentryModels.PATIENCE.ms;
      SentryModels.PATIENCE.ms = 0;
      gap = 1;
      PlantsPage.openFile(new File([Uint8Array.from(atob("${photo}"), (c) => c.charCodeAt(0))], "poison-oak.jpg", { type: "image/jpeg" }));
      out.gapSaid = await until(() => /couldn't get ready/.test(res()) && res(), 12000);
      out.gapHeld = tries === 1;
      const tall = $("plantBox").getBoundingClientRect();
      out.tall = { share: tall.height / innerHeight, scrolls: document.documentElement.scrollWidth > innerWidth, bar: bar() };
      tapAt($("plantPhoto"), 0.5, 0.5);
      const f = $("plantBox").getBoundingClientRect();
      out.full = { on: st().full, fills: f.left === 0 && f.top === 0 && Math.round(f.width) === innerWidth && Math.round(f.height) === innerHeight, bar: bar() };
      SentryModels.PATIENCE.ms = patience;
      gap = 2;
      document.querySelector("#plantView .pn-middle").click();
      out.tapSaid = await until(() => /Getting the plant namer ready/.test(res()) && res(), 2000);
      out.overGap = !!(await until(() => PlantNamer.state().state === "ready", 120000)) && tries >= 4;
      step("name");
      out.named = await until(() => /%/.test(res()) && res(), 20000); // (by itself, once it's ready)
      out.state = PlantNamer.state();
      out.asked = __fakeCapacitor.calls.filter((c) => c[0] === "http.request").map((c) => c[2].split("/").pop());
      const r = await PlantNamer.name($("plantPhoto"));
      out.answer = r.answer;
      // A spot, tapped full screen; Back: the window again.
      step("spot");
      tapAt($("plantPhoto"), 0.25, 0.5);
      const sq = document.querySelector("#plantView .pn-square"), pic = PlantNamerUI.shownRect($("plantPhoto"));
      out.square = !!(await until(() => {
        const q = sq.getBoundingClientRect();
        return !sq.hidden && Math.abs(q.width - Math.min(pic.width, pic.height) / 2) < 3 && q.left - pic.left < pic.width * 0.05;
      }, 10000));
      history.back();
      out.backToWindow = !!(await until(() => !st().full, 4000)) && st().mode === "photo" && !!overlay();
      // Another photo of the same plant (the phone's picker asked for several): kept small over the names, big enough for a
      // finger, named together; ✕ leaves it out. Where you are, changed: named again for there, and back.
      step("together");
      const input = $("plantFile"), asks = [], where = $("plantPlace"), alone = /^(?!.*together).*%/;
      input.click = () => asks.push([input.multiple, input.accept].join());
      const strip = document.querySelector("#plantView .pn-strip");
      const settled = (re) => until(() => overlay() && !overlay().classList.contains("pn-busy") && re.test(res()) && res());
      await settled(alone);
      const lower = Object.assign(document.createElement("canvas"), { width: 281, height: 250 });
      lower.getContext("2d").drawImage($("plantPhoto"), 0, -250);
      const more = new DataTransfer();
      more.items.add(new File([await new Promise((r) => lower.toBlob(r, "image/jpeg", 0.95))], "lower.jpg", { type: "image/jpeg" }));
      strip.querySelector(".pn-more").click();
      input.files = more.files;
      input.dispatchEvent(new Event("change"));
      const inside = (el) => { const r = el.getBoundingClientRect(), b = $("plantView").getBoundingClientRect(); return r.width > 0 && r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom; };
      out.together = { said: await settled(/2 photos together/), asks: asks.join("|"), kept: st().kept, window: !st().full };
      const thumb = strip.querySelector(".pn-thumb"), size = thumb ? thumb.getBoundingClientRect() : { width: 0, height: 0 };
      out.together.fits = strip.children.length === 2 && [...strip.children, document.querySelector("#plantView .pn-result")].every(inside) && Math.min(size.width, size.height) >= 44 &&
        document.documentElement.scrollWidth <= innerWidth;
      if (thumb) thumb.click();
      out.together.leftOut = !!(await settled(alone)) && st().kept === 0;
      const at = {}, before = (await PlantNamer.name($("plantPhoto"))).answer.share; // (the photo shown now: the one added)
      for (const id of ["north-america", "bay-area"]) {
        where.value = id;
        where.dispatchEvent(new Event("change"));
        await until(() => PlantNamer.place() === id, 5000);
        const r = await PlantNamer.name($("plantPhoto"));
        at[id] = { place: r.place, share: r.answer.share, page: $("plantWhere").textContent, said: !!(await settled(new RegExp("Pacific poison oak.*?" + Math.round(r.answer.share * 100) + "%"))) };
      }
      out.where = { ...at, before, fits: where.getBoundingClientRect().right <= innerWidth && (where.getBoundingClientRect().height >= 40 || !matchMedia("(pointer: coarse)").matches) }; // (a finger's size on a phone: this test window has a mouse)
      // The camera: the back one asked for, then its other one, a mirror; let go with ✕.
      step("camera");
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices), wants = [];
      navigator.mediaDevices.getUserMedia = (c) => (wants.push(c.video.facingMode && c.video.facingMode.ideal), real(c));
      $("plantCamera").click();
      await until(() => st().mode === "camera" && /%|Not sure/.test(res()));
      out.camera = { on: st().camera, bar: bar(), mirrored: $("plantVideo").classList.contains("mirrored"), said: res().slice(0, 30) };
      document.querySelector("#plantView .pn-side").click();
      await until(() => wants.length === 2 && st().camera && /Back camera/.test(bar()));
      out.other = { bar: bar(), mirrored: !!(await until(() => $("plantVideo").classList.contains("mirrored"), 4000)) };
      out.wants = wants.join();
      document.querySelector("#plantView .pn-close").click();
      out.cameraOff = !st().camera && st().mode === null && !$("plantVideo").srcObject;
      localStorage.removeItem("plants.facing");
      step("done");
      return out;
    })()`), 240000, "the phone's page");
    // (Hand Tracker's page last: its switch, turned on, has the model downloaded there)
    const tracker = await limit(js(`(() => {
      const $ = (id) => document.getElementById(id), a = $("plantsLink");
      const r = { off: !PlantNamer.enabled() && $("plantNamerToggle").textContent === "Plant namer on cameras (beta): OFF", card: !!$("plantCard"),
        link: a && a.offsetParent ? [a.getAttribute("href"), a.target, a.textContent].join("|") : null };
      $("plantNamerToggle").click();
      r.on = PlantNamer.enabled();
      $("plantNamerToggle").click();
      r.offAgain = !PlantNamer.enabled();
      return r;
    })()`), 20000, "Hand Tracker's page");
    out.tracker = tracker;
  } catch (err) {
    out.error = String((err && err.stack) || err);
    if (win && !win.isDestroyed()) out.step = await limit(win.webContents.executeJavaScript("window.__plantStep"), 5000, "the phone's page").catch(() => "(no answer)");
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
  const a = out.answer || {}, t = out.tracker || {}, tall = out.tall || {}, full = out.full || {}, cam = out.camera || {}, other = out.other || {};
  const tg = out.together || {}, wh = out.where || {}, na = wh["north-america"] || {}, bay = wh["bay-area"] || {};
  check("The plant namer (a beta) on a phone, Hand Tracker's page: its switch for the 🌿 on its cameras off at first, no card, and Plant & Fungus Namer's page at the top, opened in place",
    !out.error && t.off && !t.card && t.on && t.offAgain && t.link === "plant-namer.html||Plant & Fungus Namer", JSON.stringify(out.error ? { error: out.error } : t));
  check("Plant & Fungus Namer's page on a phone: a photo opened in its tall window; its lookups failing is said, a tap tries again at once and it goes on by itself once they work; its model (in its parts) and names downloaded by the app's own request and kept; run from the APK's bundle, it names a photo it never trained on (Pacific poison oak) by itself; a tap opens it full screen, there one names that spot, and Back goes back to the window; the back camera, then the other one (a mirror), let go by ✕; the way back to the tracker",
    !out.error && out.title === "Plant & Fungus Namer" && out.back === "index.html" && out.ownApp === false && out.start && /couldn't get ready: Unable to resolve host/.test(out.gapSaid || "") && out.gapHeld &&
      tall.share > 0.7 && !tall.scrolls && tall.bar === "⛶ Full screen,✕" && full.on && full.fills && full.bar === "Name the middle,✕" &&
      /its model \(55 MB\)/.test(out.tapSaid || "") && out.overGap && /Pacific poison oak/.test(out.named || "") && out.state && out.state.state === "ready" &&
      [MODELS.plantNames.name, ...MODELS.plants.parts].every((n) => (out.asked || []).includes(n)) && a.level === "species" && a.name === "Toxicodendron diversilobum" &&
      out.square && out.backToWindow && cam.on && !cam.mirrored && cam.bar === "⛶ Full screen,Live,Front camera,✕" && other.mirrored && /Back camera/.test(other.bar || "") && out.wants === "environment,user" && out.cameraOff,
    JSON.stringify(out));
  check("...several photos of the same plant there: ＋ Another photo asks the phone for several pictures, the one kept is a thumbnail big enough for a finger, all of it inside the window, named together, ✕ leaves it out; Where you are: North America names it with its own weights, the Bay Area again as before",
    !out.error && /Pacific poison oak.*2 photos together/.test(tg.said || "") && tg.asks === "true,image/*" && tg.kept === 1 && tg.window && tg.fits && tg.leftOut &&
      na.place === "north-america" && na.said && na.page === "North America" && na.share < bay.share && bay.place === "bay-area" && bay.said && bay.page === "the Bay Area" && Math.abs(bay.share - wh.before) < 1e-6 && wh.fits,
    JSON.stringify(out.error ? { error: out.error, step: out.step } : { together: tg, where: wh }));
}

// Recipe Builder (recipe-builder.html, 2026-12-30) on a phone, from Hand Tracker's app: its link at the top tapped as soon as
// the tracker's page is there, opened in place, and back again; a video opened, a clip set by hand, and the page of it made
// (its clip cut by ffmpeg.wasm) and saved on the phone.
async function checkRecipeBuilderPhone() {
  const vid = path.join(outDir, "phone-pancakes.mp4"), out = {}, errors = [];
  const phone = (preload, sandbox) => new BrowserWindow({ show: false, width: 412, height: 915, useContentSize: true, webPreferences: { preload: path.join(__dirname, preload), contextIsolation: false, sandbox, backgroundThrottling: false } });
  let win = phone("plain-phone.js", true); // (going from page to page: plain-phone.js says why)
  const lands = (page) => new Promise((resolve) => {
    const wc = win.webContents, done = () => new URL(wc.getURL()).pathname === page && (wc.off("did-finish-load", done), resolve(true));
    wc.on("did-finish-load", done);
    wc.once("render-process-gone", (_event, d) => resolve(`its page is gone (${d.reason})`));
    setTimeout(() => resolve(false), 20000);
  });
  const js = (code) => Promise.race([win.webContents.executeJavaScript(code, true), sleep(120000).then(() => Promise.reject(new Error("no answer in 120 s")))]);
  try {
    spawnSync(require("../electron/exporter.js").ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=480x270:rate=15:duration=8", "-c:v", "libx264", "-pix_fmt", "yuv420p", vid]);
    await win.loadURL(`app://${HOST}/index.html`);
    out.link = await js(`(async () => {
      const a = document.getElementById("recipesLink");
      for (let i = 0; i < 100 && a && a.hasAttribute("target"); i++) await new Promise((r) => setTimeout(r, 100)); // (app.js sets it for the phone)
      return a && a.offsetParent ? [a.getAttribute("href"), a.target, a.textContent].join("|") : null;
    })()`);
    let landed = lands("/recipe-builder.html");
    await js('document.getElementById("recipesLink").click(); true');
    out.opened = await landed;
    out.there = await js('document.querySelector("h1").textContent');
    landed = lands("/index.html");
    await js('document.querySelector("a.back-link").click(); true');
    out.returned = await landed;
    win.destroy();
    win = phone("fake-capacitor.js", false);
    win.webContents.on("console-message", (...args) => {
      const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
      if (d.level === "error" || d.level === 3) errors.push(d.message.slice(0, 200));
    });
    await win.loadURL(`app://${HOST}/recipe-builder.html`);
    Object.assign(out, await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (id) => document.getElementById(id), back = document.querySelector("a.back-link");
      const out = { at: location.pathname, heading: document.querySelector("h1").textContent, back: back && back.getAttribute("href"), wide: document.documentElement.scrollWidth <= innerWidth };
      try { localStorage.removeItem("hand-tracker:recipes"); } catch {}
      const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(vid).toString("base64"))}), (c) => c.charCodeAt(0)), v = $("videoPreview");
      out.plays = await RecipeBuilder.openVideo(new File([bytes], "Pancakes.mp4"));
      $("recipeText").value = "Phone pancakes\\n\\nSteps\\n1. Mix it all\\n2. Fry it";
      $("recipeText").dispatchEvent(new Event("input"));
      const act = (a) => document.querySelector('.recipe-step[data-i="0"] button[data-act="' + a + '"]').click();
      const to = async (t) => { const there = new Promise((r) => v.addEventListener("seeked", r, { once: true })); v.currentTime = t; await there; };
      await to(2); act("start"); await to(5); act("end");
      $("recipeMake").click();
      for (let i = 0; i < 900 && RecipeUI._state().busy; i++) await sleep(100);
      out.note = $("recipeNote").textContent;
      out.saved = document.querySelectorAll("#recipeResults li.ok").length;
      out.page = RecipeUI._state().page ? RecipeUI._state().page.size : 0;
      out.fits = document.documentElement.scrollWidth <= innerWidth;
      return out;
    })()`));
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    win.destroy();
  }
  check("Recipe Builder on a phone: its link at the top opens it in place, and Back the tracker again; it fits the screen; a clip set by hand and the page of it made and saved on the phone",
    !out.error && out.link === "recipe-builder.html||Recipe Builder" && out.opened === true && out.there === "Recipe Builder" && out.returned === true && out.at === "/recipe-builder.html" && out.heading === "Recipe Builder" && out.back === "index.html" && out.wide && out.plays && out.saved === 1 &&
      /^Saved to Documents\/Hand Tracker/.test(out.note || "") && out.page > 10000 && out.fits && !errors.length,
    JSON.stringify({ ...out, errors }));
}

// Sign Reader (sign-reader.html, 2026-12-25) on a phone, from Hand Tracker's app: linked at the top of its page and opened
// in place, with the way back to the tracker; the back camera in its tall window, then the front one (a mirror); a tap opens
// it full screen, Back goes back to the window, ✕ lets the camera go. Its models are downloaded by the app's own request,
// and its face and body finder, which Hand Tracker's APK leaves out, as the part the phone keeps (app-parts.js): the
// movement made by a formula is read as on a computer. The next time it's all there.
let partsKept = null; // (what was asked for of that part, while it's looked at)
// Its full translation, an add-on (sign-translator.js), in Sign Reader's own app on a phone: its card fits the screen; its
// files come by the app's own request and are kept; its networks read one piece at a time, as a phone has the memory for;
// and one of the user's computers does it instead (sign-remote.js), over the app's own link: a remote recording server here,
// what a computer does with it stood in for, looks at what it's sent.
async function checkFullTranslationPhone() {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const { FULL_PAGE, judgeFull } = require("./check-signs.js");
  const got = { pictures: [], crops: [], parts: null, posts: 0, finished: [], jpeg: true };
  const signs = { // (what electron/sign-host.js answers)
    tools: async () => ({ ready: true, slow: false, cores: 8, busy: false }),
    start: async () => ((got.asked = 0), { id: "0123456789ab" }),
    finish: (id) => id && got.finished.push(id),
    ask: async (id, what, data) => {
      if (what === "add") {
        const b = data.bytes, n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0, true), head = JSON.parse(Buffer.from(b.subarray(4, 4 + n)).toString("utf8"));
        got.posts++;
        if (head.from !== got.pictures.length) return { error: "Some pictures are missing." };
        got.pictures.push(...head.pictures);
        got.crops.push(...Array.from({ length: head.crops }, (_, i) => head.first + i));
        got.jpeg = got.jpeg && (!head.crops || (b[4 + n] === 0xff && b[5 + n] === 0xd8 && b.length - n > 500 * head.crops));
        return { got: got.pictures.length };
      }
      if (what === "read") return (got.parts = data), { ok: true };
      return { ready: got.asked++ > 1, getting: 0.4, got: got.pictures.length, sentences: got.parts && got.asked > 3 ? got.parts.parts.map(([a, b]) => ({ text: `The computer read ${a} to ${b}.`, sure: 0.9 })) : [], error: "" };
    },
  };
  let key = null, out = {}, error = "";
  const server = new RemoteRecordServer({ keyStore: { load: () => key, save: (k) => (key = k) }, page: () => "", ask: async () => ({ ok: true }), host: "studio-pc.tailnet.ts.net", hotspot: () => null, signs });
  const win = new BrowserWindow({ show: false, width: 412, height: 915, useContentSize: true, webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false } });
  try {
    await server.start();
    await win.loadURL("app://signs/sign-reader.html?fakeapp=signs");
    out = await Promise.race([win.webContents.executeJavaScript(FULL_PAGE({ low: true, through: { rig: `127.0.0.1:${server.port}`, code: server.key } }), true), sleep(170000).then(() => Promise.reject(new Error("no answer in 170 s")))]);
    out.sent = await win.webContents.executeJavaScript(`__fakeCapacitor.calls.filter((c) => c[0] === "remote.rigRequest" || c[0] === "riglink.rigRequest").map((c) => String(c[2]).replace(/\\?.*/, "")).filter((p, i, all) => all.indexOf(p) === i).join()`, true);
  } catch (err) {
    error = String((err && err.stack) || err);
  } finally {
    server.stop();
    win.destroy();
  }
  judgeFull(check, out, { where: "a phone", low: true, error });
  const there = out.there || {}, w = out.where || {}, numbers = got.pictures.flatMap((p) => p.slice(0, 3)), of = (k) => got.pictures.map((p) => p[k]);
  check("...and one of the user's own computers does it for the phone: added by its address and code (asked for), picked from then on; it's sent each picture's face, hands and the body's 14 numbers, a face that's held only once, as one small JPEG a second of the video; its sentence comes back, and it's told when that's done; gone, the phone itself is offered",
    !error && out.noCode === "It asks for its code." && /^studio-pc does it from now on, whenever it can be reached\.$/.test(out.added || "") && w.shown && w.picked && w.options === 2 && there.text === "The computer read 0 to 36." && there.sure === 0.9 &&
      got.pictures.length === 36 && got.posts === 3 && got.jpeg && got.pictures.every((p) => p.length === 17 && p.slice(3).every((v) => Math.abs(v) <= 0.3)) && new Set(of(0)).size === 12 && new Set(of(1)).size === 36 && new Set(numbers).size === 84 && got.crops.length === 84 &&
      got.parts && got.parts.first === 0 && got.finished.join() === "0123456789ab" && ["tools", "start", "add", "read", "state", "finish"].every((p) => (out.sent || "").includes(`/api/signs/${p}`)),
    JSON.stringify(error ? { error } : { noCode: out.noCode, added: out.added, where: w, there, pictures: got.pictures.length, posts: got.posts, crops: got.crops.length, jpeg: got.jpeg, parts: got.parts, finished: got.finished, sent: out.sent, gone: out.gone }));
}
async function checkSignReaderPhone(js) {
  const { MODELS } = await cacheModels().then((m) => ({ MODELS: m }));
  const limit = (p, ms, what) => Promise.race([p, sleep(ms).then(() => Promise.reject(new Error(`${what}: no answer in ${ms / 1000} s`)))]);
  const out = {};
  const win = new BrowserWindow({
    show: false, width: 412, height: 915, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false, disableHtmlFullscreenWindowResize: true },
  });
  const sjs = (code) => win.webContents.executeJavaScript(code, true);
  const HELP = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (id) => document.getElementById(id);
    const until = async (fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v; } return null; };`;
  partsKept = [];
  try {
    out.link = await js(`(() => { const a = document.getElementById("signsLink"); return a && a.offsetParent ? [a.getAttribute("href"), a.target, a.textContent].join("|") : null; })()`);
    await win.loadURL(`app://${HOST}/sign-reader.html?parts=1`);
    Object.assign(out, await limit(sjs(`(async () => {
      ${HELP}
      await until(() => window.SignsPage);
      const wants = [], gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices), st = () => SignsPage.state();
      navigator.mediaDevices.getUserMedia = (c) => (wants.push(((c.video || {}).facingMode || {}).ideal), gum(c));
      const back = document.querySelector("a.back-link"), box = () => $("signBox").getBoundingClientRect();
      const bar = () => [...document.querySelectorAll("#signBar button")].filter((b) => b.offsetParent).map((b) => b.textContent).join();
      const out = { title: document.title, back: back && back.getAttribute("href"), ownApp: SignsPage.ownApp, start: !!$("signStart").offsetParent, size: await until(() => /[3-7]\\d MB/.test($("signSize").textContent) && $("signSize").textContent, 3000), wide: document.documentElement.scrollWidth <= innerWidth };
      document.querySelector('#signStart [data-sign="camera"]').click();
      await until(() => st().camera && st().mode === "camera");
      out.camera = { on: st().camera, bar: bar(), share: box().height / innerHeight, wide: document.documentElement.scrollWidth <= innerWidth, tools: [...document.querySelectorAll(".toolbar button, .toolbar select")].filter((b) => b.offsetParent && !b.closest("details")).every((b) => b.getBoundingClientRect().right <= innerWidth) };
      $("signStage").click();
      const f = box();
      out.full = { on: st().full, bar: bar(), fills: Math.round(f.width) === innerWidth && Math.round(f.height) >= innerHeight - 1 };
      history.back();
      out.window = !!(await until(() => !st().full && st().mode === "camera", 4000));
      $("signSide").click();
      out.other = !!(await until(() => wants.length === 2 && st().camera && /Back camera/.test(bar())));
      out.wants = wants.join();
      await SignReader.prepare(true);
      out.state = SignReader.state();
      if (SentryModels.MODELS.sentences) await until(() => !["off", "loading"].includes(SignReader.state().sentences), 60000);
      if (out.state.state === "ready") out.read = await SignReader.check();
      const track = $("signVideo").srcObject.getVideoTracks()[0];
      $("signClose").click();
      out.closed = !!(await until(() => !st().mode && !st().camera && track.readyState === "ended", 4000));
      out.asked = __fakeCapacitor.calls.filter((c) => /^(http|parts)\\./.test(c[0])).map((c) => String(c[0] === "parts.get" ? c[1] : c[2]).split("/").pop());
      return out;
    })()`), 90000, "Sign Reader's page"));
    out.kept = [...new Set(partsKept.splice(0))];
    // The next time: opened from what's kept.
    await win.loadURL(`app://${HOST}/sign-reader.html?parts=1`);
    out.again = await limit(sjs(`(async () => {
      ${HELP}
      await until(() => window.SignsPage);
      const ready = !!(await until(() => SignReader.state().state === "ready", 30000)); // (by itself: its models are here)
      return { ready, asked: __fakeCapacitor.calls.filter((c) => /^http\\./.test(c[0])).map((c) => String(c[2]).split("/").pop()) };
    })()`), 40000, "Sign Reader's page, again");
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    partsKept = null;
    win.destroy();
  }
  await checkFullTranslationPhone();
  const cam = out.camera || {}, full = out.full || {}, r = out.read || {}, again = out.again || {}, kept = out.kept || [];
  check("Sign Reader on a phone, from Hand Tracker's app: linked at its top and opened in place, with the way back; the back camera in its tall window, nothing wider than the screen; a tap opens it full screen, Back goes back to the window; the front camera; ✕ lets it go",
    !out.error && out.link === "sign-reader.html||Sign Reader" && out.title === "Sign Reader" && out.back === "index.html" && out.ownApp === false && out.start && out.wide &&
      cam.on && cam.share > 0.7 && cam.wide && cam.tools && cam.bar === "⛶ Full screen,Front camera,✕" && full.on && full.fills && full.bar === "Front camera,✕" && out.window && out.other && out.wants === "environment,user" && out.closed,
    JSON.stringify(out));
  check("...its models downloaded by the app's own request, and its face and body finder, which Hand Tracker's APK leaves out, as the part the phone keeps (all of it said before): a movement made by a formula is read as on a computer; the next time it's all there, and ready by itself",
    !out.error && out.state && out.state.state === "ready" && r.sign === 73 && Math.abs(r.sure - 0.1404) < 0.002 && Math.abs(r.letters - 0.6004) < 0.002 && /[3-7]\d MB/.test(out.size || "") &&
      (!MODELS.sentences || /\bmom\b.*\bstore\b/i.test(r.sentence || "")) &&
      ["signs", "spelling", "sentences", "sentencePieces"].filter((k) => MODELS[k]).flatMap((k) => MODELS[k].parts || [MODELS[k].name]).every((n) => (out.asked || []).includes(n)) && (out.asked || []).includes("face-body") && kept.length === 5 && !kept.some((k) => /^not /.test(k)) && again.ready && !again.asked.length,
    JSON.stringify(out.error ? { error: out.error } : { size: out.size, state: out.state, read: r, asked: out.asked, kept, again }));
}

// Hand Mouse, Remote Recording and Recording Converter, the apps of their own, as the phone apps
// open them (Capacitor stood in for, with only each Android app's plugins: ?fakeapp=;
// ?fakeplatform=ios for the iPhone's):
//  - Hand Mouse on Android: its four choices (this phone, a PC, Bluetooth mouse, My gestures),
//    none of the computers' or the iPhone's; My gestures starts the camera, Back lets it go;
//    This phone's page has no gesture actions, though those set up on A PC's still run. On
//    an iPhone: the hand browser and My gestures, and its self-test (the hand browser, as in the
//    simulator) passes, with no remote recording in it.
//  - Remote Recording on Android: its two choices; Control a rig opens remote.html with the way
//    back to it; Be a rig opens Hand Tracker's page as a rig: only the cameras, Record and
//    Several cameras (no hand cards, 3D view, hand mouse or video recording), remote recording
//    on, no camera started, and the way back, where remote recording stops. On an iPhone its
//    self-test goes to the rig and passes there (remote recording's part too).
//  - Recording Converter on Android: its first page opens the Recording Converter in its place
//    (Back leaves the app), without the remote recording's or the hand mouse's plugins, without
//    a "Back to tracker", and its own check passes (a recording converted to every motion format
//    and read back). On an iPhone that check is its self-test, run by itself.
//  - 3D Models, Plant & Fungus Namer, Sign Reader and Recipe Builder the same way, each its page alone; the last three with
//    only their own files (build-web.js --plants, --signs, --recipes), none of them missing.
async function checkOwnApps() {
  // (landsOn: the page a first page opens straight away in its place, which it waits for.)
  const open = async (url, landsOn = null) => {
    const win = new BrowserWindow({
      show: false, width: 412, height: 915, useContentSize: true,
      webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false, disableHtmlFullscreenWindowResize: true },
    });
    const logs = [];
    win.webContents.on("console-message", (...args) => {
      const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
      logs.push(d.message);
    });
    const landed = landsOn && new Promise((resolve) => win.webContents.on("did-finish-load", () => win.webContents.getURL().includes(landsOn) && resolve()));
    await win.loadURL(url).catch((err) => {
      if (!landsOn) throw err; // (the first page's own load is cut short by the next one)
    });
    if (landed) await Promise.race([landed, sleep(15000)]);
    const js = (code) => win.webContents.executeJavaScript(code, true);
    const selfTest = async () => {
      for (let i = 0; i < (/signs|recipes/.test(url) ? 480 : 160) && !logs.some((m) => /^HT-SELFTEST /.test(m)); i++) await sleep(250);
      const line = logs.find((m) => /^HT-SELFTEST /.test(m));
      return line ? JSON.parse(line.slice(12)) : null;
    };
    return { win, js, selfTest };
  };
  const shownChoices = `[...document.querySelectorAll(".choice")].filter((b) => !b.hidden && !b.disabled).map((b) => b.dataset.mode).join()`;
  const UNTIL = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await sleep(100); } return null; };`;
  const out = {};

  // Hand Mouse, Android.
  let w = await open(`app://hand-mouse/index.html?fakeapp=mouse`);
  try {
    out.mouseAndroid = await w.js(`(async () => {
      ${UNTIL}
      const r = { platform: HandMouse.platform(), choices: ${shownChoices}, noApp: document.getElementById("noApp").hidden };
      HandMouse.choose("gestures");
      const video = document.getElementById("video");
      r.camera = !!(await until(() => video.srcObject && video.srcObject.getVideoTracks().some((t) => t.readyState === "live")));
      r.shown = !document.getElementById("stageWrap").hidden && !document.getElementById("gestureNow").hidden && document.getElementById("cameraRow").hidden;
      r.anyLight = !!AnyLight.state();
      history.back();
      r.released = !!(await until(() => !HandMouse.mode() && !(video.srcObject && video.srcObject.getVideoTracks().some((t) => t.readyState === "live"))));
      r.chooser = !document.getElementById("chooser").hidden;
      // Gesture actions: set up on A PC's page (turned on there), not on This phone's, where
      // they still run (handed to the control window). The hand mouse's settings are kept there.
      const $ = (id) => document.getElementById(id);
      const seen = (id) => !!$(id).offsetParent;
      HandMouse.choose("pc");
      r.pcActions = seen("actionsToggle") && seen("addAction");
      const turnOn = $("actionsToggle").getAttribute("aria-pressed") !== "true";
      if (turnOn) $("actionsToggle").click();
      history.back();
      await until(() => !HandMouse.mode());
      HandMouse.choose("phone");
      const started = await until(() => window.__fakeCapacitor.calls.find((c) => c[0] === "phoneControl.start"));
      r.phone = { part: seen("phonePart"), actions: seen("actionsToggle") || seen("addAction") || seen("actionList"), hand: seen("mouseHand"),
        actionsRun: !!(started && JSON.parse(started[1]).actionsOn === true && Array.isArray(JSON.parse(started[1]).rules)) };
      // Accessibility opens only after its notice is agreed to (Google Play's prominent disclosure): "Not now" closes
      // the notice without opening it.
      const opens = () => window.__fakeCapacitor.calls.filter((c) => c[0] === "phoneControl.openAccessibilitySettings").length;
      const before = opens();
      $("phoneAccess").click();
      r.notice = { shown: !$("accessNotice").hidden, text: $("accessNotice").textContent.replace(/\\s+/g, " "), openedFirst: opens() - before };
      $("accessNo").click();
      r.notice.closed = $("accessNotice").hidden && opens() - before === 0;
      $("phoneAccess").click();
      $("accessAgree").click();
      r.notice.openedAfterAgree = opens() - before;
      history.back();
      await until(() => !HandMouse.mode());
      if (turnOn) $("actionsToggle").click(); // (as it was)
      return r;
    })()`);
  } catch (err) {
    out.mouseAndroid = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Hand Mouse, iPhone: its self-test.
  w = await open(`app://hand-mouse/index.html?fakeplatform=ios&selftest=1`);
  try {
    const st = await w.selfTest();
    out.mouseIos = { ...(await w.js(`({ platform: HandMouse.platform(), choices: ${shownChoices}, anyLight: !!AnyLight.state() })`)), selfTest: st && { ok: st.ok, rig: st.rig, full: st.full, small: st.small, moved: st.moved, error: st.error } };
  } catch (err) {
    out.mouseIos = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Remote Recording, Android: control a rig, then be one.
  w = await open(`app://${HOST}/remote-recording.html?fakeapp=remote`);
  try {
    out.remoteAndroid = await w.js(`({ choices: ${shownChoices}, noApp: document.getElementById("noApp").hidden })`);
    const loaded = (page) => new Promise((resolve) => w.win.webContents.once("did-finish-load", () => resolve(w.win.webContents.getURL().includes(page))));
    let next = loaded("remote.html");
    await w.js(`document.querySelector('.choice[data-mode="control"]').click(); true`);
    out.remoteAndroid.control = await next;
    out.remoteAndroid.back = await w.js(`(() => { const a = document.querySelector("#back a"); return { shown: !document.getElementById("back").hidden, text: a.textContent, href: a.getAttribute("href") }; })()`);
    next = loaded("remote-recording.html");
    await w.js(`document.querySelector("#back a").click(); true`);
    out.remoteAndroid.backed = await next;
    next = loaded("index.html?rig=1");
    await w.js(`document.querySelector('.choice[data-mode="rig"]').click(); true`);
    out.remoteAndroid.rig = await next;
    out.remoteAndroid.rigPage = await w.js(`(async () => {
      ${UNTIL}
      const $ = (id) => document.getElementById(id);
      const gone = (el) => !el || getComputedStyle(el).display === "none" || !el.offsetParent;
      const on = !!(await until(() => $("remoteToggle").getAttribute("aria-pressed") === "true", 20000));
      await until(() => /Waiting for the phone|Couldn't/.test($("stageMessage").textContent), 20000); // (once the hand model's loaded)
      const video = $("video");
      return {
        rigClass: document.documentElement.classList.contains("rig-app"), title: document.title, home: !$("rigHome").hidden && $("rigHome").getAttribute("href"),
        hidden: ["pcCard", "viz3dCard", "legend", "panels", "videoRow", "openVideoBtn"].filter((id) => !gone($(id))),
        kept: ["wrap", "motionBtn", "remoteRec", "cameraSelect"].filter((id) => gone($(id))),
        remoteOn: on, noCamera: !(video.srcObject && video.srcObject.getVideoTracks().length), waiting: $("stageMessage").textContent,
      };
    })()`);
    // Back to the choices: remote recording stops there.
    next = loaded("remote-recording.html");
    await w.js(`document.getElementById("rigHome").click(); true`);
    out.remoteAndroid.home = await next;
    out.remoteAndroid.stopped = await w.js(`new Promise((r) => setTimeout(() => r(window.__fakeCapacitor.calls.some((c) => c[0] === "rig.stop")), 500))`);
  } catch (err) {
    out.remoteAndroid = { ...(out.remoteAndroid || {}), error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Remote Recording, iPhone: its self-test, from its first page to the rig.
  w = await open(`app://${HOST}/remote-recording.html?fakeplatform=ios&selftest=1`);
  try {
    const st = await w.selfTest();
    out.remoteIos = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), selfTest: st && { ok: st.ok, rig: st.rig && { ok: st.rig.ok, on: st.rig.on, error: st.rig.error }, error: st.error } };
    out.remoteIos.rigClass = await w.js(`document.documentElement.classList.contains("rig-app")`);
  } catch (err) {
    out.remoteIos = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Recording Converter, Android: its first page, then the converter; its own check.
  const converterPage = `(async () => {
    const st = await RecordingViewer.selfTest();
    return { title: document.title, back: !!document.querySelector("a.back-link"), plugins: Object.keys(Capacitor.Plugins).sort().join(),
      selfTest: { ok: st.ok, ownApp: st.ownApp, error: st.error, formats: Object.entries(st.formats).map(([f, x]) => f + ":" + x.frames).join() } };
  })()`;
  w = await open(`app://${HOST}/recording-converter.html?fakeapp=converter`, "viewer.html");
  try {
    out.converterAndroid = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), ...(await w.js(converterPage)) };
    out.converterAndroid.canGoBack = (w.win.webContents.navigationHistory || w.win.webContents).canGoBack();
  } catch (err) {
    out.converterAndroid = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Recording Converter, iPhone: its self-test, run by itself on the converter.
  w = await open(`app://${HOST}/recording-converter.html?fakeplatform=ios&selftest=1`, "viewer.html");
  try {
    const st = await w.selfTest();
    out.converterIos = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), selfTest: st && { ok: st.ok, ownApp: st.ownApp, back: st.back, error: st.error } };
  } catch (err) {
    out.converterIos = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // 3D Models, Android (2026-12-02): its first page, then the 3D Models page in its place; its computers and Cluster's
  // devices, each Hand Tracker's own page in place with its way back here; its own check.
  w = await open(`app://${HOST}/3d-models.html?fakeapp=models`, "/models.html");
  try {
    const loaded = (page) => new Promise((resolve) => w.win.webContents.once("did-finish-load", () => resolve(w.win.webContents.getURL().includes(page))));
    out.modelsAndroid = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), ...(await w.js(`(async () => {
      ${UNTIL}
      await until(() => window.ModelsPage);
      const $ = (id) => document.getElementById(id);
      const link = (a) => (a.hidden ? null : [a.getAttribute("href"), a.target].filter(Boolean).join(" "));
      return { title: document.title, back: !!document.querySelector("a.back-link"), plugins: Object.keys(Capacitor.Plugins).sort().join(),
        menu: !$("devicesMenu").hidden, computers: link($("computersLink")), cluster: link($("clusterDevicesLink")) };
    })()`)) };
    out.modelsAndroid.canGoBack = (w.win.webContents.navigationHistory || w.win.webContents).canGoBack();
    let next = loaded("remote.html");
    await w.js(`document.getElementById("computersLink").click(); true`);
    out.modelsAndroid.computersOpened = await next;
    out.modelsAndroid.computersBack = await w.js(`(() => { const a = document.querySelector("#back a"); return { shown: !document.getElementById("back").hidden, text: a.textContent, href: a.getAttribute("href") }; })()`);
    next = loaded("models.html");
    await w.js(`document.querySelector("#back a").click(); true`);
    out.modelsAndroid.computersBacked = await next;
    next = loaded("cluster.html");
    await w.js(`(async () => { ${UNTIL} await until(() => window.ModelsPage); document.getElementById("clusterDevicesLink").click(); return true; })()`);
    out.modelsAndroid.clusterOpened = await next;
    out.modelsAndroid.clusterBack = await w.js(`(async () => {
      ${UNTIL}
      const a = await until(() => document.querySelector("a.back-link"));
      const ht = document.getElementById("handTrackerLink");
      return a ? { text: a.textContent, href: a.getAttribute("href"), noHandTracker: !ht || ht.hidden } : null;
    })()`);
    next = loaded("models.html");
    await w.js(`document.querySelector("a.back-link").click(); true`);
    out.modelsAndroid.clusterBacked = await next;
    const st = await w.js(`(async () => { ${UNTIL} await until(() => window.ModelsPage); return ModelsPage.selfTest(); })()`);
    out.modelsAndroid.selfTest = st && { ok: st.ok, ownApp: st.ownApp, webgl: st.webgl, shown: st.shown, formats: st.formats, error: st.error };
  } catch (err) {
    out.modelsAndroid = { ...(out.modelsAndroid || {}), error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // 3D Models, iPhone: its self-test, run by itself on the 3D Models page.
  w = await open(`app://${HOST}/3d-models.html?fakeplatform=ios&selftest=1`, "/models.html");
  try {
    const st = await w.selfTest();
    out.modelsIos = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), selfTest: st && { ok: st.ok, ownApp: st.ownApp, back: st.back, devices: st.devices, webgl: st.webgl, error: st.error } };
  } catch (err) {
    out.modelsIos = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Plant & Fungus Namer (2026-12-23), Android: its first page, then its page in its place; full screen the app's own;
  // its own check, the model downloaded as the app does. Then the iPhone's: its self-test, run by itself.
  const missing = [];
  session.defaultSession.webRequest.onCompleted({ urls: ["app://plants/*", "app://signs/*", "app://recipes/*"] }, (d) => d.statusCode === 404 && missing.push(d.url));
  await cacheModels();
  w = await open(`app://plants/index.html?fakeapp=plants`, "/plant-namer.html");
  try {
    out.plantsAndroid = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), ...(await w.js(`(async () => {
      ${UNTIL}
      await until(() => window.PlantsPage);
      const r = { title: document.title, back: !!document.querySelector("a.back-link"), plugins: Object.keys(Capacitor.Plugins).sort().join() };
      r.selfTest = await PlantsPage.selfTest();
      r.screen = __fakeCapacitor.calls.filter((c) => c[0] === "screen.fullScreen").map((c) => c[1]).join();
      return r;
    })()`)) };
    out.plantsAndroid.canGoBack = (w.win.webContents.navigationHistory || w.win.webContents).canGoBack();
  } catch (err) {
    out.plantsAndroid = { ...(out.plantsAndroid || {}), error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }
  w = await open(`app://plants/index.html?fakeplatform=ios&selftest=1`, "/plant-namer.html");
  try {
    out.plantsIos = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), selfTest: await w.selfTest() };
  } catch (err) {
    out.plantsIos = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Sign Reader (2026-12-25), the same way: its models downloaded as the app does, the face and body finder its own.
  w = await open(`app://signs/index.html?fakeapp=signs`, "/sign-reader.html");
  try {
    out.signsAndroid = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), ...(await w.js(`(async () => {
      ${UNTIL}
      await until(() => window.SignsPage);
      const r = { title: document.title, back: !!document.querySelector("a.back-link"), plugins: Object.keys(Capacitor.Plugins).sort().join() };
      r.selfTest = await SignsPage.selfTest();
      r.screen = __fakeCapacitor.calls.filter((c) => c[0] === "screen.fullScreen").map((c) => c[1]).join();
      return r;
    })()`)) };
    out.signsAndroid.canGoBack = (w.win.webContents.navigationHistory || w.win.webContents).canGoBack();
  } catch (err) {
    out.signsAndroid = { ...(out.signsAndroid || {}), error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }
  w = await open(`app://signs/index.html?fakeplatform=ios&selftest=1`, "/sign-reader.html");
  try {
    out.signsIos = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), selfTest: await w.selfTest() };
  } catch (err) {
    out.signsIos = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // Recipe Builder (2026-12-31), the same way: a video opened as a copy and its clips cut by its own video converter
  // (ffmpeg.wasm, in the app), its steps found with its model, downloaded as the app does, and the page saved on the phone.
  w = await open(`app://recipes/index.html?fakeapp=recipes`, "/recipe-builder.html");
  try {
    out.recipesAndroid = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), ...(await w.js(`(async () => {
      ${UNTIL}
      await until(() => window.RecipeBuilder);
      const r = { title: document.title, back: !!document.querySelector("a.back-link"), plugins: Object.keys(Capacitor.Plugins).sort().join() };
      r.selfTest = await RecipeBuilder.selfTest();
      r.fits = document.documentElement.scrollWidth <= innerWidth;
      return r;
    })()`)) };
    out.recipesAndroid.canGoBack = (w.win.webContents.navigationHistory || w.win.webContents).canGoBack();
  } catch (err) {
    out.recipesAndroid = { ...(out.recipesAndroid || {}), error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }
  w = await open(`app://recipes/index.html?fakeplatform=ios&selftest=1`, "/recipe-builder.html");
  try {
    out.recipesIos = { url: w.win.webContents.getURL().replace(/^app:\/\/[^/]+/, ""), selfTest: await w.selfTest() };
  } catch (err) {
    out.recipesIos = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
    session.defaultSession.webRequest.onCompleted(null);
  }

  const ma = out.mouseAndroid || {}, mi = out.mouseIos || {}, ra = out.remoteAndroid || {}, ri = out.remoteIos || {};
  const ca = out.converterAndroid || {}, ci = out.converterIos || {};
  const da = out.modelsAndroid || {}, di = out.modelsIos || {};
  check("Hand Mouse (Android): its four choices only (this phone, a PC, Bluetooth mouse, My gestures); My gestures starts the camera, Back lets it go",
    !ma.error && ma.platform === "android" && ma.choices === "phone,pc,bluetooth,gestures" && ma.noApp && ma.camera && ma.shown && ma.anyLight && ma.released && ma.chooser, JSON.stringify(ma));
  check("Hand Mouse (Android): This phone's page has no gesture actions (A PC's has), and those set up there still run while it controls the phone; its hand mouse settings stay",
    !ma.error && ma.pcActions && ma.phone && ma.phone.part && !ma.phone.actions && ma.phone.hand && ma.phone.actionsRun, JSON.stringify(ma.phone || ma));
  check("Hand Mouse (Android): Accessibility opens only after its notice (what hand control does, nothing leaves the phone) is agreed to; Not now closes it",
    !ma.error && ma.notice && ma.notice.shown && ma.notice.openedFirst === 0 && ma.notice.closed && ma.notice.openedAfterAgree === 1 && /reads the text box/.test(ma.notice.text) && /Nothing it does or reads leaves this phone/.test(ma.notice.text),
    JSON.stringify(ma.notice || ma));
  check("Hand Mouse (iPhone): the hand browser and My gestures, and its self-test (the hand browser full screen, the small window moving off) passes, with no remote recording in it",
    !mi.error && mi.platform === "ios" && mi.choices === "browser,gestures" && mi.anyLight === false && mi.selfTest && mi.selfTest.ok === true && mi.selfTest.rig && !!mi.selfTest.rig.skipped, JSON.stringify(mi));
  const rp = ra.rigPage || {};
  check("Remote Recording (Android): Control a rig opens the computers' list with the way back to it; Be a rig opens Hand Tracker's page as a rig: only the cameras, Record and Several cameras, remote recording on, no camera until it's asked, and the way back, where remote recording stops",
    !ra.error && ra.choices === "control,rig" && ra.noApp && ra.control && ra.back && ra.back.shown && ra.back.text === "← Remote Recording" && ra.back.href === "remote-recording.html" && ra.backed && ra.rig && ra.home && ra.stopped &&
      rp.rigClass && rp.title === "Remote Recording" && rp.home === "remote-recording.html" && rp.hidden.length === 0 && rp.kept.length === 0 && rp.remoteOn && rp.noCamera && /Waiting for the phone/.test(rp.waiting),
    JSON.stringify(ra));
  check("Remote Recording (iPhone): its self-test goes from its first page to the rig and passes there (remote recording's part too)",
    !ri.error && ri.url === "/index.html?rig=1" && ri.rigClass && ri.selfTest && ri.selfTest.ok === true && ri.selfTest.rig && ri.selfTest.rig.ok === true, JSON.stringify(ri));
  check("Recording Converter (Android): its first page opens the Recording Converter in its place (Back leaves the app), with only its own plugins and no Back to tracker; a recording converts to every motion format, each read back as the same hand",
    !ca.error && ca.url === "/viewer.html" && !ca.canGoBack && ca.title === "Recording Converter" && !ca.back && ca.plugins === "Filesystem,Remote,Share" &&
      ca.selfTest && ca.selfTest.ok === true && ca.selfTest.ownApp === true, JSON.stringify(ca));
  check("Recording Converter (iPhone): its self-test runs by itself on the converter and passes",
    !ci.error && ci.url === "/viewer.html" && ci.selfTest && ci.selfTest.ok === true && ci.selfTest.ownApp === true && ci.selfTest.back === false, JSON.stringify(ci));
  const cb = da.computersBack || {}, lb = da.clusterBack || {};
  check("3D Models (Android): its first page opens the 3D Models page in its place (Back leaves the app), with only its own plugins (Cluster's, for building there) and no Back to tracker; Computers & devices opens the computers' list and Cluster's devices in place, each with its way back to 3D Models",
    !da.error && da.url === "/models.html" && !da.canGoBack && da.title === "3D Models" && !da.back && da.plugins === "Cluster,Filesystem,Remote,Share" && da.menu &&
      da.computers === "remote.html" && da.cluster === "cluster.html?in=3d-models" && da.computersOpened && cb.shown && cb.text === "← 3D Models" && cb.href === "models.html" && da.computersBacked &&
      da.clusterOpened && lb.text === "← 3D Models" && lb.href === "models.html" && lb.noHandTracker && da.clusterBacked,
    JSON.stringify(da));
  check("3D Models (Android): its own check passes: a box opened from an STL, kept in the phone's library and read back, shown, saved in every format, then taken out",
    !da.error && da.selfTest && da.selfTest.ok === true && da.selfTest.ownApp === true && da.selfTest.webgl === true && da.selfTest.shown === true, JSON.stringify(da.selfTest || da));
  check("3D Models (iPhone): its self-test runs by itself on the 3D Models page and passes",
    !di.error && di.url === "/models.html" && di.selfTest && di.selfTest.ok === true && di.selfTest.ownApp === true && di.selfTest.back === false && di.selfTest.devices === true, JSON.stringify(di));
  const pa = out.plantsAndroid || {}, pi = out.plantsIos || {}, ps = pa.selfTest || {};
  check("Plant & Fungus Namer (Android): with only its own files (none missing), its first page opens its page in its place (Back leaves the app), with only its own plugins and no Back to tracker; its own check: a picture in the tall window, the app's own full screen and back, named with the model (five guesses)",
    !pa.error && pa.url === "/plant-namer.html" && !pa.canGoBack && pa.title === "Plant & Fungus Namer" && !pa.back && pa.plugins === "Filesystem,Remote,Screen,Share" && pa.screen === "true,false" &&
      ps.ok === true && ps.ownApp === true && ps.model === "ready" && ps.guesses === 5 && !missing.length,
    JSON.stringify({ ...pa, missing }));
  check("Plant & Fungus Namer (iPhone): its self-test runs by itself on its page and passes",
    !pi.error && pi.url === "/plant-namer.html" && pi.selfTest && pi.selfTest.ok === true && pi.selfTest.ownApp === true && pi.selfTest.back === false && pi.selfTest.model === "ready", JSON.stringify(pi));
  const sa = out.signsAndroid || {}, si = out.signsIos || {}, sst = sa.selfTest || {};
  check("Sign Reader (Android): with only its own files (none missing), its first page opens its page in its place (Back leaves the app), with only its own plugins and no Back to tracker; its own check: a drawn picture in the tall window, the app's own full screen and back, its models and its face and body finder ready, a movement made by a formula read as it should be",
    !sa.error && sa.url === "/sign-reader.html" && !sa.canGoBack && sa.title === "Sign Reader" && !sa.back && sa.plugins === "Filesystem,Remote,Screen,Share" && sa.screen === "true,false" &&
      sst.ok === true && sst.ownApp === true && sst.models === "ready" && !!sst.read && !missing.length,
    JSON.stringify({ ...sa, missing }));
  check("Sign Reader (iPhone): its self-test runs by itself on its page and passes",
    !si.error && si.url === "/sign-reader.html" && si.selfTest && si.selfTest.ok === true && si.selfTest.ownApp === true && si.selfTest.back === false && si.selfTest.models === "ready", JSON.stringify(si));
  const recA = out.recipesAndroid || {}, recI = out.recipesIos || {}, recT = recA.selfTest || {};
  check("Recipe Builder (Android): with only its own files (none missing), its first page opens its page in its place (Back leaves the app), with only its own plugins and no Back to tracker; its own check: a video the phone can't play opened as a copy, each step of a recipe found in it with the model, and the page made and saved, all on the phone",
    !recA.error && recA.url === "/recipe-builder.html" && !recA.canGoBack && recA.title === "Recipe Builder" && !recA.back && recA.plugins === "Filesystem,Remote,Screen,Share" && recA.fits &&
      recT.ok === true && recT.ownApp === true && /^3 steps found/.test(recT.said) && recT.note.startsWith("Saved to Documents/Hand Tracker") && !missing.length,
    JSON.stringify({ ...recA, missing }));
  check("Recipe Builder (iPhone): its self-test runs by itself on its page and passes",
    !recI.error && recI.url === "/recipe-builder.html" && recI.selfTest && recI.selfTest.ok === true && recI.selfTest.ownApp === true && recI.selfTest.back === false && /^3 steps found/.test(recI.selfTest.said), JSON.stringify(recI));
}

// The iPhone app (ios/: the same bundle, with Capacitor's iOS bridge, stood in for here with
// ?fakeplatform=ios): only its own plugins are used (Filesystem, Share, HandBrowser) and the
// Android-only parts stay hidden. The card is the hand mouse's, with the hand browser: a website
// opens full screen with the hand-mouse pointer on it, the app shrunk to just its camera (and
// the browser's buttons); the hand mouse's calls point at its link and click it (the next page
// opens), click into its text box and type; the ⚙ button shows the app over the website and
// back; Back goes back, Close closes it. Its self-test (what the build runs in the iPhone
// simulator: the layout, the small window moving out of the pointer's way, a drag scrolling,
// the website and the app ending at the keyboard's top) passes too.
async function checkIphoneApp() {
  const win = new BrowserWindow({
    show: false, width: 390, height: 844, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code, true);
  const logs = [];
  wc.on("console-message", (...args) => {
    const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
    logs.push(d.message);
  });
  let out = {};
  try {
    await win.loadURL(`app://${HOST}/index.html?fakeplatform=ios&selftest=1`);
    for (let i = 0; i < 120 && !logs.some((m) => /^HT-SELFTEST /.test(m)); i++) await sleep(250);
    const line = logs.find((m) => /^HT-SELFTEST /.test(m));
    out.selfTest = line ? JSON.parse(line.slice(12)) : null;
    out.page = await js(`(async () => {
      const $ = (id) => document.getElementById(id);
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 10000) => { for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
      const out = {
        platform: mobile.platform, label: $("pcCard").querySelector(".section-label").textContent,
        shown: !$("pcCard").hidden && !$("handBrowser").hidden, android: [$("linkPhone").hidden, $("selfControl").hidden, $("deviceRow").hidden],
        noKeyboard: $("keyboardToggle").hidden, noRemote: !mobile.link && !mobile.phoneControl && !mobile.natnet,
        rigCard: !!mobile.remote && !$("remoteRec").hidden, noWebsite: ${NOT_THE_WEBSITE},
      };
      await mobile.browser.close();
      $("hbUrl").value = "example.com";
      $("hbOpen").click();
      out.opened = !!(await until(async () => { const s = await mobile.browser.status(); return s.open && /Example Domain/.test(s.title) && !$("hbBar").hidden && s; }));
      out.mouseOn = PcControl.isMouseOn();
      out.barTitle = $("hbTitle").textContent;
      const pip = () => document.documentElement.classList.contains("hb-pip");
      out.small = pip() && getComputedStyle($("wrap")).position === "fixed" && $("hbMouse").textContent === "✋";
      $("hbApp").click();
      out.appShown = !!(await until(async () => (await mobile.browser.status()).app && !pip() && /Hand mouse: ON/.test($("hbMouse").textContent) && $("hbBack").hidden));
      $("hbApp").click();
      out.siteShown = !!(await until(async () => !(await mobile.browser.status()).app && pip() && !$("hbBack").hidden));
      await sleep(300);
      const link = await mobile.browser.where("#more");
      mobile.pc.pointer(link.x, link.y);
      await sleep(200);
      await mobile.pc.button("left", "click");
      out.followed = !!(await until(async () => /Example Domains/.test((await mobile.browser.status()).title)));
      const box = await mobile.browser.where("#box");
      mobile.pc.pointer(box.x, box.y);
      await sleep(200);
      await mobile.pc.button("left", "click");
      await mobile.pc.text("hello");
      out.typed = document.querySelector("iframe").contentDocument.getElementById("box").value;
      $("hbBack").click();
      out.back = !!(await until(async () => /Example Domain$/.test((await mobile.browser.status()).title)));
      $("hbClose").click();
      out.closed = !!(await until(async () => !(await mobile.browser.status()).open && $("hbBar").hidden && !pip()));
      out.opens = window.__fakeCapacitor.calls.filter((c) => c[0] === "handBrowser.open").map((c) => [c[1], c[2], c[3] > 1000]);
      return out;
    })()`);
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    win.destroy();
  }
  const st = out.selfTest || {}, pg = out.page || {};
  check("The iPhone app: only its own plugins, the Android-only parts hidden, remote recording on it there (its self-test: the server, the key needed, its state and a command through the app's own requests; its Bluetooth link with the right password and a wrong one); the hand browser opens a website full screen with the hand-mouse pointer on it and the app as just its camera, and the hand mouse's calls click its link (the next page opens), click into a box and type; the app shows over it and back; Back and Close work; and its self-test (as in the iPhone simulator: full screen, the small window moving off, a drag scrolling, the website and the app ending at the keyboard's top while it's up) passes",
    !out.error && st.ok === true && st.plugins.join() === "BtLink,Filesystem,HandBrowser,RigLink,RigServer,Share" && pg.platform === "ios" && pg.label === "Hand mouse" && pg.shown &&
      st.rig && st.rig.ok === true && pg.android.every(Boolean) && pg.noKeyboard && pg.noRemote && pg.rigCard && pg.noWebsite && pg.opened && pg.mouseOn && /Example Domain/.test(pg.barTitle) && pg.small && pg.appShown && pg.siteShown && pg.followed && pg.typed === "hello" && pg.back && pg.closed &&
      pg.opens.length >= 2 && pg.opens.every(([url, aspect, script]) => /^https:\/\/example\.com\/?$/.test(url) && aspect > 0 && script),
    JSON.stringify(out));
}

// The phone as a rig, like a computer: another device (the PC's Hand Tracker, played here by
// plain requests) sees the phone's cameras listed (any new one ticked), picks the mode, starts
// the cameras (Several cameras, on the phone) and recording, sees the previews (bigger full
// screen), and the take is saved on the phone, named after its details.
async function checkPhoneAsRig(win, js) {
  const wc = win.webContents;
  await wc.loadURL(`app://${HOST}/index.html`);
  for (let i = 0; i < 60 && !(await js("!!(window.HandTracker && HandTracker.getCamera().width > 0)")); i++) await sleep(250);
  const out = {};
  const on = await js(`(async () => {
    const card = document.getElementById("remoteRec");
    document.getElementById("remoteToggle").click();
    let s = null;
    for (let i = 0; i < 50 && !(s && s.on); i++) { await new Promise((r) => setTimeout(r, 100)); s = await mobile.remote.status(); }
    await new Promise((r) => setTimeout(r, 300));
    return { card: !card.hidden, status: s, pair: !document.getElementById("remotePair").hidden, urls: document.getElementById("remoteUrls").textContent, folderBtn: !document.getElementById("remoteFolderBtn").hidden };
  })()`);
  out.on = { card: on.card, on: on.status && on.status.on, pair: on.pair, pasteable: /paste this address/.test(on.urls), folderBtn: on.folderBtn };
  // Over Bluetooth too, once a Bluetooth password is set (too short a one refused).
  out.bluetooth = await js(`(async () => {
    const $ = (id) => document.getElementById(id);
    const wait = () => new Promise((r) => setTimeout(r, 300));
    const before = { row: !$("remoteBtRow").hidden, status: $("remoteBtStatus").textContent };
    $("remoteBtPassword").value = "short";
    $("remoteBtSet").click();
    await wait();
    const short = $("remoteBtStatus").textContent;
    $("remoteBtPassword").value = "a long enough one";
    $("remoteBtSet").click();
    await wait();
    return { before, short, after: $("remoteBtStatus").textContent, cleared: $("remoteBtPassword").value === "", asked: window.__fakeCapacitor.calls.filter((c) => c[0] === "rig.setBluetoothPassword").length };
  })()`);
  const keyed = ((on.status && on.status.urls) || []).find((u) => u.keyed);
  const key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
  const base = `http://127.0.0.1:${on.status && on.status.port}`;
  const get = (p) => fetch(base + p, { headers: { "X-Key": key } });
  const post = async (body) => (await fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const state = async () => (await get("/api/state")).json();
  try {
    out.page = (await (await fetch(base + "/")).text()).includes('src="remote-client.js"');
    out.noKey = (await fetch(base + "/api/state")).status;
    const st = await state();
    out.state = { kind: st.kind, running: st.running, mode: st.mode, screenPictures: st.screenPictures };
    // The room left on the phone, its battery and its temperature, there and in the app (RigServer's storage()).
    out.room = { storage: st.storage && st.storage.text, battery: st.battery && st.battery.text, temperature: st.temperature, card: await js(`document.getElementById("remoteRoomRow").hidden ? "" : document.getElementById("remoteRoom").textContent`) };
    // The phone's cameras, listed before they start (a new one ticked by itself).
    await post({ action: "scan" });
    let a = null;
    for (let i = 0; i < 60 && !(a && a.at && !a.scanning); i++) {
      await sleep(200);
      a = (await state()).available;
    }
    // (Listed by name: Android gives cameras new ids every start, so picks and roles kept by id would be lost.)
    out.available = (a.cameras || []).map((c) => ({ present: c.present, use: c.use, byName: c.id.startsWith("cam:") }));
    // (About how many hours of takes the phone's cameras leave room for; once picked (from here: its
    // id is its name), still so after a look that couldn't list them, as one before the camera's
    // first opened can't.)
    out.roomTakes = ((await state()).storage || {}).text;
    out.pickId = a.cameras[0].id;
    out.picked = await post({ action: "pick", pick: { id: a.cameras[0].id, use: true } });
    out.roomUnlisted = await js(`RemoteRecordUI._room.unlisted().storage.text`);
    out.mode = await post({ action: "mode", mode: "freeform" });
    // (The take details are optional; with the page's hidden switch on, needed first.)
    out.defaultRequired = (await state()).detailsRequired;
    await post({ action: "settings", settings: { detailsRequired: true } });
    out.refused = await post({ action: "record" });
    await post({ action: "details", details: { contributor: "Sam Smith", location: "Lab 2", task: "Pick up cup" } });
    // Start recording starts the cameras picked first.
    out.record = await post({ action: "record" });
    let rec = null;
    for (let i = 0; i < 100 && !(rec && rec.recording && rec.cameras.length && rec.cameras.every((c) => c.fps > 0)); i++) {
      await sleep(200);
      rec = await state();
    }
    out.recording = { recording: rec.recording, locked: rec.detailsLocked, cameras: rec.cameras.length, fps: rec.cameras.map((c) => c.fps) };
    // Hands in each camera's tile (the test camera shows none).
    await js(`Promise.all([...document.querySelectorAll("#multiCamGrid iframe")].map((f) => f.contentWindow.eval(${JSON.stringify(PAGE_SIMULATION)})))`);
    let pic = null;
    for (let i = 0; i < 30 && !(pic && pic.status === 200); i++) {
      pic = await get("/api/preview?i=0");
      if (pic.status !== 200) await sleep(150);
    }
    const small = Buffer.from(await pic.arrayBuffer());
    const fullRes = await get("/api/preview?i=0&full=1");
    const big = Buffer.from(await fullRes.arrayBuffer());
    const width = (b) => {
      for (let k = 2; k < b.length - 9; ) {
        if (b[k] !== 0xff) { k++; continue; }
        if (b[k + 1] >= 0xc0 && b[k + 1] <= 0xc3) return b.readUInt16BE(k + 7);
        k += 2 + b.readUInt16BE(k + 2);
      }
      return 0;
    };
    out.preview = { status: pic.status, small: width(small), full: fullRes.status, big: width(big) };
    out.stop = await post({ action: "stop" });
    const after = await state();
    out.take = after.lastTake;
    out.saved = await js(`[...window.__fakeCapacitor.files.keys()].filter((k) => /Sam-Smith_Lab-2_Pick-up-cup_/.test(k))`);
    await post({ action: "settings", settings: { detailsRequired: false } });
    out.close = await post({ action: "close" });
    await sleep(500);
    out.closed = !(await state()).running;
  } catch (err) {
    out.error = String((err && err.stack) || err);
  }
  out.off = await js(`(async () => { document.getElementById("remoteToggle").click(); await new Promise((r) => setTimeout(r, 300)); return !(await mobile.remote.status()).on; })()`);
  const t = out.take || {};
  check("Remote recording on the phone: over Bluetooth too once its password is set (too short refused); the space left (and about how many hours of takes its cameras have room for), its battery and its battery's temperature shown, there and in the app; another device lists the phone's cameras (new ones ticked), picks the mode, starts them and recording (the take details optional; with the hidden switch on, needed; locked while recording), sees each camera (bigger full screen), and the take is saved on the phone, named after its details",
    !out.error && out.on.card && out.on.on && out.on.pair && out.on.pasteable && !out.on.folderBtn && out.page && out.noKey === 401 &&
      out.bluetooth.before.row && /set a password/.test(out.bluetooth.before.status) && /8 to 63/.test(out.bluetooth.short) &&
      out.bluetooth.after === "on, with its password" && out.bluetooth.cleared && out.bluetooth.asked === 1 &&
      out.state.kind === "rig" && !out.state.running && out.state.screenPictures === undefined &&
      /^52\.0 GB free of 128 GB/.test(out.room.storage || "") && out.room.battery === "Battery 62%: about 6 h left" &&
      out.room.card.startsWith("Space: 52.0 GB free of 128 GB") && out.room.card.endsWith(" · Battery 62%: about 6 h left · Battery temperature: 31 °C") &&
      out.room.temperature && out.room.temperature.text === "Battery temperature: 31 °C" && out.room.temperature.hot === false &&
      out.available.length >= 1 && out.available.every((c) => c.present && c.use && c.byName) &&
      /^52\.0 GB free of 128 GB · about .+ of takes \(\d+ cameras?, /.test(out.roomTakes || "") && (out.roomTakes || "").includes(` of takes (${out.available.length} camera`) && out.picked.ok && out.roomUnlisted === out.roomTakes &&
      out.mode.ok && out.defaultRequired === false && out.refused.ok === false && (out.refused.missing || []).length === 3 &&
      out.record.ok && out.recording.recording && out.recording.locked && out.recording.cameras === out.available.length &&
      out.preview.status === 200 && out.preview.full === 200 && out.preview.big > out.preview.small &&
      out.stop.ok && t.ok && /^Sam-Smith_Lab-2_Pick-up-cup_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_\d+s[.-]/.test((t.files || [])[0] || "") && out.saved.length >= 1 && out.close.ok && out.closed && out.off,
    JSON.stringify(out));
}

// Remote recording from the Android app: Remote recording at the top opens remote.html in
// place, and a computer's address (pasted with its code) opens that computer's page right here
// (remote-client.html), the app reaching it (Remote.rigRequest). The computer is played by a
// remote recording server here, with a stand-in for its main window.
async function checkRemoteFromPhone(win, js) {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const wc = win.webContents;
  // From the app's main page (a check before may have left the Recording Converter open).
  await wc.loadURL(`app://${HOST}/index.html`);
  for (let i = 0; i < 60 && !(await js("!!(window.HandTracker && HandTracker.getCamera().width > 0)")); i++) await sleep(250);
  const state = {
    running: false, recording: false, mode: "stereo", requirement: { ok: true, missing: [], message: "" }, detailsRequired: true,
    details: { contributor: "", location: "", task: "" }, cameras: [],
    available: { at: 1, scanning: false, note: "", cameras: [{ id: "oak:PHONE-TEST", label: "Luxonis OAK-D …E-TEST", present: true, use: true, role: "head" }] },
  };
  const asked = [];
  // Its takes folder: one take, to download to the phone and then delete from the computer.
  const takesDir = fs.mkdtempSync(path.join(require("os").tmpdir(), "hand-tracker-android-takes-"));
  fs.writeFileSync(path.join(takesDir, "Phone-Take_2026-10-02_12-00-00_1s.json"), JSON.stringify({ format_version: 2, hands: [] }));
  const server = new RemoteRecordServer({
    keyStore: null, host: "rig-test", hotspot: () => null, takes: () => takesDir,
    page: (name) => fs.readFileSync(path.join(ROOT, name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8"),
    ask: async (action, extra) => {
      asked.push(action);
      if (action === "mode") state.mode = extra.mode;
      server.setState(state);
      return { ok: true, message: "" };
    },
  });
  server.setState(state);
  const { port } = await server.start();
  const out = {};
  // A step that leaves the page (its own answer may never come: the page goes first).
  const navigated = (step) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No page loaded (still at ${wc.getURL()})`)), 20000);
    wc.once("did-finish-load", () => {
      clearTimeout(timer);
      resolve();
    });
    Promise.resolve(step()).catch(() => {});
  });
  try {
    await navigated(() => js("document.getElementById('remoteLink').click(); true"));
    out.launcher = await js(`({ path: location.pathname, back: !document.getElementById("back").hidden, where: document.getElementById("whereNote").textContent })`);
    const address = `http://127.0.0.1:${port}/#k=${server.key}`;
    await navigated(() => js(`document.getElementById("host").value = ${JSON.stringify(address)}; document.querySelector("#connectForm button[type=submit]").click(); true`));
    out.client = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 100 && !/rig-test/.test(document.getElementById("title").textContent); i++) await sleep(150);
      const pressed = () => [...document.querySelectorAll("#modes button")].find((b) => b.getAttribute("aria-pressed") === "true").textContent;
      const before = pressed();
      document.querySelector('#modes button[data-mode="ego"]').click();
      for (let i = 0; i < 40 && pressed() !== "Ego"; i++) await sleep(150);
      return { path: location.pathname, hash: location.hash, title: document.getElementById("title").textContent, status: document.getElementById("status").textContent,
        rows: [...document.querySelectorAll("#camRows .camrow label")].map((r) => r.textContent.trim()), before, after: pressed(), back: !document.getElementById("back").hidden,
        calls: window.__fakeCapacitor.calls.filter((c) => c[0] === "remote.rigRequest").length, fits: document.documentElement.scrollWidth <= innerWidth + 1 };
    })()`);
    // Its takes, saved into Documents/Hand Tracker/Takes from <computer>, then deleted there.
    out.takes = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      document.getElementById("takesRefresh").click();
      const rows = () => [...document.querySelectorAll("#takeRows .takerow")];
      for (let i = 0; i < 100 && !rows().length; i++) await sleep(100);
      const listed = rows().length;
      rows()[0].querySelector("input").click();
      document.getElementById("takesGet").click();
      for (let i = 0; i < 100 && !/on this device|Nothing came/.test(document.getElementById("takesNote").textContent); i++) await sleep(100);
      const note = document.getElementById("takesNote").textContent;
      const saved = [...window.__fakeCapacitor.files.keys()].filter((k) => k.startsWith("Hand Tracker/Takes from rig-test/"));
      document.getElementById("takesDel").click();
      document.getElementById("takesDel").click();
      for (let i = 0; i < 100 && rows().length; i++) await sleep(100);
      return { listed, note, saved, after: rows().length };
    })()`);
    out.takesLeft = fs.readdirSync(takesDir);
    // One camera running, held upright (a phone's): it takes the whole grid, in its own tall
    // shape (no black bars), and the roles with no camera are listed under it.
    state.running = true;
    state.cameras = [{ index: 0, name: "Cam 1", roleId: "head", role: "Head", label: "camera 0, facing back", rotation: 0, mirror: true, fps: 30, hands: [], error: "" }];
    server.setState(state);
    const { nativeImage } = require("electron");
    const portrait = nativeImage.createFromBitmap(Buffer.alloc(180 * 320 * 4, 120), { width: 180, height: 320 }).toJPEG(70);
    const feed = setInterval(() => server.setPreview(0, portrait), 150);
    try {
      out.one = await js(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const img = () => document.querySelector("#cam0 img");
        for (let i = 0; i < 100 && !(img() && !img().hidden && img().naturalWidth); i++) await sleep(150);
        await sleep(300);
        const pic = document.querySelector("#cam0 .pic"), r = pic.getBoundingClientRect();
        return { one: document.getElementById("grid").classList.contains("one"), missing: document.getElementById("missing").textContent,
          ratio: pic.style.aspectRatio, w: Math.round(r.width), h: Math.round(r.height), boxes: document.querySelectorAll("#grid .cam").length };
      })()`);
    } finally {
      clearInterval(feed);
    }
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    server.stop();
  }
  out.asked = [...new Set(asked)];
  const c = out.client || {};
  check("Remote recording from the app: its page opens in place, and a computer's page opens right here, reaching the computer through the app (its cameras, a mode changed); one camera fills the grid in its own shape, the roles with none listed",
    !out.error && out.launcher.path === "/remote.html" && out.launcher.back && /opens here/.test(out.launcher.where) &&
      c.path === "/remote-client.html" && c.hash === "" && c.title === "Remote Recording on rig-test" && /Cameras off/.test(c.status) && c.rows.length === 1 &&
      c.before === "Stereo" && c.after === "Ego" && c.back && c.calls > 2 && c.fits && out.asked.includes("mode") &&
      out.takes && out.takes.listed === 1 && /on this device \(Documents\/Hand Tracker\/Takes from rig-test\)/.test(out.takes.note) &&
      out.takes.saved.join() === "Hand Tracker/Takes from rig-test/Phone-Take_2026-10-02_12-00-00_1s.json" && out.takes.after === 0 && out.takesLeft.length === 0 &&
      out.one && out.one.one && out.one.boxes === 1 && out.one.missing === "Not connected: Chest, Left wrist, Right wrist" && out.one.ratio === "180 / 320" && out.one.h > out.one.w * 1.5,
    JSON.stringify(out));
}

// Remote recording from the iPhone app (?fakeplatform=ios): remote.html offers Bluetooth (not a
// Bluetooth network: an iPhone has none), a computer's address opens its page right here, the
// app reaching it (RigLink, RemoteLink.swift); and over Bluetooth Low Energy (BtLink, the
// computer's link electron/bluetooth-link.js running here): its password the first time, the
// computer asked for by name picked from those near by, a camera's picture when tapped.
async function checkIphoneRemote() {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const { BluetoothLink, makeSecret } = require("../electron/bluetooth-link.js");
  const win = new BrowserWindow({
    show: false, width: 390, height: 844, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code, true);
  const state = {
    running: true, recording: false, mode: "freeform", requirement: { ok: true, missing: [], message: "" }, detailsRequired: false,
    details: { contributor: "", location: "", task: "" },
    cameras: [{ index: 0, name: "Cam 1", roleId: "head", role: "Head", label: "camera 0", rotation: 0, mirror: false, fps: 30, hands: [], error: "" }],
    available: { at: 1, scanning: false, note: "", cameras: [] },
  };
  const server = new RemoteRecordServer({
    keyStore: null, host: "rig-test", hotspot: () => null,
    page: (name) => fs.readFileSync(path.join(ROOT, name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8"),
    ask: async () => ({ ok: true, message: "" }),
  });
  server.setState(state);
  server.setPreview(0, require("electron").nativeImage.createFromBitmap(Buffer.alloc(64 * 48 * 4, 120), { width: 64, height: 48 }).toJPEG(70));
  const { port } = await server.start();
  const secret = { ...makeSecret("correct horse 42"), from: "hotspot" };
  const link = new BluetoothLink({ name: "rig-test", secret: () => secret, relay: (r) => server.relay(r), send: (frame) => !wc.isDestroyed() && wc.send("fake-btlink:notify", frame.toString("base64")) });
  ipcMain.handle("fake-btlink:info", () => link.info().toString("base64"));
  ipcMain.handle("fake-btlink:write", (_e, b64) => link.received("/dev/fake-iphone", Buffer.from(b64, "base64"), 185));
  const navigated = (step) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No page loaded (still at ${wc.getURL()})`)), 20000);
    wc.once("did-finish-load", () => {
      clearTimeout(timer);
      resolve();
    });
    Promise.resolve(step()).catch(() => {});
  });
  const PAGE = `
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
    const shown = (id) => !!$(id) && !$(id).hidden && !$(id).closest("[hidden]");
  `;
  const out = {};
  try {
    await win.loadURL(`app://${HOST}/remote.html?fakeplatform=ios`);
    await js(`localStorage.setItem("__fakeBtLe", ${JSON.stringify(JSON.stringify([{ id: "1F0E-OTHER", name: "Other" }, { id: "1F0E-RIG", name: "rig-test" }]))}); localStorage.removeItem("hand-tracker-bluetooth-keys"); true`);
    out.launcher = await js(`(async () => {
      ${PAGE}
      return { platform: Capacitor.getPlatform(), card: shown("btCard"), web: shown("btWeb"), android: shown("btAndroid"), settings: shown("btSettings"), where: $("whereNote").textContent };
    })()`);
    await navigated(() => js(`document.getElementById("host").value = ${JSON.stringify(`http://127.0.0.1:${port}/#k=${server.key}`)}; document.querySelector("#connectForm button[type=submit]").click(); true`));
    out.network = await js(`(async () => {
      ${PAGE}
      const title = await until(() => /rig-test/.test($("title").textContent) && $("title").textContent);
      return { path: location.pathname + location.search, title, riglink: window.__fakeCapacitor.calls.filter((c) => c[0] === "riglink.rigRequest").length };
    })()`);
    // Its Bluetooth button (beside the computer saved on remote.html) opens it over Bluetooth.
    await wc.loadURL(`app://${HOST}/remote.html`);
    await navigated(() => js(`[...document.querySelectorAll("#saved button")].find((b) => b.textContent === "Bluetooth").click(); true`));
    out.ble = await js(`(async () => {
      ${PAGE}
      const panel = await until(() => shown("btPanel") && shown("btPassword"));
      $("btPassword").value = "correct horse 42";
      $("btConnect").click();
      // (Saved as 127.0.0.1, it's "rig-test" over Bluetooth: picked from the two near by.)
      const pick = await until(() => [...$("btDevices").querySelectorAll("button")].find((b) => b.textContent === "rig-test"));
      const listed = [...$("btDevices").querySelectorAll("button")].map((b) => b.textContent);
      const asked = $("btNote").textContent;
      if (pick) pick.click();
      const title = await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      if (!title) return { path: decodeURIComponent(location.search), panel: !!panel, title: $("title").textContent, message: $("message").textContent, note: $("btNote").textContent, calls: window.__fakeCapacitor.calls.filter((c) => c[0].startsWith("btlink.")).map((c) => c.join(" ")) };
      await until(() => document.querySelector("#cam0 .pic span") && /tap for its picture/.test(document.querySelector("#cam0 .pic span").textContent));
      if (!document.querySelector("#cam0 .pic")) return { title, noCam: true, status: $("status").textContent };
      document.querySelector("#cam0 .pic").click();
      const picture = !!(await until(() => !document.querySelector("#cam0 img").hidden && document.querySelector("#cam0 img").naturalWidth === 64));
      const calls = window.__fakeCapacitor.calls.filter((c) => c[0].startsWith("btlink.")).map((c) => c.join(" "));
      return { path: decodeURIComponent(location.search), panel: !!panel, listed, asked, title, picture, calls, kept: (localStorage.getItem("hand-tracker-bluetooth-keys") || "").length };
    })()`);
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    ipcMain.removeHandler("fake-btlink:info");
    ipcMain.removeHandler("fake-btlink:write");
    server.stop();
    win.destroy();
  }
  const l = out.launcher || {}, n = out.network || {}, b = out.ble || {};
  check("Remote recording from the iPhone app: remote.html offers Bluetooth (no Bluetooth network), a computer's address opens its page right here (the app reaching it), and its Bluetooth button connects over Bluetooth Low Energy (picked from those near by when its name there isn't the one saved, its password once, a camera's picture when tapped)",
    !out.error && l.platform === "ios" && l.card && l.web && !l.android && !l.settings && /opens here/.test(l.where) &&
      /remote-client\.html\?rig=127\.0\.0\.1/.test(n.path) && n.title === "Remote Recording on rig-test" && n.riglink > 0 &&
      /bt=127\.0\.0\.1/.test(b.path) && b.panel && (b.listed || []).join() === "Other,rig-test" && /Which computer/.test(b.asked) && b.title === "Remote Recording on rig-test (Bluetooth)" && b.picture &&
      (b.calls || []).includes("btlink.connect 1F0E-RIG") && b.kept > 40,
    JSON.stringify(out));
}

// Remote recording from the Android app over a computer's Bluetooth network (BtNet.java; the
// stand-in plugin's network is set in localStorage "__fakeBtNet"): remote.html says how to join
// it and opens Bluetooth settings; with the phone on none the computer's page says so; on it, the
// computer asks for its Bluetooth password (the wrong one is said), the right one connects (the
// page over Bluetooth), and it's kept: the page connects again without it. A computer out of
// reach over the network: its Bluetooth network by itself when the phone is on that computer's
// (by name), else offered; a computer asked for that isn't the one on it is said. The computer
// is a remote recording server here that takes these requests as from its Bluetooth network.
// With a VPN keeping the app off that network (or the phone on none), over Bluetooth Low Energy
// instead, by itself (the app's BtLink plugin; the computer's link, electron/bluetooth-link.js,
// runs here): its password the first time (only its key kept), the computer asked for by name
// picked from those near by, a camera's picture when its box is tapped.
async function checkRemoteBluetoothNetwork(win, js) {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const { BluetoothLink, makeSecret } = require("../electron/bluetooth-link.js");
  const wc = win.webContents;
  const state = {
    running: false, recording: false, mode: "freeform", requirement: { ok: true, missing: [], message: "" }, detailsRequired: false,
    details: { contributor: "", location: "", task: "" }, cameras: [],
    available: { at: 1, scanning: false, note: "", cameras: [{ id: "oak:BT-TEST", label: "Luxonis OAK-D …T-TEST", present: true, use: true, role: "head" }] },
  };
  // Its requests marked by the stand-in plugin are from its Bluetooth network (a phone at 10.43.0.7).
  class BluetoothNetworkServer extends RemoteRecordServer {
    bluetoothPeer(req) {
      return !!req.headers["x-fake-bt"] && super.bluetoothPeer(req, "10.43.0.1", "10.43.0.7");
    }
  }
  const tried = [];
  const server = new BluetoothNetworkServer({
    keyStore: null, host: "rig-test", hotspot: () => null,
    bluetoothPassword: (text) => (tried.push(text.length), text === "correct horse 42"),
    page: (name) => fs.readFileSync(path.join(ROOT, name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8"),
    ask: async () => ({ ok: true, message: "" }),
  });
  server.setState(state);
  const { port } = await server.start();
  const out = {};
  // The computer's Bluetooth Low Energy link, its frames to and from the stand-in plugin.
  const secret = { ...makeSecret("correct horse 42"), from: "hotspot" };
  const link = new BluetoothLink({ name: "rig-test", secret: () => secret, relay: (r) => server.relay(r), send: (frame) => !wc.isDestroyed() && wc.send("fake-btlink:notify", frame.toString("base64")) });
  ipcMain.handle("fake-btlink:info", () => link.info().toString("base64"));
  // (A write's done when the computer has it, not when it has answered: as the platform helpers do.)
  ipcMain.handle("fake-btlink:write", (_e, b64) => void link.received("/dev/fake-phone", Buffer.from(b64, "base64"), 247));
  const navigated = (step) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No page loaded (still at ${wc.getURL()})`)), 20000);
    wc.once("did-finish-load", () => {
      clearTimeout(timer);
      resolve();
    });
    Promise.resolve(step()).catch(() => {});
  });
  const setNet = (net) => js(`localStorage.setItem("__fakeBtNet", ${JSON.stringify(JSON.stringify(net))}); Object.keys(localStorage).filter((k) => k.startsWith("__fakeBtPw:")).length`);
  const PAGE = `
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
    const shown = (id) => !$(id).hidden && !$(id).closest("[hidden]");
  `;
  const on = { on: true, port, device: { name: "rig-test", id: "AA:BB:CC:DD:EE:01" } };
  try {
    await wc.loadURL(`app://${HOST}/remote.html`);
    await setNet({ on: false });
    for (const k of await js(`Object.keys(localStorage).filter((k) => k.startsWith("__fakeBtPw:"))`)) await js(`localStorage.removeItem(${JSON.stringify(k)})`);
    await wc.loadURL(`app://${HOST}/remote.html`);
    out.launcher = await js(`(async () => {
      ${PAGE}
      await until(() => !$("btNow").hidden);
      $("btSettings").click();
      await sleep(200);
      return { card: shown("btCard"), android: shown("btAndroid"), web: shown("btWeb"), now: $("btNow").textContent, settings: window.__fakeCapacitor.calls.some((c) => c[0] === "remote.openBluetoothSettings") };
    })()`);
    await navigated(() => js(`document.getElementById("btOpen").click(); true`));
    out.off = await js(`(async () => {
      ${PAGE}
      await until(() => shown("btPanel") && /Bluetooth Low Energy/.test($("btNote").textContent) && shown("btSettings"));
      return { url: location.search, note: $("btNote").textContent, settings: shown("btSettings"), password: shown("btJoin"), asked: window.__fakeCapacitor.calls.some((c) => c[0] === "remote.bluetoothNetwork" && c[1]) };
    })()`);
    await setNet(on);
    out.connect = await js(`(async () => {
      ${PAGE}
      const asked = await until(() => shown("btJoin") && $("btNote").textContent);
      $("btPassword").value = "wrong horse 42";
      $("btConnect").click();
      const wrong = await until(() => /isn't its password/.test($("message").textContent) && $("message").textContent);
      $("btPassword").value = "correct horse 42";
      $("btConnect").click();
      const title = await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      return { asked, wrong, title, message: $("message").textContent, panelGone: $("btPanel").hidden, rows: document.querySelectorAll("#camRows .camrow").length };
    })()`);
    out.kept = await js(`Object.keys(localStorage).filter((k) => k.startsWith("__fakeBtPw:")).join()`);
    // A new page: the password kept, connects without it.
    await wc.loadURL(`app://${HOST}/remote-client.html?rig=10.43.0.1%3A47821`);
    out.again = await js(`(async () => {
      ${PAGE}
      const title = await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      return { title, panel: !$("btPanel").hidden };
    })()`);
    // Out of reach over the network, the phone on that computer's Bluetooth network (by name): there by itself.
    await setNet({ ...on, device: { name: "localhost", id: "AA:BB:CC:DD:EE:01" } });
    await wc.loadURL(`app://${HOST}/remote-client.html?rig=localhost%3A1`);
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 20000);
      const look = () => (/10\.43\.0\.1/.test(decodeURIComponent(wc.getURL())) ? (clearTimeout(timer), resolve()) : setTimeout(look, 200));
      look();
    });
    out.auto = await js(`(async () => {
      ${PAGE}
      const title = await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      const other = await until(() => /not localhost/.test($("message").textContent) && $("message").textContent);
      return { url: decodeURIComponent(location.search), title, other };
    })()`);
    // Another computer out of reach: offered, not by itself.
    await wc.loadURL(`app://${HOST}/remote-client.html?rig=127.0.0.1%3A1`);
    out.offer = await js(`(async () => {
      ${PAGE}
      await until(() => shown("btNetOpen"));
      await sleep(1500);
      return { url: location.search, note: $("btNote").textContent, open: shown("btNetOpen"), password: shown("btJoin") };
    })()`);
    await navigated(() => js(`document.getElementById("btNetOpen").click(); true`));
    out.offered = await js(`(async () => {
      ${PAGE}
      const title = await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      return { url: decodeURIComponent(location.search), title };
    })()`);
    // A VPN keeps the app off the Bluetooth network: Bluetooth Low Energy by itself, to the
    // computer asked for (two near by), its password the first time.
    await setNet({ ...on, blocked: true });
    await js(`localStorage.setItem("__fakeBtLe", ${JSON.stringify(JSON.stringify([{ id: "AA:00:00:00:00:02", name: "Other" }, { id: "AA:00:00:00:00:01", name: "rig-test" }]))}); localStorage.removeItem("hand-tracker-bluetooth-keys"); true`);
    server.setState({ ...state, running: true, cameras: [{ index: 0, name: "Cam 1", roleId: "head", role: "Head", label: "camera 0", rotation: 0, mirror: false, fps: 30, hands: [], error: "" }] });
    server.setPreview(0, require("electron").nativeImage.createFromBitmap(Buffer.alloc(64 * 48 * 4, 120), { width: 64, height: 48 }).toJPEG(70));
    await wc.loadURL(`app://${HOST}/remote-client.html?rig=10.43.0.1%3A47821&want=rig-test`);
    out.le = await js(`(async () => {
      ${PAGE}
      const asked = await until(() => shown("btJoin") && $("btNote").textContent);
      $("btPassword").value = "correct horse 42";
      $("btConnect").click();
      const title = await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      const tap = await until(() => document.querySelector("#cam0 .pic span") && /tap for its picture/.test(document.querySelector("#cam0 .pic span").textContent));
      document.querySelector("#cam0 .pic").click();
      const picture = !!(await until(() => !document.querySelector("#cam0 img").hidden && document.querySelector("#cam0 img").naturalWidth === 64));
      const calls = window.__fakeCapacitor.calls.filter((c) => c[0].startsWith("btlink.")).map((c) => c.join(" "));
      return { asked, title, message: $("message").textContent, panelGone: $("btPanel").hidden, tap: !!tap, picture, calls, kept: (localStorage.getItem("hand-tracker-bluetooth-keys") || "").length };
    })()`);
    // Again: the key kept, no password asked.
    await wc.loadURL(`app://${HOST}/remote-client.html?rig=10.43.0.1%3A47821&want=rig-test`);
    out.leAgain = await js(`(async () => {
      ${PAGE}
      const title = await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      return { title, password: shown("btJoin") };
    })()`);
    // Full screen over it: pictures (30 a second at the computer), two requests on their way at
    // once (the notifications passed on together, as the Android app does).
    const fullNow = { n: 0, most: 0, asked: 0 };
    const relay = server.relay.bind(server);
    server.relay = async (r) => {
      const isFull = /full=1/.test(r.path || "");
      if (isFull) (fullNow.n++, fullNow.asked++, (fullNow.most = Math.max(fullNow.most, fullNow.n)));
      try {
        return await relay(r);
      } finally {
        if (isFull) fullNow.n--;
      }
    };
    const pic = require("electron").nativeImage.createFromBitmap(Buffer.alloc(64 * 48 * 4, 90), { width: 64, height: 48 }).toJPEG(70);
    const feed = setInterval(() => server.setPreview(0, pic), 33);
    try {
      out.leFull = await js(`(async () => {
        ${PAGE}
        // (The first tap gets its picture; a tap on that picture opens it full screen.)
        const pic = await until(() => document.querySelector("#cam0 .pic")), img = pic.querySelector("img");
        if (img.hidden) pic.click();
        const got = !!(await until(() => !img.hidden, 15000));
        pic.click();
        const rate = await until(() => /^[1-9]\\d* fps$/.test($("fullRate").textContent) && $("fullRate").textContent, 8000);
        await sleep(1500);
        const shownNow = !!(await until(() => !$("full").hidden && $("fullImg").naturalWidth === 64, 1000)); // (between two pictures it has no size)
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        return { got, rate, shown: shownNow };
      })()`);
    } finally {
      clearInterval(feed);
      server.relay = relay;
    }
    out.leFull.atOnce = fullNow.most;
    out.leFull.asked = fullNow.asked;
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    ipcMain.removeHandler("fake-btlink:info");
    ipcMain.removeHandler("fake-btlink:write");
    await js(`localStorage.removeItem("__fakeBtLe"); localStorage.removeItem("hand-tracker-bluetooth-keys"); true`).catch(() => {});
    server.stop();
    await js(`localStorage.removeItem("__fakeBtNet"); Object.keys(localStorage).filter((k) => k.startsWith("__fakeBtPw:")).forEach((k) => localStorage.removeItem(k)); true`).catch(() => {});
  }
  out.tried = tried;
  const l = out.launcher || {}, off = out.off || {}, c = out.connect || {};
  check("Remote recording from the app over a computer's Bluetooth network: remote.html says how to join it and opens Bluetooth settings; on none, the computer's page says so; on it, its Bluetooth password is asked for (the wrong one said), the right one connects (over Bluetooth) and is kept; a computer out of reach goes over its Bluetooth network by itself (by name), another one's is offered, and a different computer on it is said; with a VPN keeping the app off it, Bluetooth Low Energy by itself (the computer asked for, its password once, a camera's picture on a tap, full screen from a tap on that picture, with two requests on their way at once)",
    !out.error && l.card && l.android && !l.web && /isn't on/.test(l.now) && l.settings &&
      /rig=10\.43\.0\.1/.test(decodeURIComponent(off.url || "")) && /Bluetooth Low Energy.*Faster: pair/.test(off.note) && off.settings && !off.password && off.asked &&
      /rig-test needs its Bluetooth password/.test(c.asked || "") && c.wrong && c.title === "Remote Recording on rig-test (Bluetooth)" && c.panelGone && /Connected to rig-test over Bluetooth/.test(c.message) && c.rows === 1 &&
      out.kept === "__fakeBtPw:AA:BB:CC:DD:EE:01" && out.again && out.again.title === "Remote Recording on rig-test (Bluetooth)" && !out.again.panel &&
      out.auto && /rig=10\.43\.0\.1:47821&want=localhost/.test(out.auto.url) && out.auto.title && out.auto.other &&
      out.offer && /rig=127/.test(decodeURIComponent(out.offer.url)) && out.offer.open && !out.offer.password && /Can't reach 127\.0\.0\.1/.test(out.offer.note) &&
      out.offered && /want=127\.0\.0\.1/.test(out.offered.url) && out.offered.title &&
      out.le && /VPN/.test(out.le.asked || "") && /needs its Bluetooth password/.test(out.le.asked || "") && out.le.title === "Remote Recording on rig-test (Bluetooth)" &&
      out.le.panelGone && out.le.tap && out.le.picture && out.le.calls.includes("btlink.connect AA:00:00:00:00:01") && !out.le.calls.includes("btlink.connect AA:00:00:00:00:02") && out.le.kept > 40 &&
      out.leAgain && out.leAgain.title === "Remote Recording on rig-test (Bluetooth)" && !out.leAgain.password &&
      out.leFull && out.leFull.got && out.leFull.rate && out.leFull.shown && out.leFull.atOnce === 2 && out.leFull.asked > 4,
    JSON.stringify(out));
}

// (A check's window closing, with none left, isn't the end: the run says when it's done.)
app.on("window-all-closed", () => {});
app.whenReady().then(() =>
  run()
    .catch((err) => check("Check run finished without crashing", false, err.stack || String(err)))
    .finally(() => {
      const failed = results.filter((r) => !r.ok).length;
      console.log(`\n${results.length - failed}/${results.length} checks passed. Output: ${outDir}`);
      if (cameraCrashedAt) console.log(`(Chromium's fake test camera crashed at ${cameraCrashedAt}: camera checks after that couldn't pass.)`);
      app.exit(failed ? (cameraCrashedAt ? CAMERA_CRASHED : 1) : 0);
    })
);
