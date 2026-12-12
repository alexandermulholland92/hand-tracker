// COLMAP 3.11.1 + OpenMVS 2.4.0 for Android phones (64- and 32-bit ARM), into the app as its native libraries
// (android/app/src/photogrammetry/jniLibs/<abi>/: libcolmap.so, libopenmvs.so and the NDK's libomp.so and
// libc++_shared.so they load), for PhotogrammetryPlugin: a 3D model built on the phone itself (the user, 2026-12-10:
// "Native COLMAP on Android"). Built by .github/workflows/android-photogrammetry.yml (branch android-photogrammetry),
// published on the photogrammetry-tools-android-1 pre-release; each zip checked against its SHA-256 here.
//   node scripts/get-photogrammetry-android.js          (got once: kept until a zip's checksum below changes)
//   node scripts/get-photogrammetry-android.js <zip> <abi>   (a zip of the workflow's own, before it's published: tries)
// Without them the app is built as before: "This phone (COLMAP + OpenMVS)" isn't offered.
// Brush's trainer too (libbrush.so, 64-bit phones: Gaussian splats on the phone, the user 2026-12-10: "start on the
// phone splats"), built by .github/workflows/brush-android.yml (branch brush-android), on the same pre-release.
//   node scripts/get-photogrammetry-android.js <zip> <abi> brush   (its zip, before it's published)
// Brush goes in 3D Models' libraries only (android/app/src/brush/jniLibs): Hand Tracker's APK leaves it out to be
// smaller and a phone downloads this same zip the first time it builds splats (the user, 2026-12-12: "optimize the code
// so that the apk for hand tracker isn't so large"), so PhotogrammetryPlugin.java names its address, size and SHA-256
// too: checked here against these.
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "android", "app", "src", "photogrammetry", "jniLibs");
const BRUSH_OUT = path.join(ROOT, "android", "app", "src", "brush", "jniLibs");
const RELEASE = "https://github.com/alexandermulholland92/hand-tracker/releases/download/photogrammetry-tools-android-1";
const LIBS = ["libcolmap.so", "libopenmvs.so", "libomp.so", "libc++_shared.so"];
const BRUSH = ["libbrush.so"];
const ZIPS = [
  { abi: "arm64-v8a", name: "photogrammetry-android-arm64-v8a.zip", libs: LIBS, what: "COLMAP + OpenMVS", sha256: "50d246467903073cb545ea7946425c03e6776357b4b797cedafcf4d105b80934" },
  { abi: "armeabi-v7a", name: "photogrammetry-android-armeabi-v7a.zip", libs: LIBS, what: "COLMAP + OpenMVS", sha256: "7b04aa076af7a3c01057176cc3da54d8be9f4ecc00b776b481bb7eb77ad8e2d8" },
  { abi: "arm64-v8a", name: "brush-android-arm64-v8a.zip", libs: BRUSH, what: "Brush", stamp: "brush-arm64-v8a", out: BRUSH_OUT, size: 58353352, sha256: "1cc996c3c7a677c44dc7feea6155abd0ea1c36eb3e9f4e3c438b541c3fb8f4ac" },
];

function get(url, hops = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "hand-tracker-build" } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).href, hops - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`${url}: ${res.statusCode}`));
      }
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("end", () => resolve(Buffer.concat(parts)));
      res.on("error", reject);
    }).on("error", reject);
  });
}

// One zip's libraries into its ABI's folder (only those: its licences and notes stay out of the app's libraries; the
// folder's other libraries, another zip's, kept).
function unpack(zip, abi, libs = LIBS, out = OUT) {
  const dir = path.join(out, abi);
  const tmp = `${dir}.part`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "unzip";
  if (process.platform === "win32") execFileSync(tar, ["-xf", zip, "-C", tmp], { stdio: "inherit" });
  else execFileSync("unzip", ["-q", "-o", zip, "-d", tmp], { stdio: "inherit" });
  const missing = libs.filter((n) => !fs.existsSync(path.join(tmp, n)));
  if (missing.length) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new Error(`${path.basename(zip)} has no ${missing.join(", ")}`);
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const n of libs) {
    fs.rmSync(path.join(dir, n), { force: true });
    fs.renameSync(path.join(tmp, n), path.join(dir, n));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

(async () => {
  if (process.argv[2]) {
    const brush = process.argv[4] === "brush";
    unpack(path.resolve(process.argv[2]), process.argv[3] || "arm64-v8a", brush ? BRUSH : LIBS, brush ? BRUSH_OUT : OUT);
    console.log(`${brush ? "Brush" : "COLMAP + OpenMVS"} for ${process.argv[3] || "arm64-v8a"} phones put in from ${process.argv[2]}.`);
    return;
  }
  // (the app's own download of Brush named as here: PhotogrammetryPlugin.java)
  {
    const z = ZIPS.find((x) => x.what === "Brush");
    const java = fs.readFileSync(path.join(ROOT, "android", "app", "src", "photogrammetry", "java", "com", "handtracker", "app", "PhotogrammetryPlugin.java"), "utf8");
    if (!java.includes(`"${RELEASE}/${z.name}"`) || !java.includes(`"${z.sha256}"`) || !java.includes(`${z.size}L`))
      throw new Error("PhotogrammetryPlugin.java's BRUSH_URL, BRUSH_SHA256 and BRUSH_SIZE aren't Brush's zip here: make them the same.");
  }
  // (Brush was in the photogrammetry libraries, which Hand Tracker has too, until 2026-12-12: moved to 3D Models' own)
  for (const n of BRUSH) {
    const old = path.join(OUT, "arm64-v8a", n), now = path.join(BRUSH_OUT, "arm64-v8a", n);
    if (!fs.existsSync(old)) continue;
    fs.mkdirSync(path.dirname(now), { recursive: true });
    if (!fs.existsSync(now)) fs.renameSync(old, now);
    else fs.rmSync(old, { force: true });
    const stamp = path.join(OUT, "brush-arm64-v8a.sha256");
    if (fs.existsSync(stamp)) fs.renameSync(stamp, path.join(BRUSH_OUT, "brush-arm64-v8a.sha256"));
  }
  for (const z of ZIPS) {
    const out = z.out || OUT;
    const dir = path.join(out, z.abi);
    const stamp = path.join(out, `${z.stamp || z.abi}.sha256`); // (beside the ABI folders, not in one: only .so files go in those)
    if (!z.sha256) {
      console.log(`${z.what} for ${z.abi} phones: not published yet, so not in the app.`);
      continue;
    }
    if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === z.sha256 && z.libs.every((n) => fs.existsSync(path.join(dir, n)))) continue;
    const data = await get(`${RELEASE}/${z.name}`);
    const sum = crypto.createHash("sha256").update(data).digest("hex");
    if (sum !== z.sha256) throw new Error(`${z.name} isn't the one published (its SHA-256 is ${sum}).`);
    const zip = path.join(out, z.name);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(zip, data);
    unpack(zip, z.abi, z.libs, out);
    fs.rmSync(zip, { force: true });
    fs.writeFileSync(stamp, z.sha256);
    console.log(`${z.what} for ${z.abi} phones: in the app (${(data.length / 1048576).toFixed(1)} MB).`);
  }
})().catch((e) => {
  console.error(`3D tools for phones: ${e.message}`);
  process.exit(1);
});
