#!/usr/bin/env node
// 网页 / 桌面应用的代码模式跑的就是命令行这一份循环（第九十四轮，用户 2026-11-02 定的「一份 JS，后端用子进程跑」）。
// 后端（Java 的 JsCodeAgent）起这个进程，stdin / stdout 一行一个 JSON：
//   后端 → 这里：run（开始）、event / error（模型调用的回音）、exec_result（命令跑完了）、tool_result（远程工具的结果）、
//                question_result（用户提交 / 取消一批决策，第一百六十一轮）、say（用户干活中途补的一句，回 say_ack { id, accepted }）
//   这里 → 后端：model（请后端调一次模型）、exec（请后端跑一条命令）、tool（请后端执行一个 Wiki / 里程碑工具，第九十五轮）、
//                question（请用户决定一批问题）、step（轨迹里的一句）、trace（回答里按顺序列出的一步，形状见 steps.js）、result（收尾）、fatal（出错了）、
//                say_ack（收没收下那句补充）、steered（模型读到了哪几句补充，原话）
// 门（是不是管理员、工作区档位、写意图、能不能执行）后端判好了才起这个进程；模型和命令都回到后端去做 —— 这里只有循环和工作区的读、草稿。
// 认不出的消息就停，不猜。
//
// 桌面版本机代码助手（第一百二十九轮，docs/desktop-remote-plan.md 第 2 步）：Mac 桌面外壳也起这个进程，协议同一个（run → step / trace → result），
// 只是旁边没有后端 —— run 里带 local: { server, token }，模型和远程工具直接走服务器网关（和命令行同一份 Api），命令在本机的系统沙箱里跑（DesktopTools），
// Windows auto 档按用户要求也可走明确标注的 cmd.exe 本机直接命令，不把直接执行称为沙箱。
// 不往外壳要 model / exec / tool。外壳可以叫停：一行 { type: 'stop' }、关掉 stdin、或者 SIGTERM。
import { normalizeEffort, loadUserConfig, userDir } from '../config.js';
import { discoverSkills, skillsBlock } from '../skills.js';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PassThrough, Writable } from 'node:stream';
import { Api, ApiError } from '../api.js';
import { contextUsageOf, recordExchange, REMOTE_READ_TOOLS, runTurn } from '../agent.js';
import { initPrompt } from '../instructions.js';
import { StepLog } from '../steps.js';
import { SessionStore } from '../session.js';
import { historyBlock, openAppSession, recordAppFolder } from '../handoff.js';
import { BUILTIN_SYSTEM_PROMPT } from '../prompt.js';
import { collectChanges, nothingReport, parseReviewWords, renderReport, reviewSpec, runReview } from '../review.js';
import { detectSandbox } from '../tools/sandbox.js';
import { ArtifactTools, DesktopTools, DraftTools } from '../tools/drafts.js';
import { NETWORK_MODES } from '../tools/sandbox.js';
import { Ui } from '../ui.js';
import { Inbox } from '../steer.js';
import { SubAgents, agentLimits } from '../subagents.js';
import { McpManager } from '../mcp.js';

export const PROTOCOL_VERSION = '1.0';

