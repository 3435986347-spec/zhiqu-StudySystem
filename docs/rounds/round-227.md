# 第二百二十七轮

使用手感：点下去要有回应，聚焦不要在已经有外框的输入里再画一个矩形。缓存令牌 `20261203-r227`。

思考档位和代码档位的英文名字（instant、close、plan、manual、auto）是先前定下的，斜杠命令也认这些字，这一轮不改。

## 要做什么

1. 主按钮、幽灵按钮、发送、侧栏、日历一天、分段、任务状态，按下时有一点位移或底色。系统开了减少动态效果时，位移取消。
2. 任务页搜索框：外框在聚焦时变色，里面的输入不再套全站 `input:focus` 的光环。
3. 侧栏每一项从 32px 加到 36px。任务状态胶囊从 22px 加到 26px。
4. 看板上「今天」的每一行，鼠标停上去有一层很淡的底。

## 怎么验证

- `TasksLookTest`：删掉 `.zq-search input:focus{box-shadow:none;}` 时变红，放回去绿。
- `DesignTokensTest`、`PageSwitchSmoothnessTest`、`InlineStyleRatchetTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest`。
- 真浏览器：任务页点进搜索框，里面没有第二圈；点「新建任务」、侧栏、看板上的一天，按下有回应；今天的一行停上去有底。

## 结果

- `TasksLookTest`：搜索框聚焦规则改回全站光环时，新判据红；放回去后 `TasksLookTest`、`DesignTokensTest`、`PageSwitchSmoothnessTest`、`InlineStyleRatchetTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest`、`DashboardLookTest` 通过。
- 真浏览器：搜索框只有外框；按住「新建任务」下移 1px，取消后仍是 2 条；点周二格子边框变深；侧栏「任务」「看板」点了就亮。
