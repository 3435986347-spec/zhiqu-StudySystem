// Claude Code 对齐（docs/claude-parity-plan.md 第 2–5 步）的判据。
//
// 每一项都是「照着 Claude Code 的实际行为写」，不是照着印象写：
// 差距表在 docs/claude-parity-plan.md，Claude Code 那边对着官方文档核过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { runDirectCommand, slash } from '../src/cli.js';
import { SLASH_COMMANDS } from '../src/commands.js';
import { Ui } from '../src/ui.js';
import { Vt } from './vt.js';
import { fakeUi, tmpdir } from './helpers.js';
import { SessionStore } from '../src/session.js';

const MODELS = [{ id: 1, label: '模型甲', modelName: 'a', toolCalling: true }];
function base() {
  const root = tmpdir(), ui = fakeUi();
  ui.interactive = true;
  const store = new SessionStore(root);
  return {
    root, ui, store, session: store.create({ title: '当前会话' }), models: MODELS.slice(), model: MODELS[0],
    effort: 'medium', mode: 'plan', settings: { server: 'https://zhiqustudy.com' },
    api: { get: async (url) => (url === '/api/harness/me' ? { username: '小明' } : []), post: async () => ({}) },
    allow: { write: true, run: true }, messages: [], todos: [], agents: null,
    local: { root, jobs: { running: () => [], list: () => [] }, commands: [] },
    instructions: { files: [] }, skills: [], instructionsText: '', skillsText: '',
    system: { text: '系统内容' }, goal: null, request: null,
  };
}

/** 一个真终端（迷你终端模拟器），用来逐键回放。 */
function tty(cols = 60, { composer = true, color = false } = {}) {
  const vt = new Vt(cols);
  const input = new PassThrough();
  input.isTTY = true;
  const output = new Writable({ write(chunk, _e, cb) { vt.feed(chunk.toString()); cb(); } });
  output.columns = cols; output.rows = 24; output.isTTY = true;
  const ui = new Ui({ input, output, color, interactive: true, composer, commands: SLASH_COMMANDS });
  ui.start();
  return { ui, vt, input };
}
const tick = () => new Promise((r) => setImmediate(r));

// ── 第 2 步：交互对齐 ─────────────────────────────────────────────────

test('Shift+Tab 循环档位：plan → ask → auto → plan（Claude Code 那样）', async () => {
  const { ui, input } = tty(60);
  const seen = [];
  ui.onCycleMode = () => seen.push(seen.length + 1);
  input.write('\u001b[Z');            // Shift+Tab
  await tick(); await tick();
  assert.equal(seen.length, 1, 'Shift+Tab 没有触发换档');
  assert.equal(ui.rl.line, '', 'Shift+Tab 不该往输入行里插字');
  ui.close();
});

test('Shift+Tab：没接 onCycleMode 时不吞掉这个键', async () => {
  const { ui, input } = tty(60);
  input.write('\u001b[Z');
  await tick(); await tick();
  assert.equal(ui.rl.line, '', '没接换档的时候，Shift+Tab 不该改输入行');
  ui.close();
});

test('/status：版本、账号、模型、档位、工作区、这段会话都在', async () => {
  const ctx = base();
  await slash(ctx, '/status');
  const all = ctx.ui.text();
  assert.match(all, /zhiqu \d+\./, all);
  assert.match(all, /小明/, all);
  assert.match(all, /模型甲/, all);
  assert.match(all, /plan/, all);
  assert.match(all, new RegExp(ctx.root), all);
  assert.match(all, new RegExp(ctx.session.id), all);
});

test('/clear 是 /new 的别名：开一段新会话', async () => {
  const ctx = base();
  const before = ctx.session.id;
  await slash(ctx, '/clear');
  assert.notEqual(ctx.session.id, before, '/clear 没有开新会话');
  assert.match(ctx.ui.text(), /已开一段新会话/);
});

