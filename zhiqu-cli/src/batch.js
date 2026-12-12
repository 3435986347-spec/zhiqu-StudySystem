// /batch：把一件事拆成几件互不重叠的事，每件一个 worktree、一个子 agent，并行做。
//
// Claude Code 那样：先研究、再拆成 5–30 件、给用户看计划、批准了才动手。
// 这里取它最要紧的三件事：
//   1. **拆解是模型干的**（让它读代码库再拆，不是拿正则切句子）；
//   2. **每件一个 git worktree**（互不干扰，合并的时候才碰面）；
//   3. **先给计划、用户批准了才做**。
//
// 为什么 worktree 要在工作区外面一点：worktree 里要能写文件，
// 而工作区里的 .git / .zhiqu 是模型不许碰的（local.js 的 protectedDir）——
// 所以 worktree 放在 .zhiqu/batch/ 下面：主 agent 碰不到它，每个子 agent 的根就是它自己。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childEnv, resolveOnPath } from './tools/exec.js';
import { LocalTools } from './tools/local.js';
import { WorkspaceSnapshots } from './snapshots.js';

export const MAX_UNITS = 6;
export const MIN_UNITS = 2;
const BATCH_DIR = '.zhiqu/batch';

/** 问模型一次，要一段文字（拆解用）。不走整轮循环 —— 这里只要一次回答。 */
export async function askOnce(ctx, system, user, { maxTokens = 2000 } = {}) {
  const body = {
    modelId: ctx.model ? ctx.model.id : null,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    tools: [],
    maxTokens,
  };
  if (ctx.effort) body.reasoning = ctx.effort;
  let text = '';
  let done = null;
  const onEvent = (name, data) => {
    if (name === 'delta') text += String(data.text || '');
    else if (name === 'done') done = data;
  };
  if (ctx.modelClient) await ctx.modelClient.stream(body, onEvent, {});
  else if (ctx.api) await ctx.api.stream('/api/harness/model/stream', body, onEvent, {});
  else throw new Error('没有可用的模型连接');
  return String(text || (done && done.message && done.message.content) || '').trim();
}

/** 从模型的回答里挑出那个 JSON 数组（模型爱在前后加话，按第一个 [ 到最后一个 ] 取）。 */
export function parseUnits(text) {
  const s = String(text || '');
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  let list;
  try { list = JSON.parse(s.slice(start, end + 1)); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return list
    .map((u) => ({
      title: String((u && u.title) || '').trim().slice(0, 60),
      task: String((u && u.task) || '').trim().slice(0, 4000),
    }))
    .filter((u) => u.title && u.task)
    .slice(0, MAX_UNITS);
}

/** 让模型把这件事拆成几件互不重叠、各自能验证的事。 */
export async function planBatch(ctx, instruction) {
  const system = [
    '你是一个任务拆分器。用户要在一个代码库里做一件事，你把它拆成几件互不重叠、能各自独立验证的事。',
    '',
    '规则：',
    `- 拆成 ${MIN_UNITS} 到 ${MAX_UNITS} 件。少于 ${MIN_UNITS} 件就别拆，多于 ${MAX_UNITS} 件就合并。`,
    '- 每件都要能单独做完并验证（改哪些文件、跑什么测试）。',
    '- 每件不能改别的件要改的文件。',
    '- task 写给一个子 agent：它看不到你和用户的对话，所以要写全（目标、范围、怎么验证）。',
    '',
    '只回一个 JSON 数组，不要别的字：',
    '[{"title":"简短标题","task":"给子 agent 的完整任务说明"}]',
  ].join('\n');
  const text = await askOnce(ctx, system, instruction);
  return parseUnits(text);
}

/**
 * /batch 的 git 子进程环境：和命令行跑普通命令一样用最小环境（不继承 ZHIQU_TOKEN 等），
 * 再关掉系统/用户 git 配置，别让仓库里的配置叫起别的程序（第三百零一轮 F62）。
 */
export function gitEnv(binary, cwd) {
  return {
    ...childEnv(binary, cwd),
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0',
  };
}

function gitBinary() {
  const git = resolveOnPath('git');
  if (!git) throw new Error('找不到 git');
  return git;
}

/** 这是不是一个能建 worktree 的仓库。 */
export function repoCheck(root) {
  let git;
  try { git = gitBinary(); } catch { return { ok: false, error: '找不到 git，或者这里不是 git 仓库：/batch 要给每一件建一个 worktree' }; }
  try {
    const out = execFileSync(git, ['rev-parse', '--is-inside-work-tree'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv(git, root) });
    if (String(out).trim() !== 'true') return { ok: false, error: '这里不是 git 仓库：/batch 要给每一件建一个 worktree' };
  } catch {
    return { ok: false, error: '找不到 git，或者这里不是 git 仓库：/batch 要给每一件建一个 worktree' };
  }
  try {
    execFileSync(git, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
      { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv(git, root) });
  } catch {
    return { ok: false, error: '这个仓库还没有提交过：worktree 是从某个提交开出来的，先提交一次' };
  }
  return { ok: true };
}

/**
 * 分支名要能当 git ref 用：ref 里不能有 '..'、不能以 '.' 结尾、不能以 '.lock' 结尾（第二百九十轮）。
 * 标题里的「……」原来会变成 '...' —— 整段被中文换掉后只剩三个点，slug 成了 '...'，分支名含 '..'，git 直接拒绝，
 * 那一件被跳过，只报一行错。
 */
export function batchSlug(name, index) {
  let slug = String(name || '').trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  slug = slug.replace(/\.{2,}/g, '.').replace(/\.+$/, '');        // '..' 和结尾的点
  if (/\.lock$/i.test(slug)) slug = slug.slice(0, -5);              // 结尾的 .lock
  return slug || `unit-${index + 1}`;
}

/** 给一件建一个 worktree（分支和目录都带序号）。 */
export function addWorktree(root, name, index) {
  const slug = batchSlug(name, index);
  const branch = `zhiqu/batch-${index + 1}-${slug}`;
  const dir = path.join(root, BATCH_DIR, `${index + 1}-${slug}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const git = gitBinary();
  execFileSync(git, ['worktree', 'add', '-b', branch, dir, 'HEAD'],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv(git, root) });
  return { branch, dir };
}

/** 收掉一批 worktree（分支留着，合并的人自己决定）。 */
export function removeWorktrees(root, dirs) {
  const removed = [];
  for (const dir of dirs || []) {
    try {
      const git = gitBinary();
      execFileSync(git, ['worktree', 'remove', '--force', dir],
        { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv(git, root) });
      removed.push(dir);
    } catch { /* 收不掉就留着，用户自己 git worktree remove */ }
  }
  return removed;
}

/**
 * 这个子 agent 在自己的 worktree 里干活：它的工作区、沙箱、后台命令表都是那一个。
 * 传过去的 ctx 是个副本 —— 主会话的 local 不动。
 */
export function unitContext(ctx, dir) {
  const local = new LocalTools({
    root: dir,
    extensions: ctx.settings.extensions,
    commands: ctx.local.commands,
    execTimeoutMs: ctx.local.execTimeoutMs,
    sandbox: ctx.local.sandbox,
    sandboxNetwork: ctx.local.sandboxNetwork,
    sandboxSockets: ctx.local.sandboxSockets,
  });
  return { ...ctx, root: dir, local, snapshots: new WorkspaceSnapshots(dir) };
}
