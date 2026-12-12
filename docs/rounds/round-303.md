# 第三百零三轮：计划等待时停得下来；右侧计划面板照 Claude 收一版

用户 2026-12-12 的反馈（附计划面板截图）：

1. 「桌面应用版不能停下来」——细问后确认是**停止按钮失效**：计划交上来、页面在等批准时，点停止没有反应。
2. 「提交计划页面模仿 claude 的 plan 计划提交计划」——保留右侧栏，把计划面板改成 Claude 的样子。

## 查出来的

- `approvePlan`（`zhiqu-cli/src/agent.js`）在应用版里调 `ctx.decide(...)` 等页面上的计划答案，但**没有把宿主的 AbortSignal 传进去**。
  点停止时 `code-host.js` 的 `onStop` 只 abort 了 `controller`，`ctx.decide` 的 Promise 永远不会回来；
  外壳 5 秒后强杀宿主，看起来就是「停止按钮失效」。
- 计划面板的选项是 `planChoices()` 三项，但旧版宿主 / 模型自己发的计划问题可能只有「每步确认 / 继续改计划」两项；
  面板又和底部按钮共用 `.zq-plan-actions` 的横排，两个选项挤在一行，和 Claude 的竖排不一致。
- 停止键原来用的是 `×`；Claude 的停止键是一个实心方块。

## 做的

- `code-host.js`：建好 `AbortController` 后把 `ctx.signal` 交给宿主；`approvePlan` 调 `ctx.decide(..., { signal: ctx.signal })`。
  计划等待时点停止，`decide` 会以 `cancelled:true` 回来，循环照实收尾，不再等外壳强杀。
- `zhiqu-ui.js` 加 `stop` 图标（实心方块）；`ai-assistant.html` 的 `#zq-stop` 换用它，文案改成「停止这一轮 / 停止」。
- `renderDecision` 的计划分支：
  - 旧宿主只有两项时，`id === 'plan'` 自动补上「开始，全自动（auto）」；
  - 每项前面加序号，正文和说明分成两行；
  - 选项前加一句「准备开始了吗？」；
  - 样式表里 `.zq-plan-panel .zq-plan-actions` 改成 `flex-direction:column`，选项不再横着挤；
  - 计划答案交给本机桥后 15 秒没有回音时自动解锁面板并给出错误提示，本机计划面板另给一个「停止这一轮」的出口，不再把右侧栏永久锁在「提交中」。
- 判据：
  - `code-host.test.js` 新增「计划等待批准时叫停：宿主收到 stop 就收尾，不等人回答」；不传 signal 时这条会挂到 5 秒超时。
  - `session-scope-check.js` 断言计划选项有序号、旧宿主两项会补成三项。
  - `AiComposerTest.计划面板照Claude` 断言竖排、序号、准备提示、停止键是实心方块。

## 测试

- CLI：`code-host.test.js` + `agent.test.js` 59 项全绿（含新增叫停用例）。
- 前端行为：`session-scope-check.js` ALL-GREEN。
- Java：`AiComposerTest` 17、`DesignTokensTest` 6、`IconSetTest` 3、`InlineStyleRatchetTest` 2、`ChatRowDeleteTest` 6，共 34 项全绿；换令牌后这组加 `StaticAssetCacheTokenTest` 仍绿；补上超时 / 停止出口后 `AiComposerTest`、`IconSetTest`、`StaticAssetCacheTokenTest` 22 项仍全绿。
- 静态资源缓存令牌：`20261212-r301b` → `20261212-r303`（所有 HTML 的 `?v=` + `service-worker.js` 的 `ZHIQU_CACHE`）。

## 还没做的

- 本轮只在本地改完、测完；还没提交/推送/部署，也还没重打 macOS 包。计划面板的改动在网页静态资源里，部署后端后网页和桌面应用（加载网站的那一层）就能看到；
  停止信号在 `code-host.js` 里，要让**本机代码助手**用上，还得重打桌面应用（2.0.6）。
- Windows 外壳的改动仍需 Windows 机器；本轮没有碰 Windows。
