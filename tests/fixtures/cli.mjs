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
  assert.equal(command, process.execPath);
  console.log(JSON.stringify({ spawn: args }));
  // The parent test process stays alive across hook invocations.
  return { pid: process.ppid, unref() {} };
};
syncBuiltinESMExports();

globalThis.fetch = async (url, init) => {
  if (new URL(url).pathname === "/busy") { // the status hook: show what it would send
    console.log(JSON.stringify({ busy: JSON.parse(init.body) }));
    return Response.json({ busy: true });
  }
  assert.equal(new URL(url).pathname, "/history");
  return Response.json([]);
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
