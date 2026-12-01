// 「按原文替换一段」—— 纯函数，不碰文件。edit_file 走它（命令行和网页 / 桌面应用的代码模式是同一份循环，第九十七轮起只有这一份实现），
// 用例表在 conformance/text-edit.json。
//
// 规矩（第九轮定的，第十轮提成一处）：
//   - old_string 必须一字不差、只出现一次；出现几处时说出行号，replace_all 才全换；
//   - 全是 \r\n 的文件：在统一成 \n 的文本里比、换，写回去变回 \r\n（模型给的永远是 \n，原来多行的永远「没找到」）；
//     混着两种换行的不动它，照原样一字不差地比；
//   - 没找到时给线索：先按「忽略空白」找同样的几行（缩进、行尾空白、全角空格不一样），找到就说在第几行、原文是什么；
//     找不到再看第一行在哪（那段多半被改过了）。原来只回「没找到」，模型凭记忆再拼、又错，几轮之后放弃替换、整份重写。
//   - 没给 new_string 不等于「换成空」，拒绝；要删一段得明写 new_string: ""。新旧一模一样也拒（第八十六轮）——
//     仓库评测里模型把替换后的文字放进了 content、没给 new_string，原来当成换成空，一声不响删了 32 行、回「已修改 +0 -32」；
//     新旧一样时回「已修改 +0 -0」，模型以为改上了。
//   - 有限容错（第二百零九轮，M3）：精确匹配不到时只在两种情况下自动套用，都要**唯一命中**、都不用于 replace_all：
//     ① 引号归一化（‘’“”「」『』和直引号互换）；② 整块统一缩进偏移（每个非空行多 / 少同样的 N 个空格或 N 个 Tab，new_string 跟着调）。
//     套用了就带回 lenient，工具在结果里写明。行内空白不同、只有某一行缩进不同、空格 Tab 混用、多处命中，照旧拒绝。

// 两边一样的空白集合：写死，不用 \s —— JS 的 \s 与 Java 的 \s 范围不同，一致性用例会分叉
const WS = /[ \t\n\r\f\v\u00a0\u3000]+/g;
const squash = (line) => line.replace(WS, ' ').replace(/^ +| +$/g, '');
const SHOW_CHARS = 2000;

function occurrences(hay, needle) {
  const out = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}
const lineAt = (text, index) => text.slice(0, index).split('\n').length;

export function hintFor(text, needle) {
  const lines = text.split('\n');
  const want = needle.split('\n').map(squash);
  while (want.length && !want[0]) want.shift();
  while (want.length && !want[want.length - 1]) want.pop();
  if (!want.length) return null;
  const show = (from, to) => {
    const block = lines.slice(from, to).join('\n');
    return block.length > SHOW_CHARS ? `${block.slice(0, SHOW_CHARS)}\n…` : block;
  };
  for (let i = 0; i + want.length <= lines.length; i++) {
    if (want.every((w, k) => squash(lines[i + k]) === w)) {
      return { kind: 'whitespace', from: i + 1, to: i + want.length, original: show(i, i + want.length) };
    }
  }
  const first = want[0];
  const near = lines.findIndex((l) => squash(l) === first || (first.length >= 8 && squash(l).includes(first)));
  return near >= 0 ? { kind: 'first_line', at: near + 1, current: show(near, near + want.length + 2) } : null;
}

// ── 有限容错（第二百零九轮）──────────────────────────────────────────────

/** 引号归一化：弯引号、中文引号都当成直引号比。一个字符换一个字符，下标不变 */
const QUOTES = { '‘': "'", '’': "'", '‚': "'", '′': "'", '“': '"', '”': '"', '„': '"', '″': '"', '「': '"', '」': '"', '『': '"', '』': '"' };
const plainQuotes = (s) => s.replace(/[‘’‚′“”„″「」『』]/g, (c) => QUOTES[c]);

function byQuotes(hay, needle) {
  const h = plainQuotes(hay);
  const n = plainQuotes(needle);
  if (n === needle && h === hay) return null;   // 两边都没有弯引号：不是这种情况
  const at = occurrences(h, n);
  if (at.length !== 1) return null;
  return { start: at[0], end: at[0] + needle.length, from: lineAt(hay, at[0]), to: lineAt(hay, at[0] + needle.length - 1) };
}

