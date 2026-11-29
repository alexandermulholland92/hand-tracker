/**
 * cloudflare/call/home.js — Cluster Call's meeting point on hand-tracker.com, for calls with devices outside Tailscale
 * (the user, 2026-11-29: "Can you make cluster call work with a device outside the tailscale network?"). One "home" per
 * household (a Durable Object of its own, worker.js), which your devices find each other through; a call's pictures and
 * sound still go straight between the two devices (WebRTC), through Cloudflare's relay only when they can't reach each
 * other directly (its TURN service: worker.js's ice()).
 *
 * Who connects (a WebSocket each, its first message saying who it is: "hello"):
 *   member  one of your devices on Tailscale: knows the home's key (your devices pass it to each other over Tailscale)
 *   paired  one of your own devices without Tailscale, paired once with a pairing link (its own key, removable)
 *   pair    such a device pairing: a one-time code from one of your devices (10 minutes), then it's "paired"
 *   guest   someone you invited: an invite link (kept until you remove it)
 * Your devices (members and paired) see each other and the guests here, can call any of them, make and remove invite
 * links and pairing links. A guest sees only whether any of your devices rings for guests ("Ring for guests", each
 * device's own switch): its call (a "knock") rings each of those, and the first to answer sends it the call (an offer);
 * a guest can signal only within a call one of your devices is in with it, and gets the relay's credentials only then.
 * Each device is called by its own lasting id (dev), so a call goes on when a device connects again.
 *
 * Plain JavaScript, no Cloudflare: io (below) is the Durable Object (worker.js), or a stand-in on a computer for the
 * checks (scripts/fake-meet.js).
 *   const home = new Home(io);  await home.message(ws, text);  await home.closed(ws);
 * io: { sockets() -> [ws], att(ws) -> its attachment (an object) or null, setAtt(ws, a), send(ws, obj), close(ws, code,
 *       reason), storage: { get(k), put(k, v), delete(k), list({ prefix }) -> Map } (each async), ice() -> Promise of
 *       RTCIceServer[], now() -> ms, random(n) -> Uint8Array, sha256(text) -> Promise of hex }
 * A socket's attachment: { id, at } when accepted; after its hello: as, dev, name, os, ring (members and paired),
 * invite, from, said (guests).
 */

// (accept: a call answered, said at once, before its description is ready: the caller stops ringing and waits)
export const KINDS = new Set(["offer", "answer", "accept", "decline", "busy", "cancel", "hangup", "state", "join"]);
export const HOME_ID = /^[A-Za-z0-9_-]{16,43}$/;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const TEXT_MAX = 128 * 1024; // (a message: a call's description is a few kB)
const HELLO_MS = 15000; // (a connection that hasn't said who it is in this time is let go)
const PAIR_MS = 10 * 60 * 1000; // (a pairing link works this long, once)
const KNOCK_MS = 90 * 1000; // (a guest's call no one answered: forgotten after this)
const CALL_MS = 12 * 3600 * 1000; // (a call with a guest: forgotten after this)
const SOCKETS_MAX = 64, INVITES_MAX = 200, PAIRED_MAX = 32;
const PER_MINUTE = 240; // (messages from one connection)
const ICE_PER_HOUR = 30; // (relay credentials asked for by one connection)

const clip = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n) : "");

export function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// A call's signal, kept to what a signal has (as electron/cluster-call.js keeps one).
export function cleanSignal(s) {
  if (!s || typeof s !== "object" || !KINDS.has(s.kind) || !ID.test(String(s.call || ""))) return null;
  if (s.sdp !== undefined && (typeof s.sdp !== "string" || s.sdp.length > 100000)) return null;
  return {
    kind: s.kind,
    call: String(s.call),
    ...(typeof s.sdp === "string" ? { sdp: s.sdp } : {}),
    ...(s.state && typeof s.state === "object" ? { state: { muted: !!s.state.muted, camera: s.state.camera !== false } } : {}),
    ...(typeof s.video === "boolean" ? { video: s.video } : {}),
  };
}

export class Home {
  constructor(io) {
    this.io = io;
  }

  id(n) {
    return b64url(this.io.random(n));
  }

  // The connection for a device (by its lasting id), said hello.
  byDev(dev) {
    if (!ID.test(String(dev || ""))) return null;
    for (const ws of this.io.sockets()) {
      const a = this.io.att(ws);
      if (a && a.as && !a.gone && a.dev === dev) return ws;
    }
    return null;
  }

  reply(ws, m, body) {
    this.io.send(ws, { t: "re", rid: m && typeof m.rid === "number" ? m.rid : 0, ...body });
  }

