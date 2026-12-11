// 「可观测证据」改由 harness 认（第二百一十轮，docs/harness-upgrade-plan.md M4；用户 2026-12-01 定：命令和截图类都要 harness 见过）。
// 原来 canClaimAchieved 拿 OBSERVABLE 正则去匹配验收标准或证据的文字：写一句「npm test 通过，0 报错」就算可观测 ——
// 那是模型的口供。现在除了「标准写得能核对」，还要这次目标期间 harness 亲眼见过：
//   - 命令类（node --test、npm test、pytest、go test、cargo test、make、gradlew、mvn、dotnet test……）：shell / run_command 真跑过、退出码 0；
//     验收标准里点名了哪条命令，就要那一条（按命令名 + 关键参数比，不要求一字不差）；
//   - 截图类（亮度格、帧差、报错 N 条）：preview_page 真截过（有亮度格；要帧差的要有连拍）；
//   - harness 自己收尾时跑的检查（evidencePlan）也算。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGoal } from '../src/agent.js';
import { canClaimAchieved, harnessSaw, newGoal, observedCommand } from '../src/goal.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { detectSandbox } from '../src/tools/sandbox.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

const box = detectSandbox();

const VERIFIED = { text: '{"achieved": true, "missing": ""}' };
const achieved = (evidence) => ({ calls: [{ name: 'goal_update', args: { status: 'achieved', summary: '做完了', evidence } }] });
const setCriteria = (criteria) => ({ calls: [{ name: 'goal_update', args: { status: 'progress', criteria } }] });

function ctxWith(replies, { commands = ['node', 'npm', 'sh'], sandbox = null } = {}) {
  const root = tmpdir();
  const store = new SessionStore(root);
  return {
    ui: fakeUi(), api: fakeApi(replies), root, mode: 'auto', maxRounds: 10, local: new LocalTools({ root, commands, sandbox }), store,
    session: store.create(), messages: [], allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 },
    changedFiles: new Set(), system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: 'm', effectiveContextWindow: 64000 }, goal: newGoal('让测试通过'),
  };
}

test('证据写「npm test 通过，0 报错」、可这次一条命令都没跑：不能判达成（原来正则一匹配就算）', async () => {
  // 被推回去之后它还是不跑、接着宣告：推满 3 次就卡住（不无限推）
  const again = [achieved('npm test 通过，0 报错'), { text: '好了' }, VERIFIED];
  const ctx = ctxWith([setCriteria('npm test 退出码 0'), ...again, ...again, ...again, ...again]);
  assert.equal(await runGoal(ctx, { maxTurns: 8 }), 'blocked');
  assert.match(ctx.goal.blocker, /harness 没见过.*npm test/);
});

test('真跑过、退出码 0：判达成；跑过但退出码不是 0：不算', async () => {
  const ok = ctxWith([
    setCriteria('node --test 退出码 0'),
    { calls: [{ name: 'run_command', args: { command: 'node', args: ['--test', 'a.test.js'] } }] },
    achieved('node --test 退出码 0'), { text: '好了' }, VERIFIED,
  ]);
  write(ok.root, 'a.test.js', "require('node:test')('ok', () => {});\n");
  assert.equal(await runGoal(ok, { maxTurns: 8 }), 'achieved', ok.ui.text());

  const fail = [{ calls: [{ name: 'run_command', args: { command: 'node', args: ['--test', 'missing.test.js'] } }] }, achieved('node --test 退出码 0'), { text: '好了' }, VERIFIED];
  const bad = ctxWith([setCriteria('node --test 退出码 0'), ...fail, ...fail, ...fail, ...fail]);
  assert.equal(await runGoal(bad, { maxTurns: 8 }), 'blocked');
  assert.match(bad.goal.blocker, /退出码不是 0|harness 没见过/);
});

test('验收点名的是 npm test，跑的却是别的命令（node -e）：不算', async () => {
  const other = [{ calls: [{ name: 'run_command', args: { command: 'node', args: ['-e', 'process.exit(0)'] } }] }, achieved('npm test 退出码 0'), { text: '好了' }, VERIFIED];
  const ctx = ctxWith([setCriteria('npm test 退出码 0'), ...other, ...other, ...other, ...other]);
  assert.equal(await runGoal(ctx, { maxTurns: 8 }), 'blocked');
});

