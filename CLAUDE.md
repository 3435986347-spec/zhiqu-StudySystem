# CLAUDE.md
给在这个仓库里干活的 Claude Code 看的规矩：怎么跑、怎么测、不能碰的地方、几条踩过就会再踩的坑。来龙去脉和各部分的细节在 `docs/`：各部分的说明在 `docs/notes/`，每一轮一份 `docs/rounds/round-NN.md`。（第三十八轮从 1529 行压到这里，原来的内容一字不改地挪进了那两处；`ClaudeMdTest` 管着这份不超过 200 行。）

## 这是什么
**知趣·象限 AI 办公助手** —— 以四象限（艾森豪威尔）为骨架的个人 AI 办公助手，带个人知识 Wiki 和可选的语义检索（RAG）。
2026-10-04 之前是给大学生的学习系统（第二十六轮改的定位）；内部名字 `StudyTask`、`study_record`、`create_study_plan` 故意没改。一个后端，三个入口：网页（Spring Boot 带着静态前端，**前端没有构建步骤**）、桌面应用（macOS 原生外壳 / Windows 原生外壳（WebView2））、npm 版命令行 `zhiqu`（`zhiqu-cli/`，循环与工具跑在用户电脑上，服务端只做登录、模型网关、存档、远程工具）。

## 怎么跑
库结构由 Flyway 管（`zhiqu-backend/src/main/resources/db/migration`，现在到 `V52`），启动时自动迁移，**不要手动执行 `schema.sql`**。只需要库存在：

```sql
CREATE DATABASE zhiqu_db DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_general_ci;
```

加迁移用下一个空号 `V<n>__description.sql`，只做加法（新的可空列 / 新表），老数据照样合法。

```bash
cd zhiqu-backend
mvn clean package -DskipTests
java -jar target/zhiqu-backend-0.0.1-SNAPSHOT.jar
```

- Windows：`mvn clean package "-DskipTests"`、`java -jar target\zhiqu-backend-0.0.1-SNAPSHOT.jar`。`mvn spring-boot:run` 也行。访问 `http://localhost:8080`。
- 这台机器默认的 JDK 太新，Lombok 编不过：`export JAVA_HOME=/Users/hmz/Library/Java/JavaVirtualMachines/temurin-17.0.20.1/Contents/Home`。
- 本地常用：`--server.port=18080`、`--app.rag.enabled=false`（不连 RAG 旁路）；模型配置可直接指向本机的假模型。
- **停本地实例按端口，不按进程名**（`pkill -f java` 会带走 IDE）：`kill $(lsof -nP -iTCP:8080 -sTCP:LISTEN -t)`。
- **检出不要挪回 `~/Desktop` / `~/Documents`**（iCloud 往 `src/` 里丢 `X 2.java`、`zhiqu-api 2.js` 这类冲突副本；`SourceTreeCleanlinessTest` 会让构建失败）。经过见 `docs/notes/dev-environment.md`。
- 桌面应用：`bash deploy/desktop/package-macos-native.sh`；Windows 原生外壳 `.\deploy\desktop\package-windows-native.ps1`（要 .NET SDK 8，`DOTNET_EXE` 指过去；老的那份 `package-windows.ps1` 是 jpackage + 包里的后端，留着备查）。**外壳的改动要重新打包才到用户手里**，网页的改动不用。线上（`zhiqustudy.com`，Ubuntu）：`ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/deploy-from-dev.sh`，见 `deploy/ubuntu/README.md`。

## 怎么测
```bash
cd zhiqu-backend
mvn -o test                          # 第一次联网跑要先取 junit-platform-launcher
mvn -o test -Dtest=WikiToolGuardTest
mvn -o clean test                    # 改了任何 public 构造器 / 方法签名之后必须 clean（增量编译不重编没改的调用方）
cd ../zhiqu-cli && npm test
```

- 集成测试要 Docker（Testcontainers）。**没有 Docker 时静默跳过**：`Tests run: N, Skipped: N` 不是通过。显式跳过写 `-Dzhiqu.skipDockerTests=true`；开 Docker：`open -a Docker`。
- 前端行为判据跑在 node 上，直接加载发布的那份实现（不在 Java 里重写一份）。没有 node 显式失败；`-Dzhiqu.nodePath=<绝对路径>` 指位置，`-Dzhiqu.skipNodeTests=true` 显式跳过；node 把超时记成 `cancelled` 而不是 `fail`。
- 测试用的 Redis 指到 1 号端口（进程内替身，不碰开发机的 6379），定时任务用 `app.scheduling.enabled=false` 关，工作区状态文件指到临时目录（不读用户的 `~/.zhiqu/workspace-state.json`）—— 都在 `src/test/resources/application.properties`。限流（`RateLimitFilter`：登录 12 次 / 分钟、AI 写操作 40、其它 180）会拦住脚本化的端到端测试；开很多用户时注意。

### 命令行的 skill 与直连模型（细节见 `docs/notes/cli.md`）

- 内置 skill（`zhiqu-cli/skills/`）随 npm 包发，优先级 **项目 > 用户 > 内置**；写错不会报错、只会让模型做错事，`test/builtin-skills.test.js` 钉着工具名、目录名、描述字数和常驻段总字数。
- `zhiqu model set --url … --name …` 把模型请求从网关改成直连：**地址原样用**（内网 `http://` 也行）、只认用户级配置；配了就不登录，存档和远程工具跳过。

### 判据的纪律（每一条都吃过亏，经过见 `docs/notes/testing.md`）

1. **新判据要见过红才算数**：扰动源码、看它红。绿可能是「看了，没毛病」，也可能是「什么都没看到」，代码里两者长得一样。
2. **确认扰动真的落了**：跑之前 `grep -c` 被删的那句、不是 0 就不跑；`grep -c` 别用 `&&` 串（计数为 0 时退出码是 1）。shell 是 zsh：`for f in $FILES`、`set -- $pair` 不分词，用数组。
3. 对源码断言之前去掉注释（`SourceText`）；扫描要有下限（扫空和扫干净长得一样）；计数类判据要求 `== 1` 这样的正数，不要「不超过 1」。
4. 扰动的备份放在 `src/` 外面（`static/` 下的东西会被打进 JAR）；恢复用 `cp` + `touch`（`cp -p` 带回旧的修改时间，增量编译会留着上一个扰动的 class），最后 `clean` 全量。
5. 扰动在干净基线全绿之后再跑。一次只动一个变量（对比基线时，两个检出在同一个卷、同一类目录下）。对照组不死的实验不作数。
6. 一个断言绿着，可能是别的防护替它挡了：两道防护各自要有只有它能照出来的样本。
7. 搬代码之前拿字面量对一遍 `src/test`，再看哪些判据对源码跑正则；`assertFalse` 一类的判据在代码搬走后会自动变绿。
8. 扰动推翻了写判据时的那个理由，就改理由。
9. **替身照真实回包写，不照前端的假设写**：Wiki 健康检查的替身返回后端从来没有的 `issues`，判据和实现一起错、一起绿了许多轮（第六十九轮）。长期红着、被「解释」过去的判据要么修、要么写明原因显式跳过。

## 进行中的计划
- 产品方案（2026-10-03）：[`docs/product-plan.md`](docs/product-plan.md)，五步按顺序做，标「要你定」的先问用户。
- zhiqu harness（P0–P7）：[`docs/zhiqu-harness-plan.md`](docs/zhiqu-harness-plan.md)，严格按表执行、不擅自增删，做完一项更新「进度」列。npm 发布（P7）用户 2026-11-08 定了：包名 `zhiqu`，默认连 `https://zhiqustudy.com`，`"private"` 已去掉（`check-release` 在发布前挡本机地址、http）。做到 Codex 同一级别（2026-11-07 用户要的）：[`docs/codex-parity-plan.md`](docs/codex-parity-plan.md)，一步一轮，装 Codex、花钱的对比先问用户。下一阶段（2026-11-26）：[`docs/harness-next-plan.md`](docs/harness-next-plan.md)，写代码与画面分开，一步一轮，花钱和收窄已定取舍的先问。升级计划（2026-11-27，审计 + 收益÷风险排序，用户已定 H7 / M1 / 评测预算）：[`docs/harness-upgrade-plan.md`](docs/harness-upgrade-plan.md)，一项一轮。
- 界面打磨（2026-10-06）：[`docs/ui-plan.md`](docs/ui-plan.md)，「要你定」的三件用户已定（见那份末尾）；每一步做完给用户截图。
- 记忆与缓存（2026-11-15）：[`docs/memory-plan.md`](docs/memory-plan.md)，四层记忆 + 一条只追加的前缀，8 步一步一轮（第 1 步止血第一百三十七轮、第 2 步工作状态卡第一百三十八轮、第 3 步先清再摘第一百三十九轮、第 4 步缓存第一百四十轮、第 5 步跨会话第一百四十一轮、第 6 步项目笔记第一百四十二轮、第 7 步用户记忆逐条第一百四十三轮、第 8 步尺子第一百四十四轮做完）；前五条「要你定」已定，花钱的量法做到时再问。**用户记忆以逐条表为准，`user_ai_memory` 那块文本是给旧后端看的镜像**（`LongTermMemoryStore`）。**token 估算两边各一份，改一边要改另一边**（`token-estimate.json` 对拍）。 应用的会话在命令行里接着做（2026-11-17 用户定了）：[`docs/app-resume-plan.md`](docs/app-resume-plan.md)，四步做完（第一百四十五到一百四十八轮）；**宿主在安装包里，改了要重打桌面应用**；页面和后端要部署到服务器才生效。 干活中途补充（2026-11-17 用户定了，四件都按推荐）：[`docs/steer-plan.md`](docs/steer-plan.md)，六步一步一轮（第 1 步内核第一百五十轮、第 2 步终端第一百五十一轮、第 3 步网页代码模式第一百五十二轮、第 4 步桌面本机第一百五十三轮、第 5 步普通聊天第一百五十四轮）。**后端读宿主输出是单独一个线程**（`JsCodeAgent` 的 `code-host-reader`：主循环调模型、跑命令时阻塞，回音不能等它）。 长活省钱与不空转（2026-11-24，照用户一段真实长会话）：[`docs/agent-efficiency-plan.md`](docs/agent-efficiency-plan.md)，七步一步一轮，「要你定」做到时再问；那段会话是用户的私人数据，不进仓库。 testagent 对照（2026-11-25）：[`docs/testagent-review-plan.md`](docs/testagent-review-plan.md)，产物在另一台电脑，止血不做；和 zhiqu 有关的 5 条做到第一百七十七轮。
- 迷你番茄钟（2026-10-09 用户定了）：[`docs/mini-pomodoro-plan.md`](docs/mini-pomodoro-plan.md)，只做 macOS 桌面应用，三步一步一轮（第四十九到五十一轮做完；第八十一轮修了「一缩小整个应用就退出」；第八十二轮收尾修了「胶囊拖不动」，拖动、开始按钮、记位置都用真鼠标验过）；宠物形态是后话。
- Wiki 换编辑器（2026-10-18 用户试过验证版）：CodeMirror 6，分三步、每步一轮（[`docs/rounds/round-70.md`](docs/rounds/round-70.md) 末尾）；第 1 步第七十一轮（阅读认嵌套列表；用户保存的正文原样存，`MarkdownCanonicalizer.clean()` 只给 AI 写的和哈希）、第 2 步第七十三轮做完；第八十轮去掉试用开关（用户说那个提示不该还在），新编辑器成默认、旧编辑器只做加载不上时的退路 —— 删旧编辑器之前问用户。
- 一轮接一轮：每轮的计划开工时存进 `docs/rounds/round-NN.md`，收口时补结果，随那一轮一起提交，并在 `docs/rounds/README.md` 和本文件末尾各加一行。每轮带一段真浏览器里的暴力测试。

