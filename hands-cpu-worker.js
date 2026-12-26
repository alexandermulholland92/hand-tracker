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
 * It's also where a Kinect tile finds bodies and faces without WebGL (kind "bodies", for body-tracker.js):
 * what body-finder-worker.js gives elsewhere (MediaPipe's pose and face landmarkers, whose tasks take their
 * pictures only through WebGL too), from the same models in their .task bundles, in their steps: up to six
 * people's bodies, and their faces with each one's direction (MediaPipe's face geometry) and its 52
 * expression scores.
 *
 * Messages in: { id, type: "options", kind: "hands" | "pose", options } (Hands' or Pose's setOptions),
 * { id, type: "load", kind } (ready the models the options name), { id, type: "reset" } (forget what's
 * being followed), { id, type: "frame", bitmap, time } (an ImageBitmap, given over; its time, as MediaPipe's
 * send takes it: milliseconds; for bodies, also people: how many, poses: false for none, faces: how many).
 * Out: { id, ok, hands: [{ landmarks, world (each Float32Array(63): x, y, z per point, as MediaPipe gives
 * them), label ("Left"/"Right", as MediaPipe says it), index, score }] } for hands, { id, ok, pose: null |
 * { landmarks, world (each Float32Array(132): x, y, z, visibility per point) } } for a body, body-finder-worker.js's
 * { id, ok, poses, faces, shapeNames } for bodies, or { id, ok: false, error }.
 */

/* global ort, TfliteOnnx */
self.ORT_MB = 128; // (wasm-memory.js: MediaPipe's full hand models take 55, and a body's come on top)
importScripts("wasm-memory.js", "node_modules/onnxruntime-web/dist/ort.wasm.min.js", "tflite-onnx.js");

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
        const dir = options.base || POSE; // (where Hand Tracker's Android app keeps it once downloaded: app-parts.js)
        return { detector: await session(packedModel(dir, "pose", "pose_detection.tflite")), landmarks: await session(bytesOf(`${dir}pose_landmark_${name}.tflite`)) };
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

// MediaPipe's weighted non-max suppression: the surest find, and those overlapping it (more than limit) averaged in
// by score.
function weighted(found, limit = NMS_OVERLAP) {
  let rest = found.sort((a, b) => b.score - a.score);
  const out = [];
  while (rest.length) {
    const top = rest[0], near = [], far = [];
    for (const d of rest) (overlap(d, top) > limit ? near : far).push(d);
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

// What a detector finds in the picture (MediaPipe's palm_detection, pose_detection and face_detection graphs):
// the picture fitted into its square (black bars), its boxes and points read against the anchors, merged,
// surest first, and back to fractions of the picture.
async function detect(session, spec, img, min = options.minDetectionConfidence) {
  const S = spec.size, { W, H } = img;
  const scale = S / Math.max(W, H), ox = (S - W * scale) / 2, oy = (S - H * scale) / 2;
  const out = await session.run({ input: sample(img, S, [-ox / scale, 1 / scale, 0, -oy / scale, 0, 1 / scale], false, spec.lo, spec.hi) });
  const boxes = out[spec.boxes || "Identity"].data, scores = out[spec.scores || "Identity_1"].data, each = 4 + 2 * spec.points;
  const a = spec.anchors || (spec.anchors = anchors(S, spec.strides));
  const found = [];
  for (let i = 0; i < scores.length; i++) {
    const score = sigmoid(Math.max(-100, Math.min(100, scores[i])));
    if (score < min) continue;
    const b = i * each, ax = a[2 * i], ay = a[2 * i + 1];
    const cx = boxes[b] / S + ax, cy = boxes[b + 1] / S + ay, w = boxes[b + 2] / S, h = boxes[b + 3] / S;
    const kp = [];
    for (let k = 0; k < spec.points; k++) kp.push(boxes[b + 4 + 2 * k] / S + ax, boxes[b + 5 + 2 * k] / S + ay);
    found.push({ score, x: cx - w / 2, y: cy - h / 2, w, h, kp });
  }
  const px = ox / S, py = oy / S, sx = 1 - 2 * px, sy = 1 - 2 * py;
  return weighted(found, spec.overlap).map((d) => ({
    x: (d.x - px) / sx, y: (d.y - py) / sy, w: d.w / sx, h: d.h / sy,
    kp: d.kp.map((v, k) => (k % 2 ? (v - py) / sy : (v - px) / sx)),
  }));
}

// MediaPipe's RectTransformationCalculator: moved shiftY of its height along itself, made square on its
// longer side (unless square is false) and grown scale times (fractions of a W x H picture).
function transform(r, W, H, scale, shiftY, square = true) {
  let { xc, yc } = r;
  xc += (-H * r.h * shiftY * Math.sin(r.rotation)) / W;
  yc += r.h * shiftY * Math.cos(r.rotation);
  const long = Math.max(r.w * W, r.h * H);
  if (!square) return { xc, yc, w: r.w * scale, h: r.h * scale, rotation: r.rotation };
  return { xc, yc, w: (long / W) * scale, h: (long / H) * scale, rotation: r.rotation };
}

// The turn that points (x0, y0) -> (x1, y1) (pixels) at target (radians: 0 to the right, π/2 straight up).
const turn = (x0, y0, x1, y1, target) => normalizeRadians(target - Math.atan2(-(y1 - y0), x1 - x0));
const upright = (x0, y0, x1, y1) => turn(x0, y0, x1, y1, Math.PI / 2);

// A square (r) cut out upright, size x size, 0-1, the frame's edges carried on past its sides (a rectangle that
// isn't square is stretched to fill it, as MediaPipe's ImageToTensorCalculator does).
function crop(img, r, size) {
  const sx = r.w * img.W, sy = r.h * img.H, cx = r.xc * img.W, cy = r.yc * img.H, cos = Math.cos(r.rotation), sin = Math.sin(r.rotation), u = sx / size, v = sy / size;
  return sample(img, size, [cx - (cos * sx - sin * sy) / 2, cos * u, -sin * v, cy - (sin * sx + cos * sy) / 2, sin * u, cos * v], true, 0, 1);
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
// Squares, one where they overlap: a later one takes an earlier one's place (MediaPipe's
// AssociationNormRectCalculator). Hands give the palms' first, so the followed hands' win; bodies and faces the
// followed ones first, so new finds win (as MediaPipe's pose and face landmarkers do).
function associate(first, then) {
  let list = [];
  for (const r of [...first, ...then]) {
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
// (filters: that body's, filled the first time)
function smoothed(filters, points, time, W, H) {
  const px = points.map(([x, y]) => [x * W, y * H]);
  const scale = (Math.abs(px[1][0] - px[0][0]) + Math.abs(px[1][1] - px[0][1])) / 2;
  if (!(scale > 1e-6)) return points;
  if (!filters.length) for (const _ of px) filters.push([new OneEuro(0.01, 10, 1), new OneEuro(0.01, 10, 1)]);
  return px.map(([x, y], i) => [filters[i][0].apply(time, 1 / scale, x) / W, filters[i][1].apply(time, 1 / scale, y) / H]);
}

// A body's landmarks in its square, turned back into the picture, and its two alignment points (where its next
// square comes from); null where the model says no body's there (sure: the least it must be).
async function poseIn(session, img, r, sure) {
  const out = await session.run({ input: crop(img, r, BODY_CROP) });
  if (out.Identity_1.data[0] < sure) return null;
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
  return { landmarks: lm, world: wl, aux: [project(r, points[33].x, points[33].y), project(r, points[34].x, points[34].y)] };
}

// A body's landmarks in its square, and the square it's followed in next.
async function body(session, img, r, time) {
  const b = await poseIn(session, img, r, options.minTrackingConfidence);
  if (!b) return null;
  const [[cx, cy], [sx, sy]] = smoothed(bodyFilters || (bodyFilters = []), b.aux, time, img.W, img.H);
  return { landmarks: b.landmarks, world: b.world, next: alignedSquare(cx, cy, sx, sy, img.W, img.H) };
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

// ---------- bodies and faces (MediaPipe's pose and face landmarkers: a Kinect tile's, body-tracker.js) ----------
// As body-finder-worker.js runs them (video mode, MediaPipe's own confidences, 0.5 each), in their graphs' steps:
// every body and face followed from where its landmarks put it on the last picture, and looked for while fewer
// are followed than are wanted (a find then taking the place of what was followed where they overlap); where only
// one is wanted, its points smoothed from picture to picture.

const TASKS = { pose: "models/pose_landmarker_lite.task", face: "models/face_landmarker.task" };
let tasksAt = TASKS; // (load's at: where they are, when they aren't in the app: body-tracker.js)
// (the landmarkers' detectors merge finds overlapping more than half: their own default, which the web's
// landmarkers keep)
const TASK_BODIES = { ...BODIES, overlap: 0.5 };
const FACES = { size: 128, strides: [8, 16, 16, 16], points: 6, lo: -1, hi: 1, boxes: "regressors", scores: "classificators", overlap: 0.5 };
const FACE_CROP = 256; // face landmarks' square picture
const SURE = 0.5; // (detection, presence and tracking: MediaPipe's defaults, which body-finder-worker.js keeps)
// The face's points the expression model takes (MediaPipe's FaceBlendshapesGraph's, from its own build).
const SHAPE_POINTS = [0, 1, 4, 5, 6, 7, 8, 10, 13, 14, 17, 21, 33, 37, 39, 40, 46, 52, 53, 54, 55, 58, 61, 63, 65, 66, 67, 70, 78, 80,
  81, 82, 84, 87, 88, 91, 93, 95, 103, 105, 107, 109, 127, 132, 133, 136, 144, 145, 146, 148, 149, 150, 152, 153, 154, 155, 157, 158,
  159, 160, 161, 162, 163, 168, 172, 173, 176, 178, 181, 185, 191, 195, 197, 234, 246, 249, 251, 263, 267, 269, 270, 276, 282, 283,
  284, 285, 288, 291, 293, 295, 296, 297, 300, 308, 310, 311, 312, 314, 317, 318, 321, 323, 324, 332, 334, 336, 338, 356, 361, 362,
  365, 373, 374, 375, 377, 378, 379, 380, 381, 382, 384, 385, 386, 387, 388, 389, 390, 397, 398, 400, 402, 405, 409, 415, 454, 466,
  468, 469, 470, 471, 472, 473, 474, 475, 476, 477];
// Its 52 scores' names, in its order (as MediaPipe names them).
const SHAPE_NAMES = ["_neutral", "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff",
  "cheekSquintLeft", "cheekSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft",
  "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight",
  "eyeWideLeft", "eyeWideRight", "jawForward", "jawLeft", "jawOpen", "jawRight", "mouthClose", "mouthDimpleLeft", "mouthDimpleRight",
  "mouthFrownLeft", "mouthFrownRight", "mouthFunnel", "mouthLeft", "mouthLowerDownLeft", "mouthLowerDownRight", "mouthPressLeft",
  "mouthPressRight", "mouthPucker", "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
  "mouthSmileLeft", "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight",
  "noseSneerLeft", "noseSneerRight"];
let followedBodies = []; // each body's square, from the last picture
let followedFaces = []; // each face's square, from the last picture
let oneBody = null; // where one body's wanted: its points' filters, while it's followed
let oneFace = null; // (the same for one face)
let wanted = { people: 0, faces: 0 }; // (how many the last picture wanted: a change starts afresh, as setOptions does there)
let lastMs = 0;

// A .task bundle's files (a zip, its files stored as they are): { name: bytes }.
function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = {};
  let end = bytes.length - 22;
  while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("a model bundle isn't a zip");
  let p = dv.getUint32(end + 16, true);
  for (let k = dv.getUint16(end + 10, true); k > 0; k--) {
    const size = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), at = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nl));
    if (dv.getUint16(p + 10, true) !== 0) throw new Error(`${name} is compressed in its bundle`);
    const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
    out[name] = bytes.subarray(start, start + size);
    p += 46 + nl + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return out;
}

// The bodies' models (which: "poses"), or the faces' (with the face geometry's canonical face).
function bodyModels(which) {
  const key = `bodies ${which}`;
  if (!sessions[key]) {
    sessions[key] = (async () => {
      await runtime();
      const files = unzip(await bytesOf(which === "poses" ? tasksAt.pose : tasksAt.face));
      const file = (name) => {
        if (!files[name]) throw new Error(`MediaPipe's ${which === "poses" ? "pose" : "face"} landmarker has no ${name}`);
        return files[name];
      };
      const session = (name) => ort.InferenceSession.create(TfliteOnnx.convert(file(name)).model, HOW);
      if (which === "poses") return { detector: await session("pose_detector.tflite"), landmarks: await session("pose_landmarks_detector.tflite") };
      return {
        detector: await session("face_detector.tflite"),
        landmarks: await session("face_landmarks_detector.tflite"),
        shapes: await session("face_blendshapes.tflite"),
        geometry: geometryOf(file("geometry_pipeline_metadata_landmarks.binarypb")),
      };
    })().catch((err) => {
      delete sessions[key];
      throw err;
    });
  }
  return sessions[key];
}

const round = (v, k = 1e4) => Math.round(v * k) / k;
const deg = (r) => Math.round(((r * 180) / Math.PI) * 10) / 10;

// Points (x, y, z each, n of them, in place) through their filters (filled the first time), as MediaPipe's
// LandmarksSmoothingCalculator does: in the units given, each change measured against the object's size (its
// points' own reach across and down where size isn't given); left as they are where it has no size.
function smoothPoints(filters, p, n, time, size, minCutoff, beta) {
  if (!filters.length) for (let i = 0; i < 3 * n; i++) filters.push(new OneEuro(minCutoff, beta, 1));
  if (!size) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, p[3 * i]);
      x1 = Math.max(x1, p[3 * i]);
      y0 = Math.min(y0, p[3 * i + 1]);
      y1 = Math.max(y1, p[3 * i + 1]);
    }
    size = (x1 - x0 + (y1 - y0)) / 2;
  }
  if (!(size >= 1e-6)) return;
  for (let i = 0; i < 3 * n; i++) p[i] = filters[i].apply(time, 1 / size, p[i]);
}

// A low-pass filter for each point's visibility (MediaPipe's VisibilitySmoothingCalculator, alpha 0.1).
function smoothVisibility(kept, vis) {
  vis.forEach((v, i) => (vis[i] = kept.length > i ? (kept[i] = 0.1 * v + 0.9 * kept[i]) : (kept[i] = v)));
}

// One body's landmarks smoothed (MediaPipe's pose landmarker, one pose in video: its picture points in pixels
// against its next square's size, its world points against their own).
function smoothBody(s, pose, r, time, W, H) {
  const p = new Float64Array(99), w = new Float64Array(99), vis = [];
  for (let i = 0; i < 33; i++) {
    p.set([pose.landmarks[4 * i] * W, pose.landmarks[4 * i + 1] * H, pose.landmarks[4 * i + 2] * W], 3 * i);
    w.set([pose.world[4 * i], pose.world[4 * i + 1], pose.world[4 * i + 2]], 3 * i);
    vis.push(pose.landmarks[4 * i + 3]);
  }
  smoothVisibility(s.vis, vis);
  smoothPoints(s.points, p, 33, time, (r.w * W + r.h * H) / 2, 0.05, 80);
  smoothPoints(s.world, w, 33, time, 0, 0.1, 40);
  for (let i = 0; i < 33; i++) {
    pose.landmarks.set([p[3 * i] / W, p[3 * i + 1] / H, p[3 * i + 2] / W, vis[i]], 4 * i);
    pose.world.set([w[3 * i], w[3 * i + 1], w[3 * i + 2]], 4 * i);
  }
}

// The people's bodies (at most n): each one's square from the last picture, and the pose detector's where fewer
// than n were followed.
async function bodiesIn(m, img, time, n) {
  const { W, H } = img;
  let squares = followedBodies;
  if (squares.length < n) squares = associate(squares, (await detect(m.detector, TASK_BODIES, img, SURE)).slice(0, n).map((d) => alignedSquare(d.kp[0], d.kp[1], d.kp[2], d.kp[3], W, H)));
  const out = [], next = [];
  for (const r of squares.slice(0, n)) {
    const pose = await poseIn(m.landmarks, img, r, SURE);
    if (!pose) continue;
    const [[cx, cy], [sx, sy]] = pose.aux;
    next.push(alignedSquare(cx, cy, sx, sy, W, H));
    out.push(pose);
  }
  followedBodies = next;
  if (n === 1 && out.length) smoothBody(oneBody || (oneBody = { vis: [], points: [], world: [] }), out[0], next[0], time, W, H);
  else oneBody = null;
  return out.map((pose) => ({
    landmarks: Array.from({ length: 33 }, (_, i) => [round(pose.landmarks[4 * i]), round(pose.landmarks[4 * i + 1]), round(pose.landmarks[4 * i + 2]), round(pose.landmarks[4 * i + 3], 100)]),
    world: Array.from({ length: 33 }, (_, i) => [round(pose.world[4 * i]), round(pose.world[4 * i + 1]), round(pose.world[4 * i + 2])]),
  }));
}

// Where a face the face detector finds is looked at: its box turned so its eyes are level, grown half again
// (MediaPipe's face detector graph's DetectionsToRects and RectTransformation: not made square).
function faceSquare(d, W, H) {
  const rotation = turn(d.kp[0] * W, d.kp[1] * H, d.kp[2] * W, d.kp[3] * H, 0);
  return transform({ xc: d.x + d.w / 2, yc: d.y + d.h / 2, w: d.w, h: d.h, rotation }, W, H, 1.5, 0, false);
}

// The square a face is followed in on the next picture: round its landmarks, level with its eyes' outer corners
// (33 and 263), grown half again.
function faceSquareFrom(lm, W, H) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < lm.length; i += 3) {
    x0 = Math.min(x0, lm[i]);
    x1 = Math.max(x1, lm[i]);
    y0 = Math.min(y0, lm[i + 1]);
    y1 = Math.max(y1, lm[i + 1]);
  }
  const rotation = turn(lm[99] * W, lm[100] * H, lm[789] * W, lm[790] * H, 0);
  return transform({ xc: (x0 + x1) / 2, yc: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, rotation }, W, H, 1.5, 0);
}

