// 本机reader的合同通过真实openLocalChat接入发布页面，不能再丢思考、调用和结果。
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.resolve(process.argv[2], 'pages/ai-assistant.js'), 'utf8')
  .replace(/^export function /gm, 'function ').replace(/^export const /gm, 'const ').replace(/^export \{[^\n]*\};/gm, '');
const state = { notebooks: [], localSessions: [{ id: 'cli-1', folder: '/tmp/project', title: '构建检查' }], reasoningExpanded: {} };
const rows = [
  { role: 'user', content: '检查构建' },
  { role: 'assistant', content: '', reasoning: '先看测试', toolCalls: [{ id: 'c1', name: 'shell', arguments: '{"command":"npm test"}' }], toolResults: [{ id: 'c1', content: 'actual output <img src=x>' }] },
  { role: 'assistant', content: '结论', steps: { steps: [{ id: 'saved', kind: 'read', title: '读取', status: 'ok', detail: { path: 'README.md' } }] }, toolCalls: [{ id: 'duplicate', name: 'read_file', arguments: '{"path":"README.md"}' }] },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'search', arguments: '{"query":"TODO"}' }] },
];
const ctx = vm.createContext({ console, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, document: {}, window: {} });
vm.runInContext(src, ctx);
ctx.bind({ state, $: () => null, $all: () => [], esc: (s) => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;'), icon: () => '<svg></svg>' });
for (const name of ['setChatOnly', 'selectFolder', 'renderCurrentNotebookLabel', 'renderAiMessages', 'renderChatSidebar']) ctx[name] = () => {};
ctx.sessionLabel = () => '构建检查';
ctx.fetchLocalTranscript = () => Promise.resolve({ messages: rows, earlier: true });

(async () => {
  ctx.openLocalChat('cli-1');
  await Promise.resolve(); await Promise.resolve();
  assert.equal(state.messages.length, 4);
  assert.equal(state.transcriptEarlier, true);
  const action = state.messages[1];
  assert.ok(action.steps && Array.isArray(action.steps.steps), 'openLocalChat丢掉了本机步骤');
  const steps = action.steps.steps;
  assert.equal(steps.length, 2);
  assert.equal(steps[0].kind, 'thinking');
  assert.equal(steps[0].detail.text, '先看测试');
  assert.equal(steps[1].kind, 'run');
  assert.equal(steps[1].detail.command, 'npm test');
  assert.equal(steps[1].detail.output, 'actual output <img src=x>');
  assert.equal(steps[1].detail.exitCode, undefined, '未存的退出码不能编出来');
  assert.equal(steps[1].ms, undefined, '未存的耗时不能编出来');
  assert.equal(state.messages[2].steps.steps.length, 1, '已有步骤又按toolCalls重建了一份');
  assert.equal(state.messages[2].steps.steps[0].id, 'saved');
  const missing = state.messages[3].steps.steps[0];
  assert.match(missing.summary, /没有.*结果|仅有调用/);
  assert.equal(state.messages[3].steps.steps.some((s) => s.kind === 'thinking'), false, '未存的思考不能编出来');
  assert.equal(missing.detail.exitCode, undefined);
  state.reasoningExpanded[action.requestId + ':' + steps[1].id] = true;
  const html = ctx.traceStepsHtml(action.steps, action.requestId);
  assert.ok(html.includes('&lt;img') && !html.includes('<img'), '工具输出变成了HTML');
  console.log('ALL-GREEN');
})().catch((error) => { console.error(error); process.exitCode = 1; });
