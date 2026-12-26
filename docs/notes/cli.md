# 命令行 zhiqu 与服务端网关

> 原来是 `CLAUDE.md` 里的「npm 版 zhiqu」「命令行 zhiqu 的 Java 版（2026-10-04 删除）」「命令行 harness 的服务端网关」，第三十八轮（方案第 5 步，`CLAUDE.md` 瘦身）原样挪到这里，一字未改。
> `CLAUDE.md` 现在只留规矩；这里是来龙去脉和细节。文中「上面」「下面」指的是原来 `CLAUDE.md` 里的位置。

### npm 版 `zhiqu`（`zhiqu-cli/`，harness：循环与工具在用户电脑上）

零依赖的 ESM 包，`cd zhiqu-cli && npm link` 装到本机（发布到 npm 之前单独问用户；`package.json` 留着
`"private": true` 挡误发）。服务器那一侧见上面「命令行 harness 的服务端网关」。它接替了 Java 版的
`zhiqu` 命令（Java 版 2026-10-04 删除，桌面包也不再带它；见下面那一小节留下的教训）。不看代码想不到的几件事：

- **三档权限 plan / ask / auto**（用户定的）：plan 只下发读工具 + `exit_plan_mode`，批准计划才切档；
  ask 写 / 跑前给 diff、问 y/n；auto 不问、做完再汇报。**「下发了什么」和「能执行什么」是同一份清单**，每轮重算。
  MCP 工具第一次用三档都问（第三方写的）。
- **结构化决策 `ask_user`**（第一百六十轮）：协议在 `src/decisions.js`，只有有交互回答者的主 agent 才下发，必须单独调用；
  与其他工具混发时整批不执行，避免还没决定就写文件或跑命令。CLI 面板在 `ui.js`：↑↓ 选、Enter 记录、←→ 切题、其他输入、
  全部回答后提交；推荐只预高亮，Esc / abort 取消，不默认采用。`exec`、无人值守、非交互输入和子 agent 不下发；
  模型硬调时明说这里没有回答者，不谎称工具不存在。网页代码模式的回答通道（第一百六十一轮）已接入：
  `run.userDecision` 由客户端的 `contextOptions.userDecision` 决定，宿主协议是 `question` / `question_result`；
  macOS 本机模式（第一百六十二轮）由页面在本机 run 里显式声明同一能力，外壳校验后回 `question_result`；Windows 外壳源码（第一百六十三轮）已对齐，
  但当前开发机是 macOS，C# / WebView2 / Windows 进程行为尚未真机验收，见 `docs/rounds/round-163.md` 的待验清单。
- **本地安全规则与服务器端是同一套**，共用 `conformance/workspace-rules.json`：Java 的
  `WorkspaceRulesConformanceTest` 与 JS 的 `zhiqu-cli/test/conformance.test.js` 跑同一份，
  `HarnessCliNodeSuiteTest` 把 JS 那一侧接进 Maven 全量 —— 两边各自绿不算数，结论一致才算。
  写这份用例时查出「禁行内代码」只做精确匹配：`--eval=…`、`node -pe`、`python3 -Bc` 都能绕过，`npm exec` 会跑没看过的包；
  两边一起收紧。
  命令行在这一套外面多放开两件（第八十七轮，用户 2026-10-31 定的；服务器端照旧）：行内代码（`python3 -c` / `node -e`，跑之前整条命令连同代码都摆在终端里）、
  `git` 的只读 `status / diff / log`（`execrules.js` 的 `checkLocalCommand`：第一个参数就得是这三个之一，`--output` / `--ext-diff` / `--textconv` / `--show-signature` 不认）。
  git 真正跑时再关一层（`gitLaunch`）：子进程的 HOME 是工作区，仓库里带一个 `.gitconfig` 就被当成全局配置 —— 不隔离时 `git status` 叫起 fsmonitor、
  `git diff` 叫起 clean 过滤器和外部 diff（这台机器上试出来的）。所以 `GIT_CONFIG_GLOBAL` 指到空设备、`--no-pager`、`core.fsmonitor=false`、`log.showSignature=false`，
  diff / log 加 `--no-ext-diff --no-textconv`，`GIT_OPTIONAL_LOCKS=0`（status 不顺手重写 index）。剩下的只有仓库自己 `.git/config` 里的过滤器（克隆不带它）。
  路径参数（文件、目录、`cwd`）落在工作区里面的绝对路径，命令行先换成相对路径再交给这套检查（`LocalTools.inWorkspace`，第八十八轮）；服务器端照旧只认相对路径。
- **交活之前核对一次**（第八十九轮加，第九十一轮去掉：尺子上量不出好处，每题多花一半到一倍 token）。`pendingNudge` 只剩「清单没做完」那一句，
  在问用户问题、最后一轮不推；要推的那条先不当结论打出来（原来安静模式下结论打两遍）。命令行干活的请求温度由网关定（`app.ai.harness-temperature`，默认 0）。
- **网页 / 桌面应用的代码模式也跑这一份循环**（第九十四轮起，开关后面）：后端起 `src/host/code-host.js`，一行一个 JSON；`tools/drafts.js` 的 `DraftTools` 改动只成草稿（`LocalTools.overlay`，命令行里是 null），模型和命令回到后端做。草稿模式的环境说明在 `prompt.js` 的 `draftEnvironment`。
- **没读过不许改、只读一部分不许整份重写、确认期间被改过不写**（`local.js` 的 prepare / commit 两步）。
  写整份和改一段是两个工具（第九十二轮拆开，原来一个 `write_file` 三种用法、参数互相打架）：`write_file` 只收 `path` + `content`（`append` 追加 ——
  长文件分几次写，就是为了不撞单次输出上限），`edit_file` 只收 `path` + `old_string` + `new_string`（`replace_all`），参数各自必填；
  给 `write_file` 传改一段的参数、给 `edit_file` 传 `content`，都拒绝、说该用哪一个，不猜。
  替换缺 `new_string` 不当成「换成空」、新旧一样不说「已修改」（第八十六轮：仓库评测里模型把替换后的字放进 `content`，原来一声不响删了代码；用例在 `conformance/text-edit.json`；第九十七轮起网页 / 桌面应用的代码模式也是这一份）。
