// 本机模型网关：照 AIS Switch（CC Switch 魔改）给 Codex 写的配置找到本机网关，模型进 /model，请求走 Responses 直发。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DirectModel, responsesEffort, toResponsesInput } from '../src/direct.js';
import { findLocalGateway, isLoopbackUrl, listLocalModels, localModel, parseSimpleToml } from '../src/local-gateway.js';
import { slash } from '../src/cli.js';
import { fakeUi, tmpdir } from './helpers.js';

/** 照这台电脑上 AIS Switch 真写的那份 ~/.codex/config.toml 的形状（截了用得到的几段） */
function codexHome({ baseUrl = 'http://127.0.0.1:15721/codex/v1', wire = 'responses', catalog = true } = {}) {
  const home = tmpdir();
  const dir = path.join(home, '.codex');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.toml'), [
    'approval_policy = "never"',
    'model = "llm-gateway--gpt-6.2-sol"',
    'openai_base_url = "http://127.0.0.1:11434/api/codex/v1"',
    'model_provider = "custom"',
    catalog ? `model_catalog_json = "${path.join(dir, 'ais-switch-model-catalog.json')}"` : '',
    'notify = ["/a/b", "turn-ended"]',
    '',
    '[mcp_servers.node_repl]',
    'args = []',
    '',
    '[model_providers]',
    '',
    '[model_providers.custom]',
    'name = "AIS Switch Proxy"',
    `base_url = "${baseUrl}"`,
    `wire_api = "${wire}"`,
    'requires_openai_auth = true',
    '',
    '[projects."/Users/x/项目"]',
    'trust_level = "trusted"',
  ].join('\n'));
  if (catalog) {
    fs.writeFileSync(path.join(dir, 'ais-switch-model-catalog.json'), JSON.stringify({
      models: [
        { slug: 'llm-gateway--deepseek-v4-pro', display_name: 'deepseek-v4-pro (LLM Gateway)', context_window: 1000000, input_modalities: ['text', 'image'],
          supported_reasoning_levels: [{ effort: 'high' }, { effort: 'xhigh' }] },
      ],
      __ais_route_sources: {},
    }));
  }
  return home;
}

test('TOML：段名带引号和点、数组 / 内联表跳过，拿到 model_provider 和供应商那一段', () => {
  const cfg = parseSimpleToml(fs.readFileSync(path.join(codexHome(), '.codex', 'config.toml'), 'utf8'));
  assert.equal(cfg.model_provider, 'custom');
  assert.equal(cfg.model_providers.custom.base_url, 'http://127.0.0.1:15721/codex/v1');
  assert.equal(cfg.model_providers.custom.requires_openai_auth, true);
  assert.equal(cfg.projects['/Users/x/项目'].trust_level, 'trusted');
  assert.equal(cfg.notify, undefined);
});

test('只认本机回环地址：公司内网、公网、别的协议都不算「只在本机生效」', () => {
  for (const ok of ['http://127.0.0.1:15721/codex/v1', 'http://localhost:8080', 'http://[::1]:1/x', 'http://127.1.2.3/']) assert.equal(isLoopbackUrl(ok), true, ok);
  for (const no of ['http://10.0.0.5:15721', 'https://api.openai.com/v1', 'http://127.0.0.1.evil.com/', 'file:///tmp/x', 'not a url']) assert.equal(isLoopbackUrl(no), false, no);
});

test('找到 AIS 给 Codex 配的本机网关；不是本机地址、不是 responses、显式关掉都当没有', () => {
  const g = findLocalGateway({ home: codexHome(), env: {} });
  assert.equal(g.name, 'AIS Switch Proxy');
  assert.equal(g.url, 'http://127.0.0.1:15721/codex/v1/responses');
  assert.equal(g.modelsUrl, 'http://127.0.0.1:15721/codex/v1/models');
  assert.equal(g.key, 'PROXY_MANAGED');
  assert.equal(findLocalGateway({ home: codexHome({ baseUrl: 'https://gateway.corp.example/v1' }), env: {} }), null);
  assert.equal(findLocalGateway({ home: codexHome({ wire: 'chat' }), env: {} }), null);
  assert.equal(findLocalGateway({ home: codexHome(), env: { ZHIQU_LOCAL_GATEWAY: 'off' } }), null);
  assert.equal(findLocalGateway({ home: tmpdir(), env: {} }), null, '没装 Codex / AIS');
});

