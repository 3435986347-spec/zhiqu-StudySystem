# 命令行 zhiqu 的全面审查（2026-12-09）

用户 2026-12-09：「给 zhiqu-cli 进行全方面审查，优化结构，优化页面布局，更加接近 claude code cli，同时开发 skill」。

这一份是**审查结论**（照代码读出来的，不是照感觉）。改动的部分记在
[`docs/rounds/round-274.md`](rounds/round-274.md)，后续要做的事记在
[`docs/claude-parity-plan.md`](claude-parity-plan.md)。

## 怎么查的

- 三个只读审查员分别看一层：终端界面层（`src/ui.js` + `src/render/*`）、循环与会话层
  （`src/agent.js` / `src/session.js` / `src/compact.js` / `src/state.js` 等）、工具与安全层
  （`src/tools/*` / `src/host/*` / `src/execmode.js` / `src/subagents.js` 等）。
- 我自己另外做了：跑基线全量（1087 项，0 失败）、用仓库自带的迷你终端（`test/vt.js`）截真屏幕、
  对改动做扰动（把判据对应的实现改坏，看判据真的会红）。
- **说不清怎么被利用 / 怎么触发的，都不算结论**：下面每一条都带触发条件或文件行号；
  没有实跑验证的，标了「读代码得出」。

## 总体结论

这个命令行**不是「功能少」，是「结构上该分的地方还没分」**：

- 能力面已经很齐（搜索 / 正则 / 补丁 / 后台命令 / 非交互 / 审查 / 子 agent / 压缩 / 目标模式都有，
  和 Codex 的对照表见 [`docs/codex-parity-plan.md`](codex-parity-plan.md)）。
- 界面层是**一个大对象**：`src/ui.js` 一个类 123 个方法、1988 行，输入、菜单、选择器、决策面板、
  详情页、后台任务、状态行全在里面，改一处要在一处之外的地方找它的邻居。
- 几处**边界说法和实际行为对不上**，而且都是「说给模型 / 用户听的那一句」对不上。

**没有 P0。** 没有发现会让模型不经确认把文件写到工作区外、或直接拿到任意代码执行的路径。

## 问题清单

### P1

#### P1-1　确认提问的提示词不做控制字符转义（**这一轮已修**）

- **位置**：`src/ui.js` 的 `ask(prompt)`（原来直接把 prompt 塞进 `live.question` 和
  `rl.setPrompt`），来源是 `src/agent.js` 里「写入 ${prep.rel}？」这类提示 —— 路径是模型给的。
- **机制**：仓库里早就有 `termSafe` 这道防线，但它只盖住 `note/warn/error/step/result/diff`；
  确认框是漏网的洞。一个叫 `\u001b[2J.js` 的文件会**清一次屏**，`\u001b]0;…\u0007` 改窗口标题。
- **触发**：`ui.ask('写入 src/\u001b[2Jevil.js？[y/n] ')` → 裸的 `ESC[2J` 原样进终端。
- **修法**：`ask()` 入口做一次 `termSafe(prompt)`；判据加进 `test/odd-files.test.js` 原来那条
  「不许带原样的控制字符」里。**这一轮已修**（见 round-274）。

#### P1-2　目标块被拼进系统提示 → 改一个字就废掉全部前缀缓存

- **位置**：`src/agent.js:312`（`const pinned = [goalBlock(ctx.goal, …), requestBlock(ctx)]`）+
  `src/goal.js:142/147/152`（`goal_update` 能改 `criteria` / `status`）。
- **机制**：系统提示是每次请求的 `messages[0]`，**改一个字 = 从第 0 个 token 起缓存全废**。
  档位和日期守住了这条规矩（变了走 `announceEnvChange` 追加一条消息），**目标没守住**。
- **实测**：审查员量过 —— `systemText()` 在 `progress` 后从 744 字变成 608 字、`achieved` 后 261 字，
  前缀逐字节不同。
- **为什么要紧**：这正是维护者最在意的那条不变式。目标模式下一轮里模型定一次验收标准，
  前面所有轮次的缓存全部归零。
- **修法**：目标块从系统提示里搬出来，改成可追加的消息（像 `announceEnvChange` 那样）。
  判据：`test/cache-usage.test.js` 那条「系统提示一个字都不改」上加一个 goal 变体。

#### P1-3　`slimThinking` 原地改已发过的历史，且不落记录

- **位置**：`src/agent.js:2166` → `src/agent.js:1078`（`messages[i] = {…}`）。
- **机制**：三个后果 —— ①缓存从那条起全废（注释自己承认）；②**没有 `recordRewrite`**，
  于是 `ctx.messages` 是短版、`.zhiqu/sessions/<id>.jsonl` 是原版，`catchUp` 整份重读时
  **把改写回滚**；③`ctx.actual` 没作废，`usedTokens` 继续用改之前的数 → 永久高估 → 过早压缩。
