// 文件夹里的对话按设备分（第二百五十四轮）：只聊天仍然所有设备都能看到。
//
// 用户 2026-12-05：同一账号在另一台电脑上，左侧会列出第一台电脑的文件夹和里面的对话。
// 定下来的做法：只聊天照旧按账号同步；带 folderPath 的对话属于创建它的那台设备，别的设备看不到，
// 也不在启动时自动打开。旧数据没有设备号，按「这台电脑知道这个文件夹」认（文件夹本来就是这台电脑上的东西）。
//
// 用法：node folder-device-scope-check.js <发布版 assets/pages/ai-assistant.js>
// 直接执行发布的那份页面实现（和别的行为判据一样，不在这里重写一份）；打印 ALL-GREEN 且退出码 0 = 全绿。
const assert = require('assert/strict');
const fs = require('fs');
const vm = require('vm');

const src = fs.readFileSync(process.argv[2], 'utf8')
  .replace(/^export function /gm, 'function ')
  .replace(/^export const /gm, 'const ')
  .replace(/^export \{[^\n]*\};/gm, '');

const MINE = 'dev-mine-0001';
const OTHER = 'dev-other-0001';
const tick = () => new Promise((resolve) => setImmediate(resolve));

function genericNode() {
  return {
    textContent: '', title: '', hidden: false, value: '', placeholder: '', style: {}, onclick: null, innerHTML: '',
    setAttribute() {}, removeAttribute() {}, getAttribute: () => null, focus() {}, dispatchEvent() {},
    querySelector: () => null, closest: () => null, contains: () => false
  };
}

