// 知识 Wiki 的编辑内核验证版（第七十轮，docs/rounds/round-70.md）：CodeMirror 6 的「实时预览」。
// Markdown 原文是唯一的真相：编辑器只决定怎么显示，不改写 —— 不改内容就保存，回来是一模一样的字节
//（现在的 contentEditable 编辑器保存时要把 HTML 转回 Markdown，嵌套列表、代码块语言、表格对齐、硬换行都会丢）。
// 光标不在的地方藏语法、显示成品（标题、加粗、斜体、删除线、行内代码、链接、[[双链]]、公式、任务勾选），光标进去才露出原文。
// 第七十三轮补齐：下划线 <u>、图片（粘贴 / 拖进走同一个上传，显示成图）、表格（光标不在时画成表格）、代码块着色（和阅读模式同一套）、
// 段落格式下拉和 ⌘B / ⌘I / ⌘U、阅读模式里点哪个字进编辑光标就落在原文那个字上（anchorFromCaret → sourcePosition）。
// 第八十轮起是默认的编辑器（试用开关去掉；加载不上时退回原来的 contentEditable）。阅读模式照旧用 renderMarkdown。
import {
  EditorState, EditorSelection, StateField, StateEffect, Compartment, EditorView, Decoration, ViewPlugin, WidgetType, keymap, drawSelection,
  defaultKeymap, history, historyKeymap, indentWithTab, syntaxTree, syntaxHighlighting, HighlightStyle, LanguageSupport,
  markdownLanguage, insertNewlineContinueMarkup, deleteMarkupBackward, autocompletion, completionKeymap, tags, placeholder,
  closeBrackets, closeBracketsKeymap, undo, redo
} from './vendor/codemirror/codemirror.js';

// ── 自动配对（第八十四轮，照 Obsidian）────────────────────────────────────
// 打「(」出「()」、在「)」前面打「)」只是跳过、删「(」连带删「)」（CodeMirror 的 closeBrackets）；反引号也配（行内代码）。
// 引号紧跟在字后面不配（don't 的那一撇），这是 closeBrackets 自己的规矩
export const PAIRED = ['(', '[', '{', '"', "'", '`'];
/** 选中了字再打这几个：把选中的包起来（** 就是打两次），不是替换掉。Obsidian 的「自动配对 Markdown 语法」 */
export const WRAPPERS = ['*', '_', '~', '='];
/** 选区里每一段包上 ch；空的光标照常插字。返回 null 表示不归它管 */
export function wrapRanges(state, ch) {
  if (!WRAPPERS.includes(ch) || state.selection.ranges.every((r) => r.empty)) return null;
  return state.changeByRange((r) => (r.empty
    ? { changes: { from: r.from, insert: ch }, range: EditorSelection.cursor(r.from + 1) }
    : { changes: [{ from: r.from, insert: ch }, { from: r.to, insert: ch }], range: EditorSelection.range(r.from + 1, r.to + 1) }));
}
/** [[ 补全选中一个页名：后面已经有自动配上的 ]] 就不再加，光标落到 ]] 后面 */
export function wikiLinkInsert(state, title, from, to) {
  const closed = state.sliceDoc(to, to + 2) === ']]';
  return { changes: { from, to, insert: closed ? title : title + ']]' }, selection: EditorSelection.cursor(from + title.length + 2) };
}

// ── 纯文本扫描（node 里能跑的部分） ─────────────────────────────────────

/** [[目标]]、[[目标|显示]]、![[嵌入]]；反斜杠转义的不算 */
export function wikiLinkRanges(text, offset = 0) {
  const out = [];
  const re = /(!?)\[\[([^\]\n]+?)\]\]/g;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > 0 && text[m.index - 1] === '\\') continue;
    const raw = m[2]; const bar = raw.indexOf('|');
    const target = (bar >= 0 ? raw.slice(0, bar) : raw).trim();
    out.push({ from: offset + m.index, to: offset + m.index + m[0].length, target, label: (bar >= 0 ? raw.slice(bar + 1) : raw).trim(), embed: m[1] === '!' });
  }
  return out;
}

