// 跟随 Claude Code / Codex 的模型配置：CC Switch（和它的魔改版 AIS Switch）写进各家 agent 配置的「当前启用的供应商」，
// zhiqu 照着读、模型进 /model、请求从这台电脑直发；谁在管从它们的数据库认出来，只用来写说明。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DirectModel, responsesEffort, toResponsesInput } from '../src/direct.js';
import { findSources, followedModels, followedSummary, legacyModelId, listSourceModels, parseSimpleToml, readClaudeCode, readCodex, sameUrl, sourceModel, switchToolName, whoManages } from '../src/local-gateway.js';
import { slash } from '../src/cli.js';
import { fakeUi, tmpdir } from './helpers.js';

let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { sqlite = null; }

/** Claude Code 的配置：照这台电脑上 AIS Switch 真写的那份 ~/.claude/settings.json 的形状 */
function claudeHome(home, env) {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env, permissions: { allow: [] } }));
  return home;
}

/** Codex 的配置：照 AIS Switch 真写的那份 ~/.codex/config.toml 的形状（截了用得到的几段） */
function codexHome(home, { baseUrl = 'http://127.0.0.1:15721/codex/v1', wire = 'responses', catalog = true, auth = null, extra = '' } = {}) {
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
    extra,
    '',
    '[projects."/Users/x/项目"]',
    'trust_level = "trusted"',
  ].join('\n'));
  if (auth) fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(auth));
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

