# 第二百三十轮

AI 助手这一轮只换左右栏的样子和数据来源。缓存令牌 `20261203-r231`。左侧标题下不再放「点开看里面的对话」。

Claude 对话页的左侧是一列聊天，没有文件夹树，右侧也没有文件栏。用户要的是 Claude Code 那种：左侧是本机文件夹和里面的对话，命令行的记录算在这个文件夹里；上传和产物在右边。

这一轮做到：

1. 左侧标题是「文件夹」。下面先列本机打开过的文件夹（当前工作区、桌面授权过的、这台浏览器记得的最近项目），点开才是这个文件夹里的对话。每个文件夹只读它自己的 `.zhiqu/setup.json`。没有文件夹就写「还没有文件夹」，并给「添加文件夹」。不读 jsonl 正文。
2. 点 `app-<编号>` 的记录，打开原来那条应用对话。命令行的记录先只标出标题，正文留到下一轮。
3. 上传文件和 URL、已上传的资料、产物，都在右侧。
4. Notebook 列表从界面上拿掉。新建对话的按钮还在（斜杠命令 `/new` 仍点它），消息仍走原来的接口。

番茄钟和任务页的按下反馈在第二百二十七轮，这一轮不混进去。

## 怎么验证

- `LocalSessionIndexTest`：删掉对 `../escape` 的拒绝时变红。
- `WorkspaceControllerGuardTest`：新接口第一句是 `requireLocal()`。
- 真浏览器：左侧是「文件夹」，右侧是「上传」和「产物」，不再看到 Notebook 列表。

## 结果

- 把 `../escape` 的拒绝拿掉时，`LocalSessionIndexTest` 红：期望 `[app-12, 20261203-120000-ab]`，实际多了 `../escape`。恢复之后，`LocalSessionIndexTest`、`WorkspaceControllerGuardTest`、`PageHeadTest`、`PageModulesTest`、`AiComposerTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest` 全绿。
- 真浏览器：左侧标题只剩「文件夹」。下面是「计算机系统」（展开，两条对话）和收着的「计算机网络」。标题下没有「点开看里面的对话」。
- 点一条当前账号没有的 `app-` 记录，留在这一页，只显示标题。不再因为「无权限」被送去登录。命令行记录的正文仍不读。
