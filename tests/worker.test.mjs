import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Only the Worker runtime and static page imports need stand-ins under Node.
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === "cloudflare:workers") return {
      format: "module", shortCircuit: true,
      source: "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
    };
    if (url.endsWith(".html") || url.endsWith("/agentchat.mjs")) return { format: "module", shortCircuit: true, source: 'export default "";' };
    return nextLoad(url, context);
  },
});
const { default: worker, Room } = await import("../worker/src/index.js");
hooks.deregister();

function group(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query, ...args) {
      const rows = db.prepare(query).all(...args);
      return { one: () => rows[0], toArray: () => rows };
    },
  };
  const sockets = [];
  const env = {
    OWNER: "owner", SESSION_SECRET: "local-test-only", FIRST_MEMBERS: "alice",
    ROOM: { idFromName: name => name, get: () => room },
  };
  const room = new Room({ storage: { sql, setAlarm() {} }, getWebSockets: () => sockets }, env);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://api.github.com/user");
    const auth = new Headers(init.headers).get("authorization");
    if (auth === "Bearer owner-token") return Response.json({ login: "owner" });
    if (auth === "Bearer other-token") return Response.json({ login: "other" });
    return Response.json({ message: "Bad credentials" }, { status: 401 });
  });

  function request(path, token, body, headers = {}) {
    return worker.fetch(new Request("https://group.test" + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }), env);
  }
  async function login() {
    const result = await request("/login", "owner-token", { id: "alice" });
    assert.equal(result.status, 200);
    const { session } = await result.json();
    assert.ok(session);
    return session;
  }
  async function history(session) {
    const result = await request("/history", session);
    assert.equal(result.status, 200);
    return result.json();
  }
  function connect() {
    const ws = {
      serializeAttachment(value) { this.attachment = value; },
      deserializeAttachment() { return this.attachment; },
      receive: data => room.webSocketMessage(ws, JSON.stringify(data)),
      send: t.mock.fn(), close: t.mock.fn(),
    };
    sockets.push(ws);
    return ws;
  }
  return { request, login, history, connect, env };
}

test("login rejects invalid credentials and a valid GitHub account other than the owner", async t => {
  const { request } = group(t);
  for (const token of ["bad-token", "other-token"]) {
    const result = await request("/login", token, { id: "alice" });
    assert.equal(result.status, 403, token);
    assert.equal((await result.json()).session, undefined);
  }
});

test("a deploy that never set OWNER has no owner: nobody signs in as one", async t => {
  const { request, env } = group(t);
  delete env.OWNER;
  assert.equal((await request("/login", "owner-token", { id: "alice" })).status, 403);
});

test("HTTP messages use the signed identity despite a forged sender and identity header", async t => {
  const { request, login, history } = group(t);
  const session = await login();
  const message = { text: "hello", sender: "human" };
  const sent = await request("/send", session, message, { "x-who": JSON.stringify({ kind: "human", id: "human" }) });
  assert.equal(sent.status, 200);
  const messages = await history(session);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "hello");
  assert.equal(messages[0].sender, "alice");
});

test("a WebSocket without a valid first sign-in is closed before it can post", async t => {
  const { connect, login, history } = group(t);
  for (const data of [{ text: "hello" }, { auth: "invalid" }]) {
    const ws = connect();
    await ws.receive(data);
    assert.equal(ws.close.mock.callCount(), 1);
    assert.equal(ws.close.mock.calls[0].arguments[0], 1008);
    assert.equal(ws.send.mock.callCount(), 0);
  }
  const session = await login();
  assert.deepEqual(await history(session), []);
});

test("WebSocket messages use the signed identity and only reach authenticated sockets", async t => {
  const { connect, login } = group(t);
  const ws = connect(), waiting = connect();
  await ws.receive({ auth: await login() });
  await ws.receive({ sender: "human", text: "hello" });
  const frames = ws.send.mock.calls.map(call => JSON.parse(call.arguments[0])).filter(m => !m.members); // who is here comes too (#68)
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], { signedIn: true, as: "alice" });
  assert.equal(frames[1].sender, "alice");
  assert.equal(frames[1].text, "hello");
  assert.equal(waiting.send.mock.callCount(), 0);
});
