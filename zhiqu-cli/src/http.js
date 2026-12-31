// 最小的 HTTP 客户端（node:http / node:https），替掉 fetch。
//
// 由来（2026-09-24 实测）：本机 Node 22 上，只要调用过一次全局 fetch —— 哪怕连的是一个会被拒绝的端口 ——
// 进程退出就要多等约 2.4 秒（exit 事件早就触发了，进程却还在）。换成 http 模块，同样一个请求整个进程 0.19 秒。
// zhiqu 的每一条命令都白白多等两秒多；这一层自己写，顺带把超时、重试分类、流式的空闲超时都攥在手里。
//
// 长连接：全局一个 keepAlive 的 Agent。闲着的连接 Agent 会 unref，不会拖住进程退出。
//
// TLS 用到才加载（同一天查出来的第二件事）：环境里设了 NODE_USE_SYSTEM_CA=1 时，加载 TLS 要把 macOS
// 钥匙串里的系统证书全读一遍 —— 1.1～1.5 秒，而且哪怕一个 https 请求都不发，只要加载了就付这笔钱。
// 连本机桌面应用（http://127.0.0.1）的时候根本用不着它。
//
// 连 node:http 也不能用 ESM 的 import：`import http from 'node:http'` 会把 tls 一起拉进来（ESM 包装内置模块时
// 读遍了所有导出，触发了某个懒加载的 getter），CommonJS 的 require 不会 —— 所以两个都走 createRequire。
// 判据 FastStartupTest 钉着「只加载 zhiqu 的模块不许加载 tls」。
import { monotonic } from './clock.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('node:http');
const agents = { 'http:': new http.Agent({ keepAlive: true, maxSockets: 8 }) };

function libFor(protocol) {
  if (protocol !== 'https:') return http;
  const https = require('node:https');
  if (!agents['https:']) agents['https:'] = new https.Agent({ keepAlive: true, maxSockets: 8 });
  return https;
}

export class HttpError extends Error {
  constructor(message, { code = null, status = 0, retryable = false } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

/** 网络层的错误里，哪些值得重试：连接被重置 / 被拒（服务在重启）/ 超时 / DNS 暂时失败。 */
const RETRYABLE_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED', 'IDLE_TIMEOUT', 'NO_RESPONSE']);
export const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504]);
/**
 * 模型流式请求多认 500 和 529（Anthropic 的 overloaded）（第一百九十九轮，H3）。只用在还没出字的模型调用上：
 * 普通的 GET / POST 照旧不重试 500（服务器自己的 bug 重来也一样）。
 */
export const MODEL_RETRYABLE_STATUS = new Set([...RETRYABLE_STATUS, 500, 529]);
/** 回包正文 / 流里的错误写着过载、限流：不管状态码是几，都是临时的（中转常把它包成 400 / 403 / 200） */
/**
 * 上下文超长（第二百零六轮，H4）：发的太多了，原样重试一定还是超长 —— 要先压缩。
 * OpenAI 的 context_length_exceeded / maximum context length、Anthropic 的 prompt is too long、
 * DeepSeek / vLLM / 中转常见的说法，网关转述的（「发给模型的内容太长了」，ProviderFailure 413）。每分钟 token 的限流（429）不算。
 */
const OVERFLOW_TEXT = /context_length_exceeded|maximum context length|context window|prompt is too long|input (?:is )?too long|input length exceeds|too many (?:input )?tokens(?! per)|reduce the length of the messages|发给模型的内容太长/i;
export function isContextOverflow(status, text) {
  if (status === 429) return false;
  if (status === 413) return true;
  return OVERFLOW_TEXT.test(String(text || ''));
}
export const TRANSIENT_ERROR = /overloaded|rate_limit|ratelimit|server_error|temporarily unavailable|try again later/i;

