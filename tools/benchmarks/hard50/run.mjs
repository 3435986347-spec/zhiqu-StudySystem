#!/usr/bin/env node
// Hard 50 跑分：真调 zhiqu-cli 的 runTurn（生产系统提示 + 本地工具 + 直连模型），每题一次 episode，
// 干完把隐藏测试盖进去跑一遍，退出码 0 才算过。**不设金额上限**：只记账，不因为花了多少钱停下；
// 唯一的刹车是每题 --timeout-min 分钟和 --max-rounds 轮（都是任务层面的，不是钱）。
//
//   node tools/benchmarks/hard50/run.mjs --cli zhiqu-cli --setup setup.json \
//     --runs 1 --concurrency 2 --out /private/tmp/zhiqu-hard50/run.jsonl
//
// setup.json 的 direct 走直连（keyFile 指一个只有自己能读的文件），没有 direct 就 --server + token。
import fs from 'node:fs';
import path from 'node:path';
import { loadSuite } from './suite/index.mjs';
import { materialize } from './materialize.mjs';
import { subsetNames } from './subset.mjs';
import { runEpisode, setupHash } from '../ruler/ruler.mjs';

const argv = process.argv.slice(2);
const opt = { runs: 1, concurrency: 2, maxRounds: 120, timeoutMin: 20, cli: 'zhiqu-cli', label: 'hard50' };
for (let i = 0; i < argv.length; i += 2) {
  if (argv[i] === '--include-holdout') { opt.includeHoldout = true; i -= 1; continue; }
  const key = { '--cli': 'cli', '--setup': 'setup', '--server': 'server', '--runs': 'runs', '--concurrency': 'concurrency',
    '--max-rounds': 'maxRounds', '--timeout-min': 'timeoutMin', '--tasks': 'tasks', '--subset': 'subset', '--out': 'out', '--label': 'label' }[argv[i]];
  if (!key || argv[i + 1] == null) throw new Error(`不认识的参数：${argv[i]}`);
  opt[key] = ['runs', 'concurrency', 'maxRounds', 'timeoutMin'].includes(key) ? Number(argv[i + 1]) : argv[i + 1];
}
for (const k of ['setup', 'out']) if (!opt[k]) throw new Error(`缺 --${k}`);

const setupText = fs.readFileSync(opt.setup, 'utf8');
const setup = JSON.parse(setupText);
const direct = setup.direct
  ? { ...setup.direct, key: setup.direct.keyFile ? fs.readFileSync(setup.direct.keyFile, 'utf8').trim() : setup.direct.key }
  : null;
if (!direct && !opt.server) throw new Error('setup.json 里没有 direct 就要给 --server');

if (opt.tasks && opt.subset) throw new Error('--tasks 和 --subset 只能给一个');
const only = opt.tasks ? opt.tasks.split(',') : opt.subset ? subsetNames(opt.subset, { includeHoldout: Boolean(opt.includeHoldout) }) : null;
const tasks = loadSuite().filter((t) => !only || only.includes(t.name));
if (!tasks.length) throw new Error('没有题目');
if (only && tasks.length !== only.length) throw new Error(`子集里有不存在的题名：${only.filter((name) => !tasks.some((t) => t.name === name)).join('、')}`);

// 题目落盘一次，路径固定，便于事后看现场；--tasks 变了也只是多几个目录
const taskRoot = path.join(path.dirname(path.resolve(opt.out)), 'tasks');
fs.mkdirSync(taskRoot, { recursive: true });
const prepared = new Map(tasks.map((t) => [t.name, materialize(t, taskRoot)]));

const done = new Set();
if (fs.existsSync(opt.out)) {
  for (const line of fs.readFileSync(opt.out, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const row = JSON.parse(line); if (row && row.task && Number.isInteger(row.run)) done.add(`${row.task}#${row.run}`); } catch { /* 坏行忽略 */ }
  }
}

const queue = [];
for (let r = 1; r <= opt.runs; r++) for (const t of tasks) if (!done.has(`${t.name}#${r}`)) queue.push({ r, t });

let index = 0;
const results = [];
const started = Date.now();

async function worker(slot) {
  for (;;) {
    const job = queue[index++];
    if (!job) return;
    const { r, t } = job;
    const at = new Date().toISOString();
    let res;
    try {
      res = await runEpisode(prepared.get(t.name), {
        cliDir: path.resolve(opt.cli), server: opt.server, token: setup.token, modelId: setup.modelId,
        maxRounds: opt.maxRounds, timeoutMs: opt.timeoutMin * 60_000, direct, price: setup.price || null,
      });
    } catch (e) {
      res = { task: t.name, pass: false, error: String((e && e.message) || e) };
    }
    const row = { label: opt.label, run: r, at, setupHash: setupHash(setupText), ...res };
    fs.appendFileSync(opt.out, `${JSON.stringify(row)}\n`);
    results.push(row);
    const m = res.metrics || {};
    const mark = res.pass ? '过' : '没过';
    process.stderr.write(`[${slot}] ${opt.label} #${r} ${t.name}: ${mark}  ${res.toolRounds ?? '-'} 轮  ${res.seconds ?? '-'}s`
      + (m.cost == null ? '' : `  ¥${m.cost.toFixed(3)}`)
      + (res.error ? `  错：${String(res.error).slice(0, 100)}` : '') + '\n');
  }
}

await Promise.all(Array.from({ length: Math.max(1, opt.concurrency) }, (_, i) => worker(i + 1)));

const rows = fs.existsSync(opt.out)
  ? fs.readFileSync(opt.out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.label === opt.label)
  : results;
const pass = rows.filter((x) => x.pass).length;
const cost = rows.reduce((n, x) => n + (x.metrics && x.metrics.cost ? x.metrics.cost : 0), 0);
const times = rows.map((x) => x.seconds).filter((x) => typeof x === 'number').sort((a, b) => a - b);
const med = times.length ? times[Math.floor(times.length / 2)] : null;
console.log(`\n${opt.label}：${pass}/${rows.length} 过（${rows.length ? Math.round((pass / rows.length) * 100) : 0}%），`
  + `中位 ${med == null ? '-' : `${med}s`}，合计 ¥${cost.toFixed(3)}（不设上限，仅记账），`
  + `墙钟 ${Math.round((Date.now() - started) / 1000)}s`);
