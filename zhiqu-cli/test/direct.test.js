// 直连供应商（第一百二十九轮）：用户自己填完整 URL，两种协议都翻译成服务器那套事件。
// 判据只看「发出去的请求对不对」和「翻译出来的事件对不对」——真的去连内网模型没法在判据里做。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DirectModel, openAiReasoning, toAnthropicMessages } from '../src/direct.js';
import { ApiError } from '../src/api.js';
import { normalizeDirect } from '../src/config.js';

/** 起一个假供应商：记下收到的请求，按给定的分片回 SSE */
async function fakeProvider(chunks, { status = 200, body = '' } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      if (status !== 200) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const c of chunks) res.write(c);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/v1/anything`, seen, close: () => new Promise((r) => server.close(r)) };
}

const collect = async (model, body = { messages: [{ role: 'user', content: 'hi' }] }) => {
  const events = [];
  await model.stream(body, (name, data) => events.push({ name, data }));
  return events;
};

test('OpenAI 兼容：正文、思考、工具调用分片都翻成服务器那套事件', async () => {
  const p = await fakeProvider([
    'data: {"choices":[{"delta":{"reasoning_content":"先看一眼"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a.txt\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ]);
  try {
    const model = new DirectModel({ url: p.url, key: 'sk-1', model: 'qwen' });
    const events = await collect(model);
    assert.deepEqual(events.filter((e) => e.name === 'delta').map((e) => e.data.text), ['你好']);
    assert.deepEqual(events.filter((e) => e.name === 'reasoning').map((e) => e.data.text), ['先看一眼']);
    assert.deepEqual(events.filter((e) => e.name === 'tool_call').map((e) => e.data.name), ['read_file']);
    const done = events.find((e) => e.name === 'done').data;
    assert.equal(done.message.content, '你好');
    assert.equal(done.message.tool_calls.length, 1);
    assert.equal(done.message.tool_calls[0].id, 'c1');
    assert.deepEqual(JSON.parse(done.message.tool_calls[0].function.arguments), { path: 'a.txt' });
    assert.equal(done.finishReason, 'tool_calls');
    // 请求本身：地址原样用（不拼 /chat/completions）、模型名来自配置、带 Bearer
    assert.equal(p.seen[0].url, '/v1/anything');
    assert.equal(p.seen[0].body.model, 'qwen');
    assert.equal(p.seen[0].body.stream, true);
    assert.equal(p.seen[0].headers.authorization, 'Bearer sk-1');
  } finally { await p.close(); }
});

test('Anthropic：system 提到顶层、tool_use 的 input 由分片拼回来、tool_result 并进同一条 user', async () => {
  const p = await fakeProvider([
    'event: message_start\ndata: {"message":{"usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"好"}}\n\n',
    'event: content_block_start\ndata: {"index":1,"content_block":{"type":"tool_use","id":"tu1","name":"read_file"}}\n\n',
    'event: content_block_delta\ndata: {"index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}\n\n',
    'event: content_block_delta\ndata: {"index":1,"delta":{"type":"input_json_delta","partial_json":"\\"a.txt\\"}"}}\n\n',
    'event: message_delta\ndata: {"delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":5}}\n\n',
    'event: message_stop\ndata: {}\n\n',
  ]);
  try {
    const model = new DirectModel({ protocol: 'anthropic', url: p.url, key: 'ak-1', model: 'claude-x' });
    const events = await collect(model, {
      maxTokens: 1234,
      messages: [
        { role: 'system', content: '你是助手' },
        { role: 'user', content: '读 a.txt' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '内容' },
        { role: 'tool', tool_call_id: 'c2', content: '另一份' },
      ],
      tools: [{ type: 'function', function: { name: 'read_file', description: '读文件', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }],
    });
    const done = events.find((e) => e.name === 'done').data;
    assert.equal(done.message.content, '好');
    assert.deepEqual(JSON.parse(done.message.tool_calls[0].function.arguments), { path: 'a.txt' });
    assert.equal(done.finishReason, 'tool_calls');   // 第一百九十七轮起照网关那张表翻（原来原样透传 tool_use）
    assert.equal(done.usage.promptTokens, 10);
    const body = p.seen[0].body;
    // 第一百四十轮起直连也标缓存断点：system 是一个带 cache_control 的块（原来是字符串、一个标记都没有，全价）
    assert.equal(body.system[0].text, '你是助手');
    assert.deepEqual(body.system[0].cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.equal(body.max_tokens, 1234);
    assert.equal(body.tools[0].input_schema.type, 'object', '工具要翻成 input_schema');
    assert.equal(p.seen[0].headers['x-api-key'], 'ak-1');
    assert.equal(p.seen[0].headers['anthropic-version'], '2023-06-01');
    // 两条 tool 结果并进同一条 user（Anthropic 要求 user/assistant 交替）
    const users = body.messages.filter((m) => m.role === 'user');
    assert.equal(users.length, 2);
    assert.equal(users[1].content.length, 2);
    assert.equal(users[1].content[0].type, 'tool_result');
  } finally { await p.close(); }
});

test('接口报错：说清是哪一步、地址是用户填的所以要把地址带上', async () => {
  const p = await fakeProvider([], { status: 401, body: '{"error":"bad key"}' });
  try {
    const model = new DirectModel({ url: p.url, model: 'm' });
    await assert.rejects(collect(model), (e) => {
      assert.match(e.message, /HTTP 401/);
      assert.match(e.message, /密钥/);
      assert.equal(e.beforeOutput, true);
      return true;
    });
  } finally { await p.close(); }
});

test('toAnthropicMessages：system 提出来、tool_calls 变 tool_use 块', () => {
  const { system, messages } = toAnthropicMessages([
    { role: 'system', content: 'A' },
    { role: 'system', content: 'B' },
    { role: 'user', content: '问题' },
    { role: 'assistant', content: '答', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"x":1}' } }] },
  ]);
  assert.equal(system, 'A\n\nB');
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[1].content.map((b) => b.type), ['text', 'tool_use']);
  assert.deepEqual(messages[1].content[1].input, { x: 1 });
});

test('toAnthropicMessages：截图那条 user 的 content 是数组 —— 文本块照发、data URL 拆成 image 块（原来被 String() 成 [object Object]，图没发出去）', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const { messages } = toAnthropicMessages([
    { role: 'user', content: '看看页面' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'preview_page', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '截好了' },
    { role: 'user', content: [{ type: 'text', text: '（下面的图就是刚才渲染的页面）' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } }] },
  ]);
  assert.equal(JSON.stringify(messages).includes('[object Object]'), false, '数组内容被拼成了 [object Object]');
  const last = messages.at(-1);
  assert.equal(messages.length, 3, '截图那条要并进工具结果那条 user（不造连着的两条 user）');
  assert.deepEqual(last.content.map((b) => b.type), ['tool_result', 'text', 'image'], '工具结果排最前，文本、图跟在后面');
  assert.equal(last.content[1].text, '（下面的图就是刚才渲染的页面）');
  assert.deepEqual(last.content[2].source, { type: 'base64', media_type: 'image/png', data: png });
  // 单独一条（前面不是工具结果）也一样；认不出的块（压缩留下的图占位）不发，全都认不出时不发空文本块（Anthropic 拒收空文本）
  const alone = toAnthropicMessages([
    { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${png}` } }, { type: 'image_ref', blob: null }] },
    { role: 'assistant', content: '好' },
    { role: 'user', content: [{ type: 'image_ref', blob: null }] },
  ]).messages;
  assert.deepEqual(alone[0].content.map((b) => [b.type, b.source && b.source.media_type]), [['image', 'image/jpeg']]);
  assert.deepEqual(alone[2].content, [{ type: 'text', text: '（空）' }]);
  // 不是 base64 的 data URL / 外链：不当图发
  const odd = toAnthropicMessages([{ role: 'user', content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }]).messages;
  assert.deepEqual(odd[0].content.map((b) => b.type), ['text']);
  // 截图并进工具结果之后，再来一条 user（补充）：还是同一条，tool_result 排最前。原来并完截图 isResults 就不成立，补充另起一条 user
  const followed = toAnthropicMessages([
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'preview_page', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '截好了' },
    { role: 'user', content: [{ type: 'text', text: '（下面的图就是刚才渲染的页面）' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } }] },
    { role: 'user', content: '不要这个文件了' },
  ]).messages;
  assert.deepEqual(followed.map((m) => m.role), ['assistant', 'user'], '截图后面的补充成了连着的第二条 user');
  assert.deepEqual(followed[1].content.map((b) => b.type), ['tool_result', 'text', 'image', 'text']);
  assert.equal(followed[1].content[3].text, '不要这个文件了');
});

