# ZHIQU.md

给以后在这个仓库里干活的 coding agent 看的工作说明。

**先读这一段。** 同一目录里，`zhiqu` 命令行只加载 `ZHIQU.md`，不再读 `CLAUDE.md`（`zhiqu-cli/src/instructions.js`），也不读 `AGENTS.md`；但 `CLAUDE.md` 才是完整、权威的规矩，这份文件只是入口和主线，冲突时以 `CLAUDE.md` 与代码为准。`CLAUDE.md` 三万多字符，超过命令行 20K 的单文件上限，整份读进来时只有前面一段 —— 所以这里不搬运它，只留下做事前必须知道的。这份文件自己也要压在 20K 字符以内，只留主线。细节按主题在 `docs/notes/`，每一轮的经过在 `docs/rounds/round-NN.md`。`AGENTS.md` 是英文旧稿（还写着 `V36`、`static/js/`、14 个页面），别拿它判断现状。下面提到的迁移号、缓存令牌这类具体值会随每一轮变化，以代码为准。

## 这是什么

- 知趣·象限：以四象限（艾森豪威尔）为骨架的个人 AI 办公助手，带个人知识 Wiki 和可选的 RAG 语义检索。2026-10-04 之前是给大学生的学习系统；内部名字 `StudyTask`、`study_record`、`create_study_plan` 故意没改。
- 一个 Spring Boot 单体，三个入口：网页（前端打进同一个 JAR）、桌面应用（macOS Swift + WKWebView、Windows C# + WebView2，原生外壳打开线上网站，包里不带 Java）、npm 命令行 `zhiqu`（1.x，循环和工具跑在用户电脑上，服务端只做登录、模型网关、存档和远程工具）。
- 前端是原生 HTML / CSS / ES 模块，**没有构建步骤**，改完刷新即可。

## 目录：哪些是活的

- 唯一在跑的网页在 `zhiqu-backend/src/main/resources/static/`。`assets/zhiqu-api.js` 是共用层，`assets/pages/` 每页一个 ES 模块，`service-worker.js` 管 PWA 缓存。
- 根目录的 `zhiqu-ui/` 是 2026-09-02 的旧副本，**没有任何构建或服务读它**。改它不生效。
- `zhiqu-backend/target/classes/zhiqu-cli/` 是打包时塞进 JAR 的命令行源码副本。改 `zhiqu-cli/`，重新打包才会更新。
- `.claude/worktrees/` 是整份旧检出；`.zhiqu/` 是命令行的本地状态（设置、会话存档、项目笔记），不进 git，别改别删；`target/`、`downloads/`、`private-uploads/`、`rag-service/.venv/`、`benchmark-work/`（评测下载数据和容器日志，已 gitignore）、各处 `graphify-out/` 是产物或私有数据。搜索时排掉，否则会搜到旧副本。
- `competition/`、`competition-work/` 是参赛材料和录屏 / 文档生成脚本（有成百 MB 的 mp4 / mov，未跟踪），不参与构建；`postman/` 是接口集合与协议片段，`tools/layout-check/` 是真浏览器量手机 / 放大布局的脚本（要 playwright，不是 Maven 判据）。
- `conformance/` 不是文档：`text-edit.json` 和 `workspace-rules.json` 是 Java 与 JS 两份实现共用的用例表，改规矩要两边一起过。
- `rag-service/` 是可选的 Python 旁路；`tools/benchmarks/` 是评测工具（真跑要花模型钱）；`pdf-parser-eval/` 是独立 Maven 项目，不属于主构建。

## 构建、运行、部署

