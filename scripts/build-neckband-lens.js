/**
 * build-neckband-lens.js — the small library every Android app has for the Pro Neckband's own camera
 * (android/app/src/neckband/cpp/neckband_lens.c, NeckbandLens.java's other half), built with the Android NDK's compiler for
 * each kind of chip an app of ours may be put on: android/app/src/neckband/jniLibs/<chip>/libneckbandlens.so.
 *   node scripts/build-neckband-lens.js
 * (build-android.js and build-play.js run it before Gradle.) An app built without it still runs: on a neckband its camera is
 * then asked for in Android's Java way alone. Needs the NDK: ANDROID_NDK_HOME, or one of the Android SDK's own.
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const NECKBAND = path.join(__dirname, "..", "android", "app", "src", "neckband");
const CHIPS = { "arm64-v8a": "aarch64-linux-android", "armeabi-v7a": "armv7a-linux-androideabi", x86_64: "x86_64-linux-android", x86: "i686-linux-android" };
const ANDROID = 24; // (minSdkVersion, android/variables.gradle: the first with this camera)
const { env, platform } = process;

const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || (platform === "win32" ? path.join(env.LOCALAPPDATA || "", "Android", "Sdk") : path.join(os.homedir(), platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk"));
const own = path.join(sdk, "ndk");
const ndks = [env.ANDROID_NDK_HOME, env.ANDROID_NDK_ROOT, ...(fs.existsSync(own) ? fs.readdirSync(own).sort().reverse().map((v) => path.join(own, v)) : [])];
const host = { win32: "windows-x86_64", darwin: "darwin-x86_64" }[platform] || "linux-x86_64";
const clang = ndks.filter(Boolean).map((ndk) => path.join(ndk, "toolchains", "llvm", "prebuilt", host, "bin", platform === "win32" ? "clang.exe" : "clang")).find((file) => fs.existsSync(file));
if (!clang) {
  console.error(`No Android NDK (ANDROID_NDK_HOME, or one in ${own}): the neckband's camera needs it.`);
  process.exit(1);
}

for (const [chip, target] of Object.entries(CHIPS)) {
  const out = path.join(NECKBAND, "jniLibs", chip, "libneckbandlens.so");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // (its parts 16 KB apart: Android 15 and later may run with memory pages that big)
  execFileSync(clang, [`--target=${target}${ANDROID}`, "-shared", "-fPIC", "-O2", "-s", "-Wall", "-Wextra", "-Wl,--no-undefined", "-Wl,-soname,libneckbandlens.so", "-Wl,-z,max-page-size=16384",
    "-o", out, path.join(NECKBAND, "cpp", "neckband_lens.c"), "-lcamera2ndk", "-landroid"], { stdio: "inherit" });
  console.log(`Ready: ${path.relative(path.join(__dirname, ".."), out)} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
}
