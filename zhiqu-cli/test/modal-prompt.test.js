// 面板（选择器 / 决策）关掉之后，输入框的提示词必须回到自己 —— 第二百八十八轮。
//
// 用户 2026-12-11：/mode 选 plan 回车之后，输入框一直显示「请选择」，打不了字。
// 原因：finishPick 把 this.picker 置空了，却没清 pickerPrompt —— 而 composerLabel() 读的就是它，
// promptAgain() 每次重画输入框都拿它当提示词：提示词停在「请选择」，框的几何也跟着它算。
import './xterm-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { Ui } from '../src/ui.js';
import { Vt } from './vt.js';

function tty(cols = 60, { composer = false } = {}) {
  const vt = new Vt(cols);
  const output = new Writable({ write(chunk, _e, cb) { vt.feed(chunk.toString()); cb(); } });
  output.columns = cols; output.rows = 24; output.isTTY = true;
  const input = new PassThrough(); input.isTTY = true;
  const ui = new Ui({ input, output, color: false, interactive: true, composer });
  ui.start();
  return { ui, vt, input };
}
const tick = () => new Promise((r) => setImmediate(r));
async function type(input, text) { input.write(text); await tick(); await tick(); await tick(); }

test('选择器关掉后：输入框的提示词回到「› 」，字打进去了', async () => {
  const { ui, vt, input } = tty(60, { composer: true });
  ui.askComposer();          // 空闲时的输入框 —— 用户敲 /mode 的地方
  await tick();
  const pending = ui.pick({ title: '档位', items: [{ label: 'plan', value: 'plan' }, { label: 'ask', value: 'ask' }] });
  await tick();
  assert.equal(ui.composerLabel(), '请选择 ›', '面板开着时输入框显示的是面板的提示词');
  await type(input, '\r');
  assert.equal(await pending, 'plan');
  assert.equal(ui.picker, null);
  assert.equal(ui.pickerPrompt, null, '选择器关了，提示词还留在那儿');
  assert.equal(ui.composerLabel(), '›', '输入框的提示词没恢复');
  assert.doesNotMatch(ui.rl.getPrompt(), /请选择/, 'readline 的提示词还停在「请选择」');
  await type(input, '你好');
  const all = vt.lines().join('\n');
  assert.ok(!all.includes('请选择'), '屏幕上还写着「请选择」：\n' + all);
  assert.ok(all.includes('你好'), '字没打进输入框：\n' + all);
  ui.close();
});

test('决策面板关掉后：输入框的提示词同样回到「› 」', async () => {
  const { ui, vt } = tty(60, { composer: true });
  ui.askComposer();
  await tick();
  const pending = ui.decide([{ id: 'q1', question: '用哪个？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }] }]);
  await tick();
  assert.equal(ui.composerLabel(), '请选择 ›', '面板开着时输入框显示的是面板的提示词');
  ui.finishDecision({ cancelled: true, answers: [] });
  await pending;
  assert.equal(ui.decision, null);
  assert.equal(ui.decisionPrompt, null, '决策面板关了，提示词还留在那儿');
  assert.equal(ui.composerLabel(), '›', '输入框的提示词没恢复');
  assert.ok(!vt.lines().join('\n').includes('请选择'), '屏幕上还写着「请选择」');
  ui.close();
});
