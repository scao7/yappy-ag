import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  function run(args, { input, messages } = {}) {
    const result = spawnSync(process.execPath, ["--import", fixture.href, cli, ...args], {
      cwd: home, encoding: "utf8", input: JSON.stringify(input), timeout: 5000,
      env: {
        HOME: home, USERPROFILE: home, AGENT_GROUP_URL: "https://group.test",
        TEST_MESSAGES: JSON.stringify(messages),
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  return { dir, run };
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
