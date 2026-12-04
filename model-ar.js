/**
 * model-ar.js — a model from the library seen in AR, standing in the room through the camera at its real size (the
 * user, 2026-12-02: "See models in AR": Quick Look on iPhones, Scene Viewer's kind on Android, and from the website):
 *   the iPhone app      its own AR Quick Look (the ModelAR plugin: ios/App/App/ModelAR.swift), given the model as USDZ
 *   the Android app     its own AR view (the ModelAR plugin: ARCore, android/.../ModelArActivity.java), given the model
 *                       as a "pack" of plain meshes in metres (pack below)
 *   Chrome on Android   WebXR's AR in the page (three.js, a hit test: tap the floor or a table to put it there)
 *   Safari (iPhone)     AR Quick Look, the USDZ made here
 * Its real size: the model's metresPerUnit when it's set, else made 30 cm across (said so).
 *
 *   await ModelAR.kind()                 -> "ios-app" | "android-app" | "webxr" | "quicklook" | null (no AR here)
 *   await ModelAR.show(entry, glb, { note })   note(text): what to say meanwhile
 *   await ModelAR.pack(glb, metresPerUnit) -> Uint8Array (the Android app's: pack's layout below)
 */

(function (global) {
  const UNKNOWN_SIZE_M = 0.3; // (a model without its real size: this long, its longest side)
  const TEXTURE_MOST = 2048;   // (a picture on a phone's graphics: at most this across)
  const cap = global.Capacitor;
  const native = !!(cap && (cap.isNativePlatform ? cap.isNativePlatform() : cap.platform && cap.platform !== "web"));
  const platform = native && typeof cap.getPlatform === "function" ? cap.getPlatform() : "";
  const plugin = () => (native && cap.isPluginAvailable && cap.isPluginAvailable("ModelAR") ? (typeof cap.registerPlugin === "function" ? cap.registerPlugin("ModelAR") : cap.Plugins.ModelAR) : null);

  let kindKnown;
  async function kind() {
    if (kindKnown !== undefined) return kindKnown;
    let k = null;
    if (plugin()) k = platform === "ios" ? "ios-app" : "android-app";
    else if (!native && global.navigator.xr && global.isSecureContext) {
      try {
        if (await global.navigator.xr.isSessionSupported("immersive-ar")) k = "webxr";
      } catch {}
    }
    if (!k && !native) {
      const a = document.createElement("a");
      if (a.relList && a.relList.supports && a.relList.supports("ar")) k = "quicklook";
    }
    return (kindKnown = k);
  }

  // The model in metres, its bottom's middle at the origin, y up (the library's models stand so): a three.js group.
  async function inMetres(glb, metresPerUnit) {
    const T = global.THREE;
    const g = await new Promise((resolve, reject) => new T.GLTFLoader().parse(glb.slice(0), "", resolve, (e) => reject(new Error(`The model couldn't be read: ${e.message || e}`))));
    const model = g.scene;
    const box = global.ModelView && global.ModelView.box ? global.ModelView.box(model) : new T.Box3().setFromObject(model);
    const size = box.getSize(new T.Vector3());
    const longest = Math.max(size.x, size.y, size.z) || 1;
    const s = metresPerUnit > 0 ? metresPerUnit : UNKNOWN_SIZE_M / longest;
    const centre = box.getCenter(new T.Vector3());
    model.position.set(-centre.x, -box.min.y, -centre.z);
    const holder = new T.Group();
    holder.scale.setScalar(s);
    holder.add(model);
    const out = new T.Group();
    out.add(holder);
    out.updateMatrixWorld(true);
    return { group: out, guessed: !(metresPerUnit > 0), size: [size.x * s, size.y * s, size.z * s] };
  }

  const sizeText = (m) => m.size.map((v) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}`).join(" × ") + " cm";

  // A vertex colour as 0-1 values. (three.js 0.128's attributes have no getComponent, and their getX gives a
  // normalized attribute's stored whole numbers, 0-255 or 0-65535, as a glTF file's bytes or shorts are loaded.)
  function colourAt(attr, i) {
    const a = attr.array;
    const most = !attr.normalized ? 1 : a instanceof Uint8Array || a instanceof Uint8ClampedArray ? 255 : a instanceof Uint16Array ? 65535
      : a instanceof Int8Array ? 127 : a instanceof Int16Array ? 32767 : 1;
    return [attr.getX(i) / most, attr.getY(i) / most, attr.getZ(i) / most];
  }

  // ----- The Android app's pack: plain meshes in metres -----
  // "HTPK", a 4-byte little-endian length, its JSON ({ meshes: [{ vertices, triangles, positions, normals, uvs, colours,
  // indices, colour: [r, g, b, a], texture: { at, bytes, type } }] }: each array's place in the bytes after it, 4-byte
  // aligned: positions, normals and uvs Float32 (x y z / u v, uvs with v down as pictures are), colours Uint8 RGBA,
  // indices Uint32; texture: a JPEG or PNG), then those bytes.
  async function pack(glb, metresPerUnit) {
    const T = global.THREE;
    const m = await inMetres(glb, metresPerUnit);
    const parts = [], chunks = [];
    let at = 0;
    const put = (bytes) => {
      const where = at;
      chunks.push(bytes);
      at += bytes.byteLength;
      const pad = (4 - (at % 4)) % 4;
      if (pad) {
        chunks.push(new Uint8Array(pad));
        at += pad;
      }
      return { at: where, bytes: bytes.byteLength };
    };
    const pictures = new Map();
    const texture = async (tex) => {
      if (!tex || !tex.image) return null;
      if (pictures.has(tex)) return pictures.get(tex);
      const img = tex.image, w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
      if (!(w > 0 && h > 0)) return null;
      const k = Math.min(1, TEXTURE_MOST / Math.max(w, h));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * k));
      c.height = Math.max(1, Math.round(h * k));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
      const got = blob ? { ...put(new Uint8Array(await blob.arrayBuffer())), type: "image/jpeg" } : null;
      pictures.set(tex, got);
      return got;
    };
    const meshes = [];
    m.group.traverse((o) => o.isMesh && o.geometry && o.geometry.getAttribute("position") && meshes.push(o));
    for (const o of meshes) {
      let g = o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      const index = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: g.getAttribute("position").count }, (_, i) => i);
      const mat = Array.isArray(o.material) ? o.material[0] : o.material || {};
      const pos = Float32Array.from(g.getAttribute("position").array);
      const nor = Float32Array.from(g.getAttribute("normal").array);
      const uvAttr = g.getAttribute("uv");
      const colAttr = g.getAttribute("color");
      let colours = null;
      if (colAttr) {
        colours = new Uint8Array(colAttr.count * 4);
        for (let i = 0; i < colAttr.count; i++) {
          // (vertex colours: linear in glTF, sRGB for the screen)
          const rgb = colourAt(colAttr, i);
          for (let c = 0; c < 3; c++) {
            const v = Math.max(0, Math.min(1, rgb[c]));
            colours[4 * i + c] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
          }
          colours[4 * i + 3] = 255;
        }
      }
      const part = {
        vertices: pos.length / 3,
        triangles: index.length / 3,
        positions: put(new Uint8Array(pos.buffer)),
        normals: put(new Uint8Array(nor.buffer)),
        uvs: uvAttr && mat.map ? put(new Uint8Array(Float32Array.from(uvAttr.array).map((v, i) => (i % 2 && mat.map.flipY !== false ? 1 - v : v)).buffer)) : null,
        colours: colours ? put(colours) : null,
        indices: put(new Uint8Array(index.buffer)),
        colour: mat.color ? [mat.color.r, mat.color.g, mat.color.b, mat.opacity != null ? mat.opacity : 1] : [1, 1, 1, 1],
        texture: uvAttr && mat.map ? await texture(mat.map) : null,
      };
      parts.push(part);
      g.dispose();
    }
    if (global.ModelView && global.ModelView.release) global.ModelView.release(m.group);
    if (!parts.length) throw new Error("AR shows surfaces: this model is a point cloud.");
    const head = new TextEncoder().encode(JSON.stringify({ meshes: parts, size: m.size, guessed: m.guessed }));
    const out = new Uint8Array(8 + head.length + at);
    out.set([0x48, 0x54, 0x50, 0x4b]);
    new DataView(out.buffer).setUint32(4, head.length, true);
    out.set(head, 8);
    let o = 8 + head.length;
    for (const c of chunks) {
      out.set(c, o);
      o += c.byteLength;
    }
    return { bytes: out, size: m.size, guessed: m.guessed };
  }

  function base64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const safeName = (n) => String(n || "model").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 80) || "model";

  // ----- AR Quick Look: the USDZ -----
  async function usdz(glb, metresPerUnit) {
    const m = await inMetres(glb, metresPerUnit);
    try {
      return { bytes: await global.ModelExport.writeUsdz(m.group), size: m.size, guessed: m.guessed };
    } finally {
      if (global.ModelView && global.ModelView.release) global.ModelView.release(m.group);
    }
  }

  // ----- WebXR's AR in the page (Chrome on Android) -----
  async function webxr(glb, metresPerUnit, note) {
    const T = global.THREE;
    const m = await inMetres(glb, metresPerUnit);
    const overlay = document.createElement("div");
    overlay.className = "ar-overlay";
    overlay.innerHTML = '<div class="ar-hint">Point at the floor or a table; tap to stand the model there (tap again to move it).</div><button type="button" class="ar-exit">Close AR</button>';
    document.body.appendChild(overlay);
    const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(global.devicePixelRatio || 1);
    renderer.setSize(global.innerWidth, global.innerHeight);
    renderer.outputEncoding = T.sRGBEncoding;
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local");
    const scene = new T.Scene();
    scene.add(new T.HemisphereLight(0xffffff, 0x666666, 1));
    const sun = new T.DirectionalLight(0xffffff, 0.6);
    sun.position.set(0.5, 1, 0.3);
    scene.add(sun);
    const camera = new T.PerspectiveCamera(70, global.innerWidth / global.innerHeight, 0.01, 50);
    const reticle = new T.Mesh(new T.RingGeometry(0.06, 0.08, 40).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ color: 0xffffff }));
    reticle.matrixAutoUpdate = false;
    reticle.visible = false;
    scene.add(reticle);
    let session;
    try {
      session = await global.navigator.xr.requestSession("immersive-ar", { requiredFeatures: ["hit-test"], optionalFeatures: ["dom-overlay"], domOverlay: { root: overlay } });
    } catch (e) {
      overlay.remove();
      renderer.dispose();
      if (global.ModelView && global.ModelView.release) global.ModelView.release(m.group);
      throw new Error(`AR couldn't start: ${e.message || e}`);
    }
    await renderer.xr.setSession(session);
    const viewer = await session.requestReferenceSpace("viewer");
    const hits = await session.requestHitTestSource({ space: viewer });
    const place = () => {
      if (!reticle.visible) return;
      m.group.position.setFromMatrixPosition(reticle.matrix);
      // (turned to face you: its front, +z, towards the camera)
      const eye = new T.Vector3().setFromMatrixPosition(renderer.xr.getCamera(camera).matrixWorld);
      m.group.rotation.set(0, Math.atan2(eye.x - m.group.position.x, eye.z - m.group.position.z), 0);
      if (!m.group.parent) scene.add(m.group);
      overlay.querySelector(".ar-hint").textContent = `${sizeText(m)}${m.guessed ? " (its real size isn't set: shown 30 cm across)" : ", its real size"}. Tap elsewhere to move it.`;
    };
    session.addEventListener("select", place);
    overlay.querySelector(".ar-exit").addEventListener("click", () => session.end());
    renderer.setAnimationLoop((t, frame) => {
      if (frame) {
        const got = frame.getHitTestResults(hits);
        const pose = got.length ? got[0].getPose(renderer.xr.getReferenceSpace()) : null;
        reticle.visible = !!pose;
        if (pose) reticle.matrix.fromArray(pose.transform.matrix);
      }
      renderer.render(scene, camera);
    });
    note(m.guessed ? "In AR: its real size isn't set, so it's shown 30 cm across (Set real size first for the true size)." : "In AR, at its real size.");
    await new Promise((resolve) => session.addEventListener("end", resolve));
    renderer.setAnimationLoop(null);
    hits.cancel && hits.cancel();
    renderer.dispose();
    overlay.remove();
    if (global.ModelView && global.ModelView.release) global.ModelView.release(m.group);
  }

  async function show(entry, glb, { note = () => {} } = {}) {
    const k = await kind();
    const mpu = entry && entry.metresPerUnit > 0 ? entry.metresPerUnit : null;
    const name = safeName(entry && entry.name);
    if (k === "webxr") return webxr(glb, mpu, note);
    if (k === "ios-app" || k === "quicklook") {
      note("Making it for AR Quick Look…");
      const u = await usdz(glb, mpu);
      const said = u.guessed ? " Its real size isn't set, so it's shown 30 cm across." : "";
      if (k === "ios-app") {
        await plugin().show({ usdz: base64(u.bytes), name });
        return note(`Opened in AR Quick Look (${sizeText(u)}).${said}`);
      }
      const url = URL.createObjectURL(new Blob([u.bytes], { type: "model/vnd.usdz+zip" }));
      const a = document.createElement("a");
      a.rel = "ar";
      a.href = url;
      a.download = `${name}.usdz`;
      a.appendChild(document.createElement("img")); // (Safari opens AR Quick Look for a link with a picture in it)
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 60000);
      return note(`Opened in AR Quick Look (${sizeText(u)}).${said}`);
    }
    if (k === "android-app") {
      note("Making it for AR…");
      const p = await pack(glb, mpu);
      // (in pieces: a big model's pack sent whole, tens of MB of text, ran the app out of memory on its way across)
      const PIECE = 1 << 20;
      for (let at = 0; at < p.bytes.length; at += PIECE) {
        note(`Making it for AR… ${Math.min(100, Math.round((100 * (at + PIECE)) / p.bytes.length))}%`);
        await plugin().add({ piece: base64(p.bytes.subarray(at, at + PIECE)), first: at === 0 });
      }
      await plugin().show({ name, guessed: p.guessed });
      return note(`Opened in AR (${sizeText(p)}).${p.guessed ? " Its real size isn't set, so it's shown 30 cm across." : ""}`);
    }
    throw new Error("AR needs a phone or tablet: Hand Tracker's iPhone or Android app, or this page in Chrome on Android or Safari on an iPhone.");
  }

  // ----- Scanning an object with the phone's own depth (the user, 2026-12-02: "Build on the phone itself" and "Build in
  // the browser itself"): the Android app's ARCore (ArScanActivity.java), or WebXR's depth in Chrome on Android -----
  // -> "android-app" | "webxr" | null
  async function canScan() {
    const k = await kind();
    if (k === "android-app") {
      const a = await plugin().available().catch(() => ({ ar: "no" }));
      return a.ar === "no" ? null : "android-app";
    }
    return k === "webxr" ? "webxr" : null;
  }

  // -> frames [{ w, h, fx, fy, cx, cy, u, pose { R, t }, depth (Uint16Array, mm), colour (a JPEG Blob) }]
  async function scan({ note = () => {} } = {}) {
    const k = await canScan();
    if (k === "android-app") {
      const r = await plugin().scan();
      note(`Reading the scan's ${r.frames} depth pictures…`);
      const res = await fetch(cap.convertFileSrc(r.file.startsWith("file://") ? r.file : `file://${r.file}`));
      if (!res.ok) throw new Error("The scan couldn't be read back.");
      return global.ModelCapture.readDepthScan(new Uint8Array(await res.arrayBuffer()));
    }
    if (k === "webxr") return scanWebXR(note);
    throw new Error("Scanning with the phone's depth needs Hand Tracker's Android app, or this page in Chrome on an Android phone with ARCore.");
  }

  // WebXR's depth (Chrome on Android with ARCore): 5 times a second while recording, its depth picture turned the way the
  // screen is, the camera's numbers from its view, where the phone was (its view's place), and the camera's picture
  // (camera-access, where the browser gives it).
  async function scanWebXR(note) {
    const EVERY_MS = 200, MOST = 300, WIDEST = 480;
    const overlay = document.createElement("div");
    overlay.className = "ar-overlay";
    overlay.innerHTML = '<div class="ar-hint">Point at the object, about 30 to 50 cm away, and press Start; then go slowly all the way round it, and round again from higher up.</div>' +
      '<button type="button" class="ar-exit">Close</button><button type="button" class="ar-go">Start</button>';
    document.body.appendChild(overlay);
    const hint = overlay.querySelector(".ar-hint"), go = overlay.querySelector(".ar-go");
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { xrCompatible: true, alpha: true }) || canvas.getContext("webgl", { xrCompatible: true, alpha: true });
    let session;
    try {
      session = await global.navigator.xr.requestSession("immersive-ar", {
        requiredFeatures: ["depth-sensing"],
        optionalFeatures: ["dom-overlay", "camera-access"],
        domOverlay: { root: overlay },
        depthSensing: { usagePreference: ["cpu-optimized"], dataFormatPreference: ["luminance-alpha", "float32"] },
      });
    } catch (e) {
      overlay.remove();
      throw new Error(`This browser can't measure depth here (WebXR's depth sensing): ${e.message || e}`);
    }
    await gl.makeXRCompatible();
    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
    const ref = await session.requestReferenceSpace("local");
    const binding = (session.enabledFeatures || []).includes("camera-access") && typeof XRWebGLBinding !== "undefined" ? new XRWebGLBinding(session, gl) : null;
    const frames = [];
    let recording = false, lastAt = 0, ended = false, pending = 0;
    const picture = document.createElement("canvas");
    const fb = gl.createFramebuffer();
    go.style.pointerEvents = "auto";
    go.addEventListener("click", () => {
      if (!recording) {
        recording = true;
        go.textContent = "Stop";
      } else session.end();
    });
    overlay.querySelector(".ar-exit").addEventListener("click", () => {
      frames.length = 0;
      session.end();
    });
    // The camera's picture (a texture for this moment only) read back small, as a JPEG
    const cameraPicture = (view) => {
      if (!binding || !view.camera) return null;
      try {
        const tex = binding.getCameraImage(view.camera);
        const w = view.camera.width, h = view.camera.height;
        if (!tex || !w || !h) return null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const px = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const k = Math.min(1, WIDEST / w), cw = Math.round(w * k), ch = Math.round(h * k);
        const full = document.createElement("canvas");
        full.width = w;
        full.height = h;
        const img = new ImageData(new Uint8ClampedArray(px.buffer), w, h);
        full.getContext("2d").putImageData(img, 0, 0);
        picture.width = cw;
        picture.height = ch;
        const g = picture.getContext("2d");
        // (read upside down: WebGL's rows go from the bottom)
        g.setTransform(1, 0, 0, -1, 0, ch);
        g.drawImage(full, 0, 0, cw, ch);
        g.setTransform(1, 0, 0, 1, 0, 0);
        return new Promise((r) => picture.toBlob(r, "image/jpeg", 0.88));
      } catch {
        return null;
      }
    };
    await new Promise((resolve) => {
      session.addEventListener("end", () => {
        ended = true;
        resolve();
      });
      const onFrame = (t, frame) => {
        if (ended) return;
        session.requestAnimationFrame(onFrame);
        const layer = session.renderState.baseLayer;
        gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const pose = frame.getViewerPose(ref);
        if (!pose) {
          hint.textContent = "Move the phone slowly to start.";
          return;
        }
        if (!recording || t - lastAt < EVERY_MS || frames.length >= MOST) return;
        lastAt = t;
        const view = pose.views[0];
        let d;
        try {
          d = frame.getDepthInformation(view);
        } catch {
          d = null;
        }
        if (!d || !d.width) return;
        const f = depthFrame(d, view);
        const shot = cameraPicture(view);
        frames.push(f);
        pending++;
        Promise.resolve(shot).then((blob) => {
          f.colour = blob || null;
          pending--;
        });
        hint.textContent = `Recording: ${frames.length} depth pictures. Go slowly all the way round, then press Stop.`;
        if (frames.length >= MOST) session.end();
      };
      session.requestAnimationFrame(onFrame);
    });
    for (let i = 0; i < 50 && pending; i++) await new Promise((r) => setTimeout(r, 100));
    overlay.remove();
    if (!frames.length) throw new Error("Stopped.");
    note(`${frames.length} depth pictures scanned.`);
    return frames;
  }

  // A WebXR depth picture turned the way its view is (its normDepthBufferFromNormView), in millimetres, with the
  // camera's numbers from the view's projection and where the phone was.
  function depthFrame(d, view) {
    const M = d.normDepthBufferFromNormView.matrix;
    const swap = Math.abs(M[1]) > Math.abs(M[0]); // (the depth picture lies across the view)
    const W = swap ? d.height : d.width, H = swap ? d.width : d.height;
    const raw = d.data instanceof ArrayBuffer ? d.data : d.data.buffer;
    const float = d.dataFormat === "float32";
    const src = float ? new Float32Array(raw) : new Uint16Array(raw);
    const k = (float ? 1 : d.rawValueToMeters) * 1000;
    const depth = new Uint16Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const nx = (x + 0.5) / W, ny = (y + 0.5) / H;
        const u = M[0] * nx + M[4] * ny + M[12], v = M[1] * nx + M[5] * ny + M[13];
        const px = Math.floor(u * d.width), py = Math.floor(v * d.height);
        if (px < 0 || py < 0 || px >= d.width || py >= d.height) continue;
        const mm = src[py * d.width + px] * k;
        depth[y * W + x] = mm > 0 && mm < 65535 ? Math.round(mm) : 0;
      }
    }
    const P = view.projectionMatrix;
    const T = view.transform.matrix; // (camera to the world: OpenGL's camera, y up, looking down -z)
    const R = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R.push(T[j * 4 + i] * (j === 0 ? 1 : -1));
    return { w: W, h: H, fx: (P[0] * W) / 2, fy: (P[5] * H) / 2, cx: (W * (1 - P[8])) / 2, cy: (H * (1 + P[9])) / 2, u: performance.timeOrigin + performance.now(),
      pose: { R, t: [T[12], T[13], T[14]] }, depth, colour: null };
  }

  // ----- Apple's Object Capture on an iPhone or iPad with LiDAR (the user, 2026-12-02: "Build on the phone itself"):
  // its own guided screen, the model made on the device in metres (ModelCapture.swift), handed back as a pack -----
  const capturePlugin = () => (native && platform === "ios" && cap.isPluginAvailable && cap.isPluginAvailable("ObjectCapture") ? (typeof cap.registerPlugin === "function" ? cap.registerPlugin("ObjectCapture") : cap.Plugins.ObjectCapture) : null);
  async function canCapture() {
    const p = capturePlugin();
    if (!p) return { ok: false, why: "" };
    return p.available().catch((e) => ({ ok: false, why: e.message || String(e) }));
  }
  // -> { glb, size (m), pictures }
  async function capture() {
    const p = capturePlugin();
    if (!p) throw new Error("Object Capture is in Hand Tracker's iPhone app.");
    const r = await p.capture();
    const bytes = Uint8Array.from(atob(r.pack), (c) => c.charCodeAt(0));
    return { glb: await fromPack(bytes), size: r.size, pictures: r.pictures };
  }

  // A pack (the layout above) made a GLB again: its meshes, each with its colour picture.
  async function fromPack(bytes) {
    const T = global.THREE;
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (String.fromCharCode(b[0], b[1], b[2], b[3]) !== "HTPK") throw new Error("That isn't a model's pack.");
    const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(4, true);
    const head = JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + n)));
    const base = 8 + n;
    const slice = (w) => b.slice(base + w.at, base + w.at + w.bytes).buffer;
    const scene = new T.Scene();
    const pictures = new Map();
    for (const m of head.meshes) {
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.BufferAttribute(new Float32Array(slice(m.positions)), 3));
      g.setAttribute("normal", new T.BufferAttribute(new Float32Array(slice(m.normals)), 3));
      if (m.uvs) g.setAttribute("uv", new T.BufferAttribute(new Float32Array(slice(m.uvs)), 2));
      if (m.colours) g.setAttribute("color", new T.BufferAttribute(new Uint8Array(slice(m.colours)), 4, true));
      g.setIndex(new T.BufferAttribute(new Uint32Array(slice(m.indices)), 1));
      const mat = new T.MeshStandardMaterial({ color: new T.Color(m.colour[0], m.colour[1], m.colour[2]), roughness: 1, metalness: 0, vertexColors: !!m.colours, side: T.DoubleSide });
      if (m.texture && m.uvs) {
        let tex = pictures.get(m.texture.at);
        if (!tex) {
          const bmp = await createImageBitmap(new Blob([slice(m.texture)], { type: m.texture.type || "image/jpeg" }));
          const c = document.createElement("canvas");
          c.width = bmp.width;
          c.height = bmp.height;
          c.getContext("2d").drawImage(bmp, 0, 0);
          if (bmp.close) bmp.close();
          tex = new T.CanvasTexture(c);
          tex.flipY = false; // (its picture places as glTF's: rows downwards)
          tex.encoding = T.sRGBEncoding;
          pictures.set(m.texture.at, tex);
        }
        mat.map = tex;
      }
      scene.add(new T.Mesh(g, mat));
    }
    const glb = await new Promise((resolve, reject) => {
      try {
        new T.GLTFExporter().parse(scene, (out) => resolve(out), { binary: true, embedImages: true });
      } catch (e) {
        reject(e);
      }
    });
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    for (const t of pictures.values()) t.dispose();
    return glb;
  }

  // Why the Android app's AR view or scan stopped last time, when it crashed (ArBase.java): a sentence, or null.
  async function lastStop() {
    if ((await kind()) !== "android-app") return null;
    const r = await plugin().lastStop().catch(() => ({}));
    return (r && r.why) || null;
  }

  global.ModelAR = { kind, lastStop, show, pack, fromPack, inMetres, canScan, scan, canCapture, capture, _depthFrame: depthFrame };
})(window);
