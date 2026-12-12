// 空白新对话、只在本机的记录，都没有服务器上的对话号。
// 不带号去问 /ai/messages 和 /ai/context，后端落到「默认对话」。
// 旧回包回来时两边都是 null，对得上，就把别的会话画进来。
// 切到本机记录时如果只改 notebookId、不重画决策，上一段的计划留在右侧。
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.resolve(process.argv[2]), 'utf8')
  .replace(/^export function /gm, 'function ')
  .replace(/^export const /gm, 'const ')
  .replace(/^export \{[^\n]*\};/gm, '');

const requests = [];
const api = {
  get: async (url) => { requests.push(String(url)); return String(url).indexOf('/ai/messages') === 0 ? DEFAULT_CHAT : []; },
  post: async () => ({})
};
const DEFAULT_CHAT = [{ id: 9, role: 'user', content: '默认对话里的旧话' }];
const draftInput = { value: '', style: {}, focus() {} };
const plan = { id: 'zq-plan-panel', hidden: true, innerHTML: '', dataset: {} };
const planCard = { id: 'zq-plan-card', hidden: true, innerHTML: '', dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } };
const decision = { id: 'zq-decision', hidden: true, innerHTML: '', dataset: {} };
const els = { 'zq-plan-panel': plan, 'zq-plan-card': planCard, 'zq-decision': decision };
function el(id) {
  return els[id] || (els[id] = {
    id, hidden: true, innerHTML: '', dataset: {}, style: {}, value: '',
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    setAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
    appendChild() {}, focus() {}, children: []
  });
}
const store = { getItem: () => null, setItem() {}, removeItem() {} };
const state = {
  notebooks: [], messages: [], pendingSources: [], reasoningExpanded: {},
  notebookId: 42, freshChat: false, transcriptOnly: false, localSessions: [],
  chatFollow: true, chatHasMore: false, chatLoadingMore: false
};
const ctx = vm.createContext({
  console, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
  sessionStorage: store, localStorage: store,
  document: {
    getElementById: (id) => el(id),
    querySelector: (sel) => (sel === '#zq-plan-panel' ? plan : sel === '#zq-plan-card' ? planCard : sel === '#zq-decision' ? decision : null),
    querySelectorAll: () => [],
    createElement: () => el('node'),
    addEventListener() {}
  },
  window: { addEventListener() {}, removeEventListener() {} }
});
vm.runInContext(src, ctx);
ctx.bind({
  state,
  api,
  $: (sel) => sel === '#zq-plan-panel' ? plan : sel === '#zq-plan-card' ? planCard : sel === '#zq-decision' ? decision : sel === '#zq-draft' ? draftInput : sel === '#zq-send' ? { classList: { toggle() {} }, setAttribute() {} } : null,
  $all: () => [],
  esc: (s) => String(s == null ? '' : s),
  icon: () => '',
  renderMarkdown: (s) => String(s == null ? '' : s),
  nowMs: () => Date.now(), serverTime: () => Date.now(),
  toast() {}, notice() {}, empty: () => '', safe: async (_n, fn) => fn()
});
for (const name of ['renderAiMessages', 'renderChatSidebar', 'renderCurrentNotebookLabel', 'renderNotebooks',
  'renderArtifacts', 'selectFolder', 'loadAiSources', 'renderAgentPanels', 'loadLocalChats', 'askLocalContext']) {
  ctx[name] = () => Promise.resolve();
}

function stopPoll() {
  if (state.streamPollTimer) { clearTimeout(state.streamPollTimer); state.streamPollTimer = null; }
}

