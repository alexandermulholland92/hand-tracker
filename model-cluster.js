/**
 * model-cluster.js — a 3D model built through Cluster (the user, 2026-12-02: "Both": the pictures go to the computer
 * that builds with COLMAP + OpenMVS "straight ... when it can be reached, through Cluster otherwise (the website always
 * through Cluster)"): a job of kind "model" (cluster/node/modules/jobs.py) on the device that keeps Cluster's job list,
 * one zip of the pictures (0001.jpg... and a depth camera's depth for some: 0001.bin + 0001.json, its real size), which a
 * member with COLMAP and OpenMVS takes (this PC), its model's files then fetched from the job's results.
 * It reaches Cluster as Cluster's own page does (cluster.js): on hand-tracker.com through the device chosen there ("Use
 * from hand-tracker.com", its HTTPS address remembered as cluster.via), on a phone through the app's Cluster plugin, on a
 * computer through the app's own (desktop.cluster).
 *
 *   await ModelCluster.ready()  -> { ok, why, home, builders: [names] }   (asked a few seconds at most; kept a minute)
 *   await ModelCluster.build(shots, { onProgress, stopped })
 *        -> { files: [{ name, data }], images, registered, seconds, upright, metresPerUnit, realPoints, realSpread }
 */

(function (global) {
  const desktop = global.desktop || null;
  const cap = global.Capacitor;
  const native = !!(cap && (cap.isNativePlatform ? cap.isNativePlatform() : cap.platform && cap.platform !== "web"));
  const phone = native && cap.Plugins && cap.Plugins.Cluster ? cap.Plugins.Cluster : null;
  const POLL_MS = 4000;

  // ----- One request to a device of Cluster: { json, bytes, timeoutMs } -> { status, ...its JSON } or { status, bytes } -----
  function via() {
    try {
      let v = (localStorage.getItem("cluster.via") || "").trim().replace(/^https:\/\//i, "").replace(/\/+$/, "");
      if (!/^[A-Za-z0-9.-]{1,200}(:\d{1,5})?$/.test(v)) return "";
      return /:\d+$/.test(v) ? v : `${v}:47835`;
    } catch {
      return "";
    }
  }
  function base64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function ask(target, method, path, { json, bytes, timeoutMs = 15000 } = {}) {
    if (desktop && desktop.cluster) {
      if (path === "/api/action") return desktop.cluster.action({ target, ...json });
      if (/^\/api\/jobs\/upload\?/.test(path)) return desktop.cluster.uploadPiece({ target, path, data: bytes });
      if (/^\/api\/jobs\/result-file\?/.test(path)) {
        const r = await desktop.cluster.resultPiece({ target, path });
        return r.bytes ? { status: r.status, bytes: new Uint8Array(r.bytes) } : r;
      }
      throw new Error("Not a request this page makes.");
    }
    if (phone) {
      try {
        const a = await phone.request({ target, method, path, ...(json !== undefined ? { body: JSON.stringify(json) } : {}), ...(bytes ? { data: base64(bytes) } : {}), timeoutMs });
        if (String(a.type || "").startsWith("application/json")) return { status: a.status, ...JSON.parse(a.body || "{}") };
        return { status: a.status, bytes: Uint8Array.from(atob(a.data || ""), (c) => c.charCodeAt(0)) };
      } catch (e) {
        return { status: 0, error: (e && e.message) || String(e) };
      }
    }
    const v = via();
    if (!v) return { status: 0, error: "On hand-tracker.com, Cluster works through one of your devices: open Cluster on this site once and pick the device it goes through." };
    const headers = { "X-HT-Cluster": "1", ...(target && target !== v ? { "X-HT-Cluster-To": target } : {}) };
    if (json !== undefined) headers["Content-Type"] = "application/json";
    else if (bytes) headers["Content-Type"] = "application/octet-stream";
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(`https://${v}${path}`, { method, headers, body: json !== undefined ? JSON.stringify(json) : bytes || undefined, signal: ctl.signal, cache: "no-store", credentials: "omit" });
      if ((r.headers.get("Content-Type") || "").startsWith("application/json")) return { status: r.status, ...(await r.json().catch(() => ({ error: "Its answer wasn't readable." }))) };
      return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
    } catch (e) {
      return { status: 0, error: e && e.name === "AbortError" ? "No answer" : (e && e.message) || String(e) };
    } finally {
      clearTimeout(timer);
    }
  }
  const action = (target, act, args, timeoutMs) => ask(target, "POST", "/api/action", { json: { module: "jobs", action: act, args: args || {} }, timeoutMs });

  // ----- Which devices: Cluster's own list of them, each one's jobs module (keeps the list? builds models?) -----
  async function devices() {
    if (desktop && desktop.cluster) {
      const l = await desktop.cluster.list();
      return (l.nodes || []).filter((n) => n.answering).map((n) => ({ name: n.name, target: n.target, node: n.node }));
    }
    let targets = [];
    if (phone) {
      try {
        targets = Object.values(JSON.parse(localStorage.getItem("clusterPis") || "{}") || {}).map((k) => k && k.target).filter(Boolean);
      } catch {}
      if (!targets.length) targets = ["pi"];
      // (and Cluster's other computers, as the devices this app knows list them: a computer that builds models was
      // never asked from a phone, so building through Cluster stayed greyed out (the user, 2026-12-05: "my computer isn't
      // showing up as an option, it's cluster choice is greyed out"); phones, which don't build, left out)
      const lists = await Promise.all(targets.map((t) => ask(t, "GET", "/api/peers", { timeoutMs: 8000 })));
      for (const l of lists) for (const p of l.peers || []) if (p && p.online && p.ip && !p.phone) targets.push(String(p.ip));
    } else {
      const v = via();
      if (!v) return [];
      const p = await ask(v, "GET", "/api/peers", { timeoutMs: 8000 });
      targets = [v, ...((p.peers || []).filter((x) => x.online && x.ip).map((x) => String(x.ip)))];
    }
    const got = await Promise.all([...new Set(targets)].map(async (t) => [t, await ask(t, "GET", "/api/node", { timeoutMs: 6000 })]));
    const named = new Set(); // (one device reached two ways, by name and by its address, counted once)
    return got.filter(([, a]) => a.status === 200 && a.name && Array.isArray(a.modules) && !named.has(a.name) && named.add(a.name)).map(([target, a]) => ({ name: a.name, target, node: a }));
  }
  const jobsOf = (node) => ((node && node.modules) || []).find((m) => m.name === "jobs") || null;

  let known = null;
  async function ready() {
    if (!(desktop && desktop.cluster) && !phone && !via()) return { ok: false, why: "", builders: [] };
    if (known && Date.now() - known.at < 60000) return known.answer;
    let answer;
    try {
      const list = await devices();
      if (!list.length) {
        known = { at: Date.now(), answer: { ok: false, why: "", builders: [] } }; // (no Cluster here: not offered at all)
        return known.answer;
      }
      const home = list.find((d) => { const j = jobsOf(d.node); return j && j.on && j.status && j.status.home; });
      const builders = list.filter((d) => { const j = jobsOf(d.node); return j && j.on && j.status && j.status.photogrammetry && j.status.taking !== false; }).map((d) => d.name);
      answer = !home ? { ok: false, why: "no device keeps Cluster's job list", builders }
        : !builders.length ? { ok: false, why: "no computer in Cluster has COLMAP and OpenMVS (build a model once in Hand Tracker on it)", builders }
          : { ok: true, why: "", home: { name: home.name, target: home.target }, builders };
    } catch (e) {
      answer = { ok: false, why: `Cluster didn't answer (${e.message || e})`, builders: [] };
    }
    known = { at: Date.now(), answer };
    return answer;
  }

  // ----- The pictures as one zip (stored: JPEGs don't pack smaller) -----
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  function zip(files) {
    const parts = [], central = [];
    let at = 0;
    for (const f of files) {
      const name = new TextEncoder().encode(f.name), data = f.data, crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true);
      h.setUint16(4, 20, true);
      h.setUint32(14, crc, true);
      h.setUint32(18, data.length, true);
      h.setUint32(22, data.length, true);
      h.setUint16(26, name.length, true);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true);
      c.setUint32(24, data.length, true);
      c.setUint16(28, name.length, true);
      c.setUint32(42, at, true);
      parts.push(new Uint8Array(h.buffer), name, data);
      central.push(new Uint8Array(c.buffer), name);
      at += 30 + name.length + data.length;
    }
    const size = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, at, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of all) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  async function build(shots, { onProgress = () => {}, stopped = () => false } = {}) {
    if (!shots || shots.length < 3) throw new Error("A model needs pictures first: 40 or more, all round the object.");
    known = null;
    const r = await ready();
    if (!r.ok) throw new Error(`It can't be built through Cluster: ${r.why}.`);
    const home = r.home.target;
    const say = (stage, progress, message) => onProgress({ stage, progress, message });
    say("send", 0, "Packing the pictures…");
    const files = [];
    for (const [i, s] of shots.entries()) {
      const n = String(i + 1).padStart(4, "0");
      files.push({ name: `${n}.jpg`, data: new Uint8Array(await s.blob.arrayBuffer()) });
      const d = s.depth;
      if (d && d.data && d.w && d.h) {
        files.push({ name: `${n}.bin`, data: new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.byteLength) });
        files.push({ name: `${n}.json`, data: new TextEncoder().encode(JSON.stringify({ w: d.w, h: d.h, colourW: s.width, colourH: s.height })) });
      }
    }
    const packed = zip(files);
    const made = await action(home, "create", { kind: "model", title: `3D model (${shots.length} pictures)`, files: [{ name: "pictures.zip", size: packed.length, upload: true }] }, 30000);
    if (made.status !== 200 || !made.ok) throw new Error(made.error || `Cluster answered ${made.status}.`);
    const job = made.job;
    let finished = false;
    try {
      const PIECE = phone ? 2 << 20 : 8 << 20;
      for (let at = 0; at < packed.length; at += PIECE) {
        if (stopped()) throw new Error("Stopped.");
        const piece = packed.subarray(at, Math.min(packed.length, at + PIECE));
        const last = at + piece.length >= packed.length ? 1 : 0;
        const a = await ask(home, "PUT", `/api/jobs/upload?job=${encodeURIComponent(job)}&name=pictures.zip&at=${at}&last=${last}`, { bytes: piece, timeoutMs: 120000 });
        if (a.status !== 200) throw new Error(`The pictures didn't all go: ${a.error || `it answered ${a.status}`}.`);
        say("send", 0.08 * Math.min(1, (at + piece.length) / packed.length), `Sending the pictures through Cluster: ${Math.round((100 * (at + piece.length)) / packed.length)}%`);
      }
      const go = await action(home, "start", { job }, 30000);
      if (go.status !== 200 || !go.ok) throw new Error(go.error || "The job didn't start.");
      // Its progress (the member building it says how far it is), until it's done
      let item = null;
      for (;;) {
        if (stopped()) throw new Error("Stopped.");
        await new Promise((res) => setTimeout(res, POLL_MS));
        const a = await action(home, "items", { job });
        if (a.status !== 200 || !a.ok) continue;
        item = (a.job.items || [])[0] || null;
        const state = a.job.state;
        if (state === "failed" || (item && item.state === "failed")) throw new Error(item && item.error ? item.error : "Cluster's job didn't work.");
        if (state === "stopped") throw new Error("Stopped.");
        const by = item && item.worker ? ` on ${item.worker}` : "";
        if (state === "done") break;
        say("build", 0.08 + 0.82 * Math.max(0, Math.min(1, (item && item.progress) || 0)), item && item.state === "running" ? `Building${by}: ${Math.round(100 * (item.progress || 0))}%` : "Waiting for a computer with COLMAP and OpenMVS to take it…");
      }
      // Its model's files, a piece at a time
      const res = await action(home, "results", { job }, 30000);
      const list = (res.files || []).filter((f) => /^[^/]+\.(obj|mtl|png|jpe?g|json)$/i.test(f.path));
      const total = list.reduce((n, f) => n + f.size, 0) || 1;
      let got = 0;
      const out = [];
      let meta = {};
      for (const f of list) {
        const data = new Uint8Array(f.size);
        for (let at = 0; at < f.size; ) {
          if (stopped()) throw new Error("Stopped.");
          const p = await ask(home, "GET", `/api/jobs/result-file?job=${encodeURIComponent(job)}&path=${encodeURIComponent(f.path)}&at=${at}`, { timeoutMs: 120000 });
          if (p.status !== 200 || !p.bytes || !p.bytes.length) throw new Error(`The model didn't come back whole: ${p.error || `it answered ${p.status}`}.`);
          data.set(p.bytes.subarray(0, f.size - at), at);
          at += p.bytes.length;
          got += p.bytes.length;
          say("fetch", 0.9 + 0.08 * (got / total), `Fetching the model through Cluster: ${Math.round((100 * got) / total)}%`);
        }
        if (f.path === "model.json") meta = JSON.parse(new TextDecoder().decode(data));
        else out.push({ name: f.path, data });
      }
      finished = true;
      return { files: out, images: meta.images || shots.length, registered: meta.registered || shots.length, seconds: meta.seconds || 0, upright: !!meta.upright,
        metresPerUnit: meta.metresPerUnit || null, realPoints: meta.realPoints || 0, realSpread: meta.realSpread || null, by: item && item.worker };
    } finally {
      // (its job taken off the list once its model's here, or stopped and taken off when it wasn't)
      if (!finished) await action(home, "stop", { job }).catch(() => {});
      await action(home, "remove", { job }).catch(() => {});
    }
  }

  global.ModelCluster = { ready, build, forget: () => (known = null), _zip: zip };
})(window);
