// 问用户时的那块界面（第二百九十轮）：控制字符不许变成字面文本；「思考中」那行要停下来。
import './xterm-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { Ui } from '../src/ui.js';
import { Vt } from './vt.js';

function tty(cols = 70, { color = false } = {}) {
  const vt = new Vt(cols);
  const output = new Writable({ write(chunk, _e, cb) { vt.feed(chunk.toString()); cb(); } });
  output.columns = cols; output.rows = 24; output.isTTY = true;
  const input = new PassThrough(); input.isTTY = true;
  const ui = new Ui({ input, output, color, interactive: true, composer: true });
  ui.start();
  return { ui, vt, input };
}
const tick = () => new Promise((r) => setImmediate(r));
async function type(input, text) { input.write(text); await tick(); await tick(); await tick(); }

test('问用户的时候「思考中」那行停下来，答完再接着转（第二百九十轮）', async () => {
  const { ui, vt, input } = tty();
  ui.beginLive();
  ui.startThinking();
  await tick();
  assert.ok(vt.lines().some((l) => l.includes('思考中')), '状态行没画出来：\n' + vt.lines().join('\n'));
  const pending = ui.ask('要不要？', { fresh: true });
  await tick();
  assert.ok(!vt.lines().some((l) => l.includes('思考中')), '问用户时「思考中」还在转，像卡住了：\n' + vt.lines().join('\n'));
  await type(input, 'y\r');
  await pending;
  await tick();
  assert.ok(vt.lines().some((l) => l.includes('思考中')), '答完没有接着转：\n' + vt.lines().join('\n'));
  ui.close();
});

test('选项里的 [a] 是干净的文字：控制字符不会被转义成字面的 \\x1b（第二百九十轮）', async () => {
  const { ui, vt, input } = tty(70, { color: true });   // 真终端是有色的：ANSI 会被 termSafe 转义
  ui.beginLive();
  const pending = ui.choose('按这个计划开始做吗？', [
    { key: 'a', label: '开始，全自动（auto）' },
    { key: 'y', label: '开始，每步确认（ask）' },
    { key: 'n', label: '先不，接着改计划' },
  ], 'n');
  await tick();
  const all = vt.lines().join('\n');
  assert.ok(all.includes('[a]'), all);
  assert.ok(all.includes('开始，全自动'), all);
  assert.ok(!all.includes('\\x1b['), '控制字符被转义成字面文本了：\n' + all);
  await type(input, 'a\r');
  assert.equal(await pending, 'a');
  ui.close();
});
