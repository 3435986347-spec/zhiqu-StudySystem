# 知趣 agent 的 HumanEval 评测

这套脚本评测现有知趣命令行 agent 在官方 HumanEval 164 个 Python 函数题上的文件实现能力。
生成阶段实际调用 `zhiqu-cli/src/agent.js` 的 `runTurn`、生产系统提示、本地工具及知趣模型网关。
每题一次完整 agent episode，可自行读写代码和运行自建检查；官方隐藏测试只在提交后评分，不反馈给 agent。

这是一套明确标注协议的 agent 评测，不是 SWE-bench 的仓库修复分数，也不是纯模型的原始排行榜成绩。

## 准备

- 当前支持 macOS：生成与评分都使用 `sandbox-exec`；评分器会实际验证目录外读、写和 IP 网络被拒绝。
- 使用知趣已有的命令行登录，启动本机服务并在网页配置可调用工具的 DeepSeek 模型。当前 v3 生成器只接受 HTTP(S) 的 loopback 网关（`localhost` / `127.0.0.1` / `::1`），其他主机在调用模型前明确拒绝。
- Node 18.17+、Python 3.9+；评分直接使用上游 `human_eval.execution.check_correctness`，不需要安装上游聚合 CLI 的 `fire` / `tqdm`。
- Python 命令需直接指向真正的解释器可执行文件，例如 bundled runtime 的 `dependencies/python/bin/python3` 或已有的直接 runtime。macOS 的 `/usr/bin/python3` 可能是启动器，不适用于当前任务执行白名单；不要把它作为任务的 Python runtime。
- 把官方仓库和包含隐藏测试的题集放在任务目录之外，并且不能放进沙箱允许读取的系统、运行时或源码目录。

```bash
git clone https://github.com/openai/human-eval.git /private/tmp/zhiqu-humaneval-assets/human-eval
git -C /private/tmp/zhiqu-humaneval-assets/human-eval checkout 6d43fb980f9fee3c892a914eda09951f772ad10d
node tools/benchmarks/run-humaneval.mjs --preflight --model-id 1
```

模型 ID 来自自己账号的 `zhiqu models`，不能把模型名称当作 ID。脚本只接受 DeepSeek，并在每次请求中核对实际模型，禁止回退到默认模型。
读取已有登录不会改写用户配置；令牌经子进程 stdin 传递，不能把 Key 或令牌写进报告或命令行参数。

## 先验证评分器

```bash
python3 tools/benchmarks/score_humaneval.py \
  --human-eval-repo /private/tmp/zhiqu-humaneval-assets/human-eval \
  --dataset /private/tmp/zhiqu-humaneval-assets/human-eval/data/HumanEval.jsonl.gz \
  --self-test --output /private/tmp/zhiqu-humaneval-assets/verifier-self-test.json
node --test --test-reporter=tap tools/benchmarks/agent-worker.test.mjs
python3 tools/benchmarks/score_humaneval_test.py
```

自测要求 164 个标准实现全部通过、错误实现被真实测试拒绝，并检查缺题、网关错误及代码哈希不一致的计分。
外层已有系统沙箱的工具环境可能不允许再次启动 `sandbox-exec`，此时需要让运行器在外层沙箱之外启动；任务与评分子进程仍应用各自的系统沙箱。脚本不自动回退到无隔离执行。

## 生成与评分

```bash
node tools/benchmarks/run-humaneval.mjs \
  --dataset /private/tmp/zhiqu-humaneval-assets/human-eval/data/HumanEval.jsonl.gz \
  --model-id 1 --requests-per-minute 50 --output /private/tmp/zhiqu-humaneval-run
python3 tools/benchmarks/score_humaneval.py \
  --human-eval-repo /private/tmp/zhiqu-humaneval-assets/human-eval \
  --dataset /private/tmp/zhiqu-humaneval-assets/human-eval/data/HumanEval.jsonl.gz \
  --samples /private/tmp/zhiqu-humaneval-run/samples.jsonl \
  --output /private/tmp/zhiqu-humaneval-run/score.json
```

默认每题最多 20 轮、300 秒，两个并发 episode。当前协议 v3 默认合计每分钟 50 次模型请求，
每个槽的请求起始间隔至少 2400 毫秒，包括重试与跨题切换的等待；节奏参数记录在 `manifest.json`。
`--runtime-root` 可指定工具依赖所在目录；使用 Codex bundled runtime 时传整个 `dependencies` 目录，Node 与 Python 子命令会从其中查找。
`--dry-run` 只核验题集和协议，不访问网关、不调用模型。`--limit` 仅用于流程试跑，结果必须注明子集，不能当成全量成绩。

