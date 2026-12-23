// 可编程检查（第二百六十七轮）：check_page / view_shot。
// 盯的是：脚本在页面里跑、返回值限长、zq 的几件本事、读像素走宿主截图、截图存盘与回看、连接断了能自愈、视口换了生效、两个工具确实下发。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import vm from 'node:vm';
import { runTurn, toolset } from '../src/agent.js';
import { SessionStore } from '../src/session.js';
import { connectCdp, decodeFrames, encodeServerText } from '../src/tools/cdp.js';
import { checkExpression, cropPng, decodePng, encodePng, pixelDiff, pixelLuma, pixelShimmer, PreviewSession, ZQ_SCRIPT } from '../src/tools/preview.js';
import { checkSchema, LocalTools, pruneShots, SHOTS_DIR, viewShotSchema } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

const PNG = encodePng({ width: 2, height: 2, channels: 4, data: Buffer.alloc(16, 200) });
// vm 里造出来的对象原型和宿主不同，deepEqual 判不相等：先转成普通对象
const plain = (v) => JSON.parse(JSON.stringify(v));

// ── 假 DOM：够 zq 用的那几样（元素、事件、rAF、定时器），外加一个假的「检查通道」后端 ──
// 画布在 pointerdown 时真的调 setPointerCapture（像 three.js 的 OrbitControls）：没有垫片就抛异常。
function fakeDom({ width = 4, height = 4 } = {}) {
  const source = { tagName: 'CANVAS', width, height, pixels: new Uint8ClampedArray(width * height * 4), events: [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }) };
  const makeEl = (tag, rect, text = '') => ({
    tagName: tag, events: [], innerText: text,
    getBoundingClientRect: () => ({ left: rect.x, top: rect.y, width: rect.w, height: rect.h }),
    dispatchEvent(ev) { this.events.push(ev.type); return true; },
  });
  const els = {
    '#dock': makeEl('FOOTER', { x: 0, y: 700, w: 1200, h: 60 }, '外观 入口 中庭'),
    '#btn': makeEl('BUTTON', { x: 100, y: 700, w: 80, h: 30 }, '中庭'),
    canvas: source,
    '#view': source,
  };
  const document = {
    body: makeEl('BODY', { x: 0, y: 0, w: 1200, h: 900 }),
    documentElement: makeEl('HTML', { x: 0, y: 0, w: 1200, h: 900 }),
    querySelector: (sel) => els[sel] || null,
    elementFromPoint: (x, y) => (y >= 700 ? els['#btn'] : source),
  };
  class FakeEvent { constructor(type, init) { this.type = type; Object.assign(this, init); this.isTrusted = false; } }
  const sandbox = {
    document,
    Element: function () {},
    MouseEvent: FakeEvent,
    PointerEvent: FakeEvent,
    requestAnimationFrame: (cb) => { queueMicrotask(() => cb(0)); return 1; },
    setTimeout: (fn) => { queueMicrotask(fn); return 1; },
  };
  sandbox.Element.prototype = { setPointerCapture() { throw new Error('合成事件没有活动指针'); }, releasePointerCapture() {} };
  Object.setPrototypeOf(source, sandbox.Element.prototype);
  source.dispatchEvent = function (ev) {
    this.events.push(ev.type);
    if (ev.type === 'pointerdown') this.setPointerCapture(ev.pointerId);
    return true;
  };
  sandbox.window = sandbox;
  sandbox.__zhiquProbe = { errors: ['e1'], rejections: [], consoleErrors: ['c1'] };
  // 假的宿主后端：页面里 zq 喊什么（__zqCall），这里按操作回话（__zqDone）
  const backendCalls = [];
  let gid = 0;
  const stale = { error: '这个像素句柄已经不在了（每次 check_page 重新取）' };
  const backend = (op, args) => {
    backendCalls.push({ op, args });
    const ids = op === 'luma' ? [args.id] : op === 'diff' ? [args.a, args.b] : op === 'shimmer' ? args.ids : [];
    if (ids.some((id) => id > 100)) return stale;
    if (op === 'grab') return { value: { id: ++gid, w: args.w || width, h: args.h || height } };
    if (op === 'luma') return { value: { w: 4, h: 4, mean: 42 } };
    if (op === 'diff') return { value: { changed: 1, share: 0.25, mean: 3, max: 200 } };
    if (op === 'shimmer') return { value: { frames: args.ids.length, pixels: 16, flipped: 2, flipped3: 1, share: 1 / 16 } };
    return { error: `不认识的检查操作 ${op}` };
  };
  sandbox.__zqCall = (payload) => { const req = JSON.parse(payload); queueMicrotask(() => sandbox.__zqDone(req.id, JSON.stringify(backend(req.op, req.args)))); };
  vm.runInNewContext(ZQ_SCRIPT, sandbox);
  return { zq: sandbox.zq, els, source, backendCalls };
}

