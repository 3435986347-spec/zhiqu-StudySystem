# 第三百零一轮：输入框照 Claude 收一版；文件夹里的对话不再挂项目

用户 2026-12-12（fork 出来的侧会话）：

1. 「现在在具体的文件夹里的对话，我之前提到过的不显示文件夹没有实现。」
2. 「要对齐 claude 的输入框显示的 ui 和 ux」，并附了两张截图（我们的输入区 / Claude 的输入区），要求「逐帧截图学习查看」。
3. 看过截图后补：「那一行输入框上面的小字去掉。」

## 查出来的

- 输入框上方的项目条（`#zq-ws-bar`）只在「只聊天」时收起来（第二百三十九轮，`data-chat-only`）；文件夹里的对话仍然挂着它。用户要的是：对话已经属于某个文件夹时，这一条不再出现。档位还要用，不能一起收。
- 输入区的结构还是第四十四轮的样子：输入框和一条工具（上传 / 档位 / 上下文 / 模型 / 发送）都装在同一圈边框里；和 Claude 的「框里只有 +、输入、发送，模型/档位在框下」不一样。
- Claude 的空态没有发送键，有字才在右侧露一个箭头；我们的发送键一直是一个填色方块，空着也在。
- 桌面应用的占位文字是「给 AI 发消息（⌘/Ctrl + 回车发送，回车换行，/ 看命令）」，太长；Claude 是「Type / for commands」。
- 命令行的底部状态行顺序是「档位 · 模型 · 上下文」，Claude 是「模型 · 思考档位 · 档位」在前。

## 最后做的

### 网页 / 桌面应用（同一份页面）

- `paintChatOnly()` 增加 `data-folder-hidden`：当前对话属于某个文件夹（`state.localChatFolder`，或 `state.notebooks` 里这个 notebook 的 `folderPath`）时，`#zq-ws-bar` 整条收起；档位不收。只聊天仍按第二百三十九轮把项目和档位一起收。样式只加了一条 `#zq-ws-bar[data-folder-hidden="true"]{display:none;}`。
- 输入区重排：`#zq-composer` 里新增 `.zq-composer-box`，框里是「圆形 +（上传）→ 输入 → 发送箭头」；`zq-composer-bar` 留在框下面，装档位、上下文圈、模型（思考档位仍在模型菜单里）。框的边框 / 背景 / 焦点光环都移到 `.zq-composer-box` 上。
- 发送键照 Claude：不铺底色，空着时 `opacity:0` 且不接鼠标，有字才露；生成中的转圈照旧。回车发送、Shift + 回车换行（用户说「继续改」）；发送键的 `aria-label` / `title` 改成「发送（回车）」，命令面板开着时回车仍是选命令。
- 占位文字改成「输入 / 查看命令」；网页版仍是「今天想先处理什么？」。
- 缓存令牌 `20261211-r306` → `20261212-r301`（所有 HTML 的 `?v=`、`service-worker.js` 的 `ZHIQU_CACHE`、CLAUDE.md 同步）。
- 用户说「输入框上面的小字去掉」：预览截图里那行说明删掉重拍；应用里文件夹对话上方的项目条也由 `data-folder-hidden` 收起。

### 命令行

- 底部状态行改成 Claude 的顺序：「模型 · 思考档位 · 档位 · 上下文」（`cli.js` 的 `footerText`）。
- 输入框空着时在光标右侧画一行灰色的「输入 / 查看命令」（`render/composer.js` 的 `COMPOSER_HINT`、`ui/composer.js` 的 `composerHint()`）；第一个键按下后 `refreshComposer` 重画，占位自然消失。框线 / `›` 提示不动。
- 版本号 1.4.4 → 1.4.5（只改 `zhiqu-cli/package.json`；版本唯一出处，`src/version.js` 从它读；未发 npm、未部署）。

## 判据

- 新行为判据 `ws-bar-check.js` 最后一条：文件夹里的对话 `data-folder-hidden=true`、档位仍是 `data-chat-only=false`；本机文件夹对话同样；只聊天仍两项都收。先在旧实现上跑红（`chatFolderOfCurrent is not defined`，23 条全红），实现后 ALL-GREEN。
- 新结构判据 `AiComposerTest.输入框照Claude收一版`：`.zq-composer-box` 里有上传/输入/发送，状态行在框下且有档位/思考/上下文/模型；`.zq-composer` 不再有边框，`.zq-composer-box` 有；发送键透明、空着隐藏；文件夹隐藏规则存在。把 HTML/CSS 临时退回 HEAD（第三百轮）跑 —— 红：「没有 .zq-composer-box（输入框那一圈）」；恢复后绿。
- `AiComposerTest` 16/16；输入区相关 12 个类 62/62 绿（AiComposer / AiContextUsage / ChatOnlyRound / ChatRowDelete / AiLook / InlineStyleRatchet / AiDecision / StaticAssetCacheToken / PageModules / FrontendTokenAndDate / DesignTokens / IconSet）。
- 网页回车判据 `slash-check.js` 改成「普通的话回车就发」；把发送分支临时关掉跑红（7 条红），恢复后 ALL-GREEN。
- 命令行占位判据 `cli-surface.test.js` 新增一条：空着时有「输入 / 查看命令」，打字后消失。把 `composerHint` 临时改成返回空跑红（1 条红），恢复后 38/38 绿。
- 命令行 `node --test test/cli-surface.test.js test/claude-parity.test.js` 83/83 绿；`test/selfupdate.test.js` 15/15 绿（版本号从 `package.json` 读，不写死）。全量 `npm test` 后台还在跑，这一轮没等到结果。
- 预览里拍过空态和有字态两张图给用户看；空态没有发送键，有字才露箭头，项目条不在。

## 没做的 / 下一轮

- 没有提交、没有部署、没有发 npm、没有重打桌面应用。网页改动部署后生效；桌面外壳没改，不用重打包。
- 命令行全量 `npm test` 还在后台跑，结果出来再补。
