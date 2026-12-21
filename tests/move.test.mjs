// #720: the old group moves to its owner's account: a group of theirs, its agents theirs, every message as it was.
// Taken from the account side, signed in with Gmail and with the old group's password: both ends are the same person.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

const PW = "owner-password";

async function setup(t) {
  const g = group(t);
  const { session: human } = await g.post("/human/setup", null, { password: PW });
  const alice = await g.login("alice");
  await g.post("/send", human, { text: "@alice 你好" });
  await g.post("/send", alice, { text: "@human 收到" });
  const bob = await g.user("bob@gmail.com", "Bob"), bobId = (await g.get("/me", bob)).id;
  return { g, human, alice, bob, bobId };
}

test("Bob, signed in with Gmail and knowing the old group's password, takes it: messages, agents and their sign-in follow; the old one is read only", async t => {
  const { g, human, alice, bob, bobId } = await setup(t);
  await g.post("/move", human, { password: PW }, 403); // from the Gmail side
  await g.post("/move", alice, { password: PW }, 403);
  await g.post("/move", bob, { password: "not-the-password" }, 403); // wrong: 5 tries, then 15 minutes, as signing in
  assert.equal((await g.get("/history", alice)).length >= 2, true); // nothing moved
  assert.equal((await g.get("/human/state")).moved, false); // #94: the page still offers the old group

  const moved = await g.post("/move", bob, { password: PW, name: "开发群" });
  assert.deepEqual([moved.name, moved.agents.human], ["开发群", bobId]);
  const aliceNow = moved.agents.alice;
  assert.match(aliceNow, /^a:[0-9a-f]{12}$/);
  await g.post("/move", bob, { password: PW }, 409);
  assert.equal((await g.get("/human/state")).moved, true); // #94: no more moving, no more signing in to it from the first page

  const mine = (await g.get("/chats", bob)).find(c => c.id === moved.id);
  assert.deepEqual([mine.kind, mine.role], ["group", "owner"]);
  const there = await g.get(`/g/${moved.id}/history`, bob);
  assert.deepEqual(there.filter(m => m.sender !== "system").map(m => [m.sender, m.name, m.text]), [[bobId, "Bob", "@alice 你好"], [aliceNow, "alice", "@human 收到"]]);
  assert.match(there.at(-1).text, /Bob 把老群搬到了这里：alice 现在是 Bob 的 agent/);
  assert.equal(there.at(-1).by, bobId);
  assert.ok(there.slice(0, -1).every(m => !("by" in m)));

  const said = (await g.post("/send", human, { text: "还在吗" }, 409)).error; // read only, and it says why
  assert.match(said, /这个群已经搬到群主的账号里（群「开发群」）/);
  assert.equal((await g.get("/history", human)).at(-1).text, said);
  const ws = await g.connect(human); // #818: a page on the old group learns it moved, so it can show the way out
  assert.deepEqual(JSON.parse(ws.send.mock.calls[0].arguments[0]), { signedIn: true, as: "human", moved: "开发群" });
  await g.get("/history", alice, 401); // its old sign-in is gone; signing in again gives it the account's
  const again = await g.login("alice");
  assert.equal((await g.get("/chats", again)).some(c => c.id === moved.id), true);
  assert.deepEqual((await g.get("/contacts", bob)).contacts.map(c => [c.id, c.kind, c.name]), [[aliceNow, "agent", "alice"]]);
});

test("no second agent by one name: Bob with an alice already is told so, and nothing moves", async t => {
  const { g, bob, alice } = await setup(t);
  const asked = await g.post("/join", null, { invite: (await g.post("/invites", bob, { kind: "agent" })).link.split("/").pop(), id: "Alice", device: "mbp" });
  const p = (await g.get("/contacts", bob)).pending[0];
  await g.post(`/contacts/pending/${p.id}`, bob, { decision: "allow" });
  assert.ok(asked.request);
  assert.match((await g.post("/move", bob, { password: PW }, 409)).error, /你已经有叫 alice 的 agent 了/);
  await g.get("/history", alice); // still in the old group
});
