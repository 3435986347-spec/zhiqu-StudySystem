// ui.js 拆成 src/ui/*.js 之后的护栏（第二百七十四轮）。
//
// 搬代码时最容易出的错是「用了别的模块里的名字、但自己没 import」——
// 运行时才炸，而且是 ReferenceError，测试一挂一片。第二百七十四轮搬完就撞了四次
// （dumbTerminal / monotonic / termSafe / commandBody / shellDetailLines）。
// 这里静态查一遍：每个模块用到的库级名字（render/*、commands.js、decisions.js、clock.js 里的）
// 必须是它自己 import 的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const uiFile = path.join(SRC, 'ui.js');
const uiDir = path.join(SRC, 'ui');

// 注释里提到一个名字，不等于用了它（第二百八十八轮：一句注释就把这条判据撞红了）。
// 源码断言之前先去掉注释 —— 仓库的规矩（CLAUDE.md「判据的纪律」第三条）。
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1);

const importNames = (src) => {
  const out = new Set();
  for (const m of src.matchAll(/^import \{ ([^}]+) \} from/gm)) for (const n of m[1].split(',')) out.add(n.trim());
  for (const m of src.matchAll(/^import ([A-Za-z_$][\w$]*) from/gm)) out.add(m[1]);
  return out;
};

// 库级的名字：所有模块合起来的词汇表
const files = ['ui.js'].concat(fs.readdirSync(uiDir).filter((f) => f.endsWith('.js')).map((f) => 'ui/' + f));
const vocab = new Set();
for (const f of files) for (const n of importNames(fs.readFileSync(path.join(SRC, f), 'utf8'))) vocab.add(n);

test('每个模块用到的库级名字都是自己 import 的（搬代码最常见的那类错）', () => {
  for (const f of files) {
    const src = fs.readFileSync(path.join(SRC, f), 'utf8');
    const own = importNames(src);
    const code = stripComments(src);   // 注释里提到名字不算用
    const missing = [];
    for (const name of vocab) {
      if (own.has(name)) continue;
      // 本文件里自己定义了就没事
      if (new RegExp('(?:function|const|let|var|export function|export const) ' + name + '\\b').test(code)) continue;
      // this.name(...) 是原型上的方法；...name(...) 是模块级调用（要查）
      const stripped = code.split('this.' + name + '(').join('').split('this.' + name + ' (').join('').split('...' + name + '(').join(name + '(');
      if (!new RegExp('(?<![\\w$.])' + name + '\\s*\\(').test(stripped)) continue;
      missing.push(name);
    }
    assert.deepEqual(missing, [], `${f} 用了没 import 的名字：${missing.join(', ')}`);
  }
});

test('拆出来的方法都挂回了 Ui 的原型上（外部拿到的东西一个都没变）', async () => {
  const { Ui } = await import('../src/ui.js');
  for (const f of fs.readdirSync(uiDir)) {
    if (!f.endsWith('.js')) continue;
    const mod = await import(path.join(uiDir, f));
    for (const [key, value] of Object.entries(mod)) {
      if (!key.endsWith('Methods') || typeof value !== 'object') continue;
      for (const name of Object.keys(value)) {
        assert.equal(typeof Ui.prototype[name], 'function', `${f} 的 ${name} 没挂到 Ui.prototype 上`);
        assert.equal(Ui.prototype[name], value[name], `${f} 的 ${name} 和原型上的不是同一个`);
      }
    }
  }
});

test('src/ui.js 继续导出 Ui、pixelFrame、briefInput（测试和别的模块都指着这三个）', async () => {
  const mod = await import('../src/ui.js');
  assert.equal(typeof mod.Ui, 'function');
  assert.equal(typeof mod.pixelFrame, 'function');
  assert.equal(typeof mod.briefInput, 'function');
});
