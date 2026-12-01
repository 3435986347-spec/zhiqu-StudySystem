// apply_patch 认 unified diff 的写法，补上歧义检查（第二百零三轮，docs/harness-upgrade-plan.md M2）。
// 模型从 git diff 学到的习惯就是 udiff。原来：
//   - 「@@ -1,3 +1,4 @@ def foo():」的「-1,3 +1,4」被当成定位文字，找不到 → anchor 错；
//   - 「--- a/x」「+++ b/x」「diff --git」「index …」这些行报「认不出来」；
//   - 只有 + 行、又没有定位行的块，在已有文件里静默追加到文件末尾（模型多半想插在别处，只是没给上下文）；
//   - @@ 定位行取光标之后的第一处，出现好几处也不说。
// 只放宽格式，不放宽内容匹配：上下文和 - 行照旧要一字不差。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LocalTools } from '../src/tools/local.js';
import { applyHunks, describePatchError, parsePatch } from '../src/tools/patch.js';
import { tmpdir, write } from './helpers.js';

const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
const hunks = (...lines) => {
  const r = parsePatch(patch('*** Update File: f', ...lines));
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  return r.ops[0].hunks;
};

test('@@ -a,b +c,d @@ 块头：行号丢掉，后面的函数名当定位；没有函数名就是不定位', () => {
  const text = 'def foo():\n    a = 1\n    return a\n\ndef bar():\n    a = 1\n    return a\n';
  const h = hunks('@@ -5,3 +5,3 @@ def bar():', '     a = 1', '-    return a', '+    return a + 1');
  assert.equal(h[0].context, 'def bar():');
  assert.equal(applyHunks(text, h).text, 'def foo():\n    a = 1\n    return a\n\ndef bar():\n    a = 1\n    return a + 1\n');
  const bare = hunks('@@ -1,2 +1,2 @@', '-def foo():', '+def foo(x):');
  assert.equal(bare[0].context, null);
  assert.equal(applyHunks(text, bare).text.split('\n')[0], 'def foo(x):');
  assert.equal(hunks('@@ -1 +1 @@', '-a', '+b')[0].context, null, '只有一行时 udiff 省掉 ,b');
});

test('Update File 里的 ---、+++、diff --git、index、new file mode 这些头不报错；--- / +++ 不被当成删 / 加', () => {
  const h = hunks('diff --git a/f b/f', 'index 83db48f..bf269f4 100644', '--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', ' a', '-b', '+B');
  assert.equal(applyHunks('a\nb\n', h).text, 'a\nB\n');
});

test('整个补丁就是 git diff（没有 *** Begin Patch）：认出来，按文件拆开；新建、删除、改动都认', () => {
  const diff = [
    'diff --git a/a.py b/a.py', 'index 1..2 100644', '--- a/a.py', '+++ b/a.py', '@@ -1,2 +1,2 @@', ' x = 1', '-y = 2', '+y = 3',
    'diff --git a/n.py b/n.py', 'new file mode 100644', '--- /dev/null', '+++ b/n.py', '@@ -0,0 +1,2 @@', '+a = 1', '+b = 2',
    'diff --git a/old.py b/old.py', 'deleted file mode 100644', '--- a/old.py', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone',
  ].join('\n');
  const r = parsePatch(diff);
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  assert.deepEqual(r.ops.map((o) => [o.type, o.path]), [['update', 'a.py'], ['add', 'n.py'], ['delete', 'old.py']]);
  assert.equal(r.ops[1].content, 'a = 1\nb = 2\n');
  // 包了 ```diff 代码块、没有 diff --git 只有 --- / +++ 的也认
  const plain = parsePatch(['```diff', '--- a/a.py', '+++ b/a.py', '@@ -1,2 +1,2 @@', ' x = 1', '-y = 2', '+y = 3', '```'].join('\n'));
  assert.equal(plain.error, undefined, JSON.stringify(plain.error));
  assert.deepEqual(plain.ops.map((o) => [o.type, o.path]), [['update', 'a.py']]);
});

test('落到磁盘：模型交上来的 git diff 原样打上去', () => {
  const root = tmpdir();
  write(root, 'src/a.py', 'x = 1\ny = 2\n');
  const t = new LocalTools({ root });
  t.readFile({ path: 'src/a.py' });
  const prep = t.preparePatch({ patch: ['--- a/src/a.py', '+++ b/src/a.py', '@@ -1,2 +1,2 @@', ' x = 1', '-y = 2', '+y = 3'].join('\n') });
  assert.equal(prep.error, undefined, prep.error);
  assert.equal(t.commitPatch(prep).error, undefined);
  assert.equal(fs.readFileSync(path.join(root, 'src/a.py'), 'utf8'), 'x = 1\ny = 3\n');
});

