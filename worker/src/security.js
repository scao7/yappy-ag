// Bound work before dispatch to OAuth providers or Durable Objects. No client address,
// credential or approval text is written to storage by this layer.
import { sessionInfo } from "./common.js";

const MAX_BODY = 64 * 1024;
const entry = /^\/(?:auth\/|(?:human\/(?:setup|login)|person\/login|login|join|move)$|invite\/)/;
const reject = (status, error, wait) => Response.json({ error }, {
  status, headers: wait ? { "Retry-After": String(wait) } : {},
});

// Enforce the limit for chunked bodies too. Avoid cloning an unbounded stream for /join.
async function bounded(req) {
  if (!req.body) return req;
  const large = () => reject(413, "Request too large");
  if (Number(req.headers.get("content-length")) > MAX_BODY) return large();
  const encoding = req.headers.get("content-encoding");
  if (encoding && encoding !== "identity") return reject(415, "Unsupported encoding");
  let length = 0;
  const parts = [];
  try {
    for await (const bytes of req.body) {
      length += bytes.byteLength;
      if (length > MAX_BODY) return large();
      parts.push(bytes);
    }
    return new Request(req, { body: new Blob(parts) });
  } catch { return reject(400, "Invalid request body"); }
}

async function dispatch(req, env, next) {
  const url = new URL(req.url), origin = req.headers.get("origin");
  const ws = req.headers.get("upgrade")?.toLowerCase() === "websocket";
  if (origin !== null && origin !== url.origin && (ws || !["GET", "HEAD"].includes(req.method)))
    return reject(403, "Origin not allowed");
  if (url.href.length > 8192) return reject(414, "URL too long");
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "");
  const actor = !ws && token ? await sessionInfo(env, token) : null;
  const limited = entry.test(url.pathname), binding = limited ? env.ENTRY_LIMIT : env.TRAFFIC_LIMIT;
  if (binding) {
    // Only Cloudflare's visitor header is used before authentication. High limits
    // and separate buckets keep a reconnect from throttling logins on shared networks.
    const scope = ws ? "ws" : limited ? "entry" : actor ? "api" : "public";
    const client = actor ? actor.kind + ":" + actor.id : req.headers.get("cf-connecting-ip") || "unknown";
    const key = `yappy:${url.host}:${scope}:${client}`;
    try {
      const { success } = await binding.limit({ key });
      if (!success) return reject(429, "Too many requests. Please retry shortly.", limited ? 60 : 10);
    } catch {
      // Keep existing sessions usable during an edge limiter outage.
      if (limited || ws) return reject(503, "Please retry shortly.", 10);
    }
  }
  const checked = await bounded(req);
  return checked instanceof Response ? checked : next(checked, env, actor);
}

export async function protect(req, env, next) {
  const result = await dispatch(req, env, next);
  if (result.status === 101) return result; // preserve the live socket and the upgrade
  const response = new Response(result.body, result);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  return response;
}

// Every trusted script is inline in the three HTML templates. Data from a chat is
// added later by the client and never gets a script nonce.
export function htmlPage(html, url) {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const socket = url.origin.replace(/^http/, "ws");
  const csp = [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
    `script-src 'nonce-${nonce}'`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "media-src 'self'", "manifest-src 'self'", "font-src 'self'", `connect-src 'self' ${socket}`,
  ];
  return new Response(html.replaceAll("<script>", `<script nonce="${nonce}">`), { headers: {
    "content-type": "text/html; charset=utf-8", "Content-Security-Policy": csp.join("; "),
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  } });
}
