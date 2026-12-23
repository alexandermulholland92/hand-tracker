/**
 * small-picture.js — Hand Tracker's picture in picture (the user, 2026-12-23: "make a picture in picture toggle in hand
 * tracker so you can see what the settings are changing in realtime"; of the choices, "whatever you're changing"; then
 * "make it so you can drag the small box around the screen and stretch and shrink it").
 *
 * While its switch is on (View → Picture in picture: off at first, remembered), a picture that's scrolled out of sight
 * is drawn in a small box over the page, so what the settings further down do to it is seen as they're changed:
 *   - the main picture, for Source, View, More settings and the Theremin's;
 *   - with Several cameras on, the tile whose own settings (or turn, or flip) were touched last;
 *   - a camera whose ⚙ is open in the Cameras card: that camera, started for the small box alone with those settings
 *     (MultiCamera.start's preview), until its ⚙ is closed or a setting of the main picture's is touched. Not while
 *     anything records, nor where it would take the main picture's camera from the hand mouse, gesture actions or the
 *     theremin (an OAK camera or a Kinect in use there; on a phone, any).
 * The box is dragged anywhere in the window and stays there. A corner or an edge pulled, two fingers pinched, Ctrl and
 * the wheel (a trackpad's pinch), or + and −, make it bigger or smaller, the picture keeping its shape; the arrows move
 * it; ✕ turns it off. Where it is and how big are remembered: its place as a share of the window, so that it's inside a
 * smaller window, or a phone turned, too.
 * The picture isn't moved in the page (a tile's page would load again), nor is anything about it changed: only where
 * it's drawn (class sp-float), an empty block keeping its place so that the page doesn't jump.
 *
 *   SmallPicture.init({ prefs, setPref, wrap, toggle, note, cards, grid, phone, mainInUse })
 *       wrap: the main picture's box; cards: the Cameras card's rows; grid: Several cameras' tiles; mainInUse(): the
 *       main picture's hands are at work (the hand mouse, say)
 *   SmallPicture.setOn(on)
 *   SmallPicture.state()   // { on, shown: null | "main" | "tile" | "camera", id, name, box: { x, y, w, h } | null }
 */
