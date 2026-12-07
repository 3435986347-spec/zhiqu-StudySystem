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

### 用户第二次反馈（2026-12-07）：本机对话说「服务器上没有」+ 数不准确

- **本机对话找服务器那一段**：原来只在已加载的对话列表里按 `clientSessionId` 找 —— 应用里发起的会话（`app-<号>`）那一行没有这个字段，命令行刚存档的会话又可能不在已加载的列表里，于是面板说「服务器上没有它的存档」。
  现在：`app-<号>` 直接按号问；`app-default` 问默认对话；命令行会话找不到时再问 `GET /api/harness/sessions`（会话 → 对话号）；服务器上说那段不在了（删了 / 不是这个账号的）就照实说只在本机；都找不到才说只在本机。
  判据加了 9b–9f 五段（`app-<号>`、存档列表、默认对话、对话已删、哪都找不到），扰动两处（不认 `app-<号>`、不问存档列表）都红；真跑核对过 `GET /api/harness/sessions` 的映射（`20261207-085000-face → 574` 等）。缓存令牌 `20261205-r275`。
- **对账实验**（同一段对话 6 条消息 + 一个把请求原样记下来的假模型）：面板 系统提示 451 / 消息 177 / 工具 1560 / 合计 2188；实际发给模型的那次请求 系统提示 451 / 消息 199（多这一轮新说的那句 22）/ 工具 **0** / 合计 650。
  「消息」和实际请求对得上；差的是「工具」—— 最终回答那次请求不带工具表（工具只在知识库 / 计划等子调用里用），面板把服务器上的工具表算进了总数，所以总数是实际请求的三倍多。
  另外每一轮临时检索的资料、计划 / 核对那几段提示不在面板的数里（空闲时算不出来）。要不要把「工具」从总数里去掉，等用户定。
- 状态：去说明那一处已经提交推送、桌面 1.9.15 已上传、后端已部署（r274）；**这次修「本机对话」的一处还在工作区，没有提交**。

### 用户第三次反馈（2026-12-07）：总数照实际请求算 +「比实际少」

用户定了两条：面板总数里的「工具」去掉（照实际请求算）；看到的「不准确」是「比实际少」。

- **估算里不再算工具表**（`AiServiceImpl.contextUsage`）：最终回答那次请求不带工具表，工具只在知识库 / 计划等子调用里用。
  顺带删掉因此没人用的 `serverToolTableTokens` / `storedHostToolTokens` 和 `toolsFrom`。
- **每一轮收尾按实际请求存一份**（`ChatContextUsage.ofMessages(messages, window, 0)`，source = `chat`）：最终回答那次请求实际带了什么就数什么 ——
  系统提示、计划提示、摘要、核对结论、历史、补充的话、Wiki / 工作区 / 任务数据块、这一轮的检索资料、图片。流式（FinalWriter）和非流式（`chat()`）两条路都存。
  空闲时面板显示它；之后又说过话（报告过期）才回到估算。
- `HarnessContext.IMAGE_TOKENS` 改成 public（两处纯函数共用一个数，不另写一份）。
- 判据：`ChatContextUsageTest.实际请求`（按角色拆五类、图按张、tool_calls 进「工具调用与结果」、没填窗口照默认）；`AiContextUsageTest` 的源码断言改成新接法。
  扰动两处（system 归错类、不存这一轮的实际请求）都红。
- **第二次对账**（同一个假模型）：还没真发过 → 估算 628（系统提示 451 + 消息 177，工具 0）；真发一轮后 → `reportedBy=chat`、650（451 + 199），
  和假模型收到的那次请求逐项相同（system 451 / tools 0 / messages 199 / 合计 650）；应用里再补一句 → 回到估算（677，工具 0）。
- 这次没有改页面，缓存令牌不动（仍是 `20261205-r275`）。这一处和上一处都还在工作区，没有提交。

### 用户第四次反馈（2026-12-07）：点下去要快（50ms 内）

用户：上下文占用显示太慢，每次点击都要重新拉取算，压缩到 50ms 以内。

- **点圆圈先画手里有的数，再在后台取一次**（`toggleContextPanel`）：拉起面板后立刻按当前对话的缓存画出来（没有缓存才显示「正在算…」），随后 `refreshContextUsage()` 在后台跑。
- **切换对话那一刻就换圆圈**（`setAiNotebookId`、本机对话、新对话）：圆圈和按钮上的字立刻换成新对话的（还没有数就空着），不留上一段的；`refreshContextUsage` 开头也先只换圆圈。
- **后端少查**：`contextUsage()` 先只取最新一条消息（`newestMessage`），存着的那份报告还成立就直接返回，不必把整段历史读出来。
- 判据：第 4 步改成「点下去立刻有内容、后台再取一次」，加了 4b（没有缓存时先说正在算 / 切换时圆圈立刻换）和 4c（`setAiNotebookId` 立刻换）；扰动三处（点圆圈又等网络、切换时不立刻换、后端不先查最新一条）都红。
- **真浏览器量过**（无头 Chromium，1440×900）：点圆圈到面板里有长条和图例 **2.5ms**；切到没有数的对话 2.7ms（圆圈立刻空着）、切回有数的 3.8ms（立刻是那一段的）；控制台 0 报错。
- 缓存令牌 `20261205-r276`。全量：后端 1616 项、1 失败（还是 `windows-direct.test.js` 那条环境用例）、0 错误、273 跳过。
- 收尾时出过一次操作失误：把「全量（clean）」和「打 jar」同时跑在同一个模块上，clean 被 jar 写入挡住而失败；之后单独重跑，上面那组数是重跑的结果。

