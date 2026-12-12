// 命令行表面：启动牌子、铺满终端的输入框、长命令点开展开、跑着的时候 /mode 马上换、目标的下一轮补充。
import './xterm-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { slash } from '../src/cli.js';
import { isImmediateCommand } from '../src/commands.js';
import { runGoal } from '../src/agent.js';
import { bannerLines, PIXEL_MARK, wrapPath } from '../src/render/banner.js';
import { composerFrame } from '../src/render/composer.js';
import { foldCommand, hitLogIndex } from '../src/render/command-fold.js';
import { shellDetailLines } from '../src/render/shell-view.js';
import { displayWidth, painter } from '../src/render/term.js';
import { Inbox } from '../src/steer.js';
import { newGoal } from '../src/goal.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { Ui } from '../src/ui.js';
import { fakeApi, fakeUi, tmpdir } from './helpers.js';
import { Vt } from './vt.js';

// cpr：像真终端那样回答 ESC[6n（光标第几行）；给函数就按它改写行号（模拟 Terminal.app 把框顶挤进滚动历史）
function tty(cols = 60, { composer = false, color = false, cpr = null } = {}) {
  const vt = new Vt(cols);
  const chunks = [];
  let input;
  const output = new Writable({ write(chunk, _e, cb) {
    const text = chunk.toString();
    chunks.push(text);
    vt.feed(text);
    if (cpr && text.includes('\u001b[6n')) {
      const row = typeof cpr === 'function' ? cpr(vt.r + 1) : vt.r + 1;
      setImmediate(() => input.write(`\u001b[${row};${vt.c + 1}R`));
    }
    cb();
  } });
  output.columns = cols;
  output.rows = 24;
  output.isTTY = true;
  input = new PassThrough();
  input.isTTY = true;
  const ui = new Ui({ input, output, color, interactive: true, composer });
  ui.start();
  const resize = (n) => { vt.resize(n); output.columns = n; output.emit('resize'); };
  return { ui, vt, input, resize, chunks };
}
const tick = () => new Promise((r) => setImmediate(r));
async function type(input, text) { input.write(text); await tick(); await tick(); await tick(); }

test('欢迎框：像素画在左边，字照 Claude Code 的排法（是谁/在哪/能干什么）', () => {
  const lines = bannerLines({
    cols: 80, version: '0.3.0', endpoint: 'https://zhiqustudy.com',
    folder: 'demo', folderPath: '/tmp/demo', meta: '已加载 2 份说明 · 12 个 skill',
  });
  assert.equal(lines[0].startsWith('╭'), true);
  assert.equal(lines.at(-1).startsWith('╰'), true);
  const text = lines.join('\n');
  // 像素画在框里（用户 2026-12-10：「放回去」）：左边一列 8 行，右边一列字
  assert.ok(text.includes(PIXEL_MARK[2].trim()), '像素画要在框里');
  assert.ok(text.includes('zhiqu 0.3.0'));
  assert.ok(text.includes('https://zhiqustudy.com'));
  assert.ok(text.includes('cwd: /tmp/demo'));
  assert.ok(text.includes('/help 看命令'));
  assert.ok(text.includes('已加载 2 份说明'));
  // 框的高度由像素画那列定：8 行画 + 上下边框 = 10 行；字那列更长时框跟着长
  assert.ok(lines.length >= 10, lines.join('\n'));
  assert.ok(lines.every((line) => displayWidth(line) <= 80));
});

test('窄终端：路径在 / 后面断，不按字断成碎片', () => {
  // 断在哪：每一段都停在斜杠后面，接起来还是原来那条路径
  const path = '/Users/hmz/Developer/zhiqu-quadrant/zhiqu-StudySystem';
  const parts = wrapPath(path, 20);
  assert.equal(parts.join(''), path, '接起来还是原来那条路径');
  parts.forEach((p, i) => {
    if (i < parts.length - 1) assert.ok(p.endsWith('/'), '断点得在斜杠后面：' + p);
    assert.ok(displayWidth(p) <= 20, '一段不能比一行宽：' + p);
  });
  // 断点全在斜杠后面（上面那条）＋ 接起来还是原来那条（第一条）＝ 没有半个词被拆开：
  // 按字断的话会出现「/Users/hmz/De」这种不以斜杠结尾的中间段。
  // 画出来也不越界（窄到放不下画就上下排，路径照样按 / 断）
  const lines = bannerLines({
    cols: 40, version: '0.3.0', endpoint: 'https://zhiqustudy.com',
    folder: 'demo', folderPath: path,
  });
  const text = lines.join('\n');
  assert.ok(lines.every((line) => displayWidth(line) <= 40), text);
  assert.ok(text.includes('cwd: /Users/hmz/'), '路径按 / 断\n' + text);
  // 再窄也不越界
  const tiny = bannerLines({ cols: 24, version: '0.3.0', endpoint: 'https://zhiqustudy.com', folderPath: path });
  assert.ok(tiny.every((line) => displayWidth(line) <= 24), tiny.join('\n'));
});