/** CC Switch 一族的数据库：照 ~/.cc-switch/cc-switch.db 真的表结构（providers / proxy_config 用得到的列） */
function switchDb(home, dirName, { providers = [], proxies = [] } = {}) {
  const dir = path.join(home, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const db = new sqlite.DatabaseSync(path.join(dir, 'cc-switch.db'));
  db.exec(`CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, category TEXT, created_at INTEGER,
    sort_index INTEGER, notes TEXT, icon TEXT, icon_color TEXT, meta TEXT, is_current BOOLEAN, in_failover_queue BOOLEAN, cost_multiplier TEXT,
    limit_daily_usd TEXT, limit_monthly_usd TEXT, provider_type TEXT)`);
  db.exec(`CREATE TABLE proxy_config (app_type TEXT, proxy_enabled INTEGER, listen_address TEXT, listen_port INTEGER, enable_logging INTEGER,
    enabled INTEGER, auto_failover_enabled INTEGER, max_retries INTEGER, live_takeover_active INTEGER)`);
  const ins = db.prepare('INSERT INTO providers (id, app_type, name, settings_config, is_current) VALUES (?, ?, ?, ?, ?)');
  providers.forEach((p, i) => ins.run(`p${i}`, p.app, p.name, JSON.stringify(p.config), p.current ? 1 : 0));
  const px = db.prepare('INSERT INTO proxy_config (app_type, proxy_enabled, listen_address, listen_port, enable_logging, enabled, auto_failover_enabled, max_retries, live_takeover_active) VALUES (?, ?, ?, ?, 1, ?, 0, 3, 0)');
  for (const p of proxies) px.run(p.app, p.enabled ? 1 : 0, p.address || '127.0.0.1', p.port || 15721, p.enabled ? 1 : 0);
  db.close();
}

const AIS_CLAUDE_ENV = {
  ANTHROPIC_AUTH_TOKEN: 'PROXY_MANAGED', ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5[1M]', ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'claude-opus-5-5(llm-gateway)',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5[1M]', ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'claude-sonnet-5(llm-gateway)',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-5-5', ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'claude-haiku-5-5(llm-gateway)',
  API_TIMEOUT_MS: '600000',
};

test('TOML：段名带引号和点、数组 / 内联表跳过，拿到 model_provider 和供应商那一段', () => {
  const cfg = parseSimpleToml(fs.readFileSync(path.join(codexHome(tmpdir()), '.codex', 'config.toml'), 'utf8'));
  assert.equal(cfg.model_provider, 'custom');
  assert.equal(cfg.model_providers.custom.base_url, 'http://127.0.0.1:15721/codex/v1');
  assert.equal(cfg.model_providers.custom.requires_openai_auth, true);
  assert.equal(cfg.projects['/Users/x/项目'].trust_level, 'trusted');
  assert.equal(cfg.notify, undefined);
});

test('Claude Code：ANTHROPIC_BASE_URL 是哪就发到哪（远端供应商也认），模型名去掉 [1M]、窗口按 100 万，AUTH_TOKEN 走 Bearer', () => {
  const s = readClaudeCode({ home: claudeHome(tmpdir(), AIS_CLAUDE_ENV), env: {} });
  assert.equal(s.url, 'http://127.0.0.1:15721/v1/messages');
  assert.equal(s.protocol, 'anthropic');
  assert.equal(s.authHeader, 'bearer');
  assert.deepEqual(s.models.map((m) => [m.id, m.label, m.contextWindow]), [
    ['claude-opus-5-5', 'claude-opus-5-5(llm-gateway)', 1000000],
    ['claude-sonnet-5', 'claude-sonnet-5(llm-gateway)', 1000000],
    ['claude-haiku-5-5', 'claude-haiku-5-5(llm-gateway)', 200000],
  ]);
  // CC Switch 最常见的：远端第三方供应商、只给 API_KEY
  const remote = readClaudeCode({ home: claudeHome(tmpdir(), { ANTHROPIC_BASE_URL: 'https://node-cf.sssaicodeapi.com/api/', ANTHROPIC_API_KEY: 'sk-x', ANTHROPIC_MODEL: 'claude-sonnet-5' }), env: {} });
  assert.equal(remote.url, 'https://node-cf.sssaicodeapi.com/api/v1/messages');
  assert.equal(remote.authHeader, 'x-api-key');
  assert.equal(remote.key, 'sk-x');
  assert.equal(readClaudeCode({ home: claudeHome(tmpdir(), { API_TIMEOUT_MS: '1' }), env: {} }), null, '没有 BASE_URL：官方登录那条路，zhiqu 用不了');
  assert.equal(readClaudeCode({ home: tmpdir(), env: {} }), null);
});

test('Codex：model_provider 那一段的 base_url / wire_api；鉴权照 Codex（env_key、auth.json），都没有就不带', () => {
  const s = readCodex({ home: codexHome(tmpdir()), env: {} });
  assert.equal(s.protocol, 'responses');
  assert.equal(s.url, 'http://127.0.0.1:15721/codex/v1/responses');
  assert.equal(s.key, '', '不再写死 AIS 的占位符');
  const chat = readCodex({ home: codexHome(tmpdir(), { baseUrl: 'https://api.deepseek.com', wire: 'chat', catalog: false, extra: 'env_key = "DEEPSEEK_KEY"' }), env: { DEEPSEEK_KEY: 'sk-d' } });
  assert.equal(chat.protocol, 'openai');
  assert.equal(chat.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(chat.key, 'sk-d');
  const withAuth = readCodex({ home: codexHome(tmpdir(), { auth: { OPENAI_API_KEY: 'sk-o' } }), env: {} });
  assert.equal(withAuth.key, 'sk-o');
  assert.equal(readCodex({ home: tmpdir(), env: {} }), null);
});

test('认出是谁在管：CC Switch 启用的供应商地址对得上就写它的名字，AIS Switch 的本机代理按端口认；都不对就不写', { skip: !sqlite && '这个 Node 没有 node:sqlite' }, async () => {
  const home = tmpdir();
  claudeHome(home, { ANTHROPIC_BASE_URL: 'https://node-cf.sssaicodeapi.com/api', ANTHROPIC_AUTH_TOKEN: 't' });
  switchDb(home, '.cc-switch', {
    providers: [
      { app: 'claude', name: 'Claude Official', config: { env: {} } },
      { app: 'claude', name: 'SSSAiCode', current: true, config: { env: { ANTHROPIC_BASE_URL: 'https://node-cf.sssaicodeapi.com/api/' } } },
    ],
    proxies: [{ app: 'claude', enabled: false }],
  });
  switchDb(home, '.ais-switch', {
    providers: [{ app: 'claude', name: 'default', current: true, config: { env: {} } }],
    proxies: [{ app: 'claude', enabled: true, port: 15721 }, { app: 'codex', enabled: true, port: 15721 }],
  });
  const cc = await whoManages(readClaudeCode({ home, env: {} }), { home, sqlite });
  assert.deepEqual(cc, { tool: 'CC Switch', provider: 'SSSAiCode', proxy: false });
  // 切到 AIS 的本机代理：配置指向它开着的端口
  claudeHome(home, AIS_CLAUDE_ENV);
  assert.deepEqual(await whoManages(readClaudeCode({ home, env: {} }), { home, sqlite }), { tool: 'AIS Switch', provider: '', proxy: true });
  codexHome(home);
  assert.deepEqual(await whoManages(readCodex({ home, env: {} }), { home, sqlite }), { tool: 'AIS Switch', provider: '', proxy: true });
  // 手配的：谁都对不上
  claudeHome(home, { ANTHROPIC_BASE_URL: 'https://api.example.com', ANTHROPIC_API_KEY: 'k' });
  assert.equal(await whoManages(readClaudeCode({ home, env: {} }), { home, sqlite }), null);
  // 没有 node:sqlite（老 Node）：不写是谁，照样能用
  assert.equal(await whoManages(readClaudeCode({ home, env: {} }), { home, sqlite: null }), null);
});

test('说明怎么写：模型的出处一眼看得出，启动页一句话合并同一个工具', async () => {
  const home = codexHome(claudeHome(tmpdir(), AIS_CLAUDE_ENV));
  const get = async () => ({ status: 200, text: JSON.stringify({ data: [{ id: 'llm-gateway--deepseek-v4-pro' }, { id: 'deepseek--deepseek-flash' }] }) });
  const sources = await findSources({ home, env: {}, sqlite: null });
  for (const s of sources) s.manager = { tool: 'AIS Switch', provider: '', proxy: true };
  const models = (await Promise.all(sources.map((s) => listSourceModels(s, { get })))).flat();
  assert.deepEqual(models.map((m) => m.id), ['claude:claude-opus-5-5', 'claude:claude-sonnet-5', 'claude:claude-haiku-5-5', 'codex:llm-gateway--deepseek-v4-pro', 'codex:deepseek--deepseek-flash']);
  assert.equal(models[0].label, 'claude-opus-5-5(llm-gateway)');
  assert.equal(models[0].local.via, '跟随 Claude Code · AIS Switch 本机代理');
  assert.equal(models[3].label, 'deepseek-v4-pro (LLM Gateway)', 'Codex 模型目录里的显示名');
  assert.deepEqual(models[3].local.efforts, ['high', 'xhigh']);
  assert.ok(!models.some((m) => /本机网关|· 本机$/.test(m.label)), '不再是 AIS 专用的说法');
  assert.equal(followedSummary(models), '跟随 AIS Switch 本机代理：Claude Code 3 个、Codex 2 个模型，/model 里选（请求从这台电脑直接发）');
  sources[0].manager = { tool: 'CC Switch', provider: 'SSSAiCode', proxy: false };
  sources[1].manager = null;
  const mixed = (await Promise.all(sources.map((s) => listSourceModels(s, { get })))).flat();
  assert.equal(mixed[0].local.via, '跟随 Claude Code · CC Switch：SSSAiCode');
  assert.equal(followedSummary(mixed), 'Claude Code（CC Switch：SSSAiCode） 3 个、Codex 2 个模型也能用，/model 里选（请求从这台电脑直接发）');
  sources[0].manager = null;
  const plain = (await Promise.all(sources.map((s) => listSourceModels(s, { get })))).flat();
  assert.equal(followedSummary(plain), '跟随 Claude Code / Codex 的配置：Claude Code 3 个、Codex 2 个模型，/model 里选（请求从这台电脑直接发）');
  assert.equal(followedSummary([]), '');
});

test('Codex 的 /models 列不出来就用配置里的 model；显式关掉、跑测试时不碰真配置', async () => {
  const s = readCodex({ home: codexHome(tmpdir(), { catalog: false }), env: {} });
  s.manager = null;
  const models = await listSourceModels(s, { get: async () => { throw new Error('ECONNREFUSED'); } });
  assert.deepEqual(models.map((m) => m.id), ['codex:llm-gateway--gpt-6.2-sol']);
  assert.equal(models[0].contextWindowTokens, 128000);
  const home = codexHome(claudeHome(tmpdir(), AIS_CLAUDE_ENV));
  assert.deepEqual(await findSources({ home, env: { ZHIQU_FOLLOW_AGENTS: 'off' } }), []);
  assert.deepEqual(await followedModels(), [], 'node --test 下默认不读这台电脑的 ~/.claude、~/.codex');
});

test('小工具：同一个地址、工具名、1.0.1 的旧 id', () => {
  assert.equal(sameUrl('https://A.com/api/', 'https://a.com/api'), true);
  assert.equal(sameUrl('https://a.com/api', 'https://a.com/api/v1'), false);
  assert.equal(switchToolName('.cc-switch'), 'CC Switch');
  assert.equal(switchToolName('.ais-switch'), 'AIS Switch');
  assert.equal(legacyModelId('local:llm-gateway--gpt-6.2-sol'), 'codex:llm-gateway--gpt-6.2-sol');
  assert.equal(legacyModelId(7), 7);
  const m = sourceModel({ app: 'codex', appName: 'Codex', protocol: 'responses', url: 'u', key: '', authHeader: 'bearer', catalog: [], manager: null }, { id: 'x--y', label: 'x--y', contextWindow: 0 });
  assert.equal(m.label, 'x--y');
  assert.equal(m.contextWindowTokens, 128000);
  assert.equal(m.local.via, '跟随 Codex');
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

test('/model 把服务器的和跟随 Claude Code / Codex 的模型列在一起；选了就从这台电脑直发，选回服务器的就走网关', async () => {
  const home = codexHome(claudeHome(tmpdir(), AIS_CLAUDE_ENV));
  const saved = Object.fromEntries(['HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'ZHIQU_FOLLOW_AGENTS', 'ZHIQU_HOME'].map((k) => [k, process.env[k]]));
  // Codex 那边：一个只回 /models 的假代理
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'llm-gateway--deepseek-v4-pro' }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const cfg = path.join(home, '.codex', 'config.toml');
  fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace('http://127.0.0.1:15721/codex/v1', `http://127.0.0.1:${server.address().port}/codex/v1`));
  process.env.CODEX_HOME = path.join(home, '.codex');
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  process.env.ZHIQU_FOLLOW_AGENTS = 'on';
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
    ctx.ui.pick = async (options) => { offered = options; return options.items.find((i) => i.value.id === 'claude:claude-sonnet-5').value; };
    await slash(ctx, '/model');
    assert.deepEqual(offered.items.map((i) => i.label), ['Deepseek1（我的）', 'claude-opus-5-5(llm-gateway)', 'claude-sonnet-5(llm-gateway)', 'claude-haiku-5-5(llm-gateway)', 'deepseek-v4-pro (LLM Gateway)']);
    assert.match(offered.items[0].description, /^服务器/);
    assert.match(offered.items[1].description, /^跟随 Claude Code/);
    assert.match(offered.items[4].description, /^跟随 Codex/);
    assert.equal(ctx.model.id, 'claude:claude-sonnet-5');
    assert.ok(ctx.modelClient instanceof DirectModel);
    assert.equal(ctx.modelClient.protocol, 'anthropic');
    assert.equal(ctx.modelClient.url, 'http://127.0.0.1:15721/v1/messages');
    assert.equal(ctx.modelClient.model, 'claude-sonnet-5', '[1M] 不发出去');
    assert.deepEqual(ctx.modelClient.headers().Authorization, 'Bearer PROXY_MANAGED', '和 Claude Code 一样走 Bearer');
    ctx.ui.pick = async (options) => options.items.find((i) => i.value.id === 'codex:llm-gateway--deepseek-v4-pro').value;
    await slash(ctx, '/model');
    assert.equal(ctx.modelClient.protocol, 'responses');
    assert.equal(ctx.modelClient.headers().Authorization, undefined, 'Codex 那边没有 key 就不带');
    ctx.ui.pick = async (options) => options.items[0].value;
    await slash(ctx, '/model');
    assert.equal(ctx.model.id, 7);
    assert.equal(ctx.modelClient, null, '选回服务器的模型：不再直发');
  } finally {
    await new Promise((r) => server.close(r));
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
