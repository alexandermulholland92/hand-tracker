/**
 * plant-namer-ui.js — the plant and fungus namer's look (a beta): over a picture, a square where it
 * looks (the middle, or a spot clicked or tapped), what it says it is, and its other guesses. The
 * naming itself is elsewhere: plant-namer.js on this device (Plant & Fungus Namer's camera, photo or
 * video: plant-namer-page.js; each of Hand Tracker's Several cameras), or the computer the cameras are
 * on (remote recording's page, remote-client.js, asks it). Every page that has it loads this
 * (plant-namer.html, index.html, remote-client.html, served by the rig too).
 *
 *   const v = PlantNamerUI.open(host, {      // over host (positioned: its picture is in it)
 *     target: () => element | { left, top, width, height },  // the picture as shown (a canvas, video or img
 *                                            //   drawn "contain" is measured inside its box; a rect is the picture's)
 *     name: async (spot, tap) => result,     // spot: [x, y] (0-1 of the picture as shown) or null (the middle);
 *                                            //   tap: asked for by hand, not by its own next look
 *     live: true,                            // the middle named again every second or so until a spot is tapped
 *     canLive: false,                        // no Live button (a photo: it doesn't change)
 *     buttons: [{ label, title, cls, first, onClick }],  // more buttons in its bar (a phone's Back camera): label is
 *                                            //   text, cls a class of its own, first: before the others
 *     onTap: () => true,                     // the picture tapped or clicked: true when that did something else than
 *                                            //   name the spot (Plant & Fungus Namer's full screen)
 *     closing: () => true,                   // its ✕: true to stay open (full screen left instead)
 *     note: "...",                           // HTML under its guesses, in place of what the namer is (a page that
 *                                            //   says that itself)
 *     strip: element,                        // the page's own, over what it says: its clicks aren't the picture's (the
 *                                            //   photos of the same plant)
 *     onClose })
 *   v.close(); v.nameNow(spot); v.setLive(on); v.isOpen()
 *   v.last()                                 -> { result, region }: what it says now, and the square it looked at
 *   PlantNamerUI.html(result, note)          // a result as HTML (escaped; note: as above)
 *   PlantNamerUI.draw(g, w, h, v.last())     // what it says drawn over the picture itself, w x h (g: a canvas's 2D
 *                                            //   context), for XR glasses (glasses-view.js)
 *
 * A result: { answer: { level: "species" | "genus" | "family" | null (unsure), name, common, share },
 *   guesses: [{ name, common, share, fungus }], fungus (the answer's a fungus), region: [x0, y0, x1, y1]
 *   (0-1 of the picture as shown), model, place (its weights': an id of PLACES), photos (how many it's named from),
 *   together ("2 photos together": how, in words) } or { error } / { busy: "words" } (getting ready).
 */

