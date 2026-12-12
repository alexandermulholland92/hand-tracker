/**
 * hands-cpu-worker.js — MediaPipe Hands (and, for far-away hands, MediaPipe Pose) on the processor, for
 * hand-tracker.js's CpuHands and CpuPose, where the browser has no WebGL (Chrome with "Use graphics
 * acceleration when available" off, or no graphics card it can use: from Chrome 159 it no longer turns to
 * its own software WebGL there). MediaPipe takes its pictures only through WebGL, so there it found no
 * hands at all and showed a dialog on every frame.
 *
 * Here MediaPipe's own models (palm detection, then hand landmarks; or pose detection, then pose
 * landmarks), as modelComplexity picks them, run in ONNX Runtime's WebAssembly build (MIT), made into
 * ONNX models as they load (tflite-onnx.js), in MediaPipe's own steps (its hand_landmark_tracking and
 * pose_landmark graphs): looked for only while fewer hands (no body) are being followed (palms then
 * only every third frame, PALM_LOOK_EVERY), each then followed from where its landmarks put it on the
 * last frame (a body's, as MediaPipe's, smoothed). The same hands as MediaPipe's to about half a pixel
 * on its own test photos. Its own worker: off the page's thread, and away from MediaPipe's WebAssembly
 * (each expects to be the only one). One worker is hands or a body; with two hands it starts a second
 * (this same file, helperFor) to find one of them in.
 *
 * Messages in: { id, type: "options", kind: "hands" | "pose", options } (Hands' or Pose's setOptions),
 * { id, type: "load", kind } (ready the models the options name), { id, type: "reset" } (forget what's
 * being followed), { id, type: "frame", bitmap, time } (an ImageBitmap, given over; its time, as MediaPipe's
 * send takes it: milliseconds).
 * Out: { id, ok, hands: [{ landmarks, world (each Float32Array(63): x, y, z per point, as MediaPipe gives
 * them), label ("Left"/"Right", as MediaPipe says it), index, score }] } for hands, { id, ok, pose: null |
 * { landmarks, world (each Float32Array(132): x, y, z, visibility per point) } } for a body, or
 * { id, ok: false, error }.
 */

/* global ort, TfliteOnnx */
importScripts("node_modules/onnxruntime-web/dist/ort.wasm.min.js", "tflite-onnx.js");

const HANDS = "node_modules/@mediapipe/hands/";
const POSE = "node_modules/@mediapipe/pose/";
// The detectors: the square they take, their anchors' strides, points per find, and the picture's values.
const PALMS = { size: 192, strides: [8, 16, 16, 16], points: 7, lo: 0, hi: 1 };
const BODIES = { size: 224, strides: [8, 16, 32, 32, 32], points: 4, lo: -1, hi: 1 };
const HAND_CROP = 224; // hand landmarks' square picture
const BODY_CROP = 256; // pose landmarks' square picture
const NMS_OVERLAP = 0.3; // finds overlapping more than this are one (their boxes weighed by score)
const SAME_HAND = 0.5; // a palm found where a hand is already followed is that hand
const PALM_POINTS = [0, 1, 2, 3, 5, 6, 9, 10, 13, 14, 17, 18]; // the steadier landmarks a hand's next square comes from
const Z_SCALE = 0.4; // (MediaPipe's normalize_z for the hand models)
// While a hand is followed but fewer than maxNumHands, MediaPipe looks for palms on every frame; here
// (where a look costs about as much as following a hand) every third frame: another hand coming in is
// found a frame or two later, and one hand is followed half again as fast.
const PALM_LOOK_EVERY = 3;

let kind = "hands";
let options = { maxNumHands: 2, modelComplexity: 1, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5, selfieMode: false, staticImageMode: false };
const sessions = {}; // by kind and model complexity: Promise of { detector, landmarks }
let followed = []; // the squares the hands are followed in, from the last frame
let sinceLook = 0; // frames since palms were last looked for
let followedBody = null; // the square the body is followed in, from the last frame
let bodyFilters = null; // its two alignment points' filters (x, y of each), while it's followed
let ready = null;
const packs = {};
let frameCanvas = null;
let helperSession = null; // (as the second worker)