test('模型清单来自网关的 /models，名字、窗口、思考档位来自模型目录；拿不到就是空的', async () => {
  const g = findLocalGateway({ home: codexHome(), env: {} });
  const seen = [];
  const get = async (url, opts) => { seen.push({ url, opts }); return { status: 200, text: JSON.stringify({ object: 'list', data: [{ id: 'llm-gateway--deepseek-v4-pro' }, { id: 'deepseek--deepseek-flash' }] }) }; };
  const models = await listLocalModels(g, { get });
  assert.equal(seen[0].url, 'http://127.0.0.1:15721/codex/v1/models');
  assert.equal(seen[0].opts.headers.Authorization, 'Bearer PROXY_MANAGED');
  assert.deepEqual(models.map((m) => m.id), ['local:llm-gateway--deepseek-v4-pro', 'local:deepseek--deepseek-flash']);
  assert.equal(models[0].label, 'deepseek-v4-pro (LLM Gateway) · 本机');
  assert.equal(models[0].contextWindowTokens, 1000000);
  assert.deepEqual(models[0].local.efforts, ['high', 'xhigh']);
  assert.equal(models[1].label, 'deepseek--deepseek-flash · 本机', '目录里没有的照 id 显示');
  assert.deepEqual(await listLocalModels(g, { get: async () => { throw new Error('ECONNREFUSED'); } }), []);
  assert.deepEqual(await listLocalModels(g, { get: async () => ({ status: 502, text: '' }) }), []);
  assert.deepEqual(await listLocalModels(null), []);
});

test('思考档位取这个模型认的最近一档；instant 不发', () => {
  assert.equal(responsesEffort('medium', ['high', 'xhigh']), 'high');
  assert.equal(responsesEffort('max', ['high', 'xhigh']), 'xhigh');
  assert.equal(responsesEffort('extra', ['low', 'medium', 'high', 'xhigh', 'max']), 'xhigh');
  assert.equal(responsesEffort('max', []), 'max');
  assert.equal(responsesEffort('instant', ['high']), null);
  assert.equal(responsesEffort(null, ['high']), null);
});

test('历史翻成 Responses 的 input：system → instructions，工具调用 / 结果配对，推理只回给同一个模型', () => {
  const thought = { type: 'reasoning', summary: [{ type: 'summary_text', text: '先查时间' }] };
  const { instructions, input } = toResponsesInput([
    { role: 'system', content: '你是助手' },
    { role: 'user', content: [{ type: 'text', text: '几点了' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    { role: 'assistant', content: '我查一下', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '{}' } }],
      reasoning_blocks: [thought], reasoning_model: 'llm-gateway--deepseek-v4-pro' },
    { role: 'tool', tool_call_id: 'call_1', content: '16:40' },
  ], 'llm-gateway--deepseek-v4-pro');
  assert.equal(instructions, '你是助手');
  assert.deepEqual(input[0], { role: 'user', content: [{ type: 'input_text', text: '几点了' }, { type: 'input_image', image_url: 'data:image/png;base64,AAAA' }] });
  assert.deepEqual(input[1], thought);
  assert.deepEqual(input[2], { role: 'assistant', content: [{ type: 'output_text', text: '我查一下' }] });
  assert.deepEqual(input[3], { type: 'function_call', call_id: 'call_1', name: 'get_time', arguments: '{}' });
  assert.deepEqual(input[4], { type: 'function_call_output', call_id: 'call_1', output: '16:40' });
  const other = toResponsesInput([{ role: 'assistant', content: 'x', reasoning_blocks: [thought], reasoning_model: 'a' }], 'b');
  assert.ok(!other.input.some((i) => i.type === 'reasoning'), '别的模型想的不回放');
});