- JDK 17。这台机器默认 JDK 太新，Lombok 会编不过：`export JAVA_HOME=/Users/hmz/Library/Java/JavaVirtualMachines/temurin-17.0.20.1/Contents/Home`。先看 `mvn -version` 的 Java version，再怀疑代码。
- 库只要存在，结构由 Flyway 启动时迁移：`CREATE DATABASE zhiqu_db DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_general_ci;`。**不要手动执行 `zhiqu-backend/src/main/resources/db/schema.sql` / `data.sql`**（旧流程，跑出来的不是当前结构）。
- 加迁移：`zhiqu-backend/src/main/resources/db/migration/V<n>__描述.sql`。现在到 `V52`，下一个空号是 `V53`；只做加法（新表、新的可空列），老数据照样合法。
- 打包运行：`cd zhiqu-backend && mvn clean package -DskipTests && java -jar target/zhiqu-backend-0.0.1-SNAPSHOT.jar`，打开 `http://localhost:8080`。
- 本机常用 `--server.port=18080`、`--app.rag.enabled=false`。起验证用的后端时再带 `--app.workspace.state-file=$TMPDIR/zhiqu-verify-state.json`，否则它会读用户真实的 `~/.zhiqu/workspace-state.json`，还可能照用户选的档位跑命令。RAG 旁路默认开，连不上会自己退回关键词检索，不起 sidecar 也能用；健康检查是 `/health/live`、`/health/ready`，都要 bearer token，启动见 `rag-service/README.md`。
- **停实例按端口，不按进程名**：`kill $(lsof -nP -iTCP:8080 -sTCP:LISTEN -t)`。`pkill -f java` 会把 IDE 一起带走。
- `app.cookie.secure` 默认 `true`；本地 http 登录不进时临时改 `false`，上 HTTPS 后改回。
- 桌面应用都是「原生外壳打开线上网站」，包里不带 Java / JRE：macOS 是 Swift + WKWebView（`bash deploy/desktop/package-macos-native.sh`），Windows 是 C# + WebView2 单文件 exe（`.\deploy\desktop\package-windows-native.ps1`，要 .NET SDK 8；老 `package-windows.ps1` 是 jpackage 带后端，留着备查）。**外壳改了要重新打包才到用户手里**，网页改了不用。
- 线上：`ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/deploy-from-dev.sh`，细节在 `deploy/ubuntu/README.md`。Caddy 的 `@sse` 要列出每个流式接口（现在是 `api/ai/chat/stream`、`api/ai/runs/stream`、`api/harness/model/stream`、`api/shared-plans/events`、`api/admin/events`），新加 SSE 接口不加会被缓冲；改了服务器端沙箱（`zhiqu-cli/src/tools/sandbox.js` 的 hosted 那份）要在真服务器跑 `deploy/ubuntu/verify-hosted-shell.sh` —— 容器里看不到 AppArmor。
- 线上还有 Pinglet 访客统计（`deploy/ubuntu/pinglet/`，独立 Node 服务，只听 `127.0.0.1:3456`，部署脚本默认装）：只放行 `POST /_pinglet/ping`，要求本站 `Origin`；改 Caddy / 适配服务要跑 `npm test --prefix deploy/ubuntu/pinglet`（`test:proxy` 要真 Caddy）。

## 测试

```bash
cd zhiqu-backend
mvn -o test                            # 全量；第一次联网跑要先取 junit-platform-launcher
mvn -o test -Dtest=WikiToolGuardTest   # 单个类；多个用逗号，不是 +
mvn -o clean test                      # 改了任何 public 构造器 / 方法签名之后必须 clean
cd ../zhiqu-cli && npm test            # 命令行，node --test test/*.test.js（111 个文件；Maven 的 HarnessCliNodeSuiteTest 也会扫这一套）
```

- 集成测试要 Docker（Testcontainers）。**没有 Docker 时会静默跳过**：`Tests run: N, Skipped: N` 不是通过。显式跳过写 `-Dzhiqu.skipDockerTests=true`。
- 前端行为判据是 node 脚本（`zhiqu-backend/src/test/resources/js/`，80 个），由 Java 侧 `NodeRunner` 逐个点名调用，直接加载发布的 `zhiqu-api.js`，不在 Java 里重写。**新加一个脚本不会自动跑**：要在某个 `*Test` 里加 `NodeRunner.run(...)`。没 node 会显式失败；用 `-Dzhiqu.nodePath=<绝对路径>` 指位置，`-Dzhiqu.skipNodeTests=true` 才是显式跳过。
- 手机 / 放大 / 窄视口另用 `tools/layout-check/check.js` 量（真 Chromium + playwright；先用 `seed.js` 塞极端内容，空账号全绿不算数）。
- 测试配置在 `zhiqu-backend/src/test/resources/application.properties`：Redis 指到 1 号端口（进程内替身，不碰开发机 6379）、`app.scheduling.enabled=false`、工作区状态文件指到临时目录。测试不要读用户的 `~/.zhiqu/`。
- 限流默认开（`RateLimitFilter`）：登录 / 注册 12 次/分、AI 写 40、命令行模型流 60、其它 API 180；反馈 6、运行问题 10、设备码 30 各一个桶。脚本化端到端测试注册很多用户会撞 429。
- **新判据要见过红才算数**：扰动源码，确认它红；再看是 `Failures`（断言说话）还是 `Errors`（上下文塌了，断言根本没跑）。扫空和扫干净在报告里长得一样。经过见 `docs/notes/testing.md`。
- 验证脚本（`.tmp-*.js`）要收成能重跑的测试（引用 `node:test` / `node:assert`）才删得掉；一次性的预览页可以删。`node --check` / 语法检查只算 L0，不能把清单项标完成，也不能用来宣告目标达成。
- `-Dtest=A+B` 不是多类语法：surefire 一条都不跑，还报 BUILD SUCCESS。

