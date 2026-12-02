// 跟随 Claude Code / Codex 的模型配置（2026-12-02，用户：「像 CC Switch 那样，也能适配 AIS Switch —— CC Switch 更普遍，
// AIS Switch 是我们公司自己的」；选的是「跟着当前启用的」）。
//
// CC Switch 这一类工具（AIS Switch 是它的魔改版）不认识 zhiqu，它做的是把「当前启用的供应商」写进各家 agent 自己的配置：
//   Claude Code  ~/.claude/settings.json 的 env：ANTHROPIC_BASE_URL、ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY、ANTHROPIC_*_MODEL
//   Codex        ~/.codex/config.toml：model_provider → [model_providers.x] 的 base_url / wire_api / env_key，外加 auth.json
// 这里照着读那两份：在 CC Switch 里切到哪个供应商，zhiqu 的 /model 里就出现哪个；没装 CC Switch、手配 Claude Code / Codex 的也一样。
// 只读、不写别人的配置；配置只在这台电脑上，请求从这台电脑直接发（DirectModel），密钥不经服务器。
// 是谁在管这份配置（CC Switch / AIS Switch，启用的是哪个供应商、是不是它的本机代理）从它们的数据库里认出来，只用来写说明；
// 读不了（老 Node 没有 node:sqlite、没装、表变了）就不写，照样能用。读不到配置、列模型超时，都当没有，不挡开工。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { request } from './http.js';
import { USER_AGENT } from './version.js';

/** 很小的 TOML 读法：只认 [段] 和 key = "字符串" / true / false / 数字，够读 Codex 配置里我们要的那几项。 */
export function parseSimpleToml(text) {
  const out = {};
  let section = out;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^\s+|\s+$/g, '');
    if (!line || line.startsWith('#')) continue;
    const head = /^\[([^\]]+)\]$/.exec(line);
    if (head) {
      section = out;
      for (const part of head[1].match(/"[^"]*"|[^.]+/g) || []) {
        const key = part.replace(/^"|"$/g, '').trim();
        section[key] = section[key] && typeof section[key] === 'object' ? section[key] : {};
        section = section[key];
      }
      continue;
    }
    const kv = /^("[^"]+"|[A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].replace(/^"|"$/g, '');
    const value = kv[2].trim();
    let v;
    if (/^"(?:[^"\\]|\\.)*"$/.test(value)) v = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    else if (/^'[^']*'$/.test(value)) v = value.slice(1, -1);
    else if (value === 'true' || value === 'false') v = value === 'true';
    else if (/^-?\d+(\.\d+)?$/.test(value)) v = Number(value);
    else continue;   // 数组、内联表：用不到，不解析
    section[key] = v;
  }
  return out;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const trimSlash = (u) => String(u || '').trim().replace(/\/+$/, '');
const validUrl = (u) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:'; } catch { return false; } };

/** 两个地址是不是同一个（大小写、末尾的 / 不算） */
export function sameUrl(a, b) {
  if (!a || !b) return false;
  try {
    const x = new URL(trimSlash(a)), y = new URL(trimSlash(b));
    return x.protocol === y.protocol && x.host.toLowerCase() === y.host.toLowerCase() && trimSlash(x.pathname) === trimSlash(y.pathname);
  } catch { return trimSlash(a) === trimSlash(b); }
}

/** 地址落在这个 host:port 上（本机代理的判断：配置里的地址指向它监听的端口） */
function pointsAt(url, address, port) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const listen = String(address || '').toLowerCase();
    const local = (h) => h === 'localhost' || h === '::1' || /^127(\.\d+){3}$/.test(h) || h === '0.0.0.0';
    const portOf = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return portOf === Number(port) && (host === listen || (local(host) && local(listen)));
  } catch { return false; }
}

// ── Claude Code ─────────────────────────────────────────────────────────────

const CLAUDE_MODEL_KEYS = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL'];

/**
 * Claude Code 的配置：env 里有 ANTHROPIC_BASE_URL 才算（没有就是官方登录，那条路 zhiqu 用不了）。
 * 模型来自 ANTHROPIC_*_MODEL（名字后面的 [1M] 是 Claude Code 的写法：发出去时去掉，窗口按 100 万算）。
 * 鉴权照 Claude Code：AUTH_TOKEN 走 Authorization: Bearer，API_KEY 走 x-api-key。
 */