test('zq：量矩形、读文字、点按钮、拖动（合成事件按顺序发，指针捕获不抛），等条件', async () => {
  const { zq, els } = fakeDom();
  assert.deepEqual(plain(zq.rect('#dock')), { x: 0, y: 700, w: 1200, h: 60 });
  assert.equal(zq.text('#btn'), '中庭');
  assert.throws(() => zq.rect('#none'), /找不到元素/);
  assert.equal(zq.click('#btn'), true);
  assert.deepEqual(els['#btn'].events, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  assert.equal(await zq.drag(10, 10, 30, 10, 2), true);
  assert.deepEqual(els.canvas.events, ['pointerdown', 'mousedown', 'pointermove', 'mousemove', 'pointermove', 'mousemove', 'pointerup', 'mouseup']);
  let n = 0;
  assert.equal(await zq.waitFor(() => (++n >= 3 ? '好了' : false), 1000, 1), '好了');
  await assert.rejects(() => zq.waitFor(() => false, 1, 0), /waitFor 超时/);
  assert.deepEqual(plain(zq.errors()), { errors: ['e1'], rejections: [], console: ['c1'] });
});

test('zq 读像素走检查通道：grab 拿句柄，luma / diff / shimmer 都是宿主进程里算；句柄直接 return 不会被报成 {}', async () => {
  const { zq, backendCalls } = fakeDom();
  const a = await zq.grab('#view');
  assert.equal(a.kind, 'pixels');
  assert.equal(a.id, 1);
  assert.deepEqual(backendCalls[0], { op: 'grab', args: { x: 0, y: 0, w: 4, h: 4 } }, '给了选择器就截那一块');
  const text = JSON.stringify(a);
  assert.match(text, /"kind":"pixels"/);
  assert.match(text, /zq\.diff/, '句柄写成 JSON 时要说明怎么用');
  assert.deepEqual(plain(await zq.luma(a)), { w: 4, h: 4, mean: 42 });
  const b = await zq.grab();
  assert.deepEqual(backendCalls[2], { op: 'grab', args: {} }, '不给选择器就截整张');
  assert.deepEqual(plain(await zq.diff(a, b, 6)), { changed: 1, share: 0.25, mean: 3, max: 200 });
  assert.deepEqual(backendCalls[3], { op: 'diff', args: { a: 1, b: 2, threshold: 6 } });
  let steps = 0;
  const s = await zq.shimmer({ frames: 3, step: () => { steps += 1; } });
  assert.equal(steps, 3, '每一步都要先让页面变一点');
  assert.equal(s.frames, 3);
  assert.deepEqual(backendCalls[backendCalls.length - 1], { op: 'shimmer', args: { ids: [3, 4, 5] } }, '三张都要交给宿主数（没给阈值就不带这个键）');
  await assert.rejects(() => zq.luma({ id: 999 }), /已经不在了/);
  await assert.rejects(() => zq.diff(a, { id: 999 }), /已经不在了/);
});

test('像素统计（宿主进程这头）：平均亮度、两张的差、一串画面里来回跳变的像素', () => {
  const img = (w, h, fill) => {
    const data = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) { const v = typeof fill === 'function' ? fill(i) : fill; data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255; }
    return { width: w, height: h, channels: 4, data };
  };
  assert.equal(pixelLuma(img(2, 2, 0)).mean, 0);
  assert.equal(pixelLuma(img(2, 2, 255)).mean, 255);
  const d = pixelDiff(img(2, 2, 0), img(2, 2, (i) => (i === 0 ? 255 : 0)));
  assert.equal(d.changed, 1);
  assert.equal(d.max, 255);
  assert.equal(d.share, 0.25);
  assert.throws(() => pixelDiff(img(2, 2, 0), img(3, 2, 0)), /尺寸不一样/);
  // 6 帧：第 0 个像素黑白来回跳，第 1 个像素单向变亮，其余不变
  const frames = [];
  for (let i = 0; i < 6; i++) frames.push(img(2, 2, (p) => (p === 0 ? (i % 2 ? 255 : 0) : p === 1 ? i * 20 : 100)));
  const s = pixelShimmer(frames);
  assert.equal(s.frames, 6);
  assert.equal(s.pixels, 4);
  assert.equal(s.flipped, 1);
  assert.equal(s.flipped3, 1);
  assert.equal(s.share, 0.25);
  assert.deepEqual(pixelShimmer([]), { frames: 0, pixels: 0, flipped: 0, flipped3: 0, share: 0 });
});

