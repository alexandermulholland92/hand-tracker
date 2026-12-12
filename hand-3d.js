/**
 * hand-3d.js
 * Renders live 3D hand skeletons (up to two hands) and a simple simulated
 * gripper per hand using Three.js. Each gripper's orientation follows its
 * palm's quaternion, and its jaw angle follows average finger curl
 * (open hand -> open jaws, fist -> closed jaws).
 *
 * Usage:
 *   Hand3D.init(containerEl);
 *   Hand3D.update(hands); // once per frame with the HandTracker hands array (a single hand also works)
 *   Hand3D.getCanvas();   // the WebGL canvas (kept readable so it can be recorded; a 2D one without WebGL)
 *   Hand3D.setMirror(true/false); // match the 2D camera view's mirror setting
 *   Hand3D.setOptions({ shape: "picture" | "real", spin: "off" | "rotate" | "swing" });
 *     shape "real": each hand at its real size and shape (MediaPipe's world landmarks, in
 *     metres), and where a depth camera measured it, at its real distance too (the "mixed"
 *     view of geaxgx/depthai_hand_tracker's 3D example). "picture": as seen in the camera
 *     picture (a hand further away looks smaller). spin: turn the view by itself.
 *
 * A 3D model with the hands (model-place.js: a scan of an object or a room, 2026-12-01), placed in the camera's
 * space (metres: x right, y down, z away from the camera), where "Real size" puts the hands:
 *   Hand3D.setModel(object3d | null, placement)  // placement { position: [x, y, z], quaternion: [x, y, z, w], scale }
 *   Hand3D.getPlacement() / Hand3D.setPlacement(placement)
 *   Hand3D.editModel("translate" | "rotate" | "scale" | null)   // moved, turned or resized with the mouse (a gizmo)
 *   Hand3D.onModelMoved(fn)                       // fn(placement) when that has changed it
 *   Hand3D.pick(clientX, clientY)                 // the model's point under that spot, in its own units, or null
 *   Hand3D.setMarks(points, current)              // spots marked on the model (its own units), current highlighted
 *   Hand3D.setTouch([x, y, z] | null)             // a fingertip's place in the camera's space (metres), shown
 *   Hand3D.fingertip(hand)                        // the index fingertip's place in the camera's space (metres),
 *                                                 // or null without a depth camera's measurement
 */

