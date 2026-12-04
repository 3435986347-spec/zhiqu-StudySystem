# 第二百四十五轮

内置 [Pinglet](https://github.com/endgegnerbert-tech/pinglet) 0.2.2 统计网站访客。最终共用资源缓存令牌 `20261204-r259`（第二百四十五到二百四十九轮一起验收）。

## 实现

上游是 npm 运行量统计，浏览器不加载它的 Node SDK。共用壳在业务 reload 之外单次 import 网页适配层；固定 pageview 只含包名、协议版本、随机浏览器标识和固定 web 平台字段，不读取聊天、任务、Wiki、账号、标题、页面网址。请求不带 Cookie / Authorization / Referer，不重试、不阻塞业务。

只统计 `https://zhiqustudy.com` 普通页面，排除本机、其他源、iframe、桌面桥、后台/迷你窗/跳转页、已知机器人、webdriver、DNT/GPC与手动关闭标记。隐藏或预渲染页面等可见才报一次。随机32字节ID持久保存在浏览器；有Web Locks时首次多标签串行创建；不可持久化就不报，避免每页虚增访客。

部署锁定 npm 实包和完整性，开发机准备离线包，服务器只装验证过的包。专用低权限账号只写 `data/pinglet`，服务只监听回环；公网Caddy仅放同源 `POST /_pinglet/ping`，2048字节上限，清理凭证头并用实际连接地址覆盖XFF。上游前再校验固定7字段。管理只走SSH本机，密码首次生成且不随升级重置。程序升级健康检查失败回退，统计数据不回退；持续追加NDJSON先作完整行快照再进入每晚备份。

## 查看与口径

正常部署默认安装启用；`ENABLE_PINGLET=0` 只跳过本次安装/更新。服务器上执行 `sudo /home/ubuntu/zhiqu-StudySystem/deploy/pinglet-stats.sh`，可选 `--json`。详细首次安装、升级、暂停、备份与恢复说明见 `deploy/ubuntu/README.md`。

`uniqueUsers` 是累计独立浏览器标识，`totalPings` 是PV，`days` 是UTC每日PV而非每日UV。换浏览器/设备或清存储会另算；拒绝跟踪、拦截统计或老浏览器可能漏记，伪造HTTP请求仍可能制造噪声，不能称为严格真人数。

## 验证

- 发布网页模块10组Node行为全绿；13个独立源码扰动均确认为断言失败，未用环境错误冒充红测。
- 真实隔离Chrome59项通过，含刷新/并发标签去重、100次重复加载、真实壳12次reload与两次重执行、过滤与敏感字段/头、失败隔离；双报负对照明确红。报告 `/tmp/zhiqu-analytics-browser-review-6b9f86/summary.json`。
- 上游commit `310bcc3e32477b175c87df509455951931a7cfa8` 与npm0.2.2实际发布包均经14个HTTP请求/17断言，错UV负对照红。实际Caddy+实际包另跑持久Postman5请求/6断言全绿，6条断言均见负对照红，3PV/1UV实证；集合限制为本机隔离地址，错误地址在请求前拒绝。`postman/collections/Pinglet Visitor Analytics`可复查；CLI未登录，运行记录保存本地日志，未创建云工作区。
- 服务/离线包7项与真实Caddy代理1项均过；来源/字段/大小/管理路径/固定XFF/凭证头/篡改与链接边界独立见红。并发追加备份20364行均可解析，原上传/配置/SQL保留，权限600、无临时残留。systemd/ACL与Windows部署未在目标环境实跑。

完整Maven `mvn -o clean test -Dzhiqu.skipDockerTests=true`：1595项、0失败、0错误、273项显式跳过（含Docker集成），BUILD SUCCESS。删除收尾与缓存更新后的专项结果见第二百四十九轮。未部署上线，未向生产统计服务发送测试事件。
