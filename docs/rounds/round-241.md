# 第二百四十一轮

AI 助手的步骤摘要展开：那一行留在原位，只有下方详情向下淡开。缓存令牌 `20261204-r250`。

用户给了「更新了任务清单」展开 / 收起的两张截图，要求和 Claude 的手感一样：简短的向下淡开动画，摘要那一行保持不变。

## 原因和改动

- 原来的原生 `<details>` 一次显示整块内容，没有详情动效；`keepPinned` 的 ResizeObserver 看到消息长高，在 `chatFollow=true` 时又把对话滚到底部，摘要随之上移。浏览器基线逐帧复现上移约 190px。
- 点击前先暂停底部跟随；动画期间关闭聊天区的原生滚动锚定，不让程序滚动恢复自动跟随。摘要 DOM、文字和样式不重画，只保留箭头的开合反馈。
- 用 `.zq-trace-reveal` 单独包住摘要下面的详情。展开 180ms：高度从 0 增至内容高度，透明度 0 → 1，向下舒展 4px；收起 160ms 反向，结束后解除固定高度。总摘要和单步详情共用这套交互。
- 快速连点从当前进度反向，旧动画的迟到回调不能覆盖最新选择。立即记下目标展开状态，关闭动画结束后才关原生 `open`；SSE 重画前先收口，不把正关闭的那块误记成展开。
- 单步详情仍先填入或懒加载再量高度；减少动态效果或不支持 Web Animations 时即时开合。所有 HTML、Service Worker 和 CLAUDE.md 的缓存令牌同步更新。

## 验证

- 新的 `trace-fold-motion-check.js` 直接运行发布模块，10 组行为检查通过；新增判据先见 `AssertionError` 再绿，包括手动展开暂停跟随、摘要不重画、快速反向、关闭期间原生 toggle、懒加载、SSE 重画、减少动效和滚动恢复。
- `TraceStepsRenderingTest`、`PageSwitchSmoothnessTest`、`PageModulesTest`、`StaticAssetCacheTokenTest`：JDK 17 上 21 条通过，零跳过；原有 `trace-steps-check.js` 的 14 组渲染检查通过，未放宽旧断言。
- 文档索引、设计令牌、内联样式约束另 13 条通过，合计 34 条 Maven 检查通过；`CLAUDE.md` 保持 200 行，`git diff --check` 通过。
- Chrome 本机隔离页面加载产品 CSS / JS，以真实点击与 requestAnimationFrame 逐帧取样：打开 24 帧、收起 21 帧，摘要 top 始终为 550.59375px，文字、字体、字重、颜色、背景、高度和 DOM 身份全程一致。详情展开高度 0 → 200.188px、透明度 0 → 1、Y 位移 −4 → 0；浏览器实际动画时长为 180 / 160ms。0 / 50.1 / 102.9ms 连点三次、内部思考步骤、减少动态效果也通过，无浏览器错误或警告。原始数据和截图在本次会话的 visualizations 目录及 `/tmp/zhiqu-r241-*.json`，可读汇总为 `/tmp/zhiqu-r241-browser-report.md`。
- 无窗口 WKWebView 确认样式、WAAPI 插值、反向切换、自然高度恢复与减少动效分支兼容。该模式的页面为 hidden，700ms 后 rAF 仍未回调，不能算自然播放逐帧验收；补充检查明确用手动 WAAPI 时间线采样，记录在 `/tmp/zhiqu-wk-trace-seek-results.json`。未启动真实桌面应用或访问账号。

源码已更新，未部署到线上。
