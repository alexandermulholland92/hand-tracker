/**
 * photogrammetry.js — a 3D model built from photos (a video's pictures, a live camera's, or pictures sent from a phone or
 * the website) on this computer, with COLMAP (where each picture was taken) and OpenMVS (dense points, a mesh, its
 * texture), as a GLB (the user, 2026-12-01: "can you update the app to take photogrammetry data to use as a 3d render?",
 * built "this PC, via Cluster" and on Linux too).
 *
 * The tools: their own builds (no CUDA: any computer), found where they're kept (the app's data folder, where "Get the
 * tools" puts them; ~/Photogrammetry; HAND_TRACKER_PHOTOGRAMMETRY) or on the PATH. Get the tools downloads them from
 * their GitHub releases, each checked against its checksum: Windows (x64) COLMAP 4.2.1 and OpenMVS 2.4.0, a Mac (Apple
 * silicon) both, Linux (x64 and a Raspberry Pi's 64-bit ARM) both, COLMAP 3.11.1 our own build with its libraries beside
 * it, no apt or password needed (.github/workflows/colmap-linux.yml; the user, 2026-12-10: "make sure it works on
 * computers and pis natively too", "Build our own (no sudo)").
 *
 * Each build in a folder of its own (the pictures, COLMAP's database and models, OpenMVS's scene), deleted after; its
 * programs at the app's own priority (normal) on half the processor's threads, so the computer stays usable (on a
 * Windows PC held to the first five eighths of them too: holdToCores).
 *
 *   const pg = new Photogrammetry({ dataDir })
 *   pg.tools()                        -> { colmap, openmvs, ready, why }
 *   await pg.getTools(onProgress)     -> tools()                     onProgress({ stage, progress, message })
 *   const id = pg.start()                                            a new build: its folder
 *   await pg.addImage(id, name, bytes)                               one picture (JPEG or PNG)
 *   await pg.build(id, onProgress, { engine })  -> { files, images, registered, seconds, upright, metresPerUnit, ... }
 *        engine "apple": Apple's Object Capture instead, on a Mac (objectcapture-helper-mac: RealityKit's
 *        PhotogrammetrySession, macOS 12 and later; tools().apple says whether this Mac can)
 *   pg.cancel(id)
 */

