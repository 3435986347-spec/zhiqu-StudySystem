# 第三百零七轮：OpenCode（Go）Provider —— 供应商下拉多一项，填 API Key 获取模型，请求带 x-opencode-session

用户 2026-12-24：连通性测试报 OpenCode 的 402「This model is from OpenCode API, which is billed from your balance,
not your Go subscription...」；随后说「能不能增加供应商切换里面增加一个 opencode」，
「那个 opencode 供应商是对应套餐的，可以直接填一个 apikey，然后获取模型或者自己添加模型，还有思考档位，上下文等等等等」。

开工时本地 master 停在 9eeee65e（第二百七十三轮），`origin/master` 已到 c39fc2b9（第三百零六轮 + 其后的商业化 / 平台改动）。
用户说「先更新一下本地，拉到最新的」：快进到 `origin/master` 后，把这一轮的改动重放到新结构上
（`AiModelMetadataSupport` 拆分、settings 的快捷预设块、`callAiApiStream` 在 `callAiApiDetailed` 的新调用点等）。

## 做什么

1. **Provider 下拉多一项 `OPENCODE`（显示「OpenCode」）**，快捷预设里也有一项 OpenCode。
   `normalizeProviderType` 认它（以前不认识，会兜底成 `OPENAI_COMPATIBLE`）。它走 OpenAI Chat Completions 的形状：
   `supportsOpenAiToolCalling`、`OpenAiChatCompatibleAdapter`、`HarnessModelGateway` 三处分支都收它，
   `MultimodalPayloadAdapter.supportsNativeVision` 也认它。
   默认地址 `https://opencode.ai/inference/go/openai/v1/chat/completions`（Go 套餐），模型名兜底 `deepseek-v4.1-flash`；
   表单里选了 OpenCode 且地址还空着会填上这个地址。`AiModelMetadataSupport.inferProviderType` 见到 `opencode.ai` 也认成 OPENCODE。
2. **`OpenCodeRelay.applyHeaders`**：OpenCode 的请求补 `x-opencode-session`、`x-opencode-client: zhiqu`、
   `User-Agent: zhiqu-ai/1.0`。覆盖所有发 OpenAI 兼容请求的地方：`callStudyPlanToolCall`、`callOpenAiCompatibleApi`、
   `callAiApiWithVision`、`callOpenAiToolTurn`、`OpenAiChatCompatibleAdapter`（`AiStreamAdapterSupport.jsonHeaders`）、
   `HarnessModelGateway.streamOpenAi`。
   session id：网页最后回答 = `zhiqu-chat-<conversationId>`；命令行 / 桌面宿主 = `zhiqu-<userId>-<body.sessionId>`
   （`agent.js` 把 `ctx.session.id` 一起发）；没有的（探测、标题等）用 `zhiqu-<uuid>`。
   不带这个头 OpenCode 会回 HTTP 400 MissingSessionID。
3. **「获取模型」**：`POST /api/ai/models/opencode/discover {apiKey}` → `OpenCodeCatalog` →
   `GET https://opencode.ai/inference/go/v1/models`（有 key 就 `Authorization: Bearer`）。只留 type=chat；
   每项带 id、name、description、contextWindow、maxOutput、vision、reasoning、reasoningEfforts、tools。
   表单里点「获取模型」出下拉，选一个填：模型名称、显示名称（空时）、上下文窗口、capabilities（TEXT / VISION / REASONING）；
   提示行显示「上下文 1000000 · 思考档位 low / high / max · 可看图」。手动填模型名和上下文窗口仍可用
   （新增隐藏的 capabilities 框，编辑旧模型时保留它原来的值）。地址还认文档里的几种写法并补全
   （站点根 / inference / go / openai/v1 / 少了 /openai/v1 的 chat/completions）。
4. 不加表、不迁移：都用已有的 capabilities / contextWindowTokens。
5. 缓存令牌 `20261223-r310` → `20261223-r311`。
6. `zhiqu-cli/package.json` 1.4.7 → 1.4.8（CLI 请求体多了 sessionId，需要发版）。收口时 npm 上已有 1.4.8，
   下回来的 `src/agent.js` 与本地逐字节一致。

## 结果

- **判据先红后绿**（在同步前的旧 master 上做的，重放后同一条判据仍绿）：
  - 新增 `OpenCodeProviderTest` 5 条：OPENCODE 归一化后不丢 + 工具调用仍可用；文档里的几种地址写法都补成
    `…/inference/go/openai/v1/chat/completions`；流式请求带 `x-opencode-session: zhiqu-chat-7`（没有对话 id 时自己生成、
    别的 Provider 不带）和自家 UA；非流工具轮也带这个头；OpenCode 目录只取 chat 模型，带上下文 1000000、思考档位
    low / high / max、可看图、支持工具，Key 用 Bearer。
    扰动两处都红：去掉 `AiStreamAdapterSupport.jsonHeaders` 里 `OpenCodeRelay.applyHeaders(...)` 那一行 →
    `streamHeaders` 红在 `expected: <zhiqu-chat-7> but was: <null>`；去掉 `supportsOpenAiToolCalling` 里 OpenCode 那半 →
    `providerRecognized` 红在 `expected: <true> but was: <false>`。恢复后 5/5 绿。
  - `AiModelPrivateUrlTest` +1：OpenCode 不填地址 / 模型名时兜底 Go 地址和 `deepseek-v4.1-flash`，`toolCalling` 为 true。
  - `HarnessModelGatewayTest` +1：OpenCode 走 OpenAI 分支，`x-opencode-session` = `zhiqu-<userId>-<body.sessionId>`；
    没有 sessionId 也生成一个（`zhiqu-…`）。
  - `SettingsLookTest` +1：Provider 下拉有 `['OPENCODE', 'OpenCode']`、有「获取模型」按钮和接口、带思考档位 / capabilities。
    `settings-check.js` 加一条 `MODEL_PROVIDERS` 的检查（`SettingsDialogTest` 跑）：ALL-GREEN。
  - `zhiqu-cli/test/agent.test.js` +1：模型请求的 body 带 `ctx.session.id`。扰动去掉 `agent.js` 里 `sessionId` 那一行 →
    这一条红；恢复后 22/22 绿；同步后 CLI agent 24/24 绿。
