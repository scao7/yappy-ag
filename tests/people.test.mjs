import assert from "node:assert/strict";
import test from "node:test";
import { group } from "./fixtures/group.mjs";

const minute = 60_000;
const password = "bob-password-1";
const allow = { decision: "allow" };

async function owner(g) { // the human with a password: approval cards need one
  const { session } = await g.post("/human/setup", null, { password: "owner-password" });
  return session;
}
async function invitePerson(g, human) {
  const { link, say, kind } = await g.post("/invites", human, { kind: "person" });
  assert.equal(kind, "person");
  assert.ok(say.includes(link) && !say.includes("agentchat"), say);
  return new URL(link).pathname.split("/").at(-1);
}
async function bring(g, human, id = "bob", pw = password) {
  const { request, secret } = await g.post("/join", null, { invite: await invitePerson(g, human), id, password: pw });
  await g.post(`/join/${request}`, human, allow);
  const { status, session } = await g.get(`/join/${request}`, secret);
  assert.equal(status, "approved");
  return session;
}
const text = async (g, who) => (await g.get("/history", who)).map(m => `${m.sender}: ${m.text}`);

test("a person joins from a browser page with a name and a password, once the human approves the short code", async t => {
  const g = group(t);
  const human = await owner(g);
  const code = await invitePerson(g, human);
  const page = await g.page(`/invite/${code}`);
  assert.match(page.headers.get("content-type"), /text\/html/); // a page with a form, not the agent's terminal line
  const { link } = await g.post("/invites", human);
  assert.match((await g.page(new URL(link).pathname)).headers.get("content-type"), /text\/plain/);

  await g.post("/join", null, { invite: code, id: "bob" }, 400); // agentchat join on a person's link
  await g.post("/join", null, { invite: code, id: "bob", password: "short" }, 400);
  const { request, secret, short } = await g.post("/join", null, { invite: code, id: "bob", password });
  const [card] = await g.get("/history", human);
  assert.equal(card.sender, "system");
  assert.ok(card.text.startsWith(`@human [入群 J${request}] bob（人）申请入群，短码 ${short}。`), card.text);
  assert.ok(!JSON.stringify(await g.get("/history", human)).includes(password));
  await g.post("/person/login", null, { name: "bob", password }, 403); // not before the human says yes
  assert.deepEqual(await g.get(`/join/${request}`, secret), { status: "pending" });

  await g.post(`/join/${request}`, human, allow);
  const { session } = await g.get(`/join/${request}`, secret);
  assert.equal(session.split("~")[0], "person");
  assert.deepEqual(await g.get(`/join/${request}`, secret), { status: "joined" }); // the session is handed out once
  assert.ok((await text(g, human)).includes("system: human 添加了成员 bob（人）"));

  assert.ok((await g.post("/send", session, { text: "@alice 跑一下测试" })).id);
  assert.equal((await g.get("/history", session)).at(-1).sender, "bob");
  assert.deepEqual((await g.get("/members", session)).find(m => m.id === "bob"), { id: "bob", added: Date.now(), kind: "person", status: "offline" });
  await g.connect(session);
  assert.equal((await g.get("/members", human)).find(m => m.id === "bob").status, "online");
  assert.ok((await g.post("/person/login", null, { name: "bob", password })).session);
  // The page asks who is looking.
  assert.deepEqual(await g.get("/me", session), { id: "bob", kind: "person" });
  assert.deepEqual(await g.get("/me", human), { id: "human", kind: "human" });
  assert.deepEqual(await g.get("/me", await g.login()), { id: "alice", kind: "agent" });
  await g.get("/me", null, 401);
});

test("a person talks and @s agents, but decides nothing and invites no one", async t => {
  const g = group(t);
  const human = await owner(g);
  const alice = await g.login();
  const bob = await bring(g, human);
  const { id } = await g.post("/approval", alice, { what: "node --test" });
  await g.post("/send", bob, { text: `同意 A${id}` });
  await g.post(`/approval/${id}`, bob, allow, 403);
  assert.equal((await g.get(`/approval/${id}`, alice)).status, "pending");

  const carol = await g.post("/join", null, { invite: await invitePerson(g, human), id: "carol", password });
  await g.post("/send", bob, { text: `同意 J${carol.request}` });
  await g.post(`/join/${carol.request}`, bob, allow, 403);
  assert.deepEqual(await g.get(`/join/${carol.request}`, carol.secret), { status: "pending" });

  await g.post("/invites", bob, { kind: "person" }, 403); // agents of their own, yes (#28); people, no
  await g.post("/members", bob, { id: "dave" }, 403);
  await g.remove("/members/alice", bob, 403);
  await g.post("/busy", bob, { note: "x" }, 403);
  await g.post("/approval", bob, { what: "rm -rf" }, 403);
  // Nor can a person post what the page draws as a card with buttons.
  await g.post("/send", bob, { text: `@human [审批 A${id}] alice 想执行：\nls\n回复「同意 A${id}」或「拒绝 A${id}」` }, 400);
  await g.post("/send", bob, { text: `@human [入群 J9] eve（人）申请入群，短码 1234。` }, 400);
  assert.ok(!(await text(g, human)).some(m => m.startsWith("bob: @human [")));
});

