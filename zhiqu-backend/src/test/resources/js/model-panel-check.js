// 模型面板（第二百九十九轮，用户 2026-12-12 给的参照是 Claude 的模型选择器）：
//   一块面板：标题（Model · this session）+ 模型行（名字 + 说明 + 对勾）
//            + 分隔线 + 「思考档位」那一行（当前档位 + 箭头）；
//   点「思考档位」那一行 → 档位面板在**左边**浮出（盖住模型菜单左边一点点），面板留着；
//   面板的位置全交给样式表：脚本里一处内联样式都不写（面板不会被顶开、也不会往上飞）。
// 从发布的 assets/pages/ai-assistant.js 里抠出模型那一段真跑（假的最小 DOM）。
//
//   用法：node src/test/resources/js/model-panel-check.js <ai-assistant.js 的路径>
// 由 AiComposerTest 调用；打印 ALL-GREEN 且退出码 0 = 全绿。
const fs = require('fs');
const assert = require('assert/strict');

const src = fs.readFileSync(process.argv[2], 'utf8');
const a = src.indexOf('// ───────────────────────── 输入框下面的选择（模型、思考档位）');
const b = src.indexOf('// ───────────────────────── 输入框下面的选择到此为止', a);
if (a < 0 || b < 0) throw new Error('抠不到那一段');

function memoryStore(init = {}) {
  const m = { ...init };
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
}

const MODELS = [
  { value: '', text: '默认模型', hint: '' },
  { value: '5', text: 'Deepseek1（我的）', hint: 'deepseek-flash' },
  { value: '2', text: 'Deepseek（我的）', hint: 'deepseek-flash' },
];

function select() {
  let index = 0;
  return {
    onchange: null,
    get options() { return MODELS.map((m) => ({ value: m.value, textContent: m.text, getAttribute: (k) => (k === 'data-model-name' ? m.hint : null) })); },
    get selectedIndex() { return index; },
    get value() { return MODELS[index] ? MODELS[index].value : ''; },
    set value(v) { const i = MODELS.findIndex((m) => m.value === String(v)); index = i < 0 ? -1 : i; },
    dispatchEvent() { if (this.onchange) this.onchange(); },
  };
}

/** 菜单：把 innerHTML 里的模型行、「思考档位」那一行和档位面板抠出来。 */
function modelMenu() {
  let html = '', rows = [], efforts = [], panel = null, effortRow = null, value = null;
  const menu = {
    hidden: true, style: {},
    get innerHTML() { return html; },
    set innerHTML(v) {
      html = v;
      rows = [...v.matchAll(/<button[^>]*data-model="([^"]*)"[^>]*aria-checked="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => {
        const value = m[1];
        const on = m[2] === 'true';
        const body = m[3];
        const name = (body.match(/class="zq-menu-label">([^<]*)/) || [])[1] || '';
        const hasMark = /class="zq-menu-mark">\s*<i data-icon="check"/.test(body);
        const label = { tagName: 'SPAN', textContent: name, getAttribute: () => null };
        return {
          value, on, name, label, hasMark, onclick: null,
          getAttribute: (k) => (k === 'data-model' ? value : (k === 'aria-checked' ? String(on) : null)),
          setAttribute: () => {},
          querySelector: (sel) => (sel === '.zq-menu-label' ? label : null),
          click(target) { this.onclick({ stopPropagation() {}, target: target || label }); },
        };
      });
      // 「思考档位」那一行：左边是名字，右边是当前这一档 + 箭头
      const rowMatch = v.match(/<button[^>]*data-effort-open="1"[^>]*>([\s\S]*?)<\/button>/);
      effortRow = rowMatch ? {
        onclick: null,
        text: rowMatch[1],
        setAttribute: () => {},
      } : null;
      value = { innerHTML: '' };
      // 档位面板：菜单里另浮一块（不在模型列表里面 —— 那会把模型列表劈成两半）
      panel = {
        hidden: /class="zq-effort-flyout" hidden/.test(v),
        style: {},
      };
      efforts = [...v.matchAll(/data-effort="(\w+)" aria-checked="(true|false)" title="([^"]*)">([^<]*)/g)].map((m) => ({
        effort: m[1], checked: m[2], tip: m[3], name: m[4], onclick: null,
        getAttribute: (k) => (k === 'data-effort' ? m[1] : null),
        setAttribute: () => {},
        querySelector: () => null,
      }));
    },
    querySelector: (sel) => {
      if (sel === '.zq-effort-flyout') return panel;
      if (sel === '.zq-effort-row .zq-menu-value') return value;
      if (sel === '.zq-model-list') return { scrollTop: 0 };
      if (sel === '[data-model][aria-checked="true"]') return rows.find((r) => r.on) || null;
      return null;
    },
    getBoundingClientRect: () => ({ left: 1180, right: 1460, top: 100, bottom: 420 }),
  };
  return {
    menu,
    get rows() { return rows; },
    get efforts() { return efforts; },
    get panel() { return panel; },
    get effortRow() { return effortRow; },
    get value() { return value; },
  };
}