test('检查脚本的包装：返回值在页面里就序列化并限长；没 return / 抛错 / 不能写成 JSON 都说清楚', async () => {
  const run = async (script) => JSON.parse(await vm.runInNewContext(checkExpression(script), { setTimeout }));
  assert.deepEqual(await run('return { a: 1, b: [true, null, "x"] }'), { __zqValue: '{"a":1,"b":[true,null,"x"]}' });
  assert.deepEqual(await run('await new Promise((r) => setTimeout(r, 1)); return 42'), { __zqValue: '42' });
  assert.deepEqual(await run('return;'), { __zqUndefined: true });
  assert.deepEqual(await run('return () => 1;'), { __zqUndefined: true });
  const thrown = await run('throw new Error("boom")');
  assert.match(thrown.__zqError, /boom/);
  const circular = await run('const o = {}; o.self = o; return o;');
  assert.match(circular.__zqError, /不能写成 JSON/);
  const big = await run('return "x".repeat(300000)');
  assert.equal(big.__zqValue.length, 200000 + '…（共 300002 字，只给前面这些）'.length);
});

// ── 假 CDP：记下调用，按表达式回结果；能发事件（bindingCalled）、能收检查通道的回话 ──
function fakeSession(root, { script, dead = false, png = PNG, binding = false } = {}) {
  const calls = [];
  const listeners = {};
  const done = [];
  let killed = 0; let bound = false; let polls = 0;
  const cdp = {
    dead,
    async call(method, params = {}, ms) {
      calls.push({ method, params, ms });
      if (method === 'Runtime.addBinding') { bound = true; return {}; }
      if (method === 'Runtime.evaluate') {
        const expr = params.expression || '';
        if (expr.includes("getContext('webgl')")) return { result: { value: true } };
        if (expr === 'window.__zhiquProbeDone === true') { polls += 1; return { result: { value: polls >= 2 } }; }   // 第一次还没回包，第二次才回
        if (expr.startsWith('window.__zqDone(')) { done.push(expr); return { result: {} }; }
        if (expr === ZQ_SCRIPT) return { result: {} };
        if (expr.includes('__zhiquProbe')) return { result: { value: JSON.stringify({ errors: ['页面里报了一个错'], rejections: [], console: [] }) } };
        if (script instanceof Error) throw script;
        if (binding && bound) {
          // 页面里的 zq 依次喊五声：截一块、问亮度、比两张、数跳变、拿一个过期的句柄
          const asks = [
            { id: 1, op: 'grab', args: { x: 1, y: 1, w: 1, h: 1 } },
            { id: 2, op: 'luma', args: { id: 1 } },
            { id: 3, op: 'diff', args: { a: 1, b: 1 } },
            { id: 4, op: 'shimmer', args: { ids: [1] } },
            { id: 5, op: 'luma', args: { id: 99 } },
          ];
          for (const ask of asks) {
            cdp.emit('Runtime.bindingCalled', { name: '__zqCall', payload: JSON.stringify(ask) });
            for (let i = 0; i < 200 && done.length < ask.id; i++) await new Promise((r) => setImmediate(r));
          }
        }
        return script || { result: { value: JSON.stringify({ __zqValue: '{"ok":true}' }) } };
      }
      if (method === 'Page.captureScreenshot') return { data: png.toString('base64') };
      return {};
    },
    on(event, fn) { (listeners[event] ||= []).push(fn); return () => { listeners[event] = (listeners[event] || []).filter((f) => f !== fn); }; },
    emit(event, params) { for (const fn of [...(listeners[event] || [])]) fn(params); },
    async once() { return null; },
    close() {},
  };
  const session = new PreviewSession({
    chrome: '/x/chrome', root, glOrder: ['metal'],
    async startBrowser() { return { ws: 'ws://127.0.0.1/devtools/page/1', kill() { killed += 1; } }; },
    async connect() { return cdp; },
    sleep: async () => {},
  });
  return { session, calls, cdp, killed: () => killed, listeners, done: () => done, polls: () => polls };
}

