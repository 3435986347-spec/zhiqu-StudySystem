// 配对比较与结果指纹（第一百九十六轮，docs/harness-upgrade-plan.md E0）。喂造出来的行，不调模型。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compareRuns, mcnemarExact, bootstrapMean, renderMarkdown } from './compare.mjs';
import { cliFingerprint, setupHash } from './ruler/ruler.mjs';

const FP = { commit: 'abc', dirty: false };
// 15 题 × 5 遍；前 9 题都过，后 6 题都没过（像 hard50 那样大部分题永远过）
const TASKS = Array.from({ length: 15 }, (_, i) => `t${String(i).padStart(2, '0')}`);
const rows = (passOf, extra = {}) => TASKS.flatMap((task, i) => [1, 2, 3, 4, 5].map((run) => ({
  task, run, pass: passOf(i, run), cli: FP, setupHash: 'h1', toolRounds: 10 + i, seconds: 60, metrics: { cost: 0.1, guards: { bad_json: 1 } }, ...extra,
})));
const base = (i) => i < 9;

test('A/A：两组一模一样，置信区间包含 0、不显著、McNemar p = 1、没有警告', () => {
  const r = compareRuns(rows(base), rows(base), { boot: 2000 });
  assert.equal(r.tasks, 15);
  assert.equal(r.pass.estimate, 0);
  assert.ok(r.pass.lo <= 0 && r.pass.hi >= 0, JSON.stringify(r.pass));
  assert.equal(r.significant, false);
  assert.equal(r.pairs.p, 1);
  assert.deepEqual(r.pairs, { both: 45, neither: 30, onlyA: 0, onlyB: 0, p: 1 });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.guards.a.bad_json, 1);
});

test('B 把 5 道原来都没过的题翻成都过：置信区间不含 0、显著；只翻一遍不显著', () => {
  const flipped = compareRuns(rows(base), rows((i) => i < 14), { boot: 2000 });
  assert.ok(Math.abs(flipped.pass.estimate - 5 / 15) < 1e-9, String(flipped.pass.estimate));
  assert.ok(flipped.pass.lo > 0, JSON.stringify(flipped.pass));
  assert.equal(flipped.significant, true);
  assert.equal(flipped.pairs.onlyB, 25);
  assert.equal(flipped.pairs.onlyA, 0);
  assert.ok(flipped.pairs.p < 1e-6, String(flipped.pairs.p));

  const one = compareRuns(rows(base), rows((i, run) => i < 9 || (i === 9 && run === 1)), { boot: 2000 });
  assert.ok(one.pass.estimate > 0);
  assert.equal(one.pass.lo, 0, JSON.stringify(one.pass));
  assert.equal(one.significant, false);
});

test('精确 McNemar 的几个已知值；bootstrap 同一个种子可复现', () => {
  assert.equal(mcnemarExact(0, 0), 1);
  assert.ok(Math.abs(mcnemarExact(0, 5) - 2 / 32) < 1e-12);
  assert.ok(Math.abs(mcnemarExact(9, 1) - (2 * 11) / 1024) < 1e-12);
  assert.equal(mcnemarExact(3, 3), 1);
  const xs = [0, 0.2, -0.2, 1, 0, 0.4];
  assert.deepEqual(bootstrapMean(xs, { boot: 500, seed: 7 }), bootstrapMean(xs, { boot: 500, seed: 7 }));
  assert.equal(bootstrapMean([], {}).n, 0);
});

test('配对只认同题同遍号；只有一边有的题单列、不进比较', () => {
  const a = rows(base).filter((r) => r.run <= 3);
  const b = [...rows(base).filter((r) => r.task !== 't00'), { task: 'extra', run: 1, pass: true, cli: FP, setupHash: 'h1' }];
  const r = compareRuns(a, b, { boot: 200 });
  assert.equal(r.tasks, 14);
  assert.deepEqual(r.onlyInA, ['t00']);
  assert.deepEqual(r.onlyInB, ['extra']);
  const pairs = r.pairs.both + r.pairs.neither + r.pairs.onlyA + r.pairs.onlyB;
  assert.equal(pairs, 14 * 3);
});

test('指纹警告：混了提交、没提交号、有未提交改动、两组 setup 不一样', () => {
  const a = rows(base).map((r, k) => ({ ...r, cli: k === 0 ? { commit: 'def', dirty: false } : FP }));
  const b = rows(base, { setupHash: 'h2' }).map((r, k) => ({ ...r, cli: k === 0 ? undefined : k === 1 ? { commit: 'abc', dirty: true } : FP }));
  const w = compareRuns(a, b, { boot: 200 }).warnings.join('\n');
  assert.match(w, /A 组混了 2 个 CLI 提交/);
  assert.match(w, /B 组有行没有 cli\.commit/);
  assert.match(w, /B 组有行是在有未提交改动的 CLI 上跑的/);
  assert.match(w, /两组的 setup 不一样/);
  assert.doesNotMatch(w, /A 组有行是在有未提交改动/);
});

