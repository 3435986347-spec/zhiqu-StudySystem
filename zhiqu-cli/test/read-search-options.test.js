// read_file 可选行号；search 加上下文行和只列文件名（第二百零四轮，docs/harness-upgrade-plan.md M9）。
// 默认都关着：发给模型的东西不变、不多花 token；行号默认不加，免得模型把「12: 」当正文写回去。
//   - read_file line_numbers: true：每行前面带「行号<Tab>」（cat -n 那样），对着报错里的行号直接定位；
//   - search context: 0–5：命中行前后各带几行（rg -C）；带上下文的行用「路径-行号- 」，命中行照旧「路径:行号: 」，挨着的合成一段，段之间「--」；
//   - search files_only: true：只列有命中的文件，一行一个（rg -l），后面带命中几处。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir, write } from './helpers.js';

const setup = (files) => {
  const root = tmpdir();
  for (const [f, c] of Object.entries(files)) write(root, f, c);
  return new LocalTools({ root });
};
const lines = (n, f = (i) => `line ${i}`) => `${Array.from({ length: n }, (_, i) => f(i + 1)).join('\n')}\n`;

test('read_file 默认不带行号（和原来一字不差）；line_numbers: true 时每行「行号<Tab>正文」，offset 之后从真实行号起', () => {
  const t = setup({ 'a.py': lines(12) });
  const plain = t.readFile({ path: 'a.py' }).content.split('\n');
  assert.equal(plain[1], 'line 1');
  const numbered = t.readFile({ path: 'a.py', line_numbers: true }).content.split('\n');
  assert.match(numbered[0], /^【a\.py，共 12 行/);
  assert.equal(numbered[1], '1\tline 1');
  assert.equal(numbered[12], '12\tline 12');
  const mid = t.readFile({ path: 'a.py', offset: 10, limit: 2, line_numbers: true }).content.split('\n');
  assert.deepEqual(mid.slice(1), ['10\tline 10', '11\tline 11']);
  const tail = t.readFile({ path: 'a.py', offset: -2, line_numbers: true }).content.split('\n');
  assert.deepEqual(tail.slice(1), ['11\tline 11', '12\tline 12'], '负的 offset（最后几行）也是真实行号');
});

test('读全、带行号，也照样算读全（整份重写照常；行号不会让 known 变）', () => {
  const t = setup({ 'a.py': lines(3) });
  t.readFile({ path: 'a.py', line_numbers: true });
  assert.equal(t.known.get('a.py').full, true);
});

test('search context：前后各带几行，命中行用「:」、上下文行用「-」；挨着的合成一段，段之间「--」', () => {
  const t = setup({ 'a.py': lines(20, (i) => (i === 5 || i === 7 || i === 15 ? `hit ${i}` : `line ${i}`)) });
  const out = t.search({ query: 'hit', context: 1 }).content.split('\n');
  assert.deepEqual(out, [
    'a.py-4- line 4', 'a.py:5: hit 5', 'a.py-6- line 6', 'a.py:7: hit 7', 'a.py-8- line 8',
    '--',
    'a.py-14- line 14', 'a.py:15: hit 15', 'a.py-16- line 16',
  ]);
  assert.deepEqual(t.search({ query: 'hit' }).content.split('\n'), ['a.py:5: hit 5', 'a.py:7: hit 7', 'a.py:15: hit 15'], '默认不带上下文，和原来一样');
});

test('search context：文件开头 / 结尾不越界；不同文件之间也隔开；超过 5 按 5 算', () => {
  const t = setup({ 'a.txt': 'hit first\nb\nc\n', 'b.txt': 'x\ny\nhit last\n' });
  const out = t.search({ query: 'hit', context: 9 }).content.split('\n');
  assert.deepEqual(out, ['a.txt:1: hit first', 'a.txt-2- b', 'a.txt-3- c', '--', 'b.txt-1- x', 'b.txt-2- y', 'b.txt:3: hit last']);
});

test('search files_only：只列有命中的文件和处数；没有就说没有', () => {
  const t = setup({ 'a.py': 'x = 1\nx = 2\n', 'src/b.py': 'x = 3\n', 'c.py': 'y = 1\n' });
  assert.deepEqual(t.search({ query: 'x =', files_only: true }).content.split('\n'), ['a.py（2 处）', 'src/b.py（1 处）']);
  assert.equal(t.search({ query: 'zzz', files_only: true }).content, '（没有找到）');
});

test('工具表里有这三个参数，默认值写在说明里', async () => {
  const { localSchemas } = await import('../src/tools/local.js');
  const byName = Object.fromEntries(localSchemas().map((s) => [s.function.name, s.function.parameters.properties]));
  assert.equal(byName.read_file.line_numbers.type, 'boolean');
  assert.equal(byName.search.context.type, 'integer');
  assert.equal(byName.search.files_only.type, 'boolean');
});

test('search context 超过 5 按 5 算（20 行的文件里命中第 10 行，context: 9 只带 5–15 行）；负数、乱写按 0', () => {
  const t = setup({ 'a.txt': lines(20, (i) => (i === 10 ? 'hit' : `line ${i}`)) });
  const out = t.search({ query: 'hit', context: 9 }).content.split('\n');
  assert.equal(out.length, 11, out.join('\n'));
  assert.equal(out[0], 'a.txt-5- line 5');
  assert.equal(out[10], 'a.txt-15- line 15');
  for (const v of [-3, 'abc']) assert.deepEqual(t.search({ query: 'hit', context: v }).content.split('\n'), ['a.txt:10: hit'], String(v));
});

// 暴力测试打出来的（第二百零四轮）
test('files_only：一个文件命中上百处不占满上限 —— 后面的文件照样列出来（第一版按命中数截断，只列出了第一个文件）', () => {
  const t = setup({ 'a.txt': 'hit\n'.repeat(200), 'b.txt': 'hit\n', 'c.txt': 'x\n' });
  const out = t.search({ query: 'hit', files_only: true }).content;
  assert.match(out, /^a\.txt（200 处）\nb\.txt（1 处）$/, out);
});

test('context：带上下文时整体行数有上限，超了说出来（第一版 80 处 × 11 行 = 797 行）', () => {
  const t = setup({ 'big.txt': Array.from({ length: 3000 }, (_, i) => (i % 10 ? 'x' : 'hit')).join('\n') });
  const r = t.search({ query: 'hit', context: 5 });
  const out = r.content.split('\n');
  assert.ok(out.length <= 260, String(out.length));
  assert.match(r.content, /带上下文的结果太长，只列出了前 25 处（一共 80 处）/);
});
