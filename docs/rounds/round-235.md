# 第二百三十五轮

以前在本机开过的文件夹，和文件夹里的对话，重新出现在左侧。缓存令牌 `20261204-r241`。

新外壳只认自己这次书签里的文件夹。以前开过的记在这台电脑的 `~/.zhiqu/app-sessions.json`，本机后端选过的记在 `~/.zhiqu/workspace-state`。对话在各项目的 `.zhiqu/sessions/*.jsonl`。索引 `setup.json` 里没有的，也从记录文件把第一句用户的话找回来当标题。

网页连着本机后端时走 `/workspace/remembered-folders`（只认本机请求）。桌面应用由外壳读同一份。生产网站上看不到用户电脑上的文件夹。写和跑命令仍然只认在外壳里选过的文件夹。

## 怎么验证

- 只有 jsonl、没有索引时，`LocalSessionIndexTest` 红在找不到 `old-1`，补上找回之后绿。
- 家目录和没有 `.zhiqu` 的路径不进列表，`RememberedFoldersTest` 钉着。
