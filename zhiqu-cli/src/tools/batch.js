import { monotonic } from '../clock.js';

// 一次模型回复只留一条计数。路径和参数只在这批内比较，不进诊断。
// conflicts 只数相邻的同路径访问（至少一边写），不猜 shell 等工具会碰哪些文件。
export class ToolBatch {
  started = monotonic();
  active = 0;
  paths = new Map();
  pending = new Map();
  seen = new Set();
  stats = { calls: 0, reads: 0, duplicateReads: 0, reusedReads: 0, conflicts: 0, peak: 0, waitMs: 0 };

  async measure(run) {
    this.stats.waitMs += monotonic() - this.started;
    this.stats.calls++;
    this.stats.peak = Math.max(this.stats.peak, ++this.active);
    try { return await run(); } finally { this.active--; }
  }

  access(name, args) {
    if (!['read_file', 'edit_file', 'write_file', 'delete_file'].includes(name) || typeof args.path !== 'string') return;
    const path = args.path.replace(/^\.\//, '');
    const write = name !== 'read_file';
    if (this.paths.has(path) && (write || this.paths.get(path))) this.stats.conflicts++;
    this.paths.set(path, write);
  }

  // 只复用尚在执行的本机 read_file。每个调用仍独立过工具表、参数校验、重复保护和记账。
  async read(name, args, share, run) {
    this.stats.reads++;
    const key = name + '\n' + JSON.stringify(args);
    if (this.seen.has(key)) this.stats.duplicateReads++;
    this.seen.add(key);
    if (name !== 'read_file' || !share) return run();
    if (this.pending.has(key)) {
      this.stats.reusedReads++;
      return this.pending.get(key);
    }
    const result = run();
    this.pending.set(key, result);
    try { return await result; } finally { this.pending.delete(key); }
  }

  barrier() { this.seen.clear(); }

  event(cancelled = false) {
    return { type: 'tool_batch', cancelled, ...this.stats, waitMs: Math.round(this.stats.waitMs),
      elapsedMs: Math.round(monotonic() - this.started) };
  }
}
