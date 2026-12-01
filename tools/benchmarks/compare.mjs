#!/usr/bin/env node
// 两组跑分配对比较（第一百九十六轮，docs/harness-upgrade-plan.md E0）。不调模型，只读 run.mjs / ruler.mjs 写的 JSONL。
//
//   node tools/benchmarks/compare.mjs --a base.jsonl[:label] --b new.jsonl[:label] [--boot 10000] [--seed 1] [--json]
//
// 口径：
//   - 主指标：通过率差（B − A）。同一题的几遍结果彼此相关，不能当独立样本：按「题」做聚类 bootstrap，
//     每次有放回地抽题，算各题通过率差的平均，取 2.5% / 97.5% 分位当 95% 置信区间。
//   - 配对检验：同一题、同一遍号（task#run）两边都有的才配成一对；精确 McNemar（只看一边过一边没过的对数，双侧二项检验）。
//   - 次要指标：花费、秒数、工具轮数 —— 每题取各遍中位数，再对「B 中位 − A 中位」做同样的聚类 bootstrap。
//   - 守卫事件（第一百九十五轮）：每遍平均触发几次，按 kind 列出两边。
//   - 指纹：每一行的 cli.commit / cli.dirty / setupHash。同一组里混了不同的提交，或者有没提交的改动，会写进 warnings。
//   - 只有一边有的题不进比较，单独列出来。置信区间包含 0 就不能宣称有差别。
//   - 共同的题少于 MIN_TASKS 道也不宣称：几道题的聚类 bootstrap 是退化的（1 道题的区间就是 [-100, -100]）。
//   - 带 error 的行（超时、网关断了……）照样算没过，但写进警告：那可能是基础设施，不是 harness。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIN_TASKS = 5;

/** 读 JSONL；spec 是「文件」或「文件:label」，有 label 只留这一组 */
export function loadRows(spec) {
  const m = /^(.*?)(?::([^:/\\]+))?$/.exec(spec);
  const file = m[1];
  const label = m[2] || null;
  const rows = [];
  fs.readFileSync(file, 'utf8').split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    try { rows.push(JSON.parse(l)); } catch { throw new Error(`${file} 第 ${i + 1} 行不是 JSON：${l.slice(0, 60)}`); }
  });
  return label ? rows.filter((r) => r.label === label) : rows;
}

/** 可复现的伪随机数（mulberry32） */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((p, q) => p - q);
  if (!v.length) return null;
  const k = Math.floor(v.length / 2);
  return v.length % 2 ? v[k] : (v[k - 1] + v[k]) / 2;
};
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

/** 每题一个数（diffs[i]）的聚类 bootstrap：返回 { estimate, lo, hi } */
export function bootstrapMean(diffs, { boot = 10_000, seed = 1 } = {}) {
  const xs = diffs.filter((x) => x != null && Number.isFinite(x));
  if (!xs.length) return { estimate: null, lo: null, hi: null, n: 0 };
  const rand = rng(seed);
  const means = new Float64Array(boot);
  for (let b = 0; b < boot; b++) {
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += xs[Math.floor(rand() * xs.length)];
    means[b] = s / xs.length;
  }
  const sorted = Array.from(means).sort((p, q) => p - q);
  return { estimate: mean(xs), lo: quantile(sorted, 0.025), hi: quantile(sorted, 0.975), n: xs.length };
}

/** 精确 McNemar：onlyA = A 过 B 没过的对数，onlyB = 反过来。双侧，p ≤ 1 */
export function mcnemarExact(onlyA, onlyB) {
  const n = onlyA + onlyB;
  if (!n) return 1;
  const k = Math.min(onlyA, onlyB);
  // P(X ≤ k)，X ~ Binomial(n, 0.5)；用对数避免大 n 溢出
  let logC = 0;
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    tail += Math.exp(logC - n * Math.LN2);
  }
  return Math.min(1, 2 * tail);
}

const byTask = (rows) => {
  const map = new Map();
  for (const r of rows) {
    if (!r || !r.task) continue;
    if (!map.has(r.task)) map.set(r.task, []);
    map.get(r.task).push(r);
  }
  return map;
};

const fingerprint = (rows) => {
  const commits = new Set(rows.map((r) => (r.cli && r.cli.commit) || null));
  const setups = new Set(rows.map((r) => r.setupHash || null));
  return {
    commits: [...commits],
    dirty: rows.some((r) => r.cli && r.cli.dirty),
    setups: [...setups],
  };
};

