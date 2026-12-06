# 第二百六十六轮：没有 Chrome 的机器上，预览这条链路

## 计划

起因：用户拿同一句提示词在 zhiqu 和 MiniMax Code 上各做了一遍「伦敦劳埃德大厦 3D 网页」，觉得 zhiqu 的效果不如。先做的是诊断（没改代码），结论里和这一轮有关的是：这台机器 `/Applications` 里没有 Chrome，`preview_page` 退到了系统 WebKit 助手 `zhiqu-webkit-shot`，而那条路只剩「一张静态图」——

- 助手的窗口放在屏幕外（`-32000,-32000`），WebKit 当它不可见，`requestAnimationFrame` 一次都不触发（实测 `raf=0`；只把窗口挪到屏幕内 `(0,0)` 再跑，`raf=36`）。模型看不到动画和过渡，只能把页面的启动链改成 `setTimeout`。
- 加载完 0.6 秒就截图退出，探针要等加载完 1.5 秒 / 3 秒才回传，所以 40 张截图里 39 张写着「没收到页面的回传」，模型拿不到页面的报错。
- 渲染器标签是硬编码的「软件渲染（SwiftShader），不是这台机器的 GPU」，实测是 `Apple GPU`。模型信了这条假信息。
- 这条路不能点、不能连拍（`local.js` 直接拒绝）。

另外查到一个现成的解法：仓库里已经写好的 Chrome CDP 路径（能点、能连拍、留着同一个浏览器、先试 Metal）接本机 Playwright 缓存里的 `chrome-headless-shell` 完全可用（真实 GPU、3 秒出图、探针回包正常、点击生效）。

这一轮只修「看页面」这条链路里已经证实的缺陷：

1. `webkit-shot.swift`：窗口放到屏幕内并设成完全透明（rAF 恢复）；加载后等探针回包再截图（最多 15 秒，不再写死 0.6 秒）；支持连拍（间隔 200ms）；支持动作（页面里合成指针 / 鼠标 / 键盘事件）。
2. `preview.js`：探针回包带上真实渲染器（`WEBGL_debug_renderer_info`），页面情况照实写；`screenshotPage` 不再硬编码「软件渲染」；动作与连拍张数传给助手；多帧算帧差。
3. `local.js`：一次性路径放行动作与连拍（打开本机端口仍不支持）。
4. `findChrome`：找不到已安装的浏览器时，再找 Playwright 缓存里的 Chromium，最后才退回系统 WebKit。
5. 判据先红后绿；再用本机真跑验证（rAF 计数页、用户的 Lloyd's 页点击与连拍）。

不做：不动沙箱边界（沙箱里起不了浏览器是安全边界）；不重打桌面应用、不发 npm、不提交。

## 结果

### 改了什么

- `zhiqu-cli/src/tools/webkit-shot.swift`（系统 WebKit 助手）
  - 窗口从屏幕外挪到屏幕内 `(0,0)`，设 `alphaValue = 0`、`ignoresMouseEvents`（用户看不到、点不到）。
  - 加载后等探针回包（轮询 `window.__zhiquProbeDone`，最多 15 秒且不超过总超时；页面里没有探针就只等 0.6 秒），不再写死 0.6 秒。
  - 支持动作：`wait` / `click` / `drag`（分 8 步、每步隔一帧）/ `key`，在页面里合成指针 / 鼠标 / 键盘事件；指针捕获换成空函数（three.js 这类库一上来就 `setPointerCapture`，合成事件没有活动指针会抛异常）。
  - 支持连拍：N 张、间隔 200ms；最后一张写 `out`，前面的写 `out.1 … out.N-1`。
  - 参数：前 5 个不变，后两个是动作 JSON 和连拍张数（没给就当空、1 张）。
- `zhiqu-cli/src/tools/preview.js`
  - 探针回包多了 `renderer`（页面里用 `WEBGL_debug_renderer_info` 读到的真实渲染器；页面没有画布就不读），回传完在页面上留 `window.__zhiquProbeDone`。
  - 新增 `rendererLabelOf`；`describePage` 优先用探针读到的渲染器；`screenshotPage` 不再写死「软件渲染（SwiftShader）」。
  - `shoot` 把动作和连拍张数传给助手；`screenshotPage` 接多帧、算帧差（和 Chrome 那条路同一句）。
  - 新增 `cachedChromium`；`findChrome` 在装好的浏览器之后、系统 WebKit 之前，找 Playwright 缓存里的 Chromium（headless shell 优先，其次 Chrome for Testing，版本号从新到旧）。
- `zhiqu-cli/src/tools/local.js`：一次性路径放行动作与连拍（原来直接拒绝），仍不打开本机端口；工具说明补一句合成事件。
- 判据：`zhiqu-cli/test/preview-webkit.test.js`（新，6 条）；`test/preview-session.test.js` 里钉着旧行为的那条按新行为改写。

### 判据与扰动

- 6 条新判据：探针带真实渲染器（假 DOM 里真跑探针）、页面情况照实写、一次性路径的探针回包 / 动作 / 连拍 / 帧差、助手源码（窗口、等探针、连拍、动作）、找浏览器的顺序、本地工具连拍和点。
- 17 处扰动逐条见过红（备份在 `/tmp/zq-perturb`，恢复用 `cp` + `touch`）。其中两处第一次没红（去掉拖动起点、去掉按键）——断言当时只匹配了调用处，收紧到「页面脚本里真的定义了」之后重做才红。

### 真跑（本机）

- rAF 计数页：旧助手 `raf=0`；新助手 `raf=36`，截图内容正常，窗口不可见。
- 用户的 Lloyd's 页（只读）：默认 2.4 秒出图；点「中庭」+ 连拍 3 张，页面切到中庭视角；拖动画布，相机转动。页面情况里渲染器写「硬件渲染（Apple GPU）」，探针回包到（报错：没有）。
- 真跑照出一个 bug：连拍要 3 张只拿到 2 张（最后一张写 `out` 的条件写成了 `remaining == frames`）。修掉，并补了判据和扰动。
- 端到端 `LocalTools.previewPage`：这台机器现在自动选缓存里的 `chrome-headless-shell`（CDP 路径），4.9 秒，渲染器写「硬件渲染（ANGLE (Apple, ANGLE Metal Renderer: Apple M3…)）」。
- 命令行全量：1065 项、1041 过、1 失败（`windows-direct.test.js` 那条要外网 / Windows 直通的环境用例）、23 跳过。另一次全量里「被中断：退出码 130」偶发失败一次，单独连跑 3 次都过（与本轮无关）。跳过数比上一轮少 1：`page-report.test.js` 那条真浏览器判据原来因没有 Chrome 跳过，现在本机找到了缓存里的 Chromium，真跑了并通过。

### 已知边界

- WebKit 路径的动作是页面里合成的事件：`isTrusted` 为 false，靠它过滤的页面不会响应。
- WebKit 路径仍不能打开本机端口（`http://127.0.0.1`），只预览工作区里的 .html。
- 助手窗口必须在屏幕内（WebKit 对屏幕外的视图不跑 rAF），所以是「透明窗口」而不是「不建窗口」；锁屏或被完全遮挡时 rAF 可能仍不触发，这时探针回包（定时器）照常，截图是首帧。
- 探针回包最多等 15 秒；页面更慢就照实说「没收到页面的回传」。
- Playwright 缓存是别的工具装的，被清掉就退回系统 WebKit。
- 桌面应用里的宿主要重打才有这一轮；命令行要发 npm。已提交（`3f54b8e3`）；没有推送。
