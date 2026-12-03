# 第二百三十二轮

只聊天，不必先选文件夹，也不必先起名字。缓存令牌 `20261204-r234`。

Claude 的对话页：点新对话就进空白页，标题是第一句话总结出来的，之后点标题就能改。左侧是对话；本机还要能找回以前选过的文件夹，点开看到原文。网页上不列文件夹。

这一轮做到：

1. 「新对话」直接打开空白页。名字先叫「新对话」，第一句话落库之后由模型起一个不超过 20 字的标题。还是占位名才写回去，用户已经改过的不盖。
2. 页头标题可以点开改：输入框里改完回车或点别处就保存，Esc 取消。侧栏每一条只聊天右边有菜单，重命名和删除。
3. 网页左侧只有「只聊天」。命令行存档和已经绑在文件夹上的 `app-` 对话不出现在这里。
4. 桌面应用左侧先是只聊天，下面是这台电脑选过的文件夹。点开里面的对话：应用自己的那段打开原来的记录；命令行的那段读 `.zhiqu/sessions/<id>.jsonl` 里的原文（不跟出文件夹，工具输出不进页面）。

## 怎么验证

- `ChatTitleTest`：把标题上限改成 2 时，10 个字的标题被截断，判据红。
- `LocalSessionIndexTest`：不再跳过 `tool` 时，正文里出现「秘密工具输出」，判据红。
- `ChatOnlyRoundTest`：把「请填写名称」加回脚本时红。
- 真浏览器：点「新对话」没有弹窗；点标题变成输入框；侧栏是「只聊天」。

## 结果

- 把标题上限改成 2 时，`ChatTitleTest` 红：期望「整理周计划」，实际「整理」。恢复后绿。
- 正文不再跳过 `tool` 时，`LocalSessionIndexTest` 红：期望 `[user, assistant]`，实际多了 `tool`。恢复后绿。
- 把「请填写名称」加回脚本时，`ChatOnlyRoundTest` 红。恢复后，`ChatOnlyRoundTest`、`LocalSessionIndexTest`、`ChatTitleTest`、`AiComposerTest`、`PanelMotionTest`、`SharedLayerLookTest`、`PageHeadTest`、`AiLookTest`、`WorkspaceControllerGuardTest`、`StaticAssetCacheTokenTest`、`ClaudeMdTest` 全绿。
- 真浏览器：对话列表一打开就在。点「新对话」没有填名字的窗口，页头是「新对话」。发出第一句后标题换成那句话的开头，点标题变成输入框，回车后页头和侧栏一起改。`…` 菜单是重命名和删除，Esc 只关掉菜单，侧栏还开着。网页列表里没有命令行存档。预览里的标题是替身按第一句截出来的；正式环境走模型，并只在标题还是「新对话」时写回。
