/**
 * soft-3d.js — three.js scenes drawn on the processor, for where the browser has no WebGL (Chrome with "Use graphics
 * acceleration when available" off, or no graphics card it can use: from Chrome 159 it no longer turns to its own
 * software WebGL there; the user, 2026-12-12: "make them work without it too"). The 3D Models viewer (model-view.js)
 * draws with it there: meshes with their pictures (textures), colours and lights as three.js lights them (its
 * MeshStandardMaterial as a matte one), nearer things hiding further ones (a depth buffer); points, lines (the grid)
 * and a splat build's splats (model-splat.js's, each worked out as its shader works them out). It draws only when
 * something has changed; while a model is being turned it draws smaller when a whole drawing takes long, and whole
 * again a moment after it stops.
 *
 *   Soft3D.webgl()                                   -> whether this browser has WebGL (asked once)
 *   const r = new Soft3D.Renderer({ alpha, supersample, share })   // the calls of WebGLRenderer's that model-view.js
 *   r.setPixelRatio(n); r.setSize(w, h); r.outputEncoding = THREE.sRGBEncoding; r.render(scene, camera);   // and
 *   r.domElement; r.getDrawingBufferSize(v); r.dispose()                                    // hand-3d.js make
 *   (supersample: drawn that many times bigger and made smaller, for smooth edges: the library's pictures;
 *   share: drawing at most that share of the time, and at most 20 times a second: the hands' 3D view, which changes
 *   with every picture while the hands are found on the processor too)
 */