const { spawn, execFile, execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const os = require("os");
const path = require("path");

const TOOLS = {
  win32: [
    { name: "colmap-4.2.1", url: "https://github.com/colmap/colmap/releases/download/4.2.1/colmap-x64-windows-nocuda.zip",
      sha256: "c493d88cb4a43f21afba42cb55bf786e5434a0420e73db0ba1454c5d8b3686ae", size: 127731595 },
    { name: "openmvs-2.4.0", url: "https://github.com/cdcseacave/openMVS/releases/download/v2.4.0/OpenMVS_Windows_x64.zip",
      sha256: "0c31660c15c9ebc4c106873cf67564d9570d404aef7a6403451da1b6178b2167", size: 22363227 },
  ],
  darwin: [
    { name: "colmap-4.2.1", url: "https://github.com/colmap/colmap/releases/download/4.2.1/colmap-arm64-macos.zip",
      sha256: "1fe9d65bddd61e0598f3087641cb14c4d4d4c74529e9f58911e8a5238a140a04", size: 83073913, arch: "arm64" },
    { name: "openmvs-2.4.0", url: "https://github.com/cdcseacave/openMVS/releases/download/v2.4.0/OpenMVS_macOS_arm64.zip",
      sha256: "3d4c616c97031b1ab6e2eecb0ddd5614fb99513c0782a32c9350602faf38799b", size: 68347008, arch: "arm64" },
  ],
  linux: [
    { name: "colmap-3.11.1", url: "https://github.com/alexandermulholland92/hand-tracker/releases/download/photogrammetry-tools-1/colmap-3.11.1-linux-x64.zip",
      sha256: "fbdc8b5bdc2f2161e46496cacc2cf54fcaa1df39bb586a4bb42f1c95ebc248d8", size: 16955693, arch: "x64" },
    { name: "colmap-3.11.1", url: "https://github.com/alexandermulholland92/hand-tracker/releases/download/photogrammetry-tools-1/colmap-3.11.1-linux-arm64.zip",
      sha256: "1fb25558fd775ce721c75c7c3ae430613c01ccb071b82549be2ab4ce8e4cdc6a", size: 15120066, arch: "arm64" },
    { name: "openmvs-2.4.0", url: "https://github.com/cdcseacave/openMVS/releases/download/v2.4.0/OpenMVS_Ubuntu_x64.zip",
      sha256: "7104ae1ddd6ca38fbca9e0e4a70b20af59e21e0b497eb7181c864fbf38ca8d00", size: 165398013, arch: "x64" },
    // (a Raspberry Pi's, 64-bit ARM: OpenMVS has none of its own, so GitHub's build makes it, Debian 12's libraries
    // beside it (.github/workflows/openmvs-arm.yml); checked with Debian 12's and 13's COLMAP (the user, 2026-12-05, the
    // Pi named Cloud: "it didn't let me pick the option: this computer (COLMAP + OpenMVS)"))
    { name: "openmvs-2.4.0", url: "https://github.com/alexandermulholland92/hand-tracker/releases/download/photogrammetry-tools-1/openmvs-2.4.0-linux-arm64.zip",
      sha256: "60265d4dd85905a98f5617348207c30848fdc3c50a83fb2c68584d4b019550a8", size: 69853736, arch: "arm64" },
  ],
};
const EXE = process.platform === "win32" ? ".exe" : "";
// Apple's Object Capture on a Mac (scripts/build-mac-helper.js builds it; outside app.asar, as programs must be)
const APPLE_HELPER = path.join(__dirname, "objectcapture-helper-mac").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const MAX_SIZE = 1600; // (pictures used up to this big: enough for a small object, and quick)

// On a Windows PC each of a build's programs is held to the first five eighths of the processor's threads (0 to 4 of 8,
// the same as its owner's own long jobs and Cluster's), so the rest stay free for the computer's other work (the user,
// 2026-12-06: "Same 5 threads" for Cluster's jobs, "Yes, the same" for this app's builds: this PC crashed when its
// processor was kept at its whole). COLMAP and OpenMVS are one program each, so holding them just after they start
// holds all their threads.
function jobCores(n = os.cpus().length) {
  return Math.max(1, Math.floor((n * 5) / 8));
}

function holdToCores(pid) {
  const n = os.cpus().length, k = jobCores(n);
  if (process.platform !== "win32" || !pid || k >= n) return;
  const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  execFile(ps, ["-NoProfile", "-NonInteractive", "-Command", `try { (Get-Process -Id ${pid} -ErrorAction Stop).ProcessorAffinity = [IntPtr]${2 ** k - 1} } catch {}`],
    { windowsHide: true, timeout: 30000 }, () => {});
}

// OpenMVS sets its own priority from --process-priority (its own default, below normal, a busy computer starves): the
// app's own, never above it (Windows' classes as Node gives them: 19 low, 10 below normal, 0 normal, -7 above normal).
function openmvsPriority() {
  let p = 0;
  try {
    p = os.getPriority();
  } catch (e) {
    p = 0;
  }
  return String(p >= 19 ? -3 : p >= 10 ? -1 : p >= 0 ? 0 : p >= -7 ? 1 : 2);
}

// A file named so under dir (a few folders deep), or null.
function find(dir, name, depth = 5) {
  if (depth < 0) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return path.join(dir, e.name);
  for (const e of entries) {
    if (!e.isDirectory() || /^(plugins|lib|share|doc|include|__MACOSX)$/i.test(e.name)) continue;
    const got = find(path.join(dir, e.name), name, depth - 1);
    if (got) return got;
  }
  return null;
}

function onPath(name) {
  try {
    const out = execFileSync(process.platform === "win32" ? "where" : "which", [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).find(Boolean) || null;
  } catch {
    return null;
  }
}

function download(url, file, size, onProgress) {
  return new Promise((resolve, reject) => {
    const get = (u, hops) => {
      https.get(u, { headers: { "User-Agent": "HandTracker" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 6) {
          res.resume();
          return get(new URL(res.headers.location, u).href, hops + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`${path.basename(url)}: HTTP ${res.statusCode}`));
        }
        const out = fs.createWriteStream(file);
        let got = 0;
        res.on("data", (d) => {
          got += d.length;
          if (onProgress) onProgress(Math.min(1, got / (size || Number(res.headers["content-length"]) || 1)));
        });
        res.pipe(out);
        out.on("finish", () => out.close(() => resolve(got)));
        out.on("error", reject);
        res.on("error", reject);
      }).on("error", reject);
    };
    get(url, 0);
  });
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}

// A zip unpacked into dir: Windows' own tar (bsdtar reads zips), elsewhere unzip.
function unzip(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") {
    execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-xf", file, "-C", dir], { stdio: "ignore" });
  } else {
    try {
      execFileSync("unzip", ["-q", "-o", file, "-d", dir], { stdio: "ignore" });
    } catch (e) {
      // (no unzip: Python's, which every Raspberry Pi OS has; the programs' run permission is set after)
      if (e.code !== "ENOENT") throw e;
      execFileSync("python3", ["-m", "zipfile", "-e", file, dir], { stdio: "ignore" });
    }
  }
}

