# Deploy Yappy AG to Cloudflare

[Overview](../README.md) · [中文](#自部署) · [Security](../SECURITY.md)

## Deploy your own

See [security and traffic limits](../SECURITY.md) before making your instance public.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/scao7/yappy-ag)

1. Use the button above to create a copy with your GitHub and Cloudflare accounts. Choose an unused Worker name. The repository includes WebSocket support and three SQLite Durable Object classes. The deployment provisions the rate limits configured in `wrangler.toml`.
2. Enter `SESSION_SECRET` and `OWNER` in the wizard. Generate a new secret locally with `openssl rand -hex 32` for each deployment and keep it unchanged when upgrading that instance. Set `OWNER` to your GitHub username. Keep secrets out of Git.
3. Generate `OWNER_SETUP_CODE` separately with `openssl rand -hex 16`. Save it as a secret in the wizard. Enter it once at `/signin` and set your owner password. You may remove this secret afterwards. Existing owners keep their passwords.
4. **Multi-user accounts and direct messages require Google sign-in.** Create a Google OAuth web client with `https://<your-domain>/auth/google/callback`. Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as Worker secrets. Register the callback for any custom domain too.

The [Cloudflare deployment guide](https://developers.cloudflare.com/workers/platform/deploy-buttons/) describes the setup wizard.
To deploy manually, run `npx wrangler deploy --env=""` from the repository root, then `npx wrangler secret put SESSION_SECRET`,
`npx wrangler secret put OWNER` and `npx wrangler secret put OWNER_SETUP_CODE`. Use the code at `/signin` once.
Google OAuth enables multi-user accounts and private chats. For optional GitHub owner sign-in, set
`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` with callback `https://<your-worker>/auth/callback`.

For local development, copy `.dev.vars.example` to `.dev.vars` at the repository root and fill in local values.
If you used `worker/.dev.vars` before, move it to the root. The shared service name in `wrangler.toml`
is unchanged. Keep your existing Worker name and Durable Object bindings when upgrading.

For a custom domain, add a `routes` entry with `custom_domain = true` to wrangler.toml, and add the new
`/auth/.../callback` addresses to your OAuth apps.

### Official hosting

Self-hosting needs only the Worker above. The official site uses the Pages entry in `hosting/` and a service binding to the original Worker and its data. Reserve `--env hosted` for this deployment. Before disabling direct access, register and verify the Pages Google callback and test the binding.

    (cd hosting && npx wrangler pages deploy pages --project-name yappy-ag --branch master)
    npx wrangler deploy --env hosted --keep-vars

### Optional sponsorship

To show a **Buy Me a Coffee** link, set the Worker variable `BUY_ME_A_COFFEE` to your public creator handle.
Leave it unset to hide the link. The link opens the creator page directly. Yappy loads no payment widget.

## 自部署

上线前请阅读[安全与限流说明](../SECURITY.md#安全与限流)。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/scao7/yappy-ag)

1. 点上面的按钮，用自己的 Cloudflare 和 GitHub 账号创建副本，选择一个未使用的 Worker 名称。仓库根目录已配置 WebSocket、三个 SQLite Durable Object 类和请求限流。
2. 在向导里填写 `SESSION_SECRET` 和 `OWNER`。`SESSION_SECRET` 用 `openssl rand -hex 32` 在本地生成，每次新建实例都用新值，同一实例升级时保留原值。`OWNER` 只填 GitHub 用户名。不要把密码、令牌或密钥提交到仓库。
3. 用 `openssl rand -hex 16` 单独生成 `OWNER_SETUP_CODE`，在向导中保存为密钥。首次打开 `/signin`，输入设置码并设置群主密码。完成后可删除设置码。已有群主沿用原密码。
4. **多人账号和私聊需要 Google 登录。** 创建 Google OAuth 网页客户端，将回调地址设为 `https://<你的域名>/auth/google/callback`，再在 Worker 的 Secrets 中添加 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET`。使用自定义域名时也要登记对应的回调地址。

自部署只需上面的 Worker。官方版还用 `hosting/` 下的 Pages 入口，通过 Cloudflare 服务绑定访问同一个 Worker 和原有数据。只有官方版使用 `--env hosted`。
如需显示 **Buy Me a Coffee** 赞助链接，将 Worker 变量 `BUY_ME_A_COFFEE` 设置为公开的创作者用户名。留空时隐藏，页面不会加载第三方支付组件。