export function readClaudeCode({ home = os.homedir(), env = process.env } = {}) {
  const dir = env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude');
  const settings = readJson(path.join(dir, 'settings.json'));
  const vars = settings && settings.env && typeof settings.env === 'object' ? settings.env : null;
  if (!vars) return null;
  const base = trimSlash(vars.ANTHROPIC_BASE_URL);
  if (!base || !validUrl(base)) return null;
  const token = typeof vars.ANTHROPIC_AUTH_TOKEN === 'string' ? vars.ANTHROPIC_AUTH_TOKEN : '';
  const apiKey = typeof vars.ANTHROPIC_API_KEY === 'string' ? vars.ANTHROPIC_API_KEY : '';
  const models = [];
  for (const key of CLAUDE_MODEL_KEYS) {
    const raw = typeof vars[key] === 'string' ? vars[key].trim() : '';
    if (!raw) continue;
    const id = raw.replace(/\[[^\]]*\]$/, '');
    if (models.some((m) => m.id === id)) continue;
    const label = typeof vars[`${key}_NAME`] === 'string' && vars[`${key}_NAME`].trim() ? vars[`${key}_NAME`].trim() : id;
    models.push({ id, label, contextWindow: /\[1m\]$/i.test(raw) ? 1_000_000 : 200_000 });
  }
  return {
    app: 'claude', appName: 'Claude Code', base, protocol: 'anthropic',
    url: `${base}/v1/messages`, modelsUrl: `${base}/v1/models`,
    key: token || apiKey, authHeader: token ? 'bearer' : 'x-api-key',
    models, catalog: [],
  };
}

// ── Codex ───────────────────────────────────────────────────────────────────

/**
 * Codex 的配置：model_provider 指向的那一段有 base_url 才算（官方 ChatGPT 登录那条路 zhiqu 用不了）。
 * wire_api = responses → Responses 协议；chat → Chat Completions。鉴权照 Codex：env_key 指的环境变量，
 * 或者 requires_openai_auth 时 auth.json 里的 OPENAI_API_KEY；都没有就不带（CC Switch 的本机代理自己管鉴权）。
 */
export function readCodex({ home = os.homedir(), env = process.env } = {}) {
  const dir = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(home, '.codex');
  const text = readText(path.join(dir, 'config.toml'));
  if (!text) return null;
  const cfg = parseSimpleToml(text);
  const id = typeof cfg.model_provider === 'string' ? cfg.model_provider : '';
  const provider = id && cfg.model_providers && cfg.model_providers[id];
  if (!provider || typeof provider.base_url !== 'string') return null;
  const base = trimSlash(provider.base_url);
  if (!validUrl(base)) return null;
  const wire = String(provider.wire_api || 'chat').toLowerCase();
  let key = '';
  if (typeof provider.env_key === 'string' && env[provider.env_key]) key = String(env[provider.env_key]);
  if (!key && provider.requires_openai_auth) {
    const auth = readJson(path.join(dir, 'auth.json'));
    if (auth && typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY) key = auth.OPENAI_API_KEY;
  }
  const catalogPath = typeof cfg.model_catalog_json === 'string' ? path.resolve(dir, cfg.model_catalog_json) : '';
  const catalog = catalogPath ? readJson(catalogPath) : null;
  const configured = typeof cfg.model === 'string' && cfg.model ? [{ id: cfg.model, label: cfg.model, contextWindow: 0 }] : [];
  return {
    app: 'codex', appName: 'Codex', base,
    protocol: wire === 'responses' ? 'responses' : 'openai',
    url: wire === 'responses' ? `${base}/responses` : `${base}/chat/completions`,
    modelsUrl: `${base}/models`, key, authHeader: 'bearer',
    models: configured, catalog: catalog && Array.isArray(catalog.models) ? catalog.models : [],
    providerName: typeof provider.name === 'string' ? provider.name : id,
  };
}

// ── 是谁在管：CC Switch 一族的数据库 ─────────────────────────────────────────

/** ~/.cc-switch → CC Switch，~/.ais-switch → AIS Switch：目录名里的短词大写 */
export function switchToolName(dirName) {
  return String(dirName).replace(/^\./, '').split(/[-_]/).filter(Boolean)
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
}