// A face's 478 landmarks in its square (x, y, z each), turned back into the picture; null where the model says no
// face is there.
async function faceIn(session, img, r) {
  const out = await session.run({ input: crop(img, r, FACE_CROP) });
  if (sigmoid(out.Identity_1.data[0]) < SURE) return null;
  const raw = out.Identity.data, lm = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 3) {
    const [x, y] = project(r, raw[i] / FACE_CROP, raw[i + 1] / FACE_CROP);
    lm[i] = x;
    lm[i + 1] = y;
    lm[i + 2] = (raw[i + 2] / FACE_CROP) * r.w;
  }
  return lm;
}

// A face's expression scores, from its points in the picture (pixels).
async function shapesOf(session, lm, W, H) {
  const points = new Float32Array(SHAPE_POINTS.length * 2);
  SHAPE_POINTS.forEach((i, k) => {
    points[2 * k] = lm[3 * i] * W;
    points[2 * k + 1] = lm[3 * i + 1] * H;
  });
  const out = await session.run({ input: new ort.Tensor("float32", points, [1, SHAPE_POINTS.length, 2]) });
  return Array.from(Object.values(out)[0].data);
}

// ---------- a face's direction (MediaPipe's face geometry, as its face landmarker works it out) ----------

// A protocol buffer's fields: { field, wire, value } (a number, or a length-delimited one's bytes).
function protobuf(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [];
  let p = 0;
  const varint = () => {
    let v = 0, scale = 1;
    for (;;) {
      const b = bytes[p++];
      v += (b & 127) * scale;
      scale *= 128;
      if (b < 128) return v;
    }
  };
  while (p < bytes.length) {
    const key = varint(), field = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) out.push({ field, wire, value: varint() });
    else if (wire === 1) out.push({ field, wire, value: dv.getFloat64((p += 8) - 8, true) });
    else if (wire === 2) {
      const n = varint();
      out.push({ field, wire, value: bytes.subarray(p, (p += n)) });
    } else if (wire === 5) out.push({ field, wire, value: dv.getFloat32((p += 4) - 4, true) });
    else throw new Error("the face geometry's data isn't as expected");
  }
  return out;
}

