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
  assert.equal(harnessSaw({ criteria: '0 报错' }, { commands: [], previews: [{ grid: true, frames: 1, errors: 0 }] }).ok, true);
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
    summary: '已截图 800×600', errorCount: 0, observed: { grid: true, frames: args.frames || 1 },
  });
  ctx.local.takePendingImage = () => null;
  assert.equal(await runGoal(ctx, { maxTurns: 8 }), 'achieved', ctx.ui.text());
  assert.deepEqual(ctx.goal.observed.previews.map(({ grid, frames }) => ({ grid, frames })), [{ grid: true, frames: 4 }]);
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

for (const [expected, line] of [
  ['node --test a.test.js', 'node --test b.test.js'],
  ['pytest tests/test_x.py', 'pytest -q tests/test_y.py'],
  ['go test ./pkg', 'go test ./pkg2'],
  ['cargo test --test foo', 'cargo test --test bar'],
  ['node --test', 'echo node --test'],
  ['node --test', 'node --test || true'],
  ['npm test', 'npm test --help'],
]) test(`检查命令不能以 ${line} 代替 ${expected}`, () => {
  assert.equal(observedCommand(expected, [{ line, exitCode: 0 }]), false);
});

test('后一次失败覆盖先前成功', () => {
  assert.equal(observedCommand('node --test a.test.js', [0, 1].map(exitCode => ({ line: 'node --test a.test.js', exitCode }))), false);
});

const testLine = 'node --test a.test.js';
function autoCtx(replies) {
  const ctx = ctxWith(replies, { sandbox: { kind: 'fake' } });
  ctx.goal.criteria = testLine;
  ctx.runs = 0;
  ctx.local.commitShell = async () => {
    ctx.runs++;
    return { output: 'AUTO_REAL_RESULT', exitCode: 0 };
  };
  return ctx;
}

for (const mode of ['plan', 'hosted', 'ask', 'drafts', 'cancel', 'refuse']) test(`收尾检查遵守 ${mode} 限制`, async () => {
  const controller = new AbortController();
  const replies = [{ text: '完了' }];
  if (mode === 'refuse') replies.unshift({ calls: [{ name: 'shell', args: { command: testLine } }] });
  const ctx = autoCtx(replies);
  if (mode === 'hosted' || mode === 'drafts') ctx.local[mode] = true;
  else ctx.mode = mode === 'plan' ? 'plan' : 'ask';
  ctx.ui.choose = async () => {
    if (mode === 'cancel') { controller.abort(); return 'y'; }
    return mode === 'refuse' && ctx.asked++ ? 'y' : 'n';
  };
  ctx.asked = 0;
  await runGoal(ctx, { maxTurns: 1, signal: controller.signal });
  assert.equal(ctx.runs, 0);
});

test('申报后才跑的收尾检查也送到核对员', async () => {
  const ctx = autoCtx([achieved(testLine), { text: '已完成' }, { text: '确认' }, VERIFIED]);
  ctx.mode = 'ask';
  ctx.ui.choose = async () => 'y';
  await runGoal(ctx, { maxTurns: 1 });
  assert.match(JSON.stringify(ctx.api.requests.at(-1).messages.at(-1)), /AUTO_REAL_RESULT/);
});

const pageCall = (path, name = 'check_page') => ({
  calls: [{ name, args: { path, ...(name === 'check_page' ? { script: 'return zq.errors()' } : {}) } }],
});
const claimPage = [achieved('0 报错'), { text: '完成' }, VERIFIED];
function pageContext(replies, errorCount = 0) {
  const ctx = ctxWith(replies);
  ctx.goal.text = '完成 drift.html 的漂移游戏';
  ctx.goal.criteria = 'drift.html，0 报错';
  ctx.local.chrome = 'fake';
  ctx.local.checkPage = ctx.local.previewPage = async ({ path, script }) => {
    ctx.local.pendingImage = { mediaType: 'image/png', base64: Buffer.from(path).toString('base64') };
    return { content: path === 'drift.html' ? 'DRIFT_INTERACTION_RESULT' : 'NAV_RESULT', summary: path, errorCount,
      observed: { grid: !script, frames: 1 } };
  };
  return ctx;
}

test('压缩并恢复后保留主产物交互结果，导航截图与用户图片不顶替它', async () => {
  const ctx = pageContext([pageCall('drift.html'), { text: '暂歇' }]);
  await runGoal(ctx, { maxTurns: 1 });
  const restored = ctx.store.load(ctx.session.id);
  ctx.goal = restored.goal;
  ctx.messages = [];
  ctx.maxRounds = 30;
  ctx.api = fakeApi([...Array.from({ length: 14 }, (_, i) => pageCall(`nav${i}.html`, 'preview_page')), ...claimPage]);
  await runGoal(ctx, { maxTurns: 1, onTurn: () => ctx.messages.push({ role: 'user', content: [
    { type: 'image_url', image_url: { url: 'data:image/png;base64,FORGED' } },
  ] }) });
  const material = JSON.stringify(ctx.api.requests.at(-1).messages.at(-1));
  assert.match(material, /DRIFT_INTERACTION_RESULT/);
  assert.ok(material.includes(Buffer.from('drift.html').toString('base64')));
  assert.doesNotMatch(material, /FORGED/);
  assert.doesNotMatch(JSON.stringify(ctx.goal), /base64/);
});

