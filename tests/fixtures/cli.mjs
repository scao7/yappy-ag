// Preloaded only in the CLI test subprocess. Keep the real CLI dispatch, PID
// file and message filtering, without launching gh, Codex or a listener.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

childProcess.execFileSync = command => {
  assert.equal(command, "ps");
  return "1 node"; // end the hook's parent process lookup
};
childProcess.spawn = (command, args) => {
  if (command === "codex") return { on() { return this; } }; // listen --codex-thread rings its thread
  assert.equal(command, process.execPath);
  console.log(JSON.stringify({ spawn: args }));
  // The parent test process stays alive across hook invocations.
  return { pid: process.ppid, unref() {} };
};
syncBuiltinESMExports();

globalThis.fetch = async (url, init) => {
  const { pathname } = new URL(url);
  if (pathname === "/busy") { // the status hook: show what it would send
    console.log(JSON.stringify({ busy: JSON.parse(init.body) }));
    return Response.json({ busy: true });
  }
  if (pathname === "/agentchat.mjs") // the group's own client: TEST_SERVED, or none (404)
    return process.env.TEST_SERVED === undefined ? new Response("", { status: 404 }) : new Response(process.env.TEST_SERVED);
  if (pathname === "/approval" && init?.method === "POST") { // gate-hook: show the card it would raise
    console.log(JSON.stringify({ card: JSON.parse(init.body).what }));
    return process.env.TEST_APPROVAL === "down" ? new Response("", { status: 503 }) : Response.json({ id: 7 });
  }
  if (pathname === "/approval/7") return Response.json({ status: process.env.TEST_APPROVAL });
  assert.equal(pathname, "/history"); // TEST_HISTORY: what the group already holds, after ?after=
  const after = Number(new URL(url).searchParams.get("after")) || 0;
  return Response.json(JSON.parse(process.env.TEST_HISTORY || "[]").filter((m) => m.id > after));
};
globalThis.WebSocket = class {
  constructor() {
    setImmediate(() => this.onopen());
  }
  async send(data) {
    assert.deepEqual(JSON.parse(data), { auth: "test-session" });
    await this.onmessage({ data: JSON.stringify({ signedIn: true }) });
    for (const message of JSON.parse(process.env.TEST_MESSAGES)) {
      await this.onmessage({ data: JSON.stringify(message) });
    }
    // The CLI normally waits indefinitely for the next frame.
    process.stdout.write("", () => process.exit(0));
  }
};
