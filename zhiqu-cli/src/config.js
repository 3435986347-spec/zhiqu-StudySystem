// 配置。npm 版 zhiqu 有自己的一套，放在 .zhiqu/ 下（用户 2026-09-24 定的）：
//
//   ~/.zhiqu/config.json          用户级：服务器、令牌、默认模型、默认档位（600 权限）
//   <工作区>/.zhiqu/settings.json  项目级：同样的键，覆盖用户级 —— 但**不收令牌**（这个文件可能被提交）
//   ~/.zhiqu/system.md            系统内容：第一次运行时写一份内置系统提示，之后以它为准，用户可以改
//   <工作区>/.zhiqu/system.md      项目级系统内容，优先
//
// 环境变量 ZHIQU_HOME 可以把用户级目录挪走（测试用）；ZHIQU_SERVER / ZHIQU_TOKEN 覆盖对应的配置。
import { agentLimits } from './subagents.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_SYSTEM_PROMPT } from './prompt.js';

import { packageDefaultServer } from './defaults.js';

// 默认服务器来自 package.json 的 zhiqu.defaultServer：仓库里是本机桌面应用（测试用），发布版是服务器地址。见 defaults.js
export const DEFAULT_SERVER = packageDefaultServer();
export const MODES = ['plan', 'ask', 'auto'];
const MODE_ALIASES = { read: 'plan', readonly: 'plan', write: 'ask', exec: 'auto', confirm: 'ask', default: 'ask' };

// 思考档位（第一百零八轮，用户 2026-11-07 定的名字，网页同一套）：instant 不思考，往后越想越久、越费 token。
// 不说就听服务端的默认（app.ai.harness-reasoning）。
export const EFFORTS = ['instant', 'medium', 'high', 'extra', 'max'];
// shell 的沙箱能不能联网（第一百零九轮）：默认 on（2026-11-10 用户定的「所有人都可以联网」）。
// 原来默认全断、包括本机 —— 本机可能跑着没密码的数据库。现在默认开，想关的人用 --sandbox-network off 或用户级配置。
export const SANDBOX_NETWORKS = ['off', 'local', 'on'];
/**
 * 直连供应商（第一百二十九轮）：用户自己填完整 URL，请求不经服务器。
 * **只认用户级配置**（resolveSettings 里不从项目读）：克隆下来的仓库不能把你的模型地址换成它的服务器，
 * 那等于把代码和对话直接送出去。地址不校验格式 —— 用户明确要求「不做格式校验，直接填完整url」。
 */
export function normalizeDirect(value) {
  if (!value || typeof value !== 'object') return null;
  const url = typeof value.url === 'string' ? value.url.trim() : '';
  const model = typeof value.model === 'string' ? value.model.trim() : '';
  if (!url || !model) return null;   // 少了哪个都用不了，当作没配
  return {
    protocol: value.protocol === 'anthropic' ? 'anthropic' : 'openai',
    url,
    key: typeof value.key === 'string' ? value.key : '',
    model,
    maxTokens: Number(value.maxTokens) > 0 ? Number(value.maxTokens) : 8192,
    // 直连的模型窗口服务端不知道，得自己填；不填按 64k 保守算（小了会早压缩，大了会超窗口被拒）
    contextWindow: Number(value.contextWindow) > 0 ? Number(value.contextWindow) : 64_000,
  };
}

export function normalizeSandboxNetwork(value) {
  const s = String(value ?? '').trim().toLowerCase();
  return SANDBOX_NETWORKS.includes(s) ? s : null;
}
export function normalizeEffort(value) {
  const s = String(value ?? '').trim().toLowerCase();
  return EFFORTS.includes(s) ? s : null;
}

export function normalizeMode(value) {
  const v = String(value || '').trim().toLowerCase();
  if (MODES.includes(v)) return v;
  return MODE_ALIASES[v] || null;
}

export function userDir() {
  return process.env.ZHIQU_HOME ? path.resolve(process.env.ZHIQU_HOME) : path.join(os.homedir(), '.zhiqu');
}

/**
 * 读坏了的配置文件（在、但不是合法 JSON）记在这里，启动时说出来（第十六轮）。原来坏了就当没有这个文件、一声不吭：
 * ~/.zhiqu/config.json 手改多了个逗号 → 「还没登录」（明明登录过）；.zhiqu/settings.json 坏了 → 允许的命令悄悄不生效。
 */
