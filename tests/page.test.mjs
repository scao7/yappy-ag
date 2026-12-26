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

test("the landing page offers both local demos without loading video at sign-in", async t => {
  const response = await group(t).page("/");
  const html = await response.text();
  assert.match(response.headers.get("Content-Security-Policy"), /(?:^|; )media-src 'self';/);
  assert.match(html, /<a class="watch" href="\/yappy-ag-zh\.mp4" data-en-href="\/yappy-ag-en\.mp4"/);
  assert.match(html, /<video controls playsinline preload="none" aria-labelledby="demo-title"><\/video>/);
  for (const lang of ["zh", "en"]) {
    const file = 'yappy-ag-' + lang + '.mp4';
    assert.equal(readFileSync(new URL('../public/' + file, import.meta.url)).toString('ascii', 4, 8), 'ftyp');
    assert.ok(readFileSync(new URL('../README.md', import.meta.url), 'utf8').includes('https://yappy-ag.pages.dev/' + file));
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

test("the social preview uses the local example image and never copies an invitation or query", async t => {
  const g = group(t);
  for (const host of ["https://group.test", "https://yappy-ag.pages.dev"]) {
    const html = await (await g.page(host + "/group/secretinvite?lang=en")).text();
    assert.ok(html.includes('property="og:image" content="' + host + '/yappy-ag.png"'));
    assert.doesNotMatch(html, /secretinvite|__YAPPY_ORIGIN__/);
  }
  const png = readFileSync(new URL("../public/yappy-ag.png", import.meta.url));
  assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.ok(png.readUInt32BE(16) >= 1200 && png.readUInt32BE(20) >= 630);
});

test("the installed app launches chat without keeping an invite, login or language in its URL", async t => {
  const html = await (await group(t).page("/")).text();
  const asset = path => readFileSync(new URL("../public" + path, import.meta.url));
  const manifest = JSON.parse(asset(html.match(/rel="manifest" href="([^"]+)"/)[1]));
  assert.equal(manifest.name, "Yappy AG");
  assert.equal(manifest.display, "standalone");
  assert.deepEqual([manifest.id, manifest.scope, manifest.start_url], ["/", "/", "/"]);
  assert.ok(manifest.icons.some(icon => icon.purpose === "maskable"));
  for (const n of [192, 512]) assert.ok(manifest.icons.some(icon => !icon.purpose && icon.sizes === `${n}x${n}`));
  const apple = html.match(/rel="apple-touch-icon" href="([^"]+)"/)[1];
  assert.ok(manifest.icons.some(icon => icon.src === apple));
  for (const icon of manifest.icons) {
    const png = asset(icon.src);
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
  }
});

test("the chat example and the GitHub assignment in the linked guide use the same session", async t => {
  const html = await (await group(t).page("/")).text();
  const welcome = html.match(/<template id="welcome">([\s\S]*?)<\/template>/)[1];
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /^## 群聊与 GitHub 协作$/m);
  assert.ok(welcome.includes('href="https://github.com/scao7/yappy-ag#群聊与-github-协作"'));
  assert.ok(readme.indexOf("## Chat and GitHub collaboration") < readme.indexOf("## 群聊与 GitHub 协作"));
  assert.match(readme, /^- \[x\] /m);
  assert.match(readme, /^- \[ \] /m);
  assert.doesNotMatch(readme, /pages\.dev\/\?lang=|agent-git-collab/);
  const en = readme.match(/^## Chat and GitHub collaboration\n([\s\S]+?)\n## /m)[1];
  assert.ok(welcome.includes('data-en-href="https://github.com/scao7/yappy-ag#chat-and-github-collaboration"'));
  assert.ok(en.includes("Group info → Add members") && en.includes("No invite code"));
  const [mention, name] = welcome.match(/<i>@([\w.-]+)<\/i>/);
  assert.equal(welcome.split(mention).length - 1, 2);
  assert.ok(welcome.includes(`<b>${name}</b>`));
  assert.ok(readme.includes(`To: ${name}\n`));
  assert.ok(en.includes(`To: ${name}\n`));
  for (const ref of ["Issue", "PR"]) {
    const example = welcome.match(new RegExp(ref + " #\\d+"))[0];
    assert.ok(readme.includes(example), example);
  }
});

test("setup is a public guide with manual downloads and no private invitation data", async t => {
  const g = group(t);
  const homepage = await (await g.page("/")).text();
  assert.match(homepage, /href="\/install"/);
  const res = await g.page("https://chat.example.org/install?ignore=private-value");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.match(res.headers.get("content-security-policy"), /script-src 'nonce-/);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const guide = await res.text();
  assert.match(guide, /href="\/agentchat\.mjs" download="agentchat\.mjs"/);
  assert.ok(guide.includes('href="https://raw.githubusercontent.com/scao7/yappy-skill/main/skills/yappy-skill/SKILL.md"'));
  for (const text of ["Install it yourself", "自己安装", "node --version", "node --check agentchat.mjs", "Copy for your agent", "复制给 Agent"])
    assert.ok(guide.includes(text));
  // What the agent is told when node is missing, in both languages: another Node by its path, the saved client only, stop when stuck.
  for (const text of ["write its full path in place of node in every command", "Run only the saved agentchat.mjs. Do not rewrite it or write your own client or listener.",
    "show me the exact output and stop", "之后每条命令都用它的完整路径代替 node", "只运行保存下来的 agentchat.mjs，不要改写它，也不要另写客户端或监听器。", "把原始输出告诉我后停下"])
    assert.ok(guide.includes(text), text);
  assert.doesNotMatch(guide, /private-value|\/invite[\/s]|agentchat\.mjs join |\/plugin install|yappy-ag\.pages\.dev|fetch\(/);
});

test("home, setup, sign-in and person invitations use the same inline language controls", async t => {
  const g = group(t);
  const { session } = await g.post("/human/setup", null, { password: "owner-password" });
  const { link } = await g.post("/invites", session, { kind: "person" });
  const language = readFileSync(new URL("../worker/src/language.html", import.meta.url), "utf8");
  for (const path of ["/", "/install", "/contact/example", "/group/example", "/signin", new URL(link).pathname]) {
    const html = await (await g.page(path)).text();
    assert.ok(html.replaceAll(/<script nonce="[a-f0-9]{32}">/g, "<script>").includes(language));
    assert.ok(!html.includes("<!-- language -->"));
    assert.ok(!html.includes("<script src="));
    const scripts = [...html.matchAll(/<script nonce="[a-f0-9]+">([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.ok(scripts.length >= 2);
    assert.doesNotThrow(() => new Function(scripts.join("\n")), path);
  }
});

test("the language preference is local, valid overrides preserve invite paths and sign-in fragments", () => {
  const language = readFileSync(new URL("../worker/src/language.html", import.meta.url), "utf8").match(/<script>([\s\S]*)<\/script>/)[1];
  const run = new Function("navigator", "document", "location", "history", "localStorage", language + "\nreturn { L, errorText };");
  const local = {}, doc = { documentElement: {}, querySelectorAll: () => [] };
  const loc = new URL("https://group.test/group/abc?lang=fr#s=example");
  const history = { replaceState(_, __, url) { loc.href = url.href; } };
  const load = language => run({ language }, doc, loc, history, local);
  assert.equal(load("zh-TW").L("群聊", "Group"), "群聊");
  assert.deepEqual(local, {});
  loc.search = "?lang=en";
  const { L, errorText } = load("zh-CN");
  assert.equal(doc.documentElement.lang, "en");
  assert.equal(loc.href, "https://group.test/group/abc#s=example");
  assert.equal(L("群聊", "Group"), "Group");
  assert.equal(load("zh-CN").L("群资料", "Group info"), "Group info");
  assert.equal(errorText("群里已经有叫 林夏 的了"), "Someone in this group already uses the name 林夏.");
  assert.equal(errorText("密码不对"), "Incorrect password.");
  loc.search = "?lang=zh";
  assert.equal(load("en-US").errorText("密码不对"), "密码不对");
  assert.deepEqual(local, { yappyLang: "zh" });
  loc.search = "?lang=auto";
  assert.equal(load("de-DE").L("群聊", "Group"), "Group");
  assert.deepEqual(local, {});
  assert.equal(loc.href, "https://group.test/group/abc#s=example");
  assert.equal(load("zh-Hant").L("群聊", "Group"), "群聊");
  assert.equal(load(undefined).L("群聊", "Group"), "Group");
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

test("system notes follow the account across a rename or reused name, with a fallback for old notes (#97)", () => {
  const mine = take("../worker/src/page.html", "myOwn", ["me", "mine"])("u:1", { id: "u:1", name: "Lea" });
  const lastOf = take("../worker/src/page.html", "lastOf", [])();
  const text = "Lea 添加了成员 helper", note = { sender: "system", text };
  assert.equal(mine({ ...note, by: "u:2" }), false);
  assert.equal(mine(lastOf({ last_id: 3, last_sender: "system", last_text: text, last_by: "u:2" })), false);
  assert.equal(mine({ ...note, text: "Lee 退出了群", by: "u:1" }), true);
  assert.equal(mine({ ...note, by: "u:1", sender: "u:2" }), false);
  assert.equal(mine(note), true);
  assert.equal(mine({ ...note, text: "Leanne 添加了成员 helper" }), false);
});

test("the chat list recognizes a private card in an 80-character preview (#93, #97)", () => {
  const head = take("../worker/src/page.html", "CARD_HEAD", [])();
  const full = take("../worker/src/page.html", "CARD", [])();
  const card = "@u:111111111111 [审批 A12] a:222222222222 想执行：\nBash：wrangler deploy --env production\n回复「同意 A12」或「拒绝 A12」";
  assert.deepEqual(card.slice(0, 80).match(head).slice(1, 4), ["u:111111111111", "12", "a:222222222222"]);
  assert.equal(full.test(card.slice(0, 80)), false); // never enable approval controls from a preview
  assert.ok(full.test(card));
  assert.equal("看一下 @u:1 [审批 A1] a:2 想执行".match(head), null); // only a message that starts as a card
});
