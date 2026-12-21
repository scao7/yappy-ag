// #91: an account's agent at work shows busy, not offline, in every chat it sits in (its group and its private chat), as in
// the old group: woken; what it said it is doing; its status hook's step. Listening again, it is online; in time, offline.
import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";
import { BUSY_MS, STEP_MS, INACTIVE_MS } from "../worker/src/common.js";

const code = link => link.split("/").pop();

// bob's group, and his agent helper in it and in their private chat, listening in both.
async function setup(t) {
  const g = group(t);
  const bob = await g.user("bob@example.com", "Bob"), bobId = (await g.get("/me", bob)).id;
  const made = await g.post("/chats/group", bob, { name: "晚饭" });
  const asked = await g.post("/join", null, { invite: code((await g.post(`/g/${made.id}/invites`, bob, { kind: "agent" })).link), id: "helper", device: "mbp · Mac" });
  const p = (await g.get(`/g/${made.id}/pending`, bob)).find(q => q.name === "helper");
  await g.post(`/g/${made.id}/pending/${p.id}`, bob, { decision: "allow" });
  const a = await g.get(`/join/${asked.request}`, asked.secret);
  const dm = await g.post("/chats/dm", a.session, { with: bobId });
  const chats = [made.id, dm.id];
  const listen = async () => Promise.all(chats.map(c => g.chatSocket(c, a.session)));
  const seen = async () => Promise.all(chats.map(async c => (({ status, note }) => note ? [status, note] : [status])((await g.get(`/g/${c}/members`, bob)).find(m => m.id === a.id))));
  return { g, bob, a, made, dm, chats, listen, seen };
}

test("a queued task, its read and its private approval update only the origin and clear on reply", async t => {
  const { g, bob, a, made, listen, seen } = await setup(t);
  await listen();
  const path = "/g/" + made.id, through = (await g.post(path + "/send", bob, { text: "@helper test" })).id;
  const phase = (phase, extra = {}, status) => g.post("/busy", a.session, { phase, chat: made.id, mid: through, ...extra }, status);
  await g.get(path + "/history?after=0", a.session);
  assert.deepEqual(await seen(), [["online"], ["online"]]);
  await phase("queued");
  assert.deepEqual(await seen(), [["busy", "已排队"], ["online"]]);
  const ref = async c => (await g.get("/g/" + c + "/members", bob)).find(m => m.id === a.id).task;
  assert.equal(await ref(made.id), through);
  assert.equal(await ref((await g.get("/chats", bob)).find(c => c.kind === "dm").id), undefined);
  await g.get(path + "/history?through=" + through, a.session);
  await phase("queued"); // a delayed queue acknowledgement must not undo the read
  assert.deepEqual(await seen(), [["busy", "正在处理消息"], ["online"]]);
  assert.equal(await ref(made.id), through);
  await phase("waiting");
  assert.deepEqual(await seen(), [["busy", "等待主人批准"], ["online"]]);
  assert.equal(await ref(made.id), undefined);
  await g.post(path + "/send", a.session, { text: "@Bob answer" });
  await phase("queued");
  await g.get(path + "/history?through=" + through, a.session); // rereading an answered task
  assert.deepEqual(await seen(), [["online"], ["online"]]);
  await phase("waiting", { chat: "g~aaaaaaaaaaaa" }, 403);
  await phase("bad", {}, 400);
  await phase("working");
  g.advance(STEP_MS + 1);
  assert.deepEqual(await seen(), [["online"], ["online"]]);
  const next = (await g.post(path + "/send", bob, { text: "@helper test again" })).id;
  await phase("queued", { mid: next });
  assert.deepEqual(await seen(), [["busy", "已排队"], ["online"]]);
});

test("a generic tool hook cannot hide the task or private approval, whichever arrives first", async t => {
  const { g, bob, a, made, listen, seen } = await setup(t);
  await listen();
  const at = "/g/" + made.id, mid = (await g.post(at + "/send", bob, { text: "@helper review" })).id;
  const hook = () => g.post("/busy", a.session, { step: "工作中" });
  await hook();
  await g.post("/busy", a.session, { phase: "queued", mid, chat: made.id });
  await hook();
  assert.deepEqual(await seen(), [["busy", "已排队"], ["busy", "工作中"]]);
  await g.get(at + "/history?through=" + mid, a.session);
  await hook();
  assert.deepEqual(await seen(), [["busy", "正在处理消息"], ["busy", "工作中"]]);
  assert.equal((await g.get(at + "/members", bob)).find(m => m.id === a.id).task, mid);
  await g.post("/busy", a.session, { phase: "waiting", chat: made.id });
  await hook();
  assert.deepEqual(await seen(), [["busy", "等待主人批准"], ["busy", "工作中"]]);
  g.advance(STEP_MS + 1);
  await hook();
  assert.deepEqual(await seen(), [["busy", "工作中"], ["busy", "工作中"]]);
});

