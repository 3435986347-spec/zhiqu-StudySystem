# 第二百二十二轮（2026-12-01）：L5 提示句与正式 A/B 待办

`docs/harness-upgrade-plan.md` L5。计划要求：只有 L2（SWE 不稳题）的配对结果证明有差别才保留，否则撤掉。

## 已做

系统提示新增两条：
- 不为了测试变绿去改测试；只有证据证明测试本身错了才改，并说明证据，不能删 / 放宽断言赶绿；
- 使用库或框架前先确认它在依赖清单、lockfile 或现有 import 里，没有就不假装可用。

新增 `test/prompt-l5.test.js`，先红后绿；`cache-prefix` 和 `context-files` 相关回归通过。两臂将使用同一份 CLI，仅基线副本去掉这两句，避免其它差异混入。

## 环境核对

- 用户级网关凭证可用，模型列表返回 `deepseek-flash`（id 5 / 2，1M 窗口），不需要把密钥写进评测配置。
- 这台机器没有 Docker CLI，也没有 Docker Desktop。SWE-bench 官方评分依赖 Docker，不能用 hard50 冒充 L2。
- 用户选择“准备 Docker 再跑”。因此本轮暂不宣称 L5 完成，也不提前保留结论：待环境可用后跑 django-12308、sympy-23950、pytest-10356、pytest-5840，每题 3 遍 × 两臂，官方 resolved + compare.mjs 配对；有差别才保留，否则撤掉提示句和测试。

## 免费回归

- `node tools/benchmarks/compare.test.mjs`：11/11。
- CLI 全量 `npm test`：975 条，952 过、22 跳、1 失败；唯一失败仍是已知的真 Chrome / SwiftShader 环境问题，新增 L5 测试通过。

## 待补结果

（等待可用 Docker / 远程 SWE 环境。）
