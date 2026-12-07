/**
 * model-scan.js — a 3D model from an OAK camera's depth pictures (3D Models' "Build a model", filmed with an OAK
 * camera; the user, 2026-12-01: "Scan with depth"). Each depth picture is fused into one volume of distances to the
 * surface (a truncated signed distance, as KinectFusion does); where the camera was for each is found from the depth
 * itself (its points fitted to the surface fused so far: point-to-plane ICP); that surface is made a mesh (surface
 * nets) coloured from the colour pictures. In metres (its real size), stood as it stood (the table's up is up), its
 * bottom's middle at the origin, its front towards where the camera started. The table under it is left out.
 *
 *   const r = await ModelScan.fuse(frames, { mode, onProgress, stopped })   -> { glb, metresPerUnit: 1, note, ... }
 *   const m = await ModelScan.fuseMesh(frames, { mode, onProgress, stopped })
 *        -> { positions, normals, colours (linear 0-1), indices, size: [x, y, z] (m), used, lost, table }
 *     frames: [{ w, h, fx, fy, cx, cy, depth (Uint16Array, mm), colour (a JPEG Blob) or rgb (RGBA, w x h), pose? }], in
 *     the order filmed; mode: "moves" (the camera goes round a still object) or "turns" (the object turns in front of a
 *     still camera: on a turntable). pose: where the camera was, known by the device (a phone's AR tracking: ARCore,
 *     WebXR): { R (3 x 3 by rows), t (m) }, its points into one world: each picture's place started from it (the depth
 *     then fits it finer), and kept by it when the depth alone can't place it
 * The camera's space: metres, x right, y down, z away from the camera (as model-depth.js's).
 */

