import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export class WorkspaceSnapshots {
  constructor(root, { git = 'git' } = {}) {
    this.root = path.resolve(root);
    this.git = git;
    this.dir = path.join(this.root, '.zhiqu', 'snapshots');
    this.repo = path.join(this.dir, 'repo');
    this.stackFile = path.join(this.repo, 'zhiqu-stack.json');
  }

  run(args) {
    const r = spawnSync(this.git, [
      `--git-dir=${this.repo}`, `--work-tree=${this.root}`,
      '-c', `core.hooksPath=${path.join(this.repo, 'no-hooks')}`,
      '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'commit.gpgSign=false',
      ...args,
    ], {
      cwd: this.root,
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'zhiqu', GIT_AUTHOR_EMAIL: 'zhiqu@localhost',
        GIT_COMMITTER_NAME: 'zhiqu', GIT_COMMITTER_EMAIL: 'zhiqu@localhost',
      },
    });
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
  }

  ensure() {
    try {
      fs.mkdirSync(this.repo, { recursive: true });
      if (!fs.existsSync(path.join(this.repo, 'config'))) {
        const init = this.run(['init', '-q']);
        if (init.error || init.status !== 0) return `独立快照仓库初始化失败：${init.error?.message || init.stderr.trim()}`;
      }
      const info = path.join(this.repo, 'info');
      fs.mkdirSync(info, { recursive: true });
      const exclude = path.join(info, 'exclude');
      const old = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      if (!old.split('\n').includes('/.zhiqu/')) fs.appendFileSync(exclude, `${old && !old.endsWith('\n') ? '\n' : ''}/.zhiqu/\n`);
      return null;
    } catch (e) {
      return `独立快照仓库不可用：${e.message}`;
    }
  }

  head() {
    const r = this.run(['rev-parse', '--verify', 'HEAD']);
    return r.status === 0 ? r.stdout.trim() : null;
  }

  stack() {
    if (!fs.existsSync(this.stackFile)) return [];
    const value = JSON.parse(fs.readFileSync(this.stackFile, 'utf8'));
    if (!Array.isArray(value) || value.some((x) => typeof x !== 'string' || !/^[0-9a-f]{40,64}$/.test(x))) throw new Error('快照清单格式不对');
    return value;
  }

  saveStack(stack) {
    const tmp = `${this.stackFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(stack)}\n`);
    fs.renameSync(tmp, this.stackFile);
  }

  capture() {
    const problem = this.ensure();
    if (problem) return { error: problem };
    try {
      const added = this.run(['add', '-A']);
      if (added.error || added.status !== 0) return { error: `快照暂存失败：${added.error?.message || added.stderr.trim()}` };
      const before = this.head();
      const changed = this.run(['diff', '--cached', '--quiet']);
      if (changed.status !== 0 && changed.status !== 1) return { error: `快照比较失败：${changed.stderr.trim()}` };
      if (changed.status === 1 || !before) {
        const committed = this.run(['commit', '--allow-empty', '-m', `zhiqu turn ${new Date().toISOString()}`]);
        if (committed.error || committed.status !== 0) return { error: `快照提交失败：${committed.error?.message || committed.stderr.trim()}` };
      }
      const commit = this.head();
      if (!commit) return { error: '快照提交后拿不到版本号' };
      const stack = this.stack();
      const at = stack.length;
      stack.push(commit);
      this.saveStack(stack);
      return { commit, at };
    } catch (e) {
      return { error: `快照没存成：${e.message}` };
    }
  }

  untracked() {
    const r = this.run(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (r.status !== 0) return { error: r.stderr.trim() };
    return { files: r.stdout.split('\0').filter((x) => x.startsWith('?? ')).map((x) => x.slice(3)).filter((x) => x && !x.endsWith('/')) };
  }

  treeFiles(commit) {
    const r = this.run(['ls-tree', '-r', '-z', '--name-only', commit]);
    if (r.status !== 0) return { error: r.stderr.trim() };
    return { files: new Set(r.stdout.split('\0').filter(Boolean)) };
  }

  removeUntracked(files, keep) {
    let removed = 0;
    for (const rel of files) {
      if (keep.has(rel)) continue;
      const abs = path.resolve(this.root, rel);
      if (path.relative(this.root, abs).startsWith('..')) continue;
      try {
        if (!fs.lstatSync(abs).isDirectory()) {
          fs.unlinkSync(abs);
          removed++;
        }
      } catch { continue; }
      let dir = path.dirname(abs);
      while (dir !== this.root && path.dirname(dir) !== dir) {
        try { fs.rmdirSync(dir); } catch { break; }
        dir = path.dirname(dir);
      }
    }
    return removed;
  }

  /** 回到某一轮开工时的那次快照（/rewind）。at 是当时压进清单的下标。 */
  restore(at) {
    const problem = this.ensure();
    if (problem) return { error: problem };
    try {
      const stack = this.stack();
      if (!Number.isInteger(at) || at < 0 || at >= stack.length) return { error: '这一轮没有文件快照' };
      const commit = stack[at];
      const untracked = this.untracked();
      if (untracked.error) return { error: `恢复前检查新文件失败：${untracked.error}` };
      const tree = this.treeFiles(commit);
      if (tree.error) return { error: `快照 ${commit.slice(0, 8)} 读不了：${tree.error}` };
      const restored = this.run(['reset', '--hard', commit]);
      if (restored.error || restored.status !== 0) return { error: `恢复快照失败：${restored.error?.message || restored.stderr.trim()}` };
      this.removeUntracked(untracked.files, tree.files);
      this.saveStack(stack.slice(0, at));
      return { commit };
    } catch (e) {
      return { error: `恢复没做完：${e.message}` };
    }
  }

  undo() {
    const problem = this.ensure();
    if (problem) return { error: problem };
    try {
      const stack = this.stack();
      if (!stack.length) return { error: '还没有可恢复的快照' };
      const commit = stack[stack.length - 1];
      const untracked = this.untracked();
      if (untracked.error) return { error: `恢复前检查新文件失败：${untracked.error}` };
      const tree = this.treeFiles(commit);
      if (tree.error) return { error: `快照 ${commit.slice(0, 8)} 读不了：${tree.error}` };
      const restored = this.run(['reset', '--hard', commit]);
      if (restored.error || restored.status !== 0) return { error: `恢复快照失败：${restored.error?.message || restored.stderr.trim()}` };
      const removed = this.removeUntracked(untracked.files, tree.files);
      stack.pop();
      this.saveStack(stack);
      return { commit, removed };
    } catch (e) {
      return { error: `恢复没做完：${e.message}` };
    }
  }
}
