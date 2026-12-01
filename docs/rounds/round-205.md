# 第二百零五轮（2026-12-01）：子 agent 的共享笔记接上工具；授权不回流；写同一个文件说清是谁改的

`docs/harness-upgrade-plan.md` M10（M），连同上一个 agent 2026-11-27 留下、没提交的子 agent 共享内存改动一起做。
用户 2026-12-01 定的：「把这个改动修复也一起加进轮次里」「就是沿着他继续往下做」。

## 上一个 agent 留下的东西（这一轮之前的样子）

`src/subagents.js` +158 行，`test/subagent-shared-memory.test.js` 5 条，`zhiqu-cli/docs/` 下 4 份文档。

- `SharedMemory`：键值存储，带读锁、写锁、访问记录、冲突记录；`SubAgents.sharedMemory`；子 agent 的 ctx 上挂着 `sharedMemory.get / set / unlock / myLocks`。
- 子 agent 的任务提示里加了一句：「你可以用 sharedMemory……`sharedMemory.set(key, value, {lock: true})`……」。
- `/agents` 那一行加冲突标记；另有 `sharedMemoryStatus()`、`coordinationAdvice()`（检查几个 worker 改了同一个文件）。

**问题：模型一样都用不到。**
- 子 agent 只能通过工具做事，可工具表里没有任何共享内存的工具。提示词却叫它调一个 JS 对象的方法，模型会去找一个不存在的工具；
- `coordinationAdvice()`、`sharedMemoryStatus()` 没有调用的地方；
- `/agents` 那一行每显示一次就调 `drainConflicts()`，把全部冲突记录清空，而且只认 `agent:<id>:` 开头的键，标记从来出不来；
- 锁在子 agent 停下后一直不放；读也被写锁挡住；换会话（`/new`）不清空；
- 那 5 条测试只测这个类本身，所以全绿、看着像做成了。附带的总结文档写着「完成时间：2024 年 1 月」，日期不对。

## 计划

沿着它往下做，把它接成真的，再做计划里 M10 的两件：

1. **共享笔记接上工具**：子 agent（worker 和 explorer）多两个工具 `share`（写一条，可 `lock`，可 `unlock`）和 `shared`（给 key 读一条、不给列出全部，说清谁写的、锁没锁）。
   - 走同一份清单：下发的就是能执行的（`agent.js` 的 `kind === 'shared'`）；主 agent 不给，它有 `wait_agent` 拿结论；
   - 提示词改成说工具名；
   - 读不挡（锁是防别人改，不是防别人看）；子 agent 停下时放开它的锁（`releaseAll`）；换会话清空；
   - `/agents` 的标记改成按 agent 记「撞上别人的锁几次」（`bumped`），不随 `drainConflicts` 清掉；
   - `coordinationAdvice()` 接到 `wait_agent` 的结论里：几个 worker 改了同一个文件，主 agent 看得到，并被提醒合并前重读。它原来只看「在跑的」，两个都做完才 wait 时就看不到；改成看在跑的和这一句还没交结论的。
2. **授权不回流**（M10）：worker 原来和主 agent 共用同一个 `allow` 对象，worker 的「写入？」答了 a（本会话都允许），主 agent 之后写也不再问。
   改成子 agent 拿一份副本（`copyAllow`，连同 `mcp` 那个 Set），`send_input` 时按主 agent 现在的重新拷一份。往下照给：主 agent 已经允许的，worker 也不用问。
3. **写同一个文件说清是谁改的**（M10）：各自一份「读过什么」早就挡住了「没读过就盖」，可被别人改过时一律说「可能是用户在编辑器里改的」，模型不知道去找那个 worker。
   `LocalTools` 加 `lastWriters`（路径 → 最后写它的是谁 + 内容哈希），主 agent 和子 agent 共用（子 agent 的 LocalTools 在原型链上）；`childLocal(local, who)` 记下是谁。
   别人改过、磁盘上就是那一版时说「被子 agent worker-1 改过了（它可能还在改，先 wait_agent 或者分开改的范围）」，主 agent 改的说「被主 agent 改过了」；对不上的（真被用户改了）照旧。`write_file` / `edit_file` / `apply_patch` 都记。

## 结果

- 新判据 `test/subagent-isolation.test.js` 11 条，前 7 条实现前 6 条红（第 7 条「真被用户改了照旧」是不误伤的对照）。
  后 4 条是扰动时发现前 7 条照不出来、补上的（见下）。上一个 agent 那 5 条照样通过，没改。
- 写判据时的更正：
  - 「写同一个文件」那条第一版的最后一段，主 agent 在 worker-2 落盘**之前**就读了，被拒才是对的，判据写成「照常能改」是我写错了。改成先断言被拒、说是 worker-2，重读后再改；
  - **第一遍扰动全都没红**：循环里用 `$T` 传三个测试文件，zsh 不分词（CLAUDE.md 判据纪律第 2 条记过），node 拿到一个不存在的文件名。单独跑一处确认会红后，改用数组重跑才算数。
- 扰动 14 处。第一遍里 4 处照不出来，各补一条判据后都红了：
  - `send_input` 不重新拷授权：原来的判据只看派出去时那一份；
  - `apply_patch` 不记是谁写的：原来只测了 `edit_file`；
  - 换会话不清空共享笔记；
  - 读被锁挡住：上一个 agent 的测试和我的判据都没测「锁着照样读得到」。
- 计划外修了一处：`coordinationAdvice()` 没有调用的地方，接进 `wait_agent` 之后，扰动「不接」和「只看在跑的」各红 1 条。
- 上一个 agent 的 4 份文档挪到 `docs/rounds/round-205-leftover/`（原样，没改），不留在 `zhiqu-cli/` 下。
  `zhiqu-cli/package.json` 的 `files` 不含 `docs`，原来也不会进 npm 包，挪走只是为了放在记录经过的地方。
  它的 `harness-upgrade-plan.md` 是另一份英文计划，和 `docs/harness-upgrade-plan.md` 不是一份，以后者为准。
- 动手前把上一个 agent 的改动原样备份在仓库外 `~/Desktop/zhiqu/leftover-subagent-sharedmemory-20261127/`（补丁、测试、4 份文档）。中途按用户的话先还原、又原样恢复回来，`diff` 对过和备份一致。
- 全量 `npm test`：875 / 852 过 / 1 失败 / 22 跳。失败的仍是「真 Chrome」（环境）。
- 这些工具改变的是子 agent 怎么协作，效果要靠真模型的子 agent 题量，这一轮没花钱量。