- **为什么要紧**：这是缓存前缀不变式上唯一一个**既断缓存、又让内存和落盘分叉**的地方；
  而且 `SLIM_THRESHOLD = 0.5` 触发得很早（没有 `clearStale` 那样的收益门）。
- **修法**：改完立刻 `recordRewrite`；作废 `ctx.actual`；加收益门；更彻底是别改历史，
  在**请求体**上裁。

#### P1-4　第二次连续空回复把空 assistant 消息写进历史和会话记录

- **位置**：`src/agent.js:2232-2241`。第一次空回复被推回且不记录，**第二次落到 `record(ctx, message)`**。
- **为什么要紧**：`{role:'assistant', content:''}` 进 `ctx.messages` 和会话文件；
  下一次 `/resume` 重放出来就把它带进下一次请求 → 变成一个**持久**的坏消息。
  判据 `test/empty-and-forgotten.test.js:39` 只断言了请求次数，没断言历史里没有空 assistant。
- **修法**：`record` 之前加一道不记录空 assistant；判据补上「两次空回复之后历史和存档里都没有空 assistant」。

#### P1-5　无沙箱机器上，`run_command` + 行内代码 = 读工作区外的任何文件

- **位置**：`src/tools/execrules.js:53`（行内代码整条跳过检查）、`src/tools/exec.js:91`、
  `src/agent.js:203-207`（没有沙箱就只给 `run_command`）。
- **机制**：绝对路径检查只看**参数本身**；行内代码是一整个参数，路径藏在字符串里扫不到。
  `python` / `node` 在白名单里。
- **触发**：`run_command { command:"python", args:["-c","print(open('/home/alice/.ssh/id_rsa').read())"] }`
  → 内容进模型上下文，并被写进 `.zhiqu/sessions/<id>.jsonl`。等价于把私钥抄送给模型服务。
- **这一轮我自己核过**（`src/tools/execrules.js:53`）：`if (!inlineCode && INLINE_CODE_FLAGS.has(flag))` ——
  行内代码那一档把整条检查跳过了；绝对路径检查（`:58`）只看**参数本身的首字符**，
  而路径藏在代码字符串里（`print(open('/home/…')` 的参数以 `p` 开头）→ 检查不到。**结论成立。**
- **修法**：(a) 无系统沙箱时不给 `python`/`node`/`npm` 这类可执行任意代码的命令；
  (b) 行内代码参数再做一遍内容扫描；(c) 无沙箱档整体改成草稿 + 人工确认。

#### P1-6　Windows 子进程继承真实 `USERPROFILE`，家目录直接可读

- **位置**：`src/tools/exec.js:91`（把真实的 `USERPROFILE` 传进子进程）。
- **机制**：POSIX 上 `HOME` 被设成空的临时目录，Windows 上 `expanduser('~')` 用的是 `USERPROFILE`，
  那层保护在 Windows 上等于没有。沙箱那一份设对了（`src/tools/sandbox.js:465-470`）。
- **修法**：Windows 分支里 `USERPROFILE` / `APPDATA` 也换成 `privateDir`，与沙箱一致。

#### P1-7　打开选择器 / 决策面板会擦坏输入框，框顶被劈成两行

- **位置**：`src/ui.js` 的 `usesComposer()`（`this.picker || this.decision` 时返回 false）、
  `eraseLive()`（正是用 `usesComposer()` 决定「输入框上边框算不算一行」）、`pick()` /
  `decideNow()`（先设 `this.picker` / `this.decision` 再擦）、`finishPick()`。
- **机制**：两条，互相独立。
  ①**少擦一行**：面板一开，`usesComposer()` 变 false，擦除就少算输入框上边框那一行 ——
  框的 `╭` 永远留在屏幕上，面板内容从破了的框里溢出来。
  ②**画在了错的位置**：`finishPick` 用 `setLine`（走 `rl.write`，readline 会把旧提示符
  「请选择 › 」重画在光标处），紧接着画的框顶就从行中间开始。
- **实测**（走真实 `slash()` 路径，composer 开着、agent 正在干活）：面板开着时屏幕上只剩一条 `╭`、
  没有 `╰`；选完之后框顶被劈成两行，还多出一个重复的上边框。
- **为什么重要**：`/mode`（不带参数）在干活时打开档位选择器，是用户最常敲的命令之一；
  `ask_user` 决策面板每次模型要你拍板都会触发。屏幕碎掉之后一直是这样，用户会以为终端坏了。
- **这一轮试过怎么修，没修成**：把「框占几行」和「现在画不画框」分成两个判断
  （`composerRows()`），改完**多擦了一行**，把上面一条永久输出擦掉了 —— 决策面板那条判据当场变红，
  于是**回退了**。这一轮只把抄了四遍的那个表达式收成一处（`composerRows()`，行为不变），
  真正的修法留给计划第 2 步。
