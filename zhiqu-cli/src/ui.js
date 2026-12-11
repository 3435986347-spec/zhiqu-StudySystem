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
import { blockRows, colorEnabled, dumbTerminal, fitText, painter, rowsIn, termSafe } from './render/term.js';
import { COMPOSER_MARK, composerFrame, composerWindow } from './render/composer.js';
import { hitLogIndex } from "./render/command-fold.js";
import { taskHit } from "./render/tasks.js";
import { isImmediateCommand } from "./commands.js";
import { monotonic } from './clock.js';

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

import { setLine, setLineQuiet, pasteKey, insertPaste, quietly, pasteSlot, unqueue, expandPastes, enqueue, takeQueued, drainSupplements, steer, steerDelivered, reclaimSteers } from './ui/input.js';
import { menuKey, atMainPrompt, afterKey, menuLines, repaint } from './ui/menu.js';
import { pick, pickKey, setPickerPrompt, repaintPicker, pickerLines, finishPick } from './ui/picker.js';
import { decide, decideNow, decisionEntries, decisionFocus, decisionKey, acceptDecision, advanceDecision, setDecisionPrompt, repaintDecision, decisionLines, finishDecision, choose, cancelQuestion, dropQuestion } from './ui/decision.js';
import { shellBlockLines, shellLiveLines, startShell, endShell, emitShell, backgroundShell, flashStatus, command } from './ui/shell.js';
import { watchTasks, pokeTasks, collectTasks, taskLines, toggleTask, refreshTasks, footerLines, setFooterProvider, setUpdateNotice, paintTasksUnderPrompt } from './ui/tasks.js';
import { usesComposer, composerRows, composerPrompt, composerLabel, composerResizeRows, modalPrompt, showTerminalCursor, paintComposerTail, askComposer, refreshComposer } from './ui/composer.js';
import { editExternal, flushNow, repaintSearch, searchKey, searchLines, searchRefresh, searchStart, showTodos, stashDraft } from './ui/keys.js';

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
    this.search = null;      // Ctrl+R 反向搜索历史：{ query, matches, index, before }
    this.stash = null;       // Ctrl+S 暂存的草稿：{ text, cursor }
    this.chord = null;       // Ctrl+X 等下一个键（和弦）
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
    this.log = [];
    this.hold = '';
    this.mouseBuf = '';
    this.mouseOn = false;
    this.cursorWait = null;
    this.taskProvider = null;
    this.taskTimer = null;
    this.footerProvider = null;   // 底部状态行（Claude Code 那样的 footer）：档位、模型、上下文占用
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
    // 单独的 Esc（打断正在做的事）要等多久才算数：
    // Node 默认 500 毫秒 —— 按了 Esc 半秒没反应，像是没按上。
    // 60 毫秒够区分「Esc」和「Esc 开头的一段控制序列」（后者是连着来的，不会超时）。
    this.rl = readline.createInterface({ input: this.input, output: this.output, terminal: this.interactive, historySize: 200, escapeCodeTimeout: 60 });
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
      // Ctrl+O：展开/收起最近那条命令的全文 —— 详情只有这一条路（和鼠标点开是同一个动作）
      if (key && key.ctrl && key.name === 'o' && !key.meta) { this.toggleLastBlock(); return; }
      if (key && key.ctrl && key.name === 'b' && !key.meta && this.backgroundShell()) return;
      if (this.decisionKey(s, key || {})) return;
      if (this.pickKey(s, key || {})) return;
      if (this.pasteKey(s, key || {})) return;
      // 「@」插文件引用（Claude Code 那样）：要接了 onMention 才管
      if (s === '@' && this.mention()) return;
      // Shift+Tab 循环档位（Claude Code 那样）：要在命令菜单之前截住 ——
      // 菜单的 Tab 是补全，让它先处理就变成「补全」而不是「换档」
      if (key && key.name === 'tab' && key.shift && this.cycleMode()) return;
      if (this.menuKey(key || {})) return;
      // ── 第 4 步的那几个键（docs/claude-parity-plan.md）──
      if (this.search) { if (this.searchKey(s, key || {})) return; }
      const k4 = key || {};
      if (k4.ctrl && !k4.meta && k4.name === 't') { if (this.showTodos()) return; }
      if (k4.ctrl && !k4.meta && k4.name === 'r') { if (this.searchStart()) return; }
      if (k4.ctrl && !k4.meta && k4.name === 's') {
        if (this.chord === 'x') { this.chord = null; if (this.flushNow()) return; }
        else if (this.stashDraft()) return;
      }
      if (k4.ctrl && !k4.meta && k4.name === 'g') { if (this.editExternal()) return; }
      // Ctrl+Enter：大多数终端里它和普通回车发的是同一个字节 —— 只有终端自己报了别的序列才认，
      // 普通回车（序列就是 \r）绝不能被它抢走，不然回车就变成「立刻发排队」了
      if (k4.ctrl && !k4.meta && (k4.name === 'return' || k4.name === 'enter')
        && k4.sequence && k4.sequence !== '\r' && k4.sequence !== '\n') { if (this.flushNow()) return; }
      // 和弦：Ctrl+X 之后下一个键要是 Ctrl+S 才算「立刻发排队」；
      // 按了别的键就把和弦丢掉（不然 Ctrl+X、打几个字、Ctrl+S 会变成「发排队」而不是「暂存草稿」）
      if (this.chord && !(k4.ctrl && !k4.meta && k4.name === 's')) this.chord = null;
      if (k4.ctrl && !k4.meta && k4.name === 'x') this.chord = 'x';   // 记下和弦，不吞（readline 自己还要用 Ctrl+X Ctrl+E）
      // 单独的 Esc：Node 把它报成 meta=true（跟 Alt 键一样），所以只挡 ctrl
      if (k4.name === 'escape' && !k4.ctrl) { if (this.onInterrupt) { this.onInterrupt(); return; } }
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
   * 「@」：引用一个文件（Claude Code 那样，弹一个文件清单，选中的插回输入行）。
   * 没接 onMention、或者面板正开着，就不当这个键管。
   */
  mention() {
    if (!this.onMention) return false;
    if (this.picker || this.decision || this.menu) return false;
    this.onMention();
    return true;
  }

  /** 把选中的文件插到输入行光标处。 */
  insertMention(text) {
    if (!this.rl || this.closed) return;
    this.frame(() => {
      this.rl.write(String(text || ''));
      this.afterKey(false);
    });
  }

  /**
   * Shift+Tab：循环权限档位（plan → ask → auto → plan）。
   * 没接 onCycleMode 就当没有这个键（不吞掉，让 readline 照旧处理）。
   * 面板开着的时候不换档 —— 那时候用户在面板里选，不是在改设置。
   */
  cycleMode() {
    if (!this.onCycleMode) return false;
    if (this.picker || this.decision || this.menu) return false;
    this.onCycleMode();
    return true;
  }

  /**
   * Ctrl+O：展开 / 收起最近那条命令的全文（就地）。
   *
   * 详情只有这一条路：鼠标点开那一条命令是同一个动作（就地展开），
   * 以前还有第二套（切到备用屏的详情页）—— 两套界面干同一件事，键和鼠标还不一样。
   */
  toggleLastBlock() {
    const blocks = this.blocks || [];
    if (!blocks.length) {
      this.flashStatus('这一段还没有命令');
      return true;
    }
    this.toggleBlock(blocks[blocks.length - 1]);
    return true;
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
          // 回答是用户自己粘进来的，也可能带 ESC —— 写回屏幕的那一行要转义
          // （返回给调用方的还是原样那一份，不能改）
          this.write(`${this.live.partial ? '\n' : ''}${question}${termSafe(line)}\n`);
        } else {
          this.drawLive();
        }
        w.resolve(line);
        return;
      }
      // /mode、/usage 这类只读命令马上出结果，不等这一轮结束。其它 / 开头的仍排队。
      if (!this.live.question && this.onLiveSlash && isImmediateCommand(line)) {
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
    // 提示词里可能有模型给的路径和命令串：控制字符原样打到终端会被当成命令执行
    // （一个叫「\u001b[2J.js」的文件，清一次屏；仓库在 odd-files 那条判据里防过同样的事，
    //  但那条只测了 note/warn/error/step/result/diff，确认框是漏网的洞）
    prompt = termSafe(prompt);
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
          this.resumeThinking();   // 问完了：「思考中」接着转
          resolve(line);
        },
      };
      this.waiters.push(waiter);
      this.pauseThinking();   // 等用户回答时别让状态行一直转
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

  /**
   * signal：问的那一方停了（子 agent 被停掉，第一百二十六轮 review）—— 正问着的收起来、按 fallback，排着的轮到时不问。
   * 原来只有 Ctrl+C 作废问题：子 agent 被 close_agent / 一句话结束停掉以后，它的问题照样挂着，主 agent 收不了尾，
   * 按 y 也算不同意，接着打的下一句话被当成回答吃掉。
   */
  async chooseNow(question, options, fallback, { signal } = {}) {
    // 提示词里不许带 ANSI：ask() 会对整段做 termSafe（模型给的路径里可能有 ESC），
    // 带上的话粗体码会被转义成字面的「\x1b[1m」打在屏幕上（第二百九十轮）。
    const asked = this.ask(`${question} ${options.map((o) => `[${o.key}] ${o.label}`).join('  ')} › `, { fresh: true });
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
    if (this.search) lines.push(...this.searchLines());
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
      ? (this.composerRows() || this.rl.getCursorPos().rows)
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
      const view = composerWindow(this.rl.line || '', this.rl.cursor, this.cols(), this.composerLabel());
      const text = this.color
        ? `${view.before}\u001b[40m\u001b[97m${view.cursorText}\u001b[39m\u001b[49m${view.after}`
        : view.text;
      // 面板开着时，输入框那一行显示面板的提示词（'│ 请选择 › '）—— 输入框还在，面板在它上面
      this.rl.setPrompt(this.composerPrompt(this.composerLabel()));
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
    this.thinking = { started: monotonic(), tick: 0, activity: '', paused: false };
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
      this.setStatus(`${this.paint.cyan(pixelFrame(t.tick))} ${this.paint.dim(fitText(`运行中 ${secs}s${label}`, Math.max(10, room)))}`);
      return;
    }
    const secs = Math.floor((monotonic() - t.started) / 1000);
    const act = t.activity ? ` · ${t.activity}` : '';
    this.setStatus(`${this.paint.cyan(pixelFrame(t.tick))} ${this.paint.dim(fitText(`思考中 ${secs}s${act}`, Math.max(10, room)))}`);
  }

  /** 问用户的时候别让「思考中」一直转（第二百九十轮：等计划批准时那行还在跑，像卡住了）。 */
  pauseThinking() {
    if (!this.thinking) return;
    if (this.thinkingTimer) clearInterval(this.thinkingTimer);
    this.thinkingTimer = null;
    this.thinking.paused = true;
    this.setStatus('');
  }

  resumeThinking() {
    if (!this.thinking || !this.thinking.paused) return;
    this.thinking.paused = false;
    this.renderThinking();
    this.thinkingTimer = setInterval(() => this.thinkingTick(), THINKING_FRAME_MS);
    if (this.thinkingTimer.unref) this.thinkingTimer.unref();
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

  markdown(options = {}) {
    return new Markdown((s) => this.write(s), this.color, this.interactive ? () => this.cols() : null, options);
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
    if (this.closed || (!this.blocks.length && !this.currentTasks.length && !this.runShells.length)) return;
    this.queryCursor().then((pos) => {
      if (!pos || this.closed) return;
      if (this.live) {
        const below = this.composerRows() || this.rl.getCursorPos().rows;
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
    const below = () => this.composerRows() || this.rl.getCursorPos().rows;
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

// 搬走的那些方法挂回原型：Ui 还是一个类，外部拿到的东西（Ui 实例、它的字段、它的方法）一个都没变。
Object.assign(Ui.prototype, {
  setLine, setLineQuiet, pasteKey, insertPaste, quietly, pasteSlot, unqueue, expandPastes, enqueue, takeQueued, drainSupplements, steer, steerDelivered, reclaimSteers,
  menuKey, atMainPrompt, afterKey, menuLines, repaint,
  pick, pickKey, setPickerPrompt, repaintPicker, pickerLines, finishPick,
  decide, decideNow, decisionEntries, decisionFocus, decisionKey, acceptDecision, advanceDecision, setDecisionPrompt, repaintDecision, decisionLines, finishDecision, choose, cancelQuestion, dropQuestion,
  shellBlockLines, shellLiveLines, startShell, endShell, emitShell, backgroundShell, flashStatus, command,
  watchTasks, pokeTasks, collectTasks, taskLines, toggleTask, refreshTasks, footerLines, setFooterProvider, setUpdateNotice, paintTasksUnderPrompt,
  usesComposer, composerRows, composerPrompt, composerLabel, composerResizeRows, modalPrompt, showTerminalCursor, paintComposerTail, askComposer, refreshComposer,
  searchStart, searchKey, searchRefresh, searchLines, repaintSearch, stashDraft, editExternal, flushNow, showTodos,
});