// The canonical face (its 468 points, centimetres) and how much each weighs in, from the bundle's
// GeometryPipelineMetadata (canonical_mesh: its vertices x, y, z, u, v; procrustes_landmark_basis: landmark, weight).
function geometryOf(bytes) {
  let mesh = null;
  const basis = [], vertices = [];
  for (const f of protobuf(bytes)) {
    if (f.field === 1 && f.wire === 2) mesh = f.value;
    else if (f.field === 2 && f.wire === 2) {
      const ref = { id: 0, weight: 0 };
      for (const g of protobuf(f.value)) g.field === 1 ? (ref.id = g.value) : g.field === 2 && (ref.weight = g.value);
      basis.push(ref);
    }
  }
  for (const f of protobuf(mesh || new Uint8Array(0))) {
    if (f.field !== 3) continue;
    if (f.wire === 5) vertices.push(f.value);
    else if (f.wire === 2) {
      const copy = f.value.slice();
      vertices.push(...new Float32Array(copy.buffer, 0, copy.length >> 2));
    }
  }
  const n = vertices.length / 5;
  if (!(n > 0) || !basis.length) throw new Error("the face geometry's data isn't as expected");
  const canonical = new Float64Array(3 * n), weights = new Float64Array(n);
  for (let i = 0; i < n; i++) canonical.set(vertices.slice(5 * i, 5 * i + 3), 3 * i);
  for (const { id, weight } of basis) if (id < n) weights[id] = weight;
  return { n, canonical, weights };
}