function open(urlString, { method = 'GET', headers = {}, body, signal }) {
  const url = new URL(urlString);
  const lib = libFor(url.protocol);
  const payload = body == null ? null : Buffer.from(body);
  const req = lib.request(url, {
    method, agent: agents[url.protocol],
    headers: { ...headers, ...(payload ? { 'Content-Length': payload.length } : {}) },
  });
  if (signal) {
    if (signal.aborted) req.destroy(abortError(signal));
    else {
      // 用完要摘（第一百三十七轮）：一句话从头到尾是同一个 signal，监听攥着 req，req 的回调又攥着整份请求体 ——
      // 不摘的话每发一次请求就留住一份（实测 4MB 的请求体留住 4.00MB）。去掉轮数上限以后一句话能跑几个小时，
      // 用户那段会话跑到 8.4 小时堆满 4GB 就是这么来的。
      const onAbort = () => req.destroy(abortError(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      req.once('close', () => signal.removeEventListener('abort', onAbort));
    }
  }
  if (payload) req.write(payload);
  req.end();
  return req;
}

function abortError(signal) {
  const e = new Error('已中断');
  e.name = 'AbortError';
  e.cause = signal && signal.reason;
  return e;
}

function wrap(e) {
  if (e && e.name === 'AbortError') return e;
  if (e instanceof HttpError) return e;
  const code = e && e.code;
  return new HttpError((e && e.message) || code || '网络错误', { code, retryable: RETRYABLE_CODES.has(code) || /socket hang up/i.test(e && e.message) });
}

/**
 * 上传余量（第三百零九轮）：请求体大的时候，慢链路上传本身就可能超过超时 —— 这段上传时间不该算进
 * 「等服务器回应」的时限里。用户 2026-12-26 的会话：上下文长到 ~16 万 token（一次模型请求 ~0.5MB），
 * 线路上传只有 20–45 KB/s，30 秒里传不完，每次都报「服务器 30 秒没有回应」；重试又从头传同一个包。
 * 前 16 KB 不算（小请求照旧），超出部分按最慢 8 KB/s 估，封顶 2 分钟。
 */
export const UPLOAD_ALLOWANCE = { freeBytes: 16 * 1024, bytesPerSec: 8 * 1024, maxMs: 120_000 };
export function uploadAllowanceMs(body) {
  if (body == null) return 0;
  const bytes = typeof body === 'string' ? Buffer.byteLength(body) : Buffer.isBuffer(body) ? body.length : 0;
  const extra = bytes - UPLOAD_ALLOWANCE.freeBytes;
  if (extra <= 0) return 0;
  return Math.min(UPLOAD_ALLOWANCE.maxMs, Math.ceil(extra / UPLOAD_ALLOWANCE.bytesPerSec) * 1000);
}

/** 普通请求：整个响应读完再返回 { status, headers, text }。timeoutMs 是从发出到读完的总时限（请求体大的另加「上传余量」，见 uploadAllowanceMs）。 */
export function request(url, { method, headers, body, signal, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = open(url, { method, headers, body, signal });
    // 连接接上了、服务器一个字节都不回（卡死、半开连接）：原来报「ETIMEDOUT」—— 和系统层的连不上混在一起，用户看不懂
    const budget = timeoutMs + uploadAllowanceMs(body);
    const timer = setTimeout(() => req.destroy(Object.assign(new Error(`服务器 ${Math.round(budget / 1000)} 秒没有回应`), { code: 'NO_RESPONSE' })), budget);
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }); });
      res.on('error', (e) => { clearTimeout(timer); reject(wrap(e)); });
    });
    req.on('error', (e) => { clearTimeout(timer); reject(wrap(e)); });
  });
}

/**
 * 流式请求：响应头一到就 resolve { status, headers, body }，body 是一个异步迭代器（一块块字符串）。
 * connectTimeoutMs：等响应头最多多久 —— 请求体大的另加「上传余量」（见 uploadAllowanceMs）。
 * idleTimeoutMs：两块数据之间最多等多久 —— 服务器的心跳（SSE 注释行）也算数据，所以慢模型不会被误杀，
 * 真正断掉的连接也不会让命令行永远挂着。
 */
