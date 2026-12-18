import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../agentchat.mjs", import.meta.url));
const fixture = new URL("./fixtures/cli.mjs", import.meta.url);

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "agentchat-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, ".agent-group");
  mkdirSync(dir);
  function exec(args, { input, messages, served, script = cli } = {}) {
    const result = spawnSync(process.execPath, ["--import", fixture.href, script, ...args], {
      cwd: home, encoding: "utf8", input: JSON.stringify(input), timeout: 5000,
      env: {
        HOME: home, USERPROFILE: home, AGENT_GROUP_URL: "https://group.test",
        TEST_MESSAGES: JSON.stringify(messages), ...(served === undefined ? {} : { TEST_SERVED: served }),
      },
    });
    assert.ifError(result.error);
    return result;
  }
  function run(args, options) {
    const result = exec(args, options);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  return { home, dir, exec, run };
}

test("listeners ring for broadcasts, @all and exact mentions, excluding their own messages", t => {
  const { dir, run } = sandbox(t);
  const messages = [
    { id: 1, sender: "human", text: "hello everyone" },
    { id: 2, sender: "human", text: "@alice please review" },
    { id: 3, sender: "human", text: "@alice-2 only" },
    { id: 4, sender: "human", text: "@bob.dev and @alice" },
    { id: 5, sender: "human", text: "@bobXdev only" },
    { id: 6, sender: "human", text: "@all hello" },
    { id: 7, sender: "alice", text: "hello everyone" },
  ];
  for (const [id, expected] of [
    ["alice", [1, 2, 4, 6]],
    ["alice-2", [1, 3, 6, 7]],
    ["bob.dev", [1, 4, 6, 7]],
  ]) {
    writeFileSync(join(dir, "session-" + id), "test-session");
    const output = run(["listen", id], { messages });
    const ids = Array.from(output.matchAll(/message #(\d+) /g), match => Number(match[1]));
    assert.deepEqual(ids, expected, id);
  }
});

test("codex-hook starts one listener per live thread, even on resume", t => {
  const { dir, run } = sandbox(t);
  function hook(input) {
    const output = run(["codex-hook", "alice"], { input });
    return output ? output.split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.spawn) : [];
  }
  assert.deepEqual(hook({ session_id: "thread-1" }), [
    { spawn: [cli, "listen", "alice", "--codex-thread", "thread-1"] },
  ]);
  assert.equal(readFileSync(join(dir, "listen-thread-1.pid"), "utf8"), String(process.pid));
  assert.deepEqual(hook({ session_id: "thread-1" }), []);
  assert.deepEqual(hook({ thread_id: "thread-2" }), [
    { spawn: [cli, "listen", "alice", "--codex-thread", "thread-2"] },
  ]);
});

test("status-hook sends only the tool's own description, masked, at most every 20 s, and done on Stop", t => {
  const { dir, run } = sandbox(t);
  writeFileSync(join(dir, "session-alice"), "test-session");
  const sent = out => out ? JSON.parse(out).busy : null;
  assert.deepEqual(sent(run(["status-hook", "alice"], { input: { hook_event_name: "UserPromptSubmit", prompt: "my secret plan" } })), { step: "工作中" });
  assert.equal(run(["status-hook", "alice"], { input: { hook_event_name: "PreToolUse", tool_input: { description: "x" } } }), ""); // within 20 s
  assert.deepEqual(sent(run(["status-hook", "alice"], { input: { hook_event_name: "Stop" } })), { step: null });
  const step = sent(run(["status-hook", "alice"], { input: { hook_event_name: "PreToolUse", tool_input: { command: "deploy", description: "用 token=abcd1234 部署" } } }));
  assert.deepEqual(step, { step: "用 token=**** 部署" });
});

test("a downloaded copy updates itself from the group, only to a script that passes node --check", t => {
  const { home, exec, run } = sandbox(t);
  const current = readFileSync(cli, "utf8"), copy = join(home, "agentchat.mjs");
  writeFileSync(copy, current + "// an older copy\n");
  assert.match(run(["update"], { script: copy, served: current }), /已更新/);
  assert.equal(readFileSync(copy, "utf8"), current);
  assert.match(run(["update"], { script: copy, served: current }), /已经是最新版/);

  const broken = exec(["update"], { script: copy, served: "this is not javascript (" });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /node --check/);
  assert.equal(readFileSync(copy, "utf8"), current); // nothing replaced
  assert.deepEqual(readdirSync(home).filter(name => name.startsWith(".agentchat-")), []); // no temp file left
});

test("listen says when the group has a newer client; a git clone is left to git", t => {
  const { home, dir, exec } = sandbox(t);
  writeFileSync(join(dir, "session-alice"), "test-session");
  const current = readFileSync(cli, "utf8"), messages = [{ id: 1, sender: "human", text: "@alice hi" }];
  const copy = join(home, "agentchat.mjs");
  writeFileSync(copy, current + "// an older copy\n");
  const old = exec(["listen", "alice"], { script: copy, served: current, messages });
  assert.match(old.stderr, /有新版本/);
  assert.match(old.stdout, /message #1 .* A newer agentchat is out: node ".*agentchat\.mjs" update/);

  writeFileSync(copy, current);
  for (const served of [current, undefined]) { // up to date, or the group does not serve one
    const fresh = exec(["listen", "alice"], { script: copy, served, messages });
    assert.match(fresh.stdout, /message #1 /);
    assert.doesNotMatch(fresh.stdout + fresh.stderr, /newer|有新版本/);
  }

  const clone = join(home, "clone"), inClone = join(clone, "agentchat.mjs");
  mkdirSync(join(clone, ".git"), { recursive: true });
  writeFileSync(inClone, current);
  const listening = exec(["listen", "alice"], { script: inClone, served: "// something else\n", messages });
  assert.doesNotMatch(listening.stdout + listening.stderr, /newer|有新版本/);
  const update = exec(["update"], { script: inClone, served: "// something else\n" });
  assert.equal(update.status, 1);
  assert.match(update.stderr, /git pull/);
  assert.equal(readFileSync(inClone, "utf8"), current);
});

test("join never replaces an identity this machine already has under that name (found by claude-mac-03)", t => {
  const { dir, exec } = sandbox(t);
  writeFileSync(join(dir, "session-claude-mac-03"), "the-old-group-session");
  const r = exec(["join", "https://group.test/invite/c_0123456789abcdef0123456789abcdef", "claude-mac-03"]); // asks nothing: the fixture would fail on /join
  assert.equal(r.status, 1);
  assert.match(r.stderr, /本机已经有 claude-mac-03 的身份.*换个名字/);
  assert.equal(readFileSync(join(dir, "session-claude-mac-03"), "utf8"), "the-old-group-session");
});
