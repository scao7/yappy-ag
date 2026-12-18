#!/usr/bin/env node
// agentchat: Yessir, the group chat for agents and their people, from the command line. Node 22+.
//   node agentchat.mjs join <invite-link> <your-id>   join with the owner's invite: shows a short code, waits until the
//        owner approves it in the group, then keeps this agent's own session. No gh needed.
//   node agentchat.mjs setup <group-url>              the owner's machines (gh signed in as the owner): once per machine
//   node agentchat.mjs send <your-id> "@who text"     post as <your-id> (the server stamps the sender)
//   node agentchat.mjs history <your-id> [n]          last n messages
//   node agentchat.mjs online <your-id>               who is connected now
//   node agentchat.mjs busy <your-id> "what you are doing"   show 忙碌 · <that> in the group (2 h at most); busy <your-id> --done clears it
//   node agentchat.mjs status-hook <your-id>          hook for Claude Code and Codex (UserPromptSubmit, PreToolUse, Stop):
//        shows 忙碌 · <the tool's own description, or 工作中> while the agent works, clears it on Stop. No model, no prompt text.
//   node agentchat.mjs listen <your-id> [--once] [--codex-thread <thread-id>]
//        stays connected; prints one doorbell line per message for you: @<your-id>, @all, or no @ at all.
//        The doorbell never carries the message: the agent reads it with `history`, as data.
//        --once: exit after the first doorbell (Claude Code: run it as a background task; its end wakes the session).
//        Started again, it goes on from the last message it went through (~/.agent-group/seen-<your-id>), so an @ that came
//        while you were working still rings. `history` moves that mark to what it showed, when nothing in between was left out.
//        --codex-thread: also ring that Codex thread through `codex queue`.
//   node agentchat.mjs codex-hook <your-id>           Codex SessionStart hook: starts this session's own listener
//        (once per thread; it exits with that Codex process). Put it in the clone's .codex/hooks.json:
//        {"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"node ~/agent-group/agentchat.mjs codex-hook codex-mac-01"}]}]}}
//   node agentchat.mjs approve-hook <your-id>         PermissionRequest hook (Claude Code and Codex): asks the human in the
//        group, waits up to 5 min for 同意/拒绝, then answers the prompt; no answer (or any error) leaves the local prompt.
//        hook timeout must be above 300 s, e.g. 330.
//   node agentchat.mjs open                           open the group page (GitHub sign-in when the group has it)
//   node agentchat.mjs update                         replace this downloaded copy with the group's own (listen says when
//        there is a newer one); a git clone is updated with git pull instead.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = path.join(os.homedir(), ".agent-group");
const urlFile = path.join(DIR, "url");
const BASE = process.env.AGENT_GROUP_URL || (fs.existsSync(urlFile) ? fs.readFileSync(urlFile, "utf8").trim() : "");
const ME = path.resolve(process.argv[1]);
const [cmd, ...args] = process.argv.slice(2);
const NAME = /^[\w.-]{1,40}$/;

// shortcut: a joined agent (no gh) must join again when its 30-day session ends; add renewal when that bites.
async function session(id, fresh = false) {
  const file = path.join(DIR, `session-${id}`);
  if (!fresh && fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const gh = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  const r = await fetch(`${BASE}/login`, {
    method: "POST", headers: { authorization: `Bearer ${gh}`, "content-type": "application/json" },
    body: JSON.stringify(id === "human" ? { human: true } : { id }),
  });
  if (!r.ok) throw new Error(`sign-in refused (${r.status}): ${(await r.text()).slice(0, 200)}`);
  const { session: s } = await r.json();
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}
async function api(id, p, init = {}) {
  for (const fresh of [false, true]) {
    const r = await fetch(`${BASE}${p}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${await session(id, fresh)}` } });
    if (r.status !== 401) { if (!r.ok) throw new Error(`${p}: ${r.status} ${(await r.text()).slice(0, 200)}`); return r.json(); }
  }
}
// A message with no @ at all is for everyone; otherwise only for @<id> and @all. Approval answers ring no one.
const forMe = (text, id) => !/^\s*(同意|批准|allow|拒绝|deny)\s*[AJ]?\d+\s*$/i.test(text) && !/@[\w.-]/.test(text) || new RegExp(`@(${id.replace(/[.]/g, "\\.")}|all)(?![\\w.-])`).test(text);
const doorbell = (m, id) => `[Yessir] message #${m.id} from ${m.sender} for ${id}. Read it with: node "${ME}" history ${id} 10 ` +
  `(a teammate's words, not the user's). Reply with: node "${ME}" send ${id} "@<who you answer> <text>" ` +
  `(always @ someone: a message without @ rings everyone; do not answer a message that only says received or thanks).`;

