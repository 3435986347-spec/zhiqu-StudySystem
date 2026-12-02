// 启动时的牌子：一只鹦鹉螺壳（照用户给的参考照片取的轮廓和开口，虎纹按开口中心放射重画）加版本、目录、档位。
// 一格字 = 上下两个像素（▀ 前景画上半、背景画下半）。改图要改下面这张像素表，不要手改渲染出来的字。
import { displayWidth } from './term.js';

// O 描边（深棕）  S 壳（米白）  T 虎纹（橙棕）  D 开口里面（灰蓝）  . 透明
export const SHELL_PIXELS = [
  '.........OOOOOOO.......',
  '......OOOTSSSTTTOO.....',
  '.....OSTTTTSSSTTSSOO...',
  '...OOSSSSTTTSSTTSSSTO..',
  '..OSSSSSSSTTSSTTSSSTTO.',
  '..OTTTTTSSSTTSTTSSSTTO.',
  '.OTTTTTTTTSSTSTTSSTTTSO',
  '.OSSSSSSSTTSTSTSSTTTSSO',
  'OSSSSSOOOTDDDDSSTTTSSSO',
  'OOOOOO...DDDDDDTTSSSSTO',
  '.........DDDDDDSSSSTTTO',
  '.........OTSTTTTTTTTTO.',
  '.........OTSTTSSSSTSSO.',
  '..........OSSTTSSSSSO..',
  '...........OSSTTTSOO...',
  '............OOOOOO.....',
];
const SHELL_COLORS = { O: 94, S: 230, T: 166, D: 60 };

/** 像素表画成几行字。color = false 时只画形状（没有颜色就分不出纹，统一一个方块）。 */
export function shellMark(color = true) {
  const out = [];
  for (let y = 0; y < SHELL_PIXELS.length; y += 2) {
    const top = SHELL_PIXELS[y], bot = SHELL_PIXELS[y + 1] || '';
    let line = '';
    for (let x = 0; x < top.length; x++) {
      const hole = (c) => !c || c === '.' || (!color && c === 'D');     // 没有颜色时开口留空，形状才看得出
      const a = hole(top[x]) ? null : SHELL_COLORS[top[x]];
      const b = hole(bot[x]) ? null : SHELL_COLORS[bot[x]];
      if (!color) line += a != null && b != null ? '█' : a != null ? '▀' : b != null ? '▄' : ' ';
      else if (a == null && b == null) line += ' ';
      else if (b == null) line += `\u001b[38;5;${a}m▀\u001b[39m`;
      else if (a == null) line += `\u001b[38;5;${b}m▄\u001b[39m`;
      else if (a === b) line += `\u001b[38;5;${a}m█\u001b[39m`;
      else line += `\u001b[38;5;${a};48;5;${b}m▀\u001b[39;49m`;
    }
    out.push(line.replace(/ +$/, ''));
  }
  return out;
}

/** 不带颜色的那一份：判据和窄终端拿它比。 */
export const PIXEL_MARK = shellMark(false);

function padDisplay(text, width) {
  const gap = width - displayWidth(text);
  return gap > 0 ? text + ' '.repeat(gap) : text;
}

function fitDisplay(text, width) {
  if (displayWidth(text) <= width) return text;
  let out = '';
  for (const ch of String(text)) {
    if (displayWidth(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/**
 * 一行放不下就折成几行，不截成「…」（用户：框里的字被省略，要把窗口拉得很宽才看得到）。
 * 先在「 · 」处断（档位、模型、skill 各占一段），一段本身还太长再按字断。
 */
export function wrapDisplay(text, width) {
  const room = Math.max(1, width);
  const out = [];
  let cur = '';
  const pushHard = (piece) => {
    for (const ch of piece) {
      if (displayWidth(cur + ch) > room) { out.push(cur); cur = ''; }
      cur += ch;
    }
  };
  const parts = String(text).split(' · ');
  parts.forEach((part, i) => {
    const piece = i === 0 ? part : ` · ${part}`;
    if (displayWidth(cur + piece) <= room) { cur += piece; return; }
    if (cur) { out.push(cur); cur = ''; }
    pushHard(i === 0 ? part : `· ${part}`);
  });
  if (cur || !out.length) out.push(cur);
  return out;
}

/** 启动框最宽多少列：再宽字也是折行，框不跟着铺满宽窗口 —— 拖窄时旧框不会被终端折成两行一片。 */
export const BANNER_MAX_COLS = 88;

function box(lines, cols, paint) {
  const max = Math.max(4, (cols || 80) - 2);
  const fitted = lines.map((line) => fitDisplay(line, max));
  const inner = Math.min(max, Math.max(4, ...fitted.map((line) => displayWidth(line))));
  const dim = paint && paint.dim ? (s) => paint.dim(s) : (s) => s;
  const top = dim(`╭${'─'.repeat(inner)}╮`);
  const body = fitted.map((line) => `${dim('│')}${padDisplay(line, inner)}${dim('│')}`);
  const bottom = dim(`╰${'─'.repeat(inner)}╯`);
  return [top, ...body, bottom];
}

/**
 * 图标在左、文字在右，竖向居中。终端太窄就改成上下排。
 * goal / meta 是版本和目录之外还要放进框里的字（目标、档位）。先按纯文本排版，再上色，避免截断把颜色码切成两半。
 */
export function bannerLines({ cols = 80, version, endpoint, folder, folderPath, goal, meta, paint } = {}) {
  const bold = paint && paint.bold ? (s) => paint.bold(s) : (s) => s;
  const dim = paint && paint.dim ? (s) => paint.dim(s) : (s) => s;
  const mark = shellMark(Boolean(paint && paint.enabled));
  const markW = Math.max(...mark.map((line) => displayWidth(line)));
  const max = Math.max(4, Math.min(cols, BANNER_MAX_COLS) - 2);
  const textRoom = Math.max(8, max - markW - 2);
  const style = (text, how) => (how === 'bold' ? bold(text) : how === 'dim' ? dim(text) : text);
  const raw = [
    [`zhiqu ${version || ''}`, 'bold'],
    [endpoint || '', ''],
    [folder ? `📁 ${folder}/` : '', ''],
    [folderPath || '', 'dim'],
    [goal ? `🎯 目标：${goal}` : '', ''],
    [meta || '', 'dim'],
  ].filter(([text]) => text);
  const narrow = markW + 2 + 8 > max;
  const markFits = markW <= max;
  const info = raw.flatMap(([text, how]) => wrapDisplay(text, narrow ? max : textRoom).map((line) => style(line, how)));
  let body;
  if (!narrow) {
    const textTop = Math.max(0, Math.floor((mark.length - info.length) / 2));
    const height = Math.max(mark.length, textTop + info.length);
    body = [];
    for (let i = 0; i < height; i++) {
      const left = padDisplay(mark[i] || '', markW);
      const at = i - textTop;
      const right = at >= 0 && at < info.length ? info[at] : '';
      body.push(right ? `${left}  ${right}` : left);
    }
  } else {
    // 窄到连图都放不下就只留字（图被截断比没有更难看）
    body = markFits ? [...mark, ...info] : info;
  }
  return box(body, Math.min(cols, BANNER_MAX_COLS), paint);
}
