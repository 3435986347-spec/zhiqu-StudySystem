// 步骤详情的展开只动详情：整份发布代码在 VM 运行，DOM / Web Animations 只替平台，不重写折叠逻辑。
// 用法：node trace-fold-motion-check.js <assets 目录>；TraceStepsRenderingTest 也走这个入口。
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.resolve(process.argv[2], 'pages/ai-assistant.js'), 'utf8')
  .replace(/^export function /gm, 'function ').replace(/^export const /gm, 'const ').replace(/^export \{[^\n]*\};/gm, '');
assert.ok(source.length > 100000, '没有加载整份页面实现');
const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

function setup({ kind = 'fold', open = false, reduced = false, animated = true, lazy = false } = {}) {
  const animations = [];
  const reads = [];
  const events = [];
  const queued = [];
  const key = kind === 'fold' ? 'req:fold' : 'req:s1';
  const state = { chatFollow: true, reasoningExpanded: { [key]: open }, messages: [{ id: 501, requestId: 'req', role: 'assistant', status: 'DONE', steps: { steps: [{ id: 's1', kind: 'run', title: '运行', hasDetail: true,
    ...(lazy ? {} : { detail: { command: 'npm test', exitCode: 0, output: 'ALL PASS' } }) }] } }] };
  let summaryWrites = 0;
  const node = (name) => {
    const classes = new Set();
    const n = { name, dataset: {}, style: {}, children: [], isConnected: true, scrollHeight: 120, offsetHeight: 120,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle(c, on) { if (on) classes.add(c); else classes.delete(c); } },
      setAttribute(k, v) { if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v); else this[k] = String(v); },
      getAttribute(k) { if (k.startsWith('data-')) return this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] ?? null; return this[k] ?? null; },
      removeAttribute(k) { if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]; else delete this[k]; },
      getBoundingClientRect: () => ({ top: 40, left: 20, width: 300, height: 120, bottom: 160 }),
      addEventListener(type, fn) { this['on' + type] = fn; },
      removeEventListener(type) { this['on' + type] = null; },
      querySelector: () => null,
      closest: () => null,
    };
    n.style.setProperty = (k, v) => { n.style[k] = v; };
    n.style.removeProperty = (k) => { delete n.style[k]; };
    if (animated) n.animate = (frames, options) => {
      const animation = { target: n, frames, options, cancelled: false, onfinish: null, oncancel: null };
      let resolve;
      animation.finished = new Promise((r) => { resolve = r; });
      animation.cancel = () => { animation.cancelled = true; if (animation.oncancel) animation.oncancel(); };
      animation.finish = () => { const fn = animation.onfinish; if (fn) fn(); resolve(); };
      animations.push(animation);
      events.push({ follow: state.chatFollow, desired: state.reasoningExpanded[key], open: details.open });
      return animation;
    };
    return n;
  };
  const summary = node('summary');
  const summaryHtml = '<span>改了 1 个文件，跑了 1 条命令</span>';
  Object.defineProperties(summary, {
    innerHTML: { get: () => summaryHtml, set() { summaryWrites++; } },
    textContent: { get: () => '改了 1 个文件，跑了 1 条命令', set() { summaryWrites++; } },
  });
  const panel = node('reveal');
  const detail = node('detail');
  const chat = node('chat'); chat.scrollTop = 250; chat.scrollHeight = 900; chat.clientHeight = 400;
  const body = node('message'); body.dataset.msgBody = '0';
  const details = node(kind); details.dataset.reasonKey = key;
  if (kind === 'step') details.dataset.traceStep = 's1';
  details.classList.add(kind === 'fold' ? 'zq-trace-fold' : 'zq-trace-step');
  details.children = [summary, panel]; summary.parentElement = details; panel.parentElement = details;
  details.firstElementChild = summary;
  let nativeOpen = open;
  Object.defineProperty(details, 'open', { get: () => nativeOpen, set(v) {
    if (nativeOpen === Boolean(v)) return;
    nativeOpen = Boolean(v);
    queued.push(() => { if (details.ontoggle) details.ontoggle(); });
  } });
  details.querySelector = (selector) => selector.includes('summary') ? summary : selector.includes('.zq-trace-reveal') ? panel : selector.includes('.zq-trace-detail') ? detail : null;
  details.closest = (selector) => selector.includes('data-msg-body') ? body : selector.includes('zq-chat') ? chat : null;
  panel.querySelector = (selector) => selector.includes('.zq-trace-detail') ? detail : null;
  chat.querySelector = (selector) => selector.includes('data-trace-animating') ? ('traceAnimating' in details.dataset ? details : null)
    : selector.includes('data-msg-body') ? body : null;
  const scope = {};
  const $all = (selector) => selector === '[data-trace-animating]' ? ('traceAnimating' in details.dataset ? [details] : [])
    : selector === 'details[data-reason-key]' ? [details]
    : (kind === 'fold' && selector.includes('details.zq-trace-fold'))
    || (kind === 'step' && selector.includes('details.zq-trace-step')) ? [details] : [];
  const $ = (selector, root) => root && root.querySelector ? root.querySelector(selector) : selector === '#zq-chat' ? chat : null;
  const context = vm.createContext({ console, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    window: { matchMedia: () => ({ matches: reduced }) }, matchMedia: () => ({ matches: reduced }),
    getComputedStyle: () => ({ height: '120px', opacity: '1', transform: 'none' }),
    document: { getElementById: () => null }, requestAnimationFrame: (fn) => { fn(); return 1; }, cancelAnimationFrame() {},
  });
  vm.runInContext(source, context, { filename: 'ai-assistant.js' });
  context.bind({ state, $, $all, esc, icon: () => '<svg></svg>', renderMarkdown: esc, renderMathIn() {},
    api: { get(url) { reads.push(url); return new Promise(() => {}); } },
  });
  context.bindTraceToggles(scope);
  const click = () => {
    assert.equal(typeof summary.onclick, 'function', 'summary 没有绑定阻止原生瞬间展开的点击处理');
    const event = { prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
    summary.onclick(event);
    assert.equal(event.prevented, true, '没有阻止原生 details 立即折叠');
    return event;
  };
  const toggle = () => { while (queued.length) queued.shift()(); };
  return { context, state, details, summary, panel, detail, chat, body, key, animations, reads, events, click, toggle, summaryWrites: () => summaryWrites };
}