// A symmetric 4 x 4 matrix's eigenvector of its largest eigenvalue (Jacobi's rotations).
function topEigenvector(N) {
  const A = N.map((row) => row.slice()), V = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  for (let sweep = 0; sweep < 64; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += A[p][q] * A[p][q];
    if (off < 1e-24) break;
    for (let p = 0; p < 4; p++) {
      for (let q = p + 1; q < 4; q++) {
        if (A[p][q] === 0) continue;
        const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = (theta < 0 ? -1 : 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), sn = t * c;
        for (let k = 0; k < 4; k++) {
          const a = A[k][p], b = A[k][q];
          A[k][p] = c * a - sn * b;
          A[k][q] = sn * a + c * b;
        }
        for (let k = 0; k < 4; k++) {
          const a = A[p][k], b = A[q][k];
          A[p][k] = c * a - sn * b;
          A[q][k] = sn * a + c * b;
        }
        for (let k = 0; k < 4; k++) {
          const a = V[k][p], b = V[k][q];
          V[k][p] = c * a - sn * b;
          V[k][q] = sn * a + c * b;
        }
      }
    }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (A[i][i] > A[best][best]) best = i;
  return [V[0][best], V[1][best], V[2][best], V[3][best]];
}

// The scaled turn and move that best put the points a onto b (n each, x, y, z), each weighed by w: MediaPipe's
// weighted orthogonal Procrustes (no mirroring), its turn found as Horn's quaternion (the same one). A 4 x 4
// matrix, column by column.
function procrustes(a, b, w, n) {
  let total = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    total += w[i];
    cx += w[i] * a[3 * i];
    cy += w[i] * a[3 * i + 1];
    cz += w[i] * a[3 * i + 2];
  }
  cx /= total;
  cy /= total;
  cz /= total;
  let sxx = 0, sxy = 0, sxz = 0, syx = 0, syy = 0, syz = 0, szx = 0, szy = 0, szz = 0;
  for (let i = 0; i < n; i++) {
    if (!w[i]) continue;
    const ax = w[i] * (a[3 * i] - cx), ay = w[i] * (a[3 * i + 1] - cy), az = w[i] * (a[3 * i + 2] - cz), bx = b[3 * i], by = b[3 * i + 1], bz = b[3 * i + 2];
    sxx += ax * bx;
    sxy += ax * by;
    sxz += ax * bz;
    syx += ay * bx;
    syy += ay * by;
    syz += ay * bz;
    szx += az * bx;
    szy += az * by;
    szz += az * bz;
  }
  const [q0, qx, qy, qz] = topEigenvector([
    [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
    [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
    [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
    [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
  ]);
  const R = [
    [q0 * q0 + qx * qx - qy * qy - qz * qz, 2 * (qx * qy - q0 * qz), 2 * (qx * qz + q0 * qy)],
    [2 * (qy * qx + q0 * qz), q0 * q0 - qx * qx + qy * qy - qz * qz, 2 * (qy * qz - q0 * qx)],
    [2 * (qz * qx - q0 * qy), 2 * (qz * qy + q0 * qx), q0 * q0 - qx * qx - qy * qy + qz * qz],
  ];
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    if (!w[i]) continue;
    const ax = a[3 * i] - cx, ay = a[3 * i + 1] - cy, az = a[3 * i + 2] - cz;
    num += w[i] * ((R[0][0] * ax + R[0][1] * ay + R[0][2] * az) * b[3 * i] + (R[1][0] * ax + R[1][1] * ay + R[1][2] * az) * b[3 * i + 1] + (R[2][0] * ax + R[2][1] * ay + R[2][2] * az) * b[3 * i + 2]);
    den += w[i] * (ax * a[3 * i] + ay * a[3 * i + 1] + az * a[3 * i + 2]);
  }
  const scale = num / den;
  const t = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (!w[i]) continue;
    for (let r = 0; r < 3; r++) t[r] += w[i] * (b[3 * i + r] - scale * (R[r][0] * a[3 * i] + R[r][1] * a[3 * i + 1] + R[r][2] * a[3 * i + 2]));
  }
  const m = new Float64Array(16);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = scale * R[r][c];
  for (let r = 0; r < 3; r++) m[12 + r] = t[r] / total;
  m[15] = 1;
  return m;
}

// The face's turn and place, as MediaPipe's face landmarker gives them (its facial transformation matrix): its
// landmarks taken from the picture into metric space (a camera seeing 63° up and down), their depth scaled in
// two goes, and the canonical face fitted to them.
function poseMatrix(g, lm, W, H) {
  const n = g.n, NEAR = 1, high = 2 * NEAR * Math.tan((0.5 * 63 * Math.PI) / 180), wide = (W * high) / H;
  const screen = new Float64Array(3 * n);
  let depth = 0;
  for (let i = 0; i < n; i++) {
    screen[3 * i] = lm[3 * i] * wide - wide / 2;
    screen[3 * i + 1] = (1 - lm[3 * i + 1]) * high - high / 2;
    depth += screen[3 * i + 2] = lm[3 * i + 2] * wide;
  }
  depth /= n;
  const metric = (scale) => {
    const out = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) {
      const z = (screen[3 * i + 2] - depth + NEAR) / scale;
      out[3 * i] = (screen[3 * i] * z) / NEAR;
      out[3 * i + 1] = (screen[3 * i + 1] * z) / NEAR;
      out[3 * i + 2] = -z;
    }
    return out;
  };
  const scaleOf = (m) => Math.hypot(m[0], m[1], m[2]);
  const flat = screen.slice();
  for (let i = 0; i < n; i++) flat[3 * i + 2] *= -1;
  const first = scaleOf(procrustes(g.canonical, flat, g.weights, n));
  const second = scaleOf(procrustes(g.canonical, metric(first), g.weights, n));
  return procrustes(g.canonical, metric(first * second), g.weights, n);
}

// The faces (at most n): each one's square from the last picture, and the face detector's where fewer than n were
// followed; as body-finder-worker.js gives them (its box, five points, direction and expression scores).
async function facesIn(m, img, n, time, mesh) {
  const { W, H } = img;
  let squares = followedFaces;
  if (squares.length < n) squares = associate(squares, (await detect(m.detector, FACES, img, SURE)).slice(0, n).map((d) => faceSquare(d, W, H)));
  const found = [], next = [];
  for (const r of squares.slice(0, n)) {
    const lm = await faceIn(m.landmarks, img, r);
    if (!lm) continue;
    found.push(lm);
    next.push(faceSquareFrom(lm, W, H));
  }
  followedFaces = next;
  // (one face: its points smoothed in pixels before its direction and expression are worked out, as there)
  if (n === 1 && found.length) {
    const lm = found[0], p = new Float64Array(lm.length), k = lm.length / 3;
    for (let i = 0; i < k; i++) p.set([lm[3 * i] * W, lm[3 * i + 1] * H, lm[3 * i + 2] * W], 3 * i);
    smoothPoints(oneFace || (oneFace = []), p, k, time, 0, 0.05, 80);
    for (let i = 0; i < k; i++) lm.set([p[3 * i] / W, p[3 * i + 1] / H, p[3 * i + 2] / W], 3 * i);
  } else oneFace = null;
  const out = [];
  for (const lm of found) {
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    for (let i = 0; i < lm.length; i += 3) {
      x0 = Math.min(x0, lm[i]);
      y0 = Math.min(y0, lm[i + 1]);
      x1 = Math.max(x1, lm[i]);
      y1 = Math.max(y1, lm[i + 1]);
    }
    const pt = (i) => [round(lm[3 * i]), round(lm[3 * i + 1])];
    const mat = poseMatrix(m.geometry, lm, W, H), R = (r, c) => mat[c * 4 + r];
    out.push({
      box: [round(x0), round(y0), round(x1), round(y1)],
      points: { rightEye: pt(468), leftEye: pt(473), nose: pt(1), mouthRight: pt(61), mouthLeft: pt(291) },
      rotation: [deg(Math.atan2(R(0, 2), R(2, 2))), deg(Math.asin(Math.max(-1, Math.min(1, -R(1, 2))))), deg(Math.atan2(R(1, 0), R(1, 1)))],
      shapes: (await shapesOf(m.shapes, lm, W, H)).map((v) => round(v, 1000)),
      ...(mesh ? { mesh: lm.slice(0, 468 * 3) } : {}), // (every point, as body-finder-worker.js gives them to Sign Reader)
    });
  }
  return out;
}

async function bodiesFrame(img, time, { people, poses, faces, mesh }) {
  const n = Math.max(1, Math.min(6, Number(people) || 1)), nFaces = Math.max(0, Math.min(6, Number(faces) || 0));
  // (each picture later than the one before, by a millisecond at least, as body-finder-worker.js gives them)
  lastMs = Math.max(lastMs + 1, Math.round(time * 1000));
  time = lastMs / 1000;
  if (poses === false || n !== wanted.people) [followedBodies, oneBody] = [[], null];
  if (!nFaces || nFaces !== wanted.faces) [followedFaces, oneFace] = [[], null];
  wanted = { people: poses === false ? 0 : n, faces: nFaces };
  const out = { poses: [], faces: [], shapeNames: null };
  if (poses !== false) out.poses = await bodiesIn(await bodyModels("poses"), img, time, n);
  if (nFaces) {
    out.faces = await facesIn(await bodyModels("faces"), img, nFaces, time, mesh);
    if (out.faces.length) out.shapeNames = SHAPE_NAMES;
  }
  return out;
}

async function frame(bitmap, time, msg) {
  const img = pixels(bitmap, kind === "bodies" ? false : options.selfieMode);
  if (kind === "bodies") return bodiesFrame(img, time, msg);
  const m = await models();
  return kind === "pose" ? poseFrame(m, img, time) : handsFrame(m, img);
}

async function handle(msg) {
  if (msg.kind) kind = msg.kind === "pose" || msg.kind === "bodies" ? msg.kind : "hands";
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
    if (msg.at) tasksAt = msg.at;
    await (kind === "bodies" ? bodyModels("poses") : models());
    if (kind === "bodies" && msg.faces) await bodyModels("faces");
    return {};
  }
  if (msg.type === "reset") {
    followed = [];
    sinceLook = 0;
    followedBody = null;
    bodyFilters = null;
    followedBodies = [];
    followedFaces = [];
    oneBody = oneFace = null;
    wanted = { people: 0, faces: 0 };
    return {};
  }
  if (msg.type === "frame") {
    try {
      return await frame(msg.bitmap, (msg.time || performance.now()) / 1000, msg);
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
