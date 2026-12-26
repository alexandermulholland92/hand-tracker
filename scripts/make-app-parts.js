/**
 * make-app-parts.js — the parts Hand Tracker's Android APK leaves out to be smaller (the user, 2026-12-12: "optimize the
 * code so that the apk for hand tracker isn't so large"), each downloaded by the app the first time it's wanted
 * (app-parts.js, AppPartsPlugin.java) from the app-parts pre-release (RELEASE below), and kept on the phone:
 *   video-converter   the video converter's engine (ffmpeg.wasm's core)
 *   readable-text     readable text's reader (Tesseract's engine and its English)
 *   far-hands         far-away hands' body model (MediaPipe Pose)
 *   face-body         Sign Reader's face and body finder (MediaPipe's tasks and two models; 2026-12-25)
 *
 *   node scripts/make-app-parts.js
 *        builds the website's files (build-web.js, into a folder of its own), zips each part's files from them into
 *        dist/app-parts/ (their paths as the app has them, under public/), and writes scripts/app-parts.json: each zip's
 *        size and SHA-256 and each of its files'. Then publish the zips on the release RELEASE names (a new one, its
 *        number one more, when they've changed: the app's builds before then still download the old ones).
 *   require("./make-app-parts").leaveOut(publicDir)
 *        (scripts/build-android.js, Hand Tracker's files) each part whose files there are those in
 *        scripts/app-parts.json taken out, and public/app-parts.json written saying where each is downloaded from;
 *        a part whose files there differ (a library updated since its zip was made) is kept in the APK.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const MANIFEST = path.join(__dirname, "app-parts.json");
const RELEASE = "app-parts-1";
const DOWNLOAD = `https://github.com/alexandermulholland92/hand-tracker/releases/download/${RELEASE}`;
// Each part: its name (its zip's), what it is (said while it downloads), and the folders it's all of (as the app's
// files have them: build-web.js's vendor/), or single files; and the release its zip is on, where that's another.
const PARTS = [
  { name: "video-converter", title: "the video converter", folders: ["vendor/@ffmpeg/core/dist/umd/"] },
  { name: "readable-text", title: "readable text's reader", folders: ["vendor/tesseract.js-core/", "vendor/@tesseract.js-data/eng/4.0.0_best_int/"] },
  { name: "far-hands", title: "far-away hands' body model", folders: ["vendor/@mediapipe/pose/"] },
  { name: "face-body", title: "the face and body finder", folders: ["vendor/@mediapipe/tasks-vision/", "models/pose_landmarker_lite.task", "models/face_landmarker.task"], release: "app-parts-2" },
];

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

// Every file under the folder (its path from the app's files, with "/"), or the one file.
function filesUnder(publicDir, folder) {
  if (!folder.endsWith("/")) return fs.existsSync(path.join(publicDir, folder)) ? [folder] : [];
  const out = [];
  const walk = (rel) => {
    const abs = path.join(publicDir, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = `${rel}${e.name}`;
      if (e.isDirectory()) walk(`${r}/`);
      else out.push(r);
    }
  };
  walk(folder);
  return out.sort();
}

// ---------- zips (deflated, their times fixed: the same files make the same zip) ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  const DOS_TIME = 0, DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1; // (1 Jan 2026)
  for (const { name, data } of entries) {
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const store = packed.length >= data.length;
    const body = store ? data : packed;
    const n = Buffer.from(name, "utf8"), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // (UTF-8 names)
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, body);
    centrals.push(central, n);
    offset += local.length + n.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ---------- the build's side ----------
function leaveOut(publicDir) {
  const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, "utf8")) : { parts: [] };
  const out = [];
  for (const part of manifest.parts || []) {
    const here = part.folders.flatMap((f) => filesUnder(publicDir, f));
    const same = here.length === Object.keys(part.files).length && here.every((f) => part.files[f] === sha256(fs.readFileSync(path.join(publicDir, f))));
    if (!same) {
      console.warn(`The app keeps ${part.title} in: its files aren't those in ${part.release || manifest.release}'s ${part.name}.zip (run node scripts/make-app-parts.js, and publish its zips as a new release).`);
      continue;
    }
    for (const f of here) fs.rmSync(path.join(publicDir, f));
    out.push({ name: part.name, title: part.title, url: `https://github.com/alexandermulholland92/hand-tracker/releases/download/${part.release || manifest.release}/${part.name}.zip`, sha256: part.sha256, size: part.size, prefixes: part.folders });
    console.log(`Left out of the APK, downloaded the first time it's wanted: ${part.title} (${(part.size / 1048576).toFixed(1)} MB).`);
  }
  fs.writeFileSync(path.join(publicDir, "app-parts.json"), JSON.stringify({ parts: out }, null, 1));
  return out;
}

// ---------- making the zips ----------
function make() {
  const web = path.join(ROOT, "dist", "app-parts", "www");
  fs.rmSync(web, { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(__dirname, "build-web.js"), "--out", web], { cwd: ROOT, stdio: "inherit" });
  const parts = [];
  for (const p of PARTS) {
    const files = p.folders.flatMap((f) => filesUnder(web, f));
    if (!files.length) throw new Error(`${p.name}: no files under ${p.folders.join(", ")}`);
    const entries = files.map((f) => ({ name: f, data: fs.readFileSync(path.join(web, f)) }));
    const data = zip(entries);
    fs.writeFileSync(path.join(ROOT, "dist", "app-parts", `${p.name}.zip`), data);
    parts.push({ ...p, size: data.length, sha256: sha256(data), files: Object.fromEntries(entries.map((e) => [e.name, sha256(e.data)])) });
    console.log(`${p.name}.zip: ${files.length} files, ${(data.length / 1048576).toFixed(1)} MB`);
  }
  fs.rmSync(web, { recursive: true, force: true });
  fs.writeFileSync(MANIFEST, JSON.stringify({ release: RELEASE, parts }, null, 1) + "\n");
  console.log(`Written: scripts/app-parts.json. Publish dist/app-parts/*.zip on the ${RELEASE} pre-release (${DOWNLOAD}/), or the one its part names.`);
}

module.exports = { leaveOut, PARTS };
if (require.main === module) {
  fs.mkdirSync(path.join(ROOT, "dist", "app-parts"), { recursive: true });
  make();
}
