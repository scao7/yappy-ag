// Groups. Owners can add contacts, invite newcomers, remove members and rename the group.
// A member may leave. g~<id>, checked against its own seats like a private chat.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

const lastSent = ws => JSON.parse(ws.send.mock.calls.at(-1).arguments[0]);
const code = link => link.split("/").pop();

// bob's group 「晚饭 小组」, and carol and dave who are not in it yet.
async function setup(t) {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob"), carol = await g.user("carol@gmail.com", "Carol"), dave = await g.user("dave@gmail.com", "Dave");
  const ids = { bob: (await g.get("/me", bob)).id, carol: (await g.get("/me", carol)).id, dave: (await g.get("/me", dave)).id };
  const made = await g.post("/chats/group", bob, { name: "  晚饭  小组 " });
  const at = p => `/g/${made.id}${p}`;
  const texts = async (s = bob) => (await g.get(at("/history"), s)).map(m => m.text);
  const bring = async s => g.post("/groups/accept", s, { code: code((await g.post(at("/invites"), bob, { kind: "person" })).link) });
  const agentIn = async name => { // with bob's group invite, let in once he checks its short code: what `agentchat join` gets
    const asked = await g.post("/join", null, { invite: code((await g.post(at("/invites"), bob, { kind: "agent" })).link), id: name, device: "mbp · Mac" });
    const p = (await g.get(at("/pending"), bob)).find(q => q.name === name);
    await g.post(at(`/pending/${p.id}`), bob, { decision: "allow" });
    return g.get(`/join/${asked.request}`, asked.secret);
  };
  return { g, bob, carol, dave, ids, made, at, texts, bring, agentIn };
}

test("bob makes a group and owns it: in his list, him its one member, a note that he made it; twenty at most", async t => {
  const { g, bob, carol, ids, made, at, texts } = await setup(t);
  const { id, ...rest } = made;
  assert.match(id, /^g~[0-9a-f]{12}$/);
  assert.deepEqual(rest, { kind: "group", name: "晚饭 小组", role: "owner", pending: 0 });
  const mine = (await g.get("/chats", bob)).find(c => c.id === id);
  assert.deepEqual([mine.kind, mine.name, mine.role, mine.pending, mine.last_sender], ["group", "晚饭 小组", "owner", 0, "system"]);
  assert.deepEqual((await g.get(at("/members"), bob)).map(m => [m.id, m.kind, m.name, m.role]), [[ids.bob, "user", "Bob", "owner"]]);
  assert.deepEqual(await texts(), ["Bob 建了群「晚饭 小组」"]);
  assert.equal((await g.get("/chats", carol)).some(c => c.id === id), false);
  await g.get(at("/history"), carol, 403);

  for (const name of ["", "   ", "x".repeat(41), "a\u0007b", 42]) await g.post("/chats/group", bob, { name }, 400);
  for (let i = 1; i <= 20; i++) await g.post("/chats/group", carol, { name: `群 ${i}` });
  await g.post("/chats/group", carol, { name: "第 21 个" }, 403);
});

