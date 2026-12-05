import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { createWebAnalyticsServer } = await import(process.env.PINGLET_SERVER_MODULE || new URL('../server.mjs', import.meta.url));

const password = 'test-only-password-with-at-least-32-characters';
const headers = { 'Content-Type': 'application/json', Origin: 'https://zhiqustudy.com', 'Sec-Fetch-Site': 'same-origin' };
const valid = { pkg: 'zhiqu-web', pkgVersion: '1', event: 'pageview', clientId: 'ab'.repeat(32), nodeVersion: '', platform: 'web', ci: false };
const auth = { Authorization: `Basic ${Buffer.from('admin:' + password).toString('base64')}` };
async function fixture(t, dataDir) {
  dataDir ||= await mkdtemp(join(tmpdir(), 'zhiqu-pinglet-'));
  const server = createWebAnalyticsServer({ dataDir, adminPassword: password });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const close = () => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
  t.after(async () => { if (server.listening) await close(); await rm(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, dataDir, close, ping: (body = valid, extra = headers) => fetch(base + '/ping', { method: 'POST', headers: extra, body: typeof body === 'string' ? body : JSON.stringify(body) }), stats: () => fetch(base + '/stats?pkg=zhiqu-web', { headers: auth }) };
}

test('合法网页事件落盘；累计UV按浏览器去重，管理统计必须认证且没有SDK自报', async t => {
  const f = await fixture(t);
  assert.equal(f.server.address().address, '127.0.0.1');
  assert.equal((await fetch(f.base + '/stats?pkg=zhiqu-web')).status, 401);
  for (let i = 0; i < 2; i++) {
    const result = await f.ping(); assert.equal(result.status, 200); assert.deepEqual(await result.json(), { ok: true });
  }
  const stats = await f.stats(); assert.equal(stats.status, 200);
  const json = await stats.json();
  assert.equal(json.totalPings, 2); assert.equal(json.uniqueUsers, 1);
  assert.deepEqual(json.events, { pageview: 2 }); assert.deepEqual(json.platforms, { web: 2 });
  const packages = await fetch(f.base + '/packages', { headers: auth }); assert.equal(packages.status, 200);
  assert.deepEqual((await packages.json()).packages, ['zhiqu-web']);
  const rows = (await readFile(join(f.dataDir, 'zhiqu-web.ndjson'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 2); assert.ok(rows.every(row => row.clientId === valid.clientId && !('properties' in row)));
});

test('来源缺失/跨站被403拦下，固定字段以外的输入在写入前400拒绝', async t => {
  const f = await fixture(t);
  for (const originHeaders of [{}, { ...headers, Origin: 'https://evil.example' }, { ...headers, 'Sec-Fetch-Site': 'cross-site' },
    { ...headers, 'Sec-Fetch-Site': 'same-site' }]) {
    assert.equal((await f.ping(valid, originHeaders)).status, 403);
  }

  for (const input of [{ ...valid, pkg: 'other' }, { ...valid, pkgVersion: '2' }, { ...valid, event: 'other' }, { ...valid, clientId: 'not-an-id' }, { ...valid, ci: true }, { ...valid, nodeVersion: 'v26' }, { ...valid, platform: 'darwin' }, { ...valid, properties: { path: '/private' } }, { ...valid, url: 'https://example/private' }]) {
    assert.equal((await f.ping(input)).status, 400, JSON.stringify(input));
  }
  assert.equal((await f.ping('null')).status, 400);
  assert.equal((await f.ping('{bad')).status, 400);
  const response = await f.stats(); assert.equal(response.status, 200); assert.equal((await response.json()).totalPings, 0);
  assert.deepEqual((await readdir(f.dataDir)).filter(name => name.endsWith('.ndjson')), []);
});

test('Safari 不发 Sec-Fetch-Site 时照收（Origin 必须是本站）', async t => {
  const f = await fixture(t);
  // Safari 桌面 / iOS 上所有浏览器都不发 Sec-Fetch-Site：只带本站 Origin 必须 200，否则这些访客永远 403。
  const safari = { 'Content-Type': 'application/json', Origin: 'https://zhiqustudy.com' };
  assert.equal((await f.ping(valid, safari)).status, 200, 'Safari 不发 Sec-Fetch-Site 时被 403');
  assert.equal((await (await f.stats()).json()).totalPings, 1);
});

test('2KB按字节限制，边界内仍可正常接收，超出413且不会写入', async t => {
  const f = await fixture(t);
  const json = JSON.stringify(valid); const atLimit = json + ' '.repeat(2048 - Buffer.byteLength(json));
  assert.equal((await f.ping(atLimit)).status, 200);
  assert.equal((await f.ping(atLimit + ' ')).status, 413);
  assert.equal((await (await f.stats()).json()).totalPings, 1);
});

test('重启复用数据目录与管理会话；服务不会自动写入自己的使用事件', async t => {
  const f = await fixture(t);
  assert.deepEqual((await readdir(f.dataDir)).filter(name => name.endsWith('.ndjson')), []);
  assert.equal((await f.ping()).status, 200);
  const login = await fetch(f.base + '/auth/login', { method: 'POST', headers: auth }); assert.equal(login.status, 200);
  const session = await login.json(); assert.ok(session.token);
  await f.close();
  const again = await fixture(t, f.dataDir);
  const response = await fetch(again.base + '/stats?pkg=zhiqu-web', { headers: { Authorization: 'Bearer ' + session.token } });
  assert.equal(response.status, 200); assert.equal((await response.json()).totalPings, 1);
  assert.equal((await fetch(again.base + '/health')).status, 200);
});

test('缺少管理密码时启动失败，不能让上游默认开放统计', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'zhiqu-pinglet-no-password-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  assert.throws(() => createWebAnalyticsServer({ dataDir, adminPassword: '' }), /password|密码/i);
});
