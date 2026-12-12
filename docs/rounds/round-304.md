# 第三百零四轮：计划提交照 Claude 收一版（对话卡片、可滚动、分体下拉）

用户 2026-12-12 对着第三百零三轮的计划面板继续提：

1. 「ui 和 ux 还是很烂，完全不符合 claude 的风格。而且那三个按钮也点不了。」
2. 附 Claude 的两张截图：计划窗格收起时，对话里仍有一张 `Claude proposed a plan` 卡片，卡片里能直接读计划；按钮是 `Reject / Revise… / Accept / Accept and use auto mode`，最后一个带下拉。
3. 「卡片还是太大了，按钮也太宽了，显得很臃肿。」
4. 「还可以点击展开看，不点击展开直接在里面往下滑也可以看。」
5. 「这里的字没有位于鼠标停留时候的阴影的正中间。」

## 做的

- 计划从右侧栏的三项按钮改成 **对话里的提案卡**（`#zq-plan-card`，类名 `zq-plan-proposal`，避开参考计划页已有的 `.zq-plan-card`）：
  - 头部 `AI 提出了一个计划` + `打开计划`；
  - 标题从计划 Markdown 的第一个标题取；
  - 计划正文在卡片里，**不展开也能在卡片内往下滚**；右边默认收起，点 `打开计划` 才展开右侧 Plan 窗格，右侧也有收起按钮；
  - 卡片最大宽度 540、最大高度 `min(62vh,460px)`，正文滚动、按钮固定在底部；
  - 4 个动作：`拒绝`（本机时才有，等同停止这一轮）、`继续改计划`、`接受`（ask）、`接受并使用自动模式`（auto）；按钮只占内容宽度，一行排开；
  - 自动模式是分体按钮：主按钮直接 auto，右边箭头拉出 **接受并逐步确认 / 接受并使用自动模式** 两项，菜单向上弹出、行内文字垂直居中；外面点一下或 Esc 收起；
  - 颜色用比页面亮一层的 `--zq-card-soft`，去掉提案卡阴影；主按钮是很轻的上下渐变，hover 再亮一档；卡片用 `zqFadeIn` 淡入，菜单用 `zqPullUp`。
- 右侧 Plan 窗格：正文用 `zq-plan-prose`（Claude 的标题 / 节标题 / 正文 / 代码 chip 字号），面板占满右栏，计划在时隐藏下面的「文件」；计划窗格打开时卡片正文隐藏，收起时卡片正文出现。
- 点不动：计划卡片、右侧栏都记住 `data-decision-run`；`currentDecision()` 在切换对话后找不到时按这个 run 找回视图；答案提交 15 秒没有回音自动解锁；卡片里始终有 `拒绝` / `data-decision-cancel` 的出口。右侧栏里不再放会跟底部按钮抢横排的动作。
- 静态资源缓存令牌：`20261212-r303` → `20261212-r304`。

## 判据

- `session-scope-check.js`：计划弹出时右侧和提案卡都在；提案卡有标题、`打开计划`、下拉；旧宿主只有两项时会给出四项动作；切走两处都收。
- `AiComposerTest.计划面板照Claude`：卡片类、可滚动正文、打开时隐藏正文、全宽按钮、分体按钮 / 下拉、实心方块停止键。
- `IconSetTest` / `DesignTokensTest` / `InlineStyleRatchetTest` / `StaticAssetCacheTokenTest` 全绿。
- 真实浏览器预览逐帧看过：卡片 540、按钮紧凑、下拉打开时菜单在按钮上方、菜单文字垂直居中、右侧收起时卡片内容可滚。

## 发布

- `origin/master` = `3936cc99`；后端/网页已部署（2026-12-12 22:10 左右重启）；`/api/harness/meta` 的 `cliLatest` 仍是 1.4.6；`/api/desktop/downloads` 的 macOS 仍是 2.0.6。
- 线上已核对：`dashboard.html` / `service-worker.js` 是 `20261212-r304`；`#zq-plan-card`、`data-plan-more`、`zq-plan-mode-menu`、`.zq-plan-proposal{...max-width:540px`、`.zq-plan-mode{...align-items:center` 都在新资源里。

## 还没做的

- 这一轮只改网页静态层；桌面应用 2.0.6 里已有计划等待的停止信号，加载到新页面后就有这套 UI，不用再重打应用；打开卡死的旧窗口要先强制退出再重开。
- Windows 仍是 1.7.1；它的页面同样会加载到新 UI，但本机代码助手的停止信号仍要等 Windows 包更新。
