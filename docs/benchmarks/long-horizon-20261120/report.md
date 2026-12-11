# zhiqu 长链路 coding agent 两题 pilot 报告

日期：2026-11-20。范围：**RoadmapBench 两道题、每题一遍**。本报告只描述本次实测，不是 RoadmapBench 全量成绩，也不构成子代理相对单代理有因果收益的证据。

> 后续已完成两题、两种代理臂各三遍的[单代理／多代理对照](comparison-report.md)。单代理也独立复现了 ISBN 路径错误，因此首遍确有的分工契约错误不能被理解为多代理特有；三遍合并后的质量与资源结论以新报告为准。

## 1. 结论摘要

- **Resolved：1／2（50%）**，定义为官方 `reward === 1`；**平均 Completion Score：0.8571428571（85.71%）**，保留部分分。
- Polars 的 5 个隐藏评分阶段全部通过，但生成状态是 `round_limit`，主代理用尽 80 轮，没有正常形成最终答复。**隐藏评分满分与代理正常收尾必须分开判断。**
- Valibot 正常结束，coercion 与 examples 两阶段通过；ISBN 阶段因工具文件路径多一层同名目录而在测试收集时失败，Reward 为 `5/7 = 0.7142857143`。这是分工接口契约错误，不是一次 ISBN 算法断言失败。
- 两题实际调用 6 个生产 worker 子代理，共 275 次模型请求、420 次工具调用。**5／6 个 worker 触及同一轮子代理合计 200 万 token 预算**，说明当前长任务中的分工执行成本和收尾可靠性值得优先改进。
- 主代理最终自述不等于验收：Valibot 主代理自述“三个目标全部实现并集成完毕，公开检查全绿”，但官方隐藏评分仍为 2／3 阶段。应保留独立测试、补丁结构审查和最终完成门槛。

## 2. 任务来源与选择

从 GitHub、论文和官方项目页筛选了 RoadmapBench、SWE-bench Pro、SWE-EVO、LHTB、ICAE-Bench、Commit0、PaperBench 等来源，详细分类、规模与后续用途见[任务源整理](sources.md)。

首批选择 RoadmapBench，是因为一题包含多个可独立验收、没有固定实现顺序的版本演进目标，适合检验多轮工具调用、长推理、跨文件集成和 `spawn_agent / wait_agent` 分工。两题覆盖 TypeScript 与 Python：

| 任务 | 仓库与演进 | 公开目标 | 子代理分工 |
|---|---|---|---|
| `vbt-1.2.0-roadmap` | Valibot，向 1.2.0 演进 | 3 个：类型转换 actions；`examples`／`getExamples`；ISBN-10／ISBN-13 | 3 个 worker，分别负责 coercion、examples、ISBN，主代理集成导出与检查 |
| `plr-1.39.0-roadmap` | Polars，1.38.1 向 1.39.0 演进 | 5 个：递归 dtype 搜索；ASCII 表格解析；相关系数行标签；namespace 冲突保护；二进制 Series 字节访问 | 3 个 worker，按目标和文件所有权拆分，主代理处理耦合与集成 |

## 3. 固定版本与真实执行协议

### 3.1 可复现身份

| 项目 | 固定值 |
|---|---|
| 控制数据 | `UnipatAI/RoadmapBench`，commit `59184e779909300a5a0150b06b945d39da81a099` |
| 运行时仓库 commit | `3edbd478db5a98060e98d04f8501b2ba20e04524` |
| `zhiqu-cli` tree | `8dc7975e2b6d9f7d9e5b4820df687291155e1811` |
| 两题 worker SHA-256 | `a4faf3b36384a019c08ef038a92d937730b3b707de8c589302664f0faffcaa27` |
| 模型 | 网关模型 ID 5，`deepseek-flash`，high 思考，1M 上下文 |
| 主代理限制 | 最多 80 轮，单题 1800 秒 |
| 子代理默认限制 | 并发 3；每轮最多新派 8 个；同一轮子代理输入、输出及缓存 token 合计上限 200 万 |
| 容器资源 | `linux/amd64`，2 CPU，4 GiB 内存 |

运行器直接复用 `zhiqu-cli` 的生产 `runTurn`、`LocalTools` 和 `SubAgents`，不是用一次性补全接口模拟 coding agent。协议要求主代理派出 worker、等待结果、检查实际 diff 并执行公开检查。没有修改 `zhiqu-cli` 产品源码或候选补丁来迎合测试。

### 3.2 隐藏材料与环境边界

- 生成容器只挂载公开 `instruction.md`，不挂载隐藏测试或参考答案；独立、无网络评分容器才挂载官方测试。
- 生成容器屏蔽 GitHub、raw／codeload／api.github.com 和 Hugging Face，但**不是全出口防火墙**；因此协议同时明确禁止获取目标版本源码、参考补丁和隐藏材料。本报告不把它描述成完全断网实验。
- Valibot 因官方镜像没有 bubblewrap，生产工具退回白名单模式，额外允许 `pnpm`、`npx`。
- Polars 官方镜像没有 Node，仅在生成镜像加入 Node `20.20.2` 可执行文件；评分仍使用原官方镜像 `sha256:a10dbe3a9d88050fdb6b7ce4fb6682378b581c0d2a0c5dba99309806409ca65e`。
- 官方 `test.sh` 固定退出 0，因此不能以进程退出码判通过；本报告读取实际 `/logs/verifier/reward.json`。

