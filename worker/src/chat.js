// One conversation (#39): a private chat (dm~…) or a group (g~…). Its own messages, numbered from 1, and its own seats.
// Every request and every socket is checked against the seats: not seated, nothing (403), whatever the session.
// Only the directory seats and unseats people (through /internal/, which the Worker refuses from outside).
import { DurableObject } from "cloudflare:workers";
import { acceptSocket, acknowledgeClose, socketFrame, validApproval, body, limiter, sessionInfo, TOO_FAST, historyWindow, replay, presence, nextChange, INACTIVE_MS, STEP_MS, ARCHIVED, READ_ONLY } from "./common.js";

// An agent's approval card (#39, as the old group's #52): in its private chat with its person, who alone answers it.
const APPROVAL_MS = 5 * 60e3, CARD = /^\s*@\S+\s*\[(审批 A|入群 J)\d+\]/, DECIDE = /^\s*(同意|批准|allow|拒绝|deny)\s*A?(\d+)\s*$/i;
const PHASES = { queued: "已排队", working: "正在处理消息", waiting: "等待主人批准" };
const TASK = /^(已排队|正在处理消息) #([1-9]\d*)$/;
const activity = step => TASK.test(step) || Object.values(PHASES).includes(step);
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

export class Chat extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql; this.tooFast = limiter();
    this.sql.exec("CREATE TABLE IF NOT EXISTS seat(id TEXT PRIMARY KEY, kind TEXT, name TEXT, added INTEGER)");
    const columns = new Set(this.sql.exec("PRAGMA table_info(seat)").toArray().map(c => c.name));
    for (const field of ["owner TEXT", "role TEXT", "busy INTEGER", "note TEXT", "note_at INTEGER", "step TEXT", "step_at INTEGER", "last_seen INTEGER"])
      if (!columns.has(field.split(" ")[0])) this.sql.exec(`ALTER TABLE seat ADD COLUMN ${field}`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS msg(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, sender TEXT, text TEXT, by TEXT)");
    if (!this.sql.exec("PRAGMA table_info(msg)").toArray().some(c => c.name === "by")) this.sql.exec("ALTER TABLE msg ADD COLUMN by TEXT");
    if (!columns.has("last_seen")) this.sql.exec("UPDATE seat SET last_seen = (SELECT MAX(at) FROM msg WHERE sender = seat.id) WHERE kind = 'agent'");
    // Everyone who ever sat here, by their last name: who left or was removed still signs their old messages. Not a seat.
    this.sql.exec("CREATE TABLE IF NOT EXISTS known(id TEXT PRIMARY KEY, name TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)"); // id: which chat this is (a Durable Object knows only its hash)
    this.archived = this.sql.exec("SELECT 1 FROM meta WHERE k = 'archived'").toArray().length > 0;
    this.defaultRole = this.sql.exec("SELECT v FROM meta WHERE k = 'defaultRole'").toArray()[0]?.v ?? "member";
    this.sql.exec("INSERT OR IGNORE INTO known(id, name) SELECT id, name FROM seat"); // chats from before
    this.sql.exec("CREATE TABLE IF NOT EXISTS approval(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, agent TEXT, what TEXT, status TEXT, source TEXT, task INTEGER)");
    const fields = new Set(this.sql.exec("PRAGMA table_info(approval)").toArray().map(c => c.name));
    if (!fields.has("source")) this.sql.exec("ALTER TABLE approval ADD COLUMN source TEXT");
    if (!fields.has("task")) this.sql.exec("ALTER TABLE approval ADD COLUMN task INTEGER");
  }
  // Who answers an agent's card: the person in its private chat, as the directory opens one with an agent only for that
  // agent's own person. A group (its seats have roles) has none: everyone there would see what it runs.
  person() {
    const seats = this.sql.exec("SELECT id, kind, role FROM seat").toArray();
    return seats.some((s) => s.role) ? null : seats.find((s) => s.kind === "user")?.id ?? null;
  }
  approval(id) { // a card nobody answered in time is expired: the agent's own machine asks instead
    return this.sql.exec("SELECT id, agent, CASE WHEN status = 'pending' AND at <= ? THEN 'expired' ELSE status END AS status FROM approval WHERE id = ?",
      Date.now() - APPROVAL_MS, Number(id)).toArray()[0];
  }
  know(id, name) { this.sql.exec("INSERT INTO known(id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name", id, name); }
  seat(id) { return typeof id === "string" && this.sql.exec("SELECT role, kind, step, step_at FROM seat WHERE id = ?", id).toArray()[0]; }
  sockets(id) { return this.ctx.getWebSockets().filter((ws) => !id || ws.deserializeAttachment()?.who?.id === id); }
  members(gone) { // gone: a socket that is closing, already not here
    const on = new Set(this.sockets().filter((ws) => ws !== gone).map((ws) => ws.deserializeAttachment()?.who?.id).filter(Boolean));
    const cutoff = Date.now() - INACTIVE_MS;
    return this.sql.exec("SELECT id, kind, name, role, owner, busy, note, note_at, step, step_at, coalesce(last_seen, added) AS seen FROM seat ORDER BY added, id").toArray()
      .map(({ role, owner, seen, busy, note, note_at, step, step_at, ...m }) => {
        const state = presence({ busy, note, note_at, step, step_at }, on.has(m.id));
        const task = step === state.note && step?.match(TASK);
        if (task) { state.note = task[1]; state.task = Number(task[2]); }
        const inactive = m.kind === "agent" && seen <= cutoff && state.status === "offline";
        return { ...m, ...(role && { role }), ...(owner && { owner }), ...state, ...(inactive && { inactive }) };
      });
  }
  offlineAgents() {
    return this.members().filter(m => m.kind === "agent" && m.status === "offline").map(m => m.id);
  }
  // Keep one timestamp per seat. A long-lived socket stays active without heartbeats.
  seen(id, listening = false) {
    const now = Date.now();
    const row = this.sql.exec("SELECT coalesce(last_seen, added) AS seen, role FROM seat WHERE id = ? AND kind = 'agent'", id).toArray()[0];
    if (!row) return;
    this.sql.exec("UPDATE seat SET last_seen = ?, busy = CASE WHEN ? THEN NULL ELSE busy END WHERE id = ?", now, +listening, id);
    if (!row.role && row.seen <= now - INACTIVE_MS) this.said(); // refresh the owner's hidden DM without posting a message
  }
  // A busy indicator can expire even while no messages are flowing.
  show() {
    this.tell({ members: this.members() });
    const next = nextChange(this.sql.exec("SELECT busy, note_at, step_at FROM seat").toArray());
    if (next) this.ctx.storage.setAlarm(next);
  }
  alarm() { this.show(); }
  // Listener events are scoped to one chat. Keep explicit notes and tool steps intact.
  progress(id, phase, mid, disconnected = false) {
    const row = this.sql.exec("SELECT step, step_at, role FROM seat WHERE id = ? AND kind = 'agent'", id).toArray()[0];
    if (!row || (phase && (row.role === "viewer" || this.archived))) return;
    if (Date.now() - row.step_at >= STEP_MS) row.step = null;
    const step = row.step === "工作中" ? null : row.step?.match(TASK)?.[1] || row.step;
    const auto = activity(step);
    if (!phase && (!auto || (disconnected && step === PHASES.waiting))) return;
    if (mid && this.sql.exec("SELECT 1 FROM msg WHERE sender = ? AND id > ? LIMIT 1", id, mid).toArray().length) return;
    if (phase === "queued" && step && step !== PHASES.queued) return;
    if (phase === "working" && (step === PHASES.waiting || (step && !auto))) return;
    // Only a reference to this chat's existing message. No second copy of any task text.
    const next = phase ? PHASES[phase] + (mid && phase !== "waiting" ? " #" + mid : "") : null;
    this.sql.exec("UPDATE seat SET step = ?, step_at = ? WHERE id = ?", next, phase ? Date.now() : null, id);
    if (!disconnected) this.show();
  }
  tell(v) { const out = JSON.stringify(v); for (const ws of this.sockets()) if (ws.readyState !== 2 && ws.readyState !== 3 && ws.deserializeAttachment()?.who) try { ws.send(out); } catch {} }
  post(sender, text, { card = false, by = null } = {}) {
    if (this.archived) return null; // also keep system notes out of a frozen history
    if (typeof text !== "string" || !text.trim() || text.length > 4000) return null;
    // A card comes from /approval only; and an agent never answers one, so its 同意 A1 cannot sit by a card looking like its person's.
    if (!card && (CARD.test(text) || (DECIDE.test(text) && this.sql.exec("SELECT kind FROM seat WHERE id = ?", sender).toArray()[0]?.kind === "agent"))) return null;
    const at = Date.now(), id = this.sql.exec("INSERT INTO msg(at, sender, text, by) VALUES (?, ?, ?, ?) RETURNING id", at, sender, text, by).one().id;
    const name = this.sql.exec("SELECT name FROM known WHERE id = ?", sender).toArray()[0]?.name;
    if (sender.startsWith("a:") && !this.sockets(sender).length) this.seen(sender);
    if (sender.startsWith("a:") && !card) this.progress(sender, null);
    const message = { id, at, sender, text, ...(by && { by }) };
    this.tell(name ? { ...message, name } : message);
    this.said(message);
    const d = DECIDE.exec(text), row = d && this.approval(d[2]); // the person's word on a card, typed or from the page's buttons
    if (row && this.person() === sender)
      this.sql.exec("UPDATE approval SET status = ? WHERE id = ? AND status = 'pending' AND at > ?", /^(同意|批准|allow)$/i.test(d[1]) ? "allow" : "deny", row.id, Date.now() - APPROVAL_MS);
    return id;
  }
  // #68: everyone seated here gets the new last line in their chat list (the directory holds their /me/ws), no asking.
  said(last) {
    const chat = this.sql.exec("SELECT v FROM meta WHERE k = 'id'").toArray()[0]?.v; if (!chat) return;
    const ids = this.sql.exec("SELECT id FROM seat").toArray().map((r) => r.id);
    this.ctx.waitUntil(this.env.DIR.get(this.env.DIR.idFromName("dir")).fetch(new Request("https://dir/internal/said", { method: "POST", body: JSON.stringify({ ids, chat, last }) })).catch(() => {}));
  }
  last() { return this.sql.exec("SELECT id, at, sender, text, by FROM msg ORDER BY id DESC LIMIT 1").toArray()[0] || null; }
  // Messages with who sent them by name (none for system notes): the reader needs no member list to sign them.
  msgs(where, ...args) {
    return this.sql.exec(`SELECT m.id, m.at, m.sender, m.text, m.by, k.name FROM msg m LEFT JOIN known k ON k.id = m.sender WHERE ${where}`, ...args).toArray()
      .map(({ name, by, ...m }) => ({ ...m, ...(name && { name }), ...(by && { by }) }));
  }

  history(after, through) {
    return this.msgs(...historyWindow(after, through));
  }
  async fetch(req) {
    const url = new URL(req.url), who = JSON.parse(req.headers.get("x-who") || "null"), named = req.headers.get("x-chat");
    if (named) this.sql.exec("INSERT OR IGNORE INTO meta(k, v) VALUES ('id', ?)", named); // set by the Worker or the directory, never by a client
    // From the directory only: it marks its calls, and the Worker drops that mark from anything that comes from outside.
    if (url.pathname.startsWith("/internal/") && req.headers.get("x-internal") !== "directory") return json({ error: "not found" }, 404);
    if (url.pathname === "/internal/archive" && named?.startsWith("g~")) {
      if (req.method === "POST") {
        const { archived } = await body(req);
        if (typeof archived !== "boolean") return json({ error: "archived must be a boolean" }, 400);
        if (archived) this.sql.exec("INSERT OR IGNORE INTO meta(k, v) VALUES ('archived', '1')");
        else this.sql.exec("DELETE FROM meta WHERE k = 'archived'");
        this.archived = archived;
        this.tell({ archived }); // control frame only, no message or agent wake-up
      }
      const member = url.searchParams.get("member");
      return json({ archived: this.archived, ...(member && { canWrite: this.seat(member)?.role === "member" }) });
    }
    if (url.pathname === "/internal/access" && named?.startsWith("g~") && req.method === "POST") {
      const { member, role } = await body(req);
      if (this.archived) return json({ error: ARCHIVED }, 423);
      if (!["member", "viewer"].includes(role)) return json({ error: "Unknown permission" }, 400);
      if (!member) {
        this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES ('defaultRole', ?)", role);
        this.defaultRole = role;
        this.tell({ defaultRole: role });
        return json({ defaultRole: role });
      }
      const target = this.seat(member);
      if (!target) return json({ error: "not in this group" }, 404);
      if (target.kind !== "user" || target.role === "owner") return json({ error: "Expected a group member" }, 400);
      // An existing paired agent cannot speak for a read-only member in this group either.
      this.sql.exec("UPDATE seat SET role = ? WHERE id = ? OR owner = ?", role, member, member);
      this.tell({ members: this.members() });
      return json({ member, role });
    }
    if (url.pathname === "/internal/open" && req.method === "POST") { // seat these people (again): idempotent
      for (const m of (await req.json()).members) {
        const role = m.kind === "user" && m.role === "member" ? this.defaultRole : m.role;
        this.sql.exec("INSERT INTO seat(id, kind, name, added, role, last_seen) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = coalesce(excluded.role, seat.role)",
          m.id, m.kind, m.name, Date.now(), role ?? null, m.initialSeen ?? null);
        if (m.role && m.owner) this.sql.exec("UPDATE seat SET owner = ? WHERE id = ?", m.owner, m.id);
        this.know(m.id, m.name);
      }
      this.tell({ members: this.members() });
      return json({ ok: true, last: this.last()?.id ?? 0 }); // what was said before they came in
    }
    if (url.pathname === "/internal/offline") return json(this.offlineAgents());
    if (url.pathname === "/internal/leave" && req.method === "POST") { // unseat them: their sockets close now, their requests fail from now
      const { ids, offlineOnly, requireOffline } = await req.json();
      // Recheck in the same turn as removal. A listener may have returned since the user opened the list.
      if (requireOffline && !this.offlineAgents().includes(requireOffline)) return json({ error: "agent active" }, 409);
      const removed = offlineOnly ? this.offlineAgents().filter(id => ids.includes(id)) : ids;
      for (const id of removed) {
        this.sql.exec("DELETE FROM seat WHERE id = ?", id);
        for (const ws of this.sockets(id)) try { ws.close(1008, "left this chat"); } catch {}
      }
      this.tell({ members: this.members() });
      return json({ ok: true, removed });
    }
    if (url.pathname === "/internal/rename" && req.method === "POST") {
      const { id, name } = await req.json();
      this.sql.exec("UPDATE seat SET name = ? WHERE id = ?", name, id);
      this.know(id, name);
      this.tell({ members: this.members() });
      return json({ ok: true });
    }
    if (url.pathname === "/internal/import" && req.method === "POST") { // #720: the old group's messages, as they were: when, who, what
      const { msgs, names } = await req.json();
      for (const [id, name] of Object.entries(names || {})) this.sql.exec("INSERT OR IGNORE INTO known(id, name) VALUES (?, ?)", id, name);
      for (const m of msgs || []) this.sql.exec("INSERT INTO msg(at, sender, text) VALUES (?, ?, ?)", m.at, m.sender, m.text);
      return json({ last: this.last()?.id ?? null });
    }
    if (url.pathname === "/internal/busy" && req.method === "POST") {
      const { id, note, done, step, phase, mid } = await req.json(), now = Date.now();
      if (phase !== undefined) {
        this.progress(id, phase, mid);
        return json({ ok: true });
      }
      // A generic hook fires for every tool. Keep the task link or pending approval in its own chat.
      if (step === "工作中" && activity(this.sql.exec("SELECT step FROM seat WHERE id = ? AND step_at > ?", id, now - STEP_MS).toArray()[0]?.step))
        return json({ ok: true });
      if (!this.sockets(id).length) this.seen(id);
      if (step !== undefined) this.sql.exec("UPDATE seat SET step = ?, step_at = ? WHERE id = ?", step, step === null ? null : now, id); // null: its turn ended
      else if (done) this.sql.exec("UPDATE seat SET busy = NULL, note = NULL, note_at = NULL, step = NULL, step_at = NULL WHERE id = ?", id);
      else if (note) this.sql.exec("UPDATE seat SET busy = ?, note = ?, note_at = ? WHERE id = ?", now, note, now, id);
      else this.sql.exec("UPDATE seat SET busy = ? WHERE id = ?", now, id); // woken: a ring neither renews nor revives a note
      this.show();
      return json({ ok: true });
    }
    if (url.pathname === "/internal/last") {
      const summary = json(this.last());
      if (this.archived) summary.headers.set("x-archived", "1");
      if (this.defaultRole === "viewer") summary.headers.set("x-default-viewer", "1");
      const member = this.seat(url.searchParams.get("member"));
      if (member?.role === "viewer") summary.headers.set("x-viewer", "1");
      // A read of a specific task establishes context. A queued notification alone never does.
      const task = member?.kind === "agent" && Date.now() - member.step_at < STEP_MS && member.step?.match(TASK);
      if (task && task[1] === PHASES.working) summary.headers.set("x-working-on", task[2]);
      if (named?.startsWith("dm~a:")) {
        if (this.members().some(m => m.inactive)) summary.headers.set("x-inactive-agent", "1");
        // The first prompt and the count must describe the same set of live cards.
        const pending = member?.kind === "user" && this.sql.exec("SELECT id, at, COUNT(*) OVER () AS n FROM approval WHERE status = 'pending' AND at > ? ORDER BY id LIMIT 1", Date.now() - APPROVAL_MS).toArray()[0];
        if (pending) {
          summary.headers.set("x-approval", String(pending.id));
          summary.headers.set("x-approval-at", String(pending.at));
          summary.headers.set("x-approval-count", String(pending.n));
        }
      }
      return summary;
    }
    if (url.pathname === "/internal/note" && req.method === "POST") {
      const { text, by } = await req.json(); // Only the directory supplies the actor of a system message.
      return json({ id: this.post("system", text, { by }) });
    }
    if (url.pathname === "/internal/tell" && req.method === "POST") { this.tell(await req.json()); return json({ ok: true }); } // {type:"pending"}: no content, the owner asks
    if (url.pathname === "/ws") { // signs in with its first message, like the group's
      if (req.headers.get("upgrade") !== "websocket") return json({ error: "websocket only" }, 426);
      const [client, server] = Object.values(new WebSocketPair());
      acceptSocket(this.ctx, server);
      return new Response(null, { status: 101, webSocket: client });
    }
    const sent = req.method === "POST" ? await body(req) : null; // read first: nothing is awaited between the seat check and what it allows
    const seat = this.seat(who?.id);
    if (!seat) return json({ error: "not in this chat" }, 403);
    if (this.archived && req.method === "POST") return json({ error: ARCHIVED }, 423);
    if (seat.role === "viewer" && req.method === "POST") return json({ error: READ_ONLY }, 403);
    if (url.pathname === "/history" && req.method === "GET") {
      const through = url.searchParams.get("through"), items = this.history(url.searchParams.get("after"), through);
      // Only reading the specific task from a notification signals work. Replaying history never does.
      if (who.kind === "agent" && through && items.at(-1)?.id === Number(through)) this.progress(who.id, "working", Number(through));
      const response = json(items);
      if (who.kind === "agent" && seat.role)
        response.headers.set("x-yappy-access", this.archived ? "archived" : seat.role);
      return response;
    }
    if (url.pathname === "/send" && req.method === "POST") {
      if (this.tooFast(who.id)) return json({ error: TOO_FAST }, 429);
      const id = this.post(who.id, sent.text);
      return id ? json({ id }) : json({ error: "text: 1–4000 characters, and not an approval card (nor, from an agent, an answer to one)" }, 400);
    }
    if (url.pathname === "/approval" && req.method === "POST") { // the agent asks its person; then it asks /approval/<id> until allow or deny
      const person = who.kind === "agent" && this.person();
      if (!person) return json({ error: "审批卡只在 agent 和它主人的私聊里发" }, 403);
      if (this.tooFast(who.id)) return json({ error: TOO_FAST }, 429); // a card is a message too (#76)
      if (!validApproval(sent.what)) return json({ error: "Invalid or oversized approval" }, 400);
      const source = sent.source ?? null;
      let task = null;
      if (source !== null) {
        if (typeof source !== "string" || !/^g~[a-f0-9]{12}$/.test(source)) return json({ error: "Invalid group" }, 400);
        const dir = this.env.DIR.get(this.env.DIR.idFromName("dir"));
        const checked = await dir.fetch(new Request("https://dir/internal/approval-source", {
          method: "POST", body: JSON.stringify({ source, agent: who.id, owner: person }),
        }));
        if (!checked.ok) return checked;
        task = (await checked.json()).task;
        if (!this.seat(who.id) || this.person() !== person) return json({ error: "not in this chat" }, 403);
      }
      const what = sent.what, id = this.sql.exec("INSERT INTO approval(at, agent, what, status, source, task) VALUES (?, ?, ?, 'pending', ?, ?) RETURNING id", Date.now(), who.id, what, source, task).one().id;
      this.post(who.id, `@${person} [审批 A${id}] ${who.id} 想执行：\n${what}\n回复「同意 A${id}」或「拒绝 A${id}」`, { card: true });
      return json({ id });
    }
    const ap = url.pathname.match(/^\/approval\/(\d+)$/);
    if (ap) {
      const row = this.approval(ap[1]);
      if (!row) return json({ error: "no such approval" }, 404);
      if (req.method === "GET" && who.kind === "user" && this.person() === who.id) {
        const { source, task, what, at } = this.sql.exec("SELECT source, task, what, at FROM approval WHERE id = ?", row.id).one();
        return json({ ...row, ...(source && { source }), ...(task && { task }),
          ...(url.searchParams.has("details") && row.status === "pending" && { what, at }) });
      }
      if (req.method === "GET") return json(row);
      if (this.person() !== who.id) return json({ error: "only the agent's person decides" }, 403);
      if (!["allow", "deny"].includes(sent.decision)) return json({ error: "decision: allow | deny" }, 400);
      if (row.status !== "pending") return json(row, 409);
      this.post(who.id, `${sent.decision === "allow" ? "同意" : "拒绝"} A${row.id}`); // said in the chat, as if typed: that decides it
      return json(this.approval(row.id));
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
    const m = socketFrame(ws, data);
    if (!m) return;
    const me = ws.deserializeAttachment()?.who;
    const seat = me && this.seat(me.id);
    if (me && !seat) return ws.close(1008, "left this chat");
    if (!me) {
      const who = await sessionInfo(this.env, m.auth);
      if (!this.seat(who?.id)) return ws.close(1008, "sign in first");
      if (who.kind === "agent") this.seen(who.id, true);
      ws.serializeAttachment({ who });
      ws.send(JSON.stringify({ signedIn: true, as: who.id, ...(this.archived && { archived: true }) }));
      // The browser read history before connecting. Close the gap before going live.
      replay(ws, m.after, after => this.history(after));
      return this.tell({ members: this.members() });
    }
    if (typeof m.text !== "string" || m.text.length > 4000) return ws.close(1008, "invalid message");
    if (this.tooFast(me.id)) return ws.send(JSON.stringify({ error: TOO_FAST, text: m.text })); // the page puts the text back
    if (this.archived) return ws.send(JSON.stringify({ error: ARCHIVED, text: m.text, archived: true }));
    if (seat.role === "viewer") return ws.send(JSON.stringify({ error: READ_ONLY, text: m.text }));
    this.post(me.id, m.text);
  }
  // Gone offline: the others see it now (#68), not at their next look.
  webSocketClose(ws, code) { acknowledgeClose(ws, code); this.disconnected(ws); }
  webSocketError(ws) { this.disconnected(ws); }
  disconnected(ws) {
    const who = ws.deserializeAttachment?.()?.who;
    if (who?.kind === "agent") {
      this.seen(who.id);
      // A superseded listener can close after the replacement has signed in. Keep its work visible.
      if (!this.sockets(who.id).some(other => other !== ws && other.readyState !== 2 && other.readyState !== 3))
        this.progress(who.id, null, null, true);
    }
    this.tell({ members: this.members(ws) });
  }
}
