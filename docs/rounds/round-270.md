# 第二百七十轮：第一次在真 Windows 上跑外壳判据，把停在第二百五十八轮之前的判据补上

用户 2026-12-07：「阅读项目；对比 macOS 版本的应用，一轮一轮给 windows 应用补上，模仿 macos 版本。」

## 比对结论（读代码得出来的）

两端的**形状已经齐了**（Windows 从第一百五十八轮起照着 macOS 一条条补的，`git log -- deploy/desktop/windows-shell` 能对上）：
桥协议（`zqNotify` / `zqMini` / `zqLocal`）、本机代码助手（同一份 `code-host.js`）、草稿基线（SHA-256 / `ABSENT`）、
文件夹与历史授权、结构化决策、快照与恢复、迷你番茄钟、系统通知（托盘气泡 = Windows 的 Dock 图标）、
应用自更新、单实例、启动清离线缓存、User-Agent、站外链接交给系统浏览器、选文件夹。

**平台习惯不同**的三处，用户 2026-12-07 定了：**只补真缺口，保留 Windows 平台习惯** —— 无边框窗口、
下载走系统保存面板、胶囊的窗口行为，都不照抄。

**真缺口**在判据这一层：第一百六十三轮明写「Windows 真机待验」（当时开发机是 Mac，没有 .NET 编译器），这套判据在 Windows 上没验过；
更要紧的是**它从第二百五十八轮（2026-12-05）起就是红的** —— 那一轮把 auto 档改成直接落盘，Windows 的判据没跟着改。
今天第一次在真 Windows 上跑，四个用例里有两个是红的。

## 跑出来两个红

1. **`agent`：判据还停在第二百五十八轮之前。**
   第二百五十八轮定了「auto 档写文件直接落盘、不再弹确认」（用户 2026-12-05：命令行 auto 一直是这样，应用版也改）。
   宿主在 `zhiqu-cli/src/host/code-host.js` + `zhiqu-cli/src/tools/drafts.js` 里改的，macOS 侧的判据
   （`DesktopLocalAgentTest`、`zhiqu-cli/test/desktop-host.test.js`）同轮就补了；
   **Windows 的判据（`deploy/desktop/windows-checks/Program.cs`）没跟着改** —— 那一轮是在 Mac 上做的，没人在 Windows 上跑过。
   真跑起来：auto 档（EXEC）把 `new.txt` 直接写进了磁盘，判据却还要求「磁盘不变、只成草稿」→ 红。
2. **`web`：同一个原因，只是症状不同。** 测试页拿 `terminal.drafts` 去 `apply`；auto 档没有草稿 → 页面报错 → 检查只看到一个「超时」。
   另外两处等待都没把页面的 `error` 状态当成失败，所以看不出是哪一步错的。

跑的过程中还牵出**第二个**红：**各个场景共用一个项目文件夹**。
同一文件夹里，前一段会话没做完时，新的一段会把它的**状态卡**接进来（第一百四十一轮「下一轮接着做」，这是设计好的行为）。
那张卡里带着上一段说过的话，假网关按「请求里有没有 DECIDE / 有没有工具消息」判断是不是第一轮 —— 判断错了，
决策那一轮根本没发问，`STOP` 那一轮被当成了决策。

## 做了什么

判据（`deploy/desktop/windows-checks/`）：

- **auto 档**（EXEC）：断言改成「文件直接落盘、内容对」+「没有要确认的草稿」（第二百五十八轮定的行为）。
- **补 manual 档（WRITE）的对照**：同样能写，但只成草稿、磁盘不变，用户确认后才落盘 —— 一道判据把两档的差别钉住。
- **每个场景一个自己的项目文件夹、每段对话一个会话号**：场景之间不再互相继承状态卡。
- **两处等待都把页面的 `error` 状态当成失败**（原来只看到「超时」）；诊断信息带上 `status` / `error` / `source` / 事件序列。

判据之外没改生产代码 —— 这一轮动的全是判据，生产行为本来就是对的。

## 判据（先红后绿）

- 红：改判据之前，在真 Windows 上 `agent` 红在「write tool bypassed draft」，`web` 红在「WebView check timed out」。
- 绿：改完之后 `logic` / `agent` / `web` / `update` 四个用例全绿（真 WebView2、真本机轮次、真自更新都跑到）。

## 明确不补的（写明原因）

- **macOS 的「宿主退了、等 2 秒就不等了」那道兜底**（`macos-shell/LocalAgent.swift` 的 `exited(_:_:)`）：
  Windows 这边**碰不到**。管道写端只有宿主自己拿着；node 在 Windows 上给每个子进程建 job object，宿主一死连孙子一起收
  （实测：宿主退出后孙子进程写不出标记）；命令行的子进程又是 `stdio: 'pipe'`（自己的管道）。照抄过来是抄一条走不到的路，不抄。
- 无边框窗口、下载走系统保存面板：用户 2026-12-07 定了保留 Windows 平台习惯。

## 结果

- **第一次在真 Windows 上跑完整套判据，全绿**：
  `mvn -Dtest=WindowsDesktopShellTest test` → **Tests run: 5, Failures: 0, Errors: 0, Skipped: 0**（BUILD SUCCESS）。
  五个用例：逻辑与注入边界、打包 Node 真跑本机轮次、交付 exe 自己释放内嵌 Node、坏 SHA 不装 / 好包重启、真 WebView2 全流程。
- 改判据之前在真机上看到两个红：`agent` 红在「write tool bypassed draft」，`web` 红在「WebView check timed out」。改完都绿。
- 打包产物：`build/desktop-windows-native/知趣象限-1.7.0-win-x64.exe`（36.75 MB，SHA-256 `534a8113cabe30927b6adc660c5decee5e4b9f4f414beeacf0589c8a63818cb5`）。
  本机工具链：.NET SDK 8.0.428（`C:\development\dotnet`）、Maven 3.9.16、JDK 21、Node 22.23.2。
- **生产代码一行没改** —— 行为本来就是对的，错的是判据。
- 全量后端测试：1622 项、53 失败、20 错误、301 跳过。失败的都在 Unix 专用的判据上（`/bin/sh`、软链、pty）和前端 node 判据里，
  与这一轮无关（这一轮只动了 `deploy/desktop/windows-checks/` 和文档）；`ClaudeMdTest` 5 项全绿。
- **一处已知的判据脆弱点**（这一轮量出来的，下一轮该加固）：`WindowsDesktopShellTest.webView` 的「原生拖动」在全量跑里红过一次 ——
  窗口只拖了一半（70,40 / 140,80；判据要的是 140,80）。单独连跑三次都绿（5/5），机器忙的时候才会红。
  **看起来**是时序：按下以后桥消息晚到、系统的拖动循环起得晚，窗口只跟了后半段 —— 这条没有单独验证过，别当定论。
- 不上传服务器、不发 npm、不推代码；桌面应用没有重打（这一轮只动判据，不需要用户更新）。

## 下一轮从哪儿接着走

- 剩下的 macOS / Windows 差异都是**平台习惯**：无边框窗口、下载走系统保存面板（用户 2026-12-07 定了保留 Windows 习惯）。
- 真要补的，是**判据覆盖不到的地方**：Windows 侧的 `windows-checks` 现在只盖了四个场景，
  macOS 侧 `DesktopPageViewTest` 盖的那些（选文件、下载、5xx、框里的链接）Windows 还没有对应判据 ——
  这一块可以一轮一个场景地补。
