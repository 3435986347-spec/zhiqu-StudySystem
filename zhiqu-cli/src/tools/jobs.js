// 后台命令（第一百一十二轮，Codex 同级第 5 步）：shell 的 background: true、shell_output、shell_stop、/ps、/stop。
//
// 命令行这里自己起进程；网页是后端起的（WorkspaceExecutor.Background），两边给模型的说法都走 describeJob。
//   - 输出只留最后 KEEP_BYTES：dev server 跑一天，日志不能把内存吃光。丢了多少要说出来。
//   - 进程组：detached + 杀负的 pid。npm run dev 下面还有一层，只杀 npm 的话下面的接着占端口。
//   - unref：不然命令行答完了也退不出去。退出时全部收掉（process 'exit'），不留在用户电脑上。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monotonic } from '../clock.js';
import { childEnv } from './exec.js';
import { looksBlocked } from './sandbox.js';

export const MAX_JOBS = 8;
export const KEEP_BYTES = 1024 * 1024;
export const READ_BYTES = 64 * 1024;
export const MAX_WAIT_SECONDS = 60;
export const START_WAIT_MS = 1500;

/** 给模型和用户看的一段：状态 + 新输出 + 丢了 / 还有多少 */
export function describeJob(snap, { boundary = '' } = {}) {
  const secs = Math.round((snap.millis || 0) / 1000);
  const head = snap.running ? `${snap.id}：还在跑（已 ${secs} 秒）` : `${snap.id}：已结束，退出码 ${snap.exitCode}（跑了 ${secs} 秒）`;
  const parts = [head];
  if (snap.skipped) parts.push(`【前面有 ${snap.skipped} 字节输出太早，已经丢了】`);
  parts.push(snap.output || (snap.running ? '（这段时间没有新输出）' : '（没有新输出）'));
  if (snap.more) parts.push(`【后面还有 ${snap.more} 字节，再调一次 shell_output 接着看】`);
  if (!snap.running && snap.exitCode !== 0 && !snap.stopped && looksBlocked(snap.output)) parts.push(`【这条命令可能被系统沙箱挡住了（${boundary}）。换个做法，或者告诉用户缺什么权限；不要换着花样绕。】`);
  return parts.join('\n');
}

export class ShellJobs {
  constructor({ maxJobs = MAX_JOBS, keepBytes = KEEP_BYTES, readBytes = READ_BYTES, persist = false } = {}) {
    this.jobs = new Map();
    this.seq = 0;
    this.maxJobs = maxJobs;
    this.keepBytes = keepBytes;
    this.readBytes = readBytes;
    // 一次性容器模式（--unsafe-full-access）：后台服务要活到 zhiqu 退出之后（验收脚本还要连它）。
    // 不用管道（父进程一退就读端关闭，服务写日志会 EPIPE），改写到临时文件，也不在 process 'exit' 时收掉。
    this.persist = Boolean(persist);
    this.onExit = () => this.stopAll();
  }

  running() {
    return [...this.jobs.values()].filter((j) => j.exit == null);
  }

