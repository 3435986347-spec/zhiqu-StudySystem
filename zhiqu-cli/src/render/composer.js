// 输入框始终铺满终端；窗口改宽度时由 Ui 按新的列数重新取框。
import { displayWidth } from './term.js';

export const COMPOSER_MARK = '›';

/** 空输入时输入框里那行灰色的占位文字（第三百零一轮，照 Claude）。 */
export const COMPOSER_HINT = '输入 / 查看命令';

/** 框的内宽固定为终端宽度减去左右两边。 */
export function composerFrame(_line, cols) {
  const width = Math.max(10, cols || 80);
  const inner = Math.max(4, width - 2);
  const bar = '─'.repeat(inner);
  return {
    inner,
    top: `╭${bar}╮`,
    bottom: `╰${bar}╯`,
  };
}

/**
 * 长输入只显示光标附近的一段；rl.line 始终保留完整原文。
 * label：输入框那一行的提示词（「› 」还是面板的「请选择 › 」）。
 * 它多宽，字能占多宽、右侧的「│」补到哪一列，都跟着它变 ——
 * 写死「› 」的话，面板那一行的字会顶出去、把右边框挤到下一行。
 */
export function composerWindow(line, cursor, cols, label = COMPOSER_MARK) {
  const width = Math.max(10, cols || 80);
  const inner = width - 2;
  const prefix = ` ${label} `;
  const room = Math.max(1, width - displayWidth(label) - 5);
  const text = String(line || '');
  const at = Math.max(0, Math.min(cursor ?? text.length, text.length));
  let start = 0;
  while (displayWidth(text.slice(start, at)) > room - 1 && start < at) {
    start += String.fromCodePoint(text.codePointAt(start)).length;
  }
  let visible = '';
  let visibleWidth = 0;
  for (let i = start; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    const w = displayWidth(ch);
    if (visibleWidth + w > room) break;
    visible += ch;
    visibleWidth += w;
    i += ch.length;
  }
  const cursorText = at < text.length ? String.fromCodePoint(text.codePointAt(at)) : ' ';
  if (at >= text.length && visibleWidth < room) visible += ' ';
  const before = text.slice(start, at);
  const beforeWidth = displayWidth(before);
  return {
    text: visible,
    before,
    cursorText,
    after: visible.slice(before.length + cursorText.length),
    gap: Math.max(0, inner - displayWidth(prefix + visible)),
    cursorCol: displayWidth(`│ ${label} `) + beforeWidth + 1,
  };
}