export function openStream(url, { method = 'POST', headers, body, signal, idleTimeoutMs = 240_000, connectTimeoutMs = 30_000,
  timing, firstTimeoutMs = 90_000 } = {}) {
  return new Promise((resolve, reject) => {
    const start = monotonic();
    const req = open(url, { method, headers, body, signal });
    let timer, response;
    const budget = connectTimeoutMs + uploadAllowanceMs(body);
    const elapsed = () => Math.round(monotonic() - start);
    const arm = (phase, ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (timing) timing.timeoutPhase = phase;
        const label = { upload: '上传或连接', first: '等待首输出', stream: '流中停顿' }[phase];
        const code = phase === 'stream' ? 'IDLE_TIMEOUT' : 'NO_RESPONSE';
        const message = timing ? label + '超时（' + Math.round(ms / 1000) + ' 秒）' :
          phase === 'stream' ? Math.round(ms / 1000) + ' 秒没有收到任何数据' : '服务器 ' + Math.round(ms / 1000) + ' 秒没有回应';
        (response || req).destroy(Object.assign(new Error(message), { code }));
      }, ms);
    };
    arm('upload', budget);
    // finish 是本机写入套接字完成，不保证对端已收到。响应头与 SSE 心跳都不延长首输出期限。
    if (timing) {
      timing.uploadLimitMs = budget;
      timing.firstLimitMs = Math.min(420_000, Math.max(1, firstTimeoutMs));
      req.once('finish', () => {
        timing.uploadMs = elapsed();
        if (!response) arm('first', timing.firstLimitMs);
      });
    }
    req.on('error', (e) => { clearTimeout(timer); reject(wrap(e)); });
    req.on('response', (res) => {
      response = res;
      if (timing) {
        timing.headersMs = elapsed();
        if (timing.uploadMs == null) arm('first', timing.firstLimitMs);
      } else arm('stream', idleTimeoutMs);
      // 保留传输空闲保护，心跳只会刷新它，不会重置首个模型事件的硬期限。
      if (timing) res.setTimeout(idleTimeoutMs, () => {
        timing.timeoutPhase = timing.firstMs == null ? 'first' : 'stream';
        res.destroy(Object.assign(new Error(Math.round(idleTimeoutMs / 1000) + ' 秒没有收到任何数据'), { code: 'IDLE_TIMEOUT' }));
      });
      res.setEncoding('utf8');
      const progress = (name, data) => {
        if (res.readableEnded || res.destroyed || !timing || !(['delta', 'reasoning'].includes(name) && data?.text || name === 'tool_call' && data?.name ||
          name === 'tool_progress' && data?.chars > 0 || name === 'done')) return;
        timing.firstMs ??= elapsed() - (timing.uploadMs || 0);
        timing.lastMs = elapsed();
        arm('stream', idleTimeoutMs);
      };
      async function* chunks() {
        try {
          for await (const chunk of res) {
            if (!timing) arm('stream', idleTimeoutMs);
            yield chunk;
          }
        } catch (e) {
          throw wrap(e);
        } finally {
          clearTimeout(timer);
        }
      }
      resolve({ status: res.statusCode, headers: res.headers, body: chunks(), progress,
        readAll: async () => { let s = ''; for await (const c of chunks()) s += c; return s; } });
    });
  });
}

export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(abortError(signal)); return; }
  if (!signal) { setTimeout(resolve, ms); return; }
  const onAbort = () => { clearTimeout(t); reject(abortError(signal)); };
  const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});

/** Retry-After（秒）→ 毫秒；没给就用默认。 */
export function retryAfterMs(headers, fallback) {
  const v = headers && headers['retry-after'];
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(n * 1000, 30_000) : fallback;
}
