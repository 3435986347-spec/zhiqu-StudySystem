# 第二百七十三轮：macOS 侧把内置 skill 补上（第二百七十一轮欠的账）—— 打包 1.9.18、上传、部署、提交

用户 2026-12-07：「继续补充macos的，然后打包，上传，部署，提交。」

## 这一轮补的是哪一笔账（读代码和产物得出来的）

- 第二百七十一轮把内置 skill（`zhiqu-cli/skills` 的 8 个）打进了**两个**桌面应用的包，但那一轮**只在 Windows 上重打了包**；
  macOS 那边只改了打包脚本（一行 `cp -R`），没在 Mac 上重打包 —— 那轮文档里写着「那边要用户自己跑 `package-macos-native.sh`」。
- 本机现存的产物 `build/desktop-native/知趣象限.app`（1.9.17，12-07 14:25 打的）里 **没有** `Contents/Resources/zhiqu-cli/skills`：
  `Contents/Resources/zhiqu-cli/` 下只有 `package.json` 和 `src`。
- 于是现在两个桌面应用不一样：Windows 1.7.1 有那 8 个内置 skill，macOS 1.9.17 一个都没有
  （桌面本机一轮靠 `code-host.js` 的 `hostSkills` 读**包根下的** `skills/`；包里没有，`scan()` 对不存在的目录直接返回空，不报错 ——
  模型根本不知道自己有这些本事，桌面上 `/skills` 一个也列不出来）。
- 命令行（npm 包）有那 8 个（`package.json` 的 `files` 里有 `skills`）。所以是「桌面上一个都没有，命令行有八个」。

## 做什么

1. **判据**（新增 `DesktopPackageSkillsTest`）：对着**交付的 .app** 量，不看脚本里那一行：
   - 包里 `Contents/Resources/zhiqu-cli/skills` 的 skill 名单与仓库 `zhiqu-cli/skills` **一致**（多一个少一个都红），每个都有 `SKILL.md`；
   - 用**包里的 node** 跑**包里的** `src/host/code-host.js` 的 `hostSkills`（桌面本机那条真实路径，它读的是包根下的 `skills/`），
     再看 `skillsBlock` 里出现 `## Skills` 和那 8 个名字；
   - 包里的 `src` 与仓库 `zhiqu-cli/src` 逐文件 sha256 相同 —— 防「拿旧包上传」。
   - 没打过包时跳过（说清楚跳过原因），不假装绿。
2. **打包**：`bash deploy/desktop/package-macos-native.sh 1.9.18`（线上现在是 1.9.17，内容变了要抬一版）。
3. **上传**：dmg 传到服务器的 `data/downloads`（先拷成 `.part` 再改名，拷到一半不会被当成最新的发出去），
   核对公网 `/api/desktop/downloads` 里 macos 那一项的 version / size / sha256 与本地一致。
4. **部署**：后端按 `deploy/ubuntu/deploy-from-dev.sh` 重来一遍（这一轮没有后端功能改动，部署是为了让线上的命令行副本与仓库一致）。
5. **提交**：一轮一个提交，随这一轮的文档一起。

## 结果

- 用户机器上装着的那个也是：`/Applications/知趣象限.app`（1.9.17）的 `Contents/Resources/zhiqu-cli/` 下**只有** `package.json` 和 `src`
  （只读查的，没动那个应用）。也就是说这台电脑上的桌面应用一直是「一个内置 skill 都没有」的状态 ——
  命令行有 8 个，Windows 1.7.1 有 8 个，只有 macOS 没有。
- **判据先红后绿**（新增 `zhiqu-backend/src/test/java/com/zhiqu/desktop/DesktopPackageSkillsTest.java`）：
  - 红（对着现成的 1.9.17 包）：红在「**包里没有内置 skill**（`…/知趣象限.app/Contents/Resources/zhiqu-cli/skills 不在`）」——
    不是脚本里少了一行，是**交付的包里真的没有**。
  - 绿（重打 1.9.18 之后）：`mvn -o test -Dtest=DesktopPackageSkillsTest` → **Tests run: 1, Failures: 0**。
  - 两处扰动都见红（备份都在 `src/` 外）：
    - 把包里的 `skills` 挪走 → 红在「包里没有内置 skill」；
    - 把包里的 `zhiqu-cli/src/skills.js` 改一个字节 → 红在「包里的这个文件和仓库不一样（拿旧包上传了？）：zhiqu-cli/skills.js」。
    恢复后都绿。
  - 判据量的不是脚本里那一行 `cp -R`，而是**交付的 .app**：包里 skill 的名单与仓库一致（多一个少一个都红）、
    **用包里的 node 跑包里的 `code-host.js`**（`hostSkills` → `skillsBlock`）真认得那 8 个、系统提示里那段「## Skills」也在、
    包里的 `src` 与仓库逐文件 sha256 相同（防拿旧包上传）。没打过包时跳过（说清楚为什么跳过），不假装绿。