function runtime() {
  if (!ready) {
    ready = (async () => {
      const dist = new URL("node_modules/onnxruntime-web/dist/", self.location.href).href;
      // Its runtime's module (.mjs) run as JavaScript whatever the server calls it (an iPhone's app may not
      // know .mjs: plant-namer-worker.js); where it's said to be JavaScript it's loaded as it is.
      let mjs = dist + "ort-wasm-simd-threaded.mjs";
      try {
        const res = await fetch(mjs);
        if (res.ok && !/javascript|ecmascript/i.test(res.headers.get("content-type") || "")) mjs = URL.createObjectURL(new Blob([await res.text()], { type: "text/javascript" }));
      } catch {
        // (a page from the computer's own files can't be fetched from: loaded as it is)
      }
      ort.env.wasm.wasmPaths = { mjs, wasm: dist + "ort-wasm-simd-threaded.wasm" };
      ort.env.wasm.numThreads = 1; // (no threads: the pages don't share memory between them)
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

async function fetched(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url.split("/").pop()} couldn't be loaded (${res.status})`);
  return res;
}
const bytesOf = async (url) => new Uint8Array(await (await fetched(url)).arrayBuffer());

// A detection model: in MediaPipe's packed assets (hands_ or pose_solution_packed_assets.data), where its loader says.
async function packedModel(dir, solution, file) {
  if (!packs[solution]) {
    packs[solution] = (async () => {
      const loader = await (await fetched(`${dir}${solution}_solution_packed_assets_loader.js`)).text();
      const files = {};
      for (const m of loader.matchAll(/"filename":\s*"([^"]+)",\s*"start":\s*(\d+),\s*"end":\s*(\d+)/g)) files[m[1].split("/").pop()] = [Number(m[2]), Number(m[3])];
      return { files, data: await bytesOf(`${dir}${solution}_solution_packed_assets.data`) };
    })().catch((err) => {
      delete packs[solution];
      throw err;
    });
  }
  const { files, data } = await packs[solution];
  if (!files[file]) throw new Error(`MediaPipe's ${solution} has no ${file}`);
  return data.subarray(files[file][0], files[file][1]);
}

const HOW = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };

function models() {
  const complexity = Math.max(0, Math.min(kind === "pose" ? 2 : 1, options.modelComplexity | 0));
  const key = kind + complexity;
  if (!sessions[key]) {
    sessions[key] = (async () => {
      await runtime();
      const session = async (bytes) => ort.InferenceSession.create(TfliteOnnx.convert(await bytes).model, HOW);
      if (kind === "pose") {
        const name = ["lite", "full", "heavy"][complexity];
        return { detector: await session(packedModel(POSE, "pose", "pose_detection.tflite")), landmarks: await session(bytesOf(`${POSE}pose_landmark_${name}.tflite`)) };
      }
      const name = complexity === 1 ? "full" : "lite";
      const landmarkModel = TfliteOnnx.convert(await bytesOf(`${HANDS}hand_landmark_${name}.tflite`)).model; // (kept for the second worker)
      return { detector: await session(packedModel(HANDS, "hands", `palm_detection_${name}.tflite`)), landmarks: await ort.InferenceSession.create(landmarkModel, HOW), landmarkModel };
    })().catch((err) => {
      delete sessions[key];
      throw err;
    });
  }
  return sessions[key];
}

// The frame's pixels (RGBA), mirrored for selfie mode.
function pixels(bitmap, mirror) {
  const W = bitmap.width, H = bitmap.height;
  if (!frameCanvas || frameCanvas.width !== W || frameCanvas.height !== H) frameCanvas = new OffscreenCanvas(W, H);
  const g = frameCanvas.getContext("2d", { willReadFrequently: true });
  g.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? W : 0, 0);
  g.drawImage(bitmap, 0, 0);
  return { px: g.getImageData(0, 0, W, H).data, W, H };
}

// A square picture as the models take it (RGB planes, from lo to hi), sampled from the frame as MediaPipe's
// own crop does it (ImageToTensorCalculator): output pixel (i, j)'s middle is the frame's point
// (x0 + ax·(i + ½) + bx·(j + ½), y0 + ay·(i + ½) + by·(j + ½)), bilinear, the frame's edge pixels carried on
// past its sides (replicate) or black there. (A canvas's own drawing came out further from MediaPipe's.)
function sample(img, S, [x0, ax, bx, y0, ay, by], replicate, lo, hi) {
  const { px, W, H } = img, n = S * S, out = new Float32Array(3 * n), k = (hi - lo) / 255;
  for (let j = 0, o = 0; j < S; j++) {
    for (let i = 0; i < S; i++, o++) {
      const x = x0 + ax * (i + 0.5) + bx * (j + 0.5) - 0.5, y = y0 + ay * (i + 0.5) + by * (j + 0.5) - 0.5;
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      let r = 0, g = 0, b = 0;
      for (let t = 0; t < 4; t++) {
        let tx = xi + (t & 1), ty = yi + (t >> 1);
        if (tx < 0 || ty < 0 || tx >= W || ty >= H) {
          if (!replicate) continue;
          tx = tx < 0 ? 0 : tx >= W ? W - 1 : tx;
          ty = ty < 0 ? 0 : ty >= H ? H - 1 : ty;
        }
        const w = (t & 1 ? fx : 1 - fx) * (t & 2 ? fy : 1 - fy), p = 4 * (ty * W + tx);
        r += w * px[p];
        g += w * px[p + 1];
        b += w * px[p + 2];
      }
      out[o] = lo + r * k;
      out[n + o] = lo + g * k;
      out[2 * n + o] = lo + b * k;
    }
  }
  return new ort.Tensor("float32", out, [1, 3, S, S]);
}

const normalizeRadians = (a) => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));
const sigmoid = (v) => 1 / (1 + Math.exp(-v));

