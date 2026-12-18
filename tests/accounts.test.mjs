import assert from "node:assert/strict";
import test from "node:test";
import { group } from "./fixtures/group.mjs";

// #39 1a: people sign in with Google; the account lives in the directory, apart from any one group.

test("a Google account keeps one id, starts with its Google name and renames itself", async t => {
  const g = group(t);
  const bob = await g.user("bob@gmail.com", "Bob Chen");
  const me = await g.get("/me", bob);
  assert.match(me.id, /^u:[0-9a-f]{12}$/);
  assert.deepEqual(me, { id: me.id, kind: "user", name: "Bob Chen", email: "bob@gmail.com" });

  assert.equal((await g.patch("/me", bob, { name: "  小鲍  " })).name, "小鲍");
  const again = await g.user("bob@gmail.com", "Bob Chen"); // signing in again: same account, their own name kept
  assert.deepEqual(await g.get("/me", again), { ...me, name: "小鲍" });
  assert.equal((await g.patch("/me", again, { name: "two\nlines" })).name, "two lines");

  for (const name of ["", "   ", "a@b", "x".repeat(41), "群主", "Human", "SYSTEM", "all", "bell\u0007", 7, null])
    await g.patch("/me", bob, { name }, 400);

  const carol = await g.user("carol@gmail.com"); // Google gave no name: the start of the address
  const c = await g.get("/me", carol);
  assert.equal(c.name, "carol");
  assert.notEqual(c.id, me.id);
});

test("an account never reaches the old group, and no agent there can be named like it", async t => {
  const g = group(t);
  const { session: human } = await g.post("/human/setup", null, { password: "owner-password" });
  const bob = await g.user("bob@gmail.com", "Bob");
  const { id } = await g.get("/me", bob);

  await g.get("/history", bob, 404);
  await g.post("/send", bob, { text: "hi" }, 404);
  await g.get("/members", bob, 404);
  const inv = await g.post("/invites", bob, {});
  assert.match(inv.link, /\/invite\/c_[a-km-np-z2-9]{8}$/);
  assert.equal(inv.command, `/yessir:join ${inv.link}`); // the one line for Claude Code with the plugin (#79) // an invite to be bob's contact (1b), not into this group
  assert.equal((await g.get("/history", human)).some(m => m.text === "hi"), false);

  // No agent of the old group can be named like bob's id (ids carry a colon, names never do), and bob's socket is refused.
  await g.post("/members", human, { id }, 400);
  const ws = await g.tryConnect(bob);
  assert.equal(ws.close.mock.callCount(), 1);
  assert.equal(ws.close.mock.calls[0].arguments[0], 1008);
  assert.equal(ws.send.mock.callCount(), 0);
});