(function (global) {
  const N_MAX = 160;        // the volume's voxels along a side, at most ...
  const VOXEL_MIN = 0.0015; // ... none smaller than this (m)
  const TRUNC = 4;          // the distance kept to this many voxels either side of the surface
  const W_MAX = 50;         // a voxel's weight held at this, so later pictures still count
  const NEAR = 0.12, FAR = 2.5; // m: the depths used
  const MIN_MATCHED = 80;   // a picture's points that must fit the surface so far for it to be fused

  // (a pause for the page: not slowed in a window that isn't in front, as setTimeout is)
  const channel = typeof MessageChannel !== "undefined" ? new MessageChannel() : null;
  const pause = () => new Promise((r) => {
    if (!channel) return setTimeout(r, 0);
    channel.port1.onmessage = () => r();
    channel.port2.postMessage(0);
  });

  // ----- Poses { R (3 x 3, by rows), t }: a camera's points into the volume's space -----
  const identity = () => ({ R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] });
  function mul3(A, B) {
    const C = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j];
    return C;
  }
  const apply3 = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
  function compose(a, b) { // (a after b)
    const t = apply3(a.R, b.t);
    return { R: mul3(a.R, b.R), t: [t[0] + a.t[0], t[1] + a.t[1], t[2] + a.t[2]] };
  }
  function invert(p) {
    const R = [p.R[0], p.R[3], p.R[6], p.R[1], p.R[4], p.R[7], p.R[2], p.R[5], p.R[8]];
    const t = apply3(R, p.t);
    return { R, t: [-t[0], -t[1], -t[2]] };
  }
  function rodrigues(wx, wy, wz) {
    const th = Math.hypot(wx, wy, wz);
    if (th < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const x = wx / th, y = wy / th, z = wz / th, c = Math.cos(th), s = Math.sin(th), C = 1 - c;
    return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
  }
  // A turn kept a true turn (its rows square to each other and of length 1: rounding errors grow otherwise, as poses are
  // multiplied and turned back by their transposes).
  function orthonormal(R) {
    let a = [R[0], R[1], R[2]], b = [R[3], R[4], R[5]];
    const la = Math.hypot(...a);
    a = a.map((v) => v / la);
    const ab = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    b = [b[0] - ab * a[0], b[1] - ab * a[1], b[2] - ab * a[2]];
    const lb = Math.hypot(...b);
    b = b.map((v) => v / lb);
    return [a[0], a[1], a[2], b[0], b[1], b[2], a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  // (how far apart two poses are: the turn between them and how far the camera moved)
  function between(a, b) {
    const d = compose(invert(a), b);
    return { angle: Math.acos(Math.max(-1, Math.min(1, (d.R[0] + d.R[4] + d.R[8] - 1) / 2))), move: Math.hypot(d.t[0], d.t[1], d.t[2]) };
  }

  // ----- A picture: its depths (m, 0 where none) and colours (RGBA at the depth picture's size) -----
  let canvas = null;
  async function prepare(f) {
    const n = f.w * f.h, z = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = f.depth[i] / 1000;
      if (v >= NEAR && v <= FAR) z[i] = v;
    }
    let rgb = f.rgb || null;
    if (!rgb && f.colour && typeof createImageBitmap === "function") {
      try {
        // (the depth is lined up with the colour picture, so the colour picture made its size lines up pixel for pixel)
        const bmp = await createImageBitmap(f.colour, { resizeWidth: f.w, resizeHeight: f.h, resizeQuality: "medium" });
        if (!canvas) canvas = document.createElement("canvas");
        canvas.width = f.w;
        canvas.height = f.h;
        const g = canvas.getContext("2d", { willReadFrequently: true });
        g.drawImage(bmp, 0, 0);
        if (bmp.close) bmp.close();
        rgb = g.getImageData(0, 0, f.w, f.h).data;
      } catch {}
    }
    return { w: f.w, h: f.h, fx: f.fx, fy: f.fy, cx: f.cx, cy: f.cy, z, rgb };
  }

  // How near the table a point may be and still be part of the object (m; more, farther away: depth is rougher there).
  const gap = (d) => 0.004 + 0.008 * d;

  // The pixels used: with a depth, not at an edge (a jump to a neighbour's depth: the "flying pixels" between an object
  // and what's behind it) and not on the table or below it.
  function keepOf(F, plane) {
    const { w, h, z, fx, fy, cx, cy } = F;
    const keep = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x, d = z[i];
        if (!d) continue;
        const jump = 0.012 + 0.02 * d;
        if (Math.abs(z[i - 1] - d) > jump || Math.abs(z[i + 1] - d) > jump || Math.abs(z[i - w] - d) > jump || Math.abs(z[i + w] - d) > jump) continue;
        if (plane && plane.n[0] * ((x - cx) / fx) * d + plane.n[1] * ((y - cy) / fy) * d + plane.n[2] * d + plane.d < gap(d)) continue;
        keep[i] = 1;
      }
    }
    return keep;
  }

  // The eigenvector of a symmetric 3 x 3 matrix's smallest eigenvalue (Jacobi's method).
  function smallestEigenvector(M) {
    const a = M.slice(), V = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let sweep = 0; sweep < 30; sweep++) {
      let off = 0;
      for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
        const apq = a[3 * p + q];
        off += apq * apq;
        if (Math.abs(apq) < 1e-15) continue;
        const theta = (a[3 * q + q] - a[3 * p + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[3 * k + p], akq = a[3 * k + q];
          a[3 * k + p] = c * akp - s * akq;
          a[3 * k + q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[3 * p + k], aqk = a[3 * q + k];
          a[3 * p + k] = c * apk - s * aqk;
          a[3 * q + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = V[3 * k + p], vkq = V[3 * k + q];
          V[3 * k + p] = c * vkp - s * vkq;
          V[3 * k + q] = s * vkp + c * vkq;
        }
      }
      if (off < 1e-20) break;
    }
    let best = 0;
    for (let k = 1; k < 3; k++) if (a[4 * k] < a[4 * best]) best = k;
    return [V[best], V[3 + best], V[6 + best]];
  }

  // The table: the upward-facing plane most of the first picture's points lie on (RANSAC, then fitted to them), in the
  // camera's space, its normal towards the camera (its up). Null when there's none (a wall faced head-on isn't one).
  // up: the world's up in the camera's space when the device knows it (a phone's own poses: its world's y is up); else
  // the camera's own up is taken as roughly up (an OAK or a Kinect stood level), which a phone held upright isn't (its
  // depth pictures come the camera chip's way, turned a quarter from the screen).
  function findTable(F, up = null) {
    const P = [];
    for (let y = 0; y < F.h; y += 3) {
      for (let x = 0; x < F.w; x += 3) {
        const d = F.z[y * F.w + x];
        if (d) P.push(((x - F.cx) / F.fx) * d, ((y - F.cy) / F.fy) * d, d);
      }
    }
    const n = P.length / 3;
    if (n < 100) return null;
    const near = (nx, ny, nz, d, i) => Math.abs(nx * P[i] + ny * P[i + 1] + nz * P[i + 2] + d) < 0.003 + 0.006 * P[i + 2];
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let best = null;
    for (let k = 0; k < 400; k++) {
      const a = 3 * Math.floor(rnd() * n), b = 3 * Math.floor(rnd() * n), c = 3 * Math.floor(rnd() * n);
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      nx /= len, ny /= len, nz /= len;
      let d = -(nx * P[a] + ny * P[a + 1] + nz * P[a + 2]);
      if (d < 0) nx = -nx, ny = -ny, nz = -nz, d = -d;
      if (up ? nx * up[0] + ny * up[1] + nz * up[2] < 0.8 : ny > -0.35) continue; // (facing up: the world's, or the camera's, y being down)
      let on = 0;
      for (let i = 0; i < P.length; i += 3) if (near(nx, ny, nz, d, i)) on++;
      if (!best || on > best.on) best = { on, n: [nx, ny, nz], d };
    }
    if (!best || best.on < 0.08 * n) return null;
    // fitted to its points: their middle, and the direction they spread least in
    let mx = 0, my = 0, mz = 0, m = 0;
    for (let i = 0; i < P.length; i += 3) if (near(...best.n, best.d, i)) mx += P[i], my += P[i + 1], mz += P[i + 2], m++;
    mx /= m, my /= m, mz /= m;
    const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < P.length; i += 3) {
      if (!near(...best.n, best.d, i)) continue;
      const e = [P[i] - mx, P[i + 1] - my, P[i + 2] - mz];
      for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) C[3 * r + s] += e[r] * e[s];
    }
    let nrm = smallestEigenvector(C);
    if (nrm[0] * best.n[0] + nrm[1] * best.n[1] + nrm[2] * best.n[2] < 0) nrm = nrm.map((v) => -v);
    return { n: nrm, d: -(nrm[0] * mx + nrm[1] * my + nrm[2] * mz), share: best.on / n };
  }

  // The object: the connected surface (no jump in depth) the nearest middle points of the first picture are on, off
  // the table. -> its pixels, or null.
  function objectRegion(F, table) {
    const { w, h, z } = F;
    const usable = keepOf(F, table);
    const middle = [];
    for (let y = Math.floor(h * 0.3); y < h * 0.7; y += 2) for (let x = Math.floor(w * 0.3); x < w * 0.7; x += 2) if (usable[y * w + x]) middle.push(y * w + x);
    middle.sort((a, b) => z[a] - z[b]);
    const seen = new Uint8Array(w * h);
    for (let tries = 0; tries < 20 && middle.length; tries++) {
      const start = middle.find((i) => !seen[i]);
      if (start === undefined) break;
      const stack = [start], region = [];
      seen[start] = 1;
      while (stack.length) {
        const i = stack.pop();
        region.push(i);
        const x = i % w, y = (i - x) / w, d = z[i], jump = 0.006 + 0.02 * d;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
          if (j < 0 || seen[j] || !usable[j] || Math.abs(z[j] - d) > jump) continue;
          seen[j] = 1;
          stack.push(j);
        }
      }
      if (region.length >= 120) return region;
    }
    return null;
  }

  // The volume round the object: a cube as wide as its seen part's largest side and some (at least minSide), going back
  // from its front.
  function boxOf(F, region, minSide = 0.08) {
    const xs = new Float64Array(region.length), ys = new Float64Array(region.length), zs = new Float64Array(region.length);
    region.forEach((i, k) => {
      const x = i % F.w, y = (i - x) / F.w, d = F.z[i];
      xs[k] = ((x - F.cx) / F.fx) * d;
      ys[k] = ((y - F.cy) / F.fy) * d;
      zs[k] = d;
    });
    const q = (a, p) => a.sort()[Math.round(p * (a.length - 1))];
    const x0 = q(xs, 0.01), x1 = q(xs, 0.99), y0 = q(ys, 0.01), y1 = q(ys, 0.99), z0 = q(zs, 0.01), z1 = q(zs, 0.99);
    const s = Math.max(x1 - x0, y1 - y0, z1 - z0);
    const L = Math.min(1.2, Math.max(minSide, 1.35 * s + 0.03));
    return { centre: [(x0 + x1) / 2, (y0 + y1) / 2, z0 - (L - s) / 2 + L / 2], L, seen: s };
  }

  function volume(centre, L, n = 0) {
    const N = n || Math.max(48, Math.min(N_MAX, Math.ceil(L / VOXEL_MIN))); // (n: as many as asked)
    const voxel = L / N, n3 = N * N * N;
    return {
      N, voxel, trunc: TRUNC * voxel, L, centre, o: centre.map((c) => c - L / 2),
      tsdf: new Float32Array(n3).fill(1), weight: new Uint8Array(n3),
      cw: new Uint8Array(n3), r: new Uint8Array(n3), g: new Uint8Array(n3), b: new Uint8Array(n3),
    };
  }

  // A picture fused into the volume from where its camera was: each voxel's distance in front of what the picture
  // measured along its line of sight (to TRUNC voxels; farther behind, not seen), averaged with what it had.
  function integrate(V, F, pose, keep) {
    const { N, voxel, trunc, o, tsdf, weight } = V;
    const { w, h, fx, fy, cx, cy, z: Z, rgb } = F;
    const back = invert(pose), R = back.R, t = back.t;
    const sx = R[0] * voxel, sy = R[3] * voxel, sz = R[6] * voxel; // (one voxel along x, in the camera's space)
    for (let k = 0; k < N; k++) {
      const pz = o[2] + (k + 0.5) * voxel;
      for (let j = 0; j < N; j++) {
        const py = o[1] + (j + 0.5) * voxel, px = o[0] + 0.5 * voxel;
        let X = R[0] * px + R[1] * py + R[2] * pz + t[0];
        let Y = R[3] * px + R[4] * py + R[5] * pz + t[1];
        let Zc = R[6] * px + R[7] * py + R[8] * pz + t[2];
        let idx = N * (j + N * k);
        for (let i = 0; i < N; i++, idx++, X += sx, Y += sy, Zc += sz) {
          if (Zc < NEAR) continue;
          const u = Math.round((fx * X) / Zc + cx), v = Math.round((fy * Y) / Zc + cy);
          if (u < 0 || v < 0 || u >= w || v >= h) continue;
          const p = v * w + u;
          if (!keep[p]) continue;
          const sdf = Z[p] - Zc;
          if (sdf < -trunc) continue;
          const wt = weight[idx];
          tsdf[idx] = (tsdf[idx] * wt + (sdf >= trunc ? 1 : sdf / trunc)) / (wt + 1);
          if (wt < W_MAX) weight[idx] = wt + 1;
          if (rgb && sdf < trunc * 0.5) {
            const c = V.cw[idx], k1 = 1 / (c + 1), q = 4 * p;
            if (c < W_MAX) V.cw[idx] = c + 1;
            V.r[idx] = Math.round(V.r[idx] + (rgb[q] - V.r[idx]) * k1);
            V.g[idx] = Math.round(V.g[idx] + (rgb[q + 1] - V.g[idx]) * k1);
            V.b[idx] = Math.round(V.b[idx] + (rgb[q + 2] - V.b[idx]) * k1);
          }
        }
      }
    }
  }

  // The fused distance at a point (trilinear), NaN where any of its 8 voxels hasn't been seen.
  function sample(V, x, y, z) {
    const N = V.N, gx = (x - V.o[0]) / V.voxel - 0.5, gy = (y - V.o[1]) / V.voxel - 0.5, gz = (z - V.o[2]) / V.voxel - 0.5;
    const i = Math.floor(gx), j = Math.floor(gy), k = Math.floor(gz);
    if (i < 0 || j < 0 || k < 0 || i >= N - 1 || j >= N - 1 || k >= N - 1) return NaN;
    const a = i + N * (j + N * k), NN = N * N, W = V.weight, D = V.tsdf;
    if (!W[a] || !W[a + 1] || !W[a + N] || !W[a + N + 1] || !W[a + NN] || !W[a + NN + 1] || !W[a + NN + N] || !W[a + NN + N + 1]) return NaN;
    const fx = gx - i, fy = gy - j, fz = gz - k;
    const c00 = D[a] + (D[a + 1] - D[a]) * fx, c10 = D[a + N] + (D[a + N + 1] - D[a + N]) * fx;
    const c01 = D[a + NN] + (D[a + NN + 1] - D[a + NN]) * fx, c11 = D[a + NN + N] + (D[a + NN + N + 1] - D[a + NN + N]) * fx;
    const c0 = c00 + (c10 - c00) * fy, c1 = c01 + (c11 - c01) * fy;
    return c0 + (c1 - c0) * fz;
  }
  // Its surface's normal there (the way the distance grows: out of the object).
  function gradient(V, x, y, z, out) {
    const h = V.voxel;
    const gx = sample(V, x + h, y, z) - sample(V, x - h, y, z);
    const gy = sample(V, x, y + h, z) - sample(V, x, y - h, z);
    const gz = sample(V, x, y, z + h) - sample(V, x, y, z - h);
    const len = Math.hypot(gx, gy, gz);
    if (!(len > 1e-9)) return false;
    out[0] = gx / len, out[1] = gy / len, out[2] = gz / len;
    return true;
  }

  // The fused colour's brightness (0-1) at a point: its voxels' that have a colour, the nearest counting most; NaN if none.
  function brightness(V, x, y, z) {
    const N = V.N, gx = (x - V.o[0]) / V.voxel - 0.5, gy = (y - V.o[1]) / V.voxel - 0.5, gz = (z - V.o[2]) / V.voxel - 0.5;
    const i = Math.floor(gx), j = Math.floor(gy), k = Math.floor(gz);
    if (i < 0 || j < 0 || k < 0 || i >= N - 1 || j >= N - 1 || k >= N - 1) return NaN;
    const fx = gx - i, fy = gy - j, fz = gz - k;
    let s = 0, ws = 0;
    for (let c = 0; c < 8; c++) {
      const di = c & 1, dj = (c >> 1) & 1, dk = c >> 2;
      const q = i + di + N * (j + dj + N * (k + dk));
      if (!V.cw[q]) continue;
      const wt = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy) * (dk ? fz : 1 - fz);
      s += wt * (0.299 * V.r[q] + 0.587 * V.g[q] + 0.114 * V.b[q]);
      ws += wt;
    }
    return ws > 1e-6 ? s / ws / 255 : NaN;
  }

  // The surface fused so far as a camera at pose would see it: for each pixel, the point it would see, its normal and
  // brightness (in the volume's space; NaN where none), going out from the camera till the distance turns from in front
  // to behind; and how the brightness changes along the surface there (a direction in its plane, per metre).
  function raycast(V, pose, cam) {
    const { w, h, fx, fy, cx, cy } = cam, n = w * h;
    const vert = new Float32Array(3 * n).fill(NaN), norm = new Float32Array(3 * n);
    const gray = new Float32Array(n).fill(NaN), change = new Float32Array(3 * n).fill(NaN);
    const R = pose.R, o = pose.t, lo = V.o, hi = V.o.map((v) => v + V.L), nrm = [0, 0, 0], d = [0, 0, 0];
    for (let v = 0; v < h; v++) {
      for (let u = 0; u < w; u++) {
        let dx = (u - cx) / fx, dy = (v - cy) / fy;
        const len = Math.hypot(dx, dy, 1);
        dx /= len, dy /= len;
        const dz = 1 / len;
        d[0] = R[0] * dx + R[1] * dy + R[2] * dz, d[1] = R[3] * dx + R[4] * dy + R[5] * dz, d[2] = R[6] * dx + R[7] * dy + R[8] * dz;
        let t0 = NEAR, t1 = FAR;
        for (let a = 0; a < 3; a++) {
          if (Math.abs(d[a]) < 1e-12) {
            if (o[a] < lo[a] || o[a] > hi[a]) t0 = Infinity;
            continue;
          }
          const ta = (lo[a] - o[a]) / d[a], tb = (hi[a] - o[a]) / d[a];
          t0 = Math.max(t0, Math.min(ta, tb));
          t1 = Math.min(t1, Math.max(ta, tb));
        }
        if (!(t0 < t1)) continue;
        let t = t0, prev = NaN, tp = 0;
        while (t < t1) {
          const f = sample(V, o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]);
          if (f !== f) {
            prev = NaN;
            t += V.voxel;
            continue;
          }
          if (prev > 0 && f <= 0) {
            const tt = tp + ((t - tp) * prev) / (prev - f);
            const px = o[0] + tt * d[0], py = o[1] + tt * d[1], pz = o[2] + tt * d[2];
            if (gradient(V, px, py, pz, nrm)) {
              const m = 3 * (v * w + u);
              vert[m] = px, vert[m + 1] = py, vert[m + 2] = pz;
              norm[m] = nrm[0], norm[m + 1] = nrm[1], norm[m + 2] = nrm[2];
              gray[v * w + u] = brightness(V, px, py, pz);
            }
            break;
          }
          if (f < 0) break; // (behind a surface without having come through it: none facing this way)
          prev = f;
          tp = t;
          t += Math.max(0.5 * V.voxel, 0.8 * f * V.trunc);
        }
      }
    }
    // the brightness's change along the surface: d, in its plane (d . n = 0), with d . (q1 - q0) and d . (q2 - q0) the
    // change to the next pixel across and down (none across an edge)
    const far2 = (4 * V.voxel) ** 2;
    for (let v = 0; v < h - 1; v++) {
      for (let u = 0; u < w - 1; u++) {
        const i0 = v * w + u, i1 = i0 + 1, i2 = i0 + w;
        const g0 = gray[i0], g1 = gray[i1], g2 = gray[i2];
        if (g0 !== g0 || g1 !== g1 || g2 !== g2) continue;
        const a0 = 3 * i0, a1 = 3 * i1, a2 = 3 * i2;
        const ax = vert[a1] - vert[a0], ay = vert[a1 + 1] - vert[a0 + 1], az = vert[a1 + 2] - vert[a0 + 2];
        const bx = vert[a2] - vert[a0], by = vert[a2 + 1] - vert[a0 + 1], bz = vert[a2 + 2] - vert[a0 + 2];
        if (ax * ax + ay * ay + az * az > far2 || bx * bx + by * by + bz * bz > far2) continue;
        const nx = norm[a0], ny = norm[a0 + 1], nz = norm[a0 + 2];
        // (the inverse of the matrix with rows a, b, n: columns b x n, n x a, a x b, over a . (b x n))
        const bnx = by * nz - bz * ny, bny = bz * nx - bx * nz, bnz = bx * ny - by * nx;
        const nax = ny * az - nz * ay, nay = nz * ax - nx * az, naz = nx * ay - ny * ax;
        const det = ax * bnx + ay * bny + az * bnz;
        if (Math.abs(det) < 1e-12) continue;
        const da = (g1 - g0) / det, db = (g2 - g0) / det;
        let dx = da * bnx + db * nax, dy = da * bny + db * nay, dz = da * bnz + db * naz;
        const len = Math.hypot(dx, dy, dz);
        if (len > 400) (dx *= 400 / len), (dy *= 400 / len), (dz *= 400 / len); // (at most a full change over 2.5 mm)
        change[a0] = dx, change[a0 + 1] = dy, change[a0 + 2] = dz;
      }
    }
    return { w, h, fx, fy, cx, cy, vert, norm, gray, change };
  }

  // A 6 x 6 system (its upper half given) solved: A x = b (Cholesky), or null.
  function solve6(A, b) {
    const M = new Float64Array(36);
    let tr = 0;
    for (let p = 0; p < 6; p++) for (let q = 0; q < 6; q++) M[6 * p + q] = p <= q ? A[6 * p + q] : A[6 * q + p];
    for (let p = 0; p < 6; p++) tr += M[7 * p];
    for (let p = 0; p < 6; p++) M[7 * p] += tr * 1e-6 + 1e-12;
    const L = new Float64Array(36);
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j <= i; j++) {
        let s = M[6 * i + j];
        for (let k = 0; k < j; k++) s -= L[6 * i + k] * L[6 * j + k];
        if (i === j) {
          if (!(s > 0)) return null;
          L[7 * i] = Math.sqrt(s);
        } else L[6 * i + j] = s / L[7 * j];
      }
    }
    const y = new Float64Array(6), x = new Float64Array(6);
    for (let i = 0; i < 6; i++) {
      let s = b[i];
      for (let k = 0; k < i; k++) s -= L[6 * i + k] * y[k];
      y[i] = s / L[7 * i];
    }
    for (let i = 5; i >= 0; i--) {
      let s = y[i];
      for (let k = i + 1; k < 6; k++) s -= L[6 * k + i] * x[k];
      x[i] = s / L[7 * i];
    }
    return x;
  }

  // Where the camera was for a picture: its points (every other pixel's) fitted to the surface so far as seen from the
  // last pose (maps), each to the surface's plane where it lands (point-to-plane ICP) and its brightness to the
  // surface's there, moved along the way that changes (what keeps a flat side from sliding), starting from guess; the
  // turn about the volume's middle. -> { pose, matched, inBox, error (m) }
  const COLOUR = 1e-4; // (a brightness 0.1 off, where it changes fully over 10 mm, counts as 1 mm off the surface)
  function track(V, F, keep, guess, ref, maps) {
    const pts = [], grays = [];
    for (let y = 0; y < F.h; y += 2) {
      for (let x = 0; x < F.w; x += 2) {
        const i = y * F.w + x;
        if (!keep[i]) continue;
        const d = F.z[i];
        pts.push(((x - F.cx) / F.fx) * d, ((y - F.cy) / F.fy) * d, d);
        grays.push(F.rgb ? (0.299 * F.rgb[4 * i] + 0.587 * F.rgb[4 * i + 1] + 0.114 * F.rgb[4 * i + 2]) / 255 : NaN);
      }
    }
    const back = invert(ref), B = back.R, bt = back.t;
    const lo = V.o, hi = V.o.map((v) => v + V.L), c = V.centre;
    const { vert, norm, gray, change, w: mw, h: mh, fx, fy, cx, cy } = maps;
    let R = guess.R.slice(), t = guess.t.slice();
    let matched = 0, inBox = 0, err = 0;
    const A = new Float64Array(36), b = new Float64Array(6), J = new Float64Array(6);
    for (let it = 0; it < 16; it++) {
      const far = it < 5 ? 0.03 : it < 10 ? 0.015 : 0.008;
      A.fill(0);
      b.fill(0);
      matched = inBox = err = 0;
      for (let k = 0; k < pts.length; k += 3) {
        const px = pts[k], py = pts[k + 1], pz = pts[k + 2];
        const wx = R[0] * px + R[1] * py + R[2] * pz + t[0], wy = R[3] * px + R[4] * py + R[5] * pz + t[1], wz = R[6] * px + R[7] * py + R[8] * pz + t[2];
        if (wx < lo[0] || wy < lo[1] || wz < lo[2] || wx > hi[0] || wy > hi[1] || wz > hi[2]) continue;
        inBox++;
        const qx = B[0] * wx + B[1] * wy + B[2] * wz + bt[0], qy = B[3] * wx + B[4] * wy + B[5] * wz + bt[1], qz = B[6] * wx + B[7] * wy + B[8] * wz + bt[2];
        if (qz < NEAR) continue;
        const u = Math.round((fx * qx) / qz + cx), v = Math.round((fy * qy) / qz + cy);
        if (u < 0 || v < 0 || u >= mw || v >= mh) continue;
        const m = 3 * (v * mw + u), mx = vert[m];
        if (mx !== mx) continue;
        const ex = wx - mx, ey = wy - vert[m + 1], ez = wz - vert[m + 2];
        if (ex * ex + ey * ey + ez * ez > far * far) continue;
        const nx = norm[m], ny = norm[m + 1], nz = norm[m + 2];
        const r = ex * nx + ey * ny + ez * nz;
        const ax = wx - c[0], ay = wy - c[1], az = wz - c[2];
        J[0] = ay * nz - az * ny, J[1] = az * nx - ax * nz, J[2] = ax * ny - ay * nx, J[3] = nx, J[4] = ny, J[5] = nz;
        const hw = Math.abs(r) < 0.004 ? 1 : 0.004 / Math.abs(r); // (Huber: far points count less)
        for (let p = 0; p < 6; p++) {
          const jp = hw * J[p];
          b[p] += jp * r;
          for (let q = p; q < 6; q++) A[6 * p + q] += jp * J[q];
        }
        matched++;
        err += Math.abs(r);
        // its brightness against the surface's, where the surface's changes
        const gx = change[m], gs = grays[k / 3];
        if (gx === gx && gs === gs) {
          const gy = change[m + 1], gz = change[m + 2];
          const rc = gs - gray[m / 3] - (gx * ex + gy * ey + gz * ez);
          J[0] = -(ay * gz - az * gy), J[1] = -(az * gx - ax * gz), J[2] = -(ax * gy - ay * gx), J[3] = -gx, J[4] = -gy, J[5] = -gz;
          const hc = COLOUR * (Math.abs(rc) < 0.08 ? 1 : 0.08 / Math.abs(rc));
          for (let p = 0; p < 6; p++) {
            const jp = hc * J[p];
            b[p] += jp * rc;
            for (let q = p; q < 6; q++) A[6 * p + q] += jp * J[q];
          }
        }
      }
      if (matched < MIN_MATCHED) break;
      const x = solve6(A, b);
      if (!x) break;
      // the small turn (about the volume's middle) and move that fit best: each point w to Ri (w - c) + c + move
      const Ri = rodrigues(-x[0], -x[1], -x[2]);
      const tc = apply3(Ri, [t[0] - c[0], t[1] - c[1], t[2] - c[2]]);
      R = mul3(Ri, R);
      t = [tc[0] + c[0] - x[3], tc[1] + c[1] - x[4], tc[2] + c[2] - x[5]];
      if (Math.hypot(x[0], x[1], x[2]) < 2e-5 && Math.hypot(x[3], x[4], x[5]) < 2e-5) break;
    }
    return { pose: { R: orthonormal(R), t }, matched, inBox, error: matched ? err / matched : Infinity };
  }

  // ----- The mesh: surface nets (a point in each cell the surface passes through, joined across each crossed edge) -----
  function surfaceNets(V) {
    const { N, tsdf: D, weight: W } = V, NN = N * N, M = N - 1;
    const cell = new Int32Array(M * M * M).fill(-1);
    const pos = [], nor = [], col = [];
    const off = [0, 1, N, N + 1, NN, NN + 1, NN + N, NN + N + 1];
    const ox = [0, 1, 0, 1, 0, 1, 0, 1], oy = [0, 0, 1, 1, 0, 0, 1, 1], oz = [0, 0, 0, 0, 1, 1, 1, 1];
    const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    const v = new Float32Array(8);
    for (let k = 0; k < M; k++) {
      for (let j = 0; j < M; j++) {
        for (let i = 0; i < M; i++) {
          const a = i + N * (j + N * k);
          let mask = 0, known = true;
          for (let c = 0; c < 8; c++) {
            const q = a + off[c];
            if (!W[q]) {
              known = false;
              break;
            }
            v[c] = D[q];
            if (v[c] < 0) mask |= 1 << c;
          }
          if (!known || mask === 0 || mask === 255) continue;
          let sx = 0, sy = 0, sz = 0, cnt = 0;
          for (const [p, q] of EDGES) {
            if (v[p] < 0 === v[q] < 0) continue;
            const s = v[p] / (v[p] - v[q]);
            sx += ox[p] + (ox[q] - ox[p]) * s;
            sy += oy[p] + (oy[q] - oy[p]) * s;
            sz += oz[p] + (oz[q] - oz[p]) * s;
            cnt++;
          }
          const fx = sx / cnt, fy = sy / cnt, fz = sz / cnt;
          // its normal: the way the distance grows in the cell (out of the object)
          const gx = (1 - fy) * (1 - fz) * (v[1] - v[0]) + fy * (1 - fz) * (v[3] - v[2]) + (1 - fy) * fz * (v[5] - v[4]) + fy * fz * (v[7] - v[6]);
          const gy = (1 - fx) * (1 - fz) * (v[2] - v[0]) + fx * (1 - fz) * (v[3] - v[1]) + (1 - fx) * fz * (v[6] - v[4]) + fx * fz * (v[7] - v[5]);
          const gz = (1 - fx) * (1 - fy) * (v[4] - v[0]) + fx * (1 - fy) * (v[5] - v[1]) + (1 - fx) * fy * (v[6] - v[2]) + fx * fy * (v[7] - v[3]);
          const gl = Math.hypot(gx, gy, gz) || 1;
          // its colour: its voxels', those nearest the surface counting most
          let r = 0, g = 0, b = 0, ws = 0;
          for (let c = 0; c < 8; c++) {
            const q = a + off[c];
            if (!V.cw[q]) continue;
            const wt = 1.001 - Math.min(1, Math.abs(v[c]));
            r += V.r[q] * wt, g += V.g[q] * wt, b += V.b[q] * wt, ws += wt;
          }
          cell[i + M * (j + M * k)] = pos.length / 3;
          pos.push(V.o[0] + (i + fx + 0.5) * V.voxel, V.o[1] + (j + fy + 0.5) * V.voxel, V.o[2] + (k + fz + 0.5) * V.voxel);
          nor.push(gx / gl, gy / gl, gz / gl);
          if (ws) col.push(r / ws, g / ws, b / ws);
          else col.push(170, 170, 170);
        }
      }
    }
    // each edge the surface crosses: the four cells round it joined (facing out of the object)
    const idx = [];
    const C = (i, j, k) => cell[i + M * (j + M * k)];
    const quad = (a, b, c, d, out) => {
      if (a < 0 || b < 0 || c < 0 || d < 0) return;
      if (out) idx.push(a, b, c, a, c, d);
      else idx.push(a, c, b, a, d, c);
    };
    for (let k = 0; k < N; k++) {
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const a = i + N * (j + N * k);
          if (!W[a]) continue;
          const inside = D[a] < 0; // (inside at this end: the surface faces the other end's way)
          if (i < M && j > 0 && k > 0 && j < M && k < M && W[a + 1] && D[a + 1] < 0 !== inside) quad(C(i, j - 1, k - 1), C(i, j, k - 1), C(i, j, k), C(i, j - 1, k), inside);
          if (j < M && i > 0 && k > 0 && i < M && k < M && W[a + N] && D[a + N] < 0 !== inside) quad(C(i - 1, j, k - 1), C(i - 1, j, k), C(i, j, k), C(i, j, k - 1), inside);
          if (k < M && i > 0 && j > 0 && i < M && j < M && W[a + NN] && D[a + NN] < 0 !== inside) quad(C(i - 1, j - 1, k), C(i, j - 1, k), C(i, j, k), C(i - 1, j, k), inside);
        }
      }
    }
    return { pos, nor, col, idx };
  }

  // The table (or turntable) it stood on left out of the mesh: the lowest broad surface facing up, at the mesh's bottom
  // and reaching past what's above it (so never a flat object's own top), everything up to a little above it cut away.
  function cutSupport(mesh, up, voxel) {
    const nv = mesh.pos.length / 3;
    if (!nv) return mesh;
    const P = mesh.pos, Nn = mesh.nor, hgt = new Float64Array(nv);
    let lo = Infinity;
    for (let i = 0; i < nv; i++) {
      hgt[i] = up[0] * P[3 * i] + up[1] * P[3 * i + 1] + up[2] * P[3 * i + 2];
      if (hgt[i] < lo) lo = hgt[i];
    }
    const BIN = 0.002, counts = new Map();
    const facingUp = (i) => up[0] * Nn[3 * i] + up[1] * Nn[3 * i + 1] + up[2] * Nn[3 * i + 2] > 0.9;
    for (let i = 0; i < nv; i++) {
      if (!facingUp(i)) continue;
      const b = Math.floor((hgt[i] - lo) / BIN);
      counts.set(b, (counts.get(b) || 0) + 1);
    }
    if (!counts.size) return mesh;
    const most = Math.max(...counts.values());
    let base = -1;
    for (let b = 0; b * BIN <= 0.02; b++) {
      if ((counts.get(b) || 0) >= 0.25 * most) {
        base = b;
        break;
      }
    }
    if (base < 0) return mesh;
    const on = [];
    for (let i = 0; i < nv; i++) if (facingUp(i) && Math.abs(hgt[i] - lo - (base + 0.5) * BIN) <= 1.5 * BIN) on.push(hgt[i]);
    on.sort((a, b) => a - b);
    const plane = on[on.length >> 1], cut = plane + 0.003 + voxel;
    // (across: two directions square to up)
    const a = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], s = a[0] * up[0] + a[1] * up[1] + a[2] * up[2];
    let e1 = [a[0] - s * up[0], a[1] - s * up[1], a[2] - s * up[2]];
    const l1 = Math.hypot(...e1);
    e1 = e1.map((v) => v / l1);
    const e2 = [up[1] * e1[2] - up[2] * e1[1], up[2] * e1[0] - up[0] * e1[2], up[0] * e1[1] - up[1] * e1[0]];
    const area = (pick) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < nv; i++) {
        if (!pick(i)) continue;
        const x = e1[0] * P[3 * i] + e1[1] * P[3 * i + 1] + e1[2] * P[3 * i + 2], y = e2[0] * P[3 * i] + e2[1] * P[3 * i + 1] + e2[2] * P[3 * i + 2];
        x0 = Math.min(x0, x), x1 = Math.max(x1, x), y0 = Math.min(y0, y), y1 = Math.max(y1, y);
      }
      return x1 > x0 ? (x1 - x0) * (y1 - y0) : 0;
    };
    if (area((i) => facingUp(i) && Math.abs(hgt[i] - plane) < 2 * BIN) < 1.2 * area((i) => hgt[i] > cut)) return mesh;
    const idx = [];
    for (let t = 0; t < mesh.idx.length; t += 3) {
      const i = mesh.idx[t], j = mesh.idx[t + 1], k = mesh.idx[t + 2];
      if (hgt[i] > cut && hgt[j] > cut && hgt[k] > cut) idx.push(i, j, k);
    }
    return { ...mesh, idx };
  }

  // Only the mesh's big pieces (bits floating apart from the object are left out: noise), its vertices renumbered.
  // (share: the least a piece keeps, as a share of the biggest's triangles; never fewer than 30)
  function bigPieces(mesh, share = 0.1) {
    const nv = mesh.pos.length / 3, parent = new Int32Array(nv);
    for (let i = 0; i < nv; i++) parent[i] = i;
    const find = (i) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    const idx = mesh.idx;
    for (let t = 0; t < idx.length; t += 3) {
      const a = find(idx[t]), b = find(idx[t + 1]), c = find(idx[t + 2]);
      parent[b] = a;
      parent[find(c)] = a;
    }
    const tris = new Map();
    for (let t = 0; t < idx.length; t += 3) {
      const r = find(idx[t]);
      tris.set(r, (tris.get(r) || 0) + 1);
    }
    const most = Math.max(0, ...tris.values());
    const map = new Int32Array(nv).fill(-1);
    const pos = [], nor = [], col = [], out = [];
    for (let t = 0; t < idx.length; t += 3) {
      if (tris.get(find(idx[t])) < Math.max(30, most * share)) continue;
      for (let e = 0; e < 3; e++) {
        const v = idx[t + e];
        if (map[v] < 0) {
          map[v] = pos.length / 3;
          pos.push(mesh.pos[3 * v], mesh.pos[3 * v + 1], mesh.pos[3 * v + 2]);
          nor.push(mesh.nor[3 * v], mesh.nor[3 * v + 1], mesh.nor[3 * v + 2]);
          col.push(mesh.col[3 * v], mesh.col[3 * v + 1], mesh.col[3 * v + 2]);
        }
        out.push(map[v]);
      }
    }
    return { pos, nor, col, idx: out };
  }

  const linear = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };

  // A picture's place from the device's own poses (frames' pose: camera to its world), against the first picture's
  // camera (the volume's space): null without them.
  function known(first, F) {
    if (!first || !F || !first.pose || !F.pose || !Array.isArray(first.pose.R) || !Array.isArray(F.pose.R)) return null;
    const p0 = { R: first.pose.R.map(Number), t: first.pose.t.map(Number) }, pk = { R: F.pose.R.map(Number), t: F.pose.t.map(Number) };
    const rel = compose(invert(p0), pk);
    return { R: orthonormal(rel.R), t: rel.t };
  }

  // The world's up in a picture's camera space, from the device's own pose (camera to a world whose y is up: ARCore's,
  // WebXR's): the pose's turn's second row. Null without one.
  function upOf(F) {
    const R = F && F.pose && Array.isArray(F.pose.R) ? F.pose.R.map(Number) : null;
    if (!R || R.length !== 9 || R.some((v) => !isFinite(v))) return null;
    const l = Math.hypot(R[3], R[4], R[5]);
    return l > 0.5 ? [R[3] / l, R[4] / l, R[5] / l] : null;
  }

  // How much of a picture's middle (its middle 40% each way) has a depth: little, when the camera was nearer than it
  // measures (an OAK-D: about 17 cm), or the object was too dark or plain to measure.
  function middleShare(F) {
    let n = 0, got = 0;
    for (let y = Math.floor(F.h * 0.3); y < F.h * 0.7; y++) for (let x = Math.floor(F.w * 0.3); x < F.w * 0.7; x++) n++, F.z[y * F.w + x] > 0 && got++;
    return n ? got / n : 0;
  }

  async function fuseMesh(frames, { mode = "moves", onProgress = () => {}, stopped = () => false, onFrame = null } = {}) {
    if (!frames || frames.length < 5) throw new Error("A depth scan needs an OAK camera's depth: film the object with one first.");
    const halt = () => {
      if (stopped()) throw new Error("Stopped.");
    };
    // The first picture: the first of the early ones with the object in its middle (a phone's first depth pictures are
    // often nearly empty: its depth comes from its moves, so it's thin until the phone has moved a little).
    let first = null, table = null, region = null, start = 0;
    const look = Math.min(frames.length - 5, Math.max(5, Math.ceil(frames.length / 3)));
    for (let k = 0; k <= look && !region; k++) {
      halt();
      const F = await prepare(frames[k]);
      const t = findTable(F, upOf(frames[k]));
      const r = objectRegion(F, t);
      if (r) (first = F), (table = t), (region = r), (start = k);
    }
    if (!region) {
      throw new Error(frames[0].pose
        ? "No object was found in the middle of the depth pictures: keep it in the middle of the screen, 30 to 50 cm away, and move the phone a little side to side before pressing Start, so it can measure depth first."
        : "No object was found in the middle of the first picture: start with it in the middle, about half a metre from the camera.");
    }
    if (start) frames = frames.slice(start);
    const upHint = upOf(frames[0]);
    // When the camera moves round, the table round the object stays still with it: fused too, the camera followed by it
    // as well (cut away from the model at the end). When the object turns, the table doesn't turn with it: left out.
    const turns = mode === "turns";
    const box = boxOf(first, region, turns ? 0.08 : 0.25);
    const V = volume(box.centre, box.L);
    const keepFor = (F) => keepOf(F, turns ? table : null);
    const half = (F) => ({ w: Math.ceil(F.w / 2), h: Math.ceil(F.h / 2), fx: F.fx / 2, fy: F.fy / 2, cx: F.cx / 2, cy: F.cy / 2 });
    integrate(V, first, identity(), keepFor(first));
    let last = identity(), before = null, used = 1, lost = 0;
    const shares = [middleShare(first)];
    let maps = raycast(V, last, half(first));
    for (let k = 1; k < frames.length; k++) {
      halt();
      const F = await prepare(frames[k]);
      shares.push(middleShare(F));
      // (from where the device says it was, against the first picture; else from where it went on at the speed it had,
      // else from where it was)
      const told = turns ? null : known(frames[0], frames[k]); // (an object turning: the device's place says nothing of it)
      const ahead = before && compose(last, compose(invert(before), last));
      const guesses = told ? [told, ...(ahead ? [{ R: orthonormal(ahead.R), t: ahead.t }] : []), last] : ahead ? [{ R: orthonormal(ahead.R), t: ahead.t }, last] : [last];
      let got = null;
      const tries = [];
      for (const guess of guesses) {
        const r = track(V, F, keepFor(F), guess, last, maps);
        const m = between(last, r.pose);
        tries.push({ matched: r.matched, inBox: r.inBox, error: r.error, angle: m.angle, move: m.move });
        if (r.matched >= MIN_MATCHED && r.matched >= 0.35 * r.inBox && r.error < 0.006 && m.angle < 0.45 && m.move < 0.12) {
          got = r;
          break;
        }
      }
      // (the device's own place for it, when the depth alone didn't fit: its tracking is sound where the depth is thin)
      if (!got && told) got = { pose: told };
      if (onFrame) onFrame({ k, ok: !!got, tries, pose: got ? got.pose : null });
      if (!got) lost++;
      else {
        integrate(V, F, got.pose, keepFor(F));
        before = last;
        last = got.pose;
        used++;
        maps = raycast(V, last, half(F));
      }
      onProgress({ stage: "scan", progress: 0.85 * ((k + 1) / frames.length), message: `Fusing the depth pictures: ${k + 1} of ${frames.length}${lost ? ` (${lost} lost: too far from the last)` : ""}` });
      await pause();
    }
    if (used < Math.min(5, frames.length)) {
      // (most pictures' middles without a depth: the object wasn't measured, however slowly it was filmed (the user,
      // 2026-12-05: "even though i did go slowly", the OAK under 30 cm away))
      const middle = shares.slice().sort((a, b) => a - b)[Math.floor(shares.length / 2)];
      throw new Error(middle < 0.25
        ? `The depth camera measured too little of the object (${Math.round(100 * middle)}% of the middle of its pictures): it was nearer than it measures, or the object is too dark or plain. Film it from 20 to 50 cm away (an OAK-D measures from about 20 cm).`
        : `The camera's moves couldn't be followed from its depth (${used} of ${frames.length} pictures followed): it moved too far between depth pictures. Go slower, keeping the object in the middle.`);
    }
    halt();
    onProgress({ stage: "mesh", progress: 0.88, message: "Making its surface a mesh…" });
    await pause();
    // Stood as it stood: up the table's up (the camera's up without one), its front towards the first picture's camera.
    const up = table ? table.n : upHint || [0, -1, 0];
    const mesh = bigPieces(cutSupport(surfaceNets(V), up, V.voxel));
    if (!mesh.idx.length) throw new Error("No surface came out of the depth pictures: film the object from nearer (about half a metre).");
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const flat = (v) => {
      const s = dot(v, up), f = [v[0] - s * up[0], v[1] - s * up[1], v[2] - s * up[2]], l = Math.hypot(...f);
      return l > 1e-6 ? f.map((x) => x / l) : null;
    };
    const front = flat(box.centre.map((x) => -x)) || flat([0, 1, 0]) || flat([0, 0, -1]);
    const right = [up[1] * front[2] - up[2] * front[1], up[2] * front[0] - up[0] * front[2], up[0] * front[1] - up[1] * front[0]];
    const nv = mesh.pos.length / 3;
    const positions = new Float32Array(3 * nv), normals = new Float32Array(3 * nv), colours = new Float32Array(3 * nv);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nv; i++) {
      const p = [mesh.pos[3 * i], mesh.pos[3 * i + 1], mesh.pos[3 * i + 2]], n = [mesh.nor[3 * i], mesh.nor[3 * i + 1], mesh.nor[3 * i + 2]];
      const q = [dot(right, p), dot(up, p), dot(front, p)];
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], q[a]);
        hi[a] = Math.max(hi[a], q[a]);
      }
      positions.set(q, 3 * i);
      normals.set([dot(right, n), dot(up, n), dot(front, n)], 3 * i);
      colours.set([linear(mesh.col[3 * i]), linear(mesh.col[3 * i + 1]), linear(mesh.col[3 * i + 2])], 3 * i);
    }
    const mid = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
    for (let i = 0; i < nv; i++) for (let a = 0; a < 3; a++) positions[3 * i + a] -= mid[a];
    return {
      positions, normals, colours, indices: Uint32Array.from(mesh.idx),
      size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], used, lost, table: !!table, voxel: V.voxel,
    };
  }

  // The mesh as a three.js object (vertex colours: linear, as glTF keeps them).
  function toObject(m) {
    const T = global.THREE;
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(m.positions, 3));
    g.setAttribute("normal", new T.BufferAttribute(m.normals, 3));
    g.setAttribute("color", new T.BufferAttribute(m.colours, 3));
    g.setIndex(new T.BufferAttribute(m.indices, 1));
    const mesh = new T.Mesh(g, new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 }));
    mesh.name = "Depth scan";
    return mesh;
  }

  async function fuse(frames, options = {}) {
    const m = await fuseMesh(frames, options);
    (options.onProgress || (() => {}))({ stage: "write", progress: 0.95, message: "Writing the model…" });
    await pause();
    const object = toObject(m);
    const scene = new global.THREE.Scene();
    scene.add(object);
    const glb = await global.ModelImport.toGlb(scene);
    object.geometry.dispose();
    object.material.dispose();
    const cm = (v) => (v * 100).toFixed(1);
    return {
      glb, source: "depth-scan", metresPerUnit: 1, size: m.size, used: m.used, lost: m.lost,
      note: `${m.used} of ${frames.length} depth pictures fused; ${cm(m.size[0])} × ${cm(m.size[1])} × ${cm(m.size[2])} cm (wide × high × deep), measured by the camera.${m.table ? "" : " No table was found under it, so its up is the camera's."}`,
    };
  }

  // (parts: for the checks)
  global.ModelScan = { fuse, fuseMesh, toObject, parts: { prepare, keepOf, findTable, objectRegion, boxOf, volume, integrate, raycast, track, between, invert, compose, identity, surfaceNets, cutSupport, bigPieces, smallestEigenvector } };
})(typeof window !== "undefined" ? window : globalThis);
