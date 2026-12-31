/**
 * build-android.js — builds the Android apps in one step: Hand Tracker, Hand Mouse (the hand
 * mouse alone, hand-mouse.html), Remote Recording (remote recording alone: remote-recording.html
 * first) and Recording Converter (the Recording Converter alone: recording-converter.html first),
 * four apps from the one project (android/app/build.gradle's flavors "full", "mouse", "remote"
 * and "converter").
 *   npm run android:apk
 *
 * 1. assembles www/ (scripts/build-web.js) and copies it into the Android project (cap sync android)
 * 2. assembles Hand Mouse's files into android/app/src/mouse/assets (build-web.js --hand-mouse),
 *    with Capacitor's settings
 * 3. copies www/ into android/app/src/remote/assets for Remote Recording, into
 *    android/app/src/converter/assets for Recording Converter, into android/app/src/models/assets for 3D Models and
 *    into android/app/src/clustercall/assets for Cluster Call, with Capacitor's settings and the page each opens on
 *    (remote-recording.html, recording-converter.html, 3d-models.html, cluster-call.html)
 * 4. runs Gradle (assembleFullDebug, assembleMouseDebug, assembleRemoteDebug,
 *    assembleConverterDebug) with Android Studio's bundled JDK and your Android SDK, then the Cluster app on its
 *    own (assembleClusterDebug: only it has Python, for its member service, android/app/build.gradle), with
 *    Cluster's service's code in its assets (cluster/node: assets/cluster-node, with a STAMP of its contents, by
 *    which the phone knows to copy it again, and its VERSION: the commit a GitHub build is made from, else "dev"),
 *    then the Cluster app again for 32-bit ARM phones and tablets (-Pcluster32, 2026-12-05)
 * 5. copies the results to dist/HandTracker-<version>.apk, dist/HandMouse-<version>.apk,
 *    dist/RemoteRecording-<version>.apk, dist/RecordingConverter-<version>.apk,
 *    dist/PlantFungusNamer-<version>.apk (Plant & Fungus Namer: the "plants" flavor, only its own few files,
 *    build-web.js --plants, made as Hand Mouse is), dist/SignReader-<version>.apk (Sign Reader: "signs", the same way),
 *    dist/RecipeBuilder-<version>.apk (Recipe Builder: "recipes", the same way),
 *    dist/Cluster-<version>.apk (Cluster: the "cluster" flavor, only its own few files with
 *    cluster.html as index.html, build-web.js --cluster, made as Hand Mouse is) and
 *    dist/Cluster32-<version>.apk (Cluster for 32-bit Android), dist/HandTracker32-<version>.apk (Hand Tracker for
 *    32-bit Android: HandTracker-<version>.apk has only 64-bit phones' native libraries, to be smaller), each APK
 *    packed afresh
 *
 * Needs Android Studio (or JAVA_HOME + ANDROID_HOME pointing at a JDK 17+ and an Android SDK).
 */

const { execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const ANDROID = path.join(ROOT, "android");
const isWin = process.platform === "win32";

function firstExisting(candidates) {
  return candidates.find((p) => p && fs.existsSync(p));
}

const javaHome = firstExisting([
  process.env.JAVA_HOME,
  isWin && "C:\\Program Files\\Android\\Android Studio\\jbr",
  !isWin && "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
  !isWin && path.join(os.homedir(), "android-studio/jbr"),
]);
const sdk = firstExisting([
  process.env.ANDROID_HOME,
  process.env.ANDROID_SDK_ROOT,
  isWin && path.join(process.env.LOCALAPPDATA || "", "Android", "Sdk"),
  !isWin && path.join(os.homedir(), "Library/Android/sdk"),
  !isWin && path.join(os.homedir(), "Android/Sdk"),
]);
if (!javaHome) throw new Error("No JDK found. Install Android Studio or set JAVA_HOME.");
if (!sdk) throw new Error("No Android SDK found. Install Android Studio or set ANDROID_HOME.");

const run = (cmd, cwd = ROOT) => execSync(cmd, { cwd, stdio: "inherit", env: { ...process.env, JAVA_HOME: javaHome, ANDROID_HOME: sdk } });

// Gradle reads the SDK location from local.properties (kept out of version control).
fs.writeFileSync(path.join(ANDROID, "local.properties"), `sdk.dir=${sdk.replace(/\\/g, "\\\\").replace(/:/g, "\\:")}\n`);

run("node scripts/build-web.js");
run("npx cap sync android");
const MAIN_ASSETS = path.join(ANDROID, "app", "src", "main", "assets");
const MOUSE_ASSETS = path.join(ANDROID, "app", "src", "mouse", "assets");
run(`node scripts/build-web.js --hand-mouse --out "${path.join(MOUSE_ASSETS, "public")}"`);
for (const f of ["capacitor.config.json", "capacitor.plugins.json"]) fs.copyFileSync(path.join(MAIN_ASSETS, f), path.join(MOUSE_ASSETS, f));
// Plant & Fungus Namer, Sign Reader and Recipe Builder: each its page and the few files it loads (build-web.js --plants,
// --signs, --recipes).
for (const flavor of ["plants", "signs", "recipes"]) {
  const assets = path.join(ANDROID, "app", "src", flavor, "assets");
  fs.rmSync(assets, { recursive: true, force: true });
  run(`node scripts/build-web.js --${flavor} --out "${path.join(assets, "public")}"`);
  for (const f of ["capacitor.config.json", "capacitor.plugins.json"]) fs.copyFileSync(path.join(MAIN_ASSETS, f), path.join(assets, f));
}
// Remote Recording (its rig is Hand Tracker's page) and Recording Converter: all of Hand Tracker's
// files, each opening on its own page (Capacitor's server.appStartPath).
// Cluster: its page as index.html and the few files it loads (build-web.js --cluster).
const CLUSTER_ASSETS = path.join(ANDROID, "app", "src", "cluster", "assets");
fs.rmSync(CLUSTER_ASSETS, { recursive: true, force: true });
run(`node scripts/build-web.js --cluster --out "${path.join(CLUSTER_ASSETS, "public")}"`);
for (const f of ["capacitor.config.json", "capacitor.plugins.json"]) fs.copyFileSync(path.join(MAIN_ASSETS, f), path.join(CLUSTER_ASSETS, f));
// The member service's code (Cluster's own service, run on the phone: MemberService.java): its Python files.
{
  const from = path.join(ROOT, "cluster", "node"), to = path.join(CLUSTER_ASSETS, "cluster-node");
  const files = [...fs.readdirSync(from).filter((f) => f.endsWith(".py")), ...fs.readdirSync(path.join(from, "modules")).filter((f) => f.endsWith(".py")).map((f) => `modules/${f}`)];
  const hash = require("crypto").createHash("sha256");
  for (const f of files.sort()) {
    const data = fs.readFileSync(path.join(from, f));
    fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
    fs.writeFileSync(path.join(to, f), data);
    hash.update(f).update(data);
  }
  const sha = process.env.GITHUB_SHA || "";
  fs.writeFileSync(path.join(to, "VERSION"), /^[0-9a-f]{40}$/.test(sha) ? sha : "dev");
  fs.writeFileSync(path.join(to, "STAMP"), hash.digest("hex").slice(0, 16));
}
for (const [flavor, page] of [["remote", "/remote-recording.html"], ["converter", "/recording-converter.html"], ["models", "/3d-models.html"], ["clustercall", "/cluster-call.html"]]) {
  const assets = path.join(ANDROID, "app", "src", flavor, "assets");
  fs.rmSync(assets, { recursive: true, force: true });
  fs.cpSync(path.join(MAIN_ASSETS, "public"), path.join(assets, "public"), { recursive: true });
  // (without Sign Reader's face and body finder, 23 MB: none of these pages opens Sign Reader)
  for (const f of ["vendor/@mediapipe/tasks-vision", "models/pose_landmarker_lite.task", "models/face_landmarker.task"]) fs.rmSync(path.join(assets, "public", f), { recursive: true, force: true });
  fs.copyFileSync(path.join(MAIN_ASSETS, "capacitor.plugins.json"), path.join(assets, "capacitor.plugins.json"));
  const capConfig = JSON.parse(fs.readFileSync(path.join(MAIN_ASSETS, "capacitor.config.json"), "utf8"));
  capConfig.server = { ...(capConfig.server || {}), appStartPath: page };
  fs.writeFileSync(path.join(assets, "capacitor.config.json"), JSON.stringify(capConfig, null, "\t"));
}
// Hand Tracker's APK without the big parts it doesn't always need (the user, 2026-12-12: "optimize the code so that the
// apk for hand tracker isn't so large"): its video converter, readable text and far-away hands' body model, each
// downloaded the first time it's wanted (app-parts.js, AppPartsPlugin.java) from the zips scripts/make-app-parts.js
// made; a part whose files here differ from its zip's is kept in. (After the other apps' copies above: they keep them.)
require("./make-app-parts").leaveOut(path.join(MAIN_ASSETS, "public"));
// Each APK packed afresh: Gradle's quick re-packing of an APK it built before leaves the room of what it took out as
// empty entries in it (61 MB of Hand Tracker's 206 MB on 2026-12-12; GitHub's builds, from scratch, had none).
const fresh = (...flavors) => {
  for (const flavor of flavors) fs.rmSync(path.join(ANDROID, "app", "build", "outputs", "apk", flavor), { recursive: true, force: true });
};
// Full path: some shells don't look in the current folder for commands.
const gradlew = `"${path.join(ANDROID, isWin ? "gradlew.bat" : "gradlew")}"`;
// (COLMAP + OpenMVS for Hand Tracker's and 3D Models' own builds on the phone: scripts/get-photogrammetry-android.js)
run("node scripts/get-photogrammetry-android.js");
// (every app's own small library for the Pro Neckband's camera, for each kind of chip: scripts/build-neckband-lens.js)
run("node scripts/build-neckband-lens.js");
fresh("full", "mouse", "remote", "converter", "models", "plants", "signs", "recipes", "clustercall");
run(`${gradlew} assembleFullDebug assembleMouseDebug assembleRemoteDebug assembleConverterDebug assembleModelsDebug assemblePlantsDebug assembleSignsDebug assembleRecipesDebug assembleClustercallDebug`, ANDROID);
// (on its own: only the Cluster app has Python, which Gradle adds to every app it builds in the same run; its own
// Transmission first, built once: scripts/build-transmission-android.js, the NDK's)
run("node scripts/build-transmission-android.js");
// (and its own libtorrent, for a big download's pieces: scripts/build-libtorrent-android.js)
run("node scripts/build-libtorrent-android.js");
fresh("cluster");
run(`${gradlew} assembleClusterDebug`, ANDROID);

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
fs.mkdirSync(path.join(ROOT, "dist"), { recursive: true });
const copyApk = (flavor, name) => {
  const apk = path.join(ANDROID, "app", "build", "outputs", "apk", flavor, "debug", `app-${flavor}-debug.apk`);
  const out = path.join(ROOT, "dist", `${name}-${version}.apk`);
  const made = fs.readFileSync(apk);
  for (const part of ["assets/neckband-camera.js", "libneckbandlens.so"]) if (!made.includes(part)) throw new Error(`${name} lacks the neckband's camera (${part}: android/app/src/neckband)`);
  fs.copyFileSync(apk, out);
  console.log(`APK ready: ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
};
// (Cluster's copied before its 32-bit build, which Gradle puts in the same place)
copyApk("cluster", "Cluster");
// Cluster for 32-bit Android phones and tablets (the user, 2026-12-05: a tablet on 32-bit Android): the same app for
// 32-bit ARM (-Pcluster32: its own Python, ffmpeg-kit, Transmission and libtorrent, android/app/build.gradle).
run("node scripts/build-transmission-android.js --abi armeabi-v7a");
run("node scripts/build-libtorrent-android.js --abi armeabi-v7a");
fresh("cluster");
run(`${gradlew} assembleClusterDebug -Pcluster32`, ANDROID);
copyApk("cluster", "Cluster32");
for (const [flavor, name] of [["full", "HandTracker"], ["mouse", "HandMouse"], ["remote", "RemoteRecording"], ["converter", "RecordingConverter"], ["models", "3DModels"], ["plants", "PlantFungusNamer"], ["signs", "SignReader"], ["recipes", "RecipeBuilder"], ["clustercall", "ClusterCall"]]) {
  copyApk(flavor, name);
}
// Hand Tracker for 32-bit ARM phones and tablets (-Pfull32: their native libraries alone; the 64-bit one, copied above,
// has only 64-bit phones'; the user, 2026-12-12), after it, as Gradle puts it in the same place.
fresh("full");
run(`${gradlew} assembleFullDebug -Pfull32`, ANDROID);
copyApk("full", "HandTracker32");