const guardRate = (rows) => {
  const total = {};
  for (const r of rows) for (const [k, v] of Object.entries((r.metrics && r.metrics.guards) || {})) total[k] = (total[k] || 0) + v;
  return Object.fromEntries(Object.entries(total).map(([k, v]) => [k, v / Math.max(1, rows.length)]));
};

const METRICS = {
  cost: (r) => (r.metrics && typeof r.metrics.cost === 'number' ? r.metrics.cost : null),
  seconds: (r) => (typeof r.seconds === 'number' ? r.seconds : null),
  toolRounds: (r) => (typeof r.toolRounds === 'number' ? r.toolRounds : null),
};

/** 两组行 → 比较结果（纯函数，判据直接喂造出来的行） */
export function compareRuns(rowsA, rowsB, { boot = 10_000, seed = 1 } = {}) {
  const A = byTask(rowsA);
  const B = byTask(rowsB);
  const tasks = [...A.keys()].filter((t) => B.has(t)).sort();
  const onlyInA = [...A.keys()].filter((t) => !B.has(t)).sort();
  const onlyInB = [...B.keys()].filter((t) => !A.has(t)).sort();
  const rate = (list) => list.filter((r) => r.pass).length / list.length;

  const perTask = tasks.map((t) => ({ task: t, a: rate(A.get(t)), b: rate(B.get(t)), runsA: A.get(t).length, runsB: B.get(t).length }));
  const pass = bootstrapMean(perTask.map((x) => x.b - x.a), { boot, seed });

  // 配对：task#run 两边都有
  let both = 0; let neither = 0; let onlyA = 0; let onlyB = 0;
  for (const t of tasks) {
    const runsB = new Map(B.get(t).map((r) => [r.run, r]));
    for (const ra of A.get(t)) {
      const rb = runsB.get(ra.run);
      if (!rb) continue;
      if (ra.pass && rb.pass) both++;
      else if (!ra.pass && !rb.pass) neither++;
      else if (ra.pass) onlyA++;
      else onlyB++;
    }
  }

  const secondary = {};
  for (const [name, get] of Object.entries(METRICS)) {
    const diffs = tasks.map((t) => {
      const ma = median(A.get(t).map(get));
      const mb = median(B.get(t).map(get));
      return ma == null || mb == null ? null : mb - ma;
    });
    secondary[name] = {
      a: median(tasks.map((t) => median(A.get(t).map(get)))),
      b: median(tasks.map((t) => median(B.get(t).map(get)))),
      diff: bootstrapMean(diffs, { boot, seed: seed + 1 }),
    };
  }

  const inA = tasks.flatMap((t) => A.get(t));
  const inB = tasks.flatMap((t) => B.get(t));
  const fpA = fingerprint(inA);
  const fpB = fingerprint(inB);
  const warnings = [];
  for (const [side, fp] of [['A', fpA], ['B', fpB]]) {
    if (fp.commits.length > 1) warnings.push(`${side} 组混了 ${fp.commits.length} 个 CLI 提交：${fp.commits.join(', ')}`);
    if (fp.commits.includes(null)) warnings.push(`${side} 组有行没有 cli.commit（第一百九十六轮之前的结果，或者 CLI 目录不是 git 仓库）`);
    if (fp.dirty) warnings.push(`${side} 组有行是在有未提交改动的 CLI 上跑的`);
    if (fp.setups.length > 1) warnings.push(`${side} 组混了 ${fp.setups.length} 份 setup`);
  }
  if (fpA.setups.length === 1 && fpB.setups.length === 1 && fpA.setups[0] !== fpB.setups[0]) {
    warnings.push('A、B 两组的 setup 不一样（模型 / 价格 / 地址变了？）：差别不全是 harness 的');
  }
  if (!tasks.length) warnings.push('两组没有共同的题');
  else if (tasks.length < MIN_TASKS) warnings.push(`只有 ${tasks.length} 道共同的题（少于 ${MIN_TASKS} 道），置信区间不可信，不宣称有差别`);
  for (const [side, all, inSide] of [['A', rowsA, inA], ['B', rowsB, inB]]) {
    const noTask = all.filter((r) => !r || !r.task).length;
    if (noTask) warnings.push(`${side} 组有 ${noTask} 行没有 task，没算进去`);
    const errs = inSide.filter((r) => r.error).length;
    if (errs) warnings.push(`${side} 组有 ${errs} 行带 error（算作没过；可能是超时 / 网络，不是 harness）`);
  }

  return {
    tasks: tasks.length, onlyInA, onlyInB,
    passA: inA.length ? inA.filter((r) => r.pass).length / inA.length : null,
    passB: inB.length ? inB.filter((r) => r.pass).length / inB.length : null,
    runsA: inA.length, runsB: inB.length,
    pass, pairs: { both, neither, onlyA, onlyB, p: mcnemarExact(onlyA, onlyB) },
    significant: tasks.length >= MIN_TASKS && pass.lo != null && (pass.lo > 0 || pass.hi < 0),
    secondary, guards: { a: guardRate(inA), b: guardRate(inB) },
    perTask, fingerprints: { a: fpA, b: fpB }, warnings,
  };
}

