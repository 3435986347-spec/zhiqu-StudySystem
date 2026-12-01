# 第二百一十九轮（2026-12-01）：A/A 实跑与 M11 / L1–L4 收口

## 计划

- 同一个工作区、同一个 CLI（M11 第 2 件和 L1–L4 都在内）、同一个 `deepseek-flash` 直连配置，两臂都跑现有 8 道多文件题：`ledger-engine`、`piece-table-editor`、`dag-scheduler`、`log-compaction`、`cluster-limiter`、`dep-resolver`、`metrics-exposition`、`csv-etl-cli`。
- 每臂每题 5 遍，两个后台进程各并发 2，时间上交错；不是先跑完一臂再跑另一臂。`--runs 5` 是一题一次 episode 的 5 个独立样本，不取最好成绩。
- 预算按原计划约 ¥40–80（这是 15 题对照的估算；本轮只有 8 题，按实际 token 结算后照实记）。用户提供了直连 key：只写 `/private/tmp` 权限 600 的临时文件，不进仓库、不打印，收尾删除。
- 两臂结束后用 `tools/benchmarks/compare.mjs` 做同题同遍配对。主判据：通过率差的 95% 置信区间包含 0；同时记噪声宽度、花费、轮数、守卫事件。只有 8 题，不写新题，也不把 A/A 当成某一臂更好的证据。

## 免费验证（已完成）

- CLI 全量 `npm test`：974 条，951 过、22 跳、1 失败。唯一失败仍是已知的 `page-report.test.js` 真 Chrome：SwiftShader 下探针没回传、截图全黑；和第二百一十一至二百一十三轮相同，不是本轮新增回归。新增 25 条全部通过。
- `node tools/benchmarks/hard50/verify.mjs`：50/50 题对照组成立。
- `npm pack --dry-run --json`：新源码全部进包；再实际 `npm pack`、安装到 `/private/tmp` 并运行 `zhiqu help`，确认安装包可启动且新 exec 选项在帮助里。
- `git diff --check` 通过。

## 实跑结果

两臂各 40 条都齐全，没有运行错误；模型都是 `deepseek-flash`，CLI 都是 `ad7620f` + 当前未提交改动（compare 对两臂的 dirty 都有提示，指纹一致）。

- A：30/40（75%），估算 ¥5.108745，墙钟 1257 秒。
- B：30/40（75%），估算 ¥10.034，墙钟 1745 秒。两臂合计 ¥15.143，低于预算区间。
- 通过率差 B−A = 0 个百分点，按题聚类 bootstrap 95% 区间 **[-15, +15]**，包含 0；配对他们都过 27、都没过 7、只 A 过 3、只 B 过 3，精确 McNemar **p = 1.0000**。
- 噪声主要在两题：dep-resolver A 40% / B 80%，piece-table-editor A 60% / B 20%。同一 CLI 都能单边摆动 40 个百分点，后续小样本改进不能拿这种幅度当证据。
- cost 的每题中位差 +0.06，95% 区间 [-0.01, +0.19]；seconds +9.50，[-3.88, +27.63]；toolRounds +0.50，[-5.25, +8.00]，均不据此宣称差别。
- 守卫也呈现噪声：edit_failed A 每遍 0.30 / B 1.18；repeat_stop A 0.13 / B 0.03。代码相同，不解释成某臂优劣。

`log-compaction` 两臂均 0/5，但 10 次都是同一个 `test_corrupt_file` 的 `KeyError: 0`，不是压缩逻辑失败：题面没说顶层 JSON 形状，模型统一选择 `{"segment_size", "segments"}`，隐藏测试却直接 `data[0]['records']`。这项协议不明确单列第二百二十轮修题并重跑，不拿它评价 harness。