- **打包**：`bash deploy/desktop/package-macos-native.sh 1.9.18` → `build/desktop-native/知趣象限-1.9.18.dmg`
  （42,689,550 字节，SHA-256 `771cef86fbd1850f9659ec785054d8143d4277c47c8e6f671f595a990b05f466`）。
  包里量到的：`Contents/Resources/zhiqu-cli/` = `package.json` + `src` + `skills`；
  `skills/` 下 8 个（`code-audit` / `codebase-tour` / `commit` / `debug` / `perf` / `refactor` / `security-review` / `test-first`，每个都有 `SKILL.md`）；
  `diff -rq zhiqu-cli/src <包>/…/src` 完全一致；包里的 node 是 v22.23.2。
  **dmg 本身也验过**（挂上去看的，不是只看旁边的 .app）：`知趣象限.app/Contents/Resources/zhiqu-cli/` = `package.json` + `src` + `skills`，
  `skills/` 下 8 个齐，`Info.plist` 里是 1.9.18。
- **上传**：`scp` 到服务器的 `~/incoming/.zhiqu-1.9.18.dmg.part`（拷完再改名，拷到一半不会被当成最新的发出去），
  再 `sudo mv` 进 `data/downloads/`（`zhiqu:zhiqu`、`644`）。
  服务器上量的 SHA-256 与本地一致；公网清单 `/api/desktop/downloads` 的 macos 那一项：
  `version=1.9.18`、`size=42689550`、`sha256=771cef86…` —— 与本地一致（Windows 那一项仍是 1.7.1，没动）。
  又从**公网**把安装包整个下回来重算一遍哈希：`771cef86…` —— 与本地一致 ✓（这个下回来要五分钟，链路是 100 KB/s 上下）。
- **部署**：`ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/deploy-from-dev.sh`
  （编译后端 → 传 JAR 与命令行源码 → 换 JAR、重启服务）。核对：`zhiqu-backend` / `caddy` / `mysql` / `redis-server` 都是 `active`；
  库在 **V53**（`Schema zhiqu_db is up to date`）；首页 HTTP 200。
  （重启那十几秒里首页会 502，等服务起来就好 —— 这一轮量到了：重启后 2 秒内请求还是 502，25 秒后 200。）
- **全量**：后端 `mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true` → **1619 项、1 失败、273 跳过**；
  失败的还是那条环境用例（`HarnessCliNodeSuiteTest` → `zhiqu-cli/test/windows-direct.test.js` 的「没有沙箱、联网开着、只读档」），
  与这一轮无关（命令行那一侧 1087 项：1063 过、1 失败、23 跳过）。
  相关判据单独跑：`ClaudeMdTest` 5 项、`DesktopPackagingTest` 8 项、`DesktopPackageSkillsTest` 1 项 —— 14 项全绿。

## 没做 / 要你定

- **Windows 那边这一轮没动**：这台桌面现在**没有连着的 Windows 机器**（Remote Control 无设备、SSH 无项目；已知的几台可达主机都是 Linux），
  Windows 侧的判据与打包这一轮做不了（第二百七十二轮的 1.7.1 是在别的环境里打的）。
  **如果这一轮你的意思是「继续往 Windows 上补 macOS 已有的那些场景」**（第二百七十一轮列的那几组：载入结果告诉外壳 / 文件选择 / 下载 / 原生编辑菜单），
  得先把那台 Windows 机器接上，我这边没法自己走到那一步。
- 服务器上那份命令行副本（`deploy/zhiqu-cli`）**仍然没有** `skills/`（部署脚本只 rsync `src` / `test` / `package.json`）：
  查过了，**不影响** —— 网页代码模式的宿主用的是 **JAR 里带的那一份**（生产配置 `app.ai.code-agent.cli-dir` 留空，
  工作目录 `/home/ubuntu/zhiqu-StudySystem` 下没有 `zhiqu-cli`，落到 JAR 里那份 `bundle-zhiqu-cli`），
  而 `hostSkills` 只在桌面本机生效（`desktop=false` 直接返回空）—— 服务器上本来就不加载 skill，所以没动它。
  网页上让用户装命令行走的是 npm，npm 包是带 `skills` 的（`files` 里有 `"skills"`）。
- 没发 npm（这一轮命令行源码一个字没动，版本仍是 1.2.0）。
- 前端没动，缓存令牌仍是 `20261205-r277`。
- 没推送（这一轮用户只说了提交）。

## 明确不做的

- 不动 Windows 那边的外壳（这一轮补的是 macOS 侧）。
- 不改内置 skill 的内容本身（`zhiqu-cli/test/builtin-skills.test.js` 钉着工具名、目录名、描述字数和常驻段总字数）。
- 不改网页版的前端资源（这轮前端一个字没动，缓存令牌 `20261205-r277` 不换）。

## 要你定

- 打包、上传、部署、提交用户这一轮都点了头，不用再问。
- **但「补充 macOS 的」有两种读法**（开工时按前者做的，理由见上面「这一轮补的是哪一笔账」）：
  - (a) 给 **macOS 这一侧**补齐并把它发出去（这一轮做的：包里补上内置 skill、重打包、上传、部署）；
  - (b) 继续往 **Windows** 上补 macOS 已有的那些场景（第二百七十一轮列的：载入结果告诉外壳 / 文件选择 / 下载 / 原生编辑菜单）。
  这一轮这台桌面**连不上那台 Windows 机器**（Remote Control 无设备、SSH 无项目），(b) 做不了 —— 要做的话得先把机器接上。
