// A task owns observations, never paths from history or text in command output.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { snapshot, diffSnapshots } from './tools/shell-writes.js';

const page = /\.html?$/i;
const source = /\.(?:html?|css|[cm]?[jt]sx?|py|json|glsl|vue|svelte|lock|svg)$/i;
const proxy = /(?:^|\/)(?:src|template|nav|test|demo|fixture|source|navigation)\.html?$/i;
const safe = name => name && !path.win32.isAbsolute(name) && !/(^|[\\/])(?:\.\.|\.git|\.zhiqu)(?:[\\/]|$)/.test(name);
const sha = data => createHash('sha256').update(data).digest('hex');
const htmlNames = text => [...String(text || '').matchAll(/[\p{L}\d_./-]+\.html?\b/giu)]
  .map(m => m[0].replace(/^[\p{Script=Han}]*?(?=[a-zA-Z_.])/u, '').replace(/^\.\//,''));

export class ArtifactLog {
  constructor(local) {
    this.task = randomUUID();
    this.guard = local.guard;
    this.files = new Map();
    this.previews = new Map();
    this.limits = new Set();
    this.step = 0;
  }

  stamp(file, digest = false) {
    try {
      if (!safe(file)) return null;
      const resolved = this.guard.resolveReadable(file).path;
      if (!resolved) return null;
      const st = fs.statSync(resolved);
      if (!st.size || !st.isFile()) return null;
      if (digest) return st.size <= 64 * 1024 ** 2 ? sha(fs.readFileSync(resolved)) : null;
      return [st.size, st.ctimeMs, st.ino].join('-');
    } catch { return null; }
  }

  limit = reason => this.limits.add(reason);
  // Never descend recursively from the workspace root again after a global timeout.
  localSnapshot({ dir, targets }) {
    const out = new Map();
    if (!safe(dir)) return null;
    const root = this.guard.resolveDirectory(dir).path;
    if (root && dir !== '.') {
      const small = snapshot(root, { maxFiles: 600, budgetMs: 60, onLimit: this.limit });
      if (small) for (const name of small.keys()) targets.add(path.posix.join(dir, name));
    }
    if (root) {
      try {
        for (const name of fs.readdirSync(root).slice(0, 600)) {
          if (source.test(name)) targets.add(path.posix.join(dir, name));
        }
      } catch { return null; }
    }
    for (const f of targets) {
      if (!source.test(f)) continue;
      const stamp = this.stamp(f);
      if (stamp) out.set(f, stamp);
    }
    return out;
  }

  before({ cwdRel, command }) {
    const cd = command.match(/^\s*cd\s+["']?([^"';&|]+?)["']?\s*(?:&&|;)/)?.[1];
    const dir = path.posix.normalize(path.posix.join(cwdRel || '.', cd || '.'));
    const targets = new Set([...this.previews.keys(), ...this.files.keys()].slice(-100));
    for (const name of [...htmlNames(command), 'index.html', 'dist/index.html', 'build/index.html']) {
      targets.add(path.posix.join(dir, name));
    }
    const scope = { dir, targets, step: ++this.step, commandId: sha(command).slice(0, 12) };
    return { ...scope, old: this.localSnapshot(scope) };
  }

  after(scope, globalDiff, exitCode) {
    const now = this.localSnapshot(scope);
    const diff = globalDiff || diffSnapshots(scope.old, now);
    if (!diff) return null;
    for (const f of [...diff.modified, ...diff.created]) {
      if (!page.test(f)) continue;
      this.write(f, { step: scope.step, commandId: scope.commandId, failed: exitCode !== 0,
        dir: scope.dir, inputs: [...(now || [])].filter(([p]) => p !== f && (!page.test(p) || proxy.test(p)) && !/(^|[./_-])(tests?|spec|fixtures?)([./_-]|$)/i.test(path.posix.relative(scope.dir,p))) });
    }
    return diff;
  }

  write(file, build) {
    if (!safe(file) || !source.test(file)) return;
    const stamp = this.stamp(file);
    const prev = this.files.get(file);
    if (!build && prev && prev.stamp === stamp) return;
    this.files.set(file, { file, stamp, build, digest: page.test(file) && this.stamp(file, true) });
  }

  preview(file, tool) {
    if (!page.test(file)) return;
    const stamp = this.stamp(file);
    if (stamp) this.previews.set(file, { stamp, tool, at: Date.now() });
  }

  choose(request, delivery) {
    const named = htmlNames(request), hints = htmlNames(delivery);
    const candidates = [];
    for (const row of this.files.values()) {
      const { file, build, stamp, digest } = row;
      if (!digest || build?.failed || (named.length ? !named.includes(file) : proxy.test(file))) continue;
      const preview = this.previews.get(file);
      const seen = preview?.stamp === stamp;
      if (build && !seen) { candidates.push({ ...row, score: 4, missing: true }); continue; }
      candidates.push({ ...row, preview: seen ? preview : null, score: Number(!!build) * 4 + Number(seen) * 2, mentioned: hints.includes(file) });
    }
    candidates.sort((a,b) => b.score - a.score);
    // 声明只消解同分且已有本轮预览的歧义，不替代构建、来源或时效检查。
    const tied = candidates.filter(c => c.score === candidates[0].score);
    const explicit = tied.filter(c => c.mentioned && c.preview);
    const best = tied.length === 1 ? tied[0] : explicit.length === 1 && tied.every(c=>c.preview) ? explicit[0] : null;
    if (!best || best.missing) return { issue: '没有唯一的本轮成品。请明确交付路径，用已授权的构建重新生成并预览同一文件。' };
    const { file, stamp, digest, build, preview } = best;
    if (this.stamp(file) !== stamp || this.stamp(file, true) !== digest ||
        build?.inputs.some(([p,v]) => this.stamp(p) !== v)) return { issue: '成品或依赖已改变，构建过期，请重建并复测。' };
    return { task: this.task, file, digest, stage: build ? 'build' : 'write', build, preview, limits: [...this.limits] };
  }
}