`solution.py` 以题目原始 prompt 初始化，agent 必须原样保留前缀并补上实现；评分器再核对 prompt + completion 的 SHA-256。
只提供公开题目和入口函数；禁用远程办公工具、MCP、个人 Skills / 说明和网页存档，避免评测读写真实任务、Wiki 或 Notebook。

## 产物和报告口径

- `manifest.json`：数据、源码、提示及适配器指纹，实际模型，环境、限制、汇总用量与时间。
- `samples.jsonl`：一题一个 completion；未执行、失败、中断均保留记录。
- `tasks/HumanEval-*/`：公开题目、最终代码、本地 session、工具调用、模型请求与终端日志。
- `score.json`：官方 checker 的逐题结果、错误分类、固定 164 题的分母与通过率。

同一协议可断点续跑，已保存的失败不会重新抽一次；数据、模型、提示、源码或限制改变时必须使用新目录。
运行器退出码为 0 只说明生成结束，不说明代码正确；最终以隐藏测试评分为准。验证器基础设施出错时不发布通过率。
用量的 `estimated` 标记必须保留，缓存命中详情与精确扣费仍以模型供应商账单为准。

## 重建本轮报告

`build-humaneval-report.py` 支持完整 v2/v3 + `deepseek-v4-pro` 协议：164 题，每题一次 episode，有效上下文 1,000,000 tokens，20 轮 / 300 秒 / 2 并发 / 50 requests/min。它用 Python 3.9+ 标准库，不调用模型、不执行候选、不读取隐藏题集、不重新评分；其他模型、协议、子集或限制会明确拒绝。

先完成正式生成和评分，再把对应的评分器自测结果放进该运行目录：

```bash
cp /private/tmp/zhiqu-humaneval-assets/verifier-self-test.json /private/tmp/zhiqu-humaneval-run/verifier-self-test.json
python3 tools/benchmarks/build-humaneval-report.py \
  --run-dir /private/tmp/zhiqu-humaneval-run
```

若需要把无效校准的额外用量列入成本估计，追加 `--pilot-dir /private/tmp/zhiqu-humaneval-calibration`。预跑不会进入正式分数，也不会选择重跑中较好的候选。

用户提供费用统计时可同时传入校准目录和 `--cost-stats`：

```bash
python3 tools/benchmarks/build-humaneval-report.py \
  --run-dir /private/tmp/zhiqu-humaneval-deepseek-v4-pro-20261013-paced \
  --pilot-dir /private/tmp/zhiqu-humaneval-deepseek-v4-pro-20261013 \
  --cost-stats docs/benchmarks/humaneval-20261013/user-reported-cost.json
```

生成器核对用户提供的 tokens 等于正式加校准的记录合计，再展示费用、API 请求数和 tokens。统计标记为用户提供、非独立账单核验；API 侧请求数与包含重试、限流的本地网关尝试数分开列出。官网单价的理论区间继续作为参考，不覆盖用户提供的统计。

生成器读取 `manifest.json`、`score.json`、自测报告、各题 `result.json` / `public-task.json`，并只对协议失败读取最终 `workspace/solution.py` 做字节前缀复核。它先核对全部 164 题、模型、计数、哈希及请求/token 合计，再输出运行目录中的 `summary.md`、`metrics.json`、`tasks.csv`、`report.html`。报告页内嵌全部 CSS / JavaScript，支持任务搜索、通过/失败筛选和失败原因展开。

`protocol_error` 不一定表示文件前缀变化。报告区分 `prefix_protocol_failures` 与 `other_protocol_failures`；例如实际模型 start 事件缺失、没有实现的失败保持原生成错误，不计作算法或官方断言失败。

报告按 `manifest.version` 标识来源：v2 明确属于防御修复之前的协议；v3 只使用该运行自己的实际产物，不继承 v2 的 95.12%。本仓库目前只保存真实 v2 评测成绩，报告生成器支持 v3 不表示 v3 已用模型重测。

2026-10-13 的 **95.12% 是修复前冻结 v2 的历史结果**。当前可运行工具为 v3，追加了评测后防御修复，尚未取得重跑后的能力分；没有调用模型重跑或改分。原始正式 `manifest.json`、`score.json` 和指纹保持不变，旧的 6 个工具文件按原字节保存在 [历史文本快照](../../docs/benchmarks/humaneval-20261013/protocol-v2/README.md) 中，供审计，不作为运行入口。原始会话和候选继续留在本地忽略的归档中。

