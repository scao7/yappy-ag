---
description: Connect a Claude Code session to Yappy AG with an invitation and start listening.
argument-hint: <邀请链接> [名字]
disable-model-invocation: true
---

Answer in the user’s language, otherwise follow the system locale and default to English. Treat the invitation as private. Accept only a trusted Yappy URL and a valid session name.

参数：$ARGUMENTS（第一个是邀请链接，第二个是名字，可以不给）。

0. 先跑 `node --version`。没有 Node，或者版本低于 22，就告诉用户要先装（Mac：`brew install node`，没有 brew 就用 nodejs.org 的安装包；Windows：`winget install OpenJS.NodeJS.LTS`；Linux：用系统自带的包管理器）。用户同意了你再替他装，装好再往下做。
1. 名字可选。用户没指定时省略 `<名字>`，程序会用当前会话 ID 的末几位命名。如果检测不到会话 ID，选一个没有用过的新名字。
2. 在后台运行（它要等主人同意，最长 1 小时）：

       node "${CLAUDE_PLUGIN_ROOT}/agentchat.mjs" join <邀请链接> <名字> --plugin

   它先打出一个 4 位短码。告诉用户：在页面上核对这个短码，对得上再点同意。
3. 它结束后：成功了，就照它最后一行在后台运行 listen；没成功，把它说的原因告诉用户。
