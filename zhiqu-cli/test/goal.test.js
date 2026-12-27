// goal 模式：模型没宣告就不许停；宣告达成要附证据、还要过独立核对；卡住就停；轮数有上限；状态记进会话。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { archiveTurn, runGoal, systemText, toolset } from '../src/agent.js';
import { applyGoalUpdate, canClaimAchieved, newGoal, parseVerdict } from '../src/goal.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

function ctxWith(replies, goalText = '做一个能跑的贪吃蛇并验证') {
  const root = tmpdir();
  const store = new SessionStore(root);
  const ctx = {
    ui: fakeUi(), api: fakeApi(replies), root, mode: 'auto', maxRounds: 10, local: new LocalTools({ root }), store,
    session: store.create(), messages: [], allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 },
    changedFiles: new Set(), system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: 'm', effectiveContextWindow: 64000 }, goal: sawSnake(newGoal(goalText)),
  };
  return ctx;
}
const userTexts = (ctx) => ctx.messages.filter((m) => m.role === 'user').map((m) => m.content);
// 第二百一十轮（M4）起「跑了 node snake.js」要 harness 真见过：样本里先真跑一次（goal.observed 由 harness 记）
const ACHIEVED = { calls: [{ name: 'goal_update', args: { status: 'achieved', summary: '做完了', evidence: '跑了 node snake.js，输出 ok' } }] };
/** 新目标开始时 harness 已经见过 node snake.js 退出码 0（流程类判据不关心证据怎么来的） */
const sawSnake = (goal) => Object.assign(goal, { observed: { commands: [{ line: 'node snake.js', exitCode: 0 }], previews: [] } });
const VERIFIED = { text: '{"achieved": true, "missing": ""}' };

test('目标置顶进系统提示；goal_update 只在有进行中的目标时下发', () => {
  const ctx = ctxWith([]);
  const sys = systemText(ctx);
  assert.ok(sys.indexOf('## 当前目标（最高优先级）') > 0 && sys.indexOf('## 当前目标') < sys.indexOf('## 环境'), '目标要排在环境说明之前');
  assert.ok(toolset(ctx).some((t) => t.schema.function.name === 'goal_update'));
  ctx.goal.status = 'achieved';
  assert.ok(!toolset(ctx).some((t) => t.schema.function.name === 'goal_update'));
  assert.ok(!systemText(ctx).includes('## 当前目标'));
});

test('模型想收尾但没宣告：自动让它接着做；宣告达成 + 核对通过才停', async () => {
  const ctx = ctxWith([{ text: '接下来你可以自己运行一下。' }, ACHIEVED, { text: '做完了，snake.js 可以玩了。' }, VERIFIED]);
  const outcome = await runGoal(ctx);
  assert.equal(outcome, 'achieved');
  // 验收标准那段（第二百九十轮：现在开工前就会说一次）会占掉前面一条 —— 按内容断言，不按下标
  assert.ok(userTexts(ctx).some((t) => /目标还没有宣告完成/.test(t)), '没有告诉它接着做：' + JSON.stringify(userTexts(ctx)));
  const verify = ctx.api.requests.at(-1);
  assert.equal(verify.tools.length, 0, '核对不带工具');
  assert.match(verify.messages[1].content, /跑了 node snake\.js，输出 ok/);
  assert.equal(ctx.store.load(ctx.session.id).goal.status, 'achieved', '状态要记进会话');
});

test('宣告达成不附证据：拒绝，状态不变，继续做', () => {
  const g = newGoal('x');
  assert.match(applyGoalUpdate(g, { status: 'achieved', summary: '好了' }), /必须附上证据/);
  assert.equal(g.status, 'active');
  assert.match(applyGoalUpdate(g, { status: 'blocked', summary: '卡了' }), /必须写清楚 blocker/);
  assert.equal(g.status, 'active');
});

test('核对员不认：带着缺口继续，下一次宣告并核对通过才算', async () => {
  const ctx = ctxWith([ACHIEVED, { text: '好了' }, { text: '{"achieved": false, "missing": "没有真的跑过测试"}' },
    ACHIEVED, { text: '这次真好了' }, VERIFIED]);
  assert.equal(await runGoal(ctx), 'achieved');
  assert.ok(userTexts(ctx).some((t) => /核对没通过：没有真的跑过测试/.test(t)));
  assert.equal(ctx.goal.verifyFailures, 1);
});

