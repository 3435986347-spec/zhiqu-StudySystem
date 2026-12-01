# 第二百一十六轮（2026-12-01）：MCP 健壮性

`docs/harness-upgrade-plan.md` L2（S）。用 `test/fixtures/mock-mcp-robust.cjs` 真起 stdio 子进程，不只测 helper。

## 判据与结果

新增 `test/mcp-robustness.test.js` 3 条，旧实现全部先红：
1. `same.name` / `same_name` 清洗后撞名、两个长名字截断后撞名：旧实现 4 个工具只剩 2 个不同的对外名字。现在按原始服务器 / 工具名加稳定 SHA-1 短后缀，总长仍不超过 64，启动时明确报告；逐个调用都到达自己的工具。
2. `crash` 工具让进程以 17 退出：当前调用报错，启动记录仍是 1 次，证明没有自动重放；下一次 `echo` 先重连，启动记录变 2 次。旧实现第二次只报“服务器已经退出”。
3. `flood` 一次写 1.1 MB 且不换行：旧实现等进程退出后只报退出码。现在超过 1 MiB 立即报“单行超过上限”、断开；下一次调用仍能重连。

## 改

- `StdioClient` 同时检查完整行和尚未换行的缓冲，按 UTF-8 字节数限 1 MiB；退出、spawn error、超限都统一收尾并拒绝 pending。
- `McpManager` 把建连 / 初始化 / 列工具收进 `connectEntry`。断线保留上次工具声明，下一次调用共享一个重连 Promise；旧进程的迟到退出事件不会误伤新进程。
- 不自动重试 `tools/call`：进程可能在退出前已经执行了有副作用的操作。
- 请求结束清掉 abort listener；主动 close 不再被当成意外断线。
- HTTP 路径行为不变。

## 验证

新测试 3 / 3；`mcp-compact`、`mcp-server`、`trust` 与新增合计 26 条全部通过。全量回归和后续项目一起跑。
