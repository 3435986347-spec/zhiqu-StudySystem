# 第二百八十九轮：/mode 选完档位，输入框卡在「请选择」

用户 2026-12-11：「我点击 /mode 选择 plan 然后回车之后输入框就会显示请选择，无法输入其他内容」（附截图）。
（第 288 轮是用户自己发的 1.4.1，这一轮是它之后的一个修复。）

## 病根

`finishPick` 把 `this.picker` 置空了，却**没清 `this.pickerPrompt`**：

- `composerLabel()` → `modalPrompt()` 读的就是 `pickerPrompt`；
- `promptAgain()` 每次重画输入框都拿 `composerLabel()` 当提示词（`src/ui.js:602`）；
- 于是「请选择 ›」被一直当成输入框的提示词 —— 屏幕上写着「请选择」，框的几何也按它算。

决策面板（`ask_user`）是同一个毛病：`finishDecision` 也没清 `decisionPrompt`。

用仓库自带的迷你终端（`test/vt.js`）真跑了一遍：选完之后输入行确实是「请选择 ›」，
打进去的字进了 `rl.line`，但提示词停在「请选择」、框的几何跟着错 —— 看着就像打不了字。

## 改了什么

- `src/ui/picker.js`：`finishPick` 里 `this.picker = null` 之后补一句 `this.setPickerPrompt()`（它顺带把提示词清成 null）。
- `src/ui/decision.js`：`finishDecision` 里同理补 `this.setDecisionPrompt()`。
- `test/ui-modules.test.js`：源码静态扫描之前先**去掉注释**（仓库自己的规矩：源码断言前先剥注释）——
  一句注释里提到 `composerLabel(` 就把这条判据撞红了（假阳性）。改完仍然咬人：去掉一个真 import，照样红。
- `zhiqu-cli/package.json`：1.4.1 → **1.4.2**（1.4.1 已经在 npm 上；这一轮有用户看得见的修复）。

## 判据

新文件 `test/modal-prompt.test.js`（迷你终端里跑真的 Ui，走空闲输入框那条真实路径）：

| 判据 | 扰动 | 红在哪 |
|---|---|---|
| 选择器关掉后：提示词回到「›」，字打进去了 | 去掉「清提示词」那一句 | 红在「选择器关了，提示词还留在那儿」 |
| 决策面板关掉后：提示词同样回到「›」 | 同上（决策那处） | 红在「决策面板关了，提示词还留在那儿」 |

`test/ui-modules.test.js` 改判据后也做了一次扰动（去掉一个真 import）→ 照样红（红在「用了没 import 的名字：termSafe」）。

## 全量

`npm test` → **1169 项、1145 通过、1 失败、23 跳过**（跳过 23 是环境用例）。

那一条失败是 `test/windows-direct.test.js` 的「没有沙箱、联网开着、只读档」：它要真解析一个外网域名，
这台机器上子进程里 DNS 偶发解析不出来 —— 拿 HEAD 的干净副本（`git archive HEAD` 解到 /tmp）对跑，**一模一样地红**，
与这一轮无关（不是这轮改坏的）。

## 没做的

- **没发 npm、没部署后端**：所以你机器上还是 1.4.1，这个修复要等 1.4.2 发出去才有。
- **桌面应用没重打包**（包里那份命令行也是旧的）。
- 没提交。