test('只有 + 、没有定位行也没有上下文的块：已有内容的文件里拒绝（原来静默追加到末尾）；空文件、*** End of File 照旧', () => {
  const r = applyHunks('a\nb\n', hunks('+new'));
  assert.equal(r.error && r.error.kind, 'no_anchor');
  assert.match(describePatchError(r.error, 'f'), /不知道.*加在哪/);
  assert.equal(applyHunks('', hunks('+first')).text, 'first\n', '空文件：就是写进去');
  assert.equal(applyHunks('a\nb\n', hunks('+tail', '*** End of File')).text, 'a\nb\ntail\n', '明说加在文件末尾');
  assert.equal(applyHunks('a\nb\n', hunks('@@ a', '+mid')).text, 'a\nmid\nb\n', '有定位行：放在它后面');
});

test('@@ 定位行出现好几处、这一段只有 + 行（插在定位行后面）：拒绝、说行号（原来插在第一处，可能一声不响插错地方）', () => {
  const text = 'class A:\n    def run(self):\n        return 1\nclass B:\n    def run(self):\n        return 1\n';
  const r = applyHunks(text, hunks('@@     def run(self):', '+        """说明"""'));
  assert.equal(r.error && r.error.kind, 'ambiguous_anchor');
  assert.deepEqual(r.error.lines, [2, 5]);
  assert.match(describePatchError(r.error, 'f'), /出现了 2 处（第 2、5 行）/);
  // 先用一个 @@ 走到 class B，再定位 def run：唯一
  const ok = applyHunks(text, hunks('@@ class B:', '@@     def run(self):', '+        """说明"""'));
  assert.equal(ok.error, undefined, JSON.stringify(ok.error));
  assert.equal(ok.text.split('\n')[5], '        """说明"""');
  // 有 - 行的段：原来就会拒（从第一处定位往后，原文出现两处 → ambiguous），这里只钉住不回退
  assert.equal(applyHunks(text, hunks('@@     def run(self):', '-        return 1', '+        return 2')).error.kind, 'ambiguous');
});

test('只放宽格式不放宽内容：udiff 的上下文对不上照样报 not_found', () => {
  const r = applyHunks('x = 1\ny = 2\n', hunks('@@ -1,2 +1,2 @@', ' x = 10', '-y = 2', '+y = 3'));
  assert.equal(r.error && r.error.kind, 'not_found');
});

test('一致性：git diff 原样（不转格式）交给 apply_patch，50 轮随机改动和目标一字不差', { skip: spawnSync('git', ['--version']).status === 0 ? false : '没有 git' }, () => {
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (n) => Math.floor(random() * n);
  let applied = 0;
  for (let round = 0; round < 50; round++) {
    const root = tmpdir();
    const git = (...args) => spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', ...args], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } });
    git('init', '-q');
    const names = ['a.py', 'src/b.js', 'src/deep/c.txt'];
    const start = {};
    for (const f of names) {
      start[f] = Array.from({ length: 5 + pick(40) }, (_, i) => (i % 7 === 3 ? '' : `${f} 第 ${i} 行 ${pick(1000)}`));
      write(root, f, `${start[f].join('\n')}\n`);
    }
    git('add', '-A'); git('commit', '-qm', 'base');
    const want = {};
    for (const f of names) {
      if (random() < 0.2) continue;
      const ls = [...start[f]];
      for (let k = 1 + pick(4); k > 0; k--) {
        const at = pick(ls.length);
        const kind = pick(3);
        if (kind === 0) ls[at] = `${ls[at]} 改过 ${pick(1000)}`;
        else if (kind === 1) ls.splice(at, 1 + pick(2));
        else ls.splice(at, 0, `新的一行 ${pick(1000)}`);
      }
      if (!ls.length) ls.push('只剩这一行');
      want[f] = `${ls.join('\n')}\n`;
      write(root, f, want[f]);
    }
    if (random() < 0.4) { want['added/new.py'] = `x = ${pick(1000)}\n`; write(root, 'added/new.py', want['added/new.py']); }
    git('add', '-A');
    const d = git('diff', '--cached', '--no-renames', '--no-color');
    if (!d.stdout.trim()) continue;
    git('reset', '-q', '--hard', 'HEAD'); git('clean', '-qfd');
    const t = new LocalTools({ root });
    for (const f of names) t.readFile({ path: f });
    const prep = t.preparePatch({ patch: d.stdout });
    assert.equal(prep.error, undefined, `第 ${round} 轮：${prep.error}\n${d.stdout.slice(0, 600)}`);
    assert.equal(t.commitPatch(prep).error, undefined);
    for (const [f, text] of Object.entries(want)) assert.equal(fs.readFileSync(path.join(root, f), 'utf8'), text, `第 ${round} 轮 ${f}`);
    applied += 1;
  }
  assert.ok(applied > 40, String(applied));
});

