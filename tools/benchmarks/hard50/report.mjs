#!/usr/bin/env node
// 把 run.mjs 的 JSONL 汇总成一份可读的报告（不调模型）。
//   node tools/benchmarks/hard50/report.mjs --run /private/tmp/zhiqu-hard50/run.jsonl [--label deepseek-flash]
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const file = arg('--run');
if (!file) throw new Error('缺 --run <jsonl>');
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const label = arg('--label');
const picked = label ? rows.filter((r) => r.label === label) : rows;
if (!picked.length) throw new Error('没有记录');

const pass = picked.filter((r) => r.pass).length;
const runs = Math.max(...picked.map((r) => r.run || 1));
const byTask = new Map();
for (const r of picked) {
  if (!byTask.has(r.task)) byTask.set(r.task, []);
  byTask.get(r.task).push(r);
}
const stable = [...byTask.values()].filter((list) => list.length === runs && list.every((r) => r.pass)).length;
const costs = picked.map((r) => (r.metrics && r.metrics.cost) || 0);
const totalCost = costs.reduce((a, b) => a + b, 0);
const times = picked.map((r) => r.seconds).filter((x) => typeof x === 'number').sort((a, b) => a - b);
const median = times.length ? times[Math.floor(times.length / 2)] : null;
const prompt = picked.reduce((n, r) => n + ((r.usage && r.usage.prompt) || 0), 0);
const completion = picked.reduce((n, r) => n + ((r.usage && r.usage.completion) || 0), 0);
const cached = picked.reduce((n, r) => n + ((r.usage && r.usage.cached) || 0), 0);
const rounds = picked.reduce((n, r) => n + (r.toolRounds || 0), 0);
const model = arg('--model') || picked[0].model || picked[0].modelName || '(未知)';

const lines = [];
lines.push(`# Hard 50 评测结果（${picked[0].label}）`);
lines.push('');
lines.push(`- 模型：${model}（直连）`);
lines.push(`- 时间：${picked[0].at}`);
lines.push(`- 题数：${byTask.size}，跑了 ${runs} 遍，共 ${picked.length} 次`);
lines.push(`- pass@1：${pass}/${picked.length}（${Math.round((pass / picked.length) * 100)}%）`);
lines.push(`- 稳定通过（${runs}/${runs} 遍全过）：${stable}/${byTask.size}（${Math.round((stable / byTask.size) * 100)}%）`);
lines.push(`- 中位耗时：${median == null ? '-' : `${median}s`}，合计工具轮次 ${rounds}`);
lines.push(`- token：输入 ${prompt.toLocaleString()}（缓存命中 ${cached.toLocaleString()}），输出 ${completion.toLocaleString()}`);
lines.push(`- 估算花费：¥${totalCost.toFixed(3)}（**未设金额上限**，只是记账）`);
lines.push('');
lines.push(`| 题 | ${Array.from({ length: runs }, (_, i) => `第 ${i + 1} 遍`).join(' | ')} | 中位秒 | 总花费 |`);
lines.push(`|---|${Array.from({ length: runs }, () => '---').join('|')}|---|---|`);
for (const [task, list] of [...byTask.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const cells = Array.from({ length: runs }, (_, i) => {
    const row = list.find((r) => (r.run || 1) === i + 1);
    return row ? (row.pass ? '过' : '没过') : '-';
  });
  const secs = list.map((r) => r.seconds).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  const med = secs.length ? secs[Math.floor(secs.length / 2)] : '-';
  const cost = list.reduce((n, r) => n + ((r.metrics && r.metrics.cost) || 0), 0);
  lines.push(`| ${task} | ${cells.join(' | ')} | ${med} | ¥${cost.toFixed(3)} |`);
}
const failed = picked.filter((r) => !r.pass);
if (failed.length) {
  lines.push('');
  lines.push('## 没过的记录');
  for (const r of failed) {
    lines.push('');
    lines.push(`### ${r.task}（第 ${r.run || 1} 遍）`);
    if (r.error) lines.push(`- 错误：${r.error}`);
    if (r.hiddenTail) lines.push('```', r.hiddenTail.trim(), '```');
  }
}
const text = `${lines.join('\n')}\n`;
const out = path.join(path.dirname(path.resolve(file)), 'summary.md');
fs.writeFileSync(out, text);
console.log(text);
console.log(`写到 ${out}`);