/** 行内公式 $…$：两边不贴空格、不是 $$、没被转义（和 renderMarkdown 认的写法一致） */
export function inlineMathRanges(text, offset = 0) {
  const out = [];
  // 手动扫，不用后行断言 (?<!\s)：Safari 16.4 之前的 WebKit 整份脚本解析失败（第三百零一轮 F43）。
  // 规则和原来一致：$ 不被转义、后面不贴空格、不是 $$、闭合 $ 前面不贴空格、闭合 $ 后面不是 $。
  const s = String(text || '');
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '$' || s[i - 1] === '\\' || s[i + 1] === '$' || s[i + 1] === '\n' || /\s/.test(s[i + 1] || '')) { i++; continue; }
    let j = i + 1;
    while (j < s.length && s[j] !== '$' && s[j] !== '\n') j++;
    if (j < s.length && s[j] === '$' && s[j + 1] !== '$' && !/\s/.test(s[j - 1] || '')) {
      out.push({ from: offset + i, to: offset + j + 1, tex: s.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

/**
 * 一行里的 $$…$$（第一百零二轮）：阅读视图和表格认（renderMarkdown 画成公式），编辑器原来不认，同一句话两边不一样。
 * 和 renderMarkdown 同一条：里面要像公式（有 \ ^ _ { } 或字母，「$$10」这种不算）、没被转义。alone = 这一行只有它（阅读时画成块）
 */
export function displayMathRanges(text, offset = 0) {
  const out = [];
  const re = /\x24\x24([^\x24\n]{1,200}?)\x24\x24/g;   // \x24 就是 $
  let m;
  while ((m = re.exec(text))) {
    if ((m.index > 0 && text[m.index - 1] === '\\') || !/[\\^_{}a-zA-Z]/.test(m[1])) continue;
    const lineStart = text.lastIndexOf('\n', m.index - 1) + 1, lineEnd = text.indexOf('\n', m.index);
    const alone = !text.slice(lineStart, m.index).trim() && !text.slice(m.index + m[0].length, lineEnd < 0 ? text.length : lineEnd).trim();
    out.push({ from: offset + m.index, to: offset + m.index + m[0].length, tex: m[1].trim(), alone });
  }
  return out;
}

/** 块公式：单独一行的 $$ 到下一个单独一行的 $$ */
export function blockMathRanges(text) {
  const out = [];
  const lines = text.split('\n');
  let pos = 0; let open = null;
  for (const line of lines) {
    if (line.trim() === '$$') {
      if (open == null) open = pos;
      else { out.push({ from: open, to: pos + line.length, tex: text.slice(text.indexOf('\n', open) + 1, pos - 1) }); open = null; }
    }
    pos += line.length + 1;
  }
  return out;
}

/** 选区两边加 / 去标记（加粗 **、斜体 *、行内代码 `、下划线 <u> </u>）：已经包着就去掉，没有就加上；返回 CodeMirror 的 changes 和新选区 */
export function toggleWrap(text, from, to, open, close = open) {
  const before = text.slice(Math.max(0, from - open.length), from); const after = text.slice(to, to + close.length);
  if (before === open && after === close) {
    return { changes: [{ from: from - open.length, to: from, insert: '' }, { from: to, to: to + close.length, insert: '' }],
      anchor: from - open.length, head: to - open.length };
  }
  return { changes: [{ from, insert: open }, { from: to, insert: close }], anchor: from + open.length, head: to + open.length };
}

/** 百分号编码一个字符（插入链接用） */
const percent = (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase();

/**
 * 插入链接（第七十四轮 review：原来选中的字被网址整个换掉）：选中了字就拿它做链接文字，没选就用网址；方括号、换行换成空格，链接不断。
 * 网址照浏览器的规范写法（new URL：路径里的反斜杠就是 /、中文转码；IPv6 的 [::1] 和查询里的 a[]=1 原样，方括号在网址里不断链接），
 * 再把圆括号写成 %28 / %29（不成对的 ) 会提前把链接收尾）、查询和锚点里剩下的反斜杠写成 %5C（结尾的 \ 会把 ) 转义掉）。
 * 没选字时网址做链接文字，里面的方括号写成 %5B / %5D（链接文字里的 ] 会把文字提前收尾）；链接文字以反斜杠结尾时补一个空格。
 */
export function linkMarkdown(selected, href) {
  let url;
  try { url = new URL(String(href)).href; } catch (e) { url = String(href); }
  const target = url.replace(/[()\\]/g, percent);
  let label = String(selected || '').replace(/[[\]\r\n]/g, ' ');
  if (!label.trim()) label = String(href).replace(/[[\]]/g, percent);
  if (label.endsWith('\\')) label += ' ';
  return '[' + label + '](' + target + ')';
}

/** 加粗 / 斜体 / 下划线的快捷键（第七十三轮：contentEditable 里是浏览器自己做的，CodeMirror 里要自己接；和工具栏同一个 toggleWrap） */
export const FORMAT_KEYS = [{ key: 'Mod-b', open: '**' }, { key: 'Mod-i', open: '*' }, { key: 'Mod-u', open: '<u>', close: '</u>' }];

/** 段落格式（工具栏的下拉，第七十三轮）：选中的几行换成标题 / 引用 / 无序 / 有序 / 任务 / 正文 —— 换掉行首原来的符号、留着列表的缩进；
 *  代码块在上下加 ``` 围栏，分隔线在这一行后面另起一行。返回 CodeMirror 的 changes（按位置排好） */
export function setBlock(text, from, to, kind) {
  const lineStart = (pos) => text.lastIndexOf('\n', pos - 1) + 1;
  const lineEnd = (pos) => { const i = text.indexOf('\n', pos); return i < 0 ? text.length : i; };
  const first = lineStart(from), last = lineEnd(to > from && text[to - 1] === '\n' ? to - 1 : to);
  if (kind === 'CODE') return [{ from: first, insert: '```\n' }, { from: last, insert: '\n```' }];
  if (kind === 'HR') return [{ from: last, insert: '\n\n---' }];
  const heading = /^H([1-6])$/.exec(kind);
  const out = []; let n = 0;
  for (let pos = first; pos <= last;) {
    const end = lineEnd(pos), line = text.slice(pos, end);
    const m = /^(\s*)(#{1,6}\s+|>\s?|[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+[.)]\s+)?/.exec(line);
    const next = heading ? '#'.repeat(+heading[1]) + ' ' : kind === 'QUOTE' ? '> ' : kind === 'UL' ? '- ' : kind === 'OL' ? (++n) + '. ' : kind === 'TASK' ? '- [ ] ' : '';
    // 标题、引用只能顶格；空行不加符号（只有一行时照加，光标在空行上选「标题」就是要开一个标题）
    if (line.trim() || first === last) out.push({ from: pos, to: pos + m[1].length + (m[2] || '').length, insert: (heading || kind === 'QUOTE' ? '' : m[1]) + next });
    pos = end + 1;
  }
  return out;
}

/** 行内代码 `…` 占的范围（里面的 <u>、$ 都是字面量） */
function codeSpans(text) {
  const out = []; const re = /`[^`\n]+`/g; let m;
  while ((m = re.exec(text))) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** <u>…</u>（第七十三轮：工具栏的下划线）：from / to 是整段，openTo / closeFrom 是里面的字；行内代码里的不算 */
export function underlineRanges(text, offset = 0) {
  const out = []; const code = codeSpans(text); const re = /<u>([^<\n]*?)<\/u>/g; let m;
  while ((m = re.exec(text))) {
    if (code.some(([a, b]) => m.index < b && m.index + m[0].length > a)) continue;
    out.push({ from: offset + m.index, openTo: offset + m.index + 3, closeFrom: offset + m.index + 3 + m[1].length, to: offset + m.index + m[0].length });
  }
  return out;
}

/** 按行走一遍，跳过 ``` 代码块和 $$ 公式块（和 renderMarkdown 认的一样）；visit(line, pos, kind)，kind 是 'text' / 'code' */
function eachLine(text, visit) {
  let pos = 0, fence = false, math = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (/^```/.test(t)) fence = !fence;
    else if (fence) visit(line, pos, 'code');
    else if (math) { if (/\$\$\s*$/.test(t)) math = false; }
    else if (/^\x24\x24(.+)\x24\x24$/.test(t)) { /* 单行的块公式（\x24 就是 $） */ }
    else if (/^\$\$/.test(t)) math = true;
    else visit(line, pos, 'text');
    pos += line.length + 1;
  }
}

/** 表格：连续的 | … | 行（和 renderMarkdown 一样认，一行也算），代码块、公式块里的不算 */
export function tableRanges(text) {
  const out = []; let open = null, prevEnd = -1;
  eachLine(text, (line, pos, kind) => {
    const row = kind === 'text' && /^\|.*\|\s*$/.test(line.trim());
    if (row && open && pos === prevEnd + 1) open.to = pos + line.length;
    else if (row) { open = { from: pos, to: pos + line.length }; out.push(open); }
    else open = null;
    prevEnd = pos + line.length;
  });
  return out;
}

/** 原文里每个任务的 [ ] / [x] 在哪（按顺序；和阅读模式里的勾选框一一对应），代码块里的不算 */
export function taskMarkerPositions(text) {
  const out = [];
  eachLine(text, (line, pos, kind) => {
    const m = kind === 'text' && /^(\s*[-*]\s+)\[[ xX]\]\s+\S/.exec(line);
    if (m) out.push(pos + m[1].length);
  });
  return out;
}

// ── 阅读视图里点的字 → 原文位置（第七十三轮：点哪儿光标落哪儿） ─────────────────
// 阅读视图那头记下点的那一段可见文字、前面同样的一段出现过几次、点在第几个字（anchorFromCaret）；
// 原文这头把每一行（表格是每一格）换成看得见的字，并记住每个字在原文的哪一列（visibleText），找到同一段的第几次出现，再按第几个字换回列。
// 公式、图片、嵌入在阅读视图里不是字，两头都算成一个占位字。

const OBJ = '￼';

/** 一段行内原文里看得见的字（照 mdInline 的显示）：cols[i] / ends[i] 是第 i 个字在原文里的起止 */
function scanInline(s, base) {
  const chars = [], cols = [], ends = [];
  const push = (ch, col, end) => { chars.push(ch); cols.push(col); ends.push(end == null ? col + 1 : end); };
  const pushAll = (str, col) => { for (let k = 0; k < str.length; k++) push(str[k], col + k); };
  const math = new Map([...inlineMathRanges(s), ...displayMathRanges(s)].map((r) => [r.from, r.to]));
  let j = 0, m;
  while (j < s.length) {
    const rest = s.slice(j);
    if ((m = /^`([^`\n]+)`/.exec(rest))) { pushAll(m[1], base + j + 1); j += m[0].length; continue; }
    if (math.has(j)) { push(OBJ, base + j, base + math.get(j)); j = math.get(j); continue; }
    if ((m = /^!\[\[[^\]\n]+\]\]/.exec(rest)) || (m = /^!\[[^\]\n]*\]\([^)\n]*\)/.exec(rest))) { push(OBJ, base + j, base + j + m[0].length); j += m[0].length; continue; }
    if ((m = /^\[\[([^\]\n]+)\]\]/.exec(rest))) {
      const parts = m[1].split('|'); const label = parts[1] || parts[0];
      pushAll(label, base + j + 2 + (parts[1] ? parts[0].length + 1 : 0)); j += m[0].length; continue;
    }
    if ((m = /^\[([^\]]+)\]\((?:https?:\/\/(?:[^()\s]|\([^()]*\))+|\/api\/knowledge\/attachments\/[1-9]\d*)\)/i.exec(rest))) {
      const inner = scanInline(m[1], base + j + 1);
      inner.text.split('').forEach((ch, k) => push(ch, inner.cols[k], inner.ends[k])); j += m[0].length; continue;
    }
    if ((m = /^<(https?:\/\/[^>\s]+)>/i.exec(rest))) { pushAll(m[1], base + j + 1); j += m[0].length; continue; }
    if ((m = /^<\/?u>/.exec(rest))) { j += m[0].length; continue; }
    if (rest.startsWith('**') && rest.indexOf('**', 3) > 0) {                                  // **加粗**：成对才藏
      const close = rest.indexOf('**', 3);
      const inner = scanInline(rest.slice(2, close), base + j + 2);
      inner.text.split('').forEach((ch, k) => push(ch, inner.cols[k], inner.ends[k])); j += close + 2; continue;
    }
    if (rest.startsWith('*') && (j === 0 || s[j - 1] !== '*') && /^\*[^*\n]+\*/.test(rest)) {   // *斜体*：成对才藏
      const close = rest.indexOf('*', 1);
      const inner = scanInline(rest.slice(1, close), base + j + 1);
      inner.text.split('').forEach((ch, k) => push(ch, inner.cols[k], inner.ends[k])); j += close + 1; continue;
    }
    if (rest.startsWith('**')) { pushAll('**', base + j); j += 2; continue; }
    push(s[j], base + j); j++;
  }
  return { text: chars.join(''), cols, ends };
}

/** 一行原文在阅读模式里看得见的那几段：通常一段；表格一格一段（分隔行没有）；行首的标题 / 引用 / 列表 / 任务符号不算 */
export function visibleText(line) {
  const t = line.trim(); let m;
  if (/^\|.*\|\s*$/.test(t)) {
    const first = line.indexOf('|'), last = line.lastIndexOf('|');
    const cells = []; let start = first + 1;
    for (let i = first + 1; i <= last; i++) if (line[i] === '|' && line[i - 1] !== '\\') { cells.push([start, i]); start = i + 1; }
    if (cells.every(([a, b]) => /^(:?-{2,}:?)?$/.test(line.slice(a, b).trim())) && cells.some(([a, b]) => /-{2,}/.test(line.slice(a, b)))) return [];
    // 格子里的 \| 阅读时是一个 |（和 renderMarkdown 一样）：那个 \ 看不见
    return cells.map(([a, b]) => {
      const u = scanInline(line.slice(a, b), a), keep = [];
      for (let k = 0; k < u.text.length; k++) if (!(u.text[k] === '\\' && u.text[k + 1] === '|' && u.cols[k + 1] === u.cols[k] + 1)) keep.push(k);
      return { text: keep.map((k) => u.text[k]).join(''), cols: keep.map((k) => u.cols[k]), ends: keep.map((k) => u.ends[k]) };
    });
  }
  let start = 0;
  if ((m = /^#{1,6}\s+(?=\S)/.exec(line))) start = m[0].length;
  else if ((m = /^\s*[-*]\s+\[[ xX]\]\s+(?=\S)/.exec(line))) start = m[0].length;
  else if ((m = /^\s*(?:[-*]|\d+[.)])\s+(?=\S)/.exec(line))) start = m[0].length;
  else if ((m = /^>\s?/.exec(line))) start = m[0].length;
  return [scanInline(line.slice(start), start)];
}

/** 阅读视图里的块（一段文字的归属）：段落、列表项、标题、表格的格、引用、代码块、勾选项 */
const attr = (el, name) => (el && el.nodeType === 1 && el.getAttribute ? el.getAttribute(name) : null);
const isTaskRow = (el) => /(^|\s)zq-task-row(\s|$)/.test(attr(el, 'class') || '');
const isBlock = (el) => !!el && el.nodeType === 1 && (/^(P|LI|H[1-6]|TD|TH|BLOCKQUOTE|PRE)$/.test(el.tagName) || isTaskRow(el));
const isOpaque = (el) => !!el && el.nodeType === 1 && (attr(el, 'data-tex') !== null || attr(el, 'data-embed-markdown') !== null || attr(el, 'data-image-markdown') !== null);
const breaksSegment = (el) => /^(UL|OL|P|DIV|TABLE|PRE|BLOCKQUOTE|LI|H[1-6]|HR)$/.test(el.tagName) || isTaskRow(el);

/** 一个块里的几段：<br> 和里面的子块把它分开；代码块按行分 */
function segmentsOf(block) {
  const pre = block.tagName === 'PRE'; const segs = [[]];
  (function walk(el) {
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        if (!pre) { segs[segs.length - 1].push({ node: child, start: 0, text: child.nodeValue }); continue; }
        let start = 0;
        child.nodeValue.split('\n').forEach((part, i) => { if (i) segs.push([]); segs[segs.length - 1].push({ node: child, start, text: part }); start += part.length + 1; });
      } else if (child.nodeType === 1) {
        if (isOpaque(child)) segs[segs.length - 1].push({ node: child, start: 0, text: OBJ, opaque: true });
        else if (child.tagName === 'BR' || breaksSegment(child)) segs.push([]);
        else if (child.tagName !== 'INPUT') walk(child);
      }
    }
  })(block);
  return segs.map((pieces) => ({ pieces, text: pieces.map((p) => p.text).join('') }));
}

