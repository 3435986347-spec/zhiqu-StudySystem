# 代码工作区（coding agent 的磁盘面）与限额边界

> 原来是 `CLAUDE.md` 里的「代码工作区（coding agent 的磁盘面，默认关闭）」「限额边界」，第三十八轮（方案第 5 步，`CLAUDE.md` 瘦身）原样挪到这里，一字未改。
> `CLAUDE.md` 现在只留规矩；这里是来龙去脉和细节。文中「上面」「下面」指的是原来 `CLAUDE.md` 里的位置。

### 代码工作区（coding agent 的磁盘面，默认关闭）

AI 助手原本只是个「work agent」（排计划、写 Wiki、做检索）。工作区是给它加的读代码能力
——「工程即文件夹」：**不建 `code_project` 表**，没有归属检查、没有乐观锁、没有迁移，
版本由用户自己的 git 管。

**默认是关闭的，而这个默认值本身就是安全边界**（`WorkspaceModeTest.默认必须是关闭的` 钉着它）。
四个档位 `OFF / READ / WRITE / EXEC`（`WorkspaceMode`），`parse()` 对任何认不出来的配置值
**回落到 OFF 而不是就近取一档** —— 把 `mode: ON` 写错成一个不存在的值时，该得到「没开」，
不是「开了个小的」。三档都已实现：READ 读、WRITE 写草稿（确认后落盘）、EXEC 再加执行沙箱。

**档位与根目录现在能从界面切换**（第一百零五轮起：AI 助手输入框正上方是项目按钮 —— 最近的项目 + 「选择文件夹…」；输入框下面工具条上一个按钮写当前档位，点开向上拉起面板，close / plan / manual / auto = OFF / READ / WRITE / EXEC，选了面板马上收、名字马上变，只发一个 `PUT /api/workspace/settings`，回的状态直接画；在途时最后点的生效。第一百零三轮是上方一排按钮 + 左侧一块文件树，第一百零五轮都去掉了，`/workspace/files`、`/search`、`/status` 页面不再用，接口留着）；
「选择文件夹…」弹**系统自带的选择框**（`POST /api/workspace/pick-folder`，本机的请求 + 回环；后端和用户在同一台电脑才开得了工作区，所以由后端起 `osascript` / PowerShell / `zenity`，浏览器的文件框给不出绝对路径。见 `WorkspaceFolderDialog`：路径走环境变量不拼进脚本、一次只开一个、10 分钟没选就关；弹不了退回页面里一层层点的选择器）。
不必再改 `application.yml`；每个账号的选择持久化在 `~/.zhiqu/workspace-state/<账号>.json`（第一百一十五轮起分账号）
（桌面每次重启新 JVM，不持久化就每次回到 OFF）。文件夹选择器走 `GET /api/workspace/browse`
（只列目录、本机的请求 + 回环）。**本机起验证用的后端要带 `--app.workspace.state-file=<临时路径>`**：这份文件一旦存在，
它说的档位和根目录就盖过命令行的 `app.workspace.mode` / `root` —— 第九十二轮在验证库上起了一个 WRITE、指向临时目录的后端，
实际生效的是这台机器上用户选的 EXEC + 一个真实项目目录，code agent 在那里面列了目录、搜了一遍（没写，草稿也没出）。
**切换绕不过下面三条前提** —— `WorkspaceService.applySettings`
只改「想要什么」，`rebuild` 每次重跑那三条裁决「实际允许什么」，所以公网（非回环）上无论
点到哪、持久化里存的是什么，`effectiveMode` 都还是 OFF。持久化存的是<b>用户选的档位</b>
而非降级结果 —— 把同一份 state 拿到回环机器上，原本想要的档位自动恢复。
`WorkspaceRuntimeToggleTest` 钉住这整条不变量（尤其「非回环上切 EXEC 仍是 OFF」）。

生效还要三个前提**同时**成立，缺一就整体降级到 OFF（`WorkspaceAccess`）：

1. `app.workspace.mode` 不是 OFF
2. `app.workspace.root` 指向一个存在的目录
3. `server.address` 是回环地址

第三条是硬前置：`application.yml` 里只有 `server.port`，服务默认监听所有网卡
（实测 `TCP *:18080 (LISTEN)`）。一个能读你硬盘的服务不能是这个状态。注意
`isLoopback(null)` 与 `isLoopback("")` 都返回 **false** —— 「没配」是最常见的配置，
它必须落在拒绝的一侧，否则默认部署就是敞开的。`configuredMode()` 与 `effectiveMode()`
分开报告，前端才能说清「你配了 EXEC，但因为没绑回环所以实际是 OFF」。

