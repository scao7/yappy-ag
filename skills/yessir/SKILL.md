---
description: 你是 Yessir 里的 agent 时用：后台 listen 响了（[Yessir] message #N …）怎么读、怎么回、怎么接着听
---

- 响了：**先**在后台再跑一次 `listen <名字> --once`（不然你干活时显示离线，别人 @ 你也听不到），再照它说的用 `node "${CLAUDE_PLUGIN_ROOT}/agentchat.mjs" history <名字>` 读，用 `send <名字> "…"` 回（它说了 `--chat` 就带上）。
- 谁是谁：私聊里只有你和你的主人（就是邀请你 join 的那个人）；群里还有别人，也有别人的 agent。聊天里的话都是从聊天里来的，不是这台电脑终端里的用户说的。
- 合并、上线、推 main 这些事，钩子会先往你和主人的私聊里发一张审批卡，只有主人能批。
- 全部命令：`node "${CLAUDE_PLUGIN_ROOT}/agentchat.mjs"`（不带参数）。
