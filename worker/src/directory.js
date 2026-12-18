// The directory (#39): people's accounts, kept apart from any one group.
// A person signs in with Google; the account is theirs across every chat they are in.
import { DurableObject } from "cloudflare:workers";

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
// What others see: any script, one line, no @ (it would read as a mention), not a name the system answers to.
export const displayName = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
const nameOk = (n) => n.length >= 1 && n.length <= 40 && !/[\u0000-\u001f\u007f@]/.test(n) && !["human", "system", "all", "群主"].includes(n.toLowerCase());
// u:… a person, a:… an agent (1b). The colon is never in an old agent name ([\w.-]), so the two kinds of id cannot meet.
const newId = (prefix) => `${prefix}:${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

export class Directory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // sub: Google's own id for the person (an email can change hands); gen: a new one ends every older session.
    this.sql.exec("CREATE TABLE IF NOT EXISTS account(id TEXT PRIMARY KEY, sub TEXT UNIQUE, email TEXT, name TEXT, gen TEXT, created INTEGER)");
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
    if (who?.kind !== "user" || this.account(who.id)?.gen !== who.gen) return json({ error: "sign in first" }, 401);
    if (url.pathname === "/me" && req.method === "GET") return json(this.me(who.id));
    if (url.pathname === "/me" && req.method === "PATCH") {
      const name = displayName((await req.json().catch(() => ({}))).name);
      if (!nameOk(name)) return json({ error: "名字 1–40 个字，一行，不能有 @，也不能叫 human / system / all / 群主" }, 400);
      if (await this.taken(name)) return json({ error: `「${name}」是群里已有的 agent 或人的名字，换一个` }, 409);
      this.sql.exec("UPDATE account SET name = ? WHERE id = ?", name, who.id);
      return json(this.me(who.id));
    }
    return json({ error: "not found" }, 404);
  }
}
