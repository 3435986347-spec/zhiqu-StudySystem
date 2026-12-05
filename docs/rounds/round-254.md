# 第二百五十四轮

只聊天照旧全设备同步；带文件夹的对话按设备隔离。缓存令牌 `20261205-r264`。

## 为什么

用户 2026-12-05：「排查一下为什么现在 zhiqu 应用在另一台电脑上使用的时候会显示别的电脑的文件夹和对话。」查下来不是账号串了，是第二百三十七轮（2026-12-03，`V51`）把「这属于哪个本机文件夹」存进了账号级的 `ai_notebook.folder_path`，而左侧把**所有**带这个字段的对话都当成「这台电脑的文件夹」画出来：另一台电脑上 `/api/ai/notebooks` 照样返回第一台电脑的文件夹路径和对话，页面就给它们新建文件夹分组、默认展开。只聊天列表又明确把带 `folderPath` 的排除，所以它们唯一的出口就是这个假文件夹。

用户定了语义：**只聊天都能看到，带有文件夹的按设备隔离。**

## 做了什么

- `V52__ai_notebook_device.sql`：`ai_notebook` 加可空的 `device_id VARCHAR(64)`。只聊天不写；旧数据也没有，照样合法。
- 后端：创建文件夹对话、空白对话首发补记文件夹时存设备号（`normalizeDeviceId` 只收 8–64 位字母 / 数字 / 下划线 / 连字符，坏参数当成没带，不 500）；`notebookRow` 把它交给页面。`listNotebooks` 仍然按账号返回 —— 设备号是显示层的隔离依据，不是权限（同一个账号在两台电脑上本来就是同一份数据）。
- 页面：
  - 设备号存在这台设备的 `localStorage`（`zq.device.id`，`crypto.randomUUID` 优先，没有就随机）；不进账号设置、不跟到别的电脑。
  - `folderChatVisible(nb, folders)` 是唯一判据：没有 `folderPath` 的只聊天永远可见；有设备号的只有设备号一致才可见；旧数据没有设备号、且文件夹属于这台电脑时才可见；网页没有文件夹栏，文件夹对话一律不显示。
  - 左侧文件夹（`loadLocalChats`）和启动选中（`loadAiNotebooks`，包括「记住的上一段」回退）都过这条判据；账号里全是别的设备的文件夹对话时落在空白新对话上。
  - 启动时工作区先开始拉（`workspaceLoad`），Notebook 选中那一步等它 —— 旧数据得先知道这台电脑有哪些文件夹，否则会先闪一下别人的文件夹对话。
- 清掉站点数据会换一个新设备号：带旧设备号的文件夹对话在这台电脑上也看不到了（旧数据没有设备号的仍按「本机知道这个文件夹」认）。文件夹对话只在这台电脑的桌面应用里出现，本来就是本机上下文；没有做恢复入口。

## 验证

- 新行为判据先红后绿：`node src/test/resources/js/folder-device-scope-check.js` 直接跑发布版页面实现，共 7 条。改之前 7 条全红（左侧出现别的设备同路径的、另一台电脑的文件夹被画出来、启动自动打开别人的文件夹对话、创建不带设备号）；改完 ALL-GREEN。
- 扰动：在页面副本上删掉侧栏那一句 `folderChatVisible(nb, folders)` → 2 条红；把启动选中的 `visible` 过滤改成全放行 → 2 条红；把服务端设备号正则从 `{8,64}` 改成 `{1,64}` → `NotebookDeviceIdTest` 红（`expected: <> but was: <short>`）。都恢复后再跑绿。
- `FolderDeviceScopeTest`（行为 + 迁移 / 实体 / 服务 / 页面接线）3 条、`NotebookDeviceIdTest` 1 条通过。
- 真浏览器：`FolderDeviceSidebarBrowserTest` 在无窗口 WKWebView（macOS，真 WebKit）里打开由 `folder-device-sidebar-fixture.js` 生成的页面 —— 整份内联的是发布版 `ai-assistant.js`，只有桥和账号数据是桩。真跑 `loadLocalChats` 后读回左侧 DOM：文件夹只剩 `/proj/mine`，下面只有 `app-1`（这台设备的）和 `app-3`（没有设备号的旧数据），另一台设备同路径的 `app-2`、另一台电脑的 `app-4` 以及 `/Users/other/proj` 都不在；只聊天那一行还在。页面在 WebKit 里零报错。
- 全量回归撞出一个和这一轮无关的旧夹具缺口，顺手修了（只改测试）：第二百五十轮起首发会 `POST /ai/notebooks/{id}/auto-title`，而 `new-chat-draft-check.js` 的桩把这条也算进「创建 Notebook」，三条从那时起一直红。现在桩只记创建那条，`NewChatDraftTest` 绿；拿 `git show HEAD:` 的页面文件跑过，确认不是这一轮带进来的。产品代码没动。
- 全量（`mvn -o clean test -Dzhiqu.skipDockerTests=true`）：1600 项、1 失败、0 错误、283 跳过。唯一失败是 `HarnessCliNodeSuiteTest` 里 `zhiqu-cli` 的 `exitlog.test.js` 要真终端：这台开发机跑在这层文件沙箱里，`pty.fork()` 报 `OSError: out of pty devices`；同一套里的沙箱探测用 `ZHIQU_SKIP_SANDBOX_TESTS=1` 跳过，`JsCodeAgentSandboxTest` 用 `-Dzhiqu.skipSandboxTests=true` 跳过（它们的报错本来就让「真跑在另一层沙箱里」这么写）。都不是这一轮的改动。
- 缓存令牌 `20261204-r263` → `20261205-r264`（全部 HTML 与 service-worker 一起换）。
- 2026-12-05 12:11 部署到线上（`ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" SKIP_NPM_CHECK=1 ENABLE_PINGLET=0 bash deploy/ubuntu/deploy-from-dev.sh`；本轮没动命令行和 Pinglet）。服务 `active`；Flyway 校验 52 个迁移、从 51 迁到 52（`ai notebook device`）成功；线上 `service-worker.js` 和页面令牌都是 `20261205-r264`，`assets/pages/ai-assistant.js` 里有 `folderChatVisible` / `zq.device.id`；`https://zhiqustudy.com/` 200。

## 没做的

- 没重打桌面应用：这一轮没有外壳改动，页面和迁移已经随部署生效，桌面应用不用重装；旧缓存刷新一次（或重启应用）就换到新页面。
- 这不是权限边界：同一个账号在别的设备上仍能通过接口拿到这些对话（账号数据本来就是这样）；这一轮管的是「界面上不出现、启动不自动打开」。
- 清站点数据后的恢复入口没做（见上）。

## 结果

只聊天照旧全设备同步；带文件夹的对话只出现在创建它的那台设备上（左侧不画、启动不自动打开）。旧数据在原来那台电脑上按「本机知道这个文件夹」继续可见，别的电脑看不到。页面和后端都改完并部署到线上了（2026-12-05 12:11，Flyway 从 51 迁到 52 成功，服务 active）；桌面应用不用重打，刷新/重启一次就换到新页面。
