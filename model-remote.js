/**
 * model-remote.js — a 3D model built on another computer from this device's pictures (the user, 2026-12-02: phones, the
 * website and other computers send their pictures to this PC, which builds the model with COLMAP + OpenMVS; "straight
 * to this PC when it can be reached, through Cluster otherwise"). Straight: remote recording's link to that computer, as
 * a camera rig's (remote.html's saved computers, with their codes; the computer apps' desktop.rig, the Android app's
 * Remote, the iPhone app's RigLink: a website can't reach them), to its Hand Tracker's /api/model/...
 * (electron/remote-record.js modelApi), which builds with its own COLMAP + OpenMVS (electron/photogrammetry.js).
 *
 *   ModelRemote.canReach()                      -> whether this device has that link (the apps)
 *   await ModelRemote.computers()               -> [{ rig, name, ready, why }]: each saved computer that builds models
 *                                                  (asked a few seconds at most; the last answers kept a minute)
 *   await ModelRemote.build(rig, shots, { onProgress, stopped })
 *        -> { files: [{ name, data }], images, registered, seconds, upright, metresPerUnit, realPoints, realSpread }
 *        shots: model-capture.js's ({ blob, width, height, depth? { w, h, data (Uint16Array) } })
 */

(function (global) {
  const desktop = global.desktop || null;
  const RIGS = "hand-tracker-remote-computers", RIG_PORT = 47821;
  const cap = global.Capacitor;
  const native = !!(cap && (cap.isNativePlatform ? cap.isNativePlatform() : cap.platform && cap.platform !== "web"));
  const ios = native && typeof cap.getPlatform === "function" && cap.getPlatform() === "ios";
  const plugin = (name) => (typeof cap.registerPlugin === "function" ? cap.registerPlugin(name) : cap.Plugins && cap.Plugins[name]);
  const rigLink = desktop && desktop.rig ? null : native ? plugin(ios ? "RigLink" : "Remote") : null;
  const canReach = () => !!((desktop && desktop.rig) || rigLink);
  const POLL_MS = 2000;
  const MISSES = 30; // (answers in a row the computer may miss while it builds, as Wi-Fi comes and goes: a minute)

  // ("pc" or "pc:5000" -> "pc:47821" or "pc:5000"; "[fd7a::1]" kept bracketed)
  const rigAddress = (label) => (/:\d{1,5}$/.test(label) && !/^\[[^\]]*\]$/.test(label) ? label : `${label}:${RIG_PORT}`).toLowerCase();
  function savedComputers() {
    try {
      const list = JSON.parse(localStorage.getItem(RIGS) || "[]");
      return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  function keyOf(rig) {
    try {
      return localStorage.getItem(`hand-tracker-remote-key:${rig}`) || "";
    } catch {
      return "";
    }
  }
  function base64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  // One request to a computer: { method, json (sent as JSON), bytes (sent as they are), connectMs } -> { status, type, bytes }
  async function ask(rig, path, { method = "GET", json = null, bytes = null, connectMs = 10000 } = {}) {
    const key = keyOf(rig);
    const body = bytes ? null : json != null ? JSON.stringify(json) : method === "POST" ? "{}" : null;
    if (desktop && desktop.rig) {
      const r = await desktop.rig.request({ rig, path, method, body: bytes || body, key, connectMs });
      return { status: r.status, type: r.type || "", bytes: r.body instanceof Uint8Array ? r.body : new Uint8Array(r.body || []) };
    }
    if (!rigLink) throw new Error("Another computer is reached from Hand Tracker's apps (a website goes through Cluster).");
    const r = await rigLink.rigRequest({ rig, path, method, body: body || "", ...(bytes ? { bodyBase64: base64(bytes) } : {}), key, connectMs });
    return { status: r.status, type: r.type || "", bytes: Uint8Array.from(atob(r.body || ""), (c) => c.charCodeAt(0)) };
  }
  const text = (r) => new TextDecoder().decode(r.bytes);
  function answer(r) {
    let j = null;
    try {
      j = JSON.parse(text(r));
    } catch {}
    if (r.status !== 200) throw new Error((j && j.error) || `The computer answered ${r.status}.`);
    return j || {};
  }

  // The saved computers that build models: their Hand Tracker's answer to /api/model/tools (a Pi's says it can't; one
  // that doesn't know the question is an older Hand Tracker). Kept a minute.
  let known = null;
  async function computers() {
    if (!canReach()) return [];
    if (known && Date.now() - known.at < 60000) return known.list;
    const list = (await Promise.all(savedComputers().map(async (label) => {
      const rig = rigAddress(label);
      try {
        const r = await ask(rig, "/api/model/tools", { connectMs: 3000 });
        if (r.status !== 200) return null;
        const t = JSON.parse(text(r));
        if (!t.ready && !t.canGet) return null;
        return { rig, name: String(t.host || label).split(".")[0], apple: !!t.apple, ready: !!t.ready, why: t.ready ? "" : "build one model on it first: it gets COLMAP and OpenMVS then" };
      } catch {
        return null;
      }
    }))).filter(Boolean);
    known = { at: Date.now(), list };
    return list;
  }

  async function build(rig, shots, { onProgress = () => {}, stopped = () => false } = {}) {
    if (!shots || shots.length < 3) throw new Error("A model needs pictures first: 40 or more, all round the object.");
    const name = rig.replace(/:\d+$/, "").split(".")[0];
    const say = (stage, progress, message) => onProgress({ stage, progress, message });
    say("send", 0, `Asking ${name} to build it…`);
    const { id } = answer(await ask(rig, "/api/model/start", { method: "POST" }));
    let built = false;
    try {
      for (const [i, s] of shots.entries()) {
        if (stopped()) throw new Error("Stopped.");
        const { n } = answer(await ask(rig, `/api/model/add?id=${id}`, { method: "POST", bytes: new Uint8Array(await s.blob.arrayBuffer()) }));
        // (a depth camera's depth with it: the model's real size)
        const d = s.depth;
        if (d && d.data && d.w && d.h) {
          const raw = new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.byteLength);
          answer(await ask(rig, `/api/model/depth?id=${id}&n=${n}&w=${d.w}&h=${d.h}&cw=${s.width}&ch=${s.height}`, { method: "POST", bytes: raw }));
        }
        say("send", 0.1 * ((i + 1) / shots.length), `Sending the pictures to ${name}: ${i + 1} of ${shots.length}`);
      }
      answer(await ask(rig, `/api/model/build?id=${id}`, { method: "POST" }));
      // Its progress, until it's built (or not)
      let state = null, misses = 0;
      for (;;) {
        if (stopped()) throw new Error("Stopped.");
        await new Promise((r) => setTimeout(r, POLL_MS));
        try {
          state = answer(await ask(rig, `/api/model/state?id=${id}`));
          misses = 0;
        } catch (e) {
          if (/isn't being built/.test(e.message) || ++misses > MISSES) throw new Error(`${name} stopped answering: ${e.message}`);
          continue;
        }
        if (state.error) throw new Error(state.error);
        say(state.stage || "build", 0.1 + 0.8 * Math.max(0, Math.min(1, state.progress || 0)), `${name}: ${state.message || "building…"}`);
        if (state.done) break;
      }
      // Its model's files (OpenMVS's OBJ, MTL and pictures), a piece at a time
      const total = state.files.reduce((a, f) => a + f.size, 0) || 1;
      let got = 0;
      const files = [];
      for (const f of state.files) {
        const data = new Uint8Array(f.size);
        for (let at = 0; at < f.size; ) {
          if (stopped()) throw new Error("Stopped.");
          const r = await ask(rig, `/api/model/file?id=${id}&name=${encodeURIComponent(f.name)}&at=${at}`);
          if (r.status !== 200 || !r.bytes.length) answer(r.status === 200 ? { status: 500, bytes: r.bytes } : r);
          data.set(r.bytes.subarray(0, f.size - at), at);
          at += r.bytes.length;
          got += r.bytes.length;
          say("fetch", 0.9 + 0.08 * (got / total), `Fetching the model from ${name}: ${Math.round((100 * got) / total)}%`);
        }
        files.push({ name: f.name, data });
      }
      built = true;
      return { files, images: state.images, registered: state.registered, seconds: state.seconds, upright: !!state.upright,
        metresPerUnit: state.metresPerUnit || null, realPoints: state.realPoints || 0, realSpread: state.realSpread || null };
    } finally {
      // (stopped there too, or its files let go once fetched)
      if (!built) await ask(rig, `/api/model/cancel?id=${id}`, { method: "POST" }).catch(() => {});
      await ask(rig, `/api/model/finish?id=${id}`, { method: "POST" }).catch(() => {});
    }
  }

  // (ask, answer, saved, address: the link itself, for sign-remote.js too)
  global.ModelRemote = { canReach, computers, build, forget: () => (known = null), ask, answer, saved: savedComputers, address: rigAddress };
})(window);
