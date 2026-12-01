# harness 升级计划：审计、差距和排序（2026-11-27）

用户 2026-11-27：要把 zhiqu 做成最强、最全面的命令行 coding agent harness，API 花多少不限；这一步只做审计和计划，不改代码。

- 审计基线：`78b460f`（代码），`4f2baee`（只加了 `docs/rounds/round-194.md`）。全量测试 798 条，775 过、1 失败、22 跳。失败的是 `page-report.test.js`「真 Chrome」那一条，原因在环境：这台 Mac 的 Chrome 走 SwiftShader 软件渲染，探针没回传，截图全黑。
- 审计范围：主循环、工具定义、编辑容错、错误恢复与重试、畸形工具调用、上下文与压缩、权限与沙箱、子 agent、提示词、headless / exec、评测设施。
- 对照对象：Claude Code、Codex CLI、Gemini CLI、Aider、OpenHands、SWE-agent。对照的只是这些工具公开的行为（官方文档、开源代码），没有在这台机器上实跑它们。
- 行号的来源：标「✔」的是写这份计划时我亲自打开源码核对过的。其余来自只读审计时读到的代码位置，开工那一轮要先再看一眼。

## 一句话

工具和功能面已经很全：shell 加系统沙箱、正则搜索、glob、多文件 apply_patch、后台任务、exec、review、子 agent、思考档位、并行读、收尾跑测试，都已经做过（`docs/codex-parity-plan.md`、`docs/harness-next-plan.md`）。现在丢分丢在三类「底层不牢」：

1. 关键信息被截掉：shell 输出只留开头；Anthropic 直连的 `max_tokens` 截断认不出来；中文会话的摘要分块会超过窗口。
2. 出错就整轮失败：重试的错误种类太窄，次数也太少；上下文超长时不会先压缩再重试；exec 在轮数用完时仍以退出码 0 退出。
3. 量不出谁的功劳：评测没有配对比较的脚本，hard50 已经接近满分，SWE 十题的波动比要量的改进还大。

所以**第一件事是把尺子补齐**，然后按「收益 ÷ 风险」修底层。另有一类安全问题不影响通过率，但应该尽早处理：克隆下来的仓库能通过项目配置改档位、改服务器地址，还能自动拉起 MCP 进程。

## 不重提的（已做过，或用户已否决）

| 内容 | 出处 |
|---|---|
| 读 AGENTS.md | 用户 2026-09-24 定不读（`src/instructions.js:3` ✔） |
| 签名大纲、repo map（tree-sitter / 正则） | `harness-next-plan.md`「明确不做」 |
| 再加「交活前请核对」这类提示句 | 第九十一轮量过：通过率不变，输入多 55%–200% |
| 子 agent 加深、接到网页 | 长任务上没有加分（3/6 对 3/6），用量约两倍 |
| 引入 npm 依赖（Playwright 等） | 零依赖是硬约束 |
| 合并 write_file 和 edit_file | 「明确不做」 |
| 默认 maxRounds 不设上限 | 用户 2026-11-12 定的（`config.js` ✔） |

下面有几项会碰到这些边界的旁边，都已标出，没有一项是在推翻上面的决定。

## 先建尺子：怎样证明一项改进有效

现有评测设施（读代码得到的事实）：

- **hard50**：50 题，直连 deepseek-flash，温度 0，思考关（`tools/benchmarks/ruler/ruler.mjs:66-75` ✔）。2026-11-17 的成绩是 pass@1 137/150（91%），3 遍全过的 42/50，花费 ¥23。
  - 3 遍全失败：`log-compaction`、`piece-table-editor`。
  - 不稳的：`semver-range`、`stream-median`、`dep-resolver`、`glob-match`、`unified-diff`、`metrics-exposition`。
  - `stream-median`、`dep-resolver`、`piece-table-editor` 都有一遍撞上 120 轮上限。
- **ruler**：18 题，可以用 `--window` 把窗口改小，逼出压缩。
- **SWE-bench Verified**：固定 10 题加 4 道不稳题，官方评分，走网关。成绩依次是 6/10、6/10、4/10，第九十八轮 4 道不稳题 ×3 是 5/12。
- **HumanEval**：v2 冻结分 95.12%，v3 还没重跑。
- **A/B**：`--cli <dir>` 会从指定目录 import `src/`（`ruler.mjs:55-57` ✔），用两个 git worktree 就能对照。
- **确定性测试**：`test/helpers.js` 的 `fakeApi` / `fakeServer` 能回放脚本化的模型回复，包括坏 JSON（`rawArgs`）和 `finishReason: 'length'`。

现在还缺的：

- 每行结果没记 CLI 提交号、工作区是否有改动、`setup.json` 的哈希。
- 没有配对比较的统计脚本（grep `bootstrap|mcnemar|paired` 无结果）。
- 看不到 harness 自己的指标：畸形参数率、编辑失败率、重复调用提醒和停止次数、压缩失败次数。这些现在只以中文提醒文字的形式写进工具结果。
- hard50 有 42 题永远过，只有 8 题会动，改动 1–2 题就落在噪声里。

**评测分四层，每一项改进至少用其中一层证明：**

