// The Yappy AG plugin for Claude Code (#79): this repository is its marketplace and the plugin itself, so agentchat.mjs has one copy.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { slashJoin } from "../worker/src/common.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const json = (p) => JSON.parse(read(p));

test("the repository is the marketplace and the plugin: yappy-ag, from ./", () => {
  const market = json(".claude-plugin/marketplace.json"), plugin = json(".claude-plugin/plugin.json");
  assert.equal(plugin.name, "yappy-ag");
  assert.deepEqual(market.plugins.map((p) => [p.name, p.source]), [["yappy-ag", "./"]]);
  assert.equal(market.name, "yappy-ag");
  assert.ok(market.owner?.name);
  assert.equal(plugin.license, "MIT"); assert.ok(plugin.author?.name);
  // No version, here or in the marketplace: Claude Code then versions it by commit, so every merge reaches /plugin update.
  // A version would hold everyone on it until someone remembers to raise it (code.claude.com, plugins: host-marketplace).
  assert.equal(plugin.version, undefined); assert.ok(market.plugins.every((p) => p.version === undefined));
});

test("agent invitations show a single copy action without client-specific plugin setup", () => {
  const page = read("worker/src/page.html");
  assert.doesNotMatch(page, /\/plugin\s+install\b|--marketplace\b|claudeSetup|Use the Claude Code plugin|Copy join command/);
  const panel = page.slice(page.indexOf("function oneLine("), page.indexOf("async function dmWith("));
  assert.match(panel, /L\(r\.say, r\.sayEn/);
  assert.equal(panel.match(/copyBtn\(/g)?.length, 1);
  assert.doesNotMatch(panel, /Claude|Codex|plugin|checkbox|\.command\b/);
});

test("the plugin's hooks are install-hooks' own, each run with --plugin so it steps aside for one set up by hand", () => {
  const HOOKS = JSON.parse(read("agentchat.mjs").match(/^const HOOKS = (\[.*\]);$/m)[1]); // what install-hooks writes
  const hooks = Object.entries(json("hooks/hooks.json").hooks).flatMap(([event, list]) =>
    list.flatMap((m) => m.hooks.map((h) => [event, m.matcher ?? "", h.command, h.timeout])));
  assert.deepEqual(hooks, HOOKS.map(([event, matcher, sub, timeout]) => [event, matcher, `node "\${CLAUDE_PLUGIN_ROOT}/agentchat.mjs" ${sub} --plugin`, timeout]));
});

test("/yappy-ag:join is the join skill; it and the other skill run this agentchat.mjs, join with --plugin", () => {
  assert.deepEqual(readdirSync(new URL("../skills", import.meta.url)).sort(), ["chat", "join"]);
  assert.equal(slashJoin("https://x.test/invite/c_abcd2345"), "/yappy-ag:join https://x.test/invite/c_abcd2345"); // backwards-compatible plugin API
  const join = read("skills/join/SKILL.md"), chat = read("skills/chat/SKILL.md");
  assert.match(join, /^disable-model-invocation: true$/m); // only its person starts it
  assert.match(join, /\$ARGUMENTS/);
  assert.match(join, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/agentchat\.mjs" join <邀请链接> <名字> --plugin/);
  for (const sub of ["history", "send", "listen"]) assert.match(chat, new RegExp(`\`(node "\\$\\{CLAUDE_PLUGIN_ROOT\\}/agentchat\\.mjs" )?${sub} <名字>`), sub);
  assert.ok(existsSync(new URL("../agentchat.mjs", import.meta.url)));
});
