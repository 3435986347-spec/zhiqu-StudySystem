# 第二百五十七轮

这台电脑用过的文件夹（命令行 / 本机后端记录过的）也算授权：加号可以立刻新建对话、跑命令，不用再去系统「选文件夹」框里选一次。桌面应用版本 `1.9.10`。

## 为什么

第二百五十六轮的做法是「发现文件夹没在系统框里选过，就弹一次选文件夹」——用户 2026-12-05 不接受：「点加号本来就是为了方便开新对话，为什么还要重新选文件夹框」，并问「命令行里创建的为什么不能算？」

那条加号本来就在「test」这个文件夹上；`test` 是用户自己的文件夹，命令行 / 本机后端在 `~/.zhiqu/workspace-state.json` 里记着它，外壳只是没把它算进 `LocalFolders`（系统选框选过的名单），于是能读历史记录、不能跑。这里没有用户可理解的理由：命令行用过的文件夹就是这台电脑上的文件夹，应该算授权。

## 做了什么

- 桌面外壳的授权判据从「`LocalFolders`（系统框选过的）」扩成：
  - `LocalFolders`：系统选文件夹框选过的（和原来一样）；
  - 加上 `LocalHistory.roots()`：`~/.zhiqu` 里命令行 / 本机后端记录过、还在的文件夹 —— 仍是「目录存在、带 `.zhiqu`、不在家目录 / 装着家目录的、最多 20 个」那一套校验，只是不再只给读历史记录用。
- macOS：`PageView.authorizedFolder` 用一个判据给 `run` / `read` / `apply` / `sessions` / `transcript` / `deleteSession` 用；跑命令也用同一个真实路径起宿主。Windows 外壳 `LocalBridge` 同步改（`Authorized` = `_folders` ∪ `LocalHistory.Allows`），Windows 安装包这台 Mac 上编不了，源码先对齐、真机验收留待 Windows。
- 页面不动：第二百五十六轮的探测（`read`）现在对这类文件夹会成功，加号直接新建、发送直接跑；探测 + 弹选文件夹只剩「旧外壳」和「这台电脑上确实没见过、也不在历史里的文件夹」两条退路（侧栏已经不会列出后者）。
- 安全边界还在：`~/.zhiqu` 是外壳 / 命令行自己写的本机记录，页面没有写它的口子；列表只接受存在的、带 `.zhiqu` 的、非家目录；随便一个路径仍然会被拒（检查程序里那条没选过 / 不认识的文件夹判据继续钉着）。

## 验证

- 真编译外壳的判据：`DesktopLocalAgentTest` 里用 `local-agent-check.swift` 把 `PageView.swift` / `LocalAgent.swift` 一起编，在临时家目录里造一条受控历史（`remembered-project` + `.zhiqu`），断言：
  - 这个文件夹 `read` 成功、能起一轮并正常结束（改之前这两条都会回「还没在「选文件夹」里选过」）；
  - 同时还没进历史的 `proj` 仍被拒、随便一个 `outside` 目录仍不能写 —— 没有把「授权」扩成「哪儿都行」。
- `DesktopLocalAgentTest` 两条全绿（真 Swift 编译、真起 node、真沙箱、假网关）。
- 全量（`mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true`，`ZHIQU_SKIP_SANDBOX_TESTS=1`）：1601 项、1 失败、0 错误、283 跳过。唯一失败还是 `HarnessCliNodeSuiteTest` 里 `zhiqu-cli` 的 `exitlog.test.js` 要真终端（这层文件沙箱里 `pty.fork()` 报 `out of pty devices`），和前三轮同一个环境问题。
- 打包并上传 macOS `1.9.10`：`deploy/desktop/package-macos-native.sh 1.9.10`（ad-hoc 签名），dmg 放到服务器 `data/downloads`；`/api/desktop/downloads` 里 `macos` 的 `version` / `sha256` 见结果。
- 没有改页面和后端，所以缓存令牌不动、不需要部署网站；用户更新桌面应用后生效。

## 没做的

- Windows 安装包没重打（这台 Mac 没有 .NET SDK）：C# 源码已同步，Windows 真机编包 + 验收要另找一台 Windows。
- 「这台电脑上从来没出现过、也不在 `~/.zhiqu` 历史里」的文件夹仍然不会自己变成授权——那种路径本来就不该由页面说了算。

## 结果

macOS 桌面应用 `1.9.10` 已打好并上传到线上下载目录：`/api/desktop/downloads` 的 `macos.version` 是 `1.9.10`、`sha256` 是 `ff0c4da308f995c9497cd2fd7cf160062a4258cb4661a5083fde833e77ed875e`，与本地 dmg 一致。用户点应用左下角更新（或重新下载）后，`test` 这类命令行用过的文件夹点加号就能直接新建、直接跑，不用再选文件夹。
