/**
 * model-view.js — a 3D model shown to look around (the 3D Models page, models.js): turned, zoomed and moved with the
 * mouse or a finger (three.js's OrbitControls), or with your hands in front of the camera: pinch (thumb and index
 * fingertips together) and move to turn it, pinch with both hands and spread them apart or together to zoom, and move
 * both pinches together to move it.
 *
 *   const view = ModelView.create(containerEl, { grid: true })
 *   await view.show(glb, { metresPerUnit })   // a GLB (ArrayBuffer), framed to fit
 *   view.frame()                              // fit the model in the view again
 *   view.hands(hands, { mirrored })           // HandTracker's hands, each frame (imageLandmarks used)
 *   view.setGrid(true/false)
 *   view.object                               // the model shown (a three.js object), or null
 *   view.picture(size)                        // a PNG data URL of what's shown, size x size
 *   view.borrow(draw)                         // draw() in place of drawing it, its size left alone (glasses-view.js); null: given back
 *   view.dispose()
 *   ModelView.picture(object, size)           // a picture of any three.js object (the library's pictures)
 *   ModelView.load(glb)                       -> its three.js scene (GLTFLoader)
 *   ModelView.release(object)                 // its geometries, materials and pictures freed
 */

(function (global) {
  const PINCH_ON = 0.35;   // thumb-index tip distance over the hand's size (wrist to middle knuckle): a pinch ...
  const PINCH_OFF = 0.55;  // ... and let go (a gap between the two, so it doesn't flicker)

  function load(glb) {
    const T = global.THREE;
    return new Promise((resolve, reject) => {
      new T.GLTFLoader().parse(glb, "", (gltf) => resolve(gltf.scene), (e) => reject(new Error(`The model couldn't be shown: ${e.message || e}`)));
    });
  }

  function release(object) {
    if (!object) return;
    object.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      for (const m of [].concat(o.material || [])) {
        if (!m) continue;
        for (const v of Object.values(m)) if (v && v.isTexture) v.dispose();
        m.dispose();
      }
    });
  }

  // Points drawn a few pixels wide (glTF's points are 1 pixel), so a point cloud can be seen; and a mesh's faces
  // drawn from both sides: scans' faces aren't always turned outwards, and a scanned room is seen from inside.
  function pointsVisible(object) {
    const T = global.THREE;
    object.traverse((o) => {
      // (a splat build's splats, model-splat.js: drawn as splats where a model's shown, else left out, not as dots)
      if (o.isPoints && o.geometry && (o.geometry.getAttribute("_scale") || o.geometry.getAttribute("__scale"))) o.visible = false;
      else if (o.isPoints && o.material) {
        o.material.size = Math.max(o.material.size || 1, 2.5);
        o.material.sizeAttenuation = false;
      } else if (o.isMesh) {
        for (const m of [].concat(o.material || [])) if (m) m.side = T.DoubleSide;
      }
    });
  }

  function lights(scene) {
    const T = global.THREE;
    scene.add(new T.HemisphereLight(0xffffff, 0x444450, 1.0));
    const sun = new T.DirectionalLight(0xffffff, 0.6);
    sun.position.set(3, 5, 4);
    scene.add(sun);
  }

  // The camera placed to see the whole of box from a three-quarter view, looking at its middle.
  function fit(camera, box, controls) {
    const T = global.THREE;
    const size = box.getSize(new T.Vector3());
    const middle = box.getCenter(new T.Vector3());
    const radius = Math.max(size.length() / 2, 1e-6);
    const dist = radius / Math.sin((camera.fov * Math.PI) / 360) * 1.15;
    const dir = new T.Vector3(0.55, 0.45, 1).normalize();
    camera.position.copy(middle).addScaledVector(dir, dist);
    camera.near = Math.max(dist / 1000, radius / 1000);
    camera.far = dist * 100 + radius * 10;
    camera.updateProjectionMatrix();
    camera.lookAt(middle);
    if (controls) {
      controls.target.copy(middle);
      controls.minDistance = radius * 0.05;
      controls.maxDistance = dist * 20;
      controls.update();
    }
    return { middle, radius };
  }

  // three.js's WebGLRenderer, or where the browser has no WebGL (Chrome with graphics acceleration off, or no graphics
  // card it can use: from Chrome 159 it no longer turns to its own software WebGL there), the same drawn on the
  // processor (soft-3d.js; the user, 2026-12-12: "make them work without it too").
  function renderer3d(opts) {
    const T = global.THREE;
    if (global.Soft3D && !global.Soft3D.webgl()) return new global.Soft3D.Renderer(opts);
    return new T.WebGLRenderer(opts);
  }

  function picture(object, size = 256) {
    const T = global.THREE;
    let renderer = null;
    try {
      // (no picture, rather than no model, where 3D can't be had at all; on the processor drawn twice the size and
      // made smaller, for smooth edges)
      renderer = renderer3d({ antialias: true, alpha: true, preserveDrawingBuffer: true, supersample: 2 });
      renderer.setSize(size, size);
      renderer.outputEncoding = T.sRGBEncoding;
      const scene = new T.Scene();
      lights(scene);
      const holder = new T.Group();
      holder.add(object.clone());
      pointsVisible(holder);
      scene.add(holder);
      const camera = new T.PerspectiveCamera(35, 1, 0.01, 1000);
      const box = new T.Box3().setFromObject(holder);
      if (box.isEmpty()) return "";
      fit(camera, box);
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL("image/png");
    } catch (e) {
      console.warn("The model's picture couldn't be made:", e);
      return "";
    } finally {
      if (renderer) {
        renderer.dispose();
        if (renderer.forceContextLoss) renderer.forceContextLoss();
      }
    }
  }

  function create(container, opts = {}) {
    const T = global.THREE;
    const scene = new T.Scene();
    scene.background = new T.Color(opts.background != null ? opts.background : 0x14161b);
    lights(scene);
    const camera = new T.PerspectiveCamera(40, 1, 0.01, 1000);
    camera.position.set(0, 0.5, 2);
    const renderer = renderer3d({ antialias: true, preserveDrawingBuffer: true });
    // (on the processor a pixel for each of the page's: each drawn pixel takes time there)
    renderer.setPixelRatio(renderer.isSoft ? 1 : Math.min(global.devicePixelRatio || 1, 2));
    renderer.outputEncoding = T.sRGBEncoding;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "none";
    const controls = new T.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.screenSpacePanning = true;

    const holder = new T.Group();
    scene.add(holder);
    let grid = null;
    let wantGrid = opts.grid !== false;
    let object = null;
    let radius = 1;
    let alive = true;
    let borrowed = null; // (seen through XR glasses: drawn, and its size set, by glasses-view.js meanwhile)

    function resize() {
      if (borrowed) return;
      const w = container.clientWidth || 300;
      const h = container.clientHeight || 300;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    const observer = global.ResizeObserver ? new global.ResizeObserver(resize) : null;
    if (observer) observer.observe(container);
    resize();

    function loop() {
      if (!alive) return;
      requestAnimationFrame(loop);
      if (document.hidden) return;
      controls.update();
      if (borrowed) borrowed();
      else renderer.render(scene, camera);
    }
    loop();

    function borrow(draw) {
      borrowed = draw || null;
      if (!borrowed) resize();
    }

    function placeGrid(box) {
      if (grid) {
        scene.remove(grid);
        grid.geometry.dispose();
        grid.material.dispose();
        grid = null;
      }
      if (!wantGrid || !box || box.isEmpty()) return;
      const size = box.getSize(new T.Vector3());
      const span = Math.max(size.x, size.z) * 2.5 || 1;
      grid = new T.GridHelper(span, 20, 0x3a3d48, 0x24262d);
      const middle = box.getCenter(new T.Vector3());
      grid.position.set(middle.x, box.min.y, middle.z);
      scene.add(grid);
    }

    function frame() {
      if (!object) return;
      const box = new T.Box3().setFromObject(holder);
      if (box.isEmpty()) return;
      radius = fit(camera, box, controls).radius;
      placeGrid(box);
    }

    async function show(glbOrObject) {
      const next = glbOrObject && glbOrObject.isObject3D ? glbOrObject : await load(glbOrObject);
      if (!alive) {
        release(next);
        return null;
      }
      if (object) {
        holder.remove(object);
        release(object);
      }
      object = next;
      pointsVisible(object);
      // (a splat build's splats drawn as splats, the way chosen last: ModelSplat.look)
      if (global.ModelSplat && global.ModelSplat.has(object)) global.ModelSplat.show(object, global.ModelSplat.look());
      holder.add(object);
      frame();
      return object;
    }

    // ----- Hands: pinch and move to turn it, two pinches to zoom and move it -----
    const pinchState = new Map();
    let last = null; // { keys, points } of the last frame's pinches
    const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

    function hands(list, { mirrored = false } = {}) {
      const pinches = [];
      const seen = new Set();
      for (const [i, h] of (list || []).entries()) {
        const p = h.imageLandmarks || h.rawImageLandmarks || h.landmarks;
        if (!p || p.length < 21) continue;
        const key = h.handedness || String(i);
        seen.add(key);
        const size = dist2(p[0], p[9]) || 1e-6;
        const gap = dist2(p[4], p[8]) / size;
        const pinching = pinchState.get(key) ? gap < PINCH_OFF : gap < PINCH_ON;
        pinchState.set(key, pinching);
        if (!pinching) continue;
        const x = (p[4].x + p[8].x) / 2;
        pinches.push({ key, x: mirrored ? 1 - x : x, y: (p[4].y + p[8].y) / 2 });
      }
      for (const key of [...pinchState.keys()]) if (!seen.has(key)) pinchState.delete(key);
      pinches.sort((a, b) => (a.key < b.key ? -1 : 1));
      const keys = pinches.map((p) => p.key).join(",");
      if (!pinches.length || !last || last.keys !== keys) {
        last = pinches.length ? { keys, points: pinches } : null;
        return pinches.length;
      }
      const offset = camera.position.clone().sub(controls.target);
      const spherical = new T.Spherical().setFromVector3(offset);
      if (pinches.length === 1) {
        // Turn: across the picture, once round; up and down, half round.
        const dx = pinches[0].x - last.points[0].x;
        const dy = pinches[0].y - last.points[0].y;
        spherical.theta -= dx * Math.PI * 2;
        spherical.phi = Math.min(Math.PI - 0.05, Math.max(0.05, spherical.phi - dy * Math.PI));
      } else {
        // Zoom: the two pinches' gap, now over before; move: their middle.
        const now = dist2(pinches[0], pinches[1]);
        const before = dist2(last.points[0], last.points[1]);
        if (now > 0.01 && before > 0.01) {
          spherical.radius = Math.min(controls.maxDistance || Infinity, Math.max(controls.minDistance || 0, spherical.radius * (before / now)));
        }
        const mx = (pinches[0].x + pinches[1].x - last.points[0].x - last.points[1].x) / 2;
        const my = (pinches[0].y + pinches[1].y - last.points[0].y - last.points[1].y) / 2;
        const right = new T.Vector3().setFromMatrixColumn(camera.matrix, 0);
        const up = new T.Vector3().setFromMatrixColumn(camera.matrix, 1);
        const k = spherical.radius * 1.2;
        const move = right.multiplyScalar(-mx * k).add(up.multiplyScalar(my * k));
        controls.target.add(move);
      }
      offset.setFromSpherical(spherical);
      camera.position.copy(controls.target).add(offset);
      camera.lookAt(controls.target);
      last = { keys, points: pinches };
      return pinches.length;
    }

    function setGrid(on) {
      wantGrid = !!on;
      placeGrid(object ? new T.Box3().setFromObject(holder) : null);
    }

    function snapshot(size = 256) {
      return object ? picture(object, size) : "";
    }

    function dispose() {
      alive = false;
      if (observer) observer.disconnect();
      controls.dispose();
      if (object) release(object);
      renderer.dispose();
      if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
    }

    return {
      show, frame, hands, setGrid, dispose, borrow, picture: snapshot,
      get object() { return object; },
      get radius() { return radius; },
      scene, camera, renderer, controls, holder,
    };
  }

  // A model's bounds from its points themselves, where they are (three.js's Box3.setFromObject turns each part's own
  // bounds with the part: bigger than the model where a part is turned, as the builders' and scanning apps' are).
  function box(object) {
    const T = global.THREE, b = new T.Box3(), v = new T.Vector3();
    object.updateMatrixWorld(true);
    object.traverse((o) => {
      const pos = o.geometry && o.geometry.getAttribute && o.geometry.getAttribute("position");
      if (!pos || !(o.isMesh || o.isPoints || o.isLine) || o.visible === false) return;
      for (let i = 0; i < pos.count; i++) b.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
    });
    return b;
  }

  global.ModelView = { create, picture, load, release, fit, box };
})(window);
