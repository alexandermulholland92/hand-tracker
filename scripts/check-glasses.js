/**
 * check-glasses.js — checks the view for XR glasses (glasses.js, glasses-view.js, electron/glasses.js; the user,
 * 2026-12-24) in the computers' app, with stand-in VITURE glasses on its USB (fake-glasses.js):  npm run check:glasses
 *   npm run check:glasses -- --shots <folder>      pictures of what it saw are kept there
 *   npm run check:glasses -- --only models,video   those parts (any part of a name; --list: the names)
 * What's in the glasses is measured in pictures of the window itself: where things of a known colour are, for each eye.
 */
const { app, BrowserWindow, screen, session } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] || "" : null;
};
const SHOTS = arg("--shots"), ONLY = arg("--only");
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
function check(name, ok, detail = "") {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (${String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 2500)})`}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "glasses-check-")));
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
const fakeCamera = require("./fake-camera.js").fakeCameraFile();
if (fakeCamera) app.commandLine.appendSwitch("use-file-for-fake-video-capture", fakeCamera);
// (none of this computer's own cameras, calls or settings)
Object.assign(process.env, {
  HAND_TRACKER_OAK_SIMULATE: "1", HAND_TRACKER_KINECT_NONE: "1", HAND_TRACKER_PS4CAM_NONE: "1", HAND_TRACKER_SYSTEM_SIMULATE: "1",
  HAND_TRACKER_REMOTE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "glasses-check-remote-")),
  HT_CLUSTER_CALL_SIM: JSON.stringify([{ name: "Check", port: 48100 + (process.pid % 800) }]), // (several of these at once)
});
require("../electron/main.js");

const FAKE = fs.readFileSync(path.join(__dirname, "fake-glasses.js"), "utf8");
const OWN_PAGE = { preload: path.join(ROOT, "electron", "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false };
const HELP = `
  window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.$ = (id) => document.getElementById(id);
  window.until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 50) { const v = await fn(); if (v) return v; await sleep(50); } return null; };
  window.wrong = window.wrong || [];
  window.step = "";
  addEventListener("error", (e) => wrong.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => wrong.push(String((e.reason && e.reason.stack) || e.reason)));
  // (the head held some way: how it was before counts from here)
  window.lookAhead = async () => { await FakeGlasses.turn({ yaw: 0, pitch: 0, roll: 0 }, 150); await sleep(250); Glasses.recentre(); await sleep(150); };
`;

// What went wrong in a page that caught it itself (the tracker goes on with its next picture) and only its log tells.
const logged = [];
app.on("web-contents-created", (_e, page) => page.on("console-message", (e) => {
  if (e.level === "error" && /frame failed|Uncaught|(Reference|Type|Range|Syntax)Error/.test(e.message)) logged.push(e.message.slice(0, 300));
}));

// A picture of a window nobody sees. (The first one asked for can be of what it showed before: it only makes it draw.)
async function picture(win) {
  const take = () => win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
  await take();
  await sleep(60);
  return take();
}

// A page of the app in a window nobody sees, stand-in glasses in reach of it. (Drawn off the screen, 60 times a second as
// if it was on it: a window that's only hidden draws 3 times a second. real: a window of its own all the same, seen
// through and clicked through, which goes full screen with its page.)
// (first: a script run before the page's own.)
async function open(url, { w = 1024, h = 768, web = OWN_PAGE, real = false, first = "" } = {}) {
  const win = new BrowserWindow({ show: false, width: w, height: h, useContentSize: true, skipTaskbar: true, webPreferences: { ...web, offscreen: !real, disableHtmlFullscreenWindowResize: !real } });
  if (!real) win.webContents.setFrameRate(60);
  else {
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
  }
  if (first) {
    await win.loadURL("about:blank"); // (it answers nothing before there's a page)
    win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Page.enable");
    await win.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: first });
  }
  await win.loadURL(/^https?:/.test(url) ? url : `app://hand-tracker/${url}`);
  const js = (code, gesture = false) => {
    let timer;
    // (window.step: how far it got, when it stops answering)
    const late = async () => new Error(`No answer from ${url}: ${code.slice(0, 120)}… after ${await win.webContents.executeJavaScript("JSON.stringify([window.step || null, window.wrong || null])").catch(() => "?")}`);
    return Promise.race([win.webContents.executeJavaScript(code, gesture), new Promise((_, no) => (timer = setTimeout(async () => no(await late()), 45000)))]).finally(() => clearTimeout(timer));
  };
  await js(`${HELP}${FAKE}; true`);
  return {
    win, js,
    size: async (W, H) => {
      win.setContentSize(W, H);
      await js(`until(() => innerWidth === ${W} && innerHeight === ${H}, 4000).then(() => sleep(250))`);
    },
    // A picture of it: where a colour is, on average (x and y as shares of the screen's height, from the middle of an
    // eye's half; n: how many pixels), between x0 and x1 of the picture's width.
    look: async (name) => {
      const img = await picture(win);
      if (SHOTS && name) fs.writeFileSync(path.join(SHOTS, `${name}.png`), img.toPNG());
      const { width, height } = img.getSize(), b = img.toBitmap();
      const find = ([r, g, bl], x0 = 0, x1 = 1, near = 40) => {
        let n = 0, sx = 0, sy = 0;
        for (let y = 0; y < height; y++) {
          for (let x = Math.round(x0 * width); x < Math.round(x1 * width); x++) {
            const i = (y * width + x) * 4;
            if (Math.abs(b[i + 2] - r) < near && Math.abs(b[i + 1] - g) < near && Math.abs(b[i] - bl) < near) {
              n++;
              sx += x;
              sy += y;
            }
          }
        }
        return n ? { x: (sx / n - ((x0 + x1) / 2) * width) / height, y: (height / 2 - sy / n) / height, n } : { x: NaN, y: NaN, n: 0 };
      };
      return { width, height, find, eyes: (rgb, near) => [find(rgb, 0, 0.5, near), find(rgb, 0.5, 1, near)], at: (x, y) => [2, 1, 0].map((k) => b[(Math.floor(y * height) * width + Math.floor(x * width)) * 4 + k]) };
    },
    close: () => win.destroy(),
  };
}
const RED = [255, 0, 0], GREEN = [0, 255, 0], BLUE = [0, 0, 255], CYAN = [0, 255, 255];
const near = (a, b, by) => Math.abs(a - b) <= by;
const D = Math.PI / 180;

const PARTS = [
  ["tracker", checkTracker],
  ["driver", checkDriver],
  ["learn", checkLearn],
  ["models", checkModels],
  ["room", checkRoom],
  ["splats", checkSplats],
  ["no-webgl", checkNoWebgl],
  ["video", checkVideo],
  ["plants", checkPlants],
  ["signs", checkSigns],
  ["rig", checkRig],
  ["window", checkWindow],
  ["phone", checkPhone],
  ["neckband", checkNeckband],
];