## 发布与部署（用户 2026-12-07 授权，1.1.2 / 1.9.16）

- npm：`zhiqu@1.1.2` 已发布（`npm view zhiqu version` = 1.1.2）。
- Git：`e3119620`（版本号 1.1.2）、`d2b642f7`（本段三处修正）已推送 `origin/master`。
- 桌面应用：`1.9.16` 已重打（安装包里 `zhiqu-cli` 为 1.1.2），sha256 `a23170b4b3bb2f083927eb1eab3f92797f7f566d443704c9f8462a8c13a3f7ef`，已上传；`/api/desktop/downloads` 的 `macos.version` = 1.9.16。
- 后端：已部署；线上 `/api/harness/meta` 的 `cliLatest` = 1.1.2，页面缓存令牌 `20261205-r276`，网站 200、服务 `active`。

### 用户第五次反馈（2026-12-07）：同一段对话应用和命令行要一致 —— 两条都做

用户看着同一段对话的两张图问「为什么上下文占用不一样」（应用 1.8K、命令行 259.2K），之后选了「两条都做」。

**原因**：两边量的不是同一次请求。命令行 `/usage` 是这段会话在命令行里下一轮会带的东西（它自己的系统提示 14.7K、工具表 8.8K、241 条消息、工具调用与结果、图片）；
应用面板是服务器上这段对话下一次聊天请求会带的东西（聊天系统提示约 1K + 存档进去的问答文字 769）—— 命令行的工具调用、结果、思考、图片从不存档。
那一段显示的是估算：服务器上没有「还成立」的报告（任务跑在命令行 / 宿主开始报占用之前，或之后又在应用里说过话）。
核实过 npm 1.1.1 的包里 `archiveTurn` 带占用、宿主交回 `contextUsage`，线上页面也把桌面一轮的占用存回服务器。

**一、命令行推给服务器（不动外壳）**
- 后端 `POST /api/harness/sessions/{sessionId}/context`（`HarnessSessionService.reportContextUsage` → `AiService.saveReportedContextUsage`）：只存不建 ——
  服务器上没有这段会话的存档、或它绑定的对话删了，都不建不存；认不出的占用不存。没有「到哪条消息为止」，按时间判。
- 命令行 `pushContextUsage`：`/usage` 和恢复会话（`resumeInto`）各报一次，报不上去不影响用；直连模式不发。
- 判据：`HarnessSessionBindTest.报上下文占用`、`context-usage.test.js` 两条；扰动（后端存到别的对话上、`/usage` 不报）都红。

**二、外壳放行 `context`，桌面宿主直接算本机会话**
- 宿主 `code-host.js`：`command: 'context'` —— 不拿锁、不建记录、不对账、不写任何东西，只读项目里那份会话记录（`SessionStore.load`），
  交回 `contextUsageOf`（和命令行 `/usage` 同一个口径）；没有记录就照实说；60 秒上限；不调模型。
- 两个外壳（`LocalAgent.swift` / `LocalAgent.cs`）：`command` 白名单加 `context`，并且按只读对待（和 `review` 一样不写）。`swiftc -parse` 过了；Windows 那份没法在这台机器上编。
- 页面 `askLocalContext`：本机对话点开面板 / 切过去时问本机宿主（签一张桌面令牌、走外壳的 `run`），宿主报的优先于服务器那份（`ctxUsage.localByKey`）；
  外壳旧、宿主正忙、只在服务器上有：都退回服务器那份。3 秒内不重复问。
- 判据：页面判据 9g（问宿主、宿主报的优先、服务器再取不盖掉）；`context-usage.test.js` 宿主那条（不调模型、文件一个字没多、没有记录不建）；扰动四处都红。
- **要重打桌面应用才有**（外壳和宿主都在安装包里）；网页和后端部署后第一条即生效。
- 缓存令牌 `20261205-r277`。这一处还在工作区，没有提交。

**真跑照出的一处真错（已修）**：报占用之后在应用里接着说了一句，报告没有过期 —— 这份报告原本不带「到哪条消息为止」，只能按时间判，
而库里消息时间是秒级、报告时间是微秒级，同一秒里后说的话看起来更早。现在报的时候就把「现在最新那条」的消息号记下来，按消息号判。
重跑确认：报完 `reportedBy=cli`、259200；应用里接着说一句后回到估算（516）。
另外真跑脚本第一次没验出过期是幂等键和上一轮相同、请求被幂等层挡掉了 —— 换成每次不同的键才验到。

**真跑（新接口）**：没存档过的会话报占用 → `{"stored":false}`，对话数不变（9 → 9）；认不出的占用 → 存着的那份不变。
**全量**：命令行 1087 项、1063 过、1 失败、23 跳过（`windows-direct.test.js` 那条环境用例）；后端 1617 项、1 失败、0 错误、273 跳过（失败的是同一条环境用例）。

## 发布与部署（用户 2026-12-07 授权，1.2.0 / 1.9.17）

- npm：`zhiqu@1.2.0` 已发布（`npm view zhiqu version` = 1.2.0）。
- Git：`23998cb8`（版本号 1.2.0）、`2150c04f`（命令行报占用 + 外壳 `context`）已推送 `origin/master`。
- 桌面应用：`1.9.17` 已重打（安装包里 `zhiqu-cli` 为 1.2.0，外壳含 `context`），sha256 `dcf57519b6577fb08a430d9370aa5c936ca55f624f59c8384c1d9d76738fba70`，已上传；`/api/desktop/downloads` 的 `macos.version` = 1.9.17。
- 后端：已部署；线上 `/api/harness/meta` 的 `cliLatest` = 1.2.0，页面缓存令牌 `20261205-r277`，网站 200、服务 `active`。