// How many pictures a COLMAP model has placed (images.bin starts with their count).
function registered(modelDir) {
  try {
    const fd = fs.openSync(path.join(modelDir, "images.bin"), "r");
    const b = Buffer.alloc(8);
    fs.readSync(fd, b, 0, 8, 0);
    fs.closeSync(fd);
    return Number(b.readBigUInt64LE(0));
  } catch {
    return 0;
  }
}

const MAX_FACES = 200000; // (a built model's mesh: at most this many triangles)

// How small OpenMVS makes its depth maps (1: half the pictures' size, 2: a quarter, 3: an eighth): the most detail that
// fits in half the memory free now, as it keeps every picture's depth map at once (about 64 bytes a pixel; the user,
// 2026-12-10: pi, 4 GB, ran out of memory and stopped answering at half size with 90 pictures, and the LG Wing's app
// crashed there). The same rule in Cluster (jobs.py dense_level) and on phones (PhotogrammetryPlugin.denseLevel).
function denseLevel(pictures, free = os.freemem()) {
  const pixels = MAX_SIZE * MAX_SIZE * 0.75;
  for (let level = 1; level < 3; level++) if (pictures * (pixels / 4 ** level) * 64 <= free / 2) return level;
  return 3;
}

class Photogrammetry {
  constructor({ dataDir, threads } = {}) {
    this.root = path.join(dataDir || os.tmpdir(), "photogrammetry");
    this.threads = threads || Math.max(1, Math.floor(os.cpus().length / 2));
    this.jobs = new Map();
  }

  places() {
    return [process.env.HAND_TRACKER_PHOTOGRAMMETRY, this.root, path.join(os.homedir(), "Photogrammetry")].filter(Boolean);
  }

  tools() {
    let colmap = null, openmvs = null;
    for (const dir of this.places()) {
      colmap = colmap || find(dir, `colmap${EXE}`);
      const iface = openmvs ? null : find(dir, `InterfaceCOLMAP${EXE}`);
      if (iface) openmvs = path.dirname(iface);
    }
    colmap = colmap || onPath("colmap");
    if (!openmvs) {
      const iface = onPath("InterfaceCOLMAP") || ["/usr/local/bin/OpenMVS/InterfaceCOLMAP", "/usr/bin/OpenMVS/InterfaceCOLMAP"].find((p) => fs.existsSync(p));
      if (iface) openmvs = path.dirname(iface);
    }
    const ready = !!(colmap && openmvs);
    const can = (TOOLS[process.platform] || []).filter((t) => !t.arch || t.arch === process.arch);
    const why = ready ? "" : !can.length ? "COLMAP and OpenMVS have no ready-made builds for this computer" : "COLMAP and OpenMVS aren't on this computer yet";
    return { colmap, openmvs, ready, why, canGet: can.length > 0, apple: this.appleReady() };
  }

  // Whether this Mac can run Apple's Object Capture (its helper asked once).
  appleReady() {
    if (process.platform !== "darwin") return false;
    if (this.apple === undefined) {
      try {
        this.apple = fs.existsSync(APPLE_HELPER) && JSON.parse(execFileSync(APPLE_HELPER, ["--check"], { encoding: "utf8", timeout: 20000 }).trim().split("\n").pop()).ok === true;
      } catch {
        this.apple = false;
      }
    }
    return this.apple;
  }

  // Apple's Object Capture: the model from the pictures, as OBJ with its MTL and pictures (its size not known).
  async buildApple(j, onProgress) {
    const t0 = Date.now();
    const out = path.join(j.dir, "apple");
    let why = "";
    onProgress({ stage: "apple", progress: 0.02, message: `Apple's Object Capture: making the model from ${j.images} pictures…` });
    await this.run(j, APPLE_HELPER, [path.join(j.dir, "images"), out, "medium"], j.dir, (line) => {
      try {
        const m = JSON.parse(line);
        if (typeof m.progress === "number") onProgress({ stage: "apple", progress: 0.02 + 0.95 * m.progress, message: `Apple's Object Capture: ${Math.round(m.progress * 100)}%` });
        if (m.error) why = m.error;
      } catch {}
    }).catch((e) => {
      throw new Error(why ? `Object Capture couldn't make it: ${why}` : e.message);
    });
    const files = fs.existsSync(out) ? fs.readdirSync(out).filter((n) => /\.(obj|mtl|png|jpe?g)$/i.test(n)) : [];
    if (!files.some((n) => /\.obj$/i.test(n))) throw new Error("Object Capture didn't write the model.");
    const parts = await Promise.all(files.map(async (n) => ({ name: n, data: await fs.promises.readFile(path.join(out, n)) })));
    onProgress({ stage: "done", progress: 1, message: "Built." });
    return { files: parts, images: j.images, registered: j.images, seconds: Math.round((Date.now() - t0) / 1000), upright: false, metresPerUnit: null, realPoints: 0, realSpread: null };
  }

