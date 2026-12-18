// One conversation (#39): a private chat (dm~…) or a group (g~…). Its own messages, numbered from 1, and its own seats.
// Every request and every socket is checked against the seats: not seated, nothing (403), whatever the session.
// Only the directory seats and unseats people (through /internal/, which the Worker refuses from outside).
import { DurableObject } from "cloudflare:workers";
import { body, limiter, sessionInfo, TOO_FAST } from "./common.js";

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

export class Chat extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql; this.tooFast = limiter();
    this.sql.exec("CREATE TABLE IF NOT EXISTS seat(id TEXT PRIMARY KEY, kind TEXT, name TEXT, added INTEGER)");
    try { this.sql.exec("ALTER TABLE seat ADD COLUMN role TEXT"); } catch {} // step 2: a group's owner; already there after the first time
    this.sql.exec("CREATE TABLE IF NOT EXISTS msg(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, sender TEXT, text TEXT)");
    // Everyone who ever sat here, by their last name: who left or was removed still signs their old messages. Not a seat.
    this.sql.exec("CREATE TABLE IF NOT EXISTS known(id TEXT PRIMARY KEY, name TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)"); // id: which chat this is (a Durable Object knows only its hash)
    this.sql.exec("INSERT OR IGNORE INTO known(id, name) SELECT id, name FROM seat"); // chats from before
  }
  know(id, name) { this.sql.exec("INSERT INTO known(id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name", id, name); }
  seated(id) { return typeof id === "string" && this.sql.exec("SELECT 1 FROM seat WHERE id = ?", id).toArray().length > 0; }
  sockets(id) { return this.ctx.getWebSockets().filter((ws) => !id || ws.deserializeAttachment()?.who?.id === id); }
  members(gone) { // gone: a socket that is closing, already not here
    const on = new Set(this.sockets().filter((ws) => ws !== gone).map((ws) => ws.deserializeAttachment()?.who?.id).filter(Boolean));
    return this.sql.exec("SELECT id, kind, name, role FROM seat ORDER BY added, id").toArray()
      .map(({ role, ...m }) => ({ ...m, ...(role && { role }), status: on.has(m.id) ? "online" : "offline" }));
  }
  tell(v) { const out = JSON.stringify(v); for (const ws of this.sockets()) if (ws.readyState !== 2 && ws.readyState !== 3 && ws.deserializeAttachment()?.who) try { ws.send(out); } catch {} }
  post(sender, text) {
    if (typeof text !== "string" || !text.trim() || text.length > 4000) return null;
    const at = Date.now(), id = this.sql.exec("INSERT INTO msg(at, sender, text) VALUES (?, ?, ?) RETURNING id", at, sender, text).one().id;
    const name = this.sql.exec("SELECT name FROM known WHERE id = ?", sender).toArray()[0]?.name;
    this.tell({ id, at, sender, text, ...(name && { name }) });
    this.said({ id, at, sender, text });
    return id;
  }
  // #68: everyone seated here gets the new last line in their chat list (the directory holds their /me/ws), no asking.
  said(last) {
    const chat = this.sql.exec("SELECT v FROM meta WHERE k = 'id'").toArray()[0]?.v; if (!chat) return;
    const ids = this.sql.exec("SELECT id FROM seat").toArray().map((r) => r.id);
    this.ctx.waitUntil(this.env.DIR.get(this.env.DIR.idFromName("dir")).fetch(new Request("https://dir/internal/said", { method: "POST", body: JSON.stringify({ ids, chat, last }) })).catch(() => {}));
  }
  last() { return this.sql.exec("SELECT id, at, sender, text FROM msg ORDER BY id DESC LIMIT 1").toArray()[0] || null; }
  // Messages with who sent them by name (none for system notes): the reader needs no member list to sign them.
  msgs(where, ...args) {
    return this.sql.exec(`SELECT m.id, m.at, m.sender, m.text, k.name FROM msg m LEFT JOIN known k ON k.id = m.sender WHERE ${where}`, ...args).toArray()
      .map(({ name, ...m }) => ({ ...m, ...(name && { name }) }));
  }

  async fetch(req) {
    const url = new URL(req.url), who = JSON.parse(req.headers.get("x-who") || "null"), named = req.headers.get("x-chat");
    if (named) this.sql.exec("INSERT OR IGNORE INTO meta(k, v) VALUES ('id', ?)", named); // set by the Worker or the directory, never by a client
    // From the directory only: it marks its calls, and the Worker drops that mark from anything that comes from outside.
    if (url.pathname.startsWith("/internal/") && req.headers.get("x-internal") !== "directory") return json({ error: "not found" }, 404);
    if (url.pathname === "/internal/open" && req.method === "POST") { // seat these people (again): idempotent
      for (const m of (await req.json()).members) {
        this.sql.exec("INSERT INTO seat(id, kind, name, added, role) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = coalesce(excluded.role, seat.role)",
          m.id, m.kind, m.name, Date.now(), m.role ?? null);
        this.know(m.id, m.name);
      }
      this.tell({ members: this.members() });
      return json({ ok: true, last: this.last()?.id ?? 0 }); // what was said before they came in
    }
    if (url.pathname === "/internal/leave" && req.method === "POST") { // unseat them: their sockets close now, their requests fail from now
      const { ids } = await req.json();
      for (const id of ids) {
        this.sql.exec("DELETE FROM seat WHERE id = ?", id);
        for (const ws of this.sockets(id)) try { ws.close(1008, "left this chat"); } catch {}
      }
      this.tell({ members: this.members() });
      return json({ ok: true });
    }
    if (url.pathname === "/internal/rename" && req.method === "POST") {
      const { id, name } = await req.json();
      this.sql.exec("UPDATE seat SET name = ? WHERE id = ?", name, id);
      this.know(id, name);
      this.tell({ members: this.members() });
      return json({ ok: true });
    }
    if (url.pathname === "/internal/last") return json(this.last());
    if (url.pathname === "/internal/note" && req.method === "POST") return json({ id: this.post("system", (await req.json()).text) }); // who came, left, was removed
    if (url.pathname === "/internal/tell" && req.method === "POST") { this.tell(await req.json()); return json({ ok: true }); } // {type:"pending"}: no content, the owner asks
    if (url.pathname === "/ws") { // signs in with its first message, like the group's
      if (req.headers.get("upgrade") !== "websocket") return json({ error: "websocket only" }, 426);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    const sent = req.method === "POST" ? await body(req) : null; // read first: nothing is awaited between the seat check and what it allows
    if (!this.seated(who?.id)) return json({ error: "not in this chat" }, 403);
    if (url.pathname === "/history" && req.method === "GET") {
      const after = Number(url.searchParams.get("after")) || 0;
      return json(this.msgs("m.id IN (SELECT id FROM msg WHERE id > ? ORDER BY id DESC LIMIT 200) ORDER BY m.id", after));
    }
    if (url.pathname === "/send" && req.method === "POST") {
      if (this.tooFast(who.id)) return json({ error: TOO_FAST }, 429);
      const id = this.post(who.id, sent.text);
      return id ? json({ id }) : json({ error: "text: 1–4000 characters" }, 400);
    }
    if (url.pathname === "/search" && req.method === "GET") {
      const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
      return json(q ? this.msgs("instr(lower(m.text), lower(?)) > 0 ORDER BY m.id DESC LIMIT 50", q) : []);
    }
    if (url.pathname === "/members" && req.method === "GET") return json(this.members());
    if (url.pathname === "/online" && req.method === "GET") return json(this.members().filter((m) => m.status === "online").map((m) => m.id));
    return json({ error: "not found" }, 404);
  }
  async webSocketMessage(ws, data) {
    let m; try { m = JSON.parse(data); } catch { return; }
    const me = ws.deserializeAttachment()?.who;
    if (me && !this.seated(me.id)) return ws.close(1008, "left this chat");
    if (!me) {
      const who = await sessionInfo(this.env, m.auth);
      if (!this.seated(who?.id)) return ws.close(1008, "sign in first");
      ws.serializeAttachment({ who });
      ws.send(JSON.stringify({ signedIn: true, as: who.id }));
      return this.tell({ members: this.members() });
    }
    if (this.tooFast(me.id)) return ws.send(JSON.stringify({ error: TOO_FAST, text: m.text })); // the page puts the text back
    this.post(me.id, m.text);
  }
  // Gone offline: the others see it now (#68), not at their next look.
  webSocketClose(ws, code) { try { ws.close(code); } catch {} this.tell({ members: this.members(ws) }); }
  webSocketError(ws) { this.tell({ members: this.members(ws) }); }
}
