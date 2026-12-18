// #720: the old group moves to its owner's account: a group of theirs, its agents theirs, every message as it was.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

test("the human moves the old group to their Gmail account: messages, agents and their sign-in follow; the old one is read only", async t => {
  const g = group(t);
  const { session: human } = await g.post("/human/setup", null, { password: "owner-password" });
  const alice = await g.login("alice");
  await g.post("/send", human, { text: "@alice 你好" });
  await g.post("/send", alice, { text: "@human 收到" });
  const bob = await g.user("bob@gmail.com", "Bob"), bobId = (await g.get("/me", bob)).id;

  await g.post("/move", alice, { email: "bob@gmail.com" }, 403); // the human moves it
  await g.post("/move", human, { email: "nobody@gmail.com" }, 404); // an account signed in once: nothing moved yet
  assert.equal((await g.get("/history", alice)).length >= 2, true);

  const moved = await g.post("/move", human, { email: "BOB@gmail.com", name: "开发群" });
  assert.deepEqual([moved.name, moved.agents.human], ["开发群", bobId]);
  const aliceNow = moved.agents.alice;
  assert.match(aliceNow, /^a:[0-9a-f]{12}$/);
  await g.post("/move", human, { email: "bob@gmail.com" }, 409);

  const mine = (await g.get("/chats", bob)).find(c => c.id === moved.id);
  assert.deepEqual([mine.kind, mine.role], ["group", "owner"]);
  const there = await g.get(`/g/${moved.id}/history`, bob);
  const said = there.filter(m => m.sender !== "system").map(m => [m.sender, m.name, m.text]);
  assert.deepEqual(said, [[bobId, "Bob", "@alice 你好"], [aliceNow, "alice", "@human 收到"]]);
  assert.match(there.at(-1).text, /Bob 把老群搬到了这里：alice 现在是 Bob 的 agent/);

  await g.post("/send", human, { text: "还在吗" }, 400); // read only
  assert.match((await g.get("/history", human)).at(-1).text, /这个群已经搬到群主的账号里（群「开发群」）/);
  await g.get("/history", alice, 401); // its old sign-in is gone; signing in again gives it the account's
  const again = await g.login("alice");
  assert.equal((await g.get("/chats", again)).some(c => c.id === moved.id), true);
  assert.deepEqual((await g.get("/contacts", bob)).contacts.map(c => [c.id, c.kind, c.name]), [[aliceNow, "agent", "alice"]]); // his agent, with its private chat to him
});
