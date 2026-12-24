/**
 * model-splat.js — Gaussian splats (the user, 2026-12-10: "start on the phone splats", their result "Both": the splats
 * shown, and a mesh made from them for the library, exports and printing): Brush's trained splats (its PLY) read, kept
 * inside the model's GLB beside its mesh, and drawn in the 3D viewer, each splat an oriented Gaussian, sorted back to
 * front as the view turns.
 *
 * In the GLB the splats are a points primitive of their own (node "splats", extras.splats true): POSITION, COLOR_0
 * (colour and opacity, 8 bits each), _SCALE (each axis's size, metres-or-model-units) and _ROTATION (a unit quaternion,
 * x y z w): any glTF viewer sees them as coloured points; three.js's GLTFLoader keeps _SCALE and _ROTATION as the
 * points' attributes "_scale" and "_rotation", from which they're drawn here.
 *
 *   ModelSplat.fromPly(arrayBuffer)       -> { n, pos, scale, rot, rgba }   (Brush's / 3D Gaussian splatting's PLY)
 *   ModelSplat.attach(glb, splats)        -> a GLB with the splats added (the model's mesh kept as it is)
 *   ModelSplat.has(object)                -> whether a loaded model has splats
 *   ModelSplat.show(object, look)         // look "splats" (drawn as splats, the mesh hidden) or "mesh" (the mesh only)
 *   ModelSplat.look([set])                -> how models with splats are shown here ("splats" or "mesh"), kept
 *   ModelSplat.readColmap(cameras.bin, images.bin)  -> the pictures' cameras (the splats were trained from)
 *   await ModelSplat.toMesh(splats, cameras, { onProgress, stopped })  -> a GLB of a mesh made from the splats
 *   ModelSplat.moved(splats, matrix, box) -> the splats moved (a three.js Matrix4), those in box (a Box3) kept
 *   ModelSplat.positions(object)          -> the splats' points, for the model's bounds (model-view.js box)
 */

