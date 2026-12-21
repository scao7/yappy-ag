import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";
import { acceptSocket, acknowledgeClose } from "../worker/src/common.js";
const { default: worker } = await import("../worker/src/index.js");

const host = "https://team.example.org";
const send = (g, path, init) => worker.fetch(new Request(host + path, init), g.env);
const post = (g, path, value, headers = {}) => send(g, path, {
  method: "POST", headers, body: JSON.stringify(value),
});
const ip = { "cf-connecting-ip": "192.0.2.4" };

test("public first setup requires the deployment code, locks once and keeps the existing password", async t => {
  const g = group(t);
  const password = "example-owner-password", setupCode = crypto.randomUUID();
  const setup = data => post(g, "/human/setup", { password, ...data });
  assert.equal((await setup({})).status, 403);
  g.env.OWNER_SETUP_CODE = "short";
  assert.equal((await setup({ setupCode: "short" })).status, 403);
  g.env.OWNER_SETUP_CODE = setupCode;
  const state = await (await send(g, "/human/state")).json();
  assert.equal(state.setup, "code");
  assert.ok(!JSON.stringify(state).includes(setupCode));
  assert.equal((await setup({ setupCode: "other" })).status, 403);
  const pair = await Promise.all([setup({ setupCode }), setup({ setupCode })]);
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 409]);
  delete g.env.OWNER_SETUP_CODE;
  assert.equal((await setup({ setupCode })).status, 409);
  assert.equal((await post(g, "/human/login", { password })).status, 200);
  const failures = await Promise.all(Array.from({ length: 7 }, () => post(g, "/human/login", { password: "incorrect" })));
  assert.deepEqual(failures.map(r => r.status).sort(), [403, 403, 403, 403, 403, 429, 429]);
});

test("separate sign-in, socket, public and verified identity budgets do not use credentials or forwarding hints", async t => {
  const keys = [];
  const deny = { limit: async ({ key }) => { keys.push(key); return { success: false }; } };
  const g = group(t);
  const a = await g.user("a@example.org"), b = await g.user("b@example.org");
  g.env.ENTRY_LIMIT = g.env.TRAFFIC_LIMIT = deny;
  const headers = { ...ip, "x-forwarded-for": "198.51.100.99" };
  for (const path of ["/login", "/join", "/auth/google", "/auth/google/callback", "/invite/private", "/person/login", "/human/setup"]) {
    const r = await send(g, path, { headers });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "60");
    assert.equal(keys.at(-1), "yappy:team.example.org:entry:192.0.2.4");
  }
  for (const token of [a, b, a + "~extra", "bad"]) {
    const r = await send(g, "/chats", { headers: { ...headers, authorization: "Bearer " + token } });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "10");
    assert.ok(!keys.at(-1).includes(token));
  }
  assert.match(keys.at(-4), /:api:user:u:/);
  assert.notEqual(keys.at(-4), keys.at(-3));
  assert.equal(keys.at(-2), keys.at(-1));
  assert.equal(keys.at(-1), "yappy:team.example.org:public:192.0.2.4");
  const ws = await send(g, "/ws", { headers: { ...ip, upgrade: "websocket" } });
  assert.equal(ws.status, 429);
  assert.equal(keys.at(-1), "yappy:team.example.org:ws:192.0.2.4");
});

test("an unavailable rate limiter blocks new sign-ins and handshakes but lets existing API sessions work", async t => {
  const g = group(t), account = await g.user();
  g.env.ENTRY_LIMIT = g.env.TRAFFIC_LIMIT = { limit: async () => { throw Error("unavailable"); } };
  assert.equal((await send(g, "/auth/google", { headers: ip })).status, 503);
  assert.equal((await send(g, "/me/ws", { headers: { ...ip, upgrade: "websocket" } })).status, 503);
  assert.equal((await send(g, "/chats", { headers: { authorization: "Bearer " + account } })).status, 200);
});