test('observedCommand：命令名 + 关键参数比，不要求一字不差；cargo / go / make / gradlew / dotnet 也认（原来正则不认）', () => {
  const ran = (line, exitCode = 0) => [{ line, exitCode }];
  assert.ok(observedCommand('npm test 退出码 0', ran('npm test -- --runInBand')));
  assert.ok(observedCommand('pytest tests/test_x.py 通过', ran('python -m pytest -q tests/test_x.py')));
  assert.ok(observedCommand('go test ./... 通过', ran('go test ./...')));
  assert.ok(observedCommand('cargo test 通过', ran('cargo test --quiet')));
  assert.ok(observedCommand('make check 退出码 0', ran('make check')));
  assert.ok(observedCommand('./gradlew test 通过', ran('./gradlew test')));
  assert.ok(observedCommand('dotnet test 通过', ran('dotnet test')));
  assert.ok(!observedCommand('make check 退出码 0', ran('make build')), 'make 的目标要对上');
  assert.ok(!observedCommand('npm test 退出码 0', ran('npm test', 1)), '退出码不是 0');
  assert.ok(!observedCommand('npm test', []));
  assert.ok(observedCommand('跑了检查，退出码 0', ran('node check.js')), '标准没点名命令、只说退出码：跑过任何一条退出码 0 的就算');
});

test('canClaimAchieved 也认 cargo / go / make / gradlew / dotnet（标准写得能核对）', () => {
  for (const c of ['cargo test 通过', 'go test ./...', 'make check 退出码 0', './gradlew test', 'dotnet test']) assert.equal(canClaimAchieved({ criteria: c }), true, c);
  assert.equal(canClaimAchieved({ criteria: '跑一下看看' }), false);
});

test('截图类：标准写亮度格 / 报错条数，这次 preview_page 没截过：不算；截过（有亮度格）才算；要帧差的要有连拍', () => {
  assert.equal(harnessSaw({ criteria: '亮度格不全是 0' }, { commands: [], previews: [] }).ok, false);
  assert.equal(harnessSaw({ criteria: '亮度格不全是 0' }, { commands: [], previews: [{ grid: true, frames: 1 }] }).ok, true);
  assert.equal(harnessSaw({ criteria: '0 报错' }, { commands: [], previews: [{ grid: true, frames: 1 }] }).ok, true);
  assert.equal(harnessSaw({ criteria: '帧差大于 1' }, { commands: [], previews: [{ grid: true, frames: 1 }] }).ok, false, '一张图没有帧差');
  assert.equal(harnessSaw({ criteria: '帧差大于 1' }, { commands: [], previews: [{ grid: true, frames: 4 }] }).ok, true);
});

test('标准既要命令又要截图：两样都要见过', () => {
  const seen = { commands: [{ line: 'npm test', exitCode: 0 }], previews: [] };
  assert.equal(harnessSaw({ criteria: 'npm test 退出码 0，亮度格不全黑' }, seen).ok, false);
  assert.equal(harnessSaw({ criteria: 'npm test 退出码 0，亮度格不全黑' }, { ...seen, previews: [{ grid: true, frames: 1 }] }).ok, true);
});

test('没写验收标准时按证据文字找要见过什么（和原来 canClaimAchieved 的退路一样）', () => {
  assert.equal(harnessSaw({ criteria: '', evidence: '跑了 node snake.js，输出 ok' }, { commands: [], previews: [] }).ok, false);
  assert.equal(harnessSaw({ criteria: '', evidence: '跑了 node snake.js，输出 ok' }, { commands: [{ line: 'node snake.js', exitCode: 0 }], previews: [] }).ok, true);
});

test('harness 收尾时自己跑的检查（evidencePlan）也算见过', { skip: box ? false : '这台机器没有系统沙箱（收尾检查只在沙箱里跑）' }, async () => {
  const ctx = ctxWith([
    setCriteria('node --test 退出码 0'),
    { calls: [{ name: 'write_file', args: { path: 'a.test.js', content: "require('node:test')('ok', () => {});\n" } }] },
    { text: '写好了' },
    achieved('node --test 退出码 0'), { text: '好了' }, VERIFIED,
  ], { sandbox: box });
  assert.equal(await runGoal(ctx, { maxTurns: 8 }), 'achieved', ctx.ui.text());
  assert.match(ctx.messages.map((m) => String(m.content || '')).join('\n'), /这是 harness 跑的检查/, '这个样本要真的走了收尾检查');
});