const brokenFiles = new Map();
function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }      // 没有这个文件：正常
  try {
    const v = JSON.parse(text);
    brokenFiles.delete(file);
    return v;
  } catch (e) {
    brokenFiles.set(file, e.message);
    return fallback;
  }
}
/** 一个坏掉的配置文件说成一句话：哪个文件、错在哪、这次怎么处理、文件动没动。 */
export function describeBroken(file, error, root) {
  const shown = file.startsWith(userDir()) ? file.replace(os.homedir(), '~') : path.relative(root || process.cwd(), file) || file;
  const effect = path.basename(file) === 'config.json' && file.startsWith(userDir())
    ? '这次按没有这个文件算 —— 登录信息和个人设置都读不到'
    : path.basename(file) === 'trusted.json'
      ? '这次所有项目都按没信任算（项目配置不用）；zhiqu trust 会重写一份'
    : path.basename(file) === 'settings.json'
      ? '里面的设置（允许的命令、档位等）这次都不生效'
      : '这次按没有这个文件算';
  return `${shown} 不是合法的 JSON（${error}）：${effect}。文件没动，改好之后重新运行`;
}

/** 原子写：先写临时文件再改名 —— 写到一半被打断不会留下半个 JSON。 */
export function writeFileAtomic(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 临时文件名带上进程号和一个随机数：同一个进程里两次写同一个文件也不会撞在同一个临时文件上
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
  if (mode) { try { fs.chmodSync(file, mode); } catch { /* Windows */ } }
}

export function loadUserConfig() {
  return readJson(path.join(userDir(), 'config.json'), {});
}