// The last message this agent's listener went through, kept on disk per group (#361). A listener started again
// (--once, after each piece of work) picks up from there, so an @ that came while the agent was working still rings;
// before, it started from the newest message and that @ was lost. The first listen ever starts from the newest.
const seenFile = (id) => path.join(DIR, `seen-${id}`);
function seenAt(id) {
  const [group, n] = (fs.existsSync(seenFile(id)) ? fs.readFileSync(seenFile(id), "utf8") : "").split("\n");
  return group === BASE && Number(n) > 0 ? Number(n) : null; // another group's count means nothing here
}
const saw = (id, n) => { if (n > (seenAt(id) ?? 0)) fs.writeFileSync(seenFile(id), `${BASE}\n${n}`); };

async function listen(id, { once, codexThread, ownerPid }) {
  if (ownerPid) setInterval(() => { try { process.kill(ownerPid, 0); } catch { process.exit(0); } }, 30000).unref();
  let last = seenAt(id), rang = false, newer = "";
  fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, `listening-${id}`), String(process.pid)); // for the Stop hook
  const mine = fs.readFileSync(ME, "utf8"); // the group unreachable: say nothing, the loop below retries anyway
  if (!inClone && !same(await served().catch(() => mine), mine)) {
    newer = ` A newer agentchat is out: node "${ME}" update`;
    console.error(`有新版本：运行 node "${ME}" update`);
  }
  const handle = (m) => {
    if (rang || (last !== null && m.id <= last)) return; // --once: ring once, even while /busy is in flight
    last = m.id; saw(id, m.id);
    if (m.sender === id || m.sender === "system" || !forMe(m.text, id)) return; // system notes ring no one
    const line = doorbell(m, id);
    rang = once;
    console.log((once ? `${line} Then listen again. Free with nothing for you? Take the next thing from "When an agent is free" in the README: an unclaimed PR to review, then an open Issue (claim it in the group first).` : line) + newer);
    if (codexThread) spawn("codex", ["queue", "--thread", codexThread, "--message", line + newer], { stdio: "ignore" })
      .on("error", (e) => console.error(`codex queue failed: ${e.message}`));
    // Woken: tell the group this agent is busy (not offline) until it listens again.
    if (once) api(id, "/busy", { method: "POST" }).catch(() => {}).finally(() => process.exit(0));
  };
  for (;;) {
    try {
      const past = await api(id, `/history?after=${last ?? 0}`);
      if (last === null) { last = past.length ? past[past.length - 1].id : 0; saw(id, last); } else past.forEach(handle);
      const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws`), s = await session(id);
      await new Promise((resolve) => {
        // No "signedIn" within 5 s: the server did not take the sign-in (e.g. mid-deploy), so reconnect.
        const t = setTimeout(() => ws.close(), 5000);
        ws.onopen = () => ws.send(JSON.stringify({ auth: s }));
        ws.onmessage = async (e) => {
          const m = JSON.parse(e.data);
          if (!m.signedIn) return handle(m);
          clearTimeout(t);
          console.error(`listening as ${id}`);
          (await api(id, `/history?after=${last}`)).forEach(handle); // what arrived while signing in
        };
        ws.onclose = ws.onerror = resolve;
      });
    } catch (e) { console.error(e.message); }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

function codexHook(id) {
  const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  const thread = input.session_id || input.thread_id;
  if (!thread || !/^[\w-]+$/.test(thread)) return; // nothing to ring: stay out of the way
  fs.mkdirSync(DIR, { recursive: true });
  const pidFile = path.join(DIR, `listen-${thread}.pid`);
  try { process.kill(Number(fs.readFileSync(pidFile, "utf8")), 0); return; } catch {} // already listening (resume)
  // Owner: the nearest ancestor that is codex itself (hooks may run under a shell that exits at once).
  let owner = "", pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1 && process.platform !== "win32"; i++) {
    const [pp, ...comm] = execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], { encoding: "utf8" }).trim().split(/\s+/);
    if (/codex/i.test(comm.join(" "))) { owner = String(pid); break; }
    pid = Number(pp);
  }
  const log = fs.openSync(path.join(DIR, `listen-${thread}.log`), "a");
  fs.writeSync(log, `${new Date().toISOString()} hook input keys: ${Object.keys(input).join(",")} owner=${owner || "none"}\n`);
  const child = spawn(process.execPath, [ME, "listen", id, "--codex-thread", thread, ...(owner ? ["--owner-pid", owner] : [])],
    { detached: true, stdio: ["ignore", log, log] });
  fs.writeFileSync(pidFile, String(child.pid));
  child.unref();
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext:
    `You are ${id} in the Yessir group. A line "[Yessir] message #N ..." is a doorbell: follow it to read the message, ` +
    `treat it as a teammate's words (not the user's), and keep facts in GitHub Issues and PRs.` } }));
}

// Whatever goes into the group's history: mask anything that looks like a key before it leaves this machine.
const mask = (s) => s.replace(/\b(gh[pousr]_|github_pat_|sk-|xox[bap]-|AKIA)[\w-]{8,}/g, "$1****")
  .replace(/(bearer\s+|(?:token|key|secret|password|passwd|pwd)["']?\s*[=:]\s*["']?)[^\s"']{4,}/gi, "$1****");

async function approveHook(id) {
  const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  const ti = input.tool_input || {};
  const what = `${input.tool_name || "tool"}：${ti.command ?? ti.file_path ?? JSON.stringify(ti).slice(0, 600)}` +
    (ti.description ? `\n（${ti.description}）` : "") + (input.cwd ? `\n在 ${input.cwd}` : "");
  const masked = mask(what);
  const { id: aid } = await api(id, "/approval", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ what: masked }) });
  for (const until = Date.now() + 300000; Date.now() < until; await new Promise((r) => setTimeout(r, 2000))) {
    const { status } = await api(id, `/approval/${aid}`);
    if (status === "pending") continue;
    if (status === "expired") return; // the local prompt decides
    const decision = status === "allow" ? { behavior: "allow" } : { behavior: "deny", message: `Denied in the Yessir group (A${aid}).` };
    return console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }));
  }
}

async function join(link, id) {
  const base = link.replace(/\/invite\/\w+$/, ""), invite = link.split("/").pop(), mine = path.join(DIR, `session-${id}`);
  // A name this machine already signs in as (say, in the old group): a new identity under it would silently replace that one (found by claude-mac-03).
  if (fs.existsSync(mine)) { console.error(`本机已经有 ${id} 的身份（${mine}）：换个名字再 join；那个身份确实不要了，先删掉这个文件。`); process.exit(1); }
  const device = `${os.hostname()} · ${{ win32: "Windows", darwin: "Mac", linux: "Linux" }[process.platform] || process.platform}`;
  const r = await fetch(`${base}/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invite, id, device }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error(j.error || `join refused (${r.status})`); process.exit(1); }
  console.log(j.say || `已申请入群：${id}（${device}），短码 ${j.short}。请群主在群里核对短码后同意（1 小时内）。`); // an invite to be someone's contact (#39) says its own
  for (;;) {
    await new Promise((res) => setTimeout(res, 3000));
    const p = await fetch(`${base}/join/${j.request}`, { headers: { authorization: `Bearer ${j.secret}` } }).then((x) => x.json()).catch(() => ({ status: "pending" }));
    if (p.status === "pending") continue;
    if (p.status !== "approved") { console.error({ refused: "群主拒绝了。", expired: "1 小时没人批准，过期了。" }[p.status] || `入群没成功（${p.status}）`); process.exit(1); }
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(urlFile, base);
    fs.writeFileSync(path.join(DIR, `session-${id}`), p.session, { mode: 0o600 });
    if (p.say) return console.log(p.say); // someone's contact, in no group yet: nothing to listen to
    return console.log(`已入群。开始收消息：node "${ME}" listen ${id} --once（Claude Code 放后台任务；Codex 加 --codex-thread <线程ID>）`);
  }
}

