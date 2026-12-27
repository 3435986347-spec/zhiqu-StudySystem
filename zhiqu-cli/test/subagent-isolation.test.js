// 子 agent：共享内存接上工具、授权不回流、写同一个文件说清是谁改的（第二百零五轮，docs/harness-upgrade-plan.md M10）。
//
// 共享内存（SubAgents.sharedMemory，上一个 agent 2026-11-27 写的、没提交）原来是空的：提示词让子 agent「用 sharedMemory」，
// 可工具表里没有这个工具，模型调不到；/agents 那一行每显示一次就把全部冲突记录清空，还只认 agent:<id>: 开头的键，标记从来出不来。
// 现在 worker / explorer 多两个工具：share（写一条，可锁）、shared（读一条 / 列出全部），走同一份清单（下发的就是能执行的）。
//
// 授权：原来 worker 和主 agent 共用同一个 allow：worker 的「写入？」答了 a（本会话都允许），主 agent 之后写也不再问。
// 写冲突：两个 worker 写同一个文件，原来只靠提示劝。各自一份「读过什么」挡住了没读过就盖，可被别人改过时只说
// 「可能是用户在编辑器里改的」—— 模型以为是用户，不知道去 wait_agent / 找那个 worker。现在登记最后写它的是谁，说出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runTurn, toolset } from '../src/agent.js';
import { childLocal, DEFAULT_AGENT_LIMITS, SubAgents, taskPrompt } from '../src/subagents.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeUi, tmpdir, write } from './helpers.js';