`WorkspaceGuard` 在路径上有六道判定，每道都有各自不同的拒绝理由（`Reason`）：
normalize + `startsWith(root)` 防 `../`、拒绝符号链接、只许普通文件、扩展名白名单、
单文件大小上限、目录条目数上限。**扩展名白名单不是为了安全**（`startsWith` 才是），
是为了别把 `.env` / `.pem` / `id_rsa` 喂进模型上下文；所以列目录时就把不可读的文件
标成不可读，而不是等用户点开才拒绝。

`/api/workspace/**` 的每个接口第一句都是 `requireLocal()`（`WorkspaceControllerGuardTest` 扫的是「每个 `@*Mapping` 都要调」，新加端点自动纳入）。

**登录的用户都能用（第一百一十五轮，用户 2026-11-07 要的；原来只给管理员），档位和文件夹分账号。** 去掉管理员校验不能只是删一行：注册是开放的，一个陌生网页用 DNS 重绑定（它的域名解析到 127.0.0.1）能连上用户电脑上的后端，注册、登录都成功（真后端上试过），原来只有管理员校验挡在后面。绑回环挡不住它，连接确实来自本机，认得出它的只有 `Host`。所以：
- **`LocalRequest`**：连接来自回环地址 + `Host` 是 `localhost` / `127.x.x.x` / `[::1]` + 没有反向代理的转发头（服务器上是 Caddy 转给绑回环的后端，连接同样来自本机）。工作区接口都走它；陌生网页开不了档位。
- **分账号**（`WorkspaceRegistry`：一个账号一份 `WorkspaceService` + `WorkspaceExecutor`）：新账号默认关。陌生网页注册的账号开不了档位，也就叫不起 code agent。选择存在这台电脑上、不进数据库：路径只在这台电脑上有意义，而几个后端连同一个库。原来那份不分账号的 `workspace-state.json` 谁也不继承（不然「原来开着 EXEC」就变成每个账号都开着）。
- **配置给了默认档位**（`app.workspace.mode` 不是 OFF，本机开发用）时新账号一注册就有档位，走 `/api/ai/**` 能叫起 code agent，工作区接口那道门管不到：`WorkspaceDefaultLocalFilter` 让整个 `/api/**` 只接本机的请求。默认配置下它什么都不做。
- **生产 profile 一律关**（`WorkspaceAccess.production`），连本机的请求也不给：读写的是后端所在电脑的磁盘，服务器上那是所有人的数据和密钥。

**还挡不住的**：同一台电脑上别的系统账号、别的程序能连这个端口、注册账号，然后用后端的身份读写它们选的任何文件夹（只读目录名的 `browse` 也一样）。管理员校验原来挡得住这一条，放开之后要靠「这台电脑只有你在用」。

搜索是**字面量匹配、不接受正则**：这个入口的调用方是模型，而 `(a+)+b` 这类正则在不匹配时
会灾难性回溯，把我们自己的 JVM 跑满几分钟 —— 模型没有恶意也会写出来。三道上限各挡一件事：
`maxSearchFiles` 挡「根目录指错了」、`maxSearchHits` 挡搜 `the` 把模型上下文塞满、
`maxSearchLineChars` 挡压缩过的 .js 单行几十万字符。命中截断时**必须说出来**——
模型把「80 条」当成「一共 80 条」就会给出错误结论。

`CODE_AGENT` 节点的门收在 `AgentPlanDecision.codeIntent(message)`，与既有的
`wikiToolIntent` 并列 —— 不要在实现里另起一个判定，那正是 `RETIRED_DECIDERS` 在防的事。
这个门**会过触发**（「今天写了三小时代码，有点累」同时命中「写」和「代码」），这是
故意的：过触发的代价是白读几个文件，漏触发的代价是用户问代码问题却得到一个没看过代码的
回答。`CodeAgentGateTest.已知会过触发的那一类` 把它钉成了明示的取舍，不是待修的 bug。

**两份 coding agent 合成一份（第九十四轮起，分三步）**：开关 `app.ai.code-agent.engine=js` 时，门在 `CodeWorkspaceAgent.run` 里判完，循环交给命令行那一份 —— `JsCodeAgent` 起 node 跑 `zhiqu-cli/src/host/code-host.js`（草稿模式的 `DraftTools`），模型回到 `HarnessModelGateway`、命令回到 `WorkspaceExecutor`，草稿照旧成 `CODE_DRAFT`。子进程只有 HOME 和 PATH、超时整组杀、协议里认不出的就停。三步见 `docs/rounds/round-94.md`；第九十七轮删了 Java 的循环（`CodeWorkspaceAgent` 只剩门和桥），找不到 node 时代码模式没有、轨迹里说清楚。第九十五轮起默认 js（`cli-dir` 留空按工作目录找），Wiki 工具和里程碑经桥回到这里执行；执行器给子进程的 HOME 是自己的空目录（原来是工作区：python3 往项目里写缓存、仓库里的 sitecustomize.py 会被执行）。

