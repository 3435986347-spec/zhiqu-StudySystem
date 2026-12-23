// 第二百五十九轮：点文件夹那一行只切换展开 / 收起（照 Claude 的项目列表）。
//
// 直接加载发布的那份 assets/pages/ai-assistant.js，只把外壳（zqLocal 桥、localStorage、请求）和 DOM 换成桩，
// 真的点按钮，看状态、类、aria，以及有没有偷偷切换工作区或重画整段侧栏。
//
//   node folder-accordion-check.js <static 目录>
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

(async () => {
  const staticRoot = path.resolve(process.argv[2]);
  const { inlineLocalImports } = require('./load-ai-module.js');
  const source = inlineLocalImports(path.join(staticRoot, 'assets/pages/ai-assistant.js'), { stripExports: false });
  for (const mark of ['function folderSectionHtml', 'function wireLocalChats']) {
    if (!source.includes(mark)) throw new Error('发布版页面里找不到 ' + mark + ' —— 判据要盯的实现搬走了？');
  }
  // 模块顶层只声明；这几行只在这个判据里追加，不进仓库的发布文件。
  const expose = `
export const __accordion = {
  wireChatSidebar, renderChatSidebar,
  toggleFolderOpen: typeof toggleFolderOpen === 'function' ? toggleFolderOpen : null,
  get state() { return state; },
  get wsStatus() { return wsStatus; },
  setWsStatus(v) { wsStatus = v; }
};
`;
  const mod = await import('data:text/javascript;base64,' + Buffer.from(source + expose).toString('base64'));

  const ALPHA = '/proj/alpha', BETA = '/proj/beta';
  const bridgeCalls = [];
  const storageWrites = [];
  const dollarCalls = [];
  // 旧路径（切换工作区）会顺手去画输入框上方的项目按钮：桩要够真，红才红在行为上而不是红在桩缺东西
  const generic = () => ({
    textContent: '', title: '', value: '', innerHTML: '', hidden: false, disabled: false, onclick: null,
    style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
    addEventListener() {}, removeEventListener() {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    focus() {}, blur() {}, remove() {}, appendChild() {}, insertAdjacentHTML() {}, scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
  });

  global.window = { webkit: { messageHandlers: { zqLocal: { postMessage(body) {
    bridgeCalls.push(body);
    return Promise.resolve({});
  } } } } };
  Object.defineProperty(global, 'localStorage', { value: {
    getItem: () => null,
    setItem: (k, v) => storageWrites.push(k + '=' + v),
    removeItem: (k) => storageWrites.push(k + '=<removed>')
  } });
  global.document = { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };

  const wrap = { classList: { toggles: [], toggle(name, force) { this.toggles.push([name, force]); } } };
  const folderBtn = {
    attrs: { 'data-folder': ALPHA, 'aria-expanded': 'true' },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    closest(sel) { return sel === '.zq-local-folder' ? wrap : null; }
  };

  const state = {
    notebooks: [], notebooksLoaded: true, chatOnly: false, sendEntering: false,
    folderOpen: { [ALPHA]: true },
    folderBlocks: [{ path: ALPHA, name: 'alpha', open: true, sessions: [{ id: 'cli-1', title: '记录', messages: 2 }] }],
    localSessions: [], localChatId: '', localChatFolder: ''
  };
  const host = { innerHTML: '', closest: () => null };
  const sh = {
    state, esc: (v) => String(v == null ? '' : v), icon: () => '',
    $: (sel) => { dollarCalls.push(sel); return sel === '#zq-local-chats' ? host : generic(); },
    $all: (sel) => (sel === '[data-folder]' ? [folderBtn] : []),
    API: '', REQUEST_TIMEOUT_MS: 1000,
    api: { get: () => Promise.resolve([]), post: () => Promise.resolve({}), put: () => Promise.resolve({}), del: () => Promise.resolve({}) },
    token: () => '', role: 'USER', requestError: () => {}, redirectToLogin: () => {},
    nowMs: () => 0, serverTime: () => 0, empty: () => '', notice: () => {},
    safe: (_n, fn) => Promise.resolve().then(fn), toast: (m) => { sh.__toast = m; },
    askConfirm: () => Promise.resolve(true), askText: () => Promise.resolve(''),
    openModal: () => null, popMenu: () => {},
    drafts: { clearIf() {} }, keepDraft: () => ({ key: () => 'draft', flush() {}, reload() {} }),
    freqLabel: (x) => x, normalizeModelList: (x) => x || [],
    renderMarkdown: (x) => x, renderMathIn: () => {}
  };
  mod.bind(sh);
  // 当前工作区是另一个文件夹：被点的这个「已展开、但不是当前的」
  mod.__accordion.setWsStatus({ selectedMode: 'READ', selectedRoot: BETA, folders: [ALPHA, BETA], enabled: true, available: true, desktop: true });
  mod.__accordion.renderChatSidebar();
  // 收起的文件夹也必须把对话行画进 DOM：就地展开时里面要有内容可展开（真实浏览器里量出来的洞，源码判据照不出）
  assert.ok(host.innerHTML.includes('data-local-row="cli-1"'), '收起的文件夹没有把对话行画进 DOM，点开时里面是空的');
  assert.ok(host.innerHTML.includes('zq-local-folder-chats-inner'), '对话区没有包一层');
  assert.ok(host.innerHTML.includes('zq-local-folder-caret'), '文件夹行没有箭头');
  dollarCalls.length = 0;   // 之后点按钮不该再重画整段

  const click = async () => {
    const errors = [];
    try { folderBtn.onclick(); } catch (e) { errors.push(String(e && e.message || e)); }
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(errors, [], '点文件夹行抛了异常');
  };
  const workspaceUntouched = () => {
    assert.equal(mod.__accordion.wsStatus.selectedRoot, BETA, '点文件夹行把工作区切走了');
    assert.deepEqual(storageWrites.filter((w) => w.startsWith('zq.desktop.folder')), [], '点文件夹行改了外壳记下的文件夹');
    assert.deepEqual(bridgeCalls, [], '点文件夹行去问了外壳');
    assert.deepEqual(dollarCalls.filter((sel) => sel === '#zq-local-chats'), [], '点文件夹行重画了整段侧栏（折叠动画会被吃掉）');
  };

  // 1. 已展开、不是当前工作区：点一下必须收起
  await click();
  assert.equal(state.folderOpen[ALPHA], false, '已展开的文件夹再点一次没收起');
  assert.equal(state.folderBlocks[0].open, false, '文件夹块的展开状态没跟着记');
  assert.deepEqual(wrap.classList.toggles, [['is-open', false]], '没有就地改类');
  assert.equal(folderBtn.getAttribute('aria-expanded'), 'false', 'aria-expanded 没有同步');
  workspaceUntouched();

  // 2. 再点两下：展开、收起，状态与类、aria 始终一致
  await click();
  assert.equal(state.folderOpen[ALPHA], true, '再点一次没有展开');
  assert.equal(state.folderBlocks[0].open, true, '文件夹块的展开状态没跟着记');
  assert.deepEqual(wrap.classList.toggles[1], ['is-open', true], '展开时没有就地改类');
  assert.equal(folderBtn.getAttribute('aria-expanded'), 'true', '展开时 aria-expanded 没有同步');
  workspaceUntouched();

  await click();
  assert.equal(state.folderOpen[ALPHA], false, '第三次点没有收起');
  assert.equal(folderBtn.getAttribute('aria-expanded'), 'false', '第三次点 aria-expanded 没有同步');
  workspaceUntouched();

  assert.equal(wrap.classList.toggles.length, 3, '三次点击应该各改一次类');
  console.log('ALL-GREEN');
})().catch((error) => { console.error(error); process.exitCode = 1; });
