# 第一百九十六轮（2026-12-01）：结果带指纹，配对比较

`docs/harness-upgrade-plan.md` E0 的第二块（第一块是第一百九十五轮的守卫事件）。以前每行结果只记任务结果，不记是哪一版命令行；
两组结果放在一起也只能看总通过率，「6 → 4 → 6/10」这种波动分不清是改进还是噪声。

## 计划

1. 每行结果带指纹：`ruler.mjs` 的 `runEpisode` 返回 `cli: { commit, dirty }`（只看 `--cli` 那个目录，`git status -- .`；不是 git 仓库就是 null）和 `model`；
   hard50 / ruler 写行时加 `setupHash`（setup.json 的 sha256 前 16 位，内容不进结果，里面可能有 key）。
2. 新建 `tools/benchmarks/compare.mjs`（不调模型，只读 JSONL）：
   - 主指标：通过率差（B − A），按题做聚类 bootstrap 出 95% 置信区间（同一题的几遍彼此相关，不能当独立样本）；
   - 配对：同题同遍号，精确 McNemar；
   - 次要：花费、秒数、工具轮数，每题取中位数，再对差做 bootstrap；
   - 守卫事件每遍平均几次，按 kind 列；
   - 警告：同组混了提交、有未提交改动、没有提交号、两组 setup 不同。
3. 判据 `tools/benchmarks/compare.test.mjs`，`ruler-metrics.test.mjs` 的端到端那条加断言。

这一轮开工前上一个会话已经写好了 1、2 的代码，没有判据、没有文档；本轮补判据、做扰动、暴力测试、收口。

## 结果

- `compare.test.mjs` 8 条：A/A 区间含 0、p = 1、没有警告；把 15 题里 5 道原来都没过的翻成都过，区间不含 0，只翻一遍不显著；McNemar 已知值
  （(0,5) = 2/32，(9,1) = 22/1024）；配对只认同题同遍号；四种指纹警告；Markdown；`cliFingerprint`（真 git 仓库，仓库别处的改动不算）；`setupHash`。
- 扰动 7 处（每处先确认替换真的落了，备份在 `/tmp`，`cp` + `touch` 恢复），各自只红对应的一条：McNemar 去掉 ×2、bootstrap 不重抽、
  去掉 dirty 警告、显著性改成「估计不为 0」、`git status` 去掉 `-- .`、哈希不截断、`runEpisode` 不返回 `cli` / `model`。
  第一次扰动脚本里两处因引号转义没替换上，预检拦下了，换写法重跑才算数。
- 暴力测试（空文件、坏行、缺参数、label 过滤、Windows 路径、`--boot abc` / `0`、带 error 的行、没有 task 的行）打出 4 处，先写判据（3 条红）再修：
  1. 只有 1 道共同的题时报「不含 0」：1 道题的聚类 bootstrap 是退化的 [-100, -100]，同一份结果 McNemar p = 1。改成共同的题少于 5 道（`MIN_TASKS`）不宣称显著，写进警告；
  2. `--boot abc` / `0` 静默给出「-」的区间：`--boot` / `--seed` 只收正整数，否则退出码 2；
  3. 坏 JSON 行不说是哪个文件第几行：现在说；
  4. 带 `error` 的行（超时、网络）静默算没过、没有 task 的行静默丢掉：都写进警告。
  这两处新规矩各扰动一次，各红一条。
- `compare.test.mjs` 11 条、`ruler-metrics.test.mjs` 8 条通过。
- 命令行全量 `npm test`：806 / 783 过 / 1 失败 / 22 跳，和第一百九十五轮一样；失败的仍是「真 Chrome」（SwiftShader，环境）。
- `tools/benchmarks` 全部一起跑 178 条，4 条红，都不是本轮引起的（在 HEAD 的干净 worktree 里对照过）：
  - 「尺子有 15 道题」：实际 18 道，`78b460f` 那批，用户定了先不处理；
  - `repository-worker` 的「real file tools edit repository bytes…」：干净基线单独跑也红；
  - `agent-worker` 的两条计时测试：和别的文件一起跑时偶发红，单独跑 19/19 过（基线上一样）。

## 还没做的（E0 剩下的）

- 判别子集 `hard50/discriminating.json` 和 ≥ 6 道新题（一半作留出集）。
- A/A 实跑：同一个 CLI 两臂各 5 遍，量出噪声宽度。花钱（约 ¥40–80），开跑前先报预算。