  async getTools(onProgress = () => {}) {
    const all = (TOOLS[process.platform] || []).filter((t) => !t.arch || t.arch === process.arch);
    if (!all.length) throw new Error("There are no ready-made COLMAP and OpenMVS builds for this computer.");
    // (only what this computer hasn't got already: a COLMAP or OpenMVS of its own is used as it is)
    const have = this.tools();
    const list = all.filter((t) => !(/^colmap/.test(t.name) ? have.colmap : have.openmvs));
    fs.mkdirSync(this.root, { recursive: true });
    for (const [k, t] of list.entries()) {
      const dest = path.join(this.root, t.name);
      if (fs.existsSync(dest) && fs.readdirSync(dest).length) continue;
      const zip = path.join(this.root, `${t.name}.zip.part`);
      const label = path.basename(t.url);
      onProgress({ stage: "download", progress: k / list.length, message: `Downloading ${label} (${Math.round(t.size / 1048576)} MB)…` });
      await download(t.url, zip, t.size, (p) => onProgress({ stage: "download", progress: (k + p * 0.9) / list.length, message: `Downloading ${label}…` }));
      const sum = await sha256(zip);
      if (sum !== t.sha256) {
        fs.rmSync(zip, { force: true });
        throw new Error(`${label} didn't download whole (its checksum doesn't match GitHub's): try again.`);
      }
      onProgress({ stage: "unpack", progress: (k + 0.95) / list.length, message: `Unpacking ${label}…` });
      const tmp = `${dest}.part`;
      fs.rmSync(tmp, { recursive: true, force: true });
      unzip(zip, tmp);
      fs.renameSync(tmp, dest);
      fs.rmSync(zip, { force: true });
      if (process.platform !== "win32") {
        // (zips don't keep the programs' run permission everywhere)
        for (const exe of ["colmap", "InterfaceCOLMAP", "DensifyPointCloud", "ReconstructMesh", "TextureMesh"]) {
          const f = find(dest, exe);
          if (f) fs.chmodSync(f, 0o755);
        }
      }
    }
    onProgress({ stage: "ready", progress: 1, message: "COLMAP and OpenMVS are ready." });
    return this.tools();
  }

  start() {
    const id = crypto.randomBytes(6).toString("hex");
    const dir = path.join(this.root, "builds", id);
    fs.mkdirSync(path.join(dir, "images"), { recursive: true });
    this.jobs.set(id, { dir, images: 0, child: null, canceled: false });
    return id;
  }

  job(id) {
    const j = this.jobs.get(String(id));
    if (!j) throw new Error("That build isn't going on any more.");
    return j;
  }

  async addImage(id, name, bytes) {
    const j = this.job(id);
    const ext = /\.png$/i.test(name) ? ".png" : ".jpg";
    const file = path.join(j.dir, "images", `${String(j.images + 1).padStart(4, "0")}${ext}`);
    await fs.promises.writeFile(file, Buffer.from(bytes));
    j.images++;
    return j.images;
  }

  // The depth an OAK camera measured with the picture added last (its number n): 16-bit mm, little-endian, rows top
  // to bottom, meta { w, h, colourW, colourH } (the picture's size, which the depth covers). With these, the model
  // gets its real size (realSize).
  async addDepth(id, n, meta, bytes) {
    const j = this.job(id);
    const dir = path.join(j.dir, "depth");
    fs.mkdirSync(dir, { recursive: true });
    const name = String(Number(n) || j.images).padStart(4, "0");
    const m = { w: Number(meta.w), h: Number(meta.h), colourW: Number(meta.colourW), colourH: Number(meta.colourH) };
    if (!(m.w > 0 && m.h > 0 && m.colourW > 0 && m.colourH > 0) || Buffer.from(bytes).length !== m.w * m.h * 2) throw new Error("That depth picture isn't whole.");
    await fs.promises.writeFile(path.join(dir, `${name}.bin`), Buffer.from(bytes));
    await fs.promises.writeFile(path.join(dir, `${name}.json`), JSON.stringify(m));
    j.depths = (j.depths || 0) + 1;
    return j.depths;
  }