## 前端

- 每页是 `assets/pages/<页>.js` 的 ES 模块，壳按 `PAGE_MODULES` 加载：模块导出 `boots[页面](zqShared)`，可选导出 `dayReload`；模块顶层只许有声明。壳给模块的东西只走 `zqShared`。
- **改了 `static/` 下任何文件就换缓存令牌**：15 个 HTML 的 `?v=`（98 处）和 `service-worker.js` 的 `ZHIQU_CACHE` 一起换。现在是 `20261205-r271`。一致性由 `StaticAssetCacheTokenTest` 钉着，`CLAUDE.md` 里那一句由 `ClaudeMdTest` 钉着（这份文件里也要同步）；不换测试不会红，但用户会继续拿旧缓存。
- 新加一个 HTML 页面：`SecurityConfig` 的放行清单、`service-worker.js` 的 `CORE_ASSETS`、`PAGE_MODULES` 都要加。漏了放行，没登录时打开是空白 403（`MiniPomodoroTest` 钉着）。
- 样式：设计令牌只在 `assets/zhiqu-ui.css` 的 `:root` 定义一次（引用不存在的 `var()` 会让整条声明作废，不报错）；手机样式只有一段 `@media (max-width: 760px)`，放在最后。内联样式和写死的字号按文件只许降（`InlineStyleRatchetTest` 用 `==` 钉着）。字要细：正文 400、标题和主按钮 500，600 只给品牌标志和加粗（`DesignTokensTest`）。
- 图标只用 `zhiqu-ui.js` 的 `ICONS`，不用 Unicode 符号当图标（`IconSetTest`）。悬停说明照样写 `title`，由 `setupTips` 画成提示（WKWebView 不显示原生 `title`）；只有图标的按钮另给 `aria-label`。
- 页面头部一律 `<header class="zq-page-head">`：标题 + 一行 `.zq-page-sub` 在左、`.zq-page-actions` 在右（`PageHeadTest`）。
- 页面一打开就露出骨架，数据到了填进去；只有后台页和旧地址跳转页先遮着。文字一律系统无衬线字体，不从外网取字体 / 样式表；数字用 `.zq-num`，等宽字体只给代码。
- 业务错误是 HTTP 200 + `code != 200`，前端判 `result.code === 200`。写请求走 `request()`（去重、幂等键、重试），不要直接 `fetch`（`RequestResilienceTest`）。页面不带示例数据，静态 HTML 里不写死数字。
- **访客统计（Pinglet）**：`zhiqu-analytics.js` 只在 `https://zhiqustudy.com` 的普通页面发固定 `pageview`，不带账号 / 正文 / URL 参数。`fetch` **不要写 `mode: 'same-origin'`**：Safari / WebKit 和 `referrerPolicy: 'no-referrer'` 同用时会把 `Origin` 发成 `null`，Caddy 按本站 Origin 校验会 403，统计一条都没有（第二百六十三轮）。
- 桌面应用是 WebKit（WKWebView），内置浏览器是 Chromium：样式能力按 `CSS.supports` 选择，别固定假定 WKWebView 不支持；样子要在 WebKit 里量（`DesktopWebKitLayoutTest`）。
- 界面改了，首页首屏两侧的四张小卡片截图要重出（浅、深两套，用法在 `deploy/desktop/shots/seed-demo.js` 开头）。截图要开窗口，跑之前问用户（`HomeLandingTest` 钉着，原轮播判据已经没了）。

## 改一处，要同时改哪几处

