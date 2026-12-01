// edit_file 有限容错（第二百零九轮，docs/harness-upgrade-plan.md M3）。原来只做精确匹配（外加全 CRLF 文件统一换行），
// 忽略空白能对上时只拿来报错提示，模型要再读一遍、再拼一遍。现在只在两种情况下自动套用，而且都要**唯一命中**：
//   ① 引号归一化：‘’“”「」这类弯引号 / 中文引号和直引号互换之后唯一命中（模型常把代码里的 ' " 写成弯的，或者反过来）；
//   ② 整块统一缩进偏移：old_string 的每一个非空行都比原文多 / 少同样的 N 个空格（或同样的 N 个 Tab），唯一命中；
//      new_string 按同样的偏移调整（Python 里缩进是语义：改完的那段要落在原来的缩进上）。
// 套用了就在结果里写明「按 X 宽松匹配到第 a–b 行」。行内空白不同、只有某一行缩进不同、多处命中，照旧报错。
// 一致性用例表（conformance/text-edit.json）里「只差缩进」那一条：只有中间一行差 2 格，不是整块偏移，照旧拒 —— 不改它。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyEdit, describeEditError } from '../src/tools/edit.js';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir, write } from './helpers.js';

const py = 'class A:\n    def run(self):\n        x = 1\n        return x\n\n    def stop(self):\n        pass\n';

test('整块少了 4 个空格（模型把方法当成顶层写了）：套上，new_string 跟着补 4 格，说明按缩进偏移匹配', () => {
  const r = applyEdit(py, 'def run(self):\n    x = 1\n    return x', 'def run(self):\n    x = 2\n    return x * 10');
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  assert.equal(r.text, 'class A:\n    def run(self):\n        x = 2\n        return x * 10\n\n    def stop(self):\n        pass\n');
  assert.deepEqual(r.lenient, { kind: 'indent', shift: 4, from: 2, to: 4 });
});

test('整块多了 2 个空格、Tab 缩进的文件多了 1 个 Tab：都套上；new_string 里原来更浅的行不会被削成负的', () => {
  const r = applyEdit('if a:\n  b()\n  c()\n', '    b()\n    c()', '    b()\n    d()');
  assert.equal(r.text, 'if a:\n  b()\n  d()\n');
  const tabs = 'func f() {\n\tif x {\n\t\ty()\n\t}\n}\n';
  const t = applyEdit(tabs, '\t\tif x {\n\t\t\ty()\n\t\t}', '\t\tif x {\n\t\t\tz()\n\t\t}');
  assert.equal(t.text, 'func f() {\n\tif x {\n\t\tz()\n\t}\n}\n');
  // 原文缩进 2、old 写成 4：new 里有一行只写了 2 格（比 old 更浅），减 2 之后是 0，不报错、不变负
  const s = applyEdit('if a:\n  b()\n', '    b()', '    b()\n  c()');
  assert.equal(s.text, 'if a:\n  b()\nc()\n');
});

test('只有某一行缩进不同（不是整块统一偏移）：照旧拒绝，给出原文（一致性用例表那一条）', () => {
  const r = applyEdit('function f() {\n    return 1;\n}\n', 'function f() {\n  return 1;\n}', 'x');
  assert.equal(r.error.kind, 'not_found');
  assert.equal(r.error.hint.kind, 'whitespace');
});

test('偏移之后命中好几处：照旧拒绝（不知道是哪一处）', () => {
  const text = 'class A:\n    def run(self):\n        return 1\nclass B:\n    def run(self):\n        return 1\n';
  const r = applyEdit(text, 'def run(self):\n    return 1', 'def run(self):\n    return 2');
  assert.equal(r.error.kind, 'not_found');
});

test('偏移和空格 / Tab 混用：不猜（old 用空格、原文用 Tab）', () => {
  const r = applyEdit('def f():\n\treturn 1\n', 'def f():\n    return 1', 'def f():\n    return 2');
  assert.equal(r.error.kind, 'not_found');
});

test('行内空白不同：不放宽（照旧拒，给提示）', () => {
  const r = applyEdit('x = 1\ny = 2\n', 'x  = 1', 'x = 3');
  assert.equal(r.error.kind, 'not_found');
  assert.equal(r.error.hint.kind, 'whitespace');
});

test('弯引号 / 中文引号和直引号：归一化后唯一命中就套上；替换进去的是 new_string 原样', () => {
  const r = applyEdit("print('hello')\nprint('bye')\n", 'print(‘hello’)', "print('hi')");
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  assert.equal(r.text, "print('hi')\nprint('bye')\n");
  assert.deepEqual(r.lenient, { kind: 'quotes', from: 1, to: 1 });
  const zh = applyEdit('msg = "完成"\n', 'msg = “完成”', 'msg = "已完成"');
  assert.equal(zh.text, 'msg = "已完成"\n');
  // 反过来：原文是弯引号（Markdown 正文），old 写成直引号
  const md = applyEdit('他说：“好”。\n', '他说："好"。', '他说：“行”。');
  assert.equal(md.text, '他说：“行”。\n');
});