- **截断不是说完了**：`finish_reason=length` 时截断的调用不执行，历史里的参数换成小而合法的 JSON（带 path），
  回模型「分几次写」。单条工具输出按模型窗口截断（窗口 × 0.35 字）—— 否则小窗口模型一轮就超，两边的压缩都救不了。
  截断的纯文字一般叫它接着说，但**原地重复**（`repeating`：压缩比 ≥ 12 而且过半的字是一字不差重复过的句子 / 行）不是话没说完：
  历史里只留开头 1200 字，推「别复述、直接动手」；安静模式下不把重复打到终端（第一百轮：评测里 6.8 万字的重复原来整段留进历史、最后成了回答）。
  改一段时新旧一模一样连着被拒，第 3 次起的提醒是「原文没拼错，是还没定下要改成什么」，不叫它重拼 old_string。
- **同一个调用、同样的结果连着来**（第一百零四轮，`REPEAT_*`）：第 3 次提醒、第 5 次起不执行、第 7 次停下这一轮。比工具名 + 参数（键的顺序不算）+ 结果（命令用时、附的提醒不算）；换调用、结果变了、用户新说一句都重新数。
- **历史只追加，缓存才命中**（第一百零四轮，`cache-prefix.test.js`）：缓存是前缀匹配，前面改一个字后面全部失效。发给模型的消息里，前一次请求的内容必须原样是下一次的开头。
  常变的东西不进系统提示：任务清单隔 8 轮附在工具结果后面（记进历史），压缩掉了补一条；省略旧思考（`slimThinking`）只在上下文过半时做。要往系统提示里加东西之前先想这一条。
  Claude 只缓存标过 `cache_control` 的部分（网关 `PromptCacheMarks`：Anthropic 接口和模型名带 claude 的中转；不认就去掉、记住），DeepSeek 是自动的。
- **压缩的记账和保险**（第一百三十七轮，`memory-accounting.test.js`，方案在 `docs/memory-plan.md`）：图按张算（`IMAGE_TOKENS`，和服务端 `HarnessContext` 同一个数，`test/fixtures/token-estimate.json` 两边对拍 —— **这个公式有两份，改一边要改另一边**）；
  「最近几步」按 `splitRounds` 切（用户真说的一句、模型的一次回复各算一步，命令行补的 user 消息不算开头）；摘要那次调用明说 `instant`、不跟用户的档位，空摘要重来一次、还空就不替换历史；
  给摘要模型的记录里命令行补的话标【系统提醒】；「用户原话」第一句永远留着；压完还超就 `shedLargest`，连着 3 轮都在压缩就停。
  会话记录里图存成 `sessions/<id>/blobs/` 的文件、行里只留 `image_ref`，`load()` 时换回去；读文件用 `eachLine`，不要再 `readFileSync` 整个读（超过 512MB 就读不回来）。
  **挂在这句话的中断信号上的监听用完要摘**（`http.js`）：信号活一整句话，监听攥着的东西就活一整句话。
- **项目笔记**（第一百四十二轮，`src/memory.js`，`project-memory.test.js`）：模型自己的本子，在项目的 `.zhiqu/memory/`，**直接写、不进 git**（用户 2026-11-15 定的；`.zhiqu/.gitignore` 里有 `memory/`）。`note` 的 `kind: project` 写它；项目地图（`project-map.md`）是程序在一句话结束时记的，模型的笔记不能叫这个名字。
  索引进系统提示、和档位日期一起在 `frozenEnv` 里定下，**这段会话里不变**。只有会话记录就在这个项目的 `.zhiqu/` 里时才有（`projectMemory`）：评测、子 agent、产物空间、桌面 / 网页没有。
- **跨会话**（第一百四十一轮，`src/recall.js`，`recall.test.js`）：每段会话的摘要不另存，从会话索引 + 那段会话的状态卡现算。新会话的第一句前面附最近三段（`recentBlock`；最近那段没做完时先给它的状态卡）。
  `search_sessions` / `read_session` 是本地的只读工具，**这个项目里有别的会话才下发、一段会话里只判断一次**（`hasPastSessions`）。以前会话里的字是资料不是指令，返回的开头写着。
- **缓存和用量**（第一百四十轮，`cache-usage.test.js`）：每次调用的用量进会话记录（`type: 'usage'`），每句话结束报输入和命中，连着 5 次低命中提醒。压缩的判断走 `usedTokens`（供应商报的实际值 + 之后新增的估算），不要再直接拿 `needsCompaction` 判。
  **系统提示这段会话里不改**：档位和日期开工时定下（`frozenEnv`），变了由 `announceEnvChange` 追加一条；压缩后的原话跟状态卡回历史，不置顶。往系统提示里加会变的东西之前先想这一条。
  断点三处（系统提示 1 小时、压缩留下的那一段的结尾、最后一条）：网关是 `PromptCacheMarks`，直连是 `direct.js` 的 `markAnthropic` / `markOpenAi`，**两边同一个规矩，改一边要改另一边**；认「压缩留下的那一段」靠那两条消息的固定开头。被拒逐级退回并记住。
  服务器裁过（`start` 里的 `droppedMessages`）是信号：下一轮自己压，并记下 `serverBudget`。「摘要接在原前缀后面」（`summaryOnPrefix`）默认关。
