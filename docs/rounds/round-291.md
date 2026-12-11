# 第二百九十一轮：zhiqu 自己扫出来的 4 个 bug + 最后那两处 UI

用户 2026-12-11：给了 zhiqu 自己扫出来的修复计划（4 个 bug），然后说：
「先看 zhiqu 自己找的 bug，再看最后这里的 ui 错误，思考中也一直在显示。然后思考 zhiqu 有没有什么可以改进对其 claude 的地方。」

## 一、zhiqu 自己找到的 4 个 bug（都修了）

### 1（高）目标验收标准每轮重复追加；/resume 后压缩过又丢失

**病根**：`finishPick` 那次改完以后，验收标准改成了走消息（不进系统提示，省缓存前缀）。
但 `announceGoalCriteria` 只看 `ctx.goalSaidNote`（一个内存里的标记），压缩时会把它清掉再重发 ——
于是**每轮都追加一条一样的验收标准**；反过来 `/resume` 时这个标记是 undefined（状态没存进会话记录），
条件不成立，而 `goalBlock` 已经不带 criteria 了 —— 压缩过的会话就彻底看不到验收标准。

**改成**：判「历史里有没有这条」交给 `announceGoalCriteria` 自己看（和任务清单 `todoInHistory` 同一套做法）；
`runTurnBody` 里 `rewrote` 时直接调它，不再手动清标记。
顺带一个变化：验收标准那段（还没定标准时是「开工之前先判断…」）现在**开工前就说一次**，
不再等模型第一次调 goal_update 之后 —— 那条提示本来写的就是「开工之前」。

### 2（中）`zhiqu update` 装不上时读不到 npm 的报错，EACCES 提示永远不出现

安装那一步传的是 `inherit: true`（输出直接进终端），而 `runNpm` 只在 `!inherit` 时挂 stdout/stderr 监听 ——
`install.out` / `install.err` 永远是空的，「全局目录没有写权限、不要替你 sudo」那段提示永远出不来。

**改成**：一律用管道，一边给用户看、一边留在缓冲里（留尾巴，64KB 上限）；失败时用缓冲判断 EACCES。

### 3（中）Windows 上 `zhiqu update` 会把正在运行的自己报成「另一份 zhiqu」

`otherCopiesOnPath` 按 Unix 的软链结构算包目录（`<pkg>/bin/zhiqu` 往上一级）。
Windows 全局 npm 放的是 `<prefix>\zhiqu.cmd`，这么算出来是 prefix 的**父**目录 —— 读不到 package.json，
于是刚更新完就提示「PATH 上还有另一份 zhiqu（版本认不出）」。

**改成**：Windows 下先按 `<dir>\node_modules\zhiqu` 找包目录，找不到再退回原来那套。

### 4（低）/batch 的单元标题带「……」时 worktree 建不起来

分支名要能当 git ref 用：ref 里不能有 `..`、不能以 `.` 结尾、不能以 `.lock` 结尾。
标题「修复登录...」里的中文被换成 `-` 后只剩三个点 → slug 成了 `...` → 分支名含 `..` → git 直接拒绝，
那一件被跳过，只报一行错。

**改成**：`batchSlug` 去掉 `..`、结尾的点、结尾的 `.lock`，空了退回 `unit-N`。

## 二、最后那两处 UI

### 控制字符被转义成字面文本

截图里是 `\x1b[1m[a]\x1b[22m 开始，全自动（auto）` —— ANSI 码被当普通字符打出来了。
**病根**：`approvePlan` 用 `ui.choose` 问「按这个计划开始做吗？」，选项的键（`[a]`）是 `paint.bold` 出来的，
而 `ask()` 会对**整段提示词**做 `termSafe`（模型给的路径里可能有 ESC）—— 自己的粗体码也被转义了。

**改成**：选项里不再带 ANSI（提示词是纯文字；粗体留给别处画）。

### 问用户时「思考中」那行一直转

截图里状态行一直显示「思考中 1223s · 生成 exit_plan_mode 的内容 2.0KB」—— 等用户批准计划的时候它还在转，
看着像卡住了。

**改成**：`ask()` 问用户之前暂停状态行（`pauseThinking`），答完接着转（`resumeThinking`）。

## 三、判据（新增 7 条，5 处扰动都见过红）

| 判据 | 在哪 | 扰动 | 红在哪 |
|---|---|---|---|
| 验收标准只说一遍：连续两轮也不重复追加 | `test/cache-safety.test.js` | 拿掉「历史里已经有就不说」 | 红在「第一轮又追加了一条一样的验收标准」 |
| 压缩掉的验收标准会补发（/resume 接过压缩过的会话） | 同上 | 回到「先把标记清空再重发」 | 红在「压缩掉的验收标准没有补发」 |
| 装不上时能读到 npm 的报错（真跑子进程） | `test/selfupdate.test.js` | 回到「inherit 时不挂监听」 | 红在「没读到 npm 的报错」 |
| Windows 的 npm shim：自己不会被报成另一份 | 同上 | 回到只按软链算 | 红在「自己被报成另一份」 |
| /batch：标题带省略号也能建出 worktree | `test/claude-parity.test.js` | 回到原来的 slug | 红在「这一件被跳过了」 |
| 问用户时「思考中」停下来，答完接着转 | `test/question-ui.test.js` | 不暂停 | 红在「问用户时「思考中」还在转」 |
| 选项里的 [a] 是干净的文字（有色终端里） | 同上 | 选项再带上粗体 ANSI | 红在「控制字符被转义成字面文本了」 |

另改一条老判据：`test/goal.test.js` 里「目标还没有宣告完成」那条原来按下标断言
（验收标准那段现在会占掉前面一条）—— 改成按内容断言，意思不变。

## 四、全量

`npm test` → **1176 项、1153 通过、0 失败、23 跳过**（跳过 23 是环境用例）。

## 五、Claude 对齐还差什么

复查了一遍代码和真终端，差距按「值不值」排在 [`docs/claude-parity-plan.md`](../claude-parity-plan.md) 的
「还能补的」一节里。最该做的一条：**plan 档的审批要变成面板** —— 现在是一行 `[a]/[y]/[n]`，
而 zhiqu 已经有 `ask_user` 那个面板（`src/ui/decision.js`），换过去就是 Claude Code 的审批体验。
其次是 `/rewind`（回到对话的某一轮并改那句话 —— 现在 `/undo` 只能撤文件）。

## 六、没做的

- **没发 npm、没部署后端、桌面应用没重打包、没提交**。
- 后端 `PrivateUploadPathGuard.resolveOwnedFile` 只查最后一段是不是软链（中间目录的软链能绕过去）——
  那是**防御纵深**的缺口（上传的文件名经过消毒，没有直接造出这种软链的入口），要不要一起收紧由用户定，我没动。