test('/context 和 /cost 是 /usage 的别名：都报上下文占用', async () => {
  for (const cmd of ['/context', '/cost']) {
    const ctx = base();
    ctx.usage = { prompt: 1234, cached: 100, completion: 56 };
    ctx.settings.direct = { url: 'http://x', model: 'm' };
    await slash(ctx, cmd);
    const all = ctx.ui.text();
    assert.match(all, /上下文占用|token/, `${cmd} 没有报占用：${all}`);
  }
});

test('选择器开着：面板在输入框上面，输入框的框完整留着', async () => {
  const { ui, vt } = tty(60);
  ui.beginLive();
  const p = ui.pick({ title: '选择档位', items: [{ label: 'plan', value: 'plan' }, { label: 'ask', value: 'ask' }] });
  await tick();
  const lines = vt.lines();
  const all = lines.join('\n');
  assert.equal(lines.filter((l) => l.startsWith('╭')).length, 1, `输入框的框顶多画了：${all}`);
  assert.equal(lines.filter((l) => l.startsWith('╰')).length, 1, `输入框的框底多画了：${all}`);
  assert.ok(all.includes('选择档位'), `面板不见了：${all}`);
  assert.ok(/│ 请选择/.test(all), `输入框那一行没显示面板的提示词：${all}`);
  ui.finishPick(null);
  await p;
  ui.close();
});

// ── 第 3 步：命令补齐 ───────────────────────────────────────────────────

test('/config：列出能改的设置', async () => {
  const ctx = base(); let offered;
  ctx.ui.pick = async (options) => { offered = options; return null; };
  await slash(ctx, '/config');
  assert.ok(offered, '/config 没有打开设置菜单');
  const values = offered.items.map((i) => i.value);
  for (const v of ['/mode', '/model', '/effort', '/window', '/verbose']) {
    assert.ok(values.includes(v), `设置菜单里少了 ${v}：${values.join(',')}`);
  }
});

test('/permissions：档位、信任、沙箱、联网、允许的命令都在', async () => {
  const ctx = base();
  ctx.local.sandbox = { kind: 'seatbelt' };
  ctx.local.sandboxNetwork = 'on';
  ctx.local.commands = ['git', 'node'];
  await slash(ctx, '/permissions');
  const all = ctx.ui.text();
  assert.match(all, /plan/, all);
  assert.match(all, /沙箱/, all);
  assert.match(all, /seatbelt/, all);
  assert.match(all, /联网/, all);
  assert.match(all, /git/, all);
});

test('/todos：把这段会话的清单列出来', async () => {
  const ctx = base();
  ctx.todos = [{ content: '把安装那段改短', status: 'completed' }, { content: '补一条判据', status: 'in_progress' }];
  await slash(ctx, '/todos');
  const all = ctx.ui.text();
  assert.match(all, /把安装那段改短/, all);
  assert.match(all, /补一条判据/, all);
  assert.match(all, /1\/2/, all);
});

test('/todos：没有清单就说没有，不报错', async () => {
  const ctx = base();
  ctx.todos = [];
  await slash(ctx, '/todos');
  assert.match(ctx.ui.text(), /还没有清单/);
});

test('「@」插文件引用：选中的文件回到输入行（Claude Code 那样）', async () => {
  const { ui, input } = tty(60);
  ui.onMention = () => ui.insertMention('@src/app.js');
  input.write('@');
  await tick(); await tick();
  assert.equal(ui.rl.line, '@src/app.js', `输入行里没有引用：${JSON.stringify(ui.rl.line)}`);
  ui.close();
});

test('「@」没接 onMention 时照旧插进输入行（不吞键）', async () => {
  const { ui, input } = tty(60);
  input.write('@');
  await tick(); await tick();
  assert.equal(ui.rl.line, '@');
  ui.close();
});

test('「!」直跑命令：没有系统沙箱时不开这条（不绕过白名单）', async () => {
  const ctx = base();
  ctx.local.sandbox = null;
  await runDirectCommand(ctx, 'echo hi');
  assert.match(ctx.ui.text(), /没有系统沙箱/, '没有沙箱却照跑了');
});

