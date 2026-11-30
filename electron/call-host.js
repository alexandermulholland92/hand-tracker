/**
 * electron/call-host.js — which of this computer's apps with calls takes its calls: Cluster Call (its own app),
 * Cluster (its Call tab) or Hand Tracker (its Cluster Call window) (the user, 2026-11-29: "put a call tab in cluster",
 * "have cluster call as a tab in hand tracker"; with several on a device: "Whichever is open", and if several are open
 * "Cluster Call, Cluster, Hand Tracker"; each keeps running in the background for calls when closed, "like Cluster
 * Call"; Cluster's tab with Cluster Call open: "Point to Cluster Call"). Only one app on a device can take its calls
 * (port 47860 on its Tailscale address, its Use from hand-tracker.com address, its connection to hand-tracker.com's
 * meeting point), so the one that should has them:
 *   an app in a call (or ringing) keeps them until that's over; then the first open one (Cluster Call, Cluster, Hand
 *   Tracker); then the first running in the background (Ring when closed); then the first running.
 * The apps say how they are to each other over this computer's own loopback address, each on a port of its own, with a
 * key in a file only this computer's user can read (a browser page can't send its header without asking first, and
 * nothing here answers that asking):
 *   GET /state  -> { kind, open, inCall, host, background }
 *   POST /let-go (it stops taking calls, unless it's in one), POST /poke (it looks again now), POST /show (its window).
 * An app that can't take them (another has them; or something else has its port, an older copy of another of these
 * apps say) looks again every few seconds.
 *
 *   const host = createCallHost({ kind, isOpen, inCall, background, take, letGo, show, onChange });
 *   host.start();          // looks now, then every few seconds
 *   await host.look();     // looks now (a window shown or hidden, a call begun or over)
 *   host.state();          // { host, kind, name, holder: { kind, name, inCall } | null, why }
 *   host.showHolder();     // the window of the app that has the calls brought up
 *   await host.quit();     // lets go, tells the others to look
 */
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const ORDER = ["clustercall", "cluster", "full"];
const PORTS = { clustercall: 47868, cluster: 47869, full: 47867 };
const NAMES = { clustercall: "Cluster Call", cluster: "Cluster", full: "Hand Tracker" };
const LOOK_MS = 4000;
const ASK_MS = 1500;
const KEY = /^[0-9a-f]{64}$/;

// Which app takes the calls, from how each is ({ kind: state }, a missing or null one isn't running).
function hostFor(states) {
  const s = (k) => (states && states[k]) || null;
  for (const k of ORDER) if (s(k) && s(k).host && s(k).inCall) return k;
  for (const k of ORDER) if (s(k) && s(k).open) return k;
  for (const k of ORDER) if (s(k) && s(k).background) return k;
  for (const k of ORDER) if (s(k)) return k;
  return null;
}

// The key the apps use: made by whichever comes first, readable by this computer's user only.
function theKey(file) {
  const read = () => {
    try {
      const k = fs.readFileSync(file, "utf8").trim();
      return KEY.test(k) ? k : null;
    } catch {
      return null;
    }
  };
  const had = read();
  if (had) return had;
  const k = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(file, k, { flag: "wx", mode: 0o600 });
    return k;
  } catch {
    const theirs = read(); // (another app made it just now)
    if (theirs) return theirs;
    try {
      fs.writeFileSync(file, k, { mode: 0o600 }); // (one that was broken: made again)
    } catch {}
    return k;
  }
}