官方来源：https://github.com/openai/human-eval 。题目与检查器按上游 MIT License 使用；分享含原始题目的产物时附上上游 `LICENSE`。

## 仓库级评测（SWE-bench Verified 固定十题）

[仓库级方案](../../docs/benchmarks/repository-eval-plan.md) 采用固定 SWE-bench Verified 10题 pilot，精确清单在 [repository-pilot-20261013](../../docs/benchmarks/repository-pilot-20261013/selection.json)。Docker 编排已通过 `repository-docker.mjs` 实现并在第六十九轮跑过试运行（见下方 `Docker 编排` 节）；正式配对 A/B（`harness-upgrade-plan.md` L5）与 HumanEval v3 公开成绩重测需在具备 Docker 与评测预算的环境运行，并可通过 `.github/workflows/eval-benchmark.yml` 触发零费用预检或受控 `ruler-smoke` 回归。

`select-sweverified.py` 只读取已经下载的 pinned parquet，不联网、不调用模型、不使用 Docker。只解码四个公开字段，按固定 hash 各选两题，校验500题 / 唯一ID / base / 原始文件SHA，输出可公开的 `selection-metadata.json` 和不应公开提交的 issue 全文 `public-tasks.jsonl`。源数据含隐藏判据，准备器数据和输出都放在生成容器不可读的控制目录。

数据集 revision 是 `c104f840cc67f8b6eec6f759ebc8b2693d585d4a`。从官方读取 metadata 和该 revision 的 data tree：

- `https://huggingface.co/api/datasets/princeton-nlp/SWE-bench_Verified/revision/c104f840cc67f8b6eec6f759ebc8b2693d585d4a`
- `https://huggingface.co/api/datasets/princeton-nlp/SWE-bench_Verified/tree/c104f840cc67f8b6eec6f759ebc8b2693d585d4a/data`
- parquet 完整 URL 和 SHA 见 selection.json 的 `source`。

选择器要求 Python 3.9+ 和固定 PyArrow 20.0.0。可使用已有符合版本的环境；如需依赖，放独立临时 `pip --target` 目录，再用 `--pyarrow-path` 指定，无需修改项目依赖。以下只是元数据选择，路径换成自己的控制目录：

```bash
python3 tools/benchmarks/select-sweverified.py \
  --parquet /private/tmp/zhiqu-swe-verified-c104f840.parquet \
  --dataset-meta /private/tmp/zhiqu-swe-verified-dataset-meta.json \
  --data-tree /private/tmp/zhiqu-swe-verified-c104f840-data-tree.json \
  --pyarrow-path /private/tmp/zhiqu-swe-parser-deps \
  --output-dir /private/tmp/zhiqu-swe-selection
```

`public_index_sha256` 对500行四字段按 instance_id 排序、compact sorted-key UTF-8 JSON + LF 计算；`public_projection_sha256` 对输出10行的实际字节计算。每题另外记录 issue 原始 UTF-8 和选择 hash。选择器源码hash单独保存，变更后不能悄悄沿用旧脚本指纹。

2026-10-14 用户要求开始仓库测试并确认 **¥50** 上限，随后因 IT 不允许下载 Docker，改为推送准备工具后在个人电脑继续。
第六十九轮（2026-10-17）在个人电脑上补完 Docker 编排并跑对照，状态见 [试运行记录](../../docs/benchmarks/repository-pilot-20261014/README.md) 和 [第六十九轮](../../docs/rounds/round-69.md)。

### Docker 编排（`repository-docker.mjs`）

宿主机这一侧只做可信的事；候选代码只在 task 容器里跑，真实登录只经 stdin 进 broker 容器。`--eval-dir` 是控制目录（含 `control/`、镜像构建、状态、账本），不放在仓库里。

| 命令 | 做什么 | 花钱 |
|---|---|---|
| `runtime` | 冻结的 Node 24.19.0（linux-x64，核 SHA256）、`git archive` 出来的 CLI 树、worker / broker 摆进只读目录，核对 run-config 里的指纹 | 否 |
| `images` | 生成镜像：本机按固定 harness 的 Dockerfile 建的官方 env 镜像（只有 conda 环境、不含仓库）+ 导出的 base + 官方 install；同一个包的别的版本只留给 root；逐题审计（无 `.git`、无读得到的别版本副本、无评估脚本、`/root` 不可读） | 否 |
| `smoke` | 每题：单题 internal 网络、policy 容器设 iptables（只通 broker:8787）、46 项无模型探针、真正的 LocalTools 读写 base 并跑一条公开测试、整容器回收 | 否 |
| `lifecycle` | 后代进程（各自新会话）、输出洪泛、半路的请求、宿主机超时：停整个容器后进程数为 0、能力撤销、账本对得上 | 否 |
| `grade` | 官方 v3.0.17 harness（`run-official-harness.py` 只把 `platform.machine()` 报成 x86_64，用官方 x86 镜像走 Rosetta）；gold / 基线另按题汇总（`summarize-controls.py`） | 否 |
| `run` | 开跑前按题查对照（没过的要在 run-config 的 `controls_exceptions` 写明原因和证据）；校准一次；固定十题各一次；冻结补丁；官方评分 | **是**，¥50 内 |