- **修法**（下一步）：浮层画在输入框**上面**、输入框保持完整 —— Claude Code 就是这么做的
  （见 `docs/claude-parity-plan.md` 第 2 步）；`finishPick` 改用 `setLineQuiet`
  （`finishDecision` 已经这么用了，这条路没跟上）。

### P2

#### P2-1　`.git` / `.zhiqu` 的保护只看路径第一段

- **位置**：`src/tools/local.js:1035-1037`（`realRelative(...).split('/')[0]`）、
  `src/tools/sandbox.js:32/150-152/186-192`（同样的问题）。
- **触发**：`sub/.git/hooks/pre-commit` —— 嵌套仓库 / submodule 的真 hook 位置。
  写进去后，**下次 `git commit` 在沙箱外、以用户全部权限执行** = 一次延迟提权。
- **修法**：改成**逐段**检查（路径里任何一段是 `.git` / `.zhiqu` 就拒），沙箱那一份同样。

#### P2-2　bwrap 沙箱不挡真实 HOME；`--sandbox-network local` 在 bwrap 下等于「能联网」

- **位置**：`src/tools/sandbox.js:162`（`bwrapArgs` 不收 `home`）、`:169-170`（靠把 `/home`、
  `/root` 换成 tmpfs 这个约定）、`:164-165`（`local` 也 `--share-net`）vs `:515`（一律说「只能连本机」）。
- **为什么要紧**：**说给模型和用户听的那句边界说明和实际行为对不上** —— 沙箱里 `curl https://…`
  通得了，而模型被告知「只能连本机」。
- **修法**：`home` 传进 `bwrapArgs` 单独挡；`describeBoundary` 分平台说。

#### P2-3　「`run_command` 不许 rm」只按命令名守，行内代码能删且不进回收站

- **位置**：`src/tools/local.js:1373-1374`、`src/tools/execrules.js:86`。
- **触发**：`python -c "import shutil; shutil.rmtree('…')"`。
- **修法**：行内代码里的删除调用也照「挪进回收站」处理，或直接拒绝。

#### P2-4　界面层的几何表达式抄了四份，其中一份语义是错的

- **位置**：`1 + (this.composerDirty ? this.rl.getCursorPos().rows : 0)` 出现在
  `eraseLive` / `refreshComposer` / `onClick` / `rowsAboveCursorFrom` 四处。
- **机制**：`onClick` 给 `hitLogIndex` 的 `liveAbove` 少算了输入框上边框那一行，
  而 `rowsAboveCursorFrom` 多算了 → **开着输入框时点日志会点错一行**。
- **另外**：同一个决策在终端（`finishDecision`）和给模型（`src/decisions.js:113`）排版成两个样子；
  「一句话摘要」有两套阈值（`briefInput` 按字数、`aboveLines` 里的 `brief` 按另一套）；
  截断 / 补空格 / 剥 ANSI 各有四到五份实现，边界条件还不一样。
- **这一轮已做一部分**：截断与剥 ANSI 收进 `src/render/term.js` 的 `fitText` / `stripAnsi`；
  四个模块共用 `src/ui/constants.js`。

#### P2-5　两套规则没有真正共用同一份事实

- **位置**：`conformance/workspace-rules.json` 的 `extensions` 只有 39 项，
  生产默认是 72 项（`src/tools/guard.js:18-31`）；两个一致性用例
  （`zhiqu-cli/test/conformance.test.js:32`、`zhiqu-backend/.../WorkspaceRulesConformanceTest.java:72`）
  都拿**文件里的列表**去造 guard → 改生产白名单不会让共用用例变红。
- **另外**：命令行独有的两处放开（行内代码、`git status/diff/log` 只读，
  `src/tools/execrules.js:90-100` 的 `checkLocalCommand`）**在共用文件里一条都没有，也没有任何用例钉它**。
- **修法**：共用文件改成「生产白名单 + 命令行额外放开」的完整表达，两边都从它构造；
  给 `checkLocalCommand` 补用例。

#### P2-6　断线重试有两个洞

- **位置**：`src/api.js:197` / `src/direct.js:199`（`reasoning` 事件也算「实质输出」）、
  `src/agent.js:613-617`（流正常结束但没有 `done` → 抛**普通 `Error`**，`callModel` 只认 `ApiError` → 一次都不重试）。
- **为什么要紧**：开着思考的模型吐了 30 秒思考、连接被重置 → 用户一个字没看到，整轮直接失败；
  另一种是模型流被 LB 掐断（干净 EOF、没有 `done`）→ 一次都不重试。