// A detector's anchors (MediaPipe's SsdAnchorsCalculator: two anchors a layer, layers of one stride
// together, fixed size): their centres, x and y.
function anchors(size, strides) {
  const out = [];
  for (let layer = 0; layer < strides.length;) {
    let last = layer;
    while (last < strides.length && strides[last] === strides[layer]) last++;
    const cells = Math.ceil(size / strides[layer]), each = 2 * (last - layer);
    for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) for (let k = 0; k < each; k++) out.push((x + 0.5) / cells, (y + 0.5) / cells);
    layer = last;
  }
  return Float32Array.from(out);
}

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - w * h;
  return union > 0 ? (w * h) / union : 0;
}

// MediaPipe's weighted non-max suppression: the surest find, and those overlapping it averaged in by score.
function weighted(found) {
  let rest = found.sort((a, b) => b.score - a.score);
  const out = [];
  while (rest.length) {
    const top = rest[0], near = [], far = [];
    for (const d of rest) (overlap(d, top) > NMS_OVERLAP ? near : far).push(d);
    let total = 0, x0 = 0, y0 = 0, x1 = 0, y1 = 0;
    const kp = new Float64Array(top.kp.length);
    for (const d of near) {
      total += d.score;
      x0 += d.x * d.score;
      y0 += d.y * d.score;
      x1 += (d.x + d.w) * d.score;
      y1 += (d.y + d.h) * d.score;
      for (let k = 0; k < kp.length; k++) kp[k] += d.kp[k] * d.score;
    }
    out.push({ score: top.score, x: x0 / total, y: y0 / total, w: (x1 - x0) / total, h: (y1 - y0) / total, kp: Array.from(kp, (v) => v / total) });
    rest = far;
  }
  return out;
}

// What a detector finds in the picture (MediaPipe's palm_detection and pose_detection graphs): the picture
// fitted into its square (black bars), its boxes and points read against the anchors, merged, surest first,
// and back to fractions of the picture.
async function detect(session, spec, img) {
  const S = spec.size, { W, H } = img;
  const scale = S / Math.max(W, H), ox = (S - W * scale) / 2, oy = (S - H * scale) / 2;
  const out = await session.run({ input: sample(img, S, [-ox / scale, 1 / scale, 0, -oy / scale, 0, 1 / scale], false, spec.lo, spec.hi) });
  const boxes = out.Identity.data, scores = out.Identity_1.data, each = 4 + 2 * spec.points;
  const a = spec.anchors || (spec.anchors = anchors(S, spec.strides));
  const found = [];
  for (let i = 0; i < scores.length; i++) {
    const score = sigmoid(Math.max(-100, Math.min(100, scores[i])));
    if (score < options.minDetectionConfidence) continue;
    const b = i * each, ax = a[2 * i], ay = a[2 * i + 1];
    const cx = boxes[b] / S + ax, cy = boxes[b + 1] / S + ay, w = boxes[b + 2] / S, h = boxes[b + 3] / S;
    const kp = [];
    for (let k = 0; k < spec.points; k++) kp.push(boxes[b + 4 + 2 * k] / S + ax, boxes[b + 5 + 2 * k] / S + ay);
    found.push({ score, x: cx - w / 2, y: cy - h / 2, w, h, kp });
  }
  const px = ox / S, py = oy / S, sx = 1 - 2 * px, sy = 1 - 2 * py;
  return weighted(found).map((d) => ({
    x: (d.x - px) / sx, y: (d.y - py) / sy, w: d.w / sx, h: d.h / sy,
    kp: d.kp.map((v, k) => (k % 2 ? (v - py) / sy : (v - px) / sx)),
  }));
}