check('总摘要和单步都只用 reveal 包详情，summary 留在外面', () => {
  const t = setup();
  t.state.reasoningExpanded['req:s1'] = true;
  // 第二百六十轮起折叠只在模型有正文（或还在进行中）时画：这条判据测的是折叠的 DOM 结构，样本要有正文。
  // 「没有正文就不画」在 local-transcript-trace-check.js 里钉着。
  const html = t.context.messageBodyHtml({ role: 'assistant', status: 'DONE', requestId: 'req', content: '改好了', steps: t.state.messages[0].steps }, 0);
  assert.match(html, /<summary class="zq-trace-fold-sum">[^]*?<\/summary><div class="zq-trace-reveal"><div class="zq-trace"/);
  assert.match(html, /<summary class="zq-trace-line">[^]*?<\/summary><div class="zq-trace-reveal"><div class="zq-trace-detail">/);
});

check('展开前先关跟随、即时记目标状态；只动详情，摘要DOM与文字留在原位', async () => {
  const t = setup();
  const summary = t.summary;
  const before = { html: summary.innerHTML, text: summary.textContent, top: summary.getBoundingClientRect().top };
  t.click();
  assert.equal(t.state.chatFollow, false);
  assert.equal(t.state.reasoningExpanded[t.key], true);
  assert.equal(t.details.open, true);
  assert.equal(t.animations.length, 1);
  const a = t.animations[0];
  assert.equal(a.target, t.panel, '动效施加到了整行或整个 details');
  assert.equal(a.options.duration, 180);
  const first = Array.isArray(a.frames) ? a.frames[0] : Object.fromEntries(Object.entries(a.frames).map(([k, v]) => [k, v[0]]));
  const last = Array.isArray(a.frames) ? a.frames.at(-1) : Object.fromEntries(Object.entries(a.frames).map(([k, v]) => [k, v.at(-1)]));
  assert.equal(first.height, '0px'); assert.equal(last.height, '120px');
  assert.equal(Number(first.opacity), 0); assert.equal(Number(last.opacity), 1);
  assert.equal(first.transform, 'translateY(-4px)'); assert.match(last.transform, /^translateY\(0(?:px)?\)$/);
  assert.equal(t.events[0].follow, false, '先开了详情、后关跟随');
  assert.equal(t.events[0].desired, true);
  a.finish(); await flush(); t.toggle();
  assert.equal(t.details.children[0], summary);
  assert.equal(t.summaryWrites(), 0, '重写了总摘要的文字或 DOM');
  assert.deepEqual({ html: summary.innerHTML, text: summary.textContent, top: summary.getBoundingClientRect().top }, before);
});

check('收起先记关闭目标，160ms 结束后才关原生 open；toggle 不把目标改回开', async () => {
  const t = setup({ open: true });
  t.click();
  assert.equal(t.state.reasoningExpanded[t.key], false);
  assert.equal(t.details.open, true, '收起动画还没跑就关了原生 open');
  assert.equal(t.animations.length, 1);
  assert.equal(t.animations[0].options.duration, 160);
  if (t.details.ontoggle) t.details.ontoggle();
  assert.equal(t.state.reasoningExpanded[t.key], false, '原生 toggle 覆盖了正在关闭的目标');
  t.animations[0].finish(); await flush(); t.toggle();
  assert.equal(t.details.open, false);
  assert.equal(t.state.reasoningExpanded[t.key], false);
});