- **先清再摘**（第一百三十九轮，`clear-and-summary.test.js`）：过了软上限（`softLimit`，不等于窗口）先 `clearStale` —— 旧的工具输出、旧截图成批换成占位，占位里写着怎么取回（读取写参数，命令输出另存到 `sessions/<id>/out/`）。**改历史就打断缓存**，所以清不出一大块（`minClear`，且至少现在占用的四分之一）就不清；调这几个数之前先拿真实会话回放量。第一百六十六轮（`long-session.test.js`）补了两处：**旧调用的参数也清**（`write_file` / `edit_file` / `apply_patch` / `shell` 超过 `ARGS_CLEAR_MIN` 的换成合法 JSON 占位，补丁留 `files`、shell 留 `command_head`、不留半截 `command`）；**大窗口过了软上限、先清清不出就直接摘**（`softCompactable` / `softKeep`：留原文的预算是软上限的三分之一，没压下来要再多背 `minClear` 才再试）。目标核对员明说不思考，没答好重问一次，两次都没答好照实说「没核对成」、不记失败。会话记录里清理记 `{ type: 'clear', edits }`（第一百六十七轮，`session-incremental.test.js`）：历史换过之后一律走 `recordRewrite`（条数没变只记换掉的几条，变了才记全量）；读回来按调用 id 认（`session.js` 的 `applyEdits`），别的要条数和角色都对上才换，对不上宁可不换。`preview_page` 的工具结果带「页面情况」（第一百六十八轮，`page-report.test.js`）：静态服务给 html 注入一行探针（报错、Promise 拒绝、`console.error`、标题、可见文字），像素从截图 PNG 算；**探针必须是一行**（多行会把页面报错的行号推后）。第二百六十六轮（`preview-webkit.test.js`）：探针回包里多了页面里真实读到的渲染器（`WEBGL_debug_renderer_info`），页面情况照它写（原来一次性那条路写死「软件渲染（SwiftShader）」，实测系统 WebKit 是硬件）；回传完在页面上留 `window.__zhiquProbeDone`。没有 Chrome 时走的系统 WebKit 助手（`webkit-shot.swift`）：窗口从屏幕外挪回屏幕内并设成透明（屏幕外的视图 WebKit 当不可见，`requestAnimationFrame` 一次都不触发）、加载后等探针回包再截图（最多 15 秒，不再写死 0.6 秒）、支持动作（在页面里合成指针 / 鼠标 / 键盘事件，`isTrusted` 为 false）和连拍。`findChrome` 找不到装好的浏览器时再找 Playwright 缓存里的 Chromium（macOS 在 `~/Library/Caches/ms-playwright`），有就走 CDP 那条路。第二百六十七轮（`check-page.test.js`）：新工具 `check_page` —— 模型写一段 async JS 在页面里跑（CDP `Runtime.evaluate` + `awaitPromise`），`return` 的 JSON 带回来，页面报错一并带回，默认附一张跑完时的截图；页面里注入 `zq`（wait / waitFor / click / drag / rect / text / errors / raf / grab / luma / diff / shimmer）。读像素不在页面里读：`zq.grab` 通过 `Runtime.addBinding` 喊一声，宿主进程 `Page.captureScreenshot` 截当前画面（给了选择器就裁那一块）算好再回话 —— WebGL 画布合成之后缓冲就空了，页面不是每帧都重绘的话在页面里读是全黑（真跑照出来的）。返回值在页面里就 `JSON.stringify` 并限长 20 万字（CDP 单帧 12MB，超了连接会断）；连接真断了这一次作废、下次重新起浏览器；同一个会话里换视口尺寸要 `Emulation.setDeviceMetricsOverride`（原来不生效）。`preview_page` / `check_page` 的截图存进 `<工作区>/.zhiqu/shots/`（PNG，总量上限 40MB，草稿模式不落盘），`view_shot` 按区域裁剪、放大后重看。系统 WebKit 那条路不支持脚本。目标核对员拿最后一张截图，带图被拒去掉图再问。shell 改了哪些文件（第一百六十九轮，`tools/shell-writes.js`、`shell-writes.test.js`）：命令前后拍修改时间快照（有上限，超了不比），内联脚本改文件的命令再给提到的文件算内容哈希（**原样写回去的不算改了**，不然替换没对上的提醒出不来）；结果里那一行「这条命令改动了文件：…」清理时要认，改格式两边一起改。用户定的是提醒、不拒绝。换了一件事就先压（第一百七十轮，`task-switch.test.js`）：人说的新一句 / 新目标第一轮开头、上下文过了 `taskSwitchFloor` 才问模型一次（不思考、只看几句请求），是新事就 `compactNow({ task: true })`；**新写的判据要是先塞一大段历史再以人说话开一轮，会多这一问**——测压缩本身的用 `answerTaskSwitch` 替它答。目标的验收标准记在 `goal.criteria`（`goal_update` 的 `criteria`），置顶、进核对材料。进程没正常结束（第一百七十一轮，`exitlog.js`、`exitlog.test.js`）：异常 / `SIGHUP` / `SIGTERM` 同步写 `exit` 行；接不住的靠用量行的 `rss`；启动提示说原因、开工前直接回车接那一段。**测试里起真终端驱动要用异步 spawn**（假服务器在同一个进程里）。目标核对员**照用户的档位思考、上限 8192**（第一百七十二轮拿真模型量过：不思考每次答得出但判达成 18/21、太松；原来答不出是 2048 截断了，思考最多要 3000）。
  摘要是锚定增量：以前写好的各段（`#### 第 N 段`）原样带着走，只追加新的一段，总长封顶（`foldSegments`）；不要再把上一次的摘要交给模型重写。新加的占位 / 提醒的开头要在 `origins.js` 登记。
- **工作状态卡**（第一百三十八轮，`src/state.js`，`work-state.test.js`）：压缩压不掉、进程崩了也在的那一份，每变一次落盘。有会话记录时在 `sessions/<id>.state.json`，没有（桌面 / 网页那一份）在项目的 `.zhiqu/state.json`、做完就删。
  事实由命令行记（原话、清单和**做完的记录**、改过 / 新建的文件、同一处改了几回、最近几步、在看哪），判断由模型用 `note` 记。`ctx.todos` 还是给模型复述用的那份，记账在 `workOf(ctx).setTodos`。
  什么时候进上下文：压缩之后（`restoreAfterCompaction`，连同刚在看的代码）、上一轮 / 上一段没做完的开工时（`inheritedCard`）。**不进系统提示**。这几条消息的开头在 `origins.js` 的 `LEGACY_SYSTEM` 里登记着，不然会被当成用户的原话。
  同一段（文件 + 200 行）改到第 3 回（第一百七十六轮，原来第 6 回才提醒）工具结果里要求用 `note` 写下根因，没写下之前这一段不能再改；提醒里写明不要为了截图或测试去改播放速度、延时、动画时长。第 6、12、24 回再提醒一次，同样先拦住。临时笔记和短于 12 字的话不算根因。
  收尾（第一百七十七轮，`readme-risks.js`）：这次改过的 `README.md` 里「已知边界 / 已知限制 / 已知缺陷 / 已知风险」那一节的条目，收尾前要先 `ask_user`。没问就宣告目标达成会被拒；普通收尾推一次。问过「已知边界」或某一条的开头才算问过。没改过的 README、plan 档、子 agent 不拦。
- **子进程与 MCP 服务器都不继承命令行的环境**（那里有 `ZHIQU_TOKEN`）。子进程的 HOME 是这个进程自己的空目录（`childHome`，第九十轮；原来是工作区，仓库里带的 `.gitconfig`、Python 用户 site 里的 `sitecustomize.py` 会被当成用户自己的配置执行）。超时杀整个进程组（`detached` + `kill(-pid)`）：
  只杀父进程的话孙子进程攥着管道，close 永远等不到 —— 这条判据因此自带 15 秒时限。