// ---------- the glasses themselves ----------
async function checkDriver() {
  const p = await open("models.html");
  const out = await p.js(`(async () => {
    const out = (window.step = {}), { crc, command, parse, WAYS } = Glasses.packets, hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ");
    const deg = () => { const a = Glasses.math.toAngles(Glasses.pose().q); return ["yaw", "pitch", "roll"].map((k) => Math.round((a[k] * 1800) / Math.PI) / 10); };
    const digits = new TextEncoder().encode("123456789");
    out.crc = [crc(digits, 0, 9, 0xffff), crc(digits, 0, 9, 0)];
    out.ended = hex(command(0x15, [1], { end: true, count: 1 }));
    out.filled = hex(command(0x15, [1], { end: false, size: 64 }).slice(0, 20));
    out.junk = [parse(new Uint8Array(64)), parse(new Uint8Array(3)), parse(Uint8Array.from([255, 0xfd, ...new Array(12).fill(0), 0x15, 0, 0, 0, 0, 3]))];
    out.none = await Glasses.connect();
    out.ways = [];
    for (const way of [0, 1, 2]) for (const quaternion of [false, true]) {
      Object.assign(FakeGlasses, { yaw: 0, pitch: 0, roll: 0 });
      FakeGlasses.plug({ productId: way === 2 ? 0x1201 : 0x1019, way, quaternion });
      const r = await Glasses.connect();
      await sleep(600);
      await FakeGlasses.turn({ yaw: 30, pitch: 10, roll: 5 }, 200);
      await sleep(300);
      out.ways.push({ ok: r.ok, name: Glasses.state().model.name, at: deg() });
      await Glasses.disconnect();
      out.ways[out.ways.length - 1].off = !FakeGlasses.on;
      FakeGlasses.unplug();
    }
    const label = "USB Camera (0c45:636b)";
    out.camera = [Glasses.cameraName(label), Glasses.isCamera("Integrated Webcam (0c45:6730)"), Glasses.isCamera("")];
    // (from top to bottom, for sizes across the corners of 43 degrees at 16:9 and 52 at 16:10)
    out.tall = [0x1019, 0x1101].map((id) => Math.round(Glasses.vfov(Glasses.modelOf(id)) * 100) / 100);
    out.wrong = wrong;
    return out;
  })()`);
  p.close();
  check("What's said to the glasses, both ways the open drivers write it (known checksums), and nothing read into anything else",
    out.crc[0] === 0x29b1 && out.crc[1] === 0x31c3 && out.ended === "ff fe 97 57 0e 00 00 00 00 00 00 00 00 00 15 00 01 00 01 03" && out.filled === "ff fe 27 25 0d 00 00 00 00 00 00 00 00 00 15 00 00 00 01 00" &&
      out.junk[0] === null && out.junk[1] === null && out.junk[2].kind === "answer" && out.junk[2].ok, out);
  check("Head tracking read from each kind of glasses (whichever way they take commands, with the quaternion or without): left, up and tilted left as they are, turned off again after; none plugged in is said",
    out.none.none && !out.none.ok && out.ways.length === 6 && out.ways.every((w) => w.ok && w.off && JSON.stringify(w.at) === "[30,10,5]") && out.ways[0].name === "VITURE Pro" && out.ways[4].name === "VITURE Beast", out);
  check("Their camera is known by its USB ids, this kind of webcam otherwise not; each model's size of picture",
    out.camera[0] === "VITURE glasses' camera" && !out.camera[1] && !out.camera[2] && out.tall[0] === 21.86 && out.tall[1] === 28.99 && !out.wrong.length, out);
}
async function checkLearn() {
  const p = await open("models.html");
  const out = await p.js(`(async () => {
    const out = (window.step = {});
    const deg = () => { const a = Glasses.math.toAngles(Glasses.pose().q); return ["yaw", "pitch", "roll"].map((k) => Math.round((a[k] * 1800) / Math.PI) / 10); };
    // Turned away, then the head shaken: that way is ahead from then on. A slow look round isn't a shake.
    Object.assign(FakeGlasses, { yaw: 0, pitch: 0, roll: 0 });
    FakeGlasses.plug({ productId: 0x1104 });
    await Glasses.connect();
    await sleep(600);
    await FakeGlasses.turn({ yaw: 40 }, 300);
    await sleep(500);
    out.away = deg();
    for (const yaw of [52, 30, 52, 30, 40]) await FakeGlasses.turn({ yaw }, 130);
    await sleep(700);
    out.shaken = deg();
    for (const yaw of [20, 55, 25]) await FakeGlasses.turn({ yaw }, 700);
    await sleep(400);
    out.looked = deg();
    // Unplugged and plugged in again: carried on with, straight ahead anew.
    FakeGlasses.unplug();
    await sleep(100);
    out.unplugged = Glasses.state().connected;
    FakeGlasses.plug({ productId: 0x1104 });
    out.again = !!(await until(() => Glasses.state().live, 4000));
    await Glasses.disconnect();
    FakeGlasses.unplug();
    // A model that sends its angles another way round: learnt once, and kept for it.
    Object.assign(FakeGlasses, { yaw: 0, pitch: 0, roll: 0, flip: ([r, p, y]) => [-y, -r, -p] });
    FakeGlasses.plug({ productId: 0x1221 });
    await Glasses.connect();
    await sleep(600);
    out.learnt = await Glasses.learn((text) => {
      const to = /to the left and hold/.test(text) ? { yaw: 30 } : /look up/.test(text) ? { pitch: 25 } : /tilt/.test(text) ? { roll: 25 } : null;
      setTimeout(async () => {
        await FakeGlasses.turn({ yaw: 0, pitch: 0, roll: 0 }, 200);
        if (to) await sleep(200), await FakeGlasses.turn(to, 300);
      }, 200);
    }).catch((e) => e.message);
    await FakeGlasses.turn({ yaw: 0, pitch: 0, roll: 0 }, 200);
    await sleep(600);
    Glasses.recentre();
    await FakeGlasses.turn({ yaw: 25, pitch: 12, roll: -8 }, 200);
    await sleep(300);
    out.right = deg();
    await Glasses.disconnect();
    out.kept = localStorage.getItem("glasses.axes.1221");
    Glasses.forget();
    out.wrong = wrong;
    return out;
  })()`);
  p.close();
  check("The head shaken makes that way straight ahead (a look round doesn't); unplugged and plugged in again, it carries on",
    out.away[0] === 40 && Math.abs(out.shaken[0]) < 0.6 && near(out.looked[0], -15, 0.6) && !out.unplugged && out.again, out);
  check("Glasses that send their angles another way round are learnt from the head turned, looking up and tilted, and kept",
    out.learnt && out.learnt.fixed && JSON.stringify(out.right) === "[25,12,-8]" && !!out.kept && !out.wrong.length, out);
}

// ---------- 3D Models ----------
// Unlit balls round the middle, as the page's camera first sees them: green in the middle, red up and nearer, blue down and
// further away, cyan to the right (yellow as far to the left: the middle stays the middle).
const BALLS = `
  const d = new THREE.Vector3(0.55, 0.45, 1).normalize(), u = new THREE.Vector3(0, 1, 0).addScaledVector(d, -d.y).normalize(), r = new THREE.Vector3().crossVectors(u, d);
  const at = (back, up, right) => new THREE.Vector3().addScaledVector(d, back).addScaledVector(u, up).addScaledVector(r, right);
  const group = new THREE.Group();
  for (const [color, p] of [[0x00ff00, at(0, 0, 0)], [0xff0000, at(0.5, 0.25, 0)], [0x0000ff, at(-0.5, -0.25, 0)], [0x00ffff, at(0, 0, 0.4)], [0xffff00, at(0, 0, -0.4)]]) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.05, 24, 16), new THREE.MeshBasicMaterial({ color }));
    m.position.copy(p);
    group.add(m);
  }`;
const ADD = `
  window.addModel = async (name, object, metresPerUnit = null, more = null) => {
    step = "exporting it";
    let glb = await new Promise((r) => new THREE.GLTFExporter().parse(object, r, { binary: true }));
    if (more) glb = more(glb);
    step = "adding it";
    const id = await ModelLibrary.add({ name, glb, source: "file", thumb: "", info: { triangles: 1, points: 0, size: [1, 1, 1] }, metresPerUnit });
    step = "listing it";
    await ModelsPage.refresh();
    step = "added";
    return id;
  };`;

