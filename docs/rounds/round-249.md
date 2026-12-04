# 第二百四十九轮

对照Claude的动作短句，替换网页和桌面应用的等待输出灰字。缓存令牌 `20261204-r259`。

## 实现

只读查看Claude现有过程行（判断、整理与调整具体内容的短句），未向Claude发消息。共用页面根据真实SSE / 桌面trace显示正在读取哪个文件、运行哪条命令、修改什么；进入下一命令立即切换，正文流入切为撰写回复，结束移除灰行。没有实际步骤时显示处理中；取消等模型与等待秒数，不随机轮换或按时间伪造进度。错误、截断说明及完成后的过程记录保留。

重放使用实际trace终态ok，防止旧running把已完成步骤倒退；补齐旧terminal详情保留当前阶段。正文和思考增量未超出快照时不覆盖当前动作，避免重连时跳回已执行的旧阶段。每条消息保有自己的状态，切对话不串；桌面与网页共用步骤合并和气泡渲染。

## 验证

真实模块活动16项、旧错误/截断/XSS气泡检查全绿。修前模块4个重放用例明确AssertionError/0Errors；原等待提示副本也被新断言判红。真实chunked SSE Chrome11项全过：处理中→读a.js→运行npm test→下一命令mvn test→撰写→done灰行消失，另测切换聊天后无旧流污染。报告 `/tmp/zhiqu-local-chat-delete-browser/activity-report.json`。

首页AI浅深两张宣传图用公开示例、当前实际页面与本地API fixture重新拍摄，均2048×1280、WebP q80；无联网按钮，plan与当前侧栏/文件卡一致。使用headless Chrome，未开Snapshot窗口、未接触真实账号或生产。父agent已查看最终两图；证据 `/tmp/zhiqu-local-chat-delete-browser/gallery-report.json`。

最终删除收尾修复和缓存令牌r259更新后，再跑ChatRowDeleteTest、StaticAssetCacheTokenTest、LiveActivityRenderingTest、NewChatDraftTest：9项、0失败、0错误、0跳过；其中本机/云端删除JS12组和当前动作JS16组实际执行。`git diff --check`通过。

完整回归暴露几处旧夹具缺口：计划草稿缺document绑定、WebKit将待办当成旧trace-step、native测试默认读真实家目录、全局错误监听仍钉旧单行源码、沙箱把主动固定的cat分页器误判为继承。只适配测试，保留/加强原有效行为与安全断言。旧Chrome测试仍测一次性截图，但真实预览早已改用常驻PreviewSession；对未改HEAD也复现同一失败后，测试改走当前真实LocalTools.previewPage，全部错误/行号/Promise/console/标题/画面/可见文字断言保留，10项全绿，未改产品实现、播放速度或等待值。完整Maven `mvn -o clean test -Dzhiqu.skipDockerTests=true`：1595项、0失败、0错误、273项显式跳过（含Docker集成），BUILD SUCCESS。删除收尾与缓存更新后的专项结果见第二百四十九轮。