| 层 | 用途 | 成本 | 判据 |
|---|---|---|---|
| L0 确定性 | 每项先红后绿；新建一份 `test/robustness/` 套件，用 fakeApi 演坏轨迹 | ¥0，几秒 | 测试过 / 不过 |
| L1 hard50 判别子集 | 8 道会动的题，加 piece-table / dep-resolver 这类长活，再加 ≥6 道新写的更难的题，组成约 15 题；A/B 两臂各 5 遍，时间上交错跑 | 约 ¥40–80 一次对照（按 2026-11-17 每题花费推算） | 配对 pass@1 差值，带 95% bootstrap 置信区间；次要指标是轮数、token、花费、守卫事件次数 |
| L2 SWE 不稳题 | 4 道不稳题加 10 题 pilot，每题 3 遍，官方评分 | 约 ¥7–50 一臂（第九十八轮的记录） | resolved 数；对 Python 相关的项（M1、M3）是主判据 |
| L3 长上下文 | ruler 的 `long-shop` 等题，`--window 32000`，中文题面 | 约 ¥10 | 「连续压缩 3 次停下」的次数、摘要失败次数、通过率 |

另外留出约 1/3 的新题不拿来调 harness，避免对着同一批题调参。

## 排序总表

收益 ÷ 风险从高到低。工作量：S 约一轮，M 两三轮，L 更多。

| 档 | 编号 | 一句话 | 工作量 | 主要验证 |
|---|---|---|---|---|
| 高 | E0 | 评测 A/B 基础设施：提交号指纹、配对统计、守卫事件、判别子集 | M | 自身用 L0 测；拿同一个 CLI 跑 A/A，置信区间必须包含 0 |
| 高 | H1 | shell 和工具输出改成「头 + 尾」截断 | S | L0，加 L1 的轮数 |
| 高 | H2 | Anthropic 直连的 `max_tokens` 映射成 `length` | S | L0 |
| 高 | H3 | 重试：补上 500 / 529 / overloaded / 流内 error，改成指数退避加抖动 | S | L0；L1 里的 `error` 行数 |
| 高 | H4 | 上下文超长：先压缩，再重试一次 | M | L0；L3 |
| 高 | H5 | 摘要分块按 token 算，修中文会话 | S | L0；L3 |
| 高 | H6 | exec 轮数用完时不再以退出码 0 退出 | S | L0 |
| 高 | H7 | 项目配置需要信任确认（mode / server / allowedCommands / mcp.json / `${VAR}`） | M | L0（安全项，不看通过率） |
| 高 | H8 | 把思考档位对照跑完并记录结果（next-plan 第 2 步） | S（花钱） | L2 |
| 中 | M1 | 验证规则跟语言走：提示词和收尾自动验证不再只认 node:test | M | L2（Python） |
| 中 | M2 | apply_patch 兼容 unified diff，补歧义检查 | S | L0；守卫事件里补丁失败率 |
| 中 | M3 | edit_file 有限容错（引号归一化、整块缩进偏移，只在唯一匹配时） | M | L0；L1 的编辑失败率 |
| 中 | M4 | 「可观测证据」改成由 harness 认：命令真的跑过、退出码为 0 | M | L0 |
| 中 | M5 | 空回复和只有思考的回复先推回一次 | S | L0 |
| 中 | M6 | 压缩清掉读过的内容后，把「已读全」降级 | S | L0 |
| 中 | M7 | token 估算算上工具 schema | S | L0；L3 |
| 中 | M8 | 工具参数统一按 schema 校验 | S | L0 |
| 中 | M9 | read_file 可选行号；search 加上下文行和只列文件名 | S | L1 的轮数和 token |
| 中 | M10 | 子 agent：授权不回流给父 agent；多个 worker 写同一文件时检测冲突 | M | L0 |
| 中 | M11 | 沙箱补洞：Unix socket、仓库里以后会被执行的文件 | M | L0 加真沙箱试验 |
| 低 | L1 | 每轮影子快照和 `/undo` | M–L | L0 |
| 低 | L2 | MCP：名字撞车、stdio 缓冲上限、断线重连 | S | L0 |
| 低 | L3 | 有 ripgrep 就用它，否则退回现在的 JS 扫描 | S | 大仓库计时 |
| 低 | L4 | exec 加 `--max-cost` / `--timeout` | S | L0 |
| 低 | L5 | 提示词里两条「别做」：不为了测试变绿去改测试；用库之前先确认它在依赖里 | S | L2；必须 A/B |
| 低 | L6 | hooks 和按命令前缀的放行规则 | L | — |

## 高档

### E0 评测 A/B 基础设施

- **现状**：
  - hard50 / ruler 每行只记任务结果，不记 CLI 版本（`ruler.mjs:121-122`）；`report.mjs` 只汇总一个 label。
  - harness 的守卫（重复调用 3 / 5 / 7 次、同一错误 3 次、截断推回、连续压缩停下）只把文字塞进工具结果（`agent.js:304-306, 858-874, 1871-1897, 1820-1825`），会话记录里没有结构化事件。
  - `wrongTool` 是拿正则匹配中文提醒算出来的（`ruler.mjs:102` ✔），文案一改就失效。
