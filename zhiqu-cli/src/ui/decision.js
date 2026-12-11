// 模型的 ask_user 决策面板：几道题依次问、每题下面几个选项、可以填「其他」。
// 面板开着的时候输入框让位 —— 屏幕位置由这一套独占。
import { fitText, termSafe } from '../render/term.js';
import { OTHER_OPTION } from '../decisions.js';

export function decide(questions, { signal } = {}) {
  const epoch = this.chooseEpoch;
  const live = () => epoch === this.chooseEpoch && !(signal && signal.aborted);
  const turn = this.chooseChain.then(() => (live() ? this.decideNow(questions, { signal }) : { cancelled: true, answers: [] }));
  this.chooseChain = turn.catch(() => {});
  return turn;
}

export function decideNow(questions, { signal } = {}) {
  if (!this.interactive || this.closed) return Promise.resolve({ cancelled: true, answers: [] });
  this.pauseThinking();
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

export function decisionEntries(question) {
  return [
    ...question.options,
    ...(question.allowOther ? [{ id: OTHER_OPTION, label: '其他输入…' }] : []),
    { id: '__submit__', label: '提交答案' },
  ];
}

export function decisionFocus() {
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

export function decisionKey(_s, key) {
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

export function acceptDecision() {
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

export function advanceDecision() {
  const d = this.decision;
  const unanswered = d.questions.findIndex((q) => !d.answers.has(q.id));
  if (unanswered >= 0) {
    d.index = unanswered;
    d.selected = this.decisionFocus();
    return;
  }
  d.selected = this.decisionEntries(d.questions[d.index]).length - 1;
}

export function setDecisionPrompt() {
  // 和选择器一样：提示词画在输入框那一行，不占用 live.question（输入框不再整个让位）
  this.decisionPrompt = this.decision ? (this.decision.editing ? '其他输入（Enter 保存，Esc 返回）›' : '请选择 ›') : null;
}

export function repaintDecision() {
  if (!this.decision) return;
  this.frame(() => {
    this.setDecisionPrompt();
    this.eraseLive();
    this.drawLive();
  });
}

export function decisionLines() {
  const d = this.decision;
  const question = d.questions[d.index];
  const room = this.cols() - 1;
  const safeFit = (value) => fitText(termSafe(String(value), { singleLine: true }), room);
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

export function finishDecision(outcome) {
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
    this.setDecisionPrompt();   // 提示词也要清（第二百八十八轮，和选择器同一个毛病）
    const summary = `${lines.map((line) => termSafe(line)).join('\n')}\n`;
    if (this.live) this.writeNow(summary);
    else this.output.write(summary);
    if (!this.closed) {
      this.setLineQuiet(d.draft);
      // writeNow 在干活时已经擦掉、写摘要、把活动区（含输入框）重画过一次；再画就在光标处叠出第二个框
      if (this.live) { if (!this.live.drawn) this.drawLive(); }
      else this.promptAgain();
    }
    this.resumeThinking();
    d.resolve(outcome);
  });
}

/**
 * 问一个单字母的选择；输入结束、或者回答不在选项里时返回 fallback。
 * 一次只问一个（第一百二十轮）：几个子 agent 同时要确认时，原来两个问题一起挂着 —— 屏幕上是后一个，回车交给的是前一个，
 * 看着「写入 b.js？」按 y，批准的是 a.js。排队一个一个问；Ctrl+C 作废问题时，还排着没问出来的也一并按不同意。
 */
export function choose(question, options, fallback, { signal } = {}) {
  const epoch = this.chooseEpoch;
  const live = () => epoch === this.chooseEpoch && !(signal && signal.aborted);
  const turn = this.chooseChain.then(() => (live() ? this.chooseNow(question, options, fallback, { signal }) : fallback));
  this.chooseChain = turn.catch(() => {});
  return turn;
}

/**
 * Ctrl+C 打断这一轮时，正在问的确认一并作废（按不同意算）。
 * 原来只中断了这一轮、问题还挂着：屏幕上照样是「写入 b.js？」、思考中的图案照样在转，
 * 用户接着打的下一句话被当成对这个问题的回答吃掉（第十三轮真终端实测：「还在吗」→「用户没有同意，没写」，那句话没了）。
 */
export function cancelQuestion() {
  this.chooseEpoch += 1;     // 排着还没问出来的确认：轮到它们时直接按不同意（见 choose）
  if (this.decision) this.finishDecision({ cancelled: true, answers: [] });
  const fresh = this.waiters.filter((w) => w.fresh);
  if (!fresh.length) return;
  this.waiters = this.waiters.filter((w) => !w.fresh);
  this.dropQuestion('（取消）');
  for (const w of fresh) w.resolve(null);
}

/** 屏幕上正问着的问题收起来、连同为什么没有回答留成一行（答过的问题也是这样留着的，见 handleLine）。 */
export function dropQuestion(why) {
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