test('check：等页面启动完、登记检查通道、注入 zq，再带着 awaitPromise 跑脚本；返回值、页面报错、截图一起带回来', async (t) => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const { session, calls } = fakeSession(root);
  t.after(() => session.close());   // 断言红了也要关掉静态服务，不然进程不退出
  const r = await session.check({ path: 'p.html', script: 'return 1' });
  assert.ok(!r.error, JSON.stringify(r));
  assert.deepEqual(r.value, { ok: true });
  assert.deepEqual(r.errors.errors, ['页面里报了一个错']);
  assert.equal(r.shot.base64, PNG.toString('base64'));
  assert.equal(r.renderer, '硬件渲染（metal）');
  const evals = calls.filter((c) => c.method === 'Runtime.evaluate').map((c) => c.params.expression);
  const ran = calls.find((c) => c.method === 'Runtime.evaluate' && c.params.awaitPromise);
  assert.ok(ran, '脚本没有带 awaitPromise 跑');
  assert.equal(ran.params.returnByValue, true);
  assert.match(ran.params.expression, /return 1/);
  assert.ok(evals.includes(ZQ_SCRIPT), '没有注入 zq');
  assert.ok(evals.indexOf(ZQ_SCRIPT) < evals.indexOf(ran.params.expression), 'zq 要在脚本之前注入');
  assert.ok(calls.some((c) => c.method === 'Runtime.addBinding' && c.params.name === '__zqCall'), '没有登记检查通道');
  assert.ok(calls.some((c) => c.method === 'Page.navigate'));
});

test('check：页面里的 zq 喊 grab，宿主截当前画面、按选择器裁好再回话；跑完不留监听和画面', async (t) => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const { session, calls, listeners, done, polls } = fakeSession(root, { binding: true });
  t.after(() => session.close());
  const r = await session.check({ path: 'p.html', script: 'return await zq.grab("#view")', screenshot: false });
  assert.ok(!r.error, JSON.stringify(r));
  const boot = calls.findIndex((c) => c.method === 'Runtime.evaluate' && c.params.expression === 'window.__zhiquProbeDone === true');
  const add = calls.findIndex((c) => c.method === 'Runtime.addBinding');
  const ran = calls.findIndex((c) => c.method === 'Runtime.evaluate' && c.params.awaitPromise);
  assert.ok(boot >= 0 && boot < add && add < ran, `顺序不对：等启动 ${boot}、登记通道 ${add}、跑脚本 ${ran}`);
  assert.ok(polls() >= 2, '探针还没回包就跑了脚本');
  assert.equal(done().length, 5, `五声都要回话：${done().join(' | ')}`);
  const said = done().map((expr) => { const m = /window\.__zqDone\(\d+, (".*")\)/.exec(expr); return m ? JSON.parse(JSON.parse(m[1])) : null; });
  assert.deepEqual(said[0], { value: { id: 1, w: 1, h: 1 } }, '要的是 1×1 那一块（整张是 2×2）');
  assert.deepEqual(said[1], { value: { w: 1, h: 1, mean: 200 } });
  assert.deepEqual(said[2], { value: { changed: 0, share: 0, mean: 0, max: 0 } });
  assert.deepEqual(said[3], { value: { frames: 1, pixels: 1, flipped: 0, flipped3: 0, share: 0 } });
  assert.match(said[4].error, /已经不在了/, '过期的句柄要照实报错');
  assert.ok(calls.some((c) => c.method === 'Page.captureScreenshot'), '回话前要截当前画面');
  assert.equal((listeners['Runtime.bindingCalled'] || []).length, 0, '跑完没有取消订阅');
  assert.equal(session.frames.size, 0, '跑完没有清掉截下的画面');
});

test('同一个浏览器里换视口：宽窗之后要窄窗，浏览器真的按窄窗来；尺寸没变不再发', async (t) => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const { session, calls } = fakeSession(root);
  t.after(() => session.close());
  await session.show({ path: 'p.html', width: 1440, height: 900 });
  await session.show({ path: 'p.html', width: 390, height: 844 });
  await session.show({ path: 'p.html', width: 390, height: 844 });
  const metrics = calls.filter((c) => c.method === 'Emulation.setDeviceMetricsOverride').map((c) => [c.params.width, c.params.height]);
  assert.deepEqual(metrics, [[1440, 900], [390, 844]]);
});