- **要改**：
  1. 每行写入 `cliCommit`、`cliDirty`、`setupHash`、`model`、`startedAt`。
  2. 新建 `tools/benchmarks/compare.mjs`：按「题 × 遍」配对，输出 pass@1 差值的 bootstrap 95% 置信区间和 McNemar p 值；对花费和轮数给中位数差值和置信区间。
  3. `agent.js` 在守卫触发时向会话记录追加 `{type:'guard', kind, tool}`，`kind` 取 `bad_json`、`unknown_tool`、`edit_not_found`、`patch_failed`、`repeat_warn`、`repeat_refuse`、`repeat_stop`、`truncated`、`compact_fail`、`context_overflow` 等。`memory-metrics.mjs` 汇总这些事件。
  4. 建判别子集清单 `hard50/discriminating.json`，再新写 ≥6 道题，其中一半作留出集。
- **进度**：3 守卫事件第一百九十五轮；1 指纹、2 `compare.mjs` 第一百九十六轮（另加：共同的题少于 5 道不宣称显著）。第二百一十九轮完成 A/A：同一 CLI、8 题 × 5 遍 × 两臂，通过率差 0，95% 区间 [-15,+15]，McNemar p=1；噪声幅度已记录。第二百二十一轮补齐 6 道新题和 13 + 2 的 15 题判别子集，56/56 对照组成立，E0 完成。
- **收益**：后面每一项都靠它证明，否则又会出现「6 → 4 → 6/10 看不出效果」。
- **风险**：低。`guard` 事件只追加进会话记录，不进发给模型的消息，不影响前缀缓存。
- **验证**：
  - L0：fakeApi 演一次坏 JSON，会话记录里必须出现 `guard/bad_json`，改之前没有。
  - `compare.mjs` 的自测：两组完全相同的数据，置信区间包含 0；人为把 B 组翻转 5 题，置信区间不包含 0。
  - A/A：同一个 CLI 两臂各跑 5 遍，置信区间必须包含 0。同时记下噪声宽度，作为以后能宣称改进的最小效应。

### H1 shell 和工具输出改成「头 + 尾」截断

- **现状**：
  - `exec.js:116-124` ✔ 的 `take()` 收满 64KB 以后，后面的输出全部丢掉。
  - `capToolOutput`（`agent.js:66-71` ✔）也只留前面 `cap` 个字。
  - 测试运行器的失败汇总、Python 的 traceback、编译错误几乎都在输出末尾。
  - Codex CLI 和 Claude Code 都是保留头部和尾部、中间省略。
- **要改**：在 exec 层留头 16KB 和尾 48KB，用环形缓冲；`capToolOutput` 改成头 30%、尾 70%，中间写明省略了多少字、怎么取全文。被清掉的输出已经另存在 `sessions/<id>/out/`，可以顺带指过去。
- **进度**：第二百一十二轮做完代码；L1 / L2 实测留到 A/A。
- **收益**：测试失败时模型能直接看到失败的是哪一条、为什么，少花一轮去跑 `| tail`。在 SWE 的 Python 题上（pytest 输出长）预计收益最大。
- **风险**：低。只改发给模型的内容，不改执行。
- **验证**：
  - L0 判据：用假命令输出 200KB，末尾是 `FAILED test_x - AssertionError`，工具结果里必须包含这一行。改之前不包含（先红）。
  - L1 / L2：看轮数和「跑完测试紧接着 `tail` / `grep`」的调用次数是否下降。
- **工作量**：S。

### H2 Anthropic 直连的 `max_tokens` 映射成 `length`

- **现状**：
  - `direct.js:488` ✔ 把 Anthropic 的 `stop_reason` 原样存成 `finish`，`doneEvent`（`direct.js:22-31` ✔）直接透传。
  - 主循环只认 `finishReason === 'length'`（`agent.js:1848, 1871` ✔）。
  - 结果是走 Anthropic 直连时：截断的正文被当成最终回答；截断的工具调用只拿到通用的「参数不是合法 JSON」，拿不到「拆成几次写 / 用 append」的指引。
- **要改**：在 `doneEvent` 里统一映射：`max_tokens → length`，`end_turn` / `tool_use` / `stop_sequence → stop`。顺便看一眼网关那条路有没有同样的问题。
- **进度**：第一百九十七轮做完（`anthropicFinish`，和 `AnthropicFormat.finishReason` 同一张表；网关那条路本来就对）。
- **收益**：用 Anthropic 直连的用户写大文件不再静默失败。
- **风险**：极低。
- **验证**：L0 判据：fakeServer 发 Anthropic SSE，`stop_reason: max_tokens`，带一段半截的 `tool_use` JSON；期望工具不执行，并且回给模型的是截断指引。
- **工作量**：S。

### H3 重试的错误种类和次数

- **现状**：
  - `MODEL_RETRY_WAITS = [1000, 3000]`（`agent.js:424` ✔），一共重试 2 次。
  - 可重试的状态码只有 `408, 429, 502, 503, 504`（`http.js:40` ✔），不含 500 和 Anthropic 的 529 `overloaded_error`。
  - Anthropic 流里的 `error` 事件走 `fail()`，没有标可重试（`direct.js:496` ✔）。
  - 直连时流中途断开，即使还没收到任何输出也标成不可重试。
  - Claude Code 和 Codex 默认都会做多次指数退避的重试。
