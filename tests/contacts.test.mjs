// #39 1b: a person's agents are their contacts, in no group; people become each other's contacts by a one-time link.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

const code = link => link.split("/").pop();
// An agent asks with bob's invite (what `agentchat join` sends), as the given name.
async function ask(g, link, id = "claude-mac-01", status = 200) {
  return g.post("/join", null, { invite: code(link), id, device: "bob-mbp · Mac" }, status);
}

test("bob's agent asks with his invite, he checks the short code in his contacts and lets it in; it gets a session once", async t => {
  const g = group(t);
  const { session: human } = await g.post("/human/setup", null, { password: "owner-password" });
  const before = (await g.get("/history", human)).length;
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol");
  const { link, say } = await g.post("/invites", bob, { kind: "agent" });
  assert.match(say, /安装 Yappy AG 和 Yappy Skill.*监听 https:\/\/group.test\/invite\/c_/);
  assert.match(await (await g.page(new URL(link).pathname)).text(), /做你联系人的邀请（不进任何群）/);

  const asked = await ask(g, link);
  assert.match(asked.request, /^c\d+$/);
  assert.match(asked.say, /Bob 的联系人：claude-mac-01（bob-mbp · Mac），短码 \d{4}/);
  assert.deepEqual((await g.get(`/join/${asked.request}`, asked.secret)), { status: "pending" });
  await g.get(`/join/${asked.request}`, "not-the-secret", 403);

  const { pending } = await g.get("/contacts", bob);
  assert.deepEqual(pending.map(p => [p.name, p.device, p.short]), [["claude-mac-01", "bob-mbp · Mac", asked.short]]);
  assert.deepEqual((await g.get("/contacts", carol)).pending, []); // carol sees nothing of it
  await g.post(`/contacts/pending/${pending[0].id}`, carol, { decision: "allow" }, 404);

  const { agent } = await g.post(`/contacts/pending/${pending[0].id}`, bob, { decision: "allow" });
  assert.match(agent.id, /^a:[0-9a-f]{12}$/);
  await g.post(`/contacts/pending/${pending[0].id}`, bob, { decision: "deny" }, 409); // decided once
  const got = await g.get(`/join/${asked.request}`, asked.secret);
  assert.equal(got.id, agent.id);
  assert.equal(got.gen, undefined); // the Worker signs; the generation stays inside
  assert.match(got.say, /已成为 Bob 的联系人/);
  const bobId = (await g.get("/me", bob)).id; // its private chat with bob is new: it reads it from the start, as soon as it has its session
  assert.deepEqual(got.since, { [`dm~${[agent.id, bobId].sort().join("~")}`]: 0 });
  assert.deepEqual(await g.get(`/join/${asked.request}`, asked.secret), { status: "joined" }); // handed out once

  const a = got.session;
  assert.deepEqual(await g.get("/me", a), { id: agent.id, kind: "agent", name: "claude-mac-01", device: "bob-mbp · Mac", owner: { id: (await g.get("/me", bob)).id, name: "Bob" } });
  assert.deepEqual((await g.get("/contacts", bob)).contacts.map(c => [c.id, c.kind, c.name]), [[agent.id, "agent", "claude-mac-01"]]);
  assert.deepEqual((await g.get("/contacts", a)).contacts.map(c => c.name), ["Bob"]); // its person, no one else
  for (const [path, body] of [["/invites", {}], ["/contacts/link", {}], [`/contacts/pending/${pending[0].id}`, { decision: "allow" }]])
    await g.post(path, a, body, 403); // it reads; its person decides

  // In no group: nothing of it in the old one, which it cannot enter.
  await g.get("/history", a, 404);
  const ws = await g.tryConnect(a);
  assert.equal(ws.close.mock.calls[0]?.arguments[0], 1008);
  assert.equal((await g.get("/history", human)).length, before);
  assert.equal((await g.get("/members", human)).some(m => m.id === agent.id || m.id === "claude-mac-01"), false);
});

