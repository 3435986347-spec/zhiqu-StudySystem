# 第二百六十九轮：上下文占用传到应用里 + 以前的会话各显示各的

用户 2026-12-07（读代码得出的结论之后）：

1. 命令行跑完一段任务，应用里也有这段对话的记录 —— 上下文占用也要一起传过去（命令行 `/usage` 20%+，应用里只有 0.3%）。
2. 以前的会话的上下文占比也要能显示出来（现在点哪段对话的 usage，占比都一样）。

## 现状（读代码，第二百六十五轮之后）

- 命令行每轮存档 `POST /api/harness/sessions/{id}/messages`，服务器把「人说的 + 助手最后回的」文字写进 `ai_message`（`appendArchivedMessages`），
  工具调用、工具结果、思考都不进；存档落在新建的「命令行 · 工作区 · 标题」对话里（`HarnessSessionService.open`），这类对话在应用左侧被 `isCliArchive` 过滤掉。
- 应用的面板数的是这段对话在服务器上的 `ai_message`（预算内最近几条）+ 滚动摘要 + 系统提示 + 工具表 —— 所以命令行那 20%+ 的大头在应用那边根本不存在。
- 页面上的三个缺陷（读代码 + 判据覆盖范围得出）：
  1. `ctxUsage.chat` 只有一个槽，`hostByNb` 按对话号记；对话号为空时全落到 `'default'` 这一个键 —— 几段本机对话共用一份。
  2. 本机对话（`transcriptOnly`）切换时不取数，`state.notebookId` 还留着上一段的值；点圆圈时拿这个残留的号去问后端，拿到的是别的对话的数。
  3. 宿主交回的那份一直压在 `ctxUsage.chat` 上面，从不作废 —— 代码模式跑过一轮之后，普通聊天继续说，占比也不再更新。

## 做什么

### 一、命令行 → 服务器 → 应用（上下文占用随存档走）

- `zhiqu-cli/src/agent.js`：`archiveTurn` 把 `contextUsageOf(ctx)`（和 `/usage` 同一个口径）放进存档请求体；ctx 不全算不出来就不带，不挡存档。
- 后端 `HarnessController.appendMessages` → `HarnessSessionService.append` → `AiService.appendArchivedMessages(…, contextUsage)`（三参保留成默认方法）：
  `ChatContextUsage.sanitize` 认一遍（只认五类、token 非负、已用 / 剩余照五类重算、窗口夹住，形状不对返回 null），
  按对话存进 `ai_conversation.context_usage_json`：`{at, usage, source: "cli", uptoMessageId}`。
- 服务器上的代码循环（`done` 里的 `contextUsage`）和桌面本机一轮（`POST /ai/desktop-turn`）也存同一份形状，source 分别是 `host` / `desktop`，带上「到哪条消息为止」。
- `GET /api/ai/context`：这份报告对这段对话还成立（消息号没超过 `uptoMessageId`；老数据没有这个号就比时间）就直接返回它，标 `reportedBy` / `reportedAt` / `toolsFrom: lastRun`；
  不成立（之后又在普通聊天里说过话）就照旧估算 —— 估算里的「工具」仍用存着的那份工具表。

### 二、以前的会话各显示各的

- 页面按对话分槽：`nb:<对话号>` / `local:<文件夹>\n<会话 id>` / 默认（空白新对话不取数）。
- 切换任何对话都重新取：本机对话按 `clientSessionId` 找到它绑定的服务器对话再问；找不到就照实说「只在这台电脑的文件夹里」。
- 后端是唯一出处：宿主刚交回的那份只做即时显示（`rememberContextUsage` 标 `reportedBy`），下一次取数就盖掉 —— 缺陷 3 和缺陷 1 随之消失。
- 面板说明照实说这个数从哪来：命令行报的 / 服务器上工具循环结束时的 / 本机代码助手结束时的 / 按字数估的；命令行旧存档没有报告时说明「存档里只有文字，数偏小」。

