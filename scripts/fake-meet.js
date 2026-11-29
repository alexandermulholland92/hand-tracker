/**
 * fake-meet.js — Cluster Call's meeting point (cloudflare/call/home.js) on this computer, standing in for the one on
 * hand-tracker.com for the checks (scripts/check-cluster-call.js, the phone's Java in scripts/jvm): the same home.js,
 * each home's connections as plain WebSockets here (a small server of its own: no packages), its storage in memory, and
 * a "ping" answered "pong" as Cloudflare does for a sleeping home.
 *   const meet = await require("./fake-meet.js").start({ port, ice: async (who) => [...] });
 *   meet.url            // "ws://127.0.0.1:<port>/call/ws"
 *   meet.iceAsked       // [{ as, dev, at }]: each time the relay's credentials were given
 *   meet.homes          // Map home id -> { storage: Map, sockets: Set }
 *   meet.drop(as)       // every connection of that kind ("guest", "member"...) cut, as a network change would
 *   await meet.close()
 * Or on its own: node scripts/fake-meet.js [port]
 */
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const { pathToFileURL } = require("url");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

class Socket {
  constructor(sock, onText, onGone) {
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.parts = [];
    this.open = true;
    this.attachment = null;
    sock.on("data", (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.read(onText);
    });
    const gone = () => {
      if (!this.open) return;
      this.open = false;
      onGone(this);
    };
    sock.on("close", gone);
    sock.on("error", gone);
  }

  read(onText) {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, at = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        len = Number(b.readBigUInt64BE(2));
        at = 10;
      }
      const mask = masked ? b.subarray(at, at + 4) : null;
      if (masked) at += 4;
      if (b.length < at + len) return;
      const payload = Buffer.from(b.subarray(at, at + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(at + len);
      if (op === 0x8) {
        this.close(1000, "");
        return;
      }
      if (op === 0x9) {
        this.frame(0xa, payload);
        continue;
      }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        this.parts.push(payload);
        if (!fin) continue;
        const whole = Buffer.concat(this.parts);
        this.parts = [];
        const text = whole.toString("utf8");
        if (text === "ping") this.send("pong"); // (Cloudflare's auto-response: the home isn't woken)
        else onText(this, op === 0x2 ? null : text);
      }
    }
  }

  frame(op, data) {
    if (!this.open) return;
    const len = data.length;
    const head = len < 126 ? Buffer.from([0x80 | op, len]) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    if (len >= 126 && len < 65536) {
      head[0] = 0x80 | op;
      head[1] = 126;
      head.writeUInt16BE(len, 2);
    } else if (len >= 65536) {
      head[0] = 0x80 | op;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.sock.write(Buffer.concat([head, data]));
    } catch {}
  }

  send(text) {
    this.frame(0x1, Buffer.from(String(text), "utf8"));
  }

  close(code = 1000, reason = "") {
    if (!this.open) return;
    const r = Buffer.from(String(reason).slice(0, 120), "utf8");
    const body = Buffer.alloc(2 + r.length);
    body.writeUInt16BE(code, 0);
    r.copy(body, 2);
    this.frame(0x8, body);
    try {
      this.sock.end();
    } catch {}
    setTimeout(() => this.sock.destroy(), 200).unref();
  }
}

async function start({ port = 0, ice = async () => [] } = {}) {
  const { Home, HOME_ID } = await import(pathToFileURL(path.join(__dirname, "..", "cloudflare", "call", "home.js")).href);
  const homes = new Map();
  const iceAsked = [];
  const clone = (v) => (v === undefined || v === null ? v : structuredClone(v));
  function homeFor(id) {
    if (homes.has(id)) return homes.get(id);
    const h = { storage: new Map(), sockets: new Set() };
    h.home = new Home({
      sockets: () => [...h.sockets],
      att: (ws) => clone(ws.attachment),
      setAtt: (ws, a) => (ws.attachment = clone(a)),
      send: (ws, obj) => ws.send(JSON.stringify(obj)),
      close: (ws, code, reason) => ws.close(code, reason),
      storage: {
        get: async (k) => clone(h.storage.get(k)),
        put: async (k, v) => void h.storage.set(k, clone(v)),
        delete: async (k) => h.storage.delete(k),
        list: async ({ prefix = "" } = {}) => new Map([...h.storage].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, clone(v)])),
      },
      ice: async () => {
        const who = h.asking || {};
        iceAsked.push({ as: who.as, dev: who.dev, at: Date.now() });
        return ice(who);
      },
      now: () => Date.now(),
      random: (n) => new Uint8Array(crypto.randomBytes(n)),
      sha256: async (t) => crypto.createHash("sha256").update(String(t)).digest("hex"),
    });
    // (one message at a time per home, as a Durable Object takes them)
    h.queue = Promise.resolve();
    homes.set(id, h);
    return h;
  }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/call/hello") {
      res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
      return res.end(JSON.stringify({ app: "cluster-call-meet", v: 1, relay: false }));
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Nothing here." }));
  });
  server.on("upgrade", (req, sock) => {
    const url = new URL(req.url, "http://localhost");
    const id = url.searchParams.get("home") || "";
    const key = req.headers["sec-websocket-key"];
    if (url.pathname !== "/call/ws" || !HOME_ID.test(id) || !key) {
      sock.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock.setNoDelay(true);
    const h = homeFor(id);
    const ws = new Socket(
      sock,
      (s, text) => {
        h.queue = h.queue.then(() => {
          h.asking = s.attachment;
          return h.home.message(s, text);
        }).catch((e) => console.error("fake-meet:", e && e.stack));
      },
      (s) => {
        h.queue = h.queue.then(() => h.home.closed(s)).catch((e) => console.error("fake-meet:", e && e.stack)).then(() => h.sockets.delete(s));
      });
    ws.attachment = { id: crypto.randomBytes(9).toString("base64url"), at: Date.now(), as: null };
    h.sockets.add(ws);
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const at = server.address().port;
  return {
    port: at,
    url: `ws://127.0.0.1:${at}/call/ws`,
    base: `http://127.0.0.1:${at}`,
    homes,
    iceAsked,
    drop(as) {
      for (const h of homes.values()) for (const s of h.sockets) if (!as || (s.attachment && s.attachment.as === as)) s.sock.destroy();
    },
    close: () => new Promise((resolve) => {
      for (const h of homes.values()) for (const s of h.sockets) s.sock.destroy();
      server.close(() => resolve());
    }),
  };
}

module.exports = { start };

if (require.main === module) {
  start({ port: Number(process.argv[2]) || 47980 }).then((m) => console.log(`fake meeting point at ${m.url}`));
}
