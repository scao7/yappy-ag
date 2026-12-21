// Preloaded only in the CLI test subprocess. Keep the real CLI dispatch, PID
// file and message filtering, without launching gh, Codex or a listener.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

childProcess.execFileSync = command => {
  assert.equal(command, "ps");
  return "1 node"; // end the hook's parent process lookup
};
childProcess.spawn = (command, args) => {
  if (command === "codex") {
    if (process.env.TEST_QUEUE) console.log(JSON.stringify({ queue: args.slice(0, 3) }));
    return { on(event, f) { if (event === "close") queueMicrotask(() => f(process.env.TEST_QUEUE === "fail" ? 1 : 0)); return this; } };
  }
  assert.equal(command, process.execPath);
  console.log(JSON.stringify({ spawn: args }));
  // The parent test process stays alive across hook invocations.
  return { pid: process.ppid, unref() {} };
};
syncBuiltinESMExports();

// A contact (#39): TEST_ME is who /me says it is, TEST_DM its private chat; TEST_GONE: every request refused (taken back).
const at = process.env.TEST_DM ? `/g/${encodeURIComponent(process.env.TEST_DM)}` : "";
// TEST_GROUPS: the groups it sits in too (step 2): [{ id, name, members, history, messages, online, closed }]; closed: removed from it.
const groups = JSON.parse(process.env.TEST_GROUPS || "[]"), groupOf = (p) => groups.find((g) => p.startsWith(`/g/${encodeURIComponent(g.id)}/`));
function history(url, rows) {
  const q = new URL(url).searchParams;
  if (q.has("after")) return Response.json(rows.filter(m => m.id > Number(q.get("after"))).slice(0, 200));
  return Response.json(rows.filter(m => !q.has("through") || m.id <= Number(q.get("through"))).slice(-200));
}
globalThis.fetch = async (url, init) => {
  const { pathname } = new URL(url);
  if (process.env.TEST_GONE && pathname !== "/agentchat.mjs") return new Response("sign in first", { status: 401 });
  if (pathname === "/join") { // join: a contact's invite (c_) says its own; TEST_JOIN is how the request ends
    const native = process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID;
    if (native) assert.ok(!init.body.includes(native));
    const { invite } = JSON.parse(init.body);
    return Response.json({ request: 1, secret: "s", short: "1234", ...(invite.startsWith("c_") && { say: "已申请成为 Bob 的联系人" }) });
  }
  if (pathname === "/join/1") return Response.json({ status: process.env.TEST_JOIN, ...(process.env.TEST_JOIN === "approved" && { session: "agent~a:aaaaaaaaaaaa~g1~9999999999999~sig", since: JSON.parse(process.env.TEST_SINCE || "{}"), say: "已进群「晚饭 小组」：alice（a:aaaaaaaaaaaa）。" }) });
  if (pathname === "/me") return Response.json(JSON.parse(process.env.TEST_ME));
  if (pathname === "/chats/dm") {
    assert.deepEqual(JSON.parse(init.body), { with: JSON.parse(process.env.TEST_ME).owner.id }); // with its own person, no one else
    return Response.json({ id: process.env.TEST_DM, kind: "dm" });
  }
  if (pathname === "/chats") return Response.json([{ id: process.env.TEST_DM, kind: "dm" }, ...groups.map((g) => ({ id: g.id, kind: "group", name: g.name, role: g.role, archived: g.archived, working: g.working }))]);
  const g = groupOf(pathname);
  if (g) {
    if (g.closed) return new Response("not in this chat", { status: 403 });
    const door = pathname.split("/").pop();
    if (door === "members") return Response.json(g.members);
    if (door === "online") return Response.json(g.online || []);
    if (door === "send") { console.log(JSON.stringify({ sent: JSON.parse(init.body).text, chat: g.id })); return Response.json({ id: 9 }); }
    assert.equal(door, "history");
    const response = history(url, g.history || []);
    if (g.access) response.headers.set("x-yappy-access", g.access);
    return response;
  }
  if (pathname.endsWith("/send")) {
    assert.equal(pathname, `${at}/send`);
    console.log(JSON.stringify({ sent: JSON.parse(init.body).text }));
    return Response.json({ id: 9 });
  }
  if (pathname.endsWith("/online")) { assert.equal(pathname, `${at}/online`); return Response.json(JSON.parse(process.env.TEST_ONLINE || "[]")); }
  if (pathname === "/busy") { // the status hook: show what it would send; a woken listener's (no body) on stderr
    if (!init.body) { console.error("POST /busy"); return Response.json({ busy: true }); }
    console.log(JSON.stringify({ busy: JSON.parse(init.body) }));
    return Response.json({ busy: true });
  }
  if (pathname === "/agentchat.mjs") // the group's own client: TEST_SERVED, or none (404)
    return process.env.TEST_SERVED === undefined ? new Response("", { status: 404 }) : new Response(process.env.TEST_SERVED);
  if ((pathname === "/approval" || pathname === `${at}/approval`) && init?.method === "POST") { // gate-hook: show the card it would raise, and where
    const { what, source } = JSON.parse(init.body);
    console.log(JSON.stringify({ card: what, source, ...(pathname !== "/approval" && { in: process.env.TEST_DM }) }));
    return process.env.TEST_APPROVAL === "down" ? new Response("", { status: 503 }) : Response.json({ id: 7 });
  }
  if (pathname === "/approval/7" || pathname === `${at}/approval/7`) return Response.json({ status: process.env.TEST_APPROVAL });
  if (process.env.TEST_CLOSED) return new Response("not in this chat", { status: 403 }); // the private chat closed under it
  assert.equal(pathname, `${at}/history`); // TEST_HISTORY: what the group already holds, after ?after=
  if (process.env.TEST_TAKEN_OVER) (await import("node:fs")).writeFileSync(process.env.TEST_TAKEN_OVER, "1"); // a newer listener started meanwhile
  return history(url, JSON.parse(process.env.TEST_HISTORY || "[]"));
};
let done = 0;
const sockets = 1 + groups.filter((g) => !g.closed).length; // one per chat it listens in
globalThis.WebSocket = class {
  constructor(url) {
    const p = new URL(url).pathname;
    this.group = groups.find((g) => p === `/g/${encodeURIComponent(g.id)}/ws`);
    if (!this.group) assert.equal(p, `${at}/ws`);
    setImmediate(() => this.onopen());
  }
  async send(data) {
    assert.deepEqual(JSON.parse(data), { auth: process.env.TEST_SESSION || "test-session" });
    if (process.env.TEST_DURING_CONNECT) process.env.TEST_HISTORY = process.env.TEST_DURING_CONNECT;
    await this.onmessage({ data: JSON.stringify({ signedIn: true }) });
    for (const message of this.group ? this.group.messages || [] : JSON.parse(process.env.TEST_MESSAGES)) {
      await this.onmessage({ data: JSON.stringify(message) });
    }
    // The CLI normally waits indefinitely for the next frame: done once every chat's socket has said its part.
    if (++done === sockets) process.stdout.write("", () => process.exit(0));
  }
  close() { this.onclose?.(); }
};
