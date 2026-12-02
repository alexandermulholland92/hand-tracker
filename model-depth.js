/**
 * model-depth.js — an OAK camera's depth (its depth pictures, lined up with its colour picture: oak_bridge.py
 * --depth-frames) for 3D models (the user, 2026-12-01: "Utilize the oak cameras depth sensor for better measurements"):
 * a model lined up with the real object by itself (lineUp: the model's surface fitted to what the camera measures),
 * and the shared pieces of scanning with depth and a built model's real size.
 *
 *   const frame = await ModelDepth.grab(widest, id)   -> { w, h, fx, fy, cx, cy, u, depth (Uint16Array, mm), colour (Blob) }
 *   const frame = await ModelDepth.grabKinect(widest, id)   -> the same from a Kinect running here (Xbox One or 360)
 *   ModelDepth.canReachRigs()  -> whether this app reaches remote recording's computers (the computer apps, the phone apps)
 *   await ModelDepth.rigCameras()   -> [{ rig ("pi:47821"), i, name, kinect }]: the depth cameras (OAK cameras and
 *        Kinects) running on the computers remote.html remembers
 *   const frame = await ModelDepth.grabRig(rig, i, widest)   -> as grab's: that rig's camera i's (its GET /api/depth)
 *   ModelDepth.points(frame, { step, near, far, box })  -> Float32Array of x, y, z (metres, the camera's space)
 *   ModelDepth.surface(object, count)                   -> { points, normals } (Float32Arrays, the model's own units)
 *   ModelDepth.horn(from, to, { scale })                -> { scale, quaternion, position, error } (to ≈ R (s from) + t)
 *   await ModelDepth.lineUp(object, placement, frame, { metresPerUnit, onProgress })
 *        -> { placement, error (m: the fitted surface's average distance), share (of its seen points fitted) }
 * The camera's space: metres, x right, y down, z away from the camera (Hand3D's "Real size", model-place.js's).
 */