test('卡住：宣告 blocked 就停，说出卡在哪', async () => {
  const ctx = ctxWith([{ calls: [{ name: 'goal_update', args: { status: 'blocked', summary: '缺信息', blocker: '需要你给出 API Key' } }] }, { text: '需要你给 Key' }]);
  assert.equal(await runGoal(ctx), 'blocked');
  assert.match(ctx.ui.text(), /卡住了：需要你给出 API Key/);
});

test('一直不宣告：到轮数上限就停，并说怎么接着追', { timeout: 10_000 }, async () => {
  const ctx = ctxWith([{ text: '还在做' }]);
  assert.equal(await runGoal(ctx, { maxTurns: 3 }), 'exhausted');
  assert.equal(ctx.goal.turns, 3);
  assert.match(ctx.ui.text(), /\/goal continue/);
});

test('被打断：马上停，返回 aborted', async () => {
  const ctx = ctxWith([{ text: '还在做' }]);
  const c = new AbortController();
  c.abort();
  assert.equal(await runGoal(ctx, { signal: c.signal }), 'aborted');
});

test('核对员的回答解析：夹在文字里的 JSON 也认；解析不了按没核对上算', () => {
  assert.deepEqual(parseVerdict('结论：{"achieved": true, "missing": ""} 完'), { achieved: true, missing: '' });
  assert.equal(parseVerdict('我觉得可以').achieved, false);
  assert.equal(parseVerdict('{"achieved": "yes"}').achieved, false, '只认布尔 true');
});

test('只有形容词的验收标准不能判达成；跑了 node 或写了退出码可以', async () => {
  assert.equal(canClaimAchieved({ criteria: '画面要立体，细节要丰富', evidence: '我觉得好看' }), false);
  assert.equal(canClaimAchieved({ criteria: '', evidence: '跑了 node snake.js，输出 ok' }), true);
  assert.equal(canClaimAchieved({ criteria: 'node --test test/a.test.js 退出码 0', evidence: '好看' }), true);
  const ctx = ctxWith([
    { calls: [{ name: 'goal_update', args: { status: 'progress', criteria: '画面要立体，细节要丰富' } }] },
    { calls: [{ name: 'goal_update', args: { status: 'achieved', summary: '好了', evidence: '看起来立体了' } }] },
    { text: '好了' },
    VERIFIED,
  ]);
  assert.equal(await runGoal(ctx), 'blocked');
  assert.match(ctx.ui.text(), /没有可执行的检查/);
});

