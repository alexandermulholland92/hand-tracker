/**
 * check-cluster-call.js — checks the Cluster Call app (its own app: --app=call) with two devices simulated on this computer
 * (HT_CLUSTER_CALL_SIM: "Desk" and "Pi", each with its own service and page), and Chromium's test camera and
 * microphone:  npm run check:cluster-call
 * Checked: each lists the other, ready for calls; a call rings the other; declined; not answered in time (missed);
 * answered: both in the call, each receiving the other's pictures and sound; mute and camera off shown on the other
 * side; zoom (your view, your camera, theirs asked first) and each way's Sharp / Smooth; the button bar, Zoom & picture and
 * your own picture made small and back, your own picture dragged to any size (kept for the next call, which starts with
 * all shown); the camera switched off and back mid-call; a third device calling one in a call: busy; hung up: both back,
 * their cameras let go; a page in a hidden window (as at login, waiting) never opens a camera; the service refuses a
 * web page, and anything but its own devices.
 * Outside Tailscale (2026-11-29), through a stand-in for the meeting point on hand-tracker.com (fake-meet.js, the same
 * home.js): Desk sets up your home, Pi takes it from Desk; a guest's invite link opened in a browser (no Tailscale):
 * its call rings the devices with Ring for guests on, answered (pictures and sound both ways, Desk's own addresses left
 * out, the relay's credentials for the guest only once answered), called back, no one to answer, both ringing and one
 * answering, removed; a pairing link opened in another browser: paired, calls Pi and is called, once only, removed. And
 * someone else's Tailscale ("Sam's laptop", a third simulated device): lists Desk as Alex's, calls it, Desk's answer
 * picked up by it.
 */
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const http = require("http");
const { spawn, spawnSync } = require("child_process");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (${String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 2500)})`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(200);
  }
  return null;
}

const PORTS = [47971, 47972];
const RING_MS = 5000;
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "cluster-call-check-")));
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
// (the test camera playing a file: Chromium's own pattern crashes now and then, and then no camera opens: fake-camera.js)
const fakeCamera = require("./fake-camera.js").fakeCameraFile();
if (fakeCamera) app.commandLine.appendSwitch("use-file-for-fake-video-capture", fakeCamera);
process.argv.push("--app=clustercall");
// (Computer sound: the app's answer to its page kept, to be asked here; the page itself is given a tone in its place, so
// neither this computer's real sound nor its screen is ever taken in a check)
let giveSound = null;
app.whenReady().then(() => {
  const ses = require("electron").session.defaultSession, set = ses.setDisplayMediaRequestHandler.bind(ses);
  ses.setDisplayMediaRequestHandler = (handler, options) => set((giveSound = handler), options);
});
// (Sam's laptop: someone else's device, one of Alex's shared with Sam: owners say whose each other device is, from each side)
const SAM = 47979;
process.env.HT_CLUSTER_CALL_SIM = JSON.stringify([{ name: "Desk", port: PORTS[0], owners: { [SAM]: "Sam" } }, { name: "Pi", port: PORTS[1], owners: { [SAM]: "Sam" } },
  { name: "Phone", port: 47975, external: true }, { name: "Sam's laptop", port: SAM, owners: { [PORTS[0]]: "Alex", [PORTS[1]]: "Alex", 47975: "Alex" } }]);
// (the meeting point on hand-tracker.com: fake-meet.js on this port; or, HT_MEET_URL, the real one run on this computer by
// Cloudflare's own runtime: wrangler dev of cloudflare/call, or wrangler pages dev of cloudflare/site in front of it)
const MEET_PORT = 47978;
const MEET_URL = process.env.HT_MEET_URL || `ws://127.0.0.1:${MEET_PORT}/call/ws`;
const STAND_IN = !process.env.HT_MEET_URL;
process.env.HT_CLUSTER_CALL_MEET = MEET_URL;
process.env.HT_CLUSTER_CALL_RIG = "127.0.0.1:47974"; // (the Pi's Hand Tracker: the stand-in below)
// Use from hand-tracker.com: Desk's HTTPS address, with a certificate for 127.0.0.1 made here (openssl, standing in for
// Tailscale's); hand-tracker.com stood in for by a server of this folder's pages on WEB_SITE.
const WEB_SITE = 47976, WEB_PORT = 47977;
const webCert = (() => {
  const openssl = [process.env.OPENSSL, "C:/Program Files/Git/mingw64/bin/openssl.exe", "C:/Program Files/Git/usr/bin/openssl.exe", "/usr/bin/openssl", "/opt/homebrew/bin/openssl", "/usr/local/bin/openssl"]
    .find((p) => p && fs.existsSync(p)) || "openssl";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cluster-call-web-"));
  const cert = path.join(dir, "cert.pem"), key = path.join(dir, "key.pem");
  const r = spawnSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { encoding: "utf8" });
  return r.status === 0 && fs.existsSync(cert) ? { cert, key } : null;
})();
if (webCert) process.env.HT_CLUSTER_CALL_WEB = JSON.stringify({ origin: `http://127.0.0.1:${WEB_SITE}`, port: WEB_PORT, ...webCert });
require("../electron/main.js");

// A stand-in Hand Tracker on the Pi (its rig service): one camera ("North", an OAK say) whose pictures are 320 × 180
// (a size no test webcam gives, so the call's picture is known to be this one's), about 15 a second once started.
const rig = { commands: [], running: false, seq: 0, frames: [] };
const rigServer = http.createServer((req, res) => {
  const url = new URL(req.url, "http://rig");
  const json = (code, body) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && url.pathname === "/api/state") return json(200, { cameras: [{ name: "Cam 1", role: "North", fps: rig.running ? 15 : 0 }], recording: false, sentry: false });
  if (req.method === "POST" && url.pathname === "/api/command") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const a = (JSON.parse(body || "{}") || {}).action;
      rig.commands.push(a);
      if (a === "cameras") rig.running = true;
      if (a === "close") rig.running = false;
      json(200, { ok: true, message: a === "cameras" ? "Starting the cameras…" : "Cameras stopped." });
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/preview") {
    if (!rig.running || !rig.frames.length) return setTimeout(() => (res.writeHead(204), res.end()), 100);
    return setTimeout(() => {
      const n = ++rig.seq;
      const data = rig.frames[n % rig.frames.length];
      res.writeHead(200, { "Content-Type": `image/jpeg; seq=${n}`, "Content-Length": data.length });
      res.end(data);
    }, 66);
  }
  json(404, {});
});

// A third device standing in (it only takes signals): what a device already in a call says to it.
const third = { got: [] };
const thirdServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    try {
      third.got.push(JSON.parse(body));
    } catch {}
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });
});

function post(port, body, headers = {}) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body));
    const q = http.request({ host: "127.0.0.1", port, path: "/vc/signal", method: "POST", headers: { "Content-Type": "application/json", "Content-Length": data.length, ...headers } }, (r) => {
      let t = "";
      r.on("data", (c) => (t += c));
      r.on("end", () => resolve({ status: r.statusCode, body: t }));
    });
    q.on("error", () => resolve({ status: 0 }));
    q.end(data);
  });
}


const phoneOutside = { status: null };
// The phone's service (ClusterCallServer.java) on this computer's Java: compiled, started on port 47975 as "Phone";
// { lines (what it said), ask(request) -> its answer, stop() }, or null without Java.
async function startPhone() {
  const isWin = process.platform === "win32";
  const home = [process.env.JAVA_HOME, isWin && "C:/Program Files/Android/Android Studio/jbr", !isWin && "/Applications/Android Studio.app/Contents/jbr/Contents/Home", !isWin && path.join(os.homedir(), "android-studio/jbr")]
    .find((d) => d && fs.existsSync(path.join(d, "bin", isWin ? "javac.exe" : "javac")));
  if (!home) return null;
  const bin = (t) => path.join(home, "bin", isWin ? `${t}.exe` : t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cluster-call-java-"));
  const java_ = (f) => path.join(ROOT, "android/app/src/calls/java/com/handtracker/app", f);
  const javac = spawnSync(bin("javac"), ["-nowarn", "-encoding", "UTF-8", "-d", dir, java_("ClusterCallServer.java"), java_("OutsideLink.java"), java_("OutsideManager.java"),
    path.join(__dirname, "jvm/com/handtracker/app/ClusterCallHarness.java")], { encoding: "utf8" });
  if (javac.status !== 0) {
    check("The phone's Cluster Call service compiles (ClusterCallServer.java)", false, String(javac.stderr || javac.error).slice(0, 800));
    return null;
  }
  const java = spawn(bin("java"), ["-cp", dir, "com.handtracker.app.ClusterCallHarness", "47975", "Phone", MEET_URL], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = [], waiting = [];
  let buf = "";
  java.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let j = null;
      try {
        j = JSON.parse(line);
      } catch {}
      if (!j) continue;
      if (j.outside !== undefined && j.reply === undefined) {
        phoneOutside.status = j.outside; // (how its calls from outside Tailscale are, as that changes)
        continue;
      }
      if (j.reply !== undefined || j.trusted !== undefined || j.hello !== undefined) {
        const w = waiting.shift();
        if (w) w(j);
      } else lines.push(j);
    }
  });
  const ready = await until(() => lines.find((l) => l.ready), 10000);
  if (!ready) {
    java.kill();
    check("The phone's Cluster Call service starts (ClusterCallServer.java)", false, "it didn't say it was ready");
    return null;
  }
  return {
    lines,
    ask: (req) => new Promise((resolve) => {
      waiting.push(resolve);
      java.stdin.write(JSON.stringify(req) + "\n");
      setTimeout(() => resolve(null), 15000);
    }),
    stop: () => java.kill(),
  };
}