function fixture({ desktop = true, folders = ['/proj/mine'], notebooks = [], storage = {}, authorized = null, pickTo = null } = {}) {
  const store = new Map(Object.entries(storage));
  const state = {
    notebooks: notebooks.slice(), notebooksLoaded: false, freshChat: false, notebookId: null,
    localSessions: [], folderBlocks: [], folderOpen: {}, chatOnly: false, messages: [], pendingSources: [],
    localChatId: '', localChatFolder: '', localChatTitle: '', transcriptOnly: false
  };
  const calls = { local: [], posts: [], puts: [], sends: [] };
  // 外壳授权过（能跑命令）的文件夹；侧栏 folders 还会多出只能读历史记录的那些
  const runnable = (authorized || folders).slice();
  const input = genericNode();
  // 模型下拉：paintModelButton 读它的 options（第二百九十四轮起就有）
  const modelSel = Object.assign(genericNode(), { options: [], selectedIndex: 0 });
  const ctx = vm.createContext({
    console, Date, Promise, JSON, Math, Number, String, Array, Object, RegExp,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    document: { createElement: () => genericNode(), addEventListener() {}, querySelector: () => null, getElementById: () => null, activeElement: null },
    window: desktop ? {
      webkit: {
        messageHandlers: {
          zqLocal: {
            postMessage: async (body) => {
              calls.local.push(body);
              if (body && body.action === 'sessions') {
                return { path: body.folder, folder: String(body.folder).split('/').pop(), sessions: [] };
              }
              if (body && body.action === 'read') {
                // 页面用它探测这个文件夹能不能跑：外壳只对「选文件夹」里选过的才放行
                if (runnable.indexOf(body.folder) >= 0) return { content: '', absent: true };
                throw new Error('这个文件夹还没在「选文件夹」里选过');
              }
              if (body && body.action === 'pick') {
                calls.pick = (calls.pick || 0) + 1;
                if (!pickTo) return { cancelled: true };
                if (runnable.indexOf(pickTo) < 0) runnable.push(pickTo);
                return { folder: pickTo };
              }
              if (body && body.action === 'status') {
                return { available: true, running: false, folders: runnable.slice(), network: 'on' };
              }
              return {};
            }
          }
        }
      }
    } : {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    },
    crypto: { randomUUID: () => MINE },
    URL: { createObjectURL: () => 'blob:', revokeObjectURL() {} }
  });
  vm.runInContext(src, ctx);
  ctx.bind({
    state,
    $: (q) => q === '#zq-local-chats' ? {} : q === '#zq-draft' ? input : q === '#zq-model' ? modelSel : genericNode(),
    $all: () => [], esc: (v) => String(v), icon: () => '', nowMs: () => 0,
    safe: async (_name, fn) => fn(), toast: (message) => calls.toast = message, drafts: { clearIf() {} },
    api: {
      get: async (url) => {
        if (url === '/ai/notebooks') return notebooks.map((nb) => Object.assign({}, nb));
        throw new Error('没有准备的 GET ' + url);
      },
      post: async (url, body) => { calls.posts.push({ url, body }); return Object.assign({ id: 200 }, body); },
      put: async (url, body) => { calls.puts.push({ url, body }); return Object.assign({ id: 201 }, body); }
    }
  });
  ctx.wsStatus = {
    selectedRoot: folders[0] || '', selectedMode: 'READ', enabled: !!folders.length,
    folders: folders.slice(), desktop: desktop
  };
  // boot 里会先把工作区拉起来（loadAiNotebooks 等它），这一份直接当成已经拉好了
  ctx.workspaceLoad = Promise.resolve();
  for (const name of ['renderNotebooks', 'renderCurrentNotebookLabel', 'renderAiMessages', 'renderArtifacts',
    'syncTurnUi', 'clearPlanModalQueue', 'loadAiSources', 'clearPendingSources', 'setChatOnly']) {
    ctx[name] = () => {};
  }
  ctx.renderChatSidebar = () => {};
  // 发到桌面的那一轮：判据只看有没有走到这一步、文件夹对不对
  ctx.sendDesktopTurn = async (text, command) => { calls.sends.push({ text: text, command: command, folder: ctx.wsStatus && ctx.wsStatus.selectedRoot }); state.aiSending = true; };
  return { ctx, state, calls, store, input };
}

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('左侧文件夹只画这台设备的对话：另一台同路径的、旧数据在别的电脑的都不出现', async () => {
  const t = fixture({
    storage: { 'zq.device.id': MINE },
    notebooks: [
      { id: 1, title: '本机文件夹里的', folderPath: '/proj/mine', deviceId: MINE },
      { id: 2, title: '另一台同一个路径的', folderPath: '/proj/mine', deviceId: OTHER },
      { id: 3, title: '旧数据本机文件夹', folderPath: '/proj/mine' },
      { id: 4, title: '以前那台电脑的文件夹', folderPath: '/Users/other/proj' },
      { id: 5, title: '只聊天' }
    ]
  });
  await t.ctx.loadLocalChats();
  const mine = (t.state.folderBlocks || []).find((block) => block.path === '/proj/mine');
  assert.ok(mine, '本机文件夹没有画出来');
  assert.deepEqual(mine.sessions.map((session) => session.id).sort(), ['app-1', 'app-3'],
    '文件夹下面出现了别的设备或别的电脑的对话');
  assert.equal((t.state.folderBlocks || []).some((block) => block.path === '/Users/other/proj'), false,
    '另一台电脑的文件夹被画成了这台电脑的文件夹');
});

check('旧数据没有设备号：这台电脑知道这个文件夹时才看得到', async () => {
  const folders = ['/proj/mine'];
  const known = fixture({ folders, storage: { 'zq.device.id': MINE },
    notebooks: [{ id: 30, title: '旧数据', folderPath: '/proj/mine' }] });
  await known.ctx.loadLocalChats();
  assert.deepEqual(known.state.folderBlocks[0].sessions.map((session) => session.id), ['app-30'],
    '这台电脑知道这个文件夹，却看不到里面的旧对话');
  const unknown = fixture({ folders, storage: { 'zq.device.id': MINE },
    notebooks: [{ id: 31, title: '别处的旧数据', folderPath: '/Users/other/proj' }] });
  await unknown.ctx.loadLocalChats();
  assert.equal(unknown.state.folderBlocks.length, 1,
    '这台电脑不知道 /Users/other/proj，却把它列了出来');
});

check('设备号稳定：第一次生成后一直用同一个，存在这台设备的 localStorage 里', () => {
  const t = fixture({ storage: {} });
  const first = t.ctx.deviceId();
  const second = t.ctx.deviceId();
  assert.match(first, /^[A-Za-z0-9_-]{8,64}$/, '生成的设备号格式不对：' + first);
  assert.equal(second, first, '两次拿到的设备号不一样');
  assert.equal(t.store.get('zq.device.id'), first, '设备号没有存下来，刷新一次就换了');
});