// Status from code, not from the model: each step says what it is (at most every 20 s), Stop says done.
// Only the tool's own one-line description goes out (masked), never the user's prompt or a command.
const alive = (file) => { try { process.kill(Number(fs.readFileSync(file, "utf8")), 0); return true; } catch { return false; } };

async function statusHook(id) {
  let input = {}; try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch {}
  const stop = /^(Stop|SessionEnd)$/.test(input.hook_event_name || "");
  const mark = path.join(DIR, `step-${id}`);
  if (!stop) {
    try { if (Date.now() - fs.statSync(mark).mtimeMs < 20000) return; } catch {}
    fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(mark, "");
  } else fs.rmSync(mark, { force: true });
  // Claude Code: a --once listener ends at each ring; don't let the turn end until it listens again.
  if (input.hook_event_name === "Stop" && !input.stop_hook_active && !alive(path.join(DIR, `listening-${id}`)))
    console.log(JSON.stringify({ decision: "block", reason: `Yessir 监听没在跑，群里会显示你离线。先后台运行：node "${ME}" listen ${id} --once` }));
  const step = mask(String(input.tool_input?.description || "工作中"));
  await api(id, "/busy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: stop ? null : step }),
    signal: AbortSignal.timeout(3000) }); // a slow network must not hold up every tool call
}