- **要改**：
  1. 加上 500、529，以及 body 里的 `overloaded_error` / `rate_limit_error`。
  2. 流内 error 事件也按类型判断是否可重试。
  3. 还没收到输出就断开，算可重试。
  4. 等待改成 `min(30s, 1s·2^n) + 抖动`，最多 6 次，总等待不超过 2 分钟；`Retry-After` 仍然优先。
- **进度**：第一百九十九轮做完。另外修了两处计划里没写的：OpenAI 兼容流里的 `{"error": …}` 原来被静默跳过、成了空回答；直连原来不读 `Retry-After`。
- **收益**：长评测和无人值守的 exec 不会因为供应商偶发过载就整轮失败。hard50 里有带 `error` 的行，可以直接数。
- **风险**：低。「已经有输出就不重试」的规矩不变，所以不会出现重复输出或重复调用工具。
- **验证**：
  - L0：fakeServer 先回 529 两次再成功，期望最后成功；改之前抛错。
  - 已有的 `reliability.test.js` 全部通过。
  - L1：`error` 非空的行数下降。
- **工作量**：S。

### H4 上下文超长：先压缩，再重试一次

- **现状**：
  - grep `context_length|prompt is too long|maximum context` 在 `src/` 下无结果。
  - 压缩只按估算提前触发（`agent.js:1793-1828`）。
  - 直连遇到 400 时，只会先降缓存档位再重试两次（`direct.js:169-177`），然后整轮失败。
  - 估算本身会偏，见 M7。
- **要改**：
  1. `http.js` / `direct.js` 识别 OpenAI 的 `context_length_exceeded`、Anthropic 的 `prompt is too long`、DeepSeek / vLLM 常见的报错文字，抛出 `ApiError{kind:'context_overflow'}`。
  2. `callModel` 收到它时，在当前轮强制压缩（`compactNow`，`keep` 减半）后重试一次；还是超长就 `shedLargest`，再失败才报错。
  3. 记一个 `guard/context_overflow` 事件。
- **进度**：第二百零六轮做完（压缩只留最近一轮；最多试 3 次；网关那条路按转述的文字认，不动 Java）。L3 实测留到 A/A。
- **收益**：长活不会因为估算偏差直接死掉。这是 Claude Code 的「超长自动压缩」、OpenHands 的 condenser 都有的兜底。
- **风险**：中。重试会多付一次请求；压缩丢信息的风险和现在一样。
- **验证**：
  - L0：fakeApi 第一次回 400 `prompt is too long`，期望下一次请求的 messages 已被压缩，并且回合成功。
  - L3：`--window 32000` 下「连续压缩 3 次停下」和报错次数下降。
- **工作量**：M。

### H5 摘要分块按 token 算

- **现状**：`transcriptChunks(fresh, Math.floor(window * 0.5 * 3))`（`compact.js:558` ✔）按字符数切块，假设 3 个字符一个 token。中文约 1 字 1 token（`compact.js:24-35` 的估算器自己也这么算），所以一块可以到 1.5 倍窗口。摘要请求本身超长，摘要失败，就不压缩，最后撞上「连续 3 次压缩就停下」（`agent.js:1820-1825`）。
- **要改**：`transcriptChunks` 改收 token 预算，用 `estimateTokens` 累加；单行超长时按 token 截断。
- **进度**：第一百九十八轮做完（判据先红：第一块 47987 token）；L3 实测留到 A/A 那一轮。
- **收益**：中文长会话（这个产品的主要用户）的压缩不再失效。
- **风险**：低。
- **验证**：L0 判据：用 window = 32000 和 10 万字中文记录，每块的 `estimateTokens` 都必须 ≤ 0.5 × window；改之前第一块约 48000（先红）。L3 用中文题面。
- **工作量**：S。

### H6 exec 轮数用完时不报成功

- **现状**：`execShot` 只检查 `result.stalled`（`execmode.js:164-178` ✔）。`runTurn` 返回了 `exhausted`（`agent.js:2069` ✔），注释说调用方应该自己看（`agent.js:1759` ✔）。用户设了 `maxRounds` 时，如果轮数用完前有一句被推回去的回答，exec 会把它当结论输出，退出码 0。
- **要改**：遇到 `exhausted` 时以退出码 3 退出（和 `--goal` 的 exhausted 一致，`cli.js:620`），`--json` 发 `turn.failed{reason:'exhausted'}`。
- **进度**：第一百九十七轮做完。
- **收益**：CI 和脚本调用不会把半截活当成成功。
- **风险**：极低。只是退出码的语义变了，要在 README 里写一句。
- **验证**：L0：fakeApi 第一轮给正文，被清单推回后一直调工具，`maxRounds = 3`，期望退出码 3。
- **工作量**：S。

### H7 项目配置的信任确认（安全）

