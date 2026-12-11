// 工具前后跑用户自己的脚本（Claude Code 的 PreToolUse / PostToolUse，收成这两件）。
// 用户级写在 ~/.zhiqu/config.json，这个项目的写在 .zhiqu/settings.json —— 项目这份要先 zhiqu trust 才跑。
// 脚本从 stdin 读一行 JSON（tool_name、tool_input、tool_output），不继承令牌。
// 退出码 2，或者 stdout 的 JSON 里 permissionDecision 是 deny：这一次工具不执行。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EVENTS = ['PreToolUse', 'PostToolUse'];
const HOOK_MS = 10_000;

function hookEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v == null) continue;
    if (/^(PATH|Path|HOME|USERPROFILE|SystemRoot|ComSpec|PATHEXT|TEMP|TMP|TMPDIR|LANG|LC_ALL|SHELL|USER|LOGNAME)$/.test(k)) out[k] = v;
  }
  return out;
}

function pushHooks(out, source, hooks) {
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return;
  for (const event of EVENTS) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!group || typeof group !== 'object') continue;
      const command = typeof group.command === 'string' ? group.command.trim() : '';
      if (!command || command.length > 2000) continue;
      let matcher = null;
      if (typeof group.matcher === 'string' && group.matcher) {
        try { matcher = new RegExp(group.matcher); } catch { continue; }
      }
      out.push({ event, source, command, matcher });
    }
  }
}

/** 要跑的 hook。项目里的那份没信任就不收。 */
export function collectHooks({ root, trusted = false, user = {} } = {}) {
  const out = [];
  pushHooks(out, 'user', user && user.hooks);
  if (trusted && root) {
    let project = null;
    try { project = JSON.parse(fs.readFileSync(path.join(root, '.zhiqu', 'settings.json'), 'utf8')); } catch { project = null; }
    pushHooks(out, 'project', project && project.hooks);
  }
  return out;
}

function hookNote(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return '';
  try {
    const json = JSON.parse(text);
    if (json && typeof json.additionalContext === 'string') return json.additionalContext.trim().slice(0, 500);
    if (json && json.permissionDecision) return '';
  } catch { /* 不是 JSON：原样当一句说明 */ }
  return text.slice(0, 500);
}

function denied(stdout, stderr, code) {
  let reason = String(stderr || '').trim().slice(0, 500);
  try {
    const json = JSON.parse(String(stdout || '').trim());
    if (json && json.permissionDecision === 'deny') {
      return { deny: true, reason: String(json.permissionDecisionReason || reason || 'hook 拒绝了这次调用').slice(0, 500) };
    }
  } catch { /* 没有决定 */ }
  if (code === 2) return { deny: true, reason: reason || 'hook 退出码 2' };
  return null;
}

function runCommand(command, payload, { root, platform = process.platform, env = process.env } = {}) {
  const shell = platform === 'win32' ? (env.ComSpec || 'cmd.exe') : 'sh';
  const args = platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];
  return new Promise((resolve) => {
    let child;
    let out = '';
    let err = '';
    const take = (buf, chunk) => {
      const next = buf + chunk.toString();
      return next.length > 8000 ? next.slice(next.length - 8000) : next;
    };
    try {
      child = spawn(shell, args, {
        cwd: root || undefined,
        env: hookEnv(env),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (e) {
      resolve({ code: -1, out: '', err: e.message });
      return;
    }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经退出 */ } }, HOOK_MS);
    child.stdout.on('data', (d) => { out = take(out, d); });
    child.stderr.on('data', (d) => { err = take(err, d); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: err + e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code == null ? -1 : code, out, err }); });
    try { child.stdin.end(JSON.stringify(payload)); } catch { /* 管道已经关了 */ }
  });
}

/**
 * 跑某一类里对得上工具名的 hook。
 * PreToolUse 可以 deny。PostToolUse 的说明放在 note 里，调用方附在工具结果后面。
 */
export async function runHookEvent(hooks, event, { name, args, root, output } = {}) {
  const list = (Array.isArray(hooks) ? hooks : []).filter((h) => h.event === event && (!h.matcher || h.matcher.test(String(name || ''))));
  let note = '';
  for (const hook of list) {
    const ran = await runCommand(hook.command, {
      hook_event: event,
      tool_name: name,
      tool_input: args || {},
      ...(output != null ? { tool_output: String(output).slice(0, 4000) } : {}),
    }, { root });
    const block = denied(ran.out, ran.err, ran.code);
    if (event === 'PreToolUse' && block) return { deny: true, reason: block.reason, note: '' };
    const extra = hookNote(ran.out);
    if (extra) note = note ? `${note}\n${extra}` : extra;
  }
  return { deny: false, reason: '', note: note.slice(0, 500) };
}