  // Connections that haven't said who they are in time: let go.
  sweep(now) {
    for (const ws of this.io.sockets()) {
      const a = this.io.att(ws);
      if (a && !a.as && !a.gone && now - (a.at || 0) > HELLO_MS) this.io.close(ws, 4001, "Say hello first.");
    }
  }

  async message(ws, data) {
    const io = this.io;
    const a = io.att(ws);
    if (!a || a.gone) return;
    if (typeof data !== "string") return io.close(ws, 1003, "Text only.");
    if (data.length > TEXT_MAX) return io.close(ws, 1009, "Too big.");
    const now = io.now();
    if (!a.w || now - a.w > 60000) {
      a.w = now;
      a.n = 0;
    }
    if (++a.n > PER_MINUTE) return io.close(ws, 1008, "Too many messages.");
    io.setAtt(ws, a);
    this.sweep(now);
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (!m || typeof m !== "object" || typeof m.t !== "string") return;
    if (!a.as) return m.t === "hello" ? this.hello(ws, a, m) : io.close(ws, 4001, "Say hello first.");
    const yours = a.as === "member" || a.as === "paired";
    switch (m.t) {
      case "signal":
        return this.signal(ws, a, m);
      case "knock":
        return a.as === "guest" ? this.knock(ws, a, m) : this.reply(ws, m, { error: "Only a guest knocks." });
      case "unknock":
        return a.as === "guest" ? this.unknock(ws, a, m) : null;
      case "knock-reply":
        return yours ? this.knockReply(ws, a, m) : null;
      case "ice":
        return this.ice(ws, a, m);
      case "set":
        return this.set(ws, a, m);
      case "invite":
        return yours ? this.invite(ws, a, m) : this.reply(ws, m, { error: "Only your own devices." });
      case "uninvite":
        return yours ? this.uninvite(ws, a, m) : this.reply(ws, m, { error: "Only your own devices." });
      case "pair-code":
        return yours ? this.pairCode(ws, a, m) : this.reply(ws, m, { error: "Only your own devices." });
      case "unpair":
        return yours ? this.unpair(ws, a, m) : this.reply(ws, m, { error: "Only your own devices." });
      default:
        return this.reply(ws, m, { error: "Not something this does." });
    }
  }

  async hello(ws, a, m) {
    const io = this.io;
    const deny = (why) => {
      io.send(ws, { t: "denied", why });
      a.gone = true;
      io.setAtt(ws, a);
      io.close(ws, 4003, why);
    };
    const live = io.sockets().filter((s) => {
      const o = io.att(s);
      return o && o.as && !o.gone;
    }).length;
    if (live >= SOCKETS_MAX) return deny("full");
    const os = clip(m.os, 20);
    if (m.as === "member") {
      if (!KEY.test(String(m.key || "")) || !ID.test(String(m.device || ""))) return deny("key");
      const hash = await io.sha256(m.key);
      let home = await io.storage.get("home");
      if (!home) {
        if (m.create !== true) return deny("no-home");
        home = { keyHash: hash, created: io.now() };
        await io.storage.put("home", home);
      } else if (home.keyHash !== hash) return deny("key");
      Object.assign(a, { as: "member", dev: m.device, name: clip(m.name, 80) || "A device", os, ring: m.ring === true });
    } else if (m.as === "paired") {
      if (!ID.test(String(m.device || "")) || !KEY.test(String(m.key || ""))) return deny("paired");
      const rec = await io.storage.get(`paired:${m.device}`);
      if (!rec || rec.keyHash !== (await io.sha256(m.key))) return deny("paired");
      Object.assign(a, { as: "paired", dev: rec.id, name: rec.name, os, ring: m.ring === true });
    } else if (m.as === "pair") {
      if (!ID.test(String(m.code || ""))) return deny("code");
      const rec = await io.storage.get(`pair:${m.code}`);
      if (rec) await io.storage.delete(`pair:${m.code}`); // (once only)
      if (!rec || rec.expires < io.now()) return deny("code");
      if ((await io.storage.list({ prefix: "paired:" })).size >= PAIRED_MAX) return deny("full");
      const id = this.id(9), key = this.id(24);
      const name = clip(m.name, 80) || "A device";
      await io.storage.put(`paired:${id}`, { id, name, keyHash: await io.sha256(key), created: io.now() });
      io.send(ws, { t: "paired", device: id, key, name });
      Object.assign(a, { as: "paired", dev: id, name, os, ring: m.ring === true });
    } else if (m.as === "guest") {
      if (!ID.test(String(m.invite || "")) || !KEY.test(String(m.secret || "")) || !ID.test(String(m.device || ""))) return deny("invite");
      const rec = await io.storage.get(`invite:${m.invite}`);
      if (!rec || rec.secret !== m.secret) return deny("invite");
      // (its lasting id: one of this invite's, so a guest can't take another's place)
      Object.assign(a, { as: "guest", dev: `${rec.id}_${String(m.device).slice(0, 40)}`, name: rec.label, said: clip(m.name, 80), invite: rec.id, from: rec.from });
    } else return deny("who");
    // (the same device connected again, its network changed say: its older connection let go)
    for (const other of io.sockets()) {
      const o = io.att(other);
      if (other !== ws && o && o.as && !o.gone && o.dev === a.dev) {
        o.gone = true;
        io.setAtt(other, o);
        io.close(other, 4000, "Connected again elsewhere.");
      }
    }
    io.setAtt(ws, a);
    if (a.as === "guest") io.send(ws, { t: "welcome", me: { id: a.dev, as: "guest", name: a.said }, from: a.from, available: this.available() });
    else io.send(ws, { t: "welcome", me: { id: a.dev, as: a.as, name: a.name }, ...this.forOne(ws, await this.everything()) });
    await this.forget();
    await this.broadcast(ws);
  }

