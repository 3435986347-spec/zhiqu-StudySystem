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