/** 一行一个 JSON 的两头。send 写给后端；pending 等后端回音 */
export function createBridge({ input, output }) {
  let seq = 0;
  const pending = new Map();
  // 已经收尾的请求（中断了、出错了、done 了）：后端在半路的回音还可能到 —— 认得、丢掉，不当成「认不出的消息」停下（第九十九轮 review）
  const retired = new Set();
  let onRun = null;
  let onStop = null;
  let onSay = null;
  // run 已经到了、runHosted 还没挂上收件箱时到的 say（和 run 落在同一块数据里时，readline 会在 run 的回调跑之前把下一行也交出来）
  let early = null;
  let closed = false;
  // 不能出现在任何一行里的字（桌面版的令牌）：多一道，万一哪条报错把它带出来，换成 zqp_…
  const secrets = [];
  const line = (msg) => {
    let text = JSON.stringify(msg);
    for (const s of secrets) text = text.split(s).join('zqp_…');
    return text;
  };
  const send = (msg) => { if (!closed) output.write(`${line(msg)}\n`); };
  const stop = () => { if (onStop) { const f = onStop; onStop = null; f(); } };
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const fail = (message) => { send({ type: 'fatal', message }); closed = true; lines.close(); };
  lines.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { fail('收到的不是 JSON'); return; }
    if (msg.type === 'run' && onRun) { const f = onRun; onRun = null; early = []; f(msg); return; }
    // 叫停（第一百二十九轮，桌面外壳）：后端从来不发，发了也只是中断这一轮
    if (msg.type === 'stop') { stop(); return; }
    // 干活中途补的一句（第一百五十二轮）：交给这一轮的收件箱。这一轮还没开始 / 已经在收尾时不收（accepted: false），
    // 对面把它留到下一轮。后端和外壳发 say 之前都等着这个回音，所以一定回一句
    if (msg.type === 'say') {
      const text = String(msg.text ?? '');
      const accepted = onSay ? onSay(text) === true : early ? (early.push(text), true) : false;
      send({ type: 'say_ack', id: msg.id, accepted });
      return;
    }
    if (retired.has(msg.id) && ['event', 'error', 'exec_result', 'tool_result', 'question_result'].includes(msg.type)) return;
    const waiter = pending.get(msg.id);
    if (!waiter || !['event', 'error', 'exec_result', 'tool_result', 'question_result'].includes(msg.type)) { fail(`认不出的消息：${String(msg.type).slice(0, 40)}`); return; }
    waiter(msg);
  });
  lines.on('close', () => { for (const w of pending.values()) w({ type: 'error', message: '后端关掉了连接', retryable: false }); pending.clear(); stop(); });
  const retire = (id) => { pending.delete(id); retired.add(id); };
  return {
    send,
    fail,
    line,
    /** 这些字不许出现在发出去的任何一行里 */
    redact: (s) => { if (typeof s === 'string' && s.length >= 8) secrets.push(s); },
    /** 外壳叫停时做什么（只有桌面版设）；SIGTERM 也走这里 */
    onStop: (f) => { onStop = f; },
    /** 用户中途补的话交给谁（runHosted 在一轮里挂上收件箱，收尾摘掉）；返回 true = 收下了 */
    onSay: (f) => {
      onSay = f;
      // 挂上时把先到的交进去；摘掉（这一轮收尾）之后再来的一律不收
      const pending = early || [];
      early = null;
      if (f) for (const t of pending) f(t);
    },
    requestStop: stop,
    nextRun: () => new Promise((resolve) => { onRun = resolve; }),
    /** 和 Api.stream 一样的样子：事件一个个交给 onEvent，done 之后返回；出错抛 ApiError（循环据此决定重不重试） */
    stream(pathname, body, onEvent, { signal } = {}) {
      const id = `m${++seq}`;
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
        const abort = () => { retire(id); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
        if (signal) signal.addEventListener('abort', abort, { once: true });
        let output = false;
        pending.set(id, (msg) => {
          if (msg.type === 'error') {
            retire(id); if (signal) signal.removeEventListener('abort', abort);
            reject(new ApiError(msg.message || '模型调用失败', { retryable: Boolean(msg.retryable), beforeOutput: !output, status: msg.status || 0 }));
            return;
          }
          if (msg.name === 'delta' || msg.name === 'tool_call') output = true;
          onEvent(msg.name, msg.data || {});
          if (msg.name === 'done') { retire(id); if (signal) signal.removeEventListener('abort', abort); resolve(); }
        });
        send({ type: 'model', id, body });
      });
    },
    /** 远程工具（Wiki、里程碑计划）：后端照它自己那一套执行，回 { content } */
    tool(name, args, { signal } = {}) {
      const id = `t${++seq}`;
      return new Promise((resolve, reject) => {
        const abort = () => { retire(id); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
        if (signal) signal.addEventListener('abort', abort, { once: true });
        pending.set(id, (msg) => {
          retire(id); if (signal) signal.removeEventListener('abort', abort);
          if (msg.type === 'error') reject(new ApiError(msg.message || '远程工具调用失败', { retryable: false }));
          else resolve({ content: String(msg.content ?? '') });
        });
        send({ type: 'tool', id, name, arguments: args });
      });
    },
    decide(questions, { signal } = {}) {
      const id = `d${++seq}`;
      return new Promise((resolve, reject) => {
        const abort = () => { retire(id); resolve({ cancelled: true, answers: [] }); };
        if (signal) signal.addEventListener('abort', abort, { once: true });
        pending.set(id, (msg) => {
          retire(id); if (signal) signal.removeEventListener('abort', abort);
          if (msg.type === 'error') reject(new ApiError(msg.message || '收集用户答案失败', { retryable: false }));
          else resolve({ cancelled: Boolean(msg.cancelled), answers: Array.isArray(msg.answers) ? msg.answers : [] });
        });
        send({ type: 'question', id, questions });
      });
    },
    exec(request, { signal } = {}) {
      const id = `x${++seq}`;
      return new Promise((resolve) => {
        const abort = () => { retire(id); resolve({ error: '已中断，没有运行完' }); };
        if (signal) signal.addEventListener('abort', abort, { once: true });
        pending.set(id, (msg) => {
          retire(id); if (signal) signal.removeEventListener('abort', abort);
          resolve(msg.type === 'error' ? { error: msg.message || '没有运行' } : msg);
        });
        send({ type: 'exec', id, ...request });
      });
    },
  };
}

/** 「生成了 / 写好了……草稿」「草稿已经生成」这类说法 */
export const CLAIMS_DRAFT = /(生成|写好|写成|写进|创建|建好|准备好|改好)[^。\n]{0,16}草稿|草稿[^。\n]{0,8}已经?(生成|写好|准备好|建好)/;

/**
 * 「已写入文件」「新建了 `./计划.md`」这类说写了文件的说法（第一百二十一轮）。生成到产物时没有草稿，模型说的是这个，
 * 「……草稿」那条对不上：线上一次 0 个文件、回答却是「## 已写入文件」，连内容都编了。
 */