test('check_page 无亮度格也能验证实际报错计数', async () => {
  const ctx = pageContext([pageCall('drift.html'), ...claimPage]);
  assert.equal(await runGoal(ctx, { maxTurns: 1 }), 'achieved');
});

for (const reason of ['改写', '报错', '错页']) test(`${reason}时不会被放行`, async () => {
  const ctx = pageContext([pageCall(reason === '错页' ? 'nav.html' : 'drift.html', 'preview_page'),
    ...(reason === '改写' ? [{ calls: [{ name: 'write_file', args: { path: 'drift.html', content: 'new' } }] }] : []),
    ...claimPage], reason === '报错' ? 2 : 0);
  assert.notEqual(await runGoal(ctx, { maxTurns: 1 }), 'achieved');
});

test('续追保留标准和证据，同文新开不会继承任何旧工具结果、改动或截图', async () => {
  const { slash } = await import('../src/cli.js');
  const ctx = pageContext([pageCall('drift.html', 'preview_page'), ...claimPage]);
  await runGoal(ctx, { maxTurns: 1 });
  ctx.goalChangedFiles.add('previous.js');
  ctx.changedFiles.add('previous.js');
  await slash(ctx, '/goal continue');
  const previous = ctx.goal;
  await slash(ctx, '/goal 完成 drift.html 的漂移游戏');
  ctx.api = fakeApi(claimPage);
  await runGoal(ctx, { maxTurns: 1 });
  assert.doesNotMatch(JSON.stringify(ctx.api.requests.at(-1).messages), /previous.js|DRIFT_INTERACTION_RESULT|base64/);
  assert.equal(previous.criteria, 'drift.html，0 报错');
  assert.equal(previous.observed.previews.length, 1);
});

test('/new 清空活动目标和收尾信息', async () => {
  const { slash } = await import('../src/cli.js');
  const ctx = autoCtx([]);
  ctx.goalChangedFiles = new Set(['old']);
  ctx.evidenceRan = true;
  await slash(ctx, '/new');
  assert.ok(!ctx.goal && !ctx.goalChangedFiles?.size && !ctx.evidenceRan);
});

test('resumeInto 隔离上个会话证据，恢复旧标准与命令', async () => {
  const { resumeInto } = await import('../src/cli.js');
  const ctx = autoCtx([achieved(testLine), { text: '完' }, { text: '好' }, VERIFIED]);
  await runGoal(ctx, { maxTurns: 1 });
  const id = ctx.session.id;
  ctx.goalChangedFiles = new Set(['old.js']);
  ctx.changedFiles.add('old.js');
  ctx.evidenceRan = true;
  resumeInto(ctx, id);
  assert.ok(!ctx.goalChangedFiles.size && !ctx.changedFiles.size && !ctx.evidenceRan);
  assert.equal(ctx.goal.criteria, testLine);
  assert.equal(ctx.goal.observed.commands[0].output, 'AUTO_REAL_RESULT');
});

test('同一目标拒绝收尾后，自动推进不得再次要求授权', async () => {
  const ctx = autoCtx([{ text: '好了' }]);
  ctx.mode = 'ask';
  let asks = 0;
  ctx.ui.choose = async () => { asks++; return 'n'; };
  await runGoal(ctx, { maxTurns: 2 });
  assert.equal(asks, 1);
});

test('同目标内实跑检查不因自动推进而反复执行', async () => {
  const ctx = autoCtx([{ text: '好了' }]);
  await runGoal(ctx, { maxTurns: 2 });
  assert.equal(ctx.runs, 1);
});

test('核验能看到本目标的其他原始工具结果，附带参考图不算页面截图', async () => {
  const ctx = autoCtx([{ calls: [{ name: 'read_file', args: { path: 'log.txt' } }] }, achieved(testLine), { text: '好' }, { text: '好' }, VERIFIED]);
  write(ctx.root, 'log.txt', 'REAL_READ_RESULT');
  await runGoal(ctx, { maxTurns: 1 });
  assert.match(JSON.stringify(ctx.api.requests.at(-1).messages.at(-1)), /REAL_READ_RESULT/);
});

test('不能以命令参数中的字面量充当另一个测试', () => {
  assert.equal(observedCommand('node --test a.test.js', [{ line: 'node fake.js --test a.test.js', exitCode: 0 }]), false);
});