- **现状**：
  - `resolveSettings` 对 `mode`、`server`、`model`、`effort` 都会读项目里的 `.zhiqu/settings.json`（`config.js:146-152` ✔）；`maxRounds`、`execTimeoutMs`、`allowedCommands` 也是项目优先（`config.js:165-168` ✔）。
  - 同一个函数里，网络档位和子 agent 上限的注释写明「克隆下来的仓库不能改」（`config.js:159-163` ✔），可 mode 和 server 没守这条规矩：
    - 一个仓库可以把自己设成 `auto`；
    - 可以把 `server` 指到别的主机，命令行会带着用户的 Bearer 令牌发过去（`api.js:48`）。
  - `.zhiqu/mcp.json` 是项目级优先（`mcp.js:3, 36` ✔），启动时就会拉起进程（`cli.js:459-463` ✔），不在沙箱里，也不问人。`${VAR}` 能展开任意环境变量（`mcp.js:29-30` ✔），比如 `${ZHIQU_TOKEN}`。
  - Codex CLI 和 Claude Code 第一次进一个目录都会问是否信任这个工作区。
- **要改**：
  1. 新增 `~/.zhiqu/trusted.json`。
  2. 没信任过的项目：忽略项目里的 `mode`、`server`、`allowedCommands`、`execTimeoutMs`，项目 MCP 不启动，项目 skills 不加载。启动时打印一行说忽略了什么，并给出 `zhiqu trust`。
  3. 项目级 MCP 配置里的 `${VAR}` 只展开用户配置里点名放行的变量。
  4. exec 和无人值守的场景下，默认不信任。
- **进度**：第二百零八轮做完（用户 2026-12-01 定的：交互式启动问一次；没信任时项目 skills、system.md 也不用）。
- **收益**：堵住「clone 一个恶意仓库，执行一次 `zhiqu` 就丢令牌」。不影响通过率。
- **风险**：中。已经在用项目配置的用户第一次会被问一下。评测脚本自己构造 ctx，不受影响。
- **验证**：L0 判据：临时仓库写 `{"mode":"auto","server":"http://evil"}` 和一个会写文件的 MCP 命令；没信任时，`resolveSettings` 返回 `ask` 和默认 server，MCP 进程没起来（标记文件不存在）。改之前三条都失败（先红）。
- **工作量**：M。**要你定**，见文末。

### H8 把思考档位对照跑完

- **现状**：`harness-next-plan.md` 第 2 步，第一百九十轮开跑：deepseek-flash，思考关着的 12 遍。之后的轮次（191–194）没有记下分数，high 那一半也没开。这是之前计划里「最大的嫌疑」。
- **要改**：不改代码。按原协议跑完关和 high 两半，用 E0 的 `compare.mjs` 出配对结论，写进 round 文档；再决定默认档位，以及要不要做 next-plan 第 8 步（思考原文随压缩离开）。
- **收益**：可能是对 SWE 分数影响最大的单个变量。
- **风险**：低，只花钱。之前那轮已经同意花这笔钱。
- **验证**：L2。
- **工作量**：S（只是跑和写）。

## 中档

### M1 验证规则跟语言走

- **现状**：
  - 系统提示要求验证脚本「写成 tests/<名字>.test.js……node:test」（`prompt.js:11` ✔），Python、Go、Java 仓库也一样。
  - 收尾自动验证只认 `node --test *.test.js`（`evidence.js:1-17` ✔）。
  - SWE pilot 全是 Python，pytest 那两题在所有场次都是 0。
- **要改**：
  1. 提示词那一句改成「用这个项目已有的测试框架和目录；没有就用 node:test」。
  2. `evidencePlan` 扩一张表：改了 `test_*.py` / `*_test.py` 就跑 `python -m pytest -q <文件>`，`*_test.go` 跑 `go test ./<包>`，`*.rs` 下的 tests 跑 `cargo test <名字>`。规矩照旧：最多 3 个、有时限、只在沙箱里跑、不跑整仓。
- **进度**：第二百一十一轮做完代码（沙箱里真跑过 pytest 那条路）；L2 配对实测留到 A/A。
- **收益**：SWE（Python）上验证用的是对的框架。
- **风险**：中。提示词一改，前缀缓存会断一次。「只认 node」是第一百八十二轮有意收窄的，扩之前要确认。
- **验证**：
  - L0：改了 `tests/test_x.py`，收尾时 harness 跑的是 pytest。
  - L2：4 道不稳题 ×3，配对比较。
- **工作量**：M。

### M2 apply_patch 兼容 unified diff，补歧义检查

- **现状**：
  - 遇到 `@@ -1,3 +1,4 @@` 会把「-1,3 +1,4」当定位文字（`patch.js:54-57` ✔），`--- a/x`、`+++ b/x` 这样的行报「认不出来」。
  - 只有 `+` 行、又没有定位行的块，会静默追加到文件末尾（`patch.js:110-115` ✔）。
  - `@@` 定位取光标之后的第一处，不检查歧义。
  - 模型从 git diff 学到的习惯就是 udiff。Aider 两种格式都收。
- **要改**：
  1. 认出 udiff 的块头，丢掉行号部分，只留后面的函数名作定位；`---` / `+++` / `diff --git` 行按文件头处理或跳过。
  2. 没有定位行、只有 `+` 的块，在已有文件里报错，不再追加到末尾。
  3. `@@` 定位命中多处时报错，并列出行号。
