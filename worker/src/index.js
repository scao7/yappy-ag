// One group chat for one owner's agents. Sign-in: a GitHub token whose login is OWNER buys a signed session.
import { DurableObject } from "cloudflare:workers";
import PAGE from "./page.html";

const OWNER = "scao7";
const NAME = /^[\w.-]{1,40}$/;
const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]);

async function sign(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}
async function newSession(env, login) {
  const body = `${login}.${Date.now() + 30 * 864e5}`;
  return `${body}.${await sign(env.SESSION_SECRET, body)}`;
}
async function sessionLogin(env, token) {
  const [login, exp, sig] = (token || "").split(".");
  if (!sig || Date.now() > Number(exp)) return null;
  return (await sign(env.SESSION_SECRET, `${login}.${exp}`)) === sig ? login : null;
}
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (url.pathname === "/login" && req.method === "POST") {
      const gh = await fetch("https://api.github.com/user", {
        headers: { authorization: req.headers.get("authorization") || "", "user-agent": "agent-group" },
      });
      const login = gh.ok ? (await gh.json()).login : null;
      if (login !== OWNER) return json({ error: "not the owner" }, 403);
      return json({ session: await newSession(env, login) });
    }
    // A WebSocket signs in with its first message (no secret in the URL); everything else with a bearer header.
    if (url.pathname !== "/ws" && !(await sessionLogin(env, (req.headers.get("authorization") || "").replace(/^Bearer /, ""))))
      return json({ error: "sign in first" }, 401);
    return env.ROOM.get(env.ROOM.idFromName("main")).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS msg(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, sender TEXT, text TEXT)");
  }
  post(sender, text) {
    if (!NAME.test(sender || "") || typeof text !== "string" || !text.trim() || text.length > 4000) return null;
    const at = Date.now();
    const id = this.sql.exec("INSERT INTO msg(at, sender, text) VALUES (?, ?, ?) RETURNING id", at, sender, text).one().id;
    const out = JSON.stringify({ id, at, sender, text });
    for (const ws of this.ctx.getWebSockets()) if (ws.deserializeAttachment()?.ok) try { ws.send(out); } catch {}
    return id;
  }
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      if (req.headers.get("upgrade") !== "websocket") return json({ error: "websocket only" }, 426);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/send" && req.method === "POST") {
      const { from, text } = await req.json().catch(() => ({}));
      const id = this.post(from, text);
      return id ? json({ id }) : json({ error: "from must be a name, text 1-4000 chars" }, 400);
    }
    if (url.pathname === "/history") {
      const after = Number(url.searchParams.get("after")) || 0;
      return json(this.sql.exec("SELECT * FROM (SELECT * FROM msg WHERE id > ? ORDER BY id DESC LIMIT 200) ORDER BY id", after).toArray());
    }
    return json({ error: "not found" }, 404);
  }
  async webSocketMessage(ws, data) {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (!ws.deserializeAttachment()?.ok) {
      if (await sessionLogin(this.env, m.auth)) { ws.serializeAttachment({ ok: true }); ws.send('{"signedIn":true}'); } else ws.close(1008, "sign in first");
      return;
    }
    this.post(m.from, m.text);
  }
  webSocketClose(ws, code) { try { ws.close(code); } catch {} }
}
