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
  assert.deepEqual((await g.get("/search?q=pineapple", human)).map(m => m.text), ["pineapple in the old group"]); // each search, its own chat
  assert.deepEqual((await g.get(at("/search?q=pineapple"), a.session)).map(m => m.text), ["pineapple in private"]);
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

test("a path that only looks like a chat's own reaches nothing inside it (found by codex-mac-01)", async t => {
  const { g, bob, carol, agentOf, ids } = await setup(t);
  const a = await agentOf(bob, "claude-mac-01");
  const dm = (await g.post("/chats/dm", bob, { with: a.id })).id, enc = encodeURIComponent(dm);
  await g.post(`/g/${enc}/send`, bob, { text: "private" });
  for (const p of [`//x/internal/open`, `//x/internal/leave`, `/x/../internal/open`, `/%69nternal/open`, `//internal/open`, `/history/x`, `/send/`])
    await g.post(`/g/${enc}${p}`, carol, { ids: [ids.bob, a.id], members: [{ id: ids.carol, kind: "user", name: "Carol" }] }, 404);
  await g.get(`/g/%E0%A4%A/history`, bob, 404); // not even decodable
  await g.get(`/g/${enc}/history`, carol, 403); // still not seated
  assert.deepEqual((await g.get(`/g/${enc}/members`, bob)).map(m => m.id).sort(), [ids.bob, a.id].sort());
  assert.deepEqual((await g.get(`/g/${enc}/history`, a.session)).map(m => m.text), ["private"]);
  assert.deepEqual((await g.get("/chats", bob)).map(c => c.last_text), ["private"]);
});

test("opening a chat while the contact is being removed never leaves it open (found by codex-mac-01)", async t => {
  const { g, bob, carol, agentOf, ids } = await setup(t);
  // Hold the chat's "open" until the removal has run to its end: the worst order for the directory.
  const race = async (who, other, remover, removed) => {
    const dm = `dm~${[who.id, other].sort().join("~")}`, chat = g.env.CHAT.get(dm), fetch = chat.fetch.bind(chat);
    let reached, release; const at = new Promise(r => (reached = r)), go = new Promise(r => (release = r));
    chat.fetch = async req => { if (new URL(req.url).pathname === "/internal/open") { reached(); await go; } return fetch(req); };
    const opening = g.raw("POST", "/chats/dm", who.session, { with: other });
    await at;
    const removing = g.raw("DELETE", `/contacts/${removed}`, remover);
    await new Promise(r => setTimeout(r, 20)); // it has its turn now (or waits for the chat being opened)
    release();
    const [o, r] = await Promise.all([opening, removing]);
    chat.fetch = fetch;
    assert.equal(r.status, 200);
    assert.ok([200, 403].includes(o.status), JSON.stringify(o));
    for (const s of [who.session, remover]) await g.get(`/g/${encodeURIComponent(dm)}/history`, s, 403);
    assert.deepEqual(await g.get("/chats", remover), []);
    const theirs = await g.raw("GET", "/chats", who.session); // an agent taken back has no session left at all
    assert.ok(theirs.status === 401 || (theirs.status === 200 && theirs.body.length === 0), JSON.stringify(theirs));
    const ws = await g.chatSocket(dm, who.session);
    assert.equal(ws.close.mock.calls[0]?.arguments[0], 1008);
  };
  const { code } = await g.post("/contacts/link", carol);
  await g.post("/contacts/accept", bob, { code });
  await race({ id: ids.carol, session: carol }, ids.bob, bob, ids.carol); // carol opens while bob drops her
  const a = await agentOf(bob, "claude-mac-01");
  await race({ id: a.id, session: a.session }, ids.bob, bob, a.id); // his agent opens while bob takes it back
});

