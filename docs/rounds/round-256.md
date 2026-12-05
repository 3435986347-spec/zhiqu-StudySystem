# 第二百五十六轮

以前用命令行 / 本机后端跑过的文件夹：从它的加号新建、或往里面发消息，先让系统「选文件夹」选一次，不再等发出去才被外壳拒。缓存令牌 `20261205-r266`。

## 为什么

用户 2026-12-05 截图：左侧「test」文件夹下面有命令行记录，点右侧加号新建对话，输入框下方红色提示「这个文件夹还没在「选文件夹」里选过」；用户说「这个 test 就是本机的文件夹」。

查下来是桌面外壳里**两种「文件夹」被页面当成了同一种**：

- 外壳的 `status.folders`（`visibleFolders()`）＝ `LocalFolders`（在系统「选文件夹」框里真选过的，能跑命令、能写文件）＋ `LocalHistory.roots()`（`~/.zhiqu/app-sessions.json` 和 `~/.zhiqu/workspace-state*` 里记的，只给「读以前的记录」用）。
- 这台机器上 `~/.zhiqu/workspace-state.json` 里记着 `/Users/hmz/Developer/test`，`LocalHistory` 因此把它列出来；但外壳的 `LocalFolders` 里只有仓库文件夹 —— 这台机器上只在这个文件夹里用命令行 / 本机后端跑过，没在桌面应用的「选文件夹」框里选过它。
- 页面把 `status.folders` 当成全都能跑：加号照出，`selectFolder` 按页面自己的「授权过了」判过去；到真的建文件夹对话 / 起本机一轮时，外壳用 `LocalFolders` 拦下来，弹的正是「这个文件夹还没在「选文件夹」里选过」（这句是外壳的，不是上一轮页面那句「还没在本机授权过」）。

## 做了什么

- 页面加了一个「这个文件夹能不能真跑」的探测：`localCall({action:'read', folder, path:'__zhiqu_probe__'})`。外壳的 `read` 只对 `LocalFolders` 放行，没授权的在进 `read` 之前就拒了；探测结果按文件夹缓存（旧外壳不认 `read` 时按授权过处理，别让探测本身挡路）。
- 加号（`prepareFolderChat`）和建文件夹对话（`startFolderChat`）：先探测；没真授权就弹「这台电脑还没在「选文件夹」里选过它」并打开系统的选文件夹框，选回来记成可跑、接着新建（加号会自动接着开）。
- 发送前（`sendAiMessage`）：要用文件夹里这一轮之前同样先探测；没授权就把「发送中」收回来、弹同一句和选文件夹框，文字和附件都留着。这样不会再先建对话、再在本机那一轮被外壳拒掉。
- 网页（连本机后端那种）没有外壳桥，不探测、行为不变。
- `slash-check.js` 的「发出去的那一刻字就清了」改成等这一轮异步走完再断言（探测是异步的；清空仍在同一轮里完成，用户看不见这一拍）。

## 验证

- 新行为判据先红后绿：`folder-device-scope-check.js` 加两条 —— 这个文件夹的加号先弹选文件夹（改之前根本不会弹）、没授权时发消息不建对话 / 不起本机一轮、文字留着，选回来之后再发能正常走本机一轮（改之前 pick 0 次）。改完 ALL-GREEN。
- 真 WKWebView：页面样本里加了只能读历史的 `/proj/history`（外壳 `status.folders` 有、`read` 会拒），真点它的加号：`pick` 一次、提示里有「选一次」、选回来后当前文件夹变成它。`FolderDeviceSidebarBrowserTest` 绿；改之前没有 pick、选不回来。
- 定向 35 条（`FolderDeviceScopeTest`、`NotebookDeviceIdTest`、`FolderDeviceSidebarBrowserTest`、`ChatOnlyRoundTest`、`ChatRowDeleteTest`、`AiComposerTest`、`PageSwitchSmoothnessTest`、`NewChatDraftTest`）全绿；`slash-check`、`new-chat-draft-check`、`local-session-delete-check`、`stream-reattach-check`、`plan-stream-check` 也全绿。
- 全量（`mvn -o clean test -Dzhiqu.skipDockerTests=true -Dzhiqu.skipSandboxTests=true`，`ZHIQU_SKIP_SANDBOX_TESTS=1`）：1601 项、1 失败、0 错误、283 跳过。唯一失败还是 `HarnessCliNodeSuiteTest` 里 `zhiqu-cli` 的 `exitlog.test.js` 要真终端（这层文件沙箱里 `pty.fork()` 报 `out of pty devices`），和上两轮同一个环境问题。
- 缓存令牌 `20261205-r265` → `20261205-r266`（全部 HTML 与 service-worker 一起换）。

## 没做的

- 没重打桌面应用：没有外壳改动，页面部署后刷新/重启应用就生效。
- 历史文件夹还是会列在左侧（那是第二百三十五轮要的，能看以前的记录）；这一轮只是不会让它看起来「能跑」——第一次用它会弹一次系统的选文件夹框。

## 结果

以前跑过的文件夹还留在左侧、旧记录照样能看；要在这里新建对话 / 跑命令，第一次会弹系统的选文件夹框，选一次之后就和正常文件夹一样。页面已部署到线上（2026-12-05 12:45，令牌 `20261205-r266`；线上 `service-worker.js` / 页面令牌都是 r266，`assets/pages/ai-assistant.js` 里有 `folderRunnable`），服务 `active`；桌面应用不用重打。
