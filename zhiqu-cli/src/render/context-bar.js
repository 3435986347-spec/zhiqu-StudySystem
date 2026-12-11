// /usage 弹出的上下文占用框（第二百六十五轮）：一个长条矩形，按占用比例填，每一类一种颜色；下面逐类说明。
// 纯函数：给一份 contextUsage 和终端列数，返回要打印的几行。没有颜色（管道、TERM=dumb、NO_COLOR）时不带任何转义符。
import { displayWidth } from './term.js';
import { CATEGORIES, fmtPercent, fmtTokens } from '../context-usage.js';

export { fmtPercent, fmtTokens };

const FULL = '█';
const EMPTY = '░';
const SWATCH = '■';
const TITLE = '上下文占用';
const FREE_LABEL = '剩余空间';
export const MAX_WIDTH = 60;
export const MIN_WIDTH = 10;

/** 每一类一种颜色（256 色），和网页面板同一套色相。 */
export const CATEGORY_COLORS = { system: '38;5;252', tools: '38;5;75', messages: '38;5;71', toolCalls: '38;5;179', images: '38;5;176' };
const FREE_COLOR = '38;5;240';

const paint = (code, color, s) => (color ? `\u001b[${code}m${s}\u001b[39m` : String(s));

/** 按显示宽度补空格（中文两格，padEnd 按字数补会错位）。 */
function padCells(text, width, right = false) {
  const pad = ' '.repeat(Math.max(0, width - displayWidth(text)));
  return right ? pad + text : text + pad;
}

function truncate(text, width) {
  if (displayWidth(text) <= width) return text;
  let out = '';
  for (const ch of text) {
    if (displayWidth(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/**
 * 长条上每一类占几格。填的总格数 = 占用比例 × 宽度（四舍五入，用了至少一格）；
 * 非零的类别至少一格（用得很少、格子不够分时只给最大的几类）。返回的 cells 按类别顺序。
 */
export function contextSegments(usage, width) {
  const w = Math.max(1, Math.floor(width));
  const used = Math.max(0, usage.used);
  let filled = Math.round((used / usage.window) * w);
  if (used > 0 && filled < 1) filled = 1;
  filled = Math.min(w, filled);
  const order = usage.categories.map((c, i) => ({ ...c, i })).filter((c) => c.tokens > 0).sort((a, b) => b.tokens - a.tokens || a.i - b.i);
  const cells = new Map(usage.categories.map((c) => [c.key, 0]));
  if (filled > 0 && order.length) {
    if (order.length >= filled) {
      for (const c of order.slice(0, filled)) cells.set(c.key, 1);
    } else {
      let left = filled - order.length;
      for (const c of order) {
        const add = Math.min(left, Math.max(0, Math.floor((c.tokens / usage.window) * w) - 1));
        cells.set(c.key, 1 + add);
        left -= add;
      }
      const rest = order.map((c) => ({ key: c.key, frac: ((c.tokens / usage.window) * w) % 1 })).sort((a, b) => b.frac - a.frac);
      for (let i = 0; left > 0; i = (i + 1) % rest.length) {
        cells.set(rest[i].key, cells.get(rest[i].key) + 1);
        left -= 1;
      }
    }
  }
  return { width: w, filled, cells: usage.categories.map((c) => ({ key: c.key, cells: cells.get(c.key) })) };
}

/**
 * 画成几行（一个带标题的框）：
 *   ╭─ 上下文占用 ──────────────╮
 *   │ 13.4K / 20K token（67%） │
 *   │ ██████████░░░░░░░░░░░░░░ │
 *   │ ■ 系统提示    2K   10%   │
 *   │ □ 剩余空间  6.6K   33%   │
 *   ╰──────────────────────────╯
 */
export function contextBarLines(usage, { cols = 80, color = false } = {}) {
  const width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(cols) || 80));
  const inner = width - 4;   // 两个边框、两边各一个空格
  const rows = [...usage.categories, { key: 'free', label: FREE_LABEL, tokens: usage.free }];
  const labelWidth = Math.max(...rows.map((r) => displayWidth(r.label)));
  const tokenWidth = Math.max(...rows.map((r) => displayWidth(fmtTokens(r.tokens))));
  const pctWidth = Math.max(...rows.map((r) => displayWidth(fmtPercent(r.tokens, usage.window))));

  const summary = [
    `${fmtTokens(usage.used)} / ${fmtTokens(usage.window)} token（${fmtPercent(usage.used, usage.window)}）`,
    `${fmtTokens(usage.used)} / ${fmtTokens(usage.window)}`,
    fmtPercent(usage.used, usage.window),
  ].find((s) => displayWidth(s) <= inner);

  const pct = fmtPercent(usage.used, usage.window);
  const tag = ` ${pct}`;
  const tagW = displayWidth(tag);
  const barInner = inner >= tagW + 8 ? inner - tagW : inner;
  const seg = contextSegments(usage, barInner);
  const blocks = seg.cells.map((c) => paint(CATEGORY_COLORS[c.key], color, FULL.repeat(c.cells))).join('')
    + paint(FREE_COLOR, color, EMPTY.repeat(Math.max(0, barInner - seg.filled)));
  const bar = barInner < inner ? blocks + tag : blocks;

  const body = [summary, bar];
  const withAll = 2 + labelWidth + 2 + tokenWidth + 2 + pctWidth <= inner;
  const withTokens = 2 + labelWidth + 2 + tokenWidth <= inner;
  for (const r of rows) {
    const swatch = paint(r.key === 'free' ? FREE_COLOR : CATEGORY_COLORS[r.key], color, SWATCH);
    if (withAll) body.push(`${swatch} ${padCells(r.label, labelWidth)}  ${padCells(fmtTokens(r.tokens), tokenWidth, true)}  ${padCells(fmtPercent(r.tokens, usage.window), pctWidth, true)}`);
    else if (withTokens) body.push(`${swatch} ${padCells(r.label, labelWidth)}  ${padCells(fmtTokens(r.tokens), tokenWidth, true)}`);
    else body.push(`${swatch} ${truncate(r.label, inner - 2)}`);
  }

  // 上边框：╭ ─ 空格 标题 空格 ─…─ ╮ —— 标题之外固定占 5 格（原来算成 6，右上角比左右竖线短一格；用户 2026-12-06 看出来）
  const head = displayWidth(TITLE) + 5 <= width
    ? `╭─ ${paint('1', color, TITLE)} ${'─'.repeat(width - displayWidth(TITLE) - 5)}╮`
    : `╭${'─'.repeat(width - 2)}╮`;
  return [head, ...body.map((line) => `│ ${padCells(line, inner)} │`), `╰${'─'.repeat(width - 2)}╯`];
}
