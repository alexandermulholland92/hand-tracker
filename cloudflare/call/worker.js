/**
 * cloudflare/call/worker.js — Cluster Call's meeting point (home.js) as a Cloudflare Worker, "hand-tracker-call": each
 * home a Durable Object of its own (CallHome), each device's connection a WebSocket the object sleeps through while
 * nothing's said (hibernation: a device's "ping" every half minute is answered "pong" without waking it). Reached only
 * through the website, hand-tracker.com/call/... (its Pages Function, cloudflare/site/functions/call/[[path]].js, passes
 * each request on here: this Worker has no address of its own).
 *   GET /call/hello                -> { app: "cluster-call-meet", v, relay } (relay: whether calls can go through the relay)
 *   GET /call/ws?home=<its id>     -> a WebSocket to that home (home.js says what's said over it)
 * The relay: Cloudflare's TURN service, its key in this Worker's secrets TURN_KEY_ID and TURN_KEY_API_TOKEN (the user
 * makes the key in Cloudflare's dashboard, Realtime > TURN, and adds both here); without them calls go straight between
 * the devices only (Cloudflare's STUN finds each one's address).
 */
import { DurableObject } from "cloudflare:workers";
import { Home, HOME_ID, b64url } from "./home.js";

const STUN = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
const RELAY_TTL = 6 * 3600; // (a call longer than this asks for new credentials: cluster-call-page.js)

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function sha256(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

// The relay's key as pasted into the dashboard: spaces, a line break or quotes around it left out.
const pasted = (v) => String(v || "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();

// STUN and TURN, the relay's credentials made for this call (port 53's addresses left out: browsers block them), and why
// the relay isn't among them when there's a key Cloudflare didn't make credentials for (said to your own devices only:
// home.js), never the key itself.
async function iceServers(env) {
  const id = pasted(env.TURN_KEY_ID), token = pasted(env.TURN_KEY_API_TOKEN);
  if (!id || !token) return { servers: STUN, why: "" };
  let r;
  try {
    r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(id)}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: RELAY_TTL }),
    });
  } catch (e) {
    return { servers: STUN, why: `Cloudflare's relay didn't answer (${String((e && e.message) || e).slice(0, 120)}).` };
  }
  if (!r.ok) {
    const said = (await r.text().catch(() => "")).split(token).join("…").split(id).join("…").replace(/\s+/g, " ").trim().slice(0, 160);
    console.error(`The relay's key was turned down: HTTP ${r.status} ${said}`);
    return { servers: STUN, why: `Cloudflare's relay turned the key down: HTTP ${r.status}${said ? ` ${said}` : ""}` };
  }
  const j = await r.json().catch(() => null);
  const list = j && (Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : []);
  if (!list || !list.length) return { servers: STUN, why: "Cloudflare's relay answered without credentials." };
  return {
    servers: list
      .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => typeof u === "string" && !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length),
    why: "",
  };
}

export class CallHome extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    const store = ctx.storage;
    this.home = new Home({
      sockets: () => this.ctx.getWebSockets(),
      att: (ws) => {
        try {
          return ws.deserializeAttachment() || null;
        } catch {
          return null;
        }
      },
      setAtt: (ws, a) => ws.serializeAttachment(a),
      send: (ws, obj) => {
        try {
          ws.send(JSON.stringify(obj));
        } catch {}
      },
      close: (ws, code, reason) => {
        try {
          ws.close(code, String(reason || "").slice(0, 120));
        } catch {}
      },
      storage: {
        get: (k) => store.get(k),
        put: (k, v) => store.put(k, v),
        delete: (k) => store.delete(k),
        list: (o) => store.list(o),
      },
      ice: () => iceServers(env),
      now: () => Date.now(),
      random: (n) => crypto.getRandomValues(new Uint8Array(n)),
      sha256,
    });
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return json({ error: "A WebSocket only." }, 426);
    if (this.ctx.getWebSockets().length >= 96) return json({ error: "Too many connections to this home." }, 503);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: b64url(crypto.getRandomValues(new Uint8Array(9))), at: Date.now(), as: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    await this.home.message(ws, typeof message === "string" ? message : null);
  }

  async webSocketClose(ws) {
    await this.home.closed(ws);
  }

  async webSocketError(ws) {
    await this.home.closed(ws);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/call/hello") return json({ app: "cluster-call-meet", v: 1, relay: !!(pasted(env.TURN_KEY_ID) && pasted(env.TURN_KEY_API_TOKEN)) });
    if (url.pathname === "/call/ws") {
      const home = url.searchParams.get("home") || "";
      if (!HOME_ID.test(home)) return json({ error: "Which home?" }, 400);
      if (request.headers.get("Upgrade") !== "websocket") return json({ error: "A WebSocket only." }, 426);
      return env.HOMES.get(env.HOMES.idFromName(home)).fetch(request);
    }
    return json({ error: "Nothing here." }, 404);
  },
};