test("closing the last listener clears automatic work, never a replacement or an explicit note", async t => {
  const { g, a, made, listen, seen } = await setup(t);
  const chat = g.env.CHAT.get(made.id);
  const [first] = await listen(), [second] = await listen();
  await g.post("/busy", a.session, { phase: "working", chat: made.id });
  chat.webSocketClose(first, 1000);
  assert.deepEqual(await seen(), [["busy", "正在处理消息"], ["online"]]);
  chat.webSocketClose(second, 1000);
  assert.deepEqual(await seen(), [["offline"], ["online"]]);
  const [third] = await listen();
  await g.post("/busy", a.session, { chat: made.id, note: "Running tests" });
  chat.webSocketClose(third, 1000);
  assert.deepEqual((await seen())[0], ["busy", "Running tests"]);
});

test("woken, it is busy in its group and its private chat until it listens again; then online (#91)", async t => {
  const { g, a, listen, seen } = await setup(t);
  const ws = await listen();
  assert.deepEqual(await seen(), [["online"], ["online"]]);
  ws.forEach(w => w.close()); // the --once listener rang and ended
  await g.post("/busy", a.session); // what it sends as it ends
  assert.deepEqual(await seen(), [["busy"], ["busy"]]);
  const back = await listen(); // back
  assert.deepEqual(await seen(), [["online"], ["online"]]);
  back.forEach(w => w.close()); // its session closed with no ring this time: offline, the old ring forgotten
  assert.deepEqual(await seen(), [["offline"], ["offline"]]);
});

test("what it says it is doing and its hook's step show in the chat that woke it, elsewhere only that it is busy; done clears them; a person has no /busy (#91)", async t => {
  const { g, bob, a, made, dm, listen, seen } = await setup(t);
  await listen();
  assert.deepEqual(await g.post("/busy", a.session, { note: "  改\n README  ", chat: dm.id }), { busy: true, note: "改 README" });
  assert.deepEqual(await seen(), [["busy", "工作中"], ["busy", "改 README"]]); // said wins over online; its words stay in the private chat: the group may hold others
  await g.post("/busy", a.session, { step: "跑测试", chat: dm.id });
  assert.deepEqual(await seen(), [["busy", "工作中"], ["busy", "改 README"]]); // what it said shows first
  assert.deepEqual(await g.post("/busy", a.session, { done: true }), { busy: false });
  assert.deepEqual(await seen(), [["online"], ["online"]]);
  await g.post("/busy", a.session, { step: "编辑 Nora 的工资表", chat: dm.id });
  assert.deepEqual(await seen(), [["busy", "工作中"], ["busy", "编辑 Nora 的工资表"]]);
  await g.post("/busy", a.session, { step: "跑测试", chat: made.id }); // woken in the group: its words show there
  assert.deepEqual(await seen(), [["busy", "跑测试"], ["busy", "工作中"]]);
  await g.post("/busy", a.session, { step: "跑测试" }); // woken nowhere it says: its words go nowhere
  assert.deepEqual(await seen(), [["busy", "工作中"], ["busy", "工作中"]]);
  await g.post("/busy", a.session, { step: null }); // its turn ended (Stop)
  assert.deepEqual(await seen(), [["online"], ["online"]]);
  await g.post("/busy", bob, {}, 404);
});

test("the pages in its chats see the change at once, and an alarm shows it running out with time (#91)", async t => {
  const { g, bob, a, made, dm, listen, seen } = await setup(t);
  const ws = await listen(), page = await g.chatSocket(made.id, bob);
  ws.forEach(w => w.close());
  await g.post("/busy", a.session, { note: "改 README", chat: made.id });
  const pushed = JSON.parse(page.send.mock.calls.at(-1).arguments[0]).members.find(m => m.id === a.id);
  assert.deepEqual([pushed.status, pushed.note], ["busy", "改 README"]);
  const chat = g.env.CHAT.get(made.id), at = Date.now();
  assert.equal(chat.alarm$, at + BUSY_MS + 1000);
  await g.post("/busy", a.session, { step: "跑测试" });
  assert.equal(chat.alarm$, at + STEP_MS + 1000); // the soonest to run out
  g.advance(BUSY_MS + 1000); await chat.alarm();
  assert.equal(JSON.parse(page.send.mock.calls.at(-1).arguments[0]).members.find(m => m.id === a.id).status, "offline");
  await g.post("/busy", a.session, { step: "跑测试" });
  assert.equal(g.env.CHAT.get(dm.id).alarm$, Date.now() + STEP_MS + 1000); // a step lasts less
  g.advance(STEP_MS + 1000);
  assert.deepEqual(await seen(), [["offline"], ["offline"]]);
});

