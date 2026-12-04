// 终端交互：读一行、问 y/n、画每一步、流式渲染回答。
//
// 输入用自己的行队列而不是 rl.question：从管道喂输入时（测试、脚本），行可能在还没问的时候就到了，
// rl.question 会把它们丢掉。队列里有就直接拿，没有就等下一行；输入结束（EOF）返回 null。
//
// ── 输入框一直在（2026-09-24 用户要的）─────────────────────────────────────────────
// 原来 agent 干活的时候 › 提示符就没了，可键盘照样能打字，打的字散落在输出中间，很突兀。
// 现在交互终端里，一轮开始后底部固定一块「活动区」：
//
//     …已经打印完的输出（永久，往上滚）…
//     正在流式输出、还没换行的那一行          ← 活动区
//     ⋯ 排队：你在它干活时发的消息
//     … 等待模型回复 5s                      （状态行）
//     › 你正在打的字                          （readline 的输入行，光标在这里）
//
// 每次有输出：先擦掉活动区（光标上移到它的顶部、清到屏幕底），把成行的输出永久打印上去，再把活动区画回来；
// 输入行交给 readline 自己重画（它知道光标在哪、字打到哪）。工作时按回车 = 排队，这一轮结束后自动发出。
// 管道输入（测试、脚本）不走这一套 —— 那里没有光标可管。
//
// ── 输入 / 弹出命令菜单（2026-09-25 用户要的）──────────────────────────────────────────
// 在主提示符上打 / 开头、还没打空格的一段，输入行上方弹出匹配的命令：↑↓ 选、回车执行、Tab 补全接着打参数、
// Esc 关掉；接着打字就接着筛。菜单就是「输入行上方的几行」，和活动区同一套擦 / 画 —— 空闲时临时建一块只放菜单的区域。
// 按键从 keypress 事件上截（把 readline 自己的监听器包一层），不碰 readline 的内部方法；菜单没开时一切照旧（↑↓ 翻历史）。
import readline from 'node:readline';
import { Markdown } from './render/markdown.js';
import { blockRows, colorEnabled, displayWidth, dumbTerminal, painter, rowsIn, termSafe } from './render/term.js';
import { COMPOSER_MARK, composerFrame, composerWindow } from './render/composer.js';
import { commandBody, hitLogIndex, wrapWidth } from './render/command-fold.js';
import { outputTail, shellDetailLines, shellSummaryLines } from './render/shell-view.js';
import { taskBlockLines, taskHit } from './render/tasks.js';
import { isImmediateMode, matchCommands } from './commands.js';
import { monotonic } from './clock.js';
import { OTHER_OPTION } from './decisions.js';

