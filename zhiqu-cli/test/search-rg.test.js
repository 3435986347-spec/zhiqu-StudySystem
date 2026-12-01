import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir, write } from './helpers.js';

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-rg.cjs');
const rg = { command: process.execPath, args: [fixture] };
const logged = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)) : [];

function setup(t) {
  const root = tmpdir();
  write(root, 'a.js', 'before\nneedle one\nafter\n');
  write(root, 'src/b.py', 'needle two\nneedle three\n');
  write(root, 'x.tmp.js', 'needle ignored\n');
  write(root, '.gitignore', '*.tmp.js\n');
  const log = path.join(tmpdir(), 'rg-log.jsonl');
  t.after(() => { delete process.env.FAKE_RG_LOG; delete process.env.FAKE_RG_MODE; });
  process.env.FAKE_RG_LOG = log;
  return { root, log, fast: new LocalTools({ root, rg }), slow: new LocalTools({ root, rg: null }) };
}

function same(fast, slow, args) {
  const a = fast.search(args);
  const b = slow.search(args);
  assert.deepEqual(a, b, JSON.stringify(args));
  return a;
}

test('有 rg：默认、上下文、files_only、ignore_case、glob、include_ignored、单文件的结果都和 JS 一字不差', (t) => {
  const { log, fast, slow } = setup(t);
  for (const args of [
    { query: 'needle' }, { query: 'needle', context: 1 }, { query: 'needle', files_only: true },
    { query: 'NEEDLE', ignore_case: true, glob: '*.js', include_ignored: true },
    { query: 'needle', path: 'a.js' }, { query: 'not there' },
  ]) same(fast, slow, args);
  const calls = logged(log);
  assert.ok(calls.length >= 5, '这些搜索真的走了 rg');
  const first = calls[0];
  assert.ok(first.includes('--json'));
  assert.ok(first.some((x) => x.endsWith('a.js')));
  assert.ok(!first.some((x) => x.endsWith('x.tmp.js')), '忽略文件由原有遍历过滤，不交给 rg');
});

test('files_only 按文件数封顶、普通结果按 80 条封顶：快速路和 JS 的提示也一样', (t) => {
  const { root, log, fast, slow } = setup(t);
  write(root, 'many.txt', 'needle\n'.repeat(100));
  same(fast, slow, { query: 'needle', path: 'many.txt' });
  for (let i = 0; i < 90; i++) write(root, `many/f${String(i).padStart(2, '0')}.txt`, 'needle\n');
  same(fast, slow, { query: 'needle', path: 'many', files_only: true });
  assert.ok(logged(log).length >= 2, '两种截断都真的走了 rg');
});

test('JavaScript 正则和非 ASCII 查询不交给 rg，保留语法、GBK 和灾难性回溯的原有规则', (t) => {
  const { root, log, fast, slow } = setup(t);
  same(fast, slow, { query: 'needle (one|two)', regex: true });
  write(root, 'old.c', Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]));
  same(fast, slow, { query: '你好' });
  assert.equal(logged(log).length, 0);
});

test('rg 出错、返回非 UTF-8 行、或命中行带 NUL：丢掉快速结果，完整退回 JS', (t) => {
  const { root, log, fast, slow } = setup(t);
  for (const mode of ['fail', 'bytes']) {
    process.env.FAKE_RG_MODE = mode;
    same(fast, slow, { query: 'needle' });
  }
  delete process.env.FAKE_RG_MODE;
  write(root, 'binary.js', Buffer.concat([Buffer.from('needle\0\n'), Buffer.alloc(10, 0)]));
  same(fast, slow, { query: 'needle', path: 'binary.js' });
  assert.equal(logged(log).length, 3, '三次都先试了 rg，但各只试一次，没有递归回退');
});