## 4. 评分控制先行

每题在模型生成前都运行 empty 与 gold 控制，结果均符合预期：

| 任务 | empty 控制 | gold 控制 | 官方评分镜像 digest |
|---|---:|---:|---|
| Valibot | 0／3，Reward 0 | 3／3，Reward 1 | `38dda4b9de12645616eb1b046ad9f7f219c6a8f5bcb0e86bd1f369128bf3d1ae` |
| Polars | 0／5，Reward 0 | 5／5，Reward 1 | `a10dbe3a9d88050fdb6b7ce4fb6682378b581c0d2a0c5dba99309806409ca65e` |

这排除了“空补丁也得分”和“官方参考答案在本环境无法得分”两类基础问题，但不证明两题对所有实现都完全可区分。

## 5. 官方成绩与生成状态

| 任务 | Run ID | 隐藏阶段 | Completion Score／Reward | Resolved | 生成状态 | 主代理轮数 | 生成耗时 |
|---|---|---:|---:|---|---|---:|---:|
| Polars | `pilot-20261120-013904` | 5／5 | 1.0 | 是 | `round_limit` | 80 | 12 分 59.409 秒 |
| Valibot | `pilot-20261120-015217` | 2／3 | 0.7142857143 | 否 | `completed` | 52 | 19 分 6.631 秒 |

两题生成耗时合计 32 分 10.040 秒，不包括控制和官方评分。Valibot 的阶段权重为 `[3,2,2]`，所以 2／3 阶段对应加权分 5／7，而不是 2／3。Polars 官方日志末行是 `Result: 5/5 phases | Reward: 1.0`；Valibot 是 `Result: 2/3 phases | Reward: 0.7142857142857143`。

### 请求、工具与 token

| 任务 | 模型请求（主／子） | 工具调用（主／子） | 输入 token | 输出 token | 缓存命中 token | 候选 patch |
|---|---:|---:|---:|---:|---:|---:|
| Polars | 155（80／75） | 198（109／89） | 7,396,236 | 116,552 | 7,259,264 | 41,552 字节 |
| Valibot | 120（52／68） | 222（101／121） | 6,193,815 | 92,414 | 5,980,544 | 81,487 字节 |
| **合计** | **275（132／143）** | **420（210／210）** | **13,590,051** | **208,966** | **13,239,808** | — |

口径说明：输入是多轮请求的累计 prompt token，不是去重后的源码大小；缓存命中是其中的网关报告口径，不应再与输入相加。Polars 有 3 次请求缺 usage，因此其 token 及两题合计是**已报告用量的近似合计**，Valibot usage 完整。没有供应商账单，不推算精确费用。

## 6. 子代理逐轮指标

| 任务／worker | 主要负责 | 模型请求 | 输入＋输出 token | 工具调用 | 最终状态 |
|---|---|---:|---:|---:|---|
| Polars worker-1 | ASCII 表格解析 | 19 | 679,578 | 22 | `budget` |
| Polars worker-2 | namespace 注册冲突保护 | 22 | 529,748 | 27 | `budget` |
| Polars worker-3 | Schema、corr、bin.get | 31 | 803,182 | 40 | `budget` |
| Valibot worker-1 | 5 个 coercion actions | 30 | 1,080,795 | 53 | `budget` |
| Valibot worker-2 | examples／getExamples | 18 | 491,850 | 31 | `budget` |
| Valibot worker-3 | ISBN action 与工具 | 20 | 430,334 | 37 | `done` |

`turnTokens` 是同一轮所有子代理的合计预算，不是“每个 worker 都有独立 200 万额度”。`budget` 也不等于该 worker 没有落盘代码：本轮中部分文件已写出，再由主代理接手复核。5／6 触及预算的直接观察是：分工没有消除长链路的 token 消耗，worker 的正常结束率只有 1／6。但本次没有同模型单代理对照，不能据此计算子代理的净成本或净收益。

生产子代理单元测试另行执行 `node --test test/subagents.test.js`，结果 **20／20 通过**。这只验证实现行为，不替代上述任务级评分。

## 7. 失败与风险分析

### 7.1 Valibot：分工时的路径契约错误

官方隐藏测试要求：

```text
library/src/actions/isbn/utils/_isIsbn10.ts
```

主代理在给 worker-3 的任务说明中却指定了多一层同名目录：

```text
library/src/actions/isbn/utils/_isIsbn10/_isIsbn10.ts
```

worker 按这个错误契约落盘，并围绕该结构编写、运行自己的局部测试。最终官方阶段 3 报错：

```text
Failed to resolve import "../actions/isbn/utils/_isIsbn10.ts" from "src/__bench__/test_03_isbn.test.ts"
```

