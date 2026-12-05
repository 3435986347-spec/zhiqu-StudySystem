# 第二百五十八轮

桌面应用 auto 档不再要「确认写入」：写文件、改文件、打补丁直接落盘，和命令行 auto 一样。桌面应用版本 `1.9.11`。

## 为什么

用户 2026-12-05 截图：应用里 auto 档跑完，仍然弹出「AI 想改这些文件」的确认框。用户说「现在 cli 的 auto 模式不用确认，但是应用版还需要，改成 auto 版不需要确认」——两处应该是同一个意思：用户既然自己切到了 auto，就是让 AI 直接动手。

查下来原因：命令行走自己的 `LocalTools`，写文件本来就是直接写盘；桌面应用的本机宿主一直用 `DraftTools`（写只进草稿层，结束时交给页面确认）。这个「永远草稿」是第一百二十九轮定下的安全边界，auto 只放开了 `shell` 直接写；现在用户要把**写工具**也一起放开。

## 做了什么

- 桌面外壳把这一轮的档位 `level` 一起交给宿主（macOS `LocalAgent.payload`、Windows `Payload` 各加一个 `"level"`；档位本来就校验过）。
- 宿主 `code-host.js`：`desktop && run.level == "EXEC"` 时给 `DesktopTools` 加 `directWrite`。
- `DraftTools`（`zhiqu-cli/src/tools/drafts.js`）：
  - `directWrite` 时 `commitWrite` / `commitPatch` 直接调 `LocalTools` 的写盘实现（临时文件 + 改名、基线不符拒写、语法检查、`known` 指纹都一样），不再进草稿层；
  - 直接写过的文件记在 `wrote`（没做完的报告、说的和做的对账用），`draftList()` 空 → 页面没有可确认的草稿、不会弹窗；
  - `discard_draft` 不再下发（没有草稿可撤回），删文件仍然不给；
  - plan / manual 档一切照旧：只成草稿、用户在页面上确认后才落盘。
- 中间的命令能看到刚写的文件（写的就是真文件，不是草稿层）——这是命令行 auto 的行为，也是「改完自己跑测试」能成立的前提。
- 网页版（服务器那份 code agent）不改：没有桌面外壳的档位，仍走 `DraftTools` 草稿 + 确认。
- 页面不用改：`result.drafts` 为空就不会建 `CODE_DRAFT`、不弹确认框；回答里的步骤照旧来自宿主。

## 验证

- `zhiqu-cli/test/desktop-host.test.js` 新增两条：
  - auto 档（`level: 'EXEC'`）`write_file` 落盘、`result.drafts` 为空、工具结果说「已新建」而不是「草稿」；
  - 对照：同样能写但 `level: 'WRITE'`（manual）时磁盘不变、草稿交给页面确认。两条都过了；真沙箱里「写完立刻跑命令看得到文件」那条在本机沙箱可用时也过。
- 真 Swift 外壳端到端：`DesktopLocalAgentTest` 里经 `zqLocal` 桥起一轮 `level: 'EXEC'`，假网关让它 `write_file auto.txt`；断言磁盘上真出现 `auto-direct`、事件里没有要确认的草稿。改之前宿主收不到 `level`、只会成草稿，这条红。全量见结果。
- 全量后端（`mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true`，`ZHIQU_SKIP_SANDBOX_TESTS=1`）：1601 项、1 失败、0 错误、283 跳过。唯一失败还是 `HarnessCliNodeSuiteTest` 里 `zhiqu-cli` 的 `exitlog.test.js` 要真终端（这层文件沙箱里 `pty.fork()` 报 `out of pty devices`），和前几轮同一个环境问题。
- `zhiqu-cli` 全量 `npm test`：1050 项、975 过、2 失败、73 跳过。两个失败都是环境：同上 `exitlog.test.js` 的 pty；`sandbox.test.js` 里「macOS 上探测得到沙箱」——这层沙箱里 `sandbox-exec` 探测起不来（被测代码本身的判据都显式跳过那几条真沙箱用例）。
- macOS `1.9.11` 重新打包上传（宿主在安装包里，**必须更新桌面应用**）；页面 / 后端没改，缓存令牌不动、不用部署网站。

## 没做的

- Windows 安装包没重打（这台 Mac 没有 .NET SDK）：C# 源码的 `level` 字段和宿主一起能工作，真机包和验收留到 Windows。
- 网页版 auto 的写工具仍然只成草稿（用户说的是应用版；要改网页的规则需要先确认那一边的确认界面怎么处理）。

## 结果

桌面应用 `1.9.11` 已打好并上传到线上下载目录：`/api/desktop/downloads` 的 `macos.version` 是 `1.9.11`、`sha256` 是 `49234c328e017a94ba65eeee50a50c33dc6392cb3636517757f54c42f188a266`（42643103 字节，与本地 dmg 一致）。用户更新后，auto 档写文件直接落盘、不再弹确认框；manual 档仍是草稿 + 确认。
