// 铺满终端的输入框：上边框、提示符那一行、下边框，还有长输入的横向滚动。
// 框占几行是擦除几何的一部分，所以这件事只有一个出处（composerRows）。
import { COMPOSER_HINT, COMPOSER_MARK, composerFrame, composerWindow } from '../render/composer.js';
import { displayWidth, dumbTerminal, fitText, rowsIn } from '../render/term.js';

export function usesComposer() {
  // 面板（选择器 / 决策）开着的时候**输入框照样在**（Claude Code 就是这么画的：面板在输入框上面）。
  // 面板自己那几行在活动区里（aboveLines），输入框在它们下面 —— 输入框不再整个消失，
  // 框顶也就不会被劈成两行（第二百七十四轮修的那个 P1-7）。
  // 只有真的在提问（live.question）时输入框才让位：那是对话框，不是浮层。
  if (!this.composer || this.closed || dumbTerminal()) return false;
  if (this.live) return !this.live.question;
  return this.composing;
}

/** 面板开着时输入框那一行显示的话（'│ 请选择 › '）；没有面板就是 '│ › '。 */
export function modalPrompt() {
  if (this.pickerPrompt) return this.pickerPrompt;
  if (this.decisionPrompt) return this.decisionPrompt;
  return null;
}

/** 输入框那一行的提示词：面板开着是面板的，搜索中是「反向搜索 ›」，否则是 '› '。 */
export function composerLabel() {
  if (this.search) return '反向搜索 ›';
  return modalPrompt.call(this) || COMPOSER_MARK;
}

/** 空着、没有面板时输入框里那行灰色的占位文字；打字后 refreshComposer 重画时自然消失。 */
export function composerHint() {
  if (!this.rl || this.rl.line) return '';
  if (this.search || this.pickerPrompt || this.decisionPrompt) return '';
  return COMPOSER_HINT;
}

/**
 * 输入框占几行（含它上面那一行「│」）。
 * 和 usesComposer() 分开：usesComposer() 说的是「现在画不画框」，
 * 这里说的是「框的行数要算进擦除的几何里」—— 打开选择器 / 决策面板时框不画了，
 * 但它上面那一行还留在屏幕上，擦的时候少算一行就会留下一个孤零零的「╭」（第二百七十四轮）。
 */
export function composerRows() {
  // 输入框真的画着的时候，它占几行（含它上面那一行「│」）。
  // 不画的时候是 0 —— 打开选择器 / 决策面板时框让位了，这时那几行不该算进擦除的几何。
  if (!this.usesComposer() || !this.rl) return 0;
  return 1 + (this.composerDirty ? this.rl.getCursorPos().rows : 0);
}

export function composerPrompt(label = COMPOSER_MARK) {
  return `${this.paint.dim('│')} ${this.paint.bold(label)} `;
}


export function composerResizeRows() {
  const oldCols = this.composerCols || this.cols();
  const frame = composerFrame(this.rl.line || '', oldCols);
  const view = composerWindow(this.rl.line || '', this.rl.cursor, oldCols, this.composerLabel());
  return rowsIn(frame.top, this.cols()) + rowsIn(`${this.rl.getPrompt()}${view.before}`, this.cols()) - 1;
}

export function showTerminalCursor() {
  if (!this.cursorHidden) return;
  this.cursorHidden = false;
  this.output.write('\u001b[?25h');
}

export function paintComposerTail() {
  if (!this.rl || this.closed) return;
  const frame = composerFrame(this.rl.line || '', this.cols());
  const view = composerWindow(this.rl.line || '', this.rl.cursor, this.cols(), this.composerLabel());
  const tasks = this.taskLines();
  const footer = this.footerLines();
  const taskRows = tasks.reduce((n, line) => n + this.rowsOf(line), 0);
  const footRows = footer.reduce((n, line) => n + this.rowsOf(line), 0);
  const below = tasks.length ? `\n${tasks.join('\n')}` : '';
  const foot = footer.length ? `\n${footer.join('\n')}` : '';
  const hint = composerHint.call(this);
  const hintRoom = view.gap - 1;
  const hintText = hint && hintRoom > 0 ? fitText(hint, hintRoom) : '';
  const fill = hintText
    ? `${this.paint.dim(hintText)}${' '.repeat(Math.max(0, view.gap - displayWidth(hintText)))}`
    : ' '.repeat(view.gap);
  this.output.write(`${fill}${this.paint.dim('│')}\n${this.paint.dim(frame.bottom)}${below}${foot}\u001b[${1 + taskRows + footRows}A\u001b[${view.cursorCol}G`);
  if (this.color && !this.cursorHidden) {
    this.cursorHidden = true;
    this.output.write('\u001b[?25l');
  }
  this.rl.prevRows = 0;
  this.composerDirty = false;
  this.composerCols = this.cols();
}

/** 空闲时的主输入：画出框，等一行。队列里已经有的不画框，直接拿走。 */
export function askComposer() {
  this.start();
  if (!this.composer || dumbTerminal() || !this.interactive || this.closed) return this.ask(`${this.paint.bold('›')} `);
  if (this.queue.length) return this.ask();
  this.composing = true;
  const pending = this.ask(this.composerPrompt());
  this.paintComposerTail();
  return pending.finally(() => { this.composing = false; });
}

export function refreshComposer() {
  if (this.live || this.idle || this.menu) { this.repaint(); return; }
  if (!this.usesComposer() || !this.rl) return;
  this.frame(() => {
    const up = this.composerRows();
    if (up > 0) this.output.write(`\u001b[${up}A`);
    this.output.write('\r\u001b[J');
    this.promptAgain(this.composerPrompt());
    this.paintComposerTail();
  });
}

// ── 长命令：点一下展开 ─────────────────────────────────────────────────
