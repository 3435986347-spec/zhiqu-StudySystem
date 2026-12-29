// zhiqu exec（第一百一十三轮，Codex 同级第 6 步）：给脚本和 CI 用的非交互模式。
//   stdout 只有最终结论（--json 时是事件流），进度走 stderr。默认只读，--mode auto 才能写，没有人能回答确认。
//   退出码：0 成功，1 失败，2 用法不对，3 轮数用完，4 金额 / 超时上限，130 被中断。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { archiveTurn, runTurn } from './agent.js';
import { loadUserConfig, normalizeMode } from './config.js';
import { monotonic } from './clock.js';
import { extractJson, validate } from './tools/jsonschema.js';

export const SCHEMA_RETRIES = 2;
const STDIN_LIMIT = 16 * 1024 * 1024;

export class ExecLimitError extends Error {
  constructor(message, reason) {
    super(message);
    this.name = 'ExecLimitError';
    this.reason = reason;
  }
}

export function parseTimeout(value) {
  const m = /^\s*(\d+(?:\.\d*)?|\.\d+)\s*(ms|s|m|h)?\s*$/i.exec(String(value || ''));
  if (!m) return null;
  const scale = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[(m[2] || 's').toLowerCase()];
  const ms = Number(m[1]) * scale;
  return Number.isFinite(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : null;
}

export function execPrice(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const price = {};
  for (const key of ['hit', 'miss', 'output']) {
    const n = Number(value[key]);
    if (!Number.isFinite(n) || n < 0) return null;
    price[key] = n;
  }
  return price;
}

export function usageCost(usage, price) {
  const prompt = Math.max(0, Number(usage && usage.prompt) || 0);
  const completion = Math.max(0, Number(usage && usage.completion) || 0);
  const cached = Math.min(prompt, Math.max(0, Number(usage && usage.cached) || 0));
  return (cached * price.hit + (prompt - cached) * price.miss + completion * price.output) / 1e6;
}

/**
 * 读 stdin。没有提示时读到结束；有提示时 stdin 只是可能带的材料，firstByteMs 内没来东西就当没有
 * （CI 里 stdin 常常是一根开着没人写的管子，死等就卡住了）。
 */
export function readStdin(stdin, { firstByteMs = null } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let timer = null;
    const finish = (text) => {
      if (timer) clearTimeout(timer);
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('error', onError);
      stdin.pause();
      if (stdin.unref) stdin.unref();
      resolve(text);
    };
    const onData = (c) => {
      if (timer) { clearTimeout(timer); timer = null; }
      size += c.length;
      if (size > STDIN_LIMIT) { stdin.removeListener('data', onData); reject(new Error(`stdin 太大（超过 ${STDIN_LIMIT} 字节）`)); return; }
      chunks.push(c);
    };
    const onEnd = () => finish(Buffer.concat(chunks).toString('utf8'));
    const onError = () => finish(Buffer.concat(chunks).toString('utf8'));
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onError);
    if (firstByteMs != null) timer = setTimeout(() => finish(''), firstByteMs);
  });
}