  // How many of your devices ring for guests now.
  available() {
    let n = 0;
    for (const ws of this.io.sockets()) {
      const a = this.io.att(ws);
      if (a && !a.gone && (a.as === "member" || a.as === "paired") && a.ring) n++;
    }
    return n;
  }

  // Who's here, the invites and the paired devices (each told to your devices, without themselves).
  async everything() {
    const io = this.io;
    const people = [], online = new Set();
    for (const ws of io.sockets()) {
      const a = io.att(ws);
      if (!a || !a.as || a.gone) continue;
      online.add(a.as === "guest" ? `i:${a.invite}` : `d:${a.dev}`);
      people.push({ ws, p: { id: a.dev, as: a.as, name: a.name, os: a.os || "", ring: !!a.ring, ...(a.as === "guest" ? { invite: a.invite, said: a.said || "" } : {}) } });
    }
    const invites = [...(await io.storage.list({ prefix: "invite:" })).values()]
      .map((r) => ({ id: r.id, label: r.label, from: r.from, secret: r.secret, created: r.created, online: online.has(`i:${r.id}`) }))
      .sort((x, y) => x.created - y.created);
    const paired = [...(await io.storage.list({ prefix: "paired:" })).values()]
      .map((r) => ({ id: r.id, name: r.name, created: r.created, online: online.has(`d:${r.id}`) }))
      .sort((x, y) => x.created - y.created);
    return { people, invites, paired };
  }

  forOne(ws, all) {
    return { people: all.people.filter((x) => x.ws !== ws).map((x) => x.p), invites: all.invites, paired: all.paired };
  }

  // Each connection told how things are now: your devices who's here, guests whether anyone rings for them.
  async broadcast(skip = null) {
    const io = this.io;
    const all = await this.everything();
    const n = this.available();
    for (const ws of io.sockets()) {
      const a = io.att(ws);
      if (!a || !a.as || a.gone || ws === skip) continue;
      if (a.as === "guest") io.send(ws, { t: "available", n });
      else io.send(ws, { t: "people", ...this.forOne(ws, all) });
    }
  }

  // Calls with guests long over, and pairing links not used in time: forgotten.
  async forget() {
    const io = this.io, now = io.now();
    for (const [k, r] of await io.storage.list({ prefix: "call:" })) {
      if (now - (r.at || 0) > (r.knock && !r.member ? KNOCK_MS : CALL_MS)) await io.storage.delete(k);
    }
    for (const [k, r] of await io.storage.list({ prefix: "pair:" })) if (r.expires < now) await io.storage.delete(k);
  }

  from(a) {
    return { id: a.dev, as: a.as, name: a.name, ...(a.as === "guest" ? { said: a.said || "" } : {}) };
  }

