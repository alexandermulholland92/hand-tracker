/**
 * build-web.js — assembles www/, the self-contained web app used for the Android
 * APK (Capacitor's webDir) and the hosted website. It copies the app's own files
 * plus only the library files the page actually loads, into vendor/ (hosts such
 * as Cloudflare Pages skip folders named node_modules), and points the page at
 * vendor/. index.html gets a "hand-tracker-bundle" meta tag so the page knows it
 * is running from this bundle.
 *   npm run build:web
 *   node scripts/build-web.js --cluster --out <dir>      # Cluster on a phone: cluster.html as
 *                                                       # index.html, and only the files it loads
 *   node scripts/build-web.js --website <dir>           # the website's: with its own copies of the models a
 *                                                       # page can't download from GitHub (the plant namer's,
 *                                                       # Sign Reader's),
 *                                                       # kept in <dir> (fetched from their release once),
 *                                                       # and what only the website shows (WEBSITE_FILES)
 *   node scripts/build-web.js --hand-mouse --out <dir>   # Hand Mouse (the app with only the hand
 *                                                       # mouse): its page as index.html, and only
 *                                                       # its files
 *   node scripts/build-web.js --plants --out <dir>       # Plant & Fungus Namer on a phone: its first page as
 *                                                       # index.html, and only its files
 *   node scripts/build-web.js --signs --out <dir>        # Sign Reader on a phone, the same way
 *   node scripts/build-web.js --recipes --out <dir>      # Recipe Builder on a phone, the same way
 *   node scripts/build-web.js --play --out <dir>         # Hand Tracker for Google Play (the Android
 *                                                       # "play" flavor, scripts/build-play.js): all of
 *                                                       # it but the hidden dashboard features
 * Remote Recording (the app of its own for remote recording) is the whole of this, opening
 * remote-recording.html (build-android.js and the iPhone build give it that start page).
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.join(__dirname, "..");
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const OUT = arg("--out") ? path.resolve(arg("--out")) : path.join(ROOT, "www");

const APP_FILES = [
  "index.html", "favicon.png", "apple-touch-icon.png", "og-image.png", "privacy.html", "privacy-hand-tracker.html", "view-zoom.js", "viewer.html", "camera-tile.html", "camera-tile.js", "camera-roles.js", "imu-body.js", "multi-camera.js",
  "app.js", "viewer.js", "mobile-bridge.js", "export-ui.js", "motion-import.js", "mcap.js",
  "hand-tracker.js", "hands-cpu-worker.js", "tflite-onnx.js", "wasm-memory.js", "app-parts.js", "far-hands.js", "robot-motion.js", "hand-3d.js",
  "video-recorder.js", "readable-text.js", "readable-text-worker.js", "motion-export.js", "pc-control.js", "oak-source.js", "ops-sessions.js", "rig-live.js", "rig-ble.js", "timing-check.js", "motion-video.js",
  "natnet-parse.js", "stage-overlay.js", "remote-core.js", "phone-link-protocol.js", "phone-link-ui.js", "remote-record-ui.js", "remote.html", "remote-launcher.js", "remote-client.html", "remote-client.js", "bt-link-client.js", "custom-gestures.js", "gestures.js", "phone-control.html", "phone-control.js", "any-light.js", "qr-code.js", "video-native.js",
  "video-formats.js", "video-convert.js", "video-origin.js", "video-sync.js", "video-queue.js", "multi-video.js",
  // (video labels as a layer of their own, the baby monitor and its crying model's loader: 2026-11-26)
  "label-ass.js", "label-layers.js", "baby-monitor.js", "baby-monitor-worklet.js", "sound-classifier.js", "sound-classifier-worker.js",
  "theremin.js", // (Theremin mode: 2026-11-27)
  "small-picture.js", // (picture in picture: 2026-12-23)
  "cluster-call.html", "cluster-call-page.js", "cluster-call-outside.js", // (Cluster Call: its own app on phones, 2026-11-27; outside Tailscale, 2026-11-29)
  "screen-modes.js", // (full screen and picture-in-picture, a call's and a camera's: 2026-11-27)
  "glasses.js", "glasses-view.js", // (XR glasses, VITURE's: 2026-12-24)
  "theme.css", "appearance.js", // (the look every page has, Appearance in its settings: 2026-11-28)
  "sentry.js", "camera-video.js", "sentry-models.js", "models/kinds.js", "object-finder.js", "object-finder-worker.js", "second-look.js", "second-look-worker.js", "web-pc.js", "hid-core.js",
  "plant-namer.js", "plant-namer-worker.js", "plant-places.js", "plant-namer-ui.js", // (the plant namer, a beta: 2026-11-29; its model's downloaded, or the website's own copy)
  "plant-namer.html", "plant-namer-page.js", "plant-fungus-namer.html", "plant-fungus-namer.js", // (Plant & Fungus Namer: its page, and its own app's first page; 2026-12-23)
  // (Sign Reader: its page, its own app's first page, and the face and body finder it reads signs with; 2026-12-25)
  "sign-reader.html", "sign-reader-page.js", "sign-reader.js", "sign-reader-worker.js", "sign-stream.js", "sign-points.js", "sign-words.js", "sign-sentences.js",
  "sign-reader-app.html", "sign-reader-app.js", "body-finder-worker.js", "models/pose_landmarker_lite.task", "models/face_landmarker.task",
  "sign-crops.js", "sign-translator.js", "sign-translator-worker.js", "sign-translator-page.js", "sign-remote.js", // (its full translation, an add-on)
  // (Recipe Builder: its page, and its own app's first page; its card and the rest are below; 2026-12-30)
  "recipe-builder.html", "recipe-builder-page.js", "recipe-builder-app.html", "recipe-builder-app.js",
  "remote-recording.html", "remote-recording.js", "recording-converter.html", "recording-converter.js",
  "3d-models.html", "3d-models.js", // (3D Models' own app: its first page, 2026-12-02)
  "cluster.html", "cluster.js", // (Cluster's own app, on phones too)
  // (camera-tile.html loads them; a Kinect only runs in the computer apps)
  "kinect-view.js", "kinect-source.js", "body-tracker.js",
  "camera-settings.js", "annotate-core.js", "annotate-ui.js", "recipe-core.js", "recipe-finder.js", "recipe-worker.js", "recipe-ui.js", "take-names.js", "download-menu.js",
  // (3D Models: photogrammetry's and scanning apps' models, looked around and shown with the live hands; 2026-12-01)
  "models.html", "models.js", "model-library.js", "model-import.js", "soft-3d.js", "model-view.js", "model-splat.js", "model-place.js", "model-export.js", "take-3d.js",
  "model-capture.js", "model-build.js", "model-depth.js", "model-scan.js", "model-mat.js", "model-mvs.js", "model-remote.js", "model-cluster.js", "model-ar.js",
];

// Only on the website, not in the apps (the user, 2026-12-26: "Show it only in a web browser, not inside the Android,
// desktop or iPhone apps"): Google Play's badge and the overview page. And the privacy policy of Torc, an
// app of its own, which no page links to.
const WEBSITE_FILES = ["google-play-badge.png", "overview.html", "overview.js", "privacy-torc.html"];

// Hand Mouse: the hand mouse alone (hand-mouse.html), this phone's control window (Android), and
// the hand browser's pointer (web-pc.js, iPhone).
const HAND_MOUSE = process.argv.includes("--hand-mouse");
const HAND_MOUSE_FILES = [
  "favicon.png", "apple-touch-icon.png", "hand-mouse.js", "hand-tracker.js", "hands-cpu-worker.js", "tflite-onnx.js", "wasm-memory.js", "custom-gestures.js", "gestures.js", "phone-link-protocol.js", "hid-core.js", "mobile-bridge.js",
  "pc-control.js", "phone-link-ui.js", "phone-control.html", "phone-control.js", "any-light.js", "web-pc.js", "qr-code.js",
  "theme.css", "appearance.js", // (the look: 2026-11-28)
  "glasses.js", // (XR glasses' camera, by its name: 2026-12-24)
];
// Cluster on a phone (the Android app's "cluster" flavor, the iPhone's ios-variant.js cluster): its
// page as index.html and the few files it loads, no libraries.
const CLUSTER = process.argv.includes("--cluster");
// Hand Tracker for Google Play (the Android app's "play" flavor: scripts/build-play.js): all of the app but its hidden
// work-dashboard features, Capture Sessions and Live Rigs (Google Play doesn't allow hidden features; the user,
// 2026-11-30: "Leave them out of Play's"): their scripts left out, and their tags out of the page.
const PLAY = process.argv.includes("--play");
const PLAY_LEFT_OUT = ["remote-core.js", "ops-sessions.js", "rig-live.js"];
const CLUSTER_FILES = ["favicon.png", "apple-touch-icon.png", "cluster.js", "video-formats.js", "sentry-models.js", "models/kinds.js", "theme.css", "appearance.js",
  // (its Call tab: all of Cluster Call, in a frame; 2026-11-29)
  "cluster-call.html", "cluster-call-page.js", "cluster-call-outside.js", "screen-modes.js", "glasses.js", "glasses-view.js",
  // (a camera rig's device settings, Remote Recording's page, in the rig's card; 2026-12-12)
  "remote-client.html", "remote-client.js", "bt-link-client.js", "view-zoom.js", "plant-namer-ui.js"];
// Plant & Fungus Namer on a phone (the Android app's "plants" flavor, the iPhone's ios-variant.js plants): its first page
// as index.html, its page and the few files it loads, and ONNX Runtime's WebAssembly build for its model.
const PLANTS = process.argv.includes("--plants");
const PLANTS_FILES = ["favicon.png", "apple-touch-icon.png", "plant-fungus-namer.js", "plant-namer.html", "plant-namer-page.js", "plant-namer.js", "plant-namer-worker.js", "wasm-memory.js", "plant-places.js", "plant-namer-ui.js",
  "sentry-models.js", "mobile-bridge.js", "screen-modes.js", "glasses.js", "glasses-view.js", "theme.css", "appearance.js"];
// Sign Reader on a phone (the Android app's "signs" flavor, the iPhone's ios-variant.js signs): the same way, with the hand
// tracker, the face and body finder, and ONNX Runtime for its models.
const SIGNS = process.argv.includes("--signs");
const SIGNS_FILES = ["favicon.png", "apple-touch-icon.png", "sign-reader-app.js", "sign-reader.html", "sign-reader-page.js", "sign-reader.js", "sign-reader-worker.js", "sign-stream.js", "sign-points.js", "sign-words.js", "sign-sentences.js",
  "sign-crops.js", "sign-translator.js", "sign-translator-worker.js", "sign-translator-page.js", "model-remote.js", "sign-remote.js",
  "hand-tracker.js", "hands-cpu-worker.js", "tflite-onnx.js", "wasm-memory.js", "app-parts.js", "body-tracker.js", "body-finder-worker.js", "models/pose_landmarker_lite.task", "models/face_landmarker.task",
  "sentry-models.js", "mobile-bridge.js", "screen-modes.js", "glasses.js", "glasses-view.js", "theme.css", "appearance.js"];
// Recipe Builder on a phone (the Android app's "recipes" flavor, the iPhone's ios-variant.js recipes): the same way, with
// ONNX Runtime for its model and the video converter, which every page it makes needs, in the app (its parts: writeSplit).
const RECIPES = process.argv.includes("--recipes");
const RECIPES_FILES = ["favicon.png", "apple-touch-icon.png", "recipe-builder-app.js", "recipe-builder.html", "recipe-builder-page.js", "recipe-ui.js", "recipe-core.js", "recipe-finder.js", "recipe-worker.js", "wasm-memory.js",
  "export-ui.js", "video-formats.js", "video-native.js", "app-parts.js", "video-convert.js", "sentry-models.js", "mobile-bridge.js", "theme.css", "appearance.js"];
const RECIPES_LIBRARIES = (list) => [...PLANTS_LIBRARIES(list), ...list.filter((rel) => rel.startsWith("node_modules/@ffmpeg/"))];
const SIGNS_LIBRARIES = (list) => [...HAND_MOUSE_LIBRARIES(list), ...list.filter((rel) => rel.startsWith("node_modules/@mediapipe/tasks-vision/"))];
const PLANTS_LIBRARIES = (list) => list.filter((rel) => rel.startsWith("node_modules/onnxruntime-web/dist/"));
// (with ONNX Runtime's WebAssembly build: the hands found on the processor where there's no WebGL, hands-cpu-worker.js)
const HAND_MOUSE_LIBRARIES = (list) => list.filter((rel) => rel.startsWith("node_modules/@mediapipe/hands/") || rel === "node_modules/@mediapipe/drawing_utils/drawing_utils.js" ||
  rel.startsWith("node_modules/onnxruntime-web/dist/"));

const LIBRARY_FILES = [
  // MediaPipe Hands: loader, wasm builds, packed assets and both models.
  ...fs
    .readdirSync(path.join(ROOT, "node_modules/@mediapipe/hands"))
    .filter((f) => /\.(js|wasm|data|tflite|binarypb)$/.test(f))
    .map((f) => `node_modules/@mediapipe/hands/${f}`),
  // MediaPipe Pose, for far-away hands (loaded only when that's turned on): the lite model only.
  ...fs
    .readdirSync(path.join(ROOT, "node_modules/@mediapipe/pose"))
    .filter((f) => /\.(js|wasm|data|binarypb)$/.test(f) || f === "pose_landmark_lite.tflite")
    .map((f) => `node_modules/@mediapipe/pose/${f}`),
  "node_modules/@mediapipe/drawing_utils/drawing_utils.js",
  "node_modules/fzstd/umd/index.js",
  "node_modules/three/build/three.min.js",
  "node_modules/three/examples/js/controls/OrbitControls.js",
  // 3D Models (models.html): three.js's model loaders, its GLB writer, and fflate (zips, and FBX's packed parts).
  ...["GLTFLoader", "OBJLoader", "MTLLoader", "PLYLoader", "STLLoader", "FBXLoader"].map((n) => `node_modules/three/examples/js/loaders/${n}.js`),
  ...["GLTFExporter", "STLExporter", "USDZExporter"].map((n) => `node_modules/three/examples/js/exporters/${n}.js`),
  "node_modules/three/examples/js/libs/fflate.min.js",
  "node_modules/three/examples/js/controls/TransformControls.js", // (the main page: a model moved, turned and resized)
  // (3D Models' marker mat: its markers found by js-aruco2, MIT)
  "node_modules/js-aruco2/src/cv.js",
  "node_modules/js-aruco2/src/aruco.js",
  // (3D Models' browser builder: COLMAP compiled for the browser, colmap-wasm, BSD: its modules, worker and WebAssembly)
  ...fs.readdirSync(path.join(ROOT, "node_modules/colmap-wasm/dist")).filter((f) => /\.js$/.test(f)).map((f) => `node_modules/colmap-wasm/dist/${f}`),
  ...fs.readdirSync(path.join(ROOT, "node_modules/colmap-wasm/wasm")).filter((f) => /\.(mjs|wasm)$/.test(f)).map((f) => `node_modules/colmap-wasm/wasm/${f}`),
  // Sentry mode's object finder and second look (object-finder.js, second-look.js, loaded only when
  // they're wanted), and hand tracking where there's no WebGL (hands-cpu-worker.js): ONNX Runtime's
  // WebAssembly build, its SIMD one only (every browser and Android WebView of the last few years has
  // SIMD). The finders' models are downloaded the first time; the hands' are MediaPipe's own, above.
  "node_modules/onnxruntime-web/dist/ort.wasm.min.js",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  // Sign Reader's face and body finder (body-finder-worker.js): MediaPipe's vision tasks, their SIMD build only.
  "node_modules/@mediapipe/tasks-vision/vision_bundle.js",
  "node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js",
  "node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm",
  // The baby monitor's crying only (sound-classifier-worker.js, loaded only when it's wanted): MediaPipe's audio
  // tasks, their SIMD build only. Its model (YAMNet) is downloaded the first time.
  "node_modules/@mediapipe/tasks-audio/audio_bundle.js",
  "node_modules/@mediapipe/tasks-audio/wasm/audio_wasm_internal.js",
  "node_modules/@mediapipe/tasks-audio/wasm/audio_wasm_internal.wasm",
  // OCR (readable text in mirrored view): the browser worker only loads the LSTM builds.
  "node_modules/tesseract.js/dist/tesseract.min.js",
  "node_modules/tesseract.js/dist/worker.min.js",
  "node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js",
  "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
  "node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js",
  // Video converter for the website and Android app (ffmpeg.wasm, single-threaded build).
  "node_modules/@ffmpeg/ffmpeg/dist/umd/ffmpeg.js",
  "node_modules/@ffmpeg/ffmpeg/dist/umd/814.ffmpeg.js",
  "node_modules/@ffmpeg/core/dist/umd/ffmpeg-core.js",
];
// Files over Cloudflare Pages' 25 MiB limit are split into parts listed in <file>.json;
// video-convert.js joins them back together.
const SPLIT_FILES = ["node_modules/@ffmpeg/core/dist/umd/ffmpeg-core.wasm"];
const PART_BYTES = 20 * 1024 * 1024;
// Android's packager un-gzips ".gz" assets (and drops the extension), so the bundle
// ships the OCR language data uncompressed; readable-text.js asks for it that way.
const GUNZIP_FILES = ["node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"];

const vendorPath = (rel) => rel.replace(/^node_modules\//, "vendor/");
let bytes = 0;
let count = 0;

function read(rel) {
  const from = path.join(ROOT, rel);
  if (!fs.existsSync(from)) throw new Error(`Missing ${rel} — run npm install first.`);
  return fs.readFileSync(from);
}

function write(rel, data) {
  const to = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, data);
  bytes += data.length;
  count++;
}

// Shown in the page header, so it's clear which copy a phone or browser is running.
const BUILT = new Date().toISOString();
const VERSION = require("../package.json").version;
// The commit a GitHub build is made from (empty for one made here): a phone's Cluster tells from it
// whether the "Latest build" release is newer than this copy (cluster.js).
const COMMIT = /^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA || "") ? process.env.GITHUB_SHA : "";

fs.rmSync(OUT, { recursive: true, force: true });
// [from, to]: Hand Mouse's page is its index.html.
const pages = HAND_MOUSE ? [["hand-mouse.html", "index.html"], ...HAND_MOUSE_FILES.map((f) => [f, f])]
  : CLUSTER ? [["cluster.html", "index.html"], ...CLUSTER_FILES.map((f) => [f, f])]
  : PLANTS ? [["plant-fungus-namer.html", "index.html"], ...PLANTS_FILES.map((f) => [f, f])]
  : SIGNS ? [["sign-reader-app.html", "index.html"], ...SIGNS_FILES.map((f) => [f, f])]
  : RECIPES ? [["recipe-builder-app.html", "index.html"], ...RECIPES_FILES.map((f) => [f, f])]
  : [...APP_FILES.filter((f) => !(PLAY && PLAY_LEFT_OUT.includes(f))), ...(arg("--website") ? WEBSITE_FILES : [])].map((f) => [f, f]);
for (const [from, rel] of pages) {
  // Pictures byte for byte: read as text, every byte over 127 became three (U+FFFD), which broke the
  // site's icon, its home-screen icon and its link-preview picture (seen 2026-11-18).
  if (!/\.(html|js)$/.test(from)) {
    write(rel, read(from));
    continue;
  }
  // Library paths in the page and scripts: "node_modules/... -> "vendor/...
  let text = read(from).toString("utf8").split('"node_modules/').join('"vendor/');
  if (PLAY && rel === "index.html") for (const f of PLAY_LEFT_OUT) text = text.replace(new RegExp(`<script src="${f.replace(/[.]/g, "[.]")}"></script>\r?\n?`, "g"), "");
  if (rel === "index.html" || rel === "remote-recording.html" || rel === "overview.html") {
    text = text.replace(
      '<meta charset="UTF-8" />',
      '<meta charset="UTF-8" />\n<meta name="hand-tracker-bundle" content="1" />\n' +
        `<meta name="hand-tracker-build" content="${BUILT}" data-version="${VERSION}" data-commit="${COMMIT}" />`
    );
  }
  write(rel, Buffer.from(text, "utf8"));
}
for (const rel of HAND_MOUSE ? HAND_MOUSE_LIBRARIES(LIBRARY_FILES) : PLANTS ? PLANTS_LIBRARIES(LIBRARY_FILES) : SIGNS ? SIGNS_LIBRARIES(LIBRARY_FILES) : RECIPES ? RECIPES_LIBRARIES(LIBRARY_FILES) : CLUSTER ? [] : LIBRARY_FILES) write(vendorPath(rel), read(rel));

// The website's pages name their scripts and stylesheets with a version ("?v=" and the start of the file's checksum),
// and its scripts their workers and what those load: Cloudflare keeps a .js or .css file in a visitor's browser for 4
// hours (hand-tracker.com's Browser Cache TTL, which wins over Pages' max-age=0), so a fix published reached a browser
// that had opened the page earlier only hours later (the call page's iPhone fix: the other iPhone still ran the old
// script, 2026-11-30). A page itself isn't kept, so its new names are seen at once; a file that didn't change keeps its
// name, and the copy kept. Only the website's: the apps' pages are in the apps.
function versionNames() {
  const crypto = require("crypto");
  const isFile = (rel) => {
    try {
      return fs.statSync(path.join(OUT, rel)).isFile();
    } catch {
      return false;
    }
  };
  const named = (ref) => /^[\w@./-]+\.(?:js|css)$/.test(ref) && !ref.startsWith("/") && !ref.split("/").includes("..") && isFile(ref);
  const versions = new Map();
  // (a script's checksum is of the file as written, the versioned names of its workers in it; a library's left as it is)
  const version = (rel, seen) => {
    if (versions.has(rel)) return versions.get(rel);
    seen.add(rel);
    let data = fs.readFileSync(path.join(OUT, rel));
    if (rel.endsWith(".js") && !rel.startsWith("vendor/")) {
      const name = (q, ref, whole) => (named(ref) && !seen.has(ref) ? `${q}${ref}?v=${version(ref, seen)}${q}` : whole);
      const text = data.toString("utf8");
      const out = text
        .replace(/(new (?:Worker|URL)\(\s*)(["'])([^"'?#]+)\2/g, (whole, start, q, ref) => start + name(q, ref, `${q}${ref}${q}`))
        .replace(/importScripts\(([^)]*)\)/g, (whole, list) => `importScripts(${list.replace(/(["'])([^"'?#]+)\1/g, (one, q, ref) => name(q, ref, one))})`);
      if (out !== text) fs.writeFileSync(path.join(OUT, rel), (data = Buffer.from(out, "utf8")));
    }
    const v = crypto.createHash("sha256").update(data).digest("hex").slice(0, 10);
    versions.set(rel, v);
    return v;
  };
  for (const rel of fs.readdirSync(OUT).filter((f) => f.endsWith(".html"))) {
    const text = fs.readFileSync(path.join(OUT, rel), "utf8");
    const out = text.replace(/<(?:script|link)\b[^>]*>/g, (tag) => tag.replace(/(?<=\s)(src|href)="([^"?#]+)"/, (whole, attr, ref) => (named(ref) ? `${attr}="${ref}?v=${version(ref, new Set())}"` : whole)));
    if (out !== text) fs.writeFileSync(path.join(OUT, rel), out);
  }
}
if (arg("--website")) versionNames();

if (HAND_MOUSE || CLUSTER || PLANTS || SIGNS || RECIPES) {
  if (RECIPES) writeSplit();
  console.log(`${path.relative(ROOT, OUT)}/ ready (${HAND_MOUSE ? "Hand Mouse" : PLANTS ? "Plant & Fungus Namer" : SIGNS ? "Sign Reader" : RECIPES ? "Recipe Builder" : "Cluster"}): ${count} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
  process.exit(0);
}
// The website's own copies of the models a page can't download from GitHub (sentry-models.js's with a site: the plant
// namer's, a beta), from --website's folder (fetched there from their release the first time), each checked against
// its checksum, the big one in its parts (sentry-models.js's: under Cloudflare Pages' 25 MiB). Only for the website: the
// phone apps download it themselves.
async function websiteModels(dir) {
  const { MODELS } = require("../sentry-models.js");
  const sha256 = (b) => require("crypto").createHash("sha256").update(b).digest("hex");
  for (const m of Object.values(MODELS).filter((x) => x.site)) {
    const file = path.join(dir, m.name);
    if (!fs.existsSync(file)) {
      const res = await fetch(m.url);
      if (!res.ok) throw new Error(`${m.name}: its download failed (${res.status})`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    }
    const data = fs.readFileSync(file);
    if (data.length !== m.size || sha256(data) !== m.sha256) throw new Error(`${m.name} isn't the one sentry-models.js names (its size or checksum)`);
    if (!m.parts) {
      write(m.site, data);
      continue;
    }
    // (its parts as sentry-models.js names them, partBytes each: the release's too)
    if (Math.ceil(data.length / m.partBytes) !== m.parts.length) throw new Error(`${m.name}: ${m.parts.length} parts of ${m.partBytes} bytes don't hold it`);
    m.parts.forEach((name, i) => write(path.join(path.dirname(m.site), name), data.subarray(i * m.partBytes, (i + 1) * m.partBytes)));
  }
}

for (const rel of GUNZIP_FILES) write(vendorPath(rel).replace(/\.gz$/, ""), zlib.gunzipSync(read(rel)));
writeSplit();
function writeSplit() {
  for (const rel of SPLIT_FILES) {
    const data = read(rel);
    const parts = [];
    for (let at = 0, n = 1; at < data.length; at += PART_BYTES, n++) {
      const name = `${path.basename(rel)}.part${n}`;
      write(path.join(path.dirname(vendorPath(rel)), name), data.subarray(at, at + PART_BYTES));
      parts.push(name);
    }
    write(`${vendorPath(rel)}.json`, Buffer.from(JSON.stringify({ size: data.length, parts })));
  }
}

(arg("--website") ? websiteModels(path.resolve(arg("--website"))) : Promise.resolve())
  .then(() => console.log(`${path.relative(ROOT, OUT)}/ ready${arg("--website") ? " (the website's, with its own models)" : PLAY ? " (Google Play's, without the hidden dashboard features)" : ""}: ${count} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`))
  .catch((err) => {
    console.error(`The website's models: ${err.message}`);
    process.exit(1);
  });