test("an invite is bob's, used once, for a day; a request waits an hour; a refused agent gets nothing", async t => {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob");
  await g.post("/invites", bob, { kind: "person" }, 400); // people are added by a contact link

  const used = (await g.post("/invites", bob, {})).link;
  await ask(g, used);
  await ask(g, used, "codex-mac-01", 403);

  const old = (await g.post("/invites", bob, {})).link;
  g.advance(24 * 3600000 + 1);
  await ask(g, old, "codex-mac-01", 403);

  const late = await ask(g, (await g.post("/invites", bob, {})).link, "late-one");
  const { pending } = await g.get("/contacts", bob);
  assert.deepEqual(pending.map(p => p.name), ["late-one"]); // the first one (a day old) no longer waits
  g.advance(3600000 + 1);
  assert.deepEqual((await g.get("/contacts", bob)).pending, []);
  await g.post(`/contacts/pending/${pending[0].id}`, bob, { decision: "allow" }, 409);
  assert.deepEqual(await g.get(`/join/${late.request}`, late.secret), { status: "expired" });

  const no = await ask(g, (await g.post("/invites", bob, {})).link, "no-thanks");
  const [p] = (await g.get("/contacts", bob)).pending;
  assert.deepEqual(await g.post(`/contacts/pending/${p.id}`, bob, { decision: "deny" }), { id: p.id, status: "refused" });
  assert.deepEqual(await g.get(`/join/${no.request}`, no.secret), { status: "refused" });
  assert.deepEqual((await g.get("/contacts", bob)).contacts, []);
});

test("an agent's name: letters, digits and . _ -, not a name the system answers to, once among one person's agents", async t => {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol");
  const invite = async (who = bob) => (await g.post("/invites", who, {})).link;
  for (const bad of ["two words", "@all", "a:123", "ALL", "human", "x".repeat(41)]) await ask(g, await invite(), bad, 400);
  await ask(g, await invite(), "claude-mac-01");
  await ask(g, await invite(), "CLAUDE-MAC-01", 409); // still waiting counts
  const [p] = (await g.get("/contacts", bob)).pending;
  await g.post(`/contacts/pending/${p.id}`, bob, { decision: "allow" });
  await ask(g, await invite(), "Claude-Mac-01", 409); // let in counts
  await ask(g, await invite(carol), "claude-mac-01"); // carol's agent may share the name: they are never in one chat by that alone
});

test("bob takes his agent back: its session ends; nobody else can", async t => {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol");
  const asked = await ask(g, (await g.post("/invites", bob, {})).link);
  const [p] = (await g.get("/contacts", bob)).pending;
  const { agent } = await g.post(`/contacts/pending/${p.id}`, bob, { decision: "allow" });
  const { session } = await g.get(`/join/${asked.request}`, asked.secret);

  await g.remove(`/contacts/${agent.id}`, carol, 404);
  await g.remove(`/contacts/${agent.id}`, session, 403);
  assert.deepEqual(await g.remove(`/contacts/${agent.id}`, bob), { removed: agent.id });
  await g.get("/me", session, 401);
  assert.deepEqual((await g.get("/contacts", bob)).contacts, []);

  // Taken back before it came for its session: it gets none.
  const late = await ask(g, (await g.post("/invites", bob, {})).link, "codex-mac-01");
  const [q] = (await g.get("/contacts", bob)).pending;
  const { agent: b } = await g.post(`/contacts/pending/${q.id}`, bob, { decision: "allow" });
  await g.remove(`/contacts/${b.id}`, bob);
  assert.deepEqual(await g.get(`/join/${late.request}`, late.secret), { status: "removed" });
});

