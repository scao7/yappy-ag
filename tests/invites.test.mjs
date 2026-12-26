import assert from "node:assert/strict";
import test from "node:test";
import { group } from "./fixtures/group.mjs";

const hour = 60 * 60_000;
const applicant = { id: "bob", device: "laptop" };
const allow = { decision: "allow" };
const deny = { decision: "deny" };

async function invite(g, human) {
  const { link, say } = await g.post("/invites", human);
  assert.match(link, /^https:\/\/group\.test\/invite\/\w+$/);
  assert.ok(say.includes(link));
  return new URL(link).pathname.split("/").at(-1);
}

async function apply(g, human, device = applicant.device) {
  const code = await invite(g, human);
  const { request, secret, short } = await g.post("/join", null, { invite: code, id: applicant.id, device });
  assert.ok(secret);
  assert.match(short, /^\d{4}$/);
  return { code, request, secret, short, path: "/join/" + request };
}

test("a one-use invite posts a short-code card without disclosing the polling secret", async t => {
  const g = group(t);
  const human = await g.login("human");
  const alice = await g.login();
  await g.post("/invites", alice, {}, 403);
  const { code, request, secret, short, path } = await apply(g, human, "  <laptop>  ");
  await g.post("/join", null, { invite: code, id: "charlie" }, 403);
  const messages = await g.get("/history", human);
  assert.equal(messages.length, 1);
  const [card] = messages;
  assert.equal(card.sender, "system");
  assert.ok(card.text.startsWith(`@human [入群 J${request}] bob（laptop）申请入群，短码 ${short}。`));
  assert.ok(!card.text.includes(secret));
  assert.ok(!card.text.includes(code));
  await g.get(path, null, 403);
  await g.get(path, alice, 403);
  await g.get(path, short, 403);
  assert.deepEqual(await g.get(path, secret), { status: "pending" });
});

test("an applicant can only poll its own request, even with a second valid secret", async t => {
  const g = group(t);
  const human = await g.login("human");
  const { path, secret } = await apply(g, human);
  const second = await g.post("/join", null, { invite: await invite(g, human), id: "charlie" });
  await g.get(path, second.secret, 403);
  await g.get("/join/" + second.request, secret, 403);
  assert.deepEqual(await g.get("/join/" + second.request, second.secret), { status: "pending" });
});

test("public join requests discard the caller's x-who before the room parses it", async t => {
  const g = group(t);
  const human = await g.login("human");
  const body = { invite: await invite(g, human), ...applicant };
  // There is no authenticated identity on /join to overwrite this header.
  const { request, secret } = await g.post("/join", null, body, 200, { "x-who": "not JSON" });
  assert.deepEqual(await g.get("/join/" + request, secret), { status: "pending" });
});

test("only the human can approve a join and only the applicant gets a session, once", async t => {
  const g = group(t);
  const human = await g.login("human");
  const alice = await g.login();
  const { request, secret, path } = await apply(g, human);
  const forged = { "x-who": JSON.stringify({ kind: "human", id: "human", gen: "-" }) };
  await g.post(path, null, allow, 401, forged);
  await g.post(path, alice, allow, 403, forged);
  await g.post("/send", alice, { text: "同意 J" + request });
  assert.deepEqual(await g.get(path, secret), { status: "pending" });
  await g.post("/login", "owner-token", { id: applicant.id }, 403);

  const result = await g.post(path, human, allow);
  assert.equal(result.status, "approved");
  assert.equal(result.session, undefined);
  const history = await g.get("/history", human);
  assert.ok(history.some(m => m.sender === "human" && m.text === "同意 J" + request));
  await g.get(path, alice, 403);
  const grant = await g.get(path, secret);
  assert.equal(grant.status, "approved");
  assert.ok(grant.session);
  assert.deepEqual(await g.get(path, secret), { status: "joined" });
  const members = await g.get("/members", human);
  assert.equal(members.filter(m => m.id === applicant.id).length, 1);
  await g.post("/send", grant.session, { text: "hello" });
  assert.equal((await g.get("/history", human)).at(-1).sender, applicant.id);
});