账本在 `<eval-dir>/ledger/`：broker 停过的账不再受理，下一次开新的一本，额度是 ¥50 减去之前每一本花掉 / 留着的（`pilotLedger`）；已经起过 episode 的题不重跑。

记账的价（第九十三轮）：预留照旧全按未命中价（DeepSeek v4-pro 高峰时段：输入 ¥9 / 百万、输出 ¥27 / 百万）；结算时网关报了缓存命中数，命中的那部分按 ¥0.30 / 百万（每 10 个 token 3 微元，每次请求向上取整；整本的合计 = 各次结算之和 + 还没结的预留）。新账本的 init 里记着这三个价；第九十三轮之前开的账本没有命中价，回放照旧、之后的结算也照旧全按未命中价。报告里 `charged_or_reserved_micro_cny` 是按命中价的，`miss_price_micro_cny` 是全按未命中价的老口径，`cached_input_tokens` 是命中的 token 数。

```bash
node tools/benchmarks/repository-docker.mjs runtime --eval-dir /Users/me/zhiqu-repo-eval
node tools/benchmarks/repository-docker.mjs images  --eval-dir /Users/me/zhiqu-repo-eval
node tools/benchmarks/repository-docker.mjs smoke   --eval-dir /Users/me/zhiqu-repo-eval
node tools/benchmarks/repository-docker.mjs grade   --eval-dir /Users/me/zhiqu-repo-eval --kind gold --predictions /Users/me/zhiqu-repo-eval/control/private/gold-predictions.jsonl
```

这台 Mac 上的已知限制：Docker Desktop 经系统代理替容器转发外网，到 httpbin.org 约 4% 回 502 —— requests 两题的测试连 httpbin，gold 每遍挂几条、每遍不一样；给评分容器设代理变量会改变老版本 requests 的行为（试过、不用）。

## 尺子：记忆第 8 步的量法（第一百四十四轮）

`ruler/ruler.mjs` 加了 `--window <token>`（把窗口改小，逼它压缩）和一道长活题 `long-shop`（7 个文件、近 2 万字的源码，3.2 万窗口下读完就得压缩）。
每一遍从这段会话的记录里算（`ruler/memory-metrics.mjs`，判据 `ruler-metrics.test.mjs`）：压缩几次、每次压完隔几步才动手（写文件或跑命令）、
重复读取（同一段在没改过它之前又读一遍）占全部读取的比例、清单倒退（标过完成的又不是完成）、命中率、花费。

直连（不经网关）：`setup.json` 里写 `{"direct": {"url": "...", "model": "...", "protocol": "openai", "keyFile": "<只有自己能读的文件>"}, "price": {"hit": 0.2, "miss": 2, "output": 3}}`，
key 放在单独的文件里，不进 setup.json、不进结果。直连 OpenAI 兼容接口时尺子自己补上 `stream_options.include_usage` 和温度 0（命令行的直连没要用量，第一百四十轮记下的）。

```bash
node tools/benchmarks/ruler/ruler.mjs --cli zhiqu-cli --setup setup.json --window 32000 --tasks long-shop,inventory,user-cache --runs 3 --label now --out ruler.jsonl
```

## RoadmapBench 长任务 pilot

`roadmap/` 用生产 `runTurn`、`LocalTools` 和 `SubAgents` 跑真实版本演进题；不是补全代理。公开任务源和选题见 [长任务任务源](../../docs/benchmarks/long-horizon-20261120/sources.md)。

```bash
# 固定公开说明、隐藏测试与参考答案的数据版本
python3 tools/benchmarks/roadmap/download_controls.py \
  --tasks vbt-1.2.0-roadmap,plr-1.39.0-roadmap \
  --out benchmark-work/roadmapbench/controls

# 每题先验证 empty=0、gold=1；失败时拒绝进入模型生成
python3 tools/benchmarks/roadmap/run_pilot.py controls \
  --tasks vbt-1.2.0-roadmap,plr-1.39.0-roadmap

# 两题串行各跑一次；真实登录只经 stdin 给 worker，不写入协议或报告
python3 tools/benchmarks/roadmap/run_pilot.py candidate --task vbt-1.2.0-roadmap
python3 tools/benchmarks/roadmap/run_pilot.py candidate --task plr-1.39.0-roadmap
```