/** 解析 exec 的参数和提示。返回 { flags } 或 { error }（退出码 2） */
export async function prepareExec(flags, { stdin = process.stdin } = {}) {
  const args = flags._.slice(1);
  const out = { ...flags, exec: true };
  if (flags.timeout != null) {
    const ms = parseTimeout(flags.timeout);
    if (!ms) return { error: `--timeout 要是正的时长（如 200ms、30s、10m、1h；裸数字按秒），收到 ${flags.timeout}` };
    out.timeoutMs = ms;
    out.deadline = monotonic() + ms;
  }
  if (flags.maxCost != null) {
    const maxCost = Number(flags.maxCost);
    if (!String(flags.maxCost).trim() || !Number.isFinite(maxCost) || maxCost < 0) return { error: `--max-cost 要是非负的人民币金额，收到 ${flags.maxCost}` };
    const user = loadUserConfig();
    const price = execPrice(user && user.price);
    if (!price) return { error: '--max-cost 需要用户级 ~/.zhiqu/config.json 里的 price: {hit, miss, output}（每百万 token 的人民币价格）；项目配置不能替用户定价，网关也没有统一单价' };
    out.maxCost = maxCost;
    out.price = price;
  }
  if (args[0] === 'resume') {
    args.shift();
    if (flags.last) out.continue = true;
    else if (args.length) out.resume = args.shift();
    else return { error: 'resume 要说接哪一段：zhiqu exec resume --last "接着做"，或者 zhiqu exec resume <id> "接着做"' };
  } else if (flags.last) {
    return { error: '--last 要和 resume 一起用：zhiqu exec resume --last "接着做"' };
  }
  if (flags.ephemeral && (out.continue || out.resume)) return { error: '--ephemeral 不留会话，不能和 resume 一起用' };
  // 不看配置文件里的 mode：默认只读，要写得在这条命令上明说。项目里的 settings.json 不能替用户开写权限
  const mode = flags.mode ? normalizeMode(flags.mode) : 'plan';
  if (!mode) return { error: `--mode 只接受 plan / auto，收到 ${flags.mode}` };
  if (mode === 'ask') return { error: 'exec 没有人能回答确认，不能用 ask：只读就不用给 --mode，要写给 --mode auto' };
  out.mode = mode;
  out.execReadOnly = mode === 'plan';
  if (flags.unsafeFullAccess) {
    if (mode !== 'auto') return { error: '--unsafe-full-access 会开放完整 shell，必须同时给 --mode auto' };
    out.unsafeFullAccess = true;
  }
  if (flags.outputSchema) {
    let schema;
    try {
      schema = JSON.parse(fs.readFileSync(flags.outputSchema, 'utf8'));
    } catch (e) {
      return { error: `--output-schema 读不了：${e.message}` };
    }
    if (schema === null || (typeof schema !== 'object' && typeof schema !== 'boolean') || Array.isArray(schema)) return { error: '--output-schema 的内容要是一个 JSON Schema（对象）' };
    out.schema = schema;
  }
  let text = args.join(' ').trim();
  const dash = text === '-';
  if (dash) text = '';
  let piped = '';
  if (!stdin.isTTY) {
    try {
      piped = (await readStdin(stdin, { firstByteMs: text ? 300 : null })).trim();
    } catch (e) {
      return { error: e.message };
    }
  } else if (dash) {
    return { error: '说了从 stdin 读（-），可是 stdin 是终端：用管道把内容传进来' };
  }
  if (!text && !piped) return { error: '没有提示：zhiqu exec "要做的事"，或者用管道传进来' };
  out.print = text && piped ? `${text}\n\n<stdin>\n${piped}\n</stdin>` : text || piped;
  return { flags: out };
}

export const schemaInstruction = (schema) => `\n\n【输出格式】最终回答必须是一个 JSON，符合下面的 JSON Schema。只输出这个 JSON，不要代码块，不要别的文字：\n${JSON.stringify(schema)}`;
// 把 schema 再说一遍：重写时对话可能已经压缩过，压缩留的原话只有开头和结尾，第一次说的 schema 不一定还在
const schemaNudge = (errors, schema) => `你的回答不符合要求的格式：\n${errors.slice(0, 10).map((e) => `- ${e}`).join('\n')}\n重新输出：只输出符合下面这个 JSON Schema 的 JSON，不要代码块，不要别的文字：\n${JSON.stringify(schema)}`;

export function writeAtomic(file, text) {
  const abs = path.resolve(file);
  // 随机名 + wx（O_EXCL）：不可预测，且见到已存在（包括软链）直接失败（第三百零一轮 F22）。
  const tmp = `${abs}.zhiqu-tmp-${crypto.randomBytes(8).toString('hex')}`;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    try { fs.chmodSync(tmp, fs.statSync(abs).mode); } catch { /* 新文件没有旧权限可保 */ }
    fs.renameSync(tmp, abs);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 已经改名走了 */ }
  }
}

export const usageOf = (ctx, before) => ({ input_tokens: ctx.usage.prompt - before.prompt, cached_input_tokens: (ctx.usage.cached || 0) - (before.cached || 0), output_tokens: ctx.usage.completion - before.completion });

/**
 * 结论要符合 schema：不符合就推回去重写（exec 的 --output-schema 和 review 共用）。
 * 返回 { value, result }，或 { aborted } / { stalled: 为什么 } / { problems, attempts }。
 */