test('配置：没 url 或没模型名就当没配；地址不校验格式（内网 http 照收）；只认用户级', () => {
  assert.equal(normalizeDirect(null), null);
  assert.equal(normalizeDirect({ url: 'http://x' }), null, '没有模型名用不了');
  assert.equal(normalizeDirect({ model: 'm' }), null, '没有地址用不了');
  const d = normalizeDirect({ url: 'http://10.0.0.5:8000/v1/chat/completions', model: 'qwen', protocol: '乱写' });
  assert.equal(d.url, 'http://10.0.0.5:8000/v1/chat/completions', '地址原样用，不补 /v1、不改协议');
  assert.equal(d.protocol, 'openai', '认不出的协议按 openai');
  assert.equal(d.contextWindow, 64_000);
  assert.equal(d.maxTokens, 8192);
});

test('连不上：是可重试的 ApiError（callModel 只认这个才会重来）', async () => {
  const model = new DirectModel({ url: 'http://127.0.0.1:1/v1/chat', model: 'm' });
  await assert.rejects(collect(model), (e) => {
    assert.ok(e instanceof ApiError, '不是 ApiError 的话 callModel 不会重试');
    assert.equal(e.retryable, true, '连接被拒是临时错误，要能重来');
    assert.match(e.message, /连不上 127\.0\.0\.1:1/);
    assert.match(e.message, /地址是/, '地址是用户填的，出错要带上');
    return true;
  });
});

