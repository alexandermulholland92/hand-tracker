/**
 * model-mvs.js — a 3D model built in the browser from pictures alone (the user, 2026-12-01: Android and the website
 * "Both": the printed marker mat, and COLMAP in the browser). COLMAP compiled for the browser (colmap-wasm: its SIFT,
 * WebGPU matching and global mapper) finds each picture's camera; then, on the graphics card (WebGPU), each picture's
 * depth is found by sweeping planes through the scene and comparing small patches with its neighbours' (normalised
 * cross-correlation, the best two of four, as multi-view stereo does), each depth kept only where two other pictures'
 * depths agree with it; those are fused into one surface as an OAK camera's are (model-scan.js), coloured from the
 * pictures, without what faces none of the cameras. Then the table it stands on is found (its up), and
 * what stands on it looked at again: its depths found in the pictures at their own size, fused finer, and coloured
 * from the pictures that see each point of it best. Its size isn't known (pictures alone can't tell it): set it in
 * 3D Models. The table is then left out (model-build.js cutBase).
 *
 *   ModelMvs.ready()   -> "" when it can run here, else why not (no WebGPU)
 *   await ModelMvs.build(shots, { onProgress, stopped })   -> { glb, source, metresPerUnit: null, upright, table (its plane
 *     in the GLB's frame, { n, d }, when found: else null), note }
 */

