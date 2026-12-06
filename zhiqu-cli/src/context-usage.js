// 上下文占用（第二百六十五轮）：把「现在发一轮请求会带的东西」按类别拆开。
// /usage 的长条、网页和桌面应用的面板、代码模式宿主给页面的回包都用这一份。
// 口径和 compact.js 的 estimateMessages 逐条对得上：五类加起来必须等于 agent.js 的 estimatedPrompt，少算一项长条就骗人。
import { estimateTokens, IMAGE_TOKENS } from './compact.js';

export const DEFAULT_WINDOW = 64_000;

/** 类别的顺序就是长条上从左到右的顺序，也是图例的顺序。 */
export const CATEGORIES = [
  { key: 'system', label: '系统提示' },
  { key: 'tools', label: '工具' },
  { key: 'messages', label: '消息' },
  { key: 'toolCalls', label: '工具调用与结果' },
  { key: 'images', label: '图片' },
];

const isImagePart = (p) => p && (p.type === 'image_url' || p.type === 'image' || p.type === 'image_ref');

/** 一条消息的内容按「文字 / 图」拆开；和 estimateContent 同一个算法，只是分开记。 */
function contentParts(content) {
  if (content == null) return { text: 0, images: 0 };
  if (typeof content === 'string') return { text: estimateTokens(content), images: 0 };
  if (Array.isArray(content)) {
    let text = 0;
    let images = 0;
    for (const p of content) {
      if (isImagePart(p)) images += IMAGE_TOKENS;
      else if (p && typeof p === 'object' && p.text != null) text += estimateTokens(String(p.text));
      else if (p != null) text += estimateTokens(typeof p === 'string' ? p : JSON.stringify(p));
    }
    return { text, images };
  }
  return { text: estimateTokens(JSON.stringify(content)), images: 0 };
}

/**
 * 历史拆成三类：消息（人和模型的正文、思考）、工具调用与结果（调用参数 + 工具返回）、图片（按张）。
 * 三项加起来 === estimateMessages(messages)。
 */
export function splitMessages(messages = []) {
  let text = 0;
  let toolCalls = 0;
  let images = 0;
  for (const m of messages) {
    const parts = contentParts(m.content);
    images += parts.images;
    if (m.role === 'tool') toolCalls += 4 + parts.text;
    else text += 4 + parts.text;
    if (m.tool_calls) toolCalls += estimateTokens(JSON.stringify(m.tool_calls));
    if (m.reasoning_content) text += estimateTokens(m.reasoning_content);
    if (m.reasoning_blocks) text += estimateTokens(JSON.stringify(m.reasoning_blocks));
  }
  return { messages: text, toolCalls, images };
}

/** token 数给人看：12.4K、2K、1M、318。 */
export function fmtTokens(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(v);
}

/** 占比给人看：不到一成留一位小数，满了就是 100%。 */
export function fmtPercent(part, whole) {
  if (!whole) return '0%';
  const p = (Math.max(0, part) / whole) * 100;
  if (p === 0) return '0%';
  if (p >= 99.95) return '100%';
  return p < 10 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`;
}

/**
 * 上下文占用：每一类已经算好的 token 数。
 * windowKnown = false：模型没填上下文窗口，这个 window 是默认值 —— 界面上要照实说「按默认算」。
 */
export function contextUsageFromTokens({ system = 0, tools = 0, messages = 0, toolCalls = 0, images = 0, window = DEFAULT_WINDOW, windowKnown = true } = {}) {
  const tokens = { system, tools, messages, toolCalls, images };
  const used = CATEGORIES.reduce((n, c) => n + tokens[c.key], 0);
  const win = Math.max(1, Math.round(Number(window)) || DEFAULT_WINDOW);
  return {
    window: win,
    windowKnown,
    used,
    free: Math.max(0, win - used),
    categories: CATEGORIES.map((c) => ({ key: c.key, label: c.label, tokens: tokens[c.key] })),
  };
}

/** 上下文占用：system / tools 是已经算好的 token 数，messages 是原样的历史（这里拆成三类）。 */
export function contextUsage({ system = 0, tools = 0, messages = [], window = DEFAULT_WINDOW, windowKnown = true } = {}) {
  return contextUsageFromTokens({ system, tools, ...splitMessages(messages), window, windowKnown });
}

/** 框外面那几句说明：快到自动压缩的线时说一句。serverBudget：服务器裁过之后它那边放得下的量（更低的线）。 */
export function contextNotes(usage, { serverBudget = null, threshold = 0.8 } = {}) {
  if (usage.used < usage.window * 0.6) return [];
  if (serverBudget && serverBudget * 0.95 < usage.window * threshold) {
    return [`· 服务器那边只放得下约 ${fmtTokens(serverBudget)} token，到那之前会先压缩（/compact 现在就压）`];
  }
  const left = Math.max(0, usage.window * threshold - usage.used);
  return [`· 再有 ${fmtTokens(left)} token 就到 ${Math.round(threshold * 100)}%，会自动压缩（/compact 现在就压）`];
}