test('点名 pytest，跑的却是 node（退出码 0）：不算 —— 认不出命令时不能退回「跑过任何一条就算」', () => {
  assert.ok(!observedCommand('pytest tests/test_x.py 通过', [{ line: 'node -e 0', exitCode: 0 }]));
  assert.ok(!observedCommand('go test ./... 通过', [{ line: 'node -e 0', exitCode: 0 }]));
  assert.ok(!observedCommand('cargo test 通过', [{ line: 'node -e 0', exitCode: 0 }]));
});

test('shell 跑的也记（有沙箱的机器给的是 shell，不是 run_command）', { skip: box ? false : '这台机器没有系统沙箱' }, async () => {
  const ctx = ctxWith([
    setCriteria('node --test 退出码 0'),
    { calls: [{ name: 'shell', args: { command: 'node --test a.test.js' } }] },
    achieved('node --test 退出码 0'), { text: '好了' }, VERIFIED,
  ], { sandbox: box });
  write(ctx.root, 'a.test.js', "require('node:test')('ok', () => {});\n");
  assert.equal(await runGoal(ctx, { maxTurns: 8 }), 'achieved', ctx.ui.text());
  assert.ok(ctx.goal.observed.commands.some((c) => c.line === 'node --test a.test.js' && c.exitCode === 0));
});

test('preview_page 截过的图记下来：有亮度格、连拍几张都记；要帧差的标准，连拍过才算（替身照 previewPage 真实的回包写）', async () => {
  const ctx = ctxWith([
    setCriteria('帧差大于 1，0 报错'),
    { calls: [{ name: 'preview_page', args: { path: 'index.html', frames: 4 } }] },
    achieved('帧差 2.1，0 报错'), { text: '好了' }, VERIFIED,
  ]);
  // 替身：和 LocalTools.previewPage 一样的回包（content 里带页面情况，observed 带亮度格和帧数）
  ctx.local.chrome = 'fake';
  ctx.local.previewPage = async (args) => ({
    content: '已经把 index.html 渲染成一张图（800×600，20KB），就是下面这张。\n页面情况：\n- 报错：没有\n- 亮度格（8×8）：\n12345678\n帧差 2.1（4 张，间隔 200ms，真实时间）。',
    summary: '已截图 800×600', observed: { grid: true, frames: args.frames || 1 },
  });
  ctx.local.takePendingImage = () => null;
  assert.equal(await runGoal(ctx, { maxTurns: 8 }), 'achieved', ctx.ui.text());
  assert.deepEqual(ctx.goal.observed.previews, [{ grid: true, frames: 4 }]);
});

test('记下的命令只留最近 OBSERVED_KEEP 条、每条截到 200 字（跟着目标整份进会话记录）', async () => {
  const { OBSERVED_KEEP } = await import('../src/agent.js');
  const replies = [setCriteria('node --test 退出码 0')];
  // 命令写成文件再跑（没有系统沙箱时行内代码不放开，第二百八十四轮）；命令本身要够长，测的是它被截到 200 字
  for (let i = 0; i < OBSERVED_KEEP + 10; i++) replies.push({ calls: [{ name: 'run_command', args: { command: 'node', args: ['noop.js', `--x${'y'.repeat(300)}${i}`] } }] });
  replies.push({ calls: [{ name: 'goal_update', args: { status: 'blocked', summary: '停', blocker: '测试用' } }] }, { text: '停了' });
  const ctx = ctxWith(replies);
  write(ctx.root, 'noop.js', '0\n');
  ctx.maxRounds = OBSERVED_KEEP + 20;
  await runGoal(ctx, { maxTurns: 2 });
  assert.equal(ctx.goal.observed.commands.length, OBSERVED_KEEP);
  assert.ok(ctx.goal.observed.commands.every((c) => c.line.length <= 200));
  assert.match(ctx.goal.observed.commands.at(-1).line, /node noop\.js/);
});
