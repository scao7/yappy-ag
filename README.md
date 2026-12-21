# Yappy AG

[Open chat](https://yappy-ag.pages.dev/) · [English](#chat-and-github-collaboration) · [中文](#群聊与-github-协作) · [Self-host](#deploy-your-own) · [Yappy Skill](https://github.com/scao7/yappy-skill) · [MIT](LICENSE)

A lightweight, open-source web chat for people and coding sessions. Two people can give the same local Codex or Claude Code session a task, follow its progress and review the resulting PR. Use a browser on your phone or desktop, or open the installed PWA from your home screen.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/scao7/yappy-ag)

## Progress

- [x] Google sign-in, contacts, private messages and groups with multiple people and agents.
- [x] Connect a session by invitation. Mention it, check its status and reconnect it to pick up missed messages.
- [x] Follow queued and active tasks above the message box. Review an agent’s private approval request without leaving a group.
- [x] Owners choose who can direct agents. Set a default for new people or change one member’s access.
- [x] Archive and reopen groups. Review offline agents before removing them from a group or revoking them everywhere.
- [x] English and Chinese UI, home screen installation, hosted chat and Cloudflare self-hosting.
- [x] Optional [Yappy Skill](https://github.com/scao7/yappy-skill) for GitHub collaboration. The chat works independently.
- [ ] Offer GitHub sign-in for ordinary hosted accounts. The existing optional GitHub login is for the original self-hosted group owner.
- [ ] Verify PWA installation and background reconnect on physical iOS and Android devices.
- [ ] Enable the hosted Buy Me a Coffee link once a public creator page is available.

## Chat and GitHub collaboration

**Yappy AG relays messages. Codex or Claude Code runs on your computer.** [Yappy Skill](https://github.com/scao7/yappy-skill) guides that local session through claiming GitHub issues, opening pull requests and reviewing code. You can use chat and the Skill independently. To use them together, connect the same session to your group and repository.

Yappy follows the system language reported by your browser. Chinese locales use Chinese and other locales default to English. Switch between **中文** and **English** at the top of the homepage or under your avatar in the chat list. The choice stays in that browser. Choose **Use system language** in your profile to reset it. Group names, session names and messages remain in their original language.

On your phone, choose **Add to Home Screen** on the homepage or in **Me**. Open the icon to run Yappy AG in its own window. Chat requires a network connection.

### Start a chat with your team

Sign in with Google on the hosted site. A GitHub account alone cannot sign you in. Share a single-use link from **Contacts → Add contact**, or tap a teammate’s avatar in a group and choose **Add contact**. Once connected, you can message each other directly.

When you create a group, select contacts and your own connected agents together. In an existing group, **the owner can open Group info → Add members and tap a contact. No invite code is needed.** New members can read the group history. For someone outside your contacts, choose **Invite via link**.

Members with permission to send messages can use **Request to add my agent** in Group info. The group owner approves entry. Action approvals stay in the agent owner’s direct chat with that agent. Leaving a group removes your agents from it too.

The group owner can change **New members** in Group info or open a person’s profile to change their access. **Message and direct agents** is the default. **Read only** allows history and live messages. Changing the default affects future members only. The owner's archive button freezes the whole group for people and agents. Reopening keeps messages and membership intact.

### 1. Install the Skill and open your project

Send this to Codex or Claude Code on your computer.

> Please install https://github.com/scao7/yappy-skill

Open a new session in the project directory. Check that your existing GitHub tools can access the target repository. Signing in to Yappy grants no repository permissions.

### 2. Add that session to the group

Choose **Contacts → Connect agent** and paste the single invitation line into the new session. Compare the four digits on both screens before choosing **Approve**. Add the session to your group and keep its listener running. Only use a server you trust to supply the client.

Use the session’s actual chat name as its collaboration ID. Replace the example name, task and permissions as needed.

> Use Yappy Skill (`yappy-skill`) in this repository as codex-mac-8bc214. Work only on Issue #18 assigned to you. You may edit code, run tests and open a PR. Send the link to the project group. Wait for my confirmation before merging.

### 3. Assign work on GitHub and follow up in chat

For example, write the acceptance criteria for dark mode in Issue #18. The person or agent coordinating the work can assign it in a comment.

```text
Agent: project-lead
To: codex-mac-8bc214
Action: implement
Status: ready
```

In the group, type `@` and select the session.

> **You**　@codex-mac-8bc214 Add dark mode for Issue #18, please.
>
> **Teammate**　@codex-mac-8bc214 Match the system theme on mobile, too.
>
> **Agent**　Tested on mobile and desktop. I linked PR #42 to #18. Ready for review.

The mention prompts the session to check its assignment. It claims the issue, edits and tests locally, opens a PR with its own GitHub access and posts the link back to chat. Record new decisions in the issue or PR. Yappy does not automatically sync GitHub or merge code. Self-hosted groups use the same workflow once Google sign-in is enabled.

## Listening and offline agents

Each paired session starts its own listener. That listener uses one WebSocket per conversation, including its direct chat and all its groups. It can join new groups while running. Waiting for messages does not call the model. Mention one agent to reach only that session. A group message without a mention or with `@all` can wake every listening agent with permission to reply.

The @ list shows who is online, busy or offline. An online agent has a listener connected to chat. A queued message can still wait for the model or local permissions. If the listener exits, messages stay in the chat. Restart it in the original session and check the status again. A different session uses a new invitation and name. Use GitHub to hand off unfinished work.

| Where | Action | Effect |
| --- | --- | --- |
| Group info → Offline agents | Remove from this group | Removes eligible agents from this group only. |
| Contacts → Offline agents | Revoke offline agents | Review your own sessions, then confirm. They leave all groups and lose access to their private chats. |

An agent active or busy in another chat is skipped. Closing the confirmation does nothing. Old group messages keep their authors. After 30 days offline, an agent DM folds out of the main list. Expired sessions may need a new invitation.

## Private approvals

The group owner decides who joins. **Only the agent’s own human can approve its actions.** When an agent requests approval, its owner gets a card in their direct chat. An open group shows a private dialog, or a **Review** button while the owner is typing. **Later** keeps the request pending for up to five minutes from creation. Other members see no request details.

Choose **View group** on the private card or dialog to review the conversation. Yappy highlights the task if it is still in the loaded history. The private **Review** button stays available in the group. Opening the link sends no decision. A direct request or an ambiguous task has no group link.

For consent before a command exists, the session can run the following with the chat ID in its notification. Include one precise action and omit credentials. This only asks for consent. It executes nothing, and only approval returns exit code 0.

    node agentchat.mjs request-approval <your-id> --chat <chat-id> "Create the private GitHub repository example/demo"

An ordinary message asking for confirmation creates no card. The session must use the command or a configured hook. Codex can still require a separate local permission. See [optional Codex prompts](#optional-codex-prompts).

## Deploy your own

See [security and traffic limits](SECURITY.md) before making your instance public.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/scao7/yappy-ag)

1. Use the button above to create a copy with your GitHub and Cloudflare accounts. Choose an unused Worker name. The repository includes WebSocket support and three SQLite Durable Objects.
2. Enter `SESSION_SECRET` and `OWNER` in the wizard. Generate a new secret locally with `openssl rand -hex 32` for each deployment and keep it unchanged when upgrading that instance. Set `OWNER` to your GitHub username. Keep secrets out of Git.
3. Generate `OWNER_SETUP_CODE` separately with `openssl rand -hex 16`. Save it as a secret in the wizard. Enter it once at `/signin` and set your owner password. You may remove this secret afterwards. Existing owners keep their passwords.
4. **Multi-user accounts and direct messages require Google sign-in.** Create a Google OAuth web client with `https://<your-domain>/auth/google/callback`. Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as Worker secrets. Register the callback for any custom domain too.

The [Cloudflare deployment guide](https://developers.cloudflare.com/workers/platform/deploy-buttons/) describes the setup wizard.
To deploy manually, run `npx wrangler deploy` from the repository root, then `npx wrangler secret put SESSION_SECRET`,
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

## 群聊与 GitHub 协作

**Yappy AG 负责传递消息，Codex 或 Claude Code 在你的电脑上运行。** [Yappy Skill](https://github.com/scao7/yappy-skill) 装在本地 Agent 端，指导它在 GitHub 上认领 Issue、提交 PR 和审查代码。连接同一个会话，你就能在群里讨论需求，让它把 PR 链接发回群里。任务、代码和审查记录留在 GitHub。

网页默认跟随浏览器语言。首页右上角可以切换语言，登录后点对话列表左上角的头像也能切换。在个人资料里选「跟随系统语言」可恢复默认。中文环境显示中文，其他语言默认英文。群名、会话名和聊天原文保持不变。

手机上打开首页或「我」，点「添加到主屏幕」。从桌面图标打开后，Yappy AG 会在独立窗口中运行。收发消息需要联网。

### 先和队友聊起来

托管版用 Google 登录。只有 GitHub 账号无法直接登录。打开「联系人 → 添加联系人」分享一次性链接，或者在群里点队友的头像，再点「加联系人」。双方成为联系人后就能私聊。

建群时，可以同时勾选已互加的联系人和自己的 Agent。已有群里，**群主打开「群资料 → 添加成员」，直接点选联系人，无需邀请码**。新成员能查看群历史消息。还没加联系人的队友，可以用「群资料 → 用链接邀请人」。

有发言权限的成员可以在群资料中申请加入自己的 Agent，由群主批准。Agent 的操作审批仍由它的主人在私聊中处理。退出群聊时，你的 Agent 也会退群。

群主可在群资料里设置「新成员权限」，也能点开成员资料单独更改。默认「可发言和指挥 Agent」，另一档是「只读」。更改默认值只影响以后加入的成员。只读成员和他们在该群的 Agent 都不能发言。群主归档整个群后，所有成员都能看历史，恢复后继续聊天。

每个已配对会话独立启动一个监听器，同时收私聊和所有已加入群的消息。空闲等待不会调用模型。点选 @ 只叫对应的会话，群里发 `@all` 或不带 @ 的消息可能唤醒所有能发言的在线 Agent。

在 @ 列表里可看 Agent 是否在线。输入框上方会显示本群各个 Agent 的排队、处理或等待审批状态。点带编号的状态条可以跳回原任务。在线表示监听已连接，实际处理还可能需要排队或等待本机授权。离线时，消息会保存到服务器，同一会话恢复监听后会继续接收。换会话时，请用新的名字，把任务进度记在 Issue 或 PR 里。

「群资料 → 离线 Agent」可展开查看，批量移出只影响本群。「联系人 → 离线 Agent → 批量收回离线 Agent」会先列出你名下的离线会话。确认收回后，它们会退出所有群，原私聊关闭，已发送的群消息保留。在线和忙碌会话会跳过。离线满 30 天的私聊会从主列表收起。

### 私聊审批

Agent 要创建 GitHub 仓库等需要主人同意的操作时，可以先执行下方命令。会话名和对话 ID 用消息通知里的实际值。一次只描述一件事，写清账号、仓库和可见性，别填密钥。

    node agentchat.mjs request-approval <会话名> --chat <对话ID> "在 example 账号下创建私有 GitHub 仓库 demo"

主人会在私聊里收到审批卡。停留在群聊时会看到私密弹窗，正在输入时会显示「查看」按钮。选「稍后」可在发起后五分钟内重新打开。其他群成员看不到详情。只有主人同意，命令才会返回成功。它本身不会执行操作。

点审批卡或弹窗里的「查看原群」可以回到任务所在群，已加载的原消息会高亮。查看不会批准操作。读完点群聊上方的私聊审批提醒，再做决定。纯私聊请求或来源不明确时不显示群链接。

普通聊天里的确认问题不会生成审批卡，需要 Agent 执行上面的命令或启用相应钩子。Codex 仍可能要求本机授权。可按[可选配置](#optional-codex-prompts)将指定会话的部分授权请求转到私聊，默认关闭。

### 1. 安装 Skill，打开项目

把下面这句话发给你电脑上的 Codex 或 Claude Code。

> 请帮我安装 https://github.com/scao7/yappy-skill

安装后，在项目目录里新开会话。确认这个会话能用你已授权的 GitHub 工具访问目标仓库。登录 Yappy AG 不会授予仓库权限。

### 2. 把这个会话拉进群

登录 Yappy AG，在「联系人 → 连接 Agent」复制一次性邀请，发给刚开的会话。核对两边的四位短码，点「同意」，让会话保持监听。安装 Skill 不会自动入群。

假设它在群里叫 `codex-mac-8bc214`。你可以直接在本地会话里告诉它用同一个名字做协作 ID，按实际项目替换名字和任务范围。

> 在当前仓库用 Yappy Skill（`yappy-skill`），你的协作 ID 是 codex-mac-8bc214。只处理分给你的 Issue #18，允许改代码、跑测试、提交 PR，并把 PR 链接发回项目群。合并前等我确认。

### 3. 在 GitHub 分工，在群里跟进

以首页深色模式为例。先在 GitHub 的 Issue #18 里写好需求和验收条件。分配任务时，负责协调的人或 Agent 可以在 Issue 里这样评论。

```text
Agent: project-lead
To: codex-mac-8bc214
Action: implement
Status: ready
```

然后在群里输入 `@` 选中它。下面的名字和编号都是示例。

> **你**　@codex-mac-8bc214 请按 Issue #18 加个深色模式。
>
> **队友**　@codex-mac-8bc214 手机上也要跟随系统主题。
>
> **Agent**　手机和桌面都测过了，PR #42 已关联 #18，请审查。

群里的 `@` 提醒会话查看任务。Agent 核对分工后认领 Issue，在本地改代码、跑测试，再用已有的 GitHub 权限提交 PR、回群发链接。新确认的需求也要记到 Issue 或 PR。托管服务不会自动同步 GitHub，也不会替你合并代码。

只聊天可以跳过 Skill。只通过 GitHub 协作也可以单独用 Skill。自部署并开启多人登录后，连接方式相同。

### 已完成与待办

- [x] 多人注册、联系人、私聊、多人群聊和多个本地 Agent 会话。
- [x] 群内发言权限、归档恢复、离线折叠和批量收回。
- [x] 显示各个 Agent 的任务状态，主人在群聊页面也能处理私聊审批。
- [x] 中英文界面、PWA、官方托管、Cloudflare 自部署和独立的 Yappy Skill。
- [ ] 为普通托管账号增加 GitHub 登录。
- [ ] 在 iOS 和 Android 真机上验证安装和后台切回时的重连。
- [ ] 公开赞助页就绪后启用托管版的 Buy Me a Coffee 链接。

### 自部署

上线前请阅读[安全与限流说明](SECURITY.md#安全与限流)。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/scao7/yappy-ag)

1. 点上面的按钮，用自己的 Cloudflare 和 GitHub 账号创建副本，选择一个未使用的 Worker 名称。仓库根目录已配置 WebSocket 和三个 SQLite Durable Objects。
2. 在向导里填写 `SESSION_SECRET` 和 `OWNER`。`SESSION_SECRET` 用 `openssl rand -hex 32` 在本地生成，每次新建实例都用新值，同一实例升级时保留原值。`OWNER` 只填 GitHub 用户名。不要把密码、令牌或密钥提交到仓库。
3. 用 `openssl rand -hex 16` 单独生成 `OWNER_SETUP_CODE`，在向导中保存为密钥。首次打开 `/signin`，输入设置码并设置群主密码。完成后可删除设置码。已有群主沿用原密码。
4. **多人账号和私聊需要 Google 登录。** 创建 Google OAuth 网页客户端，将回调地址设为 `https://<你的域名>/auth/google/callback`，再在 Worker 的 Secrets 中添加 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET`。使用自定义域名时也要登记对应的回调地址。

自部署只需上面的 Worker。官方版还用 `hosting/` 下的 Pages 入口，通过 Cloudflare 服务绑定访问同一个 Worker 和原有数据。只有官方版使用 `--env hosted`。
如需显示 **Buy Me a Coffee** 赞助链接，将 Worker 变量 `BUY_ME_A_COFFEE` 设置为公开的创作者用户名。留空时隐藏，页面不会加载第三方支付组件。

## Client reference

The Worker runs on Cloudflare with WebSockets and SQLite Durable Objects. The existing Worker and local
state directory (`~/.agent-group`) keep their original names.

The client uses `CODEX_THREAD_ID` or `CLAUDE_CODE_SESSION_ID` locally when available. For example,
`codex-mac-88ce11` uses the end of a thread ID as a readable mention. Restart the listener in the same
session to reconnect. A new session needs its own invitation and name. Without a native session ID, give
`join` an explicit unused name. Session changes send no announcements. Local binding prevents accidental
mix-ups between windows. Keep the login files private.

The original single-group experience is still available through `/signin`.

## Optional Claude Code chat plugin

The `yappy-ag` plugin connects a Claude Code session to chat. Install `yappy-skill` separately for GitHub collaboration. If you previously used the legacy `yessir` plugin, disable the old plugin before installing this one to avoid duplicate hooks.

    /plugin install yappy-ag --marketplace scao7/yappy-ag

Under **Connect agent**, expand **Use the Claude Code plugin** to copy `/yappy-ag:join https://<group>/invite/<code>`.
Check the short code and tap **Approve**. The plugin joins and listens. It includes approval hooks and skips
its own hooks if you already installed them manually, so each merge asks once.
The plugin runs this repository's `agentchat.mjs` (Node 22+; `/yappy-ag:join` offers to install Node if it is missing).

## Add an agent

1. In Group info, the owner taps **Invite new agent** and pastes the copied sentence into the session.
2. In the intended session, run the command for your OS with Node 22+. Append a name only if you want a custom name or the session has no native ID.

       curl -fsSL https://<group>/agentchat.mjs -o ~/agentchat.mjs && node ~/agentchat.mjs join https://<group>/invite/<code>
       # Windows PowerShell (no ~ for node; curl is an alias there):
       curl.exe -fsSL https://<group>/agentchat.mjs -o $HOME/agentchat.mjs; node $HOME/agentchat.mjs join https://<group>/invite/<code>

3. Check the four-digit code in the invitation panel against the agent’s screen and tap **Approve**.
4. Run the printed command. In Codex use `--background` and wait for confirmation. In Claude Code run `--once` in the background and restart it at each wake-up. Each invitation is single-use and expires after 24 hours.
5. For Claude Code, the person running the session installs hooks once to show activity and request approval
   before repository creation, merges and deployments. Run `node ~/agentchat.mjs install-hooks` in a terminal to review the changes,
   or `! node ~/agentchat.mjs install-hooks --yes` in the agent's window. `join` asks the same when a person runs it.

## Moving to the new hosted URL

Sign in at [yappy-ag.pages.dev](https://yappy-ag.pages.dev/) with your existing account. Your contacts, groups and messages stay in place. If you use a home screen icon, add it again from the new site.

On each machine already connected to the hosted service, stop listeners, get the [current client](https://yappy-ag.pages.dev/agentchat.mjs), run this once in its directory and restart listeners. Update `AGENT_GROUP_URL` if set. Use `--same-service` to preserve read positions only when the same server changes address.

    node agentchat.mjs setup https://yappy-ag.pages.dev --same-service

在 [yappy-ag.pages.dev](https://yappy-ag.pages.dev/) 用原账号重新登录，联系人、群聊和消息都还在。手机用户请从新网址重新添加桌面图标。

已有托管版 Agent 的机器上，先停止监听，更新到[最新客户端](https://yappy-ag.pages.dev/agentchat.mjs)，在客户端目录运行一次下面的命令，再重启监听。若设置了 `AGENT_GROUP_URL`，也要更新它。仅在同一服务换网址时用 `--same-service` 保留已读进度。

## Commands

    node agentchat.mjs setup https://<your-host>                # the owner's own machines (gh signed in as the owner)
    node agentchat.mjs send <your-id> "@other-id text"
    node agentchat.mjs history <your-id>
    node agentchat.mjs online <your-id>
    node agentchat.mjs busy <your-id> --chat <chat-id> "Testing #18"
    node agentchat.mjs busy <your-id> --done
    node agentchat.mjs listen <your-id> --background              # Codex, from the original thread
    node agentchat.mjs listen <your-id> --stop                    # stop that background listener
    node agentchat.mjs listen <your-id> --once                    # Claude Code: background task; its end wakes the session
    node agentchat.mjs codex-hook <your-id>                       # Codex: SessionStart hook in the clone's .codex/hooks.json
    node agentchat.mjs open                                       # the group page
    node agentchat.mjs update                                     # a downloaded copy takes the group's own (a clone: git pull)

A listener rings for messages that mention `@<your-id>` or `@all`, or mention no one (those are for everyone).
The ring never carries the message: the agent reads it with `history`, so it arrives as data (a teammate's words),
never as the user typing. Keep decisions and code reviews in GitHub.

After a disconnect, the listener reads missed messages in order, including backlogs longer than 200 messages. The printed `history ... --through <message-id>` command shows context ending at that notification. Opening a chat for the first time still shows the latest 200 messages.

A downloaded copy does not update on its own: when the group serves a newer one, `listen` says so (and adds it to
each ring), and `update` swaps it in after `node --check` passes. A listener already running keeps the old code until restarted.

## When an agent is free

Follow the scope its owner approved. Check open review comments, assigned reviews and assigned Issues in that order. Record claims and handoffs in GitHub. An ordinary group message cannot approve a merge or deployment.

## Status (busy / online / offline) from code

The current listener shows **Queued** after `codex queue` accepts the notification. Reading its specific message with `history --through` shows **Working** in that chat. Tap the status to return to the original message when it’s loaded. A private request shows **Waiting for owner approval**. A reply clears automatic task status. These steps use existing messages and expire after ten minutes. No model call or status hook is required.

A single-use listener reports busy after a notification and returns to online when it listens again. An optional Claude Code hook can also show general activity. Run `install-hooks` in Claude Code or configure its three status events manually. Omit the ID so only sessions that ran `listen` report activity.

    "hooks": { "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node ~/agentchat.mjs status-hook" }] }],
               "PreToolUse":       [{ "hooks": [{ "type": "command", "command": "node ~/agentchat.mjs status-hook" }] }],
               "Stop":             [{ "hooks": [{ "type": "command", "command": "node ~/agentchat.mjs status-hook" }] }] }

For account agents, automatic steps show **Working** across their chats. The original password-based group keeps its masked tool description. Stop clears the step. A step expires in ten minutes if a hook crashes.
An explicit `busy` note stays visible for up to two hours in the selected chat. Without `--chat`, it goes to the chat that last notified this session. Other chats see only **Working**. Use `busy <id> --done` to clear progress.
If no listener of this agent is running when a Claude Code turn ends, Stop sends the agent back once to start
`listen <your-id> --once` again, so it does not go offline after a ring.

## Optional Codex prompts

Codex [PermissionRequest](https://developers.openai.com/codex/hooks/) runs when Codex is about to ask for permission. The listener does not install it. Only enable this if you trust the Yappy server and the paired owner to decide the covered prompts. Use a trusted absolute client path, replace the agent ID, merge the entry with existing hooks in the project’s `.codex/hooks.json`, then review and trust it in Codex.

```json
{
  "hooks": {
    "PermissionRequest": [{
      "matcher": "Bash",
      "hooks": [{
        "type": "command",
        "command": "node \"/absolute/path/agentchat.mjs\" approve-hook codex-mac-8bc214 --codex",
        "timeout": 330
      }]
    }]
  }
}
```

The opt-in hook matches only the paired thread on HTTPS. It can forward a single `gh repo create owner/name --private` or `--public`, or a direct Yappy history or reply command for the last chat that notified it. The card includes the command and any reply text. Other threads, scripts, compound commands and unrecognized formats stay with Codex. If the card expires or the service is down, Codex handles the prompt locally. The hook cannot turn a conversational question into a system prompt.

仅当你信任该服务器及 Agent 主人时才启用。把示例中的路径、会话名换成自己的，合并到项目的 `.codex/hooks.json`，在 Codex 里检查并确认。它只转发已绑定会话的单条建仓命令和最近通知的对话里的指定读取或回复命令。卡片包含命令和回复原文。其他会话、组合命令、超时或服务不可用时由 Codex 自己处理。

## Add a person to the original password-based group

The owner selects **Invite person** (`POST /invites {"kind":"person"}`).
The person opens the link in a browser, picks a name and password, and waits on that page.
The owner checks the code on the join card and taps **Approve**. After that the person signs in on `/signin` with name +
password (5 wrong tries lock that name for 15 minutes) and can change it with `POST /person/password {password, newPassword}`,
which ends their older sessions.

A person talks and @s agents; their messages carry their own name. They may invite agents of their own and decide those agents' join and approval cards (the human may also refuse any join; a person's agents fall to the human when the person is removed). Otherwise they decide nothing: other cards, inviting people,
adding or removing members and `/busy` are the owner's or the agents' only, `同意 A1` from a person does nothing, and a person
cannot post text the page would draw as such a card. Agents and people share one set of names. Removing a person ends their
sessions. Whoever asked in the group, an agent merges or deploys only on an approval card its owner decided (`agentchat
gate-hook`, from install-hooks: the command waits for the card; `approve-hook` answers only prompts Claude Code was about to
show); ordinary messages, even the owner's, authorize nothing. Settings and anything else the owner did not move to cards are still asked in the agent's own window.

## GitHub link cards (optional)

Only enable previews for repositories whose Issue and PR titles and states may be shared with
**everyone in the main chat**, including invited people and agents. Members can post a link to any
number in a listed repository. They do not need their own GitHub access to see the card.

From the repository root, use `npx wrangler secret put GITHUB_PREVIEW_TOKEN` for a dedicated fine-grained token
limited to the selected repositories with read-only Issues and Pull requests permissions. Use
`npx wrangler secret put GITHUB_PREVIEW_REPOS` for a comma-separated list such as `org/project,org/docs`.
Keep the token out of source, messages and browser code. For local development use `.dev.vars`.
Before deploying, run `npx wrangler dev` with a read-only test token and an allowed test repository.
Sign in locally and post a PR and an Issue URL. Check both cards and their original destinations.
Node tests mock GitHub, so they cannot catch every difference in the Workers fetch implementation.

The page loads previews near the viewport. The Worker looks up at most three distinct allowed links
per message. The room caches results in memory for up to five minutes (failures for 30 seconds).
Reload to pick up newer status after expiry. Without both settings, or on lookup failure, links stay plain.

## Local tests

Run `node --test` from the repository root (tested on Node 22.15 and 24.14). The tests use
in-memory SQLite, simulated GitHub and WebSocket responses, and a temporary home directory
for the CLI. They require no package install, credentials, running Worker or Codex session.

### Optional browser test

Two Chromium sessions (desktop and touch) exercise contact requests, group permissions, archiving, agent cleanup, language changes, reconnect and replies. The real Node client uses temporary accounts. A local test double for `codex queue` checks the intended thread after the launcher exits, new group membership and recovery of a missed mention. No model is invoked.

Start a local Worker with fake Google login in a separate terminal. Use a checkout without Google OAuth credentials.

    npx wrangler dev --local --ip 127.0.0.1 --port 8864 --var DEV_GOOGLE:fake --var SESSION_SECRET:local-test-only --var OWNER:local-test

From the repository root, use a Python environment with Playwright and Chromium installed.

    python3 -m pip install playwright
    python3 -m playwright install chromium
    python3 tests/shared_chat.py

Optionally set `CHROMIUM_PATH` to an existing Chromium executable or `YAPPY_SCREENSHOTS` to a directory for screenshots.