async function checkModels() {
  const p = await open("models.html");
  const out = {};
  await p.js(`(async () => { ${ADD} ${BALLS}
    window.balls = await addModel("Balls", group);
    await ModelsPage.open(balls);
    step = "to the glasses";
    FakeGlasses.plug({ productId: 0x1019 });
    $("glassesBtn").click();
    await until(() => Glasses.state().live, 5000);
    step = "there";
    GlassesView.say("");
    await sleep(500);
    return true;
  })()`);
  const st = () => p.js("GlassesView.state()");
  out.state = await st();
  // (as shares of the picture's height: something straight ahead, once the head is turned so far)
  const T = 2 * Math.tan((21.86 / 2) * D);
  const { back, dist, first } = await p.js(`(() => { const c = ModelsPage.view.camera, t = ModelsPage.view.controls.target, dist = c.position.distanceTo(t); return { dist, back: Math.tan((c.fov * Math.PI) / 360) / Math.tan((Glasses.vfov() * Math.PI) / 360), first: c.position.toArray() }; })()`);
  const Z = dist * back;
  let s = await p.look("models-ahead");
  out.ahead = { green: s.find(GREEN), red: s.find(RED), blue: s.find(BLUE), cyan: s.find(CYAN) };
  check("A model in the glasses: over the whole window, straight ahead, as big as in the page, through the glasses' own angle of view (VITURE Pro)",
    out.state.open && out.state.kind === "scene" && out.state.mode === "room" && !out.state.two && near(out.ahead.green.x, 0, 0.004) && near(out.ahead.green.y, 0, 0.004) &&
      near(out.ahead.cyan.x, 0.4 / Z / T, 0.006) && near(out.ahead.red.y, 0.25 / (Z - 0.5) / T, 0.006) && near(out.ahead.blue.y, -0.25 / (Z + 0.5) / T, 0.006), out);
  // The head turned left, then looking up, then tilted: the model stays where it is in the room.
  const turned = async (to, name) => {
    await p.js(`FakeGlasses.turn(${JSON.stringify(to)}, 150).then(() => sleep(400))`);
    const r = await p.look(name);
    await p.js("lookAhead()");
    return r;
  };
  await p.js("lookAhead()");
  out.left = (await turned({ yaw: 6 }, "models-left")).find(GREEN);
  out.up = (await turned({ pitch: 4 }, "models-up")).find(GREEN);
  s = await turned({ roll: 20 }, "models-tilted");
  out.tilted = { green: s.find(GREEN), cyan: s.find(CYAN) };
  check("The head turned left, the model goes right by as much; looking up, it goes down; the head tilted left, it turns right: it stays in the room",
    near(out.left.x, Math.tan(6 * D) / T, 0.008) && near(out.left.y, 0, 0.008) && near(out.up.y, -Math.tan(4 * D) / T, 0.008) && near(out.up.x, 0, 0.008) && near(out.tilted.green.x, 0, 0.008) &&
      near(out.tilted.cyan.x, out.ahead.cyan.x * Math.cos(20 * D), 0.01) && near(out.tilted.cyan.y, -out.ahead.cyan.x * Math.sin(20 * D), 0.01), out);
  // The glasses' 3D mode: their screen twice as wide.
  await p.size(1920, 540);
  s = await p.look("models-3d");
  const eyes = { green: s.eyes(GREEN), red: s.eyes(RED), blue: s.eyes(BLUE) };
  out.wide = await st();
  out.eyes = eyes;
  const apart = (k) => eyes[k][0].x - eyes[k][1].x, a = 0.03 * Z;
  const should = (z) => (a * (1 / z - 1 / Z)) / T;
  check("In the glasses' 3D mode, by itself: a picture for each eye, the middle where the glasses' screen seems to be, what's nearer out of it and what's further in it, by as much as eyes so far apart see",
    out.wide.two && near(out.wide.eyeW, 960, 2) && near(apart("green"), 0, 0.003) && near(apart("red"), should(Z - 0.5), 0.0035) && near(apart("blue"), should(Z + 0.5), 0.0035) && apart("red") > 0.004 && apart("blue") < -0.003, { ...out, should: [should(Z - 0.5), should(Z + 0.5)], got: [apart("red"), apart("blue")] });
  out.bars = await p.js(`(async () => {
    const root = document.querySelector(".gv");
    root.dispatchEvent(new PointerEvent("pointermove", { clientX: 1200, clientY: 300, bubbles: true }));
    await sleep(400);
    const eyes = [...document.querySelectorAll(".gv-eye")], text = (e) => [...e.querySelectorAll("button:not([hidden])")].map((b) => b.textContent).join("|");
    return { same: text(eyes[0]) === text(eyes[1]), text: text(eyes[0]), shown: getComputedStyle(eyes[1].querySelector(".gv-bar")).opacity, dots: eyes.map((e) => Math.round(e.querySelector(".gv-dot").getBoundingClientRect().left % 960)), cursor: getComputedStyle(root).cursor };
  })()`);
  await p.look("models-3d-buttons");
  check("...with the buttons and the pointer in both eyes", out.bars.same && /Depth 1×/.test(out.bars.text) && Number(out.bars.shown) > 0.5 && Math.abs(out.bars.dots[0] - out.bars.dots[1]) <= 1 && near(out.bars.dots[0], 240, 12) && out.bars.cursor === "none", out.bars);
  // A screen of the usual shape in 3D: each eye's picture half as wide.
  await p.size(1024, 576);
  await p.js(`GlassesView.say(""); GlassesView.run("real"); sleep(300)`);
  s = await p.look("models-3d-squeezed");
  out.squeezed = { state: await st(), left: s.eyes(GREEN)[0], right: s.eyes(GREEN)[1] };
  await p.js(`GlassesView.run("real"); sleep(300)`);
  s = await p.look();
  out.flat = { state: await st(), green: s.find(GREEN) };
  await p.js(`GlassesView.run("real"); sleep(300)`);
  check("3D: on, on a screen of the usual shape: the two pictures side by side, each half as wide; off: one",
    out.squeezed.state.two && near(out.squeezed.left.n / out.flat.green.n, 0.5, 0.06) && near(out.squeezed.left.x, 0, 0.01) && near(out.squeezed.right.x, 0, 0.01) && !out.flat.state.two && near(out.flat.green.x, 0, 0.005), out);
  // It turns with the head: from the left, its near side goes the other way.
  await p.js(`GlassesView.run("mode"); lookAhead().then(() => { GlassesView.say(""); return sleep(300); })`);
  s = await turned({ yaw: 15 }, "models-turns");
  out.turns = { mode: (await st()).mode, green: s.find(GREEN), red: s.find(RED), blue: s.find(BLUE) };
  check("Turns with your head: it stays ahead and is seen from its other side",
    out.turns.mode === "turn" && near(out.turns.green.x, 0, 0.006) && out.turns.red.x < -0.03 && out.turns.blue.x > 0.03, out.turns);
  // The arrow keys and the wheel's buttons, by hand; and what a page's own keys do goes on to it.
  out.hand = await p.js(`(async () => {
    GlassesView.run("mode"), GlassesView.run("mode"), GlassesView.run("mode"); // (to the room again)
    const cam = ModelsPage.view.camera, was = cam.position.clone(), press = (key) => dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    let page = 0;
    const heard = (e) => page++;
    document.addEventListener("keydown", heard);
    const target = ModelsPage.view.controls.target;
    press("ArrowLeft");
    const turned = cam.position.clone().sub(target).setY(0).angleTo(was.clone().sub(target).setY(0)), len = cam.position.distanceTo(target);
    press("ArrowRight");
    press("+");
    const nearer = cam.position.distanceTo(target) / len;
    press("-");
    const ours = page;
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
    document.removeEventListener("keydown", heard);
    press("Tab");
    const reached = document.activeElement.dataset.gv;
    document.activeElement.blur();
    return { mode: GlassesView.state().mode, turned: (turned * 180) / Math.PI, nearer, ours, through: page - ours, reached };
  })()`);
  check("By hand: the arrow keys turn it, + and − zoom, Tab goes to its own buttons, any other key goes on to the page",
    out.hand.mode === "room" && near(out.hand.turned, 9, 0.5) && near(out.hand.nearer, 1 / 1.2, 0.01) && out.hand.ours === 0 && out.hand.through === 1 && out.hand.reached === "centre", out.hand);
  // Its next model; then left: the page as it was.
  out.next = await p.js(`(async () => { ${BALLS}
    group.children[0].material.color.set(0xff00ff);
    await addModel("Other balls", group);
    const was = ModelsPage.openId;
    dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true }));
    await until(() => ModelsPage.openId !== was && document.querySelector(".gv-say").textContent === "Other balls", 5000);
    await sleep(300);
    return { said: document.querySelector(".gv-say").textContent, open: GlassesView.isOpen(), changed: ModelsPage.openId !== was };
  })()`);
  s = await p.look("models-next");
  out.next.purple = s.find([255, 0, 255]).n;
  out.left2 = await p.js(`(async () => {
    dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await sleep(600);
    const c = document.querySelector("#view canvas"), v = $("view");
    const closed = { open: GlassesView.isOpen(), gone: !document.querySelector(".gv"), size: c && [c.clientWidth, c.clientHeight].join() === [v.clientWidth, v.clientHeight].join(), history: history.state, off: !FakeGlasses.on, scissor: ModelsPage.view.renderer.getScissorTest(), sky: ModelsPage.view.scene.background.getHexString() };
    // Closed and opened at once: stays open; Back leaves it, not the page.
    $("glassesBtn").click();
    await sleep(200);
    GlassesView.close();
    $("glassesBtn").click();
    await sleep(700);
    const again = GlassesView.isOpen() && !!(history.state && history.state.glasses);
    history.back();
    await sleep(500);
    return { closed, again, back: !GlassesView.isOpen() && location.pathname === "/models.html" && !history.state, wrong };
  })()`);
  await p.look("models-page");
  const c = out.left2.closed;
  check("N: the library's next model; Esc: the page as it was, the glasses' readings off; opened again at once it stays, and Back leaves it alone",
    out.next.open && out.next.changed && out.next.said === "Other balls" && out.next.purple > 200 && !c.open && c.gone && c.size && !c.history && c.off && !c.scissor && c.sky === "14161b" && out.left2.again && out.left2.back && !out.left2.wrong.length, { next: out.next, left: out.left2 });
  p.close();
}

// A room at its real size, stood in: a wall of another colour each way.
async function checkRoom() {
  const p = await open("models.html");
  const WALLS = { ahead: RED, left: GREEN, right: BLUE, behind: [255, 255, 0] };
  await p.js(`(async () => { ${ADD}
    const room = new THREE.Group();
    for (const [color, x, z, w, d] of [[0xff0000, 0, -2, 4, 0.05], [0x00ff00, -2, 0, 0.05, 4], [0x0000ff, 2, 0, 0.05, 4], [0xffff00, 0, 2, 4, 0.05]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 2.4, d), new THREE.MeshBasicMaterial({ color }));
      m.position.set(x, 1.2, z);
      room.add(m);
    }
    const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.05, 4), new THREE.MeshBasicMaterial({ color: 0x808080 }));
    room.add(floor);
    await ModelsPage.open(await addModel("Room", room, 1));
    FakeGlasses.plug({ productId: 0x1101 });
    $("glassesBtn").click();
    await until(() => Glasses.state().live, 5000);
    GlassesView.run("mode"), GlassesView.run("mode");
    GlassesView.say("");
    await sleep(500);
    return true;
  })()`);
  const out = { state: await p.js("GlassesView.state()"), seen: {} };
  const first = (Math.atan2(0.55, 1) * 180) / Math.PI; // (the page's camera looks from the right: straight on is this much further right)
  for (const [k, yaw] of [["ahead", -first], ["left", 90 - first], ["behind", 180 - first], ["right", -90 - first]]) {
    await p.js(`FakeGlasses.turn({ yaw: ${yaw} }, 200).then(() => sleep(400))`);
    const s = await p.look(`room-${k}`);
    out.seen[k] = s.at(0.5, 0.5);
  }
  await p.js(`FakeGlasses.turn({ yaw: ${-first} }, 200).then(() => sleep(400))`);
  out.steps = await p.js(`(async () => {
    const at = () => GlassesView.state().inside.at;
    const a = at();
    GlassesView.run("in"), GlassesView.run("in");
    const b = at();
    for (let i = 0; i < 9; i++) GlassesView.run("in");
    const c = at();
    GlassesView.run("out"), GlassesView.run("out");
    return { a, b, c, d: at(), metre: GlassesView.state().inside.metre, wrong };
  })()`);
  // (another model isn't stood in until that's chosen for it: a cup; stood in, it's as if it was a room)
  // (what the head does chosen, that way is ahead: the head as it was at first)
  out.cup = await p.js(`(async () => { ${ADD}
    await FakeGlasses.turn({ yaw: 0 }, 200);
    await sleep(400);
    const cup = new THREE.Group();
    cup.add(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.08), new THREE.MeshBasicMaterial({ color: 0x00ffff })));
    const id = await addModel("Cup", cup, 1);
    await ModelsPage.open(id);
    const one = GlassesView.state().mode;
    GlassesView.run("mode"), GlassesView.run("mode");
    await sleep(300);
    const two = GlassesView.state();
    await ModelsPage.open(document.querySelector('.model:not([data-id="' + id + '"])').dataset.id);
    await sleep(300);
    return { one, two: two.mode, metre: two.inside.metre, three: GlassesView.state().mode, wrong };
  })()`);
  // (the corner ahead on the left, 2 m each way from the middle, looked at: red up to it from the right)
  await p.size(1920, 540);
  const [cx, cz] = [2, 2], away = Math.hypot(cx, cz);
  await p.js(`FakeGlasses.turn({ yaw: ${Math.atan2(cx, cz) / D - first} }, 200).then(() => sleep(500))`);
  out.corner = (await p.look("room-3d")).eyes(RED).map((e) => e.x);
  out.should = (0.063 * (1 / away - 1 / 3)) / (2 * Math.tan((28.99 / 2) * D)) / 2; // (half of how far apart the two see it: red's middle)
  p.close();
  const same = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 45);
  check("You're inside it: a room at its real size, stood in at eye height, a wall each way the head turns",
    out.state.mode === "inside" && Object.entries(WALLS).every(([k, rgb]) => same(out.seen[k], rgb)) && near(out.steps.a[1], 1.56, 0.06) && out.steps.metre === 1, out);
  check("Another model is seen from outside until you choose to be inside that one, and the room as you left it; a cup, stood in, is as big as a room",
    out.cup.one === "room" && out.cup.two === "inside" && near(out.cup.metre, 0.1 / 2.4, 0.002) && out.cup.three === "inside" && !out.cup.wrong.length, out.cup);
  check("...+ steps the way you look (40 cm each), and not through its walls; in real 3D, as far apart as eyes are",
    near(out.steps.a[2] - out.steps.b[2], 0.8, 0.03) && near(out.steps.c[2], -2.025, 0.03) && near(out.steps.b[0], out.steps.a[0], 0.05) && near(out.corner[0] - out.corner[1], out.should, 0.003) && !out.steps.wrong.length, out);
}

