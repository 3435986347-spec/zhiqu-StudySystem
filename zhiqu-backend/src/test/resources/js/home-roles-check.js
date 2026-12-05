// 落地页的场景页签（第二百六十一轮）—— 从发布的 index.html 里抠出那一段内联脚本真跑（假的最小 DOM）。
//
//   用法：node src/test/resources/js/home-roles-check.js <index.html 的路径>
//   点一下 / 左右键 / Home / End 切；不自动换（没有定时器）。由 HomeLandingTest 调用；打印 ALL-GREEN 且退出码 0 = 全绿。
const assert = require('assert/strict');
const fs = require('fs');
const html = fs.readFileSync(process.argv[2], 'utf8');
const a = html.indexOf('/* ── 场景页签（第二百六十一轮）');   // 样式表里也有一句「场景页签」的注释，锚点要带轮次
const b = html.indexOf('})();', a);
if (a < 0 || b < 0) throw new Error('index.html 里抠不到场景页签那一段脚本');
const body = html.slice(a, b + 5);
assert.equal(body.includes('setTimeout'), false, '页签不该自己定时换');

function el(id, attrs = {}) {
  const classes = new Set();
  const handlers = {};
  const at = Object.assign({}, attrs);
  return {
    id, tabIndex: 0, hidden: false,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); return on; } },
    setAttribute: (k, v) => { at[k] = String(v); }, getAttribute: (k) => (k in at ? at[k] : null),
    addEventListener: (t, f) => { (handlers[t] = handlers[t] || []).push(f); },
    fire(t, ev = {}) { (handlers[t] || []).forEach((f) => f(Object.assign({ preventDefault() { ev.prevented = true; } }, ev))); return ev; },
    focus() { doc.activeElement = this; },
  };
}
let doc;
const N = 6;
const tabs = Array.from({ length: N }, (_, k) => el('zq-role-tab-' + k, { 'aria-controls': 'zq-role-panel-' + k }));
const panels = Array.from({ length: N }, (_, k) => el('zq-role-panel-' + k));
const rootEl = el('zq-roles-tabs');
rootEl.querySelectorAll = (sel) => (sel === '[role="tab"]' ? tabs : []);
doc = {
  activeElement: null,
  querySelector: (sel) => (sel === '.zq-roles-tabs' ? rootEl : null),
  getElementById: (id) => panels.find((p) => p.id === id) || null,
};
new Function('document', body)(doc);

const on = () => tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
const visible = () => panels.map((p) => !p.hidden);
const state = () => ({
  selected: on(),
  tabIndex: tabs.map((t) => t.tabIndex),
  klass: tabs.map((t) => t.classList.contains('on')),
  visible: visible(),
});

// 1. 初始：第一条选中、只有它的面板露出来
let s = state();
assert.equal(s.selected, 0, '初始不是第一页');
assert.deepEqual(s.visible, [true, false, false, false, false, false], '初始露出来的面板不对');
assert.deepEqual(s.tabIndex, [0, -1, -1, -1, -1, -1], '初始的 tabindex 不是 roving');
assert.deepEqual(s.klass, [true, false, false, false, false, false], '初始的 on 类不对');

// 2. 点第三条：只切过去，焦点不跟着跳
tabs[2].fire('click');
s = state();
assert.equal(s.selected, 2, '点第三条没切过去');
assert.deepEqual(s.visible, [false, false, true, false, false, false], '点完露出来的面板不对');
assert.equal(doc.activeElement, null, '点一下不该抢焦点');

// 3. 右键 / 左键 / Home / End；处理的键要 preventDefault，没处理的键什么都不做
let ev = tabs[2].fire('keydown', { key: 'ArrowRight' });
assert.equal(ev.prevented, true, '右键没有 preventDefault');
assert.equal(on(), 3, '右键没到下一页');
assert.equal(doc.activeElement, tabs[3], '键盘切换要跟着焦点');
tabs[0].fire('click');
ev = tabs[0].fire('keydown', { key: 'ArrowLeft' });
assert.equal(on(), N - 1, '第一页按左键没有回到最后一页');
ev = tabs[N - 1].fire('keydown', { key: 'Home' });
assert.equal(on(), 0, 'Home 没回到第一页');
ev = tabs[0].fire('keydown', { key: 'End' });
assert.equal(on(), N - 1, 'End 没到最后一页');
ev = tabs[N - 1].fire('keydown', { key: 'Enter' });
assert.equal(ev.prevented, undefined, '不处理的键不该 preventDefault');
assert.equal(on(), N - 1, '不处理的键不该换页');

console.log('ALL-GREEN');
