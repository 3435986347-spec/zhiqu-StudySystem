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

- CLI：`agent.test.js` 新增「plan 档即使有沙箱也不给 shell」，`code-host.test.js` 新增「可写档硬调 exit_plan_mode 只回一句这一档不给、不结束循环」；`agent` + `code-host` 共 61 项全绿。
- 前端：`session-scope-check.js` ALL-GREEN。
- Java：`AiComposerTest`（含 plan 等待不转圈、右侧可滚、`applyPlanTier`）、`IconSetTest`、`DesignTokensTest`、`InlineStyleRatchetTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest` 全绿。
- 预览：卡片 540、按钮一行、右侧可滚、菜单文字居中。

## 发布

- `origin/master` = `a7676fb5`；后端/网页已部署（2026-12-12 22:19 左右重启）；`/api/harness/meta` 的 `cliLatest` 仍是 1.4.6；`/api/desktop/downloads` 的 macOS 是 **2.0.7**、sha256 `14adadbb…0cd2`，包里是带 plan 档 no-shell 的 CLI 1.4.6。
- 线上已核对：`dashboard.html` / `service-worker.js` 是 `20261212-r305`；`planWait` / `applyPlanTier` / 「计划等待批准」/ 右栏 `overflow-y:auto` / 正文 `overflow-y:auto` 都在新资源里。
- **服务端补一刀（`04098c05`，23:15 左右再次部署）**：在服务器的 `zhiqu_db` 里找到「计划窗口测试」对话（notebook 50 / conversation 103），runs 55–59 的日志都是 `BusinessException: 问题编号不连续`。原因是 `DecisionPort` 只认 `ask_user` 的 `q1/o1`，而 `exit_plan_mode` 交上来的计划问题是 `plan / auto / ask / revise`，后端把计划问题拒了，宿主收不到答案就结束。现在 `DecisionPort` 单独识别 `plan` 问题：正文最长 200000 字、选项固定 auto/ask/revise（旧宿主少自动档时补上）；新增 `DecisionPortTest` 计划问题用例，`JsCodeAgentTest` / `DecisionTest` 全绿，已部署到线上后端。
- **网页档位没带到服务端（本轮再补，已部署）**：runs 60/61 的 `ai_agent_run.agent_mode` 仍是 AUTO，页面左下角却写着 plan；网页在服务器上改不了本机工作区设置，后端代码循环一直用工作区 effectiveMode。现在页面把 `contextOptions.codeLevel = 左下角档位` 一起发；`CodeWorkspaceAgent.requestedLevel()` 只取「工作区档位 / 页面档位」里较小的那个（页面只能收窄，不能提权），`JsCodeAgent` 用这个档位填宿主 `level`。这样网页切 plan，这一轮宿主就是 plan（exit_plan_mode、计划卡片），接受 auto 后页面档位和下一轮随请求的 `codeLevel` 一起变 EXEC。新增「页面档位只能收窄」判据；令牌 `20261212-r305` → `20261212-r306`；`7d0864c2` 已部署，线上已核对 `codeLevel` 和 r306。

## 还没做的

- Windows 仍是 1.7.1；它的页面会加载新 UI，但本机代码助手的 plan 档 no-shell 要等 Windows 包更新。
- 「循环半路断了」按去掉 plan 档 shell、写清计划提示处理；若再出现，按后端日志里的宿主 stderr 继续查（这一轮没有伪造「已修好」的结论）。
- 「循环半路断了」先按去掉 plan 档 shell、把计划提示写清楚处理；若再出现，按后端日志里宿主 stderr 继续查。