test("two people become contacts by a one-time link, and either can end it for both", async t => {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol"), dave = await g.user("dave@gmail.com", "Dave");
  const { link, code: c } = await g.post("/contacts/link", bob);
  assert.match(link, new RegExp(`/contact/${c}$`));
  assert.equal((await g.page(new URL(link).pathname)).status, 200); // the page takes it from there

  await g.post("/contacts/accept", bob, { code: c }, 400); // his own, and it stays usable
  assert.deepEqual((await g.post("/contacts/accept", carol, { code: c })).contact.name, "Bob");
  await g.post("/contacts/accept", dave, { code: c }, 403); // once
  const [bobId, carolId] = [(await g.get("/me", bob)).id, (await g.get("/me", carol)).id];
  assert.deepEqual((await g.get("/contacts", bob)).contacts.map(x => [x.id, x.kind, x.name]), [[carolId, "user", "Carol"]]);
  assert.deepEqual((await g.get("/contacts", carol)).contacts.map(x => x.id), [bobId]);
  assert.deepEqual((await g.get("/contacts", dave)).contacts, []);

  const agentInvite = (await g.post("/invites", bob, {})).link;
  await g.post("/contacts/accept", dave, { code: code(agentInvite) }, 403); // an agent's invite is not a contact link
  const old = (await g.post("/contacts/link", dave)).code;
  g.advance(24 * 3600000 + 1);
  await g.post("/contacts/accept", carol, { code: old }, 403);

  await g.remove(`/contacts/${bobId}`, dave, 404);
  assert.deepEqual(await g.remove(`/contacts/${bobId}`, carol), { removed: bobId });
  assert.deepEqual((await g.get("/contacts", bob)).contacts, []);
});

test("a request from a group is private, deduplicated, and opens no DM until accepted", async t => {
  const g = group(t);
  const bob = await g.user("bob@example.com", "Bob"), carol = await g.user("carol@example.com", "Carol"), dave = await g.user("dave@example.com", "Dave");
  const { id: b } = await g.get("/me", bob), { id: c } = await g.get("/me", carol);
  const { id: chat } = await g.post("/chats/group", bob, { name: "Team" });
  const path = "/g/" + chat;
  const ask = (status = 200) => g.post("/contacts/request", bob, { chat, to: c }, status);
  await ask(403);
  const join = async () => g.post("/groups/accept", carol, { code: code((await g.post(path + "/invites", bob, { kind: "person" })).link) });
  await join();
  const ws = await g.meSocket(carol);
  const history = await g.get(path + "/history", bob);
  const inbox = async () => (await g.get("/contacts", carol)).pending;
  await g.post("/contacts/request", dave, { chat, to: b }, 403);
  await g.post("/contacts/request", bob, { chat, to: b }, 403);
  assert.deepEqual(await ask(), { pending: true });
  assert.ok(ws.got.some(m => m.changed));
  await ask();
  assert.equal((await inbox()).length, 1);
  assert.deepEqual(await g.get(path + "/history", bob), history);
  await g.post("/chats/dm", bob, { with: c }, 403);
  const [q] = await inbox();
  assert.deepEqual([q.name, q.kind, q.via], ["Bob", "user", "Team"]);
  await g.post("/contacts/accept", dave, { code: q.id }, 403);
  await g.post("/contacts/accept", carol, { code: q.id, decision: "deny" });
  assert.deepEqual(await inbox(), []);
  await g.post("/contacts/accept", carol, { code: q.id }, 403);
  await ask();
  const [expired] = await inbox();
  g.advance(86400001);
  await g.post("/contacts/accept", carol, { code: expired.id }, 403);
  await ask();
  const [gone] = await inbox();
  await g.post(path + "/leave", carol);
  await g.post("/contacts/accept", carol, { code: gone.id }, 403);
  await join();
  await ask();
  await g.post("/contacts/request", carol, { chat, to: b });
  const [ok] = await inbox();
  const result = await g.post("/contacts/accept", carol, { code: ok.id, decision: "allow" });
  assert.equal(result.contact.id, b);
  assert.deepEqual((await g.get("/contacts", bob)).pending, []);
  assert.deepEqual(await inbox(), []);
  assert.equal((await ask()).contact.id, c);
  const dm = await g.post("/chats/dm", bob, { with: c });
  assert.equal((await g.post("/chats/dm", carol, { with: b })).id, dm.id);
});
