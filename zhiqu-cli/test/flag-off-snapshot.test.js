// 开关关闭（默认）时，系统提示与工具清单必须和改动前逐字一致。
// 快照由改动前的 HEAD（未加 --unsafe-full-access）生成，见 test/fixtures/flag-off-snapshot.json。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { systemText, toolset } from '../src/agent.js';
import { LocalTools } from '../src/tools/local.js';

const normalize = (s) => s
  .replace(/今天：\d{4}-\d{2}-\d{2}/g, '今天：<DATE>')
  .replace(/系统：(macOS|Linux|Windows)/g, '系统：<OS>');

test('开关关闭：系统提示与工具清单与改动前快照逐字一致', () => {
  const root = '/tmp/zhiqu-snapshot-workspace';
  const local = new LocalTools({ root, sandbox: { kind: 'bwrap', binary: '/usr/bin/bwrap' } });
  local.chrome = false;
  const ctx = {
    mode: 'auto', exec: true, execReadOnly: false, local,
    system: { text: 'SNAP' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    session: { id: 'snap' }, messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
  };
  const actual = { system: normalize(systemText(ctx)), tools: toolset(ctx).map((t) => t.schema) };
  const expected = JSON.parse(fs.readFileSync(new URL('./fixtures/flag-off-snapshot.json', import.meta.url), 'utf8'));
  assert.equal(actual.system, expected.system);
  assert.deepEqual(actual.tools, expected.tools);
});