// MediaPipe's RectTransformationCalculator: moved shiftY of its height along itself, made square on its
// longer side and grown scale times (fractions of a W x H picture).
function transform(r, W, H, scale, shiftY) {
  let { xc, yc } = r;
  xc += (-H * r.h * shiftY * Math.sin(r.rotation)) / W;
  yc += r.h * shiftY * Math.cos(r.rotation);
  const long = Math.max(r.w * W, r.h * H);
  return { xc, yc, w: (long / W) * scale, h: (long / H) * scale, rotation: r.rotation };
}

// The turn that points (x0, y0) -> (x1, y1) (pixels) straight up.
const upright = (x0, y0, x1, y1) => normalizeRadians(Math.PI / 2 - Math.atan2(-(y1 - y0), x1 - x0));

// A square (r) cut out upright, size x size, 0-1, the frame's edges carried on past its sides.
function crop(img, r, size) {
  const side = r.w * img.W, cx = r.xc * img.W, cy = r.yc * img.H, cos = Math.cos(r.rotation), sin = Math.sin(r.rotation), u = side / size;
  return sample(img, size, [cx - ((cos - sin) * side) / 2, cos * u, -sin * u, cy - ((sin + cos) * side) / 2, sin * u, cos * u], true, 0, 1);
}

// A point in a square (fractions of it) back into the picture (MediaPipe's LandmarkProjectionCalculator).
function project(r, x, y) {
  const cos = Math.cos(r.rotation), sin = Math.sin(r.rotation), dx = x - 0.5, dy = y - 0.5;
  return [(cos * dx - sin * dy) * r.w + r.xc, (sin * dx + cos * dy) * r.h + r.yc];
}

// ---------- hands ----------

// A palm's square: turned so its wrist-to-middle-finger line points up, grown to hold the whole hand.
function palmSquare(d, W, H) {
  const rotation = upright(d.kp[0] * W, d.kp[1] * H, d.kp[4] * W, d.kp[5] * H);
  return transform({ xc: d.x + d.w / 2, yc: d.y + d.h / 2, w: d.w, h: d.h, rotation }, W, H, 2.6, -0.5);
}

// The square a hand is followed in on the next frame, from this frame's landmarks (MediaPipe's
// HandLandmarksToRectCalculator, then grown twice its size and moved a tenth towards the fingers).
function handSquare(lm, W, H) {
  const pts = PALM_POINTS.map((i) => [lm[3 * i], lm[3 * i + 1]]);
  const x1 = ((pts[4][0] + pts[8][0]) / 2 + pts[6][0]) / 2, y1 = ((pts[4][1] + pts[8][1]) / 2 + pts[6][1]) / 2;
  const rotation = upright(pts[0][0] * W, pts[0][1] * H, x1 * W, y1 * H);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const acx = (minX + maxX) / 2, acy = (minY + maxY) / 2;
  const c = Math.cos(-rotation), s = Math.sin(-rotation);
  minX = minY = Infinity;
  maxX = maxY = -Infinity;
  for (const [x, y] of pts) {
    const ox = (x - acx) * W, oy = (y - acy) * H, px = ox * c - oy * s, py = ox * s + oy * c;
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  }
  const pcx = (minX + maxX) / 2, pcy = (minY + maxY) / 2, cr = Math.cos(rotation), sr = Math.sin(rotation);
  const cx = pcx * cr - pcy * sr + W * acx, cy = pcx * sr + pcy * cr + H * acy;
  return transform({ xc: cx / W, yc: cy / H, w: (maxX - minX) / W, h: (maxY - minY) / H, rotation }, W, H, 2, -0.1);
}