test('check：脚本出错 / 没 return / 没跑起来时，订阅和截下的画面也要收掉', async (t) => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  for (const script of [
    { result: { value: JSON.stringify({ __zqError: 'Error: boom' }) } },
    { result: { value: JSON.stringify({ __zqUndefined: true }) } },
    { exceptionDetails: { text: 'Uncaught', exception: { description: 'SyntaxError: x' } } },
  ]) {
    const s = fakeSession(root, { script });
    t.after(() => s.session.close());
    const r = await s.session.check({ path: 'p.html', script: 'return 1' });
    assert.ok(r.error, JSON.stringify(r));
    assert.equal((s.listeners['Runtime.bindingCalled'] || []).length, 0, `没取消订阅：${r.error}`);
    assert.equal(s.session.frames.size, 0, `没清画面：${r.error}`);
  }
});
test('check：不要截图就不截；脚本没跑起来 / 出错 / 没 return / 没给脚本，各说各的', async (t) => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const none = fakeSession(root);
  t.after(() => none.session.close());
  const a = await none.session.check({ path: 'p.html', script: 'return 1', screenshot: false });
  assert.equal(a.shot, null);
  assert.ok(!none.calls.some((c) => c.method === 'Page.captureScreenshot'));

  const bad = fakeSession(root, { script: { exceptionDetails: { text: 'Uncaught', exception: { description: 'SyntaxError: Unexpected token' } } } });
  t.after(() => bad.session.close());
  assert.match((await bad.session.check({ path: 'p.html', script: 'return' })).error, /检查脚本没跑起来.*SyntaxError/);

  const thrown = fakeSession(root, { script: { result: { value: JSON.stringify({ __zqError: 'Error: boom' }) } } });
  t.after(() => thrown.session.close());
  assert.match((await thrown.session.check({ path: 'p.html', script: 'throw 1' })).error, /检查脚本出错：Error: boom/);

  const nothing = fakeSession(root, { script: { result: { value: JSON.stringify({ __zqUndefined: true }) } } });
  t.after(() => nothing.session.close());
  assert.match((await nothing.session.check({ path: 'p.html', script: 'return' })).error, /没有 return/);

  const empty = fakeSession(root);
  assert.match((await empty.session.check({ path: 'p.html', script: '   ' })).error, /没有给检查脚本/);
});

test('check：脚本超时会被停下并说清楚；连接断了这一次作废、下一次重新起浏览器', async (t) => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const slow = fakeSession(root, { script: new Error('CDP Runtime.evaluate 超时') });
  t.after(() => slow.session.close());
  const over = await slow.session.check({ path: 'p.html', script: 'while (1) {}', timeoutMs: 15_000 });
  assert.match(over.error, /检查脚本超时（15 秒）/);
  assert.ok(slow.calls.some((c) => c.method === 'Runtime.terminateExecution'), '超时后没有把脚本停下来');

  // 第一次：连接断了（回包太大 / 浏览器崩了）
  let launches = 0;
  let cdp = null;
  const session = new PreviewSession({
    chrome: '/x/chrome', root, glOrder: ['metal'],
    async startBrowser() { launches += 1; return { ws: 'ws://127.0.0.1/devtools/page/1', kill() {} }; },
    async connect() { return cdp; },
    sleep: async () => {},
  });
  t.after(() => session.close());
  cdp = { dead: false, async call(method) { if (method === 'Page.navigate') { cdp.dead = true; throw new Error('帧太长'); } return {}; }, async once() { return null; }, close() {} };
  const dead = await session.check({ path: 'p.html', script: 'return 1' });
  assert.match(dead.error, /连接断了/);
  assert.equal(launches, 1);
  // 第二次：重新起了一个浏览器，检查照常
  const fresh = fakeSession(root);
  cdp = fresh.cdp;
  const again = await session.check({ path: 'p.html', script: 'return 1' });
  assert.deepEqual(again.value, { ok: true });
  assert.equal(launches, 2, '连接断了之后没有重新起浏览器');
  // 预览那条路也一样：会话当前这个连接断了 → 这一次作废；下一次重新起浏览器
  fresh.cdp.call = async (method) => { if (method === 'Page.navigate') { fresh.cdp.dead = true; throw new Error('帧太长'); } return {}; };
  assert.match((await session.show({ path: 'p.html' })).error, /连接断了/);
  assert.equal(launches, 2, '这一次不该重起（已经作废）');
  const fresh2 = fakeSession(root);
  cdp = fresh2.cdp;
  const shown = await session.show({ path: 'p.html' });
  assert.ok(shown.base64, JSON.stringify(shown));
  assert.equal(launches, 3, '连接断了之后预览没有重新起浏览器');
});

