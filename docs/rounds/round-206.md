# 第二百零六轮（2026-12-01）：上下文超长时先压缩，再重试

`docs/harness-upgrade-plan.md` H4（M）。

## 计划

原来压缩只按估算提前触发，`src/` 下一处认「上下文超长」的地方都没有。估算会偏：M7 补了工具表，可供应商自己的分词、图片、中转加的系统提示还是估不到。
供应商一回「上下文超长」，整轮失败；直连还会先把缓存标记退档、带着同样超长的内容重发两次。

1. **认出来**：`http.js` 的 `isContextOverflow(status, text)`，认这些说法：
   - OpenAI 的 `context_length_exceeded` / `maximum context length`；
   - Anthropic 的 `prompt is too long`；
   - DeepSeek / vLLM / 中转常见的 `input too long`、`input length exceeds`、`too many tokens`、`reduce the length of the messages`；
   - 网关转述的「发给模型的内容太长」（`ProviderFailure` 的 413，网关的 error 消息里带着供应商原话，命令行按文字认就行，不动 Java）；
   - 413。

   每分钟 token 的限流（429、`too many tokens per minute`）不算。`ApiError` 加 `contextOverflow`。
   直连在缓存标记退档之前就认，网关在 SSE 的 error 事件和非 200 回包上认。认出来的不按「临时错误」重试同一份请求。
2. **压缩再问**：主循环的那次调用改成 `callModelFitting`：
   - 第一次超长：当场压缩（`compactNow(overflow)`，只留最近一轮原文。估算以为放得下、供应商说放不下，按估算留的那一截也不可信，和换任务时一样留 0）；
   - 压不动或者还超：把最大的几条拿掉（`shedLargest`，最多 8 条）；
   - 一共最多试 3 次（`OVERFLOW_TRIES`），什么都拿不掉、或者试满，照实报错；
   - 每次记 `guard/context_overflow`，作废上一次的实际值（`ctx.actual`），终端说一句。

## 结果

- 新判据 `test/context-overflow.test.js` 7 条：
  - 用一个总返回 false 的 `isContextOverflow` 跑，前 5 条里 4 条红，「别的 400 不走这条路」是不误伤的对照；
  - 后 2 条是扰动时补的（见下）。
- 写实现时的更正：
  - 第一版压缩用了 soft 档留原文的预算（`softKeep`），样本里 20 条历史全被当成「最近的」留着，`summarized: 0`，压缩什么都没压。改成留 0（第 2 点）；
  - 「压了还超」那条第一版样本里的大结果在旧历史里，第一次压缩就压掉了，第二次没东西可拿、直接报错，测不到「拿掉最大那条」。换成这一句里刚读的大文件（在最近一轮里，压缩留着它）才测到。
- 扰动 8 处，第一遍有 3 处没红，各补样本后都红了：
  - **试 3 次的上限**：原样本里第二次就「什么都拿不掉」先停了，上限没被用到。新样本每次请求前往历史里塞一条新的大结果，总有能拿的，上限 99 时红；
  - **`(?! per)` 和「429 不算」两道防护**：第一版只有一个样本（429 + `too many tokens per minute`），两道互相挡住，各去掉一道都不红（判据纪律第 6 条）。各补了一个只有它挡得住的样本：网关转述的限流没有状态码，只有 `(?! per)` 挡得住；429 + `too many tokens`，只有 429 那一道挡得住。
  - 其余：不走 `callModelFitting`、压缩用 soft 档、不拿掉最大那条、不记 guard、直连不认，各红 1 到 2 条。
- 全量 `npm test`：882 条，858 过。跑了 3 遍：
  - 1 遍是 2 失败（「真 Chrome」，加上 `sandbox.test.js`「后台进程随命令结束」30 秒超时）；
  - 2 遍只有「真 Chrome」。
  - 后一条第二百零四轮也出现过：单独跑 5 次都过，HEAD 的干净 worktree 上跑 3 次全量也没失败；当时机器负载约 22。这一轮不碰沙箱和子进程。它在全量里偶发，基线 3 次不够说它是旧问题，照实记下，没能定位。
- 尺子 `ruler-metrics` 8/8 通过。L3（`--window 32000` 下「连续压缩 3 次停下」和报错的次数）要花钱，留到 A/A 那一轮。
