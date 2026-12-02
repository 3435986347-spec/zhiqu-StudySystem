// 命令行表面：启动牌子、会变宽的输入框、长命令点开展开、跑着的时候 /mode 马上换、目标的下一轮补充。
import './xterm-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { slash } from '../src/cli.js';
import { isImmediateMode } from '../src/commands.js';
import { runGoal } from '../src/agent.js';
import { bannerLines, PIXEL_MARK } from '../src/render/banner.js';
import { composerFrame } from '../src/render/composer.js';
import { foldCommand, hitLogIndex } from '../src/render/command-fold.js';
import { displayWidth } from '../src/render/term.js';
import { Inbox } from '../src/steer.js';
import { newGoal } from '../src/goal.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { Ui } from '../src/ui.js';
import { fakeApi, fakeUi, tmpdir } from './helpers.js';
import { Vt } from './vt.js';

function tty(cols = 60, { composer = false, color = false } = {}) {
  const vt = new Vt(cols);
  const output = new Writable({ write(chunk, _e, cb) { vt.feed(chunk.toString()); cb(); } });
  output.columns = cols;
  output.rows = 24;
  output.isTTY = true;
  const input = new PassThrough();
  input.isTTY = true;
  const ui = new Ui({ input, output, color, interactive: true, composer });
  ui.start();
  return { ui, vt, input };
}
const tick = () => new Promise((r) => setImmediate(r));
async function type(input, text) { input.write(text); await tick(); await tick(); await tick(); }

test('牌子把图标、版本、目录和档位放在同一个框里', () => {
  const lines = bannerLines({
    cols: 80, version: '0.3.0', endpoint: 'https://zhiqustudy.com',
    folder: 'demo', folderPath: '/tmp/demo', meta: '档位：ask · 模型：m · /help',
  });
  assert.equal(lines[0].startsWith('╭'), true);
  assert.equal(lines.at(-1).startsWith('╰'), true);
  const text = lines.join('\n');
  assert.ok(text.includes(PIXEL_MARK[2].trim()), '像素图标要在框里');
  assert.ok(text.includes('zhiqu 0.3.0'));
  assert.ok(text.includes('📁 demo/'));
  assert.ok(text.includes('/tmp/demo'));
  assert.ok(text.includes('档位：ask'));
  assert.ok(lines.every((line) => displayWidth(line) <= 80));
});

test('窄终端牌子改成上下排，图标还在', () => {
  const lines = bannerLines({ cols: 20, version: '0.3.0', endpoint: 'https://zhiqustudy.com', folder: 'demo', folderPath: '/tmp/demo', meta: '档位：ask' });
  const text = lines.join('\n');
  assert.ok(text.includes(PIXEL_MARK[2].trim()));
  assert.ok(text.includes('zhiqu 0.3.0'));
  assert.ok(lines.every((line) => displayWidth(line) <= 20), lines.join('\n'));
});

test('输入框一开始只有一行字那么宽，字变多框变宽', () => {
  const empty = composerFrame('', 80);
  const hello = composerFrame('hello', 80);
  const more = composerFrame('hello world', 80);
  assert.ok(empty.inner < hello.inner && hello.inner < more.inner);
  assert.equal(empty.inner, displayWidth(' › ') + 1);
  assert.equal(displayWidth(empty.top), empty.inner + 2);
  assert.equal(displayWidth(hello.top), hello.inner + 2);
  assert.ok(more.inner <= 78);
});

test('空闲时也是这个框，回车交回打的字', async () => {
  const { ui, vt, input } = tty(40, { composer: true });
  const got = ui.askComposer();
  await tick();
  assert.ok(vt.lines().some((line) => line.includes('╭')), vt.lines().join('\n'));
  await type(input, '你好\r');
  assert.equal(await got, '你好');
  ui.close();
});

test('鼠标按下攒齐坐标后展开那一行命令', async () => {
  const { ui } = tty(60);
  ui.beginLive();
  ui.command(`运行 ${'echo '.repeat(30)}`);
  const block = ui.blocks[0];
  assert.equal(block.open, false);
  const liveAbove = ui.live.rowsAbove + ui.rl.getCursorPos().rows;
  const height = ui.log.slice(block.lineStart, block.lineStart + block.lineCount).reduce((n, line) => n + ui.rowsOf(line), 0);
  const cursorRow = liveAbove + height + 4;
  ui.queryCursor = async () => ({ row: cursorRow, col: 2 });
  ui.onClick(2, cursorRow - (liveAbove + height));
  await tick();
  assert.equal(block.open, true);
  for (const part of ['\u001b[<', '0', ';', '4', ';', '6', 'm']) ui.mouseKey({ sequence: part });
  assert.equal(block.open, true, '松开不该再收起');
  ui.close();
});

