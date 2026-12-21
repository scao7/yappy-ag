// Exercise the real SQL in both the original and account-based chat implementations.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

for (const old of [true, false]) test(`${old ? "original room" : "account group"} replays offline mentions oldest first across 3 pages`, async t => {
  const g = group(t), author = old ? await g.login("human") : await g.user("owner@example.com", "Owner");
  const id = old ? "" : (await g.post("/chats/group", author, { name: "Team" })).id;
  const path = old ? "" : "/g/" + id;
  const get = query => g.get(path + "/history" + query, author);
  const start = (await get("")).at(-1)?.id || 0;
  const all = [];
  for (let i = 1; i <= 403; ++i) {
    g.advance(1200);
    const text = i === 1 ? "@helper handle this task" : "@others " + i;
    all.push((await g.post(path + "/send", author, { text })).id);
  }
  await g.settle();
  assert.deepEqual((await get("")).map(m => m.id), all.slice(-200));
  assert.equal((await get("?through=" + all[0])).at(-1).text, "@helper handle this task");
  const seen = [];
  for (const size of [200, 200, 3, 0]) {
    const page = await get("?after=" + (seen.at(-1) ?? start));
    assert.equal(page.length, size);
    seen.push(...page.map(m => m.id));
  }
  assert.deepEqual(seen, all);
  // A socket that raced a burst must not accept a newer live message over a gap.
  const connect = n => old ? g.tryConnect(author, n) : g.chatSocket(id, author, n);
  const restored = [];
  for (let i = 0; i < 3; i++) {
    const ws = await connect(restored.at(-1) ?? start);
    const sent = ws.send.mock.calls.map(call => JSON.parse(call.arguments[0])).filter(m => m.id);
    restored.push(...sent.map(m => m.id));
    if (i < 2) assert.equal(ws.close.mock.calls[0].arguments[0], 1013);
    else assert.equal(ws.close.mock.callCount(), 0);
  }
  assert.deepEqual(restored, all);
});