test("reject cross-site writes and upgrades, allow same-site browsers and native clients", async t => {
  const g = group(t), authorization = "Bearer " + await g.login();
  for (const origin of ["https://other.example.org", "null", host + ".example.org"]) {
    assert.equal((await send(g, "/me/ws", { headers: { origin, upgrade: "websocket" } })).status, 403);
    assert.equal((await post(g, "/send", { text: "ignore" }, { origin, authorization })).status, 403);
  }
  for (const headers of [{ authorization, origin: host }, { authorization }])
    assert.equal((await post(g, "/send", { text: "hello" }, headers)).status, 200);
  assert.equal((await (await send(g, "/history", { headers: { authorization } })).json()).length, 2);
});

test("limit the body both before and during streaming, including multibyte text", async t => {
  const g = group(t), method = "POST";
  assert.equal((await send(g, "/join", { method, headers: { "content-length": "65537" }, body: "{}" })).status, 413);
  const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(65536)); c.enqueue(new Uint8Array(1)); c.close(); } });
  assert.equal((await send(g, "/join", { method, body, duplex: "half" })).status, 413);
  assert.equal((await post(g, "/join", { text: "试".repeat(23000) })).status, 413);
  assert.equal((await post(g, "/login", {}, { "content-encoding": "gzip" })).status, 415);
  assert.equal((await send(g, "/?" + "x".repeat(8192))).status, 414);
});

test("each HTML response authorizes only its own scripts and blocks framing, caching and referrers", async t => {
  const g = group(t), seen = new Set();
  for (const path of ["/", "/signin", "/group/example", "/"]) {
    const r = await send(g, path);
    const csp = r.headers.get("content-security-policy");
    const nonce = csp.match(/script-src 'nonce-([a-f0-9]{32})'/)[1];
    assert.ok(!seen.has(nonce));
    seen.add(nonce);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /connect-src 'self' wss:\/\/team\.example\.org/);
    assert.doesNotMatch(csp, /unsafe-eval/);
    for (const tag of (await r.text()).match(/<script[^>]*>/g)) assert.equal(tag, '<script nonce="' + nonce + '">');
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
  assert.equal((await send(g, "/chats")).headers.get("cache-control"), "no-store");
});

test("all three socket handlers reject malformed auth, binary and oversized frames before dispatch", async t => {
  const g = group(t);
  for (const obj of [g.room, g.env.DIR.get(), g.env.CHAT.get("demo")]) {
    for (const [data, code] of [["null", 1007], ["[]", 1007], ["{", 1007], [new ArrayBuffer(1), 1003],
      ["a".repeat(32769), 1009], ["好".repeat(11000), 1009], ['{"auth":{}}', 1008]]) {
      const close = t.mock.fn();
      await obj.webSocketMessage({ close, deserializeAttachment() {} }, data);
      assert.equal(close.mock.calls[0].arguments[0], code);
    }
  }
  const ws = await g.meSocket(await g.user());
  await g.env.DIR.get().webSocketMessage(ws, "{}");
  assert.equal(ws.close.mock.calls[0].arguments[0], 1008);
});

test("only an idle unauthenticated socket times out, and normal sockets need no heartbeat", async t => {
  const g = group(t), auth = await g.login();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  function connect() {
    const ws = { readyState: 1, close: t.mock.fn(), send() {},
      serializeAttachment(value) { this.value = value; }, deserializeAttachment() { return this.value; } };
    acceptSocket({ acceptWebSocket(s) { g.sockets.add(s); } }, ws);
    return ws;
  }
  const idle = connect(), live = connect(), closed = connect();
  await g.room.webSocketMessage(live, JSON.stringify({ auth }));
  acknowledgeClose(closed, 1000);
  t.mock.timers.tick(10001);
  assert.equal(idle.close.mock.calls[0].arguments[0], 1008);
  assert.equal(live.close.mock.callCount(), 0);
  assert.equal(closed.close.mock.callCount(), 1);
  assert.equal((await g.tryConnect(auth + "~invalid")).close.mock.calls[0].arguments[0], 1008);
});

test("the original room also rejects an incomplete or visually misleading approval", async t => {
  const g = group(t), agent = await g.login();
  const { session } = await g.post("/human/setup", null, { password: "owner-password" });
  for (const what of ["x".repeat(1501), "ok\u202ewrong", "x\rhidden"])
    await g.post("/approval", agent, { what }, 400);
  assert.deepEqual(await g.get("/history", session), []);
});
