// 第三百零九轮：请求体大时，慢链路上的上传时间不该算进「等服务器回应」的超时。
// 用户 2026-12-26 的会话：上下文涨到 ~16 万 token（一次模型请求 ~0.5MB），线路上传到 zhiqustudy.com 只有 20–45 KB/s，
// 上传本身就超过 30 秒 —— 每次模型调用都报「服务器 30 秒没有回应」，重试又从头传同一个包，6 次全超时放弃。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openStream, request, uploadAllowanceMs, UPLOAD_ALLOWANCE } from '../src/http.js';

/** 收完请求体以后等 delayMs 才回响应头的服务器：回应比时限晚、但在「时限 + 上传余量」内。 */
async function slowResponder(t, delayMs, sse) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      setTimeout(() => {
        if (sse) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('event: done\ndata: {}\n\n');
        } else {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"ok":true}');
        }
      }, delayMs);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('上传余量：小请求体是 0（原样），大请求体按最慢 8 KB/s 估、封顶 2 分钟，按字节算', () => {
  assert.equal(uploadAllowanceMs(undefined), 0);
  assert.equal(uploadAllowanceMs('{}'), 0);
  assert.equal(uploadAllowanceMs('x'.repeat(UPLOAD_ALLOWANCE.freeBytes)), 0, '16KB 以内不算');
  assert.equal(uploadAllowanceMs('x'.repeat(UPLOAD_ALLOWANCE.freeBytes + 1)), 1000);
  assert.equal(uploadAllowanceMs('x'.repeat(600_000)), Math.ceil((600_000 - UPLOAD_ALLOWANCE.freeBytes) / UPLOAD_ALLOWANCE.bytesPerSec) * 1000);
  assert.equal(uploadAllowanceMs('x'.repeat(5_000_000)), UPLOAD_ALLOWANCE.maxMs, '封顶 2 分钟');
  assert.equal(uploadAllowanceMs('中'.repeat(6000)), 1000, '按字节算：6000 个汉字 18000 字节，过了 16KB 的线');
});

test('大请求体的模型流：响应晚于 connectTimeoutMs 不算超时（旧实现 300ms 就报「服务器 0 秒没有回应」）', { timeout: 20_000 }, async (t) => {
  const base = await slowResponder(t, 600, true);
  const body = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(100_000) }] });
  const res = await openStream(`${base}/api/harness/model/stream`, { body, headers: {}, connectTimeoutMs: 300 });
  assert.equal(res.status, 200);
  assert.match(await res.readAll(), /event: done/);
});

test('普通请求的大请求体同样有上传余量；小请求体照旧按原时限超时', { timeout: 20_000 }, async (t) => {
  const base = await slowResponder(t, 500, false);
  const r = await request(`${base}/x`, { method: 'POST', body: 'x'.repeat(60_000), headers: {}, timeoutMs: 200 });
  assert.equal(r.status, 200);
  assert.match(r.text, /"ok":true/);

  const never = http.createServer(() => {});   // 接了连接、一个字节都不回
  await new Promise((r2) => never.listen(0, '127.0.0.1', r2));
  t.after(() => { never.closeAllConnections(); never.close(); });
  await assert.rejects(
    request(`http://127.0.0.1:${never.address().port}/x`, { method: 'POST', body: '{}', headers: {}, timeoutMs: 300 }),
    (e) => {
      assert.equal(e.code, 'NO_RESPONSE');
      assert.match(e.message, /服务器 0 秒没有回应/);
      return true;
    },
  );
});

test('超时按（时限 + 上传余量）等，报的秒数也是加起来的', { timeout: 15_000 }, async (t) => {
  const never = http.createServer(() => {});
  await new Promise((r) => never.listen(0, '127.0.0.1', r));
  t.after(() => { never.closeAllConnections(); never.close(); });
  const url = `http://127.0.0.1:${never.address().port}/x`;
  const big = 'x'.repeat(UPLOAD_ALLOWANCE.freeBytes + UPLOAD_ALLOWANCE.bytesPerSec);   // 多给 1 秒
  const t0 = Date.now();
  await assert.rejects(request(url, { method: 'POST', body: big, headers: {}, timeoutMs: 300 }), (e) => {
    assert.equal(e.code, 'NO_RESPONSE');
    assert.match(e.message, /服务器 1 秒没有回应/, '等的是 300ms + 1 秒余量，文案要说等了多少');
    return true;
  });
  assert.ok(Date.now() - t0 >= 1000, '只等了不到 1 秒 —— 上传余量没算进去');
  await assert.rejects(openStream(url, { body: big, headers: {}, connectTimeoutMs: 300 }), (e) => {
    assert.equal(e.code, 'NO_RESPONSE');
    assert.match(e.message, /服务器 1 秒没有回应/, '流式这边同样：等的是 300ms + 1 秒余量');
    return true;
  });
});
