# 第一百九十五轮（2026-11-27）：守卫事件进会话记录

`docs/harness-upgrade-plan.md` E0 的第一块。harness 拦下或提醒模型的那些时刻（坏 JSON、没有的工具、编辑 / 补丁对不上、重复调用、截断、连续压缩），原来只把一句中文提醒塞进工具结果；评测要数它们只能拿正则去匹配提醒文字（`ruler.mjs` 的 `wrongTool`），文案一改就数不到。

## 计划

`agent.js` 加 `guard(ctx, kind, extra)`：往会话记录追加 `{ type: 'guard', kind, tool? }`，不进 `ctx.messages`，所以发给模型的东西和前缀缓存都不变；加载会话只认自己知道的类型，`guard` 照常跳过。

记的 kind：`unknown_tool`、`unoffered_tool`、`bad_json`、`edit_failed`、`patch_failed`、`churn_block`、`spin`（同一失败第 3 次）、`truncated`（截断的调用）、`truncated_text`、`loop_text`、`repeat_warn`、`repeat_refuse`、`repeat_stop`、`compact_shed`、`compact_stop`。

`tools/benchmarks/ruler/memory-metrics.mjs` 的 `sessionMetrics` 按 kind 计数成 `guards`，`summarize` 把各遍加起来。hard50 和 ruler 的每一行结果从此带上这些数。

## 结果

- 新判据 `test/guard-events.test.js` 3 条：实现之前三条都是断言失败（Failures：`actual: []`、`actual: 0`、`falsy`），实现之后通过。
  - 第一条：坏 JSON、没有的工具、对不上原文的 edit、对不上的补丁、截断的调用，各记一条，带工具名；最后一次请求里没有 guard。
  - 第二条：一模一样的调用记 2 次提醒、3 次拒绝、1 次停下；同一个编辑失败 3 次记一次 spin。
  - 第三条：有 guard 事件的会话照样能加载。
- `ruler-metrics.test.mjs` 新增一条：实现前 `actual: undefined`（Failures），实现后 8/8 通过。
- 全量 `npm test`：806 条，783 过、1 失败、22 跳。
  - 失败的仍是「真 Chrome」（SwiftShader，环境问题）。
  - 工作区里有上一个 agent 没提交的 `test/subagent-shared-memory.test.js`（5 条，本轮没动），扣掉它是 801 / 778 / 1 / 22。
  - 对照基线 775 / 1 / 22：多出来的是本轮新增的 3 条。
- 已有的失败，不是本轮引起的：`tools/benchmarks/ruler.test.mjs` 断言尺子有 15 道题，实际是 18 道。`78b460f` 顺带加了 3 道题，没有改这条断言。用户定了 `78b460f` 那批文件先不处理，所以本轮没改。
