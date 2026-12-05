// 用真实Caddy解释发布配置；上游用故意宽松的HTTP替身，避免wrapper替代理规则挡住错误造成假绿。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
test('真实Caddy仅放行同源POST，隔离管理路径、限制2KB、去敏感头并覆盖伪造XFF', async t => {
  assert.ok(process.env.CADDY_BIN, '设CADDY_BIN指向实际Caddy二进制；这条测试不能静默跳过');
  const dir = await mkdtemp(join(tmpdir(), 'zhiqu-pinglet-proxy-'));
  const received = [];
  const collector = createServer(async (req, res) => {
    let body = '';
    try { for await (const chunk of req) body += chunk; }
    catch { res.destroy(); return; } // Caddy发现超限后中止上游请求，不能把未读完的请求算作已接收。
    received.push({ path: req.url, headers: req.headers, body });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end('{"ok":true}');
  });
  const app = createServer((_req, res) => { res.writeHead(200); res.end('main application'); });
  const portProbe = createServer(); await listen(portProbe); const port = portProbe.address().port; await close(portProbe);
  await listen(collector); await listen(app);
  let child;
  t.after(async () => {
    if (child && child.exitCode == null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); });
    await close(collector); await close(app); await rm(dir, { recursive: true, force: true });
  });
  const source = await readFile(process.env.PINGLET_CADDYFILE || new URL('../../Caddyfile', import.meta.url), 'utf8');
  const start = source.indexOf('zhiqustudy.com {'); assert.ok(start > 0, '没有找到真实站点块');
  let depth = 1, end = source.indexOf('{', start) + 1; const begin = end;
  for (; end < source.length && depth; end++) { if (source[end] === '{') depth++; if (source[end] === '}') depth--; }
  assert.equal(depth, 0);
  const body = source.slice(begin, end - 1).replaceAll('127.0.0.1:3456', '127.0.0.1:' + collector.address().port).replaceAll('127.0.0.1:8080', '127.0.0.1:' + app.address().port);
  const config = join(dir, 'Caddyfile'); await writeFile(config, `{\nadmin off\nauto_https off\n}\nhttp://127.0.0.1:${port} {${body}\n}\n`);
  child = spawn(process.env.CADDY_BIN, ['run', '--config', config, '--adapter', 'caddyfile'], { env: { ...process.env, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', s => { log = (log + s).slice(-5000); }); child.stderr.on('data', s => { log = (log + s).slice(-5000); });
  const base = 'http://127.0.0.1:' + port;
  let ready = false;
  for (let i = 0; i < 150; i++) { try { await fetch(base + '/'); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 20)); } }
  assert.ok(ready, log);
  assert.equal(await (await fetch(base + '/api/health')).text(), 'main application');
  for (const path of ['/stats', '/auth/login', '/auth/check', '/packages', '/health', '/ping']) assert.equal((await fetch(base + '/_pinglet' + path)).status, 404, path);
  const payload = JSON.stringify({ pkg: 'zhiqu-web', pkgVersion: '1', event: 'pageview', clientId: 'a'.repeat(64), nodeVersion: '', platform: 'web', ci: false });
  const headers = { Origin: 'https://zhiqustudy.com', 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
  for (const value of [{}, { ...headers, Origin: 'https://evil.example' }, { ...headers, 'Sec-Fetch-Site': 'cross-site' },
    { ...headers, 'Sec-Fetch-Site': 'same-site' }]) {
    assert.equal((await fetch(base + '/_pinglet/ping', { method: 'POST', headers: value, body: payload })).status, 403);
  }
  // Safari 不发 Sec-Fetch-Site（第二百六十三轮）：只要 Origin 是本站就必须放行，否则 Safari / iOS 访客全被 403。
  const safari = { Origin: 'https://zhiqustudy.com', 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + '/_pinglet/ping', { method: 'POST', headers: safari, body: payload })).status, 200, 'Safari 不发 Sec-Fetch-Site 时被 403');
  assert.equal(received.length, 1, 'Safari 的请求没有转给适配服务');
  assert.equal(received[0].path, '/ping');
  received.length = 0;
  // Caddy 2.6.2（服务器上的版本）中止超限上游时回 502，新版本回 413 —— 都算拒绝，不能当 200 放过去。
  const tooLarge = (await fetch(base + '/_pinglet/ping', { method: 'POST', headers, body: payload + ' '.repeat(2049) })).status;
  assert.ok([413, 502].includes(tooLarge), '超限请求没有被拒：' + tooLarge);
  assert.equal(received.length, 0, '拒绝的请求已经到达了宽松上游');
  const boundary = payload + ' '.repeat(2048 - Buffer.byteLength(payload));
  assert.equal((await fetch(base + '/_pinglet/ping', { method: 'POST', headers, body: boundary })).status, 200, '2KB边界必须和适配服务一样按2048字节');
  received.length = 0;
  const response = await fetch(base + '/_pinglet/ping', { method: 'POST', body: payload, headers: { ...headers, Cookie: 'test-cookie', Authorization: 'Bearer test-only', Referer: 'https://zhiqustudy.com/private?token=test', 'X-Pinglet-Token': 'test-only', 'X-Forwarded-For': '198.51.100.99' } });
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(received.length, 1); assert.equal(received[0].path, '/ping'); assert.equal(received[0].body, payload);
  for (const header of ['cookie', 'authorization', 'referer', 'x-pinglet-token']) assert.equal(received[0].headers[header], undefined, header);
  assert.equal(received[0].headers['x-forwarded-for'], '127.0.0.1');
});
