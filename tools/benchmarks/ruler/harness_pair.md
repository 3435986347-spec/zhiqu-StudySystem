# 跨 Harness 离线配对

在仓库根目录用 Python 3 标准库运行。三个参数分别是 MiniMax 本地 SQLite 文件、会话编号和知趣的 JSONL 文件。

```sh
python3 tools/benchmarks/ruler/harness_pair.py /path/runtime-state.sqlite SESSION_ID /path/session.jsonl
python3 -B -m unittest discover -s tools/benchmarks/ruler -p 'test_harness_pair.py'
```

脚本只读 SQLite 的 `local_runtime_message_rows.data_json` 和指定的 JSONL。它不访问网络、不执行历史工具、不输出会话原文。首条提示须逐字相同，后续只接受「继续」或 `continue`。额外任务、错配或坏记录返回 2。

报告中 `difference` 为知趣减 MiniMax，空值表示缺测或不适合相减。两边的模型请求、计费及缓存口径可能不同，不能把数字直接换算成费用。浏览器、编辑和调研只数显式工具调用，无法识别 shell 或 run_code 中嵌入的操作。MiniMax 的 `tool_status_3` 仅按状态码计数，`explicit_tool_errors` 只数结果里明确的 `details.is_error=true`，若未完整回报则总失败数留空。知趣的 `model_failures` 来自失败事件，包含后来重试成功的尝试。正常停流或记录尾部有文本不代表任务验收通过。

输入按含缓存的总量 `prompt_tokens`、缓存命中 `cached_tokens`、未命中 `uncached_tokens` 分列。MiniMax 逐行用总量、输出和缓存核对输入定义，缺项或口径混用时保留未知。知趣记录的 prompt 已含 cached。各次请求累加会反复计入历史上下文。

## 三维成品对照

在本目录运行。仅选用自己确认可在隔离浏览器中打开的 HTML。历史会话只读，不能从其中提取并执行命令。先用 `node quality-eval.mjs --replay-scenes` 回放寺庙、火星车、旅行地图、漂移、极简山景的离线观测值。每组依次验证通过、冲突、未知。该命令不调用模型。

真实成品的每组实验使用一个新的空目录。准备两份 JSON，分别记录同题实验的 task、prompt、model、effort、budget、device、browser、workspace、references、seed、views、actions 和 HTML 的 SHA-256 小写 digest。task、prompt 和 actions 取自 scene-cases.json，browser 取 Chromium，views 取 [[1280,800],[390,844],[960,640]]。两份记录的控制变量必须相同。另可填 cost、elapsed_ms、cached_tokens、prompt_tokens、completion_tokens、median_ms、p95_ms、failures 和 missing，数值未知时留空或 null。不要填入私有参考内容。

```sh
python3 harness_pair.py --blind A.json B.json private-key.json > ratings.json
mkdir -p samples/blind
```

组织者保管 private-key.json，根据其中的 arm 0 和 1 将 A 和 B 分别复制到 samples/blind/随机编号.html。按 ratings.json 中的随机顺序对每个编号运行下列命令。TASK 和 ID 分别为该行的 task、id。两个报告分别保存为 first.json 和 second.json。

```sh
node quality-eval.mjs --measure-scene samples "$TASK" "$ID" > first.json
```

评审人看截图和操作证据，在 ratings.json 原位置填 0（不符）、1（部分满足）、2（满足）或字符串 "abstain"（缺证据或无需评判）。未完成打分前不提供编号映射、成本或原始路径。报告中的场景专属检查项供辅助核对。组织者最后运行

```sh
python3 harness_pair.py --reveal private-key.json first.json second.json ratings.json
```

delta 按 B 减 A 计算。任意一侧弃权则对应项为 null。视口缺测时整份样本弃权，编号、任务、摘要、浏览器或视口尺寸不匹配时拒绝揭盲。评审仍须单独检查可见结构、动画和操作因果，数值回放不替代人工判读。

第六组使用 `TASK=vase`。按[瓷瓶盲评说明](scene-blind.md)逐阶段记录，辅助检查与 ratings.json 的五项盲评分开。散落后核对编号是否回桌，区分全部回桌与恢复初始局部拼合，重播须从实际复位数开始。只剩一片时可用片体中途轨迹核实入槽。
