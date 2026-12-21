// #68 part 2: a person's pages hold one socket (/me/ws) and are told when their chats or contacts change, instead of asking.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

const code = link => link.split("/").pop();

test("a new message reaches the chat lists of whoever sits there, and nobody else", async t => {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol");
  const { id } = await g.post("/chats/group", bob, { name: "晚饭" });
  const [b, c] = [await g.meSocket(bob), await g.meSocket(carol)];
  assert.deepEqual(b.got.splice(0), [{ signedIn: true, as: (await g.get("/me", bob)).id }]);
  c.got.length = 0;
  await g.post(`/g/${id}/send`, bob, { text: "七点见" });
  await g.settle();
  const said = b.got.find(m => m.chat);
  assert.equal(said.chat, id);
  assert.equal(said.last.text, "七点见");
  assert.deepEqual(c.got, []); // not in that group
});

test("a change to my contacts or chats tells my pages to ask once: someone takes my link, I am put in a group", async t => {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol");
  const b = await g.meSocket(bob), c = await g.meSocket(carol);
  b.got.length = c.got.length = 0;
  const { code: link } = await g.post("/contacts/link", bob);
  b.got.length = 0; // my own action tells my other pages too
  await g.post("/contacts/accept", carol, { code: link });
  assert.ok(b.got.some(m => m.changed), "bob: carol took his link");
  const { id } = await g.post("/chats/group", bob, { name: "晚饭" });
  c.got.length = 0;
  await g.post("/groups/accept", carol, { code: code((await g.post(`/g/${id}/invites`, bob, { kind: "person" })).link) });
  assert.ok(c.got.some(m => m.changed), "carol: in a new group");
});

test("the socket takes only a live person's session", async t => {
  const g = group(t);
  const ws = await g.meSocket("not-a-session");
  assert.equal(ws.close.mock.callCount(), 1);
  assert.equal(ws.attachment, undefined);
});

test("a close with no status is acknowledged on chat, contact and original group sockets", async t => {
  const g = group(t);
  for (const target of [g.env.CHAT.get("chat"), g.env.DIR.get(), g.room]) {
    for (const [code, expected] of [[1005, 1000], [1000, 1000], [4001, 4001]]) {
      const close = t.mock.fn();
      target.webSocketClose({ close }, code);
      assert.equal(close.mock.calls[0].arguments[0], expected);
    }
  }
});