// Gaussian splats: each eye's picture right (what's in front hides what's behind), from both sides, sorted once for both.
async function checkSplats() {
  const p = await open("models.html");
  await p.js(`(async () => { ${ADD}
    const n = 800, s = { n, pos: new Float32Array(3 * n), scale: new Float32Array(3 * n).fill(0.02), rot: new Float32Array(4 * n), rgba: new Uint8Array(4 * n) };
    for (let i = 0; i < n; i++) {
      // (two walls of them, 20 x 20: red in front, blue 40 cm behind)
      const back = i >= 400, k = i % 400;
      s.pos.set([(k % 20) * 0.02 - 0.19, Math.floor(k / 20) * 0.02 - 0.19, back ? -0.2 : 0.2], 3 * i);
      s.rot[4 * i + 3] = 1;
      s.rgba.set(back ? [0, 0, 255, 255] : [255, 0, 0, 255], 4 * i);
    }
    const mesh = new THREE.Group();
    mesh.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshBasicMaterial({ color: 0x00ff00 })));
    ModelSplat.look("splats");
    await ModelsPage.open(await addModel("Splats", mesh, null, (glb) => ModelSplat.attach(glb, s)));
    step = "opened";
    const { camera, controls } = ModelsPage.view, dist = camera.position.distanceTo(controls.target);
    camera.position.copy(controls.target).add(new THREE.Vector3(0, 0, dist));
    camera.lookAt(controls.target);
    controls.update();
    $("glassesBtn").click();
    step = "clicked";
    await sleep(1500);
    step = "there";
    GlassesView.say("");
    return ModelSplat.has(ModelsPage.view.object);
  })()`);
  await p.size(1920, 540);
  await p.js("sleep(600)");
  const out = {};
  let s = await p.look("splats-front");
  out.front = [s.at(0.25, 0.5), s.at(0.75, 0.5)];
  out.rate = await p.js(`(async () => {
    // (how often they're sorted: the texture or attribute of their order written)
    const r = ModelsPage.view.renderer, T = THREE, was = r.render;
    let renders = 0;
    r.render = function (...a) { renders++; return was.apply(this, a); };
    await sleep(1000);
    r.render = was;
    const { camera, controls } = ModelsPage.view, off = camera.position.clone().sub(controls.target);
    camera.position.copy(controls.target).sub(off);
    camera.lookAt(controls.target);
    await sleep(700);
    return { renders, wrong };
  })()`);
  s = await p.look("splats-behind");
  out.behind = [s.at(0.25, 0.5), s.at(0.75, 0.5)];
  p.close();
  const red = (c) => c[0] > 150 && c[2] < 80, blue = (c) => c[2] > 150 && c[0] < 80;
  check("Gaussian splats in real 3D: right in both eyes, the near ones in front, from the front and from behind", out.front.every(red) && out.behind.every(blue) && out.rate.renders >= 20 && !out.rate.wrong.length, out);
}

// Where there's no WebGL (drawn on the processor): one picture for both eyes, turned with the head.
async function checkNoWebgl() {
  const p = await open("models.html", { web: { ...OWN_PAGE, webgl: false } });
  const out = await p.js(`(async () => { ${ADD} ${BALLS}
    await ModelsPage.open(await addModel("Balls", group));
    FakeGlasses.plug({ productId: 0x1019 });
    $("glassesBtn").click();
    await until(() => Glasses.state().live, 5000);
    GlassesView.say("");
    await sleep(500);
    return { soft: !!ModelsPage.view.renderer.isSoft, wrong };
  })()`);
  await p.size(1920, 540);
  await p.js("lookAhead().then(() => sleep(500))");
  let s = await p.look("no-webgl-3d");
  out.eyes = s.eyes(GREEN);
  await p.js("FakeGlasses.turn({ yaw: 6 }, 150).then(() => sleep(900))");
  s = await p.look();
  out.turned = s.eyes(GREEN);
  out.closed = await p.js(`(async () => { GlassesView.close(); await sleep(500); return { page: !!document.querySelector("#view canvas"), wrong }; })()`);
  p.close();
  check("Without WebGL: the same picture for both eyes, turned with the head",
    out.soft && out.eyes.every((e) => near(e.x, 0, 0.01) && e.n > 50) && out.turned.every((e) => near(e.x, Math.tan(6 * D) / (2 * Math.tan(10.93 * D)), 0.02)) && out.closed.page && !out.closed.wrong.length, out);
}

// ---------- the Recording Converter ----------
// A video whose left half is red and its right one blue, a green square in its middle, its pictures numbered in eight
// black and white squares. (tall: on its end)
function testVideo(tall = false) {
  const { spawnSync } = require("child_process");
  const file = path.join(os.tmpdir(), `glasses-check-video-${tall ? "tall-" : ""}v1.mp4`);
  if (!fs.existsSync(file)) {
    const bits = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => `drawbox=x=${40 + 30 * k}:y=300:w=30:h=30:t=fill:color=white:enable='eq(mod(floor(n/${2 ** k})\\,2)\\,1)'`).join(",");
    const r = spawnSync(require("ffmpeg-static"), ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0xff0000:s=320x360:r=30:d=8", "-f", "lavfi", "-i", "color=c=0x0000ff:s=320x360:r=30:d=8",
      "-filter_complex", `[0][1]hstack,drawbox=x=40:y=300:w=240:h=30:t=fill:color=black,${bits},drawbox=x=300:y=160:w=40:h=40:t=fill:color=0x00ff00${tall ? ",transpose=1" : ""}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", `${file}.part.mp4`], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`The test video couldn't be made: ${r.stderr}`);
    fs.renameSync(`${file}.part.mp4`, file);
  }
  return fs.readFileSync(file).toString("base64");
}

