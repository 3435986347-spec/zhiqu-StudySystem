import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpManager } from '../src/mcp.js';
import { tmpdir, write } from './helpers.js';

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mock-mcp-robust.cjs');
const tool = (name) => ({ name, inputSchema: { type: 'object', properties: {} } });

async function manager(tools, startFile) {
  const root = tmpdir();
  const home = tmpdir();
  write(home, 'mcp.json', JSON.stringify({ mcpServers: { demo: {
    command: process.execPath, args: [fixture], env: { MOCK_TOOLS: JSON.stringify(tools), START_FILE: startFile || '' },
  } } }));
  const mcp = new McpManager({ root, userDir: home });
  await mcp.start({ timeoutMs: 5000 });
  assert.equal(mcp.status()[0].status, 'ready', JSON.stringify(mcp.status()));
  return mcp;
}

test('清洗或截断后撞名：每个工具都有稳定且唯一的名字，明确报告，不路由到先到先得的那一个', async () => {
  const longA = `prefix.${'a'.repeat(80)}`;
  const longB = `prefix_${'a'.repeat(79)}b`;
  const mcp = await manager([tool('same.name'), tool('same_name'), tool(longA), tool(longB)]);
  try {
    const schemas = mcp.schemas();
    const names = schemas.map((s) => s.function.name);
    assert.equal(new Set(names).size, 4, names.join('\n'));
    assert.ok(names.every((n) => n.length <= 64));
    assert.match(mcp.errors.join('\n'), /撞车/);
    for (let i = 0; i < names.length; i++) {
      const again = mcp.schemas()[i].function.name;
      assert.equal(again, names[i], '同一个工具的名字稳定');
      const r = await mcp.call(names[i], {});
      assert.equal(r.error, undefined, r.error);
    }
  } finally { mcp.close(); }
});

test('stdio 进程退出：当前调用报错、不自动重放；下一次调用先重连再做', async () => {
  const startFile = path.join(tmpdir(), 'starts.txt');
  const mcp = await manager([tool('crash'), tool('echo')], startFile);
  try {
    const crashed = await mcp.call('mcp__demo__crash', {});
    assert.match(crashed.error, /退出码 17/);
    assert.equal(fs.readFileSync(startFile, 'utf8').trim().split('\n').length, 1, '失败的那次不重放');
    const echo = await mcp.call('mcp__demo__echo', {});
    assert.equal(echo.error, undefined, echo.error);
    assert.match(echo.content, /echo:\d+/);
    assert.equal(fs.readFileSync(startFile, 'utf8').trim().split('\n').length, 2, '下一次调用重新起了一个进程');
    assert.equal(mcp.status()[0].status, 'ready');
  } finally { mcp.close(); }
});

test('stdio 没有换行的一行有 1 MiB 上限：明确报错并断开，下一次调用还能重连', async () => {
  const startFile = path.join(tmpdir(), 'starts.txt');
  const mcp = await manager([tool('flood'), tool('echo')], startFile);
  try {
    const flooded = await mcp.call('mcp__demo__flood', {});
    assert.match(flooded.error, /单行.*1\s*MiB|单行.*1048576|超过.*上限/);
    const echo = await mcp.call('mcp__demo__echo', {});
    assert.equal(echo.error, undefined, echo.error);
    assert.equal(fs.readFileSync(startFile, 'utf8').trim().split('\n').length, 2);
  } finally { mcp.close(); }
});
