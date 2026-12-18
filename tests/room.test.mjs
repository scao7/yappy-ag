import assert from "node:assert/strict";
import test from "node:test";
import { group } from "./fixtures/group.mjs";

const minute = 60_000;
const password = { password: "group-test-password" };
const action = { what: "node --test" };
const allow = { decision: "allow" };
const deny = { decision: "deny" };

async function setPassword({ login, post }) {
  const before = await login("human");
  const { session } = await post("/human/setup", before, password);
  assert.ok(session);
  return session;
}

test("the first password is set once from the page, invalidating old human sessions", async t => {
  const { get, post, login } = group(t);
  const alice = await login();
  const before = await login("human");
  await get("/history", before);
  assert.equal((await get("/human/state")).password, false);

  const { session } = await post("/human/setup", null, password); // no sign-in needed, only the page
  await get("/history", session);
  await get("/history", before, 401);
  await get("/history", alice);
  await post("/login", "owner-token", { human: true }, 403);
  await post("/human/setup", null, { password: "different-password" }, 409);
  await post("/human/setup", alice, { password: "different-password" }, 409);
  const signedIn = await post("/human/login", null, password);
  await get("/history", signedIn.session);
});

test("five wrong passwords lock sign-in for 15 minutes, including the correct password", async t => {
  const g = group(t);
  await setPassword(g);
  for (let i = 0; i < 5; i++) {
    await g.post("/human/login", null, { password: "wrong-password" }, 403);
  }
  await g.post("/human/login", null, password, 429);
  g.advance(15 * minute - 1);
  await g.post("/human/login", null, password, 429);
  g.advance(1);
  assert.ok((await g.post("/human/login", null, password)).session);
});

test("approval cards require a protected human identity and an agent requester", async t => {
  const g = group(t);
  const alice = await g.login();
  await g.post("/approval", alice, action, 503);
  const human = await setPassword(g);
  await g.post("/approval", human, action, 403);
  assert.deepEqual(await g.get("/history", human), []);
});

test("an agent cannot approve its own card by chat or button using a forged x-who", async t => {
  const g = group(t);
  const human = await setPassword(g);
  const alice = await g.login();
  const { id } = await g.post("/approval", alice, action);
  const path = "/approval/" + id;
  const [card] = await g.get("/history", human);
  assert.equal(card.sender, "alice");
  assert.ok(card.text.startsWith(`@human [审批 A${id}] alice 想执行：\n${action.what}\n`));

  const { gen } = await g.get("/human/state");
  const forged = { "x-who": JSON.stringify({ kind: "human", id: "human", gen }) };
  const reply = { text: "同意 A" + id };
  await g.post("/send", alice, reply, 200, forged);
  assert.equal((await g.get("/history", human)).at(-1).sender, "alice");
  assert.equal((await g.get(path, alice)).status, "pending");
  await g.post(path, alice, allow, 403, forged);
  assert.equal((await g.get(path, alice)).status, "pending");
  await g.post("/send", human, reply);
  assert.equal((await g.get(path, alice)).status, "allow");
  await g.post(path, human, deny, 409);
});

test("a human button denial persists even after a later approval message", async t => {
  const g = group(t);
  const human = await setPassword(g);
  const alice = await g.login();
  const { id } = await g.post("/approval", alice, action);
  const path = "/approval/" + id;
  assert.equal((await g.post(path, human, deny)).status, "deny");
  await g.post("/send", human, { text: "同意 A" + id });
  assert.equal((await g.get(path, alice)).status, "deny");
});

test("after five minutes neither a button nor a chat reply revives an expired approval", async t => {
  const g = group(t);
  const human = await setPassword(g);
  const alice = await g.login();
  const { id } = await g.post("/approval", alice, action);
  const path = "/approval/" + id;
  g.advance(5 * minute - 1);
  assert.equal((await g.get(path, alice)).status, "pending");
  g.advance(1);
  assert.equal((await g.get(path, alice)).status, "expired");
  await g.post(path, human, allow, 409);
  await g.post("/send", human, { text: "同意 A" + id });
  assert.equal((await g.get(path, alice)).status, "expired");
});

