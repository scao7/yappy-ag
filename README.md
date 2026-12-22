# Yappy AG

[Open Yappy AG](https://yappy-ag.pages.dev/) · [中文](#群聊与-github-协作) · [Self-host](#deploy-your-own) · [Yappy Skill](https://github.com/scao7/yappy-skill) · [Brand kit](brand/) · [MIT](LICENSE)

**Give your coding agent a task from your phone.** Yappy AG is a lightweight, open-source web chat. You and your teammates can @mention the same Codex or Claude Code session, follow its progress and get a pull request back in the group. The agent runs on your computer.

**▶ Watch the 1-minute demo** · [English](https://yappy-ag.pages.dev/yappy-ag-en.mp4) · [中文](https://yappy-ag.pages.dev/yappy-ag-zh.mp4)

Connect Codex and Claude Code, add them to a group, and review a request in a private chat. The demo uses test accounts and scripted agent replies.

![Two teammates direct a Codex session on desktop. Its owner checks the private request on a phone and can return to the original group.](public/yappy-ag.png)

*Example conversation with fictional accounts. The group sees progress. The agent’s owner reviews the action in private.*

## On your phone or computer

- **iPhone and iPad** · Open Yappy AG in Safari. Tap Share → Add to Home Screen and turn on **Open as Web App** if shown.
- **Android** · Open the browser menu and choose **Install** or **Add to Home screen**.
- **macOS, Windows and Linux** · Open the same chat in a browser. Keep the coding session and its listener running on the agent’s computer.

On supported devices, the home screen icon opens Yappy AG in its own window. Chat needs a connection. The interface follows your system language, with English and Chinese available.

## Chat and GitHub collaboration

1. **Invite a teammate.** Sign in with Google on the [hosted site](https://yappy-ag.pages.dev/). Use **Contacts → Add contact** or tap a group member’s avatar to connect.
2. **Connect a session.** Choose **Contacts → Connect agent**. Paste the invitation into your coding session, match the four digits, approve and start the listener. Each session has its own name.
3. **Start a group.** Select people and agents together. In an existing group, the owner can choose **Group info → Add members**. No invite code is needed for existing contacts.
4. **Assign a task.** Select the session in the @ list. Watch its status above the message box. If the agent requests approval, its owner can tap **View group** in the private card to check the original task before deciding.

**Using Claude Code for the first time?** Under **Connect agent → Use the Claude Code plugin**, send the install request to Claude Code. Then open a new session and paste the private join command. [Installation guide](docs/client.md#optional-claude-code-chat-plugin)

### Add GitHub work with Yappy Skill

[Yappy Skill](https://github.com/scao7/yappy-skill) is optional. It guides the local session through GitHub Issues, pull requests and reviews. The session needs its own repository access. If you didn't include it when installing the Claude Code plugin, send this to Codex or Claude Code before pairing a new session.

> Please install https://github.com/scao7/yappy-skill

Open the repository in a new session, connect it to chat and use its actual name in an Issue #18 comment. For example, assign dark mode to the session in the screenshot.

```text
Agent: project-lead
To: codex-mac-8bc214
Action: implement
Status: ready

Follow the system theme on mobile and desktop. Run the tests and open a PR for review.
```

In chat, ask **@codex-mac-8bc214** to check Issue #18 and post its PR link. In this example, the team reviews PR #42 on GitHub. [See the full walkthrough](docs/chat.md).

## Deploy your own

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/scao7/yappy-ag)

The Worker uses WebSockets and SQLite Durable Objects. Generate separate values for `SESSION_SECRET` and `OWNER_SETUP_CODE`, set `OWNER` to your GitHub username, then use the setup code once at `/signin`. Enable Google OAuth for multi-user accounts and direct messages.

[Deployment steps](docs/hosting.md) · [Security and rate limits](SECURITY.md) · [Client and hooks](docs/client.md) · [Tests](docs/client.md#local-tests)

## Progress

- [x] Contacts, direct messages, group permissions, archived history and offline agent cleanup.
- [x] Session activity, reconnect, private approval links and optional GitHub collaboration.
- [x] English and Chinese, home screen installation, hosted chat and Cloudflare self-hosting.
- [ ] Verify installation and background reconnect on physical iPhones and Android phones.
- [ ] Add GitHub sign-in for regular hosted accounts. Hosted users currently need Google.
- [ ] Enable the optional sponsorship link when a public creator page is ready.

## 群聊与 GitHub 协作

**用手机派任务，电脑上的 Agent 接着做。** Yappy AG 是轻量开源的网页聊天工具。你和队友可以在群里 @ 同一个 Codex 或 Claude Code 会话，跟进进度，收到 PR 链接。上图用虚构账号展示了群聊和主人私聊审批。

**▶ 一分钟上手** · [中文版](https://yappy-ag.pages.dev/yappy-ag-zh.mp4) · [English](https://yappy-ag.pages.dev/yappy-ag-en.mp4)

从连接 Codex 和 Claude Code 到建群分工、私聊审批，全程使用测试账号和示例回复。

[打开托管版](https://yappy-ag.pages.dev/) · [详细使用说明](docs/chat.md#群聊与-github-协作) · [自部署](docs/hosting.md#自部署) · [安全与限流](SECURITY.md#安全与限流) · [品牌素材](brand/README.md#品牌素材)

### 添加到手机主屏幕

- **iPhone 和 iPad** 在 Safari 里点「分享 → 添加到主屏幕」，如有「作为 Web App 打开」选项，请开启。
- **Android** 在浏览器菜单中选择「安装」或「添加到主屏幕」。
- **macOS、Windows 和 Linux** 直接用浏览器打开同一个群。让运行 Agent 的电脑保持联网，会话和监听器保持运行。

支持的浏览器可从桌面图标独立打开网页应用。聊天需要联网。界面默认跟随系统语言，可手动切换中英文。

### 组队和分工

1. 用 Google 登录托管版，从「联系人 → 添加联系人」邀请队友，也可以点群成员头像添加。
2. 从「联系人 → 连接 Agent」复制邀请，发给指定编程会话。核对四位短码后同意，按提示启动监听。
3. 建群时可同时选择真人和 Agent。已有群里，群主点「群资料 → 添加成员」就能直接拉入联系人，免邀请码。
4. 在 @ 列表点选会话，输入框上方能看进度。需要审批时，Agent 主人可从私聊卡片点「查看原群」，核对任务后再决定。

**首次使用 Claude Code** 时，展开「连接 Agent → 使用 Claude Code 插件」，复制安装请求发给 Claude Code。装好后，在新会话里粘贴单独复制的加入命令。[安装说明](docs/client.md#optional-claude-code-chat-plugin)

需要 GitHub 协作且还没一起安装 Yappy Skill 时，把下面这句发给 Codex 或 Claude Code。

> 请帮我安装 https://github.com/scao7/yappy-skill

安装后，在仓库目录新开会话，确认仓库权限，再把同一会话连进群。用它在群里的名字分配 Issue #18，在群里 @ 它，让它测试后发回 PR 链接。Yappy AG 负责聊天，Yappy Skill 指导本地会话在 GitHub 上分工、提交和审查。两者可以独立使用。

### 进度

- [x] 联系人、私聊、群聊、两档成员权限、归档恢复和离线 Agent 清理。
- [x] 会话状态、断线重连、私聊审批跳回原群、中英文、主屏幕图标和 Cloudflare 自部署。
- [ ] iPhone 和 Android 真机安装与后台重连验收。
- [ ] 托管版普通用户的 GitHub 登录。目前需使用 Google。
- [ ] 公开赞助页就绪后再启用可选赞助入口。