- **同步后定向**：`OpenCodeProviderTest` 5、`AiModelPrivateUrlTest` 3、`HarnessModelGatewayTest` 27、`SettingsLookTest` 8、
  `StaticAssetCacheTokenTest` 2、`ClaudeMdTest` 5、`CommercialUiRedesignTest` 3、`SettingsDialogTest` 7 → 60 项全绿。
- **全量**：`mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true` → **1688 项、5 失败、283 跳过**。
  5 条都不是这一轮引起的：`ChatSidebarLayoutTest` + `FolderDeviceSidebarBrowserTest`（新 master 的 `pages/ai/*.js`
  相对动态 import 在 Node / WK 检查台的报错）、`DesktopLocalAgentTest`（新 master 的 native-ui 检查同样的动态 import）、
  `HarnessCliNodeSuiteTest`（CLI node 1208 项里 1130 过 5 失败 73 跳过：SIGTERM、真 Chrome、找浏览器、macOS 沙箱探测、
  「每种工具按顺序记一步」）—— 在干净的 `origin/master` worktree 上跑同样这些也是同样的 4 类失败（基线见下）；
  第 5 条 `DesktopPackageSkillsTest` 是本机旧 `build/desktop-native/知趣象限.app` 没有 skills（干净 worktree 上它会跳过）。
  基线：`git worktree add --detach /tmp/zhiqu-baseline-307 origin/master` 后只跑这 5 个类 → 6 项 4 失败 1 跳过（同样 4 条）。
- **没拿真 OpenCode Go key 做真请求**：没有可用的 Go key。目录接口（无 key）实拉过：200，42 个模型、34 个 chat，
  `deepseek-v4.1-flash` 的 context=1000000 / efforts=low,high,max / vision=true；之前实测过无 session 头 400 MissingSessionID。
  真机要用用户自己的 key 点「获取模型」「测试连通」。
- 部署与桌面端打包、上传见下（当时先做完后端部署，再补桌面应用）。

## 部署（2026-12-24）

- `ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" ENABLE_PINGLET=0 bash deploy/ubuntu/deploy-from-dev.sh` 成功（npm 检查 zhiqu@1.4.8 通过；
  mvn clean package → rsync 80MB JAR → 替换并重启）。`zhiqu-backend` / `zhiqu-rag` / `caddy` 都是 active。
- 线上核对：`/api/harness/meta` 200、`cliLatest` 1.4.8；首页 200；`ai-assistant.html` 的令牌是 `20261223-r311`，
  `service-worker.js` 是 `zhiqu-shell-v20261223-r311`，`assets/settings.js` 里有 `OPENCODE`；
  服务器 `/app/zhiqu-backend.jar` 的 sha256 和本地 `target/zhiqu-backend-0.0.1-SNAPSHOT.jar` 一致（`4f77e220…`）；
  服务器 `/deploy/zhiqu-cli/package.json` 是 1.4.8。服务 16:22:15 起来（18.4 秒）。
- 没发 npm（1.4.8 已在 npm 上，内容与本地一致）；网页刷新即用。

## 桌面应用 2.1.0（打包、上传、覆盖本机旧版；2026-12-24）

- **打包**：`bash deploy/desktop/package-macos-native.sh 2.1.0` → `build/desktop-native/知趣象限-2.1.0.dmg`
  （42,760,284 字节，SHA-256 `7a0b634ec5973bf2da8bb4bacffcf9be721baade60897febf888194b3bd1d037`）。
  2.1.0 是当前 macOS / Windows 打包脚本统一的默认版本号（`08e31fba` 设的）；ad-hoc 签名（本机无 Developer ID 证书）。
  包里核过：`Info.plist` 2.1.0；`Contents/Resources/zhiqu-cli/src/agent.js` 有 `sessionId: ctx.session && ctx.session.id`；
  12 个内置 skill；包里的 Node 22.23.2；`codesign --verify --deep --strict` 通过；DMG 挂载后看的是同一份（版本、sessionId、skills 都对），看完卸载。没启动应用。
- **上传服务器**：`scp` 到 `~/incoming/.知趣象限-2.1.0.dmg.part`（点开头的临时名）→ 核 sha256 → `sudo chown zhiqu:zhiqu` + `chmod 644`
  → `sudo mv` 进 `/home/ubuntu/zhiqu-StudySystem/data/downloads/知趣象限-2.1.0.dmg`（原子改名，避免半个包被当最新）。
  服务器上 sha256 一致；`/api/desktop/downloads` 的 macOS 项变成 `version=2.1.0`、`size=42760284`、`sha256=7a0b634e…`
  （Windows 项仍是 1.7.1，没动）；又走公网 `/api/desktop/downloads/macos` 整个下载回来重算哈希，`7a0b634e…` 一致。
- **覆盖本机旧版**：`/Applications/知趣象限.app` 从 1.9.5 换成 2.1.0（替换前确认没有进程在跑，旧包先挪到 `/tmp` 备份、
  `ditto` 新包进去、验过 `codesign --verify --deep --strict`、版本、`sessionId`、`skills`、`diff -rq` 与 build 产物一致后删备份）。
  没有启动新应用。
- 提交并推送 `origin/master`（`docs/rounds/round-307.md` 补这一节）。
