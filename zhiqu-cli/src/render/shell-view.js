// 跑 shell 的样子（第二百四十轮，用户给的两张图）。
//
// 平时（不点的时候）两三行：
//   ⏺ 正在运行 1 条命令 · 1m 53s…
//     ⎿ $ npm test --reporter=spec …
//       （Ctrl+B 转到后台 · Ctrl+O 看全文）
// 跑完换成「运行了 1 条命令 · 2m 3s」，提示那一行不要了。
//
// 详情（Ctrl+O 的详情页、ZHIQU_MOUSE=1 时点开的那一条）是灰底的一块：
//   ⏺ Shell(全文，按宽度折行)
//     ⎿ 正在运行…（1m 36s · 超时 10m）
// 后面跟输出的最后几行（不带底色）。
import { displayWidth, termSafe } from './term.js';
import { foldCommand, wrapWidth } from './command-fold.js';

const GRAY_BG = '\u001b[48;5;238m';
const BG_OFF = '\u001b[49m';

/** 2.3s / 12s / 1m 53s / 1h 2m：不到 10 秒给一位小数 */
export function fmtDuration(ms) {
  const n = Math.max(0, Number(ms) || 0);
  if (n < 10_000) return `${(n / 1000).toFixed(1)}s`;
  const s = Math.floor(n / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** 超时只写到分钟（10m）或秒（45s） */
function fmtLimit(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (!s) return '';
  return s % 60 === 0 ? `${s / 60}m` : `${s}s`;
}

function clean(text) {
  return termSafe(String(text ?? ''), { singleLine: true }).replace(/\s+/g, ' ').trim();
}

/** 标题那一行（不含前面的点）：正在运行 / 运行了 / 转到后台 / 只是列出来 */
export function shellTitle(entry, now) {
  const n = '1 条命令';
  const dur = fmtDuration((entry.ended ?? now) - entry.started);
  if (entry.state === 'running') return `正在运行 ${n} · ${dur}…`;
  if (entry.state === 'background') return `转到后台了（${entry.jobId}）· 前台跑了 ${dur}`;
  if (entry.state === 'done') return `运行了 ${n} · ${dur}`;
  return entry.label === '后台运行' ? `后台运行 ${n}` : `运行 ${n}`;
}

/**
 * 平时的几行。dot：调用方给的点（会闪、会变色），放在第一行最前面。
 * hints：还能按什么（跑着时 Ctrl+B、命令被折起时 Ctrl+O）。放不下就省掉，不折行。
 */
export function shellSummaryLines(entry, { cols = 80, now = entry.started, dot = '⏺', paint = null, canBackground = false } = {}) {
  const dim = (t) => (paint ? paint.dim(t) : t);
  const lines = [`${dot} ${shellTitle(entry, now)}`];
  const folded = foldCommand(clean(entry.command), Math.max(16, cols - 6));
  lines.push(`  ${dim('⎿')} $ ${folded.shown}`);
  const hints = [];
  if (entry.state === 'running' && canBackground) hints.push('Ctrl+B 转到后台');
  if (folded.clipped || entry.state === 'running') hints.push('Ctrl+O 看全文');
  if (hints.length) {
    const tip = `（${hints.join(' · ')}）`;
    if (displayWidth(tip) + 4 <= cols - 1) lines.push(`    ${dim(tip)}`);
  }
  return lines;
}

/** 详情页里那一块：灰底的「⏺ Shell(全文)」+「⎿ 状态」，再跟输出的最后几行 */
export function shellDetailLines(entry, { cols = 80, now = entry.started, color = false, dot = '⏺', paint = null } = {}) {
  const dim = (t) => (paint ? paint.dim(t) : t);
  const room = Math.max(7, cols - 3);
  const body = wrapWidth(`Shell(${clean(entry.command)})`, room);
  const dur = fmtDuration((entry.ended ?? now) - entry.started);
  const limit = fmtLimit(entry.timeoutMs);
  let status;
  if (entry.state === 'running') status = `正在运行…（${dur}${limit ? ` · 超时 ${limit}` : ''}）`;
  else if (entry.state === 'background') status = `转到后台了：${entry.jobId}（/ps 看，shell_output 读输出）`;
  else if (entry.state === 'done') status = entry.summary ? `${entry.summary} · ${dur}` : `跑完了 · ${dur}`;
  else status = '没有在这里跑（看下面的结果）';
  const rows = [...body, ...wrapWidth(`⎿ ${status}`, room)];
  const boxW = Math.min(room, Math.max(...rows.map((r) => displayWidth(r))));
  const out = rows.map((part, i) => {
    const lead = i === 0 ? `${dot} ` : '  ';
    const shown = part + ' '.repeat(Math.max(0, boxW - displayWidth(part)));
    return color ? `${lead}${GRAY_BG}${shown}${BG_OFF}` : `${lead}${shown}`;
  });
  for (const line of (entry.tail || []).slice(-6)) {
    const parts = wrapWidth(clean(line), Math.max(4, cols - 6));
    out.push(`    ${dim(parts[0] + (parts.length > 1 ? '…' : ''))}`);
  }
  return out;
}

/** 输出的最后几行（给详情页）：去掉空行 */
export function outputTail(text, n = 6) {
  return String(text || '').split('\n').filter((l) => l.trim()).slice(-n);
}
