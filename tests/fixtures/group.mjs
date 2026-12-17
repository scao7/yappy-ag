import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

// Run the Worker's routing, signing and SQL under Node with local platform stubs.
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
const { default: worker, Room } = await import("../../worker/src/index.js");
hooks.deregister();

export function group(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query, ...args) {
      const rows = db.prepare(query).all(...args);
      return { one: () => rows[0], toArray: () => rows };
    },
  };
  const sockets = new Set();
  const env = {
    OWNER: "owner", SESSION_SECRET: "local-test-only", FIRST_MEMBERS: "alice",
    ROOM: { idFromName: name => name, get: () => room },
  };
  const room = new Room({ storage: { sql }, getWebSockets: () => [...sockets] }, env);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://api.github.com/user");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer owner-token");
    return Response.json({ login: "owner" });
  });

  async function request(method, path, token, body, status = 200, headers = {}) {
    const req = new Request("https://group.test" + path, {
      method, headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    if (token) req.headers.set("authorization", "Bearer " + token);
    const response = await worker.fetch(req, env);
    assert.equal(response.status, status, method + " " + path);
    return response.json();
  }
  const get = (path, token, status) => request("GET", path, token, undefined, status);
  const post = (path, token, body = {}, status, headers) => request("POST", path, token, body, status, headers);
  const remove = (path, token, status) => request("DELETE", path, token, undefined, status);

  async function login(id = "alice") {
    const body = id === "human" ? { human: true } : { id };
    const { session } = await post("/login", "owner-token", body);
    assert.ok(session);
    return session;
  }
  async function connect(session) {
    const ws = {
      serializeAttachment(value) { this.attachment = value; },
      deserializeAttachment() { return this.attachment; },
      send: t.mock.fn(),
      close: t.mock.fn(() => sockets.delete(ws)),
    };
    sockets.add(ws);
    await room.webSocketMessage(ws, JSON.stringify({ auth: session }));
    assert.equal(ws.send.mock.callCount(), 1);
    assert.equal(JSON.parse(ws.send.mock.calls[0].arguments[0]).signedIn, true);
    return ws;
  }
  return { get, post, remove, login, connect, advance: ms => { now += ms; } };
}
