// 不走真实模型。用 CLI 子进程锁定 CI 看到的状态，并验证真正跨进程的续接。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSandbox } from '../src/tools/sandbox.js';
import { SessionStore } from '../src/session.js';
import { fakeServer, runZhiqu, tmpdir, write } from './helpers.js';

const apply = { calls: [{ name: 'goal_update', args: { status: 'achieved', summary: '已检查', evidence: 'node --test sample.test.js 退出码 0' } }] };
const done = { text: '已交付' };
const pass = { streamText: true, text: '{"achieved":true,"missing":""}' };
const fail = { streamText: true, text: '{"achieved":false,"missing":"缺少交互测试"}' };
const stop = { calls: [{ name: 'goal_update', args: { status: 'blocked', summary: '停止', blocker: '意外多跑了一轮' } }] };
const start = { calls: [{ name: 'goal_update', args: { status: 'progress', summary: '准备', criteria: 'node --test sample.test.js 退出码 0' } }] };

test('无人值守：两次不可读返回 2，保留产物，重新启动后按原标准核实才返回 0', async t => {
  const root = tmpdir();
  write(root, 'sample.test.js', "require('node:test')('sample', () => {});");
  const run = detectSandbox()
    ? { name: 'shell', args: { command: 'node --test sample.test.js' } }
    : { name: 'run_command', args: { command: 'node', args: ['--test', 'sample.test.js'] } };
  const { url, seen } = await fakeServer(t, [start, { calls: [run] }, apply, done, done, done, stop, done]);
  const r = await runZhiqu('--goal', ['验证示例', '--mode', 'auto'], { root, url });
  const store = new SessionStore(root);
  const id = store.last().id;
  assert.equal(r.code, 2, r.stdout + r.stderr);
  const goal = store.load(id).goal;
  assert.equal(goal.status, 'blocked');
  assert.match(goal.blocker, /未核实/);
  assert.equal(goal.verifyFailures, 0);
  assert.equal(seen.filter(s => !s.tools.length).length, 2);
  const retry = await fakeServer(t, [apply, done, pass, stop, done]);
  const result = await runZhiqu('--resume', [id, '--goal', 'continue', '--mode', 'auto'], { url: retry.url, root, home: r.home });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(store.load(id).goal.status, 'achieved');
  assert.equal(store.load(id).goal.text, '验证示例');
  assert.match(JSON.stringify(retry.seen.at(-1).messages), /验收标准.*sample.test.js/);
});

test('无人值守：核验达到三次否决时停止，退出码不是成功', async t => {
  const { url, seen } = await fakeServer(t, [...Array(4).fill([apply, done, fail]).flat(), stop, done]);
  const r = await runZhiqu('--goal', ['核验交互', '--mode', 'auto'], { url });
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(seen.filter(s => !s.tools.length).length, 3);
  const store = new SessionStore(r.root);
  assert.match(store.load(store.last().id).goal.blocker, /缺少交互测试/);
});