  // Bare paper round the object added to OpenMVS's dense points (model-paper.js), the pictures read with Electron's own
  // image decoder. -> { file, paperPoints } for ReconstructMesh's -p, or null (the mesh from OpenMVS's own points, as
  // before: no plane under the object, too little paper, anything odd).
  async paperPoints(j, dense) {
    const src = path.join(dense, "scene_dense.ply"), out = path.join(dense, "scene_paper.ply");
    let nativeImage = null;
    try {
      ({ nativeImage } = require("electron"));
    } catch (e) {
      nativeImage = null;
    }
    if (!nativeImage || !fs.existsSync(src)) return null;
    const decode = (file) => {
      const im = nativeImage.createFromPath(file);
      if (im.isEmpty()) return null;
      const { width, height } = im.getSize();
      return { width, height, data: im.toBitmap(), bgra: true };
    };
    try {
      const r = await require("./model-paper").run(dense, src, out, { decode });
      fs.appendFileSync(path.join(j.dir, "build.log"), `\n(bare paper's points: ${JSON.stringify(r)})\n`);
      return r.what === "done" && !j.canceled ? { file: out, paperPoints: r.paperPoints } : null;
    } catch (e) {
      fs.appendFileSync(path.join(j.dir, "build.log"), `\n(bare paper's points: ${e.message || e})\n`);
      return null;
    }
  }