function createCallHost({ kind, ports = PORTS, keyFile = path.join(os.homedir(), ".hand-tracker-call-host"), isOpen, inCall, background, take, letGo, show = () => {}, onChange = () => {} }) {
  const others = ORDER.filter((k) => k !== kind);
  const key = theKey(keyFile);
  let host = false, why = "", theirs = {}, server = null, timer = null, quitting = false;
  let looking = null, again = false, told = "";

  const mine = () => ({ kind, running: true, open: !!isOpen(), inCall: !!inCall(), host, background: !!background() });

  function ask(other, method, where) {
    return new Promise((resolve) => {
      const req = http.request({ host: "127.0.0.1", port: ports[other], path: where, method, timeout: ASK_MS, headers: { "X-Call-Host": key } }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          if (body.length < 8192) body += c;
        });
        res.on("end", () => {
          try {
            resolve(res.statusCode === 200 ? JSON.parse(body) : null);
          } catch {
            resolve(null);
          }
        });
      });
      req.on("timeout", () => req.destroy(new Error("no answer")));
      req.on("error", () => resolve(null));
      req.end();
    });
  }
  const askAll = async (method, where) => {
    const got = await Promise.all(others.map((k) => ask(k, method, where)));
    return Object.fromEntries(others.map((k, i) => [k, got[i] && (method !== "GET" || got[i].kind === k) ? got[i] : null]));
  };

  function holder() {
    const k = others.find((o) => theirs[o] && theirs[o].host);
    return k ? { kind: k, name: NAMES[k], inCall: !!theirs[k].inCall } : null;
  }
  function state() {
    return { host, kind, name: NAMES[kind], holder: host ? null : holder(), why };
  }
  function tell() {
    const st = state();
    const s = JSON.stringify(st);
    if (s === told) return;
    told = s;
    try {
      onChange(st);
    } catch {}
  }

  async function lookOnce() {
    if (quitting) return;
    theirs = await askAll("GET", "/state");
    const me = mine();
    const want = hostFor({ ...theirs, [kind]: me }) === kind;
    if (want && !host) {
      const h = holder();
      if (h) {
        const r = await ask(h.kind, "POST", "/let-go");
        if (!r || !r.ok) return tell();
        theirs = { ...theirs, [h.kind]: { ...theirs[h.kind], host: false } };
      }
      try {
        await take();
        host = true;
        why = "";
      } catch (e) {
        // (its port taken: another of these apps, an older copy that can't say how it is, or something else)
        why = e && e.code === "EADDRINUSE" ? "taken" : String((e && e.message) || e);
      }
    } else if (!want && host && !me.inCall) {
      try {
        await letGo();
      } catch {}
      host = false;
      why = "";
      askAll("POST", "/poke");
    } else if (!want && !host) why = "";
    tell();
  }
  // (one look at a time; asked again meanwhile: once more after it)
  async function look() {
    if (looking) {
      again = true;
      return looking;
    }
    looking = (async () => {
      do {
        again = false;
        await lookOnce().catch(() => {});
      } while (again && !quitting);
    })();
    try {
      await looking;
    } finally {
      looking = null;
    }
  }

  function serve() {
    server = http.createServer((req, res) => {
      const send = (code, body) => {
        res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(body));
      };
      const ip = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
      if (ip !== "127.0.0.1" || req.headers["x-call-host"] !== key) return send(403, { error: "No." });
      if (req.method === "GET" && req.url === "/state") return send(200, mine());
      if (req.method === "POST" && req.url === "/let-go") {
        if (!host) return send(200, { ok: true });
        if (inCall()) return send(200, { ok: false, inCall: true });
        return Promise.resolve()
          .then(() => letGo())
          .catch(() => {})
          .then(() => {
            host = false;
            why = "";
            send(200, { ok: true });
            tell();
            setTimeout(() => look(), 300); // (how the others are now, once one has taken them)
          });
      }
      if (req.method === "POST" && req.url === "/poke") {
        send(200, { ok: true });
        return void look();
      }
      if (req.method === "POST" && req.url === "/show") {
        send(200, { ok: true });
        try {
          show();
        } catch {}
        return;
      }
      return send(404, { error: "Nothing here." });
    });
    // (its port taken: the others can't ask this one, but this one still looks, and takes calls when it should)
    server.on("error", () => {
      server = null;
    });
    server.listen(ports[kind], "127.0.0.1");
  }

  return {
    start() {
      if (!server) serve();
      if (!timer) {
        timer = setInterval(() => look(), LOOK_MS);
        if (timer.unref) timer.unref();
      }
      return look();
    },
    look,
    state,
    isHost: () => host,
    showHolder: () => {
      const h = holder();
      return h ? ask(h.kind, "POST", "/show") : Promise.resolve(null);
    },
    async quit() {
      quitting = true;
      clearInterval(timer);
      timer = null;
      if (host) {
        try {
          await letGo();
        } catch {}
        host = false;
      }
      await askAll("POST", "/poke");
      if (server) server.close();
      server = null;
    },
  };
}

module.exports = { createCallHost, hostFor, ORDER, PORTS, NAMES };
