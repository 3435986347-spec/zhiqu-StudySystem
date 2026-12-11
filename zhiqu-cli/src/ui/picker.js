// 业务列表选择器（/mode、/resume、/agents…）：上下选、Enter 返回、Esc 取消。
// 和命令菜单、ask_user 决策面板是三套不相干的状态机，各管各的。
import { fitText, termSafe } from '../render/term.js';
import { MENU_ROWS } from './constants.js';

export function pick(options) {
  if (!this.interactive || this.closed || this.picker || this.decision) return Promise.resolve(null);
  const items = Array.isArray(options && options.items) ? options.items : [];
  if (!items.length) return Promise.resolve(null);
  this.start();
  return new Promise((resolve) => {
    const draft = this.rl.line;
    this.frame(() => {
      this.setLine('');
      this.menu = null;
      const selected = Number.isInteger(options.selected) ? options.selected : 0;
      this.picker = {
        ...options, items, all: items.slice(), query: '', filterable: Boolean(options.filterable),
        index: (selected + items.length) % items.length, draft, resolve, done: false,
      };
      if (!this.live) this.idle = { partial: '', status: '', question: null, drawn: false, rowsAbove: 0 };
      this.setPickerPrompt();
      this.eraseLive();
      this.drawLive();
    });
  });
}

function filterPickerItems(all, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return all.slice();
  const scored = [];
  for (const entry of all) {
    const label = String(entry.label || '').toLowerCase();
    if (label.includes(q)) { scored.push({ entry, rank: 0 }); continue; }
    let i = 0;
    for (const ch of label) if (ch === q[i]) i += 1;
    if (i === q.length) scored.push({ entry, rank: 1 });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.map((s) => s.entry);
}

export function pickKey(_s, key) {
  const p = this.picker;
  if (!p) return false;
  if (key.ctrl && (key.name === 'c' || key.name === 'd')) return false;
  if (p.filterable && !key.ctrl && !key.meta && key.name !== 'escape' && key.name !== 'return' && key.name !== 'enter'
    && key.name !== 'up' && key.name !== 'down' && key.name !== 'left' && key.name !== 'right') {
    if (key.name === 'backspace') p.query = p.query.slice(0, -1);
    else if (typeof _s === 'string' && _s && [..._s].every((ch) => ch >= ' ' && ch !== '\u007f')) p.query += _s;
    else return true;
    p.items = filterPickerItems(p.all, p.query);
    p.index = 0;
    this.repaintPicker();
    return true;
  }
  if (!p.items.length) {
    if (key.name === 'escape') { this.finishPick(null); return true; }
    return true;
  }
  if (key.name === 'up' || key.name === 'down') {
    const delta = key.name === 'up' ? -1 : 1;
    p.index = (p.index + delta + p.items.length) % p.items.length;
    p.notice = '';
    this.repaintPicker();
    return true;
  }
  if (key.name === 'left' || key.name === 'right') {
    if (p.horizontal) {
      try { p.horizontal(key.name === 'left' ? -1 : 1, p); }
      catch (e) { p.notice = String(e && e.message || e); }
      this.repaintPicker();
    }
    return true;
  }
  if (key.name === 'return' || key.name === 'enter') {
    const entry = p.items[p.index];
    this.finishPick(Object.prototype.hasOwnProperty.call(entry, 'value') ? entry.value : entry);
    return true;
  }
  if (key.name === 'escape') { this.finishPick(null); return true; }
  return true;
}

export function setPickerPrompt() {
  // 提示词画在输入框那一行（输入框还在，面板在它上面）——
  // 不再占用 live.question：占用它会让输入框整个让位，框顶被劈成两行（第二百七十四轮修的 P1-7）。
  this.pickerPrompt = this.picker ? (this.picker.prompt || '请选择 ›') : null;
}

export function repaintPicker() {
  if (!this.picker) return;
  this.frame(() => {
    this.setPickerPrompt();
    this.eraseLive();
    this.drawLive();
  });
}

export function pickerLines() {
  const p = this.picker;
  if (!p) return [];
  const room = this.cols() - 1;
  const safeFit = (value) => fitText(termSafe(String(value), { singleLine: true }), room);
  const lines = [this.paint.bold(safeFit(p.title || '请选择'))];
  if (p.filterable) lines.push(this.paint.dim(safeFit(p.query ? `筛选：${p.query}` : '打字缩小范围')));
  if (!p.items.length) {
    lines.push(this.paint.dim(safeFit('没有对得上的')));
    lines.push(this.paint.dim(safeFit('Esc 取消')));
    return lines;
  }
  const start = p.index >= MENU_ROWS ? p.index - MENU_ROWS + 1 : 0;
  p.items.slice(start, start + MENU_ROWS).forEach((entry, i) => {
    const at = start + i, on = at === p.index;
    const current = entry.current ? ' ✓' : '';
    const description = entry.description ? `  ${entry.description}` : '';
    const line = safeFit(`${on ? '❯' : ' '} ${entry.label}${current}${description}`);
    lines.push(on ? this.paint.cyan(line) : entry.muted ? this.paint.dim(line) : line);
  });
  const details = typeof p.detail === 'function' ? p.detail(p) : p.detail;
  for (const line of (Array.isArray(details) ? details : details ? [details] : [])) {
    for (const part of String(line).split('\n')) lines.push(this.paint.dim(safeFit(part)));
  }
  if (p.notice) lines.push(this.paint.yellow(safeFit(p.notice)));
  const hint = p.hint || (p.horizontal ? '↑↓ 选择 · ←→ 调整 · Enter 应用 · Esc 取消' : '↑↓ 选择 · Enter 确认 · Esc 取消');
  const more = p.items.length > MENU_ROWS ? ` · 共 ${p.items.length} 个` : '';
  lines.push(this.paint.dim(safeFit(`${hint}${more}`)));
  return lines;
}

export function finishPick(value) {
  const p = this.picker;
  if (!p || p.done) return;
  p.done = true;
  this.frame(() => {
    this.eraseLive();
    if (this.live) this.live.question = null;
    if (this.idle) this.idle = null;
    this.picker = null;
    // 提示词也要清：composerLabel() 读的就是它（第二百八十八轮）。不清的话输入框一直显示
    // 「请选择」、框的几何也按它算 —— 用户 /mode 选完档位就打不了字了。
    this.setPickerPrompt();
    if (!this.closed) {
      // setLineQuiet：setLine 走 rl.write，readline 会顺手把旧提示符（「请选择 › 」）
      // 重画在光标处，接着画的框顶就接在它后面，框顶被劈成两行（跟 finishDecision 一样用安静的写法）
      this.setLineQuiet(p.draft);
      if (this.live) this.drawLive();
      else this.promptAgain();
    }
    p.resolve(value);
  });
}