async function checkVideo() {
  const p = await open("viewer.html");
  const out = {};
  await p.js(`(async () => {
    const f = new File([Uint8Array.from(atob("${testVideo()}"), (c) => c.charCodeAt(0))], "test.mp4", { type: "video/mp4" });
    step = "opening it";
    RecordingViewer.openVideo(f);
    await until(() => $("videoPreview") && $("videoPreview").videoWidth, 25000);
    $("videoPreview").muted = true;
    step = "plugged in";
    FakeGlasses.plug({ productId: 0x1019 });
    $("videoGlasses").click();
    step = "clicked";
    const live = await until(() => Glasses.state().live, 5000);
    step = ["live", live, Glasses.state(), FakeGlasses.on, FakeGlasses.said.length, GlassesView.isOpen()];
    await lookAhead();
    GlassesView.say("");
    await sleep(400);
    return true;
  })()`);
  const T = 2 * Math.tan((21.86 / 2) * D);
  out.state = await p.js("GlassesView.state()");
  let s = await p.look("video");
  out.ahead = { green: s.find(GREEN, 0, 1, 70), red: s.find(RED, 0, 1, 70), blue: s.find(BLUE, 0, 1, 70) };
  await p.js("FakeGlasses.turn({ yaw: 6, pitch: 0 }, 150).then(() => sleep(400))");
  s = await p.look("video-left");
  out.left = s.find(GREEN, 0, 1, 70);
  await p.js("FakeGlasses.turn({ yaw: 0, pitch: -4 }, 150).then(() => sleep(400))");
  out.down = (await p.look()).find(GREEN, 0, 1, 70);
  check("A video in the glasses: a screen that stays where it is in the room as the head turns",
    out.state.kind === "picture" && near(out.ahead.green.x, 0, 0.005) && near(out.ahead.green.y, 0, 0.005) && out.ahead.red.x < -0.2 && out.ahead.blue.x > 0.2 && near(out.left.x, Math.tan(6 * D) / T, 0.012) && near(out.down.y, Math.tan(4 * D) / T, 0.012), out);
  // Turned right away from it: it comes along, its edge in sight.
  await p.js("FakeGlasses.turn({ yaw: 80, pitch: 0 }, 400).then(() => sleep(500))");
  out.away = { at: (await p.js("GlassesView.state().at")).yaw / D, red: (await p.look("video-away")).find(RED, 0, 1, 70) };
  await p.js(`GlassesView.run("centre"); sleep(400)`);
  out.centred = (await p.look()).find(GREEN, 0, 1, 70);
  await p.js(`GlassesView.run("mode"); FakeGlasses.turn({ yaw: 0 }, 200).then(() => { GlassesView.say(""); return sleep(400); })`);
  out.fixed = { mode: await p.js("GlassesView.state().mode"), green: (await p.look()).find(GREEN, 0, 1, 70) };
  await p.js(`GlassesView.run("mode"); GlassesView.say(""); lookAhead()`);
  check("...turned away from, it follows, its edge kept in sight; Centre brings it ahead; or it stays in view",
    out.away.at > 40 && out.away.at < 75 && out.away.red.n > 2000 && out.away.red.x > 0.2 && near(out.centred.x, 0, 0.006) && out.fixed.mode === "fixed" && near(out.fixed.green.x, 0, 0.006), out);
  // Real 3D: both eyes the same moment of it, at its own rate; its two halves one for each eye.
  await p.size(1920, 540);
  out.play = await p.js(`(async () => {
    const v = $("videoPreview"), press = (key) => dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    press("p");
    await until(() => !v.paused, 3000);
    await sleep(400);
    const P = CanvasRenderingContext2D.prototype, was = P.drawImage;
    let taken = 0;
    P.drawImage = function (...a) { if (a[0] === v) taken++; return was.apply(this, a); };
    const t0 = performance.now();
    await sleep(2000);
    const rate = taken / ((performance.now() - t0) / 1000);
    P.drawImage = was;
    const read = (c) => { const d = c.getContext("2d").getImageData(0, 315, 280, 1).data; let n = 0; for (let k = 0; k < 8; k++) if (d[4 * (55 + 30 * k)] > 128) n |= 1 << k; return n; };
    const [L, R] = document.querySelectorAll(".gv-pic"), seen = new Set();
    let differ = 0;
    for (let i = 0; i < 40; i++) {
      await new Promise(requestAnimationFrame);
      const a = read(L), b = read(R);
      seen.add(a);
      if (a !== b) differ++;
    }
    const at = v.currentTime;
    press(",");
    const back = v.currentTime;
    press("p");
    await sleep(200);
    return { rate, differ, seen: seen.size, paused: v.paused, at, back, two: GlassesView.state().two };
  })()`);
  s = await p.look("video-3d");
  out.same = s.eyes(GREEN, 70);
  await p.js(`GlassesView.run("halves"); sleep(400)`);
  s = await p.look("video-halves");
  out.halves = { left: [s.eyes(RED, 70)[0].n, s.eyes(BLUE, 70)[0].n], right: [s.eyes(RED, 70)[1].n, s.eyes(BLUE, 70)[1].n], state: (await p.js("GlassesView.state()")).halves };
  check("A video in real 3D: both eyes the same moment of it, as often as it has a new picture (30 a second); P pauses, the comma goes back",
    out.play.two && out.play.differ === 0 && out.play.rate > 24 && out.play.rate < 36 && out.play.seen > 3 && out.play.paused && out.play.back < Math.max(0.1, out.play.at - 1.5) && near(out.same[0].x, 0, 0.006) && near(out.same[1].x, 0, 0.006), out);
  check("...its two halves one for each eye (a 3D video): the left one all red, the right one all blue", out.halves.state && out.halves.left[0] > 20000 && out.halves.left[1] === 0 && out.halves.right[1] > 20000 && out.halves.right[0] === 0, out.halves);
  out.closed = await p.js(`(async () => { GlassesView.close(); await sleep(400); return { video: !!$("videoPreview").isConnected, wrong }; })()`);
  // A take in 3D, played there.
  out.take = await p.js(`(async () => {
    const X = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],[0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    const frames = [], path = [];
    for (let i = 0; i < 90; i++) {
      frames.push({ t: i / 30, joints: X.map(([x, y]) => ({ position: [x, y, 0], orientation: [0, 0, 0, 1] })) });
      path.push([i / 30, 0.3 + i / 300, 0.6, 0]);
    }
    const data = { format: "hand-tracker-motion", recorded_at: "2026-12-24T10:00:00Z", metadata: {}, hands: [{ handedness: "Right", frame_rate: 30, frames, trajectories: { end_effector: path }, task_segments: [] }] };
    RecordingViewer.openAny(new File([JSON.stringify(data)], "take.json", { type: "application/json" }));
    const b = await until(() => $("take3dGlasses") && !$("take3dGlasses").hidden && $("take3dGlasses"), 8000);
    if (!b) return { button: false };
    await sleep(600);
    b.click();
    await until(() => Glasses.state().live, 5000);
    GlassesView.say("");
    dispatchEvent(new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true }));
    await sleep(700);
    return { button: true, kind: GlassesView.state().kind, two: GlassesView.state().two, playing: /Pause/.test($("playBtn").textContent), label: document.querySelector("[data-gv=extra0]").textContent };
  })()`);
  s = await p.look("take-3d");
  let lit = [0, 0];
  for (let y = 0.05; y < 0.95; y += 0.01) for (let x = 0.005; x < 0.5; x += 0.005) [0, 1].forEach((i) => (lit[i] += Math.max(...s.at(x + i / 2, y)) > 60 ? 1 : 0));
  out.take.lit = lit;
  out.take.end = await p.js(`(async () => { GlassesView.close(); await sleep(400); return { back: !!document.querySelector("#take3d canvas"), wrong }; })()`);
  p.close();
  check("A take in 3D in the glasses, a picture for each eye, played and paused from there",
    out.take.button && out.take.kind === "scene" && out.take.two && out.take.playing && /Pause/.test(out.take.label) && lit[0] > 60 && lit[1] > 60 && out.take.end.back && !out.take.end.wrong.length && !out.closed.wrong.length, out.take);
}

// ---------- Hand Tracker ----------
async function checkTracker(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const out = await js(`(async () => { ${HELP} ${FAKE}
    await until(() => window.HandTracker && $("cameraSelect") && $("cameraSelect").options.length, 15000);
    const out = { buttons: [!$("glassesView").hidden, !$("glasses3d").hidden] };
    out.desktop = { screens: await desktop.glasses.screens(), hid: Array.isArray(await navigator.hid.getDevices()) };
    // The glasses' camera by its name in the lists, and never mirrored.
    const M = navigator.mediaDevices, was = { list: M.enumerateDevices, get: M.getUserMedia };
    M.enumerateDevices = async () => [{ kind: "videoinput", deviceId: "glasses", label: "USB Camera (0c45:636b)", groupId: "" }, { kind: "videoinput", deviceId: "other", label: "Integrated Webcam (0c45:6730)", groupId: "" }];
    out.names = (await HandTracker.listCameras()).map((c) => c.label);
    M.enumerateDevices = was.list;
    return out;
  })()`);
  check("Hand Tracker has its Glasses buttons (its picture and its live 3D); the app tells its pages the screens here, and lets them ask for the glasses",
    out.buttons.every(Boolean) && out.desktop.screens.length >= 1 && out.desktop.screens.filter((s) => s.current).length === 1 && out.desktop.screens.every((s) => s.w > 0 && s.h > 0 && typeof s.id === "number") && out.desktop.hid, out);
  check("The glasses' camera has a name of its own in the lists of cameras; the others keep theirs", out.names.join("|") === "VITURE glasses' camera|Integrated Webcam (0c45:6730)", out.names);
  Object.assign(out, await js(`(async () => {
    const out = {};
    const running = async () => { await until(() => HandTracker.getCamera() && HandTracker.getCamera().width > 0 && $("stageMessage").hidden, 25000); await sleep(600); };
    await running();
    out.selfie = [HandTracker.getCamera().facing, HandTracker.isMirrored()];
    // (its test camera, named as the glasses')
    const M = navigator.mediaDevices, get = M.getUserMedia;
    M.getUserMedia = async (c) => { const s = await get.call(M, c); for (const t of s.getVideoTracks()) Object.defineProperty(t, "label", { value: "USB Camera (0c45:636b)", configurable: true }); return s; };
    $("cameraSelect").dispatchEvent(new Event("change"));
    await until(() => HandTracker.getCamera() && HandTracker.getCamera().facing === "environment", 15000);
    await running();
    out.theirs = [HandTracker.getCamera().facing, HandTracker.isMirrored()];
    M.getUserMedia = get;
    // The main picture in the glasses, as it's shown here.
    FakeGlasses.plug({ productId: 0x1019 });
    $("glassesView").click();
    await until(() => Glasses.state().live, 5000);
    await sleep(500);
    const pic = document.querySelector(".gv-pic"), shot = (c) => { const s = Object.assign(document.createElement("canvas"), { width: 64, height: 36 }), g = s.getContext("2d"); g.drawImage(c, 0, 0, 64, 36); return g.getImageData(0, 0, 64, 36).data; };
    const alike = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]); return sum / a.length; };
    out.main = { size: [pic.width, pic.height].join("x"), stage: [$("stage").width, $("stage").height].join("x"), off: alike(shot(pic), shot($("stage"))), buttons: GlassesView.state().buttons };
    GlassesView.close();
    await sleep(400);
    // The live 3D view, a hand in it.
    Hand3D.setOptions({ spin: "off" });
    const X = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],[0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    const landmarks = X.map(([x, y]) => ({ x: 0.5 + x, y: 0.7 + y, z: 0 }));
    const hand = [{ handedness: "Right", landmarks, worldLandmarks: null, distance: null, features: { worldPosition: { x: 0.5, y: 0.7, z: 0 }, fingerCurls: { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 } }, orientation: { palm: { x: 0, y: 0, z: 0, w: 1 } } }];
    window.showHand = setInterval(() => Hand3D.update(hand), 30);
    $("glasses3d").click();
    await until(() => Glasses.state().live, 5000);
    GlassesView.say("");
    await sleep(700);
    out.live = GlassesView.state();
    return out;
  })()`));
  const at = win.getContentSize();
  win.setContentSize(1920, 540);
  await sleep(700);
  const img = await picture(win);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, "live-3d.png"), img.toPNG());
  const { width, height } = img.getSize(), b = img.toBitmap(), lit = [0, 0];
  for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4) if (Math.max(b[(y * width + x) * 4], b[(y * width + x) * 4 + 1], b[(y * width + x) * 4 + 2]) > 90) lit[x < width / 2 ? 0 : 1]++;
  win.setContentSize(...at);
  Object.assign(out, await js(`(async () => {
    const out = {};
    clearInterval(window.showHand);
    GlassesView.close();
    await sleep(400);
    out.page = !!document.querySelector("#threeContainer canvas");
    // Several cameras: each in turn, by its name.
    await MultiCamera.start(["oak:SIMULATED-OAK-B", "oak:SIMULATED-OAK-A"]);
    const views = () => MultiCamera.sentryViews().filter((c) => c.canvas() && c.canvas().width > 0);
    await until(() => views().length === 2, 30000);
    await sleep(800);
    $("glassesView").click();
    await sleep(900);
    const said = () => document.querySelector(".gv-say").textContent, press = (key) => dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    out.several = { names: views().map((c) => c.name), next: GlassesView.state().buttons.includes("extra0") };
    press("n");
    await sleep(300);
    out.several.first = said();
    press("n");
    await sleep(300);
    out.several.second = said();
    out.several.size = [document.querySelector(".gv-pic").width > 100];
    GlassesView.close();
    MultiCamera.close();
    out.wrong = wrong;
    return out;
  })()`));
  check("The glasses' camera isn't mirrored (it looks where you do); a webcam is, as before", out.selfie[1] === true && out.theirs[0] === "environment" && out.theirs[1] === false, out);
  check("Hand Tracker's picture in the glasses, as it's shown here (its hands drawn on it)", out.main.size === out.main.stage && out.main.off < 12 && !out.main.buttons.includes("extra0") && out.main.buttons.includes("learn"), out.main);
  check("The live 3D hands in the glasses, one picture for each eye in their 3D mode", out.live.open && out.live.kind === "scene" && lit[0] > 60 && lit[1] > 60 && Math.abs(lit[0] - lit[1]) < 0.4 * lit[0] && out.page, { live: out.live, lit, page: out.page });
  check("Several cameras in the glasses: the next one with N, said by its name",
    out.several.next && out.several.names.length === 2 && out.several.first && out.several.second && out.several.first !== out.several.second && [out.several.first, out.several.second].every((n) => out.several.names.includes(n)) && out.several.size[0] && !out.wrong.length, { ...out.several, wrong: out.wrong });
}

