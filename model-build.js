/**
 * model-build.js — the ways this device can build a 3D model from pictures (model-capture.js's), and building with one
 * (3D Models' "Build a model", 2026-12-01):
 *   here     this computer, with COLMAP + OpenMVS (the computer apps: electron/photogrammetry.js; got first if need be)
 *   phone    this Android phone, with COLMAP + OpenMVS in the app itself (PhotogrammetryPlugin: their Android builds)
 *   pc:<rig> another computer's COLMAP + OpenMVS, the pictures sent to it (model-remote.js: its Hand Tracker, as a rig)
 *   apple    this Mac, with Apple's Object Capture (photogrammetry.js's engine "apple"; macOS 12 and later)
 *   cluster  a computer of Cluster's with COLMAP + OpenMVS, the pictures sent through Cluster (model-cluster.js): when no
 *            computer can be reached straight (the website, always)
 *   scan     a depth camera's depth pictures fused (an OAK camera's or a Kinect's: model-scan.js), on this device: quick,
 *            and its real size measured
 *   mat      pictures of the object on the printed marker mat (model-mat.js), on this device (any: phones and the
 *            website too): its real size from the mat
 *   web      COLMAP in the browser, then each picture's depth on the graphics card (model-mvs.js), on this device:
 *            any with WebGPU; its size set afterwards
 * The model comes back as a GLB, stood upright (COLMAP turns it so the pictures' up is up; a scan stands as it stood),
 * its bottom's middle at the origin, in the units the builder worked in: a scan's in metres; COLMAP's real size known
 * when its pictures came with an OAK camera's depth (metresPerUnit), else set in 3D Models.
 *
 *   await ModelBuild.ways()   -> [{ id, label, ready, why }]
 *   await ModelBuild.build(id, shots, { mode, onProgress, onId, splats })   -> { glb, source, metresPerUnit, note }
 *                             (splats: on a phone, Gaussian splats trained this many steps, Brush's, a mesh made
 *                             from them, both kept: model-splat.js)
 *   ModelBuild.cancel()
 */

