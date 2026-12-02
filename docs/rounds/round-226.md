# 第二百二十六轮

让人打开就想接着用：对话区不要上面一句、下面一大片空白；看板不要用一排黑的 0 和「没有安排」把人劝退。缓存令牌 `20261203-r226`。

## 要做什么

1. 聊天记录到了、一条消息都没有时，`#zq-chat` 加上 `is-empty`，空状态在对话区里垂直居中。示例从一整列左对齐的按钮改成居中、可换行的句子。没有模型时的那句改短，入口还在。能触发计划的那句示例原样留着。
2. 输入框的占位从快捷键说明改成「今天想先处理什么？」。发送的快捷键仍在发送按钮的提示里。
3. 输入框聚焦时，边框之外再加一圈很淡的环。
4. 今天的清单是空的、四象限里还有待办：写「今天的日程还空着，四象限里还有 N 件可以排进来」。别的日子、以及今天真的什么都没有，说法不变。
5. 看板上的 0 和 0/0 用次要文字色，不再和有数字时一样黑。

## 怎么验证

- `dashboard-check.js`：`looseCount = 2` 且今天清单为空时出现「四象限里还有 2 件」；清掉之后回到「今天暂时没有安排」。先把 `todayBlank` 改成永远返回旧句子，这条红。
- `MainFlowWalkthroughTest`、`AiComposerTest`、`DashboardLookTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest`、`DesignTokensTest`。
- 真浏览器：硬刷新 AI 助手，空状态在对话区中间、示例是居中的句子、占位是「今天想先处理什么？」；看板今天的清单指出四象限里的待办，四个 0 是淡的。

## 结果

- `dashboard-check.js`：`todayBlank` 改回永远说「今天暂时没有安排」时，新判据红；恢复后 ALL-GREEN。
- `DashboardLookTest`、`MainFlowWalkthroughTest`、`AiComposerTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest`、`DesignTokensTest`、`PageSwitchSmoothnessTest`、`InlineStyleRatchetTest`、`PageModulesTest`：51 条过。
- 真浏览器硬刷新：空状态在对话区中间，占位是「今天想先处理什么？」，聚焦是外框一圈淡环；看板四个 0 是淡的，今天写「今天的日程还空着，四象限里还有 2 件可以排进来」。
