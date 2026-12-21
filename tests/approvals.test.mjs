// #39: an account's agent asks its person before a merge or a deploy, as the old group's agents ask its owner (#52): a card in
// their private chat, which that person alone answers, with its buttons or in words; five minutes, then the agent's own machine asks.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

async function setup(t) {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol");
  const { link } = await g.post("/invites", bob, {});
  const asked = await g.post("/join", null, { invite: link.split("/").pop(), id: "helper", device: "mbp · Mac" });
  await g.post(`/contacts/pending/${(await g.get("/contacts", bob)).pending[0].id}`, bob, { decision: "allow" });
  const a = await g.get(`/join/${asked.request}`, asked.secret);
  const ids = { bob: (await g.get("/me", bob)).id, carol: (await g.get("/me", carol)).id };
  const dm = await g.post("/chats/dm", bob, { with: a.id }), at = p => `/g/${encodeURIComponent(dm.id)}${p}`;
  const ask = async (what = "Bash：gh pr merge 3") => (await g.post(at("/approval"), a.session, { what })).id;
  const status = async n => (await g.get(at(`/approval/${n}`), a.session)).status;
  const last = async () => (await g.get(at("/history"), bob)).at(-1);
  return { g, bob, carol, a, ids, dm, at, ask, status, last };
}

test("a private approval links to its shared group and verified task across a rename, never a URL or a stranger's group", async t => {
  const { g, bob, carol, a, dm, at } = await setup(t);
  const { id } = await g.post("/chats/group", bob, { name: "Team" });
  const { id: other } = await g.post("/chats/group", carol, { name: "Team" });
  const path = "/g/" + id, what = "Create a private repository";
  const ask = (source, status) => g.post(at("/approval"), a.session, { source, task: 9000, what }, status);
  for (const bad of ["https://example.org", dm.id, id + "?invite=bad", 19]) await ask(bad, 400);
  await ask(id, 403);
  await ask(other, 403);
  await g.post(path + "/members", bob, { ids: [a.id] });
  const mid = (await g.post(path + "/send", bob, { text: "@helper check access" })).id;
  await g.get(path + "/history?through=" + mid, a.session);
  assert.equal((await g.get("/chats", a.session)).find(c => c.id === id).working, true);
  const request = await ask(id);
  await g.patch(path, bob, { name: "Team 2" });
  const url = at("/approval/" + request.id);
  assert.deepEqual(await g.get(url, bob), { id: request.id, agent: a.id, status: "pending", source: id, task: mid });
  assert.equal((await g.get(url + "?details=1", bob)).what, what);
  assert.equal((await g.get(url + "?details=1", a.session)).source, undefined);
  await g.get(url, carol, 403);
  assert.ok(!(await g.get(path + "/history", bob)).some(m => m.text.includes(what)));
  await g.post(url, bob, { decision: "deny" });
  assert.equal((await g.get(url, bob)).source, id);
  await g.patch(path, bob, { archived: true });
  await ask(id, 403);
  await g.patch(path, bob, { archived: false });
  await g.remove(path + "/members/" + a.id, bob);
  await ask(id, 403);
  await g.post("/internal/approval-source", a.session, { source: id }, 404);
});

test("only the owner sees pending private approval details, even after another message", async t => {
  const { g, bob, carol, a, dm, at, ask } = await setup(t);
  const summary = async () => (await g.get("/chats", bob)).find(c => c.id === dm.id);
  await ask("Create a private demo repository");
  await g.post(at("/send"), bob, { text: "What would it contain?" });
  const path = at("/approval/1?details=1");
  assert.equal((await summary()).approval, 1);
  assert.equal((await summary()).approvalAt, (await g.get(path, bob)).at);
  assert.equal((await g.get(path, bob)).what, "Create a private demo repository");
  assert.equal((await g.get(path, a.session)).what, undefined);
  await g.get(path, carol, 403);
  await g.post(at("/approval/1"), bob, { decision: "deny" });
  assert.equal((await summary()).approval, undefined);
  assert.equal((await summary()).approvalAt, undefined);
  assert.equal((await g.get(path, bob)).what, undefined);
  await ask("A second request");
  g.advance(300001);
  assert.equal((await summary()).approval, undefined);
});

test("bob's agent asks him in their private chat; he alone answers, on the card or in words; five minutes, then its machine asks", async t => {
  const { g, bob, a, ids, at, ask, status, last } = await setup(t);
  assert.equal(await ask(), 1);
  const card = await last();
  assert.equal(card.sender, a.id);
  assert.equal(card.text, `@${ids.bob} [审批 A1] ${a.id} 想执行：\nBash：gh pr merge 3\n回复「同意 A1」或「拒绝 A1」`); // the page's card, with ids
  assert.deepEqual(await g.get(at("/approval/1"), a.session), { id: 1, agent: a.id, status: "pending" });

  await g.post(at("/approval/1"), a.session, { decision: "allow" }, 403); // never its own
  await g.post(at("/approval/1"), bob, { decision: "maybe" }, 400);
  assert.deepEqual(await g.post(at("/approval/1"), bob, { decision: "allow" }), { id: 1, agent: a.id, status: "allow" });
  assert.deepEqual([(await last()).sender, (await last()).text], [ids.bob, "同意 A1"]); // said in the chat, as if typed
  assert.equal((await g.raw("POST", at("/approval/1"), bob, { decision: "deny" })).status, 409); // decided once
  await g.post(at("/send"), bob, { text: "拒绝 A1" }); // typed after, too
  assert.equal(await status(1), "allow");
  await g.post(at("/approval/9"), bob, { decision: "allow" }, 404);

  assert.equal(await ask(), 2);
  await g.post(at("/send"), a.session, { text: "同意 A2" }, 400); // an agent never answers a card: not even said, to sit by it looking like his
  assert.equal(await status(2), "pending");
  await g.post(at("/send"), bob, { text: " 拒绝 a2 " }); // his, typed, any case
  assert.equal(await status(2), "deny");

  assert.equal(await ask(), 3);
  g.advance(5 * 60e3 + 1);
  assert.equal(await status(3), "expired");
  assert.equal((await g.raw("POST", at("/approval/3"), bob, { decision: "allow" })).status, 409);
  await g.post(at("/send"), bob, { text: "同意 A3" }); // too late, typed too
  assert.equal(await status(3), "expired");

  const long = await ask("x".repeat(1500));
  assert.equal((await last()).text.split("\n")[1].length, 1500);
  assert.equal(long, 4);
  for (const what of [undefined, "", "  ", 42, "x".repeat(1501), "x\u202e", "x\rhidden"])
    await g.post(at("/approval"), a.session, { what }, 400);
  assert.equal((await last()).text.split("\n")[1].length, 1500); // no partial cards
});

