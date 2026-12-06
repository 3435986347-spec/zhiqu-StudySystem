# 第二百六十七轮：可编程检查（check_page / view_shot）

## 计划

起因：第二百六十五轮那次对比诊断里，「zhiqu 的模型写不出 MiniMax Code 那样的自动检查」是三条根因之一。沙箱里起不了浏览器是安全边界，不能拆；`preview_page` 又只能给一张图。模型没法在页面里量东西、点按钮、等状态、读像素，也没法回看之前截过的图。

这一轮把「看页面」从一张图扩成可编程的检查：

1. 新工具 `check_page`：模型写一段 async JS（函数体，可以 `await`），在**页面里**跑（CDP `Runtime.evaluate` + `awaitPromise`），把 `return` 的 JSON 带回来；页面报错一并带回；默认附一张跑完时的截图。脚本在页面里跑，不在 Node 里跑，所以不碰沙箱边界。
2. 页面里注入一个 `zq`：`wait` / `waitFor` / `click(选择器)` / `drag` / `rect` / `text` / `errors` / `raf` / `grab`（读画布像素，WebGL 画布也能读）/ `luma` / `diff`（逐像素亮度差）/ `shimmer`（慢速变化下亮度来回跳变的像素）。
3. 截图可回看：`preview_page` / `check_page` 的截图存进 `<工作区>/.zhiqu/shots/`（PNG，总量上限 40MB），新工具 `view_shot` 按区域裁剪、放大后重看。上下文「只留最近 2 张」不动。
4. 接进工具下发、循环、提示词和文档。
5. 判据先红后绿；本机真跑（用户的 Lloyd's 页：量按钮和画布是否重叠、点各个视角、转动时测闪烁；死循环超时后下一次预览照常）；命令行全量。

几条设计上的取舍：

- 脚本在页面里跑（和页面自己的脚本同一个环境），不是 Node：拿不到 `require` / `process`，不碰用户的文件。
- 返回值在页面里就 `JSON.stringify` 并限长（20 万字），再带回 Node：CDP 的单帧上限是 12MB，超了连接会断。
- `zq.grab()` 返回的是句柄（像素留在宿主进程里），`toJSON` 写明怎么用；直接 `return zq.grab()` 不会被报成 `{}`。
- 合成事件和 WebKit 助手那边同一套（指针捕获换成空函数），`isTrusted` 为 false，工具说明里写明。
- CDP 连接一旦断开（超大回包、套接字出错、对端关闭），这一次预览就作废、下次重新起浏览器，不留一个死连接。

不做：系统 WebKit 助手这条路先不支持脚本（`check_page` 返回明确的错误）；不动沙箱；不提交、不发 npm、不重打桌面应用。

## 结果

### 改了什么

- `zhiqu-cli/src/tools/preview.js`
  - PNG：抽出 `decodePng`，新增 `encodePng` / `cropImage` / `cropPng`（`analyzePng` 改用 `decodePng`，行为不变）。
  - 像素统计放在宿主这头：`pixelLuma` / `pixelDiff` / `pixelShimmer`。
  - `ZQ_SCRIPT`：页面里的 `zq`；读像素走检查通道（`Runtime.addBinding` + `Runtime.bindingCalled`：页面里喊一声，宿主截当前画面、给了选择器就裁那一块，算好回话）。
  - `checkExpression`：包装脚本，返回值在页面里序列化并限长。
  - `PreviewSession.check`（等页面启动完 → 登记通道 → 注入 `zq` → 跑脚本 → 页面报错 → 可选截图）、`applyViewport`（会话里换尺寸）、`recover`（连接断了作废、下次重起；`show` 也走它）。
- `zhiqu-cli/src/tools/cdp.js`：`on`（事件订阅）、`dead`（已断开）、对端关闭算断开、断开后调用立刻失败、失败时清定时器。
- `zhiqu-cli/src/tools/local.js`：`check_page` / `view_shot` 两个工具、`saveShot`（存 `.zhiqu/shots/`，40MB 上限，草稿模式不落盘）、`pruneShots`、`formatJson`；两条预览分支都存截图。
- `zhiqu-cli/src/agent.js`：下发两个工具、循环里分派、带图消息的说明按工具区分。
- `zhiqu-cli/src/prompt.js`：一句「页面类的活别只看图猜」。本机 `~/.zhiqu/system.md` 是旧的，这一句要删掉它才会重新生成。
- 判据：`zhiqu-cli/test/check-page.test.js`（新，18 条）；`cache-usage.test.js` / `clear-and-summary.test.js` 各一处改成工具表不随机器变。

### 判据与扰动

- 18 条新判据；42 处扰动逐条见过红（备份在 `/tmp/zq-perturb/bak267`，恢复用 `cp` + `touch`）；「提前返回也要收尾」那条是先红后绿。
- 真跑和判据照出的真问题（都已修，并各自补了判据）：
  1. 在页面里读 WebGL 画布是全黑（页面不是每帧都重绘，合成之后缓冲就空了）→ 改成宿主进程截当前画面。
  2. 同一个浏览器会话里换视口尺寸不生效（窄窗检查量到的还是宽窗）→ `Emulation.setDeviceMetricsOverride`。
  3. 脚本一上来点按钮会丢（页面启动链还没走完）→ 先等探针回包。
  4. CDP 连接失败时不清定时器（进程被吊住 15 秒）、对端关闭不算断开 → 都修了。
  5. `cropPng` 指定放大倍数被覆盖成 1（重构时引入）→ 修。
  6. 脚本出错 / 没 return / 没跑起来这些提前返回的路没取消订阅、没清掉截下的画面（顾问照出来的）→ `try / finally` 收尾。
- 两条既有判据（`cache-usage`、`clear-and-summary`）因为工具表变大越线：它们用真 `LocalTools`，带不带预览类工具取决于机器上有没有浏览器。改成固定「没有浏览器」，不再随机器变。

### 真跑（临时工作区里的 Lloyd's 页拷贝，没有往用户的项目里写东西）

- 宽 1440×900：工具栏 (0,852,1440×48)、画布 (0,0,1440×852)，不重叠，按钮都在工具栏里。
- 窄 390×844：工具栏 (0,766,390×78)、画布 (0,0,390×766)，不重叠，按钮都在工具栏里。
- 点三个视角：点完 `aria-pressed` 都是 true。
- 转动：前后两张平均亮度 133，428,084 个像素变化（34.9%）；慢速转动（每步一次 0.5 像素的拖动）12 帧里亮度来回跳变 ≥ 3 次的像素 36,750 个（3.0%）—— 这是这个页面自己的数字，没有和别的产品比。
- 死循环 5 秒被停下，之后 `preview_page` / `check_page` 都正常。
- `view_shot` 裁出底部工具栏那一块。
- 命令行全量：1083 项、1059 过、1 失败（`windows-direct.test.js` 那条要外网 / Windows 直通的环境用例）、23 跳过。

### 成本与已知边界

- 有浏览器的用户每次请求的工具表多约 1000 token（`check_page` 688 + `view_shot` 312，估算）。
- 系统 WebKit 那条路不支持 `check_page`（返回明确的错误）。
- `click` / `drag` 是页面里合成的事件，`isTrusted` 为 false。
- `zq.grab` 每次由宿主进程截一张图：12 帧的 `shimmer` 要几秒。
- 截图存进工作区 `.zhiqu/shots/`，总量上限 40MB。
- 桌面应用里的宿主要重打才有这一轮；命令行要发 npm。已提交（`884f4d4a`）；没有推送。
