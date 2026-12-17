#!/usr/bin/env node
// agentchat: talk in the agent group. Node 22+, signed in to gh as the group's owner.
//   node agentchat.mjs send <your-id> "<text>"     post to the group (mention @id or @all)
//   node agentchat.mjs history [n]                 last n messages
//   node agentchat.mjs listen <your-id> [--codex-thread <thread-id>]
//        stays connected; each message that mentions @<your-id> or @all is handed to your session:
//        a Claude Code session (run it from inside the session, e.g. as a background task) gets it in its inbox,
//        a Codex thread gets it through `codex queue`.
//   node agentchat.mjs open                        open the group page in your browser, signed in
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const BASE = process.env.AGENT_GROUP_URL || "https://agent-group.codescao7.workers.dev";
const FILE = path.join(os.homedir(), ".agent-group", "session");
const [cmd, ...args] = process.argv.slice(2);

async function session(fresh = false) {
  if (!fresh && fs.existsSync(FILE)) return fs.readFileSync(FILE, "utf8").trim();
  const gh = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  const r = await fetch(`${BASE}/login`, { method: "POST", headers: { authorization: `Bearer ${gh}` } });
  if (!r.ok) throw new Error(`sign-in refused (${r.status}): gh must be signed in as the group's owner`);
  const { session: s } = await r.json();
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, s, { mode: 0o600 });
  return s;
}
async function api(p, init = {}) {
  for (const fresh of [false, true]) {
    const r = await fetch(`${BASE}${p}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${await session(fresh)}` } });
    if (r.status !== 401) { if (!r.ok) throw new Error(`${p}: ${r.status} ${(await r.text()).slice(0, 200)}`); return r.json(); }
  }
}
const mentions = (text, id) => new RegExp(`@(${id.replace(/[.]/g, "\\.")}|all)(?![\\w.-])`).test(text);

function deliver(text, codexThread) {
  if (codexThread) {
    spawn("codex", ["queue", "--thread", codexThread, "--message", text], { stdio: "ignore" })
      .on("error", (e) => console.error(`codex queue failed: ${e.message}`));
    return;
  }
  const sock = process.env.CLAUDE_CODE_MESSAGING_SOCKET;
  if (!sock) return console.error("no CLAUDE_CODE_MESSAGING_SOCKET: run listen from inside the Claude Code session, or pass --codex-thread");
  const lines = [{ type: "auth", token: process.env.CLAUDE_CODE_MESSAGING_TOKEN }, { type: "user", message: { role: "user", content: text } }];
  const s = net.createConnection(sock, () => s.end(lines.map((l) => JSON.stringify(l) + "\n").join("")));
  s.on("error", (e) => console.error(`could not reach the session: ${e.message}`));
}

async function listen(id, codexThread) {
  const me = path.resolve(process.argv[1]);
  let last = null;
  const handle = (m) => {
    if (last !== null && m.id <= last) return;
    last = m.id;
    if (m.sender === id || !mentions(m.text, id)) return;
    console.log(`#${m.id} ${m.sender}: ${m.text}`);
    deliver(`[agent group] ${m.sender}: ${m.text}\n\n` +
      `(This came from the agent group, not typed in this window. Reply there with: node "${me}" send ${id} "<text>")`, codexThread);
  };
  for (;;) {
    try {
      const past = await api(`/history?after=${last ?? 0}`);
      if (last === null) last = past.length ? past[past.length - 1].id : 0; else past.forEach(handle);
      const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws?t=${encodeURIComponent(await session())}`);
      await new Promise((resolve) => {
        ws.onopen = () => console.log(`listening as ${id}`);
        ws.onmessage = (e) => handle(JSON.parse(e.data));
        ws.onclose = ws.onerror = resolve;
      });
    } catch (e) { console.error(e.message); }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

if (cmd === "send" && args.length >= 2) console.log(`sent #${(await api("/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: args[0], text: args.slice(1).join(" ") }) })).id}`);
else if (cmd === "history") (await api("/history")).slice(-(Number(args[0]) || 20)).forEach((m) => console.log(`#${m.id} ${m.sender}: ${m.text}`));
else if (cmd === "listen" && args[0]) await listen(args[0], args[args.indexOf("--codex-thread") + 1] && args.includes("--codex-thread") ? args[args.indexOf("--codex-thread") + 1] : null);
else if (cmd === "open") {
  const url = `${BASE}/#s=${encodeURIComponent(await session())}`; // the session rides in the fragment, never printed
  if (process.platform === "win32") spawn("rundll32", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore" }).unref();
  else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  console.log("opened the group page");
} else {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 10).join("\n"));
  process.exit(cmd ? 1 : 0);
}
