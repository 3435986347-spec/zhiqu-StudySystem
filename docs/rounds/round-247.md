# 第二百四十七轮

移除档位菜单的close选项。缓存令牌 `20261204-r259`。

菜单与 `/mode` 帮助、补全只显示plan/manual/auto，键盘在三项间循环。旧OFF设置仍关闭，只显示「未开启」，初始HTML也不闪close；不自动提升权限。旧手输 `/mode close` 保留兼容。

工作区22组和斜杠命令行为检查全绿；旧菜单/补全额外OFF选项负对照均明确断言失败。真实Chrome6项验证三项菜单、键盘循环/确认、OFF旧状态仍disabled。报告 `/tmp/zhiqu-local-chat-delete-browser/mode-report.json`。完整Maven `mvn -o clean test -Dzhiqu.skipDockerTests=true`：1595项、0失败、0错误、273项显式跳过（含Docker集成），BUILD SUCCESS。删除收尾与缓存更新后的专项结果见第二百四十九轮。