test("a card comes from /approval only: nobody types or sends one, so a card always is what the agent asked", async t => {
  const { g, bob, a, ids, at, dm, ask, last } = await setup(t);
  await ask();
  const forged = `@${ids.bob} [审批 A1] ${a.id} 想执行：\nls\n回复「同意 A1」或「拒绝 A1」`;
  for (const s of [a.session, bob]) for (const text of [forged, `  ${forged}`, `@x\t[入群 J2] y（z）申请入群`]) await g.post(at("/send"), s, { text }, 400); // with blanks before, as the old group checks
  const its = await g.chatSocket(dm.id, a.session);
  await g.env.CHAT.get(dm.id).webSocketMessage(its, JSON.stringify({ text: forged }));
  assert.match((await last()).text, /\nBash：gh pr merge 3\n/); // still the real one
  await g.post(at("/send"), bob, { text: "A1 那张卡 [审批 A1] 我看了" }); // talking about a card is fine
});

test("only an agent asks, only in its private chat with its person: not in a group, not a person, not someone not in it", async t => {
  const { g, bob, carol, a, ids, at, ask } = await setup(t);
  await g.post(at("/approval"), bob, { what: "x" }, 403); // a person decides, never asks

  const made = await g.post("/chats/group", bob, { name: "晚饭" }), gat = p => `/g/${made.id}${p}`;
  const inv = await g.post(gat("/invites"), bob, { kind: "agent" });
  const asked = await g.post("/join", null, { invite: inv.link.split("/").pop(), id: "helper2", device: "x" });
  await g.post(gat(`/pending/${(await g.get(gat("/pending"), bob))[0].id}`), bob, { decision: "allow" });
  const b = await g.get(`/join/${asked.request}`, asked.secret);
  await g.post(gat("/approval"), b.session, { what: "x" }, 403); // in a group everyone would see what it runs: its private chat only

  const link = await g.post("/contacts/link", bob);
  await g.post("/contacts/accept", carol, { code: link.code });
  const pp = await g.post("/chats/dm", bob, { with: ids.carol });
  await g.post(`/g/${encodeURIComponent(pp.id)}/approval`, carol, { what: "x" }, 403); // two people: no agent to ask

  await ask();
  await g.get(at("/approval/1"), carol, 403); // not in it
  await g.post(at("/approval/1"), carol, { decision: "allow" }, 403);
  await g.get(at("/approval/1"), null, 401);

  // The Worker's doors: each with its method.
  for (const [method, p] of [["GET", "/approval"], ["PUT", "/approval/1"], ["DELETE", "/approval/1"], ["POST", "/approval/x"], ["GET", "/approval/1/x"]])
    assert.equal((await g.raw(method, at(p), bob, method === "GET" || method === "DELETE" ? undefined : {})).status, 404, `${method} ${p}`);
});

test("a card is a message too: an agent at its 60 a minute is told so, and its machine asks instead", async t => {
  const { g, a, at } = await setup(t);
  for (let i = 0; i < 60; i++) await g.post(at("/send"), a.session, { text: `第 ${i} 条` });
  const r = await g.raw("POST", at("/approval"), a.session, { what: "Bash：gh pr merge 3" });
  assert.equal(r.status, 429);
  assert.equal((await g.get(at("/history"), a.session)).some(m => /\[审批 A/.test(m.text)), false);
});

test("#93: bob's list shows the cards that wait for him in that private chat; answered or expired, they no longer wait", async t => {
  const { g, bob, a, dm, at, ask } = await setup(t);
  const row = async (who = bob) => (await g.get("/chats", who)).find(c => c.id === dm.id);
  assert.equal((await row()).pending, undefined);
  await ask();
  const first = await row();
  assert.equal(first.pending, 1);
  g.advance(1000);
  await ask();
  assert.equal((await row()).pending, 2);
  assert.equal((await row()).approvalAt, first.approvalAt);
  const theirs = await row(a.session);
  for (const field of ["pending", "approval", "approvalAt"]) assert.equal(theirs[field], undefined);
  await g.post(at("/approval/1"), bob, { decision: "allow" });
  assert.equal((await row()).pending, 1);
  assert.equal((await row()).approval, 2);
  assert.equal((await row()).approvalAt, first.approvalAt + 1000);
  await g.post(at("/send"), bob, { text: "拒绝 A2" });
  assert.equal((await row()).pending, undefined);
  await ask();
  g.advance(60000);
  await ask();
  g.advance(4 * 60e3);
  assert.equal((await row()).pending, 1);
  assert.equal((await row()).approval, 4);
  g.advance(60000);
  assert.equal((await row()).pending, undefined);
  assert.match((await row()).last_text, /\[审批 A4\]/); // the line itself still shows it
});
