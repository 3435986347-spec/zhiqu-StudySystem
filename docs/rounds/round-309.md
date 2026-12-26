# 第三百零九轮：大请求体的上传时间不算进「等服务器回应」的超时

用户 2026-12-26 的会话一直显示「连不上服务器 https://zhiqustudy.com（服务器 30 秒没有回应）」：
模型调用一超时就报，1/2/4/8/16/30 秒退避重试 6 次，最后 ✗。查下来服务器没挂：
这台 Mac 的 DOVE 代理（mihomo TUN，fake-IP 198.18.0.1）接管了全部路由/DNS，到 zhiqustudy.com 的上传只有 20–45 KB/s，
而每次模型调用都把整段对话（当时 0.23–0.46 MB、8.3–15.9 万 token）重新发上去，光上传就超过 30 秒。
CLI 的 30 秒从请求发出就开始算，把上传也算在里面；重试又从头传同一个包。
用户随后自己关掉了代理（关后 600 KB 上传 0.27 秒、首页 0.09 秒），并定了这一轮：**放宽上传超时**。

## 做什么

- `zhiqu-cli/src/http.js`：`request()` 与 `openStream()` 的超时都加上按请求体大小估的「上传余量」：
  - `uploadAllowanceMs(body)`：16 KB 以内 0（小请求原样）；超出部分按最慢 8 KB/s 估，封顶 120 秒。
  - 计时用 `时限 + 上传余量`；错误文案的秒数照实际等的算（「服务器 N 秒没有回应」）。
- 新判据 `zhiqu-cli/test/upload-timeout.test.js`：大请求体、响应晚于原时限但在「时限 + 余量」内 → 成功（旧实现会红）；
  小请求体照旧按时限超时；余量按字节算、封顶；报的秒数含余量。
- 同步 `docs/notes/cli.md` 的重试那一段（超时说明）。

## 不做什么

- 不改模型调用重试的退避（1/2/4/8/16/30 秒）和 6 次上限；不改空闲超时（240 秒）。
- 不改代理 / 路由，不碰 DOVE 配置。

## 怎么验证

- 新判据先红后绿；扰动 `uploadAllowanceMs`（改回恒 0）确认判据红。
- `cd zhiqu-cli && npm test` 全量。
- 本机用限速的 TCP 转发（把上传限到 ~10 KB/s）跑一遍 `openStream`：旧实现 30 秒内拿不到响应，
  新实现（时限按比例缩小）能拿到响应。

## 结果

- 改动 `zhiqu-cli/src/http.js`：新增 `UPLOAD_ALLOWANCE`（`freeBytes: 16KB`、`bytesPerSec: 8KB/s`、`maxMs: 120s`）与 `uploadAllowanceMs(body)`；`request()` 的 `timeoutMs`、`openStream()` 的 `connectTimeoutMs` 都按 `时限 + 上传余量` 计时，错误文案的秒数照实际等的报（600 KB 的请求体按最慢 8 KB/s 多给 72 秒）。16 KB 以内（GET、小 POST）余量 0，和原来一模一样。代价：大请求体碰上真卡死的服务器时，第一次重试提示会按体积晚来（最多多等 2 分钟）。
- 新判据 `zhiqu-cli/test/upload-timeout.test.js` 4 条：余量算法（16 KB 以内 0、按字节算、封顶 2 分钟）；100 KB 请求体的模型流、服务器 600 ms 才回响应头、`connectTimeoutMs: 300` 也成功；`request()` 60 KB 同理、小请求体照旧按原时限超时；`request()` / `openStream()` 都等满「300ms + 1 秒余量」并报「服务器 1 秒没有回应」。旧实现在第 2、3 条 300 ms 就超时。
- 扰动见红：① `uploadAllowanceMs` 开头 `return 0`（grep 确认在文件里）→ 4 条全红；恢复后 4 条全绿。② 报的秒数扣掉余量（2 处，grep 2）→ 只有第 4 条红、其余 3 条绿。恢复后再跑 4 条全绿。
- 限速实测（本机 TCP 转发限到 ~20 KB/s）：10 KB 请求体（余量 0）在 `connectTimeoutMs: 300` 下 483 ms 报 `NO_RESPONSE`「服务器 0 秒没有回应」（照旧）；40 KB 请求体（余量 3 秒）上传约 2.1 秒，2.51 秒拿到 HTTP 200 和 `event: done` —— 旧实现 300 ms 就放弃。
- 现场（用户关掉 DOVE 代理之后）：600 KB 上传 0.27 秒（原来经代理 29–66 秒）、首页 0.09 秒（原来 2.5–4.9 秒）。
- `mvn -o test -Dtest=ClaudeMdTest`：5 项全绿（CLAUDE.md 仍 200 行；第三百零九轮在 CLAUDE.md 和 `docs/rounds/README.md` 各有一行）。
- `cd zhiqu-cli && npm test`：1212 项，1187 过、23 跳过（bwrap / Windows 真机，macOS 上照常跳）、2 坏 —— 坏的是 `review.test.js` 的两条 SIGINT 退出码 130 判据（`被中断：退出码 130，stdout 没有东西`、`模型停住了、重写时被打断：退出码照实（1、130）`），报 `null !== 130`。单跑该文件：42/43（第一条扛不住）；换成 HEAD 的 `http.js` 基线也时红时绿（3 次里 2 次红；带本轮改动 3 次全过），是负载/时序下本来就有的抖动，和这一轮无关。
- 没有发 npm、没重装本机全局 `zhiqu`（全局还是 1.4.8，不含这一改动）、没部署后端、没重打桌面应用。
