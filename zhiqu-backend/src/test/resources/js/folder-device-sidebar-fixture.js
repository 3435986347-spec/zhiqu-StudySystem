// 文件夹里的对话按设备隔离——真浏览器（WKWebView）里看的 DOM 样本（第二百五十四轮）。
//
// 这里只生成一个可以独立打开的 HTML：页面实现是发布版 assets/pages/ai-assistant.js（整份内联进 module script），
// 只把外壳（zqLocal 桥、localStorage、请求）换成桩，然后真的跑 loadLocalChats，把左侧文件夹栏画出来。
// 断言在 folder-device-sidebar-check.swift / FolderDeviceSidebarBrowserTest 里；本脚本只负责生成和自检。
//
// 用法：node folder-device-sidebar-fixture.js <static 目录> <输出 html>
// 打印 ALL-GREEN 且退出码 0 = 页面生成好了。
const fs = require('fs');
const path = require('path');

const staticRoot = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
const source = fs.readFileSync(path.join(staticRoot, 'assets/pages/ai-assistant.js'), 'utf8');
for (const mark of ['function folderChatVisible', 'function deviceId()', 'async function loadLocalChats', 'function folderSectionHtml']) {
  if (!source.includes(mark)) throw new Error('发布版页面里找不到 ' + mark + ' —— 判据要盯的实现搬走了？');
}

// 模块顶层还是只声明；这几行测试专用导出只在这个生成出来的页里追加，不进仓库的发布文件。
const expose = `
window.__zq = {
  bind, loadLocalChats, deviceId, folderChatVisible,
  get state() { return state; },
  get wsStatus() { return wsStatus; },
  setWsStatus(v) { wsStatus = v; }
};
`;

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>body{font:14px sans-serif}</style></head>
<body>
<div class="zq-ai-side"><div id="zq-local-chats" class="zq-ai-notebooks"></div></div>
<div id="zq-draft"></div>
<div style="display:none">
  <div id="zq-ws-bar"><button type="button" id="zq-ws-project"><span id="zq-ws-project-name"></span></button><button type="button" id="zq-tier"><span id="zq-tier-name"></span></button><div id="zq-tier-menu"></div><div id="zq-ws-menu"></div><div id="zq-ws-bar-note"></div></div>
  <div id="zq-tier-pick"></div>
  <div id="zq-current-notebook"></div>
  <div id="zq-notebooks"></div>
  <button type="button" id="zq-send"></button>