export async function rewriteUntilValid(ctx, schema, first, { signal }) {
  let result = first;
  for (let attempt = 0; ; attempt++) {
    if (signal && signal.aborted) return { aborted: true };
    if (result.stalled) return { stalled: result.finalText };
    const parsed = extractJson(result.finalText);
    const problems = parsed.error ? [parsed.error] : validate(schema, parsed.value);
    if (!problems.length) return { value: parsed.value, result };
    if (attempt >= SCHEMA_RETRIES) return { problems, attempts: attempt + 1 };
    result = await runTurn(ctx, schemaNudge(problems, schema), { signal, origin: 'system' });
  }
}

/** 一次没人看着的运行（exec、review）：事件流、中断、失败的说法、退出码。body 返回退出码 */
export async function shot(ctx, flags, out, name, body) {
  const emit = flags.json ? (type, data = {}) => out.write(`${JSON.stringify({ type, ...data })}\n`) : null;
  let item = 0;
  ctx.emit = emit ? (kind, it) => emit(`item.${kind}`, { item: it }) : null;
  ctx.nextItemId = () => `item_${++item}`;
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  ctx.ui.onInterrupt = abort;
  const fail = (message, code = 1, extra = {}) => {
    if (emit) emit('turn.failed', { ...extra, error: { message } });
    process.stderr.write(`zhiqu ${name}：${message}\n`);
    return code;
  };
  const aborted = () => {
    const reason = controller.signal.reason;
    if (reason instanceof ExecLimitError && reason.reason === 'timeout') return fail(reason.message, 4, { reason: 'timeout' });
    return fail('被中断了', 130);
  };
  let timer = null;
  if (flags.deadline != null) {
    const expire = () => controller.abort(new ExecLimitError(`超过 --timeout ${flags.timeout}，已停止`, 'timeout'));
    const left = flags.deadline - monotonic();
    if (left <= 0) expire();
    else timer = setTimeout(expire, left);
  }
  if (emit) emit('thread.started', { thread_id: ctx.session.id });
  else process.stderr.write(`会话 ${ctx.session.id}（接着做：zhiqu exec resume ${ctx.session.id} "…"）\n`);
  try {
    if (emit) emit('turn.started');
    return await body({ signal: controller.signal, emit, fail, aborted, before: { ...ctx.usage } });
  } catch (e) {
    if (controller.signal.aborted || (e && e.name === 'AbortError')) return aborted();
    if (e instanceof ExecLimitError) return fail(e.message, 4, { reason: e.reason });
    return fail(e && e.message ? e.message : String(e));
  } finally {
    if (timer) clearTimeout(timer);
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}

/** 跑一次。返回退出码 */
export function execShot(ctx, flags, { out = process.stdout } = {}) {
  return shot(ctx, flags, out, 'exec', async ({ signal, emit, fail, aborted, before }) => {
    const prompt = flags.print + (flags.schema !== undefined ? schemaInstruction(flags.schema) : '');
    let result = await runTurn(ctx, prompt, { signal });
    let final = result.finalText;
    if (signal.aborted) return aborted();
    if (result.stalled) return fail(result.finalText);
    // 轮数用完不是成功（第一百九十七轮，H6）：用完之前那句可能是被推回去的（清单没做完说「做完了」），不能当结论。
    // 退出码 3 和 --goal 的 exhausted 一样；会话照样存档，resume 接得上
    if (result.exhausted) {
      archiveTurn(ctx, flags.print, { ...result, finalText: '' });
      return fail(`轮数用完了（${ctx.maxRounds} 轮），活还没做完。接着做：zhiqu exec resume ${ctx.session.id} "继续"`, 3, { reason: 'exhausted' });
    }
    if (flags.schema !== undefined) {
      const checked = await rewriteUntilValid(ctx, flags.schema, result, { signal });
      if (checked.aborted) return aborted();
      if (checked.stalled) return fail(checked.stalled);
      if (checked.problems) return fail(`回答不符合 --output-schema（试了 ${checked.attempts} 次）：${checked.problems.slice(0, 3).join('；')}`);
      ({ result } = checked);
      final = JSON.stringify(checked.value);
    }
    if (!String(final || '').trim()) return fail('模型没有给出结论（可能是工具轮数用完了）');
    if (flags.output) writeAtomic(flags.output, `${final}\n`);
    if (emit) emit('turn.completed', { usage: usageOf(ctx, before), final_message: final });
    else out.write(`${final}\n`);
    archiveTurn(ctx, flags.print, result);
    return 0;
  });
}
