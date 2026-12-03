/**
 * model-mvs.js — a 3D model built in the browser from pictures alone (the user, 2026-12-01: Android and the website
 * "Both": the printed marker mat, and COLMAP in the browser). COLMAP compiled for the browser (colmap-wasm: its SIFT,
 * WebGPU matching and global mapper) finds each picture's camera; then, on the graphics card (WebGPU), each picture's
 * depth is found by sweeping planes through the scene and comparing small patches with its neighbours' (normalised
 * cross-correlation, the best two of four, as multi-view stereo does); those depths are fused into one surface as an
 * OAK camera's are (model-scan.js), coloured from the pictures. Its size isn't known (pictures alone can't tell it):
 * set it in 3D Models. Its up: the pictures' (held upright), then the table it stood on's (model-build.js cutBase).
 *
 *   ModelMvs.ready()   -> "" when it can run here, else why not (no WebGPU)
 *   await ModelMvs.build(shots, { onProgress, stopped })   -> { glb, source, metresPerUnit: null, note }
 */

(function (global) {
  const WORK_WIDEST = 640;  // the pictures compared at most this wide ...
  const STEP = 2;           // ... each depth map a pixel for every 2 of them
  const DEPTHS = 64, NEIGHBOURS = 4, WINDOW = 5, SPACING = 2; // planes swept, pictures compared, patches (5 x 5, 2 px apart)
  const GOOD = 0.5;         // a depth kept when its patch matched this well (1 - NCC, of its best two)

  function ready() {
    if (!global.navigator || !navigator.gpu) return "this browser has no WebGPU (the graphics card the browser builder needs)";
    if (typeof Worker === "undefined") return "this browser can't run its workers";
    return "";
  }

  // Whether this device's WebGPU is only the processor's (SwiftShader, no graphics card for it: a Raspberry Pi's): it
  // works, but slowly. Asked once.
  let slowAsked = null;
  function slow() {
    if (ready()) return Promise.resolve(false);
    slowAsked = slowAsked || navigator.gpu.requestAdapter().then((a) => !a || !!(a.isFallbackAdapter || (a.info && (a.info.isFallbackAdapter || /swiftshader/i.test(`${a.info.architecture} ${a.info.description}`)))))
      .catch(() => false);
    return slowAsked;
  }

  const pause = () => new Promise((r) => setTimeout(r, 0));

  // ----- 1. The cameras: COLMAP in the browser -----
  // (colmap-wasm's own estimatePoses matches 48 pairs of pictures in one go on the graphics card, every picture's
  // features in one buffer: on a phone, one go can run for many seconds, and a graphics card that long at work is reset,
  // after which Chrome keeps WebGL and WebGPU from the site (the user's phone on hand-tracker.com, 2026-12-02, 93 and
  // 129 pictures: "WebGPU is not available", then the hand tracking's "Error creating WebGL context"). So its steps
  // are run here one by one, the pairs matched a few at a time, as many as take about MATCH_MS, with only their
  // pictures' features.)
  const MATCH_MS = 100;
  async function cameras(shots, onProgress, stopped = () => false) {
    const lib = await import(new URL("node_modules/colmap-wasm/dist/index.js", document.baseURI).href);
    const images = shots.map((s, i) => ({ name: `picture${String(i + 1).padStart(4, "0")}.jpg`, data: s.blob }));
    const stages = { features: [0.02, 0.2], matching: [0.2, 0.25], mapping: [0.25, 0.45] };
    const say = (stage, done, total) => {
      const [a, b] = stages[stage];
      const words = { features: "Finding features", matching: "Matching them (on the graphics card)", mapping: "Placing the cameras" }[stage];
      onProgress({ stage, progress: a + (b - a) * (total ? done / total : 0), message: stage === "mapping" ? `${words}…` : `${words}: ${done} of ${total}` });
    };
    const features = await lib.extractFeatures(images, { onProgress: (done, total) => say("features", done, total) });
    const pairs = lib.sequentialPairs(images.length, { window: 10, loop: true });
    const matches = [];
    const matcher = await lib.SiftMatcher.create();
    try {
      for (let s = 0, n = 1; s < pairs.length; ) {
        if (stopped()) throw new Error("Stopped.");
        const chunk = pairs.slice(s, s + n);
        const used = [...new Set(chunk.flat())]; // (these pairs' pictures, numbered among themselves)
        const at = new Map(used.map((im, k) => [im, k]));
        const started = performance.now();
        const got = await matcher.match(used.map((im) => features[im].descriptors), chunk.map(([a, b]) => [at.get(a), at.get(b)]), { batch: chunk.length });
        const ms = performance.now() - started;
        for (const m of got) matches.push({ ...m, a: used[m.a], b: used[m.b] });
        s += chunk.length;
        say("matching", s, pairs.length);
        n = Math.max(1, Math.min(2 * n, 48, Math.floor((n * MATCH_MS) / Math.max(1, ms))));
      }
    } finally {
      matcher.destroy();
    }
    say("mapping", 0, 1);
    const reconstruction = await lib.reconstruct(images.map((im) => im.name), features, matches);
    say("mapping", 1, 1);
    return reconstruction;
  }

  // ----- 2. Each picture's depth on the graphics card -----
  const SHADER = `
struct Params {
  W: u32, H: u32, nDepth: u32, nNb: u32,
  step: f32, f: f32, cx: f32, cy: f32,
  invNear: f32, invFar: f32, minStd: f32, row0: u32,
};
@group(0) @binding(0) var imgs: texture_2d_array<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> P: Params;
@group(0) @binding(3) var<storage, read> rel: array<f32>;   // per neighbour: its view, R (9) and t (3) from the reference camera
@group(0) @binding(4) var<storage, read_write> outDepth: array<f32>;
@group(0) @binding(5) var<storage, read_write> outCost: array<f32>;
@group(0) @binding(6) var<uniform> refView: vec4<u32>;

fn grey(view: u32, uv: vec2<f32>) -> f32 {
  let dims = vec2<f32>(textureDimensions(imgs));
  return textureSampleLevel(imgs, samp, (uv + vec2<f32>(0.5)) / dims, i32(view), 0.0).r;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let y = id.y + P.row0;
  if (id.x >= P.W || y >= P.H) { return; }
  let o = y * P.W + id.x;
  let dims = vec2<f32>(textureDimensions(imgs));
  let u0 = (f32(id.x) + 0.5) * P.step - 0.5;
  let v0 = (f32(y) + 0.5) * P.step - 0.5;
  var refv: array<f32, ${WINDOW * WINDOW}>;
  var mean = 0.0;
  for (var j = 0; j < ${WINDOW}; j++) {
    for (var i = 0; i < ${WINDOW}; i++) {
      let s = grey(refView.x, vec2<f32>(u0 + f32(i - ${WINDOW >> 1}) * ${SPACING}.0, v0 + f32(j - ${WINDOW >> 1}) * ${SPACING}.0));
      refv[j * ${WINDOW} + i] = s;
      mean += s;
    }
  }
  mean /= ${WINDOW * WINDOW}.0;
  var vr = 0.0;
  for (var k = 0; k < ${WINDOW * WINDOW}; k++) { let d = refv[k] - mean; refv[k] = d; vr += d * d; }
  if (sqrt(vr / ${WINDOW * WINDOW}.0) < P.minStd) { outDepth[o] = 0.0; outCost[o] = 2.0; return; }
  var best = 2.0; var bestK = 0u; var cPrev = 2.0; var cBefore = 2.0; var cAfter = 2.0; var wantAfter = false;
  for (var k = 0u; k < P.nDepth; k++) {
    let invd = mix(P.invNear, P.invFar, (f32(k) + 0.5) / f32(P.nDepth));
    let depth = 1.0 / invd;
    var c0 = 2.0; var c1 = 2.0; // (the best two neighbours' costs)
    for (var n = 0u; n < P.nNb; n++) {
      let b = n * 13u;
      let view = u32(rel[b]);
      let R = mat3x3<f32>(rel[b + 1u], rel[b + 4u], rel[b + 7u], rel[b + 2u], rel[b + 5u], rel[b + 8u], rel[b + 3u], rel[b + 6u], rel[b + 9u]);
      let t = vec3<f32>(rel[b + 10u], rel[b + 11u], rel[b + 12u]);
      var sm = 0.0; var sm2 = 0.0; var cr = 0.0; var ok = true;
      for (var j = 0; j < ${WINDOW}; j++) {
        for (var i = 0; i < ${WINDOW}; i++) {
          let u = u0 + f32(i - ${WINDOW >> 1}) * ${SPACING}.0;
          let v = v0 + f32(j - ${WINDOW >> 1}) * ${SPACING}.0;
          let xc = vec3<f32>((u - P.cx) / P.f * depth, (v - P.cy) / P.f * depth, depth);
          let xn = R * xc + t;
          if (xn.z < 1e-4) { ok = false; }
          let un = P.f * xn.x / max(xn.z, 1e-4) + P.cx;
          let vn = P.f * xn.y / max(xn.z, 1e-4) + P.cy;
          if (un < 0.0 || vn < 0.0 || un > dims.x - 1.0 || vn > dims.y - 1.0) { ok = false; }
          let s = grey(view, vec2<f32>(un, vn));
          sm += s; sm2 += s * s; cr += s * refv[j * ${WINDOW} + i];
        }
      }
      var cost = 2.0;
      if (ok) {
        let nn = ${WINDOW * WINDOW}.0;
        let vn2 = sm2 - sm * sm / nn;
        if (vn2 > 1e-8) { cost = 1.0 - clamp(cr / sqrt(vn2 * vr), -1.0, 1.0); }
      }
      if (cost < c0) { c1 = c0; c0 = cost; } else if (cost < c1) { c1 = cost; }
    }
    let agg = 0.5 * (c0 + c1);
    if (wantAfter) { cAfter = agg; wantAfter = false; }
    if (agg < best) { best = agg; bestK = k; cBefore = cPrev; wantAfter = true; cAfter = 2.0; }
    cPrev = agg;
  }
  var kf = f32(bestK);
  if (bestK > 0u && bestK + 1u < P.nDepth) {
    let den = cBefore - 2.0 * best + cAfter;
    if (den > 1e-6) { kf += clamp(0.5 * (cBefore - cAfter) / den, -0.5, 0.5); }
  }
  outDepth[o] = 1.0 / mix(P.invNear, P.invFar, (kf + 0.5) / f32(P.nDepth));
  outCost[o] = best;
}`;

  async function depthMaps(views, cam, { onProgress, stopped }) {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error("No graphics card answered (WebGPU).");
    const device = await adapter.requestDevice();
    const lost = { why: null };
    device.lost.then((info) => (lost.why = info.message || "the graphics card stopped"));
    try {
      const W = views[0].grey.w, H = views[0].grey.h, n = views.length;
      // the pictures, grey, in one texture array
      const tex = device.createTexture({ size: [W, H, n], format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const row = Math.ceil(W / 256) * 256;
      for (const [k, v] of views.entries()) {
        const padded = new Uint8Array(row * H);
        for (let y = 0; y < H; y++) padded.set(v.grey.data.subarray(y * W, (y + 1) * W), y * row);
        device.queue.writeTexture({ texture: tex, origin: [0, 0, k] }, padded, { bytesPerRow: row, rowsPerImage: H }, [W, H, 1]);
      }
      const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
      const module = device.createShaderModule({ code: SHADER });
      const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
      const Wd = Math.ceil(W / STEP), Hd = Math.ceil(H / STEP), cells = Wd * Hd;
      const outDepth = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const outCost = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readDepth = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const readCost = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const params = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const refBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const relBuf = device.createBuffer({ size: NEIGHBOURS * 13 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const bind = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: tex.createView({ dimension: "2d-array" }) },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: params } },
          { binding: 3, resource: { buffer: relBuf } },
          { binding: 4, resource: { buffer: outDepth } },
          { binding: 5, resource: { buffer: outCost } },
          { binding: 6, resource: { buffer: refBuf } },
        ],
      });
      const maps = [];
      for (const [r, v] of views.entries()) {
        if (stopped()) throw new Error("Stopped.");
        if (lost.why) throw new Error(`The graphics card stopped (${lost.why}).`);
        const nbs = v.neighbours;
        if (nbs.length < 2 || !(v.near > 0) || !(v.far > v.near)) {
          maps.push(null);
          continue;
        }
        // each neighbour's camera from this one's: x_n = R x_r + t
        const rel = new Float32Array(NEIGHBOURS * 13);
        nbs.forEach((b, k) => {
          const Rr = v.R, tr = v.t, Rn = views[b].R, tn = views[b].t;
          const R = new Array(9);
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[3 * i + j] = Rn[3 * i] * Rr[3 * j] + Rn[3 * i + 1] * Rr[3 * j + 1] + Rn[3 * i + 2] * Rr[3 * j + 2];
          const t = [0, 1, 2].map((i) => tn[i] - (R[3 * i] * tr[0] + R[3 * i + 1] * tr[1] + R[3 * i + 2] * tr[2]));
          rel.set([b, ...R, ...t], k * 13);
        });
        device.queue.writeBuffer(relBuf, 0, rel);
        device.queue.writeBuffer(refBuf, 0, new Uint32Array([r, 0, 0, 0]));
        // (in bands of rows: each dispatch short, so a slow graphics card isn't reset for taking too long)
        for (let row0 = 0; row0 < Hd; row0 += 32) {
          const p = new ArrayBuffer(48), u = new Uint32Array(p), fl = new Float32Array(p);
          u[0] = Wd, u[1] = Hd, u[2] = DEPTHS, u[3] = nbs.length;
          fl[4] = STEP, fl[5] = cam.f, fl[6] = cam.cx, fl[7] = cam.cy, fl[8] = 1 / v.near, fl[9] = 1 / v.far, fl[10] = 0.01, u[11] = row0;
          device.queue.writeBuffer(params, 0, p);
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bind);
          pass.dispatchWorkgroups(Math.ceil(Wd / 8), Math.ceil(Math.min(32, Hd - row0) / 8));
          pass.end();
          device.queue.submit([enc.finish()]);
          await device.queue.onSubmittedWorkDone();
        }
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(outDepth, 0, readDepth, 0, cells * 4);
        enc.copyBufferToBuffer(outCost, 0, readCost, 0, cells * 4);
        device.queue.submit([enc.finish()]);
        await readDepth.mapAsync(GPUMapMode.READ);
        await readCost.mapAsync(GPUMapMode.READ);
        const depth = new Float32Array(readDepth.getMappedRange().slice(0)), cost = new Float32Array(readCost.getMappedRange().slice(0));
        readDepth.unmap();
        readCost.unmap();
        maps.push({ w: Wd, h: Hd, depth, cost });
        onProgress({ stage: "depth", progress: 0.45 + 0.35 * ((r + 1) / views.length), message: `Finding each picture's depth (on the graphics card): ${r + 1} of ${views.length}` });
        await pause();
      }
      return maps;
    } finally {
      device.destroy();
    }
  }

  // A picture decoded at most w across: its colours and its grey (0-255).
  async function decode(blob, widest) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, widest / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const rgba = g.getImageData(0, 0, c.width, c.height).data;
    const grey = new Uint8Array(c.width * c.height);
    for (let i = 0; i < grey.length; i++) grey[i] = Math.round(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
    if (bmp.close) bmp.close();
    return { w: c.width, h: c.height, scale: k, rgba, grey: { w: c.width, h: c.height, data: grey } };
  }
  // (an image's colours at another size: the depth map's)
  function shrink(img, w, h) {
    const c = document.createElement("canvas");
    c.width = img.w;
    c.height = img.h;
    c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.w, img.h), 0, 0);
    const d = document.createElement("canvas");
    d.width = w;
    d.height = h;
    const g = d.getContext("2d", { willReadFrequently: true });
    g.drawImage(c, 0, 0, w, h);
    return g.getImageData(0, 0, w, h).data;
  }

  async function build(shots, { onProgress = () => {}, stopped = () => false } = {}) {
    const why = ready();
    if (why) throw new Error(`The browser builder can't run here: ${why}.`);
    if (!shots || shots.length < 8) throw new Error("A model needs pictures first: 30 or more, all round the object.");
    const halt = () => {
      if (stopped()) throw new Error("Stopped.");
    };
    const rec = await cameras(shots, onProgress, stopped);
    halt();
    const placed = rec.images.map((im, i) => ({ i, im })).filter((x) => x.im.registered);
    if (placed.length < 6) throw new Error(`Only ${placed.length} of the ${shots.length} pictures could be placed: film slowly all the way round, with the object filling the middle of the picture.`);
    // Each placed picture at its working size; the scene made a standard size (its cameras about half a unit from
    // the middle they look at: model-scan.js's near and far limits suit that)
    onProgress({ stage: "decode", progress: 0.45, message: "Getting the pictures ready…" });
    const views = [];
    for (const { i, im } of placed) {
      const img = await decode(shots[i].blob, WORK_WIDEST);
      views.push({ shot: i, img, grey: img.grey, R: Array.from(im.R), t: Array.from(im.t) });
    }
    const centreOf = (v) => [0, 1, 2].map((a) => -(v.R[a] * v.t[0] + v.R[3 + a] * v.t[1] + v.R[6 + a] * v.t[2]));
    const fwdOf = (v) => [v.R[6], v.R[7], v.R[8]];
    // the point nearest every camera's line of sight (least squares): what they look at
    const A = new Float64Array(9), b = new Float64Array(3);
    for (const v of views) {
      const c = centreOf(v), d = fwdOf(v);
      for (let r = 0; r < 3; r++) {
        for (let s = 0; s < 3; s++) {
          const m = (r === s ? 1 : 0) - d[r] * d[s];
          A[3 * r + s] += m;
          b[r] += m * c[s];
        }
      }
    }
    const look = solve3(A, b) || [0, 0, 0];
    const dist = views.map((v) => Math.hypot(...centreOf(v).map((x, a) => x - look[a]))).sort((x, y) => x - y);
    const k = 0.5 / (dist[dist.length >> 1] || 1);
    // (moved and scaled: X' = k (X - look); a camera's t' = k (t + R look))
    for (const v of views) {
      const Rl = [0, 1, 2].map((a) => v.R[3 * a] * look[0] + v.R[3 * a + 1] * look[1] + v.R[3 * a + 2] * look[2]);
      v.t = v.t.map((x, a) => k * (x + Rl[a]));
    }
    const points = rec.points.map((p) => p.xyz.map((x, a) => k * (x - look[a])));
    // the camera, at the working size (COLMAP's pixel centres at +0.5)
    const s0 = views[0].img.scale;
    const cam = { f: rec.camera.focal * s0, cx: rec.camera.cx * s0 - 0.5, cy: rec.camera.cy * s0 - 0.5 };
    // each picture's neighbours (looking 5 to 40 degrees away from it, 15 best) and its depths' range (its points')
    for (const v of views) {
      const d = fwdOf(v);
      v.neighbours = views.map((o, j) => ({ j, ang: (Math.acos(Math.max(-1, Math.min(1, d[0] * o.R[6] + d[1] * o.R[7] + d[2] * o.R[8]))) * 180) / Math.PI }))
        .filter((o) => o.j !== views.indexOf(v) && o.ang >= 5 && o.ang <= 40).sort((x, y) => Math.abs(x.ang - 15) - Math.abs(y.ang - 15)).slice(0, NEIGHBOURS).map((o) => o.j);
      const zs = [];
      for (const p of points) {
        const z = v.R[6] * p[0] + v.R[7] * p[1] + v.R[8] * p[2] + v.t[2];
        if (!(z > 0)) continue;
        const u = (cam.f * (v.R[0] * p[0] + v.R[1] * p[1] + v.R[2] * p[2] + v.t[0])) / z + cam.cx, w = (cam.f * (v.R[3] * p[0] + v.R[4] * p[1] + v.R[5] * p[2] + v.t[1])) / z + cam.cy;
        if (u >= 0 && w >= 0 && u < v.img.w && w < v.img.h) zs.push(z);
      }
      zs.sort((x, y) => x - y);
      v.near = zs.length > 20 ? zs[Math.floor(zs.length * 0.02)] * 0.8 : 0.25;
      v.far = zs.length > 20 ? zs[Math.floor(zs.length * 0.98)] * 1.2 : 1.0;
    }
    halt();
    const maps = await depthMaps(views, cam, { onProgress, stopped });
    halt();
    // fused as an OAK camera's depth is: a cube round what they look at
    onProgress({ stage: "fuse", progress: 0.82, message: "Fusing the depths into one surface…" });
    await pause();
    const parts = global.ModelScan.parts;
    const half = (0.6 * 0.5 * (views[0].img.h / 2)) / cam.f; // (the middle 60% of the picture, half a unit away)
    const L = Math.max(0.1, 2 * Math.max(half, 0.12));
    const V = parts.volume([0, 0, 0], L);
    let used = 0;
    for (const [r, v] of views.entries()) {
      const m = maps[r];
      if (!m) continue;
      const keep = new Uint8Array(m.w * m.h), z = new Float32Array(m.w * m.h);
      for (let i = 0; i < z.length; i++) {
        if (m.depth[i] > 0 && m.cost[i] < GOOD) {
          z[i] = m.depth[i];
          keep[i] = 1;
        }
      }
      // the depth map's own camera: a pixel for every STEP
      const F = { w: m.w, h: m.h, fx: cam.f / STEP, fy: cam.f / STEP, cx: (cam.cx + 0.5) / STEP - 0.5, cy: (cam.cy + 0.5) / STEP - 0.5, z, rgb: shrink(v.img, m.w, m.h) };
      // (its camera into the scene: R^T, -R^T t)
      const Rt = [v.R[0], v.R[3], v.R[6], v.R[1], v.R[4], v.R[7], v.R[2], v.R[5], v.R[8]];
      const pose = { R: Rt, t: [0, 1, 2].map((a) => -(Rt[3 * a] * v.t[0] + Rt[3 * a + 1] * v.t[1] + Rt[3 * a + 2] * v.t[2])) };
      parts.integrate(V, F, pose, keep);
      used++;
      if (r % 4 === 3) await pause();
      halt();
    }
    onProgress({ stage: "mesh", progress: 0.9, message: "Making its surface a mesh…" });
    await pause();
    const mesh = parts.bigPieces(parts.surfaceNets(V));
    if (!mesh.idx.length) throw new Error("No surface came out of the pictures: film the object larger in the picture, with more of its own pattern.");
    // up: the pictures' (held upright: each camera's -y), the model's y; its front towards the first picture
    const upSum = [0, 0, 0];
    for (const v of views) for (let a = 0; a < 3; a++) upSum[a] -= v.R[3 + a];
    const ul = Math.hypot(...upSum), up = upSum.map((x) => x / ul);
    const c0 = centreOf(views[0]).map((x, a) => k * (x - look[a]));
    let front = [c0[0], c0[1], c0[2]];
    const fu = front[0] * up[0] + front[1] * up[1] + front[2] * up[2];
    front = front.map((x, a) => x - fu * up[a]);
    const fl = Math.hypot(...front) || 1;
    front = front.map((x) => x / fl);
    const right = [up[1] * front[2] - up[2] * front[1], up[2] * front[0] - up[0] * front[2], up[0] * front[1] - up[1] * front[0]];
    const nv = mesh.pos.length / 3;
    const positions = new Float32Array(3 * nv), normals = new Float32Array(3 * nv), colours = new Float32Array(3 * nv);
    const lin = (c) => {
      const x = c / 255;
      return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    const dot = (a, q, i) => a[0] * q[3 * i] + a[1] * q[3 * i + 1] + a[2] * q[3 * i + 2];
    for (let i = 0; i < nv; i++) {
      positions.set([dot(right, mesh.pos, i), dot(up, mesh.pos, i), dot(front, mesh.pos, i)], 3 * i);
      normals.set([dot(right, mesh.nor, i), dot(up, mesh.nor, i), dot(front, mesh.nor, i)], 3 * i);
      colours.set([lin(mesh.col[3 * i]), lin(mesh.col[3 * i + 1]), lin(mesh.col[3 * i + 2])], 3 * i);
    }
    const object = global.ModelScan.toObject({ positions, normals, colours, indices: Uint32Array.from(mesh.idx) });
    object.name = "Browser-built model";
    const scene = new global.THREE.Scene();
    scene.add(object);
    const glb = await global.ModelImport.toGlb(scene);
    object.geometry.dispose();
    object.material.dispose();
    return { glb, source: "colmap-wasm", metresPerUnit: null, upright: true, note: `${placed.length} of ${shots.length} pictures placed, ${used} with their depth found, in this browser.` };
  }

  function solve3(A, b) {
    const [a, bb, c, d, e, f, g, h, i] = A;
    const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
    if (Math.abs(det) < 1e-12) return null;
    const inv = [e * i - f * h, c * h - bb * i, bb * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, bb * g - a * h, a * e - bb * d].map((x) => x / det);
    return [0, 1, 2].map((r) => inv[3 * r] * b[0] + inv[3 * r + 1] * b[1] + inv[3 * r + 2] * b[2]);
  }

  global.ModelMvs = { ready, slow, build };
})(window);
