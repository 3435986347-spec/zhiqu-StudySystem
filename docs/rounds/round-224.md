# 第二百二十四轮：本机模型网关（AIS Switch）、决策面板收起错行、Ctrl+O 一起展开；命令行 1.0.1，桌面版号 1.7.0

2026-12-02。

## 用户要的

1. 回答完结构化决策后屏幕上出现 `│ › ╭────` 和错位的 `⎿`（截图里 `已提交` 的第一个字被步骤点盖掉）。
2. 长命令后面的「▸」点了没反应、也看不出能不能收回去（第 1.0.0 版鼠标上报默认关了，点击展开改成 Ctrl+O，但界面上没说）。用户选了保持 Ctrl+O、鼠标留给终端复制。
3. 把 AIS Switch（公司里 CC Switch 魔改的本机模型代理，`127.0.0.1:15721`）接进 zhiqu。用户的说法：「为什么不能像其他 agent 一样，自动能够选择一个模型，里面包含 llm gateway 字样 —— AIS 就是 CC Switch 魔改的，当然只在本机生效」。
4. 版本：命令行 1.0.1、桌面应用 1.7.0，提交并推送。

## 做了什么

### 决策面板收起时多画一个输入框（老问题，1.0.0 之前就有）

逐字节看 `finishDecision`：干活时 `writeNow(摘要)` 已经「擦掉 → 写摘要 → 重画活动区（含输入框）」一次，后面又无条件 `drawLive()` 一次，第二个输入框从光标处（输入行里）开始画，屏幕比记的多一行，之后的 `⎿`、步骤点的重画全都错一行。改成活动区还没画时才画；恢复草稿改用 `setLineQuiet`（只换 `rl.line`，不让 readline 在光标处补画提示符）。打开面板那一处的 `setLine('')` 没动：试过一起换，后面的擦除依赖它留下的行数，换了反而更乱。

### 光标上方行数少数了输入框的上边框

`rowsAboveCursorFrom` 在输入框开着时少数一行（和 `eraseLive` 的数法不一致），Ctrl+O / 点击展开时从下一行开始擦，旧的命令行留在屏幕上。改成同一种数法。步骤点的原地重画也靠它。

### Ctrl+O

- 屏幕上还看得见的长命令一起展开 / 收起（跟着最近那一条的状态），滚出屏幕的不动。
- 折起的行尾写「▸ Ctrl+O 展开」、展开后标题写「▾ Ctrl+O 收起」（灰色）；窄终端放不下就只留箭头。

### 本机模型网关（`src/local-gateway.js`，`direct.js` 加 Responses 协议）

CC Switch 这类工具不认识 zhiqu，它做的是把供应商写进各家 agent 自己的配置。这台机器上 AIS 给 Codex 写的是 `~/.codex/config.toml`：`model_provider = "custom"` → `[model_providers.custom]`，`base_url = "http://127.0.0.1:15721/codex/v1"`、`wire_api = "responses"`，外加一份模型目录 `ais-switch-model-catalog.json`（显示名、窗口、思考档位）。

