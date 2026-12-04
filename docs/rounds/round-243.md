# 第二百四十三轮

新对话先打开空白编辑态，首次发送后才创建并归入文件夹。缓存令牌 `20261204-r252`。

用户定了两个入口：顶部「新对话」沿用上次文件夹，文件夹右侧「＋」预选该文件夹；都允许发送前更改，未发送时不在侧栏出现「未命名对话」。

## 改动

- 顶部新对话与文件夹加号都只准备 `freshChat` 空白草稿，暂不创建 Notebook 或侧栏记录。首次发送根据当前选择创建，之后归入文件夹；只聊天入口保持独立，不带文件夹。
- 文件夹是最后一次选择的目录，包含网页连接本机后端时明确点击的文件夹；移除复用其他未命名占位 Notebook 的逻辑，避免新草稿落到旧记录里。
- 首次创建时把输入框草稿迁移到新 Notebook，保留待发附件。原来选附件会先调用 `ensureAiNotebook` 创建一条记录；现在仅空白新对话把 File 和预览暂存在本地，首次发送创建后再上传。已有会话的上传方式不变。
- 创建和首次上传尚未完成时，重复发送、新建、目录及已有会话切换短暂拦截，避免迟到回包覆盖新草稿、清空附件或写入错误目录。创建失败仍可重试；上传失败保留文字和文件，重试复用已创建的 Notebook。初始化结束后，回答生成期间仍可正常切换会话。

## 验证

- `new-chat-draft-check.js` 运行发布页面的真实入口和首次发送分支，最终 15 项通过。顶部新建、文件夹加号、占位复用、附件提前创建、上传失败重复创建等旧行为均先见断言红后修；网页文件夹首发也先复现错误归属再修复。草稿迁移、初始化目录锁和只聊天锁另做隔离扰动，断言均见红；仅在 `/tmp` 把发送的附件 ID 改成错误的正数时，发送 body / 用户附件的一致性断言也会红。
- workspace、slash、拖放、CLI 记录步骤与原步骤渲染的定向 Node 检查通过。`NewChatDraftTest` 把新行为接入 Maven；主 agent 统一 `mvn -o clean test` 的相关组合 69 条通过，Failures / Errors / Skipped 都为 0，包含真实 Swift 编译执行、Windows 源码契约、缓存、页面模块、设计约束和文档索引。扩展压力发现并修复下面的导航竞态后，受影响的 NewChatDraft / ChatOnlyRound / TraceStepsRendering 再跑 7 条全部通过、零跳过。日志 `/tmp/zhiqu-r243-final-tests.log` 和 `/tmp/zhiqu-r243-navigation-regressions.log`。

## 连点暴力测试

用户另行明确要求做连点暴力测试。使用实际 HTML / CSS / 页面模块，在本机隔离浏览器中以原生 `page.mouse.click` 连点；API 和本机模型传输由测试替身收集时序，不调用真实模型。创建响应通过测试传输层的 Promise gate 暂缓，不改产品时钟、动画或定时。

- 首轮 30 轮、1470 次原生点击通过，覆盖 New、文件夹加号、发送、目录 / 项目菜单和只聊天入口；首轮尚未混入已有会话行。
- 首轮每轮发送前反复 New / 加号 20 次，不产生 Notebook POST 或侧栏占位；首次创建尚未返回时再混合连点 27 次，新建、文件夹和草稿保持一致。释放响应后，每轮恰好 1 次创建、1 次本机 run、1 次 desktop-turn 归档。
- **扩展发现并修复 1 个实际附件丢失竞态**：Alpha 新对话附文件后首次发送，创建请求未返回时点 Beta 已有应用对话，`openLocalChat` 会清掉附件；放开创建后消息仍发送，但上传和附件 ID 均为空。实际浏览器先见红，再给 `openLocalChat`、`openChatNotebook` 和旧 `data-notebook` 三个入口补同样的初始化保护，四个实际 VM 入口样本见红后转绿。原失败样本重载修复版后附件保留并真实进入发送 body，证据 `/tmp/zhiqu-errorbranches-existing-race-fixed.json`。
- **修复后重新暴力跑 30 轮，每轮 61 次，共 1830 次可信原生点击**，每轮附一个本地 File，新增已有应用对话、普通聊天、CLI 记录各 3 次点击。创建 / 上传 / run / 归档各 30；重复、错归、丢稿、丢附件、console / pageerror 均为 0。另 3 次点击确认初始化后普通聊天、应用对话和 CLI 记录导航恢复正常，总可信点击 1833、非可信 0。
- 独立错误分支浏览器复核 5 组：创建失败后连发重试不重复创建；部分上传成功后失败，重试顺序为 one / two / two，只补失败文件，最终两个附件 ID 与发送 body 一致；原导航竞态也转绿。浏览器错误和警告均为 0。
- 主 agent 独立读取最终 JSON，核对逐轮恰好一次创建 / run / 归档、附件上传一次、目标目录、零丢失及 create ≤ run ≤ archive 时序全部通过。最终记录 `/tmp/zhiqu-folder-draft-browser/stress-report-final.json`，可重跑脚本为同目录 `stress-navigation.js` / `server.py`；旧版本记录另存 `stress-before-navigation-guard.json` / `.js`。最终截图为本次 visualizations 目录的 `draft-navigation-stress-1.png`、`10.png`、`20.png`、`30.png`（完整文件名带相同前缀）。

缓存令牌同步到全部 HTML、Service Worker 和 CLAUDE.md。源码已更新，未部署到线上。
