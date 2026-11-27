#!/usr/bin/env node
// Hard 50 的对照组：不调模型，只验证题本身站得住 —— 原始仓库公开测试过、隐藏测试不过；
// 参考答案公开 + 隐藏都过。对照组有一条不成立，这道题量出来的「过 / 没过」就不作数（同 ruler.test.mjs 的规矩）。
//
//   node tools/benchmarks/hard50/verify.mjs [--tasks a,b] [--verbose]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadSuite } from './suite/index.mjs';
import { materialize } from './materialize.mjs';
import { prepareWorkspace, runHidden, runVisible } from '../ruler/ruler.mjs';

const args = process.argv.slice(2);
const only = args.includes('--tasks') ? args[args.indexOf('--tasks') + 1].split(',') : null;
const verbose = args.includes('--verbose');

const tasks = loadSuite().filter((t) => !only || only.includes(t.name));
if (!tasks.length) throw new Error('没有题目');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hard50-verify-'));
let bad = 0;

for (const def of tasks) {
  const t = materialize(def, dir);
  const problems = [];
  const base = prepareWorkspace(t, fs.mkdtempSync(path.join(os.tmpdir(), `h50-base-${t.name}-`)));
  const v = runVisible(t, base);
  if (!v.pass) problems.push(`原始代码公开测试就挂了：${v.output.slice(-400)}`);
  const h = runHidden(t, base);
  if (h.pass) problems.push('原始代码就过了隐藏测试（这题量不出东西）');
  const gold = prepareWorkspace(t, fs.mkdtempSync(path.join(os.tmpdir(), `h50-gold-${t.name}-`)), { overlay: 'gold' });
  const gv = runVisible(t, gold);
  if (!gv.pass) problems.push(`参考答案公开测试挂了：${gv.output.slice(-400)}`);
  const gh = runHidden(t, gold);
  if (!gh.pass) problems.push(`参考答案过不了隐藏测试：${gh.output.slice(-600)}`);

  if (problems.length) {
    bad++;
    console.log(`FAIL ${t.name}`);
    for (const p of problems) console.log(`     ${p.replace(/\n/g, '\n     ')}`);
  } else {
    console.log(`ok   ${t.name}`);
    if (verbose) console.log(`     ${h.output.split('\n').filter(Boolean).slice(-1)[0] || ''}`);
  }
}

console.log(`\n${tasks.length - bad}/${tasks.length} 道题的对照组成立`);
process.exit(bad ? 1 : 0);