## 判据（先红后绿）

- 后端：`ChatContextUsageTest`（清洗、信封、时效三个纯函数）；`AiContextUsageTest`（接口接上、源码钉住）；`HarnessSessionBindTest`（四参存档）。
- 命令行：`agent.test.js`（存档带占用、和 `contextUsageOf` 逐项相同；最小 ctx 不带也不炸；直连模式不发）。
- 页面：`context-usage-check.js`（真的点圆圈：分槽、切换、本机对话、新对话、来源说明、宿主那份不粘住、不串对话）。

## 不做 / 要你定

- 本机-only 的会话（没存档到服务器的：直连模式、存档没发出去）要显示真实占比，得让外壳放行一个新的 `context` 命令
  （`LocalAgent.swift` / `LocalAgent.cs` 现在只认 init / review，且拒绝空消息），要改两个外壳并重打桌面应用。这一轮不做。
- 不提交、不推送、不部署、不发 npm、不重打桌面应用（用户没说）。

## 结果

### 改了什么

- **命令行** `zhiqu-cli/src/agent.js`：`archivedContextUsage(ctx)`（和 `/usage` 同一个口径；ctx 不全算不出来就返回 null，不挡存档）→ `archiveTurn` 入队时带上 → `sendPending` 放进 `POST /api/harness/sessions/{id}/messages` 的请求体。
- **后端**
  - `ChatContextUsage` 新增四个纯函数：`sanitize`（只认五类、认不出的类别丢掉、token 非负、已用 / 剩余照五类重算、窗口夹在 [1, 400 万]；形状不对返回 null）、
    `envelope`（`{at, usage, source, uptoMessageId}`）、`isCurrent`（报了「到哪条消息为止」就比消息号，老数据比时间）、`reported`（洗得出且还成立才给页面，带 `reportedBy` / `reportedAt` / `toolsFrom: lastRun`）。
  - `AiService.appendArchivedMessages(…, contextUsage)`（三参变成默认方法）；`AiServiceImpl` 存 `source=cli`、`uptoMessageId` = 最后一条存档消息；
    服务器上代码循环 `done` 里那份存 `source=host`；`contextUsage()` 先问 `reportedContextUsage(conversation, newest)`，还成立就直接返回它，否则照旧估算。
  - `HarnessController` / `HarnessSessionService` 把 `contextUsage` 透传。
  - `AiWorkspaceServiceImpl.archiveDesktopTurn`：桌面本机一轮把宿主那份存 `source=desktop`（重开应用还在）。
- **页面** `ai-assistant.js`
  - `ctxUsage` 按对话分槽：`ctxKey()` = `nb:<对话号>` / `local:<文件夹>\n<会话 id>` / `default`；`ctxTarget(key)` 决定问哪一段（本机对话按 `clientSessionId` 找它绑定的服务器对话，找不到就不问、也不拿别的号去问）。
  - `refreshContextUsage`：切走了不画；取数失败留着这段对话上一次的数；本机对话 / 新对话 / 新文件夹对话切换时都取一次。
  - `rememberContextUsage(usage, key, source)` 只做即时显示，下一次取数由后端那份盖掉 ——「宿主那份粘住不更新」和「对话号为空时共用 default」两个缺陷随之消失。
  - 面板说明照实写来源：命令行报的 / 服务器上工具循环结束时的 / 本机代码助手结束时的 / 按字数估的；命令行存档还没报告的说「存档里只有文字，这个数偏小」。
- **判据**：`ChatContextUsageTest` 3 → 7 条（清洗 / 信封 / 报告 / 时效）；`AiContextUsageTest` 断言对齐新接法并加了十来条；`HarnessSessionBindTest` 改四参；
  `context-usage-check.js` 重写（分槽、切换、本机对话、新对话、来源说明、不粘住、不串对话）；`stream-reattach-check.js` 补 `ctxKey` 桩；`agent.test.js` 存档带占用（+1 条）。
