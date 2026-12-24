/**
 * glasses-view.js — a page's main view shown in XR glasses, made for VITURE's (the user, 2026-12-24: "make the apps
 * compatible with a viture pro headband", "As well as viture headsets"; "Look around with your head", "Real 3D"): over the
 * whole screen, on the glasses' own screen where the browser or the app can tell which one that is, black all round
 * (black is see-through in them). Head tracking, and each model's size of picture: glasses.js.
 *
 * A 3D view (3D Models, the live 3D hands, a take in 3D) is drawn by the page's own three.js, seen through the
 * glasses' own angle of view:
 *   - it stays where it is in the room as you turn your head; or turns with your head, to be seen from its sides; or
 *     you're inside it (a scanned room, at its real size where that's known); or it stays in front of your eyes;
 *   - real 3D: a picture for each eye, side by side, by itself when the glasses are in their 3D mode (their screen is
 *     twice as wide then: 3840 × 1080), or as set (3D: on, off). Its middle is where the glasses' screen seems to
 *     be; what's nearer comes out of it, what's further away goes in.
 * A picture (a camera, a call, a video) is a screen that stays where it is in the room, as big as you like, so you look
 * round in it; it follows once you turn away so far that it would be lost. Or it stays in front of your eyes. A picture
 * of two lenses side by side can be given an eye each.
 *
 * Without head tracking it's turned with a finger, the mouse or the arrow keys. In the glasses' 3D mode each eye sees
 * half the screen, so the buttons and the mouse's pointer are drawn in both.
 * On an Android phone with the glasses plugged in, the view goes to the glasses' screen, and the phone's becomes its
 * buttons and a pad to drag on (GlassesPlugin.java).
 *
 *   GlassesView.open({ title, scene, picture, mirrored, over, extra, onClose })
 *     scene: () => { renderer, scene, camera, controls, borrow(draw | null), box?() -> THREE.Box3, metresPerUnit?(), of?() }
 *       (borrow: the page's own loop calls draw() in place of drawing, and leaves the renderer's size alone, until null;
 *       box: what "You're inside it" stands in; of: () => the model shown now: each is stood in only once that's chosen
 *       for it)
 *     picture: () => a <video>, <canvas> or <img> (asked for each time it's drawn: it may be another one by then)
 *     mirrored: () => the picture is shown mirrored in the page (a <video> by its style)
 *     over: (g, w, h) => what the page shows over its picture, drawn over it here (g: a canvas's 2D context, w x h)
 *     extra: [{ label: () => text, title, key?, show?: () => bool, run }]   more buttons (the next camera, play and pause)
 *   GlassesView.close()      GlassesView.isOpen()      GlassesView.state()      GlassesView.say(text)
 *   GlassesView.button(el, spec)   // that button opens it: spec() -> what open() takes, or null (nothing to show now)
 */
