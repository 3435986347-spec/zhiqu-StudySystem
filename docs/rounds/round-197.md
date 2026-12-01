# 第一百九十七轮（2026-12-01）：Anthropic 截断认得出，exec 轮数用完不报成功

`docs/harness-upgrade-plan.md` 的 H2 和 H6，两项都是 S。用户 2026-12-01 定了先做不花钱的 S 项，A/A 实跑放后面。

## 计划

- **H2**：命令行直连 Anthropic 时，`direct.js` 把 `stop_reason` 原样当 `finishReason`。主循环只认 `'length'` 是截断，所以：
  - `max_tokens` 截断的正文被当成结论；
  - 半截的工具调用只拿到通用的「参数不是合法 JSON」，拿不到「拆成几次写 / 用 append」的指引。

  改成和后端 `AnthropicFormat.finishReason` 同一张表：`max_tokens → length`，`end_turn` / `stop_sequence → stop`，`tool_use → tool_calls`，别的原样。
  网关那条路看过，本来就是对的（`ToolStreamAccumulator` 调 `AnthropicFormat.finishReason`）。
- **H6**：`execShot` 只看 `stalled`，不看 `exhausted`。轮数用完之前如果有一句被推回去的回答（比如清单没做完就说「做完了」），exec 会把它当结论打出来，退出码 0。
  改成以退出码 3 退出（和 `--goal` 的 exhausted 一致），`--json` 发 `turn.failed`，带 `reason: 'exhausted'`；会话照样存档，stderr 给出 `exec resume`。

## 结果

- 新判据 3 条，实现之前都是断言失败：
  - `direct.test.js`「stop_reason 翻成网关那套」：失败时 `actual: 'max_tokens'`；
  - `direct.test.js`「写大文件撞上 max_tokens」：用真的 `DirectModel` 连假 Anthropic 服务器跑 `runTurn`。失败时回给模型的是「参数不是合法的 JSON……请重新调用」，没有截断指引。现在半截的 `write_file` 不执行，回的是截断指引，第二轮的结论照常；
  - `exec-command.test.js`「轮数用完」：起真的 `bin/zhiqu.js`，`maxRounds: 3`，`--mode auto`。拿旧的 `execmode.js` 跑，`actual: 0`。
  - 第一版判据没写 `--mode auto`，新实现上也是 0：exec 默认是只读的 plan 档，plan 档不做清单推回，那句「做完了」就是真结论。这不是 bug，判据补上 `--mode auto` 后才走到计划里说的那条路，判据的注释里写明了。
- 老判据 `direct.test.js` 的 Anthropic 那条原来断言 `finishReason === 'tool_use'`（原样透传），改成 `'tool_calls'`。src 里没有别处依赖 Anthropic 的原词（grep 过）。
- 扰动：去掉 `tool_use` 那行映射，红 2 条（新判据和老判据）；去掉 `max_tokens` 那行，红 2 条（两条新判据）；换回旧的 `execmode.js`，红 1 条。都恢复了，`cmp` 对过。
- 暴力测试（起真的 `zhiqu exec`）：
  - `maxRounds = 1`、带 `-o`、stdin 输入、`--output-schema --json`，都是退出码 3，stdout 为空，`-o` 的文件没写出来；
  - schema 那条在用完轮数时不再多调一次模型去重写（2 次请求）；
  - 用完之后 `exec resume <id> "继续"` 接着做完，退出码 0；
  - 对照组（`maxRounds = 5`）照常是 0。

  没有新发现。
- `review` 走只读档、没有清单推回，轮数用完后照样由 schema 重写收结论，这一轮没动它。
- README 和 `docs/notes/cli.md` 写上了 exec 的退出码（3 轮数用完）。
- 全量 `npm test`：809 / 786 过 / 1 失败 / 22 跳。失败的仍是「真 Chrome」（环境）；比上一轮多的 3 条是本轮新加的。
