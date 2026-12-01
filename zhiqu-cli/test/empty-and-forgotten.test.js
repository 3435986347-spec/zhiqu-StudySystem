// 第二百轮（docs/harness-upgrade-plan.md M5 + M6）。
// M5：模型回了一条既没正文也没调工具的回复（DeepSeek 开着思考时只有思考、没有正文并不少见），原来直接当结论结束，exec 报「模型没有给出结论」。
//     现在先推回一次；这条空回复不进历史（Anthropic 不收内容为空的 assistant 消息）。再空一次照旧结束。
// M6：读全过的文件，内容被压缩清掉 / 摘要掉之后，known.full 原来还是 true：模型可以凭记忆整份重写一个早就看不到的文件。
//     现在每一轮压缩处理完，对着历史看一遍：整份内容（read_file 的全文、没清掉参数的 write_file）已经看不到的，降成「没读全」；hash 留着，edit_file 照常能用。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runTurn } from '../src/agent.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

function makeCtx(replies, root = tmpdir()) {
  const store = new SessionStore(root);
  return {
    ui: fakeUi([]), api: fakeApi(replies), root, mode: 'auto', maxRounds: 40,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: '假模型', effectiveContextWindow: 64_000 },
  };
}
const kinds = (ctx) => fs.readFileSync(ctx.store.file(ctx.session.id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .filter((e) => e.type === 'guard').map((e) => e.kind);

test('M5：空回复先推回一次，第二次说的才是结论；空的那条不进历史；记一条 guard', async () => {
  const ctx = makeCtx([{ text: '' }, { text: '好了' }]);
  const r = await runTurn(ctx, '看看');
  assert.equal(r.finalText, '好了');
  assert.equal(ctx.api.requests.length, 2);
  const second = ctx.api.requests[1].messages;
  assert.ok(!second.some((m) => m.role === 'assistant' && !String(m.content || '').trim() && !m.tool_calls), '空的 assistant 消息不能发出去');
  assert.match(String(second.at(-1).content), /没有正文/);
  assert.deepEqual(kinds(ctx), ['empty_reply']);
});

test('M5：只推一次 —— 再空就照旧结束（exec 由它报「没有给出结论」），不无限推', async () => {
  const ctx = makeCtx([{ text: '' }, { text: '   ' }, { text: '不该到这' }]);
  const r = await runTurn(ctx, '看看');
  assert.equal(r.finalText.trim(), '');
  assert.equal(ctx.api.requests.length, 2);
});

test('M5：只是调了工具、正文空着的那一条不算空回复', async () => {
  const root = tmpdir();
  write(root, 'a.js', '1\n');
  const ctx = makeCtx([{ calls: [{ name: 'read_file', args: { path: 'a.js' } }] }, { text: '看完了' }], root);
  const r = await runTurn(ctx, '看看');
  assert.equal(r.finalText, '看完了');
  assert.equal(ctx.api.requests.length, 2);
  assert.deepEqual(kinds(ctx), []);
});

const big = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';

test('M6：读全的内容被清掉了 —— 整份重写被拒（要先重读）；edit_file 照常能用', async () => {
  const root = tmpdir();
  write(root, 'a.js', big(30));
  // 上一轮：读全了 a.js；之后它的结果被清理成占位（和 clearStale 写的一样）
  const ctx = makeCtx([
    { calls: [{ name: 'write_file', args: { path: 'a.js', content: 'export const x = 1;\n' } }] },
    { calls: [{ name: 'edit_file', args: { path: 'a.js', old_string: 'export const v0 = 0;', new_string: 'export const v0 = 100;' } }] },
    { text: '好了' },
  ], root);
  ctx.local.readFile({ path: 'a.js' });
  assert.equal(ctx.local.known.get('a.js').full, true);
  ctx.messages.push(
    { role: 'user', content: '读一下 a.js' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
    { role: 'tool', tool_call_id: 'r1', content: '（旧的工具输出已清理：read_file a.js，约 300 token；要看就重新 read_file）' },
    { role: 'assistant', content: '读完了' },
  );
  await runTurn(ctx, '整份重写 a.js');
  const results = ctx.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  assert.match(results.at(-2), /只读了一部分[^]*先把全文读完/, `整份重写应当被拒：${results.at(-2)}`);
  const now = fs.readFileSync(path.join(root, 'a.js'), 'utf8');
  assert.ok(now.includes('export const v0 = 100;'), 'edit_file 照常能用');
  assert.ok(!now.startsWith('export const x = 1;'), '整份重写不该落盘');
});

test('M6：读全的内容还在历史里 —— 整份重写照常（不误伤）', async () => {
  const root = tmpdir();
  write(root, 'a.js', big(30));
  const ctx = makeCtx([
    { calls: [{ name: 'read_file', args: { path: 'a.js' } }] },
    { calls: [{ name: 'write_file', args: { path: 'a.js', content: 'export const x = 1;\n' } }] },
    { text: '好了' },
  ], root);
  await runTurn(ctx, '读完整份重写 a.js');
  assert.equal(fs.readFileSync(path.join(root, 'a.js'), 'utf8'), 'export const x = 1;\n');
});

test('M6：自己整份写过的文件，写的参数还在 —— 再整份重写照常；参数被清掉了 —— 被拒', async () => {
  const root = tmpdir();
  const keep = makeCtx([
    { calls: [{ name: 'write_file', args: { path: 'b.js', content: big(5) } }] },
    { calls: [{ name: 'write_file', args: { path: 'b.js', content: 'export const y = 2;\n' } }] },
    { text: '好了' },
  ], root);
  await runTurn(keep, '写 b.js 再重写');
  assert.equal(fs.readFileSync(path.join(root, 'b.js'), 'utf8'), 'export const y = 2;\n');

  const ctx = makeCtx([{ calls: [{ name: 'write_file', args: { path: 'b.js', content: 'export const z = 3;\n' } }] }, { text: '好了' }], root);
  ctx.local.readFile({ path: 'b.js' });
  ctx.messages.push(
    { role: 'user', content: '写 b.js' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'w1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'b.js', _cleared: '（旧的 write_file 参数已清理）' }) } }] },
    { role: 'tool', tool_call_id: 'w1', content: '已写入 b.js' },
    { role: 'assistant', content: '写好了' },
  );
  await runTurn(ctx, '再整份重写 b.js');
  assert.equal(fs.readFileSync(path.join(root, 'b.js'), 'utf8'), 'export const y = 2;\n');
});

test('M6：这一句中途真的清理过（clearStale 把读全的结果换成占位）—— 之后的整份重写被拒', async () => {
  const root = tmpdir();
  write(root, 'a.js', big(80));   // 超过清理门槛（800 字）才会被清
  // 每份约 1000 token：攒过软上限时 clearStale 从最早的清起（太大的会先被 shedLargest 拿掉，就清不到 a.js）
  for (let i = 0; i < 20; i++) write(root, `f${i}.txt`, `${'资料'.repeat(500)}\n`);
  const replies = [
    { calls: [{ name: 'read_file', args: { path: 'a.js' } }] },
    ...Array.from({ length: 20 }, (_, i) => ({ calls: [{ name: 'read_file', args: { path: `f${i}.txt` } }] })),
    { calls: [{ name: 'write_file', args: { path: 'a.js', content: 'export const x = 1;\n' } }] },
    { text: '好了' },
  ];
  const ctx = makeCtx(replies, root);
  ctx.model.effectiveContextWindow = 24_000;
  await runTurn(ctx, '读 a.js 和一堆资料，然后整份重写 a.js');
  const readA = ctx.messages.find((m) => m.role === 'tool' && /^【a\.js，共/.test(String(m.content)));
  assert.equal(readA, undefined, '这个样本要真的清掉 a.js 的读取结果');
  assert.ok(fs.readFileSync(path.join(root, 'a.js'), 'utf8').startsWith('export const v0 = 0;'), '整份重写不该落盘');
});

test('M6：上一句整份写过、参数还在 —— 下一句（第一轮对账）照常整份重写；绝对路径、./ 前缀、中文名都认（暴力测试打出来的）', async () => {
  for (const make of [(root) => path.join(root, 'sub', 'c.js'), () => './sub/c.js', () => 'sub/文件.js']) {
    const root = tmpdir();
    const target = make(root);
    const ctx = makeCtx([{ calls: [{ name: 'write_file', args: { path: target, content: 'a\n' } }] }, { text: '好' }], root);
    await runTurn(ctx, '写');
    ctx.api = fakeApi([{ calls: [{ name: 'write_file', args: { path: target, content: 'c\n' } }] }, { text: '好' }]);
    await runTurn(ctx, '再写');
    assert.equal(fs.readFileSync(path.isAbsolute(target) ? target : path.join(root, target), 'utf8'), 'c\n', target);
  }
});
