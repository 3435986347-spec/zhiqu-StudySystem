// 输入「/」弹出的命令菜单：过滤、上下选、回车执行、Tab 补全、Esc 关掉。
import { fitText, stripAnsi } from '../render/term.js';
import { matchCommands } from '../commands.js';
import { MENU_ROWS } from './constants.js';

/** 菜单开着时的按键；返回 true = 这个键是菜单的，不交给 readline。 */
export function menuKey(key) {
  if (!this.menu) return false;
  const { items } = this.menu;
  switch (key.name) {
    case 'up':
      this.menu.sel = (this.menu.sel - 1 + items.length) % items.length;
      this.repaint();
      return true;
    case 'down':
      this.menu.sel = (this.menu.sel + 1) % items.length;
      this.repaint();
      return true;
    case 'tab':
      this.setLine(`${items[this.menu.sel].name} `);
      this.menu = null;
      this.repaint();
      return true;
    case 'escape':
      this.dismissed = this.rl.line;
      this.menu = null;
      this.repaint();
      return true;
    case 'return':
    case 'enter': {
      // 回车 = 执行选中的那一个：先把输入换成它、收起菜单，再让 readline 照常提交
      const name = items[this.menu.sel].name;
      if (this.rl.line !== name) this.setLine(name);
      this.menu = null;
      this.repaint();
      return false;
    }
    default:
      return false;
  }
}

/** 主提示符（含输入框）上才弹命令菜单。权限确认、选择器开着时不弹。 */
export function atMainPrompt() {
  if (this.picker || this.decision) return false;
  if (this.live) return !this.live.question;
  if (this.composing) return true;
  return stripAnsi(this.rl.getPrompt()) === stripAnsi(this.prompt);
}

/** 每次按键之后：输入还是「/ 开头、没空格」就按它筛，否则收起菜单。输入框开着时顺手把框的宽度画齐。 */
export function afterKey(drawn = true) {
  if (!this.rl) return;
  const line = this.rl.line;
  if (this.dismissed !== null && line !== this.dismissed) this.dismissed = null;
  const items = this.atMainPrompt() && line !== this.dismissed ? matchCommands(line, this.commands) : [];
  let menuChanged = false;
  if (!items.length) {
    if (this.menu) { this.menu = null; menuChanged = true; }
  } else {
    const current = this.menu && this.menu.items[this.menu.sel];
    const keep = current ? items.findIndex((c) => c.name === current.name) : -1;
    const sel = keep >= 0 ? keep : 0;
    const same = this.menu && this.menu.sel === sel && this.menu.items.length === items.length
      && this.menu.items.every((c, i) => c.name === items[i].name);
    if (!same) { this.menu = { items, sel }; menuChanged = true; }
    else this.menu = { items, sel };
  }
  if (menuChanged || this.usesComposer()) {
    if (this.usesComposer() && drawn) this.composerDirty = true;
    this.refreshComposer();
  }
}

export function menuLines() {
  if (!this.menu) return [];
  const { items, sel } = this.menu;
  const start = sel >= MENU_ROWS ? sel - MENU_ROWS + 1 : 0;
  const width = Math.max(...items.map((c) => c.name.length)) + 2;
  const room = this.cols() - 1;
  const lines = items.slice(start, start + MENU_ROWS).map((c, i) => {
    const on = start + i === sel;
    const text = fitText(`${on ? '❯' : ' '} ${c.name.padEnd(width)}${c.desc}`, room);
    return on ? this.paint.cyan(text) : this.paint.dim(text);
  });
  const more = items.length > MENU_ROWS ? ` · 共 ${items.length} 个` : '';
  lines.push(this.paint.dim(fitText(`  ↑↓ 选择 · 回车执行 · Tab 补全 · Esc 关闭${more}`, room)));
  return lines;
}

/** 菜单变了：把输入行上方那块区域重画。空闲时按需建一块只放菜单的区域，菜单收起就拆掉。 */
export function repaint() {
  if (!this.live && !this.idle) {
    if (!this.menu) return;
    // 此刻屏幕上只有输入行：当它是一块「上方 0 行」的区域，擦掉输入行再连菜单一起画
    this.idle = { partial: '', status: '', question: this.rl.getPrompt(), drawn: true, rowsAbove: 0 };
  }
  this.frame(() => {
    this.eraseLive();
    this.drawLive();
  });
  if (!this.live && !this.menu && !this.picker) this.idle = null;
}
