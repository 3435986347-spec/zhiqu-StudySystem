// Hard 50 的对照组（不调模型）：题数、结构、以及「原始代码过不了隐藏测试、参考答案都过」。
// 和 ruler.test.mjs 同一条规矩：对照组死了，跑出来的分数就不作数。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSuite } from './suite/index.mjs';
import { materialize } from './materialize.mjs';
import { prepareWorkspace, runHidden, runVisible } from '../ruler/ruler.mjs';

const tasks = loadSuite();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hard50-test-'));

test('Hard 50 有 50 道基础题和 6 道判别题，名字唯一，每题都有说明、公开 / 隐藏测试和参考答案', () => {
  assert.equal(tasks.length, 56);
  const names = new Set(tasks.map((t) => t.name));
  assert.equal(names.size, 56);
  for (const t of tasks) {
    assert.ok(t.issue.trim().length > 80, `${t.name} 的说明太短`);
    assert.ok(Object.keys(t.files).length > 0, `${t.name} 没有仓库文件`);
    assert.ok(Object.keys(t.hidden).length > 0, `${t.name} 没有隐藏测试`);
    assert.ok(Object.keys(t.gold).length > 0, `${t.name} 没有参考答案`);
    assert.ok(Array.isArray(t.run) && Array.isArray(t.visible), `${t.name} 缺跑法`);
    const visibleNames = Object.keys(t.files);
    for (const name of Object.keys(t.hidden)) {
      assert.ok(!visibleNames.includes(name), `${t.name}：隐藏测试 ${name} 在模型能看到的仓库里`);
    }
  }
});

for (const def of tasks) {
  test(`${def.name}：原始代码公开过 / 隐藏不过；参考答案两个都过`, () => {
    const t = materialize(def, dir);
    const base = prepareWorkspace(t, fs.mkdtempSync(path.join(os.tmpdir(), `h50-base-${t.name}-`)));
    assert.ok(runVisible(t, base).pass, `${t.name}：原始代码的公开测试就挂了`);
    assert.ok(!runHidden(t, base).pass, `${t.name}：原始代码就过了隐藏测试`);
    const gold = prepareWorkspace(t, fs.mkdtempSync(path.join(os.tmpdir(), `h50-gold-${t.name}-`)), { overlay: 'gold' });
    assert.ok(runVisible(t, gold).pass, `${t.name}：参考答案的公开测试挂了`);
    const hidden = runHidden(t, gold);
    assert.ok(hidden.pass, `${t.name}：参考答案过不了隐藏测试：\n${hidden.output}`);
  });
}