check('快速开关再开会取消旧动画，迟到的收尾不能覆盖最后一次展开', async () => {
  const t = setup();
  t.click();
  const first = t.animations[0];
  t.click();
  const closing = t.animations[1];
  assert.ok(first.cancelled, '新点击没有取消旧动画');
  const late = closing.onfinish;
  t.click();
  assert.ok(closing.cancelled, '反向展开没有取消关闭动画');
  assert.equal(t.animations.length, 3);
  if (late) late();
  await flush(); t.toggle();
  assert.equal(t.details.open, true, '迟到的关闭动画合上了新展开');
  assert.equal(t.state.reasoningExpanded[t.key], true);
  t.animations[2].finish(); await flush();
  assert.equal(t.details.open, true);
});

check('减少动效和无 animate 平台都即时开关，并保留原 toggle 状态记忆', () => {
  for (const options of [{ reduced: true }, { animated: false }]) {
    const t = setup(options);
    t.click(); t.toggle();
    assert.equal(t.details.open, true); assert.equal(t.state.reasoningExpanded[t.key], true);
    assert.equal(t.state.chatFollow, false);
    t.click(); t.toggle();
    assert.equal(t.details.open, false); assert.equal(t.state.reasoningExpanded[t.key], false);
    assert.equal(t.animations.length, 0);
  }
});

check('单步展开仍懒加载一次，先记录目标不会让 ontoggle 漏掉首次加载', () => {
  const t = setup({ kind: 'step', lazy: true });
  t.click(); t.toggle();
  assert.equal(t.state.reasoningExpanded[t.key], true);
  assert.deepEqual(t.reads, ['/ai/messages/501/steps']);
  if (t.details.ontoggle) t.details.ontoggle();
  assert.equal(t.reads.length, 1, '一次展开重复拉取详情');
});

check('单步已有详情时仍由 toggle 填入，摘要内容不重画', () => {
  const t = setup({ kind: 'step' });
  t.click(); t.toggle();
  assert.match(t.detail.innerHTML || '', /ALL PASS/);
  assert.equal(t.summaryWrites(), 0);
});

check('已取消的点击与非主键点击不改展开状态，也不接管滚动', () => {
  for (const flags of [{ defaultPrevented: true }, { button: 1 }]) {
    const t = setup();
    let prevented = false;
    assert.equal(typeof t.summary.onclick, 'function');
    t.summary.onclick({ ...flags, preventDefault() { prevented = true; } });
    assert.equal(prevented, false);
    assert.equal(t.details.open, false);
    assert.equal(t.state.reasoningExpanded[t.key], false);
    assert.equal(t.state.chatFollow, true);
    assert.equal(t.animations.length, 0);
  }
});

check('关闭动画中到达 SSE 补丁，保存状态前先收口，不把关闭目标误存成展开', () => {
  const t = setup({ open: true });
  t.click();
  assert.equal(t.details.open, true, '对照：关闭动画保留原生 open');
  const snapshots = [];
  Object.defineProperty(t.body, 'innerHTML', { set(html) {
    snapshots.push({ html, open: t.details.open, desired: t.state.reasoningExpanded[t.key] });
  } });
  assert.equal(t.context.patchStreamingMessage(0), true);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].open, false, '替换 DOM 前关闭动画没有收口');
  assert.equal(snapshots[0].desired, false, 'SSE 补丁把目标改回展开');
  assert.ok(!snapshots[0].html.includes('data-reason-key="req:fold" open'), snapshots[0].html);
  assert.ok(t.animations[0].cancelled, '旧DOM的动画仍在跑');
});

check('详情改变高度引起的 scroll 不恢复跟随，动画结束后手动滚到底仍能恢复', async () => {
  const t = setup();
  t.context.bindChatScroll(t.chat);
  t.click();
  t.chat.scrollTop = t.chat.scrollHeight - t.chat.clientHeight;
  t.chat.onscroll();
  assert.equal(t.state.chatFollow, false, '动效里的滚动又打开了跟随');
  t.animations[0].finish(); await flush();
  t.chat.onscroll();
  assert.equal(t.state.chatFollow, true, '动画结束后真正滚到底也不能恢复跟随');
});

(async () => {
  let failed = 0;
  for (const [name, fn] of checks) {
    try { await fn(); console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name + '\n' + error.stack); }
  }
  console.log(failed ? 'RED: ' + failed : 'ALL-GREEN');
  if (failed) process.exitCode = 1;
})();
