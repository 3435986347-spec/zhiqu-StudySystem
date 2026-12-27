// 子 agent（第一百二十轮，Codex 同级第 8 步）：主 agent 派一个子 agent 在单独的上下文里做一件事，和它并行跑，
// 做完只交回一段结论 —— 子 agent 读了什么、试了什么不占主 agent 的上下文。
//
// 两种：explorer 只读探索（plan 档的工具、只读沙箱 —— 是代码保证的，不是说明里叫它别改；Codex 的 explorer 没有单独的只读沙箱），
// worker 干活（和主 agent 同一档）。都不超过主 agent：plan 档、exec 只读时不能派 worker；「本会话都允许」两边共用。
// 子 agent 不能再派子 agent（深度 1）。能跑命令、能起后台命令（第一百二十六轮用户定的），但只管得了自己起的，
// 而且它停下之前（做完、被停、预算到了、一句话结束、Ctrl+C）它起的后台命令要先停下、进程真没了才算停下（settle）。
//
// 上限（只认用户级的 ~/.zhiqu/config.json，项目里的 .zhiqu/settings.json 不能替用户调高花费）：同时在跑的个数、一句话里派的个数、
// 一句话里子 agent 一共花的 token（到了就停下所有在跑的、不再派），每个的轮数。
//
// 并行的安全另在两处：每个 agent 自己一份「读过什么」（childLocal）；终端的确认一次只问一个（Ui.choose）。
// 一句话结束时还在跑的：先推一次「wait_agent 拿结果」（agent.js 的 pendingNudge），还不等就停掉，不留到下一句。
//
// 这个模块不引 agent.js（agent.js 引它）：跑一轮用的 runTurn 由建它的地方给。
import { changedArtifact } from './goal-proof.js';

export const AGENT_TOOLS = new Set(['spawn_agent', 'wait_agent', 'send_input', 'close_agent']);

export const ROLES = Object.freeze({
  explorer: { label: '只读探索', brief: '只读探索：能读、能搜、能跑只读的命令，不能改文件' },
  worker: { label: '干活', brief: '干活：能改文件、跑命令，权限和主 agent 一样' },
});

export const DEFAULT_AGENT_LIMITS = Object.freeze({
  enabled: true,
  maxConcurrent: 3,          // 服务器的模型网关一个用户一分钟 60 次（RateLimitFilter）；Codex 默认 6
  maxPerTurn: 8,
  turnTokens: 2_000_000,     // 一句话里所有子 agent 加起来（输入 + 输出，命中缓存的也算）
  explorerRounds: 30,
});
const BOUNDS = { maxConcurrent: [1, 6], maxPerTurn: [1, 20], turnTokens: [10_000, 20_000_000], explorerRounds: [1, 60] };
export const DEFAULT_WAIT_SECONDS = 600;
export const MAX_WAIT_SECONDS = 1800;
export const REPORT_CHARS = 8000;
const KEEP_FINISHED = 20;

/** ~/.zhiqu/config.json 的 agents：false 关掉；数字在范围里才认，不认的用默认 */
export function agentLimits(config) {
  if (config === false) return { ...DEFAULT_AGENT_LIMITS, enabled: false };
  const c = config && typeof config === 'object' ? config : {};
  const out = { ...DEFAULT_AGENT_LIMITS, enabled: c.enabled !== false };
  for (const [key, [lo, hi]] of Object.entries(BOUNDS)) {
    const n = Number(c[key]);
    if (c[key] != null && Number.isInteger(n) && n >= lo && n <= hi) out[key] = n;
  }
  return out;
}

