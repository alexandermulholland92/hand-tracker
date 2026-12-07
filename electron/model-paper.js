// Bare paper round the object, for a 3D model built with COLMAP + OpenMVS (photogrammetry.js runs it between OpenMVS's
// dense points and its mesh; Cluster's builds run the same in Python, cluster/node/jobs_paper.py).
//
// OpenMVS finds no depth on plain white paper (nothing to match from one picture to the next), so round an object standing
// on the mat's middle square there are no points, nothing tells the mesh that the space above the paper is empty, and it
// closes over the object down to wherever points were: a blob, or a tent over the object as high as its top. Here the
// table's plane is fitted to the dense points; a grid of spots on it is looked at in every picture (OpenMVS's own cameras,
// from its depth maps); a spot that pictures taken well round from each other see as bare paper is added as a point seen by
// just those pictures, so their lines of sight, which pass beside the object, say that space is empty. As the marker mat's
// own builder (model-mat.js) tells paper: as bright as the paper and of its colour, seen so by this picture and 2 or more
// taken 25 degrees or more round from it (a shiny object mirrors the white from one side only); or as grey as a shadow, as
// dark as that from 3 or more pictures 30 degrees or more round (one 60) and seen otherwise from no more than half as many
// (a shadow lies on the same spot of the paper from every side; an object doesn't). Shadows only when what stands in the
// middle mostly isn't as grey as a shadow itself, and never where OpenMVS found the object standing (a grey object looks
// the same from every side too). And a picture never sees a spot that the object's own points stand in front of, whatever
// colour it shows there: a shiny object's side mirrors the white paper round it, and such a picture's line of sight to the
// paper behind would cut through the object (the user's IR camera board, 2026-12-06: its lens holder, a black block about
// 2 x 3 cm, was carved down to thin fins so).
//
// run(dense, densePly, outPly, { decode }) -> { what: "done" | "skip", ... }: writes outPly (densePly's points and the new
// ones) only when it found the plane and enough paper. decode(file) -> { width, height, data, bgra } (4 bytes a pixel).
"use strict";

const fs = require("fs");
const path = require("path");

const SIZES = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2, int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8 };
const MAX_VIEWS = 12; // (views given to each new point, spread round it: as many as OpenMVS's own points have, near enough)
const pause = () => new Promise((r) => setImmediate(r)); // (the app's other work goes on between pieces)

function readNum(b, type, o) {
  switch (type) {
    case "char": case "int8": return b.readInt8(o);
    case "uchar": case "uint8": return b.readUInt8(o);
    case "short": case "int16": return b.readInt16LE(o);
    case "ushort": case "uint16": return b.readUInt16LE(o);
    case "int": case "int32": return b.readInt32LE(o);
    case "uint": case "uint32": return b.readUInt32LE(o);
    case "float": case "float32": return b.readFloatLE(o);
    default: return b.readDoubleLE(o);
  }
}

function writeNum(b, type, o, v) {
  switch (type) {
    case "char": case "int8": return b.writeInt8(Math.max(-128, Math.min(127, Math.round(v))), o);
    case "uchar": case "uint8": return b.writeUInt8(Math.max(0, Math.min(255, Math.round(v))), o);
    case "short": case "int16": return b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), o);
    case "ushort": case "uint16": return b.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(v))), o);
    case "int": case "int32": return b.writeInt32LE(Math.round(v), o);
    case "uint": case "uint32": return b.writeUInt32LE(Math.max(0, Math.round(v)), o);
    case "float": case "float32": return b.writeFloatLE(v, o);
    default: return b.writeDoubleLE(v, o);
  }
}

// The pictures' COLMAP IDs in images.bin's order: OpenMVS's own numbering of them (InterfaceCOLMAP reads it so).
function colmapOrder(file) {
  const b = fs.readFileSync(file);
  const n = Number(b.readBigUInt64LE(0));
  const ids = [];
  let o = 8;
  for (let i = 0; i < n; i++) {
    ids.push(b.readUInt32LE(o));
    o = b.indexOf(0, o + 4 + 8 * 7 + 4) + 1;
    o += 8 + Number(b.readBigUInt64LE(o)) * 24;
  }
  return ids;
}