const MENU_ROWS = 8;
// 同步输出（DEC 2026）：支持的终端在 h 与 l 之间攒着不画，整块换帧；不支持的按规矩忽略不认识的私有模式。
const SYNC_BEGIN = '\u001b[?2026h';
const SYNC_END = '\u001b[?2026l';
// 括号粘贴（DEC 2004）：开着它，终端把粘贴的内容包在 ESC[200~ … ESC[201~ 里，Node 的 keypress 认成 paste-start / paste-end
const PASTE_ON = '\u001b[?2004h';
const PASTE_OFF = '\u001b[?2004l';
// 鼠标点一下展开命令（SGR 1006）。默认不开：开着它终端就把鼠标交给程序，拖选、复制都不灵了
// （Terminal.app 里按 Shift 也选不了，用户 2026-12-02：「鼠标不能选文本然后复制」）。ZHIQU_MOUSE=1 才开；展开长命令用 Ctrl+O。
const MOUSE_ON = '\u001b[?1000h\u001b[?1006h';
const MOUSE_OFF = '\u001b[?1000l\u001b[?1006l';
const LOG_KEEP = 3000;
/** 粘贴超过这么长（或者有换行）就在输入行里放一个占位，回车时换回原文。 */
const PASTE_INLINE_MAX = 500;
const PASTE_TOKEN = /\[粘贴 #(\d+) · \d+ (?:行|字)\]/g;
const plain = (s) => String(s).replace(/\u001b\[[0-9;]*m/g, '');

/** 截到终端宽度以内（按显示宽度，中文算两格），截了就加 …：菜单一项一行，说明太长折成几行的话菜单就散了。
 *  （擦除不靠它 —— 擦的时候本来就按每行实际折成几行算。） */
function fit(text, width) {
  if (displayWidth(text) <= width) return text;
  let out = '';
  for (const ch of text) {
    if (displayWidth(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

export const PROMPT = '› ';

// 思考中的像素图案（用户 2026-09-28 要的「动态的小的像素图案来表示在思考」）：4 格点阵字符，高度像均衡器一样起伏。
const PIXELS = ['\u28c0', '\u28e4', '\u28f6', '\u28ff'];   // ⣀ ⣤ ⣶ ⣿
const WAVE = [0, 1, 2, 3, 2, 1];
const THINKING_FRAME_MS = 120;

export function pixelFrame(tick, cells = 4) {
  let out = '';
  for (let i = 0; i < cells; i++) out += PIXELS[WAVE[(tick + i) % WAVE.length]];
  return out;
}

/** 多行 / 很长的输入只留一行摘要（排队的那一行、记录里的「› …」）。 */
export function briefInput(text) {
  const s = String(text);
  const lines = s.split('\n');
  if (lines.length > 1) return `${lines[0].length > 60 ? `${lines[0].slice(0, 60)}…` : lines[0]} …（共 ${lines.length} 行）`;
  return s.length > 200 ? `${s.slice(0, 60)}… （共 ${s.length} 字）` : s;
}

export class Ui {
  constructor({ input = process.stdin, output = process.stdout, color, interactive, commands = [], composer = false } = {}) {
    this.input = input;
    this.output = output;
    this.color = color ?? colorEnabled(output);
    this.paint = painter(this.color);
    this.queue = [];
    this.waiters = [];
    this.chooseChain = Promise.resolve();
    this.chooseEpoch = 0;
    this.closed = false;
    this.onInterrupt = null;
    this.interactive = interactive ?? Boolean(input.isTTY && output.isTTY);
    this.live = null;        // { partial, status, question, queuedShown }
    this.prompt = PROMPT;
    this.commands = commands;
    this.menu = null;        // { items, sel }：输入 / 时弹出的命令菜单
    this.decision = null;
    this.picker = null;
    this.idle = null;        // 空闲（没在干活）时只放菜单的那块区域，形状和 live 一样
    this.dismissed = null;   // Esc 关掉菜单时的那段输入：原样不再弹，接着打字才再弹
    this.pasting = null;     // 括号粘贴进行中攒的文字
    this.pastes = new Map(); // 占位编号 → 原文
    this.pasteSeq = 0;
    this.burst = null;       // 同一批到达的几行（终端不支持括号粘贴时的兜底）：{ waiter, lines } 或 { queued: true } 或 { steer: true, lines }
    // 干活中途补充（第一百五十一轮，docs/steer-plan.md 第 2 步）：一轮在跑、调用方给了 steerTo 时，回车 = 补充给这一轮，Tab = 排到下一轮。
    // steerTo(text) 返回 false（这一轮在收尾，箱子关了）就退回排队。steering：已经补进去、模型还没读到的（显示在输入框上方）
    this.steerTo = null;
    this.steering = [];
    this.onLiveSlash = null;
    this.composer = Boolean(composer) && this.interactive;
    this.composing = false;
    this.composerDirty = false;
    this.composerCols = null;
    this.bannerRender = null;
    this.bannerLineCount = 0;
    this.bannerLogStart = 0;
    this.bannerTimer = null;
    this.cursorHidden = false;
    this.blocks = [];
    this.shells = [];          // 这一段里跑过 / 列过的命令（Ctrl+O 的详情页按它画；第二百四十轮）
    this.runShells = [];       // 正在跑的：画在活动区里，计时、Ctrl+B
    this.shellTimer = null;
    this.detail = null;        // Ctrl+O 的详情页开着时：{ realWrite, buffered, scroll, timer }
    this.log = [];
    this.hold = '';
    this.mouseBuf = '';
    this.mouseOn = false;
    this.cursorWait = null;
    this.taskProvider = null;
    this.taskTimer = null;
    this.pendingStep = null;   // 还在跑的那一步：它的点在闪，出了结果再换成绿 / 红
    this.stepTimer = null;
    this.currentTasks = [];
    this.taskSpans = [];
    this.openTasks = new Set();
    this.taskSig = '';
    this.framing = false;
    const self = this;
    this.status = {
      set(text) { self.setStatus(text); },
      clear() { self.setStatus(''); },
    };
  }

  start() {
    if (this.rl) return;
    this.rl = readline.createInterface({ input: this.input, output: this.output, terminal: this.interactive, historySize: 200 });
    this.rl.on('line', (line) => this.onLine(line));
    this.rl.on('close', () => {
      this.closed = true;
      if (this.decision) this.finishDecision({ cancelled: true, answers: [] });
      if (this.picker) this.finishPick(null);
      this.dropQuestion('（输入结束，按不同意算）');
      for (const w of this.waiters.splice(0)) w.resolve(null);
    });
    this.rl.on('SIGINT', () => {
      if (this.picker) this.finishPick(null);
      if (this.onInterrupt) this.onInterrupt();
    });
    if (this.interactive) {
      this.installKeys();
      this.installResize();
      this.output.write(PASTE_ON);
      this.pasteMode = true;
      if (!dumbTerminal() && process.env.ZHIQU_MOUSE === '1') this.enableMouse();
      // 进程被异常带走时也把括号粘贴关掉（只对真终端；测试里的输出流不挂）
      if (this.output === process.stdout) process.once('exit', () => {
        if (this.pasteMode) process.stdout.write(PASTE_OFF);
        if (this.cursorHidden) process.stdout.write('\u001b[?25h');
      });
    }
  }

  // ── 按键：粘贴、命令菜单 ─────────────────────────────────────────────────

  installKeys() {
    const input = this.input;
    const originals = input.listeners('keypress');
    input.removeAllListeners('keypress');
    input.on('keypress', (s, key) => {
      if (this.closed) return;
      if (this.mouseKey(key || {})) return;
      if (this.detail) { this.detailKey(s, key || {}); return; }
      if (key && key.ctrl && key.name === 'o' && !key.meta) { this.openDetail(); return; }
      if (key && key.ctrl && key.name === 'b' && !key.meta && this.backgroundShell()) return;
      if (this.decisionKey(s, key || {})) return;
      if (this.pickKey(s, key || {})) return;
      if (this.pasteKey(s, key || {})) return;
      if (this.menuKey(key || {})) return;
      if (this.liveKey(key || {})) return;
      const k = key || {};
      // 回车、Ctrl+C / D / L 照旧让 readline 自己写（换行、收尾、清屏都靠它）；其余的键只改字，框自己重画
      const own = k.name === 'return' || k.name === 'enter' || (k.ctrl && ['c', 'd', 'l'].includes(k.name));
      const drawn = own ? (originals.forEach((listener) => listener.call(input, s, key)), true)
        : this.quietly(() => { for (const listener of originals) listener.call(input, s, key); });
      this.afterKey(drawn);
    });
  }

  /**
   * 拖窗口改了终端宽度（SIGWINCH）：活动区的行数是按画它时的宽度数的，宽度一变就不对了 ——
   * 原来下一次刷状态行（思考中每 120ms 一次）就按旧行数往上挪，窄了擦不干净、宽了擦进上面的输出。
   * 现在按新宽度擦掉、重画。还在启动页时，连续尺寸变化合并成一次，停下后从启动大框
   * 的起始行往下清理重画，不把中间帧写进滚动历史；开始干活后仍按活动区增量重画。
   * readline 自己也听 resize，但它按旧宽度的 prevRows 往上挪、只重画输入行 —— 和这里抢着挪光标，
   * 所以把它的监听器接过来：活动区在的时候由这里整块重画（输入行在其中）；只有输入行（在等人打字）时按新宽度挪、
   * 让它重画；屏幕上什么都没在画时照旧交给它。
   */
  installResize() {
    const output = this.output;
    if (typeof output.on !== 'function') return;
    const originals = output.listeners('resize');
    for (const listener of originals) output.removeListener('resize', listener);
    this.resizeListener = () => {
      if (this.closed) return;
      if (this.detail) { this.detail.resized = true; this.renderDetail(); return; }
      if (this.scheduleBannerRedraw()) return;
      const l = this.live || this.idle;
      const composerRows = this.usesComposer() ? this.composerResizeRows() : null;
      if (!l || !l.drawn) {
        if (!this.waiters.length) { for (const listener of originals) listener.call(output); return; }
        // 只有输入行在屏幕上：readline 自己重画时按旧宽度的行数往上挪，重排之后差一行就留一份打了一半的字。按新宽度挪
        this.frame(() => {
          const up = composerRows == null ? this.rl.getCursorPos().rows : composerRows;
          if (up > 0) output.write(`\u001b[${up}A`);
          else if (up < 0) output.write(`\u001b[${-up}B`);
          output.write('\r\u001b[J');
          this.promptAgain();
          if (this.usesComposer()) this.paintComposerTail();
        });
        return;
      }
      this.frame(() => {
        l.rowsAbove = this.aboveLines().reduce((n, line) => n + this.rowsOf(line), 0);
        this.eraseLive(0, composerRows);
        this.drawLive();
      });
    };
    output.on('resize', this.resizeListener);
  }

  /**
   * 括号粘贴：粘贴的内容自己攒着，不交给 readline —— 交给它的话，内容里的每个换行都是一次回车，
   * 一段五行的报错就成了五条消息（原来就是这样：第一行立刻发出，其余每行各排成一轮）。
   */
  pasteKey(s, key) {
    if (key.name === 'paste-start') { this.pasting = ''; return true; }
    if (this.pasting === null) return false;
    if (key.name === 'paste-end') {
      const text = this.pasting.replace(/\r\n?/g, '\n');
      this.pasting = null;
      this.insertPaste(text);
      return true;
    }
    if (typeof s === 'string') this.pasting += s;
    return true;
  }

  /** 短的一行原样进输入行；有换行或者很长就放一个占位，回车时换回原文。 */
  insertPaste(text) {
    if (!text) return;
    this.afterKey(this.quietly(() => this.rl.write(this.pasteSlot(text))));
  }

  /**
   * 输入框开着时，让 readline 只改 rl.line / rl.cursor、不往屏幕上画；返回 readline 有没有画。
   * 框只显示光标附近的一行，readline 却按整段原文算光标在第几行：退格、方向键、翻历史时它整行重画，
   * 先按它记的行数往上挪 —— 和框的位置对不上，每按一下就吞掉框上面一行输出（用户 2026-12-03：「连续按两下删除键就把上面一行吞掉」）；
   * 字长过一行之后，打字也一样。readline 不画，光标就一直停在框里那一行，接着由框整块重画。
   */
  quietly(fn) {
    if (!this.usesComposer()) { fn(); return true; }
    const output = this.rl.output;
    this.rl.output = null;
    try { fn(); } finally { this.rl.output = output; }
    return false;
  }

  /** 输入行里放什么：短的一行原样；有换行或者很长就是一个占位（回车时 expandPastes 换回原文）。 */
  pasteSlot(text) {
    const lines = text.split('\n');
    if (lines.length === 1 && text.length <= PASTE_INLINE_MAX) return text;
    const n = ++this.pasteSeq;
    this.pastes.set(n, text);
    if (this.pastes.size > 50) this.pastes.delete(this.pastes.keys().next().value);
    return lines.length > 1 ? `[粘贴 #${n} · ${lines.length} 行]` : `[粘贴 #${n} · ${text.length} 字]`;
  }

  /**
   * Ctrl+C 停下时，排队的消息放回输入框、不发。原来停下之后它们照样被自动发出去，新的一轮又干起来了 ——
   * 按 Ctrl+C 的人要的是停（第十三轮真终端实测：排了一句「顺便改个颜色」再按 Ctrl+C，模型接着就去改颜色了）。
   * 放回输入框：回车就发，也可以先改；正打着的字接在后面。多条、多行的照粘贴那样放一个占位。
   */
  unqueue() {
    if (!this.interactive || this.closed || !this.queue.length) return;
    const text = this.queue.splice(0).join('\n');
    this.frame(() => {
      const typed = this.rl.line;
      if (typed) this.setLine('');
      this.rl.write(this.pasteSlot(text));
      if (typed) this.rl.write(` ${typed}`);
      if (this.live) {
        this.eraseLive();
        this.drawLive();          // 输入框上方那几行「⋯ 排队：…」跟着没了
      }
    });
  }

  expandPastes(line) {
    return String(line).replace(PASTE_TOKEN, (token, n) => (this.pastes.has(Number(n)) ? this.pastes.get(Number(n)) : token));
  }

  /** 菜单开着时的按键；返回 true = 这个键是菜单的，不交给 readline。 */
  menuKey(key) {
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
  atMainPrompt() {
    if (this.picker || this.decision) return false;
    if (this.live) return !this.live.question;
    if (this.composing) return true;
    return plain(this.rl.getPrompt()) === plain(this.prompt);
  }

  /** 每次按键之后：输入还是「/ 开头、没空格」就按它筛，否则收起菜单。输入框开着时顺手把框的宽度画齐。 */
  afterKey(drawn = true) {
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

  /** 把输入行换成 text（光标在末尾）。走 rl.write 这个公开接口。 */
  /**
   * 只换输入行的内容、不让 readline 自己重画 —— 接着由调用方整块重画活动区时用。
   * setLine 走 rl.write，readline 会立刻在光标处补画一次提示符：决策面板收起时这一下把「│ › 」打在答案摘要
   * 下面，紧跟着画的输入框上边框接在它后面，屏幕比记的多出一行，之后的「⎿」、步骤点全错一行（用户 2026-12-02）。
   */
  setLineQuiet(text) {
    this.rl.line = String(text || '');
    this.rl.cursor = this.rl.line.length;
  }

  setLine(text) {
    this.rl.write(null, { ctrl: true, name: 'e' });
    this.rl.write(null, { ctrl: true, name: 'u' });
    this.rl.write(text);
  }

  menuLines() {
    if (!this.menu) return [];
    const { items, sel } = this.menu;
    const start = sel >= MENU_ROWS ? sel - MENU_ROWS + 1 : 0;
    const width = Math.max(...items.map((c) => c.name.length)) + 2;
    const room = this.cols() - 1;
    const lines = items.slice(start, start + MENU_ROWS).map((c, i) => {
      const on = start + i === sel;
      const text = fit(`${on ? '❯' : ' '} ${c.name.padEnd(width)}${c.desc}`, room);
      return on ? this.paint.cyan(text) : this.paint.dim(text);
    });
    const more = items.length > MENU_ROWS ? ` · 共 ${items.length} 个` : '';
    lines.push(this.paint.dim(fit(`  ↑↓ 选择 · 回车执行 · Tab 补全 · Esc 关闭${more}`, room)));
    return lines;
  }

  /** 菜单变了：把输入行上方那块区域重画。空闲时按需建一块只放菜单的区域，菜单收起就拆掉。 */
  repaint() {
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

  onLine(raw) {
    // 屏幕上的是占位（raw），交出去的是原文（line）
    const line = this.expandPastes(raw);
    this.frame(() => this.handleLine(raw, line));
  }

  handleLine(raw, line) {
    if (this.live) {
      // readline 在回车时已经写了 \r\n、把输入行留在了原处：先把「活动区 + 那一行」擦掉再重画。
      // 那一行的前缀是<b>当时显示的</b>那个 —— 正在问问题时是问题本身，长问题会折成几行，按「› 」算就擦少了
      const shown = this.live.question || (this.rl && this.rl.getPrompt()) || this.prompt;
      const inputRows = this.usesComposer() ? 2 : blockRows(shown + raw, this.cols());
      this.eraseLive(inputRows);
      const w = this.waiters.find((x) => x.fresh) || (this.live.question ? null : this.waiters[0]);
      if (w) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        const question = this.live.question;
        this.live.question = null;
        if (question) {
          // 问题连同回答留在屏幕上：批准了什么计划、同意写了哪个文件，事后翻得到。
          // 原来整行跟着活动区一起擦掉，一个字不留。流式输出停在半行时先换行，免得回答粘在那半行后面
          this.write(`${this.live.partial ? '\n' : ''}${question}${line}\n`);
        } else {
          this.drawLive();
        }
        w.resolve(line);
        return;
      }
      // /mode 马上换档，不等这一轮结束。其它 / 开头的仍排队。
      if (!this.live.question && this.onLiveSlash && isImmediateMode(line)) {
        const text = line.trim();
        const fn = this.onLiveSlash;
        this.drawLive();
        setImmediate(() => fn(text));
        return;
      }
      // 回车 = 补充给这一轮（命令和同一批里跟在排队后面的那几行照旧排队）
      const steerable = this.steerTo && !(this.burst && this.burst.queued) && !line.trim().startsWith('/');
      if (steerable && (line.trim() || (this.burst && this.burst.steer))) this.steer(line);
      else if (line.trim() || (this.burst && this.burst.queued)) this.enqueue(line);
      this.drawLive();
      return;
    }
    // 空闲时主提示符上的回车。同一批到达的几行合成一条：终端不支持括号粘贴（旧的 Windows 控制台）时，
    // 粘贴的多行文字就是这样到的 —— 人一行一行打，两次回车不可能落在同一批里。
    if (this.burst && this.burst.waiter) { this.burst.lines.push(line); return; }
    const w = this.waiters.shift();
    if (!w) { this.enqueue(line); return; }
    if (!this.idle && this.usesComposer()) {
      // 回车已经走到下边框：上边框和输入行也一起收掉，原输入只留一行普通历史。
      this.composing = false;
      this.output.write('\u001b[2A\r\u001b[J');
      this.rl.prevRows = 0;
      if (line) this.writeNow(`${this.paint.bold('›')} ${briefInput(line)}\n`);
    }
    if (!this.interactive || w.fresh) { w.resolve(line); return; }
    this.burst = { waiter: w, lines: [line] };
    setImmediate(() => {
      const b = this.burst;
      this.burst = null;
      b.waiter.resolve(b.lines.join('\n'));
    });
  }

  /**
   * 补充给这一轮。同一批到达的几行（终端不支持括号粘贴时粘进来的）合成一句再交：攒到下一个 setImmediate。
   * 交不进去（这一轮在收尾）就排队，成为下一句。
   */
  steer(line) {
    if (this.burst && this.burst.steer) { this.burst.lines.push(line); return; }
    const mark = { steer: true, lines: [line] };
    this.burst = mark;
    this.steering.push(mark);
    setImmediate(() => {
      if (this.burst === mark) this.burst = null;
      const text = mark.lines.join('\n').trim();
      mark.lines = [text];
      const accepted = Boolean(text) && Boolean(this.steerTo) && this.steerTo(text) !== false;
      if (!accepted) {
        this.steering.splice(this.steering.indexOf(mark), 1);
        if (text) this.queue.push(text);
      } else {
        mark.sent = true;
      }
      if (this.live) this.frame(() => { this.eraseLive(); this.drawLive(); });
    });
  }

  /** 模型读到了（循环把它们倒进了上下文）：从输入框上方拿掉，在输出里留一行「↳ 补充：…」 */
  steerDelivered(items) {
    this.frame(() => {
      for (const text of items) {
        const at = this.steering.findIndex((m) => m.sent);
        if (at >= 0) this.steering.splice(at, 1);
        const first = String(text).split('\n')[0];
        this.writeNow(`${this.paint.dim('↳ 补充：')}${termSafe(first.length > 120 ? `${first.slice(0, 120)}…` : first, { singleLine: true })}${String(text).includes('\n') ? this.paint.dim('（多行）') : ''}\n`);
      }
    });
  }

  /**
   * 这一轮结束（或被停下）了还没读到的补充：放到排队的最前面。正常结束时它们就是下一句（用户定的：没赶上就接着发）；
   * Ctrl+C 时调用方紧接着 unqueue，连同排队的一起放回输入框、不发。之后回车就是排队（不再补给这一轮）。
   */
  reclaimSteers() {
    this.steerTo = null;
    const left = this.steering.splice(0).map((m) => m.lines.join('\n').trim()).filter(Boolean);
    if (this.burst && this.burst.steer) this.burst = null;
    if (left.length) this.queue.unshift(...left);
  }

  /** 干活时的 Tab：把正在打的这句排到下一轮（不补给这一轮）。菜单开着时 Tab 是补全，轮不到这里 */
  liveKey(key) {
    if (key.name !== 'tab' || !this.live || this.live.question) return false;
    const line = this.expandPastes(this.rl.line || '');
    if (!line.trim()) return true;   // 空的：吞掉，不往输入行里插一个制表符
    this.frame(() => {
      this.setLine('');
      this.queue.push(line);
      this.eraseLive();
      this.drawLive();
    });
    return true;
  }

  /** 排队；同一批到达的几行并进上一条。 */
  enqueue(line) {
    if (this.interactive && this.burst && this.burst.queued && this.queue.length) {
      this.queue[this.queue.length - 1] += `\n${line}`;
      return;
    }
    this.queue.push(line);
    if (this.interactive) {
      const mark = { queued: true };
      this.burst = mark;
      setImmediate(() => { if (this.burst === mark) this.burst = null; });
    }
  }

  /**
   * 一帧：fn 里所有的写（包括 readline 重画输入行）攒成一次写出去，外面包一层同步输出。
   * 由来（2026-09-27 用户报的「输入之后、显示模型处理之前，输入框会短暂不见」）：擦、打、画原来是分开的几次写，
   * 终端在两次写之间刷一帧，那一帧里就没有输入框 —— 等模型时状态行每秒刷一次，流式输出每个增量一次，一直在闪。
   */
  frame(fn) {
    if (this.framing || !this.interactive) return fn();
    const out = this.output;
    const own = Object.prototype.hasOwnProperty.call(out, 'write');
    const original = out.write;
    let buf = '';
    out.write = (chunk, encoding, cb) => {
      buf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const done = typeof encoding === 'function' ? encoding : cb;
      if (typeof done === 'function') process.nextTick(done);
      return true;
    };
    this.framing = true;
    try {
      return fn();
    } finally {
      this.framing = false;
      if (own) out.write = original; else delete out.write;
      if (buf) out.write(`${SYNC_BEGIN}${buf}${SYNC_END}`);
    }
  }

  // ── 读输入 ─────────────────────────────────────────────────────────────

  /**
   * 读一行；输入结束返回 null。
   * fresh：只要问出来之后新打的那一行（权限确认用）—— 工作时排队的消息不是对「写入 a.js？」的回答。
   * 管道输入没有「排队」这回事，一律按顺序拿。
   */
  ask(prompt = '', { fresh = false } = {}) {
    this.start();
    const useQueue = !(fresh && this.interactive);
    if (useQueue && this.queue.length) {
      const line = this.queue.shift();
      if (prompt && !this.interactive) this.output.write(`${prompt}${line}\n`);
      return Promise.resolve(line);
    }
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter = {
        fresh: fresh && this.interactive,
        resolve: (line) => {
          if (!this.interactive && line != null) this.output.write(`${line}\n`);
          resolve(line);
        },
      };
      this.waiters.push(waiter);
      if (this.live) {
        this.frame(() => {
          this.eraseLive();
          this.live.question = prompt;
          this.drawLive();
        });
      } else if (this.interactive) {
        // 保留光标（第一百五十一轮）：Ctrl+C 放回输入框的字（排队的、没送到的补充）光标原来回到行首，接着打的字跑到前面去
        if (this.usesComposer()) this.promptAgain(prompt || this.prompt);
        else {
          this.rl.setPrompt(prompt || this.prompt);
          this.rl.prompt(true);
        }
      } else if (prompt) {
        this.output.write(prompt);
      }
    });
  }

  pick(options) {
    if (!this.interactive || this.closed || this.picker || this.decision) return Promise.resolve(null);
    const items = Array.isArray(options && options.items) ? options.items : [];
    if (!items.length) return Promise.resolve(null);
    this.start();
    return new Promise((resolve) => {
      const draft = this.rl.line;
      this.frame(() => {
        this.setLine('');
        this.menu = null;
        const selected = Number.isInteger(options.selected) ? options.selected : 0;
        this.picker = { ...options, items, index: (selected + items.length) % items.length, draft, resolve, done: false };
        if (!this.live) this.idle = { partial: '', status: '', question: null, drawn: false, rowsAbove: 0 };
        this.setPickerPrompt();
        this.eraseLive();
        this.drawLive();
      });
    });
  }

  pickKey(_s, key) {
    const p = this.picker;
    if (!p) return false;
    if (key.ctrl && (key.name === 'c' || key.name === 'd')) return false;
    if (key.name === 'up' || key.name === 'down') {
      const delta = key.name === 'up' ? -1 : 1;
      p.index = (p.index + delta + p.items.length) % p.items.length;
      p.notice = '';
      this.repaintPicker();
      return true;
    }
    if (key.name === 'left' || key.name === 'right') {
      if (p.horizontal) {
        try { p.horizontal(key.name === 'left' ? -1 : 1, p); }
        catch (e) { p.notice = String(e && e.message || e); }
        this.repaintPicker();
      }
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      const entry = p.items[p.index];
      this.finishPick(Object.prototype.hasOwnProperty.call(entry, 'value') ? entry.value : entry);
      return true;
    }
    if (key.name === 'escape') { this.finishPick(null); return true; }
    return true;
  }

  setPickerPrompt() {
    const region = this.live || this.idle;
    if (region && this.picker) region.question = this.picker.prompt || '请选择 › ';
  }

  repaintPicker() {
    if (!this.picker) return;
    this.frame(() => {
      this.setPickerPrompt();
      this.eraseLive();
      this.drawLive();
    });
  }

  pickerLines() {
    const p = this.picker;
    if (!p) return [];
    const room = this.cols() - 1;
    const safeFit = (value) => fit(termSafe(String(value), { singleLine: true }), room);
    const lines = [this.paint.bold(safeFit(p.title || '请选择'))];
    const start = p.index >= MENU_ROWS ? p.index - MENU_ROWS + 1 : 0;
    p.items.slice(start, start + MENU_ROWS).forEach((entry, i) => {
      const at = start + i, on = at === p.index;
      const current = entry.current ? ' ✓' : '';
      const description = entry.description ? `  ${entry.description}` : '';
      const line = safeFit(`${on ? '❯' : ' '} ${entry.label}${current}${description}`);
      lines.push(on ? this.paint.cyan(line) : entry.muted ? this.paint.dim(line) : line);
    });
    const details = typeof p.detail === 'function' ? p.detail(p) : p.detail;
    for (const line of (Array.isArray(details) ? details : details ? [details] : [])) {
      for (const part of String(line).split('\n')) lines.push(this.paint.dim(safeFit(part)));
    }
    if (p.notice) lines.push(this.paint.yellow(safeFit(p.notice)));
    const hint = p.hint || (p.horizontal ? '↑↓ 选择 · ←→ 调整 · Enter 应用 · Esc 取消' : '↑↓ 选择 · Enter 确认 · Esc 取消');
    const more = p.items.length > MENU_ROWS ? ` · 共 ${p.items.length} 个` : '';
    lines.push(this.paint.dim(safeFit(`${hint}${more}`)));
    return lines;
  }

  finishPick(value) {
    const p = this.picker;
    if (!p || p.done) return;
    p.done = true;
    this.frame(() => {
      this.eraseLive();
      if (this.live) this.live.question = null;
      if (this.idle) this.idle = null;
      this.picker = null;
      if (!this.closed) {
        this.setLine(p.draft);
        if (this.live) this.drawLive();
        else this.promptAgain();
      }
      p.resolve(value);
    });
  }

  decide(questions, { signal } = {}) {
    const epoch = this.chooseEpoch;
    const live = () => epoch === this.chooseEpoch && !(signal && signal.aborted);
    const turn = this.chooseChain.then(() => (live() ? this.decideNow(questions, { signal }) : { cancelled: true, answers: [] }));
    this.chooseChain = turn.catch(() => {});
    return turn;
  }

  decideNow(questions, { signal } = {}) {
    if (!this.interactive || this.closed) return Promise.resolve({ cancelled: true, answers: [] });
    this.start();
    return new Promise((resolve) => {
      const draft = this.rl.line;
      this.frame(() => {
        this.setLine('');
        this.menu = null;
        this.decision = { questions, index: 0, selected: 0, answers: new Map(), editing: false, notice: '', draft, resolve, signal: signal || null, onAbort: null };
        this.decision.selected = this.decisionFocus();
        if (!this.live) this.idle = { partial: '', status: '', question: null, drawn: false, rowsAbove: 0 };
        this.setDecisionPrompt();
        this.eraseLive();
        this.drawLive();
        if (signal) {
          this.decision.onAbort = () => this.finishDecision({ cancelled: true, answers: [] });
          signal.addEventListener('abort', this.decision.onAbort, { once: true });
        }
      });
    });
  }

  decisionEntries(question) {
    return [
      ...question.options,
      ...(question.allowOther ? [{ id: OTHER_OPTION, label: '其他输入…' }] : []),
      { id: '__submit__', label: '提交答案' },
    ];
  }

  decisionFocus() {
    const d = this.decision;
    const question = d.questions[d.index];
    const answer = d.answers.get(question.id);
    if (answer) {
      if (answer.optionId === OTHER_OPTION) return question.options.length;
      const at = question.options.findIndex((option) => option.id === answer.optionId);
      if (at >= 0) return at;
    }
    const recommended = question.options.findIndex((option) => option.recommended);
    return recommended >= 0 ? recommended : 0;
  }

  decisionKey(_s, key) {
    const d = this.decision;
    if (!d) return false;
    if ((key.ctrl && (key.name === 'c' || key.name === 'd'))) return false;
    if (d.editing) {
      if (key.name === 'escape') {
        const twice = key.sequence === '\u001b\u001b';
        d.editing = false;
        d.notice = '';
        this.setLine('');
        this.setDecisionPrompt();
        if (twice) this.finishDecision({ cancelled: true, answers: [] });
        else this.repaintDecision();
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') {
        const otherText = String(this.rl.line || '').trim();
        if (!otherText) {
          d.notice = '其他输入不能为空';
        } else if (otherText.length > 2000) {
          d.notice = '其他输入最多 2000 字';
        } else {
          const question = d.questions[d.index];
          d.answers.set(question.id, { questionId: question.id, optionId: OTHER_OPTION, otherText });
          d.editing = false;
          d.notice = '';
          this.setLine('');
          this.setDecisionPrompt();
          this.advanceDecision();
        }
        this.repaintDecision();
        return true;
      }
      return false;
    }
    const entries = this.decisionEntries(d.questions[d.index]);
    if (key.name === 'up' || key.name === 'down') {
      const delta = key.name === 'up' ? -1 : 1;
      d.selected = (d.selected + delta + entries.length) % entries.length;
      d.notice = '';
      this.repaintDecision();
      return true;
    }
    if (key.name === 'left' || key.name === 'right') {
      const delta = key.name === 'left' ? -1 : 1;
      d.index = (d.index + delta + d.questions.length) % d.questions.length;
      d.selected = this.decisionFocus();
      d.notice = '';
      this.repaintDecision();
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      this.acceptDecision();
      return true;
    }
    if (key.name === 'escape') {
      this.finishDecision({ cancelled: true, answers: [] });
      return true;
    }
    return true;
  }

  acceptDecision() {
    const d = this.decision;
    const question = d.questions[d.index];
    const entries = this.decisionEntries(question);
    const picked = entries[d.selected];
    if (picked.id === '__submit__') {
      const missing = d.questions.length - d.answers.size;
      if (missing) {
        d.notice = `还有 ${missing} 题未答，不能提交`;
        this.repaintDecision();
        return;
      }
      const answers = d.questions.map((q) => d.answers.get(q.id));
      this.finishDecision({ cancelled: false, answers });
      return;
    }
    if (picked.id === OTHER_OPTION) {
      d.editing = true;
      d.notice = '';
      const previous = d.answers.get(question.id);
      this.setLine(previous && previous.optionId === OTHER_OPTION ? previous.otherText : '');
      this.setDecisionPrompt();
      this.repaintDecision();
      return;
    }
    d.answers.set(question.id, { questionId: question.id, optionId: picked.id });
    d.notice = '';
    this.advanceDecision();
    this.repaintDecision();
  }

  advanceDecision() {
    const d = this.decision;
    const unanswered = d.questions.findIndex((q) => !d.answers.has(q.id));
    if (unanswered >= 0) {
      d.index = unanswered;
      d.selected = this.decisionFocus();
      return;
    }
    d.selected = this.decisionEntries(d.questions[d.index]).length - 1;
  }

  setDecisionPrompt() {
    const region = this.live || this.idle;
    if (region && this.decision) region.question = this.decision.editing ? '其他输入（Enter 保存，Esc 返回）› ' : '请选择 › ';
  }

  repaintDecision() {
    if (!this.decision) return;
    this.frame(() => {
      this.setDecisionPrompt();
      this.eraseLive();
      this.drawLive();
    });
  }

  decisionLines() {
    const d = this.decision;
    const question = d.questions[d.index];
    const room = this.cols() - 1;
    const safeFit = (value) => fit(termSafe(String(value), { singleLine: true }), room);
    const lines = [this.paint.bold(safeFit(`${question.header ? `【${question.header}】` : ''}第 ${d.index + 1} / ${d.questions.length} 题`))];
    lines.push(safeFit(question.question));
    const entries = this.decisionEntries(question);
    entries.forEach((entry, index) => {
      const on = index === d.selected && !d.editing;
      const submit = entry.id === '__submit__';
      const other = entry.id === OTHER_OPTION;
      const answer = d.answers.get(question.id);
      const chosen = answer && answer.optionId === entry.id;
      let label = entry.label;
      if (entry.recommended) label += '（推荐）';
      if (other && chosen) label = `其他输入：${answer.otherText}`;
      if (submit) {
        const missing = d.questions.length - d.answers.size;
        label = missing ? `提交答案（还有 ${missing} 题未答）` : '提交答案';
      }
      const line = safeFit(`${on ? '❯' : ' '} ${label}${chosen && !submit && !other ? ' ✓' : ''}`);
      lines.push(on ? this.paint.cyan(line) : submit || (other && d.editing) ? this.paint.dim(line) : line);
      if (entry.description) lines.push(this.paint.dim(safeFit(`   ${entry.description}`)));
    });
    if (d.notice) lines.push(this.paint.yellow(safeFit(d.notice)));
    lines.push(this.paint.dim(safeFit(d.editing ? 'Enter 保存 · Esc 返回' : '↑↓ 选择 · Enter 确认 · ←→ 切题 · Esc 取消')));
    return lines;
  }

  finishDecision(outcome) {
    const d = this.decision;
    if (!d) return;
    if (d.onAbort && d.signal) d.signal.removeEventListener('abort', d.onAbort);
    d.onAbort = null;
    const lines = [];
    if (outcome.cancelled) {
      lines.push('（已取消这次决策，没有选择任何方案）');
    } else {
      lines.push(`已提交 ${d.questions.length} 个问题的答案：`);
      d.questions.forEach((question, index) => {
        const answer = outcome.answers[index];
        const option = question.options.find((item) => item.id === answer.optionId);
        const chosen = answer.optionId === OTHER_OPTION ? `其他输入：${answer.otherText}` : `${option.label}${option.recommended ? '（推荐）' : ''}`;
        lines.push(`${index + 1}. ${question.question} → ${chosen}`);
      });
    }
    this.frame(() => {
      this.eraseLive();
      if (this.live) this.live.question = null;
      if (this.idle) this.idle = null;
      this.decision = null;
      const summary = `${lines.map((line) => termSafe(line)).join('\n')}\n`;
      if (this.live) this.writeNow(summary);
      else this.output.write(summary);
      if (!this.closed) {
        this.setLineQuiet(d.draft);
        // writeNow 在干活时已经擦掉、写摘要、把活动区（含输入框）重画过一次；再画就在光标处叠出第二个框
        if (this.live) { if (!this.live.drawn) this.drawLive(); }
        else this.promptAgain();
      }
      d.resolve(outcome);
    });
  }

  /**
   * 问一个单字母的选择；输入结束、或者回答不在选项里时返回 fallback。
   * 一次只问一个（第一百二十轮）：几个子 agent 同时要确认时，原来两个问题一起挂着 —— 屏幕上是后一个，回车交给的是前一个，
   * 看着「写入 b.js？」按 y，批准的是 a.js。排队一个一个问；Ctrl+C 作废问题时，还排着没问出来的也一并按不同意。
   */
  choose(question, options, fallback, { signal } = {}) {
    const epoch = this.chooseEpoch;
    const live = () => epoch === this.chooseEpoch && !(signal && signal.aborted);
    const turn = this.chooseChain.then(() => (live() ? this.chooseNow(question, options, fallback, { signal }) : fallback));
    this.chooseChain = turn.catch(() => {});
    return turn;
  }

  /**
   * signal：问的那一方停了（子 agent 被停掉，第一百二十六轮 review）—— 正问着的收起来、按 fallback，排着的轮到时不问。
   * 原来只有 Ctrl+C 作废问题：子 agent 被 close_agent / 一句话结束停掉以后，它的问题照样挂着，主 agent 收不了尾，
   * 按 y 也算不同意，接着打的下一句话被当成回答吃掉。
   */
  async chooseNow(question, options, fallback, { signal } = {}) {
    const asked = this.ask(`${question} ${options.map((o) => this.paint.bold(`[${o.key}]`) + ` ${o.label}`).join('  ')} › `, { fresh: true });
    let onAbort = null;
    if (signal) {
      const waiter = this.waiters[this.waiters.length - 1];
      onAbort = () => {
        const at = this.waiters.indexOf(waiter);
        if (at < 0) return;                 // 已经答了
        this.waiters.splice(at, 1);
        this.dropQuestion('（不用回答了：问的那一方已经停下）');
        waiter.resolve(null);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    let line;
    try {
      line = await asked;
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (line == null) return fallback;
    const k = line.trim().toLowerCase();
    const hit = options.find((o) => o.key === k || (o.aliases || []).includes(k));
    return hit ? hit.key : fallback;
  }

  /**
   * Ctrl+C 打断这一轮时，正在问的确认一并作废（按不同意算）。
   * 原来只中断了这一轮、问题还挂着：屏幕上照样是「写入 b.js？」、思考中的图案照样在转，
   * 用户接着打的下一句话被当成对这个问题的回答吃掉（第十三轮真终端实测：「还在吗」→「用户没有同意，没写」，那句话没了）。
   */
  cancelQuestion() {
    this.chooseEpoch += 1;     // 排着还没问出来的确认：轮到它们时直接按不同意（见 choose）
    if (this.decision) this.finishDecision({ cancelled: true, answers: [] });
    const fresh = this.waiters.filter((w) => w.fresh);
    if (!fresh.length) return;
    this.waiters = this.waiters.filter((w) => !w.fresh);
    this.dropQuestion('（取消）');
    for (const w of fresh) w.resolve(null);
  }

  /** 屏幕上正问着的问题收起来、连同为什么没有回答留成一行（答过的问题也是这样留着的，见 handleLine）。 */
  dropQuestion(why) {
    if (!this.live || !this.live.question) return;
    this.frame(() => {
      // 答了一半的字不留到下一个提示符上。先清再擦：清的时候 readline 会在原处重画输入行
      if (!this.closed && this.rl.line) this.setLine('');
      this.eraseLive();
      const question = this.live.question;
      this.live.question = null;
      this.writeNow(`${this.live.partial ? '\n' : ''}${question}${this.paint.dim(why)}\n`);
    });
  }

  /** 排队中的消息（工作时按回车发的）；下一轮要用。 */
  takeQueued() {
    return this.queue.shift();
  }

  /**
   * 追目标时，把排到下一轮的普通补充取走（交给那一轮的收件箱）。
   * / 开头的命令留在队列里，等目标停了再当命令执行。
   */
  drainSupplements() {
    const keep = [];
    const out = [];
    for (const item of this.queue.splice(0)) {
      if (String(item).trim().startsWith('/')) keep.push(item);
      else if (String(item).trim()) out.push(item);
    }
    if (keep.length) this.queue.push(...keep);
    if (out.length && this.live) this.frame(() => { this.eraseLive(); this.drawLive(); });
    return out;
  }

  // ── 活动区 ─────────────────────────────────────────────────────────────

  beginLive() {
    if (!this.interactive) return;
    this.bannerRender = null;
    if (this.bannerTimer) { clearTimeout(this.bannerTimer); this.bannerTimer = null; }
    this.start();
    this.live = { partial: '', status: '', question: null, drawn: false, rowsAbove: 0 };
    this.frame(() => this.drawLive());
  }

  endLive() {
    if (!this.live) return;
    this.settleStep('plain');          // 这一轮结束了还没等到结果的那一步：不再闪
    this.frame(() => {
      this.eraseLive();
      const partial = this.live.partial;
      this.live = null;
      if (partial) {
        const chunk = `${partial}\n`;
        this.output.write(chunk);
        this.commit(chunk);
      }
    });
  }

  cols() {
    return Math.max(10, this.output.columns || 80);
  }

  /** 一段不含换行的文字在终端里占几行（照终端折行的方式数，见 term.js 的 rowsIn）。 */
  rowsOf(text) {
    return rowsIn(text, this.cols());
  }

  aboveLines() {
    const l = this.live || this.idle;
    const lines = [];
    if (l.partial) lines.push(l.partial);
    // 多行的（粘贴的）只显示一行摘要：原文里的换行会把活动区撑乱（擦的时候按一行算）
    const brief = (q) => (q.includes('\n') ? briefInput(q) : q.length > 60 ? `${q.slice(0, 60)}…` : q);
    if (this.decision) lines.push(...this.decisionLines());
    if (this.picker) lines.push(...this.pickerLines());
    if (!this.decision && !this.picker && this.live) for (const m of this.steering) lines.push(this.paint.dim(`↳ 补充（下一步送到）：${brief(m.lines.join('\n'))}`));
    if (!this.decision && !this.picker && this.live) for (const q of this.queue) lines.push(this.paint.dim(`⋯ 排队：${q.includes('\n') ? briefInput(q) : q.length > 60 ? `${q.slice(0, 60)}…` : q}`));
    this.shellSpans = [];
    if (!this.decision && !this.picker && this.live) {
      let row = lines.reduce((n, line) => n + this.rowsOf(line), 0);
      for (const entry of this.runShells) {
        const block = this.shellLiveLines(entry);
        const height = block.reduce((n, line) => n + this.rowsOf(line), 0);
        this.shellSpans.push({ entry, start: row, end: row + height });
        lines.push(...block);
        row += height;
      }
    }
    if (!this.decision && !this.picker && l.status) lines.push(l.status);
    return this.decision || this.picker ? lines : lines.concat(this.menuLines());
  }

  /** 擦掉活动区。extraRows：readline 回车时已经往下走的那几行。 */
  eraseLive(extraRows = 0, composerRows = null) {
    const l = this.live || this.idle;
    if (!l || !l.drawn) return;
    let up = l.rowsAbove + extraRows;
    if (!extraRows && this.rl) up += composerRows == null
      ? (this.usesComposer() ? 1 + (this.composerDirty ? this.rl.getCursorPos().rows : 0) : this.rl.getCursorPos().rows)
      : composerRows;
    if (up > 0) this.output.write(`\u001b[${up}A`);
    else if (up < 0) this.output.write(`\u001b[${-up}B`);
    this.output.write('\r\u001b[J');
    l.drawn = false;
  }

  drawLive() {
    const l = this.live || this.idle;
    if (!l) return;
    const above = this.aboveLines();
    for (const line of above) this.output.write(`${line}\n`);
    l.rowsAbove = above.reduce((n, line) => n + this.rowsOf(line), 0);
    // 输入行交给 readline 画：它的 prevRows 以为光标在输入行的某一行，而我们刚把光标放在了新的一行行首
    const asking = Boolean(this.live && this.live.question);
    const prompt = asking ? this.live.question : (this.usesComposer() ? this.composerPrompt() : (l.question || this.prompt));
    this.promptAgain(prompt);
    if (!asking && this.usesComposer()) this.paintComposerTail();
    else this.paintTasksUnderPrompt();
    l.drawn = true;
  }

  /**
   * 画回输入行。readline 关了（Ctrl+D）之后不许再调 prompt：它会顺手 resume() 输入流，
   * 进程就再也退不出去（第十三轮真终端实测：确认提问时按 Ctrl+D，这一轮照常收尾，然后进程挂住 ——
   * 收尾时画活动区又调了一次 prompt，stdin 重新开始读）。
   */
  promptAgain(prompt) {
    if (this.closed) return;
    this.rl.prevRows = 0;
    if (this.usesComposer()) {
      const frame = composerFrame(this.rl.line || '', this.cols());
      const view = composerWindow(this.rl.line || '', this.rl.cursor, this.cols());
      const text = this.color
        ? `${view.before}\u001b[40m\u001b[97m${view.cursorText}\u001b[39m\u001b[49m${view.after}`
        : view.text;
      this.rl.setPrompt(this.composerPrompt());
      this.output.write(`${this.paint.dim(frame.top)}\n${this.rl.getPrompt()}${text}`);
      return;
    }
    this.showTerminalCursor();
    if (prompt != null) this.rl.setPrompt(prompt);
    this.rl.prompt(true);
  }

  // ── 思考中 ─────────────────────────────────────────────────────────────
  //
  // 一轮干活的全程（等模型、模型在想、读文件、搜索）状态行都是它：像素图案 +「思考中 Ns」+ 此刻在做什么。
  // 模型写在工具调用之间的那些字（思考过程）不再打印 —— 见 agent.js。只在交互终端里画；管道里什么都不打。

  startThinking() {
    if (!this.interactive || !this.live || this.thinking) return;
    this.thinking = { started: monotonic(), tick: 0, activity: '' };
    this.renderThinking();
    this.thinkingTimer = setInterval(() => this.thinkingTick(), THINKING_FRAME_MS);
    if (this.thinkingTimer.unref) this.thinkingTimer.unref();
  }

  thinkingTick() {
    if (!this.thinking) return;
    this.thinking.tick++;
    this.renderThinking();
  }

  setActivity(text) {
    if (!this.thinking) return;
    this.thinking.activity = text ? termSafe(text, { singleLine: true }).replace(/\s+/g, ' ') : '';
    this.renderThinking();
  }

  /**
   * 在跑命令（第一百二十九轮）：状态行从「思考中」换成「运行中 N 秒 · 命令」。
   * 用户原来只看得到「思考中 45s」——分不清是在等模型还是在等命令，以为卡住了（用户：「我以为一直在思考，卡住」）。
   * 计时从命令开始算，不是从这一轮开始算。
   */
  startRun(label) {
    if (!this.thinking) return;
    this.thinking.phase = 'run';
    this.thinking.runStarted = monotonic();
    this.thinking.runLabel = label ? termSafe(String(label).split('\n')[0], { singleLine: true }).replace(/\s+/g, ' ').slice(0, 60) : '';
    this.renderThinking();
  }

  endRun() {
    if (!this.thinking) return;
    this.thinking.phase = 'think';
    this.thinking.runStarted = null;
    this.thinking.runLabel = '';
    this.renderThinking();
  }

  renderThinking() {
    const t = this.thinking;
    const room = this.cols() - 16;
    // 命令在跑：计时和命令都在活动区那两三行里了，状态行不再重复说一遍
    if (this.runShells.length) { this.setStatus(''); return; }
    if (t.phase === 'run') {
      const secs = Math.floor((monotonic() - (t.runStarted || t.started)) / 1000);
      const label = t.runLabel ? ` · ${t.runLabel}` : '';
      this.setStatus(`${this.paint.cyan(pixelFrame(t.tick))} ${this.paint.dim(fit(`运行中 ${secs}s${label}`, Math.max(10, room)))}`);
      return;
    }
    const secs = Math.floor((monotonic() - t.started) / 1000);
    const act = t.activity ? ` · ${t.activity}` : '';
    this.setStatus(`${this.paint.cyan(pixelFrame(t.tick))} ${this.paint.dim(fit(`思考中 ${secs}s${act}`, Math.max(10, room)))}`);
  }

  stopThinking() {
    if (this.thinkingTimer) clearInterval(this.thinkingTimer);
    this.thinkingTimer = null;
    if (!this.thinking) return;
    this.thinking = null;
    this.setStatus('');
  }

  setStatus(text) {
    if (!this.live) return;       // 不是交互终端就不打：管道 / 日志里一行行「正在生成 …」只是噪音
    if (this.live.status === text) return;
    this.frame(() => {
      this.eraseLive();
      this.live.status = text;
      this.drawLive();
    });
  }

  // ── 输出 ───────────────────────────────────────────────────────────────

  showBanner(render) {
    this.bannerRender = render;
    this.bannerLogStart = this.log.length;
    const lines = render();
    this.bannerLineCount = lines.length;
    for (const line of lines) this.line(line);
  }

  /** 拖窗口时尺寸一直在变：合并成一次，停下 160ms 后再按最后的宽度重画。 */
  scheduleBannerRedraw() {
    if (!this.bannerRender || this.live || this.idle || !this.composing) return false;
    if (this.bannerTimer) clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => {
      this.bannerTimer = null;
      this.redrawBanner();
    }, 160);
    return true;
  }

  /**
   * 启动页按新宽度重画。终端缩放时把每一行按新宽度重排，一行占几行只看这一行多宽、现在多少列 ——
   * 中间拖过几次都一样，所以能按「现在的列数」数出启动页到光标一共多少行。
   * 但 Terminal.app 重排时把最后一行钉在原来的屏幕行上，多出来的行往上挤进滚动历史（真终端实测：
   * 166 → 123 列，输入框上边框折成两行，光标反而从第 13 行跑到第 11 行，框顶两行进了历史）。
   * 挤进历史的行挪不到、擦不掉，拉宽时又被拉回屏幕，旧框就一截一截叠在上面（用户 2026-12-02 的截图）。
   * 所以先问光标在第几行：启动页整个还在屏幕上，就往上挪、擦到底、重画；顶已经出了屏幕，
   * 就连滚动历史一起清掉再画（ESC[3J；只用 ESC[2J 的话 Terminal.app 把整屏推进历史，拖一次多一份）。
   * 终端不回光标位置时照旧往上挪（挪到顶为止）。
   */
  redrawBanner() {
    if (!this.bannerRender || this.live || this.idle || !this.composing) return false;
    this.queryCursor().then((pos) => {
      if (!this.bannerRender || this.closed || this.live || this.idle || !this.composing) return;
      this.frame(() => {
        const start = this.bannerLogStart || 0;
        const above = this.log.slice(start).reduce((n, line) => n + this.rowsOf(line), 0) + this.composerResizeRows();
        const lost = pos ? above - (pos.row - 1) : 0;
        let from = start;
        if (lost > 0) {
          this.output.write('\u001b[H\u001b[2J\u001b[3J');
          from = 0;
        } else {
          if (above > 0) this.output.write(`\u001b[${above}A`);
          this.output.write('\r\u001b[J');
        }
        const before = this.log.slice(from, start);
        const tail = this.log.slice(start + this.bannerLineCount);
        this.log.length = from;
        this.hold = '';
        for (const line of before) this.line(line);
        this.bannerLogStart = this.log.length;
        const lines = this.bannerRender();
        this.bannerLineCount = lines.length;
        for (const line of lines) this.line(line);
        for (const line of tail) this.line(line);
        this.promptAgain();
        this.paintComposerTail();
      });
    });
    return true;
  }

  write(text) {
    this.frame(() => this.writeNow(text));
  }

  writeNow(text) {
    if (!this.live) {
      if (this.idle) {
        // 空闲时选择器上方来了输出：先擦掉，把输出放在上面，再重画同一个选择器，不丢当前项。
        const picker = this.picker;
        this.menu = null;
        this.eraseLive();
        this.idle = null;
        this.output.write(text);
        this.commit(text);
        if (picker) {
          this.idle = { partial: '', status: '', question: null, drawn: false, rowsAbove: 0 };
          this.setPickerPrompt();
          this.drawLive();
        } else this.promptAgain();
        return;
      }
      this.output.write(text);
      this.commit(text);
      return;
    }
    this.eraseLive();
    const all = this.live.partial + text;
    const nl = all.lastIndexOf('\n');
    if (nl >= 0) {
      const committed = all.slice(0, nl + 1);
      this.output.write(committed);
      this.commit(committed);
    }
    this.live.partial = all.slice(nl + 1);
    this.drawLive();
  }

  line(text = '') { this.write(`${text}\n`); }
  // 这几个打的都是带着文件名、工具输出的字：先 termSafe（第十六轮），控制字符不许原样到终端
  note(text) { this.line(this.paint.dim(termSafe(text))); }
  warn(text) { this.line(this.paint.yellow(`! ${termSafe(text)}`)); }
  error(text) { this.line(this.paint.red(`✗ ${termSafe(text)}`)); }
  step(text) {
    this.settleStep('plain');
    const line = `${this.stepDot('run')} ${termSafe(text, { singleLine: true })}`;
    this.line(line);
    this.trackStep(line);
  }

  /** 调用方有时已经上过色（✓ 绿），所以只保留颜色码、别的控制字符照样转义 */
  result(text, ok = true) {
    const t = termSafe(text, { keepSgr: true });
    this.settleStep(ok ? 'ok' : 'fail');
    this.line(`  ${this.paint.dim('⎿')} ${ok ? t : this.paint.red(t)}`);
  }

  // ── 每一步前面的点 ───────────────────────────────────────────────────────
  //
  // 原来所有步骤前面都是同一个青色的点，看不出哪一步还在跑、哪一步失败了（用户 2026-12-02）。
  // 现在：在跑的那一步点会闪（亮灰 ↔ 暗灰，0.5 秒一换）；出了结果换成绿（成功）/ 红（失败）；
  // 没等到结果就开始了下一步的，收成灰色。改的只是那一行开头的一个字：存好光标、往上挪到那一行、
  // 画点、回来；和活动区同一帧写出去。那一行已经滚出屏幕就只改日志里的（重画时用得上）。没有颜色时一直是 ⏺。

  stepDot(state, on = true) {
    if (!this.color) return '⏺';
    const code = state === 'ok' ? '38;5;71' : state === 'fail' ? '38;5;203' : state === 'plain' ? '38;5;245'
      : on ? '38;5;252' : '38;5;240';
    return `\u001b[${code}m⏺\u001b[39m`;
  }

  trackStep(line) {
    if (!this.color || !this.interactive) return;
    this.pendingStep = { line, dot: this.stepDot('run'), state: 'run', on: true };
    if (!this.stepTimer) {
      this.stepTimer = setInterval(() => {
        const p = this.pendingStep;
        if (!p || p.state !== 'run' || this.closed) { clearInterval(this.stepTimer); this.stepTimer = null; return; }
        p.on = !p.on;
        this.repaintStepDot(this.stepDot('run', p.on));
      }, 500);
      if (this.stepTimer.unref) this.stepTimer.unref();
    }
  }

  /** 收尾：state = ok / fail / plain。已经收过的，后面再来一个失败结果（比如写完了又报语法错）还能改成红。 */
  settleStep(state) {
    const p = this.pendingStep;
    if (!p) return;
    if (p.state !== 'run' && !(state === 'fail' && p.state === 'ok')) {
      if (state === 'plain') this.pendingStep = null;
      return;
    }
    p.state = state;
    this.repaintStepDot(this.stepDot(state));
    if (state === 'plain') this.pendingStep = null;
  }

  repaintStepDot(dot) {
    const p = this.pendingStep;
    if (!p || this.closed) return;
    const index = this.log.lastIndexOf(p.line);
    if (index < 0) { this.pendingStep = null; return; }
    const rest = p.line.slice(p.dot.length);
    p.line = `${dot}${rest}`;
    p.dot = dot;
    this.log[index] = p.line;
    const block = this.blocks.find((b) => b.lineStart === index);
    if (block) block.dot = dot;
    if (!this.interactive || this.framing) return;
    let up = this.rowsAboveCursorFrom(index);
    if (this.hold) up += this.rowsOf(this.hold) - 1;
    const rows = this.output.rows || 0;
    if (up <= 0 || (rows && up >= rows)) return;
    this.frame(() => this.output.write(`\u001b7\u001b[${up}A\r${dot}\u001b8`));
  }

  markdown() {
    return new Markdown((s) => this.write(s), this.color, this.interactive ? () => this.cols() : null);
  }

  /** diff 分块：+ 绿、- 红、@@ 灰。最多 maxLines 行，多了说还有几行。 */
  diff(lines, maxLines = 200) {
    const shown = lines.slice(0, maxLines).map((l) => termSafe(l, { singleLine: true }));
    for (const l of shown) {
      if (l.startsWith('@@')) this.line(`    ${this.paint.dim(l)}`);
      else if (l.startsWith('+')) this.line(`    ${this.paint.green(l)}`);
      else if (l.startsWith('-')) this.line(`    ${this.paint.red(l)}`);
      else this.line(`    ${this.paint.dim(l)}`);
    }
    if (lines.length > maxLines) this.line(`    ${this.paint.dim(`…还有 ${lines.length - maxLines} 行`)}`);
  }

  close() {
    if (this.detail) this.closeDetail();
    if (this.shellTimer) { clearInterval(this.shellTimer); this.shellTimer = null; }
    this.stopThinking();
    this.endLive();
    this.showTerminalCursor();
    if (this.bannerTimer) { clearTimeout(this.bannerTimer); this.bannerTimer = null; }
    if (this.resizeListener) { this.output.removeListener('resize', this.resizeListener); this.resizeListener = null; }
    if (this.taskTimer) { clearInterval(this.taskTimer); this.taskTimer = null; }
    if (this.stepTimer) { clearInterval(this.stepTimer); this.stepTimer = null; }
    if (this.rl) this.rl.close();
    if (this.pasteMode) {
      this.pasteMode = false;
      this.output.write(PASTE_OFF);
    }
    this.disableMouse();
  }

  // ── 输入框 ─────────────────────────────────────────────────────────────
  //
  // 框始终铺满终端。长输入只显示光标附近的一段，rl.line 里仍保留完整原文。
  // readline 重画后由这里再收进框内；其它输出重画时按当前可见的一行输入计算高度。

  usesComposer() {
    if (!this.composer || this.closed || dumbTerminal() || this.picker || this.decision) return false;
    if (this.live) return !this.live.question;
    return this.composing;
  }

  composerPrompt() {
    return `${this.paint.dim('│')} ${this.paint.bold(COMPOSER_MARK)} `;
  }

  composerResizeRows() {
    const oldCols = this.composerCols || this.cols();
    const frame = composerFrame(this.rl.line || '', oldCols);
    const view = composerWindow(this.rl.line || '', this.rl.cursor, oldCols);
    return rowsIn(frame.top, this.cols()) + rowsIn(`${this.rl.getPrompt()}${view.before}`, this.cols()) - 1;
  }

  showTerminalCursor() {
    if (!this.cursorHidden) return;
    this.cursorHidden = false;
    this.output.write('\u001b[?25h');
  }

  paintComposerTail() {
    if (!this.rl || this.closed) return;
    const frame = composerFrame(this.rl.line || '', this.cols());
    const view = composerWindow(this.rl.line || '', this.rl.cursor, this.cols());
    const tasks = this.taskLines();
    const taskRows = tasks.reduce((n, line) => n + this.rowsOf(line), 0);
    const below = tasks.length ? `\n${tasks.join('\n')}` : '';
    this.output.write(`${' '.repeat(view.gap)}${this.paint.dim('│')}\n${this.paint.dim(frame.bottom)}${below}\u001b[${1 + taskRows}A\u001b[${view.cursorCol}G`);
    if (this.color && !this.cursorHidden) {
      this.cursorHidden = true;
      this.output.write('\u001b[?25l');
    }
    this.rl.prevRows = 0;
    this.composerDirty = false;
    this.composerCols = this.cols();
  }

  /** 没有输入框时，后台任务直接贴在提示符下面，再把光标送回正在打的字。 */
  paintTasksUnderPrompt() {
    if (!this.rl || this.closed) return;
    const tasks = this.taskLines();
    if (!tasks.length) return;
    const rows = tasks.reduce((n, line) => n + this.rowsOf(line), 0);
    const col = this.rl.getCursorPos().cols + 1;
    this.output.write(`\n${tasks.join('\n')}\u001b[${rows}A\u001b[${col}G`);
  }

  /** 输入框在的整段时间里，隔几秒看一眼后台任务：分钟变了、新起了、结束了，才重画。 */
  watchTasks(provider) {
    this.taskProvider = provider;
    if (this.taskTimer || !this.interactive) return;
    this.taskTimer = setInterval(() => this.pokeTasks(), 5000);
    if (this.taskTimer.unref) this.taskTimer.unref();
  }

  pokeTasks() {
    if (!this.taskProvider || this.closed || this.framing || this.picker || this.decision) return;
    const next = this.collectTasks();
    const sig = next.map((task) => `${task.id}:${Math.floor((task.millis || 0) / 60000)}:${this.openTasks.has(task.id) ? String(task.output || '').length : 0}`).join('|');
    this.currentTasks = next;
    if (sig === this.taskSig) return;
    this.taskSig = sig;
    this.refreshTasks();
  }

  collectTasks() {
    let list = [];
    try { list = this.taskProvider ? this.taskProvider() : []; } catch { list = []; }
    const running = (Array.isArray(list) ? list : []).filter((task) => task && task.running !== false && task.id);
    const ids = new Set(running.map((task) => task.id));
    for (const id of this.openTasks) if (!ids.has(id)) this.openTasks.delete(id);
    return running;
  }

  taskLines() {
    const tasks = this.currentTasks.length || this.taskProvider ? this.collectTasks() : [];
    this.currentTasks = tasks;
    const lines = [];
    this.taskSpans = [];
    let row = 0;
    for (const task of tasks) {
      const block = taskBlockLines(task, { open: this.openTasks.has(task.id), cols: this.cols(), color: this.color });
      const head = this.rowsOf(block[0]);
      this.taskSpans.push({ id: task.id, start: row, head });
      for (const line of block) {
        row += this.rowsOf(line);
        lines.push(line);
      }
    }
    return lines;
  }

  toggleTask(id) {
    if (this.openTasks.has(id)) this.openTasks.delete(id);
    else this.openTasks.add(id);
    this.taskSig = '';
    this.pokeTasks();
  }

  refreshTasks() {
    if (this.closed || this.framing) return;
    if (this.live || this.idle) {
      this.frame(() => { this.eraseLive(); this.drawLive(); });
      return;
    }
    if (this.composing) this.refreshComposer();
  }

  /** 空闲时的主输入：画出框，等一行。队列里已经有的不画框，直接拿走。 */
  askComposer() {
    this.start();
    if (!this.composer || dumbTerminal() || !this.interactive || this.closed) return this.ask(`${this.paint.bold('›')} `);
    if (this.queue.length) return this.ask();
    this.composing = true;
    const pending = this.ask(this.composerPrompt());
    this.paintComposerTail();
    return pending.finally(() => { this.composing = false; });
  }

  refreshComposer() {
    if (this.live || this.idle || this.menu) { this.repaint(); return; }
    if (!this.usesComposer() || !this.rl) return;
    this.frame(() => {
      const up = 1 + (this.composerDirty ? this.rl.getCursorPos().rows : 0);
      if (up > 0) this.output.write(`\u001b[${up}A`);
      this.output.write('\r\u001b[J');
      this.promptAgain(this.composerPrompt());
      this.paintComposerTail();
    });
  }

  // ── 长命令：点一下展开 ─────────────────────────────────────────────────

  enableMouse() {
    if (this.mouseOn || !this.interactive || dumbTerminal()) return;
    this.mouseOn = true;
    this.output.write(MOUSE_ON);
  }

  disableMouse() {
    if (!this.mouseOn) return;
    this.mouseOn = false;
    this.output.write(MOUSE_OFF);
  }

  /** 终端把 SGR 鼠标拆成多次 keypress。攒齐「按下」就按坐标找命令。 */
  mouseKey(key) {
    const seq = String(key.sequence || '');
    const cpr = /^\u001b\[(\d+);(\d+)R$/.exec(seq);
    if (cpr && this.cursorWait) {
      const fn = this.cursorWait;
      this.cursorWait = null;
      fn({ row: Number(cpr[1]), col: Number(cpr[2]) });
      return true;
    }
    if (seq !== '\u001b[<' && !this.mouseBuf) return false;
    const next = (this.mouseBuf || '') + seq;
    const done = /^\u001b\[<(\d+);(\d+);(\d+)([mM])$/.exec(next);
    if (done) {
      this.mouseBuf = '';
      const button = Number(done[1]);
      if (done[4] === 'M' && (button & 3) === 0) this.onClick(Number(done[2]), Number(done[3]));
      return true;
    }
    if (/^\u001b\[<\d*(?:;\d*(?:;\d*)?)?$/.test(next) && next.length < 48) {
      this.mouseBuf = next;
      return true;
    }
    this.mouseBuf = '';
    return false;
  }

  queryCursor() {
    if (!this.interactive || this.cursorWait) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (this.cursorWait) { this.cursorWait = null; resolve(null); } }, 120);
      if (timer.unref) timer.unref();
      this.cursorWait = (pos) => { clearTimeout(timer); resolve(pos); };
      this.output.write('\u001b[6n');
    });
  }

  onClick(x, y) {
    if (this.detail || this.closed || (!this.blocks.length && !this.currentTasks.length && !this.runShells.length)) return;
    this.queryCursor().then((pos) => {
      if (!pos || this.detail || this.closed) return;
      if (this.live) {
        const below = this.usesComposer() ? 1 + (this.composerDirty ? this.rl.getCursorPos().rows : 0) : this.rl.getCursorPos().rows;
        const row = y - (pos.row - below - this.live.rowsAbove);
        const hit = (this.shellSpans || []).find((span) => row >= span.start && row < span.end);
        if (hit) {
          hit.entry.open = !hit.entry.open;
          this.frame(() => { this.eraseLive(); this.drawLive(); });
          return;
        }
      }
      const gap = this.usesComposer() ? 2 : 1;
      const taskId = taskHit(this.taskSpans, y - (pos.row + gap));
      if (taskId) { this.toggleTask(taskId); return; }
      if (y >= pos.row) return;
      const liveAbove = (this.live ? this.live.rowsAbove : 0) + (this.rl ? this.rl.getCursorPos().rows : 0);
      const index = hitLogIndex({ logHeights: this.log.map((line) => this.rowsOf(line)), liveAbove, delta: pos.row - y });
      if (index < 0) return;
      const block = this.blocks.find((b) => index >= b.lineStart && index < b.lineStart + b.lineCount);
      if (!block) return;
      const up = this.rowsAboveCursorFrom(block.lineStart);
      if (up >= pos.row) return;
      this.toggleBlock(block);
    });
    void x;
  }

  rowsAboveCursorFrom(index) {
    let rows = 0;
    for (let i = index; i < this.log.length; i++) rows += this.rowsOf(this.log[i]);
    // 和 eraseLive 同一种数法：输入框开着时光标在框里那一行，上面还隔着框的上边框（原来少数了这一行，
    // Ctrl+O / 点开长命令时从下一行开始擦，旧的那行留在屏幕上）
    const below = () => (this.usesComposer() ? 1 + (this.composerDirty ? this.rl.getCursorPos().rows : 0) : this.rl.getCursorPos().rows);
    if (this.live) rows += this.live.rowsAbove + (this.rl ? below() : 0);
    else if (this.rl && this.usesComposer()) rows += below();
    return rows;
  }

  toggleBlock(block) {
    if (!block) return;
    // 先按屏幕上现在的行数往上挪。展开之后日志变长，用新行数会把上面的输出一起擦掉。
    const up = this.rowsAboveCursorFrom(block.lineStart);
    this.applyBlock(block, !block.open);
    this.redrawFrom(block.lineStart, up);
  }

  /** 只改日志：换成展开 / 折起的那几行，后面的块跟着挪。重画由调用方做。 */
  applyBlock(block, open) {
    const lines = this.shellBlockLines(block.shell, open, block.dot);
    if (this.pendingStep && this.log[block.lineStart] === this.pendingStep.line) this.pendingStep.line = lines[0];
    const old = block.lineCount;
    block.open = open;
    this.log.splice(block.lineStart, old, ...lines);
    const shift = lines.length - old;
    block.lineCount = lines.length;
    for (const other of this.blocks) if (other !== block && other.lineStart > block.lineStart) other.lineStart += shift;
  }

  // ── 跑 shell（第二百四十轮，照用户给的两张图）─────────────────────────────
  //
  // 平时：「⏺ 正在运行 1 条命令 · 1m 53s…」「⎿ $ 命令」「（Ctrl+B 转到后台 · Ctrl+O 看全文）」，画在活动区里，每半秒刷新计时、点在闪；
  // 跑完（或转到后台）才落进日志，换成「运行了 1 条命令 · 2m 3s」。
  // Ctrl+O：进备用屏的详情页，每条命令灰底「⏺ Shell(全文)」「⎿ 状态」+ 输出最后几行；再按 Ctrl+O / Esc 回来，主屏原样还回来。
  // 原来 Ctrl+O 是原地擦了重画：终端一有输出就把视图拉回最下面，滚出屏幕的又够不着（用户：「Ctrl+O 有时候会直接回到最下方对话框，上面也没有展开」）。
  // ZHIQU_MOUSE=1 时点日志里那一条，原地换成灰底的详情、再点收回（鼠标默认留给终端选字复制）。

  shellBlockLines(entry, open, dot = this.stepDot('run')) {
    const opts = { cols: this.cols(), now: monotonic(), dot, paint: this.paint, color: this.color };
    return open ? shellDetailLines(entry, opts) : shellSummaryLines(entry, opts);
  }

  shellLiveLines(entry) {
    const blink = !this.color ? '⏺' : this.stepDot('run', Math.floor((monotonic() - entry.started) / 500) % 2 === 0);
    if (entry.open) return shellDetailLines(entry, { cols: this.cols(), now: monotonic(), dot: blink, paint: this.paint, color: this.color });
    return shellSummaryLines(entry, { cols: this.cols(), now: monotonic(), dot: blink, paint: this.paint, canBackground: Boolean(entry.onBackground) });
  }

  /**
   * 开始跑一条命令。label：不是交互终端时照旧打的那一行（「运行 npm test」）。
   * onBackground：给了就能按 Ctrl+B 转到后台（返回 { id } 或 { error }）。返回这条命令的记录，跑完交给 endShell。
   */
  startShell(command, { label, timeoutMs, onBackground } = {}) {
    const entry = { command: String(command ?? ''), label: '运行', state: 'running', started: monotonic(), ended: null, timeoutMs, onBackground: onBackground || null, tail: [] };
    this.shells.push(entry);
    if (this.shells.length > 200) this.shells.shift();
    if (!this.interactive || !this.live) {
      this.step(label || `运行 ${entry.command}`);
      entry.plain = true;
      return entry;
    }
    this.settleStep('plain');
    this.runShells.push(entry);
    if (this.thinking) this.renderThinking();
    this.frame(() => { this.eraseLive(); this.drawLive(); });
    if (!this.shellTimer) {
      let last = '';
      this.shellTimer = setInterval(() => {
        if (!this.runShells.length || this.closed) { clearInterval(this.shellTimer); this.shellTimer = null; return; }
        if (this.detail || !this.live) return;
        const sig = this.runShells.map((e) => this.shellLiveLines(e).join('\n')).join('\n');
        if (sig === last) return;
        last = sig;
        this.frame(() => { this.eraseLive(); this.drawLive(); });
      }, 250);
      if (this.shellTimer.unref) this.shellTimer.unref();
    }
    return entry;
  }

  /** 跑完了（r：commitShell / commitRun 的结果；没有就是中途出了错）。落进日志，点等 result 来定颜色。 */
  endShell(entry, r) {
    if (!entry) return;
    entry.ended = monotonic();
    entry.onBackground = null;
    if (r && r.detached) { entry.state = 'background'; entry.jobId = r.jobId; } else entry.state = 'done';
    entry.summary = r ? r.summary : '没跑完';
    entry.tail = outputTail(r && r.output);
    if (this.detail) this.renderDetail();
    if (entry.plain) return;
    this.runShells = this.runShells.filter((e) => e !== entry);
    if (this.thinking) this.renderThinking();
    this.emitShell(entry);
  }

  emitShell(entry) {
    const dot = this.stepDot('run');
    const lines = this.shellBlockLines(entry, false, dot);
    const start = this.log.length;
    // 活动区先擦掉再写（write 自己会擦、再画），一次写完这几行
    this.write(`${lines.join('\n')}\n`);
    const count = this.log.length - start;
    if (count > 0) this.blocks.push({ shell: entry, open: false, lineStart: start, lineCount: count, dot });
    this.trackStep(lines[0]);
  }

  /** Ctrl+B：最近那条能转的转到后台。没有在跑的就不接这个键（交给输入框：光标左移） */
  backgroundShell() {
    const entry = [...this.runShells].reverse().find((e) => e.onBackground);
    if (!entry) return false;
    const r = entry.onBackground();
    if (r && r.error) this.flashStatus(`没能转到后台：${r.error}`);
    return true;
  }

  flashStatus(text) {
    if (!this.live) return;
    this.setStatus(this.paint.yellow(text));
  }

  /** 没在这里跑的命令（要先问、出错、replay、background: true）：只列出来，点 / Ctrl+O 照样看全文 */
  command(text) {
    const safe = termSafe(String(text ?? ''), { singleLine: true });
    if (!this.interactive) { this.step(safe); return; }
    const { label, body } = commandBody(safe);
    const entry = { command: body, label, state: 'listed', started: monotonic(), ended: monotonic(), tail: [] };
    this.shells.push(entry);
    if (this.shells.length > 200) this.shells.shift();
    this.settleStep('plain');
    this.emitShell(entry);
  }

  // ── Ctrl+O 的详情页 ────────────────────────────────────────────────────

  openDetail() {
    if (this.detail || !this.interactive || this.closed) return;
    const out = this.output;
    const own = Object.prototype.hasOwnProperty.call(out, 'write');
    const realWrite = out.write;
    const buffered = [];
    // 详情页开着时，别处要写的（模型的回答、计时）先攒着：写进备用屏会画乱，回到主屏再按原样写出去
    out.write = (chunk, enc, cb) => {
      buffered.push(chunk);
      const done = typeof enc === 'function' ? enc : cb;
      if (typeof done === 'function') done();
      return true;
    };
    this.detail = { realWrite: (t) => realWrite.call(out, t), own, original: realWrite, buffered, scroll: 0, timer: null };
    this.detail.realWrite('\u001b[?1049h\u001b[?25l');
    this.renderDetail();
    this.detail.timer = setInterval(() => { if (this.detail && this.shells.some((e) => e.state === 'running')) this.renderDetail(); }, 1000);
    if (this.detail.timer.unref) this.detail.timer.unref();
  }

  closeDetail() {
    const d = this.detail;
    if (!d) return;
    clearInterval(d.timer);
    this.detail = null;
    if (d.own) this.output.write = d.original; else delete this.output.write;
    d.realWrite(this.cursorHidden ? '\u001b[?1049l' : '\u001b[?1049l\u001b[?25h');
    for (const chunk of d.buffered) this.output.write(chunk);
    if (d.resized && this.resizeListener) this.resizeListener();
  }

  detailLines() {
    const cols = this.cols();
    const lines = [];
    if (!this.shells.length) lines.push(this.paint.dim('这一段还没有运行过命令。'));
    this.shells.forEach((entry, i) => {
      if (i) lines.push('');
      lines.push(...shellDetailLines(entry, { cols, now: monotonic(), color: this.color, paint: this.paint,
        dot: entry.state === 'running' ? this.stepDot('run') : this.stepDot(entry.state === 'done' && /退出码 0/.test(entry.summary || '') ? 'ok' : 'plain') }));
    });
    return lines;
  }

  renderDetail() {
    const d = this.detail;
    if (!d) return;
    const rows = Math.max(3, this.output.rows || 24);
    const body = this.detailLines();
    const hints = ['↑↓ 翻页', 'Ctrl+O / Esc 返回'];
    if (this.runShells.some((e) => e.onBackground)) hints.push('Ctrl+B 转到后台');
    const head = wrapWidth(`命令详情 · ${this.shells.length} 条 · ${hints.join(' · ')}`, this.cols() - 1).slice(0, rows - 1).map((line) => this.paint.dim(line));
    const room = rows - head.length;
    const maxScroll = Math.max(0, body.length - room);
    d.scroll = Math.min(Math.max(0, d.scroll), maxScroll);
    const end = body.length - d.scroll;
    const shown = body.slice(Math.max(0, end - room), end);
    d.realWrite(`\u001b[H\u001b[2J${[...head, ...shown].join('\r\n')}`);
  }

  detailKey(_s, key) {
    const d = this.detail;
    if (!d) return;
    if ((key.ctrl && key.name === 'o') || key.name === 'escape' || key.name === 'q') { this.closeDetail(); return; }
    if (key.ctrl && key.name === 'c') { this.closeDetail(); if (this.onInterrupt) this.onInterrupt(); return; }
    if (key.ctrl && key.name === 'b') { this.backgroundShell(); setTimeout(() => this.renderDetail(), 50); return; }
    const page = Math.max(1, (this.output.rows || 24) - 3);
    if (key.name === 'up') d.scroll += 1;
    else if (key.name === 'down') d.scroll -= 1;
    else if (key.name === 'pageup') d.scroll += page;
    else if (key.name === 'pagedown') d.scroll -= page;
    else if (key.name === 'home') d.scroll = Infinity;
    else if (key.name === 'end') d.scroll = 0;
    else return;
    this.renderDetail();
  }

  redrawFrom(index, up = this.rowsAboveCursorFrom(index)) {
    this.frame(() => {
      if (this.live) this.live.drawn = false;
      if (this.idle) this.idle.drawn = false;
      if (up > 0) this.output.write(`\u001b[${up}A`);
      this.output.write('\r\u001b[J');
      for (let i = index; i < this.log.length; i++) this.output.write(`${this.log[i]}\n`);
      if (this.live || this.idle) this.drawLive();
      else if (this.usesComposer()) {
        this.promptAgain(this.composerPrompt());
        this.paintComposerTail();
      }
    });
  }

  commit(text) {
    if (!this.interactive) return;
    this.hold += String(text);
    let at;
    while ((at = this.hold.indexOf('\n')) >= 0) {
      this.log.push(this.hold.slice(0, at));
      this.hold = this.hold.slice(at + 1);
    }
    if (this.log.length <= LOG_KEEP + 1000) return;
    const drop = this.log.length - LOG_KEEP;
    this.log.splice(0, drop);
    this.blocks = this.blocks.filter((b) => b.lineStart >= drop);
    for (const b of this.blocks) b.lineStart -= drop;
  }
}