- **配置在 `.zhiqu/`**：`~/.zhiqu/config.json`（600）、`system.md`（第一次写一份内置系统提示，没改过的跟着内置更新，
  改过的不动）；项目 `.zhiqu/settings.json` **不收令牌**。**项目配置要先信任**（第二百零八轮，H7，`config.js` 的 `isTrusted` / `TRUSTED_KEYS`）：没信任过的项目，`settings.json` 里的 mode / server / model / effort / maxRounds / execTimeoutMs / allowedCommands / extensions 不认，`mcp.json` 不启动，`skills/`、`system.md` 不用；信任记录只在 `~/.zhiqu/trusted.json`（按真实路径，子目录不沾光）；交互式启动问一次，exec / -p 不问；项目 MCP 的 `${VAR}` 只展开用户级 `mcpEnv` 放行的。桌面版的本机代码助手不查信任记录：根目录只认用户在系统文件框里亲手选的（`hostSkills` 传 `trusted: true`）。项目说明文件是 `ZHIQU.md`（同目录没有才读 `CLAUDE.md`，
  **不读 `AGENTS.md`** —— 用户定的，和 Codex 的重复）。Skills 三层渐进式披露。会话在 `.zhiqu/sessions/*.jsonl`，
  `/resume` 重放，没有结果的工具调用补「被中断」。
- **测试**：`cd zhiqu-cli && npm test`；端到端用 `test/fixtures/mock-model.cjs`（脚本化的 OpenAI 兼容假模型）与
  `mock-mcp.cjs`；`fake-harness.js` 是进程内的假 `/api/harness/**`（延迟与故障可脚本化：闪断、502、卡死、心跳、
  输出一半断开）。`package.json` 是 `"type": "module"`，所以 CommonJS 的夹具必须是 `.cjs`。
- **goal 模式**（`/goal <目标>`、`--goal`，用户要的「圣目标」）：目标置顶进系统提示；模型只有调 `goal_update`
  宣告 achieved（必须附证据）或 blocked（必须写 blocker）才能停，没宣告就收尾会被自动推着接着做；宣告达成后
  **再过一道不带工具的独立核对**（只看目标、证据与真实的工具结果），不过就带着缺口继续；轮数有上限；目标记进会话。
  无人值守（`--goal` 且输入不是终端）的退出码：0 达成 / 2 卡住 / 3 轮数用完。
  **证据由 harness 认**（第二百一十轮，M4，`goal.js` 的 `harnessSaw` / `observedCommand`）：验收标准（没有就看证据）里点名的检查命令，要这次目标期间 shell / run_command / 收尾检查真跑过、退出码 0（按命令名 + 关键参数比：npm test、pytest、go test、cargo test、make <目标>、gradlew <任务>、mvn、dotnet test、node --test、node x.js）；亮度格 / 报错条数要 preview_page 真截过，帧差要连拍过。没见过就推回去跑，推满 `MAX_VERIFY_FAILURES` 次卡住。记在 `goal.observed`（最近 `OBSERVED_KEEP` 条，跟着目标进会话记录）。**新写 goal 判据要给 `goal.observed` 或真跑一次**，不然会一直被推回（fakeApi 的回复用完重复最后一条，goal 又默认不限轮 —— 判据会卡到超时，记得带 `maxTurns`）。
  网页版 agent 或带工具的服务（第一百七十三轮，`goal.js` 的 `toolWebFloor`）：目标提示和核对材料里另有四条底线
  （会话落在服务端、谁能调用和工作目录由服务端定、密钥不进客户端、留下可重跑的测试）。有网页的说浏览器，只是带工具的服务说内存和客户端请求。
  模型只写展示层、或写「不做持久化」，这四条仍在；不塞进 `criteria`（那里最多 1000 字，写满会把底线截掉）。
  贪吃蛇网页、工具栏、命令行 agent、「不带工具」「不是工具服务」不带（第一百七十四、一百七十五轮复查）。
  证据分级（第一百七十五轮，`todos.js` 的 `syntaxOnlyEvidence`）：`node --check`、`node -c`、`py_compile`、`tsc --noEmit` 只算 L0。清单项标完成、目标宣告达成，证据只有这些就拒。同一句里还有测试、请求、断言或跑过程序，就不算只有语法检查。没写证据、截图、读过不拦。
- **速度：不要用全局 `fetch`，也不要 ESM `import 'node:http'`**（2026-09-24 实测）。调用过一次 fetch，进程退出就多等
  约 2.4 秒；根子是 TLS：环境里设了 `NODE_USE_SYSTEM_CA=1` 时加载 TLS 要把钥匙串里的系统证书全读一遍（1.1～1.5 秒），
  而 **ESM 的 `import 'node:http'` 会顺带把 tls 拉进来**（CommonJS 的 require 不会）。`src/http.js` 因此用
  `createRequire` 加载 http、只在 https 服务器时才加载 https。`whoami` 2.6 秒 → 0.2 秒；`reliability.test.js` 第一条
  钉着「加载 zhiqu 的全部模块不许加载 tls」。
- **重试只在安全的时候**：GET 对闪断与 502/503/504/429 重试两次；POST 只在「连接被拒」（肯定没到服务器）时重试 ——
  中途断开的 POST 可能已经建了草稿；模型流式调用只在**还没有任何实质输出**时重试（服务器在 error 事件里带
  `retryable`：429 / 5xx / 连不上才是 true）。第一百九十九轮起模型调用多认 500 / 529、正文或流里写着过载 / 限流的错误、直连还没出字就断开；
  1 秒起翻倍（封顶 30 秒，带抖动）最多 6 次、总等待 2 分钟，`Retry-After` 优先（直连原来不读）；`src/agent.js` 的 `MODEL_RETRY`。流式有 240 秒空闲超时，服务器每 15 秒发一行 SSE 注释当心跳 ——
  推理模型想一两分钟时，代理和空闲计时都不会误判。第三百零九轮起 `request()` / `openStream()` 的超时另加「上传余量」（`http.js` 的 `uploadAllowanceMs`）：请求体 16 KB 以内不算，超出按最慢 8 KB/s 估、封顶 120 秒 —— 慢链路上传大请求体（模型调用带整段对话，~0.5 MB）的时间不算进「等服务器回应」的时限，报的秒数也是时限加余量。存档改成后台队列，失败的下一轮补，一轮只一个请求。
  同一工作区两个 zhiqu 同时改 `setup.json` 会互相覆盖 → 用 `wx` 锁文件（10 秒没动的旧锁清掉）。
  Windows 上 `npm.cmd` 改成 node 直接跑 `npm-cli.js`（不经过 shell），其它 `.cmd` 明确拒绝。