test('Markdown 输出写明区间含不含 0，列出动了的题和守卫', () => {
  const md = renderMarkdown(compareRuns(rows(base), rows((i) => i < 14), { boot: 500 }), { nameA: 'base', nameB: 'new' });
  assert.match(md, /（不含 0）/);
  assert.match(md, /\| t09 \| 0\.0%（5 遍） \| 100\.0%（5 遍） \|/);
  assert.match(md, /\| bad_json \| 1\.00 \| 1\.00 \|/);
  assert.match(renderMarkdown(compareRuns(rows(base), rows(base), { boot: 200 })), /（含 0：不能说有差别）/);
});

test('cliFingerprint：提交号对得上；只看这个目录的改动；不是 git 仓库给 null', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zq-fp-'));
  const git = (...args) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  fs.mkdirSync(path.join(root, 'cli'));
  fs.writeFileSync(path.join(root, 'cli', 'a.js'), '1\n');
  git('add', '.'); git('commit', '-qm', 'x');
  const head = git('rev-parse', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(root, 'other.txt'), 'x');          // 仓库别处的改动不算
  assert.deepEqual(cliFingerprint(path.join(root, 'cli')), { commit: head, dirty: false });

  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'zq-fp-'));
  spawnSync('git', ['-C', root2, 'init', '-q']);
  fs.writeFileSync(path.join(root2, 'a.js'), '1\n');
  spawnSync('git', ['-C', root2, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
  assert.equal(cliFingerprint(root2).dirty, true);               // 没提交的 a.js

  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'zq-fp-'));
  assert.deepEqual(cliFingerprint(plain), { commit: null, dirty: null });
});

test('setupHash：同一份内容同一个值，内容不进结果', () => {
  const text = JSON.stringify({ direct: { key: 'sk-secret-123' }, modelId: 1 });
  assert.equal(setupHash(text), setupHash(text));
  assert.notEqual(setupHash(text), setupHash(`${text} `));
  assert.match(setupHash(text), /^[0-9a-f]{16}$/);
  assert.ok(!setupHash(text).includes('secret'));
});

// 暴力测试打出来的（第一百九十六轮）
test('题太少（< 5 道）不宣称显著：1 道题 bootstrap 是退化的 [-100, -100]，写进警告', () => {
  const one = (pass) => [{ task: 'a', run: 1, pass, cli: FP, setupHash: 'h1' }];
  const r = compareRuns(one(true), one(false), { boot: 200 });
  assert.equal(r.significant, false);
  assert.match(r.warnings.join('\n'), /只有 1 道共同的题/);
  assert.match(renderMarkdown(r), /含 0：不能说有差别|题太少/);
  const four = (pass) => ['a', 'b', 'c', 'd'].map((task) => ({ task, run: 1, pass, cli: FP, setupHash: 'h1' }));
  assert.equal(compareRuns(four(false), four(true), { boot: 200 }).significant, false);
});

test('带 error 的行（基础设施出错也算没过）、没有 task 的行：都写进警告，不静默', () => {
  const a = [...rows(base), { run: 9, pass: false }];
  const b = rows(base).map((r, k) => (k < 3 ? { ...r, pass: false, error: 'ECONNRESET' } : r));
  const w = compareRuns(a, b, { boot: 200 }).warnings.join('\n');
  assert.match(w, /B 组有 3 行带 error/);
  assert.match(w, /A 组有 1 行没有 task/);
});

test('命令行：坏 JSON 行说出文件和行号；--boot / --seed 不是正整数就拒绝（退出码 2）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zq-cmp-'));
  const good = path.join(dir, 'good.jsonl');
  const bad = path.join(dir, 'bad.jsonl');
  fs.writeFileSync(good, `${JSON.stringify({ task: 'a', run: 1, pass: true })}\n`);
  fs.writeFileSync(bad, `${JSON.stringify({ task: 'a', run: 1, pass: true })}\n\n{bad\n`);
  const cmp = (...args) => spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), 'compare.mjs'), ...args], { encoding: 'utf8' });
  const r1 = cmp('--a', bad, '--b', good);
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /bad\.jsonl 第 3 行不是 JSON/);
  for (const v of ['abc', '0', '-5', '1.5']) {
    const r = cmp('--a', good, '--b', good, '--boot', v);
    assert.equal(r.status, 2, `--boot ${v}`);
    assert.match(r.stderr, /--boot 要正整数/);
  }
  const r3 = cmp('--a', good, '--b', good, '--seed', 'x');
  assert.equal(r3.status, 2);
  assert.equal(cmp('--a', good, '--b', good, '--boot', '300').status, 0);
});