(async () => {
  await ctx.loadAiMessages();
  assert.ok(requests.some((url) => url.indexOf('/ai/messages') === 0 && url.indexOf('notebookId=42') >= 0),
    '有对话号时没有按这个号去取消息');
  requests.length = 0;

  state.notebookId = null;
  state.freshChat = true;
  state.transcriptOnly = false;
  state.localChatId = '';
  state.messages = [];
  await ctx.loadAiMessages();
  assert.ok(!requests.some((url) => url.indexOf('/ai/messages') === 0),
    '空白对话去问了不带对话号的消息：' + requests.join(' '));
  assert.ok(!state.messages.some((m) => m && m.content === '默认对话里的旧话'),
    '空白对话画上了默认对话里的旧话');

  state.transcriptOnly = true;
  state.localChatId = 'cli-1';
  state.localChatFolder = '/tmp/project';
  state.messages = [{ role: 'user', content: '本机记录' }];
  requests.length = 0;
  await ctx.loadAiMessages();
  assert.equal(state.messages[0] && state.messages[0].content, '本机记录', '本机记录被默认对话盖掉了');
  assert.ok(!requests.some((url) => url.indexOf('/ai/messages') === 0),
    '本机记录去问了不带对话号的消息：' + requests.join(' '));

  state.transcriptOnly = false;
  state.freshChat = false;
  state.localChatId = '';
  state.notebookId = null;
  state.messages = [{ id: 3, role: 'user', content: '临时' }];
  state.chatHasMore = true;
  state.chatLoadingMore = false;
  requests.length = 0;
  await ctx.loadOlderMessages();
  assert.ok(!requests.some((url) => url.indexOf('/ai/messages') === 0),
    '没有对话号还往前翻，翻到的是默认对话：' + requests.join(' '));

  state.messages = [{ role: 'assistant', content: '', status: 'STREAMING' }];
  state.aiSending = false;
  ctx.watchStreamingMessages();
  assert.ok(!state.streamPollTimer, '空白对话还在轮询默认对话的消息');
  stopPoll();

  requests.length = 0;
  await ctx.refreshContextUsage();
  assert.ok(!requests.some((url) => url.indexOf('/ai/context') === 0 && url.indexOf('notebookId=') < 0),
    '没有对话号时问了默认对话的上下文：' + requests.join(' '));

  state.notebookId = 42;
  state.freshChat = false;
  state.transcriptOnly = false;
  state.messages = [{ role: 'user', content: '做计划' }];
  ctx.receiveDecision({ runId: 'run-1', nb: 42, sameNb: () => state.notebookId === 42 }, {
    decisionId: 'd1',
    questions: [{ id: 'plan', header: '计划', question: '别的会话的计划正文', options: [
      { id: 'auto', label: '开始，全自动（auto）' },
      { id: 'ask', label: '开始，每步确认（ask）' },
      { id: 'revise', label: '先不，接着改计划' }
    ] }]
  });
  assert.equal(plan.hidden, false, '计划没有弹出来');
  assert.equal(planCard.hidden, false, '对话下面的计划提案卡没有弹出来');
  assert.match(plan.innerHTML, /别的会话的计划正文/);
  assert.match(planCard.innerHTML, /AI 提出了一个计划/, '计划提案卡没有 Claude 的标题');
  assert.match(planCard.innerHTML, /data-plan-open/, '计划提案卡没有「打开计划」');
  // 旧版宿主 / 模型自己发的计划问题只有两项：提案卡照 Claude 给出拒绝 / 改 / 接受 / 自动四项
  ctx.receiveDecision({ runId: 'run-2', nb: 42, sameNb: () => state.notebookId === 42 }, {
    decisionId: 'd2', local: true,
    questions: [{ id: 'plan', header: '计划', question: '只有两项的计划', options: [
      { id: 'ask', label: '开始，每步确认（ask）' },
      { id: 'revise', label: '先不，接着改计划' }
    ] }]
  });
  assert.match(planCard.innerHTML, /data-decision-option="auto"/, '旧宿主的计划没有给出自动档');
  assert.match(planCard.innerHTML, /data-plan-more/);
  assert.match(planCard.innerHTML, /zq-plan-mode-menu/);
  assert.equal((planCard.innerHTML.match(/data-decision-option=/g) || []).length, 5, '计划提案卡的三个动作 / 下拉两项不齐');
  assert.match(planCard.innerHTML, /data-decision-cancel>拒绝</, '本机计划没有拒绝 / 停止出口');
  state.localSessions = [{ id: 'cli-1', folder: '/tmp/project', title: '别的记录' }];
  state.chatHasMore = true;
  ctx.openLocalChat('cli-1', '/tmp/project');
  assert.equal(state.transcriptOnly, true);
  assert.equal(plan.hidden, true, '切到本机记录后，上一段的计划还留在右侧');
  assert.equal(planCard.hidden, true, '切走之后计划提案卡还留着');
  assert.equal(plan.innerHTML, '', '切走之后计划正文还在');
  assert.equal(state.chatHasMore, false, '本机记录上还留着上一段的「加载更早的消息」');

  state.notebookId = 42;
  state.freshChat = false;
  state.transcriptOnly = false;
  state.messages = [{ role: 'user', content: '上一段' }];
  state.chatHasMore = true;
  ctx.openBlankChat();
  assert.equal(state.notebookId, null);
  assert.equal(state.chatHasMore, false, '空白对话上还留着上一段的「加载更早的消息」');

  // 桌面里看着命令行记录发 /review：这一轮属于这段记录，不跟别的空号走，会话 id 用它自己的
  state.transcriptOnly = true;
  state.freshChat = false;
  state.notebookId = null;
  state.localChatId = 'cli-a';
  state.localChatFolder = '/tmp/a';
  state.localSessions = [
    { id: 'cli-a', folder: '/tmp/a', title: '甲' },
    { id: 'cli-b', folder: '/tmp/b', title: '乙' }
  ];
  ctx.receiveDecision({
    runId: 'run-local', nb: null, localChat: { id: 'cli-a', folder: '/tmp/a' }, sameNb: () => true
  }, {
    decisionId: 'd-local',
    questions: [{ id: 'plan', header: '计划', question: '甲的计划', options: [
      { id: 'auto', label: '开始，全自动（auto）' },
      { id: 'ask', label: '开始，每步确认（ask）' },
      { id: 'revise', label: '先不，接着改计划' }
    ] }]
  });
  assert.equal(plan.hidden, false, '这段记录上的计划没有弹出来');
  state.localChatId = 'cli-b';
  state.localChatFolder = '/tmp/b';
  ctx.syncTurnUi();
  assert.equal(plan.hidden, true, '另一段命令行记录上还挂着甲的计划');
  state.localChatId = 'cli-a';
  state.localChatFolder = '/tmp/a';
  ctx.syncTurnUi();
  assert.equal(plan.hidden, false, '回到甲之后计划不见了');

  ctx.beginTurn({ nb: null, localChat: { id: 'cli-a', folder: '/tmp/a' }, runId: 'busy-a', sameNb: () => false });
  assert.ok(ctx.currentTurn(), '甲自己的这一轮不该消失');
  state.localChatId = 'cli-b';
  state.localChatFolder = '/tmp/b';
  ctx.syncTurnUi();
  assert.equal(ctx.currentTurn(), undefined, '切到乙之后发送键还停在甲的生成中');
  ctx.endTurn({ nb: null, localChat: { id: 'cli-a', folder: '/tmp/a' }, runId: 'busy-a', turnKey: ctx.turnKey(null, { id: 'cli-a', folder: '/tmp/a' }) });

  const runs = [];
  ctx.wsStatus = { selectedRoot: '/tmp/a', selectedMode: 'READ', enabled: true };
  draftInput.value = '/review';
  const oldPost = api.post;
  api.post = async (url) => {
    if (url === '/access-tokens/desktop-code') return { token: 'zqp_testtoken1234567890' };
    if (url === '/ai/desktop-turn') return { userMessageId: 1, assistantMessageId: 2 };
    return {};
  };
  ctx.localCall = async (body) => { runs.push(body); return { runId: 'desk-1', timeoutMs: 0 }; };
  ctx.waitLocal = async () => ({ conclusion: '看完了' });
  state.localChatId = 'cli-a';
  state.localChatFolder = '/tmp/a';
  state.transcriptOnly = true;
  state.notebookId = null;
  state.messages = [];
  await ctx.sendDesktopTurn('/review', 'review');
  assert.equal(runs[0] && runs[0].sessionId, 'cli-a', '斜杠命令记成了 app-default：' + (runs[0] && runs[0].sessionId));
  api.post = oldPost;
  ctx.endTurn(ctx.currentTurn() || { nb: null, localChat: { id: 'cli-a', folder: '/tmp/a' }, turnKey: ctx.turnKey(null, { id: 'cli-a', folder: '/tmp/a' }) });

  const liveUser = { role: 'user', content: '甲还在跑', _clientKey: 'live-user' };
  const liveAssistant = { role: 'assistant', content: '还没写完', status: 'STREAMING', _clientKey: 'live-a' };
  state.transcriptOnly = true;
  state.notebookId = null;
  state.localChatId = 'cli-a';
  state.localChatFolder = '/tmp/a';
  state.messages = [liveUser, liveAssistant];
  ctx.beginTurn({ nb: null, localChat: { id: 'cli-a', folder: '/tmp/a' }, runId: 'live-run', user: liveUser, assistant: liveAssistant,
    sameNb: function () { return ctx.sameChat(null, { id: 'cli-a', folder: '/tmp/a' }); } });
  ctx.openLocalChat('cli-b', '/tmp/b');
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.ok(!state.messages.some((m) => m && m._clientKey === 'live-a'), '乙的记录里出现了甲还在跑的回答');
  ctx.openLocalChat('cli-a', '/tmp/a');
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.ok(state.messages.some((m) => m && m._clientKey === 'live-a'), '回到甲之后，还在跑的回答不见了');

  console.log('ALL-GREEN');
})().catch((e) => {
  stopPoll();
  console.error(e);
  process.exit(1);
});