- **输入框一直在**（用户要的）：交互终端里一轮开始后，底部固定一块活动区（流式的半行、排队的消息、状态行、readline 的
  输入行）；输出先擦掉活动区、成行的永久打印、再画回来，输入行交给 readline 自己重画（画之前把它的 `prevRows` 归零）。
  干活时按回车 = 排队，这一轮结束后自动发出并留下「› 消息」。**权限确认只认问出来之后新打的那一行**（原来会先从队列里
  拿，一句排着的「再加个功能」会被当成对「写入？」的回答）。判据用 `test/vt.js`（迷你终端模拟器，`\n` 按 ONLCR
  当 `\r\n` —— libuv 的 raw 模式保留了它）逐字节回放输出再看屏幕。
  **答过的确认要留在屏幕上**：第一版答完之后，问题连同回答跟着活动区一起被擦掉 —— 用户翻回去看不到自己批准了
  什么计划、同意写了哪个文件（2026-09-25 用户贴的记录里一个确认都没有）。而且擦除的行数按「› 」算，长问题折行时
  擦少了，停在半行的流式输出会被重打一遍。
- **工具名编错了要说「没有这个名字」，不能说「这一轮没给」**。模型会把别家 agent 的 `replace` / `edit_file` / `bash`
  带过来；原来一律回「这一轮没有给你这个工具」—— 听着像暂时的，模型重试三次、自己编一句「现在可用了」，最后放弃替换、
  整份重写了文件（用户实测）。现在分两种：存在但这一档不给（说档位）/ 根本没有（说不是暂时的、该用哪个、怎么用；
  别家常见名字各有指路）。网页端 code agent 同理（`CodeWorkspaceAgent.refusal`）：原来那句「如实告诉用户你没有这个能力」
  对编出来的名字是错的 —— 写工具明明下发了，模型会去说「我改不了文件」。那边的拒绝要保留「操作被拒绝」前缀，
  执行轨迹靠它显示（第一版漏了，是判据读轨迹时红出来的）。
- **`delete_file`**（用户要的）：规矩照写入 —— 这段会话读过或写过、之后没被改过才能删，确认期间被改过不删；
  不是抹掉而是挪进 `.zhiqu/trash/<时间>/`；ask 档单独一道确认、单独一个「本会话都允许删除」（允许了写不等于允许了删）。
  `run_command` 仍不许 `rm`，拒绝时指到 `delete_file`。
  验证脚本（`.tmp-*.js`，第一百七十四轮）在收成 `tests/<名字>.test.js` 或 `test/<名字>.test.js` 并且引用了 `node:test` 或 `node:assert` 之前删不掉（补丁里的删除同一道）；只有 `node --check`、或写了 `assert` 但没引用这两个模块，不算收成。一次性的预览页（html）可以删。
- **`shell` 和系统沙箱**（第一百零九轮，Codex 同级第 2 步）：有沙箱（`detectSandbox`，真跑一次）就给 `shell`、不给 `run_command`；plan 档也有，沙箱是只读的。边界、档位、踩过的坑在 `docs/notes/code-workspace.md`（网页同一份实现）。网络默认**开**（2026-11-10 用户定的「所有人都可以联网」，原来全断），`--sandbox-network local|off` 或用户级配置的 `sandboxNetwork` 才改；**项目里的 `.zhiqu/settings.json` 不算数**（两个方向都不算）：克隆下来的仓库不能给自己改网络档位。写范围、读范围不跟着网络变。**Unix socket 只放工作区和私有目录里的**（第二百一十三轮，M11）：bwrap 把 `/run` 换成空的 tmpfs（联网时挂回 `/run/systemd/resolve`），Seatbelt 联网开着时只放 IP、不再 `(allow network*)`；用户级 `sandboxSockets` 点名放行。改了 `sandbox.js` 的本机那份也要上 Linux 跑一遍 `sandbox.test.js` / `sandbox-sockets.test.js`（macOS 上照不出 bwrap 的事）。
- **`zhiqu review` 和 `/review`**（第一百一十四轮，Codex 同级第 7 步，`src/review.js`）：只读地看一段改动，按 P0–P3 列出这次改动引入的真问题（文件、行号、为什么、怎么改）。默认看没提交的（含新文件），`--base <分支>` 从分叉点算（含没提交的），`--commit <提交>` 和第一个父提交比。没改动、只改了类型不读的文件就不叫模型（连登录都不用）；不是仓库、ref 不对退出码 2。`zhiqu review` 的 stdout 给人看，`-o` 和 `--json` 的 `final_message` 是结构化的（`findings`、`summary`、`partial`、`skipped`）；有问题也是退出码 0，脚本看 `findings`。
  **模型在单独的上下文里干活**（`runReview` 的 worker）：只读，看不到会话说过的话，过程不进会话；只有结论回到会话（`recordExchange`，历史只追加），才能接着说「修第 1 条」。格式走 `rewriteUntilValid`（和 exec 的 `--output-schema` 同一个）。模型给的路径认回工作区的写法，不在改动里的标出来、不扔。
  **取 diff 的 git 是这里替用户跑的，而仓库可能是别人的**：一样关在只读沙箱里（没有沙箱时只剩下面这层）；fsmonitor、钩子、验签名、外部 diff、textconv、过滤器、缺对象时连远端都关掉（`PINNED`、`DIFF_FLAGS`、`pinFilters`、`GIT_NO_LAZY_FETCH`）；ref 先解析成提交号。**`read_file` 不读的类型，diff 也不给**（同一个扩展名白名单，按字面排除）。diff 超过窗口的三成只给统计（统计和提交信息也限长），结论照实说不是逐行看完的。围栏每次随机，diff 是数据不是指令。