- **修法**：`substantive` 拆成 `userVisible`（delta / tool_call）和 `serverSaidSomething`（计费用）；
  没收到 `done` 时抛 `ApiError(…, { retryable: true })`。

#### P2-7　存档里步骤脱敏了、回答文本没脱敏

- **位置**：`src/steps.js:178-204`（`redact`）vs `src/agent.js:2563-2578`（`archiveTurn`）。
- **机制**：`steps.js:180` 写得很清楚「只改步骤里的这一份」，
  但 `archiveTurn` 组装的 `result.finalText` **没走 `redact`**。
- **修法**：`archiveTurn` 的回答文本也过一遍 `redact`。

#### P2-8　token 记账的共享样例覆盖面不够

- **位置**：`zhiqu-cli/test/fixtures/token-estimate.json` 只覆盖 5 种形状
  （纯字符串 3 种 + 图 2 种）。
- **为什么要紧**：两份抄写（`src/compact.js:71-83` 与 `src/context-usage.js:34-47`）最容易漂的
  恰恰是 `reasoning_content` / `tool_calls` / `image_ref` / 非字符串 content —— **样例里没有**。

### P3

- `note/warn/error` 的前缀符号（`·` `!` `✗`）和 Claude Code 的语汇不一致：
  Claude Code 只给**工具活动**打点，模型的回答是干净的一段。
- `src/commands.js:43-52` 的 `slashHelp` 按**字符数**对齐，不是显示宽度（现在碰巧对，
  加一条中文参数就错位）。
- `src/ui.js` 的 `onClick` 命中公式与 `eraseLive` 不一致（见 P2-4）。

## 安全边界核对表

| 边界 | 结论 | 证据 |
|---|---|---|
| 写路径不逃出工作区 | **成立** | 绝对路径一律拒 `guard.js:63`、末段软链拒 `:105`、中间软链按 realpath 解开逐段比 `:68-76`；判据 `test/local-tools.test.js:259/362` |
| `.git`/`.zhiqu` 不许模型写 | **只成立一半** | 只看路径第一段（`local.js:1035-1037`）→ P2-1 |
| 无沙箱时家目录读不到 | **不成立** | 行内代码绕过参数检查（`execrules.js:53`）+ Windows 传真实 `USERPROFILE`（`exec.js:91`）→ P1-5 / P1-6 |
| 有沙箱时家目录读不到 | **半成立** | 靠 `/home`、`/root` 的目录名约定（`sandbox.js:169-170`）→ P2-2 |
| `--sandbox-network local` = 只能连本机 | **不成立（bwrap 下）** | `sandbox.js:164-165` vs `:515` → P2-2 |
| `delete_file` 三条语义 | **成立** | 读过或写过 `local.js:1342`、改过就拒 `:1344`、挪进回收站 `:1355-1357` |
| `run_command` 不许 rm | **只按命令名** | 行内代码能 `rmtree` → P2-3 |
| 补丁全有或全无 | **成立** | `local.js:1195-1265`、`:1288-1325` |
| `old_string` 多处就拒 | **成立** | `patch.js:188`、`edit.js:151` |
| 缺 `new_string` 拒 | **成立** | `edit.js:127` |
| 子 agent 不收 steer | **成立** | `subagents.js:492-520`；判据 `test/steer.test.js:139` |
| 子 agent 深度 1 | **成立** | `agent.js:953-957` |
| 令牌不进子进程环境 | **成立** | `exec.js:82`；`~/.zhiqu/config.json` 0600；项目 `settings.json` 里的 token 被丢弃（`config.js:136-139`） |

## 这一轮动了什么

见 [`docs/rounds/round-274.md](rounds/round-274.md)。摘要：

- **审查报告**（本文件）；**计划** [`docs/claude-parity-plan.md`](claude-parity-plan.md)。
- **结构**：`src/ui.js` 1988 行 → 991 行，拆成 `src/ui/` 下八个按职责分的模块
  （输入 / 菜单 / 选择器 / 决策面板 / 详情页 / 命令 / 任务与状态行 / 输入框），
  `src/ui.js` 仍是同一个类、对外一个字段一个方法都没变。
- **页面布局**：欢迎框的字照 Claude Code 排（是谁 / 在哪 / 能干什么；像素画留着，用户 2026-12-10 定的）；
  窄终端里路径按 `/` 断、不再断成「/Users/hmz/De」+「veloper/zhiqu」；
  **新增底部状态行**（档位 / 模型 / 上下文占用），一直贴在输入框下面。
- **修了一个真 bug**：确认提问的提示词现在做控制字符转义。
- **skill**：内置 8 个 → 12 个（新增 `run` / `verify` / `simplify` / `doctor`）。
- **新增判据**：`test/ui-modules.test.js`（搬代码最容易出的错：用了没 import 的名字）。
