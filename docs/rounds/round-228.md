# 第二百二十八轮

照 Claude 的公开页逐帧看悬停，再把同样的缓出用到自己的控件上。缓存令牌 `20261203-r228`。

对照页是 `https://claude.com/product/overview`（`claude.ai` 是登录墙）。Login 的字色用 `cubic-bezier(.19,1,.22,1)` 走了大约 0.5 秒；Try Claude 的外圈大约 0.2 秒长出来，填充不动；列表项只是不透明度缓出。

## 要做什么

1. 侧栏悬停：字色加深，底只铺一半，0.32 秒缓出。选中项仍是整块底。
2. 主按钮悬停：填充略深，同时长出一圈 3px 的淡环，0.2 秒缓出。
3. 幽灵按钮、分段、芯片、发送、日历、今天的一行、任务行、图标按钮，底色和字色都走同一条缓出曲线，不再 0.12 秒切过去。
4. 系统开了减少动态效果时，这些过渡关掉。按下的 1px 位移仍立刻发生，减少动态时取消。

## 怎么验证

- `PageSwitchSmoothnessTest`：把侧栏改回 `.12s ease` 时变红。
- `AiComposerTest`、`DesignTokensTest`、`TasksLookTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest`。
- 真浏览器逐帧：侧栏一项从淡到深，主按钮的圈慢慢出现。

## 结果

- 侧栏过渡改回 `.12s ease` 时 `PageSwitchSmoothnessTest` 变红；放回去后该类、`AiComposerTest`、`DesignTokensTest`、`TasksLookTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest` 通过。
- 真浏览器逐帧：侧栏「任务」字色从 `rgb(82,82,91)` 缓到 `rgb(24,24,27)`，底只有约 3% 的灰，0.32 秒，没有整块突然铺上。「新建任务」填充停在 `rgb(24,24,27)`，外圈从 0 长到 3px，大约 0.2 秒。
