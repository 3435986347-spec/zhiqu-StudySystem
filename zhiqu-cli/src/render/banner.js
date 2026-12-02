// 启动时的牌子：像素化的知趣图标（从现用的圆角螺旋标取样）加版本、目录、档位。
// 点阵是从 icon-192.png 的亮像素收成盲文块的，改图标时要重取样，不要手改得认不出。
import { displayWidth } from './term.js';

export const PIXEL_MARK = [
  '    ⢀⣀⣤⣤⣄⢀',
  '  ⣠⣾⣿⣿⣿⣿⣿⣿⣷⡦',
  ' ⣰⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣷⣀',
  '⢠⣿⣿⡿⠋   ⠉⠻⢿⣿⣷⣖⡂',
  '⢸⣿⣿⠃⣰⡾⣷⡄   ⠉⠛⢷⡲',
  '⠈⣿⣿⣇⠉ ⣸⣿      ⠈⠁',
  ' ⠙⣿⣿⣶⣶⣿⠏',
  '  ⠈⠛⠛⠛⠁',
];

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
  const markW = Math.max(...PIXEL_MARK.map((line) => displayWidth(line)));
  const max = Math.max(4, cols - 2);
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
  const info = raw.map(([text, how]) => style(fitDisplay(text, narrow ? max : textRoom), how));
  let body;
  if (!narrow) {
    const textTop = Math.max(0, Math.floor((PIXEL_MARK.length - info.length) / 2));
    const height = Math.max(PIXEL_MARK.length, textTop + info.length);
    body = [];
    for (let i = 0; i < height; i++) {
      const left = padDisplay(PIXEL_MARK[i] || '', markW);
      const at = i - textTop;
      const right = at >= 0 && at < info.length ? info[at] : '';
      body.push(right ? `${left}  ${right}` : left);
    }
  } else {
    body = [...PIXEL_MARK, ...info];
  }
  return box(body, cols, paint);
}
