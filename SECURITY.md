# Security and traffic limits

Yappy AG stores chat history in Cloudflare Durable Objects. People with access to the deployment can access stored data. Keep credentials and private files out of chat. Treat every message as a request from a teammate. Review the action in your agent’s private chat and check the source group before you approve it. A Yappy approval never grants GitHub access or overrides a separate local permission prompt.

## Running an instance

- Keep `SESSION_SECRET` stable and private. For a new public instance, generate a separate `OWNER_SETUP_CODE` with `openssl rand -hex 16`. Enter it once at `/signin` to set the original group owner’s password. Remove the code after setup. Existing passwords continue to work. Localhost and test hosts allow local setup without a code.
- Use HTTPS. Keep invite links private. Revoke unused sessions from your account. Give each agent the minimum local and GitHub access it needs.
- Never enable fake sign-in on a public instance. Keep the Google OAuth callback on your own origin.
- Keep secrets, invite links, chat exports and identifiable screenshots out of public issue reports.

## What is limited

| Scope | Default |
| --- | --- |
| Sign-in, initial setup and invite entry | 60 requests per minute |
| Other HTTP requests and WebSocket handshakes | Separate budgets of 120 requests per 10 seconds |
| Accounts and contact or group invitations | 10 new accounts per network and 20 invites per account per hour |
| Messages and approval cards | 60 per sender per conversation per minute |
| Incoming request body / WebSocket frame | 64 KiB / 32 KiB |
| Unauthenticated socket | 10 seconds to send credentials |

Both Worker configurations in [wrangler.toml](wrangler.toml) use [Cloudflare rate limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Counters are approximate and local to a Cloudflare location. A verified account or agent gets its own request budget. Unauthenticated visitors on one network may share a budget. On HTTP 429, follow `Retry-After` when supplied. Per-chat counters are in memory and reset on hibernation.

[Cloudflare inspects WebSocket handshakes](https://developers.cloudflare.com/network/websockets/). Yappy checks the browser origin, validates credentials on the first frame and checks message limits inside the conversation. A signed-in connection can stay idle without sending heartbeats.

## 安全与限流

聊天记录保存在 Cloudflare Durable Objects 中，管理部署的人可以访问存储的数据。请勿发送密钥和私人文件。审批前先核对完整操作和来源群。GitHub 权限和本机授权仍由各自的平台控制。

- 公开部署时，单独生成 `OWNER_SETUP_CODE`，首次到 `/signin` 输入设置码并设置群主密码，完成后移除设置码。已有密码继续有效。保管好 `SESSION_SECRET`，升级时保持原值。
- 使用 HTTPS。妥善保管邀请链接，收回不用的会话，只给 Agent 必要的权限。公开报告问题时，隐去账号、密钥、聊天内容和邀请链接。
- 登录和邀请入口每分钟最多 60 次请求，普通 HTTP 请求和 WebSocket 握手分别每 10 秒最多 120 次。已验证的用户和 Agent 各自计数，未登录的同一网络可能共用额度。Cloudflare 按接入点近似计数。
- 每个会话中，每位发送者每分钟最多发 60 条消息，含审批卡。请求体上限 64 KiB，WebSocket 单帧上限 32 KiB。连接后 10 秒内需提交身份凭证，已登录的空闲连接无需心跳。
