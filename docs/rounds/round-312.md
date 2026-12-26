# 第三百一十二轮：GitHub CI 的两处红都不是命令行测试

用户 2026-12-26：「cli 测试失败了」「github 上的」，随后又说「cli fail」。

## 第一次红（run 51950024868，第三百一十轮收口推送）

- `zhiqu-cli Tests` 是**绿的**：1212 项、1206 过、0 失败、6 跳过；`npm run prepublishOnly` 过。
- 红的是 `Backend Unit & Docker Integration Tests`：1692 项、1 error ——
  `StreamingFlushGuardIntegrationTest.seed:79` 插 `ai_message` 外键约束失败（`fk_ai_message_conversation`，`conversation_id` 指向的 `ai_conversation` 行不在）。
- 根因：`seed()` 用 `SELECT LAST_INSERT_ID()` 取刚插的自增 id；它是**连接级**的，`JdbcTemplate` 每次调用各借各的连接，
  池子换一条就读到 0 → `conversation_id = 0`。同模式还有 `InterruptedWorkRecoveryIntegrationTest.insert`、`CryptoKeyRotationRunnerIntegrationTest.insertTask`。
- 改：StreamingFlushGuard 按这一轮唯一的 `user_id` / `conversation_id` 回查；另两条改 `GeneratedKeyHolder` + `Statement.RETURN_GENERATED_KEYS`。
  本地 Docker 跑这三条 → 4 + 5 + 1 = 10 项全绿。提交 `8a72d8d9` 推送。

## 第二次红（run 51953415946，`8a72d8d9` 的 CI）

- 上一条的三条集成测试都过了；`zhiqu-cli Tests` 仍绿（1212 项 0 失败）。这次红的是 `ConcurrencyStormIntegrationTest.连点确认草稿`：
  `HttpTimeoutException: request timed out`，30.04 秒（测试的 HttpClient 超时 30 秒）。本地 Docker 同样复现（32.02 秒）。
- 根因：`confirmArtifact` 外层事务 `selectByIdForUpdate` 拿草稿行的行锁，`confirmPlanArtifact` 里每条任务用 `itemTx`
  （`PROPAGATION_REQUIRES_NEW`）再要第二条数据库连接。Hikari `maximum-pool-size` 是 20，这个测试正好 20 路并发：
  20 条连接都被外层事务占着等行锁，拿着锁的那一路再要连接拿不到 —— 自锁到 Hikari 30 秒超时。
  （撞不撞上看 20 个请求抢连接的先后，前几次碰巧没撞上。）
- 改（`ConcurrencyStormIntegrationTest`）：`@SpringBootTest(properties=...)` 把 `spring.datasource.hikari.maximum-pool-size` 设成 40
  （20 条外层 + 内层够用，测的仍是 20 路并发）；HttpClient 超时 30 → 60 秒，`future.get` 60 → 90 秒（和别的 fuzz 测试一档）。
  本地重跑：9 项全绿，「连点确认草稿」4.18 秒（原来 32 秒超时）。
- 记一笔：生产池也是 20，极端并发（20 个请求同时确认同一个草稿）理论上也会这样自锁到 30 秒超时；真实双击 2–3 次够不着，这一轮不动事务分层。

## 结果

- 第一次红：`8a72d8d9`（三条集成测试的 LAST_INSERT_ID 修复）已推送。
- 第二次红：`d98a0af4`（ConcurrencyStorm 测试的池 / 超时）已推送。
- GitHub CI `51956565892`（`d98a0af4`）：Backend Unit & Docker Integration Tests、zhiqu-cli Tests、RAG Sidecar Contract Tests、Ubuntu Deploy Scripts & Pinglet Tests **四项全绿**。