test('udiff 块头后面的函数名是 git 猜的、可能在这一段前面：找不到不算错（有上下文照对）；但只有 + 行时找不到就拒，不悄悄放末尾', () => {
  // 函数名在光标前面（上一段已经走过它）：有上下文的段照样打上
  const text = 'def foo():\n    a = 1\n    b = 2\n    c = 3\n    return a\n';
  const two = hunks('@@ -1,2 +1,2 @@', ' def foo():', '-    a = 1', '+    a = 10', '@@ -3,3 +3,3 @@ def foo():', '     b = 2', '-    c = 3', '+    c = 30');
  assert.equal(applyHunks(text, two).text, 'def foo():\n    a = 10\n    b = 2\n    c = 30\n    return a\n');
  // 只有 + 行、函数名找不到：拒（no_anchor），不放末尾
  const r = applyHunks('x = 1\n', hunks('@@ -1,0 +2,1 @@ def nowhere():', '+y = 2'));
  assert.equal(r.error && r.error.kind, 'no_anchor');
  // 手写的 @@ 定位行找不到：照旧报 anchor（不是 soft）
  assert.equal(applyHunks(text, hunks('@@ def nowhere():', '-    a = 1', '+    a = 2')).error.kind, 'anchor');
});

test('文件末尾没有换行：git diff 里的「\\ No newline at end of file」不是内容，跳过', () => {
  const diff = ['--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', ' a', '-b', '\\ No newline at end of file', '+B', '\\ No newline at end of file'].join('\n');
  const r = parsePatch(diff);
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  assert.equal(applyHunks('a\nb', r.ops[0].hunks).text, 'a\nB');
});

test('看着像 udiff 却认不出来（前面带说明、二进制、svn Index:）：照实说，不说「第一行要是 *** Begin Patch」（暴力测试打出来的）', () => {
  for (const text of [['这是补丁：', '--- a/f', '+++ b/f', '@@ -1 +1 @@', '-a', '+b'], ['diff --git a/i.png b/i.png', 'Binary files a/i.png and b/i.png differ'], ['Index: f', '====', '--- f', '+++ f', '@@ -1 +1 @@', '-a', '+b']]) {
    const r = parsePatch(text.join('\n'));
    assert.match(r.error.message, /看着是 unified diff，但没认出来/, text[0]);
  }
  assert.match(parsePatch('随便写的').error.message, /^第一行要是 \*\*\* Begin Patch/);
  // 认得出的这些照旧：改名、带时间戳、中文路径有空格、内容里有 --- 行、没有 diff --git 的两个文件
  const ok = [
    [['diff --git a/x.py b/y.py', 'similarity index 90%', 'rename from x.py', 'rename to y.py', '--- a/x.py', '+++ b/y.py', '@@ -1 +1 @@', '-a', '+b'], 'update:x.py→y.py'],
    [['--- f\t2026-12-01 10:00:00', '+++ f\t2026-12-01 10:01:00', '@@ -1 +1 @@', '-a', '+b'], 'update:f'],
    [['--- a/文件 名.py', '+++ b/文件 名.py', '@@ -1 +1 @@', '-a', '+b'], 'update:文件 名.py'],
    [['--- a/f.md', '+++ b/f.md', '@@ -1,3 +1,3 @@', ' title', '----', '+===', ' body'], 'update:f.md'],
    [['--- a/f', '+++ b/f', '@@ -1 +1 @@', '-a', '+b', '--- a/g', '+++ b/g', '@@ -1 +1 @@', '-c', '+d'], 'update:f,update:g'],
  ];
  for (const [text, want] of ok) {
    const r = parsePatch(text.join('\n'));
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    assert.equal(r.ops.map((o) => `${o.type}:${o.path}${o.moveTo ? `→${o.moveTo}` : ''}`).join(','), want);
  }
  assert.equal(applyHunks('title\n---\nbody\n', parsePatch(ok[3][0].join('\n')).ops[0].hunks).text, 'title\n===\nbody\n', '内容里的 --- 是要删的那一行');
});