**结构化用户决策（第一百六十一轮）**：网页声明 `contextOptions.userDecision: true` 时，后端才给宿主 `run.userDecision`。
宿主经 `question` 提出一批问题，`DecisionPort` 校验后由 `ChatRunHub` 发 `decision.ask`；页面 `POST /api/ai/runs/{runId}/decisions/{decisionId}/answer`
提交完整答案，归属先由 `AiRunController` 查。相同答案重复提交不重复唤醒，冲突第一次有效；`decision.resolved` 先落回放，再经 `question_result` 唤醒宿主。
运行结束会取消等待，不自动采用推荐项。待答批次在运行内存中，不建表，刷新 / 重连靠 SSE 回放恢复；普通聊天和既有权限确认不走这条路。

**工作区写入（阶段 2）走的是 Wiki 那条已经验证过的路：草稿 → 用户确认 → 落盘。**
模型调 `write_workspace_file`（整份写）/ `edit_workspace_file`（改一段，第九十二轮拆开）只产出 `CODE_DRAFT` 工件，磁盘一个字节都不动；
只有 `POST /api/ai/artifacts/{id}/confirm` 才会写。四条纪律各挡一件事：

- **最小权限** —— 写工具只在 `canWrite`（工作区档位允许写 **且** `codeWriteIntent` 成立）
  时才下发。不下发，模型就不会尝试，也不会承诺自己改了文件。写这道门比读那道窄得多
  是刻意的：读过触发只是白读几个文件，写过触发会弹出一个用户没要的确认框，而确认框本身
  就诱导人去点。
- **基线** —— 草稿记下 agent 读到该文件那一刻的内容指纹（SHA-256；`String.hashCode()`
  是 32 位、可构造碰撞，不够）。确认时比对磁盘现状，不符就拒。文件当时不存在则基线是
  `WorkspaceService.ABSENT`，确认时它已存在同样要拒 ——「新建」和「覆盖」是两件事。
- **没读过不许改** —— 对已存在的文件，模型必须先 `read_workspace_file`。没读过就改是
  拿想象中的内容覆盖真实内容。
- **成批要么全写要么全不写** —— `writeAll` 先把每个文件都校验一遍再动手。边校验边写的话，
  第三个文件基线不符时前两个已经落盘，用户看到一条报错却不知道工作目录被改了一半，
  而那一半属于一个他没有完整确认的方案。这**不是事务**（写到一半磁盘满仍会留半批），
  它消掉的是唯一一种可预见的半批。

写盘用「临时文件 + 原子改名」：直接就地写，中途失败会留下一个被截断的源码文件。

**生成到产物（第一百一十六轮，用户要的）**：档位开着、没选文件夹，模型写的文件不进用户的文件夹，也不走草稿：
- 每段对话一个临时空间（`app.workspace.artifact-dir`，默认 `~/.zhiqu/artifact-spaces/<账号>/<对话>/`，目录 0700），`WorkspaceRegistry.target` 给。写工具直接写进去（`ArtifactTools`，没碰用户的东西、不用确认，后面的命令要看得到），什么类型都能写：扩展名白名单防的是把用户的 `.env` 读进上下文，这里只有模型自己写的东西。
- 一轮结束比对前后（`ArtifactFiles`，内容指纹，只动时间不算），新增和改过的存进 `ai_artifact_file`（存库不存盘：几个后端连同一个库，换台电脑也打得开），挂在 `GENERATED_FILES` 产物上，状态 `READY`。单个 5MB、一轮 20MB、一轮 100 个、一个账号 200MB，超了不存但照实说（`skipped`）。**里面的东西不能信**：软链不跟、管道不读（读它会卡住线程）、打开时 `NOFOLLOW` 再防一次。
- 面板只显示最近一轮的产物，所以另有 `GET /api/ai/generated-files`（每个路径最新的那份）列「之前生成的文件」，不然换一轮、刷新就点不到了（真浏览器里发现的）。
- 下载 `GET /api/ai/artifacts/{id}/files/{fileId}`：只有本人；一律 `attachment` + `nosniff` + `CSP: sandbox`，不在本站打开，否则一个 HTML 就能拿到页面的登录令牌。预览在前端：HTML 关在 `sandbox="allow-scripts"` 的 iframe 里（没有 `allow-same-origin`，真浏览器里偷令牌是 `SecurityError`），图片走 `<img>`（SVG 里的脚本不跑，类型按扩展名给），别的只进 `textContent`。
- 临时空间几天没动就清（`app.workspace.artifact-retention-days`，默认 3），接着聊时从数据库恢复；还在的不覆盖（命令可能改过）。删 Notebook 连文件和空间一起删。
- **服务器上默认关**（`app.workspace.hosted-enabled=false`）。打开之后只有产物这一种：写了目录也不看，碰磁盘的接口（`browse`、`pick-folder`、`files`、`file`、`search`）照旧 `requireLocal()`，切档位走 `requireTierAccess()`（Host 是公开的域名）。跑命令要另开 `app.workspace.hosted-shell-enabled`，见下一段。**本机的后端切档位还是只认本机的请求**，配了 `hosted-enabled` 也一样：不然陌生网页注册个账号就能在用户电脑上跑命令。