## 不能碰、不能绕的地方

- **代码工作区默认关闭，这个默认值本身就是安全边界**。档位 `OFF / READ / WRITE / EXEC`，认不出的值回落 `OFF`；生效要同时满足：档位不是 `OFF`、根目录存在、`server.address` 是回环地址（没配置算「不是」）。
  登录的用户都能用（用户 2026-11-07 要的，原来只给管理员），档位和文件夹分账号（`WorkspaceRegistry`，新账号默认关），没选文件夹就生成到产物（临时空间，不碰用户的磁盘，服务器上只有这一种）；工作区接口第一句是 `requireLocal()`，只认本机的请求（`LocalRequest`：回环连接 + `Host` 是本机 + 没有转发头，挡 DNS 重绑定和反向代理，注册是开放的，这道不能省）。有系统沙箱的机器（macOS Seatbelt、Linux bubblewrap）网页和命令行都给 `shell`，同一份实现（`zhiqu-cli/src/tools/sandbox.js`）：只能写工作区（`.git`、`.zhiqu` 除外）、读不到家目录；联网**默认开**（2026-11-10 用户定的「所有人都可以联网」，原来全断），`--sandbox-network off` / `app.workspace.sandbox-network=off` 才关；没有沙箱才退回白名单，那时唯一真正的安全判定是禁用行内代码开关（只能运行用户看过的文件）。生产 profile 一律拒绝；子进程不继承环境变量。见 `docs/notes/code-workspace.md`。
- **AI 写的东西一律先成草稿**：计划、任务、例行计划、长期记忆、Wiki 改动、代码改动。只有用户确认（`POST /api/ai/artifacts/{id}/confirm`；Wiki 走 `upsertRevisionPage`）才落地。例外（用户 2026-11-07 / 2026-12-05 定的）：代码工作区 auto 档在命令行和桌面应用里都直接落盘（`shell`、`write_file`、`edit_file`、`apply_patch`）；网页版的写工具仍只成草稿，确认后才落地。
  「下发给模型的工具」和「能执行的工具」必须是同一份清单。
- **`app.crypto.master-key` 一换，已有密文（AI 的 key、Wiki 正文、任务标题）就解不开**。连同一个库的几个后端必须用同一把（`CryptoKeyCanary` 对不上就不启动）。
- **「今天」只有一个出处**：服务端 `BusinessClock.today()`（`src/main/java` 里不许有裸 `LocalDate.now()`、写死的 `ZoneId.of`），前端 `today()`（不许用 `toISOString()`，也不许拿 `localDate()` 当今天）。
- **管理员接口每个方法第一句都是 `requireAdmin()`**（`SecurityConfig` 里没有按角色的规则，`AdminAuthorizationTest` 钉着）。个人访问令牌 `zqp_…` 只在 `/api/harness/**` 被认；桌面版本机代码的那种（`DESKTOP_CODE`，12 小时）只认四个接口（`HarnessPaths.allowsScope`）。
- **写接口默认认 `Idempotency-Key`**（`IdempotentWriteAspect`）；不认的在 `IdempotentWriteIntegrationTest` 里一个一个列着，新加的回 Cookie 的写接口会让它红。
- **网页抓取的 SSRF 校验放在真正发请求的那一层**，不放在调用方。`app.ai.web-fetch.block-private-network=true` 保持。
- **模型 API 地址允许本机、内网和内部域名**（用户 2026-10-13 明确要求取消限制，第五十九轮）；只校验合法的 HTTP(S) URL 和主机，不再需要 `app.ai.allow-private-provider-url`。
- **执行顺序只有 `AgentPosition` 一个出处**：图的 `priority` / `parallelGroupId` / `dependsOn` 是推导出来的，不要手写。runner 不覆写 `announceAt` / `commitAt` 就等于 `runAt`，一个 runner 默认占三个槽。
- **密钥只走环境变量，不提交真 key**（`NoCommittedSecretsTest`）；生产配置里 `CHANGE_ME_` 没填就不启动（`StartupSecretGuard`）。
- 生产配置是**替换**不是追加：`application.yml` 的每个键在生产模板里都要有（`ProdConfigParityTest`）。
- 不要擅自启动桌面应用去碰用户的真实数据；验证用的数据在 `zhiqu_verify` 库里，留给用户删。

## 前端的规矩
- 静态文件在 `zhiqu-backend/src/main/resources/static/`。`assets/zhiqu-api.js` 是共用层（请求、登录与共享登录、业务时钟、草稿、页面提醒、番茄钟（全站一个钟 + 待补记）、任务表单、Markdown、设置弹窗的路由、`openModal`）。
  每一页是 `assets/pages/<页>.js` 的 ES 模块，`route()` 按 `PAGE_MODULES` 加载：模块导出 `boots[页面](zqShared)`，可选导出 `dayReload`；壳给模块的东西只走 `zqShared`；**模块顶层只许有声明**（`PageModulesTest`）。
- **改了任何静态资源就换缓存令牌**：所有 HTML 的 `?v=` 和 `service-worker.js` 的 `ZHIQU_CACHE` 一起换（`StaticAssetCacheTokenTest`）。现在是 `20261205-r277`。
- **一套中性配色**（第四十、四十一轮）：`:root` 是浅色 + 黑白强调，`html[data-zq-mode="dark"]` 是深色，`data-zq-accent="gold"` 换成金色（可选）；外观默认跟随系统（`zq.theme`），每页头上同一行内联脚本先定明暗。
  浅深两块定义同一批颜色令牌，对比度按样式表的值算、≥ 4.5 : 1；字阶 / 间距 / 字重用 `--zq-fs-*` / `--zq-sp-*` / `--zq-fw-*`，**内联样式也不写死字重**；**内联样式、写死的字号按文件只许降**（`InlineStyleRatchetTest`，`==` 钉着，少了就改小）；
  字要细（用户要「像 Claude 那样」）：正文 400、标题和主按钮 500，600 只给品牌标志和加粗（`DesignTokensTest`）。
  图标只用 `zhiqu-ui.js` 的 `ICONS`（`ZQUI.icon` / `data-zq-icon` / `zqShared.icon`），不用 Unicode 符号当图标（`IconSetTest`）。界面打磨的步骤见 `docs/ui-plan.md`。
  页面头部一律 `<header class="zq-page-head">`：标题 + 一行 `.zq-page-sub` 在左、`.zq-page-actions` 在右，标题上面不加小字（`PageHeadTest`）。
  AI 助手的输入区、消息、开关按下的样子都在样式表（`.zq-composer` / `.zq-msg` / `.zq-chip[aria-pressed]`），JS 只管类和 `aria-*`（`AiComposerTest`）。
  悬停说明照样写 `title`：`zhiqu-ui.js` 的 `setupTips` 把它画成提示（**桌面应用的 WKWebView 不显示原生的 `title`**）；只有图标的按钮另给 `aria-label`。
- **界面改了，首页轮播的截图要重出**（浅、深两套，用法在 `deploy/desktop/shots/seed-demo.js` 开头；`Snapshot` 要在屏幕上开一个窗口才截得出来 —— 跑之前问用户）。
  第二十六轮的四张在改版后一直没换，直到用户自己发现（第四十六轮；判据现在是 `HomeLandingTest`，第二百六十一轮首页重画后轮播换成了首屏两侧的小截图卡片）。
