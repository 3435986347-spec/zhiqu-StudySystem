# 第二百七十二轮：站外链接按 macOS 那条规则来 —— mailto 交给系统，导航被取消 / 顶掉时不许说「连不上」

用户 2026-12-07：「先补 macOS 已有的判据场景。」

## 现状（读代码得出来的）

macOS 那条规则在 `deploy/desktop/macos-shell/PageView.swift`：

- 站外的地址交给**系统**，应用窗口不导航过去（应用窗口是这个产品，不是一个浏览器）。
- **框里的脚本自己跳走**（不是人点的）就地拦下，不叫系统浏览器。
- 交给系统的**只有 http / https / mailto** —— `file://` 不交（会在 Finder 里打开，`.app` 就是运行它），别的协议也不交。
- 载入结果里，**被新导航顶掉的那一次不算**（macOS 的 -999）。

Windows 那边（`deploy/desktop/windows-shell/ShellForm.cs`）差三处：

1. **`mailto:` 被吞掉**：`OnNavigationStarting` / `OnNewWindowRequested` 只把 http / https 交给系统，
   `mailto:` 取消掉就完了 —— 用户点了没反应。macOS 交给系统（邮件程序）。
2. **点站外链接时闪一下「连不上」**：外壳把这次导航 `e.Cancel = true` 取消了，
   WebView2 随后发 `NavigationCompleted`（`IsSuccess=false`、`WebErrorStatus=OperationCanceled`），
   `OnNavigationCompleted` 一看失败就 `Fail(...)` —— 盖上一层「连不上 服务器：操作已取消」。
   macOS 那边策略取消根本不会走 `didFail`，什么都不会显示。
3. **导航被新导航顶掉时也闪一下「连不上」**：同上（Chromium 把被顶掉的导航报成 ERR_ABORTED = OperationCanceled）。
   macOS 专门把这一种滤掉了。

三处的根因是一处：Windows 没把「这次导航是被取消 / 被顶掉的」和「真的连不上」分开。

## 做什么

- `ShellForm`：
  - `mailto:` 也交给系统（和 http / https 一样）；`file://` 和别的协议照旧不交。
  - `NavigationCompleted` 里 `OperationCanceled` 不算失败：不出「连不上」，窗口照旧显示原来的页面。
  - 交给系统这件事做成一个可以替换的钩子（`OpenExternal`），检查程序换成桩 —— 免得判据真的把用户的浏览器弹出来
    （macOS 那边的 `openExternally` 就是这么换的）。
- 判据（`deploy/desktop/windows-checks/`，新模式 `links`）：真 WebView2 里真点链接，逐条量：
  站外 https 交给系统 / mailto 交给系统 / `file://` 不交 / 站内链接留在窗口里 / 点站外链接不出「连不上」/ 导航被顶掉不出「连不上」。

## 判据（先红后绿）

- 红：不改 `ShellForm` 时，`links` 红在「mailto 没交给系统」和「点站外链接后窗口上盖着『连不上』」。
- 绿：改完 `links` 全绿，四个老用例（logic / agent / web / update）不受影响。

## 明确不抄的

- **站内 `target=_blank` 留在窗口里**（macOS 是交给系统浏览器）：Windows 这边留在窗口里更好用，README 里也是这么写的；
  macOS 的判据只查了站外的 `target=_blank`，两边不冲突。
- **同一主机、不同端口**（`https://<主机>:别的端口/`）：macOS 只比主机，算站内；Windows 还比端口，算站外。
  Windows 这边更严（更安全），留着。

## 不做

- 不改网页版（服务器那份）。
- 不上传服务器、不发 npm、不推代码；桌面应用要重打包（外壳改了）。

## 结果

- 判据先红后绿：
  - 红（真机，真 WebView2 里真点链接）：`links` 红在「点了站外链接后窗口上盖着『连不上』：连不上 127.0.0.1：OperationCanceled」——
    点一下站外链接，窗口上就闪一句「连不上：操作已取消」，页面被盖住。macOS 那边不会（策略取消根本不走 didFail）。
  - 绿：`mvn -Dtest=WindowsDesktopShellTest test` → **Tests run: 6, Failures: 0, Errors: 0, Skipped: 0**（多出来的第六个就是新加的 `links`）。
    真机量到的：交给系统的是 `https://example.com/x` 和 `mailto:a@zhiqu.test`，`file://` 没交，站内链接留在窗口里，
    站外链接和被顶掉的导航都没再盖「连不上」。
- 改的是 `windows-shell/ShellForm.cs`（生产代码）：
  - `OnNavigationCompleted`：`OperationCanceled` 不算失败（外壳自己取消的、被新导航顶掉的、用户自己停的）—— 照 macOS 滤掉 -999 那一路。
  - 新增 `GoesToSystem`：交给系统的只有 http / https / mailto（`mailto:` 原来被吞掉，用户点了没反应），`file://` 照旧不交。
  - 交给系统做成可替换的钩子 `OpenExternal`，判据换成桩 —— 免得判据真把用户的浏览器弹出来（macOS 那边的 `openExternally` 就是这么换的）。
- 打包：`知趣象限-1.7.1-win-x64.exe`。Windows 的默认版本号从 1.7.0 抬到 1.7.1（发布时是显式传版本号的，脚本里的默认值一直停在 1.7.0；macOS 那边已经到 1.9.17）。
- 不上传服务器、不发 npm、不推代码。**真要发到 `/api/desktop/downloads`（用户那边才能收到更新）要你点头。**

## 部署（用户 2026-12-07 点头后）

- `知趣象限-1.7.1-win-x64.exe` 已传到服务器的 `data/downloads`（先拷成 `.part` 再改名），后端 JAR 一起换并重启；
  公网清单核对：`windows.version=1.7.1`、`size=38548992`、`sha256=d2c7263a451cc0153510c9051e4315cbac3dc00dcdf4644e39d408e92f7c1d88` —— 与本地一致；
  部署脚本自己又从公网把 exe 下回来核对了一遍哈希 ✓。macOS 那边仍是 1.9.17（没动）。
- **顺带修的部署脚本问题（这一轮撞出来的）**：远端那一步的 `set -euo pipefail` **实际没生效** ——
  服务器那边（sudo / sshd）会给管道里的脚本开头加一个 BOM，bash 从管道读脚本时不跳它，第一行就成了「\ufeffset」（找不到命令），
  于是中间哪一步失败也不会停，脚本照样报成功（真机实测：管道里带 BOM 的脚本，`false` 之后照样往下跑、exit=0）。
  现在远端每一步各自 `|| exit 1`，不把成败押在 `set -e` 上；红绿对照验过：改之前失败不中止（exit=0），改之后中止（exit=1）。
  `deploy-from-dev.sh`（macOS 那份，`sudo bash -s` 同一个毛病）也一起加固了。
