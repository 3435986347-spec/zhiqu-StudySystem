// Hard 50 题库：五批，每批 10 题。题目是数据，跑之前由 materialize.mjs 落成目录。
import { tasks as algos } from './algos.mjs';
import { tasks as text } from './text.mjs';
import { tasks as time } from './time.mjs';
import { tasks as state } from './state.mjs';
import { tasks as repo } from './repo.mjs';
import { tasks as brutal1 } from './brutal1.mjs';
import { tasks as brutal2 } from './brutal2.mjs';

// 第一百五十轮：原来这 8 道单文件小题太容易（deepseek-flash 一遍全过，中位 8 秒），
// 换成 brutal1 / brutal2 里的多文件硬题。题数还是 50。
const DROPPED = new Set([
  'topo-cycle-report', 'smooth-wrr', 'bloom-sizing', 'retry-backoff',
  'percentile', 'stable-stats', 'business-days', 'tag-cache',
]);

export function loadSuite() {
  const all = [...algos, ...text, ...time, ...state, ...repo, ...brutal1, ...brutal2]
    .filter((t) => !DROPPED.has(t.name));
  const seen = new Set();
  for (const t of all) {
    if (seen.has(t.name)) throw new Error(`题目重名：${t.name}`);
    seen.add(t.name);
  }
  return all;
}
