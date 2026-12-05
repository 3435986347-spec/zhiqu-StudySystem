# 第二百五十五轮

左侧文件夹只列这台电脑真授权过的文件夹；右侧加号不会再提示「还没在本机授权过」。缓存令牌 `20261205-r265`。

## 为什么

用户 2026-12-05 12:24：「为什么提示这个文件夹还没在选文件夹里选过，但是我是从已有的文件夹里面右侧的加号新建的对话。」

查下来左侧的文件夹列表有两个来源混在一起：外壳授权过的文件夹（`wsStatus.folders`），和这台浏览器 localStorage 里的「最近项目」（`zq.ws.recent`）。`knownFolders()` 把最近项目**原样**接进列表，没有按外壳授权过的过滤；另外上一轮之后，带文件夹的对话只要设备号是这台机器就画出来，即使那个文件夹已经不在本机的文件夹列表里。这两种行都能点，但点下去 `selectFolder()` → `switchWorkspace()` 发现它不在 `wsStatus.folders` 里，就弹「这个文件夹还没在本机授权过：用「选择文件夹…」再选一次它就行」——加号新建也走同一条路，所以看起来像「已有的文件夹点不动」。

用发布版页面复现过：列表里有 `/proj/gone-but-remembered`（过期的最近项目）和 `/proj/not-in-list`（本机设备的文件夹对话，但文件夹不在列表里），对两者调 `selectFolder` 都弹上面那句。另一种可能是那一页还是上一轮部署前的旧页面（另一台电脑的文件夹还在），刷新/重启应用后会消失；这一轮把「侧栏里能点出这句提示」的入口本身去掉。

## 做了什么

- `knownFolders()`：桌面应用里最近项目先按外壳授权过的列表过滤，最后结果再过一遍；没授权过的路径不进左侧文件夹。网页版没有文件夹栏，行为不变。
- `folderChatVisible()`：带 `folderPath` 的对话，**先要求这个文件夹在这台电脑的列表里**，再比设备号（没有设备号的旧数据就是「文件夹在这台电脑的列表里」）。文件夹不在了的对话整条不出现，不再生成一个点不动的文件夹块 —— 这样侧栏里每一个文件夹都能选中，加号都能新建。
- 文件夹仍要重新授权才能回来：项目文件夹被挪走/改名/从外壳的文件夹列表里掉出去之后，里面的文件夹对话先隐藏；用「添加文件夹」把同一个路径重新选一次，文件夹和对话会回来（数据没删）。

## 验证

- 新行为判据先红后绿：`folder-device-scope-check.js` 加一条「侧栏只列这台电脑授权过的文件夹」——直接在发布版页面上跑，改之前 1 条红（列表里出现过期最近项目和文件夹不在列表里的对话），改完 ALL-GREEN；并断言列表里每个文件夹调 `selectFolder` 都不弹提示。
- 真 WKWebView：`folder-device-sidebar-fixture.js` 在页面里塞了过期的最近项目 `/proj/gone-but-remembered` 和一条「设备是本机但文件夹不在列表里」的对话。改之前 `FolderDeviceSidebarBrowserTest` 红：左侧是 `[/proj/mine, /proj/gone-but-remembered, /proj/not-in-list]`；改完只有 `/proj/mine`，DOM 里那两段文字都不在，只聊天仍在。
- 定向 34 条（`FolderDeviceScopeTest`、`NotebookDeviceIdTest`、`FolderDeviceSidebarBrowserTest`、`ChatOnlyRoundTest`、`ChatRowDeleteTest`、`AiComposerTest`、`PageSwitchSmoothnessTest`、`NewChatDraftTest`）全绿。
- 全量（`mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true`，`ZHIQU_SKIP_SANDBOX_TESTS=1`）：1600 项、1 失败、0 错误、283 跳过。唯一失败还是 `HarnessCliNodeSuiteTest` 里 `zhiqu-cli` 的 `exitlog.test.js` 要真终端（这层文件沙箱里 `pty.fork()` 报 `out of pty devices`），和第二百五十四轮同一个环境问题。
- 缓存令牌 `20261205-r264` → `20261205-r265`（全部 HTML 与 service-worker 一起换）。
- 2026-12-05 12:33 部署到线上（同上，`SKIP_NPM_CHECK=1 ENABLE_PINGLET=0`）。服务 `active`；线上 `service-worker.js` 和页面令牌都是 `20261205-r265`，`assets/pages/ai-assistant.js` 里有新的过滤判据；本站 200。

## 没做的

- 没重打桌面应用：没有外壳改动，页面部署后刷新/重启应用就生效。
- 旧页面上的那一段（另一台电脑的文件夹还在侧栏）要刷新/重启应用才会换成新页面；这一轮之后，就算路径真的不在本机，侧栏也不会再列出它，更不会再有能点出「没授权过」的文件夹。

## 结果

侧栏文件夹只来自外壳授权过的列表，加号只出现在真能用的文件夹上；文件夹不在本机列表里的文件夹对话先隐藏，把文件夹重新选回来就恢复。页面已部署到线上（2026-12-05 12:33，令牌 `20261205-r265`，服务 `active`）；桌面应用不用重打，刷新/重启一次就换到新页面。
