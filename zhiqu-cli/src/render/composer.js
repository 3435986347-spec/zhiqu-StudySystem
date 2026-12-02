// 输入框：一行高的框，空的时候只有提示符那么宽，字多了往右长，顶到终端宽度为止。
import { displayWidth } from './term.js';

export const COMPOSER_MARK = '›';

/**
 * 框的内宽。刚开始是「› 」再加一格给光标；之后按已输入的显示宽度长，不超过终端能放下的内宽。
 * prompt 是上边框加左边「│ › 」（readline 把正在打的字接在后面）。
 * tail 是补到右边框的空格和「│」，bottom 是下边框。cursorCol 是 1-based，画完下边框后把光标送回去。
 */
export function composerFrame(line, cols) {
  const width = Math.max(10, cols || 80);
  const maxInner = Math.max(4, width - 2);
  // 竖线里面是「 › 正在打的字」。空的时候再留一格给光标，所以一开始只有这一行字那么宽。
  const body = ` ${COMPOSER_MARK} ${line || ''}`;
  const bodyW = displayWidth(body);
  const minInner = displayWidth(` ${COMPOSER_MARK} `) + 1;
  const inner = Math.min(maxInner, Math.max(minInner, bodyW + 1));
  const gap = Math.max(0, inner - bodyW);
  const bar = '─'.repeat(inner);
  return {
    inner,
    gap,
    top: `╭${bar}╮`,
    bottom: `╰${bar}╯`,
    prompt: `╭${bar}╮\n│ ${COMPOSER_MARK} `,
    tail: `${' '.repeat(gap)}│`,
    cursorCol: displayWidth(`│ ${COMPOSER_MARK} ${line || ''}`) + 1,
  };
}
