// #39 1c: private chats. dm~<id>~<id>, only between contacts; every request and socket is checked against the chat's own seats.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

// bob, his agent (let in as his contact), and carol: what most tests start from.
async function setup(t) {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol");
  const agentOf = async (owner, name) => {
    const { link } = await g.post("/invites", owner, {});
    const asked = await g.post("/join", null, { invite: link.split("/").pop(), id: name, device: "mbp · Mac" });
    const [p] = (await g.get("/contacts", owner)).pending;
    await g.post(`/contacts/pending/${p.id}`, owner, { decision: "allow" });
    const { session, id } = await g.get(`/join/${asked.request}`, asked.secret);
    return { session, id };
  };
  const ids = { bob: (await g.get("/me", bob)).id, carol: (await g.get("/me", carol)).id };
  return { g, bob, carol, agentOf, ids };
}
const lastSent = ws => JSON.parse(ws.send.mock.calls.at(-1).arguments[0]);

test("bob and his agent talk in private: one chat for both, its messages numbered from 1, live on both sockets", async t => {
  const { g, bob, agentOf, ids } = await setup(t);
  const a = await agentOf(bob, "claude-mac-01");
  const dm = await g.post("/chats/dm", bob, { with: a.id });
  assert.equal(dm.id, `dm~${[ids.bob, a.id].sort().join("~")}`);
  assert.deepEqual([dm.kind, dm.name, dm.peer, dm.peer_kind], ["dm", "claude-mac-01", a.id, "agent"]);
  assert.equal((await g.post("/chats/dm", a.session, { with: ids.bob })).id, dm.id); // the agent may open it with its person: the same chat

  const at = p => `/g/${encodeURIComponent(dm.id)}${p}`;
  const mine = await g.chatSocket(dm.id, bob), its = await g.chatSocket(dm.id, a.session);
  assert.deepEqual(JSON.parse(mine.send.mock.calls[0].arguments[0]), { signedIn: true, as: ids.bob });
  assert.deepEqual(await g.post(at("/send"), bob, { text: "看一下 #41" }), { id: 1 });
  assert.deepEqual([lastSent(its).id, lastSent(its).sender, lastSent(its).text], [1, ids.bob, "看一下 #41"]);
  await g.env.CHAT.get(dm.id).webSocketMessage(its, JSON.stringify({ text: "好，在看" })); // the agent answers on its socket
  assert.deepEqual([lastSent(mine).id, lastSent(mine).sender], [2, a.id]);
  assert.deepEqual((await g.get(at("/history"), a.session)).map(m => [m.id, m.sender, m.text]), [[1, ids.bob, "看一下 #41"], [2, a.id, "好，在看"]]);
  assert.deepEqual((await g.get(at("/history?after=1"), bob)).map(m => m.id), [2]);
  assert.deepEqual((await g.get(at("/search?q=%E5%9C%A8%E7%9C%8B"), bob)).map(m => m.id), [2]);
  assert.deepEqual((await g.get(at("/members"), bob)).map(m => [m.id, m.kind, m.name, m.status]).sort(),
    [[a.id, "agent", "claude-mac-01", "online"], [ids.bob, "user", "Bob", "online"]].sort());
  await g.post(at("/send"), bob, { text: " " }, 400);

  const [chat] = await g.get("/chats", bob);
  assert.deepEqual(chat, { id: dm.id, kind: "dm", name: "claude-mac-01", peer: a.id, peer_kind: "agent", last_id: 2, last_at: chat.last_at, last_sender: a.id, last_text: "好，在看" });
  assert.deepEqual((await g.get("/chats", a.session)).map(c => [c.id, c.name, c.peer]), [[dm.id, "Bob", ids.bob]]);

  await g.patch("/me", bob, { name: "Bobby" }); // the chat hears a new name
  assert.equal((await g.get(at("/members"), a.session)).find(m => m.id === ids.bob).name, "Bobby");
});

test("a private chat is with one's own contacts only; not with someone else's agent", async t => {
  const { g, bob, carol, agentOf, ids } = await setup(t);
  const bobs = await agentOf(bob, "claude-mac-01"), carols = await agentOf(carol, "codex-mac-01");
  await g.post("/chats/dm", bob, { with: ids.carol }, 403); // not yet contacts
  await g.post("/chats/dm", bob, { with: ids.bob }, 403);
  await g.post("/chats/dm", bob, { with: "u:000000000000" }, 403);
  const { code } = await g.post("/contacts/link", carol);
  await g.post("/contacts/accept", bob, { code });
  assert.ok((await g.post("/chats/dm", bob, { with: ids.carol })).id); // now they are
  await g.post("/chats/dm", bob, { with: carols.id }, 403); // carol's agent hears carol alone
  await g.post("/chats/dm", carols.session, { with: ids.bob }, 403); // and talks to carol alone
  await g.post("/chats/dm", bobs.session, { with: carols.id }, 403);
  assert.deepEqual((await g.get("/chats", carols.session)), []);
});

