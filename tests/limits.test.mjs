// #68: a public group must not be flooded: invites per account and new accounts per network, each per hour.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

test("a person sends at most 20 invites an hour, of every kind; an hour later, more", async t => {
  const g = await group(t);
  const bob = await g.user("bob@gmail.com", "Bob");
  const { id } = await g.post("/chats/group", bob, { name: "晚饭" }), at = `/g/${id}/invites`;
  for (let i = 0; i < 5; i++) {
    await g.post("/invites", bob, { kind: "agent" }); await g.post("/contacts/link", bob);
    await g.post(at, bob, { kind: "agent" }); await g.post(at, bob, { kind: "person" });
  }
  const more = await g.raw("POST", "/contacts/link", bob);
  assert.equal(more.status, 429);
  assert.match(more.body.error, /太快了/);
  for (const [path, body] of [["/invites", { kind: "agent" }], [at, { kind: "agent" }], [at, { kind: "person" }]])
    assert.equal((await g.raw("POST", path, bob, body)).status, 429, `${path} ${body.kind}`);
  const carol = await g.user("carol@gmail.com", "Carol");
  await g.post("/contacts/link", carol); // someone else is not held up
  g.advance(3600001);
  await g.post("/contacts/link", bob);
});

test("one network makes at most 10 new accounts an hour; signing in again is never held up", async t => {
  const g = await group(t);
  const signIn = (n) => g.page(`/auth/google/fake?email=u${n}@gmail.com&name=U${n}`, { "cf-connecting-ip": "203.0.113.7" });
  for (let n = 0; n < 10; n++) assert.equal((await signIn(n)).status, 302);
  const r = await signIn(10);
  assert.equal(r.status, 429);
  assert.match(await r.text(), /太快了/);
  assert.equal((await signIn(3)).status, 302); // an account that already exists
  assert.equal((await g.page("/auth/google/fake?email=x@gmail.com&name=X", { "cf-connecting-ip": "198.51.100.1" })).status, 302); // another network
  g.advance(3600001);
  assert.equal((await signIn(11)).status, 302);
});
