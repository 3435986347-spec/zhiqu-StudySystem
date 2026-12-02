// 后台任务贴在输入框下面：一行名字 + 跑了几分钟。点名字展开命令和输出，再点收起。
import { displayWidth, termSafe } from './term.js';
import { wrapWidth } from './command-fold.js';

export function taskMinuteLabel(millis) {
  const mins = Math.floor(Math.max(0, Number(millis) || 0) / 60000);
  return mins < 1 ? '不到 1 分钟' : `${mins} 分钟`;
}

function fit(text, width) {
  if (displayWidth(text) <= width) return text;
  let out = '';
  for (const ch of text) {
    if (displayWidth(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

function gray(text, width, color) {
  const shown = text + ' '.repeat(Math.max(0, width - displayWidth(text)));
  return color ? `\u001b[48;5;238m${shown}\u001b[49m` : shown;
}

/**
 * 折叠时只有一行「▸ 名字 · N 分钟」。展开后第一行仍是名字（再点它收起），
 * 下面是编号、整条命令和还留着的输出。
 */
export function taskBlockLines(task, { open = false, cols = 80, color = false } = {}) {
  const command = termSafe(task.command || task.id || '后台任务', { singleLine: true }).replace(/\s+/g, ' ').trim() || '后台任务';
  const when = taskMinuteLabel(task.millis);
  const room = Math.max(8, cols - displayWidth(`▸  · ${when}`) - 1);
  const name = fit(command, room);
  const head = `${open ? '▾' : '▸'} ${name} · ${when}`;
  if (!open) return [head];
  const lines = [head, `  ${task.id || ''}`];
  const boxW = Math.max(8, cols - 2);
  for (const part of wrapWidth(command, boxW)) lines.push(gray(part, boxW, color));
  const outputRaw = String(task.output || '');
  const clipped = outputRaw.length > 24000;
  const output = clipped ? outputRaw.slice(-24000) : outputRaw;
  const body = output.split('\n').filter((line, i, all) => line.trim() || i < all.length - 1);
  const tail = body.slice(-30);
  if (clipped || body.length > tail.length) lines.push(`  …更早的输出没有展开`);
  if (!tail.length) lines.push('  （还没有输出）');
  for (const part of tail) {
    const safe = termSafe(part, { singleLine: true });
    for (const piece of wrapWidth(safe, boxW)) lines.push(gray(piece, boxW, color));
  }
  return lines;
}

/** 点在名字那几行（折叠时就是整行）才切换。start 是从第一块任务往下数的行。 */
export function taskHit(spans, row) {
  if (row < 0) return null;
  const span = spans.find((item) => row >= item.start && row < item.start + item.head);
  return span ? span.id : null;
}