(function (global) {
  const LIVE_MS = 1000; // (another look this long after the last one finished)
  const READY_MS = 1500; // (asked while it was getting ready: again this often, till it's named)
  // The menu "Where you are" (plant-namer.js): how it's called there and in a sentence, and how often its first guess, and one of
  // its five, was right on photos it hadn't seen, each as common as it is there.
  const PLACES = {
    "bay-area": { name: "Bay Area", said: "the Bay Area", first: "about 8 times in 10", five: "9 in 10" },
    california: { name: "California", said: "California", first: "about 8 times in 10", five: "9 in 10" },
    "north-america": { name: "North America", said: "North America", first: "nearly 8 times in 10", five: "9 in 10" },
  };
  function about(id) {
    const p = PLACES[id] || PLACES["bay-area"];
    return `A beta, still being tested (plant run 4): 25,682 plants and fungi of North America; it can be wrong. On photos it hadn't seen, each as common as it is in ${p.said}, its first guess was right ${p.first}. It never says whether anything is safe to eat.`;
  }

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const pct = (share) => `${Math.round(Math.max(0, Math.min(1, Number(share) || 0)) * 100)}%`;

  // A name as its common name with its scientific one beside it, or the scientific one alone.
  function named(common, name, rank) {
    const sci = `<i>${esc(name)}</i>`;
    if (rank === "genus") return common ? `<b>${esc(common)}</b> (genus ${sci})` : `genus <b>${sci}</b>`;
    if (rank === "family") return common ? `<b>${esc(common)}</b> (${sci})` : `family <b>${sci}</b>`;
    return common ? `<b>${esc(common)}</b> ${sci}` : `<b>${sci}</b>`;
  }

  function html(r, note = null) {
    if (!r) return "";
    if (r.error) return `<div class="pn-answer pn-err">${esc(r.error)}</div>`;
    if (r.busy) return `<div class="pn-answer">${esc(r.busy)}</div>`;
    const a = r.answer || {};
    const guesses = Array.isArray(r.guesses) ? r.guesses.slice(0, 5) : [];
    const how = r.together ? ` <span class="pn-dim">· ${esc(r.together)}</span>` : "";
    const head = a.level === "species" ? `${named(a.common, a.name)} <span class="pn-share">${pct(a.share)}</span>`
      : a.level === "genus" ? `${named(a.common, a.name, "genus")} <span class="pn-share">${pct(a.share)}</span> <span class="pn-dim">· not sure which species</span>`
        : a.level === "family" ? `${named(a.common, a.name, "family")} <span class="pn-share">${pct(a.share)}</span> <span class="pn-dim">· not sure of the genus</span>`
          : `<span class="pn-dim">Not sure what this is. Its best guesses:</span>`;
    const list = guesses.map((g) => `<li>${named(g.common, g.name)} <span class="pn-share">${pct(g.share)}</span></li>`).join("");
    const mushroom = "Never eat a wild mushroom because an app named it.";
    const after = note === null ? `<div class="pn-note">${esc(about(r.place) + (r.fungus ? ` ${mushroom}` : ""))}</div>`
      : `${r.fungus ? `<div class="pn-note pn-warn">${mushroom}</div>` : ""}${note ? `<div class="pn-note">${note}</div>` : ""}`;
    return `<div class="pn-answer">${head}${how}</div>${list ? `<ol class="pn-guesses">${list}</ol>` : ""}${after}`;
  }

  // Its square, what it says and its next guesses, on the picture itself: letters a share of its height.
  function draw(g, w, h, { result: r, region } = {}) {
    if (!r) return;
    const share = (x) => ` ${pct(x.share)}`;
    const full = (x) => `${x.common ? `${x.common} (${x.name})` : x.name}${share(x)}`;
    const a = r.answer || {}, guesses = Array.isArray(r.guesses) ? r.guesses : [];
    const first = r.error || r.busy || (a.level ? full(a) : "Not sure what this is. Its best guesses:");
    const rest = r.error || r.busy ? [] : guesses.filter((x) => x.name !== a.name).slice(0, 2).map(full);
    if (r.fungus) rest.push("Never eat a wild mushroom because an app named it.");
    const lines = [first, ...rest], big = Math.round(h * 0.05), small = Math.round(h * 0.034), pad = Math.round(h * 0.02);
    const font = (i, k = 1) => `${i ? 500 : 700} ${Math.round((i ? small : big) * k)}px system-ui, sans-serif`;
    let widest = 1;
    lines.forEach((text, i) => {
      g.font = font(i);
      widest = Math.max(widest, g.measureText(text).width);
    });
    const k = Math.min(1, (w * 0.92) / widest);
    const tall = (i) => (i ? small : big) * 1.35 * k, height = lines.reduce((sum, _t, i) => sum + tall(i), 0) + 2 * pad, width = widest * k + 2 * pad;
    if (region) {
      const [x0, y0, x1, y1] = region;
      g.lineWidth = Math.max(2, h * 0.004);
      g.strokeStyle = "#ffffff";
      g.strokeRect(x0 * w, y0 * h, (x1 - x0) * w, (y1 - y0) * h);
    }
    let y = h - height - pad;
    g.fillStyle = "rgba(18, 20, 25, 0.82)";
    g.fillRect((w - width) / 2, y, width, height);
    g.textAlign = "center";
    g.textBaseline = "top";
    y += pad;
    lines.forEach((text, i) => {
      g.font = font(i, k);
      g.fillStyle = i ? "#c9ced8" : "#ffffff";
      g.fillText(text, w / 2, y);
      y += tall(i);
    });
  }

  // Where a picture element shows its picture, in the page: a canvas, video or img drawn "contain"
  // (object-fit) is letterboxed inside its box.
  function shownRect(el) {
    if (!el) return null;
    if (!el.getBoundingClientRect) return el; // (a rect already)
    const r = el.getBoundingClientRect();
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    const fit = view && view.getComputedStyle ? view.getComputedStyle(el).objectFit : "";
    const w = el.videoWidth || el.naturalWidth || el.width || 0, h = el.videoHeight || el.naturalHeight || el.height || 0;
    if (fit !== "contain" || !w || !h || !r.width || !r.height) return { left: r.left, top: r.top, width: r.width, height: r.height };
    const k = Math.min(r.width / w, r.height / h);
    const cw = w * k, ch = h * k;
    return { left: r.left + (r.width - cw) / 2, top: r.top + (r.height - ch) / 2, width: cw, height: ch };
  }

  function open(host, opts = {}) {
    const doc = host.ownerDocument;
    const el = doc.createElement("div");
    el.className = "pn-overlay";
    el.innerHTML =
      '<div class="pn-square" hidden></div>' +
      '<div class="pn-bar"><button type="button" class="pn-middle" title="Name what\'s in the middle of the picture">Name the middle</button>' +
      '<button type="button" class="pn-live" aria-pressed="false" title="Name the middle again every second or so, as the picture changes">Live</button>' +
      '<button type="button" class="pn-close" aria-label="Close the plant namer" title="Close">✕</button></div>' +
      '<div class="pn-result" aria-live="polite"><div class="pn-answer pn-dim">Click or tap the picture to name what\'s there.</div></div>';
    const bar = el.querySelector(".pn-bar"), square = el.querySelector(".pn-square"), out = el.querySelector(".pn-result");
    for (const b of opts.buttons || []) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.textContent = b.label;
      if (b.cls) btn.className = b.cls;
      if (b.title) btn.title = b.title;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        b.onClick(btn);
      });
      bar.insertBefore(btn, b.first ? bar.firstChild : bar.querySelector(".pn-close"));
    }
    if (opts.strip) { // (what the page has of its own there, and what it says under it: together at the bottom)
      const low = doc.createElement("div");
      low.className = "pn-low";
      low.append(opts.strip, out);
      el.appendChild(low);
    }
    if (opts.canLive === false) el.querySelector(".pn-live").hidden = true;
    host.appendChild(el);

    let live = !!opts.live, busy = false, closed = false, waiting = false, timer = null, region = null, result = null;
    let next = null; // (asked for by hand while it was looking: looked at next, { spot })
    const liveBtn = el.querySelector(".pn-live");
    const showLive = () => {
      liveBtn.classList.toggle("active", live);
      liveBtn.setAttribute("aria-pressed", String(live));
    };
    // The square it looked at, over the picture as it's shown now.
    function place() {
      const t = shownRect(typeof opts.target === "function" ? opts.target() : opts.target);
      const h = host.getBoundingClientRect();
      if (!region || !t || !t.width) return (square.hidden = true);
      const [x0, y0, x1, y1] = region;
      square.hidden = false;
      square.style.left = `${t.left - h.left + x0 * t.width}px`;
      square.style.top = `${t.top - h.top + y0 * t.height}px`;
      square.style.width = `${(x1 - x0) * t.width}px`;
      square.style.height = `${(y1 - y0) * t.height}px`;
    }
    async function nameNow(spot, tap = true) {
      if (closed) return;
      if (busy) {
        if (tap) next = { spot: spot || null };
        return;
      }
      busy = true;
      el.classList.add("pn-busy");
      let r;
      try {
        r = await opts.name(spot || null, tap);
      } catch (err) {
        r = { error: String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), again: !!(err && err.again) };
      }
      busy = false;
      el.classList.remove("pn-busy");
      if (closed) return;
      if (next) {
        const { spot: asked } = next;
        next = null;
        return nameNow(asked);
      }
      result = r;
      if (r && Array.isArray(r.region)) region = r.region;
      out.innerHTML = html(r, opts.note === undefined ? null : opts.note);
      place();
      // (what was asked while it was getting ready is asked again till it's named, a photo's too, which isn't live)
      waiting = !!(r && (r.busy || r.again));
      if (waiting) schedule(r.busy ? READY_MS : 3000, spot || null);
      else if (live) schedule(r && r.error ? 3000 : LIVE_MS, null);
    }
    function schedule(ms, spot) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!el.isConnected) return close(); // (its picture went away: a camera closed)
        if (closed || !(live || waiting)) return;
        if (doc.hidden) return schedule(LIVE_MS, spot);
        nameNow(spot, false);
      }, ms);
    }
    el.addEventListener("click", (e) => {
      const path = e.composedPath(); // (as it was when clicked: a button of the strip's may be gone by now)
      if (path.includes(bar) || (opts.strip && path.includes(opts.strip))) return;
      if (opts.onTap && opts.onTap()) return;
      if (e.target.closest(".pn-result")) return;
      const t = shownRect(typeof opts.target === "function" ? opts.target() : opts.target);
      if (!t || !t.width || !t.height) return;
      const x = (e.clientX - t.left) / t.width, y = (e.clientY - t.top) / t.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      live = false; // (a spot of its own: kept till the middle or Live is asked for)
      showLive();
      clearTimeout(timer);
      nameNow([x, y]);
    });
    el.querySelector(".pn-middle").addEventListener("click", () => nameNow(null));
    function setLive(on) {
      live = on;
      showLive();
      if (live) nameNow(null);
      else if (!waiting) clearTimeout(timer);
    }
    liveBtn.addEventListener("click", () => setLive(!live));
    el.querySelector(".pn-close").addEventListener("click", () => {
      if (!opts.closing || !opts.closing()) close();
    });
    const resized = () => place();
    const view = doc.defaultView;
    view.addEventListener("resize", resized);
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(resized) : null;
    if (watch) watch.observe(host);

    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      view.removeEventListener("resize", resized);
      if (watch) watch.disconnect();
      el.remove();
      if (opts.onClose) opts.onClose();
    }
    showLive();
    nameNow(null);
    return { close, nameNow, setLive, isOpen: () => !closed, element: el, last: () => ({ result, region }) };
  }

  const api = { open, html, draw, shownRect, PLACES };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.PlantNamerUI = api;
})(typeof window !== "undefined" ? window : globalThis);
