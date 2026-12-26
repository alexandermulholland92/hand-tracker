/**
 * build-play.js — Hand Tracker for Google Play (the user, 2026-11-30: "can you make an app bundle for hand tracker?",
 * Play-ready, as Hand Mouse was): its Android App Bundle (.aab), unsigned, for you to sign with your own upload key
 * (jarsigner) and upload. From android/app/build.gradle's "play" flavor: Hand Tracker itself (com.handtracker.app),
 * without its hidden dashboard features (Capture Sessions and Live Rigs: build-web.js --play, and their sign-in window
 * left out of its manifest). The APKs you install yourself (npm run android:apk) keep them. It builds 3D models on the
 * phone as they do, with COLMAP and OpenMVS (the user, 2026-12-12: "Have the play builder build 3d models too"), but
 * trains no splats: Google Play lets an app download no native code but from Google Play itself, and Brush's trainer is
 * downloaded the first time it's wanted ("No splats on Play").
 *   npm run android:aab   -> dist/HandTracker-<version>-unsigned.aab
 *
 * 1. assembles www/ (build-web.js) and copies it into the Android project (cap sync android): Capacitor's settings and
 *    its plugins' Android parts
 * 2. assembles Google Play's web files into android/app/src/play/assets (build-web.js --play), with those settings
 * 3. gets COLMAP and OpenMVS for phones (scripts/get-photogrammetry-android.js)
 * 4. runs Gradle's bundlePlayRelease with Android Studio's JDK and your Android SDK, checks the bundle's native
 *    libraries (COLMAP, OpenMVS and the neckband's camera for 64- and 32-bit phones, and no Brush), and copies it to dist/
 *
 * Build it from what's committed (a clean copy: git worktree), so nothing unfinished in this folder goes to Google Play.
 * Needs Android Studio (or JAVA_HOME + ANDROID_HOME pointing at a JDK 17+ and an Android SDK).
 */

const { execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const ANDROID = path.join(ROOT, "android");
const isWin = process.platform === "win32";

const firstExisting = (candidates) => candidates.find((p) => p && fs.existsSync(p));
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
const PLAY_ASSETS = path.join(ANDROID, "app", "src", "play", "assets");
fs.rmSync(PLAY_ASSETS, { recursive: true, force: true });
run(`node scripts/build-web.js --play --out "${path.join(PLAY_ASSETS, "public")}"`);
for (const f of ["capacitor.config.json", "capacitor.plugins.json"]) fs.copyFileSync(path.join(MAIN_ASSETS, f), path.join(PLAY_ASSETS, f));
// (its hidden dashboard features aren't in it: checked before Gradle runs)
for (const f of ["remote-core.js", "ops-sessions.js", "rig-live.js"]) {
  if (fs.existsSync(path.join(PLAY_ASSETS, "public", f))) throw new Error(`${f} is in Google Play's web files`);
}

// (COLMAP + OpenMVS: its 3D models built on the phone)
run("node scripts/get-photogrammetry-android.js");
// (and its small library for the Pro Neckband's camera)
run("node scripts/build-neckband-lens.js");

const gradlew = `"${path.join(ANDROID, isWin ? "gradlew.bat" : "gradlew")}"`;
run(`${gradlew} bundlePlayRelease`, ANDROID);

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const aab = path.join(ANDROID, "app", "build", "outputs", "bundle", "playRelease", "app-play-release.aab");
// The bundle's files' names (its zip's central directory).
function namesIn(zip) {
  const b = fs.readFileSync(zip);
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error(`${zip} isn't a zip`);
  const names = [];
  for (let p = b.readUInt32LE(end + 16), k = b.readUInt16LE(end + 10); k > 0; k--) {
    const n = b.readUInt16LE(p + 28);
    names.push(b.toString("utf8", p + 46, p + 46 + n));
    p += 46 + n + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return names;
}
const libs = namesIn(aab).filter((n) => n.startsWith("base/lib/"));
for (const abi of ["arm64-v8a", "armeabi-v7a"]) {
  for (const lib of ["libcolmap.so", "libopenmvs.so", "libneckbandlens.so"]) if (!libs.includes(`base/lib/${abi}/${lib}`)) throw new Error(`The bundle has no ${lib} for ${abi} phones.`);
}
if (libs.some((n) => n.endsWith("/libbrush.so"))) throw new Error("The bundle has Brush's trainer in it: Google Play's Hand Tracker trains no splats.");
const out = path.join(ROOT, "dist", `HandTracker-${version}-unsigned.aab`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.copyFileSync(aab, out);
console.log(`Bundle ready: ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB), unsigned: sign it with your upload key before uploading.`);