/** 照 AIS 真回的 Responses 流（2026-12-02 抓的，llm-gateway--deepseek-v4-pro，去掉了重复的分片） */
const REAL_STREAM = [
  ['response.created', { type: 'response.created', sequence_number: 0, response: { status: 'in_progress', output: [] } }],
  ['response.output_item.added', { type: 'response.output_item.added', sequence_number: 2, output_index: 0, item: { type: 'reasoning', id: 'rs_1', status: 'in_progress', summary: [] } }],
  ['response.reasoning_text.delta', { type: 'response.reasoning_text.delta', output_index: 0, delta: 'The user wants' }],
  ['response.reasoning_text.delta', { type: 'response.reasoning_text.delta', output_index: 0, delta: ' the time.' }],
  ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs_1', status: 'completed', summary: [{ type: 'summary_text', text: 'The user wants the time.' }] } }],
  ['response.output_item.added', { type: 'response.output_item.added', output_index: 1, item: { type: 'message', id: 'msg_1', role: 'assistant', content: [] } }],
  ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 1, delta: '你好！' }],
  ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 1, delta: '我查一下时间。' }],
  ['response.output_item.added', { type: 'response.output_item.added', output_index: 2, item: { type: 'function_call', id: 'fc_1', status: 'in_progress', name: 'get_time', call_id: 'call_e022', arguments: '' } }],
  ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 2, delta: '{"tz":' }],
  ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', output_index: 2, delta: '"UTC"}' }],
  ['response.output_item.done', { type: 'response.output_item.done', output_index: 2, item: { type: 'function_call', id: 'fc_1', status: 'completed', name: 'get_time', call_id: 'call_e022', arguments: '{"tz":"UTC"}' } }],
  ['response.completed', { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 294, output_tokens: 72, total_tokens: 366, input_tokens_details: { cached_tokens: 128 }, output_tokens_details: { reasoning_tokens: 37 } } } }],
].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