(function (global) {
  const TEX_W = 2048; // (the splats' data textures' width: each splat one texel in each)

  // Brush's PLY (binary little-endian; 3D Gaussian splatting's layout): x y z, f_dc_0..2 (colour's first spherical
  // harmonic), f_rest_* (the rest, unused here), opacity (before its sigmoid), scale_0..2 (logs), rot_0..3 (w x y z).
  function fromPly(buffer) {
    const bytes = new Uint8Array(buffer);
    let end = -1;
    for (let i = 0; i < Math.min(bytes.length - 10, 65536); i++) {
      if (bytes[i] === 0x65 && String.fromCharCode(...bytes.subarray(i, i + 10)) === "end_header") {
        end = i + 10;
        while (bytes[end] === 0x0d || bytes[end] === 0x0a) end++;
        break;
      }
    }
    if (end < 0) throw new Error("Not a splats file (no PLY header).");
    const header = new TextDecoder().decode(bytes.subarray(0, end));
    if (!/format binary_little_endian/.test(header)) throw new Error("Only binary PLY splats can be read.");
    const nm = header.match(/element vertex (\d+)/);
    if (!nm) throw new Error("The splats file has no vertices.");
    const n = +nm[1];
    const SIZES = { float: 4, float32: 4, double: 8, uchar: 1, uint8: 1, char: 1, int8: 1, ushort: 2, uint16: 2, short: 2, int16: 2, uint: 4, uint32: 4, int: 4, int32: 4 };
    const props = [];
    let stride = 0, inVertex = false;
    for (const line of header.split(/\r?\n/)) {
      const w = line.trim().split(/\s+/);
      if (w[0] === "element") inVertex = w[1] === "vertex";
      else if (w[0] === "property" && inVertex) {
        if (w[1] === "list") throw new Error("The splats file's vertices have lists.");
        props.push({ name: w[2], type: w[1], offset: stride });
        stride += SIZES[w[1]] || 4;
      }
    }
    const at = Object.fromEntries(props.map((p) => [p.name, p]));
    for (const k of ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]) {
      if (!at[k]) throw new Error(`The splats file has no ${k}.`);
      if (at[k].type !== "float" && at[k].type !== "float32") throw new Error(`The splats file's ${k} isn't a float.`);
    }
    const dv = new DataView(buffer, end, n * stride);
    const f = (i, k) => dv.getFloat32(i * stride + at[k].offset, true);
    const pos = new Float32Array(n * 3), scale = new Float32Array(n * 3), rot = new Float32Array(n * 4), rgba = new Uint8Array(n * 4);
    const SH0 = 0.28209479177387814;
    const c8 = (v) => Math.max(0, Math.min(255, Math.round(255 * v)));
    for (let i = 0; i < n; i++) {
      pos[i * 3] = f(i, "x"); pos[i * 3 + 1] = f(i, "y"); pos[i * 3 + 2] = f(i, "z");
      scale[i * 3] = Math.exp(f(i, "scale_0")); scale[i * 3 + 1] = Math.exp(f(i, "scale_1")); scale[i * 3 + 2] = Math.exp(f(i, "scale_2"));
      let w = f(i, "rot_0"), x = f(i, "rot_1"), y = f(i, "rot_2"), z = f(i, "rot_3");
      const l = Math.hypot(w, x, y, z) || 1;
      rot[i * 4] = x / l; rot[i * 4 + 1] = y / l; rot[i * 4 + 2] = z / l; rot[i * 4 + 3] = w / l;
      rgba[i * 4] = c8(0.5 + SH0 * f(i, "f_dc_0"));
      rgba[i * 4 + 1] = c8(0.5 + SH0 * f(i, "f_dc_1"));
      rgba[i * 4 + 2] = c8(0.5 + SH0 * f(i, "f_dc_2"));
      rgba[i * 4 + 3] = c8(1 / (1 + Math.exp(-f(i, "opacity"))));
    }
    return { n, pos, scale, rot, rgba };
  }

  // Only the splats worth keeping: seen at all (opacity), and not the huge ones training grows right in front of a
  // camera or far behind everything. keep(i) can narrow it further (the object's box).
  function trim(s, keep) {
    const idx = [];
    for (let i = 0; i < s.n; i++) if (s.rgba[i * 4 + 3] >= 8 && (!keep || keep(i))) idx.push(i);
    const n = idx.length, out = { n, pos: new Float32Array(n * 3), scale: new Float32Array(n * 3), rot: new Float32Array(n * 4), rgba: new Uint8Array(n * 4) };
    idx.forEach((i, j) => {
      out.pos.set(s.pos.subarray(i * 3, i * 3 + 3), j * 3);
      out.scale.set(s.scale.subarray(i * 3, i * 3 + 3), j * 3);
      out.rot.set(s.rot.subarray(i * 4, i * 4 + 4), j * 4);
      out.rgba.set(s.rgba.subarray(i * 4, i * 4 + 4), j * 4);
    });
    return out;
  }

  // ---- GLB: the splats added as a points primitive of their own

  function readGlb(glb) {
    const dv = new DataView(glb);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("Not a GLB.");
    let off = 12, json = null, bin = new Uint8Array(0);
    while (off < glb.byteLength) {
      const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
      const body = new Uint8Array(glb, off + 8, len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
      else if (type === 0x004e4942) bin = body;
      off += 8 + len;
    }
    return { json, bin };
  }

  function writeGlb(json, bin) {
    const pad4 = (n) => (4 - (n % 4)) % 4;
    let j = new TextEncoder().encode(JSON.stringify(json));
    const jl = j.length + pad4(j.length), bl = bin.length + pad4(bin.length);
    const out = new Uint8Array(12 + 8 + jl + (bl ? 8 + bl : 0));
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
    dv.setUint32(12, jl, true); dv.setUint32(16, 0x4e4f534a, true);
    out.fill(0x20, 20, 20 + jl);
    out.set(j, 20);
    if (bl) {
      dv.setUint32(20 + jl, bl, true); dv.setUint32(24 + jl, 0x004e4942, true);
      out.set(bin, 28 + jl);
    }
    return out.buffer;
  }

  function attach(glb, s) {
    const { json, bin } = glb ? readGlb(glb) : { json: { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [] }, bin: new Uint8Array(0) };
    json.buffers = json.buffers && json.buffers.length ? json.buffers : [{ byteLength: 0 }];
    json.bufferViews = json.bufferViews || [];
    json.accessors = json.accessors || [];
    json.meshes = json.meshes || [];
    json.nodes = json.nodes || [];
    const parts = [bin];
    let size = bin.length + ((4 - (bin.length % 4)) % 4);
    if (size > bin.length) parts.push(new Uint8Array(size - bin.length));
    const add = (array, type, componentType, count, extra = {}) => {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bytes.length });
      parts.push(bytes);
      size += bytes.length;
      const pad = (4 - (size % 4)) % 4;
      if (pad) (parts.push(new Uint8Array(pad)), (size += pad));
      json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType, count, type, ...extra });
      return json.accessors.length - 1;
    };
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < s.n; i++) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], s.pos[i * 3 + k])), (hi[k] = Math.max(hi[k], s.pos[i * 3 + k]));
    const attributes = {
      POSITION: add(s.pos, "VEC3", 5126, s.n, { min: lo, max: hi }),
      COLOR_0: add(s.rgba, "VEC4", 5121, s.n, { normalized: true }),
      _SCALE: add(s.scale, "VEC3", 5126, s.n),
      _ROTATION: add(s.rot, "VEC4", 5126, s.n),
    };
    json.meshes.push({ name: "splats", primitives: [{ attributes, mode: 0 }], extras: { splats: true } });
    json.nodes.push({ name: "splats", mesh: json.meshes.length - 1, extras: { splats: true } });
    // (at the scene's top: the splats are given where the model is, whatever its own nodes' turns)
    const scene = json.scenes[json.scene || 0];
    (scene.nodes = scene.nodes || []).push(json.nodes.length - 1);
    const out = new Uint8Array(size);
    let o = 0;
    for (const p of parts) (out.set(p, o), (o += p.length));
    json.buffers[0].byteLength = size;
    return writeGlb(json, out);
  }

  // ---- COLMAP's cameras (cameras.bin, images.bin): where each picture was taken from (the splats are in their frame)

  function readColmap(camerasBin, imagesBin) {
    const NP = { 0: 3, 1: 4, 2: 4, 3: 5, 4: 8, 5: 8, 6: 12, 7: 5, 8: 4, 9: 5, 10: 12 };
    const cv = new DataView(camerasBin), cams = new Map();
    let o = 8;
    for (let k = 0, n = Number(cv.getBigUint64(0, true)); k < n; k++) {
      const id = cv.getInt32(o, true), model = cv.getInt32(o + 4, true), w = Number(cv.getBigUint64(o + 8, true)), h = Number(cv.getBigUint64(o + 16, true));
      o += 24;
      const p = [];
      for (let i = 0; i < (NP[model] || 0); i++, o += 8) p.push(cv.getFloat64(o, true));
      // (fx, fy, cx, cy: the undistorted pictures' cameras are PINHOLE or SIMPLE_PINHOLE; the SIMPLE_ and RADIAL
      // models start f, cx, cy, the rest fx, fy, cx, cy; any distortion left out)
      const pin = [0, 2, 3, 8, 9].includes(model) ? [p[0], p[0], p[1], p[2]] : [p[0], p[1], p[2], p[3]];
      cams.set(id, { model, w, h, p: pin });
    }
    const iv = new DataView(imagesBin), bytes = new Uint8Array(imagesBin), images = [];
    o = 8;
    for (let k = 0, n = Number(iv.getBigUint64(0, true)); k < n; k++) {
      const q = [0, 1, 2, 3].map((i) => iv.getFloat64(o + 4 + 8 * i, true)), t = [0, 1, 2].map((i) => iv.getFloat64(o + 36 + 8 * i, true));
      const cam = iv.getUint32(o + 60, true);
      let e = o + 64;
      while (bytes[e]) e++;
      const np = Number(iv.getBigUint64(e + 1, true));
      o = e + 9 + np * 24;
      const [w, x, y, z] = q;
      // world -> camera: R x + t
      const R = [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
      if (cams.get(cam)) images.push({ R, t, cam: cams.get(cam) });
    }
    return images;
  }

  // What the pictures look at: the point nearest every camera's line of sight, and how far the cameras stand from it.
  function lookedAt(images) {
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], b = [0, 0, 0], centres = [];
    for (const im of images) {
      const R = im.R, t = im.t;
      const C = [0, 1, 2].map((a) => -(R[a] * t[0] + R[3 + a] * t[1] + R[6 + a] * t[2]));
      const d = [R[6], R[7], R[8]]; // (its z axis, in the world)
      centres.push(C);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        const m = (r === c ? 1 : 0) - d[r] * d[c];
        A[r * 3 + c] += m;
        b[r] += m * C[c];
      }
    }
    const det = (M) => M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
    const D = det(A);
    let centre;
    if (Math.abs(D) < 1e-12) centre = [0, 1, 2].map((k) => centres.reduce((s, c) => s + c[k], 0) / centres.length);
    else centre = [0, 1, 2].map((k) => det(A.map((v, i) => (i % 3 === k ? b[(i / 3) | 0] : v))) / D);
    const dist = centres.map((c) => Math.hypot(c[0] - centre[0], c[1] - centre[1], c[2] - centre[2])).sort((x, y) => x - y);
    return { centre, distance: dist[dist.length >> 1] || 1 };
  }

  // The splats made a mesh (the user's choice, 2026-12-10: the mesh "made from them", for the library, exports and
  // printing): each picture's view of them drawn (front to back, blended, as they're trained) for its depth (where
  // half the light has been stopped) and colour, those fused in a box round what the pictures look at (3D Models' own
  // fusion, model-scan.js), its surface made a mesh. -> a GLB (vertex colours) in the splats' frame, or null.
  async function toMesh(s, images, { N = 224, width = 640, most = 60, onProgress = () => {}, stopped = () => false } = {}) {
    const parts = global.ModelScan && global.ModelScan.parts;
    if (!parts || !images.length || !s.n) return null;
    const { centre, distance } = lookedAt(images);
    const half = 0.45 * distance, L = 2 * half;
    const n = s.n, inBox = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      inBox[i] = Math.abs(s.pos[i * 3] - centre[0]) < half && Math.abs(s.pos[i * 3 + 1] - centre[1]) < half && Math.abs(s.pos[i * 3 + 2] - centre[2]) < half && s.rgba[i * 4 + 3] >= 4 ? 1 : 0;
    }
    // each splat's 3D covariance (from its rotation and sizes)
    const cov = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) {
      if (!inBox[i]) continue;
      const x = s.rot[i * 4], y = s.rot[i * 4 + 1], z = s.rot[i * 4 + 2], w = s.rot[i * 4 + 3];
      const R = [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
      const sc = [s.scale[i * 3], s.scale[i * 3 + 1], s.scale[i * 3 + 2]];
      const M = (r, c) => R[r * 3 + c] * sc[c];
      const d = (a, b) => M(a, 0) * M(b, 0) + M(a, 1) * M(b, 1) + M(a, 2) * M(b, 2);
      cov[i * 6] = d(0, 0); cov[i * 6 + 1] = d(0, 1); cov[i * 6 + 2] = d(0, 2); cov[i * 6 + 3] = d(1, 1); cov[i * 6 + 4] = d(1, 2); cov[i * 6 + 5] = d(2, 2);
    }
    const ids = [];
    for (let i = 0; i < n; i++) if (inBox[i]) ids.push(i);
    const zs = new Float32Array(n);
    const render = (im) => {
      const c = im.cam, SC = Math.min(1, width / c.w), w = Math.round(c.w * SC), h = Math.round(c.h * SC);
      const fx = c.p[0] * SC, fy = c.p[1] * SC, cx = c.p[2] * SC, cy = c.p[3] * SC, R = im.R, t = im.t;
      const order = [];
      for (const i of ids) {
        const px = s.pos[i * 3], py = s.pos[i * 3 + 1], pz = s.pos[i * 3 + 2];
        const z = R[6] * px + R[7] * py + R[8] * pz + t[2];
        zs[i] = z;
        if (z > 0.02 * distance) order.push(i);
      }
      order.sort((p, q) => zs[p] - zs[q]);
      const T = new Float32Array(w * h).fill(1), med = new Float32Array(w * h), rgb = new Float32Array(w * h * 3);
      for (const i of order) {
        const px = s.pos[i * 3], py = s.pos[i * 3 + 1], pz = s.pos[i * 3 + 2];
        const a = R[0] * px + R[1] * py + R[2] * pz + t[0], b = R[3] * px + R[4] * py + R[5] * pz + t[1], z = zs[i];
        const u = (fx * a) / z + cx - 0.5, v = (fy * b) / z + cy - 0.5;
        // the splat's 2D covariance: J R Σ Rᵀ Jᵀ (+0.3 px, as Gaussian splatting draws them)
        const j0 = fx / z, j2 = (-fx * a) / (z * z), k1 = fy / z, k2 = (-fy * b) / (z * z);
        const A0 = j0 * R[0] + j2 * R[6], A1 = j0 * R[1] + j2 * R[7], A2 = j0 * R[2] + j2 * R[8];
        const B0 = k1 * R[3] + k2 * R[6], B1 = k1 * R[4] + k2 * R[7], B2 = k1 * R[5] + k2 * R[8];
        const C0 = cov[i * 6], C1 = cov[i * 6 + 1], C2 = cov[i * 6 + 2], C3 = cov[i * 6 + 3], C4 = cov[i * 6 + 4], C5 = cov[i * 6 + 5];
        const SA0 = C0 * A0 + C1 * A1 + C2 * A2, SA1 = C1 * A0 + C3 * A1 + C4 * A2, SA2 = C2 * A0 + C4 * A1 + C5 * A2;
        const sa = A0 * SA0 + A1 * SA1 + A2 * SA2 + 0.3, sb = B0 * SA0 + B1 * SA1 + B2 * SA2;
        const sc = B0 * (C0 * B0 + C1 * B1 + C2 * B2) + B1 * (C1 * B0 + C3 * B1 + C4 * B2) + B2 * (C2 * B0 + C4 * B1 + C5 * B2) + 0.3;
        const det = sa * sc - sb * sb;
        if (det <= 0) continue;
        const ia = sc / det, ib = -sb / det, ic = sa / det;
        const mid = 0.5 * (sa + sc), lam = mid + Math.sqrt(Math.max(0.1, mid * mid - det));
        const rad = Math.ceil(3 * Math.sqrt(lam));
        const x0 = Math.max(0, Math.floor(u - rad)), x1 = Math.min(w - 1, Math.ceil(u + rad));
        const y0 = Math.max(0, Math.floor(v - rad)), y1 = Math.min(h - 1, Math.ceil(v + rad));
        if (x0 > x1 || y0 > y1) continue;
        const o = s.rgba[i * 4 + 3] / 255, cr = s.rgba[i * 4] / 255, cg = s.rgba[i * 4 + 1] / 255, cb = s.rgba[i * 4 + 2] / 255;
        for (let y = y0; y <= y1; y++) {
          const dy = y - v;
          for (let x = x0; x <= x1; x++) {
            const p = y * w + x, Tp = T[p];
            if (Tp < 1e-3) continue;
            const dx = x - u, e = 0.5 * (ia * dx * dx + 2 * ib * dx * dy + ic * dy * dy);
            if (e > 4.5) continue;
            const al = Math.min(0.99, o * Math.exp(-e));
            if (al < 1 / 255) continue;
            const wt = al * Tp, Tn = Tp * (1 - al);
            rgb[p * 3] += cr * wt; rgb[p * 3 + 1] += cg * wt; rgb[p * 3 + 2] += cb * wt;
            if (Tp >= 0.5 && Tn < 0.5) med[p] = z;
            T[p] = Tn;
          }
        }
      }
      const keep = new Uint8Array(w * h), out = new Uint8Array(w * h * 4);
      for (let p = 0; p < w * h; p++) {
        const A = 1 - T[p];
        if (med[p] > 0 && A > 0.5) keep[p] = 1;
        for (let k = 0; k < 3; k++) out[p * 4 + k] = Math.round(255 * Math.min(1, rgb[p * 3 + k] / Math.max(A, 1e-6)));
        out[p * 4 + 3] = 255;
      }
      return { w, h, fx, fy, cx, cy, z: med, rgb: out, keep };
    };
    const V = parts.volume(centre, L, N);
    // (at most `most` pictures, evenly spread through them)
    const use = images.length <= most ? images : Array.from({ length: most }, (_, k) => images[Math.floor((k * images.length) / most)]);
    for (const [k, im] of use.entries()) {
      if (stopped()) throw new Error("Stopped.");
      const F = render(im);
      // the camera's pose in the world (camera -> world: Rᵀ (X - t))
      const R = im.R, t = im.t;
      const Rt = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
      const C = [0, 1, 2].map((a) => -(Rt[3 * a] * t[0] + Rt[3 * a + 1] * t[1] + Rt[3 * a + 2] * t[2]));
      parts.integrate(V, F, { R: Rt, t: C }, F.keep);
      onProgress((k + 1) / use.length);
      // (the page kept responsive between pictures)
      await new Promise((r) => setTimeout(r, 0));
    }
    const m = parts.surfaceNets(V);
    const nv = m.pos.length / 3;
    if (nv < 3 || !m.idx || !m.idx.length) return null;
    const P = Float32Array.from(m.pos), Cc = new Uint8Array(nv * 4), I = Uint32Array.from(m.idx);
    for (let i = 0; i < nv; i++) (Cc[i * 4] = m.col[i * 3]), (Cc[i * 4 + 1] = m.col[i * 3 + 1]), (Cc[i * 4 + 2] = m.col[i * 3 + 2]), (Cc[i * 4 + 3] = 255);
    const lo = [0, 1, 2].map((k) => { let v = Infinity; for (let i = k; i < P.length; i += 3) v = Math.min(v, P[i]); return v; });
    const hi = [0, 1, 2].map((k) => { let v = -Infinity; for (let i = k; i < P.length; i += 3) v = Math.max(v, P[i]); return v; });
    const bufs = [P, Cc, I].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    let off = 0;
    const views = bufs.map((b) => { const r = { buffer: 0, byteOffset: off, byteLength: b.length }; off += b.length; return r; });
    const bin = new Uint8Array(off);
    let at = 0;
    for (const b of bufs) (bin.set(b, at), (at += b.length));
    const json = {
      asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
      buffers: [{ byteLength: off }], bufferViews: views,
      accessors: [{ bufferView: 0, componentType: 5126, count: nv, type: "VEC3", min: lo, max: hi },
        { bufferView: 1, componentType: 5121, normalized: true, count: nv, type: "VEC4" }, { bufferView: 2, componentType: 5125, count: I.length, type: "SCALAR" }],
    };
    return writeGlb(json, bin);
  }

  // The splats moved as a whole (m: a three.js Matrix4 turning and moving, no stretching), and only those within
  // box (a three.js Box3, in the moved frame) kept.
  function moved(s, m, box = null) {
    const T = global.THREE;
    const q = new T.Quaternion().setFromRotationMatrix(m), v = new T.Vector3(), r = new T.Quaternion();
    const keep = [];
    for (let i = 0; i < s.n; i++) {
      v.set(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2]).applyMatrix4(m);
      if (!box || box.containsPoint(v)) keep.push(i);
    }
    const n = keep.length, out = { n, pos: new Float32Array(n * 3), scale: new Float32Array(n * 3), rot: new Float32Array(n * 4), rgba: new Uint8Array(n * 4) };
    keep.forEach((i, j) => {
      v.set(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2]).applyMatrix4(m);
      out.pos[j * 3] = v.x; out.pos[j * 3 + 1] = v.y; out.pos[j * 3 + 2] = v.z;
      r.set(s.rot[i * 4], s.rot[i * 4 + 1], s.rot[i * 4 + 2], s.rot[i * 4 + 3]).premultiply(q);
      out.rot[j * 4] = r.x; out.rot[j * 4 + 1] = r.y; out.rot[j * 4 + 2] = r.z; out.rot[j * 4 + 3] = r.w;
      out.scale.set(s.scale.subarray(i * 3, i * 3 + 3), j * 3);
      out.rgba.set(s.rgba.subarray(i * 4, i * 4 + 4), j * 4);
    });
    return out;
  }

  // ---- Drawing

  function splatPoints(object) {
    const found = [];
    object.traverse((o) => {
      // (as GLTFLoader names them; "__scale": after three.js's glTF writer, which puts another _ before custom names)
      if (o.isPoints && o.geometry && (o.geometry.getAttribute("_scale") || o.geometry.getAttribute("__scale"))) found.push(o);
    });
    return found;
  }

  function has(object) {
    return !!object && splatPoints(object).length > 0;
  }

  const VERT = `
    precision highp float;
    precision highp int;
    uniform highp sampler2D tCenter;
    uniform highp sampler2D tCovA;
    uniform highp sampler2D tCovB;
    uniform highp sampler2D tColor;
    uniform vec2 viewport;
    attribute float splatIndex;
    varying vec4 vColor;
    varying vec2 vPos;
    void main() {
      int i = int(splatIndex);
      ivec2 uv = ivec2(i % ${TEX_W}, i / ${TEX_W});
      vec3 c = texelFetch(tCenter, uv, 0).xyz;
      vec4 cam = modelViewMatrix * vec4(c, 1.0);
      vec4 clip = projectionMatrix * cam;
      float bound = 1.2 * clip.w;
      if (cam.z > -1e-4 || clip.x < -bound || clip.x > bound || clip.y < -bound || clip.y > bound) {
        gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
        return;
      }
      vec4 a = texelFetch(tCovA, uv, 0);
      vec4 b = texelFetch(tCovB, uv, 0);
      mat3 V = mat3(a.x, a.y, a.z, a.y, a.w, b.x, a.z, b.x, b.y);
      float fx = projectionMatrix[0][0] * viewport.x * 0.5, fy = projectionMatrix[1][1] * viewport.y * 0.5;
      float z = cam.z;
      // (pixels per unit of x, y and z, at this point: the projection's derivatives, column by column)
      mat3 J = mat3(fx / -z, 0.0, 0.0,  0.0, fy / -z, 0.0,  fx * cam.x / (z * z), fy * cam.y / (z * z), 0.0);
      mat3 W = mat3(modelViewMatrix);
      mat3 T = J * W;
      mat3 C = T * V * transpose(T);
      float ca = C[0][0] + 0.3, cb = C[0][1], cc = C[1][1] + 0.3;
      float mid = 0.5 * (ca + cc), rad = length(vec2(0.5 * (ca - cc), cb));
      float l1 = mid + rad, l2 = max(mid - rad, 0.1);
      vec2 d = abs(cb) > 1e-9 ? normalize(vec2(cb, l1 - ca)) : (ca >= cc ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
      vec2 major = min(sqrt(2.0 * l1), 1024.0) * d;
      vec2 minor = min(sqrt(2.0 * l2), 1024.0) * vec2(-d.y, d.x);
      vColor = texelFetch(tColor, uv, 0);
      vPos = position.xy;
      // (pixels to the drawing's -1..1: 2 / its size)
      vec2 ndc = clip.xy / clip.w + 2.0 * (position.x * major + position.y * minor) / viewport;
      gl_Position = vec4(ndc, clip.z / clip.w, 1.0);
    }`;
  const FRAG = `
    precision highp float;
    varying vec4 vColor;
    varying vec2 vPos;
    void main() {
      float A = -dot(vPos, vPos);
      if (A < -4.0) discard;
      float B = exp(A) * vColor.a;
      if (B < 1.0 / 255.0) discard;
      gl_FragColor = vec4(B * vColor.rgb, B);
    }`;

  function texture(data, height, type, format) {
    const T = global.THREE;
    const t = new T.DataTexture(data, TEX_W, height, format, type);
    t.needsUpdate = true;
    t.magFilter = t.minFilter = T.NearestFilter;
    t.generateMipmaps = false;
    return t;
  }

  // A three.js mesh drawing the splats of a loaded points object (its attributes read once into textures).
  function splatMesh(points) {
    const T = global.THREE;
    const g = points.geometry, P = g.getAttribute("position"), C = g.getAttribute("color");
    const S = g.getAttribute("_scale") || g.getAttribute("__scale"), R = g.getAttribute("_rotation") || g.getAttribute("__rotation");
    const n = P.count, h = Math.max(1, Math.ceil(n / TEX_W)), cells = TEX_W * h;
    const center = new Float32Array(cells * 4), covA = new Float32Array(cells * 4), covB = new Float32Array(cells * 4), color = new Uint8Array(cells * 4);
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i);
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
      center[i * 4] = x; center[i * 4 + 1] = y; center[i * 4 + 2] = z; center[i * 4 + 3] = 1;
      // 3D covariance: R diag(s^2) R^T
      const qx = R.getX(i), qy = R.getY(i), qz = R.getZ(i), qw = R.getW(i);
      const m = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy),
        2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx),
        2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)];
      const s = [S.getX(i), S.getY(i), S.getZ(i)];
      const M = (r, c) => m[r * 3 + c] * s[c];
      const d = (r1, r2) => M(r1, 0) * M(r2, 0) + M(r1, 1) * M(r2, 1) + M(r1, 2) * M(r2, 2);
      covA[i * 4] = d(0, 0); covA[i * 4 + 1] = d(0, 1); covA[i * 4 + 2] = d(0, 2); covA[i * 4 + 3] = d(1, 1);
      covB[i * 4] = d(1, 2); covB[i * 4 + 1] = d(2, 2);
      // (colours as stored: three.js's getX gives a normalized 8-bit attribute's own 0..255, a float one's 0..1)
      if (C) {
        const k = C.array instanceof Uint8Array ? 1 : 255, c8 = (v) => Math.max(0, Math.min(255, Math.round(k * v)));
        color[i * 4] = c8(C.getX(i)); color[i * 4 + 1] = c8(C.getY(i)); color[i * 4 + 2] = c8(C.getZ(i));
        color[i * 4 + 3] = C.itemSize > 3 ? c8(C.getW(i)) : 255;
      } else color.fill(255, i * 4, i * 4 + 4);
    }
    const geom = new T.InstancedBufferGeometry();
    geom.setAttribute("position", new T.BufferAttribute(new Float32Array([-2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0]), 3));
    geom.setIndex([0, 1, 2, 0, 2, 3]);
    const order = new Float32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    const orderAttr = new T.InstancedBufferAttribute(order, 1);
    orderAttr.setUsage(T.DynamicDrawUsage);
    geom.setAttribute("splatIndex", orderAttr);
    geom.instanceCount = n;
    // (its bounds the splats', not the one square's: what the view frames)
    if (!g.boundingBox) g.computeBoundingBox();
    if (!g.boundingSphere) g.computeBoundingSphere();
    geom.boundingBox = g.boundingBox.clone();
    geom.boundingSphere = g.boundingSphere.clone();
    const mat = new T.ShaderMaterial({
      uniforms: {
        tCenter: { value: texture(center, h, T.FloatType, T.RGBAFormat) },
        tCovA: { value: texture(covA, h, T.FloatType, T.RGBAFormat) },
        tCovB: { value: texture(covB, h, T.FloatType, T.RGBAFormat) },
        tColor: { value: texture(color, h, T.UnsignedByteType, T.RGBAFormat) },
        viewport: { value: new T.Vector2(1, 1) },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      side: T.DoubleSide,
      depthWrite: false,
      blending: T.CustomBlending,
      blendSrc: T.OneFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
      blendSrcAlpha: T.OneFactor,
      blendDstAlpha: T.OneMinusSrcAlphaFactor,
    });
    const mesh = new T.Mesh(geom, mat);
    mesh.name = "splats (drawn)";
    mesh.frustumCulled = false;
    mesh.userData.splatPositions = pos;
    // Sorted back to front for the view it's drawn for (by 16-bit depth, counting: fast enough for a few hundred
    // thousand each time the view changes; the two eyes of XR glasses, side by side, share one order), and the drawing's
    // size in pixels for the splats' own sizes (an eye's half of it).
    const last = new Float32Array(4).fill(NaN), mv = new T.Matrix4(), size = new T.Vector4();
    const depth = new Float32Array(n), keys = new Uint16Array(n), counts = new Uint32Array(65536);
    mesh.onBeforeRender = (renderer, scene, camera) => {
      if (renderer.getCurrentViewport) mat.uniforms.viewport.value.set(renderer.getCurrentViewport(size).z, size.w);
      mv.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      const e = mv.elements, by = [e[2], e[6], e[10], e[14]]; // (how far away a splat is: all its order goes by)
      if (by.every((d, k) => Math.abs(d - last[k]) < 1e-5)) return;
      last.set(by);
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < n; i++) {
        const z = e[2] * pos[i * 3] + e[6] * pos[i * 3 + 1] + e[10] * pos[i * 3 + 2] + e[14];
        depth[i] = z;
        if (z < lo) lo = z;
        if (z > hi) hi = z;
      }
      const k = 65535 / Math.max(hi - lo, 1e-9);
      counts.fill(0);
      // (most negative z is farthest: drawn first)
      for (let i = 0; i < n; i++) counts[(keys[i] = Math.min(65535, Math.floor((depth[i] - lo) * k)))]++;
      for (let v = 0, sum = 0; v < 65536; v++) { const c = counts[v]; counts[v] = sum; sum += c; }
      for (let i = 0; i < n; i++) order[counts[keys[i]]++] = i;
      orderAttr.needsUpdate = true;
    };
    return mesh;
  }

  // Splats or the mesh shown (the splats drawn as splats, made once; the points kept hidden for the model's data).
  function show(object, look = "splats") {
    if (!object) return;
    const pts = splatPoints(object);
    if (!pts.length) return;
    const splats = look !== "mesh";
    object.traverse((o) => {
      if (o.userData && o.userData.splatDrawn) return;
      if ((o.isMesh || o.isLine) && !pts.includes(o) && !(o.parent && o.parent.userData && o.parent.userData.splatDrawn)) o.visible = !splats;
    });
    for (const p of pts) {
      p.visible = false;
      let drawn = p.userData.splatMesh;
      if (!drawn) {
        drawn = p.userData.splatMesh = splatMesh(p);
        drawn.userData.splatDrawn = true;
        p.parent.add(drawn);
        drawn.position.copy(p.position);
        drawn.quaternion.copy(p.quaternion);
        drawn.scale.copy(p.scale);
      }
      drawn.visible = splats;
    }
  }

  // How a model with splats is shown (the user's last choice, kept on this device): "splats" or "mesh".
  const LOOK = "hand-tracker:3d-splat-look";
  function look(set) {
    try {
      if (set) localStorage.setItem(LOOK, set);
      return localStorage.getItem(LOOK) === "mesh" ? "mesh" : "splats";
    } catch {
      return set || "splats";
    }
  }

  // The splats' points, in the object's own frame (for its bounds): [{ object, pos }].
  function positions(object) {
    return splatPoints(object).map((p) => ({ object: p, pos: p.geometry.getAttribute("position") }));
  }

  global.ModelSplat = { fromPly, trim, attach, has, show, look, positions, readColmap, lookedAt, toMesh, moved, readGlb, writeGlb };
})(typeof window !== "undefined" ? window : globalThis);