test('没有可执行检查、又有人能答：问一次，把最后一张预览指给人；写出能核对的标准才继续', async () => {
  const ctx = ctxWith([
    { calls: [{ name: 'goal_update', args: { status: 'progress', criteria: '画面要立体，细节要丰富' } }] },
    { calls: [{ name: 'goal_update', args: { status: 'achieved', summary: '好了', evidence: '看起来立体了' } }] },
    { text: '好了' },
    VERIFIED,
    // 第二百一十轮（M4）起要 harness 真见过：照用户写下的标准真跑一次再宣告
    { calls: [{ name: 'run_command', args: { command: 'node', args: ['--test', 'test/view.test.js'] } }] },
    { calls: [{ name: 'goal_update', args: { status: 'achieved', summary: '测过了', evidence: 'node --test test/view.test.js 退出码 0' } }] },
    { text: '测过了' },
    VERIFIED,
  ]);
  ctx.local = new LocalTools({ root: ctx.root, commands: ['node'] });
  write(ctx.root, 'test/view.test.js', "require('node:test')('ok', () => {});\n");
  ctx.messages.push({ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,aaaa' } }] });
  ctx.goal.observed.previews.push({ tool: 'preview_page', path: 'index.html',
    ref: ctx.store.externalize(ctx.session.id, ctx.messages.at(-1)).content[0] });
  const asked = [];
  ctx.decide = async (questions) => {
    asked.push(questions[0].question);
    return { cancelled: false, answers: [{ questionId: 'q1', optionId: '__other__', otherText: 'node --test test/view.test.js 退出码 0' }] };
  };
  assert.equal(await runGoal(ctx), 'achieved');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /最后一张预览/);
  assert.match(ctx.goal.criteria, /node --test/);
});

test('goal 推的每一轮（开头、没宣告就想停、核对没过）在会话记录里都标成 goal —— /resume 回放时不冒充用户说的话', async () => {
  const ctx = ctxWith([{ text: '先这样。' }, ACHIEVED, { text: '好了' }, { text: '{"achieved": false, "missing": "没跑测试"}' },
    ACHIEVED, { text: '跑过了' }, VERIFIED]);
  await runGoal(ctx);
  const fs = await import('node:fs');
  const entries = fs.readFileSync(ctx.store.file(ctx.session.id), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    .filter((e) => e.type === 'message' && e.message.role === 'user');
  assert.ok(entries.length >= 3, `goal 至少推了三轮：${entries.length}`);
  for (const e of entries) assert.equal(e.origin, 'goal', `没标成 goal：${e.message.content.slice(0, 30)}`);
  const { replayTranscript } = await import('../src/replay.js');
  const ui = fakeUi();
  assert.equal(replayTranscript(ui, ctx.store.transcript(ctx.session.id)), 0, ui.text());
});

test('上一句被打断没存档：它的步骤不挂到目标第一轮的存档上（目标的每一轮 runTurn 不替它清，runGoal 开头清）', async () => {
  const ctx = ctxWith([ACHIEVED, { text: '做完了' }, VERIFIED]);
  ctx.archiveSteps = [{ id: 'old', kind: 'run', title: '上一句被打断的那一步', status: 'ok' }];
  await runGoal(ctx, { onTurn: (text, result) => archiveTurn(ctx, text, result) });
  await ctx.archiveChain;
  const archived = ctx.api.posts.filter((p) => p.pathname.endsWith('/messages'));
  assert.ok(archived.length >= 1, '前提：目标那一轮存过档');
  assert.ok(!JSON.stringify(archived).includes('上一句被打断的那一步'), JSON.stringify(archived));
});

test('无对话历史的续接仍告诉执行者上次缺口，核对通过后清除', async () => {
  const ctx = ctxWith([ACHIEVED, { text: '好' }, { text: '{"achieved":false,"missing":"缺少撞墙后的状态"}' }]);
  await runGoal(ctx, { maxTurns: 1 });
  ctx.goal = ctx.store.load(ctx.session.id).goal;
  ctx.messages = [];
  ctx.api = fakeApi([ACHIEVED, { text: '已补测' }, VERIFIED]);
  const result = await runGoal(ctx, { maxTurns: 1 });
  assert.match(JSON.stringify(ctx.api.requests[0].messages), /缺少撞墙后的状态/);
  assert.equal(result, 'achieved');
  assert.ok(!ctx.store.load(ctx.session.id).goal.lastMissing);
});

test('已核实的成功有时间标记，旧会话的历史达成记录保留并提示核实状态不明', async () => {
  const { slash } = await import('../src/cli.js');
  const ctx = ctxWith([ACHIEVED, { text: '好了' }, VERIFIED]);
  await runGoal(ctx, { maxTurns: 1 });
  assert.ok(Date.parse(ctx.store.load(ctx.session.id).goal.verifiedAt));
  delete ctx.goal.verifiedAt;
  await slash(ctx, '/goal');
  assert.match(ctx.ui.text(), /旧记录.*无法确认核对结果/);
  assert.equal(ctx.goal.status, 'achieved');
});

test('连续撞上输出上限且没有正文时改变续写指引并有界停下',async()=>{
  const ctx=ctxWith([{text:'',finishReason:'length'}]);
  const result=await runGoal(ctx,{maxTurns:2});
  assert.equal(result,'blocked');
  assert.equal(ctx.api.requests.length,3);
  assert.match(JSON.stringify(ctx.api.requests[1].messages),/没有正文.*最小/);
  assert.match(ctx.store.load(ctx.session.id).goal.blocker,/输出上限/);
});
