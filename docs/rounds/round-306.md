# 第三百零六轮：计划卡放进对话流，整张卡跟着对话滚

用户 2026-12-14 报：调用 `exit_plan_mode` 之后，计划没有从侧边展开时，提案卡占住输入框上方一大块，上面的对话虽然还能滚，但只剩很小的可见范围。要照 Claude：计划整张卡跟着对话一起往下滚，卡里的正文也能自己滚。

## 做的

- `#zq-plan-card` 从「对话滚动区外的固定卡」挪进 `#zq-chat` 的滚动区：整张卡是对话里的最后一项，和消息一起上下滚；卡片自身仍有 `max-height`，正文 `overflow:auto`，卡内照样能滚。
- `renderAiMessages()` 重建消息列表时先留住计划卡的引用，`innerHTML` 重建完再把它放回末尾 —— 否则一次历史刷新 / 流式重画就会把卡从 DOM 里清掉。
- 计划第一次到达时 `scrollIntoView({block:'nearest'})`，把卡（至少按钮那一端）带到可见范围；`view.planRevealed` 保证提交中重画不会反复把人拽走。
- 输入区上方不再留固定卡的位置，对话区拿回完整高度。

## 判据

- `AiComposerTest` 新增：`#zq-plan-card` 必须在 `#zq-chat` 的滚动区里；`renderAiMessages` 必须在重建消息后把计划卡放回对话末尾。
- 样式表里计划卡正文仍可滚（`overflow:auto`），右侧计划窗格仍可滚。
- 先用扰动把新判据打红，再恢复跑绿。

## 结果

- 两处扰动都见过红：删掉 `host.appendChild(planCard)` 时判据红在「重建消息时没有把计划卡留下再放回滚动区」；把卡片挪回 `#zq-chat` 外面时红在「计划提案卡不在 #zq-chat 的滚动区里」。恢复后 `AiComposerTest` 17 项全绿。
- 相关前端 / 静态判据：`StaticAssetCacheTokenTest`、`ChatRowDeleteTest`（含 `session-scope-check`）、`InlineStyleRatchetTest`、`DesignTokensTest`、`IconSetTest`、`FrontendTokenAndDateTest`、`PageModulesTest`、`ClaudeMdTest`、`TallPanelsTest`、`AiLookTest`、`DesktopWebKitLayoutTest`、`HomeLandingTest` 共 69 项全绿。
- 全量 `mvn -o test -Dzhiqu.skipDockerTests=true`：1640 项、2 条失败、273 跳过。两条都不在本次改动的文件里，是 CLI / agent 的 plan 档与只读 shell 判据（`HarnessCliNodeSuiteTest` 5 条 TAP 用例、`JsCodeAgentSandboxTest.只读的档`），与计划卡布局无关；没有为了让全量变绿去动它们。
- WebKit（桌面应用的内核）也量过：卡片同在 `#zq-chat` 里、卡内正文 `overflow` 自己滚，卡底按钮都在；Chromium 里另量了整卡跟着对话上下移动。
- 真 Chromium（Playwright 缓存里的 1255）在发布版 `ai-assistant.html` 骨架上量：卡片 `parentElement.id === 'zq-chat'`；对话区 686px 高、内容 960px 高；卡内正文 252px 可视 / 1033px 内容，`scrollTop` 设为 120 后对话区不动；对话区往上滚 80px，卡片顶端跟着下移 80px（从 313 到 393）——整卡确实随对话流走，不是钉在输入框上方。
- 真 Chromium 逐张看过：卡片到达时还有一截在对话区外；第一次到达滚到可见处，整卡和按钮都在；往上翻，卡跟着往下走。截图只作本轮本地核对，没入库。

## 发布

- 已推送 `origin/master` = `7345cb15`。
- 2026-12-14 跑 `deploy/ubuntu/deploy-from-dev.sh` 部署成功（退出码 0，`zhiqu-backend` / `zhiqu-rag` 都是 active）。
- 线上核对：`ai-assistant.html` 的令牌是 `20261214-r307`，`#zq-plan-card` 在 `#zq-chat` 里；新 JS 里有 `revealPlanCard` / `host.appendChild(planCard)`；`service-worker.js` 是 `zhiqu-shell-v20261214-r307`；`/api/harness/meta` 返回 200。
- 桌面应用不用重打；网页静态资源换令牌后重新加载即可。CLI 没改，没发 npm。
