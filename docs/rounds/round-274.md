# 第二百七十四轮：命令行全面审查 + 更像 Claude Code（欢迎框、底部状态行、拆 `src/ui.js`、内置 skill 8 → 12）

用户 2026-12-09：「给 zhiqu-cli 进行全方面审查，优化结构，优化页面布局，更加接近 claude code cli，同时开发 skill」。

用户定的节奏（问过）：
- **交付节奏**：审查报告 + 计划文档先出，本轮落**布局**与**skill**。
- **Claude Code 对齐**：视觉与命令两块都要，**视觉先行**。
- **结构重构**：**只拆 `src/ui.js`**，按职责分模块（不动 2762 行的 `agent.js`）。

## 做什么

1. **审查报告**：[`docs/cli-review.md`](../cli-review.md)（三层各派一个只读审查员 + 我自己截屏、跑基线、做扰动）。
2. **计划文档**：[`docs/claude-parity-plan.md`](../claude-parity-plan.md)，一张对照表 + 7 步，一步一轮。
3. **结构**：`src/ui.js` 1988 行 → 991 行，拆成 `src/ui/` 下八个按职责分的模块。
4. **页面布局**：欢迎框的字照 Claude Code 排（像素画留着）；窄终端路径按 `/` 断；**新增底部常驻状态行**。
5. **修一个真 bug**：确认提问的提示词现在做控制字符转义。
6. **skill**：内置 8 个 → 12 个（新增 `run` / `verify` / `simplify` / `doctor`）。

## 结果

### 结构：`src/ui.js` 拆成八个模块

```
src/ui.js            991 行  —— 还是同一个类；对外的字段、方法一个都没变
src/ui/input.js      176 行  一行文字的来去：输入行、粘贴、排队、补充给这一轮
src/ui/menu.js       103 行  输入「/」弹出的命令菜单
src/ui/picker.js     111 行  业务列表选择器（/mode、/resume、/agents…）
src/ui/decision.js   279 行  模型的 ask_user 决策面板
src/ui/detail.js      81 行  Ctrl+O 的命令详情页（备用屏）
src/ui/shell.js      103 行  跑命令的样子（状态机 + 计时）
src/ui/tasks.js       99 行  后台任务条 + 底部状态行
src/ui/composer.js    85 行  铺满终端的输入框
src/ui/constants.js   10 行  几个模块都要用的常量
```

**怎么搬的**：搬走的方法变成**导出的函数**，再用 `Object.assign(Ui.prototype, {...})` 挂回原型 ——
外部拿到的 `Ui` 实例、它的字段、它的方法一个都没变（`src/ui.js` 仍导出 `Ui` / `pixelFrame` / `briefInput`）。

**搬的过程中撞了四次同一个坑**：用了别的模块的名字、但自己没 import（`dumbTerminal` / `monotonic` /
`termSafe` / `commandBody` / `shellDetailLines`）—— 运行���才炸，测试一挂一片（第一次跑全量直接**超时 600 秒**，
因为 `usesComposer()` 里 `dumbTerminal` 未定义 → 输入框整条路坏掉）。
**教训写成了判据**：新增 `test/ui-modules.test.js`（「每个模块用到的库级名字都是自己 import 的」）。
扰动验证过：拿掉 `detail.js` 的 `shellDetailLines` → 红在
`ui/detail.js 用了没 import 的名字：shellDetailLines`，恢复后绿。

**顺带收掉三处重复**（审查报告 P2-4）：截断与剥 ANSI 收进 `src/render/term.js` 的 `fitText` / `stripAnsi`
（原来五个模块各写一份、边界还不一样）；四个模块共用的常量收进 `src/ui/constants.js`；
**「输入框占几行」那个表达式原来抄了四份**（`eraseLive` / `refreshComposer` / `onClick` / `rowsAboveCursorFrom`），
现在只有一处 `composerRows()`（行为逐字不变：输入框不画的时候是 0，和原来的 `usesComposer()` 三元式一样）。

### 页面布局

**欢迎框**：**像素画留在左边**（用户 2026-12-10：「放回去」—— 这是品牌，不能因为「像 Claude Code」就拿掉），
右边一列字改成照 Claude Code 的排法 —— **是谁 / 在哪 / 能干什么**：

```
╭──────────────────────────────────────────────────────────────────────────────╮
│       ▄▄▄███████▄▄                                                           │
│    ▄▄███████████████▄    知趣·象限  zhiqu 1.2.0 · https://zhiqustudy.com     │
│   ████████████████████   cwd: /Users/hmz/Developer/zhiqu-quadrant/           │
│  ██████████████████████  zhiqu-StudySystem                                   │
│ ██████▀▀▀▀    ▀████████  /help 看命令 · /mode 切档位 · /goal 定目标          │
│          ▄▄▄▄▄▄███████▀  /review 审改动                                      │
│          ▀███████████▀   已加载 2 份说明 · 12 个 skill                       │
│            ▀██████▀▀                                                         │
╰──────────────────────────────────────────────────────────────────────────────╯
```

框还是 **10 行**（8 行画 + 上下边框）—— 画是 8 行高，框压不到 6 行去。
窄到放不下画时（右边那列窄到 20 列以下）改成**上下排**：画在上、字在下。
这一轮里像素画一度被拿掉（为了把框压到 6 行），**用户说放回去**，就放回去了。

