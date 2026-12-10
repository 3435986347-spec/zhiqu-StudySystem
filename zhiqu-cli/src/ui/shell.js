// 跑命令的样子：平时两三行（⏺ 正在运行… / ⎿ $ 命令），跑完落进日志。
// 它有自己的状态机（running → done/background）和计时器，和输入、渲染是三件事。
import { outputTail, shellDetailLines, shellSummaryLines } from '../render/shell-view.js';
import { commandBody } from '../render/command-fold.js';
import { monotonic } from '../clock.js';
import { termSafe } from '../render/term.js';

export function shellBlockLines(entry, open, dot = this.stepDot('run')) {
  const opts = { cols: this.cols(), now: monotonic(), dot, paint: this.paint, color: this.color };
  return open ? shellDetailLines(entry, opts) : shellSummaryLines(entry, opts);
}

export function shellLiveLines(entry) {
  const blink = !this.color ? '⏺' : this.stepDot('run', Math.floor((monotonic() - entry.started) / 500) % 2 === 0);
  if (entry.open) return shellDetailLines(entry, { cols: this.cols(), now: monotonic(), dot: blink, paint: this.paint, color: this.color });
  return shellSummaryLines(entry, { cols: this.cols(), now: monotonic(), dot: blink, paint: this.paint, canBackground: Boolean(entry.onBackground) });
}

/**
 * 开始跑一条命令。label：不是交互终端时照旧打的那一行（「运行 npm test」）。
 * onBackground：给了就能按 Ctrl+B 转到后台（返回 { id } 或 { error }）。返回这条命令的记录，跑完交给 endShell。
 */
export function startShell(command, { label, timeoutMs, onBackground } = {}) {
  const entry = { command: String(command ?? ''), label: '运行', state: 'running', started: monotonic(), ended: null, timeoutMs, onBackground: onBackground || null, tail: [] };
  this.shells.push(entry);
  if (this.shells.length > 200) this.shells.shift();
  if (!this.interactive || !this.live) {
    this.step(label || `运行 ${entry.command}`);
    entry.plain = true;
    return entry;
  }
  this.settleStep('plain');
  this.runShells.push(entry);
  if (this.thinking) this.renderThinking();
  this.frame(() => { this.eraseLive(); this.drawLive(); });
  if (!this.shellTimer) {
    let last = '';
    this.shellTimer = setInterval(() => {
      if (!this.runShells.length || this.closed) { clearInterval(this.shellTimer); this.shellTimer = null; return; }
      if (this.detail || !this.live) return;
      const sig = this.runShells.map((e) => this.shellLiveLines(e).join('\n')).join('\n');
      if (sig === last) return;
      last = sig;
      this.frame(() => { this.eraseLive(); this.drawLive(); });
    }, 250);
    if (this.shellTimer.unref) this.shellTimer.unref();
  }
  return entry;
}

/** 跑完了（r：commitShell / commitRun 的结果；没有就是中途出了错）。落进日志，点等 result 来定颜色。 */
export function endShell(entry, r) {
  if (!entry) return;
  entry.ended = monotonic();
  entry.onBackground = null;
  if (r && r.detached) { entry.state = 'background'; entry.jobId = r.jobId; } else entry.state = 'done';
  entry.summary = r ? r.summary : '没跑完';
  entry.tail = outputTail(r && r.output);
  if (this.detail) this.renderDetail();
  if (entry.plain) return;
  this.runShells = this.runShells.filter((e) => e !== entry);
  if (this.thinking) this.renderThinking();
  this.emitShell(entry);
}

export function emitShell(entry) {
  const dot = this.stepDot('run');
  const lines = this.shellBlockLines(entry, false, dot);
  const start = this.log.length;
  // 活动区先擦掉再写（write 自己会擦、再画），一次写完这几行
  this.write(`${lines.join('\n')}\n`);
  const count = this.log.length - start;
  if (count > 0) this.blocks.push({ shell: entry, open: false, lineStart: start, lineCount: count, dot });
  this.trackStep(lines[0]);
}

/** Ctrl+B：最近那条能转的转到后台。没有在跑的就不接这个键（交给输入框：光标左移） */
export function backgroundShell() {
  const entry = [...this.runShells].reverse().find((e) => e.onBackground);
  if (!entry) return false;
  const r = entry.onBackground();
  if (r && r.error) this.flashStatus(`没能转到后台：${r.error}`);
  return true;
}

export function flashStatus(text) {
  if (!this.live) return;
  this.setStatus(this.paint.yellow(text));
}

/** 没在这里跑的命令（要先问、出错、replay、background: true）：只列出来，点 / Ctrl+O 照样看全文 */
export function command(text) {
  const safe = termSafe(String(text ?? ''), { singleLine: true });
  if (!this.interactive) { this.step(safe); return; }
  const { label, body } = commandBody(safe);
  const entry = { command: body, label, state: 'listed', started: monotonic(), ended: monotonic(), tail: [] };
  this.shells.push(entry);
  if (this.shells.length > 200) this.shells.shift();
  this.settleStep('plain');
  this.emitShell(entry);
}

// ── Ctrl+O 的详情页 ────────────────────────────────────────────────────
