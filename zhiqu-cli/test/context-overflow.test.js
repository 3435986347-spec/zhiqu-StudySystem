// 上下文超长：先压缩，再重试一次（第二百零六轮，docs/harness-upgrade-plan.md H4）。
// 原来压缩只按估算提前触发；估偏了（M7 补了工具表，但供应商自己的分词、多模态、中转加的系统提示还是估不到），
// 供应商回「上下文超长」就整轮失败。现在认出这类错误（OpenAI 的 context_length_exceeded、Anthropic 的 prompt is too long、
// DeepSeek / vLLM / 中转常见的说法），当场压缩、再问一次；压不动就把最大的几条拿掉；还不行才照实报错。记 guard/context_overflow。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { runTurn } from '../src/agent.js';
import { ApiError } from '../src/api.js';
import { DirectModel } from '../src/direct.js';
import { isContextOverflow } from '../src/http.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { answerTaskSwitch, fakeApi, fakeUi, tmpdir } from './helpers.js';

const OVERFLOW = [
  'This model\'s maximum context length is 65536 tokens. However, you requested 70123 tokens',
  '{"error":{"message":"...","type":"invalid_request_error","code":"context_length_exceeded"}}',
  '{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}',
  'Input length exceeds the maximum context window',
  'Request too large: the prompt has too many tokens',
  'input is too long for requested model',
];

test('认得出：OpenAI、Anthropic、DeepSeek / vLLM / 中转常见的几种说法；别的 400 不算', () => {
  for (const t of OVERFLOW) assert.equal(isContextOverflow(400, t), true, t);
  assert.equal(isContextOverflow(413, 'payload too large'), true, '413 也算');
  assert.equal(isContextOverflow(400, '{"error":"model not found"}'), false);
  assert.equal(isContextOverflow(400, 'max_tokens is too large'), false, '输出上限太大不是上下文超长（另有一条路）');
  assert.equal(isContextOverflow(429, 'rate limit: too many tokens per minute'), false, '每分钟 token 限流不是上下文超长');
});