/** 阅读视图里光标（node, offset）落在哪一段的第几个字，这一段前面出现过几次（node 和 offset 是 caretRangeFromPoint 给的） */
export function anchorFromCaret(root, node, offset) {
  if (!root || !node) return null;
  if (node.nodeType === 1 && !isOpaque(node) && node.childNodes.length) {
    if (offset < node.childNodes.length) { node = node.childNodes[offset]; offset = 0; }
    else { node = node.childNodes[node.childNodes.length - 1]; offset = node.nodeType === 3 ? node.nodeValue.length : 0; }
  }
  for (let n = node; n && n !== root; n = n.parentNode) if (isOpaque(n)) { node = n; offset = 0; }   // 点在公式 / 图片 / 嵌入上：算在它前面
  let block = null;
  for (let n = node.nodeType === 1 ? node : node.parentNode; n && n !== root; n = n.parentNode) if (isBlock(n)) { block = n; break; }
  if (!block) return null;
  const segs = segmentsOf(block); let hit = null, at = 0;
  for (const seg of segs) {
    let len = 0;
    for (const p of seg.pieces) {
      if (p.node === node && (p.opaque || (offset >= p.start && offset <= p.start + p.text.length))) { hit = seg; at = len + (p.opaque ? 0 : offset - p.start); break; }
      len += p.text.length;
    }
    if (hit) break;
  }
  if (!hit) return null;
  const text = hit.text.trim(); if (!text) return null;
  const lead = hit.text.length - hit.text.trimStart().length;
  const blocks = [];
  (function walk(el) { for (const c of el.childNodes) if (c.nodeType === 1 && !isOpaque(c)) { if (isBlock(c)) blocks.push(c); walk(c); } })(root);
  let ordinal = 0;
  outer: for (const b of blocks) {
    for (const seg of (b === block ? segs : segmentsOf(b))) { if (seg === hit) break outer; if (seg.text.trim() === text) ordinal++; }
  }
  return { text, ordinal, offset: Math.max(0, Math.min(at - lead, text.length)) };
}

function caretAtPoint(x, y) {
  let node = null, offset = 0;
  try {
    if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); if (r) { node = r.startContainer; offset = r.startOffset; } }
    else if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { node = p.offsetNode; offset = p.offset; } }
  } catch (e) { return null; }
  return node ? { node, offset } : null;
}

/** 屏幕坐标 → 阅读视图里的那一段（浏览器里用；node 里测的是 anchorFromCaret） */
export function readingAnchor(root, x, y) {
  if (typeof document === 'undefined' || !root) return null;
  const caret = caretAtPoint(x, y);
  return caret && root.contains(caret.node) ? anchorFromCaret(root, caret.node, caret.offset) : null;
}

/** 阅读视图里 (x, y) 点到的那个字的顶边（屏幕坐标）；没点在字上回 null。进编辑后让原文里同一个字停在这个高度（第八十轮） */
export function readingCharTop(root, x, y) {
  if (typeof document === 'undefined' || !root) return null;
  const caret = caretAtPoint(x, y);
  if (!caret || caret.node.nodeType !== 3 || !caret.node.nodeValue || !root.contains(caret.node)) return null;
  const at = Math.min(caret.offset, caret.node.nodeValue.length - 1);
  const range = document.createRange(); range.setStart(caret.node, at); range.setEnd(caret.node, at + 1);
  const rect = range.getClientRects()[0];
  return rect && rect.height ? rect.top : null;
}

/** 原文位置所在的那一行（空行、分隔行往下找）第一段看得见的字，和它前面同样的一段出现过几次 —— 回到阅读模式时找同一段用 */
export function sourceAnchorAt(markdown, pos) {
  const seen = new Map(); let found = null;
  eachLine(markdown, (line, linePos, kind) => {
    const units = kind === 'code' ? [{ text: line }] : visibleText(line);
    for (const unit of units) {
      const text = unit.text.trim(); if (!text) continue;
      const ordinal = seen.get(text) || 0; seen.set(text, ordinal + 1);
      if (!found && linePos + line.length >= pos) found = { text, ordinal };
    }
  });
  return found;
}

/** 阅读视图里第 ordinal 次出现、可见文字是 text 的那一段和它所在的块（没有那么多次就取最后一次） */
function readingSegmentFor(root, anchor) {
  if (!root || !anchor || !anchor.text) return null;
  let last = null, count = 0;
  const blocks = [];
  (function walk(el) { for (const c of el.childNodes) if (c.nodeType === 1 && !isOpaque(c)) { if (isBlock(c)) blocks.push(c); walk(c); } })(root);
  for (const block of blocks) {
    for (const seg of segmentsOf(block)) {
      if (seg.text.trim() !== anchor.text) continue;
      last = { block, seg };
      if (count++ === anchor.ordinal) return last;
    }
  }
  return last;
}
export function readingBlockFor(root, anchor) { const hit = readingSegmentFor(root, anchor); return hit ? hit.block : null; }

/** 那一段第一个字的顶边（屏幕坐标）；找不到回 null。保存 / 取消回到阅读时对位用（第八十轮）：
 *  对的是字不是块 —— 代码块的第三行、引用的第二行都对得准（原来对块的顶边） */
export function readingAnchorTop(root, anchor) {
  if (typeof document === 'undefined') return null;
  const hit = readingSegmentFor(root, anchor); if (!hit) return null;
  for (const piece of hit.seg.pieces) {
    if (piece.opaque) return piece.node.getBoundingClientRect().top;
    const i = piece.text.search(/\S/); if (i < 0) continue;
    const range = document.createRange(); range.setStart(piece.node, piece.start + i); range.setEnd(piece.node, piece.start + i + 1);
    const rect = range.getClientRects()[0];
    if (rect && rect.height) return rect.top;
  }
  return hit.block.getBoundingClientRect().top;
}

/** 阅读视图里的那一段 → 原文位置；对不上回 null（交给按坐标找） */
export function sourcePosition(markdown, anchor) {
  if (!anchor || !anchor.text) return null;
  const exact = [], partial = [];
  const add = (unit, pos) => {
    const lead = unit.text.length - unit.text.trimStart().length;
    if (unit.text.trim() === anchor.text) exact.push({ unit, pos, at: lead });
    else { const at = unit.text.indexOf(anchor.text); if (at >= 0) partial.push({ unit, pos, at }); }
  };
  eachLine(markdown, (line, pos, kind) => {
    if (kind === 'code') add({ text: line, cols: [...line].map((_, i) => i), ends: [...line].map((_, i) => i + 1) }, pos);
    else visibleText(line).forEach((unit) => add(unit, pos));
  });
  const list = exact.length ? exact : partial;
  if (!list.length) return null;
  const hit = list[Math.min(anchor.ordinal || 0, list.length - 1)];
  const i = hit.at + (anchor.offset || 0), { cols, ends } = hit.unit;
  if (i < cols.length) return hit.pos + cols[i];
  return hit.pos + (ends.length ? ends[ends.length - 1] : 0);
}

// ── 排版（第八十轮；第八十三轮改了空行） ─────────────────────────────────
// 第八十轮为了「点进编辑不跳」，照阅读模式（.zq-prose .zq-md）的上下外边距排编辑器：空行只占两块之间该空的那么高，
// 一串空行里只有第一行占、开头结尾的空行不占（行高 0）—— 结果连按回车，字换了行、光标却不动（用户：「不能连续换行」，第八十三轮真键盘复现）。
// 第八十三轮编辑器一直开着、不再和阅读视图来回换（像 Obsidian），用不着为对位压扁空行：每个空行都是一整行。
// 紧挨着上一块（中间没有空行）的行仍然带上阅读时该有的上内边距，标题、列表、代码框和正文之间照样分得开。

/** 阅读模式各块的上 / 下外边距（zhiqu-ui.css 的 .zq-prose .zq-md 那几条）。相邻两块之间空多高 = 两边取大（外边距折叠） */
export const BLOCK_MARGINS = { p: [0, 12], h1: [28, 14], h2: [30, 10], h3: [24, 8], h4: [20, 6], h5: [18, 6], h6: [16, 6],
  li: [0, 12], task: [6, 6], quote: [16, 16], pre: [16, 16], hr: [28, 28], table: [12, 12], math: [12, 12] };
/** 同一个列表里两项之间（.zq-prose .zq-md li{margin:5px 0}，折叠后 5px） */
export const LIST_ITEM_GAP = 5;
/** 编辑器里会用到的所有上内边距（样式只能事先写好） */
export const LAYOUT_SIZES = [5, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28, 30];
/** 块里面的尺寸照阅读模式（第八十轮）：阅读时代码框里一行是正文的行高（pre 是正文 16px × 1.6 的行（第八十四轮；原来 15px × 1.85），里面 13px 的 code 是行内的，撑不矮它）；
 *  代码框上下各是 12px 内边距 + 1px 边框；引用上下各 2px 内边距。判据从样式表读出来对照 */
/** 光标闪一次的周期（亮、灭各一半）：照 macOS 的插入点（Obsidian 用的是系统光标，也是这个节奏）。0 就不闪 */
export const CURSOR_BLINK_MS = 1060;
export const READING_BOX = { codeLineHeight: 'calc(var(--zq-fs-prose) * 1.6)', quotePad: 2 };

/** 挂上编辑器时光标先放在哪：藏起来的重复标题后面（第八十轮）。放在 0 的话它一挂上就算「碰到了」，露出来又藏回去 */
export function startCursor(text, title) {
  text = String(text || '');
  if (duplicateTitleLine(text, title) < 0) return 0;
  const nl = text.indexOf('\n');
  return nl < 0 ? text.length : nl + 1;
}
/** 正文第一行是一级标题、而且和页名一字不差：返回它的行号（0），否则 -1。和阅读模式的 markDuplicateTitle 同一个规矩 */
export function duplicateTitleLine(text, title) {
  const first = /^# +(.*?)\s*$/.exec(String(text || '').split('\n', 1)[0]);
  const name = String(title == null ? '' : title).trim();
  return first && name && first[1].trim() === name ? 0 : -1;
}

