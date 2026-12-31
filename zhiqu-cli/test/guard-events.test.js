// 守卫事件（第一百九十五轮，docs/harness-upgrade-plan.md E0）：harness 拦下或提醒模型的那些时刻，
// 往会话记录里追加一条 { type: 'guard', kind }。评测按这些数算「畸形参数率、编辑失败率、重复调用」，
// 不再拿正则去匹配写给模型的中文提醒（文案一改就数不到）。只进会话记录，不进发给模型的消息。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runTurn } from '../src/agent.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

function makeCtx(replies, root = tmpdir()) {
  const store = new SessionStore(root);
  const api = fakeApi(replies);
  return {
    ui: fakeUi([]), api, root, mode: 'auto', maxRounds: 40,
    local: new LocalTools({ root, commands: ['node'] }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: '假模型', effectiveContextWindow: 64_000 },
  };
}
const events = (ctx) => fs.readFileSync(ctx.store.file(ctx.session.id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const kinds = (ctx) => events(ctx).filter((e) => e.type === 'guard').map((e) => e.kind);

test('坏 JSON、没有的工具、对不上原文的 edit、对不上的补丁、截断的调用：各记一条，带工具名', async () => {
  const root = tmpdir();
  write(root, 'a.js', 'const a = 1;\n');
  const ctx = makeCtx([
    { calls: [{ name: 'read_file', rawArgs: '{"path": "a.js"' }] },
    { calls: [{ name: 'str_replace_editor', args: { path: 'a.js' } }] },
    { calls: [{ name: 'read_file', args: { path: 'a.js' } }] },
    { calls: [{ name: 'edit_file', args: { path: 'a.js', old_string: 'const b = 2;', new_string: 'const b = 3;' } }] },
    { calls: [{ name: 'apply_patch', args: { patch: '*** Begin Patch\n*** Update File: a.js\n@@\n-const z = 9;\n+const z = 8;\n*** End Patch' } }] },
    { calls: [{ name: 'write_file', rawArgs: '{"path": "big.js", "content": "aaaa' }], finishReason: 'length' },
    { text: '好了' },
  ], root);
  await runTurn(ctx, '改一下 a.js');
  const g = events(ctx).filter((e) => e.type === 'guard');
  assert.deepEqual(g.map((e) => e.kind), ['bad_json', 'unknown_tool', 'edit_failed', 'patch_failed', 'truncated']);
  assert.deepEqual(g.map((e) => e.tool), ['read_file', 'str_replace_editor', 'edit_file', 'apply_patch', 'write_file']);
  // 只进记录：发给模型的消息里没有 guard 这种东西，最后一次请求的历史也没有多出不认识的 role
  const last = ctx.api.requests.at(-1);
  assert.equal(JSON.stringify(last.messages).includes('"guard"'), false);
  assert.ok(last.messages.every((m) => ['system', 'user', 'assistant', 'tool'].includes(m.role)));
});

test('一模一样的调用：第 3 次提醒、第 5 次拒绝、第 7 次停下，各记一次 kind；同一个失败第 3 次记 spin', async () => {
  const root = tmpdir();
  write(root, 'ok.js', 'console.log("ok")\n');
  const same = { calls: [{ name: 'run_command', args: { command: 'node', args: ['ok.js'] } }] };
  const ctx = makeCtx([...Array(10).fill(same), { text: '不该到这里' }], root);
  const r = await runTurn(ctx, '跑一下');
  assert.equal(r.stalled, true);
  const k = kinds(ctx);
  assert.equal(k.filter((x) => x === 'repeat_warn').length, 2);    // 第 3、4 次
  assert.equal(k.filter((x) => x === 'repeat_refuse').length, 3);  // 第 5、6、7 次
  assert.equal(k.filter((x) => x === 'repeat_stop').length, 1);

  const root2 = tmpdir();
  write(root2, 'a.js', 'x\n');
  const miss = { calls: [{ name: 'edit_file', args: { path: 'a.js', old_string: 'nope', new_string: 'y' } }] };
  const ctx2 = makeCtx([{ calls: [{ name: 'read_file', args: { path: 'a.js' } }] }, miss, miss, miss, { text: '算了' }], root2);
  await runTurn(ctx2, '改');
  const k2 = kinds(ctx2);
  assert.equal(k2.filter((x) => x === 'edit_failed').length, 3);
  assert.equal(k2.filter((x) => x === 'spin').length, 1);
});

test('有 guard 事件的会话照样能接着做（加载只认自己知道的类型）', async () => {
  const root = tmpdir();
  const ctx = makeCtx([{ calls: [{ name: 'read_file', rawArgs: '{' }] }, { text: '好' }], root);
  await runTurn(ctx, '看看');
  assert.ok(kinds(ctx).includes('bad_json'));
  const loaded = new SessionStore(root).load(ctx.session.id);
  assert.deepEqual(loaded.messages.map((m) => m.role), ctx.messages.map((m) => m.role));
});

import { ApiError } from '../src/api.js';

test('同批相同本机读取共享一次，写入隔开快照。调度记录不含路径或正文', async () => {
  const path = 'private-key.txt';
  const read = { name: 'read_file', args: { path } };
  const ctx = makeCtx([{ calls: [read, read, { name: 'write_file', args: { path, content: 'after-secret' } }, read] }, { text: '好' }]);
  write(ctx.root, path, 'before-secret');
  const original = ctx.local.readFile.bind(ctx.local);
  let reads = 0;
  ctx.local.readFile = async (...args) => { reads++; await new Promise(r => setTimeout(r, 8)); return original(...args); };
  await runTurn(ctx, '读取');
  const b = events(ctx).find(e => e.type === 'tool_batch') || {};
  const tools = ctx.messages.filter(m => m.role === 'tool');
  assert.deepEqual([reads, b.calls, b.reads, b.duplicateReads, b.reusedReads, b.conflicts, b.peak,
    b.waitMs >= 8, b.elapsedMs >= 12, /secret|private-key/.test(JSON.stringify(b)),
    tools.map(m => m.content.match(/(?:before|after)-secret/)?.[0])],
  [2, 4, 3, 1, 1, 2, 2, true, true, false, ['before-secret', 'before-secret', undefined, 'after-secret']]);
});

test('模型失败含最后一次，不存请求和异常正文。重试在开始出字后停止', async () => {
  const ctx = makeCtx([]);
  let tries = 0;
  ctx.api.stream = async () => { throw new ApiError('sk-secret', { status: 503, retryAfter: 0, retryable: true, beforeOutput: ++tries === 1 }); };
  try { await runTurn(ctx, 'secret-request'); } catch { /* 预期失败 */ }
  const failures = events(ctx).filter(e => e.type === 'model_failure');
  assert.deepEqual([tries, /secret/.test(JSON.stringify(failures)), failures.map(e =>
    [e.attempt, e.phase, e.route, e.status, e.retryDelayMs, e.beforeOutput, e.elapsedMs >= 0, e.prompt, e.cached])],
  [2, false, [[1, 'execute', 'gateway', 503, 0, true, true, null, null], [2, 'execute', 'gateway', 503, null, false, true, null, null]]]);
});

const single = (name, args) => ({ calls: [{ name, args }] });
test('写入失败三次，实写成功才记恢复，诊断不保存路径', async () => {
  const path = 'secret.txt';
  const miss = single('edit_file', { path, old_string: 'missing', new_string: 'done' });
  const ctx = makeCtx([single('read_file', { path }), miss, miss, miss,
    single('edit_file', { path, old_string: 'here', new_string: 'done' }), { text: '好' }]);
  write(ctx.root, path, 'here');
  await runTurn(ctx, '编辑');
  const spins = events(ctx).filter(e => e.type === 'guard' && e.kind.startsWith('spin'));
  assert.deepEqual([/secret/.test(JSON.stringify(spins)), spins.map(e => [e.kind, e.reason])],
    [false, [['spin', 'write'], ['spin_recovered', 'write']]]);
});

for (const same of [true, false]) test('截图夹着真实编辑才记对照，仍要写根因，提交后才记恢复 ' + same, async () => {
  const path = 'page.html';
  const edit = n => single('edit_file', { path, old_string: 'v' + n, new_string: 'v' + (n + 1) });
  const preview = single('preview_page', { path: same ? path : 'other.html' });
  const ctx = makeCtx([single('read_file', { path }), edit(0), preview, edit(1), preview, edit(2), edit(3),
    single('note', { kind: 'decision', text: '原因是最外层容器没有尺寸，导致画面被遮挡' }), edit(3), { text: '好' }]);
  write(ctx.root, path, 'v0');
  ctx.local.chrome = 'fake';
  let frame = 0;
  ctx.local.previewPage = async () => {
    ctx.local.pendingImage = { mediaType: 'image/png', base64: Buffer.from('frame' + (++frame)).toString('base64') };
    return { content: '图', summary: '图', errorCount: 0 };
  };
  await runTurn(ctx, '编辑');
  const guards = events(ctx).filter(e => e.type === 'guard' && e.kind.startsWith('churn'));
  assert.deepEqual([guards.map(e => e.kind), guards[0]?.reason, guards[0]?.comparison],
    [['churn_warn', 'churn_block', 'churn_recovered'], 'same_region', same]);
});

test('用量缺失时，调用总数包含失败和重试，取消中的读不会启动后面的写', async () => {
  const ctx = makeCtx([]);
  let attempt = 0;
  ctx.api.stream = async (_path, _body, on) => {
    if (++attempt === 1) throw new ApiError('断开', { retryable: true, retryAfter: 0 });
    on('done', { message: { role: 'assistant', content: '好' }, finishReason: 'stop' });
  };
  const result = await runTurn(ctx, '问');
  const rows = events(ctx).filter(e => ['usage', 'model_failure'].includes(e.type));
  const read = { name: 'read_file', args: { path: 'secret.txt' } };
  const cancelled = makeCtx([{ calls: [read, read, { name: 'write_file', args: { path: 'no.txt', content: 'x' } }] }]);
  const ctrl = new AbortController();
  cancelled.local.readFile = () => { ctrl.abort(); return { content: 'ok', summary: '读' }; };
  await runTurn(cancelled, '读取', { signal: ctrl.signal });
  const batch = events(cancelled).find(e => e.type === 'tool_batch');
  assert.deepEqual([result.usage.calls, rows.map(e => [e.attempt, e.prompt]), rows[0].status,
    fs.existsSync(cancelled.root + '/no.txt'), batch?.calls, batch?.cancelled],
  [2, [[1, null], [2, null]], null, false, 1, true]);
});

test('同一批独立的单行调色只计一次改动，重复改同一行仍拦截', async () => {
  const path = 'scene.js';
  const edit = (old_string,new_string) => ({name:'edit_file',args:{path,old_string,new_string}});
  const colors = ['sun','fog','sky','rim','soil','wheel'];
  const ctx = makeCtx([single('read_file',{path}),
    {calls:colors.map(k=>edit(k+'=0',k+'=1'))},
    {calls:[edit('sun=1','sun=2'),edit('sun=2','sun=3'),edit('sun=3','sun=4')]},{text:'完成'}]);
  write(ctx.root,path,colors.map(k=>k+'=0').join('\n'));
  await runTurn(ctx,'调色');
  assert.equal(fs.readFileSync(ctx.root+'/'+path,'utf8').trim(),colors.map(k=>k==='sun'?'sun=3':k+'=1').join('\n'));
  assert.equal(kinds(ctx).filter(k=>k==='churn_block').length,1);
});

test('同批等行数的多段独立精修不误锁，回改重叠段仍然计数',async()=>{
  const path='scene.js';
  const lines=['sun','cloud','fog','rain'];
  const edit=(k,a,b)=>({name:'edit_file',args:{path,old_string:k+'='+a+'\n'+k+'2='+a,new_string:k+'='+b+'\n'+k+'2='+b}});
  const ctx=makeCtx([single('read_file',{path}),{calls:lines.map(k=>edit(k,0,1))},
    {calls:[edit('sun',1,2),edit('sun',2,3),edit('sun',3,4)]},{text:'完成'}]);
  write(ctx.root,path,lines.map(k=>k+'=0\n'+k+'2=0').join('\n'));
  await runTurn(ctx,'调整着色器参数');
  const result=fs.readFileSync(ctx.root+'/'+path,'utf8');
  assert.match(result,/rain2=1/);
  assert.match(result,/sun2=3/);
  assert.equal(kinds(ctx).filter(k=>k==='churn_block').length,1);
});

test('同批增删行后按新行号识别独立修改和回改',async()=>{
  const path='timeline.js';
  const edit=(old_string,new_string)=>({name:'edit_file',args:{path,old_string,new_string}});
  const ctx=makeCtx([single('read_file',{path}),{calls:[
    edit('rain=0','rain=1'),edit('a=0','a=1\nb=1'),edit('c=0\nd=0','c=1'),
    edit('sky=0','sky=1'),edit('fog=0','fog=1\nlamp=1'),
    edit('rain=1','rain=2'),edit('rain=2','rain=3'),edit('rain=3','rain=4')
  ]},{text:'完成'}]);
  write(ctx.root,path,'a=0\nc=0\nd=0\nsky=0\nfog=0\nrain=0');
  await runTurn(ctx,'调整时间轴');
  assert.deepEqual([fs.readFileSync(ctx.root+'/'+path,'utf8').trim(),kinds(ctx).filter(k=>k==='churn_block').length],
    ['a=1\nb=1\nc=1\nsky=1\nfog=1\nlamp=1\nrain=3',1]);
});