(function (global) {
  const SCALE = 6; // landmarks are small (wrist-relative, ~0-0.3 range) — scale up for visibility
  const HIDE_AFTER_MS = 300; // ride out brief tracking dropouts before hiding a hand

  // Bone connections mirroring MediaPipe's hand skeleton structure.
  const BONES = [
    [0, 1], [1, 2], [2, 3], [3, 4],       // thumb
    [0, 5], [5, 6], [6, 7], [7, 8],       // index
    [5, 9], [9, 10], [10, 11], [11, 12],  // middle
    [9, 13], [13, 14], [14, 15], [15, 16],// ring
    [13, 17], [17, 18], [18, 19], [19, 20],// pinky
    [0, 17],                              // palm base closure
  ];

  // Colors match the Left (blue) / Right (orange) hand cards in the UI.
  // Gripper offsets are in raw camera space (same as the hand positions), so
  // each gripper sits on the outer side of its own hand in either view.
  const SIDES = {
    Left: { joint: 0x4dabf7, bone: 0xa5d8ff, palm: 0x4dabf7, jaw: 0xd0ebff, trail: [0.3, 0.67, 0.97], offsetX: 4.5 },
    Right: { joint: 0xff922b, bone: 0xffd8a8, palm: 0xff922b, jaw: 0xffe8cc, trail: [1.0, 0.57, 0.17], offsetX: -4.5 },
  };

  // --- Fading wrist motion trail ---
  const TRAIL_LENGTH = 60; // ~1-2 seconds of history depending on frame rate

  let scene, camera, renderer, controls, containerEl, mirrorGroup;
  let cameraSpace = null, model = null, gizmo = null, touchDot = null, marks = null;
  const movedListeners = new Set();
  let redraw = 0; // frames still to draw in full (a model moved, the gizmo used) with no hand in view
  let options = { shape: "picture", spin: "off" };
  const WORLD_SCALE = 8; // scene units per metre: a real hand about as big as in picture mode
  let rigs = {}; // { Left: rig, Right: rig }
  let ready = false;

  function makeRig(mirrorGroup, colors) {
    const T = global.THREE;
    const rig = { colors, lastSeen: 0, joints: [], bones: [], trailPositions: [] };

    // Hand skeleton: 21 joint spheres + bone lines, grouped so the whole hand
    // can be translated as a unit (landmarks are wrist-relative, so without
    // this the hand would never actually move through space).
    rig.handGroup = new T.Group();
    mirrorGroup.add(rig.handGroup);

    const sphereGeo = new T.SphereGeometry(0.12, 10, 10);
    const sphereMat = new T.MeshStandardMaterial({ color: colors.joint });
    for (let i = 0; i < 21; i++) {
      const m = new T.Mesh(sphereGeo, sphereMat);
      rig.handGroup.add(m);
      rig.joints.push(m);
    }
    const lineMat = new T.LineBasicMaterial({ color: colors.bone });
    for (const [a, b] of BONES) {
      const geo = new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3()]);
      const line = new T.Line(geo, lineMat);
      rig.handGroup.add(line);
      rig.bones.push({ line, a, b });
    }

    // Simple simulated gripper, offset to the side, also translates with the hand.
    rig.gripperGroup = new T.Group();
    mirrorGroup.add(rig.gripperGroup);

    const palmMat = new T.MeshStandardMaterial({ color: colors.palm });
    rig.gripperGroup.add(new T.Mesh(new T.BoxGeometry(1, 0.4, 1), palmMat));

    const jawMat = new T.MeshStandardMaterial({ color: colors.jaw });
    const jawGeo = new T.BoxGeometry(0.2, 1.4, 0.3);
    const makeJaw = (x) => {
      const pivot = new T.Group();
      pivot.position.set(x, -0.3, 0);
      const mesh = new T.Mesh(jawGeo, jawMat);
      mesh.position.set(0, -0.6, 0);
      pivot.add(mesh);
      rig.gripperGroup.add(pivot);
      return pivot;
    };
    rig.jawLeft = makeJaw(-0.5);
    rig.jawRight = makeJaw(0.5);

    // Fading trail behind the wrist, traces recent motion history.
    rig.trailGeometry = new T.BufferGeometry();
    rig.trailGeometry.setAttribute("position", new T.BufferAttribute(new Float32Array(TRAIL_LENGTH * 3), 3));
    rig.trailGeometry.setAttribute("color", new T.BufferAttribute(new Float32Array(TRAIL_LENGTH * 3), 3));
    const trailMat = new T.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 });
    rig.trailLine = new T.Line(rig.trailGeometry, trailMat);
    mirrorGroup.add(rig.trailLine);

    setRigVisible(rig, false);
    return rig;
  }

  // ---------- drawn without WebGL ----------
  // Where the browser has no WebGL (Chrome with "Use graphics acceleration when available" off, or no graphics card
  // it can use: from Chrome 159 it no longer turns to its own software WebGL there), three.js's WebGLRenderer can't
  // start, and the page stopped there. There the same scene is drawn on a 2D canvas instead: its triangles flat,
  // lit as three.js's SVGRenderer lights them, back to front (three.js's Projector, loaded only then), at most
  // 20 times a second and less when that takes long (the processor tracks the hands there too).
  const PROJECTOR = "node_modules/three/examples/js/renderers/Projector.js";

  function webglWorks() {
    try {
      const c = document.createElement("canvas");
      const gl = c.getContext("webgl2") || c.getContext("webgl");
      const lose = gl && gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
      return !!gl;
    } catch {
      return false;
    }
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`${src.split("/").pop()} couldn't be loaded`));
      document.head.appendChild(s);
    });
  }

  class FlatRenderer {
    constructor(T) {
      this.T = T;
      this.domElement = document.createElement("canvas");
      this.g = this.domElement.getContext("2d");
      this.ratio = 1;
      this.width = 1;
      this.height = 1;
      this.next = 0; // (when it may draw again)
      this.color = new T.Color();
      this.diffuse = new T.Color();
      this.ambient = new T.Color();
      this.toLight = new T.Vector3();
      this.projector = null;
      (T.Projector ? Promise.resolve() : loadScript(PROJECTOR))
        .then(() => (this.projector = new T.Projector()))
        .catch((err) => console.warn("3D view:", err.message || err));
    }
    setPixelRatio(ratio) {
      this.ratio = ratio || 1;
      this.setSize(this.width, this.height);
    }
    setSize(width, height) {
      Object.assign(this, { width, height });
      const c = this.domElement;
      c.width = Math.max(1, Math.round(width * this.ratio));
      c.height = Math.max(1, Math.round(height * this.ratio));
      c.style.width = `${width}px`;
      c.style.height = `${height}px`;
    }
    render(scene, camera) {
      const start = performance.now();
      if (!this.projector || start < this.next) return;
      const T = this.T, g = this.g, W = this.domElement.width, H = this.domElement.height, hw = W / 2, hh = H / 2;
      const x = (p) => (p.x + 1) * hw, y = (p) => (1 - p.y) * hh;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      if (scene.background && scene.background.isColor) {
        g.fillStyle = scene.background.getStyle();
        g.fillRect(0, 0, W, H);
      } else g.clearRect(0, 0, W, H);
      const data = this.projector.projectScene(scene, camera, true, true);
      this.ambient.setRGB(0, 0, 0);
      const lights = [];
      for (const light of data.lights) {
        if (light.isAmbientLight) this.ambient.add(light.color);
        else if (light.isDirectionalLight) lights.push(light);
      }
      for (const e of data.elements) {
        const m = e.material;
        if (!m || m.opacity === 0) continue;
        g.globalAlpha = m.transparent ? m.opacity : 1;
        if (e instanceof T.RenderableLine) {
          g.strokeStyle = (m.vertexColors ? e.vertexColors[0] : m.color).getStyle();
          g.lineWidth = this.ratio;
          g.beginPath();
          g.moveTo(x(e.v1.positionScreen), y(e.v1.positionScreen));
          g.lineTo(x(e.v2.positionScreen), y(e.v2.positionScreen));
          g.stroke();
        } else if (e instanceof T.RenderableFace) {
          const a = e.v1.positionScreen, b = e.v2.positionScreen, c = e.v3.positionScreen;
          if (Math.abs(a.z) > 1 || Math.abs(b.z) > 1 || Math.abs(c.z) > 1) continue;
          const color = this.color;
          if (m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial) {
            this.diffuse.copy(m.color);
            if (m.vertexColors) this.diffuse.multiply(e.color);
            color.copy(this.ambient);
            for (const light of lights) {
              const amount = e.normalModel.dot(this.toLight.setFromMatrixPosition(light.matrixWorld).normalize()) * light.intensity;
              if (amount > 0) color.r += light.color.r * amount, color.g += light.color.g * amount, color.b += light.color.b * amount;
            }
            color.multiply(this.diffuse);
            if (m.emissive) color.add(m.emissive);
          } else {
            if (m.color) color.copy(m.color);
            else color.setRGB(1, 1, 1);
            if (m.vertexColors) color.multiply(e.color);
          }
          g.fillStyle = g.strokeStyle = color.getStyle();
          g.lineWidth = 0.5 * this.ratio; // (its edges too: no hairline gaps between the triangles)
          g.beginPath();
          g.moveTo(x(a), y(a));
          g.lineTo(x(b), y(b));
          g.lineTo(x(c), y(c));
          g.closePath();
          g.fill();
          g.stroke();
        }
      }
      g.globalAlpha = 1;
      this.next = start + Math.max(50, 3 * (performance.now() - start));
    }
  }

  let observer = null;
  function init(container) {
    const T = global.THREE;
    // Started again in another place (the Recording Converter opening another take): the same view moved there.
    if (ready) {
      if (observer) observer.disconnect();
      containerEl = container;
      containerEl.innerHTML = "";
      containerEl.appendChild(renderer.domElement);
      if (global.ResizeObserver) (observer = new global.ResizeObserver(resize)).observe(containerEl);
      resize();
      return;
    }
    containerEl = container;
    const width = containerEl.clientWidth || 400;
    const height = containerEl.clientHeight || 380;

    scene = new T.Scene();
    scene.background = new T.Color(0x0e0f12);

    camera = new T.PerspectiveCamera(45, width / height, 0.1, 100);
    camera.position.set(1.5, 1.5, 11);

    // preserveDrawingBuffer keeps the last frame readable so the video
    // recorder can composite this canvas at any time.
    renderer = webglWorks() ? new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }) : new FlatRenderer(T);
    renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    containerEl.innerHTML = "";
    containerEl.appendChild(renderer.domElement);

    scene.add(new T.AmbientLight(0x606070));
    const light = new T.DirectionalLight(0xffffff, 0.9);
    light.position.set(5, 8, 6);
    scene.add(light);

    const grid = new T.GridHelper(40, 40, 0x2c2e36, 0x1c1d22);
    grid.position.y = -4;
    scene.add(grid);

    if (T.OrbitControls) {
      controls = new T.OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
    }

    // Everything lives in one group whose X scale follows the 2D view's
    // mirror setting, so left/right always match the camera panel above.
    // Raw camera space has +x to the right of the image, which is the
    // unmirrored view.
    mirrorGroup = new T.Group();
    scene.add(mirrorGroup);

    rigs = { Left: makeRig(mirrorGroup, SIDES.Left), Right: makeRig(mirrorGroup, SIDES.Right) };

    // The camera's space (metres: x right, y down, z away) in the scene, as "Real size" places the hands: a
    // metre is WORLD_SCALE, y and z turned round (half a turn about x), 1 m from the camera at the middle.
    cameraSpace = new T.Group();
    cameraSpace.position.set(0, 0, WORLD_SCALE);
    cameraSpace.rotation.x = Math.PI;
    cameraSpace.scale.setScalar(WORLD_SCALE);
    mirrorGroup.add(cameraSpace);
    touchDot = new T.Mesh(new T.SphereGeometry(0.012, 12, 12), new T.MeshBasicMaterial({ color: 0x51cf66 }));
    touchDot.visible = false;
    cameraSpace.add(touchDot);

    if (global.ResizeObserver) (observer = new global.ResizeObserver(resize)).observe(containerEl);

    ready = true;
    animate();
  }

  function resize() {
    const w = containerEl.clientWidth;
    const h = containerEl.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  let idleFrames = 0;
  function animate() {
    requestAnimationFrame(animate);
    const now = performance.now();
    for (const rig of Object.values(rigs)) {
      // (a recording played back, paused: options.hold keeps what was last drawn; update hides the hands not in it)
      if (rig.visible && !options.hold && now - rig.lastSeen > HIDE_AFTER_MS) {
        setRigVisible(rig, false);
        rig.trailPositions = [];
      }
    }
    if (controls) {
      // Swing: turn one way then the other, about 5 seconds each.
      controls.autoRotate = options.spin !== "off";
      controls.autoRotateSpeed = options.spin === "swing" ? (Math.sin(now / 1600) >= 0 ? 3 : -3) : 2;
      controls.update();
    }
    // With no hand in it, it's drawn a quarter as often (turning as fast): the graphics chip's time
    // goes to the cameras (on a Raspberry Pi, a PS4 camera's hands are found a tenth faster). A model
    // being moved is drawn every frame.
    if (redraw > 0) redraw--;
    else if (!Object.values(rigs).some((rig) => rig.visible) && ++idleFrames % 4) return;
    if (renderer && scene && camera) renderer.render(scene, camera);
  }

  function setRigVisible(rig, visible) {
    rig.visible = visible;
    rig.handGroup.visible = visible;
    rig.gripperGroup.visible = visible;
    rig.trailLine.visible = visible;
  }

  // Convert a wrist-relative landmark {x,y,z} into Three.js space
  // (image y is down / z is depth-away-from-camera, so flip both for a natural view).
  function toVec3(p) {
    return new global.THREE.Vector3(p.x * SCALE, -p.y * SCALE, -p.z * SCALE);
  }

  // Convert the raw (0-1 image-space) world wrist position into a scene
  // translation, centered so the middle of the camera frame maps to the
  // scene's origin. This is what actually moves the hand/gripper through
  // space — wrist-relative landmarks alone never do, since the wrist is
  // always (0,0,0) relative to itself.
  function toWorldTranslation(worldPos) {
    return new global.THREE.Vector3(
      (worldPos.x - 0.5) * SCALE,
      -(worldPos.y - 0.5) * SCALE,
      -worldPos.z * SCALE
    );
  }

  // Real size: the world landmarks (metres) moved so the wrist is at the origin, scaled to
  // the scene; toVec3's own SCALE is undone.
  function realLandmarks(hand) {
    const w = hand.worldLandmarks;
    const k = WORLD_SCALE / SCALE;
    return w.map((p) => ({ x: (p.x - w[0].x) * k, y: (p.y - w[0].y) * k, z: (p.z - w[0].z) * k }));
  }

  function updateRig(rig, hand) {
    const real = options.shape === "real" && hand.worldLandmarks && hand.worldLandmarks.length === 21;
    const landmarks = real ? realLandmarks(hand) : hand.landmarks;
    rig.lastSeen = performance.now();
    if (!rig.visible) setRigVisible(rig, true);

    // Move the whole hand + gripper based on the wrist's actual position in the
    // camera frame — without this, only the fingers would visibly move. With a depth
    // camera's measurement and real size on, at its measured place (x right, y down, z
    // away from the camera, mm; 1 m from the camera is the middle of the scene).
    const d = real && hand.distance;
    const worldTranslation = d
      ? new global.THREE.Vector3((d[0] / 1000) * WORLD_SCALE, -(d[1] / 1000) * WORLD_SCALE, -(d[2] / 1000 - 1) * WORLD_SCALE)
      : toWorldTranslation(hand.features.worldPosition);
    rig.handGroup.position.copy(worldTranslation);
    rig.gripperGroup.position.set(rig.colors.offsetX + worldTranslation.x, worldTranslation.y, worldTranslation.z);

    for (let i = 0; i < 21; i++) {
      rig.joints[i].position.copy(toVec3(landmarks[i]));
    }
    for (const { line, a, b } of rig.bones) {
      const pa = toVec3(landmarks[a]);
      const pb = toVec3(landmarks[b]);
      const posAttr = line.geometry.attributes.position;
      posAttr.setXYZ(0, pa.x, pa.y, pa.z);
      posAttr.setXYZ(1, pb.x, pb.y, pb.z);
      posAttr.needsUpdate = true;
    }

    // Gripper follows palm orientation (same y/z flip as joint positions, for consistency)
    const q = hand.orientation.palm;
    rig.gripperGroup.quaternion.set(q.x, -q.y, -q.z, q.w);

    // Gripper jaw angle mimics the hand's grip: open hand -> jaws spread apart (angle 0),
    // fist -> jaws swing inward to meet at center. maxAngle is derived from the hinge
    // geometry itself (pivot offset 0.5, arm length 1.3) so the tips meet exactly at
    // center rather than overshooting into a crossed "X" shape.
    const c = hand.features.fingerCurls;
    const avgCurl = (c.thumb + c.index + c.middle + c.ring + c.pinky) / 5;
    const HINGE_OFFSET = 0.5, ARM_LENGTH = 1.3;
    const maxAngle = Math.asin(HINGE_OFFSET / ARM_LENGTH); // ~22.6°, tips just touch here
    const angle = maxAngle * avgCurl; // 0 = open/spread, maxAngle = closed/touching
    rig.jawLeft.rotation.z = angle;
    rig.jawRight.rotation.z = -angle;

    updateTrail(rig, worldTranslation); // trail follows the wrist's actual position in space
  }

  function update(handsOrHand) {
    if (!ready || !handsOrHand) return;
    const list = Array.isArray(handsOrHand) ? handsOrHand : [handsOrHand];
    const used = new Set();
    for (const hand of list) {
      // Unlabeled hands (rare) take whichever rig is still free this frame.
      let side = rigs[hand.handedness] && !used.has(hand.handedness) ? hand.handedness : null;
      if (!side) side = ["Left", "Right"].find((s) => !used.has(s));
      if (!side) continue;
      used.add(side);
      updateRig(rigs[side], hand);
    }
    if (options.hold) {
      for (const [side, rig] of Object.entries(rigs)) {
        if (!used.has(side) && rig.visible) {
          setRigVisible(rig, false);
          rig.trailPositions = [];
        }
      }
      redraw = Math.max(redraw, 2);
    }
  }

  function updateTrail(rig, wristPos) {
    rig.trailPositions.push(wristPos);
    if (rig.trailPositions.length > TRAIL_LENGTH) rig.trailPositions.shift();

    const posAttr = rig.trailGeometry.attributes.position;
    const colorAttr = rig.trailGeometry.attributes.color;
    const n = rig.trailPositions.length;
    const [r, g, b] = rig.colors.trail;

    for (let i = 0; i < TRAIL_LENGTH; i++) {
      if (i < n) {
        const p = rig.trailPositions[i];
        posAttr.setXYZ(i, p.x, p.y, p.z);
        // Fade from dim (oldest) to the hand's full color (newest).
        const age = i / Math.max(n - 1, 1);
        const k = 0.25 + 0.75 * age;
        colorAttr.setXYZ(i, r * k, g * k, b * k);
      } else {
        // Collapse unused vertices onto the oldest known point so they don't draw stray lines.
        const p = rig.trailPositions[0] || { x: 0, y: 0, z: 0 };
        posAttr.setXYZ(i, p.x, p.y, p.z);
        colorAttr.setXYZ(i, 0, 0, 0);
      }
    }
    posAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    rig.trailGeometry.setDrawRange(0, n);
  }

  function getCanvas() {
    return renderer ? renderer.domElement : null;
  }

  function setMirror(mirrored) {
    if (mirrorGroup) mirrorGroup.scale.x = mirrored ? -1 : 1;
  }

  function setOptions(opts = {}) {
    options = { ...options, ...opts };
  }

  // ----- A 3D model with the hands, in the camera's space (metres) -----
  const r6 = (v) => +(+v).toFixed(6);
  const placementOf = (o) => ({ position: o.position.toArray().map(r6), quaternion: o.quaternion.toArray().map(r6), scale: r6(o.scale.x) });
  function applyPlacement(o, p) {
    if (!p) return;
    if (p.position) o.position.fromArray(p.position);
    if (p.quaternion) o.quaternion.fromArray(p.quaternion);
    if (p.scale) o.scale.setScalar(p.scale);
    o.updateMatrixWorld(true);
  }

  function setModel(object, placement) {
    if (!ready) return;
    editModel(null);
    if (model) cameraSpace.remove(model);
    model = object || null;
    marks = null;
    if (model) {
      cameraSpace.add(model);
      applyPlacement(model, placement);
    }
    redraw = 30;
  }
  const getPlacement = () => (model ? placementOf(model) : null);
  function setPlacement(p) {
    if (!model) return;
    applyPlacement(model, p);
    sizeMarks();
    redraw = 30;
  }

  let gizmoScale = 1;
  function editModel(mode) {
    const T = global.THREE;
    if (!ready) return;
    if (!mode || !model || !T.TransformControls) {
      if (gizmo) {
        gizmo.detach();
        scene.remove(gizmo);
        if (gizmo.dispose) gizmo.dispose();
        gizmo = null;
      }
      if (controls) controls.enabled = true;
      redraw = 10;
      return;
    }
    if (!gizmo) {
      gizmo = new T.TransformControls(camera, renderer.domElement);
      gizmo.addEventListener("dragging-changed", (e) => {
        if (controls) controls.enabled = !e.value;
        gizmoScale = model ? model.scale.x : 1;
        if (!e.value && model) movedListeners.forEach((fn) => fn(getPlacement()));
      });
      gizmo.addEventListener("objectChange", () => {
        // (resized evenly: the axis pulled furthest sets all three)
        if (model && gizmo.getMode() === "scale") {
          const s = model.scale.toArray();
          const k = s.reduce((best, v) => (Math.abs(v - gizmoScale) > Math.abs(best - gizmoScale) ? v : best), s[0]);
          model.scale.setScalar(Math.max(1e-6, k));
          sizeMarks();
        }
        redraw = 30;
      });
      gizmo.addEventListener("change", () => (redraw = Math.max(redraw, 10)));
      gizmo.setSize(0.8);
      scene.add(gizmo);
      gizmo.attach(model);
    }
    gizmo.setMode(mode);
    gizmo.setSpace(mode === "scale" ? "local" : "world");
    redraw = 30;
  }

  function onModelMoved(fn) {
    movedListeners.add(fn);
    return () => movedListeners.delete(fn);
  }

  // The model's point under a spot on the view (a click or tap), in the model's own units.
  function pick(clientX, clientY) {
    const T = global.THREE;
    if (!ready || !model) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new T.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new T.Raycaster();
    ray.setFromCamera(ndc, camera);
    ray.params.Points = { threshold: 0.06 };
    const targets = [];
    model.traverse((o) => (o.isMesh || o.isPoints) && !o.userData.mark && targets.push(o));
    const hit = ray.intersectObjects(targets, false)[0];
    return hit ? model.worldToLocal(hit.point.clone()).toArray().map(r6) : null;
  }

  // Spots marked on the model, drawn on it (8 mm wide whatever the model's size): the current one yellow,
  // those done green, the rest white.
  function setMarks(points, current = -1, done = 0) {
    const T = global.THREE;
    if (!ready || !model) return;
    if (marks) {
      model.remove(marks);
      marks.traverse((o) => o.geometry && o.geometry.dispose());
    }
    marks = new T.Group();
    marks.userData.mark = true;
    const geo = new T.SphereGeometry(0.008, 14, 14);
    (points || []).forEach((p, i) => {
      const color = i === current ? 0xffd43b : i < done ? 0x51cf66 : 0xf1f3f5;
      const m = new T.Mesh(geo, new T.MeshBasicMaterial({ color, depthTest: false }));
      m.renderOrder = 10;
      m.userData.mark = true;
      m.position.fromArray(p);
      if (i === current) m.userData.pulse = true;
      marks.add(m);
    });
    model.add(marks);
    sizeMarks();
    redraw = 30;
  }
  function sizeMarks() {
    if (!marks || !model) return;
    const k = 1 / Math.max(1e-9, model.scale.x);
    marks.children.forEach((m) => m.scale.setScalar(k * (m.userData.pulse ? 1.6 : 1)));
  }

  function setTouch(point) {
    if (!ready || !touchDot) return;
    touchDot.visible = !!point;
    if (point) touchDot.position.fromArray(point);
    redraw = Math.max(redraw, 4);
  }

  // The index fingertip in the camera's space (metres), where a depth camera measured the hand: measured at the
  // fingertip itself when the camera does (an OAK-D: tipDistance, mm; the user, 2026-12-01: "Utilize the oak cameras
  // depth sensor for better measurements"), else the wrist at its measured place (distance, mm) and the fingertip
  // from it by the hand's real shape (worldLandmarks), as drawn here.
  function fingertip(hand) {
    const tip = hand && hand.tipDistance;
    if (tip && tip.length >= 3 && tip[2] > 0) return [tip[0] / 1000, tip[1] / 1000, tip[2] / 1000];
    const d = hand && hand.distance;
    const w = hand && hand.worldLandmarks;
    if (!d || !w || w.length !== 21) return null;
    return [d[0] / 1000 + (w[8].x - w[0].x), d[1] / 1000 + (w[8].y - w[0].y), d[2] / 1000 + (w[8].z - w[0].z)];
  }

  global.Hand3D = {
    init, update, getCanvas, setMirror, setOptions,
    setModel, getPlacement, setPlacement, editModel, onModelMoved, pick, setMarks, setTouch, fingertip,
    _camera: () => camera, // (the view's camera: model-place.js finds a mark under a click with it)
  };
})(window);