**服务器上跑命令（第一百一十七轮，用户要的）**：所有注册用户都能叫起的命令，跑在放着数据库和主密钥的机器上。**边界错了就是全部用户的数据**，所以两个开关都开才有（`hosted-enabled` + `hosted-shell-enabled`，默认都关），`bubblewrap` 起不来或者探测时边界不在，就不给 `shell`，只生成文件（`detectSandbox({ hosted: true })` 真跑一次，要 `/work` 写得了、`/home` 不存在、连不上外网）。实现在 `sandbox.js` 的 `hostedLaunch`，和本机那份不是一回事：

| | 本机的沙箱 | 服务器的沙箱 |
|---|---|---|
| 思路 | 全部能读，挡住要紧的 | **只给这几样**，别的路径在里面根本不存在 |
| 文件系统 | `/` 只读，挡家目录 | 只有 `/usr`（`/bin`、`/lib` 这些）、`/etc` 的小子集（`passwd` 是假的）、`/work`、`/tmp`。根目录和 `/proc` 只读 |
| 网络 | 默认能联网 | 跟着 `sandbox-network`（默认 on）。on 时挂上 DNS 和公开证书，域名才能出外网；off 才断。系统服务的 socket 仍不挂 |
| 进程 | 看得到同一沙箱里的 | 自己的 PID 命名空间，命令自己是 1 号进程 |
| 再逃 | | 没有能力（`--cap-drop ALL`）、`no_new_privs`（`sudo` 没用）、不能再建用户命名空间（`--disable-userns`，少一大块内核攻击面）、环境变量清空 |
| 资源 | 不限 | 一条 60 秒、进程 128、单个文件 64MB、CPU 90 秒、打开文件 256；优先级最低；`oom_score_adj=1000`（内存不够先杀它）；全站同时 2 条、一个账号 1 条（`HostedShellGate`）；没有后台命令 |

白名单的 `run_command` 在服务器上一直是关的：它不在沙箱里。不用 `--unshare-all`：它对用户、cgroup 命名空间是「能开就开」，开不了就悄悄不开，这里开不了就该起不来。

真跑才查出来的（读代码看不出来）：根目录默认能写（`/etc/ld.so.preload` 能盖）；`/proc/1/cmdline` 是 bwrap 的全部参数（服务器上的真路径、账号 id），放进 `--args` 的文件（第一百一十七轮加过 `--as-pid-1`，第一百一十九轮在真服务器上去掉了：AppArmor 切配置时内核清掉 pdeathsig，外层一死里面的进程就成了孤儿，容器里看不到）；普通权限能把 `oom_score_adj` 调回 0（`--remount-ro /proc`）。

**判据只有在 Linux 上才真的跑**（`test/sandbox-hosted.test.js`，macOS 上 14 条显式跳过）：改了这份沙箱要在容器里跑（`deploy/ubuntu/` 有办法），部署之后在真服务器上再跑一遍。

**两个出口问同一个判定。** 工作区的内容有 `/api/workspace/**` 和 code agent 两个出口，判定收在 `CodeWorkspaceAgent.readableBy(userId)` 一处（问这个账号自己的档位），`CodeAgentGateTest` 断言 `effectiveMode().allowsRead()` 在全文件只出现一次。code agent 一度只问全局的档位，普通用户对助手说一句「看看 xxx.java」就绕过了 HTTP 那一侧的门。

**目录软链曾经能把工作区漏出去。** `normalize()` 是纯字符串运算，不解析软链；而守卫只检查
路径最后一段是不是软链。于是 `root/docs -> /别处` 存在时，`docs/secret.md` 两道检查都通过。
`node_modules/.bin`、`docs -> ../shared` 这类软链在真实项目里很常见。现在
`WorkspaceGuard.containedAfterSymlinks` 用 `toRealPath()` 解开每一段再比，**root 自己也要
realpath** —— 否则 macOS 上 `/tmp` 实际是 `/private/tmp`，正常读取会全部失效。