export const CLAIMS_FILE = /(已经?|成功)(写入|写好|写进|新建|创建|生成|保存)了?[^。\n]{0,20}(文件|\.[A-Za-z][A-Za-z0-9]{0,5}\b)|(写入|新建|创建|生成|保存)了\s*[`'"「]?[^\s。\n`'"」]{0,60}\.[A-Za-z][A-Za-z0-9]{0,5}\b|文件[^。\n]{0,8}已经?(写入|写好|写进|保存|生成|创建|建好)/;

/** 「退出码 0」「跑了 test.py」「输出：」这类说跑过命令的说法 */
// 「预期输出：」「应该输出：」是教用户怎么验，不是说跑过了（第九十九轮 review）
export const CLAIMS_RUN = /退出码\s*-?\d|(跑|运行)(了|过了|的是)[^。\n]{0,24}(test|测试|\.py|\.js|\.java)|(?<!预期|应该|应当|会)输出(是|为)?[:：]/;

export { appGap, historyBlock, maxMessageId, openAppSession } from '../handoff.js';

/**
 * 桌面应用的本机代码助手写会话记录（第一百四十五轮，docs/app-resume-plan.md 第 1 步）：页面给这段对话的 id（app-<notebookId>），
 * 宿主在项目的 .zhiqu/sessions/ 里开一份和命令行一模一样的记录。原来 store 是 null —— 每一轮只拿到拍扁的问答，
 * 命令行的 /resume 看不见应用里的会话，跨会话、项目笔记这些要会话记录的记忆一样都没有。
 * 不是桌面版、id 不合规、是临时的（ephemeral-）：返回 null，照旧没有记录。
 */
export function appSessionId(run, desktop) {
  const id = run && run.sessionId;
  if (!desktop || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || id.startsWith('ephemeral-')) return null;
  return id;
}

/**
 * 网页输入框里的 /review（第一百一十八轮）：和命令行同一份 —— 有系统沙箱时用只读沙箱取 diff，否则沿用命令行的 Git 配置隔离，
 * 模型在单独的上下文里看，结论按格式核过。这里的 ctx.local.sandbox 只是命令工具的记号，git 是这个进程自己跑的，要真的那一份。
 * 返回给用户看的结论。
 */
const STOPPED = '审查没做完（到时间了或者被中断了），没有结论。';
async function reviewHosted(ctx, message, signal, home) {
  const words = parseReviewWords(message.trim().split(/\s+/).filter(Boolean).slice(1));
  const spec = words.error ? words : reviewSpec(words);
  if (spec.error) return spec.error;
  const guard = ctx.local.guard;
  const changes = await collectChanges({ root: ctx.local.root, sandbox: detectSandbox(), readable: (f) => guard.extensionAllowed(f), target: spec.target, signal, home });
  if (changes.aborted) return STOPPED;
  if (changes.error) return changes.error;
  if (changes.nothing) return renderReport(nothingReport(changes));
  ctx.ui.step(`在看${changes.label}（${changes.files.length + changes.untracked.length} 个文件，只读）`);
  const r = await runReview(ctx, changes, { signal, instructions: spec.instructions });
  if (r.aborted) return STOPPED;
  return r.error || r.text;
}

/**
 * 桌面版（第一百二十九轮）：run.local 给的服务器和令牌。服务器只认 http(s) 的地址，令牌只认 zqp_ 开头的 ——
 * 外壳自己定服务器（不听页面的），这里再挡一次形状。不是桌面版返回 null；给了却不对抛错。
 */
export function desktopTarget(run) {
  if (!run || run.local == null) return null;
  const { server, token } = run.local || {};
  let url = null;
  try { url = new URL(String(server)); } catch { /* 下面说 */ }
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('本机代码助手没拿到服务器地址');
  if (typeof token !== 'string' || !/^zqp_[A-Za-z0-9_-]{16,}$/.test(token)) throw new Error('本机代码助手没拿到登录令牌（页面要先签一张）');
  if (typeof run.home !== 'string' || !path.isAbsolute(run.home)) throw new Error('本机代码助手没拿到家目录（沙箱要挡它）');
  return { server: url.origin, token };
}

/**
 * 网页 / 桌面宿主的思考档位。页面或后端传了就用那个。
 * 没传：桌面本机读用户配置里的档位；服务器上的宿主不读这台机器的配置，也不改写成 instant。
 * 传了认不出的值：不当成 instant。
 */
/** 应用的档位和命令行同一个词：READ/plan 只读交计划，WRITE/ask 逐个确认，EXEC/auto 直接写。没写 level 的旧宿主仍是 auto。 */
export function hostMode(run) {
  const level = String(run && run.level || '').trim().toUpperCase();
  if (level === 'READ' || level === 'PLAN') return 'plan';
  if (level === 'WRITE' || level === 'ASK') return 'ask';
  if (level === 'EXEC' || level === 'AUTO') return 'auto';
  return 'auto';
}

export function hostEffort(run, { desktop = false, userEffort = null } = {}) {
  const given = normalizeEffort(run && run.effort);
  if (given) return given;
  if (run && run.effort != null && String(run.effort).trim() !== '') return undefined;
  if (!desktop) return undefined;
  return normalizeEffort(userEffort != null ? userEffort : loadUserConfig().effort) || undefined;
}

/**
 * 只有桌面本机、而且选了项目目录，才加载这个目录和用户自己的 skills。产物空间、服务器宿主不从别的目录找。
 * 桌面的根目录只认用户在系统文件框里亲手选的（LocalAgent.swift）：选它就是信任它，不再查 ~/.zhiqu/trusted.json（第二百零八轮）
 */
export function hostSkills(run, { desktop = false, userHome = null } = {}) {
  if (!desktop || !run || run.artifact || typeof run.root !== 'string' || !run.root) return [];
  return discoverSkills(run.root, userHome || run.root, { trusted: true });
}

/** 桌面版：用哪个模型 —— 页面选的那个（没有就用账号的默认），和命令行的 pickModel 同一个口径 */
async function desktopModel(api, wanted, signal) {
  const { models, defaultModelId } = await api.get('/api/harness/models', { signal, timeoutMs: 15_000 });
  if (!Array.isArray(models) || !models.length) throw new Error('这个账号还没有可用的模型：请先在「设置 → AI 模型」里配一个');
  const id = wanted && typeof wanted === 'object' ? wanted.id : wanted;
  return (id != null && models.find((m) => String(m.id) === String(id))) || models.find((m) => m.id === defaultModelId) || models[0];
}

/** 跑一轮：run 消息 → 循环 → result。返回 result（测试直接调） */
export async function runHosted(bridge, run, { detectBox = detectSandbox } = {}) {
  // 干活中途补充（第一百五十二轮，docs/steer-plan.md 第 3 步）：这一轮的收件箱，最先挂上。run 里带来的是循环起来之前用户就补了的（后端收着、交过来）；
  // 之后的经 say 来。模型读到时记一步（回答里按顺序看得见）并告诉后端读到了哪几句原话；收尾没读到的放进 result.leftover 交回
  const inbox = new Inbox();
  for (const t of Array.isArray(run.steer) ? run.steer : []) inbox.push(String(t ?? ''));
  if (typeof bridge.onSay === 'function') bridge.onSay((t) => inbox.push(t));
  let desktop = null;
  try {
    desktop = desktopTarget(run);
  } catch (e) {
    if (typeof bridge.onSay === 'function') bridge.onSay(null);
    return { type: 'result', text: '', conclusion: String(e.message || e), context: '', drafts: [], writeCalls: 0, usage: { prompt: 0, completion: 0, cached: 0 }, rounds: 0, aborted: false, error: String(e.message || e),
      leftover: inbox.close() };
  }
  if (desktop) bridge.redact(desktop.token);
  // 没写这一项时和命令行一样默认能联网。认不出的值按断网，不能因为写错一个字把网打开。
  const givenNetwork = typeof run.sandboxNetwork === 'string' ? run.sandboxNetwork : 'on';
  const network = NETWORK_MODES.includes(givenNetwork) ? givenNetwork : 'off';
  let local;
  if (desktop) {
    // 系统沙箱优先。没有沙箱（Windows，或这台机器的沙箱起不来）且联网开着：本机直接命令，能出外网。网页自己开不了这条，外壳不给 canShell 就没有。
    const box = run.canShell ? detectBox({ network }) : null;
    // auto 档（EXEC）直接写盘、不用确认（第二百五十八轮）：命令行 auto 一直是这样，桌面应用跟上。
    // plan / manual 档照旧只成草稿，交给页面确认。
    local = new DesktopTools({ root: run.root, canWrite: Boolean(run.canWrite), sandbox: box, shellWrite: Boolean(run.shellWrite),
      sandboxNetwork: network, home: run.home, directWrite: run.level === 'EXEC',
      allowDirectShell: !box && network === 'on' && Boolean(run.canShell) });
  } else {
    const Tools = run.artifact ? ArtifactTools : DraftTools;   // 生成到产物：写进临时空间，不走草稿
    local = new Tools({ root: run.root, exec: (req, opts) => bridge.exec(req, opts),
      canWrite: Boolean(run.canWrite), canExec: Boolean(run.canExec), canShell: Boolean(run.canShell), shellWrite: Boolean(run.shellWrite), hosted: Boolean(run.hosted),
      sandboxNetwork: network, commands: Array.isArray(run.commands) ? run.commands.map(String) : [] });
  }
  let transcript = '';
  const ui = new Ui({ input: new PassThrough(), output: new Writable({ write(c, e, cb) { transcript += c; cb(); } }), interactive: false, color: false });
  // 轨迹：每一步（读了什么、改了什么、跑了什么）交给后端，网页的「执行轨迹」照命令行的说法显示
  const step = ui.step.bind(ui);
  ui.step = (text) => { bridge.send({ type: 'step', text: String(text) }); return step(text); };
  // 回答里按顺序列出的每一步（第一百二十七轮，像 Codex）：开始一条、结束一条，形状见 steps.js
  const stepLog = new StepLog((s) => bridge.send({ type: 'trace', step: s }));
  // 桌面版直接连服务器网关（和命令行同一份 Api）；后端起的那一份经 stdout 回给后端
  const api = desktop ? new Api({ server: desktop.server, token: desktop.token }) : { stream: (p, body, onEvent, opts) => bridge.stream(p, body, onEvent, opts),
    post: async (p, body, opts) => {
      if (p !== '/api/harness/tools/call') throw new ApiError('这里没有这个远程接口', { retryable: false });
      return bridge.tool(body.name, body.arguments, opts);
    },
    get: async () => { throw new ApiError('这里没有远程接口', { retryable: false }); } };
  const mode = hostMode(run);
  const ctx = {
    // 轮数：0 / 没填 = 不限（用户 2026-11-12：做到一半停下、下一次又从零开始，比跑得久难受得多）。
    // 显式填了正数的（旧外壳、测试、后端起的那一份）照它算 —— 不悄悄改别人要的预算。
    // 档位跟页面上的 plan / manual / auto 走。原来写死 auto：plan 档没有 exit_plan_mode，模型只能乱试写文件。
    api, ui, root: local.root, mode, maxRounds: Math.max(0, Number(run.maxRounds) || 0), local,
    store: null, session: { id: 'web-code-agent' }, archiveDisabled: true,
    messages: [],
    allow: { write: false, run: false, delete: false, tasks: false, mcp: new Set() }, usage: { prompt: 0, completion: 0, cached: 0 },
    changedFiles: new Set(), todos: [], system: { text: BUILTIN_SYSTEM_PROMPT }, instructionsText: '', skillsText: '', skills: [],
    verbose: true, model: run.model, stepLog,
    // 页面传了档位就用那个。没传时桌面读用户配置；服务器上不落成 instant（第一百八十五轮）
    effort: hostEffort(run, { desktop: Boolean(desktop) }),
    decide: run.userDecision === true || mode === 'plan' ? (questions, opts) => bridge.decide(questions, opts) : null,
  };
  ctx.skills = hostSkills(run, { desktop: Boolean(desktop), userHome: userDir() });
  ctx.skillsText = skillsBlock(ctx.skills);
  // 桌面本机代码助手对齐 CLI 高阶能力：开放受控子 Agent（并行探索/干活）与可信项目的 MCP 客户端。
  // 服务器托管空间或纯算上下文占用模式不启动外部进程，保持最小攻击面。
  const enableDesktopExtras = Boolean(desktop && !run.artifact && run.command !== 'context');
  if (enableDesktopExtras && run.enableSubagents !== false) {
    const limits = agentLimits(loadUserConfig().agents);
    if (limits.enabled) {
      ctx.agents = new SubAgents({ runTurn, limits });
    }
  }
  const desktopMcpUserDir = typeof run.home === 'string' && run.home ? path.join(run.home, '.zhiqu') : userDir();
  const desktopMcp = enableDesktopExtras && run.enableMcp !== false
    ? new McpManager({ root: local.root, userDir: desktopMcpUserDir })
    : null;
  if (desktopMcp) {
    ctx.mcp = desktopMcp;
  }
  // 远程工具（第九十五轮）：一直给的那几个 + 真的跑过一次命令之后才给的（create_wiki_patch：判过题才许记薄弱点）。工具表每一轮重建，所以随时变
  // 桌面版（第一百二十九轮）没有后端替它挑：开工前问服务器要（和命令行同一份清单，执行的也是那一份），只读档只留读的
  if (!desktop) {
    const always = Array.isArray(run.remoteTools) ? run.remoteTools : [];
    const afterRun = Array.isArray(run.remoteToolsAfterRun) ? run.remoteToolsAfterRun : [];
    Object.defineProperty(ctx, 'remoteTools', { get: () => (local.ranCommand ? [...always, ...afterRun] : always), enumerable: true });
  } else {
    ctx.remoteTools = [];
  }
  // 说的和这一次做的对不上 —— 推一次让它照实做 / 照实说（第九十五轮，真浏览器里两回：0 轮就说「已生成三个文件的草稿」；
  // 0 轮就说「跑了 test_two_sum.py，输出 ok，三组断言全过」—— 解法还是 return []，根本没跑）
  // 审查的结论是 JSON，引用的代码里什么话都可能有：不拿它核对（命令行的 /review 也没有这一道）
  if (run.command !== 'review') ctx.claimCheck = (text) => {
    const s = String(text || '');
    const wroteAny = local.drafts.size || (local.wrote && local.wrote.size);   // 选了文件夹记在草稿里，auto 直接写 / 生成到产物记在 wrote 里
    if (CLAIMS_DRAFT.test(s) && !wroteAny) {
      return (local.directWrite
        ? '这一次你还没有成功调用 write_file / edit_file / apply_patch，并没有写任何文件 —— 不要说写入了、生成了。要改就现在调工具；不用改就照实说你做了什么。'
        : '这一次你还没有成功调用 write_file / edit_file / apply_patch，并没有生成任何草稿 —— 不要说生成了。要改文件就现在调工具；不用改就照实说你做了什么。');
    }
    // auto 直写：文件已经在磁盘上了，结论却还说「草稿 / 确认后生效」—— 用户以为还要去点确认（第二百六十四轮）
    if (CLAIMS_DRAFT.test(s) && wroteAny && local.directWrite) {
      return '这一轮是 auto 档：write_file / edit_file / apply_patch 已经把改动直接写进磁盘了，没有草稿、也不用用户确认。'
        + '把回答里的「草稿」「确认后生效」去掉，照实说改了哪些文件、怎么验证的。';
    }
    // 跑过命令的不判：auto 档的 shell 可能直接写了文件，这里看不出来 —— 宁可不推，不能错推
    if (CLAIMS_FILE.test(s) && !wroteAny && !local.ranCommand) {
      return '这一次你一个文件都没有写（没有调用 write_file / edit_file / apply_patch，也没跑命令）—— 不要说写入了、新建了、生成了文件，也不要把文件内容编出来。'
        + '要写就现在调工具写；缺信息（写什么、叫什么名字）就照实问用户。';
    }
    if (CLAIMS_RUN.test(s) && !local.ranCommand) {
      const runTool = local.sandbox ? 'shell' : 'run_command';
      return `这一次你没有调用 ${runTool}，什么命令都没跑过 —— 不要说跑了、结果是什么（前面对话里的结果是当时的，文件可能已经变了）。`
        + `要知道结果就现在调 ${runTool} 跑；不跑就照实说没跑。`;
    }
    return null;
  };
  // context（第二百六十九轮）：只算这段会话现在的上下文占用 —— 不调模型、不跑工具、不写任何东西
  const contextOnly = run.command === 'context';
  const controller = new AbortController();
  // 计划等待批准时，页面上的停止 / 外壳的 stop 走的是这个 signal：approvePlan 里要把答案等一起中断，
  // 不然 decide 永远不回来，宿主只能等外壳 5 秒后强杀（用户报「停止按钮失效」）。
  ctx.signal = controller.signal;
  // 时间预算：0 / 没填 = 不限（用户 2026-11-12）。真正兜住「卡死」的是单次模型调用的读超时和用户自己的停，
  // 不是这一轮的墙钟 —— 到点掐断只会留下半成品，下一次还得从头再来。
  const timer = Number(run.timeoutMs) > 0 ? setTimeout(() => controller.abort(), Number(run.timeoutMs))
    : contextOnly ? setTimeout(() => controller.abort(), 60_000) : null;   // 只算占用也要有上限：卡住会挡住后面的每一轮
  // 外壳叫停（桌面版）：和到点一样中断，照实交 result。后端起的那一份、测试里的假桥没有这个方法
  let stopped = false;
  if (typeof bridge.onStop === 'function') bridge.onStop(() => { stopped = true; controller.abort(); });
  ctx.onSteer = (items) => {
    for (const t of items) stepLog.steer(t);
    bridge.send({ type: 'steered', texts: items });
  };
  let error = null;
  let reviewed = null;
  let turn = null;
  // /init、/review 要项目文件夹：页面已经拦过，这里是最后一道（生成到产物时根目录是临时空间，没什么可看、写了也没人读）
  const command = run.command === 'init' || run.command === 'review' || run.command === 'context' ? run.command : null;
  const needsFolder = (command === 'init' || command === 'review') && run.artifact;
  // 有记录的（桌面应用给了这段对话的 id）：记录在 .zhiqu/sessions/，前面的对话从记录里来；没有的照旧拍扁问答。
  // 存档（archiveDisabled）照旧关着：这一轮的问答由页面存进那个对话，这里再存一份就重了
  const sessionId = appSessionId(run, desktop);
  let opened = null;
  let lock = null;
  if (contextOnly) {
    // 只读项目里那份会话记录（不拿锁、不建记录、不对账）：没有就说没有
    let loaded = null;
    if (sessionId) {
      try { loaded = new SessionStore(local.root).load(sessionId); } catch (e) { loaded = null; }
    }
    if (!loaded) {
      if (timer) clearTimeout(timer);
      if (typeof bridge.onSay === 'function') bridge.onSay(null);
      if (typeof bridge.onStop === 'function') bridge.onStop(null);
      return { type: 'result', text: '', conclusion: '', context: '', drafts: [], writeCalls: 0, usage: ctx.usage, contextUsage: null,
        rounds: 0, leftover: inbox.close(), aborted: false, error: '这个文件夹里没有这段会话的记录' };
    }
    Object.assign(ctx, { session: loaded.meta, messages: loaded.messages, todos: loaded.todos || [] });
  } else if (sessionId) {
    // 一轮的锁（第二步）：在动记录之前拿 —— 命令行正在这段会话里跑一轮时，连对账、补前情都不能往里写
    try { lock = new SessionStore(local.root).lockTurn(sessionId, 'app'); } catch (e) { ui.note(`（会话记录打不开，这一轮不记：${e.message}）`); }
    if (lock && lock.busy) {
      if (timer) clearTimeout(timer);
      if (typeof bridge.onStop === 'function') bridge.onStop(null);
      if (typeof bridge.onSay === 'function') bridge.onSay(null);
      const said = lock.busy.who === 'app' ? '这段会话在应用里正在跑一轮' : '这段会话在命令行里正在跑一轮';
      const busy = `${said}，等它说完再发（这一句没发出去，什么都没改）。`;
      return { type: 'result', text: '', conclusion: busy, context: '', drafts: [], writeCalls: 0, usage: { prompt: 0, completion: 0, cached: 0 },
        rounds: 0, aborted: false, error: busy, busy: true, leftover: inbox.close() };
    }
    if (lock) {
      try { opened = openAppSession(local.root, sessionId, run.history); } catch (e) { ui.note(`（会话记录打不开，这一轮不记：${e.message}）`); }
    }
  }
  // lockWho / heldLock：runTurn 不再自己拿锁（已经拿着了），记 said 时标「应用」
  if (opened) Object.assign(ctx, { store: opened.store, session: opened.session, messages: opened.messages, todos: opened.todos, lockWho: 'app', heldLock: lock });
  // 本机的小索引（第一百四十七轮）：这段对话的记录在这个文件夹里 —— 命令行在别的文件夹里 /resume 它时据此指路。
  // 用外壳给的家目录（宿主自己的 HOME 是这一轮的空目录）
  if (contextOnly) { /* 上面已经装好了 */ }
  else if (opened) recordAppFolder(path.join(run.home, '.zhiqu', 'app-sessions.json'), sessionId, local.root);
  else ctx.messages = historyBlock(run.history);
  const before = ctx.messages.length;
  try {
    if (desktop) {
      ctx.model = await desktopModel(api, run.model, controller.signal);
      const remote = await api.get('/api/harness/tools', { signal: controller.signal, timeoutMs: 15_000 }).catch((e) => { if (e && e.auth) throw e; return []; });
      ctx.remoteTools = (Array.isArray(remote) ? remote : []).filter((t) => run.canWrite || REMOTE_READ_TOOLS.has(t && t.function && t.function.name));
      // 开工时带上用户的长期记忆（第一百四十八轮；记忆第 7 步命令行有、桌面宿主原来没有）：和命令行同一个接口、同一段写法（memory.js 的 userMemoryBlock）。
      // 拿不到就没有这一段，不挡开工 —— 包括 403：服务器还没部署新的桌面令牌白名单时就是 403，不能当成令牌失效把这一轮停掉
      ctx.userMemory = await api.get('/api/harness/memory/brief', { signal: controller.signal, timeoutMs: 15_000 }).catch(() => null);
      if (desktopMcp) {
        await desktopMcp.start().catch((e) => { ui.note(`（MCP 启动失败，本轮跳过：${e.message}）`); });
      }
    }
    if (needsFolder) reviewed = `/${command} 要先选一个项目文件夹，现在是生成到产物，没有项目可看。`;
    else if (command === 'review') {
      reviewed = await reviewHosted(ctx, String(run.message || ''), controller.signal, typeof run.home === 'string' ? run.home : undefined);
      // 审查的结论放回会话（和命令行的 /review 一样），之后接着说「修第 1 条」才接得上
      if (ctx.store) recordExchange(ctx, String(run.message || '/review'), reviewed);
    }
    else if (contextOnly) { /* 只算占用：不调模型、不跑工具 */ }
    else turn = await runTurn(ctx, command === 'init' ? initPrompt(fs.existsSync(path.join(local.root, 'ZHIQU.md'))) : String(run.message || ''), { signal: controller.signal, inbox });
  } catch (e) {
    // 桌面版的令牌失效（过期 / 撤销）：命令行那句「请运行 zhiqu login」在这里没用
    error = desktop && e && e.auth ? '本机代码助手的登录令牌失效了（过期或被撤销），重新发一次就会换一张新的。' : String((e && e.message) || e);
    // 审查的过程在单独的上下文里，这里没有别的字：不写一句，最终回答就只能照空的编
    if (command === 'review') reviewed = `审查没做完：${error}`;
  } finally {
    if (timer) clearTimeout(timer);
    if (typeof bridge.onStop === 'function') bridge.onStop(null);
    if (typeof bridge.onSay === 'function') bridge.onSay(null);
    if (lock && lock.release) lock.release();
    // 后台命令、子 Agent 与 MCP 子进程随这一轮一并收掉，绝不留孤儿进程
    if (ctx.agents) await ctx.agents.stopAll('host-end').catch(() => {});
    if (desktopMcp) desktopMcp.close();
    if (desktop && local.jobs) local.jobs.stopAll();
  }
  if (contextOnly) {
    // 交给页面的只有这一份占用：和命令行 /usage 同一个口径（系统提示、工具表、历史、工具调用与结果、图片）
    const aborted = controller.signal.aborted;
    return { type: 'result', text: '', conclusion: '', context: '', drafts: [], writeCalls: 0, usage: ctx.usage,
      contextUsage: aborted ? null : contextUsageOf(ctx), rounds: 0, leftover: inbox.close(), aborted: false,
      error: aborted ? '算不出来：本机代码助手超时了' : null };
  }
  const last = [...ctx.messages].reverse().find((m) => m.role === 'assistant' && !(m.tool_calls || []).length);
  const text = reviewed != null ? reviewed : last ? String(last.content || '') : '';
  // 给用户的回答（第一百二十一轮）：后端原样用它，不再另调一次模型重写 —— 重写的那一步照上一轮的选项编过「已写入文件」，其实一个都没写。
  // 只认这一次新说的、没出错没被打断的：历史那段后面跟着一句固定的「好的，前面的对话我当参考」，半路断了时 last 会是它（或者上一轮的旧回答）
  // 而且必须是这一次「最后」说的那句：说了一句被推回去（核对 / 清单），后面接着调工具直到用完轮数 / 连着重复被停下 ——
  // 那句被推回去的（往往正是「已写入文件」这种没做的说法）不是结论（第一百二十八轮 review）
  const lastSaid = [...ctx.messages.slice(before)].reverse().find((m) => m.role === 'assistant');
  const ownText = lastSaid && !(lastSaid.tool_calls || []).length ? String(lastSaid.content || '').trim() : '';
  const rounds = ctx.messages.filter((m) => m.role === 'assistant' && (m.tool_calls || []).length).length;
  // 到了时间预算（或出错）、模型没来得及写结论：照实说做到哪一步（第一百二十八轮）。原来交空的，后端就另调一次模型、照「这一轮没有改文件」编了一段 ——
  // 线上那一次新建了 core.js、跑过测试，回答却说一个文件都没写、扯到上一轮的项目上
  const stoppedEarly = !ownText || error || controller.signal.aborted;
  const conclusion = reviewed != null ? reviewed : !stoppedEarly ? ownText
    : unfinishedReport({ local, steps: ctx.steps || [], timedOut: controller.signal.aborted && !stopped, stopped, error, budgetMs: Number(run.timeoutMs) || 0,
        exhausted: Boolean(turn && turn.exhausted), stalled: Boolean(turn && turn.stalled), maxRounds: ctx.maxRounds });
  // 给后端写最终回答用的上下文：和 Java 循环同一个样子（每个工具的结果一段），最后是这份循环自己的结论
  const names = new Map();
  for (const m of ctx.messages) for (const c of m.role === 'assistant' ? m.tool_calls || [] : []) names.set(c.id, c.function.name);
  const context = [...ctx.messages.filter((m) => m.role === 'tool').map((m) => `【工作区 ${names.get(m.tool_call_id) || '工具'}】\n${m.content}`),
    conclusion ? `【代码 agent 的结论】\n${conclusion}` : ''].filter(Boolean).join('\n\n');
  // 调过几次写文件的工具（不管成没成）：后端据此决定最终回答能不能说「这一轮没写成」
  const writeCalls = ctx.messages.reduce((n, m) => n + (m.role === 'assistant' ? (m.tool_calls || []).filter((c) => ['write_file', 'edit_file', 'apply_patch'].includes(c.function.name)).length : 0), 0);
  // 没读到的补充（/review、/init 不跑循环的那几种、最后一刻才到的、被停下的）：原话交回，对面当下一句
  const leftover = inbox.close();
  // 上下文占用（第二百六十五轮）：系统提示、工具表、历史各占多少 —— 页面上的「上下文」面板拿它画长条
  const contextUsage = contextUsageOf(ctx);
  return { type: 'result', text, conclusion, context, drafts: local.draftList(), writeCalls, usage: ctx.usage,
    contextUsage, rounds, leftover,
    aborted: controller.signal.aborted, error, ...(stopped ? { stopped: true } : {}) };
}

/**
 * 没做完时交给用户的那段话：做到哪了（改了哪些文件、跑了什么、最后一步是什么），怎么接着做。只说真的发生了的 ——
 * 改过的文件看草稿 / 产物的记录，跑过什么看步骤，不让模型另编。
 */
export function unfinishedReport({ local, steps, timedOut, stopped = false, error, budgetMs, exhausted = false, stalled = false, maxRounds = 0 }) {
  // 几种停法分开说：到时间、真出错、轮数用尽、连着重复同一个调用被停下。原来只有前两种，用完轮数时 error 是 null，回答里会出现「半路出错停下了：null」
  // 用户在桌面上点了停（第一百二十九轮）也单说：不是到点，也不是出错
  const why = stopped ? '这一轮被你停下了'
    // 不限时（budgetMs 0）之后不该再走到 timedOut；真走到了也别说「0 秒」
    : timedOut ? (budgetMs > 0 ? `这一轮到了时间上限（${Math.round(budgetMs / 1000)} 秒），停在了半路` : '这一轮停在了半路')
    : error ? `这一轮半路出错停下了：${error}`
      : exhausted ? `这一轮用完了 ${maxRounds} 轮，停在了半路`
        : stalled ? '这一轮停下了：模型连着发同一个调用，结果一直没变'
          : '这一轮停在了半路';
  // 生成到产物（ArtifactTools）/ auto 直接写盘：写的是真的、记在 wrote；选了文件夹的 manual 档是草稿、记在 drafts
  const direct = Boolean(local && local.directWrite);
  const files = local.artifact ? [...(local.wrote || [])] : direct ? [...(local.wrote || [])] : [...((local.drafts && local.drafts.keys()) || [])];
  const lines = [`${why}，还没写结论。`];
  if (files.length) {
    lines.push('', `已经${local.artifact ? '生成' : direct ? '写进磁盘' : '改好（草稿，确认后才写进磁盘）'}的文件：${files.map((f) => `\`${f}\``).join('、')}`);
  } else if (local.ranCommand) {
    // auto 档的 shell 可能已经直接写了文件，这里看不出来 —— 不能断言「还没有改任何文件」
    lines.push('', '跑过命令，改没改文件看不出来（见上面的步骤）。');
  } else {
    lines.push('', '还没有改任何文件。');
  }
  if (steps.length) {
    // 只取第一行：shell 那条是整条命令原文，heredoc 里的 $…$ 会被网页当 Markdown / 公式渲染成乱码
    const first = String(steps[steps.length - 1] || '').split('\n')[0].trim();
    const shown = first.length > 160 ? `${first.slice(0, 160)}…` : first;
    lines.push('', shown ? `做过的 ${steps.length} 步见上面；最后一步是：\`${shown.replace(/`/g, "'")}\``
      : `做过的 ${steps.length} 步见上面。`);
  }
  if (stalled) {
    // 因「连着发同一个调用」停下的：再说「继续」只会原样再跑一遍（结果每次一样）—— 第三百轮
    lines.push('', '同一个调用连着发了几次，结果每次都一样 —— 再发一次也不会变。');
    lines.push('要接着做：换一条命令或换个参数（它给的信息才会变），或者直接说卡在哪。');
  } else {
    lines.push('', '说「继续」我接着做（会先看一眼已经写了的，不从头来）。');
  }
  return lines.join('\n');
}

async function main() {
  const bridge = createBridge({ input: process.stdin, output: process.stdout });
  // 桌面外壳退出时先 SIGTERM：和叫停一样中断、收掉后台命令、照实交 result（外壳等一会儿还没退才 SIGKILL）
  process.on('SIGTERM', () => bridge.requestStop());
  const run = await bridge.nextRun();
  let last;
  try {
    last = await runHosted(bridge, run);
  } catch (e) {
    last = { type: 'fatal', message: String((e && e.message) || e) };
  }
  // 管道上的 stdout 是异步的：写完最后一行再退出，不然后端可能收不到 result。令牌照样不许出现（bridge.line 换掉）
  process.stdout.write(`${bridge.line(last)}\n`, () => process.exit(0));
}

// 比真实路径（第九十六轮）：import.meta.url 是解过软链的，argv[1] 不是 —— macOS 的临时目录 /var 是 /private/var 的软链，
// 后端把 JAR 里带的源码解到那里，原来两边对不上、main() 不跑，进程一声不响就退了
const realPath = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1])) main();