test('说了一半断掉：标成 beforeOutput=false，别自动重来（会重复输出）', async () => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '说到一半' } }] })}\n\n`);
      setTimeout(() => res.destroy(), 20);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const model = new DirectModel({ url: `http://127.0.0.1:${server.address().port}/v1/chat`, model: 'm' });
    await assert.rejects(collect(model), (e) => {
      assert.ok(e instanceof ApiError);
      assert.equal(e.beforeOutput, false, '已经出过字了，重来会让用户看到重复内容');
      assert.match(e.message, /回复中断了/);
      return true;
    });
  } finally { await new Promise((r) => server.close(r)); }
});

const assistant = (content, extra) => ({ role: 'assistant', content, ...extra });

test('直连 OpenAI：选了档位才按网关同一张表发；DeepSeek 开着思考要把上一轮的 reasoning_content 原样带回', async () => {
  const p = await fakeProvider(['data: {"choices":[{"delta":{"content":"好"}}]}\n\n', 'data: [DONE]\n\n']);
  try {
    const model = new DirectModel({ url: p.url, model: 'deepseek-v4-flash' });
    const history = [
      { role: 'user', content: '先做' },
      assistant('做了', { reasoning_content: '想过', reasoning_model: 'deepseek-v4-flash', reasoning_blocks: [{ type: 'thinking', thinking: '不该走这条' }] }),
      assistant('别人想的', { reasoning_content: '别的', reasoning_model: 'other-model' }),
    ];
    await collect(model, { reasoning: 'high', messages: history });
    const sent = p.seen[0].body;
    assert.deepEqual(sent.thinking, { type: 'enabled' });
    assert.equal(sent.reasoning_effort, 'high');
    assert.equal(sent.messages[1].reasoning_content, '想过');
    assert.equal(sent.messages[2].reasoning_content, '', '不是这个模型想的，回空串，缺了字段 DeepSeek 会 400');
    assert.equal(sent.messages[1].reasoning_model, undefined);
    assert.equal(sent.messages[1].reasoning_blocks, undefined);
    await collect(model, { reasoning: 'medium', messages: [{ role: 'user', content: '再' }] });
    assert.equal(p.seen[1].body.reasoning_effort, 'low', 'DeepSeek 没有 medium，网关映成 low');
    await collect(model, { reasoning: 'extra', messages: [{ role: 'user', content: '再' }] });
    assert.equal(p.seen[2].body.reasoning_effort, 'high', 'extra 和 high 在 DeepSeek 是同一档');
    await collect(model, { reasoning: 'max', messages: [{ role: 'user', content: '再' }] });
    assert.equal(p.seen[3].body.reasoning_effort, 'max');
    await collect(model, { reasoning: 'instant', messages: history });
    assert.deepEqual(p.seen[4].body.thinking, { type: 'disabled' });
    assert.equal(p.seen[4].body.reasoning_effort, undefined);
    assert.equal(p.seen[4].body.messages[1].reasoning_content, undefined, '关着思考不把思考原文送回去');
  } finally { await p.close(); }
});