// ---------- the window moved to the glasses' screen and back (electron/glasses.js) ----------
async function checkWindow() {
  // (a second screen, the glasses', made up beside this computer's own: a piece of it)
  const real = screen.getPrimaryDisplay(), own = { getAllDisplays: screen.getAllDisplays, getDisplayMatching: screen.getDisplayMatching };
  const area = real.workArea, theirs = { x: area.x + 40, y: area.y + 40, width: 800, height: 450 };
  const laptop = { ...real, id: 1, label: "Built-in", internal: true }, glasses = { ...real, id: 2, label: "VITURE", internal: false, bounds: theirs, workArea: theirs, size: { width: 1920, height: 1080 } };
  const p = await open("viewer.html", { w: 700, h: 600, real: true });
  p.win.setBounds({ x: area.x + area.width - 760, y: area.y + area.height - 660, width: 700, height: 600 });
  const was = p.win.getBounds();
  screen.getAllDisplays = () => [laptop, glasses];
  // (a window over the whole of this computer's screen isn't on that piece of it)
  screen.getDisplayMatching = (b) => (b.width < real.bounds.width && b.x + b.width / 2 <= theirs.x + theirs.width && b.y + b.height / 2 <= theirs.y + theirs.height ? glasses : laptop);
  const out = {};
  try {
    out.screens = await p.js("desktop.glasses.screens()");
    out.nowhere = await p.js("desktop.glasses.show(77)");
    p.win.showInactive();
    await p.js(`(() => { const c = Object.assign(document.createElement("canvas"), { width: 64, height: 36 }); window.thePicture = c; GlassesView.open({ title: "Test", picture: () => c }); return true; })()`, true);
    await sleep(1800);
    out.there = { full: await p.js("GlassesView.state().full && innerWidth"), window: p.win.isFullScreen(), many: await p.js(`GlassesView.state().buttons.includes("screen")`) };
    out.moved = p.win.getNormalBounds();
    await p.js("GlassesView.close(); true");
    await sleep(1500);
    out.back = p.win.getBounds();
    out.full = p.win.isFullScreen();
    // The page full screen of its own before (the plant namer's picture, say): there all the same, and back.
    // (a click each: going full screen uses one up)
    await p.js("document.documentElement.requestFullscreen().then(() => sleep(700)).then(() => true)", true);
    const before = p.win.isFullScreen();
    await p.js(`(() => { GlassesView.open({ title: "Test", picture: () => thePicture }); return true; })()`, true);
    await sleep(2200);
    out.fromFull = { before, full: await p.js("GlassesView.state().full"), moved: p.win.getNormalBounds() };
    await p.js("GlassesView.close(); true");
    await sleep(1500);
    out.fromFull.back = p.win.getBounds();
    out.fromFull.after = p.win.isFullScreen();
    out.wrong = await p.js("wrong");
  } finally {
    Object.assign(screen, own);
    p.close();
  }
  const same = (a, b) => ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= 2);
  check("On a computer the view goes to the glasses' screen by itself, full screen, and the window comes back to where it was after (its page full screen before it, too)",
    out.screens.length === 2 && out.screens[0].current && out.screens[1].label === "VITURE" && out.nowhere === false && out.there.full && out.there.window && out.there.many && same(out.moved, theirs) && !out.full && same(out.back, was)
      && out.fromFull.before && out.fromFull.full && same(out.fromFull.moved, theirs) && !out.fromFull.after && same(out.fromFull.back, was) && !out.wrong.length, { ...out, was, theirs });
}

// ---------- Plant & Fungus Namer ----------
async function checkPlants() {
  const p = await open("plant-namer.html");
  const out = await p.js(`(async () => {
    // (the naming stood in for: no model here)
    PlantNamer.name = async () => ({ answer: { level: "species", name: "Eschscholzia californica", common: "California poppy", share: 0.91 }, guesses: [{ name: "Eschscholzia californica", common: "California poppy", share: 0.91 }, { name: "Eschscholzia caespitosa", common: "Tufted poppy", share: 0.05 }], region: [0.25, 0.3, 0.75, 0.7], place: "bay-area" });
    const c = Object.assign(document.createElement("canvas"), { width: 800, height: 600 }), g = c.getContext("2d");
    g.fillStyle = "#ff0000", g.fillRect(0, 0, 400, 600), g.fillStyle = "#0000ff", g.fillRect(400, 0, 400, 600), g.fillStyle = "#00ff00", g.fillRect(370, 270, 60, 60);
    PlantsPage.openFile(new File([await new Promise((r) => c.toBlob(r, "image/png"))], "poppy.png", { type: "image/png" }));
    await until(() => PlantsPage.state().mode === "photo", 8000);
    await until(() => /poppy/.test(($("plantView") || document.body).textContent), 8000);
    const button = !$("plantGlasses").hidden;
    FakeGlasses.plug({ productId: 0x1121 });
    $("plantGlasses").click();
    await until(() => Glasses.state().live, 5000);
    await lookAhead();
    GlassesView.say("");
    await sleep(500);
    return { button, state: GlassesView.state() };
  })()`);
  let s = await p.look("plants");
  out.green = s.find(GREEN, 0, 1, 60);
  out.words = await p.js(`(() => { const c = document.querySelector(".gv-pic"), d = c.getContext("2d").getImageData(0, Math.round(c.height * 0.72), c.width, Math.round(c.height * 0.26)).data; let white = 0, dark = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 230 && d[i + 1] > 230 && d[i + 2] > 230) white++; if (d[i] < 90 && d[i + 1] < 40 && d[i + 2] < 90) dark++; } return { white, dark, size: [c.width, c.height] }; })()`);
  out.closed = await p.js(`(async () => { GlassesView.close(); await sleep(400); return { mode: PlantsPage.state().mode, wrong }; })()`);
  p.close();
  check("The plant namer's picture in the glasses, with what it is and its next guess on it",
    out.button && out.state.open && out.state.kind === "picture" && near(out.green.x, 0, 0.01) && near(out.green.y, 0, 0.01) && out.words.white > 300 && out.words.dark > 3000 && out.closed.mode === "photo" && !out.closed.wrong.length, out);
}