- 缓存令牌 `20261205-r272` → `20261205-r273`（16 个文件）；`docs/notes/cli.md`、`docs/rounds/README.md`、`CLAUDE.md` 各补一处。

### 判据与扰动

- **先红**：命令行 2 条失败；页面判据在「发布版页面里找不到 `function ctxKey`」处停；后端编译不过（方法不存在、四参签名）。
- **绿**：后端三条类 19 项、页面 `ALL-GREEN`、命令行 47 项。
- **扰动 11 处**（备份在 `/tmp/zq-perturb-269`，恢复 `cp` + `touch`）：清洗不重算已用、时效永远成立、报告不判时效、上下文接口不返回报告、存档接口不收、桌面一轮不存、
  页面不认本机对话、取数不盖掉已有的数（粘住）、本机对话拿残留的对话号去问、命令行存档不带占用、断线重连判据里宿主那份记错对话 —— 逐个见红，恢复后回到基线。
- **全量照出的两条**：`AiReattachTest`（它从页面抠出来的那段现在用到 `ctxKey`，桩里没有 —— 补桩并把「记到哪段对话」的断言对齐三参调用）；
  `AiContextUsageTest` 一条源码断言（把 `ctxQuery` 重构成 `ctxTarget` 后字面量过时 —— 对齐）。

### 本机真跑

- **接口四景**（jar，18080，连 `zhiqu_verify`）：
  1. 桌面本机一轮带宿主占用 → `mode=reported, reportedBy=desktop, used=10000 / 64000`。
  2. 命令行存档带占用（`used` 故意报 999999、还带一个认不出的 `secret` 类别）→ `reportedBy=cli, used=26218`（照五类重算）、`free=101782`、五类、没有 secret。
  3. 应用里接着说一句之后 → 回到估算（`mode=chat`，没有 `reportedBy`，used 2043）。
  4. 存档里带一份认不出的占用（一串字）→ 存档照收，不存占用。
  测试账号 `ctx269_1796603848`、一个假模型和几段对话留在 `zhiqu_verify` 库里，留给用户删。
- **真浏览器**（Playwright 的无头 Chromium，CDP，1440×900；截图在 `build/round-269/context-panel.png`）：
  两段对话 A（带报告 20K / 64K = 31%）、B（只有聊天 2K / 128K = 1.6%）。点 A：圆圈 31%，面板写「本机代码助手上一次运行结束时的占用」；点 B：1.6%，面板写「按字数估算…」；
  来回猛切 8 次后数字不串；控制台 0 报错。
  第一次跑用的是页面改动之前的 jar；改完 `ctxTarget` / `fromCli` 之后**重打 jar 又跑了一遍**，结果一致。
- **桌面「本机对话」那条真实路径的数据侧**：`GET /api/ai/notebooks` 里命令行存档来的对话（570–574）都带 `clientSessionId`（就是那段会话 id）和「命令行会话 …」的描述 ——
  页面正是靠这两个找到绑定的对话、认出「旧存档只有文字」。网页侧栏按 `isCliArchive` 过滤掉这类对话，所以这份数在网页上只能从桌面应用的文件夹里点进去看。

### 全量

- 后端 `mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true`：**1615 项、1 失败、0 错误、273 跳过**。唯一失败是 `HarnessCliNodeSuiteTest` 里 `windows-direct.test.js` 那条「能查外网域名」的环境用例（DNS 回了 IPv6 地址），与这一轮无关，单独跑也红。
- 命令行 `npm test`：**1084 项、1060 过、1 失败、23 跳过**；失败的是同一条环境用例。

### 没做 / 要你定

