// 启动时的欢迎框。
//
// 左边一列鹦鹉螺像素画，右边一列字（这个排法用户 2026-12-10 定了要留着：「放回去」）。
// 文字照 Claude Code 的排法：先是谁、再在哪、最后能干什么。
//
// 一行放不下就折成几行，不截成「…」（用户 2026-09-30：「框里的字被省略，要把窗口拉得很宽才看得到」）。
// 折在哪：路径在 `/` 后面断、其余按「 · 」断 —— 按字断会把路径断成「/Users/hmz/De」+「veloper/zhiqu」这样的碎片。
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
 * 折出来的下一行不带着开头的「 · 」（一个孤零零的分隔点读不成话）。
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
  const parts = String(text).split(' · ').map((p) => p.trim());
  parts.forEach((part, i) => {
    if (!part) return;
    const piece = i === 0 || !cur ? part : ` · ${part}`;
    if (displayWidth(cur + piece) <= room) { cur += piece; return; }
    if (cur) { out.push(cur); cur = ''; }
    pushHard(part);
  });
  if (cur || !out.length) out.push(cur);
  return out;
}

/**
 * 路径按 `/` 后面断，不按字断。
 * 按字断的话，窄终端里一条路径会碎成「/Users/hmz/De」+「veloper/zhiqu」+「-quadrant/zhi」+「qu-StudySyste」+「m」，
 * 每一段都认不出来。
 * 一段路径自己就比一行宽（没有斜杠的长文件名）才按字断。
 */
export function wrapPath(text, width) {
  const room = Math.max(1, width);
  const src = String(text);
  const out = [];
  let cur = '';
  const parts = src.split('/');
  for (let i = 0; i < parts.length; i++) {
    let piece = parts[i];
    if (i < parts.length - 1) piece += '/';
    if (!piece) continue;
    if (displayWidth(cur + piece) <= room) { cur += piece; continue; }
    if (cur) { out.push(cur); cur = ''; }
    if (displayWidth(piece) <= room) { cur = piece; continue; }
    for (const ch of piece) {
      if (displayWidth(cur + ch) > room) { out.push(cur); cur = ''; }
      cur += ch;
    }
  }
  if (cur || !out.length) out.push(cur);
  return out;
}

/** 启动框最宽多少列：再宽字也是折行，框不跟着铺满宽窗口 —— 拖窄时旧框不会被终端折成两行一片。 */
export const BANNER_MAX_COLS = 88;

/** 欢迎框里那行提示：几个最常用的命令，一眼看得到。 */
export const BANNER_HINTS = '/help 看命令 · /mode 切档位 · /goal 定目标 · /review 审改动';

/**
 * 框：左右各留一格，宽度定死（不再跟着最长的那一行变）—— 定死才不会「折行按 36 列算、框只有 31 列」那种对不上。
 */
function box(lines, outer, paint) {
  const dim = paint && paint.dim ? (s) => paint.dim(s) : (s) => s;
  const inner = Math.max(4, outer - 2);
  const content = Math.max(2, inner - 2);
  const top = dim(`╭${'─'.repeat(inner)}╮`);
  const body = lines.map((line) => `${dim('│')} ${padDisplay(fitDisplay(line, content), content)} ${dim('│')}`);
  const bottom = dim(`╰${'─'.repeat(inner)}╯`);
  return [top, ...body, bottom];
}

/**
 * 欢迎框：左边一列像素画，右边一列字。
 * 文字照 Claude Code 的排法：先是谁、再在哪、最后能干什么。
 */
export function bannerLines({ cols = 80, version, endpoint, folder, folderPath, goal, meta, hints = BANNER_HINTS, paint } = {}) {
  const bold = paint && paint.bold ? (s) => paint.bold(s) : (s) => s;
  const dim = paint && paint.dim ? (s) => paint.dim(s) : (s) => s;
  const outer = Math.max(10, Math.min(cols, BANNER_MAX_COLS));
  const room = Math.max(4, outer - 4);          // 框里能放字的地方：左右各留一格
  const style = (text, how) => (how === 'bold' ? bold(text) : how === 'dim' ? dim(text) : text);

  // 像素画在左边（用户 2026-12-10 定的：要留着）
  const mark = shellMark(Boolean(paint && paint.enabled));
  const markW = Math.max(...mark.map((line) => displayWidth(line)));
  const narrow = markW + 2 + 20 > room;          // 字那列窄到放不下 20 列就上下排
  const textRoom = narrow ? room : Math.max(8, room - markW - 2);

  // 字：是谁 / 在哪 / 能干什么。路径按 / 断，其余按「 · 」断
  const who = `知趣·象限  zhiqu ${version || ''}`.trim();
  const head = endpoint ? `${who} · ${endpoint}` : who;
  const where = folderPath ? `cwd: ${folderPath}` : (folder ? `cwd: ${folder}/` : '');
  const raw = [
    [head, 'bold', false],
    [where, 'dim', true],
    [hints, '', false],
    [goal ? `🎯 目标：${goal}` : '', '', false],
    [meta, 'dim', false],
  ].filter(([text]) => text);
  const text = raw.flatMap(([t, how, isPath]) =>
    (isPath ? wrapPath(t, textRoom) : wrapDisplay(t, textRoom)).map((line) => style(line, how)));
  if (narrow) {
    // 窄到连画都放不下：画在上、字在下（图被截断比没有更难看）
    const fitMark = mark.map((line) => (displayWidth(line) <= room ? line : fitDisplay(line, room)));
    return box([...fitMark, ...text], outer, paint);
  }
  // 左边画、右边字；字竖着居中，画比字高时下面留白
  const textTop = Math.max(0, Math.floor((mark.length - text.length) / 2));
  const height = Math.max(mark.length, textTop + text.length);
  const body = [];
  for (let i = 0; i < height; i++) {
    const left = padDisplay(mark[i] || '', markW);
    const at = i - textTop;
    const right = at >= 0 && at < text.length ? text[at] : '';
    body.push(right ? `${left}  ${right}` : left);
  }
  return box(body, outer, paint);
}
