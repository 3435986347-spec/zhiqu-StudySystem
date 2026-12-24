# 第三百零八轮：Windows 桌面应用打成 2.1.0 并上传，和刚发出的 macOS 2.1.0 对齐

用户 2026-12-24：「仿照mac版本，打包构建windows应用并且上传上去」。

第三百零七轮已经把 macOS 打成 **2.1.0** 并传到服务器 `data/downloads`（`/api/desktop/downloads` 的 macos 项是 2.1.0）。
Windows 线上仍是 **1.7.1**（第二百七十二轮上传的那一份）。打包脚本默认版本号已经和 macOS 统一成 2.1.0
（`08e31fba`），但 Windows 包从 1.7.1 之后一直没在真 Windows 上重打：第三百零二轮起的外壳改动
（计划停止、plan 档、审查修复等）都还没进用户能下载的 exe。

## 做什么

1. 在这台 Windows 上跑 `deploy\desktop\package-windows-native.ps1 2.1.0`：官方 Node 22.23.2、
   当前 `zhiqu-cli`（1.4.8，含 `sessionId`）、12 个内置 skill，打成单文件 `知趣象限-2.1.0-win-x64.exe`。
   没有代码签名证书，和以往 Windows 发版一样不签。
2. 核包：文件名版本、exe 里有 `Zhiqu.Desktop.zhiqu-local.zip`、内嵌 CLI 的 `package.json` 是 1.4.8、
   `agent.js` 带 `sessionId`、skills 目录 12 个。打包脚本自带的本机假站试跑要过（不连真实网站、不碰真实应用数据）。
3. 有 Maven / JDK 时跑 `WindowsDesktopShellTest`（`-Dzhiqu.windowsPackage=` 指向这份 2.1.0）。
   判据默认还在找 `知趣象限-1.7.1-win-x64.exe`，这一轮改成 2.1.0。
4. 上传照 macOS 2.1.0 / 以往 Windows 的做法：先传到服务器临时名，核 sha256，再原子改名进
   `/home/ubuntu/zhiqu-StudySystem/data/downloads/`，`chown zhiqu:zhiqu`、`chmod 644`。
   **不重启后端**（列下载每次现读目录）。然后核公网 `/api/desktop/downloads` 的 windows 项
   version / size / sha256，再把 `/api/desktop/downloads/windows` 整份下回来重算哈希。
   macOS 那一项保持 2.1.0，不动。

## 不做什么

- 不重打 macOS、不发 npm、不重新部署后端（页面和接口已经是第三百零七轮那一版）。
- 不启动连真实网站的桌面应用，不碰用户本机的真实数据。
- 没有证书就不做 Authenticode 签名。

## 怎么验证

- 打包脚本 5 步走完，产物存在，假站窗口请求过 `/dashboard.html`。
- 解开内嵌 zip：Node `v22.23.2`、CLI 1.4.8、12 个 skill、`sessionId`。
- `WindowsDesktopShellTest` 能跑就跑；跑不了要写明原因，不能把没跑当真通过。
- 公网清单 windows.version=2.1.0，sha256 与本地一致；整包下载哈希一致。

## 结果

- **打包**：`.\package-windows-native.ps1 2.1.0` → `build\desktop-windows-native\知趣象限-2.1.0-win-x64.exe`
  （38,602,240 字节，SHA-256 `6bba2ad61049d6f491e495a79aad56968e952e348deeed0b4262d4b5130801c1`）。
  FileVersion `2.1.0.0`，ProductVersion `2.1.0+e9872e0c…`。没有 Authenticode 证书，未签名。
  本机假站试跑过：窗口请求了 `/dashboard.html`，没有连真实网站。
- **包里核过**：嵌入资源有 `Zhiqu.Desktop.zhiqu-local.zip`；解开后 Node `v22.23.2 x64`，
  `zhiqu-cli/package.json` 是 1.4.8，`src/agent.js` 有 `sessionId: ctx.session && ctx.session.id`，
  12 个内置 skill（code-audit / codebase-tour / commit / debug / doctor / perf / refactor / run /
  security-review / simplify / test-first / verify），`code-host.js` 语法检查通过。
- **判据**：`WindowsDesktopShellTest` 默认产物名从 1.7.1 改成 2.1.0。
  `mvn test -Dtest=WindowsDesktopShellTest` → **6 项全绿**（logic / packagedAgent / packagedExecutable /
  links / updateAndRestart / webView）。`DesktopReleaseParityTest` 4 项全绿。
- 上传结果见下一节。

## 上传（2026-12-24）

- 这台 Windows 环境起初没有 `~/.ssh/zhiqu_server`。用户随后提供了服务器登录密码；先用密码登记一把本机上传钥，再用钥传文件。密码不写进本轮改动的文件。上传结束后删掉这把临时钥和服务器 `authorized_keys` 里对应的那一行。
- 照 macOS 2.1.0 的做法：先传到 `~/incoming/.知趣象限-2.1.0-win-x64.exe.part`，incoming 上 sha256 与本地一致（`6bba2ad6…0801c1`），再 `sudo cp` 成下载目录里的 `.part`、`chown zhiqu:zhiqu`、`chmod 644`、`mv` 成 `知趣象限-2.1.0-win-x64.exe`。没有重启后端。
- 服务器下载目录里这份：size `38602240`、`zhiqu:zhiqu 644`、sha256 与本地一致。旧的 `知趣象限-1.7.1-win-x64.exe` 还在，但修改时间更早，列表取最新的 2.1.0。macOS 项仍是 2.1.0 的 dmg，没动。
- 公网 `/api/desktop/downloads` 的 windows 项：`version=2.1.0`、`size=38602240`、`sha256=6bba2ad61049d6f491e495a79aad56968e952e348deeed0b4262d4b5130801c1`。
  又走公网 `/api/desktop/downloads/windows` 整个下载回来重算哈希，`6bba2ad6…0801c1` 一致，大小 38602240。