- **桌面应用是 WebKit（WKWebView），内置浏览器是 Chromium**：样式能力随系统版本变化，下拉框按 `CSS.supports` 选择 `base-select` / `none`，不固定假定 WebKit 不支持；样子要在 WebKit 里量（`DesktopWebKitLayoutTest`，不开窗口）。
- 设计令牌只在 `assets/zhiqu-ui.css` 的 `:root` 定义一次：引用不存在的 `var(--x)` 不报错，整条声明作废（`FrontendTokenAndDateTest`）。手机样式只有一段 `@media (max-width: 760px)`，必须在 `zhiqu-ui.css` 最后。
- 业务错误是 HTTP 200 + `code != 200`，前端判 `result.code === 200`。写请求走 `request()`（去重、幂等键、重来、照实说「不确定」），不要直接 `fetch`（`RequestResilienceTest`）。页面不带示例数据、静态 HTML 里不写死数字（`InitErrorReplacesDemoContentTest`）。细节：`docs/notes/frontend.md`。
- 新加一个 HTML 页面：`SecurityConfig` 的放行清单、`service-worker.js` 的核心资源、`PAGE_MODULES` 都要加 —— 漏了放行，没登录时打开是一片空白的 403（第五十轮，`MiniPomodoroTest` 钉着）。
- **页面一打开就露出自己的骨架**，数据到了填进去；只有后台页和旧地址的跳转页先遮着（`zhiqu-ui.js` 的 `holdsUntilBoot`）。页面之间用 `@view-transition` 交叉淡化、侧栏不动。
  文字一律系统无衬线字体，**不从外网取字体 / 样式表**（挡渲染也挡脚本，网络慢时整页等着）；数字用 `.zq-num`（等宽数位），等宽字体只给代码。见 `PageSwitchSmoothnessTest`、第三十九轮。

## 踩过就会再踩的坑
- **Spring 不认识的配置键不报错**：`spring.task.scheduling.enabled` 写在 27 个测试里，等于没写。写一个属性之前先确认它存在。
- **有 `@Version` 的表不要「读整行 → 改 → `updateById`」**：中间有人动过这一行就写进 0 行，接口照样回成功；`updateById` 还会跳过 null（清空的字段写不进去）。只改自己那几列，并检查行数。
- 请求线程里写一行「进行中」、做完再改终态的东西：要么挂心跳（`StreamLiveness`，由 `InterruptedWorkRecovery` 收拾），要么有租约。只看「是不是这个进程启动之前建的」不行（几个后端共用一个库）。`SecurityContext` 不会传到异步线程：工具执行器显式传 `userId`。
- **DeepSeek 不说就默认思考**：发给模型的每一处 OpenAI 兼容请求都要 `applyOpenAiReasoningOptions`（干活的轮传 `"OFF"`），新加一处会让 `ModelRequestThinkingTest` 红；写回答的输出上限走 `OutputLimits`（和命令行同一档、不收就降）。
- 流式请求里的「启动就炸」其实炸在每一次请求里：装配窗口（`beginRun` 之后、各相位之前）要自己 try（记日志、`errorRun`、`failAssistantMessage`）。
- 搬代码会让判据扫错文件，而扫错文件的判据看起来和通过一模一样：判据要读那条性质现在所在的文件。
- 桌面应用：Mac 版第一百二十五轮起窗口里打开网站、包里不带 Java；本机代码助手（第一百二十九轮，`LocalAgent.swift`）按需起包里的 node 跑 `code-host.js` 的本机模式，根目录只认这台电脑选过 / 记录过的（LocalFolders 与 ~/.zhiqu 历史，不收家目录和装着它的）、服务器地址只用外壳自己的（页面不可信：桥只认自己网站的主框架，判据的检查程序里面板和提示一律换成桩、不许弹到用户屏幕上）；WKWebView 不实现代理方法就不做事，也不报错；Windows 版第一百五十七轮起也是原生外壳（C# + WebView2，单文件 exe，不带后端；老的 jpackage 版才带后端，工作目录是 `/`、相对路径的上传目录写不进去）。macOS 打包默认用固定校验的官方 Node，不能只搬 Homebrew 的 node（会缺 libnode 等库）；离线配置见 `deploy/desktop/README.md`。见 `docs/notes/desktop.md`。
- 命令行：不用全局 `fetch`，也不用 ESM 的 `import 'node:http'`（会把 tls 拉进来，每次多等一两秒）；子进程不继承环境变量；超时就杀整个进程组。见 `docs/notes/cli.md`。
- 测试进程：`kill(pid, 0)` 对僵尸进程也说「在」；漏掉的孙子进程会攥着管道，让读取一直等下去。

## 各部分的说明在哪

- 后端的包（`common/`、`security/`、`config/`、`controller/ → service/ → mapper/`、`entity/`、`rag/`）、权限、登录、RAG：`docs/notes/backend.md`；配置项：`docs/notes/configuration.md`。
- AI 助手（流式、多 agent 的执行图、计划草稿、记忆、校验，拆 `AiServiceImpl` 的经过）：`docs/notes/ai-assistant.md`。知识 Wiki（乐观锁、草稿基线）与参考计划（审核、驳回原因存两份）：`docs/notes/wiki-and-shared-plans.md`。
- 代码工作区与限额边界：`docs/notes/code-workspace.md`。命令行与服务端网关：`docs/notes/cli.md`。桌面应用：`docs/notes/desktop.md`。前端：`docs/notes/frontend.md`。测试的故事：`docs/notes/testing.md`。开发环境（含 iCloud 那段历史）：`docs/notes/dev-environment.md`。
- RAG 旁路的启动与验证：`rag-service/README.md`（连不上时后端自己退回关键词检索）。领域文档：`CONTEXT.md` + `docs/adr/`。
- issue 在 GitHub `3435986347-spec/zhiqu-StudySystem`，用 `gh` 操作；分诊标签、领域文档的约定见 `docs/agents/`。