**系统沙箱（第一百零九轮，用户 2026-11-07：「网页代码模式也要给系统沙箱，两者要一致」）。** 这台机器有系统沙箱（macOS 的 Seatbelt、Linux 的 bubblewrap，真跑一次才算有）时，网页和命令行都给 `shell`，不再给白名单的 `run_command`。沙箱只有一份实现：`zhiqu-cli/src/tools/sandbox.js`。网页这边 `JsCodeAgent` 问 `host/sandbox-launch.js`「这条命令怎么起」（输入全部来自后端，不经过模型和 code-host），进程还是由 `WorkspaceExecutor.shell` 起，门还在后端。边界：

| | 能 | 不能 |
|---|---|---|
| 写 | 工作区、自己的临时目录 `$TMPDIR` | 别处；`.git`、`.zhiqu`（写一个 hook、改一下设置，下次就跑到沙箱外了）；`/tmp` |
| 读 | 系统目录、工作区、工具链（PATH 里的、`JAVA_HOME` 这类、依赖缓存）；工作区是仓库子目录时，上面到仓库顶层那几层的目录本身和 `.gitignore`、`.gitattributes`（git 要 chdir 到顶层，只看得到文件名，第一百一十四轮） | 家目录其余的一切（`.ssh`、`~/.zhiqu` 的令牌…），工具链旁边的凭据（`.cargo/credentials` 这类）再挡一遍 |
| 网 | 默认**能联网**（2026-11-10 用户定的「网页版和桌面应用版也可以联网」，原来全断）；`app.workspace.sandbox-network=off` 关掉。服务器上只有 bubblewrap，它分不出本机和外网，`local` 等于 `on` | |
| 系统服务（macOS） | 目录查询、日志、通知 | `open`、`osascript`（叫别的程序，就跑到沙箱外了）、剪贴板、钥匙串、`defaults`、`launchctl`；别的进程的路径和命令行（`lsof`、`kern.proc*`）；给别的进程发信号 |

档位（网页和命令行对应）：

| 网页 | 命令行 | 命令 | 改文件的工具 |
|---|---|---|---|
| close | — | 没有 | 没有 |
| plan | plan | 只读沙箱，不问 | 没有 |
| manual | ask | 网页：只读沙箱（**网页没有逐条确认的界面**）；命令行：逐个问，沙箱里能写 | 网页先成草稿；命令行逐个问 |
| auto | auto | 不问，沙箱里能写工作区（网页要这一轮有写意图，代码模式都算有） | 网页先成草稿；命令行直接写 |

**网页 auto 档的 `shell` 写的东西直接落盘，不经过草稿**（用户问过三选一后定的「和命令行完全一样」）。`edit_file` / `write_file` 的改动还是草稿，系统提示让模型改代码只用它们。草稿确认之前，命令跑的是磁盘上的旧版本（这条没变）。**桌面应用的本机代码助手另算（第二百五十八轮，用户 2026-12-05：「cli 的 auto 模式不用确认，应用版还需要，改成 auto 版不需要确认」）：auto 档连 `write_file` / `edit_file` / `apply_patch` 都直接落盘、不再生成草稿；manual 档还是草稿 + 页面确认。**被挡住时：命令行 ask 档问要不要不带沙箱再跑一次（默认不、每次都问，「本会话都允许」不算），网页和 plan、auto 只把边界告诉模型。

不看代码想不到的（都是这一轮真跑出来的）：
- **`deny default` 拦不住 `process-info`**：要显式 `(deny process-info*)`，再加 `(deny sysctl-read (sysctl-name-prefix "kern.proc"))`，两条一起别的进程才看不到。第一版判据的靶子进程一启动就退出了，「读不到」被当成挡住了；现在靶子是活的，沙箱外读得到当对照。
- **JVM 附加到自己被挡**（Mockito 5 的 inline mock maker 要这个）：要连系统临时目录里的 `.java_pid<pid>` socket，别的 JVM（比如持有 AI 密钥的后端）的也在那儿，放开就能往里面加载代码、跳出沙箱。所以不放，用到它的测试在沙箱里跑不过，会被认成「可能被沙箱挡了」；项目可以改用 `-javaagent` 方式加载 Mockito。
- 系统工具不听 `TMPDIR`：`xcrun`（git、python3、clang 都经过它，写不了缓存每次报一行错）和 `mktemp` 按名字放（`xcrun_db*`、`tmp.*`），别的东西留在系统临时目录的照样读不到；`mktemp -t 前缀` 写不了，用 `mktemp "$TMPDIR/x.XXXX"`。Java 用 `JAVA_TOOL_OPTIONS` 指临时目录，代价是每次多打一行 `Picked up JAVA_TOOL_OPTIONS`。
- bubblewrap 只能挡已有的路径：工作区里还没有 `.git` / `.zhiqu` 时放一个只读的空目录占住，跑完收掉（被杀来不及收也只是留个空目录）。它分不出本机和外网，`local` 等于 `on`。Linux 上 `/tmp`、家目录在沙箱里是空的，被挡的样子是「没有这个文件」，`looksBlocked` 认这种。
- 启动时存一份档位是错的：`WorkspaceExecutor` 原来在构造时存下 `access` 和 `guard`，**以 EXEC 起的后端切到只读还能跑命令、换了项目命令还跑在旧目录**（本机验证都带 `--app.workspace.mode=EXEC` 启动，一直没发现）。现在每次读 `WorkspaceService`。

