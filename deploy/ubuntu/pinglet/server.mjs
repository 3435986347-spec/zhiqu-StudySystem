// 上游没有监听地址参数，startPingletServer 还会自报使用事件；这里仅复用它的存储和管理接口。
import { createPingletServer } from '@black-knight.dev/pinglet/server';
import { PassThrough } from 'node:stream';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = JSON.parse(readFileSync(new URL('./node_modules/@black-knight.dev/pinglet/package.json', import.meta.url), 'utf8'));
if (upstream.version !== '0.2.2') throw new Error('Pinglet dependency must be exactly 0.2.2');
const fields = ['pkg', 'pkgVersion', 'event', 'clientId', 'nodeVersion', 'platform', 'ci'];
const LIMIT = 2048;
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function validPayload(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key))
    && value.pkg === 'zhiqu-web' && value.pkgVersion === '1' && value.event === 'pageview'
    && typeof value.clientId === 'string' && /^[a-f0-9]{64}$/i.test(value.clientId)
    && value.nodeVersion === '' && value.platform === 'web' && value.ci === false;
}
function body(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let large = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > LIMIT) { large = true; chunks.length = 0; reject(Object.assign(new Error('Too large'), { status: 413 })); }
      else if (!large) chunks.push(chunk);
    });
    req.on('end', () => { if (!large) resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

export function createWebAnalyticsServer({ dataDir = process.env.PINGLET_DATA_DIR, adminPassword = process.env.PINGLET_ADMIN_PASSWORD, adminUser = process.env.PINGLET_ADMIN_USER || 'admin' } = {}) {
  if (!adminPassword || adminPassword.length < 32) throw new Error('Pinglet admin password must have at least 32 characters');
  if (!dataDir || !isAbsolute(dataDir)) throw new Error('PINGLET_DATA_DIR must be an absolute persistent directory');
  const server = createPingletServer({ dataDir, adminPassword, adminUser, ingestToken: '' });
  const handler = server.listeners('request')[0];
  if (typeof handler !== 'function') throw new Error('Unsupported Pinglet request handler');
  server.removeAllListeners('request');
  server.on('request', async (req, res) => {
    try {
      const path = new URL(req.url || '/', 'http://localhost').pathname;
      if (req.method === 'GET' && path === '/health') {
        // 报告启动时实际校验过的依赖版本。
        json(res, 200, { ok: true, version: upstream.version }); return;
      }
      if (req.method === 'POST' && path === '/ping') {
        // Safari（桌面 / iOS 上所有浏览器）不发 Sec-Fetch-Site（第二百六十三轮实测）：只要求“发了就必须是同源”，
        // 不把“没发”当成跨站。Origin 仍然必须是本站；跨站浏览器请求带的是攻击者源，会被下面拦住。
        const fetchSite = req.headers['sec-fetch-site'];
        const sameOrigin = fetchSite === undefined || fetchSite === 'same-origin';
        if (req.headers.origin !== 'https://zhiqustudy.com' || !sameOrigin) {
          req.resume(); json(res, 403, { error: 'Forbidden' }); return;
        }
        const raw = await body(req);
        let value;
        try { value = JSON.parse(raw); } catch { json(res, 400, { error: 'Bad request' }); return; }
        if (!validPayload(value)) { json(res, 400, { error: 'Invalid pageview' }); return; }
        // 原请求已读完。用只含固定字段的新流交给上游，保留代理校正后的IP供限流用。
        const input = new PassThrough();
        Object.assign(input, { method: 'POST', url: '/ping', headers: req.headers, socket: req.socket });
        const pending = handler.call(server, input, res);
        input.end(JSON.stringify(value));
        await pending;
        return;
      }
      await handler.call(server, req, res);
    } catch (error) {
      if (!res.headersSent) json(res, error.status === 413 ? 413 : 500, { error: error.status === 413 ? 'Payload too large' : 'Request failed' });
      else res.end();
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  return server;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createWebAnalyticsServer();
  server.listen(3456, '127.0.0.1', () => console.log('Zhiqu Pinglet 0.2.2 listening on 127.0.0.1:3456'));
  const stop = () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
