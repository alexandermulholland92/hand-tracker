/**
 * check.js — automated end-to-end check of the desktop app.
 *   npm run check
 *
 * Launches the real app with Chromium's fake camera (playing a test pattern, fake-camera.js), then:
 *  1. waits for MediaPipe to load and process camera frames,
 *  2. simulates two hands (Left + Right) moving and gripping,
 *  3. records motion capture and a "Camera + 3D" video,
 *  4. exports motion capture to all 8 formats and video to every format (video-formats.js),
 *  5. verifies every output file with independent readers (BVH replayed with
 *     forward kinematics, GLB played in three.js, C3D read from the spec,
 *     NPZ loaded with NumPy, each video decoded by ffmpeg), and recognises
 *     gestures from simulated hand poses,
 *  6. opens video files in 14 formats as the tracking source (native and converted),
 *     re-times a recording made from a video file, and captures a whole video; checks
 *     Mirror is on for selfie cameras and off for rear cameras and video files, and that
 *     Mirrored video flips a mirrored recording back before tracking (by default for
 *     Android front-camera videos, recognised from their metadata); opens several videos
 *     at once: two cameras of one moment are synced from the hand movement (motion capture
 *     on one clock, videos trimmed to start together), a video of something else gets the
 *     error and goes through the motion capture queue and the Recording Converter's queue,
 *  7. opens the Recording Converter with JSON, CSV (incl. spreadsheet-saved), C3D, TRC,
 *     Motive CSV and — when OptiTrack Motive is installed — a sample .tak take,
 *  8. opens a WMV with sound in the Recording Converter and converts it to every format,
 *  9. OptiTrack: receives a stand-in Motive's NatNet stream (scripts/natnet-sim.js) over
 *     multicast and unicast, records it with motion capture and checks the exported
 *     markers; tracks a crop of the screen picked in the "Screen or window" picker.
 * Output goes to a temp folder that is printed at the end.
 */

const { app, dialog, BrowserWindow, shell } = require("electron");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
// The fake camera plays a test pattern from a file: Chromium's own pattern crashes now and then (fake-camera.js).
const fakeCamera = require("./fake-camera.js").fakeCameraFile();
if (fakeCamera) app.commandLine.appendSwitch("use-file-for-fake-video-capture", fakeCamera);

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-"));
// Fresh profile every run, so saved preferences can't change what's tested.
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-profile-")));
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
// Answer the app's save / folder dialogs automatically.
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [outDir] });
dialog.showSaveDialog = async (_win, opts) => ({ canceled: false, filePath: path.join(outDir, path.basename(opts.defaultPath)) });

// Luxonis OAK cameras are stood in for by the main process's SimulatedOak: two of them, no
// camera or Python needed (see "Several cameras with Luxonis OAK cameras").
process.env.HAND_TRACKER_OAK_SIMULATE = "1";
// (The Kinect too, but only while its checks run: checkKinect turns on the main process's
// SimulatedKinect, electron/kinect.js, so the other checks don't find an extra camera; nor a
// real Kinect plugged into this computer.)
process.env.HAND_TRACKER_KINECT_NONE = "1";
// (A PS4 camera likewise: checkPs4Camera turns on SimulatedPs4Camera, electron/ps4cam.js.)
process.env.HAND_TRACKER_PS4CAM_NONE = "1";
process.env.HAND_TRACKER_SYSTEM_SIMULATE = "1"; // (never restarting this computer)
// Remote recording's takes go here, not into Documents.
process.env.HAND_TRACKER_REMOTE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-remote-"));
// (A file of steps changing: its videos made again after 1.5 s here, not 20: electron/label-layers.js.)
process.env.HAND_TRACKER_LABELS_QUIET_MS = "1500";
// (Hand Tracker's own Cluster Call, 2026-11-29: a simulated device on a port of the checks' own, so they never take this
// computer's calls or ask its devices on Tailscale; Cluster Call itself: check-cluster-call.js, check-cluster-call-tab.js)
process.env.HT_CLUSTER_CALL_SIM = JSON.stringify([{ name: "Check", port: 47990 }]);
require("../electron/main.js");
const exporter = require("../electron/exporter.js");
const LabelLayers = require("../electron/label-layers.js");
const LabelAss = require("../label-ass.js");
const validators = require("./motion-validators.js");
const { verifyExports } = require("./video-validators.js");
const { startNatNetSim } = require("./natnet-sim.js");
const fleetSim = require("./fleet-sim.js");
const { PAGE_SIMULATION, gesturePoses, rigSimulation, TAG_HEIGHTS } = require("./simulated-hands.js");
const { checkSignSums, checkSignCrops, SIGN_PAGE, SIGN_PAGE_AGAIN, FULL_PAGE, NUMBERED, judgeFull } = require("./check-signs.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}


// A page call that hasn't answered in this long means the page is stuck: say so (and what
// Chromium's processes did) instead of waiting forever.
const PAGE_CALL_LIMIT_MS = 4 * 60 * 1000;
const processEvents = [];
app.on("child-process-gone", (_event, d) => processEvents.push(`${new Date().toLocaleTimeString()} ${d.type}${d.name ? ` (${d.name})` : ""} ${d.reason} ${d.exitCode}`));
function withLimit(promise, what, limitMs = PAGE_CALL_LIMIT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`The page didn't answer for ${limitMs / 60000} minutes (${what}). Chromium's processes: ${processEvents.join("; ") || "none ended"}`)), limitMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

// The checks, in the order a full run makes them: [name, what it needs first, check]. A check's
// needs are ones whose results it uses (the viewer opens the files the capture saved, say).
//   npm run check                       every check
//   npm run check -- --only takes,viewer   those (any part of a name) and what they need
//   npm run check -- --list             the names
const STEPS = [
  ["camera", [], checkCamera],
  ["capture", [], checkCaptureAndMotionFiles],
  ["video-export", ["capture"], checkVideoExport],
  ["gestures", [], checkSimulatedGestures],
  ["photos", [], checkRealHandPhotos],
  ["own-gestures", [], checkOwnGestures],
  ["readable-text", [], checkReadableText],
  ["theremin", [], ({ js, win }) => checkTheremin(js, win)],
  ["tag-size", [], ({ js }) => checkTagSize(js)],
  ["views", [], checkViewsAndKeys],
  ["rotate", [], checkRotate],
  ["pc-control", [], ({ js }) => checkPcControl(js)],
  ["phone-link", [], ({ js }) => checkPhoneLink(js)],
  ["capture-sessions", [], ({ js }) => checkCaptureSessions(js)],
  ["ops-streaming", [], () => checkOpsStreaming()],
  ["live-rigs", [], ({ js }) => checkLiveRigs(js)],
  ["several-cameras", [], ({ js }) => checkSeveralCameras(js)],
  ["several-cameras-settings", [], ({ js }) => checkSeveralCamerasSettings(js)],
  ["webcam-settings", [], ({ js }) => checkWebcamSettings(js)],
  ["zoom", [], ({ js }) => checkZoom(js)],
  ["small-picture", [], checkSmallPicture],
  ["gear-picture", [], checkSmallPictureCameras],
  ["oak-zoom", [], ({ js }) => checkOakZoom(js)],
  ["several-oak-cameras", [], ({ js }) => checkSeveralOakCameras(js)],
  ["oak-tiles-far", [], ({ js }) => checkOakTilesFar(js)],
  ["oak-options", [], ({ js }) => checkOakOptions(js)],
  ["oak-pictures-off", [], ({ js }) => checkOakPicturesOff(js)],
  ["oak-tile-retry", [], ({ js }) => checkOakTileRetry(js)],
  ["oak-tile-restart", [], ({ js }) => checkOakTileRestart(js)],
  ["oak-crash-again", [], ({ js }) => checkOakCrashAgain(js)],
  ["kinect", [], ({ js }) => checkKinect(js)],
  ["kinect-helper", [], () => checkKinectHelper()],
  ["kinect360", [], ({ js }) => checkKinect360(js)],
  ["kinect360-helper", [], () => checkKinect360Helper()],
  ["kinect-sound", [], () => checkKinectSound()],
  ["ps4-camera", [], ({ js }) => checkPs4Camera(js)],
  ["ps4-helper", [], () => checkPs4Helper()],
  ["camera-settings-tables", [], () => checkCameraSettingsTables()],
  ["annotate-core", [], () => checkAnnotateCore()],
  ["annotate", [], () => checkAnnotate()],
  ["recipe-core", [], () => checkRecipeCore()],
  ["recipe-page", [], () => checkRecipePage()],
  ["recipe-builder", [], ({ js }) => checkRecipeBuilder(js)],
  ["timing-check", [], ({ js }) => checkTimingCheck(js)],
  ["remote-recording", [], ({ js }) => checkRemoteRecording(js)],
  ["remote-oak-settings", [], ({ js }) => checkRemoteOakSettings(js)],
  ["remote-restart", [], ({ js }) => checkRemoteRestart(js)],
  ["remote-video-server", [], () => checkRemoteVideoServer()],
  ["remote-video", [], ({ js }) => checkRemoteVideo(js)],
  ["remote-webcam-video", [], ({ js }) => checkRemoteWebcamVideo(js)],
  ["remote-webcam-settings", [], ({ js }) => checkRemoteWebcamSettings(js)],
  ["remote-launcher", ["remote-recording"], ({ js }) => checkRemoteLauncher(js)], // downloads the take it saved
  ["remote-hotspot-wifi", [], () => checkRemoteHotspotWifi()],
  ["remote-settings-page", [], () => checkRemoteSettingsPage()],
  ["wifi-join", [], () => checkWifiJoin()],
  ["remote-takes", [], () => checkRemoteTakes()],
  ["remote-take-details", [], ({ js }) => checkRemoteTakeDetails(js)],
  ["remote-room", [], ({ js }) => checkRemoteRoom(js)],
  ["device-heat", [], ({ js }) => checkDeviceHeat(js)],
  ["sentry-math", [], () => checkSentryMath()],
  ["sentry-animals", ["sentry-math"], () => checkSentryAnimals()],
  ["sentry-second-look", ["sentry-math"], () => checkSentrySecondLook()],
  ["sentry-models", [], ({ js }) => checkSentryModels(js)],
  ["plant-namer", [], ({ js }) => checkPlantNamer(js)],
  ["sign-reader", [], ({ js }) => checkSignReader(js)],
  ["ntfy", [], () => checkNtfy()],
  ["sentry", [], ({ js }) => checkSentry(js)],
  ["web-link", [], () => checkWebLink()],
  ["web-mouse", [], ({ js }) => checkWebMouse(js)],
  ["website-downloads", [], ({ js }) => checkWebsiteDownloads(js)],
  ["website-only", [], ({ js }) => checkWebsiteOnly(js)],
  ["iphone-mouse", [], ({ js }) => checkIphoneMouse(js)],
  ["mac-app", [], () => checkMacApp()],
  ["linux-input", [], () => checkLinuxInput()],
  ["bluetooth-link", [], () => checkBluetoothLink()],
  ["rig-ble", [], () => checkRigBle()],
  ["mcap-video", [], () => checkMcapVideo()],
  ["bluetooth-page", [], () => checkBluetoothPage()],
  ["clip-mp4", [], () => checkClipMp4()],
  ["external-source", [], checkExternalSource],
  ["duplicate-hands", [], checkDuplicateHands],
  ["minimized", [], checkMinimized],
  ["webgl-loss", [], checkWebGLLoss],
  ["no-webgl", [], () => checkNoWebGL()],
  ["console", [], checkConsole], // what the page logged as errors in the checks before
  ["video-files", [], checkVideoFilesStep],
  ["several-videos", [], ({ win, js }) => checkSeveralVideos(win, js)],
  ["black-gloves", [], ({ js }) => checkBlackGloves(js)],
  ["mirror-defaults", [], ({ js }) => checkMirrorDefaults(js)],
  ["optitrack", [], ({ js }) => checkOptiTrack(js)],
  ["viewer", ["capture", "optitrack"], checkViewerStep], // the capture's files, and Motive's markers
  ["viewer-video", [], () => checkViewerVideo()],
  ["models", [], ({ js }) => checkModels(js)], // (3D models: 2026-12-01)
  ["grid-video", [], () => checkGridVideo()],
  ["label-layers", [], ({ js }) => checkLabelLayers(js)],
  ["baby-monitor", [], ({ js }) => checkBabyMonitor(js)],
  ["home-assistant", [], ({ js }) => checkHomeAssistant(js)],
  ["own-apps", [], () => checkOwnApps()],
];
if (process.argv.includes("--list")) {
  console.log(STEPS.map(([name, needs]) => (needs.length ? `${name} (needs ${needs.join(", ")})` : name)).join("\n"));
  process.exit(0);
}

// The steps --only asks for (any part of a name, comma separated), with what they need, in order.
function chosenSteps(argv) {
  const at = argv.indexOf("--only");
  if (at < 0) return STEPS;
  const words = String(argv[at + 1] || "").toLowerCase().split(",").map((w) => w.trim()).filter(Boolean);
  const wanted = new Set();
  const add = (name) => {
    if (wanted.has(name)) return;
    wanted.add(name);
    for (const need of STEPS.find((s) => s[0] === name)[1]) add(need);
  };
  for (const w of words) for (const [name] of STEPS) if (name.includes(w)) add(name);
  return STEPS.filter((s) => wanted.has(s[0]));
}

async function run(win) {
  const wc = win.webContents;
  const js = (code) => withLimit(wc.executeJavaScript(code, true), code.replace(/\s+/g, " ").slice(0, 120));
  wc.on("unresponsive", () => console.log(`NOTE  The page stopped responding at ${new Date().toLocaleTimeString()}.`));
  wc.on("render-process-gone", (_event, d) => console.log(`NOTE  The page's process ended (${d.reason}, ${d.exitCode}).`));
  const consoleErrors = [];
  wc.on("console-message", (...args) => {
    const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
    if (d.level === "error" || d.level === 3) consoleErrors.push(d.message);
  });

  await new Promise((r) => wc.once("did-finish-load", r));

  // MediaPipe and the camera: every check starts once tracking has warmed up to a steady rate.
  let fps = 0;
  for (let i = 0; i < 120 && fps < 15; i++) {
    await new Promise((r) => setTimeout(r, 500));
    fps = await js("HandTracker.getFPS()");
  }
  const cam = await js("HandTracker.getCamera()");
  // Chromium's fake test camera occasionally crashes on some machines (its track ends and it
  // disappears from the device list). That's the test device, not the app: say so, and rerun.
  const testCameraCrashed = fps < 15 && (await js(`(async () => {
    const v = document.getElementById("video"), tr = v.srcObject && v.srcObject.getVideoTracks()[0];
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    return (!tr || tr.readyState === "ended") && cams.length === 0;
  })()`));

  // Tracking frames counted for ms (the minimized and WebGL checks).
  const framesIn = async (ms) => {
    await js("window.__frames = 0; if (!window.__countFrames) { window.__countFrames = true; HandTracker.onHandLandmarks(() => window.__frames++); } true");
    await new Promise((r) => setTimeout(r, ms));
    return js("window.__frames");
  };
  const ctx = { win, wc, js, consoleErrors, fps, cam, testCameraCrashed, framesIn, motion: null };
  const steps = chosenSteps(process.argv);
  if (steps !== STEPS) console.log(`Only: ${steps.map((s) => s[0]).join(", ")}\n`);
  for (const [, , step] of steps) await step(ctx);
}

// 1. MediaPipe + camera pipeline
async function checkCamera({ js, fps, cam, testCameraCrashed }) {
  check("MediaPipe loads offline and tracks at the camera's frame rate", fps >= 15,
    testCameraCrashed ? "Chromium's fake test camera crashed during this run (track ended, no cameras listed). Rerun the check." : `${fps} fps, ${cam.width}x${cam.height}`);
  check("Camera picker lists the camera", await js("[...document.getElementById('cameraSelect').options].some((o) => o.value)"));
  check("Stage message cleared (no startup error)", await js("document.getElementById('stageMessage').hidden"),
    await js("document.getElementById('stageMessage').hidden ? '' : document.getElementById('stageMessage').textContent"));
}

// 2-3. Motion capture and a video recorded together while two simulated hands move; the motion
// capture exported to every format, each file checked with an independent reader.
async function checkCaptureAndMotionFiles(ctx) {
  const { js, win } = ctx;
  await js("document.getElementById('layoutSelect').value = 'camera+3d'; document.getElementById('layoutSelect').dispatchEvent(new Event('change'));");
  await js("document.getElementById('motionBtn').click(); document.getElementById('videoBtn').click();");
  await js(PAGE_SIMULATION);
  check("Both Left and Right hand cards shown", await js("window.__seenBothCards"));
  check("Both-hands panel shown", await js("!document.getElementById('bothHands').hidden"));
  await new Promise((r) => setTimeout(r, 300)); // let the last frame paint
  const shot = await win.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, "screenshot.png"), shot.toPNG());

  await js("document.getElementById('videoBtn').click()");
  await js("document.getElementById('motionBtn').click()");
  await sleep(500);

  // Motion capture: export every format, then verify each file with an independent reader.
  check("Motion export panel appears", await js("!document.getElementById('motionExportCard').hidden"));
  await js("document.querySelectorAll('#motionFormatGrid input').forEach((i) => { i.checked = true; }); document.getElementById('motionExportBtn').click();");
  let saved = 0;
  for (let i = 0; i < 80 && saved < 9; i++) {
    await sleep(250);
    saved = await js("document.querySelectorAll('#motionResults li.ok').length");
  }
  const motionFiles = fs.readdirSync(outDir).filter((f) => /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d[-.]/.test(f)); // (named after the time: no name typed)
  check("All 8 motion formats saved (9 files: one BVH per hand)", saved === 9, motionFiles.map((f) => f.replace(/^[\d_-]+?(?=[-.][a-z])/, "…")).join(" "));
  const mfile = (ending) => {
    const f = motionFiles.find((n) => n.endsWith(ending));
    return f ? path.join(outDir, f) : null;
  };

  const jsonPath = mfile(".json");
  ctx.motion = { jsonPath, mfile };
  if (jsonPath) {
    const data = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const labels = (data.hands || []).map((h) => h.handedness).join("+");
    check("JSON has both hands (format v2) and the image size", data.format_version === 2 && labels === "Left+Right" && Array.isArray(data.image_size), labels);
    check("Every frame has 21 joints", data.hands.every((h) => h.frames.length > 10 && h.frames.every((f) => f.joints.length === 21)));
    check("Every frame has the hand's real shape (21 joints in metres, from MediaPipe's world landmarks)",
      data.hands.every((h) => h.frames.every((f) => Array.isArray(f.world_joints) && f.world_joints.length === 21 && f.world_joints.every((p) => p.length === 3 && p.every(Number.isFinite)))));
    // The simulated hand on the image's right side is the user's left hand, and it closes into a fist.
    const gripping = data.hands.find((h) => h.handedness === "Left");
    check("Gripping hand gets a grasp/manipulate phase", !!gripping && gripping.task_segments.some((s) => s.phase === "grasp" || s.phase === "manipulate"),
      gripping ? gripping.task_segments.map((s) => s.phase).join(",") : "");

    const report = (name, fn) => {
      try {
        const r = fn();
        check(name, r.ok, r.detail);
      } catch (err) {
        check(name, false, err.message);
      }
    };
    report("CSV: one row per hand per frame, values match JSON", () => validators.checkCSV(mfile(".csv"), data));
    report("BVH (left): replayed skeleton matches the recording", () => validators.checkBVH(mfile("-left.bvh"), data, "Left"));
    report("BVH (right): replayed skeleton matches the recording", () => validators.checkBVH(mfile("-right.bvh"), data, "Right"));
    let trc = null;
    report("TRC: OpenSim marker table is well formed", () => validators.checkTRC((trc = validators.parseTRC(mfile(".trc")))));
    report("C3D: header, parameters and data match TRC", () => validators.checkC3D(mfile(".c3d"), trc));
    report("NPZ: loads in NumPy, arrays match JSON", () => validators.checkNPZ(mfile(".npz"), jsonPath, data));
    try {
      const r = await validators.checkMCAP(mfile(".mcap"), data);
      check("MCAP: Foxglove's reader and ROS 2 decoder read every message (each hand's 21 joints a frame, the skeletons, on the take's clock) and the attached recording", r.ok, r.detail);
    } catch (err) {
      check("MCAP: Foxglove's reader and ROS 2 decoder read every message (each hand's 21 joints a frame, the skeletons, on the take's clock) and the attached recording", false, err.message);
    }

    // GLB: parse with three.js's glTF loader, play the animation, compare with TRC.
    const glb = fs.readFileSync(mfile(".glb")).toString("base64");
    const col = trc.labels.indexOf("L_index_tip") * 3;
    const probeFrames = [5, 20, 40].filter((k) => trc.rows[k] && trc.rows[k].values[col] !== null);
    const g = await js(`(async () => {
      if (!THREE.GLTFLoader) await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "node_modules/three/examples/js/loaders/GLTFLoader.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
      const bytes = Uint8Array.from(atob(${JSON.stringify(glb)}), (c) => c.charCodeAt(0));
      const gltf = await new Promise((res, rej) => new THREE.GLTFLoader().parse(bytes.buffer, "", res, rej));
      const clip = gltf.animations[0];
      const mixer = new THREE.AnimationMixer(gltf.scene);
      mixer.clipAction(clip).play();
      const tip = gltf.scene.getObjectByName("L_index_tip");
      const positions = ${JSON.stringify(probeFrames.map((k) => trc.rows[k].t))}.map((t) => {
        mixer.setTime(t);
        gltf.scene.updateMatrixWorld(true);
        return tip.getWorldPosition(new THREE.Vector3()).toArray().map((v) => v * 1000);
      });
      let joints = 0;
      gltf.scene.traverse((o) => { if (/^[LR]_[a-z]+_?[a-z]*$/.test(o.name) && !o.name.includes("-")) joints++; });
      return { tracks: clip.tracks.length, duration: clip.duration, joints, positions };
    })()`);
    const worst = Math.max(0, ...g.positions.map((p, i) => Math.max(...p.map((v, d) => Math.abs(v - trc.rows[probeFrames[i]].values[col + d])))));
    check("GLB: loads in three.js, animation matches TRC", g.tracks === 2 * (1 + 21 + 21 * 3) && g.joints === 42 && probeFrames.length > 0 && worst < 0.5,
      `${g.joints} joints, ${g.tracks} animation tracks, ${g.duration.toFixed(2)} s; max difference from TRC ${worst.toFixed(3)} mm`);
  }
}

// 4-5. The video recorded with it, exported to every format, each decoding as what it claims.
async function checkVideoExport({ js }) {
  check("Export panel appears after recording", await js("!document.getElementById('exportCard').hidden"));
  const videoBase = await js("document.getElementById('exportName').value");
  await js(`document.querySelectorAll('#formatGrid input').forEach((i) => { i.checked = !i.disabled; }); document.getElementById('exportBtn').click();`);
  // (with its labels a layer of their own, 2026-11-26: each format has them drawn in, "<name> (labels)…", and one
  // more, <name>.mkv, is the clean picture with them as tracks)
  let rows = 0;
  for (let i = 0; i < 900 && rows < exporter.FORMATS.length + 1; i++) {
    await new Promise((r) => setTimeout(r, 500));
    rows = await js("document.querySelectorAll('#exportResults li').length");
  }
  const okRows = await js("document.querySelectorAll('#exportResults li.ok').length");
  check(`All ${exporter.FORMATS.length} video formats exported, with the labels drawn in, and the clean .mkv with them as tracks`, okRows === exporter.FORMATS.length + 1,
    await js("document.getElementById('exportNote').textContent + ' ' + [...document.querySelectorAll('#exportResults li.fail')].map((l) => l.textContent).join(' | ')"));

  // 5. Each video decodes as the format it claims to be
  const exported = verifyExports(outDir, `${videoBase} (labels)`, exporter.FORMATS.map((f) => f.id), false);
  check("Every exported video decodes as the right format", exported.ok, exported.summary);
  // The clean .mkv: the recording's own picture (VP9, copied), the camera view's labels as tracks (the hands drawn
  // over it: Hand points), and its picture without them, where the labelled copy has them.
  const clean = path.join(outDir, `${videoBase}.mkv`);
  const streams = fs.existsSync(clean) ? await LabelLayers.streamsOf(clean) : [];
  const grey = (p) => spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-ss", "1", "-i", p, "-frames:v", "1", "-vf", "scale=160:-2,format=gray", "-f", "rawvideo", "-"]).stdout;
  const a = fs.existsSync(clean) ? grey(clean) : Buffer.alloc(0), b = grey(path.join(outDir, `${videoBase} (labels).mp4`));
  let changed = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (Math.abs(a[i] - b[i]) > 40) changed++;
  const tracks = streams.filter((s) => s.kind === "Subtitle").map((s) => s.title);
  check("…and the clean .mkv is the recording's own picture with the hands as a track (drawn in the labelled copies only)",
    (streams.find((s) => s.kind === "Video") || {}).codec === "vp9" && tracks[0] === "All labels" && tracks.includes("Hand points") && a.length > 0 && changed / a.length > 0.0005,
    JSON.stringify({ tracks, streams: streams.map((s) => `${s.kind}:${s.codec}`), changed: a.length ? changed / a.length : null }));
}

// Gestures from simulated hand poses, through the real tracking pipeline.
async function checkSimulatedGestures({ js }) {
  const curls = (thumb, index, middle, ring, pinky) => ({ thumb, index, middle, ring, pinky });
  const bird = curls(0.5, 1, 0, 1, 1);
  const g = await js(gesturePoses({
    bird: { curls: bird },
    birdSideways: { curls: bird, rotate: 90 },
    birdPointingDown: { curls: bird, flipY: true },
    birdSideOn: { curls: bird, squeezeX: 0.15 },
    peace: { curls: curls(0.5, 0, 0, 1, 1) },
    fist: { curls: curls(1, 1, 1, 1, 1) },
    point: { curls: curls(0.5, 0, 1, 1, 1) },
    rockOn: { curls: curls(0.5, 0, 1, 1, 0) },
    callMe: { curls: curls(0, 1, 1, 1, 0) },
    thumbsUp: { curls: curls(0, 1, 1, 1, 1), rotate: 45 },
    thumbsDown: { curls: curls(0, 1, 1, 1, 1), rotate: -135 },
    thumbSideways: { curls: curls(0, 1, 1, 1, 1) },
    two: { curls: curls(0, 0, 1, 1, 1) },
    three: { curls: curls(0, 0, 0, 1, 1) },
    four: { curls: curls(0, 0, 0, 0, 0), thumbAcross: true },
    fourSideways: { curls: curls(0, 0, 0, 0, 0), thumbAcross: true, rotate: 90 },
    open: { curls: curls(0, 0, 0, 0, 0) },
  }));
  check('Middle finger raised, facing the camera, reads "The Bird" (also on a phone held sideways; nothing else does)',
    g.bird === "The Bird" && g.birdSideways === "The Bird" && g.birdPointingDown !== "The Bird" && g.birdSideOn !== "The Bird" && g.peace === "Peace" && g.fist !== "The Bird",
    JSON.stringify(g));
  check("Finger counting: Two (thumb and index), Three (thumb, index, middle) and Four (thumb folded in), also sideways; an open hand stays Open Palm",
    g.two === "Two" && g.three === "Three" && g.four === "Four" && g.fourSideways === "Four" && g.open === "Open Palm" && g.point === "Point" && g.peace === "Peace",
    JSON.stringify({ two: g.two, three: g.three, four: g.four, fourSideways: g.fourSideways, open: g.open, point: g.point, peace: g.peace }));
  check("Fist, Point, Rock On, Call Me, Thumbs Up and Thumbs Down read as themselves (a thumb out to the side is neither)",
    g.fist === "Fist" && g.point === "Point" && g.rockOn === "Rock On" && g.callMe === "Call Me" && g.thumbsUp === "Thumbs Up" && g.thumbsDown === "Thumbs Down" &&
      !/Thumbs/.test(g.thumbSideways), JSON.stringify(g));
}

  // The same on real hands: landmarks measured from photos (upright, phone-portrait crops
  // and turned sideways), each fed through the tracker as if from a camera that size, as a
  // hand newly appearing (so smoothing starts fresh). The frames carry their own times (a
  // camera's 30 a second, and a second between photos, longer than the tracker keeps a lost
  // hand), so they needn't wait for the clock: only the hand card's redraw is waited for.
// Gestures you record yourself (custom-gestures.js), on real hands (the photos' landmarks, fed
// in as camera frames in real time, as the recorder and the movements go by the clock): a hand
// shape recorded from one photo is that gesture on the same hand and turned 30°, not on other
// shapes; a gesture action and the hand mouse's click work with it; a movement recorded three
// times (a hand drawn round in a circle) is that gesture when drawn again, not when moved
// straight across; deleted, a rule that used it says so.
async function checkOwnGestures({ js }) {
  await js("if (!window.__realSend) window.__realSend = Hands.prototype.send; Hands.prototype.send = async function () {}; true");
  const r = await js(`(async () => {
    const cases = ${fs.readFileSync(path.join(__dirname, "fixtures", "gesture-hands.json"), "utf8")}.cases;
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const $ = (id) => document.getElementById(id);
    const cameraOf = HandTracker.getCamera;
    const pick = (expect) => cases.find((c) => c.expect === expect && c.variant === "orig");
    const peace = pick("Peace"), ok = pick("OK Sign"), bird = pick("The Bird");
    const peaceTurned = cases.find((c) => c.photo === peace.photo && c.variant === "tilt+30");
    const frame = document.createElement("canvas");
    // One frame now: a photo's hand, moved by (dx, dy) palm lengths (as seen, mirrored).
    const show = (c, dx = 0, dy = 0) => {
      HandTracker.getCamera = () => ({ ...cameraOf(), width: c.width, height: c.height });
      frame.width = c.width;
      frame.height = c.height;
      const a = c.width / c.height, L = c.landmarks;
      const palm = Math.hypot((L[9][0] - L[0][0]) * a, L[9][1] - L[0][1]);
      // Each photo's palm in the middle of the picture (as one hand changing shape would stay),
      // moved from there. (The picture is mirrored: a hand to the right as seen is to the left in it.)
      const cx = [0, 5, 9, 13, 17].reduce((t, i) => t + L[i][0], 0) / 5, cy = [0, 5, 9, 13, 17].reduce((t, i) => t + L[i][1], 0) / 5;
      const ox = 0.5 - cx + (-dx * palm) / a, oy = 0.5 - cy + dy * palm;
      HandTracker._processResults({ image: frame, multiHandLandmarks: [L.map(([x, y, z]) => ({ x: x + ox, y: y + oy, z }))], multiHandedness: [{ label: c.handedness, score: 0.9 }], externalTime: performance.now() });
    };
    const none = () => HandTracker._processResults({ image: frame, multiHandLandmarks: [], multiHandedness: [], externalTime: performance.now() });
    // No hand for a while, so the next is a new one (a photo of the other hand isn't taken for the last).
    const gap = async () => {
      for (let i = 0; i < 36; i++) {
        none();
        await sleep(33);
      }
    };
    const badgeOf = (c) => {
      const el = document.querySelector("#slot" + (c.handedness === "Left" ? "Right" : "Left") + " .gesture-badge");
      return el ? el.textContent : "";
    };
    // n frames of a photo, 30 a second; what its hand card said each time.
    const hold = async (c, n, dx = 0, dy = 0) => {
      const seen = [];
      for (let i = 0; i < n; i++) {
        show(c, dx, dy);
        await sleep(33);
        seen.push(badgeOf(c));
      }
      return seen;
    };
    // A circle (radius 1.5 palm lengths, starting at its left) or a line across (4), in ms.
    const draw = async (c, kind, ms) => {
      const n = Math.round(ms / 33), seen = [];
      for (let i = 1; i <= n; i++) {
        const t = 0.5 - 0.5 * Math.cos((Math.PI * i) / n); // (eased: slow at both ends, as a hand moves)
        const [dx, dy] = kind === "circle" ? [1.5 - 1.5 * Math.cos(2 * Math.PI * t), -1.5 * Math.sin(2 * Math.PI * t)] : [4 * t, 0];
        show(c, dx, dy);
        await sleep(33);
        seen.push(badgeOf(c));
      }
      return { seen, end: kind === "circle" ? [0, 0] : [4, 0] };
    };
    const status = () => $("myGestureStatus").textContent;
    const until = async (test, ms, c) => {
      for (const end = performance.now() + ms; performance.now() < end; ) {
        if (test()) return true;
        if (c) show(c);
        else none();
        await sleep(33);
      }
      return test();
    };
    const calls = [];
    const fake = {
      start: async () => {}, status: () => {}, setKeyboard: async () => {}, pointer: () => {},
      button: async (w, a) => calls.push(["button", w, a]), wheel: async () => {},
      key: async (k, a) => calls.push(["key", k, a]), text: async () => {}, web: async () => ({ ok: true, status: 200 }),
    };
    const out = {};
    try {
      await gap(); // (the check before may have shown the other hand just now, in the same place)
      // A hand shape, recorded from the peace photo.
      $("myGestureName").value = "Spider";
      $("myGestureShape").click();
      out.countdown = status();
      out.shapeSaved = await until(() => /Saved “Spider”/.test(status()), 9000, peace);
      out.shapeStatus = status();
      out.list = $("myGestureList").textContent;
      out.same = (await hold(peace, 12)).pop();
      await hold(bird, 8);
      out.turned = (await hold(peaceTurned, 12)).pop();
      if (ok.handedness !== peace.handedness) await gap();
      out.ok = (await hold(ok, 12)).pop();
      if (ok.handedness !== bird.handedness) await gap();
      out.bird = (await hold(bird, 12)).pop();
      // A gesture action with it, and it listed for gesture actions.
      PcControl._setDesktop({ pc: fake });
      PcControl._setRules([{ enabled: true, gesture: "Spider", hand: "any", action: "keys", value: "volumeup", method: "GET", trigger: "enter", hold: 0.1, every: 0.5 }], true);
      out.listed = [...document.querySelectorAll('#actionList select[data-f="gesture"] option')].map((o) => o.value).includes("Spider");
      calls.length = 0;
      await hold(peace, 15);
      await hold(bird, 8);
      out.action = calls.map((c) => c.slice(1).join(" "));
      PcControl._setRules([], false);
      // The hand mouse's click, with it.
      out.mouseRow = !$("mouseGestureRow").hidden;
      $("mouseLeftWith").value = "Spider";
      $("mouseLeftWith").dispatchEvent(new Event("change"));
      const handWas = $("mouseHand").value;
      $("mouseHand").value = "either";
      PcControl.setMouse(true);
      await hold(bird, 10);
      calls.length = 0;
      await hold(peace, 7);
      await hold(bird, 10);
      // (the left button: the photos are different hands, so switching between them can look like a curl of the middle finger)
      out.click = calls.filter((c) => c[1] === "left").map((c) => c.slice(1).join(" "));
      PcControl.setMouse(false);
      $("mouseHand").value = handWas;
      $("mouseLeftWith").value = "";
      $("mouseLeftWith").dispatchEvent(new Event("change"));

      // A movement: the bird photo's hand drawn round in a circle, three times.
      $("myGestureName").value = "Loop";
      $("myGestureMove").click();
      let takes = 0;
      for (const end = performance.now() + 30000; performance.now() < end && !/Saved “Loop”/.test(status()); ) {
        if (/draw “Loop” now/.test(status()) && takes < 3) {
          await hold(bird, 4);
          await draw(bird, "circle", [950, 1050, 1150][takes]);
          await hold(bird, 14);
          takes++;
        } else await hold(bird, 1);
      }
      out.moveStatus = status();
      out.moveSaved = /Saved “Loop”/.test(status());
      const g = CustomGestures.list().find((x) => x.name === "Loop");
      out.moveKept = g ? { kind: g.kind, ms: g.ms, size: g.size, shape: g.shape, tol: g.tol, dirTol: g.dirTol } : null;
      // Drawn again (a little quicker and bigger): Loop; moved straight across: not.
      PcControl._setDesktop({ pc: fake });
      PcControl._setRules([{ enabled: true, gesture: "Loop", hand: "any", action: "keys", value: "playpause", method: "GET", trigger: "enter", hold: 0.3, every: 0.5 }], true);
      calls.length = 0;
      await hold(bird, 10);
      const again = await draw(bird, "circle", 900);
      const after = await hold(bird, 25);
      out.loop = [...again.seen, ...after].includes("Loop");
      out.loopAction = calls.map((c) => c.slice(1).join(" "));
      calls.length = 0;
      await hold(bird, 10);
      const line = await draw(bird, "line", 900);
      const lineAfter = await hold(bird, 25, 4, 0);
      out.line = [...line.seen, ...lineAfter].includes("Loop");
      out.lineAction = calls.length;
      // Deleted: gone from the list, and a rule that used it says so.
      PcControl._setRules([{ enabled: true, gesture: "Spider", hand: "any", action: "keys", value: "a", method: "GET", trigger: "enter", hold: 0.3, every: 0.5 }], false);
      for (const name of ["Spider", "Loop"]) {
        const row = [...$("myGestureList").querySelectorAll(".action-row")].find((el) => el.querySelector("b").textContent === name);
        const del = row && row.querySelector("button");
        if (del) { del.click(); del.click(); }
      }
      out.afterDelete = CustomGestures.names();
      out.notRecorded = [...document.querySelectorAll('#actionList select[data-f="gesture"] option')].map((o) => o.textContent).includes("Spider (not recorded)");
      out.mouseRowAfter = !$("mouseGestureRow").hidden;
      PcControl._setRules([], false);
    } catch (err) {
      out.error = String((err && err.stack) || err).slice(0, 400);
    } finally {
      PcControl._setDesktop(window.desktop);
      HandTracker.getCamera = cameraOf;
      none();
      await sleep(500); // (its hands no longer tracked: a hand in the next check is a new one)
    }
    return out;
  })()`);
  check("My gestures: a hand shape is recorded after a countdown, held up to the camera, and listed",
    !r.error && /hold it… 3/.test(r.countdown || "") && r.shapeSaved && /Spider/.test(r.list || "") && /hand shape/.test(r.list || ""), JSON.stringify(r));
  check("My gestures: the recorded hand shape is that gesture on the same hand, and turned 30°; other shapes keep their own names",
    r.same === "Spider" && r.turned === "Spider" && r.ok === "OK Sign" && r.bird === "The Bird",
    JSON.stringify({ same: r.same, turned: r.turned, ok: r.ok, bird: r.bird }));
  check("My gestures: a recorded hand shape is listed for gesture actions and sets one off",
    r.listed && Array.isArray(r.action) && r.action.length === 1 && r.action[0] === "volumeup tap", JSON.stringify({ listed: r.listed, action: r.action }));
  check("My gestures: a recorded hand shape can be the hand mouse's click instead of the index finger's curl",
    r.mouseRow && Array.isArray(r.click) && (r.click.join() === "left click" || r.click.join() === "left down,left up"), JSON.stringify({ row: r.mouseRow, click: r.click }));
  check("My gestures: a movement recorded three times (a circle drawn in the air, with the hand as The Bird) is that gesture when drawn again, and sets off its gesture action once; moved straight across, it isn't",
    r.moveSaved && r.moveKept && r.moveKept.kind === "movement" && r.moveKept.shape === "The Bird" && r.loop && Array.isArray(r.loopAction) && r.loopAction.length === 1 && r.loopAction[0] === "playpause tap" && r.line === false && r.lineAction === 0,
    JSON.stringify({ status: r.moveStatus, kept: r.moveKept, loop: r.loop, loopAction: r.loopAction, line: r.line, lineAction: r.lineAction }));
  check("My gestures: deleted (tapped twice), a gesture's gone, and a rule that used it says it isn't recorded",
    Array.isArray(r.afterDelete) && r.afterDelete.length === 0 && r.notRecorded && r.mouseRowAfter === false, JSON.stringify({ left: r.afterDelete, notRecorded: r.notRecorded, row: r.mouseRowAfter }));
}

async function checkRealHandPhotos({ js }) {
  // Only these hands: the camera's own frames stop reaching MediaPipe meanwhile ("views" lets them back).
  await js("if (!window.__realSend) window.__realSend = Hands.prototype.send; Hands.prototype.send = async function () {}; true");
  const real = await js(`(async () => {
    const cases = ${fs.readFileSync(path.join(__dirname, "fixtures", "gesture-hands.json"), "utf8")}.cases;
    const cameraOf = HandTracker.getCamera;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const SPECIAL = ["The Bird", "Thumbs Down", "Live Long and Prosper", "Peace", "OK Sign"];
    const wrong = [], tally = {};
    let clock = performance.now();
    for (const c of cases) {
      clock += 1000; // a new hand
      HandTracker.getCamera = () => ({ ...cameraOf(), width: c.width, height: c.height });
      const frame = Object.assign(document.createElement("canvas"), { width: c.width, height: c.height });
      const landmarks = c.landmarks.map(([x, y, z]) => ({ x, y, z }));
      const show = () => {
        clock += 33;
        HandTracker._processResults({ image: frame, multiHandLandmarks: [landmarks], multiHandedness: [{ label: c.handedness, score: 0.9 }], externalTime: clock });
      };
      for (let f = 0; f < 12; f++) show();
      // The hand cards redraw at most about 15 times a second: one more frame once they can.
      await sleep(70);
      show();
      const side = c.handedness === "Left" ? "Right" : "Left"; // HandTracker swaps MediaPipe's labels
      const badge = document.querySelector("#slot" + side + " .gesture-badge");
      const got = badge ? badge.textContent : "(no card)";
      const right = c.expect === "other" ? !SPECIAL.includes(got) : got === c.expect;
      tally[c.expect] = tally[c.expect] || [0, 0];
      tally[c.expect][1]++;
      if (right) tally[c.expect][0]++;
      else wrong.push(c.photo + " " + c.variant + ": " + got + " (expected " + c.expect + ")");
      clock += 33;
      HandTracker._processResults({ image: frame, multiHandLandmarks: [], multiHandedness: [], externalTime: clock });
    }
    HandTracker.getCamera = cameraOf;
    return { wrong, tally };
  })()`);
  check("Real hands from photos: The Bird, Thumbs Down, Live Long and Prosper, Peace (any tilt) and OK Sign recognised, no other hand taken for them", real.wrong.length === 0,
    real.wrong.length ? real.wrong.join(" | ") : Object.entries(real.tally).map(([k, [ok, n]]) => `${k}: ${ok}/${n}`).join(", "));
}

  // Readable text: OCR also reads hand shapes as letters; those must never become flipped
  // boxes (they stayed on screen after the hand moved away). Same readings, three scans.
// Theremin mode (theremin.js, 2026-11-27): its switch and options, each way to play read from hands tracked
// through the app's own pipeline, snapping to a scale, its sound (playing with a hand, silent without), its
// sound in the Record card's video and in a camera clip (remote recording's and Sentry's), and off again.
async function checkTheremin(js, win) {
  await js("if (!window.__realSend) window.__realSend = Hands.prototype.send; Hands.prototype.send = async function () {}; true");
  // (What it looks like, in the output folder: theremin-<way>.png.)
  const shoot = async (name) => {
    if (!win) return;
    await sleep(150);
    fs.writeFileSync(path.join(outDir, `theremin-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  // Hands held where asked for ms (as MediaPipe reports them: its labels the other way round), then the theremin's state.
  await js(`window.__thereminFeed = async (list, ms = 600) => {
    const sleep = (t) => new Promise((r) => setTimeout(r, t));
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],[0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    const make = ({ side, cx, cy, s = 1, pinch = false }) => {
      const lm = T.map(([x, y]) => ({ x: cx + (side === "Left" ? -x : x) * s, y: cy + (y + 0.08) * s, z: 0 }));
      if (pinch) lm[4] = { ...lm[8] };
      return lm;
    };
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const results = {
        image: document.getElementById("video"),
        multiHandLandmarks: list.map(make),
        multiHandedness: list.map((h) => ({ label: h.side === "Right" ? "Left" : "Right", score: 0.97 })),
      };
      if (list.some((h) => h.z)) results.extras = list.map((h) => (h.z ? { xyz: [0, 0, h.z] } : {}));
      HandTracker._processResults(results);
      await sleep(33);
    }
    const last = Theremin._test.last();
    return last ? { ...last, level: Theremin._test.level(), readout: document.getElementById("thereminNote").textContent } : null;
  }; true`);
  const choose = (id, value) => js(`(() => { const el = document.getElementById(${JSON.stringify(id)}); if (el.type === "checkbox") el.checked = ${JSON.stringify(value)}; else el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event(el.type === "range" ? "input" : "change")); return Theremin._test.settings(); })()`);
  const feed = (list, ms) => js(`window.__thereminFeed(${JSON.stringify(list)}, ${ms || 600})`);

  const before = await js(`({ text: document.getElementById("thereminToggle").textContent, bar: document.getElementById("thereminOptions").hidden, playing: Theremin.playing() })`);
  check("Theremin mode: its switch starts off, its options hidden", before.text === "Theremin: OFF" && before.bar && !before.playing, JSON.stringify(before));
  await js(`document.getElementById("thereminToggle").click(); true`);
  await sleep(500);
  const on = await js(`({ text: document.getElementById("thereminToggle").textContent, bar: document.getElementById("thereminOptions").hidden, layer: document.getElementById("thereminLayer").hidden, playing: Theremin.playing(), state: Theremin._test.state(), error: Theremin._test.error() })`);
  check("Theremin mode: on with its switch, its sound running, its options and guides shown", on.playing && on.state === "running" && !on.bar && !on.layer && on.text === "Theremin: ON", JSON.stringify(on));

  // Its sound: Classic unless chosen otherwise (the user, 2026-11-28: "have the theremin default to classic"; Ethereal
  // hall was the default from 2026-11-27); the checks below on Classic (no hall ringing on), the other two after.
  const soundStart = await js(`({ chosen: Theremin._test.settings().sound, menu: [...document.getElementById("thereminSound").options].map((o) => o.value) })`);
  check("Theremin: its Sound is Classic unless chosen otherwise, with Ethereal hall and Choir to choose",
    soundStart.chosen === "classic" && soundStart.menu.join() === "classic,ethereal,choir", JSON.stringify(soundStart));
  await choose("thereminSound", "classic");

  // Like a real theremin: the right hand nearer the pitch line (the player's right: the picture's x 0) plays higher;
  // the left hand lower, quieter; no left hand, full volume.
  await choose("thereminStyle", "theremin");
  const near = await feed([{ side: "Right", cx: 0.16, cy: 0.5 }]);
  const far = await feed([{ side: "Right", cx: 0.55, cy: 0.5 }]);
  check("Theremin, like a real one: the right hand nearer the pitch line plays a higher note, at full volume with no left hand",
    near && far && near.hz > far.hz * 1.3 && near.volume === 1 && near.level > 0.02, JSON.stringify({ near: near && [near.hz, near.volume, near.level], far: far && far.hz }));
  const quiet = await feed([{ side: "Right", cx: 0.3, cy: 0.5 }, { side: "Left", cx: 0.75, cy: 0.84 }]);
  const loud = await feed([{ side: "Right", cx: 0.3, cy: 0.5 }, { side: "Left", cx: 0.75, cy: 0.3 }]);
  await shoot("theremin");
  check("...the left hand lower plays quieter (its sound too)", quiet && loud && quiet.volume < 0.2 && loud.volume > 0.9 && quiet.level < loud.level * 0.5,
    JSON.stringify({ quiet: quiet && [quiet.volume, quiet.level], loud: loud && [loud.volume, loud.level] }));
  const none = await feed([], 700);
  check("...with no hands it's silent", none && none.pitch === null && none.level < 0.004 && /right hand/i.test(none.readout), JSON.stringify(none && { level: none.level, readout: none.readout }));
  // Its whole range within an arm's reach: from the middle of the picture to its edge (it was 72% of the picture,
  // of which a hand's natural reach covered a third: "its pitch hardly changes", 2026-11-27).
  const atEdge = await feed([{ side: "Right", cx: 0.08, cy: 0.5 }]);
  const atMiddle = await feed([{ side: "Right", cx: 0.6, cy: 0.5 }]); // (its nearest finger at about the middle)
  check("...its whole range between the picture's middle and its edge (the hand's nearest finger): its three octaves apart",
    atEdge && atMiddle && atEdge.hz > atMiddle.hz * Math.pow(2, 2.9), JSON.stringify({ edge: atEdge && atEdge.hz, middle: atMiddle && atMiddle.hz }));

  // Both hands up and down.
  await choose("thereminStyle", "updown");
  const up = await feed([{ side: "Right", cx: 0.3, cy: 0.2 }, { side: "Left", cx: 0.7, cy: 0.3 }]);
  const down = await feed([{ side: "Right", cx: 0.3, cy: 0.75 }, { side: "Left", cx: 0.7, cy: 0.8 }]);
  await shoot("updown");
  check("Theremin, both hands up and down: the right hand higher plays higher, the left hand higher louder",
    up && down && up.hz > down.hz * 1.5 && up.volume > down.volume + 0.5, JSON.stringify({ up: up && [up.hz, up.volume], down: down && [down.hz, down.volume] }));
  // Distance from the camera: by a depth camera's measure, and by the hand's size without one.
  await choose("thereminStyle", "distance");
  const dNear = await feed([{ side: "Right", cx: 0.4, cy: 0.5, z: 350 }]);
  const dFar = await feed([{ side: "Right", cx: 0.4, cy: 0.5, z: 1200 }]);
  const big = await feed([{ side: "Right", cx: 0.4, cy: 0.45, s: 1.5 }]);
  const small = await feed([{ side: "Right", cx: 0.4, cy: 0.45, s: 0.6 }]);
  await shoot("distance");
  check("Theremin, distance from the camera: nearer plays higher, by a depth camera's millimetres and by the hand's size",
    dNear && dFar && big && small && dNear.depth === 350 && dNear.hz > dFar.hz * 1.3 && big.hz > small.hz * 1.3 && !big.depth,
    JSON.stringify({ depth: dNear && dFar && [dNear.hz, dFar.hz], size: big && small && [big.hz, small.hz] }));
  // One hand: its height the note, its pinch the volume.
  await choose("thereminStyle", "onehand");
  const open = await feed([{ side: "Right", cx: 0.4, cy: 0.4 }]);
  const shut = await feed([{ side: "Right", cx: 0.4, cy: 0.4, pinch: true }]);
  await feed([{ side: "Right", cx: 0.4, cy: 0.4 }], 400);
  await shoot("onehand");
  check("Theremin, one hand: thumb and index finger apart play, pinched shut is silent", open && shut && open.volume > 0.5 && shut.volume === 0 && shut.level < open.level * 0.2,
    JSON.stringify({ open: open && [open.volume, open.level], shut: shut && [shut.volume, shut.level] }));

  // Snap to notes: A minor pentatonic lands on its notes, said in the readout.
  await choose("thereminStyle", "updown");
  await choose("thereminSnap", true);
  await choose("thereminKey", 9);
  const set = await choose("thereminScale", "minorPentatonic");
  const keyShown = await js(`!document.getElementById("thereminKeyLabel").hidden && !document.getElementById("thereminScaleLabel").hidden`);
  const notes = [];
  for (const cy of [0.3, 0.45, 0.6]) notes.push(await feed([{ side: "Right", cx: 0.3, cy }], 450));
  await shoot("snap");
  const inScale = notes.every((n) => n && Number.isInteger(n.note) && [9, 0, 2, 4, 7].includes(((n.note % 12) + 12) % 12) && Math.abs(n.hz - 440 * Math.pow(2, (n.note - 69) / 12)) < 0.01);
  check("Theremin, snap to notes: A minor pentatonic's notes only, the key and scale shown, the note in its readout",
    set.snap && keyShown && inScale && notes.every((n) => n && n.readout.startsWith("♪ " + Theremin_nameOf(n.note))), JSON.stringify(notes.map((n) => n && [n.note, Math.round(n.hz), n.readout])));
  await choose("thereminSnap", false);
  const remembered = await js(`(JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).theremin || null`);
  check("Theremin: its choices are remembered (not its switch)", remembered && remembered.style === "updown" && remembered.key === 9 && remembered.scale === "minorPentatonic" && remembered.snap === false && remembered.sound === "classic" && !("on" in remembered),
    JSON.stringify(remembered));

  // Ethereal hall: its note rings on in the hall after the hand goes, then dies away; Choir: its voices together.
  await choose("thereminSound", "ethereal");
  const hallNote = await feed([{ side: "Right", cx: 0.3, cy: 0.4 }], 900);
  const ringing = await feed([], 250);
  const after = await js(`new Promise((r) => setTimeout(() => r(Theremin._test.level()), 4500))`);
  const breath = await js("Theremin._test.breath()");
  check("Theremin, Ethereal hall: mostly air, tuned to the note and an octave above it, over a faint tone; still ringing in the hall a moment after the hand goes, then gone",
    hallNote && ringing && hallNote.level > 0.02 && ringing.pitch === null && ringing.level > 0.003 && after < 0.002 && (await js("Theremin._test.voices()")) === 2 &&
      breath.length === 2 && Math.abs(breath[0] - hallNote.hz) < hallNote.hz * 0.03 && Math.abs(breath[1] - 2 * hallNote.hz) < hallNote.hz * 0.06,
    JSON.stringify({ playing: hallNote && [hallNote.level, hallNote.hz], ringing: ringing && ringing.level, after, voices: await js("Theremin._test.voices()"), breath }));
  await choose("thereminSound", "choir");
  const choir = await feed([{ side: "Right", cx: 0.3, cy: 0.4 }], 700);
  check("Theremin, Choir: four voices and one an octave above, playing",
    choir && choir.level > 0.02 && (await js("Theremin._test.voices()")) === 5, JSON.stringify({ level: choir && choir.level, voices: await js("Theremin._test.voices()") }));
  await feed([], 300);
  await choose("thereminSound", "classic");

  // Its sound in recordings: the Record card's video and a camera clip without the microphone, each with a hand playing.
  const recorded = await js(`(async () => {
    const rms = async (blob) => {
      try {
        const a = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await blob.arrayBuffer());
        const d = a.getChannelData(0);
        let s = 0;
        for (let i = 0; i < d.length; i++) s += d[i] * d[i];
        return { rms: Math.sqrt(s / Math.max(1, d.length)), seconds: a.duration };
      } catch (err) {
        return { error: String(err) };
      }
    };
    const out = {};
    const sound = Theremin.recordingTrack(null);
    VideoRecorder.start({ sources: [document.getElementById("stage")], fps: 30, sound });
    out.mixesDuring = Theremin._test.mixes();
    await window.__thereminFeed([{ side: "Right", cx: 0.3, cy: 0.4 }], 1800);
    const clip = await VideoRecorder.stop();
    out.card = { sound: clip.sound, mime: clip.mimeType, size: clip.blob.size, ...(await rms(clip.blob)) };
    const rec = CameraVideo.start({ canvas: document.getElementById("stage"), fps: 15, audio: false });
    await window.__thereminFeed([{ side: "Right", cx: 0.3, cy: 0.4 }], 1800);
    const c = await rec.stop();
    out.camera = { sound: c.sound, mime: c.mimeType, ...(await rms(c.blob)) };
    out.mixesAfter = Theremin._test.mixes();
    return out;
  })()`);
  check("Theremin's sound in the Record card's video (the hand playing heard in it)",
    recorded.card && recorded.card.sound && recorded.mixesDuring === 1 && recorded.card.rms > 0.01 && recorded.card.seconds > 1, JSON.stringify(recorded.card));
  check("...and in a camera clip started without the microphone (remote recording's, Sentry's), its mix let go after",
    recorded.camera && recorded.camera.sound && recorded.camera.rms > 0.01 && recorded.mixesAfter === 0, JSON.stringify({ camera: recorded.camera, mixesAfter: recorded.mixesAfter }));

  // Off: silent, its options and guides hidden, a camera clip without the microphone silent as before, its sound
  // stopped a moment later.
  await js(`document.getElementById("thereminToggle").click(); true`);
  const off = await js(`(async () => {
    await window.__thereminFeed([{ side: "Right", cx: 0.3, cy: 0.4 }], 300);
    const rec = CameraVideo.start({ canvas: document.getElementById("stage"), fps: 15, audio: false });
    await new Promise((r) => setTimeout(r, 1400));
    const c = await rec.stop();
    await new Promise((r) => setTimeout(r, 600));
    return { playing: Theremin.playing(), bar: document.getElementById("thereminOptions").hidden, layer: document.getElementById("thereminLayer").hidden,
      text: document.getElementById("thereminToggle").textContent, clipSound: c.sound, state: Theremin._test.state(), level: Theremin._test.level() };
  })()`);
  check("Theremin off: silent, its options and guides hidden, clips as before (no sound without the microphone), its sound stopped",
    !off.playing && off.bar && off.layer && off.text === "Theremin: OFF" && off.clipSound === false && off.state === "suspended", JSON.stringify(off));
  await js("if (window.__realSend) Hands.prototype.send = window.__realSend; true");
}
// (theremin.js's note names, for the readout check.)
function Theremin_nameOf(m) {
  return `${["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][((Math.round(m) % 12) + 12) % 12]}${Math.floor(Math.round(m) / 12) - 1}`;
}

async function checkReadableText({ js }) {
  const ocr = await js(`(() => {
    const word = (text, x0, y0, x1, y1) => ({ text, confidence: 90, bbox: { x0, y0, x1, y1 } });
    const scanOf = (...w) => ({ blocks: [{ paragraphs: [{ lines: [{ words: w }] }] }] });
    const hand = { x: 300, y: 200, w: 220, h: 260 };
    ReadableText.clear();
    for (let i = 0; i < 3; i++) ReadableText._ingest(scanOf(word("OK", 380, 300, 430, 330), word("12:30", 60, 40, 160, 80)), 1280, 720, 1000 + i * 400, [hand]);
    const onHand = ReadableText.getRegions();
    // With Readable text off, only times: a clock (and its AM/PM) but not a sign.
    ReadableText.clear();
    for (let i = 0; i < 3; i++) ReadableText._ingest(scanOf(word("EXIT", 600, 500, 760, 540), word("12:30", 60, 40, 160, 80), word("PM", 168, 40, 210, 80)), 1280, 720, 1000 + i * 400, [], true);
    const onlyTimes = ReadableText.getRegions();
    ReadableText.clear();
    return { onHand, onlyTimes };
  })()`);
  check("Readable text: words read on a hand are ignored, text elsewhere is still kept readable",
    ocr.onHand.length === 1 && ocr.onHand[0].x < 60 && ocr.onHand[0].x + ocr.onHand[0].w > 160, JSON.stringify(ocr.onHand));
  check("Readable text off: a time (with its AM/PM) is still flipped back, other text isn't",
    ocr.onlyTimes.length === 1 && ocr.onlyTimes[0].x < 60 && ocr.onlyTimes[0].x + ocr.onlyTimes[0].w > 210 && ocr.onlyTimes[0].y + ocr.onlyTimes[0].h < 500,
    JSON.stringify(ocr.onlyTimes));
}

  // Square crop, the pause key and the Show keys. From here on the camera's own frames are
  // tracked again (the gesture checks above had stopped them).
async function checkViewsAndKeys({ js }) {
  await js("if (window.__realSend) Hands.prototype.send = window.__realSend; true");
  await new Promise((r) => setTimeout(r, 1500));
  const views = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const key = (k) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    const out = {};
    const before = HandTracker.getCamera();
    document.getElementById("squareToggle").click();
    await sleep(600);
    const sq = HandTracker.getCamera();
    out.square = { cam: sq.width + "x" + sq.height, stage: stage.width + "x" + stage.height, flag: sq.square };
    document.getElementById("squareToggle").click();
    await sleep(600);
    out.unsquare = HandTracker.getCamera().width === before.width;
    let n = 0;
    const off = HandTracker.onHandLandmarks(() => n++);
    key(" ");
    await sleep(300);
    n = 0;
    await sleep(1000);
    out.paused = { frames: n, flag: HandTracker.isPaused(), badge: !document.getElementById("pauseBadge").hidden };
    key(" ");
    await sleep(1000);
    out.resumed = { frames: n, flag: HandTracker.isPaused() };
    const box = () => document.querySelector('[data-show="box"]').classList.contains("active");
    const box0 = box();
    key("1");
    out.boxToggled = box() !== box0;
    key("1");
    key("f");
    out.fpsHidden = document.getElementById("fpsBadge").hidden;
    key("f");
    out.fpsBack = !document.getElementById("fpsBadge").hidden;
    return out;
  })()`);
  check("Square crop tracks the centre square; Space pauses and resumes; the Show keys (1-7, F) switch what's drawn",
    views.square.cam.split("x")[0] === views.square.cam.split("x")[1] && views.square.cam === views.square.stage && views.square.flag && views.unsquare &&
      views.paused.frames === 0 && views.paused.flag && views.paused.badge && views.resumed.frames > 5 && !views.resumed.flag &&
      views.boxToggled && views.fpsHidden && views.fpsBack, JSON.stringify(views));
}

  // Rotate: the picture is turned before tracking; T steps 90° right; an external source's
  // hands are turned with its picture.
async function checkRotate({ js }) {
  const rot = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const before = HandTracker.getCamera();
    rotateSelect.value = "90";
    rotateSelect.dispatchEvent(new Event("change"));
    await sleep(700);
    const r90 = HandTracker.getCamera();
    const out = { before: before.width + "x" + before.height, r90: r90.width + "x" + r90.height, stage90: stage.width + "x" + stage.height };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
    await sleep(500);
    out.afterT = HandTracker.getRotation() + " " + HandTracker.getCamera().width + "x" + HandTracker.getCamera().height;
    out.remembered = JSON.parse(localStorage.getItem("hand-tracker:prefs")).rotations[before.deviceId || "default"];
    // An external source turned 90° right: a point near the top-left of its picture ends up
    // near the top-right, and a distance's x/y turn with it.
    await HandTracker.useExternalSource("Test");
    rotateSelect.value = "90"; // this source's own rotation
    rotateSelect.dispatchEvent(new Event("change"));
    let got = null;
    HandTracker.onHandLandmarks(({ hands }) => { if (hands.length) got = hands[0]; });
    const img = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
    const lm = Array.from({ length: 21 }, (_, i) => ({ x: 0.1 + i * 0.002, y: 0.2 + i * 0.004, z: 0 }));
    HandTracker.pushExternalFrame(img, { multiHandLandmarks: [lm], multiHandedness: [{ label: "Left", score: 0.9 }], extras: [{ score: 0.9, xyz: [100, 50, 800] }] }, performance.now());
    await sleep(100);
    out.ext = { size: HandTracker.getCamera().width + "x" + HandTracker.getCamera().height, wrist: got && [+got.imageLandmarks[0].x.toFixed(3), +got.imageLandmarks[0].y.toFixed(3)], xyz: got && got.distance };
    await HandTrackerApp.backToCamera();
    for (let i = 0; i < 40 && HandTracker.getCamera().source !== "camera"; i++) await sleep(250);
    rotateSelect.value = "0";
    rotateSelect.dispatchEvent(new Event("change"));
    await sleep(500);
    out.back = HandTracker.getRotation() + " " + HandTracker.getCamera().width + "x" + HandTracker.getCamera().height;
    return out;
  })()`);
  const [bw, bh] = rot.before.split("x");
  check("Rotate turns the picture before tracking (remembered per camera; T turns it 90° more); an OAK camera's hands turn with its picture",
    rot.r90 === `${bh}x${bw}` && rot.stage90 === rot.r90 && rot.afterT === `180 ${bw}x${bh}` && rot.remembered === 180 &&
      rot.ext.size === "360x640" && rot.ext.wrist && rot.ext.wrist[0] === 0.8 && rot.ext.wrist[1] === 0.1 && JSON.stringify(rot.ext.xyz) === "[-50,100,800]" &&
      rot.back.startsWith("0 ") && rot.back.endsWith(rot.before), JSON.stringify(rot));
}

// Sentry mode's measuring (sentry.js), on made-up grey pictures: what moved, box by box;
// the whole picture changing at once (the light) isn't movement; a turned camera's grey picture
// turns with it; movement where an animal is (and no person) is left out, and where one was a
// moment ago (a finder misses it now and then), for a few seconds only; an OAK camera's boxes
// turn as its grey picture does; ntfy's link saved as its server is just the server.
function checkSentryMath() {
  global.window = undefined;
  require("../models/kinds.js"); // (the object finder's kinds: Sentry's animals)
  require("../sentry.js");
  const S = globalThis.Sentry._test;
  const pic = (w, h, f) => ({ w, h, data: Uint8Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w))) });
  const still = pic(64, 36, () => 100);
  const corner = pic(64, 36, (x, y) => (x >= 52 && y >= 27 ? 200 : 100)); // the bottom-right corner lit
  const lv = S.levels(S.moved(S.blur(still), S.blur(corner)), 3, 4).map((v) => +v.toFixed(3));
  const light = S.moved(S.blur(still), S.blur(pic(64, 36, () => 170)));
  const t = S.turn(pic(4, 2, (x, y) => y * 4 + x), 90); // rows 0 1 2 3 / 4 5 6 7, turned clockwise
  const mask = S.moved(still, pic(64, 36, (x, y) => (x < 16 ? 200 : 100))); // movement in the left quarter
  const cat = [{ label: "cat", score: 0.8, box: [0, 0, 0.25, 1] }];
  const catAndPerson = [...cat, { label: "person", score: 0.9, box: [0, 0, 0.3, 1] }];
  const left = (objects) => +S.levels(S.withoutAnimals(mask, objects).mask, 1, 4)[0].toFixed(3);
  const out = {
    corner: lv, light, turned: t && `${t.w}x${t.h}:${Array.from(t.data).join(",")}`,
    animals: { none: left([]), cat: left(cat), catAndPerson: left(catAndPerson) },
    mirrored: [S.toCamera(0, true, 16), S.toCamera(17, true, 16), S.toCamera(5, false, 16)],
  };
  // The cat found, then missed for a second (still left out), then gone 4 s (not any more); an OAK
  // camera turned a quarter: its cat along the bottom of its own picture is the left quarter.
  const st = { mask };
  const only = (objects, at, rotation = 0) => S.animalsOnly(st, objects, rotation, new Set(), 0.08, 1, 4, at);
  out.held = [only(cat, 1000), only([], 2000), only([], 5000), only(catAndPerson, 6000)];
  const oak = { mask };
  out.oakTurned = [S.turnBox([0, 0.75, 1, 1], 90).join(), S.animalsOnly(oak, [{ label: "cat", box: [0, 0.75, 1, 1] }], 90, new Set(), 0.08, 1, 4, 0)];
  out.server = [S.serverOnly("https://ntfy.sh/handtracker-abc/", "handtracker-abc"), S.serverOnly("https://ntfy.example.org/ntfy", "handtracker-abc"), S.serverOnly("nonsense", "x")];
  // Its videos at the camera's rate: 60 from a camera running at 60 (its Frame rate 60), else 30.
  out.videoFps = [58, 50, 31, 0].map(globalThis.Sentry.videoFps);
  // A Kinect's depth (mm, 0 = none), 8x4 made 4x2: each pixel the middle of the 2x2 under it, none
  // where fewer than half have a reading. Moved: 6 cm at 2 m, not 6 cm at 3.5 m (its depth coarser
  // there), not a reading coming or going (its shadows). Movement in its picture or its depth.
  const dep = (f) => ({ w: 8, h: 4, data: Uint16Array.from({ length: 32 }, (_, i) => f(i % 8, Math.floor(i / 8))) });
  const grid = S.depthGrid(dep((x, y) => (x < 2 ? [2000, 2010, 1990, 3000][(y % 2) * 2 + (x % 2)] : x < 4 ? (x + y) % 2 ? 0 : 1500 : x < 6 ? (x === 4 && y === 0 ? 1000 : 0) : 3500)), 4, 2);
  out.depthGrid = Array.from(grid.data).join();
  const near = S.depthGrid(dep((x) => (x < 4 ? 2000 : 3500)), 4, 2), moved = S.depthGrid(dep((x) => (x < 4 ? 2060 : 3560)), 4, 2);
  out.depthMoved = Array.from(S.depthMoved(near, moved).data).join();
  out.depthShadow = S.depthMoved(near, S.depthGrid(dep((x) => (x < 2 ? 0 : x < 4 ? 2000 : 3500)), 4, 2)).share;
  out.either = Array.from(S.either({ w: 2, h: 1, data: Uint8Array.from([1, 0]) }, { w: 2, h: 1, data: Uint8Array.from([0, 1]) }).data).join();
  out.turnedDepth = Array.from(S.turn({ w: 2, h: 1, data: Float32Array.from([1234.5, 2000]) }, 90).data).join();
  check("Sentry mode measures movement box by box (only the corner that changed), not the light changing everywhere at once; an OAK camera's turned grey picture turns with it, and its objects' boxes too; movement where an animal is (and no person) is left out, and where one was for a few seconds; ntfy's link as its server is just the server; its videos at the camera's frame rate (60 or 30); a Kinect's depth: the middle reading of each part (none where most have none), moved by 6 cm at 2 m but not at 3.5 m, not where a reading comes or goes, either it or its picture moving, turned keeping its numbers",
    out.corner.slice(0, 11).every((v) => v === 0) && out.corner[11] > 0.5 && out.light === null &&
      out.depthGrid === "2010,1500,0,3500,2010,1500,0,3500" && out.depthMoved === "1,1,0,0,1,1,0,0" && out.depthShadow === 0 &&
      out.either === "1,1" && out.turnedDepth === "1234.5,2000" &&
      out.turned === "2x4:4,0,5,1,6,2,7,3" && out.animals.none === 1 && out.animals.cat === 0 && out.animals.catAndPerson === 1 &&
      out.mirrored.join() === "15,30,5" && out.held.join() === "true,true,false,false" &&
      out.oakTurned[0] === "0,0,0.25,1" && out.oakTurned[1] === true &&
      out.server.join() === "https://ntfy.sh,https://ntfy.example.org/ntfy,https://ntfy.sh" && out.videoFps.join() === "60,60,30,30",
    JSON.stringify(out));
}

// Sentry mode tracking animals (sentry.js, as loaded by checkSentryMath), with a stand-in OAK
// camera whose picture never moves and whose objects are set here, and a stand-in for the second
// look ("same" sees what the camera found). Made sure of first: a cat found for a moment isn't an
// alert, nor one found twice with a gap, nor one the camera isn't sure enough of (under 0.45); one
// found steadily for a second is (its kind on the alert and in ntfy's message), and its video goes
// on while it's there; a raccoon (a kind the model's been taught) is one too. Not a dog where a
// person's found too, nor one as tall as a person (a depth camera's size), nor one the second look
// sees as a person or doesn't see (until it does: "animal" is its word for any), close up around
// the animal's box, nor one without that look (no picture for it, or it broken: the camera alone
// can take a person for an animal), nor one in a box left out. Ignoring animals and tracking them
// go one or the other.
async function checkSentryAnimals() {
  const S = globalThis.Sentry;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const grey = { w: 64, h: 36, data: new Uint8Array(64 * 36).fill(100) };
  const pic = { stand_in: true };
  let objects = null, picture = pic, finderSays = "same";
  const asked = [], boxes = [];
  const view = { key: "check-cam", index: 0, name: "Check cam", grey: () => grey, objects: () => objects, rotation: () => 0, mirrored: () => false, canvas: () => null, frame: () => picture };
  const realSecond = globalThis.SecondLook;
  globalThis.SecondLook = {
    prepare: () => {},
    state: () => (finderSays === "broken" ? { state: "failed", error: "broken" } : { state: "ready", error: "" }),
    find: async (image, box) => {
      asked.push(image);
      boxes.push(box);
      if (finderSays === "broken") throw new Error("broken");
      return finderSays === "same" ? objects || [] : finderSays;
    },
  };
  const saved = {};
  S.init({ prefs: saved, setPref: (k, v) => (saved[k] = v), views: () => [view], host: null, hostName: () => "pi", link: () => "", looking: () => true });
  const n = () => S._test.events.length;
  // Each case afresh: what the camera remembered forgotten (Sentry off and hidden), then on again.
  const afresh = async () => {
    objects = null;
    await S.command({ armed: false, shown: false });
    await S.command({ shown: true, armed: true });
  };
  // -> the alerts made meanwhile
  const during = async (ms, what) => {
    const before = n();
    objects = what;
    await sleep(ms);
    return n() - before;
  };
  const cat = { label: "cat", score: 0.8, box: [0.1, 0.1, 0.3, 0.4] };
  const out = {};
  try {
    await S.command({ shown: true, photo: false, video: false, sound: false, ignoreAnimals: true });
    await S.command({ trackAnimals: true });
    const c = S._test.config();
    out.tracking = { track: c.trackAnimals, ignore: c.ignoreAnimals, objects: S.wantsObjects() };
    await S.command({ armed: true });
    out.wants = S.wantsObjects();
    // A cat found for a moment (one stray find), then nothing; then found twice with a gap.
    out.stray = await during(200, [cat]);
    await afresh();
    out.unsure = await during(1800, [{ ...cat, score: 0.42 }]);
    await afresh();
    out.gapped = (await during(300, [cat])) + (await during(800, [])) + (await during(300, [cat]));
    await afresh();
    // A cat found steadily (the app's finder sees it too): an alert, with its kind.
    const before = n();
    out.steady = await during(1600, [cat]);
    out.alert = n() > before ? { animal: S._test.events[0].animal, camera: S._test.events[0].camera } : null;
    out.state = (S.remoteState().events[0] || {}).animal;
    out.note = S.remoteState().note;
    // ...still there: its video goes on (one alert).
    out.more = await during(600, [cat]);
    out.recording = !!(S._test.per.get("check-cam") || {}).session;
    await afresh();
    out.raccoon = await during(1800, [{ label: "raccoon", score: 0.7, box: [0.5, 0.5, 0.7, 0.8] }]);
    await afresh();
    // A dog where a person's found too (the person's box covers it).
    out.person = await during(1800, [{ label: "dog", score: 0.6, box: [0.42, 0.3, 0.58, 0.7] }, { label: "person", score: 0.7, box: [0.4, 0.05, 0.62, 0.98] }]);
    await afresh();
    // A dog a depth camera measures 1.7 m tall (a person); then one 0.6 m tall is one.
    out.tall = await during(1800, [{ label: "dog", score: 0.7, box: [0.4, 0.05, 0.6, 0.95], xyz: [0, 0, 2500], size: [500, 1700] }]);
    out.tallRemembered = ((S._test.per.get("check-cam") || {}).animals || []).length;
    await afresh();
    out.small = await during(1800, [{ label: "dog", score: 0.7, box: [0.4, 0.5, 0.6, 0.95], xyz: [0, 0, 2500], size: [500, 600] }]);
    await afresh();
    // Without the second look, no alert: no picture for it; then it broken (said so).
    picture = null;
    out.noPicture = await during(1800, [cat]);
    picture = pic;
    await afresh();
    finderSays = "broken";
    out.noFinder = await during(1800, [cat]);
    out.brokenNote = S.remoteState().note;
    await afresh();
    // The second look: it sees a person, then nothing, then an animal (an alert), around the cat's box.
    boxes.length = 0;
    finderSays = [{ label: "person", score: 0.9, box: [0.05, 0.05, 0.35, 0.6] }];
    out.secondPerson = await during(2200, [cat]);
    out.secondAsked = asked.length;
    out.secondPeople = ((S._test.per.get("check-cam") || {}).people || []).length;
    await afresh();
    finderSays = [];
    out.secondNothing = await during(1800, [cat]);
    finderSays = [{ label: "animal", score: 0.6, box: [0.12, 0.12, 0.31, 0.42] }];
    out.secondAgrees = await during(1500, [cat]);
    out.secondPicture = asked.every((a) => a === picture);
    out.secondBoxes = boxes.length > 0 && boxes.every((b) => Array.isArray(b) && b.join() === cat.box.join());
    out.opinion = [S._test.opinion([{ label: "dog", box: [0.1, 0.1, 0.3, 0.4] }], cat.box), S._test.opinion([{ label: "person", box: [0, 0, 0.5, 0.9] }, { label: "animal", box: cat.box }], cat.box), S._test.opinion([{ label: "animal", box: [0.7, 0.7, 0.9, 0.9] }], cat.box), S._test.opinion([{ label: "animal", box: [0.11, 0.1, 0.3, 0.42] }], cat.box)];
    finderSays = "same";
    await afresh();
    // A dog in a box left out isn't one.
    await S.command({ rows: 1, cols: 2, box: { camera: 0, cell: 0, off: true } });
    out.leftOut = await during(1800, [{ label: "dog", score: 0.8, box: [0.1, 0.2, 0.3, 0.6] }]);
    await S.command({ ignoreAnimals: true });
    out.ignoring = { track: S._test.config().trackAnimals, ignore: S._test.config().ignoreAnimals };
    out.ntfy = [S._test.ntfyMessage({ at: Date.UTC(2026, 9, 24, 12, 0, 0), camera: "Head", animal: "cat" }).message, S._test.ntfyMessage({ at: 0, camera: "Head", animal: "elephant" }).message, S._test.ntfyMessage({ at: 0, camera: "Head" }).message];
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    objects = picture = null;
    await S.command({ armed: false, shown: false }).catch(() => {});
    globalThis.SecondLook = realSecond;
  }
  check("Sentry mode tracking animals: only an animal is an alert, made sure of first: not one stray find, nor two with a gap, nor one the camera's less sure of than 0.45; one found steadily for a second is, with its kind on the alert and in ntfy's message (\"A cat at…\"), its video going on while it's there (one alert); a raccoon too. Not a dog where a person's found too, nor one a depth camera measures as tall as a person; the second look looks again first, close up around the animal's box (not while it sees a person, or nothing there, until it sees an animal; none without its look: no picture for it, or it broken, said so); not in a box left out; ignoring animals and tracking them, one or the other",
    !out.error && out.tracking.track === true && out.tracking.ignore === false && out.tracking.objects === false && out.wants === true &&
      out.stray === 0 && out.gapped === 0 && out.unsure === 0 && out.raccoon === 1 && out.steady === 1 && out.alert && out.alert.animal === "cat" && out.state === "cat" && /for animals/.test(out.note) && out.more === 0 && out.recording &&
      out.person === 0 && out.tall === 0 && out.tallRemembered === 0 && out.small === 1 &&
      out.noPicture === 0 && out.noFinder === 0 && /no animal is told of/.test(out.brokenNote) &&
      out.secondPerson === 0 && out.secondAsked >= 1 && out.secondPeople > 0 && out.secondNothing === 0 && out.secondAgrees === 1 && out.secondPicture && out.secondBoxes &&
      out.opinion.join() === "animal,person,,animal" &&
      out.leftOut === 0 && out.ignoring.track === false && out.ignoring.ignore === true &&
      /^A cat at /.test(out.ntfy[0]) && /^An elephant at /.test(out.ntfy[1]) && /^Movement at /.test(out.ntfy[2]),
    JSON.stringify(out));
}

// Sentry mode tracking animals on a camera that doesn't find objects itself (a webcam: its grey
// picture stands in for the one Sentry makes), with a stand-in for the app's object finder (it
// finds what's set here) and for the second look its ⚙ turns on (second-look.js). Off: the app's
// finder's cat found steadily is an alert, as before, with no second look. On: the second look is
// made ready, and it's an alert only once that sees an animal there too, in the same picture; not
// one it sees a person over, nor one it sees nothing at, nor while it isn't ready or doesn't work
// (each said in Sentry's note); ready again, an alert.
async function checkSentrySecondLook() {
  const S = globalThis.Sentry;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const grey = { w: 64, h: 36, data: new Uint8Array(64 * 36).fill(100) };
  const pic = { stand_in: true };
  let objects = null, on = false, says = "same", state = "ready", error = "";
  const asked = [];
  let prepared = 0;
  const view = { key: "check-webcam", index: 0, name: "Check webcam", grey: () => grey, rotation: () => 0, mirrored: () => false, canvas: () => null, frame: () => pic, secondLook: () => on };
  const realFinder = globalThis.ObjectFinder, realSecond = globalThis.SecondLook;
  globalThis.ObjectFinder = { load: async () => {}, loading: () => false, find: async () => objects };
  globalThis.SecondLook = {
    prepare: () => prepared++,
    state: () => ({ state, error }),
    find: async (image) => {
      asked.push(image);
      if (state !== "ready") throw new Error(error || "The second look isn't ready yet.");
      return says === "same" ? objects || [] : says;
    },
  };
  const saved = {};
  S.init({ prefs: saved, setPref: (k, v) => (saved[k] = v), views: () => [view], host: null, hostName: () => "pi", link: () => "", looking: () => true });
  const n = () => S._test.events.length;
  const afresh = async () => {
    objects = null;
    await S.command({ armed: false, shown: false });
    await S.command({ shown: true, armed: true });
  };
  const during = async (ms, what) => {
    const before = n();
    objects = what;
    await sleep(ms);
    return n() - before;
  };
  const cat = { label: "cat", score: 0.8, box: [0.1, 0.1, 0.3, 0.4] };
  const out = {};
  try {
    await S.command({ shown: true, photo: false, video: false, sound: false, trackAnimals: true });
    await S.command({ armed: true });
    out.off = await during(3000, [cat]);
    out.offAsked = asked.length;
    out.offPrepared = prepared;
    await afresh();
    on = true;
    out.on = await during(3000, [cat]);
    out.onAsked = asked.length;
    out.onPicture = asked.length > 0 && asked.every((a) => a === pic);
    out.prepared = prepared > 0;
    out.onNote = S.remoteState().note;
    await afresh();
    says = [{ label: "person", score: 0.9, box: [0.05, 0.05, 0.35, 0.6] }];
    out.person = await during(3000, [cat]);
    out.people = ((S._test.per.get("check-webcam") || {}).people || []).length;
    await afresh();
    says = [];
    out.nothing = await during(3000, [cat]);
    await afresh();
    says = "same";
    state = "loading";
    out.loading = await during(3000, [cat]);
    out.loadingNote = S.remoteState().note;
    await afresh();
    state = "failed";
    error = "its model's download failed (404)";
    out.failed = await during(3000, [cat]);
    out.failedNote = S.remoteState().note;
    state = "ready";
    error = "";
    await afresh();
    out.again = await during(3000, [cat]);
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    objects = null;
    await S.command({ armed: false, shown: false }).catch(() => {});
    globalThis.ObjectFinder = realFinder;
    globalThis.SecondLook = realSecond;
  }
  check("Sentry mode tracking animals on a webcam (no finder of its own): with its second look off, the app's finder's cat found steadily is an alert, as before; on, the second look is made ready and looks at the same picture first: an alert once it sees an animal there too, none when it sees a person over it or nothing there, none while it isn't ready or doesn't work (each said in Sentry's note), and one again once it's ready",
    !out.error && out.off === 1 && out.offAsked === 0 && out.offPrepared === 0 &&
      out.on === 1 && out.onAsked >= 1 && out.onPicture && out.prepared && !/second look/.test(out.onNote) &&
      out.person === 0 && out.people > 0 && out.nothing === 0 &&
      out.loading === 0 && /Getting the second look ready/.test(out.loadingNote) &&
      out.failed === 0 && /The second look didn't work \(its model's download failed \(404\)\): no animal is told of/.test(out.failedNote) && out.again === 1,
    JSON.stringify(out));
}

// Sentry's models (electron/sentry-models.js, sentry-models.js), with a stand-in download: one
// that isn't whole (short, or changed) is refused and not kept; a whole one is kept and used again
// without downloading; a kept copy that's spoilt is downloaded again; a failed download says so; one that fails
// for want of a connection is tried again by itself until there is one, or for as long as its patience lasts.
// Then the real ones in the app (the release's own, downloaded once into the checks' cache, then
// served from here as HAND_TRACKER_SENTRY_MODELS_URL): the object finder and the second look made
// ready on the page, kept in the app's data folder (the second look's model before them deleted),
// the finder looking at a picture and the second look close up around a box in it.
async function checkSentryModels(js) {
  const crypto = require("crypto");
  const http = require("http");
  const { sentryModel } = require("../electron/sentry-models.js");
  const { MODELS, OLD, PATIENCE } = require("../sentry-models.js");
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-models-"));
  const good = Buffer.from("a stand-in model");
  const expect = { name: "stand-in.onnx", url: "https://example.invalid/stand-in.onnx", size: good.length, sha256: sha(good) };
  let body = good, fetched = 0;
  const fake = async () => {
    fetched++;
    return { ok: true, status: 200, arrayBuffer: async () => Uint8Array.from(body).buffer };
  };
  const tryWith = async (fetchFn, want = expect) => {
    try {
      return (await sentryModel(dir, fetchFn, "finder", want)).equals(good) ? "kept" : "other";
    } catch (err) {
      return err.message;
    }
  };
  const out = {};
  let server = null;
  const models = path.join(app.getPath("userData"), "models");
  try {
    body = good.subarray(1);
    out.short = await tryWith(fake);
    body = Buffer.from("a stand-in modeL");
    out.changed = await tryWith(fake);
    out.notKept = !fs.existsSync(path.join(dir, "models", expect.name));
    body = good;
    out.first = await tryWith(fake);
    const n = fetched;
    out.again = (await tryWith(fake)) === "kept" && fetched === n;
    fs.writeFileSync(path.join(dir, "models", expect.name), "spoilt");
    out.spoilt = (await tryWith(fake)) === "kept" && fetched === n + 1;
    let asked = 0;
    out.failed = await tryWith(async () => (asked++, { ok: false, status: 404 }), { ...expect, name: "other.onnx" });
    out.noOnce = asked === 1; // (the server's own no: not asked again)
    const patience = { ...PATIENCE };
    out.patience = patience.ms;
    Object.assign(PATIENCE, { ms: 400, step: 20 });
    const noNet = (times) => async () => {
      if (asked++ < times) throw new Error("net::ERR_NAME_NOT_RESOLVED");
      return fake();
    };
    asked = 0;
    out.gap = (await tryWith(noNet(3), { ...expect, name: "gap.onnx" })) === "kept" && asked === 4;
    asked = 0;
    const t0 = Date.now();
    out.noNet = await tryWith(noNet(Infinity), { ...expect, name: "never.onnx" });
    out.gaveUp = asked > 3 && Date.now() - t0 >= 400 && Date.now() - t0 < 5000;
    Object.assign(PATIENCE, patience);
    out.which = await sentryModel(dir, fake, "other").catch((err) => err.message);
    // The real ones.
    const cache = path.join(os.tmpdir(), "hand-tracker-check-cache");
    for (const m of [MODELS.finder, MODELS.second]) { // (Sentry's: the plant namer's are checked in plant-namer)
      const file = path.join(cache, m.name);
      const have = fs.existsSync(file) ? fs.readFileSync(file) : null;
      if (have && sha(have) === m.sha256) continue;
      const res = await require("electron").net.fetch(m.url);
      const got = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
      if (got && sha(got) === m.sha256) {
        fs.mkdirSync(cache, { recursive: true });
        fs.writeFileSync(file, got);
      } else out.download = `${m.name}: ${res.ok ? "not whole" : res.status}`;
    }
    if (!out.download) {
      server = http.createServer((req, res) => {
        const file = path.join(cache, path.basename(decodeURIComponent(req.url)));
        if (!fs.existsSync(file)) return res.writeHead(404).end();
        res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(fs.readFileSync(file));
      });
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      process.env.HAND_TRACKER_SENTRY_MODELS_URL = `http://127.0.0.1:${server.address().port}/`;
      fs.mkdirSync(models, { recursive: true });
      for (const old of OLD) fs.writeFileSync(path.join(models, old), "the model before");
      out.page = await js(`(async () => {
        const t0 = performance.now();
        await ObjectFinder.load();
        await SecondLook.prepare(true);
        const s = SecondLook.state(), f = ObjectFinder.state();
        if (s.state !== "ready" || f.state !== "ready") return { second: s, finder: f };
        const readyMs = Math.round(performance.now() - t0);
        const pic = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
        const g = pic.getContext("2d");
        g.fillStyle = "#6a7a5a";
        g.fillRect(0, 0, 640, 360);
        g.fillStyle = "#c8b090";
        g.fillRect(260, 120, 120, 200);
        const t1 = performance.now();
        const found = await ObjectFinder.find(pic);
        const findMs = Math.round(performance.now() - t1);
        const t2 = performance.now();
        const close = await SecondLook.find(pic, [0.4, 0.33, 0.6, 0.9]);
        const inside = close.every((o) => o.box.every((v) => v >= 0 && v <= 1) && (o.label === "person" || o.label === "animal"));
        return { second: s.state, finder: f.state, readyMs, found: Array.isArray(found), findMs, close: Array.isArray(close), inside, closeMs: Math.round(performance.now() - t2) };
      })()`);
      out.keptByApp = [MODELS.finder, MODELS.second].every((m) => fs.existsSync(path.join(models, m.name)));
      out.oldGone = OLD.every((old) => !fs.existsSync(path.join(models, old)));
    }
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (server) server.close();
    delete process.env.HAND_TRACKER_SENTRY_MODELS_URL;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const p = out.page || {};
  check("Sentry's models: a download that isn't whole (short, or changed) is refused and not kept; a whole one is kept and used again without downloading; a kept copy that's spoilt is downloaded again; a failed download says so; one without a connection is tried again by itself for up to a minute; the real ones (13 MB and 9 MB, checked) are made ready on the page and kept in the app's data folder, the second look's model before them deleted; the object finder looks at a picture, the second look close up around a box in it",
    !out.error && /didn't download whole/.test(out.short) && /didn't download whole/.test(out.changed) && out.notKept && out.first === "kept" && out.again && out.spoilt && /download failed \(404\)/.test(out.failed) && out.noOnce && out.patience === 60000 && out.gap && /NAME_NOT_RESOLVED/.test(out.noNet) && out.gaveUp && /no such model/.test(out.which) &&
      !out.download && p.second === "ready" && p.finder === "ready" && p.found && p.close && p.inside && out.keptByApp && out.oldGone,
    JSON.stringify(out));
}

// The models the website has copies of (the plant namer's and its names, Sign Reader's), from the checks' cache (filled
// once from their releases, each file checked), served from here as the apps' HAND_TRACKER_SENTRY_MODELS_URL.
async function serveModels() {
  const crypto = require("crypto");
  const http = require("http");
  const { MODELS } = require("../sentry-models.js");
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const cache = path.join(os.tmpdir(), "hand-tracker-check-cache");
  for (const m of Object.values(MODELS).filter((m) => m.site)) {
    const file = path.join(cache, m.name);
    const have = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (have && sha(have) === m.sha256) continue;
    const res = await require("electron").net.fetch(m.url);
    const got = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    if (!got || sha(got) !== m.sha256) throw new Error(`${m.name}: ${res.ok ? "not whole" : res.status}`);
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(file, got);
  }
  const server = http.createServer((req, res) => {
    const file = path.join(cache, path.basename(decodeURIComponent(req.url)));
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.HAND_TRACKER_SENTRY_MODELS_URL = `http://127.0.0.1:${server.address().port}/`;
  return { cache, close: () => (server.close(), delete process.env.HAND_TRACKER_SENTRY_MODELS_URL) };
}
// The website, built with its own copies of those models (build-web.js --website), served from here: { url, top (its first
// page), asked (which of the models' files were), close }. Built once for the checks that look at it.
let builtSite = null;
async function serveSite(cache) {
  if (!builtSite) {
    const site = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-site-"));
    const built = spawnSync(process.execPath, [path.join(__dirname, "build-web.js"), "--out", site, "--website", cache], { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    if (built.status !== 0) throw new Error(`the website's build: ${(built.stderr || built.stdout || "").slice(-400)}`);
    builtSite = site;
  }
  const site = builtSite, asked = [];
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };
  const server = require("http").createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://site").pathname);
    const file = path.normalize(path.join(site, rel === "/" ? "index.html" : rel));
    if (!file.startsWith(site + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
    if (/^\/(plant|sign)-models\//.test(rel)) asked.push(rel);
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }).end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/`, top: fs.readFileSync(path.join(site, "index.html"), "utf8"), asked, close: () => server.close() };
}
// (a window's page: full screen there stays inside the window, which is hidden)
const OWN_PAGE = { preload: path.join(__dirname, "..", "electron", "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false, disableHtmlFullscreenWindowResize: true };

// The plant namer's worker by itself, its model stood in for: photo n's shares are shares[n]. What it adds up is worked out
// here again, from its names file and plant-places.js as they are, which have to be of the model the app has now.
async function checkPlantSums() {
  const vm = require("vm");
  const { MODELS } = require("../sentry-models.js");
  const out = {};
  const models = await serveModels();
  try {
    const names = JSON.parse(fs.readFileSync(path.join(models.cache, MODELS.plantNames.name), "utf8")), K = names.kinds.length;
    const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    const waiting = new Map(), loads = [];
    let id = 0;
    const sparse = (list) => Float32Array.from({ length: K }, (_, i) => list[i] || 0);
    const shares = [sparse({ 5: 0.6, 900: 0.3, 25000: 0.1 }), sparse({ 900: 0.5, 5: 0.02, 77: 0.48 }), sparse({ 25000: 1 })];
    const ctx = vm.createContext({ URL, Blob, atob, location: { href: "app://hand-tracker/plant-namer-worker.js" }, fetch: async () => { throw new Error("not here"); },
      ort: { env: { wasm: {} }, Tensor: function (_type, data) { this.data = data; }, InferenceSession: { create: async () => ({ inputNames: ["x"], outputNames: ["y"],
        // (the first photo takes the longest: the answers come in the order asked all the same)
        run: async ({ x }) => (await new Promise((r) => setTimeout(r, 30 - 10 * Math.round(x.data[0] * 255))), { y: { data: shares[Math.round(x.data[0] * 255)] } }) }) } },
      importScripts: (...files) => { for (const f of files) if (!/ort|wasm-memory/.test(f)) (loads.push(f), vm.runInContext(read(f), ctx)); },
      postMessage: (m) => (waiting.get(m.id)(m), waiting.delete(m.id)) });
    ctx.self = ctx;
    vm.runInContext(read("plant-namer-worker.js"), ctx);
    const ask = (msg) => new Promise((resolve) => (waiting.set(++id, resolve), ctx.onmessage({ data: { id, ...msg } })));
    const photo = (n) => ({ pixels: Object.assign(new Uint8ClampedArray(224 * 224 * 4), { 0: n }).buffer });
    const bay = names.kinds.map((k) => k[6]);
    await ask({ model: new ArrayBuffer(8), weights: new Float32Array(bay).buffer, limits: names.answer, genus: new Int32Array(names.kinds.map((k) => k[4])).buffer,
      family: new Int32Array(names.kinds.map((k) => k[5])).buffer, genera: names.genera.length, families: names.families.length });
    // (what it should say of these photos with these weights)
    const said = (list, w) => {
      const s = Array.from({ length: K }, (_, i) => (list.length === 1 ? list[0][i] : Math.max(0, list.reduce((a, p) => a * Math.max(p[i], 1e-4), 1) ** (1 / list.length) - 1e-4)) * w[i]);
      const sum = s.reduce((a, b) => a + b, 0), best = s.indexOf(Math.max(...s));
      const inGenus = s.reduce((a, b, i) => a + (names.kinds[i][4] === names.kinds[best][4] ? b : 0), 0);
      return { best, share: s[best] / sum, genus: inGenus / sum };
    };
    const same = (r, list, w) => {
      const e = said(list, w);
      return r.ok && r.photos === list.length && r.top[0][0] === e.best && Math.abs(r.top[0][1] - e.share) < 1e-4 && r.genus[1] >= e.genus - 1e-4 && r.top.length === 5;
    };
    out.alone = same(await ask(photo(0)), [shares[0]], bay) && !loads.length;
    const [first, both] = await Promise.all([ask({ ...photo(0), keep: "a" }), ask({ ...photo(1), together: ["a", "never kept"] })]);
    out.together = first.photos === 1 && same(both, [shares[0], shares[1]], bay);
    ctx.PlantPlaces || vm.runInContext(read("plant-places.js"), ctx);
    const P = ctx.PlantPlaces;
    out.file = P.model === names.model && P.kinds === K && MODELS.plants.name.startsWith(names.model) && Object.keys(P.places).join() === "california,north-america";
    out.places = {};
    for (const [place, p] of Object.entries(P.places)) {
      const bytes = Buffer.from(p.weights, "base64"), w = [...bytes].map((b) => Math.exp(p.low + p.step * b)), mean = w.reduce((a, b) => a + b, 0) / K;
      const went = await ask({ place }), r = await ask({ ...photo(1), together: ["a"] });
      out.places[place] = went.ok && bytes.length === K && Math.abs(mean - 1) < 0.02 && same(r, [shares[0], shares[1]], w) && r.place === place && JSON.stringify(r.limits) === JSON.stringify(p.answer) &&
        ["species", "genus", "family"].every((l) => p.answer[l] > 0.1 && p.answer[l] < 1);
    }
    out.unknown = (await ask({ place: "the moon" })).error;
    await ask({ place: null });
    await ask({ forget: ["a"] });
    const after = await ask({ ...photo(1), together: ["a"] });
    out.back = same(after, [shares[1]], bay) && after.place === null && JSON.stringify(after.limits) === JSON.stringify(names.answer);
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    models.close();
  }
  check("The plant namer's worker: several photos of a plant named together (each kind's geometric mean, less the floor), in the order asked; plant-places.js is of the app's model, and California's and North America's weights and limits are used as it has them; a place it doesn't know refused; a photo let go is out",
    !out.error && out.alone && out.together && out.file && out.places.california && out.places["north-america"] && /doesn't know that place/.test(out.unknown || "") && out.back, JSON.stringify(out));
}

// The plant namer, a beta (plant-namer.js; the user, 2026-11-29: "put it into the app for testing purposes", "Call it beta"):
//  - Hand Tracker's page (2026-12-23: its card gone to a page of its own): More settings' switch, for the 🌿 on its
//    cameras, off at first; its model and names made ready; a photo it was never trained on (CC0, from iNaturalist:
//    Pacific poison oak, fixtures/poison-oak-cc0.jpg, https://www.inaturalist.org/observations/411656777, photo
//    757334649, no rights reserved) named, its middle and a spot (mirrored).
//  - Plant & Fungus Namer's page (plant-namer.html, linked at the top; the user: "make the window for the plant namer
//    taller with a fullscreen that opens up when you tap on it"): the photo opened in its tall window and named by
//    itself; a click there opens it full screen, and there names the spot clicked; ✕ and Escape go back to the window;
//    a video named as it plays, not over and over while it's paused, a spot clicked while it's busy named next; the
//    camera, let go when its ✕ closes it; what can't be opened said.
//  - Several photos of the same plant there, named together ("＋ Another photo", with a video or the camera "＋ Keep this
//    view"), and its menu Where you are, which Hand Tracker's page follows (the user, 2026-12-23, asked which to add:
//    "Several photos of a plant (Recommended),Choose where you are (Recommended)"); the worker's sums for both, with a
//    stand-in for the model whose shares are known.
//  - Sentry's cameras: 🌿 on a tile, and remote recording's page asking the computer (its own switch, in Device
//    settings), the request checked.
//  - The website: the page there, with the site's own copy of the model.
async function checkPlantNamer(js) {
  await checkPlantSums();
  const { MODELS } = require("../sentry-models.js");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  let models = null, win = null, own = null, base = "", key = "", wasOn = true, site = null, siteWin = null;
  const post = (body) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    models = await serveModels();
    const cache = models.cache;
    const fixture = path.join(__dirname, "fixtures", "poison-oak-cc0.jpg");
    const photo = fs.readFileSync(fixture).toString("base64");
    const clip = path.join(outDir, "plant-clip.webm");
    const made = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-framerate", "10", "-t", "3", "-i", fixture, "-vf", "scale=360:640,format=yuv420p", "-c:v", "libvpx", "-b:v", "800k", clip], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`the test video: ${(made.stderr || "").slice(-300)}`);
    Object.assign(out, await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const out = {};
      const link = $("plantsLink");
      out.link = { shown: !!(link && link.offsetParent), href: link && link.getAttribute("href"), text: link && link.textContent };
      out.noCard = !$("plantCard");
      out.offAtFirst = $("plantNamerToggle").textContent === "Plant namer on cameras (beta): OFF" && !PlantNamer.enabled();
      $("plantNamerToggle").click();
      out.turnsOn = $("plantNamerToggle").textContent === "Plant namer on cameras (beta): ON" && PlantNamer.enabled();
      const t0 = performance.now();
      await PlantNamer.prepare(true);
      await until(() => PlantNamer.state().state !== "loading", 60000);
      out.state = PlantNamer.state();
      out.readyMs = Math.round(performance.now() - t0);
      const img = new Image();
      img.src = "data:image/jpeg;base64,${photo}";
      await img.decode();
      const t1 = performance.now();
      const r = await PlantNamer.name(img);
      out.nameMs = Math.round(performance.now() - t1);
      out.middle = { answer: r.answer, top: r.guesses && r.guesses[0], n: r.guesses && r.guesses.length, region: r.region, fungus: r.fungus };
      const s = await PlantNamer.name(img, { spot: [0.9, 0.1], mirrored: true });
      const side = Math.min(img.naturalWidth, img.naturalHeight) / 2;
      out.spot = { region: s.region, n: s.guesses.length, rightEdge: s.region[2] === 1 && s.region[1] === 0 && Math.abs((s.region[3] - s.region[1]) * img.naturalHeight - side) < 1 && Math.abs((s.region[2] - s.region[0]) * img.naturalWidth - side) < 1 };
      out.html = PlantNamerUI.html(r);
      return out;
    })()`));
    // Plant & Fungus Namer's page, in a window of its own as the app opens it.
    own = new BrowserWindow({ show: false, width: 940, height: 960, webPreferences: OWN_PAGE });
    await own.loadURL("app://hand-tracker/plant-namer.html");
    out.own = await withLimit(own.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 50) { const v = fn(); if (v) return v; await sleep(50); } return null; };
      const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const give = (file) => {
        const dt = new DataTransfer();
        dt.items.add(file);
        $("plantFile").files = dt.files;
        $("plantFile").dispatchEvent(new Event("change"));
      };
      const res = () => ((document.querySelector("#plantView .pn-result") || {}).textContent || "").trim();
      const bar = () => [...document.querySelectorAll("#plantView .pn-bar button")].filter((b) => b.offsetParent).map((b) => b.textContent).join();
      const overlay = () => document.querySelector("#plantView .pn-overlay");
      const click = (el, x, y) => {
        const r = PlantNamerUI.shownRect(el);
        overlay().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: r.left + r.width * x, clientY: r.top + r.height * y }));
      };
      const close = () => document.querySelector("#plantView .pn-close").click();
      const st = () => PlantsPage.state();
      await until(() => window.PlantsPage);
      const out = { title: document.title, back: !!document.querySelector("a.back-link"), ownApp: PlantsPage.ownApp, start: !$("plantStart").hidden && $("plantTools").hidden && !overlay() };
      const calls = [];
      const real = PlantNamer.name;
      let slow = 0;
      PlantNamer.name = async (el, o = {}) => {
        calls.push(o.spot || "middle");
        if (slow) await sleep(slow);
        return real.call(PlantNamer, el, o);
      };
      // A photo: named by itself; the window tall; a click opens it full screen (and names nothing), there a spot; back.
      give(new File([bytes("${photo}")], "poison-oak.jpg", { type: "image/jpeg" }));
      out.photo = await until(() => /%/.test(res()) && res(), 60000);
      const tall = $("plantBox").getBoundingClientRect();
      out.tall = { share: tall.height / innerHeight, scrolls: document.documentElement.scrollWidth > innerWidth };
      out.windowBar = bar();
      const before = calls.length;
      click($("plantPhoto"), 0.25, 0.25);
      await sleep(400);
      const f = $("plantBox").getBoundingClientRect();
      out.full = { on: st().full, fills: f.left === 0 && f.top === 0 && Math.round(f.width) === innerWidth && Math.round(f.height) === innerHeight, named: calls.length - before, bar: bar(), back: !!(history.state && history.state.plantFull) };
      click($("plantPhoto"), 0.25, 0.5);
      const pic = PlantNamerUI.shownRect($("plantPhoto")), sq = document.querySelector("#plantView .pn-square");
      out.square = await until(() => {
        const q = sq.getBoundingClientRect();
        return !sq.hidden && Math.abs(q.width - Math.min(pic.width, pic.height) / 2) < 3 && q.left - pic.left < pic.width * 0.05 ? [q.left - pic.left, q.top - pic.top, q.width] : null;
      }, 10000);
      out.spotAsked = JSON.stringify(calls[calls.length - 1].map((n) => Math.round(n * 100) / 100));
      close();
      out.window = !!(await until(() => !st().full && !(history.state && history.state.plantFull), 4000)) && st().mode === "photo" && !!overlay();
      click($("plantPhoto"), 0.5, 0.5);
      const again = st().full;
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      out.escape = again && !!(await until(() => !st().full && !(history.state && history.state.plantFull), 4000)) && st().mode === "photo";
      close();
      out.closed = st().mode === null && !overlay() && !$("plantStart").hidden && !$("plantPhoto").hasAttribute("src");
      // Several photos of the same plant: "＋ Another photo" asks for pictures, several at once; one that can't be opened is
      // said, the one shown is kept beside, both named together, the window still the window; ✕ on it leaves it out; another
      // photo opened is another plant. What's kept is named as the photo itself is.
      const input = $("plantFile"), asks = [];
      input.click = () => asks.push([input.multiple, input.accept].join());
      const strip = () => document.querySelector("#plantView .pn-strip"), thumbs = () => [...strip().querySelectorAll(".pn-thumb")], more = () => strip().querySelector(".pn-more");
      const answered = (re) => until(() => overlay() && !overlay().classList.contains("pn-busy") && re.test(res()) && res());
      const alone = /^(?!.*together).*%/;
      const whole = new File([bytes("${photo}")], "poison-oak.jpg", { type: "image/jpeg" });
      give(whole);
      await answered(alone);
      const of = async (image) => (await real.call(PlantNamer, image)).answer.share;
      const lower = Object.assign(document.createElement("canvas"), { width: 281, height: 250 });
      lower.getContext("2d").drawImage($("plantPhoto"), 0, -250);
      const other = new File([await new Promise((r) => lower.toBlob(r, "image/jpeg", 0.95))], "lower.jpg", { type: "image/jpeg" });
      const several = { before: thumbs().length === 0 && more().textContent, cut: Math.abs((await of($("plantPhoto"))) - (await of(PlantNamer.cut($("plantPhoto"))))) < 0.002 };
      more().click();
      const dt = new DataTransfer();
      for (const f of [new File(["x"], "broken.jpg", { type: "image/jpeg" }), other]) dt.items.add(f);
      input.files = dt.files;
      input.dispatchEvent(new Event("change"));
      several.two = await answered(/2 photos together/);
      const small = thumbs()[0].getBoundingClientRect(), low = document.querySelector("#plantView .pn-result").getBoundingClientRect(), box = $("plantView").getBoundingClientRect();
      several.kept = { ...st(), shown: $("plantPhoto").naturalHeight, thumbs: thumbs().length, said: strip().textContent };
      several.over = small.width >= 44 && small.bottom <= low.top && small.top >= box.top && low.bottom <= box.bottom;
      thumbs()[0].click();
      several.out = !!(await answered(alone)) && { ...st(), thumbs: thumbs().length };
      more().click();
      give(whole);
      await answered(/2 photos together/);
      document.querySelector('#plantTools [data-plant="open"]').click();
      give(whole);
      several.anew = !!(await answered(alone)) && { ...st(), thumbs: thumbs().length };
      several.asks = asks.join("|");
      out.several = several;
      // Where you are: the Bay Area unless another's picked; what's shown is named again for there, the page's numbers its own.
      const where = $("plantPlace");
      const pickPlace = async (id) => {
        where.value = id;
        where.dispatchEvent(new Event("change"));
        await until(() => PlantNamer.place() === id, 5000);
        const r = await real.call(PlantNamer, $("plantPhoto"));
        const said = await answered(new RegExp("Pacific poison oak.*?" + Math.round(r.answer.share * 100) + "%"));
        return { place: r.place, share: r.answer.share, said: !!said, numbers: ["plantWhere", "plantFirst", "plantFive"].map((i) => $(i).textContent).join("|"), stored: localStorage.getItem("plants.place") };
      };
      out.places = { menu: [...where.options].map((o) => o.textContent).join(), first: where.value, bay0: await of($("plantPhoto")), ca: await pickPlace("california"), na: await pickPlace("north-america"), bay: await pickPlace("bay-area") };
      close();
      // A video: named as it plays; a spot clicked while it's still looking is named next; paused, named once; moved, again.
      give(new File([bytes("${fs.readFileSync(clip).toString("base64")}")], "clip.webm", { type: "video/webm" }));
      out.video = await until(() => st().mode === "video" && /%/.test(res()) && res());
      out.firstOfVideo = /poison oak/i.test(out.video || "");
      out.videoRow = !$("plantVideoRow").hidden && !$("plantSeek").disabled && /^0:0\\d \\/ 0:0\\d$/.test($("plantTime").textContent);
      // "＋ Keep this view", up to five: named together with the picture that plays on.
      const keepLabel = more().textContent;
      more().click();
      const two = await answered(/2 views together/);
      out.views = { label: keepLabel, two: !!two, ...st(), live: document.querySelector("#plantView .pn-live").getAttribute("aria-pressed") };
      for (let i = 0; i < 4; i++) more().click();
      out.views.most = !!(await answered(/6 views together/)) && st().kept === 5 && !more();
      for (let i = 0; i < 5; i++) thumbs()[0].click();
      out.views.none = !!(await answered(alone)) && st().kept === 0 && !!more();
      slow = 500;
      PlantsPage.openFull();
      await until(() => overlay().classList.contains("pn-busy"), 6000);
      const at = calls.length;
      click($("plantVideo"), 0.75, 0.25);
      const busy = overlay().classList.contains("pn-busy");
      await until(() => calls.length > at, 4000);
      out.tapWhileBusy = busy && Array.isArray(calls[at]) && Math.abs(calls[at][0] - 0.75) < 0.02;
      slow = 0;
      await sleep(900);
      out.spotStays = calls.length === at + 1 && document.querySelector("#plantView .pn-live").getAttribute("aria-pressed") === "false";
      document.querySelector("#plantView .pn-live").click();
      $("plantPause").click();
      await until(() => $("plantVideo").paused, 3000);
      await sleep(1700);
      const quiet = calls.length;
      await sleep(2400);
      out.pausedQuiet = $("plantVideo").paused && calls.length === quiet;
      $("plantSeek").value = $("plantVideo").currentTime < 1.5 ? "800" : "200";
      $("plantSeek").dispatchEvent(new Event("input"));
      out.movedNamed = !!(await until(() => calls.length > quiet, 6000));
      close();
      await until(() => !st().full, 3000);
      close();
      out.videoClosed = st().mode === null && $("plantVideoRow").hidden && !$("plantVideo").hasAttribute("src");
      // The camera: its picture (a mirror: it faces you), named as it goes; its ✕ lets it go.
      document.querySelector('#plantStart [data-plant="camera"]').click();
      await until(() => st().mode === "camera" && /%|Not sure/.test(res()));
      out.camera = { ...st(), said: res().slice(0, 40), mirrored: $("plantVideo").classList.contains("mirrored"), bar: bar(), last: localStorage.getItem("plants.last") };
      close();
      out.cameraOff = !st().camera && st().mode === null && !$("plantVideo").srcObject && localStorage.getItem("plants.last") === null;
      // What can't be opened is said, in the window.
      give(new File(["x"], "IMG_0001.heic", { type: "image/heic" }));
      out.heic = await until(() => /HEIC/.test($("plantSaid").textContent) && !$("plantStart").hidden && $("plantSaid").textContent, 5000);
      give(new File(["x"], "broken.jpg", { type: "image/jpeg" }));
      out.broken = await until(() => /That photo couldn't be opened/.test($("plantSaid").textContent) && $("plantSaid").textContent, 5000);
      PlantNamer.name = real;
      return out;
    })()`, true), "Plant & Fungus Namer's page");
    // Hand Tracker's page follows the place picked there (its cameras' 🌿), and back.
    const follows = async (id) => {
      await own.webContents.executeJavaScript(`PlantNamer.setPlace(${JSON.stringify(id)})`);
      for (let i = 0; i < 50 && (await js("PlantNamer.place()")) !== id; i++) await sleep(100);
      return js(`(async () => { const c = Object.assign(document.createElement("canvas"), { width: 64, height: 64 }); c.getContext("2d").fillRect(0, 0, 64, 64); return (await PlantNamer.name(c)).place; })()`);
    };
    out.follows = [await follows("california"), await follows("bay-area")].join();
    // Sentry's cameras (Several cameras, with remote recording on): 🌿 on a tile; the page's own 🌿, the computer naming.
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(500);
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      await MultiCamera.start(["oak:SIMULATED-OAK-B"]);
      return { status: s, wasOn };
    })()`);
    wasOn = setup.wasOn;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    let st = null;
    for (let i = 0; i < 100 && !(st && st.cameras && st.cameras.length === 1 && st.cameras[0].fps > 0); i++) {
      await sleep(200);
      st = await (await fetch(base + "/api/state", { headers: { "X-Key": key } })).json();
    }
    out.canName = st && st.plantNamer;
    out.tile = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const b = document.querySelector("#multiCamGrid button.plant");
      const shown = !!b && !b.hidden;
      b.click();
      const ov = await until(() => document.querySelector("#multiCamGrid .multi-cam-pic .pn-overlay"));
      const said = ov && (await until(() => /%|Not sure/.test(ov.querySelector(".pn-result").textContent) && ov.querySelector(".pn-result").textContent));
      if (ov) ov.querySelector(".pn-close").click();
      return { shown, said, closed: !document.querySelector("#multiCamGrid .pn-overlay") };
    })()`);
    const asked = await (await post({ action: "plantName", plant: { index: 0, spot: [0.5, 0.5] } })).json();
    out.asked = { ok: asked.ok, plant: typeof asked.plant === "string" ? JSON.parse(asked.plant) : asked };
    out.notRunning = await (await post({ action: "plantName", plant: { index: 3 } })).json();
    const which = await post({ action: "plantName" });
    out.which = { status: which.status, body: await which.json() };
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-plant-namer", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, the plant namer");
    out.page = await pjs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      await until(() => document.querySelectorAll("#grid .cam").length === 1 && !document.querySelector("#cam0 img").hidden);
      const out = { hiddenAtFirst: document.querySelector("#cam0 button.plant").hidden, panel: !$("plantPanel").hidden };
      $("plantBtn").click();
      out.switched = $("plantBtn").textContent === "On" && !document.querySelector("#cam0 button.plant").hidden;
      document.querySelector("#cam0 button.plant").click();
      const ov = await until(() => document.querySelector("#cam0 .pic .pn-overlay"));
      out.said = ov && (await until(() => /%|Not sure/.test(ov.querySelector(".pn-result").textContent) && ov.querySelector(".pn-result").textContent));
      out.fullStayedShut = $("full").hidden;
      if (ov) ov.querySelector(".pn-close").click();
      out.closed = !document.querySelector("#cam0 .pn-overlay");
      return out;
    })()`);
    // The website (the user: "Website too"): built with its own copy of the model beside the page (build-web.js --website,
    // in parts), served from here, without the app's bridge: its page linked at the top, the model from the site, the photo named.
    site = await serveSite(cache);
    siteWin = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { partition: "check-plant-site", backgroundThrottling: false } });
    await siteWin.loadURL(site.url + "plant-namer.html");
    out.site = await withLimit(siteWin.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const out = { website: !window.desktop && !window.mobile, back: !!document.querySelector("a.back-link"), start: !$("plantStart").hidden };
      PlantsPage.openFile(new File([Uint8Array.from(atob("${photo}"), (c) => c.charCodeAt(0))], "poison-oak.jpg", { type: "image/jpeg" }));
      const said = () => ((document.querySelector("#plantView .pn-answer") || {}).textContent || "");
      out.answer = await until(() => /%/.test(said()) && said(), 60000);
      out.state = PlantNamer.state();
      return out;
    })()`), "the website, the plant namer");
    out.site.linked = /<a id="plantsLink" class="header-link" href="plant-namer.html"/.test(site.top);
    out.site.asked = site.asked.slice();
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win) win.destroy();
    if (own) own.destroy();
    if (siteWin) siteWin.destroy();
    if (site) site.close();
    if (base) await post({ action: "close" }).catch(() => {});
    if (models) models.close();
    await js(`(async () => {
      if (PlantNamer.enabled()) document.getElementById("plantNamerToggle").click();
      if (!${wasOn} && (await desktop.remote.status()).on) document.getElementById("remoteToggle").click();
      return true;
    })()`).catch(() => {});
  }
  const m = out.middle || {}, a = m.answer || {}, t = out.tile || {}, p = out.page || {}, q = (out.asked || {}).plant || {}, w = out.site || {};
  const o = out.own || {}, of = o.full || {}, oc = o.camera || {};
  const sv = o.several || {}, sk = sv.kept || {}, so = sv.out || {}, sa = sv.anew || {}, pl = o.places || {}, vw = o.views || {};
  check("The plant namer (a beta) on Hand Tracker's cameras: its switch in More settings off at first, no card (its page is linked at the top); its model and names made ready on the page; a held-back photo of Pacific poison oak named so (the species, sure), its five guesses; a spot named in a square half the picture's side (mirrored: at its right edge); 🌿 on Several cameras' tiles; remote recording's page: its own switch, 🌿 naming the camera's middle by the computer, the request checked (a camera that isn't running, none named)",
    !out.error && out.link && out.link.shown && out.link.href === "plant-namer.html" && out.link.text === "Plant & Fungus Namer ↗" && out.noCard && out.offAtFirst && out.turnsOn &&
      out.state && out.state.state === "ready" && a.level === "species" && a.name === "Toxicodendron diversilobum" && a.share > 0.8 && m.n === 5 && m.fungus === false &&
      m.region && m.region.length === 4 && out.spot && out.spot.rightEdge && out.spot.n === 5 && /Pacific poison oak/.test(out.html || "") && /safe to eat/.test(out.html || "") &&
      out.canName === true && t.shown && /%|Not sure/.test(t.said || "") && t.closed &&
      out.asked.ok === true && Array.isArray(q.guesses) && q.guesses.length === 5 && Array.isArray(q.region) &&
      out.notRunning.ok === false && /isn't running/.test(out.notRunning.message) && out.which.status === 400 && /Which camera/.test(out.which.body.error) &&
      p.hiddenAtFirst && p.panel && p.switched && /%|Not sure/.test(p.said || "") && p.fullStayedShut && p.closed,
    JSON.stringify({ ...out, html: undefined, own: undefined, site: undefined }));
  check("Plant & Fungus Namer's page: a photo opened in its tall window is named by itself; a click opens it full screen and names nothing, there a click names that spot; ✕ and Escape go back to the window, whose own ✕ closes the photo; a video named as it plays (its first picture already), a spot clicked while it's busy named next and kept, paused named once, moved named again; the camera as a mirror, let go by ✕; a photo it can't open said (HEIC too)",
    !out.error && o.title === "Plant & Fungus Namer" && !o.back && o.ownApp === false && o.start && /Pacific poison oak/.test(o.photo || "") && o.tall && o.tall.share > 0.7 && !o.tall.scrolls &&
      o.windowBar === "⛶ Full screen,✕" && of.on && of.fills && of.named === 0 && of.back && of.bar === "Name the middle,✕" && !!o.square && o.spotAsked === "[0.25,0.5]" && o.window && o.escape && o.closed &&
      o.firstOfVideo && o.videoRow && o.tapWhileBusy && o.spotStays && o.pausedQuiet && o.movedNamed && o.videoClosed &&
      oc.mode === "camera" && oc.camera && oc.mirrored && oc.bar === "⛶ Full screen,Live,✕" && oc.last === "camera" && o.cameraOff && /Save it as a JPEG/.test(o.heic || "") && !!o.broken,
    JSON.stringify(o.title ? o : { error: out.error }));
  check("Several photos of the same plant: ＋ Another photo asks for pictures, several at once; the one shown is kept beside the new one and they're named together, the window still a window; one it can't open is said; ✕ leaves one out, another photo opened is another plant; with a video, ＋ Keep this view, five at most, the naming going on",
    !out.error && sv.before === "＋ Another photo" && sv.cut && /Pacific poison oak/.test(sv.two || "") && sk.kept === 1 && !sk.full && sk.shown === 250 && sk.thumbs === 1 && /couldn't be opened/.test(sk.said || "") && sv.over &&
      so.kept === 0 && !so.full && so.thumbs === 0 && sa.kept === 0 && sa.thumbs === 0 && sv.asks === "true,image/*|true,image/*|false,image/*,video/*" &&
      vw.label === "＋ Keep this view" && vw.two && vw.kept === 1 && !vw.full && vw.live === "true" && vw.most && vw.none,
    JSON.stringify(o.several ? { several: sv, views: vw } : { error: out.error }));
  check("Where you are: the Bay Area unless another's picked; California and North America name what's shown again with their own weights and numbers, remembered; the Bay Area again as before; Hand Tracker's page (its cameras' 🌿) follows",
    !out.error && pl.menu === "Bay Area,California,North America" && pl.first === "bay-area" && pl.ca.place === "california" && pl.ca.said && pl.ca.stored === "california" && /^California\|about 8 times in 10\|/.test(pl.ca.numbers) &&
      pl.na.place === "north-america" && pl.na.said && pl.na.stored === "north-america" && /^North America\|nearly 8 times in 10\|/.test(pl.na.numbers) && pl.na.share < pl.ca.share && pl.ca.share !== pl.bay0 &&
      pl.bay.place === "bay-area" && pl.bay.said && Math.abs(pl.bay.share - pl.bay0) < 1e-6 && /^the Bay Area\|/.test(pl.bay.numbers) && out.follows === "california,bay-area",
    JSON.stringify(o.places ? { places: pl, follows: out.follows } : { error: out.error }));
  check("Plant & Fungus Namer on the website: linked at the top, its page there names the photo with the site's own copy of the model (in its parts) and names",
    !out.error && w.website && w.linked && !w.back && w.start && w.state && w.state.state === "ready" && /Pacific poison oak/.test(w.answer || "") &&
      [...MODELS.plants.parts.map((n) => "/plant-models/" + n), "/plant-models/" + MODELS.plantNames.name].every((u) => (w.asked || []).includes(u)),
    JSON.stringify(w.asked ? w : { error: out.error }));
}

// Sign Reader (sign-reader.html; the user, 2026-12-25: "a mode to understand ASL and that prints out the translation in
// real-time, make it it's own page like the other apps"): its sums and its live reader by themselves, then its page with its
// networks as they are, and with the simulated hand (check-signs.js says what each does); what it was taught kept for the
// next time; the website's page with the site's own copies of the models.
async function checkSignReader(js) {
  await checkSignSums(check);
  checkSignCrops(check);
  const { MODELS } = require("../sentry-models.js");
  const out = {}, errors = [];
  let models = null, own = null, site = null, siteWin = null;
  try {
    models = await serveModels();
    const clip = path.join(outDir, "sign-clip.webm");
    const made = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1080x1920:rate=30:duration=3", "-pix_fmt", "yuv420p", "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1500k", clip], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`the test video: ${(made.stderr || "").slice(-300)}`);
    out.link = await js(`(() => { const a = document.getElementById("signsLink"); return { shown: !!(a && a.offsetParent), href: a && a.getAttribute("href"), text: a && a.textContent }; })()`);
    own = new BrowserWindow({ show: false, width: 940, height: 960, webPreferences: OWN_PAGE });
    own.webContents.on("console-message", (...args) => {
      const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
      if (/^SIGN-STEP /.test(d.message)) console.log(`NOTE  ${d.message} at ${new Date().toLocaleTimeString()}`);
      if (d.level === "error" || d.level === 3) errors.push(d.message.slice(0, 200));
    });
    await own.loadURL("app://hand-tracker/sign-reader.html");
    out.page = await withLimit(own.webContents.executeJavaScript(SIGN_PAGE({ clip: fs.readFileSync(clip).toString("base64") }), true), "Sign Reader's page");
    await own.loadURL("app://hand-tracker/sign-reader.html");
    out.again = await withLimit(own.webContents.executeJavaScript(SIGN_PAGE_AGAIN, true), "Sign Reader's page, again");
    // Its full translation, an add-on: a video gone through, its networks, and the same done by another computer (this one).
    const numbered = path.join(outDir, "sign-numbered.webm");
    const count = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", NUMBERED, "-pix_fmt", "yuv420p", "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1500k", numbered], { encoding: "utf8" });
    if (count.status !== 0) throw new Error(`the numbered video: ${(count.stderr || "").slice(-300)}`);
    await own.loadURL("app://hand-tracker/sign-reader.html");
    const b64 = (f) => fs.readFileSync(f).toString("base64");
    const full = await withLimit(own.webContents.executeJavaScript(FULL_PAGE({ numbered: b64(numbered), networks: false }), true), "Sign Reader's full translation, a video");
    out.full = { ...full, ...(await withLimit(own.webContents.executeJavaScript(FULL_PAGE({ clip: b64(clip) }), true), "Sign Reader's full translation")) };
    out.full.windows = BrowserWindow.getAllWindows().filter((w) => /sign-host/.test(w.webContents.getURL())).length;
    site = await serveSite(models.cache);
    siteWin = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { partition: "check-sign-site", backgroundThrottling: false } });
    await siteWin.loadURL(site.url + "sign-reader.html");
    out.site = await withLimit(siteWin.webContents.executeJavaScript(`(async () => {
      await SignReader.prepare(true);
      const out = { website: !window.desktop && !window.mobile, back: !!document.querySelector("a.back-link"), state: SignReader.state() };
      for (let i = 0; i < 300 && SignReader.state().sentences === "loading"; i++) await new Promise((r) => setTimeout(r, 200));
      if (out.state.state === "ready") out.read = await SignReader.check();
      return out;
    })()`), "the website, Sign Reader");
    out.site.linked = /<a id="signsLink" class="header-link" href="sign-reader.html"/.test(site.top);
    out.site.asked = site.asked.slice();
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    for (const w of [own, siteWin]) if (w && !w.isDestroyed()) w.destroy();
    if (site) site.close();
    if (models) models.close();
  }
  const p = out.page || {}, c = p.camera || {}, f = p.full || {}, [a, b] = p.taught || [], v = p.video || {}, w = out.site || {}, two = p.both || { log: [], looks: [] };
  // (a movement made by a formula, read by the networks: the same on every computer, to the thousandth)
  const had = (r) => !!r && r.sign === 73 && Math.abs(r.sure - 0.1404) < 0.002 && Math.abs(r.letters - 0.6004) < 0.002 && (!MODELS.sentences || /\bmom\b.*\bstore\b/i.test(r.sentence || ""));
  const steps = (t) => t && t.stop === "Stop" && t.go === "Record it 3 times" && ["1 of 3: Now make the sign", "1 of 3: Recording", "2 of 3: Now make", "3 of 3: Recording"].every((s) => t.told.some((x) => x.startsWith(s)));
  check("Sign Reader's page: linked at the top; the camera opens in its tall window; a click opens it full screen, ✕ and Escape go back to the window, whose own ✕ lets the camera go; a camera that stops by itself is opened again, and told if it stops again; its two networks and the face and body finder get ready and read a movement made by a formula as they should; the 250 signs listed",
    !out.error && out.link && out.link.shown && out.link.href === "sign-reader.html" && out.link.text === "Sign Reader ↗" && p.title === "Sign Reader" && !p.back && p.ownApp === false && p.start && p.known === 250 && /\d+ MB/.test(p.size || "") &&
      c.mode === "camera" && c.on && c.tall > 0.6 && !c.scrolls && c.tools && c.start && c.last === "camera" && f.on && f.fills && f.back && p.window && p.escape && p.closed && p.stopped && p.stopped.again && p.stopped.first === "ended" && !p.stopped.said && /^The camera stopped/.test(p.stopped.told || "") && p.stopped.refused === "Cluster Call has the camera." && p.state && p.state.state === "ready" && had(p.read) && !errors.length,
    JSON.stringify(out.error ? { error: out.error } : { link: out.link, ...p, taught: undefined, both: undefined, video: undefined, errors }));
  check("Signs you teach it: a word asked for first, then three recordings, said step by step over the picture; made one after the other, two taught signs are read as their words, in the captions as they come and then in the list (and as a sentence, once that model's there); another movement isn't taken for them; both still there the next time, taken out only after a yes",
    !out.error && p.noWord === "Type what the sign means first." && steps(a) && steps(b) && /^It knows “mom” now/.test(a.said) && p.list === "mom,store" && two.log.length === 1 && two.log[0].words === "mom store" && two.looks.some((l) => /\?/.test(l)) && two.looks.includes("mom store") &&
      two.shown && two.logBox && (!MODELS.sentences || (/\bmom\b.*\bstore\b/i.test(two.sentence) && two.li.includes(two.sentence))) && !/mom|store/.test(p.other || "") &&
      out.again && out.again.log === 0 && out.again.kept === "mom,store" && out.again.said === "mom,store" && out.again.one === "store" && out.again.none && out.again.asked.length === 3 && /Take out the sign “mom”\?/.test(out.again.asked[0]),
    JSON.stringify(out.error ? { error: out.error } : { noWord: p.noWord, taught: p.taught, list: p.list, both: p.both, other: p.other, again: out.again }));
  check("Sign Reader's videos: played at their own speed with a smaller copy of a big one looked at, the time and a pause beside it, what's signed at its end read before it closes, flipped with a tick; a file that isn't a video is said",
    !out.error && v.mode === "video" && v.row && /^0:0\d \/ 0:03/.test(v.time || "") && v.pause === "❚❚ Pause" && v.copy === "720x1280" && v.speed > 0.6 && v.ended === "▶ Play" && v.read === "mom" && v.closed && /couldn't be opened here/.test(p.broken || ""),
    JSON.stringify(out.error ? { error: out.error } : { video: v, broken: p.broken }));
  judgeFull(check, out.full, { where: "a computer", error: out.error });
  const far = out.full || {}, there = far.there || {}, lost = far.lost || {};
  check("...and one of the user's own computers does it for another device: added by its address and its code (asked for), picked from then on; this computer does it in a window nobody sees, from small pictures of the hands and the face alone, reads the same, and lets go of it; gone in the middle of a video, this device does it by itself; once it's gone, this device is offered",
    !out.error && far.noCode === "It asks for its code." && / does it from now on, whenever it can be reached\.$/.test(far.added || "") && far.where && far.where.shown && far.where.picked && far.where.options === 2 &&
      there.right && lost.begun === `${(/^(\S+) does it/.exec(far.added) || [])[1]} is getting ready…` && / stopped answering: this device does it now…$/.test(lost.told || "") && lost.said === "Nobody was seen signing in it." && !lost.doing &&
      far.gone && far.gone.options === 1 && far.gone.buttons === "fullOpen,fullRemove" && far.windows === 0,
    JSON.stringify(out.error ? { error: out.error } : { noCode: far.noCode, added: far.added, where: far.where, there, lost, gone: far.gone, windows: far.windows }));
  check("Sign Reader on the website: linked at the top, its page there gets ready with the site's own copies of the models and reads the same",
    !out.error && w.website && w.linked && !w.back && w.state && w.state.state === "ready" && had(w.read) && ["signs", "spelling"].every((k) => (w.asked || []).includes("/" + MODELS[k].site)),
    JSON.stringify(out.error ? { error: out.error } : w));
}

// Sentry mode's alerts through ntfy (electron/ntfy.js), to a stand-in server: what the page asks
// is checked (topic, server, link), the text goes in the address (any language's letters), and
// a photo is sent as the body.
async function checkNtfy() {
  const { cleanNtfy, sendNtfy } = require("../electron/ntfy.js");
  const sent = [];
  const fake = async (url, opts) => {
    sent.push({ url, method: opts.method, bytes: Buffer.from(opts.body).length });
    return { ok: true, json: async () => ({}) };
  };
  const refuse = (r) => {
    try {
      cleanNtfy(r);
      return false;
    } catch {
      return true;
    }
  };
  const base = { server: "https://ntfy.sh", topic: "handtracker-abc123", title: "Sentry: Tête", message: "Movement at 14:32:05.", tags: "rotating_light", priority: 4, click: "http://pi.tail1234.ts.net:47821" };
  await sendNtfy(cleanNtfy(base), fake);
  await sendNtfy(cleanNtfy({ ...base, photo: new Uint8Array([0xff, 0xd8, 1, 2, 3]), filename: "Sentry_Head.jpg", click: "javascript:alert(1)" }), fake);
  const [text, photo] = sent;
  const q = (u) => new URL(u).searchParams;
  const out = {
    text: { method: text.method, path: new URL(text.url).pathname, title: q(text.url).get("title"), click: q(text.url).get("click"), priority: q(text.url).get("priority") },
    photo: { method: photo.method, bytes: photo.bytes, message: q(photo.url).get("message"), filename: q(photo.url).get("filename"), click: q(photo.url).get("click") },
    refused: [refuse({ ...base, topic: "a/b" }), refuse({ ...base, topic: "" }), refuse({ ...base, server: "file:///etc" }), refuse({ ...base, server: "https://ntfy.sh/../x" })],
  };
  check("Sentry mode's ntfy alerts: the topic, server and link are checked; the title (in any language) goes in the address, a photo as the body, and a link that isn't a web address is dropped",
    out.text.method === "POST" && out.text.path === "/handtracker-abc123" && out.text.title === "Sentry: Tête" && out.text.click === base.click && out.text.priority === "4" &&
      out.photo.method === "PUT" && out.photo.bytes === 5 && out.photo.message === base.message && out.photo.filename === "Sentry_Head.jpg" && out.photo.click === null &&
      out.refused.every(Boolean),
    JSON.stringify(out));
}

// Joining a Wi-Fi network from the page (electron/wifi.js): NetworkManager's profile is made with
// the security the network was listed with (WPA2: WPA-PSK; WPA3 alone: SAE; open: none), or a
// saved one gets the new password, then it's brought up on the normal Wi-Fi. Never "nmcli device
// wifi connect", which fails while the Wi-Fi is the hotspot ("key-mgmt: property is missing").
function checkWifiJoin() {
  const { joinSteps } = require("../electron/wifi.js");
  const flat = (o) => joinSteps(o).map((a) => a.join(" "));
  const out = {
    savedWithPassword: flat({ ssid: "Workstream", password: "secret123", dev: "wlan0", savedName: "Workstream", security: "WPA2" }),
    savedNoPassword: flat({ ssid: "Home", password: "", dev: "wlan0", savedName: "Home" }),
    newWpa3: flat({ ssid: "Cafe", password: "pw12345678", dev: "wlan0", security: "WPA3" }),
    newMixed: flat({ ssid: "Lab", password: "pw12345678", dev: "wlan0", security: "WPA2 WPA3" }),
    newOpen: flat({ ssid: "Open", password: "", dev: "wlan0", security: "--" }),
    newUnknown: flat({ ssid: "Gone", password: "pw12345678", dev: "wlan0" }),
  };
  const all = Object.values(out).flat();
  check("Joining a Wi-Fi network from the page makes NetworkManager's profile with the security it was listed with (or gives a saved one the new password), then brings it up on the normal Wi-Fi; never \"device wifi connect\" (which fails while the Wi-Fi is the hotspot)",
    out.savedWithPassword.join("|") === "connection modify Workstream wifi-sec.key-mgmt wpa-psk wifi-sec.psk secret123|connection modify Workstream connection.interface-name wlan0|--wait 30 connection up id Workstream ifname wlan0" &&
      out.savedNoPassword.join("|") === "connection modify Home connection.interface-name wlan0|--wait 30 connection up id Home ifname wlan0" &&
      out.newWpa3[0] === "connection add type wifi ifname wlan0 con-name Cafe ssid Cafe wifi-sec.key-mgmt sae wifi-sec.psk pw12345678" &&
      out.newMixed[0].includes("key-mgmt wpa-psk") && out.newUnknown[0].includes("key-mgmt wpa-psk") &&
      out.newOpen[0] === "connection add type wifi ifname wlan0 con-name Open ssid Open" && !out.newOpen[0].includes("wifi-sec") &&
      !all.some((a) => a.includes("device wifi connect")),
    JSON.stringify(out));
  // A travel router (pi/hotspot-setup.sh --travel; the user, 2026-12-21: "1 and 2"): networks joined on its USB Wi-Fi
  // adapter, with the adapter's own copy of a saved one (kept to "wlx*") as it is, not tied to the adapter's name.
  const { fitsDevice } = require("../electron/wifi.js");
  const travel = {
    copy: flat({ ssid: "Home", password: "", dev: "wlx001122334455", savedName: "Home (adapter)", fits: true }),
    fits: [fitsDevice("", "wlx*", "wlx001122334455"), fitsDevice("", "wlx*", "wlan0"), fitsDevice("wlan0", "", "wlan0"),
      fitsDevice("wlan0", "", "wlx001122334455"), fitsDevice("", "", "wlx001122334455"), fitsDevice("", "wlan?,wlx*", "wlan1")],
  };
  check("...on a travel router, on its USB Wi-Fi adapter: the adapter's own copy of a saved network brought up as it is (wlan0's left alone)",
    travel.copy.join("|") === "--wait 30 connection up id Home (adapter) ifname wlx001122334455" &&
      travel.fits.join(",") === "true,false,true,false,true,true",
    JSON.stringify(travel));
}

// Sentry mode, from remote recording's page as a phone shows it: hidden until its title is
// tapped five times (and hidden again so); its settings there; boxes over each camera's preview,
// rows by columns, each filling its part (a tapped one is left out: the one shown top-left is
// the camera's top-right, mirrored), red where the test camera's clock moves. With every box left
// out nothing happens; turned on, movement is an alert with a photo, shown on the page, then a
// video once it's turned off, both in the remote recording folder. Deleted from the page (two
// taps): an alert with its photo and video, then every Sentry photo and video there (an older
// one too), and nothing else. ntfy's test through a stand-in server; pets and animals ignored
// or not. While it's on the hands aren't tracked, but movement still is (the pictures carry on):
// the page hides the take details and a take can't start; its switch turns the hands on (the
// details back), and off again; with Sentry off, they're tracked as before. Also: the previews
// come about as often as
// full screen; a camera's video stopped at once is still a video; the object finder for
// ignoring animals loads and runs.
async function checkSentry(js) {
  const dir = process.env.HAND_TRACKER_REMOTE_DIR;
  const before = new Set(fs.readdirSync(dir));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  const ntfyGot = [];
  const ntfy = require("http").createServer((req, res) => {
    let bytes = 0;
    req.on("data", (c) => (bytes += c.length));
    req.on("end", () => {
      const q = new URL(req.url, "http://x").searchParams;
      ntfyGot.push({ method: req.method, path: req.url.split("?")[0], title: q.get("title"), click: q.get("click") || "", bytes });
      res.setHeader("Content-Type", "application/json");
      res.end("{}");
    });
  });
  await new Promise((r) => ntfy.listen(0, "127.0.0.1", r));
  const ntfyAt = `http://127.0.0.1:${ntfy.address().port}`;
  let win = null, wasOn = true, base = "", key = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) }).then((r) => r.json());
  const get = (p) => fetch(base + p, { headers: { "X-Key": key } });
  const file = (re) => {
    const f = fs.readdirSync(dir).filter((n) => !before.has(n)).find((n) => re.test(n));
    if (!f) return null;
    const b = fs.readFileSync(path.join(dir, f));
    return { f, kb: Math.round(b.length / 1024), head: b.subarray(0, 4).toString("hex"), ...(f.endsWith(".mp4") ? clipInfo(path.join(dir, f)) : {}) };
  };
  const OLD = "Sentry_Old-Camera_2020-01-02_03-04-05.jpg", KEEP = "Kept-take_check-sentry.jpg";
  try {
    // The computer: remote recording on, the cameras off; a camera's video recorded on its own
    // (camera-video.js), 2 s and a moment.
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      if (MultiCamera.isActive()) MultiCamera.close();
      if (HandTracker.getCamera().source !== "camera") await HandTrackerApp.backToCamera();
      for (let i = 0; i < 40 && HandTracker.getCamera().source !== "camera"; i++) await sleep(250);
      await sleep(500);
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      const direct = [];
      for (const [ms, quality] of [[2000], [400], [1300, "low"], [1300, "best"]]) {
        const rec = CameraVideo.start({ canvas: document.getElementById("stage"), fps: 15, audio: false, quality });
        await sleep(ms);
        const clip = await rec.stop();
        direct.push({ ms, quality, kb: Math.round(clip.blob.size / 1024), type: clip.mimeType, bits: clip.bitsPerSecond });
      }
      return { status: s, wasOn, direct, mainPage: !document.getElementById("sentryCard"), hidden: Sentry.remoteState() };
    })()`);
    wasOn = setup.wasOn;
    out.direct = setup.direct;
    out.mainPage = setup.mainPage;
    out.hiddenState = setup.hidden;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    // Only the test webcam (its clock moves), any role.
    await post("scan");
    let a = null;
    for (let i = 0; i < 100 && !(a && a.at && !a.scanning); i++) {
      await sleep(200);
      a = (await (await get("/api/state")).json()).available;
    }
    for (const c of a.cameras) await post("pick", { pick: { id: c.id, use: !c.id.startsWith("oak:") && c.present } });
    await post("mode", { mode: "freeform" });

    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-sentry", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, Sentry");
    const PAGE = `
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const set = (id, v) => { $(id).value = String(v); $(id).dispatchEvent(new Event("change")); };
      const boxes = () => [...document.querySelectorAll("#cam0 .boxes button")];
    `;
    // Hidden, then shown by tapping the title five times; its settings; ntfy's test; the cameras
    // started from the page, with boxes over the preview.
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); // (a window that isn't shown)
      await until(() => /Remote Recording on/.test($("title").textContent));
      const out = { hiddenAtStart: $("sentryPanel").hidden };
      for (let i = 0; i < 5; i++) $("title").click();
      out.shown = !!(await until(() => !$("sentryPanel").hidden && !$("sentrySettings").hidden));
      out.folded = $("sentryBody").hidden; // (Sentry's settings fold away, closed at first)
      $("sentryShow").click();
      out.unfolded = !$("sentryBody").hidden && $("sentryShow").textContent === "Hide";
      for (const [id, v] of [["sentryRows", 9], ["sentryCols", 16], ["sentrySens", "high"]]) {
        set(id, v);
        await until(() => !$(id).disabled && $(id).value === String(v));
        await sleep(300);
      }
      if ($("sentrySound").classList.contains("on")) $("sentrySound").click(); // (no microphone here)
      await until(() => !$("sentrySound").classList.contains("on"));
      await sleep(300);
      $("sentryNtfy").click();
      await until(() => !$("sentryNtfyBox").hidden && !$("sentryServerSave").disabled);
      $("sentryServer").value = ${JSON.stringify(ntfyAt)};
      $("sentryServerSave").click();
      out.server = await until(() => $("sentryServerName").textContent === ${JSON.stringify(ntfyAt.replace("http://", ""))} && $("sentryServerName").textContent);
      await sleep(300);
      $("sentryTest").click();
      out.test = await until(() => /^Sent/.test($("message").textContent) && $("message").textContent);
      $("camsBtn").click();
      out.boxes = (await until(() => boxes().length === 144 && !document.querySelector("#cam0 .boxes").hidden && !document.querySelector("#cam0 img").hidden && boxes(), 40000) || []).length;
      if (out.boxes !== 144) {
        const el = document.querySelector("#cam0 .boxes"), img = document.querySelector("#cam0 img");
        throw new Error("No boxes: " + JSON.stringify({ status: $("status").textContent, message: $("message").textContent, cam0: !!el, boxesHidden: el && el.hidden, imgHidden: img && img.hidden, n: boxes().length, note: $("sentryNote").textContent }));
      }
      // Each box fills its part of the picture (boxes, not bubbles), its corners only a little round.
      const pic = document.querySelector("#cam0 .pic").getBoundingClientRect(), b0 = boxes()[0].getBoundingClientRect();
      out.box = { w: Math.round(b0.width), h: Math.round(b0.height), cellW: Math.round(pic.width / 16), cellH: Math.round(pic.height / 9), radius: getComputedStyle(boxes()[0]).borderTopLeftRadius };
      // The previews: each as the computer makes it (as often as full screen).
      const img = document.querySelector("#cam0 img");
      let n = 0;
      const seen = new MutationObserver(() => n++);
      seen.observe(img, { attributes: true, attributeFilter: ["src"] });
      await sleep(3000);
      seen.disconnect();
      out.previewFps = Math.round((n / 3) * 10) / 10;
      // Red where the clock moves.
      out.hot = !!(await until(() => document.querySelector("#cam0 .boxes button.hot"), 10000));
      // The box shown top-left, tapped: left out.
      boxes()[0].click();
      out.tapped = !!(await until(() => boxes()[0].classList.contains("off") && !boxes()[0].dataset.pending, 5000));
      return out;
    })()`));
    const camKey = await js(`[...Sentry._test.per.keys()][0] || ""`);
    out.leftOutCell = await js(`((Sentry._test.config().excluded[${JSON.stringify(camKey)}] || {})["9x16"] || []).join()`);
    // Watched again; pets and animals ignored, then not (a switch).
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      boxes()[0].click();
      out.untapped = !!(await until(() => !boxes()[0].classList.contains("off") && !boxes()[0].dataset.pending, 5000));
      $("sentryPets").click();
      out.petsOn = !!(await until(() => $("sentryPets").classList.contains("on") && $("sentryPets").textContent === "On"));
      await sleep(300);
      $("sentryPets").click();
      out.petsOff = !!(await until(() => !$("sentryPets").classList.contains("on") && $("sentryPets").textContent === "Off"));
      return out;
    })()`));
    out.petsState = await js(`Sentry._test.config().ignoreAnimals`);
    // Every box left out, then turned on from the page: nothing happens.
    await js(`(() => { const c = Sentry._test.config(); c.excluded = { ...c.excluded, ${JSON.stringify(camKey)}: { "9x16": Array.from({ length: 144 }, (_, j) => j) } }; return true; })()`);
    out.armed = await pjs(`(async () => {
      ${PAGE}
      $("sentryBtn").click();
      return !!(await until(() => $("sentryBtn").classList.contains("on")));
    })()`);
    await sleep(2500);
    out.leftOut = await js(`(() => { const st = Sentry._test.per.get(${JSON.stringify(camKey)}); return { armed: Sentry.isArmed(), events: Sentry._test.events.length, session: !!(st && st.session) }; })()`);
    // The app opened with Sentry left on (as after a restart): its cameras start by themselves;
    // the first try failing (no camera there yet), tried again.
    out.launch = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const was = { ...RemoteRecordUI._sentryAgain }, start = MultiCamera.start;
      const r = { tries: 0 };
      try {
        MultiCamera.close();
        for (let i = 0; i < 40 && MultiCamera.isActive(); i++) await sleep(100);
        r.closed = !MultiCamera.isActive();
        Object.assign(RemoteRecordUI._sentryAgain, { ms: 1000, tries: 3 });
        MultiCamera.start = (...a) => (r.tries++ ? start(...a) : Promise.reject(new Error("No camera yet.")));
        RemoteRecordUI._sentryOnLaunch();
        for (let i = 0; i < 150 && !(MultiCamera.isActive() && MultiCamera._tiles().some((t) => t.status && t.status.fps > 0)); i++) await sleep(100);
        r.running = MultiCamera.isActive() && MultiCamera._tiles().some((t) => t.status && t.status.fps > 0);
        r.armed = Sentry.isArmed();
      } finally {
        MultiCamera.start = start;
        Object.assign(RemoteRecordUI._sentryAgain, was);
      }
      return r;
    })()`);
    await sleep(2500);
    // On: the hands aren't tracked, but movement still is (the picture carries on); no take
    // details on the page, and no take. Its switch turns the hands on (the details come back),
    // then off again.
    const tracked = () => js(`(async () => {
      const st = Sentry._test.per.get(${JSON.stringify(camKey)});
      const drawn = () => MultiCamera._tiles()[0].status.pictures;
      const before = drawn();
      let moved = 0;
      for (let i = 0; i < 20; i++) {
        moved = Math.max(moved, ...((st && st.levels) || [0]));
        await new Promise((r) => setTimeout(r, 100));
      }
      const s = MultiCamera._tiles()[0].status;
      return { all: MultiCamera.isTracking(), tile: s && s.tracking, fps: s && s.fps, drawn: drawn() - before, moved };
    })()`);
    out.handsOff = await tracked();
    out.noTake = await post("record");
    if (out.noTake.ok) out.noTakeStop = await post("stop");
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      out.detailsShown = !!(await until(() => !$("detailsPanel").hidden && /\\d fps$/.test(document.querySelector("#cam0 .what").textContent)));
      out.handsSwitch = !$("sentryHandsBox").hidden && $("sentryHands").textContent;
      $("sentryHands").click();
      out.handsOn = !!(await until(() => $("sentryHands").classList.contains("on") && !$("detailsPanel").hidden && /\\d fps · /.test(document.querySelector("#cam0 .what").textContent)));
      return out;
    })()`));
    out.handsOnHere = await tracked();
    out.handsOffAgain = await pjs(`(async () => {
      ${PAGE}
      $("sentryHands").click();
      return !!(await until(() => !$("sentryHands").classList.contains("on") && !$("detailsPanel").hidden));
    })()`);
    out.handsOffHere = await tracked();
    // Every box watched again (from the page): the clock is an alert, with its photo on the page.
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      $("sentryAll").click();
      out.alert = !!(await until(() => document.querySelector("#sentryAlerts .alert img"), 20000));
      out.listed = $("sentryAlerts").textContent;
      return out;
    })()`));
    const ev = await js(`(() => { const e = Sentry._test.events[0]; return e ? { camera: e.camera, photo: e.photo && e.photo.name, photoError: e.photoError || "" } : null; })()`);
    out.event = ev;
    // Turned off from the page: the video so far is saved.
    out.off = await pjs(`(async () => {
      ${PAGE}
      $("sentryBtn").click();
      return !!(await until(() => !$("sentryBtn").classList.contains("on")));
    })()`);
    out.video = await js(`(async () => {
      const e = Sentry._test.events[0];
      for (let i = 0; i < 80 && e && !e.video && !e.videoError; i++) await new Promise((r) => setTimeout(r, 125));
      return e ? { name: e.video && e.video.name, error: e.videoError || "", seconds: e.seconds } : null;
    })()`);
    // Its video played on the page: opened as a notification's link does (#alert=<its id>), from
    // its take's ▶ in the takes list, and by its take's name (an alert no longer listed).
    const evNow = await js(`(() => { const e = Sentry._test.events[0]; return e ? { id: e.id, take: e.take } : null; })()`);
    const played = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-sentry", backgroundThrottling: false } });
    try {
      const PLAY = `
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const $ = (id) => document.getElementById(id);
        const until = async (fn, ms = 30000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        const playing = async () => {
          const v = await until(() => !$("player").hidden && !$("playerVideo").hidden && $("playerVideo").readyState >= 1 && $("playerVideo"));
          return v ? { title: $("playerName").textContent, duration: v.duration, blob: /^blob:/.test(v.src) } : { note: $("playerNote").textContent, title: $("playerName").textContent };
        };
      `;
      const run = (code, what) => withLimit(played.webContents.executeJavaScript(`(async () => { ${PLAY} ${code} })()`), what);
      await played.loadURL(`${base}/#alert=${evNow.id}`);
      out.fromAlert = await run("return playing();", "the remote page, an alert's video");
      out.fromList = await run(`
        $("playerClose").click();
        // (Closed, and its place in the history gone, as a person tapping ✕ then on finds it.)
        const closed = !!(await until(() => $("player").hidden && !(history.state && history.state.player)));
        $("settingsOpen").click();
        const b = await until(() => document.querySelector('#takeRows button[data-play^="Sentry_"]'));
        if (!b) return { closed, rows: $("takeRows").textContent.slice(0, 300) };
        const label = b.textContent;
        b.click();
        return { closed, label, ...(await playing()) };
      `, "the remote page, a take's video");
      await played.loadURL("about:blank"); // (the page loaded afresh, not just its #)
      await played.loadURL(`${base}/#alert=1-zzzzz&take=${encodeURIComponent(evNow.take)}`);
      out.fromTake = await run("return playing();", "the remote page, an older alert's video");
      // Downloaded from the page, each as the file itself: the video the player plays (its
      // Download), a take's photo opened from its 📷 in the takes list, and an alert's photo and
      // video (its Download in the Sentry panel).
      const downloads = [];
      const caught = (_e, item) => {
        downloads.push(item.getFilename());
        item.cancel();
      };
      played.webContents.session.on("will-download", caught);
      out.saves = await run(`
        const out = {};
        out.saveShown = !!(await until(() => !$("playerSave").hidden && $("playerSave")));
        $("playerSave").click();
        out.saveNote = await until(() => /^Saved /.test($("playerNote").textContent) && $("playerNote").textContent, 10000);
        $("playerClose").click();
        await until(() => $("player").hidden && !(history.state && history.state.player)); // (its place in the history gone too)
        $("settingsOpen").click();
        const ph = await until(() => document.querySelector('#takeRows button[data-photo^="Sentry_"]'));
        out.photoButton = ph ? ph.textContent : "";
        if (ph) {
          ph.click();
          out.photoShown = !!(await until(() => !$("playerPhoto").hidden && !$("playerSave").hidden));
          $("playerSave").click();
          out.photoNote = await until(() => /^Saved /.test($("playerNote").textContent) && $("playerNote").textContent, 10000);
          $("playerClose").click();
          await until(() => $("player").hidden && !(history.state && history.state.player)); // (its place in the history gone too)
        }
        // An alert's photo, then its video, each by its own Download.
        for (const kind of ["photo", "video"]) {
          const keep = await until(() => document.querySelector('#sentryAlerts button[data-keep][data-kind="' + kind + '"]'));
          if (!keep) continue;
          $("sentryAlertsNote").textContent = "";
          keep.click();
          out["alert_" + kind] = await until(() => /^Saved /.test($("sentryAlertsNote").textContent) && $("sentryAlertsNote").textContent, 20000);
        }
        // A take's photos by themselves (its row's Download photo), and the ticked takes' videos.
        const row = await until(() => [...document.querySelectorAll("#takeRows .takerow")].find((r) => r.querySelector('button[data-tkeep][data-kind="photo"]') && /^Sentry_/.test(r.querySelector("label span").textContent)));
        if (row) {
          out.takeButtons = [...row.querySelectorAll("button[data-tkeep]")].map((b) => b.textContent);
          $("takesNote").textContent = "";
          row.querySelector('button[data-tkeep][data-kind="photo"]').click();
          out.takePhotos = await until(() => /on this device/.test($("takesNote").textContent) && $("takesNote").textContent, 20000);
          // (The list is drawn again after each download: its tick box looked up each time.)
          const id = row.querySelector("input[data-id]").dataset.id;
          const box = () => [...document.querySelectorAll("#takeRows input[data-id]")].find((x) => x.dataset.id === id);
          await until(() => box() && !box().disabled);
          box().click();
          out.tickedButton = await until(() => !$("takesGetVideos").hidden && $("takesGetVideos").textContent);
          $("takesNote").textContent = "";
          $("takesGetVideos").click();
          out.tickedVideos = await until(() => /on this device/.test($("takesNote").textContent) && $("takesNote").textContent, 20000);
          await until(() => box() && !box().disabled);
          box().click();
        }
        return out;
      `, "the remote page, downloads");
      await sleep(500);
      played.webContents.session.removeListener("will-download", caught);
      out.downloads = downloads;
    } finally {
      played.destroy();
    }
    out.handsAfterOff = await js(`MultiCamera.isTracking() && MultiCamera._tiles()[0].status.tracking`);
    out.detailsAfterOff = await pjs(`(async () => {
      ${PAGE}
      return !!(await until(() => !$("detailsPanel").hidden));
    })()`);
    // Its clip with its labels as a layer of their own (2026-11-26): once made (electron/label-layers.js, in the
    // background), <clip>.mkv clean with the labels as tracks, and <clip> (labels).mp4 with them drawn in, which
    // its alert shows.
    // (the clip as recorded goes once no page has read it for a while: the page here played it)
    const madeBoth = () => { const n = fs.readdirSync(dir); return n.some((x) => /^Sentry_.+-video\.mkv$/.test(x)) && n.some((x) => /^Sentry_.+-video \(labels\)\.mp4$/.test(x)); };
    for (let i = 0; i < 480 && !madeBoth(); i++) await sleep(250);
    out.files = { photo: file(/^Sentry_.+\.jpg$/), video: file(/^Sentry_.+-video \(labels\)\.mp4$/), clean: file(/^Sentry_.+-video\.mkv$/) };
    if (out.files.clean) out.files.clean.tracks = (await LabelLayers.streamsOf(path.join(dir, out.files.clean.f))).filter((s) => s.kind === "Subtitle").map((s) => s.title);
    // Deleted from the page: the alert (two taps), with its photo and video; then every Sentry
    // photo and video (two taps), an older one too, and nothing else. A made-up alert id is refused.
    fs.writeFileSync(path.join(dir, OLD), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    fs.writeFileSync(path.join(dir, KEEP), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    out.badId = await post("sentry", { sentry: { deleteAlerts: ["../../x"] } });
    const evId = await js(`(Sentry._test.events[0] || {}).id || ""`);
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      const del = () => document.querySelector('#sentryAlerts button[data-del="${evId}"]');
      out.delShown = !!(await until(() => del() && !del().disabled));
      del().click();
      out.delArmed = !!(await until(() => del() && del().textContent === "Tap again"));
      del().click();
      out.delGone = !!(await until(() => !del()));
      out.delMessage = $("message").textContent;
      await until(() => !$("sentryDelAll").disabled);
      $("sentryDelAll").click();
      out.allArmed = !!(await until(() => /^Tap again/.test($("sentryDelAll").textContent)));
      $("sentryDelAll").click();
      out.allGone = !!(await until(() => /No alerts yet/.test($("sentryAlerts").textContent) && /^Every Sentry photo and video deleted/.test($("message").textContent)));
      out.allMessage = $("message").textContent;
      return out;
    })()`));
    out.afterDelete = { photo: file(/^Sentry_.+\.jpg$/), video: file(/^Sentry_.+-video( \(labels\))?\.(webm|mp4|mkv)$/), old: fs.existsSync(path.join(dir, OLD)), kept: fs.existsSync(path.join(dir, KEEP)), events: await js(`Sentry._test.events.length`) };
    // Hidden again by tapping the title five times: no boxes left on the previews.
    out.hiddenAgain = await pjs(`(async () => {
      ${PAGE}
      for (let i = 0; i < 5; i++) $("title").click();
      return !!(await until(() => $("sentryPanel").hidden && document.querySelector("#cam0 .boxes").hidden));
    })()`);
    out.hiddenStateAgain = await js(`JSON.stringify(Sentry.remoteState())`);
    // The object finder for "ignore pets and animals" loads (its model downloaded the first time) and runs.
    out.finder = await js(`(async () => {
      try {
        const pic = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
        pic.getContext("2d").drawImage(HandTracker.getFrameImage(), 0, 0, 320, 180);
        await ObjectFinder.load();
        const t0 = performance.now();
        const found = await ObjectFinder.find(pic);
        return { ok: Array.isArray(found), ms: Math.round(performance.now() - t0), labels: found.map((o) => o.label) };
      } catch (err) {
        return { error: String((err && err.message) || err) };
      }
    })()`);
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    if (win) win.destroy();
    for (const f of [OLD, KEEP]) fs.rmSync(path.join(dir, f), { force: true });
    if (base) await post("close").catch(() => {});
    if (!wasOn) await js(`(async () => { if ((await desktop.remote.status()).on) document.getElementById("remoteToggle").click(); return true; })()`).catch(() => {});
    ntfy.close();
  }
  out.ntfy = ntfyGot.map((g) => `${g.method} ${g.title}`);
  // (A link only where this computer is on Tailscale: an alert's opens its video.)
  out.ntfyLinks = ntfyGot.filter((g) => g.click && g.title !== "Sentry: Test").map((g) => g.click);
  const r = out;
  const launch = r.launch || {};
  const sv = r.saves || {}, dl = r.downloads || [];
  check("Downloads from remote recording's page in a browser, each as the file itself (not a .zip): the player's Download (the video it plays; a take's photo from its 📷 in the takes list); a Sentry alert's photo and its video, each by its own Download; a take's photos by themselves, and the ticked takes' videos",
    sv.saveShown && /^Saved Sentry_.+-video( \(labels\))?\.(mp4|webm) /.test(sv.saveNote || "") && sv.photoButton === "📷 Photo" && sv.photoShown && /^Saved Sentry_.+\.jpg /.test(sv.photoNote || "") &&
      /^Saved Sentry_.+\.jpg /.test(sv.alert_photo || "") && /^Saved Sentry_.+-video( \(labels\))?\.(mp4|webm) /.test(sv.alert_video || "") &&
      (sv.takeButtons || []).join() === "Download photo,Download video" && /^1 photo on this device/.test(sv.takePhotos || "") &&
      sv.tickedButton === "Download 1 video" && /^1 video on this device/.test(sv.tickedVideos || "") &&
      dl.length === 6 && dl.filter((n) => /^Sentry_.+-video( \(labels\))?\.(mp4|webm)$/.test(n)).length === 3 && dl.filter((n) => /^Sentry_.+\.jpg$/.test(n)).length === 3,
    JSON.stringify({ saves: sv, downloads: dl }));
  check("Sentry mode: the app opened with it left on (as after a restart) starts its cameras by itself, trying again when the first start fails",
    launch.closed && launch.tries === 2 && launch.running && launch.armed, JSON.stringify(launch));
  check("Sentry mode on remote recording's page: hidden until the title is tapped five times (and hidden again so), not on the main page; boxes over each preview, rows by columns, each filling its part; a tapped box is left out (shown top-left is the camera's top-right, mirrored), red where it moves; pets and animals a switch; with every box left out nothing happens; while it's on the hands aren't tracked but movement is, and a take records videos only (its details stay), unless its switch tracks them; turned on, movement is an alert with a photo on the page, then a video when it's turned off, both in the remote recording folder; that video played on the page (as a notification's link opens it, from the takes list's ▶, and by its take's name once the alert's no longer listed); deleted from the page (an alert with its files, then every Sentry file, nothing else); ntfy's test and alert; previews about as often as full screen; a camera's video stopped at once is still a video; the object finder runs",
    !r.error && r.mainPage && r.hiddenState && r.hiddenState.shown === false && r.hiddenAtStart && r.shown && r.folded && r.unfolded && r.direct.every((d) => d.kb > 3) && r.direct[0].bits === r.direct[1].bits && r.direct[3].bits >= r.direct[2].bits * 3 && r.direct[2].bits < r.direct[0].bits &&
      r.test && r.boxes === 144 && r.box.w >= r.box.cellW * 0.7 && r.box.h >= r.box.cellH * 0.6 && parseFloat(r.box.radius) < Math.min(r.box.w, r.box.h) / 2 &&
      r.previewFps >= 8 && r.hot && r.tapped && r.leftOutCell === "15" && r.untapped && r.petsOn && r.petsOff && r.petsState === false &&
      r.armed && r.leftOut.armed && r.leftOut.events === 0 && !r.leftOut.session &&
      r.handsOff.all === false && r.handsOff.tile === false && r.handsOff.drawn > 0 && r.handsOff.moved > 0 && !/Hand tracking is off/.test(r.noTake.message || "") &&
      r.detailsShown && r.handsSwitch === "Off" && r.handsOn && r.handsOnHere.all && r.handsOnHere.tile &&
      r.handsOffAgain && r.handsOffHere.all === false && r.handsOffHere.tile === false && r.handsOffHere.drawn > 0 && r.handsOffHere.moved > 0 &&
      r.handsAfterOff === true && r.detailsAfterOff &&
      r.alert && r.event && r.event.photo && r.listed.includes(r.event.camera) && r.off && r.video && r.video.name && r.hiddenAgain && r.hiddenStateAgain === '{"shown":false,"armed":false}' &&
      r.fromAlert && r.fromAlert.blob && r.fromAlert.duration > 0 && r.fromAlert.title.startsWith(`Sentry: ${r.event.camera} · `) &&
      r.fromList && r.fromList.closed && r.fromList.label === "▶ Video" && r.fromList.blob && r.fromList.duration > 0 &&
      r.fromTake && r.fromTake.blob && r.fromTake.duration > 0 &&
      r.ntfyLinks.every((l) => /#alert=\d{1,15}-[a-z0-9]{1,8}&take=Sentry_/.test(l)) &&
      r.ntfy.length >= 2 && r.ntfy[0] === "POST Sentry: Test" && r.ntfy.slice(1).some((t) => t.startsWith("POST Sentry: ")) &&
      r.files.photo && r.files.photo.head.startsWith("ffd8") && r.files.photo.kb > 5 &&
      r.files.video && r.files.video.kb > 5 && r.files.video.f.endsWith(".mp4") && r.files.video.plain && r.files.video.video === "h264" && ["aac", "none"].includes(r.files.video.sound) &&
      r.files.clean && r.files.clean.kb > 5 && Array.isArray(r.files.clean.tracks) && (!r.files.clean.tracks.length || r.files.clean.tracks[0] === "All labels") &&
      r.badId && r.badId.error === "Which Sentry setting?" && r.delShown && r.delArmed && r.delGone && /^The alert deleted \(3 files\)/.test(r.delMessage) && r.allArmed && r.allGone &&
      r.afterDelete.photo === null && r.afterDelete.video === null && !r.afterDelete.old && r.afterDelete.kept && r.afterDelete.events === 0 &&
      r.finder && r.finder.ok,
    JSON.stringify(r));
}

// The Mac app, built on GitHub's Macs (not here): every key the hand mouse, floating keyboard
// and gesture actions know has its Mac key, or is said to have none (Win and Cmd are Command);
// the Mac helper takes the Windows helper's commands; the app says why it wants the camera and
// microphone, is signed ad hoc, and carries the helper outside app.asar; the OAK setup has uv
// for both kinds of Mac; and the Mac app isn't built anywhere but on a Mac.
function checkMacApp() {
  const root = path.join(__dirname, "..");
  const { KEYS, MAC_KEYS, parseCombo, InputDriver } = require("../electron/input.js");
  const helperSrc = fs.readFileSync(path.join(root, "electron", "input-helper-mac.m"), "utf8");
  const windowsSrc = fs.readFileSync(path.join(root, "electron", "input-helper.ps1"), "utf8");
  const oakSrc = fs.readFileSync(path.join(root, "electron", "oak.js"), "utf8");
  const build = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).build;
  const mac = build.mac || {};
  const windowsCommands = [...windowsSrc.matchAll(/case "([a-z]+)":/g)].map((m) => m[1]);
  const out = {
    missing: Object.keys(KEYS).filter((k) => !(k in MAC_KEYS)),
    none: Object.keys(MAC_KEYS).filter((k) => MAC_KEYS[k] === null),
    combo: parseCombo("cmd+shift+s").map((k) => MAC_KEYS[k]).concat(parseCombo("win+c").map((k) => MAC_KEYS[k])),
    media: ["playpause", "volumeup"].map((k) => MAC_KEYS[k]),
    commandsMissing: windowsCommands.filter((c) => !helperSrc.includes(`strcmp(cmd, "${c}")`)),
    info: Object.keys(mac.extendInfo || {}),
    signed: mac.identity,
    hardened: mac.hardenedRuntime,
    unpacked: build.asarUnpack.includes("electron/input-helper-mac"),
    sourceLeftOut: build.files.includes("!electron/*.m"),
    uv: ["darwin-arm64", "darwin-x64"].filter((k) => oakSrc.split("\n").some((l) => l.includes(`"${k}": { file: "uv-`) && l.includes("-apple-darwin.tar.gz") && /size: [1-9]\d{6,}/.test(l))),
    driverHere: !!new InputDriver().driver,
  };
  const dist = spawnSync(process.execPath, [path.join(root, "scripts", "dist.js"), "mac"], { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  out.distElsewhere = process.platform === "darwin" ? "skipped" : { status: dist.status, says: (dist.stderr || "").trim().slice(0, 80) };
  check("The Mac app: every key has its Mac key (Win and Cmd are Command; none only where a Mac has none), the Mac helper takes the Windows helper's commands, the app says why it wants the camera and microphone, is signed ad hoc with its helper outside app.asar, the OAK setup has uv for both Macs, and it's only built on a Mac",
    out.missing.length === 0 && out.none.every((k) => ["menu", "stop", "f21", "f22", "f23", "f24"].includes(k)) &&
      out.combo.join() === "55,56,1,55,8" && out.media.join() === "media 16,media 0" && windowsCommands.length >= 10 && out.commandsMissing.length === 0 &&
      ["NSCameraUsageDescription", "NSMicrophoneUsageDescription"].every((k) => out.info.includes(k)) && out.signed === "-" && out.hardened === false &&
      out.unpacked && out.sourceLeftOut && out.uv.length === 2 && out.driverHere &&
      (out.distElsewhere === "skipped" || (out.distElsewhere.status === 1 && /on a Mac/.test(out.distElsewhere.says))),
    JSON.stringify(out));
}

// Linux with a Wayland desktop (a Raspberry Pi's): the virtual mouse and keyboard
// (input-helper-linux.py). Every key has its Linux key code; the helper takes the Windows
// helper's commands, compiles, and is carried outside app.asar (Python runs it); the .deb's rule
// lets whoever is logged in at the screen use /dev/uinput (logind's uaccess, numbered before
// logind's own 73- rules, which apply it) and goes with the app. (Run on a Pi itself, it's
// checked moving the pointer there.)
// Remote recording over Bluetooth Low Energy (electron/bluetooth-link.js, the computer's end;
// bt-link-client.js, a phone's or the website's), through the real remote recording server, the
// link's notifications going to every device listening (as Bluetooth's do): the right password
// gets a session, each request sealed and relayed (the server lets it in as from its hotspot), a
// long answer in frames that fit the link; the wrong password is told so; another device near
// by reads nothing of it and can't use its session; the server takes the link's token only from
// itself, and a phone on the Bluetooth network only with the password.
// A motion capture's MCAP file with its video added (electron/mcap-video.js): a 2-second test
// video's frames as JPEG pictures at the moments they were taken, the file's own messages,
// attachment and metadata kept.
async function checkMcapVideo() {
  const out = {};
  try {
    require("../mcap.js");
    const M = globalThis.Mcap;
    const { addVideos } = require("../electron/mcap-video.js");
    const video = path.join(outDir, "mcap-video-src.mp4");
    await new Promise((resolve, reject) => {
      const p = require("child_process").spawn(exporter.ffmpegPath, ["-y", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30:duration=2", "-pix_fmt", "yuv420p", video], { windowsHide: true });
      p.on("close", (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg ${c}`))));
    });
    const start = Date.parse("2026-10-15T12:00:00Z");
    const w = M.writer({ profile: "ros2", library: "Hand Tracker" });
    const pose = w.channel("/hand_tracker/head_left/joints", "cdr", w.schema("geometry_msgs/msg/PoseArray", "ros2msg", M.ROS2.PoseArray), { offered_qos_profiles: M.QOS });
    for (let k = 0; k < 10; k++) {
      const t = BigInt(start) * 1000000n + BigInt(k) * 100000000n;
      w.message(pose, t, M.cdr.poseArray(t, "camera", [{ p: [0, 0, k], q: [0, 0, 0, 1] }]));
    }
    w.metadata("hand_tracker", { hands: "Head Left" });
    w.attachment("hand_tracker.json", "application/json", new TextEncoder().encode("{}"), BigInt(start) * 1000000n);
    const file = path.join(outDir, "mcap-video.mcap");
    fs.writeFileSync(file, w.finish());
    const r = await addVideos(file, [{ path: video, name: "Head", startMs: start + 250 }]);
    const back = M.read(new Uint8Array(fs.readFileSync(file)));
    const topicOf = (m) => back.channels.get(m.channel).topic;
    const images = back.messages.filter((m) => topicOf(m) === "/hand_tracker/head/image/compressed");
    const t = images.map((m) => Number(BigInt(m.logTime) / 1000000n) - start);
    const first = images[0] && images[0].data;
    out.added = r;
    out.images = images.length;
    out.from = t[0];
    out.to = t[t.length - 1];
    out.sorted = back.messages.every((m, i) => i === 0 || BigInt(back.messages[i - 1].logTime) <= BigInt(m.logTime));
    out.jpeg = !!first && [...first].some((b, i) => b === 0xff && first[i + 1] === 0xd8 && first[i + 2] === 0xff);
    out.poses = back.messages.filter((m) => topicOf(m) === "/hand_tracker/head_left/joints").length;
    out.kept = back.attachments.length === 1 && back.metadata.length === 1 && back.metadata[0].metadata.hands === "Head Left";
    out.schema = [...back.schemas.values()].map((s) => s.name).sort().join();
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  check("Motion capture's MCAP file with its video: each frame a JPEG picture (sensor_msgs/CompressedImage) at the moment it was taken, on the hands' clock; the hands, metadata and attachment kept",
    !out.error && out.added && out.added.ok && out.images >= 58 && out.images <= 62 && out.from === 250 && Math.abs(out.to - 2217) <= 40 && out.sorted && out.jpeg && out.poses === 10 && out.kept &&
      out.schema === "geometry_msgs/msg/PoseArray,sensor_msgs/msg/CompressedImage",
    JSON.stringify(out));
}

// A work rig's own Bluetooth server (rig-ble.js), against a stand-in that speaks its protocol:
// JSON in 128-byte pieces with a 3-byte head, commands { id, domain, action, params } on Command,
// answers on Detail, its status on Status once the password's taken.
async function checkRigBle() {
  const RigBle = require("../rig-ble.js");
  const PASSWORD = "stand-in-rig"; // (the stand-in's own)
  const pieces = (obj) => {
    const raw = Buffer.from(JSON.stringify(obj));
    const out = [];
    for (let i = 0, n = 0; i < raw.length || n === 0; i += 128, n++) {
      const part = raw.subarray(i, i + 128);
      out.push(Uint8Array.from([(n === 0 ? 1 : 0) | (i + 128 >= raw.length ? 2 : 0), n >> 8, n & 255, ...part]));
    }
    return out;
  };
  const telemetry = {
    ts: 1, hostname: "rpi5-test",
    recording: { active: true, elapsed_s: 65, task: "pick up cup", size_bytes: 2.5e9 },
    cameras: { detected: 3, expected: 4, list: [{ role: "head", ui_health: "healthy" }, { role: "chest", ui_health: "healthy" }, { role: "wrist_left", ui_status: "missing" }] },
    system: { cpu_pct: 23.4, cpu_temp_c: 61.2, mem_pct: 41, fan_rpm: 3100, hat_power_w: 8.24, throttled: "0x50000" },
    disk: { free_gb: 120.4 }, ssd: { temp_c: 44 }, upload: { pending_bytes: 4.2e9, uploading_bytes: 0, paused: true },
    wifi: { connected: true, ssid: "work", signal: -55 }, imu: { state: "ok" }, alerts: [{ message: "Wrist camera missing" }],
  };
  // The stand-in rig, as Web Bluetooth (the part rig-ble.js uses) gives it.
  const standIn = () => {
    const sent = [];
    const listeners = {};
    let authed = false, timer = null;
    const notify = (uuid, obj) => pieces(obj).forEach((b) => (listeners[uuid] || []).forEach((fn) => fn({ target: { value: new DataView(b.buffer) } })));
    const ch = (uuid) => ({
      addEventListener: (type, fn) => (listeners[uuid] = [...(listeners[uuid] || []), fn]),
      startNotifications: async () => {},
      writeValueWithResponse: async (bytes) => {
        const cmd = JSON.parse(Buffer.from(bytes).toString());
        sent.push(`${cmd.domain}.${cmd.action}`);
        const reply = (ok, data, error) => setTimeout(() => notify(RigBle.DETAIL, { id: cmd.id, domain: cmd.domain, action: cmd.action, ok, ...(ok ? { data } : { error }) }), 5);
        if (cmd.action === "identity") return reply(true, { hostname: "rpi5-test", display_name: "Test Rig", protocol_version: 1 });
        if (cmd.action === "auth") {
          authed = cmd.params.password === PASSWORD;
          if (!authed) return reply(false, null, { code: "auth_failed", message: "Password rejected" });
          timer = setInterval(() => notify(RigBle.STATUS, { domain: "status", action: "telemetry", ok: true, data: telemetry }), 50);
          return reply(true, { authenticated: true });
        }
        reply(false, null, { code: "unknown_command", message: "no" });
      },
    });
    const device = {
      name: "Workstream rpi5-test",
      addEventListener: () => {},
      gatt: { connect: async () => ({ getPrimaryService: async (uuid) => (uuid === RigBle.SERVICE ? { getCharacteristic: async (u) => ch(u) } : null) }), disconnect: () => clearInterval(timer) },
    };
    return { sent, bluetooth: { requestDevice: async ({ filters }) => (filters[0].services[0] === RigBle.SERVICE ? device : null) } };
  };
  const out = {};
  try {
    const a = standIn();
    const got = [];
    const rig = await RigBle.connect({ bluetooth: a.bluetooth, password: PASSWORD, onStatus: (t) => got.push(t) });
    await new Promise((r) => setTimeout(r, 300));
    rig.close();
    out.name = rig.name;
    out.statuses = got.length;
    out.lines = got.length ? RigBle.lines(got[0]) : [];
    out.sent = a.sent;
    const b = standIn();
    out.wrong = await RigBle.connect({ bluetooth: b.bluetooth, password: "not-it" }).then(() => "connected", (err) => (err.password ? "password" : String(err.message)));
    // A missed piece drops that message only.
    const seen = [];
    const feed = RigBle.reassembler((m) => seen.push(m.n));
    const first = pieces({ n: 1, pad: "x".repeat(300) }), second = pieces({ n: 2 });
    feed(first[0]);
    feed(first[2]);
    second.forEach(feed);
    out.afterMissed = seen.join();
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  const L = (out.lines || []).join(" | ");
  check("Live Rigs over a rig's own Bluetooth: its identity, the password, then its status once a second, in pieces put back together (one with a missed piece dropped); only session commands are sent; a password it doesn't take is said so",
    !out.error && out.name === "Test Rig" && out.statuses >= 2 && /^Recording 1:05 · pick up cup · 2\.5 GB/.test(L) && /Cameras 3 of 4: head healthy, chest healthy, wrist_left missing/.test(L) &&
      /61 °C · processor 23% · memory 41% · fan 3100 rpm · 8\.2 W · ⚠ throttled/.test(L) && /120 GB free · drive 44 °C/.test(L) && /Upload: 4\.2 GB to upload · paused/.test(L) &&
      /Wi-Fi: work \(signal -55\)/.test(L) && /⚠ Wrist camera missing/.test(L) && out.sent.join() === "session.identity,session.auth" && out.wrong === "password" && out.afterMissed === "2",
    JSON.stringify(out));
}

async function checkBluetoothLink() {
  // Each notification fills Bluetooth's 251-byte radio packets (with its 7 bytes of headers: 495
  // is two, 244 one), never over mtu - 3; and the Android and iPhone rigs size theirs the same.
  const { frameSize, frames: framesOf, HEAD: LINK_HEAD } = require("../electron/bluetooth-link.js");
  const sizes = Object.fromEntries([23, 185, 247, 250, 300, 512, 517].map((m) => [m, frameSize(m)]));
  const longOne = framesOf(3, 1, 1, Buffer.alloc(5000), 517).map((f) => f.length);
  const sizeCode = (file, re) => (re.exec(fs.readFileSync(path.join(__dirname, "..", file), "utf8")) || [])[0] || "";
  const sameRule = (code) => /509/.test(code) && /495 \? 495 : most >= 244 \? 244 : (Math\.)?max\(20, most\)/.test(code);
  check("Bluetooth's pieces fill its radio packets (495 bytes at MTU 517: two packets, not 509 in three; 244 at 247; never over mtu - 3), the same in the Android and iPhone rigs",
    JSON.stringify(sizes) === JSON.stringify({ 23: 20, 185: 182, 247: 244, 250: 244, 300: 244, 512: 495, 517: 495 }) && longOne.slice(0, -1).every((n) => n === 495) && longOne[0] - LINK_HEAD === 489 &&
      sameRule(sizeCode("android/app/src/main/java/com/handtracker/app/BtRigProtocol.java", /static int frameSize[\s\S]{0,300}/)) &&
      sameRule(sizeCode("ios/App/App/RigBluetooth.swift", /static func frameSize[\s\S]{0,300}/)),
    JSON.stringify({ sizes, longOne: longOne.slice(0, 3) }));
  const { BluetoothLink, makeSecret, checkPassword } = require("../electron/bluetooth-link.js");
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const BtLinkClient = require("../bt-link-client.js");
  const out = {};
  const secret = { ...makeSecret("correct horse 42"), from: "set" };
  const server = new RemoteRecordServer({ keyStore: null, page: () => "", ask: async (action) => ({ ok: true, message: `did ${action}` }),
    bluetoothPassword: (text) => checkPassword(secret, text) });
  const devices = new Map(); // device -> client (every notification goes to each)
  const MTU = 185;
  const sent = [];
  const link = new BluetoothLink({ name: "check-rig", secret: () => secret, relay: (r) => server.relay(r),
    send: (frame) => {
      sent.push(frame.length);
      for (const c of devices.values()) c.received(new Uint8Array(frame));
    } });
  const info = JSON.parse(link.info().toString());
  const client = (dev, password) => {
    const c = BtLinkClient.create({ password, info, write: async (f) => link.received(dev, Buffer.from(f), MTU) });
    devices.set(dev, c);
    return c;
  };
  try {
    await server.start();
    // (Filler that doesn't deflate much: the answer still needs many frames.)
    const filler = require("crypto").randomBytes(15000).toString("base64");
    server.setState({ running: false, cameras: [], filler });
    out.info = { name: info.name, salt: !!info.salt, iter: info.iter, key: "key" in info };
    const a = client("/org/bluez/hci0/dev_AA", "correct horse 42");
    const r = await a.request({ path: "/api/state" });
    const st = JSON.parse(new TextDecoder().decode(r.bytes));
    out.state = { status: r.status, type: r.type, host: !!st.host, filler: st.filler === filler, framesMax: Math.max(...sent), frames: sent.length };
    // An answer that deflates (the page's usual state): a few frames, as it was.
    server.setState({ running: false, cameras: [], note: "camera ".repeat(3000) });
    sent.length = 0;
    const small = await a.request({ path: "/api/state" });
    out.deflated = { frames: sent.length, whole: JSON.parse(new TextDecoder().decode(small.bytes)).note === "camera ".repeat(3000) };
    server.setState({ running: false, cameras: [], filler });
    const cmd = await a.request({ method: "POST", path: "/api/command", body: JSON.stringify({ action: "scan" }) });
    out.command = { status: cmd.status, body: JSON.parse(new TextDecoder().decode(cmd.bytes)) };
    // Another device near by: its notifications are A's too, but it can't read them, nor use A's session.
    const heard = [];
    devices.set("/org/bluez/hci0/dev_EVE", { received: (b) => heard.push(b) });
    const before = heard.length;
    await a.request({ path: "/api/state" });
    const sealed = Buffer.concat(heard.slice(before).map((b) => Buffer.from(b.subarray(6))));
    out.overheard = { frames: heard.length - before, plainHost: sealed.includes(Buffer.from(String(st.host))), plainFiller: sealed.includes(Buffer.from(filler.slice(500, 524))) };
    const stolen = [];
    devices.set("/org/bluez/hci0/dev_EVE", { received: (b) => b[0] === 4 && stolen.push(new TextDecoder().decode(b.subarray(6))) });
    const f = Buffer.from(heard[heard.length - 1]);
    f[0] = 3;
    link.received("/org/bluez/hci0/dev_EVE", f, MTU);
    out.stolen = [...stolen]; // (what it heard back, before anyone else's)
    // The wrong password: told so.
    const b = client("/org/bluez/hci0/dev_BB", "wrong horse 42");
    out.wrong = await b.request({ path: "/api/state" }).then(() => "let in", (err) => (err.password ? "password" : err.message));
    // A second device with the right one: its own session, both work.
    const c = client("/org/bluez/hci0/dev_CC", "correct horse 42");
    out.two = [(await c.request({ path: "/api/state" })).status, (await a.request({ path: "/api/state" })).status];
    // The server: the link's token only from itself; the Bluetooth network only with the password.
    const base = `http://127.0.0.1:${server.port}`;
    out.direct = [
      (await fetch(base + "/api/state")).status,
      (await fetch(base + "/api/state", { headers: { "X-HT-Relay": server.relayToken } })).status,
      (await fetch(base + "/api/state", { headers: { "X-HT-Relay": "0".repeat(48) } })).status,
    ];
    const req = (password) => ({ headers: { "x-bluetooth-password": password } });
    out.network = [
      server.bluetoothPeer(req("correct horse 42"), "10.43.0.1", "10.43.0.7"),
      server.bluetoothPeer(req("wrong horse 42"), "10.43.0.1", "10.43.0.8"),
      server.bluetoothPeer(req("correct horse 42"), "192.168.1.5", "192.168.1.9"),
      server.bluetoothPeer(req(""), "10.43.0.1", "10.43.0.9"),
    ];
    // A phone app's Bluetooth: one seen advertising but not taking connections is said so at once.
    const busy = BtLinkClient.capacitorBluetooth({ scan: async () => ({ devices: [{ id: "AA:BB:CC:DD:EE:FF", name: "Busy PC", connectable: false }] }) }, { prefer: "Busy PC" });
    out.busy = await busy.requestDevice().then(() => "picked", (err) => err.message);
    // ...and connecting, it's asked to check Hand Tracker's three characteristics are there (the iPhone says how to
    // see a rig's services anew when one isn't: it kept an older layout), but not a work rig's.
    const asked = [];
    const stub = { scan: async () => ({ devices: [{ id: "11:22:33:44:55:66", name: "Rig" }] }), addListener: async () => ({ remove() {} }), connect: async (o) => asked.push(o) };
    for (const service of [BtLinkClient.SERVICE, require("../rig-ble.js").SERVICE]) await (await BtLinkClient.capacitorBluetooth(stub, { prefer: "Rig", service }).requestDevice()).gatt.connect();
    out.characteristicsAsked = asked.map((o) => o.characteristics || "none");
    // The Linux helper (BlueZ) is carried outside app.asar (Python runs it) and compiles.
    const helper = path.join(__dirname, "..", "electron", "bluetooth-helper-linux.py");
    const py = ["python3", "python"].map((cmd) => spawnSync(cmd, ["-c", `import py_compile; py_compile.compile(r"${helper}", doraise=True)`], { encoding: "utf8" })).find((x) => !x.error);
    out.helper = { compiles: py ? py.status === 0 : "no python here", unpacked: JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).build.asarUnpack.includes("electron/bluetooth-helper-linux.py") };
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    server.stop();
  }
  check("Remote recording over Bluetooth: the right password gets a session, each request sealed and relayed to the server (as from its hotspot), a long answer in frames that fit; the wrong password is told so; another device near by reads none of it and can't use its session; two devices at once; one seen but not taking connections said so at once; the server takes the link's token only from itself, the Bluetooth network only with the password",
    !out.error && out.info.name === "check-rig" && out.info.salt && out.info.iter >= 100000 && !out.info.key &&
      out.characteristicsAsked && out.characteristicsAsked.join("|") === `${[BtLinkClient.INFO, BtLinkClient.RX, BtLinkClient.TX].join(",")}|none` &&
      out.state.status === 200 && /json/.test(out.state.type) && out.state.host && out.state.filler && out.state.framesMax <= MTU - 3 && out.state.frames > 80 &&
      out.deflated.whole && out.deflated.frames <= 3 &&
      out.command.status === 200 && out.command.body.ok === true && /did scan/.test(out.command.body.message) &&
      out.overheard.frames > 80 && !out.overheard.plainHost && !out.overheard.plainFiller && out.stolen.join() === "session" &&
      out.wrong === "password" && out.two.join() === "200,200" && /Busy PC is near by, but its Bluetooth isn't taking connections/.test(out.busy) &&
      out.direct.join() === "401,200,401" && out.network.join() === "true,false,false,false" && out.helper.compiles !== false && out.helper.unpacked,
    JSON.stringify(out));
}

// The remote recording page over Bluetooth (remote-client.html?bt=…), as in Chrome or the
// desktop app, against the real link and server: a stand-in Web Bluetooth device in the page
// carries its frames (to here, and back as notifications). The Bluetooth panel asks for the
// password; the wrong one is said; the right one connects, the page shows the computer (over
// Bluetooth), its buttons work, a camera's picture comes when its box is tapped; the password
// isn't kept, only its key, and with that the page connects again without it.
async function checkBluetoothPage() {
  const { BluetoothLink, makeSecret } = require("../electron/bluetooth-link.js");
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const out = {};
  const secret = { ...makeSecret("correct horse 42"), from: "set" };
  const asked = [];
  const server = new RemoteRecordServer({ keyStore: null, page: () => "", ask: async (action, extra) => (asked.push(action), { ok: true, message: `did ${action}` }) });
  let win = null;
  const send = (frame) => win && !win.isDestroyed() && win.webContents.executeJavaScript(`window.__btNotify && window.__btNotify("${frame.toString("base64")}")`).catch(() => {});
  const link = new BluetoothLink({ name: "check-rig", secret: () => secret, relay: (r) => server.relay(r), send });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let camera = null;
  try {
    await server.start();
    const jpeg = require("electron").nativeImage.createFromBitmap(Buffer.alloc(64 * 48 * 4, 120), { width: 64, height: 48 }).toJPEG(70);
    server.setState({ running: true, recording: false, cameras: [{ index: 0, name: "Cam", label: "Cam", roleId: "head", role: "Head", fps: 30, hands: [], rotation: 0, mirror: false }], mode: "freeform", requirement: { ok: true } });
    server.setPreview(0, jpeg);
    camera = setInterval(() => server.setPreview(0, jpeg), 300); // (a camera's new pictures)
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { backgroundThrottling: false } }); // (the app's own pages: its session)
    // The page's writes come here (as console lines), each a frame from the device.
    win.webContents.on("console-message", (e) => {
      const m = /^BTW:([A-Za-z0-9+/=]+)$/.exec(e.message || "");
      if (m) link.received("/dev/check-phone", Buffer.from(m[1], "base64"), 247);
    });
    // A stand-in Web Bluetooth (before the page's scripts): one device offering the link.
    win.webContents.on("dom-ready", () => win.webContents.executeJavaScript(`(() => {
      const INFO = ${JSON.stringify(link.info().toString())};
      const listeners = [];
      const tx = { addEventListener: (t, f) => listeners.push(f), startNotifications: async () => tx };
      window.__btNotify = (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        for (const f of listeners) f({ target: { value: new DataView(bytes.buffer) } });
      };
      window.__btRequests = 0;
      const ch = (uuid) => uuid.startsWith("48540002") ? { readValue: async () => new DataView(new TextEncoder().encode(INFO).buffer) }
        : uuid.startsWith("48540003") ? { writeValueWithResponse: async (f) => console.log("BTW:" + btoa(String.fromCharCode(...new Uint8Array(f.buffer || f)))) } : tx;
      const device = { name: "check-rig", addEventListener: () => {}, gatt: { connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async (u) => ch(u) }) }), disconnect: () => {} } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => (window.__btRequests++, device) } });
      return true;
    })()`).catch(() => {}));
    await win.loadURL("app://hand-tracker/remote-client.html?bt=check-rig");
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page over Bluetooth");
    const PAGE = `
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
    `;
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      localStorage.removeItem("hand-tracker-bluetooth-keys"); // (from scratch)
      const out = { panel: !!(await until(() => !$("btPanel").hidden)), note: $("btNote").textContent };
      $("btPassword").value = "wrong horse 42";
      $("btConnect").click();
      out.wrong = await until(() => /isn't its password/.test($("message").textContent) && $("message").textContent);
      $("btPassword").value = "correct horse 42";
      $("btConnect").click();
      out.title = await until(() => /Remote Recording on .+ [(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent);
      out.panelGone = $("btPanel").hidden;
      out.kept = localStorage.getItem("hand-tracker-bluetooth-keys") || "";
      out.camera = await until(() => document.querySelector("#cam0 .pic span") && /tap for its picture/.test(document.querySelector("#cam0 .pic span").textContent) && document.querySelector("#cam0 img").hidden);
      document.querySelector("#cam0 .pic").click();
      out.picture = !!(await until(() => !document.querySelector("#cam0 img").hidden && document.querySelector("#cam0 img").naturalWidth === 64));
      out.full = !!document.getElementById("full") && !document.getElementById("full").hidden;
      // A tap on that picture opens it full screen.
      document.querySelector("#cam0 .pic").click();
      out.fullOnPicture = !!(await until(() => !document.getElementById("full").hidden, 3000));
      history.back();
      await until(() => document.getElementById("full").hidden, 3000);
      return out;
    })()`));
    await pjs(`document.getElementById("offBtn").click(), true`);
    await sleep(1500);
    out.asked = asked.slice();
    // A new page: the key kept, no password typed, connects.
    await win.loadURL("app://hand-tracker/remote-client.html?bt=check-rig");
    Object.assign(out, { again: await pjs(`(async () => {
      ${PAGE}
      await until(() => !$("btPanel").hidden);
      $("btConnect").click();
      return { title: await until(() => /[(]Bluetooth[)]/.test($("title").textContent) && $("title").textContent), requests: window.__btRequests };
    })()`) });
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    clearInterval(camera);
    if (win) win.destroy();
    server.stop();
  }
  check("The remote recording page over Bluetooth: its panel asks for the password, the wrong one is said, the right one connects (the page shows the computer, over Bluetooth); its buttons work; a camera's picture comes when its box is tapped (not full screen), and a tap on that picture opens it full screen; only the password's key is kept, and with it the page connects again without the password",
    !out.error && out.panel && /over Bluetooth/.test(out.note) && out.wrong && /\(Bluetooth\)/.test(out.title || "") && out.panelGone &&
      out.kept && !out.kept.includes("correct horse") && /"[A-Za-z0-9+/=]{20,}":"[A-Za-z0-9+/=]{40,}"/.test(out.kept) &&
      out.camera && out.picture && !out.full && out.fullOnPicture && out.asked.includes("close") && out.again && /\(Bluetooth\)/.test(out.again.title || ""),
    JSON.stringify({ ...out, kept: out.kept ? `${out.kept.length} chars` : out.kept }));
}

// A camera clip as the browser's recorder makes it (a fragmented MP4) is saved a plain MP4: the
// sound made AAC when it's Opus (Linux's recorder has no AAC), the picture copied as it was.
async function checkClipMp4() {
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "ht-clip-"));
  const make = (name, sound) => {
    const f = path.join(dir, name);
    spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
      "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", ...sound, "-movflags", "frag_keyframe+empty_moov+default_base_moof", f]);
    return f;
  };
  const opus = make("opus.mp4", ["-c:a", "libopus"]), aac = make("aac.mp4", ["-c:a", "aac"]);
  const before = { opus: clipInfo(opus), aac: clipInfo(aac) };
  const done = { opus: await exporter.finishClip(opus, "video/mp4;codecs=avc1.42000c,opus"), aac: await exporter.finishClip(aac, "video/mp4;codecs=avc1.42000c,mp4a.40.2") };
  const after = { opus: clipInfo(opus), aac: clipInfo(aac) };
  const broken = path.join(dir, "broken.mp4");
  fs.writeFileSync(broken, Buffer.from("not a video"));
  const kept = { redone: await exporter.finishClip(broken, "video/mp4;codecs=avc1,opus"), same: fs.readFileSync(broken, "utf8") === "not a video", parts: fs.readdirSync(dir).filter((n) => n.endsWith(".part")) };
  fs.rmSync(dir, { recursive: true, force: true });
  check("A camera clip as the recorder makes it (fragmented MP4) is saved a plain MP4 with AAC sound (Opus made AAC, the picture copied); one ffmpeg can't read is left as it was",
    before.opus.fragmented && before.opus.sound === "opus" && before.aac.fragmented && done.opus && done.aac &&
      ["opus", "aac"].every((k) => after[k].plain && after[k].sound === "aac" && after[k].video === before[k].video && Math.abs(after[k].seconds - before[k].seconds) < 0.1) &&
      !kept.redone && kept.same && kept.parts.length === 0,
    JSON.stringify({ before, done, after, kept }));
}

// A video file's layout (top-level MP4 boxes: plain is moov before mdat, no moof), its picture
// and sound codecs and length, as ffmpeg reads them.
function clipInfo(file) {
  const b = fs.readFileSync(file);
  const boxes = [];
  for (let i = 0; i + 8 <= b.length && boxes.length < 400; ) {
    const n = b.readUInt32BE(i);
    boxes.push(b.toString("latin1", i + 4, i + 8));
    if (n < 8) break;
    i += n;
  }
  const info = String(spawnSync(exporter.ffmpegPath, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr);
  const t = (info.match(/Duration: (\d+):(\d+):([\d.]+)/) || []).slice(1).map(Number);
  return {
    plain: boxes[0] === "ftyp" && boxes.indexOf("moov") > 0 && boxes.indexOf("moov") < boxes.indexOf("mdat") && !boxes.includes("moof"),
    fragmented: boxes.includes("moof"),
    video: (info.match(/Video: (\w+)/) || [])[1] || "none",
    sound: (info.match(/Audio: (\w+)/) || [])[1] || "none",
    seconds: t.length === 3 ? t[0] * 3600 + t[1] * 60 + t[2] : 0,
  };
}

function checkLinuxInput() {
  const root = path.join(__dirname, "..");
  const { KEYS, LINUX_KEYS } = require("../electron/input.js");
  const helper = path.join(root, "electron", "input-helper-linux.py");
  const helperSrc = fs.readFileSync(helper, "utf8");
  const windowsSrc = fs.readFileSync(path.join(root, "electron", "input-helper.ps1"), "utf8");
  const build = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).build;
  const install = fs.readFileSync(path.join(root, "build", "linux", "after-install-uinput.sh"), "utf8");
  const remove = fs.readFileSync(path.join(root, "build", "linux", "after-remove-uinput.sh"), "utf8");
  const rule = /cat > \/lib\/udev\/rules\.d\/(\d+)-hand-tracker-uinput\.rules <<'RULES'\n([\s\S]*?)\nRULES/.exec(install.replace(/\r\n/g, "\n"));
  const windowsCommands = [...windowsSrc.matchAll(/case "([a-z]+)":/g)].map((m) => m[1]);
  const py = ["python3", "python"].map((c) => spawnSync(c, ["-c", `import py_compile; py_compile.compile(r"${helper}", doraise=True)`], { encoding: "utf8" })).find((r) => !r.error);
  const out = {
    missing: Object.keys(KEYS).filter((k) => !Number.isInteger(LINUX_KEYS[k]) || LINUX_KEYS[k] < 1 || LINUX_KEYS[k] > 255),
    combo: ["ctrl", "shift", "s", "win", "f12", "enter"].map((k) => LINUX_KEYS[k]),
    commandsMissing: windowsCommands.filter((c) => !new RegExp(`"${c}"`).test(helperSrc)),
    compiles: py ? py.status === 0 : "no python here",
    unpacked: build.asarUnpack.includes("electron/input-helper-linux.py"),
    rule: rule ? { number: Number(rule[1]), uaccess: /KERNEL=="uinput"/.test(rule[2]) && /TAG\+="uaccess"/.test(rule[2]) } : null,
    removed: /rm -f \/lib\/udev\/rules\.d\/\d+-hand-tracker-uinput\.rules/.test(remove),
  };
  check("Linux with a Wayland desktop: every key has its Linux key code, the virtual mouse and keyboard's helper takes the Windows helper's commands, compiles and is carried outside app.asar, and the .deb lets whoever is logged in at the screen use /dev/uinput (a rule logind applies, removed with the app)",
    out.missing.length === 0 && out.combo.join() === "29,42,31,125,88,28" && windowsCommands.length >= 10 && out.commandsMissing.length === 0 &&
      out.compiles !== false && out.unpacked && out.rule && out.rule.number < 73 && out.rule.uaccess && out.removed,
    JSON.stringify(out));
}

// The website's hand mouse moving this computer's pointer through the app (electron/web-link.js),
// on a spare port with a stand-in for the mouse (the real pointer isn't touched): only from the
// website's own pages, addressed to this computer itself, and only what the hand mouse does.
async function checkWebLink() {
  const { WebLink, cleanInput } = require("../electron/web-link.js");
  const done = [];
  const link = new WebLink({ port: 47893, handle: async (type, data) => done.push({ type, data }) });
  await link.start();
  const ask = (method, pathName, { origin = "https://hand-tracker.pages.dev", host = "127.0.0.1:47893", body = null, headers = {} } = {}) =>
    new Promise((resolve) => {
      const req = require("http").request({ host: "127.0.0.1", port: 47893, method, path: pathName, headers: { Host: host, ...(origin ? { Origin: origin } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers } }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on("error", (err) => resolve({ status: 0, text: String(err) }));
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  const out = {};
  out.preflight = await ask("OPTIONS", "/input", { headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Private-Network": "true" } });
  out.preflight = { status: out.preflight.status, allowOrigin: out.preflight.headers["access-control-allow-origin"], privateNetwork: out.preflight.headers["access-control-allow-private-network"] };
  // (The website at its own domain too.)
  out.domains = [];
  for (const origin of ["https://hand-tracker.com", "https://www.hand-tracker.com"]) {
    const r = await ask("OPTIONS", "/input", { origin, headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Private-Network": "true" } });
    out.domains.push(r.status === 204 && r.headers["access-control-allow-origin"] === origin);
  }
  out.status = (await ask("GET", "/status")).status;
  out.move = (await ask("POST", "/input", { body: { type: "pointer", data: { nx: 0.25, ny: 0.75, screen: "primary" } } })).status;
  out.click = (await ask("POST", "/input", { body: { type: "button", data: { which: "left", action: "click" } } })).status;
  out.otherSite = (await ask("POST", "/input", { origin: "https://evil.example", body: { type: "button", data: { which: "left", action: "click" } } })).status;
  out.noOrigin = (await ask("POST", "/input", { origin: null, body: { type: "text", data: { text: "x" } } })).status;
  out.otherHost = (await ask("POST", "/input", { host: "evil.example:47893", body: { type: "text", data: { text: "x" } } })).status;
  out.nonsense = (await ask("POST", "/input", { body: { type: "shell", data: { cmd: "rm" } } })).status;
  out.badKey = (await ask("POST", "/input", { body: { type: "key", data: { combo: "ctrl+alt+$(x)" } } })).status;
  link.stop();
  out.done = done.map((d) => `${d.type}:${JSON.stringify(d.data)}`);
  out.clean = [cleanInput({ type: "pointer", data: { nx: 2, ny: 0 } }), cleanInput({ type: "wheel", data: { notches: 99 } })];
  check("The website's hand mouse reaches this computer's pointer only through the app's switch: from the website's own pages (hand-tracker.pages.dev, hand-tracker.com), addressed to this computer, only pointer, buttons, wheel, keys and text (a browser's preflight answered, with Chrome's private-network header)",
    out.preflight.status === 204 && out.preflight.allowOrigin === "https://hand-tracker.pages.dev" && out.preflight.privateNetwork === "true" && out.domains.every(Boolean) &&
      out.status === 200 && out.move === 200 && out.click === 200 && out.otherSite === 403 && out.noOrigin === 403 && out.otherHost === 403 &&
      out.nonsense === 400 && out.badKey === 400 && out.clean.every((c) => c === null) &&
      out.done.join(" | ") === 'pointer:{"nx":0.25,"ny":0.75,"screen":"primary"} | button:{"which":"left","action":"click"}',
    JSON.stringify(out));
}

// The website's Download menu (download-menu.js): not in the app; on the website, each app's file
// for each device on the "Latest build" release (named with the website's version), and picking one
// shows how to install it on that device (the link itself downloads it; Recording Converter's
// steps don't ask for the camera, which it doesn't use; Cluster has its 32-bit Android build too,
// 2026-12-05). A copy run from the source folder has no version: just the release's page.
async function checkWebsiteDownloads(js) {
  const out = { inApp: await js("document.getElementById('downloadMenu').hidden") };
  let win = null;
  try {
    // The website: the page without the app's bridge.
    win = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { partition: "check-website-downloads", backgroundThrottling: false } });
    await win.loadFile(path.join(__dirname, "..", "index.html"));
    out.site = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      for (let i = 0; i < 100 && $("downloadMenu").hidden; i++) await sleep(100);
      const unversioned = [...$("downloadList").querySelectorAll("a")].map((a) => a.href);
      DownloadMenu.init("1.2.3"); // (as the website's build has it)
      // (the file links download: kept from leaving this page)
      window.addEventListener("click", (e) => e.target.closest && e.target.closest("#downloadList .dl-files a") && e.preventDefault());
      const apps = [...document.querySelectorAll("#downloadList .dl-app")].map((e) => e.textContent);
      const files = [...document.querySelectorAll("#downloadList .dl-files a")].map((a) => a.textContent + "=" + a.href.split("/").pop());
      const pick = async (app, device) => {
        $("downloadMenu").querySelector("summary").click();
        await sleep(50);
        const open = $("downloadMenu").open;
        const block = [...document.querySelectorAll("#downloadList .dl-app")].find((e) => e.textContent === app).nextElementSibling;
        [...block.querySelectorAll("a")].find((a) => a.textContent === device).click();
        await sleep(50);
        const shown = { open, menuClosed: !$("downloadMenu").open, dialog: !$("installDialog").hidden, title: $("installTitle").textContent, steps: [...$("installSteps").children].map((li) => li.textContent).join(" | "), again: $("installAgain").href.split("/").pop() };
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        shown.closed = $("installDialog").hidden;
        return shown;
      };
      return { unversioned, apps, files, android: await pick("Hand Tracker", "Android"), pi: await pick("Remote Recording", "Raspberry Pi"), iphone: await pick("Hand Mouse", "iPhone"),
        converter: await pick("Recording Converter", "Android"), models: await pick("3D Models", "Linux"), plants: await pick("Plant & Fungus Namer", "Raspberry Pi"), signs: await pick("Sign Reader", "Mac (Apple chip)"), recipes: await pick("Recipe Builder", "Android"), chrome: await pick("Chrome extension", "Chrome, Edge"),
        cluster32: await pick("Cluster", "Android (32-bit)") };
    })()`, true), "the website's Download menu");
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
  const s = out.site || {};
  const each = (file, deb) => [`Windows=${file}-1.2.3-portable.exe`, `Mac (Apple chip)=${file}-1.2.3-mac-arm64.dmg`, `Mac (Intel)=${file}-1.2.3-mac-x64.dmg`, `Linux=${deb}_1.2.3_amd64.deb`, `Raspberry Pi=${deb}_1.2.3_arm64.deb`, `Android=${file}-1.2.3.apk`, `iPhone=${file}-1.2.3-ios-unsigned.ipa`];
  // (Hand Tracker and Cluster: their 32-bit Android builds after their usual ones)
  const with32 = (list, file) => (list.splice(list.indexOf(`Android=${file}-1.2.3.apk`) + 1, 0, `Android (32-bit)=${file}32-1.2.3.apk`), list);
  const cluster = with32(each("Cluster", "hand-tracker-cluster"), "Cluster");
  const files = [...with32(each("HandTracker", "hand-tracker"), "HandTracker"), ...each("HandMouse", "hand-mouse"), ...each("RemoteRecording", "remote-recording"), ...each("RecordingConverter", "recording-converter"),
    ...each("3DModels", "3d-models"), ...each("PlantFungusNamer", "plant-fungus-namer"), ...each("SignReader", "sign-reader"), ...each("RecipeBuilder", "recipe-builder"), ...cluster, ...each("ClusterCall", "cluster-call"), "Chrome, Edge=HandTracker-1.2.3-chrome-extension.zip"];
  const shown = (p, title, again, words) => p && p.open && p.menuClosed && p.dialog && p.closed && p.title === title && p.again === again && words.every((w) => p.steps.includes(w));
  check("The website's Download menu (not in the app): each app's file for each device on the Latest build release, named with the website's version (just the release's page without one); picking one shows how to install it on that device",
    !out.error && out.inApp === true && (s.unversioned || []).join() === "https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build" &&
      (s.apps || []).join() === "Hand Tracker,Hand Mouse,Remote Recording,Recording Converter,3D Models,Plant & Fungus Namer,Sign Reader,Recipe Builder,Cluster,Cluster Call,Chrome extension" && (s.files || []).join() === files.join() &&
      shown(s.android, "Hand Tracker for Android", "HandTracker-1.2.3.apk", ["HandTracker-1.2.3.apk", "install unknown apps", "Allow restricted settings"]) &&
      shown(s.pi, "Remote Recording for Raspberry Pi", "remote-recording_1.2.3_arm64.deb", ["sudo apt install ./remote-recording_1.2.3_arm64.deb", "Open Remote Recording from the app menu"]) &&
      shown(s.iphone, "Hand Mouse for iPhone and iPad", "HandMouse-1.2.3-ios-unsigned.ipa", ["Sideloadly", "VPN & Device Management", "7 days"]) &&
      shown(s.converter, "Recording Converter for Android", "RecordingConverter-1.2.3.apk", ["RecordingConverter-1.2.3.apk", "install unknown apps"]) && !/camera/i.test(s.converter.steps) &&
      shown(s.models, "3D Models for Linux", "3d-models_1.2.3_amd64.deb", ["sudo apt install ./3d-models_1.2.3_amd64.deb", "Open 3D Models from the app menu"]) &&
      shown(s.plants, "Plant & Fungus Namer for Raspberry Pi", "plant-fungus-namer_1.2.3_arm64.deb", ["sudo apt install ./plant-fungus-namer_1.2.3_arm64.deb", "Open Plant & Fungus Namer from the app menu"]) &&
      shown(s.signs, "Sign Reader for Mac", "SignReader-1.2.3-mac-arm64.dmg", ["drag Sign Reader into Applications", "Allow the camera"]) &&
      shown(s.recipes, "Recipe Builder for Android", "RecipeBuilder-1.2.3.apk", ["RecipeBuilder-1.2.3.apk", "install unknown apps"]) && !/camera/i.test(s.recipes.steps) &&
      shown(s.chrome, "Hand Tracker Chrome extension", "HandTracker-1.2.3-chrome-extension.zip", ["Load unpacked", "Developer mode"]) &&
      shown(s.cluster32, "Cluster for Android (32-bit)", "Cluster32-1.2.3.apk", ["Cluster32-1.2.3.apk", "install unknown apps"]),
    JSON.stringify(out));
}

// What only the website shows (the user, 2026-12-26: "Add a "Get it on Google Play" button that's easy to see on phones and
// computers", "Show it only in a web browser, not inside the Android, desktop or iPhone apps" and "Add the hand tracker
// overview as another page but the first one"), on the website as it's built:
//  - Google's badge, its file as it came from Google, linked to the listing: near the top at every size and in every look, at
//    least 28 px high and with a quarter of its height clear around it (Google's rules for it);
//  - the overview, the first link of the pages: its sections, each app's files as the Download menu has them, its printing.
// This app shows neither, and the computer apps don't pack them (the phones' apps: check-android.js).
async function checkWebsiteOnly(js) {
  const LISTING = "https://play.google.com/store/apps/details?id=com.handtracker.app";
  const BADGE = "f72611e2df8e8820"; // (the start of the sha256 of Google's en_badge_web_generic.png)
  const out = {}, errors = [];
  let win = null, site = null, models = null;
  try {
    out.app = await js(`(() => { const b = document.getElementById("playBadge"); return { hidden: b.hidden, empty: !b.children.length, overview: document.getElementById("overviewLink").hidden }; })()`);
    const files = require("../package.json").build.files;
    out.packed = ["google-play-badge.png", "overview.html"].filter((f) => files.includes(f)).concat(files.indexOf("!overview.js") > files.indexOf("*.js") ? [] : ["overview.js"]);
    models = await serveModels();
    site = await serveSite(models.cache);
    out.badge = require("crypto").createHash("sha256").update(fs.readFileSync(path.join(builtSite, "google-play-badge.png"))).digest("hex").slice(0, 16);
    out.versioned = /src="overview\.js\?v=[0-9a-f]{10}"/.test(fs.readFileSync(path.join(builtSite, "overview.html"), "utf8"));
    win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true, webPreferences: { partition: "check-website-only", backgroundThrottling: false } });
    win.webContents.on("console-message", (...args) => {
      const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
      if (d.level === "error" || d.level === 3) errors.push(d.message);
    });
    const page = (code, what) => withLimit(win.webContents.executeJavaScript(`(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (id) => document.getElementById(id); ${code} })()`, true), what);
    await win.loadURL(site.url);
    out.sizes = [];
    for (const [w, h] of [[1280, 800], [914, 500], [390, 780], [320, 640]]) {
      win.setContentSize(w, h);
      out.sizes.push(await page(`
        for (let i = 0; i < 100 && ($("playBadge").hidden || !$("playBadge").querySelector("img").naturalWidth || Math.abs(innerWidth - ${w}) > 3); i++) await sleep(50);
        const link = $("playBadge"), img = link.querySelector("img"), looks = {};
        for (const look of ["glass", "dark", "light", "bright"]) {
          Appearance.set(look);
          await sleep(30);
          // (where Google's picture, 646 by 250, has the badge itself: 41 in from each side)
          const p = img.getBoundingClientRect(), x = p.width * 41 / 646, y = p.height * 41 / 250;
          const b = { l: p.left + x, r: p.right - x, t: p.top + y, b: p.bottom - y }, high = b.b - b.t;
          const beside = [...document.querySelectorAll("header > *:not(#playBadge):not(.spacer), #layout")].filter((e) => e.getClientRects().length && e.getBoundingClientRect().width);
          const clear = Math.min(b.l, b.t, innerWidth - b.r, ...beside.map((e) => { const r = e.getBoundingClientRect(); return Math.max(b.l - r.right, r.left - b.r, b.t - r.bottom, r.top - b.b); }));
          const s = getComputedStyle(img);
          looks[look] = [Math.round(high), +(clear / high).toFixed(3), Math.round(b.t), link.contains(document.elementFromPoint((b.l + b.r) / 2, (b.t + b.b) / 2)) && s.opacity === "1" && s.filter === "none" && Math.abs(p.width / p.height - 646 / 250) < 0.01];
        }
        const pages = [...document.querySelectorAll("header a.header-link")].filter((a) => a.getClientRects().length);
        return { w: innerWidth, looks, link: [link.href, link.target, link.rel, img.alt, img.naturalWidth, img.naturalHeight], first: pages[0].id + "|" + pages[0].textContent + "|" + pages[0].getAttribute("href"), second: pages[1].getAttribute("href"), fits: document.documentElement.scrollWidth <= innerWidth };`, "the website's badge"));
    }
    const menu = await page(`return [...document.querySelectorAll("#downloadList .dl-files a")].map((a) => a.href).sort();`, "the Download menu's files");
    // The overview, opened from there.
    errors.length = 0;
    win.setContentSize(390, 780);
    await win.loadURL(site.url + "overview.html");
    out.overview = await page(`
      const parts = [...document.querySelectorAll(".part")], open = () => parts.filter((p) => p.open).length, look = () => document.documentElement.dataset.look;
      const r = { title: document.title, parts: parts.length, atFirst: open(), build: $("builtWhen").textContent };
      $("openAll").click();
      await sleep(100);
      r.all = open();
      r.fits = document.documentElement.scrollWidth <= innerWidth;
      $("closeAll").click();
      parts[2].open = true;
      Appearance.set("dark");
      dispatchEvent(new Event("beforeprint"));
      r.printing = [open(), look()];
      dispatchEvent(new Event("afterprint"));
      r.printed = [open(), parts[2].open, look()];
      const badge = document.querySelector("a.play-badge"), img = badge.querySelector("img");
      for (let i = 0; i < 100 && !img.naturalWidth; i++) await sleep(50);
      r.badge = [badge.href, img.alt, img.naturalWidth, Math.round(img.getBoundingClientRect().height * 168 / 250)];
      r.open = document.querySelector("a.open-it").href === location.origin + "/";
      parts[0].open = true; // (the apps' buttons are in it)
      const picked = (b) => {
        b.click();
        const list = [...$("filesList").querySelectorAll("a")].map((a) => a.href), shown = !$("files").hidden && document.activeElement === $("filesClose");
        dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        return { list, right: shown && $("files").hidden && document.activeElement === b };
      };
      const by = (name) => [...document.querySelectorAll("[data-" + name + "]")].map((b) => ({ is: b.dataset[name], ...picked(b) }));
      return { ...r, apps: by("app"), systems: by("os") };`, "the overview");
    const files2 = (list) => list.flatMap((x) => x.list).filter((href) => href !== LISTING).sort().join();
    const play = (list) => list.filter((x) => x.list[0] === LISTING).map((x) => x.is).join();
    const o = out.overview;
    out.files = { menu: menu.length, apps: files2(o.apps) === menu.join(), systems: files2(o.systems) === menu.join(), play: [play(o.apps), play(o.systems)], right: [...o.apps, ...o.systems].every((x) => x.right) };
    delete o.apps;
    delete o.systems;
    out.errors = errors.slice(0, 3);
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (site) site.close();
    if (models) models.close();
  }
  const o = out.overview || {}, f = out.files || {};
  check("The website has Google Play's badge, as Google made it and linked to the listing: near the top on computers and phones, in every look, big enough and with the space around it Google asks for; not in this app",
    !out.error && out.app.hidden && out.app.empty && out.badge === BADGE && out.sizes.length === 4 &&
      out.sizes.every((s, i) => Math.abs(s.w - [1280, 914, 390, 320][i]) <= 3 && s.link.join() === [LISTING, "_blank", "noopener", "Get it on Google Play", 646, 250].join() && s.fits &&
        Object.values(s.looks).every(([high, clear, top, plain]) => high >= (i < 2 ? 32 : 44) && clear >= 0.25 && top < 100 && plain)),
    JSON.stringify({ error: out.error, app: out.app, badge: out.badge, sizes: out.sizes }));
  check("...and the overview, its first page: every section, each app's files as the Download menu has them, Google Play first for Android, all of it opened in the light look to print; not in the computer apps",
    !out.error && out.app.overview && !out.packed.length && out.versioned && out.sizes.every((s) => s.first === "overviewLink|Overview ↗|overview.html" && s.second === "viewer.html") &&
      o.title === "Hand Tracker: overview" && o.parts === 17 && o.atFirst === 0 && o.all === 17 && o.fits && o.printing.join() === "17,light" && o.printed.join() === "1,true,dark" &&
      new RegExp(`^ \\(version ${require("../package.json").version.replace(/[.]/g, "[.]")}, built [A-Z][a-z]+ \\d+, 20\\d\\d\\)$`).test(o.build) && o.badge.slice(0, 3).join() === [LISTING, "Get it on Google Play", 646].join() && o.badge[3] >= 28 && o.open &&
      f.menu > 60 && f.apps && f.systems && f.play.join("|") === "Hand Tracker|android" && f.right && !out.errors.length,
    JSON.stringify({ error: out.error, packed: out.packed, versioned: out.versioned, overview: o, files: f, errors: out.errors }));
}

// The website's own hand mouse pointer (web-pc.js) on this page: it clicks a button, types into a
// box and scrolls a list where it's pointing; and the app's switch for the website turns on (and
// says no to anything but the website).
// An iPhone or iPad worked instead of this computer, with this computer as its Bluetooth mouse
// and keyboard (hid-core.js's reports): the pointer pushed into the corner first, then moved by
// the difference, and pushed past an edge it goes to; clicks, Home, keys and letters as their
// reports; unknown keys and letters refused. The Windows helper builds with the C# compiler
// Windows has, and starts; the Linux one is valid Python. In the app, "Controls: an iPhone or
// iPad" starts the helper (a stand-in here: nothing over Bluetooth), says when one's connected,
// and the hand mouse, keys and typing go to it, not this computer; back to "this computer" it
// stops.
async function checkIphoneMouse(js) {
  const H = require("../hid-core.js");
  const out = {};
  const got = [];
  const dev = H.create({ send: (id, b) => got.push(`${id}:${b.join(",")}`), screen: H.screenFor("iphone") });
  dev.pointer(0.5, 0.5);
  out.home = got.length === 24 && got.slice(0, 20).every((r) => r === "2:0,129,129,0");
  out.first = got.slice(20).join(" ");
  got.length = 0;
  dev.pointer(0, 0.5);
  const sum = (i) => got.reduce((n, r) => n + ((Number(r.split(/[:,]/)[i]) << 24) >> 24), 0);
  out.edge = [sum(2), sum(3)];
  got.length = 0;
  dev.button("left", "click");
  dev.key("homescreen");
  dev.key("cmd+h");
  dev.text("Hi!");
  out.keys = got.join(" ");
  const refused = (f) => {
    try {
      f();
      return "";
    } catch (err) {
      return err.message;
    }
  };
  out.refused = [refused(() => dev.key("bogus")), refused(() => dev.text("héllo"))];
  // The descriptor: three reports, every collection closed.
  let ids = 0, depth = 0;
  for (let i = 0; i < H.REPORT_MAP.length; ) {
    const b = H.REPORT_MAP[i], size = [0, 1, 2, 4][b & 3];
    if (b === 0x85) ids++;
    if (b === 0xa1) depth++;
    if (b === 0xc0) depth--;
    i += 1 + size;
  }
  out.map = { ids, depth };
  // The helpers.
  if (process.platform === "win32") {
    try {
      const { KinectCamera } = require("../electron/kinect.js");
      const build = { mouse: require("../electron/bt-hid.js").buildWindowsHelper, link: require("../electron/bluetooth.js").buildWindowsHelper };
      if (KinectCamera.availableOne().ok) build.kinect = (dir) => KinectCamera.helper(dir); // (Microsoft's Kinect runtime is on this PC)
      // (each asked for twice at once, as by two windows of a new version: one build, the same helper for both)
      const built = {};
      for (const [name, ask] of Object.entries(build)) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-bthid-"));
        const [a, b] = await Promise.all([ask(dir), ask(dir)]);
        built[name] = a === b && fs.existsSync(a) && a;
      }
      out.once = Object.values(built).every(Boolean);
      out.windows = spawnSync(built.mouse, [], { encoding: "utf8", timeout: 20000 }).stdout.trim();
    } catch (err) {
      out.windows = `build failed: ${err.message}`;
    }
  }
  const py = ["python3", "python"].find((c) => spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0);
  if (py) out.linux = spawnSync(py, ["-c", "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read()); print('valid')", path.join(__dirname, "..", "electron", "bt-hid-linux.py")], { encoding: "utf8" }).stdout.trim();
  // In the app, with the stand-in helper.
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-bthid-log-")), "lines.txt");
  process.env.HAND_TRACKER_BTHID_FAKE = path.join(__dirname, "fake-bt-hid.js");
  process.env.HAND_TRACKER_BTHID_LOG = log;
  try {
    out.app = await js(`(async () => {
      const $ = (id) => document.getElementById(id);
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const pick = (v) => (($("pcTarget").value = v), $("pcTarget").dispatchEvent(new Event("change")));
      const out = { row: !$("deviceRow").hidden, optionsBefore: $("deviceOptions").hidden };
      pick("device");
      for (let i = 0; i < 100 && !/Connected to Test iPhone/.test($("deviceNote").textContent); i++) await sleep(100);
      out.note = $("deviceNote").textContent;
      out.options = !$("deviceOptions").hidden;
      out.screenHidden = $("mouseScreen").parentElement.hidden;
      desktop.pc.pointer(0.5, 0.5, "primary");
      await desktop.pc.button("left", "click");
      await desktop.pc.key("homescreen", "tap");
      await desktop.pc.text("Hi");
      await sleep(300);
      pick("computer");
      await sleep(800);
      out.noteAfter = $("deviceNote").hidden;
      out.statusAfter = (await desktop.pc.targetStatus()).target;
      return out;
    })()`);
  } catch (err) {
    out.app = { error: String((err && err.message) || err) };
  } finally {
    delete process.env.HAND_TRACKER_BTHID_FAKE;
    delete process.env.HAND_TRACKER_BTHID_LOG;
  }
  const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  out.sent = {
    args: lines[0] === `args ${Buffer.from(H.REPORT_MAP).toString("hex")} 1:8,2:4,3:2`,
    home: lines.filter((l) => l === "r 2 00818100").length,
    click: lines.includes("r 2 01000000") && lines.includes("r 2 00000000"),
    homescreen: lines.includes("r 3 2302") && lines.includes("r 3 0000"),
    typed: lines.includes("r 1 02000b0000000000") && lines.includes("r 1 00000c0000000000"),
    quit: lines[lines.length - 1] === "quit",
  };
  const a = out.app || {};
  check("An iPhone or iPad worked as this computer's Bluetooth mouse and keyboard: the pointer from the corner, then by the difference, pushed past an edge; clicks, Home, keys and letters as their reports (unknown ones refused); the Windows helper builds (once, asked for twice at once, as the other Windows helpers do) and starts, the Linux one is valid; in the app the hand mouse, keys and typing go to the iPhone once it's connected, and back to this computer it stops",
    out.home && out.first === "2:0,50,109,0 2:0,50,109,0 2:0,50,108,0 2:0,50,109,0" && out.edge[0] === -391 && out.edge[1] === 0 &&
      out.keys === "2:1,0,0,0 2:0,0,0,0 3:35,2 3:0,0 1:8,0,11,0,0,0,0,0 1:0,0,0,0,0,0,0,0 1:2,0,11,0,0,0,0,0 1:0,0,0,0,0,0,0,0 1:0,0,12,0,0,0,0,0 1:0,0,0,0,0,0,0,0 1:2,0,30,0,0,0,0,0 1:0,0,0,0,0,0,0,0" &&
      /Unknown key/.test(out.refused[0]) && /can't be typed.*é/.test(out.refused[1]) && out.map.ids === 3 && out.map.depth === 0 &&
      (process.platform !== "win32" || (/^error usage/.test(out.windows || "") && out.once)) && (!py || out.linux === "valid") &&
      a.row && a.optionsBefore && /Connected to Test iPhone/.test(a.note || "") && a.options && a.screenHidden && a.noteAfter && a.statusAfter === "computer" &&
      out.sent.args && out.sent.home === 20 && out.sent.click && out.sent.homescreen && out.sent.typed && out.sent.quit,
    JSON.stringify(out));
}

async function checkWebMouse(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;top:0;width:400px;height:300px;z-index:99999;background:#222";
    box.innerHTML = '<button id="wpBtn" style="position:absolute;left:20px;top:20px;width:100px;height:40px">Press</button>' +
      '<input id="wpText" style="position:absolute;left:20px;top:100px;width:200px;height:30px" />' +
      '<div id="wpList" style="position:absolute;left:20px;top:160px;width:200px;height:100px;overflow:auto"><div style="height:1000px"></div></div>';
    document.body.appendChild(box);
    const at = (el) => { const r = el.getBoundingClientRect(); return [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight]; };
    const p = WebPc._pagePointer();
    await p.start();
    let pressed = 0;
    document.getElementById("wpBtn").addEventListener("click", () => pressed++);
    p.pointer(...at(document.getElementById("wpBtn")));
    await p.button("left", "click");
    p.pointer(...at(document.getElementById("wpText")));
    await p.button("left", "click");
    await p.text("hello");
    await p.key("backspace");
    p.pointer(...at(document.getElementById("wpList")));
    await p.wheel(-3);
    await sleep(600);
    const out = { pressed, typed: document.getElementById("wpText").value, focused: document.activeElement && document.activeElement.id, scrolled: document.getElementById("wpList").scrollTop, pointer: !!document.getElementById("handPointer") };
    p.stop();
    // With dragScrolls (the iPhone's hand browser): a drag up the list scrolls it with the
    // pointer and glides on; a drag on the button doesn't press it; a tap still does.
    const list = document.getElementById("wpList"), q = WebPc._pagePointer({ dragScrolls: true });
    list.scrollTop = 0;
    await q.start();
    const [lx, ly] = at(list);
    q.pointer(lx, ly + 0.03);
    await q.button("left", "down");
    for (let i = 1; i <= 6; i++) { q.pointer(lx, ly + 0.03 - i * 0.04); await sleep(20); }
    const dragged = list.scrollTop;
    await q.button("left", "up");
    await sleep(700);
    out.pan = { dragged: Math.round(dragged), glided: Math.round(list.scrollTop - dragged), moved: Math.round(0.24 * innerHeight) };
    const [bx, by] = at(document.getElementById("wpBtn"));
    q.pointer(bx, by);
    await q.button("left", "down");
    for (let i = 1; i <= 4; i++) { q.pointer(bx + i * 0.01, by); await sleep(20); }
    await q.button("left", "up");
    out.pan.pressedByDrag = pressed - out.pressed;
    q.pointer(bx, by);
    await q.button("left", "click");
    out.pan.pressedByTap = pressed - out.pressed - out.pan.pressedByDrag;
    // A flick (the hand browser's quick swipe): the list scrolls with it and glides on.
    list.scrollTop = 0;
    await q.swipe(lx, ly + 0.05, lx, ly - 0.1, 120);
    await sleep(800);
    out.pan.flicked = Math.round(list.scrollTop);
    q.stop();
    box.remove();
    out.pointerGone = !document.getElementById("handPointer");
    // The desktop app's side: the switch, and the app's own page refused (it isn't the website).
    const btn = document.getElementById("webLinkToggle");
    out.desktopShown = !document.getElementById("webLinkPc").hidden;
    btn.click();
    await sleep(500);
    out.on = (await desktop.webLink.status()).on && btn.textContent.endsWith("ON");
    return out;
  })()`);
  // Asked as the app's own page would (from here, so the refusal isn't an error in its console).
  r.fromAppPage = await new Promise((resolve) => {
    const req = require("http").get({ host: "127.0.0.1", port: 47823, path: "/status", headers: { Origin: "app://hand-tracker" } }, (res) => {
      res.resume();
      resolve(res.statusCode === 200 && res.headers["access-control-allow-origin"] ? 200 : res.statusCode);
    });
    req.on("error", () => resolve("refused"));
  });
  r.off = await js(`(async () => {
    document.getElementById("webLinkToggle").click();
    await new Promise((r) => setTimeout(r, 300));
    return !(await desktop.webLink.status()).on;
  })()`);
  check("The website's hand mouse pointer clicks a button, types into a box and scrolls a list on the page where it points (as a touchscreen, for the iPhone's hand browser: a drag scrolls with the pointer and glides on, and doesn't press what it started on); the app's switch for the website turns on and off, and refuses anything but the website",
    r.pressed === 1 && r.typed === "hell" && r.focused === "wpText" && r.scrolled > 50 && r.pointer && r.pointerGone &&
      Math.abs(r.pan.dragged - r.pan.moved) <= 2 && r.pan.glided > 10 && r.pan.pressedByDrag === 0 && r.pan.pressedByTap === 1 && r.pan.flicked > r.pan.moved * 0.6 &&
      r.desktopShown && r.on && r.fromAppPage !== 200 && r.off,
    JSON.stringify(r));
}

  // An external source (a Luxonis OAK camera): pictures and MediaPipe-shaped hands pushed
  // in go through the same tracking, with the camera's confidence and measured distance.
async function checkExternalSource({ js }) {
  const ext = await js(`(async () => {
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],
      [0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    const img = Object.assign(document.createElement("canvas"), { width: 1152, height: 648 });
    await HandTracker.useExternalSource("Test OAK");
    let last = null;
    const off = HandTracker.onHandLandmarks(({ hands }) => (last = hands));
    for (let i = 0; i < 10; i++) {
      // MediaPipe's label "Left" is the person's right hand.
      HandTracker.pushExternalFrame(img, {
        multiHandLandmarks: [T.map(([x, y]) => ({ x: 0.5 + x, y: 0.7 + y, z: 0 }))],
        multiHandedness: [{ label: "Left", score: 0.95 }],
        multiHandWorldLandmarks: [T.map(([x, y]) => ({ x: x * 0.75, y: y * 0.75, z: 0 }))],
        extras: [{ score: 0.9, xyz: [100, -50, 850] }],
      }, performance.now());
      await new Promise((r) => setTimeout(r, 40));
    }
    const cam = HandTracker.getCamera();
    const h = last && last[0];
    const out = { source: cam.source, size: cam.width + "x" + cam.height, stage: stage.width + "x" + stage.height,
      side: h && h.handedness, score: h && h.trackingScore, distance: h && h.distance, world: h && h.worldLandmarks && h.worldLandmarks.length };
    await HandTrackerApp.backToCamera();
    for (let i = 0; i < 40 && HandTracker.getCamera().source !== "camera"; i++) await new Promise((r) => setTimeout(r, 250));
    out.back = HandTracker.getCamera().source;
    return out;
  })()`);
  check("External source (OAK camera path): pictures and hands pushed in are tracked, with the camera's confidence and distance",
    ext.source === "external" && ext.size === "1152x648" && ext.stage === "1152x648" && ext.side === "Right" && ext.score === 0.9 &&
      JSON.stringify(ext.distance) === "[100,-50,850]" && ext.world === 21 && ext.back === "camera", JSON.stringify(ext));
}

  // One hand reported twice (two overlapping detections) counts once; a hand lost for a
  // moment is still shown (held) for up to 150 ms, then goes.
async function checkDuplicateHands({ js }) {
  const dup = await js(`(async () => {
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],
      [0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    const hand = (dx) => T.map(([x, y]) => ({ x: 0.5 + x + dx, y: 0.7 + y, z: 0 }));
    let last = null;
    HandTracker.onHandLandmarks((p) => (last = p.hands));
    HandTracker.setPaused(true); // only these frames
    const image = document.getElementById("video");
    const out = {};
    HandTracker._processResults({ image, multiHandLandmarks: [hand(0), hand(0.004)], multiHandedness: [{ label: "Left", score: 0.95 }, { label: "Right", score: 0.6 }] });
    out.twice = last.length + " " + (last[0] && last[0].handedness);
    HandTracker._processResults({ image, multiHandLandmarks: [hand(0), hand(0.3)], multiHandedness: [{ label: "Left", score: 0.95 }, { label: "Right", score: 0.9 }] });
    out.two = last.length;
    await new Promise((r) => setTimeout(r, 250)); // past the hold for the second hand
    HandTracker._processResults({ image, multiHandLandmarks: [hand(0)], multiHandedness: [{ label: "Left", score: 0.95 }] });
    HandTracker._processResults({ image, multiHandLandmarks: [], multiHandedness: [] });
    out.heldNow = last.length + " " + !!(last[0] && last[0].held);
    await new Promise((r) => setTimeout(r, 250));
    HandTracker._processResults({ image, multiHandLandmarks: [], multiHandedness: [] });
    out.gone = last.length;
    HandTracker.setPaused(false);
    return out;
  })()`);
  check("A hand MediaPipe reports twice counts once; a hand lost for a moment is held on screen briefly, then goes",
    dup.twice === "1 Right" && dup.two === 2 && dup.heldNow === "1 true" && dup.gone === 0, JSON.stringify(dup));
}

// Tracking carries on with the window minimized (for the hand mouse).
async function checkMinimized({ win, js, framesIn }) {
  // (the real tracking back, if simulated hands ran before this: no picture is counted while they're on)
  await js("if (window.__realSend) Hands.prototype.send = window.__realSend; true");
  const shownFrames = await framesIn(3000);
  win.minimize();
  await new Promise((r) => setTimeout(r, 800));
  const minimizedFrames = await framesIn(3000);
  win.showInactive(); // restored without taking the keyboard focus (typing elsewhere mustn't reach it)
  await new Promise((r) => setTimeout(r, 800));
  check("Tracking keeps going with the window minimized (at least half the usual rate)", shownFrames > 20 && minimizedFrames >= shownFrames / 2,
    `${shownFrames} frames in 3 s shown, ${minimizedFrames} minimized`);
}

  // MediaPipe losing its graphics (WebGL) context, as in a graphics crash or driver reset:
  // it used to find nothing from then on, and abort for good on its next reset.
async function checkWebGLLoss({ js, consoleErrors, framesIn }) {
  const mediaPipe = () => js("HandTracker._mediaPipe()");
  await js("if (window.__realSend) Hands.prototype.send = window.__realSend; true"); // (as in checkMinimized)
  const mpBefore = await mediaPipe();
  const errorsBefore = consoleErrors.length;
  await js("HandTracker._loseMediaPipeContext(); true");
  await new Promise((r) => setTimeout(r, 1500));
  const lossFrames = await framesIn(3000);
  const mpAfter = await mediaPipe();
  await js("HandTrackerApp.backToCamera().then(() => true)"); // resets MediaPipe, which a lost one didn't survive
  await new Promise((r) => setTimeout(r, 800));
  const resetFrames = await framesIn(3000);
  // A frame in flight at the moment of the loss may fail; that's the point of the check.
  const lossErrors = consoleErrors.splice(errorsBefore).filter((m) => !/Hand tracking frame failed|WebGL|CONTEXT_LOST/i.test(m));
  consoleErrors.push(...lossErrors);
  check("MediaPipe whose graphics (WebGL) context is lost is started again, and tracking carries on (also after a reset)",
    mpBefore.contexts > 0 && !mpBefore.lost && mpAfter.rebuilds === mpBefore.rebuilds + 1 && !mpAfter.lost && lossFrames > 20 && resetFrames > 20,
    JSON.stringify({ before: mpBefore, after: mpAfter, framesAfterLoss: lossFrames, framesAfterReset: resetFrames }));
}

// Without WebGL (Chrome with "Use graphics acceleration when available" off, or no graphics card it can use: from
// Chrome 159 it no longer turns to its own software WebGL there) MediaPipe can't run: it showed a dialog on every
// frame and found no hands, and the 3D view's WebGL stopped the page starting. The page (as the website, in a
// window with no WebGL) starts, tracks the camera on the processor (hands-cpu-worker.js: MediaPipe's own models),
// draws the 3D view on a 2D canvas, and runs far-away hands' body model on the processor too.
// A person drawn standing in a 640 x 480 picture (shirt, trousers, a face), close enough for their face to be
// found too: their eyes at (0.448, 0.258) and (0.552, 0.258), their nose's tip at (0.5, 0.36).
const DRAWN_PERSON = `(() => {
  const W = 640, H = 480, c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d"), bg = g.createLinearGradient(0, 0, 0, H), skin = "#e0ac8a", shade = "#c48a68";
  bg.addColorStop(0, "#d8d2c8");
  bg.addColorStop(1, "#a89f92");
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.translate(W / 2, H * 0.12);
  g.scale(3, 3);
  const limb = (x0, y0, x1, y1, w, col) => { g.strokeStyle = col; g.lineWidth = w; g.lineCap = "round"; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  const blobs = (col, ...e) => { g.fillStyle = col; g.beginPath(); for (const [x, y, rx, ry] of e) { g.moveTo(x + rx, y); g.ellipse(x, y, rx, ry, 0, 0, 7); } g.fill(); };
  limb(-22, 215, -30, 330, 34, "#2b3242"); limb(-30, 330, -32, 420, 30, "#2b3242"); limb(22, 215, 30, 330, 34, "#2b3242"); limb(30, 330, 32, 420, 30, "#2b3242");
  limb(-55, 95, -75, 170, 26, "#3a6ea5"); limb(-75, 170, -82, 235, 20, skin); limb(55, 95, 75, 170, 26, "#3a6ea5"); limb(75, 170, 82, 235, 20, skin);
  blobs(skin, [-83, 245, 11, 15], [83, 245, 11, 15]);
  g.fillStyle = "#3a6ea5"; g.beginPath(); g.moveTo(-60, 85); g.quadraticCurveTo(0, 70, 60, 85); g.lineTo(48, 225); g.lineTo(-48, 225); g.closePath(); g.fill();
  g.fillStyle = skin; g.fillRect(-12, 55, 24, 25);
  const face = g.createRadialGradient(-8, 20, 5, 0, 28, 42);
  face.addColorStop(0, "#efc3a3");
  face.addColorStop(1, shade);
  g.fillStyle = face; g.beginPath(); g.ellipse(0, 28, 30, 38, 0, 0, 7); g.fill();
  g.fillStyle = "#3b2618"; g.beginPath(); g.ellipse(0, 2, 32, 20, 0, Math.PI, 2 * Math.PI); g.fill();
  blobs("#fff", [-11, 22, 6, 3.5], [11, 22, 6, 3.5]);
  blobs("#3d2a1c", [-11, 22, 2.8, 2.8], [11, 22, 2.8, 2.8]);
  limb(-17, 14, -5, 13, 2.5, "#3b2618"); limb(5, 13, 17, 14, 2.5, "#3b2618"); limb(0, 24, -3, 36, 2, shade); limb(-3, 37, 3, 38, 2, shade);
  blobs("#b5524f", [0, 48, 9, 3.5]);
  return c;
})()`;

async function checkNoWebGL() {
  const errors = [];
  let win = null, out = {};
  try {
    win = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { partition: "check-no-webgl", backgroundThrottling: false, webgl: false } });
    win.webContents.on("console-message", (...args) => {
      const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
      if (d.level === "error" || d.level === 3) errors.push(d.message);
    });
    await win.loadFile(path.join(__dirname, "..", "index.html"));
    out = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const c = document.createElement("canvas");
      const webgl = !!(c.getContext("webgl2") || c.getContext("webgl"));
      for (let i = 0; i < 120 && !(window.HandTracker && HandTracker.getFPS() > 0); i++) await sleep(500);
      let frames = 0;
      HandTracker.onHandLandmarks(() => frames++);
      await sleep(4000);
      const tracked = frames;
      // (the 3D view: a 2D canvas with more than its background drawn on it)
      const view = Hand3D.getCanvas(), g = view.getContext("2d");
      let drawn = 0;
      if (g) {
        const px = g.getImageData(0, 0, view.width, view.height).data;
        for (let i = 0; i < px.length; i += 4) if (px[i] !== px[0] || px[i + 1] !== px[1] || px[i + 2] !== px[2]) drawn++;
      }
      // (far-away hands: the body model, on the test camera's picture with no one in it)
      HandTracker.setFarMode({ enabled: true });
      await FarHands.load();
      const body = await FarHands.detect(HandTracker.getFrameImage());
      frames = 0;
      await sleep(3000);
      HandTracker.setFarMode({ enabled: false });
      return { webgl, processor: HandTracker._mediaPipe().processor, tracked, drawn, view2d: !!g, farReady: FarHands.isReady(), body, farFrames: frames,
        mediaPipePose: typeof Pose !== "undefined" };
    })()`, true), "the page without WebGL");
    // 3D Models there (soft-3d.js): a model shown in the viewer, and its picture for the library
    await win.loadFile(path.join(__dirname, "..", "models.html"));
    out.models = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const T = THREE;
      const box = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({ color: 0xcc4422, roughness: 1, metalness: 0 }));
      const holder = document.createElement("div");
      holder.style.cssText = "position:fixed;left:0;top:0;width:320px;height:240px;z-index:99";
      document.body.appendChild(holder);
      const view = ModelView.create(holder, { grid: true });
      await view.show(box);
      const c = view.renderer.domElement, g = c.getContext("2d");
      const reddish = (px) => { let n = 0; for (let i = 0; i < px.length; i += 4) if (px[i] - px[i + 2] > 60 && px[i + 3] > 200) n++; return n; };
      let shown = 0;
      for (let i = 0; g && !shown && i < 50; i++) { // (a window that's never shown is drawn about once a second)
        await new Promise((r) => setTimeout(r, 100));
        shown = reddish(g.getImageData(0, 0, c.width, c.height).data);
      }
      const img = new Image();
      img.src = ModelView.picture(box, 64);
      await img.decode().catch(() => {});
      const t = document.createElement("canvas");
      t.width = t.height = 64;
      const tg = t.getContext("2d");
      if (img.width) tg.drawImage(img, 0, 0);
      const pictured = reddish(tg.getImageData(0, 0, 64, 64).data);
      const soft = !!view.renderer.isSoft;
      view.dispose();
      holder.remove();
      return { soft, shown, pictured, of: c.width * c.height };
    })()`, true), "3D Models without WebGL");
    // A Kinect tile's body and face finder there (body-tracker.js: MediaPipe's pose and face landmarkers' models on
    // the processor, hands-cpu-worker.js): a drawn person, their body and face found where they're drawn
    out.bodies = await withLimit(win.webContents.executeJavaScript(`(async () => {
      await new Promise((ok, no) => document.head.appendChild(Object.assign(document.createElement("script"), { src: "body-tracker.js", onload: ok, onerror: no })));
      const picture = ${DRAWN_PERSON};
      const bt = BodyTracker.create({ people: 1 });
      let r = null;
      for (let i = 0; i < 600 && !r && !bt.error(); i++) {
        r = await bt.detect(picture, 1000 + 33 * i, { people: 1, faces: 1, poses: true });
        if (!r) await new Promise((s) => setTimeout(s, 100));
      }
      const out = { processor: bt.onProcessor(), error: bt.error() || null, poses: r ? r.poses.length : null, faces: r ? r.faces.length : null };
      if (r && r.poses[0]) out.nose = r.poses[0].landmarks[0].slice(0, 2);
      const f = r && r.faces[0];
      if (f) Object.assign(out, { eyes: [f.points.rightEye, f.points.leftEye], tip: f.points.nose, rotation: f.rotation, shapes: f.shapes.length, names: BodyTracker.shapes().length });
      bt.close();
      return out;
    })()`, true), "the body finder without WebGL");
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
  check("Without WebGL the page starts and finds hands on the processor (MediaPipe's models, with no dialog), far-away hands' body too, and draws its 3D view on a 2D canvas",
    out.webgl === false && out.processor === true && out.tracked >= 4 && out.view2d && out.drawn > 0 && out.farReady && out.body === null && out.farFrames >= 2 &&
      out.mediaPipePose === false && !errors.length,
    JSON.stringify({ ...out, models: undefined, bodies: undefined, errors: errors.slice(0, 3) }));
  const m = out.models || {};
  check("...and 3D Models shows a model there, drawn on the processor (soft-3d.js), and makes its picture for the library",
    m.soft === true && m.shown > 0.05 * m.of && m.pictured > 400 && !errors.length, JSON.stringify({ ...m, error: out.error, errors: errors.slice(0, 3) }));
  const b = out.bodies || {}, near = (p, x, y, d) => !!p && Math.abs(p[0] - x) < d && Math.abs(p[1] - y) < d;
  check("...and a Kinect tile's body and face finder works there, on the processor (MediaPipe's pose and face landmarkers' models): a drawn person's body, face, which way it looks and its 52 expression scores",
    b.processor === true && !b.error && b.poses === 1 && near(b.nose, 0.5, 0.3, 0.04) && b.faces === 1 && near(b.eyes[0], 0.448, 0.258, 0.02) && near(b.eyes[1], 0.552, 0.258, 0.02) &&
      near(b.tip, 0.5, 0.36, 0.03) && b.rotation.every((v) => Number.isFinite(v) && Math.abs(v) < 30) && b.shapes === 52 && b.names === 52 && !errors.length,
    JSON.stringify({ ...b, error: b.error || out.error, errors: errors.slice(0, 3) }));
}

// The page logged no errors in the checks before (ones a lost WebGL context makes are expected).
async function checkConsole({ consoleErrors }) {
  const relevantErrors = consoleErrors.filter((m) => !/DevTools|Autofill/i.test(m));
  check("No errors in the page console", relevantErrors.length === 0, relevantErrors.slice(0, 3).join(" | "));
}

  // 6. Video files as the tracking source: formats the page plays itself and ones
  //    ffmpeg converts; every frame tracked on the video's own clock.
async function checkVideoFilesStep({ win, js }) {
  await js("if (window.__realSend) Hands.prototype.send = window.__realSend; document.getElementById('discardBtn').click(); true");
  await checkVideoFiles(win, js);
}

// The Recording Converter: the capture's own files (and Motive's markers from the OptiTrack check).
async function checkViewerStep({ motion }) {
  const { jsonPath, mfile } = motion || {};
  if (!jsonPath) return check("The Recording Converter's checks have the capture's files", false, "no JSON was saved");
  await checkViewer(jsonPath, { csv: mfile(".csv"), c3d: mfile(".c3d"), trc: mfile(".trc"), glb: mfile(".glb"), npz: mfile(".npz"), bvh: mfile("-left.bvh"), json: jsonPath, markers: path.join(outDir, "motive-take-motive.c3d") });
}

// The Left/Right tag: its normal size with a hand at arm's length or closer, bigger as the
// hand goes further away (up to 2x). On a phone it starts a little bigger (check-android.js).
async function checkTagSize(js) {
  const r = await js(TAG_HEIGHTS);
  const near = (v, want) => Math.abs(v - want) <= Math.max(4, want * 0.12);
  check("Left/Right tag: normal size with a hand at arm's length or closer, bigger as it goes further away (up to 2x)",
    near(r.veryClose, 32) && near(r.armsLength, 32) && near(r.further, 32 * 1.6) && near(r.far, 32 * 2) && near(r.veryFar, 32 * 2) && r.veryFar <= r.far + 4,
    JSON.stringify(r));
}

// Hand mouse and gesture actions (pc-control.js), with a stand-in for the real mouse and
// keyboard: synthetic hands are fed in, and what would have been sent is recorded.
async function checkPcControl(js) {
  const r = await js(`(async () => {
    const calls = [];
    const fake = {
      start: async () => {}, status: () => {}, setKeyboard: async () => {},
      pointer: (x, y) => calls.push(["pointer", x, y]),
      button: async (w, a) => calls.push(["button", w, a]),
      wheel: async (n) => calls.push(["wheel", n]),
      key: async (c, a) => calls.push(["key", c, a]),
      text: async (t) => calls.push(["text", t]),
      web: async (req) => { calls.push(["web", req.url, req.method, req.body && req.body.gesture]); return { ok: true, status: 200 }; },
    };
    HandTracker.setPaused(true); // only these synthetic hands reach PcControl
    PcControl._setDesktop({ pc: fake });
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],
      [0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    // An open right hand with its wrist at (cx, cy); curled fingers have their tip and last
    // joint pulled back towards the knuckle, keeping "keep" of their length (0.55: a light click).
    const hand = (cx, cy, curled = [], side = "Right", keep = 0.2) => ({ handedness: side, imageLandmarks: T.map(([x, y], i) => {
      const f = { 7: 5, 8: 5, 11: 9, 12: 9 }[i];
      const bent = f !== undefined && curled.includes(f === 5 ? "index" : "middle");
      const [bx, by] = bent ? [T[f][0] + (x - T[f][0]) * keep, T[f][1] + (y - T[f][1]) * keep] : [x, y];
      return { x: cx + bx, y: cy + by, z: 0 };
    }) });
    const none = () => ({ label: "—" });
    const frames = async (n, hands, gestureOf = none, mirrored = false) => {
      for (let i = 0; i < n; i++) { PcControl.update(typeof hands === "function" ? hands(i) : hands, gestureOf, mirrored, 16 / 9); await sleep(30); }
    };
    const out = {};

    // Hand mouse.
    PcControl.setMouse(true);
    await sleep(50);
    calls.length = 0;
    await frames(20, (i) => [hand(0.35 + i * 0.015, 0.6)]);
    const xs = calls.filter((c) => c[0] === "pointer").map((c) => c[1]);
    out.follows = xs.length > 10 && xs[xs.length - 1] > xs[0] + 0.3;
    calls.length = 0;
    await frames(6, [hand(0.65, 0.6)]);
    await frames(3, [hand(0.65, 0.6, ["index"])]);
    await frames(6, [hand(0.65, 0.6)]);
    out.leftClick = calls.filter((c) => c[0] === "button").map((c) => c.slice(1).join(" "));
    calls.length = 0;
    await frames(25, [hand(0.65, 0.6, ["index"])]); // held: drag
    await frames(6, [hand(0.65, 0.6)]);
    out.drag = calls.filter((c) => c[0] === "button").map((c) => c.slice(1).join(" "));
    // Curled and moved straight away: a swipe. The hand going up scrolls down (the page moves
    // with it), no button; let go while moving, it glides on a little.
    calls.length = 0;
    await frames(6, [hand(0.65, 0.7)]);
    await frames(12, (i) => [hand(0.65, 0.7 - i * 0.025, ["index"])]);
    const during = calls.filter((c) => c[0] === "wheel").length;
    await frames(4, [hand(0.65, 0.4)]);
    await sleep(900);
    const notches = calls.filter((c) => c[0] === "wheel").map((c) => c[1]);
    out.swipe = { buttons: calls.filter((c) => c[0] === "button").length, during, after: notches.length - during, total: notches.reduce((a, b) => a + b, 0), down: notches.every((n) => n < 0) };
    calls.length = 0;
    await frames(3, [hand(0.65, 0.6, ["middle"])]);
    await frames(6, [hand(0.65, 0.6)]);
    out.rightClick = calls.filter((c) => c[0] === "button").map((c) => c.slice(1).join(" "));
    calls.length = 0;
    await frames(4, [hand(0.65, 0.6, ["index", "middle"])]); // both: hold still, no click
    await frames(6, [hand(0.65, 0.6)]);
    out.bothCurled = calls.filter((c) => c[0] === "button").length;
    // Light clicks, as people make them: the finger only bends a little.
    calls.length = 0;
    await frames(6, [hand(0.65, 0.6)]);
    await frames(5, [hand(0.65, 0.6, ["index"], "Right", 0.55)]);
    await frames(6, [hand(0.65, 0.6)]);
    await frames(5, [hand(0.65, 0.6, ["middle"], "Right", 0.55)]);
    await frames(6, [hand(0.65, 0.6)]);
    out.lightClicks = calls.filter((c) => c[0] === "button").map((c) => c.slice(1).join(" "));
    PcControl.setMouse(false);
    await sleep(50);
    PcControl.setMouse(true);
    await sleep(50);
    calls.length = 0;
    await frames(20, (i) => [hand(0.35 + i * 0.015, 0.6)], none, true); // mirrored view: moving right in the picture is left for you
    const mx = calls.filter((c) => c[0] === "pointer").map((c) => c[1]);
    out.mirrored = mx.length > 10 && mx[mx.length - 1] < mx[0] - 0.3;
    PcControl.setMouse(false);

    // Gesture actions.
    const as = (label) => () => ({ label });
    PcControl._setRules([
      { enabled: true, gesture: "Fist", hand: "any", action: "keys", value: "playpause", trigger: "enter", hold: 0.3, every: 1 },
      { enabled: true, gesture: "Thumbs Up", hand: "Right", action: "keys", value: "volumeup", trigger: "periodic", hold: 0.1, every: 0.2 },
      { enabled: true, gesture: "Peace", hand: "any", action: "hold", trigger: "enter_leave", hold: 0, every: 1 },
      { enabled: true, gesture: "Point", hand: "any", action: "web", value: "http://127.0.0.1:9/hook", method: "POST", trigger: "enter", hold: 0, every: 1 },
      { enabled: false, gesture: "Open Palm", hand: "any", action: "text", value: "no", trigger: "enter", hold: 0, every: 1 },
    ], true);
    const h = [hand(0.5, 0.6)];
    calls.length = 0;
    await frames(6, h, as("Fist")); // 0.18 s: not yet
    out.fistEarly = calls.length;
    await frames(3, [], none); // a short dropout (up to 3 frames) doesn't restart it
    await frames(10, h, as("Fist"));
    out.fist = calls.map((c) => c.slice(1).join(" "));
    await frames(6, [], none);
    calls.length = 0;
    await frames(24, h, as("Thumbs Up")); // about 0.7 s held
    out.thumbs = calls.filter((c) => c[0] === "key").length;
    await frames(6, [], none);
    calls.length = 0;
    await frames(10, [hand(0.5, 0.6, [], "Left")], as("Thumbs Up")); // the left hand isn't this action's
    out.wrongHand = calls.length;
    await frames(6, [], none);
    calls.length = 0;
    await frames(8, h, as("Peace"));
    await frames(6, [], none);
    out.hold = calls.map((c) => c.slice(1).join(" "));
    calls.length = 0;
    await frames(5, h, as("Point"));
    await frames(6, [], none);
    out.web = calls.map((c) => c.slice(1).join(" "));
    calls.length = 0;
    await frames(5, h, as("Open Palm")); // switched off
    out.disabled = calls.length;
    PcControl._state().allow.keyboard = false; // the Keyboard switch off
    await frames(6, [], none);
    calls.length = 0;
    await frames(15, h, as("Fist"));
    out.keyboardOff = calls.length;
    PcControl._state().allow.keyboard = true;
    // A mouse action "with keys": shift held around the click; for a held button, while it's held.
    PcControl._setRules([
      { enabled: true, gesture: "Fist", hand: "any", action: "click", mods: "shift", trigger: "enter", hold: 0, every: 1 },
      { enabled: true, gesture: "Peace", hand: "any", action: "hold", mods: "ctrl", trigger: "enter_leave", hold: 0, every: 1 },
    ], true);
    await frames(6, [], none);
    calls.length = 0;
    await frames(5, h, as("Fist"));
    await frames(6, [], none);
    await frames(5, h, as("Peace"));
    await frames(6, [], none);
    out.withKeys = calls.map((c) => c.slice(1).join(" "));
    PcControl._setRules([], false);
    PcControl._setDesktop(window.desktop);
    HandTracker.setPaused(false);
    return { out, visible: !document.getElementById("pcCard").hidden };
  })()`);
  const o = r.out;
  check("Control your PC: the card is shown in the desktop app", r.visible);
  check("Hand mouse: the pointer follows the palm (the other way in mirrored view, so it moves the way your hand does)", o.follows && o.mirrored, JSON.stringify({ follows: o.follows, mirrored: o.mirrored }));
  check("Hand mouse: quick index curl = left click, held still = drag, curled and moved = a swipe (the wheel, as the hand moves, gliding on), quick middle curl = right click, both curled = no click; light clicks count too",
    o.leftClick.join() === "left click" && o.drag.join() === "left down,left up" && o.rightClick.join() === "right click" && o.bothCurled === 0 &&
      o.lightClicks.join() === "left click,right click" &&
      o.swipe.buttons === 0 && o.swipe.during >= 3 && o.swipe.after >= 1 && o.swipe.total <= -5 && o.swipe.total >= -20 && o.swipe.down,
    JSON.stringify({ leftClick: o.leftClick, drag: o.drag, swipe: o.swipe, rightClick: o.rightClick, bothCurled: o.bothCurled, lightClicks: o.lightClicks }));
  check("Gesture actions: hold time, dropouts, repeats, start-and-end, which hand, web requests, the on/off switches, and a click with keys held (shift + click) work",
    o.fistEarly === 0 && o.fist.join() === "playpause tap" && o.thumbs >= 3 && o.thumbs <= 5 && o.wrongHand === 0 &&
      o.hold.join() === "left down,left up" && o.web.join() === "http://127.0.0.1:9/hook POST Point" && o.disabled === 0 && o.keyboardOff === 0 &&
      o.withKeys.join() === "shift down,left click,shift up,ctrl down,left down,left up,ctrl up",
    JSON.stringify(o));
}

// Capture Sessions' video streaming (electron/ops.js serve), against a stand-in cloud store
// serving an MP4 with its index at the end, as the rigs' are. The video player asks for
// "byte N to the end" and drops the answer when it has enough: that must stop costing
// anything (it used to stall playback a few seconds in), the bytes must be exactly the
// file's, parts just fetched are reused, and the file's end (where the index is) is served.
// Letting a phone control this PC (phone-link.js): the toggle shows a QR code holding the
// pairing code; a stand-in phone pairs from it and connects, its signed requests are carried
// out (here only the floating keyboard, so nothing reaches the real mouse or keys), one signed
// with another key isn't, and turning it off stops listening.
async function checkPhoneLink(js) {
  const dgram = require("dgram");
  const P = require("../phone-link-protocol.js");
  const page = () => js(`({ code: document.getElementById("linkCode").textContent, status: document.getElementById("linkPcStatus").textContent,
    toggle: document.getElementById("linkToggle").textContent, pairShown: !document.getElementById("linkPcPair").hidden,
    shown: !document.getElementById("linkPc").hidden && document.getElementById("linkPhone").hidden })`);
  await js(`document.getElementById("linkToggle").click(); true`);
  let on;
  for (let i = 0; i < 30; i++) {
    on = await page();
    if (on.code) break;
    await sleep(100);
  }
  const out = { shown: on.shown, toggle: on.toggle, pairShown: on.pairShown, waiting: on.status };
  // The QR code reads back as the pairing code: jsQR reads its pixels, as a phone's camera app
  // would (OpenCV's reader, used before, missed some codes that read fine everywhere else).
  const qrPixels = await js(`(() => { const c = document.getElementById("linkQr"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height); return { w: c.width, h: c.height, data: Array.from(d.data) }; })()`);
  const qrRead = require("jsqr")(Uint8ClampedArray.from(qrPixels.data), qrPixels.w, qrPixels.h);
  out.qr = qrRead && qrRead.data === on.code ? "reads back" : `reads "${qrRead ? qrRead.data : ""}"`;
  const pair = P.parsePairing(on.code.replace(/:[0-9.,]+$/, ":127.0.0.1"));
  const sock = dgram.createSocket("udp4");
  await new Promise((r) => sock.bind(0, r));
  const answers = [];
  sock.on("message", async (m) => {
    const d = await P.decode(pair.key, m);
    if (d) answers.push(d);
  });
  const send = async (key, msg) => sock.send(await P.encode(key, msg), pair.port, "127.0.0.1");
  const answer = async (seq) => {
    for (let i = 0; i < 20; i++) {
      const a = answers.find((x) => x.seq === seq);
      if (a) return a.data;
      await sleep(50);
    }
    return null;
  };
  await send(pair.key, { seq: 1, type: "hello", data: { name: "Check phone", id: "attempt-1" } });
  const hello = await answer(1);
  out.connected = !!(hello && hello.session);
  // The same hello again (sent again, or over a second network): the same session.
  answers.length = 0;
  await send(pair.key, { seq: 1, type: "hello", data: { name: "Check phone", id: "attempt-1" } });
  const again = await answer(1);
  out.sameSession = !!(again && hello && again.session === hello.session);
  await sleep(200);
  out.connectedStatus = (await page()).status;
  await send(pair.key, { session: hello && hello.session, seq: 2, type: "keyboard", data: { show: false } });
  out.keyboard = await answer(2);
  await send(P.newKey(), { session: hello && hello.session, seq: 3, type: "keyboard", data: { show: true } });
  out.forged = await answer(3);
  sock.close();
  await js(`document.getElementById("linkToggle").click(); true`);
  await sleep(300);
  const off = await page();
  out.off = { toggle: off.toggle, pairShown: off.pairShown };
  check("Let a phone control this PC: shows a QR code to pair it; a paired phone connects and its signed requests are carried out, others aren't; turning it off stops it",
    out.shown && /ON/.test(out.toggle) && out.pairShown && /Waiting for the phone/.test(out.waiting) && !/reads "/.test(out.qr) && out.connected &&
      /Connected: Check phone/.test(out.connectedStatus) && out.sameSession && out.keyboard && out.keyboard.ok && out.keyboard.result && out.keyboard.result.shown === false &&
      out.forged === null && /OFF/.test(out.off.toggle) && !out.off.pairShown,
    JSON.stringify(out));
}

async function checkOpsStreaming() {
  const { OpsClient } = require("../electron/ops.js");
  const file = path.join(outDir, "session-video.mp4");
  spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-t", "6",
    "-c:v", "libx264", "-b:v", "12M", "-pix_fmt", "yuv420p", file]);
  const video = fs.readFileSync(file);
  const size = video.length;
  const fetched = [];
  const store = async (url, init) => {
    const m = /^bytes=(\d+)-(\d*)$/.exec((init && init.headers && init.headers.Range) || "");
    const from = m ? Number(m[1]) : 0, to = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    fetched.push(`${from}-${to}`);
    return new Response(video.subarray(from, to + 1), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${from}-${to}/${size}` } });
  };
  const ops = new OpsClient(fs.mkdtempSync(path.join(os.tmpdir(), "ops-check-")), store);
  ops.cfg = { base: "https://db.test", key: "k", bucket: "bucket" };
  ops.sign = async (sessionId, paths) => ({ [paths[0]]: "https://storage.test/video.mp4" });
  const id = ops.stream("00000000-0000-0000-0000-000000000000", "head/rgb/video.mp4");
  const ask = (range) => ops.serve(new Request("app://hand-tracker/__ops/" + id, { headers: { Range: range } }), id);
  const out = {};
  // 1. Read a little, then drop it, as the player does: at most the part read and one ahead.
  let res = await ask("bytes=0-");
  out.first = { status: res.status, length: Number(res.headers.get("content-length")), range: res.headers.get("content-range") };
  const reader = res.body.getReader();
  await reader.read();
  await reader.cancel();
  await new Promise((r) => setTimeout(r, 300));
  out.fetchedAfterDropping = fetched.length;
  // 2. Read it all: exactly the file.
  res = await ask("bytes=0-");
  const all = Buffer.from(await res.arrayBuffer());
  out.whole = all.equals(video);
  out.fetchedForWhole = fetched.length;
  // 3. Again from inside a part just fetched: nothing new is fetched for it.
  const before = fetched.length;
  res = await ask(`bytes=${size - 1500000}-`);
  const tail = Buffer.from(await res.arrayBuffer());
  out.tail = { status: res.status, same: tail.equals(video.subarray(size - 1500000)), newFetches: fetched.length - before };
  // 4. The index at the end, as the player asks for it first.
  res = await ask(`bytes=${size - 1000}-`);
  out.end = { range: res.headers.get("content-range"), same: Buffer.from(await res.arrayBuffer()).equals(video.subarray(size - 1000)) };
  const parts = Math.ceil(size / (4 * 1024 * 1024));
  check("Capture Sessions: session videos stream a part at a time (a dropped request stops fetching), byte for byte, reusing parts just fetched",
    out.first.status === 206 && out.first.length === size && out.first.range === `bytes 0-${size - 1}/${size}` && out.fetchedAfterDropping <= 2 &&
      out.whole && out.fetchedForWhole === parts && out.tail.status === 206 && out.tail.same && out.tail.newFetches === 0 && out.end.same && parts >= 2,
    JSON.stringify({ size, parts, ...out }));
}

// Capture Sessions is hidden: it stays out of sight until Ctrl+Alt+P, then asks for a
// dashboard's address (no account is needed to check that), and Ctrl+Alt+P hides it again.
async function checkCaptureSessions(js) {
  const r = await js(`(async () => {
    const $ = (id) => document.getElementById(id);
    const key = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, altKey: true, bubbles: true }));
    const saved = () => (JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).captureSessions;
    const out = { hiddenAtStart: $("opsBtn").hidden && $("opsDialog").hidden };
    key();
    await new Promise((r) => setTimeout(r, 400));
    out.shown = !$("opsBtn").hidden && !$("opsDialog").hidden;
    out.asksForSite = !$("opsSetup").hidden && $("opsSignIn").hidden && $("opsBrowse").hidden;
    out.remembered = saved() === true;
    key();
    out.hiddenAgain = $("opsBtn").hidden && $("opsDialog").hidden && saved() === false;
    out.batch = typeof HandTrackerApp.trackWholeVideo === "function";
    return out;
  })()`);
  check("Capture Sessions stays hidden until Ctrl+Alt+P, then asks for the dashboard's address; Ctrl+Alt+P hides it again (remembered)",
    r.hiddenAtStart && r.shown && r.asksForSite && r.remembered && r.hiddenAgain && r.batch, JSON.stringify(r));
}

// Several cameras at once: a tile per camera (here the test camera twice), each with its own
// tracker; motion capture records them together and merges them, hands named by camera.
async function checkSeveralCameras(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const cams = await HandTracker.listCameras();
    await MultiCamera.start([cams[0].deviceId, cams[0].deviceId]);
    let tiles = [];
    for (let i = 0; i < 120; i++) {
      tiles = MultiCamera._tiles();
      if (tiles.length === 2 && tiles.every((t) => t.status && t.status.fps > 0)) break;
      await sleep(250);
    }
    const out = { tiles: tiles.map((t) => t.name + ":" + (t.status ? t.status.fps + "fps " + t.status.width + "x" + t.status.height : "none")), mainPaused: HandTracker.isPaused(),
      card: !document.getElementById("multiCamCard").hidden };
    // Roles: each camera has one; picking one another camera has swaps them.
    const selects = [...document.querySelectorAll("#multiCamGrid select.role")];
    const roles0 = MultiCamera._tiles().map((t) => t.role);
    const choose = (sel, role) => { sel.value = role; sel.dispatchEvent(new Event("change", { bubbles: true })); };
    choose(selects[0], "wrist_left");
    choose(selects[1], "wrist_left");
    out.roles = { before: roles0, after: MultiCamera._tiles().map((t) => t.role), shown: selects.map((s) => s.value) };
    out.expect = [CameraRoles.label(out.roles.after[0]) + " Left", CameraRoles.label(out.roles.after[1]) + " Right"];
    // Hands in each tile (the test camera has none): a left hand in Cam 1, a right one in Cam 2.
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.10],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.20],[-.045,-.23],
      [0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.10],[.065,-.135],[.07,-.16],[.075,-.18]];
    const hand = (dx) => T.map(([x, y]) => ({ x: 0.5 + x + dx, y: 0.7 + y, z: 0 }));
    const wins = [...document.querySelectorAll("#multiCamGrid iframe")].map((f) => f.contentWindow);
    wins.forEach((w) => w.HandTracker.setPaused(true)); // only these frames
    document.getElementById("multiCamRecord").click();
    await sleep(300);
    for (let k = 0; k < 40; k++) {
      wins.forEach((w, i) => w.HandTracker._processResults({ image: w.document.getElementById("video"), multiHandLandmarks: [hand(0.002 * k)], multiHandedness: [{ label: i ? "Left" : "Right", score: 0.95 }] }));
      await sleep(33);
    }
    document.getElementById("multiCamRecord").click();
    await sleep(500);
    out.export = !document.getElementById("motionExportCard").hidden;
    out.info = document.getElementById("motionInfo").textContent;
    out.note = document.getElementById("multiCamNote").textContent;
    MultiCamera.close();
    await sleep(300);
    out.closed = document.getElementById("multiCamCard").hidden && !HandTracker.isPaused() && document.querySelectorAll("#multiCamGrid iframe").length === 0;
    document.getElementById("motionDiscardBtn").click(); // (an unexported capture would make the next one ask first)
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  // (MediaPipe's labels are the camera's view; mirrored webcams show them the other way round.)
  check("Several cameras at once: a tile per camera, each tracking on its own; motion capture records them all and merges them on one clock, hands named by camera; closing goes back to one camera",
    r.tiles && r.tiles.length === 2 && r.tiles.every((t) => /:[1-9]\d*fps/.test(t)) && r.mainPaused && r.card && r.export &&
      r.expect && r.info.includes(r.expect[0]) && r.info.includes(r.expect[1]) && /2 cameras/.test(r.note) && r.closed,
    JSON.stringify(r));
  const roles = r.roles || {};
  check("Several cameras: each camera has a role (head, chest, left or right wrist), given in order; picking one another camera has swaps them; hands are named after it (\"Chest Left\")",
    roles.before && roles.before.join() === "head,chest" && roles.after.join() === "chest,wrist_left" && roles.shown.join() === "chest,wrist_left" &&
      r.expect.join() === "Chest Left,Left wrist Right",
    JSON.stringify({ roles, expect: r.expect, info: r.info }));
  const guessed = await js(`({
    guesses: ["rig_head_rgb.mp4", "Chest cam.mov", "wrist_left.mp4", "R-wrist.mp4", "leftWrist.mkv", "WristRight.mp4", "handheld.mp4", "OAK-D Lite"].map(CameraRoles.guess),
    assigned: CameraRoles.assign([{ name: "b_chest.mp4" }, { name: "x.mp4" }, { name: "head.mp4" }]),
    savedNone: CameraRoles.assign([{ name: "head.mp4", saved: "" }, { name: "y.mp4" }]),
    savedTwice: CameraRoles.assign([{ name: "a", saved: "chest" }, { name: "b", saved: "chest" }]),
    around: ["north_cam.mp4", "South.mov", "cam-east", "WEST", "northern.mp4"].map(CameraRoles.guess),
    labels: ["north", "south", "east", "west"].map(CameraRoles.label),
    options: (CameraRoles.options("east").match(/<option/g) || []).length,
    grid: CameraRoles.blocks(["west", "east", "north", "south"]),
    oneAround: CameraRoles.blocks(["east"]),
    mixed: CameraRoles.blocks(["head", "north"]),
  })`);
  check("Camera roles are guessed from names (head, chest, left/right wrist, north, south, east, west), the rest given in order, no role twice, and \"No role\" is kept",
    guessed.guesses.join() === "head,chest,wrist_left,wrist_right,wrist_left,wrist_right,," && guessed.assigned.join() === "chest,wrist_left,head" &&
      guessed.savedNone.join() === ",head" && guessed.savedTwice.join() === "chest,head" && guessed.around.join() === "north,south,east,west,",
    JSON.stringify(guessed));
  check("Roles around the scene (North, South, East, West) beside the worn ones: in the menu (eight and No role); in the grid North top left, South top right, East bottom left, West bottom right; the empty places named for the set in use; a place taken by the other set's role goes to the next free one",
    guessed.labels.join() === "North,South,East,West" && guessed.options === 9 && guessed.grid.slots.join() === "3,2,0,1" && !guessed.grid.empty.length &&
      guessed.oneAround.slots.join() === "2" && guessed.oneAround.emptyLabels.join() === "North,South,West" &&
      guessed.mixed.slots.join() === "0,1" && guessed.mixed.emptyLabels.join() === "Left wrist,Right wrist",
    JSON.stringify(guessed));
}

// More settings while several cameras run: the buttons reach every camera's tile (Square
// crop, Far-away hands and what it looks for, Black gloves, Readable text, the Show buttons,
// Overlay), Pause pauses the tiles (not the main camera under them), and the tiles draw the
// main window's tags (stage-overlay.js), sized by distance.
async function checkSeveralCamerasSettings(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    const cams = await HandTracker.listCameras();
    await MultiCamera.start([cams[0].deviceId, cams[0].deviceId]);
    for (let i = 0; i < 120; i++) {
      const t = MultiCamera._tiles();
      if (t.length === 2 && t.every((x) => x.status && x.status.fps > 0)) break;
      await sleep(250);
    }
    await sleep(500);
    const wins = () => [...document.querySelectorAll("#multiCamGrid iframe")].map((f) => f.contentWindow);
    const opts = () => wins().map((w) => w.Tile.options());
    const show = (k) => document.querySelector('[data-show="' + k + '"]');
    const out = { before: opts().map((o) => [o.square, o.farMode.enabled, o.gloves, o.readable, o.display.box, o.overlay, o.paused].join()) };
    $("squareToggle").click(); $("farToggle").click(); $("glovesToggle").click(); $("readableToggle").click(); show("box").click();
    $("farFocus").value = "left"; $("farFocus").dispatchEvent(new Event("change"));
    await sleep(200);
    out.on = opts().map((o) => [o.square, o.farMode.enabled, o.farMode.focus, o.gloves, o.readable, o.display.box].join());
    $("squareToggle").click(); $("farToggle").click(); $("glovesToggle").click(); $("readableToggle").click(); show("box").click();
    $("farFocus").value = "both"; $("farFocus").dispatchEvent(new Event("change"));
    $("overlayToggle").click();
    await sleep(200);
    out.off = opts().map((o) => [o.square, o.farMode.enabled, o.gloves, o.readable, o.display.box, o.overlay].join());
    $("overlayToggle").click();
    // Pause: the tiles stop; the main camera stays paused under them either way.
    $("pauseToggle").click();
    await sleep(200);
    out.paused = { tiles: opts().map((o) => o.paused), main: HandTracker.isPaused(), button: $("pauseToggle").textContent.trim(), badge: !$("pauseBadge").hidden };
    $("pauseToggle").click();
    await sleep(200);
    out.resumed = { tiles: opts().map((o) => o.paused), main: HandTracker.isPaused(), button: $("pauseToggle").textContent.trim() };
    // The tile's tag, as the main window draws it: skeleton off (so its tag is the only orange).
    show("skeleton").click();
    await sleep(200);
    out.tags = await wins()[0].eval(${JSON.stringify(TAG_HEIGHTS)});
    show("skeleton").click();
    MultiCamera.close();
    await sleep(300);
    out.afterClose = { main: HandTracker.isPaused(), button: $("pauseToggle").textContent.trim() };
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const near = (v, want) => Math.abs(v - want) <= Math.max(4, want * 0.12);
  check("Several cameras: More settings reach every camera (Square crop, Far-away hands and Look for, Black gloves, Readable text, Show, Overlay)",
    r.before && r.before.every((x) => x === "false,false,false,false,false,true,false") &&
      r.on.every((x) => x === "true,true,left,true,true,true") && r.off.every((x) => x === "false,false,false,false,false,false"),
    JSON.stringify(r));
  check("Several cameras: Pause pauses every camera's tracking (not the main camera under them), and Resume carries on",
    r.paused && r.paused.tiles.every(Boolean) && r.paused.main && /Resume/.test(r.paused.button) && r.paused.badge &&
      r.resumed.tiles.every((p) => !p) && r.resumed.main && /Pause/.test(r.resumed.button) && !r.afterClose.main && /Pause/.test(r.afterClose.button),
    JSON.stringify({ paused: r.paused, resumed: r.resumed, afterClose: r.afterClose }));
  const t = r.tags || {};
  check("Several cameras: each camera draws the main window's tags, normal size up close and bigger further away",
    near(t.veryClose, 32) && near(t.armsLength, 32) && near(t.further, 32 * 1.6) && near(t.far, 32 * 2) && near(t.veryFar, 32 * 2),
    JSON.stringify(t));
}

// A webcam's own settings (every USB camera's: the user, 2026-11-30, "set it up with settings like the oaks have"),
// against the test camera in a tile: Picture (Black and white) and Night vision change its picture as it runs (Night
// vision Automatic with a stand-in dark, grey or light picture); Hand model, Hands, Picture size and Frame rate start it
// again with them; its own controls (a stand-in for its camera's: the test camera has none) are set on its camera, a
// time set by hand no longer automatic; Find objects finds them (a stand-in object finder) and its Show objects draws
// them or not; all remembered for it, and its ⚙ has them.
async function checkWebcamSettings(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { let v = null; try { v = fn(); } catch {} if (v) return v; await sleep(100); } return null; };
    const frame = () => document.querySelector("#multiCamGrid iframe");
    const win = () => frame().contentWindow;
    const status = () => (MultiCamera._tiles()[0] || {}).status;
    const running = () => until(() => { const s = status(); return s && s.fps > 0 && !s.error && win().Tile && win().Tile.webcam && win().HandTracker.getTrack() ? true : null; });
    const filter = () => win().HandTracker.getPictureFilter();
    const saved = (id) => ((JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).webcamOptions || {})[id] || null;
    const showObjects = document.querySelector('[data-show="objects"]');
    const out = {};
    const realFinder = window.ObjectFinder;
    let id = "", view = null, objectsWasOn = null;
    try {
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(300);
      const cams = await HandTracker.listCameras();
      id = cams[0].deviceId;
      MultiCamera.setWebcamSettings(id, null); // (from scratch)
      out.defaults = MultiCamera.webcamSettings(id);
      view = { rotation: out.defaults.rotation, mirror: out.defaults.mirror };
      await MultiCamera.start([id]);
      out.started = await running();
      const src0 = frame().src;
      // Black and white, then Night vision on and off again: as it runs, not started again.
      MultiCamera.setWebcamSettings(id, { picture: "mono" });
      await sleep(300);
      out.mono = { filter: filter(), same: frame().src === src0 };
      MultiCamera.setWebcamSettings(id, { night: "on" });
      out.night = { filter: await until(() => /brightness/.test(filter()) && filter(), 5000), now: !!(await until(() => MultiCamera.webcamSettings(id).nightNow, 3000)), same: frame().src === src0 };
      MultiCamera.setWebcamSettings(id, { night: "off", picture: "color" });
      await sleep(300);
      out.plain = filter();
      // Night vision Automatic: its picture as measured made dark, grey (its own infrared light on) or light and colourful.
      const w = win(), proto = w.CanvasRenderingContext2D.prototype, realRead = proto.getImageData;
      const fakes = { dark: [20, 20, 20], grey: [120, 120, 120], light: [200, 80, 40] };
      proto.getImageData = function (...a) {
        const d = realRead.apply(this, a);
        const f = fakes[w.__picture];
        if (f && this.canvas.width === 40 && this.canvas.height === 30) for (let i = 0; i < d.data.length; i += 4) [d.data[i], d.data[i + 1], d.data[i + 2]] = f;
        return d;
      };
      try {
        w.__picture = "light";
        MultiCamera.setWebcamSettings(id, { night: "auto" });
        await sleep(2500);
        out.auto = { lightAtFirst: filter() };
        w.__picture = "dark";
        const t0 = Date.now();
        out.auto.dark = await until(() => /^grayscale\\(1\\) brightness/.test(filter()) && filter(), 8000);
        out.auto.darkAfter = Date.now() - t0;
        await sleep(2500);
        out.auto.gain = Number((/brightness\\(([\\d.]+)\\)/.exec(filter()) || [])[1]);
        w.__picture = "light";
        out.auto.light = (await until(() => filter() === "", 10000)) === null ? filter() : "";
        w.__picture = "grey";
        out.auto.grey = await until(() => /^grayscale\\(1\\) brightness/.test(filter()) && filter(), 8000);
      } finally {
        w.__picture = null;
        proto.getImageData = realRead;
      }
      MultiCamera.setWebcamSettings(id, { night: "off" });
      // Its own controls: a stand-in for its camera's (its controls as they are, changed as they're set).
      const calls = [], now = { width: 1280, height: 720, frameRate: 30, brightness: 128, contrast: 50, exposureTime: 100, exposureMode: "continuous", whiteBalanceMode: "continuous" };
      const caps = { width: { min: 160, max: 1280 }, height: { min: 120, max: 720 }, brightness: { min: 0, max: 255, step: 1 }, contrast: { min: 0, max: 100, step: 1 },
        exposureTime: { min: 1, max: 5000, step: 1 }, exposureMode: ["manual", "continuous"], whiteBalanceMode: ["continuous"] };
      const stand = { getCapabilities: () => caps, getSettings: () => ({ ...now }), applyConstraints: async (c) => { calls.push(JSON.parse(JSON.stringify(c))); for (const a of c.advanced || []) Object.assign(now, a); } };
      const realTrack = w.HandTracker.getTrack;
      w.HandTracker.getTrack = () => stand;
      try {
        await sleep(800); // (its ⚙'s picture of it: read every half second)
        const info = MultiCamera.webcamSettings(id);
        out.info = { sizes: info.sizes, controls: info.controls };
        MultiCamera.setWebcamSettings(id, { controls: { brightness: 140, exposureTime: 200 } });
        await until(() => calls.length, 3000);
        out.controls = { calls: calls.splice(0), kept: (saved(id) || {}).controls || null };
        await sleep(800);
        out.controls.shown = MultiCamera.webcamSettings(id).controls;
        MultiCamera.setWebcamSettings(id, { picture: "mono" }); // (not set again on its camera with each other change)
        await sleep(500);
        out.controls.notAgain = calls.length;
        MultiCamera.setWebcamSettings(id, { picture: "color" });
        // Its ⚙: its settings and its own controls; a slider let go there and Automatic exposure set on its camera.
        document.querySelector("#multiCamGrid button.gear").click();
        const panel = await until(() => { const p = document.querySelector("#multiCamGrid .multi-cam-set"); return p && !p.hidden && p.querySelector('[data-csctl="contrast"]') && p; }, 5000);
        out.panel = { open: !!panel };
        if (panel) {
          out.panel.sets = [...panel.querySelectorAll('[data-cskind="webcam"][data-csset]')].map((e) => e.dataset.csset);
          out.panel.ctls = [...panel.querySelectorAll("[data-csctl]")].map((e) => e.dataset.csctl + (e.disabled ? ":off" : ""));
          out.panel.sizes = [...panel.querySelectorAll('select[data-csset="size"] option')].map((o) => o.value);
          const slider = panel.querySelector('[data-csctl="contrast"]');
          slider.value = "70";
          slider.dispatchEvent(new Event("input", { bubbles: true }));
          out.panel.shownValue = slider.closest(".cs-row").querySelector(".cs-val").textContent;
          slider.dispatchEvent(new Event("change", { bubbles: true }));
          await until(() => calls.length, 3000);
          out.panel.slid = calls.splice(0);
          const autoBtn = await until(() => document.querySelector('#multiCamGrid .multi-cam-set [data-csset="ctl:exposureAuto"]'), 3000);
          out.panel.autoWas = autoBtn && autoBtn.getAttribute("aria-pressed");
          if (autoBtn) autoBtn.click();
          await until(() => calls.length, 3000);
          out.panel.auto = calls.splice(0);
          const turn = await until(() => document.querySelector('#multiCamGrid .multi-cam-set select[data-csset="rotation"]'), 3000);
          turn.value = "90";
          turn.dispatchEvent(new Event("change", { bubbles: true }));
          out.panel.turned = await until(() => w.HandTracker.getRotation() === 90 && document.querySelector("#multiCamGrid button.rot").textContent, 3000);
          const pic = await until(() => document.querySelector('#multiCamGrid .multi-cam-set select[data-csset="picture"]'), 3000);
          pic.value = "mono";
          pic.dispatchEvent(new Event("change", { bubbles: true }));
          out.panel.mono = await until(() => filter() === "grayscale(1)", 3000);
          MultiCamera.setWebcamSettings(id, { picture: "color", rotation: view.rotation });
          document.querySelector("#multiCamGrid button.gear").click();
        }
      } finally {
        w.HandTracker.getTrack = realTrack;
      }
      // Find objects: found by the object finder (a stand-in), drawn while its Show objects is on, whatever the main
      // window's Show → Objects; none once Find objects is off.
      let asked = 0;
      window.ObjectFinder = { ...realFinder, find: async () => { asked++; return [{ label: "person", score: 0.9, box: [0.1, 0.1, 0.5, 0.9] }]; } };
      objectsWasOn = showObjects.classList.contains("active") || showObjects.getAttribute("aria-pressed") === "true";
      if (objectsWasOn) showObjects.click(); // (the main window's off)
      MultiCamera.setWebcamSettings(id, { detect: true });
      out.found = { shown: !!(await until(() => { const o = win().Tile.objects(); return o && o.length === 1 && o[0].label === "person"; }, 6000)),
        drawnAnyway: win().Tile.options().display.objects === true };
      MultiCamera.setWebcamSettings(id, { showObjects: false });
      await sleep(1200);
      out.found.hidden = win().Tile.objects() === null;
      MultiCamera.setWebcamSettings(id, { showObjects: true, detect: false });
      await sleep(1200);
      out.found.off = win().Tile.objects() === null;
      const askedThen = asked;
      await sleep(1200);
      out.found.stopped = asked === askedThen && asked > 0;
      window.ObjectFinder = realFinder;
      // Its zoom (the user, 2026-11-30: the rig's cameras' zoom): the camera's own zoom where it has one (Chromium's test
      // camera has), else its picture's middle part, tracked and shown, its hands in its video at the same place; set back.
      MultiCamera.setWebcamSettings(id, { zoom: 200 });
      out.zoom = { own: await until(() => { const c = win().HandTracker.getCamera(), t = win().HandTracker.getTrack(); return c.zoom === 2 && c.zoomOwn ? { zoom: c.zoom, region: c.region, now: t.getSettings().zoom, min: t.getCapabilities().zoom.min } : null; }, 5000) };
      const zt = win().HandTracker.getTrack();
      MultiCamera.setWebcamSettings(id, { zoom: 100 }); // (its own zoom back to its least)
      out.zoom.ownBack = !!(await until(() => win().HandTracker.getCamera().zoom === 1 && zt.getSettings().zoom === zt.getCapabilities().zoom.min, 3000));
      zt.getCapabilities = () => ({}); // (as a camera without a zoom of its own)
      MultiCamera.setWebcamSettings(id, { zoom: 200 });
      out.zoom.cut = await until(() => { const c = win().HandTracker.getCamera(); return c.zoom === 2 && !c.zoomOwn && c.region ? { region: c.region, size: [c.width, c.height] } : null; }, 5000);
      out.zoom.whole = [win().document.getElementById("video").videoWidth, win().document.getElementById("video").videoHeight];
      out.zoom.hands = win().Tile._rawHands([{ handedness: "Left", imageLandmarks: [{ x: 0.5, y: 0.5 }, { x: 0, y: 0 }, { x: 1, y: 1 }] }], 2)[0];
      out.zoom.kept = (saved(id) || {}).zoom;
      MultiCamera.setWebcamSettings(id, { zoom: 100 });
      delete zt.getCapabilities;
      out.zoom.back = !!(await until(() => { const c = win().HandTracker.getCamera(); return c.zoom === 1 && !c.region; }, 3000));
      // Hand model, Hands, Picture size and Frame rate: started again with them (its camera asked for that size and rate).
      MultiCamera.setWebcamSettings(id, { size: "640x480", hands: 1, fps: 15, model: "lite" });
      out.restart = { src: await until(() => /size=640x480/.test(frame().src) && frame().src, 8000) };
      out.restart.back = await running();
      out.restart.hands = win().HandTracker.getMaxHands();
      out.restart.asked = win().HandTracker.getTrack().getConstraints();
      out.restart.settings = MultiCamera.webcamSettings(id);
      // Remembered for it: started with them next time.
      MultiCamera.close();
      await sleep(500);
      out.kept = saved(id);
      await MultiCamera.start([id]);
      out.again = (await running()) && frame().src;
    } catch (err) {
      out.error = String((err && err.stack) || err);
    } finally {
      window.ObjectFinder = realFinder;
      if (objectsWasOn && !(showObjects.classList.contains("active") || showObjects.getAttribute("aria-pressed") === "true")) showObjects.click();
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(300);
      if (id) {
        MultiCamera.setWebcamSettings(id, null);
        if (view) MultiCamera.setWebcamSettings(id, { rotation: view.rotation, mirror: view.mirror });
        MultiCamera.setWebcamSettings(id, null); // (its turn and flip kept; its own settings forgotten again)
      }
    }
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const only = (calls) => (Array.isArray(calls) && calls.length === 1 && calls[0] && Array.isArray(calls[0].advanced) && calls[0].advanced.length === 1 ? calls[0].advanced[0] : null);
  const sameAs = (o, want) => !!o && Object.keys(o).length === Object.keys(want).length && Object.keys(want).every((k) => o[k] === want[k]);
  const ideal = (v) => (typeof v === "number" ? v : v && v.ideal); // (Chromium gives { ideal: 640 } back as 640)
  const d = r.defaults || {}, m = r.mono || {}, n = r.night || {}, a = r.auto || {}, info = r.info || {}, c = r.controls || {}, p = r.panel || {}, f = r.found || {}, rs = r.restart || {};
  check("A webcam's own settings to start: Hand model (the main window's), both hands, Automatic picture size and frame rate, Colour, Night vision off, Find objects off, Show objects on",
    !r.error && ["lite", "full"].includes(d.model) && d.hands === 2 && d.size === "auto" && d.fps === 0 && d.zoom === 100 && d.picture === "color" && d.night === "off" && d.detect === false && d.showObjects === true &&
      d.running === false && r.started === true, JSON.stringify(r));
  check("A webcam's Picture and Night vision change its picture as it runs (not started again): Black and white; Night vision On: black and white and brightened (said under its ⚙); Off: as it was",
    m.filter === "grayscale(1)" && m.same && /^grayscale\(1\) brightness\([\d.]+\) contrast\(1\.15\)$/.test(n.filter || "") && n.now && n.same && r.plain === "", JSON.stringify({ mono: m, night: n, plain: r.plain }));
  check("A webcam's Night vision Automatic: on a few seconds after its picture goes dark, brightened to see by; off again once it's light and colourful; on when it's grey (its own infrared light on)",
    a.lightAtFirst === "" && !!a.dark && a.darkAfter >= 1500 && a.gain > 1.5 && a.light === "" && !!a.grey, JSON.stringify(a));
  check("A webcam's own controls, as its camera has them (and the picture sizes it can give): set on its camera as they're changed, an exposure time set by hand no longer automatic; kept for it; not set again with each other change",
    info.sizes && info.sizes.join() === "1280x720,800x600,640x480,352x288,320x240" && info.controls && info.controls.brightness && info.controls.brightness.max === 255 && info.controls.exposureAuto === true &&
      !("whiteBalanceAuto" in info.controls) && sameAs(only(c.calls), { brightness: 140, exposureTime: 200, exposureMode: "manual" }) &&
      c.kept && c.kept.brightness === 140 && c.kept.exposureTime === 200 && c.kept.exposureAuto === false && c.shown && c.shown.exposureAuto === false && c.shown.exposureTime.value === 200 && c.notAgain === 0,
    JSON.stringify({ info, controls: c }));
  check("A webcam's ⚙: Hand model, Hands, Picture size (those its camera gives), Frame rate, Zoom, Picture, Turned, Mirrored, Night vision, Find and Show objects, and its own controls; changed there, they're set (a slider as it's let go, Automatic exposure, its turn, Black and white)",
    p.open && (p.sets || []).join() === "model,hands,size,fps,zoom,picture,rotation,mirror,night,detect,showObjects,ctl:exposureAuto" && (p.ctls || []).join() === "brightness,contrast,exposureTime" &&
      (p.sizes || []).join() === "auto,1280x720,800x600,640x480,352x288,320x240" && p.shownValue === "70" &&
      sameAs(only(p.slid), { contrast: 70 }) && p.autoWas === "false" && sameAs(only(p.auto), { exposureMode: "continuous" }) &&
      /90/.test(p.turned || "") && p.mono === true, JSON.stringify(p));
  check("A webcam's Find objects: found in its picture by the object finder here, drawn while its own Show objects is on (whatever the main window's Show → Objects), none once Find objects is off",
    f.shown && f.drawnAnyway && f.hidden && f.off && f.stopped, JSON.stringify(f));
  const z = r.zoom || {}, near = (a, b) => Math.abs(a - b) < 0.01;
  check("A rig's webcam zoomed: its camera's own zoom where it has one, else its picture's middle part (tracked and shown, its hands in its video at the same places); remembered for it; set back",
    !!z.own && !z.own.region && z.own.now > z.own.min && z.ownBack && !!z.cut && near(z.cut.region.x, 0.25) && near(z.cut.region.y, 0.25) && near(z.cut.region.w, 0.5) && near(z.cut.region.h, 0.5) &&
      Math.abs(z.cut.size[0] - z.whole[0] / 2) <= 2 && Math.abs(z.cut.size[1] - z.whole[1] / 2) <= 2 && z.hands && z.hands.lm.map((p) => p.join(",")).join(" ") === "0.5,0.5 0,0 1,1" &&
      z.kept === 200 && z.back, JSON.stringify(z));
  check("A webcam's Hand model, Hands, Picture size and Frame rate start it again with them (its camera asked for that size and rate, one hand looked for); remembered for it and started with them next time",
    !!rs.src && /[?&]size=640x480/.test(rs.src) && /[?&]hands=1/.test(rs.src) && /[?&]fps=15/.test(rs.src) && /[?&]model=0/.test(rs.src) && rs.back === true && rs.hands === 1 &&
      rs.asked && ideal(rs.asked.width) === 640 && ideal(rs.asked.height) === 480 && rs.asked.frameRate && rs.asked.frameRate.max === 15 &&
      rs.settings && rs.settings.size === "640x480" && rs.settings.hands === 1 && rs.settings.fps === 15 && rs.settings.model === "lite" &&
      r.kept && r.kept.size === "640x480" && r.kept.fps === 15 && typeof r.again === "string" && /[?&]size=640x480/.test(r.again) && /[?&]fps=15/.test(r.again),
    JSON.stringify({ restart: rs, kept: r.kept, again: r.again }));
}

// Zoom in Hand Tracker (the user, 2026-11-30: "add zoom for hand tracker and remote recording too"; both kinds): the
// camera's (Zoom: its own zoom where it has one, else its picture's middle part, tracked and shown; remembered for each
// camera) and what you see (Ctrl+scrolled, a trackpad's pinch, or double-clicked on the picture, only on this screen;
// plain scrolling still scrolls the page).
async function checkZoom(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 100) { let v = null; try { v = fn(); } catch {} if (v) return v; await sleep(100); } return null; };
    const $ = (id) => document.getElementById(id);
    const cam = () => HandTracker.getCamera();
    const pick = (v) => { $("zoomSelect").value = String(v); $("zoomSelect").dispatchEvent(new Event("change")); };
    const out = { start: { zoom: cam().zoom, disabled: $("zoomSelect").disabled, value: $("zoomSelect").value }, whole: [$("video").videoWidth, $("video").videoHeight] };
    pick(200);
    const ownZoom = () => { const t = HandTracker.getTrack(); return { now: t.getSettings().zoom, min: t.getCapabilities().zoom.min, max: t.getCapabilities().zoom.max }; };
    out.own = await until(() => (cam().zoom === 2 && cam().zoomOwn ? { size: [cam().width, cam().height], region: cam().region, ...ownZoom() } : null));
    const track = HandTracker.getTrack();
    track.getCapabilities = () => ({}); // (as a camera without a zoom of its own)
    pick(100);
    await until(() => cam().zoom === 1);
    pick(300);
    out.cut = await until(() => (cam().zoom === 3 && !cam().zoomOwn && cam().region ? { region: cam().region, size: [cam().width, cam().height] } : null));
    out.kept = Object.values((JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).zooms || {});
    pick(100);
    delete track.getCapabilities;
    out.back = await until(() => (cam().zoom === 1 && !cam().region ? [cam().width, cam().height] : null));
    out.keptAfter = Object.values((JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).zooms || {});
    // What you see.
    const vz = HandTrackerApp.viewZoom(), b = $("wrap").getBoundingClientRect();
    const wheel = (ctrlKey) => $("stage").dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey, clientX: b.left + b.width * 0.6, clientY: b.top + b.height * 0.4, bubbles: true, cancelable: true }));
    wheel(false);
    out.plain = vz.state().s;
    wheel(true);
    await sleep(50);
    out.view = { ...vz.state(), transform: $("stage").style.transform, chip: !!document.querySelector("#wrap .view-zoom-chip:not([hidden])"), tracked: [cam().width, cam().height] };
    $("stage").dispatchEvent(new MouseEvent("dblclick", { clientX: b.left + 20, clientY: b.top + 20, bubbles: true }));
    await sleep(50);
    out.viewBack = { ...vz.state(), transform: $("stage").style.transform };
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const near = (a, b) => Math.abs(a - b) < 0.01;
  const st = r.start || {}, own = r.own || {}, cut = r.cut || {}, w = r.whole || [0, 0];
  check("Hand Tracker's Zoom: the camera's own zoom where it has one (Chromium's test camera has), else its picture's middle part, tracked and shown as the whole; remembered for each camera; none again",
    !r.error && st.zoom === 1 && !st.disabled && st.value === "100" && !!r.own && !own.region && own.size[0] === w[0] && own.now > own.min && own.now <= own.max &&
      !!r.cut && near(cut.region.x, 1 / 3) && near(cut.region.w, 1 / 3) && near(cut.region.y, 1 / 3) && Math.abs(cut.size[0] - w[0] / 3) <= 2 && Math.abs(cut.size[1] - w[1] / 3) <= 2 &&
      (r.kept || []).includes(300) && !!r.back && r.back[0] === w[0] && !(r.keptAfter || []).length, JSON.stringify(r));
  const v = r.view || {}, vb = r.viewBack || {};
  check("Zoom what you see in Hand Tracker: Ctrl+scrolled (a trackpad's pinch) on the picture it zooms in there, only on this screen (what's tracked unchanged); plain scrolling scrolls the page; double-clicked, back",
    r.plain === 1 && v.s > 2 && v.x < 0 && v.y < 0 && /scale/.test(v.transform || "") && v.chip && v.tracked && v.tracked[0] === w[0] && vb.s === 1 && vb.transform === "", JSON.stringify({ view: v, viewBack: vb, plain: r.plain }));
}

// Picture in picture (small-picture.js; the user, 2026-12-23: "make a picture in picture toggle in hand tracker so you can
// see what the settings are changing in realtime", "whatever you're changing", "make it so you can drag the small box
// around the screen and stretch and shrink it"): the main picture small once it's out of sight, dragged, pulled, pinched
// (real mouse and touch input, through the browser's own) and remembered; a camera's own while its ⚙ is open; a tile's.
async function checkSmallPicture({ js, win }) {
  const dbg = win.webContents.debugger;
  dbg.attach("1.3");
  const mouse = (type, x, y, more = {}) => dbg.sendCommand("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !more.held ? "none" : "left", buttons: more.held ? 1 : 0, clickCount: 1 });
  const drag = async (x, y, dx, dy) => {
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y);
    for (let i = 1; i <= 6; i++) await mouse("mouseMoved", x + (dx * i) / 6, y + (dy * i) / 6, { held: true });
    await mouse("mouseReleased", x + dx, y + dy);
    await sleep(120);
    return js("SmallPicture.state().box");
  };
  const touch = (type, points) => dbg.sendCommand("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const shot = async (name) => fs.writeFileSync(path.join(outDir, `small-picture-${name}.png`), (await win.webContents.capturePage()).toPNG());
  await js(`window.__sp = {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    until: async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 50) { let v = null; try { v = fn(); } catch {} if (v) return v; await __sp.sleep(50); } return null; },
    to: (id) => { document.getElementById(id).scrollIntoView({ block: "center" }); },
    room: () => ({ w: document.documentElement.clientWidth, h: innerHeight }),
    prefs: () => (JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).smallPicture || null,
  }; true`);
  try {
    // Off at first; on, the picture floats once it's out of sight, and nothing in the page moves for it.
    const a = await js(`(async () => {
      const $ = (id) => document.getElementById(id), { sleep, until, to } = __sp, wrap = $("wrap"), toggle = $("smallPictureToggle");
      const out = { label: toggle.textContent, before: SmallPicture.state() };
      $("moreSettings").open = true;
      await sleep(100);
      to("showBar");
      await sleep(300);
      out.off = SmallPicture.state().shown;
      window.scrollTo(0, 0);
      const tall = wrap.getBoundingClientRect().height, page = document.documentElement.scrollHeight;
      toggle.click();
      await sleep(300);
      out.on = { label: toggle.textContent, note: !$("smallPictureNote").hidden, shown: SmallPicture.state().shown };
      const noted = document.documentElement.scrollHeight - page; // (its note may take a line)
      to("showBar");
      const at = scrollY;
      await until(() => SmallPicture.state().shown);
      await sleep(200);
      const holder = document.querySelector(".sp-place"), r = wrap.getBoundingClientRect(), s = SmallPicture.state();
      out.small = { shown: s.shown, fixed: getComputedStyle(wrap).position, box: s.box, wrap: { x: r.left, y: r.top, w: r.width, h: r.height }, ratio: $("stage").width / $("stage").height, room: __sp.room(),
        jump: scrollY - at, taller: document.documentElement.scrollHeight - page - noted, holder: holder.getBoundingClientRect().height - tall, fps: HandTracker.getFPS(),
        inIt: wrap.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) || document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).id };
      return out;
    })()`);
    await shot("main");
    const near = (x, y, tol = 1) => Math.abs(x - y) <= tol;
    const m = a.small || {}, b0 = m.box || {}, R = m.room || {};
    check("Picture in picture (View): off at first; on, the picture is drawn small at the bottom right once it's scrolled out of sight, still running, in its own shape, and the page doesn't move for it",
      a.label === "Picture in picture: OFF" && !a.before.on && a.off === null && a.on.label === "Picture in picture: ON" && a.on.note && a.on.shown === null &&
        m.shown === "main" && m.fixed === "fixed" && near(m.wrap.x, b0.x) && near(m.wrap.w, b0.w) && near(b0.w / b0.h, m.ratio, 0.01) && near(b0.x + b0.w, R.w - 6) && near(b0.y + b0.h, R.h - 6) &&
        m.jump === 0 && near(m.taller, 0) && near(m.holder, 0) && m.fps > 5 && m.inIt === "smallPicture", JSON.stringify(a));

    // Dragged anywhere, by its middle, and no further than the window's edges.
    const moved = await drag(b0.x + b0.w / 2, b0.y + b0.h / 2, -300, -200);
    const mid = await js(`(async () => { window.scrollBy(0, 60); await __sp.sleep(300); return { box: SmallPicture.state().box, kept: __sp.prefs() }; })()`);
    const edge = await drag(moved.x + moved.w / 2, moved.y + moved.h / 2, -3000, -3000);
    const home = await drag(edge.x + edge.w / 2, edge.y + edge.h / 2, 400, 300);
    check("Picture in picture: dragged anywhere in the window with the mouse, it stays where it's dropped (scrolling too), remembered, never past the window's edges",
      near(moved.x, b0.x - 300) && near(moved.y, b0.y - 200) && near(moved.w, b0.w) && near(mid.box.x, moved.x) && near(mid.box.y, moved.y) && mid.kept && mid.kept.on === true && mid.kept.fx > 0 && mid.kept.fx < 1 &&
        near(edge.x, 6) && near(edge.y, 6) && near(home.x, 406) && near(home.y, 306), JSON.stringify({ moved, mid, edge, home }));

    // Stretched and shrunk by its corners and edges, its shape kept, the side opposite staying put.
    const same = (p, q) => near(p.w / p.h, q.w / q.h, 0.01);
    const big = await drag(home.x + home.w - 4, home.y + home.h - 4, 160, 90);
    const small = await drag(big.x + 4, big.y + 4, 200, 112.5);
    const side = await drag(small.x + small.w - 3, small.y + small.h / 2, 60, 0);
    const least = await drag(side.x + 3, side.y + 3, 2000, 1200);
    const most = await drag(least.x + least.w - 3, least.y + least.h - 3, 4000, 4000);
    check("Picture in picture: a corner or an edge pulled makes it bigger or smaller (stretched and shrunk), the picture's shape kept and the opposite side where it was; never too small to hold nor past the window",
      near(big.w, home.w + 160, 2) && near(big.x, home.x) && near(big.y, home.y) && same(big, home) && near(small.w, big.w - 200, 2) && near(small.x + small.w, big.x + big.w) && near(small.y + small.h, big.y + big.h) && same(small, home) &&
        near(side.w, small.w + 60, 2) && near(side.x, small.x) && near(side.y + side.h / 2, small.y + small.h / 2) && same(side, home) && near(Math.sqrt(least.w * least.h), 90) && near(least.x + least.w, side.x + side.w) &&
        most.x + most.w <= R.w - 5 && most.y + most.h <= R.h - 5 && most.w > least.w * 2 && same(most, home), JSON.stringify({ home, big, small, side, least, most }));
    await shot("big");

    // Pinched with two fingers, the second beside it; Ctrl and the wheel; the keys; ✕.
    const less = await drag(most.x + 3, most.y + 3, most.w * 0.6, most.h * 0.6);
    const p0 = await drag(less.x + less.w / 2, less.y + less.h / 2, -500, -300);
    const cx = p0.x + p0.w / 2, cy = p0.y + p0.h / 2;
    await touch("touchStart", [[cx - 20, cy]]);
    await touch("touchStart", [[cx - 20, cy], [cx + 20, cy]]);
    for (let i = 1; i <= 5; i++) await touch("touchMove", [[cx - 20 - i * 3, cy], [cx + 20 + i * 3, cy]]);
    await touch("touchEnd", []);
    await sleep(150);
    const pinched = await js("SmallPicture.state().box");
    await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: cx, y: cy, deltaX: 0, deltaY: 40, modifiers: 2 });
    await sleep(500);
    const keys = await js(`(async () => {
      const el = document.getElementById("smallPicture"), out = { wheeled: SmallPicture.state().box, scrolled: scrollY };
      const press = (key) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      press("ArrowLeft"); press("ArrowUp");
      out.arrows = SmallPicture.state().box;
      press("+");
      out.plus = SmallPicture.state().box;
      await __sp.sleep(50);
      out.kept = __sp.prefs();
      el.querySelector("button").click();
      await __sp.sleep(200);
      out.off = { ...SmallPicture.state(), label: document.getElementById("smallPictureToggle").textContent, kept: __sp.prefs(), inPlace: getComputedStyle(document.getElementById("wrap")).position, left: document.getElementById("wrap").style.left,
        blocks: document.querySelectorAll(".sp-place").length, box: getComputedStyle(el).display };
      return out;
    })()`);
    const w = keys.wheeled, k = keys.arrows, o = keys.off;
    check("Picture in picture: two fingers pinched, Ctrl and the wheel, or + and − size it too, the arrows move it; its size and place are remembered; ✕ turns it off and the picture's back in its place",
      near(pinched.w, p0.w * 1.75, 3) && near(pinched.x + pinched.w / 2, cx, 2) && same(pinched, p0) && w.w < pinched.w * 0.75 && near(k.x, w.x - 12) && near(k.y, w.y - 12) && near(keys.plus.w, k.w * 1.1, 1.5) &&
        near(keys.kept.s, Math.sqrt(keys.plus.w * keys.plus.h), 0.5) && !o.on && o.shown === null && o.label === "Picture in picture: OFF" && o.kept.on === false && near(o.kept.s, keys.kept.s, 0.01) &&
        o.inPlace === "relative" && o.left === "" && o.blocks === 0 && o.box === "none", JSON.stringify({ p0, pinched, keys }));
  } finally {
    dbg.detach();
  }
}

// The same with cameras (the user's choice, 2026-12-23: "When you open a camera's ⚙, it shows that camera instead, changing
// as you change its settings"): an OAK camera's ⚙ open in the Cameras card starts it for the small picture alone, its
// settings seen in it at once; let go with its ⚙ closed, a main setting touched or Several cameras started; a tile's
// picture, its page not loaded again; the main window's own OAK camera taken for it and given back.
async function checkSmallPictureCameras({ js, win }) {
  const shot = async (name) => fs.writeFileSync(path.join(outDir, `small-picture-${name}.png`), (await win.webContents.capturePage()).toPNG());
  const HELP = `
    const $ = (id) => document.getElementById(id), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 10000) => { for (let t = 0; t < ms; t += 50) { let v = null; try { v = fn(); } catch {} if (v) return v; await sleep(50); } return null; };
    const A = "oak:SIMULATED-OAK-A", B = "oak:SIMULATED-OAK-B", st = () => SmallPicture.state();
    const gear = (id) => [...document.querySelectorAll("#camerasRows button[data-open]")].find((b) => b.dataset.open === id);
    // (as a press does: the focus goes to it, out of its settings' menus, which keep the card from being drawn again)
    const press = (id) => { gear(id).focus({ preventScroll: true }); gear(id).click(); };
    const shut = (id) => { if (gear(id) && gear(id).getAttribute("aria-expanded") === "true") press(id); };
    // (a menu opened; a window that isn't in front, as this one may be, isn't told of the focus)
    const open = (el) => { let told = false; const hear = () => (told = true); el.addEventListener("focusin", hear); el.focus({ preventScroll: true }); el.removeEventListener("focusin", hear); if (!told) el.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); };
    const setting = (id, k) => document.querySelector('#camerasRows select[data-csid="' + id + '"][data-csset="' + k + '"]');
    const frames = () => [...document.querySelectorAll("#multiCamGrid iframe")];
    // (the simulated OAK's colour picture is grey, its depth picture reddish)
    const red = (f) => { const c = f.contentDocument.getElementById("stage"), d = c.getContext("2d").getImageData(Math.round(c.width * 0.1), Math.round(c.height * 0.12), 1, 1).data; return d[0] > d[2] + 80; };
    const lit = (f) => { const c = f.contentDocument.getElementById("stage"), d = c.getContext("2d").getImageData(Math.round(c.width * 0.1), Math.round(c.height * 0.12), 1, 1).data; return d[3] > 0 && d[0] + d[1] + d[2] > 60; };
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
    const countMain = async (ms) => { let n = 0; const off = HandTracker.onHandLandmarks(() => n++); await sleep(ms); if (typeof off === "function") off(); return n; };`;
  const a = await js(`(async () => {${HELP}
    const out = {};
    $("smallPictureToggle").click();
    $("camerasCard").scrollIntoView({ block: "start" });
    await until(() => gear(A) && gear(B), 15000);
    await until(() => st().shown === "main");
    out.first = st().shown;
    gear(A).click();
    out.opened = await until(() => (st().shown === "camera" && frames()[0] && lit(frames()[0]) ? { ...st(), previewing: MultiCamera.previewing() } : null), 15000);
    out.frame = frames()[0] && box(frames()[0]);
    out.quiet = { active: MultiCamera.isActive(), remote: MultiCamera.remoteState().running, sentry: MultiCamera.sentryViews().length, sources: MultiCamera.previewSources().length, big: !$("wrap").hidden, wrap: getComputedStyle($("wrap")).position,
      card: [$("multiCamCard").hidden, getComputedStyle($("multiCamCard")).visibility, $("multiCamCard").getBoundingClientRect().width], record: RobotMotion.isRecording(), present: RemoteRecordUI.cameras().find((c) => c.id === A).present };
    out.mainRuns = await countMain(1000);
    // A setting of its own, changed under its ⚙: seen in the small picture.
    const change = (k, v) => { const s = setting(A, k); s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); };
    out.greyFirst = !red(frames()[0]);
    const t0 = performance.now();
    change("picture", "depth");
    out.depthSeen = await until(() => red(frames()[0]));
    out.depthAfterMs = Math.round(performance.now() - t0);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  await shot("camera");
  const b = await js(`(async () => {${HELP}
    const out = {};
    // A main setting touched: the main picture; its ⚙'s touched again: that camera; its ⚙ closed: let go.
    open($("rotateSelect"));
    out.main = await until(() => (st().shown === "main" && !MultiCamera.previewing() ? { grid: frames().length, hidden: $("multiCamCard").hidden, preview: $("multiCamCard").classList.contains("preview"), paused: HandTracker.isPaused() } : null));
    open(setting(A, "picture"));
    out.again = !!(await until(() => st().shown === "camera" && red(frames()[0])));
    const s = setting(A, "picture"); s.value = "color"; s.dispatchEvent(new Event("change", { bubbles: true })); s.blur();
    out.colour = !!(await until(() => !red(frames()[0]) && lit(frames()[0])));
    gear(A).click();
    out.closed = await until(() => (st().shown === "main" && !MultiCamera.previewing() && !frames().length ? { hidden: $("multiCamCard").hidden } : null));
    // Closed while it's starting: never started.
    gear(A).click();
    gear(A).click();
    await sleep(1500);
    out.quick = { shown: st().shown, tiles: frames().length };
    // Several cameras started over it: theirs, not the small picture's.
    gear(A).click();
    await until(() => st().shown === "camera");
    await MultiCamera.start([A, B]);
    await until(() => frames().length === 2 && frames().every((f) => f.contentWindow.Tile && lit(f)), 20000);
    out.several = { active: MultiCamera.isActive(), previewing: MultiCamera.previewing(), wrap: $("wrap").hidden, preview: $("multiCamCard").classList.contains("preview"), shown: st().shown, note: $("multiCamNote").textContent.length > 0 };
    // Out of sight, the tile touched last floats: its page not loaded again, its block kept.
    frames().forEach((f, i) => (f.contentWindow.__mark = i + 1));
    const tiles = () => [...document.querySelectorAll("#multiCamGrid .multi-cam-tile")];
    const tall = $("multiCamGrid").getBoundingClientRect().height;
    tiles()[1].querySelector("button.gear").click();
    await sleep(200);
    tiles()[1].querySelector("button.gear").click();
    $("camerasCard").scrollIntoView({ block: "start" });
    out.tile = await until(() => (st().shown === "tile" ? { ...st(), frame: box(frames()[1]), grid: $("multiCamGrid").getBoundingClientRect().height - tall, blocks: document.querySelectorAll(".sp-place").length } : null));
    // Another's ⚙ touched in the Cameras card: that one's.
    const other = gear(A);
    if (other.getAttribute("aria-expanded") !== "true") other.click();
    await until(() => setting(A, "picture"));
    open(setting(A, "picture"));
    out.other = await until(() => (st().id === A ? { ...st(), marks: frames().map((f) => f.contentWindow.__mark) } : null));
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  await shot("tile");
  const c = await js(`(async () => {${HELP}
    const out = {};
    window.scrollTo(0, 0);
    out.back = await until(() => (st().shown === null ? { marks: frames().map((f) => f.contentWindow.__mark), blocks: document.querySelectorAll(".sp-place").length } : null));
    MultiCamera.close();
    out.closed = { wrap: $("wrap").hidden, paused: HandTracker.isPaused() };
    shut(A);
    // The main window's own OAK camera: looking for cameras leaves it running (and lists it); its ⚙'s small picture
    // takes it, and gives it back.
    await sleep(2600);
    await HandTrackerApp.useOak();
    await until(() => OakSource.isActive() && OakSource.info().id && OakSource.info().fps >= 0);
    await RemoteRecordUI.scanCameras();
    out.scan = { active: OakSource.isActive(), frames: await countMain(1000), listed: RemoteRecordUI.cameras().filter((x) => x.present).map((x) => x.id).filter((x) => /^oak:/.test(x)) };
    $("camerasCard").scrollIntoView({ block: "start" });
    // Not while the main picture's hands are at work (the hand mouse, gesture actions): it keeps its camera.
    const real = PcControl.actionsAreOn;
    PcControl.actionsAreOn = () => true;
    press(A);
    await sleep(1500);
    out.atWork = { shown: st().shown, active: OakSource.isActive() };
    PcControl.actionsAreOn = real;
    open(setting(A, "picture"));
    out.taken = await until(() => (st().shown === "camera" && lit(frames()[0]) ? { active: OakSource.isActive() } : null), 15000);
    press(A);
    out.given = !!(await until(() => OakSource.isActive() && st().shown === "main", 8000));
    out.givenRuns = await countMain(1000);
    // Another camera picked in the main window meanwhile: that one stays.
    press(A);
    await until(() => st().shown === "camera" && !OakSource.isActive(), 15000);
    const sel = $("cameraSelect"), webcam = [...sel.options].find((o) => o.value && !/^__/.test(o.value));
    sel.value = webcam.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(4000);
    out.picked = { source: HandTracker.getSource(), oak: OakSource.isActive(), previewing: MultiCamera.previewing(), shown: st().shown };
    shut(A);
    $("smallPictureToggle").click();
    window.scrollTo(0, 0);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const q = a.quiet || {}, o = a.opened || {}, near = (x, y, tol = 1) => Math.abs(x - y) <= tol;
  check("Picture in picture: a camera's ⚙ opened in the Cameras card shows that camera in the small picture, beside the main one (both run), with nothing else taking it for Several cameras",
    a.first === "main" && o.shown === "camera" && o.id === "oak:SIMULATED-OAK-A" && o.previewing === o.id && !!o.name && a.frame && near(a.frame.x, o.box.x) && near(a.frame.w, o.box.w) && near(a.frame.h, o.box.h) &&
      q.active === false && q.remote === false && q.sentry === 0 && q.sources === 0 && q.big && q.wrap === "relative" && q.card[0] === false && q.card[1] === "hidden" && q.card[2] === 0 && q.present === true && a.mainRuns >= 5, JSON.stringify(a));
  check("Picture in picture: a setting changed under that camera's ⚙ is seen in the small picture (its Picture to Depth); back to the main picture once a setting of its own is touched, and let go with its ⚙ closed, or closed before it had started",
    a.greyFirst && a.depthSeen === true && b.main && b.main.grid === 0 && b.main.hidden && !b.main.preview && !b.main.paused && b.again && b.colour && b.closed && b.closed.hidden && b.quick && b.quick.shown === "main" && b.quick.tiles === 0,
    JSON.stringify({ depthAfterMs: a.depthAfterMs, ...b, error: a.error || b.error }));
  const t = b.tile || {}, v = b.several || {};
  check("Picture in picture with Several cameras: started, they take the small picture's camera's place; the tile whose settings were touched last floats once it's out of sight, its page not loaded again and the others not moving",
    v.active && v.previewing === null && v.wrap && !v.preview && v.note && t.shown === "tile" && t.id === "oak:SIMULATED-OAK-B" && near(t.frame.x, t.box.x) && near(t.frame.w, t.box.w) && near(t.grid, 0) && t.blocks === 1 &&
      b.other && b.other.shown === "tile" && b.other.marks.join() === "1,2" && c.back && c.back.marks.join() === "1,2" && c.back.blocks === 0 && c.closed && !c.closed.wrap && !c.closed.paused, JSON.stringify({ several: v, tile: t, other: b.other, back: c.back, closed: c.closed, error: b.error || c.error }));
  check("Looking for cameras leaves the main window's OAK camera running (its picture stood still from then on before) and lists it with the others; the small picture takes it for a camera's ⚙ only while its hands aren't at work, gives it back, and leaves another camera picked meanwhile",
    c.scan && c.scan.active && c.scan.frames >= 3 && c.scan.listed.length === 3 && c.atWork && c.atWork.shown === "main" && c.atWork.active && c.taken && !c.taken.active && c.given && c.givenRuns >= 3 &&
      c.picked && c.picked.source === "camera" && !c.picked.oak && !c.picked.previewing, JSON.stringify({ scan: c.scan, atWork: c.atWork, taken: c.taken, given: c.given, givenRuns: c.givenRuns, picked: c.picked, error: c.error }));
}

// An OAK camera zoomed (the user, 2026-11-30: "yes fix the oak helper"): its Zoom, set under its ⚙, starts it again with
// --zoom (oak_bridge.py's zoom_geometry, on the camera: its hands found in its picture's middle), which its helper says
// it has; set back, unzoomed again. The main window's Zoom, with an OAK camera there, does the same for it.
async function checkOakZoom(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    const id = "oak:SIMULATED-OAK-A";
    MultiCamera.setOakSettings(id, null);
    const seen = [];
    const off = desktop.oak.onStreamStatus((s) => s.status === "running" && seen.push((s.zoom || 1)));
    await MultiCamera.start([id]);
    for (let i = 0; i < 150 && !seen.length; i++) await sleep(200);
    const out = { first: seen.slice(), row: CameraSettings.html({ id, tracking: true, oak: MultiCamera.oakSettings(id) }).includes('data-csset="zoom"') };
    MultiCamera.setOakSettings(id, { zoom: 200 });
    for (let i = 0; i < 150 && !seen.includes(2); i++) await sleep(200);
    out.zoomed = seen.slice();
    out.with = (() => { const w = MultiCamera._tiles()[0].oakWith; return w ? JSON.parse(w).zoom : null; })();
    out.kept = MultiCamera.oakSettings(id).zoom;
    MultiCamera.setOakSettings(id, null);
    for (let i = 0; i < 150 && seen[seen.length - 1] !== 1; i++) await sleep(200);
    out.back = seen.slice(-1)[0];
    off();
    MultiCamera.close();
    await sleep(800);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("An OAK camera's Zoom (under its ⚙): it starts again zoomed on the camera (its helper says 2×), kept for it; set back, unzoomed",
    !r.error && r.row && (r.first || [])[0] === 1 && (r.zoomed || []).includes(2) && r.with === 2 && r.kept === 200 && r.back === 1, JSON.stringify(r));
}

// Far-away hands with OAK cameras in tiles: it runs on the camera, so turning it on (or off)
// starts each OAK camera again in that mode; their hands carry on afterwards.
async function checkOakTilesFar(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    await MultiCamera.start(["oak:SIMULATED-OAK-A", "oak:SIMULATED-OAK-B"]);
    const running = async () => {
      for (let i = 0; i < 150; i++) {
        const t = MultiCamera._tiles();
        if (t.length === 2 && t.every((x) => x.status && x.status.fps > 0 && x.status.hands.length && !x.status.error)) return true;
        await sleep(200);
      }
      return false;
    };
    const out = { first: await running() };
    const seen = [];
    const off = desktop.oak.onStreamStatus((s) => s.status === "running" && seen.push(s.id + ":" + s.far));
    const restarted = async (far) => {
      for (let i = 0; i < 100 && seen.filter((x) => x.endsWith(":" + far)).length < 2; i++) await sleep(200);
      return seen.filter((x) => x.endsWith(":" + far)).sort();
    };
    $("farToggle").click();
    out.on = await restarted("both");
    out.handsOn = await running();
    $("farToggle").click();
    out.off = await restarted("null");
    out.handsOff = await running();
    off();
    MultiCamera.close();
    await sleep(500);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("Several cameras with OAK cameras: Far-away hands starts each OAK camera again in far mode (and off again); their hands carry on",
    r.first && r.on && r.on.join() === "SIMULATED-OAK-A:both,SIMULATED-OAK-B:both" && r.handsOn && r.off.join() === "SIMULATED-OAK-A:null,SIMULATED-OAK-B:null" && r.handsOff,
    JSON.stringify(r));
}

// OAK camera options (More settings → OAK camera), against the stand-in OAK camera: Find
// objects draws each object's box and name, the depth picture replaces the colour one, the
// note says so; OAK cameras in tiles are started with the same options.
async function checkOakOptions(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    const out = { shown: !$("oakOptions").hidden };
    $("oakDetect").click();
    $("oakPicture").value = "depth";
    $("oakPicture").dispatchEvent(new Event("change"));
    $("oakNight").value = "on";
    $("oakNight").dispatchEvent(new Event("change"));
    $("oakDots").click();
    out.saved = JSON.parse(localStorage.getItem("hand-tracker:prefs")).oakOptions;
    await HandTrackerApp.useOak();
    for (let i = 0; i < 100 && !(OakSource.isActive() && (OakSource.objects() || []).length); i++) await sleep(100);
    await sleep(600);
    out.objects = (OakSource.objects() || []).map((o) => o.label + (o.xyz ? " " + (o.xyz[2] / 1000).toFixed(1) + "m" : ""));
    out.note = $("sourceNote").textContent;
    const stage = $("stage"), d = stage.getContext("2d").getImageData(0, 0, stage.width, stage.height).data;
    let yellow = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 220 && d[i + 1] > 160 && d[i + 1] < 230 && d[i + 2] < 90) yellow++;
    const mid = ((stage.height >> 1) * stage.width + (stage.width >> 1)) * 4;
    out.stage = { yellow, centre: [d[mid], d[mid + 1], d[mid + 2]] };
    // Objects off in Show: no boxes.
    document.querySelector('[data-show="objects"]').click();
    await sleep(400);
    const d2 = stage.getContext("2d").getImageData(0, 0, stage.width, stage.height).data;
    let yellow2 = 0;
    for (let i = 0; i < d2.length; i += 4) if (d2[i] > 220 && d2[i + 1] > 160 && d2[i + 1] < 230 && d2[i + 2] < 90) yellow2++;
    out.hidden = yellow2;
    document.querySelector('[data-show="objects"]').click();
    // OAK cameras in tiles get the same options.
    const seen = [];
    const off = desktop.oak.onStreamStatus((s) => s.status === "running" && seen.push(s.id + ":" + s.detect + ":" + s.picture + ":" + s.nightMode + ":" + s.dots));
    await MultiCamera.start(["oak:SIMULATED-OAK-A"]);
    for (let i = 0; i < 100 && !(MultiCamera._tiles()[0] && MultiCamera._tiles()[0].status && MultiCamera._tiles()[0].status.hands.length); i++) await sleep(200);
    await sleep(400);
    const tile = document.querySelector("#multiCamGrid iframe").contentWindow.Tile;
    // (yellow: a person's box drawn on the tile's picture, which remote recording's previews are)
    const tileYellow = () => {
      const c = document.querySelector("#multiCamGrid iframe").contentDocument.getElementById("stage");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 230 && d[i + 1] > 180 && d[i + 1] < 215 && d[i + 2] < 60) n++;
      return n;
    };
    out.tile = { started: seen, objects: (tile.objects() || []).map((o) => o.label), label: document.querySelector("#multiCamGrid .lbl").textContent, yellow: tileYellow() };
    // The main window's Show → Objects off (the one camera's view's): the tile's still drawn, by its own Show objects.
    document.querySelector('[data-show="objects"]').click();
    await sleep(1500);
    out.mainObjectsOff = tileYellow();
    document.querySelector('[data-show="objects"]').click();
    // Its own Find objects off while Sentry mode's pet filter needs objects: found (for Sentry), and
    // drawn on its picture (its Show objects is on); with Show objects off, found but not drawn.
    const main = MultiCamera.options().oak || {};
    MultiCamera.setOakSettings("oak:SIMULATED-OAK-A", { detect: false });
    MultiCamera.setOptions({ oak: { ...main, needObjects: true } });
    await sleep(3000); // (started again with the new settings)
    const forSentry = () => (MultiCamera.sentryViews()[0].objects() || []).map((o) => o.label);
    for (let i = 0; i < 60 && !forSentry().length; i++) await sleep(200);
    await sleep(400);
    out.sentryOnly = { found: forSentry(), drawn: (tile.objects() || []).map((o) => o.label), yellow: tileYellow() };
    // With hand tracking off for it (as Sentry mode watches on pi): its objects drawn all the same.
    MultiCamera.setTracking("oak:SIMULATED-OAK-A", false);
    await sleep(4000);
    out.noHands = { drawn: (tile.objects() || []).map((o) => o.label), yellow: tileYellow() };
    MultiCamera.setTracking("oak:SIMULATED-OAK-A", true);
    await sleep(3000);
    MultiCamera.setOakSettings("oak:SIMULATED-OAK-A", { detect: false, showObjects: false });
    await sleep(1500);
    out.notShown = { found: forSentry(), drawn: (tile.objects() || []).map((o) => o.label), yellow: tileYellow() };
    MultiCamera.setOakSettings("oak:SIMULATED-OAK-A", null);
    MultiCamera.setOptions({ oak: main });
    off();
    MultiCamera.close();
    await sleep(2800);
    $("oakDetect").click();
    $("oakPicture").value = "color";
    $("oakPicture").dispatchEvent(new Event("change"));
    $("oakNight").value = "auto";
    $("oakNight").dispatchEvent(new Event("change"));
    $("oakDots").click();
    out.reset = JSON.parse(localStorage.getItem("hand-tracker:prefs")).oakOptions;
    await HandTrackerApp.backToCamera();
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("OAK camera options: Find objects draws each object found on the camera (what, how far), Show → Objects hides them; the depth picture replaces the colour one; night vision and its infrared dots; the note says so; remembered",
    r.shown && r.saved && r.saved.detect === true && r.saved.picture === "depth" && r.saved.night === "on" && r.saved.dots === true && /night vision/.test(r.note) &&
      r.reset && r.reset.night === "auto" && r.reset.dots === false &&
      r.objects && r.objects.includes("person 3.5m") && r.stage.yellow > 200 && r.hidden < 20 &&
      r.stage.centre[0] > 150 && r.stage.centre[1] < 90 && /objects found on the camera/.test(r.note) && /depth picture/.test(r.note),
    JSON.stringify({ ...r, tile: undefined }));
  check("OAK camera options reach OAK cameras in tiles (started with them, night vision too, which the tile says; their objects found)",
    r.tile && r.tile.started.includes("SIMULATED-OAK-A:true:depth:on:true") && r.tile.objects.includes("person") && r.tile.yellow > 100 && r.mainObjectsOff > 100 && /night vision/.test(r.tile.label),
    JSON.stringify({ ...(r.tile || r), mainObjectsOff: r.mainObjectsOff }));
  check("A camera's objects are drawn while its own Show objects is on: with Find objects off and Sentry mode's pet filter needing them, found and drawn; with Show objects off, found for Sentry but not drawn",
    r.sentryOnly && r.sentryOnly.found.includes("person") && r.sentryOnly.drawn.includes("person") && r.sentryOnly.yellow > 100 &&
      r.notShown && r.notShown.found.includes("person") && r.notShown.drawn.length === 0 && r.notShown.yellow < 20 &&
      r.noHands && r.noHands.drawn.includes("person") && r.noHands.yellow > 100,
    JSON.stringify({ sentryOnly: r.sentryOnly, noHands: r.noHands, notShown: r.notShown } || r));
}

// Several cameras with Luxonis OAK cameras among them, against two stand-in OAK cameras
// (SimulatedOak in electron/main.js: each streams a moving hand, as the OAK helper does).
async function checkSeveralOakCameras(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await MultiCamera.openPicker();
    let boxes = [];
    for (let i = 0; i < 50; i++) {
      boxes = [...document.querySelectorAll("#multiCamPicks input")].map((b) => b.value + " = " + b.parentElement.textContent.trim());
      if (boxes.some((b) => b.startsWith("oak:"))) break;
      await sleep(100);
    }
    document.getElementById("multiCamCancel").click();
    const out = { boxes };
    await MultiCamera.start(["oak:SIMULATED-OAK-A", "oak:SIMULATED-OAK-B"]);
    let tiles = [];
    for (let i = 0; i < 150; i++) {
      tiles = MultiCamera._tiles();
      if (tiles.length === 2 && tiles.every((t) => t.status && t.status.fps > 0 && t.status.hands.length)) break;
      await sleep(200);
    }
    out.tiles = tiles.map((t) => ({ name: t.name, role: t.role, fps: t.status && t.status.fps, hands: t.status && t.status.hands, error: t.status && t.status.error }));
    out.labels = [...document.querySelectorAll("#multiCamGrid .lbl")].map((l) => l.textContent);
    // Running tiles show their picture, not "Starting the OAK camera…" over it.
    out.messages = [...document.querySelectorAll("#multiCamGrid iframe")].map((f) => getComputedStyle(f.contentDocument.getElementById("message")).display);
    // Hand tracking off (as Sentry mode has it): each OAK camera is started again without the
    // hands' models, its picture carrying on, and no take starts meanwhile; back on, started
    // again with them. A take recording when it goes off keeps its hands until it stops; then
    // the cameras go without them.
    const pics = () => MultiCamera._tiles().map((t) => t.status.pictures);
    const tracked = () => MultiCamera._tiles().map((t) => t.status.tracking + ":" + t.cameraHands + ":" + t.status.hands.length).join();
    const running = () => MultiCamera._tiles().every((t) => t.status && t.status.fps > 0 && !t.status.error);
    const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i++) { if (fn()) return true; await sleep(100); } return false; };
    MultiCamera.setOptions({ tracking: false });
    out.restartedOff = (await until(() => tracked() === "false:false:0,false:false:0" && running())) || tracked();
    const before = pics();
    await sleep(1000);
    out.trackingOff = MultiCamera._tiles().map((t, i) => ({ fps: t.status.fps, drawn: t.status.pictures - before[i] }));
    out.trackingOffShown = [...document.querySelectorAll("#multiCamGrid .st")].map((e) => e.textContent);
    document.getElementById("multiCamRecord").click();
    await sleep(300);
    out.videoOnly = { recording: MultiCamera.isRecording(), note: document.getElementById("multiCamNote").textContent, tracked: tracked() };
    document.getElementById("multiCamRecord").click();
    await sleep(300);
    out.videoOnlyStopped = document.getElementById("multiCamNote").textContent;
    MultiCamera.setOptions({ tracking: true });
    out.restartedOn = (await until(() => tracked() === "true:true:1,true:true:1" && running())) || tracked();
    document.getElementById("multiCamRecord").click();
    await sleep(800);
    MultiCamera.setOptions({ tracking: false }); // (Sentry mode turned on meanwhile)
    await sleep(1200);
    out.whileRecording = tracked();
    document.getElementById("multiCamRecord").click();
    await sleep(500);
    out.info = document.getElementById("motionInfo").textContent;
    out.afterRecording = (await until(() => tracked() === "false:false:0,false:false:0" && running())) && tracked();
    MultiCamera.setOptions({ tracking: true });
    out.trackingOn = (await until(() => tracked() === "true:true:1,true:true:1" && running())) && tracked();
    out.names = JSON.parse(localStorage.getItem("hand-tracker:prefs")).oakNames || {};
    MultiCamera.close();
    await sleep(300);
    out.closed = document.getElementById("multiCamCard").hidden && document.querySelectorAll("#multiCamGrid iframe").length === 0;
    document.getElementById("motionDiscardBtn").click(); // (an unexported capture would make the next one ask first)
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("Several cameras with Luxonis OAK cameras: the picker lists them; each gets a tile, its hands found on the camera; with hand tracking off (Sentry mode) each is started again without the hands' models, its picture carrying on, and a take records without hands (one recording keeps its hands until it stops), and with them once it's back on; they record together, hands named by role",
    r.boxes && r.boxes.filter((b) => b.startsWith("oak:")).length === 2 &&
      r.tiles.length === 2 && r.tiles.every((t) => t.fps > 0 && t.hands.length === 1 && !t.error) && r.tiles.map((t) => t.role).join() === "head,chest" &&
      r.messages.every((d) => d === "none") &&
      r.restartedOff === true && r.trackingOff.every((t) => t.fps > 0 && t.drawn > 0) && r.trackingOffShown.every((t) => /^\d+ fps/.test(t) && !/hand|Left|Right/.test(t)) &&
      r.videoOnly.recording === true && /videos only/.test(r.videoOnly.note) && r.videoOnly.tracked === "false:false:0,false:false:0" && /No hands were recorded/.test(r.videoOnlyStopped) && r.restartedOn === true &&
      r.whileRecording === "true:true:1,true:true:1" && r.afterRecording === "false:false:0,false:false:0" && r.trackingOn === "true:true:1,true:true:1" &&
      r.labels.every((l) => /Luxonis Simulated OAK SIMULATED-OAK-[AB] · depth/.test(l)) && r.names["SIMULATED-OAK-A"] === "Simulated OAK SIMULATED-OAK-A" &&
      /Head \w+/.test(r.info) && /Chest \w+/.test(r.info) && r.closed,
    JSON.stringify(r));
}

// Several cameras' OAK pictures left off the screen ("Hide pictures"): the hands are still
// tracked and recorded, and pictures are only made as often as remote previews need them
// (a few a second each, or the one looked at full screen, often); back on, every frame.
async function checkOakPicturesOff(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await MultiCamera.start(["oak:SIMULATED-OAK-A", "oak:SIMULATED-OAK-B"]);
    for (let i = 0; i < 150; i++) {
      const t = MultiCamera._tiles();
      if (t.length === 2 && t.every((x) => x.status && x.status.fps > 0 && x.status.hands.length)) break;
      await sleep(200);
    }
    const pics = () => MultiCamera._tiles().map((t) => t.status.pictures);
    const drawn = async (ms) => {
      const a = pics();
      await sleep(ms);
      return pics().map((n, i) => n - a[i]);
    };
    const btn = document.getElementById("multiCamScreen");
    const out = { visible: document.visibilityState, shown: !btn.hidden, before: btn.textContent };
    out.onDrawn = await drawn(1000);
    // A picture that takes long to draw (as on a Raspberry Pi with nobody at its screen) doesn't
    // hold up the hands: they still come at the camera's rate, the pictures as they can.
    const wins = [...document.querySelectorAll("#multiCamGrid iframe")].map((f) => f.contentWindow);
    const quick = wins.map((w) => w.Tile.oakPicture);
    wins.forEach((w, k) => (w.Tile.oakPicture = async (...a) => { await sleep(700); return quick[k](...a); }));
    await sleep(2500);
    out.slow = { drawn: await drawn(2000), fps: MultiCamera._tiles().map((t) => t.status.fps) };
    wins.forEach((w, k) => (w.Tile.oakPicture = quick[k]));
    await sleep(800);
    btn.click();
    out.after = btn.textContent;
    out.dimmed = document.querySelectorAll("#multiCamGrid .multi-cam-tile.no-picture").length;
    await sleep(300);
    out.offDrawn = await drawn(2000);
    out.offTiles = MultiCamera._tiles().map((t) => ({ fps: t.status.fps, hands: t.status.hands.length }));
    out.status = [...document.querySelectorAll("#multiCamGrid .st")].map((s) => s.textContent);
    MultiCamera.setPreviewWant({ on: true, focus: null, ms: 250, focusMs: 66 });
    out.previewDrawn = await drawn(2000);
    // The pictures made for the previews have the skeleton on them (its green), as ever.
    out.skeleton = [...document.querySelectorAll("#multiCamGrid iframe")].map((f) => {
      const c = f.contentDocument.getElementById("stage");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let k = 0; k < d.length; k += 4) if (d[k] < 80 && d[k + 1] > 200 && d[k + 2] > 90 && d[k + 2] < 180) n++;
      return n;
    });
    MultiCamera.setPreviewWant({ on: true, focus: 1, ms: 250, focusMs: 66 });
    await sleep(100);
    out.focusDrawn = await drawn(2000);
    MultiCamera.setPreviewWant({ on: false });
    document.getElementById("multiCamRecord").click();
    await sleep(1500);
    document.getElementById("multiCamRecord").click();
    await sleep(500);
    out.info = document.getElementById("motionInfo").textContent;
    document.getElementById("motionDiscardBtn").click();
    btn.click();
    out.back = btn.textContent;
    await sleep(200);
    out.backDrawn = await drawn(1000);
    out.pref = JSON.parse(localStorage.getItem("hand-tracker:prefs")).screenPictures;
    MultiCamera.close();
    await sleep(300);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const all = (list, ok) => Array.isArray(list) && list.length === 2 && list.every(ok);
  check("Several cameras: the OAK cameras' pictures can be left off the screen (hands still tracked and recorded); then they're made only as often as remote previews need them, skeleton drawn; a slow picture never holds up the hands",
    r.shown && r.before === "Hide pictures" && r.after === "Show pictures" && r.dimmed === 2 && all(r.onDrawn, (n) => n >= 10) &&
      r.slow && all(r.slow.drawn, (n) => n >= 1 && n <= 4) && all(r.slow.fps, (f) => f >= 15) &&
      all(r.offDrawn, (n) => n === 0) && all(r.offTiles, (t) => t.fps > 0 && t.hands === 1) && all(r.status, (s) => /picture off/.test(s)) &&
      all(r.previewDrawn, (n) => n >= 3 && n <= 12) && all(r.skeleton, (n) => n > 50) && r.focusDrawn[0] === 0 && r.focusDrawn[1] >= 12 &&
      /Head \w+/.test(r.info) && /Chest \w+/.test(r.info) && r.back === "Hide pictures" && all(r.backDrawn, (n) => n >= 10) && r.pref === true,
    JSON.stringify(r));
}

// Remote recording: a phone's browser (played here by plain requests) starts the cameras (only
// those plugged in) and recording, sees each camera's preview, moves a camera to another role's
// block, turns and flips one, fills in the take details, stops (the take saves itself, named
// after the details and its length, which its metadata holds too) and stops the cameras.
// Each OAK camera's own settings on remote recording's page (two stand-in OAK cameras): a
// Settings button on each OAK camera's row opens them; set there, the camera starts with them
// (the other with the usual ones); changed while the cameras run, only that camera starts again;
// not while recording; anything else asked for is refused by the computer.
async function checkRemoteOakSettings(js) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  let win = null, wasOn = true, base = "", key = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  const state = async () => (await fetch(base + "/api/state", { headers: { "X-Key": key } })).json();
  const A = "oak:SIMULATED-OAK-A", B = "oak:SIMULATED-OAK-B";
  const oakOf = (st, id) => ((st.available && st.available.cameras) || []).find((c) => c.id === id);
  const startedWith = () => js(`MultiCamera._tiles().map((t) => t.oakWith ? JSON.parse(t.oakWith) : null)`);
  try {
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(500);
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      for (const id of ["${A}", "${B}"]) MultiCamera.setOakSettings(id, null); // (from scratch)
      return { status: s, wasOn };
    })()`);
    wasOn = setup.wasOn;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    await post("scan");
    let st = null;
    for (let i = 0; i < 100 && !(st && st.available && st.available.at && !st.available.scanning); i++) {
      await sleep(200);
      st = await state();
    }
    for (const c of st.available.cameras) await post("pick", { pick: { id: c.id, use: c.id === A || c.id === B } });
    await post("mode", { mode: "freeform" });
    st = await state();
    out.before = { a: oakOf(st, A) && oakOf(st, A).oak, webcam: (st.available.cameras.find((c) => !c.id.startsWith("oak:")) || {}).oak };
    // The computer refuses anything else.
    out.refused = [
      (await post("oak", { oak: { id: A, options: { night: "sideways" } } })).status,
      (await post("oak", { oak: { id: "webcam", options: { night: "on" } } })).status,
      (await post("oak", { oak: { id: A, options: { hands: 3 } } })).status,
    ];

    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-oak-settings", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, OAK settings");
    const PAGE = `
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const block = (id) => document.getElementById("oakset-" + id.replace(/[^A-Za-z0-9_-]/g, "_")); // (remote-client.js's setId)
      const pick = (id, k) => block(id) && block(id).querySelector('[data-oakset="' + k + '"]');
      const choose = async (id, k, v) => { const el = await until(() => pick(id, k) && !pick(id, k).disabled && pick(id, k)); el.value = String(v); el.dispatchEvent(new Event("change", { bubbles: true })); await sleep(400); };
      const flip = async (id, k) => { const el = await until(() => pick(id, k) && !pick(id, k).disabled && pick(id, k)); el.click(); await sleep(400); };
    `;
    // Camera A's settings set on the page, with the cameras off.
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      await until(() => /Remote Recording on/.test($("title").textContent) && document.querySelector('[data-oakopen="${A}"]'));
      const out = { buttons: [...document.querySelectorAll("#camRows [data-oakopen]")].map((b) => b.dataset.oakopen).sort() };
      // On the page to be seen (not just there: the Cameras box was once left hidden). The box folds away
      // to one line until its Show is tapped (381eb43): tapped here, as a person would.
      if ($("camBody").hidden) $("camsShow").click();
      out.seen = !!(await until(() => document.querySelector('[data-oakopen="${A}"]').getClientRects().length > 0, 3000));
      // (Tapped on a phone, the button has the focus as the row is drawn again: it opened only
      // once something else took it.)
      document.querySelector('[data-oakopen="${A}"]').focus();
      document.querySelector('[data-oakopen="${A}"]').click();
      out.opened = !!(await until(() => block("${A}")));
      out.rows = [...block("${A}").querySelectorAll("[data-oakset]")].map((e) => e.dataset.oakset);
      await choose("${A}", "night", "on");
      await flip("${A}", "dots");
      await choose("${A}", "hands", 1);
      await flip("${A}", "depth");
      await choose("${A}", "model", "full");
      await flip("${A}", "showObjects");
      out.message = $("message").textContent;
      return out;
    })()`));
    for (let i = 0; i < 30; i++) {
      st = await state();
      const o = oakOf(st, A).oak;
      if (o.night === "on" && o.dots && o.hands === 1 && o.depth === false && o.model === "full" && o.showObjects === false) break;
      await sleep(200);
    }
    out.set = { a: oakOf(st, A).oak, b: oakOf(st, B).oak };
    // Started: each with its own.
    await post("cameras");
    for (let i = 0; i < 150; i++) {
      st = await state();
      if (st.running && (st.cameras || []).length === 2 && st.cameras.every((c) => c.fps > 0)) break;
      await sleep(200);
    }
    await sleep(500);
    out.started = await startedWith();
    out.nightShown = (st.cameras || []).map((c) => c.night);
    // Changed while they run: only that camera starts again.
    const runningSeen = await js(`(() => { window.__oakRunning = []; window.__oakOff = desktop.oak.onStreamStatus((s) => s.status === "running" && window.__oakRunning.push(s.id)); return true; })()`);
    await pjs(`(async () => {
      ${PAGE}
      document.querySelector('[data-oakopen="${B}"]').click();
      await until(() => block("${B}"));
      await choose("${B}", "night", "off");
      return true;
    })()`);
    for (let i = 0; i < 100; i++) {
      const w = await startedWith();
      if (w.some((x) => x && x.night === "off")) break;
      await sleep(200);
    }
    await sleep(3500);
    out.changed = await startedWith();
    out.restarted = runningSeen ? await js(`(() => { window.__oakOff(); return window.__oakRunning; })()`) : null;
    // Its own Hand tracking switch (every camera has one, under its ⚙): off, it starts again
    // without the hands; the other carries on with them. A webcam's ⚙ has only that switch.
    out.trackSwitch = await pjs(`(async () => {
      ${PAGE}
      const sw = () => block("${A}") && block("${A}").querySelector("[data-track]");
      const el = await until(() => sw() && !sw().disabled && sw());
      const was = el.textContent;
      el.focus();
      el.click();
      const off = !!(await until(() => sw() && sw().getAttribute("aria-pressed") === "false"));
      const web = document.querySelector('#camRows [data-oakopen]:not([data-oakopen^="oak:"])');
      if (web) web.click();
      const webBlock = web && (await until(() => block(web.dataset.oakopen)));
      // Sentry's second look: a webcam's switch (off to start), turned on; none for an OAK camera.
      const second = () => block(web.dataset.oakopen) && block(web.dataset.oakopen).querySelector("[data-second]");
      const secondWas = webBlock && second() ? second().textContent : "";
      if (secondWas) second().click();
      const secondOn = !!(secondWas && (await until(() => second() && second().getAttribute("aria-pressed") === "true")));
      return { was, off, webTrack: !!(webBlock && webBlock.querySelector("[data-track]")), webOak: webBlock ? webBlock.querySelectorAll("[data-oakset]").length : -1,
        webId: web && web.dataset.oakopen, secondWas, secondOn, oakSecond: !!block("${A}").querySelector("[data-second]") };
    })()`);
    for (let i = 0; i < 100; i++) {
      const w = await startedWith();
      if (w.some((x) => x && x.hands === false)) break;
      await sleep(200);
    }
    await sleep(500);
    out.trackOff = {
      started: (await startedWith()).map((x) => x && x.hands).sort().join(),
      state: (await state()).available.cameras.filter((c) => c.id === A || c.id === B).map((c) => `${c.id === A ? "a" : "b"}:${c.tracking}`).sort().join(),
    };
    // The webcam's second look as the page set it (kept on this computer), the OAK cameras' none; off again.
    const webId = (out.trackSwitch || {}).webId;
    const listed = (await state()).available.cameras;
    out.secondState = { web: (listed.find((c) => c.id === webId) || {}).secondLook, oak: listed.filter((c) => c.id === A || c.id === B).map((c) => c.secondLook), kept: await js(`MultiCamera.secondLook(${JSON.stringify(webId || "")})`) };
    if (webId) await post("pick", { pick: { id: webId, secondLook: false } });
    out.secondState.off = await js(`MultiCamera.secondLook(${JSON.stringify(webId || "")})`);
    // Its picture side by side (colour | depth): started so, the tile's picture twice as wide.
    await pjs(`(async () => {
      ${PAGE}
      if (!block("${B}")) document.querySelector('[data-oakopen="${B}"]').click();
      await until(() => block("${B}"));
      await choose("${B}", "picture", "side");
      return true;
    })()`);
    for (let i = 0; i < 100; i++) {
      const w = await startedWith();
      if (w.some((x) => x && x.picture === "side")) break;
      await sleep(200);
    }
    await sleep(3000);
    out.side = await js(`(() => {
      const i = MultiCamera._tiles().findIndex((t) => t.oakWith && JSON.parse(t.oakWith).picture === "side");
      const stage = i >= 0 && document.querySelectorAll("#multiCamGrid iframe")[i].contentDocument.getElementById("stage");
      return { found: i >= 0, w: stage && stage.width, h: stage && stage.height, fps: i >= 0 && MultiCamera._tiles()[i].status.fps };
    })()`);
    // Not while recording.
    await post("settings", { settings: { detailsRequired: false } });
    await post("record");
    for (let i = 0; i < 50 && !(await state()).recording; i++) await sleep(200);
    out.whileRecording = await (await post("oak", { oak: { id: A, options: { night: "off" } } })).json();
    await post("stop");
    for (let i = 0; i < 100 && (await state()).recording; i++) await sleep(200);
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    if (win) win.destroy();
    if (base) {
      await post("close").catch(() => {});
      await post("settings", { settings: { detailsRequired: true } }).catch(() => {});
    }
    await js(`(async () => {
      for (const id of ["${A}", "${B}"]) MultiCamera.setOakSettings(id, null);
      MultiCamera.setTracking("${A}", true);
      if (!${wasOn} && (await desktop.remote.status()).on) document.getElementById("remoteToggle").click();
      return true;
    })()`).catch(() => {});
  }
  const [sa, sb] = (out.started || []).slice().sort((x, y) => (x && x.night === "on" ? -1 : 1));
  const ch = out.changed || [];
  const ts = out.trackSwitch || {}, to = out.trackOff || {};
  const ss = out.secondState || {};
  check("Remote recording's page: every camera has a Hand tracking switch under its ⚙ (a webcam that and Sentry's second look: off to start, turned on there it's kept on the computer; an OAK camera none, its animals always have one); turned off for one OAK camera, it starts again without the hands while the other keeps them",
    ts.was === "On" && ts.off && ts.webTrack && ts.webOak === 0 && to.started === "false,true" && to.state === "a:false,b:true" &&
      ts.secondWas === "Off" && ts.secondOn && ts.oakSecond === false && ss.web === true && ss.kept === true && Array.isArray(ss.oak) && ss.oak.length === 2 && ss.oak.every((v) => v === undefined) && ss.off === false,
    JSON.stringify({ trackSwitch: ts, trackOff: to, secondState: ss }));
  const sd = out.side || {};
  check("Remote recording's page: an OAK camera's Picture can be Colour | depth (side by side): it starts so, and its tile's picture is twice as wide",
    sd.found && sd.w > 0 && sd.h > 0 && sd.w / sd.h > 3 && sd.fps > 0, JSON.stringify(sd));
  check("Remote recording's page: each OAK camera has its own settings (a Settings button on its row: hand model, hands, depth, frame rate, objects, Show objects (on unless turned off; only drawing them, not how the camera starts), picture, night vision and infrared dots); set there, it starts with them and the other with the usual ones; changed while they run, only that one starts again; not while recording; anything else is refused",
    !out.error && out.buttons && [A, B].every((id) => out.buttons.includes(id)) && out.buttons.length > 2 && /* (and an OAK camera an earlier step made up, when it's still listed) */ out.seen && out.opened && ["model", "hands", "depth", "fps", "detect", "showObjects", "picture", "night", "dots"].every((k) => out.rows.includes(k)) &&
      out.before.a.showObjects === true && out.set.a.showObjects === false && out.set.b.showObjects === true && !("showObjects" in sa) &&
      out.before.a && out.before.a.night === "auto" && out.before.a.hands === 2 && out.before.a.depth === true && out.before.webcam === undefined &&
      out.refused.join() === "400,400,400" &&
      out.set.a.night === "on" && out.set.a.dots === true && out.set.a.hands === 1 && out.set.a.depth === false && out.set.a.model === "full" &&
      out.set.b.night === "auto" && out.set.b.hands === 2 && out.set.b.depth === true &&
      sa && sb && sa.night === "on" && sa.dots === true && sa.twoHands === false && sa.xyz === false && sa.lm === "full" && sb.night === "auto" && sb.twoHands === true && sb.xyz === true &&
      (out.nightShown || []).includes(true) &&
      ch.some((x) => x && x.night === "off") && ch.some((x) => x && x.night === "on" && x.lm === "full") &&
      Array.isArray(out.restarted) && out.restarted.length === 1 && out.restarted[0] === B.slice(4) &&
      out.whileRecording && out.whileRecording.ok === false && /Stop recording/.test(out.whileRecording.message),
    JSON.stringify(out));
}

// Full screen as video: the remote recording server keeps an OAK camera's own H.264 (oak_bridge.py --h264) by its
// id, offers it in the state (never the id), and gives a page every picture after the last it had, from the last
// keyframe when it starts or falls behind, with the frames' hands and objects while it's watched.
async function checkRemoteVideoServer() {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const KEY = "checkvideokey123456";
  const server = new RemoteRecordServer({ keyStore: { load: () => KEY, save() {} }, page: () => "", ask: async () => ({ ok: true }), onWantPreviews: () => {} });
  const out = { watch: [] };
  const get = async (p) => {
    const res = await fetch(`http://127.0.0.1:${server.port}${p}`, { headers: { "X-Key": KEY } });
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  };
  const records = (buf) => {
    const list = [];
    for (let at = 0; at + 17 <= buf.length;) {
      const n = buf.readUInt32LE(at + 13);
      list.push({ kind: buf.readUInt8(at), seq: buf.readUInt32LE(at + 1), u: buf.readDoubleLE(at + 5), data: buf.subarray(at + 17, at + 17 + n) });
      at += 17 + n;
    }
    return list;
  };
  const text = (list) => list.filter((r) => r.kind !== 3).map((r) => String(r.data)).join();
  try {
    await server.start();
    server.on("video-watch", (on) => out.watch.push(on));
    server.setState({ cameras: [{ index: 0, name: "OAK", oak: true, videoId: "OAK-A" }, { index: 1, name: "Webcam" }, { index: 2, name: "Webcam 2", videoId: "cam:two", videoOnDemand: true }] });
    out.before = { state: (await (await fetch(`http://127.0.0.1:${server.port}/api/state`, { headers: { "X-Key": KEY } })).json()).cameras, video: (await get("/api/video?i=0&after=0")).status };
    server.setVideo("OAK-A", { u: 1, key: false }, Buffer.from("lost")); // (before any keyframe: nothing to play from)
    const t0 = Date.now();
    for (let k = 0; k < 60; k++) server.setVideo("OAK-A", { u: t0 + k * 33, key: k % 30 === 0 }, Buffer.from(`p${k}`));
    out.state = (await (await fetch(`http://127.0.0.1:${server.port}/api/state`, { headers: { "X-Key": KEY } })).json()).cameras;
    let r = await get("/api/video?i=0&after=0");
    let list = records(r.body);
    out.start = { status: r.status, first: list[0] && list[0].kind, n: list.length, text: text(list).slice(0, 12) };
    const last = list[list.length - 1].seq;
    for (let k = 60; k < 62; k++) {
      server.setOverlay("OAK-A", { u: t0 + k * 33, w: 640, h: 360, hands: [{ lm: Array.from({ length: 21 }, () => [0.5, 0.5, 0]), label: "Left", gesture: "FIVE" }], objects: [{ label: "cat", score: 0.9, box: [0.1, 0.2, 0.3, 0.4], xyz: [1, 2, 3] }] });
      server.setVideo("OAK-A", { u: t0 + k * 33, key: false }, Buffer.from(`p${k}`));
    }
    list = records((await get(`/api/video?i=0&after=${last}`)).body);
    const ov = list.filter((x) => x.kind === 3).map((x) => JSON.parse(String(x.data)));
    out.next = { text: text(list), overlays: ov.length, hand: ov[0] && ov[0].hands[0].label, cat: ov[0] && ov[0].objects[0].label, xyz: ov[0] && "xyz" in ov[0].objects[0] };
    const seen = list[list.length - 1].seq;
    let at = Date.now();
    out.waited = { status: (await get(`/api/video?i=0&after=${seen}`)).status, ms: Date.now() - at };
    setTimeout(() => server.setVideo("OAK-A", { u: Date.now(), key: false }, Buffer.from("p62")), 100);
    at = Date.now();
    r = await get(`/api/video?i=0&after=${seen}`);
    out.came = { text: text(records(r.body)), ms: Date.now() - at };
    for (let k = 63; k < 123; k++) server.setVideo("OAK-A", { u: t0 + k * 33, key: k % 30 === 0 }, Buffer.from(`p${k}`));
    out.behind = text(records((await get(`/api/video?i=0&after=${seen + 1}`)).body)).split(",")[0];
    out.kept = String(server.videos.get("OAK-A").packets[0].data);
    out.refused = [(await get("/api/video?i=0&after=-1")).status, (await get("/api/video?i=1&after=0")).status];
    const wants = [];
    server.on("video-want", (list) => wants.push(list));
    setTimeout(() => {
      server.setVideo("cam:two", { u: Date.now(), key: true }, Buffer.from("w0"));
    }, 600);
    r = await get("/api/video?i=2&after=0");
    out.onDemand = { status: r.status, first: text(records(r.body)).split(",")[0], wanted: wants.flat() };
    server.videos.get("OAK-A").at = Date.now() - 4000; // (its camera stopped)
    out.stopped = { state: (await (await fetch(`http://127.0.0.1:${server.port}/api/state`, { headers: { "X-Key": KEY } })).json()).cameras[0].stream, video: (await get("/api/video?i=0&after=0")).status };
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    server.stop();
  }
  const st = out.state || [];
  check("Full screen as video, the computer's side: an OAK camera's own H.264 is offered in the state once it comes (its id never sent), a page starting gets the group since the last keyframe, then each picture after the last it had (waiting for the next, 204 if none comes) with the frames' hands and objects; one far behind skips to the last keyframe; only the last two groups are kept; a camera that stopped isn't offered",
    !out.error && out.before.video === 404 && !out.before.state[0].stream && !("videoId" in out.before.state[0]) && st[0] && st[0].stream === "h264" && !("videoId" in st[0]) && !st[1].stream &&
      // (a webcam whose video is made once asked for: offered, its ids kept; asked, it's wanted, and its first picture waited for)
      out.before.state[2].stream === "h264" && !("videoId" in out.before.state[2]) && !("videoOnDemand" in out.before.state[2]) && out.onDemand && out.onDemand.status === 200 && out.onDemand.first === "w0" && out.onDemand.wanted.includes("cam:two") &&
      out.start.status === 200 && out.start.first === 1 && out.start.n === 30 && out.start.text.startsWith("p30,p31") &&
      out.next.text === "p60,p61" && out.next.overlays === 2 && out.next.hand === "Left" && out.next.cat === "cat" && out.next.xyz === false &&
      out.waited.status === 204 && out.waited.ms >= 350 && out.came.text === "p62" && out.came.ms < 350 &&
      out.behind === "p120" && out.kept === "p90" && out.refused.join() === "404,404" && !out.stopped.state && out.stopped.video === 404 && out.watch.join() === "true,false",
    JSON.stringify(out));
}

// Full screen as video, the whole way: the simulated OAK camera makes real H.264 (the app's ffmpeg) as oak_bridge.py
// --h264 does; the state offers it; the page (WebCodecs: a secure page, 127.0.0.1 here) plays it full screen at its
// rate with the hands (and Show objects' objects) drawn over it, turned as the camera is; where it can't decode, the
// pictures as before.
async function checkRemoteVideo(js) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  let win = null, wasOn = true, base = "", key = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  const state = async () => (await fetch(base + "/api/state", { headers: { "X-Key": key } })).json();
  const A = "oak:SIMULATED-OAK-A";
  try {
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(500);
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      MultiCamera.setOakSettings("${A}", null);
      MultiCamera.setOakSettings("${A}", { detect: true, night: "off" }); // (objects too: the person and the cat)
      return { status: s, wasOn };
    })()`);
    wasOn = setup.wasOn;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    await post("scan");
    let st = null;
    for (let i = 0; i < 100 && !(st && st.available && st.available.at && !st.available.scanning); i++) {
      await sleep(200);
      st = await state();
    }
    for (const c of st.available.cameras) await post("pick", { pick: { id: c.id, use: c.id === A } });
    await post("mode", { mode: "freeform" });
    await post("cameras");
    for (let i = 0; i < 150; i++) {
      st = await state();
      if (st.running && (st.cameras || []).length === 1 && st.cameras[0].fps > 0 && st.cameras[0].stream) break;
      await sleep(200);
    }
    out.state = (st.cameras || []).map((c) => ({ stream: c.stream, videoId: "videoId" in c, oak: c.oak }));
    out.startedWith = await js(`MultiCamera._tiles().map((t) => t.oakWith ? JSON.parse(t.oakWith).h264 : null)`);
    win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { partition: "check-remote-video", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, full screen video");
    const PAGE = `
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      // (pixels exactly a colour drawn over the video: the hands' points #FF3355, their lines #00FF88, a person's box #fcc419)
      const count = (canvas, rgb) => {
        const d = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] === rgb[0] && d[i + 1] === rgb[1] && d[i + 2] === rgb[2]) n++;
        return n;
      };
      // (how varied the picture is: the test picture's colours, not one flat colour)
      const varied = (canvas) => {
        const d = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data, seen = new Set();
        for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i] >> 5) * 64 + (d[i + 1] >> 5) * 8 + (d[i + 2] >> 5));
        return seen.size;
      };
    `;
    out.play = await pjs(`(async () => {
      ${PAGE}
      const pic = await until(() => document.querySelector("#cam0 .pic img:not([hidden])") && document.querySelector("#cam0 .pic"));
      if (!pic) return { error: "no picture to tap" };
      pic.click();
      const canvas = $("fullVideo");
      const shown = await until(() => !canvas.hidden && canvas.width > 0 && canvas.width);
      await sleep(2500);
      const counts = JSON.parse(canvas.dataset.counts || "{}");
      await sleep(2000);
      const later = JSON.parse(canvas.dataset.counts || "{}");
      const each = Object.fromEntries(Object.keys(later).map((k) => [k, later[k] - (counts[k] || 0)])); // (in those 2 s)
      return { decoder: typeof VideoDecoder, shown: !!shown, img: !$("fullImg").hidden, w: canvas.width, h: canvas.height, rate: $("fullRate").textContent, each,
        points: count(canvas, [255, 51, 85]), lines: count(canvas, [0, 255, 136]), person: count(canvas, [252, 196, 25]), varied: varied(canvas) };
    })()`);
    out.cameraFps = ((await state()).cameras || [{}])[0].fps; // (the camera's own rate: its tile's)
    out.made = await js(`(() => { const t = MultiCamera._tiles()[0]; return t && t.status ? t.status.fps : null; })()`);
    // Turned a quarter: the video turns with it (taller than wide), the hands with it.
    await post("camera", { camera: { index: 0, rotation: 90 } });
    out.turned = await pjs(`(async () => {
      ${PAGE}
      const canvas = $("fullVideo");
      await until(() => canvas.width === 360 && canvas.height === 640, 8000);
      await sleep(500);
      return { w: canvas.width, h: canvas.height, points: count(canvas, [255, 51, 85]) };
    })()`);
    await post("camera", { camera: { index: 0, rotation: 0 } });
    // Hand tracking off for it: no hands drawn (the picture goes on).
    out.trackingOff = await js(`(() => { MultiCamera.setTracking("${A}", false); return true; })()`);
    let off = false;
    for (let i = 0; i < 80 && !off; i++) {
      const c = ((await state()).cameras || [])[0];
      off = !!c && c.tracking === false;
      if (!off) await sleep(100);
    }
    out.noHands = await pjs(`(async () => {
      ${PAGE}
      const canvas = $("fullVideo");
      // (its camera starts again without the hands: a moment of its pictures, then its video again)
      await sleep(4500);
      const back = await until(() => !canvas.hidden && $("fullImg").hidden, 10000);
      await sleep(1000);
      return { off: ${off}, back: !!back, points: count(canvas, [255, 51, 85]), varied: varied(canvas) };
    })()`);
    await js(`(() => { MultiCamera.setTracking("${A}", true); return true; })()`);
    // Where this device can't decode it (no WebCodecs): its pictures, as before.
    out.pictures = await pjs(`(async () => {
      ${PAGE}
      $("fullClose").click();
      await sleep(500);
      delete window.VideoDecoder;
      window.VideoDecoder = undefined;
      document.querySelector("#cam0 .pic").click();
      const img = $("fullImg");
      const ok = await until(() => !img.hidden && img.naturalWidth > 0 && img.src.startsWith("blob:"));
      await sleep(1500);
      return { img: !!ok, canvas: !$("fullVideo").hidden, rate: $("fullRate").textContent };
    })()`);
    // Picture-in-picture of that camera (from a tap: a browser asks for one; screen-modes.js): its pictures in a window of
    // their own over other apps, playing; the camera closed, that window goes too.
    await withLimit(win.webContents.executeJavaScript(`document.getElementById("fullPip").click(); true`, true), "picture-in-picture");
    out.pip = await pjs(`(async () => {
      ${PAGE}
      const v = await until(() => document.pictureInPictureElement, 6000);
      await sleep(800);
      const r = { button: !$("fullPip").hidden, tag: v && v.tagName, live: !!(v && v.srcObject && v.srcObject.getVideoTracks().some((t) => t.readyState === "live")),
        w: v ? v.videoWidth : 0, playing: !!(v && !v.paused) };
      $("fullClose").click();
      r.closed = !!(await until(() => !document.pictureInPictureElement, 4000));
      return r;
    })()`);
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    if (win) win.destroy();
    if (base) await post("close").catch(() => {});
    await js(`(async () => {
      MultiCamera.setOakSettings("${A}", null);
      MultiCamera.setTracking("${A}", true);
      if (!${wasOn} && (await desktop.remote.status()).on) document.getElementById("remoteToggle").click();
      return true;
    })()`).catch(() => {});
  }
  const p = out.play || {}, t = out.turned || {}, n = out.noHands || {}, pc = out.pictures || {}, pp = out.pip || {};
  check("A camera full screen in picture-in-picture: its pictures in a window of their own over other apps, playing; the camera closed, that window closes",
    !out.error && pp.button && pp.tag === "VIDEO" && pp.live && pp.w > 0 && pp.playing && pp.closed, JSON.stringify(pp));
  const fps = (txt) => Number((/(\d+) fps/.exec(txt || "") || [])[1] || 0);
  check("Full screen as video, the whole way: an OAK camera started with its own H.264 is offered as video (its id kept on the computer); the page plays it full screen (WebCodecs) at about the camera's rate, its hands and objects drawn over it, turned with the camera; with hand tracking off, no hands; where it can't decode, its pictures as before",
    !out.error && (out.state || [])[0] && out.state[0].stream === "h264" && !out.state[0].videoId && (out.startedWith || [])[0] === true &&
      p.decoder === "function" && p.shown && !p.img && p.w === 640 && p.h === 360 && fps(p.rate) >= 15 && p.points > 100 && p.lines > 100 && p.person > 50 && p.varied > 20 &&
      // (every picture that came shown, none left behind or too old, at about the camera's own rate)
      p.each && p.each.old === 0 && p.each.behind === 0 && p.each.shown >= p.each.decoded - 2 && p.each.shown >= 2 * 0.8 * Math.min(out.cameraFps || 30, 30) &&
      t.w === 360 && t.h === 640 && t.points > 100 && n.off && n.back && n.points === 0 && n.varied > 20 &&
      pc.img && !pc.canvas && fps(pc.rate) > 0,
    JSON.stringify(out));
}

// A webcam's full screen as video (its own switch under its ⚙, off to start): with it on, the state offers its video;
// a page playing it full screen has it made on this computer (WebCodecs' VideoEncoder in its tile) only then, at the
// camera's size, and once no page plays it, it stops being made. Where this computer can't make H.264, its
// pictures, and it isn't offered again.
async function checkRemoteWebcamVideo(js) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  let win = null, wasOn = true, base = "", key = "", web = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  const state = async () => (await fetch(base + "/api/state", { headers: { "X-Key": key } })).json();
  const making = () => js(`(() => { const f = document.querySelectorAll("#multiCamGrid iframe")[0]; return !!(f && f.contentWindow.Tile && f.contentWindow.Tile.video && f.contentWindow.Tile.video()); })()`);
  try {
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(500);
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      const encoder = typeof VideoEncoder === "function" ? await VideoEncoder.isConfigSupported({ codec: "avc1.42e01f", width: 640, height: 480, bitrate: 2500000, framerate: 30, latencyMode: "realtime", avc: { format: "annexb" } }).then((x) => x.supported, (e) => String(e)) : "none";
      return { status: s, wasOn, encoder };
    })()`);
    wasOn = setup.wasOn;
    out.encoder = setup.encoder;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    await post("scan");
    let st = null;
    for (let i = 0; i < 100 && !(st && st.available && st.available.at && !st.available.scanning); i++) {
      await sleep(200);
      st = await state();
    }
    const webcam = st.available.cameras.find((c) => c.present && !/^(oak|kinect|ps4):/.test(c.id));
    web = webcam ? webcam.id : "";
    out.listed = { webcam: webcam && webcam.video, oak: (st.available.cameras.find((c) => c.id.startsWith("oak:")) || {}).video };
    for (const c of st.available.cameras) await post("pick", { pick: { id: c.id, use: c.id === web } });
    out.refused = await (await post("pick", { pick: { id: "oak:SIMULATED-OAK-A", video: true } })).json(); // (an OAK camera's video is its own)
    out.switched = await (await post("pick", { pick: { id: web, video: true } })).json();
    out.listedOn = ((await state()).available.cameras.find((c) => c.id === web) || {}).video;
    await post("mode", { mode: "freeform" });
    await post("cameras");
    for (let i = 0; i < 150; i++) {
      st = await state();
      if (st.running && (st.cameras || []).length === 1 && st.cameras[0].fps > 0) break;
      await sleep(200);
    }
    out.offered = (st.cameras || []).map((c) => ({ stream: c.stream, ids: "videoId" in c || "videoOnDemand" in c }));
    await sleep(1500);
    out.before = await making(); // (nobody's playing it: not made)
    win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { partition: "check-webcam-video", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, a webcam's video");
    out.play = await pjs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      const pic = await until(() => document.querySelector("#cam0 .pic img:not([hidden])") && document.querySelector("#cam0 .pic"));
      if (!pic) return { error: "no picture to tap" };
      pic.click();
      const canvas = $("fullVideo");
      const shown = await until(() => !canvas.hidden && canvas.width > 0, 12000);
      await sleep(1500);
      const a = JSON.parse(canvas.dataset.counts || "{}");
      await sleep(2000);
      const b = JSON.parse(canvas.dataset.counts || "{}");
      return { shown: !!shown, img: !$("fullImg").hidden, w: canvas.width, h: canvas.height, rate: $("fullRate").textContent, shownIn2s: (b.shown || 0) - (a.shown || 0) };
    })()`);
    out.during = await making();
    out.tile = await js(`(() => { const t = MultiCamera._tiles()[0]; const f = document.querySelectorAll("#multiCamGrid iframe")[0]; const v = f && f.contentDocument.getElementById("video"); return { fps: t && t.status ? t.status.fps : null, w: v && v.videoWidth, h: v && v.videoHeight }; })()`);
    // Its hands as its video carries them: in its own picture's terms, wherever the tracker found them (on its picture
    // turned a quarter clockwise, then also in the middle square of it, with Square crop): a point found at (0.2, 0.3).
    const raw = () => js(`(() => { const f = document.querySelectorAll("#multiCamGrid iframe")[0]; return f.contentWindow.Tile._rawHands([{ handedness: "Left", imageLandmarks: [{ x: 0.2, y: 0.3 }] }])[0]; })()`);
    out.mapped = { plain: await raw() };
    await post("camera", { camera: { index: 0, rotation: 90 } });
    for (let i = 0; i < 40 && (await js(`document.querySelectorAll("#multiCamGrid iframe")[0].contentWindow.HandTracker.getRotation()`)) !== 90; i++) await sleep(100);
    out.mapped.turned = await raw();
    await js(`(() => { document.querySelectorAll("#multiCamGrid iframe")[0].contentWindow.HandTracker.setSquareCrop(true); return true; })()`);
    out.mapped.cropped = await raw();
    await js(`(() => { document.querySelectorAll("#multiCamGrid iframe")[0].contentWindow.HandTracker.setSquareCrop(false); return true; })()`);
    await post("camera", { camera: { index: 0, rotation: 0 } });
    await pjs(`(() => { document.getElementById("fullClose").click(); return true; })()`);
    for (let i = 0; i < 60 && (await making()); i++) await sleep(200);
    out.after = await making(); // (no page plays it: no longer made)
    await post("pick", { pick: { id: web, video: false } });
    out.offAgain = ((await state()).cameras || []).map((c) => c.stream || null);
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    if (win) win.destroy();
    if (base) {
      if (web) await post("pick", { pick: { id: web, video: false } }).catch(() => {});
      await post("close").catch(() => {});
    }
    await js(`(async () => {
      if (!${wasOn} && (await desktop.remote.status()).on) document.getElementById("remoteToggle").click();
      return true;
    })()`).catch(() => {});
  }
  const p = out.play || {}, tile = out.tile || {};
  const fps = (txt) => Number((/(\d+) fps/.exec(txt || "") || [])[1] || 0);
  const near = (h, [x, y]) => !!h && Array.isArray(h.lm) && h.lm.length === 1 && Math.abs(h.lm[0][0] - x) < 0.002 && Math.abs(h.lm[0][1] - y) < 0.002;
  out.mapped = out.mapped || {};
  if (out.encoder === true) {
    check("A webcam's full screen as video: its own switch (off to start; not an OAK camera's, whose video is its own); on, its video is offered, made on this computer only while a page plays it full screen (its picture's size, about its rate), and no longer once none does; off, not offered",
      !out.error && out.listed.webcam === false && out.listed.oak === undefined && out.refused && out.refused.ok === false && out.switched && out.switched.ok === true && out.listedOn === true &&
        out.offered[0] && out.offered[0].stream === "h264" && !out.offered[0].ids && out.before === false &&
        p.shown && !p.img && p.w === (tile.w & ~1) && p.h === (tile.h & ~1) && p.shownIn2s >= 2 * 0.6 * Math.min(tile.fps || 30, 30) && fps(p.rate) > 0 &&
        out.during === true && out.after === false && (out.offAgain || []).every((x) => x === null) &&
        // (turned a quarter: (0.2, 0.3) is (0.3, 0.8) of its own picture; in the middle 720 of its 1280: x (280 + 0.3 * 720) / 1280)
        near(out.mapped.plain, [0.2, 0.3]) && near(out.mapped.turned, [0.3, 0.8]) && near(out.mapped.cropped, [(280 + 0.3 * 720) / 1280, 0.8]) && out.mapped.plain.label === "Left",
      JSON.stringify(out));
  } else {
    // (This computer can't make H.264 with WebCodecs: the switch's still there, and full screen shows its pictures.)
    check("A webcam's full screen as video, where this computer can't make H.264: its switch on, full screen shows its pictures as before",
      !out.error && out.listedOn === true && p.img && fps(p.rate) > 0, JSON.stringify(out));
  }
}

// A webcam's own settings on remote recording's page (every USB camera's, 2026-11-30): under its ⚙ there (not an OAK
// camera's, which has its own), sent to the computer (which refuses anything else) and remembered for it; it starts with
// them; changed as it runs (Night vision there and then; Picture size starts it again, as the page says).
async function checkRemoteWebcamSettings(js) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  let win = null, wasOn = true, base = "", key = "", web = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  const state = async () => (await fetch(base + "/api/state", { headers: { "X-Key": key } })).json();
  const camOf = (st, id) => ((st.available && st.available.cameras) || []).find((c) => c.id === id);
  const tile = () => js(`(() => { const f = document.querySelector("#multiCamGrid iframe"); let filter = null; try { filter = f.contentWindow.HandTracker.getPictureFilter(); } catch {} const t = MultiCamera._tiles()[0];
    return { src: f ? f.src : "", filter, fps: t && t.status ? t.status.fps : 0 }; })()`);
  try {
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(500);
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      return { status: s, wasOn };
    })()`);
    wasOn = setup.wasOn;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    await post("scan");
    let st = null;
    for (let i = 0; i < 100 && !(st && st.available && st.available.at && !st.available.scanning); i++) {
      await sleep(200);
      st = await state();
    }
    const webcam = st.available.cameras.find((c) => c.present && !/^(oak|kinect|ps4):/.test(c.id));
    web = webcam ? webcam.id : "";
    await js(`(() => { MultiCamera.setWebcamSettings(${JSON.stringify(web)}, null); return true; })()`); // (from scratch)
    for (const c of st.available.cameras) await post("pick", { pick: { id: c.id, use: c.id === web } });
    await post("mode", { mode: "freeform" });
    st = await state();
    out.listed = { webcam: (camOf(st, web) || {}).webcam, oak: (st.available.cameras.find((c) => c.id.startsWith("oak:")) || {}).webcam };
    // The computer refuses anything else.
    out.refused = [
      (await post("webcam", { webcam: { id: web, options: { size: "999x999" } } })).status,
      (await post("webcam", { webcam: { id: "oak:SIMULATED-OAK-A", options: { picture: "mono" } } })).status,
      (await post("webcam", { webcam: { id: web, options: { hands: 3, night: "sideways", controls: { brightness: "bright" } } } })).status,
      (await post("webcam", { webcam: { id: web } })).status,
    ];

    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-webcam-settings", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, a webcam's settings");
    const PAGE = `
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const ID = ${JSON.stringify(web)};
      const gear = () => document.querySelector('[data-oakopen="' + CSS.escape(ID) + '"]');
      const block = () => document.getElementById("oakset-" + ID.replace(/[^A-Za-z0-9_-]/g, "_")); // (remote-client.js's setId)
      const pick = (k) => block() && block().querySelector('[data-camset="' + k + '"]');
      const open = async () => { if (!block()) { gear().focus(); gear().click(); } return !!(await until(() => pick("night"))); };
      const choose = async (k, v) => { const el = await until(() => pick(k) && !pick(k).disabled && pick(k)); el.value = String(v); el.dispatchEvent(new Event("change", { bubbles: true })); await sleep(600); };
      const flip = async (k) => { const el = await until(() => pick(k) && !pick(k).disabled && pick(k)); el.click(); await sleep(600); };
    `;
    // Set on the page with the camera off.
    out.page = await pjs(`(async () => {
      ${PAGE}
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      await until(() => /Remote Recording on/.test($("title").textContent) && gear());
      if ($("camBody").hidden) $("camsShow").click();
      const out = { opened: await open() };
      out.rows = out.opened ? [...block().querySelectorAll("[data-camset]")].map((e) => e.dataset.camset) : [];
      out.note = out.opened && block().textContent.includes("Its own controls show here while it runs.");
      await choose("picture", "mono");
      await choose("night", "on");
      await choose("hands", 1);
      await flip("detect");
      out.message = $("message").textContent;
      return out;
    })()`);
    for (let i = 0; i < 30; i++) {
      st = await state();
      const o = (camOf(st, web) || {}).webcam || {};
      if (o.picture === "mono" && o.night === "on" && o.hands === 1 && o.detect === true) break;
      await sleep(200);
    }
    out.set = (camOf(st, web) || {}).webcam;
    // Started: with them.
    await post("cameras");
    let t = null;
    for (let i = 0; i < 150; i++) {
      t = await tile();
      if (t.fps > 0 && /brightness/.test(t.filter || "")) break;
      await sleep(200);
    }
    out.started = t;
    // Changed as it runs: Night vision there and then (not started again), Picture size starting it again.
    out.running = await pjs(`(async () => {
      ${PAGE}
      await open();
      await choose("night", "off");
      return { message: $("message").textContent };
    })()`);
    for (let i = 0; i < 30 && (t = await tile()).filter !== "grayscale(1)"; i++) await sleep(200);
    out.nightOff = t;
    out.running.size = (await pjs(`(async () => {
      ${PAGE}
      await open();
      await choose("size", "640x480");
      return { message: $("message").textContent };
    })()`)).message;
    for (let i = 0; i < 150; i++) {
      t = await tile();
      if (/[?&]size=640x480/.test(t.src) && t.fps > 0 && t.filter === "grayscale(1)") break;
      await sleep(200);
    }
    out.restarted = t;
    out.kept = (camOf(await state(), web) || {}).webcam;
    // Its zoom set on the page (the rig's cameras' zoom): what it tracks and shows, as the page says.
    await pjs(`(async () => {
      ${PAGE}
      await open();
      await choose("zoom", 200);
      return true;
    })()`);
    for (let i = 0; i < 40 && out.zoomed !== 2; i++) {
      out.zoomed = await js(`(() => { try { return document.querySelector("#multiCamGrid iframe").contentWindow.HandTracker.getCamera().zoom; } catch { return null; } })()`);
      if (out.zoomed !== 2) await sleep(200);
    }
    await pjs(`(async () => { ${PAGE} await open(); await choose("zoom", 100); return true; })()`);
    // What you see on the page: a box Ctrl+scrolled (a tap there still opens it full screen), and full screen scrolled
    // (a tap there goes back only once it isn't zoomed).
    out.view = await pjs(`(async () => {
      ${PAGE}
      const pic = await until(() => document.querySelector("#cam0 .pic img:not([hidden])") && document.querySelector("#cam0 .pic"));
      if (!pic) return { error: "no picture" };
      const img = pic.querySelector("img"), b = pic.getBoundingClientRect();
      pic.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true, cancelable: true }));
      await sleep(50);
      const out = { box: img.style.transform };
      pic.querySelector(".view-zoom-chip").click();
      out.boxBack = img.style.transform;
      img.click();
      out.full = !!(await until(() => !$("full").hidden, 3000));
      const fb = $("full").getBoundingClientRect();
      $("fullImg").dispatchEvent(new WheelEvent("wheel", { deltaY: -200, clientX: fb.left + fb.width / 2, clientY: fb.top + fb.height / 2, bubbles: true, cancelable: true }));
      await sleep(50);
      out.fullZoom = $("fullBox").style.transform;
      $("fullImg").click();
      await sleep(100);
      out.stillOpen = !$("full").hidden;
      $("full").querySelector(".view-zoom-chip").click();
      $("fullImg").click();
      await sleep(100);
      out.closed = $("full").hidden;
      return out;
    })()`);
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    if (win) win.destroy();
    if (base) await post("close").catch(() => {});
    await js(`(async () => {
      if (${JSON.stringify(web)}) MultiCamera.setWebcamSettings(${JSON.stringify(web)}, null);
      if (!${wasOn} && (await desktop.remote.status()).on) document.getElementById("remoteToggle").click();
      return true;
    })()`).catch(() => {});
  }
  const l = out.listed || {}, w0 = l.webcam || {}, page = out.page || {}, set = out.set || {}, s0 = out.started || {}, run = out.running || {}, off = out.nightOff || {}, re = out.restarted || {};
  check("Remote recording's page: a webcam's own settings under its ⚙ (an OAK camera has its own), the computer refusing anything else; set there, they're kept for it and it starts with them",
    !out.error && !!web && w0.size === "auto" && w0.night === "off" && w0.picture === "color" && w0.running === false && l.oak === undefined &&
      (out.refused || []).length === 4 && out.refused.every((s) => s === 400) && page.opened && (page.rows || []).join() === "model,hands,size,fps,zoom,picture,rotation,mirror,night,detect,showObjects" &&
      page.note && /starts with these/.test(page.message || "") && set.picture === "mono" && set.night === "on" && set.hands === 1 && set.detect === true &&
      /[?&]hands=1/.test(s0.src || "") && /[?&]picture=mono/.test(s0.src || "") && /[?&]night=on/.test(s0.src || "") && /^grayscale\(1\) brightness/.test(s0.filter || "") && s0.fps > 0,
    JSON.stringify(out));
  const pv = out.view || {};
  check("Remote recording's page: a rig's webcam zoomed from its ⚙ (what it tracks and shows); what you see zoomed on the page, a box by Ctrl+scrolling and full screen by scrolling, a tap going back only once it isn't zoomed",
    out.zoomed === 2 && /scale/.test(pv.box || "") && pv.boxBack === "" && pv.full && /scale/.test(pv.fullZoom || "") && pv.stillOpen && pv.closed, JSON.stringify({ zoomed: out.zoomed, view: pv }));
  check("Remote recording's page: a webcam's settings changed as it runs, Night vision there and then (not started again), its Picture size starting it again as the page says; kept for it",
    off.filter === "grayscale(1)" && off.src === s0.src && /done/.test(run.message || "") && /starts again/.test(run.size || "") &&
      /[?&]size=640x480/.test(re.src || "") && re.fps > 0 && re.filter === "grayscale(1)" && out.kept && out.kept.size === "640x480" && out.kept.night === "off" && out.kept.running === true,
    JSON.stringify({ running: run, nightOff: off, restarted: re, kept: out.kept }));
}

async function checkRemoteRecording(js) {
  const out = {};
  const setup = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // The cameras are picked once in Several cameras (the two simulated OAK cameras, and a third
    // that's since been unplugged), then closed.
    const opening = MultiCamera.openPicker();
    for (let i = 0; i < 50 && !document.querySelector('#multiCamPicks input[value^="oak:"]'); i++) await sleep(100);
    await opening;
    const ticked = [...document.querySelectorAll("#multiCamPicks input:checked")].map((b) => b.value);
    const gone = document.createElement("input");
    gone.type = "checkbox";
    gone.value = "oak:SIMULATED-OAK-UNPLUGGED";
    document.getElementById("multiCamPicks").appendChild(gone);
    document.querySelectorAll("#multiCamPicks input").forEach((b) => (b.checked = b.value.startsWith("oak:")));
    document.getElementById("multiCamPicks").dispatchEvent(new Event("change", { bubbles: true }));
    document.getElementById("multiCamStart").click();
    for (let i = 0; i < 100 && !(MultiCamera.isActive() && MultiCamera.remoteState().cameras.every((c) => c.fps > 0)); i++) await sleep(100);
    MultiCamera.close();
    await sleep(500);
    document.getElementById("remoteToggle").click();
    let s = null;
    for (let i = 0; i < 50 && !(s && s.on); i++) { await sleep(100); s = await desktop.remote.status(); }
    return { status: s, card: !document.getElementById("remotePair").hidden, running: MultiCamera.isActive(), ticked };
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  out.setup = { on: setup.status && setup.status.on, card: setup.card, runningBefore: setup.running, error: setup.error, ticked: setup.ticked };
  const keyed = setup.status && (setup.status.urls || []).find((u) => u.keyed);
  const key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
  const base = setup.status && setup.status.port ? `http://127.0.0.1:${setup.status.port}` : "";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const get = (p, k = key) => fetch(base + p, { headers: { "X-Key": k } });
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  const grid = () => js(`(() => ({
    orders: [...document.querySelectorAll("#multiCamGrid .multi-cam-tile")].map((el) => el.style.order),
    missing: document.getElementById("multiCamMissing").textContent,
    one: document.getElementById("multiCamGrid").classList.contains("one"),
    shapes: [...document.querySelectorAll("#multiCamGrid iframe")].map((f) => { const c = f.contentDocument.getElementById("stage"); return c.width > c.height ? "wide" : "tall"; }),
  }))()`);
  const state = async () => (await get("/api/state")).json();
  try {
    // The page and its script (nothing inline), as the apps show it too.
    const pageRes = await fetch(base + "/");
    out.page = (await pageRes.text()).includes('src="remote-client.js"') && /script-src 'self'/.test(pageRes.headers.get("content-security-policy") || "");
    const scriptRes = await fetch(base + "/remote-client.js");
    out.script = scriptRes.status === 200 && /javascript/.test(scriptRes.headers.get("content-type") || "") && (await scriptRes.text()).includes("rigRequest");
    out.noKey = (await get("/api/state", "")).status;
    out.wrongKey = (await get("/api/state", key.slice(0, -2) + "xx")).status;
    // A command only from the page itself: JSON, from its own address (not another website's form).
    const sneak = (headers) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, ...headers }, body: '{"action":"record"}' }).then((r) => r.status);
    out.textPlain = await sneak({ "Content-Type": "text/plain" });
    out.otherSite = await sneak({ "Content-Type": "application/json", Origin: "http://evil.example" });
    // The cameras it can start, before they do: both OAK cameras and the test webcam, and the
    // one picked in Several cameras that isn't plugged in any more.
    out.scan = (await (await post("scan")).json()).ok;
    let a = null;
    for (let i = 0; i < 100 && !(a && a.at && !a.scanning); i++) {
      await sleep(200);
      a = (await state()).available;
    }
    const before = await state();
    out.before = { running: before.running, mode: before.mode };
    out.available = a.cameras.map((c) => ({ id: c.id.startsWith("oak:") ? c.id : "webcam", present: c.present, use: c.use, role: c.role }));
    // The unplugged one can be unticked on the page, and is then off the list.
    const unplugged = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-remote-unplugged", backgroundThrottling: false } });
    try {
      await unplugged.loadURL(`${base}/#k=${key}`);
      out.untick = await withLimit(unplugged.webContents.executeJavaScript(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        const box = () => document.querySelector('#camRows input[data-id="oak:SIMULATED-OAK-UNPLUGGED"]');
        for (let i = 0; i < 150 && !box(); i++) await sleep(100);
        if (!box()) return { found: false };
        for (let i = 0; i < 100 && box().disabled; i++) await sleep(100); // (while the page's own scan is sent)
        if (document.getElementById("camBody").hidden) document.getElementById("camsShow").click(); // (the list folded away, as at first)
        const out = { found: true, ticked: box().checked, enabled: !box().disabled, seen: box().getClientRects().length > 0 };
        box().click();
        for (let i = 0; i < 50 && box(); i++) await sleep(100);
        out.gone = !box();
        return out;
      })()`), "the remote page, an unplugged camera");
    } finally {
      unplugged.destroy();
    }
    for (let i = 0; i < 100 && (await state()).available.scanning; i++) await sleep(200); // (the page looked again)
    out.untickListed = (await state()).available.cameras.some((c) => c.id === "oak:SIMULATED-OAK-UNPLUGGED");
    // Any camera can be picked: the webcam gets a free role (a wrist's), is given the other wrist, then left out again.
    const webcam = a.cameras.find((c) => !c.id.startsWith("oak:"));
    out.pickWebcam = (await (await post("pick", { pick: { id: webcam.id, use: true } })).json()).ok;
    const withWebcam = (await state()).available.cameras.find((c) => c.id === webcam.id);
    const otherWrist = withWebcam.role === "wrist_left" ? "wrist_right" : "wrist_left";
    await post("pick", { pick: { id: webcam.id, role: otherWrist } });
    out.webcam = { use: withWebcam.use, role: withWebcam.role, asked: otherWrist, given: (await state()).available.cameras.find((c) => c.id === webcam.id).role };
    await post("pick", { pick: { id: webcam.id, use: false } });
    out.webcamOut = !(await state()).available.cameras.find((c) => c.id === webcam.id).use;
    // Ego needs all four roles (only head and chest are picked): neither Start cameras nor
    // Start recording go. The take details are optional, so it's the mode that says what's
    // missing (with the page's hidden switch on, the details come first). Stereo needs only a head camera.
    await post("mode", { mode: "ego" });
    const ego = await state();
    out.ego = { mode: ego.mode, need: ego.requirement, required: ego.detailsRequired, start: await (await post("cameras")).json() };
    out.egoRecord = await (await post("record")).json();
    out.optional = await (await post("settings", { settings: { detailsRequired: false } })).json();
    out.optionalState = (await state()).detailsRequired;
    // Each camera's video quality: set from the page, kept and shown; a made-up one refused.
    out.quality = await (await post("settings", { settings: { videoQuality: "high" } })).json();
    out.qualityState = [(await state()).videoQuality, await js(`JSON.parse(localStorage.getItem("hand-tracker:prefs") || "{}").remoteVideoQuality`)];
    out.qualityBad = (await post("settings", { settings: { videoQuality: "ultra" } })).status;
    await post("settings", { settings: { videoQuality: "standard" } });
    // A photo from each camera as a take starts: on by default, switched off and on from the page.
    out.photoDefault = (await state()).photo;
    out.photoOff = await (await post("settings", { settings: { photo: false } })).json();
    out.photoOffState = [(await state()).photo, await js(`JSON.parse(localStorage.getItem("hand-tracker:prefs") || "{}").remotePhoto`)];
    // The high-use notifications: each off until turned on, one at a time; then off again.
    out.alertsBefore = (await state()).alerts;
    out.alertCpu = await (await post("settings", { settings: { alerts: { cpu: true } } })).json();
    out.alertsAfter = (await state()).alerts;
    out.alertCpuOff = await (await post("settings", { settings: { alerts: { cpu: false } } })).json();
    out.alertNet = await (await post("settings", { settings: { alerts: { net: true } } })).json();
    out.alertsNet = (await state()).alerts;
    await post("settings", { settings: { alerts: { net: false } } });
    await post("settings", { settings: { photo: true } });
    // The battery reminder from the page: its hours and On/Off reach the app (they were refused as
    // "Which setting?"), and its own Reset leaves the time on alone.
    const prefOf = (k) => js(`JSON.parse(localStorage.getItem("hand-tracker:prefs") || "{}").${k}`);
    for (let i = 0; i < 200 && !(await prefOf("remoteReminderTime")); i++) await sleep(100); // (counted from the computer's first answer to how long it has been on)
    out.hours = await (await post("settings", { settings: { batteryHours: 6 } })).json();
    out.reminderOn = await (await post("settings", { settings: { batteryReminder: true, batteryHours: 6 } })).json();
    out.reminderState = [await prefOf("remoteBatteryHours"), await prefOf("remoteBatteryReminder")];
    const onTimeBefore = JSON.stringify(await prefOf("remoteOnTime"));
    out.reminderReset = await (await post("settings", { settings: { resetReminder: true } })).json();
    out.onTimeKept = JSON.stringify(await prefOf("remoteOnTime")) === onTimeBefore;
    // The time on's Reset (a new battery) resets the reminder's count too.
    const reminderBefore = JSON.stringify(await prefOf("remoteReminderTime"));
    out.onTimeReset = await (await post("settings", { settings: { resetOnTime: true } })).json();
    out.reminderToo = JSON.stringify(await prefOf("remoteReminderTime")) !== reminderBefore;
    out.minutes = await (await post("settings", { settings: { batteryHours: 1 + 25 / 60 } })).json();
    out.hoursBad = (await post("settings", { settings: { batteryHours: 100 } })).status;
    await post("settings", { settings: { batteryReminder: false, batteryHours: 4 } });
    out.egoRecordOptional = await (await post("record")).json();
    await post("settings", { settings: { detailsRequired: true } });
    await post("mode", { mode: "stereo" });
    const stereo = await state();
    out.stereo = { mode: stereo.mode, need: stereo.requirement, running: stereo.running };
    // Recording needs all three take details (nothing starts without them), then starts.
    out.refused = await (await post("record", { details: { contributor: "Sam Smith", location: " ", task: "" } })).json();
    await sleep(300);
    const refusedState = await state();
    out.refusedStarted = refusedState.running || refusedState.recording || !!refusedState.pending;
    out.details = await (await post("details", { details: { contributor: "Sam Smith", location: "Lab 2", task: "Pick up cup" } })).json();
    out.detailsKept = (await state()).details;
    // The OAK cameras' motion sensors (off until turned on in each one's settings) and separate motion sensors
    // (off until turned on): a separate sensor sent while they're off is refused.
    out.sensorsOffPost = (await fetch(base + "/api/imu?name=too-soon", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: "[[0,0,1,0,0,0]]" })).status;
    out.imuOn = [];
    for (const id of ["oak:SIMULATED-OAK-A", "oak:SIMULATED-OAK-B"]) out.imuOn.push((await (await post("oak", { oak: { id, options: { imu: true } } })).json()).ok);
    out.sensorsOn = (await (await post("settings", { settings: { sensors: true } })).json()).ok && (await state()).sensorsOn;
    out.record = await (await post("record")).json();
    let s = null;
    for (let i = 0; i < 150 && !(s && s.recording); i++) {
      await sleep(200);
      s = await state();
    }
    out.recording = { recording: s.recording, cameras: s.cameras.map((c) => ({ fps: c.fps, hands: c.hands.length, error: c.error, role: c.roleId, mirror: c.mirror, rotation: c.rotation })) };
    out.gridBefore = await grid();
    // The cameras' card is where the main view was (which is hidden meanwhile).
    out.inPlace = await js(`(() => { const card = document.getElementById("multiCamCard"), wrap = document.getElementById("wrap"); return { inPlace: card.classList.contains("in-place"), beforeView: card.nextElementSibling === wrap, viewShown: getComputedStyle(wrap).display !== "none" }; })()`);
    // The first camera to the right wrist's block; the second turned and flipped.
    // Each OAK camera's posture from its motion sensor (imu-body.js), on the page, and Upright now.
    out.body = s.cameras.map((c) => (c.body ? c.body.text : null));
    out.upright = await (await post("upright")).json();
    // A separate motion sensor (electron/imu-in.js): one sending JSON to the page's POST /api/imu (as this phone's
    // own would), and a board sending lines of numbers in g and degrees a second over the network (UDP).
    const now0 = Date.now();
    const rowsJson = Array.from({ length: 150 }, (_, k) => ({ t: now0 - 3000 + k * 20, ax: 0.2, ay: 9.7, az: 0.4, gx: 0, gy: 0.02, gz: 0 }));
    out.imuPost = (await fetch(base + "/api/imu?name=check-phone", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(rowsJson) })).status;
    const udp = require("dgram").createSocket("udp4");
    for (let k = 0; k < 6; k++) {
      const lines = Array.from({ length: 25 }, (_, i) => `${k * 500 + i * 20},0.01,0.99,0.02,0.5,-1,20`).join("\n");
      await new Promise((r) => udp.send(lines, 47830, "127.0.0.1", () => r()));
    }
    udp.close();
    await sleep(600);
    out.sensors = ((await state()).sensors || []).map((x) => ({ name: x.name, role: x.role, text: x.text, knowsForward: x.knowsForward }));
    out.moved = await (await post("camera", { camera: { index: 0, role: "wrist_right" } })).json();
    out.turned = await (await post("camera", { camera: { index: 1, rotation: 90, mirror: false } })).json();
    await sleep(600);
    const changed = await state();
    out.changed = changed.cameras.map((c) => ({ role: c.roleId, rotation: c.rotation, mirror: c.mirror }));
    out.gridAfter = await grid();
    out.badCamera = (await post("camera", { camera: { index: 7 } })).status;
    // Back as they were (so the take's hands are Head and Chest). The details can't be changed
    // while it records (the previews go on).
    await post("camera", { camera: { index: 0, role: "head" } });
    await post("camera", { camera: { index: 1, rotation: 0, mirror: true } });
    out.changedDetails = await (await post("details", { details: { contributor: "Sam Smith", location: "Lab 3", task: "" } })).json();
    const whileRecording = await state();
    out.lockedDetails = { locked: whileRecording.detailsLocked, details: whileRecording.details };
    let pic = null;
    for (let i = 0; i < 40 && !(pic && pic.status === 200); i++) {
      pic = await get("/api/preview?i=1");
      if (pic.status !== 200) await sleep(150);
    }
    const bytes = Buffer.from(await pic.arrayBuffer());
    out.preview = { status: pic.status, type: pic.headers.get("content-type"), jpeg: bytes[0] === 0xff && bytes[1] === 0xd8, kb: Math.round(bytes.length / 1024) };
    // One camera full screen: bigger, and more often (each request waits for its next picture).
    const jpegSize = (b) => {
      for (let k = 2; k < b.length - 9; ) {
        if (b[k] !== 0xff) { k++; continue; }
        if (b[k + 1] >= 0xc0 && b[k + 1] <= 0xc3) return { w: b.readUInt16BE(k + 7), h: b.readUInt16BE(k + 5) };
        k += 2 + b.readUInt16BE(k + 2);
      }
      return null;
    };
    const fulls = [];
    const fullFrom = Date.now();
    for (let n = 0; n < 15; n++) {
      const r = await get("/api/preview?i=1&full=1");
      if (r.status === 200) fulls.push(Buffer.from(await r.arrayBuffer()));
    }
    out.full = { frames: fulls.length, small: jpegSize(bytes), size: fulls.length ? jpegSize(fulls[fulls.length - 1]) : null, fps: Math.round((fulls.length * 1000) / (Date.now() - fullFrom)) };
    // Numbered: four requests on their way at once (as the page asks, each &after= the last one
    // asked for) get a different picture each, none twice.
    const seqs = [];
    let ask = 0;
    const until = Date.now() + 2000;
    const asking = async () => {
      while (Date.now() < until) {
        const r = await get(`/api/preview?i=1&full=1&after=${ask++}`);
        const m = /^image\/jpeg; seq=(\d+)$/.exec(r.headers.get("content-type") || "");
        await r.arrayBuffer();
        if (r.status === 200 && m) {
          seqs.push(Number(m[1]));
          ask = Math.max(ask, Number(m[1]));
        }
      }
    };
    // (The other three once the first has its number, as the page does.)
    const first = asking();
    for (let i = 0; i < 100 && !seqs.length; i++) await sleep(10);
    await Promise.all([first, asking(), asking(), asking()]);
    out.numbered = { got: seqs.length, distinct: new Set(seqs).size, fps: Math.round(seqs.length / 2) };
    await sleep(1500);
    // Restart the app while recording: the take is saved first (simulated here: only noted).
    out.restartRecording = await (await post("restartApp")).json();
    out.stop = await (await post("stop")).json();
    await post("settings", { settings: { detailsRequired: false } }); // (as it was: optional)
    const after = await state();
    out.take = after.lastTake;
    // Its videos with their labels as a layer of their own (2026-11-26), made in the background
    // (electron/label-layers.js): <take>-video-<role>.mkv, the clean picture with the labels as tracks, and
    // "… (labels).mp4" with them drawn in; its JSON lists the .mkv once they're made.
    const rdir = process.env.HAND_TRACKER_REMOTE_DIR;
    const madeAll = () => { const n = fs.readdirSync(rdir); return n.filter((x) => /-video-[a-z-]+\.mkv$/.test(x)).length >= 2 && n.filter((x) => /-video-[a-z-]+ \(labels\)\.mp4$/.test(x)).length >= 2; };
    for (let i = 0; i < 480 && !madeAll(); i++) await sleep(250);
    const file = after.lastTake && after.lastTake.ok ? path.join(process.env.HAND_TRACKER_REMOTE_DIR, after.lastTake.files[0]) : null;
    const saved = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    out.savedHands = saved ? saved.hands.map((h) => h.handedness) : null;
    out.metadata = saved ? saved.metadata : null;
    out.takeBody = saved && Array.isArray(saved.body) ? saved.body.map((m) => ({ camera: m.camera, rows: m.samples.length, columns: m.columns.length, level: !!m.samples.some((r) => Number.isFinite(r[10])) })) : null;
    out.takeImuCal = saved && Array.isArray(saved.imu) ? saved.imu.map((m) => !!m.imu_to_camera) : null;
    // Each camera's video listed in it, with when it started on the take's clock (the converter's grid video).
    out.videosListed = saved && Array.isArray(saved.videos)
      ? saved.videos.map((v) => `${v.role}/${v.camera}/${Number.isFinite(v.start_s) && Math.abs(v.start_s) < 5}/${fs.existsSync(path.join(process.env.HAND_TRACKER_REMOTE_DIR, v.file))}`).sort() : null;
    // Each camera's role as the take started, its serial and its USB port (simulated here: 1-1.1, 1-1.2…).
    out.devices = saved && Array.isArray(saved.camera_devices) ? saved.camera_devices.map((d) => `${d.role}/${d.kind}/${d.serial}/${d.usb_port}/${d.usb_id}`).sort() : null;
    // Each camera's video, saved beside the take (named after the role it started with): its labelled copy, and its
    // .mkv: the picture copied as recorded, the labels as tracks (All labels first), and a picture without them.
    const takeBase = after.lastTake && after.lastTake.ok ? after.lastTake.files[0].replace(/\.json$/, "") : "?";
    const ofTake = (re) => fs.readdirSync(rdir).filter((f) => f.startsWith(`${takeBase}-video-`) && re.test(f));
    out.layers = [];
    for (const f of ofTake(/\.mkv$/)) {
      const s = await LabelLayers.streamsOf(path.join(rdir, f));
      // (how much of a frame the labels change: the labelled copy against the clean picture, a second in)
      // (at a few moments: the hands aren't in every camera's picture all the time)
      const grey = (p, at) => spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", p, "-frames:v", "1", "-vf", "scale=160:90,format=gray", "-f", "rawvideo", "-"]).stdout;
      let drawn = 0;
      for (const at of [0.5, 1, 2, 3]) {
        const a = grey(path.join(rdir, f), at), b = grey(path.join(rdir, f.replace(/\.mkv$/, " (labels).mp4")), at);
        let changed = 0;
        for (let i = 0; i < Math.min(a.length, b.length); i++) if (Math.abs(a[i] - b[i]) > 40) changed++;
        if (a.length) drawn = Math.max(drawn, Math.round((changed / a.length) * 1e4) / 1e4);
      }
      out.layers.push({ f: f.replace(/^.*(-video-[a-z-]+\.mkv)$/, "$1"), video: (s.find((x) => x.kind === "Video") || {}).codec, tracks: s.filter((x) => x.kind === "Subtitle").map((x) => x.title), drawn });
    }
    out.videos = ofTake(/ \(labels\)\.mp4$/).map((f) => {
      const full = path.join(process.env.HAND_TRACKER_REMOTE_DIR, f);
      const b = fs.readFileSync(full);
      // Its frames a second, from ffmpeg decoding it: more than the 15 these videos used to be capped at.
      const run = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-i", full, "-map", "0:v", "-f", "null", "-"], { encoding: "utf8" });
      const last = String(run.stderr).split(/[\r\n]+/).filter((l) => /^frame=/.test(l)).pop() || "";
      const frames = Number((last.match(/frame=\s*(\d+)/) || [])[1] || 0);
      const t = (last.match(/time=(\d+):(\d+):([\d.]+)/) || []).slice(1).map(Number);
      const seconds = t.length === 3 ? t[0] * 3600 + t[1] * 60 + t[2] : 0;
      const { plain, video, sound } = clipInfo(full);
      return { f: f.replace(/^.*(-video-[a-z-]+ \(labels\)\.\w+)$/, "$1"), kb: Math.round(b.length / 1024), plain, video, sound, fps: seconds ? Math.round((frames / seconds) * 10) / 10 : 0 };
    });
    // Each camera's photo from the take's start, saved beside it (named after its role), and
    // listed with the take.
    out.photos = ((after.lastTake && after.lastTake.files) || []).filter((f) => /-photo-[a-z-]+.jpg$/.test(f)).map((f) => {
      const b = fs.readFileSync(path.join(process.env.HAND_TRACKER_REMOTE_DIR, f));
      return { f: f.replace(/^.*(-photo-[a-z-]+.jpg)$/, "$1"), jpeg: b[0] === 0xff && b[1] === 0xd8, kb: Math.round(b.length / 1024) };
    });
    const takeId = after.lastTake && after.lastTake.ok ? after.lastTake.files[0].replace(/.json$/, "") : "";
    const listed = ((await (await get("/api/takes")).json()).takes || []).find((x) => x.id === takeId);
    out.photosListed = listed ? listed.files.filter((x) => /.jpg$/.test(x.name)).length : 0;
    // Its name is final at the computer too (other formats exported there keep it).
    out.nameLocked = await js(`document.getElementById("motionName").readOnly && document.getElementById("motionName").value`);
    // Saved: the next take's details can be filled in.
    out.unlocked = { locked: after.detailsLocked, cleared: (await (await post("details", { details: { contributor: "", location: "", task: "" } })).json()).ok };
    out.close = await (await post("close")).json();
    await sleep(300);
    out.closed = !(await state()).running;
    // The device settings page's Restart cameras (their USB off and on) and Restart (simulated
    // here: only noted, global.__systemAsked).
    out.system = (await state()).system;
    // Its memory, with its status readings: how full, and this app's own (not nearly full here).
    out.memory = (await state()).memory || null;
    // How busy its CPU (and, where it can be told, GPU) is, with this app's share, beside memory.
    out.busy = (await state()).busy || null;
    out.resetCams = await (await post("resetCameras")).json();
    for (let i = 0; i < 60 && (await state()).pending; i++) await sleep(250);
    out.resetNotice = ((await state()).notice || {}).message || "";
    out.reboot = await (await post("reboot")).json();
    out.powerOff = await (await post("powerOff")).json();
    out.restartApp = await (await post("restartApp")).json();
    out.systemAsked = global.__systemAsked.slice();
    out.backAfterClose = await js(`(() => { const card = document.getElementById("multiCamCard"), wrap = document.getElementById("wrap"); return !card.classList.contains("in-place") && card.nextElementSibling !== wrap && getComputedStyle(wrap).display !== "none"; })()`);
    await post("mode", { mode: "freeform" });
    out.unknown = (await post("explode")).status;
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  out.off = await js(`(async () => {
    document.getElementById("remoteToggle").click();
    await new Promise((r) => setTimeout(r, 300));
    return !(await desktop.remote.status()).on;
  })()`).catch(() => false);
  out.refusedWhenOff = await fetch(base + "/").then(() => false, () => true);
  // Over Tailscale no key is needed, but only addressed to this computer by its own name.
  const { tailnetPeer, RemoteRecordServer } = require("../electron/remote-record.js");
  out.tailnet = [tailnetPeer("100.104.1.2", "::ffff:100.90.3.4"), tailnetPeer("192.168.1.5", "100.90.3.4"), tailnetPeer("100.104.1.2", "192.168.1.9")];
  const probe = new RemoteRecordServer({ keyStore: null, page: () => "", ask: async () => ({}) });
  out.ownHost = [probe.ownHost({ headers: { host: "localhost:47821" } }), probe.ownHost({ headers: { host: "evil.example:47821" } })];
  check("Remote recording: the phone's page needs the key (Tailscale peers don't, addressed by this computer's name; no other website's commands); the cameras it can start are listed first (any kind; a picked one that's unplugged says so, and unticked is off the list) and picked, with roles; Ego needs all four roles, Stereo a head camera; the take details are optional (with the hidden switch on, Start recording needs all three; either way they're locked until the take is saved), then starts the cameras picked that are plugged in (nothing runs before; OAK cameras mirrored like webcams; every camera found is ticked unless unticked before), in the main view's place; previews come through (one camera full screen bigger and more often), a role moves a camera to its block, turn and flip, the take details name the take (with its length) and are its metadata, Stop saves it by itself (with each camera's video, named after its role, and its photo from the start, listed with the take; each camera's role, serial and USB port in the take, and its video with when it started; the photo a switch on the page, on by default), Stop cameras stops them",
    out.setup.on && out.setup.card && !out.setup.runningBefore && key.length > 10 && out.page && out.noKey === 401 && out.wrongKey === 401 &&
      ["oak:SIMULATED-OAK-A", "oak:SIMULATED-OAK-B"].every((id) => (out.setup.ticked || []).includes(id)) &&
      out.before.running === false && out.script && out.scan &&
      out.available.filter((c) => c.id.startsWith("oak:SIMULATED-OAK-") && c.present && c.use).length === 2 &&
      out.available.some((c) => c.id === "oak:SIMULATED-OAK-UNPLUGGED" && !c.present && c.use) && out.available.some((c) => c.id === "webcam" && c.present && !c.use) &&
      out.untick && out.untick.ticked && out.untick.enabled && out.untick.seen && out.untick.gone && out.untickListed === false &&
      out.pickWebcam && out.webcam.use && /^wrist_/.test(out.webcam.role) && out.webcam.given === out.webcam.asked && out.webcamOut &&
      out.ego.mode === "ego" && !out.ego.need.ok && out.ego.need.missing.join() === "wrist_left,wrist_right" && out.ego.start.ok === false &&
      /Ego needs the Left wrist and Right wrist cameras/.test(out.ego.start.message) && out.ego.required === false && out.egoRecord.ok === false && /Ego needs/.test(out.egoRecord.message) && !(out.egoRecord.missing || []).length &&
      out.optional.ok && out.optionalState === false && out.egoRecordOptional.ok === false && /Ego needs/.test(out.egoRecordOptional.message) &&
      out.quality.ok && /at high quality/.test(out.quality.message) && out.qualityState.join() === "high,high" && out.qualityBad === 400 &&
      out.stereo.mode === "stereo" && out.stereo.need.ok && !out.stereo.running &&
      out.inPlace.inPlace && out.inPlace.beforeView && !out.inPlace.viewShown && out.backAfterClose &&
      out.system && out.system.reboot === "yes" && out.system.cameraReset === "power" && out.resetCams.ok && /simulated/.test(out.resetNotice) &&
      out.reboot.ok && out.powerOff.ok && out.systemAsked.join() === "restartApp after saving,resetCameras,reboot,powerOff,restartApp" && out.restartRecording.ok && /^Saving the take/.test(out.restartRecording.message) && out.restartApp.ok && out.system.restartApp === "yes" && out.memory && out.memory.app > 0 && out.memory.full === false && /^Memory \d+% used \(Hand Tracker [\d.]+ (GB|MB)\)$/.test(out.memory.text) &&
      out.busy && out.busy.cpu >= 0 && /^CPU \d+% \(Hand Tracker \d+%\)( · GPU \d+% \(Hand Tracker \d+%\))?( · [^·]+ ↓\d+(\.\d)? [KM]B\/s ↑\d+(\.\d)? [KM]B\/s)*$/.test(out.busy.text) && (out.busy.net === null || (Array.isArray(out.busy.net) && out.busy.net.every((a) => a.name && a.down >= 0 && a.up >= 0))) &&
      out.refused.ok === false && (out.refused.missing || []).join() === "location,task" && /Fill in Location and Task first/.test(out.refused.message) && out.refusedStarted === false &&
      out.record.ok && out.changedDetails.ok === false && out.changedDetails.locked && out.lockedDetails.locked === true &&
      out.lockedDetails.details.location === "Lab 2" && out.lockedDetails.details.task === "Pick up cup" && out.unlocked.locked === false && out.unlocked.cleared && /^Sam-Smith_Lab-2_Pick-up-cup_/.test(out.nameLocked) &&
      out.recording.recording && out.recording.cameras.length === 2 && out.recording.cameras.every((c) => c.fps > 0 && !c.error && c.mirror === true && c.rotation === 0) &&
      out.gridBefore.orders.join() === "0,1" && out.gridBefore.missing === "Not connected: Left wrist, Right wrist" && !out.gridBefore.one &&
      out.moved.ok && out.turned.ok && out.changed.map((c) => `${c.role}/${c.rotation}/${c.mirror}`).join() === "wrist_right/0/true,chest/90/false" &&
      out.gridAfter.orders.join() === "3,1" && out.gridAfter.missing === "Not connected: Head, Left wrist" && out.gridAfter.shapes.join() === "wide,tall" &&
      out.badCamera === 400 && out.details.ok && out.detailsKept.contributor === "Sam Smith" && out.detailsKept.task === "Pick up cup" &&
      out.preview.status === 200 && /^image\/jpeg; seq=\d+$/.test(out.preview.type) && out.preview.jpeg && out.preview.kb > 1 &&
      out.full.frames >= 12 && out.full.size && out.full.small && out.full.size.w > out.full.small.w && out.full.fps >= 6 &&
      out.numbered.got >= 12 && out.numbered.distinct === out.numbered.got &&
      out.stop.ok && out.take && out.take.ok && /^Sam-Smith_Lab-2_Pick-up-cup_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_\d+s\.json$/.test(out.take.files[0]) && out.take.hands === 2 &&
      out.videos.map((v) => v.f).sort().join() === "-video-chest (labels).mp4,-video-head (labels).mp4" &&
      out.layers.map((l) => l.f).sort().join() === "-video-chest.mkv,-video-head.mkv" &&
      out.layers.every((l) => l.video === "h264" && l.tracks[0] === "All labels" && l.tracks.includes("Hand points")) && out.layers.some((l) => l.drawn > 0.0005) &&
      out.videosListed && out.videosListed.join() === "chest/Chest/true/true,head/Head/true/true" &&
      out.devices && out.devices.length === 2 && /^chest\/oak\/SIMULATED-OAK-[AB]\/1-1\.\d+\/03e7:f63b$/.test(out.devices[0]) && /^head\/oak\/SIMULATED-OAK-[AB]\/1-1\.\d+\/03e7:f63b$/.test(out.devices[1]) &&
      out.devices[0].split("/")[2] !== out.devices[1].split("/")[2] && out.devices[0].split("/")[3] !== out.devices[1].split("/")[3] && out.videos.every((v) => v.plain && v.video === "h264" && ["aac", "none"].includes(v.sound) && v.kb > 5 && v.fps > 16) &&
      out.photoDefault === true && out.photoOff.ok && out.photoOffState.join() === "false,false" &&
      JSON.stringify(out.alertsBefore) === '{"cpu":false,"gpu":false,"memory":false,"net":false}' && out.alertCpu.ok && /CPU stays over 90% for a minute/.test(out.alertCpu.message) &&
      JSON.stringify(out.alertsAfter) === '{"cpu":true,"gpu":false,"memory":false,"net":false}' && out.alertCpuOff.ok &&
      out.alertNet.ok && /network stays over 5\.0 MB\/s for a minute/.test(out.alertNet.message) && JSON.stringify(out.alertsNet) === '{"cpu":false,"gpu":false,"memory":false,"net":true}' &&
      out.hours.ok && out.reminderOn.ok && out.reminderState.join() === "6,true" && out.reminderReset.ok && out.onTimeKept && out.onTimeReset.ok && out.reminderToo && out.minutes.message === "A reminder to change or charge the battery once it has been on for 1 h 25 min." && out.hoursBad === 400 &&
      out.photos.map((p) => p.f).sort().join() === "-photo-chest.jpg,-photo-head.jpg" && out.photos.every((p) => p.jpeg && p.kb > 1) && out.photosListed === 2 &&
      out.metadata && out.metadata.contributor === "Sam Smith" && out.metadata.location === "Lab 2" && out.metadata.task === "Pick up cup" &&
      /^0:\d\d$/.test(out.metadata.length) && out.metadata.length_s > 1 &&
      out.savedHands && out.savedHands.length === 2 && out.body.filter((b) => /still|moving|walking/.test(b || "")).length === 2 && out.upright.ok && out.sensorsOffPost === 409 && out.imuOn.join() === "true,true" && out.sensorsOn === true && out.imuPost === 200 && out.sensors.length === 2 && out.sensors.every((x) => x.role === "chest" && /still|moving|walking/.test(x.text) && !x.knowsForward) && out.takeBody && out.takeBody.length >= 3 && out.takeBody.every((b) => b.rows >= 1 && b.columns === 14) && out.takeBody.filter((b) => b.level).every((b) => b.rows > 10) && out.takeBody.filter((b) => b.level).length === 2 && out.takeImuCal && out.takeImuCal.filter(Boolean).length === 2 && out.savedHands.some((h) => /^Head /.test(h)) && out.savedHands.some((h) => /^Chest /.test(h)) &&
      out.close.ok && out.closed && out.unknown === 400 && out.off && out.refusedWhenOff && out.tailnet.join() === "true,false,false" &&
      out.textPlain === 403 && out.otherSite === 403 && out.ownHost.join() === "true,false",
    JSON.stringify(out));
}

// The website's Remote recording page (remote.html) from the app's header: a window of its own,
// whose Connect remembers the computer and opens its page in the browser (never in the app).
async function checkRemoteLauncher(js) {
  const opened = [];
  const realOpen = shell.openExternal;
  shell.openExternal = async (url) => {
    opened.push(url);
  };
  const before = new Set(BrowserWindow.getAllWindows().map((w) => w.id));
  const out = {};
  let port = 0;
  try {
    // This computer's own remote recording, reached the way another computer's would be: by
    // the address under its QR code (with its code).
    const s = await js(`(async () => {
      document.getElementById("remoteToggle").click();
      let s = null;
      for (let i = 0; i < 50 && !(s && s.on); i++) { await new Promise((r) => setTimeout(r, 100)); s = await desktop.remote.status(); }
      return s;
    })()`);
    port = s.port;
    const keyed = (s.urls || []).find((u) => u.keyed);
    const address = `http://127.0.0.1:${port}/${new URL(keyed.url).hash}`;
    out.link = await js(`(() => { const a = document.getElementById("remoteLink"); a.click(); return { shown: !a.hidden, target: a.target, text: a.textContent }; })()`);
    let win = null;
    for (let i = 0; i < 50 && !win; i++) {
      await sleep(100);
      win = BrowserWindow.getAllWindows().find((w) => !before.has(w.id));
    }
    if (win) {
      await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
      const launcherUrl = win.webContents.getURL();
      const wjs = (code) => withLimit(win.webContents.executeJavaScript(code, true), "the Remote recording window");
      out.launcher = await wjs(`(() => {
        document.getElementById("host").value = "not a name!";
        document.querySelector("#connectForm button[type=submit]").click();
        return { error: document.getElementById("error").textContent, backHidden: document.getElementById("back").hidden, where: document.getElementById("whereNote").textContent };
      })()`);
      const loaded = new Promise((r) => win.webContents.once("did-finish-load", r));
      await wjs(`(() => { document.getElementById("host").value = ${JSON.stringify(address)}; document.querySelector("#connectForm button[type=submit]").click(); return true; })()`);
      await loaded;
      // The remote recording page, here in the app, reaching the computer through it.
      out.client = await wjs(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 150 && !(/Remote Recording on/.test(document.getElementById("title").textContent) && document.querySelectorAll("#camRows .camrow").length); i++) await sleep(200);
        // Its takes: the one the remote recording check saved, into a folder (the checks pick the
        // output folder), then deleted from the computer.
        const rows = () => [...document.querySelectorAll("#takeRows .takerow")];
        for (let i = 0; i < 100 && !rows().length; i++) await sleep(100);
        const takeRows = rows().length;
        const first = rows()[0] && rows()[0].querySelector("input");
        let takes = { rows: takeRows };
        if (first) {
          first.click();
          document.getElementById("takesGet").click();
          for (let i = 0; i < 150 && !/on this device|Nothing came/.test(document.getElementById("takesNote").textContent); i++) await sleep(100);
          takes = { ...takes, id: first.dataset.id, note: document.getElementById("takesNote").textContent, del: !document.getElementById("takesDel").hidden, why: ((rows()[0] && rows()[0].querySelector(".err")) || {}).textContent || "", files: (rows()[0] && rows()[0].textContent.slice(0, 600)) || "" };
          document.getElementById("takesDel").click();
          document.getElementById("takesDel").click();
          for (let i = 0; i < 100 && rows().length >= takeRows; i++) await sleep(100);
          takes.after = rows().length;
        }
        return {
          takes,
          path: location.pathname, rig: new URLSearchParams(location.search).get("rig"), hash: location.hash,
          title: document.getElementById("title").textContent, status: document.getElementById("status").textContent,
          cameras: document.querySelectorAll("#camRows .camrow").length, rows: [...document.querySelectorAll("#camRows .camrow label")].map((r) => r.textContent.trim()), modes: [...document.querySelectorAll("#modes button")].map((b) => b.textContent).join(),
          back: !document.getElementById("back").hidden, saved: JSON.parse(localStorage.getItem("hand-tracker-remote-computers") || "[]"),
          wifiHidden: document.getElementById("wifiPanel").hidden,
        };
      })()`);
      out.stillOpen = !win.isDestroyed() && win.webContents.getURL().replace(/[?#].*/, "");
      // Back on the list of computers, with this one's cameras on: each camera's preview under its
      // name; its own switch, then the one for every computer, hide them (remembered); on again.
      const key = new URL(keyed.url).hash.replace("#k=", "");
      const command = (body) => fetch(`http://127.0.0.1:${port}/api/command`, { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
      // (its two OAK cameras picked here: the webcam's own checks before this one leave only the webcam picked)
      for (const id of ["oak:SIMULATED-OAK-A", "oak:SIMULATED-OAK-B"]) await command({ action: "pick", pick: { id, use: true } });
      await command({ action: "mode", mode: "freeform" });
      out.camerasOn = await command({ action: "cameras" });
      await win.loadURL(launcherUrl);
      out.previews = await wjs(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 30000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        const pics = () => [...document.querySelectorAll("#saved .pics img")].filter((i) => /^blob:/.test(i.src) && i.naturalWidth > 0);
        const out = { shown: !!(await until(() => pics().length >= 2 && pics())), captions: [...document.querySelectorAll("#saved .pics figcaption")].map((f) => f.textContent) };
        const own = () => document.querySelector("#saved button[data-previews]");
        const box = () => document.querySelector("#saved .pics");
        out.allSwitch = !document.getElementById("previewsAll").hidden && document.getElementById("previewsAll").getAttribute("aria-pressed");
        out.ownSwitch = own() && own().getAttribute("aria-pressed");
        out.words = [document.getElementById("previewsAll").textContent, own().textContent];
        own().click();
        out.ownOff = { hidden: box().hidden, pressed: own().getAttribute("aria-pressed"), kept: JSON.parse(localStorage.getItem("hand-tracker-remote-previews")) };
        own().click();
        out.ownOn = !!(await until(() => !box().hidden && pics().length >= 2));
        document.getElementById("previewsAll").click();
        out.allOff = { hidden: box().hidden, ownHidden: own().hidden, pressed: document.getElementById("previewsAll").getAttribute("aria-pressed"), words: document.getElementById("previewsAll").textContent, kept: JSON.parse(localStorage.getItem("hand-tracker-remote-previews")) };
        document.getElementById("previewsAll").click();
        out.allOn = !!(await until(() => !box().hidden && !own().hidden && pics().length >= 2));
        return out;
      })()`);
      await command({ action: "close" });
      win.close();
    }
    out.mainPage = await js("location.pathname");
    await js(`(async () => { document.getElementById("remoteToggle").click(); await new Promise((r) => setTimeout(r, 300)); return true; })()`);
  } finally {
    shell.openExternal = realOpen;
  }
  out.browser = opened;
  const l = out.launcher || {}, c = out.client || {}, p = out.previews || {};
  const t = c.takes || {};
  const savedTake = t.id ? fs.readdirSync(outDir).filter((f) => f.startsWith(t.id)) : [];
  const leftTake = t.id ? fs.readdirSync(process.env.HAND_TRACKER_REMOTE_DIR).filter((f) => f.startsWith(t.id)) : ["?"];
  out.takeFiles = { saved: savedTake, left: leftTake };
  check("The Remote recording page (as on the website) opens from the header in a window of its own, and the computer's page opens right there (the app reaching it, its code from the pasted address): its cameras and modes, never a browser; back on the list, its cameras' previews under its name, hidden by its own switch and by the one for every computer (remembered)",
    out.link.shown && out.link.target === "_blank" && l.backHidden && /doesn't look like/.test(l.error) && /opens here/.test(l.where) &&
      c.path === "/remote-client.html" && c.rig === `127.0.0.1:${port}` && c.hash === "" && /^Remote Recording on /.test(c.title) && /Cameras off/.test(c.status) &&
      c.cameras >= 2 && c.modes === "Ego,Stereo,Freeform" && c.back && c.saved[0] === (port === 47821 ? "127.0.0.1" : `127.0.0.1:${port}`) && c.wifiHidden &&
      out.stillOpen === "app://hand-tracker/remote-client.html" && out.mainPage === "/index.html" && opened.length === 0 &&
      t.rows >= 1 && /on this device/.test(t.note) && t.del && t.after === t.rows - 1 && savedTake.length >= 1 && leftTake.length === 0 &&
      out.camerasOn && out.camerasOn.ok && p.shown && p.captions.length >= 2 && p.allSwitch === "true" && p.ownSwitch === "true" &&
      (p.words || []).join() === "All previews: on,Previews: on" && p.allOff && p.allOff.words === "All previews: off" &&
      p.ownOff && p.ownOff.hidden && p.ownOff.pressed === "false" && p.ownOff.kept.off.length === 1 && p.ownOn &&
      p.allOff && p.allOff.hidden && p.allOff.ownHidden && p.allOff.pressed === "false" && p.allOff.kept.all === false && p.allOn,
    JSON.stringify(out));
}

// The room left where remote recording saves its takes, and the battery: this computer's card
// and the remote page say how much space is free, about how many hours of takes it holds at these
// settings, and the battery's charge and time left. The hours worked out from each camera's video
// and its hands in the motion formats picked; the battery's time from what the device says, else
// how far its level fell since it was unplugged, else a phone's current (a believable one); little
// room and a low battery said in red.
async function checkRemoteRoom(js) {
  const out = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const R = RemoteRecordUI._room;
    const out = { storage: await desktop.remote.storage() };
    for (let i = 0; i < 50 && document.getElementById("remoteRoomRow").hidden; i++) await sleep(100);
    out.card = document.getElementById("remoteRoom").textContent;
    // One 1280x720 camera: its video (30 a second, its quality's bits a pixel, with sound) and two
    // hands in each motion format picked; none of the hands without its tracking.
    const p = JSON.parse(localStorage.getItem("hand-tracker:prefs") || "{}");
    const formats = Array.isArray(p.motionFormats) ? p.motionFormats : ["json"];
    const perHand = { json: 517000, csv: 38000, bvh: 12700, glb: 34000, c3d: 10100, trc: 15600, npz: 16300, mcap: 320000 };
    const video = p.remoteVideo !== false;
    const bits = { low: 0.05, standard: 0.12, high: 0.25, best: 0.5 }[p.remoteVideoQuality || "standard"];
    const videoBytes = video ? (Math.round(1280 * 720 * 30 * bits) + (p.remoteSound !== false ? 96000 : 0)) / 8 + (formats.includes("mcap") ? 960 * 540 * 0.2 * 30 : 0) : 0;
    out.rate = { got: R.rateOf([{ width: 1280, height: 720, tracking: true }]), want: videoBytes + 2 * formats.reduce((n, f) => n + (perHand[f] || 0), 0),
      untracked: R.rateOf([{ width: 1280, height: 720, tracking: false }]), untrackedWant: videoBytes };
    out.about = [0.05, 0.5, 16 / 3, 41.2, 150].map(R.about);
    // A battery at 80% unplugged, 76% ten minutes later: 76 / 4 x 10 minutes = 3 h 10 min left.
    const t0 = 1e12;
    R.set(null, null);
    out.first = R.batteryNow({ level: 0.8, charging: false }, t0);
    out.later = R.batteryNow({ level: 0.76, charging: false }, t0 + 10 * 60000);
    out.said = R.batteryNow({ level: 0.75, charging: false, hoursLeft: 2.5 }, t0 + 11 * 60000);
    out.charging = R.batteryNow({ level: 0.75, charging: true, hoursToFull: 1.2 }, t0 + 12 * 60000);
    out.unplugged = R.batteryNow({ level: 0.9, charging: false }, t0 + 13 * 60000);
    // A phone draining 500 mA with 2000 mAh left: 4 hours; one that says milliamps for microamps isn't believed.
    R.set(null, null);
    out.phone = R.batteryNow({ level: 0.6, charging: false, currentUa: -500000, chargeUah: 2000000 }, t0);
    R.set(null, null);
    out.milliamps = R.batteryNow({ level: 0.6, charging: false, currentUa: -500, chargeUah: 2000000 }, t0);
    // 1 GB left with one camera is minutes of takes: said in red, as a battery at 10% is.
    R.set({ free: 1e9, total: 512e9 }, R.batteryNow({ level: 0.1, charging: false, hoursLeft: 0.4 }, t0));
    out.low = R.roomState([{ width: 1280, height: 720, tracking: true }]);
    R.set(null, null);
    await R.look();
    out.cardAgain = document.getElementById("remoteRoom").textContent;
    // On the remote page too, with remote recording on.
    out.wasOn = (await desktop.remote.status()).on;
    let s = out.wasOn ? await desktop.remote.status() : await desktop.remote.start();
    for (let i = 0; i < 50 && !(s && s.on); i++) { await sleep(100); s = await desktop.remote.status(); }
    out.status = s;
    return out;
  })()`).catch((err) => ({ error: String((err && err.stack) || err) }));
  const keyed = out.status && (out.status.urls || []).find((u) => u.keyed);
  const key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
  const base = out.status && out.status.port ? `http://127.0.0.1:${out.status.port}` : "";
  if (base) {
    try {
      let st = null;
      for (let i = 0; i < 20 && !(st && st.storage); i++) {
        await new Promise((r) => setTimeout(r, 300));
        st = await (await fetch(base + "/api/state", { headers: { "X-Key": key } })).json();
      }
      out.state = { storage: st.storage, battery: st.battery };
      const page = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-remote-room", backgroundThrottling: false } });
      try {
        await page.loadURL(`${base}/#k=${key}`);
        out.page = await withLimit(page.webContents.executeJavaScript(`(async () => {
          const room = document.getElementById("room");
          for (let i = 0; i < 100 && room.hidden; i++) await new Promise((r) => setTimeout(r, 100));
          return { shown: !room.hidden, text: room.textContent, red: room.querySelectorAll(".err").length };
        })()`), "the remote page, the room left");
      } finally {
        page.destroy();
      }
    } catch (err) {
      out.error = String((err && err.stack) || err);
    }
  }
  if (out.status && !out.wasOn) await js("desktop.remote.stop()").catch(() => {});
  const st = out.state || {}, storage = out.storage || {}, low = out.low || {};
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  check("Remote recording says how much room is left: the space free where takes are saved, about how many hours of takes it holds (each camera's video and its hands in the motion formats picked) and the battery's charge and time left (the device's own, else from how far it fell since unplugged, else a phone's believable current), in this app and on the remote page; little room and a low battery in red",
    !out.error && storage.free > 0 && storage.total >= storage.free && typeof storage.battery === "boolean" &&
      /^Space: [\d.]+ [GM]B free of [\d.]+ [GM]B/.test(out.card) && /^Space: [\d.]+ [GM]B free of /.test(out.cardAgain) &&
      near(out.rate.got, out.rate.want) && near(out.rate.untracked, out.rate.untrackedWant) &&
      out.about.join("|") === "under 5 min|about 30 min|about 5 h 20 min|about 41 h|about 6 days" &&
      out.first.hoursLeft === null && near(out.later.hoursLeft, 19 / 6) && out.said.hoursLeft === 2.5 &&
      out.charging.hoursToFull === 1.2 && out.charging.hoursLeft === null && out.unplugged.hoursLeft === null &&
      out.phone.hoursLeft === 4 && out.milliamps.hoursLeft === null &&
      low.storage.low && /^1\.0 GB free of 512 GB · (under 5 min|about \d+ min) of takes \(1 camera, /.test(low.storage.text) &&
      low.battery.low && low.battery.text === "Battery 10%: about 25 min left" &&
      st.storage && st.storage.free > 0 && st.storage.text && (storage.battery ? !!(st.battery && st.battery.text) : !st.battery) &&
      out.page && out.page.shown && out.page.text.startsWith(`Space: ${st.storage.text.split(" · ")[0]}`) && (!st.battery || out.page.text.includes(st.battery.text)),
    JSON.stringify({ ...out, status: undefined }));
}

// The device's temperature beside the room left: a computer's processor, an Android phone's
// battery, an iPhone's warmth in words; too hot (85 °C, until under 80; a phone when Android says
// its battery's overheating) in red on the card and the remote page, in the state the watching
// phones read, and told once each time through Sentry's ntfy (a stand-in server) while it's on.
// An OAK camera's chip temperature beside it (its tile, the state, the page), too hot the same.
async function checkDeviceHeat(js) {
  const got = [];
  const ntfy = require("http").createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const q = new URL(req.url, "http://x").searchParams;
      got.push({ title: q.get("title"), message: q.get("message") || body, tags: q.get("tags") });
      res.setHeader("Content-Type", "application/json");
      res.end("{}");
    });
  });
  await new Promise((r) => ntfy.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${ntfy.address().port}`;
  let out = {};
  try {
    out = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const R = RemoteRecordUI._room;
      window.__heatNtfy = { ...Sentry._test.config().ntfy };
      await Sentry.command({ ntfy: { on: false } });
      const out = { off: await Sentry.tell("Too hot", "nothing") };
      await Sentry.command({ ntfy: { on: true, server: ${JSON.stringify(at)} } });
      const look = (t) => {
        const told = R.heat(t);
        const st = R.state();
        return { told, temperature: st.temperature, card: document.getElementById("remoteRoom").innerHTML };
      };
      out.cool = look({ c: 52.3, of: "processor" });
      out.hot = look({ c: 86.2, of: "processor" });
      out.still = look({ c: 82, of: "processor" });
      out.cooled = look({ c: 79, of: "processor" });
      out.again = look({ c: 90, of: "processor" });
      out.phone = look({ c: 31.5, of: "battery", overheat: false });
      out.overheat = look({ c: 47, of: "battery", overheat: true });
      out.iphone = look({ state: "serious" });
      out.none = look(null);
      // Two OAK cameras: one's chip at 91 °C.
      await MultiCamera.start(["oak:SIMULATED-OAK-HOT-91", "oak:SIMULATED-OAK-COOL"]);
      for (let i = 0; i < 100 && !(MultiCamera._tiles().length === 2 && MultiCamera._tiles().every((t) => typeof t.chipC === "number")); i++) await sleep(100);
      out.chips = look(null);
      out.chipState = R.state().cameras.map((c) => ({ name: c.name, chipC: c.chipC, chipHot: c.chipHot }));
      out.labels = MultiCamera._tiles().map((t) => t.lbl);
      out.chipsAgain = look(null).told;
      // The remote page, with the processor too hot (until the next look at the room left).
      look({ c: 88, of: "processor" });
      out.wasOn = (await desktop.remote.status()).on;
      let s = out.wasOn ? await desktop.remote.status() : await desktop.remote.start();
      for (let i = 0; i < 50 && !(s && s.on); i++) { await sleep(100); s = await desktop.remote.status(); }
      out.status = s;
      return out;
    })()`);
    const keyed = out.status && (out.status.urls || []).find((u) => u.keyed);
    const key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    if (out.status && out.status.port) {
      const page = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-device-heat", backgroundThrottling: false } });
      try {
        await page.loadURL(`http://127.0.0.1:${out.status.port}/#k=${key}`);
        out.page = await withLimit(page.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const room = document.getElementById("room");
          const what = () => [0, 1].map((i) => (document.querySelector("#cam" + i + " .what") || {}).innerHTML || "");
          for (let i = 0; i < 100 && !(/Processor/.test(room.textContent) && what().every((w) => /chip/.test(w))); i++) await sleep(100);
          return { room: room.innerHTML, cams: what() };
        })()`), "the remote page, the temperature");
      } finally {
        page.destroy();
      }
    }
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    await js(`(async () => {
      MultiCamera.close();
      if (window.__heatNtfy) await Sentry.command({ ntfy: { on: window.__heatNtfy.on, server: window.__heatNtfy.server } });
      await RemoteRecordUI._room.look();
      if (${!(out && out.wasOn)}) await desktop.remote.stop();
    })()`).catch(() => {});
    ntfy.close();
  }
  out.ntfy = got;
  out.status = undefined;
  const t = (k) => (out[k] || {}).temperature || {};
  const told = (k) => ((out[k] || {}).told || []).join("|");
  const red = (k) => /class="err">[^<]*(too hot|overheating)/.test((out[k] || {}).card || "");
  const cams = out.chipState || [];
  const page = out.page || { cams: [] };
  check("Remote recording says the device's temperature beside the room left (a computer's processor, an Android phone's battery, how warm an iPhone says it is) and each OAK camera's chip's, in this app and on the remote page; too hot (85 °C until it's under 80, or a phone's battery overheating) in red, in its state for the phones watching it, and told once each time by Sentry's ntfy",
    !out.error && out.off === false &&
      t("cool").text === "Processor: 52 °C" && t("cool").hot === false && told("cool") === "" && !red("cool") && /Processor: 52 °C/.test(out.cool.card) &&
      t("hot").text === "Processor: 86 °C, too hot" && t("hot").hot === true && told("hot") === "The processor is at 86 °C" && red("hot") &&
      t("still").hot === true && told("still") === "" && t("cooled").hot === false && told("cooled") === "" && told("again") === "The processor is at 90 °C" &&
      t("phone").text === "Battery temperature: 32 °C" && t("phone").hot === false && told("phone") === "" &&
      t("overheat").text === "Battery temperature: 47 °C, overheating" && t("overheat").hot === true && told("overheat") === "The battery is overheating (47 °C)" && red("overheat") &&
      t("iphone").text === "Temperature: hot" && t("iphone").hot === false && told("iphone") === "" && !out.none.temperature &&
      cams.length === 2 && cams[0].chipC === 91 && cams[0].chipHot === true && cams[1].chipC === 47.5 && cams[1].chipHot === false &&
      out.chips.told.length === 1 && out.chips.told[0] === `${cams[0].name}'s OAK camera chip is at 91 °C` && out.chipsAgain.length === 0 &&
      /· chip 91 °C$/.test(out.labels[0]) && /· chip 48 °C$/.test(out.labels[1]) &&
      /<span class="err">Processor: 88 °C, too hot<\/span>/.test(page.room || "") &&
      /<span class="err">chip 91 °C, too hot<\/span>/.test(page.cams[0] || "") && /<span>chip 48 °C<\/span>/.test(page.cams[1] || "") &&
      got.length === 5 && got.every((g) => g.title === "Too hot" && g.tags === "fire") &&
      [/^The processor is at 86 °C( on .+)?\.$/, /^The processor is at 90 °C/, /^The battery is overheating \(47 °C\)/, /OAK camera chip is at 91 °C/, /^The processor is at 88 °C/].every((re) => got.some((g) => re.test(g.message))),
    JSON.stringify(out));
}

// A take's details changed after recording. On the computer that keeps it: its details read back
// (from its JSON), then changed: its JSON's metadata and its MCAP file's "hand_tracker" record (its
// messages kept), a TRC file's own name inside it, and every file renamed to match (Annotate's
// .annotations.json too), its length and time kept. Not for a take Hand Tracker didn't name, one
// being saved, or one whose new name is taken. From the remote recording page (the take details
// folded away by default, optional): Edit details under a take, Save, and it's listed by its new
// name. On the computer's own screen: Takes…, Edit details, Save, the same.
async function checkRemoteTakeDetails(js) {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const { readMetadata } = require("../electron/mcap-video.js");
  const TakeNames = require("../take-names.js");
  require("../mcap.js");
  const Mcap = globalThis.Mcap;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-details-"));
  const ID = "Sam-Smith_Lab-2_Pick-up-cup_2026-10-02_10-30-24_1m05s";
  const NEW = "Ana-Lee_Wave-hello_2026-10-02_10-30-24_1m05s";
  const OLD = Date.now() / 1000 - 60;
  const capture = (d) => JSON.stringify({ format: "hand-tracker-motion", recorded_at: "2026-10-02T10:30:24Z", metadata: { ...d, length: "1:05", length_s: 65 }, hands: [] }, null, 2);
  const write = (name, data, old = true) => {
    fs.writeFileSync(path.join(dir, name), data);
    if (old) fs.utimesSync(path.join(dir, name), OLD, OLD);
  };
  const sam = { contributor: "Sam Smith", location: "Lab 2", task: "Pick up cup" };
  write(`${ID}.json`, capture(sam));
  const w = Mcap.writer({ profile: "ros2", library: "check" });
  const ch = w.channel("/hand_tracker/test", "json", w.schema("test", "jsonschema", ""));
  for (let i = 0; i < 3; i++) w.message(ch, BigInt(i) * 1000000n, new TextEncoder().encode(`{"i":${i}}`));
  w.metadata("hand_tracker", { recorded_at: "2026-10-02T10:30:24Z", ...sam, units: "m" });
  write(`${ID}.mcap`, Buffer.from(w.finish()));
  write(`${ID}.trc`, `PathFileType\t4\t(X/Y/Z)\t${ID}.trc\nDataRate\tCameraRate\n30\t30\n`);
  write(`${ID}-video-north.webm`, Buffer.from([1, 2, 3]));
  write(`${ID}.annotations.json`, '{"steps":[]}');
  write("my-own-name.json", "{}");
  write("2026-10-02_11-00-00_5s.json", capture({}), false); // (just written: being saved)
  write("A_2026-10-02_12-00-00_5s.json", capture({ contributor: "A" }));
  write("B_2026-10-02_12-00-00_5s.json", capture({ contributor: "B" }));
  write("robot-motion_7s_2026-10-02_13-00-00.json", capture({})); // (named the way takes were before 2026-10-22)
  const page = (name) => fs.readFileSync(path.join(__dirname, "..", name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8");
  const server = new RemoteRecordServer({ keyStore: null, page, ask: async () => ({ ok: true, message: "" }), host: "rig-test", hotspot: () => null, takes: () => dir });
  server.setState({
    kind: "rig", running: false, recording: false, mode: "freeform", requirement: { ok: true, missing: [], message: "" }, detailsRequired: false,
    details: { contributor: "", location: "", task: "" }, cameras: [], available: { at: 1, scanning: false, note: "", cameras: [] },
  });
  const { port } = await server.start();
  const base = `http://127.0.0.1:${port}`;
  const command = async (body) => (await fetch(`${base}/api/command`, { method: "POST", headers: { "X-Key": server.key, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const out = {};
  let win = null;
  try {
    out.read = await command({ action: "takeDetails", take: { id: ID } });
    out.edited = await command({ action: "editTake", take: { id: ID, details: { contributor: "Ana Lee", location: "", task: "Wave hello" } } });
    out.files = fs.readdirSync(dir).filter((n) => n.includes("1m05s")).sort();
    const json = JSON.parse(fs.readFileSync(path.join(dir, `${NEW}.json`), "utf8")).metadata;
    out.json = { contributor: json.contributor, location: json.location, task: json.task, length: json.length };
    const meta = readMetadata(path.join(dir, `${NEW}.mcap`), "hand_tracker");
    out.mcap = { contributor: meta.contributor, task: meta.task, units: meta.units, messages: Mcap.read(new Uint8Array(fs.readFileSync(path.join(dir, `${NEW}.mcap`)))).messages.length };
    out.trc = fs.readFileSync(path.join(dir, `${NEW}.trc`), "utf8").split("\n")[0];
    out.readBack = await command({ action: "takeDetails", take: { id: NEW } });
    out.notOurs = await command({ action: "editTake", take: { id: "my-own-name", details: { task: "x" } } });
    out.saving = await command({ action: "editTake", take: { id: "2026-10-02_11-00-00_5s", details: { task: "x" } } });
    out.taken = await command({ action: "editTake", take: { id: "B_2026-10-02_12-00-00_5s", details: { contributor: "A" } } });
    out.older = await command({ action: "editTake", take: { id: "robot-motion_7s_2026-10-02_13-00-00", details: { task: "Wave" } } });
    out.cleared = await command({ action: "editTake", take: { id: "Wave_2026-10-02_13-00-00_7s", details: {} } });
    out.olderFiles = fs.readdirSync(dir).filter((n) => n.includes("7s")).sort();
    out.gone = await command({ action: "editTake", take: { id: ID, details: { task: "x" } } });
    // The page: the take details folded away (optional); a take's Edit details, Save.
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-take-details" } });
    await win.loadURL(`${base}/#k=${server.key}`);
    out.page = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const row = (id) => [...document.querySelectorAll("#takeRows .takerow")].find((r) => r.querySelector("[data-edit]") && r.querySelector("[data-edit]").dataset.edit === id);
      for (let i = 0; i < 100 && !row(${JSON.stringify(NEW)}); i++) await sleep(100);
      const folded = { body: $("detailsBody").hidden, show: $("detailsShow").textContent, summary: $("detailsSummary").textContent, note: $("detailsNote").textContent };
      $("detailsShow").click();
      const opened = { body: $("detailsBody").hidden, show: $("detailsShow").textContent };
      $("detailsShow").click();
      row(${JSON.stringify(NEW)}).querySelector("[data-edit]").click();
      for (let i = 0; i < 50 && !document.querySelector("#takeRows input[data-ek]"); i++) await sleep(100);
      const boxes = () => Object.fromEntries([...document.querySelectorAll("#takeRows input[data-ek]")].map((b) => [b.dataset.ek, b.value]));
      const shown = boxes();
      const task = document.querySelector('#takeRows input[data-ek="task"]');
      task.value = "Wave goodbye";
      task.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#takeRows [data-esave]").click();
      const renamed = ${JSON.stringify(NEW.replace("Wave-hello", "Wave-goodbye"))};
      for (let i = 0; i < 100 && !row(renamed); i++) await sleep(100);
      return { folded, opened, shown, listed: !!row(renamed), note: $("takesNote").textContent };
    })()`, true), "the take details page");
    out.afterPage = fs.readdirSync(dir).filter((n) => n.includes("1m05s")).sort();
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    server.stop();
  }
  // The computer's own screen: Takes…, a take's Edit details, Save.
  const here = process.env.HAND_TRACKER_REMOTE_DIR;
  const MINE = "Rig-test_Room-1_Stack-cups_2026-10-03_09-00-00_12s";
  try {
    fs.writeFileSync(path.join(here, `${MINE}.json`), capture({ contributor: "Rig test", location: "Room 1", task: "Stack cups" }));
    fs.utimesSync(path.join(here, `${MINE}.json`), OLD, OLD);
    out.own = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const row = (id) => [...document.querySelectorAll("#remoteTakes .take-row")].find((r) => r.dataset.id === id);
      const shown = !$("remoteTakesRow").hidden;
      if ($("remoteTakes").hidden) $("remoteTakesBtn").click();
      for (let i = 0; i < 50 && !row(${JSON.stringify(MINE)}); i++) await sleep(100);
      row(${JSON.stringify(MINE)}).querySelector("[data-edit]").click();
      for (let i = 0; i < 50 && !document.querySelector("#remoteTakes input[data-ek]"); i++) await sleep(100);
      const before = document.querySelector('#remoteTakes input[data-ek="location"]').value;
      const loc = document.querySelector('#remoteTakes input[data-ek="location"]');
      loc.value = "Room 2";
      loc.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#remoteTakes [data-esave]").click();
      const renamed = ${JSON.stringify(MINE.replace("Room-1", "Room-2"))};
      for (let i = 0; i < 100 && !row(renamed); i++) await sleep(100);
      const out = { shown, before, listed: !!row(renamed), note: $("remoteTakesNote").textContent };
      $("remoteTakesBtn").click();
      return out;
    })()`);
    out.ownFiles = fs.readdirSync(here).filter((n) => n.includes("Stack-cups"));
  } catch (err) {
    out.ownError = String((err && err.stack) || err);
  }
  const pg = out.page || {}, own = out.own || {};
  check("A take's details changed after recording, on the computer that keeps it: read back from its files, then changed in its JSON and MCAP file (its messages kept) and the name in its TRC file, every file renamed to match (its .annotations.json too), its time and length kept (one named the older way, \"robot-motion_<length>_<time>\", too: in the new order, without \"robot-motion\"); a take without details named after just its time and length; refused for a take Hand Tracker didn't name, one being saved, a name already taken, or one that's gone",
    !out.error && out.read.ok && out.read.details.task === "Pick up cup" && out.read.details.contributor === "Sam Smith" && out.edited.ok && out.edited.id === NEW &&
      out.files.join() === [`${NEW}-video-north.webm`, `${NEW}.annotations.json`, `${NEW}.json`, `${NEW}.mcap`, `${NEW}.trc`].join() &&
      out.json.contributor === "Ana Lee" && out.json.location === "" && out.json.task === "Wave hello" && out.json.length === "1:05" &&
      out.mcap.contributor === "Ana Lee" && out.mcap.task === "Wave hello" && out.mcap.units === "m" && out.mcap.messages === 3 && out.trc === `PathFileType\t4\t(X/Y/Z)\t${NEW}.trc` &&
      out.readBack.ok && out.readBack.details.task === "Wave hello" && !out.notOurs.ok && /didn't|isn't one/.test(out.notOurs.message) && !out.saving.ok && /being saved/.test(out.saving.message) &&
      !out.taken.ok && /already/.test(out.taken.message) && !out.gone.ok &&
      out.older.ok && out.older.id === "Wave_2026-10-02_13-00-00_7s" && out.cleared.ok && out.cleared.id === "2026-10-02_13-00-00_7s" && out.olderFiles.join() === "2026-10-02_13-00-00_7s.json" &&
      TakeNames.takeName({}, new Date(2026, 9, 2, 10, 30, 24), 65.4) === "2026-10-02_10-30-24_1m05s" &&
      TakeNames.takeName(sam, new Date(2026, 9, 2, 10, 30, 24), 3725) === "Sam-Smith_Lab-2_Pick-up-cup_2026-10-02_10-30-24_1h02m05s",
    JSON.stringify(out));
  check("The remote recording page: the take details folded away by default (optional, what they are in one line, Show opens them), and a take's Edit details shows its details as saved; Save changes them and it's listed by its new name",
    !out.error && pg.folded && pg.folded.body === true && pg.folded.show === "Show" && /None/.test(pg.folded.summary) && /Optional/.test(pg.folded.note) && pg.opened.body === false && pg.opened.show === "Hide" &&
      pg.shown.contributor === "Ana Lee" && pg.shown.task === "Wave hello" && pg.listed && (out.afterPage || []).some((n) => n.includes("Wave-goodbye")),
    JSON.stringify(out.page));
  check("The computer's own screen: Takes… lists the remote recording takes, Edit details shows a take's details as saved, and Save renames it to match",
    !out.ownError && own.shown && own.before === "Room 1" && own.listed && (out.ownFiles || []).join() === `${MINE.replace("Room-1", "Room-2")}.json`,
    JSON.stringify({ own, files: out.ownFiles, error: out.ownError }));
}

// The takes on a computer, from its remote recording page in a browser: listed (a take is
// its files: JSON, both BVHs…), ticked ("Select all"), and downloaded as one .zip, each file
// checked; only then does "Delete … from <computer>" show, and two taps delete them there.
// Hand Tracker deletes only a take whose every file came whole (by CRC32), and serves nothing
// that isn't a take in its folder.
async function checkRemoteTakes() {
  const { RemoteRecordServer, crc32 } = require("../electron/remote-record.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-takes-"));
  const big = Buffer.alloc(5 * 1024 * 1024 + 321); // more than one slice
  for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
  const SAM = "Sam-Smith_Lab-2_Pick-up-cup_2026-10-02_10-30-24_2s", ANA = "Ana_Lab-1_Wave_2026-10-02_11-00-00_1s";
  fs.writeFileSync(path.join(dir, `${SAM}.json`), big);
  fs.writeFileSync(path.join(dir, `${SAM}-left.bvh`), "HIERARCHY left\n");
  fs.writeFileSync(path.join(dir, `${SAM}-right.bvh`), "HIERARCHY right\n");
  fs.writeFileSync(path.join(dir, `${ANA}.mcap`), Buffer.from([0x89, 0x4d, 0x43, 0x41, 0x50]));
  fs.writeFileSync(path.join(dir, "notes.txt"), "not a take");
  fs.writeFileSync(path.join(path.dirname(dir), "outside.json"), "{}");
  const page = (name) => fs.readFileSync(path.join(__dirname, "..", name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8");
  const server = new RemoteRecordServer({ keyStore: null, page, ask: async () => ({ ok: true, message: "" }), host: "rig-test", hotspot: () => null, takes: () => dir });
  server.setState({
    kind: "rig", running: false, recording: false, mode: "freeform", requirement: { ok: true, missing: [], message: "" }, detailsRequired: true,
    details: { contributor: "", location: "", task: "" }, cameras: [], available: { at: 1, scanning: false, note: "", cameras: [] },
  });
  const { port } = await server.start();
  const base = `http://127.0.0.1:${port}`, H = { "X-Key": server.key };
  // (A test computer stopped just before used this port: Node may try its old connection once.)
  const fetch = async (url, opts) => {
    for (let i = 0; ; i++) {
      try {
        return await globalThis.fetch(url, opts);
      } catch (err) {
        if (i >= 2) throw err;
        await sleep(200);
      }
    }
  };
  const out = {};
  let win = null;
  try {
    // Nothing but a take in its folder; and a take isn't deleted without every file whole.
    out.outside = (await fetch(`${base}/api/take?f=${encodeURIComponent("../outside.json")}&at=0`, { headers: H })).status;
    out.notTake = (await fetch(`${base}/api/take?f=notes.txt&at=0`, { headers: H })).status;
    const wrong = await fetch(`${base}/api/command`, { method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "deleteTakes", takes: [{ id: ANA, files: [{ name: `${ANA}.mcap`, size: 5, crc: (crc32(fs.readFileSync(path.join(dir, `${ANA}.mcap`))) + 1) >>> 0 }] }] }) });
    out.wrongCrc = await wrong.json();
    // The page in a browser: the .zip lands in its downloads.
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-remote-takes" } });
    const downloads = [];
    win.webContents.session.on("will-download", (_event, item) => {
      const to = path.join(outDir, `downloaded-${item.getFilename()}`);
      item.setSavePath(to);
      item.once("done", (_e, state) => downloads.push({ to, state }));
    });
    await win.loadURL(`${base}/#k=${server.key}`);
    out.page = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const rows = () => [...document.querySelectorAll("#takeRows .takerow")];
      for (let i = 0; i < 100 && rows().length < 2; i++) await sleep(100);
      const listed = rows().map((r) => r.textContent.replace(/\\s+/g, " ").trim());
      const before = { title: $("takesTitle").textContent, del: !$("takesDel").hidden, get: $("takesGet").disabled };
      $("takesAll").click();
      const picked = $("takesGet").textContent;
      $("takesGet").click();
      for (let i = 0; i < 150 && !/on this device|Nothing came/.test($("takesNote").textContent); i++) await sleep(100);
      const after = { note: $("takesNote").textContent, del: !$("takesDel").hidden, delText: $("takesDel").textContent, ok: rows().filter((r) => /on this device/.test(r.textContent)).length };
      $("takesDel").click();
      const armed = $("takesDel").textContent;
      $("takesDel").click();
      for (let i = 0; i < 100 && rows().length; i++) await sleep(100);
      return { listed, before, picked, after, armed, end: { rows: rows().length, note: $("takesNote").textContent, empty: $("takeRows").textContent.trim() } };
    })()`, true), "the takes page");
    for (let i = 0; i < 50 && !downloads.length; i++) await sleep(100);
    out.download = downloads.map((d) => ({ name: path.basename(d.to), state: d.state }));
    // The .zip, read by Python's zipfile (every file's CRC checked), against the originals.
    const zipFile = downloads[0] && downloads[0].to;
    const read = zipFile ? spawnSync("python", ["-c", "import sys, zipfile, json; z = zipfile.ZipFile(sys.argv[1]); print(json.dumps({'bad': z.testzip(), 'files': {i.filename: i.file_size for i in z.infolist()}}))", zipFile], { encoding: "utf8" }) : null;
    out.zip = read && read.status === 0 ? JSON.parse(read.stdout) : { error: read ? read.stderr.slice(-200) : "no download" };
    out.left = fs.readdirSync(dir).sort();
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    server.stop();
  }
  const p = out.page || {}, z = out.zip || {};
  check("Remote recording's takes: the page lists them (a take is its files), downloads the ticked ones (as one .zip in a browser, each file checked), and only then offers to delete them there (two taps); a take is deleted only if every file came whole, and nothing outside the folder is served",
    !out.error && out.outside === 404 && out.notTake === 404 && out.wrongCrc.ok === false && /intact/.test((out.wrongCrc.refused[0] || {}).why) &&
      p.listed.length === 2 && p.listed[0].startsWith(ANA) && /JSON/.test(p.listed[1]) && /BVH/.test(p.listed[1]) && p.before.title === "Takes on rig-test" && !p.before.del && p.before.get &&
      p.picked === "Download 2 takes" && /2 takes on this device/.test(p.after.note) && p.after.del && p.after.delText === "Delete 2 from rig-test" && p.after.ok === 2 &&
      p.armed === "Tap again to delete 2 from rig-test" && p.end.rows === 0 && /Deleted 2 from rig-test/.test(p.end.note) &&
      out.download.length === 1 && out.download[0].state === "completed" && z.bad === null && z.files[`${SAM}.json`] === big.length && z.files[`${ANA}.mcap`] === 5 && Object.keys(z.files).length === 4 &&
      out.left.join() === "notes.txt",
    JSON.stringify(out).slice(0, 2500));
}

// A phone on the computer's own hotspot needs no code, and there (as over Tailscale: both are
// encrypted) the page lists the Wi-Fi networks and has the computer join one; with only the
// code (the local network), the Wi-Fi can't be changed.
async function checkRemoteHotspotWifi() {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const joined = [];
  const wifi = {
    available: () => true,
    status: () => ({ connecting: null, last: null }),
    list: async () => ({ device: "wlan0", current: { ssid: "Lab", signal: 70 }, networks: [{ ssid: "Lab", signal: 70, secure: true, saved: true }, { ssid: "Field", signal: 40, secure: true, saved: false }] }),
    connect: (ssid, password) => {
      joined.push([ssid, password]);
      return { ok: true, message: `Joining ${ssid}…` };
    },
  };
  const page = (name) => fs.readFileSync(path.join(__dirname, "..", name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8");
  const ask = async () => ({ ok: true, message: "" });
  const postTo = (base, body, key) => fetch(base + "/api/command", { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "X-Key": key } : {}) }, body: JSON.stringify(body) });
  const out = {};
  // This computer's hotspot, played by its loopback address; and a computer reached by its code.
  const hot = new RemoteRecordServer({ keyStore: null, page, ask, wifi, hotspot: () => "127.0.0.1" });
  const plain = new RemoteRecordServer({ keyStore: null, page, ask, wifi, hotspot: () => null });
  const hb = `http://127.0.0.1:${(await hot.start()).port}`;
  const pb = `http://127.0.0.1:${(await plain.start()).port}`;
  try {
    const st = await fetch(hb + "/api/state");
    out.hotspot = { status: st.status, wifi: st.status === 200 ? (await st.json()).wifi : null };
    out.list = (await (await fetch(hb + "/api/wifi")).json()).networks.map((n) => n.ssid);
    out.badPassword = (await postTo(hb, { action: "wifi", wifi: { ssid: "Field", password: "short" } })).status;
    out.join = await (await postTo(hb, { action: "wifi", wifi: { ssid: "Field", password: "long enough" } })).json();
    out.plainNoKey = (await fetch(pb + "/api/state")).status;
    out.plainWifi = (await (await fetch(pb + "/api/state", { headers: { "X-Key": plain.key } })).json()).wifi;
    out.plainList = (await fetch(pb + "/api/wifi", { headers: { "X-Key": plain.key } })).status;
    out.plainJoin = (await postTo(pb, { action: "wifi", wifi: { ssid: "Field", password: "long enough" } }, plain.key)).status;
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    hot.stop();
    plain.stop();
  }
  out.joined = joined;
  check("Remote recording on the computer's own hotspot needs no code, and there (as over Tailscale) the page lists the Wi-Fi networks and has the computer join one; with only the code, the Wi-Fi can't be changed",
    !out.error && out.hotspot.status === 200 && out.hotspot.wifi && out.hotspot.wifi.allowed && out.list.join() === "Lab,Field" &&
      out.badPassword === 400 && out.join.ok && joined.length === 1 && joined[0].join() === "Field,long enough" &&
      out.plainNoKey === 401 && out.plainWifi === null && out.plainList === 403 && out.plainJoin === 403,
    JSON.stringify(out));
}

// The device settings page (remote-client.html#settings): the link under Sentry opens it, with
// the boxes that were under Sentry (Takes, Video, Pictures on its screen, Wi-Fi) and Restart; the
// Wi-Fi's saved networks are listed, one is saved (not joined) and one forgotten (after a second
// tap), hotspot mode goes on (after a second tap) and says it stays until switched back; Restart
// cameras and Restart ask once more, then are asked of the computer; back to the cameras.
async function checkRemoteSettingsPage() {
  const { RemoteRecordServer } = require("../electron/remote-record.js");
  const did = [];
  let saved = ["Home", "Lab"], forced = false;
  const wifi = {
    available: () => true,
    status: () => ({ connecting: null, last: null, hotspot: { available: true, on: forced, forced, ssid: "Pi-Hotspot", keeper: true } }),
    list: async () => ({ device: "wlan0", current: { ssid: "Home", signal: 70 }, networks: [], saved: saved.slice(), hotspot: { available: true, on: forced, forced, ssid: "Pi-Hotspot", keeper: true } }),
    connect: () => ({ ok: true, message: "" }),
    save: async (ssid, password) => (did.push(["save", ssid, password]), saved.push(ssid), { ok: true, message: `Saved ${ssid}.` }),
    forget: async (ssid) => (did.push(["forget", ssid]), (saved = saved.filter((n) => n !== ssid)), { ok: true, message: `Forgot ${ssid}.` }),
    hotspotMode: async (on) => (did.push(["hotspot", on]), (forced = on), { ok: true, message: on ? "Hotspot mode." : "Back to Wi-Fi." }),
  };
  const page = (name) => fs.readFileSync(path.join(__dirname, "..", name === "js" ? "remote-client.js" : name === "bt" ? "bt-link-client.js" : "remote-client.html"), "utf8");
  const ask = async (action) => (did.push([action]), { ok: true, message: `did ${action}` });
  // A day of readings, one a minute (room-history.js), without a GPU's.
  const { RoomHistory } = require("../electron/room-history.js");
  const history = new RoomHistory({ file: path.join(require("os").tmpdir(), `hand-tracker-check-history-${process.pid}.jsonl`), sample: async () => null });
  for (let i = 1440; i > 0; i--) history.points.push([Date.now() - i * 60000, 30 + (i % 50), 5, null, null, 95, 9, 40, { "Wi-Fi": [1200000, 30000], Tailscale: [6000000, 6000000] }]);
  const server = new RemoteRecordServer({ keyStore: null, page, ask, wifi, hotspot: () => "127.0.0.1", host: "pi", takes: () => fs.mkdtempSync(path.join(require("os").tmpdir(), "hand-tracker-check-settings-")), history: (span) => history.get(span) });
  server.setState({ running: false, recording: false, cameras: [], mode: "freeform", requirement: { ok: true }, video: true, sound: true, videoQuality: "high", screenPictures: true,
    system: { reboot: "yes", powerOff: "yes", cameraReset: "power" }, available: { at: 1, scanning: false, note: "", cameras: [] } });
  const out = {};
  let win = null;
  try {
    const { port } = await server.start();
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { backgroundThrottling: false } });
    await win.loadURL(`http://127.0.0.1:${port}/`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the device settings page");
    Object.assign(out, await pjs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const seen = (id) => { const e = $(id); return !!e && !e.hidden && !e.closest("[hidden]"); };
      const out = {};
      await until(() => seen("settingsOpen"));
      out.before = { link: seen("settingsOpen"), takes: seen("takesPanel"), video: seen("videoPanel"), wifi: seen("wifiPanel"), restart: seen("restartPanel") };
      $("settingsOpen").click();
      await until(() => seen("settingsPage") && $("wifiSaved").textContent.includes("Lab"));
      out.open = { hash: location.hash, main: seen("mainPage"), video: seen("videoPanel"), screen: seen("screenPanel"), wifi: seen("wifiPanel"), restart: seen("restartPanel"),
        host: $("settingsHost").textContent, saved: [...$("wifiSaved").querySelectorAll(".row span")].map((e) => e.textContent), hotspot: $("hotspotText").textContent, hotspotBtn: $("hotspotBtn").textContent };
      // How busy: a graph each for CPU, memory and space (no GPU readings: none), with the latest values; 24 h averages.
      await until(() => seen("graphsPanel") && $("graphs").children.length);
      const graphs = () => [...$("graphs").querySelectorAll(".graph")].map((g) => g.querySelector("b").textContent + "=" + g.querySelector(".gh span").textContent + "/" + g.querySelectorAll("path").length);
      out.graphs = { shown: seen("graphsPanel"), list: graphs(), note: $("graphsNote").textContent, lines: [...$("graphs").querySelectorAll("path.all")].every((p) => (p.getAttribute("d").match(/L/g) || []).length > 30) };
      $("graphsPanel").querySelector('[data-span="24h"]').click();
      out.graphs24 = await until(() => /averaged over 4 min/.test($("graphsNote").textContent) && $("graphsNote").textContent);
      // (memory at 95% all day: its numbers in red; the CPU's, at 31%, not)
      out.graphsRed = [...$("graphs").querySelectorAll(".graph")].filter((g) => g.querySelector(".gh span.err")).map((g) => g.querySelector("b").textContent);
      $("wifiAddSsid").value = "Field 2";
      $("wifiAddPw").value = "long enough";
      $("wifiAdd").querySelector("button[type=submit]").click();
      await until(() => $("wifiSaved").textContent.includes("Field 2"));
      out.savedSaid = await until(() => /Saved Field 2/.test($("wifiMsg").textContent) && $("wifiMsg").textContent); // (in the Wi-Fi panel itself)
      const forget = () => [...$("wifiSaved").querySelectorAll("button[data-forget]")].find((b) => b.parentElement.textContent.includes("Home"));
      forget().click();
      out.forgetAsks = forget().textContent;
      await sleep(200);
      forget().click();
      await until(() => !$("wifiSaved").textContent.includes("Home"));
      out.savedAfter = [...$("wifiSaved").querySelectorAll(".row span")].map((e) => e.textContent);
      $("hotspotBtn").click();
      out.hotspotAsks = $("hotspotBtn").textContent;
      $("hotspotBtn").click();
      out.forced = await until(() => /stays on until you switch it back/.test($("hotspotText").textContent) && $("hotspotBtn").textContent);
      $("resetCamsBtn").click();
      out.resetAsks = $("resetCamsBtn").textContent;
      $("resetCamsBtn").click();
      out.resetSaid = await until(() => /did resetCameras/.test($("setMessage").textContent) && $("setMessage").textContent);
      $("rebootBtn").click();
      out.rebootAsks = $("rebootBtn").textContent;
      $("rebootBtn").click();
      out.rebootSaid = await until(() => /did reboot/.test($("setMessage").textContent) && $("setMessage").textContent);
      $("powerOffBtn").click();
      out.offAsks = $("powerOffBtn").textContent;
      $("powerOffBtn").click();
      out.offSaid = await until(() => /did powerOff/.test($("setMessage").textContent) && $("setMessage").textContent);
      $("settingsBack").click();
      await until(() => seen("mainPage"));
      out.back = { hash: location.hash, main: seen("mainPage"), settings: seen("settingsPage"), fits: document.documentElement.scrollWidth <= innerWidth + 1 };
      return out;
    })()`));
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win) win.destroy();
    server.stop();
  }
  out.did = did.map((d) => d.join(" ")).filter((d) => d !== "scan");
  const b = out.before || {}, o = out.open || {};
  check("The device settings page: the link under Sentry opens it, with Video, Pictures on its screen, Wi-Fi and Restart (gone from the main page); How busy's graphs (CPU, memory, space and each network adapter's received and sent; no GPU readings, no GPU graph) over 1 h and 24 h; saved networks listed, one saved (not joined) and one forgotten after a second tap; hotspot mode on after a second tap, staying until switched back; Restart cameras, Restart and Turn off asked once more, then asked of the computer; back to the cameras",
    !out.error && b.link && !b.video && !b.wifi && !b.restart && o.hash === "#settings" && !o.main && o.video && o.screen && o.wifi && o.restart && /pi/.test(o.host) &&
      o.saved.join() === "Home,Lab" && /comes on when it isn't on a network/.test(o.hotspot) && o.hotspotBtn === "Hotspot mode" &&
      out.savedAfter.join() === "Lab,Field 2" && /Saved Field 2/.test(out.savedSaid) && /Tap again/i.test(out.forgetAsks) && /tap again/i.test(out.hotspotAsks) && out.forced === "Back to Wi-Fi" &&
      /tap again/i.test(out.resetAsks) && out.resetSaid && /Restart pi\? Tap again/.test(out.rebootAsks) && out.rebootSaid && /Turn off pi\? Tap again/.test(out.offAsks) && out.offSaid &&
      out.did.join("|") === "save Field 2 long enough|forget Home|hotspot true|resetCameras|reboot|powerOff" &&
      out.graphs.shown && out.graphs.list.join() === "CPU=31% · app 5%/2,Memory=95% · app 9%/2,Space used=40%/1,Network: Tailscale=↓6.0 MB/s ↑6.0 MB/s/2,Network: Wi-Fi=↓1.2 MB/s ↑30 KB/s/2" && out.graphs.lines && /^One reading a second\./.test(out.graphs.note) && out.graphs24 && (out.graphsRed || []).join() === "Memory,Network: Tailscale" &&
      out.back.hash === "" && out.back.main && !out.back.settings && out.back.fits,
    JSON.stringify(out));
}

// An OAK camera whose own software crashes: started again by itself while Sentry mode is on (3
// times in 10 minutes, then left off, saying so); not while it's off (Sentry mode stood in for).
// The Kinect for Xbox One as a tile of "Several cameras" (a stand-in: SimulatedKinect, its frames
// a grey picture with a wall 2 m away and a box 850 mm away in the middle; MediaPipe's hand model
// in its tile stood in for by a hand in the middle, the body model by a person there): the picker
// lists it and it starts alone; its hand gets its place from the depth (850 mm ahead); a body is
// tracked with the Kinect's 25 joints, its hands' states and its lean, joints in the box from the
// depth and the rest inferred; its views (side by side twice as wide); night vision (its infrared
// picture, 512 x 424); a take keeps the hands with their places and the bodies, and saves the
// Kinect's depth and infrared (16-bit, lossless), its sound (4 channels and the beam) and each
// one's frame times beside it; the real body model loads in its worker.
async function checkKinect(js) {
  process.env.HAND_TRACKER_KINECT_SIMULATE = "1";
  try {
    await checkKinectSimulated(js);
  } finally {
    delete process.env.HAND_TRACKER_KINECT_SIMULATE;
  }
}
async function checkKinectSimulated(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
    const out = {};
    await MultiCamera.openPicker();
    await until(() => document.querySelector('#multiCamPicks input[value^="kinect:"]'), 5000);
    out.box = (document.querySelector('#multiCamPicks input[value^="kinect:"]') || {}).value || null;
    for (const b of document.querySelectorAll("#multiCamPicks input")) if (b.checked !== (b.value === out.box)) b.click();
    out.startAlone = !document.getElementById("multiCamStart").disabled && document.getElementById("multiCamStart").textContent;
    document.getElementById("multiCamCancel").click();
    await MultiCamera.start(["kinect:SIMULATED-KINECT"]);
    const frame = () => document.querySelector("#multiCamGrid iframe");
    const w = () => frame() && frame().contentWindow;
    await until(() => w() && w().Tile && w().HandTracker && w().Hands && MultiCamera._tiles()[0].status && MultiCamera._tiles()[0].status.fps > 0, 30000);
    // The hand model stood in for: a right hand in the middle of the picture (MediaPipe's own label, mirrored).
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.1],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.2],[-.045,-.23],[0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.1],[.065,-.135],[.07,-.16],[.075,-.18]];
    const tw = w();
    tw.Hands.prototype.send = async function () {
      tw.HandTracker._processResults({ multiHandLandmarks: [T.map(([x, y]) => ({ x: 0.5 + x * 0.6, y: 0.56 + y * 0.6, z: 0 }))], multiHandedness: [{ label: "Left", score: 0.95 }] });
    };
    const hand = await until(() => { const h = tw.Tile.hands()[0]; return h && h.distance ? h : null; });
    out.hand = hand && { side: hand.handedness, distance: hand.distance };
    // The body model stood in for: a person standing in the middle (MediaPipe's 33 landmarks).
    const P = { 0: [.5,.2], 7: [.47,.2], 8: [.53,.2], 11: [.42,.32], 12: [.58,.32], 13: [.38,.45], 14: [.62,.45], 15: [.36,.56], 16: [.64,.56], 17: [.355,.6], 18: [.645,.6],
      19: [.36,.61], 20: [.64,.61], 21: [.37,.59], 22: [.63,.59], 23: [.45,.62], 24: [.55,.62], 25: [.45,.78], 26: [.55,.78], 27: [.45,.93], 28: [.55,.93], 29: [.45,.95], 30: [.55,.95], 31: [.45,.97], 32: [.55,.97] };
    const pose = { landmarks: Array.from({ length: 33 }, (_, i) => [...(P[i] || [.5, .25]), 0, 0.95]), world: Array.from({ length: 33 }, (_, i) => [((P[i] || [.5, .25])[0] - 0.5) * 1.6, ((P[i] || [.5, .25])[1] - 0.62) * 1.6, 0]) };
    const realCreate = tw.BodyTracker.create;
    // The face model stood in for: a smiling face, mouth open, looking at the camera, at its head.
    tw.BodyTracker.setShapes(["eyeBlinkLeft", "eyeBlinkRight", "jawOpen", "mouthSmileLeft", "mouthSmileRight"]);
    const face = { box: [0.46, 0.15, 0.54, 0.25], points: { leftEye: [0.52, 0.19], rightEye: [0.48, 0.19], nose: [0.5, 0.21], mouthLeft: [0.52, 0.23], mouthRight: [0.48, 0.23] }, rotation: [5, -3, 1], shapes: [0.05, 0.05, 0.45, 0.8, 0.7] };
    tw.BodyTracker.create = () => ({ detect: async (img, t, o) => ({ poses: [pose], faces: o && o.faces ? [face] : [] }), error: () => "", close() {} });
    MultiCamera.setKinectSettings("kinect:SIMULATED-KINECT", { bodies: false, faces: false });
    MultiCamera.setKinectSettings("kinect:SIMULATED-KINECT", { bodies: true, faces: true });
    const bodies = await until(() => (tw.Tile.bodies().length ? tw.Tile.bodies() : null));
    const b = bodies && bodies[0];
    const j = (name) => b && b.joints.find((x) => x.name === name);
    await until(() => tw.Tile.bodies()[0] && tw.Tile.bodies()[0].face, 5000);
    const bf = tw.Tile.bodies()[0];
    out.body = b && { joints: b.joints.length, spineMid: j("SpineMid"), head: j("Head"), handRight: j("HandRight"), hands: b.hands, lean: b.lean, states: [...new Set(b.joints.map((x) => x.state))].sort().join(),
      face: bf && bf.face && { happy: bf.face.happy, mouthOpen: bf.face.mouthOpen, eyesClosed: bf.face.eyesClosed, lookingAway: bf.face.lookingAway, engaged: bf.face.engaged, rotation: bf.face.rotation } };
    // Its views: side by side, twice as wide.
    MultiCamera.setKinectSettings("kinect:SIMULATED-KINECT", { picture: "side" });
    out.side = await until(() => { const c = frame().contentDocument.getElementById("stage"); return c.width === 1920 && c.height === 540 ? c.width + "x" + c.height : null; }, 5000);
    MultiCamera.setKinectSettings("kinect:SIMULATED-KINECT", { picture: "color" });
    // Night vision: its infrared picture.
    MultiCamera.setKinectSettings("kinect:SIMULATED-KINECT", { night: "on" });
    out.night = await until(() => { const c = tw.HandTracker.getCamera(); return c.width === 512 && c.height === 424 && MultiCamera.remoteState().cameras[0].night ? "512x424 night" : null; }, 8000);
    MultiCamera.setKinectSettings("kinect:SIMULATED-KINECT", { night: "off" });
    await until(() => tw.HandTracker.getCamera().width === 960, 8000);
    out.state = MultiCamera.remoteState().cameras[0];
    out.settings = MultiCamera.kinectSettings("kinect:SIMULATED-KINECT");
    // Its own settings on this computer's pages: its tile's ⚙ (Bodies off, then on again, there)...
    const tileEl = document.querySelector("#multiCamGrid .multi-cam-tile"), panel = () => tileEl.querySelector(".multi-cam-set");
    tileEl.querySelector("button.gear").click();
    const bodiesBtn = () => panel().querySelector('button[data-csset="bodies"]');
    out.gear = { open: !panel().hidden, tracking: !!panel().querySelector('button[data-csset="tracking"]'), picture: !!panel().querySelector('select[data-csset="picture"]') };
    bodiesBtn().click();
    out.gear.off = MultiCamera.kinectSettings("kinect:SIMULATED-KINECT").bodies === false && !!(await until(() => (tw.Tile.bodies().length === 0 ? true : null), 3000)) && bodiesBtn().textContent === "Off";
    bodiesBtn().click();
    out.gear.on = MultiCamera.kinectSettings("kinect:SIMULATED-KINECT").bodies === true && !!(await until(() => (tw.Tile.bodies().length ? true : null), 5000)) && bodiesBtn().textContent === "On";
    tileEl.querySelector("button.gear").click();
    out.gear.closed = panel().hidden;
    // ... and the main page's Cameras card: it lists the Kinect, and its ⚙ changes the Kinect's settings.
    const card = document.getElementById("camerasCard");
    const cardGear = await until(() => document.querySelector('#camerasRows button[data-open="kinect:SIMULATED-KINECT"]'), 5000);
    out.card = { shown: !card.hidden, listed: !!cardGear };    if (cardGear) {
      cardGear.click();
      const sel = await until(() => document.querySelector('#camerasRows select[data-csid="kinect:SIMULATED-KINECT"][data-csset="picture"]'), 3000);
      if (sel) {
        sel.value = "blend";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        out.card.blend = !!(await until(() => (MultiCamera.kinectSettings("kinect:SIMULATED-KINECT").picture === "blend" ? true : null), 3000));
        MultiCamera.setKinectSettings("kinect:SIMULATED-KINECT", { picture: "color" });
      }
      document.querySelector('#camerasRows button[data-open="kinect:SIMULATED-KINECT"]').click();
    }
    // Its pictures stopping as it runs: it starts again by itself (the waits shortened here).
    const waits = MultiCamera._kinectAgain.slice();
    MultiCamera._kinectAgain.splice(0, waits.length, ...waits.map(() => 0.3));
    const pics = tw.Tile.status().pictures;
    await desktop.kinect.command("SIMULATED-KINECT", "stall");
    out.again = { note: await until(() => { const m = tw.document.getElementById("message").textContent; return /Starting it again/.test(m) ? m : null; }, 5000) };
    out.again.back = !!(await until(() => (MultiCamera._tiles()[0].oakState === "running" && tw.Tile.status().pictures > pics + 10 ? true : null), 15000));
    // One that's stopped answering: no starting again, it asks for a power cycle; Retry starts it.
    await desktop.kinect.command("SIMULATED-KINECT", "stuck");
    out.again.stuck = await until(() => { const m = tw.document.getElementById("message").textContent; return /power off and on/.test(m) ? m : null; }, 5000);
    await sleep(1500);
    out.again.stuckStayed = /power off and on/.test(tw.document.getElementById("message").textContent) && MultiCamera._tiles()[0].oakState === "error";
    document.querySelector("#multiCamGrid button.retry").click();
    out.again.retried = !!(await until(() => (MultiCamera._tiles()[0].oakState === "running" ? true : null), 15000));
    MultiCamera._kinectAgain.splice(0, waits.length, ...waits);
    // A take: hands with their places, bodies, and the Kinect's files saved beside it.
    const started = await MultiCamera.startRecording();
    await sleep(2000);
    const take = MultiCamera.stopRecording(true);
    const files = await MultiCamera.saveKinect("Kinect check");
    out.take = take && { started: started.ok, hands: take.hands.length, distance: (take.hands[0].frames.find((f) => f.distance_mm) || {}).distance_mm || null,
      bodies: take.bodies && take.bodies.map((x) => ({ camera: x.camera, joints: x.joints.length, frames: x.frames.length, first: x.frames[0] && x.frames[0].bodies[0] && x.frames[0].bodies[0].joints.length })) };
    out.files = files.map((f) => ({ kind: f.kind, name: f.path.split(/[\\\\/]/).pop(), times: f.times && f.times.split(/[\\\\/]/).pop(), frames: f.frames || null, path: f.path }));
    // The take's exports: the bodies as a table of their own, and in its MCAP file.
    try {
      // (With annotations, as the Recording Converter's Annotate puts them on a take: they go into its MCAP.)
      take.annotations = { format: "hand-tracker-annotations", segments: [{ id: "s1", parent: null, start: 0.5, end: 1.5, label: "Wave at the camera", description: "d", kind: "task", hands: 1, quality: { verdict: "ok" }, review: "approved" }] };
      const built = MotionExport.build(take, ["csv", "mcap"], "k");
      const table = built.find((f) => f.suffix === "-bodies");
      const mcap = Mcap.read(built.find((f) => f.ext === "mcap").data);
      const bodyCh = [...mcap.channels.entries()].find(([, c]) => /\\/bodies$/.test(c.topic));
      const stepCh = [...mcap.channels.entries()].find(([, c]) => c.topic === "/hand_tracker/annotations");
      const stepMsg = stepCh && mcap.messages.find((m) => m.channel === stepCh[0]);
      out.exported = { names: built.map((f) => f.suffix + "." + f.ext), rows: table ? table.data.trim().split("\\n").length - 1 : 0, columns: table ? table.data.split("\\n")[0].split(",").length : 0,
        faced: !!table && /,5,-3,1,0\\.75,0\\.05,0\\.05,0\\.45,0,1,/.test(table.data),
        topic: bodyCh ? bodyCh[1].topic : null, messages: bodyCh ? mcap.messages.filter((m) => m.channel === bodyCh[0]).length : 0,
        steps: stepCh ? mcap.messages.filter((m) => m.channel === stepCh[0]).length : 0, stepLabel: stepMsg ? new TextDecoder().decode(stepMsg.data).includes("Wave at the camera") : false };
    } catch (err) {
      out.exported = { error: String(err.message || err) };
    }
    // The real body model, in its worker: it loads and finds nobody in a grey picture.
    const bt = realCreate({ people: 2 });
    const grey = Object.assign(frame().contentDocument.createElement("canvas"), { width: 320, height: 240 });
    grey.getContext("2d").fillRect(0, 0, 320, 240);
    let k = 0;
    const found = await until(async () => { const p = await bt.detect(grey, ++k * 33, { people: 2, faces: 2 }); return p ? { poses: p.poses.length, faces: p.faces.length } : bt.error() ? { error: bt.error() } : null; }, 60000);
    out.realModel = found || { error: bt.error() || "no answer" };
    bt.close();
    MultiCamera.close();
    document.getElementById("motionDiscardBtn").click();
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  // The saved files: 16-bit lossless 512 x 424 videos, four-channel 16 kHz sound.
  const probe = (f) => String(spawnSync(exporter.ffmpegPath, ["-hide_banner", "-i", f], { encoding: "utf8" }).stderr || "");
  const kinds = Object.fromEntries((r.files || []).map((f) => [f.kind, f]));
  const depthInfo = kinds.depth ? probe(kinds.depth.path) : "", irInfo = kinds.ir ? probe(kinds.ir.path) : "", soundInfo = kinds.sound ? probe(kinds.sound.path) : "", beamInfo = kinds.beam ? probe(kinds.beam.path) : "";
  const timesOk = kinds.depth && kinds.depth.times && fs.existsSync(path.join(path.dirname(kinds.depth.path), kinds.depth.times)) &&
    fs.readFileSync(path.join(path.dirname(kinds.depth.path), kinds.depth.times), "utf8").trim().split("\n").length === kinds.depth.frames + 1;
  const near = (v, want, tol) => Math.abs(v - want) <= tol;
  check("Kinect (Several cameras): the picker lists it and it starts alone; its hand's place comes from the depth (850 mm ahead)",
    r.box === "kinect:SIMULATED-KINECT" && /Kinect/.test(r.startAlone || "") && r.hand && r.hand.side === "Right" && r.hand.distance && near(r.hand.distance[2], 850, 1) && Math.abs(r.hand.distance[0]) < 150,
    JSON.stringify({ box: r.box, startAlone: r.startAlone, hand: r.hand, error: r.error }));
  check("Kinect: a body with its 25 joints (the depth where it fits the body, the rest from the body model), each hand's state, its lean and its face (which way it looks, smiling, mouth open, engaged)",
    r.body && r.body.joints === 25 && r.body.spineMid && r.body.spineMid.state === "tracked" && near(r.body.spineMid.z, 850, 1) && r.body.head && r.body.head.z > 0 &&
      r.body.hands && r.body.hands.right === "open" && r.body.hands.left === "notTracked" && Array.isArray(r.body.lean) && /inferred/.test(r.body.states) && /tracked/.test(r.body.states) &&
      r.body.face && r.body.face.happy === 0.75 && r.body.face.mouthOpen === 0.45 && r.body.face.engaged === true && r.body.face.lookingAway === false && r.body.face.rotation[0] === 5,
    JSON.stringify(r.body || r));
  const g = r.gear || {}, cd = r.card || {}, ag = r.again || {};
  check("Kinect: its own settings on this computer's pages too: its tile's ⚙ (Bodies off and on again there) and the main page's Cameras card (it lists it; its ⚙ changes its picture)",
    g.open && g.tracking && g.picture && g.off && g.on && g.closed && cd.shown && cd.listed && cd.blend, JSON.stringify({ gear: r.gear, card: r.card, error: r.error }));
  check("Kinect: its pictures stopping as it runs, it starts again by itself; one that's stopped answering asks for a power cycle instead, and Retry starts it",
    /Starting it again/.test(ag.note || "") && ag.back === true && /power off and on/.test(ag.stuck || "") && ag.stuckStayed === true && ag.retried === true, JSON.stringify(r.again || r.error));
  check("Kinect: its views (side by side twice as wide) and night vision (its infrared picture), changed as it runs",
    r.side === "1920x540" && r.night === "512x424 night" && r.state && r.state.kinect === true && r.state.sound && Number.isFinite(r.state.sound.angle) && r.settings && r.settings.picture === "color",
    JSON.stringify({ side: r.side, night: r.night, state: r.state, settings: r.settings }));
  check("Kinect: a take keeps the hands with their places and the bodies, and saves its depth and infrared (16-bit, lossless, 512 x 424), its sound (4 channels, and the beam) and each one's frame times",
    r.take && r.take.started && r.take.hands >= 1 && r.take.distance && near(r.take.distance[2], 850, 1) && r.take.bodies && r.take.bodies[0].joints === 25 && r.take.bodies[0].frames > 5 && r.take.bodies[0].first === 25 &&
      /gray16le/.test(depthInfo) && /512x424/.test(depthInfo) && /ffv1/.test(depthInfo) && /gray16le/.test(irInfo) && /16000 Hz/.test(soundInfo) && /4 channels|4\.0|quad/.test(soundInfo) && /16000 Hz, (mono|1 channels)/.test(beamInfo) &&
      timesOk && (r.files || []).some((f) => f.kind === "direction") && (r.files || []).every((f) => /^Kinect check-(depth|infrared|sound|sound-beam|sound-direction)-[a-z0-9-]+.(mkv|wav|csv)$/.test(f.name)),
    JSON.stringify({ take: r.take, files: r.files, depth: depthInfo.split("\n").filter((l) => /Stream/.test(l)).join(" "), sound: soundInfo.split("\n").filter((l) => /Stream/.test(l)).join(" "), timesOk }));
  const ex = r.exported || {};
  check("Kinect: a take's bodies export as a table of their own (a row for each body on each frame, 25 joints' places and states) and in its MCAP file (each body's joints and bones)",
    ex.rows > 5 && ex.columns === 7 + 9 + 25 * 6 && ex.faced && ex.topic === "/hand_tracker/head/bodies" && ex.messages > 5 && (ex.names || []).includes("-bodies.csv"), JSON.stringify(ex));
  check("A take's annotations (Annotate) go into its MCAP file: each step on /hand_tracker/annotations", ex.steps === 1 && ex.stepLabel === true, JSON.stringify({ steps: ex.steps, stepLabel: ex.stepLabel }));
  check("Kinect: the body and face models (MediaPipe's pose and face landmarkers, up to six people) load in their worker", r.realModel && r.realModel.poses === 0 && r.realModel.faces === 0, JSON.stringify(r.realModel || r.error));
  // Its MCAP file (made after the take is saved): the depth as compressedDepth PNGs (16-bit grey),
  // the infrared as 16-bit PNGs, each at its frame's time, with the cameras' parameters.
  let mcapInfo = { error: "no MCAP file" };
  const dir = kinds.depth ? path.dirname(kinds.depth.path) : null;
  for (let i = 0; i < 60 && dir; i++) {
    const f = fs.readdirSync(dir).find((n) => /^Kinect check-kinect-[a-z0-9-]+\.mcap$/.test(n));
    if (f) {
      try {
        require("../mcap.js");
        const file = globalThis.Mcap.read(new Uint8Array(fs.readFileSync(path.join(dir, f))));
        const byTopic = {};
        for (const m of file.messages) {
          const topic = file.channels.get(m.channel).topic;
          (byTopic[topic] = byTopic[topic] || []).push(m);
        }
        const depthMsgs = Object.entries(byTopic).find(([t]) => /depth\/image_raw\/compressedDepth$/.test(t));
        // (sensor_msgs/CompressedImage in CDR: its header's time and frame id, then its format and data)
        const compressed = (d) => {
          const b = Buffer.from(d);
          let at = 4 + 8;
          const str = () => {
            at += (4 - ((at - 4) % 4)) % 4;
            const n = b.readUInt32LE(at);
            const v = b.toString("utf8", at + 4, at + 4 + n - 1);
            at += 4 + n;
            return v;
          };
          str();
          const format = str();
          at += (4 - ((at - 4) % 4)) % 4;
          const n = b.readUInt32LE(at);
          return { format, data: b.subarray(at + 4, at + 4 + n) };
        };
        const first = depthMsgs && compressed(depthMsgs[1][0].data);
        const png = first && Buffer.from(first.data).subarray(12);
        mcapInfo = { name: f, topics: Object.fromEntries(Object.entries(byTopic).map(([t, l]) => [t, l.length])), format: first && first.format,
          png16: !!png && png.subarray(1, 4).toString() === "PNG" && png[24] === 16 && png[25] === 0, sorted: file.messages.every((m, k, a) => k === 0 || a[k - 1].logTime <= m.logTime) };
      } catch (err) {
        mcapInfo = { error: err.message };
      }
      break;
    }
    await sleep(500);
  }
  const t = mcapInfo.topics || {};
  check("Kinect: its depth, infrared and their cameras' parameters in an MCAP file of their own beside the take (compressedDepth 16-bit PNGs, in time order)",
    t["/hand_tracker/head/kinect/depth/image_raw/compressedDepth"] === kinds.depth.frames && t["/hand_tracker/head/kinect/ir/image_raw/compressed"] === kinds.ir.frames &&
      t["/hand_tracker/head/kinect/depth/camera_info"] >= 1 && mcapInfo.format === "16UC1; compressedDepth png" && mcapInfo.png16 && mcapInfo.sorted,
    JSON.stringify(mcapInfo));
}

// A Kinect for Xbox 360 as a tile of "Several cameras" (a stand-in: SimulatedKinect with its id
// "360-…", 640 x 480 pictures, a wall 2 m away and a box 850 mm away in the middle; MediaPipe's hand
// model in its tile stood in for by a hand in the middle): the picker lists it as one and it starts
// alone; its hand's place comes from the depth; its tilt motor and light change as it runs and its
// tilt sensor says so; night vision is its infrared picture; its ⚙ has its own settings (no Xbox One
// ones); a take saves its 640 x 480 depth and infrared.
async function checkKinect360(js) {
  process.env.HAND_TRACKER_KINECT_SIMULATE = "360";
  try {
    await checkKinect360Simulated(js);
  } finally {
    delete process.env.HAND_TRACKER_KINECT_SIMULATE;
  }
}
async function checkKinect360Simulated(js) {
  const ID = "kinect:360-SIMULATED360";
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
    const out = {}, ID = ${JSON.stringify(ID)};
    await MultiCamera.openPicker();
    await until(() => document.querySelector('#multiCamPicks input[value^="kinect:"]'), 5000);
    const box = document.querySelector('#multiCamPicks input[value^="kinect:"]');
    out.box = box ? box.value : null;
    out.label = box ? box.closest("label").textContent.trim() : null;
    for (const b of document.querySelectorAll("#multiCamPicks input")) if (b.checked !== (b.value === out.box)) b.click();
    out.startAlone = !document.getElementById("multiCamStart").disabled && document.getElementById("multiCamStart").textContent;
    document.getElementById("multiCamCancel").click();
    await MultiCamera.start([ID]);
    const frame = () => document.querySelector("#multiCamGrid iframe");
    const w = () => frame() && frame().contentWindow;
    await until(() => w() && w().Tile && w().HandTracker && w().Hands && MultiCamera._tiles()[0].status && MultiCamera._tiles()[0].status.fps > 0, 30000);
    const tw = w();
    out.camera = tw.HandTracker.getCamera().width + "x" + tw.HandTracker.getCamera().height;
    out.tileLabel = MultiCamera.remoteState().cameras[0].label;
    // The hand model stood in for: a right hand in the middle of the picture (MediaPipe's own label, mirrored).
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.1],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.2],[-.045,-.23],[0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.1],[.065,-.135],[.07,-.16],[.075,-.18]];
    tw.Hands.prototype.send = async function () {
      tw.HandTracker._processResults({ multiHandLandmarks: [T.map(([x, y]) => ({ x: 0.5 + x * 0.6, y: 0.56 + y * 0.6, z: 0 }))], multiHandedness: [{ label: "Left", score: 0.95 }] });
    };
    const hand = await until(() => { const h = tw.Tile.hands()[0]; return h && h.distance ? h : null; });
    out.hand = hand && { side: hand.handedness, distance: hand.distance };
    // Its tilt motor and its light, as it runs: its tilt sensor says where it is.
    out.motionBefore = MultiCamera.kinectSettings(ID).motion;
    MultiCamera.setKinectSettings(ID, { tilt: -10 });
    out.tilted = await until(() => { const m = MultiCamera.kinectSettings(ID).motion; return m && m.tilt === -10 ? m : null; }, 5000);
    MultiCamera.setKinectSettings(ID, { light: "blink-red-yellow" });
    out.light = await until(() => { const m = MultiCamera.kinectSettings(ID).motion; return m && m.light === "blink-red-yellow" ? m.light : null; }, 5000);
    // Its ⚙: its own settings, none of the Kinect for Xbox One's.
    const tileEl = document.querySelector("#multiCamGrid .multi-cam-tile"), panel = () => tileEl.querySelector(".multi-cam-set");
    tileEl.querySelector("button.gear").click();
    const has = (k) => !!panel().querySelector('[data-csset="' + k + '"]');
    const size = panel().querySelector('select[data-csset="size"]');
    out.gear = { tilt: has("tilt"), light: has("light"), range: has("range"), bodies: has("bodies"), sizes: size ? [...size.options].map((o) => o.value).join() : null,
      xboxOne: ["processing", "filters", "led", "exposure"].filter(has), sensor: /tilt sensor: tilted -10/.test(panel().textContent) };
    const tiltSel = panel().querySelector('select[data-csset="tilt"]');
    if (tiltSel) {
      tiltSel.value = "15";
      tiltSel.dispatchEvent(new Event("change", { bubbles: true }));
      out.gear.tiltChosen = !!(await until(() => { const m = MultiCamera.kinectSettings(ID).motion; return MultiCamera.kinectSettings(ID).tilt === 15 && m && m.tilt === 15 ? true : null; }, 5000));
    }
    tileEl.querySelector("button.gear").click();
    // Night vision: its infrared picture (the same size).
    MultiCamera.setKinectSettings(ID, { night: "on" });
    out.night = await until(() => { const c = tw.HandTracker.getCamera(); return c.width === 640 && c.height === 480 && MultiCamera.remoteState().cameras[0].night ? "640x480 night" : null; }, 8000);
    out.state = MultiCamera.remoteState().cameras[0];
    // A take by night: its depth and infrared, and its sound.
    const started = await MultiCamera.startRecording();
    await sleep(1500);
    const take = MultiCamera.stopRecording(true);
    const files = await MultiCamera.saveKinect("Kinect 360 check");
    out.take = take && { started: started.ok, hands: take.hands.length };
    out.files = files.map((f) => ({ kind: f.kind, name: f.path.split(/[\\\\/]/).pop(), frames: f.frames || null, path: f.path }));
    MultiCamera.setKinectSettings(ID, { night: "auto", tilt: 0, light: "green" });
    MultiCamera.close();
    document.getElementById("motionDiscardBtn").click();
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const probe = (f) => String(spawnSync(exporter.ffmpegPath, ["-hide_banner", "-i", f], { encoding: "utf8" }).stderr || "");
  const kinds = Object.fromEntries((r.files || []).map((f) => [f.kind, f]));
  const depthInfo = kinds.depth ? probe(kinds.depth.path) : "", irInfo = kinds.ir ? probe(kinds.ir.path) : "";
  const g = r.gear || {};
  check("Kinect for Xbox 360 (Several cameras): the picker lists it as one and it starts alone, 640 x 480; its hand's place comes from the depth (850 mm ahead)",
    r.box === ID && /Kinect for Xbox 360/.test(r.label || "") && /Kinect/.test(r.startAlone || "") && r.camera === "640x480" && /Kinect for Xbox 360/.test(r.tileLabel || "") &&
      r.hand && r.hand.side === "Right" && r.hand.distance && Math.abs(r.hand.distance[2] - 850) <= 1,
    JSON.stringify({ box: r.box, label: r.label, startAlone: r.startAlone, camera: r.camera, tileLabel: r.tileLabel, hand: r.hand, error: r.error }));
  check("Kinect for Xbox 360: its tilt motor and light change as it runs (tilted to -10°, then 15° from its ⚙), its tilt sensor says which way is down",
    r.motionBefore && r.motionBefore.tilt === 0 && r.tilted && r.tilted.tilt === -10 && Array.isArray(r.tilted.accel) && r.tilted.accel[2] < -1.5 && r.light === "blink-red-yellow" && g.tiltChosen === true,
    JSON.stringify({ before: r.motionBefore, tilted: r.tilted, light: r.light, tiltChosen: g.tiltChosen }));
  check("Kinect for Xbox 360: its ⚙ has its own settings (its tilt, light, depth range and 640 x 480 or 1280 x 960) and none of the Kinect for Xbox One's, and shows its tilt sensor",
    g.tilt && g.light && g.range && g.bodies && g.sizes === "640x480,1280x960" && Array.isArray(g.xboxOne) && g.xboxOne.length === 0 && g.sensor, JSON.stringify(g));
  check("Kinect for Xbox 360: night vision is its infrared picture; a take saves its depth and infrared (16-bit, lossless, 640 x 480) and its sound",
    r.night === "640x480 night" && r.state && r.state.kinect === true && r.take && r.take.started && /gray16le/.test(depthInfo) && /640x480/.test(depthInfo) && /ffv1/.test(depthInfo) &&
      /gray16le/.test(irInfo) && /640x480/.test(irInfo) && !!kinds.sound,
    JSON.stringify({ night: r.night, take: r.take, files: (r.files || []).map((f) => f.name), depth: depthInfo.split("\n").filter((l) => /Stream/.test(l)).join(" "), error: r.error }));
}

// The Kinect for Xbox 360's helper: on Windows, Kinect360Helper.cs built (as the app builds it) against
// a stand-in for the Kinect SDK 1.8's library (scripts/fake-kinect18.cs: made-up frames, one person,
// a tone) and run: its own check, its list, and a few seconds of it (colour, then infrared, recording,
// its tilt); on Linux and the Mac, where it's been built here (kinect/build-kinect360.sh), its own check.
async function checkKinect360Helper() {
  const { readMessages } = require("../electron/oak.js");
  const heads = (exe, args) => readMessages(Buffer.from(spawnSync(exe, args, { encoding: "buffer", timeout: 30000 }).stdout || [])).messages.map((m) => m.header);
  if (process.platform !== "win32") {
    const exe = path.join(__dirname, "..", "kinect", "bin", `${process.platform === "darwin" ? "mac" : "linux"}-${process.arch}`, "kinect360-helper");
    if (!fs.existsSync(exe)) return; // (built by GitHub's Linux and Mac jobs: they check it)
    const st = heads(exe, ["--selftest"])[0] || {};
    return check("Kinect for Xbox 360 helper: its own check passes", st.ok === true, JSON.stringify(st));
  }
  const fw = ["Framework64", "Framework"].map((d) => path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", d, "v4.0.30319")).find((d) => fs.existsSync(path.join(d, "csc.exe")));
  if (!fw) return check("Kinect for Xbox 360 helper (Windows): .NET Framework 4's compiler is here", false, "no csc.exe");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-kinect360-"));
  const csc = (args) => spawnSync(path.join(fw, "csc.exe"), ["-nologo", ...args], { encoding: "utf8", timeout: 120000 });
  const lib = csc(["-target:library", `-out:${path.join(dir, "Microsoft.Kinect.dll")}`, path.join(__dirname, "fake-kinect18.cs")]);
  const exe = path.join(dir, "kinect360-helper.exe");
  const built = csc(["-optimize", "-platform:x64", "-unsafe", `-out:${exe}`, `-r:${path.join(dir, "Microsoft.Kinect.dll")}`, `-r:${path.join(fw, "WPF", "PresentationCore.dll")}`,
    `-r:${path.join(fw, "WPF", "WindowsBase.dll")}`, `-r:${path.join(fw, "System.Xaml.dll")}`, path.join(__dirname, "..", "kinect", "Kinect360Helper.cs")]);
  if (!fs.existsSync(exe)) return check("Kinect for Xbox 360 helper (Windows): it builds", false, String(lib.stdout + built.stdout).slice(0, 800));
  const st = heads(exe, ["--selftest"])[0] || {}, list = heads(exe, ["--list"])[0] || {};
  // A few seconds of it: colour, then (recording, tilted) its infrared.
  const seen = await new Promise((resolve) => {
    const p = spawn(exe, ["--source", "color", "--tilt", "5"]);
    let buf = Buffer.alloc(0);
    const s = { color: 0, infrared: 0, raw: 0, rawIr: 0, rawcolor: 0, audio: 0, beam: 0, tilts: [], running: null };
    p.stdout.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const { messages, rest } = readMessages(buf);
      buf = Buffer.from(rest);
      for (const m of messages) {
        const h = m.header, part = (n) => (h.parts && h.parts[n] ? h.parts[n] : null);
        if (h.status === "running") s.running = { model: h.model, size: h.size, mics: h.mics, motor: h.motor };
        else if (h.kind === "frame") {
          s[h.source]++;
          s.tilts.push(h.tilt);
          s.size = [h.w, h.h];
          s.accel = h.accel;
          if (part("depth")) s.centre = m.jpeg.readUInt16LE(part("depth")[0] + (120 * 320 + 160) * 2);
          if (part("body")) s.joints = JSON.parse(m.jpeg.subarray(part("body")[0], part("body")[0] + part("body")[1]).toString())[0].joints.length;
        } else if (h.kind === "raw") (s.raw++, part("ir") && s.rawIr++, (s.rawSize = [h.w, h.h]));
        else if (h.kind === "rawcolor") s.rawcolor++;
        else if (h.kind === "audio") (s.audio++, part("beam") && (s.beam += part("beam")[1]));
      }
    });
    const say = (l) => p.stdin.write(l + "\n");
    setTimeout(() => (say("record on"), say("rawcolor on"), say("tilt -10")), 1500);
    setTimeout(() => say("source infrared"), 3000);
    setTimeout(() => say("quit"), 5000);
    const timer = setTimeout(() => p.kill(), 15000);
    p.on("close", () => (clearTimeout(timer), resolve(s)));
  });
  fs.rmSync(dir, { recursive: true, force: true });
  check("Kinect for Xbox 360 helper (Windows): it builds against the Kinect SDK 1.8's library, and its own check passes (the pictures turned back, its infrared brightened, the depth's range)",
    st.ok === true && Array.isArray(list.devices) && list.devices.length === 1 && list.devices[0].name === "Kinect for Xbox 360", JSON.stringify({ selftest: st, list }));
  check("Kinect for Xbox 360 helper (Windows): it streams its colour picture, then its infrared, 640 x 480 with the depth lined up (850 mm in the middle) and a body's 25 joints; its tilt moves (5° then -10°, the tilt sensor too); a take's depth, infrared, colour and sound come while it records",
    seen.running && seen.running.model === "360" && seen.running.motor === true && seen.color > 20 && seen.infrared > 20 && seen.size && seen.size.join() === "640,480" && seen.centre === 850 &&
      seen.joints === 25 && seen.tilts.includes(5) && seen.tilts[seen.tilts.length - 1] === -10 && seen.accel && seen.accel[2] < -1.5 && seen.raw > 20 && seen.rawIr > 10 && seen.rawSize.join() === "640,480" &&
      seen.rawcolor > 5 && seen.audio > 20 && seen.beam > 10000,
    JSON.stringify({ ...seen, tilts: [...new Set(seen.tilts)] }));
}

// The Kinect's Linux helper, where it's been built here (kinect/build-linux.sh): its own check
// passes (the pictures turned back, depth lined up with colour, the microphones' delays).
async function checkKinectHelper() {
  const exe = path.join(__dirname, "..", "kinect", "bin", `linux-${process.arch}`, "kinect2-helper");
  if (process.platform !== "linux" || !fs.existsSync(exe)) return; // (built on Linux only: GitHub's Linux job checks it)
  const run = spawnSync(exe, ["--selftest"], { encoding: "latin1", timeout: 30000 });
  check("Kinect helper: its own check passes", /"ok":true/.test(run.stdout || ""), String(run.stdout || run.error || "").replace(/[^\x20-\x7e]/g, "").slice(0, 400));
}

// A PlayStation 4 camera as a tile of "Several cameras" (a stand-in: SimulatedPs4Camera, its left
// lens's picture grey, a wall 2 m away and a box 850 mm away in the middle; MediaPipe's hand model
// in its tile stood in for by a hand in the middle): the picker lists it and it starts alone; its
// hand gets its place from the depth; its views (side by side twice as wide, merged as wide as one
// lens) and its picture size (it starts again) change as it runs; its settings under its tile's ⚙
// and in the main page's Cameras card; a take keeps the hands with their places.
async function checkPs4Camera(js) {
  process.env.HAND_TRACKER_PS4CAM_SIMULATE = "1";
  try {
    await checkPs4CameraSimulated(js);
  } finally {
    delete process.env.HAND_TRACKER_PS4CAM_SIMULATE;
  }
}
async function checkPs4CameraSimulated(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
    const out = {}, ID = "ps4:0-1";
    await MultiCamera.openPicker();
    await until(() => document.querySelector('#multiCamPicks input[value^="ps4:"]'), 5000);
    out.box = (document.querySelector('#multiCamPicks input[value^="ps4:"]') || {}).value || null;
    for (const b of document.querySelectorAll("#multiCamPicks input")) if (b.checked !== (b.value === out.box)) b.click();
    out.startAlone = !document.getElementById("multiCamStart").disabled && document.getElementById("multiCamStart").textContent;
    document.getElementById("multiCamCancel").click();
    MultiCamera.setPs4Settings(ID, { picture: "left", depth: true, size: "1280x800" });
    await MultiCamera.start([ID]);
    const frame = () => document.querySelector("#multiCamGrid iframe");
    const w = () => frame() && frame().contentWindow;
    await until(() => w() && w().Tile && w().HandTracker && w().Hands && MultiCamera._tiles()[0].status && MultiCamera._tiles()[0].status.fps > 0, 30000);
    out.label = document.querySelector("#multiCamGrid .lbl").textContent;
    // The hand model stood in for: a right hand in the middle of the picture (MediaPipe's own label, mirrored).
    const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.1],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.2],[-.045,-.23],[0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.1],[.065,-.135],[.07,-.16],[.075,-.18]];
    const tw = w();
    tw.Hands.prototype.send = async function () {
      tw.HandTracker._processResults({ multiHandLandmarks: [T.map(([x, y]) => ({ x: 0.5 + x * 0.6, y: 0.56 + y * 0.6, z: 0 }))], multiHandedness: [{ label: "Left", score: 0.95 }] });
    };
    const hand = await until(() => { const h = tw.Tile.hands()[0]; return h && h.distance ? h : null; });
    out.hand = hand && { side: hand.handedness, distance: hand.distance };
    // Its views: both lenses side by side, twice as wide; merged, one lens's size.
    const stage = () => frame().contentDocument.getElementById("stage");
    MultiCamera.setPs4Settings(ID, { picture: "side" });
    out.side = await until(() => (stage().width === 2560 && stage().height === 800 ? "2560x800" : null), 5000);
    MultiCamera.setPs4Settings(ID, { picture: "merged" });
    out.merged = await until(() => (stage().width === 1280 && stage().height === 800 ? "1280x800" : null), 5000);
    // Its picture size: smaller, started again with it.
    MultiCamera.setPs4Settings(ID, { size: "640x400", picture: "left" });
    out.small = await until(() => (tw.HandTracker.getCamera().width === 640 && MultiCamera._tiles()[0].oakState === "running" ? "640x400" : null), 10000);
    out.state = MultiCamera.remoteState().cameras[0];
    // Its own settings: its tile's ⚙ (Depth off, then on again, there; its firmware's Choose…) ...
    const tileEl = document.querySelector("#multiCamGrid .multi-cam-tile"), panel = () => tileEl.querySelector(".multi-cam-set");
    tileEl.querySelector("button.gear").click();
    const depthBtn = () => panel().querySelector('button[data-csset="depth"]');
    out.gear = { open: !panel().hidden, picture: !!panel().querySelector('select[data-csset="picture"]'), firmware: !!panel().querySelector("button[data-csfirmware]") };
    depthBtn().click();
    out.gear.off = MultiCamera.ps4Settings(ID).depth === false && depthBtn().textContent === "Off";
    depthBtn().click();
    out.gear.on = MultiCamera.ps4Settings(ID).depth === true && depthBtn().textContent === "On";
    tileEl.querySelector("button.gear").click();
    // ... and the main page's Cameras card: it lists the camera, and its ⚙ changes its picture.
    const cardGear = await until(() => document.querySelector('#camerasRows button[data-open="' + ID + '"]'), 5000);
    out.card = { listed: !!cardGear };
    if (cardGear) {
      cardGear.click();
      const sel = await until(() => document.querySelector('#camerasRows select[data-csid="' + ID + '"][data-csset="picture"]'), 3000);
      if (sel) {
        sel.value = "anaglyph";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        out.card.anaglyph = !!(await until(() => (MultiCamera.ps4Settings(ID).picture === "anaglyph" ? true : null), 3000));
      }
      document.querySelector('#camerasRows button[data-open="' + ID + '"]').click();
    }
    // A take: the hands with their places.
    await until(() => tw.Tile.hands()[0] && tw.Tile.hands()[0].distance, 5000);
    const started = await MultiCamera.startRecording();
    await sleep(1500);
    const take = MultiCamera.stopRecording(true);
    out.take = take && { started: started.ok, hands: take.hands.length, distance: (take.hands[0] && (take.hands[0].frames.find((f) => f.distance_mm) || {}).distance_mm) || null };
    MultiCamera.close();
    document.getElementById("motionDiscardBtn").click();
    MultiCamera.setPs4Settings(ID, null);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const near = (v, want, tol) => Math.abs(v - want) <= tol;
  check("PS4 camera (Several cameras): the picker lists it and it starts alone; its hand's place comes from its depth (850 mm ahead)",
    r.box === "ps4:0-1" && /PS4 camera/.test(r.startAlone || "") && /PlayStation 4 camera/.test(r.label || "") && r.hand && r.hand.side === "Right" && r.hand.distance && near(r.hand.distance[2], 850, 1) && Math.abs(r.hand.distance[0]) < 150,
    JSON.stringify({ box: r.box, startAlone: r.startAlone, label: r.label, hand: r.hand, error: r.error }));
  const g = r.gear || {}, cd = r.card || {};
  check("PS4 camera: its views (both lenses side by side twice as wide, merged as one) and its picture size (it starts again) change as it runs; its settings under its tile's ⚙ and in the main page's Cameras card",
    r.side === "2560x800" && r.merged === "1280x800" && r.small === "640x400" && r.state && r.state.ps4 === true && g.open && g.picture && g.firmware && g.off && g.on && cd.listed && cd.anaglyph,
    JSON.stringify({ side: r.side, merged: r.merged, small: r.small, state: r.state, gear: r.gear, card: r.card, error: r.error }));
  check("PS4 camera: a take keeps the hands with their places", r.take && r.take.started && r.take.hands >= 1 && r.take.distance && near(r.take.distance[2], 850, 1), JSON.stringify(r.take || r.error));
}

// The PS4 camera's helper itself (ps4cam/ps4cam_helper.py), where this computer has the Python the
// app keeps for OAK cameras: on made-up stereo pictures (a square 1019 mm away), each view's
// picture its size, the left lens's picture with it only where the view's doesn't have it (side
// by side, merged), and the square's depth right.
async function checkPs4Helper() {
  const python = path.join(app.getPath("appData"), "Hand Tracker", "oak", "python-env", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (!fs.existsSync(python)) return; // (OAK support isn't set up here)
  const { readMessages } = require("../electron/oak.js");
  const { nativeImage } = require("electron");
  const helper = path.join(__dirname, "..", "ps4cam", "ps4cam_helper.py");
  const sizes = {};
  for (const view of ["side", "merged", "depth-side", "anaglyph"]) {
    const proc = require("child_process").spawn(python, ["-u", helper, "--simulate", "--view", view, "--depth"], { windowsHide: true });
    const got = await new Promise((resolve) => {
      let buf = Buffer.alloc(0), frames = 0;
      const timer = setTimeout(() => resolve(null), 20000);
      proc.stdout.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        const { messages, rest } = readMessages(buf);
        buf = Buffer.from(rest);
        for (const m of messages) {
          if (m.header.kind === "frame" && ++frames === 5) {
            clearTimeout(timer);
            resolve(m);
          }
        }
      });
    });
    proc.kill();
    if (!got) {
      sizes[view] = null;
      continue;
    }
    const h = got.header, part = (name) => got.jpeg.subarray(h.parts[name][0], h.parts[name][0] + h.parts[name][1]);
    const shown = nativeImage.createFromBuffer(part("shown")).getSize(), left = h.parts.jpeg ? nativeImage.createFromBuffer(part("jpeg")).getSize() : null;
    const depth = part("depth"), mm = [];
    for (let i = 0; i < h.map.w * h.map.h; i++) mm.push(depth.readUInt16LE(i * 2));
    const known = mm.filter((v) => v > 0).sort((a, b) => a - b);
    sizes[view] = { shown: `${shown.width}x${shown.height}`, left: left && `${left.width}x${left.height}`, depth: known.length ? known[known.length >> 1] : 0 };
  }
  check("PS4 camera helper: on made-up stereo pictures each view's picture is its size (side by side twice as wide), with the left lens's picture only when the view's doesn't have it (red/cyan, not side by side or merged), and the depth is right (1019 mm)",
    sizes.side && sizes.side.shown === "2560x800" && sizes.side.left === null && sizes.merged && sizes.merged.shown === "1280x800" && sizes.merged.left === null &&
      sizes["depth-side"] && sizes["depth-side"].shown === "2560x800" && sizes["depth-side"].left === null && sizes.anaglyph && sizes.anaglyph.shown === "1280x800" && sizes.anaglyph.left === "1280x800" &&
      Object.values(sizes).every((v) => v && Math.abs(v.depth - 1019) <= 5),
    JSON.stringify(sizes));
}

// Where the Kinect's sound comes from (electron/kinect.js's Beam, on made-up sound): a steady hum
// heard by all four microphones (the Kinect's own, louder at the first) isn't placed; a sound
// above it reaching each microphone a sample after the one before is, and on the other side the
// other way; once it's quiet again, nothing's placed (the dial's needle goes).
function checkKinectSound() {
  const { Beam } = require("../electron/kinect.js");
  let seed = 7, t = 0;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5;
  const chunk = (loud, step = 1) => {
    const src = Array.from({ length: 1616 }, rnd), ch = [0, 1, 2, 3].map(() => new Float32Array(1600));
    for (let i = 0; i < 1600; i++, t++)
      for (let m = 0; m < 4; m++) ch[m][i] = (m ? 0.002 : 0.01) * Math.sin((2 * Math.PI * 163 * (t - 2 * m)) / 16000) + 0.0003 * rnd() + (loud ? 0.05 * src[i + 8 - m * step] : 0);
    return ch;
  };
  const b = new Beam(), out = {};
  for (let k = 0; k < 40; k++) b.update(chunk(false));
  out.hum = { active: b.active, d3: +b.delays[3].toFixed(2) };
  for (let k = 0; k < 6; k++) b.update(chunk(true, 1));
  out.right = { active: b.active, delays: b.delays.slice(1).map((d) => +d.toFixed(2)), angle: +b.angle.toFixed(1) };
  for (let k = 0; k < 12; k++) b.update(chunk(false));
  out.quiet = { active: b.active };
  for (let k = 0; k < 6; k++) b.update(chunk(true, -1));
  out.left = { active: b.active, angle: +b.angle.toFixed(1) };
  check("Kinect's sound: the steady hum isn't placed; a sound above it is (each microphone a sample later: about 19° one way, then the other); quiet again, nothing is",
    !out.hum.active && out.hum.d3 === 0 && out.right.active && Math.abs(out.right.delays[0] - 1) < 0.2 && Math.abs(out.right.delays[2] - 3) < 0.3 && out.right.angle > 15 && !out.quiet.active && out.left.active && out.left.angle < -15,
    JSON.stringify(out));
}

// A camera's own settings: remote recording's page (remote-client.js, for the phones), this
// computer's pages (camera-settings.js) and what the rig takes (electron/remote-record.js) have
// the same choices and switches.
function checkCameraSettingsTables() {
  const vm = require("vm");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const take = (src, name) => {
    const m = src.match(new RegExp(`const ${name} = ([\\[{][\\s\\S]*?[\\]}]);\\r?\\n`)); // (Windows' line endings too)
    return m ? vm.runInNewContext(`(${m[1]})`) : null;
  };
  const box = { window: {} };
  vm.runInNewContext(read("camera-settings.js"), box);
  const here = box.window.CameraSettings, page = read("remote-client.js"), rig = read("electron/remote-record.js");
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const out = {
    kinectChoices: same(take(page, "KINECT_CHOICES"), here.KINECT_CHOICES), kinectSwitches: same(take(page, "KINECT_SWITCHES"), here.KINECT_SWITCHES),
    oakChoices: same(take(page, "OAK_CHOICES"), here.OAK_CHOICES), oakSwitches: same(take(page, "OAK_SWITCHES"), here.OAK_SWITCHES),
    ps4Choices: same(take(page, "PS4_CHOICES"), here.PS4_CHOICES), ps4Switches: same(take(page, "PS4_SWITCHES"), here.PS4_SWITCHES),
    webcamChoices: same(take(page, "WEBCAM_CHOICES"), here.WEBCAM_CHOICES), webcamSwitches: same(take(page, "WEBCAM_SWITCHES"), here.WEBCAM_SWITCHES),
    webcamControls: same(take(page, "WEBCAM_CONTROLS"), here.WEBCAM_CONTROLS), webcamAuto: same(take(page, "WEBCAM_AUTO"), here.WEBCAM_AUTO),
  };
  out.secondLook = !!take(page, "SECOND_LOOK") && same(take(page, "SECOND_LOOK"), take(read("camera-settings.js"), "SECOND_LOOK"));
  // (A Kinect for Xbox 360's own sizes and save-colour label are the same settings, "size" and "saveColor", to the rig.)
  const rigChoices = take(rig, "KINECT_CHOICES") || {}, rigSwitches = take(rig, "KINECT_SWITCHES") || [];
  const values = (k) => here.KINECT_CHOICES[k][1].map(([v]) => v);
  out.rigChoices = Object.keys(here.KINECT_CHOICES).filter((k) => !/360$/.test(k)).every((k) => same(rigChoices[k], k === "size" ? [...values("size"), ...values("size360")] : values(k)));
  out.rigSwitches = same([...rigSwitches].sort(), Object.keys(here.KINECT_SWITCHES).filter((k) => !/360$/.test(k)).sort());
  const rigPs4 = take(rig, "PS4_CHOICES") || {}, rigPs4Switches = take(rig, "PS4_SWITCHES") || [];
  out.rigPs4Choices = same(Object.keys(rigPs4), Object.keys(here.PS4_CHOICES)) && Object.entries(here.PS4_CHOICES).every(([k, [, options]]) => same(rigPs4[k], options.map(([v]) => v)));
  out.rigPs4Switches = same([...rigPs4Switches].sort(), Object.keys(here.PS4_SWITCHES).sort());
  // (a webcam's own: every USB camera's, 2026-11-30)
  const rigWebcam = take(rig, "WEBCAM_CHOICES") || {}, rigWebcamSwitches = take(rig, "WEBCAM_SWITCHES") || [], rigWebcamControls = take(rig, "WEBCAM_CONTROLS") || {};
  out.rigWebcamChoices = same(Object.keys(rigWebcam), Object.keys(here.WEBCAM_CHOICES)) && Object.entries(here.WEBCAM_CHOICES).every(([k, [, options]]) => same(rigWebcam[k], options.map(([v]) => v)));
  out.rigWebcamSwitches = same([...rigWebcamSwitches].sort(), Object.keys(here.WEBCAM_SWITCHES).sort());
  out.rigWebcamControls = same(Object.keys(rigWebcamControls).sort(), [...Object.keys(here.WEBCAM_CONTROLS), ...Object.keys(here.WEBCAM_AUTO)].sort());
  check("A camera's own settings: remote recording's page, this computer's pages and what the rig takes have the same choices and switches", Object.values(out).every(Boolean), JSON.stringify(out));
}

// Annotating's arithmetic (annotate-core.js): where the hands suggest a step changes (a hand that
// comes, moves, stops and goes), Claude's steps made end to end with their ends moved to those
// cuts, the stretches' steps joined, each step's picture verdict and hands, and the useful footage.
function checkAnnotateCore() {
  const A = require("../annotate-core.js");
  // A hand in sight from 5 s to 50 s, moving from 10 s to 30 s.
  const frames = [], ee = [];
  for (let t = 5; t < 50; t += 1 / 15) {
    const x = t >= 10 && t < 30 ? 0.5 + 0.2 * Math.sin(t * 3) : 0.5;
    frames.push({ t, joints: [] });
    ee.push([t, x, 0.5, 0]);
  }
  const take = { duration: 70, hands: [{ handedness: "Head Right", frames, trajectories: { end_effector: ee } }] };
  const track = A.handTrack(take, "Head");
  const cuts = A.candidateCuts(track);
  const steps = A.cleanSteps([{ start: 0, end: 9.2, label: "Reach for the blocks", description: "d", kind: "task" }, { start: 9.2, end: 31, label: "Stack the blocks", description: "d", kind: "task" },
    { start: 31, end: 60, label: "Transition or idle", description: "d", kind: "idle" }, { start: 50, end: 49, label: "backwards", kind: "task" }], 0, 60, cuts);
  const joined = A.joinSteps([steps, A.cleanSteps([{ start: 60, end: 70, label: "transition or idle", description: "d", kind: "idle" }], 60, 70, cuts)]);
  const samples = Array.from({ length: 140 }, (_, i) => ({ t: i / 2, mean: i >= 40 && i < 60 ? 10 : 120, sharp: 400 }));
  const q = A.cameraQuality(samples, { duration: 70 });
  const sq = A.stepQuality({ start: 20, end: 30 }, samples), sqOk = A.stepQuality({ start: 0, end: 10 }, samples);
  const segs = joined.map((s) => ({ ...s, hands: A.handsShare(s, track) }));
  const u = A.useful(70, segs);
  const out = { cuts, steps: steps.map((s) => [s.start, s.end, s.label]), joined: joined.map((s) => [s.start, s.end]), q: { bad: q.bad, dark: q.dark, verdict: q.verdict, longest: q.longestBad }, sq, sqOk, hands: segs.map((s) => s.hands), u };
  check("Annotate's arithmetic: cuts where the hands come, move, stop and go; steps end to end with ends moved to those cuts; stretches joined; picture and hands per step; the useful footage",
    cuts.length === 4 && [5, 10, 30, 50].every((c, i) => Math.abs(cuts[i] - c) <= 0.5) && steps.length === 3 && steps[1].start === cuts[1] && steps[1].end === cuts[2] && steps[2].end === 60 && joined.length === 3 && joined[2].end === 70 &&
      q.dark === 0.143 && q.verdict === "flag" && q.longestBad === 10 && sq.verdict === "reject" && sqOk.verdict === "ok" && segs[1].hands === 1 && u.recorded === 70 && Math.abs(u.useful - 25) < 0.6 && u.handsOut > 0,
    JSON.stringify(out));
  // The body's posture (a take's motion sensor, imu-body.js): cuts where it starts walking, ends a turn, bends
  // over and stops, starts moving; joined with the hands' (theirs kept where close); in words for the model.
  const cols = ["t", "forward", "side", "turn", "activity", "steps_per_min", "qw", "qx", "qy", "qz", "lw", "lx", "ly", "lz"];
  const rows = [];
  for (let t = 0; t < 60; t += 0.1) {
    const act = t < 10 ? 0 : t < 25 ? 2 : t < 45 ? 0 : 1;
    rows.push([t, t >= 25 && t < 45 ? 42 : 3, 0, (t < 20 ? 0 : t < 23 ? (t - 20) * 30 : 90) + 0.5 * Math.sin(t * 7), act, act === 2 ? 104 : 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  }
  const pt = A.postureTrack({ duration: 60, body: [{ camera: "Head", role: "head", columns: cols, samples: [] }, { camera: "Chest", role: "chest", columns: cols, samples: rows }] });
  const pcuts = A.postureCuts(pt);
  const merged = A.mergeCuts([9.6, 30], pcuts);
  const words = A.postureText(pt, 18, 30);
  check("Annotate's body hints: cuts where the Chest's motion sensor starts walking, ends a turn, bends over and stops, starts moving; joined with the hands' cuts; its posture in words for the model",
    pt && pt.camera === "Chest" && pcuts.join() === "10,23,25,45" && merged.join() === "9.6,23,25,30,45" && /walking.*bent over \(about 42° forward\).*turned about 90° to the left/.test(words) &&
      A.postureTrack({ hands: [] }) === null && A.postureCuts(null).length === 0,
    JSON.stringify({ pcuts, merged, words }));
}

// Annotating a take in the Recording Converter (electron/annotate.js, annotate-ui.js), with a stand-in
// for Claude's API on this computer: a take's camera video (70 s, dark from 20 s to 30 s, blurry
// from 30 s to 40 s) and its hands beside it; the key kept; the cost said first; Claude asked a
// minute at a time with frames, the hands' hints and the task (Opus 5.5, refusals falling back);
// the pictures' verdicts; the steps listed; one approved and one rejected with keys; one edited
// and a subtask added; all of it kept beside the take, and its table saved.
async function checkAnnotate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-annotate-"));
  const vid = path.join(dir, "Annotate check-video-head.mp4");
  spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=15", "-t", "70",
    "-vf", "boxblur=luma_radius=24:luma_power=4:enable='between(t,30,40)',drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='between(t,20,30)'", "-c:v", "libx264", "-pix_fmt", "yuv420p", vid]);
  const frames = [], ee = [];
  for (let t = 5; t < 50; t += 1 / 15) {
    frames.push({ t, joints: [] });
    ee.push([t, t >= 10 && t < 30 ? 0.5 + 0.2 * Math.sin(t * 3) : 0.5, 0.5, 0]);
  }
  fs.writeFileSync(path.join(dir, "Annotate check.json"), JSON.stringify({ duration: 70, frame_rate: 15, metadata: { task: "Stack the blocks" }, hands: [{ handedness: "Head Right", frames, trajectories: { end_effector: ee } }] }));
  // The stand-in: two steps for each stretch asked about, the first half hands-on.
  const asked = [];
  const http = require("http");
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      let j = {};
      try {
        j = JSON.parse(body);
      } catch {}
      const content = (j.messages && j.messages[0] && j.messages[0].content) || [];
      const intro = (content.find((c) => c.type === "text") || {}).text || "";
      const m = intro.match(/from ([\d.]+) s to ([\d.]+) s/);
      const from = m ? Number(m[1]) : 0, to = m ? Number(m[2]) : 60, mid = Math.round(((from + to) / 2) * 10) / 10;
      const images = content.filter((c) => c.type === "image").length;
      asked.push({ path: req.url, beta: req.headers["anthropic-beta"] || "", key: req.headers["x-api-key"] || "", model: j.model, fallbacks: j.fallbacks, format: j.output_config && j.output_config.format && j.output_config.format.type,
        images, task: /Stack the blocks/.test(intro), hints: /suggests a change at/.test(intro), from, to });
      const answer = { steps: [{ start: from, end: mid, label: "Stack the blocks", description: "The person stacks wooden blocks.", kind: "task" }, { start: mid, end: to, label: "Transition or idle", description: "The person waits.", kind: "idle" }],
        hands_visible: Array.from({ length: images }, (_, i) => i % 2 === 0) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_check", type: "message", role: "assistant", model: j.model, content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  const win = new BrowserWindow({ show: false, width: 1000, height: 1600, webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true } });
  let r = {};
  try {
    await win.loadURL("app://hand-tracker/viewer.html");
    r = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
      const $ = (id) => document.getElementById(id);
      const out = {};
      const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(vid).toString("base64"))}), (c) => c.charCodeAt(0));
      await RecordingViewer.openVideo(new File([bytes], "Annotate check-video-head.mp4"), ${JSON.stringify(vid)});
      await until(() => $("annCard") && $("annPrimary").options.length);
      out.card = { shown: !$("annCard").hidden, cameras: [...$("annPrimary").options].map((o) => o.value) };
      // No key yet: it asks for one, then keeps it.
      $("annRun").click();
      await until(() => !$("annKeyRow").hidden);
      out.askedKey = !$("annKeyRow").hidden && /key/i.test($("annStatus").textContent);
      $("annKeyInput").value = "sk-ant-check-key";
      $("annKeySave").click();
      out.kept = !!(await until(() => /✓/.test($("annKey").textContent)));
      $("annTask").value = "Stack the blocks";
      $("annRun").click();
      await until(() => !$("annConfirm").hidden);
      out.estimate = $("annEstimate").textContent;
      $("annGo").click();
      await until(() => document.querySelectorAll("#annSegs .ann-seg").length, 90000);
      out.status = $("annStatus").textContent;
      out.rows = [...document.querySelectorAll("#annSegs .ann-seg")].map((r) => r.querySelector(".ann-label").textContent + " " + r.querySelector(".ann-time").textContent);
      out.quality = [...document.querySelectorAll("#annResults tbody tr")].map((r) => [...r.children].slice(0, 6).map((c) => c.textContent));
      out.useful = document.querySelector(".ann-useful").textContent;
      const a = AnnotateUI._state().annotations;
      out.segments = a.segments.map((s) => ({ start: s.start, end: s.end, kind: s.kind, hands: s.hands, q: s.quality.verdict }));
      out.handsFrom = a.made.handsFrom;
      // Review with keys: the first approved, the next rejected; the second edited; a subtask.
      const key = (k) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      key("j"); key("a"); key("j"); key("r");
      await sleep(100);
      const segs = () => AnnotateUI._state().annotations.segments;
      out.review = segs().slice(0, 2).map((s) => s.review);
      document.querySelector('#annSegs .ann-seg[data-id="s3"] button[data-act="edit"]').click();
      await until(() => document.querySelector('#annSegs .ann-seg[data-id="s3"] .ann-edit-label'));
      document.querySelector('#annSegs .ann-seg[data-id="s3"] .ann-edit-label').value = "Stack the blocks again";
      document.querySelector('#annSegs .ann-seg[data-id="s3"] button[data-act="save"]').click();
      document.querySelector('#annSegs .ann-seg[data-id="s1"] button[data-act="sub"]').click();
      await until(() => document.querySelector('#annSegs .ann-seg[data-id="s1.1"] .ann-edit-label'));
      document.querySelector('#annSegs .ann-seg[data-id="s1.1"] .ann-edit-label').value = "Pick up the red block";
      document.querySelector('#annSegs .ann-seg[data-id="s1.1"] button[data-act="save"]').click();
      out.edited = segs().find((s) => s.id === "s3").label;
      out.sub = segs().filter((s) => s.parent === "s1").map((s) => s.label);
      await until(() => /Kept/.test(($("annSaved") || {}).textContent || ""), 5000);
      $("annCsv").click();
      out.saved = await until(() => (/Saved/.test($("annSaved").textContent) ? $("annSaved").textContent : null), 5000);
      return out;
    })()`, true);
  } catch (err) {
    r = { error: String((err && err.message) || err) };
  } finally {
    win.destroy();
  }
  const viewerAsked = asked.slice(); // (the Recording Converter's; the session's way below asks again)
  // A capture session's way: the video read over the web through a link asked for afresh for each
  // look (signed, as a dashboard's storage gives them), the hands as Capture Sessions just tracked.
  const served = http.createServer((req, res) => {
    const size = fs.statSync(vid).size, m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
    if (!m) {
      res.writeHead(200, { "content-type": "video/mp4", "content-length": size, "accept-ranges": "bytes" });
      return fs.createReadStream(vid).pipe(res);
    }
    const start = Number(m[1]), end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(206, { "content-type": "video/mp4", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1, "accept-ranges": "bytes" });
    fs.createReadStream(vid, { start, end }).pipe(res);
  });
  await new Promise((r2) => served.listen(0, "127.0.0.1", r2));
  let signed = 0, session = {};
  try {
    const { Annotator } = require("../electron/annotate.js");
    const A = require("../annotate-core.js");
    const track = A.handTrack(JSON.parse(fs.readFileSync(path.join(dir, "Annotate check.json"), "utf8")), "");
    const a = await new Annotator(app.getPath("userData"), require("electron").safeStorage).run({
      videos: [{ camera: "head-rgb", name: "head-rgb", url: async () => (signed++, `http://127.0.0.1:${served.address().port}/video.mp4?sig=${signed}`) }], primary: "head-rgb", track, task: "Stack the blocks",
    });
    session = { cameras: a.quality.cameras.map((c) => [c.camera, c.verdict, c.samples]), steps: a.segments.length, handsFrom: a.made.handsFrom, useful: a.useful.useful };
  } catch (err) {
    session = { error: String((err && err.message) || err) };
  } finally {
    delete process.env.ANTHROPIC_BASE_URL;
    server.close();
    served.close();
  }
  const kept = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, "Annotate check.annotations.json"), "utf8"));
    } catch {
      return null;
    }
  })();
  const csv = fs.existsSync(path.join(dir, "Annotate check.annotations.csv")) ? fs.readFileSync(path.join(dir, "Annotate check.annotations.csv"), "utf8") : "";
  const q = (r.quality || [])[0] || [];
  check("Annotate (Recording Converter): a take's video and hands beside it; it asks for the Claude API key and keeps it; says the cost first",
    r.card && r.card.shown && r.card.cameras.join() === "head" && r.askedKey && r.kept && /About 1\.2 minutes/.test(r.estimate || "") && /2 one-minute stretches/.test(r.estimate || ""), JSON.stringify({ card: r.card, askedKey: r.askedKey, kept: r.kept, estimate: r.estimate, error: r.error, status: r.status }));
  check("…asks Claude (Opus 5.5, with fallbacks, a JSON schema) a minute at a time with its frames, the take's task and the hands' hints",
    viewerAsked.length === 2 && viewerAsked.every((a) => /\/v1\/messages/.test(a.path) && a.key === "sk-ant-check-key" && a.model === "claude-opus-5-5" && a.fallbacks === "default" && /server-side-fallback-2026-07-01/.test(a.beta) && a.format === "json_schema" && a.task) &&
      viewerAsked[0].images === 24 && viewerAsked[1].images === 4 && viewerAsked[0].hints && viewerAsked[1].from === 60, JSON.stringify(viewerAsked));
  check("…the pictures' verdict (a seventh dark, a seventh blurry: flagged) and each step's, hands in sight from the take, the useful footage",
    q[0] === "head (main)" && q[1] === "flag" && Math.abs(parseInt(q[3]) - 14) <= 2 && Math.abs(parseInt(q[4]) - 14) <= 2 && r.handsFrom === "take" && (r.segments || []).length === 4 &&
      r.segments[0].kind === "task" && r.segments[2].start === 60 && r.segments.some((s) => s.q === "reject") && /of 1m 10s recorded/.test(r.useful || ""),
    JSON.stringify({ quality: r.quality, segments: r.segments, useful: r.useful, rows: r.rows }));
  check("…reviewed with keys (approved, rejected), a step edited and a subtask added, all of it kept beside the take, and its table saved",
    JSON.stringify(r.review) === '["approved","rejected"]' && r.edited === "Stack the blocks again" && JSON.stringify(r.sub) === '["Pick up the red block"]' && /Saved/.test(r.saved || "") &&
      kept && kept.segments.length === 5 && kept.segments[0].review === "approved" && kept.segments.find((s) => s.id === "s1.1") && /Pick up the red block/.test(csv) && /^id,parent,start_s/.test(csv),
    JSON.stringify({ review: r.review, edited: r.edited, sub: r.sub, saved: r.saved, kept: kept && kept.segments.map((s) => [s.id, s.review, s.label]), csv: csv.split("\n").length }));
  check("…and a capture session's way: its video read over the web through a link asked for afresh for each look, its hands as just tracked",
    session.cameras && session.cameras[0][0] === "head-rgb" && session.cameras[0][1] === "flag" && session.cameras[0][2] >= 135 && session.steps === 4 && session.handsFrom === "take" && signed >= 4,
    JSON.stringify({ ...session, signed }));
}

// A recipe page's arithmetic (recipe-core.js): recipes as people paste them; words cut into OpenCLIP's pieces; each step's
// place in the video, in the recipe's order, with talking in between; and the page, whatever's written in the recipe.
function checkRecipeCore() {
  const R = require("../recipe-core.js");
  const read = (t) => {
    const r = R.parse(t);
    return [r.name, r.ingredients.join("|"), r.steps.join("|")].join(" / ");
  };
  const got = [
    read("Scrambled eggs\n\nIngredients\n- 3 eggs\n- 1 tbsp butter\n\nSteps\n1. Crack the eggs\n2. Whisk until smooth"),
    read("Chili Dogs\n2 lb hot dogs\n1 can beans\nPut the pan on the grill.\nPour in the cola."),
    read("**Pasta**\nIngredients: pasta, 2 tomatoes; salt\nMethod:\nStep 1\nBoil the water.\nStep 2\nAdd the pasta.\nIt takes 9 minutes.\nNotes\nEat it hot"),
    read("Soup\nChop the onions. Fry them for 5 minutes. Add the stock."),
    read("Cake\nIngredients\n1. 2 cups flour\n2. 3 eggs\nDirections\nMix.\nBake it."),
    read("1. Do this\n2. 2.5 cups of flour go in\nslowly"),
    read(""),
  ];
  const want = ["Scrambled eggs / 3 eggs|1 tbsp butter / Crack the eggs|Whisk until smooth", "Chili Dogs / 2 lb hot dogs|1 can beans / Put the pan on the grill.|Pour in the cola.",
    "Pasta / pasta|2 tomatoes|salt / Boil the water.|Add the pasta. It takes 9 minutes.", "Soup /  / Chop the onions.|Fry them for 5 minutes.|Add the stock.", "Cake / 2 cups flour|3 eggs / Mix.|Bake it.",
    " /  / Do this|2.5 cups of flour go in slowly", " /  / "];
  check("Recipe page: a recipe read into its name, ingredients and steps: under headings or not, numbered, bulleted, a line each or one paragraph", got.join("\n") === want.join("\n"), JSON.stringify(got));
  // (a list of three merges: "e g" -> eg, "eg g</w>" -> egg, "a n" -> an)
  const p = new R.Pieces("e g\neg g</w>\na n\n"), ids = (t) => [...p.cut(t)].map(Number);
  const cut = ids("Egg an!"), long = ids("egg ".repeat(200));
  check("…its words cut into the model's pieces, as many as it takes and no more", cut.length === 77 && cut.slice(0, 7).join() === [515, 513, 64, 333, 256, 516, 0].join() && long.length === 77 && long[75] === 513 && long[76] === 516, JSON.stringify(cut.slice(0, 8)));
  // Three steps' stretches in a video of 80 s (a picture every 2 s), talking in between and a glimpse of the last at the start.
  const axis = (k) => Float32Array.from({ length: 4 }, (_, i) => (i === k ? 1 : 0));
  const at = (t) => axis(t < 4 ? 2 : t >= 10 && t < 30 ? 0 : t >= 36 && t < 44 ? 1 : t >= 50 && t < 74 ? 2 : 3);
  const pictures = Array.from({ length: 40 }, (_, i) => at(i * 2));
  const places = R.match(pictures, [axis(0), axis(1), axis(2)], { every: 2, longest: 12 }).map((c) => [c.start, c.end]);
  const few = R.match(pictures.slice(0, 2), [axis(0), axis(1), axis(2)], { every: 2 });
  const inside = ([a, b], from, to) => a >= from && b <= to && b - a <= 12;
  check("…each step's clip found in the recipe's order, 12 s at most, whatever lies between them; a video with fewer pictures than steps shared out",
    inside(places[0], 10, 30) && inside(places[1], 36, 44) && inside(places[2], 50, 74) && few.length === 3 && few.every((c) => c.end > c.start && c.end <= 4) && R.match([], [axis(0)])[0] === null, JSON.stringify({ places, few }));
  const nasty = '</script><img src=x onerror=alert(1)>"&';
  const html = R.page({ name: nasty, ingredients: [nasty], steps: [nasty, "Second"] }, [{ video: Uint8Array.from([1, 2, 3, 250]), poster: "data:image/jpeg;base64,AA==", seconds: 4 }, null]).join("");
  check("…the page: each step beside its clip, one with none just its words, and nothing in a recipe can be more than words",
    !html.includes("<img") && (html.match(/<\/script>/g) || []).length === 2 && html.includes('id="clip1">AQID+g==</script>') && !html.includes('id="clip2"') && /<li class="words"><p><b>2\.<\/b> Second/.test(html) && /default-src 'none'/.test(html), String(html.length));
}

// A recipe page made in Recipe Builder, from a video of three colours with grey in between, 480 x 270 with sound.
// The model is stood in for (its real one is 146 MB: scripts/build-recipe-models.py says how it was tried): its files, and
// a worker that finds a picture and a word alike by the picture's colour. The rest is the app's own: the video gone through,
// a clip moved by hand, the clips cut, and the page saved, opened on its own and played.
async function checkRecipePage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-recipe-"));
  const vid = path.join(dir, "Colours.mp4");
  const scene = (c, s) => ["-f", "lavfi", "-i", `color=c=${c}:size=480x270:rate=15:duration=${s}`];
  spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", ...scene("gray", 6), ...scene("red", 16), ...scene("gray", 4), ...scene("green", 10), ...scene("blue", 20), "-f", "lavfi", "-i", "sine=frequency=440:duration=56",
    "-filter_complex", "[0:v][1:v][2:v][3:v][4:v]concat=n=5:v=1:a=0[v]", "-map", "[v]", "-map", "5:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", vid]);
  const win = new BrowserWindow({ show: false, width: 1000, height: 1600, webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true } });
  let r = {}, page = {};
  try {
    await win.loadURL("app://hand-tracker/recipe-builder.html");
    r = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 60000) => { for (let i = 0; i < ms / 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
      const $ = (id) => document.getElementById(id);
      const out = { asked: [], pictures: 0 };
      try { localStorage.removeItem("hand-tracker:recipes"); } catch {}
      // The stand-in: a phrase is told by the letters its pieces spell (no merges: a piece is a letter), a picture by its colour.
      let here = false;
      SentryModels.has = async () => here;
      SentryModels.bytes = async (which, onBytes) => (out.asked.push(which), onBytes && onBytes(1), (here = here || which === "recipeEyes"), new Uint8Array([10]));
      const Real = window.Worker, letters = new RecipeCore.Pieces(""), names = [...letters.ids.keys()];
      window.Worker = class {
        constructor(url) { if (url !== "recipe-worker.js") return new Real(url); }
        terminate() { this.gone = true; }
        postMessage(m) {
          let v = null;
          if (m.read) {
            const text = [...m.read].map(Number).filter((n) => n > 0 && n < names.length).map((n) => names[n].replace("</w>", " ")).join("");
            v = ["red", "green", "blue"].map((c) => (text.includes(c) ? 1 : 0));
          } else if (m.look) {
            out.pictures++;
            const i = (112 * 224 + 112) * 4, p = m.look, grey = Math.min(p[i], p[i + 1], p[i + 2]);
            v = [p[i] - grey, p[i + 1] - grey, p[i + 2] - grey].map((x) => x / 255);
          }
          setTimeout(() => !this.gone && this.onmessage({ data: { id: m.id, ok: true, out: v && Float32Array.from(v) } }), 1);
        }
      };
      const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(vid).toString("base64"))}), (c) => c.charCodeAt(0));
      await RecipeBuilder.openVideo(new File([bytes], "Colours.mp4"), ${JSON.stringify(vid)});
      const st = () => RecipeUI._state();
      out.before = { find: $("recipeFind").disabled, make: $("recipeMakeRow").hidden };
      $("recipeText").value = "Three colours\\n\\nIngredients\\n1 pot of paint\\n\\nSteps\\n1. Show the red\\n2. Show the green\\n3. Show the blue\\n4. Leave it to dry";
      $("recipeText").dispatchEvent(new Event("input"));
      await until(() => /downloads/.test($("recipeFind").textContent), 3000);
      out.said = $("recipeSaid").textContent;
      out.button = $("recipeFind").textContent;
      out.makeOff = $("recipeMake").disabled;
      // (stopped while its model's still coming, then while it looks, then gone through)
      const bytesOf = SentryModels.bytes;
      SentryModels.bytes = () => new Promise(() => {});
      $("recipeFind").click();
      await sleep(200);
      $("recipeStop").click();
      out.stoppedEarly = !!(await until(() => !st().busy, 2000)) && $("recipeSaid").textContent;
      SentryModels.bytes = bytesOf;
      $("recipeFind").click();
      await until(() => out.pictures > 1, 10000);
      $("recipeStop").click();
      await until(() => !st().busy, 5000);
      out.stopped = $("recipeSaid").textContent;
      out.pictures = 0;
      $("recipeFind").click();
      await until(() => !st().busy);
      out.clips = st().clips.map((c) => c && [c.start, c.end]);
      out.found = $("recipeSaid").textContent;
      // The last step has no clip; the green's is moved: from 27 s to 30 s.
      const act = (i, a) => document.querySelector('.recipe-step[data-i="' + i + '"] button[data-act="' + a + '"]').click();
      const to = async (t) => { const v = $("videoPreview"), there = new Promise((r) => v.addEventListener("seeked", r, { once: true })); v.currentTime = t; await there; };
      act(3, "none");
      await to(27); act(1, "start"); await to(30); act(1, "end");
      out.moved = st().clips.map((c) => c && [c.start, c.end]);
      out.shown = [...document.querySelectorAll(".recipe-time")].map((e) => e.textContent);
      $("recipeMake").click();
      await until(() => !st().busy);
      out.note = $("recipeNote").textContent;
      out.results = $("recipeResults").textContent;
      // The same video opened again: its recipe and clips are still there.
      await RecipeBuilder.openVideo(new File([bytes], "Colours.mp4"), ${JSON.stringify(vid)});
      out.again = { text: /^Three colours/.test($("recipeText").value), clips: JSON.stringify(st().clips.map((c) => c && [c.start, c.end])) === JSON.stringify(out.moved) };
      window.Worker = Real;
      return out;
    })()`, true);
    const file = path.join(outDir, "Three colours.html");
    if (fs.existsSync(file)) {
      const first = path.join(dir, "first.mp4");
      fs.writeFileSync(first, Buffer.from(fs.readFileSync(file, "utf8").match(/id="clip1">([^<]+)</)[1], "base64"));
      const { hasAudio, videoCodec } = await exporter.probe(first);
      // The page on its own, with nothing of the app's behind it.
      const alone = new BrowserWindow({ show: false, width: 390, height: 844 });
      try {
        await alone.loadFile(file);
        page = await alone.webContents.executeJavaScript(`(async () => {
          const out = { title: document.title, heading: document.querySelector("h1").textContent, steps: [...document.querySelectorAll(".steps > li")].map((l) => l.textContent.trim()), ingredients: document.querySelectorAll(".ingredients li").length, clips: [], fits: document.documentElement.scrollWidth <= innerWidth };
          const videos = [...document.querySelectorAll("video")];
          for (const v of videos) {
            if (!v.videoWidth) await new Promise((r) => (v.addEventListener("loadeddata", r, { once: true }), v.addEventListener("error", r, { once: true }), setTimeout(r, 8000)));
            const there = new Promise((r) => (v.addEventListener("seeked", r, { once: true }), setTimeout(r, 5000)));
            v.currentTime = v.duration / 2;
            await there;
            const c = Object.assign(document.createElement("canvas"), { width: 8, height: 8 }), g = c.getContext("2d");
            g.drawImage(v, 0, 0, 8, 8);
            const p = g.getImageData(4, 4, 1, 1).data;
            out.clips.push({ size: v.videoWidth + "x" + v.videoHeight, seconds: Math.round(v.duration * 10) / 10, colour: ["red", "green", "blue"][[0, 1, 2].sort((a, b) => p[b] - p[a])[0]], poster: v.poster.startsWith("data:image/jpeg") });
          }
          return out;
        })()`, true);
        Object.assign(page, { hasAudio, videoCodec });
      } finally {
        alone.destroy();
      }
    }
  } catch (err) {
    r = { ...r, error: String((err && err.message) || err) };
  } finally {
    win.destroy();
  }
  const c = r.clips || [], inside = (x, from, to) => !!x && x[0] >= from && x[1] <= to && x[1] - x[0] >= 4 && x[1] - x[0] <= 12;
  check("Recipe Builder: a pasted recipe read, its model's download said first; looking through the video can be stopped; each step's clip found where it's shown, in the recipe's order",
    !r.error && r.before.find && r.before.make && r.makeOff && r.said === "Three colours: 1 ingredient, 4 steps" && /downloads 146 MB once/.test(r.button) && r.stoppedEarly === "Stopped." && r.stopped === "Stopped." && r.asked.slice(0, 3).join() === "recipePieces,recipeWords,recipeEyes" &&
      r.pictures === 28 && c.length === 4 && inside(c[0], 6, 22) && inside(c[1], 26, 36) && inside(c[2], 36, 56) && /^4 steps found\. Play each one/.test(r.found), JSON.stringify({ ...r, moved: undefined }));
  check("…a clip moved by hand (Start here, End here) and one left out, kept for that video; the page saved as one file",
    r.moved && r.moved[3] === null && r.moved[1].join() === "27,30" && r.shown[1] === "0:27 – 0:30" && r.shown[3] === "no clip yet" && /Saved to/.test(r.note) && /Three colours\.html/.test(r.results) && r.again && r.again.text && r.again.clips, JSON.stringify({ moved: r.moved, shown: r.shown, note: r.note, results: r.results, again: r.again }));
  check("…which opens on its own in a phone-sized window: each step's clip beside it (H.264, with the video's sound), playing what it should, and the last step just its words",
    page.title === "Three colours" && page.steps && page.steps.length === 4 && page.steps[3] === "4. Leave it to dry" && page.ingredients === 1 && page.fits && page.clips.map((x) => x.colour).join() === "red,green,blue" && page.clips.every((x) => x.size === "480x270" && x.poster) && page.hasAudio && /h264/.test(page.videoCodec) && Math.abs(page.clips[1].seconds - 3) < 0.2, JSON.stringify(page));
}

// Recipe Builder's page (recipe-builder.html; the user, 2026-12-30: "make the recipe builder its own page with its name at the
// top like the others"): linked at the top; a video dropped on it that no page can play gets a copy that does; a clip set by
// hand, and the page made of it, cut from the video itself. The Recording Converter has no recipe card ("Only on its own page").
// (Finding the steps: checkRecipePage.)
async function checkRecipeBuilder(js) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-builder-"));
  const vid = path.join(dir, "Pancakes.wmv"), saved = path.join(outDir, "Check pancakes.html");
  const out = {}, errors = [];
  let win = null;
  try {
    const made = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=480x270:rate=15:duration=8", "-f", "lavfi", "-i", "sine=frequency=440:duration=8", "-c:v", "wmv2", "-b:v", "1M", "-c:a", "wmav2", vid], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`the test video: ${(made.stderr || "").slice(-300)}`);
    out.link = await js(`(() => { const a = document.getElementById("recipesLink"); return { shown: !!(a && a.offsetParent), href: a && a.getAttribute("href"), text: a && a.textContent, after: a && a.previousElementSibling.id }; })()`);
    win = new BrowserWindow({ show: false, width: 920, height: 960, webPreferences: OWN_PAGE });
    win.webContents.on("console-message", (...args) => {
      const d = args[0] && typeof args[0].message === "string" ? args[0] : { level: args[1], message: args[2] };
      if (d.level === "error" || d.level === 3) errors.push(d.message.slice(0, 200));
    });
    await win.loadURL("app://hand-tracker/recipe-builder.html");
    out.page = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 60000) => { for (let i = 0; i < ms / 100; i++) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      try { localStorage.removeItem("hand-tracker:recipes"); } catch {}
      const out = { title: document.title, heading: document.querySelector("header h1").textContent, back: !!document.querySelector("a.back-link"), empty: $("videoCard").hidden && !$("recipeCard") };
      const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(vid).toString("base64"))}), (c) => c.charCodeAt(0));
      const file = new File([bytes], "Pancakes.wmv"), v = $("videoPreview");
      // (dropped: the card's there at once; a file made here isn't on disk, so the page's opened as the picker does next)
      const dt = new DataTransfer();
      dt.items.add(file);
      document.body.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
      out.dropped = !!$("recipeCard") && !$("videoCard").hidden;
      out.plays = await RecipeBuilder.openVideo(file, ${JSON.stringify(vid)});
      out.copy = { size: v.videoWidth + "x" + v.videoHeight, said: $("videoStatus").textContent, name: $("videoMeta").textContent.split(" · ")[0], button: $("openBtn").textContent };
      $("recipeText").value = "Check pancakes\\n\\nIngredients\\n1 egg\\n\\nSteps\\n1. Mix it all\\n2. Fry it";
      $("recipeText").dispatchEvent(new Event("input"));
      const act = (i, a) => document.querySelector('.recipe-step[data-i="' + i + '"] button[data-act="' + a + '"]').click();
      const to = async (t) => { const there = new Promise((r) => v.addEventListener("seeked", r, { once: true })); v.currentTime = t; await there; };
      await to(2); act(0, "start"); await to(5); act(0, "end");
      out.shown = [...document.querySelectorAll(".recipe-time")].map((e) => e.textContent);
      $("recipeMake").click();
      await until(() => !RecipeUI._state().busy);
      out.note = $("recipeNote").textContent;
      out.fits = document.documentElement.scrollWidth <= innerWidth;
      return out;
    })()`, true), "Recipe Builder's page");
    out.saved = fs.existsSync(saved) ? { heading: />Check pancakes<\/h1>/.test(fs.readFileSync(saved, "utf8")), clips: (fs.readFileSync(saved, "utf8").match(/id="clip\d+">/g) || []).length } : null;
    // The same video in the Recording Converter: converted as before, with no recipe card.
    await win.loadURL("app://hand-tracker/viewer.html");
    out.converter = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(vid).toString("base64"))}), (c) => c.charCodeAt(0));
      await RecordingViewer.openVideo(new File([bytes], "Pancakes.wmv"), ${JSON.stringify(vid)});
      const v = document.getElementById("videoPreview");
      for (let i = 0; i < 300 && !v.videoWidth; i++) await new Promise((r) => setTimeout(r, 100)); // (its copy's made after it's opened)
      return { video: v.videoWidth, cards: [...document.querySelectorAll(".card .section-label")].map((e) => e.textContent), recipe: !!document.getElementById("recipeCard") || !!window.RecipeUI };
    })()`, true), "the video in the Recording Converter");
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
  const p = out.page || {}, c = p.copy || {}, want = "0:02 – 0:05,no clip yet";
  check("Recipe Builder's page: linked at the top, after Sign Reader; its name at its own top; a video dropped on it shows the recipe's card; one no page can play gets a copy that does",
    !out.error && out.link && out.link.shown && out.link.href === "recipe-builder.html" && out.link.text === "Recipe Builder ↗" && out.link.after === "signsLink" && p.title === "Recipe Builder" && p.heading === "Recipe Builder" && !p.back && p.empty && p.dropped &&
      p.plays === true && c.size === "480x270" && c.said === "" && c.name === "Pancakes.wmv" && c.button === "Open another video…" && p.fits && !errors.length,
    JSON.stringify({ error: out.error, link: out.link, ...p, errors }));
  check("…a clip set by hand and the page made of it, saved as one file; the same video in the Recording Converter has no recipe card",
    !out.error && p.shown && p.shown.join() === want && /^Saved to/.test(p.note || "") && out.saved && out.saved.heading && out.saved.clips === 1 && out.converter && out.converter.video === 480 && out.converter.cards.length > 0 && !out.converter.recipe,
    JSON.stringify({ shown: p.shown, note: p.note, saved: out.saved, converter: out.converter }));
}

async function checkOakCrashAgain(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const tile = () => MultiCamera._tiles()[0] || {};
    const note = () => document.querySelector("#multiCamGrid iframe").contentDocument.getElementById("message").textContent;
    const retry = () => document.querySelector("#multiCamGrid button.retry");
    const had = window.Sentry;
    const watch = async (ms) => {
      const seen = { runs: 0, notes: [], gaps: [] };
      let was = "", ranAt = 0, stoppedAt = 0;
      for (let t = 0; t < ms; t += 25) {
        const now = tile().oakState;
        if (now === "running" && was !== "running") {
          seen.runs++;
          if (stoppedAt) seen.gaps.push(Math.round(performance.now() - stoppedAt));
        }
        if (now !== "running" && was === "running") stoppedAt = performance.now();
        was = now;
        const n = (() => { try { return note(); } catch { return ""; } })();
        if (/again in|rests/.test(n) && !seen.notes.includes(n)) seen.notes.push(n);
        await sleep(25);
      }
      seen.again = tile().again;
      seen.error = tile().status && tile().status.error;
      seen.fps = tile().status && tile().status.fps;
      seen.retryShown = !!retry() && !retry().hidden;
      return seen;
    };
    const out = {};
    const times = { ...MultiCamera._again };
    try {
      // (shortened: 0.2 s first, resting 2.5 s after 2 failures)
      Object.assign(MultiCamera._again, { firstMs: 200, mostMs: 1600, benchMs: 2500, frozenMs: 1500 });
      window.Sentry = Object.assign(Object.create(had || {}), { isArmed: () => true });
      await MultiCamera.start(["oak:SIMULATED-OAK-CRASHES"]);
      out.armed = await watch(24000);
      MultiCamera.close();
      await sleep(500);
      await MultiCamera.start(["oak:SIMULATED-OAK-FREEZES"]);
      out.frozen = await watch(9000);
      MultiCamera.close();
      await sleep(500);
      window.Sentry = Object.assign(Object.create(had || {}), { isArmed: () => false });
      await MultiCamera.start(["oak:SIMULATED-OAK-CRASHES-OFF"]);
      out.off = await watch(6000);
    } finally {
      Object.assign(MultiCamera._again, times);
      window.Sentry = had;
      MultiCamera.close();
      await sleep(300);
    }
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const a = r.armed || {}, f = r.frozen || {}, o = r.off || {};
  const gaps = a.gaps || [];
  check("Several cameras: an OAK camera whose own software crashes is started again by itself while Sentry mode is on (soon the first time, then resting after 2 failures; 5 times in 10 minutes, then left off, saying so, with Try again); not while it's off",
    a.runs === 6 && a.again === 5 && /own software crashed.*again in/.test(a.notes[0] || "") && /failed 2 times.*rests/.test(a.notes[1] || "") &&
      gaps.length === 5 && gaps[0] < 2000 && gaps.slice(1).every((g) => g >= 2400) &&
      /left off/.test(a.error || "") && a.retryShown &&
      o.runs === 1 && o.again === 0 && /own software crashed/.test(o.error || "") && o.retryShown,
    JSON.stringify(r));
  check("Several cameras: an OAK camera that runs but sends nothing is stopped and started again while Sentry mode is on, and then runs",
    f.runs === 2 && f.again === 1 && /sent nothing/.test(f.notes[0] || "") && !f.error && f.fps > 0,
    JSON.stringify(f));
}

// The timing check: two stand-in OAK cameras film a beacon flashing once a second, one 80 ms
// later than the other; with the beacon's own flash times too (as on this screen).
async function checkTimingCheck(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    // (their motion sensors switched on: since 2026-11-13 each OAK camera's is off until turned on for it)
    const beacons = ["oak:SIMULATED-OAK-BEACON-0", "oak:SIMULATED-OAK-BEACON-80-CLOCK-2000"];
    try {
      for (const id of beacons) MultiCamera.setOakSettings(id, { imu: true });
      await MultiCamera.start(beacons);
      for (let i = 0; i < 100 && !(MultiCamera._tiles().length === 2 && MultiCamera._tiles().every((t) => t.oakState === "running")); i++) await sleep(100);
      await sleep(500);
      const flashes = () => { const now = Date.now(); return Array.from({ length: 12 }, (_, k) => now - (now % 1000) - k * 1000); };
      const res = await MultiCamera.timingCheck({ seconds: 6, beacon: flashes });
      out.ok = res.ok;
      out.results = res.results;
      out.state = MultiCamera.timingState();
      out.note = document.getElementById("multiCamNote").textContent;
      // A take from both (started one after another): lined up by when each camera took its
      // pictures, so they're on one clock (each camera's offset under a frame).
      await MultiCamera.startRecording();
      await sleep(1500);
      const take = MultiCamera.stopRecording(true);
      out.offsets = take && take.cameras.map((c) => c.offset_s);
      // Their motion sensors, on the take's clock, and in its MCAP file.
      out.imu = take && (take.imu || []).map((m) => ({ camera: m.camera, n: m.samples.length, from: m.samples[0][0], to: m.samples[m.samples.length - 1][0] }));
      const files = MotionExport.build(take, ["mcap"], "imu-check");
      const back = Mcap.read(files.find((f) => f.ext === "mcap").data);
      const isImu = (topic) => topic.endsWith("/imu");
      out.imuTopics = [...back.channels.values()].filter((c) => isImu(c.topic)).map((c) => c.topic).sort();
      out.imuMessages = back.messages.filter((m) => isImu(back.channels.get(m.channel).topic)).length;
      document.getElementById("motionDiscardBtn").click();
    } finally {
      MultiCamera.close();
      for (const id of beacons) MultiCamera.setOakSettings(id, null);
      await sleep(300);
    }
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("Several cameras: a take's OAK cameras are lined up by when each took its pictures (two started one after another: under a frame apart)",
    !r.error && Array.isArray(r.offsets) && r.offsets.length === 2 && r.offsets.every((o) => Math.abs(o) < 0.05), JSON.stringify(r.offsets));
  const imu = r.imu || [];
  check("Several cameras: each OAK camera's motion sensor is in a take (about 100 readings a second, on the take's clock) and in its MCAP file (sensor_msgs/Imu, a topic each)",
    imu.length === 2 && imu.every((m) => m.n >= 100 && m.n <= 200 && m.from >= 0 && m.from < 0.2 && m.to > 1.2 && m.to < 1.8) &&
      (r.imuTopics || []).join() === "/hand_tracker/chest/imu,/hand_tracker/head/imu" && r.imuMessages === imu.reduce((n, m) => n + m.n, 0),
    JSON.stringify({ imu, topics: r.imuTopics, messages: r.imuMessages }));
  const [a, b] = r.results || [];
  check("Several cameras: the timing check finds each camera's flashes of the beacon and how far apart they are (80 ms here), and how long after the beacon each saw it; said under the cameras and in remote recording's state",
    !r.error && r.ok && a && b && a.flashes >= 4 && b.flashes >= 4 && a.offsetMs === 0 && Math.abs(b.offsetMs - 80) <= 25 && b.spreadMs <= 35 &&
      a.afterBeaconMs >= 0 && a.afterBeaconMs <= 60 && b.afterBeaconMs - a.afterBeaconMs >= 55 && b.afterBeaconMs - a.afterBeaconMs <= 105 &&
      r.state && r.state.phase === "done" && /Timing check: .*\+\d+ ms/.test(r.note || ""),
    JSON.stringify(r));
}

// An OAK camera that didn't start: its tile says why and has Try again, which starts it.
async function checkOakTileRetry(js) {
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const st = () => (MultiCamera._tiles()[0] || {}).status;
    const retry = () => document.querySelector("#multiCamGrid button.retry");
    await MultiCamera.start(["oak:SIMULATED-OAK-FAILS-ONCE"]);
    for (let i = 0; i < 100 && !(st() && st().error && retry() && !retry().hidden); i++) await sleep(100);
    const out = { error: st() && st().error, retryShown: !!retry() && !retry().hidden };
    if (retry()) retry().click();
    for (let i = 0; i < 100 && !(st() && st().fps > 0 && st().hands.length); i++) await sleep(100);
    await sleep(700); // the captions update every 0.5 s
    const s = st();
    out.after = s && { fps: s.fps, hands: s.hands, error: s.error };
    out.caption = document.querySelector("#multiCamGrid .st").textContent;
    out.retryHidden = !!retry() && retry().hidden;
    out.message = getComputedStyle(document.querySelector("#multiCamGrid iframe").contentDocument.getElementById("message")).display;
    MultiCamera.close();
    await sleep(300);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  check("Several cameras: an OAK camera that didn't start says why and has Try again, which starts it (the others carry on)",
    /didn't start this time/.test(r.error || "") && r.retryShown &&
      r.after && r.after.fps > 0 && r.after.hands.length === 1 && !r.after.error && /fps/.test(r.caption) && r.retryHidden && r.message === "none",
    JSON.stringify(r));
}

// Each tile's Restart: a camera started again (the other carrying on); one that doesn't come back
// (STUCK: until its USB is turned off and on) has its USB turned off and on, then starts.
async function checkOakTileRestart(js) {
  const asked = global.__systemAsked.length;
  process.env.HAND_TRACKER_KINECT_SIMULATE = "1"; // (the stand-in Kinect, for its part)
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const st = (i) => (MultiCamera._tiles()[i] || {}).status;
    const btn = (i) => document.querySelectorAll("#multiCamGrid button.restart")[i];
    const until = async (test, ms = 20000) => { for (let t = 0; t < ms && !test(); t += 100) await sleep(100); return test(); };
    MultiCamera._restart.backMs = 4000;
    const out = {};
    try {
      await MultiCamera.start(["oak:SIMULATED-OAK-A", "oak:SIMULATED-OAK-STUCK"]);
      await until(() => st(0) && st(0).fps > 0 && st(1) && st(1).error);
      out.buttons = [...document.querySelectorAll("#multiCamGrid button.restart")].map((b) => b.textContent + (b.disabled ? "(off)" : ""));
      out.stuck = st(1) && st(1).error;
      btn(0).click();
      await sleep(300);
      out.disabledWhile = btn(0).disabled && MultiCamera.remoteState().cameras[0].restarting === true;
      await until(() => /started again/.test(document.getElementById("multiCamNote").textContent));
      out.noteA = document.getElementById("multiCamNote").textContent;
      await until(() => st(0) && st(0).fps > 0, 5000); // (its frame rate is counted afresh)
      out.a = st(0) && { fps: st(0).fps, error: st(0).error };
      out.bWhileA = st(1) && st(1).error;
      out.restartB = await MultiCamera.restartCamera(1);
      await until(() => st(1) && st(1).fps > 0);
      out.b = st(1) && { fps: st(1).fps, error: st(1).error };
      out.aStill = st(0) && st(0).fps > 0;
      await sleep(700); // (the captions update every 0.5 s)
      out.enabledAfter = !btn(0).disabled && !btn(1).disabled && MultiCamera.remoteState().cameras.every((c) => c.restarting === false);
      MultiCamera.close();
      await sleep(500);
      // A webcam (its tile's page loaded again; here the test camera twice: the other carries on).
      const cams = await HandTracker.listCameras();
      await MultiCamera.start([cams[0].deviceId, cams[0].deviceId]);
      await until(() => st(0) && st(0).fps > 0 && st(1) && st(1).fps > 0);
      const page = document.querySelectorAll("#multiCamGrid iframe")[0].contentWindow.Tile;
      out.webcam = await MultiCamera.restartCamera(0);
      out.newPage = document.querySelectorAll("#multiCamGrid iframe")[0].contentWindow.Tile !== page;
      await until(() => st(0) && st(0).fps > 0, 5000);
      out.webcamFps = st(0) && st(0).fps;
      out.otherWebcam = st(1) && st(1).fps;
      MultiCamera.close();
      await sleep(500);
      // A Kinect (which starts alone).
      await MultiCamera.start(["kinect:SIMULATED-KINECT"]);
      out.kinectBefore = await until(() => st(0) && st(0).fps > 0);
      out.kinect = await MultiCamera.restartCamera(0);
      await until(() => st(0) && st(0).fps > 0, 5000);
      out.kinectFps = st(0) && st(0).fps;
    } catch (err) {
      out.error = String((err && err.message) || err);
    } finally {
      MultiCamera._restart.backMs = 30000;
      MultiCamera.close();
      await sleep(300);
    }
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  delete process.env.HAND_TRACKER_KINECT_SIMULATE;
  r.asked = global.__systemAsked.splice(asked); // (taken out: the remote recording check counts its own)
  check("Several cameras: Restart starts a webcam again (its tile's page anew, the other carrying on) and a Kinect",
    !r.error && r.webcam && r.webcam.ok && /started again\.$/.test(r.webcam.message) && r.newPage && r.webcamFps > 0 && r.otherWebcam > 0 &&
      r.kinectBefore && r.kinect && r.kinect.ok && /started again\.$/.test(r.kinect.message) && r.kinectFps > 0,
    JSON.stringify({ webcam: r.webcam, newPage: r.newPage, webcamFps: r.webcamFps, otherWebcam: r.otherWebcam, kinectBefore: r.kinectBefore, kinect: r.kinect, kinectFps: r.kinectFps, asked: r.asked, error: r.error }));
  check("Several cameras: each tile has Restart, which starts its camera again (the others carry on); one that doesn't come back has its USB turned off and on (that camera's only), then starts",
    !r.error && (r.buttons || []).join() === "Restart,Restart" && /doesn't answer/.test(r.stuck || "") && r.disabledWhile &&
      /^\S+ started again\.$/.test(r.noteA || "") && r.a && r.a.fps > 0 && !r.a.error && /doesn't answer/.test(r.bWhileA || "") &&
      r.restartB && r.restartB.ok && /started again\. Its USB was turned off and on/.test(r.restartB.message) && r.b && r.b.fps > 0 && !r.b.error &&
      r.aStill && r.enabledAfter && r.asked.join() === "resetCamera SIMULATED-OAK-STUCK",
    JSON.stringify(r));
}

// Remote recording's page: Restart on each running camera's picture (no Full button: the picture
// itself opens full screen), carried out by the computer and said once it's done.
async function checkRemoteRestart(js) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  let win = null, wasOn = true, base = "", key = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  const state = async () => (await fetch(base + "/api/state", { headers: { "X-Key": key } })).json();
  const asked = global.__systemAsked.length;
  try {
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      if (MultiCamera.isActive()) MultiCamera.close();
      await sleep(500);
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      MultiCamera._restart.backMs = 4000;
      await MultiCamera.start(["oak:SIMULATED-OAK-B", "oak:SIMULATED-OAK-STUCK-2"]);
      return { status: s, wasOn };
    })()`);
    wasOn = setup.wasOn;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    let st = null;
    for (let i = 0; i < 100 && !(st && st.cameras && st.cameras.length === 2 && st.cameras[0].fps > 0 && st.cameras[1].error); i++) {
      await sleep(200);
      st = await state();
    }
    out.restarting = st.cameras.map((c) => c.restarting);
    out.refused = await (await post("restartCamera", { camera: { index: 3 } })).json();
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-remote-restart", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, Restart");
    Object.assign(out, await pjs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      await until(() => /Remote Recording on/.test($("title").textContent) && document.querySelectorAll("#grid .cam").length === 2 && !document.querySelector("#cam1 .restart").hidden);
      const out = {
        tools: [...document.querySelectorAll("#cam0 .tools button")].map((b) => b.textContent.trim() || b.className),
        full: document.querySelectorAll("#grid button.big").length,
      };
      // Its picture still opens full screen.
      document.querySelector("#cam0 .pic").click();
      out.fullOpened = !!(await until(() => !$("full").hidden, 3000));
      history.back();
      await until(() => $("full").hidden, 3000);
      document.querySelector("#cam1 .restart").click();
      out.said = await until(() => /Restarting/.test($("message").textContent) && $("message").textContent, 5000);
      out.disabledWhile = !!(await until(() => document.querySelector("#cam1 .restart").disabled, 3000));
      out.done = await until(() => /started again/.test($("message").textContent) && $("message").textContent, 30000);
      out.after = await until(() => !document.querySelector("#cam1 .restart").disabled && /fps/.test(document.querySelector("#cam1 .what").textContent) && document.querySelector("#cam1 .what").textContent, 10000);
      return out;
    })()`));
  } catch (err) {
    out.error = String((err && err.message) || err);
  } finally {
    if (win) win.destroy();
    if (base) await post("close").catch(() => {});
    await js(`(async () => {
      MultiCamera._restart.backMs = 30000;
      if (!${wasOn} && (await desktop.remote.status()).on) document.getElementById("remoteToggle").click();
      return true;
    })()`).catch(() => {});
  }
  out.asked = global.__systemAsked.splice(asked); // (taken out: the remote recording check counts its own)
  check("Remote recording's page: each running camera has Restart under its picture (no Full button: the picture opens full screen); tapped, the computer starts that camera again, its USB off and on when it didn't come back, and says so",
    !out.error && out.restarting.join() === "false,false" && out.refused.ok === false && /isn't running/.test(out.refused.message) &&
      (out.tools || []).includes("Restart") && !(out.tools || []).includes("Full") && out.full === 0 && out.fullOpened &&
      /Restarting/.test(out.said || "") && out.disabledWhile && /started again\. Its USB was turned off and on/.test(out.done || "") && /fps/.test(out.after || "") &&
      out.asked.join() === "resetCamera SIMULATED-OAK-STUCK-2",
    JSON.stringify(out));
}

// Live Rigs, against the stand-in capture-fleet dashboard (fleet-sim.js, which says what each rig does).
async function checkLiveRigs(js) {
  const sim = await fleetSim.startFleetSim({ ffmpegPath: exporter.ffmpegPath, outDir });
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (id) => document.getElementById(id);
    const until = async (test, ms = 10000) => { for (let t = 0; t < ms && !test(); t += 100) await sleep(100); return test(); };
    const pick = async (host, cam = "head") => {
      if ($("rigsDialog").hidden) $("rigsBtn").click();
      const sel = '#rigsList button[data-host="' + host + '"][data-cam="' + cam + '"]';
      await until(() => document.querySelector(sel));
      document.querySelector(sel).click();
    };
    const watching = () => { const c = HandTracker.getCamera(); return c.stream ? c.name + " " + c.width + "x" + c.height : "camera"; };
    const out = {};
    RigLive.setShown(true);
    $("rigsBtn").click();
    await until(() => !$("rigsSetup").hidden);
    $("rigsSite").value = ${JSON.stringify(sim.site)};
    $("rigsConnect").click();
    await until(() => !$("rigsSignIn").hidden);
    out.asksToSignIn = !$("rigsSignIn").hidden && $("rigsBrowse").hidden;
    $("rigsSignInBtn").click(); // the stand-in's sign-in page signs in by itself
    await until(() => document.querySelectorAll("#rigsList .rig-row").length > 0, 15000);
    out.rows = [...document.querySelectorAll("#rigsList .rig-row")].map((row) => row.querySelector("b").textContent + ":" + [...row.querySelectorAll("button.rig-cam")].map((b) => b.textContent + (b.disabled ? "(off)" : "")).join(","));
    // Each rig's health, and its sessions once asked for (one that doesn't say: why not).
    const rowOf = (host) => document.querySelector('#rigsList button[data-sessions="' + host + '"]');
    out.health = (document.querySelector("#rigsList .rig-row .rig-health") || {}).textContent || "";
    // (An offline rig: the dashboard keeps none of its readings, only when it was last heard from.)
    out.offline = ([...document.querySelectorAll("#rigsList .rig-row")].find((row) => row.querySelector("b").textContent === "Rig C") || { querySelector: () => null }).querySelector(".rig-health");
    out.offline = out.offline ? out.offline.textContent : "";
    rowOf("rig-a").click();
    await until(() => document.querySelectorAll("#rigsList .rig-session").length > 0);
    out.sessions = [...document.querySelectorAll("#rigsList .rig-session")].map((s) => s.textContent);
    rowOf("rig-b").click();
    await until(() => /didn't say/.test($("rigsList").textContent));
    out.noSessions = /didn't say what it has recorded/.test($("rigsList").textContent);
    rowOf("rig-a").click();
    rowOf("rig-b").click();
    out.closed = document.querySelectorAll("#rigsList .rig-sessions").length === 0;
    $("rigsSide").value = "left";
    $("rigsSide").dispatchEvent(new Event("change"));
    // A stereo JPEG camera: one view, not mirrored.
    await pick("rig-a");
    await until(() => HandTracker.getCamera().stream && RigLive._state() && RigLive._state().frames >= 3, 10000);
    const cam = HandTracker.getCamera();
    out.stereo = { name: cam.name, size: cam.width + "x" + cam.height, mirrored: HandTracker.isMirrored(), state: RigLive._state(), list: $("cameraSelect").selectedOptions[0].textContent, dialogClosed: $("rigsDialog").hidden };
    $("rigsSide").value = "both";
    $("rigsSide").dispatchEvent(new Event("change"));
    await until(() => HandTracker.getCamera().width === 1280, 5000);
    out.both = HandTracker.getCamera().width + "x" + HandTracker.getCamera().height;
    $("rigsSide").value = "left";
    $("rigsSide").dispatchEvent(new Event("change"));
    // A stale camera can't be watched, and what was showing carries on.
    await pick("rig-e");
    await until(() => !$("rigsError").hidden, 8000);
    out.stale = { error: $("rigsError").textContent, still: watching() };
    // A camera with only keyframes: decoded, full size.
    await pick("rig-d");
    await until(() => RigLive._state() && RigLive._state().host === "rig-d" && RigLive._state().frames >= 2, 10000);
    out.keyframes = { watching: watching(), kind: RigLive._state() && RigLive._state().kind, frames: RigLive._state() && RigLive._state().frames };
    // A recording rig with its preview flag off can be watched too.
    await pick("rig-f");
    await until(() => RigLive._state() && RigLive._state().host === "rig-f" && RigLive._state().frames >= 2, 10000);
    out.recording = watching();
    await pick("rig-f"); // again: back to the camera
    await until(() => !HandTracker.getCamera().stream, 10000);
    // Lock onto a rig that starts recording: the one that started last (F, 5 s in); after you
    // leave it, that recording isn't locked onto again.
    if ($("rigsDialog").hidden) $("rigsBtn").click();
    $("rigsFollow").checked = true;
    $("rigsFollow").dispatchEvent(new Event("change"));
    await until(() => RigLive._state() && RigLive._state().locked && /locked on/.test($("sourceNote").textContent), 10000);
    out.locked = RigLive._state() && { host: RigLive._state().host, camera: RigLive._state().camera, locked: RigLive._state().locked, note: $("sourceNote").textContent.includes(", recording (locked on),") };
    await pick("rig-f"); // leave it
    await until(() => !RigLive.isActive() || RigLive._state().host !== "rig-f", 5000);
    await RigLive._followTick();
    await until(() => RigLive.isActive(), 5000);
    out.afterLeaving = RigLive._state() && RigLive._state().host;
    $("rigsFollow").checked = false;
    $("rigsFollow").dispatchEvent(new Event("change"));
    RigLive.stop();
    await until(() => !HandTracker.getCamera().stream && HandTracker.getCamera().width > 0, 10000);
    out.back = { stream: HandTracker.getCamera().stream, active: RigLive.isActive(), width: HandTracker.getCamera().width };
    if ($("rigsDialog").hidden) $("rigsBtn").click();
    await until(() => !$("rigsSignOut").hidden);
    $("rigsSignOut").click();
    await until(() => !$("rigsSignIn").hidden);
    out.signedOut = !$("rigsSignIn").hidden;
    $("rigsClose").click();
    RigLive.setShown(false);
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  const servedAtEnd = sim.served();
  await new Promise((res) => setTimeout(res, 1500));
  const servedAfter = sim.served() - servedAtEnd;
  sim.stop();
  const st = r.stereo || {};
  check("Live Rigs: each rig's health from the dashboard (temperature, space, cameras, uploads, power warnings) and its sessions of the last week once asked for (uploaded and still on it, newest first, one on both shown once); a rig that doesn't say, says why",
    /61 °C/.test(r.health || "") && /120 GB free \(2\.5 h\)/.test(r.health || "") && /2 cameras/.test(r.health || "") && /uploading 3\.7 MB\/s/.test(r.health || "") && /3 to upload/.test(r.health || "") && /under-voltage since it started/.test(r.health || "") && /slowed by heat since/.test(r.health || "") &&
      (r.sessions || []).length === 2 && /on the rig/.test(r.sessions[0]) && /2:00/.test(r.sessions[0]) && /uploaded · lab/.test(r.sessions[1]) && /2\.1 GB/.test(r.sessions[1]) && r.noSessions && r.closed &&
      /last seen 3 days ago/.test(r.offline || ""),
    JSON.stringify({ health: r.health, offline: r.offline, sessions: r.sessions, noSessions: r.noSessions, closed: r.closed }));
  check("Live Rigs: signs in on the dashboard's own page and lists rigs (recording first; ones without a preview can't be picked); a stereo camera's JPEGs are tracked as the source (one view, not mirrored)",
    r.asksToSignIn && JSON.stringify(r.rows) === JSON.stringify(["Rig A:head", "Rig F:head,chest", "Rig D:head", "Rig E:head", "Rig B:chest(off)", "Rig C:"]) &&
      st.name === "Rig A · head" && st.size === "640x400" && st.mirrored === false && st.state && st.state.stereo && st.state.kind === "jpeg" && /Live: Rig A/.test(st.list) && st.dialogClosed && r.both === "1280x400",
    JSON.stringify({ rows: r.rows, stereo: st, both: r.both, error: r.error }));
  check("Live Rigs: a camera with only H.264 keyframes is decoded at full size; a stale camera says so and what was showing carries on; a recording rig can be watched even with its preview flag off",
    r.keyframes && r.keyframes.kind === "keyframe" && r.keyframes.watching === "Rig D · head 640x360" && r.keyframes.frames >= 2 &&
      r.stale && /isn't sending new pictures \(its latest is 13 days old\)/.test(r.stale.error) && /^Rig A · head/.test(r.stale.still) && r.recording === "Rig F · head 640x360",
    JSON.stringify({ keyframes: r.keyframes, stale: r.stale, recording: r.recording }));
  check("Live Rigs: locks onto the rig that started recording last and says so; a recording you leave isn't locked onto again; back to the camera, nothing more is asked for, and nothing on the dashboard is changed",
    r.locked && r.locked.host === "rig-f" && r.locked.camera === "head" && r.locked.locked && r.locked.note && r.afterLeaving === "rig-a" &&
      r.back && !r.back.stream && !r.back.active && r.back.width > 0 && r.signedOut && servedAfter === 0 && sim.writes.length === 0,
    JSON.stringify({ locked: r.locked, afterLeaving: r.afterLeaving, back: r.back, signedOut: r.signedOut, servedAfter, writes: sim.writes }));
}

// Test videos made with the bundled ffmpeg: [file name, ffmpeg output options].
const TEST_VIDEOS = [
  ["h264.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]],
  ["vp9.webm", ["-c:v", "libvpx-vp9", "-b:v", "1M"]],
  ["h264.mkv", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]],
  ["mpeg4.avi", ["-c:v", "mpeg4", "-q:v", "4"]],
  ["mpeg2.mpg", ["-c:v", "mpeg2video", "-q:v", "4"]],
  ["wmv2.wmv", ["-c:v", "wmv2", "-q:v", "4"]],
  ["flv1.flv", ["-c:v", "flv1", "-q:v", "4"]],
  ["theora.ogv", ["-c:v", "libtheora", "-q:v", "6"]],
  ["h264.ts", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mpegts"]],
  ["prores.mov", ["-c:v", "prores_ks", "-profile:v", "0"]],
  // Formats known by other names: a GoPro low-res preview (MP4 inside), a camcorder's
  // MPEG-2 .mod, a Windows Media Center recording and RealVideo.
  ["gopro.lrv", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4"]],
  ["camcorder.mod", ["-c:v", "mpeg2video", "-q:v", "4", "-f", "vob"]],
  ["media-center.wtv", ["-c:v", "mpeg2video", "-q:v", "4", "-f", "wtv"]],
  ["realvideo.rm", ["-c:v", "rv20", "-q:v", "4"]],
];

// Adds metadata keys to an MP4/MOV the way phones write them: a QuickTime "meta" box
// (hdlr "mdta", keys, ilst) at the end of moov, which must be the file's last box.
function withPhoneMetadata(src, dst, keys) {
  const buf = fs.readFileSync(src);
  let moov = -1;
  for (let pos = 0; pos + 8 <= buf.length; pos += buf.readUInt32BE(pos)) {
    if (buf.toString("latin1", pos + 4, pos + 8) === "moov") moov = pos;
  }
  if (moov < 0 || moov + buf.readUInt32BE(moov) !== buf.length) throw new Error(`${src}: moov isn't the last box`);
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
  const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(8 + body.length), typeof type === "number" ? u32(type) : Buffer.from(type, "latin1"), body]); };
  const names = Object.keys(keys);
  const meta = box("meta",
    box("hdlr", u32(0), u32(0), Buffer.from("mdta"), Buffer.alloc(12), Buffer.from([0])),
    box("keys", u32(0), u32(names.length), ...names.map((k) => Buffer.concat([u32(k.length + 8), Buffer.from("mdta"), Buffer.from(k)]))),
    box("ilst", ...names.map((k, i) => box(i + 1, box("data", u32(1), u32(0), Buffer.from(keys[k]))))));
  const out = Buffer.concat([buf, meta]);
  out.writeUInt32BE(buf.readUInt32BE(moov) + meta.length, moov);
  fs.writeFileSync(dst, out);
}

async function checkVideoFiles(win, js) {
  const dir = path.join(outDir, "videos");
  fs.mkdirSync(dir, { recursive: true });
  // A second each (they play in real time), but the last two: the recording check below plays it again.
  const last = TEST_VIDEOS[TEST_VIDEOS.length - 1][0];
  const seconds = (name) => (name === last ? 2 : 1);
  for (const [name, opts] of TEST_VIDEOS) {
    spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-t", String(seconds(name)), ...opts, path.join(dir, name)]);
  }
  // Opens a file the way the Open Video button does; returns what was tracked.
  const open = (file) => js(`(async () => {
    window.__videoFrames = [];
    if (!window.__videoHook) {
      window.__videoHook = true;
      HandTracker.onHandLandmarks(({ timestamp }) => { if (HandTracker.getSource() === "file") window.__videoFrames.push(timestamp); });
    }
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(file).toString("base64"))}), (c) => c.charCodeAt(0));
    const ok = await HandTrackerApp.openVideo(${JSON.stringify(path.basename(file))}, URL.createObjectURL(new Blob([bytes])), ${JSON.stringify(file)});
    if (!ok) return { ok, note: document.getElementById("sourceNote").textContent };
    const v = document.getElementById("video");
    for (let i = 0; i < 300 && !v.ended; i++) await new Promise((r) => setTimeout(r, 100));
    const f = window.__videoFrames;
    return { ok, converted: v.currentSrc.startsWith("app:"), frames: f.length, last: f[f.length - 1], ordered: f.every((t, i) => i === 0 || t > f[i - 1]), fps: HandTracker.file.fps(), mirrored: HandTracker.isMirrored() };
  })()`);

  const summary = [];
  let allGood = true;
  for (const [name] of TEST_VIDEOS) {
    const r = await open(path.join(dir, name));
    // Every frame, the last one at its own time (frame 29 at 966.7 ms, or 59 at 1966.7).
    const frames = seconds(name) * 30;
    const good = r.ok && r.frames === frames && r.ordered && Math.abs(r.last - ((frames - 1) * 1000) / 30) < 5 && Math.abs(r.fps - 30) < 0.1 && !r.mirrored;
    allGood = allGood && good;
    summary.push(r.ok ? `${name} ${r.converted ? "converted" : "native"} ${r.frames}f${r.mirrored ? " MIRRORED" : ""}` : `${name} FAILED ${r.note}`);
  }
  check(`${TEST_VIDEOS.length} video formats open (not mirrored) and every frame is tracked in order`, allGood, summary.join(", "));

  // Video recorded while tracking a file is re-timed to the source on export.
  const rec = await js(`(async () => {
    const v = document.getElementById("video");
    document.getElementById("layoutSelect").value = "camera";
    HandTracker.file.pause();
    HandTracker.file.seek(0);
    await new Promise((r) => setTimeout(r, 300));
    document.getElementById("videoBtn").click();
    HandTracker.file.play();
    for (let i = 0; i < 300 && !v.ended; i++) await new Promise((r) => setTimeout(r, 100));
    for (let i = 0; i < 50 && document.getElementById("exportCard").hidden; i++) await new Promise((r) => setTimeout(r, 100));
    const info = document.getElementById("clipInfo").textContent;
    document.querySelectorAll("#formatGrid input").forEach((i) => { i.checked = i.value === "mp4"; });
    document.getElementById("exportName").value = "from-video-file";
    document.getElementById("exportBtn").click();
    for (let i = 0; i < 200 && !document.querySelector("#exportResults li"); i++) await new Promise((r) => setTimeout(r, 150));
    return { info, saved: document.querySelectorAll("#exportResults li.ok").length };
  })()`);
  // (its labels a layer of their own, 2026-11-26: the MP4 with them drawn in, "… (labels).mp4", and the clean .mkv
  // with them as tracks, re-timed too)
  const outMp4 = path.join(outDir, "from-video-file (labels).mp4"), outMkv = path.join(outDir, "from-video-file.mkv");
  const probe = fs.existsSync(outMp4) ? spawnSync(exporter.ffmpegPath, ["-hide_banner", "-i", outMp4, "-f", "null", "-"], { encoding: "utf8" }) : { stderr: "" };
  const dur = /Duration: 00:00:(\d+\.\d+)/.exec(probe.stderr);
  const frames = /frame=\s*(\d+)/g, counts = [...probe.stderr.matchAll(frames)];
  const outFrames = counts.length ? Number(counts[counts.length - 1][1]) : 0;
  const mkvInfo = fs.existsSync(outMkv) ? await exporter.probe(outMkv) : null;
  check("Video recorded from a file exports at the source's real speed (the labels drawn in; and its clean .mkv, re-timed too)",
    rec.saved === 2 && dur && Math.abs(Number(dur[1]) - 2) < 0.15 && Math.abs(outFrames - 60) <= 2 && mkvInfo && Math.abs(mkvInfo.duration - 2) < 0.15,
    `${rec.info}; exported ${dur ? dur[1] : "?"} s, ${outFrames} frames; .mkv ${mkvInfo ? mkvInfo.duration : "?"} s`);

  // Motion capture over the whole video (these test videos have no hands, so nothing is captured).
  const cap = await js(`(async () => {
    document.getElementById("vidCapture").click();
    const v = document.getElementById("video");
    await new Promise((r) => setTimeout(r, 300));
    const started = RobotMotion.isRecording();
    for (let i = 0; i < 300 && !v.ended; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 300));
    return { started, stillRecording: RobotMotion.isRecording(), status: document.getElementById("motionStatus").textContent };
  })()`);
  check("Capture Whole Video runs from the start and stops at the end", cap.started && !cap.stillRecording && /No frames captured/.test(cap.status), JSON.stringify(cap));

  // A video recorded mirrored (a selfie video saved as previewed): with Mirrored video on,
  // MediaPipe gets each frame flipped back and the picture shows it that way. Measured as
  // how far the tracked picture and the stage are from the video's frame drawn as it is
  // and drawn flipped (mean difference per colour channel, 0-255).
  await js(`window.__mirrorState = () => {
    const v = document.getElementById("video");
    const w = 160, h = 90;
    const grab = (draw) => {
      const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
      const x = c.getContext("2d");
      draw(x);
      return x.getImageData(0, 0, w, h).data;
    };
    const plain = grab((x) => x.drawImage(v, 0, 0, w, h));
    const flipped = grab((x) => { x.translate(w, 0); x.scale(-1, 1); x.drawImage(v, 0, 0, w, h); });
    const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) if (i % 4 !== 3) s += Math.abs(a[i] - b[i]); return Math.round(s / (a.length * 0.75)); };
    const from = (image) => { const got = grab((x) => x.drawImage(image, 0, 0, w, h)); return { plain: diff(got, plain), flipped: diff(got, flipped) }; };
    return {
      button: document.getElementById("vidMirrored").textContent.trim(),
      on: HandTracker.isFileMirrored(),
      tracked: from(HandTracker.getFrameImage()),
      stage: from(document.getElementById("stage")),
      frames: window.__videoFrames.length,
      saved: JSON.parse(localStorage.getItem("hand-tracker:prefs")).mirroredVideos || {},
      note: document.getElementById("sourceNote").hidden ? "" : document.getElementById("sourceNote").textContent,
    };
  }; true`);
  const mirrorState = () => js("window.__mirrorState()");
  const clickMirrored = () => js(`(async () => {
    document.getElementById("vidMirrored").click();
    await new Promise((r) => setTimeout(r, 500)); // the paused frame is tracked again
    return true;
  })()`);
  const asIs = (s) => s.tracked.plain <= 2 && s.stage.plain <= 2 && s.tracked.flipped >= 20 && s.stage.flipped >= 20;
  const flippedBack = (s) => s.tracked.flipped <= 2 && s.stage.flipped <= 2 && s.tracked.plain >= 20 && s.stage.plain >= 20;
  await open(path.join(dir, "h264.mp4"));
  const before = await mirrorState();
  await clickMirrored();
  const turnedOn = await mirrorState();
  await open(path.join(dir, "vp9.webm"));
  const other = await mirrorState();
  await open(path.join(dir, "h264.mp4"));
  const reopened = await mirrorState();
  await clickMirrored();
  const turnedOff = await mirrorState();
  check("Mirrored video: the picture is flipped back before tracking and shown that way",
    before.button === "Mirrored video: OFF" && !before.on && asIs(before) &&
      turnedOn.button === "Mirrored video: ON" && turnedOn.on && flippedBack(turnedOn) && turnedOn.frames === before.frames + 1,
    JSON.stringify({ before, turnedOn }));
  check("Mirrored video is remembered for that video only",
    !other.on && other.button === "Mirrored video: OFF" && asIs(other) &&
      reopened.on && reopened.button === "Mirrored video: ON" && flippedBack(reopened) && reopened.saved["h264.mp4"] === true &&
      !turnedOff.on && asIs(turnedOff) && turnedOff.saved["h264.mp4"] === false,
    JSON.stringify({ other, reopened, turnedOff }));

  // Phone videos: Android saves front-camera videos mirrored, so they open flipped back
  // unless their rotation says back camera (upright, the front camera's video is turned
  // 270°, the back one's 90°); iPhones don't mirror them. Made like the phones make them:
  // Android's metadata keys in moov/meta, and the rotation in the video track's matrix.
  const h264 = path.join(dir, "h264.mp4");
  const phoneVideos = {
    "android-front.mp4": { rotation: 90, keys: { "com.android.version": "14" }, mirrored: true }, // ffmpeg's rotation is anticlockwise
    "android-back.mp4": { rotation: 270, keys: { "com.android.version": "14" }, mirrored: false },
    "android-sideways.mp4": { keys: { "com.android.version": "14" }, mirrored: true },
    "iphone.mov": { keys: { "com.apple.quicktime.make": "Apple", "com.apple.quicktime.model": "iPhone 15" }, mirrored: false },
    "h264.mp4": { mirrored: false },
  };
  for (const [name, spec] of Object.entries(phoneVideos)) {
    if (!spec.keys) continue;
    const rotated = path.join(dir, `rotated-${name}`);
    spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", ...(spec.rotation ? ["-display_rotation", String(spec.rotation)] : []), "-i", h264, "-c", "copy", rotated]);
    withPhoneMetadata(rotated, path.join(dir, name), spec.keys);
  }
  const origins = await js(`(async () => {
    const out = {};
    for (const [name, b64] of Object.entries(${JSON.stringify(Object.fromEntries(Object.keys(phoneVideos).map((n) => [n, fs.readFileSync(path.join(dir, n)).toString("base64")])))})) {
      const origin = await VideoOrigin.read(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
      out[name] = { ...origin, mirrored: VideoOrigin.mirroredByDefault(origin).mirrored };
    }
    return out;
  })()`);
  check("Phone videos: Android front camera (or held sideways) mirrored, back camera and iPhone not",
    Object.entries(phoneVideos).every(([name, spec]) => origins[name] && origins[name].mirrored === spec.mirrored) &&
      origins["android-front.mp4"].camera === "front" && origins["android-back.mp4"].camera === "back" && origins["iphone.mov"].phone === "iphone",
    JSON.stringify(origins));

  await open(path.join(dir, "android-sideways.mp4"));
  const phoneDefault = await mirrorState();
  await clickMirrored();
  await open(path.join(dir, "android-sideways.mp4"));
  const phoneChosen = await mirrorState();
  check("An Android video opens flipped back, saying why; turning it off is remembered",
    phoneDefault.on && phoneDefault.button === "Mirrored video: ON" && flippedBack(phoneDefault) && /Android phone/.test(phoneDefault.note) &&
      !phoneChosen.on && asIs(phoneChosen) && !phoneChosen.note && phoneChosen.saved["android-sideways.mp4"] === false,
    JSON.stringify({ phoneDefault, phoneChosen }));

  await js("HandTrackerApp.backToCamera()");
  let camera = "";
  for (let i = 0; i < 20 && !/^camera [1-9]/.test(camera); i++) {
    await sleep(500);
    camera = await js("HandTracker.getSource() + ' ' + HandTracker.getCamera().width");
  }
  check("Use Camera returns to the live camera", /^camera [1-9]/.test(camera), camera);
}

// Picks files in a page's file input as if chosen in its file picker (real files, with
// their paths on disk), which fires its change event.
async function pickFiles(wc, selector, files) {
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  const { root } = await wc.debugger.sendCommand("DOM.getDocument", { depth: 0 });
  const { nodeId } = await wc.debugger.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector });
  await wc.debugger.sendCommand("DOM.setFileInputFiles", { nodeId, files });
}

// First frame of a video (or the frame at `at` seconds), 64x36 grey.
function frameAt(file, at = 0) {
  const r = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=64:36", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 1 << 20 });
  return r.stdout || Buffer.alloc(0);
}
const frameDiff = (a, b) => (a.length && a.length === b.length ? a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length : Infinity);
function videoSeconds(file) {
  const m = /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(spawnSync(exporter.ffmpegPath, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

// Several videos opened at once: tracked in turn, then synced from the hand movement.
// Two cameras of one rig (the second started 1.5 s later, further away) line up; a video
// of something else doesn't, and goes to the motion capture queue and the Recording
// Viewer's export queue instead. Hands are simulated (rigSimulation), keyed to each
// video's own clock.
async function checkSeveralVideos(win, js) {
  const wc = win.webContents;
  const dir = path.join(outDir, "rig");
  fs.mkdirSync(dir, { recursive: true });
  const video = (name) => path.join(dir, name);
  for (const name of ["cam-a.mp4", "cam-b.mp4", "other.mp4"]) {
    spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-t", "8", "-c:v", "libx264", "-pix_fmt", "yuv420p", video(name)]);
  }
  await js(rigSimulation({ "cam-a.mp4": { seed: 11, start: 0, view: 0 }, "cam-b.mp4": { seed: 11, start: 1.5, view: 1 }, "other.mp4": { seed: 97, start: 0, view: 0 } }));
  const state = `({
    message: document.getElementById("multiMessage").hidden ? "" : document.getElementById("multiMessage").textContent,
    ok: document.getElementById("multiMessage").classList.contains("ok"),
    synced: !document.getElementById("multiSynced").hidden,
    failed: !document.getElementById("multiFailed").hidden,
    rows: [...document.querySelectorAll("#multiRows tr")].map((tr) => [...tr.cells].map((c) => c.textContent)),
    note: document.getElementById("multiNote").textContent,
    running: MultiVideo.isRunning(),
  })`;
  const syncVideos = async (names) => {
    await pickFiles(wc, "#videoFileInput", names.map(video));
    for (let i = 0; i < 240; i++) {
      await sleep(500);
      const s = await js(state);
      if (s.message && !s.running) return s;
    }
    return js(state);
  };
  const viewerWin = new BrowserWindow({
    show: false, width: 920, height: 1600,
    webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true },
  });
  await viewerWin.loadURL("app://hand-tracker/viewer.html");
  const viewer = (code) => viewerWin.webContents.executeJavaScript(code, true);
  const viewerQueue = `({
    shown: !document.getElementById("queueCard").hidden,
    items: [...document.querySelectorAll("#queueList li")].map((li) => li.textContent),
    note: document.getElementById("queueNote").textContent,
  })`;
  const viewerHas = async (n) => {
    for (let i = 0; i < 40; i++) {
      const q = await viewer(viewerQueue);
      if (q.items.filter((t) => /Remove$/.test(t)).length === n) return q;
      await sleep(250);
    }
    return viewer(viewerQueue);
  };

  // Two cameras of the same moment.
  const rig = await syncVideos(["cam-a.mp4", "cam-b.mp4"]);
  // Columns: video, role, length, tracked, lines up.
  const offsetOf = (s, name) => {
    const row = s.rows.find((r) => r[0] === name);
    if (!row) return NaN;
    if (row[4] === "reference") return 0;
    const m = /([+−])(\d+\.\d+) s/.exec(row[4]);
    return m ? (m[1] === "−" ? -1 : 1) * Number(m[2]) : NaN;
  };
  const lag = offsetOf(rig, "cam-b.mp4") - offsetOf(rig, "cam-a.mp4");
  check("Two videos of one moment are tracked and synced from the hand movement (the second camera started 1.5 s later)",
    rig.ok && rig.synced && !rig.failed && /^Synced/.test(rig.message) && Math.abs(lag - 1.5) <= 0.05 && rig.rows.every((r) => /Right/.test(r[3])),
    `${rig.message} | ${rig.rows.map((r) => r.join(" / ")).join(" | ")}`);

  // Roles: given in order (the names don't say), and the second camera's changed to the right wrist.
  const rolesGiven = await js(`(() => {
    const sel = document.querySelectorAll("#multiRows select.role");
    const before = [...sel].map((s) => s.value);
    sel[1].value = "wrist_right";
    sel[1].dispatchEvent(new Event("change", { bubbles: true }));
    return { before, after: [...document.querySelectorAll("#multiRows select.role")].map((s) => s.value) };
  })()`);
  await js(`document.getElementById("multiName").value = "rig"; document.getElementById("multiSaveBtn").click(); true`);
  for (let i = 0; i < 40 && (await js(`document.querySelectorAll("#multiResults li").length`)) < 3; i++) await sleep(250);
  const load = (name) => (fs.existsSync(path.join(outDir, name)) ? JSON.parse(fs.readFileSync(path.join(outDir, name), "utf8")) : null);
  const a = load("rig-head.json"), b = load("rig-wrist_right.json"), report = load("rig-sync.json");
  check("Several videos: each has a role (given in order, or picked); the synced files are named after it and say it, as does the report",
    rolesGiven.before.join() === "head,chest" && rolesGiven.after.join() === "head,wrist_right" && a && b && a.camera_role === "head" && b.camera_role === "wrist_right" &&
      report && report.videos.map((v) => v.role).join() === "head,wrist_right",
    JSON.stringify({ rolesGiven, files: fs.readdirSync(outDir).filter((f) => f.startsWith("rig")), roles: [a && a.camera_role, b && b.camera_role], report: report && report.videos }));
  // On the shared clock, both cameras' wrists are in the same place at the same time (the
  // second camera's view mapped back: x = 0.2 + 0.7 x, y = 0.2 + 0.7 y); half a second
  // apart, they aren't.
  const apart = (shift) => {
    const wa = a.hands[0].trajectories.end_effector, wb = b.hands[0].trajectories.end_effector, d = [];
    for (const [t, x, y] of wa) {
      const k = wb.findIndex((p) => p[0] >= t + shift);
      if (k <= 0) continue;
      const [t0, x0, y0] = wb[k - 1], [t1, x1, y1] = wb[k], u = (t + shift - t0) / (t1 - t0 || 1);
      d.push(Math.hypot((x0 + (x1 - x0) * u - 0.2) / 0.7 - x, (y0 + (y1 - y0) * u - 0.2) / 0.7 - y));
    }
    return { n: d.length, mean: d.reduce((sum, v) => sum + v, 0) / (d.length || 1) };
  };
  const same = a && b ? apart(0) : { n: 0, mean: Infinity }, shifted = a && b ? apart(0.5) : { n: 0, mean: 0 };
  const length = report && report.length_s;
  check("Synced motion capture: each video's on one shared clock, trimmed to the stretch both cover, with a -sync.json report",
    a && b && report && Math.abs(length - 6.5) < 0.1 && Math.abs(a.duration - b.duration) < 0.05 && a.hands[0].frames[0].t < 0.25 && b.hands[0].frames[0].t < 0.25 &&
      same.n > 100 && same.mean < 0.01 && shifted.mean > same.mean * 5 && report.videos.length === 2,
    a && b && report ? `${length} s shared; wrists ${same.mean.toFixed(4)} of the picture apart on average (${shifted.mean.toFixed(4)} half a second off), ${same.n} compared; trim starts ${report.videos.map((v) => `${v.name} ${v.trim_start_s}`).join(", ")}` : fs.readdirSync(outDir).filter((f) => f.startsWith("rig")).join(" "));

  const viewerBefore = await viewer(viewerQueue);
  await js(`document.getElementById("multiViewerBtn").click(); true`);
  const syncedQueued = await viewerHas(2);
  check("Synced videos go to the Recording Converter's queue, trimmed to the shared stretch (an open converter shows them at once)",
    !viewerBefore.shown && syncedQueued.shown && syncedQueued.items.length === 2 && syncedQueued.items.every((t) => /synced: 0:0\d\.\d\d for 0:06\.[45]\d/.test(t)),
    JSON.stringify({ viewerBefore, syncedQueued }));

  // A video of something else doesn't line up.
  const other = await syncVideos(["cam-a.mp4", "other.mp4"]);
  check("Videos whose hand movement doesn't match aren't synced: an error says the motion capture doesn't line up, and why",
    !other.ok && other.failed && !other.synced && /^The motion capture data doesn't line up/.test(other.message) && /other\.mp4|cam-a\.mp4/.test(other.message),
    other.message);

  // ...so each goes to the motion capture queue (tracked already), plus one more video
  // added to the queue on its own (tracked when the queue runs).
  await js(`document.getElementById("multiQueueBtn").click(); true`);
  await pickFiles(wc, "#queueFileInput", [video("cam-b.mp4")]);
  const queued = await js(`[...document.querySelectorAll("#queueRows li")].map((li) => li.textContent)`);
  await js(`document.getElementById("queueRunBtn").click(); true`);
  let ran = null;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    ran = await js(`({ running: MultiVideo.isRunning(), note: document.getElementById("queueNote").textContent, rows: [...document.querySelectorAll("#queueRows li")].map((li) => li.className + " " + li.textContent) })`);
    if (!ran.running && ran.note) break;
  }
  const motions = ["cam-a", "other", "cam-b"].map((n) => load(`${n}-motion.json`));
  check("The motion capture queue saves each video's motion capture on its own (tracking the ones not tracked yet)",
    queued.length === 3 && /waiting to be tracked/.test(queued[2]) && ran.rows.every((r) => /^ok /.test(r)) && /Saved 3 files/.test(ran.note) &&
      motions.every((m) => m && m.hands.length === 1 && m.hands[0].frames.length > 200),
    JSON.stringify({ queued, ran, frames: motions.map((m) => m && m.hands[0] && m.hands[0].frames.length) }));

  // ...and to the Recording Converter's queue, each converted on its own.
  await js(`document.getElementById("multiViewerQueueBtn").click(); true`);
  const allQueued = await viewerHas(4);
  const converted = await viewer(`(async () => {
    document.querySelectorAll("#queueGrid input").forEach((i) => { i.checked = i.value === "mp4"; });
    document.getElementById("queueConvertBtn").click();
    for (let i = 0; i < 600 && !/^Converted/.test(document.getElementById("queueNote").textContent); i++) await new Promise((r) => setTimeout(r, 250));
    return ${viewerQueue};
  })()`);
  const out = (name) => path.join(outDir, name);
  const seconds = Object.fromEntries(["cam-a-synced.mp4", "cam-b-synced.mp4", "cam-a.mp4", "other.mp4"].map((n) => [n, fs.existsSync(out(n)) ? videoSeconds(out(n)) : 0]));
  // Each synced video starts where the shared stretch starts in it.
  const starts = report ? Object.fromEntries(report.videos.map((v) => [v.name, v.trim_start_s])) : {};
  const firstA = frameAt(out("cam-a-synced.mp4")), firstB = frameAt(out("cam-b-synced.mp4"));
  const startsRight = [[firstA, "cam-a.mp4"], [firstB, "cam-b.mp4"]].every(([first, name]) => {
    const at = starts[name];
    const here = frameDiff(first, frameAt(video(name), at)), before = frameDiff(first, frameAt(video(name), Math.max(0, at - 0.5))), after = frameDiff(first, frameAt(video(name), at + 0.5));
    return here < 2 && (at < 0.5 || here < before) && here < after;
  });
  check("The Recording Converter converts its queue one video after another: synced ones trimmed to the shared stretch, the others whole; done ones leave the queue",
    allQueued.items.length === 4 && /^Converted 4 of 4 videos; saved 4 files/.test(converted.note) && !converted.items.some((t) => /Remove$/.test(t)) &&
      Math.abs(seconds["cam-a-synced.mp4"] - length) < 0.1 && Math.abs(seconds["cam-b-synced.mp4"] - length) < 0.1 && Math.abs(seconds["cam-a.mp4"] - 8) < 0.1 && Math.abs(seconds["other.mp4"] - 8) < 0.1 && startsRight,
    JSON.stringify({ note: converted.note, seconds, starts, startsRight }));

  // Several videos chosen in the viewer itself go into its queue.
  await pickFiles(viewerWin.webContents, "#videoInput", [video("cam-a.mp4"), video("other.mp4")]);
  const picked = await viewerHas(2);
  await viewer(`document.getElementById("queueClearBtn").click(); true`);
  const cleared = await viewerHas(0);
  check("Several videos chosen in the Recording Converter go into its export queue; Clear empties it",
    picked.items.length === 2 && picked.items.every((t) => /Remove$/.test(t) && !/synced/.test(t)) && cleared.items.length === 1 && /empty/.test(cleared.items[0]),
    JSON.stringify({ picked, cleared }));

  viewerWin.destroy();
  if (wc.debugger.isAttached()) wc.debugger.detach();
  await js(`document.getElementById("multiClose").click(); document.getElementById("queueClearBtn").click(); Hands.prototype.send = window.__realSend; true`);
  await js("HandTrackerApp.backToCamera()");
}

// Black gloves: MediaPipe gets the picture with dark things (a glove) turned light and
// skin-coloured and their lighter surroundings dim; the picture on screen stays as it is.
// A dark square on a light background, as MediaPipe gets it with the button off and on.
async function checkBlackGloves(js) {
  const file = path.join(outDir, "videos", "dark-patch.mp4");
  fs.mkdirSync(path.dirname(file), { recursive: true }); // (run alone, no other check has made it)
  spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0xd8d8d8:size=640x360:rate=30", "-t", "1",
    "-vf", "drawbox=x=270:y=130:w=100:h=100:color=0x181818:t=fill", "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
  const r = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const sample = (image) => {
      const c = Object.assign(document.createElement("canvas"), { width: 64, height: 36 }), x = c.getContext("2d");
      x.drawImage(image, 0, 0, 64, 36);
      const d = x.getImageData(0, 0, 64, 36).data, at = (px, py) => [...d.slice((py * 64 + px) * 4, (py * 64 + px) * 4 + 3)];
      return { patch: at(32, 18), around: at(4, 4) };
    };
    let last = null;
    const real = Hands.prototype.send;
    Hands.prototype.send = async function (input) {
      last = sample(input.image);
      return real.call(this, input);
    };
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(file).toString("base64"))}), (c) => c.charCodeAt(0));
    await HandTrackerApp.openVideo("dark-patch.mp4", URL.createObjectURL(new Blob([bytes])), ${JSON.stringify(file)});
    HandTracker.file.pause();
    const again = async (at) => {
      last = null;
      HandTracker.file.seek(at);
      for (let i = 0; i < 100 && !last; i++) await sleep(100);
      await sleep(300);
      return last;
    };
    const out = { plain: await again(0.2) };
    document.getElementById("glovesToggle").click();
    out.button = document.getElementById("glovesToggle").textContent;
    out.gloved = await again(0.5);
    out.screen = sample(document.getElementById("stage"));
    out.saved = JSON.parse(localStorage.getItem("hand-tracker:prefs")).blackGloves;
    document.getElementById("glovesToggle").click();
    out.off = !HandTracker.getGloves() && JSON.parse(localStorage.getItem("hand-tracker:prefs")).blackGloves === false;
    Hands.prototype.send = real;
    return out;
  })()`);
  const dark = (c) => c && c.every((v) => v < 60), light = (c) => c && c.every((v) => v > 180);
  const skin = (c) => c && c[0] > 150 && c[0] > c[1] && c[1] > c[2], dim = (c) => c && c.every((v) => v < 80);
  check("Black gloves: MediaPipe gets dark things light and skin-coloured, their surroundings dim (the picture on screen unchanged); remembered",
    r.plain && dark(r.plain.patch) && light(r.plain.around) && r.gloved && skin(r.gloved.patch) && dim(r.gloved.around) &&
      dark(r.screen.patch) && light(r.screen.around) && r.button === "Black gloves: ON" && r.saved === true && r.off,
    JSON.stringify(r));
  await js("HandTrackerApp.backToCamera()");
}

// Mirror follows the camera: on for selfie cameras (and webcams that don't say which way
// they face, like the test camera), off for rear ones; the button's choice is remembered.
async function checkMirrorDefaults(js) {
  const state = () => js("({ on: HandTracker.isMirrored(), button: document.getElementById('mirrorToggle').textContent.trim(), facing: HandTracker.getCamera().facing })");
  // Reopens the camera the way changing the resolution does.
  const reopen = () => js(`(async () => {
    document.getElementById("resolutionSelect").dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 100));
    for (let i = 0; i < 100 && !document.getElementById("stageMessage").hidden; i++) await new Promise((r) => setTimeout(r, 100));
    return true;
  })()`);
  const webcam = await state();
  await js(`window.__getSettings = MediaStreamTrack.prototype.getSettings;
    MediaStreamTrack.prototype.getSettings = function () { return { ...window.__getSettings.call(this), facingMode: "environment" }; }; true`);
  await reopen();
  const rear = await state();
  await js(`MediaStreamTrack.prototype.getSettings = function () { return { ...window.__getSettings.call(this), facingMode: "user" }; }; true`);
  await reopen();
  const front = await state();
  await js("MediaStreamTrack.prototype.getSettings = window.__getSettings; true");
  // Browsers that don't report the direction, only a name like "camera2 0, facing back".
  await js(`window.__label = Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype, "label");
    Object.defineProperty(MediaStreamTrack.prototype, "label", { configurable: true, get() { return "camera2 0, facing back"; } }); true`);
  await reopen();
  const named = await state();
  await js(`Object.defineProperty(MediaStreamTrack.prototype, "label", window.__label); true`);
  await reopen();
  const again = await state();
  check("Mirror is on for selfie cameras and webcams, off for rear cameras",
    webcam.on && webcam.button === "Mirror: ON" && !rear.on && rear.button === "Mirror: OFF" && rear.facing === "environment" && front.on && front.facing === "user" &&
      !named.on && named.facing === "environment" && again.on,
    JSON.stringify({ webcam, rear, front, named }));

  await js("document.getElementById('mirrorToggle').click(); true");
  await reopen();
  const kept = await state();
  await js("document.getElementById('mirrorToggle').click(); true");
  const saved = await js("JSON.parse(localStorage.getItem('hand-tracker:prefs')).mirrorByCamera[HandTracker.getCamera().deviceId]");
  check("The Mirror button's choice is remembered for that camera", !kept.on && kept.button === "Mirror: OFF" && saved === true && (await js("HandTracker.isMirrored()")),
    JSON.stringify(kept));
}

// 7. Recording Converter: open and convert hand recordings (JSON, CSV), C3D and OptiTrack .tak.
// 9. OptiTrack: Motive's live NatNet data, and a screen/window as the tracking source.
async function checkOptiTrack(js) {
  const status = () => js("({ status: document.getElementById('motiveStatus').textContent, info: document.getElementById('motiveInfo').textContent, button: document.getElementById('motiveConnect').textContent, locked: document.getElementById('motiveToggle').disabled })");
  const waitFor = async (test, tries = 60) => {
    let s;
    for (let i = 0; i < tries; i++) {
      s = await status();
      if (test(s)) return s;
      await sleep(250);
    }
    return s;
  };
  const connect = (multicast) => js(`(() => {
    document.getElementById("motiveServer").value = "127.0.0.1";
    document.getElementById("motiveMulticast").checked = ${multicast};
    document.getElementById("motiveConnect").click();
    return true;
  })()`);
  const disconnect = async () => {
    await js("document.getElementById('motiveConnect').click(); true");
    return waitFor((s) => s.button === "Connect");
  };
  // Hidden until More settings → OptiTrack Motive is on (remembered), with Motive's mention in
  // the window picker's note; on while Motive is connected; off again from the same button.
  const shown = () => js(`({ card: !document.getElementById("motiveCard").hidden, button: document.getElementById("motiveToggle").textContent,
    offered: !document.getElementById("motiveToggle").hidden, note: !document.getElementById("captureMotiveNote").hidden,
    saved: (JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).motiveShown })`);
  // (The real tracking back, if simulated hands ran before this, as with --only viewer: without it no picture is
  // drawn, and the video below has nothing in it.)
  await js("if (window.__realSend) Hands.prototype.send = window.__realSend; true");
  const motiveAtStart = await shown();
  await js("document.getElementById('motiveToggle').click(); true");
  const motiveOn = await shown();
  const motiveLayouts = () => js(`(() => {
    const sel = document.getElementById("layoutSelect");
    return { offered: [...sel.options].filter((o) => !o.hidden && !o.disabled).map((o) => o.value).join(","), value: sel.value,
      saved: (JSON.parse(localStorage.getItem("hand-tracker:prefs")) || {}).layout || "" };
  })()`);
  const layoutsBefore = await motiveLayouts();

  // Multicast (Motive's default), then unicast.
  const results = {};
  for (const multicast of [true, false]) {
    const sim = await startNatNetSim({ rate: 100, multicast });
    await connect(multicast);
    results[multicast ? "multicast" : "unicast"] = await waitFor((s) => /Connected to Motive 3\.5 \(NatNet 4\.1\)/.test(s.status) && /rigid body/.test(s.info));
    if (!multicast) {
      // Record with motion capture (the test camera shows no hands, so it's Motive's data only).
      await js("document.getElementById('motionBtn').click(); true");
      await sleep(2000);
      await js("document.getElementById('motionBtn').click(); true");
      for (let i = 0; i < 20 && (await js("document.getElementById('motionExportCard').hidden")); i++) await sleep(250);
      results.export = await js(`(async () => {
        const info = document.getElementById("motionInfo").textContent;
        document.getElementById("motionName").value = "motive-take";
        document.querySelectorAll("#motionFormatGrid input").forEach((i) => { i.checked = ["c3d", "trc", "json"].includes(i.value); });
        document.getElementById("motionExportBtn").click();
        for (let i = 0; i < 40 && document.querySelectorAll("#motionResults li").length < 3; i++) await new Promise((r) => setTimeout(r, 250));
        return { info, saved: document.querySelectorAll("#motionResults li.ok").length, note: document.getElementById("motionNote").textContent };
      })()`);

      // Record Video with Motive's view below the camera's: the clip's lower part is Motive's
      // markers (the rigid body's orange square, labelled markers' blue dots).
      results.layoutsConnected = await motiveLayouts();
      results.video = await js(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const realConfirm = window.confirm;
        window.confirm = () => true; // a previous clip may not have been exported
        try {
          const sel = document.getElementById("layoutSelect");
          sel.value = "camera+motive";
          sel.dispatchEvent(new Event("change"));
          document.getElementById("videoBtn").click();
          await wait(2500);
          document.getElementById("videoBtn").click();
          const v = document.getElementById("clipPreview");
          for (let i = 0; i < 60 && (document.getElementById("exportCard").hidden || v.readyState < 2); i++) await wait(100);
          const stage = document.getElementById("stage");
          const w = v.videoWidth, h = v.videoHeight;
          if (!w || !h) return { size: "0x0", error: document.getElementById("videoStatus").textContent || "no clip" };
          // A frame a second in: the clip's very first frame can come before Motive's view is in it.
          v.currentTime = 1;
          await new Promise((r) => { v.addEventListener("seeked", r, { once: true }); setTimeout(r, 3000); });
          const c = document.createElement("canvas");
          c.width = w; c.height = h;
          const ctx = c.getContext("2d");
          ctx.drawImage(v, 0, 0);
          const split = Math.round((stage.height / stage.width) * w);
          const count = (y0, y1, test) => {
            const d = ctx.getImageData(0, y0, w, y1 - y0).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if (test(d[i], d[i + 1], d[i + 2])) n++;
            return n;
          };
          const orange = (r, g, b) => r > 200 && g > 100 && g < 190 && b < 110;
          const blue = (r, g, b) => b > 200 && g > 150 && r < 160;
          const mv = document.getElementById("motiveView");
          return { size: w + "x" + h, stage: stage.width + "x" + stage.height, motive: mv.width + "x" + mv.height, split, orange: count(split, h, orange), blue: count(split, h, blue),
            info: document.getElementById("clipInfo").textContent };
        } finally {
          window.confirm = realConfirm;
        }
      })()`).catch((err) => ({ error: String(err && err.message || err) }));
    }
    results[multicast ? "afterMulticast" : "afterUnicast"] = await disconnect();
    sim.stop();
    await sleep(300);
  }
  await js("document.getElementById('motiveToggle').click(); true");
  const motiveOff = await shown();
  check("The Motive panel is hidden at first in the Windows app; More settings → OptiTrack Motive shows it (remembered) and Motive's mention in the window picker's note; it stays on while Motive is connected, and the button hides it again",
    motiveAtStart.offered && !motiveAtStart.card && !motiveAtStart.note && motiveAtStart.button === "OptiTrack Motive: OFF" &&
      motiveOn.card && motiveOn.note && motiveOn.button === "OptiTrack Motive: ON" && motiveOn.saved === true &&
      results.multicast.locked === true && results.afterUnicast.locked === false &&
      !motiveOff.card && !motiveOff.note && motiveOff.button === "OptiTrack Motive: OFF" && motiveOff.saved === false,
    JSON.stringify({ motiveAtStart, motiveOn, connected: results.multicast.locked, after: results.afterUnicast.locked, motiveOff }));
  check("Connects to Motive's NatNet stream over multicast (Motive's default)", /3 labelled \+ 1 unlabelled markers · 1 rigid body · 1 skeleton \(2 bones\)/.test(results.multicast.info),
    `${results.multicast.status} ${results.multicast.info}`);
  check("…and over unicast", /Connected/.test(results.unicast.status) && /rigid body/.test(results.unicast.info), `${results.unicast.status} ${results.unicast.info}`);

  // Motive's view in recorded video: offered only while Motive is connected; the chosen layout
  // comes back when it reconnects (and reads as the same layout without Motive meanwhile).
  const layoutsAfter = await motiveLayouts();
  await js(`(() => { const sel = document.getElementById("layoutSelect"); sel.value = "camera"; sel.dispatchEvent(new Event("change")); return true; })()`);
  const vid = results.video || {};
  const [vw, vh] = String(vid.size || "0x0").split("x").map(Number);
  const [sw, sh] = String(vid.stage || "1x1").split("x").map(Number);
  const [mw, mh] = String(vid.motive || "16x9").split("x").map(Number);
  check("Record Video can include Motive's view below the camera's (offered only while Motive is connected; remembered for when it reconnects)",
    !/motive/.test(layoutsBefore.offered) && results.layoutsConnected && /camera\+motive/.test(results.layoutsConnected.offered) && /camera\+3d\+motive/.test(results.layoutsConnected.offered) &&
      vw > 0 && Math.abs(vh / vw - (sh / sw + mh / mw)) < 0.02 && vid.orange > 100 && vid.blue > 20 &&
      !/motive/.test(layoutsAfter.offered) && layoutsAfter.value === "camera" && layoutsAfter.saved === "camera+motive",
    JSON.stringify({ before: layoutsBefore.offered, connected: results.layoutsConnected && results.layoutsConnected.offered, video: vid, after: layoutsAfter }));

  // The exported Motive markers: names from Motive, its frame rate, and positions in mm, Z-up.
  const c3dFile = path.join(outDir, "motive-take-motive.c3d");
  let detail = results.export ? `${results.export.info}; ${results.export.note}` : "no export";
  let ok = false;
  if (fs.existsSync(c3dFile) && fs.existsSync(path.join(outDir, "motive-take-motive.trc"))) {
    const c3d = validators.readC3D(c3dFile);
    const labels = c3d.params["POINT:LABELS"];
    const pivot = labels.indexOf("Wand_pivot");
    // Wand pivot: a 0.3 m circle 1 m up in Motive (Y-up) -> radius 300 mm around Z, at z = 1000 mm.
    const pts = c3d.data.map((f) => f[pivot]).filter((p) => p && p[3] >= 0);
    const radii = pts.map((p) => Math.hypot(p[0], p[1]));
    const heights = pts.map((p) => p[2]);
    const rate = c3d.header.rate;
    ok = ["Wand_1", "Wand_2", "Wand_3", "Wand_pivot", "Performer_Hip", "Performer_Chest"].every((l) => labels.includes(l)) &&
      pts.length > 50 && radii.every((r) => Math.abs(r - 300) < 1) && heights.every((z) => Math.abs(z - 1000) < 1) && Math.abs(rate - 100) < 40;
    detail = `${labels.length} points (${labels.join(", ")}), ${c3d.data.length} frames at ${rate.toFixed(1)} Hz; wand radius ${Math.min(...radii).toFixed(1)}–${Math.max(...radii).toFixed(1)} mm, height ${Math.min(...heights).toFixed(1)} mm`;
  }
  check("Motive's data records with motion capture and exports (names, rate, mm Z-up)", ok && results.export.saved === 3, detail);

  // A crop of the screen, picked in the picker, as the tracking source.
  const picked = await js(`(async () => {
    HandTrackerApp.openCapturePicker();
    const grid = document.getElementById("captureGrid");
    for (let i = 0; i < 40 && !grid.querySelector("button"); i++) await new Promise((r) => setTimeout(r, 250));
    const screen = [...grid.querySelectorAll("button")].find((b) => /Whole screen/.test(b.textContent));
    if (!screen) return { error: "no screen listed: " + grid.textContent.slice(0, 80) };
    screen.click();
    const v = document.getElementById("capturePreview");
    for (let i = 0; i < 40 && !(v.videoWidth > 0); i++) await new Promise((r) => setTimeout(r, 250));
    // Drag a box over the middle half of the preview.
    const stage = document.getElementById("cropStage"), r = v.getBoundingClientRect();
    const at = (type, fx, fy) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: r.left + fx * r.width, clientY: r.top + fy * r.height }));
    at("pointerdown", 0.25, 0.25); at("pointermove", 0.5, 0.5); at("pointermove", 0.75, 0.75); at("pointerup", 0.75, 0.75);
    const areaButton = document.getElementById("captureUseArea");
    const enabled = !areaButton.disabled;
    const full = { w: v.videoWidth, h: v.videoHeight };
    areaButton.click();
    for (let i = 0; i < 40 && !HandTracker.getCamera().screen; i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 2000));
    const cam = HandTracker.getCamera();
    const select = document.getElementById("cameraSelect");
    return { enabled, full, cam: { screen: cam.screen, width: cam.width, height: cam.height, crop: cam.crop }, fps: HandTracker.getFPS(),
      mirrored: HandTracker.isMirrored(), dialogClosed: document.getElementById("captureDialog").hidden,
      selected: select.options[select.selectedIndex].textContent };
  })()`);
  const half = picked.cam && picked.full && Math.abs(picked.cam.width / (picked.full.w || 1) - 0.5) < 0.05;
  check("Tracks the part of a screen dragged out in the picker (not mirrored)",
    !picked.error && picked.enabled && picked.cam.screen && half && picked.fps > 0 && !picked.mirrored && picked.dialogClosed && /^Window: .*\(part\)/.test(picked.selected),
    JSON.stringify(picked));
  // Back to the camera from the list.
  const back = await js(`(async () => {
    const select = document.getElementById("cameraSelect");
    select.value = select.options[0].value;
    select.dispatchEvent(new Event("change"));
    for (let i = 0; i < 40 && HandTracker.getCamera().screen; i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 1500));
    return { screen: HandTracker.getCamera().screen, width: HandTracker.getCamera().width, mirrored: HandTracker.isMirrored() };
  })()`);
  check("…and back to the camera", !back.screen && back.width > 0 && back.mirrored, JSON.stringify(back));
}

// 8. Recording Converter: open a video the page can't play (WMV, with sound) and convert it to every format.
// Hand Mouse, Remote Recording and Recording Converter, the apps of their own, as the computer apps
// open them (their pages, each in a window of its own with the app's preload, as electron/main.js
// opens them for --app mouse | remote | converter):
//  - Hand Mouse: this computer, a phone controlling it, the Bluetooth mouse (an iPhone or iPad's;
//    on a Mac, iPhone Mirroring) and My gestures, none of the phones' choices. "A phone controls
//    it" shows the code to pair a phone with, and back, stops listening for it; "This computer"
//    starts the camera and the hand mouse at once (a stand-in for the real mouse here), with the
//    computer's cameras to pick from, and back, stops both.
//  - Remote Recording: both choices; Be a rig is Hand Tracker's page as a rig (only the cameras,
//    Record and Several cameras; remote recording on; no camera until it's asked).
//  - Recording Converter: the Recording Converter, Annotate in it, and its own check (viewer.js
//    selfTest: a recording converted to every motion format and read back).
//  - 3D Models, Plant & Fungus Namer, Sign Reader and Recipe Builder: each its page alone, opened by the app's first page,
//    and its own check.
async function checkOwnApps() {
  const open = async (page) => {
    const win = new BrowserWindow({
      show: false, width: 600, height: 900,
      webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    await win.loadURL(`app://hand-tracker/${page}`);
    return { win, js: (code) => win.webContents.executeJavaScript(code, true) };
  };
  const UNTIL = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
    const $ = (id) => document.getElementById(id);
    const choices = () => [...document.querySelectorAll(".choice")].filter((b) => !b.hidden && !b.disabled).map((b) => b.dataset.mode).join();
    const live = (video) => !!(video.srcObject && video.srcObject.getVideoTracks().some((t) => t.readyState === "live"));`;
  const out = {};

  let w = await open("hand-mouse.html");
  try {
    out.mouse = await w.js(`(async () => {
      ${UNTIL}
      const r = { platform: HandMouse.platform(), choices: choices() };
      // A phone controlling this computer: the code to pair it with; back, no longer listening.
      HandMouse.choose("linked");
      r.code = !!(await until(() => !$("linkPcPair").hidden && /^handtracker-link:/.test($("linkCode").textContent)));
      r.linkedParts = $("mouseParts").hidden && $("stageWrap").hidden && !$("linkPc").hidden;
      history.back();
      r.linkOff = !!(await until(async () => !HandMouse.mode() && !(await desktop.pc.link.status()).on));
      // This computer: the camera and the hand mouse at once (through a stand-in for the mouse).
      const fake = { start: async () => {}, status: () => {}, setKeyboard: async () => {}, pointer: () => {}, button: async () => {}, wheel: async () => {},
        key: async () => {}, text: async () => {}, web: async () => ({ ok: true, status: 200 }) };
      PcControl._setDesktop({ pc: fake });
      HandMouse.choose("computer");
      const video = $("video");
      r.camera = !!(await until(() => live(video)));
      r.mouseOn = !!(await until(() => PcControl.isMouseOn()));
      r.cameras = (await until(() => $("cameraPick").options.length)) || 0;
      r.computerParts = !$("cameraRow").hidden && !$("keyboardToggle").hidden && !$("mouseScreenLabel").hidden && $("linkPc").hidden && !$("mouseParts").hidden;
      // Mirrored: on for a webcam, which faces you, and turned off and on again.
      const look = () => [!$("mirrorToggle").hidden, $("mirrorToggle").textContent, HandTracker.isMirrored()].join();
      r.mirrored = [look()];
      for (let i = 0; i < 2; i++) $("mirrorToggle").click(), r.mirrored.push(look());
      history.back();
      r.stopped = !!(await until(() => !HandMouse.mode() && !PcControl.isMouseOn() && !live(video)));
      PcControl._setDesktop(window.desktop);
      return r;
    })()`);
  } catch (err) {
    out.mouse = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  w = await open("remote-recording.html");
  try {
    out.remote = await w.js(`(() => { ${UNTIL} return { choices: choices() }; })()`);
    const rig = new Promise((resolve) => w.win.webContents.once("did-finish-load", () => resolve(w.win.webContents.getURL().endsWith("/index.html?rig=1"))));
    await w.js(`document.querySelector('.choice[data-mode="rig"]').click(); true`);
    out.remote.rig = await rig;
    out.remote.page = await w.js(`(async () => {
      ${UNTIL}
      const gone = (el) => !el || getComputedStyle(el).display === "none" || !el.offsetParent;
      const on = !!(await until(() => $("remoteToggle").getAttribute("aria-pressed") === "true", 20000));
      await until(() => /Waiting for the phone/.test($("stageMessage").textContent), 20000);
      const r = {
        rigClass: document.documentElement.classList.contains("rig-app"), title: document.title,
        hidden: ["pcCard", "viz3dCard", "legend", "panels", "videoRow", "openVideoBtn"].filter((id) => !gone($(id))),
        kept: ["wrap", "motionBtn", "remoteRec", "cameraSelect"].filter((id) => gone($(id))),
        remoteOn: on, noCamera: !live($("video")), waiting: $("stageMessage").textContent, appName: $("remoteAppName").textContent,
      };
      await desktop.remote.stop();
      return r;
    })()`);
  } catch (err) {
    out.remote = { ...(out.remote || {}), error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  w = await open("viewer.html");
  try {
    out.converter = await w.js(`(async () => {
      ${UNTIL}
      const r = { title: document.title, heading: document.querySelector("h1").textContent, back: !!document.querySelector("a.back-link"), annotate: !!window.AnnotateUI,
        buttons: ["chooseBtn", "convertRecordingsBtn", "videoBtn", "convertVideosBtn"].map((id) => $(id) && $(id).textContent).join() };
      const st = await RecordingViewer.selfTest();
      r.selfTest = { ok: st.ok, error: st.error, formats: Object.entries(st.formats).map(([f, x]) => \`\${f}:\${x.frames}\${x.error ? " " + x.error : ""}\`).join() };
      return r;
    })()`);
  } catch (err) {
    out.converter = { error: String((err && err.message) || err) };
  } finally {
    w.win.destroy();
  }

  // 3D Models (its own app, 2026-12-02): its first page opens the 3D Models page in its place, as the app's: no way back
  // to a tracker, its computers and devices (each a window of its own here), and its own check (a box opened from an
  // STL, kept in the library and read back, shown, saved in every format, taken out again).
  {
    const win = new BrowserWindow({
      show: false, width: 1240, height: 900,
      webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    try {
      const landed = new Promise((resolve) => win.webContents.on("did-finish-load", () => win.webContents.getURL().endsWith("/models.html") && resolve(true)));
      win.loadURL("app://hand-tracker/3d-models.html").catch(() => {}); // (its own load is cut short by the next page's)
      out.models = { landed: await Promise.race([landed, sleep(15000).then(() => false)]) };
      Object.assign(out.models, await win.webContents.executeJavaScript(`(async () => {
        ${UNTIL}
        await until(() => window.ModelsPage);
        const link = (a) => (a.hidden ? null : [a.getAttribute("href"), a.target].join(" "));
        const r = { title: document.title, back: !!document.querySelector("a.back-link"), menu: !$("devicesMenu").hidden,
          computers: link($("computersLink")), cluster: link($("clusterDevicesLink")), shared: await desktop.models.shared() };
        const st = await ModelsPage.selfTest();
        r.selfTest = { ok: st.ok, ownApp: st.ownApp, webgl: st.webgl, shown: st.shown, formats: st.formats, error: st.error };
        r.left = (await ModelLibrary.list()).filter((m) => m.name === "Self-test box").length;
        return r;
      })()`, true));
    } catch (err) {
      out.models = { ...(out.models || {}), error: String((err && err.message) || err) };
    } finally {
      win.destroy();
    }
  }

  // Plant & Fungus Namer (its own app, 2026-12-23): its first page opens its page in its place, as the app's (no way back
  // to a tracker), and its own check: a picture opened, full screen and back, named with the model as the app gets it.
  {
    const win = new BrowserWindow({ show: false, width: 940, height: 960, webPreferences: OWN_PAGE });
    let models = null;
    try {
      models = await serveModels();
      const landed = new Promise((resolve) => win.webContents.on("did-finish-load", () => win.webContents.getURL().endsWith("/plant-namer.html") && resolve(true)));
      win.loadURL("app://hand-tracker/plant-fungus-namer.html").catch(() => {}); // (its own load is cut short by the next page's)
      out.plants = { landed: await Promise.race([landed, sleep(15000).then(() => false)]) };
      Object.assign(out.plants, await win.webContents.executeJavaScript(`(async () => {
        ${UNTIL}
        await until(() => window.PlantsPage);
        const r = { title: document.title, heading: document.querySelector("h1").textContent, back: !!document.querySelector("a.back-link") };
        r.selfTest = await PlantsPage.selfTest();
        return r;
      })()`, true));
      out.plants.canGoBack = (win.webContents.navigationHistory || win.webContents).canGoBack();
    } catch (err) {
      out.plants = { ...(out.plants || {}), error: String((err && err.message) || err) };
    } finally {
      win.destroy();
      if (models) models.close();
    }
  }

  // Sign Reader (its own app, 2026-12-25): the same, and its own check: a drawn picture as its camera, full screen and back,
  // and what its networks read of a movement made by a formula.
  {
    const win = new BrowserWindow({ show: false, width: 940, height: 960, webPreferences: OWN_PAGE });
    let models = null;
    try {
      models = await serveModels();
      const landed = new Promise((resolve) => win.webContents.on("did-finish-load", () => win.webContents.getURL().endsWith("/sign-reader.html") && resolve(true)));
      win.loadURL("app://hand-tracker/sign-reader-app.html").catch(() => {});
      out.signs = { landed: await Promise.race([landed, sleep(15000).then(() => false)]) };
      Object.assign(out.signs, await win.webContents.executeJavaScript(`(async () => {
        ${UNTIL}
        await until(() => window.SignsPage);
        const r = { title: document.title, heading: document.querySelector("h1").textContent, back: !!document.querySelector("a.back-link") };
        r.selfTest = await SignsPage.selfTest();
        return r;
      })()`, true));
      out.signs.canGoBack = (win.webContents.navigationHistory || win.webContents).canGoBack();
    } catch (err) {
      out.signs = { ...(out.signs || {}), error: String((err && err.message) || err) };
    } finally {
      win.destroy();
      if (models) models.close();
    }
  }

  // Recipe Builder (its own app, 2026-12-31): the same, and its own check: a video of three colours, which no page can play,
  // opened as a copy, a recipe of them found in it with the model as the app gets it, and the page made of it and saved.
  {
    const win = new BrowserWindow({ show: false, width: 920, height: 960, webPreferences: OWN_PAGE });
    const js = (code) => win.webContents.executeJavaScript(code, true);
    const vid = path.join(outDir, "self-test.y4m"), saved = path.join(outDir, "Self-test.html");
    let models = null;
    try {
      models = await serveModels();
      const landed = new Promise((resolve) => win.webContents.on("did-finish-load", () => win.webContents.getURL().endsWith("/recipe-builder.html") && resolve(true)));
      win.loadURL("app://hand-tracker/recipe-builder-app.html").catch(() => {});
      out.recipes = { landed: await Promise.race([landed, sleep(15000).then(() => false)]) };
      // (its video put on disk, where the app's own ffmpeg reads it)
      fs.writeFileSync(vid, Buffer.from(await js(`(async () => {
        ${UNTIL}
        await until(() => window.RecipeBuilder);
        const url = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(RecipeBuilder.colours()); });
        return url.slice(url.indexOf(",") + 1);
      })()`), "base64"));
      Object.assign(out.recipes, await js(`(async () => {
        const r = { title: document.title, heading: document.querySelector("h1").textContent, back: !!document.querySelector("a.back-link") };
        r.selfTest = await RecipeBuilder.selfTest({ path: ${JSON.stringify(vid)} });
        return r;
      })()`));
      out.recipes.canGoBack = (win.webContents.navigationHistory || win.webContents).canGoBack();
      out.recipes.saved = fs.existsSync(saved) && fs.statSync(saved).size;
    } catch (err) {
      out.recipes = { ...(out.recipes || {}), error: String((err && err.message) || err) };
    } finally {
      win.destroy();
      if (models) models.close();
    }
  }

  // The library Hand Tracker and 3D Models share on a computer (electron/model-store.js; the user: "Share on
  // computers"): two stores on one folder, as the two apps are: what one keeps the other lists and reads, and is told
  // of; taken out by one, gone for the other; no file half written left behind; a name that isn't a model's refused.
  {
    const ModelStore = require("../electron/model-store.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-check-shared-models-"));
    const a = ModelStore.open(dir), b = ModelStore.open(dir);
    const told = [];
    b.onChange((ids) => told.push(...ids));
    try {
      const glb = Buffer.from("glTF\u0002\u0000\u0000\u0000 a stand-in for a model's bytes");
      await a.put({ id: "mcheckshared1", name: "Kept by one app", created: 1 }, glb);
      await sleep(800);
      const got = await b.glb("mcheckshared1");
      const r = { listed: (await b.list()).map((e) => e.name).join(), same: !!got && Buffer.compare(got, glb) === 0, told: told.includes("mcheckshared1") };
      await a.put({ ...(await b.get("mcheckshared1")), name: "Renamed" }); // (an entry changed, its GLB kept)
      r.renamed = ((await b.get("mcheckshared1")) || {}).name === "Renamed" && !!(await b.glb("mcheckshared1"));
      told.length = 0;
      await b.remove("mcheckshared1");
      await sleep(800);
      r.gone = !(await a.get("mcheckshared1")) && (await a.glb("mcheckshared1")) === null && told.includes("mcheckshared1");
      r.files = fs.readdirSync(dir).join();
      r.refused = await a.get("../outside").then(() => false, () => true);
      out.sharedStore = r;
    } catch (err) {
      out.sharedStore = { error: String((err && err.message) || err) };
    } finally {
      a.close();
      b.close();
    }
  }

  // ...and Hand Tracker's 3D Models page with it: a model this app's page kept in its own database (before the library
  // was shared) moved into the folder as the page opens, the database emptied; one the other app keeps, the page told
  // of it and showing it.
  {
    const ModelStore = require("../electron/model-store.js");
    const dir = process.env.HT_MODELS_DIR || path.join(app.getPath("userData"), "3d-models");
    const win = new BrowserWindow({
      show: false, width: 1240, height: 900,
      webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    const js = (code) => win.webContents.executeJavaScript(code, true);
    try {
      await win.loadURL("app://hand-tracker/models.html");
      await js(`new Promise((resolve, reject) => {
        const req = indexedDB.open("hand-tracker-3d-models", 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("models")) db.createObjectStore("models", { keyPath: "id" });
          if (!db.objectStoreNames.contains("glb")) db.createObjectStore("glb");
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(["models", "glb"], "readwrite");
          tx.objectStore("models").put({ id: "mcheckmoved1", name: "Kept before", created: 5, info: {} });
          tx.objectStore("glb").put(new Uint8Array([103, 108, 84, 70, 2, 0, 0, 0]).buffer, "mcheckmoved1");
          tx.oncomplete = () => (db.close(), resolve(true));
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      })`);
      await new Promise((resolve) => {
        win.webContents.once("did-finish-load", resolve);
        win.webContents.reload();
      });
      const r = await js(`(async () => {
        ${UNTIL}
        await until(() => window.ModelsPage);
        const listed = (await ModelLibrary.list()).filter((m) => m.id === "mcheckmoved1").map((m) => m.name).join();
        const glb = await ModelLibrary.glb("mcheckmoved1");
        const left = await new Promise((resolve) => {
          const req = indexedDB.open("hand-tracker-3d-models");
          req.onsuccess = () => {
            const db = req.result;
            const count = db.transaction("models").objectStore("models").count();
            count.onsuccess = () => (db.close(), resolve(count.result));
            count.onerror = () => resolve(-1);
          };
          req.onerror = () => resolve(-1);
        });
        window.__told = [];
        ModelLibrary.onChange((id) => window.__told.push(id || ""));
        return { listed, bytes: glb ? glb.byteLength : 0, left };
      })()`);
      r.files = ["mcheckmoved1.json", "mcheckmoved1.glb"].every((f) => fs.existsSync(path.join(dir, f)));
      const other = ModelStore.open(dir); // (the other app)
      await other.put({ id: "mcheckother1", name: "From the other app", created: Date.now(), info: {} }, Buffer.from([103, 108, 84, 70, 2, 0, 0, 0]));
      other.close();
      Object.assign(r, await js(`(async () => {
        ${UNTIL}
        const told = await until(() => window.__told.length);
        const shown = await until(() => document.querySelector('.model[data-id="mcheckother1"]'));
        await ModelLibrary.remove("mcheckother1");
        await ModelLibrary.remove("mcheckmoved1");
        return { told: !!told, shown: !!shown, removed: !(await ModelLibrary.get("mcheckother1")) && !(await ModelLibrary.get("mcheckmoved1")) };
      })()`));
      r.filesGone = !fs.readdirSync(dir).some((f) => /^mcheck(moved|other)1\./.test(f));
      out.sharedPage = r;
    } catch (err) {
      out.sharedPage = { error: String((err && err.message) || err) };
    } finally {
      win.destroy();
    }
  }

  const m = out.mouse || {}, r = out.remote || {}, rp = r.page || {}, c = out.converter || {};
  check("Hand Mouse (Windows, Mac, Linux): this computer, a phone controlling it, the Bluetooth mouse and My gestures; a phone's code to pair with, then no longer listening; this computer's camera and hand mouse at once, then both stopped",
    !m.error && m.platform === "desktop" && m.choices === "computer,linked,bluetooth,gestures" && m.code && m.linkedParts && m.linkOff && m.camera && m.mouseOn && m.cameras >= 1 && m.computerParts && m.stopped &&
      m.mirrored.join(" ") === "true,Mirrored: ON,true true,Mirrored: OFF,false true,Mirrored: ON,true",
    JSON.stringify(m));
  check("Remote Recording (Windows, Mac, Linux): both choices; Be a rig is Hand Tracker's page as a rig: only the cameras, Record and Several cameras, remote recording on, no camera until it's asked",
    !r.error && r.choices === "control,rig" && r.rig && rp.rigClass && rp.title === "Remote Recording" && rp.hidden.length === 0 && rp.kept.length === 0 && rp.remoteOn && rp.noCamera &&
      /Waiting for the phone/.test(rp.waiting) && rp.appName === "Remote Recording",
    JSON.stringify(r));
  check("Recording Converter (Windows, Mac, Linux): its page is the Recording Converter, Annotate in it, and a recording converts to every motion format, each read back as the same hand (its own check)",
    !c.error && c.title === "Recording Converter" && c.heading === "Recording Converter" && !c.back && c.annotate && c.buttons === "Choose Recording,Convert Recordings…,Open Video…,Convert Videos…" &&
      c.selfTest && c.selfTest.ok === true,
    JSON.stringify(c));
  const pl = out.plants || {};
  check("Plant & Fungus Namer (Windows, Mac, Linux): its first page opens its page as the app's (no way back to a tracker); its own check: a picture opened in the tall window, full screen and back, named with the model (five guesses)",
    !pl.error && pl.landed && pl.title === "Plant & Fungus Namer" && pl.heading === "Plant & Fungus Namer" && !pl.back &&
      pl.selfTest && pl.selfTest.ok === true && pl.selfTest.ownApp === true && pl.selfTest.model === "ready" && pl.selfTest.guesses === 5 && pl.selfTest.full && pl.selfTest.window,
    JSON.stringify(pl));
  const sg = out.signs || {};
  check("Sign Reader (Windows, Mac, Linux): its first page opens its page as the app's (no way back to a tracker); its own check: a drawn picture in the tall window, full screen and back, its models ready and reading a movement made by a formula as they should",
    !sg.error && sg.landed && sg.title === "Sign Reader" && sg.heading === "Sign Reader" && !sg.back &&
      sg.selfTest && sg.selfTest.ok === true && sg.selfTest.ownApp === true && sg.selfTest.models === "ready" && sg.selfTest.full && sg.selfTest.window && sg.selfTest.read && sg.selfTest.read.sign === 73,
    JSON.stringify(sg));
  const rc = out.recipes || {}, rs = rc.selfTest || {};
  check("Recipe Builder (Windows, Mac, Linux): its first page opens its page as the app's (no way back to a tracker); its own check: a video no page can play opened as a copy, each step of a recipe found in it with the model, in the recipe's order, and the page made of them and saved",
    !rc.error && rc.landed && rc.title === "Recipe Builder" && rc.heading === "Recipe Builder" && !rc.back && !rc.canGoBack &&
      rs.ok === true && rs.ownApp === true && /^3 steps found/.test(rs.said) && rs.found.every(Boolean) && rc.saved === rs.page && rs.page > 1000,
    JSON.stringify(rc));
  const md = out.models || {}, ss = out.sharedStore || {}, sp = out.sharedPage || {};
  check("3D Models (Windows, Mac, Linux): its first page opens the 3D Models page as the app's (no way back to a tracker), with its computers and Cluster's devices (each a window of its own), the library it shares; its own check: a box from an STL kept, read back, shown, saved in every format and taken out",
    !md.error && md.landed && md.title === "3D Models" && !md.back && md.menu && md.computers === "remote.html _blank" && md.cluster === "cluster.html?in=3d-models _blank" && md.shared === true &&
      md.selfTest && md.selfTest.ok === true && md.selfTest.ownApp === true && md.selfTest.webgl === true && md.selfTest.shown === true && md.left === 0,
    JSON.stringify(md));
  check("3D Models' library shared by Hand Tracker and the 3D Models app: what one keeps the other lists, reads and is told of; renamed; taken out by one, gone for the other; nothing half written left; a name outside it refused",
    !ss.error && ss.listed === "Kept by one app" && ss.same && ss.told && ss.renamed && ss.gone && ss.files === "" && ss.refused, JSON.stringify(ss));
  check("...Hand Tracker's 3D Models page moves what it kept in its own database into the shared library as it opens (the database emptied), and shows a model the other app keeps as soon as it's there",
    !sp.error && sp.listed === "Kept before" && sp.bytes === 8 && sp.left === 0 && sp.files && sp.told && sp.shown && sp.removed && sp.filesGone, JSON.stringify(sp));
}

async function checkViewerVideo() {
  const src = path.join(outDir, "viewer-source.wmv");
  spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
    "-t", "2", "-c:v", "wmv2", "-b:v", "2M", "-c:a", "wmav2", "-shortest", src]);
  const win = new BrowserWindow({
    show: false, width: 920, height: 1600,
    webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true },
  });
  await win.loadURL("app://hand-tracker/viewer.html");
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const opened = await js(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(src).toString("base64"))}), (c) => c.charCodeAt(0));
    await RecordingViewer.openVideo(new File([bytes], "viewer-source.wmv"), ${JSON.stringify(src)});
    const v = document.getElementById("videoPreview");
    for (let i = 0; i < 100 && !(v.videoWidth > 0); i++) await new Promise((r) => setTimeout(r, 100));
    for (let i = 0; i < 50 && !/sound/.test(document.getElementById("videoMeta").textContent); i++) await new Promise((r) => setTimeout(r, 100));
    return { width: v.videoWidth, converted: v.currentSrc.startsWith("app://hand-tracker/__media/"), meta: document.getElementById("videoMeta").textContent,
      formats: document.querySelectorAll("#exportGrid input:not(:disabled)").length, groups: document.querySelectorAll("#exportGrid .format-group").length };
  })()`);
  check("The converter opens a WMV (converted preview) and describes it", opened.width === 640 && opened.converted && /wmv2/.test(opened.meta) && /with sound/.test(opened.meta) && opened.formats === exporter.FORMATS.length && opened.groups === new Set(exporter.FORMATS.map((f) => f.group)).size,
    `${opened.meta}; ${opened.formats} formats in ${opened.groups} groups`);
  const done = await js(`(async () => {
    document.getElementById("exportName").value = "viewer-converted";
    [...document.querySelectorAll("#exportGrid .format-tools button")].find((b) => b.textContent === "Select all").click();
    document.getElementById("exportBtn").click();
    for (let i = 0; i < 1200 && document.querySelectorAll("#exportResults li").length < ${exporter.FORMATS.length}; i++) await new Promise((r) => setTimeout(r, 250));
    return { ok: document.querySelectorAll("#exportResults li.ok").length, note: document.getElementById("exportNote").textContent,
      failed: [...document.querySelectorAll("#exportResults li.fail")].map((l) => l.textContent) };
  })()`);
  check(`The converter converts the video to all ${exporter.FORMATS.length} formats`, done.ok === exporter.FORMATS.length, done.failed.join(" | ") || done.note);
  const verified = verifyExports(outDir, "viewer-converted", exporter.FORMATS.map((f) => f.id), true);
  check("…each decodes as the right format, with the sound kept", verified.ok, verified.summary);
  win.destroy();
}

// Grid video (the Recording Converter, for a take opened from its JSON): a take with three cameras' videos
// (one started a second after the take, with sound; one half a second before it, and shorter; one upright,
// as a phone held so) made one 1080p MP4: 2 x 2 in the roles' order, each picture where its camera was on
// the take's clock (black before it started and after it ended), each with its name, the sound lined up too.
async function checkGridVideo() {
  const dir = path.join(outDir, "grid-take");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const take = "Sam-Smith_Lab-2_Grid_2026-11-24_10-00-00_3s";
  const make = (suffix, size, seconds, sound) => {
    const args = ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30`];
    if (sound) args.push("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100");
    args.push("-t", String(seconds), "-c:v", "libx264", "-pix_fmt", "yuv420p", ...(sound ? ["-c:a", "aac", "-shortest"] : []), path.join(dir, `${take}-video-${suffix}.mp4`));
    spawnSync(exporter.ffmpegPath, args);
  };
  make("chest", "360x640", 3, true);
  make("head", "640x360", 3, false);
  make("left-wrist", "1280x720", 2, false);
  const json = path.join(dir, `${take}.json`);
  fs.writeFileSync(json, JSON.stringify({
    format: "hand-tracker-motion", recorded_at: "2026-11-24T18:00:00Z", metadata: { contributor: "Sam Smith", location: "Lab 2", task: "Grid", length: "0:03", length_s: 3.5 }, hands: [],
    videos: [
      { file: `${take}-video-chest.mp4`, camera: "Chest", role: "chest", start_s: 1 },
      { file: `${take}-video-head.mp4`, camera: "Head", role: "head", start_s: 0 },
      { file: `${take}-video-left-wrist.mp4`, camera: "Left wrist", role: "wrist_left", start_s: -0.5 },
    ],
  }));
  const win = new BrowserWindow({
    show: false, width: 920, height: 1600,
    webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true },
  });
  await win.loadURL("app://hand-tracker/viewer.html");
  const js = (code) => withLimit(win.webContents.executeJavaScript(code, true), "the grid video");
  const r = await js(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(json).toString("base64"))}), (c) => c.charCodeAt(0));
    await RecordingViewer.openBytes(${JSON.stringify(path.basename(json))}, bytes.buffer, { filePath: ${JSON.stringify(json)} });
    const card = () => document.getElementById("gridCard");
    for (let i = 0; i < 100 && !(card() && !card().hidden); i++) await new Promise((r) => setTimeout(r, 100));
    if (!card() || card().hidden) return { shown: false };
    const note = document.getElementById("gridNote").textContent;
    document.getElementById("gridBtn").click();
    for (let i = 0; i < 1200 && !document.querySelector("#gridResults li.ok") && !/couldn't/.test(document.getElementById("gridStatus").textContent); i++) await new Promise((r) => setTimeout(r, 100));
    const li = document.querySelector("#gridResults li.ok");
    return { shown: true, note, made: !!li, result: li ? li.querySelector(".name").title : document.getElementById("gridStatus").textContent };
  })()`);
  win.destroy();
  // (its labels a layer of their own, 2026-11-26: <take>-video-grid (labels).mp4 has the names drawn in, and
  // <take>-video-grid.mkv is the clean grid with them as a track)
  const out = path.join(dir, `${take}-video-grid (labels).mp4`), clean = path.join(dir, `${take}-video-grid.mkv`);
  const info = r.made && fs.existsSync(out) ? await exporter.probe(out) : null;
  const cleanInfo = fs.existsSync(clean) ? await exporter.probe(clean) : null;
  const cleanTracks = fs.existsSync(clean) ? (await LabelLayers.streamsOf(clean)).filter((s) => s.kind === "Subtitle").map((s) => s.title) : [];
  // The mean and brightest of a block of the grid at a moment (grey, 0-255).
  const look = (t, x, y, w, h, file = out) => {
    const g = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", `crop=${w}:${h}:${x}:${y},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 });
    let sum = 0, most = 0;
    for (const v of g.stdout) {
      sum += v;
      most = Math.max(most, v);
    }
    return g.stdout.length ? { mean: Math.round(sum / g.stdout.length), most } : null;
  };
  // 2 x 2 blocks of 960 x 540: head top left, chest top right, left wrist bottom left, none bottom right.
  const mid = (k) => [(k % 2) * 960 + 300, Math.floor(k / 2) * 540 + 150, 360, 240];
  const px = info ? {
    head: look(1, ...mid(0)).mean, chestBefore: look(0.5, ...mid(1)).mean, chestAfter: look(1.5, ...mid(1)).mean,
    wristDuring: look(1, ...mid(2)).mean, wristAfter: look(2, ...mid(2)).mean, empty: look(1, ...mid(3)).mean,
    chestLabel: look(0.5, 960 + 16, 16, 120, 46).most, emptyCorner: look(1, 960 + 16, 540 + 16, 120, 46).most,
    // (the clean grid: no name drawn there, the picture itself, which is dark there before the chest camera starts)
    cleanChestLabel: cleanInfo ? look(0.5, 960 + 16, 16, 120, 46, clean).most : null,
  } : null;
  const loud = (a, b) => {
    const run = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-nostats", "-i", out, "-af", `atrim=start=${a}:end=${b},volumedetect`, "-f", "null", "-"], { encoding: "utf8" });
    return Number((/mean_volume: (-?[\d.]+) dB/.exec(run.stderr) || [])[1]);
  };
  const sound = info && info.hasAudio ? { before: loud(0, 0.9), after: loud(1.1, 3.4) } : null;
  check("Grid video: a take's three camera videos side by side in one 1080p video (2 × 2, in the roles' order), from the converter's card: the clean .mkv with the names as a track, and the MP4 with them drawn in",
    r.shown && /^Head, Chest and Left wrist side by side in one 1080p video \(2 × 2\)/.test(r.note) && /lined up as the take was recorded/.test(r.note) && /with Chest's sound/.test(r.note) &&
      r.made && info && info.width === 1920 && info.height === 1080 && info.videoCodec === "h264" && Math.abs(info.duration - 3.5) < 0.15 &&
      cleanInfo && cleanInfo.width === 1920 && cleanInfo.videoCodec === "h264" && Math.abs(cleanInfo.duration - 3.5) < 0.15 && cleanTracks.join() === "All labels,Camera names",
    JSON.stringify({ r, info, cleanInfo, cleanTracks }));
  check("...each picture where it was on the take's clock (black before its camera started and after it ended), each with its name, the sound lined up too",
    px && px.head > 40 && px.chestBefore < 20 && px.chestAfter > 40 && px.wristDuring > 40 && px.wristAfter < 20 && px.empty < 20 && px.chestLabel > 200 && px.emptyCorner < 20 && px.cleanChestLabel !== null && px.cleanChestLabel < 20 &&
      sound && sound.before < -80 && sound.after > -40,
    JSON.stringify({ px, sound }));
}

// The baby monitor (baby-monitor.js; the user, 2026-11-26): hidden with Sentry on remote recording's page; on from
// there, it listens (this computer's test microphone); a quiet room, then a short bump (nothing), then a second and
// a half of loud sound (an alert: ntfy, its sound clip from 5 s before until 15 s of quiet, a WAV played from the
// alert); its live sound (/api/listen, 16 kHz PCM, numbered); crying only (MediaPipe's YAMNet, downloaded the
// first time: silence isn't crying; crying scores set it off); every camera's video; an alert deleted with its files.
// (The episodes are fed sound made up here, on a clock of their own: the microphone's is left out meanwhile.)
async function checkBabyMonitor(js) {
  const dir = process.env.HAND_TRACKER_REMOTE_DIR;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  const ntfyGot = [];
  const ntfy = require("http").createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      const q = new URL(req.url, "http://x").searchParams;
      ntfyGot.push({ title: q.get("title"), tags: q.get("tags") });
      res.setHeader("Content-Type", "application/json");
      res.end("{}");
    });
  });
  await new Promise((r) => ntfy.listen(0, "127.0.0.1", r));
  const ntfyAt = `http://127.0.0.1:${ntfy.address().port}`;
  let win = null, wasOn = true, base = "", key = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) }).then((r) => r.json());
  const get = (p) => fetch(base + p, { headers: { "X-Key": key } });
  // Made-up sound fed in: n tenths of a second at an amplitude, on its own clock (FEED).
  const feed = (n, amp, step = 100) => js(`(() => {
    const B = BabyMonitor._test;
    for (let k = 0; k < ${n}; k++) {
      const a = new Float32Array(1600);
      for (let i = 0; i < a.length; i++) a[i] = ${amp} * Math.sin((2 * Math.PI * 440 * i) / 16000) + (Math.random() - 0.5) * 0.002;
      window.__babyClock = (window.__babyClock || 5e12) + ${step};
      B.feed(a, window.__babyClock);
    }
    return true;
  })()`);
  try {
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      return { status: s, wasOn, hidden: BabyMonitor.remoteState() };
    })()`);
    wasOn = setup.wasOn;
    out.hiddenState = setup.hidden;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    // Shown with Sentry; Sentry's ntfy to the stand-in here.
    out.shown = await post("sentry", { sentry: { shown: true, ntfy: { on: true, server: ntfyAt } } });
    out.badSetting = await post("baby", { baby: { trigger: "screaming" } });
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-baby", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    const pjs = (code) => withLimit(win.webContents.executeJavaScript(code), "the remote page, baby monitor");
    const PAGE = `
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
      const set = (id, v) => { $(id).value = String(v); $(id).dispatchEvent(new Event("change")); };`;
    // On from the page: it listens to this computer's (test) microphone.
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      out.panel = !!(await until(() => !$("babyPanel").hidden));
      $("babyShow").click();
      out.settings = !!(await until(() => !$("babySettings").hidden));
      out.offNote = $("babyNote").textContent;
      // (its switch is briefly off while the page sends something: tapped once it's on, again if that tap was lost)
      for (let tries = 0; tries < 3 && $("babyBtn").getAttribute("aria-pressed") !== "true"; tries++) {
        await until(() => !$("babyBtn").disabled, 10000);
        $("babyBtn").click();
        await until(() => $("babyBtn").getAttribute("aria-pressed") === "true", 6000);
      }
      out.on = $("babyBtn").getAttribute("aria-pressed") === "true";
      out.meter = !!(await until(() => !$("babyMeter").hidden, 20000));
      out.listeningNote = $("babyNote").textContent;
      return out;
    })()`));
    out.mic = await js(`(async () => {
      for (let i = 0; i < 100 && BabyMonitor._test.heard() < 10; i++) await new Promise((r) => setTimeout(r, 100));
      const st = BabyMonitor.remoteState();
      BabyMonitor._test.only(true); // (from here, only the sound fed in)
      return { heard: BabyMonitor._test.heard(), listening: st.listening, level: st.level };
    })()`);
    // A quiet room (30 s), a short bump (0.4 s: nothing), then a second and a half of loud sound: an alert.
    await feed(300, 0.001);
    await feed(4, 0.3);
    out.afterBump = await js(`!!BabyMonitor._test.episode()`);
    await feed(6, 0.001);
    await feed(15, 0.2);
    out.afterLoud = await js(`(() => { const e = BabyMonitor._test.episode(); return e ? e.event.sound : null; })()`);
    await feed(200, 0.001); // (15 s of quiet ends it: its sound clip saved)
    let ev = null;
    for (let i = 0; i < 100 && !(ev && ev.audio); i++) {
      await sleep(100);
      ev = await js(`BabyMonitor._test.events[0] || null`);
    }
    out.event = ev;
    const wavPath = ev && ev.audio ? path.join(dir, ev.audio) : null;
    const wavBytes = wavPath && fs.existsSync(wavPath) ? fs.readFileSync(wavPath) : null;
    out.wav = wavBytes ? { riff: wavBytes.toString("latin1", 0, 4), rate: wavBytes.readUInt32LE(24), bits: wavBytes.readUInt16LE(34), seconds: Math.round(((wavBytes.length - 44) / 32000) * 10) / 10 } : null;
    // The alert on the page: its sound played there.
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      const play = await until(() => document.querySelector("#babyAlerts button[data-play]"));
      out.alertText = $("babyAlerts").textContent;
      if (play) play.click();
      out.played = !!(await until(() => $("playerVideo").duration > 0 && !$("playerVideo").hidden, 20000));
      out.playedSeconds = Math.round(($("playerVideo").duration || 0) * 10) / 10;
      $("playerClose").click();
      return out;
    })()`));
    // Its live sound: Listen live on, the microphone's sound again; numbered pieces of 16 kHz PCM.
    out.liveOn = await post("baby", { baby: { listen: true } });
    await js(`BabyMonitor._test.only(false)`);
    const a1 = await get("/api/listen");
    const s1 = Number((/seq=(\d+)/.exec(a1.headers.get("content-type") || "") || [])[1]);
    const b1 = Buffer.from(await a1.arrayBuffer()).length;
    const a2 = await get(`/api/listen?after=${s1}`);
    const s2 = Number((/seq=(\d+)/.exec(a2.headers.get("content-type") || "") || [])[1]);
    out.live = { status: [a1.status, a2.status], type: a2.headers.get("content-type"), bytes: [b1, Buffer.from(await a2.arrayBuffer()).length], seq: [s1, s2] };
    out.liveButton = await pjs(`(async () => { ${PAGE} return !!(await until(() => !$("babyListen").hidden)); })()`);
    // Talking to the baby (2026-11-27): a quarter of a second of 16 kHz µ-law at a time (/api/talk), played here, the
    // alerts paused meanwhile and a moment after (here 0.8 s); then from the page: Talk, the live sound paused there.
    const ulaw = (s) => {
      let x = Math.round(Math.max(-1, Math.min(1, s)) * 32767);
      const sign = x < 0 ? 0x80 : 0;
      if (sign) x = -x;
      x = Math.min(32635, x) + 0x84;
      let exp = 7;
      for (let mask = 0x4000; !(x & mask) && exp > 0; mask >>= 1) exp--;
      return ~(sign | (exp << 4) | ((x >> (exp + 3)) & 0x0f)) & 0xff;
    };
    const piece = (amp) => Buffer.from(Array.from({ length: 4000 }, (_, i) => ulaw(amp * Math.sin((2 * Math.PI * 300 * i) / 16000)))).toString("base64");
    const talkPost = (body) => fetch(base + "/api/talk", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await js(`(() => { BabyMonitor._test.only(true); BabyMonitor._test.talkQuiet(800); return true; })()`);
    const talked0 = await js(`BabyMonitor._test.talked()`);
    const tp = [];
    for (let i = 0; i < 4; i++) tp.push((await talkPost({ seq: i, ulaw: piece(0.3) })).status);
    out.talkApi = { status: tp, bad: (await talkPost({ seq: 9, ulaw: "not sound!" })).status, noKey: (await fetch(base + "/api/talk", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status };
    await sleep(300);
    out.talkApi.played = (await js(`BabyMonitor._test.talked()`)) - talked0;
    out.talkApi.state = await js(`(() => { const s = BabyMonitor.remoteState(); return { canTalk: s.canTalk, talking: s.talking }; })()`);
    await feed(15, 0.2);
    out.talkApi.episodeWhileTalking = await js(`!!BabyMonitor._test.episode()`);
    out.talkApi.stop = (await talkPost({ stop: true })).status;
    await sleep(200);
    out.talkApi.pausedAfter = await js(`BabyMonitor._test.talking()`);
    await sleep(2500);
    out.talkApi.pausedLater = await js(`BabyMonitor._test.talking()`);
    await feed(15, 0.2);
    out.talkApi.episodeAfter = await js(`(() => { const e = BabyMonitor._test.episode(); return e ? e.event.sound : null; })()`);
    await js(`(() => { BabyMonitor._test.end(); return true; })()`); // (the test microphone still left out: its beeps aren't alerts here)
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      out.talkShown = !!(await until(() => !$("babyTalk").hidden));
      $("babyListen").click();
      out.liveBefore = !!(await until(() => /Stop listening/.test($("babyListen").textContent)));
      $("babyTalk").click();
      out.talkOn = !!(await until(() => $("babyTalk").getAttribute("aria-pressed") === "true"));
      out.livePaused = /Listen$/.test($("babyListen").textContent) && $("babyListen").disabled;
      out.talkNote = !$("babyTalkNote").hidden && $("babyTalkNote").textContent;
      return out;
    })()`));
    const talked1 = await js(`BabyMonitor._test.talked()`);
    for (let i = 0; i < 80 && (await js(`BabyMonitor._test.talked()`)) - talked1 < 8000; i++) await sleep(100);
    out.pageTalked = (await js(`BabyMonitor._test.talked()`)) - talked1;
    out.pageTalking = await js(`BabyMonitor.remoteState().talking`);
    Object.assign(out, await pjs(`(async () => {
      ${PAGE}
      const out = {};
      $("babyTalk").click();
      out.talkOff = !!(await until(() => $("babyTalk").getAttribute("aria-pressed") === "false"));
      out.liveAgain = !!(await until(() => /Stop listening/.test($("babyListen").textContent), 6000));
      if (out.liveAgain) $("babyListen").click();
      return out;
    })()`));
    for (let i = 0; i < 40 && (await js(`BabyMonitor.remoteState().talking`)); i++) await sleep(100);
    out.pageTalkEnded = !(await js(`BabyMonitor.remoteState().talking`));
    // (and the alerts listening again, the moment after it over: for what follows)
    for (let i = 0; i < 100 && (await js(`BabyMonitor._test.talking()`)); i++) await sleep(100);
    out.alertsBack = !(await js(`BabyMonitor._test.talking()`));
    await post("baby", { baby: { listen: false } });
    out.liveOff = (await get("/api/listen")).status;
    await js(`BabyMonitor._test.only(true)`);
    // Crying only: YAMNet ready (downloaded the first time), silence not crying, crying scores setting it off.
    out.crying = await post("baby", { baby: { trigger: "crying", sensitivity: "medium" } });
    out.model = await js(`(async () => {
      try {
        await SoundClassifier.load();
        const silence = await SoundClassifier.cryScore(new Float32Array(15600), 16000);
        return { status: SoundClassifier.status(), silence };
      } catch (err) {
        return { status: SoundClassifier.status(), error: String(err && err.message || err) };
      }
    })()`);
    await js(`(() => { BabyMonitor._test.setCrying(0.8); BabyMonitor._test.setCrying(0.9); return true; })()`);
    await feed(1, 0.05);
    out.cryEpisode = await js(`(() => { const e = BabyMonitor._test.episode(); return e ? e.event.sound : null; })()`);
    await js(`BabyMonitor._test.end()`);
    // Every camera's video meanwhile (Video clip on starts the cameras: the test webcam only).
    await post("scan");
    let avail = null;
    for (let i = 0; i < 100 && !(avail && avail.at && !avail.scanning); i++) {
      await sleep(200);
      avail = (await (await get("/api/state")).json()).available;
    }
    for (const c of (avail && avail.cameras) || []) await post("pick", { pick: { id: c.id, use: !c.id.startsWith("oak:") && c.present } });
    await post("mode", { mode: "freeform" });
    await post("baby", { baby: { trigger: "loud", videoClip: true, soundClip: false } });
    for (let i = 0; i < 100 && !(await js(`MultiCamera.isActive() && MultiCamera.sentryViews().length > 0`)); i++) await sleep(200);
    await sleep(1500);
    await js(`window.__babyClock = Date.now()`); // (the cameras' clips run on the real clock)
    await feed(15, 0.2);
    await sleep(2500);
    await feed(200, 0.001, 1);
    await js(`BabyMonitor._test.end()`);
    let vev = null;
    for (let i = 0; i < 200 && !(vev && vev.videos && vev.videos.length); i++) {
      await sleep(150);
      vev = await js(`BabyMonitor._test.events[0] || null`);
    }
    out.videoEvent = vev;
    // An alert deleted from the page, with its files.
    const files = (e) => [e.audio, ...(e.videos || [])].filter(Boolean);
    const soundEvent = (await js(`BabyMonitor._test.events.find((e) => e.audio) || null`));
    out.beforeDelete = soundEvent ? files(soundEvent).map((f) => fs.existsSync(path.join(dir, f))) : null;
    out.deleted = soundEvent ? await post("baby", { baby: { deleteAlerts: [soundEvent.id] } }) : null;
    out.afterDelete = soundEvent ? files(soundEvent).map((f) => fs.existsSync(path.join(dir, f))) : null;
    out.off = await post("baby", { baby: { armed: false, videoClip: false, soundClip: true } });
    out.offState = await js(`(() => { const s = BabyMonitor.remoteState(); return { armed: s.armed, listening: s.listening }; })()`);
    out.talkWhenOff = (await talkPost({ seq: 0, ulaw: piece(0.3) })).status;
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win) win.destroy();
    await js(`(() => { BabyMonitor._test.only(false); return true; })()`).catch(() => {});
    if (base) {
      await post("baby", { baby: { armed: false } }).catch(() => {});
      await post("sentry", { sentry: { shown: false, ntfy: { on: false } } }).catch(() => {});
      await post("close").catch(() => {});
    }
    if (!wasOn) await js(`(async () => { if ((await desktop.remote.status()).on) document.getElementById("remoteToggle").click(); return true; })()`).catch(() => {});
    ntfy.close();
  }
  out.ntfy = ntfyGot.filter((g) => g.title === "Baby monitor").map((g) => g.tags);
  const r = out;
  check("Baby monitor: hidden with Sentry, then on from remote recording's page, listening (this computer's microphone, a level shown); a short bump isn't an alert, a second and a half of loud sound is (ntfy told), and its sound clip (from 5 s before until 15 s of quiet, a 16 kHz WAV) plays from the alert",
    r.hiddenState && r.hiddenState.shown === false && r.badSetting && r.badSetting.error === "Which baby monitor setting?" && r.panel && r.settings && r.on && r.meter &&
      r.mic && r.mic.heard >= 10 && r.mic.listening && r.mic.level && Number.isFinite(r.mic.level.db) &&
      r.afterBump === false && r.afterLoud === "loud" && r.event && r.event.sound === "loud" && r.event.seconds >= 1 && /^Baby_.+-sound\.wav$/.test(r.event.audio || "") &&
      r.wav && r.wav.riff === "RIFF" && r.wav.rate === 16000 && r.wav.bits === 16 && r.wav.seconds >= 20 && r.wav.seconds <= 24 &&
      /A loud sound/.test(r.alertText || "") && r.played && r.playedSeconds >= 20 && r.ntfy.length >= 1 && r.ntfy[0] === "baby",
    JSON.stringify({ ...r, ntfy: r.ntfy }));
  check("…its sound live (Listen live): numbered pieces of 16 kHz PCM, each after the last one had, and the page's Listen; refused once it's off",
    r.liveOn && r.liveOn.ok && r.live && r.live.status.join() === "200,200" && /^application\/octet-stream; seq=\d+; rate=16000$/.test(r.live.type || "") &&
      r.live.bytes.every((b) => b > 0 && b % 2 === 0) && r.live.seq[1] > r.live.seq[0] && r.liveButton && r.liveOff === 409,
    JSON.stringify({ liveOn: r.liveOn, live: r.live, liveButton: r.liveButton, liveOff: r.liveOff }));
  const ta = r.talkApi || {};
  check("…talking to the baby: quarter-second pieces of 16 kHz µ-law (/api/talk, the key needed) played on the computer, loud sound meanwhile no alert, nor a moment after, then alerts again; from the page: Talk (tap, tap again), the room's live sound paused there meanwhile and on again after; refused once it's off",
    ta.status && ta.status.join() === "200,200,200,200" && ta.bad === 400 && ta.noKey === 401 && ta.played >= 16000 && ta.state && ta.state.canTalk === true && ta.state.talking === true &&
      ta.episodeWhileTalking === false && ta.stop === 200 && ta.pausedAfter === true && ta.pausedLater === false && ta.episodeAfter === "loud" &&
      r.talkShown && r.liveBefore && r.talkOn && r.livePaused && /Talking to the room/.test(r.talkNote || "") && r.pageTalked >= 8000 && r.pageTalking === true &&
      r.talkOff && r.liveAgain && r.pageTalkEnded && r.alertsBack && r.talkWhenOff === 409,
    JSON.stringify({ talkApi: r.talkApi, talkShown: r.talkShown, liveBefore: r.liveBefore, talkOn: r.talkOn, livePaused: r.livePaused, talkNote: r.talkNote, pageTalked: r.pageTalked, pageTalking: r.pageTalking, talkOff: r.talkOff, liveAgain: r.liveAgain, pageTalkEnded: r.pageTalkEnded, alertsBack: r.alertsBack, talkWhenOff: r.talkWhenOff, error: r.error }));
  check("…crying only: MediaPipe's sound classifier (YAMNet) made ready, silence not crying, crying setting it off; every camera's video with an alert; an alert deleted with its files; off",
    r.crying && r.crying.ok && r.model && r.model.status === "ready" && r.model.silence < 0.2 && r.cryEpisode === "crying" &&
      r.videoEvent && Array.isArray(r.videoEvent.videos) && r.videoEvent.videos.length >= 1 && r.videoEvent.videos.every((v) => /^Baby_.+-video( \(labels\))?\.(mp4|mkv|webm)$/.test(v)) &&
      r.beforeDelete && r.beforeDelete.every(Boolean) && r.deleted && r.deleted.ok && r.afterDelete && r.afterDelete.every((x) => !x) &&
      r.off && r.off.ok && r.offState && r.offState.armed === false && r.offState.listening === false,
    JSON.stringify({ crying: r.crying, model: r.model, cryEpisode: r.cryEpisode, videoEvent: r.videoEvent, beforeDelete: r.beforeDelete, deleted: r.deleted, afterDelete: r.afterDelete, off: r.off, offState: r.offState, error: r.error }));
}

// Home Assistant (the user, 2026-11-26: "make the video be able to be linked to home assistant"): each running camera
// as an MJPEG camera (/api/ha/mjpeg, /api/ha/still: this computer's key as the password where it isn't trusted), its
// addresses on the page's settings; Sentry's and the baby monitor's alerts to a webhook (a stand-in Home Assistant
// here) with a signed link to each file, which serves that file and nothing else.
async function checkHomeAssistant(js) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  const got = [];
  const ha = require("http").createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        got.push({ path: req.url, json: JSON.parse(body) });
      } catch {
        got.push({ path: req.url, json: null });
      }
      res.end("");
    });
  });
  await new Promise((r) => ha.listen(0, "127.0.0.1", r));
  const hook = `http://127.0.0.1:${ha.address().port}/api/webhook/hand_tracker_check`;
  let win = null, wasOn = true, base = "", key = "";
  const post = (action, extra = {}) => fetch(base + "/api/command", { method: "POST", headers: { "X-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) }).then((r) => r.json());
  const get = (p) => fetch(base + p, { headers: { "X-Key": key } });
  const basic = () => ({ Authorization: `Basic ${Buffer.from(`hand-tracker:${key}`).toString("base64")}` });
  try {
    const setup = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      let s = await desktop.remote.status();
      const wasOn = s.on;
      if (!s.on) document.getElementById("remoteToggle").click();
      for (let i = 0; i < 50 && !s.on; i++) { await sleep(100); s = await desktop.remote.status(); }
      return { status: s, wasOn };
    })()`);
    wasOn = setup.wasOn;
    const keyed = (setup.status.urls || []).find((u) => u.keyed);
    key = keyed ? new URL(keyed.url).hash.replace("#k=", "") : "";
    base = `http://127.0.0.1:${setup.status.port}`;
    // The test webcam running.
    await post("scan");
    let avail = null;
    for (let i = 0; i < 100 && !(avail && avail.at && !avail.scanning); i++) {
      await sleep(200);
      avail = (await (await get("/api/state")).json()).available;
    }
    for (const c of (avail && avail.cameras) || []) await post("pick", { pick: { id: c.id, use: !c.id.startsWith("oak:") && c.present } });
    await post("mode", { mode: "freeform" });
    await post("cameras");
    let st = null;
    for (let i = 0; i < 150; i++) {
      st = await (await get("/api/state")).json();
      if (st.running && (st.cameras || []).length && st.cameras.every((c) => c.fps > 0)) break;
      await sleep(200);
    }
    out.stateHa = st.ha;
    // A picture, and its live pictures as MJPEG: refused without the password (here, not over Tailscale).
    const refused = await fetch(`${base}/api/ha/still?i=0`);
    out.refused = { status: refused.status, ask: refused.headers.get("www-authenticate") };
    const still = await fetch(`${base}/api/ha/still?i=0`, { headers: basic() });
    const stillBytes = Buffer.from(await still.arrayBuffer());
    out.still = { status: still.status, type: still.headers.get("content-type"), jpeg: stillBytes[0] === 0xff && stillBytes[1] === 0xd8, kb: Math.round(stillBytes.length / 1024) };
    const wrong = await fetch(`${base}/api/ha/still?i=0`, { headers: { Authorization: `Basic ${Buffer.from("hand-tracker:nope").toString("base64")}` } });
    out.wrongPassword = wrong.status;
    const ctl = new AbortController();
    const mjpeg = await fetch(`${base}/api/ha/mjpeg?i=0`, { headers: basic(), signal: ctl.signal });
    out.mjpegType = mjpeg.headers.get("content-type");
    let frames = 0, bytes = 0;
    const reader = mjpeg.body.getReader();
    const until = Date.now() + 3000;
    try {
      while (Date.now() < until) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        frames += (Buffer.from(value).toString("latin1").match(/--frame\r\nContent-Type: image\/jpeg/g) || []).length;
      }
    } finally {
      ctl.abort();
    }
    out.mjpeg = { frames, kb: Math.round(bytes / 1024) };
    // The page's settings: the addresses to paste.
    win = new BrowserWindow({ show: false, width: 420, height: 900, webPreferences: { partition: "check-ha", backgroundThrottling: false } });
    await win.loadURL(`${base}/#k=${key}`);
    out.page = await withLimit(win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 100 && document.getElementById("haPanel").hidden; i++) await sleep(100);
      return document.getElementById("haPanel").hidden ? null : document.getElementById("haCams").innerText + " | " + document.getElementById("haLogin").textContent;
    })()`), "the remote page, Home Assistant");
    // Alerts to the webhook: Sentry's settings; a test; then the baby monitor's alert and its clip, with a signed link.
    out.badHook = await post("sentry", { sentry: { ha: { url: "http://example.com/not-a-webhook" } } });
    out.setHook = await post("sentry", { sentry: { shown: true, ha: { on: true, url: hook } } });
    out.test = await post("sentry", { sentry: { ha: { test: true } } });
    await js(`(() => {
      const B = BabyMonitor._test;
      let t = 7e12;
      const feed = (n, amp) => { for (let k = 0; k < n; k++) { const a = new Float32Array(1600); for (let i = 0; i < 1600; i++) a[i] = amp * Math.sin(i / 3); B.feed(a, (t += 100)); } };
      B.only(true);
      feed(300, 0.001); feed(15, 0.2); feed(200, 0.001);
      return true;
    })()`);
    for (let i = 0; i < 100 && !got.some((g) => g.json && g.json.kind === "baby" && g.json.event === "clip"); i++) await sleep(100);
    const clip = (got.find((g) => g.json && g.json.kind === "baby" && g.json.event === "clip") || {}).json || null;
    out.got = got.map((g) => g.json && `${g.json.kind}/${g.json.event}`);
    out.clip = clip;
    if (clip && clip.sound_url) {
      const link = new URL(clip.sound_url);
      const viaLink = await fetch(`${base}${link.pathname}${link.search}`);
      const wav = Buffer.from(await viaLink.arrayBuffer());
      out.link = { status: viaLink.status, type: viaLink.headers.get("content-type"), riff: wav.toString("latin1", 0, 4) };
      const other = new URL(`${base}${link.pathname}${link.search}`);
      other.searchParams.set("t", "0".repeat(32));
      out.tampered = (await fetch(other)).status;
      other.searchParams.set("f", "something-else.wav");
      other.searchParams.set("t", link.searchParams.get("t"));
      out.otherFile = (await fetch(other)).status;
      const ranged = await fetch(`${base}${link.pathname}${link.search}`, { headers: { Range: "bytes=0-3" } });
      out.range = { status: ranged.status, range: ranged.headers.get("content-range"), bytes: Buffer.from(await ranged.arrayBuffer()).toString("latin1") };
    }
  } catch (err) {
    out.error = String((err && err.stack) || err);
  } finally {
    if (win) win.destroy();
    await js(`(() => { BabyMonitor._test.only(false); return true; })()`).catch(() => {});
    if (base) {
      await post("sentry", { sentry: { shown: false, ha: { on: false, url: "" } } }).catch(() => {});
      await post("close").catch(() => {});
    }
    if (!wasOn) await js(`(async () => { if ((await desktop.remote.status()).on) document.getElementById("remoteToggle").click(); return true; })()`).catch(() => {});
    ha.close();
  }
  const r = out;
  check("Home Assistant: each running camera as an MJPEG camera (a picture, and its pictures as they come), this computer's key the password where it isn't trusted, the addresses on the page's settings",
    r.stateHa === true && r.refused && r.refused.status === 401 && /^Basic realm=/.test(r.refused.ask || "") && r.still && r.still.status === 200 && r.still.type === "image/jpeg" && r.still.jpeg &&
      r.wrongPassword === 401 && /^multipart\/x-mixed-replace; boundary=frame$/.test(r.mjpegType || "") && r.mjpeg && r.mjpeg.frames >= 2 &&
      /MJPEG URL: http:\/\/\S+\/api\/ha\/mjpeg\?i=0/.test(r.page || "") && /Still image URL: http:\/\/\S+\/api\/ha\/still\?i=0/.test(r.page || ""),
    JSON.stringify({ stateHa: r.stateHa, refused: r.refused, still: r.still, wrongPassword: r.wrongPassword, mjpegType: r.mjpegType, mjpeg: r.mjpeg, page: r.page, error: r.error }));
  check("…alerts to Home Assistant's webhook (only its own kind of address): a test, the baby monitor's alert and then its clip, with a signed link that serves that file (a part too) and nothing else",
    r.badHook && r.badHook.error === "Which Sentry setting?" && r.setHook && r.setHook.ok && r.test && r.test.ok &&
      r.got && r.got[0] === "test/test" && r.got.includes("baby/alert") && r.clip && r.clip.source === "hand_tracker" && r.clip.sound === "loud" && /^Baby_.+-sound\.wav$/.test(r.clip.sound_file || "") &&
      /\/api\/ha\/file\?f=Baby_.+-sound\.wav&t=[0-9a-f]{32}$/.test(r.clip.sound_url || "") &&
      r.link && r.link.status === 200 && r.link.type === "audio/wav" && r.link.riff === "RIFF" && r.tampered === 403 && r.otherFile === 403 &&
      r.range && r.range.status === 206 && /^bytes 0-3\/\d+$/.test(r.range.range || "") && r.range.bytes === "RIFF",
    JSON.stringify({ badHook: r.badHook, setHook: r.setHook, test: r.test, got: r.got, clip: r.clip, link: r.link, tampered: r.tampered, otherFile: r.otherFile, range: r.range, error: r.error }));
}

// A video's labels as a layer of their own (the user, 2026-11-26): label-ass.js's lines (moved into a grid's block,
// later, cut; the steps); label-layers.js noting what's drawn over a picture (mirrored, a Path2D's points, text, a
// picture over the picture kept on the clean copy, objects apart); electron/label-layers.js making a clip into its
// .mkv and labelled copy (its take's JSON then listing the .mkv), and making them again when Annotate's steps change.
async function checkLabelLayers(js) {
  // 1. The lines.
  const L = LabelAss;
  const f = L.frameLines([
    { k: "line", c: "hands", pts: [10, 20, 30, 40], w: 4, col: "&H88FF00&", a: "&H00&" },
    { k: "line", c: "hands", pts: [30, 40, 50, 20], w: 4, col: "&H88FF00&", a: "&H00&" },
    { k: "dot", c: "hands", x: 30, y: 40, r: 3, col: "&H5533FF&", a: "&H00&" },
    { k: "text", c: "objects", x: 100, y: 50, size: 14, bold: true, an: 1, text: "cat {91%}", col: "&HFFFFFF&", a: "&H00&" },
  ], 1, 1.04, { w: 320, h: 180, width: 640, height: 360 });
  const moved = L.move(f.hands, { scale: 0.5, dx: 960, dy: 0, shift: 2, length: 10, clip: [960, 0, 1920, 540] });
  const steps = L.stepLines({ segments: [
    { id: "a", start: 0, end: 4, label: "Pick up the part", review: "approved" }, { id: "a.1", parent: "a", start: 1, end: 2, label: "Grip", review: "pending" },
    { id: "b", start: 4, end: 6, label: "Wrong", review: "rejected" }, { id: "c", start: 6, end: 8, label: "Put it down", review: "pending" },
  ] }, { shift: 1, length: 8, height: 360 });
  const back = L.parse(L.file([...f.hands, ...f.objects], { width: 640, height: 360 }));
  check("Labels as subtitle lines: one line per look (both strokes in one drawing, scaled to the track's size), text in place (without its braces), moved into a grid's block later and cut to it; Annotate's steps (not rejected ones; \"?\" not yet reviewed; sub-steps under)",
    f.hands.length === 2 && /\\bord4.*\\3c&H88FF00&.*\\p2\}m 40 80 l 120 160 m 120 160 l 200 80$/.test(f.hands[0]) && /\\bord6.*m 120 160 l 121 160$/.test(f.hands[1]) &&
      f.objects.length === 1 && /^Dialogue: 2,0:00:01\.00,0:00:01\.04,Default,,0,0,0,,\{\\an1\\pos\(200,100\)\\fs32\.2\\b1.*\}cat 91%$/.test(f.objects[0]) &&
      /^Dialogue: 0,0:00:03\.00,0:00:03\.04,.*\\pos\(960,0\).*\\bord2.*\\clip\(960,0,1920,540\)\}m 20 40 l 60 80/.test(moved[0]) &&
      steps.length === 4 && /0:00:01\.00,0:00:02\.00,Steps,,0,0,0,,Pick up the part$/.test(steps[0]) && /0:00:02\.00,0:00:03\.00,Steps.*Pick up the part\\N\{\\fs13\\b0\}Grip \?$/.test(steps[1]) &&
      /0:00:07\.00,0:00:08\.00,Steps,,0,0,0,,Put it down \?$/.test(steps[3]) && !steps.some((l) => /Wrong/.test(l)) &&
      back.width === 640 && back.height === 360 && back.lines.length === 3 && L.merge(moved, steps)[0] === steps[0] && L.merge(moved, steps).length === 6,
    JSON.stringify({ f, moved, steps }));

  // 2. What's drawn over a picture, noted while a clip records (here a canvas of the main window's).
  const page = await js(`(async () => {
    const c = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
    const ctx = c.getContext("2d");
    const patch = Object.assign(document.createElement("canvas"), { width: 10, height: 10 });
    patch.getContext("2d").fillStyle = "#ff00ff";
    patch.getContext("2d").fillRect(0, 0, 10, 10);
    const got = { hands: [], objects: [] };
    let closed = null;
    const sink = { available: async () => true, open: async () => "t1", close: async (id, info) => (closed = info), discard: async () => {},
      write: async (id, l) => { for (const k of ["hands", "objects"]) if (l[k]) got[k].push(...l[k].split("\\n")); } };
    LabelLayers.ready(sink);
    await new Promise((r) => setTimeout(r, 50));
    const rec = LabelLayers.record(c, sink);
    const cap = LabelLayers.of(c);
    for (let i = 0; i < 4; i++) {
      cap.begin();
      ctx.save();
      ctx.clearRect(0, 0, 320, 180);
      ctx.translate(320, 0);
      ctx.scale(-1, 1); // (mirrored, as hand-tracker.js draws a selfie camera)
      ctx.fillStyle = "#204060";
      ctx.fillRect(0, 0, 320, 180);
      cap.picture();
      ctx.strokeStyle = "#00FF88";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(40, 40);
      ctx.lineTo(120 + i, 120); // (moving, so each frame is new)
      ctx.stroke();
      const p = new Path2D();
      p.arc(120, 120, 6, 0, Math.PI * 2);
      ctx.fillStyle = ctx.strokeStyle = "#FF3355";
      ctx.lineWidth = 2;
      ctx.fill(p);
      ctx.stroke(p);
      ctx.restore();
      ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
      ctx.beginPath();
      ctx.roundRect(10, 140, 80, 24, 6);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = "bold 14px sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText("Left", 16, 152);
      LabelLayers.category(c, "objects");
      ctx.strokeStyle = "#ffd43b";
      ctx.lineWidth = 3;
      ctx.strokeRect(200, 20, 90, 60);
      LabelLayers.category(c, "hands");
      ctx.drawImage(patch, 250, 140); // (a picture over the picture: readable text's)
      await new Promise((r) => setTimeout(r, 30));
    }
    const id = await rec.stop();
    const at = (cv, x, y) => [...cv.getContext("2d").getImageData(x, y, 1, 1).data].slice(0, 3).join(",");
    return { id, closed, hands: got.hands, objects: got.objects, cleanLine: at(rec.canvas, 260, 59), stageLine: at(c, 260, 59), cleanPatch: at(rec.canvas, 255, 145),
      cleanTag: at(rec.canvas, 50, 152), stageBox: at(c, 245, 20), cleanBox: at(rec.canvas, 245, 20) };
  })()`);
  const hands = page.hands.join("\n"), objects = page.objects.join("\n");
  check("While a clip records, what's drawn over its picture is noted as lines (mirrored as drawn; MediaPipe's Path2D points one dot each; a tag's box and text; objects apart) and the clean picture keeps none of it, but a picture drawn over it",
    page.id === "t1" && page.closed && page.closed.width === 320 && page.closed.height === 180 &&
      /\\3c&H88FF00&.*\}m 560 80 l 4\d\d 240/.test(hands) && /\\bord7\\shad0\\1a&HFF&\\3c&H5533FF&.*m 400 240 l 401 240/.test(hands) && /\\1c&H000000&\\1a&H66&/.test(hands) &&
      /\\an4\\pos\(16,152\).*\\b1.*\}Left$/m.test(hands) && /\\3c&H3BD4FF&/.test(objects) && !/3BD4FF/.test(hands) && page.objects.length >= 1 &&
      ((v) => v[0] < 60 && v[1] > 200)(String(page.stageLine).split(",").map(Number)) && page.cleanLine === "32,64,96" && page.cleanPatch === "255,0,255" && page.cleanTag === "32,64,96" && page.cleanBox === "32,64,96" && page.stageBox !== page.cleanBox,
    JSON.stringify({ ...page, hands: page.hands.slice(0, 6), objects: page.objects.slice(0, 2) }));

  // 3. A clip made into its .mkv and labelled copy (its take's JSON lists the .mkv), and again with Annotate's steps.
  const dir = path.join(outDir, "label-layers");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const take = "Sam-Smith_Lab-2_Labels_2026-11-26_10-00-00_3s";
  const clip = path.join(dir, `${take}-video-head.mp4`);
  spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x202020:s=640x360:r=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
    "-t", "3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip]);
  fs.writeFileSync(path.join(dir, `${take}.json`), JSON.stringify({ format: "hand-tracker-motion", hands: [], videos: [{ file: path.basename(clip), camera: "Head", role: "head", start_s: 0.5 }] }));
  const done = [];
  const layers = new LabelLayers({ folder: () => dir, busy: () => false, onDone: (d) => done.push(d) });
  const id = await layers.open();
  const lines = { hands: [], objects: [] };
  for (let i = 0; i < 90; i++) {
    const l = L.frameLines([
      { k: "line", c: "hands", pts: [100, 100, 300, 250], w: 8, col: "&H88FF00&", a: "&H00&" },
      { k: "line", c: "objects", pts: [400, 150, 560, 150, 560, 300, 400, 300], closed: true, w: 6, col: "&H00FFFF&", a: "&H00&" },
    ], i / 30, (i + 1) / 30, { w: 640, h: 360, width: 640, height: 360 });
    lines.hands.push(...l.hands);
    lines.objects.push(...l.objects);
  }
  await layers.write(id, { hands: lines.hands.join("\n"), objects: lines.objects.join("\n") });
  await layers.close(id, { width: 640, height: 360 });
  await layers.claim(id, clip, take);
  await layers.finish({ paths: [clip], json: `${take}.json` });
  for (let i = 0; i < 240 && !done.length; i++) await sleep(250);
  const mkv = path.join(dir, `${take}-video-head.mkv`), lab = path.join(dir, `${take}-video-head (labels).mp4`);
  const px = (file, t, x, y) => [...spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", `crop=1:1:${x}:${y},format=rgb24`, "-f", "rawvideo", "-"]).stdout];
  const listed = JSON.parse(fs.readFileSync(path.join(dir, `${take}.json`), "utf8")).videos[0];
  const s1 = fs.existsSync(mkv) ? await LabelLayers.streamsOf(mkv) : [];
  const made = { done: done[0], files: fs.readdirSync(dir).sort(), listed, streams: s1.map((s) => `${s.kind}:${s.codec}:${s.title}`),
    line: px(lab, 1, 200, 175), lineClean: px(mkv, 1, 200, 175), box: px(lab, 1, 480, 150), boxClean: px(mkv, 1, 480, 150) };
  check("A clip with its labels kept apart becomes <name>.mkv (its picture and sound copied, the labels as tracks: All labels, Hand points, Sentry's boxes) and <name> (labels).mp4 with them drawn in; the clip as recorded goes, and its take's JSON lists the .mkv",
    made.done && made.done.ok && made.files.join() === [`${take}-video-head (labels).mp4`, `${take}-video-head.mkv`, `${take}.json`].sort().join() &&
      listed.file === `${take}-video-head.mkv` && listed.labelled === `${take}-video-head (labels).mp4` && listed.start_s === 0.5 &&
      made.streams.join() === "Video:h264:,Audio:aac:,Subtitle:ass:All labels,Subtitle:ass:Hand points,Subtitle:ass:Sentry's boxes" &&
      made.line[1] > 200 && made.line[0] < 60 && made.lineClean.every((v) => v < 60) && made.box[0] > 200 && made.box[1] > 200 && made.boxClean.every((v) => v < 60),
    JSON.stringify(made));
  // Annotate's steps for the take: the head camera started 0.5 s into it and the steps were made on it (its
  // primary), so they're at the same times in its own video; a changed file makes them again.
  done.length = 0;
  layers.watch(dir);
  fs.writeFileSync(path.join(dir, `${take}.annotations.json`), JSON.stringify({ format: "hand-tracker-annotations", version: 1,
    source: { take, videos: [{ camera: "Head", file: `${take}-video-head.mp4`, primary: true }] },
    segments: [{ id: "s1", start: 0.2, end: 2.8, label: "Tighten the screws", kind: "task", review: "approved", parent: null }, { id: "s2", start: 2.8, end: 3, label: "No", kind: "idle", review: "rejected", parent: null }] }));
  for (let i = 0; i < 240 && !done.some((d) => d.steps); i++) await sleep(250);
  const s2 = fs.existsSync(mkv) ? await LabelLayers.streamsOf(mkv) : [];
  // (the step's words, white on a dark box at the bottom middle: bright pixels there now)
  const bright = (file, t) => {
    const g = spawnSync(exporter.ffmpegPath, ["-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "crop=400:60:120:290,format=gray", "-f", "rawvideo", "-"]).stdout;
    return [...g].filter((v) => v > 200).length;
  };
  const own = fs.existsSync(mkv) ? await layers.trackLines(mkv) : { tracks: {} };
  const again = { done: done.find((d) => d.steps), streams: s2.map((s) => `${s.kind}:${s.title}`), stepText: bright(lab, 1.5), cleanText: bright(mkv, 1.5),
    steps: (own.tracks.steps || []).map((l) => l.replace(/^Dialogue: \d+,([^,]+),([^,]+),.*,,(.*)$/, "$1-$2 $3")), handsKept: (own.tracks.hands || []).length };
  check("…and once Annotate's steps for its take are there (or change), its .mkv gets a Steps track (not rejected ones; at the times of the video they were made on) and the labelled copy has them drawn in, the rest kept",
    again.done && again.streams.join() === "Video:,Audio:,Subtitle:All labels,Subtitle:Hand points,Subtitle:Sentry's boxes,Subtitle:Steps" &&
      again.steps.join() === "0:00:00.20-0:00:02.80 Tighten the screws" && again.handsKept === 90 && again.stepText > 50 && again.cleanText === 0,
    JSON.stringify(again));
}

// Motion files convert to every other format: each of the app's own hand exports (C3D, TRC,
// GLB, NPZ, BVH, CSV, JSON) reads back as hands, and its C3D export again matches the
// original C3D; a marker recording round-trips through every marker format.
async function checkMotionConversion(vjs, files) {
  const b64 = (f) => JSON.stringify(fs.readFileSync(f).toString("base64"));
  const r = await vjs(`(async () => {
    const bytes = (s) => { const u = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); return u.buffer; };
    const files = { c3d: ${b64(files.c3d)}, trc: ${b64(files.trc)}, glb: ${b64(files.glb)}, npz: ${b64(files.npz)}, csv: ${b64(files.csv)}, json: ${b64(files.json)}, bvh: ${b64(files.bvh)}, markers: ${b64(files.markers)} };
    const ref = MotionImport.fromC3D(bytes(files.c3d), "ref.c3d").data;
    // Largest difference (mm) between two marker recordings with the same labels; Infinity if they don't line up.
    const diff = (a, b) => {
      if (a.labels.join() !== b.labels.join() || a.frame_count !== b.frame_count) return Infinity;
      let worst = 0;
      for (let i = 0; i < a.positions.length; i++) {
        const x = a.positions[i], y = b.positions[i];
        if (Number.isNaN(x) !== Number.isNaN(y)) return Infinity;
        if (!Number.isNaN(x)) worst = Math.max(worst, Math.abs(x - y));
      }
      return worst;
    };
    const asC3D = (data) => MotionImport.fromC3D(MotionExport.build(data, ["c3d"], "rt")[0].data.slice().buffer, "rt.c3d").data;
    const out = {};
    for (const ext of ["c3d", "trc", "glb", "npz", "csv", "json"]) {
      try {
        const { data } = await MotionImport.parseFileAsync("rec." + ext, bytes(files[ext]));
        out[ext] = { hands: data.hands ? data.hands.map((h) => h.handedness).join("+") : data.kind, worstMm: data.hands ? +diff(ref, asC3D(data)).toFixed(4) : null,
          formats: data.hands ? MotionExport.build(data, MotionExport.FORMATS.map((f) => f.id), "all").length : 0 };
      } catch (err) {
        out[ext] = { error: String(err.message || err) };
      }
    }
    // MCAP: Hand Tracker's own reads back exactly (its attached recording), and still as both
    // hands from its ROS 2 messages alone (as after a ROS tool dropped the attachment).
    try {
      const rec = (await MotionImport.parseFileAsync("rec.json", bytes(files.json))).data;
      const mcap = MotionExport.build(rec, ["mcap"], "rt")[0].data;
      const own = (await MotionImport.parseFileAsync("rec.mcap", mcap.slice().buffer)).data;
      const bare = MotionImport.fromMCAP(mcap.slice().buffer, "rec.mcap", { useAttachment: false }).data;
      out.mcap = { hands: own.hands.map((h) => h.handedness).join("+"), exact: JSON.stringify(own) === JSON.stringify(rec),
        bareHands: bare.hands ? bare.hands.map((h) => h.handedness).join("+") : bare.kind, worstMm: bare.hands ? +diff(asC3D(rec), asC3D(bare)).toFixed(4) : null,
        formats: MotionExport.build(own, MotionExport.FORMATS.map((f) => f.id), "all").length };
    } catch (err) {
      out.mcap = { error: String(err.message || err) };
    }
    // BVH: one hand; it comes back as that hand, and converts to BVH again identically.
    try {
      const a = (await MotionImport.parseFileAsync("rec-left.bvh", bytes(files.bvh))).data;
      const again = MotionExport.build(a, ["bvh"], "rt")[0].data;
      const b = (await MotionImport.parseFileAsync("rt-left.bvh", new TextEncoder().encode(again).buffer)).data;
      out.bvh = { hands: a.hands.map((h) => h.handedness).join("+"), frames: a.hands[0].frames.length, worstMm: +diff(asC3D(a), asC3D(b)).toFixed(4),
        formats: MotionExport.build(a, MotionExport.FORMATS.map((f) => f.id), "all").length };
    } catch (err) {
      out.bvh = { error: String(err.message || err) };
    }
    // A hand that wasn't seen for a while, as live tracking leaves now and then (whatever this
    // capture's own tracking did): the left hand gone for a fifth of the recording, the right for
    // a shorter stretch, then both, each longer than a gap that's filled in. The C3D and TRC read
    // back as hands and saved again keep the file's frame rate, so they come back the same.
    try {
      const rec = JSON.parse(new TextDecoder().decode(bytes(files.json)));
      const end = Math.max(...rec.hands.map((h) => h.frames[h.frames.length - 1].t));
      const cut = (h, from, to) => {
        const keep = h.frames.map((f) => !(f.t >= from && f.t < to));
        const pick = (list) => (list || []).filter((_, i) => keep[i]);
        h.frames = pick(h.frames).map((f, i) => ({ ...f, frame_index: i }));
        h.trajectories = { end_effector: pick(h.trajectories.end_effector), palm_orientation: pick(h.trajectories.palm_orientation) };
        h.task_segments = [];
      };
      const left = rec.hands.find((h) => h.handedness === "Left"), right = rec.hands.find((h) => h.handedness === "Right");
      cut(left, end * 0.3, end * 0.5);
      cut(right, end * 0.6, end * 0.75);
      for (const h of rec.hands) cut(h, end * 0.82, end * 0.95);
      const gapRef = MotionImport.fromC3D(MotionExport.build(rec, ["c3d"], "gap")[0].data.slice().buffer, "gap.c3d").data;
      const empty = (prefix) => {
        const i0 = gapRef.labels.indexOf(prefix + "_wrist");
        let n = 0;
        for (let k = 0; k < gapRef.frame_count; k++) if (Number.isNaN(gapRef.positions[(k * gapRef.labels.length + i0) * 3])) n++;
        return n;
      };
      out.gap = { emptyLeft: empty("L"), emptyRight: empty("R"), frames: gapRef.frame_count };
      // (Saved again, the hands are scaled to the standard hand measured over the frames read back,
      // which with stretches missing are fewer: their size comes out a few hundredths of a percent
      // apart. So: the size factor, and how far apart they are once it's taken out.)
      const scaled = (a, b) => {
        if (diff(a, b) === Infinity) return { scale: null, mm: null };
        const ratios = [];
        for (let i = 0; i < a.positions.length; i++) if (Math.abs(a.positions[i]) > 50) ratios.push(b.positions[i] / a.positions[i]);
        ratios.sort((x, y) => x - y);
        const k = ratios[Math.floor(ratios.length / 2)];
        let worst = 0;
        for (let i = 0; i < a.positions.length; i++) if (!Number.isNaN(a.positions[i])) worst = Math.max(worst, Math.abs(b.positions[i] - a.positions[i] * k));
        return { scale: +k.toFixed(6), mm: +worst.toFixed(4) };
      };
      for (const ext of ["c3d", "trc"]) {
        const f = MotionExport.build(rec, [ext], "gap")[0];
        const buf = typeof f.data === "string" ? new TextEncoder().encode(f.data).buffer : f.data.slice().buffer;
        const back = (await MotionImport.parseFileAsync("gap." + ext, buf)).data;
        out.gap[ext] = back.hands ? scaled(gapRef, asC3D(back)) : "not hands";
      }
    } catch (err) {
      out.gap = { error: String(err.message || err) };
    }
    // Markers (an OptiTrack take): through every marker format and back.
    const md = MotionImport.fromC3D(bytes(files.markers), "take.c3d").data;
    out.markers = { labels: md.labels.length, frames: md.frame_count };
    for (const id of MotionExport.MARKER_FORMATS.map((f) => f.id)) {
      try {
        const f = MotionExport.buildMarkers(md, [id], "take")[0];
        const buf = typeof f.data === "string" ? new TextEncoder().encode(f.data).buffer : f.data.slice().buffer;
        const back = (await MotionImport.parseFileAsync("take." + f.ext, buf)).data;
        out.markers[id] = back.kind === "markers" ? +diff(md, back).toFixed(4) : "not markers";
      } catch (err) {
        out.markers[id] = String(err.message || err);
      }
    }
    return out;
  })()`).catch((err) => ({ error: String((err && err.message) || err) }));
  // Within 0.05 mm: exports scale each hand to the standard hand size, measured over its frames,
  // and a re-export measures it over the resampled frames, a few parts per million apart.
  const handOk = (x, hands, tol) => x && !x.error && x.hands === hands && x.worstMm <= tol && x.formats >= 8;
  check("Hand Tracker's own C3D, TRC, GLB and NPZ (and CSV, JSON) read back as both hands and convert to all 8 formats; C3D again matches the original",
    ["c3d", "trc", "glb", "npz", "csv", "json"].every((ext) => handOk(r[ext], "Left+Right", 0.05)),
    JSON.stringify(Object.fromEntries(["c3d", "trc", "glb", "npz", "csv", "json"].map((k) => [k, r[k]]))));
  const gap = r.gap || {};
  const sameBut = (x) => x && x.mm !== null && x.mm <= 0.05 && Math.abs(x.scale - 1) < 0.001;
  check("A recording where a hand wasn't seen for a while (one hand, the other, then both) goes through C3D and TRC and back the same: its frames, gaps and points (the file's frame rate kept; the hand's size within 0.1%)",
    !gap.error && gap.emptyLeft > 0 && gap.emptyRight > 0 && gap.emptyLeft !== gap.emptyRight && sameBut(gap.c3d) && sameBut(gap.trc), JSON.stringify(gap));
  check("A BVH reads back as its hand (fingertips from its end sites) and converts to all 8 formats; BVH → hands → BVH keeps every joint",
    r.bvh && !r.bvh.error && r.bvh.hands === "Left" && r.bvh.frames > 10 && r.bvh.worstMm <= 0.05 && r.bvh.formats >= 8, JSON.stringify(r.bvh));
  check("MCAP (ROS 2): Hand Tracker's own reads back exactly, and as both hands from its ROS 2 messages alone; it converts to all 8 formats",
    r.mcap && !r.mcap.error && r.mcap.hands === "Left+Right" && r.mcap.exact && r.mcap.bareHands === "Left+Right" && r.mcap.worstMm <= 1 && r.mcap.formats >= 8, JSON.stringify(r.mcap));
  const m = r.markers || {};
  check("A marker recording goes through every marker format (C3D, TRC, CSV, GLB, NPZ, JSON, MCAP) and back unchanged",
    m.labels > 0 && ["c3d", "trc", "csv", "glb", "npz", "json", "mcap"].every((id) => typeof m[id] === "number" && m[id] <= 0.01), JSON.stringify(m));
}

// 3D models (models.html, model-*.js; the user, 2026-12-01: photogrammetry's and scanning apps' models looked around,
// shown with the live hands and in recordings, saved in several formats): files of each kind opened into the library,
// shown, given a real size, renamed and deleted; turned and zoomed with (made-up) hands; saved in every format and each
// file read back here; on the main page, shown in the 3D view and lined up by touch (a depth camera's fingertips, made
// up); and a take recorded with it played inside it in the Recording Converter.
async function checkModels(js) {
  // (Cluster's devices: only those a check starts, never this computer's real ones on Tailscale: model-cluster.js)
  const clusterOnly = process.env.HT_CLUSTER_ONLY;
  process.env.HT_CLUSTER_ONLY = "1";
  try {
    await checkModelsIn(js);
  } finally {
    if (clusterOnly === undefined) delete process.env.HT_CLUSTER_ONLY; else process.env.HT_CLUSTER_ONLY = clusterOnly;
  }
}
async function checkModelsIn(js) {
  const win = new BrowserWindow({
    show: false, width: 1240, height: 900,
    webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const viewerWin = new BrowserWindow({
    show: false, width: 920, height: 1600,
    webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  try {
    await win.loadURL("app://hand-tracker/models.html");
    const mjs = (code, limitMs) => withLimit(win.webContents.executeJavaScript(code, true), "the 3D Models page", limitMs);
    const r = await mjs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      for (const m of await ModelLibrary.list()) await ModelLibrary.remove(m.id);
      const out = {};
      // A textured cube: OBJ + MTL + PNG (the MTL naming its picture with a Windows folder, as scanning apps do; and its
      // material as OpenMVS writes one, "Tr 1.000000" for solid, which three.js read as wholly see-through: drawn as nothing)
      const c = document.createElement("canvas"); c.width = c.height = 64; const g = c.getContext("2d");
      g.fillStyle = "#e8590c"; g.fillRect(0, 0, 64, 64); g.fillStyle = "#1c7ed6"; g.fillRect(0, 0, 32, 32); g.fillRect(32, 32, 32, 32);
      const png = await new Promise((r) => c.toBlob(r, "image/png"));
      const v = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const f = [[1,4,3,2],[5,6,7,8],[1,2,6,5],[2,3,7,6],[3,4,8,7],[5,8,4,1]];
      const obj = "mtllib box.mtl\\n" + v.map((p) => "v " + p.map((x) => x * 0.05).join(" ")).join("\\n") + "\\nvt 0 0\\nvt 1 0\\nvt 1 1\\nvt 0 1\\nusemtl skin\\n" + f.map((q) => "f " + q.map((k, i) => k + "/" + (i + 1)).join(" ")).join("\\n") + "\\n";
      await ModelsPage.importFiles([new File([obj], "box.obj"), new File(["newmtl skin\\nKa 1.000000 1.000000 1.000000\\nKd 1.000000 1.000000 1.000000\\nKs 0.000000 0.000000 0.000000\\nTr 1.000000\\nillum 1\\nNs 1.000000\\nmap_Kd textures\\\\box.png\\n"], "box.mtl"), new File([png], "box.png")]);
      // A coloured point cloud (PLY), a tetrahedron (STL), and a zip of an OBJ with its MTL and picture in a folder
      let pts = "";
      for (let i = 0; i < 500; i++) pts += [Math.cos(i) * 0.2, Math.sin(i * 1.3) * 0.2, (i % 50) / 250, 200, 80, 40].join(" ") + "\\n";
      await ModelsPage.importFiles([new File(["ply\\nformat ascii 1.0\\nelement vertex 500\\nproperty float x\\nproperty float y\\nproperty float z\\nproperty uchar red\\nproperty uchar green\\nproperty uchar blue\\nend_header\\n" + pts], "points.ply")]);
      await ModelsPage.importFiles([new File(["solid t\\n" + [[[0,0,0],[1,0,0],[0,1,0]],[[0,0,0],[0,0,1],[1,0,0]],[[0,0,0],[0,1,0],[0,0,1]],[[1,0,0],[0,0,1],[0,1,0]]].map((t) => "facet normal 0 0 0\\nouter loop\\n" + t.map((p) => "vertex " + p.join(" ")).join("\\n") + "\\nendloop\\nendfacet").join("\\n") + "\\nendsolid t\\n"], "tetra.stl")]);
      const enc = (s) => new TextEncoder().encode(s);
      const zip = fflate.zipSync({ "export/scan.obj": enc("mtllib scan.mtl\\nv 0 0 0\\nv 0.1 0 0\\nv 0 0.1 0\\nvt 0 0\\nvt 1 0\\nvt 0 1\\nusemtl m\\nf 1/1 2/2 3/3\\n"), "export/scan.mtl": enc("newmtl m\\nmap_Kd scan_tex.png\\n"), "export/scan_tex.png": new Uint8Array(await png.arrayBuffer()) });
      await ModelsPage.importFiles([new File([zip], "scan-export.zip")]);
      const list = await ModelLibrary.list();
      out.models = list.map((m) => ({ name: m.name, info: m.info, thumb: !!m.thumb, mpu: m.metresPerUnit }));
      const box = list.find((m) => m.name === "box");
      // A GLB as it is: the box's, opened again
      await ModelsPage.importFiles([new File([await ModelLibrary.glb(box.id)], "box-again.glb")]);
      out.glbAgain = ((await ModelLibrary.list()).find((m) => m.name === "box-again") || {}).info || null;
      // Shown: something drawn over the background
      await ModelsPage.open(box.id);
      await sleep(400);
      const cv = ModelsPage.view.renderer.domElement, c2 = document.createElement("canvas"); c2.width = 64; c2.height = 48;
      const g2 = c2.getContext("2d"); g2.drawImage(cv, 0, 0, 64, 48);
      const d = g2.getImageData(0, 0, 64, 48).data; let drawn = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 0x14) + Math.abs(d[i + 1] - 0x16) + Math.abs(d[i + 2] - 0x1b) > 30) drawn++;
      out.drawn = drawn;
      // A model saved wholly see-through (COLMAP + OpenMVS's were, before 2026-12-05): shown, and kept solid, its
      // picture made again
      const drawnNow = () => { g2.clearRect(0, 0, 64, 48); g2.drawImage(ModelsPage.view.renderer.domElement, 0, 0, 64, 48); const px = g2.getImageData(0, 0, 64, 48).data; let n = 0; for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - 0x14) + Math.abs(px[i + 1] - 0x16) + Math.abs(px[i + 2] - 0x1b) > 30) n++; return n; };
      const solidBytes = await ModelLibrary.glb(box.id), sdv = new DataView(solidBytes), sjl = sdv.getUint32(12, true);
      const sjs = JSON.parse(new TextDecoder().decode(new Uint8Array(solidBytes, 20, sjl)));
      out.boxSolid = (sjs.materials || []).length > 0 && sjs.materials.every((m) => m.alphaMode !== "BLEND" && !(m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorFactor && m.pbrMetallicRoughness.baseColorFactor[3] < 1));
      for (const m of sjs.materials) { m.pbrMetallicRoughness = m.pbrMetallicRoughness || {}; m.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 0]; m.alphaMode = "BLEND"; }
      const senc = new TextEncoder().encode(JSON.stringify(sjs)), spad = Math.ceil(senc.length / 4) * 4, srest = new Uint8Array(solidBytes, 20 + sjl);
      const clear = new Uint8Array(20 + spad + srest.length), cdv = new DataView(clear.buffer);
      cdv.setUint32(0, 0x46546c67, true); cdv.setUint32(4, 2, true); cdv.setUint32(8, clear.length, true); cdv.setUint32(12, spad, true); cdv.setUint32(16, 0x4e4f534a, true);
      clear.fill(0x20, 20, 20 + spad); clear.set(senc, 20); clear.set(srest, 20 + spad);
      const clearId = await ModelLibrary.add({ name: "see-through", glb: clear.buffer, source: "colmap", thumb: "", info: box.info });
      await ModelsPage.open(clearId);
      await sleep(600);
      out.clearDrawn = drawnNow();
      out.clearThumb = !!((await ModelLibrary.get(clearId)) || {}).thumb;
      await ModelLibrary.glb(clearId);
      out.clearKept = !ModelLibrary.mended(clearId); // (read again: nothing left to mend)
      await ModelLibrary.remove(clearId);
      await ModelsPage.open(box.id); // (the box shown again, for what follows)
      await sleep(400);
      // Its real size
      document.getElementById("sizeCm").value = "12"; document.getElementById("sizeSet").click(); await sleep(300);
      out.realSize = document.getElementById("realSize").textContent;
      // Hands: a pinch moved across turns it; two pinches spread zoom in; an open hand does nothing
      const view = ModelsPage.view;
      const hand = (key, x, pinch) => { const p = Array.from({ length: 21 }, () => ({ x, y: 0.5, z: 0 })); p[0] = { x, y: 0.7, z: 0 }; p[4] = { x: x - (pinch ? 0.01 : 0.1), y: 0.5, z: 0 }; p[8] = { x: x + (pinch ? 0.01 : 0.1), y: 0.5, z: 0 }; return { handedness: key, imageLandmarks: p }; };
      const az = () => { const o = view.camera.position.clone().sub(view.controls.target); return Math.atan2(o.x, o.z); };
      let a0 = az(); for (let i = 0; i <= 10; i++) view.hands([hand("Right", 0.4 + i * 0.02, true)]); out.turned = az() - a0; view.hands([]);
      const r0 = view.camera.position.distanceTo(view.controls.target);
      for (let i = 0; i <= 10; i++) view.hands([hand("Left", 0.4 - i * 0.01, true), hand("Right", 0.6 + i * 0.01, true)]);
      out.zoom = view.camera.position.distanceTo(view.controls.target) / r0; view.hands([]);
      a0 = az(); for (let i = 0; i <= 10; i++) view.hands([hand("Right", 0.4 + i * 0.02, false)]); out.openHand = az() - a0;
      // Renamed, then the tetrahedron deleted (asked on the button: a second press)
      const tetra = (await ModelLibrary.list()).find((m) => m.name === "tetra");
      let el = document.querySelector('.model[data-id="' + tetra.id + '"]');
      el.querySelector(".acts button").click();
      const input = el.querySelector(".name input"); input.value = "Tetrahedron"; input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); await sleep(300);
      out.renamed = (await ModelLibrary.get(tetra.id)).name;
      el = document.querySelector('.model[data-id="' + tetra.id + '"]');
      el.querySelectorAll(".acts button")[1].click(); await sleep(100); out.afterOnePress = !!(await ModelLibrary.get(tetra.id));
      el.querySelectorAll(".acts button")[1].click(); await sleep(300); out.deleted = !(await ModelLibrary.get(tetra.id));
      // Saved in every format, through the app's own saving (its folder dialog answered by the checks)
      await ModelsPage.open(box.id); await sleep(200);
      document.getElementById("exportBtn").click(); await sleep(100);
      out.formats = [...document.querySelectorAll("#exportGrid input")].map((i) => i.value + (i.disabled ? "(off)" : ""));
      for (const i of document.querySelectorAll("#exportGrid input")) i.checked = !i.disabled;
      document.getElementById("exportGo").click();
      for (let t = 0; t < 100 && !document.querySelectorAll("#exportResults li").length; t++) await sleep(100);
      out.saved = [...document.querySelectorAll("#exportResults li")].map((li) => li.className + " " + li.querySelector(".name").textContent.split(" · ")[0]);
      const pts2 = (await ModelLibrary.list()).find((m) => m.name === "points");
      await ModelsPage.open(pts2.id); await sleep(200);
      out.pointFormats = [...document.querySelectorAll("#exportGrid input")].map((i) => i.value + (i.disabled ? "(off)" : ""));
      out.boxId = box.id;
      return out;
    })()`);
    const named = (n) => r.models.find((m) => m.name === n) || {};
    check("3D models: a textured OBJ with its MTL and picture opened (12 triangles, textured, its picture made)", named("box").info && named("box").info.triangles === 12 && named("box").info.textured && named("box").thumb, JSON.stringify(named("box")));
    check("...a coloured PLY point cloud, an STL and a zipped OBJ (its folder and picture found) too", named("points").info && named("points").info.points === 500 && named("tetra").info && named("tetra").info.triangles === 4 && named("scan").info && named("scan").info.textured, JSON.stringify(r.models));
    check("...a GLB opened as it is (the same model back)", r.glbAgain && r.glbAgain.triangles === 12 && r.glbAgain.textured, JSON.stringify(r.glbAgain));
    check("...shown (drawn over the background), its real size set (12 cm)", r.drawn > 200 && /12\.0 × 12\.0 × 12\.0 cm/.test(r.realSize), `${r.drawn} px, ${r.realSize}`);
    check("...its material solid though its MTL said Tr 1.000000 (as OpenMVS writes it); and one saved see-through before then " +
      "shown too (drawn over the background), kept solid with its picture made again", r.boxSolid && r.clearDrawn > 200 && r.clearThumb && r.clearKept,
      `solid ${r.boxSolid}, ${r.clearDrawn} px, picture ${r.clearThumb}, kept ${r.clearKept}`);
    check("...turned by a pinch moved across, zoomed by two pinches spread apart, not moved by an open hand", Math.abs(r.turned) > 0.5 && r.zoom < 0.7 && Math.abs(r.openHand) < 1e-6, JSON.stringify({ turned: r.turned, zoom: r.zoom, open: r.openHand }));
    check("...renamed, and deleted only at the second press", r.renamed === "Tetrahedron" && r.afterOnePress && r.deleted, JSON.stringify(r));
    check("...a mesh's formats all offered; a point cloud's without STL and USDZ", r.formats.join(",") === "glb,gltf,obj,ply,stl,usdz" && r.pointFormats.join(",") === "glb,gltf,obj,ply,stl(off),usdz(off)", `${r.formats} / ${r.pointFormats}`);
    // Each saved file read back here
    const file = (name) => path.join(outDir, name);
    const has = (name) => fs.existsSync(file(name));
    const savedOk = ["box.glb", "box.gltf", "box.obj", "box.mtl", "box-texture1.jpg", "box.ply", "box.stl", "box.usdz"].every(has) && r.saved.every((s) => s.startsWith("ok"));
    check("...saved in every format at once: GLB, glTF, OBJ + MTL + its picture, PLY, STL, USDZ", savedOk, r.saved.join(" | "));
    if (savedOk) {
      const glb = fs.readFileSync(file("box.glb"));
      const gltf = JSON.parse(fs.readFileSync(file("box.gltf"), "utf8"));
      const objText = fs.readFileSync(file("box.obj"), "utf8"), mtlText = fs.readFileSync(file("box.mtl"), "utf8");
      const ply = fs.readFileSync(file("box.ply"));
      const plyHead = ply.subarray(0, 400).toString("latin1");
      const stl = fs.readFileSync(file("box.stl"));
      const usdz = fs.readFileSync(file("box.usdz"));
      check("...the GLB is glTF 2.0 binary; the glTF text names a mesh, its picture inside", glb.toString("latin1", 0, 4) === "glTF" && glb.readUInt32LE(4) === 2 && gltf.asset.version === "2.0" && gltf.meshes.length >= 1 && (gltf.images || []).some((i) => /^data:image\//.test(i.uri || "")));
      check("...the OBJ names its MTL, has 12 faces with UVs; the MTL names the picture saved beside it", /^mtllib box\.mtl$/m.test(objText) && (objText.match(/^f \d+\/\d+/gm) || []).length === 12 && /^map_Kd box-texture1\.jpg$/m.test(mtlText));
      check("...the PLY is binary with 36 coloured points and 12 faces; the STL's 12 triangles; the USDZ a zip with its USD and picture",
        /format binary_little_endian 1\.0/.test(plyHead) && /element vertex 36\n/.test(plyHead) && /property uchar red/.test(plyHead) && /element face 12\n/.test(plyHead) &&
        stl.length === 84 + 12 * 50 && stl.readUInt32LE(80) === 12 &&
        usdz.toString("latin1", 0, 2) === "PK" && usdz.includes(Buffer.from("model.usda")) && usdz.includes(Buffer.from("textures/")));
    }

    // A depth scan (model-scan.js): an OAK camera's depth and colour pictures, made up here (a 10 x 8 x 6 cm box with a
    // 3 x 4 x 3 cm one on it, on a checked table, filmed going round it 10° at a time, 1.5 mm of noise, 576 x 324 as the
    // app asks an OAK camera for), fused into a model at its real size
    const sc = await mjs(`(async () => {
      const W = 576, H = 324, FX = 419, CX = 288, CY = 162;
      const BOXES = [{ lo: [-0.05, 0, -0.03], hi: [0.05, 0.08, 0.03] }, { lo: [0.01, 0.08, -0.005], hi: [0.04, 0.12, 0.025] }];
      let seed = 12345;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
      const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const g = cv.getContext("2d");
      const frames = [];
      for (let k = 0; k < 36; k++) {
        const a = (2 * Math.PI * k) / 36, eye = [0.45 * Math.sin(a), 0.3 + 0.08 * Math.sin(2 * a), 0.45 * Math.cos(a)];
        const f = norm(sub([0, 0.05, 0], eye)), r = norm(cross(f, [0, 1, 0])), d = cross(f, r);
        const depth = new Uint16Array(W * H), img = g.createImageData(W, H);
        for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
          const x = (u - CX) / FX, y = (v - CY) / FX;
          const dir = norm([r[0] * x + d[0] * y + f[0], r[1] * x + d[1] * y + f[1], r[2] * x + d[2] * y + f[2]]);
          let best = Infinity, colour = null;
          if (dir[1] < -1e-9) {
            const t = -eye[1] / dir[1], p = [eye[0] + t * dir[0], 0, eye[2] + t * dir[2]];
            if (Math.abs(p[0]) < 1.5 && Math.abs(p[2]) < 1.5) { best = t; const c = (Math.floor(p[0] / 0.04) + Math.floor(p[2] / 0.04)) & 1 ? 150 : 95; colour = [c, c, c - 10]; }
          }
          for (const B of BOXES) {
            let t0 = 0, t1 = Infinity, axis = -1, sign = 0;
            for (let q = 0; q < 3; q++) {
              if (Math.abs(dir[q]) < 1e-12) { if (eye[q] < B.lo[q] || eye[q] > B.hi[q]) t0 = Infinity; continue; }
              let ta = (B.lo[q] - eye[q]) / dir[q], tb = (B.hi[q] - eye[q]) / dir[q];
              const sg = ta < tb ? -1 : 1;
              if (ta > tb) [ta, tb] = [tb, ta];
              if (ta > t0) { t0 = ta; axis = q; sign = sg; }
              t1 = Math.min(t1, tb);
            }
            if (t0 < t1 && t0 > 0 && t0 < best) {
              best = t0;
              const p = [eye[0] + t0 * dir[0], eye[1] + t0 * dir[1], eye[2] + t0 * dir[2]], stripe = Math.floor((p[0] + p[1] + p[2]) / 0.01) & 1 ? 1 : 0.8;
              colour = (axis === 0 ? (sign > 0 ? [220, 40, 40] : [40, 200, 60]) : axis === 2 ? (sign > 0 ? [40, 70, 230] : [230, 210, 40]) : [235, 235, 235]).map((c) => c * stripe);
            }
          }
          const i = v * W + u;
          if (best < Infinity) {
            const z = best * dot(dir, f);
            depth[i] = Math.round((z + 0.0015 * gauss() * (z / 0.5) ** 2) * 1000);
            img.data.set([...colour, 255], 4 * i);
          }
        }
        g.putImageData(img, 0, 0);
        frames.push({ w: W, h: H, fx: FX, fy: FX, cx: CX, cy: CY, depth, colour: await new Promise((res) => cv.toBlob(res, "image/jpeg", 0.9)) });
      }
      const t0 = performance.now();
      const r = await ModelScan.fuse(frames, { mode: "moves" });
      const object = await ModelView.load(r.glb);
      const info = ModelImport.describe(object);
      // its sides' colours (sRGB): the red side's, the green one's, the top's
      const side = (n) => { const c = [0, 0, 0]; let k = 0; object.traverse((o) => { const gg = o.geometry; if (!gg || !gg.attributes.color) return; const N = gg.attributes.normal, C = gg.attributes.color; for (let i = 0; i < N.count; i++) if (N.getX(i) * n[0] + N.getY(i) * n[1] + N.getZ(i) * n[2] > 0.9) { c[0] += C.getX(i); c[1] += C.getY(i); c[2] += C.getZ(i); k++; } }); return c.map((v) => Math.round(255 * Math.pow(v / k, 1 / 2.2))); };
      const colours = { right: side([1, 0, 0]), left: side([-1, 0, 0]), top: side([0, 1, 0]) };
      ModelView.release(object);
      return { size: info.size, triangles: info.triangles, mpu: r.metresPerUnit, used: r.used, lost: r.lost, note: r.note, source: r.source, colours, seconds: (performance.now() - t0) / 1000 };
    })()`);
    const near = (a, b, mm) => Math.abs(a - b) * 1000 <= mm;
    check("3D models' depth scan: 36 made-up OAK depth pictures going round a box on a table all followed, fused into a model at its real size (10 x 11.5 x 6 cm, within 3 mm; the table left out)",
      sc.used === 36 && sc.mpu === 1 && sc.source === "depth-scan" && sc.size && near(sc.size[0], 0.1, 3) && near(sc.size[1], 0.1154, 3) && near(sc.size[2], 0.06, 3) && sc.triangles > 10000, JSON.stringify(sc));
    check("...its sides coloured from the colour pictures (red, green, white where the box is)", sc.colours.right[0] > 150 && sc.colours.right[1] < 100 && sc.colours.left[1] > 150 && sc.colours.left[0] < 100 && Math.min(...sc.colours.top) > 180, JSON.stringify(sc.colours));

    // A phone's own scan (the user, 2026-12-02: "Build on the phone itself" / "in the browser itself"): the same box
    // filmed as the Android app's ARCore writes it (ArScanActivity.java: each picture's depth, colour and where the phone
    // was), half its pictures' depth spoilt (thin: only the phone's own place can put them) -> read back, kept with
    // their places, fused at its real size; and WebXR's depth picture turned the way its view is, with its camera's numbers
    const ps = await mjs(`(async () => {
      const W = 288, H = 162, FX = 209.5, CX = 144, CY = 81;
      const BOX = { lo: [-0.05, 0, -0.03], hi: [0.05, 0.08, 0.03] };
      const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const g = cv.getContext("2d");
      // (upright: the phone held upright, its depth pictures the camera chip's way, a quarter turn from level; empties:
      // that many first pictures with no depth yet, as ARCore's are before the phone has moved)
      const makeFile = async (upright = false, empties = 0) => {
      const parts = [];
      for (let n = 0; n < 36 + empties; n++) {
        const k = Math.max(0, n - empties), empty = n < empties;
        const a = (2 * Math.PI * k) / 36, eye = [0.4 * Math.sin(a), 0.28, 0.4 * Math.cos(a)];
        const f = norm(sub([0, 0.04, 0], eye)), r0 = norm(cross(f, [0, 1, 0])), d0 = cross(f, r0);
        const r = upright ? d0 : r0, d = upright ? r0.map((v) => -v) : d0;
        const depth = new Uint16Array(W * H), img = g.createImageData(W, H);
        for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
          const x = (u - CX) / FX, y = (v - CY) / FX, dir = norm([r[0] * x + d[0] * y + f[0], r[1] * x + d[1] * y + f[1], r[2] * x + d[2] * y + f[2]]);
          let best = Infinity, c = 0;
          if (dir[1] < -1e-9) { const t = -eye[1] / dir[1], p = [eye[0] + t * dir[0], 0, eye[2] + t * dir[2]]; if (Math.abs(p[0]) < 1 && Math.abs(p[2]) < 1) { best = t; c = (Math.floor(p[0] / 0.04) + Math.floor(p[2] / 0.04)) & 1 ? 150 : 90; } }
          let t0 = 0, t1 = Infinity;
          for (let q = 0; q < 3; q++) { if (Math.abs(dir[q]) < 1e-12) continue; let ta = (BOX.lo[q] - eye[q]) / dir[q], tb = (BOX.hi[q] - eye[q]) / dir[q]; if (ta > tb) [ta, tb] = [tb, ta]; t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); }
          if (t0 < t1 && t0 > 0 && t0 < best) { best = t0; c = 220; }
          const i = v * W + u;
          // (half the pictures' depth spoilt: two thirds of it gone)
          if (best < Infinity && !empty && !(k % 2 && i % 3)) depth[i] = Math.round(best * dot(dir, f) * 1000);
          if (best < Infinity) img.data.set([c, c, c, 255], 4 * i);
        }
        g.putImageData(img, 0, 0);
        const jpeg = new Uint8Array(await (await new Promise((res) => cv.toBlob(res, "image/jpeg", 0.9))).arrayBuffer());
        const R = [r[0], d[0], f[0], r[1], d[1], f[1], r[2], d[2], f[2]]; // (the camera's axes in the world, by rows)
        const head = new TextEncoder().encode(JSON.stringify({ w: W, h: H, fx: FX, fy: FX, cx: CX, cy: CY, colourW: W, colourH: H, u: 1000 + n * 200, pose: { R, t: eye }, depthBytes: depth.byteLength, colourBytes: jpeg.length }));
        const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length, true);
        parts.push(len, head, new Uint8Array(depth.buffer), jpeg);
      }
      const file = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { file.set(p, at); at += p.length; }
      return file;
      };
      // a phone held upright, its first 3 depth pictures empty: started from the first with the object in it, the
      // table found by the phone's own up (2026-12-04: "No object was found in the middle of the first picture")
      ModelCapture.clear();
      const upFrames = ModelCapture.readDepthScan(await makeFile(true, 3));
      const ru = await ModelScan.fuse(upFrames, { mode: "moves" });
      const ou = await ModelView.load(ru.glb), iu = ModelImport.describe(ou);
      ModelView.release(ou);
      const upright = { read: upFrames.length, used: ru.used, lost: ru.lost, size: iu.size, note: ru.note };
      const file = await makeFile();
      ModelCapture.clear();
      const frames = ModelCapture.readDepthScan(file);
      await ModelCapture.fromDepthScan(frames, {});
      const kept = ModelCapture.depthFrames();
      const r = await ModelScan.fuse(kept, { mode: "moves" });
      const o = await ModelView.load(r.glb), info = ModelImport.describe(o);
      ModelView.release(o);
      const out = { read: frames.length, kept: kept.length, posed: kept.filter((x) => x.pose).length, shots: ModelCapture.shots().length, used: r.used, lost: r.lost, mpu: r.metresPerUnit, size: info.size, upright };
      ModelCapture.clear();
      // WebXR's depth (a phone held upright: its depth picture across the view), turned the way the view is
      const dw = 160, dh = 90, raw = new Uint16Array(dw * dh);
      for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) raw[y * dw + x] = 1000 + x;
      const M = new Float32Array(16); M[4] = 1; M[1] = -1; M[13] = 1; M[10] = 1; M[15] = 1; // (u = ny, v = 1 - nx)
      const P = new Float32Array(16); P[0] = 1.5; P[5] = 0.84;
      const T = new Float32Array(16); T[0] = 1; T[5] = 1; T[10] = 1; T[15] = 1; T[12] = 0.1; T[13] = 1.2; T[14] = -0.3;
      const wf = ModelAR._depthFrame({ width: dw, height: dh, data: raw.buffer, rawValueToMeters: 0.001, dataFormat: "luminance-alpha", normDepthBufferFromNormView: { matrix: M } },
        { projectionMatrix: P, transform: { matrix: T } });
      out.webxr = { w: wf.w, h: wf.h, fx: wf.fx, fy: wf.fy, cx: wf.cx, cy: wf.cy, at: [wf.depth[0], wf.depth[50 * wf.w + 10], wf.depth[159 * wf.w + 89]], R: wf.pose.R, t: wf.pose.t };
      return out;
    })()`);
    check("...a phone's own scan (as the Android app's ARCore writes it), half its pictures' depth too thin to place them: read back with each one's place, all 36 kept and fused at its real size (10 x 8 x 6 cm, within 4 mm; less the table's few mm, as above)",
      ps.read === 36 && ps.kept === 36 && ps.posed === 36 && ps.used === 36 && ps.lost === 0 && ps.mpu === 1 && near(ps.size[0], 0.1, 4) && near(ps.size[1], 0.0755, 4) && near(ps.size[2], 0.06, 4), JSON.stringify(ps));
    check("...the same with the phone held upright (its depth pictures a quarter turn from level) and its first 3 depth pictures empty: started from the 4th, the table found by the phone's own up, the same size",
      ps.upright.read === 39 && ps.upright.used === 36 && ps.upright.lost === 0 && !/No table/.test(ps.upright.note) && near(ps.upright.size[0], 0.1, 4) && near(ps.upright.size[1], 0.0755, 4) && near(ps.upright.size[2], 0.06, 4), JSON.stringify(ps.upright));
    // ...and built from its colour pictures, where there's WebGPU (the user, 2026-12-10: the depth scan "keeps coming out
    // flat and unrecognizable"): a small board (3.8 cm square, 5 mm thick) with a lens (1.5 cm across, 2.7 cm high) on a
    // wooden table, 100 pictures 1280 x 720 going round it 1.5 times, its depth only the table's (as ARCore's smoothed depth
    // has a small object flat on it), the phone's places drifting as tracking does (0.02 degrees and 0.1 mm a picture,
    // and a little jitter) -> matched (each picture with those taken just before and after it), at its real size: the
    // lens standing up out of a flat board
    const as = await mjs(`(async () => {
      if (!window.ModelMvs || ModelMvs.ready()) return { skipped: window.ModelMvs ? ModelMvs.ready() : "no ModelMvs" };
      const T = THREE, W = 1280, H = 720, FOV = 60, N = 100, DW = 160, DH = 90;
      let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
      const noiseTex = (base, n, size, light) => { const c = document.createElement("canvas"); c.width = c.height = 512; const g = c.getContext("2d"); g.fillStyle = base; g.fillRect(0, 0, 512, 512);
        for (let k = 0; k < n; k++) { g.fillStyle = "hsl(" + Math.floor(rnd() * 360) + ", 40%, " + (light[0] + Math.floor(rnd() * light[1])) + "%)"; g.beginPath(); g.arc(rnd() * 512, rnd() * 512, 1 + rnd() * size, 0, 7); g.fill(); }
        const t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding; t.anisotropy = 16; return t; };
      const wc = document.createElement("canvas"); wc.width = wc.height = 512; const wg = wc.getContext("2d");
      for (let y = 0; y < 512; y++) { wg.fillStyle = "hsl(28, 45%, " + (30 + 10 * Math.sin(y * 0.15 + Math.sin(y * 0.02) * 4) + 6 * rnd()) + "%)"; wg.fillRect(0, y, 512, 1); }
      const wt = new T.CanvasTexture(wc); wt.encoding = T.sRGBEncoding; wt.wrapS = wt.wrapT = T.RepeatWrapping; wt.repeat.set(3, 3);
      const scene = new T.Scene(); scene.background = new T.Color(0x9aa3ad);
      const table = new T.Mesh(new T.PlaneGeometry(1.2, 1.2), new T.MeshBasicMaterial({ map: wt })); table.rotation.x = -Math.PI / 2; scene.add(table);
      const side = new T.MeshBasicMaterial({ color: 0x223322 });
      const board = new T.Mesh(new T.BoxGeometry(0.038, 0.005, 0.038), [side, side, new T.MeshBasicMaterial({ map: noiseTex("#1a2a20", 1800, 3, [20, 60]) }), side, side, side]); board.position.y = 0.0025; scene.add(board);
      const lens = new T.Mesh(new T.CylinderGeometry(0.0075, 0.0075, 0.022, 64), new T.MeshBasicMaterial({ map: noiseTex("#303030", 1500, 2, [15, 70]) })); lens.position.y = 0.016; scene.add(lens);
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(1); renderer.setSize(W, H); renderer.outputEncoding = T.sRGBEncoding;
      const camera = new T.PerspectiveCamera(FOV, W / H, 0.01, 10);
      const fd = (H / 2 / Math.tan((FOV * Math.PI) / 360)) * DW / W;
      const parts = [], dw = [0, 0, 0], dt = [0, 0, 0];
      for (let n = 0; n < N; n++) {
        const a = (n / N) * Math.PI * 3, eye = [0.3 * Math.sin(a), 0.17 + 0.1 * (n / N), 0.3 * Math.cos(a)];
        camera.position.set(...eye); camera.lookAt(0.01 * Math.sin(n), 0.01, 0.01 * Math.cos(n)); camera.updateMatrixWorld(true);
        renderer.render(scene, camera);
        const jpeg = new Uint8Array(await (await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.9))).arrayBuffer());
        const e = camera.matrixWorld.elements, r = [e[0], e[1], e[2]], d = [-e[4], -e[5], -e[6]], f = [-e[8], -e[9], -e[10]];
        const depth = new Uint16Array(DW * DH);
        for (let v = 0; v < DH; v++) for (let u = 0; u < DW; u++) {
          const x = (u + 0.5 - DW / 2) / fd, y = (v + 0.5 - DH / 2) / fd, dir = [0, 1, 2].map((q) => r[q] * x + d[q] * y + f[q]);
          if (dir[1] < -1e-9) depth[v * DW + u] = Math.round((-eye[1] / dir[1]) * 1000 + 2 * gauss());
        }
        for (let q = 0; q < 3; q++) { dw[q] += ((0.02 * Math.PI) / 180) * gauss() / 1.7; dt[q] += 0.0001 * gauss() / 1.7; }
        const w = dw.map((x) => x + 0.0003 * gauss()), th = Math.hypot(...w) || 1e-12, kx = w.map((x) => x / th);
        const K = [0, -kx[2], kx[1], kx[2], 0, -kx[0], -kx[1], kx[0], 0], sn = Math.sin(th), c1 = 1 - Math.cos(th);
        const Rn = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (i % 4 === 0 ? 1 : 0) + sn * K[i] + c1 * [0, 1, 2].reduce((s, j) => s + K[3 * Math.floor(i / 3) + j] * K[3 * j + (i % 3)], 0));
        const R0 = [r[0], d[0], f[0], r[1], d[1], f[1], r[2], d[2], f[2]];
        const R = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => [0, 1, 2].reduce((s, j) => s + Rn[3 * Math.floor(i / 3) + j] * R0[3 * j + (i % 3)], 0));
        const t = eye.map((x, q) => x + dt[q] + 0.0003 * gauss());
        const head = new TextEncoder().encode(JSON.stringify({ w: DW, h: DH, fx: fd, fy: fd, cx: DW / 2, cy: DH / 2, colourW: W, colourH: H, u: 1000 + n * 200, pose: { R, t }, depthBytes: depth.byteLength, colourBytes: jpeg.length }));
        const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length, true);
        parts.push(len, head, new Uint8Array(depth.buffer), jpeg);
      }
      renderer.dispose();
      const file = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { file.set(p, at); at += p.length; }
      ModelCapture.clear();
      await ModelCapture.fromDepthScan(ModelCapture.readDepthScan(file), {});
      const r = await ModelBuild.build("scan", [], { mode: "moves" });
      ModelCapture.clear();
      const o = await ModelView.load(r.glb); o.updateMatrixWorld(true);
      const b = ModelView.box(o), m = r.metresPerUnit, size = b.getSize(new T.Vector3()).toArray().map((x) => x * m);
      // (the highest point within 5 mm of the middle: the lens's top; and over the board, 12 to 17 mm out along its sides)
      const c = b.getCenter(new T.Vector3()), v = new T.Vector3(); let lensTop = 0, boardTop = 0;
      o.traverse((mm) => { const pos = mm.isMesh && mm.geometry.getAttribute("position"); if (!pos) return;
        for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(mm.matrixWorld); const dx = (v.x - c.x) * m, dz = (v.z - c.z) * m, y = (v.y - b.min.y) * m, rr = Math.hypot(dx, dz);
          if (rr < 0.005) lensTop = Math.max(lensTop, y); if (Math.max(Math.abs(dx), Math.abs(dz)) > 0.012 && Math.max(Math.abs(dx), Math.abs(dz)) < 0.017) boardTop = Math.max(boardTop, y); } });
      ModelView.release(o);
      return { source: r.source, sized: !!m, size: size.map((x) => +(x * 1000).toFixed(1)), lensTop: +(lensTop * 1000).toFixed(1), boardTop: +(boardTop * 1000).toFixed(1), note: r.note };
    })()`, 900000);
    check("...and built from its colour pictures (WebGPU), its depth only the table's and its places drifting as a phone's tracking does: a 3.8 cm board with a 2.7 cm lens on it comes out at its real size, not flat: the lens's top 2.7 cm up (within 5 mm), the board under 9 mm high round it, 3.8 cm across (within 8 mm)",
      as.skipped !== undefined || (as.sized && near(as.lensTop / 1000, 0.027, 5) && as.boardTop < 9 && near(as.size[0] / 1000, 0.038, 8) && near(as.size[2] / 1000, 0.038, 8)), JSON.stringify(as));
    // Seeing a model in AR (model-ar.js): the Android app's pack of it (plain meshes in metres: the box, set 12 cm
    // across, stood on the floor), and AR offered only where there is some (not in the computer app)
    const ar = await mjs(`(async () => {
      const box = (await ModelLibrary.list()).find((m) => m.name === "box");
      const glb = await ModelLibrary.glb(box.id);
      const p = await ModelAR.pack(glb, 1.2); // (its longest side 0.1 units: 12 cm)
      const b = p.bytes, n = new DataView(b.buffer, b.byteOffset).getUint32(4, true);
      const head = JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + n)));
      const m0 = head.meshes[0];
      const pos = new Float32Array(b.slice(8 + n + m0.positions.at, 8 + n + m0.positions.at + m0.positions.bytes).buffer);
      let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], pos[i + a]); hi[a] = Math.max(hi[a], pos[i + a]); }
      const guess = await ModelAR.pack(glb, null);
      // (and back: a pack made a GLB again, as an iPhone's Object Capture model is)
      const ob = await ModelView.load(await ModelAR.fromPack(p.bytes)), bi = ModelImport.describe(ob);
      ModelView.release(ob);
      return { magic: String.fromCharCode(...b.subarray(0, 4)), meshes: head.meshes.length, triangles: m0.triangles, textured: !!m0.texture, uvs: !!m0.uvs, size: head.size.map((v) => +v.toFixed(4)), bottom: +lo[1].toFixed(5),
        guessed: [head.guessed, guess.guessed], guessedSize: Math.max(...guess.size), kind: await ModelAR.kind(), button: document.getElementById("arBtn").hidden,
        back: { size: bi.size, textured: bi.textured, triangles: bi.triangles } };
    })()`);
    check("...seen in AR: its pack for the Android app's AR view (its meshes in metres: the box 12 cm across, on the floor, its picture with it; 30 cm across when its real size isn't set), a pack made a GLB again (as Object Capture's come); no AR offered on a computer",
      ar.magic === "HTPK" && ar.meshes >= 1 && ar.triangles === 12 && ar.textured && ar.uvs && ar.size.every((v) => Math.abs(v - 0.12) < 1e-3) && Math.abs(ar.bottom) < 1e-6 &&
        ar.guessed[0] === false && ar.guessed[1] === true && Math.abs(ar.guessedSize - 0.3) < 1e-3 && ar.kind === null && ar.button === true &&
        ar.back.textured && ar.back.triangles === 12 && ar.back.size.every((v) => Math.abs(v - 0.12) < 1e-3), JSON.stringify(ar));
    // ...and a model coloured at its corners (as a depth scan and a browser build are), its colours as floats and as a
    // glTF file's bytes (three.js 0.128 has no getComponent, and its getX gives bytes as 0-255): the pack's (sRGB) and PLY's
    const vc = await mjs(`(async () => {
      const T = THREE, out = {};
      for (const kind of ["float", "bytes"]) {
        const g = new T.BufferGeometry();
        g.setAttribute("position", new T.Float32BufferAttribute([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0], 3));
        g.setAttribute("color", kind === "float" ? new T.Float32BufferAttribute([128 / 255, 0, 1, 0, 1, 0, 0, 0, 1], 3)
          : new T.BufferAttribute(new Uint8Array([128, 0, 255, 0, 255, 0, 0, 0, 255]), 3, true));
        const glb = await ModelImport.toGlb(new T.Mesh(g, new T.MeshStandardMaterial({ vertexColors: true })));
        g.dispose();
        try {
          const b = (await ModelAR.pack(glb, 1)).bytes, n = new DataView(b.buffer, b.byteOffset).getUint32(4, true);
          const m0 = JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + n))).meshes[0];
          const ply = (await ModelExport.files(glb, ["ply"], "corners"))[0].data;
          const start = new TextDecoder().decode(ply.subarray(0, 600)).indexOf("end_header\\n") + 11;
          const plyColours = [];
          for (let v = 0; v < 3; v++) plyColours.push(...ply.subarray(start + v * 27 + 24, start + v * 27 + 27));
          out[kind] = { pack: m0.colours ? Array.from(b.subarray(8 + n + m0.colours.at, 8 + n + m0.colours.at + 12)) : null, ply: plyColours };
        } catch (e) {
          out[kind] = { error: e.message || String(e) };
        }
      }
      return out;
    })()`);
    const packWant = JSON.stringify([188, 0, 255, 255, 0, 255, 0, 255, 0, 0, 255, 255]), plyWant = JSON.stringify([128, 0, 255, 0, 255, 0, 0, 0, 255]);
    check("...a model coloured at its corners (as depth scans and browser builds are): its pack for AR has its colours (sRGB: 50% red shown as 188), as PLY has (128), from float colours and from a glTF's bytes alike",
      ["float", "bytes"].every((k) => vc[k] && JSON.stringify(vc[k].pack) === packWant && JSON.stringify(vc[k].ply) === plyWant), JSON.stringify(vc));
    check("...WebXR's depth picture (across an upright phone's view) turned the way the view is, its camera's numbers from the view (67.5 / 67.2, its middle 45 / 80) and where the phone was (y down, z ahead)",
      ps.webxr.w === 90 && ps.webxr.h === 160 && ps.webxr.fx === 67.5 && Math.abs(ps.webxr.fy - 67.2) < 1e-4 && ps.webxr.cx === 45 && ps.webxr.cy === 80 &&
        JSON.stringify(ps.webxr.at) === JSON.stringify([1000, 1050, 1159]) && JSON.stringify(ps.webxr.R) === JSON.stringify([1, 0, 0, 0, -1, 0, 0, 0, -1]) && Math.abs(ps.webxr.t[1] - 1.2) < 1e-6, JSON.stringify(ps.webxr));

    // A built model's table left out (model-build.js cutBase): a 10 x 8 x 6 cm box on a 40 cm board, the whole tilted
    // (as COLMAP's upright can be: 10° and 5°) -> the box alone, stood level on its bottom, its real size kept
    const cb = await mjs(`(async () => {
      const T = THREE, g = new T.Group();
      const board = new T.Mesh(new T.PlaneGeometry(0.4, 0.4, 40, 40), new T.MeshStandardMaterial());
      board.rotation.x = -Math.PI / 2;
      const box = new T.Mesh(new T.BoxGeometry(0.1, 0.08, 0.06, 10, 8, 6), new T.MeshStandardMaterial());
      box.position.y = 0.04;
      g.add(board, box);
      g.rotation.set(0.17, 0, 0.09);
      const glb = await ModelImport.toGlb(g);
      const cut = await ModelBuild.cutBase(glb, 1);
      if (!cut) return { cut: false };
      const o = await ModelView.load(cut);
      const b = ModelView.box(o), info = ModelImport.describe(o);
      ModelView.release(o);
      return { cut: true, size: b.getSize(new T.Vector3()).toArray(), bottom: b.min.y, triangles: info.triangles, describeSize: info.size };
    })()`);
    check("...a built model's table left out: a box on a board, tilted 10° and 5°, comes back alone and stood level (10 x 7.6 x 6 cm, within 3 mm: the 4 mm above the table cut too), its bottom at 0",
      cb.cut && near(cb.size[0], 0.1, 3) && near(cb.size[1], 0.076, 3) && near(cb.size[2], 0.06, 3) && Math.abs(cb.bottom) < 1e-4 && near(cb.describeSize[1], cb.size[1], 0.5), JSON.stringify(cb));
    // ...and what the table's edge reached left out too (the user's board on the marker mat on a bed, 2026-12-06: a fold
    // of the bed 15 cm away came with it): the same box, a 38 cm long fold 5 cm high along the board's edge (more surface
    // than the box) and a crumb by a far corner -> the box alone
    const cs = await mjs(`(async () => {
      const T = THREE, g = new T.Group();
      const board = new T.Mesh(new T.PlaneGeometry(0.4, 0.4, 40, 40), new T.MeshStandardMaterial());
      board.rotation.x = -Math.PI / 2;
      const box = new T.Mesh(new T.BoxGeometry(0.1, 0.08, 0.06, 10, 8, 6), new T.MeshStandardMaterial());
      box.position.y = 0.04;
      const fold = new T.Mesh(new T.BoxGeometry(0.02, 0.05, 0.38, 2, 5, 38), new T.MeshStandardMaterial());
      fold.position.set(0.18, 0.025, 0);
      const crumb = new T.Mesh(new T.BoxGeometry(0.01, 0.012, 0.01), new T.MeshStandardMaterial());
      crumb.position.set(-0.17, 0.006, -0.17);
      g.add(board, box, fold, crumb);
      g.rotation.set(0.17, 0, 0.09);
      const cut = await ModelBuild.cutBase(await ModelImport.toGlb(g), 1);
      if (!cut) return { cut: false };
      const o = await ModelView.load(cut);
      const b = ModelView.box(o);
      ModelView.release(o);
      return { cut: true, size: b.getSize(new T.Vector3()).toArray(), bottom: b.min.y };
    })()`);
    check("...and what the table's edge reached left out too: the box with a long fold along the board's edge (more surface than the box) and a crumb by a corner comes back as the box alone (10 x 7.6 x 6 cm, within 3 mm)",
      cs.cut && near(cs.size[0], 0.1, 3) && near(cs.size[1], 0.076, 3) && near(cs.size[2], 0.06, 3) && Math.abs(cs.bottom) < 1e-4, JSON.stringify(cs));

    // Built on the printed marker mat (model-mat.js: any device, no graphics card): an 8 x 6 x 5 cm box on the mat,
    // filmed from 40 places round it (1280 x 720, 50° high: a focal length of 772 px, not told) -> its cameras from the
    // markers, its shape carved where the paper shows, at its real size; and the mat itself, a PDF to print
    const mt = await mjs(`(async () => {
      const T = THREE, W = 1280, H = 720, FOV = 50, VIEWS = 40;
      const L = ModelMat.layout(), dict = new AR.Dictionary("ARUCO_MIP_36h12"), PX = 10;
      const mc = document.createElement("canvas"); mc.width = mc.height = L.mat * PX;
      const g = mc.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, mc.width, mc.height);
      for (const m of L.markers) {
        const c = (L.marker / 8) * PX, code = dict.codeList[m.id];
        g.fillStyle = "#000"; g.fillRect(m.x * PX, m.y * PX, L.marker * PX, L.marker * PX);
        g.fillStyle = "#fff";
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (code[y * 6 + x] === "1") g.fillRect(m.x * PX + (x + 1) * c, m.y * PX + (y + 1) * c, c, c);
      }
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1); renderer.setSize(W, H); renderer.outputEncoding = T.sRGBEncoding;
      const scene = new T.Scene(); scene.background = new T.Color(0x6a7d8c);
      const tex = new T.CanvasTexture(mc); tex.anisotropy = 16; tex.encoding = T.sRGBEncoding;
      const mat = new T.Mesh(new T.PlaneGeometry(L.mat / 1000, L.mat / 1000), new T.MeshBasicMaterial({ map: tex })); mat.rotation.x = -Math.PI / 2; scene.add(mat);
      const table = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ color: 0x8a6a4a })); table.rotation.x = -Math.PI / 2; table.position.y = -0.0005; scene.add(table);
      const box = new T.Mesh(new T.BoxGeometry(0.08, 0.06, 0.05), [0xd03030, 0x30a040, 0x2f5fd0, 0xd8b020, 0x8040b0, 0x20a0a0].map((c) => new T.MeshBasicMaterial({ color: c })));
      box.position.y = 0.03; scene.add(box);
      const camera = new T.PerspectiveCamera(FOV, W / H, 0.01, 10), shots = [];
      for (let k = 0; k < VIEWS; k++) {
        const az = (k / VIEWS) * Math.PI * 2, el = ((k % 3 === 0 ? 30 : k % 3 === 1 ? 45 : 60) * Math.PI) / 180;
        camera.position.set(0.38 * Math.cos(el) * Math.sin(az), 0.38 * Math.sin(el), 0.38 * Math.cos(el) * Math.cos(az));
        camera.lookAt(0, 0.02, 0);
        renderer.render(scene, camera);
        shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.92)), width: W, height: H });
      }
      renderer.dispose();
      const r = await ModelMat.build(shots);
      const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray();
      ModelView.release(o);
      const pdf = await ModelMat.pdf().text();
      return { views: r.views, focal: r.focal, mpu: r.metresPerUnit, source: r.source, size, note: r.note, pdf: pdf.startsWith("%PDF-1.4") && pdf.trim().endsWith("%%EOF") && pdf.split(" re f").length > 300 };
    })()`);
    check("...built on the printed marker mat: 39 or more of 40 made-up pictures placed by its markers (focal length found within 2%), an 8 x 6 x 5 cm box carved at its real size (width and depth within 6 mm; height within 12: a flat top's roof only low pictures trim); its PDF to print",
      mt.views >= 39 && Math.abs(mt.focal / 772 - 1) < 0.02 && mt.mpu === 1 && mt.source === "marker-mat" && near(mt.size[0], 0.08, 6) && near(mt.size[2], 0.05, 6) && near(mt.size[1], 0.06, 12) && mt.pdf, JSON.stringify(mt));
    // ...and as a phone films it (the user, 2026-12-04: "the mat isn't helping for the 3d builder, I'm just getting
    // oblong and indistinguishable shapes"): a figure (a blue body, a red head, a yellow arm: 7.5 x 10 x 5 cm) lit by
    // a lamp, its shadow on the paper, on a wooden table in a room of coloured things, filmed upright (720 x 1280, 70°
    // high) round it low and again from above, then only low down. It came out 15 cm high, a slab up to the roof over
    // it (only the paper said where the object isn't); now the table and room say so too, by their colours.
    const mf = await mjs(`(async () => {
      const T = THREE, W = 720, H = 1280, L = ModelMat.layout(), dict = new AR.Dictionary("ARUCO_MIP_36h12"), PX = 10;
      let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const mc = document.createElement("canvas"); mc.width = mc.height = L.mat * PX;
      const g = mc.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, mc.width, mc.height);
      for (const m of L.markers) {
        const c = (L.marker / 8) * PX, code = dict.codeList[m.id];
        g.fillStyle = "#000"; g.fillRect(m.x * PX, m.y * PX, L.marker * PX, L.marker * PX);
        g.fillStyle = "#fff";
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (code[y * 6 + x] === "1") g.fillRect(m.x * PX + (x + 1) * c, m.y * PX + (y + 1) * c, c, c);
      }
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1); renderer.setSize(W, H); renderer.outputEncoding = T.sRGBEncoding; renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
      const scene = new T.Scene(); scene.background = new T.Color(0x9aa3ad);
      const M = (o) => new T.MeshStandardMaterial(Object.assign({ roughness: 0.8, metalness: 0 }, o));
      const tex = new T.CanvasTexture(mc); tex.anisotropy = 16; tex.encoding = T.sRGBEncoding;
      const page = new T.Mesh(new T.PlaneGeometry(0.21, 0.297), M({ color: 0xffffff })); page.rotation.x = -Math.PI / 2; page.position.set(0, 0.0001, 0.297 / 2 - L.at[1] / 1000 - L.mat / 2000); page.receiveShadow = true; scene.add(page);
      const mat = new T.Mesh(new T.PlaneGeometry(L.mat / 1000, L.mat / 1000), M({ map: tex })); mat.rotation.x = -Math.PI / 2; mat.position.y = 0.0002; mat.receiveShadow = true; scene.add(mat);
      const wc = document.createElement("canvas"); wc.width = wc.height = 512; const wg = wc.getContext("2d");
      for (let y = 0; y < 512; y++) { wg.fillStyle = "hsl(28, 45%, " + (30 + 8 * Math.sin(y * 0.15 + Math.sin(y * 0.02) * 4)) + "%)"; wg.fillRect(0, y, 512, 1); }
      const wt = new T.CanvasTexture(wc); wt.encoding = T.sRGBEncoding; wt.wrapS = wt.wrapT = T.RepeatWrapping; wt.repeat.set(4, 4);
      const table = new T.Mesh(new T.PlaneGeometry(2, 2), M({ map: wt })); table.rotation.x = -Math.PI / 2; table.receiveShadow = true; scene.add(table);
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2, r = 0.6 + rnd() * 0.3;
        const b = new T.Mesh(new T.BoxGeometry(0.1 + rnd() * 0.2, 0.1 + rnd() * 0.5, 0.1), M({ color: new T.Color().setHSL(rnd(), 0.5, 0.25 + rnd() * 0.5) }));
        b.position.set(r * Math.sin(a), 0.1, r * Math.cos(a)); b.lookAt(0, 0.1, 0); scene.add(b);
      }
      const add = (geo, color, x, y, z) => { const m = new T.Mesh(geo, M({ color })); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; scene.add(m); };
      add(new T.CylinderGeometry(0.025, 0.025, 0.06, 64), 0x2a4fb0, 0, 0.03, 0);
      add(new T.SphereGeometry(0.02, 48, 32), 0xc03028, 0, 0.08, 0);
      add(new T.BoxGeometry(0.03, 0.015, 0.015), 0xe0b020, 0.035, 0.045, 0);
      scene.add(new T.HemisphereLight(0xfff0d8, 0x554433, 0.55));
      const sun = new T.DirectionalLight(0xffe2b8, 0.9); sun.position.set(0.25, 0.6, 0.15); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -0.3, right: 0.3, top: 0.3, bottom: -0.3, near: 0.1, far: 2 }); sun.shadow.bias = -0.0005; sun.shadow.radius = 4; scene.add(sun);
      const camera = new T.PerspectiveCamera(70, W / H, 0.01, 10);
      const film = async (els, views) => {
        const shots = [];
        for (let k = 0; k < views; k++) {
          const az = (k / views) * Math.PI * 2 + 0.3 * rnd(), el = (els[k % els.length] * Math.PI) / 180, d = 0.33 * (0.9 + 0.2 * rnd());
          camera.position.set(d * Math.cos(el) * Math.sin(az), d * Math.sin(el), d * Math.cos(el) * Math.cos(az));
          camera.lookAt((rnd() - 0.5) * 0.03, 0.03, (rnd() - 0.5) * 0.03); camera.rotateZ((rnd() - 0.5) * 0.15);
          renderer.render(scene, camera);
          shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.85)), width: W, height: H });
        }
        const r = await ModelMat.build(shots);
        const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray();
        ModelView.release(o);
        return { views: r.views, size };
      };
      const both = await film([30, 60], 40), low = await film([35], 30);
      renderer.dispose();
      return { both, low };
    })()`);
    check("...filmed as a phone does: a figure lit by a lamp (its shadow on the paper), on a wooden table in a room of coloured things, filmed upright round it low and from above: 7.5 x 10 x 5 cm (within 5 mm), not a slab to the roof; filmed only low down, its head (seen only against the room) still there (10 cm high, within 8 mm)",
      mf.both.views >= 36 && near(mf.both.size[0], 0.075, 5) && near(mf.both.size[1], 0.1, 5) && near(mf.both.size[2], 0.05, 5) && near(mf.low.size[1], 0.1, 8) && near(mf.low.size[0], 0.075, 8), JSON.stringify(mf));
    // ...and the mat on a bed (the user, 2026-12-04, 76 pictures: "Only 2 pictures showed the mat clearly enough"):
    // its paper sagging 6 mm in the middle and wrinkled, the first 2 pictures taken with the phone on its side (only
    // the first picture's size was taken), and a plain grey box on it (as dark and colourless as a shadow: it was
    // carved away as one)
    const mb = await mjs(`(async () => {
      const T = THREE, L = ModelMat.layout(), dict = new AR.Dictionary("ARUCO_MIP_36h12"), PX = 10;
      let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const mc = document.createElement("canvas"); mc.width = mc.height = L.mat * PX;
      const g = mc.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, mc.width, mc.height);
      for (const m of L.markers) {
        const c = (L.marker / 8) * PX, code = dict.codeList[m.id];
        g.fillStyle = "#000"; g.fillRect(m.x * PX, m.y * PX, L.marker * PX, L.marker * PX);
        g.fillStyle = "#fff";
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (code[y * 6 + x] === "1") g.fillRect(m.x * PX + (x + 1) * c, m.y * PX + (y + 1) * c, c, c);
      }
      const scene = new T.Scene(); scene.background = new T.Color(0x777777);
      const tex = new T.CanvasTexture(mc); tex.anisotropy = 16; tex.encoding = T.sRGBEncoding;
      const geo = new T.PlaneGeometry(L.mat / 1000, L.mat / 1000, 60, 60), pa = geo.attributes.position, half = L.mat / 2000;
      for (let i = 0; i < pa.count; i++) { const x = pa.getX(i), y = pa.getY(i); pa.setZ(i, -0.006 * (1 - (x / half) ** 2) + 0.001 * Math.sin(x * 60 + 1) * Math.cos(y * 45)); }
      const mat = new T.Mesh(geo, new T.MeshBasicMaterial({ map: tex })); mat.rotation.x = -Math.PI / 2; mat.position.y = 0.01; scene.add(mat);
      const bed = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ color: 0x8a8f94 })); bed.rotation.x = -Math.PI / 2; scene.add(bed);
      const box = new T.Mesh(new T.BoxGeometry(0.04, 0.05, 0.04), new T.MeshBasicMaterial({ color: 0x202020 })); box.position.y = 0.035; scene.add(box);
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(1); renderer.outputEncoding = T.sRGBEncoding;
      const shots = [];
      for (let k = 0; k < 30; k++) {
        const side = k < 2, W = side ? 1280 : 720, H = side ? 720 : 1280;
        renderer.setSize(W, H);
        const camera = new T.PerspectiveCamera(side ? (2 * Math.atan(Math.tan((70 * Math.PI) / 360) * (720 / 1280)) * 180) / Math.PI : 70, W / H, 0.01, 10);
        const az = (k / 30) * Math.PI * 2 + 0.3 * rnd(), el = ([30, 50, 65][k % 3] * Math.PI) / 180, d = 0.33 * (0.9 + 0.2 * rnd());
        camera.position.set(d * Math.cos(el) * Math.sin(az), 0.01 + d * Math.sin(el), d * Math.cos(el) * Math.cos(az));
        camera.lookAt((rnd() - 0.5) * 0.03, 0.01, (rnd() - 0.5) * 0.03); camera.rotateZ((rnd() - 0.5) * 0.2);
        renderer.render(scene, camera);
        shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.85)), width: W, height: H });
      }
      renderer.dispose();
      const r = await ModelMat.build(shots);
      const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray();
      ModelView.release(o);
      return { views: r.views, size, note: r.note };
    })()`);
    check("...the mat on a bed (sagging 6 mm, wrinkled), its first 2 pictures on their side, a plain grey 4 x 5 x 4 cm box on it: 28 or more of 30 pictures placed, the box there (width and depth within 5 mm; height within 15: grey against a grey room, the space over it has the room's colour), the mat said to look bent",
      mb.views >= 28 && near(mb.size[0], 0.04, 5) && near(mb.size[2], 0.04, 5) && near(mb.size[1], 0.05, 15) && /looked bent/.test(mb.note), JSON.stringify(mb));
    // ...and a shiny one (the user, 2026-12-04, an IR camera board 3.8 cm square: "What is this blob supposed to be"):
    // a glossy black board on legs, a lens on a holder and two LEDs, on the mat on something white, lit from above,
    // filmed from 45 to 75 degrees: the board and lens mirror the white round them where the pictures from above see
    // them, which looked like paper and carved them away (here, before: a bite out of the lens, an eighth of it 6 mm from
    // the middle)
    const mg = await mjs(`(async () => {
      const T = THREE, L = ModelMat.layout(), dict = new AR.Dictionary("ARUCO_MIP_36h12"), PX = 10, W = 720, H = 1280;
      let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const mc = document.createElement("canvas"); mc.width = mc.height = L.mat * PX;
      const g = mc.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, mc.width, mc.height);
      for (const m of L.markers) {
        const c = (L.marker / 8) * PX, code = dict.codeList[m.id];
        g.fillStyle = "#000"; g.fillRect(m.x * PX, m.y * PX, L.marker * PX, L.marker * PX);
        g.fillStyle = "#fff";
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (code[y * 6 + x] === "1") g.fillRect(m.x * PX + (x + 1) * c, m.y * PX + (y + 1) * c, c, c);
      }
      const scene = new T.Scene(); scene.background = new T.Color(0x303030);
      const M = (o) => new T.MeshStandardMaterial(Object.assign({ roughness: 0.6, metalness: 0 }, o));
      const tex = new T.CanvasTexture(mc); tex.anisotropy = 16; tex.encoding = T.sRGBEncoding;
      const mat = new T.Mesh(new T.PlaneGeometry(L.mat / 1000, L.mat / 1000), M({ map: tex })); mat.rotation.x = -Math.PI / 2; mat.receiveShadow = true; scene.add(mat);
      const bowl = new T.Mesh(new T.SphereGeometry(0.4, 64, 32, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), M({ color: 0xf0f0f0, side: T.BackSide })); bowl.scale.y = 0.4; bowl.position.y = 0.148; bowl.receiveShadow = true; scene.add(bowl);
      const add = (geo, m, x, y, z) => { const o = new T.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; scene.add(o); };
      add(new T.BoxGeometry(0.038, 0.0016, 0.038), M({ color: 0x101418, roughness: 0.25 }), 0, 0.004, 0);
      for (const [x, z] of [[-0.016, -0.016], [0.016, -0.016], [-0.016, 0.016], [0.016, 0.016]]) add(new T.CylinderGeometry(0.0015, 0.0015, 0.004, 12), M({ color: 0xb08d57, metalness: 0.6, roughness: 0.3 }), x, 0.002, z);
      add(new T.BoxGeometry(0.016, 0.01, 0.016), M({ color: 0x0a0a0a, roughness: 0.5 }), 0, 0.0098, 0);
      add(new T.CylinderGeometry(0.0075, 0.0075, 0.012, 32), M({ color: 0x151515, roughness: 0.2 }), 0, 0.0208, 0);
      for (const x of [-0.013, 0.013]) add(new T.CylinderGeometry(0.0025, 0.0025, 0.005, 16), M({ color: 0x7a1a1a, roughness: 0.2 }), x, 0.0073, 0.012);
      scene.add(new T.HemisphereLight(0xffffff, 0x888888, 0.6));
      const sun = new T.DirectionalLight(0xffffff, 0.7); sun.position.set(0.1, 0.6, 0.2); sun.castShadow = true; scene.add(sun);
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(1); renderer.outputEncoding = T.sRGBEncoding; renderer.shadowMap.enabled = true; renderer.setSize(W, H);
      const camera = new T.PerspectiveCamera(70, W / H, 0.01, 10), shots = [];
      for (let k = 0; k < 60; k++) {
        const az = (k / 60) * Math.PI * 2 + 0.3 * rnd(), el = ([45, 60, 75][k % 3] * Math.PI) / 180, d = 0.3 * (0.9 + 0.2 * rnd());
        camera.position.set(d * Math.cos(el) * Math.sin(az), d * Math.sin(el), d * Math.cos(el) * Math.cos(az));
        camera.lookAt((rnd() - 0.5) * 0.02, 0, (rnd() - 0.5) * 0.02); camera.rotateZ((rnd() - 0.5) * 0.3);
        renderer.render(scene, camera);
        shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.85)), width: W, height: H });
      }
      renderer.dispose();
      const r = await ModelMat.build(shots);
      const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray();
      // the lens all round (the user: "make sure the lens is preserved"): 20 to 24 mm up, each eighth round the
      // middle's farthest point (mm); a bite out of the lens is an eighth that doesn't reach its 7.5 mm
      const ring = new Array(8).fill(0), v = new T.Vector3();
      o.updateMatrixWorld(true);
      o.traverse((m) => {
        const pos = m.isMesh && m.geometry.getAttribute("position");
        if (!pos) return;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
          if (v.y < 0.02 || v.y > 0.024) continue;
          const rr = Math.hypot(v.x, v.z) * 1000, a = Math.floor(((Math.atan2(v.z, v.x) + Math.PI) / (2 * Math.PI)) * 8) % 8;
          if (rr < 13) ring[a] = Math.max(ring[a], +rr.toFixed(1));
        }
      });
      ModelView.release(o);
      return { views: r.views, size, ring };
    })()`);
    check("...a shiny black camera board (3.8 x 3.8 cm, a lens 1.5 cm across on it: 2.7 cm high) on something white, filmed from 45 to 75 degrees: its shine, which mirrors the white round it, not taken for the paper: 3.8 cm wide and deep (within 5 mm), 2.7 high (within 6 mm), its lens whole all round (each eighth of it, 2 cm up, 6.5 to 12 mm from the middle: no bite out of it, not a blob; it's 7.5)",
      mg.views >= 55 && near(mg.size[0], 0.038, 5) && near(mg.size[2], 0.038, 5) && near(mg.size[1], 0.027, 6) && mg.ring.every((x) => x >= 6.5 && x <= 12), JSON.stringify(mg));
    // ...and under a desk lamp in a dim room (the user, 2026-12-05, 98 pictures of the board: "Why did my model come out
    // like a blob again?", 4.4 x 3.0 x 4.6 cm): the shadows on the paper, dark and soft, can't be told from the object's
    // lower part in one picture, and were kept, a flap round its foot (here, before: 5.3 x 4.1 cm); now a shadow is
    // known by being the same spot of the paper, as dark, from every side. Filmed as the mat's sheet says (from about
    // 45 degrees, then lower and higher), 98 pictures, the board as a real one is (silkscreen and pads on it, a knurled
    // ring on the lens, small parts); strict: the board and the lens each within 2 mm.
    const ml = await mjs(`(async () => {
      const T = THREE, L = ModelMat.layout(), dict = new AR.Dictionary("ARUCO_MIP_36h12"), PX = 10, W = 960, H = 1280;
      let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const mc = document.createElement("canvas"); mc.width = mc.height = L.mat * PX;
      const g = mc.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, mc.width, mc.height);
      for (const m of L.markers) {
        const c = (L.marker / 8) * PX, code = dict.codeList[m.id];
        g.fillStyle = "#000"; g.fillRect(m.x * PX, m.y * PX, L.marker * PX, L.marker * PX);
        g.fillStyle = "#fff";
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (code[y * 6 + x] === "1") g.fillRect(m.x * PX + (x + 1) * c, m.y * PX + (y + 1) * c, c, c);
      }
      g.strokeStyle = "#bfbfbf"; g.lineWidth = 0.4 * PX; g.strokeRect(L.inner[0] * PX, L.inner[0] * PX, (L.inner[1] - L.inner[0]) * PX, (L.inner[1] - L.inner[0]) * PX);
      const scene = new T.Scene(); scene.background = new T.Color(0x8a9099);
      const M = (o) => new T.MeshStandardMaterial(Object.assign({ roughness: 0.6, metalness: 0 }, o));
      const flat = (geo, m, y) => { const o = new T.Mesh(geo, m); o.rotation.x = -Math.PI / 2; o.position.y = y; o.receiveShadow = true; scene.add(o); return o; };
      flat(new T.PlaneGeometry(0.21, 0.297), M({ color: 0xffffff, roughness: 0.9 }), 0.0001).position.z = 0.297 / 2 - L.at[1] / 1000 - L.mat / 2000;
      const wc = document.createElement("canvas"); wc.width = wc.height = 512; const wg = wc.getContext("2d");
      for (let y = 0; y < 512; y++) { wg.fillStyle = "hsl(28, 45%, " + (30 + 8 * Math.sin(y * 0.15 + Math.sin(y * 0.02) * 4)) + "%)"; wg.fillRect(0, y, 512, 1); }
      const wt = new T.CanvasTexture(wc); wt.encoding = T.sRGBEncoding; wt.wrapS = wt.wrapT = T.RepeatWrapping; wt.repeat.set(4, 4);
      flat(new T.PlaneGeometry(2, 2), M({ map: wt }), 0);
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2, r = 0.6 + rnd() * 0.3;
        const b = new T.Mesh(new T.BoxGeometry(0.1 + rnd() * 0.2, 0.1 + rnd() * 0.5, 0.1), M({ color: new T.Color().setHSL(rnd(), 0.5, 0.25 + rnd() * 0.5) }));
        b.position.set(r * Math.sin(a), 0.1, r * Math.cos(a)); b.lookAt(0, 0.1, 0); scene.add(b);
      }
      const tex = new T.CanvasTexture(mc); tex.anisotropy = 16; tex.encoding = T.sRGBEncoding;
      flat(new T.PlaneGeometry(L.mat / 1000, L.mat / 1000), M({ map: tex, roughness: 0.9 }), 0.0002);
      const add = (geo, m, x, y, z) => { const o = new T.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; scene.add(o); };
      const sc = document.createElement("canvas"); sc.width = sc.height = 380; const q = sc.getContext("2d");
      q.fillStyle = "#101418"; q.fillRect(0, 0, 380, 380);
      q.strokeStyle = "#e8e8e8"; q.lineWidth = 3; q.strokeRect(12, 12, 356, 356);
      q.fillStyle = "#e8e8e8"; q.font = "bold 26px sans-serif"; q.fillText("IR-CUT CAM", 40, 340); q.fillText("V2.1", 290, 60);
      q.fillStyle = "#c9a24a"; for (let k = 0; k < 15; k++) q.fillRect(30 + k * 22, 20, 10, 16);
      for (const [x, y] of [[40, 80], [320, 80], [40, 290], [320, 290]]) { q.beginPath(); q.arc(x, y, 14, 0, Math.PI * 2); q.fill(); }
      q.lineWidth = 2; q.strokeRect(60, 120, 50, 30); q.strokeRect(270, 120, 50, 30);
      const st = new T.CanvasTexture(sc); st.encoding = T.sRGBEncoding;
      const dark = M({ color: 0x101418, roughness: 0.25 }), lensSide = M({ color: 0x151515, roughness: 0.2 });
      add(new T.BoxGeometry(0.038, 0.0016, 0.038), [dark, dark, M({ map: st, roughness: 0.25 }), dark, dark, dark], 0, 0.004, 0);
      for (const [x, z] of [[-0.016, -0.016], [0.016, -0.016], [-0.016, 0.016], [0.016, 0.016]]) add(new T.CylinderGeometry(0.0015, 0.0015, 0.004, 12), M({ color: 0xb08d57, metalness: 0.6, roughness: 0.3 }), x, 0.002, z);
      add(new T.BoxGeometry(0.016, 0.01, 0.016), M({ color: 0x0a0a0a, roughness: 0.5 }), 0, 0.0098, 0);
      add(new T.CylinderGeometry(0.0075, 0.0075, 0.012, 48), [lensSide, M({ color: 0x2a1840, roughness: 0.05, metalness: 0.4 }), lensSide], 0, 0.0208, 0);
      add(new T.CylinderGeometry(0.0077, 0.0077, 0.0015, 48), M({ color: 0x3a3a3a, roughness: 0.4 }), 0, 0.0245, 0);
      for (let k = 0; k < 6; k++) add(new T.BoxGeometry(0.002, 0.0006, 0.0012), M({ color: k % 2 ? 0xc8b48c : 0x202020, roughness: 0.4 }), -0.012 + k * 0.005, 0.0051, -0.013);
      add(new T.BoxGeometry(0.005, 0.001, 0.005), M({ color: 0x1a1a1a, roughness: 0.5 }), 0.012, 0.0053, -0.004);
      for (const x of [-0.013, 0.013]) add(new T.CylinderGeometry(0.0025, 0.0025, 0.005, 16), M({ color: 0x7a1a1a, roughness: 0.2 }), x, 0.0073, 0.012);
      // a desk lamp low to one side (a long, dark shadow), dim light from the room all round (soft shadows round the foot)
      const light = (l, size, radius) => {
        l.castShadow = true; l.shadow.mapSize.set(size, size); l.shadow.bias = -0.0004; l.shadow.radius = radius;
        Object.assign(l.shadow.camera, { left: -0.16, right: 0.16, top: 0.16, bottom: -0.16, near: 0.05, far: 4 }); scene.add(l, l.target);
      };
      scene.add(new T.HemisphereLight(0xfff4e6, 0x6a5a4a, 0.1));
      const lamp = new T.DirectionalLight(0xfff0dd, 0.85); lamp.position.set(-0.55, 0.45, 0.35); light(lamp, 2048, 4);
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2, el = (50 * Math.PI) / 180, l = new T.DirectionalLight(0xffffff, 0.035);
        l.position.set(Math.cos(el) * Math.sin(a), Math.sin(el), Math.cos(el) * Math.cos(a)); light(l, 1024, 8);
      }
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(1); renderer.outputEncoding = T.sRGBEncoding;
      renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap; renderer.toneMapping = T.LinearToneMapping; renderer.setSize(W, H);
      const camera = new T.PerspectiveCamera(63, W / H, 0.01, 10), shots = [];
      for (let k = 0; k < 98; k++) {
        const az = (k / 98) * Math.PI * 2 + 0.3 * rnd(), el = ([45, 30, 20, 45, 60][k % 5] * Math.PI) / 180, d = 0.3 * (0.9 + 0.2 * rnd());
        camera.position.set(d * Math.cos(el) * Math.sin(az), d * Math.sin(el), d * Math.cos(el) * Math.cos(az));
        camera.lookAt((rnd() - 0.5) * 0.02, 0, (rnd() - 0.5) * 0.02); camera.rotateZ((rnd() - 0.5) * 0.3);
        renderer.toneMappingExposure = 1 + (rnd() - 0.5) * 0.16;
        renderer.render(scene, camera);
        shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.88)), width: W, height: H });
      }
      renderer.dispose();
      const r = await ModelMat.build(shots);
      const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray();
      // the lens, 20 to 24 mm up: each eighth round the middle, its farthest point (mm), and its width and depth
      const ring = new Array(8).fill(0), v = new T.Vector3(), lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
      o.updateMatrixWorld(true);
      o.traverse((m) => {
        const pos = m.isMesh && m.geometry.getAttribute("position");
        if (!pos) return;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
          if (v.y < 0.02 || v.y > 0.024) continue;
          const rr = Math.hypot(v.x, v.z) * 1000, a = Math.floor(((Math.atan2(v.z, v.x) + Math.PI) / (2 * Math.PI)) * 8) % 8;
          if (rr < 20) ring[a] = Math.max(ring[a], +rr.toFixed(1));
          lo[0] = Math.min(lo[0], v.x); hi[0] = Math.max(hi[0], v.x); lo[1] = Math.min(lo[1], v.z); hi[1] = Math.max(hi[1], v.z);
        }
      });
      ModelView.release(o);
      return { views: r.views, size, ring, lens: [hi[0] - lo[0], hi[1] - lo[1]] };
    })()`);
    check("...a camera board under a desk lamp in a dim room (dark, soft shadows on the paper), filmed as the mat's sheet says (from 45 degrees, then lower and higher): no flap round its foot (the shadow known from the object): the board 3.8 cm wide and deep and the lens 1.5 cm across (each within 2 mm; the lens, 2 cm up, each eighth of it 6.5 to 8.5 mm from the middle), 2.7 cm high (within 4 mm)",
      ml.views >= 93 && near(ml.size[0], 0.038, 2) && near(ml.size[2], 0.038, 2) && ml.lens.every((x) => near(x, 0.015, 2)) && ml.ring.every((x) => x >= 6.5 && x <= 8.5) && near(ml.size[1], 0.0268, 4), JSON.stringify(ml));

    // ...and shaped by matching its pictures too, where there's WebGPU (the user, 2026-12-10: "why does using the mat
    // still produce blobs?", then "Mat uses picture matching"): a cup (5 cm across, 4 cm high, its floor 4 mm up, speckled
    // inside and out) on the mat, filmed from 30 to 70 degrees: carving alone can't see into it (no paper shows through
    // it), so it came out solid; matched, its inside is empty down to its floor
    const mc = await mjs(`(async () => {
      if (!window.ModelMvs || ModelMvs.ready()) return { skipped: window.ModelMvs ? ModelMvs.ready() : "no ModelMvs" };
      const T = THREE, W = 1280, H = 720, VIEWS = 90;
      const L = ModelMat.layout(), dict = new AR.Dictionary("ARUCO_MIP_36h12"), PX = 10;
      const mc = document.createElement("canvas"); mc.width = mc.height = L.mat * PX;
      const g = mc.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, mc.width, mc.height);
      for (const m of L.markers) {
        const c = (L.marker / 8) * PX, code = dict.codeList[m.id];
        g.fillStyle = "#000"; g.fillRect(m.x * PX, m.y * PX, L.marker * PX, L.marker * PX);
        g.fillStyle = "#fff";
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (code[y * 6 + x] === "1") g.fillRect(m.x * PX + (x + 1) * c, m.y * PX + (y + 1) * c, c, c);
      }
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1); renderer.setSize(W, H); renderer.outputEncoding = T.sRGBEncoding;
      const scene = new T.Scene(); scene.background = new T.Color(0x6a7d8c);
      const tex = new T.CanvasTexture(mc); tex.anisotropy = 16; tex.encoding = T.sRGBEncoding;
      const mat = new T.Mesh(new T.PlaneGeometry(L.mat / 1000, L.mat / 1000), new T.MeshBasicMaterial({ map: tex })); mat.rotation.x = -Math.PI / 2; scene.add(mat);
      const table = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ color: 0x8a6a4a })); table.rotation.x = -Math.PI / 2; table.position.y = -0.0005; scene.add(table);
      const nc = document.createElement("canvas"); nc.width = 1024; nc.height = 512; const ng = nc.getContext("2d");
      let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      ng.fillStyle = "#b85a2a"; ng.fillRect(0, 0, 1024, 512);
      for (let k = 0; k < 2500; k++) { ng.fillStyle = "hsl(" + Math.floor(rnd() * 360) + ", 60%, " + (25 + Math.floor(rnd() * 50)) + "%)"; ng.beginPath(); ng.arc(rnd() * 1024, rnd() * 512, 2 + rnd() * 6, 0, Math.PI * 2); ng.fill(); }
      const nt = new T.CanvasTexture(nc); nt.encoding = T.sRGBEncoding; nt.anisotropy = 16;
      const prof = [[0, 0], [0.025, 0], [0.025, 0.04], [0.022, 0.04], [0.022, 0.004], [0, 0.004]].map(([x, y]) => new T.Vector2(x, y));
      scene.add(new T.Mesh(new T.LatheGeometry(prof, 96), new T.MeshBasicMaterial({ map: nt, side: T.DoubleSide })));
      const camera = new T.PerspectiveCamera(50, W / H, 0.01, 10), shots = [];
      for (let k = 0; k < VIEWS; k++) {
        const az = (k / VIEWS) * Math.PI * 2, el = ([30, 45, 60, 70, 50][k % 5] * Math.PI) / 180;
        camera.position.set(0.38 * Math.cos(el) * Math.sin(az), 0.38 * Math.sin(el), 0.38 * Math.cos(el) * Math.cos(az));
        camera.lookAt(0, 0.015, 0);
        renderer.render(scene, camera);
        shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.92)), width: W, height: H });
      }
      renderer.dispose();
      const r = await ModelMat.build(shots);
      const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray();
      o.updateMatrixWorld(true);
      // (the highest surface within 12 mm of its middle: the floor, 4 mm up; the rim's height)
      const v = new T.Vector3(); let inner = -Infinity, rim = 0;
      o.traverse((m) => { const pos = m.isMesh && m.geometry.getAttribute("position"); if (!pos) return;
        for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld); const rr = Math.hypot(v.x, v.z);
          if (rr < 0.012) inner = Math.max(inner, v.y); if (rr > 0.022) rim = Math.max(rim, v.y); } });
      ModelView.release(o);
      return { views: r.views, matched: r.matched, size, floor: +(inner * 1000).toFixed(1), rim: +(rim * 1000).toFixed(1) };
    })()`, 600000);
    check("...shaped by matching its pictures too (WebGPU): a speckled cup 5 cm across and 4 cm high, which carving alone leaves solid, comes out hollow: its floor within 4 mm of where it is (4 mm up), its rim 4 cm high (within 3 mm), 5 cm across (within 3 mm)",
      mc.skipped !== undefined || (mc.matched > 40 && mc.floor < 8 && near(mc.rim / 1000, 0.04, 3) && near(mc.size[0], 0.05, 3) && near(mc.size[2], 0.05, 3)), JSON.stringify(mc));

    // Built in the browser (model-mvs.js: COLMAP compiled for the browser, then each picture's depth on the graphics
    // card): a blotchy 12.7 x 10 x 13.2 cm stone on a speckled board, filmed from 28 places round it (640 x 480) ->
    // its cameras, depths and surface, the board left out; its size scaled from the cameras' (pictures alone can't say)
    const mv = await mjs(`(async () => {
      if (ModelMvs.ready()) return { skipped: ModelMvs.ready() };
      const T = THREE, W = 640, H = 480, N = 28;
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1); renderer.setSize(W, H);
      const scene = new T.Scene(); scene.background = new T.Color(0x9a9a9a);
      scene.add(new T.HemisphereLight(0xffffff, 0x555555, 1.0));
      let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const tex = (n, w = 1024) => { const c = document.createElement("canvas"); c.width = c.height = w; const g = c.getContext("2d");
        g.fillStyle = "#c8b89a"; g.fillRect(0, 0, w, w);
        for (let i = 0; i < n; i++) { g.fillStyle = "hsl(" + Math.floor(rnd() * 360) + "," + Math.floor(40 + rnd() * 50) + "%," + Math.floor(25 + rnd() * 50) + "%)"; g.beginPath(); g.arc(rnd() * w, rnd() * w, 3 + rnd() * 22, 0, Math.PI * 2); g.fill(); }
        const t = new T.CanvasTexture(c); t.anisotropy = 8; return t; };
      const geo = new T.IcosahedronGeometry(0.06, 5), pos = geo.getAttribute("position"), v = new T.Vector3();
      for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i); const k = 1 + 0.18 * Math.sin(v.x * 60) * Math.cos(v.y * 45) + 0.1 * Math.sin(v.z * 80); v.multiplyScalar(k); v.y *= 0.8; pos.setXYZ(i, v.x, v.y, v.z); }
      geo.computeVertexNormals();
      const stone = new T.Mesh(geo, new T.MeshStandardMaterial({ map: tex(2500), roughness: 0.9 })); stone.position.y = 0.05; scene.add(stone);
      const board = new T.Mesh(new T.PlaneGeometry(0.4, 0.4), new T.MeshStandardMaterial({ map: tex(3000), roughness: 1 })); board.rotation.x = -Math.PI / 2; scene.add(board);
      const sun = new T.DirectionalLight(0xffffff, 0.5); sun.position.set(0.3, 1, 0.4); scene.add(sun);
      const camera = new T.PerspectiveCamera(50, W / H, 0.01, 10), shots = [];
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2, ring = i % 2 ? 0.22 : 0.12;
        camera.position.set(Math.cos(a) * 0.32, ring, Math.sin(a) * 0.32); camera.lookAt(0, 0.04, 0);
        renderer.render(scene, camera);
        shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.92)), width: W, height: H });
      }
      renderer.dispose();
      const said = [];
      const r = await ModelBuild.build("web", shots, { onProgress: (p) => said.push(p.message) });
      const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray(), info = ModelImport.describe(o);
      ModelView.release(o);
      // (units a metre: its cameras are half a unit from what they look at, (0, 0.04, 0): 0.33 and 0.37 m)
      const k = 0.5 / ((Math.hypot(0.32, 0.08) + Math.hypot(0.32, 0.18)) / 2);
      const placing = said.filter((m) => /^Placing the cameras: /.test(m));
      return { note: r.note, source: r.source, mpu: r.metresPerUnit, triangles: info.triangles, sizeCm: size.map((x) => +((x / k) * 100).toFixed(2)), placing: [...new Set(placing)] };
    })()`);
    check("...built in the browser (COLMAP's cameras, depths on the graphics card): a stone filmed from 28 places all placed (what it's doing said as it goes on, not only at the end), its surface with the board left out, its proportions right (12.7 wide and 10 high, within 15%: its size only known by its cameras')",
      mv.skipped ? true : /^28 of 28 pictures placed/.test(mv.note) && mv.placing.length >= 4 && /table it stood on was left out/.test(mv.note) && mv.source === "colmap-wasm" && mv.mpu === null && mv.triangles > 20000 &&
        Math.abs(Math.max(mv.sizeCm[0], mv.sizeCm[2]) / 12.9 - 1) < 0.15 && Math.abs(mv.sizeCm[1] / 10 - 1) < 0.15, JSON.stringify(mv));

    // Built in the browser, something small and dark (the user's camera board, 2026-12-06: a sheet under every surface
    // put the table under the mat, so all the mat was kept and the board never looked at more finely; wrong depths on
    // the black board carved its lens away): a dark 3.8 cm board, a red and a blue square on two corners, a 1.5 cm lens
    // 2 cm high on it, on a speckled board, filmed from 36 places (960 x 720, 22 cm away, 30 to 45 degrees up)
    const mvs = await mjs(`(async () => {
      if (ModelMvs.ready()) return { skipped: ModelMvs.ready() };
      const T = THREE, W = 960, H = 720, N = 36;
      const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1); renderer.setSize(W, H); renderer.outputEncoding = T.sRGBEncoding;
      const scene = new T.Scene(); scene.background = new T.Color(0x9a9a9a);
      scene.add(new T.HemisphereLight(0xffffff, 0x555555, 1.0));
      let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const canvas = (w, draw) => { const c = document.createElement("canvas"); c.width = c.height = w; draw(c.getContext("2d"), w); const t = new T.CanvasTexture(c); t.anisotropy = 8; t.encoding = T.sRGBEncoding; return t; };
      const speckled = canvas(1024, (g, w) => { g.fillStyle = "#c8b89a"; g.fillRect(0, 0, w, w);
        for (let i = 0; i < 3000; i++) { g.fillStyle = "hsl(" + Math.floor(rnd() * 360) + "," + Math.floor(40 + rnd() * 50) + "%," + Math.floor(25 + rnd() * 50) + "%)"; g.beginPath(); g.arc(rnd() * w, rnd() * w, 3 + rnd() * 22, 0, Math.PI * 2); g.fill(); } });
      // (the board's top: dark, with pads and print on it, as a board has; a red square on one corner, a blue one opposite)
      const top = canvas(1024, (g, w) => { g.fillStyle = "#16201a"; g.fillRect(0, 0, w, w);
        for (let i = 0; i < 900; i++) { g.fillStyle = ["#c9a84a", "#d8d8d0", "#3a4a3e", "#5a6a5e"][i % 4]; g.fillRect(rnd() * w, rnd() * w, 4 + rnd() * 18, 3 + rnd() * 10); }
        g.fillStyle = "#d02020"; g.fillRect(0.04 * w, 0.04 * w, 0.21 * w, 0.21 * w);
        g.fillStyle = "#2040d0"; g.fillRect(0.75 * w, 0.75 * w, 0.21 * w, 0.21 * w); });
      const lensTex = canvas(512, (g, w) => { g.fillStyle = "#151515"; g.fillRect(0, 0, w, w);
        for (let i = 0; i < 400; i++) { g.fillStyle = ["#4a4a4a", "#2e2e2e", "#8a8a8a"][i % 3]; g.fillRect(rnd() * w, rnd() * w, 3 + rnd() * 12, 2 + rnd() * 6); } });
      const table = new T.Mesh(new T.PlaneGeometry(0.4, 0.4), new T.MeshStandardMaterial({ map: speckled, roughness: 1 })); table.rotation.x = -Math.PI / 2; scene.add(table);
      const side = new T.MeshStandardMaterial({ color: 0x1a221c, roughness: 0.8 }), face = new T.MeshStandardMaterial({ map: top, roughness: 0.8 });
      const board = new T.Mesh(new T.BoxGeometry(0.038, 0.002, 0.038), [side, side, face, side, side, side]); board.position.y = 0.001; scene.add(board);
      const lens = new T.Mesh(new T.CylinderGeometry(0.0075, 0.0075, 0.02, 48), new T.MeshStandardMaterial({ map: lensTex, roughness: 0.7 })); lens.position.y = 0.012; scene.add(lens);
      const sun = new T.DirectionalLight(0xffffff, 0.5); sun.position.set(0.3, 1, 0.4); scene.add(sun);
      const camera = new T.PerspectiveCamera(50, W / H, 0.01, 10), shots = [];
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2, up = i % 2 ? 0.16 : 0.11;
        camera.position.set(Math.cos(a) * 0.19, up, Math.sin(a) * 0.19); camera.lookAt(0, 0.008, 0);
        renderer.render(scene, camera);
        shots.push({ blob: await new Promise((res) => renderer.domElement.toBlob(res, "image/jpeg", 0.92)), width: W, height: H });
      }
      renderer.dispose();
      const r = await ModelBuild.build("web", shots, {});
      const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new T.Vector3()).toArray();
      // its corners' colours: those red and those blue (each well apart from the other two channels), where they are
      const red = [0, 0, 0, 0], blue = [0, 0, 0, 0], v = new T.Vector3();
      let all = 0;
      o.updateMatrixWorld(true);
      o.traverse((m) => {
        const pos = m.isMesh && m.geometry.getAttribute("position"), col = pos && m.geometry.getAttribute("color");
        if (!col) return;
        for (let i = 0; i < pos.count; i++) {
          all++;
          const R = col.getX(i), G = col.getY(i), B = col.getZ(i);
          const to = R > 0.12 && R > 3 * G && R > 3 * B ? red : B > 0.12 && B > 2 * G && B > 2 * R ? blue : null;
          if (!to) continue;
          v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
          to[0] += v.x, to[1] += v.y, to[2] += v.z, to[3]++;
        }
      });
      ModelView.release(o);
      const at = (c) => (c[3] ? [c[0] / c[3], c[1] / c[3], c[2] / c[3]] : null), rc = at(red), bc = at(blue);
      return { note: r.note, sizeRatio: [+(size[2] / size[0]).toFixed(3), +(size[1] / Math.max(size[0], size[2])).toFixed(3)], red: red[3] / all, blue: blue[3] / all,
        apart: rc && bc ? +(Math.hypot(rc[0] - bc[0], rc[2] - bc[2]) / Math.max(size[0], size[2])).toFixed(3) : 0, low: rc && bc ? +(Math.max(rc[1], bc[1]) / size[1]).toFixed(3) : 1 };
    })()`, 15 * 60 * 1000);  // (36 pictures this size take COLMAP in the browser longer than a page call's usual 4 minutes)
    check("...and something small and dark built in the browser: a dark 3.8 cm camera board with a 2 cm lens filmed from 36 places, all placed, looked at again more finely, the table left out: as wide as deep (within 15%), its lens 0.58 of its width high (within 20%), its red and blue corners coloured (each on 0.3% of it or more), on the board's top, across it from each other (over half its width apart)",
      mvs.skipped ? true : /^36 of 36 pictures placed/.test(mvs.note) && /looked at again more finely/.test(mvs.note) && /table it stood on was left out/.test(mvs.note) &&
        Math.abs(mvs.sizeRatio[0] - 1) < 0.15 && Math.abs(mvs.sizeRatio[1] / 0.58 - 1) < 0.2 && mvs.red >= 0.003 && mvs.blue >= 0.003 && mvs.apart > 0.5 && mvs.low < 0.3, JSON.stringify(mvs));

    // Filmed with an OAK camera (the checks' stand-in: a 10 cm box 65 cm away, turned 20°, a wall behind), one started
    // here as none is running: its depth pictures kept, the camera stopped with the filming, a depth scan offered and built
    const oakFilm = await mjs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const $ = (id) => document.getElementById(id);
      const before = (await ModelLibrary.list()).length;
      const pre = await desktop.oak.running();
      $("buildBtn").click();
      const menu = () => [...$("buildCamera").options].some((o) => o.value === "oak") && !$("buildCamera").hidden; // (shown once every kind of camera's been looked for)
      for (let t = 0; t < 100 && !menu(); t++) await sleep(100);
      const offered = menu();
      $("buildCamera").value = "oak";
      $("buildFilm").click();
      for (let t = 0; t < 150 && ModelCapture.depthFrames().length < 8; t++) await sleep(100);
      const running = await desktop.oak.running();
      const shown = !$("buildOak").hidden && /^blob:/.test($("buildOak").src);
      $("buildFilm").click();
      await sleep(600);
      const after = await desktop.oak.running();
      for (let t = 0; t < 50 && $("buildWith").value !== "scan"; t++) await sleep(100);
      const out = { pre, offered, frames: ModelCapture.depthFrames().length, shots: ModelCapture.shots().length, shotDepth: !!(ModelCapture.shots()[0] || {}).depth, running, after, shown, way: $("buildWith").value, go: !$("buildGo").disabled };
      $("buildGo").click();
      for (let t = 0; t < 600 && !/^Built\.|couldn't be built/.test($("buildNote").textContent); t++) await sleep(100);
      const made = (await ModelLibrary.list()).find((m) => m.source === "depth-scan");
      out.model = made ? { mpu: made.metresPerUnit, size: made.info && made.info.size } : null;
      out.note = $("buildNote").textContent;
      out.cleared = ModelCapture.depthFrames().length;
      $("buildBtn").click();
      return out;
    })()`);
    check("...filmed with an OAK camera (one started here, none running): its depth pictures kept (each builder's picture with its depth), shown, the camera stopped with the filming",
      oakFilm.offered && oakFilm.frames >= 8 && oakFilm.shots >= 1 && oakFilm.shotDepth && oakFilm.shown &&
      (oakFilm.pre.main ? oakFilm.running.tiles.length === oakFilm.pre.tiles.length : oakFilm.running.tiles.length === oakFilm.pre.tiles.length + 1 && oakFilm.after.tiles.length === oakFilm.pre.tiles.length), JSON.stringify(oakFilm));
    check("...then a depth scan offered and built from them: the box's 10 cm height measured (within 6 mm: its edges' pixels are left out), its real size known",
      oakFilm.way === "scan" && oakFilm.go && oakFilm.model && oakFilm.model.mpu === 1 && near(oakFilm.model.size[1], 0.1, 6) && oakFilm.cleared === 0 && /depth pictures fused/.test(oakFilm.note), JSON.stringify(oakFilm));

    // A rig's OAK camera (remote recording's computers, as remote.html keeps them): a rig here (its own remote recording
    // server, its OAK camera's depth made up: a 10 cm box 60 cm away), found from the page through the app's rig link,
    // its depth pictures got through it (GET /api/depth, with the rig's code), a scan built from them
    const { RemoteRecordServer } = require("../electron/remote-record");
    let rigKey = null;
    const rigDepth = (() => {
      const W = 320, H = 180, f = 256;
      const d = new Uint16Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d[y * W + x] = Math.abs(x - W / 2) < 0.05 * f / 0.6 && Math.abs(y - H / 2) < 0.05 * f / 0.6 ? 600 : 900;
      return { W, H, f, d };
    })();
    const rig = new RemoteRecordServer({
      keyStore: { load: () => rigKey, save: (k) => (rigKey = k) }, page: () => "", ask: async () => ({ ok: true }),
      depth: async (id, widest) => {
        if (id !== "RIG-OAK") throw new Error("That camera isn't running here as an OAK camera.");
        const { W, H, f, d } = rigDepth;
        return { w: W, h: H, fx: f, fy: f, cx: W / 2, cy: H / 2, u: Date.now(), depth: Buffer.from(d.buffer), colour: null, colourW: W, colourH: H, widest };
      },
    });
    await rig.start();
    try {
      rig.setState({ running: true, cameras: [{ index: 0, name: "front", label: "Front OAK", oak: true, videoId: "RIG-OAK" }, { index: 1, name: "cam", label: "Webcam", videoId: "w", videoOnDemand: true }] });
      const rr = await mjs(`(async () => {
        const rigName = "127.0.0.1:${rig.port}";
        const keep = localStorage.getItem("hand-tracker-remote-computers");
        localStorage.setItem("hand-tracker-remote-computers", JSON.stringify([rigName]));
        localStorage.setItem("hand-tracker-remote-key:" + rigName, ${JSON.stringify(rig.key)});
        try {
          const cams = await ModelDepth.rigCameras();
          const frames = [];
          for (let k = 0; k < 6; k++) frames.push(await ModelDepth.grabRig(cams[0].rig, cams[0].i, 640));
          const r = await ModelScan.fuse(frames, { mode: "moves" });
          return { reach: ModelDepth.canReachRigs(), cams, w: frames[0].w, middle: frames[0].depth[90 * 320 + 160], mpu: r.metresPerUnit, size: r.size };
        } finally {
          if (keep == null) localStorage.removeItem("hand-tracker-remote-computers"); else localStorage.setItem("hand-tracker-remote-computers", keep);
          localStorage.removeItem("hand-tracker-remote-key:" + rigName);
        }
      })()`);
      check("...a rig's OAK camera found through the app's rig link (only its OAK camera, not its webcam), its depth pictures got with the rig's code, a scan built from them (a 10 cm square: within 8 mm, its edge pixels left out)",
        rr.reach && rr.cams.length === 1 && rr.cams[0].i === 0 && /Front OAK/.test(rr.cams[0].name) && rr.w === 320 && rr.middle === 600 && rr.mpu === 1 && near(rr.size[0], 0.1, 8) && near(rr.size[1], 0.1, 8), JSON.stringify(rr));
    } finally {
      rig.stop();
    }

    // Built on another computer (model-remote.js: the pictures sent straight to its Hand Tracker, /api/model/...): a
    // computer here (its own remote recording server; its COLMAP + OpenMVS a stand-in that makes a 10 x 6 x 4 box, in
    // centimetres, from the pictures it was sent), offered as a way to build, given 4 pictures (one with its depth),
    // building with progress, the model fetched in pieces and kept; a build it can't do says why
    let pcKey = null;
    const pcGot = { builds: [], finished: [], canceled: [] };
    const pcNow = () => pcGot.builds[pcGot.builds.length - 1];
    const box = (() => {
      const v = [], f = [];
      for (const z of [0, 4]) for (const y of [0, 6]) for (const x of [0, 10]) v.push(`v ${x} ${y} ${z}`);
      for (const q of [[1, 2, 4, 3], [5, 7, 8, 6], [1, 5, 6, 2], [3, 4, 8, 7], [1, 3, 7, 5], [2, 6, 8, 4]]) f.push(`f ${q[0]} ${q[1]} ${q[2]}`, `f ${q[0]} ${q[2]} ${q[3]}`);
      return Buffer.from(`# a 10 x 6 x 4 box\n${v.join("\n")}\n${f.join("\n")}\n`);
    })();
    const pcBuilder = {
      tools: () => ({ ready: true, why: "", canGet: true }),
      start: () => (pcGot.builds.push({ images: [], depth: [] }), "0123456789ab"),
      addImage: async (id, name, bytes) => (pcNow().images.push({ name, size: bytes.length, jpeg: bytes[0] === 0xff && bytes[1] === 0xd8 }), pcNow().images.length),
      addDepth: async (id, n, meta, bytes) => pcNow().depth.push({ n, ...meta, size: bytes.length }),
      build: async (id, onProgress) => {
        for (const p of [0.2, 0.5, 0.8]) {
          onProgress({ stage: "dense", progress: p, message: `Making dense points (${Math.round(p * 100)}%)` });
          await new Promise((r) => setTimeout(r, 700));
        }
        if (pcNow().images.length < 4) throw new Error("COLMAP couldn't work out where the pictures were taken (a stand-in).");
        return { files: [{ name: "model.obj", data: Buffer.concat([box, Buffer.alloc(3 * 1024 * 1024, 0x20)]) }], images: pcNow().images.length, registered: pcNow().images.length, seconds: 75, upright: false,
          metresPerUnit: 0.01, realPoints: 321, realSpread: 0.02 };
      },
      cancel: (id) => pcGot.canceled.push(id),
      finish: (id) => pcGot.finished.push(id),
    };
    const pc = new RemoteRecordServer({ keyStore: { load: () => pcKey, save: (k) => (pcKey = k) }, page: () => "", ask: async () => ({ ok: true }), host: "studio-pc.tailnet.ts.net", model: () => pcBuilder });
    await pc.start();
    try {
      // (only Hand Tracker sends pictures: not as another website's JSON or form would)
      const asWebsite = await new Promise((resolve) => {
        const req = require("http").request({ host: "127.0.0.1", port: pc.port, path: "/api/model/start", method: "POST", agent: false, headers: { "X-Key": pc.key, "Content-Type": "text/plain" } }, (res) => (res.resume(), resolve(res.statusCode)));
        req.on("error", (e) => resolve(`error: ${e.message}`));
        req.end("{}");
      });
      const pr = await mjs(`(async () => {
        const pcName = "127.0.0.1:${pc.port}";
        const keep = localStorage.getItem("hand-tracker-remote-computers");
        localStorage.setItem("hand-tracker-remote-computers", JSON.stringify([pcName]));
        localStorage.setItem("hand-tracker-remote-key:" + pcName, ${JSON.stringify(pc.key)});
        ModelRemote.forget();
        const shot = async (k) => {
          const c = document.createElement("canvas");
          c.width = 64; c.height = 48;
          const g = c.getContext("2d");
          g.fillStyle = "hsl(" + k * 80 + ",60%,50%)";
          g.fillRect(0, 0, 64, 48);
          return { blob: await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9)), width: 64, height: 48 };
        };
        try {
          const ways = await ModelBuild.ways();
          const way = ways.find((w) => /^pc:/.test(w.id));
          const three = [await shot(0), await shot(1), await shot(2)];
          let failed = "";
          try {
            await ModelBuild.build(way.id, three, {});
          } catch (e) {
            failed = e.message;
          }
          const shots = [await shot(0), await shot(1), await shot(2), await shot(3)];
          shots[1].depth = { w: 32, h: 24, data: new Uint16Array(32 * 24).fill(600) };
          const seen = [];
          const r = await ModelBuild.build(way.id, shots, { onProgress: (p) => seen.push(p.stage + " " + Math.round(p.progress * 100)) });
          const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new THREE.Vector3()).toArray();
          ModelView.release(o);
          return { way, failed, mpu: r.metresPerUnit, note: r.note, source: r.source, size: size.map((x) => +x.toFixed(3)), stages: [...new Set(seen.map((s) => s.split(" ")[0]))], last: seen[seen.length - 1] };
        } finally {
          if (keep == null) localStorage.removeItem("hand-tracker-remote-computers"); else localStorage.setItem("hand-tracker-remote-computers", keep);
          localStorage.removeItem("hand-tracker-remote-key:" + pcName);
          ModelRemote.forget();
        }
      })()`);
      const sorted = (a) => [...a].sort((x, y) => x - y);
      check("...built on another computer: its Hand Tracker offered as a way (\"On studio-pc\"), the pictures sent straight to it with its code (4, one with its depth), its build's progress shown, its model fetched in pieces (3 MB) and kept at its real size; one it couldn't build says why; nothing sent as another website's would be",
        asWebsite === 403 && pr.way && pr.way.label === "On studio-pc (COLMAP + OpenMVS)" && pr.way.ready && /couldn't work out where the pictures were taken/.test(pr.failed) &&
          pcGot.builds.length === 2 && pcGot.builds[0].images.length === 3 && pcGot.builds[1].images.length === 4 && pcGot.builds[1].images.every((i) => i.jpeg) &&
          pcGot.builds[1].depth.length === 1 && pcGot.builds[1].depth[0].n === 2 && pcGot.builds[1].depth[0].w === 32 && pcGot.builds[1].depth[0].colourW === 64 && pcGot.builds[1].depth[0].size === 32 * 24 * 2 &&
          pr.mpu === 0.01 && pr.source === "colmap" && /4 of 4 pictures used/.test(pr.note) && /321 points measured/.test(pr.note) &&
          JSON.stringify(sorted(pr.size)) === JSON.stringify([4, 6, 10]) && ["send", "dense", "fetch"].every((s) => pr.stages.includes(s)) && pcGot.finished.length >= 2,
        JSON.stringify({ asWebsite, pr, got: { builds: pcGot.builds.map((b) => ({ images: b.images.length, depth: b.depth })), finished: pcGot.finished.length, canceled: pcGot.canceled.length } }));
    } finally {
      pc.stop();
    }

    // Built on an Android phone itself (the user, 2026-12-10: "Native COLMAP on Android"): the app's Photogrammetry plugin
    // (PhotogrammetryPlugin.java: COLMAP + OpenMVS in the app) a stand-in here, as the app has it, making the 10 x 6 x 4
    // box: offered as "This phone", its pictures handed over one by one (JPEGs), its progress shown, the model read from
    // where the app wrote it and kept, its folder deleted after; a phone app without the tools doesn't offer it
    const ph = await mjs(`(async () => {
      const keep = { cap: window.Capacitor, build: window.ModelBuild };
      const got = { images: [], finished: [], listeners: [] };
      const obj = ${JSON.stringify(box.toString("latin1"))};
      const fake = (ready) => ({
        tools: async () => ({ ready, why: ready ? "" : "COLMAP and OpenMVS aren't in this build of the app for this phone's processor" }),
        start: async () => ({ id: "0123456789ab" }),
        addImage: async ({ id, name, data }) => { const b = atob(data); got.images.push({ id, name, jpeg: b.charCodeAt(0) === 0xff && b.charCodeAt(1) === 0xd8 }); },
        build: async ({ id }) => {
          for (const p of [0.3, 0.6, 0.9]) for (const l of got.listeners) l({ id, stage: "dense", progress: p, message: "OpenMVS: each picture's depth" });
          return { ok: true, files: [{ name: "model.obj", path: "/data/user/0/com.handtracker.models/cache/photogrammetry/0123456789ab/dense/model.obj" }], images: got.images.length, registered: got.images.length, seconds: 600, upright: false };
        },
        finish: async ({ id }) => got.finished.push(id),
        cancel: async () => {},
        addListener: (ev, cb) => (got.listeners.push(cb), Promise.resolve({ remove: () => (got.listeners = got.listeners.filter((x) => x !== cb)) })),
      });
      const read = [];
      const as = async (plugin) => {
        window.Capacitor = { isNativePlatform: () => true, Plugins: { Photogrammetry: plugin }, convertFileSrc: (u) => (read.push(u), URL.createObjectURL(new Blob([obj]))) };
        (0, eval)(await (await fetch("model-build.js", { cache: "no-store" })).text());
      };
      const shot = async (k) => {
        const c = document.createElement("canvas");
        c.width = 64; c.height = 48;
        const g = c.getContext("2d");
        g.fillStyle = "hsl(" + k * 80 + ",60%,50%)";
        g.fillRect(0, 0, 64, 48);
        return { blob: await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9)), width: 64, height: 48 };
      };
      try {
        await as(fake(false));
        const without = (await ModelBuild.ways()).find((w) => w.id === "phone");
        await as(fake(true));
        const way = (await ModelBuild.ways()).find((w) => w.id === "phone");
        const seen = [];
        const r = await ModelBuild.build("phone", [await shot(0), await shot(1), await shot(2), await shot(3)], { onProgress: (p) => seen.push(p.stage) });
        const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new THREE.Vector3()).toArray();
        ModelView.release(o);
        return { without, way, images: got.images, finished: got.finished, read, note: r.note, source: r.source, size: size.map((x) => +x.toFixed(3)), stages: [...new Set(seen)], listeners: got.listeners.length };
      } finally {
        window.Capacitor = keep.cap;
        window.ModelBuild = keep.build;
      }
    })()`);
    check("...built on an Android phone itself (its app's COLMAP + OpenMVS, a stand-in here): offered as \"This phone\", its 4 pictures handed over (JPEGs), its progress shown, the model read from where the app wrote it and kept (the box), its folder deleted after; a phone app without them shows why",
      ph.way && ph.way.label === "This phone (COLMAP + OpenMVS, in the app)" && ph.way.ready && ph.without && !ph.without.ready && /aren't in this build/.test(ph.without.why) &&
        ph.images.length === 4 && ph.images.every((i) => i.jpeg && i.id === "0123456789ab") && /^picture0001\.jpg$/.test(ph.images[0].name) &&
        ph.read.length === 1 && /^file:\/\/\/data\/user\/0\/.*model\.obj$/.test(ph.read[0]) && ph.finished.includes("0123456789ab") && ph.source === "colmap" &&
        /4 of 4 pictures used, on this phone, in 10 min\./.test(ph.note) && JSON.stringify([...ph.size].sort((x, y) => x - y)) === JSON.stringify([4, 6, 10]) &&
        ["send", "dense"].every((s) => ph.stages.includes(s)) && ph.listeners === 0,
      JSON.stringify(ph));

    // Gaussian splats built on the phone (the user, 2026-12-10: "start on the phone splats", "Brush in the app", the
    // result "Both"): the plugin a stand-in here, as the app has it, its "splats" (a 20 cm cube's surface on a table,
    // made here) with COLMAP's cameras round it (24, upright: y down) read from where the app wrote them; a mesh made from
    // the splats, stood, its table left out, the splats kept in the GLB with it (those round the cube) and drawn as
    // splats in the viewer; the steps chosen reach the plugin
    const sp = await mjs(`(async () => {
      const keep = { cap: window.Capacitor, build: window.ModelBuild };
      const got = { asked: null, finished: [] };
      // the splats: 3D Gaussian splatting's PLY
      const SH0 = 0.28209479177387814, pts = [];
      const add = (p, c, s) => pts.push({ p, c, s });
      for (let a = 0; a < 20; a++) for (let b = 0; b < 20; b++) {
        const u = -0.095 + a * 0.01, v = -0.095 + b * 0.01;
        add([u, -0.2, v], [0.9, 0.2, 0.2], [0.008, 0.008, 0.008]);
        add([u, v - 0.1, -0.1], [0.2, 0.8, 0.2], [0.008, 0.008, 0.008]);
        add([u, v - 0.1, 0.1], [0.2, 0.2, 0.9], [0.008, 0.008, 0.008]);
        add([-0.1, u - 0.1, v], [0.9, 0.9, 0.2], [0.008, 0.008, 0.008]);
        add([0.1, u - 0.1, v], [0.2, 0.9, 0.9], [0.008, 0.008, 0.008]);
      }
      for (let x = -0.45; x <= 0.45; x += 0.015) for (let z = -0.45; z <= 0.45; z += 0.015) {
        if (Math.hypot(x, z) < 0.45 && (Math.abs(x) > 0.1 || Math.abs(z) > 0.1)) add([x, 0, z], [0.5, 0.5, 0.5], [0.01, 0.0008, 0.01]);
      }
      const props = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
      const head = new TextEncoder().encode("ply\\nformat binary_little_endian 1.0\\nelement vertex " + pts.length + "\\n" + props.map((p) => "property float " + p).join("\\n") + "\\nend_header\\n");
      const f = new Float32Array(pts.length * props.length);
      pts.forEach((t, i) => f.set([...t.p, ...t.c.map((c) => (c - 0.5) / SH0), Math.log(0.95 / 0.05), ...t.s.map(Math.log), 1, 0, 0, 0], i * props.length));
      const ply = new Uint8Array(head.length + f.byteLength);
      ply.set(head);
      ply.set(new Uint8Array(f.buffer), head.length);
      // COLMAP's cameras.bin (one PINHOLE camera) and images.bin (24 pictures looking at the cube from round it)
      const cams = new DataView(new ArrayBuffer(8 + 24 + 32));
      cams.setBigUint64(0, 1n, true); cams.setInt32(8, 1, true); cams.setInt32(12, 1, true);
      cams.setBigUint64(16, 160n, true); cams.setBigUint64(24, 120n, true);
      [150, 150, 80, 60].forEach((v, k) => cams.setFloat64(32 + 8 * k, v, true));
      const ims = new DataView(new ArrayBuffer(8 + 24 * (64 + 2 + 8)));
      ims.setBigUint64(0, 24n, true);
      let o = 8;
      for (let k = 0; k < 24; k++) {
        const ang = (k % 12) * Math.PI / 6, hgt = k < 12 ? -0.55 : -0.3, C = [Math.cos(ang), hgt, Math.sin(ang)], tgt = [0, -0.1, 0];
        const nz = [0, 1, 2].map((i) => tgt[i] - C[i]), lz = Math.hypot(...nz), z = nz.map((x) => x / lz);
        const xr = [1 * z[2] - 0 * z[1], 0 * z[0] - 0 * z[2], 0 * z[1] - 1 * z[0]], lx = Math.hypot(...xr), x = xr.map((v) => v / lx);
        const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
        const R = [...x, ...y, ...z], t = [0, 1, 2].map((r) => -(R[r * 3] * C[0] + R[r * 3 + 1] * C[1] + R[r * 3 + 2] * C[2]));
        const tr = R[0] + R[4] + R[8];
        let q;
        if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [0.25 * s, (R[7] - R[5]) / s, (R[2] - R[6]) / s, (R[3] - R[1]) / s]; }
        else if (R[0] > R[4] && R[0] > R[8]) { const s = Math.sqrt(1 + R[0] - R[4] - R[8]) * 2; q = [(R[7] - R[5]) / s, 0.25 * s, (R[1] + R[3]) / s, (R[2] + R[6]) / s]; }
        else if (R[4] > R[8]) { const s = Math.sqrt(1 + R[4] - R[0] - R[8]) * 2; q = [(R[2] - R[6]) / s, (R[1] + R[3]) / s, 0.25 * s, (R[5] + R[7]) / s]; }
        else { const s = Math.sqrt(1 + R[8] - R[0] - R[4]) * 2; q = [(R[3] - R[1]) / s, (R[2] + R[6]) / s, (R[5] + R[7]) / s, 0.25 * s]; }
        ims.setUint32(o, k + 1, true);
        q.forEach((v, i) => ims.setFloat64(o + 4 + 8 * i, v, true));
        t.forEach((v, i) => ims.setFloat64(o + 36 + 8 * i, v, true));
        ims.setUint32(o + 60, 1, true);
        ims.setUint8(o + 64, 65); ims.setUint8(o + 65, 0);
        ims.setBigUint64(o + 66, 0n, true);
        o += 74;
      }
      const files = { "splats.ply": ply, "cameras.bin": new Uint8Array(cams.buffer), "images.bin": new Uint8Array(ims.buffer) };
      const plugin = {
        tools: async () => ({ ready: true, why: "", splats: true }),
        start: async () => ({ id: "0123456789ab" }),
        addImage: async () => {},
        build: async ({ id, splats }) => {
          got.asked = splats;
          const at = "/data/user/0/com.handtracker.models/cache/photogrammetry/" + id;
          return { ok: true, splats: at + "/splats/splats.ply", cameras: at + "/dense/sparse/0/cameras.bin", views: at + "/dense/sparse/0/images.bin", steps: splats, images: 4, registered: 4, seconds: 1800, upright: true };
        },
        finish: async ({ id }) => got.finished.push(id),
        cancel: async () => {},
        addListener: () => Promise.resolve({ remove: () => {} }),
      };
      window.Capacitor = { isNativePlatform: () => true, Plugins: { Photogrammetry: plugin }, convertFileSrc: (u) => URL.createObjectURL(new Blob([files[u.split("/").pop()]])) };
      (0, eval)(await (await fetch("model-build.js", { cache: "no-store" })).text());
      const shot = async (k) => {
        const c = document.createElement("canvas");
        c.width = 64; c.height = 48;
        c.getContext("2d").fillRect(0, 0, 64, 48);
        return { blob: await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9)), width: 64, height: 48 };
      };
      try {
        const way = (await ModelBuild.ways()).find((w) => w.id === "phone");
        const r = await ModelBuild.build("phone", [await shot(0), await shot(1), await shot(2), await shot(3)], { splats: 5000 });
        const o2 = await ModelView.load(r.glb);
        let mesh = null, points = 0;
        o2.traverse((x) => { if (x.isMesh) mesh = x; if (x.isPoints) points = x.geometry.getAttribute("position").count; });
        const mb = new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute("position"));
        const has = ModelSplat.has(o2);
        ModelSplat.show(o2, "splats");
        let drawn = false, meshShown = true;
        o2.traverse((x) => { if (x.name === "splats (drawn)" && x.visible) drawn = true; if (x === mesh) meshShown = x.visible; });
        ModelView.release(o2);
        return { way, asked: got.asked, finished: got.finished, note: r.note, source: r.source, has, drawn, meshShown, points, total: pts.length, cube: 2000,
          size: mb.getSize(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)), bottom: +mb.min.y.toFixed(3) };
      } finally {
        window.Capacitor = keep.cap;
        window.ModelBuild = keep.build;
      }
    })()`, 240000);
    check("...built as Gaussian splats on the phone (Brush in the app, a stand-in here: a 20 cm cube's splats on a table, 24 cameras): the steps chosen reach it, a mesh made from the splats (the cube, 20 cm a side, its table left out, standing on the origin), the splats kept in its GLB (those round the cube) and drawn as splats, the mesh hidden",
      sp.way && sp.way.splats === true && sp.asked === 5000 && sp.finished.includes("0123456789ab") && sp.source === "colmap" && sp.has && sp.drawn && sp.meshShown === false &&
        sp.points >= 0.9 * sp.cube && sp.points < 0.6 * sp.total && sp.size.every((x) => Math.abs(x - 0.2) < 0.04) && Math.abs(sp.bottom) < 0.01 &&
        /4 of 4 pictures used, [\d,]+ splats \(5,000 steps\), on this phone, in 30 min\. The table it stood on was left out\./.test(sp.note),
      JSON.stringify(sp));

    // Built through Cluster (model-cluster.js: "through Cluster otherwise", when no computer can be reached straight):
    // Cluster's real service, two devices simulated here (one keeps the job list; the other has COLMAP and OpenMVS, its
    // stand-in making a box as wide as there were pictures, in centimetres), offered as a way, its pictures zipped and
    // sent, built there, its model fetched back and kept at its real size (one picture came with its depth)
    const pyCmd = [process.env.PYTHON, "python", "python3"].find((c) => c && require("child_process").spawnSync(c, ["--version"]).status === 0);
    const clusterRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ht-model-cluster-"));
    const [kPort, bPort] = [47930 + Math.floor(Math.random() * 50), 47990 + Math.floor(Math.random() * 50)];
    const members = pyCmd ? [["keeper", kPort, bPort, {}], ["builder", bPort, kPort, { HT_CLUSTER_SIM_PHOTOGRAMMETRY: "1" }]].map(([name, p, other, extra]) =>
      require("child_process").spawn(pyCmd, [path.join(__dirname, "..", "cluster", "node", "ht_cluster.py"), "--simulate", "--port", String(p)], {
        env: { ...process.env, HT_CLUSTER_SIM_NAME: name, HT_CLUSTER_SIM_PEERS: `127.0.0.1:${other}`, HT_CLUSTER_STATE: path.join(clusterRoot, `state-${name}`),
          HT_CLUSTER_JOBS_DIR: path.join(clusterRoot, `jobs-${name}`), PYTHONDONTWRITEBYTECODE: "1", HT_CLUSTER_SIM_FAST: "1", ...extra },
        stdio: "ignore",
      })) : [];
    const keepNodes = [process.env.HT_CLUSTER_NODES, process.env.HT_CLUSTER_ONLY];
    try {
      const askNode = (p, method, where, body) => new Promise((resolve) => {
        const data = body ? Buffer.from(JSON.stringify(body)) : null;
        const req = require("http").request({ host: "127.0.0.1", port: p, path: where, method, agent: false, headers: { "X-HT-Cluster": "1", ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (res) => {
          let b = "";
          res.on("data", (c) => (b += c));
          res.on("end", () => { try { resolve(JSON.parse(b)); } catch { resolve({}); } });
        });
        req.on("error", () => resolve({}));
        if (data) req.write(data);
        req.end();
      });
      for (const p of pyCmd ? [kPort, bPort] : []) {
        for (let t = 0; t < 100 && !(await askNode(p, "GET", "/api/node")).name; t++) await new Promise((r) => setTimeout(r, 200));
        await askNode(p, "POST", "/api/settings", { module: "jobs", key: "withCameras", value: true });
      }
      if (pyCmd) await askNode(kPort, "POST", "/api/settings", { module: "jobs", key: "home", value: true });
      process.env.HT_CLUSTER_NODES = `127.0.0.1:${kPort},127.0.0.1:${bPort}`;
      process.env.HT_CLUSTER_ONLY = "1";
      const cr = pyCmd ? await mjs(`(async () => {
        const shot = async (k) => {
          const c = document.createElement("canvas");
          c.width = 64; c.height = 48;
          const g = c.getContext("2d");
          g.fillStyle = "hsl(" + k * 70 + ",60%,50%)";
          g.fillRect(0, 0, 64, 48);
          return { blob: await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9)), width: 64, height: 48 };
        };
        const keep = localStorage.getItem("hand-tracker-remote-computers");
        localStorage.setItem("hand-tracker-remote-computers", "[]"); // (no computer reached straight: through Cluster)
        ModelRemote.forget();
        ModelCluster.forget();
        try {
          let ready = null;
          for (let t = 0; t < 40 && !(ready && ready.ok); t++) { ModelCluster.forget(); ready = await ModelCluster.ready(); if (!ready.ok) await new Promise((r) => setTimeout(r, 500)); }
          const way = (await ModelBuild.ways()).find((w) => w.id === "cluster");
          const shots = [await shot(0), await shot(1), await shot(2), await shot(3), await shot(4), await shot(5), await shot(6)];
          shots[2].depth = { w: 8, h: 6, data: new Uint16Array(48).fill(700) };
          const seen = [];
          const r = await ModelBuild.build("cluster", shots, { onProgress: (p) => seen.push(p.stage) });
          const o = await ModelView.load(r.glb), size = ModelView.box(o).getSize(new THREE.Vector3()).toArray();
          ModelView.release(o);
          return { ready, way, mpu: r.metresPerUnit, note: r.note, size: size.map((x) => +x.toFixed(3)), stages: [...new Set(seen)] };
        } finally {
          if (keep == null) localStorage.removeItem("hand-tracker-remote-computers"); else localStorage.setItem("hand-tracker-remote-computers", keep);
          ModelCluster.forget();
        }
      })()`) : { skipped: "no Python 3 here" };
      const jobsLeft = pyCmd ? ((await askNode(kPort, "POST", "/api/action", { module: "jobs", action: "list", args: {} })).jobs || []).length : 0;
      check("...built through Cluster when no computer can be reached straight: offered (on the device with COLMAP and OpenMVS), its 7 pictures (one with its depth) zipped and sent to the device keeping the job list, built by the other, its model fetched back at its real size, its job taken off the list",
        cr.skipped ? true : cr.ready.ok && cr.ready.builders.join() === "builder" && cr.way && cr.way.ready && /Through Cluster, on builder/.test(cr.way.label) && cr.mpu === 0.01 &&
          /Built on builder, through Cluster/.test(cr.note) && JSON.stringify([...cr.size].sort((a, b) => a - b)) === JSON.stringify([4, 6, 7]) && ["send", "build", "fetch"].every((s) => cr.stages.includes(s)) && jobsLeft === 0,
        JSON.stringify({ cr, jobsLeft }));
      // On a phone (the app's Cluster plugin), which knows only the device it was set up with: the computer that builds
      // found through that one's list of Cluster's devices (the user, 2026-12-05: "my computer isn't showing up as an
      // option, it's cluster choice is greyed out": the phone asked only the Pis it knew)
      const onPhone = pyCmd ? await (async () => {
        const store = { clusterPis: JSON.stringify({ keeper: { target: `127.0.0.1:${kPort}` } }) };
        const request = ({ target, method, path: where, body }) => new Promise((resolve, reject) => {
          const data = body ? Buffer.from(body) : null;
          const req = require("http").request({ host: target.split(":")[0], port: Number(target.split(":")[1]), path: where, method, agent: false, headers: { "X-HT-Cluster": "1", ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (res) => {
            let b = "";
            res.on("data", (c) => (b += c));
            res.on("end", () => resolve({ status: res.statusCode, type: String(res.headers["content-type"] || ""), body: b }));
          });
          req.on("error", reject);
          if (data) req.write(data);
          req.end();
        });
        const win = { Capacitor: { isNativePlatform: () => true, Plugins: { Cluster: { request } } }, localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => (store[k] = String(v)) },
          setTimeout, clearTimeout, btoa: (s) => Buffer.from(s, "binary").toString("base64"), atob: (s) => Buffer.from(s, "base64").toString("binary") };
        require("vm").runInNewContext(fs.readFileSync(path.join(__dirname, "..", "model-cluster.js"), "utf8"), { window: win, ...win });
        let ready = null;
        for (let t = 0; t < 40 && !(ready && ready.ok); t++) { win.ModelCluster.forget(); ready = await win.ModelCluster.ready(); if (!ready.ok) await new Promise((r) => setTimeout(r, 500)); }
        return ready;
      })() : { skipped: "no Python 3 here" };
      check("...and on a phone, which knows only the device it was set up with: the computer with COLMAP and OpenMVS found through that device's list of Cluster's devices, so building through Cluster is offered there too, on builder",
        onPhone.skipped ? true : onPhone.ok && onPhone.builders.join() === "builder" && onPhone.home && onPhone.home.name === "keeper", JSON.stringify(onPhone));
    } finally {
      for (const m of members) m.kill();
      if (keepNodes[0] === undefined) delete process.env.HT_CLUSTER_NODES; else process.env.HT_CLUSTER_NODES = keepNodes[0];
      if (keepNodes[1] === undefined) delete process.env.HT_CLUSTER_ONLY; else process.env.HT_CLUSTER_ONLY = keepNodes[1];
    }

    // The main page: the model in the 3D view, lined up by touch (a depth camera's fingertips, made up)
    const m = await js(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const sel = document.getElementById("model3d");
      for (let t = 0; t < 50 && ![...sel.options].some((o) => o.value === ${JSON.stringify(r.boxId)}); t++) await sleep(100);
      sel.value = ${JSON.stringify(r.boxId)}; sel.dispatchEvent(new Event("change"));
      for (let t = 0; t < 50 && !Hand3D.getPlacement(); t++) await sleep(100);
      const out = { first: Hand3D.getPlacement(), shape: document.getElementById("shape3d").value, tools: !document.getElementById("modelTools").hidden };
      const marks = [[0.05, 0.05, 0.05], [-0.05, 0.05, 0.05], [0.05, -0.05, 0.05], [0.05, 0.05, -0.05]];
      await ModelLibrary.update(${JSON.stringify(r.boxId)}, { marks, metresPerUnit: null });
      sel.value = ""; sel.dispatchEvent(new Event("change")); await sleep(200);
      sel.value = ${JSON.stringify(r.boxId)}; sel.dispatchEvent(new Event("change")); await sleep(800);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, 0.52, 0)), s = 0.9, t0 = new THREE.Vector3(0.1, -0.05, 0.7);
      const truth = marks.map((p) => new THREE.Vector3().fromArray(p).multiplyScalar(s).applyQuaternion(q).add(t0).toArray());
      const w = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 })); w[8] = { x: 0.02, y: -0.09, z: 0.01 };
      const at = (tip, noise) => [{ handedness: "Right", worldLandmarks: w, distance: [(tip[0] - 0.02 + (Math.random() - 0.5) * noise) * 1000, (tip[1] + 0.09 + (Math.random() - 0.5) * noise) * 1000, (tip[2] - 0.01 + (Math.random() - 0.5) * noise) * 1000] }];
      const cam = HandTracker.getCamera();
      document.getElementById("modelTouch").click();
      for (const tip of truth) {
        const t1 = performance.now();
        while (performance.now() - t1 < 1100) { ModelPlace.update(at(tip, 0.004), cam); await sleep(30); }
        for (let k = 0; k < 5; k++) { ModelPlace.update(at([tip[0], tip[1] - 0.08, tip[2]], 0), cam); await sleep(30); }
      }
      await sleep(400);
      const p = Hand3D.getPlacement();
      const got = marks.map((mk) => new THREE.Vector3().fromArray(mk).multiplyScalar(p.scale).applyQuaternion(new THREE.Quaternion().fromArray(p.quaternion)).add(new THREE.Vector3().fromArray(p.position)));
      out.errorMm = Math.max(...got.map((g, i) => g.distanceTo(new THREE.Vector3().fromArray(truth[i])))) * 1000;
      out.note = document.getElementById("modelNote").textContent;
      out.kept = !!((await ModelLibrary.get(${JSON.stringify(r.boxId)})).placements || {})[Object.keys((await ModelLibrary.get(${JSON.stringify(r.boxId)})).placements || {})[0]];
      out.scene = ModelPlace.sceneInfo();
      sel.value = ""; sel.dispatchEvent(new Event("change"));
      return out;
    })()`);
    check("Main page: the model shown in the 3D view in front of the camera, hands at real size, its tools offered", m.first && Math.abs(m.first.position[2] - 0.6) < 0.2 && m.shape === "real" && m.tools, JSON.stringify(m.first));
    check("...lined up by touching 4 marked spots (a depth camera's fingertips, 4 mm of jitter): within 1 mm, kept with the model, recorded with takes",
      m.errorMm < 1 && /Lined up/.test(m.note) && m.kept && m.scene && m.scene.id === r.boxId && Math.abs(m.scene.placement.scale - 0.9) < 0.01, JSON.stringify(m));

    // A Kinect (the user, 2026-12-02: "Make sure it works with the Kinect too": all four depth features, both Kinects,
    // here and on a rig; the checks' stand-in Kinect: a box 850 mm away in the middle of its picture, a wall 2 m behind)
    process.env.HAND_TRACKER_KINECT_SIMULATE = "1";
    let km, kf, kf360;
    try {
      // As Hand Tracker's camera: offered, its hands found in its pictures with their distance and their index
      // fingertip's from its depth (the hand model stood in for, on the box), its depth there to line a model up by itself
      km = await js(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
        const sel = document.getElementById("cameraSelect"), before = sel.value;
        await KinectSource.list();
        navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
        const offered = !!(await until(() => [...sel.options].some((o) => o.value === "__kinect:SIMULATED-KINECT"), 5000));
        sel.value = "__kinect:SIMULATED-KINECT"; sel.dispatchEvent(new Event("change"));
        const running = !!(await until(() => KinectSource.isActive() && HandTracker.getCamera().width === 960, 20000));
        const note = document.getElementById("sourceNote") ? document.getElementById("sourceNote").textContent : "";
        const T = [[0,0],[-.04,-.03],[-.08,-.07],[-.11,-.1],[-.13,-.13],[-.035,-.12],[-.04,-.17],[-.043,-.2],[-.045,-.23],[0,-.125],[0,-.18],[0,-.215],[0,-.245],[.03,-.115],[.035,-.165],[.038,-.195],[.04,-.22],[.055,-.1],[.065,-.135],[.07,-.16],[.075,-.18]];
        const realSend = Hands.prototype.send;
        Hands.prototype.send = async function () {
          HandTracker._processResults({ multiHandLandmarks: [T.map(([x, y]) => ({ x: 0.5 + x * 0.6, y: 0.56 + y * 0.6, z: 0 }))], multiHandedness: [{ label: "Left", score: 0.95 }] });
        };
        let hand = null;
        HandTracker.onHandLandmarks((d) => { if (KinectSource.isActive() && d.hands && d.hands[0] && d.hands[0].tipDistance) hand = d.hands[0]; });
        await until(() => hand, 10000);
        Hands.prototype.send = realSend;
        const tip = hand ? Hand3D.fingertip(hand) : null;
        const frame = await ModelDepth.grabKinect(320, KinectSource.id());
        // (lining up by itself: the model chosen, then its button; the Kinect's depth measured, not "pick a depth camera")
        const m3 = document.getElementById("model3d");
        m3.value = ${JSON.stringify(r.boxId)}; m3.dispatchEvent(new Event("change"));
        await until(() => Hand3D.getPlacement(), 5000);
        document.getElementById("modelAuto").click();
        const autoNote = await until(() => { const t = document.getElementById("modelNote").textContent; return /Lined up by itself|didn't fit well|couldn't be lined up|pick/.test(t) ? t : null; }, 30000);
        m3.value = ""; m3.dispatchEvent(new Event("change"));
        sel.value = before; sel.dispatchEvent(new Event("change"));
        const stopped = !!(await until(async () => !KinectSource.isActive() && !(await desktop.kinect.running()).length, 8000));
        return { offered, running, note, distance: hand && hand.distance, tipDistance: hand && hand.tipDistance, tip, frame: { w: frame.w, h: frame.h, fx: +frame.fx.toFixed(2), middle: frame.depth[(frame.h >> 1) * frame.w + (frame.w >> 1)], colour: !!frame.colour },
          autoNote, stopped };
      })()`);
      // Filmed with in 3D Models (one started there): its depth pictures kept with its camera's focal length, a scan offered
      const filmKinect = (id) => mjs(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
        const $ = (id) => document.getElementById(id);
        ModelCapture.clear();
        $("buildStrip").innerHTML = "";
        $("buildBtn").click();
        const offered = !!(await until(() => [...$("buildCamera").options].some((o) => o.value === "kinect:${id}"), 5000));
        $("buildCamera").value = "kinect:${id}";
        $("buildFilm").click();
        await until(() => ModelCapture.depthFrames().length >= 6, 20000);
        const running = await desktop.kinect.running();
        const d = ModelCapture.depthFrames()[0] || {};
        const note = $("buildNote").textContent;
        $("buildFilm").click();
        await sleep(700);
        const after = await desktop.kinect.running();
        await until(() => $("buildWith").value === "scan", 5000);
        const out = { offered, frames: ModelCapture.depthFrames().length, w: d.w, h: d.h, fx: d.fx && +d.fx.toFixed(2), middle: d.depth && d.depth[(d.h >> 1) * d.w + (d.w >> 1)], running, after, way: $("buildWith").value, note };
        ModelCapture.clear();
        $("buildStrip").innerHTML = "";
        $("buildBtn").click();
        return out;
      })()`);
      kf = await filmKinect("SIMULATED-KINECT");
      process.env.HAND_TRACKER_KINECT_SIMULATE = "360";
      kf360 = await filmKinect("360-SIMULATED360");
    } finally {
      delete process.env.HAND_TRACKER_KINECT_SIMULATE;
    }
    check("Kinect as Hand Tracker's camera: offered and started, its hands' distance and index fingertip measured from its depth (850 mm, on the box), its depth there to line a model up by itself; let go when another camera's chosen",
      km.offered && km.running && /Kinect for Xbox One/.test(km.note) && km.distance && km.distance[2] === 850 && km.tipDistance && km.tipDistance[2] === 850 && km.tip && Math.abs(km.tip[2] - 0.85) < 1e-9 &&
        km.frame.w === 240 && km.frame.middle === 850 && km.frame.colour && /Lined up by itself|didn't fit well/.test(km.autoNote) && km.stopped, JSON.stringify(km));
    check("...filmed with in 3D Models (Xbox One: one started there, its depth map 480 x 270 lined up with its 960 x 540 picture; Xbox 360: 320 x 240), a depth scan offered, the Kinect stopped with the filming",
      [kf, kf360].every((k) => k.offered && k.frames >= 6 && k.middle === 850 && k.running.length === 1 && k.after.length === 0 && k.way === "scan" && /Kinect and its depth/.test(k.note)) &&
        kf.w === 480 && kf.h === 270 && kf.fx === 270.34 && kf360.w === 320 && kf360.h === 240 && kf360.fx === 262.5 && /70 cm/.test(kf.note) && /a metre/.test(kf360.note), JSON.stringify({ kf, kf360 }));

    // A rig's Kinect: its depth pictures by its tile's depthId (kept off the rig's page), found from the page as a
    // depth camera and got through the rig link
    let kRigKey = null;
    const kRig = new RemoteRecordServer({
      keyStore: { load: () => kRigKey, save: (k) => (kRigKey = k) }, page: () => "", ask: async () => ({ ok: true }),
      depth: async (id, widest) => {
        if (id !== "kinect:RIG-KINECT") throw new Error("That camera isn't running here as an OAK camera.");
        const W = 480, H = 270, d = new Uint16Array(W * H).fill(1500);
        return { w: W, h: H, fx: 270.34, fy: 270.34, cx: 239.75, cy: 134.75, u: Date.now(), depth: Buffer.from(d.buffer), colour: null, colourW: 960, colourH: 540, widest };
      },
    });
    await kRig.start();
    try {
      kRig.setState({ running: true, cameras: [{ index: 0, name: "head", label: "Kinect for Xbox One", kinect: true, depthId: "kinect:RIG-KINECT" }, { index: 1, name: "cam", label: "Webcam", videoId: "w", videoOnDemand: true }] });
      const state = await new Promise((resolve) => require("http").get({ host: "127.0.0.1", port: kRig.port, path: "/api/state", agent: false, headers: { "X-Key": kRig.key } }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve(JSON.parse(b)));
      }).on("error", () => resolve({})));
      const kr = await mjs(`(async () => {
        const rigName = "127.0.0.1:${kRig.port}";
        const keep = localStorage.getItem("hand-tracker-remote-computers");
        localStorage.setItem("hand-tracker-remote-computers", JSON.stringify([rigName]));
        localStorage.setItem("hand-tracker-remote-key:" + rigName, ${JSON.stringify(kRig.key)});
        try {
          const cams = await ModelDepth.rigCameras();
          const f = await ModelDepth.grabRig(cams[0].rig, cams[0].i, 640);
          return { cams, w: f.w, h: f.h, colourW: f.colourW, middle: f.depth[135 * 480 + 240] };
        } finally {
          if (keep == null) localStorage.removeItem("hand-tracker-remote-computers"); else localStorage.setItem("hand-tracker-remote-computers", keep);
          localStorage.removeItem("hand-tracker-remote-key:" + rigName);
        }
      })()`);
      check("...a rig's Kinect: found as a depth camera through the app's rig link (not its webcam), its depth pictures got by its tile's depthId, which its page isn't sent",
        kr.cams.length === 1 && kr.cams[0].kinect && kr.cams[0].i === 0 && kr.w === 480 && kr.h === 270 && kr.colourW === 960 && kr.middle === 1500 &&
          Array.isArray(state.cameras) && state.cameras[0].kinect && !("depthId" in state.cameras[0]), JSON.stringify({ kr, state: state.cameras }));
    } finally {
      kRig.stop();
    }

    // A take recorded with it, played inside it in the Recording Converter
    await viewerWin.loadURL("app://hand-tracker/viewer.html");
    const v = await withLimit(viewerWin.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const shape = [[0,0,0],[0.03,-0.02,0],[0.05,-0.04,0],[0.06,-0.06,0],[0.07,-0.08,0],[0.02,-0.08,0],[0.02,-0.11,0],[0.02,-0.13,0],[0.02,-0.15,0],[0,-0.085,0],[0,-0.12,0],[0,-0.14,0],[0,-0.16,0],[-0.02,-0.08,0],[-0.02,-0.11,0],[-0.02,-0.13,0],[-0.02,-0.145,0],[-0.04,-0.07,0],[-0.04,-0.095,0],[-0.04,-0.11,0],[-0.04,-0.12,0]];
      const frames = [], ee = [], pq = [];
      for (let i = 0; i < 60; i++) { frames.push({ frame_index: i, t: i / 30, joints: shape.map((p) => ({ position: p, orientation: [0, 0, 0, 1] })), world_joints: shape, distance_mm: [-150 + i * 4, 60, 650] }); ee.push([i / 30, 0.5, 0.5, 0]); pq.push([i / 30, 0, 0, 0, 1]); }
      const take = { format_version: 2, frame_rate: 30, duration: 59 / 30, display_mirrored: true, image_size: [1280, 720],
        hands: [{ handedness: "Right", frame_rate: 30, frames, trajectories: { end_effector: ee, palm_orientation: pq }, task_segments: [] }],
        scene_model: ${JSON.stringify(m.scene)}, notes: [] };
      await RecordingViewer.openBytes("take-with-box.json", new TextEncoder().encode(JSON.stringify(take)).buffer);
      for (let t = 0; t < 50 && !/Inside/.test((document.getElementById("take3dNote") || {}).textContent || ""); t++) await sleep(100);
      return { note: (document.getElementById("take3dNote") || {}).textContent || "", model: (document.getElementById("take3dModel") || {}).value || "", canvas: !!document.querySelector("#take3d canvas"), placement: Hand3D.getPlacement() };
    })()`, true), "the Recording Converter's 3D playback");
    check("Recording Converter: a take recorded with the model played in 3D inside it, where it was then", v.canvas && v.model === r.boxId && /Inside box/.test(v.note) && v.placement && Math.abs(v.placement.scale - m.scene.placement.scale) < 1e-6, JSON.stringify(v));
  } finally {
    win.destroy();
    viewerWin.destroy();
  }
}

async function checkViewer(jsonPath, files) {
  const win = new BrowserWindow({
    show: false, width: 920, height: 1600,
    webPreferences: { preload: path.join(__dirname, "..", "electron", "preload.js"), sandbox: true, contextIsolation: true },
  });
  await win.loadURL("app://hand-tracker/viewer.html");
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const jsonText = fs.readFileSync(jsonPath, "utf8");
  const data = JSON.parse(jsonText);
  const state = `({
    rows: document.querySelectorAll(".hand-row").length,
    segs: document.querySelectorAll(".timeline-seg").length,
    tableRows: document.querySelectorAll("#tableBody tr").length,
    formats: document.querySelectorAll('#exportGrid input:not([value^="video:"])').length,
    videoFormats: document.querySelectorAll('#exportGrid input[value^="video:"]').length,
    error: (document.querySelector("#results .error") || {}).textContent || "",
    text: document.getElementById("results").innerText,
    injected: !!document.querySelector("#results img, #results script") || !!window.__pwned,
  })`;
  const openText = (name, text) => js(`(async () => {
    await RecordingViewer.openBytes(${JSON.stringify(name)}, new TextEncoder().encode(${JSON.stringify(text)}).buffer);
    await new Promise((r) => setTimeout(r, 300));
    return ${state};
  })()`);
  const openFile = (name, file) => js(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(file).toString("base64"))}), (c) => c.charCodeAt(0));
    await RecordingViewer.openBytes(${JSON.stringify(name)}, bytes.buffer);
    await new Promise((r) => setTimeout(r, 300));
    return ${state};
  })()`);
  // Picks every motion format in the export panel (not the videos) and clicks Export (the folder dialog is answered by this script).
  const exportAll = (name, expectOk) => js(`(async () => {
    document.getElementById("exportName").value = ${JSON.stringify(name)};
    document.querySelectorAll("#exportGrid input").forEach((i) => { i.checked = !i.disabled && !i.value.startsWith("video:"); });
    document.getElementById("exportBtn").click();
    for (let i = 0; i < 240 && document.querySelectorAll("#exportResults li").length < ${expectOk}; i++) await new Promise((r) => setTimeout(r, 250));
    return { ok: document.querySelectorAll("#exportResults li.ok").length, note: document.getElementById("exportNote").textContent,
      failed: [...document.querySelectorAll("#exportResults li.fail")].map((li) => li.textContent) };
  })()`);

  // Hand recording (JSON): cards, playback, frame table, export panel.
  const v2 = await openText(path.basename(jsonPath), jsonText);
  check("The converter shows both hands from a two-hand file", v2.rows === 2 && v2.segs > 0 && v2.tableRows > 0 && v2.formats === 8 && v2.videoFormats >= 30,
    `${v2.rows} hand rows, ${v2.segs} phase segments, ${v2.tableRows} table rows, ${v2.formats} motion + ${v2.videoFormats} video export formats`);
  const played = await js(`(async () => {
    document.querySelector("#tableBody tr:nth-child(40)").click(); // jump playback to that frame
    await new Promise((r) => setTimeout(r, 100));
    const c = document.getElementById("playCanvas"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 60 || d[i + 1] > 60 || d[i + 2] > 60) lit++;
    return { lit, time: document.getElementById("playTime").textContent };
  })()`);
  check("Playback draws the skeletons and follows the frame table (its time as 0:01.23 / 0:05.40)", played.lit > 500 && /^\d+:\d\d\.\d\d \/ \d+:\d\d\.\d\d$/.test(played.time) && !played.time.startsWith("0:00.00 "), `${played.lit} lit pixels at ${played.time}`);
  const table = await js(`({ selected: document.getElementById("columnSelect").selectedOptions[0].textContent,
    wrist: document.getElementById("columnSelect").options[0].textContent, note: !!document.querySelector(".table-note"),
    head: [...document.querySelectorAll("#tableHead th")].map((th) => th.textContent).slice(-1)[0] })`);
  check("Frame table explains the wrist origin and opens on a fingertip", table.selected === "index_tip" && /origin/.test(table.wrist) && table.note && /from wrist/.test(table.head), JSON.stringify(table));
  fs.writeFileSync(path.join(outDir, "viewer.png"), (await win.webContents.capturePage()).toPNG());

  const frame = (i) => ({ frame_index: i, t: i / 30, joints: [] });
  const v1 = {
    frame_rate: 30, handedness: "Right", frames: [0, 1, 2, 3].map(frame),
    trajectories: { end_effector: [[0, 0.4, 0.5, 0], [0.1, 0.5, 0.45, 0]], palm_orientation: [] },
    task_segments: [{ phase: "reach", start_frame: 0, end_frame: 3 }],
  };
  const old = await openText("old.json", JSON.stringify(v1));
  check("The converter still opens old single-hand files", old.rows === 1 && old.segs === 1 && !old.error, old.error);
  const hostile = { ...v1, handedness: '<img src=x onerror="window.__pwned=1">', notes: ['<script>window.__pwned=1</script>'] };
  const bad = await openText("bad.json", JSON.stringify(hostile));
  check("The converter escapes HTML inside recording files", !bad.injected && bad.text.includes("<img"));

  // CSV: view it, round-trip it exactly, and rebuild a correct skeleton from it.
  const csvText = fs.readFileSync(files.csv, "utf8");
  const csvView = await openText("rec.csv", csvText);
  check("The converter opens the CSV export", csvView.rows === 2 && csvView.formats === 8 && !csvView.error, csvView.error || JSON.stringify(csvView).slice(0, 200));
  const rt = await js(`(() => {
    const csv = ${JSON.stringify(csvText)};
    const { data, warnings } = MotionImport.parse(csv, "rec.csv");
    const [left, right] = MotionExport.build(data, ["bvh"], "rt");
    return { same: MotionExport.build(data, ["csv"], "rt")[0].data === csv, warnings, left: left.data, right: right.data };
  })()`);
  check("CSV → import → CSV is byte-identical", rt.same && rt.warnings.length === 0, rt.warnings.join(" | "));
  fs.writeFileSync(path.join(outDir, "from-csv-left.bvh"), rt.left);
  fs.writeFileSync(path.join(outDir, "from-csv-right.bvh"), rt.right);
  for (const hand of ["Left", "Right"]) {
    const r = validators.checkBVH(path.join(outDir, `from-csv-${hand.toLowerCase()}.bvh`), data, hand);
    check(`BVH rebuilt from the CSV matches the original recording (${hand})`, r.ok, r.detail);
  }
  // As saved by a spreadsheet in many regions: semicolons, decimal commas, BOM, CRLF.
  const excel = "\uFEFF" + csvText.trim().split("\n").map((line) => line.split(",").map((c) => (/^-?\d+\.\d+$/.test(c) ? c.replace(".", ",") : c)).join(";")).join("\r\n") + "\r\n";
  const ex = await js(`(() => {
    const { data } = MotionImport.parse(${JSON.stringify(excel)}, "excel.csv");
    const left = data.hands.find((h) => h.handedness === "Left");
    return { hands: data.hands.length, v: left.frames[3].joints[8].position[1], frames: data.hands.map((h) => h.frames.length) };
  })()`);
  const want = data.hands.find((h) => h.handedness === "Left").frames[3].joints[8].position[1];
  check("Spreadsheet-style CSV (; separators, decimal commas) imports correctly", ex.hands === 2 && Math.abs(ex.v - want) < 1e-6, `index tip y ${ex.v} vs ${want}`);
  const wrong = await openText("wrong.csv", "name,value\na,1\nb,2\n");
  check("A CSV that isn't motion capture gets a clear message", /missing columns/.test(wrong.error), wrong.error.slice(0, 80));

  // C3D: the app's own C3D holds hands, so it opens as those hands again; the TRC they
  // produce must match the app's own TRC.
  const c3dView = await openFile("rec.c3d", files.c3d);
  check("The converter opens the app's own C3D as both hands again (all 8 formats)", c3dView.rows === 2 && c3dView.tableRows > 0 && c3dView.formats === 8, c3dView.error || JSON.stringify(c3dView).slice(0, 200));
  const markerTrc = await js(`MotionExport.build(RecordingViewer.current().data, ["trc"], "m")[0].data`);
  fs.writeFileSync(path.join(outDir, "from-c3d.trc"), markerTrc);
  const a = validators.parseTRC(path.join(outDir, "from-c3d.trc")), b = validators.parseTRC(files.trc);
  let worst = 0;
  a.rows.forEach((row, k) => row.values.forEach((v, i) => {
    const w = b.rows[k].values[i];
    if (v === null || w === null) worst = v === w ? worst : Infinity;
    else worst = Math.max(worst, Math.abs(v - w));
  }));
  check("C3D → TRC matches the app's TRC export", a.labels.join() === b.labels.join() && a.rows.length === b.rows.length && worst < 0.05, `max difference ${worst.toFixed(4)} mm`);
  const saved = await exportAll("from-c3d", 9);
  check("The converter exports the C3D's hands to all 8 formats (9 files: one BVH per hand)", saved.ok === 9, saved.failed.join(" | ") || saved.note);
  // Other C3Ds (here OptiTrack Motive's markers) open as markers, with the 7 marker formats.
  const markerView = await openFile("take.c3d", files.markers);
  check("The converter opens other C3D files as markers", /6\s*Markers/.test(markerView.text) && markerView.tableRows > 0 && markerView.formats === 7, markerView.error || markerView.text.slice(0, 120));
  const markerSaved = await exportAll("from-take-c3d", 7);
  check("The converter exports C3D markers to all 7 formats", markerSaved.ok === 7, markerSaved.failed.join(" | ") || markerSaved.note);

  // Every motion format to every other, and several recordings converted at once.
  await checkMotionConversion(js, files);
  const batch = await js(`(async () => {
    const file = (name, b64) => new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name);
    RecordingViewer.queueRecordings([
      file("batch.c3d", ${JSON.stringify(fs.readFileSync(files.c3d).toString("base64"))}),
      file("batch-left.bvh", ${JSON.stringify(fs.readFileSync(files.bvh).toString("base64"))}),
      file("batch.npz", ${JSON.stringify(fs.readFileSync(files.npz).toString("base64"))}),
      file("batch-take.c3d", ${JSON.stringify(fs.readFileSync(files.markers).toString("base64"))}),
    ]);
    const listed = document.querySelectorAll("#motionQueueList li button").length;
    document.querySelectorAll("#motionQueueGrid input").forEach((i) => { i.checked = ["csv", "glb", "bvh"].includes(i.value); });
    document.getElementById("motionQueueConvertBtn").click();
    for (let i = 0; i < 200 && !/^Converted/.test(document.getElementById("motionQueueNote").textContent); i++) await new Promise((r) => setTimeout(r, 150));
    return { listed, ok: document.querySelectorAll("#motionQueueResults li.ok").length, fail: [...document.querySelectorAll("#motionQueueResults li.fail")].map((li) => li.textContent),
      note: document.getElementById("motionQueueNote").textContent, left: document.querySelectorAll("#motionQueueList li button").length };
  })()`);
  // Motion capture as video: the recording's playback drawn frame by frame, converted to MP4.
  const asVideo = await js(`(async () => {
    const bytes = new TextEncoder().encode(${JSON.stringify(fs.readFileSync(files.json, "utf8"))});
    await RecordingViewer.openBytes("as-video.json", bytes.buffer);
    document.getElementById("exportName").value = "motion-as-video";
    document.querySelectorAll("#exportGrid input").forEach((i) => { i.checked = i.value === "video:mp4"; });
    const offered = [...document.querySelectorAll("#exportGrid input")].filter((i) => i.value.startsWith("video:")).length;
    document.getElementById("exportBtn").click();
    for (let i = 0; i < 400 && !document.querySelector("#exportResults li"); i++) await new Promise((r) => setTimeout(r, 250));
    return { offered, ok: document.querySelectorAll("#exportResults li.ok").length, note: document.getElementById("exportNote").textContent,
      duration: RecordingViewer.current().data.duration };
  })()`);
  const mp4 = path.join(outDir, "motion-as-video.mp4");
  const probe = fs.existsSync(mp4) ? spawnSync(exporter.ffmpegPath, ["-hide_banner", "-i", mp4, "-f", "null", "-"], { encoding: "utf8" }).stderr : "";
  const vDur = /Duration: 00:00:(\d+\.\d+)/.exec(probe);
  const vSize = /, (\d+)x(\d+)/.exec((/Video: [^\n]+/.exec(probe) || [""])[0]);
  check("Motion capture converts to video too (all the video formats are offered; the playback is drawn frame by frame, here to MP4, as long as the recording)",
    asVideo.offered >= 30 && asVideo.ok === 1 && vDur && Math.abs(Number(vDur[1]) - asVideo.duration) < 0.15 && vSize && vSize[1] === "1280",
    JSON.stringify({ ...asVideo, video: vDur ? `${vDur[1]} s ${vSize ? vSize[1] + "x" + vSize[2] : ""}` : "none" }));

  // c3d (two hands): csv, glb, 2 bvh; bvh (one hand): csv, glb; npz (two hands): csv, glb, 2 bvh; take (markers): csv, glb, and BVH can't be made.
  check("Several recordings convert at once (hands to any format, markers to the marker formats; BVH from markers is refused with a reason)",
    batch.listed === 4 && batch.ok === 12 && batch.fail.length === 1 && /skeleton/.test(batch.fail[0]) && /Converted 4 of 4/.test(batch.note),
    JSON.stringify(batch));

  // OptiTrack .tak, through the Motive installed on this PC (skipped without Motive).
  const info = await js("desktop.getInfo()");
  const sample = "C:\\Program Files\\OptiTrack\\Motive\\Samples\\NMotive\\Data\\Take5.tak";
  if (!info.motive || !fs.existsSync(sample)) {
    console.log("SKIP  OptiTrack .tak checks (Motive or its sample takes aren't installed)");
  } else {
    const opened = await js(`RecordingViewer.openTake(${JSON.stringify(sample)}, "Take5.tak").then((ok) => ({ ok, ...${state}, md: RecordingViewer.current() && RecordingViewer.current().data && { labels: RecordingViewer.current().data.labels.length, frames: RecordingViewer.current().data.frame_count, rate: RecordingViewer.current().data.frame_rate } }))`);
    check("Opens an OptiTrack .tak take through Motive", opened.ok && opened.md && opened.md.labels === 3 && opened.md.frames === 1000 && opened.md.rate === 120,
      opened.error || `${opened.md.labels} markers × ${opened.md.frames} frames at ${opened.md.rate} fps`);
    await js(`document.getElementById("labelsToggle").click()`);
    fs.writeFileSync(path.join(outDir, "viewer-tak.png"), (await win.webContents.capturePage()).toPNG());
    const takSaved = await exportAll("take5", 8);
    check("Exports the take to C3D, TRC, CSV, FBX (Motive) and GLB, NPZ, JSON, MCAP", takSaved.ok === 8, takSaved.failed.join(" | ") || takSaved.note);
    const out = (ext) => path.join(outDir, `take5.${ext}`);
    const c3d = validators.readC3D(out("c3d"));
    const trc = validators.parseTRC(out("trc"));
    const fbxHead = fs.existsSync(out("fbx")) ? fs.readFileSync(out("fbx")).subarray(0, 18).toString("latin1") : "";
    const csvHead = fs.existsSync(out("csv")) ? fs.readFileSync(out("csv"), "utf8").slice(0, 14) : "";
    const json = JSON.parse(fs.readFileSync(out("json"), "utf8"));
    const glb = fs.readFileSync(out("glb"));
    const npz = spawnSync(process.env.HT_TEST_PYTHON || "python", ["-c", "import sys, numpy as np; z = np.load(sys.argv[1]); print(z['positions'].shape, list(z['labels']))", out("npz")], { encoding: "utf8" });
    check("Take exports are valid files",
      c3d.header.points === 3 && c3d.data.length === 1000 && trc.nMarkers === 3 && trc.nFrames === 1000 && fbxHead === "Kaydara FBX Binary" &&
        csvHead === "Format Version" && json.labels.length === 3 && json.frames.length === 1000 && glb.readUInt32LE(0) === 0x46546c67 && /\(1000, 3, 3\)/.test(npz.stdout),
      `C3D ${c3d.header.points}×${c3d.data.length}, TRC ${trc.nMarkers}×${trc.nFrames}, FBX "${fbxHead}", CSV "${csvHead}", NPZ ${npz.stdout.trim().split(" [")[0]}`);
    // BVH isn't offered for this take: it has no skeleton.
    check("BVH is disabled for takes without a skeleton", await js(`document.querySelector('#exportGrid input[value="bvh"]').disabled`));

    // Motive's own CSV and TRC exports of the take open too, and agree with its C3D.
    const openBack = async (name) => {
      const r = await openFile(name, out(name.split(".").pop()));
      const same = await js(`(() => {
        const md = RecordingViewer.current().data;
        return { labels: md.labels, frames: md.frame_count, rate: md.frame_rate, source: md.source };
      })()`);
      return { ...r, ...same };
    };
    const csvBack = await openBack("take5.csv");
    check("Opens Motive's CSV export (markers, rigid body and its solved markers)", !csvBack.error && csvBack.labels.length === 7 && csvBack.frames === 1000 && csvBack.rate === 120 && csvBack.source === "motive-csv",
      csvBack.error || `${csvBack.labels.length} points × ${csvBack.frames} frames`);
    const diff = await js(`(async () => {
      const load = async (b64, name) => { const u = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); return MotionImport.parseFile(name, u.buffer).data; };
      const csv = await load(${JSON.stringify(fs.readFileSync(out("csv")).toString("base64"))}, "take5.csv");
      const c3d = await load(${JSON.stringify(fs.readFileSync(out("c3d")).toString("base64"))}, "take5.c3d");
      const key = (l) => l.replace(/[^A-Za-z0-9]+/g, "_");
      let worst = 0, n = 0;
      c3d.labels.forEach((l, m) => {
        const j = csv.labels.findIndex((x) => key(x) === key(l));
        for (let k = 0; j >= 0 && k < c3d.frame_count; k++) {
          const a = c3d.positions.subarray((k * c3d.labels.length + m) * 3, (k * c3d.labels.length + m) * 3 + 3);
          const b = csv.positions.subarray((k * csv.labels.length + j) * 3, (k * csv.labels.length + j) * 3 + 3);
          if (a.every(Number.isFinite) && b.every(Number.isFinite)) { n++; worst = Math.max(worst, ...[0, 1, 2].map((d) => Math.abs(a[d] - b[d]))); }
        }
      });
      return { worst, n };
    })()`);
    check("Motive CSV lines up with the same take's C3D (not mirrored)", diff.n > 2500 && diff.worst < 1, `${diff.n} samples, max difference ${diff.worst.toFixed(3)} mm`);
    const trcBack = await openBack("take5.trc");
    check("Opens Motive's TRC export", !trcBack.error && trcBack.labels.length === 3 && trcBack.frames === 1000 && trcBack.source === "trc", trcBack.error || `${trcBack.labels.length} markers × ${trcBack.frames} frames`);
  }
  win.destroy();
}

let started = false;
app.on("browser-window-created", (_event, win) => {
  if (started) return;
  started = true;
  run(win)
    .catch((err) => check("Check run finished without crashing", false, err.stack || String(err)))
    .finally(() => {
      const failed = results.filter((r) => !r.ok).length;
      console.log(`\n${results.length - failed}/${results.length} checks passed. Output: ${outDir}`);
      if (cameraCrashedAt) console.log(`(Chromium's fake test camera crashed at ${cameraCrashedAt}: camera checks after that couldn't pass.)`);
      app.exit(failed ? (cameraCrashedAt ? CAMERA_CRASHED : 1) : 0);
    });
});
