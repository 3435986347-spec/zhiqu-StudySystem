# 第二百四十六轮

文件夹内本机聊天三个点菜单补齐真实删除入口。缓存令牌 `20261204-r259`。

## 原因与实现

应用Notebook已有删除，CLI历史原菜单刻意只做本机重命名。现在本机记录也能确认删除，明确不可恢复且仅移除聊天jsonl、该会话截图资源和setup索引项，不删除工作区源码或其他会话。删除当前聊天回到同一文件夹的空白草稿；取消、失败、迟到回执均不清掉其他聊天。连点只提交一次，删除期间不会开始对本条记录的新发送。

网页本机 `DELETE /api/workspace/local-session`、Mac/Windows桥共享 `src/host/session-history.js`：严格ID与路径/链接校验、活进程/未知锁保守拒绝、索引锁失败关闭；提交前暂存改名，失败回滚，提交后清理失败透传warning，不假报未删除。Java端先鉴权和requireLocal，再确认已选/记住的真实文件夹；Node子进程不继承后端密钥，标准输入协议、限时、核对回执。生产与转发请求无法操作服务器文件。协议保存在 `postman/specs/local-chat-history.yaml`。

审查另发现app-ID碰号可能误删其他文件夹的云端Notebook。现在归属必须同时匹配ID与文件夹；显示、打开、菜单和删除共用判据，同号不同目录只操作本机记录。

最终检查补齐云端删除收尾：DELETE成功后才核对当前视图，匹配本机ID时同时匹配目录，并排除本机只读视图遗留的Notebook编号。删除异目录同号云聊天、请求期间切走、请求期间切回三种情况先明确AssertionError后全绿，避免迟到回包清空其他聊天。

## 验证

UI12组、CLI删除6组均先断言红后绿；既有会话/新对话回归通过。真实Chrome8项覆盖菜单、取消、确认、失败、外部活CLI锁及碰号；真实helper确认只删目标记录/索引/附属资源，兄弟会话与源码保留。另6种UI源码扰动明确断言红。报告 `/tmp/zhiqu-local-chat-delete-browser/report.json`。

Mac真实Swift/Node协议6项及typecheck通过，错误action负对照Failures=1/Errors=0；Windows补了真实检查场景，未在Windows运行。Java真实helper/MockMvc/本机与已知文件夹门等定向检查通过；本机门、已知路径门、回执校验3次独立扰动均为断言失败并恢复。事务故障注入证明提交前EACCES能还原，提交后清理失败返回warning。

完整Maven `mvn -o clean test -Dzhiqu.skipDockerTests=true`：1595项、0失败、0错误、273项显式跳过（含Docker集成），BUILD SUCCESS。删除收尾与缓存更新后的专项结果见第二百四十九轮。新桌面桥需重新打包更新应用；网页/后端需部署，未操作用户真实聊天。