const box = (r) => ({ x: r.xc - r.w / 2, y: r.yc - r.h / 2, w: r.w, h: r.h });
// The palms' squares and the followed hands' (theirs win where they overlap: MediaPipe's AssociationNormRectCalculator).
function associate(fromPalms, fromLast) {
  let list = [];
  for (const r of [...fromPalms, ...fromLast]) {
    list = list.filter((k) => overlap(box(k), box(r)) <= SAME_HAND);
    list.push(r);
  }
  return list;
}

// A hand's landmarks in its square (the landmark model's outputs), turned back into the picture.
function handFrom(out, r) {
  const raw = out.Identity.data, world = out.Identity_3.data, cos = Math.cos(r.rotation), sin = Math.sin(r.rotation);
  const lm = new Float32Array(63), wl = new Float32Array(63);
  for (let i = 0; i < 21; i++) {
    const [x, y] = project(r, raw[3 * i] / HAND_CROP, raw[3 * i + 1] / HAND_CROP);
    lm[3 * i] = x;
    lm[3 * i + 1] = y;
    lm[3 * i + 2] = (raw[3 * i + 2] / HAND_CROP / Z_SCALE) * r.w;
    wl[3 * i] = cos * world[3 * i] - sin * world[3 * i + 1];
    wl[3 * i + 1] = sin * world[3 * i] + cos * world[3 * i + 1];
    wl[3 * i + 2] = world[3 * i + 2];
  }
  const handed = out.Identity_2.data[0], left = handed > 0.5;
  return { presence: out.Identity_1.data[0], landmarks: lm, world: wl, label: left ? "Left" : "Right", index: left ? 0 : 1, score: left ? handed : 1 - handed };
}

// A second worker (this same file) where a second hand's landmarks are found while the first's are found here:
// ONNX Runtime has only the one thread in a page that isn't cross-origin isolated, and a computer without WebGL
// has more. Made when two hands are first followed; until it's ready, and if it fails, they're found here.
function helperFor(m) {
  if (m.helper !== undefined) return m.helper;
  try {
    const worker = new Worker(self.location.href);
    const waiting = new Map();
    let next = 0;
    const failed = (err) => {
      m.helper = null;
      worker.terminate();
      for (const p of waiting.values()) p.reject(err);
      waiting.clear();
    };
    worker.onmessage = (e) => {
      const p = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (p) e.data.ok ? p.resolve(e.data) : p.reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      failed(new Error(e.message || "the second worker stopped"));
    };
    const call = (msg, transfer = []) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ ...msg, id }, transfer);
      });
    const helper = (m.helper = { ready: false, run: async (input) => (await call({ type: "helper-run", input }, [input.buffer])).out, stop: () => failed(new Error("stopped")) });
    call({ type: "helper-load", model: m.landmarkModel }).then(() => (helper.ready = true), failed);
    return helper;
  } catch {
    return (m.helper = null);
  }
}

// The landmarks of the hands in these squares, in their order: every other one in the second worker, when there's one.
async function handsIn(m, img, squares) {
  const help = squares.length > 1 ? helperFor(m) : null;
  const out = new Array(squares.length);
  const here = async (i) => (out[i] = handFrom(await m.landmarks.run({ input: crop(img, squares[i], HAND_CROP) }), squares[i]));
  const there = async (i) => {
    try {
      out[i] = handFrom(await help.run(crop(img, squares[i], HAND_CROP).data), squares[i]);
    } catch {
      help.stop(); // (found here from now on)
    }
  };
  const away = help && help.ready ? squares.map((_, i) => i).filter((i) => i % 2) : [];
  await Promise.all([
    (async () => {
      for (let i = 0; i < squares.length; i++) if (!away.includes(i)) await here(i);
    })(),
    (async () => {
      for (const i of away) await there(i);
    })(),
  ]);
  for (const i of away) if (!out[i]) await here(i);
  return out;
}

