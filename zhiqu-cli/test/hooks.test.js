import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { collectHooks, runHookEvent } from '../src/hooks.js';
import { runTurn } from '../src/agent.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

function makeCtx(root, replies) {
  const store = new SessionStore(root);
  return {
    ui: fakeUi(), api: fakeApi(replies), root, mode: 'auto', maxRounds: 6,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, delete: false, tasks: false, mcp: new Set() },
    usage: { prompt: 0, completion: 0, cached: 0 }, changedFiles: new Set(),
    system: { text: 's' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: 'm', effectiveContextWindow: 64000 },
  };
}

test('没信任的项目 hook 不跑；用户级的照跑。退出码 2 拦住工具，PostToolUse 的说明附在结果后面', async () => {
  const root = tmpdir();
  write(root, '.zhiqu/settings.json', JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'write_file', command: 'exit 2' }] },
  }));
  assert.equal(collectHooks({ root, trusted: false, user: {} }).length, 0);
  write(root, '.zhiqu/settings.json', '{}\n');
  const deny = path.join(root, 'deny.js');
  fs.writeFileSync(deny, 'let s=""; process.stdin.on("data", (d) => { s += d; }); process.stdin.on("end", () => { if (!JSON.parse(s).tool_name) process.exit(1); process.stderr.write("不要写"); process.exit(2); });\n');
  const note = path.join(root, 'note.js');
  fs.writeFileSync(note, 'process.stdout.write(JSON.stringify({ additionalContext: "格式化过了" }));\n');
  const hooks = collectHooks({
    root, trusted: true,
    user: { hooks: {
      PreToolUse: [{ matcher: 'write_file', command: `node ${JSON.stringify(deny)}` }],
      PostToolUse: [{ matcher: 'read_file', command: `node ${JSON.stringify(note)}` }],
    } },
  });
  assert.equal(hooks.length, 2);
  const blocked = makeCtx(root, [{ calls: [{ name: 'write_file', args: { path: 'a.js', content: 'x' } }] }, { text: '好' }]);
  blocked.hooks = hooks;
  await runTurn(blocked, '写');
  assert.equal(fs.existsSync(path.join(root, 'a.js')), false);
  assert.match(blocked.messages.find((m) => m.role === 'tool').content, /hook 拦住了/);
  assert.match(blocked.messages.find((m) => m.role === 'tool').content, /不要写/);

  write(root, 'b.js', 'ok\n');
  const read = makeCtx(root, [{ calls: [{ name: 'read_file', args: { path: 'b.js' } }] }, { text: '好' }]);
  read.hooks = hooks;
  await runTurn(read, '读');
  assert.match(read.messages.find((m) => m.role === 'tool').content, /格式化过了/);
  const direct = await runHookEvent(hooks, 'PreToolUse', { name: 'read_file', args: {}, root });
  assert.equal(direct.deny, false);
});