test('本地工具：check_page 的结果长什么样、截图存进 .zhiqu/shots；系统 WebKit 不支持脚本', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const local = new LocalTools({ root });
  local.chrome = path.join(root, 'zhiqu-webkit-shot');
  assert.match((await local.checkPage({ path: 'p.html', script: 'return 1' })).error, /不支持可编程检查/);

  local.chrome = '/x/chrome';
  const seen = [];
  local.previewSession = {
    async check(opts) {
      seen.push(opts);
      return { value: { overlap: false, views: ['外观', '入口', '中庭'] }, errors: { errors: [], rejections: [], console: [] },
        renderer: '硬件渲染（metal）', width: 1200, height: 900,
        shot: opts.screenshot ? { mediaType: 'image/png', base64: PNG.toString('base64'), bytes: PNG.length, width: 1200, height: 900 } : null };
    },
  };
  const r = await local.checkPage({ path: 'p.html', script: 'return 1', timeout_seconds: 30 });
  assert.ok(!r.error, JSON.stringify(r));
  assert.match(r.content, /检查脚本跑完了（1200×900/);
  assert.match(r.content, /"overlap": false/);
  assert.match(r.content, /页面报错：没有/);
  assert.match(r.content, /- 渲染：硬件渲染（metal）/);
  const saved = /截图存在 (\.zhiqu\/shots\/shot-[\d-]+\.png)/.exec(r.content);
  assert.ok(saved, r.content);
  assert.ok(fs.existsSync(path.join(root, saved[1])));
  assert.deepEqual(fs.readFileSync(path.join(root, saved[1])), PNG);
  assert.ok(local.takePendingImage(), '截图没有挂上');
  assert.equal(seen[0].timeoutMs, 30_000);
  assert.equal(seen[0].screenshot, true);

  const quiet = await local.checkPage({ path: 'p.html', script: 'return 1', screenshot: false });
  assert.doesNotMatch(quiet.content, /截图存在/);
  assert.equal(local.takePendingImage(), null, '不要截图却挂了图');
  assert.match((await local.checkPage({ path: 'p.html', script: '  ' })).error, /没有给检查脚本/);
  assert.match((await local.checkPage({ path: 'http://evil.test/', script: 'return 1' })).error, /不打开别的网址/);
});

test('preview_page 的截图也存进 .zhiqu/shots（Chrome 和一次性两条分支都存）', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const local = new LocalTools({ root });
  local.chrome = '/x/chrome';
  local.previewSession = {
    async show() {
      return { mediaType: 'image/png', base64: PNG.toString('base64'), bytes: PNG.length, width: 1200, height: 900,
        page: '页面情况：\n- 亮度格（8×8）', delta: null, frames: 1, renderer: '硬件渲染（metal）' };
    },
  };
  const a = await local.previewPage({ path: 'p.html' });
  assert.ok(!a.error, JSON.stringify(a));
  const sa = /截图存在 (\.zhiqu\/shots\/shot-[\d-]+\.png)/.exec(a.content);
  assert.ok(sa, a.content);
  assert.deepEqual(fs.readFileSync(path.join(root, sa[1])), PNG);
  // 一次性那条（系统 WebKit 助手）：假的助手把图写出来
  const helper = path.join(root, 'zhiqu-webkit-shot');
  fs.writeFileSync(helper, `#!/usr/bin/env node
import fs from 'node:fs';
const [url, out] = process.argv.slice(2);
const res = await fetch(url);
if (!res.ok) process.exit(3);
fs.writeFileSync(out, Buffer.from('${PNG.toString('base64')}', 'base64'));
`);
  fs.chmodSync(helper, 0o755);
  local.previewSession = null;
  local.chrome = helper;
  const b = await local.previewPage({ path: 'p.html' });
  assert.ok(!b.error, JSON.stringify(b));
  const sb = /截图存在 (\.zhiqu\/shots\/shot-[\d-]+\.png)/.exec(b.content);
  assert.ok(sb, b.content);
  assert.notEqual(sb[1], sa[1]);
  assert.deepEqual(fs.readFileSync(path.join(root, sb[1])), PNG);
});