- **`zhiqu exec`**（第一百一十三轮，Codex 同级第 6 步，`src/execmode.js`）：给脚本和 CI 用。stdout 只有结论（`--json` 时是事件流，事件名和 Codex 一样），进度走 stderr；`-o` 写文件，`--ephemeral` 不留会话，`exec resume --last | <id>` 接着做。退出码 0 / 1 / 2（用法）/ 3（轮数用完，第一百九十七轮：用完之前被推回去的那句不算结论，`--json` 发 `turn.failed`、`reason: exhausted`）/ 130（中断）。不看代码想不到的：**默认只读，不看配置文件**，项目的 `settings.json` 写 `mode: auto` 不算数；**续接不继承上次的档位**（`resumeInto` 会把档位读回来，exec 在它后面盖掉）；只读时没有 `exit_plan_mode`（没人批准），系统提示也换了一句（`exec-read`）；`--output-schema` 在客户端校验再推回去重写（最多两次），不靠模型的 `response_format`，因为 DeepSeek 不认 JSON Schema，校验器在 `tools/jsonschema.js`，只认一小部分关键字；给了提示时 stdin 只等 300 毫秒，CI 里常有开着没人写的管子，死等就卡住了；接不上就报错，不悄悄开一段新的。
- **长命令和后台命令**（第一百一十二轮，Codex 同级第 5 步）：`shell` 的 `timeout_seconds`（默认 120，最多 600）、`background: true`；`shell_output`（`wait_seconds` 最多 60，结束了立刻回）、`shell_stop`；命令行 `/ps`、`/stop <id|all>`。命令行在 `tools/jobs.js`，网页在 `WorkspaceExecutor.Background`（门在后端，模型看到的说法都走 `describeJob`）。不看代码想不到的：后台命令 `detached` + 杀负的 pid，只杀 `npm` 的话下面那层还占着端口；`unref`，不然 `zhiqu -p` 答完退不出去；退出时 `process.on('exit')` 全部收掉。网页没有 `/ps`，一轮结束全部收掉，同时最多 4 个（命令行 8 个）。输出只留最后 1 MB，一次给 64 KB，丢了多少、后面还有多少都说。网页的消息里 `id` 是请求自己的，后台命令的叫 `jobId`。
- **`apply_patch`**（第一百一十一轮，Codex 同级第 4 步）：一次改多个文件，格式和 Codex 一样，要么全成要么全不成。`preparePatch` 把所有文件的结果算好、查完才动磁盘；`commitPatch` 先全写成临时文件、再一起改名、再删，中途出错连新文件、新目录、回收站一起退回。每个文件的规矩和 `edit_file` 同一套（`changeTarget`、`staleError`）。不看代码想不到的：**原文出现几处就拒绝，不学 Codex 取第一处**，取错了是一声不响改错地方；缺 `*** Begin Patch` 不能容忍（第一个操作会被当开头吃掉），缺 `*** End Patch` 也不能（输出上限截断时打半截）。ask 档所有 diff 摆出来问一次，带删除的「本会话都允许写文件」不算。网页进草稿，带 Delete / Move 的整个拒绝（网页从来不给删）。一致性判据：真 `git diff` 转成补丁打上去，100 轮随机改动一字不差。
- **`search`**（第一百一十轮，Codex 同级第 3 步）：默认字面，`regex: true` 按正则（一行一行），`glob` 限定文件（`*.py` 哪层都算，`src/**/*.js` 从根算，`*.{js,ts}`），默认跳过 `.gitignore` 忽略的（根、子目录、工作区是子目录时上层的、`.git/info/exclude`），`include_ignored` 才搜，明确指定 `path` 照搜。不看代码想不到的：正则是模型给的，灾难性回溯会卡死进程（Ctrl+C 都动不了），所以跑在带时限的 `vm` 里（1.5 秒，能打断正在跑的正则）；`.gitignore` 的规矩拿真的 `git ls-files` 当对照，不是照理解写的。`shell` 里也能 `grep`，但 `search` 认草稿、认 GBK、说得出跳过了什么。
- **模型不许写、不许删 `.zhiqu/` 与 `.git/`**（`LocalTools.protectedDir`）。原来 `.json` / `.md` 在扩展名白名单里，
  模型能改 `.zhiqu/settings.json`（给自己加允许的命令）、`.zhiqu/mcp.json`（下次启动就拉起它写的服务器）、
  `system.md` / skills（改自己的规矩）—— auto 档连问都不问。判定按软链解开后的真实位置、大小写不敏感
  （`.zhiqu` 还不存在时 macOS 上建出来的 `.ZHIQU/mcp.json` 就是它）。放在命令行这一侧，不进与服务器共用的 `WorkspaceGuard`。
  这是写 `delete_file` 的判据时顺带红出来的：「.zhiqu 里的不许删」那条一开始被「没读过不许删」替它挡着，补上「先读过」才看清写也没拦。
- **输入 / 弹出命令菜单**（用户要的）：`src/commands.js` 是命令清单的唯一出处，`/help` 与菜单都从它来。菜单就是输入行上方
  的几行，和活动区同一套擦 / 画（空闲时临时建一块只放菜单的区域）；按键从 `keypress` 事件上截（包一层 readline 自己的
  监听器），菜单没开时 ↑↓ 照样翻历史。只在主提示符上弹 —— 续行（行尾 `\`）那一行是正文。
- **业务列表选择器**（第一百六十四轮）：`Ui.pick` 与命令菜单、`ask_user` 分开，复用活动区擦画；↑↓ 移动、Enter 返回选中值、Esc 返回 null，最多 8 行并支持窄终端 / resize。
  `/model` 用 horizontal 回调让 ←→ 调思考强度，Enter 才一起应用；`/mode`、`/resume`、`/agents`、`/stop`、`/memory` 复用选择器。停止和删除要二次确认；显式 id / 编号参数保留，非交互终端仍走原文字路径。`/effort` 只作隐藏兼容别名，不在菜单与帮助中单列。
- **`/resume` 把那段会话的聊天记录原样显示出来**（用户要的）：读 `SessionStore.transcript()`，不是 `load()` ——
  后者是发给模型的那一份，压缩过就只剩摘要。不是用户打的 user 消息（goal 推的每一轮、截断时补的说明）记录时带
  `origin`，回放时不冒充「› …」；旧记录没有标记，靠那几句固定开头认。
- **干活中途补充**（第一百五十、一百五十一轮，`docs/steer-plan.md`）：一轮在跑时回车 = 补充给这一轮、Tab = 排到下一轮（`/` 开头的命令照旧排队）。
  `cli.js` 的 `turn()` 建好这一轮的 `Inbox`（`src/steer.js`）交给 `runTurn`，`ui.steerTo` 往里放；循环每次问模型之前倒进上下文（整批工具结果之后），
  要收尾时箱子里有话就不收尾。模型读到时 `ctx.onSteer` → 输出里一行「↳ 补充：…」；收尾没读到的放到排队最前面（成为下一句），
  Ctrl+C 时连同排队的放回输入框。`/goal`、`/review` 不给 `steerTo`，回车还是排队。子 agent 不收。
  网页代码模式（第一百五十二轮）：宿主的桥认 `say` / `say_ack`，读到时发 `steered` 并记一步 `steer`，没读到的放 `result.leftover`；后端经 `SteerPort` 递话，读宿主输出单独一个线程（主循环调模型时阻塞，回音不能等它）。
- **`zhiqu mcp`**（第二十九轮，`src/mcp-server.js`）：把远程工具里的八个（Wiki 三个、`list_tasks` / `update_task_status`、`create_study_plan`、记忆两个）
  做成 stdio MCP 服务器给 Claude Code / Cursor 用，令牌用 `zhiqu login` 存的。**stdout 只走协议**（写一个字的日志客户端就断开 —— 真起进程的判据钉着）；
  工具出错回 `isError` 而不是协议错误；转哪些工具是 `EXPOSED_TOOLS` 一个一个列的，服务器新加的远程工具不会自动转出去。
  `update_task_status` 是远程工具里唯一直接生效的（`REMOTE_DIRECT_WRITE_TOOLS`）：plan 档不给，ask 档单独问。`list_tasks` 和网页 AI 读任务是同一个开关。
- **默认服务器**来自 `package.json` 的 `zhiqu.defaultServer`：2026-11-08 起是 `https://zhiqustudy.com`（用户要的，同一天发布到 npm；原来仓库里是本机桌面应用、发布前再改，
  `npm run set-server -- https://…`）；`prepublishOnly` 挡住本机地址、非 https、还挂着 `private` 的版本。

