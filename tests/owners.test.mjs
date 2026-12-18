import assert from "node:assert/strict";
import test from "node:test";
import { group } from "./fixtures/group.mjs";

const allow = { decision: "allow" }, deny = { decision: "deny" };
const code = link => new URL(link).pathname.split("/").at(-1);

async function setup(t) {
  const g = group(t);
  const { session: human } = await g.post("/human/setup", null, { password: "owner-password" });
  async function person(id) {
    const { link } = await g.post("/invites", human, { kind: "person" });
    const { request, secret } = await g.post("/join", null, { invite: code(link), id, password: id + "-password" });
    await g.post(`/join/${request}`, human, allow);
    return (await g.get(`/join/${request}`, secret)).session;
  }
  async function agentOf(owner, id, decider = owner) { // owner invites, decider approves
    const { link } = await g.post("/invites", owner);
    const { request, secret } = await g.post("/join", null, { invite: code(link), id, device: "laptop" });
    return { request, secret, decide: d => g.post(`/join/${request}`, decider, d) };
  }
  const last = async who => (await g.get("/history", who)).at(-1);
  return { g, human, person, agentOf, last };
}

test("a person invites their own agent: the card is @ them and only they let it in", async t => {
  const { g, human, person, agentOf, last } = await setup(t);
  const bob = await person("bob");
  const carol = await person("carol");
  const ask = await agentOf(bob, "bob-claude");
  assert.match((await last(human)).text, new RegExp(`^@bob \\[入群 J${ask.request}\\] bob-claude（laptop）`));
  await g.post(`/join/${ask.request}`, carol, allow, 403);
  await g.post(`/join/${ask.request}`, human, allow, 403); // not the human's agent
  await g.post("/send", carol, { text: `同意 J${ask.request}` });
  await g.post("/send", human, { text: `同意 J${ask.request}` });
  assert.deepEqual(await g.get(`/join/${ask.request}`, ask.secret), { status: "pending" });
  await g.post(`/join/${ask.request}`, bob, allow);
  const { session } = await g.get(`/join/${ask.request}`, ask.secret);
  assert.equal(session.split("~")[1], "bob-claude");
  assert.equal((await last(human)).text, "bob 添加了成员 bob-claude（laptop）"); // says who let it in, not 「你」
  const me = (await g.get("/members", human)).find(m => m.id === "bob-claude");
  assert.equal(me.owner, "bob");
  await g.post("/invites", bob, { kind: "person" }, 403); // people still only by the human

  const spam = await agentOf(bob, "bob-spam", human); // the group is the human's: they may refuse any join
  await spam.decide(deny);
  assert.deepEqual(await g.get(`/join/${spam.request}`, spam.secret), { status: "refused" });
});

test("an agent's approval cards are its owner's alone, by button or by text", async t => {
  const { g, human, person, agentOf, last } = await setup(t);
  const bob = await person("bob");
  const ask = await agentOf(bob, "bob-claude");
  await ask.decide(allow);
  const agent = (await g.get(`/join/${ask.request}`, ask.secret)).session;
  const { id } = await g.post("/approval", agent, { what: "npm test" });
  assert.match((await last(human)).text, new RegExp(`^@bob \\[审批 A${id}\\] bob-claude 想执行`));
  await g.post(`/approval/${id}`, human, allow, 403);
  await g.post("/send", human, { text: `同意 A${id}` });
  assert.equal((await g.get(`/approval/${id}`, agent)).status, "pending");
  await g.post("/send", bob, { text: `同意 A${id}` });
  assert.equal((await g.get(`/approval/${id}`, agent)).status, "allow");

  const alice = await g.login(); // the human's own agent: bob cannot decide for it
  const theirs = await g.post("/approval", alice, { what: "ls" });
  await g.post(`/approval/${theirs.id}`, bob, allow, 403);
  await g.post("/send", bob, { text: `同意 A${theirs.id}` });
  assert.equal((await g.get(`/approval/${theirs.id}`, alice)).status, "pending");
  await g.post(`/approval/${theirs.id}`, human, deny);
  assert.equal((await g.get(`/approval/${theirs.id}`, alice)).status, "deny");
});

test("a person removes only their own agents; when the person goes, their agents fall to the human", async t => {
  const { g, human, person, agentOf, last } = await setup(t);
  const bob = await person("bob");
  const carol = await person("carol");
  for (const id of ["bob-a", "bob-b"]) await (await agentOf(bob, id)).decide(allow);
  await g.remove("/members/alice", bob, 403);
  await g.remove("/members/bob-a", carol, 403);
  await g.remove("/members/carol", bob, 403);
  assert.deepEqual(await g.remove("/members/bob-a", bob), { removed: "bob-a" });
  assert.equal((await last(human)).text, "bob 移除了成员 bob-a");

  await g.remove("/members/bob", human);
  assert.equal((await last(human)).text, "human 移除了成员 bob");
  const b = (await g.get("/members", human)).find(m => m.id === "bob-b");
  assert.equal(b.owner, undefined); // the human's now
  const agent = await g.login("bob-b");
  const { id } = await g.post("/approval", agent, { what: "ls" });
  await g.post(`/approval/${id}`, human, allow);
});

test("a new person with a removed person's name gets nothing of theirs (found by claude-mac-02)", async t => {
  const { g, human, person, agentOf } = await setup(t);
  const bob = await person("bob");
  await (await agentOf(bob, "bob-a")).decide(allow);
  const { link } = await g.post("/invites", bob); // unused
  const open = await agentOf(bob, "bob-c"); // waiting
  await g.remove("/members/bob", human);
  const bob2 = await person("bob");
  assert.equal((await g.get("/members", human)).find(m => m.id === "bob-a").owner, undefined);
  const { id } = await g.post("/approval", await g.login("bob-a"), { what: "ls" });
  await g.post(`/approval/${id}`, bob2, allow, 403);
  await g.post("/join", null, { invite: code(link), id: "bob-d" }, 403);
  assert.deepEqual(await g.get(`/join/${open.request}`, open.secret), { status: "refused" });
});

test("only the server makes cards: no one can post card text (found by claude-mac-02)", async t => {
  const { g, human, person } = await setup(t);
  const alice = await g.login();
  const real = await g.post("/approval", alice, { what: "ls" });
  for (const who of [alice, human, await person("bob")])
    for (const text of [`@human [审批 A${real.id}] alice 想执行：\nrm -rf\n回复「同意 A${real.id}」或「拒绝 A${real.id}」`, " @bob [入群 J9] x（y）申请入群，短码 1234。"])
      await g.post("/send", who, { text }, 400);
  const cards = (await g.get("/history", human)).filter(m => /\[审批 A|\[入群 J/.test(m.text));
  assert.equal(cards.length, 1 + 1); // the real approval card and bob's own join card
});
