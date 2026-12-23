// 第二百六十五轮：输入框下面那个圆圈（灰色 = 上下文用了多少）+ 点开向上拉起的面板。
// 第二百六十九轮：按对话分槽（本机对话、命令行存档来的那份、空白新对话各算各的），后端是唯一出处。
//
// 直接加载发布的那份 assets/pages/ai-assistant.js，只把外壳（请求、localStorage）和 DOM 换成桩，
// 真的点圆圈，看圆圈上的灰段、面板里的长条与图例、开关（点别处 / Esc）、以及各段对话的数会不会串。
//
//   node context-usage-check.js <static 目录>
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

(async () => {
  const staticRoot = path.resolve(process.argv[2]);
  const { inlineLocalImports } = require('./load-ai-module.js');
  const source = inlineLocalImports(path.join(staticRoot, 'assets/pages/ai-assistant.js'), { stripExports: false });
  for (const mark of ['function ctxSegments', 'function contextPanelHtml', 'function toggleContextPanel', 'function rememberContextUsage', 'function paintContextUsage', 'function ctxKey']) {
    if (!source.includes(mark)) throw new Error('发布版页面里找不到 ' + mark + ' —— 判据要盯的实现搬走了？');
  }
  // 模块顶层只声明；这几行只在这个判据里追加，不进仓库的发布文件。
  const expose = [
    'export const __ctx = {',
    '  ctxSegments, contextPanelHtml, fmtCtxTokens, fmtCtxPercent, toggleContextPanel, rememberContextUsage, refreshContextUsage, paintContextUsage, ctxKey, setAiNotebookId,',
    '  get state() { return state; },',
    '  get ctxUsage() { return ctxUsage; },',
    '  get wsStatus() { return wsStatus; },',
    '  setWsStatus(v) { wsStatus = v; },',
    '};'
  ].join('\n');
  const mod = await import('data:text/javascript;base64,' + Buffer.from(source + expose).toString('base64'));

  const fixture = { available: true, mode: 'chat', window: 100000, windowKnown: true, used: 11918, free: 88082, historyMessages: 3,
    categories: [
      { key: 'system', label: '系统提示', tokens: 2000 },
      { key: 'tools', label: '工具', tokens: 9600 },
      { key: 'messages', label: '消息', tokens: 318 },
      { key: 'toolCalls', label: '工具调用与结果', tokens: 0 },
      { key: 'images', label: '图片', tokens: 0 }
    ] };
  const other = { ...fixture, used: 30000, free: 70000,
    categories: [
      { key: 'system', label: '系统提示', tokens: 2000 },
      { key: 'tools', label: '工具', tokens: 9600 },
      { key: 'messages', label: '消息', tokens: 18400 },
      { key: 'toolCalls', label: '工具调用与结果', tokens: 0 },
      { key: 'images', label: '图片', tokens: 0 }
    ] };
  const hostFixture = { window: 200000, windowKnown: true, used: 100000, free: 100000,
    categories: [
      { key: 'system', label: '系统提示', tokens: 5000 },
      { key: 'tools', label: '工具', tokens: 20000 },
      { key: 'messages', label: '消息', tokens: 40000 },
      { key: 'toolCalls', label: '工具调用与结果', tokens: 34000 },
      { key: 'images', label: '图片', tokens: 1000 }
    ] };
  const unknownWindow = { available: true, mode: 'chat', window: 64000, windowKnown: false, used: 6000, free: 58000,
    categories: [
      { key: 'system', label: '系统提示', tokens: 4000 },
      { key: 'tools', label: '工具', tokens: 0 },
      { key: 'messages', label: '消息', tokens: 2000 },
      { key: 'toolCalls', label: '工具调用与结果', tokens: 0 },
      { key: 'images', label: '图片', tokens: 0 }
    ] };

  const gets = [];
  let reply = () => Promise.resolve(fixture);
  const els = {};
  const el = (sel) => (els[sel] = els[sel] || {
    sel, innerHTML: '', hidden: true, textContent: '', title: '', value: '', focused: false, attrs: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    contains: () => false, focus() { this.focused = true; }, blur() {},
    addEventListener() {}, removeEventListener() {},
    querySelector: () => null, querySelectorAll: () => []
  });
  const docListeners = {};
  global.window = {};
  Object.defineProperty(global, 'localStorage', { value: { getItem: () => null, setItem() {}, removeItem() {} } });
  global.document = {
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener(type, fn) { docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn); },
    querySelector: () => null, querySelectorAll: () => []
  };
  const sh = {
    state: { notebookId: 7, messages: [], notebooks: [], transcriptOnly: false, localChatId: '', localChatFolder: '', freshChat: false },
    esc: (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    icon: () => '',
    $: (sel) => (typeof sel === 'string' && sel[0] === '#' ? el(sel) : null),
    $all: () => [],
    API: '', REQUEST_TIMEOUT_MS: 1000,
    api: { get: (url) => { gets.push(url); return reply(url); }, put: () => Promise.resolve({}), del: () => Promise.resolve({}),
      post: (url) => Promise.resolve(url === '/access-tokens/desktop-code' ? { token: 'zqp_testtoken1234567890' } : {}) },
    token: () => '', role: 'USER', requestError: () => {}, redirectToLogin: () => {},
    nowMs: () => 0, serverTime: () => 0, empty: () => '', notice: () => {},
    safe: (_n, fn) => Promise.resolve().then(fn), toast: () => {},
    askConfirm: () => Promise.resolve(true), askText: () => Promise.resolve(''),
    openModal: () => null, popMenu: () => {},
    drafts: { clearIf() {} }, keepDraft: () => ({ key: () => 'draft', flush() {}, reload() {} }),
    freqLabel: (x) => x, normalizeModelList: (x) => x || [],
    renderMarkdown: (x) => x, renderMathIn: () => {}
  };
  mod.bind(sh);
  mod.__ctx.setWsStatus({ selectedMode: 'OFF' });
  const C = mod.__ctx;
  const panel = el('#zq-ctx-panel'), btn = el('#zq-ctx'), ring = el('#zq-ctx-ring'), name = el('#zq-ctx-name');
  const ringOf = () => ring.getAttribute('stroke-dasharray');

  // 1. 长条：按占用比例分宽；非零的类别至少一小段；加起来正好一千
  const segs = C.ctxSegments(fixture);
  assert.equal(segs.reduce((n, s) => n + s.width, 0), 1000, '长条各段宽度加起来不是 1000');
  const by = Object.fromEntries(segs.map((s) => [s.key, s.width]));
  assert.deepEqual([by.system, by.tools, by.messages, by.toolCalls, by.images, by.free], [17, 96, 6, 0, 0, 881]);
  assert.equal(segs.find((s) => s.key === 'free').tokens, 88082);

  // 2. 面板的内容：六段首尾相接、五类各一色（类名）、图例六行、说明做了转义、没有内联样式
  const html = C.contextPanelHtml(fixture, '按字数估算。<b>不是</b>');
  const rectRe = /<rect class="zq-ctx-seg (is-[a-z-]+)" x="(\d+)" width="(\d+)" height="8"\/>/g;
  const rects = [...html.matchAll(rectRe)].map((m) => ({ cls: m[1], x: Number(m[2]), w: Number(m[3]) }));
  assert.deepEqual(rects.map((r) => r.cls), ['is-system', 'is-tools', 'is-messages', 'is-tool-calls', 'is-images', 'is-free']);
  let at = 0;
  for (const r of rects) { assert.equal(r.x, at, '长条各段没有首尾相接'); at += r.w; }
  assert.equal(at, 1000);
  for (const label of ['系统提示', '工具', '消息', '工具调用与结果', '图片', '剩余空间']) assert.ok(html.includes(label), '图例里少了「' + label + '」');
  assert.ok(html.includes('&lt;b&gt;不是&lt;/b&gt;') && !html.includes('<b>不是</b>'), '说明没有转义');
  assert.ok(!html.includes('style='), '面板里写了内联样式');
  assert.ok(html.includes('11.9K / 100K'), html.slice(0, 200));

  // 3. 圆圈：打开对话时取一次数（面板没开也更新灰段和按钮上的字，但不画面板内容）
  assert.equal(C.ctxKey(), 'nb:7');
  await C.refreshContextUsage();
  assert.deepEqual(gets, ['/ai/context?notebookId=7&plain=1']);
  assert.equal(ringOf(), '5.2 43.98', '圆圈灰段不是按占用比例画的');
  assert.equal(name.textContent, '12%');
  assert.equal(panel.innerHTML, '', '面板没开也画了内容');
  C.paintContextUsage();
  assert.equal(ringOf(), '5.2 43.98', '圆圈灰段不是按占用比例画的');
  assert.equal(name.textContent, '12%');
  assert.equal(panel.innerHTML, '', '面板没开也画了内容');

  // 4. 点圆圈（用户 2026-12-07：50ms 内要有内容）：面板立刻拉起并画出手里已有的数，不等网络；随后在后台再取一次
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  let release;
  reply = () => new Promise((r) => { release = r; });
  const opening = C.toggleContextPanel();
  assert.equal(panel.hidden, false, '点圆圈没有拉起面板');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.ok(panel.innerHTML.includes('zq-ctx-bar') && panel.innerHTML.includes('上下文占用'), '手里有数时没有立刻画出来：' + panel.innerHTML.slice(0, 200));
  assert.ok(!panel.innerHTML.includes('正在算'), '手里有数时不该先显示「正在算…」');
  await settle();
  assert.equal(gets.length, 2, '点开面板后台要再取一次（这中间历史可能变了）');
  release(fixture);
  await opening; await settle();
  assert.ok(panel.innerHTML.includes('11.9K / 100K'), panel.innerHTML.slice(0, 200));
  assert.equal((docListeners.mousedown || []).length, 1, '点别处关闭没接上');
  await C.toggleContextPanel();
  assert.equal(panel.hidden, true, '再点一次没收起');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal((docListeners.mousedown || []).length, 0, '收起后监听没摘掉');

  // 4b. 手里没有这段对话的数：先说「正在算…」，数回来再画；切换对话时圆圈立刻换成那一段的，不留着上一段的
  C.state.notebookId = 8;
  const switching = C.refreshContextUsage();
  assert.equal(name.textContent, '上下文', '切到没有数的对话：圆圈上不该留着上一段的数');
  assert.equal(ringOf(), '0.0 43.98');
  await settle();
  release(other);
  await switching; await settle();
  assert.equal(name.textContent, '30%');
  C.state.notebookId = 77;
  const opening2 = C.toggleContextPanel();
  assert.ok(panel.innerHTML.includes('正在算'), '手里没有数时要先说正在算：' + panel.innerHTML.slice(0, 120));
  await settle();
  release(fixture);
  await opening2; await settle();
  assert.ok(panel.innerHTML.includes('zq-ctx-bar') && !panel.innerHTML.includes('正在算'), panel.innerHTML.slice(0, 200));
  await C.toggleContextPanel();
  C.state.notebookId = 7;
  reply = () => Promise.resolve(fixture);

  // 4c. 换对话的那一下（setAiNotebookId）：圆圈立刻换成那一段的，不留着上一段的
  C.setAiNotebookId(8);
  assert.equal(name.textContent, '30%', '切到有数的对话：圆圈没有立刻换成那一段的');
  C.setAiNotebookId(78);
  assert.equal(name.textContent, '上下文', '切到没有数的对话：圆圈上还留着上一段的数');
  assert.equal(ringOf(), '0.0 43.98');
  C.setAiNotebookId(7);
  assert.equal(name.textContent, '12%');

  // 5. 点别处、按 Esc 都收起，Esc 之后焦点回到圆圈上
  await C.toggleContextPanel();
  docListeners.mousedown[0]({ target: {} });
  assert.equal(panel.hidden, true, '点别处没有收起');
  await C.toggleContextPanel();
  docListeners.keydown[0]({ key: 'Escape' });
  assert.equal(panel.hidden, true, 'Esc 没有收起');
  assert.equal(btn.focused, true, 'Esc 之后焦点没回到圆圈上');

  // 6. 宿主交回的数（代码模式）：画的是这一段对话的；别的对话的数不会画进来；后端下一次取数就盖掉（不粘住）
  C.toggleContextPanel();
  await settle();   // 点开面板那次后台取数先落定，再记宿主的数（否则两边抢着画）
  C.rememberContextUsage(hostFixture, 'nb:7', 'host');
  assert.equal(ringOf(), '22.0 43.98', '宿主报了一半，圆圈灰段要是半圈');
  assert.equal(name.textContent, '50%');
  C.rememberContextUsage({ ...hostFixture, used: 190000, window: 200000, free: 10000 }, 'nb:8', 'host');
  assert.equal(ringOf(), '22.0 43.98', '别的对话的数画到这一段里了');
  C.rememberContextUsage(null, 'nb:7', 'host');
  C.rememberContextUsage({ nope: true }, 'nb:7', 'host');
  assert.equal(ringOf(), '22.0 43.98', '认不出的数不该把面板清掉');
  await C.refreshContextUsage();
  assert.equal(name.textContent, '12%', '后端说这段对话现在是 12%，宿主那份不该一直压着');
  assert.equal(ringOf(), '5.2 43.98');
  assert.ok(!panel.innerHTML.includes('zq-ctx-note'), '有数的时候面板里不该有说明那一行');
  assert.ok(panel.innerHTML.includes('zq-ctx-legend'), '长条和图例要照旧');

  // 7. 换一段对话：各取各的、各画各的
  C.state.notebookId = 8;
  assert.equal(C.ctxKey(), 'nb:8');
  reply = (url) => Promise.resolve(url.includes('notebookId=8') ? other : fixture);
  await C.refreshContextUsage();
  assert.equal(gets.at(-1), '/ai/context?notebookId=8&plain=1');
  assert.equal(name.textContent, '30%');
  C.state.notebookId = 7;
  C.paintContextUsage();
  assert.equal(name.textContent, '12%', '切回第一段对话，画的不是第一段的数');
  assert.equal(C.ctxUsage.byKey['nb:8'].used, 30000, '第二段对话的数要留着');

  // 8. 后端说这份是命令行报的：数照画，说明那一行已经全去掉了
  reply = () => Promise.resolve({ ...fixture, reportedBy: 'cli', reportedAt: '2026-12-07T10:00:00', toolsFrom: 'lastRun' });
  await C.refreshContextUsage();
  assert.equal(name.textContent, '12%');
  assert.ok(!panel.innerHTML.includes('zq-ctx-note') && !panel.innerHTML.includes('命令行'), panel.innerHTML.slice(-200));
  assert.ok(panel.innerHTML.includes('zq-ctx-legend'), '长条和图例要照旧');

  // 9. 本机对话：按会话 id 找到它绑定的服务器对话再问；没绑定的不问、也不画别的对话的数
  C.state.transcriptOnly = true; C.state.localChatId = '20261207-101010-abcd'; C.state.localChatFolder = '/tmp/proj';
  C.state.notebooks = [{ id: 9, clientSessionId: '20261207-101010-abcd' }];
  assert.equal(C.ctxKey(), 'local:/tmp/proj\n20261207-101010-abcd');
  await C.refreshContextUsage();
  assert.equal(gets.at(-1), '/ai/context?notebookId=9&plain=1', '本机对话没有问到它绑定的那段服务器对话');
  assert.ok(!panel.innerHTML.includes('zq-ctx-note'), '有数的时候面板里不该有说明那一行');
  // 9b. 应用里发起的会话（app-<号>）：对话列表里那一行没有 clientSessionId，直接按号问
  C.state.localChatId = 'app-12';
  const askedB = gets.length;
  await C.refreshContextUsage();
  assert.deepEqual(gets.slice(askedB), ['/ai/context?notebookId=12&plain=1'], 'app-<号> 的本机对话没有按号去问服务器上的那段');

  // 9c. 命令行刚存档的会话：已加载的对话列表里还没有它，问 /api/harness/sessions 找出它绑定的对话
  C.state.localChatId = '20261207-121212-cafe';
  reply = (url) => url.indexOf('/harness/sessions') === 0
    ? Promise.resolve([{ clientSessionId: '20261207-121212-cafe', notebookId: 31 }])
    : Promise.resolve(fixture);
  const askedC = gets.length;
  await C.refreshContextUsage();
  assert.deepEqual(gets.slice(askedC), ['/harness/sessions', '/ai/context?notebookId=31&plain=1'], '没去问存档列表 / 没问到它绑定的那段');

  // 9d. 默认对话（app-default）：不带号
  C.state.localChatId = 'app-default';
  reply = () => Promise.resolve(fixture);
  const askedD = gets.length;
  await C.refreshContextUsage();
  assert.deepEqual(gets.slice(askedD), ['/ai/context?plain=1'], '默认对话不该带对话号');

  // 9e. 服务器上那段已经不在了（删了 / 不是这个账号的）：照实说只在本机，不报「算不出来」
  C.state.localChatId = 'app-99';
  reply = () => Promise.reject(new Error('Notebook 不存在或无权限访问'));
  await C.refreshContextUsage();
  assert.ok(panel.innerHTML.includes('只在这台电脑'), panel.innerHTML.slice(-200));

  // 9f. 哪都找不到：不问、也不画别的对话的数
  C.state.localChatId = '20261207-111111-beef';
  reply = (url) => url.indexOf('/harness/sessions') === 0 ? Promise.resolve([]) : Promise.resolve(fixture);
  const asked = gets.length;
  await C.refreshContextUsage();
  assert.deepEqual(gets.slice(asked), ['/harness/sessions'], '服务器上没有这段对话，不该拿别的对话的号去问');
  assert.ok(panel.innerHTML.includes('只在这台电脑'), panel.innerHTML.slice(-200));
  assert.equal(name.textContent, '上下文');
  assert.equal(ringOf(), '0.0 43.98', '算不出来时圆圈不该画着别的对话的数');

  // 9g. 本机对话（第二百六十九轮）：点开面板时问本机宿主要占用 —— 它读项目里那份会话记录，和命令行 /usage 同一个口径；宿主报的优先于服务器的
  C.state.localChatId = '20261207-131313-abcd'; C.state.localChatFolder = '/tmp/proj';
  C.state.notebooks = [];
  const calls = [], listeners = [];
  global.window.webkit = { messageHandlers: { zqLocal: { postMessage: (body) => {
    calls.push(body);
    if (body.action === 'run') return Promise.resolve({ runId: 'ctx-1', timeoutMs: 0 });
    if (body.action === 'resume') return Promise.resolve({ found: true, events: [], result: null, running: true });
    return Promise.resolve({ acknowledged: true });
  } } } };
  global.window.addEventListener = (name, fn) => { if (name === 'zq-local') listeners.push(fn); };
  global.window.removeEventListener = (name, fn) => { const at = listeners.indexOf(fn); if (at >= 0) listeners.splice(at, 1); };
  reply = (url) => url.indexOf('/harness/sessions') === 0
    ? Promise.resolve([{ clientSessionId: '20261207-131313-abcd', notebookId: 12 }])
    : Promise.resolve(fixture);
  await C.refreshContextUsage();            // 服务器那份先到（12%）
  assert.equal(gets.at(-1), '/ai/context?notebookId=12&plain=1');
  assert.equal(name.textContent, '12%');
  await C.toggleContextPanel();              // 前面几步面板一直开着：先收起
  C.toggleContextPanel();                    // 再点开：问本机宿主
  await settle();
  const run = calls.find((c) => c.action === 'run');
  assert.ok(run, '没有问本机宿主');
  assert.equal(run.command, 'context');
  assert.equal(run.sessionId, '20261207-131313-abcd');
  assert.equal(run.folder, '/tmp/proj');
  assert.equal(run.level, 'READ');
  assert.equal(run.message, '');
  assert.equal(run.token, 'zqp_testtoken1234567890');
  listeners.slice().forEach((fn) => fn({ detail: { runId: 'ctx-1', type: 'result', contextUsage: hostFixture } }));
  await settle();
  assert.equal(name.textContent, '50%', '宿主报的数没有画出来');
  assert.equal(C.ctxUsage.localByKey[C.ctxKey()].used, 100000);
  await C.refreshContextUsage();            // 服务器再取一次也不盖掉宿主那份
  assert.equal(name.textContent, '50%');
  await C.toggleContextPanel();              // 收起
  C.state.transcriptOnly = false; C.state.localChatId = ''; C.state.localChatFolder = '';
  delete global.window.webkit; delete global.window.addEventListener; delete global.window.removeEventListener;
  C.toggleContextPanel();                    // 重新打开：后面几步照旧在面板开着的情况下看内容
  await settle();

  // 10. 空白新对话：不取数
  C.state.transcriptOnly = false; C.state.localChatId = ''; C.state.localChatFolder = ''; C.state.notebookId = null; C.state.freshChat = true;
  const asked2 = gets.length;
  await C.refreshContextUsage();
  assert.equal(gets.length, asked2, '新对话不该去问默认对话的占用');
  assert.ok(panel.innerHTML.includes('新对话'), panel.innerHTML.slice(-200));

  // 11. 模型没填上下文窗口：不给假的百分比，照实说「按默认估」
  C.state.freshChat = false; C.state.notebookId = 7;
  reply = () => Promise.resolve(unknownWindow);
  await C.refreshContextUsage();
  assert.equal(name.textContent, '约 6K');
  assert.ok(!panel.innerHTML.includes('zq-ctx-note'), '没填窗口时也不带说明那一行');
  assert.ok(panel.innerHTML.includes('zq-ctx-legend'), '长条和图例要照旧');
  assert.ok(!/zq-ctx-pct">\d/.test(panel.innerHTML), '没填窗口还画了百分比');

  // 11b. 估算时不再带那一行说明（用户 2026-12-07）：面板里只有长条和图例，没有空着的那一段
  reply = () => Promise.resolve(fixture);
  await C.refreshContextUsage();
  C.setWsStatus({ selectedMode: 'OFF' });
  C.paintContextUsage();
  assert.ok(!panel.innerHTML.includes('zq-ctx-note'), '估算时不该再画那一行说明');
  assert.ok(panel.innerHTML.includes('zq-ctx-legend') && panel.innerHTML.includes('剩余空间'), '长条和图例要照旧');
  C.setWsStatus({ selectedMode: 'EXEC' });
  C.paintContextUsage();
  assert.ok(!panel.innerHTML.includes('zq-ctx-note'), '代码模式下也不该有那一行');
  C.setWsStatus({ selectedMode: 'OFF' });

  // 11c. 工具表来自上一次运行（后端按对话存的那份）时：同样不带说明
  reply = () => Promise.resolve(Object.assign({}, fixture, { toolsFrom: 'lastRun' }));
  await C.refreshContextUsage();
  C.setWsStatus({ selectedMode: 'EXEC' });
  C.paintContextUsage();
  assert.ok(!panel.innerHTML.includes('zq-ctx-note') && !panel.innerHTML.includes('按上一次运行'), panel.innerHTML.slice(-260));
  assert.ok(panel.innerHTML.includes('zq-ctx-legend'), '长条和图例要照旧');
  C.setWsStatus({ selectedMode: 'OFF' });

  // 11d. 命令行存档来的对话、后端还没有报告：也不带那一行
  C.state.notebooks = [{ id: 7, description: '命令行会话 20261207-101010-abcd 的存档（完整记录在工作区的 .zhiqu/sessions/ 里）' }];
  reply = () => Promise.resolve(fixture);
  await C.refreshContextUsage();
  assert.ok(!panel.innerHTML.includes('zq-ctx-note'), '命令行存档那句说明不该再出现');
  assert.ok(panel.innerHTML.includes('zq-ctx-legend'), '长条和图例要照旧');
  C.state.notebooks = [];

  // 12. 取不到数：面板里说人话，不是一块空白；圆圈上还是这段对话上一次的数
  reply = () => Promise.reject(new Error('服务器不在'));
  await C.refreshContextUsage();
  assert.ok(panel.innerHTML.includes('算不出来：服务器不在'), panel.innerHTML);
  assert.equal(name.textContent, '12%', '取数失败不该把这段对话的数清掉');
  console.log('ALL-GREEN');
})().catch((error) => { console.error(error); process.exitCode = 1; });