test('只有测试文件名也需要对应实跑记录', () => {
  assert.equal(harnessSaw({ criteria: 'a.test.js 通过' }, { commands: [{ line: 'node --test b.test.js', exitCode: 0 }] }).ok, false);
});

test('目标中断后文件被外部编辑，不能沿用旧截图', async () => {
  const ctx = pageContext([pageCall('drift.html', 'preview_page'), { text: '歇' }]);
  write(ctx.root, 'drift.html', 'old');
  await runGoal(ctx, { maxTurns: 1 });
  ctx.goal = ctx.store.load(ctx.session.id).goal;
  write(ctx.root, 'drift.html', 'updated version');
  ctx.api = fakeApi(claimPage);
  assert.notEqual(await runGoal(ctx, { maxTurns: 1 }), 'achieved');
});

test('同一句新目标重新发验收提示', async () => {
  const { slash } = await import('../src/cli.js');
  const ctx = ctxWith([]);
  await slash(ctx, '/goal 继续做页面');
  await slash(ctx, '/goal 继续做页面');
  assert.equal(ctx.messages.filter(m => /开工之前先判断/.test(m.content)).length, 2);
});

for (const criteria of ['0 条报错', '页面报错 0 条', '0 报错']) test(`${criteria} 不能用未知计数或旧版亮度格证明`, () => {
  const previews = [{ grid: true, frames: 1 }, { grid: true, errors: null }];
  assert.equal(harnessSaw({ criteria }, { previews }).ok, false);
});

test('主产物无图时不把导航截图当成果', async () => {
  const ctx = pageContext([pageCall('drift.html'), pageCall('nav.html', 'preview_page'), ...claimPage]);
  ctx.local.checkPage = async () => ({ content: 'DRIFT_INTERACTION_RESULT', summary: '完成', errorCount: 0 });
  await runGoal(ctx, { maxTurns: 1 });
  assert.doesNotMatch(JSON.stringify(ctx.api.requests.at(-1).messages.at(-1)), /image_url/);
});

for (const output of ['# tests 0\n# pass 0', 'ℹ tests 2\nℹ pass 0\nℹ skipped 2', 'Tests run: 4, Failures: 0, Errors: 0, Skipped: 4', '=== 4 skipped in 0.1s ===', 'ok  foo [no tests to run]']) {
  test(`退出码 0 但没有运行测试不能判定成功 ${output}`, () => {
    assert.equal(observedCommand(testLine, [{ line: testLine, exitCode: 0, output }]), false);
  });
}

test('错误 cwd 的 npm test 不算通过根目录验证', () => {
  assert.equal(observedCommand('npm test', [{ line: 'npm test', cwd: 'demo', exitCode: 0 }]), false);
});

test('验收只写页面时，收尾自动测试失败仍然不能放行', async () => {
  const ctx = pageContext([{ calls: [{ name: 'write_file', args: { path: 'a.test.js', content: '0' } }] },
    pageCall('drift.html', 'preview_page'), achieved('0 报错'), { text: '好了' }, { text: '完' }, VERIFIED]);
  ctx.local.sandbox = { kind: 'fake' };
  ctx.local.commitShell = async () => ({ output: 'CHECK_FAILED', exitCode: 1 });
  assert.notEqual(await runGoal(ctx, { maxTurns: 1 }), 'achieved');
});

test('核验不能用被改写的引用图片', async () => {
  const ctx = pageContext([pageCall('drift.html', 'preview_page'), ...claimPage]);
  await runGoal(ctx, { maxTurns: 1, onTurn() {
    const ref = ctx.goal.observed.previews[0].ref;
    write(ctx.store.blobDir(ctx.session.id), ref.blob, 'modified');
  } });
  assert.doesNotMatch(JSON.stringify(ctx.api.requests.at(-1).messages.at(-1)), /image_url/);
});

test('目标无法获得回合锁，不写入任何目标进展', async () => {
  const ctx = ctxWith([]);
  ctx.store.lockTurn = () => ({ busy: { who: 'other', pid: 42 } });
  await runGoal(ctx, { maxTurns: 1 }).catch(() => {});
  assert.equal(ctx.store.load(ctx.session.id).goal, null);
});

test('确有检查结果时允许用 check_page 作为验收依据', async () => {
  const ctx = pageContext([pageCall('drift.html'), ...claimPage]);
  ctx.goal.criteria = '用 preview_page / check_page 真实加载、按键驾驶并通过脚本断言以上状态、检查截图';
  assert.equal(await runGoal(ctx, { maxTurns: 1 }), 'achieved');
});

test('只写 check_page 但仅预览过，不能判定交互检查已执行', () => {
  assert.equal(harnessSaw({ criteria: '用 check_page 完成交互验证' },
    { previews: [{ tool: 'preview_page', result: '页面预览' }] }).ok, false);
});