test("a person's link: carol opens it signed in and is in; used once, for a day; one name each in a group, any case", async t => {
  const { g, bob, carol, dave, made, at, texts } = await setup(t);
  const { link, say, kind } = await g.post(at("/invites"), bob, { kind: "person" });
  assert.equal(kind, "person");
  assert.match(link, /^https:\/\/group\.test\/group\/[0-9a-f]{32}$/);
  assert.match(say, /^进群「晚饭 小组」：用 Gmail 登录后打开 https:\/\/group\.test\/group\//);
  assert.equal((await g.page(new URL(link).pathname)).status, 200); // the page: it signs in, then accepts

  const chat = { id: made.id, kind: "group", name: "晚饭 小组" };
  assert.deepEqual(await g.post("/groups/accept", carol, { code: code(link) }), { chat });
  assert.deepEqual(await g.post("/groups/accept", carol, { code: code(link) }), { chat }); // already in: the link still opens it for her
  await g.post("/groups/accept", dave, { code: code(link) }, 403); // used
  const its = (await g.get("/chats", carol)).find(c => c.id === made.id);
  assert.deepEqual([its.role, "pending" in its], ["member", false]); // who waits is the owner's business
  assert.deepEqual((await g.get(at("/members"), carol)).map(m => [m.name, m.role]).sort(), [["Bob", "owner"], ["Carol", "member"]]);
  assert.equal((await texts(carol)).at(-1), "Carol 通过邀请链接加入了群");
  await g.post(at("/send"), carol, { text: "@Bob 我来了" });
  assert.equal((await texts()).at(-1), "@Bob 我来了");

  const old = code((await g.post(at("/invites"), bob, { kind: "person" })).link);
  g.advance(24 * 3600000 + 1);
  await g.post("/groups/accept", dave, { code: old }, 403);
  await g.post("/groups/accept", dave, { code: "nope" }, 403);
  await g.post("/contacts/accept", dave, { code: code((await g.post(at("/invites"), bob, { kind: "person" })).link) }, 403); // a group's link adds no contact

  // @CAROL has to reach one of them: no second Carol, any case, by a link or by a new name
  const other = await g.user("carol2@gmail.com", "CAROL");
  const fresh = code((await g.post(at("/invites"), bob, { kind: "person" })).link);
  await g.post("/groups/accept", other, { code: fresh }, 409);
  await g.patch("/me", other, { name: "Carol Two" });
  await g.post("/groups/accept", other, { code: fresh });
  await g.patch("/me", carol, { name: "carol two" }, 409);
  await g.patch("/me", carol, { name: "Caroline" });
  await g.patch("/me", carol, { name: "caroline" }); // her own name, another case: still hers
  assert.deepEqual((await g.get(at("/members"), bob)).map(m => m.name).sort(), ["Bob", "Carol Two", "caroline"]);
});

test("an agent with bob's group invite: he checks its short code in the group, not in his contacts; let in, it talks there", async t => {
  const { g, bob, carol, ids, made, at, texts, bring } = await setup(t);
  await bring(carol);
  const { link, say } = await g.post(at("/invites"), bob, { kind: "agent" });
  assert.match(link, /\/invite\/g_[a-km-np-z2-9]{8}$/); // short enough to type (#79): the group's owner still checks the short code
  assert.match(say, /^进群「晚饭 小组」（需要 Node 22\+）[\s\S]*agentchat\.mjs join https:\/\/group\.test\/invite\/g_/);
  await g.post(at("/invites"), bob, { kind: "robot" }, 400);
  await g.post(at("/invites"), carol, { kind: "agent" }, 403); // its owner invites

  const ws = await g.chatSocket(made.id, bob);
  const asked = await g.post("/join", null, { invite: code(link), id: "helper", device: "mbp · Mac" });
  assert.match(asked.say, /^已申请进群「晚饭 小组」：helper（mbp · Mac），短码 \d{4}。请群主在聊天上方核对短码后同意/); // where the page shows it
  assert.deepEqual(lastSent(ws), { type: "pending" }); // bob's page asks for the list: nothing of it in the event
  const [p] = await g.get(at("/pending"), bob);
  assert.deepEqual([p.by, p.name, p.device, p.short], [ids.bob, "helper", "mbp · Mac", asked.short]);
  assert.equal((await g.get("/chats", bob)).find(c => c.id === made.id).pending, 1);
  assert.deepEqual((await g.get("/contacts", bob)).pending, []); // a group's request, not a contact's
  await g.post(`/contacts/pending/${p.id}`, bob, { decision: "allow" }, 404); // nor let in from there
  await g.get(at("/pending"), carol, 403);
  await g.post(at(`/pending/${p.id}`), carol, { decision: "allow" }, 403);
  await g.post(at(`/pending/${p.id}`), bob, { decision: "maybe" }, 400);
  await g.post(at("/pending/999"), bob, { decision: "allow" }, 404);
  await g.post("/join", null, { invite: code((await g.post("/invites", bob, {})).link), id: "his-own", device: "x" }); // to be his contact
  const [mine] = (await g.get("/contacts", bob)).pending;
  await g.post(at(`/pending/${mine.id}`), bob, { decision: "allow" }, 404); // not a group's to let in

  const said = (await g.get(at("/history"), bob)).at(-1).id; // all said before it was let in
  const { agent } = await g.post(at(`/pending/${p.id}`), bob, { decision: "allow" });
  assert.match(agent.id, /^a:[0-9a-f]{12}$/);
  await g.post(at(`/pending/${p.id}`), bob, { decision: "deny" }, 409); // decided once
  await g.post(at("/send"), bob, { text: "@helper 进来了？" }); // before it even has its session
  const got = await g.get(`/join/${asked.request}`, asked.secret);
  assert.equal(got.id, agent.id);
  // It reads the group from when it was let in, so bob's @ above still rings; its private chat with bob, from the start.
  assert.deepEqual(got.since, { [`dm~${[agent.id, ids.bob].sort().join("~")}`]: 0, [made.id]: said });
  assert.equal((await g.get(at(`/history?after=${said}`), got.session)).map(m => m.text).join(" | "), "Bob 添加了成员 helper | @helper 进来了？");
  assert.match(got.say, /^已进群「晚饭 小组」：helper/);
  assert.equal((await g.get("/chats", bob)).find(c => c.id === made.id).pending, 0);
  assert.deepEqual((await g.get(at("/members"), carol)).map(m => [m.name, m.kind]).sort(), [["Bob", "user"], ["Carol", "user"], ["helper", "agent"]]);
  assert.equal((await texts()).at(-2), "Bob 添加了成员 helper");
  await g.post(at("/send"), got.session, { text: "收到" });
  assert.equal((await texts(carol)).at(-1), "收到");
  assert.equal((await g.get("/chats", got.session)).find(c => c.id === made.id).role, "member");
  assert.deepEqual((await g.get("/contacts", bob)).contacts.map(c => c.name), ["helper"]); // bob's agent, as he invited it; carol is no contact of his for being in his group

  // An agent makes no group and takes no person's link: here it only reads, its person decides.
  await g.post("/chats/group", got.session, { name: "x" }, 403);
  await g.post("/groups/accept", got.session, { code: code((await g.post(at("/invites"), bob, { kind: "person" })).link) }, 403);

  // One name each in the group, any case, those waiting included; a refused one gets nothing.
  const ask = async (id, status) => g.post("/join", null, { invite: code((await g.post(at("/invites"), bob, { kind: "agent" })).link), id, device: "x" }, status);
  await ask("HELPER", 409);
  await ask("bob", 409);
  const no = await ask("nope");
  await ask("NOPE", 409);
  await g.patch("/me", carol, { name: "Nope" }, 409); // nor may a person take a name that waits
  await g.post("/groups/accept", await g.user("n@gmail.com", "NOPE"), { code: code((await g.post(at("/invites"), bob, { kind: "person" })).link) }, 409);
  const q = (await g.get(at("/pending"), bob)).find(r => r.name === "nope");
  assert.deepEqual(await g.post(at(`/pending/${q.id}`), bob, { decision: "deny" }), { id: q.id, status: "refused" });
  assert.deepEqual(await g.get(`/join/${no.request}`, no.secret), { status: "refused" });
  await ask("NOPE"); // free again
});

test("bob removes, members leave, he renames; his agent taken back leaves every group it sat in", async t => {
  const { g, bob, carol, dave, ids, made, at, texts, bring, agentIn } = await setup(t);
  await bring(carol); await bring(dave);
  const helper = await agentIn("helper");

  for (const [s, text] of [[carol, "我是 Carol"], [dave, "我是 Dave"]]) await g.post(at("/send"), s, { text });
  const hers = await g.chatSocket(made.id, carol);
  await g.remove(at(`/members/${encodeURIComponent(ids.dave)}`), carol, 403); // the owner removes
  assert.deepEqual(await g.remove(at(`/members/${encodeURIComponent(ids.carol)}`), bob), { removed: ids.carol }); // the colon as %3A
  assert.equal(hers.close.mock.calls[0]?.arguments[0], 1008);
  await g.get(at("/history"), carol, 403);
  await g.post(at("/leave"), carol, {}, 403);
  assert.equal((await g.get("/chats", carol)).some(c => c.id === made.id), false);
  assert.equal((await texts()).at(-1), "Bob 移除了成员 Carol");
  await g.remove(at(`/members/${ids.carol}`), bob, 404); // not in it any more
  await g.remove(at(`/members/${ids.bob}`), bob, 400); // nor can its owner go
  await g.post(at("/leave"), bob, {}, 400);

  assert.deepEqual(await g.post(at("/leave"), dave, {}), { left: made.id });
  assert.equal((await texts()).at(-1), "Dave 退出了群");
  await g.post(at("/leave"), helper.session, {}, 403); // an agent here only reads: its person takes it out

  await g.patch(at(""), helper.session, { name: "x" }, 403);
  await g.patch(at(""), bob, { name: " " }, 400);
  assert.deepEqual(await g.patch(at(""), bob, { name: "周末 小组" }), { id: made.id, kind: "group", name: "周末 小组" });
  assert.equal((await g.get("/chats", helper.session)).find(c => c.id === made.id).name, "周末 小组");
  assert.equal((await texts()).at(-1), "Bob 把群名改成了「周末 小组」");

  // Taking his agent back takes it out of the group too: a chat checks seats, and a seat left behind would let it in.
  const its = await g.chatSocket(made.id, helper.session);
  await g.remove(`/contacts/${helper.id}`, bob);
  assert.equal(its.close.mock.calls[0]?.arguments[0], 1008);
  assert.deepEqual((await g.get(at("/members"), bob)).map(m => m.name), ["Bob"]);
  assert.equal((await texts()).at(-1), "Bob 移除了成员 helper");

  // Who left or was removed still signs what they said, by their name; system notes have none; a rename shows at once.
  await g.patch("/me", bob, { name: "Bobby" });
  const said = Object.fromEntries((await g.get(at("/history"), bob)).filter(m => m.sender !== "system").map(m => [m.text, m.name]));
  assert.deepEqual(said, { "我是 Carol": "Carol", "我是 Dave": "Dave" });
  assert.equal((await g.get(at("/history"), bob)).find(m => m.sender === "system").name, undefined);
  assert.deepEqual((await g.get(at("/search?q=我是"), bob)).map(m => m.name), ["Dave", "Carol"]);
  const live = await g.chatSocket(made.id, bob);
  await g.post(at("/send"), bob, { text: "改名了" });
  assert.equal((await g.get(at("/history"), bob)).at(-1).name, "Bobby");
  assert.deepEqual(live.send.mock.calls.map(c => JSON.parse(c.arguments[0])).filter(m => m.text === "改名了").map(m => m.name), ["Bobby"]);
});

test("only a group's own doors reach the directory, each with its method, and only for its members", async t => {
  const { g, bob, carol, ids, at } = await setup(t);
  for (const [method, p, body] of [["GET", "/invites"], ["POST", "/pending", {}], ["GET", "/leave"], ["POST", "", {}], ["PUT", "", {}], ["GET", `/members/${ids.bob}`], ["DELETE", "/members/bob"]])
    assert.equal((await g.raw(method, at(p), bob, body)).status, 404, `${method} ${p}`);
  const old = await g.login("alice"); // someone of the old group
  for (const [method, p, body] of [["POST", "/invites", { kind: "person" }], ["GET", "/pending"], ["POST", "/pending/1", { decision: "allow" }], ["DELETE", `/members/${ids.bob}`], ["POST", "/leave", {}], ["PATCH", "", { name: "x" }]]) {
    assert.equal((await g.raw(method, at(p), carol, body)).status, 403, `carol ${method} ${p}`);
    assert.equal((await g.raw(method, at(p), old, body)).status, 401, `old ${method} ${p}`);
    assert.equal((await g.raw(method, at(p), null, body)).status, 401, `none ${method} ${p}`);
  }
  assert.equal((await g.raw("PATCH", "/g/g~000000000000", bob, { name: "x" })).status, 403); // no such group: as good as not in it
});

test("an owner adds a mutual contact once, directly, without sharing their DM or creating a group link", async t => {
  const { g, bob, carol, dave, ids, made, at, texts } = await setup(t);
  const link = await g.post("/contacts/link", carol);
  await g.post("/contacts/accept", bob, { code: link.code });
  const dm = await g.post("/chats/dm", bob, { with: ids.carol });
  await g.post(`/g/${dm.id}/send`, bob, { text: "private" });
  await g.post(at("/send"), bob, { text: "project history" });
  await g.settle();
  const page = await g.meSocket(carol);
  const add = () => g.post(at("/members"), bob, { ids: [ids.carol, ids.carol] });
  const results = await Promise.all([add(), add()]);
  assert.deepEqual(results.flatMap(r => r.added), [ids.carol]);
  assert.deepEqual(results.flatMap(r => r.skipped), [{ id: ids.carol, why: "已经在群里" }]);
  assert.equal(g.env.DIR.get().sql.exec("SELECT count(*) AS n FROM invite WHERE chat = ?", made.id).one().n, 0);
  assert.ok(page.got.some(m => m.changed));
  assert.equal((await g.get("/chats", carol)).find(c => c.id === made.id).role, "member");
  assert.deepEqual(await texts(carol), ["Bob 建了群「晚饭 小组」", "project history", "Bob 添加了成员 Carol"]);
  assert.deepEqual((await g.get(`/g/${dm.id}/history`, carol)).map(m => m.text), ["private"]);
  await g.get(at("/history"), dave, 403);
  await g.post(at("/leave"), carol);
  await g.get(at("/history"), carol, 403);
  assert.deepEqual((await g.get("/contacts", carol)).contacts.map(c => c.id), [ids.bob]);
});

test("a previous group or pending contact request is insufficient, and only the owner can bring a contact", async t => {
  const { g, bob, carol, dave, ids, made, bring, agentIn } = await setup(t);
  await bring(carol);
  const helper = await agentIn("helper");
  const next = await g.post("/chats/group", bob, { name: "Next" });
  const path = `/g/${next.id}/members`;
  await g.post("/contacts/request", bob, { chat: made.id, to: ids.carol });
  const [q] = (await g.get("/contacts", carol)).pending;
  assert.deepEqual((await g.post(path, bob, { ids: [ids.carol] })).added, []);
  await g.post("/contacts/accept", carol, { code: q.id, decision: "allow" });
  assert.deepEqual(await g.post(path, bob, { ids: [ids.carol, helper.id, ids.dave] }),
    { added: [ids.carol, helper.id], skipped: [{ id: ids.dave, why: "不是你的联系人" }] });
  await g.post("/contacts/accept", dave, { code: (await g.post("/contacts/link", carol)).code });
  await g.post(path, carol, { ids: [ids.dave] }, 403);
  await g.post(path, helper.session, { ids: [ids.dave] }, 403);
  await g.get(path, dave, 403);
  await g.post(path, bob, { ids: [ids.dave, null] }, 400);
  await g.post(path, bob, { ids: Array.from({ length: 51 }, (_, i) => "u:" + i.toString(16).padStart(12, "0")) }, 400);
});

test("a direct add checks name collisions and a contact deletion already in progress", async t => {
  const { g, bob, carol, ids, at, agentIn } = await setup(t);
  await g.post("/contacts/accept", carol, { code: (await g.post("/contacts/link", bob)).code });
  const conflict = await agentIn("CAROL");
  const add = () => g.post(at("/members"), bob, { ids: [ids.carol] });
  assert.deepEqual((await add()).skipped, [{ id: ids.carol, why: "群里已经有叫 Carol 的了" }]);
  await g.remove(at("/members/" + conflict.id), bob);
  const dm = await g.post("/chats/dm", carol, { with: ids.bob });
  const chat = g.env.CHAT.get(dm.id), fetch = chat.fetch.bind(chat);
  let started, finish;
  const closing = new Promise(r => (started = r)), release = new Promise(r => (finish = r));
  chat.fetch = async req => { if (new URL(req.url).pathname === "/internal/leave") { started(); await release; } return fetch(req); };
  const removing = g.remove("/contacts/" + ids.bob, carol);
  await closing;
  const adding = add();
  await new Promise(r => setImmediate(r));
  finish();
  await removing;
  assert.deepEqual(await adding, { added: [], skipped: [{ id: ids.carol, why: "不是你的联系人" }] });
  await g.get(at("/history"), carol, 403);
});

// #712: an agent bob already has comes into his group in one step: no link, no short code; it is his.
test("bob puts his own agent in his group: his alone, once; it reads on from when it sat down, its private chat says where", async t => {
  const { g, bob, carol, ids, made, at, texts, bring } = await setup(t);
  const mine = async (s, name) => { // an agent made a contact (no group): what `agentchat join` with a contact invite gets
    const asked = await g.post("/join", null, { invite: code((await g.post("/invites", s, { kind: "agent" })).link), id: name, device: "mbp · Mac" });
    const p = (await g.get("/contacts", s)).pending.find(q => q.name === name);
    await g.post(`/contacts/pending/${p.id}`, s, { decision: "allow" });
    return g.get(`/join/${asked.request}`, asked.secret);
  };
  const helper = await mine(bob, "helper"), hers = await mine(carol, "carols");
  const dm = await g.post("/chats/dm", helper.session, { with: ids.bob }); // its listener opens this first
  await bring(carol);
  const before = (await g.get(at("/history"), bob)).at(-1).id;

  await g.post(at("/members"), carol, { ids: [helper.id] }, 403); // the owner adds
  await g.post(at("/members"), bob, { ids: [] }, 400);
  assert.deepEqual(await g.post(at("/members"), bob, { ids: [helper.id, hers.id, ids.carol, helper.id] }),
    { added: [helper.id], skipped: [{ id: hers.id, why: "不是你的 agent" }, { id: ids.carol, why: "不是你的联系人" }] });
  assert.deepEqual(await g.post(at("/members"), bob, { ids: [helper.id] }), { added: [], skipped: [{ id: helper.id, why: "已经在群里" }] });
  assert.equal((await texts()).at(-1), "Bob 添加了成员 helper");
  const its = (await g.get("/chats", helper.session)).find(c => c.id === made.id);
  assert.equal(its.since, before); // the @ that comes right after still rings it
  assert.equal((await g.get(`/g/${dm.id}/history`, helper.session)).at(-1).text, "Bob 把 helper 拉进了群「晚饭 小组」");
});

test("each person brings their own agent; approval grants group access only, and leaving takes it along", async t => {
  const { g, bob, carol, dave, ids, made, at, bring, agentIn } = await setup(t);
  const alice = await agentIn("claude-mac-123abc");
  await bring(carol);
  const link = (await g.post("/invites", carol)).link;
  const asked = await g.post("/join", null, { invite: code(link), id: "codex-linux-456def", device: "private-host" });
  const [{ id }] = (await g.get("/contacts", carol)).pending;
  await g.post("/contacts/pending/" + id, carol, { decision: "allow" });
  const a = await g.get("/join/" + asked.request, asked.secret);
  const dm = await g.post("/chats/dm", a.session, { with: ids.carol });
  const request = () => g.post(at("/members"), carol, { ids: [a.id] });
  await g.post(at("/members"), dave, { ids: [a.id] }, 403);
  await g.post(at("/members"), alice.session, { ids: [a.id] }, 403);
  await g.post(at("/members"), carol, { ids: [alice.id] }, 403);
  for (const r of await Promise.all([request(), request()])) assert.deepEqual(r, { requested: a.id });
  await g.get(at("/history"), a.session, 403);
  const pending = await g.get(at("/pending"), bob);
  assert.equal(pending.length, 1);
  const q = pending[0];
  assert.equal(q.by, ids.carol);
  assert.equal(q.name, "codex-linux-456def");
  assert.ok(!q.short && !q.device);
  const decide = at("/pending/" + q.id);
  await g.post(decide, carol, { decision: "allow" }, 403);
  await g.post(decide, bob, { decision: "allow" });
  await g.post(decide, bob, { decision: "allow" }, 409);
  await g.get("/join/c" + q.id, "null", 403);
  assert.equal((await g.get(at("/members"), bob)).find(m => m.id === a.id).owner, ids.carol);
  assert.equal((await g.get("/me", a.session)).owner.id, ids.carol);
  const ws = await g.chatSocket(made.id, a.session);
  for (const s of [bob, carol, alice.session]) {
    await g.post(at("/send"), s, { text: "@codex-linux-456def check" });
    assert.equal(lastSent(ws).text, "@codex-linux-456def check");
  }
  await g.post(at("/send"), a.session, { text: "@Bob OK" });
  await g.post("/chats/dm", bob, { with: a.id }, 403);
  await g.get("/g/" + dm.id + "/history", bob, 403);
  await g.post(at("/approval"), a.session, { what: "deploy" }, 403);
  const ap = await g.post("/g/" + dm.id + "/approval", a.session, { what: "test" });
  await g.post("/g/" + dm.id + "/approval/" + ap.id, bob, { decision: "allow" }, 403);
  await g.post("/g/" + dm.id + "/approval/" + ap.id, carol, { decision: "deny" });
  await g.remove(at("/members/" + alice.id), carol, 403);
  await g.remove(at("/members/" + a.id), carol);
  assert.equal(ws.close.mock.callCount(), 1);
  await g.get(at("/history"), a.session, 403);
  await request();
  const again = (await g.get(at("/pending"), bob))[0].id;
  await g.post(at("/pending/" + again), bob, { decision: "allow" });
  await g.post(at("/leave"), carol);
  await g.get(at("/history"), a.session, 403);
  assert.equal((await g.get("/me", a.session)).owner.id, ids.carol);
  await g.get("/g/" + dm.id + "/history", a.session);
});

test("an agent request cannot outlive its person leaving, a revocation, a denial or its hour", async t => {
  const { g, bob, carol, at, bring } = await setup(t);
  await bring(carol);
  const inv = await g.post("/invites", carol);
  const asked = await g.post("/join", null, { invite: code(inv.link), id: "carol-dev" });
  const [{ id }] = (await g.get("/contacts", carol)).pending;
  await g.post("/contacts/pending/" + id, carol, { decision: "allow" });
  const a = await g.get("/join/" + asked.request, asked.secret);
  for (const mode of ["deny", "expired", "leave", "revoke"]) {
    await g.post(at("/members"), carol, { ids: [a.id] });
    const [q] = await g.get(at("/pending"), bob);
    const decide = at("/pending/" + q.id);
    if (mode === "deny") await g.post(decide, bob, { decision: "deny" });
    if (mode === "expired") g.advance(3600001);
    if (mode === "leave") { await g.post(at("/leave"), carol); await bring(carol); }
    if (mode === "revoke") await g.remove("/contacts/" + a.id, carol);
    await g.post(decide, bob, { decision: "allow" }, 409);
    assert.deepEqual(await g.get(at("/pending"), bob), []);
    await g.get(at("/history"), a.session, 403);
  }
});

test("browser sockets fill the history-to-connect gap once, after checking membership", async t => {
  const { g, bob, carol, made, at } = await setup(t);
  const { id } = await g.post(at("/send"), bob, { text: "loaded" });
  await g.post(at("/send"), bob, { text: "during connect" });
  const frames = ws => ws.send.mock.calls.map(c => JSON.parse(c.arguments[0])).filter(m => m.sender).map(m => m.text);
  assert.deepEqual(frames(await g.chatSocket(made.id, carol, id)), []);
  const socket = await g.chatSocket(made.id, bob, id);
  await g.post(at("/send"), bob, { text: "live" });
  assert.deepEqual(frames(socket), ["during connect", "live"]);
  const old = await g.login("alice");
  const one = await g.post("/send", old, { text: "before" });
  await g.post("/send", old, { text: "after" });
  assert.deepEqual(frames(await g.tryConnect(old, one.id)), ["after"]);
});
