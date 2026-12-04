// 第二百四十轮：前台跑着的 shell 按 Ctrl+B 转到后台。进程不重起、不杀，之后的输出和退出码记在后台那一份，
// 前台立刻回「已转到后台」。真进程。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from '../src/tools/exec.js';
import { ShellJobs } from '../src/tools/jobs.js';
import { LocalTools } from '../src/tools/local.js';
import { detectSandbox } from '../src/tools/sandbox.js';
import { tmpdir } from './helpers.js';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('转到后台：前台马上回，进程还在跑，后面的输出和退出码进后台那一份', async () => {
  const jobs = new ShellJobs();
  const control = {};
  let pid = null;
  let ready;
  const output = new Promise((r) => { ready = r; });
  const running = runProcess({ binary: '/bin/sh', args: ['-c', 'echo 前面; sleep 0.6; echo 后面; exit 4'], cwd: tmpdir(), env: { PATH: process.env.PATH }, timeoutMs: 300, control, onOutput: () => ready() });
  await output;
  const handed = control.detach((o) => { pid = o.child.pid; return jobs.adopt({ ...o, command: 'demo' }); });
  assert.equal(handed.id, 'job-1');
  const r = await running;
  assert.equal(r.detached, true);
  assert.equal(r.jobId, 'job-1');
  assert.match(r.output, /前面/);
  assert.ok(alive(pid), '转到后台的进程被杀了');
  // 前台的超时是 300ms：转过去之后不该再按它杀
  const snap = await jobs.read('job-1', { waitMs: 3000 });
  assert.equal(snap.running, false);
  assert.equal(snap.exitCode, 4, '退出码没记到后台那一份（或者被前台的超时杀了）');
  assert.match(snap.output, /前面[\s\S]*后面/, '转之前的输出和之后的输出都要在');
  assert.equal(control.detach, null, '结束之后不能再转');
});

test('后台满了就不转：前台照旧跑完', async () => {
  const jobs = new ShellJobs({ maxJobs: 0 });
  const control = {};
  const running = runProcess({ binary: '/bin/sh', args: ['-c', 'sleep 0.2; echo 完'], cwd: tmpdir(), env: { PATH: process.env.PATH }, timeoutMs: 5000, control });
  const handed = control.detach((o) => jobs.adopt({ ...o, command: 'demo' }));
  assert.ok(handed.error, '满了还说转过去了');
  const r = await running;
  assert.notEqual(r.detached, true);
  assert.equal(r.exitCode, 0);
  assert.match(r.output, /完/);
});

test('主进程已经退出、子进程还持着管道时不能转后台', async () => {
  const jobs = new ShellJobs();
  const control = {};
  let pid;
  const running = runProcess({ binary: '/bin/sh', args: ['-c', 'sleep 5 & echo $$; exit 7'], cwd: tmpdir(), timeoutMs: 5000, control,
    onOutput: (s) => { pid = Number(s.trim()); } });
  for (let i = 0; i < 100 && (!pid || alive(pid)); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(pid && !alive(pid), '对照：主进程应该已经退出');
  const handed = control.detach((o) => jobs.adopt({ ...o, command: '已退出的主进程' }));
  if (handed.id) await jobs.stop(handed.id);
  const r = await running;
  assert.ok(handed.error, '主进程已经退出，仍然说转到了后台');
  assert.notEqual(r.detached, true);
  assert.equal(r.exitCode, 7);
  assert.equal(jobs.list().length, 0);
});

test('转后台保留前面分开收集的 stderr', async () => {
  const jobs = new ShellJobs();
  const control = {};
  const running = runProcess({ binary: '/bin/sh', args: ['-c', 'echo 标准输出; echo 错误输出 >&2; sleep 0.4; echo 后面 >&2'], cwd: tmpdir(), timeoutMs: 5000, separateStderr: true, control });
  await new Promise((r) => setTimeout(r, 100));
  const handed = control.detach((o) => jobs.adopt({ ...o, command: '输出' }));
  const r = await running;
  const snap = await jobs.read(handed.id, { waitMs: 3000 });
  assert.match(r.stderr, /错误输出/, '前台结果丢了转之前的 stderr');
  assert.match(snap.output, /标准输出/);
  assert.match(snap.output, /错误输出/, '后台结果丢了转之前的 stderr');
  assert.match(snap.output, /后面/);
});

test('转之前的输出已截断时仍说明省略，中文切口不乱码', async () => {
  const jobs = new ShellJobs();
  const control = {};
  let ready;
  const output = new Promise((r) => { ready = r; });
  const running = runProcess({ binary: process.execPath, args: ['-e', "process.stdout.write('中'.repeat(1000)); setTimeout(() => process.stdout.write('尾'), 400)"], cwd: tmpdir(), timeoutMs: 5000, outputLimit: 1000, control, onOutput: () => ready() });
  await output;
  const handed = control.detach((o) => jobs.adopt({ ...o, command: '长输出' }));
  const r = await running;
  const snap = await jobs.read(handed.id, { waitMs: 3000 });
  for (const text of [r.output, snap.output]) {
    assert.match(text, /中间省略了 \d+ 字节/, '截断的输出悄悄拼在了一起');
    assert.ok(!text.includes('�'), '中文切口出现乱码');
  }
  assert.match(snap.output, /尾$/);
});

test('转后台之后前台 abort 不杀它，临时目录由后台结束时清理', async () => {
  const jobs = new ShellJobs();
  const control = {};
  const abort = new AbortController();
  const cleanupDir = path.join(tmpdir(), 'launch');
  fs.mkdirSync(cleanupDir);
  const running = runProcess({ binary: '/bin/sh', args: ['-c', 'sleep 0.4; echo 完成'], cwd: tmpdir(), timeoutMs: 5000, cleanupDir, signal: abort.signal, control });
  const handed = control.detach((o) => jobs.adopt({ ...o, command: '清理' }));
  await running;
  assert.equal(fs.existsSync(cleanupDir), true, '转后台时提前删了仍在使用的临时目录');
  abort.abort();
  const snap = await jobs.read(handed.id, { waitMs: 3000 });
  assert.equal(snap.exitCode, 0, '前台 abort 杀了后台进程');
  assert.match(snap.output, /完成/);
  assert.equal(fs.existsSync(cleanupDir), false, '后台结束后没有清理临时目录');
});

const box = detectSandbox();
test('LocalTools.commitShell：background() 之后回给模型的是「已转到后台、编号、用 shell_output」', { skip: box ? false : '这台机器没有系统沙箱' }, async () => {
  const root = tmpdir();
  const local = new LocalTools({ root, sandbox: box });
  const prep = local.prepareShell({ command: 'echo 开始; sleep 2; echo 结束' });
  const control = {};
  let ready;
  const output = new Promise((r) => { ready = r; });
  const running = local.commitShell(prep, { control, onOutput: () => ready() });
  await output;
  assert.equal(typeof control.background, 'function');
  control.background();
  const r = await running;
  assert.equal(r.detached, true);
  assert.match(r.content, /Ctrl\+B/);
  assert.match(r.content, /job-1/);
  assert.match(r.content, /shell_output/);
  assert.equal(local.jobs.list()[0].running, true, '后台列表里没有它，或者它已经被停了');
  await local.jobs.stop('job-1');
});
