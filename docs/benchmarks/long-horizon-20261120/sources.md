# 长链路 coding agent 任务源与选题

检索日期：2026-11-20。目标不是罗列 benchmark 名称，而是找能检验多轮工具调用、较长推理、任务分解和子代理协作的可执行任务。

## 任务源分类

| 任务源 | 真实任务形态 | 规模与验收 | 适合检验 | 本次用法 |
|---|---|---|---|---|
| [RoadmapBench](https://github.com/UniPat-AI/RoadmapBench) | 把仓库从旧版本推进到下一版本，一题包含多个无固定顺序、可独立验收的目标 | 115 题、17 个仓库、5 种语言；逐目标隐藏测试、Resolved Rate、带部分分的 Completion Score | 多目标规划、跨文件实现、子代理按文件分工、集成验证 | **首批实跑两题** |
| [SWE-bench Pro](https://github.com/scaleapi/SWE-bench_Pro-os) | 真实 issue 的长链路修复 | 官方[榜单页](https://labs.scale.com/leaderboard/swe_bench_pro)给出的任务平均约 107.4 行、4.1 个文件 | 定位、跨文件缺陷修复、回归测试 | 后续扩大缺陷修复覆盖 |
| [SWE-EVO](https://arxiv.org/html/2512.18470v1) | 根据发布说明完成跨多个 PR 的版本演进 | 48 个 release 级任务、7 个 Python 项目；论文报告平均约 21 个文件、874 个测试 | 长程演进、广泛回归、上下文管理 | RoadmapBench 之后的更重版本演进组 |
| [LHTB](https://github.com/zli12321/LHTB) | 长终端任务，要求持续探索、执行和修正 | 77 题，强调数百步交互和隐藏重建验证 | 工具可靠性、状态保持、超时与恢复 | 后续检验终端耐久性 |
| [ICAE-Bench](https://github.com/ALEX-nlp/ICAE-EVAL) | 从模糊 PRD 构建完整项目，另有 User Agent 多轮澄清 | 480 题、12 种语言；交互后评分 | 需求澄清、长对话、多代理项目构建 | 单独做人机澄清协议，不与无交互题混算 |
| [Commit0](https://github.com/commit-0/commit0) | 从空实现构建 Python 库 | 57 个库，以单元测试评分 | 从零架构、持续实现、长上下文 | 后续检验从零生成能力 |
| [PaperBench](https://github.com/openai/preparedness/tree/main/project/paperbench) | 复现 ICML 2024 论文，生成、重新执行、评分分离 | 20 篇论文；完整运行需要 GPU 和很长预算 | 超长程科研工程、实验复现 | 仅列后续；不能用缩略版冒充原成绩 |

## 首批为什么选 RoadmapBench

1. **目标天然可分工。** 同一题内的功能没有固定实现顺序，可把独立文件交给 worker，再由主 agent 集成，直接覆盖 `zhiqu` 的 `spawn_agent / wait_agent`。
2. **不是一次性补全。** 必须先读现有代码的接口和风格，再新增多个模块、导出、类型和边界处理，并反复运行公开检查。
3. **有官方隔离环境。** 预构建镜像固定旧版源码与工具链；说明、测试、参考答案分别提供，能保证生成容器看不到隐藏材料。
4. **有部分分。** 即使没整题解决，也能区分“完全没做”“完成部分目标”“全部通过”，比只有 0/1 更适合 pilot 定位失败。
5. **跨语言。** 一题 TypeScript、一题 Python，同时检验两类工具链和不同代码结构。

## 固定任务

### `vbt-1.2.0-roadmap`

- 仓库：Valibot；旧版 TypeScript 源码向 1.2.0 演进。
- 三个目标：原生类型转换 actions；`examples` 与深度优先 `getExamples`；ISBN-10 / ISBN-13 校验。
- 子代理要求：三个 worker 分别负责 coercion、examples、ISBN，文件所有权错开；主 agent 集成、核对导出并构建。
- 官方评分：3 阶段，权重 `[3,2,2]`，满分 1。
- 镜像：`znpt/roadmapbench-vbt-1.2.0-roadmap:latest`。

### `plr-1.39.0-roadmap`

- 仓库：Polars；Python API 从 1.38.1 向 1.39.0 演进。
- 五个目标：递归 dtype 搜索；ASCII 表格解析；相关系数行标签；namespace 冲突保护；二进制 Series 字节访问。
- 子代理要求：2–3 个 worker 按目标与文件范围分工，主 agent 处理耦合和集成。
- 官方评分：5 阶段，权重 `[1,2,1,2,1]`，满分 1。
- 镜像：`znpt/roadmapbench-plr-1.39.0-roadmap:latest`。

## 数据固定与评价边界

- 控制数据来自 `UnipatAI/RoadmapBench`，固定 commit `59184e779909300a5a0150b06b945d39da81a099`。
- `tools/benchmarks/roadmap/download_controls.py` 只下载说明、任务配置、测试与参考答案，不下载整份源码；逐文件 SHA-256 在 `benchmark-work/roadmapbench/controls/source-manifest.json`。
- 正式生成只挂载公开 `instruction.md`，隐藏测试和参考答案只在独立评分容器出现。
- 每题先跑 empty 和 gold 控制；控制不成立就不进入付费生成。
- 官方 `test.sh` 总是退出 0，因此进程退出码不代表通过，必须读取 `/logs/verifier/reward.json`。
- 本次是两题、每题一遍的 pilot，不是 RoadmapBench 全量成绩；单次结果也不能证明子代理相对单代理有净提升。