(function (global) {
  let webglHere = null;
  function webgl() {
    if (webglHere === null) {
      try {
        const c = document.createElement("canvas");
        const gl = c.getContext("webgl2") || c.getContext("webgl");
        const lose = gl && gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext(); // (given back at once: browsers allow only so many)
        webglHere = !!gl;
      } catch {
        webglHere = false;
      }
    }
    return webglHere;
  }

  // three.js r128's sRGB to linear and back (its sRGBToLinear and LinearTosRGB), the second as a table.
  const TO_LINEAR = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    TO_LINEAR[i] = c <= 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
  }
  const STEPS = 4095;
  const TO_SRGB = new Uint8Array(STEPS + 1), TO_BYTE = new Uint8Array(STEPS + 1);
  for (let i = 0; i <= STEPS; i++) {
    const c = i / STEPS;
    TO_SRGB[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 0.41666) - 0.055));
    TO_BYTE[i] = Math.round(255 * c);
  }
  const step = (v) => (v > 0 ? (v < 1 ? (v * STEPS + 0.5) | 0 : STEPS) : 0);
  const MAX_TEXTURE = 2048; // (pictures bigger than this are made this size: 16 MB each)
  const STILL_MS = 250; // how long the drawing has to stay the same before it's drawn whole again
  const QUICK_MS = 45; // a whole drawing taking longer than this is drawn smaller while it changes

  // A BufferAttribute's (or interleaved one's) values as plain numbers, size of them each; normalized ones as three.js
  // r128's shaders see them (its getX gives the stored numbers).
  function plain(attr, size) {
    const n = attr.count, k = attr.itemSize, out = new Float32Array(n * size);
    const inter = !!attr.isInterleavedBufferAttribute;
    const arr = inter ? attr.data.array : attr.array, stride = inter ? attr.data.stride : k, off = inter ? attr.offset : 0;
    let scale = 1, signed = false;
    if (attr.normalized) {
      if (arr instanceof Uint8Array || arr instanceof Uint8ClampedArray) scale = 1 / 255;
      else if (arr instanceof Uint16Array) scale = 1 / 65535;
      else if (arr instanceof Uint32Array) scale = 1 / 4294967295;
      else if (arr instanceof Int8Array) (scale = 1 / 127), (signed = true);
      else if (arr instanceof Int16Array) (scale = 1 / 32767), (signed = true);
    }
    const m = Math.min(k, size);
    for (let i = 0; i < n; i++) {
      const s = off + i * stride, d = i * size;
      for (let c = 0; c < m; c++) {
        const v = arr[s + c] * scale;
        out[d + c] = signed && v < -1 ? -1 : v;
      }
      for (let c = m; c < size; c++) out[d + c] = c === 3 ? 1 : 0;
    }
    return out;
  }

  class Renderer {
    constructor(opts = {}) {
      this.isSoft = true;
      this.domElement = document.createElement("canvas");
      this.g = this.domElement.getContext("2d");
      this.alpha = !!opts.alpha;
      this.supersample = Math.max(1, Math.min(3, Math.round(opts.supersample || 1)));
      this.share = opts.share > 0 && opts.share < 1 ? opts.share : 0;
      this.next = 0; // (with share: when it may draw again)
      this.outputEncoding = 3000; // (THREE.LinearEncoding, as WebGLRenderer starts)
      this.ratio = 1;
      this.width = 300;
      this.height = 150;
      this.key = null; // what the last drawing was of
      this.keyScale = 1; // ...and how big it was drawn
      this.changed = 0; // when what's drawn last changed
      this.wholeMs = 0; // how long the last whole drawing took
      this.drawW = 1;
      this.drawH = 1;
      this.buf = null; // { w, h, image, color (its pixels as 32-bit numbers), depth }
      this.small = null; // (a canvas for a drawing smaller or bigger than this one, made its size here)
      this.geoms = new WeakMap();
      this.textures = new WeakMap();
      this.scratch = { clip: new Float64Array(0), scr: new Float64Array(0) };
      this.lit = new WeakMap(); // (each mesh's lit colours, kept while it, its material and the lights stay the same)
      this.setSize(300, 150);
    }

    setPixelRatio(r) {
      this.ratio = Math.max(0.25, Math.min(3, r || 1));
      this.setSize(this.width, this.height);
    }
    getPixelRatio() {
      return this.ratio;
    }
    setSize(w, h, style = true) {
      this.width = Math.max(1, Math.round(w));
      this.height = Math.max(1, Math.round(h));
      const cw = Math.max(1, Math.round(this.width * this.ratio)), ch = Math.max(1, Math.round(this.height * this.ratio));
      if (this.domElement.width !== cw || this.domElement.height !== ch) {
        this.domElement.width = cw;
        this.domElement.height = ch;
      }
      if (style) {
        this.domElement.style.width = `${this.width}px`;
        this.domElement.style.height = `${this.height}px`;
      }
      this.key = null; // (drawn again: the canvas was emptied)
    }
    getSize(v) {
      return v.set(this.width, this.height);
    }
    getDrawingBufferSize(v) {
      return v.set(this.drawW, this.drawH);
    }
    setClearColor() {}
    dispose() {
      this.buf = null;
      this.small = null;
      this.geoms = new WeakMap();
      this.textures = new WeakMap();
      this.lit = new WeakMap();
    }

    // What a drawing of scene from camera would show, as text: when it's the same as last time nothing is drawn.
    keyOf(scene, camera, items, lights) {
      const k = [this.domElement.width, this.domElement.height, this.outputEncoding, ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements,
        scene.background && scene.background.isColor ? scene.background.getHex() : -1];
      for (const l of lights) k.push(l.id, l.color.getHex(), l.intensity, ...l.matrixWorld.elements, l.groundColor ? l.groundColor.getHex() : 0,
        l.target ? l.target.matrixWorld.elements[12] + l.target.matrixWorld.elements[13] * 3 + l.target.matrixWorld.elements[14] * 7 : 0);
      for (const o of items) {
        k.push(o.id, ...o.matrixWorld.elements);
        for (const m of [].concat(o.material)) {
          if (!m) continue;
          k.push(m.id, m.version, m.visible === false ? 0 : 1, m.color ? m.color.getHex() : 0, m.opacity, m.side, m.size || 0, m.map ? m.map.version : -1,
            m.map && m.map.image ? 1 : 0);
        }
        const g = o.geometry;
        k.push(g.id, g.index ? g.index.version : -1, g.drawRange.start, g.drawRange.count, g.instanceCount === undefined ? -1 : g.instanceCount);
        for (const name in g.attributes) k.push(g.attributes[name].version);
      }
      return k.join(",");
    }

    render(scene, camera) {
      if (scene.autoUpdate !== false) scene.updateMatrixWorld();
      if (!camera.parent) camera.updateMatrixWorld();
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      const items = [], lights = [];
      scene.traverseVisible((o) => {
        if (o.isLight) lights.push(o);
        else if ((o.isMesh || o.isPoints || o.isLine) && o.geometry && o.geometry.isBufferGeometry && o.material) items.push(o);
      });
      const now = performance.now();
      if (this.share && now < this.next) return;
      const key = this.keyOf(scene, camera, items, lights);
      let scale = 1;
      if (key === this.key) {
        // (the same as the last drawing: drawn whole once it's stayed so a moment, if it wasn't)
        if (this.keyScale >= 1 || now - this.changed < STILL_MS) return;
      } else {
        // (changed: smaller while it keeps changing, when a whole drawing takes long; whole the first time)
        if (this.key !== null && this.wholeMs > QUICK_MS) scale = Math.max(0.3, Math.sqrt(QUICK_MS / this.wholeMs));
        this.changed = now;
      }
      this.key = key;
      this.keyScale = scale;
      const t0 = performance.now();
      this.draw(scene, camera, items, lights, scale);
      const took = performance.now() - t0;
      if (scale >= 1) this.wholeMs = took;
      if (this.share) this.next = t0 + Math.max(50, took / this.share);
    }

    buffers(w, h) {
      if (!this.buf || this.buf.w !== w || this.buf.h !== h) {
        const image = new ImageData(w, h);
        this.buf = { w, h, image, color: new Uint32Array(image.data.buffer), depth: new Float32Array(w * h) };
      }
      return this.buf;
    }

    draw(scene, camera, items, lights, scale) {
      const W = this.domElement.width, H = this.domElement.height, ss = this.supersample;
      const w = Math.max(1, Math.round(W * ss * scale)), h = Math.max(1, Math.round(H * ss * scale));
      this.drawW = w;
      this.drawH = h;
      const S = this.buffers(w, h);
      S.encode = this.outputEncoding === 3001 ? TO_SRGB : TO_BYTE; // (THREE.sRGBEncoding)
      // (the pixels per CSS pixel here: points' sizes)
      S.pixels = (w / this.width) || 1;
      S.cssHeight = this.height;
      const bg = scene.background && scene.background.isColor ? scene.background : null;
      const clear = bg ? (255 << 24) | (Math.round(bg.b * 255) << 16) | (Math.round(bg.g * 255) << 8) | Math.round(bg.r * 255) : this.alpha ? 0 : 255 << 24;
      S.color.fill(clear);
      S.depth.fill(Infinity);
      const L = lightsOf(lights);
      const view = camera.matrixWorldInverse, proj = camera.projectionMatrix;
      const T = global.THREE;
      const opaque = [], blended = [];
      for (const o of items) {
        const mats = [].concat(o.material);
        if (o.onBeforeRender) o.onBeforeRender(this, scene, camera, o.geometry, o.material, null);
        const see = mats.some((m) => m && m.visible !== false && (m.transparent || isSplats(m)));
        (see ? blended : opaque).push(o);
      }
      // (things seen through drawn last, furthest first; each kind by its renderOrder first: as three.js orders them)
      const at = new T.Vector3(), vp = new T.Matrix4().multiplyMatrices(proj, view);
      opaque.sort((a, b) => (a.renderOrder || 0) - (b.renderOrder || 0));
      blended.sort((a, b) => (a.renderOrder || 0) - (b.renderOrder || 0) ||
        at.setFromMatrixPosition(b.matrixWorld).applyMatrix4(vp).z - at.setFromMatrixPosition(a.matrixWorld).applyMatrix4(vp).z);
      for (const o of opaque.concat(blended)) {
        const mv = new T.Matrix4().multiplyMatrices(view, o.matrixWorld);
        const mvp = new T.Matrix4().multiplyMatrices(proj, mv);
        if (o.isMesh) {
          const mats = Array.isArray(o.material) ? o.material : null;
          const g = o.geometry;
          if (mats && g.groups.length) {
            for (const gr of g.groups) {
              const m = mats[gr.materialIndex];
              if (m && m.visible !== false) this.mesh(S, o, m, mv, mvp, camera, L, gr.start, gr.count);
            }
          } else {
            const m = mats ? mats[0] : o.material;
            if (m && m.visible !== false) {
              if (isSplats(m)) this.splats(S, o, m, mv, proj);
              else this.mesh(S, o, m, mv, mvp, camera, L, g.drawRange.start, g.drawRange.count);
            }
          }
        } else if (o.isPoints) {
          if (o.material.visible !== false) this.points(S, o, o.material, mvp, camera);
        } else if (o.isLine) {
          if (o.material.visible !== false) this.lines(S, o, o.material, mvp);
        }
      }
      this.show(S, W, H);
    }

    // The drawing onto the canvas (its own size, or made its size).
    show(S, W, H) {
      if (this.alpha) {
        // (drawn with its colours times how solid they are, as WebGL's are: ImageData's are not)
        const c = S.color;
        for (let i = 0; i < c.length; i++) {
          const v = c[i], a = v >>> 24;
          if (a === 255 || a === 0) continue;
          const k = 255 / a;
          c[i] = (a << 24) | (Math.min(255, Math.round(((v >>> 16) & 255) * k)) << 16) | (Math.min(255, Math.round(((v >>> 8) & 255) * k)) << 8) | Math.min(255, Math.round((v & 255) * k));
        }
      }
      if (S.w === W && S.h === H) {
        this.g.putImageData(S.image, 0, 0);
        return;
      }
      if (!this.small) this.small = document.createElement("canvas");
      if (this.small.width !== S.w || this.small.height !== S.h) {
        this.small.width = S.w;
        this.small.height = S.h;
      }
      this.small.getContext("2d").putImageData(S.image, 0, 0);
      this.g.imageSmoothingEnabled = true;
      this.g.imageSmoothingQuality = "high";
      this.g.clearRect(0, 0, W, H);
      this.g.drawImage(this.small, 0, 0, W, H);
    }

    geometry(g) {
      const P = g.getAttribute("position"), N = g.getAttribute("normal"), U = g.getAttribute("uv"), C = g.getAttribute("color"), I = g.index;
      const ver = [P, N, U, C, I].map((a) => (a ? `${a.version}.${a.count}` : "-")).join(",");
      let e = this.geoms.get(g);
      if (!e || e.ver !== ver || e.P !== P || e.N !== N || e.U !== U || e.C !== C || e.I !== I) {
        e = { ver, P, N, U, C, I, count: P ? P.count : 0, pos: P ? plain(P, 3) : new Float32Array(0), nor: N ? plain(N, 3) : null, uv: U ? plain(U, 2) : null,
          col: C ? plain(C, 3) : null, index: I ? I.array : null };
        this.geoms.set(g, e);
      }
      return e;
    }

    // A picture's pixels (made at most MAX_TEXTURE wide and high), or null while it isn't there to be read.
    texture(t) {
      if (!t || !t.image) return null;
      let e = this.textures.get(t);
      if (e && e.version === t.version) return e;
      const img = t.image;
      let w = img.width || img.videoWidth || 0, h = img.height || img.videoHeight || 0;
      if (!w || !h || (img.complete === false)) return null;
      let data;
      try {
        if (img.data && (img.data instanceof Uint8Array || img.data instanceof Uint8ClampedArray) && img.data.length >= w * h * 4) {
          data = new Uint32Array(new Uint8Array(img.data.buffer, img.data.byteOffset, w * h * 4).slice().buffer);
        } else if (img.data) {
          return null;
        } else {
          const k = Math.min(1, MAX_TEXTURE / Math.max(w, h));
          const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
          const c = document.createElement("canvas");
          c.width = cw;
          c.height = ch;
          const g = c.getContext("2d", { willReadFrequently: true });
          g.drawImage(img, 0, 0, cw, ch);
          data = new Uint32Array(g.getImageData(0, 0, cw, ch).data.buffer);
          w = cw;
          h = ch;
        }
      } catch (err) {
        console.warn("3D view: a picture couldn't be read:", err.message || err);
        return null;
      }
      if (t.matrixAutoUpdate) t.updateMatrix();
      const m = t.matrix.elements;
      const plainUv = m[0] === 1 && m[1] === 0 && m[3] === 0 && m[4] === 1 && m[6] === 0 && m[7] === 0;
      e = { version: t.version, w, h, data, flipY: !!t.flipY, srgb: t.encoding === 3001, clampS: t.wrapS === 1001, clampT: t.wrapT === 1001, m: plainUv ? null : m.slice() };
      this.textures.set(t, e);
      return e;
    }

    // A mesh's triangles (from first, count of its indices or points), lit, with its picture, colours and depth.
    mesh(S, o, mat, mv, mvp, camera, L, first, count) {
      const e = this.geometry(o.geometry);
      const n = e.count;
      if (!n) return;
      const total = e.index ? e.index.length : n;
      const start = Math.max(0, first | 0), end = Math.min(total, Number.isFinite(count) ? start + count : total);
      if (end - start < 3) return;
      const T = global.THREE;
      const W = S.w, H = S.h;
      // (every point where the camera sees it, and where that is on the drawing)
      const clip = this.clipSpace(e, mvp, W, H);
      const scr = this.scratch.scr;
      const lit = !mat.isMeshBasicMaterial;
      const tex = mat.map ? this.texture(mat.map) : null;
      const usesUv = !!(tex && e.uv);
      // (the material's own colour, times what metal takes from it, as three.js's; the vertices' colours)
      const base = mat.color || new T.Color(1, 1, 1);
      const keep = lit && mat.isMeshStandardMaterial ? 1 - Math.min(1, Math.max(0, mat.metalness || 0)) : 1;
      const br = base.r * keep, bg = base.g * keep, bb = base.b * keep;
      const vcol = mat.vertexColors && e.col ? e.col : null;
      const em = lit && mat.emissive ? [mat.emissive.r * (mat.emissiveIntensity ?? 1), mat.emissive.g * (mat.emissiveIntensity ?? 1), mat.emissive.b * (mat.emissiveIntensity ?? 1)] : [0, 0, 0];
      // (each point's colour, facing and facing away, where its normals are smooth: its light times the colours)
      const flat = lit && (!e.nor || mat.flatShading);
      const nm = new T.Matrix3().getNormalMatrix(o.matrixWorld).elements;
      let vc = null;
      if (!flat) {
        const key = `${e.ver}|${o.matrixWorld.elements.join(",")}|${L.key}|${lit}|${br},${bg},${bb}|${!!vcol}`;
        let kept = this.lit.get(o);
        if (!kept || kept.key !== key || kept.mat !== mat) {
          kept = { key, mat, vc: this.pointColours(e, lit ? nm : null, L, br, bg, bb, vcol) };
          this.lit.set(o, kept);
        }
        vc = kept.vc;
      }
      const side = mat.side === undefined ? 0 : mat.side; // FrontSide 0, BackSide 1, DoubleSide 2
      // (a mirrored mesh's corners go round the other way: three.js turns which side is its front)
      const mirrored = o.matrixWorld.determinant() < 0;
      const blend = !!mat.transparent;
      const F = {
        tex: usesUv ? tex : null,
        opacity: blend ? (mat.opacity ?? 1) : 1,
        blend,
        alphaTest: mat.alphaTest || 0,
        depthTest: mat.depthTest !== false,
        depthWrite: mat.depthWrite !== false,
        em,
      };
      const pos = e.pos, idx = e.index, uv = e.uv, P = PROJ, R = RECORDS;
      const light = [0, 0, 0];
      for (let t = start; t + 2 < end; t += 3) {
        const i0 = idx ? idx[t] : t, i1 = idx ? idx[t + 1] : t + 1, i2 = idx ? idx[t + 2] : t + 2;
        if (i0 >= n || i1 >= n || i2 >= n) continue;
        const a = i0 * 4, b = i1 * 4, c = i2 * 4;
        const xa = clip[a], ya = clip[a + 1], za = clip[a + 2], wa = clip[a + 3];
        const xb = clip[b], yb = clip[b + 1], zb = clip[b + 2], wb = clip[b + 3];
        const xc = clip[c], yc = clip[c + 1], zc = clip[c + 2], wc = clip[c + 3];
        // (wholly off one side of what's seen, or behind the camera: left out)
        if ((xa > wa && xb > wb && xc > wc) || (xa < -wa && xb < -wb && xc < -wc) || (ya > wa && yb > wb && yc > wc) || (ya < -wa && yb < -wb && yc < -wc) ||
          (za < -wa && zb < -wb && zc < -wc)) continue;
        const inFront = za >= -wa && zb >= -wb && zc >= -wc;
        let front;
        if (inFront) {
          // Which way it faces: towards the camera if its corners go round anticlockwise as seen (three.js's front).
          const x0 = scr[a], y0 = scr[a + 1], x1 = scr[b], y1 = scr[b + 1], x2 = scr[c], y2 = scr[c + 1];
          front = ((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0) < 0) !== mirrored;
          if ((side === 0 && !front) || (side === 1 && front)) continue;
          // (no pixel's middle in the box round it: nothing to draw)
          const lx = x0 < x1 ? (x0 < x2 ? x0 : x2) : x1 < x2 ? x1 : x2, hx = x0 > x1 ? (x0 > x2 ? x0 : x2) : x1 > x2 ? x1 : x2;
          const ly = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2, hy = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
          if (Math.ceil(lx - 0.5) > Math.floor(hx - 0.5) || Math.ceil(ly - 0.5) > Math.floor(hy - 0.5) || hx < 0 || hy < 0 || lx > W || ly > H) continue;
        } else {
          // (one crossing the near side: which way it faces from where the camera is, in the mesh's own frame)
          front = this.facing(o, camera, pos, i0, i1, i2);
          if ((side === 0 && !front) || (side === 1 && front)) continue;
        }
        const back = !front;
        if (flat) {
          // (one light for the whole triangle, from the way it faces)
          const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
          const ux = pos[p1] - pos[p0], uy = pos[p1 + 1] - pos[p0 + 1], uz = pos[p1 + 2] - pos[p0 + 2];
          const vx = pos[p2] - pos[p0], vy = pos[p2 + 1] - pos[p0 + 1], vz = pos[p2 + 2] - pos[p0 + 2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          let wx = nm[0] * nx + nm[3] * ny + nm[6] * nz, wy = nm[1] * nx + nm[4] * ny + nm[7] * nz, wz = nm[2] * nx + nm[5] * ny + nm[8] * nz;
          const len = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
          const k = back ? -1 / len : 1 / len; // (turned to the camera, as three.js's flat shading's is)
          lightAt(L, wx * k, wy * k, wz * k, light);
        }
        // Each corner: where it is and its colour (or its light times its colours, with a picture).
        const out = inFront ? P : R;
        for (let k = 0; k < 3; k++) {
          const i = k === 0 ? i0 : k === 1 ? i1 : i2, r = out[k], q = i * 4;
          if (inFront) {
            r[0] = scr[q]; r[1] = scr[q + 1]; r[2] = scr[q + 2]; r[3] = scr[q + 3];
          } else {
            r[0] = clip[q]; r[1] = clip[q + 1]; r[2] = clip[q + 2]; r[3] = clip[q + 3];
          }
          if (flat) {
            let cr = br, cg = bg, cb = bb;
            if (vcol) (cr *= vcol[i * 3]), (cg *= vcol[i * 3 + 1]), (cb *= vcol[i * 3 + 2]);
            r[4] = light[0] * cr; r[5] = light[1] * cg; r[6] = light[2] * cb;
          } else {
            const v = i * 6 + (back ? 3 : 0);
            r[4] = vc[v]; r[5] = vc[v + 1]; r[6] = vc[v + 2];
          }
          if (usesUv) {
            // (projected: u and v over w, for the picture's perspective)
            const iw = inFront ? r[3] : 1;
            r[7] = uv[i * 2] * iw; r[8] = uv[i * 2 + 1] * iw;
          }
        }
        if (inFront) fill(S, P[0], P[1], P[2], F);
        else {
          // (crossing the near side of what's seen: cut there, one or two triangles left)
          const k = nearCut(R[0], R[1], R[2]);
          for (let j = 1; j + 1 < k; j++) this.triangle(S, CUT[0], CUT[j], CUT[j + 1], F);
        }
      }
    }

    // Whether a triangle faces the camera (anticlockwise as seen from it), worked out in the mesh's own frame.
    facing(o, camera, pos, i0, i1, i2) {
      const T = global.THREE;
      if (!FACING.inv) (FACING.inv = new T.Matrix4()), (FACING.v = new T.Vector3());
      const inv = FACING.inv.copy(o.matrixWorld).invert();
      const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
      const ux = pos[p1] - pos[p0], uy = pos[p1 + 1] - pos[p0 + 1], uz = pos[p1 + 2] - pos[p0 + 2];
      const vx = pos[p2] - pos[p0], vy = pos[p2 + 1] - pos[p0 + 1], vz = pos[p2 + 2] - pos[p0 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (camera.isOrthographicCamera) {
        const d = FACING.v.set(0, 0, 1).transformDirection(camera.matrixWorld).transformDirection(inv);
        return nx * d.x + ny * d.y + nz * d.z > 0;
      }
      const eye = FACING.v.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inv);
      return nx * (eye.x - pos[p0]) + ny * (eye.y - pos[p0 + 1]) + nz * (eye.z - pos[p0 + 2]) > 0;
    }

    // Each point's colour facing the camera and facing away (6 numbers): its light (nm given: from its normal, in
    // the world's frame) times the material's colour and its own.
    pointColours(e, nm, L, br, bg, bb, vcol) {
      const n = e.count;
      const out = new Float32Array(n * 6), N = e.nor, l = [1, 1, 1, 1, 1, 1];
      for (let i = 0; i < n; i++) {
        if (nm) {
          const x = N[i * 3], y = N[i * 3 + 1], z = N[i * 3 + 2];
          let wx = nm[0] * x + nm[3] * y + nm[6] * z, wy = nm[1] * x + nm[4] * y + nm[7] * z, wz = nm[2] * x + nm[5] * y + nm[8] * z;
          const len = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
          lightBoth(L, wx / len, wy / len, wz / len, l);
        }
        let cr = br, cg = bg, cb = bb;
        if (vcol) (cr *= vcol[i * 3]), (cg *= vcol[i * 3 + 1]), (cb *= vcol[i * 3 + 2]);
        const j = i * 6;
        out[j] = l[0] * cr; out[j + 1] = l[1] * cg; out[j + 2] = l[2] * cb;
        out[j + 3] = l[3] * cr; out[j + 4] = l[4] * cg; out[j + 5] = l[5] * cb;
      }
      return out;
    }

    // Every point of e through mvp: x, y, z, w each; given the drawing's size, where each is on it too (scratch.scr:
    // x, y in pixels, y down, depth, 1/w; 1/w 0 behind the camera).
    clipSpace(e, mvp, W, H) {
      const n = e.count;
      if (this.scratch.clip.length < n * 4) this.scratch.clip = new Float64Array(n * 4 + 1024);
      if (W && this.scratch.scr.length < n * 4) this.scratch.scr = new Float64Array(n * 4 + 1024);
      const out = this.scratch.clip, scr = this.scratch.scr, p = e.pos, m = mvp.elements, hw = (W || 0) * 0.5, hh = (H || 0) * 0.5;
      const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7];
      const m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11], m12 = m[12], m13 = m[13], m14 = m[14], m15 = m[15];
      for (let i = 0, j = 0; i < n * 3; i += 3, j += 4) {
        const x = p[i], y = p[i + 1], z = p[i + 2];
        const cx = m0 * x + m4 * y + m8 * z + m12, cy = m1 * x + m5 * y + m9 * z + m13, cz = m2 * x + m6 * y + m10 * z + m14, cw = m3 * x + m7 * y + m11 * z + m15;
        out[j] = cx;
        out[j + 1] = cy;
        out[j + 2] = cz;
        out[j + 3] = cw;
        if (!W) continue;
        if (cw > 0) {
          const iw = 1 / cw;
          scr[j] = (cx * iw + 1) * hw;
          scr[j + 1] = (1 - cy * iw) * hh;
          scr[j + 2] = cz * iw;
          scr[j + 3] = iw;
        } else scr[j] = scr[j + 1] = scr[j + 2] = scr[j + 3] = 0;
      }
      return out;
    }

    // One triangle (a, b, c: records in clip space, all in front of the near side) projected and filled.
    triangle(S, a, b, c, F) {
      const w = S.w, h = S.h;
      const P = PROJ;
      for (let k = 0; k < 3; k++) {
        const r = k === 0 ? a : k === 1 ? b : c, q = P[k];
        const iw = 1 / r[3];
        q[0] = (r[0] * iw * 0.5 + 0.5) * w;
        q[1] = (0.5 - r[1] * iw * 0.5) * h;
        q[2] = r[2] * iw;
        q[3] = iw;
        q[4] = r[4]; q[5] = r[5]; q[6] = r[6];
        q[7] = r[7] * iw; q[8] = r[8] * iw;
      }
      fill(S, P[0], P[1], P[2], F);
    }

    // Points: squares their material's size (pixels, or smaller further away with sizeAttenuation), unlit.
    points(S, o, mat, mvp, camera) {
      const e = this.geometry(o.geometry);
      const n = e.count;
      if (!n) return;
      const m = mvp.elements, p = e.pos, w = S.w, h = S.h, color = S.color, depth = S.depth, enc = S.encode;
      const vcol = mat.vertexColors && e.col ? e.col : null;
      const base = mat.color || { r: 1, g: 1, b: 1 };
      const persp = !camera.isOrthographicCamera;
      const size = (mat.size || 1) * S.pixels, atten = mat.sizeAttenuation !== false && persp;
      const opacity = mat.transparent ? (mat.opacity ?? 1) : 1;
      const first = Math.max(0, o.geometry.drawRange.start | 0), last = Math.min(n, Number.isFinite(o.geometry.drawRange.count) ? first + o.geometry.drawRange.count : n);
      for (let i = first; i < last; i++) {
        const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
        const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
        if (!(cw > 0)) continue;
        const cz = (m[2] * x + m[6] * y + m[10] * z + m[14]) / cw;
        if (cz < -1) continue;
        const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * w, sy = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5) * h;
        const s = Math.max(1, atten ? (size * S.cssHeight * 0.5) / cw : size);
        const x0 = Math.max(0, Math.round(sx - s / 2)), x1 = Math.min(w, Math.round(sx + s / 2)), y0 = Math.max(0, Math.round(sy - s / 2)), y1 = Math.min(h, Math.round(sy + s / 2));
        if (x0 >= x1 || y0 >= y1) continue;
        let r = base.r, g = base.g, b = base.b;
        if (vcol) (r *= vcol[i * 3]), (g *= vcol[i * 3 + 1]), (b *= vcol[i * 3 + 2]);
        const R = enc[step(r)], G = enc[step(g)], B = enc[step(b)];
        const px = (255 << 24) | (B << 16) | (G << 8) | R;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0, j = yy * w + x0; xx < x1; xx++, j++) {
            if (cz > depth[j]) continue;
            if (opacity < 1) color[j] = mix(color[j], R, G, B, opacity);
            else {
              depth[j] = cz;
              color[j] = px;
            }
          }
        }
      }
    }

    // Lines (a line, its points joined; line segments, its points in twos; a loop, back to the first), a pixel wide.
    lines(S, o, mat, mvp) {
      const e = this.geometry(o.geometry);
      const n = e.count;
      if (n < 2) return;
      const idx = e.index, total = idx ? idx.length : n;
      const pairs = [];
      const at = (k) => (idx ? idx[k] : k);
      if (o.isLineSegments) for (let k = 0; k + 1 < total; k += 2) pairs.push(at(k), at(k + 1));
      else {
        for (let k = 0; k + 1 < total; k++) pairs.push(at(k), at(k + 1));
        if (o.isLineLoop && total > 2) pairs.push(at(total - 1), at(0));
      }
      const clip = this.clipSpace(e, mvp);
      const vcol = mat.vertexColors && e.col ? e.col : null;
      const base = mat.color || { r: 1, g: 1, b: 1 };
      const opacity = mat.transparent ? (mat.opacity ?? 1) : 1;
      const w = S.w, h = S.h, color = S.color, depth = S.depth, enc = S.encode;
      const A = new Float64Array(7), B = new Float64Array(7);
      for (let k = 0; k < pairs.length; k += 2) {
        const i = pairs[k], j = pairs[k + 1];
        if (i >= n || j >= n) continue;
        for (let q = 0; q < 4; q++) (A[q] = clip[i * 4 + q]), (B[q] = clip[j * 4 + q]);
        for (let q = 0; q < 3; q++) {
          A[4 + q] = (q === 0 ? base.r : q === 1 ? base.g : base.b) * (vcol ? vcol[i * 3 + q] : 1);
          B[4 + q] = (q === 0 ? base.r : q === 1 ? base.g : base.b) * (vcol ? vcol[j * 3 + q] : 1);
        }
        // (cut where it crosses the near side of what's seen)
        const da = A[2] + A[3], db = B[2] + B[3];
        if (da < 0 && db < 0) continue;
        if (da < 0 || db < 0) {
          const t = da / (da - db), from = da < 0 ? A : B;
          for (let q = 0; q < 7; q++) from[q] = A[q] + (B[q] - A[q]) * t;
        }
        const ax = (A[0] / A[3] * 0.5 + 0.5) * w, ay = (0.5 - A[1] / A[3] * 0.5) * h, az = A[2] / A[3];
        const bx = (B[0] / B[3] * 0.5 + 0.5) * w, by = (0.5 - B[1] / B[3] * 0.5) * h, bz = B[2] / B[3];
        if ((ax < 0 && bx < 0) || (ax >= w && bx >= w) || (ay < 0 && by < 0) || (ay >= h && by >= h)) continue;
        const steps = Math.min(4 * (w + h), Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
        for (let s = 0; s <= steps; s++) {
          const t = steps ? s / steps : 0;
          const x = Math.floor(ax + (bx - ax) * t), y = Math.floor(ay + (by - ay) * t);
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const p = y * w + x, z = az + (bz - az) * t - 1e-5;
          if (z > depth[p]) continue;
          const R = enc[step(A[4] + (B[4] - A[4]) * t)], G = enc[step(A[5] + (B[5] - A[5]) * t)], Bl = enc[step(A[6] + (B[6] - A[6]) * t)];
          if (opacity < 1) color[p] = mix(color[p], R, G, Bl, opacity);
          else {
            depth[p] = z;
            color[p] = (255 << 24) | (Bl << 16) | (G << 8) | R;
          }
        }
      }
    }

    // A splat build's splats (model-splat.js's mesh: its data in its material's textures, their order the one its
    // onBeforeRender sorted, furthest first), each a soft ellipse worked out as its shader works it out.
    splats(S, o, mat, mv, proj) {
      const U = mat.uniforms, g = o.geometry;
      const center = U.tCenter.value.image.data, covA = U.tCovA.value.image.data, covB = U.tCovB.value.image.data, col = U.tColor.value.image.data;
      const orderAttr = g.getAttribute("splatIndex");
      if (!orderAttr) return;
      const order = orderAttr.array, n = Math.min(order.length, g.instanceCount || order.length);
      const w = S.w, h = S.h, color = S.color, depth = S.depth;
      const m = mv.elements, p = proj.elements;
      const fx = p[0] * w * 0.5, fy = p[5] * h * 0.5;
      const most = Math.min(1024, 0.6 * Math.max(w, h));
      for (let k = 0; k < n; k++) {
        const i = order[k] | 0, c4 = i * 4;
        const cx = center[c4], cy = center[c4 + 1], cz = center[c4 + 2];
        const ex = m[0] * cx + m[4] * cy + m[8] * cz + m[12], ey = m[1] * cx + m[5] * cy + m[9] * cz + m[13], ez = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
        if (ez > -1e-4) continue;
        const qx = p[0] * ex + p[4] * ey + p[8] * ez + p[12], qy = p[1] * ex + p[5] * ey + p[9] * ez + p[13];
        const qz = p[2] * ex + p[6] * ey + p[10] * ez + p[14], qw = p[3] * ex + p[7] * ey + p[11] * ez + p[15];
        const bound = 1.2 * qw;
        if (qx < -bound || qx > bound || qy < -bound || qy > bound) continue;
        const a0 = covA[c4], a1 = covA[c4 + 1], a2 = covA[c4 + 2], a3 = covA[c4 + 3], b0 = covB[c4], b1 = covB[c4 + 1];
        const iz = 1 / -ez, zz = 1 / (ez * ez);
        const j00 = fx * iz, j02 = fx * ex * zz, j11 = fy * iz, j12 = fy * ey * zz;
        const t00 = j00 * m[0] + j02 * m[2], t01 = j00 * m[4] + j02 * m[6], t02 = j00 * m[8] + j02 * m[10];
        const t10 = j11 * m[1] + j12 * m[2], t11 = j11 * m[5] + j12 * m[6], t12 = j11 * m[9] + j12 * m[10];
        const v0x = a0 * t00 + a1 * t01 + a2 * t02, v0y = a1 * t00 + a3 * t01 + b0 * t02, v0z = a2 * t00 + b0 * t01 + b1 * t02;
        const v1x = a0 * t10 + a1 * t11 + a2 * t12, v1y = a1 * t10 + a3 * t11 + b0 * t12, v1z = a2 * t10 + b0 * t11 + b1 * t12;
        const ca = t00 * v0x + t01 * v0y + t02 * v0z + 0.3, cb = t10 * v0x + t11 * v0y + t12 * v0z, cc = t10 * v1x + t11 * v1y + t12 * v1z + 0.3;
        const half = 0.5 * (ca - cc), mid = 0.5 * (ca + cc), rad = Math.sqrt(half * half + cb * cb);
        const l1 = mid + rad, l2 = Math.max(mid - rad, 0.1);
        let dx, dy;
        if (Math.abs(cb) > 1e-9) {
          dx = cb;
          dy = l1 - ca;
          const len = Math.sqrt(dx * dx + dy * dy);
          dx /= len;
          dy /= len;
        } else if (ca >= cc) (dx = 1), (dy = 0);
        else (dx = 0), (dy = 1);
        const s1 = Math.min(Math.sqrt(2 * l1), most), s2 = Math.min(Math.sqrt(2 * l2), most);
        const alpha = col[c4 + 3] / 255;
        if (alpha < 1 / 255) continue;
        // (its middle on the drawing, y down, and the box its ellipse fits in)
        const sx = (qx / qw * 0.5 + 0.5) * w, sy = (0.5 - qy / qw * 0.5) * h, dz = qz / qw;
        const rx = 2 * Math.sqrt(s1 * s1 * dx * dx + s2 * s2 * dy * dy), ry = 2 * Math.sqrt(s1 * s1 * dy * dy + s2 * s2 * dx * dx);
        const x0 = Math.max(0, Math.ceil(sx - rx - 0.5)), x1 = Math.min(w - 1, Math.floor(sx + rx - 0.5));
        const y0 = Math.max(0, Math.ceil(sy - ry - 0.5)), y1 = Math.min(h - 1, Math.floor(sy + ry - 0.5));
        if (x0 > x1 || y0 > y1) continue;
        const cr = col[c4], cg = col[c4 + 1], cbl = col[c4 + 2];
        const k1x = dx / s1, k1y = dy / s1, k2x = -dy / s2, k2y = dx / s2;
        for (let y = y0; y <= y1; y++) {
          const oy = sy - (y + 0.5);
          let j = y * w + x0;
          for (let x = x0; x <= x1; x++, j++) {
            if (dz > depth[j]) continue;
            const ox = x + 0.5 - sx;
            const u = ox * k1x + oy * k1y, v = ox * k2x + oy * k2y;
            const A = -(u * u + v * v);
            if (A < -4) continue;
            const B = Math.exp(A) * alpha;
            if (B < 1 / 255) continue;
            const d = color[j], keep = 1 - B;
            const R = Math.round(B * cr + (d & 255) * keep), G = Math.round(B * cg + ((d >>> 8) & 255) * keep), Bl = Math.round(B * cbl + ((d >>> 16) & 255) * keep);
            const a = Math.round(255 * B + (d >>> 24) * keep);
            color[j] = (a << 24) | (Bl << 16) | (G << 8) | R;
          }
        }
      }
    }
  }

  const FACING = { inv: null, v: null };
  const isSplats = (m) => !!(m && m.isShaderMaterial && m.uniforms && m.uniforms.tCenter && m.uniforms.tCovA && m.uniforms.tColor);

  // The scene's lights as three.js r128 lights a matte surface (without physicallyCorrectLights): the hemisphere's
  // sky to ground by the way it faces, each directional light by how squarely it faces it, ambient light everywhere.
  function lightsOf(list) {
    const T = global.THREE;
    const L = { amb: [0, 0, 0], hemi: [], dir: [] };
    const a = new T.Vector3(), b = new T.Vector3();
    for (const l of list) {
      const k = l.intensity ?? 1, c = l.color;
      if (l.isAmbientLight) {
        L.amb[0] += c.r * k; L.amb[1] += c.g * k; L.amb[2] += c.b * k;
      } else if (l.isHemisphereLight) {
        a.setFromMatrixPosition(l.matrixWorld).normalize();
        L.hemi.push([a.x, a.y, a.z, c.r * k, c.g * k, c.b * k, l.groundColor.r * k, l.groundColor.g * k, l.groundColor.b * k]);
      } else if (l.isDirectionalLight || l.isPointLight || l.isSpotLight) {
        // (point and spot lights taken as shining from where they are towards the middle of things)
        a.setFromMatrixPosition(l.matrixWorld);
        if (l.target) b.setFromMatrixPosition(l.target.matrixWorld);
        else b.set(0, 0, 0);
        a.sub(b).normalize();
        L.dir.push([a.x, a.y, a.z, c.r * k, c.g * k, c.b * k]);
      }
    }
    if (!L.hemi.length && !L.dir.length && !L.amb[0] && !L.amb[1] && !L.amb[2]) L.amb = [1, 1, 1]; // (no lights: as it is)
    L.key = JSON.stringify([L.amb, L.hemi, L.dir]);
    return L;
  }

  // The light on a surface facing x, y, z (unit, the world's frame): out[0..2].
  function lightAt(L, x, y, z, out) {
    let r = L.amb[0], g = L.amb[1], b = L.amb[2];
    for (const h of L.hemi) {
      const t = 0.5 * (x * h[0] + y * h[1] + z * h[2]) + 0.5;
      r += h[6] + (h[3] - h[6]) * t; g += h[7] + (h[4] - h[7]) * t; b += h[8] + (h[5] - h[8]) * t;
    }
    for (const d of L.dir) {
      const k = x * d[0] + y * d[1] + z * d[2];
      if (k > 0) (r += d[3] * k), (g += d[4] * k), (b += d[5] * k);
    }
    out[0] = r; out[1] = g; out[2] = b;
    return out;
  }

  // ...facing x, y, z and facing the other way: out[0..2] and out[3..5].
  function lightBoth(L, x, y, z, out) {
    let r = L.amb[0], g = L.amb[1], b = L.amb[2], R = r, G = g, B = b;
    for (const h of L.hemi) {
      const d = x * h[0] + y * h[1] + z * h[2], t = 0.5 * d + 0.5, u = 0.5 - 0.5 * d;
      r += h[6] + (h[3] - h[6]) * t; g += h[7] + (h[4] - h[7]) * t; b += h[8] + (h[5] - h[8]) * t;
      R += h[6] + (h[3] - h[6]) * u; G += h[7] + (h[4] - h[7]) * u; B += h[8] + (h[5] - h[8]) * u;
    }
    for (const d of L.dir) {
      const k = x * d[0] + y * d[1] + z * d[2];
      if (k > 0) (r += d[3] * k), (g += d[4] * k), (b += d[5] * k);
      else if (k < 0) (R -= d[3] * k), (G -= d[4] * k), (B -= d[5] * k);
    }
    out[0] = r; out[1] = g; out[2] = b; out[3] = R; out[4] = G; out[5] = B;
    return out;
  }

  // A drawn pixel d and a colour (0..255) over it, opacity solid.
  function mix(d, R, G, B, opacity) {
    const keep = 1 - opacity;
    const r = Math.round(R * opacity + (d & 255) * keep), g = Math.round(G * opacity + ((d >>> 8) & 255) * keep), b = Math.round(B * opacity + ((d >>> 16) & 255) * keep);
    const a = Math.round(255 * opacity + (d >>> 24) * keep);
    return (a << 24) | (b << 16) | (g << 8) | r;
  }

  // Corner records: x, y, z, w (clip space; projected: pixels, depth, 1/w), r, g, b, u, v (projected: u/w, v/w).
  const RECORDS = [new Float64Array(9), new Float64Array(9), new Float64Array(9)];
  const PROJ = [new Float64Array(9), new Float64Array(9), new Float64Array(9)];
  const CUT = [new Float64Array(9), new Float64Array(9), new Float64Array(9), new Float64Array(9)];

  // A triangle cut where it crosses the near side of what's seen (z = -w): the corners left, in CUT; how many.
  function nearCut(a, b, c) {
    const src = [a, b, c];
    let k = 0;
    for (let i = 0; i < 3; i++) {
      const p = src[i], q = src[(i + 1) % 3];
      const dp = p[2] + p[3], dq = q[2] + q[3];
      if (dp >= 0) CUT[k++].set(p);
      if ((dp >= 0) !== (dq >= 0)) {
        const t = dp / (dp - dq), o = CUT[k++];
        for (let j = 0; j < 9; j++) o[j] = p[j] + (q[j] - p[j]) * t;
      }
    }
    return k;
  }

  // One projected triangle filled: a, b, c are [x, y (pixels, y down), z (depth), 1/w, r, g, b (linear colour, or the
  // light times the colour with a picture), u/w, v/w]; F, how it's drawn.
  function fill(S, a, b, c, F) {
    const W = S.w, H = S.h;
    const x0 = a[0], y0 = a[1], x1 = b[0], y1 = b[1], x2 = c[0], y2 = c[1];
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (!(area > 1e-10 || area < -1e-10)) return;
    let minX = Math.ceil(Math.min(x0, x1, x2) - 0.5), maxX = Math.floor(Math.max(x0, x1, x2) - 0.5);
    let minY = Math.ceil(Math.min(y0, y1, y2) - 0.5), maxY = Math.floor(Math.max(y0, y1, y2) - 0.5);
    if (minX < 0) minX = 0;
    if (minY < 0) minY = 0;
    if (maxX > W - 1) maxX = W - 1;
    if (maxY > H - 1) maxY = H - 1;
    if (minX > maxX || minY > maxY) return;
    const ia = 1 / area, ex1 = x1 - x0, ey1 = y1 - y0, ex2 = x2 - x0, ey2 = y2 - y0;
    // (the weights of b and c at a point: l1 = A1 X + B1, l2 = A2 X + B2, X = px - x0; a's 1 - l1 - l2)
    const A1 = ey2 * ia, A2 = -ey1 * ia, A0 = -A1 - A2;
    // (each value's change per pixel across)
    const dz1 = b[2] - a[2], dz2 = c[2] - a[2], zx = A1 * dz1 + A2 * dz2;
    const dr1 = b[4] - a[4], dr2 = c[4] - a[4], rx = A1 * dr1 + A2 * dr2;
    const dg1 = b[5] - a[5], dg2 = c[5] - a[5], gx = A1 * dg1 + A2 * dg2;
    const db1 = b[6] - a[6], db2 = c[6] - a[6], bx = A1 * db1 + A2 * db2;
    const tex = F.tex;
    let dw1 = 0, dw2 = 0, wx = 0, du1 = 0, du2 = 0, ux = 0, dv1 = 0, dv2 = 0, vx = 0;
    if (tex) {
      dw1 = b[3] - a[3]; dw2 = c[3] - a[3]; wx = A1 * dw1 + A2 * dw2;
      du1 = b[7] - a[7]; du2 = c[7] - a[7]; ux = A1 * du1 + A2 * du2;
      dv1 = b[8] - a[8]; dv2 = c[8] - a[8]; vx = A1 * dv1 + A2 * dv2;
    }
    const color = S.color, depth = S.depth, enc = S.encode;
    const depthTest = F.depthTest, depthWrite = F.depthWrite, blend = F.blend, opacity = F.opacity, alphaTest = F.alphaTest;
    const er = F.em[0], eg = F.em[1], eb = F.em[2];
    const EPS = 1e-7;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5 - y0;
      const B1 = -ex2 * py * ia, B2 = ex1 * py * ia, B0 = 1 - B1 - B2;
      // (the pixels across this row inside all three sides)
      let lo = minX, hi = maxX;
      if (A0 > 0) lo = Math.max(lo, Math.ceil(-B0 / A0 + x0 - 0.5 - EPS));
      else if (A0 < 0) hi = Math.min(hi, Math.floor(-B0 / A0 + x0 - 0.5 + EPS));
      else if (B0 < -EPS) continue;
      if (A1 > 0) lo = Math.max(lo, Math.ceil(-B1 / A1 + x0 - 0.5 - EPS));
      else if (A1 < 0) hi = Math.min(hi, Math.floor(-B1 / A1 + x0 - 0.5 + EPS));
      else if (B1 < -EPS) continue;
      if (A2 > 0) lo = Math.max(lo, Math.ceil(-B2 / A2 + x0 - 0.5 - EPS));
      else if (A2 < 0) hi = Math.min(hi, Math.floor(-B2 / A2 + x0 - 0.5 + EPS));
      else if (B2 < -EPS) continue;
      if (lo > hi) continue;
      const X = lo + 0.5 - x0, l1 = A1 * X + B1, l2 = A2 * X + B2;
      let z = a[2] + l1 * dz1 + l2 * dz2, r = a[4] + l1 * dr1 + l2 * dr2, g = a[5] + l1 * dg1 + l2 * dg2, bl = a[6] + l1 * db1 + l2 * db2;
      let j = y * W + lo;
      if (!tex) {
        for (let x = lo; x <= hi; x++, j++, z += zx, r += rx, g += gx, bl += bx) {
          if (depthTest && z > depth[j]) continue;
          const R = enc[step(r + er)], G = enc[step(g + eg)], B = enc[step(bl + eb)];
          if (blend) color[j] = mix(color[j], R, G, B, opacity);
          else color[j] = (255 << 24) | (B << 16) | (G << 8) | R;
          if (depthWrite) depth[j] = z;
        }
        continue;
      }
      let iw = a[3] + l1 * dw1 + l2 * dw2, uw = a[7] + l1 * du1 + l2 * du2, vw = a[8] + l1 * dv1 + l2 * dv2;
      const tw = tex.w, th = tex.h, td = tex.data, tm = tex.m, srgb = tex.srgb, flipY = tex.flipY, clampS = tex.clampS, clampT = tex.clampT;
      for (let x = lo; x <= hi; x++, j++, z += zx, r += rx, g += gx, bl += bx, iw += wx, uw += ux, vw += vx) {
        if (depthTest && z > depth[j]) continue;
        let u = uw / iw, v = vw / iw;
        if (tm) {
          const u2 = tm[0] * u + tm[3] * v + tm[6];
          v = tm[1] * u + tm[4] * v + tm[7];
          u = u2;
        }
        u = clampS ? (u < 0 ? 0 : u > 1 ? 1 : u) : u - Math.floor(u);
        v = clampT ? (v < 0 ? 0 : v > 1 ? 1 : v) : v - Math.floor(v);
        let tx = (u * tw) | 0, ty = ((flipY ? 1 - v : v) * th) | 0;
        if (tx >= tw) tx = tw - 1;
        if (ty >= th) ty = th - 1;
        if (ty < 0) ty = 0;
        const t = td[ty * tw + tx];
        const ta = (t >>> 24) / 255;
        if (alphaTest && ta * opacity < alphaTest) continue;
        const tr = srgb ? TO_LINEAR[t & 255] : (t & 255) / 255, tg = srgb ? TO_LINEAR[(t >>> 8) & 255] : ((t >>> 8) & 255) / 255, tb = srgb ? TO_LINEAR[(t >>> 16) & 255] : ((t >>> 16) & 255) / 255;
        const R = enc[step(r * tr + er)], G = enc[step(g * tg + eg)], B = enc[step(bl * tb + eb)];
        if (blend) color[j] = mix(color[j], R, G, B, opacity * ta);
        else color[j] = (255 << 24) | (B << 16) | (G << 8) | R;
        if (depthWrite) depth[j] = z;
      }
    }
  }

  global.Soft3D = { webgl, Renderer };
})(window);
