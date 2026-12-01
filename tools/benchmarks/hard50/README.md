# Hard 50：coding agent 的困难任务集

一套本机就能跑的 50 道基础困难任务和 6 道 E0 判别题（共 56 道），用来量 `zhiqu-cli` 这个 coding agent 在「读懂一段边界很多的说明、
在一个小仓库里改对、并且自己验证」上的表现。其中 8 道是多文件硬题（复式记账、piece table 编辑器、
DAG 调度、日志压缩、限流服务、依赖回溯、指标暴露、ETL 命令行），带随机化测试和性能门槛；
原来 8 道单文件小题（一遍就过、中位 8 秒）已经换掉。跑的是生产路径：`agent.js` 的 `runTurn`、生产系统提示、
本地工具、真实的模型接口 —— 不是另写一个简化 agent。

> **这不是 LobeBench Hard 50。** 那套 50 题是 LobeHub 内部的私有评测集，没有公开数据，外人拿不到原题。
> 这里按它的口径（复杂任务、一题一仓库、隐藏测试判定）自建了一套同规模的替代集，成绩不能和任何
> LobeBench 榜单直接比较。要说清楚的时候就说「本仓库的 Hard 50」。

## 一道题长什么样

```
suite/<批次>.mjs        题面（数据）：issue、仓库文件、隐藏测试、参考答案、跑法
materialize.mjs         把题面落成 repo/ hidden/ gold/ issue.md task.json
verify.mjs              对照组：不调模型，验证题本身站得住
run.mjs                 真跑 agent，逐题写 JSONL，不设金额上限
suite.test.mjs          把上面两件事固化进 npm test
```

判定只看隐藏测试的退出码。每题都要求：

- 原始仓库的公开测试**能过**（模型拿到的是一个「看起来正常」的仓库）；
- 原始仓库的隐藏测试**过不了**（否则这题量不出东西）；
- 参考答案的公开 + 隐藏测试**都过**。

`verify.mjs` 有一条不成立就退出码非 0。这套规矩和 `ruler.test.mjs` 一样：对照组死了，分数就不作数。

## 跑之前

```bash
# 1. 题本身站不站得住（不花钱，几秒钟）
node tools/benchmarks/hard50/verify.mjs

# 2. 直连配置：key 单独放一个只有自己能读的文件
cat > /private/tmp/zhiqu-hard50/setup.json <<'JSON'
{
  "direct": {
    "url": "https://api.deepseek.com/v1/chat/completions",
    "model": "deepseek-flash",
    "protocol": "openai",
    "contextWindow": 1000000,
    "keyFile": "/private/tmp/zhiqu-hard50/deepseek.key"
  },
  "price": { "hit": 0.2, "miss": 2, "output": 3 }
}
JSON
chmod 600 /private/tmp/zhiqu-hard50/deepseek.key
```

`price` 只用来算账，不用来刹车。**这套跑分没有金额上限**：花多少都继续跑，唯一的限制是每题
`--timeout-min` 分钟和 `--max-rounds` 轮。想加预算限制得自己改 `run.mjs`，现在没有这个开关。

## 跑

```bash
node tools/benchmarks/hard50/run.mjs \
  --cli zhiqu-cli \
  --setup /private/tmp/zhiqu-hard50/setup.json \
  --runs 3 --concurrency 3 \
  --out /private/tmp/zhiqu-hard50/run.jsonl
```

`--runs 3` 是默认口径：同一题三遍都过才算「稳定通过」，只过一遍不算。报告里 pass@1 和
稳定通过率分开写。

E0 的判别子集在 `discriminating.json`：默认 13 道调参题，另有 2 道留出题。用 `--subset` 代替 `--tasks`：
`node tools/benchmarks/hard50/run.mjs --cli zhiqu-cli --setup setup.json --subset tools/benchmarks/hard50/discriminating.json --runs 5 --out /private/tmp/discriminating.jsonl`。
日常调参不要加入留出集；最终独立核对才加 `--include-holdout`（共 15 道）。

- `--runs N`：同一题跑 N 遍（轮着跑，不是一题连跑），用来看波动。
- `--concurrency`：同时几题。默认 2；网关限流时降到 1。
- `--tasks a,b`：只跑指定题（调试用，结果要注明是子集）。
- `--max-rounds`：每题最多几轮工具调用，默认 120。
- `--timeout-min`：每题墙钟上限，默认 20 分钟。

断点续跑：同一个 `--out` 再跑一次，已经写过的 `(题, 第几遍)` 会跳过。改了题面或模型要换新文件。

## 产物

- `<out 同目录>/tasks/<题目>/`：这一题的仓库、隐藏测试、参考答案，便于事后看现场。
- `<out>`：一行一题，含 `pass`、`seconds`、`toolRounds`、`calls`、`changed`、`metrics`（token、缓存命中、
  压缩次数、花费）、`hiddenTail`（没过时最后 600 字）。
- 标准错误：每题一行进度；最后一行是总通过率、中位耗时、合计花费。

## 口径

- 一题一次 episode，没有重试取最好成绩。`--runs 3` 是三次独立 episode，报告通过率时要写清是几遍。
- 花费按 `setup.json` 的 `price` 估算（元 / 百万 token），缓存命中按 hit 价。精确账单以供应商为准。
- 隐藏测试只在提交后跑，agent 看不到，也不能改（同名文件会被覆盖）。
- agent 可以读写仓库、跑命令、自己写检查；工作区是一个临时目录，不碰真实项目。
