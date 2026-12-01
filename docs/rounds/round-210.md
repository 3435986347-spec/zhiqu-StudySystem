# 第二百一十轮（2026-12-01）：「可观测证据」改由 harness 认

`docs/harness-upgrade-plan.md` M4（M）。用户 2026-12-01 定了：命令和截图类证据都要 harness 亲眼见过。

## 计划

原来 `canClaimAchieved` 拿 `OBSERVABLE` 正则去匹配验收标准或证据的**文字**：写一句「npm test 通过，0 报错」就算可观测，`78b460f` 改测试用的正是这种文字。
`node server.js` 也能匹配上，`cargo test`、`go test`、`make`、`./gradlew` 却匹配不上。next-plan 的原则是「证据由 harness 产生，模型改不了口」，这里还是模型的口供。

1. **harness 记下见过什么**（`noteObserved`，记在 `goal.observed`）：
   - shell、run_command、收尾检查（`evidencePlan`）跑过的命令和退出码；
   - preview_page 截过的图：有没有亮度格、连拍了几张（`LocalTools.previewPage` 的回包多带一个 `observed`）。
2. **宣告达成时查**（`harnessSaw`）：在核对员通过、标准也写得能核对之后，再看 harness 见过没有：
   - 标准（没有就看证据）里点名的检查命令，要真跑过、退出码 0。按「命令名 + 关键参数」比（`signature`），不要求一字不差：
     `npm test` ≈ `npm run test` ≈ `npm test -- --runInBand`、`pytest x` ≈ `python -m pytest -q x`、`make check` ≠ `make build`；
   - 标准没点名命令、只说了「退出码」：跑过任何一条退出码 0 的就算；
   - 亮度格、报错条数：preview_page 真截过；帧差：连拍过（frames > 1）。

   没见过就推回去（「证据由 harness 记，写进 evidence 的文字不算，把检查真的跑一次」），和核对没过共用 `verifyFailures`，推满 3 次卡住，不另开一条无限循环的路。
3. `OBSERVABLE` 补上 `cargo test`、`go test`、`make <目标>`、`gradlew <任务>`、`dotnet test`。它还管「标准写得能不能核对」（问人那一步）。
4. `observed` 跟着目标整份进会话记录（`recordGoal` 每次追加一行），所以只留最近 `OBSERVED_KEEP`（40）条、每条截到 200 字。

## 结果

- 新判据 `test/observed-evidence.test.js` 13 条：
  - 前 9 条用「总是见过」的占位实现跑，8 条红（收尾检查那条是对照，它本来就走了 harness 的路）；
  - 后 4 条是扰动时补的（见下）。
- **写判据时卡住了一次（175 秒才失败）**：被推回之后 fakeApi 的回复用完，一直重复最后一条「宣告达成」，而 goal 默认不限轮数。新判据都带上 `maxTurns`，样本按「推回 3 次」备够回复。
- **6 条老判据受影响**，都是流程类的判据（核对员、问人、换任务、四条底线），证据用的就是新规矩要拦的口供（「跑了 node snake.js」「npm test 通过，0 报错」）：
  - goal / long-session：新目标开始时给一份 `observed`（`sawSnake`），样本旁写明原因；
  - goal「问人一次」那条改成按用户写下的标准真跑一次 `node --test`；
  - page-report、product-floor、task-switch 各给一份 `observed`，并带上 `maxTurns`；
  - 断言都没动。
- 扰动 16 处。第一遍有 3 处没红，各补了一条判据后都红了：
  - 去掉 `pytest` 的识别：「点名 pytest、跑的是 python -m pytest」那条照样过。认不出时会退回「跑过任何一条退出码 0 的就算」，正好替它挡住了（纪律第 6 条）。补了「点名 pytest，跑的却是 node」；
  - shell 不记：原来的端到端样本只用 run_command（判据里没有沙箱）。补了一条在有沙箱的机器上用 shell 跑的；
  - 截图不记：原来只测了纯函数。补了一条走 preview_page 的端到端，替身照 `previewPage` 真实的回包写（`content` + `observed`），纪律第 9 条；
  - `make` 的目标要对上：第一遍就红。
- 另外 1 处（`observed` 不限条数）是加上限之后补的，红。
- 全量 `npm test`：927 / 904 过 / 1 失败 / 22 跳。失败的是「真 Chrome」（环境），有一遍连它也过了（901 / 0）。
- 影响：goal 模式里宣告达成之前要真跑一次验收里的检查。写了「npm test 通过」却没跑的，会被推回去跑，跑了还不过就卡住，不再判达成。