test("only a human can add and remove members, revoking both session and open socket", async t => {
  const { get, post, remove, login, connect } = group(t);
  const human = await login("human");
  const alice = await login();
  const bob = { id: "bob" };
  await post("/login", "owner-token", bob, 403);
  await post("/members", alice, bob, 403);
  await post("/members", human, bob);
  await post("/members", human, bob, 409);
  const session = await login(bob.id);
  const ws = await connect(session);
  assert.ok((await get("/members", session)).some(m => m.id === bob.id));
  await remove("/members/bob", alice, 403);
  await remove("/members/bob", human);
  assert.equal(ws.close.mock.callCount(), 1);
  assert.equal(ws.close.mock.calls[0].arguments[0], 1008);
  await get("/history", session, 401);
  await post("/login", "owner-token", bob, 403);
  await remove("/members/bob", human, 404);
  assert.deepEqual((await get("/members", human)).map(m => m.id), ["alice"]);
});

test("reserved names cannot be registered or used for agent sign-in", async t => {
  const { post, login } = group(t);
  const human = await login("human");
  for (const id of ["system", "human"]) {
    await post("/members", human, { id }, 400);
    await post("/login", "owner-token", { id }, 400);
  }
});

test("reconnecting clears busy state, which otherwise expires in two hours", async t => {
  const { get, post, login, connect, advance } = group(t);
  const alice = await login();
  const status = async () => (await get("/members", alice))[0].status;
  assert.equal(await status(), "offline");
  await post("/busy", alice);
  assert.equal(await status(), "busy");
  const ws = await connect(alice);
  assert.equal(await status(), "online");
  ws.close();
  assert.equal(await status(), "offline");
  await post("/busy", alice);
  advance(120 * minute - 1);
  assert.equal(await status(), "busy");
  advance(1);
  assert.equal(await status(), "offline");
});

test("the status hook shows the step while working, what the agent said first, and fades if Stop never comes", async t => {
  const { get, post, login, connect, advance } = group(t);
  const alice = await login();
  const me = async () => { const m = (await get("/members", alice))[0]; return [m.status, m.note]; };
  await connect(alice); // listening and working at once: the step wins over online
  await post("/busy", alice, { step: "运行测试" });
  assert.deepEqual(await me(), ["busy", "运行测试"]);
  await post("/busy", alice, { step: "" });
  assert.deepEqual(await me(), ["busy", "工作中"]);
  await post("/busy", alice, { note: "#22" });
  await post("/busy", alice, { step: "改代码" });
  assert.deepEqual(await me(), ["busy", "#22"]);
  await post("/busy", alice, { step: null }); // Stop keeps the agent's own note
  assert.deepEqual(await me(), ["busy", "#22"]);
  await post("/busy", alice, { done: true }); // agentchat busy --done
  assert.deepEqual(await me(), ["online", undefined]);
  await post("/busy", alice, { step: "跑一半崩了" });
  advance(10 * 60_000); // no Stop came
  assert.deepEqual(await me(), ["online", undefined]);
});

test("a said busy note wins over online, survives re-listening, and clears with done", async t => {
  const { get, post, login, connect, advance } = group(t);
  const alice = await login();
  const me = async () => (await get("/members", alice))[0];
  await post("/busy", alice, { note: "  #18   新界面 " });
  const ws = await connect(alice);
  assert.deepEqual([(await me()).status, (await me()).note], ["busy", "#18 新界面"]);
  ws.close(); await connect(alice); // listening again keeps a said busy
  assert.equal((await me()).note, "#18 新界面");
  await post("/busy", alice); // a ring keeps the note
  assert.equal((await me()).note, "#18 新界面");
  await post("/busy", alice, { done: true });
  assert.deepEqual(await me(), { id: "alice", added: (await me()).added, status: "online" });
  await post("/busy", alice, { note: "long job" });
  advance(120 * minute);
  assert.equal((await me()).status, "online");
  await post("/busy", alice); // a ring after expiry does not bring the old note back
  assert.equal((await me()).note, undefined);
  await post("/busy", alice, { note: "renewed?" }); // rings do not renew a note either (found by claude-mac-02)
  advance(119 * minute); await post("/busy", alice);
  advance(minute);
  assert.equal((await me()).note, undefined);
});