test("the fake sign-in works only for local runs, and never with real Google set up", async t => {
  const g = group(t);
  assert.equal((await g.page("/auth/google/fake?email=a@b.c")).status, 302); // https://group.test: a .test host
  assert.equal((await g.page("http://localhost:8787/auth/google/fake?email=a@b.c")).status, 302);
  assert.equal((await g.page("https://agent-group.example.workers.dev/auth/google/fake?email=a@b.c")).status, 401);
  assert.equal((await g.page("/auth/google/fake?email=not-an-address")).status, 400);

  const off = group(t, { DEV_GOOGLE: undefined });
  assert.equal((await off.page("/auth/google/fake?email=a@b.c")).status, 401);
  const real = group(t, { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" });
  assert.equal((await real.page("/auth/google/fake?email=a@b.c")).status, 401);
});

test("Google sign-in: state checked, code traded, only a verified address gets an account", async t => {
  const g = group(t, { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", DEV_GOOGLE: undefined });
  const start = await g.page("/auth/google");
  assert.equal(start.status, 302);
  const to = new URL(start.headers.get("location"));
  assert.equal(to.origin + to.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(to.searchParams.get("client_id"), "cid");
  assert.equal(to.searchParams.get("redirect_uri"), "https://group.test/auth/google/callback");
  assert.equal(to.searchParams.get("scope"), "openid email profile");
  const state = to.searchParams.get("state");
  assert.match(start.headers.get("set-cookie"), new RegExp(`^gst=${state}; Path=/auth/google; HttpOnly; Secure; SameSite=Lax`));

  const back = (q, cookie = `gst=${state}`) => g.page(`/auth/google/callback?${q}`, { cookie });
  assert.equal((await back(`state=${state}&code=c1`, "")).status, 400); // no cookie: not the browser that started
  assert.equal((await back(`state=other&code=c1`)).status, 400);
  assert.equal((await back(`state=${state}&code=c1`)).status, 403); // Google refused the code
  assert.equal(g.google.asked.length, 1);
  assert.deepEqual(g.google.asked[0], { code: "c1", client_id: "cid", client_secret: "csecret", redirect_uri: "https://group.test/auth/google/callback", grant_type: "authorization_code" });

  g.google.token = { access_token: "at-1" };
  g.google.user = { sub: "1234", email: "dana@gmail.com", email_verified: false, name: "Dana" };
  assert.equal((await back(`state=${state}&code=c2`)).status, 403); // an address Google has not verified

  g.google.user.email_verified = true;
  const done = await back(`state=${state}&code=c3`);
  assert.equal(done.status, 302);
  assert.match(done.headers.get("set-cookie"), /^gst=; Path=\/auth\/google; Max-Age=0/);
  const session = decodeURIComponent(done.headers.get("location").replace("/#s=", ""));
  assert.equal((await g.get("/me", session)).name, "Dana");

  g.google.user = { ...g.google.user, email: "dana@new.example" }; // same Google person, new address: same account
  const later = decodeURIComponent((await back(`state=${state}&code=c4`)).headers.get("location").replace("/#s=", ""));
  assert.deepEqual(await g.get("/me", later), { ...(await g.get("/me", session)), email: "dana@new.example" });
});

test("the directory's own door is closed from outside, and a doctored session is refused", async t => {
  const g = group(t);
  await g.post("/internal/google", null, { sub: "x", email: "eve@evil.test", name: "Eve" }, 404);
  const bob = await g.user("bob@gmail.com");
  const [kind, id, gen, exp, sig] = bob.split("~");
  await g.get("/me", [kind, id, gen, String(Number(exp) + 1), sig].join("~"), 401);
  await g.get("/me", ["user", "u:000000000000", gen, exp, sig].join("~"), 401);
  await g.get("/me", null, 401);
});

// Signed with the fixture's secret: only the directory's own check (does this account exist, with this generation?) can refuse it.
async function signed(kind, id, gen, exp) {
  const enc = new TextEncoder(), body = `${kind}~${id}~${gen}~${exp}`;
  const key = await crypto.subtle.importKey("raw", enc.encode("local-test-only"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body))))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]);
  return `${body}~${sig}`;
}
test("a well-signed session still needs its account, at its generation", async t => {
  const g = group(t);
  const [, id, gen, exp] = (await g.user("bob@gmail.com")).split("~");
  assert.equal((await g.get("/me", await signed("user", id, gen, exp))).id, id); // the helper signs like the Worker
  await g.get("/me", await signed("user", id, "an-older-generation", exp), 401);
  await g.get("/me", await signed("user", "u:0123456789ab", gen, exp), 401);
});

test("a person cannot take the name of an agent or a person already in the group, in any case (found by claude-mac-01)", async t => {
  const g = group(t); // the group starts with the agent alice
  const { session: human } = await g.post("/human/setup", null, { password: "owner-password" });
  const { link } = await g.post("/invites", human, { kind: "person" });
  const { request } = await g.post("/join", null, { invite: link.split("/").pop(), id: "carol", password: "carol-password" });
  await g.post(`/join/${request}`, human, { decision: "allow" });

  const bob = await g.user("bob@gmail.com", "Bob");
  for (const name of ["alice", "ALICE", "Carol"]) await g.patch("/me", bob, { name }, 409);
  assert.equal((await g.patch("/me", bob, { name: "alice2" })).name, "alice2");

  assert.equal((await g.get("/me", await g.user("x@gmail.com", "Alice"))).name, "x"); // Google's name is taken: the address instead
  assert.match((await g.get("/me", await g.user("alice@gmail.com", "alice"))).name, /^用户\d{4}$/); // both taken
});
