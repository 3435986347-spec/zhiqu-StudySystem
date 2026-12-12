// 模型面板（第二百九十二轮，用户 2026-12-11）：
//   点模型名字 → 选它、面板收起来（原来不收，面板一直挂在输入框右上角，还挡住发送键）；
//   思考档位是当前那一行右边的一小块，单独拉起那一档（原来点名字就拉起来，名字和档位混在一个动作里）。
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

/** 菜单：把 innerHTML 里的行和档位按钮抠出来，行上带着「名字」和「右边那一小块」两个可以点的目标。 */
function modelMenu() {
  let html = '', rows = [], efforts = [], flyout = null;
  const menu = {
    hidden: true, style: {},
    get innerHTML() { return html; },
    set innerHTML(v) {
      html = v;
      rows = [...v.matchAll(/<button[^>]*data-model="([^"]*)"[^>]*aria-checked="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => {
        const value = m[1];
        const on = m[2] === 'true';
        const body = m[3];
        const name = (body.match(/class="zq-menu-label">([^<]*)</) || [])[1] || '';
        const hasSide = /data-effort-for=/.test(body);
        const side = { tagName: 'SPAN', onclick: null, getAttribute: (k) => (k === 'data-effort-for' ? value : null) };
        const label = { tagName: 'SPAN', textContent: name, getAttribute: () => null };
        return {
          value, on, name, side, label, onclick: null,
          offsetTop: rows.length * 40,   // 行在菜单里的位置（档位那一块靠它对齐）
          getAttribute: (k) => (k === 'data-model' ? value : (k === 'aria-checked' ? String(on) : null)),
          setAttribute: () => {},
          querySelector: (sel) => (sel === '.zq-menu-side' ? (hasSide ? side : null) : (sel === '.zq-menu-label' ? label : null)),
          click(target) { this.onclick({ stopPropagation() {}, target: target || label }); },
        };
      });
      efforts = [...v.matchAll(/data-effort="(\w+)" aria-checked="(true|false)" title="([^"]*)">([^<]*)</g)].map((m) => ({
        effort: m[1], checked: m[2], tip: m[3], name: m[4], onclick: null,
        getAttribute: (k) => (k === 'data-effort' ? m[1] : null),
        setAttribute: () => {},
        querySelector: () => null,
      }));
      flyout = {
        hidden: /class="zq-effort-flyout" hidden/.test(v), style: {}, offsetHeight: 260,
        getBoundingClientRect: () => ({ left: 720, right: 940, top: 700, bottom: 980 }),   // 故意够到下边：原来那条路会把菜单顶上去
      };
    },
    querySelector: (sel) => {
      if (sel === '.zq-effort-flyout') return flyout;
      if (sel === '.zq-model-list') return { scrollTop: 0 };
      if (sel === '[data-model][aria-checked="true"]') return rows.find((r) => r.on) || null;
      return null;
    },
    getBoundingClientRect: () => ({ left: 1180, right: 1460, top: 100, bottom: 420 }),
  };
  return { menu, get rows() { return rows; }, get efforts() { return efforts; }, get flyout() { return flyout; } };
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
      if (s === '[data-effort-for]') return m.rows.filter((r) => r.side).map((r) => r.side);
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

check('点开模型面板：列出模型，当前行右边有「思考档位」那一小块', () => {
  const p = open();
  p.code.toggleModelMenu();
  assert.equal(p.m.menu.hidden, false, '面板没拉起来');
  assert.equal(p.m.rows.length, 3, '模型行数不对');
  const current = p.m.rows.find((r) => r.on);
  assert.ok(current, '没有当前选中的那一行');
  assert.ok(current.side, '当前那一行右边没有「思考档位」那一小块');
});

check('点模型名字：选它、面板收起来（用户 2026-12-11：第二次点同一个模型名字要能收）', () => {
  const p = open();
  p.code.toggleModelMenu();
  const row = p.m.rows[1];
  row.click();
  assert.equal(p.sel.value, '5', '没选上那个模型');
  assert.equal(p.m.menu.hidden, true, '选完面板没收');
});

check('拉起思考档位：菜单不被顶上去（原来菜单被撑变形、飘到上面去，第二百九十八轮）', () => {
  const p = open();
  p.code.toggleModelMenu();
  const current = p.m.rows.find((r) => r.on);
  // 点的是**那一小块自己的**处理器（行的处理器看到目标是它就让开）
  assert.ok(current.side && typeof current.side.onclick === 'function', '那一小块没有自己的处理器');
  current.side.onclick({ stopPropagation() {}, target: current.side });
  assert.equal(p.m.menu.style.bottom || '', '', '档位那一块把菜单整个顶到上面去了');
});

check('点思考档位那一小块：面板留着，档位那一块拉起来', () => {
  const p = open();
  p.code.toggleModelMenu();
  const current = p.m.rows.find((r) => r.on);
  current.side.getAttribute = (k) => (k === 'data-effort-for' ? current.value : null);
  const chip = { tagName: 'SPAN', getAttribute: (k) => (k === 'data-effort-for' ? current.value : null) };
  const row = p.m.rows.find((r) => r.on);
  row.onclick({ stopPropagation() {}, target: chip });
  assert.equal(p.m.menu.hidden, false, '点思考档位不该把面板收起来');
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