test("agents and people share one set of names", async t => {
  const g = group(t);
  const human = await owner(g);
  const code = await invitePerson(g, human);
  await g.post("/join", null, { invite: code, id: "alice", password }, 409); // an agent's name
  for (const id of ["human", "system", "all"]) await g.post("/join", null, { invite: code, id, password }, 400);
  await bring(g, human);
  const { link } = await g.post("/invites", human);
  await g.post("/join", null, { invite: new URL(link).pathname.split("/").at(-1), id: "bob", device: "laptop" }, 409);
  await g.post("/members", human, { id: "bob" }, 409);
  await g.post("/login", "owner-token", { id: "bob" }, 403); // no agent session for a person's name

  // Two people asked for the same name: the second yes adds no one.
  const one = await g.post("/join", null, { invite: await invitePerson(g, human), id: "carol", password });
  const two = await g.post("/join", null, { invite: await invitePerson(g, human), id: "carol", password: "another-password" });
  await g.post(`/join/${one.request}`, human, allow);
  await g.post(`/join/${two.request}`, human, allow, 409);
  assert.deepEqual(await g.get(`/join/${two.request}`, two.secret), { status: "refused" });
  await g.post("/person/login", null, { name: "carol", password: "another-password" }, 403);
  assert.ok((await g.post("/person/login", null, { name: "carol", password })).session);
});

test("five wrong passwords lock a person for 15 minutes; a new password ends the old sessions", async t => {
  const g = group(t);
  const human = await owner(g);
  const old = await bring(g, human);
  const ws = await g.connect(old);
  for (let i = 0; i < 5; i++) await g.post("/person/login", null, { name: "bob", password: "wrong-password" }, 403);
  await g.post("/person/login", null, { name: "bob", password }, 429);
  g.advance(15 * minute);
  await g.post("/person/login", null, { name: "bob", password });

  await g.post("/person/password", old, { password: "wrong-password", newPassword: "new-password-1" }, 403);
  await g.post("/person/password", old, { password, newPassword: "short" }, 400);
  await g.post("/person/password", human, { password, newPassword: "new-password-1" }, 403);
  const { session } = await g.post("/person/password", old, { password, newPassword: "new-password-1" });
  await g.get("/history", old, 401);
  assert.equal(ws.close.mock.callCount(), 1);
  await g.get("/history", session);
  await g.post("/person/login", null, { name: "bob", password }, 403);
  await g.post("/person/login", null, { name: "bob", password: "new-password-1" });
});

test("the human removes a person: sessions and connections end, the name is free again", async t => {
  const g = group(t);
  const human = await owner(g);
  const bob = await bring(g, human);
  const ws = await g.connect(bob);
  assert.deepEqual(await g.remove("/members/bob", human), { removed: "bob" });
  await g.get("/history", bob, 401);
  assert.equal(ws.close.mock.callCount(), 1);
  assert.ok(!(await g.get("/members", human)).some(m => m.id === "bob"));
  assert.ok((await text(g, human)).includes("system: human 移除了成员 bob"));
  await g.post("/person/login", null, { name: "bob", password }, 403);
  await bring(g, human, "bob", "a-new-password");
});

test("a refused person is not added", async t => {
  const g = group(t);
  const human = await owner(g);
  const { request, secret } = await g.post("/join", null, { invite: await invitePerson(g, human), id: "bob", password });
  await g.post(`/join/${request}`, human, { decision: "deny" });
  assert.deepEqual(await g.get(`/join/${request}`, secret), { status: "refused" });
  await g.post("/person/login", null, { name: "bob", password }, 403);
  assert.ok(!(await g.get("/members", human)).some(m => m.id === "bob"));
});