const pct = (x) => (x == null ? '-' : `${(x * 100).toFixed(1)}%`);
const pp = (x) => (x == null ? '-' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`);
const num = (x, d = 2) => (x == null ? '-' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}`);

export function renderMarkdown(r, { nameA = 'A', nameB = 'B' } = {}) {
  const lines = [];
  lines.push(`# ${nameA} 对 ${nameB}`, '');
  lines.push(`- 共同的题：${r.tasks}；${nameA} ${r.runsA} 遍次，${nameB} ${r.runsB} 遍次`);
  lines.push(`- 通过率：${nameA} ${pct(r.passA)}，${nameB} ${pct(r.passB)}`);
  const verdict = r.significant ? '（不含 0）' : r.tasks < MIN_TASKS ? '（题太少：不能说有差别）' : '（含 0：不能说有差别）';
  lines.push(`- 按题平均的差（${nameB} − ${nameA}）：${pp(r.pass.estimate)} 个百分点，95% 置信区间 [${pp(r.pass.lo)}, ${pp(r.pass.hi)}]${verdict}`);
  lines.push(`- 配对（同题同遍号）：都过 ${r.pairs.both}，都没过 ${r.pairs.neither}，只有 ${nameA} 过 ${r.pairs.onlyA}，只有 ${nameB} 过 ${r.pairs.onlyB}；精确 McNemar p = ${r.pairs.p.toFixed(4)}`);
  for (const [name, s] of Object.entries(r.secondary)) {
    lines.push(`- ${name}：中位 ${nameA} ${s.a == null ? '-' : s.a.toFixed(2)}，${nameB} ${s.b == null ? '-' : s.b.toFixed(2)}；每题中位差 ${num(s.diff.estimate)}，95% 区间 [${num(s.diff.lo)}, ${num(s.diff.hi)}]`);
  }
  const kinds = [...new Set([...Object.keys(r.guards.a), ...Object.keys(r.guards.b)])].sort();
  if (kinds.length) {
    lines.push('', '| 守卫（每遍平均） | ' + nameA + ' | ' + nameB + ' |', '|---|---|---|');
    for (const k of kinds) lines.push(`| ${k} | ${(r.guards.a[k] || 0).toFixed(2)} | ${(r.guards.b[k] || 0).toFixed(2)} |`);
  }
  const moved = r.perTask.filter((x) => x.a !== x.b);
  if (moved.length) {
    lines.push('', '| 题 | ' + nameA + ' | ' + nameB + ' |', '|---|---|---|');
    for (const x of moved) lines.push(`| ${x.task} | ${pct(x.a)}（${x.runsA} 遍） | ${pct(x.b)}（${x.runsB} 遍） |`);
  }
  if (r.onlyInA.length || r.onlyInB.length) lines.push('', `只在一边有、没进比较的题：${[...r.onlyInA, ...r.onlyInB].join('、')}`);
  if (r.warnings.length) lines.push('', '注意：', ...r.warnings.map((w) => `- ${w}`));
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const opt = { boot: 10_000, seed: 1, json: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--json') { opt.json = true; continue; }
    const v = argv[i + 1];
    if (v == null) throw new Error(`${k} 后面缺值`);
    if (k === '--a') opt.a = v;
    else if (k === '--b') opt.b = v;
    else if (k === '--boot' || k === '--seed') {
      if (!/^[1-9][0-9]*$/.test(v)) throw new Error(`${k} 要正整数，收到「${v}」`);
      opt[k.slice(2)] = Number(v);
    }
    else throw new Error(`不认识的参数：${k}`);
    i++;
  }
  if (!opt.a || !opt.b) throw new Error('要 --a 和 --b（文件，或「文件:label」）');
  const r = compareRuns(loadRows(opt.a), loadRows(opt.b), { boot: opt.boot, seed: opt.seed });
  process.stdout.write(opt.json ? `${JSON.stringify(r, null, 2)}\n` : renderMarkdown(r, { nameA: path.basename(opt.a), nameB: path.basename(opt.b) }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (e) { process.stderr.write(`compare: ${e.message}\n`); process.exit(2); }
}