// ---------- Sign Reader ----------
async function checkSigns() {
  // (what's read stood in for: no networks here)
  const p = await open("sign-reader.html", { first: `(() => { let api; Object.defineProperty(window, "SignReader", { get: () => api, set: (v) => {
    const on = v.onRead;
    api = Object.assign(v, { prepare: async () => {}, start: () => {}, onRead: (cb) => ((window.reads = window.reads || []).push(cb), on(cb)) });
  } }); })()` });
  const out = await p.js(`(async () => {
    SignsPage.openFile(new File([Uint8Array.from(atob("${testVideo()}"), (c) => c.charCodeAt(0))], "test.mp4", { type: "video/mp4" }));
    await until(() => SignsPage.state().mode === "video" && HandTracker.file.time() > 0.1);
    const item = (w) => ({ kind: "sign", word: SignWords.LIST.indexOf(w), sure: 0.9, from: 0, to: 1 });
    const tell = (now) => reads.forEach((cb) => cb(now));
    const said = (items, maybe, over) => ({ items: items.map(item), maybe: maybe.map(item), over, words: items.join(" "), sentence: null });
    // (as sign-reader.js tells it: the words, and once they're a whole sentence, the same again with it)
    const read = (items, maybe, sentence = null) => {
      const now = said(items, maybe, !!sentence);
      tell(now);
      if (sentence) tell({ ...now, sentence });
    };
    // (what's written in white on the right half of the picture's foot, where the video itself has none: in 10,000ths of it)
    const white = () => {
      const c = document.querySelector(".gv-pic"), d = c.getContext("2d").getImageData(c.width / 2, Math.round(c.height * 0.72), c.width / 2, Math.floor(c.height * 0.28)).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 230 && d[i + 1] > 230 && d[i + 2] > 230) n++;
      return Math.round((1e4 * n) / (d.length / 4));
    };
    const out = (window.step = { button: !$("signGlasses").hidden });
    FakeGlasses.plug({ productId: 0x1121 });
    $("signGlasses").click();
    await until(() => Glasses.state().live, 5000);
    await lookAhead();
    GlassesView.say("");
    await sleep(500);
    out.state = GlassesView.state();
    out.none = white();
    read(["mom", "store"], ["go"]);
    await sleep(400);
    out.words = white();
    read(["mom", "store", "go"], [], "Mom is going to the store.");
    await sleep(400);
    out.sentence = white();
    // A sentence that's only written as the next one is being signed goes in the list, not over the new words; one that
    // was cleared meanwhile doesn't come back.
    const list = () => [...$("signLog").children].map((li) => li.firstChild.textContent).join("|"), late = said(["mom", "go"], [], true), gone = said(["dad", "go"], [], true);
    tell(late);
    read(["book"], []);
    tell({ ...late, sentence: "Mom is going." });
    out.late = [$("signWords").textContent, $("signSentence").hidden, list()].join();
    tell(gone);
    $("signClear").click();
    tell({ ...gone, sentence: "Dad is going." });
    out.cleared = [$("signSentence").textContent, $("signLogBox").hidden, list()].join();
    return out;
  })()`);
  const s = await p.look("signs");
  out.green = s.find(GREEN, 0, 1, 60);
  Object.assign(out, await p.js(`(async () => {
    const press = async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "p", bubbles: true })); await sleep(400); return $("signPause").textContent; };
    const pause = [await press(), await press()];
    GlassesView.close();
    await sleep(400);
    return { pause, closed: { mode: SignsPage.state().mode, open: GlassesView.isOpen(), wrong } };
  })()`));
  p.close();
  check("Sign Reader's picture in the glasses, with its captions on it: the words as they're read, then the sentence, larger; one written late stays out of the next one's way; paused and played from there",
    out.button && out.state.open && out.state.kind === "picture" && near(out.green.x, 0, 0.01) && near(out.green.y, 0, 0.01) && out.none === 0 && out.words > 40 && out.sentence > out.words * 1.2 &&
      out.late === "book,true,Mom is going to the store.|Mom is going." && out.cleared === "Dad is going.,true," &&
      JSON.stringify(out.pause) === '["▶ Play","❚❚ Pause"]' && out.closed.mode === "video" && !out.closed.open && !out.closed.wrong.length, out);
}

// ---------- a rig's camera (Remote Recording's page) ----------
async function checkRig() {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const { nativeImage } = require("electron");
  const names = { js: "remote-client.js", bt: "bt-link-client.js", screen: "screen-modes.js", zoom: "view-zoom.js", theme: "theme.css", look: "appearance.js", namer: "plant-namer-ui.js", glasses: "glasses.js", "glasses-view": "glasses-view.js" };
  const server = new RemoteRecordServer({ keyStore: null, page: (n) => fs.readFileSync(path.join(ROOT, names[n] || "remote-client.html"), "utf8"), ask: async () => ({ ok: true, message: "" }), host: "rig-test", hotspot: () => null });
  const state = () => server.setState({
    kind: "rig", running: true, recording: false, mode: "freeform", requirement: { ok: true, missing: [], message: "" }, detailsRequired: false, details: { contributor: "", location: "", task: "" },
    cameras: [{ name: "Cam 1", role: "Door", fps: 10 }, { name: "Cam 2", role: "Garden", fps: 10 }], available: { at: 1, scanning: false, note: "", cameras: [] },
  });
  state();
  const { port } = await server.start();
  const flat = ([r, g, b]) => { const w = 320, h = 180, d = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) d.set([b, g, r, 255], i * 4); return nativeImage.createFromBitmap(d, { width: w, height: h }).toJPEG(90); };
  const pictures = [flat([255, 0, 0]), flat([0, 0, 255])];
  const feeding = setInterval(() => {
    state();
    pictures.forEach((jpeg, i) => server.setPreview(i, jpeg));
  }, 120);
  let p = null;
  const out = {};
  try {
    p = await open(`http://127.0.0.1:${port}/#k=${server.key}`, { web: { partition: "check-glasses-rig", backgroundThrottling: false } });
    out.full = await p.js(`(async () => {
      const pic = await until(() => document.querySelector("#cam0 .pic img:not([hidden])") && document.querySelector("#cam0 .pic"));
      if (!pic) return { error: "no picture to tap" };
      pic.click();
      await until(() => $("fullImg").naturalWidth > 0, 8000);
      await sleep(400);
      const button = !$("fullGlasses").hidden;
      $("fullGlasses").click();
      await sleep(900);
      GlassesView.say("");
      await sleep(300);
      return { button, open: GlassesView.isOpen(), kind: GlassesView.state().kind, under: !$("full").hidden, can: Glasses.canTrack() };
    })()`);
    const s = await p.look("rig");
    out.first = s.at(0.5, 0.5);
    out.next = await p.js(`(async () => { dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true })); await sleep(1500); const said = document.querySelector(".gv-say").textContent; GlassesView.say(""); await sleep(300); return { said, name: $("fullName").textContent }; })()`);
    // (its first picture in its own time: this computer may be busy)
    for (let i = 0; i < 25 && !(out.second && out.second[2] > 200); i++) {
      if (i) await sleep(300);
      out.second = (await p.look("rig-next")).at(0.5, 0.5);
    }
    // Back leaves the glasses, then the camera's full screen, each on its own.
    out.back = await p.js(`(async () => { history.back(); await sleep(600); const one = { glasses: GlassesView.isOpen(), full: !$("full").hidden }; history.back(); await sleep(600); return { one, two: !$("full").hidden, wrong }; })()`);
  } finally {
    clearInterval(feeding);
    if (p) p.close();
    server.stop();
  }
  const f = out.full;
  check("A rig's camera, full screen in Remote Recording's page, in the glasses; the next camera with N",
    f.button && f.open && f.kind === "picture" && f.under && out.first[0] > 200 && out.first[2] < 60 && out.next.said === "Garden" && out.next.name === "Garden" && out.second[2] > 200 && out.second[0] < 60, out);
  check("...Back leaves the glasses alone, then that camera", !out.back.one.glasses && out.back.one.full && !out.back.two && !out.back.wrong.length, out.back);
}

