// COLMAP 3.11.1 + OpenMVS 2.4.0 for Android phones (64- and 32-bit ARM), into the app as its native libraries
// (android/app/src/photogrammetry/jniLibs/<abi>/: libcolmap.so, libopenmvs.so and the NDK's libomp.so and
// libc++_shared.so they load), for PhotogrammetryPlugin: a 3D model built on the phone itself (the user, 2026-12-10:
// "Native COLMAP on Android"). Built by .github/workflows/android-photogrammetry.yml (branch android-photogrammetry),
// published on the photogrammetry-tools-android-2 pre-release; each zip checked against its SHA-256 here. (-2, 2026-12-30:
// the 64-bit ones laid out for phones with 16 KB memory pages, as Google Play asks of every update from 2027-02-01.)
//   node scripts/get-photogrammetry-android.js          (got once: kept until a zip's checksum below changes)
//   node scripts/get-photogrammetry-android.js <zip> <abi>   (a zip of the workflow's own, before it's published: tries)
// Without them the app is built as before: "This phone (COLMAP + OpenMVS)" isn't offered.
// Brush's trainer (libbrush.so, 64-bit phones: Gaussian splats on the phone, the user 2026-12-10: "start on the phone
// splats"), built by .github/workflows/brush-android.yml (branch brush-android), is on the first pre-release but in no
// app: a phone downloads its zip the first time it builds splats (the user, 2026-12-12: "optimize the code so that the
// apk for hand tracker isn't so large", "have 3d builder download brush"; Google Play's Hand Tracker trains none), so
// BrushTrainer.java names its address, size and SHA-256: checked here against these.
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "android", "app", "src", "photogrammetry", "jniLibs");
const RELEASES = "https://github.com/alexandermulholland92/hand-tracker/releases/download";
const RELEASE = `${RELEASES}/photogrammetry-tools-android-2`;
const LIBS = ["libcolmap.so", "libopenmvs.so", "libomp.so", "libc++_shared.so"];
const ZIPS = [
  { abi: "arm64-v8a", name: "photogrammetry-android-arm64-v8a.zip", libs: LIBS, what: "COLMAP + OpenMVS", sha256: "dd82110b442498f5902e76fcd6d0c675eec34fefe3ec15908163d6481e1c0a89" },
  { abi: "armeabi-v7a", name: "photogrammetry-android-armeabi-v7a.zip", libs: LIBS, what: "COLMAP + OpenMVS", sha256: "e54ff5e2e4f3cf44a3a63cf43caecfd743fbdeeb58ad08fef1030180a58d8730" },
];
// Brush's (the phone's own download: BrushTrainer.java)
const BRUSH_RELEASE = `${RELEASES}/photogrammetry-tools-android-1`;
const BRUSH_ZIP = { name: "brush-android-arm64-v8a.zip", size: 58353352, sha256: "1cc996c3c7a677c44dc7feea6155abd0ea1c36eb3e9f4e3c438b541c3fb8f4ac" };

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
function unpack(zip, abi, libs = LIBS) {
  const dir = path.join(OUT, abi);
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
    unpack(path.resolve(process.argv[2]), process.argv[3] || "arm64-v8a");
    console.log(`COLMAP + OpenMVS for ${process.argv[3] || "arm64-v8a"} phones put in from ${process.argv[2]}.`);
    return;
  }
  // (the phone's own download of Brush named as here: BrushTrainer.java)
  {
    const java = fs.readFileSync(path.join(ROOT, "android", "app", "src", "splats", "java", "com", "handtracker", "app", "BrushTrainer.java"), "utf8");
    if (!java.includes(`"${BRUSH_RELEASE}/${BRUSH_ZIP.name}"`) || !java.includes(`"${BRUSH_ZIP.sha256}"`) || !java.includes(`${BRUSH_ZIP.size}L`))
      throw new Error("BrushTrainer.java's URL, SHA256 and SIZE aren't Brush's zip here: make them the same.");
  }
  // (Brush was among the photogrammetry libraries, which Google Play's Hand Tracker has too now, until 2026-12-12, then
  // for a few hours in 3D Models' own (android/app/src/brush): in no app now)
  fs.rmSync(path.join(OUT, "arm64-v8a", "libbrush.so"), { force: true });
  fs.rmSync(path.join(OUT, "brush-arm64-v8a.sha256"), { force: true });
  fs.rmSync(path.join(ROOT, "android", "app", "src", "brush"), { recursive: true, force: true });
  for (const z of ZIPS) {
    const dir = path.join(OUT, z.abi);
    const stamp = path.join(OUT, `${z.abi}.sha256`); // (beside the ABI folders, not in one: only .so files go in those)
    if (!z.sha256) {
      console.log(`${z.what} for ${z.abi} phones: not published yet, so not in the app.`);
      continue;
    }
    if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === z.sha256 && z.libs.every((n) => fs.existsSync(path.join(dir, n)))) continue;
    const data = await get(`${RELEASE}/${z.name}`);
    const sum = crypto.createHash("sha256").update(data).digest("hex");
    if (sum !== z.sha256) throw new Error(`${z.name} isn't the one published (its SHA-256 is ${sum}).`);
    const zip = path.join(OUT, z.name);
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(zip, data);
    unpack(zip, z.abi, z.libs);
    fs.rmSync(zip, { force: true });
    fs.writeFileSync(stamp, z.sha256);
    console.log(`${z.what} for ${z.abi} phones: in the app (${(data.length / 1048576).toFixed(1)} MB).`);
  }
})().catch((e) => {
  console.error(`3D tools for phones: ${e.message}`);
  process.exit(1);
});