// Each picture's camera as OpenMVS used it (its depth map's header: K, R world to camera, centre C), by OpenMVS's own
// number for the picture.
function cameras(dense) {
  const order = new Map(colmapOrder(path.join(dense, "sparse", "images.bin")).map((id, i) => [id, i]));
  const cams = new Map();
  for (const name of fs.readdirSync(dense)) {
    if (!/^depth\d+\.dmap$/i.test(name)) continue; // (not the geometric pass's own, depth0001.geo.dmap)
    const b = Buffer.alloc(4096);
    const fd = fs.openSync(path.join(dense, name), "r");
    let got;
    try {
      got = fs.readSync(fd, b, 0, b.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (got < 64 || b.toString("latin1", 0, 2) !== "DR") continue;
    const w = b.readUInt32LE(4), h = b.readUInt32LE(8);
    let o = 28;
    const nl = b.readUInt16LE(o);
    const img = b.toString("utf8", o + 2, o + 2 + nl);
    o += 2 + nl;
    const nids = b.readUInt32LE(o), first = b.readUInt32LE(o + 4);
    o += 4 + 4 * nids;
    if (o + 168 > got) continue;
    const K = [], R = [], C = [];
    for (let i = 0; i < 9; i++) K.push(b.readDoubleLE(o + 8 * i));
    for (let i = 0; i < 9; i++) R.push(b.readDoubleLE(o + 72 + 8 * i));
    for (let i = 0; i < 3; i++) C.push(b.readDoubleLE(o + 144 + 8 * i));
    if (order.has(first)) cams.set(order.get(first), { img: path.normalize(path.join(dense, img)), K, R, C, w, h });
  }
  return cams;
}

// OpenMVS's dense points (binary PLY): where each is, and the pictures that saw it (its views).
async function readPly(file) {
  const data = await fs.promises.readFile(file);
  const mark = data.indexOf("end_header\n");
  if (mark < 0) throw new Error("not a PLY");
  const end = mark + "end_header\n".length;
  const head = data.toString("latin1", 0, end);
  if (!head.includes("binary_little_endian")) throw new Error("not a binary PLY");
  let n = 0, el = null, after = false;
  const props = [];
  for (const line of head.split("\n")) {
    const p = line.trim().split(/\s+/);
    if (p[0] === "element") {
      el = p[1];
      if (el === "vertex") n = Number(p[2]);
      else if (props.length && Number(p[2]) > 0) after = true;
    } else if (p[0] === "property" && el === "vertex") {
      props.push(p[1] === "list" ? { list: true, count: p[2], type: p[3], name: p[4] } : { list: false, type: p[1], name: p[2] });
    }
  }
  const fixed = props.filter((p) => !p.list), lists = props.filter((p) => p.list);
  if (after || props.slice(0, fixed.length).some((p) => p.list) || lists.some((p) => !/^u(int8|char)$/.test(p.count)) ||
      fixed.slice(0, 3).map((p) => p.name).join() !== "x,y,z" || !lists.some((p) => p.name === "view_indices") ||
      props.some((p) => !SIZES[p.type])) {
    throw new Error("not the dense points' usual layout");
  }
  let fs0 = 0;
  for (const p of fixed) {
    p.at = fs0;
    fs0 += SIZES[p.type];
  }
  const xyz = new Float64Array(n * 3);
  const lstart = Object.fromEntries(lists.map((p) => [p.name, new Float64Array(n)]));
  const lcount = Object.fromEntries(lists.map((p) => [p.name, new Uint8Array(n)]));
  let o = end;
  for (let i = 0; i < n; i++) { // (each point's lists have their own lengths: walked one by one)
    if (o + fs0 > data.length) throw new Error("the dense points' file is cut short");
    for (let k = 0; k < 3; k++) xyz[i * 3 + k] = readNum(data, fixed[k].type, o + fixed[k].at);
    o += fs0;
    for (const p of lists) {
      const cnt = data[o];
      lstart[p.name][i] = o + 1;
      lcount[p.name][i] = cnt;
      o += 1 + cnt * SIZES[p.type];
    }
    if (i % 100000 === 99999) await pause();
  }
  if (o > data.length) throw new Error("the dense points' file is cut short");
  const listOf = (name, i) => {
    const p = lists.find((q) => q.name === name);
    if (!p) return [];
    const out = [];
    for (let k = 0; k < lcount[name][i]; k++) out.push(readNum(data, p.type, lstart[name][i] + k * SIZES[p.type]));
    return out;
  };
  return { head, fixed, lists, xyz, data, end, stop: o, n, listOf };
}

// 3 x 3 helpers (row-major arrays)
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];

function solve3(A, b) { // (Cramer's rule)
  const d = (m) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const D = d(A);
  if (!Number.isFinite(D) || Math.abs(D) < 1e-300) return null;
  return [0, 1, 2].map((c) => d(A.map((v, i) => (i % 3 === c ? b[(i / 3) | 0] : v))) / D);
}

// The eigenvector of a symmetric 3 x 3 matrix with the smallest eigenvalue (Jacobi rotations).
function smallestEigenvector(S) {
  const a = [[S[0], S[1], S[2]], [S[3], S[4], S[5]], [S[6], S[7], S[8]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
    if (off < 1e-30) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const i = [0, 1, 2].reduce((m, k) => (a[k][k] < a[m][m] ? k : m), 0);
  const e = [v[0][i], v[1][i], v[2][i]];
  return scale(e, 1 / norm(e));
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const median = (arr) => {
  const s = Float64Array.from(arr).sort();
  if (!s.length) return NaN;
  const m = (s.length - 1) / 2;
  return (s[Math.floor(m)] + s[Math.ceil(m)]) / 2;
};

const percentile = (arr, q) => { // (between the two nearest, as NumPy's)
  const s = Float64Array.from(arr).sort();
  if (!s.length) return NaN;
  const at = ((s.length - 1) * q) / 100, lo = Math.floor(at);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (at - lo);
};

// The table's plane under the object: RANSAC on the dense points near the spot the pictures look at.
async function planeFit(P, n, cams) {
  const Cs = [...cams.values()].map((c) => c.C), zs = [...cams.values()].map((c) => c.R.slice(6, 9));
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], b = [0, 0, 0];
  for (let k = 0; k < Cs.length; k++) { // (the spot closest to every camera's line of sight)
    const z = zs[k], c = Cs[k];
    const M = [1 - z[0] * z[0], -z[0] * z[1], -z[0] * z[2], -z[1] * z[0], 1 - z[1] * z[1], -z[1] * z[2], -z[2] * z[0], -z[2] * z[1], 1 - z[2] * z[2]];
    for (let i = 0; i < 9; i++) A[i] += M[i];
    for (let i = 0; i < 3; i++) b[i] += M[i * 3] * c[0] + M[i * 3 + 1] * c[1] + M[i * 3 + 2] * c[2];
  }
  const centre = solve3(A, b);
  if (!centre) return null;
  const D = median(Cs.map((c) => norm(sub(c, centre))));
  const near = [];
  for (let i = 0; i < n; i++) {
    const p = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    if (norm(sub(p, centre)) < 0.6 * D) near.push(p);
  }
  if (near.length < 100) return null;
  const rnd = mulberry32(1), tol = 0.004 * D;
  let best = null, bestN = -1;
  for (let it = 0; it < 400; it++) {
    const s = [0, 1, 2].map(() => near[Math.floor(rnd() * near.length)]);
    let nv = cross(sub(s[1], s[0]), sub(s[2], s[0]));
    const l = norm(nv);
    if (l < 1e-12) continue;
    nv = scale(nv, 1 / l);
    const d0 = dot(nv, s[0]);
    let k = 0;
    for (const p of near) if (Math.abs(dot(nv, p) - d0) < tol) k++;
    if (k > bestN) {
      best = { n: nv, d0 };
      bestN = k;
    }
    if (it % 25 === 24) await pause();
  }
  if (!best) return null;
  const inl = near.filter((p) => Math.abs(dot(best.n, p) - best.d0) < tol);
  const c0 = [0, 1, 2].map((k) => inl.reduce((s, p) => s + p[k], 0) / inl.length);
  const S = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of inl) {
    const d = sub(p, c0);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) S[i * 3 + j] += d[i] * d[j];
  }
  let nrm = smallestEigenvector(S);
  if (Cs.reduce((s, c) => s + dot(sub(c, c0), nrm), 0) < 0) nrm = scale(nrm, -1);
  // (on it or above it: not more than 2% of the cameras' distance below it, as a mat on something soft sags a little (the
  // user's own 151 pictures: 99% within 1%, 89% within the fit's own 0.4%); a plane fitted to the top of the object
  // instead has the table well below it)
  const above = near.filter((p) => dot(sub(p, c0), nrm) > -0.02 * D).length / near.length;
  const camsAbove = Cs.filter((c) => dot(sub(c, c0), nrm) > 0).length / Cs.length;
  return { n: nrm, c0, centre, D, tol, share: inl.length / near.length, above, camsAbove };
}

// How many of the (azimuth-sorted) list are at least deg round from each one of it (itself not counted).
function farCounts(az, deg) {
  const m = az.length, out = new Int32Array(m);
  if (m < 2) return out;
  const ext = new Float64Array(m * 3);
  for (let i = 0; i < m; i++) {
    ext[i] = az[i] - 360;
    ext[m + i] = az[i];
    ext[2 * m + i] = az[i] + 360;
  }
  const lower = (x) => { // (first index with ext >= x)
    let lo = 0, hi = ext.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ext[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  for (let i = 0; i < m; i++) {
    const within = Math.min(m, lower(az[i] + deg) - lower(az[i] - deg + 1e-9)); // (closer than deg round, itself too)
    out[i] = m - within;
  }
  return out;
}

// How far apart the points Q (x, y, z after each other) are: the median distance from one to the nearest other, over up
// to 400 of them.
function spacing(Q) {
  const n = Q.length / 3;
  if (n < 2) return 0;
  const s = Math.min(400, n), best = new Float64Array(s);
  for (let a = 0; a < s; a++) {
    const i = Math.floor((a * n) / s), x = Q[i * 3], y = Q[i * 3 + 1], z = Q[i * 3 + 2];
    let b = Infinity;
    for (let j = 0; j < n; j++) {
      const dx = Q[j * 3] - x, dy = Q[j * 3 + 1] - y, dz = Q[j * 3 + 2] - z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d >= 1e-12 && d < b) b = d; // (not itself)
    }
    best[a] = b;
  }
  return median(best);
}

// Each pixel of camera c's depth map: how far away (along its view) the nearest of the points Q is there (Infinity where
// none), each point drawn as wide as the gaps between them look from it, so that lines of sight can't slip between.
function nearestDepths(c, Q, gap) {
  const W = c.w, H = c.h, zb = new Float64Array(W * H).fill(Infinity);
  const n = Q.length / 3, R = c.R, Kc = c.K;
  const xs = new Int32Array(n), ys = new Int32Array(n), zs = new Float64Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const dx = Q[i * 3] - c.C[0], dy = Q[i * 3 + 1] - c.C[1], dz = Q[i * 3 + 2] - c.C[2];
    const Z = R[6] * dx + R[7] * dy + R[8] * dz;
    if (!(Z > 1e-9)) continue;
    xs[m] = Math.floor((Kc[0] * (R[0] * dx + R[1] * dy + R[2] * dz)) / Z + Kc[2]);
    ys[m] = Math.floor((Kc[4] * (R[3] * dx + R[4] * dy + R[5] * dz)) / Z + Kc[5]);
    zs[m++] = Z;
  }
  if (!m) return zb;
  const r = Math.floor(Math.min(3, (0.5 * gap * Kc[0]) / median(zs.subarray(0, m))));
  for (let i = 0; i < m; i++) {
    for (let dy = -r; dy <= r; dy++) {
      const y = ys[i] + dy;
      if (y < 0 || y >= H) continue;
      for (let dx = -r; dx <= r; dx++) {
        const x = xs[i] + dx;
        if (x < 0 || x >= W) continue;
        if (zs[i] < zb[y * W + x]) zb[y * W + x] = zs[i];
      }
    }
  }
  return zb;
}

async function run(dense, plyIn, plyOut, { decode } = {}) {
  const cams = cameras(dense);
  if (cams.size < 6) return { what: "skip", why: "too few depth maps", cameras: cams.size };
  const ply = await readPly(plyIn);
  const P = ply.xyz;
  // (the cameras must be the points' own: points seen from a picture land inside it)
  let inside = 0, tried = 0;
  for (let k = 0; k < ply.n; k += Math.max(1, Math.floor(ply.n / 3000))) {
    for (const i of ply.listOf("view_indices", k).slice(0, 3)) {
      const c = cams.get(i);
      if (!c) continue;
      const d = [P[k * 3] - c.C[0], P[k * 3 + 1] - c.C[1], P[k * 3 + 2] - c.C[2]];
      const X = [dot(c.R.slice(0, 3), d), dot(c.R.slice(3, 6), d), dot(c.R.slice(6, 9), d)];
      const x = c.K[0] * X[0] / X[2] + c.K[2], y = c.K[4] * X[1] / X[2] + c.K[5];
      tried++;
      if (X[2] > 0 && x >= 0 && x < c.w && y >= 0 && y < c.h) inside++;
    }
  }
  if (!tried || inside / tried < 0.95) return { what: "skip", why: "the depth maps' cameras don't fit the points", inside: tried ? +(inside / tried).toFixed(2) : 0 };
  const pl = await planeFit(P, ply.n, cams);
  // (a table the object stands on: most points near the middle on it or above it, and every camera above it)
  if (!pl || pl.share < 0.25 || pl.above < 0.9 || pl.camsAbove < 0.95) {
    return { what: "skip", why: "no table under the object", ...(pl ? { share: +pl.share.toFixed(2), above: +pl.above.toFixed(2), camsAbove: +pl.camsAbove.toFixed(2) } : {}) };
  }
  const { n: nrm, c0, centre, D } = pl;
  const origin = sub(centre, scale(nrm, dot(sub(centre, c0), nrm)));
  let u = cross(nrm, Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  u = scale(u, 1 / norm(u));
  const v = cross(nrm, u);
  const R1 = 0.35 * D, step = D / 600, K = Math.floor(R1 / step);
  // (also where OpenMVS did find points on the paper: those beside the object, its blurred foot, are cut away so too)
  const spots = [], gridU = [], gridV = [];
  for (let j = -K; j <= K; j++) {
    for (let i = -K; i <= K; i++) {
      const gu = i * step, gv = j * step;
      if (Math.hypot(i, j) * step > R1) continue;
      spots.push(origin[0] + gu * u[0] + gv * v[0], origin[1] + gu * u[1] + gv * v[1], origin[2] + gu * u[2] + gv * v[2]);
      gridU.push(i);
      gridV.push(j);
    }
  }
  const m = spots.length / 3, G = Float64Array.from(spots);
  // the pictures in order round the object
  const ids = [...cams.keys()];
  const azOf = new Map(ids.map((i) => {
    const d = sub(cams.get(i).C, origin);
    return [i, (Math.atan2(dot(d, v), dot(d, u)) * 180) / Math.PI];
  }));
  ids.sort((a, b) => azOf.get(a) - azOf.get(b));
  const nv = ids.length;
  // (the object: OpenMVS's own points standing above the paper, as where it stands is told below. A spot one of them
  // stands in front of, by 1% of the spot's distance or more, is hidden from that picture. Not the points lower down,
  // even right under them: there OpenMVS leaves a blur round the object's foot, and spots under it, hidden so, never
  // cut it away (a 38 mm board came out 41.2 mm wide so, against 39.8 mm without them, 2026-12-06))
  const objAt = [];
  for (let i = 0; i < ply.n; i++) {
    const hgt = (P[i * 3] - origin[0]) * nrm[0] + (P[i * 3 + 1] - origin[1]) * nrm[1] + (P[i * 3 + 2] - origin[2]) * nrm[2];
    if (hgt > 3 * pl.tol && hgt < 0.6 * D) objAt.push(i);
  }
  const obj = new Float64Array(objAt.length * 3);
  objAt.forEach((i, k) => obj.set([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], k * 3));
  const gap = spacing(obj);
  await pause();
  const hid = new Uint8Array(nv * m); // (spots hidden from each picture)
  const cls = new Uint8Array(nv * m); // 0 not seen, 1 paper, 2 as grey as a shadow, 3 something else
  const shade = new Uint8Array(nv * m); // (as grey as a shadow: its brightness there as a share of the paper's, x 250)
  const papers = [];
  const xs = new Float64Array(m), ys = new Float64Array(m), ok = new Uint8Array(m);
  for (let vi = 0; vi < nv; vi++) {
    const c = cams.get(ids[vi]);
    let img = null;
    try {
      img = decode(c.img);
    } catch (e) {
      img = null;
    }
    if (!img || !img.width || !img.height) continue;
    const w = img.width, h = img.height, data = img.data;
    const sx = w / c.w, sy = h / c.h;
    const R = c.R, Kc = c.K;
    const zb = obj.length ? nearestDepths(c, obj, gap) : null;
    let nOk = 0;
    for (let g = 0; g < m; g++) {
      const dx = G[g * 3] - c.C[0], dy = G[g * 3 + 1] - c.C[1], dz = G[g * 3 + 2] - c.C[2];
      const Z = R[6] * dx + R[7] * dy + R[8] * dz;
      ok[g] = 0;
      if (Z <= 1e-9) continue;
      const x = (Kc[0] * (R[0] * dx + R[1] * dy + R[2] * dz) / Z + Kc[2]) * sx;
      const y = (Kc[4] * (R[3] * dx + R[4] * dy + R[5] * dz) / Z + Kc[5]) * sy;
      if (!(x >= 2 && y >= 2 && x < w - 3 && y < h - 3)) continue;
      const len = Math.hypot(dx, dy, dz);
      const el = (Math.asin(Math.max(-1, Math.min(1, -(nrm[0] * dx + nrm[1] * dy + nrm[2] * dz) / len))) * 180) / Math.PI;
      if (el <= 12) continue;
      if (zb) {
        const xd = Math.min(c.w - 1, Math.max(0, Math.floor((Kc[0] * (R[0] * dx + R[1] * dy + R[2] * dz)) / Z + Kc[2])));
        const yd = Math.min(c.h - 1, Math.max(0, Math.floor((Kc[4] * (R[3] * dx + R[4] * dy + R[5] * dz)) / Z + Kc[5])));
        if (zb[yd * c.w + xd] < 0.99 * Z) hid[vi * m + g] = 1;
      }
      xs[g] = x;
      ys[g] = y;
      ok[g] = 1;
      nOk++;
    }
    if (nOk < 50) continue;
    const idx = new Int32Array(nOk), rgb = new Float32Array(nOk * 3), lum = new Float32Array(nOk);
    for (let g = 0, t = 0; g < m; g++) {
      if (!ok[g]) continue;
      const o = ((ys[g] | 0) * w + (xs[g] | 0)) * 4;
      const r = img.bgra ? data[o + 2] : data[o], gr = data[o + 1], bl = img.bgra ? data[o] : data[o + 2];
      idx[t] = g;
      rgb[t * 3] = r;
      rgb[t * 3 + 1] = gr;
      rgb[t * 3 + 2] = bl;
      lum[t] = r + gr + bl;
      t++;
    }
    // the paper's brightness across the picture: a plane through what's nearly as bright as the brightest tenth (the
    // paper: a grey object or the table round it is darker), then twice again through what's near the last plane (its
    // light falling off across the picture), as the mat's own builder does with the paper round its square
    const top = percentile(lum, 90);
    let sel = Array.from(lum, (l) => l > 0.8 * top), coef = null;
    for (let round = 0; round < 3; round++) {
      const N = [0, 0, 0, 0, 0, 0, 0, 0, 0], B = [0, 0, 0];
      let cnt = 0;
      for (let t = 0; t < nOk; t++) {
        if (!sel[t]) continue;
        const a = [xs[idx[t]], ys[idx[t]], 1];
        for (let i = 0; i < 3; i++) {
          for (let j = 0; j < 3; j++) N[i * 3 + j] += a[i] * a[j];
          B[i] += a[i] * lum[t];
        }
        cnt++;
      }
      if (cnt < 20) break;
      coef = solve3(N, B);
      if (!coef) break;
      sel = Array.from(lum, (l, t) => {
        const e = coef[0] * xs[idx[t]] + coef[1] * ys[idx[t]] + coef[2];
        return Math.abs(l - e) < 0.25 * Math.max(e, 1);
      });
    }
    if (!coef || sel.filter(Boolean).length < 20) continue;
    const med = [0, 1, 2].map((k) => median(Array.from({ length: nOk }, (_, t) => t).filter((t) => sel[t]).map((t) => rgb[t * 3 + k])));
    papers.push(med);
    const msum = Math.max(1, med[0] + med[1] + med[2]), ch0 = med[0] / msum, ch1 = med[1] / msum;
    for (let t = 0; t < nOk; t++) {
      const e = Math.max(30, coef[0] * xs[idx[t]] + coef[1] * ys[idx[t]] + coef[2]);
      const ratio = lum[t] / e, l = Math.max(lum[t], 1);
      const cr = Math.hypot(rgb[t * 3] / l - ch0, rgb[t * 3 + 1] / l - ch1);
      const k = ratio > 0.82 && cr < 0.05 ? 1 : ratio > 0.3 && cr < 0.05 ? 2 : 3;
      cls[vi * m + idx[t]] = k;
      if (k === 2) shade[vi * m + idx[t]] = Math.round(ratio * 250);
    }
    await pause();
  }
  // each spot: the pictures that saw bare paper there (as the rules above say)
  const az = ids.map((i) => azOf.get(i));
  const ang = new Float32Array(nv * nv); // (how far round from each other two pictures were taken, in degrees)
  for (let a = 0; a < nv; a++) for (let b = 0; b < nv; b++) ang[a * nv + b] = Math.abs(((((az[a] - az[b] + 180) % 360) + 360) % 360) - 180);
  // Shadows only when what stands in the middle mostly isn't as grey as a shadow itself, and not where OpenMVS found the
  // object standing (a spot or two round it): a grey object looks the same from every side too.
  let darker = 0, greyer = 0;
  for (let g = 0; g < m; g++) {
    if (Math.hypot(gridU[g], gridV[g]) * step > 0.2 * D) continue;
    for (let vi = 0; vi < nv; vi++) {
      const k = cls[vi * m + g];
      if (k === 3) darker++;
      else if (k === 2) greyer++;
    }
  }
  const byPlane = darker >= greyer, Wd = 2 * K + 1; // (how the object itself looks: hidden spots too)
  let hidden = 0;
  for (let t = 0; t < nv * m; t++) {
    if (hid[t] && cls[t]) {
      cls[t] = 0; // (a spot hidden from a picture: not seen by it, as paper or as a shadow)
      hidden++;
    }
  }
  let foot = new Uint8Array(Wd * Wd);
  if (byPlane) {
    for (let i = 0; i < ply.n; i++) {
      const d = [P[i * 3] - origin[0], P[i * 3 + 1] - origin[1], P[i * 3 + 2] - origin[2]], hgt = dot(d, nrm);
      if (!(hgt > 3 * pl.tol && hgt < 0.6 * D)) continue;
      const fu = Math.round(dot(d, u) / step) + K, fv = Math.round(dot(d, v) / step) + K;
      if (fu >= 0 && fu < Wd && fv >= 0 && fv < Wd) foot[fv * Wd + fu] = 1;
    }
    for (let round = 0; round < 2; round++) {
      const grown = foot.slice();
      for (let y = 0; y < Wd; y++) {
        for (let x = 0; x < Wd; x++) {
          if (!foot[y * Wd + x]) continue;
          if (y > 0) grown[(y - 1) * Wd + x] = 1;
          if (y < Wd - 1) grown[(y + 1) * Wd + x] = 1;
          if (x > 0) grown[y * Wd + x - 1] = 1;
          if (x < Wd - 1) grown[y * Wd + x + 1] = 1;
        }
      }
      foot = grown;
    }
  }
  const take = [];
  let shadows = 0;
  for (let g = 0; g < m; g++) {
    const pv = [], gv = [];
    for (let vi = 0; vi < nv; vi++) {
      const k = cls[vi * m + g];
      if (k === 1) pv.push(vi);
      else if (k === 2) gv.push(vi);
    }
    const good = new Set();
    if (pv.length >= 3) {
      const f25 = farCounts(pv.map((i) => az[i]), 25);
      pv.forEach((vi, k) => f25[k] >= 2 && good.add(vi));
    }
    // as grey as a shadow: 3 or more pictures 30 degrees or more round from this one (one 60) see it just as dark, and at
    // most half as many of them see it otherwise (bright paper, or another grey: behind the object, pictures from the near
    // side see bright paper there)
    if (byPlane && gv.length >= 3 && good.size < 3 && !foot[(gridV[g] + K) * Wd + gridU[g] + K]) {
      let any = false;
      for (const a of gv) {
        const sa = shade[a * m + g] / 250, near = Math.max(0.06, 0.12 * sa);
        let same = 0, otherwise = 0, wide = false;
        for (const b of gv) {
          const apart = ang[a * nv + b];
          if (apart < 30) continue; // (itself too)
          if (Math.abs(shade[b * m + g] / 250 - sa) <= near) {
            same++;
            if (apart >= 60) wide = true;
          } else otherwise++;
        }
        for (const b of pv) if (ang[a * nv + b] >= 30) otherwise++;
        if (same >= 3 && wide && otherwise * 2 <= same) {
          good.add(a);
          any = true;
        }
      }
      if (any) shadows++;
    }
    if (good.size >= 3) take.push([g, [...good].sort((a, b) => a - b)]);
    if (g % 20000 === 19999) await pause();
  }
  const found = { cameras: cams.size, densePoints: ply.n, planeShare: +pl.share.toFixed(2), spots: m, paperPoints: take.length, shadowsToo: byPlane, shadowSpots: shadows, hiddenSpots: hidden };
  if (take.length < 50) return { what: "skip", why: "too little bare paper seen", ...found };
  const colour = papers.length ? [0, 1, 2].map((k) => median(papers.map((p) => p[k]))) : [200, 200, 200];
  // (each new view weighed as OpenMVS usually weighed one)
  const ws = [];
  for (let i = 0; i < ply.n; i += Math.max(1, Math.floor(ply.n / 2000))) ws.push(...ply.listOf("view_weights", i));
  const wmed = ws.length ? median(ws) : 1;
  const fixedSize = ply.fixed.reduce((s, p) => s + SIZES[p.type], 0);
  const listSize = (cnt) => ply.lists.reduce((s, p) => s + 1 + cnt * SIZES[p.type], 0);
  const views = take.map(([, vis]) => (vis.length > MAX_VIEWS ? Array.from({ length: MAX_VIEWS }, (_, k) => vis[Math.round((k * (vis.length - 1)) / (MAX_VIEWS - 1))]) : vis));
  const out = Buffer.alloc(views.reduce((s, vis) => s + fixedSize + listSize(vis.length), 0));
  let o = 0;
  take.forEach(([g], k) => {
    const vals = { x: G[g * 3], y: G[g * 3 + 1], z: G[g * 3 + 2], nx: nrm[0], ny: nrm[1], nz: nrm[2], red: colour[0], green: colour[1], blue: colour[2] };
    for (const p of ply.fixed) {
      writeNum(out, p.type, o, vals[p.name] || 0);
      o += SIZES[p.type];
    }
    const vs = views[k].map((vi) => ids[vi]);
    for (const p of ply.lists) {
      out.writeUInt8(vs.length, o++);
      for (const x of vs) {
        writeNum(out, p.type, o, p.name === "view_indices" ? x : wmed);
        o += SIZES[p.type];
      }
    }
  });
  const head = ply.head.replace(`element vertex ${ply.n}\n`, `element vertex ${ply.n + take.length}\n`);
  const part = plyOut + ".part";
  const fh = await fs.promises.open(part, "w");
  try {
    await fh.write(Buffer.from(head, "latin1"));
    await fh.write(ply.data.subarray(ply.end, ply.stop));
    await fh.write(out);
  } finally {
    await fh.close();
  }
  await fs.promises.rename(part, plyOut);
  return { what: "done", ...found };
}

module.exports = { run, farCounts, colmapOrder, cameras, readPly };