test('交互输入框画出来，打字之后右边框跟着走', async () => {
  const { ui, vt, input } = tty(40, { composer: true });
  ui.beginLive();
  const before = vt.lines().filter((line) => line.includes('╭') || line.includes('╰') || line.includes('›'));
  assert.equal(before.length, 3, vt.lines().join('\n'));
  const width = displayWidth(before[0]);
  await type(input, 'hello');
  const after = vt.lines().filter((line) => line.includes('╭') || line.includes('╰') || line.includes('›'));
  assert.ok(after.some((line) => line.includes('hello')), after.join('\n'));
  assert.ok(displayWidth(after[0]) > width, after.join('\n'));
  ui.close();
});

test('长命令先折起，点一下展开灰底全文，再点一下收回', async () => {
  const { ui, vt } = tty(60, { color: true });
  ui.beginLive();
  const command = `运行 ${'npm test --reporter=spec '.repeat(8)}`;
  ui.command(command);
  const count = (rows) => (rows.join('\n').match(/reporter=spec/g) || []).length;
  const folded = vt.lines().find((line) => line.includes('▸'));
  assert.ok(folded && folded.includes('…'), vt.lines().join('\n'));
  assert.ok(count(vt.lines()) < 4, vt.lines().join('\n'));
  ui.toggleBlock(ui.blocks[0]);
  assert.ok(vt.lines().some((line) => line.includes('▾')), vt.lines().join('\n'));
  assert.ok(count(vt.lines()) >= 6, vt.lines().join('\n'));
  assert.ok(ui.log.some((line) => line.includes('\u001b[48;5;238m')), ui.log.join('\n'));
  ui.toggleBlock(ui.blocks[0]);
  assert.ok(count(vt.lines()) < 4, vt.lines().join('\n'));
  assert.ok(vt.lines().some((line) => line.includes('▸')));
  ui.close();
});

test('短命令不折叠；点在命令那一行才命中', () => {
  assert.equal(foldCommand('运行 ls', 80).clipped, false);
  assert.equal(foldCommand(`运行 ${'a'.repeat(200)}`, 80).clipped, true);
  const heights = [1, 1, 2];
  assert.equal(hitLogIndex({ logHeights: heights, liveAbove: 3, delta: 3 }), -1);
  assert.equal(hitLogIndex({ logHeights: heights, liveAbove: 3, delta: 4 }), 2);
  assert.equal(hitLogIndex({ logHeights: heights, liveAbove: 3, delta: 6 }), 1);
  assert.equal(isImmediateMode('/mode'), true);
  assert.equal(isImmediateMode('/mode auto'), true);
  assert.equal(isImmediateMode('/model'), false);
  assert.equal(isImmediateMode('/mode'), true);
});

test('harness 跑着时 /mode 马上换档，其它命令仍排队', async () => {
  const { ui, input } = tty();
  ui.beginLive();
  const ctx = { ui, mode: 'ask', allow: { write: true, run: true } };
  ui.onLiveSlash = (text) => slash(ctx, text);
  await type(input, '/mode auto\r');
  await tick();
  assert.equal(ctx.mode, 'auto');
  assert.deepEqual(ui.queue, []);
  await type(input, '/compact\r');
  assert.deepEqual(ui.queue, ['/compact']);
  ui.close();
});

test('目标进行中，排到下一轮的补充会进下一轮，斜杠命令留着', async () => {
  const root = tmpdir();
  const store = new SessionStore(root);
  const replies = [{ text: '先看一眼' }, { text: '按补充改了' }, { calls: [{ name: 'goal_update', args: { status: 'achieved', summary: '做完了', evidence: '跑了 node snake.js，输出 ok' } }] }, { text: '做完了' }, { text: '{"achieved": true, "missing": ""}' }];
  const ctx = {
    ui: fakeUi(), api: fakeApi(replies), root, mode: 'auto', maxRounds: 10, local: new LocalTools({ root }), store,
    session: store.create(), messages: [], allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 },
    changedFiles: new Set(), system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: 'm', effectiveContextWindow: 64000 },
    goal: Object.assign(newGoal('做一个能跑的贪吃蛇并验证'), { observed: { commands: [{ line: 'node snake.js', exitCode: 0 }], previews: [] } }),
  };
  const inbox = new Inbox();
  const orig = ctx.api.stream.bind(ctx.api);
  let calls = 0;
  ctx.api.stream = async (...args) => {
    const result = await orig(...args);
    calls += 1;
    if (calls === 1) ctx.ui.queue.push('把蛇改成蓝色', '/mode plan');
    return result;
  };
  assert.equal(await runGoal(ctx, { inbox }), 'achieved');
  assert.equal(JSON.stringify(ctx.api.requests[0]).includes('把蛇改成蓝色'), false);
  assert.match(JSON.stringify(ctx.api.requests[1]), /把蛇改成蓝色/);
  assert.deepEqual(ctx.ui.queue, ['/mode plan']);
});