(function (global) {
  const desktop = global.desktop || null;

  async function grab(widest = 320, id = null) {
    if (!desktop || !desktop.oak || !desktop.oak.depth) throw new Error("Depth pictures come from an OAK camera in the computer apps.");
    return unpack(await desktop.oak.depth(widest, id));
  }
  // A Kinect's (Xbox One or Xbox 360) the same way: one running in the computer app (the user, 2026-12-02: "Make sure
  // it works with the Kinect too"), its depth map lined up with its picture (electron/main.js kinectDepth).
  async function grabKinect(widest = 320, id) {
    if (!desktop || !desktop.kinect || !desktop.kinect.depth) throw new Error("A Kinect's depth comes from the computer apps.");
    return unpack(await desktop.kinect.depth(widest, id));
  }
  function unpack(d) {
    const bytes = d.depth instanceof Uint8Array ? d.depth : new Uint8Array(d.depth);
    const depth = new Uint16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    return { ...d, depth, colour: d.colour ? new Blob([d.colour], { type: "image/jpeg" }) : null };
  }

  // The depth picture's points in the camera's space (metres), every step-th pixel, within near..far (metres) and,
  // given box = [x0, y0, x1, y1] (its pixels), inside it.
  function points(frame, { step = 2, near = 0.12, far = 3, box = null } = {}) {
    const { w, h, fx, fy, cx, cy, depth } = frame;
    const [x0, y0, x1, y1] = box ? box.map((v, i) => Math.max(0, Math.min(i % 2 ? h : w, Math.round(v)))) : [0, 0, w, h];
    const out = [];
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const z = depth[y * w + x] / 1000;
        if (!(z >= near && z <= far)) continue;
        out.push(((x - cx) / fx) * z, ((y - cy) / fy) * z, z);
      }
    }
    return Float32Array.from(out);
  }

  // Points spread over the model's surface (by its triangles' areas), with each one's face normal; a point cloud's
  // own points (no normals). In the model's own units.
  function surface(object, count = 2000) {
    const T = global.THREE;
    object.updateMatrixWorld(true);
    const tris = [];
    const pts = [];
    let total = 0;
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), n = new T.Vector3(), e1 = new T.Vector3(), e2 = new T.Vector3();
    // (in the object's own space: its top's moves undone, its parts' kept)
    const inv = new T.Matrix4().copy(object.matrixWorld).invert();
    object.traverse((o) => {
      const g = o.geometry;
      if (!g || !g.getAttribute || !g.getAttribute("position")) return;
      const m = new T.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      const pos = g.getAttribute("position");
      if (o.isPoints) {
        for (let i = 0; i < pos.count; i++) pts.push(new T.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m));
        return;
      }
      if (!o.isMesh) return;
      const idx = g.index;
      const nTri = (idx ? idx.count : pos.count) / 3;
      for (let i = 0; i < nTri; i++) {
        const ia = idx ? idx.getX(3 * i) : 3 * i, ib = idx ? idx.getX(3 * i + 1) : 3 * i + 1, ic = idx ? idx.getX(3 * i + 2) : 3 * i + 2;
        a.fromBufferAttribute(pos, ia).applyMatrix4(m);
        b.fromBufferAttribute(pos, ib).applyMatrix4(m);
        c.fromBufferAttribute(pos, ic).applyMatrix4(m);
        n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
        const area = n.length() / 2;
        if (!(area > 0)) continue;
        total += area;
        tris.push({ a: a.clone(), b: b.clone(), c: c.clone(), n: n.clone().normalize(), cum: total });
      }
    });
    const P = [], N = [];
    if (tris.length) {
      let seed = 12345;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      for (let k = 0; k < count; k++) {
        const r = rnd() * total;
        let lo = 0, hi = tris.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (tris[mid].cum < r) lo = mid + 1;
          else hi = mid;
        }
        const t = tris[lo];
        let u = rnd(), v = rnd();
        if (u + v > 1) {
          u = 1 - u;
          v = 1 - v;
        }
        const p = t.a.clone().addScaledVector(e1.subVectors(t.b, t.a), u).addScaledVector(e2.subVectors(t.c, t.a), v);
        P.push(p.x, p.y, p.z);
        N.push(t.n.x, t.n.y, t.n.z);
      }
      return { points: Float32Array.from(P), normals: Float32Array.from(N) };
    }
    const step = Math.max(1, Math.floor(pts.length / count));
    for (let i = 0; i < pts.length; i += step) P.push(pts[i].x, pts[i].y, pts[i].z);
    return { points: Float32Array.from(P), normals: null };
  }

  // The nearest of a set of points, by a grid of cells as big as the farthest it's looked for.
  function grid(pts, cell) {
    const map = new Map();
    const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    for (let i = 0; i < pts.length; i += 3) {
      const k = key(pts[i], pts[i + 1], pts[i + 2]);
      let list = map.get(k);
      if (!list) map.set(k, (list = []));
      list.push(i);
    }
    return {
      nearest(x, y, z, within) {
        const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
        let best = -1, bd = within * within;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
          const list = map.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!list) continue;
          for (const i of list) {
            const ex = pts[i] - x, ey = pts[i + 1] - y, ez = pts[i + 2] - z;
            const d = ex * ex + ey * ey + ez * ez;
            if (d < bd) {
              bd = d;
              best = i;
            }
          }
        }
        return best;
      },
    };
  }

  // The eigenvector of a symmetric 4 x 4 matrix's largest eigenvalue (Jacobi's method).
  function largestEigenvector(M) {
    const a = M.map((r) => r.slice());
    const v = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0;
      for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] * a[p][q];
      if (off < 1e-24) break;
      for (let p = 0; p < 4; p++) {
        for (let q = p + 1; q < 4; q++) {
          if (Math.abs(a[p][q]) < 1e-30) continue;
          const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
          const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const c = 1 / Math.sqrt(t * t + 1), s = t * c;
          for (let k = 0; k < 4; k++) {
            const akp = a[k][p], akq = a[k][q];
            a[k][p] = c * akp - s * akq;
            a[k][q] = s * akp + c * akq;
          }
          for (let k = 0; k < 4; k++) {
            const apk = a[p][k], aqk = a[q][k];
            a[p][k] = c * apk - s * aqk;
            a[q][k] = s * apk + c * aqk;
          }
          for (let k = 0; k < 4; k++) {
            const vkp = v[k][p], vkq = v[k][q];
            v[k][p] = c * vkp - s * vkq;
            v[k][q] = s * vkp + c * vkq;
          }
        }
      }
    }
    let best = 0;
    for (let i = 1; i < 4; i++) if (a[i][i] > a[best][best]) best = i;
    return [v[0][best], v[1][best], v[2][best], v[3][best]];
  }

  // Horn's closed-form fit: to ≈ R (s from) + t, s fitted too when scale (else 1). from, to: flat x, y, z arrays.
  function horn(from, to, { scale = true } = {}) {
    const n = Math.min(from.length, to.length) / 3;
    if (n < 3) return null;
    const ca = [0, 0, 0], cb = [0, 0, 0];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
      ca[k] += from[3 * i + k] / n;
      cb[k] += to[3 * i + k] / n;
    }
    let sa = 0, sb = 0;
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < n; i++) {
      const A = [0, 1, 2].map((k) => from[3 * i + k] - ca[k]), B = [0, 1, 2].map((k) => to[3 * i + k] - cb[k]);
      sa += A[0] * A[0] + A[1] * A[1] + A[2] * A[2];
      sb += B[0] * B[0] + B[1] * B[1] + B[2] * B[2];
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += A[r] * B[c];
    }
    if (sa < 1e-20) return null;
    const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
    const [w, x, y, z] = largestEigenvector([
      [xx + yy + zz, yz - zy, zx - xz, xy - yx],
      [yz - zy, xx - yy - zz, xy + yx, zx + xz],
      [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
      [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
    ]);
    const T = global.THREE;
    const q = new T.Quaternion(x, y, z, w).normalize();
    // (the scale: how the matched points' spread compares, along the turn)
    let s = 1;
    if (scale) {
      let dot = 0;
      const v = new T.Vector3();
      for (let i = 0; i < n; i++) {
        v.set(from[3 * i] - ca[0], from[3 * i + 1] - ca[1], from[3 * i + 2] - ca[2]).applyQuaternion(q);
        dot += v.x * (to[3 * i] - cb[0]) + v.y * (to[3 * i + 1] - cb[1]) + v.z * (to[3 * i + 2] - cb[2]);
      }
      s = dot / sa;
    }
    const t = new T.Vector3().fromArray(cb).sub(new T.Vector3().fromArray(ca).multiplyScalar(s).applyQuaternion(q));
    return { scale: s, quaternion: q.toArray(), position: t.toArray() };
  }

  // The measured points in front of what's behind the object (the table or wall: the plane most of them lie on, found
  // by RANSAC): those more than `front` nearer the camera than it. All of them when that leaves too few (the object
  // itself fills the view, say).
  function objectPoints(target, { front = 0.008, tries = 200 } = {}) {
    const n = target.length / 3;
    if (n < 60) return target;
    let seed = 99;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let best = null;
    for (let k = 0; k < tries; k++) {
      const [a, b, c] = [0, 1, 2].map(() => 3 * Math.floor(rnd() * n));
      const u = [target[b] - target[a], target[b + 1] - target[a + 1], target[b + 2] - target[a + 2]];
      const v = [target[c] - target[a], target[c + 1] - target[a + 1], target[c + 2] - target[a + 2]];
      let nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      nx /= len, ny /= len, nz /= len;
      // (turned to face the camera: its normal towards the camera's side)
      let d = -(nx * target[a] + ny * target[a + 1] + nz * target[a + 2]);
      if (d < 0) nx = -nx, ny = -ny, nz = -nz, d = -d;
      let on = 0;
      for (let i = 0; i < target.length; i += 7 * 3) if (Math.abs(nx * target[i] + ny * target[i + 1] + nz * target[i + 2] + d) < 0.004) on++;
      if (!best || on > best.on) best = { on, nx, ny, nz, d };
    }
    if (!best) return target;
    const out = [];
    for (let i = 0; i < target.length; i += 3) {
      // (a point the camera's side of the plane: its distance from it, positive towards the camera)
      if (best.nx * target[i] + best.ny * target[i + 1] + best.nz * target[i + 2] + best.d > front) out.push(target[i], target[i + 1], target[i + 2]);
    }
    return out.length >= Math.max(60, n * 0.03) ? Float32Array.from(out) : target;
  }

  // Iterative closest points: the model's surface points (its units) moved onto the camera's measured points (metres),
  // from a starting placement. Only the model's points facing the camera are matched (the camera sees no others), each
  // to its nearest measured point within a reach that narrows as it settles; with both, the measured points are also
  // matched to the model's nearest seen point (so a model fitted with its size grows to cover the object, rather than
  // shrinking into its nearest corner). -> { placement, error, share }
  function icp(model, normals, target, start, { iterations = 30, scale = false, reach = 0.04, settle = 0.008, maxPoints = 1500, both = false } = {}) {
    const T = global.THREE;
    const g = grid(target, reach);
    let s = start.scale, q = new T.Quaternion().fromArray(start.quaternion), t = new T.Vector3().fromArray(start.position);
    const n = model.length / 3;
    const every = Math.max(1, Math.floor(n / maxPoints));
    const tEvery = Math.max(1, Math.floor(target.length / 3 / maxPoints));
    const p = new T.Vector3(), nn = new T.Vector3();
    let error = Infinity, share = 0;
    for (let it = 0; it < iterations; it++) {
      const within = reach + (settle - reach) * Math.min(1, it / Math.max(1, iterations * 0.6));
      const from = [], to = [];
      const seenAt = [], seenIdx = [];
      let seen = 0, sum = 0, matched = 0;
      for (let i = 0; i < n; i += every) {
        p.set(model[3 * i], model[3 * i + 1], model[3 * i + 2]).multiplyScalar(s).applyQuaternion(q).add(t);
        if (normals) {
          nn.set(normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]).applyQuaternion(q);
          if (nn.dot(p) > -0.05 * p.length()) continue; // (facing away from the camera)
        }
        seen++;
        if (both) {
          seenAt.push(p.x, p.y, p.z);
          seenIdx.push(i);
        }
        const j = g.nearest(p.x, p.y, p.z, within);
        if (j < 0) continue;
        matched++;
        from.push(model[3 * i], model[3 * i + 1], model[3 * i + 2]);
        to.push(target[j], target[j + 1], target[j + 2]);
        sum += Math.hypot(target[j] - p.x, target[j + 1] - p.y, target[j + 2] - p.z);
      }
      if (both && seenAt.length) {
        const mg = grid(seenAt, within);
        for (let j = 0; j < target.length; j += 3 * tEvery) {
          const k = mg.nearest(target[j], target[j + 1], target[j + 2], within);
          if (k < 0) continue;
          const i = seenIdx[k / 3];
          from.push(model[3 * i], model[3 * i + 1], model[3 * i + 2]);
          to.push(target[j], target[j + 1], target[j + 2]);
        }
      }
      const pairs = from.length / 3;
      share = seen ? matched / seen : 0;
      error = matched ? sum / matched : Infinity;
      if (pairs < 12) break;
      let fit;
      if (scale) fit = horn(from, to, { scale: true });
      else {
        const scaled = from.map((v) => v * s);
        fit = horn(scaled, to, { scale: false });
        if (fit) fit.scale = s;
      }
      if (!fit) break;
      if (scale) fit.scale = Math.min(start.scale * 2, Math.max(start.scale / 2, fit.scale));
      const moved = t.distanceTo(new T.Vector3().fromArray(fit.position));
      s = fit.scale;
      q = new T.Quaternion().fromArray(fit.quaternion);
      t = new T.Vector3().fromArray(fit.position);
      if (it > iterations * 0.6 && moved < 1e-5) break;
    }
    return { placement: { position: t.toArray(), quaternion: q.toArray(), scale: s }, error, share };
  }

  // The model lined up with what the camera measures, by itself: started from where it is (and turned a twelfth at a
  // time about the camera's up, and upside down, the best kept), its surface fitted to the measured points near it.
  // Its real size kept when it's known (metresPerUnit), else fitted too.
  async function lineUp(object, placement, frame, { metresPerUnit = null, onProgress = () => {}, turns = 12 } = {}) {
    const T = global.THREE;
    const { points: model, normals } = surface(object, 2500);
    if (!model.length) throw new Error("The model has nothing to line up (no surface).");
    // Where the model is now, in the depth picture: its bounds' corners projected, widened by half; the measured
    // points there, and at about its distance.
    const box = new T.Box3();
    const p = new T.Vector3();
    for (let i = 0; i < model.length; i += 3) box.expandByPoint(p.set(model[i], model[i + 1], model[i + 2]));
    const size = box.getSize(new T.Vector3()).length() * (metresPerUnit || placement.scale);
    const centre = box.getCenter(new T.Vector3()).multiplyScalar(placement.scale).applyQuaternion(new T.Quaternion().fromArray(placement.quaternion)).add(new T.Vector3().fromArray(placement.position));
    const px = frame.fx * (centre.x / centre.z) + frame.cx, py = frame.fy * (centre.y / centre.z) + frame.cy;
    const half = (1.5 * size * frame.fx) / Math.max(0.1, centre.z);
    const region = centre.z > 0 ? [px - half, py - half, px + half, py + half] : null;
    let target = points(frame, { step: 1, near: Math.max(0.1, centre.z - size * 1.5), far: centre.z + size * 1.5, box: region });
    if (target.length < 3 * 50) target = points(frame, { step: 2 });
    if (target.length < 3 * 50) throw new Error("The camera measured too little there: is the object in its view, 15 cm to 3 m away?");
    // (the object's own points: not the table or wall behind it)
    target = objectPoints(target);
    // (the measured points' middle: where the turned starts begin)
    const mid = [0, 0, 0];
    for (let i = 0; i < target.length; i += 3) for (let k = 0; k < 3; k++) mid[k] += target[i + k] / (target.length / 3);
    const base = new T.Quaternion().fromArray(placement.quaternion);
    const s0 = metresPerUnit || placement.scale;
    const starts = [];
    for (const flip of [false, true]) {
      for (let k = 0; k < turns; k++) {
        const turn = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), (2 * Math.PI * k) / turns);
        const q = turn.multiply(base.clone());
        if (flip) q.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI));
        // (its middle on the measured points' middle)
        const c = box.getCenter(new T.Vector3()).multiplyScalar(s0).applyQuaternion(q);
        starts.push({ position: [mid[0] - c.x, mid[1] - c.y, mid[2] - c.z], quaternion: q.toArray(), scale: s0 });
      }
    }
    starts.unshift({ ...placement, scale: s0 }); // (where it was first: when it was nearly right)
    // (a scan's faces aren't always turned outwards: its normals as they are, and turned round if those fit badly)
    const sides = normals ? [normals, normals.map((v) => -v)] : [null];
    let best = null;
    for (const [side, ns] of sides.entries()) {
      if (side && best && best.share >= 0.35) break;
      for (const [k, start] of starts.entries()) {
        const r = icp(model, ns, target, start, { iterations: 14, scale: false, reach: Math.max(0.02, size * 0.25), settle: Math.max(0.006, size * 0.05), maxPoints: 500 });
        const score = r.error / Math.max(0.05, r.share);
        if (!best || score < best.score) best = { ...r, score, normals: ns };
        onProgress((side + (k + 1) / (starts.length + 1)) / sides.length);
        if (k % 4 === 3) await new Promise((res) => setTimeout(res, 0));
      }
    }
    // (its size fitted too when it isn't known: matched both ways, so it covers the object)
    const fine = icp(model, best.normals, target, best.placement, { iterations: metresPerUnit ? 40 : 80, scale: !metresPerUnit, both: !metresPerUnit,
      reach: Math.max(0.01, size * 0.08), settle: Math.max(0.003, size * 0.02), maxPoints: 2500 });
    onProgress(1);
    const pick = fine.error <= best.error * 1.5 ? fine : best;
    return { placement: pick.placement, error: pick.error, share: pick.share };
  }

  // ----- A rig's depth camera (an OAK camera or a Kinect): remote recording's computers (as remote.html keeps them, with their codes), reached
  // through the apps' own links (a website can't reach them): the computer apps' desktop.rig, the Android app's Remote,
  // the iPhone app's RigLink -----
  const RIGS = "hand-tracker-remote-computers", RIG_PORT = 47821;
  const cap = global.Capacitor;
  const native = !!(cap && (cap.isNativePlatform ? cap.isNativePlatform() : cap.platform && cap.platform !== "web"));
  const ios = native && typeof cap.getPlatform === "function" && cap.getPlatform() === "ios";
  const plugin = (name) => (typeof cap.registerPlugin === "function" ? cap.registerPlugin(name) : cap.Plugins && cap.Plugins[name]);
  const rigLink = desktop && desktop.rig ? null : native ? plugin(ios ? "RigLink" : "Remote") : null;
  const canReachRigs = () => !!((desktop && desktop.rig) || rigLink);
  // ("pi" or "pi:5000" -> "pi:47821" or "pi:5000"; "[fd7a::1]" kept bracketed)
  const rigAddress = (label) => (/:\d{1,5}$/.test(label) && !/^\[[^\]]*\]$/.test(label) ? label : `${label}:${RIG_PORT}`).toLowerCase();
  async function rigGet(rig, path) {
    let key = "";
    try {
      key = localStorage.getItem(`hand-tracker-remote-key:${rig}`) || "";
    } catch {}
    if (desktop && desktop.rig) {
      const r = await desktop.rig.request({ rig, path, method: "GET", body: null, key });
      return { status: r.status, bytes: r.body instanceof Uint8Array ? r.body : new Uint8Array(r.body || []) };
    }
    if (!rigLink) throw new Error("A rig's cameras are reached from the apps (a website can't reach them).");
    const r = await rigLink.rigRequest({ rig, path, method: "GET", body: "", key });
    return { status: r.status, bytes: Uint8Array.from(atob(r.body || ""), (c) => c.charCodeAt(0)) };
  }
  async function rigCameras() {
    let labels = [];
    try {
      const list = JSON.parse(localStorage.getItem(RIGS) || "[]");
      labels = Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
    } catch {}
    const found = await Promise.all(labels.map(async (label) => {
      const rig = rigAddress(label);
      try {
        const r = await rigGet(rig, "/api/state");
        if (r.status !== 200) return [];
        const s = JSON.parse(new TextDecoder().decode(r.bytes));
        // (its depth cameras: OAK cameras and Kinects)
        return (s.cameras || []).map((c, i) => (c && (c.oak || c.kinect) ? { rig, i: Number.isInteger(c.index) ? c.index : i, kinect: !!c.kinect, name: `${label}: ${c.label || c.name || `camera ${i + 1}`}` } : null)).filter(Boolean);
      } catch {
        return [];
      }
    }));
    return found.flat();
  }
  async function grabRig(rig, i, widest = 640) {
    const r = await rigGet(rig, `/api/depth?i=${Number(i)}&widest=${Math.round(widest)}`);
    if (r.status !== 200) {
      let why = "";
      try {
        why = JSON.parse(new TextDecoder().decode(r.bytes)).error || "";
      } catch {}
      throw new Error(why || `The rig answered ${r.status}.`);
    }
    const b = r.bytes, n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + n)));
    const at = 4 + n, bytes = b.slice(at, at + head.depthBytes); // (a copy: its own buffer, its 16-bit values aligned)
    const colour = b.subarray(at + head.depthBytes);
    return { ...head, depth: new Uint16Array(bytes.buffer, 0, head.depthBytes >> 1), colour: colour.length ? new Blob([colour], { type: "image/jpeg" }) : null };
  }

  global.ModelDepth = { grab, grabKinect, points, surface, horn, icp, lineUp, grid, objectPoints, canReachRigs, rigCameras, grabRig };
})(window);
