// 第二百六十五轮：输入框下面那个圆圈（灰色 = 上下文用了多少）+ 点开向上拉起的面板。
//
// 直接加载发布的那份 assets/pages/ai-assistant.js，只把外壳（请求、localStorage）和 DOM 换成桩，
// 真的点圆圈，看圆圈上的灰段、面板里的长条与图例、开关（点别处 / Esc）、以及宿主交回的数会不会画到别的对话里。
//
//   node context-usage-check.js <static 目录>
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

(async () => {
  const staticRoot = path.resolve(process.argv[2]);
  const source = fs.readFileSync(path.join(staticRoot, 'assets/pages/ai-assistant.js'), 'utf8');
  for (const mark of ['function ctxSegments', 'function contextPanelHtml', 'function toggleContextPanel', 'function rememberContextUsage', 'function paintContextUsage']) {
    if (!source.includes(mark)) throw new Error('发布版页面里找不到 ' + mark + ' —— 判据要盯的实现搬走了？');
  }
  // 模块顶层只声明；这几行只在这个判据里追加，不进仓库的发布文件。
  const expose = [
    'export const __ctx = {',
    '  ctxSegments, contextPanelHtml, fmtCtxTokens, fmtCtxPercent, toggleContextPanel, rememberContextUsage, refreshContextUsage, paintContextUsage,',
    '  get state() { return state; },',
    '  get ctxUsage() { return ctxUsage; },',
    '  get wsStatus() { return wsStatus; },',
    '  setWsStatus(v) { wsStatus = v; }',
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
    state: { notebookId: 7, messages: [] },
    esc: (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    icon: () => '',
    $: (sel) => (typeof sel === 'string' && sel[0] === '#' ? el(sel) : null),
    $all: () => [],
    API: '', REQUEST_TIMEOUT_MS: 1000,
    api: { get: (url) => { gets.push(url); return reply(url); }, post: () => Promise.resolve({}), put: () => Promise.resolve({}), del: () => Promise.resolve({}) },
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
  await C.refreshContextUsage();
  assert.deepEqual(gets, ['/ai/context?notebookId=7']);
  assert.equal(ring.getAttribute('stroke-dasharray'), '5.2 43.98', '圆圈灰段不是按占用比例画的');
  assert.equal(name.textContent, '12%');
  assert.equal(panel.innerHTML, '', '面板没开也画了内容');
  C.paintContextUsage();
  assert.equal(ring.getAttribute('stroke-dasharray'), '5.2 43.98', '圆圈灰段不是按占用比例画的');
  assert.equal(name.textContent, '12%');
  assert.equal(panel.innerHTML, '', '面板没开也画了内容');

  // 4. 点圆圈：面板向上拉起、取一次数、画出来；再点一次收起
  await C.toggleContextPanel();
  assert.deepEqual(gets, ['/ai/context?notebookId=7', '/ai/context?notebookId=7'], '点开面板要再取一次（这中间历史可能变了）');
  assert.equal(panel.hidden, false, '点圆圈没有拉起面板');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.ok(panel.innerHTML.includes('zq-ctx-bar') && panel.innerHTML.includes('上下文占用'), panel.innerHTML.slice(0, 200));
  assert.equal((docListeners.mousedown || []).length, 1, '点别处关闭没接上');
  await C.toggleContextPanel();
  assert.equal(panel.hidden, true, '再点一次没收起');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal((docListeners.mousedown || []).length, 0, '收起后监听没摘掉');

  // 5. 点别处、按 Esc 都收起，Esc 之后焦点回到圆圈上
  await C.toggleContextPanel();
  docListeners.mousedown[0]({ target: {} });
  assert.equal(panel.hidden, true, '点别处没有收起');
  await C.toggleContextPanel();
  docListeners.keydown[0]({ key: 'Escape' });
  assert.equal(panel.hidden, true, 'Esc 没有收起');
  assert.equal(btn.focused, true, 'Esc 之后焦点没回到圆圈上');

  // 6. 宿主交回的数（代码模式）：画的是这一段对话的；别的对话的数不会画进来
  await C.toggleContextPanel();
  C.rememberContextUsage(hostFixture, 7);
  assert.ok(panel.innerHTML.includes('工具循环'), panel.innerHTML.slice(-200));
  assert.equal(ring.getAttribute('stroke-dasharray'), '22.0 43.98', '宿主报了一半，圆圈灰段要是半圈');
  assert.equal(name.textContent, '50%');
  C.rememberContextUsage({ ...hostFixture, used: 190000, window: 200000, free: 10000 }, 8);
  assert.equal(ring.getAttribute('stroke-dasharray'), '22.0 43.98', '别的对话的数画到这一段里了');
  C.rememberContextUsage(null, 7);
  C.rememberContextUsage({ nope: true }, 7);
  assert.equal(ring.getAttribute('stroke-dasharray'), '22.0 43.98', '认不出的数不该把面板清掉');

  // 7. 模型没填上下文窗口：不给假的百分比，照实说「按默认估」
  C.ctxUsage.hostByNb = {};
  C.ctxUsage.chat = unknownWindow;
  C.paintContextUsage();
  assert.equal(name.textContent, '约 6K');
  assert.ok(panel.innerHTML.includes('按 64K 估'), panel.innerHTML.slice(-200));
  assert.ok(!panel.innerHTML.includes('服务器上能用的工具表'), '这份数据里工具是 0，不该说「工具是能用的工具表」');
  assert.ok(!/zq-ctx-pct">\d/.test(panel.innerHTML), '没填窗口还画了百分比');

  // 7b. 说明要照实说：普通聊天不含这一轮临时检索的资料；代码模式跑过一轮前只是聊天记录
  C.ctxUsage.chat = fixture;
  C.setWsStatus({ selectedMode: 'OFF' });
  C.paintContextUsage();
  assert.ok(panel.innerHTML.includes('不含这一轮临时检索的资料'), panel.innerHTML.slice(-200));
  assert.ok(panel.innerHTML.includes('服务器上能用的工具表'), '有工具表时要说明「工具」是什么');
  assert.ok(!panel.innerHTML.includes('代码工具表要跑过一轮'), '普通聊天不该提代码工具表');
  C.setWsStatus({ selectedMode: 'EXEC' });
  C.paintContextUsage();
  assert.ok(panel.innerHTML.includes('代码工具表要跑过一轮才有数'), panel.innerHTML.slice(-260));
  C.setWsStatus({ selectedMode: 'OFF' });

  // 7c. 工具表来自上一次运行（后端按对话存的那份）时：说明按「上一次运行」算，不再提「要跑过一轮」
  C.ctxUsage.chat = Object.assign({}, fixture, { toolsFrom: 'lastRun' });
  C.setWsStatus({ selectedMode: 'EXEC' });
  C.paintContextUsage();
  assert.ok(panel.innerHTML.includes('按上一次运行里服务器实际下发的算'), panel.innerHTML.slice(-260));
  assert.ok(!panel.innerHTML.includes('代码工具表要跑过一轮'), '已经有上一次的工具表了，不该再说要跑过一轮');
  C.setWsStatus({ selectedMode: 'OFF' });

  // 8. 取不到数：面板里说人话，不是一块空白
  reply = () => Promise.reject(new Error('服务器不在'));
  await C.refreshContextUsage();   // 面板这时候是开着的（第七步刚画过），直接重新取一次
  assert.ok(panel.innerHTML.includes('算不出来：服务器不在'), panel.innerHTML);
  console.log('ALL-GREEN');
})().catch((error) => { console.error(error); process.exitCode = 1; });