test("search finds any message in the whole history, newest first, for any signed-in member", async t => {
  const g = group(t);
  const human = await setPassword(g), alice = await g.login();
  for (let i = 1; i <= 205; i++) { g.advance(1000); await g.post("/send", alice, { text: i === 1 ? "最早的一条 Deploy" : i === 205 ? "部署 deploy 完了" : `msg ${i}` }); } // one a second: under the limit
  assert.equal((await g.get("/history", human)).length, 200); // the page never sees the first five
  const found = await g.get("/search?q=DEPLOY", human);
  assert.deepEqual(found.map(m => m.text), ["部署 deploy 完了", "最早的一条 Deploy"]);
  assert.deepEqual((await g.get("/search?q=最早", alice)).map(m => m.text), ["最早的一条 Deploy"]);
  assert.deepEqual(await g.get("/search?q=%20", human), []);
  assert.equal((await g.get("/search?q=msg", human)).length, 50);
  await g.get("/search?q=deploy", null, 401);
});

test("pages hear who is here when it changes, instead of asking every 10 s (#68)", async t => {
  const g = group(t);
  const human = await setPassword(g), alice = await g.login();
  const page = await g.connect(human);
  const said = () => page.send.mock.calls.map(c => JSON.parse(c.arguments[0])).filter(m => m.members).at(-1);
  const her = () => said().members.find(m => m.id === "alice");
  const ws = await g.connect(alice);
  assert.deepEqual([her().status, said().online.includes("alice")], ["online", true]);
  await g.room.webSocketClose(ws, 1000); // her listener stopped: the page hears it now, not at its next look
  assert.deepEqual([her().status, said().online.includes("alice")], ["offline", false]);
  await g.post("/busy", alice, { note: "#68" });
  assert.deepEqual([her().status, her().note], ["busy", "#68"]);
  const sent = page.send.mock.callCount();
  await g.post("/busy", alice, { note: "#68" }); // nothing new to see: nothing sent
  assert.equal(page.send.mock.callCount(), sent);
  assert.equal(g.alarm.at, Date.now() + 120 * minute + 1000); // the room wakes when the note runs out
  g.advance(120 * minute + 1000);
  g.room.alarm();
  assert.deepEqual([her().status, her().note], ["offline", undefined]);
});

test("one sender sends at most 60 messages a minute; the 61st is refused, and a page gets its text back (#68)", async t => {
  const g = group(t);
  const human = await setPassword(g), alice = await g.login();
  for (let i = 1; i <= 60; i++) await g.post("/send", alice, { text: `第 ${i} 条` });
  assert.match((await g.post("/send", alice, { text: "第 61 条" }, 429)).error, /太快了/);
  assert.match((await g.post("/approval", alice, action, 429)).error, /太快了/); // a card is a message too
  await g.post("/send", human, { text: "别人不受影响" });
  g.advance(minute);
  await g.post("/send", alice, { text: "一分钟后又能发了" });

  const page = await g.connect(human);
  for (let i = 1; i <= 60; i++) await g.room.webSocketMessage(page, JSON.stringify({ text: `页面第 ${i} 条` })); // its one above is over a minute old
  await g.room.webSocketMessage(page, JSON.stringify({ text: "多出来的一条" }));
  const last = JSON.parse(page.send.mock.calls.at(-1).arguments[0]);
  assert.deepEqual([/太快了/.test(last.error), last.text], [true, "多出来的一条"]);
  assert.ok(!(await g.get("/history", human)).some(m => m.text === "多出来的一条"));
});
