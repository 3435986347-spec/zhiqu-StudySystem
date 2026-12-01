# 第二百二十轮（2026-12-01）：明确 log-compaction 的 JSON 协议并重跑

## 起因

首轮 A/A 中这道题两臂合计 10 次全部失败，但每个隐藏测试 6 项只挂 `test_corrupt_file`，其余压缩、历史读取、随机模型、save/load 都过。失败发生在隐藏测试篡改文件时：`data[0]['records'][0][1] = 999` 得 `KeyError: 0`。

题面只说“JSON 文件，每个段带校验和”，没说顶层形状；模型选择 `{"segment_size": 2, "segments": [...]}`，隐藏测试和参考答案却要求 `[{"records": [...], "checksum": "..."}]`。这是协议不明确造成的系统性失败，不能用来评价模型或 harness。

## 改（用户选第 1 种：题面和公开测试明确格式）

在 `tools/benchmarks/hard50/suite/brutal1.mjs`：
- 题面明确顶层必须是数组，每段只能是 `{records, checksum}`，不能再包 `segments` / `segment_size`；同时写清 records 的 JSON 序列化方式和 sha256 前 16 位。
- 公开测试新增 `test_save_format`：直接读保存的 JSON，钉住顶层数组、对象键、records 内容和 checksum。
- 起始 `save()` 改成已经输出规定格式，`load()` 仍不完整。这样原始仓库仍是公开测试过、隐藏测试不过；不是让新公开测试先把对照组弄坏。隐藏测试不变。

## 判据

- `node --test --test-name-pattern='log-compaction' tools/benchmarks/hard50/suite.test.mjs`：原始公开过 / 隐藏不过，参考答案公开和隐藏都过。
- 把新公开测试放到首轮 A1 的实际产物上跑，`test_save_format` 红在 `{'segment_size', 'segments'} is not an instance of <class 'list'>`，证明它确实能抓住这次问题；不是环境错误。

## 重跑

只跑 `log-compaction`，同一 CLI、同一模型，新 A/B 两臂各 5 遍，输出到 `/private/tmp/zhiqu-aa.vWyWha/v2/`。

- A：5/5，估算 ¥0.218067；B：5/5，估算 ¥0.194985。合计 10/10、¥0.413052。
- 10 条公开测试都过、隐藏测试都过、运行错误 0；原来的 `KeyError: 0` 为 0。
- 从旧题面两臂各 0/5 到新题面两臂各 5/5，证明主因是 JSON 协议没有说清，不是 compact 算法或 harness 退化。
- `compare.mjs` 的配对为都过 5、都没过 0，p=1；但只有 1 道题，按工具自己的警告，**不宣称统计差别**。这一轮是修评测协议并验证，不是模型能力提升的 A/B 证据。
