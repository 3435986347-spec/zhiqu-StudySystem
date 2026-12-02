// 本机模型网关（2026-12-02，用户：「为什么不能像其他 agent 一样，自动选到里面带 llm gateway 字样的模型 ——
// AIS 就是 CC Switch 魔改的，当然只在本机生效」）。
//
// CC Switch 这一类工具不认识 zhiqu，它做的是把供应商地址写进各家 agent 自己的配置：Codex 的 ~/.codex/config.toml
// （model_provider → [model_providers.x] 的 base_url / wire_api，外加一份模型目录 model_catalog_json）。
// 这里照着读那一份：地址是本机回环（127.0.0.1 / localhost / ::1）才认 —— 只在这台电脑上生效，别的电脑没有这份配置、
// 也连不到这个地址；配置不经服务器，请求从这台电脑直接发（DirectModel 的 responses 协议），密钥不上传。
// 只读、不写别人的配置文件；读不到、不是本机地址、列模型超时，都当没有，不挡开工。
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

/** 只认本机回环地址：别的地址可能是公司内网 / 公网，那就不是「只在本机生效」了。 */
export function isLoopbackUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
  } catch { return false; }
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/**
 * 找本机网关。现在只认 Codex 那份配置里 wire_api = "responses" 的供应商（AIS 给 Codex 写的就是这样，
 * 它的 /models 里有全部模型，含 LLM Gateway 那 15 个）。返回 null = 没有。
 * home 可以换（测试用）；ZHIQU_LOCAL_GATEWAY=off 关掉。
 */
export function findLocalGateway({ home = os.homedir(), env = process.env } = {}) {
  const flag = String(env.ZHIQU_LOCAL_GATEWAY || '').toLowerCase();
  if (flag === 'off') return null;
  // 跑测试（node --test）时不碰这台电脑真的 ~/.codex 和 127.0.0.1：要测发现的测试自己传 home / env
  if (env === process.env && env.NODE_TEST_CONTEXT && flag !== 'on') return null;
  const codexHome = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(home, '.codex');
  const text = readText(path.join(codexHome, 'config.toml'));
  if (!text) return null;
  const cfg = parseSimpleToml(text);
  const id = typeof cfg.model_provider === 'string' ? cfg.model_provider : '';
  const provider = id && cfg.model_providers && cfg.model_providers[id];
  if (!provider || typeof provider.base_url !== 'string') return null;
  if (String(provider.wire_api || '').toLowerCase() !== 'responses') return null;
  const base = provider.base_url.replace(/\/+$/, '');
  if (!isLoopbackUrl(base)) return null;
  // 鉴权照 Codex 的做法：requires_openai_auth 时带 auth.json 里的 key；AIS 这类代理自己管鉴权，没有就给它认的占位
  let key = '';
  if (typeof provider.env_key === 'string' && env[provider.env_key]) key = env[provider.env_key];
  if (!key && provider.requires_openai_auth) {
    const auth = readJson(path.join(codexHome, 'auth.json'));
    if (auth && typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY) key = auth.OPENAI_API_KEY;
  }
  if (!key) key = 'PROXY_MANAGED';
  const catalogPath = typeof cfg.model_catalog_json === 'string' ? path.resolve(codexHome, cfg.model_catalog_json) : '';
  const catalog = catalogPath ? readJson(catalogPath) : null;
  return {
    name: typeof provider.name === 'string' && provider.name ? provider.name : id,
    protocol: 'responses',
    base,
    url: `${base}/responses`,
    modelsUrl: `${base}/models`,
    key,
    catalog: catalog && Array.isArray(catalog.models) ? catalog.models : [],
  };
}

/** 模型目录里的说明：显示名、窗口、思考档位、能不能看图。 */
function catalogEntry(gateway, slug) {
  return gateway.catalog.find((m) => m && m.slug === slug) || null;
}

/** 列出网关上的模型，变成和服务器 /api/harness/models 同一个形状（多了 local 这一段）。拿不到返回 []。 */
export async function listLocalModels(gateway, { timeoutMs = 3000, get = request } = {}) {
  if (!gateway) return [];
  let ids = [];
  try {
    // 不用全局 fetch（命令行的规矩：它会把 tls 拉进来，启动多等一两秒）
    const res = await get(gateway.modelsUrl, { method: 'GET', headers: { Authorization: `Bearer ${gateway.key}`, 'User-Agent': USER_AGENT }, timeoutMs });
    if (res.status !== 200) return [];
    const data = JSON.parse(res.text);
    ids = (Array.isArray(data && data.data) ? data.data : []).map((m) => m && m.id).filter((x) => typeof x === 'string' && x);
  } catch { return []; }
  return ids.map((slug) => localModel(gateway, slug));
}

export function localModel(gateway, slug) {
  const entry = catalogEntry(gateway, slug);
  const display = entry && entry.display_name ? String(entry.display_name) : slug;
  const window = entry && Number(entry.context_window) > 0 ? Number(entry.context_window) : 128_000;
  return {
    id: `local:${slug}`,
    label: `${display} · 本机`,
    modelName: slug,
    toolCalling: true,
    vision: Boolean(entry && Array.isArray(entry.input_modalities) && entry.input_modalities.includes('image')),
    contextWindowTokens: window,
    effectiveContextWindow: window,
    local: { protocol: gateway.protocol, url: gateway.url, key: gateway.key, model: slug, gateway: gateway.name,
      efforts: entry && Array.isArray(entry.supported_reasoning_levels) ? entry.supported_reasoning_levels.map((l) => l && l.effort).filter(Boolean) : [] },
  };
}