function lineKind(s) {
  const heading = /^ {0,3}(#{1,6})(?:\s|$)/.exec(s);
  if (heading) return 'h' + heading[1].length;
  if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(s)) return 'hr';
  if (/^\s*[-*]\s+\[[ xX]\]\s+\S/.test(s)) return 'task';   // 阅读模式把任务项画成列表外单独的一行（.zq-task-row），不是列表里的一项
  if (/^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(s)) return 'li';
  if (/^ {0,3}>/.test(s)) return 'quote';
  if (/^\s*\|/.test(s)) return 'table';
  return 'p';
}
// nested：下一行比上一行缩进得深（套在上一项里）。套在列表项里的任务行跟在父项的字后面，只隔它自己的上边距；
// 顶格的任务行前面是一整个列表（下外边距 12）—— 原来当成同一个列表的下一项只隔 5，点进编辑差 7px（第八十轮）
const gapBetween = (prev, next, nested = false) => {
  if (prev === 'li' && next === 'li') return LIST_ITEM_GAP;
  if (prev === 'li' && next === 'task' && nested) return BLOCK_MARGINS.task[0];
  return Math.max(BLOCK_MARGINS[prev][1], BLOCK_MARGINS[next][0]);
};
const indentOf = (s) => /^\s*/.exec(s)[0].replace(/\t/g, '    ').length;

/**
 * 每一行该怎么排：[{ blank, kind, pad }]。空行（blank）照常是一整行（第八十三轮）；
 * 一块紧挨着上一块（中间没有空行）时，它的第一行 pad 是该有的上内边距。代码块、块公式里的空行是内容，照常排。
 * titleLine 是藏起来的重复页名那一行（-1 表示没有）。
 */