(function (global) {
  const G = global.Glasses;
  if (!G) return;
  const { mul, conj, fromAngles, toAngles } = G.math;
  const DEG = Math.PI / 180, NONE = [0, 0, 0, 1];
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const cap = global.Capacitor;
  const phoneApp = !!(cap && cap.isNativePlatform && cap.isNativePlatform());

  // What's kept of how you like it, on this device.
  const KEY = "glasses.view";
  const kept = { real: "auto", scene: "room", picture: "room", depth: 1 };
  try {
    Object.assign(kept, JSON.parse(localStorage.getItem(KEY) || "{}"));
  } catch {}
  const keep = (changes) => {
    Object.assign(kept, changes);
    try {
      localStorage.setItem(KEY, JSON.stringify(kept));
    } catch {}
  };

  const REAL = { auto: "3D: auto", on: "3D: on", off: "3D: off" };
  const MODES = {
    scene: { room: "Stays in the room", turn: "Turns with your head", inside: "You're inside it", fixed: "Stays in view" },
    picture: { room: "Stays in the room", fixed: "Stays in view" },
  };
  const DEPTHS = [0.5, 1, 1.5, 2];
  const WIDE = 3.2; // a screen this many times as wide as it's high is the glasses' in their 3D mode (32:9 or 32:10)
  const APART = 0.03; // the eyes, for a model: apart by this much of its distance (at Depth 1: a little more than real)
  const EYES_M = 0.063, SCREEN_M = 3; // two eyes, and how far away the glasses' screen seems to be (m), for a room's real size
  const HIDE_MS = 4000;

  const CSS = `
html.in-glasses { overflow: hidden; }
.gv { position: fixed; inset: 0; z-index: 2147483000; background: #000; color: #eceef2; overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none; font: 500 clamp(13px, 2vh, 24px)/1.35 var(--font, system-ui, sans-serif); }
.gv.two, .gv.two * { cursor: none !important; }
.gv > canvas { position: absolute !important; left: 0; top: 0; }
.gv-eye { position: absolute; top: 0; left: 0; height: 100%; overflow: hidden; transform-origin: 0 0; pointer-events: none; }
.gv-pic { position: absolute; left: 50%; top: 50%; transform-origin: 50% 50%; backface-visibility: hidden; will-change: transform; background: #000; }
.gv-say { position: absolute; left: 50%; top: 7%; transform: translateX(-50%); max-width: 80%; text-align: center; padding: 0.5em 1em; border-radius: 0.8em; background: rgba(18, 20, 25, 0.86); opacity: 0; transition: opacity 0.25s; }
.gv-say.on { opacity: 1; }
.gv-bar { position: absolute; left: 50%; bottom: 5%; transform: translateX(-50%); display: flex; flex-wrap: wrap; justify-content: center; gap: 0.45em; width: max-content; max-width: 94%; padding: 0.55em; border-radius: 1em; background: rgba(18, 20, 25, 0.86); opacity: 0; transition: opacity 0.25s; }
.gv.bars .gv-bar { opacity: 1; pointer-events: auto; }
.gv-bar button { font: inherit; color: #eceef2; background: #24272d; border: 1px solid #3a3e47; border-radius: 0.6em; padding: 0.5em 0.85em; min-height: 2.3em; min-width: 2.6em; box-shadow: none; transform: none; cursor: pointer; }
.gv-bar button:hover, .gv-bar button.under { background: #1d4a78; border-color: #4dabf7; outline: none; }
.gv-bar button[hidden] { display: none; }
.gv-dot { position: absolute; left: 0; top: 0; width: 0.9em; height: 0.9em; margin: -0.45em 0 0 -0.45em; border-radius: 50%; background: #fff; border: 2px solid #1d4a78; opacity: 0; }
.gv.two.bars .gv-dot { opacity: 1; }
@media (max-width: 700px) { .gv { font-size: 13px; } .gv-bar button { padding: 0.45em 0.7em; } }
`;

  let v = null; // the view while it's open

  // ---------- what its buttons are ----------
  const modes = () => MODES[v.kind];
  // (inside: only the models it was chosen for. After a room, a cup is seen from outside again.)
  const stoodIn = new Set();
  const shownModel = () => (v.kind === "scene" && v.stage.box && v.stage.of && v.stage.of()) || null;
  const mode = () => (shownModel() && stoodIn.has(shownModel()) ? "inside" : modes()[kept[v.kind]] && kept[v.kind] !== "inside" ? kept[v.kind] : "room");
  const next = (list, now) => list[(list.indexOf(now) + 1) % list.length];
  const extra = (i) => (v.spec.extra || [])[i];
  const BUTTONS = [
    { id: "centre", label: () => "Centre", title: "What you're looking at is straight ahead again (Space, or shake your head)", run: centre },
    {
      id: "mode", label: () => modes()[mode()], title: "What your head does (H)",
      run: () => {
        const now = performance.now(), to = next(Object.keys(modes()).filter((m) => m !== "inside" || shownModel()), mode());
        if (!(now - v.chose < 4000)) v.from = mode();
        v.chose = now;
        if (to === "inside") {
          stoodIn.add(shownModel());
          if (v.from !== "inside") keep({ [v.kind]: v.from }); // (what was only passed on the way to it isn't kept for the others)
        } else {
          if (shownModel()) stoodIn.delete(shownModel());
          keep({ [v.kind]: to });
        }
        v.walk = null;
        centre();
        say(modes()[mode()]);
      },
    },
    { id: "real", label: () => REAL[kept.real] || REAL.auto, title: "A picture for each eye, side by side: for the glasses' 3D mode, which Auto knows by their screen's width (3)", run: () => { keep({ real: next(Object.keys(REAL), kept.real) }); layout(); } },
    { id: "depth", show: () => v.two && v.kind === "scene", label: () => `Depth ${kept.depth}×`, title: "How deep the 3D is", run: () => keep({ depth: next(DEPTHS, kept.depth) }) },
    { id: "halves", show: () => v.kind === "picture" && (v.two || v.wide || v.halves), label: () => (v.halves ? "Its two halves: one for each eye" : "Its two halves: as they are"), title: "For a picture that's two lenses' side by side (a 3D video, a PlayStation camera): the left half for the left eye, the right one for the right", run: () => { v.halves = !v.halves; v.sized = ""; } },
    { id: "out", label: () => "−", title: "Smaller, or further back (−)", run: () => zoomBy(1 / 1.2) },
    { id: "in", label: () => "+", title: "Bigger, or further in (+)", run: () => zoomBy(1.2) },
    ...[0, 1, 2].map((i) => ({
      id: `extra${i}`, show: () => !!extra(i) && (!extra(i).show || extra(i).show()), label: () => (extra(i) ? extra(i).label() : ""), title: () => (extra(i) && extra(i).title) || "",
      run: () => extra(i).run(),
    })),
    { id: "track", show: () => G.canTrack() && !G.state().connected, label: () => "Head tracking", title: "Connect the glasses plugged into this device", run: () => track(true) },
    { id: "learn", show: () => G.state().live, label: () => (v.learning ? "Stop" : "Turns the wrong way?"), title: "Show it which way your head turns, for glasses that say it another way round", run: learn },
    { id: "screen", show: () => v.manyScreens, label: () => "Other screen", title: "Show it on the glasses' screen, or the next one", run: () => goFull({ other: true }) },
    { id: "full", show: () => !phoneApp && !isFull() && !!document.fullscreenEnabled, label: () => "Full screen", title: "Over the whole screen", run: () => goFull({}) },
    { id: "leave", label: () => "Leave", title: "Back to the page (Esc)", run: close },
  ];

  const shownButtons = () => BUTTONS.filter((b) => !b.show || b.show());
  function sync() {
    if (!v) return;
    const now = shownButtons();
    for (const eye of v.eyes) {
      for (const b of BUTTONS) {
        const el = eye.buttons[b.id], label = b.label(), hidden = !now.includes(b);
        if (el.textContent !== label) el.textContent = label;
        if (el.hidden !== hidden) el.hidden = hidden;
      }
    }
    if (v.pad) {
      const list = now.filter((b) => b.id !== "full" && b.id !== "screen").map((b) => ({ id: b.id, label: b.label() }));
      const text = JSON.stringify(list);
      if (text !== v.padText) {
        v.padText = text;
        G.native.pad({ buttons: list }).catch(() => {});
      }
    }
  }

  function say(text, ms = 3500) {
    if (!v) return;
    for (const eye of v.eyes) {
      eye.say.textContent = text;
      eye.say.classList.toggle("on", !!text);
    }
    clearTimeout(v.sayTimer);
    if (text && ms) v.sayTimer = setTimeout(() => say("", 0), ms);
  }
  function wake() {
    if (!v || v.pad) return;
    v.root.classList.add("bars");
    clearTimeout(v.barTimer);
    v.barTimer = setTimeout(() => v && !v.overBar && v.root.classList.remove("bars"), HIDE_MS);
  }

  function makeEye() {
    const el = document.createElement("div");
    el.className = "gv-eye";
    const bar = document.createElement("div");
    bar.className = "gv-bar";
    const buttons = {};
    for (const b of BUTTONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.title = typeof b.title === "function" ? b.title() : b.title;
      btn.dataset.gv = b.id;
      // (what's pointed at, or reached with Tab, is lit up for both eyes)
      for (const [on, off] of [["pointerenter", "pointerleave"], ["focus", "blur"]]) {
        btn.addEventListener(on, () => light(b.id, true));
        btn.addEventListener(off, () => light(b.id, false));
      }
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        btn.blur(); // (Space centres; it doesn't press this again)
        run(b.id);
      });
      buttons[b.id] = btn;
      bar.appendChild(btn);
    }
    bar.addEventListener("pointerenter", () => v && (v.overBar = true));
    bar.addEventListener("pointerleave", () => {
      if (!v) return;
      v.overBar = false;
      wake();
    });
    const sayEl = document.createElement("div");
    sayEl.className = "gv-say";
    sayEl.setAttribute("role", "status");
    const dot = document.createElement("div");
    dot.className = "gv-dot";
    el.append(sayEl, bar, dot);
    return { el, bar, buttons, say: sayEl, dot, pic: null };
  }
  function light(id, on) {
    for (const eye of v ? v.eyes : []) eye.buttons[id].classList.toggle("under", on);
  }
  function run(id) {
    const b = v && BUTTONS.find((x) => x.id === id);
    if (!b || (b.show && !b.show())) return;
    b.run();
    sync();
  }

  // ---------- how the screen is shared out ----------
  // One picture over all of it; or one for each eye, side by side (each squeezed to half its width on a screen of a usual
  // shape, which a 3D screen stretches back).
  function layout() {
    if (!v) return;
    const W = v.root.clientWidth || 1, H = v.root.clientHeight || 1;
    v.two = kept.real === "on" || (kept.real !== "off" && W / H >= WIDE);
    v.W = W;
    v.H = H;
    v.eyeW = v.two ? (W / H >= 2.6 ? W / 2 : W) : W;
    const squeeze = v.two ? W / 2 / v.eyeW : 1;
    v.squeeze = squeeze;
    v.root.classList.toggle("two", v.two);
    v.eyes.forEach((eye, i) => {
      eye.el.hidden = i > 0 && !v.two;
      eye.el.style.display = eye.el.hidden ? "none" : "";
      eye.el.style.width = `${v.eyeW}px`;
      eye.el.style.transform = i || squeeze !== 1 ? `translateX(${(i * W) / 2}px) scaleX(${squeeze})` : "none";
    });
    v.sized = "";
    if (v.kind === "scene") sizeScene();
    sync();
  }

  // ---------- your head ----------
  const head = () => (mode() === "fixed" ? NONE : G.pose().q);
  const tracked = () => G.state().connected || !!v.pad;
  function centre() {
    G.recentre();
    if (v) v.at = { yaw: 0, pitch: 0 };
  }
  async function track(ask) {
    const r = await G.connect({ ask });
    if (!v) return;
    const s = G.state();
    if (r.ok) {
      if (s.live) say(`${s.model.name}: turn your head to look around. Shake it to centre the view.`, 5000);
      else say(s.error || "The glasses are connected, but send no head tracking.", 6000);
    } else if (r.none && !global.desktop && !phoneApp && !ask) say("Press Head tracking to choose your glasses, or drag to look around.", 6000);
    else say(r.none ? "No VITURE glasses were found on this device's USB. Drag to look around." : r.error, 6000);
    layout();
  }
  async function learn() {
    if (v.learning) {
      v.learning = null;
      return void say("Stopped.");
    }
    const me = v, mine = (me.learning = {});
    sync();
    const on = () => v === me && me.learning === mine;
    try {
      await G.learn((text) => {
        if (!on()) throw new Error("Stopped.");
        say(text, 0);
      });
      if (on()) say("Done: it turns the way your head does.", 4000);
    } catch (e) {
      if (on()) say(e.message, 4000);
    }
    if (me.learning === mine) me.learning = null;
    sync();
  }

  // ---------- a 3D view ----------
  function startScene() {
    const s = v.stage, canvas = s.renderer.domElement, T = global.THREE;
    v.place = document.createComment("the 3D view, in the glasses now");
    canvas.parentNode.insertBefore(v.place, canvas);
    v.root.insertBefore(canvas, v.root.firstChild);
    v.saved = { background: s.scene.background, ratio: s.renderer.getPixelRatio ? s.renderer.getPixelRatio() : 1, style: canvas.getAttribute("style") || "" };
    s.scene.background = new T.Color(0x000000);
    v.eyeCam = new T.PerspectiveCamera();
    s.borrow(drawScene);
  }
  function endScene() {
    const s = v.stage, r = s.renderer, canvas = r.domElement;
    if (r.setScissorTest) r.setScissorTest(false);
    s.scene.background = v.saved.background;
    if (v.place.parentNode) v.place.replaceWith(canvas);
    canvas.setAttribute("style", v.saved.style);
    if (r.setPixelRatio) r.setPixelRatio(v.saved.ratio);
    s.borrow(null);
  }
  function sizeScene() {
    const r = v.stage.renderer;
    // (drawn on the processor, where there's no graphics card for it: one picture, the same for both eyes)
    if (r.isSoft) {
      r.setSize(v.eyeW, v.H);
      if (v.two && !v.copy) {
        v.copy = document.createElement("canvas");
        v.copy.style.pointerEvents = "none";
        r.domElement.after(v.copy);
      }
      if (v.copy) v.copy.hidden = !v.two;
      if (v.two) Object.assign(v.copy, { width: Math.round(v.W), height: Math.round(v.H) });
      return;
    }
    r.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
    r.setSize(v.W, v.H);
  }

  // Inside it: the middle of its floor, at standing height; its real size if that's known and one can stand in it, else as
  // if it's a room 2.4 m high.
  function inside() {
    const of = v.stage.of ? v.stage.of() : null;
    if (v.walk && v.walk.of === of) return v.walk;
    const T = global.THREE, b = v.stage.box(), size = b.getSize(new T.Vector3()), mid = b.getCenter(new T.Vector3());
    const known = v.stage.metresPerUnit ? v.stage.metresPerUnit() : 0;
    const metre = known > 0 && Math.max(size.x, size.z) * known > 1 ? 1 / known : (size.y || Math.max(size.x, size.z) || 1) / 2.4;
    const up = Math.min(1.6 * metre, size.y * 0.65);
    return (v.walk = { of, metre, at: new T.Vector3(mid.x, b.min.y + up, mid.z), box: b });
  }
  // ... looking the way the page's camera does, turned as your head is.
  function lookInside() {
    const { camera, controls } = v.stage, at = controls ? controls.target : { x: 0, z: 0 };
    return mul(fromAngles(Math.atan2(camera.position.x - at.x, camera.position.z - at.z), 0), head());
  }

  function drawScene() {
    if (!v || v.kind !== "scene") return;
    const { renderer, scene, camera, controls } = v.stage, T = global.THREE, cam = v.eyeCam;
    const target = controls ? controls.target : (v.zero = v.zero || new T.Vector3());
    const off = (v.off = v.off || new T.Vector3()).copy(camera.position).sub(target);
    const h = head(), m = mode();
    // Seen through the glasses' own angle of view: further back by as much, so that it looks as big as in the page.
    let fov = (tracked() ? G.vfov() : camera.fov) * DEG;
    const back = Math.tan((camera.fov * DEG) / 2) / Math.tan(fov / 2);
    let q, focus, apart, near = camera.near, far = camera.far * Math.max(1, back);
    if (m === "inside") {
      const w = inside();
      if (!tracked()) fov = 60 * DEG;
      q = lookInside();
      cam.position.copy(w.at);
      focus = SCREEN_M * w.metre;
      apart = EYES_M * w.metre * kept.depth;
      near = 0.05 * w.metre;
      far = Math.max(far, 200 * w.metre);
    } else {
      const dist = off.length() * back;
      if (m === "turn") {
        const a = toAngles(h), s = (v.sph = v.sph || new T.Spherical()).setFromVector3(off);
        const theta = s.theta + a.yaw * 2, phi = clamp(s.phi + a.pitch * 1.3, 0.02, Math.PI - 0.02);
        q = fromAngles(theta, phi - Math.PI / 2, a.roll);
        cam.position.setFromSphericalCoords(dist, phi, theta).add(target);
      } else {
        q = mul(camera.quaternion.toArray(), h);
        cam.position.copy(off).multiplyScalar(back).add(target);
      }
      focus = dist;
      apart = APART * dist * kept.depth;
    }
    cam.quaternion.fromArray(q);
    v.looks = q;
    cam.layers.mask = camera.layers.mask;
    const aspect = v.eyeW / v.H, top = near * Math.tan(fov / 2);
    const right = (v.right = v.right || new T.Vector3());
    const seen = (side, x, w) => {
      const shift = (-side * (apart / 2) * near) / focus;
      cam.projectionMatrix.makePerspective(-top * aspect + shift, top * aspect + shift, top, -top, near, far);
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      right.set((side * apart) / 2, 0, 0).applyQuaternion(cam.quaternion);
      cam.position.add(right);
      if (renderer.setViewport) {
        renderer.setViewport(x, 0, w, v.H);
        renderer.setScissor(x, 0, w, v.H);
        renderer.setScissorTest(true);
      }
      renderer.render(scene, cam);
      cam.position.sub(right);
    };
    if (renderer.isSoft) {
      seen(0, 0, v.eyeW);
      if (v.two) {
        const g = v.copy.getContext("2d");
        for (const i of [0, 1]) g.drawImage(renderer.domElement, (i * v.W) / 2, 0, v.W / 2, v.H);
      }
    } else if (v.two) {
      seen(-1, 0, v.W / 2);
      seen(1, v.W / 2, v.W / 2);
    } else seen(0, 0, v.W);
  }

  // Turned by hand: across the screen is a turn to the side, up and down one up and down.
  function orbit(dx, dy) {
    const { camera, controls } = v.stage, T = global.THREE;
    const target = controls ? controls.target : new T.Vector3();
    const s = new T.Spherical().setFromVector3(camera.position.clone().sub(target));
    s.theta -= (dx / v.H) * Math.PI;
    s.phi = clamp(s.phi - (dy / v.H) * Math.PI, 0.05, Math.PI - 0.05);
    camera.position.setFromSpherical(s).add(target);
    camera.lookAt(target);
  }

  // ---------- a picture ----------
  const sizeOf = (el) => (!el ? [0, 0] : el.tagName === "VIDEO" ? [el.videoWidth, el.videoHeight] : el.tagName === "IMG" ? [el.naturalWidth, el.naturalHeight] : [el.width, el.height]);
  const focal = () => v.H / 2 / Math.tan((G.vfov() * DEG) / 2); // (the screen's distance from the eye, in its own pixels)

  function drawPicture(now) {
    let el = null;
    try {
      el = v.spec.picture();
    } catch {}
    const [w, h] = sizeOf(el);
    if (w && h) {
      v.wide = w / h >= 2.4;
      const halves = v.halves;
      const pw = halves ? Math.floor(w / 2) : w;
      const shape = halves && !v.wide ? 2 * pw : pw; // (two halves in a picture of a usual shape: each squeezed to half its width)
      const size = `${pw}x${h}${halves}`;
      if (v.sized !== size) {
        v.sized = size;
        const fit = Math.min(v.eyeW / shape, v.H / h) * 0.96;
        v.base = { w: shape * fit, h: h * fit };
        for (const eye of v.eyes) {
          const c = eye.pic;
          Object.assign(c, { width: pw, height: h });
          Object.assign(c.style, { width: `${v.base.w}px`, height: `${v.base.h}px`, marginLeft: `${-v.base.w / 2}px`, marginTop: `${-v.base.h / 2}px` });
        }
        v.drawnAt = 0;
        sync();
      }
      const news = watched(el); // (a playing video's: only once it has another picture; anything else, 60 times a second at most)
      if (!v.drawnAt || el !== v.drawnOf || (news === null ? now - v.drawnAt > 12 : news)) {
        v.drawnAt = now;
        v.drawnOf = el;
        v.news = false;
        try {
          take(el, w, h, pw);
        } catch {} // (just gone)
      }
    }
    if (!v.base) return;
    // Where it is as your head is turned now. Turned too far away from, it follows.
    const f = focal(), hq = head();
    let rel = mul(conj(hq), fromAngles(v.at.yaw, v.at.pitch));
    const ahead = turned(rel, [0, 0, -1]);
    const x = Math.atan2(ahead[0], -ahead[2]), y = Math.asin(clamp(ahead[1], -1, 1));
    const mostX = Math.atan((v.base.w * v.zoom) / 2 / f) + Math.atan(v.eyeW / 2 / f) * 0.5;
    const mostY = Math.atan((v.base.h * v.zoom) / 2 / f) + Math.atan(v.H / 2 / f) * 0.5;
    const overX = x - clamp(x, -mostX, mostX), overY = y - clamp(y, -mostY, mostY);
    if (overX || overY) {
      v.at.yaw += overX;
      v.at.pitch = clamp(v.at.pitch - overY, -80 * DEG, 80 * DEG);
      rel = mul(conj(hq), fromAngles(v.at.yaw, v.at.pitch));
    }
    v.rel = rel;
    const t = `perspective(${f.toFixed(2)}px) translateZ(${f.toFixed(2)}px) ${cssTurn(rel)} translateZ(${(-f).toFixed(2)}px) scale(${v.zoom.toFixed(4)})`;
    v.eyes.forEach((eye, i) => {
      if (!i || v.two) eye.pic.style.transform = t;
    });
  }
  // A video that says when it has another picture (it's covered by this view, and a browser goes on showing a covered one
  // at its full rate only for someone who asks): whether it has since the last; null: one that doesn't say, or no video.
  function watched(el) {
    if (el.tagName !== "VIDEO" || !el.requestVideoFrameCallback) return null;
    if (v.watching !== el) {
      const me = v;
      me.watching = el;
      me.news = true;
      const again = () => {
        if (v !== me || me.watching !== el) return;
        me.news = true;
        el.requestVideoFrameCallback(again);
      };
      el.requestVideoFrameCallback(again);
    }
    return v.news;
  }
  // The element's picture now, for each eye: taken from it once (two drawings of a playing video can be two moments of
  // it). Mirrored, its right half is the left eye's.
  function take(el, w, h, pw) {
    const flip = !!(v.spec.mirrored && v.spec.mirrored()), [left, right] = v.eyes.map((eye) => eye.pic.getContext("2d"));
    const put = (g, from, x) => {
      g.setTransform(flip ? -1 : 1, 0, 0, 1, flip ? pw : 0, 0);
      g.drawImage(from, x, 0, pw, h, 0, 0, pw, h);
      g.setTransform(1, 0, 0, 1, 0, 0);
    };
    if (v.halves) {
      const all = (v.all = v.all || document.createElement("canvas"));
      if (all.width !== w || all.height !== h) Object.assign(all, { width: w, height: h });
      all.getContext("2d").drawImage(el, 0, 0, w, h);
      put(left, all, flip ? w - pw : 0);
      if (v.two) put(right, all, flip ? 0 : w - pw);
      return;
    }
    put(left, el, 0);
    if (v.spec.over) v.spec.over(left, pw, h);
    if (v.two) right.drawImage(left.canvas, 0, 0);
  }

  // A point turned; and a turn as CSS has it (its y goes down).
  function turned([x, y, z, w], [a, b, c]) {
    const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
    return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
  }
  function cssTurn(q) {
    const [X, Y, Z] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((p) => turned(q, p));
    const m = [X[0], -X[1], X[2], 0, -Y[0], Y[1], -Y[2], 0, Z[0], -Z[1], Z[2], 0, 0, 0, 0, 1];
    return `matrix3d(${m.map((n) => n.toFixed(6)).join(",")})`;
  }

  // ---------- by hand ----------
  function dragged(dx, dy) {
    if (v.kind === "scene") return orbit(dx, dy);
    const f = focal();
    v.at.yaw -= dx / f;
    v.at.pitch = clamp(v.at.pitch - dy / f, -80 * DEG, 80 * DEG);
  }
  function zoomBy(k) {
    if (v.kind === "picture") return void (v.zoom = clamp(v.zoom * k, 0.3, 8));
    if (mode() === "inside") {
      // (steps the way you're looking, inside its walls)
      const w = inside(), d = turned(lookInside(), [0, 0, -1]), n = Math.hypot(d[0], d[2]) || 1, step = (k > 1 ? 0.4 : -0.4) * w.metre;
      w.at.x = clamp(w.at.x + (d[0] / n) * step, w.box.min.x, w.box.max.x);
      w.at.z = clamp(w.at.z + (d[2] / n) * step, w.box.min.z, w.box.max.z);
      return;
    }
    const { camera, controls } = v.stage, target = controls ? controls.target : new global.THREE.Vector3();
    const off = camera.position.clone().sub(target), len = off.length();
    off.multiplyScalar(clamp(len / k, (controls && controls.minDistance) || 0, (controls && controls.maxDistance) || Infinity) / len);
    camera.position.copy(target).add(off);
  }
  const fingers = new Map();
  function pointer(e) {
    if (!v) return;
    wake();
    if (e.type === "pointermove" || e.type === "pointerdown") {
      // (a dot in each eye, where the pointer is in its half)
      const half = v.two ? v.W / 2 : v.W, x = (e.clientX % half) / v.squeeze;
      for (const eye of v.eyes) eye.dot.style.transform = `translate(${x}px, ${e.clientY}px)`;
    }
    if (v.kind !== "picture") return; // (a 3D view's own controls turn and zoom it)
    if (e.type === "pointerdown") {
      if (e.target.closest && e.target.closest(".gv-bar")) return;
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      try {
        v.root.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }
    const had = fingers.get(e.pointerId);
    if (!had) return;
    if (e.type !== "pointermove") return void fingers.delete(e.pointerId);
    const now = [e.clientX, e.clientY];
    const gap = () => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    };
    const before = fingers.size === 2 ? gap() : 0;
    fingers.set(e.pointerId, now);
    dragged((now[0] - had[0]) / v.squeeze / fingers.size, (now[1] - had[1]) / fingers.size);
    if (before > 8) zoomBy(gap() / before);
  }
  function wheel(e) {
    if (!v) return;
    wake();
    if (v.kind !== "picture") return;
    e.preventDefault();
    zoomBy(Math.exp(-e.deltaY / 600));
  }
  const KEYS = { " ": "centre", h: "mode", 3: "real", "+": "in", "=": "in", "-": "out" };
  function key(e) {
    if (!v || !e.key || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.type === "keydown") wake();
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const arrow = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[k];
    const at = (v.spec.extra || []).findIndex((x) => x.key === k);
    const id = at >= 0 ? `extra${at}` : KEYS[k];
    if (k !== "Escape" && k !== "Tab" && !arrow && !id) return; // (the page's own: R records in Hand Tracker, say)
    e.preventDefault();
    e.stopPropagation(); // (Space pauses in Hand Tracker, say)
    if (e.type !== "keydown") return;
    if (k === "Escape") close();
    else if (k === "Tab") reach(e.shiftKey ? -1 : 1);
    else if (arrow) dragged(arrow[0] * v.H * 0.05, arrow[1] * v.H * 0.05);
    else if (!e.repeat || id === "in" || id === "out") run(id);
  }
  // Tab: the next of its own buttons, not the page's under it; Enter presses it.
  function reach(by) {
    const list = shownButtons().map((b) => v.eyes[0].buttons[b.id]);
    const at = list.indexOf(document.activeElement);
    list[(at < 0 ? (by > 0 ? 0 : list.length - 1) : at + by + list.length) % list.length].focus({ preventScroll: true });
  }

  // ---------- the glasses' own screen ----------
  const isFull = () => !!v && document.fullscreenElement === v.root;
  // The computers' apps' own way to it (electron/glasses.js), from a page in a frame of theirs too (Cluster's Call tab).
  const desk = (() => {
    try {
      const d = global.desktop || (global.parent !== global && global.parent.desktop) || null;
      return d && d.glasses ? d.glasses : null;
    } catch {
      return null;
    }
  })();
  // The screens here, where they can be told: [{ label, w, h, internal, current, id (the apps') or of (the browser's) }].
  // (Chrome and Edge tell them once they've been allowed to: asked for only when Other screen is pressed.)
  async function screens(ask) {
    if (desk) return desk.screens().catch(() => []);
    if (!global.getScreenDetails) return [];
    try {
      if (!ask && (await navigator.permissions.query({ name: "window-management" })).state !== "granted") return [];
      const d = await global.getScreenDetails();
      return [...d.screens].map((s) => ({ label: s.label, w: s.width, h: s.height, internal: s.isInternal, current: s === d.currentScreen, of: s }));
    } catch {
      return [];
    }
  }
  // Theirs: by its name (not the made-up one of their own app, SpaceWalker); or one twice as wide as usual; or, on a
  // laptop, its only other one.
  function theirScreen(all) {
    const now = all.find((s) => s.current), others = all.filter((s) => !s.internal);
    return all.find((s) => /viture/i.test(s.label) && !/virtual/i.test(s.label)) || all.find((s) => s.w / s.h >= WIDE)
      || (now && now.internal && others.length === 1 ? others[0] : null);
  }
  async function goFull({ other = false } = {}) {
    const me = v;
    if (phoneApp) {
      const p = cap.Plugins && cap.Plugins.Screen;
      if (p) await p.fullScreen({ on: true }).catch(() => {});
      return;
    }
    if (!me.root.requestFullscreen) return;
    const extended = !!(global.screen && global.screen.isExtended);
    const all = desk || extended || other ? await screens(other) : [];
    if (v !== me) return;
    let to = theirScreen(all);
    if (other && (!to || to.current)) to = all[(all.findIndex((s) => s.current) + 1) % all.length];
    if (to && to.current) to = null;
    me.manyScreens = all.length > 1 || (extended && !!global.getScreenDetails);
    me.moving = true;
    try {
      if (to && desk) {
        while (document.fullscreenElement) await document.exitFullscreen(); // (the page's own full screen too: a full window can't be moved)
        await desk.show(to.id);
      }
      await me.root.requestFullscreen({ navigationUI: "hide", ...(to && to.of ? { screen: to.of } : {}) });
    } catch {
      if (other && v === me) say("Press it once more."); // (the question took longer than a click counts for)
      else await me.root.requestFullscreen().catch(() => {}); // (not from a click, say: its button is there)
    }
    me.moving = false;
    if (v === me) layout();
  }
  function fullChanged() {
    if (!v) return;
    if (isFull()) v.wasFull = true;
    else if (v.wasFull && !v.moving) return void close(); // (Esc, which the browser takes first)
    layout();
  }

  // An Android phone: the view on the glasses' own screen, this one its buttons and a pad.
  async function toTheirScreen() {
    const p = G.native, me = v;
    if (!p) return false;
    const s = await p.screen().catch(() => null);
    if (v !== me || !s || !s.found) return false;
    me.padStops = [];
    const on = async (name, cb) => me.padStops.push(await p.addListener(name, (e) => v === me && cb(e || {})));
    await on("press", (e) => run(e.id));
    await on("drag", (e) => dragged(e.dx || 0, e.dy || 0));
    await on("pinch", (e) => e.by > 0 && zoomBy(e.by));
    await on("back", close); // (their screen is gone, or Back was pressed)
    const r = await p.show({ on: true, title: me.spec.title || "" }).catch(() => null);
    if (v !== me) {
      if (r && r.ok) p.show({ on: false }).catch(() => {});
      return false;
    }
    if (!r || !r.ok) return false;
    me.pad = true;
    me.root.classList.remove("bars");
    layout();
    return true;
  }

  // ---------- opened and closed ----------
  function loop(now) {
    if (!v) return;
    v.raf = requestAnimationFrame(loop);
    if (v.kind === "picture") drawPicture(now);
  }
  let styled = false;
  async function open(spec) {
    if (v) close();
    if (!styled) {
      styled = true;
      document.head.appendChild(Object.assign(document.createElement("style"), { textContent: CSS }));
    }
    const root = document.createElement("div");
    root.className = "gv";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", `${spec.title || "The view"} in the glasses`);
    v = { spec, root, kind: spec.scene ? "scene" : "picture", stage: spec.scene ? spec.scene() : null, eyes: [], at: { yaw: 0, pitch: 0 }, zoom: 1, sized: "", halves: false, wide: false };
    const me = v;
    me.eyes = [makeEye(), makeEye()];
    for (const eye of me.eyes) {
      if (me.kind === "picture") {
        eye.pic = document.createElement("canvas");
        eye.pic.className = "gv-pic";
        eye.el.prepend(eye.pic);
      }
      root.appendChild(eye.el);
    }
    document.body.appendChild(root);
    document.documentElement.classList.add("in-glasses");
    if (me.kind === "scene") startScene();
    for (const t of ["pointermove", "pointerdown", "pointerup", "pointercancel"]) root.addEventListener(t, pointer, true);
    root.addEventListener("wheel", wheel, { passive: false, capture: true });
    for (const t of ["keydown", "keyup"]) global.addEventListener(t, key, true);
    document.addEventListener("fullscreenchange", fullChanged);
    me.watch = global.ResizeObserver ? new ResizeObserver(layout) : null;
    if (me.watch) me.watch.observe(root);
    me.stop = G.onChange(sync);
    layout();
    wake();
    me.raf = requestAnimationFrame(loop);
    me.tick = setInterval(sync, 500); // (what the page's own buttons say: played on to its end, muted there)
    if (navigator.wakeLock) navigator.wakeLock.request("screen").then((w) => (v === me ? (me.awake = w) : w.release())).catch(() => {});
    if (leaving) pushing = me;
    else push(me);
    if (!(await toTheirScreen()) && v === me) await goFull(); // (full screen: the browser allows it only just after the click)
    if (v !== me) return;
    if (G.canTrack()) await track(false);
    else say(G.why(), 5000);
  }

  // (before the page's own: Back leaves this view alone, not the page's full screen under it too)
  let leaving = false, pushing = null;
  function push(me) {
    if (v !== me) return;
    try {
      history.pushState({ glasses: true }, ""); // (a phone's Back leaves the glasses' view, not the page)
      me.pushed = true;
    } catch {}
  }
  global.addEventListener("popstate", (e) => {
    if (!v && !leaving) return;
    e.stopImmediatePropagation();
    if (leaving) {
      // (the last view's own Back, here now: one opened since stays open)
      leaving = false;
      if (pushing) push(pushing);
      pushing = null;
      return;
    }
    v.pushed = false;
    close();
  });

  function close() {
    const me = v;
    if (!me) return;
    if (me.kind === "scene") endScene();
    v = null;
    if (me.pushed && history.state && history.state.glasses) {
      leaving = true;
      history.back();
    }
    clearInterval(me.tick);
    me.learning = null;
    fingers.clear();
    cancelAnimationFrame(me.raf);
    clearTimeout(me.barTimer);
    clearTimeout(me.sayTimer);
    if (me.watch) me.watch.disconnect();
    if (me.stop) me.stop();
    for (const t of ["keydown", "keyup"]) global.removeEventListener(t, key, true);
    document.removeEventListener("fullscreenchange", fullChanged);
    const back = () => desk && desk.back().catch(() => {}); // (the window where it was)
    if (document.fullscreenElement === me.root) document.exitFullscreen().then(back, back);
    else back();
    if (me.pad) G.native.show({ on: false }).catch(() => {});
    for (const h of me.padStops || []) h.remove();
    const pagesOwn = !!(global.ScreenModes && ScreenModes.isFull()); // (it was full screen before: so it stays)
    if (phoneApp && !pagesOwn && cap.Plugins && cap.Plugins.Screen) cap.Plugins.Screen.fullScreen({ on: false }).catch(() => {});
    if (me.awake) me.awake.release().catch(() => {});
    me.root.remove();
    document.documentElement.classList.remove("in-glasses");
    G.disconnect();
    if (me.spec.onClose) me.spec.onClose();
  }

  const state = () => (v ? {
    open: true, kind: v.kind, mode: mode(), two: v.two, eyeW: v.eyeW, W: v.W, H: v.H, zoom: v.zoom, at: { ...v.at }, rel: v.rel || null, looks: v.looks || null,
    full: isFull(), pad: !!v.pad, halves: v.halves, inside: v.walk ? { at: v.walk.at.toArray(), metre: v.walk.metre } : null, buttons: shownButtons().map((b) => b.id),
  } : { open: false });

  function button(el, spec) {
    if (!el) return;
    if (!el.title) el.title = "For XR glasses such as VITURE's: this over the whole of their screen, turned with your head, in 3D in their 3D mode";
    el.hidden = false;
    el.addEventListener("click", () => {
      const s = spec();
      if (s) open(s);
    });
  }

  global.GlassesView = { open, close, isOpen: () => !!v, state, button, run, say: (text) => say(text) };
})(window);
