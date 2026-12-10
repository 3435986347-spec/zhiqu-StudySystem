// Ctrl+O 的命令详情页：切到备用屏，把这一段跑过的命令连输出一起摊开。
// 详情页独占屏幕，和主屏不共用几何，所以单独一个文件。
import { wrapWidth } from '../render/command-fold.js';
import { shellDetailLines } from '../render/shell-view.js';
import { monotonic } from '../clock.js';

export function openDetail() {
  if (this.detail || !this.interactive || this.closed) return;
  const out = this.output;
  const own = Object.prototype.hasOwnProperty.call(out, 'write');
  const realWrite = out.write;
  const buffered = [];
  // 详情页开着时，别处要写的（模型的回答、计时）先攒着：写进备用屏会画乱，回到主屏再按原样写出去
  out.write = (chunk, enc, cb) => {
    buffered.push(chunk);
    const done = typeof enc === 'function' ? enc : cb;
    if (typeof done === 'function') done();
    return true;
  };
  this.detail = { realWrite: (t) => realWrite.call(out, t), own, original: realWrite, buffered, scroll: 0, timer: null };
  this.detail.realWrite('\u001b[?1049h\u001b[?25l');
  this.renderDetail();
  this.detail.timer = setInterval(() => { if (this.detail && this.shells.some((e) => e.state === 'running')) this.renderDetail(); }, 1000);
  if (this.detail.timer.unref) this.detail.timer.unref();
}

export function closeDetail() {
  const d = this.detail;
  if (!d) return;
  clearInterval(d.timer);
  this.detail = null;
  if (d.own) this.output.write = d.original; else delete this.output.write;
  d.realWrite(this.cursorHidden ? '\u001b[?1049l' : '\u001b[?1049l\u001b[?25h');
  for (const chunk of d.buffered) this.output.write(chunk);
  if (d.resized && this.resizeListener) this.resizeListener();
}

export function detailLines() {
  const cols = this.cols();
  const lines = [];
  if (!this.shells.length) lines.push(this.paint.dim('这一段还没有运行过命令。'));
  this.shells.forEach((entry, i) => {
    if (i) lines.push('');
    lines.push(...shellDetailLines(entry, { cols, now: monotonic(), color: this.color, paint: this.paint,
      dot: entry.state === 'running' ? this.stepDot('run') : this.stepDot(entry.state === 'done' && /退出码 0/.test(entry.summary || '') ? 'ok' : 'plain') }));
  });
  return lines;
}

export function renderDetail() {
  const d = this.detail;
  if (!d) return;
  const rows = Math.max(3, this.output.rows || 24);
  const body = this.detailLines();
  const hints = ['↑↓ 翻页', 'Ctrl+O / Esc 返回'];
  if (this.runShells.some((e) => e.onBackground)) hints.push('Ctrl+B 转到后台');
  const head = wrapWidth(`命令详情 · ${this.shells.length} 条 · ${hints.join(' · ')}`, this.cols() - 1).slice(0, rows - 1).map((line) => this.paint.dim(line));
  const room = rows - head.length;
  const maxScroll = Math.max(0, body.length - room);
  d.scroll = Math.min(Math.max(0, d.scroll), maxScroll);
  const end = body.length - d.scroll;
  const shown = body.slice(Math.max(0, end - room), end);
  d.realWrite(`\u001b[H\u001b[2J${[...head, ...shown].join('\r\n')}`);
}

export function detailKey(_s, key) {
  const d = this.detail;
  if (!d) return;
  if ((key.ctrl && key.name === 'o') || key.name === 'escape' || key.name === 'q') { this.closeDetail(); return; }
  if (key.ctrl && key.name === 'c') { this.closeDetail(); if (this.onInterrupt) this.onInterrupt(); return; }
  if (key.ctrl && key.name === 'b') { this.backgroundShell(); setTimeout(() => this.renderDetail(), 50); return; }
  const page = Math.max(1, (this.output.rows || 24) - 3);
  if (key.name === 'up') d.scroll += 1;
  else if (key.name === 'down') d.scroll -= 1;
  else if (key.name === 'pageup') d.scroll += page;
  else if (key.name === 'pagedown') d.scroll -= page;
  else if (key.name === 'home') d.scroll = Infinity;
  else if (key.name === 'end') d.scroll = 0;
  else return;
  this.renderDetail();
}