- 启动时照着读这一份（只读，不写别人的配置）：**地址必须是本机回环**（127.0.0.1 / localhost / ::1）才认，只在本机生效；列模型 3 秒超时，拿不到就当没有，不挡开工。`ZHIQU_LOCAL_GATEWAY=off` 关掉。跑测试（`NODE_TEST_CONTEXT`）时默认不碰这台电脑真的 `~/.codex` 和 127.0.0.1。
- 模型进 `/model`，和服务器上的列在一起：`deepseek-v4-pro (LLM Gateway) · 本机`。默认模型不变。选本机的就给一个 `DirectModel(protocol: 'responses')`，请求从这台电脑直接发；选回服务器的就走网关。登录、存档、远程工具照旧，密钥不上传。`--model local:<id>` 也认。启动页下面说一句「本机网关「AIS Switch Proxy」：27 个模型」。
- Responses 协议：system → `instructions`；助手的话 → `output_text`；`tool_calls` → `function_call`；工具结果 → `function_call_output`；`store: false`。思考档位取这个模型目录里认的最近一档（deepseek-v4-pro 只认 high / xhigh）。推理项（`reasoning`）记下来、只回给同一个模型（DeepSeek 带工具调用的思考不回传会被拒）。流里的 `output_text.delta` / `reasoning_text.delta` / `output_item.*` / `function_call_arguments.delta` / `completed`（用量含缓存命中）翻成服务器那套事件；`incomplete` + `max_output_tokens` 认成 `length`。
- `/window` 对本机模型只改这次进程里的；子 agent 接活时跟着主 agent 的 `modelClient` 换（原来只跟 `model`）。
- 用户先前说过的「多供应商配置页 / 网页和桌面的模型设置」这一轮没做：用户随后改成「像其他 agent 一样自动认」，配置只存在本机（用户定的「只存在本机」「只在本机代码助手里用」）。

### 为什么不用 `~/.claude/settings.json`

AIS 也给 Claude Code 写了 `ANTHROPIC_BASE_URL=http://127.0.0.1:15721`，但那条路（`/v1/messages`）只认 `claude-*` 的角色名，`llm-gateway--deepseek-v4-pro` 这类直接 400；Codex 那条路（`/codex/v1`）27 个模型都认。实测见下。

## 验证

- 真 AIS（本机 127.0.0.1:15721）：`/codex/v1/models` 27 个模型、280ms；`llm-gateway--deepseek-v4-pro`、`llm-gateway--gpt-6.2-sol` 工具调用 → 回传结果 → 回答两轮都通（DeepSeek 的推理回传成功）；`llm-gateway--glm-5.3` 是网关上游 HTTP 405（AIS 那边的问题，原样报出）。其余 24 个没逐个试。
- 真命令行：`zhiqu exec --ephemeral --model local:llm-gateway--gpt-6.2-sol "用 read_file 读 a.txt…"`（deepseek-v4-pro 同样），都调用了 read_file、答对、退出码 0。真 Terminal.app 截图：启动框下面有本机网关那句。`/model` 选择器没截到（这边没有给终端发按键的权限），由判据覆盖。
- `test/local-gateway.test.js` 10 条：替身照 AIS 真回的 Responses 流写。扰动四处（去掉回环检查、去掉取最近档位、去掉推理回放、换模型不换 client）各自变红，恢复全绿。
- `cli-surface.test.js` 新增：决策（含其他输入）后只剩一个输入框、摘要 / ⎿ / 步骤点各在自己那一行（恢复第二次 `drawLive` 会红）；输入框开着时 Ctrl+O 不留旧行（去掉上边框那一行会红）；Ctrl+O 一起展开 / 收起、行尾提示。
- 全量 `npm test`：1013 条，990 过、22 跳、1 失败 —— `page-report.test.js` 的真 Chrome 那一条，改动之前就失败（环境原因，见第一百九十四轮起的记录）。

## 版本

- 命令行 `zhiqu-cli/package.json` 1.0.0 → **1.0.1**，`check-release` 通过。**没有 npm publish。**
- 桌面应用 **1.7.0**：`package-macos-native.sh` / `package-windows-native.ps1` 的默认版本号、README 的示例、`WindowsDesktopShellTest` 找的产物名改成 1.7.0。**这一轮没有打包、没有上传到服务器**；打包时带进去的命令行是 1.0.1。桌面应用里的本机代码助手要把本机模型列到页面的模型选择里，还要外壳把清单交给页面 —— 留给下一轮。

## 已知问题

- `CLAUDE.md` 已经 210 行，超过 `ClaudeMdTest` 的 200 行上限（第二百一十四到二百二十三轮每轮一行造成的，这一轮之前就超）。这一轮把记录接在最后一行后面，没有再加行；压回 200 行留给单独一轮。