- **本机-only 的会话**（没存档到服务器的：直连模式、存档没发出去）要显示真实占比，得让外壳放行一个新的 `context` 命令（`LocalAgent.swift` / `LocalAgent.cs` 现在只认 init / review，且拒绝空消息），要改两个外壳并重打桌面应用。**用户 2026-12-07 定了：先不做，这一轮到此为止**；现在面板照实说「这段对话的记录只在这台电脑的项目文件夹里，服务器上没有它的存档」。
- 上一轮提到的一处可疑没动：在「本机对话」里发代码命令时，`sendDesktopTurn` 算的会话 id 是 `app-<对话号>` 而不是这段本机对话自己的 id（`ai-assistant.js` 的 `sendDesktopTurn`），没跑过，要修得先确认。
## 发布与部署（用户 2026-12-07 授权）

- npm：用户发布了 `zhiqu@1.1.1`（从工作区发布，包含本轮命令行改动）；`npm view zhiqu version` = 1.1.1。
- Git：提交 `7b4d1d55`（本轮）、`be2e3562`（版本号 1.1.1）已推送 `origin/master`。
- 桌面应用：`1.9.14` 已重打（安装包里 `zhiqu-cli` 为 1.1.1，含本轮 `archivedContextUsage`），sha256 `361fdb9b840d7e394f34cc6c132b6f780c96cbb20d6c4b2a3443889e480ea56a`，已上传；`/api/desktop/downloads` 的 `macos.version` = 1.9.14。
- 后端：已部署（先确认 npm 有 1.1.1 再编译部署，`ENABLE_PINGLET=0`）；线上 `/api/harness/meta` 的 `cliLatest` = 1.1.1，页面缓存令牌 `20261205-r273`，网站 200、服务 `active`。


## 用户看过之后的修正（2026-12-07）

用户：把应用里「上下文占用」面板下面那一行字去掉 —— 先贴了估算那一行（按字数估算 / 工具表怎么算 / 命令行存档偏小 / 代码工具表要跑过一轮），我先按字面去掉了那四段、留了没提到的两句；
用户接着说「全部去掉，就是上下文占用显示那里」。

- **有数的时候面板里只有长条和图例**：估算的说明、命令行存档的说明、以及「这份数是谁报的」（命令行 / 服务器工具循环 / 本机代码助手）全部去掉。
  取不到数、算不出来时那一句留着（「算不出来：…」「还没有可用的模型」「只在这台电脑…」「新对话：…」）—— 那种情况下没有长条和图例，不说就是面板里一个空框。
- 没有说明时那一段不画（不留空行）；为「命令行存档」那句服务的 `fromCli` 计算一并删掉，`ctxTarget` 回到只管问哪一句的 `ctxQuery`。
- 判据：`context-usage-check.js` 各处改成「有数的时候没有说明那一行」，每处各带一条正面断言（长条和图例还在）；扰动两处（放回「按字数估算」、放回命令行那句）都红。
- 相关判据 41 项全绿（`AiContextUsageTest`、`AiReattachTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest`、`AiComposerTest`、`InlineStyleRatchetTest`、`FrontendTokenAndDateTest`、`IconSetTest`）；缓存令牌 `20261205-r274`。
- 真浏览器复验（截图 `build/round-269/context-panel.png`）：带报告那段 31%、只有聊天那段 1.6%，面板里都没有那一行了，底部没有空行；猛切 8 次数字不串；控制台 0 报错。
- 状态：这次去说明的改动已提交 `1c2b2e2c` 并推送 `origin/master`；桌面应用重打为 `1.9.15`、已上传；后端已重新部署（页面缓存令牌 `20261205-r274`）。
  - 桌面 `1.9.15`：sha256 `1b3ccf1dd61cf345b89ff960ae1c720e3bc7819d0465f50f6dfae8b61e346e8c`，`/api/desktop/downloads` 的 `macos.version` = 1.9.15。
  - 线上：网站 200、后端 `active`、`/api/harness/meta` 的 `cliLatest` = 1.1.1；页面里 `var note = error || ...` 已是「取不到数才说一句」的版本。