test('引号归一化之后命中好几处：照旧拒绝', () => {
  // 原文一处是直引号、一处是弯引号：归一化之后两处都是 a('x')
  const r = applyEdit("a('x')\na(‘x’)\n", 'a(’x‘)', 'a(1)');
  assert.equal(r.error.kind, 'not_found');
});

test('精确匹配优先：原文就有一字不差的，不走宽松（不报 lenient）', () => {
  const r = applyEdit("a('x')\n", "a('x')", 'b');
  assert.equal(r.lenient, undefined);
});

test('replace_all 不走宽松：要全换的必须一字不差（宽松匹配到好几处本来就会拒）', () => {
  const r = applyEdit('  a()\n  a()\n', '    a()', '    b()', { replaceAll: true });
  assert.equal(r.error.kind, 'not_found');
});

test('全 CRLF 的文件也能按缩进偏移套上，写回去仍是 CRLF', () => {
  const r = applyEdit('if a:\r\n    b()\r\n    c()\r\n', 'b()\nc()', 'b()\nd()');
  assert.equal(r.text, 'if a:\r\n    b()\r\n    d()\r\n');
});

test('落到磁盘：edit_file 按缩进偏移改了，结果里说清是宽松匹配、在第几行', () => {
  const root = tmpdir();
  write(root, 'a.py', py);
  const t = new LocalTools({ root });
  t.readFile({ path: 'a.py' });
  const prep = t.prepareEdit({ path: 'a.py', old_string: 'def run(self):\n    x = 1', new_string: 'def run(self):\n    x = 5' });
  assert.equal(prep.error, undefined, prep.error);
  const done = t.commitWrite(prep);
  assert.equal(done.error, undefined);
  assert.match(done.content || done.summary || JSON.stringify(done), /缩进.*宽松匹配.*第 2–3 行/);
  assert.equal(fs.readFileSync(path.join(root, 'a.py'), 'utf8').split('\n')[2], '        x = 5');
});

test('describeEditError 没变：宽松也对不上时还是原来的提示', () => {
  const r = applyEdit('a\n', 'zzz', 'b');
  assert.match(describeEditError(r.error, 'a.txt'), /没找到/);
});

test('网页 / 桌面的草稿那条路也说清是宽松匹配', async () => {
  const { DraftTools } = await import('../src/tools/drafts.js');
  const root = tmpdir();
  write(root, 'a.py', py);
  const t = new DraftTools({ root, canWrite: true });
  t.readFile({ path: 'a.py' });
  const prep = t.prepareEdit({ path: 'a.py', old_string: 'def run(self):\n    x = 1', new_string: 'def run(self):\n    x = 5' });
  assert.equal(prep.error, undefined, prep.error);
  assert.match(t.commitWrite(prep).content, /已生成草稿.*缩进宽松匹配到第 2–3 行/s);
  assert.equal(fs.readFileSync(path.join(root, 'a.py'), 'utf8'), py, '磁盘不动');
});

// 扰动时补的（第二百零九轮）：每道防护各要一个只有它挡得住的样本（判据纪律第 6 条）
test('前缀不一样（原文两个空格，old 是 Tab 加两个空格）：多出来的那截虽然是纯 Tab，前面不一样也不认', () => {
  const r = applyEdit('if a:\n  b()\n', '\t  b()', '\t  c()');
  assert.equal(r.error.kind, 'not_found');
});

test('各行偏移不一样（第一行差 2、第二行差 4）：不是整块统一偏移，不认', () => {
  const r = applyEdit('if a:\n  b()\n    c()\n', 'b()\nc()', 'b()\nd()');
  assert.equal(r.error.kind, 'not_found');
});

test('整块偏移、某一行行内空白也不一样：不认（缩进以外要一字不差）', () => {
  const r = applyEdit('if a:\n    x = 1\n    y = 2\n', 'x  = 1\ny = 2', 'x = 3\ny = 2');
  assert.equal(r.error.kind, 'not_found');
});

test('replace_all 时只有宽松匹配得上、而且只有一处：也不套（要全换的必须一字不差）', () => {
  const r = applyEdit('if a:\n  a()\n', '    a()', '    b()', { replaceAll: true });
  assert.equal(r.error.kind, 'not_found');
  const q = applyEdit("x('a')\n", 'x(‘a’)', 'y', { replaceAll: true });
  assert.equal(q.error.kind, 'not_found');
});

test('削缩进只削同一种字符：old 比原文多 2 个空格，new 里有一行是 Tab 开头 —— Tab 不被当成空格削掉', () => {
  // 整块：原文 2 格，old 写成 4 格（每行都多 2 格）；new 的最后一行是 Tab 开头，不该被当成两个空格削掉
  const r = applyEdit('if a:\n  x = 1\n  y = 1\n', '    x = 1\n    y = 1', '    x = 2\n\t# 注释');
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  assert.equal(r.text, 'if a:\n  x = 2\n\t# 注释\n');
});
