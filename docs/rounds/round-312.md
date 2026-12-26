# 第三百一十二轮：GitHub CI 红在 StreamingFlushGuardIntegrationTest.seed —— LAST_INSERT_ID 是连接级的

用户 2026-12-26：「cli 测试失败了」「github 上的」。查 GitHub Actions（run 51950024868，第三百一十轮收口的推送）：

- `zhiqu-cli Tests` 是**绿的**：1212 项、1206 过、0 失败、6 跳过（runner 上没系统沙箱那几条）；`npm run prepublishOnly` 也过。
- 红的是 `Backend Unit & Docker Integration Tests`：1692 项、1 error ——
  `StreamingFlushGuardIntegrationTest.seed:79` 插 `ai_message` 时外键约束失败（`fk_ai_message_conversation`，`conversation_id` 指向的 `ai_conversation` 行不在）。

## 根因

`seed()` 插完 `ai_conversation` 用 `SELECT LAST_INSERT_ID()` 拿自增 id。`LAST_INSERT_ID()` 是**连接级**的：
`JdbcTemplate` 的每次调用各借各的连接，连接池换一条连接再查就得到 0，`conversation_id = 0` → 外键失败。
同一模式还有 `InterruptedWorkRecoveryIntegrationTest.insert`、`CryptoKeyRotationRunnerIntegrationTest.insertTask`（迟早同样红）。

## 改了什么

- `StreamingFlushGuardIntegrationTest.seed`：按这一轮唯一的 `user_id` 回查 conversation id、按 `conversation_id` 回查 message id，不再用 `LAST_INSERT_ID()`。
- `InterruptedWorkRecoveryIntegrationTest.insert`、`CryptoKeyRotationRunnerIntegrationTest.insertTask`：改用 `GeneratedKeyHolder` +
  `Statement.RETURN_GENERATED_KEYS`，自增键跟同一条语句一起回来，不依赖下一次调用借到同一个连接。

## 验过

- 本地 Docker：`mvn -o test -Dtest=StreamingFlushGuardIntegrationTest,InterruptedWorkRecoveryIntegrationTest,CryptoKeyRotationRunnerIntegrationTest`
  → 4 + 5 + 1 = 10 项全绿。
- 推送后 GitHub CI 重跑（结果见下）。

## 结果

- 提交并推送 origin/master；GitHub CI 结果待补。
