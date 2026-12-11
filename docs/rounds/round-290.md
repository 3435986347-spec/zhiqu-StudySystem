# 第二百九十轮：/usage 这类只读命令，干活途中也立马出结果

用户 2026-12-11：「还有 /usage 之类的命令也要能够输出之后立马出现，而不是排队」。

## 原来

干活途中敲的 `/` 开头的命令一律排队（`src/ui.js` 那道门只放 `/mode` 过）：
屏幕上先出现「⋯ 排队：/usage」，等这一轮结束才执行、才出结果。

## 改成

- `src/commands.js`：`isImmediateMode` 改名 `isImmediateCommand`，从「只有 /mode」改成**一份只读命令的清单**：
  `/usage` `/context` `/cost` `/status` `/help` `/todos` `/ps` `/diff` `/state` `/skills` `/mcp` `/permissions` `/verbose`
  （`/window`、`/system` 不带参数时也放行 —— 那两个不带参数只是显示）。换档 `/mode` 照旧，带参数也行。
- **带参数的一律不立刻执行**（参数可能改状态）；**要开选择器的也不放**
  （`/model` `/config` `/stop` `/agents` `/resume` `/memory`）—— 正在跑的时候动这些会把这一轮弄乱。
- `src/ui.js`：那道门换成 `isImmediateCommand`。
- `/help` 里那句话跟着改（原来只说 /mode 会马上换档）。

## 判据

`test/cli-surface.test.js` 两处：

- 单元断言：`/usage` `/context` `/cost` `/status` `/todos` `/ps` `/permissions` `/help` → 立刻执行；
  `/model` `/compact` `/clear` `/usage 1m` → 不立刻。
- 真跑一条：harness 跑着时敲 `/todos` → 结果当场出现在屏幕上（「还没有清单」），`ui.queue` 仍是空的；
  敲 `/compact` → 进队列。

**扰动**：把那份只读清单清空 → 两条判据都红（红在「只读命令排队了」）。

## 全量

`npm test` → **1169 项、1145 通过、1 失败、23 跳过**（跳过 23 是环境用例）。
那一条失败还是 `test/windows-direct.test.js` 的 DNS 那条（HEAD 干净副本同样红，与这轮无关）。

## 没做的

- **没发 npm、没部署后端、桌面应用没重打包、没提交** → 你机器上还是 1.4.1，这个改动要等 1.4.2。
- `/diff` 要跑 git、`/usage` 要问服务器用量（`/api/harness/usage`）：都是只读，但会等一下
  （几十到几百毫秒）—— 照样是「立刻执行」，不是「排队」。
- 改状态的命令（/compact、/fork、/clear…）仍然排队：用户没要求改它们的语义。