export function layoutLines(text, titleLine = -1) {
  const lines = String(text || '').split('\n');
  const out = lines.map(() => ({ blank: false, kind: 'p', pad: 0 }));
  let fence = null, math = false, prev = null, prevLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    if (fence) { out[i].kind = 'pre'; if (new RegExp('^\\s*' + fence[0] + '{' + fence.length + ',}\\s*$').test(s)) fence = null; prevLine = i; continue; }
    if (math) { out[i].kind = 'math'; if (/^\s*\$\$\s*$/.test(s)) math = false; prevLine = i; continue; }
    if (i === titleLine) { prev = 'title'; prevLine = i; continue; }
    if (/^\s*$/.test(s)) { out[i].blank = true; continue; }
    const open = /^\s*(`{3,}|~{3,})/.exec(s);
    const kind = open ? 'pre' : /^\s*\$\$/.test(s) ? 'math' : lineKind(s);
    out[i].kind = kind;
    if (prevLine === i - 1 && prev && prev !== 'title') {
      // 紧挨着上一行：同一块的续行不加；新的一块（标题、分隔线、列表的下一项、换了种类）照阅读模式空出来
      const continues = kind === prev && !/^h\d$|^hr$|^li$|^task$/.test(kind) || kind === 'p' && /^(li|task|quote)$/.test(prev);
      if (!continues) out[i].pad = gapBetween(prev, kind, indentOf(s) > indentOf(lines[prevLine]));
    }
    if (open) fence = open[1];
    else if (kind === 'math' && s.trim() === '$$') math = true;
    prev = kind === 'p' && /^(li|task|quote)$/.test(prev) && prevLine === i - 1 ? prev : kind;
    prevLine = i;
  }
  return out;
}

// ── 实时预览 ───────────────────────────────────────────────────────────

const touchedSel = (state, from, to) => state.selection.ranges.some((r) => r.from <= to && r.to >= from);
// 块级的（表格、公式、藏起来的页名）在 StateField 里，看不到焦点：只看光标
const touched = touchedSel;

// ── 点进画出来的块（第八十三轮）──────────────────────────────────────────
// 表格、图片、公式没被光标碰到时画成阅读的样子，点进去换回原文 —— 高度跟着变，原来点下去下面整块挪走（表格 −16px），
// 光标还落在块的开头（表格第一行的第一个字），不在点的地方。用户：「点不准」。
// 现在：表格按点的那一格算出原文里的位置；换回原文以后把光标那一行挪回点下去时的高度，点的地方不动。

/** 表格原文里第 row 行（表头是 0）、第 col 格里那几个字的范围（相对这张表的开头，去掉两边的空格）；没有这一格是 null。
 *  空格子（| |）给一个空范围，落在左边竖线后面隔一个空格的地方 —— 往里写字就是「| 字 |」 */
export function tableCellRange(source, row, col) {
  const lines = String(source || '').split('\n');
  const separator = lines[1] || '';
  // 没有 | --- | 分隔线就不是 GFM 表格：不能把第一行数据当表头、把下面几行当成分隔线（第三百零一轮 F51）。
  if (lines.length < 2 || !separator.includes('|') || !/^\s*\|?\s*:?-+/.test(separator)) return null;
  const li = row <= 0 ? 0 : row + 1;   // 原文第 1 行是 | --- | 分隔线，不是一行表格
  if (li >= lines.length) return null;
  let start = 0;
  for (let i = 0; i < li; i++) start += lines[i].length + 1;
  const line = lines[li], pipes = [];
  for (let i = 0; i < line.length; i++) if (line[i] === '|' && line[i - 1] !== '\\') pipes.push(i);
  const lead = /^\s*\|/.test(line);   // 开头有 |：第 0 格在第一、二个 | 之间
  const left = lead ? pipes[col] : col === 0 ? -1 : pipes[col - 1];
  if (left === undefined) return null;
  const right = (lead ? pipes[col + 1] : pipes[col]) ?? line.length;
  let from = left + 1; while (from < right && line[from] === ' ') from++;
  let to = right; while (to > from && line[to - 1] === ' ') to--;
  if (from >= right) from = to = Math.min(left + 2, right);
  return { from: start + from, to: start + to };
}
/** 表格预览里点了第 row 行、第 col 格、格子里第 offset 个字：原文里那个字的位置（相对这张表的开头） */
export function tableCellOffset(source, row, col, offset = 0) {
  const r = tableCellRange(source, row, col);
  return r ? Math.min(r.from + Math.max(0, offset), r.to) : String(source || '').length;
}
/** 格子里打的字写回原文：一格只能一行（换行变空格），没转义的 | 转义（不然把一格切成两格） */
export function tableCellSource(typed) {
  return String(typed == null ? '' : typed).replace(/\s*[\r\n]+\s*/g, ' ').replace(/(^|[^\\])\|/g, '$1\\|').replace(/(^|[^\\])\|/g, '$1\\|');
}
/** 外面滚动的那一层（知识 Wiki 里是 #zq-doc：编辑器自己不滚，跟着内容长高） */
function scrollerOf(el) {
  for (let n = el && el.parentElement; n; n = n.parentElement) {
    const y = getComputedStyle(n).overflowY;
    if ((y === 'auto' || y === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}
/** 光标放到 pos，再把光标那一行挪回 clientTop（点下去时那一块的顶边）：块换成原文、高度变了，点的地方也不挪 */
function placeKeepingPointer(view, pos, clientTop) {
  view.dispatch({ selection: EditorSelection.cursor(pos) });
  view.focus();
  const scroller = scrollerOf(view.dom);
  if (!scroller || clientTop == null) return;
  view.requestMeasure({
    read: () => { const c = view.coordsAtPos(view.state.selection.main.head, 1); return c ? c.top - clientTop : 0; },
    write: (delta) => { if (Math.abs(delta) >= 1) scroller.scrollTop += delta; },
  });
}

/** 列表的圆点（第八十四轮）。点它：光标放到这一项的字前面（第八十五轮之后的 review：原来是不管点击的小块，点圆点光标落到别处去了） */
const BulletWidget = class extends WidgetType {
  constructor() { super(); this.text = '•'; }
  eq() { return true; }
  toDOM(view) {
    const el = document.createElement('span'); el.className = 'cm-zq-bullet'; el.textContent = this.text;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      let at; try { at = view.posAtDOM(el); } catch (err) { return; }
      const line = view.state.doc.lineAt(at);
      view.focus();
      view.dispatch({ selection: EditorSelection.cursor(Math.min(line.to, at + 2)) });   // 「- 」后面
    });
    return el;
  }
  ignoreEvent() { return false; }
};

const TextWidget = class extends WidgetType {
  constructor(text, className, onClick) { super(); this.text = text; this.className = className; this.onClick = onClick; }
  eq(other) { return other.text === this.text && other.className === this.className; }
  toDOM() {
    const el = document.createElement('span'); el.className = this.className; el.textContent = this.text;
    if (this.onClick) el.addEventListener('mousedown', (e) => { e.preventDefault(); this.onClick(); });
    return el;
  }
  ignoreEvent() { return !this.onClick; }
};

// KaTeX 好了没（第一百零二轮）：编辑器拿到 options.math（ready / load，壳里同一个加载入口）就问它；没给（node 里的判据）照旧看 window.katex。
// 「好了」也要 CSS 到了 —— 只有 JS 时画出来的公式没有样式
const mathReady = (options) => !!(options && options.math && options.math.ready ? options.math.ready() : (typeof window !== 'undefined' && window.katex));
// KaTeX 加载好了：行内、块公式的装饰重算一遍（MathWidget 记着画时好没好，好坏不同就不沿用画成原文的那份 DOM）
export const mathRefresh = StateEffect.define();
const refreshed = (tr) => tr.effects.some((e) => e.is(mathRefresh));

const MathWidget = class extends WidgetType {
  // skip：点公式时光标放到原文里公式开头之后几个字（$ 是 1、一行里的 $$ 是 2、块公式的 $$ 加换行是 3）
  constructor(tex, display, ready, skip) { super(); this.tex = tex; this.display = display; this.ready = !!ready; this.skip = skip; }
  eq(other) { return other.tex === this.tex && other.display === this.display && other.ready === this.ready && other.skip === this.skip; }
  toDOM(view) {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'cm-zq-math-block' : 'cm-zq-math';
    const katex = this.ready && typeof window !== 'undefined' && window.katex;
    let drawn = false;
    if (katex) { try { katex.render(this.tex, el, { displayMode: this.display, throwOnError: false }); drawn = true; } catch (e) { /* 照原文显示 */ } }
    if (!drawn) el.textContent = this.display ? `$$\n${this.tex}\n$$` : `$${this.tex}$`;
    // 点得进去（第八十三轮：原来点画出来的公式什么都不发生）：光标放到原文里公式开头，那一行留在点下去的高度
    if (view) el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      let at; try { at = view.posAtDOM(el); } catch (err) { return; }
      placeKeepingPointer(view, at + this.skip, el.getBoundingClientRect().top);
    });
    return el;
  }
  ignoreEvent() { return false; }
};

const CheckboxWidget = class extends WidgetType {
  constructor(checked, pos) { super(); this.checked = checked; this.pos = pos; }
  eq(other) { return other.checked === this.checked && other.pos === this.pos; }
  toDOM(view) {
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = this.checked; box.className = 'cm-zq-task';
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (view.state.readOnly) return;
      // 只改方括号里那一个字符：[ ] ↔ [x]
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return box;
  }
  ignoreEvent() { return false; }
};

// ── 表格在格子里直接改（第八十五轮，照 Obsidian）──────────────────────────
// 原来点表格就整张换回原文（一堆竖线横线）。现在格子本身能编辑：点进一格，那一格换成它的原文（**加粗** 这些符号露出来）；
// 打字同步改原文里那一格（| 自动转义、换行变空格）；Tab / Shift+Tab 下一格 / 上一格，回车到下一行同一格（最后一行再回车：光标出到表格下面），
// Esc 出到表格下面；⌘Z 撤的是整篇的历史。点表格边上（不在格子里）照旧换回原文改。
// 格子里的键盘、输入、选区编辑器都不管（ignoreEvent）—— 不然回车被列表续行吃掉、选区一进来整张表就换回原文。
const cellsOf = (el) => Array.prototype.slice.call(el.querySelectorAll('th,td'));
const caretTo = (cell, at) => {
  const sel = cell.ownerDocument.getSelection(), range = cell.ownerDocument.createRange(), text = cell.firstChild;
  if (text && text.nodeType === 3) range.setStart(text, Math.min(at == null ? text.length : at, text.length)); else range.selectNodeContents(cell);
  range.collapse(true); sel.removeAllRanges(); sel.addRange(range);
};
const TableWidget = class extends WidgetType {
  constructor(source, options) { super(); this.source = source; this.options = options; }
  eq(other) { return other.source === this.source; }
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'cm-zq-table';   // .zq-md 是 renderMarkdown 自己包的那一层（别处不借用它的类，markdown-check.js 盯着）
    this.paint(el, view);
    wireTable(el, view, this.options);
    return el;
  }
  paint(el, view) {
    el._zqSource = this.source;
    el.innerHTML = this.options.renderBlock ? this.options.renderBlock(this.source) : '';
    if (!el.innerHTML) el.textContent = this.source;
    if (this.options.hydrate) this.options.hydrate(el);
    const rows = el.querySelectorAll('tr');
    Array.prototype.forEach.call(rows, (tr, r) => Array.prototype.forEach.call(tr.children, (cell, c) => {
      cell.dataset.row = r; cell.dataset.col = c;
      if (view.state.readOnly) cell.contentEditable = 'false';
      else { try { cell.contentEditable = 'plaintext-only'; } catch (e) { cell.contentEditable = 'true'; } }
    }));
  }
  updateDOM(dom, view) {
    // 自己打字改的那一下：DOM 不动（不然每打一个字整张表重画、焦点丢了）；别的（撤销、别处改了这张表）：重画，正在改的那一格接着改
    if (dom._zqSelfEdit) { dom._zqSelfEdit = false; dom._zqSource = this.source; return true; }
    const active = dom.ownerDocument.activeElement, cell = active && dom.contains(active) && active.dataset ? active : null;
    const at = cell ? { row: cell.dataset.row, col: cell.dataset.col } : null;
    this.paint(dom, view);
    if (at) { const again = dom.querySelector('[data-row="' + at.row + '"][data-col="' + at.col + '"]'); if (again) { again.focus(); } }
    return true;
  }
  ignoreEvent(event) { const t = event.target; return !!(t && t.closest && t.closest('td,th')); }
};
function wireTable(el, view, options) {
  const tableStart = () => { try { return view.posAtDOM(el); } catch (e) { return -1; } };
  const exitBelow = () => {
    const at = tableStart();
    if (at < 0) return;
    const end = Math.min(view.state.doc.length, at + el._zqSource.length);
    const line = view.state.doc.lineAt(end), next = line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1).from : line.to;
    view.focus(); view.dispatch({ selection: EditorSelection.cursor(next), scrollIntoView: true });
  };
  const rawOf = (cell) => { const r = tableCellRange(el._zqSource, +cell.dataset.row, +cell.dataset.col); return r ? el._zqSource.slice(r.from, r.to) : ''; };
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || view.state.readOnly) return;
    if (e.target && e.target.closest && e.target.closest('td,th')) return;   // 格子里：浏览器自己把光标放进那一格
    e.preventDefault();   // 表格边上：照旧换回原文改，点的那一行不挪
    const at = tableStart(); if (at >= 0) placeKeepingPointer(view, at, el.getBoundingClientRect().top);
  });
  el.addEventListener('focusin', (e) => {
    const cell = e.target;
    if (!cell || !cell.dataset || cell.dataset.row == null || cell._zqEditing) return;
    // 点进来：这一格换成原文（符号露出来），光标照点的地方放（这一格没有符号时一个字不差）
    let at = null;
    const sel = cell.ownerDocument.getSelection();
    if (sel && sel.rangeCount && cell.contains(sel.anchorNode)) { const r = cell.ownerDocument.createRange(); r.setStart(cell, 0); r.setEnd(sel.anchorNode, sel.anchorOffset); at = r.toString().length; }
    cell._zqEditing = true;
    const raw = rawOf(cell);
    if (cell.textContent !== raw) { cell.textContent = raw; caretTo(cell, at); }
  });
  el.addEventListener('focusout', (e) => {
    const cell = e.target;
    if (!cell || !cell._zqEditing) return;
    cell._zqEditing = false;
    // 离开这一格：照阅读的样子画回去（单独画这一格）
    const html = options.renderBlock ? options.renderBlock('| ' + rawOf(cell) + ' |\n| --- |') : '';
    const holder = document.createElement('div'); holder.innerHTML = html;
    const drawn = holder.querySelector('th,td');
    if (drawn) cell.innerHTML = drawn.innerHTML; else cell.textContent = rawOf(cell);
    // 公式照整张表一样交给 KaTeX 画（第一百零二轮：原来漏了这一步，点进一格再出来，那一格的公式就停在灰色的等宽源码）
    if (options.hydrate) options.hydrate(cell);
  });
  el.addEventListener('input', (e) => {
    const cell = e.target;
    if (!cell || !cell.dataset || cell.dataset.row == null || view.state.readOnly) return;
    const at = tableStart(), r = tableCellRange(el._zqSource, +cell.dataset.row, +cell.dataset.col);
    if (at < 0 || !r) return;
    const text = tableCellSource(cell.textContent);
    el._zqSource = el._zqSource.slice(0, r.from) + text + el._zqSource.slice(r.to);
    el._zqSelfEdit = true;
    view.dispatch({ changes: { from: at + r.from, to: at + r.to, insert: text }, userEvent: 'input.type' });
  });
  el.addEventListener('keydown', (e) => {
    const cell = e.target;
    if (!cell || !cell.dataset || cell.dataset.row == null || e.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey, cells = cellsOf(el), i = cells.indexOf(cell);
    if (mod && !e.altKey && (e.key === 'z' || e.key === 'Z' || e.key === 'y')) {   // 撤销 / 重做走整篇的历史
      e.preventDefault(); (e.key === 'y' || e.shiftKey ? redo : undo)(view); return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const next = cells[i + (e.shiftKey ? -1 : 1)];
      if (next) { next.focus(); caretTo(next, null); } else if (!e.shiftKey) exitBelow();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const below = el.querySelector('[data-row="' + (+cell.dataset.row + 1) + '"][data-col="' + cell.dataset.col + '"]');
      if (below) { below.focus(); caretTo(below, null); } else exitBelow();
    } else if (e.key === 'Escape') { e.preventDefault(); exitBelow(); }
  });
}

/** 图片 / 表格：光标不在时用阅读模式同一个渲染画出来（私有图片照旧带登录去取）；按下去把光标放进原文 */
const RenderedWidget = class extends WidgetType {
  // 图片（表格第八十五轮起是 TableWidget，格子里直接改）
  constructor(source, kind, options) { super(); this.source = source; this.kind = kind; this.options = options; }
  eq(other) { return other.source === this.source && other.kind === this.kind; }   // 不比位置：前面打字不该让图片重新下载
  toDOM(view) {
    const el = document.createElement('span');
    el.className = 'cm-zq-image';
    const html = this.options.renderBlock ? this.options.renderBlock(this.source) : '';
    const holder = document.createElement('div'); holder.innerHTML = html;
    const image = holder.querySelector('.zq-md-image');
    if (image) el.appendChild(image); else el.textContent = this.source;
    if (this.options.hydrate) this.options.hydrate(el);
    el.addEventListener('load', () => view.requestMeasure(), true);   // 图片到了，高度变了
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      // 光标放到原文后面；换回原文以后那一行留在点下去的高度（第八十三轮）
      placeKeepingPointer(view, view.posAtDOM(el) + this.source.length, el.getBoundingClientRect().top);
    });
    return el;
  }
  ignoreEvent() { return false; }
};

const hide = Decoration.replace({});
const line = (cls) => Decoration.line({ class: cls });
const mark = (cls) => Decoration.mark({ class: cls });
/** 渲染出来的链接带着地址：单击按阅读模式同一个规矩打开（第八十轮：原来编辑器里点链接只放光标，一点正文就进编辑，于是链接全都点不动） */
const linkMark = (href) => Decoration.mark({ class: 'cm-zq-link', attributes: { 'data-href': href } });
/** 每份文档、每个页名只排一次（光标动一下不重算全文） */
const layoutCache = new WeakMap();
function layoutFor(state, options) {
  const title = options.title ? options.title() : '';
  const hit = layoutCache.get(state.doc);
  if (hit && hit.title === title) return hit;
  const text = docText(state.doc), titleLine = duplicateTitleLine(text, title);
  const value = { title, titleLine, lines: layoutLines(text, titleLine) };
  layoutCache.set(state.doc, value);
  return value;
}
// 代码着色：和阅读模式同一套类（.zq-tok-*，颜色在样式表；第八十一轮之前是一段一个 style="color:…"）
const tokenMarks = new Map();
const tokenMark = (cls) => { if (!tokenMarks.has(cls)) tokenMarks.set(cls, Decoration.mark({ class: cls })); return tokenMarks.get(cls); };

/** 光标不在的地方怎么显示（链接、标题、强调…）和每一行的高度。只用 view.state 和 view.visibleRanges —— node 里的判据拿一个假视图跑同一份 */
export function inlineDecorations(view, options) {
  // 光标碰到才露出原文符号（# ** []() 这些）—— 编辑器没焦点时一律不露（第八十三轮，照 Obsidian）：
  // 原来一打开页面光标在开头，第一行标题就露着 ##，人还没点进正文
  const touched = (st, from, to) => view.hasFocus !== false && touchedSel(st, from, to);
  const { state } = view; const out = [];
  const codeRanges = [];
  const ready = mathReady(options);
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({ from, to, enter(node) {
      const name = node.name;
      const heading = /^ATXHeading(\d)$/.exec(name);
      if (heading) {
        out.push(line(`cm-zq-h cm-zq-h${heading[1]}`).range(state.doc.lineAt(node.from).from));
        if (!touched(state, node.from, node.to)) {
          const markNode = node.node.getChild('HeaderMark');
          if (markNode) out.push(hide.range(markNode.from, Math.min(node.to, markNode.to + 1)));
        }
        return;
      }
      if (name === 'FencedCode' || name === 'CodeBlock') {
        // 光标不在时，围栏那两行（```js、```）的字藏起来；行高照旧是整行（第八十三轮：原来压成阅读时代码框的内边距那么高，光标一进去变高，下面整块挪）
        const folded = name === 'FencedCode' && !touched(state, node.from, node.to);
        const firstLine = state.doc.lineAt(node.from), lastLine = state.doc.lineAt(node.to);
        for (let pos = node.from; pos <= node.to;) {
          const l = state.doc.lineAt(pos);
          const fenceLine = folded && (l.number === firstLine.number || l.number === lastLine.number && lastLine.number !== firstLine.number);
          out.push(line(fenceLine ? 'cm-zq-codeblock cm-zq-fence' : 'cm-zq-codeblock').range(l.from));
          if (fenceLine && l.to > l.from) out.push(hide.range(l.from, l.to));
          pos = l.to + 1;
        }
        codeRanges.push([node.from, node.to]);
        // 代码着色：和阅读模式同一套（壳里的 tokenizeCode）
        const info = node.node.getChild('CodeInfo'), code = node.node.getChild('CodeText');
        if (code && options.codeTokens) {
          let at = code.from;
          for (const token of options.codeTokens(state.sliceDoc(code.from, code.to), info ? state.sliceDoc(info.from, info.to) : '')) {
            if (token.cls && token.text) out.push(tokenMark(token.cls).range(at, at + token.text.length));
            at += token.text.length;
          }
        }
        return false;
      }
      if (name === 'Image' && !touched(state, node.from, node.to)) {
        out.push(Decoration.replace({ widget: new RenderedWidget(state.sliceDoc(node.from, node.to), 'image', options) }).range(node.from, node.to));
        return false;
      }
      if (name === 'InlineCode') codeRanges.push([node.from, node.to]);
      const styled = { Emphasis: 'cm-zq-em', StrongEmphasis: 'cm-zq-strong', Strikethrough: 'cm-zq-del', InlineCode: 'cm-zq-code' }[name];
      if (styled) {
        out.push(mark(styled).range(node.from, node.to));
        if (!touched(state, node.from, node.to)) {
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (/^(EmphasisMark|CodeMark|StrikethroughMark)$/.test(child.name)) out.push(hide.range(child.from, child.to));
          }
        }
        return;
      }
      if (name === 'Link' && !touched(state, node.from, node.to)) {
        const marks = []; for (let child = node.node.firstChild; child; child = child.nextSibling) if (child.name === 'LinkMark') marks.push(child);
        const url = node.node.getChild('URL');
        if (marks.length >= 2) {
          out.push(hide.range(marks[0].from, marks[0].to));
          out.push((url ? linkMark(state.sliceDoc(url.from, url.to)) : mark('cm-zq-link')).range(marks[0].to, marks[1].from));
          out.push(hide.range(marks[1].from, node.to));
        }
        return false;
      }
      // 裸网址（和 <网址>）：光标不在上面时画成链接、单击打开（原来是灰色的普通字）；链接 / 图片里面的那个网址不算
      if (name === 'URL' && !touched(state, node.from, node.to) && !(node.node.parent && /^(Link|Image)$/.test(node.node.parent.name))) {
        const href = state.sliceDoc(node.from, node.to);
        if (/^https?:\/\//i.test(href)) out.push(linkMark(href).range(node.from, node.to));
        return;
      }
      if (name === 'TaskMarker' && !touched(state, node.from, node.to)) {
        out.push(Decoration.replace({ widget: new CheckboxWidget(/x/i.test(state.sliceDoc(node.from, node.to)), node.from) }).range(node.from, node.to));
      }
      if (name === 'QuoteMark') out.push(mark('cm-zq-quote-mark').range(node.from, node.to));
      if (name === 'ListMark') {
        // 第八十四轮照 Obsidian：光标不在这一行时，无序列表的 - * + 画成圆点；任务项只留勾选框（前面的「- 」藏起来）；有序的 1. 照原样
        const l = state.doc.lineAt(node.from), task = node.node.parent && node.node.parent.getChild('Task');
        if (/^[-*+]$/.test(state.sliceDoc(node.from, node.to)) && !touched(state, l.from, l.to)) {
          if (task) out.push(hide.range(node.from, Math.min(task.from, l.to)));
          else out.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
        } else out.push(mark('cm-zq-list-mark').range(node.from, node.to));
      }
    } });
    // [[双链]] 和行内公式不在 Markdown 语法树里：按行扫，代码里的不算
    const inCode = (a, b) => codeRanges.some(([x, y]) => a < y && b > x);
    const text = state.sliceDoc(from, to);
    for (const link of wikiLinkRanges(text, from)) {
      if (inCode(link.from, link.to)) continue;
      if (touched(state, link.from, link.to)) { out.push(mark('cm-zq-wikilink-src').range(link.from, link.to)); continue; }
      if (link.embed && /^\/api\/knowledge\/images\/[1-9]\d*$/.test(link.target)) {   // 贴进来的图片：显示成图
        out.push(Decoration.replace({ widget: new RenderedWidget(state.sliceDoc(link.from, link.to), 'image', options) }).range(link.from, link.to));
        continue;
      }
      out.push(Decoration.replace({ widget: new TextWidget(link.label || link.target, link.embed ? 'cm-zq-wikilink cm-zq-embed' : 'cm-zq-wikilink',
        () => options.onNavigate && options.onNavigate(link.target)) }).range(link.from, link.to));
    }
    for (const math of inlineMathRanges(text, from)) {
      if (inCode(math.from, math.to) || touched(state, math.from, math.to)) continue;
      out.push(Decoration.replace({ widget: new MathWidget(math.tex, false, ready, 1) }).range(math.from, math.to));
    }
    for (const math of displayMathRanges(text, from)) {
      if (inCode(math.from, math.to) || touched(state, math.from, math.to)) continue;
      out.push(Decoration.replace({ widget: new MathWidget(math.tex, math.alone, ready, 2) }).range(math.from, math.to));
    }
    for (const u of underlineRanges(text, from)) {
      if (inCode(u.from, u.to)) continue;
      if (u.closeFrom > u.openTo) out.push(mark('cm-zq-u').range(u.openTo, u.closeFrom));
      if (!touched(state, u.from, u.to)) { out.push(hide.range(u.from, u.openTo)); out.push(hide.range(u.closeFrom, u.to)); }
    }
  }
  // 紧挨着上一块的行带上阅读时该有的上内边距（第八十轮）；空行是一整行，不再压（第八十三轮）
  const layout = layoutFor(state, options);
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const l = state.doc.lineAt(pos), info = layout.lines[l.number - 1];
      if (info) {
        if (info.pad) out.push(line('cm-zq-pad-' + info.pad).range(l.from));
        if (info.kind === 'quote') {   // 一段引用的第一行、最后一行带上阅读时的上 / 下内边距
          const quote = (k) => layout.lines[k] && !layout.lines[k].blank && layout.lines[k].kind === 'quote';
          if (!quote(l.number - 2) && !info.pad) out.push(line('cm-zq-quote-top').range(l.from));
          if (!quote(l.number)) out.push(line('cm-zq-quote-bottom').range(l.from));
        }
      }
      pos = l.to + 1;
    }
  }
  return Decoration.set(out, true);
}

// 块公式、表格两个 StateField 都要全文：同一份文档只取一次（第二遍 review：原来每打一个字两边各复制一遍全文）
const docTexts = new WeakMap();
function docText(doc) {
  let text = docTexts.get(doc);
  if (text === undefined) { text = doc.toString(); docTexts.set(doc, text); }
  return text;
}

// 块公式横跨多行：多行的替换只能放在 StateField 里（ViewPlugin 不许出跨行的块装饰）
const blockMath = (options) => StateField.define({
  create(state) { const ranges = blockMathRanges(docText(state.doc)); return { ranges, deco: blockMathDecorations(state, ranges, options) }; },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection && !refreshed(tr)) return value;
    const ranges = tr.docChanged ? blockMathRanges(docText(tr.state.doc)) : value.ranges;
    return { ranges, deco: blockMathDecorations(tr.state, ranges, options) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});
function blockMathDecorations(state, ranges, options) {
  const out = [], ready = mathReady(options);
  for (const block of ranges) {
    if (touched(state, block.from, block.to)) continue;
    out.push(Decoration.replace({ widget: new MathWidget(block.tex, true, ready, 3), block: true }).range(block.from, block.to));
  }
  return Decoration.set(out, true);
}

// 表格横跨多行，和块公式一样放在 StateField 里：光标不在时画成表格，在里面时原文用等宽字（列对得齐）
// 只动光标时不重扫全文（第七十四轮 review：原来每按一下方向键都把整篇复制一遍、从头扫），只重算哪张表被光标碰到
const tablePreview = (options) => StateField.define({
  create(state) { const ranges = tableRanges(docText(state.doc)); return { ranges, deco: tableDecorations(state, ranges, options) }; },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value;
    const ranges = tr.docChanged ? tableRanges(docText(tr.state.doc)) : value.ranges;
    return { ranges, deco: tableDecorations(tr.state, ranges, options) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});
function tableDecorations(state, ranges, options) {
  const out = [];
  for (const table of ranges) {
    if (!touched(state, table.from, table.to)) {
      out.push(Decoration.replace({ widget: new TableWidget(state.sliceDoc(table.from, table.to), options), block: true }).range(table.from, table.to));
      continue;
    }
    for (let pos = table.from; pos <= table.to;) { const l = state.doc.lineAt(pos); out.push(line('cm-zq-table-src').range(l.from)); pos = l.to + 1; }
  }
  return Decoration.set(out, true);
}

// 和页名重复的第一行标题：阅读时藏着（.zq-dup-title），编辑器里也藏 —— 原来一点进编辑它就露出来，把下面整个往下推（第八十轮）。
// 只是不显示，原文里还在、保存原样写回；光标走到它上面（⌘↑）时露出来。整行的替换只能放在 StateField 里
const titleHidden = (options) => StateField.define({
  create(state) { return titleDecorations(state, options); },
  update(value, tr) { return tr.docChanged || tr.selection ? titleDecorations(tr.state, options) : value; },
  provide: (field) => EditorView.decorations.from(field),
});
function titleDecorations(state, options) {
  const layout = layoutFor(state, options);
  if (layout.titleLine < 0) return Decoration.none;
  const l = state.doc.line(layout.titleLine + 1);
  if (touched(state, l.from, l.to)) return Decoration.none;
  return Decoration.set([Decoration.replace({ block: true }).range(l.from, l.to)]);
}

/** 跨行的两种预览（块公式、表格）：StateField 不要 DOM，node 里的判据直接拿 EditorState 跑同一份 */
export function blockPreviews(options) { return [blockMath(options), tablePreview(options), titleHidden(options)]; }

const livePreview = (options) => ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = inlineDecorations(view, options); }
  update(update) {
    if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || update.transactions.some(refreshed)) {
      this.decorations = inlineDecorations(update.view, options);
    }
  }
}, { decorations: (plugin) => plugin.decorations });

// 文档里有公式、KaTeX 还没好：去加载（壳里同一个入口），好了发一个刷新。一个编辑器只问一次
const mathLoader = (options) => ViewPlugin.fromClass(class {
  constructor(view) { this.view = view; this.asked = false; this.gone = false; this.loadFor(view.state); }
  update(update) { if (update.docChanged) this.loadFor(update.state); }
  loadFor(state) {
    if (this.asked || !options.math || !options.math.load || mathReady(options) || docText(state.doc).indexOf('$') < 0) return;
    this.asked = true;
    options.math.load().then((ok) => { if (ok && !this.gone) this.view.dispatch({ effects: mathRefresh.of(null) }); }, () => {});
  }
  destroy() { this.gone = true; }
});

const highlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: 'var(--zq-fw-semibold)' },   // 第八十四轮照 Obsidian 加粗（和阅读视图的 .zq-prose .zq-md h1–h6 一样）
  { tag: tags.url, color: 'var(--zq-text3)' },
  { tag: tags.processingInstruction, color: 'var(--zq-text3)' },
]);

const theme = EditorView.theme({
  // 高度跟内容走、自己不出滚动条：Wiki 正文（#zq-doc）还是唯一的滚动容器，CodeMirror 照样只画看得见的那几屏
  // 字号行距和阅读视图一套（第八十四轮照 Obsidian：16px、行高 1.6；原来 15px、1.85）
  '&': { height: 'auto', fontSize: 'var(--zq-fs-prose)', color: 'var(--zq-text)', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { overflow: 'visible', fontFamily: 'inherit', lineHeight: '1.6' },
  '.cm-content': { padding: '0', caretColor: 'var(--zq-text)' },
  // 光标（第八十三轮）：drawSelection 自己画光标、把系统的藏起来，它默认是 1.2px 的黑线 —— 深色模式下黑的画在深色底上，根本看不见。
  // 用户：「点的时候有时候没反应」「光标停留的时候可以自动闪烁，就像 obsidian 那样」—— 光标其实到了，只是看不见。
  // 颜色跟正文走；一闪一闪的节奏照 macOS（cursorBlinkRate）；选中的底色和全站的 ::selection 同一个
  '.cm-cursor, .cm-dropCursor': { borderLeft: '1.5px solid var(--zq-text)', marginLeft: '-0.75px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { background: 'var(--zq-tint-strong)' },
  '.cm-line': { padding: '0' },
  // 标题上下空多少由前后的空行 / 上内边距给（照阅读模式），标题行自己不再带（第八十轮）
  '.cm-zq-h1': { fontSize: 'var(--zq-fs-prose-h1)', lineHeight: '1.3' },
  '.cm-zq-h2': { fontSize: 'var(--zq-fs-prose-h2)', lineHeight: '1.35' },
  '.cm-zq-h3': { fontSize: 'var(--zq-fs-prose-h3)', lineHeight: '1.4' },
  '.cm-zq-h4': { fontSize: 'var(--zq-fs-prose-h4)' },
  '.cm-zq-h6': { color: 'var(--zq-text2)' },
  '.cm-zq-strong': { fontWeight: 'var(--zq-fw-semibold)' },
  '.cm-zq-em': { fontStyle: 'italic' },
  '.cm-zq-del': { textDecoration: 'line-through', color: 'var(--zq-text3)' },
  '.cm-zq-code': { fontFamily: 'var(--zq-fontM)', fontSize: '0.92em', background: 'var(--zq-card-soft)', borderRadius: '4px' },
  '.cm-zq-codeblock': { fontFamily: 'var(--zq-fontM)', fontSize: '13px', lineHeight: READING_BOX.codeLineHeight, background: 'var(--zq-card-soft)', paddingLeft: '14px' },
  // 首尾的 ``` 行（光标不在时字藏起来）正好是阅读时代码框的上 / 下内边距 + 边框；定高，藏字留下的占位撑不高它
  // ``` 那两行一直是整行高（第八十三轮）：原来没碰到时压成 13px、光标一进代码框就露出来变成整行，下面整块挪 29px。现在碰到时只是露出字
  '.cm-zq-fence': { color: 'var(--zq-text3)' },
  '.cm-zq-quote-top': { paddingTop: READING_BOX.quotePad + 'px' },
  '.cm-zq-quote-bottom': { paddingBottom: READING_BOX.quotePad + 'px' },
  '.cm-zq-link, .cm-zq-wikilink': { color: 'var(--zq-primary)', textDecoration: 'underline', textUnderlineOffset: '3px', cursor: 'pointer' },
  '.cm-zq-embed': { display: 'inline-block', padding: '0 8px', borderLeft: '2px solid var(--zq-border)' },
  '.cm-zq-wikilink-src, .cm-zq-quote-mark, .cm-zq-list-mark': { color: 'var(--zq-text3)' },
  '.cm-zq-bullet': { color: 'var(--zq-text3)', display: 'inline-block', minWidth: '0.6em' },
  '.cm-zq-task': { margin: '0 6px 0 0', verticalAlign: 'middle' },
  '.cm-zq-math-block': { textAlign: 'center', padding: '6px 0' },
  '.cm-zq-u': { textDecoration: 'underline', textUnderlineOffset: '3px' },
  '.cm-zq-table-src': { fontFamily: 'var(--zq-fontM)', fontSize: '13px' },
  '.cm-zq-table': { cursor: 'text' },
  // 格子能直接改（第八十五轮）：点进去的那一格有一圈淡框，看得出在改哪一格
  '.cm-zq-table td, .cm-zq-table th': { outline: 'none' },
  '.cm-zq-table td:focus, .cm-zq-table th:focus': { boxShadow: 'inset 0 0 0 1.5px var(--zq-tint-strong)' },
  // 表格预览里画的是阅读模式那一份（.zq-md-table 带着上下 12px）：块之间空多少由前后的空行给，里面这层不再带（第八十轮：原来下面多漏出 12px）
  '.cm-zq-table .zq-md-table': { margin: '0' },
  ...Object.fromEntries(LAYOUT_SIZES.map((n) => ['.cm-zq-pad-' + n, { paddingTop: n + 'px' }])),
  '.cm-zq-image': { display: 'inline-block', maxWidth: '100%', cursor: 'text', verticalAlign: 'top' },
});