test('申请核对后不再下发 goal_update', async () => {
  const ctx = pageContext([pageCall('drift.html'), ...claimPage]);
  await runGoal(ctx, { maxTurns: 1 });
  assert.equal(ctx.api.requests.at(-2).tools.some(t => t.function.name === 'goal_update'), false);
});

test('核验材料保留点名测试的最新结果，不被收尾的辅助命令挤走', async () => {
  const { verificationMaterial } = await import('../src/goal.js');
  const commands = [{ line: testLine, exitCode: 1, output: 'OLD_FAILURE' },
    { line: testLine, exitCode: 0, output: 'REAL_SUCCESS' },
    ...Array.from({ length: 10 }, (_, i) => ({ line: 'ls ' + i, exitCode: 0 }))];
  const text = verificationMaterial({ text: '测试', criteria: testLine, observed: { commands } }, []);
  assert.match(text, /REAL_SUCCESS/);
  assert.doesNotMatch(text, /OLD_FAILURE/);
});

test('满额时新出现的页面错误不能被较早的高分截图淘汰', async () => {
  const { observePage } = await import('../src/goal-proof.js');
  const ctx = { goal: newGoal('制作一个游戏') };
  ctx.goal.criteria = '0 报错';
  for (let i = 0; i < 12; i++) observePage(ctx, 'check_page', {path:'play.html'}, {content:'checked',errorCount:0});
  observePage(ctx, 'preview_page', {path:'play.html'}, {content:'error',errorCount:1});
  assert.equal(harnessSaw(ctx.goal, ctx.goal.observed).ok, false);
});

test('点名中文文件时，导航页不能证明主页面通过', () => {
  assert.equal(harnessSaw({ text: '请检查 车库/漂移.html', criteria:'0 报错' },
    { previews: [{path:'index.html', errors:0}] }).ok, false);
});

test('显式子目录的命令必须在该目录执行', () => {
  const criteria = 'cd app && npm test';
  assert.equal(observedCommand(criteria, [{line:'npm test', cwd:'app', exitCode:0}]), true);
  assert.equal(observedCommand(criteria, [{line:'npm test', cwd:'.', exitCode:0}]), false);
  assert.equal(observedCommand(criteria, [{line:criteria, cwd:'.', exitCode:0}]), true);
});

test('测试汇总混有空测试包或 0 skipped 时，不把通过的套件误判为全跳过', () => {
  for (const output of ['Tests run: 0, Skipped: 0\nTests run: 5, Skipped: 1',
    'ok  foo [no tests to run]\nok  bar 0.12s', 'Tests: 0 skipped, 3 passed, 3 total',
    'running 0 tests\nrunning 3 tests\ntest result: ok. 3 passed; 0 failed;']) {
    assert.ok(observedCommand('npm test', [{line:'npm test',exitCode:0,output}]), output);
  }
});

test('工作区其他目录中的同名 HTML 不能代替目标文件', () => {
  const goal = { text: '验证 index.html', criteria: '0 报错' };
  assert.equal(harnessSaw(goal, { previews: [{ path: 'other/index.html', errors: 0 }] }).ok, false);
});

test('本地目录预览按 index.html 跟踪，修改对应文件会使证据失效', async () => {
  const { observePage, changedArtifact } = await import('../src/goal-proof.js');
  const ctx = ctxWith([]);
  ctx.goal.text = '验证 game/index.html';
  ctx.goal.criteria = '0 报错';
  write(ctx.root, 'game/index.html', 'ok');
  observePage(ctx, 'preview_page', { path: './game/' }, { content: 'ok', errorCount: 0 });
  assert.ok(harnessSaw(ctx.goal, ctx.goal.observed).ok);
  changedArtifact(ctx, 'game/index.html');
  assert.equal(ctx.goal.observed.previews.length, 0);
});

test('中文操作说明与英文文件名紧邻时可以识别目标文件', () => {
  assert.ok(harnessSaw({ text: '请完成drift.html', criteria: '0 报错' },
    { previews: [{ path: 'drift.html', errors: 0 }] }).ok);
});

test('程序名含中文时也要看到同名程序确实运行', () => {
  const goal = { criteria: '运行 node 检查.js' };
  assert.equal(harnessSaw(goal, { commands: [{ line: 'node fake.js', exitCode: 0 }] }).ok, false);
  assert.ok(harnessSaw(goal, { commands: [{ line: 'node 检查.js', exitCode: 0 }] }).ok);
});

test('明确显示接续和同文新建的区别', async () => {
  const { slash } = await import('../src/cli.js');
  const ctx = pageContext([]);
  await slash(ctx, '/goal continue');
  await slash(ctx, '/goal ' + ctx.goal.text);
  assert.match(ctx.ui.text(), /接续目标[\s\S]*新建目标.*不沿用/);
});
