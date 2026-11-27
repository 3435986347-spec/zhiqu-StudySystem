// Hard 50：题面写在 suite/*.mjs 里（每题一份小仓库 + issue + 隐藏测试 + 参考答案），
// 跑之前materialize 成一个临时目录，形状和尺子（ruler）的题一样，直接复用它的 runEpisode。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** 把一道题落到磁盘：repo/ hidden/ gold/ issue.md task.json */
export function materialize(task, dir) {
  const root = path.join(dir, task.name);
  for (const [rel, text] of Object.entries(task.files)) write(path.join(root, 'repo', rel), text);
  for (const [rel, text] of Object.entries(task.hidden)) write(path.join(root, 'hidden', rel), text);
  for (const [rel, text] of Object.entries(task.gold)) write(path.join(root, 'gold', rel), text);
  write(path.join(root, 'issue.md'), `${task.issue.trim()}\n`);
  write(path.join(root, 'task.json'), `${JSON.stringify({ run: task.run, visible: task.visible, lang: task.lang || 'python' }, null, 2)}\n`);
  return { name: task.name, root, issue: task.issue.trim(), run: task.run, visible: task.visible };
}

export function materializeAll(tasks, prefix = 'hard50-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, tasks: tasks.map((t) => materialize(t, dir)) };
}
