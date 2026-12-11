// 本机reader的合同通过真实openLocalChat接入发布页面，不能再丢思考、调用和结果。
// 第二百六十轮：没有正文的那几轮不再单独成一条，步骤合并到下一条有正文的回答上；灰色折叠只在模型有正文或还在进行时画。
// 第二百六十二轮：整轮完全没有输出时留一条说明（原来那一行是空的 / 整条不画）。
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
  { role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'search', arguments: '{"query":"TODO"}' }] },
  { role: 'assistant', content: '结论', steps: { steps: [{ id: 'saved', kind: 'read', title: '读取', status: 'ok', detail: { path: 'README.md' } }] }, toolCalls: [{ id: 'duplicate', name: 'read_file', arguments: '{"path":"README.md"}' }] },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'read_file', arguments: '{"path":"package.json"}' }] },
  // 第二个回合：只有工具调用和思考、没有一条有正文 —— 整轮没有输出
  { role: 'user', content: '再看一眼' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c9', name: 'shell', arguments: '{"command":"ls"}' }], toolResults: [{ id: 'c9', content: 'a b c' }] },
  { role: 'assistant', content: '', reasoning: '再想想' },
];
const ctx = vm.createContext({ console, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, document: { getElementById: () => null }, window: {} });
vm.runInContext(src, ctx);
ctx.bind({
  state, $: () => null, $all: () => [],
  esc: (s) => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  icon: () => '<svg></svg>',
  renderMarkdown: (x) => String(x),
  serverTime: () => Date.now(), nowMs: () => Date.now(),
  toast: () => {}, notice: () => {}, empty: () => '',
});
for (const name of ['setChatOnly', 'selectFolder', 'renderCurrentNotebookLabel', 'renderChatSidebar']) ctx[name] = () => {};
ctx.sessionLabel = () => '构建检查';
ctx.fetchLocalTranscript = () => Promise.resolve({ messages: rows, earlier: true });

(async () => {
  ctx.openLocalChat('cli-1');
  await Promise.resolve(); await Promise.resolve();
  assert.equal(state.messages.length, 4, '没有正文的那几轮不该各成一条；整轮没有输出的回合留一条说明');
  assert.equal(state.transcriptEarlier, true);
  const answer = state.messages[1];
  assert.equal(answer.role, 'assistant');
  assert.equal(answer.content, '结论');
  assert.ok(answer.steps && Array.isArray(answer.steps.steps), 'openLocalChat丢掉了本机步骤');
  const steps = answer.steps.steps;
  assert.equal(steps.length, 4, '前面两轮的思考、命令、搜索要并到这条回答上');
  assert.equal(new Set(steps.map((s) => s.id)).size, 4, '合并后步骤 id 撞了');
  assert.equal(steps[0].kind, 'thinking');
  assert.equal(steps[0].detail.text, '先看测试');
  assert.equal(steps[1].kind, 'run');
  assert.equal(steps[1].detail.command, 'npm test');
  assert.equal(steps[1].detail.output, 'actual output <img src=x>');
  assert.equal(steps[1].detail.exitCode, undefined, '未存的退出码不能编出来');
  assert.equal(steps[1].ms, undefined, '未存的耗时不能编出来');
  assert.equal(steps[2].kind, 'search');
  assert.match(steps[2].summary, /没有.*结果|仅有调用/, '没有结果的调用要照实说');
  assert.equal(steps[2].detail.exitCode, undefined);
  assert.equal(steps.filter((s) => s.kind === 'thinking').length, 1, '未存的思考不能编出来');
  assert.equal(steps[3].id, 'saved', '已有步骤又按toolCalls重建了一份');
  assert.equal(steps.filter((s) => s.kind === 'read').length, 1, '回答之后没有正文的那一轮不该再冒出来');
  state.reasoningExpanded[answer.requestId + ':' + steps[1].id] = true;
  const html = ctx.traceStepsHtml(answer.steps, answer.requestId);
  assert.ok(html.includes('&lt;img') && !html.includes('<img'), '工具输出变成了HTML');

  // 第二个回合：整轮没有输出 —— 留一条说明，步骤不画
  assert.equal(state.messages[2].role, 'user');
  const quiet = state.messages[3];
  assert.equal(quiet.role, 'assistant');
  assert.equal(quiet.noOutput, true, '整轮没有输出的回合没有标记');
  assert.equal(quiet.hiddenSteps, 2, '这一轮做了两步（命令 + 思考）');
  const quietHtml = ctx.messageBodyHtml(quiet, 3);
  assert.equal(quietHtml.includes('zq-trace-fold'), false, '没有输出的回合还在画灰色步骤行');
  assert.ok(quietHtml.includes('这一轮做了 2 步，但没有输出。'), '没有输出时没有那句说明：' + quietHtml);

  // 灰色折叠：只有模型有正文、或这一轮还在进行中才画；都没有就只留一句说明
  const withSteps = (extra) => Object.assign({ role: 'assistant', content: '', requestId: 'r-' + Math.random(),
    steps: { steps: [{ id: 'a', kind: 'run', title: '运行', status: 'ok', target: 'npm test' }] } }, extra);
  const noOut = ctx.messageBodyHtml(withSteps({ status: 'DONE' }), 0);
  assert.equal(noOut.includes('zq-trace-fold'), false, '没有正文、已经结束的回答还在画灰色步骤行');
  assert.ok(noOut.includes('这一轮做了 1 步，但没有输出。'), '没有输出时没有那句说明：' + noOut);
  assert.ok(ctx.messageBodyHtml(withSteps({ status: 'DONE', content: '改好了' }), 0).includes('zq-trace-fold'), '有正文的回答没画步骤折叠');
  assert.ok(ctx.messageBodyHtml(withSteps({ status: 'STREAMING' }), 0).includes('zq-trace-fold'), '进行中的回合看不到步骤了');
  assert.equal(ctx.messageBodyHtml({ role: 'user', content: '你好', steps: { steps: [{ id: 'a', kind: 'run' }] } }, 0).includes('zq-trace-fold'), false, '用户的话上面画了步骤');
  assert.equal(ctx.messageBodyHtml({ role: 'user', content: '' }, 0).includes('没有输出'), false, '用户的话不该带那句说明');
  console.log('ALL-GREEN');
})().catch((error) => { console.error(error); process.exitCode = 1; });