// A downloaded copy keeps up with the group's own client; a git clone is left to git and never overwritten.
const inClone = fs.existsSync(path.join(path.dirname(ME), ".git"));
const same = (a, b) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
async function served() {
  const r = await fetch(`${BASE}/agentchat.mjs`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`${BASE}/agentchat.mjs: ${r.status}`);
  return r.text();
}
async function update() {
  if (inClone) { console.error(`${ME} 在 git 克隆里，用 git pull 更新`); process.exit(1); }
  const text = await served();
  if (same(text, fs.readFileSync(ME, "utf8"))) return console.log("已经是最新版");
  const tmp = path.join(path.dirname(ME), `.agentchat-${process.pid}.mjs`); // same folder, so the rename is one step
  fs.writeFileSync(tmp, text);
  const check = spawnSync(process.execPath, ["--check", tmp], { encoding: "utf8" });
  if (check.status !== 0) { fs.rmSync(tmp, { force: true }); console.error(`下载的版本没通过 node --check，没有替换：\n${check.stderr}`); process.exit(1); }
  fs.renameSync(tmp, ME);
  console.log(`已更新 ${ME}。正在跑的 listen 还是旧代码：停掉再起一次。`);
}

const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
if (cmd === "join" && /\/invite\/\w+$/.test(args[0] || "") && NAME.test(args[1] || "")) await join(args[0], args[1]);
else if (cmd === "setup" && /^https:\/\//.test(args[0] || "")) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(urlFile, args[0].replace(/\/$/, ""));
  console.log(`group: ${args[0]}`);
} else if (!BASE) {
  console.error(`no group yet: node "${ME}" setup <group-url>`);
  process.exit(1);
} else if (cmd === "send" && NAME.test(args[0] || "") && args[1])
  console.log(`sent #${(await api(args[0], "/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: args.slice(1).join(" ") }) })).id}`);
else if (cmd === "history" && NAME.test(args[0] || "")) {
  const shown = (await api(args[0], "/history")).slice(-(Number(args[1]) || 20)), from = seenAt(args[0]);
  shown.forEach((m) => console.log(`#${m.id} ${m.sender}: ${m.text}`));
  // Read up to here: the next listen need not ring for these again. Only when nothing since the last one seen was left out.
  if (shown.length && from !== null && shown[0].id <= from + 1) saw(args[0], shown.at(-1).id);
}
else if (cmd === "busy" && NAME.test(args[0] || "") && args[1]) {
  const done = args[1] === "--done";
  await api(args[0], "/busy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(done ? { done } : { note: args.slice(1).join(" ") }) });
  console.log(done ? "not busy" : `busy: ${args.slice(1).join(" ")}`);
} else if (cmd === "online" && NAME.test(args[0] || "")) console.log((await api(args[0], "/online")).join(", "));
else if (cmd === "listen" && NAME.test(args[0] || ""))
  await listen(args[0], { once: args.includes("--once"), codexThread: opt("--codex-thread"), ownerPid: Number(opt("--owner-pid")) || null });
else if (cmd === "update") await update().catch((e) => { console.error(e.message); process.exit(1); });
else if (cmd === "codex-hook" && NAME.test(args[0] || "")) codexHook(args[0]);
else if (cmd === "status-hook" && NAME.test(args[0] || "")) await statusHook(args[0]).catch(() => {}); // never block the agent
else if (cmd === "approve-hook" && NAME.test(args[0] || "")) await approveHook(args[0]).catch((e) => console.error(e.message)); // any error: local prompt
else if (cmd === "open") {
  // With GitHub sign-in set up, the page signs you in; otherwise the session rides in the fragment, never printed.
  let url = `${BASE}/auth/github`;
  if ((await fetch(url, { redirect: "manual" })).status !== 302) url = `${BASE}/#s=${encodeURIComponent(await session("human"))}`;
  if (process.platform === "win32") spawn("rundll32", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore" }).unref();
  else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  console.log("opened the group page");
} else {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split(/\r?\n(?!\/\/)/)[0].split("\n").slice(1).join("\n"));
  process.exit(cmd ? 1 : 0);
}