// ---------- an Android phone (GlassesPlugin.java stood in for by fake-capacitor.js) ----------
async function checkPhone() {
  const PHONE_APP = { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false };
  const p = await open("viewer.html?fakeapp=converter", { w: 412, h: 860, web: PHONE_APP });
  const out = await p.js(`(async () => {
    const out = (window.step = {}), F = Capacitor.Plugins.Glasses, called = (name) => __fakeCapacitor.calls.filter((c) => c[0] === "glasses." + name);
    const deg = () => { const a = Glasses.math.toAngles(Glasses.pose().q); return ["yaw", "pitch", "roll"].map((k) => Math.round((a[k] * 1800) / Math.PI) / 10); };
    const c = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
    let extra = 0, closed = 0;
    const view = () => GlassesView.open({ title: "Test", picture: () => c, extra: [{ label: () => "Play", key: "p", run: () => extra++ }], onClose: () => closed++ });
    // Glasses with a screen of their own here: the view there, this screen its buttons and a pad.
    window.__glassesScreen = true;
    FakeGlasses.plug({ productId: 0x1131, way: 1 });
    await view();
    await until(() => Glasses.state().live, 5000);
    await sleep(700);
    out.there = { state: GlassesView.state(), show: called("show"), buttons: (called("pad").pop() || [])[1], bars: document.querySelector(".gv").classList.contains("bars"), model: Glasses.state().model.name };
    await lookAhead();
    await FakeGlasses.turn({ yaw: 20, pitch: -5, roll: 3 }, 200);
    await sleep(300);
    out.head = deg();
    await FakeGlasses.turn({ yaw: 0, pitch: 0, roll: 0 }, 200);
    F.emit("press", { id: "in" }), F.emit("pinch", { by: 1.5 }), F.emit("drag", { dx: -30, dy: 0 }), F.emit("press", { id: "extra0" }), F.emit("press", { id: "full" });
    out.pressed = { zoom: GlassesView.state().zoom, yaw: GlassesView.state().at.yaw, extra };
    // Unplugged for a moment, plugged in again: their readings by themselves.
    FakeGlasses.unplug();
    out.gone = Glasses.state().connected;
    FakeGlasses.plug({ productId: 0x1131, way: 1 });
    out.again = !!(await until(() => Glasses.state().live, 5000));
    // Their screen gone for good (or Back): the view closed, the page here again.
    F.emit("back", {});
    await sleep(500);
    out.back = { open: GlassesView.isOpen(), closed, show: called("show").pop(), off: !FakeGlasses.on, shut: called("close").length };
    // No screen of their own (a phone that can't send its picture out, or shows itself there): over this one's.
    window.__glassesScreen = false;
    FakeGlasses.unplug();
    await view();
    out.here = { state: GlassesView.state(), shows: called("show").length, said: document.querySelector(".gv-say").textContent };
    GlassesView.close();
    await sleep(400);
    // On the neckband: nothing of its glasses is asked for; turned by hand (its own software turns the window).
    F.neckband = window.__glassesScreen = true;
    await view();
    out.neckband = { state: GlassesView.state(), said: document.querySelector(".gv-say").textContent, can: Glasses.canTrack() };
    GlassesView.run("mode");
    GlassesView.close();
    await sleep(400);
    out.wrong = wrong;
    return out;
  })()`);
  p.close();
  // A page that was full screen itself before (a rig's camera): the phone's bars stay away after, too.
  const q = await open("plant-namer.html?fakeapp=plants", { w: 412, h: 860, web: PHONE_APP });
  out.bars = await q.js(`(async () => {
    const c = document.createElement("canvas"), asked = () => __fakeCapacitor.calls.filter((x) => x[0] === "screen.fullScreen").map((x) => x[1]);
    const once = async () => (await GlassesView.open({ title: "Test", picture: () => c }), GlassesView.close(), sleep(400));
    await once();
    const from = asked().length, before = asked();
    await ScreenModes.setFull(true);
    await once();
    return { before, after: asked().slice(from), wrong };
  })()`);
  q.close();
  const ids = (out.there.buttons || []).map((b) => b.id);
  check("An Android phone: the view goes to the glasses' own screen, the phone's gets its buttons (not Full screen) and no bar is over the view; head tracking through the app",
    out.there.state.pad && JSON.stringify(out.there.show) === '[["glasses.show",true,"Test"]]' && ["centre", "mode", "real", "in", "out", "extra0", "learn", "leave"].every((id) => ids.includes(id)) && !ids.includes("full") && !ids.includes("screen") &&
      !out.there.bars && out.there.model === "VITURE Luma" && JSON.stringify(out.head) === "[20,-5,3]", out);
  check("...pressed, dragged and pinched there; unplugged and plugged in again, it carries on; their screen gone, the page is the phone's again and the glasses are let go",
    near(out.pressed.zoom, 1.8, 0.01) && out.pressed.yaw > 0.01 && out.pressed.extra === 1 && !out.gone && out.again && !out.back.open && out.back.closed === 1 && out.back.show[1] === false && out.back.off && out.back.shut >= 1, out);
  check("...no screen of their own: over the phone's, full screen, and as it was before after; on the neckband its glasses are left to it, and it says so",
    JSON.stringify(out.bars.before) === "[true,false]" && JSON.stringify(out.bars.after) === "[true,true]" && !out.bars.wrong.length &&
    out.here.state.open && !out.here.state.pad && out.here.shows === 2 && /No VITURE glasses/.test(out.here.said) && out.neckband.state.open && !out.neckband.state.pad && !out.neckband.can && /neckband/.test(out.neckband.said) && !out.wrong.length, out);
}

// ---------- on VITURE's Pro Neckband: the phone apps in its low, wide windows, and on a device without a camera ----------
// (its own camera: check-android.js)
async function checkNeckband() {
  const PHONE_APP = { preload: path.join(__dirname, "fake-capacitor.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false };
  const SIZES = [[960, 540], [853, 480], [640, 360]], out = {};
  // Each app's page, its picture, and what tells of the missing camera (pressed first, where that's what asks for it).
  const PAGES = {
    "Hand Tracker": ["index.html?fakeapp=full&nocamera=1", "#wrap", "#stageMessage"],
    "Hand Mouse": ["hand-mouse.html?fakeapp=mouse&nocamera=1", null, "#phoneStatus", ".choice", "#phoneStart"],
    "Remote Recording": ["remote-recording.html?fakeapp=remote&nocamera=1"],
    "Recording Converter": ["viewer.html?fakeapp=converter&nocamera=1"],
    "3D Models": ["models.html?fakeapp=models&nocamera=1", "#viewWrap"],
    "Plant & Fungus Namer": ["plant-namer.html?fakeapp=plants&nocamera=1", "#plantBox", "#plantStart", "#plantStart [data-plant=camera]"],
    "Sign Reader": ["sign-reader.html?fakeapp=signs&nocamera=1", "#signBox", "#signStart", "#signStart [data-sign=camera]"],
    Cluster: ["cluster.html?fakeapp=full&nocamera=1"],
    "Cluster Call": ["cluster-call.html?fakeapp=full&nocamera=1", ".preview", "#previewOff"],
  };
  await Promise.all(Object.entries(PAGES).map(async ([name, [url, picture, says, ...press]]) => {
    const p = await open(url, { w: 960, h: 540, web: PHONE_APP });
    const o = (out[name] = { wide: [], cut: [] });
    for (const [w, h] of SIZES) {
      await p.size(w, h);
      const r = await p.js(`(() => {
        const e = ${JSON.stringify(picture || "")} && document.querySelector(${JSON.stringify(picture || "body")}), b = e && e.getBoundingClientRect();
        return { wide: document.scrollingElement.scrollWidth > innerWidth || [...document.querySelectorAll("button, select, a, input")].some((x) => x.offsetParent && x.getBoundingClientRect().right > innerWidth + 1), picture: b && [Math.round(b.width), Math.round(b.height)] };
      })()`);
      if (r.wide) o.wide.push(w);
      if (picture && !(r.picture[1] <= h && r.picture[1] > h * 0.35)) o.cut.push([w, r.picture]);
    }
    for (const sel of press) await p.js(`until(() => { const b = document.querySelector(${JSON.stringify(sel)}); return b && b.offsetParent && !b.disabled && b; }, 8000).then((b) => (b && b.click(), sleep(200)))`, true);
    if (says) o.says = await p.js(`until(() => { const e = document.querySelector(${JSON.stringify(says)}); return e && e.offsetParent && /[Cc]amera/.test(e.innerText) && /No camera/.test(e.innerText) && e.innerText; }, 15000)`);
    if (name === "Hand Tracker") {
      o.video = await p.js(`(async () => {
        const f = new File([Uint8Array.from(atob("${testVideo(true)}"), (c) => c.charCodeAt(0))], "test.mp4", { type: "video/mp4" });
        const buttons = [...document.querySelectorAll("#stageMessage button")].map((b) => b.textContent);
        const ok = await HandTrackerApp.openVideo("test.mp4", URL.createObjectURL(f), null, f);
        await until(() => HandTracker.getFPS() > 0, 20000);
        return { buttons, ok, source: HandTracker.getCamera().source, fps: HandTracker.getFPS(), message: !document.getElementById("stageMessage").hidden, bar: !document.getElementById("videoBar").hidden };
      })()`);
      // (a video on its end is whole in the window too, in its own shape)
      o.video.shapes = [];
      for (const [w, h] of SIZES) {
        await p.size(w, h);
        o.video.shapes.push(await p.js(`(() => { const b = document.getElementById("wrap").getBoundingClientRect(); return [+(b.width / b.height).toFixed(2), b.height <= innerHeight && b.height > innerHeight * 0.8]; })()`));
      }
    }
    o.wrong = await p.js("wrong");
    if (SHOTS) await p.look(`neckband-${name.replace(/\W+/g, "-")}`);
    p.close();
  }));
  check("On VITURE's Pro Neckband (windows of 960 × 540, 853 × 480 and 640 × 360): nothing of any of the nine apps is out of reach to the side, and each one's picture fits in the window whole",
    Object.keys(out).length === 9 && Object.values(out).every((o) => !o.wide.length && !o.cut.length && !o.wrong.length), out);
  const v = out["Hand Tracker"].video || {};
  check("...on a device without a camera each app says so, and Hand Tracker tracks a video",
    ["Hand Tracker", "Hand Mouse", "Plant & Fungus Namer", "Sign Reader", "Cluster Call"].every((n) => out[n].says) && JSON.stringify(v.buttons) === '["Retry","Open a video…"]' && v.ok && v.source === "file" && v.fps > 0 && !v.message && v.bar && v.shapes.every(([shape, whole]) => near(shape, 0.5625, 0.02) && whole), out);
}

let started = false, resting = false;
app.on("browser-window-created", (_e, win) => {
  if (started) return;
  started = true;
  win.hide();
  (async () => {
    if (process.argv.includes("--list")) return console.log(PARTS.map(([n]) => n).join("\n"));
    const only = (ONLY || "").split(",").filter(Boolean);
    const parts = PARTS.filter(([name]) => !only.length || only.some((o) => name.includes(o)));
    for (const [name, part] of parts) {
      // (Hand Tracker's own window finds hands in its test camera all the while: only as long as it's looked at)
      if (part !== checkTracker && !resting) {
        resting = true;
        await win.loadURL("about:blank").catch(() => {});
      }
      // (what one part chose isn't there for the next)
      if (part !== checkTracker) await session.defaultSession.clearStorageData({ storages: ["localstorage"] });
      try {
        await part(win);
      } catch (e) {
        check(`${name}: ran to its end`, false, (e && e.stack) || String(e));
      }
    }
    check("Nothing went wrong in a page that only its log tells", !logged.length, logged.slice(0, 5));
  })().catch((e) => check("Ran to its end", false, e.stack || String(e))).finally(() => {
    console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed.`);
    app.exit(results.every(Boolean) ? 0 : 1);
  });
});
