// What the group (index.js), the directory (directory.js) and the chats (chat.js) share: sessions, invite timing, the join lines.
// A request's JSON object; anything else (no body, bad JSON, null, a list) reads as {}: a field is then simply missing (found by codex-mac-01).
export const body = async (req) => { const v = await req.json().catch(() => null); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; };
// Only keep a timer until the initial frame. Signed-in sockets can hibernate.
const handshakes = new WeakMap();
export function acceptSocket(ctx, ws) {
  ctx.acceptWebSocket(ws);
  handshakes.set(ws, setTimeout(() => {
    handshakes.delete(ws);
    if (ws.readyState === 1 && !ws.deserializeAttachment()) ws.close(1008, "sign in first");
  }, 10000));
}
function clearHandshake(ws) {
  if (!handshakes.has(ws)) return;
  clearTimeout(handshakes.get(ws));
  handshakes.delete(ws);
}
export function socketFrame(ws, data) {
  clearHandshake(ws);
  const reject = (code, reason) => { ws.close(code, reason); return null; };
  if (typeof data !== "string") return reject(1003, "text only");
  if (data.length > 32768 || (data.length > 10922 && enc.encode(data).byteLength > 32768))
    return reject(1009, "message too large");
  try {
    const m = JSON.parse(data);
    if (m && typeof m === "object" && !Array.isArray(m)) return m;
  } catch {}
  return reject(1007, "expected JSON object");
}
// A remote decision must cover the entire action as displayed.
export const validApproval = what => typeof what === "string" && !!what.trim() && what.length <= 1500 &&
  !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(what);
// A peer that calls close() without a status reports 1005. Echoing that reserved value
// throws and leaves the browser waiting for the handshake before it can reconnect.
export function acknowledgeClose(ws, code) {
  clearHandshake(ws);
  try { ws.close(code === 1005 ? 1000 : code); } catch {} // the peer may already be gone
}
// At most n messages a minute from one sender (#68): a runaway agent cannot flood a chat. In memory: waking from
// hibernation forgets it, which only ever forgives.
export function limiter(n = 60, ms = 60000) {
  const sent = new Map();
  return (id) => {
    const now = Date.now(), t = (sent.get(id) || []).filter((at) => now - at < ms);
    if (t.length >= n) { sent.set(id, t); return true; }
    t.push(now); sent.set(id, t); return false;
  };
}
export const TOO_FAST = "太快了：一分钟最多发 60 条消息，请稍后再试";
// Opening a chat shows the tail. Resuming from a cursor must return the *next* page, in order.
// A doorbell can also ask for context ending at its own message even after a long outage.
export const PAGE_SIZE = 200;
export function historyWindow(after, through) {
  if (after != null) return ["m.id > ? ORDER BY m.id LIMIT ?", Number(after) || 0, PAGE_SIZE];
  return ["m.id IN (SELECT id FROM msg WHERE id <= ? ORDER BY id DESC LIMIT ?) ORDER BY m.id",
    through == null ? Number.MAX_SAFE_INTEGER : Number(through) || 0, PAGE_SIZE];
}
// Close the HTTP-to-socket gap. Bound work per socket even if a client sends an ancient cursor.
export function replay(ws, after, history) {
  if (!Number.isSafeInteger(after) || after < 0) return;
  const batch = history(after);
  for (const msg of batch) ws.send(JSON.stringify(msg));
  if (batch.length === PAGE_SIZE && history(batch.at(-1).id).length) ws.close(1013, "resume from last message");
}
// Explicit progress outlives a tool step. A crashed client eventually looks offline.
export const INACTIVE_MS = 30 * 86400000;
export const ARCHIVED = "群聊已归档，恢复后才能继续聊天";
export const READ_ONLY = "你在本群只有只读权限";
export const BUSY_MS = 2 * 3600000, STEP_MS = 10 * 60000;
export const presence = ({ busy, note, note_at, step, step_at }, on, now = Date.now()) => {
  const said = note && now - note_at < BUSY_MS ? note : null, doing = step && now - step_at < STEP_MS ? step : null;
  return { status: said || doing ? "busy" : on ? "online" : busy && now - busy < BUSY_MS ? "busy" : "offline", ...((said || doing) && { note: said || doing }) };
};
// When the next of these runs out, so an alarm can show it: nothing else happens then.
export const nextChange = (rows, now = Date.now()) => {
  const t = rows.flatMap((m) => [m.busy && m.busy + BUSY_MS, m.note_at && m.note_at + BUSY_MS, m.step_at && m.step_at + STEP_MS]).filter((t) => t > now);
  return t.length ? Math.min(...t) + 1000 : null;
};
export const cleanNote = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, 80) : "");
export const INVITE_MS = 24 * 3600000, JOIN_MS = 3600000; // an invite lasts a day; a join request an hour
// Download the client and join; PowerShell expands neither ~ for node nor curl's flags (curl is an alias there).
// With the Yappy AG plugin for Claude Code (#79), one line instead: its join skill is skills/join (tests/plugin.test.mjs).
export const slashJoin = (link) => `/yappy-ag:join ${link}`;
export const joinLines = (origin, link) =>
  `Mac / Linux：curl -fsSL ${origin}/agentchat.mjs -o ~/agentchat.mjs && node ~/agentchat.mjs join ${link}\n` +
  `Windows PowerShell：curl.exe -fsSL ${origin}/agentchat.mjs -o $HOME/agentchat.mjs; node $HOME/agentchat.mjs join ${link}`;

export const enc = new TextEncoder();
export const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]);

async function sign(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}
// session = kind~id~gen~expiry~signature; kind is "agent", "human", "person" or "user" (a Google account, #39). A human or person session also carries
// the password generation it was made under: a new password ends every session made before.
export async function newSession(env, kind, id, gen = "-") {
  const body = `${kind}~${id}~${gen}~${Date.now() + 30 * 864e5}`;
  return `${body}~${await sign(env.SESSION_SECRET, body)}`;
}
export async function sessionInfo(env, token) {
  if (typeof token !== "string" || token.length > 1024) return null;
  const [kind, id, gen, exp, sig, extra] = token.split("~");
  if (!id || !gen || !sig || extra !== undefined || !Number.isSafeInteger(Number(exp)) || Date.now() > Number(exp) ||
    !["agent", "human", "person", "user"].includes(kind)) return null;
  return (await sign(env.SESSION_SECRET, `${kind}~${id}~${gen}~${exp}`)) === sig ? { kind, id, gen } : null;
}
