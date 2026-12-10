// 一行文字的来去：输入行、粘贴、排队、补充给这一轮。
// 排队和补充是「消息在路上的状态」，跟「屏幕上画了什么」正交，所以不跟渲染混在一起。
import { termSafe } from '../render/term.js';
import { PASTE_INLINE_MAX, PASTE_TOKEN } from './constants.js';

export function setLine(text) {
  this.rl.write(null, { ctrl: true, name: 'e' });
  this.rl.write(null, { ctrl: true, name: 'u' });
  this.rl.write(text);
}

/** 把输入行换成 text（光标在末尾）。走 rl.write 这个公开接口。 */
/**
 * 只换输入行的内容、不让 readline 自己重画 —— 接着由调用方整块重画活动区时用。
 * setLine 走 rl.write，readline 会立刻在光标处补画一次提示符：决策面板收起时这一下把「│ › 」打在答案摘要
 * 下面，紧跟着画的输入框上边框接在它后面，屏幕比记的多出一行，之后的「⎿」、步骤点全错一行（用户 2026-12-02）。
 */
export function setLineQuiet(text) {
  this.rl.line = String(text || '');
  this.rl.cursor = this.rl.line.length;
}

/**
 * 括号粘贴：粘贴的内容自己攒着，不交给 readline —— 交给它的话，内容里的每个换行都是一次回车，
 * 一段五行的报错就成了五条消息（原来就是这样：第一行立刻发出，其余每行各排成一轮）。
 */
export function pasteKey(s, key) {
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
export function insertPaste(text) {
  if (!text) return;
  this.afterKey(this.quietly(() => this.rl.write(this.pasteSlot(text))));
}

/**
 * 输入框开着时，让 readline 只改 rl.line / rl.cursor、不往屏幕上画；返回 readline 有没有画。
 * 框只显示光标附近的一行，readline 却按整段原文算光标在第几行：退格、方向键、翻历史时它整行重画，
 * 先按它记的行数往上挪 —— 和框的位置对不上，每按一下就吞掉框上面一行输出（用户 2026-12-03：「连续按两下删除键就把上面一行吞掉」）；
 * 字长过一行之后，打字也一样。readline 不画，光标就一直停在框里那一行，接着由框整块重画。
 */
export function quietly(fn) {
  if (!this.usesComposer()) { fn(); return true; }
  const output = this.rl.output;
  this.rl.output = null;
  try { fn(); } finally { this.rl.output = output; }
  return false;
}

/** 输入行里放什么：短的一行原样；有换行或者很长就是一个占位（回车时 expandPastes 换回原文）。 */
export function pasteSlot(text) {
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
export function unqueue() {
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

export function expandPastes(line) {
  return String(line).replace(PASTE_TOKEN, (token, n) => (this.pastes.has(Number(n)) ? this.pastes.get(Number(n)) : token));
}

/** 排队；同一批到达的几行并进上一条。 */
export function enqueue(line) {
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

/** 排队中的消息（工作时按回车发的）；下一轮要用。 */
export function takeQueued() {
  return this.queue.shift();
}

/**
 * 追目标时，把排到下一轮的普通补充取走（交给那一轮的收件箱）。
 * / 开头的命令留在队列里，等目标停了再当命令执行。
 */
export function drainSupplements() {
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

/**
 * 补充给这一轮。同一批到达的几行（终端不支持括号粘贴时粘进来的）合成一句再交：攒到下一个 setImmediate。
 * 交不进去（这一轮在收尾）就排队，成为下一句。
 */
export function steer(line) {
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
export function steerDelivered(items) {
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
export function reclaimSteers() {
  this.steerTo = null;
  const left = this.steering.splice(0).map((m) => m.lines.join('\n').trim()).filter(Boolean);
  if (this.burst && this.burst.steer) this.burst = null;
  if (left.length) this.queue.unshift(...left);
}