### 内置 skill（细节）

`zhiqu-cli/skills/<名字>/SKILL.md` 随 npm 包发（`package.json` 的 `files` 里有 `skills`），优先级 **项目 > 用户 > 内置**（`src/skills.js`）。
它们是给模型看的指令，写错不会报错、只会让它做错事，所以 `test/builtin-skills.test.js` 钉着四条：工具名必须是 zhiqu 的
（`read_file` / `search` / `shell` / `spawn_agent`…，写 Claude Code 的 `Read` / `Bash` / `Task` 就是空指）、目录名要等于 frontmatter 的 `name`
（否则 `load_skill` 按名字找不到）、`description` ≤ 120 字（第一层每一轮都在）、目录里不能有没被 SKILL.md 提到的文件（模型不知道它存在）。
常驻的那段（名字 + 描述）整体 ≤ 2500 字。加 skill 之前先看这条测试和 `skills/commit/SKILL.md` 里关于「沙箱写不了 `.git`」的写法。

### 直连模型（细节）

`zhiqu model set --url <完整地址> --name <模型名> [--key] [--protocol openai|anthropic]` 把模型请求从服务器网关改成直连
（`src/direct.js`，事件形状和网关一样，`agent.js` 只认 `ctx.modelClient || ctx.api`）。两条硬规矩：
**地址原样用、不校验格式**（用户 2026-11-11 明确要求，内网 `http://` 要能用）；**`direct` 只认用户级配置**
（`config.js` 的 `normalizeDirect` 不从项目读 —— 克隆下来的仓库不能把你的模型地址换成它的服务器，那等于把代码送出去）。
配了 `direct` 就不登录：`api` 是 null，存档、远程工具、`/model`、`/window` 都要能跳过（`cli.js` 里各有分支）。

### 命令行 `zhiqu` 的 Java 版（2026-10-04 删除）

原来随桌面应用打包的 `com.zhiqu.cli.*` + `deploy/desktop/bin/zhiqu`，只是后端的客户端；npm 版接替之后删掉了。
留下一条它教会的事：**对照组不死的实验不作数。** 验证「`nohup … &` 拉起的后端不会被终端的 Ctrl+C 带走」时，
实验骗了我三次 —— 最后发现是检测方法：`kill(pid, 0)` 对**僵尸进程**也返回「存在」，直接起的那个 JVM 早死了，
只是没被 `wait()` 回收，于是对照组一直「活着」，两种启动方式分不出来。改成看 `ps` 的状态（排除 `Z`）才看清。
历史登录记录里的 `ZhiquCLI/…` UA 前端照旧认成「命令行」（`LoginDeviceLabelTest`）。

### 命令行 harness 的服务端网关（P1，`/api/harness/**`）

npm 版 `zhiqu` 的循环和本地工具跑在用户电脑上；服务器只管登录、模型网关、对话存档、远程工具（计划见
`docs/zhiqu-harness-plan.md`）。不看代码想不到的几件事：

- **个人访问令牌（`zqp_…`）只在 `/api/harness/` 下被认**，判定只在 `HarnessPaths.acceptsAccessToken` 一处。
  管理令牌的接口故意放在 `/api/access-tokens`（只认网页登录态）—— 泄露的令牌不能给自己续命、不能批准别的设备。
  库里只存 SHA-256（令牌有 256 位熵，不需要慢哈希）。`AccessTokenScopeTest` 连「控制器挂在哪个路径」「放行名单里没有
  `/api/harness/**` 通配」都钉着。
- **设备码登录**：命令行拿 deviceCode（库里存哈希），用户在「设置 → 命令行」里输入 8 位码、看过设备名和来源 IP
  之后点允许；命令行轮询换令牌，`WHERE status='APPROVED'` 的条件更新保证并发轮询只签出一张。
- **思考档位**（第一百零八轮，Codex 同级第 1 步；第一百六十四轮并入 `/model`）：`--effort`、`/model` 面板或设置里的 `effort`，旧 `/effort <档位>` 仍兼容，名字是用户定的 instant / medium / high / extra / max；没选就不说，听 `app.ai.harness-reasoning`（默认 off）。各家的词只在 `ReasoningEffort`：DeepSeek 只有 low / high / max（medium → low、high 和 extra → high、max → max），Anthropic 用 `output_config.effort`。直连不经这张表就会分叉，所以 `direct.js` 的 `openAiReasoning` / `anthropicReasoning` 抄同一张（第一百七十八轮）：没选档位不加参数，选了 instant 才给 DeepSeek 发 `thinking: disabled`，开着时把 `reasoning_content` 带回；供应商拒绝就去掉并记住。改词要两边一起改。
  不看代码想不到的：DeepSeek 开着思考、带工具时**之前每一轮的 `reasoning_content` 都要传回去，缺了 400**，关着档位时生成的旧消息补空串（官方文档）；Claude 的思考块带签名，改一个字就失效，只回放给想出它的那个模型（`reasoning_model` 记着，不发给供应商）。这三个字段只有 `ReasoningHistory` 认识，别的供应商见不到。思考算在输出上限里，开着时网关把上限翻倍（封顶 32000，不超过半个窗口）。参数被拒就关掉重试并记住这个模型，回放被拒就去掉回放重试。思考不打进终端，只显示「思考中 N」；会话存档里有思考内容（续接时要回传）。
  评测：验证库后端带 `--app.ai.harness-reasoning=high`，run-config 的 `rerun.output_reservation_tokens` 给 32768。不给的话网关翻倍的 `start` 会被代理当成违规，整场停下。