(function (global) {
  const desktop = global.desktop || null;
  let running = null; // { way, id }
  let stopScan = false;

  // This Android phone's own COLMAP + OpenMVS (the app's Photogrammetry plugin, src/photogrammetry: the user, 2026-12-10,
  // "why can't phones make and render 3d models right from the app instead of colmap in this browser?"), as the
  // computer apps' desktop.photogrammetry, so they're built the same way: its pictures handed over one by one, the
  // model's files read from where the app wrote them.
  const capPg = (() => {
    const cap = global.Capacitor;
    const native = !!(cap && (cap.isNativePlatform ? cap.isNativePlatform() : cap.platform && cap.platform !== "web"));
    return native && cap.Plugins && cap.Plugins.Photogrammetry ? cap.Plugins.Photogrammetry : null;
  })();
  const phonePg = capPg && {
    tools: () => capPg.tools(),
    start: async () => (await capPg.start()).id,
    addImage: async (id, name, bytes) => {
      let s = "";
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      await capPg.addImage({ id, name, data: btoa(s) });
    },
    build: async (id, engine, splats = 0) => {
      try {
        const r = await capPg.build({ id, splats });
        if (!r.ok) return r;
        const read = async (path, what) => {
          const res = await fetch(global.Capacitor.convertFileSrc(`file://${path}`));
          if (!res.ok) throw new Error(`Couldn't read ${what} from the app (${res.status}).`);
          return res.arrayBuffer();
        };
        // (a splat build: Brush's splats and COLMAP's cameras they were trained from)
        if (r.splats) return { ...r, splats: await read(r.splats, "the splats"), cameras: await read(r.cameras, "COLMAP's cameras"), views: await read(r.views, "COLMAP's pictures' places") };
        const files = [];
        for (const f of r.files) {
          const res = await fetch(global.Capacitor.convertFileSrc(`file://${f.path}`));
          if (!res.ok) throw new Error(`Couldn't read ${f.name} from the app (${res.status}).`);
          files.push({ name: f.name, data: new Uint8Array(await res.arrayBuffer()) });
        }
        return { ...r, files };
      } finally {
        capPg.finish({ id }).catch(() => {});
      }
    },
    cancel: (id) => capPg.cancel({ id }),
    onProgress: (cb) => {
      const h = capPg.addListener("progress", cb);
      return () => Promise.resolve(h).then((x) => x && x.remove());
    },
  };

  async function ways() {
    const out = [];
    const n = global.ModelCapture ? global.ModelCapture.depthFrames().length : 0;
    if (global.ModelMat && global.AR) out.push({ id: "mat", label: "This device, on the printed marker mat", ready: true, why: "" });
    // (WebGPU only the processor's, a Raspberry Pi's: the browser builder works, slowly, and another computer's are
    // offered first; the user, 2026-12-02: "Both")
    const slowWeb = global.ModelMvs && global.ModelMvs.slow ? await global.ModelMvs.slow() : false;
    if (global.ModelMvs) {
      const why = global.ModelMvs.ready();
      out.push({ id: "web", label: slowWeb ? "This device, with COLMAP in the browser (slow here: its processor does the graphics card's work)" : "This device, with COLMAP in the browser (its graphics card)", ready: !why, why });
    }
    // (a depth camera here or on a rig, or this phone's own depth: model-ar.js)
    const phone = global.ModelAR ? await global.ModelAR.canScan().catch(() => null) : null;
    if (global.ModelScan && global.ModelCapture && (n || phone || (desktop && (desktop.oak || desktop.kinect)) || (global.ModelDepth && global.ModelDepth.canReachRigs()))) {
      // (on a phone, named as this phone's: the user, 2026-12-04, saw no way to build on the phone itself beside the
      // mat and COLMAP; it's built on the phone, from the scan made with "This phone's AR depth" under Film with)
      const onPhone = phone && !(desktop && (desktop.oak || desktop.kinect));
      const label = onPhone
        ? phone === "android-app" ? "This phone, from its depth scan (ARCore, real size)" : "This phone, from its depth scan (WebXR, real size)"
        : "A depth scan (the depth camera's depth, here)";
      const why = n ? "too few depth pictures" : onPhone
        ? `scan first: choose "${phone === "android-app" ? "This phone's AR depth" : "This phone's depth"}" in step 2, then Film it`
        : `film with a depth camera first: an OAK-D or a Kinect${phone ? ", or this phone's own depth" : ""}`;
      out.push({ id: "scan", label, ready: n >= 5, why });
    }
    if (desktop && desktop.photogrammetry) {
      const t = await desktop.photogrammetry.tools().catch(() => ({ ready: false, why: "the computer app couldn't say" }));
      out.push({
        id: "here",
        label: t.ready ? "This computer (COLMAP + OpenMVS)" : t.canGet ? "This computer (COLMAP + OpenMVS: downloaded first)" : "This computer (COLMAP + OpenMVS)",
        ready: t.ready || !!t.canGet,
        why: t.ready || t.canGet ? "" : t.why,
      });
      if (t.apple) out.push({ id: "apple", label: "This Mac (Apple's Object Capture)", ready: true, why: "" });
    }
    if (phonePg) {
      const t = await phonePg.tools().catch(() => ({ ready: false, why: "the app couldn't say" }));
      // (splats: Brush in the app too, 64-bit phones' builds)
      out.push({ id: "phone", label: "This phone (COLMAP + OpenMVS, in the app)", ready: !!t.ready, why: t.ready ? "" : t.why, splats: !!t.splats });
    }
    // Another computer's COLMAP + OpenMVS, the pictures sent to it straight (model-remote.js: remote recording's saved
    // computers whose Hand Tracker builds models)
    if (global.ModelRemote && global.ModelRemote.canReach()) {
      for (const c of await global.ModelRemote.computers().catch(() => [])) out.push({ id: `pc:${c.rig}`, label: `On ${c.name} (${c.apple ? "Apple's Object Capture" : "COLMAP + OpenMVS"})`, ready: c.ready, why: c.why });
    }
    // ...else through Cluster (the user's "straight to this PC when it can be reached, through Cluster otherwise")
    if (global.ModelCluster && !out.some((w) => /^pc:/.test(w.id) && w.ready)) {
      const c = await global.ModelCluster.ready().catch(() => ({ ok: false, why: "" }));
      if (c.ok || c.why) out.push({ id: "cluster", label: `Through Cluster${c.builders && c.builders.length ? `, on ${c.builders.join(" or ")}` : ""} (COLMAP + OpenMVS)`, ready: !!c.ok, why: c.why });
    }
    if (slowWeb) {
      const away = (w) => w.ready && (/^pc:/.test(w.id) || w.id === "cluster");
      return [...out.filter(away), ...out.filter((w) => !away(w))];
    }
    return out;
  }

  // A COLMAP + OpenMVS build's OBJ, MTL and pictures (r: photogrammetry.js's, here or on another computer) made one GLB,
  // stood up, the table it stood on left out (when its up is known), with what to say about it.
  async function fromColmap(r, onProgress, id) {
    const made = await global.ModelImport.fromFiles(r.files.map((f) => ({ name: f.name, data: f.data })));
    global.ModelView.release(made.object);
    const stood = await stand(made.glb, r.upright);
    onProgress({ id, stage: "base", progress: 0.99, message: "Leaving out the table it stood on…" });
    const cut = r.upright ? await cutBase(stood, r.metresPerUnit).catch(() => null) : null;
    const real = r.metresPerUnit ? ` Its real size from the camera's depth (${r.realPoints} points measured, within ${Math.max(1, Math.round((r.realSpread || 0) * 100))}%).` : "";
    return { glb: cut || stood, source: "colmap", metresPerUnit: r.metresPerUnit || null, note: `${r.registered} of ${r.images} pictures used, in ${Math.round(r.seconds / 60) || 1} min.${real}${cut ? " The table it stood on was left out." : ""}` };
  }

  // ----- A GLB moved as a whole: a new top node around its scene's nodes (nothing else in it touched) -----
  function readGlb(buf) {
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("That isn't a GLB.");
    let at = 12, json = null, bin = null;
    while (at < buf.byteLength) {
      const len = dv.getUint32(at, true), type = dv.getUint32(at + 4, true);
      const chunk = buf.slice(at + 8, at + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
      else if (type === 0x004e4942) bin = chunk;
      at += 8 + len;
    }
    return { json, bin };
  }
  function writeGlb(json, bin) {
    const enc = new TextEncoder().encode(JSON.stringify(json));
    const jlen = Math.ceil(enc.length / 4) * 4, blen = bin ? Math.ceil(bin.byteLength / 4) * 4 : 0;
    const total = 12 + 8 + jlen + (bin ? 8 + blen : 0);
    const out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jlen, true);
    dv.setUint32(16, 0x4e4f534a, true);
    out.fill(0x20, 20, 20 + jlen);
    out.set(enc, 20);
    if (bin) {
      dv.setUint32(20 + jlen, blen, true);
      dv.setUint32(24 + jlen, 0x004e4942, true);
      out.set(new Uint8Array(bin), 28 + jlen);
    }
    return out.buffer;
  }
  function wrapGlb(buf, { rotation = [0, 0, 0, 1], translation = [0, 0, 0] }) {
    const { json, bin } = readGlb(buf);
    const scene = json.scenes[json.scene || 0];
    json.nodes = json.nodes || [];
    json.nodes.push({ name: "upright", rotation, translation, children: scene.nodes || [] });
    scene.nodes = [json.nodes.length - 1];
    return writeGlb(json, bin);
  }

  // The built model stood up (COLMAP's up is its pictures' down: half a turn about x) with its bottom's middle at the
  // origin.
  async function stand(glb, upright, out = null) {
    const T = global.THREE;
    const rotation = upright ? [1, 0, 0, 0] : [0, 0, 0, 1];
    const turned = await global.ModelView.load(wrapGlb(glb, { rotation }));
    const box = global.ModelView.box(turned);
    global.ModelView.release(turned);
    const translation = box.isEmpty() ? [0, 0, 0] : (() => { const c = box.getCenter(new T.Vector3()); return [-c.x, -box.min.y, -c.z]; })();
    // (out.matrix: where it moved what was in the GLB, for anything to be moved with it: a splat build's splats)
    if (out) out.matrix = new T.Matrix4().compose(new T.Vector3(...translation), new T.Quaternion(...rotation), new T.Vector3(1, 1, 1));
    // (the translation is applied after the turn: the turned bounds' bottom middle moved to the origin)
    return wrapGlb(glb, { rotation, translation });
  }

  // The table (or board, or turntable) it was filmed on: the biggest flat surface facing roughly up with the rest of the
  // model above it, reaching past it (so never a flat object's own side or top) — the model stood on it (its up made
  // the table's: COLMAP's upright, from the pictures' tilt, can be several degrees off) and it cut away with what's
  // below it and a little above it (4 mm at its real size, else 1% of the model's size), the rest stood with its
  // bottom's middle at the origin. Of what's left, only the object's own piece and those near it: the table's edge can
  // reach other things (the user's board filmed on the marker mat on a bed, 2026-12-06: a fold of the bed 15 cm away
  // came out with it, as big as the board). -> a GLB, or null when there's no such surface.
  // A geometry (not indexed) cut along a plane: each corner's height above it given (h); the triangles above it kept,
  // those crossing it cut along it (their corners there: the other values, normals, texture places, colours, taken
  // between their ends'), each part keeping its material (its group). -> a new geometry.
  function clipAbove(src, h) {
    const T = global.THREE;
    const names = Object.keys(src.attributes);
    const out = Object.fromEntries(names.map((n) => [n, []]));
    const emit = (corners) => {
      for (const n of names) {
        const arr = src.attributes[n].array, sz = src.attributes[n].itemSize;
        for (const { i, j, t } of corners) for (let k = 0; k < sz; k++) out[n].push(arr[i * sz + k] + (arr[j * sz + k] - arr[i * sz + k]) * t);
      }
    };
    const count = src.getAttribute("position").count;
    const groups = src.groups.length ? src.groups : [{ start: 0, count, materialIndex: 0 }];
    const made = [];
    for (const grp of groups) {
      const from = out.position.length / 3;
      for (let k = grp.start; k + 2 < Math.min(count, grp.start + grp.count); k += 3) {
        const c = [k, k + 1, k + 2];
        const up = c.filter((i) => h[i] > 0).length;
        if (up === 3) emit(c.map((i) => ({ i, j: i, t: 0 })));
        else if (up) {
          // round its edges: the corners above, and where an edge crosses (3 or 4 points, in its own order)
          const poly = [];
          for (let e = 0; e < 3; e++) {
            const i = c[e], j = c[(e + 1) % 3];
            if (h[i] > 0) poly.push({ i, j: i, t: 0 });
            if (h[i] > 0 !== h[j] > 0) poly.push({ i, j, t: h[i] / (h[i] - h[j]) });
          }
          for (let q = 1; q + 1 < poly.length; q++) emit([poly[0], poly[q], poly[q + 1]]);
        }
      }
      made.push({ start: from, count: out.position.length / 3 - from, materialIndex: grp.materialIndex });
    }
    const g = new T.BufferGeometry();
    for (const n of names) {
      const attr = src.attributes[n];
      g.setAttribute(n, new T.BufferAttribute(new attr.array.constructor(out[n]), attr.itemSize, attr.normalized));
    }
    if (src.groups.length) for (const m of made) g.addGroup(m.start, m.count, m.materialIndex);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  async function cutBase(glb, metresPerUnit, known = null, out = null) {
    const T = global.THREE;
    const object = await global.ModelView.load(glb);
    try {
      object.updateMatrixWorld(true);
      const meshes = [];
      object.traverse((o) => o.isMesh && o.geometry && o.geometry.getAttribute("position") && meshes.push(o));
      // each triangle's middle, normal and area
      const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), n = new T.Vector3(), e = new T.Vector3();
      const mid = [], nor = [], area = [];
      const all = new T.Box3();
      for (const mesh of meshes) {
        const g = mesh.geometry, pos = g.getAttribute("position"), index = g.index, count = index ? index.count : pos.count;
        for (let k = 0; k + 2 < count; k += 3) {
          a.fromBufferAttribute(pos, index ? index.getX(k) : k).applyMatrix4(mesh.matrixWorld);
          b.fromBufferAttribute(pos, index ? index.getX(k + 1) : k + 1).applyMatrix4(mesh.matrixWorld);
          c.fromBufferAttribute(pos, index ? index.getX(k + 2) : k + 2).applyMatrix4(mesh.matrixWorld);
          all.expandByPoint(a).expandByPoint(b).expandByPoint(c);
          n.subVectors(b, a).cross(e.subVectors(c, a));
          const ar = n.length() / 2;
          mid.push((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
          if (ar > 0) n.divideScalar(2 * ar);
          nor.push(n.x, n.y, n.z);
          area.push(ar);
        }
      }
      const tris = area.length;
      if (tris < 50 || all.isEmpty()) return null;
      const size = all.getSize(new T.Vector3()).length();
      const tol = Math.max(size * 0.004, metresPerUnit ? 0.002 / metresPerUnit : 0);
      const onPlane = (i, pl) => Math.abs(pl.n[0] * mid[3 * i] + pl.n[1] * mid[3 * i + 1] + pl.n[2] * mid[3 * i + 2] + pl.d) < tol && pl.n[0] * nor[3 * i] + pl.n[1] * nor[3 * i + 1] + pl.n[2] * nor[3 * i + 2] > 0.85;
      // The table: known (the browser's builder finds it before it makes the mesh: { n, d } in the GLB's frame), or
      // found here
      const m = [0, 0, 0];
      let W = 0, best = null, plane = null;
      if (known) {
        best = plane = { n: known.n.slice(), d: known.d };
        for (let i = 0; i < tris; i++) {
          if (!onPlane(i, plane)) continue;
          for (let k = 0; k < 3; k++) m[k] += mid[3 * i + k] * area[i];
          W += area[i];
        }
        for (let k = 0; k < 3; k++) m[k] = W > 0 ? m[k] / W : -plane.d * plane.n[k]; // (none of it in the mesh: under the origin)
      }
      // RANSAC: planes through 3 triangles' middles, facing within 40° of up, scored by the area of the triangles on
      // them facing the same way; on a sample of the triangles
      const step = Math.max(1, Math.floor(tris / 6000));
      let seed = 3;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const P = (i) => [mid[3 * i], mid[3 * i + 1], mid[3 * i + 2]];
      for (let t = 0; !known && t < 400; t++) {
        const [p, q, r] = [0, 1, 2].map(() => P(Math.floor(rnd() * tris)));
        const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
        let nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
        const l = Math.hypot(nx, ny, nz);
        if (l < 1e-12) continue;
        nx /= l, ny /= l, nz /= l;
        if (ny < 0) nx = -nx, ny = -ny, nz = -nz;
        if (ny < Math.cos((40 * Math.PI) / 180)) continue;
        const d = -(nx * p[0] + ny * p[1] + nz * p[2]);
        let on = 0;
        for (let i = 0; i < tris; i += step) {
          if (Math.abs(nx * mid[3 * i] + ny * mid[3 * i + 1] + nz * mid[3 * i + 2] + d) < tol && nx * nor[3 * i] + ny * nor[3 * i + 1] + nz * nor[3 * i + 2] > 0.85) on += area[i];
        }
        if (!best || on > best.on) best = { on, n: [nx, ny, nz], d };
      }
      if (!best || (!known && !best.on)) return null;
      // fitted to its triangles (area-weighted: their middle, and the direction they spread least in)
      for (let i = 0; !known && i < tris; i++) {
        if (!onPlane(i, best)) continue;
        for (let k = 0; k < 3; k++) m[k] += mid[3 * i + k] * area[i];
        W += area[i];
      }
      if (!(W > 0) && !known) return null;
      for (let k = 0; !known && k < 3; k++) m[k] /= W;
      if (!known) {
        const C = new T.Matrix3(), cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
        for (let i = 0; i < tris; i++) {
          if (!onPlane(i, best)) continue;
          const q = [mid[3 * i] - m[0], mid[3 * i + 1] - m[1], mid[3 * i + 2] - m[2]];
          for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) cov[3 * r + k] += area[i] * q[r] * q[k];
        }
        C.set(...cov);
        // (the smallest eigenvector, by power iteration on (trace - C))
        const tr = cov[0] + cov[4] + cov[8];
        let u = new T.Vector3(...best.n);
        for (let it = 0; it < 60; it++) {
          const x = u.clone().applyMatrix3(C);
          u = new T.Vector3(tr * u.x - x.x, tr * u.y - x.y, tr * u.z - x.z).normalize();
        }
        if (u.y < 0) u.negate();
        plane = { n: u.toArray(), d: -(u.x * m[0] + u.y * m[1] + u.z * m[2]) };
      }
      const up = new T.Vector3(...plane.n);
      const height = (x, y, z) => plane.n[0] * x + plane.n[1] * y + plane.n[2] * z + plane.d;
      // the rest above it (what's below: none but noise), and it reaching past the object (below: once the object's
      // piece is known, as other things the table's edge reaches can stand all round it)
      const cut = metresPerUnit ? 0.004 / metresPerUnit : 0.01 * size;
      const t1 = new T.Vector3(1, 0, 0).projectOnPlane(up).normalize(), t2 = new T.Vector3().crossVectors(up, t1);
      let below = 0, above = 0;
      const reach = [Infinity, -Infinity, Infinity, -Infinity];
      for (let i = 0; i < tris; i++) {
        const h = height(mid[3 * i], mid[3 * i + 1], mid[3 * i + 2]);
        if (h > cut) above += area[i];
        else if (h < -cut) below += area[i];
        if (!onPlane(i, plane)) continue;
        const x = t1.x * mid[3 * i] + t1.y * mid[3 * i + 1] + t1.z * mid[3 * i + 2], y = t2.x * mid[3 * i] + t2.y * mid[3 * i + 1] + t2.z * mid[3 * i + 2];
        reach[0] = Math.min(reach[0], x), reach[1] = Math.max(reach[1], x), reach[2] = Math.min(reach[2], y), reach[3] = Math.max(reach[3], y);
      }
      const spread = (r) => (r[1] > r[0] && r[3] > r[2] ? (r[1] - r[0]) * (r[3] - r[2]) : 0);
      if (!above || (!known && below > 0.1 * above)) return null;
      // each mesh cut at the cut: its part above it kept, each triangle crossing it cut along it
      let kept = 0;
      for (const mesh of meshes) {
        const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
        const pos = src.getAttribute("position");
        const h = new Float64Array(pos.count);
        for (let i = 0; i < pos.count; i++) {
          a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          h[i] = height(a.x, a.y, a.z) - cut;
        }
        const g = clipAbove(src, h);
        kept += g.getAttribute("position").count / 3;
        if (mesh.geometry !== src) src.dispose();
        mesh.geometry.dispose();
        mesh.geometry = g;
      }
      if (!kept) return null;
      // the object's piece: of the pieces left (corners shared: joined), the biggest, weighed by how near it stands to
      // the middle of the table seen (the pictures look at the object: the table seen spreads round it, whatever else
      // its edge reaches) -> it, and the pieces within half its width of it, kept
      const q = size * 1e-6, ids = new Map(), corner = [], parent = [];
      const root = (i) => {
        while (parent[i] !== i) i = parent[i] = parent[parent[i]];
        return i;
      };
      for (const mesh of meshes) {
        const pos = mesh.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) {
          a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          const key = `${Math.round(a.x / q)},${Math.round(a.y / q)},${Math.round(a.z / q)}`;
          let id = ids.get(key);
          if (id === undefined) ids.set(key, (id = parent.length)), parent.push(id);
          corner.push(id);
          if (i % 3 === 2) {
            const r0 = root(corner[corner.length - 3]);
            parent[root(corner[corner.length - 2])] = r0;
            parent[root(id)] = r0;
          }
        }
      }
      const pieces = new Map(); // root -> { area, x, y (its middle on the table), box on the table }
      let t = 0;
      for (const mesh of meshes) {
        const pos = mesh.geometry.getAttribute("position");
        for (let i = 0; i + 2 < pos.count; i += 3, t++) {
          a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          b.fromBufferAttribute(pos, i + 1).applyMatrix4(mesh.matrixWorld);
          c.fromBufferAttribute(pos, i + 2).applyMatrix4(mesh.matrixWorld);
          const ar = n.subVectors(b, a).cross(e.subVectors(c, a)).length() / 2;
          const x = (t1.dot(a) + t1.dot(b) + t1.dot(c)) / 3, y = (t2.dot(a) + t2.dot(b) + t2.dot(c)) / 3;
          const r = root(corner[3 * t]);
          let p = pieces.get(r);
          if (!p) pieces.set(r, (p = { area: 0, x: 0, y: 0, box: [Infinity, -Infinity, Infinity, -Infinity] }));
          p.area += ar, p.x += x * ar, p.y += y * ar;
          for (const v of [a, b, c]) {
            const vx = t1.dot(v), vy = t2.dot(v);
            p.box[0] = Math.min(p.box[0], vx), p.box[1] = Math.max(p.box[1], vx), p.box[2] = Math.min(p.box[2], vy), p.box[3] = Math.max(p.box[3], vy);
          }
        }
      }
      // (the table seen: its middle, and how far it spreads from it)
      const mx = t1.x * m[0] + t1.y * m[1] + t1.z * m[2], my = t2.x * m[0] + t2.y * m[1] + t2.z * m[2];
      let s2 = 0;
      for (let i = 0; i < tris; i++) {
        if (!onPlane(i, best)) continue;
        const dx = t1.x * mid[3 * i] + t1.y * mid[3 * i + 1] + t1.z * mid[3 * i + 2] - mx, dy = t2.x * mid[3 * i] + t2.y * mid[3 * i + 1] + t2.z * mid[3 * i + 2] - my;
        s2 += area[i] * (dx * dx + dy * dy);
      }
      const spread2 = W > 0 ? Math.max(s2 / W, 1e-12) : size * size;
      let main = null;
      for (const p of pieces.values()) {
        p.x /= p.area || 1, p.y /= p.area || 1;
        p.score = p.area * Math.exp(-((p.x - mx) ** 2 + (p.y - my) ** 2) / spread2);
        if (!main || p.score > main.score) main = p;
      }
      const within = 0.5 * Math.hypot(main.box[1] - main.box[0], main.box[3] - main.box[2]);
      const gap = (p) => Math.hypot(Math.max(0, p.box[0] - main.box[1], main.box[0] - p.box[1]), Math.max(0, p.box[2] - main.box[3], main.box[2] - p.box[3]));
      const keep = new Set([...pieces].filter(([, p]) => p === main || gap(p) <= within).map(([r]) => r));
      // (the table reaching past what's kept: else it was the object's own flat top or side)
      const held = [Infinity, -Infinity, Infinity, -Infinity];
      for (const [r, p] of pieces) {
        if (keep.has(r)) held[0] = Math.min(held[0], p.box[0]), held[1] = Math.max(held[1], p.box[1]), held[2] = Math.min(held[2], p.box[2]), held[3] = Math.max(held[3], p.box[3]);
      }
      if (!known && spread(reach) < 1.2 * spread(held)) return null;
      if (keep.size < pieces.size) {
        t = 0;
        kept = 0;
        for (const mesh of meshes) {
          const g0 = mesh.geometry, h = new Float64Array(g0.getAttribute("position").count);
          for (let i = 0; i + 2 < h.length; i += 3, t++) h[i] = h[i + 1] = h[i + 2] = keep.has(root(corner[3 * t])) ? 1 : -1;
          mesh.geometry = clipAbove(g0, h);
          g0.dispose();
          kept += mesh.geometry.getAttribute("position").count / 3;
        }
      }
      // stood on it (its normal made up): the turn, and each part's own place, put into its points (each part then
      // where the model is: the GLB's sizes exact wherever they're read); its bottom's middle at the origin
      const stand = new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().setFromUnitVectors(up, new T.Vector3(0, 1, 0)));
      for (const mesh of meshes) mesh.geometry.applyMatrix4(new T.Matrix4().multiplyMatrices(stand, mesh.matrixWorld));
      object.traverse((o) => {
        o.position.set(0, 0, 0);
        o.quaternion.identity();
        o.scale.set(1, 1, 1);
      });
      object.updateMatrixWorld(true);
      const box = global.ModelView.box(object), centre = box.getCenter(new T.Vector3());
      for (const mesh of meshes) mesh.geometry.translate(-centre.x, -box.min.y, -centre.z);
      // (out: where it moved what was in the GLB (from where its nodes had it), and the model's bounds after)
      if (out) {
        out.matrix = new T.Matrix4().makeTranslation(-centre.x, -box.min.y, -centre.z).multiply(stand);
        out.box = box.clone().translate(new T.Vector3(-centre.x, -box.min.y, -centre.z));
      }
      return await global.ModelImport.toGlb(object);
    } finally {
      global.ModelView.release(object);
    }
  }

  // A depth scan's pictures as the browser builder takes them when their cameras are known (frames with a colour
  // picture and the device's own pose: a phone's ARCore scan, model-capture.js): -> { shots, placed } or null. At most
  // MOST_POSED of them, evenly spread; their depths only for how far away what they see is.
  const MOST_POSED = 100;
  function placedByDevice(frames) {
    const ok = (frames || []).filter((f) => f.colour && f.colourW > 0 && f.colourH > 0 && f.pose && Array.isArray(f.pose.R) && f.pose.R.length === 9 && Array.isArray(f.pose.t));
    if (ok.length < 12) return null;
    const W = ok[0].colourW, H = ok[0].colourH;
    let use = ok.filter((f) => f.colourW === W && f.colourH === H);
    if (use.length > MOST_POSED) use = Array.from({ length: MOST_POSED }, (_, i) => use[Math.round((i * (use.length - 1)) / (MOST_POSED - 1))]);
    const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
    const s = W / use[0].w;
    const camera = { focal: med(use.map((f) => (f.fx + f.fy) / 2)) * s, cx: med(use.map((f) => f.cx)) * s, cy: med(use.map((f) => f.cy)) * s };
    const images = [], points = [];
    for (const [k, f] of use.entries()) {
      const R = f.pose.R.map(Number), C = f.pose.t.map(Number); // (camera to the world: x right, y down, z ahead)
      const Rt = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
      images.push({ registered: true, R: Rt, t: [0, 1, 2].map((a) => -(Rt[3 * a] * C[0] + Rt[3 * a + 1] * C[1] + Rt[3 * a + 2] * C[2])) });
      if (k % 4 || !f.depth) continue;
      for (let y = 0; y < f.h; y += 6) {
        for (let x = 0; x < f.w; x += 6) {
          const d = f.depth[y * f.w + x] / 1000;
          if (!(d > 0.1 && d < 3)) continue;
          const c = [((x - f.cx) / f.fx) * d, ((y - f.cy) / f.fy) * d, d];
          points.push({ xyz: [0, 1, 2].map((a) => R[3 * a] * c[0] + R[3 * a + 1] * c[1] + R[3 * a + 2] * c[2] + C[a]) });
        }
      }
    }
    if (points.length < 50) return null;
    return {
      shots: use.map((f) => ({ blob: f.colour, width: W, height: H })),
      placed: { camera, images, points, source: "device-scan", by: "the phone's own tracking" },
    };
  }

  // A splat build (the phone's: Brush trained on COLMAP's pictures, the user, 2026-12-10, "start on the phone splats",
  // the result "Both"): a mesh made from the splats (model-splat.js toMesh), stood and its table left out as a COLMAP
  // build's is, and the splats themselves kept in its GLB, moved with it, only those round what's left.
  async function fromSplats(r, onProgress, id) {
    const S = global.ModelSplat, T = global.THREE;
    onProgress({ id, stage: "splat-mesh", progress: 0.9, message: "Reading the splats…" });
    const all = S.fromPly(r.splats), views = S.readColmap(r.cameras, r.views);
    const mesh = await S.toMesh(all, views, {
      onProgress: (f) => onProgress({ id, stage: "splat-mesh", progress: 0.9 + 0.08 * f, message: `Making a mesh from the splats: ${Math.round(f * 100)}%` }),
      stopped: () => stopScan,
    });
    if (!mesh) throw new Error("No mesh could be made from the splats.");
    const st = {}, stood = await stand(mesh, r.upright, st);
    onProgress({ id, stage: "base", progress: 0.99, message: "Leaving out the table it stood on…" });
    const ct = {}, cut = r.upright ? await cutBase(stood, null, null, ct).catch(() => null) : null;
    const m = cut ? ct.matrix.clone().multiply(st.matrix) : st.matrix;
    let box = cut ? ct.box : null;
    if (!box) {
      const o = await global.ModelView.load(stood);
      box = global.ModelView.box(o);
      global.ModelView.release(o);
    }
    // (the splats round the model: its bounds and a little more, none below the table)
    const size = box.getSize(new T.Vector3()), pad = 0.04 * Math.max(size.x, size.y, size.z);
    const keep = box.clone().expandByScalar(pad);
    if (cut) keep.min.y = -0.25 * pad;
    const splats = S.moved(all, m, keep);
    const glb = S.attach(cut || stood, splats);
    return {
      glb, source: "colmap", metresPerUnit: null, splats: splats.n,
      note: `${r.registered} of ${r.images} pictures used, ${splats.n.toLocaleString()} splats (${r.steps.toLocaleString()} steps), on this phone, in ${Math.round(r.seconds / 60) || 1} min.${cut ? " The table it stood on was left out." : ""}`,
    };
  }

  async function build(way, shots, { mode = "moves", onProgress = () => {}, onId, splats = 0 } = {}) {
    if (way === "web") {
      stopScan = false;
      running = { way, id: "web" };
      try {
        const r = await global.ModelMvs.build(shots, { onProgress, stopped: () => stopScan });
        // (stood on the table it was filmed on, and that left out, as the computer builder's are)
        onProgress({ stage: "base", progress: 0.99, message: "Leaving out the table it stood on…" });
        const cut = await cutBase(r.glb, null, r.table).catch(() => null);
        return { ...r, glb: cut || r.glb, note: r.note + (cut ? " The table it stood on was left out." : "") };
      } finally {
        running = null;
      }
    }
    if (way === "mat") {
      stopScan = false;
      running = { way, id: "mat" };
      try {
        return await global.ModelMat.build(shots, { onProgress, stopped: () => stopScan });
      } finally {
        running = null;
      }
    }
    if (way === "scan") {
      stopScan = false;
      running = { way, id: "scan" };
      try {
        const frames = global.ModelCapture.depthFrames();
        // A phone's scan (its pictures each placed by its AR tracking): its colour pictures matched as the browser
        // builder's are, at the size the tracking gives, where this device has WebGPU (the user, 2026-12-10: the depth
        // scan "keeps coming out flat and unrecognizable": ARCore's depth, about 160 x 90 and smoothed, has a small
        // object flat on its table); its depth only when that can't run or finds nothing
        const posed = mode !== "turns" ? placedByDevice(frames) : null;
        if (posed && global.ModelMvs && !global.ModelMvs.ready()) {
          try {
            const r = await global.ModelMvs.build(posed.shots, { onProgress, stopped: () => stopScan, placed: posed.placed });
            onProgress({ stage: "base", progress: 0.99, message: "Leaving out the table it stood on…" });
            const cut = await cutBase(r.glb, r.metresPerUnit, r.table).catch(() => null);
            return { ...r, glb: cut || r.glb, note: r.note + (cut ? " The table it stood on was left out." : "") };
          } catch (e) {
            if (stopScan || /Stopped/.test(e && e.message)) throw e;
            onProgress({ stage: "scan", progress: 0, message: `Matching its pictures didn't work (${e.message}): fusing its depth instead…` });
          }
        }
        return await global.ModelScan.fuse(frames, { mode, onProgress, stopped: () => stopScan });
      } finally {
        running = null;
      }
    }
    if (!shots || shots.length < 3) throw new Error("A model needs pictures first: 40 or more, all round the object.");
    if (way === "cluster" && global.ModelCluster) {
      stopScan = false;
      running = { way: "cluster", id: way };
      try {
        const r = await global.ModelCluster.build(shots, { onProgress, stopped: () => stopScan });
        const made = await fromColmap(r, onProgress, way);
        return { ...made, note: `${made.note}${r.by ? ` Built on ${r.by}, through Cluster.` : ""}` };
      } finally {
        running = null;
      }
    }
    if (/^pc:/.test(way) && global.ModelRemote) {
      stopScan = false;
      running = { way: "pc", id: way };
      try {
        const r = await global.ModelRemote.build(way.slice(3), shots, { onProgress, stopped: () => stopScan });
        return await fromColmap(r, onProgress, way);
      } finally {
        running = null;
      }
    }
    const onPhone = way === "phone" && phonePg;
    if (!onPhone && ((way !== "here" && way !== "apple") || !desktop || !desktop.photogrammetry)) throw new Error("That way of building isn't on this device.");
    const pg = onPhone ? phonePg : desktop.photogrammetry;
    let tools = await pg.tools();
    const off = pg.onProgress((p) => {
      if (running && (p.id === running.id || p.id === "tools")) onProgress(p);
    });
    try {
      if (!tools.ready && onPhone) throw new Error(tools.why || "COLMAP and OpenMVS aren't in this app.");
      if (!tools.ready && way === "here") {
        if (!tools.canGet) throw new Error(tools.why || "COLMAP and OpenMVS can't be put on this computer.");
        running = { way, id: "tools" };
        tools = await pg.getTools();
      }
      const id = await pg.start();
      running = { way, id };
      if (onId) onId(id);
      for (const [i, s] of shots.entries()) {
        const n = await pg.addImage(id, `picture${String(i + 1).padStart(4, "0")}.jpg`, new Uint8Array(await s.blob.arrayBuffer()));
        // (an OAK camera's depth with it: the model's real size)
        if (s.depth && pg.addDepth) await pg.addDepth(id, n, { w: s.depth.w, h: s.depth.h, colourW: s.width, colourH: s.height }, new Uint8Array(s.depth.data.buffer, s.depth.data.byteOffset, s.depth.data.byteLength));
        onProgress({ id, stage: "send", progress: 0.02 * ((i + 1) / shots.length), message: `Handing over the pictures: ${i + 1} of ${shots.length}` });
      }
      if (splats && onPhone) stopScan = false;
      const r = await pg.build(id, way === "apple" ? "apple" : undefined, onPhone ? splats : 0);
      if (!r.ok) throw new Error(r.error + (r.log ? ` (its log: ${r.log})` : ""));
      if (r.splats) return await fromSplats(r, onProgress, id);
      const made = await fromColmap(r, onProgress, id);
      if (onPhone) return { ...made, note: made.note.replace(/ in (\d+) min\./, " on this phone, in $1 min.") };
      return way === "apple" ? { ...made, source: "object-capture", note: made.note.replace(/^(\d+) of \d+ pictures used/, "$1 pictures, Apple's Object Capture") } : made;
    } finally {
      off();
      running = null;
    }
  }

  function cancel() {
    if (running && ["scan", "mat", "web", "pc", "cluster"].includes(running.way)) stopScan = true;
    else if (running && running.way === "phone" && phonePg) (stopScan = true), phonePg.cancel(running.id);
    else if (running && desktop && desktop.photogrammetry && running.id !== "tools") desktop.photogrammetry.cancel(running.id);
  }

  global.ModelBuild = { ways, build, cancel, wrapGlb, readGlb, writeGlb, stand, cutBase };
})(window);
