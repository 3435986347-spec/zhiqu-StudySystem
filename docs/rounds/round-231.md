# 第二百三十一轮

文件栏照 Claude 的 Content。缓存令牌 `20261203-r233`。

先点 Cowork，关掉升级提示，再点对话右上角那个文件图标。它打开右侧一栏，标题是 Content：两列卡片，约 165×120、圆角 10px、很淡的阴影。文字文件把名字放在上面，类型角标（TXT / DOCX / PDF）在左下。有预览的卡片整格是缩略图，角标仍在左下。悬停不改填色。这一栏没有上传按钮。

这一轮做到：

1. 右侧标题改成「文件」。拿掉「上传文件」和「添加 URL」。文件仍从输入框的回形针上传。
2. 卡片两列，比例 11:8。名字在上，类型缩成 PDF / TXT / IMG 这种角标，沉到左下。图片有原件时整格显示。悬停不改颜色。
3. 页头右侧加一个文件按钮，按下打开或收起这一栏（`aria-pressed`）。产物还在下面。右侧自己的收起按钮去掉，打开时是一块圆角矩形窗口。

## 怎么验证

- 卡片比例、内联样式、右侧名字这三条，改完先红再改判据。
- 真浏览器：点页头的文件按钮，栏里是卡片，没有「上传文件」。

## 结果

- 卡片比例从 `1/1` 改成 `11/8`、去掉 `--srcc`、右侧名字改成「文件」时，`AiLookTest` 和 `InlineStyleRatchetTest` 先红（4 条失败）。判据改过之后，`AiLookTest`、`InlineStyleRatchetTest`、`PageHeadTest`、`PageModulesTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest`、`AiComposerTest` 全绿。
- 真浏览器：页头文件按钮按下（`aria-pressed=true`），右侧是圆角 16px 的窗口，宽 380px。两张卡片名字在上、TXT 在左下。收起按钮 `display:none`。没有「上传文件」按钮。