没有系统沙箱的机器（Windows、没装 bubblewrap 的 Linux）退回下面的白名单。

**白名单命令（没有系统沙箱时的退路，阶段 3）默认关闭，而且它不是你以为的那种沙箱。**
白名单里有 `python3` / `node` / `java`，**允许它们就等于允许任意代码** —— 一段 Python 能删掉
用户的家目录，`WorkspaceExecutor` 拦不住，进程级隔离（容器 / seccomp）不在这一层。
把它叫「沙箱」而不说这一点，会让人以为代码被关住了。

真正的边界是**只能跑用户已经看过的代码**：

- **禁行内代码开关**（`-c` / `-e` / `--eval` / `-i` …）。有了它们，模型可以把任意程序当成
  一个参数传进来，那段代码没有经过任何人的眼睛。禁掉之后执行对象只能是工作区里**已经存在
  的文件** —— 要么用户自己写的，要么走过 `CODE_DRAFT` 的 diff 确认。**这是这一层唯一
  真正意义上的安全判定**，其余几条都只是「炸了也炸不大」。
- 参数不接受绝对路径与 `..`；命令只接受命令名 + 参数数组，不接受任意 shell 字符串。

开启前提在档位之上又加了一条：**生产 profile 一律拒绝**（`spring.profiles.active` 含
`prod`/`production`），与档位一起收在 `WorkspaceExecutor.enabled()` 里 —— 调用方不许复述
那两个条件，`CodeAgentGateTest.不允许执行时不得下发执行工具` 钉着这一点。

四条资源约束，每条都有行为判据（用真进程跑，不 mock）：

- **超时** → `destroyForcibly`。第一版这里是错的：输出是**同步**读的，而 `read()` 要等进程
  退出才返回 `-1`，于是 `sleep 30` 把读循环阻塞 30 秒，`waitFor` 的超时根本轮不到执行。
  源码扫描和 mock 都发现不了，只有真跑一个死循环才会发现。现在读在独立线程上。
- **输出上限** → 截断并**明确标注**。到上限之后要**继续排空并丢弃**，不能 `break`：
  停止读取会让管道写满、子进程卡在 write 上再也退不出去，一个「日志很多但确实成功了」的
  构建会被报成超时。
- **工作目录**在工作区内。
- **不继承父进程环境变量** —— 最容易漏的一条。主进程里有 `ZHIQU_SYSTEM_AI_API_KEY`、
  数据库密码；继承的话用户让 AI「跑一下这个脚本」，一句 `os.environ` 就全拿走，而输出会
  原样回到模型上下文里。`environment().clear()` 之后子进程没有 `PATH`，所以命令名在**父进程**
  那一侧解析成绝对路径再交下去（用父进程的 PATH 去*找*，不等于把它*传下去*）。
  这条判据不维护「良性变量名单」：macOS 的 python3 shim 在 `env -i` 下也会注入
  `CPATH/LIBRARY_PATH/MANPATH/SDKROOT/__CF_USER_TEXT_ENCODING`，手写名单要么把它们当泄漏
  （假红），要么放行它们（换平台就漏掉真泄漏）。判据改成**现场量一次解释器自己的地板**
  再相减，并单独断言子进程的 `PATH` 是我们给的固定值。

执行结果不落库（不建 `code_run` 表）：那是临时诊断信息，不是需要长期保存的资产。

**刷题与判题（阶段 4）没有新实体 —— 它是已有零件的一条环路。**
出题 = `write_workspace_file`（草稿 → 确认落盘）；判题 = `run_workspace_command`；
错题归档 = `create_wiki_patch` 写 `pageType=WEAKNESS`。四步全部复用已验证过的路径，
**不建「错题本」表**。

为此 code agent 拿到了 Wiki 的三个工具，但分两档：

- **读工具（`search_wiki` / `read_wiki_page`）一直给** —— 出题之前先看这个人以前错在哪，
  题才出得准。
- **写工具（`create_wiki_patch`）只在本轮真的跑过一次判题之后才给**（`CodeLoopState.ranCommand`）。
  门开在「跑过没跑过」这个**事实**上，而不是关键词上：关键词会过触发也会漏触发，
  而「这一轮有没有执行过命令」是确定的。为此工具表**每轮重建** —— 一次性算好的话，
  这个条件只能用「用户说了什么」来近似。