- **模型网关**进出都是 OpenAI 格式；Anthropic 的翻译只在 `AnthropicFormat` 一处（服务器端 code agent 的
  `ModelProviderClient.callToolTurn` 也用它 —— 此前 Anthropic 配置被标成支持工具调用，请求却是 OpenAI 格式）。
  流式里工具名一到就发 `tool_call`、参数每长 2KB 发一次 `tool_progress`：模型写大文件时不是一段沉默。
  供应商嫌 `max_tokens` 大（400）就按 8192 → 4096 重试；按模型窗口最后兜底裁剪（按「一轮」丢，工具调用与结果永远成对）；
  HTTP(S) URL 格式校验在发请求那一层，模型地址允许本机和内网；用量记进 `harness_usage`，供应商不报就估算并标 `estimated`。
  缓存命中数（第九十三轮，V46 的 `cached_tokens`）：DeepSeek 的 `prompt_cache_hit_tokens`、OpenAI 的 `prompt_tokens_details.cached_tokens`、Anthropic 的 `cache_read_input_tokens`（Anthropic 的输入总数另加上缓存读写）；供应商不报是 NULL、`done` 里不给 `cachedTokens` —— 「没报」不是「没命中」。命令行 `/usage` 说「输入 X（缓存命中 Y，Z%）」。真模型上一轮对话里命中约九成。
- **上下文占用**（第二百六十五轮）：`/usage` 先弹一个框 —— 一条按类别分色的长条（系统提示 / 工具 / 消息 / 工具调用与结果 / 图片 / 剩余空间），下面逐类说明。拆分在 `src/context-usage.js`（`contextUsage` / `contextUsageFromTokens` / `splitMessages`，和 `compact.js` 的 `estimateMessages` 逐条对得上），画框在 `src/render/context-bar.js`；`agent.js` 的 `contextUsageOf(ctx)` 按「现在背着多少」算，不是 `ctx.usage.prompt`（那是整段会话累计的输入）。代码模式宿主收尾时把同一份拆分放进 `result.contextUsage`，网页 / 桌面应用输入框下面那个圆圈和向上拉起的面板用它。
  第二百六十九轮：`archiveTurn` 把同一份（`archivedContextUsage(ctx)`，算不出来就不带、不挡存档）放进存档请求 `POST /api/harness/sessions/{id}/messages`；服务器按对话存进 `ai_conversation.context_usage_json`（带来源和「到哪条消息为止」），`GET /api/ai/context` 在那份报告还成立时直接返回它（`reportedBy: cli`），之后又在普通聊天里说过话就照旧估算。
- **远程工具**（Wiki / 计划 / 记忆）写类一律是草稿：计划、记忆挂在这段会话自己的那一轮 `ai_agent_run` 上，
  网页打开这段会话的 Notebook 就能确认。Wiki 的「这一轮读过什么」按「用户 + 会话」存在进程里（服务重启丢失 =
  要求重读，是安全的方向）。
- **一段命令行会话 = 网页里一个 Notebook**，存档只收 user / assistant。完整记录在工作区 `.zhiqu/sessions/`，那是 `/resume` 用的。
- **模型输出被截断（`finish_reason=length`）不是「说完了」**：原来工具循环把截断的回复当成正常结束，静默收尾 ——
  用户看到的是「一直卡在同一步」。现在抛 `ToolTurnTruncatedException`，code agent 叙述出来并让模型拆小文件重写。
- **工作区可以新建上级目录了，但不静默**：`newDirectoriesFor` 先报出要建哪些，草稿带着 `newDirectories`，确认框里写出来。
  原先「不替用户建目录」让「放在 test 文件夹里」这种请求直接写失败。
- **用户的长期记忆开工时带上**（第一百四十三轮，`test/user-memory.test.js`）：`GET /api/harness/memory/brief` 给的一段（服务器按预算挑过：置顶的 + 最近改过 / 用到的，约 1200 字），`userMemoryBlock` 写进系统提示、这段会话里不再变（`frozenEnv` 里和项目笔记一起）。开关在网页「设置 → AI 模型」（`sys_user.ai_cli_memory`，空 = 开）；关着、老服务器 404、直连都没有这一段，开工不受影响。`read_memory` 带 `query`、一条一行带 #编号；`propose_memory` 能 `updates`（「#编号 改成的那一句」）/ `invalidate`，只成草稿。

### 在应用里打开文件夹中的命令行记录

本机后端 `GET /api/workspace/local-session?root=…&id=…` 和桌面桥 `action: 'transcript'` 共用显示契约：`{ messages, earlier }`。保持原有 `role` / `content`，助手行可附带这些可选字段；旧客户端可继续只读文字：

| 字段 | 来源和含义 |
|---|---|
| `reasoning` | 原记录的 `reasoning_content` 或 `reasoning` 文字 |
| `toolCalls` | `[{id, name, arguments}]`，从原始 `tool_calls` 中提取，`arguments` 保持 JSON 字符串 |
| `toolResults` | `[{id, content}]`，按 `tool_call_id` 精确匹配同一轮助手的调用，工具输出不另算一条聊天 |
| `steps` | 原记录已有的步骤，页面优先复用 |

页面 `localTranscriptMessages` 将这些数据交给现有步骤组件，空正文但有调用的助手消息也能显示。没有结果时明确提示记录缺失；思考、退出码和耗时只显示原记录实际保存的信息。查看记录不会重跑命令。

读取仍只在选定文件夹内，从文件尾部最多读 32MB，保留最新 400 条可显示消息并返回 `earlier`。系统注入和压缩标记不显示，工具结果不能跨用户轮次附着；纯图片用户消息也构成轮次边界。调用 / 结果各限 200 个；空或超过 120 字的调用编号拒绝，名称限 120、参数和思考限 16000、结果限 8000、正文限 4000 字，超长文字附截断说明。Java、macOS、Windows 三处读取器保持同一契约；桌面读取器的变动要重打外壳安装包才会到用户手里。
