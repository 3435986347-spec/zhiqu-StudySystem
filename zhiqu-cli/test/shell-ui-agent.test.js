// 第二百四十轮：真实工具循环与 Ui 的 shell 接线；进程层另由 shell-detach.test.js 验证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTurn } from '../src/agent.js';
import { StepLog } from '../src/steps.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir } from './helpers.js';

const call = (name, args) => ({ calls: [{ name, args }] });
const done = () => ({ content: '命令已结束', summary: '退出码 0（0.1s）', exitCode: 0, output: '输出\n' });
const detached = () => ({ content: '已转到后台，编号 job-1，用 shell_output 看输出。', summary: '转到后台：job-1', detached: true, jobId: 'job-1', exitCode: null, output: '前段输出\n' });

function setup({ mode = 'auto', hosted = false, tool = call('shell', { command: 'echo round240' }) } = {}) {
  const root = tmpdir();
  // 不调用系统沙箱：这份测试隔离工具循环的接线，commitShell/commitRun 在各样本里替换。
  const local = new LocalTools({ root, sandbox: { kind: 'seatbelt', binary: '/unused' }, execTimeoutMs: 42_000 });
  local.hosted = hosted;
  local.commitShell = async () => done();
  local.commitRun = async () => done();
  const ui = fakeUi();
  const entries = [];
  const results = [];
  const steps = [];
  let pokes = 0;
  const startShell = ui.startShell.bind(ui);
  ui.startShell = (command, options) => {
    const entry = startShell(command, options);
    entries.push({ command, options, entry });
    return entry;
  };
  const result = ui.result.bind(ui);
  ui.result = (summary, ok) => { results.push({ summary, ok }); result(summary, ok); };
  ui.pokeTasks = () => { pokes += 1; };
  const ctx = {
    ui, local, root, api: fakeApi([tool, { text: '好' }]), mode, maxRounds: 5,
    store: null, session: { id: 'shell-ui-test' }, messages: [],
    allow: { write: false, run: true, delete: false, tasks: false, mcp: new Set() },
    usage: { prompt: 0, completion: 0, cached: 0 }, changedFiles: new Set(),
    system: { text: '系统' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: 'm', effectiveContextWindow: 64_000 },
    stepLog: new StepLog((step) => steps.push(JSON.parse(JSON.stringify(step)))),
  };
  return { ctx, local, ui, entries, results, steps, pokes: () => pokes };
}

test('前台 shell 只列一次命令，不先列一条再开一条运行记录', async () => {
  const { ctx, ui, entries } = setup();
  await runTurn(ctx, '跑这条命令');
  assert.equal(entries.length, 1);
  assert.equal((ui.text().match(/运行 echo round240/g) || []).length, 1, ui.text());
});

test('白名单 run_command 同样只列一次命令', async () => {
  const { ctx, ui, local } = setup({ tool: call('run_command', { command: 'node', args: ['--version'] }) });
  local.sandbox = null;
  await runTurn(ctx, '看版本');
  assert.equal((ui.text().match(/运行 node --version/g) || []).length, 1, ui.text());
});

test('详情页拿到实际默认超时，模型显式给超时时使用显式值', async () => {
  for (const [timeout, expected] of [[undefined, 42_000], [7, 7000]]) {
    const args = { command: 'echo round240' };
    if (timeout !== undefined) args.timeout_seconds = timeout;
    const { ctx, entries } = setup({ tool: call('shell', args) });
    await runTurn(ctx, '跑');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].options.timeoutMs, expected);
  }
});

test('命令还没结束时，新输出就进入当前详情条目的 tail', async () => {
  const { ctx, local, entries } = setup();
  let during = null;
  local.commitShell = async (_prep, options) => {
    options.onOutput('第一行\n第二行\n');
    during = [...entries.at(-1).entry.tail];
    return done();
  };
  await runTurn(ctx, '跑');
  assert.deepEqual(during, ['第一行', '第二行']);
});

test('转后台属于成功交接：步骤成功、不记失败、刷新后台任务', async () => {
  const { ctx, local, results, steps, pokes } = setup();
  local.commitShell = async () => detached();
  await runTurn(ctx, '后台接着跑');
  const shellResults = results.filter((r) => r.summary === '转到后台：job-1');
  assert.equal(shellResults.length, 1);
  assert.equal(shellResults[0].ok, true, '转后台的点被画成失败');
  const finalStep = steps.filter((s) => s.summary === '转到后台：job-1').at(-1);
  assert.equal(finalStep?.status, 'ok', '存档把交接记成失败');
  assert.equal(ctx.spin.size, 0, '交接被算进连续失败');
  assert.equal(pokes(), 1, '后台列表没有刷新');
  assert.match(ctx.messages.find((m) => m.role === 'tool').content, /job-1.*shell_output/);
});

test('子 agent 转后台的命令登记到自己的 ownJobs', async () => {
  const { ctx, local } = setup();
  ctx.ownJobs = new Set();
  local.commitShell = async () => detached();
  await runTurn(ctx, '后台接着跑');
  assert.deepEqual([...ctx.ownJobs], ['job-1']);
});

test('用户同意出沙箱重试时，重试条目也能通过 Ctrl+B 交接给原 control', async () => {
  const { ctx, ui, local, entries } = setup({ mode: 'ask' });
  ui.choose = async () => 'y';
  let commits = 0;
  let retry = null;
  local.commitShell = async (_prep, options) => {
    commits += 1;
    if (commits === 1) return { ...done(), blocked: true, exitCode: 1, summary: '沙箱拦截' };
    let backgrounds = 0;
    if (options.control) options.control.background = () => { backgrounds += 1; return { id: 'job-1' }; };
    const callback = entries.at(-1).options.onBackground;
    const handoff = typeof callback === 'function' ? callback() : null;
    retry = { unsandboxed: options.unsandboxed, backgrounds, handoff };
    return detached();
  };
  await runTurn(ctx, '跑');
  assert.equal(commits, 2);
  assert.equal(retry.unsandboxed, true);
  assert.equal(retry.backgrounds, 1, '重试没有接上 Ctrl+B control');
  assert.deepEqual(retry.handoff, { id: 'job-1' });
});

test('宿主没下发后台工具时，运行条目不提供 Ctrl+B 入口', async () => {
  const { ctx, entries } = setup({ hosted: true });
  await runTurn(ctx, '跑');
  assert.equal(entries.length, 1);
  assert.equal(Boolean(entries[0].options.onBackground), false, '没有 shell_output 却允许转后台');
});
