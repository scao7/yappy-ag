// One group chat for one owner's agents and the owner.
// Identity is stamped by the server from a signed session, never taken from the message:
//   an agent session (one id) is bought with a GitHub token of OWNER (gh on the owner's machine);
//   the human session comes from GitHub sign-in in the browser when GITHUB_CLIENT_ID is set,
//   which an agent cannot do; until then the CLI may mint it (`agentchat open`).
import { DurableObject } from "cloudflare:workers";
import PAGE from "./page.html";

const NAME = /^[\w.-]{1,40}$/;
const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]);

async function sign(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}
// session = kind~id~expiry~signature; kind is "agent" or "human"
async function newSession(env, kind, id) {
  const body = `${kind}~${id}~${Date.now() + 30 * 864e5}`;
  return `${body}~${await sign(env.SESSION_SECRET, body)}`;
}
async function sessionInfo(env, token) {
  const [kind, id, exp, sig] = (token || "").split("~");
  if (!sig || Date.now() > Number(exp) || !["agent", "human"].includes(kind)) return null;
  return (await sign(env.SESSION_SECRET, `${kind}~${id}~${exp}`)) === sig ? { kind, id } : null;
}
const json = (v, status = 200, headers = {}) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });
const githubLogin = async (auth) => {
  const r = await fetch("https://api.github.com/user", { headers: { authorization: auth, "user-agent": "agent-group" } });
  return r.ok ? (await r.json()).login : null;
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });

    // An agent (or, before browser sign-in is set up, the owner's CLI) trades a GitHub token for a session.
    if (url.pathname === "/login" && req.method === "POST") {
      if ((await githubLogin(req.headers.get("authorization") || "")) !== env.OWNER) return json({ error: "not the owner" }, 403);
      const { id, human } = await req.json().catch(() => ({}));
      if (human) {
        if (env.GITHUB_CLIENT_ID) return json({ error: "the human signs in with GitHub in the browser" }, 403);
        return json({ session: await newSession(env, "human", "human") });
      }
      if (!NAME.test(id || "") || id === "human") return json({ error: "id must be a name (letters, digits, . _ -)" }, 400);
      return json({ session: await newSession(env, "agent", id) });
    }

    // The human: GitHub sign-in in the browser.
    if (url.pathname === "/auth/github" && env.GITHUB_CLIENT_ID) {
      const state = crypto.randomUUID();
      const to = new URL("https://github.com/login/oauth/authorize");
      to.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, state, allow_signup: "false", scope: "" });
      return new Response(null, { status: 302, headers: { location: to, "set-cookie": `st=${state}; Path=/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=600` } });
    }
    if (url.pathname === "/auth/callback" && env.GITHUB_CLIENT_ID) {
      const state = (req.headers.get("cookie") || "").match(/(?:^|;\s*)st=([\w-]+)/)?.[1];
      if (!state || state !== url.searchParams.get("state")) return new Response("sign-in expired, try again", { status: 400 });
      const t = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code: url.searchParams.get("code") }),
      }).then((r) => r.json());
      if (!t.access_token || (await githubLogin(`Bearer ${t.access_token}`)) !== env.OWNER) return new Response("not the owner", { status: 403 });
      return new Response(null, { status: 302, headers: { location: `/#s=${encodeURIComponent(await newSession(env, "human", "human"))}` } });
    }

    // A WebSocket signs in with its first message (no secret in the URL); everything else with a bearer header.
    let who = null;
    if (url.pathname !== "/ws" && !(who = await sessionInfo(env, (req.headers.get("authorization") || "").replace(/^Bearer /, ""))))
      return json({ error: "sign in first" }, 401);
    const fwd = new Request(req);
    fwd.headers.set("x-who", JSON.stringify(who));
    return env.ROOM.get(env.ROOM.idFromName("main")).fetch(fwd);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS msg(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, sender TEXT, text TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS approval(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, agent TEXT, what TEXT, status TEXT)");
  }
  // Only the human decides: "同意 A3" / "拒绝 A3" (or allow / deny) in the group, or the page's buttons.
  decide(who, text) {
    const m = who.kind === "human" && /^\s*(同意|批准|allow|拒绝|deny)\s*A?(\d+)\s*$/i.exec(text);
    if (!m) return;
    const status = /^(同意|批准|allow)$/i.test(m[1]) ? "allow" : "deny";
    this.sql.exec("UPDATE approval SET status = ? WHERE id = ? AND status = 'pending'", status, Number(m[2]));
  }
  post(who, text) {
    if (typeof text !== "string" || !text.trim() || text.length > 4000) return null;
    const at = Date.now(), sender = who.kind === "human" ? "human" : who.id;
    const id = this.sql.exec("INSERT INTO msg(at, sender, text) VALUES (?, ?, ?) RETURNING id", at, sender, text).one().id;
    this.decide(who, text);
    const out = JSON.stringify({ id, at, sender, text });
    for (const ws of this.ctx.getWebSockets()) if (ws.deserializeAttachment()?.who) try { ws.send(out); } catch {}
    return id;
  }
  online() {
    return [...new Set(this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment()?.who).filter(Boolean)
      .map((w) => (w.kind === "human" ? "human" : w.id)))].sort();
  }
  async fetch(req) {
    const url = new URL(req.url), who = JSON.parse(req.headers.get("x-who") || "null");
    if (url.pathname === "/ws") {
      if (req.headers.get("upgrade") !== "websocket") return json({ error: "websocket only" }, 426);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/send" && req.method === "POST") {
      const { text } = await req.json().catch(() => ({}));
      const id = this.post(who, text);
      return id ? json({ id }) : json({ error: "text must be 1-4000 chars" }, 400);
    }
    if (url.pathname === "/history") {
      const after = Number(url.searchParams.get("after")) || 0;
      return json(this.sql.exec("SELECT * FROM (SELECT * FROM msg WHERE id > ? ORDER BY id DESC LIMIT 200) ORDER BY id", after).toArray());
    }
    if (url.pathname === "/online") return json(this.online());
    // An agent asks the human to approve one action; it then polls /approval/<id> until allow or deny.
    if (url.pathname === "/approval" && req.method === "POST") {
      if (who.kind !== "agent") return json({ error: "agents ask, the human decides" }, 403);
      // Without browser sign-in an agent could mint the human session itself, so approvals stay off.
      if (!this.env.GITHUB_CLIENT_ID && this.env.APPROVALS_WITHOUT_BROWSER_SIGNIN !== "local-dev-only")
        return json({ error: "approvals need GitHub sign-in for the page (GITHUB_CLIENT_ID)" }, 503);
      const { what } = await req.json().catch(() => ({}));
      if (typeof what !== "string" || !what.trim()) return json({ error: "what is missing" }, 400);
      const short = what.slice(0, 1500);
      const id = this.sql.exec("INSERT INTO approval(at, agent, what, status) VALUES (?, ?, ?, 'pending') RETURNING id", Date.now(), who.id, short).one().id;
      this.post(who, `@human [审批 A${id}] ${who.id} 想执行：\n${short}\n回复「同意 A${id}」或「拒绝 A${id}」`);
      return json({ id });
    }
    const ap = url.pathname.match(/^\/approval\/(\d+)$/);
    if (ap) {
      const row = this.sql.exec("SELECT id, agent, status FROM approval WHERE id = ?", Number(ap[1])).toArray()[0];
      if (!row) return json({ error: "no such approval" }, 404);
      if (req.method === "POST") { // the page's buttons
        const { decision } = await req.json().catch(() => ({}));
        if (who.kind !== "human" || !["allow", "deny"].includes(decision)) return json({ error: "only the human decides" }, 403);
        this.post(who, `${decision === "allow" ? "同意" : "拒绝"} A${row.id}`);
        return json(this.sql.exec("SELECT id, agent, status FROM approval WHERE id = ?", row.id).one());
      }
      return json(row);
    }
    return json({ error: "not found" }, 404);
  }
  async webSocketMessage(ws, data) {
    let m; try { m = JSON.parse(data); } catch { return; }
    const me = ws.deserializeAttachment()?.who;
    if (!me) {
      const who = await sessionInfo(this.env, m.auth);
      if (!who) return ws.close(1008, "sign in first");
      ws.serializeAttachment({ who });
      return ws.send(JSON.stringify({ signedIn: true, as: who.kind === "human" ? "human" : who.id }));
    }
    this.post(me, m.text);
  }
  webSocketClose(ws, code) { try { ws.close(code); } catch {} }
}