async function fakeGateway(chunks) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const c of chunks) res.write(c);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/codex/v1/responses`, seen, close: () => new Promise((r) => server.close(r)) };
}

test('Responses 流：正文、推理、工具调用、用量都翻成服务器那套事件；请求体是 Responses 的形状', async () => {
  const p = await fakeGateway(REAL_STREAM);
  try {
    const model = new DirectModel({ protocol: 'responses', url: p.url, key: 'PROXY_MANAGED', model: 'llm-gateway--deepseek-v4-pro', efforts: ['high', 'xhigh'] });
    const events = [];
    await model.stream({
      messages: [{ role: 'system', content: '简短回答' }, { role: 'user', content: '几点了' }],
      tools: [{ type: 'function', function: { name: 'get_time', description: '取当前时间', parameters: { type: 'object', properties: {} } } }],
      reasoning: 'medium', maxTokens: 4000,
    }, (name, data) => events.push({ name, data }));
    assert.deepEqual(events.filter((e) => e.name === 'delta').map((e) => e.data.text), ['你好！', '我查一下时间。']);
    assert.equal(events.filter((e) => e.name === 'reasoning').map((e) => e.data.text).join(''), 'The user wants the time.');
    assert.deepEqual(events.filter((e) => e.name === 'tool_call').map((e) => e.data.name), ['get_time']);
    const done = events.find((e) => e.name === 'done').data;
    assert.equal(done.message.content, '你好！我查一下时间。');
    assert.deepEqual(done.message.tool_calls, [{ id: 'call_e022', type: 'function', function: { name: 'get_time', arguments: '{"tz":"UTC"}' } }]);
    assert.equal(done.finishReason, 'tool_calls');
    assert.deepEqual(done.usage, { promptTokens: 294, completionTokens: 72, cachedTokens: 128 });
    assert.equal(done.message.reasoning_model, 'llm-gateway--deepseek-v4-pro');
    assert.equal(done.message.reasoning_blocks[0].type, 'reasoning', '推理项记下来，下一轮原样回给它');
    const sent = p.seen[0];
    assert.equal(sent.url, '/codex/v1/responses');
    assert.equal(sent.headers.authorization, 'Bearer PROXY_MANAGED');
    assert.equal(sent.body.instructions, '简短回答');
    assert.equal(sent.body.stream, true);
    assert.equal(sent.body.store, false);
    assert.equal(sent.body.max_output_tokens, 4000);
    assert.deepEqual(sent.body.reasoning, { effort: 'high' }, 'medium 不在这个模型认的档位里，取最近的 high');
    assert.deepEqual(sent.body.tools, [{ type: 'function', name: 'get_time', description: '取当前时间', parameters: { type: 'object', properties: {} } }]);
  } finally { await p.close(); }
});

test('Responses 流：输出到上限（incomplete / max_output_tokens）认成 length，主循环才知道是截断', async () => {
  const p = await fakeGateway([
    `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: '写到一半' })}\n\n`,
    `event: response.incomplete\ndata: ${JSON.stringify({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 5, output_tokens: 9 } } })}\n\n`,
  ]);
  try {
    const events = [];
    await new DirectModel({ protocol: 'responses', url: p.url, model: 'm' }).stream({ messages: [{ role: 'user', content: 'hi' }] }, (n, d) => events.push({ n, d }));
    assert.equal(events.find((e) => e.n === 'done').d.finishReason, 'length');
  } finally { await p.close(); }
});

test('/model 把服务器的和本机网关的模型列在一起；选本机的就从这台电脑直发，选回服务器的就走网关', async () => {
  const home = codexHome();
  const oldHome = process.env.HOME, oldCodex = process.env.CODEX_HOME, oldFlag = process.env.ZHIQU_LOCAL_GATEWAY, oldZ = process.env.ZHIQU_HOME;
  // 本机网关：一个只回 /models 的假 AIS
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'llm-gateway--deepseek-v4-pro' }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const cfg = path.join(home, '.codex', 'config.toml');
  fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace('http://127.0.0.1:15721/codex/v1', `http://127.0.0.1:${server.address().port}/codex/v1`));
  process.env.CODEX_HOME = path.join(home, '.codex');
  process.env.ZHIQU_LOCAL_GATEWAY = 'on';
  process.env.ZHIQU_HOME = tmpdir();
  try {
    const ui = fakeUi(); ui.interactive = true;
    const remote = [{ id: 7, label: 'Deepseek1（我的）', modelName: 'deepseek-chat', toolCalling: true }];
    const ctx = {
      ui, settings: {}, model: remote[0], models: remote, modelClient: null, effort: 'high', mode: 'ask',
      api: { get: async (url) => (url === '/api/harness/models' ? { models: remote, defaultModelId: 7 } : []) },
      allow: { write: false, run: false }, messages: [], todos: [], agents: null, local: { jobs: { running: () => [], list: () => [] } },
    };
    let offered;
    ctx.ui.pick = async (options) => { offered = options; return options.items.find((i) => i.value.local).value; };
    await slash(ctx, '/model');
    assert.deepEqual(offered.items.map((i) => i.label), ['Deepseek1（我的）', 'deepseek-v4-pro (LLM Gateway) · 本机']);
    assert.match(offered.items[1].description, /本机 AIS Switch Proxy/);
    assert.equal(ctx.model.id, 'local:llm-gateway--deepseek-v4-pro');
    assert.ok(ctx.modelClient instanceof DirectModel);
    assert.equal(ctx.modelClient.protocol, 'responses');
    assert.equal(ctx.modelClient.url, `http://127.0.0.1:${server.address().port}/codex/v1/responses`);
    ctx.ui.pick = async (options) => options.items[0].value;
    await slash(ctx, '/model');
    assert.equal(ctx.model.id, 7);
    assert.equal(ctx.modelClient, null, '选回服务器的模型：不再直发');
  } finally {
    await new Promise((r) => server.close(r));
    for (const [k, v] of [['HOME', oldHome], ['CODEX_HOME', oldCodex], ['ZHIQU_LOCAL_GATEWAY', oldFlag], ['ZHIQU_HOME', oldZ]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('localModel：目录里没有的模型照 id 显示、窗口按保守的 128k', () => {
  const m = localModel({ name: 'G', protocol: 'responses', url: 'u', key: 'k', catalog: [] }, 'x--y');
  assert.equal(m.label, 'x--y · 本机');
  assert.equal(m.contextWindowTokens, 128000);
  assert.deepEqual(m.local, { protocol: 'responses', url: 'u', key: 'k', model: 'x--y', gateway: 'G', efforts: [] });
});