check('只聊天照样全设备同步，只有带文件夹的按设备分', async () => {
  const t = fixture({
    storage: { 'zq.device.id': MINE },
    notebooks: [
      { id: 40, title: '只聊天' },
      { id: 41, title: '这台设备的文件夹对话', folderPath: '/proj/mine', deviceId: MINE },
      { id: 42, title: '另一台设备的文件夹对话', folderPath: '/proj/mine', deviceId: OTHER }
    ]
  });
  assert.equal(t.ctx.folderChatVisible({ id: 40, title: '只聊天' }), true,
    '只聊天被按设备挡住了');
  assert.equal(t.ctx.folderChatVisible({ id: 41, folderPath: '/proj/mine', deviceId: MINE }), true,
    '这台设备自己建的文件夹对话被挡住了');
  assert.equal(t.ctx.folderChatVisible({ id: 42, folderPath: '/proj/mine', deviceId: OTHER }), false,
    '另一台设备建的文件夹对话没有挡住');
  assert.deepEqual(t.ctx.chatOnlyNotebooks().map((nb) => nb.id), [40],
    '只聊天没有照旧出现在对话列表里（它不该按设备分）');
  // 第三百零一轮 F49：loadAiNotebooks 不能把函数直接交给 filter（第二个参数是下标）。
  // 当前是 41（这台设备的文件夹对话），刷新后必须还停在 41，不能被切到 40。
  t.state.notebookId = 41;
  await t.ctx.loadAiNotebooks();
  assert.equal(t.state.notebookId, 41,
    '刷新后把当前文件夹对话切成了别的（filter 的下标被当成了文件夹列表）');
});

check('启动时不自动打开别的设备的文件夹对话，也不给它补记成这台电脑的', async () => {
  const t = fixture({
    storage: { 'zq.device.id': MINE },
    notebooks: [
      { id: 50, title: '另一台电脑的文件夹对话', folderPath: '/Users/other/proj', deviceId: OTHER },
      { id: 51, title: '另一台同路径的文件夹对话', folderPath: '/proj/mine', deviceId: OTHER },
      { id: 52, title: '这台电脑的只聊天' }
    ]
  });
  await t.ctx.loadAiNotebooks();
  assert.equal(t.state.notebookId, 52, '启动时自动打开了别的设备的文件夹对话');
  assert.equal(t.store.get('zq-ai-notebook'), '52', '记住的当前对话是别的设备的');
});

check('全是别的设备的文件夹对话时，启动落在空白新对话上', async () => {
  const t = fixture({
    storage: { 'zq.device.id': MINE },
    notebooks: [{ id: 60, title: '另一台电脑的', folderPath: '/Users/other/proj', deviceId: OTHER }]
  });
  await t.ctx.loadAiNotebooks();
  assert.equal(t.state.notebookId, null, '打开了别的电脑的文件夹对话');
  assert.equal(t.state.freshChat, true, '没有落在空白新对话上');
});

check('在文件夹里新开对话时把设备号交给服务器', async () => {
  const t = fixture({ storage: {}, folders: ['/proj/mine'] });
  await t.ctx.startFolderChat('/proj/mine');
  assert.equal(t.calls.posts.length, 1, '没有创建文件夹里的对话');
  const body = t.calls.posts[0].body;
  assert.equal(body.folderPath, '/proj/mine');
  assert.equal(body.deviceId, t.ctx.deviceId(), '创建时没有带上这台设备的设备号');
  assert.match(body.deviceId, /^[A-Za-z0-9_-]{8,64}$/, '设备号格式不对');
});

