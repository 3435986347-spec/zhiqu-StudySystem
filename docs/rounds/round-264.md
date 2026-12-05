# 第二百六十四轮

桌面应用 auto 档：文件已经直接写进磁盘了，模型的回答却还在说「草稿…确认后生效」。用户 2026-12-06：为什么还是显示，我开的是 auto 档。

## 为什么

三处连起来：

1. `DraftTools` 构造时总是建一个 `drafts` Map（auto 直写时它只是空着）；
2. `agent.js` 用 `draft: Boolean(ctx.local.drafts)` 决定发哪段环境说明 —— auto 直写时仍然把「改动只生成草稿…确认后才生效」那段发给了模型；
3. 宿主的「对账」只在**一个文件都没写**时才推回；这次真写了（`wrote` 非空），所以「说草稿」没被拦住。

工具结果是对的（会话记录里 18:20:15：「补丁已打上（1 个文件）： ZHIQU.md（+30 -18）」），`ZHIQU.md` 在 02:20 真的改了；错的只是最终回答的说法。

## 做了什么

- `prompt.js`：新增 `directWriteEnvironment`（「改动直接落盘…不要说草稿、不要说确认后生效」），`environmentBlock` 按 `directWrite` 路由。
- `agent.js`：`draft` 改成 `Boolean(ctx.local.drafts) && !ctx.local.directWrite`，并把 `directWrite` 传下去；`isDraft` 也排除直写（步骤摘要不再带「（草稿）」）。
- `host/code-host.js`：对账加一条 —— auto 直写且真写了文件，结论却说「草稿 / 确认后生效」时推回去重说。

## 验证

- **判据先红后绿**：两条新判据（系统提示不许再说草稿；真写了却说成草稿要推回去）在未改实现时红，改完 `desktop-host.test.js` 31 项全绿。
- 命令行全量 `npm test`：1052 项、1027 过、1 失败、24 跳过；唯一失败还是 `windows-direct.test.js` 那条要外网 / 沙箱的环境用例。

## 收口

- 用户 2026-12-06：命令行没有这个问题（它用直接写的工具和命令行那段说明），所以**没有发 npm**。
- 宿主在桌面安装包里：macOS 应用重打成 **1.9.12** 并传到服务器 `data/downloads`（`/api/desktop/downloads` 的 `macos.version` 是 1.9.12、sha256 `7bc8e00f…` 与本机一致）。用户更新桌面应用后才有这个修正。
- 这一轮只动 `zhiqu-cli`（静态资源没碰，缓存令牌不用换；仓库现在的 r271 是第二百六十三轮 Pinglet 那一轮换的）。