test('认不出的模型不发明思考参数；没选档位一个字都不加', async () => {
  const p = await fakeProvider(['data: {"choices":[{"delta":{"content":"好"}}]}\n\n', 'data: [DONE]\n\n']);
  try {
    const named = new DirectModel({ url: p.url, model: 'qwen' });
    await collect(named, { reasoning: 'high', messages: [{ role: 'user', content: '问' }] });
    assert.equal(p.seen[0].body.thinking, undefined);
    assert.equal(p.seen[0].body.reasoning_effort, undefined);
    const deep = new DirectModel({ url: p.url, model: 'deepseek-chat' });
    await collect(deep, { messages: [assistant('旧', { reasoning_content: '留下的', reasoning_model: 'deepseek-chat' })] });
    assert.equal(p.seen[1].body.thinking, undefined, '没选档位就不要替用户关或开');
    assert.equal(p.seen[1].body.messages[0].reasoning_content, undefined);
    assert.equal(openAiReasoning('gpt-5.4', 'max').fields.reasoning_effort, 'xhigh', 'o 系和 gpt-5 起的 max 是 xhigh');
    assert.equal(openAiReasoning('deepseek-reasoner', 'high').fields.thinking, undefined, 'reasoner 不收 thinking 这个字段');
    assert.equal(openAiReasoning('deepseek-reasoner', 'high').fields.reasoning_effort, 'high');
  } finally { await p.close(); }
});

test('直连 Anthropic：新模型用 adaptive + effort，旧模型用 budget；思考块只回给想出它的那个模型', async () => {
  const p = await fakeProvider([
    'event: message_start\ndata: {"message":{"usage":{"input_tokens":1}}}\n\n',
    'event: message_stop\ndata: {}\n\n',
  ]);
  try {
    const blocks = [{ type: 'thinking', thinking: '想', signature: 'sig' }];
    const prior = assistant('', { reasoning_blocks: blocks, reasoning_model: 'claude-opus-5', reasoning_content: '不走这条' });
    const modern = new DirectModel({ protocol: 'anthropic', url: p.url, model: 'claude-opus-5' });
    await collect(modern, { reasoning: 'max', messages: [{ role: 'user', content: '问' }, prior] });
    assert.deepEqual(p.seen[0].body.thinking, { type: 'adaptive' });
    assert.deepEqual(p.seen[0].body.output_config, { effort: 'max' });
    const replayed = p.seen[0].body.messages.find((m) => m.role === 'assistant').content;
    assert.equal(replayed[0].type, 'thinking');
    assert.equal(replayed[0].signature, 'sig');
    const legacy = new DirectModel({ protocol: 'anthropic', url: p.url, model: 'claude-3-5-sonnet' });
    await collect(legacy, { reasoning: 'high', messages: [{ role: 'user', content: '问' }, { ...prior, reasoning_model: '别的模型' }] });
    assert.deepEqual(p.seen[1].body.thinking, { type: 'enabled', budget_tokens: 2048 });
    assert.equal(p.seen[1].body.output_config, undefined);
    const skipped = p.seen[1].body.messages.find((m) => m.role === 'assistant');
    assert.ok(!skipped || !skipped.content.some((b) => b.type === 'thinking'), '换了模型不回放签名');
  } finally { await p.close(); }
});

