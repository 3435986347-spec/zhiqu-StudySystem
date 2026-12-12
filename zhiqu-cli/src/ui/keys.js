// 输入框上的几个键（docs/claude-parity-plan.md 第 4 步）：
//   Ctrl+R 反向搜索历史、Ctrl+S 暂存草稿、Ctrl+G 外部编辑器改这句、
//   Ctrl+Enter / Ctrl+X Ctrl+S 立刻把排队的发出去、Esc 打断正在做的事。
//
// 这些键都只在「用户自己说话」的时候有意义：面板开着、正在回答问题时不算。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 反向搜索历史：输入的东西过滤历史，命中的排在最上面。 */
export function searchStart() {
  if (!this.rl || this.closed) return false;
  if (this.search) return true;
  const history = (this.rl.history || []).filter((h) => typeof h === 'string' && h.trim());
  if (!history.length) { this.flashStatus('还没有历史可以搜'); return true; }
  this.search = { query: '', matches: history.slice().reverse(), index: 0, before: this.rl.line };
  this.searchRefresh();
  return true;
}

/** 输入变了：重新过滤，命中的第一个就是当前选中的。 */
export function searchRefresh() {
  if (!this.search) return;
  const q = this.search.query;
  this.search.matches = (this.rl.history || [])
    .filter((h) => typeof h === 'string' && h.trim())
    .filter((h) => !q || h.toLowerCase().includes(q.toLowerCase()))
    .reverse();
  this.search.index = 0;
  this.repaintSearch();
}

/** 搜索时按的键：打字过滤、Ctrl+R 下一个、Enter 选中、Esc 取消。 */
export function searchKey(s, key) {
  if (!this.search) return false;
  if (key && key.ctrl && key.name === 'r') {
    if (this.search.matches.length) this.search.index = (this.search.index + 1) % this.search.matches.length;
    this.repaintSearch();
    return true;
  }
  if (key && (key.name === 'return' || key.name === 'enter')) {
    const before = this.search.before;
    const hit = this.search.matches[this.search.index];
    this.search = null;
    // 没有命中时用搜索前的原话；原来在 search=null 之后还读 this.search.before，
    // 没命中的 Enter 直接抛 TypeError 把整个进程带走（第三百零一轮 F59）。
    this.setLineQuiet(hit || before || '');
    this.repaint();
    return true;
  }
  if (key && key.name === 'escape') {
    const before = this.search.before;
    this.search = null;
    this.setLineQuiet(before || '');
    this.repaint();
    return true;
  }
  if (key && key.name === 'backspace') {
    this.search.query = this.search.query.slice(0, -1);
    this.searchRefresh();
    return true;
  }
  if (typeof s === 'string' && s && !key.ctrl && !key.meta) {
    this.search.query += s;
    this.searchRefresh();
    return true;
  }
  return true;
}

/** 重画搜索结果那一块。 */
export function repaintSearch() {
  if (!this.search) return;
  if (!this.live && !this.idle) return;
  this.frame(() => { this.eraseLive(); this.drawLive(); });
}

/** 搜索时上面那几行：命中的历史。 */
export function searchLines() {
  if (!this.search) return [];
  const s = this.search;
  if (!s.query && !s.matches.length) return [this.paint.dim('（没有命中的历史）')];
  const rows = s.matches.slice(0, 8);
  const out = rows.map((h, i) => {
    const text = h.length > 60 ? `${h.slice(0, 60)}…` : h;
    const line = `${i === s.index ? '❯' : ' '} ${text}`;
    return i === s.index ? this.paint.cyan(line) : this.paint.dim(line);
  });
  if (s.matches.length > rows.length) out.push(this.paint.dim(`  …还有 ${s.matches.length - rows.length} 条`));
  out.push(this.paint.dim('输入过滤 · Ctrl+R 下一个 · Enter 选中 · Esc 取消'));
  return out;
}

/** 暂存 / 取回草稿（Ctrl+S）：有字就暂存，空的就取回。 */
export function stashDraft() {
  if (!this.rl || this.closed) return false;
  if (this.rl.line.trim()) {
    this.stash = { text: this.rl.line, cursor: this.rl.cursor };
    this.setLineQuiet('');
    this.flashStatus('草稿已暂存（Ctrl+S 再按一次取回）');
    return true;
  }
  if (this.stash) {
    this.setLineQuiet(this.stash.text);
    this.rl.cursor = Math.min(this.stash.cursor, this.rl.line.length);
    this.stash = null;
    this.flashStatus('草稿取回来了');
  } else this.flashStatus('没有暂存的草稿');
  return true;
}

/**
 * 外部编辑器改这句（Ctrl+G）：把当前输入写进临时文件，交给 $EDITOR，回来读回去。
 * 没设 EDITOR 就说清楚，不自己挑一个。
 */
export function editExternal() {
  if (!this.rl || this.closed) return false;
  const editor = process.env.ZHIQU_EDITOR || process.env.VISUAL || process.env.EDITOR;
  if (!editor) { this.flashStatus('没有设 EDITOR（Ctrl+G 是用外部编辑器改这句）'); return true; }
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-edit-')), 'prompt.txt');
  try {
    fs.writeFileSync(file, this.rl.line, 'utf8');
    execFileSync(editor, [file], { stdio: 'inherit' });
    const text = fs.readFileSync(file, 'utf8').replace(/\n$/, '');
    this.setLineQuiet(text);
    this.rl.cursor = text.length;
    this.flashStatus('改好了');
  } catch (e) {
    this.flashStatus(`编辑器没跑起来：${e && e.message || e}`);
  } finally {
    try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* 临时目录留着也没事 */ }
  }
  return true;
}

/**
 * 立刻把排队的和正在打的发出去（Ctrl+Enter / Ctrl+X Ctrl+S）：
 * 先把排队的取出来、连同当前这句放回队列最前面，再打断这一轮 —— 下一轮第一个就发它。
 */
/** Ctrl+T：把这段会话的任务清单列出来（/todos 的键）。没接 onTodos 就不当这个键管。 */
export function showTodos() {
  if (typeof this.onTodos !== 'function') return false;
  try { this.onTodos(); } catch { /* 清单画不出来不挡输入 */ }
  return true;
}

export function flushNow() {
  if (!this.rl || this.closed) return false;
  const draft = this.rl.line;
  const queued = this.queue.splice(0);
  const text = [draft, ...queued].map((t) => String(t || '')).filter((t) => t.trim()).join('\n');
  if (!text.trim()) return false;
  this.setLineQuiet('');
  this.queue.unshift(text);
  if (this.onInterrupt) this.onInterrupt();
  return true;
}