test("a chat's own doors answer the directory only, and a chat that opened without saying so still closes", async t => {
  const { g, bob, carol, ids } = await setup(t);
  const { code } = await g.post("/contacts/link", carol);
  await g.post("/contacts/accept", bob, { code });
  const dm = `dm~${[ids.bob, ids.carol].sort().join("~")}`, chat = g.env.CHAT.get(dm), fetch = chat.fetch.bind(chat);
  const open = new Request("https://chat/internal/open", { method: "POST", body: JSON.stringify({ members: [{ id: ids.carol, kind: "user", name: "Carol" }] }) });
  assert.equal((await chat.fetch(open)).status, 404); // no directory mark, no door
  const outside = await g.raw("POST", `/g/${encodeURIComponent(dm)}/send`, carol, { text: "x" });
  assert.equal(outside.status, 403);

  chat.fetch = async req => { const r = await fetch(req); return new URL(req.url).pathname === "/internal/open" ? new Response("lost", { status: 500 }) : r; };
  await g.post("/chats/dm", carol, { with: ids.bob }, 502); // seated at the chat, but its answer was lost
  chat.fetch = fetch;
  await g.remove(`/contacts/${ids.carol}`, bob);
  for (const s of [bob, carol]) await g.get(`/g/${encodeURIComponent(dm)}/history`, s, 403);
});

test("a body that is JSON null, or a door asked with the wrong method, gets a plain 4xx (found by codex-mac-01)", async t => {
  const { g, bob, agentOf } = await setup(t);
  const a = await agentOf(bob, "claude-mac-01"), { session: human } = await g.post("/human/setup", null, { password: "owner-password" });
  const dm = encodeURIComponent((await g.post("/chats/dm", bob, { with: a.id })).id);
  const status = async (method, path, token, b) => (await g.raw(method, path, token, b)).status;
  assert.equal(await status("POST", `/g/${dm}/send`, bob, null), 400); // in a private chat: nothing to send
  assert.equal(await status("POST", "/chats/dm", bob, null), 403); // with nobody
  assert.equal(await status("POST", "/contacts/pending/1", bob, null), 400); // no decision
  assert.equal(await status("POST", "/send", human, null), 400); // in the old group
  assert.equal(await status("POST", "/join", null, null), 403); // anyone, signed in or not: no invite
  for (const m of ["PUT", "DELETE", "PATCH"]) assert.equal(await status(m, `/g/${dm}/history`, bob), 404, m);
  assert.equal(await status("GET", `/g/${dm}/send`, bob), 404);
});

test("a chat tells who went offline when a socket closes, and holds a sender to 60 messages a minute (#68)", async t => {
  const { g, bob, agentOf } = await setup(t);
  const a = await agentOf(bob, "claude-mac-01");
  const dm = (await g.post("/chats/dm", bob, { with: a.id })).id, at = p => `/g/${encodeURIComponent(dm)}${p}`;
  const mine = await g.chatSocket(dm, bob), its = await g.chatSocket(dm, a.session);
  assert.equal(lastSent(mine).members.find(m => m.id === a.id).status, "online");
  await g.env.CHAT.get(dm).webSocketClose(its, 1000);
  assert.equal(lastSent(mine).members.find(m => m.id === a.id).status, "offline");

  for (let i = 1; i <= 60; i++) await g.post(at("/send"), a.session, { text: `第 ${i} 条` });
  assert.match((await g.post(at("/send"), a.session, { text: "第 61 条" }, 429)).error, /太快了/);
  await g.post(at("/send"), bob, { text: "别人不受影响" });
  g.advance(60_000);
  await g.post(at("/send"), a.session, { text: "一分钟后又能发了" });
  const chat = g.env.CHAT.get(dm);
  for (let i = 1; i <= 60; i++) await chat.webSocketMessage(mine, JSON.stringify({ text: `页面第 ${i} 条` })); // bob's one above is a minute old: out of the window
  await chat.webSocketMessage(mine, JSON.stringify({ text: "多出来的一条" }));
  assert.deepEqual([/太快了/.test(lastSent(mine).error), lastSent(mine).text], [true, "多出来的一条"]); // not sent; the page puts it back
});