  // The model's real size from the depth measured with its pictures (the user, 2026-12-01: an OAK's depth for a built
  // model's real size): for each of COLMAP's points seen in a picture that has depth, how far the camera measured it
  // against how far it is in the model; the middle of those (the far-off ones left out) is how many metres one of the
  // model's units is. -> { metresPerUnit, points, spread } or null (no depth, or too few points seen with it).
  async realSize(j, colmap, modelDir) {
    const depthDir = path.join(j.dir, "depth");
    if (!fs.existsSync(depthDir)) return null;
    const txt = path.join(j.dir, "model-text");
    fs.mkdirSync(txt, { recursive: true });
    await this.run(j, colmap, ["model_converter", "--input_path", modelDir, "--output_path", txt, "--output_type", "TXT"], j.dir);
    const pts = new Map();
    for (const line of fs.readFileSync(path.join(txt, "points3D.txt"), "utf8").split(/\r?\n/)) {
      if (!line || line[0] === "#") continue;
      const p = line.split(" ");
      pts.set(p[0], [Number(p[1]), Number(p[2]), Number(p[3])]);
    }
    const lines = fs.readFileSync(path.join(txt, "images.txt"), "utf8").split(/\r?\n/).filter((l) => l && l[0] !== "#");
    const ratios = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const h = lines[i].split(" ");
      const name = h[9] || "";
      const base = path.basename(name, path.extname(name));
      const metaFile = path.join(depthDir, `${base}.json`);
      if (!fs.existsSync(metaFile)) continue;
      const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
      const buf = fs.readFileSync(path.join(depthDir, `${base}.bin`));
      const depth = new Uint16Array(buf.buffer, buf.byteOffset, buf.length / 2);
      const [qw, qx, qy, qz, tx, ty, tz] = h.slice(1, 8).map(Number);
      // (the third row of the picture's turn: how far along the camera's view a point is)
      const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = 1 - 2 * (qx * qx + qy * qy);
      const obs = lines[i + 1].split(" ");
      for (let k = 0; k + 2 < obs.length; k += 3) {
        const id3 = obs[k + 2];
        if (id3 === "-1") continue;
        const X = pts.get(id3);
        if (!X) continue;
        const z = r20 * X[0] + r21 * X[1] + r22 * X[2] + tz;
        if (!(z > 1e-9)) continue;
        // (its depth: the middle of the 3 x 3 measured around it, where measured)
        const u = Math.floor((Number(obs[k]) * meta.w) / meta.colourW), v = Math.floor((Number(obs[k + 1]) * meta.h) / meta.colourH);
        const near = [];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = u + dx, y = v + dy;
          if (x < 0 || y < 0 || x >= meta.w || y >= meta.h) continue;
          const d = depth[y * meta.w + x];
          if (d >= 100 && d <= 5000) near.push(d);
        }
        if (near.length < 5) continue;
        near.sort((a, b) => a - b);
        ratios.push(near[near.length >> 1] / 1000 / z);
      }
    }
    if (ratios.length < 20) return null;
    ratios.sort((a, b) => a - b);
    const mid = ratios[ratios.length >> 1];
    const dev = ratios.map((r) => Math.abs(r - mid)).sort((a, b) => a - b);
    const mad = dev[dev.length >> 1] || mid * 0.01;
    const kept = ratios.filter((r) => Math.abs(r - mid) <= 3 * 1.4826 * mad);
    const best = kept[kept.length >> 1] || mid;
    return { metresPerUnit: best, points: kept.length, spread: (1.4826 * mad) / best };
  }

  cancel(id) {
    const j = this.jobs.get(String(id));
    if (!j) return;
    j.canceled = true;
    if (j.child) {
      if (process.platform === "win32") {
        try {
          execFileSync("taskkill", ["/pid", String(j.child.pid), "/t", "/f"], { stdio: "ignore" });
        } catch {}
      } else {
        try {
          j.child.kill("SIGKILL");
        } catch {}
      }
    }
  }

  // One program, its output kept in the build's log; resolves when it ends well.
  run(j, exe, args, cwd, onLine, again = true) {
    return new Promise((resolve, reject) => {
      if (j.canceled) return reject(new Error("Stopped."));
      const env = { ...process.env };
      // (COLMAP's own folder for its libraries and Qt plugins, as its COLMAP.bat sets them)
      if (process.platform === "win32") {
        env.PATH = `${path.dirname(exe)};${env.PATH || ""}`;
        const plugins = path.join(path.dirname(path.dirname(exe)), "plugins");
        if (fs.existsSync(plugins)) env.QT_PLUGIN_PATH = plugins;
      }
      // (on Linux, the libraries our COLMAP brings, last: what the computer has itself comes first, and OpenMVS's
      // Ubuntu build finds OpenMP there on a computer without it, as on Ubuntu 24.04 with nothing more installed)
      if (process.platform === "linux") {
        const colmap = this.tools().colmap;
        const libs = colmap && path.join(path.dirname(colmap), "lib");
        if (libs && fs.existsSync(libs)) env.LD_LIBRARY_PATH = [env.LD_LIBRARY_PATH, libs].filter(Boolean).join(":");
      }
      env.QT_QPA_PLATFORM = env.QT_QPA_PLATFORM || "offscreen";
      const log = fs.createWriteStream(path.join(j.dir, "build.log"), { flags: "a" });
      log.write(`\n$ ${path.basename(exe)} ${args.join(" ")}\n`);
      const child = spawn(exe, args, { cwd, env, windowsHide: true });
      holdToCores(child.pid);
      j.child = child;
      let tail = "";
      const take = (d) => {
        const text = d.toString();
        log.write(text);
        tail = (tail + text).slice(-4000);
        if (onLine) for (const line of text.split(/\r?\n/)) if (line.trim()) onLine(line.trim());
      };
      child.stdout.on("data", take);
      child.stderr.on("data", take);
      child.on("error", (e) => {
        log.end();
        reject(e);
      });
      child.on("close", (code, signal) => {
        j.child = null;
        log.end();
        if (j.canceled) return reject(new Error("Stopped."));
        if (code === 0) return resolve(tail);
        // (a program that crashed (on Windows an access violation, 0xC0000005; elsewhere a signal) tried once more: the
        // same pictures built through Cluster crashed OpenMVS's TextureMesh once and went the next time, 2026-12-05)
        if (again && (signal || code >= 0xc0000000)) return resolve(this.run(j, exe, args, cwd, onLine, false));
        const last = tail.split(/\r?\n/).filter((l) => l.trim()).slice(-3).join(" / ");
        reject(new Error(`${path.basename(exe)} stopped (code ${code}): ${last.slice(0, 300)}`));
      });
    });
  }

  async build(id, onProgress = () => {}, { engine = "colmap" } = {}) {
    const j = this.job(id);
    if (engine === "apple") {
      if (!this.appleReady()) throw new Error("Apple's Object Capture isn't on this computer (a Mac with macOS 12 or later).");
      if (j.images < 3) throw new Error("A model needs at least 3 pictures (40 or more, all round, is better).");
      return this.buildApple(j, onProgress);
    }
    const tools = this.tools();
    if (!tools.ready) throw new Error(tools.why || "COLMAP and OpenMVS aren't on this computer.");
    if (j.images < 3) throw new Error("A model needs at least 3 pictures (40 or more, all round, is better).");
    const t0 = Date.now();
    const T = String(this.threads);
    const colmap = tools.colmap;
    const mvs = (name) => path.join(tools.openmvs, `${name}${EXE}`);
    const dir = j.dir, images = path.join(dir, "images"), db = path.join(dir, "database.db");
    const sparse = path.join(dir, "sparse"), dense = path.join(dir, "dense");
    const say = (stage, progress, message) => onProgress({ stage, progress, message });
    // (COLMAP 4's option names, or COLMAP 3's: Linux's own may be older)
    const help = await this.run(j, colmap, ["feature_extractor", "-h"], dir).catch(() => "");
    const v4 = /FeatureExtraction\.use_gpu/.test(help);
    const extractGpu = v4 ? "--FeatureExtraction.use_gpu" : "--SiftExtraction.use_gpu";
    const extractThreads = v4 ? "--FeatureExtraction.num_threads" : "--SiftExtraction.num_threads";
    const extractSize = v4 ? "--FeatureExtraction.max_image_size" : "--SiftExtraction.max_image_size";
    const matchGpu = v4 ? "--FeatureMatching.use_gpu" : "--SiftMatching.use_gpu";
    const matchThreads = v4 ? "--FeatureMatching.num_threads" : "--SiftMatching.num_threads";

    // 1. Features in each picture
    let done = 0;
    say("features", 0.02, `Finding features in ${j.images} pictures…`);
    await this.run(j, colmap, ["feature_extractor", "--database_path", db, "--image_path", images, "--ImageReader.single_camera", "1",
      "--ImageReader.camera_model", "SIMPLE_RADIAL", extractGpu, "0", extractThreads, T, extractSize, String(MAX_SIZE)], dir, (line) => {
      if (/Processed file|Processing file|Image #?\d+/i.test(line)) {
        done++;
        say("features", 0.02 + 0.13 * Math.min(1, done / j.images), `Finding features: ${Math.min(done, j.images)} of ${j.images} pictures`);
      }
    });
    // 2. Matched between pictures: every pair (a few hundred pictures), else each with the next ones (a video's order)
    say("matching", 0.15, "Matching the pictures…");
    const matcher = j.images <= 200 ? ["exhaustive_matcher"] : ["sequential_matcher", "--SequentialMatching.overlap", "20"];
    await this.run(j, colmap, [...matcher, "--database_path", db, matchGpu, "0", matchThreads, T], dir, (line) => {
      const m = /\[(\d+)\/(\d+)/.exec(line);
      if (m) say("matching", 0.15 + 0.2 * (Number(m[1]) / Number(m[2])), `Matching the pictures: ${m[1]} of ${m[2]}`);
    });
    // 3. Where each picture was taken (COLMAP 4's global mapper; its incremental one if that places too few)
    say("mapping", 0.35, "Working out where each picture was taken…");
    fs.mkdirSync(sparse, { recursive: true });
    const best = () => {
      let pick = null;
      for (const d of fs.existsSync(sparse) ? fs.readdirSync(sparse) : []) {
        const n = registered(path.join(sparse, d));
        if (n && (!pick || n > pick.n)) pick = { dir: path.join(sparse, d), n };
      }
      return pick;
    };
    let model = null;
    if (v4) {
      await this.run(j, colmap, ["global_mapper", "--database_path", db, "--image_path", images, "--output_path", sparse, "--GlobalMapper.num_threads", T], dir).catch(() => null);
      model = best();
    }
    if (!model || model.n < j.images * 0.5) {
      fs.rmSync(sparse, { recursive: true, force: true });
      fs.mkdirSync(sparse, { recursive: true });
      await this.run(j, colmap, ["mapper", "--database_path", db, "--image_path", images, "--output_path", sparse, "--Mapper.num_threads", T], dir);
      model = best();
    }
    if (!model || model.n < 3) throw new Error("COLMAP couldn't work out where the pictures were taken: film the object all round, slowly, with its surface (and what's around it) in sharp focus.");
    say("mapping", 0.45, `${model.n} of ${j.images} pictures placed.`);
    // Stood up: COLMAP turns the model so the pictures' "up" is the same way (its y axis then points down)
    const aligned = path.join(dir, "aligned");
    fs.mkdirSync(aligned, { recursive: true });
    const upright = await this.run(j, colmap, ["model_orientation_aligner", "--image_path", images, "--input_path", model.dir, "--output_path", aligned,
      "--method", "IMAGE-ORIENTATION"], dir).then(() => registered(aligned) > 0, () => false);
    // Its real size, from an OAK camera's depth measured with the pictures (when they have it)
    const real = await this.realSize(j, colmap, upright ? aligned : model.dir).catch(() => null);
    if (real) say("mapping", 0.47, `Its real size measured from the camera's depth (${real.points} points).`);
    // 4. The pictures straightened (no lens distortion) for OpenMVS
    await this.run(j, colmap, ["image_undistorter", "--image_path", images, "--input_path", upright ? aligned : model.dir, "--output_path", dense, "--output_type", "COLMAP", "--max_image_size", String(MAX_SIZE)], dir);
    // 5. OpenMVS: its scene, dense points, a mesh, the mesh's texture. At the app's own priority (normal, as it usually
    // is: OpenMVS's own default is below normal, which a busy computer starves), its depth maps at half the pictures'
    // size, from 4 neighbours each, with one round of the geometric check (of its 2): a small object's, in a fraction of
    // the time.
    const P = ["--process-priority", openmvsPriority(), "--max-threads", T, "-w", dense];
    say("dense", 0.5, "Making dense points…");
    await this.run(j, mvs("InterfaceCOLMAP"), ["-i", dense, "-o", path.join(dense, "scene.mvs"), "--image-folder", path.join(dense, "images"), ...P], dense);
    const depthMaps = () => (fs.existsSync(dense) ? fs.readdirSync(dense).filter((n) => /^depth\d+\.dmap$/i.test(n)).length : 0);
    const watch = setInterval(() => say("dense", 0.5 + 0.25 * Math.min(1, depthMaps() / Math.max(1, model.n)), `Making dense points: ${Math.min(depthMaps(), model.n)} of ${model.n} depth maps`), 3000);
    try {
      await this.run(j, mvs("DensifyPointCloud"), ["-i", "scene.mvs", "-o", "scene_dense.mvs", "--resolution-level", String(denseLevel(model.n)), "--number-views", "4",
        "--iters", "2", "--geometric-iters", "1", ...P], dense);
    } finally {
      clearInterval(watch);
    }
    // (the mesh made at most MAX_FACES triangles: a small object's detail, light enough to look round live with hands in
    // it, and painted in a fraction of the time; its texture at most 4096 across)
    say("mesh", 0.75, "Making a mesh…");
    // (bare paper round the object added to the dense points first: OpenMVS finds none on plain paper, and then nothing
    // told the mesh that the space round the object was empty, so it closed over it: a blob. model-paper.js)
    const paper = await this.paperPoints(j, dense);
    const mesh = ["-o", "scene_mesh.ply", "--target-face-num", String(MAX_FACES), ...P];
    try {
      await this.run(j, mvs("ReconstructMesh"), ["-i", "scene_dense.mvs", ...(paper ? ["-p", paper.file] : []), ...mesh], dense);
    } catch (e) {
      if (j.canceled || !paper) throw e;
      await this.run(j, mvs("ReconstructMesh"), ["-i", "scene_dense.mvs", ...mesh], dense);
    }
    say("texture", 0.88, "Painting the mesh from the pictures…");
    // (both of OpenMVS's seam levelings off: each one by itself painted the inside of every patch black in OpenMVS 2.4.0
    // on this PC, a made-up stone's and the user's own models alike, leaving the pictures' colours only in the patches'
    // edges; without them each patch keeps the colours of the picture it came from, 2026-12-06)
    await this.run(j, mvs("TextureMesh"), ["-i", "scene_dense.mvs", "-m", "scene_mesh.ply", "-o", "model.obj", "--export-type", "obj", "--max-texture-size", "4096",
      "--global-seam-leveling", "0", "--local-seam-leveling", "0", ...P], dense);
    const objFile = ["model.obj"].map((n) => path.join(dense, n)).find((f) => fs.existsSync(f));
    if (!objFile) throw new Error("OpenMVS didn't write the model (see the build's log).");
    // (OpenMVS's OBJ, its MTL and texture pictures: the page makes them one GLB)
    const files = fs.readdirSync(dense).filter((n) => /^model[^/\\]*\.(obj|mtl|png|jpg|jpeg)$/i.test(n));
    const parts = await Promise.all(files.map(async (n) => ({ name: n, data: await fs.promises.readFile(path.join(dense, n)) })));
    say("done", 1, "Built.");
    return { files: parts, images: j.images, registered: model.n, seconds: Math.round((Date.now() - t0) / 1000), upright,
      metresPerUnit: real ? real.metresPerUnit : null, realPoints: real ? real.points : 0, realSpread: real ? real.spread : null };
  }

  // The build's folder deleted (its pictures, COLMAP's and OpenMVS's files), its log kept when it failed.
  finish(id, { keepLog = false } = {}) {
    const j = this.jobs.get(String(id));
    if (!j) return null;
    this.jobs.delete(String(id));
    let log = null;
    if (keepLog) {
      try {
        // (with OpenMVS's own logs, which it writes beside its scene rather than to its output)
        log = path.join(this.root, `build-${id}.log`);
        let text = fs.readFileSync(path.join(j.dir, "build.log"), "utf8");
        const dense = path.join(j.dir, "dense");
        for (const n of fs.existsSync(dense) ? fs.readdirSync(dense).filter((f) => /\.log$/i.test(f)).sort() : []) {
          text += `\n===== OpenMVS: ${n}\n` + fs.readFileSync(path.join(dense, n), "utf8").slice(-20000);
        }
        fs.writeFileSync(log, text);
      } catch {
        log = null;
      }
    }
    if (!process.env.HAND_TRACKER_PHOTOGRAMMETRY_KEEP) fs.promises.rm(j.dir, { recursive: true, force: true }).catch(() => {});
    return log;
  }
}

module.exports = { denseLevel, Photogrammetry, TOOLS };