/** 选区两边加 / 去标记（工具栏和快捷键共用） */
function wrapSelection(view, open, close) {
  if (view.state.readOnly) return false;
  const { from, to } = view.state.selection.main;
  const result = toggleWrap(view.state.doc.toString(), from, to, open, close);
  view.dispatch({ changes: result.changes, selection: EditorSelection.single(result.anchor, result.head) });
  return true;
}

/** 把编辑器挂到 host 里。options：markdown、titles()（[[ 补全用的页名）、onNavigate(title)、onChange()、readOnly；
 *  第八十轮：title()（这一页的页名，和它重复的第一行标题藏起来）、onOpenUrl(href)（单击渲染出来的链接）、bottomInset()（底上盖着多高）；
 *  第七十三轮：onImage(file, from, to)（粘贴 / 拖进的图片）、renderBlock(markdown)（画图片和表格，就是 renderMarkdown）、hydrate(el)（私有图片带登录去取）、codeTokens(code, lang) */
export function mountWikiEditor(host, options) {
  const readOnly = new Compartment();
  // 上传图片期间记住插到哪儿：之后的编辑会把位置往后推（track / insertAt）
  const markers = new Set();
  const files = (list) => Array.prototype.slice.call(list || []);
  const completeTitles = (context) => {
    const before = context.matchBefore(/\[\[[^\]\n|]*/);
    if (!before) return null;
    return { from: before.from + 2, options: (options.titles ? options.titles() : []).map((title) => ({ label: title,
      apply: (v, _c, from, to) => v.dispatch(wikiLinkInsert(v.state, title, from, to)) })), validFor: /^[^\]\n|]*$/ };
  };
  const startText = options.markdown || '';
  const startAt = startCursor(startText, options.title ? options.title() : '');
  // 编辑器只画看得见的几行，上面没画的行高是估的（空行按整行估，实际只占块间距）：按估的高度对位会偏一截（第八十轮，长页中间点进编辑偏了 32px）。
  // 量一次、挪一次外面那层滚动，直到 pos 那个字的顶边对上 clientTop；挪不动（到头了）或者六次还没对上就停
  // text：那一段看得见的字。pos 落在表格 / 公式的预览里时（光标不在，整块画成阅读模式那一份），在预览里找这段字量 ——
  // 量整块的顶会差一个单元格的内边距，锚在表格第二行时差一整行（第八十轮，10px / 47px）
  const charTop = (pos, text) => {
    if (text) {
      const from = view.lineBlockAt(pos).from;
      for (const el of view.contentDOM.querySelectorAll('.cm-zq-table, .cm-zq-math-block')) {
        let at = -1;
        try { at = view.posAtDOM(el); } catch (e) { /* 已经不在文档里 */ }
        if (at !== from) continue;
        const top = readingAnchorTop(el, { text, ordinal: 0 });
        if (top != null) return top;
      }
    }
    const line = view.state.doc.lineAt(pos), rect = view.coordsAtPos(pos, pos < line.to ? 1 : -1);
    return rect ? rect.top : view.documentTop + view.lineBlockAt(pos).top;   // 没画出来的行：按估的行高
  };
  const alignPos = (pos, clientTop, scroller, text, tries = 6) => view.requestMeasure({
    read: () => charTop(pos, text) - clientTop,
    write: (delta) => {
      if (Math.abs(delta) < 1 || tries <= 0) return;
      const before = scroller.scrollTop;
      scroller.scrollTop = before + delta;
      if (scroller.scrollTop !== before) alignPos(pos, clientTop, scroller, text, tries - 1);
    },
  });
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: startText,
      selection: EditorSelection.cursor(startAt),
      extensions: [
        history(), drawSelection({ cursorBlinkRate: CURSOR_BLINK_MS }), EditorView.lineWrapping,
        new LanguageSupport(markdownLanguage), syntaxHighlighting(highlight),
        closeBrackets(), markdownLanguage.data.of({ closeBrackets: { brackets: PAIRED } }),
        EditorView.inputHandler.of((v, _from, _to, text) => {
          const tr = v.state.readOnly ? null : wrapRanges(v.state, text);
          if (!tr) return false;
          v.dispatch(tr, { userEvent: 'input.type' });
          return true;
        }),
        keymap.of([...closeBracketsKeymap, { key: 'Enter', run: insertNewlineContinueMarkup }, { key: 'Backspace', run: deleteMarkupBackward },
          ...FORMAT_KEYS.map((k) => ({ key: k.key, run: (v) => wrapSelection(v, k.open, k.close || k.open) })),
          ...completionKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap]),
        autocompletion({ override: [completeTitles], icons: false }),
        livePreview(options), mathLoader(options), ...blockPreviews(options), theme,
        // 空页：编辑器一直开着（第八十三轮），空着的时候说一句能直接写
        ...(options.placeholder ? [placeholder(options.placeholder)] : []),
        // 页面底上浮着「保存 / 取消」：把光标滚进视野时让开它（第八十轮）
        EditorView.scrollMargins.of(() => ({ bottom: options.bottomInset ? options.bottomInset() : 0 })),
        EditorView.domEventHandlers({
          // 渲染出来的链接（光标不在那儿的）：单击打开，和阅读模式一样；光标在链接上时露出原文，点了只是放光标（照旧能改）
          mousedown(event, view) {
            if (event.button !== 0 || event.shiftKey || event.altKey || !options.onOpenUrl) return false;
            const el = event.target && event.target.closest ? event.target.closest('.cm-zq-link[data-href]') : null;
            if (!el || !view.dom.contains(el)) return false;
            event.preventDefault();
            options.onOpenUrl(el.getAttribute('data-href'));
            return true;
          },
          paste(event, view) {
            const image = files(event.clipboardData && event.clipboardData.files).find((f) => /^image\//i.test(f.type || ''));
            if (!image || !options.onImage || view.state.readOnly) return false;
            event.preventDefault(); const { from, to } = view.state.selection.main; options.onImage(image, from, to); return true;
          },
          drop(event, view) {
            const dropped = files(event.dataTransfer && event.dataTransfer.files);
            if (!dropped.length) return false;
            event.preventDefault();   // 拖进来的文件不能让 CodeMirror 当文本读进来（它默认这么做，图片会变成一屏乱码）
            if (options.onImage && !view.state.readOnly) {
              const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
              const at = pos == null ? view.state.selection.main.head : pos;
              options.onImage(dropped[0], at, at);
            }
            return true;
          },
        }),
        readOnly.of([EditorState.readOnly.of(Boolean(options.readOnly)), EditorView.editable.of(!options.readOnly)]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          for (const m of markers) { m.from = update.changes.mapPos(m.from, -1); m.to = Math.max(m.from, update.changes.mapPos(m.to, m.to > m.from ? 1 : -1)); }
          if (options.onChange) options.onChange();
        }),
      ],
    }),
  });
  return {
    view,
    getMarkdown: () => view.state.doc.toString(),
    /** 整篇换掉（恢复浏览器里存的草稿）：留在撤销历史里，Cmd+Z 回得去；光标放到开头 */
    setMarkdown(text) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: String(text || '') }, selection: EditorSelection.cursor(0) });
    },
    setReadOnly(locked) {
      view.dispatch({ effects: readOnly.reconfigure([EditorState.readOnly.of(locked), EditorView.editable.of(!locked)]) });
    },
    /** 工具栏：加粗 / 斜体 / 行内代码 / 下划线 */
    wrap(open, close) { wrapSelection(view, open, close || open); view.focus(); },
    insert(text) { view.dispatch(view.state.replaceSelection(text)); view.focus(); },
    /** 工具栏「插入链接」：选中的字做链接文字 */
    link(href) {
      const { from, to } = view.state.selection.main;
      const text = linkMarkdown(view.state.sliceDoc(from, to), href);
      view.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + text.length) });
      view.focus();
    },
    /** 屏幕上 clientY 那一行的原文开头和它的字的顶边（保存 / 取消前记下看着的位置）。
     *  第八十轮：落在空行、藏起来的页名上时往下找有字的那一行（回到阅读找的就是它）；顶边算上那一行的上内边距（阅读时那一段的顶边） */
    lineAt(clientY) {
      const { doc } = view.state, layout = layoutFor(view.state, options);
      let l = doc.lineAt(view.lineBlockAtHeight(clientY - view.documentTop).from);
      const skip = (n) => n - 1 === layout.titleLine || (layout.lines[n - 1] && layout.lines[n - 1].blank);
      while (l.number < doc.lines && skip(l.number)) l = doc.line(l.number + 1);
      const info = layout.lines[l.number - 1];
      return { pos: l.from, top: view.documentTop + view.lineBlockAt(l.from).top + (info && info.pad || 0) };
    },
    /** 光标放到正文开头（藏起来的重复页名后面）：页名那一行回车改完，接着写正文（第八十四轮） */
    focusStart() {
      view.focus();
      view.dispatch({ selection: EditorSelection.cursor(startCursor(view.state.doc.toString(), options.title ? options.title() : '')), scrollIntoView: true });
    },
    focusAt(x, y) {
      const pos = x != null && y != null ? view.posAtCoords({ x, y }) : null;
      view.focus();
      if (pos != null) view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: false });
    },
    /** 光标放到原文的 pos；给了 clientTop 和外面滚动的那一层 scroller 时，pos 那个字的顶边停在屏幕上 clientTop（阅读时它在的高度） */
    focusPos(pos, clientTop, scroller) {
      pos = Math.max(0, Math.min(pos, view.state.doc.length));
      view.focus();
      const align = clientTop != null && scroller;
      view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: !align });
      if (align) alignPos(pos, clientTop, scroller);
    },
    /** 原文 pos 那个字（那一段看得见的字是 text）的顶边（屏幕坐标）：保存 / 取消前记下，回到阅读时让同一个字停在这儿 */
    charTop(pos, text) { return charTop(Math.max(0, Math.min(pos, view.state.doc.length)), text); },
    /** 不动光标，只让 pos 那个字停在屏幕上 clientTop（从工具栏 / 菜单进编辑时，阅读时顶上那一段不动） */
    alignPos(pos, clientTop, scroller, text) { alignPos(Math.max(0, Math.min(pos, view.state.doc.length)), clientTop, scroller, text); },
    /** 记住一个插入位置（默认是现在的选区），之后的编辑会把它往后推 */
    track(from, to) {
      const sel = view.state.selection.main;
      const m = from == null ? { from: sel.from, to: sel.to } : { from, to: to == null ? from : to };
      markers.add(m); return m;
    },
    insertAt(m, text) {
      markers.delete(m);
      const len = view.state.doc.length, from = Math.min(m.from, len), to = Math.min(Math.max(m.to, from), len);
      view.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + text.length) });
    },
    untrack(m) { markers.delete(m); },
    /** 工具栏的段落格式下拉 */
    setBlock(kind) {
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: setBlock(view.state.doc.toString(), from, to, kind) });
      view.focus();
    },
    /** 阅读模式里点的勾选框：只改原文里那一个方括号里的字 */
    toggleTask(pos) {
      const ch = view.state.sliceDoc(pos + 1, pos + 2);
      if (view.state.readOnly || view.state.sliceDoc(pos, pos + 1) !== '[' || !/^[ xX]$/.test(ch)) return;
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: ch === ' ' ? 'x' : ' ' } });
    },
    destroy() { view.destroy(); },
  };
}
