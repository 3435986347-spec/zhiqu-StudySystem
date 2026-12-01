# 第二百二十一轮（2026-12-01）：E0 判别子集和新题

`docs/harness-upgrade-plan.md` E0 剩余部分。指纹、守卫事件、配对统计和 A/A 已在第一百九十五、六、十九轮完成，这一轮补齐尺子本身。

## 新题

新增 `hard50/suite/discriminating.mjs`，6 道多文件题，协议、公开测试、隐藏测试和参考答案全部在仓库里：
- `mvcc-transactions`：快照、嵌套事务、restore 后序号、垃圾回收；
- `event-window-join`：事件时间、双 watermark、重复与迟到事件；
- `content-build-cache`：依赖产物哈希、损坏恢复、LRU、重启；
- `atomic-json-patch`（留出）：原子回滚、move / copy、JSON Pointer、原型污染；
- `checkpoint-frame-reader`：二进制帧、半帧、校验和、断点续读；
- `persistent-task-queue`（留出）：幂等、租约、过期 worker、崩溃恢复。

`discriminating.json` 是 13 道调参题 + 2 道留出题，共 15 道：现有 8 道多文件题和 `stream-median`，再加 4 道非留出新题。`run.mjs --subset <file>` 默认只跑 13 道，只有明确给 `--include-holdout` 才跑全部 15 道。子集里有不存在的题名会直接报错，不再静默少跑。

## 验证与踩坑

- `discriminating.test.mjs`：13 + 2、6 道新题、留出标记、题名唯一且都存在。
- 每题都跑“原始公开过 / 隐藏不过、参考答案公开和隐藏都过”。第一次解析失败是嵌入 JS 模板字符串没转义；修掉后，event 起始代码公开测试红、cache 参考答案语法错，逐一修到判据真正执行。
- cache 的 LRU 判据第一版期望错了：b 重新构建时挤掉 a，之后 build(a) 当然还要重建；按实际 LRU 语义修正期望，并补上文件句柄关闭。
- `node tools/benchmarks/hard50/verify.mjs`：**56/56** 对照组成立。
- A/A 结果沿用第二百一十九轮：同一 CLI 两臂差 0、95% [-15,+15]、p=1。E0 至此完整。
