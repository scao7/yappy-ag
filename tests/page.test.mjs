// The page and agentchat decide alike whom a message is for: the page offers its choice boxes to whoever agentchat would ring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { group } from "./fixtures/group.mjs";

const take = (file, name, args) => { // the one line that defines it, run on its own
  const line = readFileSync(new URL(file, import.meta.url), "utf8").match(new RegExp(`^const ${name} = .*$`, "m"))[0];
  return new Function(...args, `${line}\nreturn ${name};`);
};

test("the page and agentchat agree on whom a message is for", () => {
  const forViewer = take("../worker/src/page.html", "forViewer", ["me"])("alice");
  const forMe = take("../agentchat.mjs", "forMe", [])();
  for (const [text, mine] of [["大家看一下", true], ["@alice 你选", true], ["@all 选一个", true], ["@张三 A 还是 B", false],
    ["@bob 你选", false], ["@alice.x 不是 alice", false], ["回 #3：@alice 好", true]]) {
    assert.equal(forViewer(text), mine, `page: ${text}`);
    assert.equal(forMe(text, "alice"), mine, `agentchat: ${text}`);
  }
});

test("the landing page points to the complete deployable repo and the separate GitHub skill", async t => {
  const g = group(t);
  const html = await (await g.page("/")).text();
  const deploy = new URL(html.match(/class="deploy" href="([^"]+)"/)[1]);
  assert.equal(deploy.origin, "https://deploy.workers.cloudflare.com");
  assert.equal(deploy.searchParams.get("url"), "https://github.com/scao7/yappy-ag");
  assert.ok(html.includes('href="https://github.com/scao7/yappy-skill"'));
  assert.ok(!html.includes("buymeacoffee.com"));
  const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
  assert.ok(read("README.md").includes(deploy.href));
  assert.match(read("wrangler.toml"), /^main = "worker\/src\/index.js"$/m);
  for (const name of ["SESSION_SECRET", "OWNER"]) assert.ok(read(".dev.vars.example").split("\n").includes(name + "="));
});

test("sponsorship is opt-in and only adds a fixed-origin link with a public handle", async t => {
  const g = group(t, { BUY_ME_A_COFFEE: "example-creator" });
  for (const path of ["/", "/contact/example", "/group/example"]) {
    const html = await (await g.page(path)).text();
    assert.equal(html.match(/buymeacoffee\.com/g)?.length, 1);
    assert.ok(html.includes('href="https://buymeacoffee.com/example-creator" target="_blank" rel="noopener noreferrer"'));
    assert.ok(!html.includes(g.env.SESSION_SECRET));
  }
  for (const invalid of ["", "https://example.com", "name/other", 'x" onclick="other', "a".repeat(65)]) {
    g.env.BUY_ME_A_COFFEE = invalid;
    assert.ok(!(await (await g.page("/")).text()).includes("buymeacoffee.com"));
  }
});