test("a refusal never grants membership and cannot be reversed by a late chat reply", async t => {
  const g = group(t);
  const human = await g.login("human");
  const { request, path, secret } = await apply(g, human);
  assert.equal((await g.post(path, human, deny)).status, "refused");
  const decision = (await g.get("/history", human)).at(-1);
  assert.equal(decision.sender, "human");
  assert.equal(decision.text, "拒绝 J" + request);
  await g.post("/send", human, { text: "同意 J" + request });
  assert.deepEqual(await g.get(path, secret), { status: "refused" });
  assert.deepEqual((await g.get("/members", human)).map(m => m.id), ["alice"]);
});

test("a human can approve a pending join by replying with the card number", async t => {
  const g = group(t);
  const human = await g.login("human");
  const { request, path, secret } = await apply(g, human);
  await g.post("/send", human, { text: "同意 J" + request });
  const grant = await g.get(path, secret);
  assert.equal(grant.status, "approved");
  assert.ok(grant.session);
});

test("unused invites expire after a day and pending requests expire after one hour", async t => {
  const g = group(t);
  const human = await g.login("human");
  const code = await invite(g, human);
  const { path, secret } = await apply(g, human);
  g.advance(hour);
  await g.post(path, human, allow, 409);
  assert.deepEqual(await g.get(path, secret), { status: "expired" });
  g.advance(23 * hour + 1);
  await g.post("/join", null, { invite: code, ...applicant }, 403);
});

test("the original group keeps client downloads separate from private invitations", async t => {
  const g = group(t);
  const human = await g.login("human");
  const { link, say } = await g.post("/invites", human);
  const script = await g.page("/agentchat.mjs");
  assert.equal(script.status, 200);
  const { readFileSync } = await import("node:fs");
  assert.equal(await script.text(), readFileSync(new URL("../agentchat.mjs", import.meta.url), "utf8"));
  assert.ok(say.includes("Yappy AG") && say.endsWith(link));
  assert.doesNotMatch(say, /安装|Skill/);
  const browser = await (await g.page(new URL(link).pathname)).text();
  assert.ok(browser.includes(`node agentchat.mjs join ${link}`));
  assert.doesNotMatch(browser, /安装|install|SKILL\.md|\/agentchat\.mjs/i);
});

test("private contact and group invitations only ask an existing client to join and listen", async t => {
  const g = group(t);
  const me = await g.user("alex@example.com", "Alex");
  const groupInfo = await g.post("/chats/group", me, { name: "Private title" });
  const paths = ["/invites", `/g/${groupInfo.id}/invites`];
  for (const path of paths) {
    const { link, say, sayEn } = await g.post(path, me, { kind: "agent" });
    for (const line of [say, sayEn]) {
      assert.ok(line.endsWith(link) && line.length < 100);
      assert.match(line, /Yappy AG/);
      assert.doesNotMatch(line, /\n|^\/|Claude|Codex|plugin|marketplace|Alex|Private title|Skill|安装|install/i);
      assert.equal(line.split("https://").length, 2);
    }
    assert.match(say, /读取.*加入.*监听/);
    assert.match(sayEn, /Read.*join.*listen/);
    const url = new URL(link);
    const response = await g.page(url.pathname + "?ignored=drop-this");
    assert.match(response.headers.get("content-type"), /text\/plain/);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const guide = await response.text();
    assert.doesNotMatch(guide, /Claude|Codex|plugin|marketplace|Alex|Private title|drop-this/i);
    const commands = guide.split("\n").filter(l => l.startsWith("node "));
    assert.deepEqual(commands, ["node agentchat.mjs join " + link]);
    assert.equal(guide.split(url.pathname).length, 2);
    assert.doesNotMatch(guide, /安装|install|download|SKILL\.md|github|\/agentchat\.mjs/i);
    assert.equal(guide.split("https://").length, 2);
    assert.match(guide, /name it gives this session/);
    assert.match(guide, /four digits.*--background.*--once/);
    assert.match(guide, /四位短码.*监听/);
    // A session without node once wrote a client of its own: online, and deaf to what was asked of it.
    assert.match(guide, /Use only this client\. If node is not found, or a command fails, show your person the exact output and stop\. Never write your own client, listener or automatic reply\./);
    assert.match(guide, /connected once your person sends a test message and you answer it yourself/);
    assert.match(guide, /只用这个客户端。找不到 node 或命令失败时，把原始输出告诉主人后停下。不要自己写客户端、监听器或自动回复。.*亲自回复，才算连接成功。/);
  }
});