const indentOf = (l) => /^[ \t]*/.exec(l)[0];

/**
 * 整块统一缩进偏移：old 的每个非空行和原文对应行比，缩进只差同样的一截（都是空格或都是 Tab），其余一字不差。
 * 返回 { start, end, from, to, delta, unit }：delta > 0 是原文比 old 深。只认一处命中；空格 / Tab 混用不猜。
 */
function byIndent(hay, needle) {
  const want = needle.split('\n');
  while (want.length && !want[0].trim()) want.shift();
  while (want.length && !want[want.length - 1].trim()) want.pop();
  if (!want.length) return null;
  const lines = hay.split('\n');
  const hits = [];
  for (let i = 0; i + want.length <= lines.length && hits.length < 2; i++) {
    let delta = null;
    let unit = null;
    let ok = true;
    for (let k = 0; k < want.length && ok; k++) {
      const w = want[k];
      const l = lines[i + k];
      if (!w.trim()) { ok = !l.trim(); continue; }
      const wi = indentOf(w);
      const li = indentOf(l);
      if (w.slice(wi.length) !== l.slice(li.length)) { ok = false; break; }
      const longer = li.length >= wi.length ? li : wi;
      const shorter = li.length >= wi.length ? wi : li;
      if (!longer.startsWith(shorter)) { ok = false; break; }   // 前面那一截要一样（不把空格换成 Tab）
      const extra = longer.slice(shorter.length);
      if (extra && !/^( +|\t+)$/.test(extra)) { ok = false; break; }
      const d = (li.length - wi.length);
      const u = extra ? extra[0] : unit;
      if (delta == null) { delta = d; unit = u; } else if (d !== delta || (u && unit && u !== unit)) ok = false;
      if (u && !unit) unit = u;
    }
    if (ok && delta) hits.push({ i, delta, unit });
  }
  if (hits.length !== 1) return null;
  const { i, delta, unit } = hits[0];
  const start = lines.slice(0, i).join('\n').length + (i ? 1 : 0);
  const end = start + lines.slice(i, i + want.length).join('\n').length;
  return { start, end, from: i + 1, to: i + want.length, delta, unit: unit || ' ' };
}

/** new_string 按同样的偏移调：深了就每个非空行前面补，浅了就削（削到 0 为止，不变负） */
function shiftIndent(text, delta, unit) {
  return text.split('\n').map((l) => {
    if (!l.trim()) return l;
    if (delta > 0) return unit.repeat(delta) + l;
    const ind = indentOf(l);
    let cut = 0;
    while (cut < -delta && cut < ind.length && ind[cut] === unit) cut++;
    return l.slice(cut);
  }).join('\n');
}

/**
 * 在 text 里把 oldStr 换成 newStr（newStr 没给 = null / undefined，不是空字符串）。
 * 成功：{ text, replaced }；拒绝：{ error: { kind: 'empty_old' | 'missing_new' | 'not_found' | 'no_change' | 'ambiguous', … } }。
 * 'with_content'（edit_file 给了 content）、'wrong_tool'（write_file 给了 old_string / new_string）由调用的工具判，说法也在 describeEditError 里。
 */
