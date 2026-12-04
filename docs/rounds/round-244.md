# 第二百四十四轮

左侧文件夹开合时，标题按钮和列表不再左右移动。缓存令牌 `20261204-r253`。

用户截图指出左侧文件夹点开后整列变窄。此前固定滚动槽只处理了聊天区；左侧对话面板本身是另一个独立滚动层，展开很多记录后也会从不溢出变为溢出。

## 原因与修复

实际 `setupPanels` 初始化完成后，左栏外宽为 218px。文件夹收起时不需要滚动条，clientWidth=217；展开后经典滚动条占 10px，clientWidth=207。「新对话」与收起按钮向左移动 10px，文件夹行右缘和宽度也减少 10px。

只给 AI 左侧、尚未收成竖条的面板预留单边槽：`overflow-y:scroll!important;scrollbar-gutter:stable`。`!important` 用于覆盖公共折叠面板原有的 `overflow-y:auto!important`；不支持 gutter 时由常驻 scroll 保底。选择器排除 `.zq-collapsed`，44px 竖条仍用原有 hidden；右侧产物栏和 Wiki 面板不匹配本条规则。

## 验证

- 使用实际 HTML / CSS / `zhiqu-ui.js`，由真实 `setupPanels` 初始化；经典占位滚动条下先见红：折叠时 scrollHeight=clientHeight=813，展开 scrollHeight=2482，按钮和列表横移 10px。原始数据 `/tmp/zhiqu-side-folder-red.json`。
- 修复后真实 Chrome 的 5 轮开合、211 帧中，左栏 clientWidth 恒为 207，标题、新对话 / 收起按钮、文件夹 / 对话行及正文和输入区的横向指标全程不变。整栏另收放 3 轮，44px 竖条、图标位置与原 CSS 一致；AI 右侧产物栏和真实 Wiki 控制组计算样式一致。
- 100 次可信原生文件夹点击，连续取 201 帧并在每次点击后另取样，左右坐标、宽度均为 0 漂移；浏览器错误和警告均为 0。数据 `/tmp/zhiqu-side-folder-{red,green,stress}.json`，独立可重跑断言 `/tmp/zhiqu-side-folder-assert.py`，报告 `/tmp/zhiqu-side-folder-report.md`；主 agent 另行运行断言脚本通过，并查看实际截图。
- 无窗口 WKWebView 对同一页面作几何检查：原 CSS clientWidth 为 217 → 207 → 217，修复后恒 207，按钮和行横移为 0。竖条仍为 44px、gutter 为 auto、overflow 为 hidden，图标位置不变；右侧产物和 Wiki 对照不变。显式忽略 gutter 声明模拟不支持时，scroll 回退也保持稳定；未宣称测试过实际旧版 WK 或自然播放帧。记录 `/tmp/zhiqu-wk-sidebar-*.json`，断言 `/tmp/zhiqu-wk-sidebar-assert.py`。
- 面板交互、面板高度、手机布局、缓存令牌、文档索引、设计令牌及内联样式相关 Maven 检查 29 条全部通过，Failures / Errors / Skipped 均为 0；`git diff --check` 通过。日志 `/tmp/zhiqu-r244-tests.log`。

所有 HTML、Service Worker 和 CLAUDE.md 的缓存令牌同步更新。只改静态样式，未部署上线。
