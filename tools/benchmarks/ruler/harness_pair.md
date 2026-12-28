# 跨 Harness 离线配对

在仓库根目录用 Python 3 标准库运行。三个参数分别是 MiniMax 本地 SQLite 文件、会话编号和知趣的 JSONL 文件。

```sh
python3 tools/benchmarks/ruler/harness_pair.py /path/runtime-state.sqlite SESSION_ID /path/session.jsonl
python3 -B -m unittest discover -s tools/benchmarks/ruler -p 'test_harness_pair.py'
```

脚本只读 SQLite 的 `local_runtime_message_rows.data_json` 和指定的 JSONL。它不访问网络、不执行历史工具、不输出会话原文。首条提示须逐字相同，后续只接受「继续」或 `continue`。额外任务、错配或坏记录返回 2。

报告中 `difference` 为知趣减 MiniMax，空值表示缺测或不适合相减。两边的模型请求、计费及缓存口径可能不同，不能把数字直接换算成费用。浏览器、编辑和调研只数显式工具调用，无法识别 shell 或 run_code 中嵌入的操作。MiniMax 的 `tool_status_3` 仅按状态码计数，`explicit_tool_errors` 只数结果里明确的 `details.is_error=true`，若未完整回报则总失败数留空。知趣的 `model_failures` 来自失败事件，包含后来重试成功的尝试。正常停流或记录尾部有文本不代表任务验收通过。

输入按含缓存的总量 `prompt_tokens`、缓存命中 `cached_tokens`、未命中 `uncached_tokens` 分列。MiniMax 逐行用总量、输出和缓存核对输入定义，缺项或口径混用时保留未知。知趣记录的 prompt 已含 cached。各次请求累加会反复计入历史上下文。