function makeCtx(api, { window = 64_000 } = {}) {
  const root = tmpdir();
  const store = new SessionStore(root);
  return {
    ui: fakeUi([]), api, root, mode: 'auto', maxRounds: 10,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: '假模型', effectiveContextWindow: window },
  };
}
const kinds = (ctx) => fs.readFileSync(ctx.store.file(ctx.session.id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .filter((e) => e.type === 'guard').map((e) => e.kind);
/** 估算觉得不满、供应商说超长：前 n 次带工具的请求抛超长，之后正常 */
function overflowingApi(n, replies) {
  const api = fakeApi(replies);
  const real = api.stream.bind(api);
  let thrown = 0;
  api.overflowCalls = [];
  api.stream = async (p, body, onEvent, opts) => {
    if (body.tools && body.tools.length && thrown < n) {
      thrown += 1;
      api.overflowCalls.push(JSON.parse(JSON.stringify(body)));
      throw new ApiError('模型接口返回 HTTP 400：This model\'s maximum context length is 65536 tokens', { status: 400, contextOverflow: true });
    }
    return real(p, body, onEvent, opts);
  };
  return api;
}
const history = (ctx, n) => { for (let i = 0; i < n; i++) ctx.messages.push({ role: 'user', content: `第 ${i} 件事` }, { role: 'assistant', content: '说'.repeat(800) }); };

test('供应商说超长：当场压缩、再问一次成功；下一次请求里的历史是压过的；记 guard', async () => {
  const api = overflowingApi(1, [{ text: '## 目标\n摘要' }, { text: '好了' }]);
  const ctx = makeCtx(api);
  history(ctx, 10);
  answerTaskSwitch(api);
  const r = await runTurn(ctx, '接着做');
  assert.equal(r.finalText, '好了');
  assert.equal(api.overflowCalls.length, 1);
  const retried = api.requests.filter((b) => b.tools && b.tools.length).at(-1);
  assert.ok(retried.messages.some((m) => String(m.content || '').startsWith('【之前对话的摘要')), '重试的那一次是压过的');
  assert.ok(kinds(ctx).includes('context_overflow'));
  assert.match(ctx.ui.text(), /超过了模型的上下文/);
});

test('压了还超：把最大的几条拿掉再试（最近这一轮里的大结果，压缩留着它）；一直超就照实报错，最多试 3 次', async () => {
  // 这一句里模型先读了一个大文件（结果 2 万字，在最近这一轮里，压缩不碰它），然后供应商连着两次说超长
  const fs2 = await import('node:fs');
  const path = await import('node:path');
  const replies = [{ calls: [{ name: 'read_file', args: { path: 'big.txt' } }] }, { text: '## 目标\n摘要' }, { text: '好了' }];
  const api = fakeApi(replies);
  const real = api.stream.bind(api);
  let toolCalls = 0;
  api.overflowCalls = [];
  api.stream = async (p, body, onEvent, opts) => {
    if (body.tools && body.tools.length && (toolCalls += 1) >= 2 && api.overflowCalls.length < 2) {
      api.overflowCalls.push(JSON.parse(JSON.stringify(body)));
      throw new ApiError('模型接口返回 HTTP 400：prompt is too long', { status: 400, contextOverflow: true });
    }
    return real(p, body, onEvent, opts);
  };
  const ctx = makeCtx(api);
  fs2.writeFileSync(path.join(ctx.root, 'big.txt'), '长'.repeat(20_000));
  history(ctx, 6);
  answerTaskSwitch(api);
  const r = await runTurn(ctx, '读 big.txt');
  assert.equal(r.finalText, '好了');
  assert.equal(api.overflowCalls.length, 2);
  const last = api.requests.filter((b) => b.tools && b.tools.length).at(-1);
  assert.ok(last.messages.some((m) => m.role === 'tool' && /^（这一条太大，已经从上下文里拿掉/.test(String(m.content))), '第二次拿掉了最大那条');
  assert.equal(kinds(ctx).filter((k) => k === 'context_overflow').length, 2);

  const always = overflowingApi(99, [{ text: '## 目标\n摘要' }]);
  const stuck = makeCtx(always);
  history(stuck, 6);
  answerTaskSwitch(always);
  await assert.rejects(runTurn(stuck, '接着做'), /maximum context length/);
  assert.ok(always.overflowCalls.length <= 3, `最多试 3 次：${always.overflowCalls.length}`);
});

test('别的 400 不走这条路：照旧报错，不压缩', async () => {
  const api = fakeApi([{ text: '不该到这' }]);
  let calls = 0;
  api.stream = async () => { calls += 1; throw new ApiError('模型接口返回 HTTP 400：model not found', { status: 400 }); };
  const ctx = makeCtx(api);
  history(ctx, 6);
  await assert.rejects(runTurn(ctx, '做'), /model not found/);
  assert.equal(calls, 1);
});

test('直连：OpenAI 兼容回 400 context_length_exceeded → ApiError 带 contextOverflow；Anthropic 的 prompt is too long 同样', async (t) => {
  for (const [protocol, body] of [['openai', OVERFLOW[1]], ['anthropic', OVERFLOW[2]]]) {
    const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(body); }); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const m = new DirectModel({ protocol, url: `http://127.0.0.1:${server.address().port}/v1`, model: 'm' });
    await assert.rejects(m.stream({ messages: [{ role: 'user', content: 'hi' }] }, () => {}), (e) => {
      assert.equal(e.contextOverflow, true, `${protocol}: ${e.message}`);
      assert.equal(e.retryable, false, '不按「临时错误」重试同一份请求');
      return true;
    });
  }
});

// 两道防护各自要有只有它照得出来的样本（判据纪律第 6 条；第一遍扰动时它们互相挡住了）
test('「每分钟 token」的限流：网关转述（没有状态码）也不算超长；429 写着 too many tokens 也不算', () => {
  assert.equal(isContextOverflow(0, '模型供应商限流了：Rate limit reached, too many tokens per minute'), false, '只有 (?! per) 挡得住');
  assert.equal(isContextOverflow(429, 'too many tokens'), false, '只有 429 那一道挡得住');
});

test('一直超长、每次都还有能拿掉的：试 3 次就停（不靠「拿完了」才停）', async () => {
  const always = overflowingApi(99, [{ text: '## 目标\n摘要' }]);
  const ctx = makeCtx(always);
  history(ctx, 6);
  // 每次带工具的请求发出之前，往历史末尾塞一条新的大结果：压缩 / 拿掉之后总还有能拿的
  const send = always.stream;
  let n = 0;
  always.stream = async (p, body, onEvent, opts) => {
    if (body.tools && body.tools.length) {
      n += 1;
      ctx.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `x${n}`, type: 'function', function: { name: 'read_file', arguments: `{"path":"f${n}"}` } }] },
        { role: 'tool', tool_call_id: `x${n}`, content: '长'.repeat(5_000) });
    }
    return send(p, body, onEvent, opts);
  };
  answerTaskSwitch(always);
  await assert.rejects(runTurn(ctx, '接着做'), /maximum context length/);
  assert.equal(always.overflowCalls.length, 3);
});