test('view_shot：按区域裁剪、放大；只认 .zhiqu/shots 里的普通 PNG', () => {
  const root = tmpdir();
  const local = new LocalTools({ root });
  const data = Buffer.alloc(8 * 8 * 4);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const o = (y * 8 + x) * 4; data[o] = x * 30; data[o + 1] = y * 30; data[o + 2] = 7; data[o + 3] = 255; }
  const file = local.saveShot(encodePng({ width: 8, height: 8, channels: 4, data }));
  assert.match(file, /^\.zhiqu\/shots\/shot-[\d-]+\.png$/);
  const part = local.viewShot({ file, x: 2, y: 3, w: 3, h: 2, scale: 2 });
  assert.ok(!part.error, JSON.stringify(part));
  assert.match(part.content, /\(2, 3\) 起 3×2 这一块，放大 2 倍/);
  const img = local.takePendingImage();
  const got = decodePng(Buffer.from(img.base64, 'base64'));
  assert.equal(got.width, 6);
  assert.equal(got.height, 4);
  assert.deepEqual([got.data[0], got.data[1], got.data[2]], [60, 90, 7], '左上角应是原图 (2,3) 那个像素');
  assert.deepEqual([got.data[(3 * 6 + 5) * 4], got.data[(3 * 6 + 5) * 4 + 1]], [120, 120], '右下角应是原图 (4,4) 那个像素');
  // 不给区域：整张，自动放大到长边约 900（8 像素 → 4 倍封顶）
  assert.match(local.viewShot({ file }).content, /8×8 这一块，放大 4 倍/);
  // 出界的框按图边收
  assert.match(local.viewShot({ file, x: 6, y: 6, w: 99, h: 99, scale: 1 }).content, /\(6, 6\) 起 2×2/);
  // 只认 .zhiqu/shots 里的普通 PNG
  assert.match(local.viewShot({ file: '../x.png' }).error, /只能看/);
  assert.match(local.viewShot({ file: '.zhiqu/shots/../../x.png' }).error, /只能看/);
  assert.match(local.viewShot({ file: path.join(root, file) }).error, /只能看/);
  assert.match(local.viewShot({ file: '.zhiqu/shots/shot-000.png' }).error, /找不到/);
  fs.writeFileSync(path.join(root, SHOTS_DIR, 'shot-99999999-999999-001.png'), Buffer.from('not a png'));
  assert.match(local.viewShot({ file: '.zhiqu/shots/shot-99999999-999999-001.png' }).error, /认不了/);
  fs.symlinkSync(path.join(root, 'outside.png'), path.join(root, SHOTS_DIR, 'shot-99999999-999998-001.png'));
  assert.match(local.viewShot({ file: '.zhiqu/shots/shot-99999999-999998-001.png' }).error, /不是普通文件/);
});

test('截图存盘：总量超了就删最旧的；草稿模式不落盘', () => {
  const root = tmpdir();
  const local = new LocalTools({ root });
  const big = Buffer.alloc(300_000, 1);
  const names = [];
  for (let i = 0; i < 4; i++) { names.push(local.saveShot(big)); fs.utimesSync(path.join(root, names[i]), new Date(1_700_000_000_000 + i * 1000), new Date(1_700_000_000_000 + i * 1000)); }
  assert.equal(new Set(names).size, 4, '同一秒里存两张不能重名');
  pruneShots(path.join(root, SHOTS_DIR), 700_000);
  const left = fs.readdirSync(path.join(root, SHOTS_DIR)).sort();
  assert.equal(left.length, 2, '4×300KB、上限 700KB：只该剩最新的两张');
  assert.deepEqual(left, names.slice(2).map((n) => path.basename(n)).sort());
  local.overlay = new Map();
  assert.equal(local.saveShot(big), null, '草稿模式不该往工作区里写截图');
  assert.equal(fs.readdirSync(path.join(root, SHOTS_DIR)).length, 2);
});

test('PNG：编码解码对得上；裁剪和放大是最近邻；认不了的格式返回 null', () => {
  const data = Buffer.alloc(5 * 4 * 3);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37) & 255;
  const rgb = encodePng({ width: 5, height: 4, channels: 3, data });
  const back = decodePng(rgb);
  assert.deepEqual([back.width, back.height, back.channels], [5, 4, 3]);
  assert.deepEqual(back.data, data);
  const rgba = encodePng({ width: 5, height: 4, channels: 4, data: Buffer.alloc(80, 9) });
  assert.equal(decodePng(rgba).channels, 4);
  assert.throws(() => encodePng({ width: 5, height: 4, channels: 3, data: Buffer.alloc(10) }), /对不上/);
  assert.equal(decodePng(Buffer.from('not a png')), null);
  assert.equal(cropPng(Buffer.from('not a png'), {}), null);
  // 16 位的 PNG 认不了
  const deep = Buffer.from(rgb);
  deep[24] = 16;   // IHDR 的位深
  assert.equal(decodePng(deep), null);
});

