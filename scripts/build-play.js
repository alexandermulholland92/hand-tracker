/**
 * build-play.js — Hand Tracker for Google Play (the user, 2026-11-30: "can you make an app bundle for hand tracker?",
 * Play-ready, as Hand Mouse was): its Android App Bundle (.aab), unsigned, for you to sign with your own upload key
 * (jarsigner) and upload. From android/app/build.gradle's "play" flavor: Hand Tracker itself (com.handtracker.app),
 * without its hidden dashboard features (Capture Sessions and Live Rigs: build-web.js --play, and their sign-in window
 * left out of its manifest). The APKs you install yourself (npm run android:apk) keep them.
 *   npm run android:aab   -> dist/HandTracker-<version>-unsigned.aab
 *
 * 1. assembles www/ (build-web.js) and copies it into the Android project (cap sync android): Capacitor's settings and
 *    its plugins' Android parts
 * 2. assembles Google Play's web files into android/app/src/play/assets (build-web.js --play), with those settings
 * 3. runs Gradle's bundlePlayRelease with Android Studio's JDK and your Android SDK, and copies the bundle to dist/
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

const gradlew = `"${path.join(ANDROID, isWin ? "gradlew.bat" : "gradlew")}"`;
run(`${gradlew} bundlePlayRelease`, ANDROID);

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const aab = path.join(ANDROID, "app", "build", "outputs", "bundle", "playRelease", "app-play-release.aab");
const out = path.join(ROOT, "dist", `HandTracker-${version}-unsigned.aab`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.copyFileSync(aab, out);
console.log(`Bundle ready: ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB), unsigned: sign it with your upload key before uploading.`);
