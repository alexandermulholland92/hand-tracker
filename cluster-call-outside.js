/**
 * cluster-call-outside.js — Cluster Call with devices outside Tailscale (the user, 2026-11-29: "Can you make cluster call
 * work with a device outside the tailscale network?"): each device's connections to the meeting point on hand-tracker.com
 * (cloudflare/call/home.js says what's said there). The same file in a page (the website, an iPhone's app) and in a
 * computer's app (electron/cluster-call.js, Node's own WebSocket); a phone's Android app has its own (OutsideLink.java).
 *
 *   ClusterCallOutside.connect({ url, home, hello: () => ({ as, ... }), on: { welcome, people, available, signal,
 *     knock, taken, paired, state } }) -> a link: request(t, fields), signal(to, s), knock(call, video), unknock(call),
 *     knockReply(call, reply), ice(call), set(fields), close(), state
 *   new ClusterCallOutside.Manager({ url, store, me, onSignal, onChange }): all of one device's links —
 *     its home (a member: one of your devices on Tailscale, with the home's key; or paired: one of yours without), and
 *     each invite it was given by someone else (as their guest) — what it keeps (store.get() / store.set(obj)), and the
 *     page's actions (do(action, args)). A signal from outside comes with from.address "o:<link>:<device's id>"; send()
 *     takes one, so the page calls an outside device as any other.
 *   ClusterCallOutside.parse(text) -> { kind: "guest", home, invite, secret } | { kind: "pair", home, code } | null
 *   ClusterCallOutside.inviteLink(home, invite), pairLink(home, code), newHome() -> { id, key }, newId(bytes)
 */