test('循环：模型调 check_page 和 view_shot，工具结果进消息，带图的消息前面是对应的那句说明', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const local = new LocalTools({ root });
  local.chrome = '/x/chrome';
  local.closePreview = async () => {};
  const saved = local.saveShot(PNG);
  local.previewSession = {
    async check() {
      return { value: { ok: 1 }, errors: {}, renderer: '硬件渲染（metal）', width: 1200, height: 900,
        shot: { mediaType: 'image/png', base64: PNG.toString('base64'), bytes: PNG.length, width: 1200, height: 900 } };
    },
  };
  const store = new SessionStore(root);
  const ctx = {
    ui: fakeUi([]),
    api: fakeApi([
      { calls: [{ name: 'check_page', args: { path: 'p.html', script: 'return 1' } }] },
      { calls: [{ name: 'view_shot', args: { file: saved } }] },
      { text: '好了' },
    ]),
    root, mode: 'auto', maxRounds: 6, local, store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: '假模型', effectiveContextWindow: 64_000 },
  };
  await runTurn(ctx, '检查一下');
  const tools = ctx.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  assert.equal(tools.length, 2, JSON.stringify(tools));
  assert.match(tools[0], /检查脚本跑完了/);
  assert.match(tools[1], /这一块/);
  const images = ctx.messages.filter((m) => m.role === 'user' && Array.isArray(m.content));
  assert.equal(images.length, 2);
  assert.match(images[0].content[0].text, /检查脚本跑完时的画面/);
  assert.match(images[0].content[1].image_url.url, /^data:image\/png;base64,/);
  assert.match(images[1].content[0].text, /view_shot 要看的那块区域/);
});

test('CDP 连接（真套接字）：帧太大或对端关掉之后 dead 为真，后面的调用立刻失败；事件能订阅', async () => {
  const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    let buf = Buffer.alloc(0); let open = false;
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!open) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const key = /Sec-WebSocket-Key:\s*(\S+)/i.exec(buf.subarray(0, end).toString('latin1'))[1];
        sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(key + GUID).digest('base64')}\r\n\r\n`);
        buf = buf.subarray(end + 4); open = true;
      }
      const decoded = decodeFrames(buf); buf = Buffer.from(decoded.rest);
      for (const frame of decoded.frames) {
        const msg = JSON.parse(frame.data.toString('utf8'));
        if (msg.method === 'Page.enable') {
          sock.write(encodeServerText(JSON.stringify({ id: msg.id, result: {} })));
          sock.write(encodeServerText(JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: 'x', payload: '{}' } })));
        } else if (msg.method === 'Page.close') sock.write(Buffer.from([0x81, 127, 0, 0, 0, 0, 0, 0xb7, 0x1b, 1]));   // 12,000,001 字节的帧头：太大
        else if (msg.method === 'Page.crash') sock.destroy();
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const cdp = await connectCdp(`ws://127.0.0.1:${port}/devtools/page/1`);
    assert.equal(cdp.dead, false);
    const events = [];
    const off = cdp.on('Runtime.bindingCalled', (p) => events.push(p));
    await cdp.call('Page.enable');
    assert.equal(cdp.dead, false, '正常应答不该算断开');
    for (let i = 0; i < 40 && !events.length; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(events.length, 1, '事件没有送到订阅者');
    assert.equal(events[0].name, 'x');
    off();
    await assert.rejects(() => cdp.call('Page.close'), /帧太长/);
    assert.equal(cdp.dead, true, '帧太大之后连接已经断了');
    await assert.rejects(() => cdp.call('Page.enable'), /已经断了/);
    const again = await connectCdp(`ws://127.0.0.1:${port}/devtools/page/2`);
    await assert.rejects(() => again.call('Page.crash'), /已关闭/);
    assert.equal(again.dead, true, '对端关掉之后连接已经断了');
  } finally {
    for (const s of sockets) s.destroy();
    server.close();
  }
});

test('两个工具的定义和下发：名字、必填项；有浏览器且不是 plan 档才给', () => {
  const check = checkSchema().function;
  assert.equal(check.name, 'check_page');
  assert.deepEqual(check.parameters.required, ['path', 'script']);
  assert.match(check.description, /zq\.shimmer/);
  assert.match(check.description, /isTrusted 为 false/);
  const view = viewShotSchema().function;
  assert.equal(view.name, 'view_shot');
  assert.deepEqual(view.parameters.required, ['file']);

  const root = tmpdir();
  const store = new SessionStore(root);
  const local = new LocalTools({ root });
  const names = (mode, chrome) => {
    local.chrome = chrome;
    return toolset({ mode, local, store, session: store.create(), messages: [], remoteTools: [], skills: [] }).map((t) => t.schema.function.name);
  };
  const all = names('auto', '/x/chrome');
  for (const n of ['preview_page', 'check_page', 'view_shot']) assert.ok(all.includes(n), `auto 档有浏览器时该给 ${n}`);
  const plan = names('plan', '/x/chrome');
  for (const n of ['preview_page', 'check_page', 'view_shot']) assert.ok(!plan.includes(n), `plan 档不该给 ${n}`);
  const none = names('auto', null);
  for (const n of ['preview_page', 'check_page', 'view_shot']) assert.ok(!none.includes(n), `没有浏览器不该给 ${n}`);
});