test('供应商收下思考时，done 上的原文会在下一次请求里原样回去', async () => {
  const p = await fakeProvider([
    'data: {"choices":[{"delta":{"reasoning_content":"在想"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ]);
  try {
    const model = new DirectModel({ url: p.url, model: 'deepseek-chat' });
    const first = await collect(model, { reasoning: 'high', messages: [{ role: 'user', content: '问' }] });
    const done = first.find((e) => e.name === 'done').data.message;
    await collect(model, { reasoning: 'high', messages: [{ role: 'user', content: '问' }, done] });
    assert.equal(p.seen[1].body.messages[1].reasoning_content, '在想');
    assert.equal(p.seen[1].body.messages[1].reasoning_model, undefined);
  } finally { await p.close(); }
});

test('思考原文挂在 done 的 message 上；供应商拒绝思考参数就去掉再试并记住', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      calls += 1;
      const body = JSON.parse(raw);
      if (body.reasoning_effort) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'reasoning_effort is not supported' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"reasoning_content":"在想"},"finish_reason":null}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/v1/chat`;
  try {
    const model = new DirectModel({ url, model: 'deepseek-chat' });
    const events = await collect(model, { reasoning: 'high', messages: [{ role: 'user', content: '问' }] });
    assert.equal(calls, 2, '第一次被拒，去掉思考参数再试一次');
    const done = events.find((e) => e.name === 'done').data.message;
    assert.equal(done.reasoning_content, '在想');
    assert.equal(done.reasoning_model, 'deepseek-chat');
    await collect(model, { reasoning: 'high', messages: [{ role: 'user', content: '又' }, done] });
    assert.equal(calls, 3, '记住了这家不收，不再先撞一次 400');
  } finally { await new Promise((r) => server.close(r)); }
});

// 第一百九十七轮（docs/harness-upgrade-plan.md H2）：Anthropic 的 stop_reason 照网关 AnthropicFormat.finishReason 那张表翻
// （原来原样透传，主循环只认 'length'：max_tokens 截断的正文被当成结论、半截的工具调用只拿到「不是合法 JSON」）
const anthropicStop = (stop, extra = []) => [
  'event: message_start\ndata: {"message":{"usage":{"input_tokens":10}}}\n\n',
  ...extra,
  `event: message_delta\ndata: {"delta":{"stop_reason":"${stop}"},"usage":{"output_tokens":5}}\n\n`,
];

test('Anthropic 的 stop_reason 翻成网关那套：max_tokens → length，end_turn / stop_sequence → stop，tool_use → tool_calls，别的原样', async () => {
  for (const [stop, want] of [['max_tokens', 'length'], ['end_turn', 'stop'], ['stop_sequence', 'stop'], ['tool_use', 'tool_calls'], ['refusal', 'refusal']]) {
    const p = await fakeProvider(anthropicStop(stop));
    try {
      const done = (await collect(new DirectModel({ protocol: 'anthropic', url: p.url, model: 'claude-x' }))).find((e) => e.name === 'done').data;
      assert.equal(done.finishReason, want, stop);
    } finally { await p.close(); }
  }
});

test('直连 Anthropic 写大文件撞上 max_tokens：半截的工具调用不执行，回给模型的是「拆开写」的指引', async () => {
  const { runTurn } = await import('../src/agent.js');
  const { SessionStore } = await import('../src/session.js');
  const { LocalTools } = await import('../src/tools/local.js');
  const { fakeUi, tmpdir } = await import('./helpers.js');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const truncated = anthropicStop('max_tokens', [
    'event: content_block_start\ndata: {"index":0,"content_block":{"type":"tool_use","id":"tu1","name":"write_file"}}\n\n',
    'event: content_block_delta\ndata: {"index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"big.js\\",\\"content\\":\\"很长很"}}\n\n',
  ]);
  const ok = anthropicStop('end_turn', ['event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"好的，分开写"}}\n\n']);
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const c of bodies.length === 1 ? truncated : ok) res.write(c);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const root = tmpdir();
    const store = new SessionStore(root);
    const ctx = {
      ui: fakeUi(), api: null, root, mode: 'auto', maxRounds: 10,
      modelClient: new DirectModel({ protocol: 'anthropic', url: `http://127.0.0.1:${server.address().port}/v1/messages`, model: 'claude-x' }),
      local: new LocalTools({ root }), store, session: store.create(), messages: [],
      allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
      system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
      model: { id: null, label: 'claude-x', modelName: 'claude-x', toolCalling: true, effectiveContextWindow: 64_000 },
    };
    const result = await runTurn(ctx, '写一个大文件');
    assert.equal(fs.existsSync(path.join(root, 'big.js')), false, '半截的调用不能执行');
    assert.equal(bodies.length, 2);
    const back = JSON.stringify(bodies[1].messages.at(-1));
    assert.match(back, /被截断/, back);
    assert.match(back, /append/, back);
    assert.equal(result.finalText, '好的，分开写');
  } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
});

test('跟随本地模型配置，直连保留图片、档位与调用方上限，回报实际发送的上限',async t=>{
  const {sourceModel}=await import('../src/local-gateway.js');
  const p=await fakeProvider(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n']);
  t.after(()=>p.close());
  const model=sourceModel({app:'codex',protocol:'openai',url:p.url,catalog:[]},
    {id:'deepseek-v4.1-flash',contextWindow:64000});
  const content=[{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}];
  const events=await collect(new DirectModel(model.local),{messages:[{role:'user',content}],reasoning:'max',maxTokens:4096});
  assert.deepEqual([model.effectiveContextWindow,p.seen[0].body.messages[0].content,p.seen[0].body.reasoning_effort,
    p.seen[0].body.temperature,p.seen[0].body.max_tokens,events.at(-1).data.maxTokens],[64000,content,'max',undefined,4096,4096]);
});