test('上色的欢迎框：颜色码不占宽度，框照样对齐', () => {
  const lines = bannerLines({ cols: 80, version: '0.3.0', endpoint: 'https://zhiqustudy.com', folder: 'demo', folderPath: '/tmp/demo', meta: '已加载 2 份说明', paint: painter(true) });
  assert.ok(lines.join('').includes('\u001b[1m'), '标题加粗');
  const widths = new Set(lines.map((line) => displayWidth(line)));
  assert.equal(widths.size, 1, lines.join('\n'));
});

test('目标那一行很长：框跟着长，画还在，宽度不越界', () => {
  const long = '把整条 README 的安装说明都改短，并且顺手把 API 文档里的示例也更新一遍，'
    + '再把部署那节的命令换成新的，'.repeat(8);
  const lines = bannerLines({
    cols: 80, version: '0.3.0', endpoint: 'https://zhiqustudy.com',
    folder: 'demo', folderPath: '/tmp/demo', goal: long,
  });
  const text = lines.join('\n');
  assert.ok(text.includes(PIXEL_MARK[2].trim()), '画还在');
  assert.ok(lines.length > 10, '字多了框要跟着长');
  assert.ok(lines.every((line) => displayWidth(line) <= 80), text);
});

test('像素图还在（没被拆坏），欢迎框里也有', () => {
  assert.equal(PIXEL_MARK.length, 8);
  assert.ok(PIXEL_MARK[2].trim().length > 0);
  const narrow = bannerLines({ cols: 30, version: '0.3.0', endpoint: 'https://zhiqustudy.com', folderPath: '/tmp/demo' });
  assert.ok(narrow.join('\n').includes(PIXEL_MARK[2].trim()), '窄到上下排时画也要在');
});

test('底部状态行：一直贴在输入框下面（档位、模型、上下文占用）', async () => {
  const { ui, vt } = tty(50, { composer: true });
  ui.setFooterProvider(() => '档位 ask · 模型 deepseek-v4-pro · 上下文 12%');
  ui.askComposer();
  await tick();
  const lines = vt.lines();
  const all = lines.join('\n');
  assert.ok(all.includes('档位 ask · 模型 deepseek-v4-pro · 上下文 12%'), all);
  // 状态行在框外面，不许把框挤成两半
  assert.equal(lines.filter((l) => l.startsWith('╭')).length, 1, all);
  assert.equal(lines.filter((l) => l.startsWith('╰')).length, 1, all);
  assert.ok(lines.findIndex((l) => l.includes('档位 ask')) > lines.findIndex((l) => l.startsWith('╰')), all);
  ui.close();
});

test('输入框空着时显示灰色占位「输入 / 查看命令」，打字后消失（第三百零一轮，照 Claude）', async () => {
  const { ui, vt, input } = tty(80, { composer: true });
  ui.askComposer();
  await tick();
  assert.ok(vt.lines().join('\n').includes('输入 / 查看命令'), vt.lines().join('\n'));
  input.write('n');
  await tick(); await tick(); await tick();
  assert.ok(!vt.lines().join('\n').includes('输入 / 查看命令'), '打字后占位文字还在');
  ui.close();
});

test('用户回答里带控制字符：写回屏幕的那一行也要转义（粘贴的内容能带 ESC）', async () => {
  const { ui, vt, input, chunks } = tty(60, { color: false });
  ui.beginLive();
  // fresh：确认框走的就是这一路（choose 里 ask(prompt, { fresh: true })）——
  // 没有 fresh 时那个 waiter 不是「答这一句」的，回车不会交回它
  const pending = ui.ask('写入 src/x.js？[y/n] ', { fresh: true });
  await tick();
  // 直接走 handleLine：readline 自己会把 ESC 当控制序列吃掉，测不到写回那一行
  ui.handleLine('y\u001b[2J\u0007', 'y\u001b[2J\u0007');
  await pending;
  const raw = chunks.join('');
  // 用户粘进来的 ESC[2J（清屏）和 BEL（响铃）不许原样进终端
  assert.ok(!raw.includes('\u001b[2J'), '用户回答里的 ESC[2J 原样进了终端');
  assert.ok(!raw.includes('\u0007'), '用户回答里的 BEL 原样进了终端');
  assert.ok(raw.includes('\\x1b[2J'), '要写成看得见的 \\x1b[2J');
  ui.close();
});