结果是 **0 个 ISBN 隐藏测试实际执行**，而不是某个 checksum 样例断言失败。因此本实验不能据此判断 ISBN 算法本身正确或错误。可归因的问题是：主代理向子代理传递了错误的文件接口，集成检查又没有用与外部契约一致的路径导入私有工具。

另外两个已评分阶段为：coercion 67 个测试全过，examples 12 个测试全过。主代理最终自述全部实现、公开检查通过，并报告仅有一个与任务无关的既有失败；隐藏评分说明这种自述不能替代外部验收。

### 7.2 Polars：结果满分，但代理没有正常收尾

候选代码通过全部 5 个隐藏阶段，官方 Reward 为 1.0；同时主代理用满 80 轮，最终 `final_answer` 为空，3 个 worker 全为 `budget`。这说明“最终 patch 能过测试”与“代理在预算内完成规划、验证和交付”是两个不同指标。若产品要求明确交付说明、清理临时文件和主动结束，本题不能只记作无瑕疵成功。

### 7.3 补丁卫生

- Polars patch 涉及 14 个文件、916 行新增、11 行删除，根目录残留 `_check_roadmap.py`、`_check_tests_body.py`、`_check_fuzz.py`，并包含 `.zhiqu/.gitignore`。这些文件不影响本次官方分数，但不应未经清理直接作为生产提交。
- Valibot patch 涉及 43 个文件、2564 行新增，除实现和测试外还包含 `.zhiqu/trash` 中被删除的探测脚本副本。文件删除没有等于交付面清洁，最终 patch 需要排除会话垃圾与临时检查文件。
- 建议把“临时文件位于工作区外或交付前清理”设为完成条件，并对 patch 做 allowlist／denylist 检查。本报告保留原候选，不回补、不美化结果。

### 7.4 主会话记忆与缓存

| 任务 | 压缩次数 | 重复读取 | 清单倒退 | 主 session 缓存命中率 |
|---|---:|---:|---:|---:|
| Polars | 0 | 0 | 0 | 98.75% |
| Valibot | 0 | 0 | 3 | 97.51% |

两题都没有触发压缩，因此本轮没有检验压缩后能否持续任务。Valibot 出现 3 次“已标记完成又退回”的清单倒退；这与最终集成遗漏同时出现，但是否存在因果关系不能由单一样本证明。

## 8. 与已有 Ruler 基线的关系

现有 Ruler 基线是 **24 项中 22 项通过**；`admin-routes` 与 `format-bytes` 在原始代码上运行公开测试就失败，本次没有把它们当成旧尺子全绿，也没有修复它们。Ruler 单元／尺子结果与这里的真实仓库官方隐藏评分是不同层次，不能合并计算通过率。

## 9. 评测器记录与限制

- 两个后台包装任务最后曾显示失败，原因是旧版 `run_pilot.py` 在结果已保存、官方评分已完成后，末尾重复写结果时引用未定义变量 `task`。重复写语句已删除并通过语法检查；没有因此重跑模型、修改候选或改分。该修复只做了语法复核，尚未做端到端重跑。
- 本轮只选两题、每题一遍，样本不足以估计波动、稳定性或全量 RoadmapBench 表现。
- 强制使用子代理且没有同模型单代理臂，不能隔离“模型能力”“任务拆分提示”“子代理并行”各自的贡献。
- 两题生成使用 1M 上下文且没有压缩，不能代表更小上下文、多轮压缩下的长程能力。
- 网络限制是指定域名屏蔽而非全出口审计，不能把它描述为零泄漏保证。
- token 来自网关，Polars 有缺项；没有独立供应商账单，所以不提供精确成本。

## 10. 产物索引

- [任务源整理](sources.md)
- [结构化汇总](../../../benchmark-work/roadmapbench/pilot-20261120/results.json)
- [empty／gold 控制结果](../../../benchmark-work/roadmapbench/pilot-20261120/control-results.json)
- Polars：[协议](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-013904/plr-1.39.0-roadmap/protocol.json)、[生成诊断](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-013904/plr-1.39.0-roadmap/logs/agent-result.json)、[官方评分日志](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-013904/plr-1.39.0-roadmap/grading-output.log)、[候选 patch](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-013904/plr-1.39.0-roadmap/candidate.patch)
- Valibot：[协议](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-015217/vbt-1.2.0-roadmap/protocol.json)、[生成诊断](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-015217/vbt-1.2.0-roadmap/logs/agent-result.json)、[官方评分日志](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-015217/vbt-1.2.0-roadmap/grading-output.log)、[候选 patch](../../../benchmark-work/roadmapbench/pilot-20261120/runs/pilot-20261120-015217/vbt-1.2.0-roadmap/candidate.patch)
- 运行与复现说明：`tools/benchmarks/README.md`；数据下载、真实 worker、编排和汇总脚本位于 `tools/benchmarks/roadmap/`。

后续最有信息量的实验是：两题各跑 3 遍，并增加同模型、同轮数、同 token 口径的单代理对照，分别比较官方 Reward、正常结束率、预算触及率、耗时和 patch 卫生，而不是只比较最终测试分数。