- **AI 的模型请求**：每一处 OpenAI 兼容请求都要 `applyOpenAiReasoningOptions`（干活的轮传 `"OFF"`，DeepSeek 不说就默认思考），输出上限走 `OutputLimits`。新加一处会让 `ModelRequestThinkingTest` 红。
- **思考档位 / 缓存断点 / token 估算**：网关和直连（`direct.js`）用同一张思考档位表、同一套缓存断点规矩，拒绝就降级并记住；token 估算在 CLI 和服务的 `HarnessContext` 各一份，用 `test/fixtures/token-estimate.json` 对拍 —— 改一边要改另一边。
- **管理员接口**：每个方法第一句 `requireAdmin()`（`SecurityConfig` 没有按角色的规则，`AdminAuthorizationTest` 钉着）。个人访问令牌 `zqp_…` 只在 `/api/harness/**` 被认；桌面版本机代码的 `DESKTOP_CODE`（12 小时）只认四个接口（`HarnessPaths.allowsScope`）。
- **`ask_user` 协议**：CLI 面板、网页宿主 `question` / `question_result`、macOS 桥、Windows 源各一处；与其他工具混发时整批不执行，`exec` / 子 agent / 无人值守不下发。
- **写接口**：默认认 `Idempotency-Key`（`IdempotentWriteAspect`）；不认的在 `IdempotentWriteIntegrationTest` 里一个个列着，新加回 Cookie 的写接口会让它红。
- **「今天」**：服务端只有 `BusinessClock.today()`（`src/main/java` 里不许裸 `LocalDate.now()`、不许写死 `ZoneId.of`），前端只有 `today()`（不许 `toISOString()`，也不许拿 `localDate()` 当今天）。
- **工作区路径 / 命令规则**：`conformance/workspace-rules.json` 同时被 `WorkspaceRulesConformanceTest`（Java）和 `zhiqu-cli/test/conformance.test.js` 读；两边各自绿不算数，对同一份输入给出同样结论才算数。文本替换同理走 `conformance/text-edit.json`。
- **「下发什么工具」=「能执行什么工具」**：必须是同一份清单，每轮重算。
- **执行顺序**：只有 `AgentPosition` 一个出处；图的 `priority` / `parallelGroupId` / `dependsOn` 是推导的，不要手写。
- **桌面能力**：页面声明 `userDecision`、外壳校验并幂等提交、`resume` 快照各一处；新增能力三层一起加。Windows 外壳的 C# / WebView2 行为在这台 macOS 上验不了，留到真机。
- **新迁移**：下一个空号（现在 `V53`）、只做加法；实体 / Mapper / DTO 一起看。
- **首页截图**：见上，界面一改就要重出。

## 不能碰的边界

- **AI 写的东西一律先成草稿**：计划、任务、例行计划、长期记忆、Wiki 改动、代码改动，只有用户确认（`POST /api/ai/artifacts/{id}/confirm`；Wiki 走 `upsertRevisionPage`）才落地。例外（用户 2026-12-05 定）：代码工作区 **auto 档**在命令行和桌面本机代码助手里 `shell` / `write_file` / `edit_file` / `apply_patch` 都直接落盘；网页版 auto 只有 `shell` 直接落盘，写文件仍是草稿、确认后才生效。
- **代码工作区默认关闭，这个默认值本身就是安全边界**：档位 `OFF / READ / WRITE / EXEC`，认不出回落 `OFF`；生效要同时满足档位非 `OFF`、根目录存在、`server.address` 是回环地址。工作区接口第一句是 `requireLocal()`（只认本机请求，挡 DNS 重绑定和反向代理）。生产 profile 一律拒绝。有系统沙箱时 `shell` 默认**能联网**（2026-11-10 用户定），`--sandbox-network off` / `app.workspace.sandbox-network=off` 才断；服务器上 `hosted-enabled` / `hosted-shell-enabled` 默认都关，bubblewrap 探测不过就不给 `shell`。
- **`app.crypto.master-key` 一换，已有密文（AI 的 key、Wiki 正文、任务标题）就解不开**；连同一个库的几个后端必须用同一把（`CryptoKeyCanary` 对不上不启动）。
- **密钥只走环境变量，不提交真 key**（`NoCommittedSecretsTest`）；生产配置里 `CHANGE_ME_` 没填就不启动（`StartupSecretGuard`）；生产模板要覆盖 `application.yml` 的每个键（`ProdConfigParityTest`）。
- **网页抓取的 SSRF 校验放在真正发请求的那一层**，`app.ai.web-fetch.block-private-network=true` 保持。
- **模型 API 地址允许本机、内网和内部域名**（用户明确要求），只校验 HTTP(S) URL 和主机；别把限制加回来。
- 不要擅自启动桌面应用去碰用户的真实数据；验证用的数据在 `zhiqu_verify` 库。验证真应用时先 `defaults write com.zhiqu.quadrant server http://127.0.0.1:18080` 指到本机，别让它打开线上网站。
- **检出不要挪回 `~/Desktop` / `~/Documents`**：iCloud 会往 `src/` 里丢 `X 2.java` 这类冲突副本，`SourceTreeCleanlinessTest` 会让构建失败。

