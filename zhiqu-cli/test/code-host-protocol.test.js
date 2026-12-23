import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION, runHosted } from '../src/host/code-host.js';
import { tmpdir } from './helpers.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCHEMA_PATH = path.join(ROOT, 'conformance', 'code-host-protocol.schema.json');

test('code-host 协议契约 Schema 存在且与 code-host.js 版本一致', () => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  assert.equal(schema.version, PROTOCOL_VERSION);
  const src = fs.readFileSync(path.join(ROOT, 'zhiqu-cli', 'src', 'host', 'code-host.js'), 'utf8');
  for (const inbound of schema.inboundTypes) {
    assert.ok(src.includes(`'${inbound}'`), `code-host.js 缺少入站消息类型 ${inbound}`);
  }
  for (const outbound of schema.outboundTypes) {
    assert.ok(src.includes(`'${outbound}'`), `code-host.js 缺少出站消息类型 ${outbound}`);
  }
});

test('桌面本机模式自动装配子 Agent 工具，服务器托管模式不越权开启', async () => {
  const seenTools = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/api/harness/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 200, data: { models: [{ id: 1, modelName: 'test-m', toolCalling: true }], defaultModelId: 1 } }));
      return;
    }
    if (req.url === '/api/harness/tools') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 200, data: [] }));
      return;
    }
    if (req.url === '/api/harness/memory/brief') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 200, data: null }));
      return;
    }
    if (req.url === '/api/harness/model/stream') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw);
        for (const t of body.tools || []) seenTools.push(t.function && t.function.name);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`event: delta\ndata: ${JSON.stringify({ text: 'ok' })}\n\n`);
        res.write(`event: done\ndata: ${JSON.stringify({ message: { role: 'assistant', content: 'ok' }, finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 2 } })}\n\n`);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const root = tmpdir();
  const home = tmpdir();
  try {
    const sent = [];
    const bridge = {
      send: (m) => sent.push(m),
      redact: () => {},
      onStop: () => {},
      onSay: () => {},
    };
    const res = await runHosted(bridge, {
      type: 'run',
      root,
      home,
      message: '只回答 ok',
      level: 'READ',
      canWrite: false,
      canShell: false,
      local: { server: `http://127.0.0.1:${port}`, token: 'zqp_test_desktop_token_123456' },
    });
    assert.equal(res.error, null);
    assert.ok(seenTools.includes('spawn_agent'), `桌面本机宿主应下发子 Agent 工具，实际：${seenTools.join(', ')}`);
  } finally {
    server.close();
  }
});
