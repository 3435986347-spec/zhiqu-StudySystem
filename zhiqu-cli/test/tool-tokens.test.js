// token 估算算上工具表（第二百零一轮，docs/harness-upgrade-plan.md M7）。
// 有实际值（上一次请求供应商报的输入）时，工具表已经在里面；压缩、清理之后实际值作废，只剩纯估算 —— 原来漏掉工具表。
// MCP 工具多的时候工具表能占到窗口的一成，压缩后的第一次请求就低估，压得太晚，撞上供应商的上限。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimatedPrompt, runTurn, systemText, toolset, usedTokens } from '../src/agent.js';
import { estimateMessages, estimateTokens } from '../src/compact.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { answerTaskSwitch, fakeApi, fakeUi, tmpdir } from './helpers.js';

// 40 个 MCP 工具，每个带一段长描述和几个参数
const MCP = Array.from({ length: 40 }, (_, i) => ({
  type: 'function',
  function: {
    name: `mcp__srv__tool_${i}`,
    description: `第 ${i} 个工具：${'查询内部系统里的工单、日志和配置，返回结构化结果。'.repeat(6)}`,
    parameters: { type: 'object', properties: { query: { type: 'string', description: '要查什么' }, limit: { type: 'integer' } }, required: ['query'] },
  },
}));

function makeCtx({ replies = [{ text: '好' }], window = 64_000 } = {}) {
  const root = tmpdir();
  const store = new SessionStore(root);
  return {
    ui: fakeUi([]), api: fakeApi(replies), root, mode: 'auto', maxRounds: 10,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: MCP,
    model: { id: 1, label: '假模型', effectiveContextWindow: window },
  };
}
const toolTokens = (ctx) => estimateTokens(JSON.stringify(toolset(ctx).map((t) => t.schema)));

test('纯估算：系统提示 + 工具表 + 历史；工具表这一块不小（40 个 MCP 工具上千 token）', () => {
  const ctx = makeCtx();
  ctx.messages.push({ role: 'user', content: '你好' }, { role: 'assistant', content: '在' });
  const tools = toolTokens(ctx);
  assert.ok(tools > 3_000, String(tools));
  assert.equal(usedTokens(ctx), estimateTokens(systemText(ctx)) + tools + estimateMessages(ctx.messages));
});

test('有实际值时不重复算工具表（供应商报的输入里已经有它）', () => {
  const ctx = makeCtx();
  ctx.messages.push({ role: 'user', content: '你好' });
  ctx.actual = { ref: ctx.messages, len: 1, prompt: 9_000 };
  ctx.messages.push({ role: 'assistant', content: '在' });
  assert.equal(usedTokens(ctx), 9_000 + estimateMessages(ctx.messages.slice(1)));
});

test('工具表一换（档位变了、MCP 工具变了），估算跟着变；同一份工具表算一次就记住', () => {
  const ctx = makeCtx();
  const auto = usedTokens(ctx);
  ctx.mode = 'plan';
  const plan = usedTokens(ctx);
  assert.ok(plan < auto, `plan 档工具少：${plan} vs ${auto}`);
  ctx.mode = 'auto';
  ctx.remoteTools = [];
  assert.ok(usedTokens(ctx) < auto - 3_000);
});

test('端到端：历史本身没到八成，加上工具表就过了 —— 这一轮先压缩再问', async () => {
  const window = 20_000;
  const ctx = makeCtx({ window, replies: [{ text: '## 目标\n摘要' }, { text: '## 目标\n摘要二' }, { text: '好了' }] });
  for (let i = 0; i < 12; i++) ctx.messages.push({ role: 'user', content: `第 ${i} 件事` }, { role: 'assistant', content: '说'.repeat(1000) });
  const without = estimateTokens(systemText(ctx)) + estimateMessages(ctx.messages);
  assert.ok(without < window * 0.8, `样本要让「不算工具表」时不到八成：${without}`);
  assert.ok(without + toolTokens(ctx) > window * 0.8, '算上工具表要过八成');
  answerTaskSwitch(ctx.api);
  await runTurn(ctx, '接着做');
  // 不能拿「有一次请求不带工具」当压缩过：上下文不小时会先问一次「是不是换了一件事」，那一问也不带工具
  assert.ok(ctx.messages.some((m) => String(m.content || '').startsWith('【之前对话的摘要')), '要先压缩：历史里要有摘要');
});

test('信不信供应商报的数：比的是含工具表的估算 —— 工具表很大、报的只有估算的四成，不信（原来不算工具表，比例被算成一倍多、信了）', async () => {
  const probe = makeCtx();
  probe.messages.push({ role: 'user', content: '你好' });
  const full = estimatedPrompt({ ...probe, messages: [...probe.messages, { role: 'user', content: '看' }] });
  const ctx = makeCtx({ replies: [{ text: '好', usage: { promptTokens: Math.round(full * 0.4), completionTokens: 1 } }] });
  ctx.messages.push({ role: 'user', content: '你好' });
  await runTurn(ctx, '看');
  assert.equal(ctx.actual, null, `估 ${full}、报 ${Math.round(full * 0.4)}：不该信`);
  const ok = makeCtx({ replies: [{ text: '好', usage: { promptTokens: full, completionTokens: 1 } }] });
  ok.messages.push({ role: 'user', content: '你好' });
  await runTurn(ok, '看');
  assert.ok(ok.actual && ok.actual.prompt === full, '和估算差不多：信');
});

test('压缩之后还超：光看历史不到八成、算上工具表超了 —— 把最大的那条拿掉（原来这一步不算工具表，也没有判据管着这个循环）', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const window = 20_000;
  const ctx = makeCtx({ window, replies: [
    { calls: [{ name: 'read_file', args: { path: 'a.txt' } }] },
    { calls: [{ name: 'read_file', args: { path: 'b.txt' } }] },
    { text: '## 目标\n摘要' }, { text: '## 目标\n摘要二' },
    { text: '好了' },
  ] });
  fs.writeFileSync(path.join(ctx.root, 'a.txt'), '长'.repeat(6_500));
  fs.writeFileSync(path.join(ctx.root, 'b.txt'), '短'.repeat(6_500));
  for (let i = 0; i < 4; i++) ctx.messages.push({ role: 'user', content: `第 ${i} 件事` }, { role: 'assistant', content: '说'.repeat(1000) });
  answerTaskSwitch(ctx.api);
  await runTurn(ctx, '把 a.txt 和 b.txt 都读一下');
  const kinds = fs.readFileSync(ctx.store.file(ctx.session.id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((e) => e.type === 'guard').map((e) => e.kind);
  assert.ok(ctx.messages.some((m) => String(m.content || '').startsWith('【之前对话的摘要')), '这个样本要真的压缩过');
  const reads = ctx.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  assert.ok(estimateMessages(ctx.messages) < window * 0.8, '拿掉之后光看历史当然不到八成');
  assert.ok(kinds.includes('compact_shed'), `要拿掉最大的那条：${kinds.join(',')}`);
  assert.ok(reads.some((c) => c.startsWith('（这一条太大')), reads.map((c) => c.slice(0, 20)).join(' | '));
});
