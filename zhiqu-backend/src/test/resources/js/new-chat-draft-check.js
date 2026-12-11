// 新对话的真实入口与首次发送：空白编辑态不创建Notebook；文件和草稿跟着首次创建走。
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.resolve(process.argv[2], 'pages/ai-assistant.js'), 'utf8')
  .replace(/^export function /gm, 'function ').replace(/^export const /gm, 'const ').replace(/^export \{[^\n]*\};/gm, '');
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture({ fresh = false, chatOnly = false, desktop = true, notebooks = [], deferCreate = false, legacyNotebook = false } = {}) {
  const storage = new Map(), posts = [], uploads = [], sends = [], notices = [], pending = [];
  const input = { value: fresh ? '继续处理' : '原对话未发的草稿', style: {}, focus() {}, dispatchEvent() {}, setAttribute() {}, removeAttribute() {} };
  const plus = { onclick: null, getAttribute: () => '/folder/B' };
  const legacyHost = { innerHTML: '' }, legacyRow = { dataset: { notebook: '9' } };
  const state = { freshChat: fresh, chatOnly, notebookId: fresh ? null : 7, notebooks: notebooks.slice(), messages: fresh ? [] : [{ role: 'user', content: '原对话' }], pendingSources: [], reasoningExpanded: {}, generatedFiles: [] };
  let id = 80, uploadFailure = false, createFailure = false;
  const ctx = vm.createContext({ console, Date, Promise, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    document: { getElementById: () => null, createElement: () => ({ setAttribute() {} }) }, Event: class { constructor(type) { this.type = type; } },
    window: desktop ? { webkit: { messageHandlers: { zqLocal: { postMessage: async () => ({}) } } } } : {},
    localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) },
    URL: { createObjectURL: (file) => 'blob:' + file.name, revokeObjectURL() {} } });
  vm.runInContext(src, ctx);
  ctx.bind({ state, $: (q) => q === '#zq-draft' ? input : q === '#zq-notebooks' && legacyNotebook ? legacyHost : null,
    $all: (q) => q === '[data-folder-new]' ? [plus] : q === '[data-notebook]' && legacyNotebook ? [legacyRow] : [], esc: String, icon: () => '', nowMs: () => 100,
    drafts: { clearIf() {} }, toast: (message) => notices.push(message), safe: async (_name, fn) => fn(),
    // 第二百五十轮起首发会再 POST /ai/notebooks/{id}/auto-title（起标题）。这里只记「创建」那一条：
    // 别把起标题也算成「又建了一个 Notebook」（第二百五十四轮全量回归发现的旧夹具缺口，产品行为没动）。
    api: { post: async (url, body) => { if (url === '/ai/notebooks') posts.push({ url, body }); if (createFailure) throw new Error('创建失败'); if (deferCreate) await new Promise((resolve) => pending.push(resolve)); return { id: ++id, ...body }; },
      put: async (_url, body) => ({ selectedRoot: body.root, selectedMode: body.mode, enabled: true }), upload: async (url, file) => { uploads.push({ url, file }); if (uploadFailure) throw new Error('上传失败'); return { id: ++id, title: file.name, status: 'READY', sourceType: file.type.startsWith('image/') ? 'IMAGE' : 'FILE' }; } } });
  ctx.wsStatus = { selectedRoot: '/folder/A', selectedMode: 'WRITE', enabled: true, folders: ['/folder/A', '/folder/B'] };
  for (const name of ['renderChatSidebar', 'renderCurrentNotebookLabel', 'renderAiMessages', 'renderArtifacts', 'loadLocalChats', 'paintWorkspaceChoice', 'closeWorkspaceMenu', 'closeSlashMenu', 'syncTurnUi', 'clearPlanModalQueue', 'watchAutoTitle', 'markPendingSend', 'stopStreamWatch', 'paintSlash', 'beginTurn', 'persistTurn', 'pumpSendQueue']) ctx[name] = () => {};
  ctx.runningTurn = () => null; ctx.currentTurn = () => null;
  ctx.reasoningModeForRequest = () => 'OFF'; ctx.makeStreamApplier = () => () => {};
  ctx.loadAiNotebooks = async () => {}; ctx.loadAiMessages = async () => {}; ctx.loadAiSources = async () => {}; ctx.renderAgentPanels = async () => {};
  ctx.fetchLocalTranscript = async () => ({ messages: [{ role: 'user', content: '旧的命令行会话' }] });
  ctx.endTurn = () => { state.aiSending = false; };
  ctx.streamAiChat = async (body) => { sends.push({ kind: 'web', ...body }); };
  ctx.sendDesktopTurn = async (text, command) => { sends.push({ kind: 'desktop', text, command, notebookId: state.notebookId, folder: ctx.wsStatus.selectedRoot, sources: state.pendingSources.slice() }); state.aiSending = true; };
  const saved = new Map(); let shownKey = ctx.chatDraftKey();
  state.chatDraft = { key: () => shownKey, flush: () => saved.set(shownKey, input.value), reload: () => { saved.set(shownKey, input.value); shownKey = ctx.chatDraftKey(); input.value = saved.get(shownKey) || ''; } };
  const folderPlus = () => { ctx.wireLocalChats({}); plus.onclick({ stopPropagation() {} }); };
  return { ctx, state, input, posts, uploads, sends, notices, storage, saved, folderPlus, legacyRow,
    setUploadFailure(value) { uploadFailure = value; }, setCreateFailure(value) { createFailure = value; }, release() { pending.splice(0).forEach((resolve) => resolve()); } };
}
const checks = [];
const check = (name, fn) => checks.push([name, fn]);
check('顶部新对话只开空白态：沿用文件夹、不创建、不归档，原草稿先存好', async () => {
  const t = fixture(); t.ctx.startFreshChat(); await tick();
  assert.equal(t.posts.length, 0, '点新对话就创建了Notebook');
  assert.equal(t.state.freshChat, true); assert.equal(t.state.notebookId, null);
  assert.equal(t.state.messages.length, 0); assert.equal(t.state.localChatId, '');
  assert.equal(t.ctx.wsStatus.selectedRoot, '/folder/A');
  assert.equal(t.saved.get('chat.7'), '原对话未发的草稿'); assert.equal(t.input.value, '');
  assert.equal(t.state.notebooks.length, 0); assert.equal(t.storage.has('zq.folder.drafts'), false);
});
check('文件夹加号只预选该文件夹；空白态连点新建保留当前文字和附件', async () => {
  const t = fixture(); t.folderPlus(); await tick();
  assert.equal(t.posts.length, 0, '文件夹加号不应立刻创建Notebook');
  assert.equal(t.ctx.wsStatus.selectedRoot, '/folder/B'); assert.equal(t.state.notebookId, null);
  t.input.value = '正在编写'; const file = { id: 12, title: '保留的附件', status: 'READY' }; t.state.pendingSources.push(file);
  t.folderPlus(); t.ctx.startFreshChat(); await tick();
  assert.equal(t.posts.length, 0); assert.equal(t.input.value, '正在编写'); assert.equal(t.state.pendingSources[0], file);
});
check('首次发送按最后选的文件夹创建；不复用其他空Notebook、不吞文字和附件', async () => {
  const t = fixture({ fresh: true, notebooks: [{ id: 55, title: '未命名聊天', folderPath: '/folder/B' }] });
  t.ctx.selectFolder('/folder/B'); const attached = { id: 13, title: '已选资料', status: 'READY' }; t.state.pendingSources.push(attached);
  await t.ctx.sendAiMessage();
  assert.equal(t.posts.length, 1, '新开首句不能复用旧占位Notebook'); assert.equal(t.posts[0].body.folderPath, '/folder/B');
  assert.notEqual(t.state.notebookId, 55); assert.equal(t.sends.length, 1); assert.equal(t.sends[0].text, '继续处理');
  assert.equal(t.sends[0].sources[0], attached, '首次创建吞掉了已选附件');
  assert.equal(t.state.chatDraft.key(), 'chat.' + t.state.notebookId);
  assert.equal(t.saved.get(t.state.chatDraft.key()), '继续处理', '草稿未迁移到新会话，上传失败后无法恢复');
});
check('新建和发送连续点击只创建一次，创建中的文字与附件保留', async () => {
  const t = fixture({ fresh: true, deferCreate: true });
  const first = t.ctx.sendAiMessage(); const second = t.ctx.sendAiMessage(); t.ctx.startFreshChat();
  await tick(); assert.equal(t.posts.length, 1); t.release(); await Promise.all([first, second]);
  assert.equal(t.posts.length, 1); assert.equal(t.sends.length, 1);
});
check('首发创建期间的新建、加号、只聊天与目录切换不改当前归属', async () => {
  const t = fixture({ fresh: true, deferCreate: true });
  const sending = t.ctx.sendAiMessage(); await tick();
  t.ctx.startFreshChat(); t.folderPlus(); t.ctx.startChatOnly();
  t.ctx.selectFolder('/folder/B'); t.ctx.switchWorkspace('WRITE', '/folder/B');
  assert.equal(t.state.chatOnly, false); assert.equal(t.ctx.wsStatus.selectedRoot, '/folder/A');
  assert.equal(t.state.notebookId, null); assert.equal(t.posts.length, 1);
  t.release(); await sending;
  assert.equal(t.posts[0].body.folderPath, '/folder/A'); assert.equal(t.sends[0].folder, '/folder/A');
  assert.equal(t.state.localChatFolder, '/folder/A');
});
check('网页连接本机后端时，文件夹加号的预选也由首次发送归档', async () => {
  const t = fixture({ desktop: false }); t.folderPlus(); await tick();
  assert.equal(t.posts.length, 0); assert.equal(t.state.notebookId, null);
  t.input.value = '网页首句'; await t.ctx.sendAiMessage();
  assert.equal(t.posts.length, 1); assert.equal(t.posts[0].body.folderPath, '/folder/B');
  assert.equal(t.sends[0].kind, 'web');
});
for (const entry of ['folder-notebook', 'chat-notebook', 'cli-session', 'legacy-notebook']) {
  check('首次创建未返回时点已有会话不丢文字和附件：' + entry, async () => {
    const t = fixture({ fresh: true, deferCreate: true, legacyNotebook: entry === 'legacy-notebook',
      notebooks: [{ id: 9, title: '已有Beta对话', folderPath: '/folder/B' }] });
    t.state.localSessions = [{ id: 'app-9', folder: '/folder/B' }, { id: 'cli-9', folder: '/folder/B' }];
    t.ctx.wsStatus.selectedMode = 'OFF'; t.ctx.wsStatus.enabled = false;
    const file = { name: '首句资料.txt', type: 'text/plain' };
    await t.ctx.uploadAiFiles([file], true);
    const sending = t.ctx.sendAiMessage(); await tick();
    try {
      if (entry === 'folder-notebook') t.ctx.openLocalChat('app-9');
      else if (entry === 'chat-notebook') t.ctx.openChatNotebook(9);
      else if (entry === 'cli-session') t.ctx.openLocalChat('cli-9');
      else { t.ctx.renderNotebooks(); t.legacyRow.onclick({ target: { closest: () => null } }); }
      assert.equal(t.state.notebookId, null, '已有会话入口改动了正在创建的新对话');
      assert.equal(t.state.freshChat, true); assert.equal(t.state.chatOnly, false);
      assert.equal(t.input.value, '继续处理', '切换入口清空了正在发送的文字');
      assert.equal(t.state.pendingSources.length, 1, '切换入口清空了待上传附件');
      assert.equal(t.state.pendingSources[0]._file, file);
    } finally { t.release(); await sending; }
    assert.equal(t.posts.length, 1); assert.equal(t.posts[0].body.folderPath, '/folder/A');
    assert.equal(t.uploads.length, 1); assert.equal(t.sends.length, 1);
    const sourceId = t.sends[0].contextOptions.selectedSourceIds[0];
    assert.ok(sourceId > 0); assert.equal(t.state.messages.find((m) => m.role === 'user').attachments[0].id, sourceId);
  });
}
check('回答正在生成时仍能正常切换已有会话，冻结只限首次初始化', async () => {
  const t = fixture({ fresh: true, notebooks: [{ id: 9, title: 'Beta对话', folderPath: '/folder/B' }] });
  t.state.sendEntering = false; t.state.aiSending = true;
  t.state.localSessions = [{ id: 'app-9', folder: '/folder/B' }];
  t.ctx.openLocalChat('app-9'); assert.equal(t.state.notebookId, 9);
  t.ctx.openChatNotebook(9); assert.equal(t.state.chatOnly, true);
});
check('只聊天仍先开空白态，首发不携带文件夹，创建失败保留待发内容', async () => {
  const t = fixture(); t.ctx.startChatOnly(); await tick();
  assert.equal(t.posts.length, 0); assert.equal(t.state.chatOnly, true);
  t.input.value = '只聊天第一句'; await t.ctx.sendAiMessage();
  assert.equal(t.posts.length, 1); assert.equal(t.posts[0].body.folderPath, undefined); assert.equal(t.sends[0].kind, 'web');
  const failed = fixture({ fresh: true }); failed.setCreateFailure(true); await failed.ctx.sendAiMessage();
  assert.equal(failed.input.value, '继续处理'); assert.equal(failed.state.notebookId, null); assert.equal(failed.state.sendEntering, false);
});
check('空白态选文件只暂存：首发创建后上传，同一句携带上传结果与预览', async () => {
  const t = fixture({ fresh: true, desktop: false }); const file = { name: '图.png', type: 'image/png' };
  await t.ctx.uploadAiFiles([file], true);
  assert.equal(t.posts.length, 0, '选文件不能提前创建Notebook'); assert.equal(t.uploads.length, 0);
  assert.equal(t.state.pendingSources.length, 1); assert.equal(t.state.pendingSources[0]._file, file);
  t.ctx.selectFolder('/folder/B'); await t.ctx.sendAiMessage();
  assert.equal(t.posts.length, 1); assert.equal(t.posts[0].body.folderPath, '/folder/B'); assert.equal(t.uploads.length, 1);
  assert.equal(t.sends[0].contextOptions.selectedSourceIds[0] > 0, true);
  const sent = t.state.messages.find((m) => m.role === 'user').attachments[0];
  assert.equal(sent.id, t.sends[0].contextOptions.selectedSourceIds[0]); assert.equal(sent.previewUrl, 'blob:图.png');
});
check('上传失败保留文字和文件可重试，已建Notebook不重复创建', async () => {
  const t = fixture({ fresh: true }); const file = { name: '资料.txt', type: 'text/plain' };
  await t.ctx.uploadAiFiles([file], true); t.setUploadFailure(true); await t.ctx.sendAiMessage();
  assert.equal(t.posts.length, 1); assert.equal(t.sends.length, 0); assert.equal(t.input.value, '继续处理');
  assert.equal(t.state.pendingSources[0]._file, file); assert.equal(t.state.sendEntering, false);
  t.setUploadFailure(false); await t.ctx.sendAiMessage();
  assert.equal(t.posts.length, 1); assert.equal(t.uploads.length, 2); assert.equal(t.sends.length, 1);
});
check('已有对话仍立即上传资料，不改原上传接口流程', async () => {
  const t = fixture(); await t.ctx.uploadAiFiles([{ name: '原对话.txt', type: 'text/plain' }], true);
  assert.equal(t.posts.length, 0); assert.equal(t.uploads.length, 1); assert.equal(t.uploads[0].url, '/ai/notebooks/7/sources/upload');
  assert.equal(t.state.pendingSources[0].title, '原对话.txt');
});
(async () => { let failed = 0; for (const [name, fn] of checks) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.error('FAIL', name, '\n', e.stack); } } if (failed) process.exitCode = 1; else console.log('ALL-GREEN'); })();
