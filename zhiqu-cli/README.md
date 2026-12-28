# zhiqu

知趣·象限（[zhiqustudy.com](https://zhiqustudy.com)）的命令行 coding agent。**循环和工具跑在你的电脑上**（读、搜、改文件、跑命令都在本机的工作区里），
**模型、登录和你的数据（任务、知识 Wiki、记忆）在服务器上**（默认情况下模型的 API Key 只存在服务器，命令行拿不到；直连模式例外，密钥在本机）。

不想经过服务器也行：**直连自己的模型**（内网 vLLM、公司网关、任何 OpenAI 兼容或 Anthropic 接口），配一次就不用登录，
见下面[「直连自己的模型」](#直连自己的模型内网也行不用登录)。

## 安装

要 Node.js 18.17 或更新的版本。

```bash
npm install -g zhiqu
```

在国内下得慢的话，换 npmmirror 的源（它会自动同步 npm 上的版本）：

```bash
npm install -g zhiqu --registry=https://registry.npmmirror.com
```

## 第一次用

1. 在 [zhiqustudy.com](https://zhiqustudy.com) 注册账号，在网页「设置 → AI 模型」里加一个模型（填你自己的 API Key，只存在服务器上）。
2. 登录：

   ```bash
   zhiqu login
   ```

   它会打开浏览器、给你一个设备码，确认是你本人之后点「允许」就好 —— 命令行不接触你的密码。
3. 到你的项目目录里开始：

   ```bash
   cd 你的项目
   zhiqu
   ```

默认连的是 `https://zhiqustudy.com`，Mac 上的知趣·象限桌面应用打开的也是它（同一个账号、同一份数据）。
连本机的 Windows 桌面应用（还带着后端）：`zhiqu login --server http://127.0.0.1:47615`；自己部署的服务器同理。

不想注册、也不想让请求经过服务器：跳过上面两步，直接 `zhiqu model set --url … --name …` 连自己的模型，
见[「直连自己的模型」](#直连自己的模型内网也行不用登录)。

## 三档权限

| 档位 | 做什么 | 切换 |
|---|---|---|
| `plan` | 只读、只搜、只出计划；计划交上来，你批准了才开始改 | `/mode plan` 或 `--mode plan` |
| `ask` | 每次写文件先给 diff、每条命令先给你看，问 y / n（`a` = 本会话都允许这一类） | `/mode ask`（默认） |
| `auto` | 写文件、跑命令都不再问，**做完再告诉你**（每一步照样显示） | `/mode auto` |

三档的安全规则一样，`auto` 免的是「问」，不是「规则」：

- **系统沙箱**（macOS 的 Seatbelt、Linux 的 bubblewrap）：命令只能写工作区（`.git`、`.zhiqu` 除外），读不到家目录里的东西；联网默认开（`--sandbox-network off` 全断、`local` 只连本机）。系统服务的 Unix socket（mysql、dbus、Docker 的 `docker.sock` 这些）连不上，联网开着也一样；要给的话在 `~/.zhiqu/config.json` 写 `"sandboxSockets": ["/var/run/docker.sock"]`（只认用户级）。
  没有沙箱的平台（Windows）退回白名单：只能跑认得的命令，不接受行内代码。
- 路径不出工作区（`../`、绝对路径、中间某段是指向外面的软链都拒）；不读 `.env`、`*.pem`、`id_rsa` 这类文件。
- 改一个已存在的文件之前必须先读过它；读过之后被你在编辑器里改了就要重读。
- 子进程拿不到你的环境变量（令牌、云凭据）；超时连同它起的子进程一起杀掉；输出有上限。

需要在几个方案中做决定时，agent 会用 `ask_user` 弹出多问题面板：↑↓ 选择、Enter 记录、←→ 切题，也可以选「其他输入…」。全部回答后移到「提交答案」再按 Enter 才一起提交；推荐项只预高亮，Esc 取消，不会替你默认采用。`zhiqu exec`、无人值守和非交互输入没有这个面板。

## 命令

```
zhiqu                       在当前目录开一段会话
zhiqu -p "帮我写个贪吃蛇"    只跑这一句，打印回答后退出
zhiqu -c                    接着上一段会话
zhiqu --resume [id]         挑一段会话接着做
zhiqu --goal "目标"          一直做到目标达成并核对通过
zhiqu exec "要做的事"        给脚本和 CI 用：stdout 只有结论，默认只读（要写给 --mode auto）；--json、--output-schema、-o；退出码 0 有结论 / 1 失败 / 2 参数不对或档位不允许 / 3 轮数用完 / 4 金额或超时上限 / 130 被中断
zhiqu review [说明]          只读地审查改动，按 P0–P3 列出真问题
zhiqu login [--server URL]  登录（浏览器里确认）；--token zqp_… 用网页里签的个人访问令牌；登录完说一句有没有新版本
zhiqu model                 看模型走服务器网关还是直连；`set` 配直连、`off` 切回服务器（见下面）
zhiqu update                更新到 npm 上的最新版（npm 全局装的才替你装；没权限不替你 sudo）
zhiqu logout | whoami | models | help | --version
zhiqu mcp                   当 MCP 服务器，见下面
```

常用选项：`--mode plan|ask|auto`、`--model <id>`、`--effort instant|medium|high|extra|max`（思考档位）、
`--sandbox-network on|local|off`（沙箱里的命令能不能联网，默认 on；`local` 只能连本机，`off` 全断）。完整的用 `zhiqu help` 看。

CI 可以加 `zhiqu exec "…" --timeout 30s --max-cost 0.5`（也认 `200ms`、`10m`、`1h`，裸数字按秒）。金额开关需要用户级 `~/.zhiqu/config.json` 配 `{"price":{"hit":0.3,"miss":9,"output":27}}`，三个数是每百万 token 的缓存命中、未命中、输出人民币价格；换成你实际模型的价格。没有价格会拒绝启动，项目配置不能替用户定价。达到上限退出 4，JSON 的 `reason` 是 `max_cost` / `timeout`。金额按返回的 token 用量和所配单价估算，不是供应商账单硬上限：在途请求完成后才结算，所以可能略超；主 agent、压缩和子 agent 都计入。

会话里输入 `/` 会弹出命令菜单：`/goal`、`/mode`、`/model`、`/window`、`/ps`、`/stop`、`/resume`、`/new`、`/undo`、`/compact`、
`/init`、`/review`、`/agents`、`/skills`、`/mcp`、`/system`、`/verbose`、`/usage`、`/help`、`/exit`。↑↓ 选、回车执行、Tab 补全、Esc 关掉。
每轮开工前会把可追踪的文件存进 `.zhiqu/snapshots` 的独立 Git 仓库；`/undo` 回到上一轮开始前，连续输入就继续往回。它只恢复文件、不撤会话，也不碰项目自己的 `.git`；本来被 Git 忽略、没进快照的文件不动。
命令里的离散清单也能直接选：`/model` 用 ↑↓ 选模型、←→ 选思考强度，Enter 一次应用；`/mode`、`/resume`、`/agents`、`/stop`、`/memory` 用 ↑↓ 和 Enter。
停止任务或删除笔记会再确认；Esc 不改变任何设置。`/model <id>`、`/effort <档位>` 等旧参数仍兼容，但 `/effort` 不再单列在菜单里。

本地工具：`list_files`、`read_file`、`search`（正则、按文件类型过滤、跳过 `.gitignore` 的）、`write_file`、`edit_file`、
`apply_patch`（一次改多个文件，全成或全不成）、`delete_file`（挪进 `.zhiqu/trash/`，能恢复）、`shell`（在系统沙箱里；
可以放到后台，用 `/ps`、`/stop` 管）。系统里有 `rg` 时，单行 ASCII 字面搜索会批量交给 ripgrep；没有、执行失败或遇到不能保持一致的编码时退回内置扫描。JavaScript 正则、非 ASCII 查询和网页草稿始终走内置扫描，结果排版不变。

命令运行时显示用时和命令摘要。按 **Ctrl+O** 打开命令详情页，查看完整命令、超时和最近几行输出；↑↓ / PageUp / PageDown 翻页，Home / End 到开头或末尾，再按 Ctrl+O 或 Esc 返回原来的对话和输入。支持后台任务时，**Ctrl+B** 把正在跑的 shell 转到后台，进程继续运行，agent 用 `shell_output` 接着读结果，`/ps` 查看、`/stop` 停止。默认保留终端的拖选复制；启动时设 `ZHIQU_MOUSE=1` 可点命令行展开 / 收起。

**子 agent**：说「派两个 agent 分头查」这类话时，它能派子 agent 在单独的上下文里并行做事，做完只交回一段结论 —— explorer 只读（读、搜、跑只读命令），worker 和主 agent 同一档；子 agent 不能再派子 agent。子 agent 也能起后台命令，但只管得了自己起的，它停下之前这些命令会先停掉（要一直跑的 dev server 让主 agent 起）。同时最多 3 个、一句话最多 8 个、一句话里子 agent 一共最多花 200 万 token（到了就全停）。`/agents` 看派过的、选中后看结论（`/agents <编号>` 仍可直接打开）。`~/.zhiqu/config.json` 里 `"agents": false` 关掉，或者 `"agents": { "maxConcurrent": 2 }` 这样调（项目里的 `.zhiqu/settings.json` 调不了，克隆下来的仓库不能替你多花钱）。行尾加 `\` 换行接着输入；Ctrl+C 打断正在做的事；它干活时可以接着打字：回车是**补充给这一轮**（模型跑完当前这条命令、或者这次思考说完就读到，不用等整轮结束；读到时输出里有一行「↳ 补充：…」），Tab 是排到下一轮；这一轮结束时还没读到的自动作为下一句发出，Ctrl+C 停下时连同排队的一起放回输入框。

## 让它自己看页面（预览截图）

写完 HTML 想确认长什么样，可以让它截一张自己看：

```
› 写个 landing.html，然后用 preview_page 看一眼，排版不对就改
```

- 工具名 `preview_page`。`path` 是工作区里的 .html，或这一轮后台命令拉起的 `http://127.0.0.1` / `localhost`。还能按顺序 `click` / `drag` / `key` / `hold` / `wait`。`frames` 取 2–4 时只把帧差数字放进上下文，图仍是最后一张。
- Chrome / Chromium 下，`preview_page` 和 `check_page` 都能先执行 `actions`。例如 `[{"type":"hold","keys":["w"],"ms":1800},{"type":"hold","keys":["w","a","Space"],"ms":300}]` 会持续加速，最后 300 毫秒同时左转和拉手刹。最多 8 个动作，每段长按 1–4 个键、1–5000 毫秒。相邻长按保持共有按键，结束或中断时释放。WebKit 不支持长按。脚本合成的事件和浏览器输入要区分，页面报错采集不可用时计数为未知。
- Chrome 这一轮留着同一个无头进程，回合结束才关，按真实时间画（没有 5 秒虚拟时间）。先试本机 GPU，WebGL 起不来再退回 SwiftShader，结果里按页面里实际读到的渲染器写明用了哪一种。没有 Chrome.app 时，macOS 用系统 WebKit：也能点、能连拍（动作是页面里合成的事件），不能打开本机端口。
- 只读，不改文件；截图超过 8MB 会让它把窗口调小。
- 工具名 `check_page`（可编程检查）：写一段 async JS 在页面里跑，把 `return` 的 JSON 带回来。页面里有 `zq`：`wait` / `waitFor` / `click` / `drag` / `rect` / `text` / `errors` / `raf` / `grab` / `luma` / `diff` / `shimmer`（异步的要 `await`）。读像素由宿主进程截当前画面来算 —— WebGL 画布在页面里读常常是全黑。需要 Chrome / Chromium，系统 WebKit 不支持脚本。
- 截图会存进 `<工作区>/.zhiqu/shots/`（总量上限 40MB）；`view_shot` 按区域裁剪、放大后重看。
- 默认等 90 秒（软件渲染的 3D 慢）；3D 更重就让模型加 `timeout_seconds`，最多 300 秒。
- **3D / WebGL 页面也能截**。没设 `ZHIQU_PREVIEW_GL` 时先试硬件（macOS 是 `metal`，Linux 是 `gl`），失败再用 SwiftShader。想固定一种就设这个环境变量。
- 找不到装好的浏览器时，先找 Playwright 缓存里的 Chromium（macOS 在 `~/Library/Caches/ms-playwright`），再退回系统 WebKit。
- 既没有 Chrome、又编译不了系统 WebKit 时，不下发这个工具；装在别处用 `ZHIQU_CHROME=/path/to/chrome`。
- 为什么不在沙箱里跑：沙箱不给 GUI 服务和家目录，Linux 那边还禁了嵌套命名空间（见 `docs/notes/code-workspace.md`），所以这一步在宿主进程里做。
- 只在终端里的 `zhiqu` 有；桌面应用要重打包，网页 / 桌面后端的代码模式没有这个工具。

## 复杂创作的独立验收

在本机 CLI 的 auto 或 ask 档，直接提出「做一个山西 3D 旅行地图网页，带自动导览和逐站实拍照片」一类需求即可。简短问答、纯计划、只读任务、普通小改、子任务和 `/goal` 沿用各自的流程。识别使用文字规则，遇到含糊请求可能漏判或误判。

- 开工前先查工作区文件清单，视觉任务自动读取包内的 `visual-design`，项目或用户的同名技能不会被自动注入。独立的只读模型请求比较至少两条路线、资料、成本和降级损失，涉及地形时分别考虑真实高程与装饰地形。路线建议不证明资料真实可用。
- 执行后另开无工具、无执行对话的模型请求，只提供需求与验收材料。仍用当前配置的模型，因此独立指上下文隔离。视觉任务会把截图、照片联系表、对应目标与出处交给该模型，另用随机色条检查其是否能看图。无法识图、关键证据不足、核对冲突、交付文件失效时不报完成。色条可降低文本模型猜测通过的概率，无法保证审美或判读准确。预算足够时允许一次修正。
- 页面验收需要本机 Chromium。选择本轮修改且与需求一致的一份 HTML，在临时浏览器分别打开 1280×800 和 390×844 两个视口，检查空白、横向溢出、遮挡与运行错误。验收只放行本地预览站点的 GET 请求，请把必要资源保存在工作区内。动画使用 5 或 7 张真实连续帧筛查静帧和闪烁。任务回放会尝试点击可见的「播放任务回放」「开始回放」等按钮，排除页签，并将动作截图交给核验员。窄屏全幅画布额外检查采样点遮挡比例。自动导览通过可见的「自动导览」「开始导览」等按钮触发，逐站拍照需要可见的「下一站」按钮。结果仅覆盖采样时间和视口，不能证明所有路线都顺畅。
- 参照照片建模时无需展示照片。需要交付的照片使用可见的 `img`，用 `alt` 或 `figcaption` 标出目标，在 `data-source` 或附近的来源链接保留 HTTPS 出处。逐站检查最多采集 32 张，按清单顺序制成联系表核对；目标、出处或图片不足时标记未核实。图片相似不能证明真实拍摄地点、版权或授权情况。
- 地标坐标从页面及实际引用的 JS、JSON 中识别，推荐保留 `{name,lat,lng,geoSource}`，其中来源为实际数据的 HTTPS 链接。**仅 auto 档、网络为 on 且用户明确要求联网查询或显式设置 `--sandbox-network on` 时**，才将最多 30 个中文地标名批量发往中文维基百科 API 查询坐标。禁止联网、私密及离线约束优先。不会向该 API 发送提示全文、坐标、代码或照片。名称完全一致、参考新鲜且能排除已知同源时才支持正面核对；同源、缺来源、歧义或查不到则未知。超过 5 公里的差异按冲突处理。距离只检验数据点，不能验证投影、实际渲染位置或伪造的数据出处。
- 完整后端应用等非视觉任务要求有本轮修改后的测试记录。检查不能把 `echo`、已过期的结果或已知的零测试摘要算通过。

本地会话的 `research` 记录所选方案和预算，`quality` 记录每次结果及证据，分为直接观测 `observed`、独立核对 `verified`、冲突 `conflict`、未知 `unknown`。查看截图可用 `.zhiqu/shots/` 中的对应文件。普通 `-p` 验收不通过返回 2，轮数耗尽返回 3，`exec` 失败返回非零。重新打开会话说「继续」会重新采证。先前显式开启的网络授权不会自动恢复。

`usage` 和 `model_failure` 的 `timing` 区分连接上传、响应头、首个模型输出和流中停顿。上传以本机 socket 写完为界，不能证明服务器已收完。模型首输出初始等 90 秒，依据前次观测或超时调整，最多 180 秒。SSE 心跳不延长首输出或流中语义停顿的时限。临时错误在已有进展、复杂创作执行或首输出超时后，常规重试用完仍可有一次恢复机会，受总等待、取消及轮数限制。只恢复尚无可见输出的模型请求，不重放已执行的工具。

## 执行预算

- 独立命令行默认不限制循环轮数（`maxRounds: 0`），没有网页/桌面代码任务的整轮计时器。可在 `~/.zhiqu/config.json` 或项目 `.zhiqu/settings.json` 设置 `"maxRounds": 120`；已有设置优先于默认值。复杂任务把预研、实施和验收计入同一预算，至少预留一次独立验收。
- 网页和桌面显式代码任务默认 **80 轮 / 10 分钟**；整条网页回答（含前置检索、收尾）留 **15 分钟**。
- macOS 桌面可用 `defaults write com.zhiqu.quadrant maxRounds 120` 调整轮数（1–120），重启应用生效；共用宿主同样接受到 120 轮，不再截到 60。
- 这是整轮预算，不会放宽单条命令的沙箱限制。服务器上每条 `shell` 仍最多 60 秒。
- 预算代码变更需更新对应客户端：网页部署新后端、桌面更新安装包、npm 用户更新到包含变更的版本。仓库源码更新不会让旧安装包自动获得新预算。

## goal 模式

```
/goal 做一个能跑的贪吃蛇，放在 game/ 下，并自己验证
zhiqu --goal "修好所有失败的测试" --mode auto < /dev/null
zhiqu --resume "$SESSION_ID" --goal continue --mode auto < /dev/null
```

执行者用 `goal_update` 申请完成。只有独立核对通过，且本目标的实际工具记录能支持验收标准，才会标为达成。核对有具体缺口时继续修正。收尾测试仍受当前权限和沙箱约束。

| 无人值守退出码 | 含义 |
| --- | --- |
| 0 | 已达成并通过核对 |
| 1 | 执行出错或被中断 |
| 2 | 卡住。连续三次未通过会停止。核对服务不可用或两次结论不可读时标为未核实，保留成果 |
| 3 | 达到配置的目标轮数上限 |

在会话里用 `/goal continue` 接续。重新启动时，把上面的 `$SESSION_ID` 换成会话 ID。接续会保留标准、仍有效的证据和上次核对指出的缺口。重新输入目标即使文字相同也会新建目标。`/goal clear` 放下当前目标。

用 `/goal` 查看状态。新记录会在核对通过后保存时间。旧会话如果只有达成标记，仍保留历史状态，并提示无法确认当时的核对结果。

核对优先看点名的命令、主页面和交互检查。每个目标最多保留 40 条命令和 12 条页面记录，按已跟踪文件的版本判断是否需要重测。常见测试命令可以自动匹配，复杂 shell 组合请拆成单独的检查。视觉创作可按需使用内置 `visual-design` 技能，分开检查关键画面、连续操作和程序报错。

本地用量记录会标注调用阶段 `phase`、成功请求是第几次尝试 `attempt`、耗时、模型、路线、协议、请求的推理档位和 CLI 版本。拿不到的用量保留为空，不能据此推断实际推理成本。

## 文件放在哪

```
~/.zhiqu/config.json          服务器、令牌（600 权限）、默认模型、默认档位、直连配置（direct）
~/.zhiqu/system.md            系统内容：第一次运行时写一份，之后以它为准，可以改
~/.zhiqu/ZHIQU.md             你自己的通用约定（每个项目都会带上）
~/.zhiqu/skills/<名字>/SKILL.md
~/.zhiqu/mcp.json

<项目>/ZHIQU.md               项目说明（没有的话兼容读 CLAUDE.md）；/init 可以生成初稿
<项目>/.zhiqu/settings.json   项目级设置（不收令牌 —— 这个文件可能被提交）
<项目>/.zhiqu/system.md       项目级系统内容，优先于 ~/.zhiqu/system.md
<项目>/.zhiqu/skills/<名字>/SKILL.md
<项目>/.zhiqu/mcp.json
~/.zhiqu/trusted.json         信任过的项目（上面这四样只在信任过的项目里用）
<项目>/.zhiqu/setup.json + sessions/*.jsonl   会话记录（/resume 用；已在 .zhiqu/.gitignore 里忽略）
```

**项目要先信任**：克隆来的仓库里也可能带着 `.zhiqu/settings.json`、`mcp.json`、`skills/`、`system.md`，它们能改档位、服务器地址、允许的命令，能在你的电脑上起 MCP 进程，能往系统提示里加指令。所以没信任过的项目里这四样一律不用：在终端里启动时会问一次「信任这个项目吗」（选是记进 `~/.zhiqu/trusted.json`，以后不再问；选否这一次照常跑，只是不用它们）；`zhiqu exec`、`-p` 不问，按没信任跑，并在开头说一句忽略了什么。`zhiqu trust` 信任当前目录，`zhiqu trust --remove` 撤销。信任过的项目，`mcp.json` 里的 `${环境变量}` 也只展开 `~/.zhiqu/config.json` 的 `"mcpEnv": ["变量名"]` 里点名的（你自己的 `~/.zhiqu/mcp.json` 不受限）。

**Skills 渐进式披露**：平时上下文里只有每个 skill 的名字和一句描述（`SKILL.md` 的 frontmatter）；
任务对得上时模型用 `load_skill` 取正文；正文里提到的参考文件、脚本，真用到时再按需取。
所以 `SKILL.md` 可以写得短，把大段细节放进同目录的其它文件。

**内置 skill**：包里带着八个常用的 —— `debug`（排障）、`test-first`（先写测试）、`refactor`（安全重构）、
`commit`（整理提交）、`code-audit`（体检现有代码）、`security-review`（安全审查）、`perf`（性能）、
`codebase-tour`（读陌生代码库）。`/skills` 里标「内置」。想改就放一份同名的到项目级或用户级目录，整个盖掉，不用改包。

审查**一次改动**用 `/review`（或者 `zhiqu review`），那不是 skill —— 它在单独的上下文里取 diff、按固定结构出结论。`code-audit` 管的是另一半：没有 diff、只想问「这个模块现在有没有问题」。

**MCP**：`.zhiqu/mcp.json` 里 `mcpServers` 下每项要么是 `{"command", "args", "env"}`（stdio），要么是
`{"url", "headers"}`（HTTP）；值里可以写 `${环境变量}`。工具名会加前缀 `mcp__服务__工具`；每个工具第一次用都会问你
（`auto` 也问）；返回的内容一律当作数据，不当作指令。

MCP 工具名清洗或截断后撞车时，会加稳定短后缀并在启动时说明，不会先到先得地调错工具。stdio 单行最多 1 MiB；服务器退出后下一次调用会先重连，但已经发出的调用不会自动重放（避免副作用执行两遍）。

**长对话**：用到模型上下文窗口的约 80% 时自动把较早的对话压成摘要（目标、决定、改过的文件、待办），也可以 `/compact`。
窗口大小在网页「设置 → AI 模型」里按模型设置。

## 直连自己的模型（内网也行，不用登录）

默认模型请求走服务器网关。要连自己的模型（内网 vLLM / one-api、公司网关、任何 OpenAI 兼容或 Anthropic 接口），配一次就行：

```bash
zhiqu model set --url http://10.0.0.5:8000/v1/chat/completions --name qwen2.5-72b --key sk-xxx
zhiqu model set --url https://gateway.internal/anthropic/v1/messages --name claude-x --protocol anthropic --key ak-xxx
zhiqu model            # 看现在走哪条路
zhiqu model off        # 关掉，回到服务器网关
```

- **地址原样用**：不拼路径、不补 `/v1`、不校验域名，`http://` 和 `https://` 都行 —— 填什么就请求什么。
- **配了就不用登录**：完全不连 zhiqustudy.com，只有本地工具（读写、搜索、跑命令）。代价是任务、Wiki、长期记忆、网页存档用不了。
- 密钥存在 `~/.zhiqu/config.json`（600 权限），只认用户级配置 —— 项目里的 `.zhiqu/settings.json` 改不了它（克隆下来的仓库不能把你的模型地址换成它的服务器）。
- `--protocol` 只有 `openai`（默认）和 `anthropic` 两种。上下文窗口默认按 64k 算，模型更大就加 `--context-window 128000`（小了会提前压缩，大了会超窗口被拒）。
- 会话里的 `/model` 在直连模式下只能调整思考强度；换模型要重新跑一次 `zhiqu model set` 或者直接改 `~/.zhiqu/config.json`，窗口用 `/window` 或本地配置调整；`/usage` 只报本地算的 token 数。

## 对话在网页里也看得到

每段命令行会话在网页「AI 助手」里是一个 Notebook（「命令行 · 项目名 · 标题」）。让它排计划、改任务状态、记长期记忆、写知识 Wiki
时，除了改任务状态是直接生效，其余生成的都是草稿，在网页里确认之后才生效。

直连模式下没有这一段 —— 不连服务器，也就没有网页上的 Notebook 和草稿。

## 让别的 AI 也用上你的 Wiki 和任务：`zhiqu mcp`

`zhiqu mcp` 是一个 MCP 服务器（stdio）。接上之后，Claude Code、Claude 桌面版、Cursor 这些客户端能用你在知趣·象限里的东西：

| 工具 | 做什么 |
|---|---|
| `search_wiki` / `read_wiki_page` | 查、读知识 Wiki |
| `create_wiki_patch` | 改 Wiki —— **只生成草稿**，到网页「知识 Wiki → 待合入变更」里确认 |
| `list_tasks` | 读没做完的任务（带 `#编号`）。网页「设置 → AI 模型」里关了「让 AI 读我的任务」时读不到 |
| `update_task_status` | 把一条任务标成待办 / 进行中 / 已完成 —— **直接生效** |
| `create_study_plan` | 新建任务 / 例行计划 —— **只生成草稿**，到网页 AI 助手里确认 |
| `read_memory` / `propose_memory` | 读长期记忆 / 提议新的（草稿） |

先 `zhiqu login` 登录一次（令牌存在 `~/.zhiqu/config.json`，`zhiqu mcp` 用的就是它）。连的是登录时的那台服务器 —— 默认是 `https://zhiqustudy.com`；
连本机的 Windows 桌面应用就 `zhiqu login --server http://127.0.0.1:47615`，那就要开着它（Mac 版桌面应用打开的就是网站，不用另连）。

**Claude Code**（所有项目都能用）：

```bash
claude mcp add --scope user zhiqu -- zhiqu mcp
```

**Claude 桌面版**：`~/Library/Application Support/Claude/claude_desktop_config.json`（Windows 是 `%APPDATA%\Claude\claude_desktop_config.json`）。
图形界面的应用不一定找得到 `zhiqu`，`command` 写 `which zhiqu` 给出的完整路径：

```json
{ "mcpServers": { "zhiqu": { "command": "/opt/homebrew/bin/zhiqu", "args": ["mcp"] } } }
```

**Cursor**：`~/.cursor/mcp.json`，内容同上。

一个 MCP 连接算一段会话：它生成的草稿挂在网页 AI 助手里一个「MCP · 客户端名」的 Notebook 上。每个工具第一次用时客户端会问你允不允许；
读的那几个标了只读（`readOnlyHint`），客户端可以据此少问几次。

## 开发

```bash
npm test                     # node --test；与服务器端共用的一致性用例也在里面
```
