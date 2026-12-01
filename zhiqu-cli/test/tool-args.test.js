// 工具参数统一按 schema 看（第二百零二轮，docs/harness-upgrade-plan.md M8）。
// 原来缺参数、类型不对全靠每个工具自己查，说法不一：path 给成数字说「不是一个普通文件：123」、depth 给成 "two" 静默忽略，
// regex: "false"（字符串）被当成 true、按正则去搜。现在：
//   1. 先做没有歧义的转换：数字样子的字符串 → 数字，"true" / "false" → 布尔，要字符串却给了只有一项的字符串数组 → 那一项（原来碰巧能跑的照样能跑）；
//   2. 转了还不对的（缺必填、类型对不上）统一回「参数不对，没有执行」+ 这个工具的参数清单，记 guard/schema；
//   3. write_file 缺 content、edit_file 缺 new_string 照旧由工具自己说（第八十六 / 九十二轮专门写的指引）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkToolArgs, runTurn } from '../src/agent.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

function makeCtx(replies, { root = tmpdir(), remoteTools = [] } = {}) {
  const store = new SessionStore(root);
  return {
    ui: fakeUi([]), api: fakeApi(replies), root, mode: 'auto', maxRounds: 10,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools,
    model: { id: 1, label: '假模型', effectiveContextWindow: 64_000 },
  };
}
const lastTool = (ctx) => String(ctx.messages.filter((m) => m.role === 'tool').at(-1).content);
const kinds = (ctx) => fs.readFileSync(ctx.store.file(ctx.session.id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .filter((e) => e.type === 'guard').map((e) => e.kind);
async function callOnce(name, args, opts = {}) {
  const root = opts.root || tmpdir();
  write(root, 'a.js', 'alpha\nbeta\n');
  const ctx = makeCtx([{ calls: [{ name: 'read_file', args: { path: 'a.js' } }] }, { calls: [{ name, args }] }, { text: '好' }], { ...opts, root });
  await runTurn(ctx, '做');
  return ctx;
}

test('缺必填：统一说缺了哪个，附上这个工具的参数清单；不执行；记 guard/schema', async () => {
  const ctx = await callOnce('read_file', {});
  const out = lastTool(ctx);
  assert.match(out, /^参数不对，没有执行：缺少 path/);
  assert.match(out, /read_file 的参数：path（必填，字符串）、offset（整数）、limit（整数）/);
  assert.ok(kinds(ctx).includes('schema'));
});

test('类型对不上、转不过来：path 给成 true、depth 给成 "two"，统一说应当是什么（数字给字符串参数会转成字符串，见下面）', async () => {
  assert.match(lastTool(await callOnce('read_file', { path: true })), /^参数不对，没有执行：path 应当是字符串，实际是布尔值/);
  assert.match(lastTool(await callOnce('list_files', { depth: 'two' })), /^参数不对，没有执行：depth 应当是整数，实际是字符串/);
  assert.match(lastTool(await callOnce('update_todos', { todos: 'x' })), /^参数不对，没有执行：todos 应当是数组/);
});

test('没有歧义的转换：offset: "2" 照读；regex: "false" 不再被当成 true（原来按正则搜，"a.c" 匹配上了 "abc"）', async () => {
  assert.match(lastTool(await callOnce('read_file', { path: 'a.js', offset: '2' })), /第 2–2 行/);
  const root = tmpdir();
  write(root, 'b.txt', 'abc\na.c\n');
  const ctx = await callOnce('search', { query: 'a.c', regex: 'false' }, { root });
  const out = lastTool(ctx);
  assert.match(out, /b\.txt:2: a\.c/);
  assert.doesNotMatch(out, /b\.txt:1: abc/, `按原样找，不该匹配 abc：${out}`);
  assert.ok(!kinds(ctx).includes('schema'));
});

test('原来碰巧能跑的照样能跑：glob 的 pattern 给成一项的数组', async () => {
  assert.match(lastTool(await callOnce('glob', { pattern: ['*.js'] })), /a\.js/);
});

test('工具自己有更具体指引的照旧：write_file 缺 content、edit_file 缺 new_string', async () => {
  assert.match(lastTool(await callOnce('write_file', { path: 'a.js' })), /write_file 要给 content/);
  assert.match(lastTool(await callOnce('edit_file', { path: 'a.js', old_string: 'alpha' })), /只给了 old_string，没给 new_string/);
});

test('远程 / MCP 工具也按它自己的 schema 看：缺必填不发出去', async () => {
  const remote = [{ type: 'function', function: { name: 'search_wiki', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } }];
  const ctx = await callOnce('search_wiki', {}, { remoteTools: remote });
  assert.match(lastTool(ctx), /^参数不对，没有执行：缺少 query/);
  assert.ok(!ctx.api.posts.some((p) => p.pathname === '/api/harness/tools/call'), '不该调到服务器');
});

test('checkToolArgs：转换和报错的细节', () => {
  const schema = { type: 'object', properties: { n: { type: 'integer' }, x: { type: 'number' }, b: { type: 'boolean' }, s: { type: 'string' }, list: { type: 'array', items: { type: 'string' } } }, required: ['s'] };
  assert.deepEqual(checkToolArgs('t', schema, { s: 'a', n: '12', x: '-1.5', b: 'true', list: ['x'] }).args, { s: 'a', n: 12, x: -1.5, b: true, list: ['x'] });
  assert.equal(checkToolArgs('t', schema, { s: 'a', b: 'FALSE' }).args.b, false);
  assert.ok(checkToolArgs('t', schema, { s: 'a', n: '1.5' }).error, '1.5 不是整数');
  assert.ok(checkToolArgs('t', schema, { s: 'a', n: '' }).error, '空串不转成 0');
  assert.ok(checkToolArgs('t', schema, { s: ['a', 'b'] }).error, '两项的数组不猜');
  assert.equal(checkToolArgs('t', schema, { s: 'a', extra: 1 }).error, undefined, '多给的参数不拒（schema 没说不许）');
  assert.equal(checkToolArgs('t', undefined, { anything: 1 }).error, undefined, '没有 schema 的不管');
  assert.equal(checkToolArgs('t', schema, { _truncated: true }).error, undefined, '截断的那条路由截断的提示管');
});

// 暴力测试打出来的（第二百零二轮）：这几种原来都能跑，第一版校验把它们拒了
test('null 当没给（必填的给 null 才算缺）；数字给了字符串参数就转成字符串；"100.0" / "1e3" 是整数；1 / 0、yes / no 是布尔', () => {
  const schema = { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer' }, q: { type: 'string' }, re: { type: 'boolean' } }, required: ['q'] };
  assert.deepEqual(checkToolArgs('t', schema, { q: 'a', path: null, offset: null }).args, { q: 'a' });
  assert.match(checkToolArgs('t', schema, { q: null }).error, /缺少 q/);
  assert.equal(checkToolArgs('t', schema, { q: 404 }).args.q, '404');
  assert.equal(checkToolArgs('t', schema, { q: 'a', offset: '100.0' }).args.offset, 100);
  assert.equal(checkToolArgs('t', schema, { q: 'a', offset: '1e3' }).args.offset, 1000);
  assert.ok(checkToolArgs('t', schema, { q: 'a', offset: 'Infinity' }).error);
  for (const [v, want] of [[1, true], [0, false], ['1', true], ['0', false], ['yes', true], ['no', false], ['No', false]]) {
    assert.equal(checkToolArgs('t', schema, { q: 'a', re: v }).args.re, want, JSON.stringify(v));
  }
  assert.ok(checkToolArgs('t', schema, { q: 'a', re: 2 }).error, '2 不是布尔');
});

test('MCP 的 schema 带 $ref / $defs、anyOf、format：$ref 按整份 schema 解析（第一版单独看每个属性，$ref 找不到，这类工具每次都被拒）', () => {
  const schema = { type: 'object', $defs: { lim: { type: 'integer', minimum: 1 } }, properties: { when: { type: 'string', format: 'date-time' }, limit: { $ref: '#/$defs/lim' }, mode: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, required: ['when'] };
  assert.equal(checkToolArgs('m', schema, { when: '2026-12-01T00:00:00Z', limit: 5, mode: null }).error, undefined);
  assert.equal(checkToolArgs('m', schema, { when: 'x', mode: 'fast' }).error, undefined, 'format 不管（校验器不认 format，交给服务端）');
  assert.match(checkToolArgs('m', schema, { when: 'x', limit: 0 }).error, /limit 不能小于 1/);
  assert.match(checkToolArgs('m', schema, { limit: 5 }).error, /缺少 when/);
});