/** 按「谁在问、第几次」回的假模型（同 subagents.test.js 的 routedApi，精简） */
function routedApi(script) {
  const rounds = new Map();
  const seen = [];
  return {
    seen,
    async stream(pathname, body, onEvent) {
      const first = (body.messages.find((m) => m.role === 'user') || {}).content || '';
      const m = /^你是主 agent 派出来的子 agent (\S+?)（/.exec(String(first));
      const who = m ? m[1] : 'lead';
      const round = (rounds.get(who) || 0) + 1;
      rounds.set(who, round);
      seen.push({ who, round, body: JSON.parse(JSON.stringify(body)) });
      const r = (await script(who, round, body)) || { text: '好' };
      onEvent('start', { droppedMessages: 0, elidedToolOutputs: 0, contextWindow: 64000 });
      if (r.text) onEvent('delta', { text: r.text });
      const calls = (r.calls || []).map((c, i) => ({ id: `${who}_${round}_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } }));
      const message = { role: 'assistant', content: r.text || '' };
      if (calls.length) message.tool_calls = calls;
      onEvent('done', { message, finishReason: calls.length ? 'tool_calls' : 'stop', maxTokens: 16000, usage: { promptTokens: 100, completionTokens: 10 } });
    },
    async post() { return { content: 'ok' }; },
    async get() { return {}; },
  };
}
function makeCtx({ mode = 'auto', script, root = tmpdir(), answers = [] } = {}) {
  const ctx = {
    ui: fakeUi(answers), api: routedApi(script), root, mode, maxRounds: 12, execReadOnly: false,
    local: new LocalTools({ root }), store: null, session: { id: 'test' }, messages: [],
    allow: { write: false, run: false, delete: false, tasks: false, mcp: new Set() }, usage: { prompt: 0, completion: 0, cached: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: '假模型', effectiveContextWindow: 64_000 },
  };
  ctx.agents = new SubAgents({ runTurn, limits: { ...DEFAULT_AGENT_LIMITS } });
  return ctx;
}
const names = (body) => (body.tools || []).map((t) => t.function.name);
const lastToolOf = (api, who) => {
  const bodies = api.seen.filter((s) => s.who === who).map((s) => s.body.messages.filter((m) => m.role === 'tool').map((m) => m.content));
  return bodies.at(-1) || [];
};

test('共享内存是真的工具：子 agent 的工具表里有 share / shared，主 agent 没有；提示里说的就是这两个名字', async () => {
  const ctx = makeCtx({ script: (who, round) => {
    if (who === 'lead' && round === 1) return { calls: [{ name: 'spawn_agent', args: { role: 'explorer', task: '看看' } }] };
    if (who === 'lead' && round === 2) return { calls: [{ name: 'wait_agent', args: {} }] };
    return { text: '好' };
  } });
  await runTurn(ctx, '派一个看看');
  const child = ctx.api.seen.find((s) => s.who === 'explorer-1').body;
  assert.ok(names(child).includes('share') && names(child).includes('shared'), names(child).join(','));
  assert.ok(!names(ctx.api.seen[0].body).includes('share'), '主 agent 不给（它有 wait_agent 拿结论）');
  const prompt = taskPrompt({ id: 'worker-1', role: 'worker', task: 't' });
  assert.match(prompt, /share/);
  assert.doesNotMatch(prompt, /sharedMemory\.set|sharedMemory\.get/, '不能让模型去调一个 JS 对象的方法');
});

test('share / shared 端到端：explorer-1 写下发现，explorer-2 读得到；锁住的别人写不了，说清是谁锁的；停下时它的锁放掉', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const ctx = makeCtx({ script: async (who, round) => {
    if (who === 'lead' && round === 1) return { calls: [{ name: 'spawn_agent', args: { role: 'explorer', task: 'A' } }] };
    if (who === 'lead' && round === 2) return { calls: [{ name: 'wait_agent', args: { ids: ['explorer-1'] } }] };
    if (who === 'lead' && round === 3) return { calls: [{ name: 'spawn_agent', args: { role: 'explorer', task: 'B' } }] };
    if (who === 'lead' && round === 4) return { calls: [{ name: 'wait_agent', args: { ids: ['explorer-2'] } }] };
    if (who === 'explorer-1' && round === 1) return { calls: [{ name: 'share', args: { key: 'errors:auth', value: 'config/auth.js:15 密钥为空', lock: true } }] };
    if (who === 'explorer-2' && round === 1) return { calls: [{ name: 'shared', args: { key: 'errors:auth' } }] };
    if (who === 'explorer-2' && round === 2) return { calls: [{ name: 'shared', args: {} }] };
    if (who === 'explorer-2' && round === 3) return { calls: [{ name: 'share', args: { key: 'errors:auth', value: '覆盖' } }] };
    return { text: '交结论' };
  } });
  await runTurn(ctx, '派两个');
  const second = ctx.api.seen.filter((s) => s.who === 'explorer-2').map((s) => s.body.messages.filter((m) => m.role === 'tool').map((m) => m.content).at(-1));
  assert.match(second[1], /config\/auth\.js:15 密钥为空/);
  assert.match(second[1], /explorer-1 写的/);
  assert.match(second[2], /errors:auth/, '不给 key 就列出全部');
  // explorer-1 已经停下：它的锁放掉了，explorer-2 写得进去
  assert.match(second[3], /已记下 errors:auth/);
  assert.equal(ctx.agents.sharedMemory.get('errors:auth', 'lead').value, '覆盖');
  // 还在跑的 agent 锁着：别人写被拒
  const mem = ctx.agents.sharedMemory;
  mem.set('k', 'v', 'worker-9', { lock: true });
  assert.match(mem.set('k', 'w', 'worker-8').conflict, /被 worker-9 锁住/);
  release();
  await gate;
});

test('/agents 那一行：看几次都标得出冲突（原来每看一次就清空全部记录，而且只认 agent:<id>: 开头的键）', () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'x' }) });
  agents.sharedMemory.set('files:a', '1', 'worker-1', { lock: true });
  agents.sharedMemory.set('files:a', '2', 'worker-2');
  const a = { id: 'worker-2', role: 'worker', task: 't', status: 'running', startedAt: 0, calls: 0, tokens: 0 };
  assert.match(agents.row(a), /⚠1/);
  assert.match(agents.row(a), /⚠1/, '看第二次还在');
  assert.doesNotMatch(agents.row({ ...a, id: 'worker-3' }), /⚠/, '没撞过的不标');
});

test('授权不回流：worker 那边答了「本会话都允许写」，主 agent 自己写还要问', async () => {
  const root = tmpdir();
  const ctx = makeCtx({ mode: 'ask', root, answers: ['a', 'n'], script: (who, round) => {
    if (who === 'lead' && round === 1) return { calls: [{ name: 'spawn_agent', args: { role: 'worker', task: '写 w.txt' } }] };
    if (who === 'lead' && round === 2) return { calls: [{ name: 'wait_agent', args: {} }] };
    if (who === 'lead' && round === 3) return { calls: [{ name: 'write_file', args: { path: 'lead.txt', content: '主 agent 写的\n' } }] };
    if (who === 'worker-1' && round === 1) return { calls: [{ name: 'write_file', args: { path: 'w.txt', content: 'worker 写的\n' } }] };
    return { text: '好' };
  } });
  await runTurn(ctx, '做');
  assert.ok(fs.existsSync(path.join(root, 'w.txt')), 'worker 被允许了');
  assert.equal(ctx.allow.write, false, '主 agent 的 allow 没被 worker 改');
  assert.ok(!fs.existsSync(path.join(root, 'lead.txt')), '主 agent 写要自己再问（第二个回答是 n）');
  assert.equal((ctx.ui.text().match(/写入|写 /g) || []).length >= 2, true, ctx.ui.text());
});

test('授权往下给：主 agent 已经「本会话都允许」，派出去的 worker 照样不用问；send_input 时按主 agent 现在的重新拷一份', () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'x' }) });
  const parent = { ui: fakeUi(), mode: 'ask', local: new LocalTools({ root: tmpdir() }), changedFiles: new Set(), allow: { write: true, run: false, delete: false, tasks: false, mcp: new Set(['m1']) } };
  const child = agents.childContext(parent, { id: 'worker-1', role: 'worker', changedFiles: new Set(), jobs: new Set() });
  assert.notEqual(child.allow, parent.allow, '是副本');
  assert.notEqual(child.allow.mcp, parent.allow.mcp, 'mcp 的 Set 也是副本');
  assert.equal(child.allow.write, true);
  assert.ok(child.allow.mcp.has('m1'));
  child.allow.run = true;
  child.allow.mcp.add('m2');
  assert.equal(parent.allow.run, false);
  assert.ok(!parent.allow.mcp.has('m2'));
});

test('写同一个文件：worker-2 读过之后 worker-1 改了，worker-2 再改被拒，说是 worker-1 改的（不是「可能是用户」）；重读后能改', () => {
  const root = tmpdir();
  write(root, 'a.js', 'const a = 1;\n');
  const shared = new LocalTools({ root });
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'x' }) });
  const parent = { ui: fakeUi(), mode: 'auto', local: shared, changedFiles: new Set(), allow: { write: false, run: false, mcp: new Set() } };
  const w1 = agents.childContext(parent, { id: 'worker-1', role: 'worker', changedFiles: new Set(), jobs: new Set() }).local;
  const w2 = agents.childContext(parent, { id: 'worker-2', role: 'worker', changedFiles: new Set(), jobs: new Set() }).local;
  w1.readFile({ path: 'a.js' });
  w2.readFile({ path: 'a.js' });
  const e1 = w1.prepareEdit({ path: 'a.js', old_string: 'const a = 1;', new_string: 'const a = 2;' });
  assert.ok(!e1.error, e1.error);
  assert.ok(!w1.commitWrite(e1).error);
  const e2 = w2.prepareEdit({ path: 'a.js', old_string: 'const a = 1;', new_string: 'const a = 3;' });
  assert.match(String(e2.error), /worker-1 刚改过它/);
  assert.doesNotMatch(String(e2.error), /可能是用户/);
  w2.readFile({ path: 'a.js' });
  const e3 = w2.prepareEdit({ path: 'a.js', old_string: 'const a = 2;', new_string: 'const a = 3;' });
  assert.ok(!e3.error, e3.error);
  // 主 agent 在 worker-2 写之前读的：被拒，说是 worker-2；写之后重读：照常能改
  shared.readFile({ path: 'a.js' });
  assert.ok(!w2.commitWrite(e3).error);
  assert.match(String(shared.prepareEdit({ path: 'a.js', old_string: 'const a = 3;', new_string: 'const a = 4;' }).error), /子 agent worker-2 改过了/);
  shared.readFile({ path: 'a.js' });
  const lead = shared.prepareEdit({ path: 'a.js', old_string: 'const a = 3;', new_string: 'const a = 4;' });
  assert.ok(!lead.error, lead.error);
  const root2 = tmpdir();
  write(root2, 'b.js', 'x\n');
  const s2 = new LocalTools({ root: root2 });
  s2.readFile({ path: 'b.js' });
  const kid = agents.childContext({ ...parent, local: s2 }, { id: 'worker-7', role: 'worker', changedFiles: new Set(), jobs: new Set() }).local;
  kid.readFile({ path: 'b.js' });
  kid.commitWrite(kid.prepareEdit({ path: 'b.js', old_string: 'x', new_string: 'y' }));
  assert.match(String(s2.prepareEdit({ path: 'b.js', old_string: 'x', new_string: 'z' }).error), /worker-7 刚改过它/);
});

test('真的被用户（磁盘上别的程序）改了：照旧说「可能是用户在编辑器里改的」', () => {
  const root = tmpdir();
  write(root, 'a.js', '1\n');
  const t = new LocalTools({ root });
  t.readFile({ path: 'a.js' });
  write(root, 'a.js', '2\n');
  assert.match(String(t.prepareEdit({ path: 'a.js', old_string: '2', new_string: '3' }).error), /可能是用户在编辑器里改的/);
});

test('send_input 交代下一件时：按主 agent 现在的授权重新拷一份，还是副本（不是主 agent 那一个）', async () => {
  let n = 0;
  const agents = new SubAgents({ runTurn: async () => { n += 1; return { finalText: '好', steps: [] }; } });
  const parent = { ui: fakeUi(), mode: 'auto', local: new LocalTools({ root: tmpdir() }), changedFiles: new Set(), allow: { write: false, run: false, mcp: new Set() } };
  const spawned = agents.call(parent, 'spawn_agent', { role: 'worker', task: '做' });
  assert.ok(!(await spawned).error);
  const agent = agents.get('worker-1');
  await agent.promise;
  parent.allow.write = true;
  assert.ok(!(await agents.call(parent, 'send_input', { id: 'worker-1', message: '接着' })).error);
  await agent.promise;
  assert.notEqual(agent.ctx.allow, parent.allow, '是副本');
  assert.equal(agent.ctx.allow.write, true, '跟着主 agent 现在的');
  agent.ctx.allow.run = true;
  assert.equal(parent.allow.run, false);
  assert.equal(n, 2);
});

test('apply_patch 写的也记下是谁：worker-1 用补丁改了，worker-2 再改说是 worker-1', () => {
  const root = tmpdir();
  write(root, 'a.js', 'one\ntwo\n');
  const shared = new LocalTools({ root });
  const w1 = childLocal(shared, 'worker-1');
  const w2 = childLocal(shared, 'worker-2');
  w1.readFile({ path: 'a.js' });
  w2.readFile({ path: 'a.js' });
  const p = w1.preparePatch({ patch: ['*** Begin Patch', '*** Update File: a.js', ' one', '-two', '+TWO', '*** End Patch'].join('\n') });
  assert.ok(!p.error, p.error);
  assert.ok(!w1.commitPatch(p).error);
  assert.match(String(w2.prepareEdit({ path: 'a.js', old_string: 'one', new_string: 'ONE' }).error), /worker-1 刚改过它/);
});

test('共享笔记：换一段会话（/new）就清空；锁着的照样读得到（锁是防改，不是防看）', async () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'x' }) });
  agents.sharedMemory.set('k', 'v', 'worker-1', { lock: true });
  const read = agents.shared('worker-2', 'shared', { key: 'k' });
  assert.match(read.content, /worker-1 写的，worker-1 锁着/);
  assert.match(read.content, /\nv$/);
  assert.match(agents.shared('worker-2', 'share', { key: 'k', value: 'w' }).error, /被 worker-1 锁住，没写进去/);
  await agents.reset();
  assert.match(agents.shared('worker-2', 'shared', {}).content, /现在是空的/);
});

test('两个 worker 改了同一个文件：wait_agent 的结论里说出来（coordinationAdvice 原来没有人调，主 agent 看不到）', async () => {
  const root = tmpdir();
  write(root, 'a.js', 'one\ntwo\n');
  const ctx = makeCtx({ root, script: (who, round) => {
    if (who === 'lead' && round === 1) return { calls: [{ name: 'spawn_agent', args: { role: 'worker', task: '改第一行' } }, { name: 'spawn_agent', args: { role: 'worker', task: '改第二行' } }] };
    if (who === 'lead' && round === 2) return { calls: [{ name: 'wait_agent', args: {} }] };
    if (round === 1 && who.startsWith('worker')) return { calls: [{ name: 'read_file', args: { path: 'a.js' } }] };
    if (who === 'worker-1' && round === 2) return { calls: [{ name: 'edit_file', args: { path: 'a.js', old_string: 'one', new_string: 'ONE' } }] };
    if (who === 'worker-2' && round === 2) return { calls: [{ name: 'read_file', args: { path: 'a.js' } }] };
    if (who === 'worker-2' && round === 3) return { calls: [{ name: 'edit_file', args: { path: 'a.js', old_string: 'two', new_string: 'TWO' } }] };
    return { text: '好' };
  } });
  await runTurn(ctx, '两个人改');
  const waited = ctx.messages.filter((m) => m.role === 'tool').map((m) => m.content).find((c) => /## worker-1/.test(c));
  assert.match(waited, /有 1 个文件被多个子 agent 同时改动：a\.js/);
  assert.match(waited, /read_file 一遍/);
});

test('子任务与主目标隔离，检查只取执行器，跨目标丢弃报告、共享记忆和旧权限', async () => {
  const ctx = makeCtx({ script: (who, round) => round === 1 ? { calls: [
    { name: 'write_file', args: { path: 'a.js', content: 'process.exit(2)' } },
    { name: 'run_command', args: { command: 'node', args: ['a.js'] } },
  ] } : { text: '我全部验证成功了' } });
  ctx.local.commands = ['node'];
  const log = [];
  ctx.store = { append: (_, event) => log.push(event) };
  ctx.local.pendingImage = { base64: 'parent' };
  ctx.local.previewSession = { close() {} };
  ctx.goal = { status: 'active', observed: { commands: [{ line: 'old' }], previews: [] } };
  ctx.goalChangedFiles = new Set(['secret']);
  ctx.mcpActive = new Set(['a']);
  const a = ctx.agents;
  a.beginTurn(ctx);
  a.spawn(ctx, { role: 'worker', task: '检查' });
  const report = await a.wait({});
  const child = a.get('worker-1').ctx;
  a.sharedMemory.set('k', 'secret', 'worker-1');
  const remaining = ctx.goal.observed.commands.length;
  ctx.goal = { status: 'active' };
  a.beginTurn(ctx);
  const old = await a.wait({ ids: ['worker-1'] });
  assert.deepEqual([child.goal, child.store, child.goalChangedFiles?.size || 0, child.local.previewSession == null,
    child.mcpActive !== ctx.mcpActive, child.local.pendingImage, /run_command.*退出码 2/.test(report.content),
    /主目标.*复核/.test(report.content), Boolean(old.error), a.sharedMemory.store.size, remaining,
    log.filter(e => e.type === 'subagent_check').map(e => [e.agentId, e.turn, e.tool, e.exitCode, e.ok])],
    [null, null, 0, true, true, null, true, true, true, 0, 0, [['worker-1', 1, 'run_command', 2, false]]]);
});

test('子任务的真实调用数包括无用量的模型回复，旧共享上下文不跟到新目标', async () => {
  const ctx = makeCtx({});
  ctx.api.stream = async (_path, _body, on) => on('done', { message: { role: 'assistant', content: '通过' }, finishReason: 'stop' });
  ctx.agents.beginTurn(ctx);
  ctx.agents.spawn(ctx, { role: 'explorer', task: '看' });
  await ctx.agents.wait({});
  const child = ctx.agents.get('explorer-1');
  ctx.goal = { status: 'active' };
  ctx.agents.beginTurn(ctx);
  child.ctx.sharedMemory.set('past', 'secret');
  assert.deepEqual([child.calls, ctx.agents.sharedMemory.store.size], [1, 0]);
});