## 每一轮（一轮一行，经过在链接里）
- [第二轮](docs/rounds/round-02.md) 网页请求超时与重试、聊天流心跳、Wiki 打开变快；[第三轮](docs/rounds/round-03.md) 提醒按业务时钟、渠道超时、成就用 COUNT、统计趋势；[第四轮](docs/rounds/round-04.md) 日期区间有上限、首页只取用得到的任务、参考计划计数只改一列；[第五轮](docs/rounds/round-05.md) 改密码吊销旧令牌、登录不泄露用户名是否存在；[第六轮](docs/rounds/round-06.md) 用户这一行只改自己那几列、换头像删旧文件、截断要说出来；[第七轮](docs/rounds/round-07.md) 没有 Redis 时锁与幂等退回进程内；[第八轮](docs/rounds/round-08.md) 套用只执行一次、一次请求写多少行有上限；[第九轮](docs/rounds/round-09.md) 复杂任务、长输入、一次做对；命令行输入框不闪；[第十轮](docs/rounds/round-10.md) 网页 code agent 一次做对、写完查语法、桌面启动快一半
- [第十一轮](docs/rounds/round-11.md) 暴力测试：全接口坏输入；[第十二轮](docs/rounds/round-12.md) 命令行只说结论、不空转、用满窗口；[第十三轮](docs/rounds/round-13.md) 暴力测试：并发、狂刷新、Ctrl+C；[第十四轮](docs/rounds/round-14.md) 暴力测试：真浏览器连点、乱序响应；[第十五轮](docs/rounds/round-15.md) 不丢字：草稿、登录过期回原页；[第十六轮](docs/rounds/round-16.md) 命令行：坏掉的本地状态、奇怪的文件；[第十七轮](docs/rounds/round-17.md) 数据量的极端：用了两年的账号；[第十八轮](docs/rounds/round-18.md) 命令行的数据量极端；[第十九轮](docs/rounds/round-19.md) 模型那一侧不配合；[第二十轮](docs/rounds/round-20.md) 显示的极端：手机、放大、窄终端；[第二十一轮](docs/rounds/round-21.md) 时间的极端：时区、跨零点、时钟跳；[第二十二轮](docs/rounds/round-22.md) 网络与服务器的极端：回应丢了、半路重启、断网
- [第二十三轮](docs/rounds/round-23.md) 新用户走一遍主流程（方案第 1 步）
- [第二十四轮](docs/rounds/round-24.md) 删旧前端、示例数据、Java 版命令行（方案第 2 步）
- [第二十五轮](docs/rounds/round-25.md) 模型判断出不出计划、页面提醒、标签页共享登录
- [第二十六轮](docs/rounds/round-26.md) 定位落地：AI 办公助手（方案第 3 步）
- [第二十七轮](docs/rounds/round-27.md) AI 读得到任务（带开关）
- [第二十八轮](docs/rounds/round-28.md) 几个后端连同一个库：主密钥哨兵、心跳、按天认领
- [第二十九轮](docs/rounds/round-29.md) 命令行接上任务、`zhiqu mcp`
- [第三十轮](docs/rounds/round-30.md) 头像菜单与设置弹窗（方案第 4 步开始）
- [第三十一轮](docs/rounds/round-31.md) 后台四页拆成模块，立起页面模块的形状
- [第三十二轮](docs/rounds/round-32.md) 例行计划、专注统计拆成模块
- [第三十三轮](docs/rounds/round-33.md) 参考计划、[第三十四轮](docs/rounds/round-34.md) 任务页拆成模块
- [第三十五轮](docs/rounds/round-35.md) 看板、[第三十六轮](docs/rounds/round-36.md) 知识 Wiki 拆成模块
- [第三十七轮](docs/rounds/round-37.md) AI 助手拆成模块（方案第 4 步做完）、[第三十八轮](docs/rounds/round-38.md) CLAUDE.md 瘦身（方案第 5 步）
- [第三十九轮](docs/rounds/round-39.md) 页面切换流畅：骨架先露、互不依赖的请求一起发、文字一律系统无衬线字体
- [第四十轮](docs/rounds/round-40.md) 界面打磨第 1 步：设计令牌、白天白晚上黑（跟随系统）、金色 / 黑白强调；[第四十一轮](docs/rounds/round-41.md) 调整：默认黑白、字更细（像 Claude）、内联字重收成令牌
- [第四十二轮](docs/rounds/round-42.md) 界面打磨第 2 步：Unicode 符号换成一套线性图标；[第四十三轮](docs/rounds/round-43.md) 第 3 步：页面头部一种写法、侧栏收起按钮做小；AI 助手一种底色
- [第四十四轮](docs/rounds/round-44.md) 界面打磨第 4 步：AI 助手的输入框、两侧面板的图标开关、消息排版
- [第四十五轮](docs/rounds/round-45.md) `search_wiki` 认页面类型（命令行找不到「目标」页）、悬停提示自己画、Wiki 目录头不叠字
- [第四十六轮](docs/rounds/round-46.md) 首页轮播：新界面的截图（浅 / 深各一套、跟着页面换），页签 + 淡入淡出，功能卡片换图标
- [第四十七轮](docs/rounds/round-47.md) review 推送前的 26 个提交：改任务状态也跟着开关、拖偏的文件不被打开、汇报认领失败放回、提示的几处
- [第四十八轮](docs/rounds/round-48.md) 界面打磨第 5 步：看板（一天一格的日历、点一天看那天、四象限一张卡）；修了没填时间的例行计划让看板打不开
- [第四十九轮](docs/rounds/round-49.md) 迷你番茄钟第 1 步：番茄钟全站共用一个钟（存在 localStorage、侧栏「专注中」、到点只记一次）；首页轮播的看板截图换新
- [第五十轮](docs/rounds/round-50.md) 迷你番茄钟第 2 步：`mini.html`，半透明的深色胶囊（倒计时、开始 / 暂停、任务、第几轮、展开）；新页面漏了放行是空白 403
- [第五十一轮](docs/rounds/round-51.md) 迷你番茄钟第 3 步：macOS 外壳的悬浮面板（不抢焦点、总在最前、中间拖、记位置），看板上「缩小到桌面」
- [第五十二轮](docs/rounds/round-52.md) 界面打磨第 6 步：任务页（一行工具条、服务端搜索加密的标题、列宽只写一处、窄窗口和手机不横着滚）
- [第五十三轮](docs/rounds/round-53.md) 用户在桌面应用里看到的：日历日期出格（窄了换竖排）、番茄钟下拉撑出卡片、下拉是原生样子；在 WebKit 里量的判据
- [第五十四轮](docs/rounds/round-54.md) AI 助手在桌面应用里一问要等几分钟：工具轮 / 拆计划 / 看图没说不要思考（DeepSeek 默认想）；回答的输出上限 4096 → 16384；代码模式不改写检索
- [第五十五轮](docs/rounds/round-55.md) 界面打磨第 7 步：知识 Wiki 的正文（一行 42 字、15px、标题分层、重复的页名读时藏起）、一行图标工具栏；Markdown 的样子从内联挪进样式表；任务页的行和勾选项重名
- [第五十六轮](docs/rounds/round-56.md) 界面打磨第 8 步（一）：例行计划页（「今天」+「全部」两块，新建 / 从任务生成是弹窗、同一套设置；不该给的「标记完成」去掉）
- [第五十七轮](docs/rounds/round-57.md) 界面打磨第 8 步（二）：参考计划（一行工具条、详情用 openModal、点赞后照原筛选）、专注统计（零不写数、日期挤了隔一根写）；「♡」换图标
- [第五十八轮](docs/rounds/round-58.md) review 推送前的 9 个提交：点正文编辑时字不跳、迷你窗再缩小重新载入、「参数不认」不降着重试、搜索上限照服务端说
- [第五十九轮](docs/rounds/round-59.md) 模型 API 地址可指向本机、内网和内部域名，保留 HTTP(S) URL 格式校验
- [第六十轮](docs/rounds/round-60.md) 知趣 CLI + DeepSeek 全量 HumanEval：156/164（95.12%），固定协议、隔离执行与逐题报告
- [第六十一轮](docs/rounds/round-61.md) 仓库级评测设计：固定 SWE-bench Verified 10 题、真实 CLI 与独立官方评分，Java / JS 补充集单列；未开始付费运行；[第六十二轮](docs/rounds/round-62.md) 仓库评测准备工具与 ¥50 配置；公司禁止下载 Docker，转个人电脑继续，真实模型0次 / ¥0，隔离与官方评分尚待验收
- [第六十三轮](docs/rounds/round-63.md) 计划完整草稿到达即确认、来源记录与正文预览、Wiki 写入以真实 PENDING 回执汇报；连点与乱序请求防重；[第六十四轮](docs/rounds/round-64.md) Wiki 的 Obsidian 风格 ZIP 导入导出、私有图片与附件、AI 助手和 Wiki 侧栏动画
- [第六十五轮](docs/rounds/round-65.md) macOS ZIP 导入兼容、Wiki 正文宽度与弹窗背景稳定；[第六十六轮](docs/rounds/round-66.md) Wiki 类型化嵌入预览、原生编辑快捷键、目录备注与编辑滚动稳定
- [第六十七轮](docs/rounds/round-67.md) Wiki 只读模式、网址直接点击与 JSON 预览内部滚动；[第六十八轮](docs/rounds/round-68.md) 恢复点击编辑、可选只读开关、工具栏靠右与页面流畅度
- [第六十九轮](docs/rounds/round-69.md) 命令行 TERM=dumb 的 15 个失败与 read_file 空行；Wiki 查看类弹窗先开后填、目录预取、健康检查 / 图谱的三个真错；仓库评测的 Docker 编排与不花钱的对照；锐评
- [第七十轮](docs/rounds/round-70.md) 知识 Wiki 换编辑内核的验证：CodeMirror 6 实时预览（开关后面）——不改内容保存 0/14 → 14/14 逐字节一样、点进编辑快一倍；面板刷新时闪一下挤扁的内容
- [第七十一轮](docs/rounds/round-71.md) 换编辑器第 1 步：阅读认嵌套列表（缩进、任务子项、续行、编号）、旧编辑器写回缩进；用户保存的 Wiki 正文原样存、原样读回；[第七十二轮](docs/rounds/round-72.md) 换上新的应用图标（知字图标设计方案）：网页四张 PNG 原样换、favicon.ico 原来是 6 字节的文本、macOS / Windows 图标从设计稿生成
- [第七十三轮](docs/rounds/round-73.md) 换编辑器第 2 步：新编辑器补齐图片、下划线、表格、代码着色、段落格式和快捷键，阅读模式里点哪个字光标就落在原文那个字上
- [第七十四轮](docs/rounds/round-74.md) review 第五十九到七十三轮（9 条 + 十六遍复查）：AI 改页不删用户的字、「根据知识库生成」不算写 Wiki、新编辑器回原处 / 插链接留字；Wiki 草稿只在 `WikiDrafts` 造（先洗再截、空的不造、合入不再洗）
- [第七十五轮](docs/rounds/round-75.md) 界面打磨第 8 步（三）：设置、成就弹窗的样子进样式表（开关看 `aria-checked`、分栏能用方向键、打开时焦点在选中的那栏），模型卡片不重复「我的」，遮罩盖住滚动条的槽；[第七十六轮](docs/rounds/round-76.md) 图标的 1024 母版和矢量稿：macOS 图标最大那一档不再从 512 放大（`MakeIcon` 读 `deploy/desktop/icon/icon-1024.png`）
- [第七十七轮](docs/rounds/round-77.md) 界面打磨第 8 步（四）：后台四页和落地页（三个数原来读接口没有的字段、分钟的桶补 0、账号的操作列不盖日期、手机上叠起来、连点只算一次；标题不再「可控」一个人一行）
- [第七十八轮](docs/rounds/round-78.md) 界面打磨第 9 步（一）：AI 助手 121 处内联样式进样式表（剩数据 1 处）、字号收成令牌（加 `--zq-fs-2xs`）、内联样式和字号的棘轮；工作区设置的档位看 `aria-pressed`、选文件夹的一项是按钮；[第七十九轮](docs/rounds/round-79.md) 第 9 步（二）：知识 Wiki 96 处内联样式进样式表（剩数据 1 处），全站内联样式 81 处（目标 100 以内）；当前项看 `aria-current`、光标看 `aria-readonly`
- [第八十轮](docs/rounds/round-80.md) 用户开了电脑操控，在重打的桌面应用里用鼠标点：编辑器里单击链接打开、进出编辑不跳（排版照阅读、对准同一个字）、试用开关去掉（新编辑器成默认）、保存条不占阅读的地方、侧栏让过红黄绿、提示放到底部、空日期是灰的；[第八十一轮](docs/rounds/round-81.md) 界面打磨收尾：看板和共用层的样子进样式表，内联样式 81 → 6（只剩按数据变的）；「缩小到桌面」一点就退出、AI 助手存不了 .svg 也不肯给整份代码
- [第八十二轮](docs/rounds/round-82.md) 网页版里下载桌面版：落地页按钮 + 头像菜单一项，认出 Mac / Windows（Apple 芯片、Intel 直说）；安装包放服务器的下载目录（`app.desktop-downloads-dir`，不进 git / JAR），不登录能下、能续传
- [第八十三轮](docs/rounds/round-83.md) 知识 Wiki 像 Obsidian：编辑器一直开着、打字自动保存（412 = 别处改过）、空行整行（连按回车）、光标看得见会闪（原来黑光标画在深色底上）、点进块不挪；和 Obsidian 并排比过；[第八十四轮](docs/rounds/round-84.md) Wiki 继续照 Obsidian：正文 16px / 行高 1.6 / 标题加粗（`--zq-fs-prose*`）、括号自动配对和选中字包起来（重打 CodeMirror，只多导出 closeBrackets）、页名放进正文顶上直接改、列表画成圆点
- [第八十五轮](docs/rounds/round-85.md) Wiki 表格在格子里直接改（照 Obsidian）：点进一格露出原文、打字同步写回（| 转义）、Tab / 回车 / Esc 走格子、⌘Z 走整篇历史；自己改的那一下不重画；之后 review 修了四处（点圆点放光标、页名删空显示「无标题」不藏），桌面应用里鼠标点又修了三处（格子里的 | 读回来、整页高 2px、标签跟着改名）；[第八十六轮](docs/rounds/round-86.md) coding agent：仓库评测里 `write_file` 只给 old_string + content 被当成「换成空」、一声不响删代码（pytest-5840 / sympy-23950，命令行和网页 code agent 同一个错）、新旧一样说「已修改」、`.rst` 读不了还标「可能含密钥」；回放 14 段真实记录 19 次静默删代码全拒
- [第八十七轮](docs/rounds/round-87.md) 命令行放开行内代码（`python3 -c`）和 git 的 status / diff / log：仓库里带的 `.gitconfig` 原来能让 git 叫起 fsmonitor / 过滤器 / 外部 diff，跑时隔离；用新 agent 重跑仓库评测十题：官方 6/10（完整性全过）、用满 60 轮 3 → 1、静默删代码 19 → 0、¥47.69 → ¥33.13；[第八十八轮](docs/rounds/round-88.md) coding agent 少花轮数：一轮发多个调用、读文件读成段（接着往下挪会被提醒）、剩 3 轮时提醒收尾、工作区里的绝对路径照收；真模型对比（一个只读的问题）轮数 8 → 3–5，评测十题重跑看不出效果、官方 4/10（丢的两题是修法判断，一题一遍的随机性内）
- [第八十九轮](docs/rounds/round-89.md) coding agent 的稳定性：命令行干活的请求温度 0（`app.ai.harness-temperature`，原来从没设、DeepSeek 默认 1.0；不认就去掉重试）、改过文件要交活时推一次核对（例子 / 边界 / diff）；全方位锐评；[第九十轮](docs/rounds/round-90.md) 尺子（`tools/benchmarks/ruler/`，10 道本机小题 + 隐藏测试、对照组先验）：量第八十九轮 —— 温度 0 和交活核对都没量出好处、核对每题多花一半到一倍 token；子进程 HOME 换成自己的空目录（仓库里带的 sitecustomize.py 原来会被执行）、终端给头尾、桌面后端写日志、网页 code agent 跟上温度
- [第九十一轮](docs/rounds/round-91.md) 去掉交活核对（尺子上量不出好处）；尺子第二版加 4 道多文件、要读约定的题 —— 校准 12/12 全过：自己出的题量不出这个模型的好坏，要量就拿真实评测里时对时错的那几道多跑几遍；[第九十二轮](docs/rounds/round-92.md) `write_file` 拆成写整份 / 改一段两个工具（命令行 `edit_file`、网页 `edit_workspace_file`，参数各自必填、给错就拒）：尺子 25/28、给错工具 0 次；真浏览器里点出代码草稿的确认框一关就没处确认；本机验证后端要带 `--app.workspace.state-file`；[第九十三轮](docs/rounds/round-93.md) 按缓存命中价记账：网关给 `cachedTokens`、`harness_usage.cached_tokens`（V46）、`/usage` 说命中多少，评测代理结算按 ¥0.30 / 百万（预留照旧按未命中价）；真模型输入命中 88%，花费是老口径的四分之一；[第九十四轮](docs/rounds/round-94.md) 两份 coding agent 合成一份第 1 步：后端起 node 跑命令行那份循环（草稿模式 `DraftTools` + `host/code-host.js`，模型 / 命令回到后端，`app.ai.code-agent.engine=js` 后面）；修了「只跑了测试也说没写成」；[第九十五轮](docs/rounds/round-95.md) 第 2 步：Wiki / 里程碑工具经桥、默认 js（找不到 node / 脚本退回 Java）；0 轮就编结果 —— 历史当参考、核对说的和做的；执行器的子进程 HOME 不再是工作区；[第九十六轮](docs/rounds/round-96.md) 第 3 步（上）：命令行源码进 JAR、node 进桌面安装包（外壳告诉后端路径）；软链临时目录下宿主不跑的错；[第九十七轮](docs/rounds/round-97.md) 第 3 步（下）：删掉 Java 的循环（`CodeWorkspaceAgent` 只剩门和桥），合成一份做完；[第九十八轮](docs/rounds/round-98.md) 四道时对时错的 SWE 题各三遍：5/12、¥6.85（命中价，未命中价 ¥50.87），有一遍原地重复写满输出上限交了空补丁；[第九十九轮](docs/rounds/round-99.md) review 九十一到九十八轮：桌面应用里点一遍、宿主迟到回音 / 子进程 stderr / 「预期输出」三处；[第一百轮](docs/rounds/round-100.md) 原地重复同一段话（写满输出上限）不当「话没说完」：历史里只留开头、推「直接动手」；新旧一样的 edit_file 提醒「还没定下改成什么」
- [第一百零一轮](docs/rounds/round-101.md) macOS 打包使用固定校验的官方 Node，提前拒绝依赖 Homebrew 的运行时，保留离线缓存与许可证，签名后验证；[第一百零二轮](docs/rounds/round-102.md) Wiki 公式实时渲染：离开表格格子照样画公式、KaTeX 一个加载入口（编辑器等它好了重画）、编辑器认一行里的 `$$…$$`；[第一百零三轮](docs/rounds/round-103.md) 输入框上方选项目、点按钮切档位（close / plan / manual / auto = OFF / READ / WRITE / EXEC，最后点的生效），去掉输入框内框；[第一百零四轮](docs/rounds/round-104.md) 同一个调用同样的结果连着来：第 3 次提醒、第 5 次起不执行、第 7 次停下；历史只追加（任务清单不进系统提示）；Claude 标 cache_control（原来从没标过）；[第一百零五轮](docs/rounds/round-105.md) 左侧工作区去掉、选文件夹弹系统的框（`POST /workspace/pick-folder`，后端起 osascript 等）、档位放到输入框下面向上拉起（切一次 3 个请求 → 1 个）、「代码」按钮去掉（档位开着就走代码模式，普通聊天切到 close）；[第一百零六轮](docs/rounds/round-106.md) 首页轮播八张截图重出，示例数据改两处（待办在前、任务名不写死周五）；[第一百零七轮](docs/rounds/round-107.md) AI 助手记住模型、深度思考、联网（刷新、重开都在，按用户分开）；档位面板只写名字；[第一百零八轮](docs/rounds/round-108.md) Codex 同级第 1 步：思考档位（instant / medium / high / extra / max，命令行 `--effort`、网页向上拉起的面板）、回传 `reasoning_content` 和 Claude 思考块、不收就降；只用假模型验过，默认还是关；[第一百零九轮](docs/rounds/round-109.md) Codex 同级第 2 步：`shell` + 系统沙箱，网页和命令行同一份（Seatbelt / bubblewrap，写范围、断网、读不到家目录、挡系统服务和别的进程）；修了执行器启动时存死档位（切到只读还能跑命令、换了项目还跑旧目录）；[第一百一十轮](docs/rounds/round-110.md) Codex 同级第 3 步：`search` 认正则（带时限，灾难性回溯卡不死进程）、`glob`、默认跳过 `.gitignore`（规矩拿真 git 当对照）；[第一百一十一轮](docs/rounds/round-111.md) Codex 同级第 4 步：`apply_patch` 一次改多个文件，全成或全不成，原文出现几处就拒绝；网页进草稿；真 `git diff` 当对照；[第一百一十二轮](docs/rounds/round-112.md) Codex 同级第 5 步：长命令和后台命令（`background`、`shell_output`、`shell_stop`、`/ps`、`/stop`），网页同一套，连子进程一起杀、不留进程；[第一百一十三轮](docs/rounds/round-113.md) Codex 同级第 6 步：`zhiqu exec`（stdout 只有结论、`--json`、`--output-schema`、`-o`、stdin、`resume`），默认只读，续接不继承档位；[第一百一十四轮](docs/rounds/round-114.md) Codex 同级第 7 步：`zhiqu review`、`/review`（只读，P0–P3，单独的上下文，结论回到会话；取 diff 的 git 关在只读沙箱、仓库配置叫不起程序，`read_file` 不读的不进 diff）；修了仓库子目录当工作区时沙箱里 git 跑不了；[第一百一十五轮](docs/rounds/round-115.md) 代码功能开放给所有用户，档位和文件夹分账号，工作区接口只认本机的请求（挡 DNS 重绑定和反向代理），生产 profile 一律关；[第一百一十六轮](docs/rounds/round-116.md) 生成文件到产物（档位开着、没选文件夹：写进这段对话的临时空间，存库，能预览、下载；桌面版和服务器同一份），服务器默认关（`app.workspace.hosted-enabled`），这一轮还不跑命令；[第一百一十七轮](docs/rounds/round-117.md) 服务器上跑命令（默认关）：bubblewrap 最小环境、断网、限资源（`sandbox.js` 的 `hostedLaunch`，判据 `test/sandbox-hosted.test.js` 只有 Linux 上才真跑；**扰动时容器要带 `--pids-limit`，上一次 fork 炸弹拖死了整个 Docker**）；[第一百一十八轮](docs/rounds/round-118.md) 网页输入框打 `/` 拉出命令面板、命令能执行（`/mode`、`/effort`、`/model`、`/project`、`/web`、`/new`、`/init`、`/review`、`/help`），命令那一段换颜色（后面垫一层排版相同的字）；`/review` 用命令行那一份（git 关在只读沙箱，宿主要拿到真的 PATH 和家目录）；[第一百一十九轮](docs/rounds/round-119.md) 部署到服务器（`deploy/ubuntu/`，`UbuntuDeployTest`）：真服务器上才撞到三个错 —— 我加的 AppArmor 配置和系统自带的冲突、`--as-pid-1` 让 pdeathsig 被清掉（到点杀不干净，换 `--args`）、auto 档的命令写不了 `/work`（`canExec` 在生产恒为假）；**改了 `sandbox.js` 的服务器那份，要在真服务器上跑 `verify-hosted-shell.sh`，容器看不到 AppArmor**；收尾：A 记录加上后要 `systemctl restart caddy`（之前失败多次，Caddy 隔 6 小时才重签），www 只跳到主域名（两个源登录不共用），后端每个 SSE 接口都要在 Caddyfile 的 `@sse` 里；[第一百二十轮](docs/rounds/round-120.md) 线上卡死不是代理是带宽（约 1.5 Mbps，用户先不升级）：静态文件原来被 Spring Security 补成 no-store，改成 `private, no-cache`（304）；Service Worker 页面加载完再注册，预取 502KB → 166KB；macOS 安装包重打放上服务器；[第一百二十一轮](docs/rounds/round-121.md) 网页代码模式说「已写入文件」其实一个都没写：写最终回答的那一步另调模型重写、照上一轮的选项编的；改成回答就是代码 agent 自己的结论（和命令行一样），宿主的核对认「写了文件」的说法；[第一百二十二轮](docs/rounds/round-122.md) RAG 旁路跟着后端起、默认开（`zhiqu-rag.service`：只听本机、出不了网、`PartOf=` 后端；`rag-from-dev.sh` 在开发机上打离线包，服务器上不从外网下），重建索引先看旁路（原来线上永远 building），每个人只查得到自己的；[第一百二十三轮](docs/rounds/round-123.md) Codex 同级第 8 步：子 agent（命令行，explorer 真只读 / worker 同档，深度 1、并发 3、一句 8 个、200 万 token；收尾推一次 wait_agent 再停；各自一份「读过什么」、终端确认一次只问一个）；[第一百二十四轮](docs/rounds/round-124.md) RAG 一个启用的索引都没有时自己往前推（对账 → 建 → 启用，`RagBootstrapScheduler`）：线上的两个索引是空的（Wiki 页写的时候 RAG 关着、没进投影表）；[第一百二十五轮](docs/rounds/round-125.md) 桌面版改架构第 1 + 4 步：Mac 桌面应用打开网站、包里不带 Java / JRE；外壳的门收紧（桥只认自己网站的主框架、链接按服务器主机分里外、`file://` 不交给系统），连不上 / 5xx 说清楚、⌘R；命令行连 47615 被拒不再替人打开应用；[第一百二十六轮](docs/rounds/round-126.md) 命令行 0.2.0 带上子 agent（服务器的最新版本跟着打进 JAR 的命令行、部署前先看 npm）；子 agent 能起后台命令、停下前先停掉自己的；桌面版断网时 Service Worker 拿缓存顶上、外壳不说连不上 —— 桌面里不装、启动清掉；[第一百二十七轮](docs/rounds/round-127.md) AI 助手照 Codex 在回答里按顺序列出每一步（思考 / 命令 / 新建 / 修改 / 检索…，点开看输出和 diff），代码模式和普通聊天同一种形状，存 `steps_json`（V48）；[第一百二十八轮](docs/rounds/round-128.md) 代码循环到点时宿主先退了、后端写它抛异常没读结果、另调模型编了「没改文件」—— 照样读完、没结论就照实说；思考看原文；命令行存档的「过程：」改成步骤；zhiqu 自己 review 修了 5 处，我再 review：被推回去的「已写入」又被当成结论（结论必须是最后说的那句）、exec 重写时存档步骤被清；点侧栏换页弹「页面出了错」（交叉淡化没做成被兜底当成出错）
- [第一百二十九轮](docs/rounds/round-129.md) 桌面版本机代码助手（方案第 2 步）：外壳按需起 node 跑宿主，12 小时令牌只认四个接口；写只成草稿。页面还没接
- [第一百三十轮](docs/rounds/round-130.md) 边做边说：调工具前一句判断马上显示（终端一行灰字、步骤里一条点不开的 note），思考原文照旧收着；[第一百三十一轮](docs/rounds/round-131.md) 斜杠命令和选择文件夹只在桌面应用里，确认写进选过的文件夹；[第一百三十二轮](docs/rounds/round-132.md) 桌面应用自己更新（左下角胶囊：比版本、核 sha256、一次性脚本先拷后换）、生成中还能发消息（队列 / 立即）、RAG 建索引有自己的读超时（1.8 秒是查询的预算）、工具循环 20 → 40；[第一百三十三轮](docs/rounds/round-133.md) 回答不再绑在那条 SSE 上（ChatRunHub + 重连 + 一份事件落地），「立即」改成补充信息；桌面轮数对齐、选完文件夹切不过去；[第一百三十四轮](docs/rounds/round-134.md) 显式代码任务 80 轮 / 10 分钟、整条回答 15 分钟，CLI 默认 80 轮、宿主可接 120 轮，页面按外壳真实预算等待；[第一百三十五轮](docs/rounds/round-135.md) 模型能自己看页面（`preview_page` 宿主侧截图，图进上下文；后端按 1200 token 估、Anthropic 转 image 块）；[第一百三十六轮](docs/rounds/round-136.md) 去掉限时和限轮次，没做完的活下一轮接上；[第一百三十七轮](docs/rounds/round-137.md) 记忆第 1 步止血：图按张记账、摘要保险、不转圈、监听泄漏、会话文件图外置、记忆满了拒绝；[第一百三十八轮](docs/rounds/round-138.md) 记忆第 2 步：工作状态卡（清单记账、`note`、压完还回去、取代 progress.md）；[第一百三十九轮](docs/rounds/round-139.md) 记忆第 3 步：先清再摘（可取回的占位、摘要锚定增量）；[第一百四十轮](docs/rounds/round-140.md) 记忆第 4 步：缓存（用量和命中看得见、系统提示定住、三处断点、直连也标）；[第一百四十一轮](docs/rounds/round-141.md) 记忆第 5 步：跨会话（开工时给最近三段、search_sessions / read_session）；[第一百四十二轮](docs/rounds/round-142.md) 记忆第 6 步：项目笔记（`.zhiqu/memory/`、程序维护的地图、`/memory`）；[第一百四十三轮](docs/rounds/round-143.md) 记忆第 7 步：用户记忆逐条（V49、加 / 改 / 作废的草稿、按预算读、命令行开工带上）；[第一百四十四轮](docs/rounds/round-144.md) 记忆第 8 步：尺子（3.2 万窗口的长活题、压缩后几步动手 / 重复读取 / 清单倒退 / 命中 / 花费）；[第一百四十五轮](docs/rounds/round-145.md) 应用的会话在命令行里接着做第 1 步：桌面代码模式写会话记录（`app-<对话号>`），命令行 `/resume` 看得见，记忆各层在应用里也有了；[第一百四十六轮](docs/rounds/round-146.md) 第 2 步：两边轮流说（一轮一把锁、命令行先读进应用说的）；[第一百四十七轮](docs/rounds/round-147.md) 第 3 步：没有文件夹的对话在 `/resume` 第二段接文字版；[第一百四十八轮](docs/rounds/round-148.md) 第 4 步：暴力测试（两边狂点、强杀、600MB 记录、挪文件夹、本机后端真库、真浏览器），修了回放攒工具输出全文、桌面开工带上长期记忆；[第一百四十九轮](docs/rounds/round-149.md) 背景换白、AI 助手右侧去掉执行轨迹（只留产物）、知识 Wiki 照 Obsidian 平铺；[第一百五十轮](docs/rounds/round-150.md) 干活中途补充第 1 步：循环里的收件箱（入口还没接）；[第一百五十一轮](docs/rounds/round-151.md) 第 2 步：终端里回车补充、Tab 排队（npm 0.2.6）；[第一百五十二轮](docs/rounds/round-152.md) 第 3 步：网页代码模式（宿主 say / say_ack、`SteerPort`、页面默认补充）；[第一百五十三轮](docs/rounds/round-153.md) 第 4 步：桌面本机（外壳认 say / say_ack / steered，页面走外壳）；[第一百五十四轮](docs/rounds/round-154.md) 第 5 步：普通聊天（Wiki 工具循环轮间读补充，桌面应用 1.5.5）；[第一百五十五轮](docs/rounds/round-155.md) 第 6 步（上）：进程级暴力测试；[第一百五十六轮](docs/rounds/round-156.md) 代码模式撤回这一轮的草稿（`discard_draft`）；直连 Claude 的截图不再变成 [object Object]
- [第一百五十七轮](docs/rounds/round-157.md) Windows 原生外壳：C# + WinForms + WebView2（.NET Framework 4.8，用户不用装运行时），窗口里打开网站、不再带 Java / MySQL；Costura 打成单文件 exe（0.59MB），窗口图标和 exe 图标都是设计稿的 `zhiqu.ico`；单实例、记窗口位置、站外链接走系统浏览器、断网说明 + 重试；传上服务器 `data/downloads`，接口 sha256 对得上；[第一百五十八轮](docs/rounds/round-158.md) Windows 本机代码助手（内嵌官方 Node + CLI、选目录、草稿确认、离页恢复、停止与中途补充）、系统通知、同发布资源的迷你胶囊与真实拖动、自更新；auto 档本机直接命令明确不是系统沙箱；真 C# / Node / WebView2 / 更新检查
- [第一百五十九轮](docs/rounds/round-159.md) 网页「下载桌面版」的 Windows 描述与现行原生外壳一致：和 Mac 一样打开网站、同一账号同一份数据、断网时看不了，删去旧的自带后端 / MySQL 配置；缓存令牌 `20261120-r159`
- [第一百六十轮](docs/rounds/round-160.md) coding agent 用户决策第 1 步：统一 `ask_user` 协议与循环接线，CLI 多问题面板（↑↓ 选、Enter 记录、←→ 切题、其他输入、最后提交）；混发工具整批零副作用，推荐项不自动采用，exec / 子 agent / 无回答者不下发；网页 / 桌面桥后续轮次接入
- [第一百六十一轮](docs/rounds/round-161.md) 第 2 步：网页代码模式结构化决策——宿主 `question` / `question_result`、`DecisionPort` 校验与幂等、SSE 回放、输入框上方多问题弹窗（切题、推荐项、其他输入、最后提交）；旧客户端能力降级，缓存令牌 `20261122-r161`；桌面本机桥后续轮次接入
- [第一百六十二轮](docs/rounds/round-162.md) 第 3 步：macOS 本机决策桥——页面显式声明 `userDecision`，外壳转发问题、复核答案并幂等提交，待答 / 已答进 `resume` 快照；复用输入框上方多问题面板，停止与迟到答案有收尾
- [第一百六十三轮](docs/rounds/round-163.md) 第 4 步：Windows 本机决策桥源码——能力声明、答案校验与幂等、已答快照；当前 macOS 环境只做共享层回归，C# / WebView2 与 Windows 进程验收明确留待 Windows 真机
- [第一百六十四轮](docs/rounds/round-164.md) CLI 离散选项统一键盘交互：`/model` 上下选模型、左右选思考强度；模式、会话、子 agent、后台任务和项目笔记的编号操作改为选择器，旧参数兼容；[第一百六十五轮](docs/rounds/round-165.md) 首页加 zhiqu code 宣传区（仿 Claude Code，`npm install -g zhiqu` 一键复制、终端示例）；[第一百六十六轮](docs/rounds/round-166.md) 长活省钱第 1 步：核对员不思考、没答好不算执行者的；先清也清旧调用的参数；大窗口清不出就提前摘；[第一百六十七轮](docs/rounds/round-167.md) 第 2 步：会话记录里清理只记换掉的那几条（`clear`），真摘要才记全量；[第一百六十八轮](docs/rounds/round-168.md) 第 3 步：`preview_page` 带文字版的页面情况（注入一行探针、截图像素），核对员也看最后一张截图；[第一百六十九轮](docs/rounds/round-169.md) 第 4 步：shell 改了哪些文件看得见（快照 + 内容哈希），用脚本改源码时提醒、替换没对上照实说；[第一百七十轮](docs/rounds/round-170.md) 第 5 步：换了一件事（模型判断）先压成摘要，含糊的目标先定验收标准（`criteria`）；[第一百七十一轮](docs/rounds/round-171.md) 第 6 步：进程没正常结束时记下原因（`exit` 行、用量带内存），下次启动说出来、直接回车接着做；[第一百七十二轮](docs/rounds/round-172.md) 第 7 步：真模型量（¥0.80）——核对员改回思考、上限 8192（不思考太松），换任务判断 9/9，端到端没改坏；命令行 0.2.9；[第一百七十三轮](docs/rounds/round-173.md) 网页版 agent / 带工具的服务：验收底线补进目标提示和核对材料，只写展示层也会被核对；[第一百七十四轮](docs/rounds/round-174.md) 验证脚本（`.tmp-*.js`）收成可重跑测试之前删不掉，预览页可以删；[第一百七十五轮](docs/rounds/round-175.md) `node --check` 只算 L0，不能把清单项标完成，也不能用来宣告目标达成；[第一百七十六轮](docs/rounds/round-176.md) 同一处改到第 3 回要写下根因，没写下不能再改，也不为验证去改播放速度或延时；[第一百七十七轮](docs/rounds/round-177.md) 收尾时把这次改过的 README 里的已知边界拿来问用户，没问不能宣告达成；命令行 0.2.10；[第一百七十八轮](docs/rounds/round-178.md) 直连按网关同一张表发送思考档位，思考原文带回下一轮，拒绝就去掉并记住；[第一百七十九轮](docs/rounds/round-179.md) shell 替换没改到算失败，改到的行计入第 3 回根因；[第一百八十轮](docs/rounds/round-180.md) 按文件名找文件的 glob，不再把这个名字指去 list_files；[第一百八十一轮](docs/rounds/round-181.md) 同一批只读最多 4 个一起跑，结果仍按调用顺序落盘；[第一百八十二轮](docs/rounds/round-182.md) 改了测试文件就由 harness 跑 node --test，不猜整仓；[第一百八十三轮](docs/rounds/round-183.md) 截图带 8×8 亮度格，并写明是不是软件渲染；[第一百八十四轮](docs/rounds/round-184.md) 没有可执行检查就不能判目标达成；[第一百八十五轮](docs/rounds/round-185.md) 网页宿主没传思考档位不再改成 instant，桌面选了项目目录才加载 skills；[第一百八十六轮](docs/rounds/round-186.md) 直接 shell 拒绝命令里写明的工作区外写入；[第一百八十七轮](docs/rounds/round-187.md) 探针记下着色器编译和链接失败，仍是一行；[第一百八十八轮](docs/rounds/round-188.md) 这一轮留一个浏览器，按真实时间连拍，没有虚拟时间；[第一百八十九轮](docs/rounds/round-189.md) 没有可执行检查时问人一次，并指到最后一张预览；[第一百九十轮](docs/rounds/round-190.md) 评测账本认得 deepseek-flash，思考关着的对照接着跑；[第一百九十一轮](docs/rounds/round-191.md) 去掉 AI 助手输入区的联网按钮，网页和桌面应用同一份页面；[第一百九十二轮](docs/rounds/round-192.md) 正文前面的思考和工具收成一行灰色小字，点开再看每一步；[第一百九十三轮](docs/rounds/round-193.md) 命令行 0.2.11，先发 npm 再部署；[第一百九十四轮](docs/rounds/round-194.md) OBSERVABLE 认「0 报错」；[第一百九十五轮](docs/rounds/round-195.md) 守卫事件进会话记录，评测按 kind 计数；[第一百九十六轮](docs/rounds/round-196.md) 结果带提交号指纹，`compare.mjs` 配对比较（题太少不宣称）；[第一百九十七轮](docs/rounds/round-197.md) 直连 Anthropic 认得出截断，exec 轮数用完退出码 3；[第一百九十八轮](docs/rounds/round-198.md) 摘要分块按 token 算（中文一块不再超窗口）；[第一百九十九轮](docs/rounds/round-199.md) 模型调用重试补齐种类、指数退避，直连读 Retry-After；[第二百轮](docs/rounds/round-200.md) 空回复推回一次，看不见的文件不算读全；[第二百零一轮](docs/rounds/round-201.md) token 估算算上工具表；[第二百零二轮](docs/rounds/round-202.md) 工具参数统一按 schema 看（先做没有歧义的转换）；[第二百零三轮](docs/rounds/round-203.md) apply_patch 认 unified diff；[第二百零四轮](docs/rounds/round-204.md) read_file 可选行号，search 加上下文行；[第二百零五轮](docs/rounds/round-205.md) 子 agent 共享笔记接上工具、授权不回流、写同一个文件说清是谁；[第二百零六轮](docs/rounds/round-206.md) 上下文超长先压缩再重试；[第二百零七轮](docs/rounds/round-207.md) 命令留下的后台进程不再拖到超时；[第二百零八轮](docs/rounds/round-208.md) 项目配置要先信任（`zhiqu trust`）；[第二百零九轮](docs/rounds/round-209.md) edit_file 认弯引号和整块缩进偏移；[第二百一十轮](docs/rounds/round-210.md) goal 的证据由 harness 认；[第二百一十一轮](docs/rounds/round-211.md) 收尾验证认 pytest / go test / cargo test；[第二百一十二轮](docs/rounds/round-212.md) 命令和工具输出留头留尾；[第二百一十三轮](docs/rounds/round-213.md) 沙箱挡住系统服务的 Unix socket
- [第二百一十四轮](docs/rounds/round-214.md) 写以后会被执行的文件时 ask 档单独确认，auto 档和 shell 的结果标出
- [第二百一十五轮](docs/rounds/round-215.md) 每轮影子快照和 `/undo`：独立 `GIT_DIR`，不碰项目 Git 和忽略文件
- [第二百一十六轮](docs/rounds/round-216.md) MCP 撞名加后缀、stdio 单行限 1 MiB、断线后重连但不重放调用
- [第二百一十七轮](docs/rounds/round-217.md) 可选 ripgrep 字面搜索，保留原过滤与排版，异常完整回退 JS（本机无真 rg）
- [第二百一十八轮](docs/rounds/round-218.md) exec 加金额 / 总时长上限：用户级 price，达到上限退出 4，JSON 带原因
- [第二百一十九轮](docs/rounds/round-219.md) A/A 实跑：同一 CLI 两臂通过率差 0、95% [-15,+15]、p=1，记录噪声宽度
- [第二百二十轮](docs/rounds/round-220.md) log-compaction 明确 JSON 顶层数组和段格式；新 A/B 各 5/5，原格式错误消失
- [第二百二十一轮](docs/rounds/round-221.md) E0 补齐 6 道新题和 13 + 2 判别子集，56/56 对照组成立
- [第二百二十二轮](docs/rounds/round-222.md) L5 提示句已加；正式 SWE A/B 等 Docker，未出结果前不宣称完成
- [第二百二十三轮](docs/rounds/round-223.md) 命令行 0.3.0，提交并推送；L5 仍待正式 A/B，npm publish 未执行；[第二百二十四轮](docs/rounds/round-224.md) 本机模型网关（AIS Switch，只认本机回环地址）进 /model、Responses 直发，命令行 1.0.1、桌面版号 1.7.0；[第二百二十五轮](docs/rounds/round-225.md) 中文不断在词中间、标题提示不再盖住任务名、没设提醒不先铺红字；[第二百二十六轮](docs/rounds/round-226.md) 空对话落在中间、示例收成可点的句子、今天空着时指向四象限、零不再又黑又重；[第二百二十七轮](docs/rounds/round-227.md) 按下有回馈、搜索框里不再多一圈、侧栏和状态更好点；[第二百二十八轮](docs/rounds/round-228.md) 悬停照 Claude 逐帧：字色和光环缓出，不再一下子铺底；[第二百二十九轮](docs/rounds/round-229.md) 空对话标题放大、字重放轻，输入框 15px，页标题让开；[第二百三十轮](docs/rounds/round-230.md) AI 助手左侧列出文件夹，点开是里面的对话，上传挪到右侧；[第二百三十一轮](docs/rounds/round-231.md) 文件栏改成 Claude 的内容卡片，页头文件按钮打开，不再放上传文件
- [第二百三十二轮](docs/rounds/round-232.md) 只聊天不必选文件夹；新对话直接打开，标题由第一句话总结，之后可以点开改；[第二百三十三轮](docs/rounds/round-233.md) 输入框里的文件改成 120 像素方块，图片是缩略图，别的文件是一页纸；[第二百三十四轮](docs/rounds/round-234.md) 发出去的文件留在那条消息上，点开能看正文；[第二百三十五轮](docs/rounds/round-235.md) 以前在本机开过的文件夹和里面的对话重新列出来；[第二百三十六轮](docs/rounds/round-236.md) 资料引用不进右侧，生成的文件和上传的资料同一列卡片；三个点落在悬停底正中；日历和文本有自己的图标；[第二百三十七轮](docs/rounds/round-237.md) 左侧选中的文件夹和下方输入区是同一个；文件夹右边悬停出加号，新开的叫未命名聊天，第一句之后改标题；空的未命名记录不再列出；[第二百三十八轮](docs/rounds/round-238.md) 步骤摘要改成一行可展开的说明，任务清单的每一项直接出现在回答里；[第二百三十九轮](docs/rounds/round-239.md) 文件夹里的对话也有三个点、删除说不可恢复，只聊天有入口且收起文件夹，长记录读最新 400 条，产物不串对话；[第二百四十轮](docs/rounds/round-240.md) 命令行 shell 两三行摘要、Ctrl+O 备用屏详情、Ctrl+B 原进程转后台，鼠标可点运行中的命令，真终端逐帧验过；[第二百四十一轮](docs/rounds/round-241.md) 步骤摘要留在原位，仅下方详情短暂向下淡开，暂停跟底并支持连点反向；[第二百四十二轮](docs/rounds/round-242.md) 聊天区固定滚动槽，步骤开合不左右移；本机CLI记录恢复已有思考、命令和工具结果；[第二百四十三轮](docs/rounds/round-243.md) 新对话和文件夹加号先留空白草稿，首发才创建归档，附件也延迟上传；[第二百四十四轮](docs/rounds/round-244.md) AI左侧文件夹固定滚动槽，开合不挤动标题按钮与列表，44px竖条保持原样；[第二百四十五轮](docs/rounds/round-245.md) 内置自托管 Pinglet，匿名浏览器去重与浏览量，普通网页单次采集、敏感内容不发送；[第二百四十六轮](docs/rounds/round-246.md) 文件夹内本机CLI聊天菜单支持确认删除，统一会话锁与路径边界，项目文件保留；[第二百四十七轮](docs/rounds/round-247.md) 档位菜单仅plan/manual/auto，旧OFF保留关闭状态；[第二百四十八轮](docs/rounds/round-248.md) 只聊天加号避让侧栏收起按钮；[第二百四十九轮](docs/rounds/round-249.md) 输出灰行按真实动作更新，取消等模型计时；[第二百五十轮](docs/rounds/round-250.md) 网页沙箱补上 DNS 和证书才能出外网；没有系统沙箱的应用在联网开着时走直接命令；第一句一发出就请模型起标题，字从左往右滚出来；[第二百五十一轮](docs/rounds/round-251.md) 文件夹下第一条对话和文件夹行之间留出 4px，悬停底不再贴在一起；[第二百五十二轮](docs/rounds/round-252.md) 点左侧文件夹停在原地展开，不再弹到列表最上面；[第二百五十三轮](docs/rounds/round-253.md) 侧栏悬停立刻到位、再淡一档，选中约 10%，三个点和发送键不再自铺一块底或缩小；[第二百五十四轮](docs/rounds/round-254.md) 只聊天照旧全设备同步，带文件夹的对话按设备隔离（V52 设备号，左侧和启动选中同一判据，旧数据按「本机知道这个文件夹」认）；[第二百五十五轮](docs/rounds/round-255.md) 左侧文件夹只列这台电脑授权过的，过期的最近项目和文件夹不在列表里的对话都不再列出，右侧加号不会再提示没授权；[第二百五十六轮](docs/rounds/round-256.md) 以前用命令行 / 本机后端跑过的文件夹先让系统「选文件夹」选一次再新建 / 发送，不再等发出去才被外壳拒；[第二百五十七轮](docs/rounds/round-257.md) 命令行 / 本机后端用过的文件夹也算授权（`LocalFolders` 与 `~/.zhiqu` 历史，没收录家目录），桌面应用 1.9.10；[第二百五十八轮](docs/rounds/round-258.md) 桌面应用 auto 档写文件 / 改文件直接落盘、不再弹确认框（和命令行 auto 一样），桌面应用 1.9.11；[第二百五十九轮](docs/rounds/round-259.md) 左侧文件夹行只管展开 / 收起（点一下展开、再点一下收起，不再切换工作区），行首箭头展开转 90°、对话区 0fr→1fr 过渡、就地改类不重画，Chrome 与 WebKit 都逐帧验过；[第二百六十轮](docs/rounds/round-260.md) 本机记录回放：没有正文的那几轮不再各画一条灰行，步骤并到下一条有正文的回答上；灰色折叠只在模型有正文或还在进行时画；[第二百六十一轮](docs/rounds/round-261.md) 首页照 Claude 首页的版式重画：首屏衬线大标题 + 两侧四张小截图卡片（原轮播）、三栏编号、场景页签、一整天时间线、常见问题、结尾提问；[第二百六十二轮](docs/rounds/round-262.md) 整轮没有输出时留一句说明（「这一轮做了 N 步，但没有输出。」），首页八张截图重出；[第二百六十四轮](docs/rounds/round-264.md) 桌面 auto 档直写时不再发「改动只生成草稿」那段说明，真写了盘却把结论说成草稿会被推回去；[第二百六十三轮](docs/rounds/round-263.md) Pinglet 统计修好 Safari 访客：`fetch` 去掉 `mode:same-origin`（和 `no-referrer` 同用会把 `Origin` 发成 null 被 403），Caddy / 适配层允许缺 `Sec-Fetch-Site` 但拒绝明确跨站；[第二百六十五轮](docs/rounds/round-265.md) 上下文占用：命令行 `/usage` 弹一条按类别分色的长条和逐类说明（`zhiqu-cli/src/context-usage.js`、`render/context-bar.js`）；网页 / 桌面输入框下加一个圆圈（灰段 = 用了多少），点开向上拉起面板，普通聊天问只读的 `GET /api/ai/context`（`ChatContextUsage`，「工具」算服务器上能用的工具表），代码工具循环用宿主收尾交回的 `contextUsage`（按对话存，V53）；缓存令牌 `20261205-r272`；[第二百六十六轮](docs/rounds/round-266.md) 没有 Chrome 的机器上预览只剩一张静态图：WebKit 助手窗口挪回屏幕内并设透明（rAF 恢复）、等探针回包再截图、能点能连拍；渲染器照页面里读到的写；找不到浏览器再找 Playwright 缓存里的 Chromium；[第二百六十七轮](docs/rounds/round-267.md) 可编程检查：新工具 `check_page`（模型写的脚本在页面里跑，JSON 带回来；页面里的 `zq` 能点、拖、等、量矩形、读像素、算帧差和闪烁）和 `view_shot`（裁剪放大回看），截图存进工作区 `.zhiqu/shots`；[第二百六十八轮](docs/rounds/round-268.md) 命令行版本号 1.0.5 → 1.1.0（只改 `zhiqu-cli/package.json`；未发 npm、未部署、未重打桌面应用）；[第二百六十九轮](docs/rounds/round-269.md) 命令行存档把上下文占用一起交给应用（洗过、按对话存、还成立就照它显示），页面按对话分槽（本机对话按会话 id 找绑定的对话、找不到就照实说），桌面本机一轮也把宿主那份存回服务器；面板里那一行说明用户让全部去掉了；本机对话找服务器那一段补了 `app-<号>` 与存档列表两条路；面板总数照实际请求算（估算不算工具表，每轮收尾按实际请求存一份）；点圆圈先画手里的数、后台再取，切换对话时圆圈立刻换；命令行 `/usage` 与恢复会话时把占用报给服务器，外壳放行 `context` 让桌面宿主直接算本机会话；缓存令牌 `20261205-r277`；[第二百七十轮](docs/rounds/round-270.md) Windows 外壳判据在真 Windows 上第一次跑通：auto 档写文件直接落盘（第二百五十八轮定的，Windows 判据没跟上）、每个场景一个自己的项目文件夹；四个用例全绿；[第二百七十一轮](docs/rounds/round-271.md) 内置 skill（`zhiqu-cli/skills`）打进 macOS / Windows 两个桌面应用的包 —— 桌面本机一轮靠 `code-host.js` 的 `hostSkills` 读包根下的 `skills/`，不带的话桌面上一个内置 skill 都没有（命令行有）；[第二百七十二轮](docs/rounds/round-272.md) 站外链接按 macOS 那条规则：交给系统的只有 http / https / mailto（`file://` 不交），导航被取消 / 被新导航顶掉时不算「连不上」（原来点一下站外链接就闪一句「连不上：操作已取消」）；Windows 1.7.1 已上传（公网哈希与本地一致）；顺带修了部署脚本：服务器给管道里的脚本加 BOM，bash 从管道读不跳它，远端那步的 `set -e` 实际没生效 —— 现在每步各自 `|| exit 1`；[第二百七十三轮](docs/rounds/round-273.md) macOS 侧把内置 skill 补上（第二百七十一轮只改了打包脚本、没在 Mac 上重打包 —— 线上 1.9.17 的包里没有 `skills/`，桌面上一个内置 skill 都没有，命令行有 8 个）：新判据 `DesktopPackageSkillsTest` 对着**交付的 .app** 量（skill 名单与仓库一致、包里的宿主 `hostSkills` 真认得、包里的 `src` 与仓库逐文件同哈希）；打包 1.9.18 已上传（公网 version/size/sha256 与本地一致）、后端已部署