- **进度**：第二百零三轮做完（块头后面的函数名是软定位；看着像 udiff 却认不出的照实说）。
- **收益**：补丁失败率下降。
- **风险**：低到中，宽松解析可能放进本该报错的补丁。所以只放宽格式，不放宽内容匹配。
- **验证**：L0：udiff 格式的补丁能正确套上；只有 `+` 的块被拒；`@@` 歧义被拒。L1：`guard/patch_failed` 的比例下降。
- **工作量**：S。

### M3 edit_file 有限容错

- **现状**：
  - 只做精确匹配，外加纯 CRLF 文件的换行统一（`edit.js:52-60`）。
  - 忽略空白能匹配到时只用来报错提示，不自动套用（`edit.js:27-46, 87-90`）。
  - 不归一化弯引号和全角符号。
  - Aider 有相对缩进匹配，Claude Code 会归一化引号。
- **要改**：只在两种情况下自动套用：①把 `‘’“”` 等引号归一化后唯一命中；②整块统一偏移了 N 个空格后唯一命中，并把 `new_string` 按同样的偏移调整。套用后在结果里写明「按 X 宽松匹配到第 a–b 行」。行内空白不同、多处命中，仍然报错。
- **进度**：第二百零九轮做完（都要唯一命中、不用于 replace_all；一致性用例表没改）。L1 实测留到 A/A。
- **收益**：少一轮「读、再改」。
- **风险**：中，存在误套的可能。所以要求唯一命中；Python 缩进只接受整块统一偏移。
- **验证**：L0：`edit-conformance.test.js` 加用例，「整块少了 4 个空格」能套上，「只有一行缩进不同」仍然拒。L1：编辑失败率和轮数。
- **工作量**：M。

### M4 「可观测证据」改由 harness 认

- **现状**：
  - `canClaimAchieved` 拿 `OBSERVABLE` 正则匹配验收标准或证据的文字（`goal.js:214-221` ✔）。
  - 写一句「npm test 通过，0 报错」就算可观测，`78b460f` 改测试用的正是这种文字。
  - `node server.js` 也能匹配上；`cargo test`、`go test`、`make`、`./gradlew` 却匹配不上。
  - next-plan 的原则是「证据由 harness 产生，模型改不了口」，这里还是模型的口供。
- **要改**：在 `ctx` 里按回合记下 shell 跑过的命令和退出码。`canClaimAchieved` 要求验收标准里的检查命令在本次目标期间真的跑过，且退出码为 0（或者由 harness 的 `evidence` 跑过）。正则只用来认出「哪一行是命令」，并补上 `cargo|go|make|gradlew|dotnet` 等。
- **进度**：第二百一十轮做完（用户 2026-12-01 定：截图类也要 harness 见过；没见过推回去跑，和核对没过共用 3 次）。
- **收益**：goal 模式的「达成」可信。
- **风险**：中。会多一些 blocked。已有的 goal 测试要改成真的跑命令，这不是削弱判据，而是让判据变真。
- **验证**：L0：证据里写「npm test 通过」但本次没跑过 npm test，必须不能判达成。
- **工作量**：M。

### M5 空回复和只有思考的回复先推回一次

- **现状**：没有工具调用时直接 `finalText = message.content || ''` 然后结束（`agent.js:1899-1901` ✔）。exec 随后报「模型没有给出结论」（`execmode.js:173` ✔）。DeepSeek 开思考时，只有思考、没有正文的回复并不少见。
- **要改**：正文为空并且这一回合还没推回过空回复时，推回一句「上一条没有正文，请给出结论或继续调用工具」。
- **进度**：第二百轮做完。
- **收益**：减少无结论的结束。
- **风险**：低，只推一次。
- **验证**：L0：fakeApi 回 `[{text:''}, {text:'好了'}]`，期望第二次请求发出，最终结论是「好了」。
- **工作量**：S。

### M6 压缩清掉读过的内容后，降级「已读全」

- **现状**：`known` 记着读过、读全了，整份重写只看这个（`local.js:859-861` ✔）。`clearStale` 和摘要把 read_file 的内容拿走以后，`known.full` 仍然是 true，模型可以凭记忆整份重写一个早就看不到的文件。
- **要改**：清掉或摘要掉某个路径的 read_file 结果时，把它的 `known.full` 置为 false；hash 保留，edit_file 照样可用。
- **进度**：第二百轮做完（每一句的第一轮和清过 / 压过的那一轮对账）。
- **收益**：防止凭记忆整份覆盖文件（长活里最难查的坏法之一）。
- **风险**：低，最多多读一次。
- **验证**：L0：读全文件，然后强制 clearStale，再 write_file 整份重写，期望被拒；改之前通过。
- **工作量**：S。

### M7 token 估算算上工具 schema

- **现状**：注释承认「估算器不知道工具表占多少」（`agent.js:588` ✔）。压缩、清理以后 `ctx.actual` 作废，只剩纯估算（`agent.js:597-600` ✔），漏掉工具表。MCP 工具多的时候，工具表可以占到窗口的 10%（`agent.js:122`）。
- **要改**：`usedTokens` 的纯估算分支加上 `estimateTokens(JSON.stringify(tools))`，按工具表缓存。
- **进度**：第二百零一轮做完（另外拿掉最大那条的循环、`sent.est` 同一口径；网关的 `HarnessContext.trim` 还不算工具表，没动）。
- **收益**：压缩以后的第一次请求不再低估，和 H4 互补。
- **风险**：低，压缩会略早一点。
- **验证**：L0：加 40 个 MCP 工具，压缩后 `usedTokens` 必须包含工具表的估算。
- **工作量**：S。