(function (global) {
  const KEY = "smallPicture"; // { on, fx, fy, s }
  const GAP = 6; // px kept free along the window's edges
  const LEAST = 90; // its size (√(width × height), px) at the least
  const GONE = 0.4, BACK = 0.6; // how much of a picture's own place is in sight: under GONE it's drawn small, over BACK it's back
  const MAIN = "#sourceDock, #viewDock, #moreSettings, #thereminOptions, #videoRow"; // the main picture's settings

  const $ = (id) => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const cams = () => global.MultiCamera;

  let els = null, setPref = () => {}, phone = false, mainInUse = () => false;
  let on = false;
  let place = { fx: 1, fy: 1, s: 0 }; // 0 to 1 across the free room, and down it; its size (0: not changed yet)
  let camera = null; // the camera whose settings were touched last
  let wanted = null; // the camera whose ⚙ (the Cameras card's) is to be seen; null: the main picture
  let asked = null, asks = 0, starting = false; // the camera asked of MultiCamera; each asking's number; not there yet
  let taking = false; // (that camera's the main picture's own, or pauses it)
  let shown = null; // what's in the box: { kind, id, name, el, frame, card, holder }
  let box = null; // where: { x, y, w, h }
  let frame = 0, timer = null, watch = null;

  // ---------- which picture ----------
  const gearOf = (id) => (els.cards ? [...els.cards.querySelectorAll("button[data-open]")].find((b) => b.dataset.open === id) : null);
  const recording = () => [global.VideoRecorder, global.RobotMotion, cams()].some((r) => r && r.isRecording && r.isRecording());
  // Its start would take the main picture's own camera, or (a phone has one camera at a time) pause it.
  const takesMain = (id) => phone || (id.startsWith("oak:") && !!global.OakSource && OakSource.isActive()) || (id.startsWith("kinect:") && !!global.KinectSource && KinectSource.isActive());
  function canStart(id) {
    const remote = global.RemoteRecordUI;
    if (!remote || recording() || (takesMain(id) && mainInUse())) return false;
    const st = remote.cameraState(), c = remote.cameras().find((x) => x.id === id);
    return !!c && c.present && !st.pending && !st.recording;
  }
  // The camera whose ⚙ is open, started for the box alone; let go when it isn't wanted.
  function syncCamera() {
    const mc = cams();
    if (!mc || !mc.previewing) return;
    const picking = $("multiCamDialog"), gear = wanted && gearOf(wanted);
    if (wanted && (!gear || gear.getAttribute("aria-expanded") !== "true" || mc.isActive() || (picking && !picking.hidden) || recording() || (asked && taking && mainInUse()))) wanted = null;
    if (asked && asked !== wanted) {
      asked = null;
      asks++;
      mc.endPreview();
    } else if (asked && !starting && mc.previewing() !== asked) asked = wanted = null; // (Several cameras took its place, say)
    if (!wanted || asked) return;
    if (!canStart(wanted)) return void (wanted = null); // (its ⚙ touched again: tried again)
    asked = wanted;
    taking = takesMain(asked);
    starting = true;
    const ask = ++asks;
    Promise.resolve(mc.start([asked], { preview: true })).catch(() => false).then((ok) => {
      if (ask !== asks) return;
      starting = false;
      if (!ok) asked = wanted = null;
      soon();
    });
  }
  function subject() {
    const mc = cams(), html = document.documentElement;
    // (not in the small window an iPhone's hand browser or Android makes of the app, nor full screen)
    if (html.classList.contains("hb-pip") || html.classList.contains("pip") || document.fullscreenElement) return null;
    if (mc && mc.isActive()) {
      const list = mc.pictures(), p = list.find((c) => c.id === camera) || list[0];
      return p && p.el ? { ...p, kind: "tile", card: p.el.closest(".card") } : null;
    }
    if (asked && mc.previewing() === asked) return { ...mc.pictures()[0], kind: "camera" };
    return els.wrap.hidden ? null : { kind: "main", id: "", name: "", el: els.wrap };
  }

  // ---------- small, or back in its place ----------
  // How much of it could be seen that is (all of what's taller than the window can't be).
  function inSight(el) {
    const r = el.getBoundingClientRect(), W = document.documentElement.clientWidth, H = global.innerHeight;
    if (!r.width || !r.height) return 1; // (not shown at all just now)
    const part = (a, b, most) => Math.max(0, Math.min(b, most) - Math.max(a, 0)) / (Math.min(b - a, most) || 1);
    return part(r.left, r.right, W) * part(r.top, r.bottom, H);
  }
  function float(s) {
    let holder = null;
    if (s.kind !== "camera") {
      holder = document.createElement("div");
      holder.className = `sp-place${s.kind === "tile" ? " tile" : ""}`;
      if (s.kind === "tile") holder.appendChild(document.createElement("div"));
      s.el.parentNode.insertBefore(holder, s.el);
    }
    s.el.classList.add("sp-float");
    if (s.card) s.card.classList.add("sp-free"); // (a glassy card would keep what's fixed in it to itself)
    shown = { ...s, holder };
    els.name.textContent = s.name || "";
    els.name.hidden = !s.name;
    els.box.hidden = false;
  }
  function drop() {
    if (!shown) return;
    const { el, holder, card } = shown;
    shown = box = pull = null;
    held.clear();
    els.box.classList.remove("held");
    el.classList.remove("sp-float");
    for (const k of ["left", "top", "width", "height"]) el.style[k] = "";
    if (holder) holder.remove();
    if (card) card.classList.remove("sp-free");
    els.box.hidden = true;
  }
  // The empty block, in the picture's shape as that changes.
  function hold() {
    const { holder, kind, el } = shown;
    if (!holder) return;
    const like = kind === "tile" ? shown.frame : el, to = kind === "tile" ? holder.firstChild : holder;
    for (const k of ["aspectRatio", "maxWidth"]) if (to.style[k] !== like.style[k]) to.style[k] = like.style[k];
  }
  function tick() {
    frame = 0;
    if (!on) return;
    syncCamera();
    const s = subject();
    if (shown && (!s || s.el !== shown.el)) drop();
    if (!s) return;
    const small = s.kind === "camera" || inSight(shown && shown.holder ? shown.holder : s.el) < (shown ? BACK : GONE);
    if (!small) return drop();
    if (!shown) float(s);
    hold();
    if (!held.size) lay();
  }
  const soon = () => {
    if (on && !frame) frame = requestAnimationFrame(tick);
  };

  // ---------- its place and size ----------
  const room = () => ({ x: GAP, y: GAP, w: document.documentElement.clientWidth - 2 * GAP, h: global.innerHeight - 2 * GAP });
  function shape() {
    const m = /([\d.]+)\s*\/\s*([\d.]+)/.exec((shown.kind === "main" ? shown.el : shown.frame).style.aspectRatio || "");
    const r = m ? m[1] / m[2] : 16 / 9;
    return r > 0.1 && r < 10 ? r : 16 / 9;
  }
  // A width that's neither too small to hold nor bigger than the room, in shape r.
  const fits = (w, r, R) => Math.min(Math.max(w, LEAST * Math.sqrt(r)), R.w, R.h * r);
  function lay() {
    const R = room(), r = shape();
    if (R.w < LEAST || R.h < LEAST) return; // (a window with no room for it)
    const s = place.s || Math.min(320, R.w * 0.46) / Math.sqrt(16 / 9); // (at first: a third to a half of a phone's width)
    const w = fits(s * Math.sqrt(r), r, R), h = w / r;
    put(R.x + place.fx * (R.w - w), R.y + place.fy * (R.h - h), w, h);
  }
  // There, or as near as the window allows.
  function put(x, y, w, h) {
    const R = room();
    box = { x: clamp(x, R.x, R.x + Math.max(0, R.w - w)), y: clamp(y, R.y, R.y + Math.max(0, R.h - h)), w, h };
    const css = { left: box.x, top: box.y, width: box.w, height: box.h };
    for (const el of [shown.el, els.box]) {
      for (const k in css) {
        const v = `${Math.round(css[k] * 10) / 10}px`;
        if (el.style[k] !== v) el.style[k] = v;
      }
    }
    if (held.size) return;
    // (✕ on the side nearer the window's edge, the corner to pull towards its middle)
    els.box.dataset.side = box.x + box.w / 2 < R.x + R.w / 2 ? "left" : "right";
    els.box.dataset.end = box.y + box.h / 2 < R.y + R.h / 2 ? "top" : "bottom";
  }
  // Bigger or smaller by k, the point (x, y) of the picture staying where it is.
  function grow(k, x, y, from = box, toX = x, toY = y) {
    const r = from.w / from.h, w = fits(from.w * k, r, room()), h = w / r;
    put(toX - ((x - from.x) / from.w) * w, toY - ((y - from.y) / from.h) * h, w, h);
  }
  // Remembered (later: once the wheel's stood still a moment).
  let settled = null;
  function keep(sized, later) {
    if (!box) return;
    const R = room(), share = (at, free, was) => (free > 1 ? clamp(at / free, 0, 1) : was);
    place = { fx: share(box.x - R.x, R.w - box.w, place.fx), fy: share(box.y - R.y, R.h - box.h, place.fy), s: sized ? Math.sqrt(box.w * box.h) : place.s };
    clearTimeout(settled);
    settled = setTimeout(() => setPref(KEY, { on, ...place }), later ? 250 : 0);
    put(box.x, box.y, box.w, box.h);
  }

  // ---------- dragged, pulled, pinched ----------
  const held = new Map(); // the pointers holding it: id -> { x, y }
  let pull = null; // { how: "move" | "size" | "pinch", from, box, ... }: from where, and the box then
  // What a press there pulls: [across, down], each -1, 0 or 1 (a corner, or with a mouse an edge); null: the whole box.
  function zone(x, y, finger) {
    const reach = finger ? 36 : 16, cx = Math.min(reach, box.w / 3), cy = Math.min(reach, box.h / 3);
    const l = x - box.x, r = box.x + box.w - x, t = y - box.y, b = box.y + box.h - y;
    const at = [l < cx ? -1 : r < cx ? 1 : 0, t < cy ? -1 : b < cy ? 1 : 0];
    if (at[0] && at[1]) return at;
    if (finger) return null;
    return l < 7 ? [-1, 0] : r < 7 ? [1, 0] : t < 7 ? [0, -1] : b < 7 ? [0, 1] : null;
  }
  const CURSORS = { "-1,-1": "nwse", "1,1": "nwse", "1,-1": "nesw", "-1,1": "nesw", "-1,0": "ew", "1,0": "ew", "0,-1": "ns", "0,1": "ns" };
  const between = ([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) });
  function begin(finger, moveOnly) {
    const at = [...held.values()];
    if (at.length > 1) pull = { how: "pinch", from: between(at), box };
    else {
      const z = moveOnly ? null : zone(at[0].x, at[0].y, finger);
      pull = z ? { how: "size", zone: z, from: at[0], box } : { how: "move", from: at[0], box };
    }
  }
  function down(e) {
    if (!shown || !box || held.size > 1 || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (!held.size && !els.box.contains(e.target)) return;
    // (a second finger may land beside a small box: it's a pinch all the same)
    if (held.size && (e.pointerType !== "touch" || held.has(e.pointerId))) return;
    e.preventDefault();
    if (e.pointerType === "mouse") {
      els.box.classList.add("mouse"); // (no ring round it, as there is once it's reached with the Tab key)
      els.box.focus({ preventScroll: true }); // (then the arrow keys, + and − are its own)
    }
    held.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      els.box.setPointerCapture(e.pointerId);
    } catch {} // (the website's hand mouse: made-up presses can't be captured)
    els.box.classList.add("held");
    begin(e.pointerType !== "mouse", false);
    pull.off = held.size === 1 && !!e.target.closest("button"); // (✕: its corner can be pulled too; a press that doesn't move is its click)
  }
  function move(e) {
    if (!shown || !box) return;
    if (!held.has(e.pointerId)) {
      if (e.pointerType !== "mouse" || held.size || e.target !== els.box) return;
      const z = zone(e.clientX, e.clientY, false);
      els.box.style.cursor = z ? `${CURSORS[z]}-resize` : "";
      return;
    }
    held.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const { from, box: b } = pull, R = room(), r = b.w / b.h;
    if (pull.how === "pinch") {
      const now = between([...held.values()]);
      return grow(now.d / from.d, from.x, from.y, b, now.x, now.y);
    }
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    if (pull.off && Math.hypot(dx, dy) < 5) return;
    pull.off = false;
    if (pull.how === "move") return put(b.x + dx, b.y + dy, b.w, b.h);
    // The corner or edge opposite stays put; as far as the window's edge on the side pulled.
    const [ax, ay] = pull.zone;
    const by = ax && ay ? (ax * dx * b.w + ay * dy * b.h) / (b.w * b.w + b.h * b.h) : ax ? (ax * dx) / b.w : (ay * dy) / b.h;
    const wide = ax > 0 ? R.x + R.w - b.x : ax < 0 ? b.x + b.w - R.x : R.w, tall = ay > 0 ? R.y + R.h - b.y : ay < 0 ? b.y + b.h - R.y : R.h;
    const w = Math.min(fits(b.w * (1 + by), r, R), Math.max(b.w, Math.min(wide, tall * r))), h = w / r;
    put(ax > 0 ? b.x : ax < 0 ? b.x + b.w - w : b.x + (b.w - w) / 2, ay > 0 ? b.y : ay < 0 ? b.y + b.h - h : b.y + (b.h - h) / 2, w, h);
  }
  function up(e) {
    if (!held.delete(e.pointerId) || !shown) return;
    const was = pull;
    if (held.size) {
      keep(true);
      return begin(true, true);
    }
    pull = null;
    els.box.classList.remove("held");
    if (was && was.off && e.type === "pointerup") return flip(false);
    if (was && (was.box.x !== box.x || was.box.y !== box.y || was.box.w !== box.w)) keep(was.how !== "move");
    soon();
  }
  function wheel(e) {
    if (!e.ctrlKey || !box) return; // (plain scrolling is the page's)
    e.preventDefault();
    grow(Math.exp(-e.deltaY / 100), e.clientX, e.clientY);
    keep(true, true);
  }
  function key(e) {
    if (!box || e.ctrlKey || e.metaKey || e.altKey || e.target !== els.box) return;
    const step = e.shiftKey ? 48 : 12, way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const by = { "+": 1.1, "=": 1.1, "-": 1 / 1.1, _: 1 / 1.1 }[e.key];
    if (way) put(box.x + way[0] * step, box.y + way[1] * step, box.w, box.h);
    else if (by) grow(by, box.x + box.w / 2, box.y + box.h / 2);
    else return;
    e.preventDefault();
    e.stopPropagation(); // (the page has its own keys)
    keep(!!by);
  }

  // ---------- what was touched last ----------
  // (Buttons once they're clicked, after what they do: Pause, say, while a phone's camera is in the box; menus and
  // boxes as they're opened.)
  function touched(e) {
    const t = e.target;
    if (!on || !t || !t.closest) return;
    if (e.type === "focusin" && !/^(SELECT|INPUT|TEXTAREA)$/.test(t.tagName)) return;
    const mc = cams(), gear = els.cards && els.cards.contains(t) && t.closest("button[data-open]");
    const own = t.closest("#camerasRows .cs-set"), tile = mc && mc.isActive() && mc.pictures().find((p) => p.tile && p.tile.contains(t));
    const of = own && own.querySelector("[data-csid]");
    if (tile) camera = tile.id;
    else if (gear || of) camera = wanted = gear ? gear.dataset.open : of.dataset.csid;
    else if (t.closest(MAIN)) wanted = null;
    else return;
    soon();
  }

  // ---------- the switch ----------
  function setOn(next) {
    on = !!next;
    els.toggle.classList.toggle("active", on);
    els.toggle.setAttribute("aria-pressed", String(on));
    els.toggle.firstChild.textContent = `Picture in picture: ${on ? "ON" : "OFF"}`;
    if (els.note) els.note.hidden = !on;
    clearInterval(timer);
    if (watch) watch.disconnect();
    if (on) {
      timer = setInterval(soon, 500); // (cameras starting, stopping and turned)
      watch = new MutationObserver(soon);
      watch.observe(els.wrap, { attributes: true, attributeFilter: ["hidden", "style"] });
      if (els.grid) watch.observe(els.grid, { childList: true });
      return soon();
    }
    cancelAnimationFrame(frame);
    frame = 0;
    drop();
    wanted = null;
    syncCamera();
  }

  function flip(next) {
    setOn(next);
    clearTimeout(settled);
    setPref(KEY, { on, ...place });
  }

  function init(opts) {
    els = { wrap: opts.wrap, toggle: opts.toggle, note: opts.note, cards: opts.cards, grid: opts.grid };
    if (!els.wrap || !els.toggle) return;
    phone = !!opts.phone;
    setPref = opts.setPref || setPref;
    mainInUse = opts.mainInUse || mainInUse;
    const was = (opts.prefs && opts.prefs[KEY]) || {}, share = (v) => (Number.isFinite(v) ? clamp(v, 0, 1) : 1);
    place = { fx: share(was.fx), fy: share(was.fy), s: Number.isFinite(was.s) && was.s > 0 ? was.s : 0 };
    // The box: clear, over the picture (a tile's page would take the drags otherwise).
    const el = document.createElement("div");
    el.id = "smallPicture";
    el.hidden = true;
    el.tabIndex = 0;
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", "Picture in picture. The arrow keys move it, plus and minus make it bigger and smaller.");
    el.innerHTML = '<span class="sp-name" hidden></span><span class="sp-grip" aria-hidden="true"></span><button type="button" title="Turn Picture in picture off" aria-label="Turn Picture in picture off">✕</button>';
    document.body.appendChild(el);
    els.box = el;
    els.name = el.querySelector(".sp-name");
    el.querySelector("button").addEventListener("click", () => flip(false));
    els.toggle.addEventListener("click", () => flip(!on));
    global.addEventListener("pointerdown", down, true);
    global.addEventListener("pointermove", move, true);
    global.addEventListener("pointerup", up, true);
    global.addEventListener("pointercancel", up, true);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("keydown", key);
    el.addEventListener("blur", () => el.classList.remove("mouse"));
    for (const type of ["click", "focusin", "input", "change"]) document.addEventListener(type, touched, true);
    document.addEventListener("scroll", soon, { capture: true, passive: true });
    global.addEventListener("resize", soon);
    document.addEventListener("fullscreenchange", soon);
    setOn(was.on === true);
  }

  global.SmallPicture = {
    init,
    setOn: (next) => els && els.box && setOn(next),
    state: () => ({ on, shown: shown ? shown.kind : null, id: shown ? shown.id : "", name: shown ? shown.name : "", box: box && { ...box } }),
  };
})(typeof window !== "undefined" ? window : globalThis);
