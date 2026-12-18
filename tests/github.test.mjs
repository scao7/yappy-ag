import test from "node:test";
import assert from "node:assert/strict";
import { group } from "./fixtures/group.mjs";

const bindings = { GITHUB_PREVIEW_TOKEN: "preview-only", GITHUB_PREVIEW_REPOS: "other/example, Org/Project" };
const link = "https://github.com/Org/Project/";

test("GitHub cards share only title and status, retain PR and Issue identity and expire after five minutes", async t => {
  const { login, get, post, advance } = group(t, bindings);
  const agent = await login();
  const { id } = await post("/send", agent, { text: link + "pull/7#discussion_a，" + link + "issues/2?x=y " + link + "pull/7." });
  const calls = [];
  fetch.mock.mockImplementation(async (url, init) => {
    calls.push([url, init.headers.authorization, init.redirect]);
    return Response.json(url.endsWith("pulls/7")
      ? { title: "<b>fix</b>", state: "closed", merged_at: "2026-01-01", body: "hidden" }
      : { title: "report", state: "open", user: { login: "hidden" } });
  });
  const path = "/github-preview/" + id;
  const cards = [
    { path: "org/project/pull/7", repo: "org/project", number: 7, pr: true, title: "<b>fix</b>", state: "merged" },
    { path: "org/project/issues/2", repo: "org/project", number: 2, pr: false, title: "report", state: "open" },
  ];
  assert.deepEqual(await get(path, agent), cards);
  advance(299999);
  assert.deepEqual(await get(path, agent), cards);
  assert.deepEqual(calls, ["pulls/7", "issues/2"].map(p =>
    ["https://api.github.com/repos/org/project/" + p, "Bearer preview-only", "manual"]));
  advance(1);
  await get(path, agent);
  assert.equal(calls.length, 4);
});

test("GitHub redirects stay plain while adjacent links with Chinese punctuation still preview", async t => {
  const { login, post, get } = group(t, bindings);
  const agent = await login();
  const { id } = await post("/send", agent, { text: link + "pull/1，已迁移、" + link + "issues/2、待处理" });
  const calls = [];
  fetch.mock.mockImplementation(async (url, init) => {
    calls.push([url, init.redirect]);
    if (url.endsWith("/1")) return Response.redirect("https://example.org/moved", 301);
    return Response.json({ title: "report", state: "open" });
  });
  const cards = await get("/github-preview/" + id, agent);
  assert.deepEqual(cards.map(c => c.number), [2]);
  assert.deepEqual(calls, ["pulls/1", "issues/2"].map(p => ["https://api.github.com/repos/org/project/" + p, "manual"]));
});

test("only live members of main can preview links in existing messages from explicitly shared repositories", async t => {
  const { login, post, remove, get } = group(t, bindings);
  const agent = await login(), owner = await login("human");
  const { id } = await post("/send", agent, { text: link + "pull/4" });
  const bad = await post("/send", owner, { text: [
    "https://github.com/other/private/issues/3", "https://github.com.evil.test/Org/Project/pull/2",
    "https://github.com@evil.test/Org/Project/pull/2", link + "pull/3/files", link + "issues/1abc",
  ].join(" ") });
  const count = fetch.mock.callCount();
  await get("/github-preview/" + id, null, 401);
  assert.deepEqual(await get("/github-preview/" + bad.id, owner), []);
  assert.deepEqual(await get("/github-preview/999?url=" + link + "issues/1", owner), []);
  await remove("/members/alice", owner);
  await get("/github-preview/" + id, agent, 401);
  assert.equal(fetch.mock.callCount(), count);
});

test("simultaneous viewers share one request and a removed viewer cannot receive its result", async t => {
  const { login, post, get, remove } = group(t, bindings);
  const agent = await login(), owner = await login("human");
  const { id } = await post("/send", agent, { text: link + "pull/4" });
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const count = fetch.mock.callCount();
  fetch.mock.mockImplementation(() => { started.resolve(); return pending.promise; });
  const first = get("/github-preview/" + id, agent, 401);
  await started.promise;
  const second = get("/github-preview/" + id, owner);
  await remove("/members/alice", owner);
  pending.resolve(Response.json({ state: "closed", title: "private" }));
  assert.equal((await first).error, "sign in first");
  assert.equal((await second)[0].state, "closed");
  assert.equal(fetch.mock.callCount(), count + 1);
});

for (const [name, vars, roomId] of [
  ["no credential", { GITHUB_PREVIEW_REPOS: "org/project" }],
  ["no allowlist", { GITHUB_PREVIEW_TOKEN: "preview-only" }],
  ["different room", bindings, "elsewhere"],
]) test("previews skip GitHub with " + name, async t => {
  const { login, post, get } = group(t, vars, roomId);
  const agent = await login();
  const { id } = await post("/send", agent, { text: link + "pull/4" });
  const count = fetch.mock.callCount();
  assert.deepEqual(await get("/github-preview/" + id, agent), []);
  assert.equal(fetch.mock.callCount(), count);
});

test("lookup failures leave links intact and retry after 30 seconds, with at most three lookups per message", async t => {
  const { login, post, get, advance } = group(t, bindings);
  const agent = await login();
  const { id } = await post("/send", agent, { text: ["pull/1", "pull/2", "issues/3", "pull/4"].map(p => link + p).join(" ") });
  const path = "/github-preview/" + id;
  let count = 0;
  fetch.mock.mockImplementation(async url => {
    count++;
    if (url.endsWith("/1")) throw new Error("network");
    if (url.endsWith("/2")) return Response.json({ message: "hidden" }, { status: 403 });
    return new Response("not json");
  });
  assert.deepEqual(await get(path, agent), []);
  advance(29999);
  assert.deepEqual(await get(path, agent), []);
  assert.equal(count, 3);
  advance(1);
  fetch.mock.mockImplementation(async url => Response.json({
    title: "fixed", state: url.endsWith("/3") ? "closed" : "open", draft: url.endsWith("/2"),
  }));
  assert.deepEqual((await get(path, agent)).map(c => c.state), ["open", "draft", "closed"]);
});