  /** launch：sandboxedLaunch 的结果。返回 { id } 或 { error } */
  start({ binary, args, env, cwd, command, cleanupDir }) {
    if (this.running().length >= this.maxJobs) {
      return { error: `后台已经有 ${this.maxJobs} 个命令在跑了，先用 shell_stop 停掉不用的（shell_output 看它们）。` };
    }
    let child;
    const posix = process.platform !== 'win32';
    const logPath = this.persist ? path.join(os.tmpdir(), `zhiqu-job-${process.pid}-${Date.now()}-${this.seq + 1}.log`) : null;
    try {
      if (logPath) {
        const fd = fs.openSync(logPath, 'a', 0o600);
        try {
          child = spawn(binary, args, { cwd, env: { ...childEnv(binary, cwd), ...env }, stdio: ['ignore', fd, fd], detached: posix, windowsHide: true, shell: false });
        } finally {
          try { fs.closeSync(fd); } catch { /* 已经关了 */ }
        }
      } else {
        child = spawn(binary, args, { cwd, env: { ...childEnv(binary, cwd), ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: posix, windowsHide: true, shell: false });
      }
    } catch (e) {
      if (cleanupDir) try { fs.rmSync(cleanupDir, { recursive: true, force: true }); } catch { /* 临时目录稍后再清 */ }
      return { error: `启动失败：${e.message}` };
    }
    const job = this.register({ child, posix, command, cleanupDir, logPath });
    if (!logPath) {
      child.stdout.on('data', job.take);
      child.stderr.on('data', job.take);
    }
    child.on('error', job.fail);
    child.on('close', job.close);
    return { id: job.id };
  }

  /**
   * 前台跑着的命令按 Ctrl+B 转过来（第二百四十轮）：进程不重起、不杀，原来那条管道的数据由调用方接着喂进来。
   * initial：转之前已经收到的输出；started：前台开始的时间（「跑了多久」从那时算）。
   * 返回 { id, take, close, fail } 或 { error }（后台满了就不转，前台照旧跑）。
   */
  adopt({ child, posix = process.platform !== 'win32', command, started, initial, cleanupDir }) {
    if (this.running().length >= this.maxJobs) {
      return { error: `后台已经有 ${this.maxJobs} 个命令在跑了，转不过去；先用 /stop 停掉不用的。` };
    }
    const job = this.register({ child, posix, command, cleanupDir, started });
    if (initial && initial.length) job.take(initial);
    return { id: job.id, take: job.take, close: job.close, fail: job.fail };
  }

  register({ child, posix, command, cleanupDir, started = monotonic(), logPath = null }) {
    const id = `job-${++this.seq}`;
    const job = { id, command, child, posix, logPath, cleanup: () => { if (cleanupDir) try { fs.rmSync(cleanupDir, { recursive: true, force: true }); } catch { /* 稍后清理 */ } }, buf: Buffer.alloc(0), total: 0, cursor: 0, started, exit: null, stopped: false, ended: null, waiters: new Set() };
    const wake = () => { for (const w of job.waiters) w(); };
    job.take = (data) => {
      job.total += data.length;
      job.buf = Buffer.concat([job.buf, data]);
      if (job.buf.length > this.keepBytes) job.buf = job.buf.subarray(job.buf.length - this.keepBytes);
    };
    job.fail = (e) => { job.cleanup(); job.take(Buffer.from(`启动失败：${e.message}\n`)); job.exit = -1; job.ended = monotonic(); wake(); };
    job.close = (code) => { job.cleanup(); if (job.exit == null) { job.exit = code == null ? -1 : code; job.ended = monotonic(); } wake(); };
    // 不拖着命令行不让退（zhiqu -p 答完就要退）
    try { child.unref(); } catch { /* 替身进程没有 unref */ }
    try { if (child.stdout) child.stdout.unref(); } catch { /* 同上 */ }
    try { if (child.stderr) child.stderr.unref(); } catch { /* 同上 */ }
    if (!this.persist && this.jobs.size === 0) process.on('exit', this.onExit);
    this.jobs.set(id, job);
    return job;
  }

  /** 新输出。waitMs：等到结束或者到点（有新输出也接着等：盯构建时不用一行一轮） */
  async read(id, { waitMs = 0, signal } = {}) {
    const job = this.jobs.get(id);
    if (!job) return { error: `没有 ${id} 这个后台命令（${this.names()}）。` };
    if (waitMs > 0 && job.exit == null) {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); job.waiters.delete(done); if (signal) signal.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, waitMs);
        job.waiters.add(done);
        if (signal) signal.addEventListener('abort', done, { once: true });
      });
    }
    return this.snapshot(job);
  }

  snapshot(job) {
    if (job.logPath) {
      let size = 0;
      try { size = fs.statSync(job.logPath).size; } catch { /* 还没写或已经被清掉 */ }
      const base = Math.max(0, size - this.keepBytes);
      const from = Math.max(job.cursor, base);
      const skipped = from - job.cursor;
      const end = Math.min(from + this.readBytes, size);
      let output = '';
      if (end > from) {
        try {
          const fd = fs.openSync(job.logPath, 'r');
          try {
            const buf = Buffer.alloc(end - from);
            const n = fs.readSync(fd, buf, 0, end - from, from);
            output = buf.subarray(0, n).toString('utf8');
          } finally { fs.closeSync(fd); }
        } catch { /* 读不了就当这段没有输出 */ }
      }
      job.cursor = end;
      return { id: job.id, command: job.command, running: job.exit == null, exitCode: job.exit, stopped: job.stopped, output, skipped, more: size - end,
        millis: (job.ended ?? monotonic()) - job.started };
    }
    const base = job.total - job.buf.length;
    const from = Math.max(job.cursor, base);
    const skipped = from - job.cursor;
    const end = Math.min(from + this.readBytes, job.total);
    const output = job.buf.subarray(from - base, end - base).toString('utf8');
    job.cursor = end;
    return { id: job.id, command: job.command, running: job.exit == null, exitCode: job.exit, stopped: job.stopped, output, skipped, more: job.total - end,
      millis: (job.ended ?? monotonic()) - job.started };
  }

  kill(job) {
    try {
      if (job.posix) process.kill(-job.child.pid, 'SIGKILL');
      else spawnSync('taskkill', ['/pid', String(job.child.pid), '/T', '/F'], { windowsHide: true });
    } catch { try { job.child.kill('SIGKILL'); } catch { /* 已经退出 */ } }
  }

  /** 连进程组一起停；等它真的没了再回 */
  async stop(id) {
    const job = this.jobs.get(id);
    if (!job) return { error: `没有 ${id} 这个后台命令（${this.names()}）。` };
    if (job.exit == null) {
      job.stopped = true;
      this.kill(job);
      await new Promise((resolve) => {
        if (job.exit != null) { resolve(); return; }
        const timer = setTimeout(resolve, 2000);
        job.waiters.add(() => { clearTimeout(timer); resolve(); });
      });
    }
    return this.snapshot(job);
  }

  stopAll() {
    for (const job of this.running()) { job.stopped = true; this.kill(job); }
  }

  list() {
    return [...this.jobs.values()].map((j) => ({ id: j.id, command: j.command, running: j.exit == null, exitCode: j.exit, stopped: j.stopped, millis: (j.ended ?? monotonic()) - j.started }));
  }

  names() {
    const ids = [...this.jobs.keys()];
    return ids.length ? `现在有：${ids.join('、')}` : '现在一个都没有';
  }

  /**
   * 给输入框下面的那一行看：还在跑的命令、跑了多久、缓冲区里的输出。
   * 不移动 cursor —— 模型用 shell_output 读的是另一份进度，界面看一眼不能把输出抢走。
   */
  runningViews() {
    return this.running().map((job) => {
      let output = job.buf.toString('utf8');
      if (job.logPath) {
        try {
          const size = fs.statSync(job.logPath).size;
          const from = Math.max(0, size - this.keepBytes);
          const fd = fs.openSync(job.logPath, 'r');
          try {
            const buf = Buffer.alloc(size - from);
            const n = fs.readSync(fd, buf, 0, size - from, from);
            output = buf.subarray(0, n).toString('utf8');
          } finally { fs.closeSync(fd); }
        } catch { output = ''; }
      }
      return {
        id: job.id,
        command: job.command || job.id,
        millis: (job.ended ?? monotonic()) - job.started,
        running: true,
        output,
      };
    });
  }
}
