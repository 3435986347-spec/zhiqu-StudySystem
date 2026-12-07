# 第二百七十一轮：内置 skill 打进两个桌面应用的包（macOS / Windows 一样）

用户 2026-12-07：「还有 ui 和 ux 和其他方面都要和 macos 对应，各个技能也都要对应。」

## 现状（读代码得出来的）

- 内置 skill 在 `zhiqu-cli/skills/`：8 个（`code-audit` / `codebase-tour` / `commit` / `debug` / `perf` / `refactor` / `security-review` / `test-first`，共 24 KB）。
- 宿主认它们的地方：`zhiqu-cli/src/skills.js` 的 `BUILTIN_SKILLS_DIR = new URL('../skills', import.meta.url)` ——
  也就是**包根目录下的 `skills/`**；`discoverSkills` 把内置层放在最低优先级（项目 > 用户 > 内置）。
- 命令行的 npm 包带了：`zhiqu-cli/package.json` 的 `files` 里有 `"skills"` → 命令行有 8 个内置 skill。
- **两个桌面应用的包都没带**：
  - `deploy/desktop/package-macos-native.sh`：只拷 `zhiqu-cli/package.json` 和 `zhiqu-cli/src`；
  - `deploy/desktop/package-windows-native.ps1`：同样只拷 `package.json` 和 `src`。
  - 桌面本机一轮（`code-host.js` 的 `hostSkills`）本来就该加载 skill（选了项目目录才加载，`zhiqu-cli/src/host/code-host.js`），
    但它读的内置层在包里根本不存在 → `scan()` 对不存在的目录直接返回空（不报错）→ **桌面上一个内置 skill 都没有，模型也不会知道自己有这些本事**。
- 差在哪：命令行 `zhiqu /skills` 列得出 8 个，桌面应用里一个都没有 —— 同一份 skill，两种待遇。

## 做什么

- 两个打包脚本都把 `zhiqu-cli/skills` 一起打进包（macOS 进 `Contents/Resources/zhiqu-cli/skills`，Windows 进包里的 `zhiqu-cli/skills`）。
  24 KB，不占地方；内置层优先级最低，不会盖掉用户 / 项目自己放的。
- 判据钉住：
  - `DesktopPackagingTest`：两个打包脚本都得带上 `skills`（源码级判据，macOS 那份在 Mac 上跑、Windows 那份在 Windows 上跑）。
  - `windows-checks` 的 `agent` 模式：**真机** —— 从交付 exe 里放出来的运行时里要有那 8 个 skill，
    而且真的跑一轮时，它们要出现在发给网关的请求里（系统提示的 `## Skills` 那段）。

## 判据（先红后绿）

- 红：不改打包脚本时，真机上「包里的 zhiqu-cli/skills 不在」→ 红。
- 绿：改完重新打包，`logic` / `agent` / `web` / `update` 四个用例全绿。

## UI / UX 对着 macOS 逐条看过（用户 2026-12-07 追加的要求）

两个平台跑的是**同一份网站**（`zhiqu-backend/src/main/resources/static/`，同一套静态资源、同一套前端代码）—— 页内 UI/UX 天然一致。
平台自己那层外壳逐条对过：

| | macOS | Windows |
|---|---|---|
| 主窗口 | 无边框（`fullSizeContentView` + 顶部拖拽条） | 系统标题栏（图标、标题、最小化 / 最大化 / 关闭都是系统的） |
| 迷你胶囊 | `NSPanel`：无边框、透明、`canJoinAllSpaces`、不抢焦点 | 无边框 Form + DWM 透明、TopMost、`ShowWithoutActivation`（不抢焦点）、原生拖动、记位置 |
| 胶囊内容 | 发布版 `mini.html` | **同一份**发布版 `mini.html`（实机截图：一样的深色胶囊、一样的 25:00 / 开始专注 / 展开） |
| 系统通知 | `UNUserNotificationCenter` 横幅 | `NotifyIcon` 气泡（托盘图标一直挂着，点它回主窗 —— 对应 macOS 的 Dock 图标） |
| 选文件 / 选文件夹 | 系统面板（`NSOpenPanel`） | 系统对话框（`FolderBrowserDialog` / WebView2 自带） |
| 站外链接 | 系统浏览器 | 系统浏览器 |
| 下载 | 保存面板（NSSavePanel，存到用户选的地方） | WebView2 默认下载条（存到「下载」目录） |

差别只剩三处**平台习惯**（无边框窗口、下载走保存面板、胶囊的实现），不是功能差异。
Windows 侧实机截图：主窗口起应用对着本机假站截的（图标、标题、侧栏、页面都对）；胶囊用检查程序里那张。

## 不做

- 不改网页版（服务器那份）：`hostSkills` 只给桌面本机用，网页宿主从别的目录找 skill。
- 不动 skill 的内容本身（`zhiqu-cli/test/builtin-skills.test.js` 钉着工具名、目录名、描述字数和常驻段总字数）。
- 不上传服务器、不发 npm、不推代码。

## 结果

- 判据先红后绿：
  - 红（真机）：`agent` 用例红在「包里的 zhiqu-cli/skills 不在 —— 桌面本机认不到内置 skill」；`DesktopPackagingTest` 新加的那条也红。
  - 绿：`mvn -Dtest=WindowsDesktopShellTest test` → **Tests run: 5, Failures: 0, Errors: 0, Skipped: 0**；
    `mvn -Dtest=DesktopPackagingTest test` → **8 项全绿**。
- 真机这一轮量到的：跑完一轮本机代码，发给网关的请求里带着那 8 个内置 skill 的名字（系统提示的 `## Skills` 那段）。
- 重新打包的产物：`build/desktop-windows-native/知趣象限-1.7.0-win-x64.exe`（36.76 MB，SHA-256 `2ca22c116d51b17cf60b37fa6e91eee9b3f089bca5e59df84679055300b8cec5`）。
- macOS 那边只改了打包脚本（一行 `cp -R` + 一行注释），**没有在 Mac 上重打包** —— 那边要用户自己跑 `package-macos-native.sh`。
- 不上传服务器、不发 npm、不推代码。

## 下一轮从哪儿接着走

macOS 侧的 `DesktopPageViewTest` 盖了这些场景，Windows 侧还没有对应判据（`windows-checks` 现在只盖了四个场景）：

1. **链接按服务器那一个主机分里外**：同一主机的明文页面、不在名单里的本机、`file://`（不交给系统，.app 会被运行）、`mailto`（交）、站内链接（留在窗口里）。
2. **载入结果告诉外壳**：服务器回 5xx（后端重启时 Caddy 的空 502）当成没载入成、连不上照实说、被新导航顶掉的不算。
3. **文件选择**：面板出来、单选 / 多选照 input 的设置、选中的文件真到了页面上、取消时页面收到 cancel。
4. **下载**：存到选的位置、窗口不导航到 blob、已存在的文件按替换、取消不算失败、写不进去要说（Windows 这边按 WebView2 的默认下载条写）。
5. **原生编辑菜单**：Cmd+A/C/X/V/Z 真正操作 Wiki 的 contenteditable 与 textarea（Windows 这边是 Ctrl）。

一轮一个场景地补。