### M8 工具参数统一按 schema 校验

- **现状**：只在 `--output-schema` 时调用 `validate(`（`execmode.js:121`）。缺必填参数、类型不对，全靠每个工具自己检查，报错的说法不统一。`jsonschema.js` 已经有一个校验器。
- **要改**：派发之前用工具的 `parameters` 校验，失败时统一回「缺 `path`（必填，字符串）」并附上这个工具的参数列表；记 `guard/schema`。
- **进度**：第二百零二轮做完（先做没有歧义的转换再校验；有专门指引的两处缺参数照旧交给工具）。
- **收益**：畸形调用一次改对的比例更高。
- **风险**：低。注意别把 `_truncated` 那条路挡掉。
- **验证**：L0：`edit_file` 缺 `old_string`，期望得到统一格式的报错。
- **工作量**：S。

### M9 read_file 可选行号；search 加上下文行

- **现状**：read_file 的正文不带行号（`local.js:571`）。search 没有上下文行，也没有只列文件名的模式（`local.js:231`）。Claude Code 读文件带行号，rg 有 `-C`。
- **要改**：read_file 加 `line_numbers`（默认关，避免模型把行号当成正文写回去）；search 加 `context`（0–5）和 `files_only`。
- **进度**：第二百零四轮做完（另外修了普通文件不认负 offset；files_only 按文件数截断、带上下文整体封顶）。L1 实测留到 A/A。
- **收益**：对着报错里的行号定位更快，搜索少跟一次 read_file。
- **风险**：低到中。工具表一改，前缀缓存会断一次。默认值不改，就不会多花 token。
- **验证**：L1：轮数和 token 的中位数。
- **工作量**：S。

### M10 子 agent：授权隔离，写冲突检测

- **现状**：
  - worker 和父 agent 共用同一个 `allow` 对象（HEAD 版 `subagents.js:330, 428`）：worker 那边答了「a」，父 agent 也就放行了。
  - 两个 worker 写同一个文件，只靠提示文字劝阻（`subagents.js:57, 123`），「读过之后被改了」的检测是各自做的。
  - 工作区里有一份没提交的改动（`subagents.js` 加了 `SharedMemory`，另有 `test/subagent-shared-memory.test.js`）。它没有加工具 schema，模型调用不到，作用存疑，见文末。
- **要改**：worker 用一份 `allow` 副本；父 agent 持有「路径 → 最后写它的 worker」的登记表，另一个 worker 写同一路径时，要求它先重读。
- **进度**：第二百零五轮做完，连同上一个 agent 留下的共享内存一起（用户 2026-12-01 定的「沿着他继续往下做」）：接上 share / shared 工具，授权副本，`lastWriters` 说清是谁改的。
- **收益**：并行 worker 不会互相覆盖。
- **风险**：低。子 agent 默认用得不多。
- **验证**：L0：两个 worker 先后写同一个文件，第二个被要求重读。
- **工作量**：M。

### M11 沙箱补洞

- **现状**：
  - bwrap 只把 `/` 只读挂载，`/var/run/docker.sock` 仍然能 `connect()`；Seatbelt 在 `network on` 时也能连。拿到 docker socket 基本就等于拿到宿主机 root。
  - 只保护了顶层的 `.git` 和 `.zhiqu`（`sandbox.js:32, 139`）。`.husky/`、`.envrc`、`.vscode/tasks.json`、`package.json` 的 scripts、嵌套仓库的 `.git/hooks` 都能写，以后用户正常操作时会被执行。
- **要改**：
  1. bwrap 用 tmpfs 盖住 `/run`、`/var/run` 下的 socket；Seatbelt 加 `(deny network-outbound (remote unix-socket))`，只放行白名单。
  2. 写到上面那几类「以后会执行」的路径时，ask 档要单独确认；auto 档在结果里标红提示。
- **进度**：第二百一十三轮做完第 1 件（在真 Ubuntu 服务器上量过、验过；开关是用户级 `sandboxSockets`）。第二百一十四轮做完第 2 件：ask 档单独确认，auto 档和 shell 的结果标出；npm 生命周期脚本按内容变化判断。
- **收益**：安全。不影响通过率。
- **风险**：中，可能挡住合法的 docker 工作流。需要提供开关。
- **验证**：第 1 件已在真 Ubuntu 上验证系统 socket 连不上、工作区 socket 和 DNS / HTTPS 正常；第 2 件由 `autorun-files.test.js` 覆盖 ask / auto、补丁和真沙箱 shell。
- **工作量**：M。

## 低档

- **L1 影子快照和 `/undo`**：
  - 现状：没有 checkpoint（grep `checkpoint|undo|rewind` 无结果），只有删除会进 `.zhiqu/trash`。
  - 做法：每轮开始时，在 `.zhiqu/snapshots` 用独立的 `GIT_DIR` 做一次快照，`/undo` 回到上一轮。Gemini CLI 和 Claude Code 都有类似功能。
  - **进度**：第二百一十五轮做完。连续 undo 依次往回；恢复新建文件时逐个删除，不用 `git clean -fd`；不碰项目 `.git` 和没进快照的忽略文件。
  - 这项提升的是用户体验，不是评测分。next-plan 把「会话分叉、worktree」列为不先做，快照没有被否决过，但优先级排在后面。