test('「!」直跑命令：走沙箱跑，输出回到终端', async () => {
  const ctx = base();
  const calls = [];
  ctx.local.sandbox = { kind: 'seatbelt' };
  ctx.local.prepareShell = (args) => ({ command: args.command, cwd: ctx.root, cwdRel: '.' });
  ctx.local.commitShell = async (prep, opts) => { calls.push({ prep, opts }); return { content: 'hello\n', summary: '退出码 0' }; };
  await runDirectCommand(ctx, 'echo hi');
  assert.equal(calls.length, 1, '命令没有跑');
  assert.equal(calls[0].prep.command, 'echo hi');
  assert.match(ctx.ui.text(), /hello/, '输出没回到终端');
});

// ── 第 4 步：快捷键 ─────────────────────────────────────────────────────

test('Esc 打断正在做的事（Claude Code 那样）', async () => {
  const { ui, input } = tty(60);
  let interrupted = 0;
  ui.onInterrupt = () => { interrupted++; };
  ui.askComposer();
  await tick();
  input.write('\u001b');            // Esc
  await new Promise((r) => setTimeout(r, 150));   // 单独的 Esc 要等 escapeCodeTimeout 过了才算数
  assert.equal(interrupted, 1, 'Esc 没有打断');
  ui.close();
});

test('Ctrl+R 反向搜索历史：命中的排在最上面，Enter 选中', async () => {
  const { ui, input } = tty(60);
  const first = ui.askComposer();
  await tick();
  input.write('npm test\r');
  await first;
  ui.askComposer();
  await tick();
  input.write('\u0012');            // Ctrl+R
  await tick(); await tick();
  assert.ok(ui.search, 'Ctrl+R 没有进搜索');
  assert.ok(ui.search.matches.some((h) => h.includes('npm test')), `没搜到历史：${JSON.stringify(ui.search.matches)}`);
  input.write('\r');                // Enter 选中
  await tick(); await tick();
  assert.equal(ui.rl.line, 'npm test', `选中的是：${JSON.stringify(ui.rl.line)}`);
  assert.equal(ui.search, null, '选完还停在搜索里');
  ui.close();
});

test('Ctrl+R 搜索：输入过滤、Esc 取消（原来的字还在）', async () => {
  const { ui, input } = tty(60);
  const first = ui.askComposer();
  await tick();
  input.write('npm test\r');
  await first;
  ui.askComposer();
  await tick();
  input.write('\u0012');            // Ctrl+R
  await tick(); await tick();
  input.write('zzz');                // 过滤
  await tick(); await tick();
  assert.equal(ui.search.matches.length, 0, '过滤没起作用');
  input.write('\u001b');            // Esc 取消
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ui.search, null);
  assert.equal(ui.rl.line, '', '取消后输入行不该有东西');
  ui.close();
});

test('Ctrl+S 暂存草稿：再按一次取回来', async () => {
  const { ui, input } = tty(60);
  ui.askComposer();
  await tick();
  input.write('还没发出去的草稿');
  await tick();
  input.write('\u0013');            // Ctrl+S
  await tick(); await tick();
  assert.equal(ui.rl.line, '', '暂存后输入行没清空');
  assert.equal(ui.stash && ui.stash.text, '还没发出去的草稿');
  input.write('\u0013');            // Ctrl+S 取回
  await tick(); await tick();
  assert.equal(ui.rl.line, '还没发出去的草稿', '草稿没取回来');
  assert.equal(ui.stash, null);
  ui.close();
});

test('Ctrl+G 外部编辑器改这句：编辑完的字回到输入行', async () => {
  const dir = tmpdir();
  const script = path.join(dir, 'ed.sh');
  fs.writeFileSync(script, '#!/bin/sh\nprintf \'从编辑器来的\' > "$1"\n');
  fs.chmodSync(script, 0o755);
  const old = process.env.EDITOR;
  process.env.EDITOR = script;
  try {
    const { ui, input } = tty(60);
    ui.askComposer();
    await tick();
    input.write('原来这句');
    await tick();
    input.write('\u0007');          // Ctrl+G
    await tick(); await tick();
    assert.equal(ui.rl.line, '从编辑器来的', `编辑器里改的字没回来：${JSON.stringify(ui.rl.line)}`);
    ui.close();
  } finally { if (old === undefined) delete process.env.EDITOR; else process.env.EDITOR = old; }
});