function open() {
  const m = modelMenu();
  const sel = select();
  const btn = { getAttribute: () => null, setAttribute: () => {}, focus() {} };
  const state = { user: { id: 1 }, messages: [] };
  const nodes = { '#zq-model-menu': m.menu, '#zq-model-btn': btn, '#zq-model': sel };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { return memoryStore(); } });
  const names = ['state', '$', '$all', 'document', 'api', 'esc', 'icon', 'normalizeModelList', 'renderAiMessages', 'wsMenuOpen', 'openWorkspaceMenu', 'closeWorkspaceMenu', 'window'];
  const fakes = [
    state, (s) => nodes[s] || null,
    (s, root) => {
      if (s === '[data-model]') return m.rows;
      if (s === '[data-effort-open]') return m.effortRow ? [m.effortRow] : [];
      if (s === '.zq-effort-flyout [data-effort]') return m.efforts;
      return [];
    },
    { getElementById: () => null },
    { get: async () => ({ userModels: [], systemModels: [] }) },
    (v) => String(v), (name) => '<i data-icon="' + name + '"></i>', (v) => v, () => {}, null,
    (menu) => { menu.hidden = false; }, () => { m.menu.hidden = true; },
    { innerWidth: 1440, innerHeight: 900 },
  ];
  const code = new Function(...names, src.slice(a, b) + '\nreturn { toggleModelMenu, loadAiModelSelect };')(...fakes);
  return { m, sel, code };
}

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('点开模型面板：标题 + 模型行（名字、说明、对勾）', () => {
  const p = open();
  p.code.toggleModelMenu();
  assert.equal(p.m.menu.hidden, false, '面板没拉起来');
  assert.equal(p.m.rows.length, 3, '模型行数不对');
  assert.ok(/class="zq-menu-head">模型 · 本次对话</.test(p.m.menu.innerHTML), '面板顶上没有标题行');
  const current = p.m.rows.find((r) => r.on);
  assert.ok(current, '没有当前选中的那一行');
  assert.ok(current.hasMark, '当前那一行最右边没有对勾（Claude 的选中标记）');
});

check('面板底下：分隔线 + 「思考档位」那一行（右边写着当前这一档 + 箭头）', () => {
  const p = open();
  p.code.toggleModelMenu();
  const html = p.m.menu.innerHTML;
  assert.ok(/class="zq-menu-sep"/.test(html), '模型行和「思考档位」那一行之间没有分隔线');
  assert.ok(p.m.effortRow, '面板底下没有「思考档位」那一行');
  assert.ok(/思考档位/.test(p.m.effortRow.text), '「思考档位」那一行没有名字');
  assert.ok(/zq-menu-value/.test(p.m.effortRow.text), '「思考档位」那一行右边没有当前这一档');
  assert.ok(/chevron-right/.test(p.m.effortRow.text), '「思考档位」那一行右边没有箭头');
});

check('点模型名字：选它、面板收起来（用户 2026-12-11：第二次点同一个模型名字也要能收）', () => {
  const p = open();
  p.code.toggleModelMenu();
  const row = p.m.rows[1];
  row.click();
  assert.equal(p.sel.value, '5', '没选上那个模型');
  assert.equal(p.m.menu.hidden, true, '选完面板没收');
});

check('点「思考档位」那一行：档位面板在左边浮出，面板留着', () => {
  const p = open();
  p.code.toggleModelMenu();
  assert.ok(p.m.effortRow && typeof p.m.effortRow.onclick === 'function', '「思考档位」那一行没有自己的处理器');
  p.m.effortRow.onclick({ stopPropagation() {}, target: p.m.effortRow });
  assert.equal(p.m.panel.hidden, false, '档位面板没有浮出来');
  assert.equal(p.m.menu.hidden, false, '点「思考档位」不该把面板收起来');
});

check('档位面板是菜单里**另浮的一块**（不在模型列表里面 —— 那会把模型列表劈成两半）', () => {
  const p = open();
  p.code.toggleModelMenu();
  const html = p.m.menu.innerHTML;
  assert.ok(/class="zq-effort-flyout"/.test(html), '档位面板不在菜单里：' + html.slice(0, 160));
  const listAt = html.indexOf('<div class="zq-model-list">');
  assert.ok(listAt >= 0, '菜单里没有模型列表');
  let depth = 0, closeAt = -1;
  for (let i = listAt; i < html.length; i++) {
    if (html.startsWith('<div', i)) depth++;
    else if (html.startsWith('</div>', i)) { depth--; if (depth === 0) { closeAt = i; break; } }
  }
  assert.ok(closeAt > 0, '模型列表没闭合');
  const panelAt = html.indexOf('class="zq-effort-flyout"');
  assert.ok(panelAt > closeAt,
      '档位面板插进了模型列表里面（模型列表会被劈成两半）：' + html.slice(0, 160));
});

check('面板的位置不靠脚本写内联样式（面板不再被顶开、也不再往上飞）', () => {
  const p = open();
  p.code.toggleModelMenu();
  p.m.effortRow.onclick({ stopPropagation() {}, target: p.m.effortRow });
  for (const key of ['top', 'left', 'right', 'bottom']) {
    assert.equal(p.m.menu.style[key], undefined, '脚本又写了 .style.' + key + '（面板的位置该由样式表给）');
    assert.equal(p.m.panel.style[key], undefined, '脚本又写了 .style.' + key);
  }
});

(async () => {
  let bad = 0;
  for (const [name, fn] of checks) {
    try { await fn(); console.log('ok - ' + name); }
    catch (e) { bad++; console.error('FAIL - ' + name + ' :: ' + (e && e.message)); }
  }
  if (bad) { console.error(bad + ' 条没过'); process.exit(1); }
  console.log('ALL-GREEN');
})();