  async signal(ws, a, m) {
    const io = this.io;
    const s = cleanSignal(m.s);
    if (!s) return this.reply(ws, m, { error: "Not a call's signal." });
    const target = this.byDev(m.to);
    if (!target || target === ws) return this.reply(ws, m, { error: "gone" });
    const b = io.att(target);
    const key = `call:${s.call}`;
    let call = await io.storage.get(key);
    if (a.as === "guest") {
      // (a guest: only within a call one of your devices is in with it, and it never calls a device itself)
      if (!call || call.guest !== a.dev || call.member !== b.dev || s.kind === "offer") return this.reply(ws, m, { error: "Not in a call with that device." });
    } else if (b.as === "guest") {
      if (call && call.knock && call.guest === b.dev) {
        // (one of your devices answering a guest's call: "accept" at once, then its offer; the others stop ringing)
        if (call.member && call.member !== a.dev) return this.reply(ws, m, { error: "taken" });
        if (!call.member) {
          if (s.kind !== "offer" && s.kind !== "accept") return this.reply(ws, m, { error: "Answer the call first." });
          call.member = a.dev;
          call.at = io.now();
          await io.storage.put(key, call);
          for (const dev of call.ringing) {
            const r = dev !== a.dev && this.byDev(dev);
            if (r) io.send(r, { t: "taken", call: s.call, by: a.name });
          }
        }
      } else if (s.kind === "offer") {
        // (one of your devices calling a guest)
        call = { id: s.call, at: io.now(), guest: b.dev, member: a.dev, knock: false };
        await io.storage.put(key, call);
      } else if (!call || call.member !== a.dev || call.guest !== b.dev) return this.reply(ws, m, { error: "Not in a call with that guest." });
    }
    io.send(target, { t: "signal", from: this.from(a), s });
    if (call && ["hangup", "decline", "cancel", "busy"].includes(s.kind)) await io.storage.delete(key);
    return this.reply(ws, m, { ok: true });
  }

  // A guest calling: each of your devices with Ring for guests on rings.
  async knock(ws, a, m) {
    const io = this.io;
    if (!ID.test(String(m.call || ""))) return this.reply(ws, m, { error: "Which call?" });
    const ringing = [];
    for (const s of io.sockets()) {
      const o = io.att(s);
      if (o && !o.gone && (o.as === "member" || o.as === "paired") && o.ring) ringing.push(o.dev);
    }
    if (!ringing.length) return this.reply(ws, m, { error: "none" });
    await io.storage.put(`call:${m.call}`, { id: m.call, at: io.now(), guest: a.dev, member: null, knock: true, ringing, noes: [], busy: false });
    for (const dev of ringing) {
      const r = this.byDev(dev);
      if (r) io.send(r, { t: "knock", call: m.call, from: this.from(a), video: m.video !== false });
    }
    return this.reply(ws, m, { ok: true, n: ringing.length });
  }

  // The guest gave up before anyone answered.
  async unknock(ws, a, m) {
    const io = this.io;
    const key = `call:${String(m.call || "")}`;
    const call = await io.storage.get(key);
    if (!call || call.guest !== a.dev || !call.knock || call.member) return;
    await io.storage.delete(key);
    for (const dev of call.ringing) {
      const r = this.byDev(dev);
      if (r) io.send(r, { t: "signal", from: this.from(a), s: { kind: "cancel", call: call.id } });
    }
  }

  // One of your devices saying no to a guest's call (declined, or already in a call): when all have, the guest is told.
  async knockReply(ws, a, m) {
    const io = this.io;
    const key = `call:${String(m.call || "")}`;
    const call = await io.storage.get(key);
    if (!call || !call.knock || call.member || !call.ringing.includes(a.dev)) return;
    if (!call.noes.includes(a.dev)) call.noes.push(a.dev);
    if (m.reply === "busy") call.busy = true;
    await this.noes(key, call);
  }

  async noes(key, call) {
    const io = this.io;
    const still = call.ringing.filter((d) => !call.noes.includes(d) && this.byDev(d));
    if (still.length) return io.storage.put(key, call);
    await io.storage.delete(key);
    const g = this.byDev(call.guest);
    if (g) io.send(g, { t: "signal", from: { id: "", as: "home", name: "" }, s: { kind: call.busy ? "busy" : "decline", call: call.id } });
  }

  // The relay's credentials: for your devices any time; for a guest only within a call one of your devices is in with it.
  async ice(ws, a, m) {
    const io = this.io;
    if (a.as === "guest") {
      const call = await io.storage.get(`call:${String(m.call || "")}`);
      if (!call || call.guest !== a.dev || !call.member) return this.reply(ws, m, { error: "Not in a call." });
    }
    const now = io.now();
    if (!a.iw || now - a.iw > 3600 * 1000) {
      a.iw = now;
      a.ic = 0;
    }
    if (++a.ic > ICE_PER_HOUR) return this.reply(ws, m, { error: "Too many calls just now." });
    io.setAtt(ws, a);
    let servers, why = "";
    try {
      const got = await io.ice();
      servers = Array.isArray(got) ? got : got && got.servers;
      why = got && !Array.isArray(got) && got.why ? String(got.why).slice(0, 300) : "";
    } catch {
      servers = null;
    }
    // (relay: why the relay isn't among them, when Cloudflare turned its key down; for your own devices, not a guest)
    return this.reply(ws, m, { ok: true, servers: Array.isArray(servers) ? servers : [], ...(why && a.as !== "guest" ? { relay: why } : {}) });
  }