check('侧栏只列这台电脑授权过的文件夹：过期的最近项目和文件夹不在列表里的对话都不出现，点加号不会再提示没授权', async () => {
  const t = fixture({
    storage: { 'zq.device.id': MINE, 'zq.ws.recent': JSON.stringify(['/proj/gone-but-remembered']) },
    notebooks: [
      { id: 70, title: '设备还是这台、文件夹已经不在列表里', folderPath: '/proj/not-in-list', deviceId: MINE },
      { id: 71, title: '另一台电脑的路径', folderPath: '/Users/other/proj' }
    ]
  });
  await t.ctx.loadLocalChats();
  assert.deepEqual(Array.from(t.state.folderBlocks || [], (block) => block.path), ['/proj/mine'],
    '侧栏列了这台电脑没授权过的文件夹（过期的最近项目 / 文件夹已经不在列表里的对话）');
  assert.deepEqual(Array.from(t.ctx.knownFolders()), ['/proj/mine'], '「这台电脑的文件夹」里混进了没授权过的路径');
  // 侧栏里能点的每个文件夹都要能选中：不会弹「这个文件夹还没在本机授权过」
  for (const folder of t.ctx.knownFolders()) {
    t.calls.toast = '';
    t.ctx.selectFolder(folder);
    assert.equal(t.calls.toast, '', '点侧栏里的文件夹 ' + folder + ' 弹了没授权：' + t.calls.toast);
  }
  assert.equal(t.ctx.folderChatVisible({ id: 70, folderPath: '/proj/not-in-list', deviceId: MINE }), false,
    '文件夹不在这台电脑的列表里，文件夹对话还显示');
});

check('以前跑过、但这台电脑没在「选文件夹」里授权过的文件夹：加号先弹选文件夹，不会等发出去才报没授权', async () => {
  const HISTORY = '/proj/history';
  const t = fixture({
    storage: { 'zq.device.id': MINE },
    folders: ['/proj/mine', HISTORY],
    authorized: ['/proj/mine'],
    pickTo: HISTORY
  });
  assert.equal(await t.ctx.folderRunnable(HISTORY), false, '历史文件夹被当成了已授权');
  assert.equal(await t.ctx.folderRunnable('/proj/mine'), true, '授权过的文件夹被当成没授权');
  await t.ctx.prepareFolderChat(HISTORY);
  await tick(); await tick();
  assert.equal(t.calls.pick, 1, '加号没有先弹系统的「选文件夹」框');
  assert.match(String(t.calls.toast), /选一次/, '没有说清要先选一次：' + t.calls.toast);
  assert.equal(t.ctx.wsStatus.selectedRoot, HISTORY, '选回来之后没有接着在这个文件夹里新建');
  assert.equal(t.calls.posts.length, 0, '还没选回来就建了对话（应该在创建之前就挡）');
});

check('从没授权的历史文件夹里发消息：先让选一次，文字留着，不建对话也不起本机一轮', async () => {
  const HISTORY = '/proj/history';
  const t = fixture({
    storage: { 'zq.device.id': MINE },
    folders: ['/proj/mine', HISTORY],
    authorized: ['/proj/mine'],
    pickTo: HISTORY
  });
  t.ctx.wsStatus.selectedRoot = HISTORY;
  t.input.value = '在这跑一下';
  await t.ctx.sendAiMessage();
  assert.equal(t.calls.pick, 1, '没有弹出「选文件夹」');
  assert.equal(t.calls.posts.length, 0, '没授权就先建了对话');
  assert.equal(t.calls.sends.length, 0, '没授权就起了本机一轮');
  assert.equal(t.input.value, '在这跑一下', '文字被吃掉了');
  assert.equal(t.state.sendEntering, false, '卡在发送中');
  // 系统选文件夹框是异步的：等它真的选回来（用户点完之后才会再发）
  await tick(); await tick();
  assert.equal(await t.ctx.folderRunnable(HISTORY), true, '选回来之后仍被当成没授权');
  // 选回来之后再发：应当正常走这一台电脑的本机一轮
  t.input.value = '在这跑一下';
  await t.ctx.sendAiMessage();
  assert.equal(t.calls.pick, 1, '选过一次之后还在反复弹选文件夹');
  assert.equal(t.calls.sends.length, 1, '选回来之后仍然发不出去');
});

(async () => {
  let failed = 0;
  for (const [name, fn] of checks) {
    try {
      await fn();
    } catch (error) {
      failed++;
      console.error('not ok - ' + name + '\n  ' + (error && error.stack || error).toString().split('\n').slice(0, 6).join('\n  '));
    }
  }
  if (failed) {
    console.error(failed + ' 条没过');
    process.exit(1);
  }
  console.log('ALL-GREEN');
})().catch((error) => { console.error(error); process.exit(1); });