</div>
<script>
window.__calls = [];
Object.defineProperty(window, 'localStorage', { value: (function(){
  var m = new Map([['zq.device.id', 'dev-mine-0001'], ['zq.ws.recent', JSON.stringify(['/proj/gone-but-remembered'])]]);
  return { getItem: function(k){ return m.has(k) ? m.get(k) : null; }, setItem: function(k, v){ m.set(k, String(v)); }, removeItem: function(k){ m.delete(k); } };
})() });
window.__runnable = ['/proj/mine'];
window.__pickCalls = 0;
window.webkit = { messageHandlers: { zqLocal: { postMessage: function(body){
  window.__calls.push(body);
  if (!body) return Promise.resolve({});
  if (body.action === 'sessions') return Promise.resolve({ path: body.folder, folder: String(body.folder).split('/').pop(), sessions: [] });
  if (body.action === 'read') {
    // 外壳只对「选文件夹」里授权过的放行：'/proj/history' 是只能读历史记录的那种
    if (window.__runnable.indexOf(body.folder) >= 0) return Promise.resolve({ content: '', absent: true });
    return Promise.reject(new Error('这个文件夹还没在「选文件夹」里选过'));
  }
  if (body.action === 'pick') {
    window.__pickCalls += 1;
    var picked = '/proj/history';
    if (window.__runnable.indexOf(picked) < 0) window.__runnable.push(picked);
    return Promise.resolve({ folder: picked });
  }
  if (body.action === 'status') return Promise.resolve({ available: true, running: false, folders: window.__runnable.concat(['/proj/history']), network: 'on' });
  return Promise.resolve({});
} } } };
window.__shared = {
  state: { notebooks: [], notebooksLoaded: true, freshChat: false, notebookId: null, localSessions: [],
    folderBlocks: [], folderOpen: {}, chatOnly: false, messages: [], pendingSources: [],
    localChatId: '', localChatFolder: '', localChatTitle: '', transcriptOnly: false },
  $: function(sel, root){ return (root || document).querySelector(sel); },
  $all: function(sel, root){ return Array.prototype.slice.call((root || document).querySelectorAll(sel)); },
  esc: function(v){ return String(v == null ? '' : v); },
  icon: function(){ return ''; },
  safe: function(_name, fn){ return Promise.resolve().then(fn); },
  toast: function(message){ window.__toast = message; },
  drafts: { clearIf: function(){} },
  keepDraft: function(){ return { key: function(){ return 'draft'; }, flush: function(){}, reload: function(){} }; },
  API: {}, REQUEST_TIMEOUT_MS: 1000, api: {
    get: function(url){ return Promise.resolve(url === '/ai/notebooks' ? (window.__notebooks || []) : []); },
    post: function(url, body){ window.__calls.push({ url: url, body: body }); return Promise.resolve(Object.assign({ id: 200 }, body)); },
    put: function(url, body){ window.__calls.push({ url: url, body: body }); return Promise.resolve(Object.assign({ id: 201 }, body)); }
  },
  token: '', role: 'USER', requestError: function(){}, redirectToLogin: function(){},
  nowMs: function(){ return 0; }, serverTime: function(){ return 0; },
  empty: function(){ return ''; }, notice: function(){}, askConfirm: function(){ return Promise.resolve(true); },
  askText: function(){ return Promise.resolve(''); }, openModal: function(){ return null; }, popMenu: function(){},
  freqLabel: function(x){ return x; }, normalizeModelList: function(x){ return x || []; },
  renderMarkdown: function(x){ return x; }, renderMathIn: function(){}
};
</script>
<script type="module">
${source}
${expose}
</script>
<script type="module">
(async function(){
  try {
    var zq = window.__zq;
    if (!zq) throw new Error('页面模块没起来');
    zq.bind(window.__shared);
    // 这台电脑（mine）选过 /proj/mine；账号里还有另一台设备在同一路径、另一台电脑的文件夹、以及一段只聊天。
    zq.setWsStatus({ selectedRoot: '/proj/mine', selectedMode: 'READ', enabled: true, folders: ['/proj/mine', '/proj/history'], desktop: true });
    var notebooks = [
      { id: 1, title: '本机文件夹里的', folderPath: '/proj/mine', deviceId: 'dev-mine-0001' },
      { id: 2, title: '另一台同路径的', folderPath: '/proj/mine', deviceId: 'dev-other-0001' },
      { id: 3, title: '旧数据本机文件夹', folderPath: '/proj/mine' },
      { id: 4, title: '以前那台电脑的文件夹', folderPath: '/Users/other/proj' },
      { id: 5, title: '只聊天' },
      { id: 6, title: '设备还是这台、文件夹已经不在列表里', folderPath: '/proj/not-in-list', deviceId: 'dev-mine-0001' }
    ];
    zq.state.notebooks = notebooks.slice();
    await zq.loadLocalChats();
    var host = document.getElementById('zq-local-chats');
    window.__result = {
      deviceId: zq.deviceId(),
      folders: Array.prototype.map.call(host.querySelectorAll('[data-folder]'), function(b){ return b.getAttribute('data-folder'); }),
      rows: Array.prototype.map.call(host.querySelectorAll('[data-local-row]'), function(b){ return b.getAttribute('data-local-row') + '|' + b.getAttribute('data-local-folder'); }),
      chatOnly: Array.prototype.map.call(host.querySelectorAll('[data-chat-nb]'), function(b){ return b.getAttribute('data-chat-nb'); }),
      text: host.textContent.replace(/\\s+/g, ' ').trim()
    };
    // 只能读历史记录、还没在「选文件夹」里授权过的文件夹：加号先弹系统选文件夹，选回来再在这里新建
    var plus = host.querySelector('[data-folder-new="/proj/history"]');
    if (!plus) throw new Error('历史文件夹没有加号');
    plus.click();
    await new Promise(function(resolve){ setTimeout(resolve, 80); });
    window.__result.historyPick = {
      pickCalls: window.__pickCalls,
      toast: window.__toast || '',
      currentFolder: zq.wsStatus && zq.wsStatus.selectedRoot,
      folders: Array.prototype.map.call(document.querySelectorAll('[data-folder]'), function(b){ return b.getAttribute('data-folder'); })
    };
    window.__done = true;
  } catch (e) {
    window.__result = { error: String(e && e.stack || e) };
    window.__done = true;
  }
})();
</script>
</body></html>`;

fs.writeFileSync(output, html, 'utf8');
console.log('written=' + output);
console.log('ALL-GREEN');
