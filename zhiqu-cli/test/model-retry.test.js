// 模型调用的重试（第一百九十九轮，docs/harness-upgrade-plan.md H3）。原来：只重试 2 次（等 1 秒、3 秒），可重试的状态码只有
// 408 / 429 / 502 / 503 / 504，不含 500 和 Anthropic 的 529；Anthropic 流里的 error 事件一律不重试；直连时流还没出字就断开也不重试；
// OpenAI 兼容流里供应商发来的 {"error": …} 被静默跳过，成了一个空回答。长评测、无人值守的 exec 碰上供应商偶发过载就整轮失败。
// 「已经有输出就不重试」的规矩不变：重来会让用户看到重复的内容，工具调用也可能重复。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MODEL_RETRY, modelRetryDelay, runTurn } from '../src/agent.js';
import { Api } from '../src/api.js';
import { DirectModel } from '../src/direct.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { startFakeHarness } from './fixtures/fake-harness.js';
import { fakeUi, tmpdir } from './helpers.js';

const FAST = { ...MODEL_RETRY, baseMs: 5, capMs: 20, totalMs: 1_000 };

/** 假供应商：按顺序回 steps 里的每一项（用完了重复最后一项）。{ status, body } 直接回；{ sse: [...] } 发这些分片；{ destroyAfterHeaders } 发完头就断 */
async function provider(t, steps) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const step = steps[Math.min(seen.length, steps.length - 1)];
      seen.push(raw);
      if (step.status) { res.writeHead(step.status, { 'Content-Type': 'application/json', ...(step.retryAfter != null ? { 'Retry-After': String(step.retryAfter) } : {}) }); res.end(step.body || '{}'); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (step.destroyAfterHeaders) { res.flushHeaders(); setTimeout(() => res.socket.destroy(), 20); return; }
      for (const c of step.sse) res.write(c);
      if (step.destroyAfter) { setTimeout(() => res.socket.destroy(), 20); return; }
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}/v1/x`, seen };
}

const anthropicText = (text) => [
  'event: message_start\ndata: {"message":{"usage":{"input_tokens":3}}}\n\n',
  `event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"${text}"}}\n\n`,
  'event: message_delta\ndata: {"delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
];
const anthropicError = (type) => [`event: error\ndata: {"type":"error","error":{"type":"${type}","message":"${type} 了"}}\n\n`];
const openaiText = (text) => [`data: {"choices":[{"delta":{"content":"${text}"}}]}\n\n`, 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', 'data: [DONE]\n\n'];

function ctxFor({ api = null, modelClient = null, retry = FAST } = {}) {
  const root = tmpdir();
  const store = new SessionStore(root);
  return {
    ui: fakeUi(), api, modelClient, root, mode: 'auto', maxRounds: 5, local: new LocalTools({ root }), store, session: store.create(),
    messages: [], allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: '系统' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: modelClient ? null : 1, label: 'm', modelName: 'm', toolCalling: true, effectiveContextWindow: 64_000 },
    modelRetry: retry,
  };
}
const direct = (url, protocol = 'anthropic') => new DirectModel({ protocol, url, model: 'm' });

test('直连：529 overloaded、500 各来一次，再成功 —— 重试到成功', async (t) => {
  const p = await provider(t, [
    { status: 529, body: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' },
    { status: 500, body: '{"error":"internal"}' },
    { sse: anthropicText('好了') },
  ]);
  const ctx = ctxFor({ modelClient: direct(p.url) });
  const r = await runTurn(ctx, '你好');
  assert.equal(r.finalText, '好了');
  assert.equal(p.seen.length, 3);
});

test('直连：状态码不是 5xx、正文写着 overloaded_error / rate_limit_error（中转常这么回，这里用 403：400 会先走缓存标记退档）也重试；普通 400 不重试', async (t) => {
  const p = await provider(t, [
    { status: 403, body: '{"error":{"type":"rate_limit_error","message":"slow down"}}' },
    { sse: anthropicText('好了') },
  ]);
  assert.equal((await runTurn(ctxFor({ modelClient: direct(p.url) }), '你好')).finalText, '好了');
  const bad = await provider(t, [{ status: 400, body: '{"error":{"type":"invalid_request_error","message":"bad"}}' }]);
  await assert.rejects(runTurn(ctxFor({ modelClient: direct(bad.url) }), '你好'));
  // 400 带缓存标记会先退档重发两次（direct.js 原来就有），一共 3 次；走了重试就是 3 × 7
  assert.equal(bad.seen.length, 3);
});

test('Anthropic 流里的 error 事件：overloaded 在出字之前 → 重试；已经出了字 → 不重试；invalid_request 不重试', async (t) => {
  const p = await provider(t, [{ sse: anthropicError('overloaded_error') }, { sse: anthropicText('好了') }]);
  assert.equal((await runTurn(ctxFor({ modelClient: direct(p.url) }), '你好')).finalText, '好了');
  assert.equal(p.seen.length, 2);

  const half = await provider(t, [{ sse: [...anthropicText('先说一半').slice(0, 2), ...anthropicError('overloaded_error')] }, { sse: anthropicText('不该到这') }]);
  await assert.rejects(runTurn(ctxFor({ modelClient: direct(half.url) }), '你好'), /overloaded_error 了/);
  assert.equal(half.seen.length, 1, '已经出了字就不重来');

  const bad = await provider(t, [{ sse: anthropicError('invalid_request_error') }, { sse: anthropicText('不该到这') }]);
  await assert.rejects(runTurn(ctxFor({ modelClient: direct(bad.url) }), '你好'));
  assert.equal(bad.seen.length, 1);
});

test('OpenAI 兼容流里的 {"error": …}：不再静默变成空回答；限流 / 过载在出字之前重试', async (t) => {
  const p = await provider(t, [{ sse: ['data: {"error":{"message":"Rate limit reached","type":"rate_limit_exceeded"}}\n\n'] }, { sse: openaiText('好了') }]);
  assert.equal((await runTurn(ctxFor({ modelClient: direct(p.url, 'openai') }), '你好')).finalText, '好了');
  assert.equal(p.seen.length, 2);
  const bad = await provider(t, [{ sse: ['data: {"error":{"message":"model not found","type":"invalid_request_error"}}\n\n'] }]);
  await assert.rejects(runTurn(ctxFor({ modelClient: direct(bad.url, 'openai') }), '你好'), /model not found/);
});

test('直连：流还没出字就断了 → 重试；出了字再断 → 不重试', async (t) => {
  const p = await provider(t, [{ destroyAfterHeaders: true }, { sse: anthropicText('好了') }]);
  assert.equal((await runTurn(ctxFor({ modelClient: direct(p.url) }), '你好')).finalText, '好了');
  assert.equal(p.seen.length, 2);
  const half = await provider(t, [{ sse: anthropicText('先说一半').slice(0, 2), destroyAfter: true }, { sse: anthropicText('不该到这') }]);
  await assert.rejects(runTurn(ctxFor({ modelClient: direct(half.url) }), '你好'));
  assert.equal(half.seen.length, 1);
});

test('网关：模型流回 500 也重试（原来只认 502 / 503 / 504）', { timeout: 20_000 }, async () => {
  const s = await startFakeHarness({ model: [{ status: 500 }, { status: 529 }, { text: '好了' }] });
  try {
    const ctx = ctxFor({ api: new Api({ server: s.url }) });
    assert.equal((await runTurn(ctx, '你好')).finalText, '好了');
    assert.equal(s.requests.filter((q) => q.route.endsWith('/model/stream')).length, 3);
  } finally { await s.close(); }
});

test('一直过载：最多重试 6 次（一共 7 次请求），然后照实报错', async (t) => {
  const p = await provider(t, [{ status: 529, body: '{"error":{"type":"overloaded_error"}}' }]);
  await assert.rejects(runTurn(ctxFor({ modelClient: direct(p.url) }), '你好'));
  assert.equal(p.seen.length, 7);
});

test('等待：1 秒起翻倍、单次不超过 30 秒、带抖动；Retry-After 优先；总等待超过 2 分钟就不再等', () => {
  const at = (n, r = 0) => modelRetryDelay(n, { rand: () => r });
  assert.equal(MODEL_RETRY.maxRetries, 6);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((n) => at(n)), [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
  assert.ok(at(0, 0.999) > 1000 && at(0, 0.999) <= 1250, String(at(0, 0.999)));
  assert.ok(at(5, 0.999) <= 30_000, '抖动之后也不超过 30 秒');
  assert.equal(modelRetryDelay(0, { retryAfter: 7000, rand: () => 0.5 }), 7000);
  // 总预算：已经等了 110 秒，下一次 16 秒就超了 2 分钟 —— 不再等（null）
  assert.equal(modelRetryDelay(4, { waited: 110_000, rand: () => 0 }), null);
  assert.equal(modelRetryDelay(4, { waited: 100_000, rand: () => 0 }), 16_000);
});

test('直连：供应商给的 Retry-After 照着等（封顶 30 秒）；原来直连不读这个头，只按自己的退避等（暴力测试打出来的）', async (t) => {
  const p = await provider(t, [{ status: 429, retryAfter: 3600 }, { sse: anthropicText('好了') }]);
  const ctx = ctxFor({ modelClient: direct(p.url), retry: { ...FAST, totalMs: 60_000 } });
  const waits = [];
  ctx.sleepForRetry = async (ms) => { waits.push(ms); };
  assert.equal((await runTurn(ctx, '你好')).finalText, '好了');
  assert.deepEqual(waits, [30_000]);
  // 封顶之后超了总预算：不等、照实报错（等 30 秒 > 预算 1 秒）
  const q = await provider(t, [{ status: 429, retryAfter: 30 }, { sse: anthropicText('不该到这') }]);
  await assert.rejects(runTurn(ctxFor({ modelClient: direct(q.url) }), '你好'), /429/);
  assert.equal(q.seen.length, 1);
});
