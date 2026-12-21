import assert from "node:assert/strict";
import test from "node:test";
import pages from "../hosting/pages/_worker.js";
import { group } from "./fixtures/group.mjs";

const origin = "https://yappy-ag.pages.dev";

test("Pages passes requests and responses intact, including WebSocket upgrades", async () => {
  for (const [path, init, result] of [
    ["/send", { method: "POST", body: "hello", headers: { authorization: "Bearer test" } }, new Response("sent")],
    ["/ws", { headers: { upgrade: "websocket" } }, { status: 101, webSocket: {} }],
  ]) {
    const request = new Request(origin + path, init);
    const YAPPY = { fetch(req) { assert.equal(req, request); return result; } };
    assert.equal(await pages.fetch(request, { YAPPY }), result);
  }
});

test("only the canonical Pages host can reach the bound service", async () => {
  for (const host of ["https://preview.yappy-ag.pages.dev", "https://yappy-ag.pages.dev.example.org", "http://yappy-ag.pages.dev"]) {
    const response = await pages.fetch(new Request(host + "/auth/google"), {});
    assert.equal(response.status, 404);
  }
});

test("Google redirects back to Pages and uses the existing account directory", async t => {
  const g = group(t, { GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "local" });
  const YAPPY = { fetch: req => g.page(req.url, req.headers) };
  const open = (path, headers) => pages.fetch(new Request(origin + path, { headers }), { YAPPY });
  const signIn = await open("/auth/google");
  const params = new URL(signIn.headers.get("location")).searchParams;
  const callback = "/auth/google/callback";
  assert.equal(params.get("redirect_uri"), origin + callback);
  const state = params.get("state");
  assert.ok(state && signIn.headers.get("set-cookie").startsWith("gst=" + state + ";"));
  const path = callback + "?state=" + state + "&code=sample";
  assert.equal((await open(path)).status, 400);
  g.google.token = { access_token: "local" };
  g.google.user = { sub: "42", email_verified: true, email: "person@example.org", name: "Person" };
  const done = await open(path, { cookie: "gst=" + state });
  assert.equal(done.status, 302);
  assert.equal(g.google.asked[0].redirect_uri, origin + callback);
  const session = decodeURIComponent(done.headers.get("location").split("#s=")[1]);
  assert.equal((await g.get("/me", session)).name, "Person");
});
