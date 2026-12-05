/* Run the shipped browser adapter, with no network or real browser storage. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const source = fs.readFileSync(process.argv[2], 'utf8');
const shell = fs.readFileSync(process.argv[3], 'utf8');
let checks = 0;
const settle = () => new Promise(resolve => setImmediate(resolve));

function context(options = {}) {
  const storage = options.storage || new Map();
  const events = new Map(), requests = [];
  const document = {
    visibilityState: options.hidden ? 'hidden' : 'visible', prerendering: !!options.prerendering,
    addEventListener(name, fn) { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); },
    removeEventListener(name, fn) { events.get(name)?.delete(fn); }
  };
  Object.defineProperty(document, 'title', { get() { throw Error('analytics must not read a private title'); } });
  const c = {
    location: { origin: 'https://zhiqustudy.com', pathname: '/ai-assistant.html',
      search: '?ask=PRIVATE_MESSAGE&token=PRIVATE_TOKEN', hash: '#settings/cli?harness=PRIVATE_CODE', ...options.location },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36', ...options.navigator },
    localStorage: {
      getItem(key) {
        if (options.storageFails) throw Error('blocked');
        assert.ok(['zq.analytics.clientId', 'zq.analytics.disabled'].includes(key), 'only analytics keys may be read');
        return storage.get(key) ?? null;
      },
      setItem(key, value) {
        if (options.writeFails) throw Error('quota');
        if (!options.writeIgnored) storage.set(key, value);
      }
    },
    document, crypto: options.crypto === false ? null : webcrypto, Uint8Array,
    fetch(url, opts) {
      requests.push({ url, opts });
      if (options.fetchThrows) throw Error('blocked');
      return options.fetchRejects ? Promise.reject(Error('offline')) : Promise.resolve({ ok: false, status: 503 });
    }
  };
  c.window = c; c.self = c; c.top = options.iframe ? {} : c;
  if (options.desktop) c.webkit = { messageHandlers: { zqNotify: {} } };
  if (options.disabled) c.__ZQ_DISABLE_ANALYTICS__ = true;
  vm.createContext(c);
  return {
    c, storage, requests, run() {
      // 只去掉 ES 模块导出关键字；仍执行发布的完整函数。真实 import 接线另由浏览器验收。
      vm.runInContext(source.replace(/^export function /m, 'function '), c);
      c.bootVisitorAnalytics();
    },
    fire(name) { for (const fn of [...events.get(name) || []]) fn(); }
  };
}
async function test(name, fn) { await fn(); checks++; console.log('PASS ' + name); }

(async () => {
  await test('fixed anonymous payload, omitted credentials and referrer, one pageview despite repeated loads', async () => {
    const e = context(); e.run(); await settle();
    for (let i = 0; i < 100; i++) { e.run(); e.fire('visibilitychange'); }
    await settle();
    assert.equal(e.requests.length, 1);
    const { url, opts } = e.requests[0], body = JSON.parse(opts.body);
    assert.equal(url, '/_pinglet/ping');
    assert.deepEqual(Object.keys(body).sort(), ['ci', 'clientId', 'event', 'nodeVersion', 'pkg', 'pkgVersion', 'platform']);
    assert.deepEqual({ ...body, clientId: 'ID' }, { pkg: 'zhiqu-web', pkgVersion: '1', event: 'pageview', clientId: 'ID', nodeVersion: '', platform: 'web', ci: false });
    assert.match(body.clientId, /^[a-f0-9]{64}$/);
    assert.equal(opts.credentials, 'omit'); assert.equal(opts.referrerPolicy, 'no-referrer');
    // Safari / WebKit 的 mode:'same-origin' + referrerPolicy:'no-referrer' 组合会把 Origin 发成 "null"（真机抓包），
    // 所以不能写 mode（同源 URL 默认就只在同源发；Cookie 仍由 credentials:'omit' 不带）。
    assert.equal(opts.mode, undefined, 'Safari 会把 Origin 发成 null'); assert.equal(opts.keepalive, true); assert.equal(opts.method, 'POST');
    assert.deepEqual(Object.keys(opts.headers), ['Content-Type']);
    assert.ok(!JSON.stringify(e.requests).includes('PRIVATE_'));
  });
  await test('refresh and other pages reuse ID, another browser gets another ID', async () => {
    const first = context(); first.run(); await settle();
    const next = context({ storage: first.storage, location: { pathname: '/tasks.html' } }); next.run();
    const other = context(); other.run(); await settle();
    assert.equal(JSON.parse(first.requests[0].opts.body).clientId, JSON.parse(next.requests[0].opts.body).clientId);
    assert.notEqual(JSON.parse(first.requests[0].opts.body).clientId, JSON.parse(other.requests[0].opts.body).clientId);
  });
  await test('hidden or prerendered pages wait until visible, then report only once', async () => {
    for (const options of [{ hidden: true }, { prerendering: true }]) {
      const e = context(options); e.run(); await settle(); assert.equal(e.requests.length, 0);
      e.c.document.visibilityState = 'visible'; e.c.document.prerendering = false;
      e.fire(options.hidden ? 'visibilitychange' : 'prerenderingchange'); await settle();
      assert.equal(e.requests.length, 1);
      for (let i = 0; i < 100; i++) e.fire('visibilitychange');
      await settle(); assert.equal(e.requests.length, 1);
    }
  });
  await test('development, noncanonical origins, frames, desktop and nonpublic pages are excluded', async () => {
    const cases = [
      { location: { origin: 'http://localhost:8080' } }, { location: { origin: 'https://www.zhiqustudy.com' } },
      { location: { origin: 'https://zhiqustudy.com:8443' } }, { iframe: true }, { desktop: true },
      ...['/admin.html', '/account-admin.html', '/feedback-admin.html', '/shared-plan-admin.html', '/mini.html', '/profile.html', '/achievement.html', '/unknown.html'].map(pathname => ({ location: { pathname } }))
    ];
    for (const item of cases) { const e = context(item); e.run(); await settle(); assert.equal(e.requests.length, 0, JSON.stringify(item)); }
  });
  await test('webdriver, known robots, test marker, DNT and GPC are excluded', async () => {
    const cases = [{ disabled: true }, { navigator: { webdriver: true } }, { navigator: { globalPrivacyControl: true } },
      { navigator: { doNotTrack: '1' } }, { navigator: { doNotTrack: 'yes' } }, { navigator: { msDoNotTrack: '1' } },
      ...['Googlebot', 'Bingbot', 'HeadlessChrome/130.0', 'Lighthouse', 'crawler', 'curl/8.0'].map(userAgent => ({ navigator: { userAgent } }))];
    for (const item of cases) { const e = context(item); e.run(); await settle(); assert.equal(e.requests.length, 0, JSON.stringify(item)); }
  });
  await test('browser opt-out is respected, including while a hidden tab waits', async () => {
    const storage = new Map([['zq.analytics.disabled', '1']]);
    const e = context({ storage }); e.run(); await settle(); assert.equal(e.requests.length, 0);
    const hidden = context({ hidden: true }); hidden.run(); hidden.storage.set('zq.analytics.disabled', '1');
    hidden.c.document.visibilityState = 'visible'; hidden.fire('visibilitychange'); await settle(); assert.equal(hidden.requests.length, 0);
  });
  await test('blocked or full storage and missing crypto do not invent fresh visitors', async () => {
    for (const item of [{ storageFails: true }, { writeFails: true }, { writeIgnored: true }, { crypto: false }]) {
      const e = context(item); e.run(); await settle(); assert.equal(e.requests.length, 0, JSON.stringify(item));
    }
    const bad = context({ storage: new Map([['zq.analytics.clientId', 'PRIVATE_TOKEN']]) }); bad.run(); await settle();
    assert.match(JSON.parse(bad.requests[0].opts.body).clientId, /^[a-f0-9]{64}$/);
  });
  await test('Web Locks serializes concurrent first tabs sharing empty storage', async () => {
    let queue = Promise.resolve(), locks = 0;
    const request = (name, fn) => { assert.equal(name, 'zq-visitor-id'); locks++; const result = queue.then(fn); queue = result.catch(() => {}); return result; };
    const storage = new Map(), tabs = Array.from({ length: 20 }, () => context({ storage, navigator: { locks: { request } } }));
    tabs.forEach(e => e.run()); await settle();
    assert.equal(locks, 20); assert.equal(tabs.reduce((n, e) => n + e.requests.length, 0), 20);
    assert.equal(new Set(tabs.map(e => JSON.parse(e.requests[0].opts.body).clientId)).size, 1);
  });
  await test('network failures are silent with no retry or page impact', async () => {
    for (const options of [{ fetchRejects: true }, { fetchThrows: true }, {}]) {
      const e = context(options); e.run(); await settle(); await settle(); assert.equal(e.requests.length, 1);
    }
  });
  await test('shell loads adapter once with its own cache token, outside business reload', async () => {
    const start = shell.indexOf('  function loadVisitorAnalytics() {'), end = shell.indexOf('\n  }', start) + 4;
    assert.ok(start > 0 && end > start);
    const added = [], c = { location: { origin: 'https://zhiqustudy.com' }, desktopBridge: () => null,
      SELF_SRC: 'https://zhiqustudy.com/assets/zhiqu-api.js?v=example-cache', URL,
      loadAnalyticsModule: src => { added.push(src); return Promise.resolve({ bootVisitorAnalytics: () => {} }); } };
    c.window = c; c.top = c; c.self = c; vm.createContext(c);
    vm.runInContext(shell.slice(start, end).replace('import(src.href)', 'loadAnalyticsModule(src.href)'), c);
    for (let i = 0; i < 100; i++) c.loadVisitorAnalytics();
    await settle();
    assert.equal(added.length, 1); assert.equal(added[0], 'https://zhiqustudy.com/assets/zhiqu-analytics.js?v=example-cache');
    assert.match(shell, /\n  loadVisitorAnalytics\(\);\n  if \(document.readyState/);
  });
  console.log(`ALL-GREEN: ${checks} visitor analytics behavior groups`);
})().catch(error => { console.error(error); process.exitCode = 1; });
