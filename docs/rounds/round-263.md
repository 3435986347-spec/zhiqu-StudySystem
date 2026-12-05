# 第二百六十三轮

Pinglet 访客统计修好 Safari：网页发 ping 时把 `Origin` 发成了 `null`，Caddy 一直 403，统计里一条 Safari / iOS 访客都没有。缓存令牌 `20261205-r271`。

## 怎么发现的

用户 2026-12-06 说「看一下 pinglet」。先看线上：服务 `active`、健康检查 `{"ok":true,"version":"0.2.2"}`、`data/pinglet/zhiqu-web.ndjson` 只有一条记录（12-05 14:45 UTC），`pinglet-stats.sh` 累计 1 PV / 1 UV。

判断不是服务没起来，而是浏览器请求没进来。用真 WKWebView（Safari 内核）打开首页做对照：页面执行到了统计脚本（`__zqVisitorAnalyticsStarted` 为 true），本地已生成 32 字节 ID，`fetch('/_pinglet/ping')` 也发出了，但 Caddy 回 **403**。

为了看真实请求头，临时在线上 Caddy 加了一条 echo 路由（几秒后删除）：Safari 实际发出的 ping 是

```
Origin: null | Sec-Fetch-Site: same-origin | Content-Type: application/json
```

注意不是「Safari 不发 Sec-Fetch-Site」——它发了；坏的是 **Origin 是字面量 `null`**。在同一个 WKWebView 里逐项试 `fetch` 选项，只有 `mode: 'same-origin'` 和 `referrerPolicy: 'no-referrer'` **同时**出现时才发 `Origin: null`（单独任一项都正常）。网页适配层之前正是这么写的，所以：

- Chrome / Firefox 等浏览器正常（第一条记录就是它们）；
- Safari / iOS 上所有浏览器（都是 WebKit）全部 403，一条也记不到。

## 改了什么

- `zhiqu-backend/src/main/resources/static/assets/zhiqu-analytics.js`：`fetch` 去掉 `mode: 'same-origin'`，保留 `credentials: 'omit'`、`referrerPolicy: 'no-referrer'`、`cache: 'no-store'`、`keepalive: true`。URL 本来就是同源，不写 mode 也只在同源发；Cookie 仍然不带，Referer 仍然不发。`visitor-analytics-check.js` 的断言相应改成「不能有 mode」并写明原因。
- Caddy（`deploy/ubuntu/Caddyfile`）与适配层（`deploy/ubuntu/pinglet/server.mjs`）顺手做了兼容：**允许没带 `Sec-Fetch-Site` 的请求**（Safari 现在带，但部分旧 WebView / 内嵌浏览器不发），仍然要求生产域名的 `Origin`；带了 `cross-site` / `same-site` 的明确拒绝。Origin 才是挡跨站浏览器请求的那道，Sec-Fetch-Site 只是额外一层，不再把它当硬门槛。
- `deploy/ubuntu/pinglet/test/*`：适配层测试加「Safari 不带 Sec-Fetch-Site 也要收」「带 same-site 要拒」；Caddy 代理测试加同样两条，并把超限断言改成 `413 或 502` —— 服务器上的 Caddy 2.6.2 中止超限上游时回 502，开发机新版本回 413，两者都算拒绝、都不能把请求交给上游。
- 缓存令牌 `20261205-r270` → `20261205-r271`（全部 HTML 与 service-worker），页面重新部署；Pinglet 离线包重新生成、上传并按安装脚本替换（数据目录与密码不动，健康检查通过）。

## 验证

- 改之前：真 WKWebView 里 ping 403；临时 header echo 看到 `Origin: null`。
- 改之后：同一个真 WKWebView 里 ping **200 `{"ok":true}`**，`data/pinglet/zhiqu-web.ndjson` 新增一条，`clientId` 与页面上生成的一致，`pinglet-stats.sh` 的 PV / UV 各 +1。
- 真 Caddy（服务器上 2.6.2）+ 宽松上游替身：代理测试 1/1 绿（本站 Origin 但无 Sec-Fetch-Site → 200；无 Origin / 外站 Origin / cross-site / same-site → 403；2KB 边界 → 200；超限 → 413/502 且不到上游；Cookie / Authorization / Referer / X-Pinglet-Token 被去掉、XFF 被实际连接地址覆盖）。
- Pinglet 单测 9/9（`npm test --prefix deploy/ubuntu/pinglet`）。
- 后端定向 `VisitorAnalyticsTest`、`StaticAssetCacheTokenTest`、`PageModulesTest`、`ClaudeMdTest` 15 项全绿；全量（`mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true`，`ZHIQU_SKIP_SANDBOX_TESTS=1`）：1604 项、1 失败、0 错误、283 跳过 —— 唯一失败还是 `HarnessCliNodeSuiteTest` 里 `zhiqu-cli` 的 `exitlog.test.js` 要真终端（这层沙箱里 `pty.fork()` 报 `out of pty devices`），和前几轮同一个环境问题。
- 测试时写进去的合成 PV（重复字符 ID 与 WebKit 探针）已从线上 NDJSON 清掉，原文件留备份 `zhiqu-web.ndjson.bak-r263`；清理后线上仍是 1 条真实记录。

## 结果

线上 Pinglet 服务 `active`，健康检查通过；Safari / iOS 的普通页面访客现在能正常计数。统计口径不变：PV 是页面访问、UV 是累计独立浏览器标识，不代表真实人数；桌面应用、后台页 / 迷你窗 / iframe、其他域名、DNT / GPC、已知机器人等仍然排除。线上统计已从 1 条真实记录重新开始累计（测试数据已清掉）。