  async set(ws, a, m) {
    const io = this.io;
    if (a.as === "guest") {
      if (typeof m.name === "string") a.said = clip(m.name, 80);
    } else {
      if (typeof m.ring === "boolean") a.ring = m.ring;
      if (typeof m.name === "string" && clip(m.name, 80)) {
        a.name = clip(m.name, 80);
        if (a.as === "paired") {
          const rec = await io.storage.get(`paired:${a.dev}`);
          if (rec) await io.storage.put(`paired:${a.dev}`, { ...rec, name: a.name });
        }
      }
    }
    io.setAtt(ws, a);
    if (m.rid) this.reply(ws, m, { ok: true });
    await this.broadcast();
  }

  async invite(ws, a, m) {
    const io = this.io;
    const label = clip(m.label, 80), from = clip(m.from, 80);
    if (!label) return this.reply(ws, m, { error: "Who's it for?" });
    if ((await io.storage.list({ prefix: "invite:" })).size >= INVITES_MAX) return this.reply(ws, m, { error: "That's as many invites as a home keeps: remove some first." });
    const rec = { id: this.id(9), label, from: from || a.name, secret: this.id(18), created: io.now(), by: a.name };
    await io.storage.put(`invite:${rec.id}`, rec);
    this.reply(ws, m, { ok: true, invite: { id: rec.id, label: rec.label, from: rec.from, secret: rec.secret, created: rec.created } });
    await this.broadcast();
  }

  async uninvite(ws, a, m) {
    const io = this.io;
    const id = String(m.id || "");
    if (!ID.test(id)) return this.reply(ws, m, { error: "Which invite?" });
    await io.storage.delete(`invite:${id}`);
    for (const s of io.sockets()) {
      const o = io.att(s);
      if (o && o.as === "guest" && o.invite === id && !o.gone) {
        io.send(s, { t: "denied", why: "invite" });
        o.gone = true;
        io.setAtt(s, o);
        io.close(s, 4004, "This invite was removed.");
      }
    }
    this.reply(ws, m, { ok: true });
    await this.broadcast();
  }

  async pairCode(ws, a, m) {
    const io = this.io;
    const code = this.id(12);
    const expires = io.now() + PAIR_MS;
    await io.storage.put(`pair:${code}`, { expires, by: a.name });
    return this.reply(ws, m, { ok: true, code, expires });
  }

  async unpair(ws, a, m) {
    const io = this.io;
    const id = String(m.id || "");
    if (!ID.test(id)) return this.reply(ws, m, { error: "Which device?" });
    await io.storage.delete(`paired:${id}`);
    for (const s of io.sockets()) {
      const o = io.att(s);
      if (o && o.as === "paired" && o.dev === id && !o.gone) {
        io.send(s, { t: "denied", why: "paired" });
        o.gone = true;
        io.setAtt(s, o);
        io.close(s, 4004, "This device was removed.");
      }
    }
    this.reply(ws, m, { ok: true });
    await this.broadcast();
  }

  // A connection gone: a guest's call no one answered stops ringing; a device ringing for one counts as a no.
  async closed(ws) {
    const io = this.io;
    const a = io.att(ws);
    if (!a) return;
    const was = a.as && !a.gone ? a.as : null;
    a.gone = true;
    io.setAtt(ws, a);
    if (!was) return;
    for (const [key, call] of await io.storage.list({ prefix: "call:" })) {
      if (!call.knock || call.member) continue;
      if (call.guest === a.dev && was === "guest") {
        // (a guest whose page closed while it rang: unless it's back already, under its new connection)
        if (this.byDev(a.dev)) continue;
        await io.storage.delete(key);
        for (const dev of call.ringing) {
          const r = this.byDev(dev);
          if (r) io.send(r, { t: "signal", from: this.from(a), s: { kind: "cancel", call: call.id } });
        }
      } else if (call.ringing.includes(a.dev) && !this.byDev(a.dev)) {
        if (!call.noes.includes(a.dev)) call.noes.push(a.dev);
        await this.noes(key, call);
      }
    }
    await this.broadcast(ws);
  }
}