Wiki 调用原样交给 `executeWikiTool`，**不在 code 循环里另拼一份**。那条路上有一整套防护，
其中「**未完整读取不许整页覆盖**」对错题归档尤其要紧：薄弱点页是累积的，一次整页覆盖
就把用户以前记的全冲掉了。提示词因此要求先 `read_wiki_page` 读全，再把新的一条追加上去。

**这一阶段最重要的发现是靠实测拿到的，不是靠读代码。** 沙箱、判题、归档全建好之后，
拿十一种真实说法探了一遍 `codeIntent` / `codeWriteIntent` —— **一条都不命中**。
也就是说整条环路建好了而用户永远走不到。于是有了第三道门 `practiceIntent`，两档：
「我的解法」「练习题」「刷题」这类足够具体的词单独成立；「考考我」「出一道」这类通用词
要配一个学科词（算法/递归/二叉树…）或代码名词，否则背单词也会把 code agent 拉起来。

`practiceIntent` 与 `codeIntent` 的 OR 收在 **`codeAgentIntent` 一处**，建图与执行共用。
第一版只改了建图侧，执行侧 `runCodeWorkspaceAgent` 判的还是 `codeIntent` —— 刷题那一轮
图里造出 CODE_AGENT 节点、runner 直接返回空，用户在执行轨迹里看到一个什么也没做的方块。
`CodeAgentGateTest.实现侧只能调用这道门不能另起一套` 现在盯着这一点。

**已知接不住的那一类（明示的取舍）**：「给我出一道题」「跑一下测试看我写对没有」
「复盘一下刚才那道题」。它们缺的不是词而是**上下文** —— 只有在「刚才出过一道题」之后
才说得通，而本仓库所有的门都只看当前这一条消息。`CodeAgentGateTest.已知接不住的那一类`
把它钉住了，免得下一个人当成漏洞往词表里随手塞词。

**项目式引导（阶段 5）同样没有新实体。** 里程碑走的是 PLANNER 那条已有的路：
code agent 在项目语境下拿到 `create_study_plan`（**同一个 schema，不另写**），
产出的 `{tasks, routines}` 放进 `suggestedPlan`，由既有的 `TaskDrafterRunner` 变成
`TASK_DRAFT` / `ROUTINE_DRAFT` 工件，再走既有的确认分支进日历。自己另猜一套字段名的话，
确认落库时会静默丢掉象限、时长、截止日期，而任务照样建出来 —— 没人会发现。

**这条链路原本有两处断点，都不报错：**

1. `needsTaskDraft` 只看 `TASK_DRAFT_WORDS`，项目语境下为假 → 图里没有 TASK_DRAFTER 节点
   → `inGraph` 为假 → runner 不跑。里程碑放进了 `suggestedPlan`，却没人把它变成工件。
2. `PlanExtractorRunner` 在 POST_STREAM **无条件**赋值 `suggestedPlan`，而
   `suggestPlanFromChatIfNeeded` 在非 `taskCreationIntent` 时**必然**返回空计划 ——
   PRE_STREAM 放进去的里程碑在这里被悄悄抹掉。现在的规则是：**空的不许盖掉非空的**。

两处都是「看起来接通、实际永远产不出东西」。

**四道意图门的关系**：`codeIntent`（读/审阅）、`practiceIntent`（刷题）、`projectIntent`
（项目式引导）三者 OR 成 **`codeAgentIntent`**，建图与执行共用这一个表达式。
后两道各自分两档：足够具体的词单独成立，通用词要配一个代码名词或学科词 ——
`带我做` / `分几步` 第一版放在单独成立那档，实测把「带我做一道红烧肉」「分几步走完这个学期」
也拉了进来。**每加一道门都要拿十来条真实说法探一遍**，正例反例一起探。

**第五道门 `buildIntent` 与「代码」开关（2026-09-23）。** 工作区已经在界面切到「读+写+运行」，
用户说「帮我做一个小游戏，放在test文件夹里」，得到「我无法直接操作你的电脑」—— 图里根本没有
CODE_AGENT：读门动作词没有「做」，写门没有「放在」。两层都漏了。修法两半：

- 输入框旁的**「代码」按钮**（`contextOptions.codeMode`，只认字面 `true`，只在工作区生效时出现）。
  按下就不再猜意图、并给写工具；但**绕不过**工作区的回环 / 这个账号的档位 / 可读前提。
  **第一百零五轮按钮去掉了**（用户：「感觉多余了」）：档位开着（生效了）每句都带 `codeMode: true`，想普通聊天切到 close；`codeMode` 的语义和后端的门不变。
  `AgentPlanDecision.codeAgentIntent(message, options)` / `codeWriteIntent(message, options)`
  是这个 OR 的唯一出处，建图与执行共用。
