// 很长的命令先只留一截。点一下展开成灰底的全文，再点一下收回。
import { displayWidth, termSafe } from './term.js';

export function foldCommand(text, cols) {
  const full = termSafe(String(text ?? ''), { singleLine: true }).replace(/\s+/g, ' ').trim();
  const limit = Math.max(16, Math.min(64, Math.max(16, (cols || 80) - 8)));
  if (displayWidth(full) <= limit) return { full, shown: full, clipped: false };
  let out = '';
  for (const ch of full) {
    if (displayWidth(out + ch) > limit - 1) break;
    out += ch;
  }
  return { full, shown: `${out}…`, clipped: true };
}

export function commandBody(text) {
  const full = String(text);
  if (full.startsWith('后台运行 ')) return { label: '后台运行', body: full.slice('后台运行 '.length) };
  if (full.startsWith('运行 ')) return { label: '运行', body: full.slice('运行 '.length) };
  return { label: '命令', body: full };
}

export function wrapWidth(text, cols) {
  const width = Math.max(1, cols);
  const out = [];
  let line = '';
  for (const ch of String(text)) {
    if (line && displayWidth(line + ch) > width) { out.push(line); line = ''; }
    line += ch;
  }
  if (line || !out.length) out.push(line);
  return out;
}

/** 折叠是一行；展开后第一行是标题，后面每行是命令正文（color 时带灰底）。 */
export function commandBlockLines(text, { open, cols, color } = {}) {
  const folded = foldCommand(text, cols);
  if (!open) return [`⏺ ${folded.shown}${folded.clipped ? ' ▸' : ''}`];
  const { label, body } = commandBody(folded.full);
  const room = Math.max(8, (cols || 80) - 2);
  const wrapped = wrapWidth(body, room);
  const boxW = Math.min(room, Math.max(4, ...wrapped.map((part) => displayWidth(part))));
  const lines = [`⏺ ${label} ▾`];
  for (const part of wrapped) {
    const shown = part + ' '.repeat(Math.max(0, boxW - displayWidth(part)));
    lines.push(color ? `\u001b[48;5;238m${shown}\u001b[49m` : shown);
  }
  return lines;
}

/**
 * 从光标往上数 delta 行，先越过活动区 liveAbove，再落到日志的哪一行。
 * logHeights 按日志顺序，最后一行在屏幕最下面（紧贴活动区）。
 */
export function hitLogIndex({ logHeights, liveAbove, delta }) {
  let left = delta - liveAbove;
  if (!(left > 0)) return -1;
  for (let i = logHeights.length - 1; i >= 0; i--) {
    const h = logHeights[i] || 1;
    if (left <= h) return i;
    left -= h;
  }
  return -1;
}
