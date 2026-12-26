/**
 * sign-remote.js — Sign Reader's full translation (sign-translator.js) done by one of the user's own computers for this
 * device (the user, 2026-12-25: "Your computer does it when it can be reached. Otherwise the device does it by itself").
 * Over the same link as 3D Models' (model-remote.js: a saved computer, by its name or address, with its code where it asks
 * for one), to Hand Tracker or Sign Reader there (electron/remote-record.js signsApi, sign-host.js). This device finds the
 * hands, the face and the body, and sends only what's cut out round them, as small pictures: never the video.
 *
 *   SignRemote.canReach()              -> whether this device has that link (the apps; a website can't)
 *   await SignRemote.computers()       -> [{ rig, name, slow }]: the saved ones that translate, the quickest first
 *   await SignRemote.add(name, code)   -> { rig, name }: saved once it has answered; fails with what's wrong
 *   new SignRemote.There(rig, name)    // in place of SignTranslator.Here: open(say), add(cut), read(parts, onText), close();
 *                                      // fails with { lost: true } once the computer hasn't answered for a while
 */
(function (global) {
  const link = global.ModelRemote;
  if (!link) return;
  const RIGS = "hand-tracker-remote-computers";
  const SIZE = 112; // (sign-crops.js's)
  const BATCH = 12; // pictures sent at a time (a second of the video)
  const WAITING = 3; // batches on their way at most, before the video waits for them
  const POLL_MS = 600, AGAIN_MS = 2000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const canReach = () => link.canReach();
  const short = (host) => (/^[\d.]+$|^\[/.test(host) ? host : String(host || "").split(".")[0]); // ("pc.tailnet.ts.net": pc)

  async function look(label) {
    const rig = link.address(label), r = await link.ask(rig, "/api/signs/tools", { connectMs: 3000 });
    const t = r.status === 200 ? link.answer(r) : null;
    return { rig, status: r.status, name: short((t && t.host) || label), slow: !!(t && t.slow), can: !!t };
  }
  async function computers() {
    if (!canReach()) return [];
    const list = (await Promise.all(link.saved().map((label) => look(label).catch(() => null)))).filter((c) => c && c.can);
    // (one saved by its name and by its address: once)
    const names = new Set();
    return list.sort((a, b) => a.slow - b.slow).filter((c) => !names.has(c.name) && names.add(c.name)).map(({ rig, name, slow }) => ({ rig, name, slow }));
  }
  async function add(label, code = "") {
    label = String(label || "").trim().replace(/^https?:\/\//i, "").replace(/[/#?].*$/, "").toLowerCase();
    code = String(code || "").trim();
    if (!/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/.test(label)) throw new Error("That isn't a computer's name or address.");
    const rig = link.address(label), keyAt = `hand-tracker-remote-key:${rig}`, before = localStorage.getItem(keyAt);
    if (code) localStorage.setItem(keyAt, code);
    let c;
    try {
      c = await look(label);
      if (c.status === 401) throw new Error(code ? "That isn't its code." : "It asks for its code.");
      if (!c.can) throw new Error("Its app is an older one: update it first.");
    } catch (err) {
      if (code) before === null ? localStorage.removeItem(keyAt) : localStorage.setItem(keyAt, before);
      throw c ? err : new Error(`${label} doesn't answer. Is it on, with its app open and letting other devices use it?`);
    }
    const saved = link.saved();
    if (!saved.some((x) => link.address(x) === rig)) localStorage.setItem(RIGS, JSON.stringify([label, ...saved]));
    return { rig, name: c.name };
  }

  // Pictures of SIZE x SIZE, one under the other, as one JPEG: some 80 KB for a second of video. (The translator reads them
  // as well as the pictures themselves: tried down to 0.8.)
  let strip = null;
  async function packed(crops) {
    strip = strip || document.createElement("canvas");
    strip.width = SIZE;
    strip.height = SIZE * crops.length;
    const g = strip.getContext("2d"), all = g.createImageData(SIZE, strip.height), to = all.data;
    let at = 0;
    for (const c of crops) for (let i = 0; i < c.length; i += 3, at += 4) (to[at] = c[i]), (to[at + 1] = c[i + 1]), (to[at + 2] = c[i + 2]), (to[at + 3] = 255);
    g.putImageData(all, 0, 0);
    const blob = await new Promise((r) => strip.toBlob(r, "image/jpeg", 0.85));
    return new Uint8Array(await blob.arrayBuffer());
  }

  class There {
    constructor(rig, name = short(rig.replace(/:\d+$/, ""))) {
      this.rig = rig;
      this.name = name;
      this.by = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join(""); // (whose translation it is)
      this.numbers = new Map(); // a crop -> its number there
      this.crops = 0;
      this.pictures = 0; // (told there so far)
      this.batch = [];
      this.sending = Promise.resolve();
      this.waiting = 0;
      this.asked = 0; // (sentences asked for so far)
      this.closed = false;
    }
    // One request, again and again where the network fails ({ lost: true } in the end); what the computer says is wrong
    // isn't asked twice.
    async ask(path, options) {
      for (const since = performance.now(); ; ) {
        if (this.closed) throw Object.assign(new Error("Stopped."), { stopped: true });
        let r;
        try {
          r = await link.ask(this.rig, path, options);
        } catch (err) {
          if (performance.now() - since > global.SignRemote.patience) throw Object.assign(new Error(`${this.name} stopped answering.`), { lost: true });
          await sleep(AGAIN_MS);
          continue;
        }
        const answer = link.answer(r);
        if (answer.error) throw new Error(`${this.name}: ${answer.error}`); // (its translator's own trouble)
        return answer;
      }
    }
    async open(say = () => {}) {
      this.id = (await this.ask("/api/signs/start", { method: "POST", json: { by: this.by } })).id;
      if (this.closed) this.leave(); // (stopped before it had answered)
      for (;;) {
        const s = await this.ask(`/api/signs/state?id=${this.id}`);
        if (s.ready) return;
        say(s.getting ? `${this.name} is getting the translator: ${Math.round(s.getting * 100)}%` : `${this.name} is getting ready…`);
        await sleep(POLL_MS);
      }
    }
    number(crop, fresh) {
      if (crop === global.SignCrops.BLACK) return -1;
      if (!this.numbers.has(crop)) {
        this.numbers.set(crop, this.crops++);
        fresh.push(crop);
        if (this.numbers.size > 200) this.numbers.delete(this.numbers.keys().next().value);
      }
      return this.numbers.get(crop);
    }
    async add(cut) {
      if (this.failed) throw this.failed;
      this.batch.push(cut);
      if (this.batch.length === BATCH) this.flush();
      while (this.waiting > WAITING && !this.failed) await Promise.race([this.sending, sleep(50)]);
    }
    flush() {
      const list = this.batch.splice(0), fresh = [];
      if (!list.length) return this.sending;
      const first = this.crops, from = this.pictures;
      const pictures = list.map((p) => [this.number(p.face, fresh), this.number(p.left, fresh), this.number(p.right, fresh), ...Array.from(p.body, (v) => Math.round(v * 1e5) / 1e5)]);
      this.pictures += list.length;
      this.waiting++;
      this.sending = this.sending.then(async () => {
        if (this.failed) return;
        const jpeg = fresh.length ? await packed(fresh) : new Uint8Array(0);
        const head = new TextEncoder().encode(JSON.stringify({ from, first, crops: fresh.length, pictures }));
        const bytes = new Uint8Array(4 + head.length + jpeg.length);
        new DataView(bytes.buffer).setUint32(0, head.length, true);
        bytes.set(head, 4);
        bytes.set(jpeg, 4 + head.length);
        await this.ask(`/api/signs/add?id=${this.id}`, { method: "POST", bytes });
      }).catch((err) => (this.failed = this.failed || err)).finally(() => this.waiting--);
      return this.sending;
    }
    async read(parts, onText = () => {}) {
      await this.flush();
      if (this.failed) throw this.failed;
      const first = this.asked;
      this.asked += parts.length;
      await this.ask(`/api/signs/read?id=${this.id}`, { method: "POST", json: { first, parts } });
      const out = [];
      while (out.length < parts.length) {
        const s = await this.ask(`/api/signs/state?id=${this.id}`);
        for (const one of s.sentences.slice(first + out.length, first + parts.length)) {
          onText(out.length, one);
          out.push(one);
        }
        if (out.length < parts.length) await sleep(POLL_MS);
      }
      return out;
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.leave();
    }
    leave() {
      if (this.id) link.ask(this.rig, `/api/signs/finish?id=${this.id}`, { method: "POST" }).catch(() => {});
    }
  }

  // (patience: a request is sent again as Wi-Fi comes and goes; after this long without an answer, ms, the computer's lost)
  global.SignRemote = { canReach, computers, add, There, packed, patience: 90000 };
})(window);
