# 第二百四十八轮

修复「只聊天」右侧加号与左面板收起按钮重叠。缓存令牌 `20261204-r259`。

## 原因与修复

静态标题的44px预留没有覆盖动态 `#zq-local-chats > .zq-side-head`。滚动后动态标题进入吸顶收起按钮的高度：Chrome原plus横坐标397–419、collapse401–425，重叠约392px²，点plus中心实际命中收起按钮。

仅对展开的AI左栏动态标题预留32px右侧空间。plus变为365–387，距collapse14px，重叠为0。44px竖条、手机36px页签、固定滚动槽、右侧文件栏与Wiki保持原几何。

## 验证

Chrome100轮、400次可信原生点击（只聊天加号、收起、展开、文件夹开合），0误命中、0JS/UI/Toast/Network错误。Chrome与无窗口WK均测1500/960/780/390/320五宽、各345个可见滚动采样，全部命中plus且重叠0；Wiki和右栏对照不变。

新增 `ChatSidebarLayoutTest` 使用真实HTML/动态sidebar产出/UI/CSS。旧CSS独立JUnit AssertionFailedError maxOverlap=396而预期0；修复后五宽通过，非环境错误。证据 `/tmp/zhiqu-header-java-check/{baseline,current}.log`。完整Maven `mvn -o clean test -Dzhiqu.skipDockerTests=true`：1595项、0失败、0错误、273项显式跳过（含Docker集成），BUILD SUCCESS。删除收尾与缓存更新后的专项结果见第二百四十九轮。
