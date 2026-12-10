// 后台任务条（贴在输入框下面）和底部状态行。
// 两者都是「每隔几秒问一次、画几行」，都由计时器驱动。
import { taskBlockLines } from "../render/tasks.js";
import { fitText } from '../render/term.js';

/** 输入框在的整段时间里，隔几秒看一眼后台任务：分钟变了、新起了、结束了，才重画。 */
export function watchTasks(provider) {
  this.taskProvider = provider;
  if (this.taskTimer || !this.interactive) return;
  this.taskTimer = setInterval(() => this.pokeTasks(), 5000);
  if (this.taskTimer.unref) this.taskTimer.unref();
}

export function pokeTasks() {
  if (!this.taskProvider || this.closed || this.framing || this.picker || this.decision) return;
  const next = this.collectTasks();
  const sig = next.map((task) => `${task.id}:${Math.floor((task.millis || 0) / 60000)}:${this.openTasks.has(task.id) ? String(task.output || '').length : 0}`).join('|');
  this.currentTasks = next;
  if (sig === this.taskSig) return;
  this.taskSig = sig;
  this.refreshTasks();
}

export function collectTasks() {
  let list = [];
  try { list = this.taskProvider ? this.taskProvider() : []; } catch { list = []; }
  const running = (Array.isArray(list) ? list : []).filter((task) => task && task.running !== false && task.id);
  const ids = new Set(running.map((task) => task.id));
  for (const id of this.openTasks) if (!ids.has(id)) this.openTasks.delete(id);
  return running;
}

export function taskLines() {
  const tasks = this.currentTasks.length || this.taskProvider ? this.collectTasks() : [];
  this.currentTasks = tasks;
  const lines = [];
  this.taskSpans = [];
  let row = 0;
  for (const task of tasks) {
    const block = taskBlockLines(task, { open: this.openTasks.has(task.id), cols: this.cols(), color: this.color });
    const head = this.rowsOf(block[0]);
    this.taskSpans.push({ id: task.id, start: row, head });
    for (const line of block) {
      row += this.rowsOf(line);
      lines.push(line);
    }
  }
  return lines;
}

export function toggleTask(id) {
  if (this.openTasks.has(id)) this.openTasks.delete(id);
  else this.openTasks.add(id);
  this.taskSig = '';
  this.pokeTasks();
}

export function refreshTasks() {
  if (this.closed || this.framing) return;
  if (this.live || this.idle) {
    this.frame(() => { this.eraseLive(); this.drawLive(); });
    return;
  }
  if (this.composing) this.refreshComposer();
}

/**
 * 底部状态行：一直贴在最下面，一眼看得见现在是什么档、哪个模型、上下文占了多少
 * （Claude Code 那样的 footer）。没有 provider 就不画。
 */
export function footerLines() {
  if (!this.footerProvider) return [];
  let text;
  try { text = this.footerProvider(); } catch { return []; }
  if (!text) return [];
  const line = String(text).replace(/\s+/g, ' ').trim();
  if (!line) return [];
  return [this.paint.dim(fitText(line, Math.max(8, this.cols() - 1)))];
}

/** 装上底部状态行：provider 每次重画时问一次要显示什么（返回空字符串就不显示）。 */
export function setFooterProvider(fn) {
  this.footerProvider = typeof fn === 'function' ? fn : null;
  this.refreshComposer();
}

/** 没有输入框时，后台任务直接贴在提示符下面，再把光标送回正在打的字。 */
export function paintTasksUnderPrompt() {
  if (!this.rl || this.closed) return;
  const tasks = this.taskLines();
  const footer = this.footerLines();
  if (!tasks.length && !footer.length) return;
  const rows = tasks.reduce((n, line) => n + this.rowsOf(line), 0);
  const footRows = footer.reduce((n, line) => n + this.rowsOf(line), 0);
  const col = this.rl.getCursorPos().cols + 1;
  const below = tasks.length ? `\n${tasks.join('\n')}` : '';
  const foot = footer.length ? `\n${footer.join('\n')}` : '';
  this.output.write(`${below}${foot}\u001b[${rows + footRows}A\u001b[${col}G`);
}