/** node:sqlite 是 Node 22.5+ 才有的；有的版本 import 时打一行 ExperimentalWarning，这一下不让它打到终端上 */
async function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0] && rest[0].type;
    if (type === 'ExperimentalWarning' && /sqlite/i.test(String(warning && warning.message ? warning.message : warning))) return;
    return original.call(process, warning, ...rest);
  };
  try { return await import('node:sqlite'); } catch { return null; } finally { process.emitWarning = original; }
}

const providerBase = (app, settingsConfig) => {
  let cfg;
  try { cfg = JSON.parse(settingsConfig || '{}'); } catch { return ''; }
  if (app === 'claude') return cfg && cfg.env && cfg.env.ANTHROPIC_BASE_URL ? String(cfg.env.ANTHROPIC_BASE_URL) : '';
  const toml = cfg && typeof cfg.config === 'string' ? parseSimpleToml(cfg.config) : null;
  const id = toml && toml.model_provider;
  return toml && id && toml.model_providers && toml.model_providers[id] && toml.model_providers[id].base_url ? String(toml.model_providers[id].base_url) : '';
};

/**
 * 认出这份配置是哪个工具写的：它启用的供应商地址和配置里的一样（直连），或者配置指向它开着的本机代理端口。
 * 返回 { tool, provider, proxy } 或 null。数据库在 ~/.<名字>-switch/cc-switch.db（CC Switch 和它的魔改版同一个形状）。
 */
export async function whoManages(source, { home = os.homedir(), sqlite } = {}) {
  if (!source) return null;
  let entries;
  try { entries = fs.readdirSync(home); } catch { return null; }
  const dbs = entries.filter((n) => /^\.[\w-]*switch$/i.test(n)).map((n) => ({ tool: switchToolName(n), file: path.join(home, n, 'cc-switch.db') }))
    .filter((d) => fs.existsSync(d.file));
  if (!dbs.length) return null;
  const mod = sqlite === undefined ? await loadSqlite() : sqlite;
  if (!mod || !mod.DatabaseSync) return null;
  for (const { tool, file } of dbs) {
    let db;
    try {
      db = new mod.DatabaseSync(file, { readOnly: true });
      const current = db.prepare('SELECT name, settings_config FROM providers WHERE app_type = ? AND is_current = 1').get(source.app);
      if (current && sameUrl(providerBase(source.app, current.settings_config), source.base)) {
        return { tool, provider: String(current.name || ''), proxy: false };
      }
      const proxy = db.prepare('SELECT * FROM proxy_config WHERE app_type = ?').get(source.app);
      if (proxy && (proxy.enabled === 1 || proxy.enabled === true) && pointsAt(source.base, proxy.listen_address, proxy.listen_port)) {
        return { tool, provider: '', proxy: true };
      }
    } catch { /* 表变了、锁着：这个不认，看下一个 */ } finally { try { if (db) db.close(); } catch { /* 关不上无所谓 */ } }
  }
  return null;
}

/** 谁在管、管的是哪个：「CC Switch：SSSAiCode」「AIS Switch 本机代理」；没认出来是空串 */
export function managerText(manager) {
  if (!manager) return '';
  if (manager.proxy) return `${manager.tool} 本机代理`;
  return `${manager.tool}${manager.provider && manager.provider !== 'default' ? `：${manager.provider}` : ''}`;
}

/** 「跟随 Claude Code · CC Switch：SSSAiCode」「跟随 Codex · AIS Switch 本机代理」「跟随 Claude Code」 */
export function sourceLabel(source) {
  const m = managerText(source.manager);
  return m ? `跟随 ${source.appName} · ${m}` : `跟随 ${source.appName}`;
}

// ── 模型清单 ────────────────────────────────────────────────────────────────

/**
 * 找到这台电脑上 Claude Code / Codex 正在用的供应商。ZHIQU_FOLLOW_AGENTS=off 关掉。
 * 跑测试（node --test）时默认不碰这台电脑真的配置：要测的测试自己传 home / env。
 */
export async function findSources({ home = os.homedir(), env = process.env, sqlite } = {}) {
  const flag = String(env.ZHIQU_FOLLOW_AGENTS ?? env.ZHIQU_LOCAL_GATEWAY ?? '').toLowerCase();
  if (flag === 'off') return [];
  if (env === process.env && env.NODE_TEST_CONTEXT && flag !== 'on') return [];
  const sources = [readClaudeCode({ home, env }), readCodex({ home, env })].filter(Boolean);
  for (const s of sources) s.manager = await whoManages(s, { home, sqlite });
  return sources;
}