(function (global) {
  const WORK_WIDEST = 640;  // the pictures compared at most this wide ...
  const STEP = 2;           // ... each depth map a pixel for every 2 of them
  const DEPTHS = 64, NEIGHBOURS = 4, WINDOW = 5, SPACING = 2; // planes swept, pictures compared, patches (5 x 5, 2 px apart)
  const GOOD = 0.5;         // a depth kept when its patch matched this well (1 - NCC, of its best two)
  const CHECKERS = 8;       // ... and when two of the 8 pictures looking most like it agree (agreeing())
  const MIN_STD = 0.004;    // patches plainer than this (their grey's spread, 0-1) not matched (0.01 left most of the user's
                            // black board out, 2026-12-06; the wrong matches a lower one lets in, agreeing() drops)
  const FINE_DEPTHS = 64, FINE_VOXELS = 160; // the object looked at again: planes swept over its box's depths, voxels across it ...
  const FINE_WIDEST = 1600, FINE_AREA = 600 * 600, FINE_SIDE = 900; // ... in the pictures at their own size (at most this wide), where it shows in
  // most of them at most this many pixels (else smaller), and in none wider or higher than this
  const NEAR_IN_TIME = 12;  // pictures placed by a device's tracking compared only with those this many before or after them
  const BEST_VIEWS = 6;     // its surface coloured from the pictures that see each point of it best: this many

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
    const matches = [], matchStart = performance.now();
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
    // Placing the cameras says nothing until it's done, and COLMAP places them all at once (its global mapper), not one
    // by one: so its log's stages move the bar on (checking the matches took 39 of 60 s on 28 pictures), and within a
    // stage it creeps on towards the next by the time it's taken against the time matching took, so it doesn't look
    // stalled (the user, 2026-12-07)
    const steps = [
      [null, 0, "checking which matches agree"],
      [/geometric verification in/, 0.6, "working out how they turn"],
      [/Running global positioning/, 0.7, "putting them in place"],
      [/Running iterative bundle adjustment/, 0.8, "fine-tuning them"],
      [/Running iterative retriangulation/, 0.9, "fine-tuning them"],
      [/global mapper in/, 1, "fine-tuning them"],
    ];
    const [a, b] = stages.mapping, tau = Math.max(10000, 2 * (performance.now() - matchStart));
    let at = 0, since = performance.now();
    const tick = () => {
      const from = steps[at][1], to = at + 1 < steps.length ? steps[at + 1][1] : 1;
      const f = Math.min(0.98, from + 0.9 * (to - from) * (1 - Math.exp(-(performance.now() - since) / tau)));
      onProgress({ stage: "mapping", progress: a + (b - a) * f, message: `Placing the cameras: ${steps[at][2]}…` });
    };
    tick();
    const timer = setInterval(tick, 1000);
    let reconstruction;
    try {
      reconstruction = await lib.reconstruct(images.map((im) => im.name), features, matches, {
        onLog: (line) => {
          const k = steps.findIndex(([re], i) => i > at && re && re.test(line));
          if (k > at) (at = k), (since = performance.now()), tick();
        },
      });
    } finally {
      clearInterval(timer);
    }
    say("mapping", 1, 1);
    return reconstruction;
  }

  // ----- 2. Each picture's depth on the graphics card -----
  const SHADER = `
struct Params {
  W: u32, H: u32, nDepth: u32, nNb: u32,
  step: f32, f: f32, cx: f32, cy: f32,
  invNear: f32, invFar: f32, minStd: f32, row0: u32,
  col0: u32, offX: f32, offY: f32, pad0: u32,
};
@group(0) @binding(0) var imgs: texture_2d_array<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> P: Params;
// per neighbour: its view, R (9) and t (3) from the reference camera, where its picture starts in the whole picture (2:
// a crop of it) and its size (2)
@group(0) @binding(3) var<storage, read> rel: array<f32>;
@group(0) @binding(4) var<storage, read_write> outDepth: array<f32>;
@group(0) @binding(5) var<storage, read_write> outCost: array<f32>;
@group(0) @binding(6) var<uniform> refView: vec4<u32>;

fn grey(view: u32, uv: vec2<f32>) -> f32 {
  let dims = vec2<f32>(textureDimensions(imgs));
  return textureSampleLevel(imgs, samp, (uv + vec2<f32>(0.5)) / dims, i32(view), 0.0).r;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let x = id.x + P.col0;
  let y = id.y + P.row0;
  if (x >= P.W || y >= P.H) { return; }
  let o = y * P.W + x;
  let u0 = (f32(x) + 0.5) * P.step - 0.5;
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
      let b = n * 17u;
      let view = u32(rel[b]);
      let R = mat3x3<f32>(rel[b + 1u], rel[b + 4u], rel[b + 7u], rel[b + 2u], rel[b + 5u], rel[b + 8u], rel[b + 3u], rel[b + 6u], rel[b + 9u]);
      let t = vec3<f32>(rel[b + 10u], rel[b + 11u], rel[b + 12u]);
      let off = vec2<f32>(rel[b + 13u], rel[b + 14u]);
      let lim = vec2<f32>(rel[b + 15u], rel[b + 16u]) - vec2<f32>(1.0);
      var sm = 0.0; var sm2 = 0.0; var cr = 0.0; var ok = true;
      for (var j = 0; j < ${WINDOW}; j++) {
        for (var i = 0; i < ${WINDOW}; i++) {
          let u = u0 + f32(i - ${WINDOW >> 1}) * ${SPACING}.0;
          let v = v0 + f32(j - ${WINDOW >> 1}) * ${SPACING}.0;
          let xc = vec3<f32>((u + P.offX - P.cx) / P.f * depth, (v + P.offY - P.cy) / P.f * depth, depth);
          let xn = R * xc + t;
          if (xn.z < 1e-4) { ok = false; }
          let un = P.f * xn.x / max(xn.z, 1e-4) + P.cx - off.x;
          let vn = P.f * xn.y / max(xn.z, 1e-4) + P.cy - off.y;
          if (un < 0.0 || vn < 0.0 || un > lim.x || vn > lim.y) { ok = false; }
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

  // (each picture's depths between its near and far; only within its rect [x0, y0, x1, y1] of the depth map when it
  // has one, a pixel for every step of the pictures', on depths planes. Cropped: each picture only its crop, v.crop
  // { ox, oy (where it starts in the whole picture), w, h, data (grey) }, those without one left out; cam the whole
  // picture's)
  async function depthMaps(views, cam, { onProgress, stopped, step = STEP, depths = DEPTHS, cropped = false, from = 0.45, to = 0.8, words = "Finding each picture's depth (on the graphics card)" }) {
    const pic = (v) => (cropped ? v.crop : v.grey);
    const used = views.filter(pic);
    if (!used.length) return views.map(() => null);
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error("No graphics card answered (WebGPU).");
    const device = await adapter.requestDevice();
    const lost = { why: null };
    device.lost.then((info) => (lost.why = info.message || "the graphics card stopped"));
    try {
      const W = Math.max(...used.map((v) => pic(v).w)), H = Math.max(...used.map((v) => pic(v).h)), n = views.length;
      // the pictures, grey, in one texture array (each in its layer's top left corner)
      const tex = device.createTexture({ size: [W, H, n], format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const row = Math.ceil(W / 256) * 256;
      for (const [k, v] of views.entries()) {
        const g = pic(v);
        if (!g) continue;
        const padded = new Uint8Array(row * g.h);
        for (let y = 0; y < g.h; y++) padded.set(g.data.subarray(y * g.w, (y + 1) * g.w), y * row);
        device.queue.writeTexture({ texture: tex, origin: [0, 0, k] }, padded, { bytesPerRow: row, rowsPerImage: g.h }, [g.w, g.h, 1]);
      }
      const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
      const module = device.createShaderModule({ code: SHADER });
      const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
      const Wd = Math.ceil(W / step), Hd = Math.ceil(H / step), cells = Wd * Hd;
      const outDepth = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const outCost = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readDepth = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const readCost = device.createBuffer({ size: cells * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const params = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const refBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const relBuf = device.createBuffer({ size: NEIGHBOURS * 17 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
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
        const nbs = v.neighbours.filter((b) => pic(views[b]));
        if (!pic(v) || nbs.length < 2 || !(v.near > 0) || !(v.far > v.near)) {
          maps.push(null);
          continue;
        }
        // each neighbour's camera from this one's: x_n = R x_r + t; and its picture's place and size
        const rel = new Float32Array(NEIGHBOURS * 17);
        nbs.forEach((b, k) => {
          const Rr = v.R, tr = v.t, Rn = views[b].R, tn = views[b].t;
          const R = new Array(9);
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[3 * i + j] = Rn[3 * i] * Rr[3 * j] + Rn[3 * i + 1] * Rr[3 * j + 1] + Rn[3 * i + 2] * Rr[3 * j + 2];
          const t = [0, 1, 2].map((i) => tn[i] - (R[3 * i] * tr[0] + R[3 * i + 1] * tr[1] + R[3 * i + 2] * tr[2]));
          const g = pic(views[b]);
          rel.set([b, ...R, ...t, cropped ? g.ox : 0, cropped ? g.oy : 0, g.w, g.h], k * 17);
        });
        device.queue.writeBuffer(relBuf, 0, rel);
        device.queue.writeBuffer(refBuf, 0, new Uint32Array([r, 0, 0, 0]));
        // (in bands of rows: each dispatch short, so a slow graphics card isn't reset for taking too long)
        const [x0, y0, x1, y1] = v.rect || [0, 0, Wd, Hd];
        if (v.rect) {
          const enc = device.createCommandEncoder();
          enc.clearBuffer(outDepth); // (no depth outside it)
          device.queue.submit([enc.finish()]);
        }
        for (let row0 = y0; row0 < y1; row0 += 32) {
          const p = new ArrayBuffer(64), u = new Uint32Array(p), fl = new Float32Array(p);
          u[0] = Wd, u[1] = Hd, u[2] = depths, u[3] = nbs.length;
          fl[4] = step, fl[5] = cam.f, fl[6] = cam.cx, fl[7] = cam.cy, fl[8] = 1 / v.near, fl[9] = 1 / v.far, fl[10] = MIN_STD, u[11] = row0, u[12] = x0;
          fl[13] = cropped ? v.crop.ox : 0, fl[14] = cropped ? v.crop.oy : 0;
          device.queue.writeBuffer(params, 0, p);
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bind);
          pass.dispatchWorkgroups(Math.ceil((x1 - x0) / 8), Math.ceil(Math.min(32, y1 - row0) / 8));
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
        onProgress({ stage: "depth", progress: from + (to - from) * ((r + 1) / views.length), message: `${words}: ${r + 1} of ${views.length}` });
        await pause();
      }
      return maps;
    } finally {
      device.destroy();
    }
  }

  // Each picture's depths kept only where another picture's agree (the user's board, 2026-12-06: a depth matched wrongly
  // on the black board, too far, carved away what stood in front of it from that picture, its lens with it, and left a
  // second surface under the rest): a depth found well, its point seen from each of the pictures that look most like
  // it (v.checkers), is kept when at least `need` of those found a depth there within `planes` of their planes' spacing
  // (in 1 / depth) of the point's own. maps: depthMaps'; changed in place -> { kept, dropped }
  function agreeing(maps, views, cam, { step, cropped, depths, need = 2, planes = 1.5 }) {
    const drop = maps.map((m) => (m ? new Uint8Array(m.w * m.h) : null));
    let kept = 0, dropped = 0;
    for (const [r, v] of views.entries()) {
      const m = maps[r];
      if (!m) continue;
      const ox = cropped ? v.crop.ox : 0, oy = cropped ? v.crop.oy : 0, spacing = (1 / v.near - 1 / v.far) / depths;
      // (each other picture's camera from this one's: x_n = R x + t; its crop's place, its map, its planes' spacing)
      const others = (v.checkers || []).filter((j) => maps[j]).map((j) => {
        const o = views[j], R = new Array(9);
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) R[3 * a + b] = o.R[3 * a] * v.R[3 * b] + o.R[3 * a + 1] * v.R[3 * b + 1] + o.R[3 * a + 2] * v.R[3 * b + 2];
        const t = [0, 1, 2].map((a) => o.t[a] - (R[3 * a] * v.t[0] + R[3 * a + 1] * v.t[1] + R[3 * a + 2] * v.t[2]));
        return { R, t, ox: cropped ? o.crop.ox : 0, oy: cropped ? o.crop.oy : 0, m: maps[j], tol: planes * Math.max(spacing, (1 / o.near - 1 / o.far) / depths) };
      });
      for (let y = 0; y < m.h; y++) {
        for (let x = 0; x < m.w; x++) {
          const i = y * m.w + x, d = m.depth[i];
          if (!(d > 0 && m.cost[i] < GOOD)) continue;
          const X = (((x + 0.5) * step - 0.5 + ox - cam.cx) / cam.f) * d, Y = (((y + 0.5) * step - 0.5 + oy - cam.cy) / cam.f) * d;
          let agree = 0;
          for (const q of others) {
            const zn = q.R[6] * X + q.R[7] * Y + q.R[8] * d + q.t[2];
            if (!(zn > 0)) continue;
            const un = (cam.f * (q.R[0] * X + q.R[1] * Y + q.R[2] * d + q.t[0])) / zn + cam.cx - q.ox;
            const vn = (cam.f * (q.R[3] * X + q.R[4] * Y + q.R[5] * d + q.t[1])) / zn + cam.cy - q.oy;
            const mx = Math.round((un + 0.5) / step - 0.5), my = Math.round((vn + 0.5) / step - 0.5);
            if (mx < 0 || my < 0 || mx >= q.m.w || my >= q.m.h) continue;
            const j = my * q.m.w + mx, dn = q.m.depth[j];
            if (dn > 0 && q.m.cost[j] < GOOD && Math.abs(1 / dn - 1 / zn) < q.tol && ++agree >= need) break;
          }
          if (agree >= need) kept++;
          else drop[r][i] = 1, dropped++;
        }
      }
    }
    for (const [r, m] of maps.entries()) if (m) for (let i = 0; i < drop[r].length; i++) if (drop[r][i]) m.depth[i] = 0;
    return { kept, dropped };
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
    const ow = bmp.width, oh = bmp.height;
    if (bmp.close) bmp.close();
    return { w: c.width, h: c.height, scale: k, ow, oh, rgba, grey: { w: c.width, h: c.height, data: grey } };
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

  // placed: the pictures' cameras when they're known already (a phone's depth scan: its AR tracking placed each of its
  // pictures, in metres): { camera: { focal, cx, cy } (COLMAP's), images: [{ registered, R, t }] (one per shot), points:
  // [{ xyz }] (some of what they see: their depths' range), source, by (what placed them, for the note) }: COLMAP not
  // run, and the model at its real size
  async function build(shots, { onProgress = () => {}, stopped = () => false, placed = null } = {}) {
    const why = ready();
    if (why) throw new Error(`The browser builder can't run here: ${why}.`);
    if (!shots || shots.length < 8) throw new Error("A model needs pictures first: 30 or more, all round the object.");
    const halt = () => {
      if (stopped()) throw new Error("Stopped.");
    };
    const rec = placed || (await cameras(shots, onProgress, stopped));
    halt();
    const placedViews = rec.images.map((im, i) => ({ i, im })).filter((x) => x.im.registered);
    if (placedViews.length < 6) throw new Error(`Only ${placedViews.length} of the ${shots.length} pictures could be placed: film slowly all the way round, with the object filling the middle of the picture.`);
    // Each placed picture at its working size; the scene made a standard size (its cameras about half a unit from
    // the middle they look at: model-scan.js's near and far limits suit that)
    onProgress({ stage: "decode", progress: 0.45, message: "Getting the pictures ready…" });
    const views = [];
    for (const { i, im } of placedViews) {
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
      const near = views.map((o, j) => ({ j, ang: (Math.acos(Math.max(-1, Math.min(1, d[0] * o.R[6] + d[1] * o.R[7] + d[2] * o.R[8]))) * 180) / Math.PI }))
        // (placed by a device's tracking: only pictures taken soon before or after it, whose places it knows against
        // each other well; over a longer while its tracking drifts)
        .filter((o) => o.j !== views.indexOf(v) && o.ang >= 5 && o.ang <= 40 && (!placed || Math.abs(views[o.j].shot - v.shot) <= NEAR_IN_TIME)).sort((x, y) => Math.abs(x.ang - 15) - Math.abs(y.ang - 15)).map((o) => o.j);
      v.neighbours = near.slice(0, NEIGHBOURS);
      v.checkers = near.slice(0, CHECKERS); // (whose depths should agree with its own: agreeing())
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
    const maps = await depthMaps(views, cam, { onProgress, stopped, from: 0.45, to: 0.68 });
    halt();
    agreeing(maps, views, cam, { step: STEP, cropped: false, depths: DEPTHS });
    // fused as an OAK camera's depth is: a cube round what they look at
    onProgress({ stage: "fuse", progress: 0.69, message: "Fusing the depths into one surface…" });
    await pause();
    const parts = global.ModelScan.parts;
    // (a picture's camera into the scene: R^T, -R^T t; and into a frame f (its origin o, its axes e1, n, e2), if given)
    const poseOf = (v, f = null) => {
      const Rt = [v.R[0], v.R[3], v.R[6], v.R[1], v.R[4], v.R[7], v.R[2], v.R[5], v.R[8]];
      const C = [0, 1, 2].map((a) => -(Rt[3 * a] * v.t[0] + Rt[3 * a + 1] * v.t[1] + Rt[3 * a + 2] * v.t[2]));
      if (!f) return { R: Rt, t: C };
      const B = [f.e1, f.n, f.e2], R = [];
      for (const row of B) for (let c = 0; c < 3; c++) R.push(row[0] * Rt[c] + row[1] * Rt[3 + c] + row[2] * Rt[6 + c]);
      const q = C.map((x, a) => x - f.o[a]);
      return { R, t: B.map((row) => dot3(row, q)) };
    };
    // (each picture's depths fused into V: those found well, a pixel for every step of the picture's (c its camera; its
    // crop's, cropped))
    const fuseInto = async (V, ms, step, f, colour, c = cam, cropped = false) => {
      let n = 0;
      for (const [r, v] of views.entries()) {
        const m = ms[r];
        if (!m) continue;
        const keep = new Uint8Array(m.w * m.h), z = new Float32Array(m.w * m.h);
        for (let i = 0; i < z.length; i++) {
          if (m.depth[i] > 0 && m.cost[i] < GOOD) {
            z[i] = m.depth[i];
            keep[i] = 1;
          }
        }
        const ox = cropped ? v.crop.ox : 0, oy = cropped ? v.crop.oy : 0;
        const F = { w: m.w, h: m.h, fx: c.f / step, fy: c.f / step, cx: (c.cx - ox + 0.5) / step - 0.5, cy: (c.cy - oy + 0.5) / step - 0.5, z, rgb: colour ? colour(v, m) : null };
        parts.integrate(V, F, poseOf(v, f), keep);
        n++;
        if (r % 4 === 3) await pause();
        halt();
      }
      return n;
    };
    const half = (0.6 * 0.5 * (views[0].img.h / 2)) / cam.f; // (the middle 60% of the picture, half a unit away)
    const L = Math.max(0.1, 2 * Math.max(half, 0.12));
    const V = parts.volume([0, 0, 0], L);
    const used = await fuseInto(V, maps, STEP, null, (v, m) => shrink(v.img, m.w, m.h));
    for (const v of views) v.img.rgba = v.grey = v.img.grey = null; // (not needed again: freed)
    onProgress({ stage: "mesh", progress: 0.71, message: "Making its surface a mesh…" });
    await pause();
    const centres = views.map(centreOf);
    let mesh = facingCameras(parts.bigPieces(parts.surfaceNets(V)), centres);
    if (!mesh.idx.length) throw new Error("No surface came out of the pictures: film the object larger in the picture, with more of its own pattern.");
    // Up: the table's, the plane under what they look at; else the pictures' (held upright: each camera's -y). The
    // model's frame: its origin on the table under the middle (else the middle), y up, x and z along the table.
    const upSum = [0, 0, 0];
    for (const v of views) for (let a = 0; a < 3; a++) upSum[a] -= v.R[3 + a];
    const table = tableOf(mesh.pos, mesh.nor, centres, unit3(upSum));
    const up = table ? table.n : unit3(upSum);
    const e1 = unit3(cross3(up, Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const frame = { o: table ? up.map((x) => -table.d * x) : [0, 0, 0], e1, n: up, e2: cross3(e1, up) };
    const inFrame = (p) => {
      const q = [p[0] - frame.o[0], p[1] - frame.o[1], p[2] - frame.o[2]];
      return [dot3(frame.e1, q), dot3(frame.n, q), dot3(frame.e2, q)];
    };
    let fine = false;
    const box = table ? objectBox(mesh, inFrame, L) : null;
    const side = box ? Math.max(box.hi[0] - box.lo[0], box.hi[1] - box.lo[1], box.hi[2] - box.lo[2]) : Infinity;
    if (side < 0.6 * L) {
      // The object again, finer (the first cube is the pictures' middle, and they're looked at small: a small object in
      // it is only a few dozen of its voxels across, its colours as blurred): each picture's depths found again over
      // only the box round what stands on the table, in the picture at its own size (cut to where the box shows in it),
      // and fused in a cube round the box, a few times finer; then coloured from the pictures that see it best
      const corners = [];
      for (const a of [box.lo[0], box.hi[0]]) for (const b of [box.lo[1], box.hi[1]]) for (const c of [box.lo[2], box.hi[2]]) corners.push([0, 1, 2].map((i) => frame.o[i] + a * frame.e1[i] + b * frame.n[i] + c * frame.e2[i]));
      // (where the box shows in each picture, in its own pixels from its corner, and its depths there)
      const C0 = rec.camera, ow = views[0].img.ow, oh = views[0].img.oh;
      const seen = views.map((v) => {
        let zl = Infinity, zh = -Infinity, ul = Infinity, uh = -Infinity, wl = Infinity, wh = -Infinity;
        for (const X of corners) {
          const x = v.R[0] * X[0] + v.R[1] * X[1] + v.R[2] * X[2] + v.t[0], y = v.R[3] * X[0] + v.R[4] * X[1] + v.R[5] * X[2] + v.t[1], z = v.R[6] * X[0] + v.R[7] * X[1] + v.R[8] * X[2] + v.t[2];
          zl = Math.min(zl, z), zh = Math.max(zh, z);
          if (z > 0) {
            const u = (C0.focal * x) / z + C0.cx, w = (C0.focal * y) / z + C0.cy;
            ul = Math.min(ul, u), uh = Math.max(uh, u), wl = Math.min(wl, w), wh = Math.max(wh, w);
          }
        }
        return zl > 0.05 && uh > 0 && wh > 0 && ul < ow && wl < oh ? { near: 0.97 * zl, far: 1.03 * zh, r: [Math.max(0, ul), Math.max(0, wl), Math.min(ow, uh), Math.min(oh, wh)] } : null;
      });
      // the scale: the pictures' own (at most FINE_WIDEST across), smaller if the box would show over FINE_AREA pixels
      // in most of them
      const areas = seen.filter(Boolean).map((s) => (s.r[2] - s.r[0]) * (s.r[3] - s.r[1])).sort((a, b) => a - b);
      let kf = Math.min(1, FINE_WIDEST / Math.max(ow, oh));
      const a90 = areas.length ? areas[Math.floor(0.9 * (areas.length - 1))] : 0;
      if (a90 * kf * kf > FINE_AREA) kf = Math.sqrt(FINE_AREA / a90);
      const camF = { f: C0.focal * kf, cx: C0.cx * kf - 0.5, cy: C0.cy * kf - 0.5 };
      const Wf = Math.round(ow * kf), Hf = Math.round(oh * kf), steps = [];
      for (const [k, v] of views.entries()) {
        const s = seen[k];
        v.crop = null;
        v.near = v.far = 0; // (not looked at again unless the box shows in it)
        if (!s) continue;
        let x0 = Math.floor(s.r[0] * kf) - 8, y0 = Math.floor(s.r[1] * kf) - 8, x1 = Math.ceil(s.r[2] * kf) + 9, y1 = Math.ceil(s.r[3] * kf) + 9;
        if (x1 - x0 > FINE_SIDE) x0 = Math.round((x0 + x1 - FINE_SIDE) / 2), x1 = x0 + FINE_SIDE;
        if (y1 - y0 > FINE_SIDE) y0 = Math.round((y0 + y1 - FINE_SIDE) / 2), y1 = y0 + FINE_SIDE;
        x0 = Math.max(0, x0), y0 = Math.max(0, y0), x1 = Math.min(Wf, x1), y1 = Math.min(Hf, y1);
        if (x1 - x0 < 32 || y1 - y0 < 32) continue;
        v.crop = { ox: x0, oy: y0, w: x1 - x0, h: y1 - y0, data: null };
        v.rect = [5, 5, v.crop.w - 5, v.crop.h - 5];
        v.near = s.near, v.far = s.far;
        steps.push((s.far - s.near) / FINE_DEPTHS);
      }
      // (a picture's crop, in colour)
      const canvas = document.createElement("canvas"), g2 = canvas.getContext("2d", { willReadFrequently: true });
      const cropOf = async (v) => {
        const bmp = await createImageBitmap(shots[v.shot].blob);
        canvas.width = v.crop.w;
        canvas.height = v.crop.h;
        g2.imageSmoothingQuality = "high";
        g2.drawImage(bmp, v.crop.ox / kf, v.crop.oy / kf, v.crop.w / kf, v.crop.h / kf, 0, 0, v.crop.w, v.crop.h);
        if (bmp.close) bmp.close();
        return g2.getImageData(0, 0, v.crop.w, v.crop.h).data;
      };
      for (const [k, v] of views.entries()) {
        if (!v.crop) continue;
        halt();
        const rgba = await cropOf(v), grey = new Uint8Array(v.crop.w * v.crop.h);
        for (let i = 0; i < grey.length; i++) grey[i] = Math.round(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
        v.crop.data = grey;
        if (k % 10 === 9) onProgress({ stage: "decode", progress: 0.71 + 0.02 * ((k + 1) / views.length), message: `Getting the pictures ready again, at their own size: ${k + 1} of ${views.length}` });
      }
      const fineMaps = await depthMaps(views, camF, { onProgress, stopped, step: 1, depths: FINE_DEPTHS, cropped: true, from: 0.73, to: 0.87, words: "Finding the object's depth more finely" });
      halt();
      agreeing(fineMaps, views, camF, { step: 1, cropped: true, depths: FINE_DEPTHS });
      onProgress({ stage: "fuse", progress: 0.87, message: "Fusing those into its surface…" });
      await pause();
      const V2 = parts.volume([0, 1, 2].map((a) => (box.lo[a] + box.hi[a]) / 2), side, FINE_VOXELS);
      steps.sort((a, b) => a - b);
      V2.trunc = Math.max(V2.trunc, 1.5 * (steps[steps.length >> 1] || 0)); // (no nearer than its depths are known)
      const n2 = await fuseInto(V2, fineMaps, 1, frame, null, camF, true);
      const mesh2 = n2 ? facingCameras(parts.bigPieces(parts.surfaceNets(V2)), centres.map(inFrame)) : { idx: [] };
      if (mesh2.idx.length > 3000) {
        onProgress({ stage: "colour", progress: 0.9, message: "Colouring it from the pictures that see it best…" });
        await colourFromViews(mesh2, views, camF, frame, V2.voxel, cropOf, (done) => onProgress({ stage: "colour", progress: 0.9 + 0.05 * done, message: "Colouring it from the pictures that see it best…" }), halt);
        mesh = mesh2, fine = true;
      }
      for (const v of views) v.crop = null; // (freed)
    }
    onProgress({ stage: "mesh", progress: 0.95, message: "Making its surface a mesh…" });
    await pause();
    // in the model's frame (the finer mesh is already), its front towards the first picture
    const c0 = inFrame(centres[0]);
    const front = unit3([c0[0], 0, c0[2]]), right = [front[2], 0, -front[0]];
    const nv = mesh.pos.length / 3;
    const positions = new Float32Array(3 * nv), normals = new Float32Array(3 * nv), colours = new Float32Array(3 * nv);
    const lin = (c) => {
      const x = c / 255;
      return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    for (let i = 0; i < nv; i++) {
      const p0 = [mesh.pos[3 * i], mesh.pos[3 * i + 1], mesh.pos[3 * i + 2]], n0 = [mesh.nor[3 * i], mesh.nor[3 * i + 1], mesh.nor[3 * i + 2]];
      const p = fine ? p0 : inFrame(p0), q = fine ? n0 : [dot3(frame.e1, n0), dot3(frame.n, n0), dot3(frame.e2, n0)];
      positions.set([right[0] * p[0] + right[2] * p[2], p[1], front[0] * p[0] + front[2] * p[2]], 3 * i);
      normals.set([right[0] * q[0] + right[2] * q[2], q[1], front[0] * q[0] + front[2] * q[2]], 3 * i);
      colours.set([lin(mesh.col[3 * i]), lin(mesh.col[3 * i + 1]), lin(mesh.col[3 * i + 2])], 3 * i);
    }
    const object = global.ModelScan.toObject({ positions, normals, colours, indices: Uint32Array.from(mesh.idx) });
    object.name = "Browser-built model";
    const scene = new global.THREE.Scene();
    scene.add(object);
    const glb = await global.ModelImport.toGlb(scene);
    object.geometry.dispose();
    object.material.dispose();
    // (table: its plane, the model's y = 0, when it was found: the table's cut there, model-build.js)
    return { glb, source: placed ? placed.source || "posed" : "colmap-wasm", metresPerUnit: placed ? 1 / k : null, upright: true, table: table ? { n: [0, 1, 0], d: 0 } : null,
      note: `${placedViews.length} of ${shots.length} pictures placed${placed ? ` by ${placed.by || "the device"}` : ""}, ${used} with their depth found, in this browser.${fine ? " The object was looked at again more finely." : ""}` };
  }

  // ----- Pictures whose cameras are already known -----
  // (the user, 2026-12-10: the marker mat's models "still produce blobs", carved only where the paper shows, so a hollow
  // or a top filmed from above can't be; and the phone's depth scan "keeps coming out flat and unrecognizable", ARCore's
  // depth, a coarse guess from the phone's moves, having a small object flat on its table. Their pictures' cameras are
  // known already, by the mat's markers or the phone's own tracking: their pictures matched as above, only where the
  // object is.)
  //   placed: { camera: { focal, cx, cy } (COLMAP's: in the shots' own pixels, their centres at +0.5), images: [{ shot (its
  //     index in shots), R, t }] (x_camera = R X + t, X in the world's units: metres) }, all of one size of picture
  //   box: { lo, hi } (the world's axes): where the object is; each picture's depths looked for there only
  //   grid: { o, voxel, N } (the world's): the volume fused (its voxels as model-scan.js's, x fastest); else a cube round
  //     the box, FINE_VOXELS across
  // -> null when too few pictures see the box, else { field: { tsdf, weight } (the volume's, as grid's), used (pictures
  //    whose depths were found), mesh() -> { pos, nor, col, idx } in the world (coloured from the pictures), or null }
  async function fusePosed(shots, placed, { box, grid = null, onProgress = () => {}, stopped = () => false, from = 0, to = 1 } = {}) {
    const why = ready();
    if (why) throw new Error(`Matching the pictures can't run here: ${why}.`);
    const halt = () => {
      if (stopped()) throw new Error("Stopped.");
    };
    const C0 = placed.camera;
    if (!placed.images.length) return null;
    let ow = shots[placed.images[0].shot].width, oh = shots[placed.images[0].shot].height;
    if (!(ow > 0 && oh > 0)) {
      const bmp = await createImageBitmap(shots[placed.images[0].shot].blob);
      (ow = bmp.width), (oh = bmp.height);
      if (bmp.close) bmp.close();
    }
    // (scaled as build's: the cameras about half a unit from the box's middle)
    const look = [0, 1, 2].map((a) => (box.lo[a] + box.hi[a]) / 2);
    const centreW = (im) => [0, 1, 2].map((a) => -(im.R[a] * im.t[0] + im.R[3 + a] * im.t[1] + im.R[6 + a] * im.t[2]));
    const dist = placed.images.map((im) => Math.hypot(...centreW(im).map((x, a) => x - look[a]))).sort((x, y) => x - y);
    const k = 0.5 / (dist[dist.length >> 1] || 1);
    const views = placed.images.map((im) => {
      const R = Array.from(im.R).map(Number);
      const Rl = [0, 1, 2].map((a) => R[3 * a] * look[0] + R[3 * a + 1] * look[1] + R[3 * a + 2] * look[2]);
      return { shot: im.shot, R, t: im.t.map((x, a) => k * (Number(x) + Rl[a])) };
    });
    for (const [i, v] of views.entries()) {
      const near = views.map((o, j) => ({ j, ang: (Math.acos(Math.max(-1, Math.min(1, v.R[6] * o.R[6] + v.R[7] * o.R[7] + v.R[8] * o.R[8]))) * 180) / Math.PI }))
        .filter((o) => o.j !== i && o.ang >= 5 && o.ang <= 40).sort((x, y) => Math.abs(x.ang - 15) - Math.abs(y.ang - 15)).map((o) => o.j);
      v.neighbours = near.slice(0, NEIGHBOURS);
      v.checkers = near.slice(0, CHECKERS);
    }
    // where the box shows in each picture (its own pixels) and its depths there, as build's finer look
    const corners = [];
    for (const a of [box.lo[0], box.hi[0]]) for (const b of [box.lo[1], box.hi[1]]) for (const c of [box.lo[2], box.hi[2]]) corners.push([a, b, c].map((x, i) => k * (x - look[i])));
    const seen = views.map((v) => {
      let zl = Infinity, zh = -Infinity, ul = Infinity, uh = -Infinity, wl = Infinity, wh = -Infinity;
      for (const X of corners) {
        const x = v.R[0] * X[0] + v.R[1] * X[1] + v.R[2] * X[2] + v.t[0], y = v.R[3] * X[0] + v.R[4] * X[1] + v.R[5] * X[2] + v.t[1], z = v.R[6] * X[0] + v.R[7] * X[1] + v.R[8] * X[2] + v.t[2];
        zl = Math.min(zl, z), zh = Math.max(zh, z);
        if (z > 0) {
          const u = (C0.focal * x) / z + C0.cx, w = (C0.focal * y) / z + C0.cy;
          ul = Math.min(ul, u), uh = Math.max(uh, u), wl = Math.min(wl, w), wh = Math.max(wh, w);
        }
      }
      return zl > 0.05 && uh > 0 && wh > 0 && ul < ow && wl < oh ? { near: 0.97 * zl, far: 1.03 * zh, r: [Math.max(0, ul), Math.max(0, wl), Math.min(ow, uh), Math.min(oh, wh)] } : null;
    });
    const areas = seen.filter(Boolean).map((s) => (s.r[2] - s.r[0]) * (s.r[3] - s.r[1])).sort((a, b) => a - b);
    let kf = Math.min(1, FINE_WIDEST / Math.max(ow, oh));
    const a90 = areas.length ? areas[Math.floor(0.9 * (areas.length - 1))] : 0;
    if (a90 * kf * kf > FINE_AREA) kf = Math.sqrt(FINE_AREA / a90);
    const camF = { f: C0.focal * kf, cx: C0.cx * kf - 0.5, cy: C0.cy * kf - 0.5 };
    const Wf = Math.round(ow * kf), Hf = Math.round(oh * kf), steps = [];
    for (const [i, v] of views.entries()) {
      const s = seen[i];
      v.crop = null;
      v.near = v.far = 0;
      if (!s) continue;
      let x0 = Math.floor(s.r[0] * kf) - 8, y0 = Math.floor(s.r[1] * kf) - 8, x1 = Math.ceil(s.r[2] * kf) + 9, y1 = Math.ceil(s.r[3] * kf) + 9;
      if (x1 - x0 > FINE_SIDE) x0 = Math.round((x0 + x1 - FINE_SIDE) / 2), x1 = x0 + FINE_SIDE;
      if (y1 - y0 > FINE_SIDE) y0 = Math.round((y0 + y1 - FINE_SIDE) / 2), y1 = y0 + FINE_SIDE;
      x0 = Math.max(0, x0), y0 = Math.max(0, y0), x1 = Math.min(Wf, x1), y1 = Math.min(Hf, y1);
      if (x1 - x0 < 32 || y1 - y0 < 32) continue;
      v.crop = { ox: x0, oy: y0, w: x1 - x0, h: y1 - y0, data: null };
      v.rect = [5, 5, v.crop.w - 5, v.crop.h - 5];
      v.near = s.near, v.far = s.far;
      steps.push((s.far - s.near) / FINE_DEPTHS);
    }
    if (views.filter((v) => v.crop).length < 6) return null;
    const canvas = document.createElement("canvas"), g2 = canvas.getContext("2d", { willReadFrequently: true });
    const cropOf = async (v) => {
      const bmp = await createImageBitmap(shots[v.shot].blob);
      canvas.width = v.crop.w;
      canvas.height = v.crop.h;
      g2.imageSmoothingQuality = "high";
      g2.drawImage(bmp, v.crop.ox / kf, v.crop.oy / kf, v.crop.w / kf, v.crop.h / kf, 0, 0, v.crop.w, v.crop.h);
      if (bmp.close) bmp.close();
      return g2.getImageData(0, 0, v.crop.w, v.crop.h).data;
    };
    const span = to - from;
    for (const [i, v] of views.entries()) {
      if (!v.crop) continue;
      halt();
      const rgba = await cropOf(v), grey = new Uint8Array(v.crop.w * v.crop.h);
      for (let j = 0; j < grey.length; j++) grey[j] = Math.round(0.299 * rgba[4 * j] + 0.587 * rgba[4 * j + 1] + 0.114 * rgba[4 * j + 2]);
      v.crop.data = grey;
      if (i % 10 === 9) onProgress({ stage: "decode", progress: from + 0.1 * span * ((i + 1) / views.length), message: `Getting the pictures ready to match: ${i + 1} of ${views.length}` });
    }
    const maps = await depthMaps(views, camF, { onProgress, stopped, step: 1, depths: FINE_DEPTHS, cropped: true, from: from + 0.1 * span, to: from + 0.85 * span, words: "Matching the pictures where the object is" });
    halt();
    agreeing(maps, views, camF, { step: 1, cropped: true, depths: FINE_DEPTHS });
    onProgress({ stage: "fuse", progress: from + 0.85 * span, message: "Fusing the matched depths…" });
    await pause();
    const parts = global.ModelScan.parts;
    let V;
    if (grid) {
      const Lw = grid.N * grid.voxel;
      V = parts.volume(grid.o.map((x, a) => k * (x + Lw / 2 - look[a])), k * Lw, grid.N);
    } else {
      V = parts.volume([0, 0, 0], k * Math.max(...[0, 1, 2].map((a) => box.hi[a] - box.lo[a])), FINE_VOXELS);
    }
    steps.sort((a, b) => a - b);
    V.trunc = Math.max(V.trunc, 1.5 * (steps[steps.length >> 1] || 0));
    const poseOf = (v) => {
      const Rt = [v.R[0], v.R[3], v.R[6], v.R[1], v.R[4], v.R[7], v.R[2], v.R[5], v.R[8]];
      return { R: Rt, t: [0, 1, 2].map((a) => -(Rt[3 * a] * v.t[0] + Rt[3 * a + 1] * v.t[1] + Rt[3 * a + 2] * v.t[2])) };
    };
    let used = 0;
    for (const [r, v] of views.entries()) {
      const m = maps[r];
      if (!m) continue;
      const keep = new Uint8Array(m.w * m.h), z = new Float32Array(m.w * m.h);
      for (let i = 0; i < z.length; i++) if (m.depth[i] > 0 && m.cost[i] < GOOD) (z[i] = m.depth[i]), (keep[i] = 1);
      parts.integrate(V, { w: m.w, h: m.h, fx: camF.f, fy: camF.f, cx: camF.cx - v.crop.ox, cy: camF.cy - v.crop.oy, z, rgb: null }, poseOf(v), keep);
      used++;
      if (r % 4 === 3) await pause();
      halt();
    }
    for (const v of views) if (v.crop) v.crop.data = null; // (the grey crops: not needed again)
    const centres = views.map((v) => poseOf(v).t);
    return {
      field: { tsdf: V.tsdf, weight: V.weight },
      used,
      async mesh() {
        const m = facingCameras(parts.bigPieces(parts.surfaceNets(V)), centres);
        if (!m.idx.length) return null;
        const f = { o: [0, 0, 0], e1: [1, 0, 0], n: [0, 1, 0], e2: [0, 0, 1] };
        await colourFromViews(m, views, camF, f, V.voxel, cropOf, (done) => onProgress({ stage: "colour", progress: to, message: `Colouring it from the pictures that see it best: ${Math.round(100 * done)}%` }), halt);
        for (let i = 0; i < m.pos.length; i += 3) for (let a = 0; a < 3; a++) m.pos[i + a] = m.pos[i + a] / k + look[a];
        return m;
      },
    };
  }

  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 =(a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit3 = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };

  // A fused surface without the sheet it can have under it (the user's board on the marker mat, 2026-12-06): where a
  // picture's depth came out too far, by more than the distance the volume keeps, it saw the voxels under a surface as
  // empty, so a second surface stood that distance under every one, facing away from all the cameras (and the table was
  // found on it, under the mat, so the whole mat stood on the table). What was seen faces a camera: triangles two of
  // whose corners face none (within 85 degrees) are left out, and so are pieces of fewer than 30 triangles left over.
  // centres: the cameras', in the mesh's space
  function facingCameras(mesh, centres) {
    const nv = mesh.pos.length / 3, P = mesh.pos, N = mesh.nor, faces = new Uint8Array(nv);
    for (let i = 0; i < nv; i++) {
      const x = P[3 * i], y = P[3 * i + 1], z = P[3 * i + 2];
      for (const c of centres) {
        const dx = c[0] - x, dy = c[1] - y, dz = c[2] - z;
        if (dx * N[3 * i] + dy * N[3 * i + 1] + dz * N[3 * i + 2] > 0.087 * Math.hypot(dx, dy, dz)) {
          faces[i] = 1;
          break;
        }
      }
    }
    const idx = [];
    for (let t = 0; t < mesh.idx.length; t += 3) {
      const a = mesh.idx[t], b = mesh.idx[t + 1], c = mesh.idx[t + 2];
      if (faces[a] + faces[b] + faces[c] >= 2) idx.push(a, b, c);
    }
    return global.ModelScan.parts.bigPieces({ ...mesh, idx }, 0);
  }

  // The table under what the pictures look at (the user's board on the marker mat, 2026-12-06: filmed steeply from
  // above and not all the way round, the pictures' own up was 60 degrees off, so the model was neither stood on its
  // table nor that cut away): of the planes through 3 of the surface's corners near the middle (within 0.3: the
  // cameras are half a unit away) facing within 80 degrees of the pictures' up, with every camera above it and no
  // more than a tenth of those corners below it facing up (a surface seen under it: it isn't the top of something on
  // the table), the one most of them are on; fitted to them. -> { n (towards the cameras), d }, or null
  function tableOf(pos, nor, centres, upGuess) {
    const P = [], N = [];
    for (let i = 0; i < pos.length; i += 3) if (Math.hypot(pos[i], pos[i + 1], pos[i + 2]) < 0.3) P.push(pos[i], pos[i + 1], pos[i + 2]), N.push(nor[i], nor[i + 1], nor[i + 2]);
    const n = P.length / 3;
    if (n < 200) return null;
    const stride = 3 * Math.max(1, Math.floor(n / 20000)), tol = 0.002, count = Math.ceil(n / (stride / 3));
    const camsAbove = (nn, d) => centres.filter((c) => dot3(nn, c) + d > 0).length >= 0.95 * centres.length;
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let best = null;
    for (let k = 0; k < 400; k++) {
      const a = 3 * Math.floor(rnd() * n), b = 3 * Math.floor(rnd() * n), c = 3 * Math.floor(rnd() * n);
      let nn = cross3([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
      const len = Math.hypot(nn[0], nn[1], nn[2]);
      if (len < 1e-12) continue;
      nn = nn.map((x) => x / len);
      if (dot3(nn, upGuess) < 0) nn = nn.map((x) => -x);
      if (dot3(nn, upGuess) < 0.17) continue;
      const d = -(nn[0] * P[a] + nn[1] * P[a + 1] + nn[2] * P[a + 2]);
      if (!camsAbove(nn, d)) continue;
      let on = 0, below = 0;
      for (let i = 0; i < P.length; i += stride) {
        const h = nn[0] * P[i] + nn[1] * P[i + 1] + nn[2] * P[i + 2] + d;
        if (Math.abs(h) < tol) on++;
        else if (h < -0.01 && nn[0] * N[i] + nn[1] * N[i + 1] + nn[2] * N[i + 2] > 0.5) below++;
      }
      if (below > 0.1 * count) continue;
      if (!best || on > best.on) best = { on, n: nn, d };
    }
    if (!best || best.on < 0.03 * count) return null;
    // fitted to its corners: their middle, and the direction they spread least in
    const m = [0, 0, 0];
    let w = 0;
    const near = (i) => Math.abs(best.n[0] * P[i] + best.n[1] * P[i + 1] + best.n[2] * P[i + 2] + best.d) < tol;
    for (let i = 0; i < P.length; i += 3) if (near(i)) m[0] += P[i], m[1] += P[i + 1], m[2] += P[i + 2], w++;
    m[0] /= w, m[1] /= w, m[2] /= w;
    const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < P.length; i += 3) {
      if (!near(i)) continue;
      const e = [P[i] - m[0], P[i + 1] - m[1], P[i + 2] - m[2]];
      for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) C[3 * r + s] += e[r] * e[s];
    }
    let nn = global.ModelScan.parts.smallestEigenvector(C);
    if (dot3(nn, best.n) < 0) nn = nn.map((x) => -x);
    const d = -dot3(nn, m);
    return camsAbove(nn, d) ? { n: nn, d } : { n: best.n, d: best.d };
  }

  // What stands on the table near the middle: of the surface's pieces above the table (corners shared: joined), the
  // biggest, weighed by how near the middle it stands (the pictures look at the object: bits of the paper or of what's
  // round it stand farther off); where that reaches over half the cube (a mat that isn't flat, rising round it), the
  // pieces higher up, twice as high each time. With it, pieces of it the surface has holes between: near it (within a
  // quarter of its width) and reaching no farther than half its width past it. A box round them (the frame's x, height,
  // z), with room round it and below the table's top -> { lo, hi } in that frame, or null
  function objectBox(mesh, inFrame, L) {
    const nv = mesh.pos.length / 3, P = new Float64Array(3 * nv), idx = mesh.idx;
    for (let i = 0; i < nv; i++) P.set(inFrame([mesh.pos[3 * i], mesh.pos[3 * i + 1], mesh.pos[3 * i + 2]]), 3 * i);
    const parent = new Int32Array(nv);
    const root = (i) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    // (the pieces of the triangles whose corners all stand higher than h: their area, middle (x, z), lo, hi, score)
    const piecesAbove = (h) => {
      const up = (t) => P[3 * idx[t] + 1] > h && P[3 * idx[t + 1] + 1] > h && P[3 * idx[t + 2] + 1] > h && P[3 * idx[t] + 1] < 0.3;
      for (let i = 0; i < nv; i++) parent[i] = i;
      for (let t = 0; t < idx.length; t += 3) {
        if (!up(t)) continue;
        const r = root(idx[t]);
        parent[root(idx[t + 1])] = r;
        parent[root(idx[t + 2])] = r;
      }
      const pieces = new Map();
      for (let t = 0; t < idx.length; t += 3) {
        if (!up(t)) continue;
        const a = 3 * idx[t], b = 3 * idx[t + 1], c = 3 * idx[t + 2];
        const cr = cross3([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
        const ar = Math.hypot(cr[0], cr[1], cr[2]) / 2, r = root(idx[t]);
        let p = pieces.get(r);
        if (!p) pieces.set(r, (p = { area: 0, x: 0, z: 0, lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }));
        p.area += ar;
        p.x += (ar * (P[a] + P[b] + P[c])) / 3;
        p.z += (ar * (P[a + 2] + P[b + 2] + P[c + 2])) / 3;
        for (const q of [a, b, c]) for (let k = 0; k < 3; k++) p.lo[k] = Math.min(p.lo[k], P[q + k]), p.hi[k] = Math.max(p.hi[k], P[q + k]);
      }
      const out = [...pieces.values()].filter((p) => p.area > 0);
      for (const p of out) {
        p.x /= p.area;
        p.z /= p.area;
        p.score = p.area * Math.exp(-(p.x * p.x + p.z * p.z) / (2 * 0.08 * 0.08));
      }
      return out;
    };
    const width = (p) => Math.max(p.hi[0] - p.lo[0], p.hi[2] - p.lo[2]);
    let main = null, pieces = [];
    for (let h = 0.003; h < 0.05 && !main; h *= 2) {
      pieces = piecesAbove(h);
      const best = pieces.reduce((m, p) => (!m || p.score > m.score ? p : m), null);
      if (!best) return null;
      if (width(best) < 0.5 * L) main = best;
    }
    if (!main) return null;
    const w = width(main), lo = main.lo.slice(), hi = main.hi.slice();
    for (const p of pieces) {
      if (p === main) continue;
      const gap = Math.hypot(Math.max(0, p.lo[0] - main.hi[0], main.lo[0] - p.hi[0]), Math.max(0, p.lo[2] - main.hi[2], main.lo[2] - p.hi[2]));
      const past = Math.max(main.lo[0] - p.lo[0], p.hi[0] - main.hi[0], main.lo[2] - p.lo[2], p.hi[2] - main.hi[2]);
      if (gap > 0.25 * w || past > 0.5 * w) continue;
      for (let k = 0; k < 3; k++) lo[k] = Math.min(lo[k], p.lo[k]), hi[k] = Math.max(hi[k], p.hi[k]);
    }
    const pad = 0.12 * Math.max(hi[0] - lo[0], hi[1], hi[2] - lo[2]) + 0.004;
    return { lo: [lo[0] - pad, -0.012, lo[2] - pad], hi: [hi[0] + pad, hi[1] + pad, hi[2] + pad] };
  }

  // Each point of the mesh (its vertices, in the frame f: origin o, axes e1, n, e2) coloured from the pictures that see
  // it best, as a photo-textured model is: of those it isn't hidden from (the mesh itself drawn into each picture's crop,
  // the nearest of it at each pixel, to know), the BEST_VIEWS that see it most squarely and from nearest, a mean of
  // their colours there, those much brighter than the rest's middle left out (a shine on it, not its colour: a glossy
  // board mirrors the white round it). (The fused colours (a voxel's, every picture's that passed near it averaged)
  // blur it: the user's board, 2026-12-06: "I want the colors and features in the 3d model to be accurate".) Points no
  // picture sees take their neighbours'.
  async function colourFromViews(mesh, views, cam, f, voxel, cropOf, onDone, halt) {
    const nv = mesh.pos.length / 3, K = BEST_VIEWS, idx = mesh.idx;
    const best = new Float32Array(nv * K), col = new Uint8Array(nv * K * 3);
    const P = new Float64Array(3 * nv), Nr = new Float64Array(3 * nv);
    for (let i = 0; i < nv; i++) {
      for (let a = 0; a < 3; a++) {
        P[3 * i + a] = f.o[a] + mesh.pos[3 * i] * f.e1[a] + mesh.pos[3 * i + 1] * f.n[a] + mesh.pos[3 * i + 2] * f.e2[a];
        Nr[3 * i + a] = mesh.nor[3 * i] * f.e1[a] + mesh.nor[3 * i + 1] * f.n[a] + mesh.nor[3 * i + 2] * f.e2[a];
      }
    }
    const U = new Float32Array(nv), Vp = new Float32Array(nv), Z = new Float32Array(nv);
    const todo = views.filter((v) => v.crop);
    for (const [done, v] of todo.entries()) {
      halt();
      const { ox, oy, w, h } = v.crop, R = v.R, t = v.t, cx = cam.cx - ox, cy = cam.cy - oy;
      const centre = [0, 1, 2].map((a) => -(R[a] * t[0] + R[3 + a] * t[1] + R[6 + a] * t[2]));
      for (let i = 0; i < nv; i++) {
        const x = P[3 * i], y = P[3 * i + 1], z = P[3 * i + 2];
        const zc = R[6] * x + R[7] * y + R[8] * z + t[2];
        Z[i] = zc;
        if (zc > 1e-6) {
          U[i] = (cam.f * (R[0] * x + R[1] * y + R[2] * z + t[0])) / zc + cx;
          Vp[i] = (cam.f * (R[3] * x + R[4] * y + R[5] * z + t[1])) / zc + cy;
        } else U[i] = Vp[i] = -1e9;
      }
      // the mesh's nearest depth at each pixel of the crop (both its sides: a surface seen from behind hides too)
      const zb = new Float32Array(w * h).fill(Infinity);
      for (let q = 0; q < idx.length; q += 3) {
        const a = idx[q], b = idx[q + 1], c = idx[q + 2];
        if (!(Z[a] > 0 && Z[b] > 0 && Z[c] > 0)) continue;
        const ax = U[a], ay = Vp[a], bx = U[b], by = Vp[b], qx = U[c], qy = Vp[c];
        const area = (bx - ax) * (qy - ay) - (by - ay) * (qx - ax);
        if (!area) continue;
        const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, qx))), x1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, qx)));
        const y0 = Math.max(0, Math.ceil(Math.min(ay, by, qy))), y1 = Math.min(h - 1, Math.floor(Math.max(ay, by, qy)));
        if (x0 > x1 || y0 > y1) continue;
        const ia = 1 / area, za = Z[a], zbb = Z[b], zc = Z[c];
        for (let py = y0; py <= y1; py++) {
          for (let px = x0; px <= x1; px++) {
            const w0 = ((bx - px) * (qy - py) - (by - py) * (qx - px)) * ia, w1 = ((qx - px) * (ay - py) - (qy - py) * (ax - px)) * ia, w2 = 1 - w0 - w1;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            const zz = w0 * za + w1 * zbb + w2 * zc, p = py * w + px;
            if (zz < zb[p]) zb[p] = zz;
          }
        }
      }
      const rgba = await cropOf(v);
      for (let i = 0; i < nv; i++) {
        const u = U[i], vv = Vp[i];
        if (!(u >= 2 && vv >= 2 && u <= w - 3 && vv <= h - 3)) continue;
        // (hidden: the mesh nearer there than it, by more than a pixel or two of a surface seen at a slant)
        if (Z[i] > zb[Math.round(vv) * w + Math.round(u)] + 3 * voxel + (2 * Z[i]) / cam.f) continue;
        const dx = P[3 * i] - centre[0], dy = P[3 * i + 1] - centre[1], dz = P[3 * i + 2] - centre[2];
        const cos = -(Nr[3 * i] * dx + Nr[3 * i + 1] * dy + Nr[3 * i + 2] * dz) / Math.hypot(dx, dy, dz);
        if (cos < 0.2) continue;
        const wt = cos * cos * (cam.f / Z[i]) ** 2; // (squarely, and its pixels' size on it: how sharply)
        let m = 0;
        for (let k = 1; k < K; k++) if (best[i * K + k] < best[i * K + m]) m = k;
        if (wt <= best[i * K + m]) continue;
        best[i * K + m] = wt;
        const x0 = Math.floor(u), y0 = Math.floor(vv), fx = u - x0, fy = vv - y0, q0 = 4 * (y0 * w + x0);
        for (let ch = 0; ch < 3; ch++) {
          const q = q0 + ch;
          col[3 * (i * K + m) + ch] = Math.round((rgba[q] * (1 - fx) + rgba[q + 4] * fx) * (1 - fy) + (rgba[q + 4 * w] * (1 - fx) + rgba[q + 4 * w + 4] * fx) * fy);
        }
      }
      onDone((done + 1) / todo.length);
      await pause();
    }
    // each point's colour: a mean of its best pictures', weighted by how well they see it, the much brighter left out
    const seen = new Uint8Array(nv), L = new Float32Array(K), order = [];
    for (let i = 0; i < nv; i++) {
      order.length = 0;
      for (let k = 0; k < K; k++) {
        if (!(best[i * K + k] > 0)) continue;
        const q = 3 * (i * K + k);
        L[k] = 0.299 * col[q] + 0.587 * col[q + 1] + 0.114 * col[q + 2];
        order.push(k);
      }
      if (!order.length) continue;
      const sorted = order.map((k) => L[k]).sort((a, b) => a - b), mid = sorted[(sorted.length - 1) >> 1];
      let r = 0, g = 0, b = 0, ws = 0;
      for (const k of order) {
        if (L[k] > 1.25 * mid + 12) continue;
        const q = 3 * (i * K + k), wt = best[i * K + k];
        r += wt * col[q], g += wt * col[q + 1], b += wt * col[q + 2], ws += wt;
      }
      mesh.col[3 * i] = r / ws, mesh.col[3 * i + 1] = g / ws, mesh.col[3 * i + 2] = b / ws;
      seen[i] = 1;
    }
    // (those no picture sees: their seen neighbours', spread a step at a time)
    for (let pass = 0; pass < 30; pass++) {
      const sum = new Float32Array(3 * nv), cnt = new Uint16Array(nv);
      for (let q = 0; q < idx.length; q += 3) {
        for (let e = 0; e < 3; e++) {
          const a = idx[q + e];
          if (seen[a]) continue;
          for (const b of [idx[q + ((e + 1) % 3)], idx[q + ((e + 2) % 3)]]) {
            if (!seen[b]) continue;
            sum[3 * a] += mesh.col[3 * b], sum[3 * a + 1] += mesh.col[3 * b + 1], sum[3 * a + 2] += mesh.col[3 * b + 2];
            cnt[a]++;
          }
        }
      }
      let more = 0;
      for (let i = 0; i < nv; i++) {
        if (!cnt[i]) continue;
        mesh.col[3 * i] = sum[3 * i] / cnt[i], mesh.col[3 * i + 1] = sum[3 * i + 1] / cnt[i], mesh.col[3 * i + 2] = sum[3 * i + 2] / cnt[i];
        seen[i] = 1;
        more++;
      }
      if (!more) break;
    }
  }

  function solve3(A, b) {
    const [a, bb, c, d, e, f, g, h, i] = A;
    const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
    if (Math.abs(det) < 1e-12) return null;
    const inv = [e * i - f * h, c * h - bb * i, bb * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, bb * g - a * h, a * e - bb * d].map((x) => x / det);
    return [0, 1, 2].map((r) => inv[3 * r] * b[0] + inv[3 * r + 1] * b[1] + inv[3 * r + 2] * b[2]);
  }

  global.ModelMvs = { ready, slow, build, fusePosed };
})(window);