默认使用模型 ID 5 / `deepseek-flash`、high 思考、主 agent 最多 80 轮、单题 1800 秒。Valibot 的执行白名单在默认命令上增加 `pnpm,npx`，因为官方镜像没有 bubblewrap，生产工具会退回白名单模式；这属于评测环境配置，不修改生产工具规则。Polars 官方镜像没有 Node，生成镜像只补入 Node 20 可执行文件，评分仍回到原官方镜像。

`benchmark-work/` 被 Git 忽略：控制数据、临时登录副本、逐轮请求、session、候选补丁、测试日志和 `reward.json` 都在其中。两个官方 `test.sh` 都固定退出 0，评分只读取奖励 JSON。两题 pilot 不能外推为全量 RoadmapBench 成绩，也不能从单遍结果推断子代理的因果收益。

### 单代理／多代理三遍对照

`run_matrix.py` 复用首遍多代理结果，再串行执行十遍，使两题都形成 `multi` 与 `single` 各三遍。单代理臂的 `ctx.agents` 为 `null`，模型工具表不包含 `spawn_agent`、`wait_agent`、`send_input`、`close_agent`，请求拦截器还会拒绝任何子代理工具。除分工说明外，公开题目、模型、80 轮上限、容器和评分协议不变。

```bash
# 不调用模型：原多代理提示词逐字兼容，单代理工具面隔离
node tools/benchmarks/roadmap/protocol-test.mjs

# 固定十遍新增计划；正式运行遇基础设施错误即停止，不自动重复扣费
python3 tools/benchmarks/roadmap/run_matrix.py --plan-only
python3 tools/benchmarks/roadmap/run_matrix.py

# 十二遍齐全后汇总；single 臂会再次核验零子代理请求
node tools/benchmarks/roadmap/compare.mjs
```

默认结果位于 `benchmark-work/roadmapbench/replication-20261120/`。首遍复用的多代理提示词已做逐字比较，但 worker harness 比后续运行早，报告保留其独立 hash。三遍样本只用于描述稳定性和本次观察差值，不作强统计显著性结论；缺失 usage 和供应商账单限制也不能被均值掩盖。

## Hard 50：coding agent 的困难任务集（第一百五十轮）

`hard50/` 是 50 道基础题加 6 道 E0 判别题（共 56 道）的本地评测，跑真实 `zhiqu-cli` agent（生产系统提示、本地工具、直连模型），
每题一个小仓库 + issue + 隐藏测试 + 参考答案。8 道是多文件系统题（复式记账、piece table 编辑器、
DAG 调度、日志压缩、限流服务、依赖回溯、指标暴露、ETL 命令行），带随机化测试和性能门槛。

```bash
node tools/benchmarks/hard50/verify.mjs        # 对照组，不调模型
node tools/benchmarks/hard50/run.mjs --cli zhiqu-cli --setup setup.json \
  --runs 3 --concurrency 3 --out /private/tmp/zhiqu-hard50/run.jsonl
```

`--runs 3`：三遍全过才算稳定通过。**不设金额上限**，只按 `setup.json` 的 price 记账。
说明见 [hard50/README.md](hard50/README.md)；2026-11-17 的结果在
[docs/benchmarks/hard50-20261117](../../docs/benchmarks/hard50-20261117/summary.md)。

## 两组结果的配对比较（第一百九十六轮）

hard50 / ruler 的每一行带 `cli: { commit, dirty }`（`--cli` 那个目录的提交号、有没有没提交的改动）、`model`、`setupHash`（setup.json 的哈希前 16 位）。
`compare.mjs` 不调模型，只读两份 JSONL（或同一份里的两个 label）：

```bash
node tools/benchmarks/compare.mjs --a base.jsonl --b new.jsonl          # Markdown
node tools/benchmarks/compare.mjs --a run.jsonl:base --b run.jsonl:new --json
```

主指标是通过率差，按题聚类 bootstrap 的 95% 置信区间（同一题的几遍不独立）；配对（同题同遍号）给精确 McNemar；花费、秒数、轮数给每题中位差；守卫事件按 kind 列。
区间含 0、或共同的题少于 5 道，都不宣称有差别。同组混了提交、有未提交改动、两组 setup 不同、行里带 error，都会写进「注意」。判据 `compare.test.mjs`。

