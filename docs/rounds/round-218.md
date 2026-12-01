# 第二百一十八轮（2026-12-01）：exec 金额和总时长上限

`docs/harness-upgrade-plan.md` L4（S，只给 CI 的 exec，不改普通会话和 goal 的不限轮数默认值）。

## 价格口径

现有网关和直连只返回 prompt / completion / cached token，没有统一金额或模型单价。不能把 DeepSeek 的价硬套给别的模型。因此 `--max-cost <元>` 需要用户级 `~/.zhiqu/config.json`：

```json
{"price":{"hit":0.3,"miss":9,"output":27}}
```

三个数是每百万 token 的缓存命中、未命中、输出人民币价格。公式与 ruler 相同：`(cached × hit + (prompt − cached) × miss + completion × output) / 1e6`。项目 `.zhiqu/settings.json` 不能定价；没配或配错会在调用模型前以用法错误退出 2。

这是按返回用量和所配单价的估算，不是供应商账单硬上限：在途请求结束后才结算，可能略超。主 agent、压缩 / 重写和子 agent 共用主上下文的用量与守卫；每次模型调用前和返回用量后记一次。

## 行为

- `--max-cost` 接受非负金额；0 会在第一次模型调用前停止。达到上限退出 4，不再处理后续工具或发起下一次请求，`--json` 的 `turn.failed.reason = max_cost`。
- `--timeout` 接受 `200ms`、`30s`、`10m`、`1h` 和按秒的裸数字，从 prepareExec 起算 deadline；到点用带原因的 AbortController 中断模型 / 命令 / 子 agent，退出 4，`reason = timeout`。SIGINT 仍是 130。
- 两个开关只属于 exec；普通 `-p` 和 review 得到退出码 2。未达上限的成功路径、退出码 3 的轮数耗尽路径不变。

## 验证

新增 `test/exec-limits.test.js` 5 条，旧 CLI 全部先红：
- 坏时长、负金额、没价格、只给项目价格都在模型调用前拒绝；
- 假服务器每次返回 100 输入（40 命中）+ 7 输出，按 hit=1 / miss=2 / output=3 正好是 ¥0.000181；预算设这个数时退出 4、只见一次请求，JSON 原因正确；
- 较高预算正常完成，0 元预算 0 次请求；
- 200ms 超时中断挂起模型，5 秒内返回，JSON 原因正确；
- -p / review 不误收开关。

既有 exec、agent、review、子 agent 共 113 条回归通过。
