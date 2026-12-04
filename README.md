# 知趣·象限 · AI 办公助手

**以四象限为骨架的个人 AI 办公助手。** 跟 AI 说一句，它把零散的想法、资料和截止事项拆成任务、排出计划、写进知识 Wiki；用「重要 / 紧急」决定先后，用番茄钟、例行计划和提醒把事做完。

[网页版](https://zhiqustudy.com) · [桌面应用](#桌面应用) · [命令行 zhiqu](#命令行-zhiqu) · [English](README.en.md)

<p align="center">
  <img src="zhiqu-backend/src/main/resources/static/assets/shots/ai-assistant-light.webp" alt="AI 助手：按四象限整理今天的工作" width="880">
</p>

## 它是什么

知趣·象限把「AI 对话」和「任务管理」放在同一份数据上：

- 在 **AI 助手**里说一句「帮我把这周的事排一下」，它会拆任务、排先后、给出计划；
- 计划不会直接写进日历，而是变成一张**草稿**，你确认（可逐条改标题和时间）后才落地；
- 落地后就是普通的任务和例行计划，出现在**看板**、**任务**、**提醒**和**番茄钟**里；
- 过程中产生的资料、决定和偏好，沉淀进**知识 Wiki**，成为下一次对话的依据。

一个 Spring Boot 单体，三个入口：网页、桌面应用、命令行。前端是原生 HTML / CSS / ES 模块，**没有构建步骤**；桌面应用是原生外壳；命令行 `zhiqu` 的循环和工具跑在你自己电脑上。

> 2026 年 10 月之前它是给大学生的学习系统。仓库名和少量内部命名（`StudyTask`、`study_record`、`create_study_plan`）沿用至今，不影响现在的定位。

## 三个入口

| 入口 | 形态 | 和另外两个的关系 |
|---|---|---|
| **网页** | [zhiqustudy.com](https://zhiqustudy.com)，也可以自己部署 | 日常使用都在浏览器里；可安装为 PWA |
| **桌面** | macOS：Swift + WKWebView；Windows：C# + WebView2，单文件 exe | 打开的是同一个网站，同一账号、同一份数据；多出系统通知、迷你番茄钟、本机代码助手和自动更新 |
| **命令行** | `npm install -g zhiqu` | coding agent；循环和工具在本机，模型、登录和数据在服务器；也能直连自己的模型 |

## 功能

### 计划与执行

| 模块 | 说明 |
|---|---|
| 四象限任务 | 重要 / 紧急两个维度、截止时间、优先级、状态；乐观锁防并发覆盖 |
| 看板 | 今日待办、本周日历、临近截止、四象限摘要、番茄钟 |
| 例行计划 | 每天背单词、每周复盘这类重复事项，不展开成大量任务 |
| 提醒 | 早间汇总 + 到点提醒；页面内提示、系统通知，以及 PushPlus / 企业微信机器人 / QQ 机器人 |
| 番茄钟 | 全站共用一个钟，侧栏显示「专注中」；桌面版可缩成桌面上的悬浮胶囊 |
| 专注统计 | 按天 / 周 / 月看专注时长与完成情况 |

### AI 助手

| 能力 | 说明 |
|---|---|
| 对话 | SSE 流式输出；Markdown、表格、公式（本地 KaTeX）；图片与文件；思考档位可调 |
| 模型 | 系统模型 + 个人模型；OpenAI 兼容、Anthropic、Gemini、Ollama、vLLM；带连通性和能力测试 |
| 资料工作区 | 每个会话一个 Notebook；PDF、Excel、文本切块，图片存档；可选语义检索 |
| 计划与草稿 | 拆任务、排计划、写 Wiki、记长期记忆 —— 一律先生成草稿，确认后落地 |
| 执行轨迹 | 顺序 Agent / TaskGraph、Claim / Evidence、Verifier；能看到它查了什么、依据是什么 |
| 联网 | 网页搜索与抓取，带 SSRF 防护，可关闭 |
| 长期记忆 | 逐条提议、确认后写入；可增、可改、可作废 |
| 代码模式 | 桌面版在本机读写工作区、跑命令；自部署时网页也可用；写文件仍是草稿，确认后落盘 |

### 知识 Wiki

Obsidian 风格的个人知识空间：资料（Raw Source）、待合入变更（Patch Set）、正式页面（Wiki Pages）和索引 / 日志分层；双链、图谱、健康检查；正文所见即所得编辑，支持表格、公式、附件、网址与 JSON 预览；ZIP 导入导出、整站 Markdown 导出；乐观锁与只读模式。

### 其它

参考计划（提交 → 审核 → 按开始日期套用）、成就（收在头像菜单里）、监管后台（流量、账号、反馈、运行异常、计划审核）、运行异常上报、账号与安全设置。

网站可自托管 [Pinglet](https://github.com/endgegnerbert-tech/pinglet) 统计匿名浏览量与独立浏览器数；不发送聊天、任务、Wiki、账号或网址内容，桌面应用与命令行不参与。浏览器开启 DNT / GPC 时不采集，也可在本站控制台执行 `localStorage.setItem('zq.analytics.disabled', '1')` 后刷新关闭。部署、查看统计与口径见 [Ubuntu 部署说明](deploy/ubuntu/README.md)。

## 架构

```text
浏览器 / PWA ─┐
桌面应用 ─────┼── HTTPS / SSE ──▶ Spring Boot 单体 ──┬──▶ MySQL 8（权威数据）
命令行 zhiqu ─┘                                      ├──▶ Redis（限流、锁、幂等）
                                                     ├──▶ 可选 RAG sidecar（Python / Chroma，127.0.0.1:8001）
                                                     └──▶ 模型供应商（OpenAI 兼容 / Anthropic / 本地）
```

- **单体优先**：API、静态前端、定时任务和后台都打在一个 JAR 里，没有前端构建，也没有单独的前端服务。
- **草稿优先**：AI 产生的计划、任务、Wiki 改动、记忆和代码改动都先落成草稿，只有用户确认才写库。
- **可降级**：RAG sidecar 不在时自动退回关键词检索；Redis 不在时限流和锁退回进程内实现。
- **本机能力**：代码工作区默认关闭；打开后也只在本机回环地址上生效，命令跑在系统沙箱里。

## 技术栈

| 层 | 用了什么 |
|---|---|
| 后端 | Java 17、Spring Boot 3.3.5、Spring Security、MyBatis-Plus、MySQL 8、Redis、Flyway、Maven |
| 前端 | 原生 HTML / CSS / ES 模块，无构建步骤；设计令牌驱动的浅 / 深主题；本地 KaTeX；PWA |
| 命令行 | Node.js ≥ 18.17，零运行时依赖；`node --test` |
| 语义检索（可选） | Python 3.11、FastAPI、Uvicorn、`BAAI/bge-small-zh-v1.5`、Chroma |
| 桌面 | macOS：Swift + WKWebView；Windows：C# + WinForms + WebView2（.NET Framework 4.8） |
| 部署 | Ubuntu + systemd + Caddy；Windows Server 部署脚本保留 |

## 本地运行

需要 JDK 17、Maven 3.8+、MySQL 8；Redis 建议装（没有也能跑，限流和锁会退回进程内）。

1. 建库：

```sql
CREATE DATABASE zhiqu_db DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_general_ci;
```

2. 改配置：`zhiqu-backend/src/main/resources/application.yml`，至少确认 `spring.datasource.*` 和 `spring.data.redis.*`。

3. 启动：

```bash
cd zhiqu-backend
mvn clean package -DskipTests
java -jar target/zhiqu-backend-0.0.1-SNAPSHOT.jar
```

打开 `http://localhost:8080`。

几个常踩的点：

- 库结构由 **Flyway** 在启动时自动迁移，不要手动执行旧的 `schema.sql` / `data.sql`。
- `mvn` 可能跑在和 `java` 不同的 JDK 上。先看 `mvn -version`；Lombok 在 JDK 23+ 上会被跳过，表现为一堆「找不到符号」。构建建议锁在 17：`export JAVA_HOME=$(/usr/libexec/java_home -v 17)`。
- 停本地实例按端口，不按进程名（`pkill -f java` 会带走 IDE）：`kill $(lsof -nP -iTCP:8080 -sTCP:LISTEN -t)`。
- 没有 HTTPS 时本地登录不进，可临时把 `app.cookie.secure` 设为 `false`。

## 命令行 zhiqu

```bash
npm install -g zhiqu      # Node.js 18.17+
cd 你的项目
zhiqu                     # 开一段会话；-p "只问一句" 只跑一次
```

第一次用：在网页注册并配好模型，然后 `zhiqu login`（浏览器里确认，命令行不接触密码）。

**和网页是同一个账号、同一份数据**：会话在网页「AI 助手」里是一个 Notebook；生成的任务、计划、Wiki 改动都是草稿，在网页里确认后才生效。

- **三档权限**：`plan` 只读出计划；`ask` 每次写文件先给 diff、每条命令先问；`auto` 不问但照样显示每一步。
- **系统沙箱**：macOS Seatbelt / Linux bubblewrap，命令只能写工作区，读不到家目录；联网默认开，可关。
- **子 agent**：并行分头查，explorer 只读、worker 同主 agent 一档。
- **内置 skill**：debug、test-first、refactor、commit、code-audit、security-review、perf、codebase-tour。
- **`zhiqu review` / `/review`**：只读审一次改动，按 P0–P3 出结论；**`zhiqu exec`** 给 CI 用，stdout 只有结论。
- **直连自己的模型**：`zhiqu model set --url … --name … --key …`，支持 OpenAI 兼容和 Anthropic，内网 `http://` 也行；配了就不连服务器、也不用登录。
- **MCP**：`zhiqu mcp` 把任务和知识 Wiki 接给 Claude Code、Cursor 等客户端。

完整命令、选项和文件位置见 [`zhiqu-cli/README.md`](zhiqu-cli/README.md)。

## 桌面应用

| 平台 | 形态 | 打包 |
|---|---|---|
| macOS | Swift + WKWebView 原生窗口，包里带 Node（本机代码助手） | `bash deploy/desktop/package-macos-native.sh` |
| Windows | C# + WinForms + WebView2，单文件 exe（约 37 MB） | `.\deploy\desktop\package-windows-native.ps1`（要 .NET SDK 8） |

桌面应用打开的就是线上网站，**外壳改了要重新打包才到用户手里**，网页改了不用。安装包由网页里的「下载桌面版」提供，不放进 git 和 JAR。细节见 [`deploy/desktop/README.md`](deploy/desktop/README.md)。

## 可选：语义检索（RAG）

`rag-service/` 是一个只监听 `127.0.0.1:8001` 的 Python sidecar，负责 Notebook 资料的分块、Embedding、Chroma 索引和候选召回。MySQL 和私有上传目录仍是权威数据源，Chroma 不保存权威正文。

后端默认开启（`app.rag.enabled=true`）；sidecar 没起来时自动降级为关键词检索，其他功能不受影响。启动步骤见 [`rag-service/README.md`](rag-service/README.md)。

## 部署

线上用的是 **Ubuntu + systemd + Caddy**：

```text
用户 ── HTTPS ──▶ Caddy ──▶ 127.0.0.1:8080（Spring Boot JAR）──▶ MySQL / Redis
```

```bash
ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/deploy-from-dev.sh
```

步骤、目录、备份和证书见 [`deploy/ubuntu/README.md`](deploy/ubuntu/README.md)。Windows Server 的旧部署（WinSW + Caddy）仍在 [`deploy/windows/`](deploy/windows/README.md)。

生产环境至少要改：数据库口令、`jwt.secret`、`app.crypto.master-key`、`app.upload-dir`、`app.cookie.secure`。密钥走环境变量，不要提交真 key。

**端口**：公网只开 80 / 443（远程桌面只给自己的 IP）。MySQL 3306、Redis 6379、后端 8080、RAG 8001 都不应暴露公网。

## 项目结构

```text
zhiqu-StudySystem/
├─ zhiqu-backend/                  # Spring Boot 单体：API、静态前端、定时任务
│  ├─ src/main/java/com/zhiqu/     # controller → service → mapper；security / config / rag / scheduler
│  ├─ src/main/resources/
│  │  ├─ application.yml
│  │  ├─ db/migration/             # Flyway，V1 起按序、只做加法
│  │  └─ static/                   # 前端（无构建步骤）
│  │     ├─ *.html
│  │     ├─ assets/
│  │     │  ├─ zhiqu-api.js        # 共用层：请求、登录、弹窗、Markdown、番茄钟…
│  │     │  ├─ zhiqu-ui.js/.css    # 导航、设计令牌、主题
│  │     │  └─ pages/              # 每页一个 ES 模块
│  │     └─ service-worker.js      # PWA 缓存
│  └─ src/test/                    # JUnit + node 行为判据
├─ zhiqu-cli/                      # npm 包 zhiqu：命令行 coding agent
│  ├─ bin/  src/  skills/  test/
│  └─ README.md
├─ rag-service/                    # 可选 Python 语义检索 sidecar
├─ deploy/                         # ubuntu / windows / desktop
├─ docs/                           # notes / rounds / adr / 各阶段计划
├─ conformance/                    # Java 与 JS 共用的规则用例
├─ tools/                          # 评测与尺子
├─ AGENTS.md  CLAUDE.md  ZHIQU.md
└─ README.md  README.en.md
```

> 根目录的 `zhiqu-ui/` 是 2026-09 的旧副本，不参与构建。`zhiqu-backend/target/classes/zhiqu-cli/` 是打包时塞进 JAR 的命令行源码副本，改 `zhiqu-cli/` 后要重新打包才会更新。

## 测试

```bash
cd zhiqu-backend
mvn -o test                          # 全量
mvn -o test -Dtest=WikiToolGuardTest # 单个类；多个用逗号，不是 +
mvn -o clean test                    # 改了 public 签名之后必须 clean

cd ../zhiqu-cli
npm test                             # node --test
```

- 集成测试需要 Docker（Testcontainers）。**没有 Docker 时会静默跳过**，`Tests run: N, Skipped: N` 不算通过；显式跳过写 `-Dzhiqu.skipDockerTests=true`。
- 前端行为判据跑在 node 上，直接加载发布的那份实现，不在 Java 里重写。
- 新判据要**先见过它红**：扰动源码、确认断言真的说话；只看绿色分不清「通过」和「什么都没扫到」。
- 限流默认开（登录 12 次 / 分、AI 接口 40、其它 180），脚本化端到端测试注册很多用户会撞 429。

## 安全设计

- **AI 写的东西一律先成草稿**：计划、任务、例行计划、长期记忆、Wiki 改动、代码改动，只有用户确认才落地。唯一例外是代码工作区 `auto` 档的 `shell` 直接落盘，`edit_file` / `write_file` 仍是草稿。
- **代码工作区默认关闭**，这个默认值本身就是安全边界；档位 `OFF / READ / WRITE / EXEC`，生效还要求根目录存在且 `server.address` 是回环地址。工作区接口只认本机请求，挡 DNS 重绑定和反向代理；生产 profile 一律拒绝。
- **数据隔离**：所有资源按登录用户校验归属，防越权读写；管理员接口每个方法第一句都是 `requireAdmin()`。
- **密钥加密**：模型 API Key 字段级加密存储；`app.crypto.master-key` 一换，已有密文就解不开，多个后端连同一个库必须用同一把。
- **传输与写入**：JWT / Cookie 鉴权；写接口认 `Idempotency-Key`；有 `@Version` 的表只改自己那几列并检查行数；网页抓取的 SSRF 校验在真正发请求的那一层。
- **限流与并发**：Redis 限流、幂等、乐观锁、事务、提醒抢占、死锁重试；Redis 不在时退回进程内。
- **不提交密钥**：只走环境变量；生产配置里 `CHANGE_ME_` 没填就不启动。

## 文档地图

| 文件 | 内容 |
|---|---|
| [`CLAUDE.md`](CLAUDE.md) | 完整、权威的工程规矩：怎么跑、怎么测、不能碰的地方 |
| [`ZHIQU.md`](ZHIQU.md) | 给 `zhiqu` 命令行 agent 的入口说明 |
| [`AGENTS.md`](AGENTS.md) | 常用命令和最容易浪费时间的坑 |
| [`docs/notes/`](docs/notes/) | 后端、前端、AI 助手、Wiki、代码工作区、CLI、桌面、测试、配置 |
| [`docs/rounds/`](docs/rounds/) | 每一轮的计划与结果 |
| [`docs/adr/`](docs/adr/) | 架构决策记录 |
| [`docs/`](docs/) | 产品方案、harness 计划、界面计划等 |

## 状态

个人项目，按轮次持续开发。仓库暂未附开源许可证；如需复用代码，请先联系作者。