**窄终端**：路径原来按字断 —— 40 列时碎成 `/Users/hmz/De` + `veloper/zhiqu` + `-quadrant/zhi` +
`qu-StudySyste` + `m`，每段都认不出来。现在按 `/` 后面断（`src/render/banner.js` 的 `wrapPath`），
接起来还是原来那条路径。**框的宽度定死**（原来跟着最长的那一行变，会出现「折行按 36 列算、框只有 31 列」的错位）。

**底部状态行**（Claude Code 那样的 footer）：一直贴在输入框下面，**档位 · 模型 · 上下文占用**。

```
╭──────────────────────────────────────────────────────────────────────────────╮
│ ›                                                                            │
╰──────────────────────────────────────────────────────────────────────────────╯
档位 ask · 模型 deepseek-v4-pro · 上下文 12%
```

档位和模型原来只在开场闪一下（写在欢迎框的 meta 里），现在常驻。
上下文占用用 `contextUsageOf(ctx)`（和 `/usage` 同一个口径），**每 1 秒算一次**（扫描全部历史，不能更频繁）。

### 修的真 bug：确认框的控制字符转义

`Ui.ask(prompt)` 原来把 prompt 原样交给 readline 和终端。**prompt 里的路径是模型给的** ——
一个叫 `\u001b[2J.js` 的文件会**清一次屏**，`\u001b]0;…\u0007` 改窗口标题。
仓库里早就有 `termSafe` 这道防线，但它只盖住 `note/warn/error/step/result/diff`，**确认框是漏网的洞**。
现在两处都补上：`ask()` 入口做一次 `termSafe(prompt)`（提示词），**写回屏幕的那一行**也转义
（用户粘进去的回答同样能带 ESC —— 返回给调用方的仍是原样那一份，只有显示的那一份转义）。

### 内置 skill：8 → 12

新增四个（对照 Claude Code 的 bundled skill 和 zhiqu 自己的工具）：

| skill | 干什么 |
|---|---|
| `run` | 把项目跑起来，并**确认它真的起来了**（跑起来 + 盯住 + 网页就 `preview_page` / `check_page` 看一眼） |
| `verify` | 验证改动真的生效：先写清楚「应该有什么可观察的变化」，再选手段，证据要能重跑 |
| `simplify` | 收掉重复和啰嗦；**一次只收一处**，不许顺手改行为 |
| `doctor` | 体检：登录、模型、沙箱、MCP、skill、说明文件，一头一头给结论 |

常驻的那段（名字 + 描述）现在 **703 字**（上限 2500），还有余量。

### 判据（都见过红）

| 判据 | 扰动 | 红在哪 |
|---|---|---|
| 欢迎框里的像素画 | 把画从框里去掉 | 红在「像素画要在框里」 |
| 路径按 `/` 断 | `wrapPath` 改回按字断 | 红在「断点得在斜杠后面：/Users/hmz/Developer」 |
| 确认框转义 | 拿掉 `prompt = termSafe(prompt)` | 红在「终端输出里有原样的控制字符」 |
| 底部状态行 | `footerLines` 一律返回空 | 红在「底部状态行：一直贴在输入框下面」 |
| 模块 import 齐全 | 拿掉 `detail.js` 的 `shellDetailLines` | 红在「ui/detail.js 用了没 import 的名字：shellDetailLines」 |
| 用户回答里的控制字符要转义 | 写回那一行去掉 `termSafe(line)` | 红在「用户回答里的 ESC[2J 原样进了终端」 |

**全量**：`npm test` → **1093 项、1070 通过、0 失败、23 跳过**（跳过的是环境用例，不是通过）。
开工前基线是 1087 项、0 失败。

- **桌面应用要重打包才到用户手里**（第二轮七十一 / 七十三轮的账）：这一轮改了 `zhiqu-cli/src`
  （`ui.js` 拆了、`banner.js` 改了、`skills/` 多了四个），
  **macOS / Windows 的包里还是旧的**。发布时（第二百七十九轮收口）已重打 macOS 1.9.19、上传；Windows 安装包等要时再打。
- **npm 在第二百七十九轮发布**：`zhiqu@1.3.0` 已发（这一轮当时版本没动，仍是 1.2.0）。
- **审查报告里 P1-7（选择器 / 决策面板把输入框擦坏）试过修，没修成**：把「框占几行」和「现在画不画框」
  分成两个判断之后**多擦了一行**，把上面一条永久输出擦掉了 —— 决策面板那条判据当场变红，于是回退了。
  这一轮只把抄了四遍的表达式收成一处；真正的修法（浮层画在输入框上方）留给计划第 2 步。
- **审查报告里 P1 / P2 的真问题一个都还没修**（除了 P1-1 那条转义）：目标块进系统提示破缓存前缀、
  `slimThinking` 改历史不落记录、空 assistant 进历史、无沙箱时行内代码能读家目录、Windows 传真实
  `USERPROFILE`、`.git` 逐段保护、bwrap 不挡真实 HOME …… 都记在
  [`docs/claude-parity-plan.md`](../claude-parity-plan.md) 的第 6、7 步。
- **真终端跑过一遍**：用 `script` 起一个真 pty，把命令行指到 `test/fixtures/mock-model.cjs` 那个假模型
  （`HOME` 指到临时目录，不碰用户自己的 `~/.zhiqu`），看到的就是欢迎框 + 输入框 +
  **底部状态行 `档位 ask · 模型 mock · 上下文 15%`**。
  **没做的**：狂点、乱序响应、Ctrl+C 中断这一类的暴力测试 —— 这一轮没有真终端那一套。