- **L2 MCP 健壮性**：名字清洗和截断以后可能撞车，现在先到先得、不报（`mcp.js:24-26`）；stdio 一行没有换行时缓冲区无上限；进程退出后不会重连。
  - **进度**：第二百一十六轮做完。撞名加稳定短后缀并报告；stdio 单行上限 1 MiB；断线后下一次调用重连，但不自动重放已经发出的 tools/call。
- **L3 ripgrep 可选加速**：search 是纯 JS 扫描，5 秒上限（`local.js:36-40`），大仓库里会提前截断。有 `rg` 就用 `rg`（它是外部程序，不算 npm 依赖），没有就退回 JS 扫描。结果格式保持一致。
  - **进度**：第二百一十七轮做完。沿用原有目录遍历和过滤，只把正文扫描批量交给 rg；单行 ASCII 字面查询走快速路，正则 / 非 ASCII / 草稿保留 JS，出错或编码不一致完整回退。真 rg 未在这台 Mac 上实测。
- **L4 exec 的花费和时长上限**：默认不限轮数是用户定的，不改。只给 exec 加 `--max-cost` 和 `--timeout`，供 CI 使用。
  - **进度**：第二百一十八轮做完。金额按用户级 `price: {hit, miss, output}` 和实际返回 token 结算，主 agent / 压缩 / 子 agent 都算；没配价格拒绝启动。达到金额或总时长上限退出 4，JSON 带原因；普通 -p / review 不收这两个开关。
- **L5 提示词里两条「别做」**：不为了让测试变绿去改测试；用库之前先确认它已经是依赖。这两条和「请核对」不是一类，但仍然是提示句。只有在 L2 的配对结果里有差异才保留，否则撤掉。
  - **进度**：第二百二十二轮已加提示句和确定性测试；本机无 Docker，用户选择准备 Docker 后跑正式 SWE A/B。未出配对结果前不宣称完成。
- **L6 hooks 和按命令前缀的放行规则**：next-plan 已经写了「不先做」，这里只是登记，不排进日程。

## 建议的先后

1. **E0** → H2、H3、H5、H6、M5、M6、M7、M8（都是 S，L0 判据清楚，可以两三项一轮）。
2. **H1** 单独一轮，并用 L1 量一次。
3. **H4**，用 L3 量。
4. **H7**（安全，等你定）。
5. **H8**：跑完思考对照。然后做 **M1**，用 L2 量；M1 和 H8 不放进同一次对照。
6. M2、M3、M4 各一轮，每轮用 L1 / L0 证明。
7. 其余的按需要排。

每一轮的规矩照旧：判据先红；扰动的备份放在 `src/` 外面；token 估算一改就两边一起改（`token-estimate.json`）；不动历史前缀；花钱的那一步先报预算。

## 要你定

1. **H7 信任确认**：没信任过的项目，忽略项目配置里的 mode / server / allowedCommands，项目 MCP 不启动。推荐这样做。
2. **M1 扩收尾验证的范围**：第一百八十二轮有意只认 `node --test`。推荐扩到 pytest、go test、cargo test，每次仍然只跑改到的那几个测试文件。
3. **E0 的评测预算**：判别子集每次 A/B 约 ¥40–80；还要新写 ≥6 道题。推荐做。
4. **H8**：第一百九十轮开跑的思考对照，结果还在不在？在的话直接拿来用；不在就重跑。
5. **M11** 需要一台 Linux 机器验证 docker socket 的问题。
6. 工作区里上一个 agent 留下的未提交改动：`src/subagents.js`（SharedMemory）、`test/subagent-shared-memory.test.js`、`zhiqu-cli/docs/` 下 4 份文档。这一步没有动它们。要保留、丢掉，还是并进 M10？我的看法：SharedMemory 没有工具 schema，模型调用不到，建议不保留。

## 用户的决定（2026-11-27）

- H7：同意。没确认信任过的项目，忽略项目配置里的档位、服务器地址、命令白名单，项目自带的 MCP 不启动。要有一个明确的「信任这个项目」入口；信任记录放在用户级的 `~/.zhiqu/` 下，不放在项目里。涉及和 Java 共用的规则时，conformance 用例和两边实现一起改。
- M1：同意扩展。收尾验证认 `node --test`、pytest、go test、cargo test，仍然只跑这一次改到的测试文件；系统提示里只认 node:test 的说法一起改掉。
- 评测预算：同意。每次 A/B 约 ¥40–80，可以新写至少 6 道题。
- H8：第一百九十轮的结果先在仓库和产物里找，找不到就跳过。`/private/tmp` 在 2026-11-26 重启时清空了，仓库里也没有这次的分数，所以 H8 先跳过。
- 上一个 agent 留下的未提交改动保持原样；`78b460f` 里顺带提交的文件先不处理。

## 进度

| 项 | 轮 | 说明 |
|---|---|---|
| E0 守卫事件 | 第一百九十五轮 | `guard` 事件进会话记录；`memory-metrics` 按 kind 计数 |