(function (global) {
  const SITE = "https://hand-tracker.com";
  const URL_DEFAULT = "wss://hand-tracker.com/call/ws";
  const PING_MS = 25000, PONG_MS = 15000, REQUEST_MS = 12000;
  const ID = /^[A-Za-z0-9_-]{8,64}$/;
  const HOME = /^[A-Za-z0-9_-]{16,43}$/;

  function newId(bytes = 12) {
    const b = new Uint8Array(bytes);
    crypto.getRandomValues(b);
    let s = "";
    for (const x of b) s += String.fromCharCode(x);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  const newHome = () => ({ id: newId(16), key: newId(32) });
  const inviteLink = (home, inv) => `${SITE}/cluster-call.html#guest=${home}.${inv.id}.${inv.secret}`;
  const pairLink = (home, code) => `${SITE}/cluster-call.html#pair=${home}.${code}`;

  // An invite link or a pairing link (the whole link, or what follows its #).
  function parse(text) {
    const t = String(text || "").trim();
    let m = /(?:^|[#&?\s])guest=([A-Za-z0-9_-]{16,43})\.([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})/.exec(t);
    if (m) return { kind: "guest", home: m[1], invite: m[2], secret: m[3] };
    m = /(?:^|[#&?\s])pair=([A-Za-z0-9_-]{16,43})\.([A-Za-z0-9_-]{8,64})/.exec(t);
    if (m) return { kind: "pair", home: m[1], code: m[2] };
    return null;
  }

  // ---------- one connection, kept going ----------
  function connect({ url = URL_DEFAULT, home, hello, on = {}, WebSocket: WS = global.WebSocket }) {
    let ws = null, rid = 0, wait = 1000, stopped = false, timer = null, pingTimer = null, pongTimer = null;
    const pending = new Map();
    const link = { state: "connecting", why: "", me: null };
    const emit = (name, ...args) => {
      try {
        if (on[name]) on[name](...args);
      } catch (e) {
        if (global.console) console.error("cluster-call-outside:", e);
      }
    };
    const setState = (st, why = "") => {
      if (link.state === st && link.why === why) return;
      link.state = st;
      link.why = why;
      emit("state", st, why);
    };
    function failAll(why) {
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.resolve({ error: why });
      }
      pending.clear();
    }
    function open() {
      if (stopped) return;
      clearTimeout(timer);
      setState("connecting");
      let sock;
      try {
        sock = new WS(`${url}?home=${encodeURIComponent(home)}`);
      } catch (e) {
        return again(e.message);
      }
      ws = sock;
      let denied = false;
      sock.onopen = () => {
        if (ws !== sock) return;
        sock.send(JSON.stringify({ t: "hello", v: 1, ...hello() }));
        ping();
      };
      sock.onmessage = (e) => {
        if (ws !== sock) return;
        clearTimeout(pongTimer);
        const text = typeof e.data === "string" ? e.data : "";
        if (text === "pong") return;
        let m;
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        if (!m || typeof m !== "object") return;
        if (m.t === "re") {
          const p = pending.get(m.rid);
          if (p) {
            pending.delete(m.rid);
            clearTimeout(p.timer);
            p.resolve(m);
          }
          return;
        }
        if (m.t === "welcome") {
          wait = 1000;
          link.me = m.me || null;
          setState("open");
          return emit("welcome", m);
        }
        if (m.t === "denied") {
          denied = true;
          setState("denied", String(m.why || ""));
          return;
        }
        if (m.t === "people") return emit("people", m);
        if (m.t === "available") return emit("available", Number(m.n) || 0);
        if (m.t === "signal" && m.from && m.s) return emit("signal", m.from, m.s);
        if (m.t === "knock" && m.from) return emit("knock", m.from, String(m.call || ""), m.video !== false);
        if (m.t === "taken") return emit("taken", String(m.call || ""), String(m.by || ""));
        if (m.t === "paired") return emit("paired", { device: m.device, key: m.key, name: m.name });
      };
      sock.onclose = () => {
        if (ws !== sock) return;
        ws = null;
        clearTimeout(pingTimer);
        clearTimeout(pongTimer);
        failAll("The connection to hand-tracker.com was lost.");
        // (turned away: not again, unless it's that the home is full just now)
        if (denied && link.why !== "full") return;
        again(denied ? "full" : "");
      };
      sock.onerror = () => {};
    }
    function again(why) {
      if (stopped) return;
      setState("closed", why || "");
      timer = setTimeout(open, wait);
      wait = Math.min(30000, wait * 2);
    }
    // (a "ping" every 25 s, answered "pong" by Cloudflare; no answer in 15 s, and the connection's gone: again)
    function ping() {
      clearTimeout(pingTimer);
      pingTimer = setTimeout(() => {
        const sock = ws;
        if (!sock || sock.readyState !== 1) return;
        try {
          sock.send("ping");
        } catch {}
        clearTimeout(pongTimer);
        pongTimer = setTimeout(() => {
          if (ws === sock) {
            try {
              sock.close();
            } catch {}
            if (ws === sock) sock.onclose();
          }
        }, PONG_MS);
        ping();
      }, PING_MS);
    }
    function request(t, fields = {}, ms = REQUEST_MS) {
      return new Promise((resolve) => {
        if (!ws || ws.readyState !== 1 || link.state !== "open") return resolve({ error: "Not connected to hand-tracker.com just now." });
        const id = ++rid;
        const p = { resolve, timer: setTimeout(() => {
          pending.delete(id);
          resolve({ error: "hand-tracker.com didn't answer." });
        }, ms) };
        pending.set(id, p);
        try {
          ws.send(JSON.stringify({ t, rid: id, ...fields }));
        } catch (e) {
          pending.delete(id);
          clearTimeout(p.timer);
          resolve({ error: e.message });
        }
      });
    }
    function tell(t, fields = {}) {
      if (ws && ws.readyState === 1) {
        try {
          ws.send(JSON.stringify({ t, ...fields }));
        } catch {}
      }
    }
    Object.assign(link, {
      request,
      signal: (to, s) => request("signal", { to, s }),
      knock: (call, video) => request("knock", { call, video }),
      unknock: (call) => tell("unknock", { call }),
      knockReply: (call, reply) => tell("knock-reply", { call, reply }),
      ice: async (call) => {
        const r = await request("ice", { call });
        return r && !r.error && Array.isArray(r.servers) ? r.servers : null;
      },
      set: (fields) => tell("set", fields),
      again: () => {
        if (stopped) return;
        wait = 1000;
        if (ws) {
          try {
            ws.close();
          } catch {}
        } else open();
      },
      close() {
        stopped = true;
        clearTimeout(timer);
        clearTimeout(pingTimer);
        clearTimeout(pongTimer);
        failAll("Closed.");
        const s = ws;
        ws = null;
        if (s) {
          try {
            s.close();
          } catch {}
        }
        setState("closed", "stopped");
      },
    });
    open();
    return link;
  }

  // ---------- one device's links ----------
  const WHY = {
    key: "hand-tracker.com doesn't know this home's key: it may have been set up again on another of your devices.",
    "no-home": "Your home on hand-tracker.com isn't there.",
    paired: "This device was removed from your devices (or its pairing isn't known there any more).",
    code: "That pairing link has been used already, or its 10 minutes are up: make a new one.",
    invite: "This invite link has been removed.",
    full: "Too many devices are connected to this home just now.",
    who: "hand-tracker.com didn't take this device.",
  };

  class Manager {
    constructor({ url = URL_DEFAULT, store, me = () => ({}), onSignal = () => {}, onChange = () => {}, WebSocket: WS = global.WebSocket } = {}) {
      Object.assign(this, { url, store, me, onSignal, onChange, WS });
      this.links = new Map(); // key -> { link, kind: "home" | "guest", invite?, info }
      this.homeInfo = { people: [], invites: [], paired: [] };
      this.lastError = "";
      this.pairing = null;
    }

    saved() {
      const s = (this.store && this.store.get()) || {};
      return { home: null, device: null, ring: false, paired: null, invites: [], guestDevice: null, ...s };
    }
    save(change) {
      const s = { ...this.saved(), ...change };
      if (this.store) this.store.set(s);
      return s;
    }
    changed() {
      try {
        this.onChange(this.status());
      } catch {}
    }

    start() {
      const s = this.saved();
      if (!s.device) this.save({ device: newId(12) });
      if (!s.guestDevice) this.save({ guestDevice: newId(12) });
      this.sync();
    }

    // The links there should be, from what's kept: started or stopped to match.
    sync() {
      const s = this.saved();
      const want = new Map();
      if (s.home && HOME.test(s.home.id)) want.set("h", { kind: "home", as: "member", home: s.home.id });
      else if (s.paired && HOME.test(s.paired.home)) want.set("h", { kind: "home", as: "paired", home: s.paired.home });
      for (const inv of s.invites || []) if (inv && HOME.test(inv.home) && ID.test(inv.invite)) want.set(`g-${inv.invite}`, { kind: "guest", home: inv.home, invite: inv });
      for (const [key, l] of this.links) {
        const w = want.get(key);
        if (!w || w.home !== l.home || w.as !== l.as) {
          l.link.close();
          this.links.delete(key);
        }
      }
      for (const [key, w] of want) if (!this.links.has(key)) this.open(key, w);
      this.changed();
    }

    open(key, w) {
      const entry = { ...w, info: {}, state: "connecting", why: "" };
      const address = (dev) => `o:${key}:${dev}`;
      const from = (f) => ({ address: address(f.id), name: f.as === "guest" ? (f.said && f.said !== f.name ? `${f.name} (${f.said})` : f.name) : f.name || "A device", as: f.as, outside: true });
      entry.link = connect({
        url: this.url,
        home: w.home,
        WebSocket: this.WS,
        hello: () => {
          const s = this.saved(), me = this.me() || {};
          // (a guest: named as the invite named them, and what they typed as their name, if anything: not the device's name)
          if (w.kind === "guest") return { as: "guest", invite: w.invite.invite, secret: w.invite.secret, device: s.guestDevice, name: s.guestName || "" };
          if (w.as === "member") return { as: "member", key: s.home.key, device: s.device, name: me.name || "", os: me.os || "", ring: !!s.ring, create: !!s.home.create };
          return { as: "paired", device: s.paired.device, key: s.paired.key, os: me.os || "", ring: !!s.ring };
        },
        on: {
          state: (st, why) => {
            entry.state = st;
            entry.why = why;
            if (st === "denied" && w.kind === "home" && w.as === "member" && why === "key") this.lastError = WHY.key;
            this.changed();
          },
          welcome: (m) => {
            entry.info = m;
            if (w.kind === "home" && w.as === "member" && this.saved().home.create) this.save({ home: { id: w.home, key: this.saved().home.key } });
            if (w.kind === "guest" && m.from) this.rememberInvite(w.invite.invite, { from: m.from });
            this.changed();
          },
          people: (m) => {
            entry.info = { ...entry.info, people: m.people, invites: m.invites, paired: m.paired };
            this.changed();
          },
          available: (n) => {
            entry.info = { ...entry.info, available: n };
            this.changed();
          },
          signal: (f, s) => this.onSignal({ ...s, from: from(f) }),
          knock: (f, call, video) => this.onSignal({ kind: "knock", call, video, from: from(f) }),
          taken: (call, by) => this.onSignal({ kind: "taken", call, by, from: { address: address(""), name: by, outside: true } }),
          paired: () => {},
        },
      });
      this.links.set(key, entry);
    }

    rememberInvite(id, change) {
      const s = this.saved();
      const invites = (s.invites || []).map((i) => (i.invite === id ? { ...i, ...change } : i));
      this.save({ invites });
    }

    // How it is: this device's home (and who's there), the invites it holds as a guest, and why not, where not.
    status() {
      const s = this.saved();
      const h = this.links.get("h");
      const info = (h && h.info) || {};
      return {
        url: this.url,
        mode: s.home ? "member" : s.paired ? "paired" : "none",
        home: s.home ? s.home.id : s.paired ? s.paired.home : null,
        state: h ? h.state : "off",
        why: h ? h.state === "denied" ? WHY[h.why] || h.why : h.why === "full" ? WHY.full : "" : "",
        me: info.me || null,
        ring: !!s.ring,
        name: s.paired ? s.paired.name : null,
        people: (info.people || []).map((p) => ({ ...p, address: `o:h:${p.id}` })),
        invites: (info.invites || []).map((i) => ({ ...i, link: inviteLink(s.home ? s.home.id : s.paired.home, i) })),
        paired: info.paired || [],
        pairing: this.pairing,
        guestName: s.guestName || "",
        guestOf: (s.invites || []).map((i) => {
          const l = this.links.get(`g-${i.invite}`);
          return { key: `g-${i.invite}`, home: i.home, invite: i.invite, from: i.from || "", state: l ? l.state : "off",
            why: l && l.state === "denied" ? WHY[l.why] || l.why : "", available: l && l.info ? Number(l.info.available) || 0 : 0 };
        }),
        error: this.lastError,
      };
    }

    // The page's actions.
    async do(action, a = {}) {
      const s = this.saved();
      const h = this.links.get("h");
      const ask = async (t, fields) => {
        if (!h) return { error: "This device isn't set up for calls from outside Tailscale yet." };
        const r = await h.link.request(t, fields);
        return r || { error: "No answer." };
      };
      switch (action) {
        case "home": {
          // (a member's home: found on another of your devices over Tailscale, or made here: a.create)
          if (!a.id || !a.key || !HOME.test(a.id)) return { error: "Not a home." };
          this.lastError = "";
          this.save({ home: { id: a.id, key: a.key, ...(a.create ? { create: true } : {}) }, paired: null });
          this.sync();
          return { ok: true };
        }
        case "ring":
          this.save({ ring: !!a.on });
          if (h) h.link.set({ ring: !!a.on });
          this.changed();
          return { ok: true };
        case "invite": {
          const r = await ask("invite", { label: a.label, from: a.from });
          if (r.invite) return { ok: true, invite: r.invite, link: inviteLink(this.status().home, r.invite) };
          return r;
        }
        case "uninvite":
          return ask("uninvite", { id: a.id });
        case "pair-code": {
          const r = await ask("pair-code", {});
          if (!r.code) return r;
          this.pairing = { link: pairLink(this.status().home, r.code), expires: r.expires };
          this.changed();
          return { ok: true, ...this.pairing };
        }
        case "unpair":
          return ask("unpair", { id: a.id });
        case "name":
          if (h) h.link.set({ name: String(a.name || "") });
          if (s.paired) this.save({ paired: { ...s.paired, name: String(a.name || "").slice(0, 80) } });
          this.changed();
          return { ok: true };
        case "guest-name":
          this.save({ guestName: String(a.name || "").slice(0, 80) });
          for (const [, l] of this.links) if (l.kind === "guest") l.link.set({ name: String(a.name || "") });
          this.changed();
          return { ok: true };
        case "link": {
          // (an invite link or a pairing link, pasted or opened)
          const p = parse(a.text);
          if (!p) return { error: "That isn't a Cluster Call invite link or pairing link." };
          if (p.kind === "guest") {
            if (s.home && s.home.id === p.home) return { error: "That's an invite to your own home: send it to the person it's for." };
            const invites = (s.invites || []).filter((i) => i.invite !== p.invite);
            invites.push({ home: p.home, invite: p.invite, secret: p.secret, from: "", added: Date.now() });
            this.save({ invites });
            this.sync();
            return { ok: true, kind: "guest", key: `g-${p.invite}` };
          }
          if (s.home) return { error: "This device is already one of your devices on Tailscale: it doesn't need pairing." };
          return this.pairWith(p, String(a.name || (this.me() || {}).name || "").slice(0, 80));
        }
        case "forget-invite": {
          const invites = (s.invites || []).filter((i) => `g-${i.invite}` !== a.key);
          this.save({ invites });
          this.sync();
          return { ok: true };
        }
        case "leave": {
          // (a paired device leaving your home here: removed there too)
          if (s.paired && h && h.state === "open") await h.link.request("unpair", { id: s.paired.device });
          this.save({ paired: null });
          this.sync();
          return { ok: true };
        }
        default:
          return { error: `Not something this does (${action}).` };
      }
    }

    // Pairing: a connection of its own with the one-time code; once paired, this device's own key is kept.
    pairWith(p, name) {
      return new Promise((resolve) => {
        let done = false;
        const finish = (r) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          l.close();
          resolve(r);
        };
        const timer = setTimeout(() => finish({ error: "hand-tracker.com didn't answer." }), 20000);
        const me = this.me() || {};
        const l = connect({
          url: this.url,
          home: p.home,
          WebSocket: this.WS,
          hello: () => ({ as: "pair", code: p.code, name: name || me.name || "", os: me.os || "", ring: !!this.saved().ring }),
          on: {
            paired: (c) => {
              this.save({ paired: { home: p.home, device: c.device, key: c.key, name: c.name }, home: null });
              finish({ ok: true, kind: "pair" });
              this.sync();
            },
            state: (st, why) => {
              if (st === "denied") finish({ error: WHY[why] || why });
            },
          },
        });
      });
    }

    // A link's key and the device's id there, from an address "o:<link>:<id>".
    route(address) {
      const m = /^o:([^:]+):(.*)$/.exec(String(address || ""));
      if (!m) return null;
      const l = this.links.get(m[1]);
      return l ? { l, to: m[2], key: m[1] } : null;
    }

    async send(address, signal) {
      const r = this.route(address);
      if (!r) return { ok: false, error: "That device isn't connected through hand-tracker.com any more." };
      // (a guest's knock answered or declined: the knock's own replies)
      if (signal && signal.kind === "knock-reply") {
        r.l.link.knockReply(signal.call, signal.reply);
        return { ok: true };
      }
      if (signal && signal.kind === "knock") {
        const k = await r.l.link.knock(signal.call, signal.video !== false);
        return k && k.ok ? { ok: true, n: k.n } : { ok: false, error: k && k.error === "none" ? "none" : (k && k.error) || "No answer." };
      }
      if (signal && signal.kind === "unknock") {
        r.l.link.unknock(signal.call);
        return { ok: true };
      }
      const clean = { kind: signal.kind, call: signal.call, ...(signal.sdp !== undefined ? { sdp: signal.sdp } : {}), ...(signal.state ? { state: signal.state } : {}), ...(typeof signal.video === "boolean" ? { video: signal.video } : {}) };
      const x = await r.l.link.signal(r.to, clean);
      if (x && x.ok) return { ok: true };
      return { ok: false, error: x && x.error === "gone" ? "That device isn't connected any more." : (x && x.error) || "No answer." };
    }

    // The relay's addresses and credentials for a call with that device (null: none to be had).
    async ice(address, call) {
      const r = this.route(address);
      if (!r) return null;
      return r.l.link.ice(call);
    }

    stop() {
      for (const [, l] of this.links) l.link.close();
      this.links.clear();
    }
  }

  const api = { connect, Manager, parse, inviteLink, pairLink, newHome, newId, URL_DEFAULT, SITE };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.ClusterCallOutside = api;
})(typeof window !== "undefined" ? window : globalThis);
