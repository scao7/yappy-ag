// The directory (#39): people's accounts, kept apart from any one group.
// A person signs in with Google; the account is theirs across every chat they are in.
import { DurableObject } from "cloudflare:workers";
import { INVITE_MS, JOIN_MS, joinLines } from "./common.js";

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
// What others see: any script, one line, no @ (it would read as a mention), not a name the system answers to.
export const displayName = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
const nameOk = (n) => n.length >= 1 && n.length <= 40 && !/[\u0000-\u001f\u007f@]/.test(n) && !["human", "system", "all", "群主"].includes(n.toLowerCase());
// u:… a person, a:… an agent (1b). The colon is never in an old agent name ([\w.-]), so the two kinds of id cannot meet.
// An agent's name, as in the group: what @ reaches. Unique among one person's agents; a chat it enters checks its own members (1c, step 2).
const AGENT = /^[\w.-]{1,40}$/;
const hex = () => crypto.randomUUID().replace(/-/g, "");
const newId = (prefix) => `${prefix}:${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

export class Directory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // sub: Google's own id for the person (an email can change hands); gen: a new one ends every older session.
    this.sql.exec("CREATE TABLE IF NOT EXISTS account(id TEXT PRIMARY KEY, sub TEXT UNIQUE, email TEXT, name TEXT, gen TEXT, created INTEGER)");
    // 1b: a person's agents are their contacts, in no group. kind "agent": an agent asks with it; "contact": another person accepts it.
    this.sql.exec("CREATE TABLE IF NOT EXISTS invite(code TEXT PRIMARY KEY, kind TEXT, owner TEXT, at INTEGER, used INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS joinreq(n INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT, name TEXT, device TEXT, short TEXT, secret TEXT, at INTEGER, status TEXT, agent TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS agent(id TEXT PRIMARY KEY, owner TEXT, name TEXT, device TEXT, gen TEXT, added INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS contact(a TEXT, b TEXT, at INTEGER, PRIMARY KEY(a, b))"); // two people, a < b
    // 1c: who sits in which chat, for GET /chats and for unseating; each chat keeps its own copy of its seats to check every request.
    this.sql.exec("CREATE TABLE IF NOT EXISTS seat(chat TEXT, member TEXT, PRIMARY KEY(chat, member))");
  }
  chat(id) {
    const c = this.env.CHAT.get(this.env.CHAT.idFromName(id)), headers = { "x-internal": "directory" };
    return (path, body) => c.fetch(new Request(`https://chat/internal/${path}`, body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers }));
  }
  // One change at a time per private chat: a removal never slips in while that chat is being opened (found by codex-mac-01).
  one(id, fn) {
    this.turns ||= new Map();
    const run = (this.turns.get(id) ?? Promise.resolve()).then(fn), tail = run.catch(() => {});
    this.turns.set(id, tail);
    tail.then(() => this.turns.get(id) === tail && this.turns.delete(id));
    return run;
  }
  who(id) { // anyone a chat can seat, as it shows them
    const a = this.account(id); if (a) return { id, kind: "user", name: a.name };
    const g = this.agent(id); return g ? { id, kind: "agent", name: g.name } : null;
  }
  // A private chat is with one's own contacts only: one's agents and the people one added; an agent's only contact is its person.
  // Not someone else's agent: it acts on what it is told in private, and should hear that from its person alone.
  contactOf(me, other) {
    const mine = this.agent(me); if (mine) return mine.owner === other;
    if (this.agent(other)?.owner === me) return true;
    const [a, b] = [me, other].sort();
    return this.sql.exec("SELECT 1 FROM contact WHERE a = ? AND b = ?", a, b).toArray().length > 0;
  }
  // Two stop being contacts (an agent taken back, a person removed): their private chat closes for both, at the chat first.
  // The directory's rows are written before a chat is opened and dropped only once it has closed, so a chat can hold seats
  // only while they are here: no rows, nothing to close.
  async closeDm(id, ids) {
    if (!this.sql.exec("SELECT 1 FROM seat WHERE chat = ?", id).toArray().length) return;
    const r = await this.chat(id)("leave", { ids });
    if (!r.ok) throw new Error(`could not close ${id}`);
    this.sql.exec("DELETE FROM seat WHERE chat = ?", id);
  }
  agent(id) { return this.sql.exec("SELECT id, owner, name, device, gen FROM agent WHERE id = ?", id).toArray()[0]; }
  live(who) { // the session's account or agent is still there, at the session's generation (removed: gone)
    if (who?.kind === "user") return !!who.gen && this.account(who.id)?.gen === who.gen;
    return who?.kind === "agent" && !!who.gen && this.agent(who.id)?.gen === who.gen;
  }
  request(n) {
    return this.sql.exec("SELECT n, owner, name, device, short, secret, agent, CASE WHEN status = 'pending' AND at <= ? THEN 'expired' ELSE status END AS status FROM joinreq WHERE n = ?",
      Date.now() - JOIN_MS, n).toArray()[0];
  }
  agentNamed(owner, name) { // any case, approved or still waiting
    return this.sql.exec("SELECT 1 FROM agent WHERE owner = ?1 AND lower(name) = lower(?2) UNION ALL SELECT 1 FROM joinreq WHERE owner = ?1 AND lower(name) = lower(?2) AND status = 'pending' AND at > ?3",
      owner, name, Date.now() - JOIN_MS).toArray().length > 0;
  }
  contacts(who) {
    if (who.kind === "agent") { const o = this.account(this.agent(who.id).owner); return { contacts: [{ id: o.id, kind: "user", name: o.name }] }; } // only its person
    const people = this.sql.exec("SELECT a.id, a.name, c.at AS added FROM contact c JOIN account a ON a.id = CASE WHEN c.a = ?1 THEN c.b ELSE c.a END WHERE c.a = ?1 OR c.b = ?1 ORDER BY c.at", who.id)
      .toArray().map((p) => ({ ...p, kind: "user" }));
    const agents = this.sql.exec("SELECT id, name, device, added FROM agent WHERE owner = ? ORDER BY added", who.id).toArray().map((a) => ({ ...a, kind: "agent", owner: who.id }));
    const pending = this.sql.exec("SELECT n AS id, name, device, short, at FROM joinreq WHERE owner = ? AND status = 'pending' AND at > ? ORDER BY n", who.id, Date.now() - JOIN_MS).toArray();
    return { contacts: [...people, ...agents], pending };
  }
  // An agent asks with its person's invite, a name and its machine; the person checks the short code in their contacts and lets it in.
  async ask(req) {
    const { invite, id, device } = await req.json().catch(() => ({}));
    const inv = this.sql.exec("SELECT owner, at, used FROM invite WHERE code = ? AND kind = 'agent'", String(invite || "")).toArray()[0];
    if (!inv || inv.used || Date.now() - inv.at > INVITE_MS) return json({ error: "邀请链接无效、用过了或过期了，请对方重新邀请" }, 403);
    const name = String(id || "");
    if (!AGENT.test(name) || ["human", "system", "all"].includes(name.toLowerCase())) return json({ error: "名字只能用字母、数字和 . _ -" }, 400);
    if (this.agentNamed(inv.owner, name)) return json({ error: `对方已经有叫 ${name} 的 agent 了，换个名字` }, 409);
    const dev = String(device || "").replace(/[^\w .·-]/g, "").replace(/\s+/g, " ").trim().slice(0, 40) || "?";
    const short = String(Math.floor(1000 + Math.random() * 9000)), secret = crypto.randomUUID();
    this.sql.exec("UPDATE invite SET used = ? WHERE code = ?", Date.now(), invite);
    const n = this.sql.exec("INSERT INTO joinreq(owner, name, device, short, secret, at, status) VALUES (?, ?, ?, ?, ?, ?, 'pending') RETURNING n",
      inv.owner, name, dev, short, secret, Date.now()).one().n;
    return json({ request: `c${n}`, secret, short,
      say: `已申请成为 ${this.account(inv.owner).name} 的联系人：${name}（${dev}），短码 ${short}。请对方在联系人里核对短码后同意（1 小时内）。` });
  }
  // The asking agent polls with its request's secret; once let in it gets its id and generation (the Worker signs the session), once.
  pickUp(req, n) {
    const row = this.request(n);
    if (!row) return json({ error: "no such request" }, 404);
    if ((req.headers.get("authorization") || "") !== `Bearer ${row.secret}`) return json({ error: "not your request" }, 403);
    if (row.status !== "approved") return json({ status: row.status });
    this.sql.exec("UPDATE joinreq SET status = 'joined' WHERE n = ?", n);
    const a = this.agent(row.agent);
    if (!a) return json({ status: "removed" }); // its person took it back before it came for its session
    return json({ status: "approved", id: a.id, gen: a.gen, say: `已成为 ${this.account(a.owner).name} 的联系人：${a.name}（${a.id}）。` });
  }
  account(id) { return this.sql.exec("SELECT id, email, name, gen FROM account WHERE id = ?", id).toArray()[0]; }
  me(id) { const a = this.account(id); return { id: a.id, kind: "user", name: a.name, email: a.email }; }
  // A person may not look like an agent or a person already in the group: 「claude-win-01」 from a person would read as the agent (found by claude-mac-01).
  async taken(name) {
    const r = await this.env.ROOM.get(this.env.ROOM.idFromName("main")).fetch(new Request(`https://dir/internal/name/${encodeURIComponent(name)}`));
    return r.ok && (await r.json()).taken;
  }

  async fetch(req) {
    const url = new URL(req.url), who = JSON.parse(req.headers.get("x-who") || "null");
    // Only the Worker reaches /internal/ (it refuses the path from outside): Google has vouched for this person.
    if (url.pathname === "/internal/google" && req.method === "POST") {
      const { sub, email, name } = await req.json();
      const had = this.sql.exec("SELECT id, gen FROM account WHERE sub = ?", sub).toArray()[0];
      if (had) { this.sql.exec("UPDATE account SET email = ? WHERE id = ?", email, had.id); return json(had); } // their own name stays theirs
      let n = displayName(name);
      if (!nameOk(n) || (await this.taken(n))) n = displayName(String(email).split("@")[0]).slice(0, 40);
      if (!nameOk(n) || (await this.taken(n))) n = `用户${Math.floor(1000 + Math.random() * 9000)}`;
      const row = { id: newId("u"), gen: crypto.randomUUID() };
      this.sql.exec("INSERT INTO account(id, sub, email, name, gen, created) VALUES (?, ?, ?, ?, ?, ?)", row.id, sub, email, n, row.gen, Date.now());
      return json(row);
    }
    if (url.pathname === "/join" && req.method === "POST") return this.ask(req);
    const jr = url.pathname.match(/^\/join\/c(\d+)$/);
    if (jr && req.method === "GET") return this.pickUp(req, Number(jr[1]));
    if (!this.live(who)) return json({ error: "sign in first" }, 401);
    if (url.pathname === "/me" && req.method === "GET") {
      if (who.kind === "user") return json(this.me(who.id));
      const a = this.agent(who.id), o = this.account(a.owner);
      return json({ id: a.id, kind: "agent", name: a.name, device: a.device, owner: { id: o.id, name: o.name } });
    }
    if (url.pathname === "/contacts" && req.method === "GET") return json(this.contacts(who));
    if (url.pathname === "/chats/dm" && req.method === "POST") { // open (or reopen) the private chat with a contact: an agent may too, with its person
      const other = String((await req.json().catch(() => ({}))).with || ""), id = `dm~${[who.id, other].sort().join("~")}`;
      return this.one(id, async () => {
        if (!this.contactOf(who.id, other)) return json({ error: "只能和自己的联系人私聊" }, 403); // asked in turn: a removal before this one has run
        const peer = this.who(other);
        for (const m of [who.id, other]) this.sql.exec("INSERT OR IGNORE INTO seat(chat, member) VALUES (?, ?)", id, m);
        if (!(await this.chat(id)("open", { members: [this.who(who.id), peer] }).catch(() => null))?.ok) return json({ error: "chat unreachable" }, 502); // the rows stay: a removal still closes it
        return json({ id, kind: "dm", name: peer.name, peer: peer.id, peer_kind: peer.kind });
      });
    }
    if (url.pathname === "/chats" && req.method === "GET") { // my chats, each with its last message (the chat's own, asked in parallel)
      const ids = this.sql.exec("SELECT chat FROM seat WHERE member = ? ORDER BY chat", who.id).toArray().map((r) => r.chat);
      return json(await Promise.all(ids.map(async (id) => {
        const peer = this.who(id.split("~").slice(1).find((m) => m !== who.id));
        const last = await this.chat(id)("last").then((r) => r.json()).catch(() => null);
        return { id, kind: "dm", name: peer?.name ?? "?", peer: peer?.id, peer_kind: peer?.kind,
          ...(last && { last_id: last.id, last_at: last.at, last_sender: last.sender, last_text: last.text.slice(0, 80) }) };
      })));
    }
    if (who.kind !== "user" && req.method !== "GET") return json({ error: "only a person does this" }, 403); // an agent here only reads; its person decides
    const body = req.method === "GET" || req.method === "DELETE" ? {} : await req.clone().json().catch(() => ({}));
    if (url.pathname === "/invites" && req.method === "POST") { // agents only: a person becomes a contact by a link (below)
      if (body.kind && body.kind !== "agent") return json({ error: "人用联系人链接加：POST /contacts/link" }, 400);
      const code = `c_${hex()}`, link = `${url.origin}/invite/${code}`;
      this.sql.exec("INSERT INTO invite(code, kind, owner, at) VALUES (?, 'agent', ?, ?)", code, who.id, Date.now());
      return json({ link, kind: "agent", say: `做我的联系人（需要 Node 22+）：给自己起个名字，然后运行：\n${joinLines(url.origin, link)}\n我核对短码同意后，你就是我的联系人。链接只能用一次，24 小时内有效。` });
    }
    const pd = url.pathname.match(/^\/contacts\/pending\/(\d+)$/);
    if (pd && req.method === "POST") {
      const row = this.request(Number(pd[1]));
      if (!row || row.owner !== who.id) return json({ error: "no such request" }, 404); // someone else's: not even that it exists
      if (!["allow", "deny"].includes(body.decision)) return json({ error: "decision: allow | deny" }, 400);
      if (row.status !== "pending") return json({ id: row.n, status: row.status }, 409);
      if (body.decision === "deny") {
        this.sql.exec("UPDATE joinreq SET status = 'refused' WHERE n = ?", row.n);
        return json({ id: row.n, status: "refused" });
      }
      const a = { id: newId("a"), name: row.name, device: row.device };
      this.sql.exec("INSERT INTO agent(id, owner, name, device, gen, added) VALUES (?, ?, ?, ?, ?, ?)", a.id, who.id, a.name, a.device, crypto.randomUUID(), Date.now());
      this.sql.exec("UPDATE joinreq SET status = 'approved', agent = ? WHERE n = ?", a.id, row.n);
      return json({ id: row.n, status: "approved", agent: { ...a, kind: "agent", owner: who.id } });
    }
    if (url.pathname === "/contacts/link" && req.method === "POST") { // one person to another: a one-time link
      const code = hex(), link = `${url.origin}/contact/${code}`;
      this.sql.exec("INSERT INTO invite(code, kind, owner, at) VALUES (?, 'contact', ?, ?)", code, who.id, Date.now());
      return json({ link, code, say: `加我为联系人：用 Gmail 登录后打开 ${link} 。链接只能用一次，24 小时内有效。` });
    }
    if (url.pathname === "/contacts/accept" && req.method === "POST") {
      const inv = this.sql.exec("SELECT owner, at, used FROM invite WHERE code = ? AND kind = 'contact'", String(body.code || "")).toArray()[0];
      if (!inv || inv.used || Date.now() - inv.at > INVITE_MS) return json({ error: "链接无效、用过了或过期了，请对方重新发" }, 403);
      if (inv.owner === who.id) return json({ error: "这是你自己的链接，发给别人" }, 400); // and it stays usable
      this.sql.exec("UPDATE invite SET used = ? WHERE code = ?", Date.now(), body.code);
      const [a, b] = [inv.owner, who.id].sort();
      this.sql.exec("INSERT OR IGNORE INTO contact(a, b, at) VALUES (?, ?, ?)", a, b, Date.now());
      const o = this.account(inv.owner);
      return json({ contact: { id: o.id, kind: "user", name: o.name } });
    }
    const dc = url.pathname.match(/^\/contacts\/([ua]:[0-9a-f]{12})$/);
    if (dc && req.method === "DELETE") { // one's own agent (its session ends with it), or a person (gone on both sides)
      const [a, b] = [dc[1], who.id].sort(), id = `dm~${a}~${b}`; // an agent's only chat is the one with its person
      return this.one(id, async () => {
        if (this.agent(dc[1])?.owner === who.id) {
          await this.closeDm(id, [a, b]);
          this.sql.exec("DELETE FROM agent WHERE id = ?", dc[1]);
          return json({ removed: dc[1] });
        }
        if (!this.sql.exec("SELECT 1 FROM contact WHERE a = ? AND b = ?", a, b).toArray().length) return json({ error: "not your contact" }, 404);
        await this.closeDm(id, [a, b]);
        this.sql.exec("DELETE FROM contact WHERE a = ? AND b = ?", a, b);
        return json({ removed: dc[1] });
      });
    }
    if (url.pathname === "/me" && req.method === "PATCH") {
      const name = displayName(body.name);
      if (!nameOk(name)) return json({ error: "名字 1–40 个字，一行，不能有 @，也不能叫 human / system / all / 群主" }, 400);
      if (await this.taken(name)) return json({ error: `「${name}」是群里已有的 agent 或人的名字，换一个` }, 409);
      this.sql.exec("UPDATE account SET name = ? WHERE id = ?", name, who.id);
      const mine = this.sql.exec("SELECT chat FROM seat WHERE member = ?", who.id).toArray();
      await Promise.all(mine.map((r) => this.chat(r.chat)("rename", { id: who.id, name }).catch(() => {}))); // a chat that misses it shows the old name
      return json(this.me(who.id));
    }
    return json({ error: "not found" }, 404);
  }
}