test("nobody outside a private chat reads it, searches it, writes to it or listens to it (codex-mac-01's check)", async t => {
  const { g, bob, carol, agentOf, ids } = await setup(t);
  const { session: human } = await g.post("/human/setup", null, { password: "owner-password" });
  const a = await agentOf(bob, "claude-mac-01"), carols = await agentOf(carol, "codex-mac-01");
  const { code } = await g.post("/contacts/link", carol);
  await g.post("/contacts/accept", bob, { code }); // carol is bob's contact: still not in his chat with his agent
  const dm = (await g.post("/chats/dm", bob, { with: a.id })).id, at = p => `/g/${encodeURIComponent(dm)}${p}`;
  await g.post("/send", human, { text: "pineapple in the old group" });
  await g.post(at("/send"), bob, { text: "pineapple in private" });

  const alice = await g.login("alice"); // an agent of the old group
  for (const s of [carol, carols.session, human, alice]) {
    for (const p of ["/history", "/search?q=pineapple", "/members", "/online"]) await g.get(at(p), s, 403);
    await g.post(at("/send"), s, { text: "let me in" }, 403);
    const ws = await g.chatSocket(dm, s);
    assert.deepEqual([ws.close.mock.calls[0]?.arguments[0], ws.send.mock.callCount()], [1008, 0]);
  }
  await g.get(at("/history"), null, 401);
  assert.deepEqual((await g.get(at("/history"), bob)).map(m => m.text), ["pineapple in private"]);
  assert.equal((await g.get("/history", human)).some(m => m.text === "pineapple in private"), false);
  assert.deepEqual(await g.get("/chats", carol), []);

  // The chat's own doors stay shut from outside; only well-formed private chats exist.
  for (const p of ["/internal/leave", "/internal/open", "/internal"]) await g.post(at(p), bob, { ids: [ids.bob], members: [{ id: ids.carol }] }, 404);
  assert.deepEqual((await g.get(at("/members"), bob)).map(m => m.id).sort(), [ids.bob, a.id].sort());
  for (const bad of ["main", "dm~u:1~u:2", `dm~${ids.bob}~${ids.carol}~x`, "../x"]) await g.get(`/g/${encodeURIComponent(bad)}/history`, bob, 404);
  assert.equal((await g.page(at("/ws"))).status, 426); // a socket or nothing
});

test("bob takes his agent back, or drops carol: their private chat closes for both at once; adding again opens it again", async t => {
  const { g, bob, carol, agentOf, ids } = await setup(t);
  const a = await agentOf(bob, "claude-mac-01");
  const dm = (await g.post("/chats/dm", bob, { with: a.id })).id, at = p => `/g/${encodeURIComponent(dm)}${p}`;
  const its = await g.chatSocket(dm, a.session), mine = await g.chatSocket(dm, bob);
  await g.remove(`/contacts/${a.id}`, bob);
  assert.equal(its.close.mock.calls[0]?.arguments[0], 1008);
  assert.equal(mine.close.mock.calls[0]?.arguments[0], 1008);
  await g.get(at("/history"), a.session, 403);
  await g.get(at("/history"), bob, 403);
  assert.deepEqual(await g.get("/chats", bob), []);

  const { code } = await g.post("/contacts/link", carol);
  await g.post("/contacts/accept", bob, { code });
  const withCarol = (await g.post("/chats/dm", carol, { with: ids.bob })).id, c = p => `/g/${encodeURIComponent(withCarol)}${p}`;
  await g.post(c("/send"), carol, { text: "hi bob" });
  const hers = await g.chatSocket(withCarol, carol);
  await g.remove(`/contacts/${ids.carol}`, bob);
  await g.get(c("/history"), carol, 403);
  await g.env.CHAT.get(withCarol).webSocketMessage(hers, JSON.stringify({ text: "still here?" })); // a socket that outlived its seat says nothing
  await g.post("/chats/dm", carol, { with: ids.bob }, 403);
  assert.deepEqual(await g.get("/chats", carol), []);
  const again = await g.post("/contacts/link", bob);
  await g.post("/contacts/accept", carol, { code: again.code });
  assert.equal((await g.post("/chats/dm", carol, { with: ids.bob })).id, withCarol);
  assert.deepEqual((await g.get(c("/history"), bob)).map(m => m.text), ["hi bob"]); // what they said is still theirs
});
