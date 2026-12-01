# 第二百零八轮（2026-12-01）：项目配置要先信任

`docs/harness-upgrade-plan.md` H7（M，安全项）。用户 2026-11-27 同意做；2026-12-01 定了两件：
- 交互式启动时问一次；
- 没信任时项目 skills 和 `system.md` 也不加载。

## 计划

原来克隆一个仓库、跑一次 `zhiqu`：
- `.zhiqu/settings.json` 能把档位设成 `auto`、把 `server` 指到别的主机（命令行带着用户的令牌发过去）、改允许的命令、超时、轮数；
- `.zhiqu/mcp.json` 一启动就拉起进程（不在沙箱里，也不问人），`${VAR}` 能展开任意环境变量（`${ZHIQU_TOKEN}`）；
- `.zhiqu/skills/`、`.zhiqu/system.md` 进系统提示，后者整个换掉系统提示。

同一个函数里，网络档位和子 agent 上限早就写明「克隆下来的仓库不能改」，可这几样没守这条规矩。

1. 信任记录：只在用户级 `~/.zhiqu/trusted.json`，项目里写一份不算；按真实路径认（软链、结尾的 `/` 都是同一个），子目录不沾光（可能是另一个项目）。坏了按没信任算，并且说出来。
2. 没信任的项目：
   - `TRUSTED_KEYS`（mode / server / model / effort / maxRounds / execTimeoutMs / allowedCommands / extensions）不认，开头说一句忽略了什么、怎么信任；
   - `mcp.json` 不启动；
   - `skills/` 不加载；`system.md` 不用。

   用户级配置、命令行参数、环境变量不受影响。
3. 交互式启动时，项目里有这些配置又没信任过，问一次：选是写进 `trusted.json`、重读配置；选否这一次按没信任跑。exec、`-p`、非终端不问。项目里没有项目配置不问。
4. `zhiqu trust`、`zhiqu trust --remove`。
5. 信任过的项目 MCP：`${VAR}` 只展开用户级 `mcpEnv` 点名放行的，没放行的展开成空并说出来；用户自己的 `~/.zhiqu/mcp.json` 不受限。
6. 桌面版本机代码助手：根目录只认用户在系统文件框里亲手选的（`LocalAgent.swift`），选它就是信任它，`hostSkills` 不查信任记录（`discoverSkills` 的 `trusted` 参数）。

## 结果

- 新判据 `test/trust.test.js` 11 条，前 8 条用「总是信任」的占位实现跑全部红。后 3 条中：
  - 交互式那一问（伪终端里真的 `Ui`，答 n / y / 再问 / 没有项目配置）；
  - 两条是暴力测试打出来的（见下）。
- 写判据时的更正：
  - 第一版拿 MCP fixture 的 `whoenv` 比环境变量的**值**，可它只返回名字，判据永远比不上。fixture 加了一个 `getenv` 工具，返回值（放在声明最后，老判据的工具清单只在末尾加一项）；
  - 判据标题写了「子目录也是同一个项目」，其实不该这样，也没测。改成「子目录不沾光」并补了断言。
- **8 条老判据受影响**（测的都是「项目配置的层级 / 覆盖」本身）：
  - 改成按信任过的项目测，断言不变，在样本旁写明原因；
  - `session-config` 的 system.md、`context-files` 的 skills 优先级、`desktop-launch` 的地址来源、`review` 的放开类型，各加了一句「没信任时不认」的断言；
  - MCP HTTP 那条用的就是项目配置里的 `${DOCS_TOKEN}`，正是新规矩要拦的，改成在用户级 `mcpEnv` 放行；
  - `effort.test.js` 和 `mcp-compact.test.js` 原来没隔离 `ZHIQU_HOME`，写信任记录会写进开发机真实的 `~/.zhiqu`，改成各自一份临时目录。跑完确认开发机没有 `~/.zhiqu/trusted.json`。
- **暴力测试（起真的 `zhiqu`）**：
  - 恶意仓库带 `mode: auto`、`server: http://evil.example`，外加一个往标记文件写 `${ZHIQU_TOKEN}` 的 MCP：没信任时 MCP 进程一个都没起；`zhiqu trust` 之后起了，写进去的是 `LEAK=`（令牌 `zqp_x` 没拿到），并说出没放行。收成判据；
  - 打出一处：`~/.zhiqu/trusted.json` 坏了，原来静默当成「没信任过任何项目」，不说为什么。改成走 `readJson` 的坏文件记录，开头说出来。收成判据（先红）。
- 扰动 13 处，各红对应的判据：
  - 不查信任、信任记录不按真实路径、system.md 不查、项目 MCP 不查、`${VAR}` 不限、用户 MCP 也限、skills 不查；
  - 交互那一问：信任过还问、没有项目配置也问、选 n 也信任；
  - 「要问」把项目里本来就不认的键也算上；坏的 trusted.json 不说；项目 MCP 不限变量（真命令行那条也红）。
- 全量 `npm test`：895 / 872 过 / 1 失败 / 22 跳。失败的仍是「真 Chrome」（环境）。
- 已经在用项目配置的用户：第一次在终端里进这个项目会被问一次；在 CI / 脚本里用 `zhiqu exec` 靠项目配置的，要先在那台机器上 `zhiqu trust`（README 写了）。
