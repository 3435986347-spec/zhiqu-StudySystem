// /resume 之后把那段会话之前的聊天记录原样显示出来（2026-09-25 用户要的）。
//
// 原来 /resume 只说一句「接着这段会话（N 条记录）」，模型那边有上下文，用户这边屏幕是空的 ——
// 不记得上次聊到哪、改了哪些文件，只能凭印象接着说。
//
// 显示的是原话（SessionStore.transcript），不是发给模型的那一份：压缩过的话，模型只看得到摘要，
// 但用户翻回去要看的是当时说了什么。每一步的写法和当时一样（⏺ 做了什么、⎿ 结果的第一行），
// 不是用户打的 user 消息（goal 模式推的下一轮、命令行补的说明）不显示成「› …」。
import { describeCall, parseArgs, QUIET_TOOLS } from './agent.js';
import { judgmentText } from './steps.js';
import { generatedOrigin } from './origins.js';
import { steerText } from './steer.js';

const RESULT_CHARS = 120;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  return content == null ? '' : String(content);
}

function firstLine(text) {
  const line = text.split('\n').find((l) => l.trim()) || '';
  return line.length > RESULT_CHARS ? `${line.slice(0, RESULT_CHARS)}…` : line;
}

function originOf(entry) {
  if (entry.origin) return entry.origin;
  // 没有 origin 标记的旧记录：靠命令行自己写的那几句固定开头认
  return generatedOrigin(textOf(entry.message.content));
}

/**
 * 把 transcript() 的条目画出来。返回画了几条用户消息（没有就说没有）。
 * 和当时的显示同一个规矩（第十二轮）：默认不显示调工具那几条回复里的字（思考过程）、不显示读 / 搜 / 列目录；verbose 全显示。
 */
/** /resume 时回放最后几轮 */
export const REPLAY_TURNS = 20;

export function replayTranscript(ui, entries, { verbose = false, lastTurns = REPLAY_TURNS, fullLog = null } = {}) {
  const hiddenCalls = new Set();
  const said = entries.filter((e) => e.kind === 'message');
  if (!said.length) {
    ui.note('· 这段会话还没有聊天记录');
    return 0;
  }
  // 只回放最后 lastTurns 轮（第十八轮）：原来整段打出来 —— 一段几万条的会话 /resume 往终端里灌三万行、2.7MB，
  // 翻不回去、终端要画好几秒。一轮 = 从用户说的一句话开始
  const turnStarts = [];
  entries.forEach((e, i) => { if (e.kind === 'message' && e.message.role === 'user' && !originOf(e)) turnStarts.push(i); });
  const from = turnStarts.length > lastTurns ? turnStarts[turnStarts.length - lastTurns] : 0;
  ui.line(ui.paint.dim('── 之前的记录 ──'));
  if (from > 0) {
    ui.note(`· 前面还有 ${turnStarts.length - lastTurns} 轮没显示，这里只显示最后 ${lastTurns} 轮${fullLog ? `（完整记录在 ${fullLog}）` : ''}`);
  }
  let users = 0;
  for (const e of entries.slice(from)) {
    if (e.kind === 'compact') {
      ui.note('· （这里压缩过一次：之后模型看到的是上面这些的摘要，这里照样显示原话）');
      continue;
    }
    if (e.kind === 'mode') {
      ui.note(`· 档位切到 ${e.mode}`);
      continue;
    }
    const m = e.message;
    if (m.role === 'user') {
      const origin = originOf(e);
      if (origin === 'system') continue;
      const text = textOf(m.content);
      // 干活中途补的话（第一百五十轮）：不是新的一句，挂在这一轮里显示
      const steer = steerText(text);
      if (origin === 'steer' || steer != null) {
        ui.note(`↳ 补充：${firstLine(steer ?? text)}`);
        continue;
      }
      if (origin === 'goal') {
        ui.note(`· 🎯 ${firstLine(text)}`);
        continue;
      }
      users++;
      ui.line();
      ui.line(`${ui.paint.bold('›')} ${text}`);
      continue;
    }
    if (m.role === 'assistant') {
      const text = textOf(m.content);
      const calls = m.tool_calls || [];
      // 安静模式：调工具前的那一句只留一行判断（第一百三十轮），不把整段推测铺出来。verbose 原样
      if (calls.length && !verbose) {
        const said = judgmentText(text);
        if (said) ui.note(`· ${said}`);
      } else if (text.trim()) {
        const md = ui.markdown();
        md.feed(text.endsWith('\n') ? text : `${text}\n`);
        md.finish();
      }
      for (const call of calls) {
        const name = call.function && call.function.name;
        if (!verbose && QUIET_TOOLS.has(name)) { hiddenCalls.add(call.id); continue; }
        const parsed = parseArgs(call.function && call.function.arguments);
        const said = describeCall(name, parsed.ok ? parsed.value : {});
        if ((name === 'shell' || name === 'run_command') && typeof ui.command === 'function') ui.command(said);
        else ui.step(said);
      }
      continue;
    }
    if (m.role === 'tool' && !hiddenCalls.has(m.tool_call_id)) ui.result(firstLine(textOf(m.content)));
  }
  ui.line(ui.paint.dim('── 以上是之前的记录 ──'));
  return users;
}