test('输入框始终铺满终端，不随已输入文字改变宽度', () => {
  for (const cols of [20, 80]) {
    for (const line of ['', 'hello', 'hello world']) {
      const frame = composerFrame(line, cols);
      assert.equal(frame.inner, cols - 2);
      assert.equal(displayWidth(frame.top), cols);
      assert.equal(displayWidth(frame.bottom), cols);
    }
  }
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

test('空闲提交后旧框变成普通历史行，开工后只剩当前输入框', async () => {
  const { ui, vt, input } = tty(50, { composer: true });
  const pending = ui.askComposer();
  await type(input, 'preview_page\r');
  assert.equal(await pending, 'preview_page');
  ui.beginLive();
  ui.step('preview_page');
  const lines = vt.lines();
  const all = lines.join('\n');
  assert.equal(lines.filter((line) => line.startsWith('╭')).length, 1, all);
  assert.equal(lines.filter((line) => line.startsWith('╰')).length, 1, all);
  assert.ok(lines.includes('› preview_page'), all);
  assert.ok(lines.includes('⏺ preview_page'), all);
  assert.ok(!all.includes('│ › ╭'), all);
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

test('交互输入框铺满终端，长输入在框内横向滚动且不越界', async () => {
  const { ui, vt, input } = tty(30, { composer: true });
  ui.beginLive();
  const text = 'abcdefghijklmnopqrstuvwxyz1234567890';
  await type(input, text);
  const lines = vt.lines();
  const all = lines.join('\n');
  assert.equal(lines.filter((line) => line.startsWith('╭')).length, 1, all);
  assert.equal(lines.filter((line) => line.startsWith('╰')).length, 1, all);
  assert.ok(lines.every((line) => displayWidth(line) <= 30), all);
  assert.ok(all.includes('›'), all);
  assert.ok(all.includes('7890'), all);
  assert.ok(lines.slice(1, -1).every((line) => line.endsWith('│')), all);
  assert.equal(ui.rl.line, text);
  ui.close();
});

// 用户 2026-12-03：连续按两下退格，框上面那一行就被吞掉、整个框往上挪一行。
// readline 整行重画（退格、方向键、字长过一行）时按自己记的行数挪光标，和框的位置对不上。
test('输入框里退格、挪光标、长输入都不吞掉框上面的输出', async () => {
  for (const live of [false, true]) {
    const { ui, vt, input } = tty(40, { composer: true });
    ui.line('第一行输出');
    ui.line('第二行输出');
    if (live) ui.beginLive(); else ui.askComposer();
    await tick();
    const keep = () => {
      const all = vt.lines().join('\n');
      assert.ok(all.includes('第一行输出') && all.includes('第二行输出'), `${live ? '干活时' : '空闲时'}：\n${all}`);
      assert.equal(vt.lines().filter((line) => line.startsWith('╭')).length, 1, all);
    };
    for (const ch of 'hello') await type(input, ch);
    for (let i = 0; i < 3; i++) { await type(input, '\x7f'); keep(); }
    await type(input, '\x7f\x7f');
    keep();
    assert.equal(ui.rl.line, '');
    for (const ch of 'abc') await type(input, ch);
    await type(input, '\x1b[D');
    await type(input, '\x7f');
    keep();
    assert.equal(ui.rl.line, 'ac');
    await type(input, '\x05\x7f\x7f');
    assert.equal(ui.rl.line, '');
    for (const ch of 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ') await type(input, ch);
    keep();
    await type(input, '\x7f\x7f');
    keep();
    assert.ok(vt.lines().some((line) => line.includes('ABCDEFGH ')), vt.lines().join('\n'));
    ui.close();
  }
});

test('输入光标是黑底白字方块，移动到字符上时字符变白', async () => {
  const { ui, input, chunks } = tty(20, { composer: true, color: true });
  ui.beginLive();
  await type(input, 'abc');
  assert.ok(chunks.join('').includes('\u001b[40m\u001b[97m \u001b[39m\u001b[49m'), '末尾应当黑色空方块');
  assert.ok(chunks.join('').includes('\u001b[?25l'), '应当隐藏终端默认光标');
  chunks.length = 0;
  await type(input, '\u001b[D');
  assert.ok(chunks.join('').includes('\u001b[40m\u001b[97mc\u001b[39m\u001b[49m'), chunks.join(''));
  ui.close();
  assert.ok(chunks.join('').includes('\u001b[?25h'), '退出时应当恢复终端光标');
});

const settle = () => new Promise((r) => setTimeout(r, 220));

function showStartup(ui) {
  ui.showBanner(() => bannerLines({
    cols: ui.cols(), version: '1.0.1', endpoint: 'https://zhiqustudy.com',
    folder: 'demo', folderPath: '/tmp/demo', meta: '档位：ask',
  }));
  ui.note('窗口信息');
}

function assertOneStartup(vt, cols) {
  const lines = vt.lines();
  const all = lines.join('\n');
  assert.equal(lines.filter((line) => line.startsWith('╭')).length, 2, all);
  assert.equal(lines.filter((line) => line.startsWith('╰')).length, 2, all);
  assert.equal((all.match(/zhiqu 1\.0\.1/g) || []).length, 1, all);
  assert.equal((all.match(/窗口信息/g) || []).length, 1, all);
  assert.ok(lines.every((line) => displayWidth(line) <= cols), all);
  assert.ok(lines.every((line) => !line.startsWith('─')), all);
  assert.equal(displayWidth(lines.at(-3)), cols, all);
  assert.equal(displayWidth(lines.at(-1)), cols, all);
  assert.ok(lines.at(-2).includes('abc'), all);
}

test('启动大框和输入框随终端连续缩放，边框不碎、内容不重复', async () => {
  const { ui, vt, input, resize, chunks } = tty(80, { composer: true, cpr: true });
  showStartup(ui);
  const pending = ui.askComposer();
  await type(input, 'abc');
  for (const cols of [67, 55, 100]) {
    chunks.length = 0;
    resize(cols);
    await settle();
    const out = chunks.join('');
    assert.ok(!out.includes('\u001b[2J'), '框还整个在屏幕上时不清屏（Terminal.app 会把整屏推进滚动历史）');
    assertOneStartup(vt, cols);
  }
  input.write('\r');
  assert.equal(await pending, 'abc');
  ui.close();
});

test('缩放把框顶挤进了滚动历史（Terminal.app）：连历史一起清掉再画，不留半截旧框', async () => {
  // Terminal.app 拖窄时钉住最后一行、多出来的行往上挤：光标行号比框的行数还小
  const { ui, vt, input, resize, chunks } = tty(80, { composer: true, cpr: () => 3 });
  showStartup(ui);
  const pending = ui.askComposer();
  await type(input, 'abc');
  chunks.length = 0;
  resize(55);
  await settle();
  const out = chunks.join('');
  assert.ok(out.includes('\u001b[3J'), '框顶出了屏幕：清滚动历史');
  assertOneStartup(vt, 55);
  input.write('\r');
  assert.equal(await pending, 'abc');
  ui.close();
});

test('启动框里放不下的字折行，不截成省略号', () => {
  const meta = '档位：ask（写文件、跑命令逐个确认） · 模型：Deepseek1（我的） · 上下文 1M token · 8 个 skill · /help';
  for (const cols of [120, 80, 60, 40]) {
    const lines = bannerLines({ cols, version: '1.0.1', endpoint: 'https://zhiqustudy.com', folder: 'Desktop', folderPath: '/Users/someone/Desktop', meta });
    const all = lines.join('\n');
    assert.ok(!all.includes('…'), all);
    assert.ok(lines.every((line) => displayWidth(line) <= Math.min(cols, 88)), all);
    const flat = lines.map((line) => line.replace(/^│[^ -~]*\s*/u, '').replace(/│$/, '')).join('');
    for (const bit of ['8 个 skill', '/help', 'Deepseek1']) assert.ok(flat.replace(/\s+/g, '').includes(bit.replace(/\s+/g, '')), `${cols}: ${bit}\n${all}`);
  }
});

test('终端拉伸和压缩时，空框与已输入文字都按新宽度重画', async () => {
  const { ui, vt, input, resize } = tty(30, { composer: true });
  ui.beginLive();
  await type(input, 'abcdefghijklmnopqrstuvwxyz1234567890');
  for (const cols of [18, 45]) {
    resize(cols);
    await tick();
    const lines = vt.lines();
    const all = lines.join('\n');
    assert.equal(lines.filter((line) => line.startsWith('╭')).length, 1, all);
    assert.equal(lines.filter((line) => line.startsWith('╰')).length, 1, all);
    assert.ok(lines.every((line) => displayWidth(line) <= cols), all);
    assert.equal(displayWidth(lines[0]), cols, all);
    assert.equal(displayWidth(lines.at(-1)), cols, all);
    assert.ok(all.includes('7890'), all);
    assert.equal(ui.rl.line, 'abcdefghijklmnopqrstuvwxyz1234567890');
  }
  ui.close();
});

test('长命令先折起，点一下展开灰底全文，再点一下收回', async () => {
  const { ui, vt } = tty(60, { color: true });
  ui.beginLive();
  const command = `运行 ${'npm test --reporter=spec '.repeat(8)}`;
  ui.command(command);
  const count = (rows) => (rows.join('\n').match(/reporter=spec/g) || []).length;
  const folded = vt.lines().find((line) => line.includes('$ npm'));
  assert.ok(folded && folded.includes('…'), vt.lines().join('\n'));
  assert.ok(count(vt.lines()) < 4, vt.lines().join('\n'));
  ui.toggleBlock(ui.blocks[0]);
  assert.ok(vt.lines().some((line) => line.includes('Shell(npm')), vt.lines().join('\n'));
  assert.ok(count(vt.lines()) >= 6, vt.lines().join('\n'));
  assert.ok(ui.log.some((line) => line.includes('\u001b[48;5;238m')), ui.log.join('\n'));
  ui.toggleBlock(ui.blocks[0]);
  assert.ok(count(vt.lines()) < 4, vt.lines().join('\n'));
  assert.ok(vt.lines().some((line) => line.includes('Ctrl+O 看全文')));
  ui.close();
});

test('默认不接管鼠标（终端里能拖选复制），Ctrl+O 进出命令详情页', async () => {
  const saved = process.env.ZHIQU_MOUSE;
  delete process.env.ZHIQU_MOUSE;
  try {
    const { ui, vt, input, chunks } = tty(60, { color: true });
    assert.ok(!chunks.join('').includes('\u001b[?1000h'), '开着鼠标上报，终端就不让选字了');
    ui.beginLive();
    ui.command(`运行 ${'npm test --reporter=spec '.repeat(8)}`);
    const count = () => (vt.lines().join('\n').match(/reporter=spec/g) || []).length;
    assert.ok(count() < 4, vt.lines().join('\n'));
    await type(input, '\u000f');
    assert.ok(count() >= 6, vt.lines().join('\n'));
    await type(input, '\u000f');
    assert.ok(count() < 4, vt.lines().join('\n'));
    ui.close();
    process.env.ZHIQU_MOUSE = '1';
    const on = tty(60);
    assert.ok(on.chunks.join('').includes('\u001b[?1000h'), 'ZHIQU_MOUSE=1 才开');
    on.ui.close();
  } finally {
    if (saved === undefined) delete process.env.ZHIQU_MOUSE; else process.env.ZHIQU_MOUSE = saved;
  }
});

test('步骤前的点：跑着时闪，成功变绿、失败变红，只改那一个字、不挪别的', async () => {
  const { ui, vt } = tty(60, { color: true, composer: true });
  const dotOf = (text) => { const line = ui.log.find((l) => l.includes(text)); return /\u001b\[38;5;(\d+)m⏺/.exec(line)?.[1]; };
  ui.beginLive();
  ui.step('读 a.txt');
  assert.equal(dotOf('读 a.txt'), '252', '跑着：亮灰');
  await new Promise((r) => setTimeout(r, 560));
  assert.equal(dotOf('读 a.txt'), '240', '0.5 秒后：暗灰（闪）');
  ui.result('120 行');
  assert.equal(dotOf('读 a.txt'), '71', '成功：绿');
  ui.step('运行 npm test');
  ui.result('2 个失败', false);
  assert.equal(dotOf('运行 npm test'), '203', '失败：红');
  ui.step('搜索 foo');
  ui.step('读 b.txt');
  assert.equal(dotOf('搜索 foo'), '245', '没等到结果就开始下一步：收成灰');
  ui.endLive();
  assert.equal(dotOf('读 b.txt'), '245', '一轮结束还没结果的不再闪');
  // 改点的时候屏幕上别的东西没动：每一步还在自己那一行，⎿ 结果紧跟着
  const lines = vt.lines();
  const at = (t) => lines.findIndex((l) => l.includes(t));
  assert.ok(lines[at('读 a.txt')].startsWith('⏺ '), lines.join('\n'));
  assert.ok(lines[at('读 a.txt') + 1].includes('120 行'), lines.join('\n'));
  assert.ok(lines[at('运行 npm test') + 1].includes('2 个失败'), lines.join('\n'));
  assert.equal(lines.filter((l) => l.startsWith('⏺')).length, 4, lines.join('\n'));
  ui.close();
});

test('输入框开着时 Ctrl+O 进出详情页，原屏幕和输入原样回来', async () => {
  const { ui, vt, input } = tty(60, { color: true, composer: true });
  ui.beginLive();
  ui.step('读 a.txt');
  ui.result('120 行');
  ui.command(`运行 ${'npm test --reporter=spec '.repeat(8)}`);
  await type(input, '还没发出去');
  const before = vt.lines();
  const count = () => (vt.lines().join('\n').match(/reporter=spec/g) || []).length;
  await type(input, '\u000f');
  await type(input, '\u000f');
  const lines = vt.lines();
  assert.ok(count() < 4, lines.join('\n'));
  assert.equal(lines.filter((l) => l.includes('读 a.txt')).length, 1, lines.join('\n'));
  assert.equal(lines.filter((l) => l.includes('$ npm')).length, 1, lines.join('\n'));
  assert.equal(lines.filter((l) => l.startsWith('╭')).length, 1, lines.join('\n'));
  assert.deepEqual(lines, before, '退出详情页不能重画或改掉主屏');
  assert.equal(ui.rl.line, '还没发出去');
  ui.close();
});

test('输入框开着时回答决策（含其他输入）：只剩一个输入框，摘要、⎿、步骤点各在自己那一行', async () => {
  const { normalizeDecisionQuestions } = await import('../src/decisions.js');
  const { questions } = normalizeDecisionQuestions({ questions: [{ header: 'Agent', question: '要把 AIS Switch 接入哪个 Agent？', options: [{ label: 'Codex', recommended: true }, { label: 'Claude Code' }] }] });
  for (const other of [false, true]) {
    const { ui, vt, input } = tty(70, { color: true, composer: true });
    const dotOf = (text) => /\u001b\[38;5;(\d+)m⏺/.exec(ui.log.find((l) => l.includes(text)) || '')?.[1];
    ui.beginLive();
    ui.step('等待你决定（1 个问题）');
    const pending = ui.decide(questions);
    await new Promise((r) => setTimeout(r, 560));          // 面板开着时点也在闪
    if (other) { await type(input, '\u001b[B'); await type(input, '\u001b[B'); await type(input, '\r'); await type(input, 'zhiqu coding agent\r'); }
    else await type(input, '\r');
    await type(input, '\r');
    await pending;
    await new Promise((r) => setTimeout(r, 560));
    ui.result('用户已回答 1 个问题');
    ui.step('读 README.md');
    const lines = vt.lines();
    const all = lines.join('\n');
    assert.equal(lines.filter((l) => l.startsWith('╭')).length, 1, all);
    assert.ok(!all.includes('│ › ╭'), all);
    assert.ok(lines.some((l) => l.startsWith('已提交 1 个问题的答案')), all);
    const at = lines.findIndex((l) => l.includes('等待你决定'));
    assert.ok(lines[at].startsWith('⏺ '), all);
    assert.ok(lines.findIndex((l) => l.includes('用户已回答')) > at, all);
    assert.ok(lines[lines.findIndex((l) => l.includes('用户已回答')) + 1].startsWith('⏺ 读 README.md'), all);
    assert.equal(dotOf('等待你决定'), '71', all);
    if (other) assert.ok(all.includes('其他输入：zhiqu coding agent'), all);
    ui.close();
  }
});

test('长命令有 Ctrl+O 提示；Ctrl+O 就地展开全文，再按一次收起', async () => {
  const { ui, vt, input } = tty(90, { color: true, composer: true });
  ui.beginLive();
  ui.command(`运行 cd /Users/someone/Desktop/test && python3 ais-switch-zhiqu/build_providers.py ${'--x '.repeat(10)}`);
  ui.result('ok');
  ui.command(`运行 ${'npm test --reporter=spec '.repeat(8)}`);
  const screen = () => vt.lines().join('\n');
  assert.equal((screen().match(/Ctrl\+O 看全文/g) || []).length, 2, screen());
  assert.ok(!vt.alt, '还没按就不该在备用屏');
  await type(input, '\u000f');
  assert.ok(!vt.alt, '详情只有就地这一条路，不切屏');
  assert.ok(screen().includes('Shell('), '没有就地展开：' + screen());
  assert.ok((screen().match(/reporter=spec/g) || []).length >= 6, screen());
  await type(input, '\u000f');
  assert.ok(!screen().includes('Shell('), '再按一次要收起：' + screen());
  ui.close();
});test('没有颜色时步骤前一直是 ⏺，不重画、不起定时器', () => {
  const { ui, chunks } = tty(60);
  ui.beginLive();
  chunks.length = 0;
  ui.step('读 a.txt');
  ui.result('120 行');
  assert.ok(!chunks.join('').includes('\u001b7'), chunks.join(''));
  assert.equal(ui.stepTimer, null);
  ui.close();
});

test('短命令不折叠；点在命令那一行才命中', () => {
  assert.equal(foldCommand('运行 ls', 80).clipped, false);
  assert.equal(foldCommand(`运行 ${'a'.repeat(200)}`, 80).clipped, true);
  const heights = [1, 1, 2];
  assert.equal(hitLogIndex({ logHeights: heights, liveAbove: 3, delta: 3 }), -1);
  assert.equal(hitLogIndex({ logHeights: heights, liveAbove: 3, delta: 4 }), 2);
  assert.equal(hitLogIndex({ logHeights: heights, liveAbove: 3, delta: 6 }), 1);
  // 干活途中马上执行的：只读的那些（用户 2026-12-11：/usage 之类的要立马出结果，不要排队）
  assert.equal(isImmediateCommand('/mode'), true);
  assert.equal(isImmediateCommand('/mode auto'), true);
  assert.equal(isImmediateCommand('/usage'), true);
  assert.equal(isImmediateCommand('/context'), true);
  assert.equal(isImmediateCommand('/cost'), true);
  assert.equal(isImmediateCommand('/status'), true);
  assert.equal(isImmediateCommand('/todos'), true);
  assert.equal(isImmediateCommand('/ps'), true);
  assert.equal(isImmediateCommand('/permissions'), true);
  assert.equal(isImmediateCommand('/help'), true);
  assert.equal(isImmediateCommand('/model'), false);      // 要开选择器：正在跑的时候不动
  assert.equal(isImmediateCommand('/compact'), false);    // 改历史
  assert.equal(isImmediateCommand('/clear'), false);
  assert.equal(isImmediateCommand('/usage 1m'), false);   // 带参数的不立刻执行
});

test('harness 跑着时 /mode、/usage 这类只读命令马上出结果，其它命令仍排队', async () => {
  const { ui, input, vt } = tty();
  ui.beginLive();
  const ctx = { ui, mode: 'ask', allow: { write: true, run: true }, todos: [] };
  ui.onLiveSlash = (text) => slash(ctx, text);
  await type(input, '/mode auto\r');
  await tick();
  assert.equal(ctx.mode, 'auto');
  assert.deepEqual(ui.queue, []);
  // 只读命令：结果当场出来，不进队列
  await type(input, '/todos\r');
  await tick();
  assert.deepEqual(ui.queue, [], '只读命令排队了');
  assert.ok(vt.lines().some((l) => l.includes('还没有清单')), vt.lines().join('\n'));
  // 改状态的仍然排队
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

test('shell 画两三行：正在运行标题、折起的命令、Ctrl+B 和 Ctrl+O 提示', () => {
  const { ui, vt } = tty(90, { color: true, composer: true });
  ui.beginLive();
  const command = `mvn test ${'-Dtest=SomeLongNamedTest '.repeat(5)}`;
  const entry = ui.startShell(command, { onBackground: () => ({ id: 'job-1' }) });
  const lines = vt.lines();
  const all = lines.join('\n');
  assert.ok(lines.some((l) => l.includes('正在运行')), all);
  assert.ok(lines.some((l) => l.includes('$ mvn test')), all);
  assert.ok(lines.some((l) => l.includes('Ctrl+B') && l.includes('Ctrl+O')), all);
  ui.endShell(entry, { summary: '退出码 0（2.3s）', output: 'BUILD SUCCESS', exitCode: 0 });
  const after = vt.lines().join('\n');
  assert.ok(after.includes('运行了 1 条命令'), after);
  assert.ok(!after.includes('正在运行'), after);
  assert.ok(!after.includes('Ctrl+B'), after);
  ui.close();
});

test('短命令原样显示，运行时能看详情，没有后台能力就不提示 Ctrl+B', () => {
  const { ui, vt } = tty(90, { color: true, composer: true });
  ui.beginLive();
  const entry = ui.startShell('ls -la');
  const lines = vt.lines();
  const all = lines.join('\n');
  assert.ok(lines.some((l) => l.includes('$ ls -la')), all);
  assert.ok(all.includes('Ctrl+O'), all);
  assert.ok(!all.includes('Ctrl+B'), all);
  ui.endShell(entry, { summary: '退出码 0（0.1s）', output: '', exitCode: 0 });
  ui.close();
});

test('Ctrl+O 不切屏：屏幕原样，输入框里打的字也还在', async () => {
  const { ui, vt, input } = tty(70, { color: true, composer: true });
  ui.beginLive();
  ui.command('运行 sleep 10');
  await type(input, '还没发出去');
  const before = vt.lines();
  await type(input, '\u000f');
  assert.ok(!vt.alt, 'Ctrl+O 不该切到备用屏');
  assert.equal(ui.rl.line, '还没发出去', '输入框里打的字被动了');
  assert.ok(vt.lines().join('\n').includes('Shell('), '没有就地展开');
  await type(input, '\u000f');
  assert.deepEqual(vt.lines(), before, '收起之后屏幕该跟原来一样');
  ui.close();
});test('Ctrl+B 照样能转后台（详情页没了，键还在）', async () => {
  const { ui, input } = tty(70, { color: true, composer: true });
  ui.beginLive();
  let bged = false;
  const entry = ui.startShell('sleep 10', { onBackground: () => { bged = true; return { id: 'job-1' }; } });
  void entry;
  await type(input, '\u0002');
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(bged, 'Ctrl+B 没有转后台');
  ui.close();
});test('窄终端：就地展开的那块逐行不超宽', () => {
  for (const cols of [20, 40, 80]) {
    const entry = { command: 'echo 很长的中文命令'.repeat(8), state: 'background', jobId: 'job-1', started: 0, ended: 1000, tail: ['中文输出'.repeat(20)] };
    const lines = shellDetailLines(entry, { cols });
    assert.ok(lines.every((line) => displayWidth(line) < cols), lines.join('\n'));
    const { ui, vt } = tty(cols, { composer: true });
    ui.beginLive();
    ui.command('运行 sleep 1');
    ui.toggleLastBlock();
    assert.ok(vt.lines().every((line) => displayWidth(line) <= cols), vt.lines().join('\n'));
    ui.close();
  }
});test('改窗口宽度：就地展开的那块跟着重排', async () => {
  const { ui, vt, chunks, resize } = tty(90, { composer: true });
  ui.beginLive();
  ui.command(`运行 echo ${'中文参数'.repeat(25)}`);
  ui.toggleLastBlock();
  chunks.length = 0;
  const before = chunks.length;
  resize(40);
  assert.ok(chunks.length > before, '改宽度没有重画');
  assert.ok(vt.lines().every((line) => displayWidth(line) <= 40), vt.lines().join('\n'));
  ui.close();
});test('运行中的命令也能点开灰底全文，再点收回，计时刷新不会改回折起', async () => {
  const { ui, vt } = tty(70, { color: true, composer: true });
  ui.beginLive();
  const entry = ui.startShell(`echo ${'很长的参数'.repeat(20)}`);
  ui.queryCursor = async () => ({ row: vt.r + 1, col: vt.c + 1 });
  const y = vt.lines().findIndex((line) => line.includes('$ echo')) + 1;
  ui.onClick(4, y);
  await tick();
  assert.ok(vt.lines().some((line) => line.includes('Shell(echo')), vt.lines().join('\n'));
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(vt.lines().some((line) => line.includes('Shell(echo')), vt.lines().join('\n'));
  ui.onClick(4, y);
  await tick();
  assert.ok(!vt.lines().some((line) => line.includes('Shell(echo')), vt.lines().join('\n'));
  ui.endShell(entry, { output: '', summary: '退出码 0', exitCode: 0 });
  ui.close();
});

test('命令跑完了：展开着的那块立刻显示结果和最新输出', async () => {
  const { ui, vt } = tty(80, { composer: true });
  ui.beginLive();
  const entry = ui.startShell('echo 收尾');
  ui.endShell(entry, { summary: '退出码 0', output: '最终输出', exitCode: 0 });
  ui.toggleLastBlock();
  const screen = vt.lines().join('\n');
  assert.ok(screen.includes('退出码 0') && screen.includes('最终输出'), screen);
  ui.close();
});
test('模型说的话整段重排：和工具轨迹空一行分开、● 开头、续行和 ● 后面的文字对齐', async () => {
  const { showAnswer } = await import('../src/agent.js');   // 走生产的那条路，不是自己拼一遍
  const { ui, vt } = tty(64, { color: false, composer: true });
  ui.beginLive();
  ui.step('读取 README.md');
  ui.result('120 行');
  showAnswer({ ui, exec: false }, '改好了：\n装好了，不用管别的。\n\n- 先装 Node 22\n- 再 npm i -g zhiqu\n');
  await tick();
  const lines = vt.lines();
  const all = lines.join('\n');
  // 工具轨迹在上，模型的话在下面，中间空一行
  const atStep = lines.findIndex((l) => l.startsWith('\u23fa '));   // 步骤是 ⏺（空心），模型的话是 ●（实心）
  const atAnswer = lines.findIndex((l) => l.startsWith('\u25cf '));
  assert.ok(atStep >= 0, all);
  assert.ok(atAnswer > atStep, all);
  assert.equal(lines[atAnswer - 1], '', '工具轨迹和模型的话之间要空一行');
  // 续行缩进两格，和「● 」后面的文字对齐（● 是两格宽）
  const cont = lines.find((l) => l.includes('\u88c5\u597d\u4e86'));
  assert.ok(cont, all);
  assert.ok(cont.startsWith('  ') && !cont.startsWith('   '), '续行缩进两格：' + JSON.stringify(cont));
  const item = lines.find((l) => l.includes('\u5148\u88c5 Node'));
  assert.ok(item && item.startsWith('    '), '列表项：块的两格 + 列表自己的两格：' + JSON.stringify(item));
  ui.close();
});