- `buildIntent`：造（做一个/写个/生成一个…）+ 成品名词 / 语言名 / 算法词，或造 + 放进文件夹。
  四批四十余条实测说法定的词表，其中三处是**放宽之后实测出来的误伤**再收窄的：裸「目录」
  （「写到复习目录里」）、「存在」（「目录里存在的问题」）、「python 学习计划」一类
  （学习产物词出现时，语言名是学习对象而不是工具）。「那你直接写进去吧」这类追问接不住，
  由按钮兜底 —— 别往词表里塞「写进去」。

同一次还修了三件「看起来接通、实际没用」的事：最终回答原来**无条件**被告知「你这一轮没有写文件的能力」
（草稿弹出来了，回答却说改不了 —— 现在由 `CodeContextPrompt` 按本轮是否有草稿分支）；
显式请求沿用关键词的 4 轮 30 秒预算（写一个完整小游戏做不完 —— `CodeLoopBudget` 分两档，
显式 10 轮 180 秒，且要给最终回答留出一分钟）；工具循环对外只有开头结尾两条事件
（现在每一步发一条 `agent.step.note`，第九十七轮起说法是命令行那份循环的（`describeCall`），
网页轨迹与 CLI 读同一份；命令输出进 innerHTML 前必须转义，`step-note-check.js` 用对抗性输出判）。

### 限额边界

`WorkspaceBoundaryTest` 专门钉各处上限的「正好 / 差一 / 多一」。限额处的 off-by-one
是最容易静默出错的一类：功能照常工作，只在某个刚好的尺寸上多拒一个、少拒一个。
写这一批时抓到两个真的：

- **执行输出正好等于上限时被标成「已截断」**（`read >= room` 应为 `>`）。后果不是崩，
  是模型对用户说「还有更多」，然后建议他换个更窄的命令白跑一次。
- **列目录到 `maxEntries` 静默截断**，一个字都不说。600 个文件的目录返回 500 条，
  模型据此说「这个目录有 500 个文件」或者下「这里没有 X」的结论。搜索那边早就报截断了，
  列目录这边漏了 —— 同一条纪律只落实了一半。现在 `listing()` 返回 `{entries, truncated}`，
  控制器、工具层、前端三处都要把它说出来（做出信号却不用，等于没做）。

另外钉住：**上限算的是字节不是字符**。中文一个字三字节，按字符算的话 256KB 的上限
实际变成 768KB，防 OOM 的意义打三折。

**「最小权限」的那几道门原来只管声明、不管执行。** `canWrite` / `canExec` / `ranCommand`
决定把哪些工具<b>声明</b>给模型，而执行侧是<b>按名字分派</b>的 —— 模型（或者一个被注入了
指令的工具返回值）报一个没下发过的名字，照样会被执行。门是建议性的，不是强制的。

这一点单元判据看不到：它们验的是「该不该下发」，而不是「没下发的能不能调到」。
是端到端扰动撞出来的 —— 把写工具改成永不下发，`CODE_DRAFT` 草稿照样产了出来。
现在每一轮先 `offeredToolNames(tools)` 收一份清单，分派前比对，不在清单里就拒绝并
告诉模型「这一轮没有给你这个工具」。**「下发了什么」和「能执行什么」必须是同一份清单。**

`CodeAgentLoopIntegrationTest` 用脚本化的假模型把整条刷题环路真跑一遍
（读文件 → 跑判题 → 记薄弱点 → 生成改动草稿）。其中一条断言是间接的，而这正是它最硬的
地方：「薄弱点草稿存在」<b>证明了命令确实跑过</b> —— `create_wiki_patch` 只在 `ranCommand`
置位之后才下发，拿不到工具就调不出来。

## 网页的 `/init`、`/review`（第一百一十八轮）

请求带 `contextOptions.codeCommand`，`AgentPlanDecision.codeCommand` 只认 `init`、`review`，代码模式开着才算。提示和审查都在 `host/code-host.js`，用的是命令行那一份。`/review` 不给写工具和远程工具，这是后端的门（`CodeWorkspaceAgent`）；页面上「差什么说什么」只是不白叫模型。

宿主平时什么命令都不跑，PATH 只有 node 那一个目录。`/review` 例外：取 diff 的 git 是宿主自己跑的（关在只读沙箱里，能叫起程序的配置都关掉），所以这一轮给 `toolEnv` 的 PATH，也把真的家目录传过去（`run.home`）。宿主的 HOME 是临时目录，不传的话沙箱挡的 `~/.ssh` 就算到了临时目录头上。