function sourceHeaders(source) {
  const h = { 'User-Agent': USER_AGENT };
  if (!source.key) return h;
  if (source.authHeader === 'x-api-key') return { ...h, 'x-api-key': source.key, 'anthropic-version': '2023-06-01' };
  return { ...h, Authorization: `Bearer ${source.key}`, ...(source.protocol === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}) };
}

/** 一个来源的模型：Claude Code 用配置里写的那几个；Codex 用 /models 列出来的（拿不到就用配置里的 model）。 */
export async function listSourceModels(source, { timeoutMs = 3000, get = request } = {}) {
  let entries = source.models.slice();
  if (source.app === 'codex' || !entries.length) {
    try {
      const res = await get(source.modelsUrl, { method: 'GET', headers: sourceHeaders(source), timeoutMs });
      if (res.status === 200) {
        const data = JSON.parse(res.text);
        const ids = (Array.isArray(data && data.data) ? data.data : []).map((m) => m && m.id).filter((x) => typeof x === 'string' && x);
        if (ids.length) entries = ids.map((id) => ({ id, label: id, contextWindow: 0 }));
      }
    } catch { /* 列不出来就用配置里写的 */ }
  }
  return entries.map((e) => sourceModel(source, e));
}

export function sourceModel(source, entry) {
  const cat = source.catalog.find((m) => m && m.slug === entry.id) || null;
  const label = cat && cat.display_name ? String(cat.display_name) : entry.label || entry.id;
  const window = cat && Number(cat.context_window) > 0 ? Number(cat.context_window) : entry.contextWindow > 0 ? entry.contextWindow : 128_000;
  const via = sourceLabel(source);
  return {
    id: `${source.app}:${entry.id}`,
    label,
    modelName: entry.id,
    toolCalling: true,
    contextWindowTokens: window,
    effectiveContextWindow: window,
    local: {
      protocol: source.protocol, url: source.url, key: source.key, authHeader: source.authHeader, model: entry.id, via, app: source.app,
      appName: source.appName, manager: managerText(source.manager),
      efforts: cat && Array.isArray(cat.supported_reasoning_levels) ? cat.supported_reasoning_levels.map((l) => l && l.effort).filter(Boolean) : [],
    },
  };
}

/** 全部：Claude Code 的在前、Codex 的在后。 */
export async function followedModels(opts = {}) {
  const sources = await findSources(opts);
  const lists = await Promise.all(sources.map((s) => listSourceModels(s, opts)));
  return lists.flat();
}

/** 1.0.1 用的 id 是 local:<slug>（只认 Codex 那份）：照旧认 */
export const legacyModelId = (id) => (typeof id === 'string' && id.startsWith('local:') ? `codex:${id.slice(6)}` : id);

/**
 * 启动页那一句。同一个工具管着的合成一句：「跟随 AIS Switch 本机代理：Claude Code 4 个、Codex 27 个模型」；
 * 没认出是谁管的：「跟随 Claude Code 的配置：4 个模型」；各管各的就分开写。
 */
export function followedSummary(models) {
  const groups = [];
  for (const m of models || []) {
    if (!m.local || !m.local.appName) continue;
    const g = groups.find((x) => x.appName === m.local.appName);
    if (g) g.n += 1; else groups.push({ appName: m.local.appName, manager: m.local.manager || '', n: 1 });
  }
  if (!groups.length) return '';
  const tail = '，/model 里选（请求从这台电脑直接发）';
  const managers = [...new Set(groups.map((g) => g.manager))];
  const counts = (list) => list.map((g) => `${g.appName} ${g.n} 个`).join('、');
  if (managers.length === 1 && managers[0]) return `跟随 ${managers[0]}：${counts(groups)}模型${tail}`;
  if (managers.length === 1) return `跟随 ${groups.map((g) => g.appName).join(' / ')} 的配置：${counts(groups)}模型${tail}`;
  return `${groups.map((g) => `${g.appName}${g.manager ? `（${g.manager}）` : ''} ${g.n} 个`).join('、')}模型也能用${tail}`;
}