async function handsFrame(m, img) {
  const { W, H } = img, last = options.staticImageMode ? [] : followed;
  const look = last.length < options.maxNumHands && (!last.length || ++sinceLook >= PALM_LOOK_EVERY);
  if (look) sinceLook = 0;
  const fromPalms = look ? (await detect(m.detector, PALMS, img)).slice(0, options.maxNumHands).map((d) => palmSquare(d, W, H)) : [];
  const hands = [], next = [];
  for (const h of await handsIn(m, img, look ? associate(fromPalms, last) : last)) {
    if (h.presence < options.minTrackingConfidence) continue;
    hands.push(h);
    next.push(handSquare(h.landmarks, W, H));
  }
  followed = next;
  return { hands: hands.map(({ presence, ...h }) => h) };
}

// ---------- a body (MediaPipe Pose: one person) ----------

// A body's square: centred on one point (the hips' middle), twice as wide as the way to the other (how far
// the body reaches), turned so that way points up, and grown a quarter (MediaPipe's AlignmentPointsRectsCalculator).
function alignedSquare(x0, y0, x1, y1, W, H) {
  const size = 2 * Math.hypot((x1 - x0) * W, (y1 - y0) * H);
  return transform({ xc: x0, yc: y0, w: size / W, h: size / H, rotation: upright(x0 * W, y0 * H, x1 * W, y1 * H) }, W, H, 1.25, 0);
}

// The landmarks' places made sharper from the model's heatmaps (MediaPipe's RefineLandmarksFromHeatmapCalculator:
// the heat-weighted middle of the 7 x 7 cells around each point, where the heat is sure enough).
function refine(points, heat, hw, hh, n) {
  const KERNEL = 7, SURE = 0.5, off = (KERNEL - 1) >> 1;
  for (let k = 0; k < points.length; k++) {
    const col = Math.trunc(points[k].x * hw), row = Math.trunc(points[k].y * hh);
    if (col < 0 || col >= hw || row < 0 || col >= hh) continue; // (MediaPipe's own test, the column looked at twice)
    let sum = 0, wc = 0, wr = 0, top = 0;
    for (let y = Math.max(0, row - off); y < Math.min(hh, row + off + 1); y++) {
      for (let x = Math.max(0, col - off); x < Math.min(hw, col + off + 1); x++) {
        const c = sigmoid(heat[(y * hw + x) * n + k]);
        sum += c;
        top = Math.max(top, c);
        wc += x * c;
        wr += y * c;
      }
    }
    if (top >= SURE && sum > 0) {
      points[k].x = wc / hw / sum;
      points[k].y = wr / hh / sum;
    }
  }
}

// MediaPipe's OneEuroFilter for one value (as its LandmarksSmoothingCalculator runs it, in pixels, the
// change measured in the object's own size): still values held almost still, quick changes followed quickly.
class OneEuro {
  constructor(minCutoff, beta, derivativeCutoff) {
    Object.assign(this, { minCutoff, beta, derivativeCutoff, frequency: 30, last: 0, value: null, raw: null, speed: null });
  }
  alpha(cutoff) {
    return 1 / (1 + this.frequency / (2 * Math.PI * cutoff));
  }
  apply(time, scale, value) {
    if (this.last >= time) return value;
    if (this.last) this.frequency = 1 / (time - this.last);
    this.last = time;
    const change = this.raw === null ? 0 : (value - this.raw) * scale * this.frequency;
    this.speed = this.speed === null ? change : this.speed + this.alpha(this.derivativeCutoff) * (change - this.speed);
    this.value = this.value === null ? value : this.value + this.alpha(this.minCutoff + this.beta * Math.abs(this.speed)) * (value - this.value);
    this.raw = value;
    return this.value;
  }
}

// A body's two alignment points, smoothed before they place its next square, always (MediaPipe Pose's
// own: "to make ROI crop for pose landmarks prediction very stable when object is not moving but
// responsive enough in case of sudden movements"; smoothLandmarks doesn't turn it off).
function smoothed(points, time, W, H) {
  const px = points.map(([x, y]) => [x * W, y * H]);
  const scale = (Math.abs(px[1][0] - px[0][0]) + Math.abs(px[1][1] - px[0][1])) / 2;
  if (!(scale > 1e-6)) return points;
  if (!bodyFilters) bodyFilters = px.map(() => [new OneEuro(0.01, 10, 1), new OneEuro(0.01, 10, 1)]);
  return px.map(([x, y], i) => [bodyFilters[i][0].apply(time, 1 / scale, x) / W, bodyFilters[i][1].apply(time, 1 / scale, y) / H]);
}