export function saveUserConfig(patch) {
  const dir = userDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'config.json');
  // 原来的文件坏了：先另存一份再写。它可能是用户手改到一半的（里面有令牌、服务器地址），按「空」合并写回去就全丢了 ——
  // 而这里每次启动都会走到（记 system.md 的指纹），坏文件原来一启动就被悄悄换掉
  loadUserConfig();
  if (brokenFiles.has(file)) {
    const backup = `${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(file, backup);
      brokenFiles.delete(file);
      process.stderr.write(`! ${file.replace(os.homedir(), '~')} 不是合法的 JSON，已另存为 ${path.basename(backup)}，再写入新的配置\n`);
    } catch { /* 挪不动就照原样写：不能因为这个卡住 */ }
  }
  const next = { ...loadUserConfig(), ...patch };
  for (const [k, v] of Object.entries(next)) if (v === undefined || v === null) delete next[k];
  writeFileAtomic(path.join(dir, 'config.json'), `${JSON.stringify(next, null, 2)}\n`, 0o600);
  return next;
}

export function loadProjectSettings(root) {
  const settings = readJson(path.join(root, '.zhiqu', 'settings.json'), {});
  const warnings = [];
  if (settings && Object.prototype.hasOwnProperty.call(settings, 'token')) {
    delete settings.token;
    warnings.push('.zhiqu/settings.json 里的 token 已忽略 —— 这个文件可能被提交进仓库，令牌只放在 ~/.zhiqu/config.json');
  }
  return { settings: settings || {}, warnings };
}

// ── 项目要先信任（第二百零八轮，H7）────────────────────────────────────────
// 克隆一个仓库跑一次 zhiqu：仓库里的 .zhiqu/settings.json 原来能把档位设成 auto、把 server 指到别的主机（命令行带着用户的令牌发过去）、
// 改允许的命令；.zhiqu/mcp.json 一启动就拉起进程；.zhiqu/skills、.zhiqu/system.md 进系统提示。没信任过的项目这些一律不认。
// 信任记录只在用户级的 ~/.zhiqu/trusted.json（项目里写一份不算），按真实路径认（软链、结尾的 / 都是同一个）。
/** 项目设置里要信任才认的键；sandboxNetwork、agents 这些本来就只认用户级 */
export const TRUSTED_KEYS = ['mode', 'server', 'model', 'effort', 'maxRounds', 'execTimeoutMs', 'allowedCommands', 'extensions', 'hooks'];
const trustFile = () => path.join(userDir(), 'trusted.json');
const realDir = (dir) => { try { return fs.realpathSync(path.resolve(dir)); } catch { return path.resolve(dir); } };

function trustedList() {
  // 坏了：按没信任算，并且记进 brokenFiles 说出来（readJson 的规矩，不悄悄当没有）；zhiqu trust 会重写一份好的
  const j = readJson(trustFile(), {}) || {};
  return Array.isArray(j.projects) ? j.projects.filter((p) => typeof p === 'string') : [];
}

export function isTrusted(root) {
  return trustedList().includes(realDir(root));
}

export function setTrusted(root, yes) {
  const dir = realDir(root);
  const list = trustedList().filter((p) => p !== dir);
  if (yes) list.push(dir);
  fs.mkdirSync(userDir(), { recursive: true, mode: 0o700 });
  writeFileAtomic(trustFile(), `${JSON.stringify({ projects: list.sort() }, null, 2)}\n`, 0o600);
  return dir;
}

/** 这个项目里有哪些东西要信任了才用：给启动时那一问、zhiqu trust 说清是什么 */
export function projectTrustNeeded(root) {
  const out = [];
  const settings = readJson(path.join(root, '.zhiqu', 'settings.json'), {}) || {};
  const keys = TRUSTED_KEYS.filter((k) => settings[k] != null);
  if (keys.length) out.push(`.zhiqu/settings.json（${keys.join('、')}）`);
  if (fs.existsSync(path.join(root, '.zhiqu', 'mcp.json'))) out.push('.zhiqu/mcp.json');
  try { if (fs.readdirSync(path.join(root, '.zhiqu', 'skills')).length) out.push('.zhiqu/skills'); } catch { /* 没有 */ }
  if (fs.existsSync(path.join(root, '.zhiqu', 'system.md'))) out.push('.zhiqu/system.md');
  return out;
}

/** 各层合在一起：命令行参数 > 环境变量 > 项目（信任过才认）> 用户 > 默认。 */
export function resolveSettings(root, flags = {}) {
  const user = loadUserConfig();
  const loaded = loadProjectSettings(root);
  const { warnings } = loaded;
  const projectTrusted = isTrusted(root);
  let project = loaded.settings;
  if (!projectTrusted) {
    const ignored = TRUSTED_KEYS.filter((k) => project[k] != null);
    const needed = projectTrustNeeded(root);
    if (needed.length) warnings.push(`没信任过这个项目，没用它的项目配置：${ignored.length ? `.zhiqu/settings.json 里的 ${ignored.join('、')}` : ''}${ignored.length && needed.length > 1 ? '，' : ''}${needed.filter((n) => !n.startsWith('.zhiqu/settings.json')).join('、')}。看过觉得没问题的话运行 zhiqu trust`);
    project = Object.fromEntries(Object.entries(project).filter(([k]) => !TRUSTED_KEYS.includes(k)));
  }
  const pick = (key, envName) => flags[key] ?? (envName ? process.env[envName] : undefined) ?? project[key] ?? user[key];
  const mode = normalizeMode(pick('mode')) || 'ask';
  return {
    server: stripSlash(pick('server', 'ZHIQU_SERVER') || DEFAULT_SERVER),
    // 服务器地址是从哪来的（第一百二十六轮 review）：连不上本机时教人换，要说对改哪一处 ——
    // 「zhiqu login --server」只写用户配置，地址要是从环境变量 / 项目设置来的，照着做下一次还是老地址
    serverSource: flags.server != null ? 'flag' : process.env.ZHIQU_SERVER ? 'env' : project.server != null ? 'project' : user.server != null ? 'user' : 'default',
    token: process.env.ZHIQU_TOKEN || user.token || '',
    model: pick('model') ?? null,
    // 直连供应商：只认用户级（见 normalizeDirect 的注释），配了就不走服务器网关、也不用登录
    direct: normalizeDirect(user.direct),
    mode,
    effort: normalizeEffort(pick('effort')),
    // 只认命令行参数和用户级配置，不认项目里的 .zhiqu/settings.json：克隆下来的仓库不能给自己改网络档位。
    // 没说就是 on（2026-11-10 用户定的）；用户自己写了 off 才算关。
    sandboxNetwork: normalizeSandboxNetwork(flags.sandboxNetwork ?? user.sandboxNetwork) || 'on',
    // 沙箱里能连的系统 Unix socket（第二百一十三轮）：默认一个都不能连（docker.sock 连上就等于 root）；只认用户级点名的，项目配置改不了
    sandboxSockets: Array.isArray(user.sandboxSockets) ? user.sandboxSockets.filter((p) => typeof p === 'string') : [],
    // 子 agent 的开关和上限（第一百二十三轮）：同样只认用户级配置 —— 克隆下来的仓库不能替用户调高花费
    agents: agentLimits(user.agents),
    // 一轮最多调几轮工具：0 = 不限（用户 2026-11-12）。原来默认 80，一个要改十来个文件的活做到一半就停，
    // 下一次还得从头看一遍、临时脚本重建一遍。想自己设一个上限就写进配置。
    maxRounds: Number(project.maxRounds ?? user.maxRounds ?? 0),
    execTimeoutMs: Number(project.execTimeoutMs ?? user.execTimeoutMs ?? 120_000),
    allowedCommands: project.allowedCommands ?? user.allowedCommands ?? null,
    // 思考过程默认不显示（用户 2026-09-28）；/verbose 或 --verbose 打开，/verbose 会记进 ~/.zhiqu/config.json
    showThinking: Boolean(flags.verbose ?? user.showThinking ?? false),
    extensions: project.extensions ?? user.extensions ?? null,
    // 只说这一次读的那两份：同一个进程里读过别的目录的坏文件（测试、登录后重读）不该混进来
    projectTrusted,
    warnings: warnings.concat([path.join(userDir(), 'config.json'), trustFile(), path.join(root, '.zhiqu', 'settings.json')]
      .filter((f) => brokenFiles.has(f)).map((f) => describeBroken(f, brokenFiles.get(f), root))),
  };
}

export function stripSlash(url) {
  let s = String(url || '').trim();
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * 系统内容（用户说的「里面可以保留一次系统内容」）：
 *   - ~/.zhiqu/system.md 不存在 → 写一份内置版本（只这一次），记下它的指纹；
 *   - 存在且没被改过（指纹对得上）、而内置版本更新了 → 跟着更新 —— 没改过的副本不该把人困在旧提示里；
 *   - 用户改过 → 一个字都不动；内置版本有更新时提示一次，/system diff 可以看差别。
 * 工作区的 .zhiqu/system.md 存在时优先。
 */
export function systemContent(root) {
  const projectFile = path.join(root, '.zhiqu', 'system.md');
  // 项目的 system.md 整个换掉系统提示：信任过才用（第二百零八轮）
  if (fs.existsSync(projectFile) && isTrusted(root)) {
    return { text: fs.readFileSync(projectFile, 'utf8'), source: 'project', file: projectFile, notice: null };
  }
  const file = path.join(userDir(), 'system.md');
  const cfg = loadUserConfig();
  // config.json 坏了：记不了也读不到指纹，就不做这套记账 —— 否则每次启动都会去写（把坏文件换掉），
  // 还会因为读不到指纹误报「你的 system.md 改过」。system.md 在就照它用，不在就用内置的，都不写盘
  if (brokenFiles.has(path.join(userDir(), 'config.json'))) {
    return fs.existsSync(file)
      ? { text: fs.readFileSync(file, 'utf8'), source: 'user', file, notice: null }
      : { text: BUILTIN_SYSTEM_PROMPT, source: 'builtin', file, notice: null };
  }
  const builtinHash = sha(BUILTIN_SYSTEM_PROMPT);
  let notice = null;
  if (!fs.existsSync(file)) {
    writeFileAtomic(file, BUILTIN_SYSTEM_PROMPT);
    saveUserConfig({ systemFileHash: builtinHash, systemBuiltinHash: builtinHash });
    return { text: BUILTIN_SYSTEM_PROMPT, source: 'user', file, notice: `已把系统内容写到 ${file}（之后以它为准，可以改）` };
  }
  const text = fs.readFileSync(file, 'utf8');
  const fileHash = sha(text);
  if (cfg.systemBuiltinHash !== builtinHash) {
    if (fileHash === cfg.systemFileHash) {
      writeFileAtomic(file, BUILTIN_SYSTEM_PROMPT);
      saveUserConfig({ systemFileHash: builtinHash, systemBuiltinHash: builtinHash });
      return { text: BUILTIN_SYSTEM_PROMPT, source: 'user', file, notice: '内置系统内容有更新，你没改过那一份，已跟着更新' };
    }
    notice = '内置系统内容有更新；你的 ~/.zhiqu/system.md 改过，所以没动它。/system diff 可以看差别，/system reset 换成新版';
    saveUserConfig({ systemBuiltinHash: builtinHash });
  }
  return { text, source: 'user', file, notice };
}

export function resetSystemContent() {
  const file = path.join(userDir(), 'system.md');
  writeFileAtomic(file, BUILTIN_SYSTEM_PROMPT);
  const h = sha(BUILTIN_SYSTEM_PROMPT);
  saveUserConfig({ systemFileHash: h, systemBuiltinHash: h });
  return file;
}