## 容易再踩的坑

- **Spring 不认识的配置键不报错**。写一个属性之前先确认它存在：定时任务开关是 `app.scheduling.enabled`，`spring.task.scheduling.enabled` 是假的（曾经写在 27 个测试里）。
- **项目配置先信任**：`zhiqu` 读项目 `.zhiqu/settings.json` / `mcp.json` / `skills/` / `system.md` 之前先看 `~/.zhiqu/trusted.json`（`zhiqu trust`）；没信任过的项目只认用户级配置，`exec` / `-p` 不问。桌面本机代码助手不查这个，根目录只认用户在系统文件框里亲手选的。
- **直连模型**：`zhiqu model set --url … --name …` 把请求从网关改成直连，地址原样用（内网 `http://` 也行）、只认用户级配置；配了就不登录，存档和远程工具跳过。
- **内置 skill**：`zhiqu-cli/skills/` 随 npm 包发，优先级 项目 > 用户 > 内置；工具名、目录名、描述 ≤ 120 字、常驻段 ≤ 2500 字由 `builtin-skills.test.js` 钉着，写错不报错、只会让模型做错事。
- **模型不能写、不能删 `.zhiqu/` 和 `.git/`**：按软链解开后的真实位置判、大小写不敏感（`.zhiqu` 不存在时 macOS 上建出来的 `.ZHIQU/mcp.json` 也算）。判定在命令行这一侧，不进与服务器共用的 `WorkspaceGuard`。
- **有 `@Version` 的表不要「读整行 → 改 → `updateById`」**：别人动过就写进 0 行、接口照样回成功；`updateById` 还会跳过 null。只改自己那几列并检查行数。
- 请求线程里写一行「进行中」、做完再改终态：要么挂心跳（`StreamLiveness`），要么有租约。只看「是不是这个进程启动之前建的」不行（几个后端共用一个库）。`SecurityContext` 不会传到异步线程：工具执行器显式传 `userId`。
- 流式请求里的「启动就炸」其实炸在每一次请求里：装配窗口（`beginRun` 之后、各相位之前）要自己 try（记日志、`errorRun`、`failAssistantMessage`）。
- Wiki 写页要带客户端 `version`（乐观锁）：不带给「缺少知识页版本」，旧值给「已被其他窗口修改」。用户保存的正文原样存，`MarkdownCanonicalizer.clean()` 只给 AI 写的和哈希。
- 模块顶层只许有声明；`PAGE_MODULES` 拼错或模块少导出，页面一片空白，打开那一页才炸。
- 命令行：不用全局 `fetch`，也不用 `import 'node:http'`（会把 tls 拉进来，每次多等一两秒）；子进程不继承环境变量；超时杀整个进程组。
- 测试进程：`kill(pid, 0)` 对僵尸进程也说「在」；漏掉的孙子进程会攥着管道，让读取一直等下去。

## 文档与每一轮

- 每轮开工时把计划存进 `docs/rounds/round-NN.md`，收口时补结果，随那一轮一起提交；再在 `docs/rounds/README.md` 和 `CLAUDE.md` 末尾各加一行。`ClaudeMdTest` 钉着：`CLAUDE.md` ≤ 200 行（现在正好 200，加一行要删一行）、里面写到的路径和判据都存在、每一轮两份都有行、`CLAUDE.md` 写的缓存令牌就是现在用的那个。
- 进行中的计划都在 `docs/*-plan.md`（产品、harness、Codex 同级、界面、番茄钟、记忆、应用续接、中途补充、长活省钱、testagent 对照等），别只按这份清单。标「要你定」的先问用户；装 Codex、花钱的对比、真模型评测，先问用户。领域决定在 `docs/adr/`（按编号，被取代的在文首写明）。
- 各主题的细节：`docs/notes/backend.md`、`frontend.md`、`ai-assistant.md`、`wiki-and-shared-plans.md`、`code-workspace.md`、`cli.md`、`desktop.md`、`testing.md`、`configuration.md`、`dev-environment.md`。
- issue 在 GitHub `3435986347-spec/zhiqu-StudySystem`，用 `gh` 操作；分诊标签和领域文档约定见 `docs/agents/`。
- 改规矩时先改 `CLAUDE.md`（受 200 行限制，细节挪进 `docs/notes/`），再同步这份文件里对应的那一句；别让两份各说一套（`zhiqu` 只读这份，Claude Code 读那份）。