test('Ctrl+X Ctrl+S：排队的和正在打的立刻发出去（打断这一轮）', async () => {
  const { ui, input } = tty(60);
  let interrupted = 0;
  ui.onInterrupt = () => { interrupted++; };
  ui.askComposer();
  await tick();
  input.write('正在打的这句');
  await tick();
  ui.enqueue('排队的消息');
  input.write('\u0018');            // Ctrl+X
  await tick();
  input.write('\u0013');            // Ctrl+S
  await tick(); await tick();
  assert.equal(interrupted, 1, '没有打断这一轮');
  assert.equal(ui.queue[0], '正在打的这句\n排队的消息', `排队的没排到最前面：${JSON.stringify(ui.queue)}`);
  ui.close();
});

// ── 第 5 步：轨迹分开 + 补命令 ───────────────────────────────────────────

test('模型说的话用 ●（实心），工具轨迹用 ⏺（空心）—— 两者的眼睛能分开', async () => {
  const { showAnswer } = await import('../src/agent.js');
  const ui = fakeUi();
  showAnswer({ ui, exec: false }, '这是结论。');
  assert.match(ui.text(), /● 这是结论。/, ui.text());
});

test('标题开头的回答不加 ●（加了就不是标题了）', async () => {
  const { showAnswer } = await import('../src/agent.js');
  const ui = fakeUi();
  showAnswer({ ui, exec: false }, '## 结论\n\n改好了。');
  assert.match(ui.text(), /结论/, ui.text());
  assert.ok(!/●/.test(ui.text()), ui.text());
});

test('/fork：复制一段会话，历史一样、新的会话号，原来的不动', async () => {
  const ctx = base();
  ctx.store.append(ctx.session.id, { type: 'message', message: { role: 'user', content: '第一句' } });
  const before = ctx.session.id;
  await slash(ctx, '/fork');
  assert.notEqual(ctx.session.id, before, '没有复制出新会话');
  assert.equal(ctx.messages.length, 1, '历史没抄过去');
  assert.equal(ctx.messages[0].content, '第一句');
  assert.ok(ctx.store.list().some((s) => s.id === before), '原来那段没了');
});

test('/branch 是 /fork 的别名：分叉出一条，原来的还在', async () => {
  const ctx = base();
  const before = ctx.session.id;
  await slash(ctx, '/branch 试试别的做法');
  assert.notEqual(ctx.session.id, before);
  assert.match(ctx.ui.text(), /试试别的做法/);
  assert.ok(ctx.store.list().some((s) => s.id === before), '原来那段没了');
});

test('/loop：定时把那句话再发一次；/loop stop 停掉', async () => {
  const ctx = base();
  await slash(ctx, '/loop 5 看看 CI 跑完没有');
  assert.ok(ctx.loopTimer, '没有起定时器');
  assert.match(ctx.ui.text(), /每隔 5 分钟/);
  await slash(ctx, '/loop stop');
  assert.equal(ctx.loopTimer, null, '停掉了定时器还在');
  assert.match(ctx.ui.text(), /不循环了/);
});

test('/loop 参数不对就说清楚用法', async () => {
  const ctx = base();
  await slash(ctx, '/loop');
  assert.match(ctx.ui.text(), /用法/);
  assert.equal(ctx.loopTimer, undefined);
});

test('/diff：列出这次改了什么（没提交的改动，只读）', async () => {
  const { execFileSync } = await import('node:child_process');
  const ctx = base();
  const root = ctx.local.root;
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  execFileSync('git', ['init'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-m', 'x'], { cwd: root });
  fs.writeFileSync(path.join(root, 'a.txt'), 'two\n');
  await slash(ctx, '/diff');
  const all = ctx.ui.text();
  assert.match(all, /a\.txt/, all);
  assert.match(all, /one|two/, all);
});

test('/diff：不是 git 仓库就说清楚，不装作有改动', async () => {
  const ctx = base();
  await slash(ctx, '/diff');
  assert.match(ctx.ui.text(), /不是 git 仓库|没有改动/, ctx.ui.text());
});