// A body's landmarks in its square, turned back into the picture, and the square it's followed in next.
async function body(session, img, r, time) {
  const out = await session.run({ input: crop(img, r, BODY_CROP) });
  if (out.Identity_1.data[0] < options.minTrackingConfidence) return null;
  const raw = out.Identity.data, world = out.Identity_4.data, n = raw.length / 5;
  const points = [];
  for (let i = 0; i < n; i++) points.push({ x: raw[5 * i] / BODY_CROP, y: raw[5 * i + 1] / BODY_CROP, z: raw[5 * i + 2] / BODY_CROP, visibility: sigmoid(raw[5 * i + 3]) });
  refine(points, out.Identity_3.data, 64, 64, n);
  const cos = Math.cos(r.rotation), sin = Math.sin(r.rotation);
  const lm = new Float32Array(33 * 4), wl = new Float32Array(33 * 4);
  for (let i = 0; i < 33; i++) {
    const p = points[i], [x, y] = project(r, p.x, p.y);
    lm.set([x, y, p.z * r.w, p.visibility], 4 * i);
    wl.set([cos * world[3 * i] - sin * world[3 * i + 1], sin * world[3 * i] + cos * world[3 * i + 1], world[3 * i + 2], p.visibility], 4 * i);
  }
  // (points 33 and 34: the hips' middle and how far the body reaches)
  const [[cx, cy], [sx, sy]] = smoothed([project(r, points[33].x, points[33].y), project(r, points[34].x, points[34].y)], time, img.W, img.H);
  return { landmarks: lm, world: wl, next: alignedSquare(cx, cy, sx, sy, img.W, img.H) };
}

async function poseFrame(m, img, time) {
  let r = options.staticImageMode ? null : followedBody;
  if (!r) {
    const [d] = await detect(m.detector, BODIES, img); // (the surest)
    if (d) r = alignedSquare(d.kp[0], d.kp[1], d.kp[2], d.kp[3], img.W, img.H);
  }
  const b = r && (await body(m.landmarks, img, r, time));
  followedBody = b ? b.next : null;
  if (!b) bodyFilters = null; // (lost: the next body found starts afresh)
  return { pose: b ? { landmarks: b.landmarks, world: b.world } : null };
}

async function frame(bitmap, time) {
  const m = await models();
  const img = pixels(bitmap, options.selfieMode);
  return kind === "pose" ? poseFrame(m, img, time) : handsFrame(m, img);
}

async function handle(msg) {
  if (msg.kind) kind = msg.kind === "pose" ? "pose" : "hands";
  if (msg.type === "options") {
    options = { ...options, ...msg.options };
    return {};
  }
  // (as the second worker: a hand landmark model, then its outputs for one hand's picture)
  if (msg.type === "helper-load") {
    await runtime();
    helperSession = await ort.InferenceSession.create(msg.model, HOW);
    return {};
  }
  if (msg.type === "helper-run") {
    const out = await helperSession.run({ input: new ort.Tensor("float32", msg.input, [1, 3, HAND_CROP, HAND_CROP]) });
    return { out: Object.fromEntries(Object.entries(out).map(([k, t]) => [k, { data: t.data }])) };
  }
  if (msg.type === "load") {
    await models();
    return {};
  }
  if (msg.type === "reset") {
    followed = [];
    sinceLook = 0;
    followedBody = null;
    bodyFilters = null;
    return {};
  }
  if (msg.type === "frame") {
    try {
      return await frame(msg.bitmap, (msg.time || performance.now()) / 1000);
    } finally {
      msg.bitmap.close();
    }
  }
  throw new Error(`unknown message ${msg.type}`);
}

// One message at a time, in order (a reset or new options between frames lands between them).
let queue = Promise.resolve();
self.onmessage = (e) => {
  const msg = e.data || {};
  queue = queue.then(async () => {
    try {
      self.postMessage({ id: msg.id, ok: true, ...(await handle(msg)) });
    } catch (err) {
      self.postMessage({ id: msg.id, ok: false, error: String((err && err.message) || err) });
    }
  });
};
