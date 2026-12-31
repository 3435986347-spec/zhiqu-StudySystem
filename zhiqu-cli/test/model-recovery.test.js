import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Api, ApiError } from '../src/api.js';
import { runTurn, MODEL_RETRY } from '../src/agent.js';
import { fakeUi, fakeApi, tmpdir } from './helpers.js';
import { LocalTools } from '../src/tools/local.js';

for (const phase of ['first', 'stream']) test('SSE 心跳不能续期 ' + phase, async t => {
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: start\ndata: {}\n\n');
    if (phase === 'stream') res.write('event: delta\ndata: {"text":"x"}\n\n');
    const timer = setInterval(() => res.write(': heartbeat\n\n'), 10);
    res.once('close', () => clearInterval(timer));
    setTimeout(() => res.end(), 500);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const api = new Api({ server: 'http://127.0.0.1:' + server.address().port });
  const timing = {};
  await assert.rejects(api.stream('/model', {}, () => {}, { timing, idleTimeoutMs: 100, firstTimeoutMs: 100 }),
    e => e.beforeOutput === (phase === 'first'));
  assert.equal(timing.timeoutPhase, phase);
  assert.ok(timing.uploadMs >= 0);
});
test('工具执行后耗尽常规重试只恢复一次，不重跑工具', async () => {
  const root = tmpdir();
  const local = new LocalTools({ root });
  const api = fakeApi([{ calls: [{ name: 'write_file', args: { path: 'ok.txt', content: 'v1' } }] }, { text: '好' }]);
  let attempts = 0, writes = 0;
  const commit = local.commitWrite.bind(local);
  local.commitWrite = (...args) => { writes++; return commit(...args); };
  const stream = api.stream;
  api.stream = async (...args) => {
    if (++attempts === 2 || attempts === 3) throw new ApiError('忙', { retryable: true, retryAfter: 0 });
    return stream(...args);
  };
  const ctx = { root, local, api, mode: 'auto', ui: fakeUi(), system: { text: '系统' }, messages: [],
    modelRetry: { ...MODEL_RETRY, maxRetries: 1 }, allow: { mcp: new Set() } };
  const result = await runTurn(ctx, '修改文件').catch(() => ({}));
  assert.deepEqual([result.finalText, attempts, writes], ['好', 4, 1]);
});

test('首输出实际超时会有限延长，恢复等待中取消立即停止', async () => {
  const root = tmpdir();
  const controller = new AbortController();
  const seen = [];
  const ctx = { root, local: new LocalTools({ root }), mode: 'auto', ui: fakeUi(), system: { text: '系统' }, messages: [],
    modelRetry: { ...MODEL_RETRY, maxRetries: 3 }, allow: { mcp: new Set() },
    api: { stream: async (_url, _body, _emit, { timing, firstTimeoutMs }) => {
      seen.push(firstTimeoutMs || 90000);
      Object.assign(timing, { timeoutPhase: 'first', firstLimitMs: seen.at(-1) });
      throw new ApiError('首输出超时', { retryable: true, retryAfter: 0 });
    } },
    sleepForRetry: async () => { if (seen.length === 4) controller.abort(); } };
  await assert.rejects(runTurn(ctx, '你好', { signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(seen, [90000, 135000, 180000, 180000]);
});

test('多图请求给视觉处理留出有界首输出时间',async()=>{
  const root=tmpdir(), api=fakeApi([{text:'好'}]), send=api.stream;
  let wait;
  api.stream=async(...args)=>{wait=args[3].firstTimeoutMs; return send(...args)};
  const messages=[{role:'user',content:Array.from({length:8},()=>({type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}))}];
  await runTurn({root,local:new LocalTools({root}),api,mode:'auto',ui:fakeUi(),system:{text:'系统'},messages,allow:{mcp:new Set()}},'看图');
  assert.equal(wait,420000);
});