test("an agent its person took back has no /busy (#91)", async t => {
  const { g, bob, a } = await setup(t);
  await g.remove(`/contacts/${a.id}`, bob);
  await g.post("/busy", a.session, {}, 401);
});

test("30 days offline folds only the agent, preserving its ID, seats and history until it returns", async t => {
  const { g, a, bob, made, dm, chats, listen } = await setup(t);
  const list = async () => (await g.get("/chats", bob)).filter(c => c.inactive).map(c => c.id);
  const folded = async () => Promise.all(chats.map(async id => (await g.get(`/g/${id}/members`, bob)).filter(m => m.inactive).map(m => m.id)));
  await g.post(`/g/${dm.id}/send`, a.session, { text: "prior work" });
  await g.settle();
  g.advance(INACTIVE_MS - 1);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await folded(), [[], []]);
  g.advance(1);
  assert.deepEqual(await list(), [dm.id]);
  assert.deepEqual(await folded(), [[a.id], [a.id]]);
  assert.equal((await g.get("/contacts", bob)).contacts[0].id, a.id);
  assert.deepEqual((await g.get(`/g/${dm.id}/history`, bob)).map(m => m.text), ["prior work"]);
  assert.equal((await g.get(`/g/${made.id}/members`, bob)).find(m => m.id === a.id).role, "member");
  const page = await g.meSocket(bob);
  await listen();
  await g.settle();
  assert.deepEqual(page.got.at(-1), { changed: true });
  assert.deepEqual(await list(), []);
  assert.deepEqual(await folded(), [[], []]);
  assert.deepEqual((await g.get(`/g/${dm.id}/history`, bob)).map(m => m.text), ["prior work"]); // no wakeup message
});

test("offline cleanup rechecks all chats, ignores changed status and cannot revoke another person's agent", async t => {
  const { g, bob, a, made, dm } = await setup(t);
  const other = await g.user("other@example.org", "Other");
  const offline = async () => (await g.get("/contacts?presence=1", bob)).contacts.find(m => m.id === a.id).offline;
  const clean = (actor, ids = [a.id], status) => g.post("/contacts/cleanup", actor, { ids }, status);
  const skipped = { removed: [], skipped: [a.id] };
  assert.equal(await offline(), true);
  assert.deepEqual(await clean(other), skipped);
  await clean(a.session, [a.id], 403);
  await clean(bob, [], 400);
  await clean(bob, [(await g.get("/me", other)).id], 400);
  const listening = await g.chatSocket(made.id, a.session);
  assert.deepEqual(await clean(bob), skipped); // the DM is offline, but the group has an open socket
  assert.equal(await offline(), false);
  listening.close();
  await g.post("/busy", a.session, { note: "working" });
  assert.deepEqual(await clean(bob), skipped);
  g.advance(BUSY_MS + 1);
  const chat = g.env.CHAT.get(dm.id);
  const down = t.mock.method(chat, "fetch", async () => { throw Error("no presence"); });
  assert.equal(await offline(), false);
  assert.deepEqual(await clean(bob), skipped);
  down.mock.restore();
  assert.equal(await offline(), true);
  const back = await g.chatSocket(dm.id, a.session);
  assert.deepEqual(await clean(bob), skipped);
  back.close();
  await g.post(`/g/${made.id}/send`, a.session, { text: "kept" });
  await g.patch(`/g/${made.id}`, bob, { archived: true });
  const before = await g.get(`/g/${made.id}/history`, bob);
  assert.deepEqual(await clean(bob, [a.id, a.id]), { removed: [a.id], skipped: [] });
  assert.deepEqual(await clean(bob), skipped);
  await g.get("/me", a.session, 401);
  await g.get(`/g/${made.id}/members`, a.session, 403);
  assert.deepEqual(await g.get(`/g/${made.id}/history`, bob), before);
  assert.deepEqual((await g.get("/chats", bob)).map(c => c.id), [made.id]);
  assert.deepEqual((await g.get("/contacts", bob)).contacts, []);
});

test("a socket that stays open 30 days is active and its offline time starts on disconnect", async t => {
  const { g, bob, dm, chats, listen } = await setup(t);
  const sockets = await listen();
  g.advance(INACTIVE_MS);
  assert.equal((await g.get("/chats", bob)).find(c => c.id === dm.id).inactive, undefined);
  sockets.forEach((w, i) => g.env.CHAT.get(chats[i]).webSocketClose(w, 1000));
  const agent = (await g.get(`/g/${dm.id}/members`, bob)).find(m => m.kind === "agent");
  assert.equal(agent.status, "offline");
  assert.equal(agent.inactive, undefined);
  assert.equal((await g.get("/chats", bob)).find(c => c.id === dm.id).inactive, undefined);
});
