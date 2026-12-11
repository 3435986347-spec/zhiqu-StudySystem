// 第二百八十四轮修的那些事：缓存前缀那条不变式 + 安全边界。
//
// 判据分两半：
//   **缓存前缀**：目标里会变的部分（验收标准）不许进系统提示 —— 改一个字，前面所有轮次的缓存全废；
//     改过的历史要落记录（不然 catchUp 整份重读会把改写回滚）；空的 assistant 消息不进历史。
//   **安全边界**：没有系统沙箱时不放开行内代码；Windows 子进程不继承真的家目录；
//     .git / .zhiqu 逐段保护；bwrap 下 local 的说法要诚实；存档里的回答文本要脱敏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recordGoal, runTurn, systemText } from '../src/agent.js';
import { applyGoalUpdate, goalBlock, goalCriteriaNote, newGoal } from '../src/goal.js';
import { childEnv } from '../src/tools/exec.js';
import { LocalTools } from '../src/tools/local.js';
import { describeBoundary } from '../src/tools/sandbox.js';
import { SessionStore } from '../src/session.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

function ctxWith(replies, extra = {}) {
  const root = tmpdir();
  const store = new SessionStore(root);
  return {
    ui: fakeUi([]), api: fakeApi(replies), root, mode: 'auto', maxRounds: 10,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 },
    changedFiles: new Set(), system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: 'm', effectiveContextWindow: 64_000 },
    goal: newGoal('做一个能跑的贪吃蛇并验证'), ...extra,
  };
}

// ── 缓存前缀 ────────────────────────────────────────────────────────────

test('验收标准变了：系统提示逐字节不变（缓存前缀保住）', () => {
  const ctx = ctxWith([]);
  const before = systemText(ctx);
  applyGoalUpdate(ctx.goal, { status: 'progress', summary: '定了标准', criteria: '六幕都能滚动切换；手机 390px 不横滚' });
  assert.equal(systemText(ctx), before, '验收标准进了系统提示 = 缓存前缀被废掉');
});

test('验收标准在系统提示之外，在消息里（模型照样看得到）', () => {
  const ctx = ctxWith([]);
  applyGoalUpdate(ctx.goal, { status: 'progress', summary: '定了标准', criteria: '六幕都能滚动切换' });
  const note = goalCriteriaNote(ctx.goal, { canAsk: true });
  assert.match(note, /验收标准（已经定下，照它做、照它验证，不要再问）：六幕都能滚动切换/);
  assert.ok(!systemText(ctx).includes('验收标准（已经定下'), '验收标准不许进系统提示');
});

test('目标那块：不变的部分（目标那句话、怎么停）在系统提示里', () => {
  const ctx = ctxWith([]);
  const sys = systemText(ctx);
  assert.match(sys, /## 当前目标（最高优先级）/);
  assert.match(sys, /做一个能跑的贪吃蛇并验证/);
  assert.match(goalBlock(ctx.goal, { canAsk: true }), /goal_update/);
});

const criteriaCount = (ctx) => ctx.messages.filter((m) => typeof m.content === 'string' && m.content.includes('验收标准（已经定下')).length;

test('验收标准只说一遍：连续两轮也不重复追加（第二百九十轮）', async () => {
  const ctx = ctxWith([{ text: '好' }, { text: '还是好' }]);
  applyGoalUpdate(ctx.goal, { status: 'progress', summary: '定了标准', criteria: '六幕都能滚动切换' });
  recordGoal(ctx);
  assert.equal(criteriaCount(ctx), 1, '定标准时没说要紧');
  await runTurn(ctx, '看看');
  assert.equal(criteriaCount(ctx), 1, '第一轮又追加了一条一样的验收标准');
  await runTurn(ctx, '接着看');
  assert.equal(criteriaCount(ctx), 1, '第二轮又追加了一条一样的验收标准');
});

test('压缩掉的验收标准会补发（/resume 接过一段压缩过的会话；第二百九十轮）', async () => {
  const ctx = ctxWith([{ text: '好' }]);
  applyGoalUpdate(ctx.goal, { status: 'progress', summary: '定了标准', criteria: '六幕都能滚动切换' });
  recordGoal(ctx);
  // 压缩：验收标准那条不在历史里了；/resume 之后 goalSaidNote 也没有了（状态没存进会话记录）
  ctx.messages = ctx.messages.filter((m) => !String(m.content || '').includes('验收标准（已经定下'));
  ctx.goalSaidNote = undefined;
  await runTurn(ctx, '接着做');
  assert.equal(criteriaCount(ctx), 1, '压缩掉的验收标准没有补发，模型这一轮看不到验收标准');
});

test('第二次空回复：空的 assistant 消息不进历史、也不进会话记录', async () => {
  const ctx = ctxWith([{ text: '' }, { text: '   ' }, { text: '好了' }]);
  await runTurn(ctx, '看看');
  const empties = ctx.messages.filter((m) => m.role === 'assistant' && !String(m.content || '').trim() && !m.tool_calls);
  assert.equal(empties.length, 0, '空的 assistant 消息进了历史');
  const file = fs.readFileSync(ctx.store.file(ctx.session.id), 'utf8');
  assert.ok(!file.includes('"content":""'), '空的 assistant 消息进了会话记录');
});

// ── 安全边界 ────────────────────────────────────────────────────────────

test('没有系统沙箱：行内代码不放（那是唯一真正的安全判定）；有沙箱才放', () => {
  const root = tmpdir();
  const plain = new LocalTools({ root });
  const sandboxed = new LocalTools({ root, sandbox: { kind: 'seatbelt' } });
  assert.match(plain.prepareRun({ command: 'node', args: ['-e', 'console.log(1)'] }).error || '', /不接受行内代码参数/,
    '没有沙箱却放开了行内代码 —— 参数检查看不到代码字符串里的路径（~/.ssh、~/.aws…）');
  assert.equal(sandboxed.prepareRun({ command: 'node', args: ['-e', 'console.log(1)'] }).error, undefined, '有沙箱时行内代码照旧放开');
});

test('Windows 子进程：USERPROFILE 指向自己的空目录，不是真的家目录', () => {
  const env = childEnv('/usr/bin/node', '/tmp/x', 'win32');
  assert.ok(env.USERPROFILE && env.USERPROFILE !== process.env.USERPROFILE, 'USERPROFILE 还是真的家目录');
  assert.ok(env.USERPROFILE.includes('zhiqu-home'), 'USERPROFILE 没指向私有目录：' + env.USERPROFILE);
});

test('.git / .zhiqu 逐段保护：嵌套仓库里的钩子也碰不得', () => {
  const root = tmpdir();
  const t = new LocalTools({ root });
  write(root, 'sub/.git/hooks/pre-commit', '#!/bin/sh\n');
  const r = t.changeTarget('sub/.git/hooks/pre-commit');
  assert.ok(r.error, '嵌套仓库的钩子竟然能改');
  assert.match(r.error, /\.git/);
});

test('bwrap 下 local 这一档：说法是「等于能联网」，不是骗模型', () => {
  const bwrap = describeBoundary({ policy: 'workspace-write', network: 'local', kind: 'bwrap' });
  assert.match(bwrap, /等于能联网/, bwrap);
  const seatbelt = describeBoundary({ policy: 'workspace-write', network: 'local', kind: 'seatbelt' });
  assert.match(seatbelt, /只能连本机/, seatbelt);
});