export function applyEdit(text, oldStr, newStr, { replaceAll = false } = {}) {
  const old = String(oldStr ?? '');
  if (!old) return { error: { kind: 'empty_old' } };
  if (newStr == null) return { error: { kind: 'missing_new' } };
  const crlf = text.includes('\r\n') && !/(^|[^\r])\n/.test(text);
  const hay = crlf ? text.replace(/\r\n/g, '\n') : text;
  const needle = crlf ? old.replace(/\r\n/g, '\n') : old;
  const replacement = crlf ? String(newStr).replace(/\r\n/g, '\n') : String(newStr);
  const at = occurrences(hay, needle);
  if (!at.length) {
    const back = (t) => (crlf ? t.replace(/\n/g, '\r\n') : t);
    if (!replaceAll) {
      const q = byQuotes(hay, needle);
      if (q) {
        if (replacement === hay.slice(q.start, q.end)) return { error: { kind: 'no_change' } };
        return { text: back(hay.slice(0, q.start) + replacement + hay.slice(q.end)), replaced: 1, lenient: { kind: 'quotes', from: q.from, to: q.to } };
      }
      const ind = byIndent(hay, needle);
      if (ind) {
        const shifted = shiftIndent(replacement.replace(/^\n+|\n+$/g, ''), ind.delta, ind.unit);
        if (shifted === hay.slice(ind.start, ind.end)) return { error: { kind: 'no_change' } };
        return { text: back(hay.slice(0, ind.start) + shifted + hay.slice(ind.end)), replaced: 1, lenient: { kind: 'indent', shift: ind.delta, from: ind.from, to: ind.to } };
      }
    }
    return { error: { kind: 'not_found', hint: hintFor(hay, needle) } };
  }
  if (replacement === needle) return { error: { kind: 'no_change' } };
  if (at.length > 1 && !replaceAll) return { error: { kind: 'ambiguous', count: at.length, lines: at.map((i) => lineAt(hay, i)) } };
  const next = at.length > 1 ? hay.split(needle).join(replacement) : hay.slice(0, at[0]) + replacement + hay.slice(at[0] + needle.length);
  return { text: crlf ? next.replace(/\n/g, '\r\n') : next, replaced: at.length };
}

/** 宽松匹配套用了：结果里写明（第二百零九轮），模型下次照原文抄 */
export function lenientNote(lenient) {
  if (!lenient) return '';
  const where = lenient.from === lenient.to ? `第 ${lenient.from} 行` : `第 ${lenient.from}–${lenient.to} 行`;
  if (lenient.kind === 'quotes') return `；old_string 的引号和原文不一样（弯引号 / 直引号），按引号宽松匹配到${where}`;
  return `；old_string 的缩进和原文整块差 ${Math.abs(lenient.shift)} 格，按缩进宽松匹配到${where}，new_string 也按原文的缩进放了`;
}

/** 拒绝的原因说给模型听：说清在哪、原文是什么、该怎么改。 */
export function describeEditError(error, rel) {
  if (error.kind === 'empty_old') return 'old_string 不能为空';
  if (error.kind === 'missing_new') {
    return `只给了 old_string，没给 new_string —— 不知道要换成什么，这次没改 ${rel}。`
      + '把改完的样子放进 new_string；真要删掉这一段，就明写 new_string: ""。';
  }
  if (error.kind === 'no_change') {
    return `new_string 和 old_string 一模一样，这次 ${rel} 什么都没改。把 new_string 写成改完的样子；要是那里已经是对的，就不用再改。`;
  }
  if (error.kind === 'with_content') {
    return `edit_file 没有 content 这个参数，这次没改 ${rel}：换成的文字放 new_string；整份写入 / 追加用 write_file。`;
  }
  if (error.kind === 'wrong_tool') {
    return `write_file 只管整份写入和追加，不收 old_string / new_string，这次没改 ${rel}：改一段用 edit_file（path、old_string、new_string）。`;
  }
  if (error.kind === 'ambiguous') {
    const where = error.lines.slice(0, 12).join('、');
    return `old_string 在 ${rel} 里出现了 ${error.count} 处（第 ${where}${error.lines.length > 12 ? ' …' : ''} 行）。`
      + '只改其中一处就多带几行上下文让它唯一；要全部替换就加 replace_all: true。';
  }
  const h = error.hint;
  if (h && h.kind === 'whitespace') {
    return `old_string 在 ${rel} 里没有一字不差的原文，但第 ${h.from}–${h.to} 行只差空白（缩进、空格或行尾空白不一样）。`
      + `那几行的原文是（照这个抄，缩进也要一样）：\n${h.original}`;
  }
  if (h && h.kind === 'first_line') {
    return `old_string 在 ${rel} 里没找到。它的第一行出现在第 ${h.at} 行，但后面对不上 —— 那一段可能已经被改过了。`
      + `第 ${h.at} 行起现在是：\n${h.current}\n先按现在的内容重新拼 old_string。`;
  }
  return `old_string 在 ${rel} 里没找到（空格、缩进、换行都要一字不差）。先 read_file 看一下现在的原文，不要凭记忆拼。`;
}
