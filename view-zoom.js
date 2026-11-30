/**
 * view-zoom.js — zooming into a picture on this screen only (the user, 2026-11-30: "add zoom for hand tracker and remote
 * recording too", their "Zoom what you see"): pinched with two fingers, scrolled with Ctrl held (a laptop trackpad's
 * pinch is that too; or plain scrolling, where nothing else scrolls), double-clicked or double-tapped (in there, or
 * back), and dragged about once zoomed; a button over it sets it back. What's tracked, recorded or sent isn't touched:
 * only how it's shown here. (Cluster Call's own view, in cluster-call-page.js, works the same way.)
 *
 *   const z = ViewZoom.attach(area, target, { wheel: "ctrl" | "always", double: true, also: [elements], enabled: () => true,
 *                                            onChange: (s) => {} });
 *     area: the element taking the gestures (its button goes in it: it must be positioned and clip what's outside it);
 *     target: the picture zoomed (also: others zoomed with it, laid over it the same, e.g. boxes drawn on it);
 *     double: false where a tap already does something else (each tap of a double tap would); enabled: whether
 *     gestures zoom just now
 *   z.reset(); z.zoom(s, x, y) (s about the point x, y of the picture as it is unzoomed); z.state() -> { s, x, y };
 *   z.dragged() (the last press moved it: a tap that follows isn't one); z.detach()
 */
(function (global) {
  const MAX = 6;

  function attach(area, target, { wheel = "ctrl", double = true, also = [], enabled = () => true, onChange = () => {}, label = "Your view" } = {}) {
    const view = { s: 1, x: 0, y: 0 };
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "view-zoom-chip";
    chip.hidden = true;
    chip.title = "Your view of this picture is zoomed in (pinch, Ctrl+scroll or double-tap it): this sets it back";
    chip.style.cssText = "position:absolute;left:50%;top:10px;transform:translateX(-50%);z-index:5;border-radius:14px;padding:3px 11px;font-size:12px;" +
      "line-height:1.4;background:rgba(18,20,26,0.78);color:#fff;border:1px solid rgba(255,255,255,0.25);cursor:pointer";
    area.appendChild(chip);
    const fmt = (s) => `${Math.abs(s - Math.round(s)) < 0.05 ? Math.round(s) : s.toFixed(1)}×`;
    // The picture's own box, as it is unzoomed (its zoom is from its top left corner: transform-origin 0 0).
    const own = () => {
      const r = target.getBoundingClientRect();
      return { left: r.left - view.x, top: r.top - view.y, w: r.width / view.s, h: r.height / view.s };
    };
    const show = () => {
      for (const el of [target, ...also]) {
        if (!el) continue;
        el.style.transformOrigin = "0 0";
        el.style.transform = view.s > 1 ? `translate(${view.x}px, ${view.y}px) scale(${view.s})` : "";
      }
      // (one finger: the page's own scrolling until zoomed, then moving about in it)
      area.style.touchAction = view.s > 1 ? "none" : "pan-y";
      chip.hidden = view.s <= 1;
      chip.textContent = `${label} ${fmt(view.s)} ✕`;
      onChange(view.s);
    };
    const reset = () => {
      view.s = 1;
      view.x = view.y = 0;
      show();
    };
    // Zoomed to s about the point (x, y) of the picture (unzoomed), which stays put; moved by (dx, dy); always covering
    // the picture's own box.
    const zoom = (s, x, y, dx = 0, dy = 0) => {
      const b = own();
      s = Math.max(1, Math.min(MAX, s));
      if (s <= 1.001) return reset();
      view.x = x - (x - view.x) * (s / view.s) + dx;
      view.y = y - (y - view.y) * (s / view.s) + dy;
      view.s = s;
      view.x = Math.min(0, Math.max(b.w * (1 - s), view.x));
      view.y = Math.min(0, Math.max(b.h * (1 - s), view.y));
      show();
    };
    const at = (e) => {
      const b = own();
      return { x: e.clientX - b.left, y: e.clientY - b.top };
    };
    // (only on the picture or its area: not a button or a menu over it)
    const mine = (e) => e.target === area || e.target === target || [target, ...also].some((el) => el && el.contains && el.contains(e.target));
    const toggleAt = (p) => (view.s > 1 ? reset() : zoom(2.5, p.x, p.y));
    const held = new Map();
    let pinch = null, tap = null, moved = 0;
    const onWheel = (e) => {
      if (!enabled() || !mine(e) || (wheel === "ctrl" && !e.ctrlKey)) return;
      e.preventDefault();
      const p = at(e);
      zoom(view.s * Math.exp(-e.deltaY / (e.ctrlKey ? 100 : 400)), p.x, p.y);
    };
    const onDouble = (e) => {
      if (!double || !enabled() || !mine(e)) return;
      e.preventDefault();
      toggleAt(at(e));
    };
    const onDown = (e) => {
      if (!enabled() || !mine(e) || (e.pointerType === "mouse" && e.button !== 0)) return;
      held.set(e.pointerId, at(e));
      moved = held.size > 1 ? 99 : 0;
      if (held.size === 2) {
        const [a, b] = [...held.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: view.s, m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      }
      // (a finger or the mouse held on a zoomed picture moves it about: kept even if it leaves the area)
      if (held.size >= 2 || view.s > 1) {
        try {
          area.setPointerCapture(e.pointerId);
        } catch {}
      }
    };
    const onMove = (e) => {
      const was = held.get(e.pointerId);
      if (!was) return;
      const p = at(e);
      held.set(e.pointerId, p);
      moved += Math.abs(p.x - was.x) + Math.abs(p.y - was.y);
      if (held.size >= 2 && pinch) {
        const [a, b] = [...held.values()];
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        zoom((pinch.s * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(pinch.d, 1), m.x, m.y, m.x - pinch.m.x, m.y - pinch.m.y);
        pinch.m = m;
      } else if (held.size === 1 && view.s > 1) zoom(view.s, 0, 0, p.x - was.x, p.y - was.y);
    };
    const onUp = (e) => {
      if (!held.has(e.pointerId)) return;
      const p = held.get(e.pointerId);
      held.delete(e.pointerId);
      if (held.size < 2) pinch = null;
      // (a finger's double tap: a mouse has its double click)
      if (!double || e.type !== "pointerup" || e.pointerType === "mouse" || moved > 12 || held.size) return;
      const now = performance.now();
      if (tap && now - tap.t < 350 && Math.hypot(p.x - tap.x, p.y - tap.y) < 40) {
        tap = null;
        if (enabled()) toggleAt(p);
      } else tap = { t: now, x: p.x, y: p.y };
    };
    const onChip = (e) => {
      e.stopPropagation();
      reset();
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    area.addEventListener("dblclick", onDouble);
    area.addEventListener("pointerdown", onDown);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onUp);
    chip.addEventListener("click", onChip);
    show();
    return {
      reset,
      zoom,
      state: () => ({ ...view }),
      dragged: () => moved > 12,
      detach() {
        reset();
        area.removeEventListener("wheel", onWheel);
        area.removeEventListener("dblclick", onDouble);
        area.removeEventListener("pointerdown", onDown);
        area.removeEventListener("pointermove", onMove);
        area.removeEventListener("pointerup", onUp);
        area.removeEventListener("pointercancel", onUp);
        chip.remove();
      },
    };
  }

  global.ViewZoom = { attach };
})(typeof window !== "undefined" ? window : globalThis);