app.whenReady().then(async () => {
  let code = 1;
  let meet = null;
  try {
    meet = STAND_IN ? await require("./fake-meet.js").start({ port: MEET_PORT }) : { url: MEET_URL, homes: null, iceAsked: null, close: async () => {} };
    if (!STAND_IN) console.log(`(the meeting point: ${MEET_URL}, Cloudflare's own runtime)`);
    await new Promise((r) => thirdServer.listen(47973, "127.0.0.1", r));
    // (the stand-in camera's pictures: a bar moving across, so each differs)
    const { nativeImage } = require("electron");
    for (let k = 0; k < 12; k++) {
      const px = Buffer.alloc(320 * 180 * 4);
      for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
        const o = (y * 320 + x) * 4, bar = Math.abs(x - k * 26) < 14;
        px[o] = bar ? 255 : 40; px[o + 1] = bar ? 255 : 120; px[o + 2] = bar ? 255 : 200; px[o + 3] = 255;
      }
      rig.frames.push(nativeImage.createFromBitmap(px, { width: 320, height: 180 }).toJPEG(80));
    }
    await new Promise((r) => rigServer.listen(47974, "127.0.0.1", r));
    const desk = await until(() => BrowserWindow.getAllWindows()[0], 20000);
    await desk.loadURL(`app://hand-tracker/cluster-call.html?ringMs=${RING_MS}`);
    const pi = new BrowserWindow({
      show: false, width: 1000, height: 760,
      webPreferences: { preload: path.join(ROOT, "electron", "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    await pi.loadURL(`app://hand-tracker/cluster-call.html?device=1&ringMs=${RING_MS}`);
    const A = (code) => desk.webContents.executeJavaScript(code, true);
    const B = (code) => pi.webContents.executeJavaScript(code, true);
    const st = (w) => w("window.__clusterCall.state()");
    const click = (w, id) => w(`document.getElementById(${JSON.stringify(id)}).click(); true`);
    const callButton = (w, name) => w(`(() => { const li = [...document.querySelectorAll("#devices li")].find((l) => l.querySelector(".name").textContent === ${JSON.stringify(name)}); const b = li && li.querySelector("button"); if (!b || b.disabled) return false; b.click(); return true; })()`);

    // Each lists the other, ready for calls.
    const lists = await until(async () => {
      const [a, b] = [await st(A), await st(B)];
      return a.devices.some((d) => d.name === "Pi" && d.app && d.online) && b.devices.some((d) => d.name === "Desk" && d.app) ? { a: a.devices, b: b.devices } : null;
    });
    check("Each device lists the other, ready for calls", !!lists, lists);
    const meText = [await A('document.getElementById("me").textContent'), await B('document.getElementById("me").textContent')];
    check("...and says which device it is", meText[0] === "This device: Desk" && meText[1] === "This device: Pi", meText);
    const preview = (w) => w("!!document.getElementById('preview').srcObject");
    const deskPreview = await until(() => preview(A), 8000);
    const views = { desk: !!deskPreview, pi: await preview(B) };
    check("Only a window in view has its camera open: Desk's (shown) does; Pi's (hidden, as at login waiting for calls) doesn't", views.desk && !views.pi, views);
    pi.showInactive();
    const opened = await until(() => preview(B), 8000);
    pi.hide();
    const closed = await until(async () => !(await preview(B)), 8000);
    check("...Pi's window shown: its camera's picture; hidden again: the camera let go", !!opened && !!closed, { opened, closed });

    // Declined.
    check("Desk calls Pi", await callButton(A, "Pi"));
    const ringing = await until(async () => ((await st(B)).mode === "ringing" ? await st(B) : null));
    const calling = await st(A);
    check("...Pi rings, saying who's calling; Desk is calling", ringing && ringing.peer === "Desk" && calling.mode === "calling" && (await B('document.getElementById("caller").textContent')) === "Desk", { ringing, calling });
    await click(B, "decline");
    const declined = await until(async () => ((await st(A)).mode === "idle" ? await st(A) : null));
    check("...Pi declines: Desk is told, both back", declined && /Pi declined/.test(declined.note) && (await st(B)).mode === "idle", declined);

    // Not answered in time.
    await sleep(500);
    await callButton(A, "Pi");
    await until(async () => (await st(B)).mode === "ringing");
    const missed = await until(async () => {
      const [a, b] = [await st(A), await st(B)];
      return a.mode === "idle" && b.mode === "idle" ? { a: a.note, b: b.note } : null;
    }, RING_MS + 8000);
    check("Not answered in time: Desk gives up, Pi shows a missed call", missed && /didn't answer/.test(missed.a) && /Missed call from Desk/.test(missed.b), missed);

    // Answered: both in the call, each receiving the other's pictures and sound.
    await sleep(500);
    await callButton(A, "Pi");
    await until(async () => (await st(B)).mode === "ringing");
    await click(B, "answer");
    const both = await until(async () => {
      const [a, b] = [await st(A), await st(B)];
      return a.mode === "in-call" && b.mode === "in-call" && a.connection === "connected" && b.connection === "connected" ? { a, b } : null;
    }, 20000);
    check("Pi answers: both in the call, connected straight to each other", !!both, both || { a: await st(A), b: await st(B) });
    const flowing = await until(async () => {
      const [a, b] = [await A("window.__clusterCall.received()"), await B("window.__clusterCall.received()")];
      return a && b && a.frames > 20 && b.frames > 20 && a.audioPackets > 50 && b.audioPackets > 50 ? { a, b } : null;
    }, 20000);
    check("...each receives the other's pictures and sound", !!flowing, flowing || { a: await A("window.__clusterCall.received()"), b: await B("window.__clusterCall.received()"), da: await A("window.__clusterCall.debug()"), db: await B("window.__clusterCall.debug()") });

    // Mute and camera off, shown on the other side.
    await click(A, "mute");
    await click(A, "cameraOff");
    const told = await until(async () => {
      const b = await st(B);
      return b.remote && b.remote.muted && b.remote.camera === false ? b : null;
    });
    const remoteText = await B('document.getElementById("remoteState").textContent');
    check("Desk mutes and turns its camera off: Pi shows both", !!told && /muted/.test(remoteText) && /camera off/.test(remoteText), { told, remoteText });
    await click(A, "mute");
    await click(A, "cameraOff");
    const back = await until(async () => {
      const b = await st(B);
      return b.remote && !b.remote.muted && b.remote.camera ? b : null;
    });
    check("...and back on: Pi shows that too", !!back, await st(B));

    // Zoom, and how sharp each picture is (the user, 2026-11-30: "can you add the ability to zoom in with cluster call, and
    // try to clean up the connection it was pretty blurry"; all three zooms, their camera's asked first each call; a
    // Sharp / Smooth switch each way).
    const sent0 = { a: await A("window.__clusterCall.sending()"), b: await B("window.__clusterCall.sending()") };
    check("Each picture is sent with room to be sharp: Sharp to start (its detail kept when the connection's slow), up to 6 Mb/s",
      ["a", "b"].every((k) => sent0[k] && sent0[k].mode === "sharp" && sent0[k].degradation === "maintain-resolution" && sent0[k].maxBitrate === 6000000 && sent0[k].hint === "detail"), sent0);
    await A(`document.getElementById("picBtn").click(); document.getElementById("mineSmooth").click(); true`);
    const smooth = await until(async () => {
      const a = await A("window.__clusterCall.sending()"), b = await st(B);
      return a && a.degradation === "maintain-framerate" && a.hint === "motion" && a.maxBitrate === 4000000 && b.remote && b.remote.send === "smooth" ? { a, b: b.remote } : null;
    });
    const piSees = await B(`(() => { document.getElementById("picBtn").click(); return { smooth: document.getElementById("theirSmooth").getAttribute("aria-pressed"), sharp: document.getElementById("theirSharp").getAttribute("aria-pressed") }; })()`);
    await B(`document.getElementById("theirSharp").click(); true`);
    const askedSharp = await until(async () => {
      const a = await A("window.__clusterCall.sending()");
      return a && a.degradation === "maintain-resolution" && a.mode === "sharp" && a.pref === "smooth" ? a : null;
    });
    const deskMode = await A(`({ sharp: document.getElementById("mineSharp").getAttribute("aria-pressed"), kept: localStorage.getItem("clusterCall.send") })`);
    check("Sharp / Smooth each way: Desk sets its own picture Smooth (Pi sees it so); Pi asks for Desk's picture Sharp and gets it, Desk's own choice for its next calls staying Smooth",
      !!smooth && piSees.smooth === "true" && piSees.sharp === "false" && !!askedSharp && deskMode.sharp === "true" && deskMode.kept === "smooth", { smooth, piSees, askedSharp, deskMode });
    await A(`document.getElementById("mineSharp").click(); true`); // (Sharp again, as it starts)

    // Each picture's bitrate, a slider in Mb/s (the user, 2026-11-30: "is there a way to change the bitrate to adjust
    // quality?"): Desk sets its own 2 (remembered for its next calls), Pi asks for Desk's at 8 (this call only), Desk back
    // to Automatic; what's coming through now shown beside each.
    const slide = (w, id, v) => w(`(() => { const el = document.getElementById("${id}"); el.value = "${v}"; el.dispatchEvent(new Event("input")); el.dispatchEvent(new Event("change")); return true; })()`);
    await slide(A, "mineRate", 2);
    const rate2 = await until(async () => {
      const a = await A("window.__clusterCall.sending()"), b = await st(B);
      return a && a.maxBitrate === 2000000 && a.rate === 2 && a.ratePref === 2 && b.remote && b.remote.rate === 2 && b.remote.cap === 2 ? { a, b: b.remote } : null;
    });
    const piRateText = await B(`document.getElementById("theirRateText").textContent`);
    await slide(B, "theirRate", 8);
    const rate8 = await until(async () => {
      const a = await A("window.__clusterCall.sending()");
      return a && a.maxBitrate === 8000000 && a.rate === 8 && a.ratePref === 2 ? a : null;
    });
    const nowShown = await until(async () => {
      const t = await A(`document.getElementById("mineRateText").textContent`), u = await B(`document.getElementById("theirRateText").textContent`);
      return /^8 Mb\/s · now \d/.test(t) && /^8 Mb\/s · now \d/.test(u) ? { t, u } : null;
    }, 8000);
    await A(`document.getElementById("mineRateAuto").click(); true`);
    const rateAuto = await until(async () => {
      const a = await A("window.__clusterCall.sending()");
      return a && a.maxBitrate === 6000000 && a.rate === null && a.ratePref === null && (await A(`localStorage.getItem("clusterCall.rate")`)) === null ? a : null;
    });
    check("Each picture's bitrate, a slider in Mb/s: Desk sets its own to 2 (Pi sees it), Pi asks for Desk's at 8 (Desk's own choice stays 2 for its next calls), what's coming through now beside each; Automatic again: Sharp's 6",
      !!rate2 && /^2 Mb\/s/.test(piRateText) && !!rate8 && !!nowShown && !!rateAuto, { rate2, piRateText, rate8, nowShown, rateAuto: rateAuto || await A("window.__clusterCall.sending()") });

    // Zoom what you see: only on that screen.
    const viewZoom = await A(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const v = document.getElementById("remote"), r = document.getElementById("call").getBoundingClientRect();
      v.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, clientX: r.left + r.width * 0.75, clientY: r.top + r.height * 0.25, bubbles: true, cancelable: true }));
      await sleep(100);
      const scrolled = window.__clusterCall.view(), chip = !document.getElementById("viewZoom").hidden;
      v.dispatchEvent(new MouseEvent("dblclick", { clientX: r.left + 20, clientY: r.top + 20, bubbles: true }));
      await sleep(100);
      const back = window.__clusterCall.view();
      const pe = (type, id, x, y) => v.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", isPrimary: id === 11, clientX: r.left + x, clientY: r.top + y, bubbles: true }));
      pe("pointerdown", 11, 400, 300); pe("pointerdown", 12, 500, 300);
      pe("pointermove", 11, 300, 300); pe("pointermove", 12, 600, 300);
      pe("pointerup", 11, 300, 300); pe("pointerup", 12, 600, 300);
      await sleep(100);
      const pinched = window.__clusterCall.view();
      pe("pointerdown", 13, 200, 200); pe("pointerup", 13, 200, 200);
      await sleep(120);
      pe("pointerdown", 14, 203, 201); pe("pointerup", 14, 203, 201);
      await sleep(100);
      return { scrolled, chip, back, pinched, tapped: window.__clusterCall.view(), chipAfter: !document.getElementById("viewZoom").hidden };
    })()`);
    check("Zoom what you see: scrolled on Pi's picture, Desk's view zooms in there; double-clicked, back; pinched (two fingers), zoomed; double-tapped, back (only on Desk's screen)",
      viewZoom.scrolled.s > 2.5 && viewZoom.scrolled.x < 0 && viewZoom.scrolled.y < 0 && viewZoom.chip && viewZoom.back.s === 1 && viewZoom.back.transform === "" &&
        Math.abs(viewZoom.pinched.s - 3) < 0.05 && viewZoom.tapped.s === 1 && !viewZoom.chipAfter && (await st(B)).remote.zoom === 1, viewZoom);

    // Your own camera zoomed: what it sends. Chromium's test camera has a zoom of its own (as an iPhone's has): that's used;
    // then, as a camera without one, its picture's middle cut out here and sent in place of the whole.
    const zoomMine = async (up, want) => {
      await A(`document.getElementById("${up ? "mineIn" : "mineOut"}").click(); true`);
      return until(async () => (await A("window.__clusterCall.zoom()")).level === want, 5000);
    };
    await zoomMine(true, 1.5);
    await zoomMine(true, 2);
    const ownZoom = await until(async () => {
      const a = await A("window.__clusterCall.zoom()"), b = await st(B);
      return a.level === 2 && a.sending === "camera" && a.own && a.own.now > a.own.min && a.own.now <= a.own.max && b.remote && b.remote.zoom === 2 ? { a, b: b.remote } : null;
    });
    const piShows = await B(`document.getElementById("theirZoom").textContent + " | " + document.getElementById("remoteState").textContent`);
    await zoomMine(false, 1.5);
    await zoomMine(false, 1);
    const ownBack = await until(async () => {
      const a = await A("window.__clusterCall.zoom()");
      return a.own && a.own.now === a.own.min ? a : null;
    });
    check("Zoom your own camera: its own zoom where it has one (Chromium's test camera has, as an iPhone's), 2× and back; Pi sees it zoomed",
      !!ownZoom && /^2× \| .*camera zoomed 2×/.test(piShows) && !!ownBack, { ownZoom, piShows, ownBack: ownBack || await A("window.__clusterCall.zoom()") });
    await A("window.__clusterCall.cutOnly(true)");
    const framesBefore = (await B("window.__clusterCall.received()")).frames;
    await zoomMine(true, 1.5);
    await zoomMine(true, 2);
    const mineZoomed = await until(async () => {
      const a = await A("window.__clusterCall.zoom()"), sent = await A("window.__clusterCall.sending()"), b = await st(B);
      return a.level === 2 && a.sending === "cut" && a.selfCut && sent.cut && sent.hint === "detail" && b.remote && b.remote.zoom === 2 ? { a, sent, b: b.remote } : null;
    });
    const stillComing = await until(async () => {
      const r = await B("window.__clusterCall.received()");
      return r && r.frames > framesBefore + 20 ? r : null;
    }, 10000);
    check("...a camera without one: its picture's middle cut out here and sent (shown on Desk's side too), Pi's pictures still coming",
      !!mineZoomed && !!stillComing, { mineZoomed: mineZoomed || { a: await A("window.__clusterCall.zoom()"), sent: await A("window.__clusterCall.sending()") }, stillComing });
    await zoomMine(false, 1.5);
    await zoomMine(false, 1);
    const mineBack = await until(async () => {
      const a = await A("window.__clusterCall.zoom()"), sent = await A("window.__clusterCall.sending()");
      return a.level === 1 && a.sending === "camera" && !sent.cut ? { a, sent } : null;
    });
    await A("window.__clusterCall.cutOnly(false)");
    check("...and back to 1×: the camera's own picture sent again", !!mineBack, mineBack || await A("window.__clusterCall.zoom()"));

    // Their camera from yours: they're asked first, each call.
    await until(async () => (await st(B)).remote.zoom === 1);
    await B(`document.getElementById("theirIn").click(); true`);
    const askedDesk = await until(async () => {
      const z = await A("window.__clusterCall.zoom()");
      return z.asked ? z : null;
    });
    const askingNote = await B(`document.getElementById("callNote").textContent`);
    await A(`document.getElementById("zoomDeny").click(); true`);
    const denied = await until(async () => /didn't let you zoom/.test(await B(`document.getElementById("callNote").textContent`)));
    const stillOne = await A("window.__clusterCall.zoom()");
    check("Zoom their camera from yours: Pi asks to zoom Desk's, Desk is asked first; Don't allow: Pi is told, nothing zoomed",
      !!askedDesk && /Pi wants to zoom your camera to 1\.5×/.test(askedDesk.askText) && /Asking Desk/.test(askingNote) && !!denied && stillOne.level === 1 && !stillOne.asked,
      { askedDesk, askingNote, denied, stillOne });
    await B(`document.getElementById("theirIn").click(); true`);
    const askedAgain = await until(async () => (await A("window.__clusterCall.zoom()")).asked);
    await A(`document.getElementById("zoomAllow").click(); true`);
    const allowed = await until(async () => {
      const a = await A("window.__clusterCall.zoom()"), b = await st(B);
      return a.level === 1.5 && a.by === "them" && b.remote && b.remote.zoom === 1.5 ? { a, b: b.remote } : null;
    });
    await B(`document.getElementById("theirIn").click(); true`);
    const noAsk = await until(async () => {
      const a = await A("window.__clusterCall.zoom()");
      return a.level === 2 && !a.asked ? a : null;
    });
    // (the note once the camera has taken the zoom: its level is set first, the note after; read at once, it could still
    // say 1.5×)
    const noteSays = () => A(`document.getElementById("callNote").textContent`);
    const deskNote = (await until(async () => {
      const t = await noteSays();
      return /Pi zoomed your camera to 2×/.test(t) ? t : null;
    }, 5000)) || (await noteSays());
    check("...asked again and allowed: Desk's camera zooms as Pi asks, not asked again this call; Desk told who zoomed it",
      !!askedAgain && !!allowed && !!noAsk && /Pi zoomed your camera to 2×/.test(deskNote), { askedAgain, allowed, noAsk, deskNote });
    await until(async () => (await st(B)).remote.zoom === 2);
    await B(`document.getElementById("theirOut").click(); true`);
    await until(async () => (await st(B)).remote.zoom === 1.5);
    await B(`document.getElementById("theirOut").click(); true`);
    const theirsBack = await until(async () => {
      const a = await A("window.__clusterCall.zoom()");
      return a.level === 1 && a.sending === "camera" && !(await A(`document.getElementById("callNote").textContent`)) ? a : null;
    });
    check("...and Pi sets it back to 1×", !!theirsBack, await A("window.__clusterCall.zoom()"));

    // Made small (the user, 2026-12-17: "can you make it so that in cluster call you can minimize the on screen setting?":
    // the button bar, Zoom & picture and your own picture, each to a small tab that brings it back; "Also make it so you
    // can expand your own picture": "Drag to any size").
    const shown = (w, ...ids) => w(`${JSON.stringify(ids)}.map((id) => !document.getElementById(id).hidden).join()`);
    await click(A, "picMin");
    const picSmall = { shown: await shown(A, "picPanel", "picTab"), small: (await st(A)).small };
    await click(A, "picTab");
    const picBack = await shown(A, "picPanel", "picTab");
    await click(A, "picMin");
    await click(A, "picBtn");
    const picByBar = await shown(A, "picPanel", "picTab");
    check("Zoom & picture made small: a small tab in its place, which brings it back (as does the bar's Zoom & picture)",
      picSmall.shown === "false,true" && picSmall.small.pic && picBack === "true,false" && picByBar === "true,false", { picSmall, picBack, picByBar });
    const bar = (w) => w(`({ bar: !document.querySelector("#call .bar").hidden, tab: !document.getElementById("barTab").hidden, time: document.getElementById("barTabTime").textContent })`);
    await click(A, "barMin");
    const barSmall = await bar(A), barCall = await st(A);
    await click(A, "barTab");
    const barBack = await bar(A);
    check("The button bar made small: the call goes on, a small tab at the foot showing the call's time, which brings the buttons back",
      !barSmall.bar && barSmall.tab && /^\d+:\d\d$/.test(barSmall.time) && barSmall.time !== "0:00" && barCall.mode === "in-call" && barCall.small.bar && barBack.bar && !barBack.tab,
      { barSmall, barBack, mode: barCall.mode });
    const seen = await B("window.__clusterCall.received()");
    await click(A, "selfMin");
    const selfSmall = await shown(A, "selfBox", "selfTab");
    const stillSeen = await until(async () => {
      const r = await B("window.__clusterCall.received()");
      return r && r.frames > seen.frames + 15 ? r : null;
    });
    await click(A, "selfTab");
    const selfBack = await shown(A, "selfBox", "selfTab");
    check("Your own picture made small: a small tab in its place (Pi still sees Desk), which brings it back",
      selfSmall === "false,true" && !!stillSeen && selfBack === "true,false", { selfSmall, stillSeen, selfBack });
    // (its corner dragged: left or down, bigger; right or up, smaller)
    const drag = (w, dx, dy) => w(`(() => {
      const g = document.getElementById("selfGrip"), r = g.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const ev = (type, px, py) => g.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "mouse", isPrimary: true, clientX: px, clientY: py, bubbles: true, cancelable: true }));
      ev("pointerdown", x, y);
      ev("pointermove", x + ${dx} / 2, y + ${dy} / 2);
      ev("pointermove", x + ${dx}, y + ${dy});
      ev("pointerup", x + ${dx}, y + ${dy});
      const c = document.getElementById("call").getBoundingClientRect();
      return { width: Math.round(document.getElementById("selfBox").getBoundingClientRect().width), kept: localStorage.getItem("clusterCall.selfWidth"),
        most: Math.round(Math.min(c.width - 32, ((c.height - 32) * 4) / 3)) };
    })()`);
    const w0 = (await st(A)).small.selfWidth;
    const bigger = await drag(A, -150, 0), huge = await drag(A, -5000, 5000), tiny = await drag(A, 5000, -5000), down = await drag(A, 0, 90);
    check("Your own picture dragged by its corner to any size: bigger, as big as the call's window, as small as 72 px, and kept on this device",
      bigger.width === w0 + 150 && huge.width === huge.most && huge.width > 400 && tiny.width === 72 && down.width === 192 && down.kept === "192", { w0, bigger, huge, tiny, down });
    await A(`document.getElementById("picBtn").click(); true`);
    await B(`document.getElementById("picBtn").click(); true`);

    // The camera switched to none and back mid-call: its pictures come again.
    const before = await B("window.__clusterCall.received()");
    await A(`(() => { const s = document.getElementById("callCamera"); s.value = "none"; s.dispatchEvent(new Event("change")); return true; })()`);
    await sleep(1500);
    const none = await A("({ tracks: document.getElementById('self').srcObject.getVideoTracks().length })");
    await A(`(() => { const s = document.getElementById("callCamera"); s.value = s.options[0].value; s.dispatchEvent(new Event("change")); return true; })()`);
    const again = await until(async () => {
      const r = await B("window.__clusterCall.received()");
      return r && r.frames > before.frames + 20 ? r : null;
    }, 15000);
    check("The camera switched off and back mid-call (no new setting up): its pictures come again", none.tracks === 0 && !!again, { none, before, again });

    // Sound (the user, 2026-12-27: "please add volume slider and audio source selection dropdown settings for cluster
    // call"): what Pi hears of Desk, as loudness (the test microphone's beeps, and a 1,000 Hz tone as the computer's sound).
    const sd = (w) => w("window.__clusterCall.sound()");
    const pick = (w, id, value) => w(`(() => { const s = document.getElementById("${id}"); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event("change")); return s.value; })()`);
    const setLevel = (w, id, value) => w(`(() => { const s = document.getElementById("${id}"); s.value = ${value}; s.dispatchEvent(new Event("input")); s.dispatchEvent(new Event("change")); return s.value; })()`);
    const heard = () => B(`(async () => {
      const c = window.__ear || (window.__ear = new AudioContext({ sinkId: { type: "none" } })), a = c.createAnalyser(), s = c.createMediaStreamSource(document.getElementById("remote").srcObject);
      a.fftSize = 32768; a.smoothingTimeConstant = 0; s.connect(a); await c.resume();
      const wave = new Float32Array(a.fftSize), notes = new Float32Array(a.frequencyBinCount); let peak = 0;
      for (let i = 0; i < 2; i++) { await new Promise((r) => setTimeout(r, 750)); a.getFloatTimeDomainData(wave); for (const x of wave) peak = Math.max(peak, Math.abs(x)); }
      a.getFloatFrequencyData(notes); s.disconnect();
      const at = Math.round(1000 / c.sampleRate * a.fftSize); return { peak: Math.round(peak * 1000) / 1000, tone: Math.round(Math.max(...notes.slice(at - 3, at + 4))) };
    })()`);
    await click(A, "soundBtn");
    const listedSound = await until(async () => {
      const x = await sd(A);
      return x.open && x.mics.length >= 4 && x.speakers.length >= 2 ? x : null;
    }, 5000);
    const canShare = process.platform !== "linux";
    await click(A, "picBtn");
    const oneOpen = await A("({ sound: !document.getElementById('soundPanel').hidden, pic: !document.getElementById('picPanel').hidden })");
    await click(A, "soundBtn");
    await click(A, "soundMin");
    const smallSound = (await st(A)).small;
    await click(A, "soundTab");
    check("Sound: two volumes at 100%, the microphones and the speakers there are, and computer sound (not on Linux); one panel at a time, and made small to a tab as Zoom & picture is",
      !!listedSound && listedSound.hear === 1 && listedSound.micVolume === 1 && listedSound.sends === "microphone" && listedSound.rows.speaker && listedSound.rows.computer === canShare && !oneOpen.sound && oneOpen.pic &&
        smallSound.sound && !smallSound.pic && (await sd(A)).open && !(await st(A)).small.sound, { listedSound: listedSound || (await sd(A)), oneOpen, smallSound });

    await setLevel(A, "hearVolume", 30);
    const quieter = await sd(A), text30 = await A('document.getElementById("hearVolumeText").textContent + localStorage.getItem("clusterCall.sound")');
    await A("window.__clusterCall.webOnly(true); true");
    const phoneWay = await until(async () => {
      const x = await sd(A);
      return x.hearing && Math.abs(x.hearing - 0.3) < 0.001 && x.quiet ? x : null;
    }, 4000);
    await setLevel(A, "hearVolume", 0);
    const phoneOff = await sd(A);
    await setLevel(A, "hearVolume", 100);
    const phoneFull = await sd(A);
    await A("window.__clusterCall.webOnly(false); true");
    const full = await sd(A);
    check("What you hear: 30% is how loud their picture's sound plays, and is remembered; where a page can't set that (an iPhone), through Web Audio with the picture's own sound off, never both",
      quieter.volume === 0.3 && !quieter.quiet && /^30%/.test(text30) && /"hear":0.3/.test(text30) && !!phoneWay && phoneOff.hearing === null && phoneOff.quiet && phoneFull.hearing === null && !phoneFull.quiet && full.volume === 1 && !full.quiet,
      { quieter, text30, phoneWay: phoneWay || (await sd(A)), phoneOff, phoneFull, full });

    // Another microphone in the call, muted as before; none; back; and one that stops by itself.
    const [first, other] = [await sd(A), listedSound ? listedSound.mics.filter(([id]) => id && id !== "default" && id !== "none")[1] : null];
    await click(A, "mute");
    if (other) await pick(A, "callMic", other[0]);
    const swapped = await until(async () => {
      const x = await sd(A);
      return other && x.mic === `${other[1]}:live` && x.sends === "microphone" ? x : null;
    }, 6000);
    const nowMic = swapped || (await sd(A));
    await sleep(500);
    const mutedStill = await heard();
    await click(A, "mute");
    await sleep(500);
    const swappedHeard = await heard(), keptMic = await A('localStorage.getItem("vc.mic")');
    await pick(A, "callMic", "none");
    const noMic = await until(async () => ((await sd(A)).sends === "nothing" ? sd(A) : null), 5000), noneKept = await A('localStorage.getItem("vc.mic")');
    await pick(A, "callMic", "");
    const micBack = await until(async () => ((await sd(A)).sends === "microphone" ? sd(A) : null), 6000);
    await sleep(500);
    const backHeard = await heard();
    check("The microphone chosen in a call: another one's sent in its place (still muted, then heard), remembered; none for this call only; and back",
      !!swapped && swapped.mic !== first.mic && mutedStill.peak < 0.01 && swappedHeard.peak > 0.02 && keptMic === other[0] && !!noMic && noneKept === other[0] && !!micBack && backHeard.peak > 0.02,
      { first: first.mic, other, swapped: !!swapped, nowMic: [nowMic.mic, nowMic.sends, nowMic.micNow], mutedStill, swappedHeard, keptMic, noMic: !!noMic, noneKept, micBack: !!micBack, backHeard });
    await A("(() => { const t = document.getElementById('self').srcObject.getAudioTracks()[0]; window.__gone = t; t.stop(); t.dispatchEvent(new Event('ended')); return true; })()");
    const mended = await until(() => A("(() => { const t = document.getElementById('self').srcObject.getAudioTracks()[0]; return !!t && t !== window.__gone && t.readyState === 'live' && window.__clusterCall.sound().sends === 'microphone'; })()"), 8000);
    check("...one that stops by itself (a headset unplugged): opened again, and sent", !!mended, await sd(A));

    // (each chosen one asked for by name; one that isn't there any more: the device's own)
    await A(`(() => {
      const md = navigator.mediaDevices, real = md.getUserMedia.bind(md);
      window.__wants = [];
      md.getUserMedia = async (want) => {
        window.__wants.push(JSON.parse(JSON.stringify(want)));
        if (!window.__toneMic || want.video) return real(want);
        const c = new AudioContext({ sinkId: { type: "none" } }), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination();
        o.frequency.value = 1000; g.gain.value = 0.2; o.connect(g).connect(d); o.start(); await c.resume();
        return d.stream;
      };
      document.getElementById("callMic").add(new Option("Gone", "gone"));
      return true;
    })()`);
    await pick(A, "callMic", "gone");
    const goneMic = await until(async () => {
      const w = await A("window.__wants.map((x) => x.audio && x.audio.deviceId ? x.audio.deviceId.exact : null)");
      return w.length >= 2 && (await sd(A)).micNow === "gone" ? { asked: w, got: (await sd(A)).mic } : null;
    }, 8000);
    const camId = await A(`[...document.getElementById("callCamera").options].map((o) => o.value).find((v) => v && v !== "none" && !/^rig:/.test(v)) || null`);
    await A("window.__wants.length = 0; true");
    if (camId) await pick(A, "callCamera", camId);
    const camAsked = await until(() => A("window.__wants.length ? window.__wants[0].video.deviceId.exact : null"), 5000);
    check("A chosen microphone or camera is asked for by name, or the default came whatever was chosen; one that's gone: the default one", !!goneMic && goneMic.asked[0] === "gone" && goneMic.asked[1] === null && /:live$/.test(goneMic.got) && !!camId && camAsked === camId,
      { goneMic, camId, camAsked });

    // (a steady tone as the microphone: how loud it comes through is then the volume's alone)
    await A("window.__toneMic = true; true");
    await pick(A, "callMic", "");
    await until(async () => (await sd(A)).micNow === "", 5000);
    const at = {};
    for (const level of [100, 200, 50, 0, 100.5]) {
      await setLevel(A, "micVolume", Math.floor(level));
      await sleep(600);
      at[level] = { tone: (await heard()).tone, sends: (await sd(A)).sends };
    }
    const more = (level) => at[level].tone - at[100].tone;
    check("Your microphone's volume, as Pi hears it: 200% twice as loud, 50% half, 0% nothing; at 100% the microphone goes out as it comes, not through the mix",
      at[100].tone > -50 && Math.abs(more(200) - 6) < 2 && Math.abs(more(50) + 6) < 2 && (at[0].tone === null || more(0) < -40) && at[200].sends === "mix" && at[50].sends === "mix" && at[100].sends === "microphone" && at[100.5].sends === "microphone" && Math.abs(more(100.5)) < 2, at);
    await A("window.__toneMic = false; true");
    await pick(A, "callMic", "");
    await until(async () => /^Fake/.test((await sd(A)).mic || ""), 5000);

    const speaker = listedSound ? listedSound.speakers.find(([id]) => id) : null;
    if (speaker) await pick(A, "callSpeaker", speaker[0]);
    const through = await until(async () => ((await sd(A)).sink === (speaker && speaker[0]) ? sd(A) : null), 5000);
    const front = await A('({ shown: !document.getElementById("speakerLabel").hidden, value: document.getElementById("speaker").value, kept: JSON.parse(localStorage.getItem("clusterCall.sound")).speaker })');
    if (speaker) await pick(A, "callSpeaker", "");
    const throughDefault = await until(async () => ((await sd(A)).sink === "" ? sd(A) : null), 5000);
    check("The speaker or headset their voice plays on: chosen in the call, the same on the front page, remembered; and back to the default", !!speaker && !!through && front.shown && front.value === speaker[0] && front.kept === speaker[0] && !!throughDefault,
      { speaker, front, now: await sd(A), note: await A('document.getElementById("callNote").textContent') });

    if (canShare) {
      await A(`navigator.mediaDevices.getDisplayMedia = async (want) => {
        window.__asked = want;
        const c = new AudioContext({ sinkId: { type: "none" } }), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination(), v = document.createElement("canvas");
        o.frequency.value = 1000; g.gain.value = 0.3; o.connect(g).connect(d); o.start(); await c.resume(); v.getContext("2d").fillRect(0, 0, 9, 9);
        window.__given = new MediaStream([...v.captureStream(1).getVideoTracks(), ...d.stream.getAudioTracks()]);
        return window.__given;
      }; true`);
      const before2 = await heard();
      await pick(A, "pcSound", "on");
      const sharing = await until(async () => {
        const [a, b] = [await sd(A), await st(B)];
        return a.sends === "mix" && a.parts.length === 2 && b.remote && b.remote.sound ? a : null;
      }, 6000);
      const saysSo = await B('document.getElementById("remoteState").textContent');
      await click(A, "mute");
      await sleep(600);
      const both2 = await heard(), given = await A("({ picture: window.__given.getVideoTracks()[0].readyState, own: window.__asked.audio.restrictOwnAudio })");
      await click(A, "mute");
      await pick(A, "pcSound", "off");
      const stopped = await until(async () => {
        const [a, b] = [await sd(A), await st(B)];
        return a.sends === "microphone" && !a.shared && !a.maxBitrate && b.remote && !b.remote.sound ? a : null;
      }, 6000);
      await sleep(500);
      const after2 = await heard();
      check("Computer sound: Pi hears it along with the voice, and is told; Mute leaves it on; not sent any more, it's gone, the microphone as it comes again (its picture let go of at once)",
        !!sharing && sharing.maxBitrate === 128000 && /computer sound/.test(saysSo) && both2.tone > before2.tone + 30 && both2.tone > -45 && given.picture === "ended" && given.own === true && !!stopped && after2.tone < both2.tone - 30 &&
          (await A("window.__given.getAudioTracks()[0].readyState")) === "ended", { before2, sharing: sharing || (await sd(A)), saysSo, both2, given, stopped: stopped || (await sd(A)), after2 });
      // (the app's own answer: this computer's sound but its own, to the call page alone)
      const ask = (frame, more = {}) => new Promise((done) => (giveSound ? giveSound({ frame, audioRequested: true, videoRequested: true, ...more }, done) : done("no handler")));
      const [toCall, toOther, noSound, noFrame] = [await ask(desk.webContents.mainFrame), await ask({ url: desk.webContents.getURL().replace("cluster-call.html", "index.html") }), await ask(desk.webContents.mainFrame, { audioRequested: false }), await ask(null)];
      const elsewhere = await ask({ url: "https://example.com/cluster-call.html" });
      check("...the app gives its call page alone this computer's sound, without the app's own (or they'd hear themselves), and no screen",
        toCall && toCall.audio && toCall.audio.id === "loopbackWithoutChrome" && toCall.video === desk.webContents.mainFrame && toOther === null && noSound === null && noFrame === null && elsewhere === null,
        { toCall: toCall && toCall.audio, toOther, noSound, noFrame, elsewhere });
      await pick(A, "pcSound", "on"); // (left on: gone when the call ends, below)
      await until(async () => (await sd(A)).shared === "live", 5000);
    }
    await click(A, "soundBtn");

    // Full screen, and picture-in-picture over other apps (screen-modes.js; the user, 2026-11-27: "make a fullscreen mode
    // as well as picture in picture to use over other apps").
    const offered = (await st(A)).screen;
    check("In a call: Full screen and Picture in picture offered (a computer has both)", offered && offered.fullButton && offered.pipButton, offered);
    const pipEl = () => A("document.pictureInPictureElement ? document.pictureInPictureElement.id : null");
    await click(A, "pipBtn");
    const inPip = await until(async () => ((await st(A)).screen.pip && (await pipEl()) === "remote" ? (await st(A)).screen : null), 8000);
    check("Picture in picture: the other side's picture in a window of its own over other apps, the call going on",
      !!inPip && (await st(A)).mode === "in-call", inPip || { screen: (await st(A)).screen, el: await pipEl(), note: await A('document.getElementById("callNote").textContent') });
    await A("document.exitPictureInPicture().then(() => true, () => false)");
    const outPip = await until(async () => !(await st(A)).screen.pip && (await pipEl()) === null);
    check("...and back into the app's window", !!outPip, (await st(A)).screen);
    await click(A, "fullBtn");
    const fullOn = await until(async () => (await st(A)).screen.full && (await A('document.getElementById("fullBtn").textContent')) === "Leave full screen");
    await click(A, "fullBtn");
    const fullOff = await until(async () => !(await st(A)).screen.full && (await A('document.getElementById("fullBtn").textContent')) === "Full screen");
    check("Full screen on and off from the call, its button saying which", !!fullOn && !!fullOff, (await st(A)).screen);
    // In XR glasses (glasses-view.js; the user, 2026-12-24; none plugged in here): their picture, with the call's own
    // buttons, the call going on.
    const inGlasses = () => A(`(() => {
      const s = GlassesView.state(), c = document.querySelector(".gv-pic");
      if (!s.open || !c || !c.width) return null;
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let light = 0;
      for (let i = 0; i < d.length; i += 4) light += d[i] + d[i + 1] + d[i + 2];
      const r = document.getElementById("remote");
      return light > 0 ? { buttons: s.buttons, labels: [...document.querySelector(".gv-bar").children].filter((b) => !b.hidden).map((b) => b.textContent), same: c.width === r.videoWidth && c.height === r.videoHeight } : null;
    })()`);
    await click(A, "glassesBtn");
    const glassesOn = await until(inGlasses, 8000);
    await A('dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true })); true');
    const glassesMuted = await until(async () => ((await st(B)).remote.muted ? ((await inGlasses()) || {}).labels : null), 8000);
    await A('dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true })); true');
    await A('dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); true');
    const glassesOff = await until(async () => !(await A("GlassesView.isOpen()")) && (await st(A)).mode === "in-call");
    check("In XR glasses: the other side's picture, with Mute (M), Camera off and Hang up; Esc leaves it, the call going on",
      !!glassesOn && glassesOn.same && ["Mute", "Camera off", "Hang up"].every((t) => glassesOn.labels.includes(t)) && !!glassesMuted && glassesMuted.includes("Unmute") && !!glassesOff, { glassesOn, glassesMuted, glassesOff });
    // (in picture-in-picture as the call ends, below: that window goes with it)
    await click(A, "pipBtn");
    await until(async () => (await pipEl()) === "remote", 8000);

    // A third device calling one already in a call: busy.
    const busyReply = await post(PORTS[0], { kind: "offer", call: "third-call-0001", sdp: "v=0", name: "Tablet", port: 47973 });
    const busy = await until(() => third.got.find((s) => s.kind === "busy" && s.call === "third-call-0001"));
    check("A third device calling Desk in a call: told it's busy (Desk's call goes on)", busyReply.status === 200 && !!busy && (await st(A)).mode === "in-call", { busyReply, got: third.got });

    // Hung up: both back, cameras let go. (Desk's buttons, Zoom & picture and own picture made small as it ends: the next
    // call starts with them all shown.)
    await click(A, "barMin");
    await click(A, "selfMin");
    await click(A, "picMin");
    await click(B, "hangup");
    const ended = await until(async () => {
      const [a, b] = [await st(A), await st(B)];
      return a.mode === "idle" && b.mode === "idle" ? { a: a.note, b: b.note } : null;
    });
    const freed = await B("({ preview: !!document.getElementById('preview').srcObject, self: !!document.getElementById('self').srcObject })");
    check("Pi hangs up: both back, Desk told; Pi (hidden) has no camera open any more", ended && /Pi hung up/.test(ended.a) && !freed.preview && !freed.self, { ended, freed });
    if (canShare) {
      const quietNow = await sd(A);
      check("...and the computer's sound, sent as the call ended, isn't taken any more", quietNow.shared === null && !quietNow.parts.length && (await A("window.__given.getAudioTracks()[0].readyState")) === "ended" && (await A('document.getElementById("pcSound").value')) === "off", quietNow);
    }
    const pipGone = await until(async () => (await pipEl()) === null && !(await st(A)).screen.pip, 5000);
    check("...and Desk's picture-in-picture window, open as the call ended, closes with it", !!pipGone, { el: await pipEl(), screen: (await st(A)).screen });

    // Hand Tracker's camera on the Pi (an OAK, say) as its call's camera: listed, not started just by being chosen,
    // started when the call is answered, its pictures what Desk sees, and stopped after the call.
    const listed = await B(`[...document.getElementById("camera").options].map((o) => o.value + "=" + o.textContent)`);
    check("Pi lists its Hand Tracker's camera among its cameras", listed.includes("rig:0=North (Hand Tracker)"), listed);
    await B(`(() => { const s = document.getElementById("camera"); s.value = "rig:0"; s.dispatchEvent(new Event("change")); return true; })()`);
    await sleep(800);
    check("...chosen, it isn't started just for that (only in a call)", !rig.commands.includes("cameras"), rig.commands);
    await callButton(A, "Pi");
    await until(async () => (await st(B)).mode === "ringing");
    await click(B, "answer");
    const fromRig = await until(async () => {
      const r = await A("window.__clusterCall.received()");
      return r && r.width === 320 && r.frames > 15 ? r : null;
    }, 20000);
    check("...Pi answers with it: Hand Tracker's cameras started, Desk sees its pictures (320 × 180)", rig.commands.includes("cameras") && !!fromRig, { commands: rig.commands, fromRig, got: await A("window.__clusterCall.received()") });
    const startSmall = (await st(A)).small;
    check("A call starts with its buttons, Zoom & picture's place and your own picture all shown (made small in the last), your picture at the size it was dragged to",
      !startSmall.bar && !startSmall.pic && !startSmall.self && startSmall.selfWidth === 192, startSmall);
    await click(A, "glassesBtn");
    const glassesIn = await until(inGlasses, 8000);
    await A('GlassesView.run("extra2"); true');
    const glassesOver = await until(async () => (await st(A)).mode === "idle" && !(await A("GlassesView.isOpen()")));
    check("Hung up from the glasses: the call over, the page as it was", !!glassesIn && !!glassesOver, { glassesIn, a: await st(A) });
    const rigClosed = await until(() => rig.commands.includes("close") && !rig.running);
    check("...the call over: Hand Tracker's cameras stopped again (this call started them)", !!rigClosed, rig.commands);


    // Each computer app's own page is in what's packaged (package.json's build files; these checks run from the folder,
    // where every file is there: Cluster Call's own page was missing from its packages until 2026-11-27, a blank window).
    // The tray icon (Open, Quit): Tray had been asked for only inside Cluster Call's setup block, so making the icon
    // threw and the catch hid it (found 2026-11-28 by ESLint's no-undef).
    const tray = global.clusterCallTray;
    check("Cluster Call's tray icon is there, to open it or quit when its window is closed", !!tray && !tray.isDestroyed(), tray ? "destroyed" : "no tray");
    const packaged = require("../package.json").build.files;
    const mainSource = fs.readFileSync(path.join(ROOT, "electron/main.js"), "utf8");
    const pages = [...mainSource.matchAll(/^\s+\w+: \{ name: "[^"]+", page: "([^"]+)"/gm)].map((m) => m[1]);
    check("Each computer app's page is packaged with it (Cluster Call's too)", pages.includes("cluster-call.html") && pages.every((p) => packaged.includes(p)),
      pages.filter((p) => !packaged.includes(p)));
    // ...and the tray icon's picture (build/icon.png): it wasn't packaged, so every built app's tray icon was blank (the
    // user, 2026-12-10: "its dashboard tray icon is blank"; here, run from the folder, the picture was always there)
    const trayPicture = mainSource.match(/createFromPath\(path\.join\(APP_ROOT, "([^"]+)", "([^"]+)"\)\);\s*clusterCall\.tray = new Tray/);
    check("The tray icon's picture is packaged with the apps, and it isn't blank", !!trayPicture && packaged.includes(`${trayPicture[1]}/${trayPicture[2]}`) &&
      !require("electron").nativeImage.createFromPath(path.join(ROOT, trayPicture[1], trayPicture[2])).isEmpty(), trayPicture && trayPicture.slice(1));

    // Android lets the phone app send its signals at all: plain HTTP, which it refuses unless the app says so (this
    // computer's Java has no such rule, so the run below can't show it: every signal from a real phone was refused,
    // "Cleartext HTTP traffic not permitted", 2026-11-27).
    const manifest = fs.readFileSync(path.join(ROOT, "android/app/src/clustercall/AndroidManifest.xml"), "utf8");
    const server = fs.readFileSync(path.join(ROOT, "android/app/src/calls/java/com/handtracker/app/ClusterCallServer.java"), "utf8");
    check("The phone app may send plain HTTP (its signals), and only to devices on Tailscale",
      /<application[^>]*android:usesCleartextTraffic="true"/.test(manifest) && /onTailnet\(host\)/.test(server));

    // A phone's Cluster Call service (ClusterCallServer.java: on this computer's Java, ClusterCallHarness standing in for the
    // phone app around it): listed by Desk, told Desk's list of your devices, rung by Desk, and declining back; it
    // takes anything on your Tailscale network, never a web page.
    const phone = await startPhone();
    if (!phone) check("A phone's Cluster Call service (ClusterCallServer.java)", true, "no Java here: skipped");
    else {
      await click(A, "refresh");
      const listedPhone = await until(async () => (await st(A)).devices.find((d) => d.name === "Phone" && d.app));
      check("Desk lists the phone (its Java service) as ready for calls", !!listedPhone, (await st(A)).devices);
      const told = await until(() => phone.lines.find((l) => l.announce));
      check("...and tells the phone your devices (Desk itself first, with its address)", told && told.announce.some((d) => d.name === "Desk" && d.address === `127.0.0.1:${PORTS[0]}` && d.app) && told.announce.some((d) => d.name === "Pi"), told);
      await callButton(A, "Phone");
      const offer = await until(() => phone.lines.find((l) => l.signal && l.signal.kind === "offer"));
      check("Desk calls the phone: its service gets the offer, from Desk, with its description", offer && offer.signal.from.name === "Desk" && /^v=0/.test(offer.signal.sdp) && offer.signal.from.address === `127.0.0.1:${PORTS[0]}`, offer);
      const sent = await phone.ask({ send: offer ? offer.signal.from.address : "", signal: { kind: "decline", call: offer ? offer.signal.call : "x" } });
      const declined = await until(async () => ((await st(A)).mode === "idle" ? await st(A) : null));
      check("...the phone declines: Desk is told", sent && sent.reply && sent.reply.ok && declined && /Phone declined/.test(declined.note), { sent, declined });
      const trusts = [await phone.ask({ trusted: "100.101.44.120" }), await phone.ask({ trusted: "fd7a:115c:a1e0::1" }), await phone.ask({ trusted: "192.168.1.88" }), await phone.ask({ trusted: "8.8.8.8" })].map((r) => r && r.trusted);
      check("The phone's service takes anything on your Tailscale network, nothing else", JSON.stringify(trusts) === "[true,true,false,false]", trusts);
      const pagePost = await post(47975, { kind: "offer", call: "page-call-0002", sdp: "v=0" }, { Origin: "https://example.com" });
      const formPost = await new Promise((resolve) => {
        const q = http.request({ host: "127.0.0.1", port: 47975, path: "/vc/signal", method: "POST", headers: { "Content-Type": "text/plain" } }, (r) => resolve(r.statusCode));
        q.on("error", () => resolve(0));
        q.end('{"kind":"offer","call":"form-call-0001"}');
      });
      check("...never a web page's request, nor anything posted that isn't JSON", pagePost.status === 403 && formPost === 415, { pagePost, formPost });
    }

    // hand-tracker.com's Cluster Call page in a browser (the user, 2026-11-27: "can you add integrations to the website
    // for cluster and cluster call?"), through Desk with Use from hand-tracker.com on: it lists your devices, calls one
    // and is called by one, and calls Desk's own app; Desk's HTTPS address takes only that site's pages.
    const site = http.createServer((req, res) => {
      const file = new URL(req.url, "http://site").pathname.slice(1) || "cluster-call.html";
      if (!["cluster-call.html", "cluster-call-page.js", "cluster-call-outside.js", "screen-modes.js", "glasses.js", "glasses-view.js", "favicon.png", "theme.css", "appearance.js"].includes(file)) {
        res.writeHead(404);
        return res.end();
      }
      let data = fs.readFileSync(path.join(ROOT, file));
      // (the page's own rule lets it reach your devices' names on Tailscale and hand-tracker.com's meeting point; here,
      // Desk's stand-in address and the meeting point's stand-in)
      if (file.endsWith(".html")) data = Buffer.from(data.toString("utf8").replace("https://*.ts.net:47865", `https://127.0.0.1:${WEB_PORT} ${new URL(MEET_URL).origin}`));
      res.writeHead(200, { "Content-Type": file.endsWith(".html") ? "text/html" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "image/png" });
      res.end(data);
    });
    await new Promise((r) => site.listen(WEB_SITE, "127.0.0.1", r));
    if (!webCert) check("Cluster Call on hand-tracker.com (skipped: no openssl here to make a test certificate)", true);
    else {
      await A(`(() => { const b = document.getElementById("webOn"); b.checked = true; b.dispatchEvent(new Event("change")); return true; })()`);
      const switched = await until(async () => {
        const w = (await A("window.desktop.call.settings({})")).web;
        return w && w.on && /Open hand-tracker\.com/.test(await A('document.getElementById("webLine").textContent')) ? w : null;
      }, 15000);
      check("Use from hand-tracker.com, switched on in Desk's app: its HTTPS address, and the link to open there", !!switched && switched.link === `https://hand-tracker.com/cluster-call.html#via=127.0.0.1:${WEB_PORT}`,
        switched || { settings: await A("window.desktop.call.settings({})"), line: await A('document.getElementById("webLine").textContent') });
      const { session } = require("electron");
      const ses = session.fromPartition("cluster-call-website");
      ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));
      ses.setPermissionCheckHandler((_wc, permission) => permission === "media");
      ses.setCertificateVerifyProc((req, cb) => cb(req.hostname === "127.0.0.1" ? 0 : -3)); // (the made-up certificate, as Tailscale's would be trusted)
      const site2 = new BrowserWindow({ show: false, width: 1000, height: 760, webPreferences: { partition: "cluster-call-website", contextIsolation: true, sandbox: true, backgroundThrottling: false } });
      await site2.loadURL(`http://127.0.0.1:${WEB_SITE}/cluster-call.html?ringMs=${RING_MS}#via=127.0.0.1:${WEB_PORT}`);
      const W = (code) => site2.webContents.executeJavaScript(code, true);
      const listed = await until(async () => {
        const w = await st(W);
        return w.web && w.devices.some((d) => d.name === "Desk" && d.app) && w.devices.some((d) => d.name === "Pi" && d.app) ? w : null;
      }, 15000);
      check("The page on hand-tracker.com, through Desk: it lists Desk and Pi, ready for calls", !!listed && listed.web.me === "Browser", listed || await st(W));
      await click(A, "refresh");
      await click(B, "refresh");
      const seen = await until(async () => (await st(A)).devices.some((d) => d.web && d.name === "Browser") && (await st(B)).devices.some((d) => d.web && d.name === "Browser"), 15000);
      check("...and Desk and Pi list it as one of your devices to call", !!seen, { a: (await st(A)).devices, b: (await st(B)).devices });

      // The page calls Pi; both in the call, each receiving the other's pictures; the page hangs up.
      await callButton(W, "Pi");
      await until(async () => (await st(B)).mode === "ringing");
      await click(B, "answer");
      const webCall = await until(async () => {
        const [w, b] = [await st(W), await st(B)];
        return w.mode === "in-call" && b.mode === "in-call" && w.connection === "connected" ? { w, b } : null;
      }, 20000);
      const webMedia = await until(async () => {
        const [w, b] = [await W("window.__clusterCall.received()"), await B("window.__clusterCall.received()")];
        return w && b && w.frames > 20 && b.frames > 20 ? { w, b } : null;
      }, 20000);
      check("The page calls Pi: Pi rings, answers; both in the call, each receiving the other's pictures", !!webCall && !!webMedia,
        { call: webCall || { w: await st(W), b: await st(B) }, media: webMedia });
      await click(W, "hangup");
      const webEnded = await until(async () => ((await st(W)).mode === "idle" && (await st(B)).mode === "idle" ? (await st(B)).note : null));
      check("...the page hangs up: both back, Pi told", !!webEnded && /Browser hung up/.test(webEnded), webEnded);

      // Pi calls the page; it rings there; answered; Pi hangs up.
      await callButton(B, "Browser");
      const rang = await until(async () => (await st(W)).mode === "ringing", 15000);
      await click(W, "answer");
      const back = await until(async () => {
        const [w, b] = [await st(W), await st(B)];
        return w.mode === "in-call" && b.mode === "in-call" && b.connection === "connected" ? { w, b } : null;
      }, 20000);
      await click(B, "hangup");
      const backEnded = await until(async () => ((await st(W)).mode === "idle" ? (await st(W)).note : null));
      check("Pi calls the page: it rings there, answered, in the call; Pi hangs up and the page is told", !!rang && !!back && /Pi hung up/.test(backEnded || ""),
        { rang, back: back || { w: await st(W), b: await st(B) }, backEnded });

      // The page calls Desk's own app (the device it goes through).
      await callButton(W, "Desk");
      await until(async () => (await st(A)).mode === "ringing");
      await click(A, "answer");
      const home = await until(async () => ((await st(W)).mode === "in-call" && (await st(A)).mode === "in-call" ? true : null), 20000);
      await click(A, "hangup");
      const homeEnded = await until(async () => ((await st(W)).mode === "idle" ? (await st(W)).note : null));
      check("The page calls Desk's own app (the device it goes through): rings, answered, in the call, hung up", !!home && /Desk hung up/.test(homeEnded || ""),
        { home, homeEnded, a: await st(A), w: await st(W) });

      // Desk's HTTPS address: hand-tracker.com's pages only.
      const askWeb = (origin, method = "GET") => new Promise((resolve) => {
        const q = require("https").request({ host: "127.0.0.1", port: WEB_PORT, path: "/vc/web/hello?client=checkcheck01", method, rejectUnauthorized: false,
          headers: { ...(origin ? { Origin: origin } : {}), ...(method === "OPTIONS" ? { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } : {}) } }, (r) => {
          r.resume();
          resolve({ status: r.statusCode, acao: r.headers["access-control-allow-origin"] || null });
        });
        q.on("error", (e) => resolve({ status: 0, error: e.message }));
        q.end();
      });
      const [okFirst, other, none] = [await askWeb(`http://127.0.0.1:${WEB_SITE}`, "OPTIONS"), await askWeb("https://evil.example"), await askWeb(undefined)];
      check("Desk's HTTPS address: the site's page asking first is told yes; another site, or no page at all, is refused",
        okFirst.status === 204 && okFirst.acao === `http://127.0.0.1:${WEB_SITE}` && other.status === 403 && !other.acao && none.status === 403, { okFirst, other, none });
      site2.destroy();
    }

    // ---------- Outside Tailscale (the user, 2026-11-29: "Can you make cluster call work with a device outside the
    // tailscale network?"), through the meeting point's stand-in ----------
    const { session } = require("electron");
    const O = async (w) => (await st(w)).outside;
    const outsideOf = (w) => w('window.__clusterCall.outside("status", {})');
    const tick = (w, id, on) => w(`(() => { const b = document.getElementById(${JSON.stringify(id)}); b.checked = ${on}; b.dispatchEvent(new Event("change")); return true; })()`);
    const browser = (part) => {
      const ses = session.fromPartition(part);
      ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));
      ses.setPermissionCheckHandler((_wc, permission) => permission === "media");
      return new BrowserWindow({ show: false, width: 1000, height: 760, webPreferences: { partition: part, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    };
    const sitePage = (hash) => `http://127.0.0.1:${WEB_SITE}/cluster-call.html?ringMs=${RING_MS}&meet=${encodeURIComponent(meet.url)}${hash}`;
    const inCallBoth = (X, Y) => until(async () => {
      const [x, y] = [await st(X), await st(Y)];
      return x.mode === "in-call" && y.mode === "in-call" && x.connection === "connected" && y.connection === "connected" ? { x, y } : null;
    }, 25000);
    const mediaBoth = (X, Y) => until(async () => {
      const [x, y] = [await X("window.__clusterCall.received()"), await Y("window.__clusterCall.received()")];
      return x && y && x.frames > 20 && y.frames > 20 && x.audioPackets > 30 && y.audioPackets > 30 ? { x, y } : null;
    }, 25000);

    // Desk sets up your home (none of your devices has one: made); Pi takes the same one from Desk, over Tailscale.
    const setUp = await A('window.__clusterCall.outside("setup", {})');
    const deskOpen = await until(async () => {
      const o = await O(A);
      return o && o.mode === "member" && o.state === "open" ? o : null;
    }, 15000);
    check("Outside Tailscale: Desk sets up your home on the meeting point (none of your devices had one), connected", !!deskOpen, { setUp, o: await O(A) });
    const piSetUp = await B('window.__clusterCall.outside("setup", {})');
    const piOpen = await until(async () => {
      const o = await O(B);
      return o && o.mode === "member" && o.state === "open" ? o : null;
    }, 15000);
    check("...Pi takes the same home from Desk (over Tailscale): one home, both connected", !!piOpen && !!deskOpen && piOpen.home === deskOpen.home && (!meet.homes || meet.homes.size === 1),
      { piSetUp, homes: meet.homes && meet.homes.size, o: await O(B) });

    // The phone (its Java service): Desk tells it your home with your devices; it takes it and connects as one of yours.
    if (phone) {
      await click(A, "refresh");
      const phoneHome = await until(() => phone.lines.find((l) => l.announce && l.home && deskOpen && l.home.id === deskOpen.home), 15000);
      const phoneOpen = await until(() => {
        const o = phoneOutside.status;
        return o && o.mode === "member" && o.state === "open" && deskOpen && o.home === deskOpen.home && (o.people || []).some((x) => x.name === "Desk") ? o : null;
      }, 15000);
      check("The phone (its Java service): Desk tells it your home with your devices; it takes it, connects as one of yours (its own WebSocket), sees Desk",
        !!phoneHome && !!phoneOpen, { status: phoneOutside.status, announced: phone.lines.filter((l) => l.announce).slice(-1) });
    }

    // Desk rings for guests; it invites Grandma.
    await tick(A, "ringGuests", true);
    await until(async () => (await O(A)).ring);
    const made = await A('window.__clusterCall.outside("invite", { label: "Grandma", from: "Alex" })');
    check("Desk invites Grandma: her link", !!made && made.ok && /^https:\/\/hand-tracker\.com\/cluster-call\.html#guest=/.test(made.link), made);

    // Grandma opens it in a browser, no Tailscale: ready to call Alex; her link's secret out of the address bar.
    const guest = browser("cluster-call-guest");
    await guest.loadURL(sitePage(made.link.slice(made.link.indexOf("#"))));
    const G = (code) => guest.webContents.executeJavaScript(code, true);
    const gReady = await until(async () => {
      const o = await O(G);
      const g = o && o.guestOf[0];
      return g && g.state === "open" && g.from === "Alex" && g.available === 1 ? o : null;
    }, 15000);
    const gUrl = await G("location.href");
    const gLook = await G('({ devices: document.getElementById("devicesBox").hidden, guestOf: document.getElementById("guestOf").hidden, call: (document.querySelector("#guestList button.call") || {}).textContent })');
    check("Grandma opens her link in a browser (no Tailscale): ready to call Alex (one device rings for guests); its secret out of the address bar",
      !!gReady && !/guest=/.test(gUrl) && gLook.devices && !gLook.guestOf && gLook.call === "Call Alex", { o: gReady || await O(G), gUrl, gLook });
    const seenOpen = await until(async () => (await O(A)).invites.find((i) => i.label === "Grandma" && i.online));
    check("...Desk sees her link open (she can be called)", !!seenOpen, (await O(A)).invites);

    // A guest can't have the relay's credentials outside a call (straight to the meeting point, as her page would).
    const sneaky = await new Promise((resolve) => {
      const p = require("../cluster-call-outside.js").parse(made.link);
      const ws = new WebSocket(`${meet.url}?home=${p.home}`);
      const t = setTimeout(() => resolve("no answer"), 8000);
      ws.onopen = () => ws.send(JSON.stringify({ t: "hello", as: "guest", invite: p.invite, secret: p.secret, device: "sneaky-device-01" }));
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === "welcome") ws.send(JSON.stringify({ t: "ice", rid: 7, call: "made-up-call-01" }));
        if (m.t === "re" && m.rid === 7) {
          clearTimeout(t);
          ws.close();
          resolve(m.error || "given");
        }
      };
    });
    check("...a guest can't get the relay's credentials outside a call", sneaky === "Not in a call.", sneaky);

    // Grandma calls: Desk (Ring for guests on) rings; Pi (off) doesn't; Desk answers.
    const guestIce = () => (meet.iceAsked || []).filter((x) => x.as === "guest").length;
    await G('window.__clusterCall.knock("Alex")');
    const gRings = await until(async () => ((await st(A)).mode === "ringing" ? await A('document.getElementById("caller").textContent') : null));
    check("Grandma calls: Desk (Ring for guests on) rings, saying a guest is calling; Pi (off) doesn't", gRings === "Grandma (a guest)" && (await st(B)).mode === "idle", { gRings, b: await st(B) });
    const iceBefore = guestIce();
    await click(A, "answer");
    const gCall = await inCallBoth(A, G);
    const gMedia = await mediaBoth(A, G);
    check("...Desk answers: in the call with her, pictures and sound both ways", !!gCall && !!gMedia, { call: gCall || { a: await st(A), g: await st(G) }, media: gMedia || { a: await A("window.__clusterCall.received()"), g: await G("window.__clusterCall.received()") } });
    const gotSdp = await G("(window.__clusterCall.debug() || {}).remoteSdp");
    check("...what Desk sent her leaves out Desk's own network addresses", !!gotSdp && /a=candidate/.test(String((await A("(window.__clusterCall.debug() || {}).sdp")) || "")) &&
      // (its public address and the relay's may be there: never one of its own network's, Tailscale's included)
      !/ typ host/.test(gotSdp) && !/^c=IN IP4 (10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/m.test(gotSdp) &&
      !/ raddr (?!0\.0\.0\.0)/.test(gotSdp), gotSdp);
    if (meet.iceAsked) check("...the relay's credentials: Desk asked for them; Grandma only once Desk had answered", iceBefore === 0 && guestIce() >= 1 && meet.iceAsked.some((x) => x.as === "member"), meet.iceAsked);
    await click(G, "hangup");
    const gEnded = await until(async () => ((await st(A)).mode === "idle" && (await st(G)).mode === "idle" ? (await st(A)).note : null));
    check("...she hangs up: both back, Desk told", /Grandma hung up/.test(gEnded || ""), gEnded);

    // Desk calls her (her link is open): it rings there; she answers; Desk hangs up.
    await sleep(600);
    const calledHer = await A('window.__clusterCall.callGuest("Grandma")');
    const herRing = await until(async () => ((await st(G)).mode === "ringing" ? await G('document.getElementById("caller").textContent') : null));
    await click(G, "answer");
    const back2 = await inCallBoth(A, G);
    await click(A, "hangup");
    const ended2 = await until(async () => ((await st(G)).mode === "idle" ? (await st(G)).note : null));
    check("Desk calls Grandma while her link is open: it rings there, she answers, in the call; Desk hangs up and she's told",
      calledHer && herRing === "Desk" && !!back2 && /Desk hung up/.test(ended2 || ""), { calledHer, herRing, back2: !!back2, ended2 });

    // No device ringing for guests: her call says so (her Call button greyed).
    await tick(A, "ringGuests", false);
    await until(async () => (await O(G)).guestOf[0].available === 0);
    const greyed = await G('(document.querySelector("#guestList button.call") || {}).disabled');
    await G('window.__clusterCall.knock("Alex")');
    const noOne = await until(async () => ((await st(G)).mode === "idle" && /No one's there/.test((await st(G)).note) ? (await st(G)).note : null));
    check("With no device ringing for guests: her Call button greyed, a call says no one's there to answer", greyed === true && !!noOne, { greyed, note: (await st(G)).note });

    // Both ring for guests: both ring; Pi answers; Desk stops ringing.
    await tick(A, "ringGuests", true);
    await tick(B, "ringGuests", true);
    await until(async () => (await O(G)).guestOf[0].available === 2);
    await G('window.__clusterCall.knock("Alex")');
    const bothRing = await until(async () => (await st(A)).mode === "ringing" && (await st(B)).mode === "ringing");
    await click(B, "answer");
    const taken = await until(async () => ((await st(A)).mode === "idle" ? (await st(A)).note : null));
    const piCall = await inCallBoth(B, G);
    check("Both ringing for guests: both ring; Pi answers (in the call with her), Desk stops ringing", !!bothRing && /answered on Pi/.test(taken || "") && !!piCall, { bothRing, taken, piCall: !!piCall });
    await click(B, "hangup");
    await until(async () => (await st(B)).mode === "idle" && (await st(G)).mode === "idle");

    // The phone rings for guests (Desk and Pi don't): her call reaches its Java service as a knock; it declines; she's told.
    if (phone) {
      await tick(A, "ringGuests", false);
      await tick(B, "ringGuests", false);
      await phone.ask({ outside: "ring", args: { on: true } });
      await until(async () => (await O(G)).guestOf[0].available === 1);
      const from0 = phone.lines.length;
      await G('window.__clusterCall.knock("Alex")');
      const knock = await until(() => phone.lines.slice(from0).find((l) => l.signal && l.signal.kind === "knock"), 10000);
      check("The phone rings for guests (its switch, through its Java service): her call reaches it, from Grandma", !!knock && knock.signal.from.name === "Grandma" && knock.signal.from.outside === true, knock);
      if (knock) await phone.ask({ outside: "send", args: { address: knock.signal.from.address, signal: { kind: "knock-reply", call: knock.signal.call, reply: "decline" } } });
      const told = await until(async () => ((await st(G)).mode === "idle" ? (await st(G)).note : null));
      check("...the phone declines: she's told Alex couldn't answer", /Alex couldn't answer/.test(told || ""), told);
      await phone.ask({ outside: "ring", args: { on: false } });
    }

    // Desk removes her invite: her page says so.
    const inv = (await O(A)).invites.find((i) => i.label === "Grandma");
    await A(`window.__clusterCall.outside("uninvite", { id: ${JSON.stringify(inv ? inv.id : "")} })`);
    const removed = await until(async () => {
      const g = (await O(G)).guestOf[0];
      return g && /removed/.test(g.why) ? g : null;
    });
    const gone = await until(async () => !(await O(A)).invites.some((i) => i.label === "Grandma"));
    check("Desk removes Grandma's invite: her page says it's been removed; it's gone from Desk's list", !!removed && !!gone, { g: (await O(G)).guestOf, a: (await O(A)).invites });
    guest.destroy();

    // The meeting point's own rules, asked straight (as a page or app would, or one made up to try): a wrong key, a home
    // that isn't there, an invite that isn't; a guest calling one of your devices itself, or signalling outside a call,
    // or making invites.
    const raw = (home, hello) => new Promise((resolve) => {
      const ws = new WebSocket(`${meet.url}?home=${home}`);
      const said = [], waiting = new Map();
      let rid = 0;
      const t = setTimeout(() => resolve({ said, ws, ask: async () => ({ error: "not connected" }) }), 8000);
      ws.onopen = () => ws.send(JSON.stringify({ t: "hello", ...hello }));
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        said.push(m);
        if (m.t === "re" && waiting.has(m.rid)) waiting.get(m.rid)(m);
        if (m.t === "welcome" || m.t === "denied") {
          clearTimeout(t);
          resolve({ said, ws, first: m, ask: (msg) => new Promise((done) => {
            const id = ++rid;
            waiting.set(id, done);
            ws.send(JSON.stringify({ ...msg, rid: id }));
            setTimeout(() => done({ error: "no answer" }), 8000);
          }) });
        }
      };
    });
    const homeId = (await O(A)).home;
    const madeUp = require("../cluster-call-outside.js").newHome();
    const wrongKey = await raw(homeId, { as: "member", key: madeUp.key, device: "made-up-device-1", name: "Intruder" });
    const noHome = await raw(madeUp.id, { as: "member", key: madeUp.key, device: "made-up-device-2", name: "Nobody" });
    const noInvite = await raw(homeId, { as: "guest", invite: "notaninvite1", secret: "notasecretatall12345", device: "made-up-device-3" });
    check("The meeting point turns away a wrong home key, a home that isn't there (unless made), an invite that isn't",
      wrongKey.first && wrongKey.first.why === "key" && noHome.first && noHome.first.why === "no-home" && noInvite.first && noInvite.first.why === "invite",
      { wrongKey: wrongKey.first, noHome: noHome.first, noInvite: noInvite.first });
    const tester = await A('window.__clusterCall.outside("invite", { label: "Tester", from: "Alex" })');
    const tp = require("../cluster-call-outside.js").parse(tester.link);
    const g2 = await raw(tp.home, { as: "guest", invite: tp.invite, secret: tp.secret, device: "tester-device-1" });
    const deskDev = ((await outsideOf(B)).people.find((x) => x.name === "Desk" && x.as === "member") || {}).id;
    const tries = {
      offer: await g2.ask({ t: "signal", to: deskDev, s: { kind: "offer", call: "made-up-call-02", sdp: "v=0" } }),
      answer: await g2.ask({ t: "signal", to: deskDev, s: { kind: "answer", call: "made-up-call-03", sdp: "v=0" } }),
      invite: await g2.ask({ t: "invite", label: "Someone" }),
      pair: await g2.ask({ t: "pair-code" }),
    };
    check("...and a guest calling one of your devices itself, signalling outside a call, making invites or pairing links",
      !!deskDev && g2.first && g2.first.t === "welcome" && /Not in a call/.test(tries.offer.error || "") && /Not in a call/.test(tries.answer.error || "") &&
        /Only your own devices/.test(tries.invite.error || "") && /Only your own devices/.test(tries.pair.error || ""), { deskDev, first: g2.first, tries });
    for (const r of [wrongKey, noHome, noInvite, g2]) {
      try {
        r.ws.close();
      } catch {}
    }
    const testerInvite = (await O(A)).invites.find((i) => i.label === "Tester");
    if (testerInvite) await A(`window.__clusterCall.outside("uninvite", { id: ${JSON.stringify(testerInvite.id)} })`);

    // A pairing link, opened in another browser (no Tailscale): named, paired; it lists Desk and Pi, Desk lists it.
    const pl = await A('window.__clusterCall.outside("pair-code", {})');
    check("Desk makes a pairing link (for 10 minutes, once)", !!pl && pl.ok && /#pair=/.test(pl.link) && pl.expires - Date.now() > 9 * 60000, pl);
    const laptop = browser("cluster-call-paired");
    await laptop.loadURL(sitePage(pl.link.slice(pl.link.indexOf("#"))));
    const P = (code) => laptop.webContents.executeJavaScript(code, true);
    const askedName = await until(() => P('!document.getElementById("pairHere").hidden'));
    await P('document.getElementById("pairName").value = "Work laptop"; document.getElementById("pairGo").click(); true');
    const pOpen = await until(async () => {
      const o = await O(P);
      return o && o.mode === "paired" && o.state === "open" ? o : null;
    }, 15000);
    const pList = await until(async () => {
      const d = (await st(P)).devices;
      return d.some((x) => x.name === "Desk" && x.outside === "member") && d.some((x) => x.name === "Pi" && x.outside === "member") ? d : null;
    });
    const deskSees = await until(async () => (await O(A)).paired.find((x) => x.name === "Work laptop" && x.online));
    check("A pairing link opened in another browser (no Tailscale), named Work laptop: paired; it lists Desk and Pi to call, Desk lists it",
      !!askedName && !!pOpen && !!pList && !!deskSees, { o: await O(P), devices: (await st(P)).devices, deskPaired: (await O(A)).paired });
    const third2 = browser("cluster-call-paired-2");
    await third2.loadURL(sitePage(pl.link.slice(pl.link.indexOf("#"))));
    const P2 = (code) => third2.webContents.executeJavaScript(code, true);
    await until(() => P2('!document.getElementById("pairHere").hidden'));
    await P2('document.getElementById("pairGo").click(); true');
    const once = await until(async () => {
      const t = await P2('document.getElementById("linkNote").textContent');
      return /used already/.test(t) ? t : null;
    }, 15000);
    check("...the same pairing link again, in a third browser: refused (it works once)", !!once && (await O(P2)).mode === "none", { once, o: await O(P2) });
    third2.destroy();

    // Work laptop calls Pi: Pi rings, answers; pictures and sound both ways; hung up. Desk calls it back.
    await callButton(P, "Pi");
    const piRings = await until(async () => ((await st(B)).mode === "ringing" ? await B('document.getElementById("caller").textContent') : null));
    await click(B, "answer");
    const pCall = await inCallBoth(P, B);
    const pMedia = await mediaBoth(P, B);
    await click(P, "hangup");
    const pEnded = await until(async () => ((await st(B)).mode === "idle" ? (await st(B)).note : null));
    check("Work laptop calls Pi through the meeting point: Pi rings, answers, pictures and sound both ways; hung up, Pi told",
      piRings === "Work laptop" && !!pCall && !!pMedia && /Work laptop hung up/.test(pEnded || ""), { piRings, pCall: !!pCall, pMedia, pEnded });
    await sleep(600);
    await A(`(() => { const li = [...document.querySelectorAll("#pairedList li")].find((l) => /Work laptop/.test(l.textContent)); const b = li && li.querySelector("button.call"); if (b) b.click(); return !!b; })()`);
    const lRings = await until(async () => (await st(P)).mode === "ringing");
    await click(P, "answer");
    const lCall = await inCallBoth(A, P);
    await click(A, "hangup");
    const lEnded = await until(async () => ((await st(P)).mode === "idle" ? (await st(P)).note : null));
    check("...Desk calls Work laptop (Your devices without Tailscale): it rings, answers, in the call; Desk hangs up", !!lRings && !!lCall && /Desk hung up/.test(lEnded || ""), { lRings, lCall: !!lCall, lEnded });

    // Desk removes it: it's told, and can't connect any more.
    const pid = ((await O(A)).paired.find((x) => x.name === "Work laptop") || {}).id;
    await A(`window.__clusterCall.outside("unpair", { id: ${JSON.stringify(pid || "")} })`);
    const pGone = await until(async () => {
      const o = await O(P);
      return o && o.state === "denied" && /removed/.test(o.why) ? o : null;
    });
    check("Desk removes Work laptop: it's told it was removed (no longer connected)", !!pGone && !(await O(A)).paired.length, { o: await O(P), deskPaired: (await O(A)).paired });
    laptop.destroy();

    // Someone else's Tailscale: Sam's laptop (a device of Alex's shared with Sam) lists Desk as Alex's, and Desk lists it as
    // Sam's; Sam calls Desk; Desk's answer picked up by Sam's laptop (it can't call Sam's back), both in the call.
    const samWin = new BrowserWindow({
      show: false, width: 1000, height: 760,
      webPreferences: { preload: path.join(ROOT, "electron", "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    await samWin.loadURL(`app://hand-tracker/cluster-call.html?device=2&ringMs=${RING_MS}`);
    const S = (code) => samWin.webContents.executeJavaScript(code, true);
    const samList = await until(async () => (await st(S)).devices.find((d) => d.name === "Desk" && d.owner === "Alex" && d.app));
    await click(A, "refresh");
    const deskList = await until(async () => (await st(A)).devices.find((d) => d.name === "Sam's laptop" && d.owner === "Sam" && d.app));
    check("Someone else's Tailscale (Sam's laptop, Desk shared with Sam): Sam's Cluster Call lists Desk as Alex's, Desk lists Sam's laptop as Sam's", !!samList && !!deskList,
      { sam: (await st(S)).devices, desk: (await st(A)).devices });
    await callButton(S, "Desk");
    const samRings = await until(async () => ((await st(A)).mode === "ringing" ? await A('document.getElementById("caller").textContent') : null));
    check("...Sam calls Desk: Desk rings, named as Tailscale says whose the device is", samRings === "Sam (Sam's laptop)", samRings);
    await click(A, "answer");
    const samCall = await inCallBoth(A, S);
    check("...Desk answers: its answer picked up by Sam's laptop, both in the call", !!samCall, samCall || { a: await st(A), s: await st(S) });
    await click(A, "hangup");
    const samEnded = await until(async () => ((await st(S)).mode === "idle" ? (await st(S)).note : null));
    check("...Desk hangs up: Sam's laptop told", /Desk hung up/.test(samEnded || ""), samEnded);
    const askHome = await new Promise((resolve) => {
      http.get({ host: "127.0.0.1", port: PORTS[0], path: `/vc/home?port=${SAM}` }, (r) => {
        r.resume();
        resolve(r.statusCode);
      }).on("error", () => resolve(0));
    });
    check("...someone else's device gets nothing else of Desk's (your home's key on hand-tracker.com, say)", askHome === 403, askHome);
    samWin.destroy();
    site.close();

    // The phone called by someone else's device (its offer says pull): what it says back kept for that device, picked up.
    if (phone) {
      const offer = await post(47975, { kind: "offer", call: "pull-call-0001", sdp: "v=0", name: "Sam's laptop", pull: true, port: SAM });
      const kept = await phone.ask({ pulled: `127.0.0.1:${SAM}`, signal: { kind: "answer", call: "pull-call-0001", sdp: "v=0 answer" } });
      const picked = await new Promise((resolve) => {
        http.get({ host: "127.0.0.1", port: 47975, path: "/vc/pull?call=pull-call-0001&after=0" }, (r) => {
          let t = "";
          r.on("data", (c) => (t += c));
          r.on("end", () => {
            try {
              resolve(JSON.parse(t));
            } catch {
              resolve(null);
            }
          });
        }).on("error", () => resolve(null));
      });
      const sig = picked && picked.signals && picked.signals[0];
      check("The phone called by someone else's device (pull): its answer kept, not sent, and picked up by that device",
        offer.status === 200 && kept && kept.reply === true && !!sig && sig.kind === "answer" && sig.from.name === "Phone", { offer, kept, picked });
      phone.stop();
    }

    // The service itself: a web page refused; only this computer when simulated.
    const page = await post(PORTS[1], { kind: "offer", call: "page-call-0001", sdp: "v=0" }, { Origin: "https://example.com" });
    check("The service refuses a web page's request", page.status === 403, page);
    const { createClusterCall } = require("../electron/cluster-call.js");
    const real = createClusterCall({});
    check("...and, not simulated, anything but your own devices on Tailscale", !(await real.trusted("127.0.0.1")) && !(await real.trusted("192.168.1.20")) && !(await real.trusted("8.8.8.8")));

    code = results.every(Boolean) ? 0 : 1;
  } catch (e) {
    console.log(`FAIL  the checks stopped: ${e.stack || e}`);
  }
  console.log(`${results.filter(Boolean).length}/${results.length} checks passed.`);
  if (meet) await meet.close().catch(() => {});
  thirdServer.close();
  rigServer.close();
  app.exit(code);
});