export function agentSchemas() {
  return [
    {
      type: 'function',
      function: {
        name: 'spawn_agent',
        description: '派一个子 agent 在单独的上下文里做一件事，和你并行跑：它读文件、试命令不占你的上下文，做完只交回一段结论。'
          + '只在这些时候用：用户明确要你派 agent / 并行做；项目说明或 skill 要求；或者有几件互不相关、各要读很多文件的调查（比如同时摸清三个模块）。'
          + '小事自己做更快更省 —— 每个子 agent 都要从头读文件，花的 token 是你自己做的几倍。'
          + '并行的 worker 不要改同一个文件：按文件把活分开。返回子 agent 的编号，之后用 wait_agent 拿结论。',
        parameters: {
          type: 'object',
          properties: {
            role: { type: 'string', enum: ['explorer', 'worker'], description: 'explorer：只读探索（读、搜、跑只读命令，不能改）；worker：干活（能改文件、跑命令，权限和你一样）' },
            task: { type: 'string', description: '完整写清楚：要做什么、范围（哪些文件 / 目录）、交回什么。它看不到你和用户的对话，只知道这一段' },
          },
          required: ['role', 'task'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'wait_agent',
        description: `等子 agent 做完，拿回它们的结论。ids 不给就等所有在跑的（连同做完了还没交给你的）。timeout_seconds 默认 ${DEFAULT_WAIT_SECONDS}，最多 ${MAX_WAIT_SECONDS}；到点没做完的会说还在跑，可以再等，或者 close_agent 停掉。`,
        parameters: {
          type: 'object',
          properties: {
            ids: { type: 'array', items: { type: 'string' }, description: '子 agent 的编号，比如 ["explorer-1"]' },
            timeout_seconds: { type: 'number' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'send_input',
        description: '给一个已经停下的子 agent 再交代一件事：它记得之前读过、做过的，接着做。之后用 wait_agent 拿结论。还在跑的不能插话。',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, message: { type: 'string', description: '要它接着做什么' } },
          required: ['id', 'message'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'close_agent',
        description: '停掉一个在跑的子 agent（它做到一半的改动不会撤回），返回它停下时做到哪了。',
        parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
    },
  ];
}

/** 子 agent 之间共享发现的两个工具（第二百零五轮）：只给子 agent；主 agent 有 wait_agent 拿结论 */
export const SHARED_TOOLS = new Set(['share', 'shared']);
export function sharedSchemas() {
  return [
    {
      type: 'function',
      function: {
        name: 'share',
        description: '把一条发现写进子 agent 之间共享的笔记（别的子 agent 用 shared 看得到）：关键文件和行号、报错、谁在改哪个文件。lock: true 时别人改不了这一条，你停下时自动放开。',
        parameters: {
          type: 'object',
          properties: {
            key: { type: 'string', description: '这一条叫什么，比如 errors:auth、files:modified' },
            value: { type: 'string', description: '内容，几句话' },
            lock: { type: 'boolean', description: '锁住，别人改不了（默认否）' },
            unlock: { type: 'boolean', description: '放开自己锁住的这一条（这时不用给 value）' },
          },
          required: ['key'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'shared',
        description: '看子 agent 之间共享的笔记：给 key 看那一条；不给就列出全部（谁写的、锁没锁）。动手前先看一眼，别人查过的不用再查。',
        parameters: { type: 'object', properties: { key: { type: 'string' } } },
      },
    },
  ];
}

const firstLine = (s, n) => {
  const t = String(s || '').trim().split('\n')[0];
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

export function describeAgentCall(name, args = {}) {
  switch (name) {
    case 'spawn_agent': return `派${args.role === 'worker' ? '干活的' : args.role === 'explorer' ? '只读探索的' : ''}子 agent：${firstLine(args.task, 50)}`;
    case 'wait_agent': return `等子 agent ${Array.isArray(args.ids) && args.ids.length ? args.ids.join('、') : '（在跑的全部）'}`;
    case 'send_input': return `给 ${args.id} 交代：${firstLine(args.message, 40)}`;
    case 'close_agent': return `停掉子 agent ${args.id}`;
    default: return name;
  }
}

/** 子 agent 的第一句：它是谁、能做什么、交回什么 */
export function taskPrompt(agent) {
  const careful = agent.role === 'worker'
    ? '别的子 agent 可能同时在改别的文件：只动任务说的范围，改之前先读，不要整份重写不归你管的文件。\n'
    : '';
  // 共享内存（2026-11-27 起；第二百零五轮接上工具）：说的是工具名，模型调不到 JS 对象的方法
  const sharedNote = '\n和别的子 agent 共享发现用 share / shared 两个工具：share 写一条（key 比如 "errors:auth"、"files:modified"；lock: true 时别人改不了，你停下时自动放开），shared 读一条或列出全部。动手前先 shared 看一眼，别人查过的不用再查。';
  return `你是主 agent 派出来的子 agent ${agent.id}（${ROLES[agent.role].brief}）。\n${careful}\n主 agent 交给你的任务：\n${agent.task}`
    + sharedNote + '\n\n做完用一段话交结论 —— 主 agent 只看得到这段话，看不到你读了什么、跑了什么：查到 / 做了什么，关键的文件和行号，没做完或拿不准的地方。'
    + '不要贴大段代码；不要问问题（没有人回答你），拿不准就写进结论。';
}

/**
 * 子 agent 自己一份「读过什么」：工作区、沙箱、后台命令表都是同一个，只有 known 分开。
 * 原来共用一份：worker A 写完，known 里记的是 A 写的版本，B 没读过也算「读过」，能拿旧内容整份盖掉 A 的改动。
 */
export function childLocal(local, who = null) {
  const own = Object.create(local);
  own.known = new Map();
  own.pendingImage = null;
  own.previewSession = null;
  // 是谁在写（第二百零五轮）：工作区的「最后写它的是谁」登记表按这个记，别人再改时说得出是谁改的
  own.writer = who;
  return own;
}

/** 授权的副本：mcp 是 Set，也要拷 */
export function copyAllow(allow) {
  if (!allow) return allow;
  return { ...allow, mcp: new Set(allow.mcp || []) };
}

/**
 * 子 agent 的终端：每一行前面标上是谁；不边收边打、不画自己的「思考中」（主 agent 那个一直在转，状态行写着哪个子 agent 在做什么）；
 * 确认问题标上是谁，停下了就不再问（问出去的回答回来时已经停了，也按不同意）。
 */
export function agentUi(ui, label, stopped, signal = null, onActivity = null) {
  const tag = `[${label}]`;
  const quietMd = { feed() {}, finish() {}, wroteAnything: false };
  return new Proxy(ui, {
    get(target, key) {
      switch (key) {
        case 'step': return (t) => target.step(`${tag} ${t}`);
        case 'result': return (t, ok = true) => target.result(`${tag} ${t}`, ok);
        case 'note': return (t) => target.note(`${tag} ${t}`);
        case 'warn': return (t) => target.warn(`${tag} ${t}`);
        case 'error': return (t) => target.error(`${tag} ${t}`);
        case 'line': return (t = '') => target.line(t ? `${target.paint.dim(tag)} ${t}` : t);
        case 'choose': return async (q, options, fallback) => {
          if (stopped()) return fallback;
          // 它停下的那一刻，正问着的收起来、排着的不再问（不用等人回答：主 agent 正等着它停下）
          const pick = await target.choose(`${tag} ${q}`, options, fallback, { signal: signal ? signal() : undefined });
          return stopped() ? fallback : pick;
        };
        case 'markdown': return () => quietMd;
        case 'startThinking': case 'stopThinking': return () => {};
        case 'setActivity': return (t) => {
          const text = t || '等模型';
          if (typeof onActivity === 'function') onActivity(text);
          target.setActivity(`${label}：${text}`);
        };
        case 'status': return { set() {}, clear() {} };
        default: {
          const v = target[key];
          return typeof v === 'function' ? v.bind(target) : v;
        }
      }
    },
  });
}

const STATUS_TEXT = { running: '在跑', done: '做完了', failed: '出错停了', closed: '被停掉了', budget: '预算用完，停了', interrupted: '被打断了', 'turn-end': '这一句结束时还没做完，停了' };
const kTokens = (n) => (n >= 10_000 ? `${Math.round(n / 1000)}K` : String(n));

/** 子 agent 之间共享的内存：键值存储，带简单的锁和冲突检测 */
class SharedMemory {
  constructor() {
    this.store = new Map();
    this.locks = new Map();           // key → agentId 或 null
    this.accessLog = new Map();       // key → [{ agentId, time, type }]
    this.conflicts = new Map();       // key → [conflict descriptions]
    this.writers = new Map();         // key → 最后写它的 agentId
    this.bumped = new Map();          // agentId → 它撞上别人的锁几次（/agents 那一行标出来；不随 drainConflicts 清掉）
  }

  /** 设一个值；有锁且不是自己锁的返回 false */
  set(key, value, agentId, { lock = false } = {}) {
    key = String(key);
    const lockedBy = this.locks.get(key);
    if (lockedBy && lockedBy !== agentId) {
      this.recordConflict(key, `${agentId} 尝试写被 ${lockedBy} 锁住的键`);
      this.bumped.set(agentId, (this.bumped.get(agentId) || 0) + 1);
      return { ok: false, conflict: `键 "${key}" 被 ${lockedBy} 锁住` };
    }
    const old = this.store.get(key);
    this.store.set(key, value);
    this.writers.set(key, agentId);
    this.logAccess(key, agentId, 'write', old !== value);
    if (lock) this.locks.set(key, agentId);
    return { ok: true, changed: old !== value, previous: old };
  }

  /** 取一个值，可选加读锁 */
  get(key, agentId, { readLock = false } = {}) {
    key = String(key);
    // 读不挡（第二百零五轮）：锁是防别人改，不是防别人看 —— 共享笔记就是要给人看的
    const lockedBy = this.locks.get(key);
    const value = this.store.get(key);
    this.logAccess(key, agentId, 'read');
    // 读锁只在没有写锁时才能加；有写锁且是自己加的，再读不冲突
    if (readLock && !lockedBy) this.locks.set(key, `${agentId} (读)`);
    return { ok: true, value };
  }

  /** 放锁 */
  unlock(key, agentId) {
    key = String(key);
    const lockedBy = this.locks.get(key);
    if (!lockedBy) return { ok: true };
    if (lockedBy !== agentId && !lockedBy.startsWith(`${agentId} (`)) {
      this.recordConflict(key, `${agentId} 尝试放 ${lockedBy} 的锁`);
      return { ok: false, conflict: `锁是 ${lockedBy} 的，不是你的` };
    }
    this.locks.delete(key);
    this.logAccess(key, agentId, 'unlock');
    return { ok: true };
  }

  /** 它停下了：它锁住的全部放开 */
  releaseAll(agentId) {
    for (const key of this.locksBy(agentId)) this.locks.delete(key);
  }

  /** 这个 agent 锁住的所有键 */
  locksBy(agentId) {
    const out = [];
    for (const [key, locker] of this.locks) {
      if (locker === agentId || locker.startsWith(`${agentId} (`)) out.push(key);
    }
    return out;
  }

  /** 所有冲突（清掉） */
  drainConflicts() {
    const out = [...this.conflicts.entries()].map(([key, list]) => ({ key, conflicts: list }));
    this.conflicts.clear();
    return out;
  }

  /** 谁动过这个键 */
  history(key) {
    return this.accessLog.get(String(key)) || [];
  }

  /** 内部：记一次访问 */
  logAccess(key, agentId, type, changed = null) {
    const log = this.accessLog.get(key) || [];
    log.push({ agentId, time: Date.now(), type, changed });
    if (log.length > 50) log.splice(0, log.length - 50);
    this.accessLog.set(key, log);
  }

  /** 内部：记冲突 */
  recordConflict(key, description) {
    const list = this.conflicts.get(key) || [];
    list.push({ time: Date.now(), description });
    this.conflicts.set(key, list);
  }
}

export class SubAgents {
  constructor({ runTurn, limits = DEFAULT_AGENT_LIMITS, now = () => Date.now() } = {}) {
    if (typeof runTurn !== 'function') throw new Error('SubAgents 要给 runTurn');
    this.runTurn = runTurn;
    this.limits = { ...DEFAULT_AGENT_LIMITS, ...limits };
    this.now = now;
    this.agents = new Map();
    this.counters = { explorer: 0, worker: 0 };
    this.sharedMemory = new SharedMemory();
    this.beginTurn(null, null);
  }

  /** 主 agent 的一句话开始：这一句的个数和 token 重新算；Ctrl+C 连子 agent 一起停 */
  beginTurn(parent, signal) {
    // 上轮已由 endTurn 停完。换目标时连共享笔记一起隔开，旧编号也不能指向新任务。
    if (this.parent && (this.goal !== parent?.goal || this.sessionId !== parent?.session?.id || this.workspace !== parent?.local)) {
      this.agents.clear();
      this.sharedMemory = new SharedMemory();
    }
    this.goal = parent?.goal;
    this.sessionId = parent?.session?.id;
    this.workspace = parent?.local;
    this.parent = parent;
    this.signal = signal;
    this.turnSpawned = 0;
    this.turnTokens = 0;
    this.budgetHit = false;
    this.nudged = false;
  }

  running() { return [...this.agents.values()].filter((a) => a.status === 'running'); }
  list() { return [...this.agents.values()]; }
  get(id) { return this.agents.get(String(id || '').trim()); }

  /** /new、换会话：在跑的停掉，记录清空 */
  async reset() {
    await this.stopAll('closed');
    this.forget();
  }

  /** 换一段会话（两句话之间，没有在跑的）：记录清空、编号从头数 */
  forget() {
    this.agents.clear();
    this.sharedMemory = new SharedMemory();
    this.counters = { explorer: 0, worker: 0 };
  }

  async stopAll(reason) {
    const left = this.running();
    for (const a of left) this.stop(a, reason);
    await Promise.allSettled(left.map((a) => a.promise));
    return left;
  }

  stop(agent, reason) {
    if (agent.status !== 'running') return;
    agent.stopReason = agent.stopReason || reason;
    agent.controller.abort();
  }

  /** 它起的、还在跑的后台命令停掉，等进程真没了（ShellJobs.stop 连进程组一起杀、等它退）。停了哪些记下来，结论里说 */
  async settle(agent) {
    const jobs = agent.ctx && agent.ctx.local && agent.ctx.local.jobs;
    if (!jobs || !agent.jobs.size) return;
    const left = jobs.running().map((j) => j.id).filter((id) => agent.jobs.has(id));
    if (!left.length) return;
    await Promise.allSettled(left.map((id) => jobs.stop(id)));
    agent.jobsStopped.push(...left);
    const parent = agent.parent;
    if (parent && parent.ui) parent.ui.note(`· [${agent.id}] 停下之前停掉了它起的后台命令 ${left.join('、')}`);
  }

  /** 主 agent 的一句话结束：还在跑的停掉，不留到下一句 */
  async endTurn(parent) {
    const left = await this.stopAll('turn-end');
    if (left.length && parent && parent.ui) {
      parent.ui.note(`· 这一句结束时 ${left.map((a) => a.id).join('、')} 还没做完，已经停下（没交结论）。要它接着做，说「让 ${left[0].id} 接着做」`);
    }
  }

  /** 一句话收尾之前还有在跑的：推一次 */
  nudgeText() {
    if (this.nudged) return null;
    const left = this.running();
    if (!left.length) return null;
    this.nudged = true;
    return `（你派出去的 ${left.map((a) => a.id).join('、')} 还在跑，结论还没拿回来。用 wait_agent 等它们做完再收尾；不需要了就 close_agent 停掉。这一句结束时还在跑的会被停下。）`;
  }

  /** 每次子 agent 调完模型：算进主 agent 的用量、它自己的、这一句的；到了预算就全停 */
  charge(agent, usage = {}) {
    const p = Number(usage.promptTokens) || 0;
    const c = Number(usage.completionTokens) || 0;
    const cached = Number(usage.cachedTokens) || 0;
    const target = agent.parent && agent.parent.usage;
    if (target) {
      target.prompt += p;
      target.completion += c;
      target.cached = (target.cached || 0) + cached;
    }
    agent.tokens += p + c;
    this.turnTokens += p + c;
    if (!this.budgetHit && this.turnTokens >= this.limits.turnTokens) {
      this.budgetHit = true;
      const left = this.running();
      for (const a of left) this.stop(a, 'budget');
      if (agent.parent && agent.parent.ui) {
        agent.parent.ui.warn(`子 agent 这一句一共花了约 ${kTokens(this.turnTokens)} token，到了上限（${kTokens(this.limits.turnTokens)}）：${left.map((a) => a.id).join('、') || '在跑的'}已停下，这一句不再派新的`);
      }
    }
  }

  /** 主 agent 调的四个工具。返回 { content, summary, ok } 或 { error } */
  /** share / shared（子 agent 调）：who 是子 agent 的编号 */
  shared(who, name, args = {}, child = null) {
    if (child && this.get(who)?.ctx !== child) return { error: '原来的子任务已结束，不能访问当前共享笔记。' };
    const mem = this.sharedMemory;
    const key = args.key == null ? '' : String(args.key).trim();
    if (name === 'shared') {
      if (key) {
        if (!mem.store.has(key)) return { content: `共享笔记里没有 ${key}。${mem.store.size ? `有：${[...mem.store.keys()].join('、')}` : '现在还是空的。'}`, summary: `没有 ${key}` };
        const lockedBy = mem.locks.get(key);
        return { content: `${key}（${mem.writers.get(key) || '?'} 写的${lockedBy ? `，${lockedBy} 锁着` : ''}）：\n${mem.store.get(key)}`, summary: key };
      }
      if (!mem.store.size) return { content: '共享笔记现在是空的。', summary: '空的' };
      const rows = [...mem.store.keys()].map((k) => `- ${k}（${mem.writers.get(k) || '?'}${mem.locks.get(k) ? '，锁着' : ''}）：${firstLine(mem.store.get(k), 80)}`);
      return { content: rows.join('\n'), summary: `${rows.length} 条` };
    }
    if (!key) return { error: 'key 是空的：给这一条起个名字，比如 errors:auth' };
    if (args.unlock) {
      const r = mem.unlock(key, who);
      return r.ok ? { content: `已放开 ${key}`, summary: `放开 ${key}` } : { error: r.conflict };
    }
    if (args.value == null || String(args.value).trim() === '') return { error: 'value 是空的：写上要共享的内容' };
    const r = mem.set(key, String(args.value).slice(0, 4000), who, { lock: Boolean(args.lock) });
    if (!r.ok) return { error: `${r.conflict}，没写进去。它停下时会放开；急的话换一个 key 写` };
    return { content: `已记下 ${key}${args.lock ? '（锁住了，别人改不了，你停下时放开）' : ''}`, summary: `记下 ${key}` };
  }

  async call(parent, name, args = {}, { signal } = {}) {
    if (name === 'spawn_agent') return this.spawn(parent, args);
    if (name === 'wait_agent') return this.wait(args, signal);
    if (name === 'send_input') return this.sendInput(parent, args);
    if (name === 'close_agent') return this.close(args);
    return { error: `不认识的工具：${name}` };
  }

  /** 能不能再让一个跑起来（派新的、send_input 都看这几条） */
  roomError(parent, role) {
    if (role === 'worker' && (parent.mode === 'plan' || parent.execReadOnly)) {
      return `现在是只读的${parent.execReadOnly ? '（zhiqu exec 默认只读）' : ' plan 档'}：只能派 explorer，worker 会改文件。要改的话先把计划交给用户${parent.execReadOnly ? '（或者用 --mode auto 重跑）' : '（exit_plan_mode）'}。`;
    }
    if (this.budgetHit) return `这一句里子 agent 已经花了约 ${kTokens(this.turnTokens)} token，到了上限（${kTokens(this.limits.turnTokens)}）：不再派新的。用已经拿到的结论自己接着做。`;
    const running = this.running();
    if (running.length >= this.limits.maxConcurrent) {
      return `已经有 ${running.length} 个子 agent 在跑（${running.map((a) => a.id).join('、')}，同时最多 ${this.limits.maxConcurrent} 个）：先 wait_agent 等它们做完，或者 close_agent 停掉一个。`;
    }
    return null;
  }

  spawn(parent, args) {
    const role = String(args.role || '').trim().toLowerCase();
    if (!Object.hasOwn(ROLES, role)) return { error: 'role 只有两种：explorer（只读探索）、worker（干活）' };
    const task = String(args.task || '').trim();
    if (!task) return { error: 'task 是空的：写清楚要它做什么、范围、交回什么（它看不到你和用户的对话）' };
    const room = this.roomError(parent, role);
    if (room) return { error: room };
    if (this.turnSpawned >= this.limits.maxPerTurn) {
      return { error: `这一句已经派了 ${this.turnSpawned} 个子 agent（一句话最多 ${this.limits.maxPerTurn} 个）：用已经拿到的结论自己接着做。` };
    }
    this.turnSpawned += 1;
    const id = `${role}-${++this.counters[role]}`;
    const agent = {
      id, role, task, status: 'running', parent, calls: 0, tokens: 0, turns: 0,
      startedAt: this.now(), endedAt: null, result: null, error: null, stopReason: null, reported: false, changedFiles: new Set(),
      jobs: new Set(), jobsStopped: [], sharedKeys: new Set(),
    };
    agent.ctx = this.childContext(parent, agent);
    this.agents.set(id, agent);
    this.prune();
    this.start(agent, taskPrompt(agent));
    return { content: `已派出 ${id}（${ROLES[role].label}）。它看不到你和用户的对话，只知道你给的任务。用 wait_agent 拿它的结论；等的同时你可以做别的。`, summary: `${id} 开始了` };
  }

  childContext(parent, agent) {
    const explorer = agent.role === 'explorer';
    const memory = this.sharedMemory;
    return {
      ...parent,
      ui: agentUi(parent.ui, agent.id, () => !agent.controller || agent.controller.signal.aborted, () => agent.controller && agent.controller.signal, (text) => { agent.activity = text; }),
      mode: explorer ? 'plan' : parent.mode,
      execReadOnly: explorer ? true : parent.execReadOnly,
      exec: true,                 // 结论不当成回答打出来：交回主 agent
      verbose: false,
      emit: null,
      store: null,
      session: parent.session ? { id: parent.session.id } : null,
      goal: null, observed: null, goalChangedFiles: new Set(), goalSaidNote: null,
      snapshots: null, work: null, workFile: null, decide: null, actual: null,
      mcpActive: new Set(parent.mcpActive), prefetched: new Map(),
      onCheck: (check) => this.noteCheck(agent, check),
      messages: [],
      todos: [],
      request: null,
      claimCheck: null,
      subagent: { id: agent.id, role: agent.role },
      // 子 agent 跟着父的轮数走（0 = 不限）；探索型的另有自己的 explorerRounds 上限 —— 那是防花费，不是防做不完
      maxRounds: explorer ? Math.min(this.limits.explorerRounds, parent.maxRounds || Infinity) : (parent.maxRounds || 0),
      usage: { prompt: 0, completion: 0, cached: 0 },
      onModelAttempt: () => { agent.calls++; },
      onUsage: (u) => this.charge(agent, u),
      local: childLocal(parent.local, agent.id),
      // 授权是副本（第二百零五轮，M10）：worker 那边答了「本会话都允许」，不回流给主 agent。往下照给：主 agent 已经允许的，worker 也不用问
      allow: copyAllow(parent.allow),
      ownJobs: agent.jobs,        // 它起的后台命令：只看 / 停得了这些，停下之前要先停掉（settle）
      jobsNudged: false,
      // 子 agent 的每一步不混进主 agent 存档的那一份（主 agent 那边记的是「派子 agent」「等子 agent」两步）
      stepLog: null, stepNote: null,
      // 共享内存：模型经 share / shared 两个工具用（agent.js 的 kind === 'shared'）；harness 经这个对象
      sharedMemory: {
        get: (key, options = {}) => memory.get(key, agent.id, options),
        set: (key, value, options = {}) => memory.set(key, value, agent.id, options),
        unlock: (key) => memory.unlock(key, agent.id),
        myLocks: () => memory.locksBy(agent.id),
      },
    };
  }

  // 只接本地执行器回调。报告不存命令行、路径、截图和输出，永不写入 goal.observed。
  noteCheck(agent, { tool, exitCode = null, errors = null }) {
    const parent = agent.parent;
    if (this.get(agent.id) !== agent || parent.goal !== this.goal || parent.session?.id !== this.sessionId) return;
    const code = Number.isInteger(exitCode) ? exitCode : null;
    const count = Number.isInteger(errors) ? errors : null;
    const value = code ?? count;
    const event = { type: 'subagent_check', agentId: agent.id, turn: agent.turns, index: ++agent.checkCount,
      tool, exitCode: code, errors: count, ok: value == null ? null : value === 0 };
    agent.checks.push(event);
    if (agent.checks.length > 8) agent.checks.shift();
    try { parent.store?.append(parent.session.id, event); } catch { /* 不影响子任务 */ }
  }

  /** 跑它的一句话（派出去、send_input 都走这里），不等 */
  start(agent, text) {
    agent.status = 'running';
    agent.turns++;
    agent.error = agent.result = null;
    agent.checks = [];
    agent.checkCount = 0;
    agent.ctx.changedFiles = new Set();
    agent.stopReason = null;
    agent.reported = false;
    agent.controller = new AbortController();
    const outer = this.signal;
    const onOuter = () => this.stop(agent, 'interrupted');
    if (outer) {
      if (outer.aborted) onOuter();
      else outer.addEventListener('abort', onOuter, { once: true });
    }
    agent.ctx.jobsNudged = false;
    agent.promise = (async () => {
      let status;
      try {
        const r = await this.runTurn(agent.ctx, text, { signal: agent.controller.signal });
        agent.result = r;
        status = agent.controller.signal.aborted ? (agent.stopReason || 'closed') : r.stalled ? 'failed' : 'done';
        if (r.stalled) agent.error = r.finalText;
      } catch (e) {
        status = agent.controller.signal.aborted ? (agent.stopReason || 'closed') : 'failed';
        if (status === 'failed') agent.error = e && e.message ? e.message : String(e);
      } finally {
        // 它起的后台命令先停下、进程真没了，它才算停下（不然 wait_agent / close_agent 回来时 dev server 还占着端口）
        await this.settle(agent);
        this.sharedMemory.releaseAll(agent.id);   // 它锁住的共享笔记放开，不让别人一直写不了
        agent.status = status || agent.stopReason || 'failed';
        if (outer) outer.removeEventListener('abort', onOuter);
        agent.endedAt = this.now();
        const parent = agent.parent;
        for (const file of agent.ctx.changedFiles) {
          agent.changedFiles.add(file);
          if (parent.changedFiles && parent.goal === this.goal && this.get(agent.id) === agent) changedArtifact(parent, file);
        }
        if (parent && parent.ui && agent.status !== 'interrupted') parent.ui.note(`· [${agent.id}] ${STATUS_TEXT[agent.status]}（调了 ${agent.calls} 次模型，约 ${kTokens(agent.tokens)} token）`);
      }
    })();
  }

  async wait(args, signal) {
    const given = Array.isArray(args.ids) ? args.ids.map((x) => String(x).trim()).filter(Boolean) : [];
    const unknown = given.filter((id) => !this.agents.has(id));
    if (unknown.length) return { error: `没有 ${unknown.join('、')} 这个子 agent。${this.agents.size ? `有：${[...this.agents.keys()].join('、')}` : '这段会话还没派过子 agent。'}` };
    const targets = given.length ? given.map((id) => this.agents.get(id))
      : this.list().filter((a) => a.status === 'running' || !a.reported);
    if (!targets.length) return { content: '没有在跑的子 agent，做完的结论也都交给过你了。', summary: '没有要等的' };
    const seconds = Math.min(MAX_WAIT_SECONDS, Math.max(1, Number(args.timeout_seconds) || DEFAULT_WAIT_SECONDS));
    await new Promise((resolve) => {
      const t = setTimeout(done, seconds * 1000);
      if (t.unref) t.unref();
      function done() { clearTimeout(t); if (signal) signal.removeEventListener('abort', done); resolve(); }
      if (signal) { if (signal.aborted) return done(); signal.addEventListener('abort', done, { once: true }); }
      Promise.allSettled(targets.map((a) => a.promise)).then(done);
    });
    const parts = targets.map((a) => this.report(a));
    // 几个 worker 改了同一个文件：主 agent 要知道（第二百零五轮：coordinationAdvice 原来没有人调）
    const advice = this.coordinationAdvice();
    if (advice) parts.push(`注意：${advice}合并之前把这些文件 read_file 一遍，确认几个 worker 的改动都在、没有互相盖掉。`);
    for (const a of targets) if (a.status !== 'running') a.reported = true;
    const left = targets.filter((a) => a.status === 'running');
    const finished = targets.filter((a) => a.status !== 'running');
    const summary = [finished.length ? finished.map((a) => `${a.id} ${STATUS_TEXT[a.status]}`).join('、') : '', left.length ? `${left.map((a) => a.id).join('、')} 还在跑` : '']
      .filter(Boolean).join('；');
    return { content: parts.join('\n\n'), summary, ok: !finished.some((a) => a.status === 'failed') };
  }

  sendInput(parent, args) {
    const agent = this.get(args.id);
    if (!agent) return { error: `没有 ${args.id} 这个子 agent。${this.agents.size ? `有：${[...this.agents.keys()].join('、')}` : ''}` };
    const message = String(args.message || '').trim();
    if (!message) return { error: 'message 是空的：写清楚要它接着做什么' };
    if (agent.status === 'running') return { error: `${agent.id} 还在跑，不能插话：等它做完（wait_agent）再交代，或者 close_agent 停掉重派。` };
    const room = this.roomError(parent, agent.role);
    if (room) return { error: room };
    // 这期间主 agent 可能换了模型、思考档位、档位：跟着现在的走（权限不超过主 agent 现在的）
    Object.assign(agent.ctx, {
      model: parent.model, modelClient: parent.modelClient, effort: parent.effort, allow: copyAllow(parent.allow),
      mode: agent.role === 'explorer' ? 'plan' : parent.mode, execReadOnly: agent.role === 'explorer' ? true : parent.execReadOnly,
    });
    agent.parent = parent;
    this.start(agent, message);
    return { content: `已交给 ${agent.id}，它接着做（记得之前读过、做过的）。用 wait_agent 拿结论。`, summary: `${agent.id} 接着做` };
  }

  async close(args) {
    const agent = this.get(args.id);
    if (!agent) return { error: `没有 ${args.id} 这个子 agent。${this.agents.size ? `有：${[...this.agents.keys()].join('、')}` : ''}` };
    if (agent.status === 'running') {
      this.stop(agent, 'closed');
      await agent.promise;
    }
    agent.reported = true;
    return { content: this.report(agent), summary: `${agent.id} ${STATUS_TEXT[agent.status]}` };
  }

  /** 交给主 agent 的那段（/agents <编号> 也是它） */
  report(agent) {
    const head = `## ${agent.id}（${ROLES[agent.role].label}）：${STATUS_TEXT[agent.status]}`;
    if (agent.status === 'running') return `${head}（已经 ${Math.round((this.now() - agent.startedAt) / 1000)} 秒，调了 ${agent.calls} 次模型）`;
    const lines = [head, `调了 ${agent.calls} 次模型，约 ${kTokens(agent.tokens)} token。`];
    if (agent.checks?.length) {
      lines.push('执行器记录（仅限本次子任务，主目标仍需独立复核）：');
      for (const check of agent.checks) {
        const outcome = check.exitCode != null ? '退出码 ' + check.exitCode : check.errors != null ? '错误数 ' + check.errors : '结果未知';
        lines.push(`- ${check.agentId} #${check.turn}.${check.index} ${check.tool} ${outcome}`);
      }
    }
    if (agent.error) lines.push(`出错：${agent.error}`);
    const text = String((agent.result && agent.result.finalText) || '').trim();
    if (text) lines.push(text.length > REPORT_CHARS ? `${text.slice(0, REPORT_CHARS)}\n…（结论有 ${text.length} 字，只给了前 ${REPORT_CHARS} 字）` : text);
    else if (agent.status !== 'done') {
      const steps = (agent.result && agent.result.steps) || [];
      lines.push(steps.length ? `停下之前做了：${steps.slice(-8).join(' · ')}` : '停下之前还没做什么。');
      if (agent.status !== 'failed') lines.push(`要它接着做：send_input（id: ${agent.id}）。`);
    } else lines.push('（它没有写结论）');
    if (agent.changedFiles.size) lines.push(`改过的文件：${[...agent.changedFiles].join('、')}`);
    if (agent.jobsStopped.length) lines.push(`它起的后台命令 ${agent.jobsStopped.join('、')} 在它停下时还在跑，已经停掉了（要一直跑的，比如 dev server，你自己起）。`);
    return lines.join('\n');
  }

  /** 输入框下面那一行：还在跑的子 agent，以及它此刻在做什么。 */
  runningViews() {
    return this.running().map((agent) => ({
      id: agent.id,
      command: `${ROLES[agent.role].label} ${agent.id}：${agent.activity || firstLine(agent.task, 40)}`,
      millis: Math.max(0, this.now() - agent.startedAt),
      running: true,
      output: agent.activity || '',
    }));
  }

  /** /agents 里的一行 */
  row(agent) {
    const secs = Math.round(((agent.endedAt || this.now()) - agent.startedAt) / 1000);
    // 撞上别人锁的次数（第二百零五轮：原来每显示一次就 drainConflicts 清空全部，还只认 agent:<id>: 开头的键，标记出不来）
    const conflicts = this.sharedMemory.bumped.get(agent.id) || 0;
    const conflictMark = conflicts ? ` ⚠${conflicts}` : '';
    return `${agent.id}${conflictMark}  ${STATUS_TEXT[agent.status]}（${secs} 秒，${agent.calls} 次模型，约 ${kTokens(agent.tokens)} token）  ${firstLine(agent.task, 50)}`;
  }

  /** 做完的只留最近 KEEP_FINISHED 个（每个都攥着一整段上下文） */
  prune() {
    const finished = this.list().filter((a) => a.status !== 'running');
    for (const a of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) this.agents.delete(a.id);
  }

  /** 主 agent 能看到的共享内存状态 */
  sharedMemoryStatus() {
    const conflicts = this.sharedMemory.drainConflicts();
    const locked = [];
    for (const [key, locker] of this.sharedMemory.locks) {
      locked.push({ key, locker });
    }
    return {
      size: this.sharedMemory.store.size,
      locked: locked.length,
      recentConflicts: conflicts,
      accessCount: this.sharedMemory.accessLog.size,
    };
  }

  /** 给主 agent 的建议：怎么避免冲突 */
  coordinationAdvice() {
    // 看还在跑的和这一句做完的 worker（第二百零五轮：原来只看在跑的 —— 两个都做完了才 wait，重叠就看不到了）
    const running = this.list().filter((a) => a.role === 'worker' && (a.status === 'running' || !a.reported));
    if (running.length < 2) return null;

    const filesByAgent = new Map();
    for (const agent of running) {
      filesByAgent.set(agent.id, new Set([...agent.changedFiles]));
    }

    const advice = [];
    // 检查文件重叠
    const allFiles = new Set();
    const fileOwners = new Map();
    for (const [agentId, files] of filesByAgent) {
      for (const file of files) {
        allFiles.add(file);
        const owners = fileOwners.get(file) || new Set();
        owners.add(agentId);
        fileOwners.set(file, owners);
      }
    }

    const overlappingFiles = [...fileOwners.entries()].filter(([_, owners]) => owners.size > 1);
    if (overlappingFiles.length > 0) {
      advice.push(`有 ${overlappingFiles.length} 个文件被多个子 agent 同时改动：${overlappingFiles.map(([f]) => f).join('、')}。建议按目录或模块分给不同的 agent。`);
    }

    // 检查共享内存使用
    const memStatus = this.sharedMemoryStatus();
    if (memStatus.locked > 5) {
      advice.push(`共享内存有 ${memStatus.locked} 个锁，可能造成等待。考虑减少共享数据或改用只读共享。`);
    }

    return advice.length > 0 ? advice.join(' ') : null;
  }
}
