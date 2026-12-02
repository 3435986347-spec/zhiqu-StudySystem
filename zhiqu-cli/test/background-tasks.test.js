// 后台任务贴在输入框下面：名字和跑了几分钟，点名字展开命令和输出，再点收起。
import './xterm-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { taskBlockLines, taskHit, taskMinuteLabel } from '../src/render/tasks.js';
import { Ui } from '../src/ui.js';
import { Vt } from './vt.js';

function tty(cols = 60) {
  const vt = new Vt(cols);
  const output = new Writable({ write(chunk, _e, cb) { vt.feed(chunk.toString()); cb(); } });
  output.columns = cols;
  output.rows = 24;
  output.isTTY = true;
  const input = new PassThrough();
  input.isTTY = true;
  const ui = new Ui({ input, output, color: false, interactive: true, composer: true });
  ui.start();
  return { ui, vt, input };
}
const tick = () => new Promise((r) => setImmediate(r));

const dev = {
  id: 'job-1', command: 'npm run dev', millis: 125000, running: true,
  output: 'listening on 3000\n',
};

test('不到一分钟和整分钟', () => {
  assert.equal(taskMinuteLabel(0), '不到 1 分钟');
  assert.equal(taskMinuteLabel(59999), '不到 1 分钟');
  assert.equal(taskMinuteLabel(60000), '1 分钟');
  assert.equal(taskMinuteLabel(125000), '2 分钟');
});

test('折叠只有名字和分钟，展开才有命令和输出；点名字才切换', () => {
  const folded = taskBlockLines(dev, { open: false, cols: 60 });
  assert.deepEqual(folded, ['▸ npm run dev · 2 分钟']);
  const open = taskBlockLines(dev, { open: true, cols: 60 }).join('\n');
  assert.ok(open.startsWith('▾ npm run dev · 2 分钟'));
  assert.ok(open.includes('job-1'));
  assert.ok(open.includes('npm run dev'));
  assert.ok(open.includes('listening on 3000'));
  assert.equal(taskHit([{ id: 'job-1', start: 0, head: 1 }], 0), 'job-1');
  assert.equal(taskHit([{ id: 'job-1', start: 0, head: 1 }], 1), null);
});

test('输入框下面画出后台任务，点名字展开再点收起', async () => {
  const { ui, vt } = tty();
  ui.watchTasks(() => [dev]);
  ui.beginLive();
  ui.pokeTasks();
  await tick();
  const folded = vt.lines();
  assert.ok(folded.some((line) => line.includes('▸ npm run dev · 2 分钟')), folded.join('\n'));
  assert.equal(folded.some((line) => line.includes('listening on 3000')), false, folded.join('\n'));
  const box = folded.findIndex((line) => line.includes('╰'));
  const task = folded.findIndex((line) => line.includes('▸ npm run dev'));
  assert.ok(box >= 0 && task > box, folded.join('\n'));
  ui.queryCursor = async () => ({ row: 10, col: 4 });
  ui.onClick(1, 12);
  await tick();
  assert.equal(ui.openTasks.has('job-1'), true);
  assert.ok(vt.lines().join('\n').includes('listening on 3000'), vt.lines().join('\n'));
  ui.onClick(1, 12);
  await tick();
  assert.equal(ui.openTasks.has('job-1'), false);
  assert.equal(vt.lines().join('\n').includes('listening on 3000'), false, vt.lines().join('\n'));
  ui.close();
});
