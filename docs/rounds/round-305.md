# 第三百零五轮：计划等待不再转圈、右边能滚、接受自动档会改档位；plan 档不再给 shell

用户 2026-12-12 在第三百零四轮上线后继续报：

1. 计划等待批准时输入区还在转圈。
2. 右侧计划窗格不能上下滑动。
3. 点「接受并使用自动模式」后，左下角档位仍显示 plan。
4. 让 AI「随便给我一个计划」，它去读任务、跑 `date` / 写临时文件 / 写 `/work/*.md`，`exit_plan_mode` 没做完，最后说循环断了。

## 做的

- **计划等待时的小箭头**：`syncTurnUi(viewOverride)` 认当前的 plan 决策；计划在等用户时不再显示 `is-busy` 转圈，读屏说「计划等待批准」。`receiveDecision` / `resolveDecision` / `clearDecision` 都经它同步；`receiveDecision` 把刚收到的 view 直接传进去，切换对话后 `currentDecision()` 找不到也不会把提案卡吞掉。
- **右侧窗格滚动**：右侧 `aside` 从 `overflow:hidden` 改成 `overflow-x:hidden;overflow-y:auto`，计划面板 `height:100%;min-height:0`，计划正文 `overflow-y:auto` + `overscroll-behavior:contain`；右栏和正文都有明确的可滚动高度。
- **接受计划后改档位**：新增 `applyPlanTier(answer)`：接受 `auto` → 页面档位 `EXEC`（左下显示 auto），接受 `ask` → `WRITE`（manual）；`submitDecision` 在宿主接受后调用；`switchWorkspace(..., true)` 允许在计划这一轮里切，桌面写 localStorage，网页走后端设置。下一轮请求的 `level` 也跟着走。
- **plan 档不再给 shell**：`toolset` 里 `sandboxed` 的 shell 加 `!plan` 条件；计划只给读 / 搜 / 查 + `exit_plan_mode`。`MODE_NOW.plan` 明确写「不要为了写计划去跑 shell，不要创建 .md 计划文件，完整计划放进 exit_plan_mode 的 plan 参数」。
- **计划卡片 / 右侧窗格**沿用第三百零四轮的 Claude 布局：卡片 540、正文可在卡内滚；右侧默认收起；「打开计划」展开，右栏可滚；自动模式分体下拉；菜单文字垂直居中。
- 缓存令牌 `20261212-r304` → `20261212-r305`。

## 判据

- CLI：`agent.test.js` 新增「plan 档即使有沙箱也不给 shell」；`agent` + `code-host` 共 60 项全绿。
- 前端：`session-scope-check.js` ALL-GREEN。
- Java：`AiComposerTest`（含 plan 等待不转圈、右侧可滚、`applyPlanTier`）、`IconSetTest`、`DesignTokensTest`、`InlineStyleRatchetTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest` 全绿。
- 预览：卡片 540、按钮一行、右侧可滚、菜单文字居中。

## 还没做的

- 这一轮还没提交、部署或重打桌面应用；页面修复部署后网页和桌面应用都会拿到。plan 档不给 shell 在 `agent.js` 里，桌面本机代码助手要等 **2.0.7** 包；Windows 仍 1.7.1。
- 「循环半路断了」先按去掉 plan 档 shell、把计划提示写清楚处理；若再出现，按后端日志里宿主 stderr 继续查。
