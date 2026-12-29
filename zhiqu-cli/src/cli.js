// zhiqu 命令行入口。
//
//   zhiqu                     在当前目录开一段会话（交互）
//   zhiqu -p "…"              只跑这一句，打印回答后退出（脚本、测试用）
//   zhiqu -c / --continue     接着上一段会话
//   zhiqu --resume [id]       挑一段会话接着做
//   zhiqu login [--server u]  设备码登录（不在网络上传密码）；--token zqp_… 直接用一张令牌
//   zhiqu logout | whoami | models | --version | help
//   zhiqu mcp                 当 MCP 服务器（stdio）：把知识 Wiki、任务、计划草稿、长期记忆给 Claude Code / Cursor 这些客户端用
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Api, ApiError } from './api.js';
import { DirectModel } from './direct.js';
import { followedModels, followedSummary, legacyModelId } from './local-gateway.js';
import { StepLog } from './steps.js';
import { archivedContextUsage, archiveStep, archiveTurn, cacheNote, compactNow, contextUsageOf, flushArchive, hostName, pushContextUsage, recordGoal, runGoal, runTurn, setMode, statsNote, TurnBusyError, usageNote, workOf } from './agent.js';
import { contextNotes, fmtPercent } from './context-usage.js';
import { contextBarLines } from './render/context-bar.js';
import { Inbox } from './steer.js';
import { appFolders, openAppSession } from './handoff.js';
import { SubAgents } from './subagents.js';
import { newGoal } from './goal.js';
import { generatedOrigin } from './origins.js';
import { unfinished } from './todos.js';
import { SLASH_COMMANDS, slashHelp } from './commands.js';
import { replayTranscript } from './replay.js';
import { DEFAULT_SERVER, EFFORTS, isTrusted, loadUserConfig, projectTrustNeeded, setTrusted, normalizeEffort, normalizeMode, normalizeSandboxNetwork, resetSystemContent, SANDBOX_NETWORKS, resolveSettings, saveUserConfig, stripSlash, systemContent, userDir, MODES } from './config.js';
import { isLoopbackUrl } from './defaults.js';
import { displayPath, initPrompt, instructionsBlock, loadInstructions } from './instructions.js';
import { McpManager } from './mcp.js';
import { BUILTIN_SYSTEM_PROMPT } from './prompt.js';
import { hunks } from './render/diff.js';
import { termSafe, terminalWarnings } from './render/term.js';
import { bannerLines } from './render/banner.js';
import { projectMemory } from './memory.js';
import { otherSessions } from './recall.js';
import { exitReason, installExitRecorder, lastExit } from './exitlog.js';
import { SessionStore, eachLine } from './session.js';
import { WorkspaceSnapshots } from './snapshots.js';
import { discoverSkills, skillsBlock } from './skills.js';
import { LocalTools } from './tools/local.js';
import { execShot, ExecLimitError, prepareExec, usageCost } from './execmode.js';
import { collectChanges, parseReviewWords, prepareReview, reportNothing, reviewInSession, reviewShot, reviewSpec } from './review.js';
import { todoLines } from './todos.js';
import { READ_ONLY, WORKSPACE_WRITE } from './tools/sandbox.js';
import { detectSandbox } from './tools/sandbox.js';
import { addWorktree, planBatch, removeWorktrees, repoCheck, unitContext } from './batch.js';
import { Ui, briefInput } from './ui.js';
import { ensureLocalServer } from './desktop.js';
import { setWindow, windowLine } from './window.js';
import { checkForUpdate, updateMessage } from './update.js';
import { startBackgroundUpdate } from './selfupdate.js';
import { collectHooks } from './hooks.js';
import { VERSION } from './version.js';
import { monotonic } from './clock.js';

const MODE_LABEL = {
  plan: 'plan（只读，先出计划）',
  ask: 'ask（写文件、跑命令逐个确认）',
  auto: 'auto（写文件、跑命令不再问，做完再告诉你）',
};

const STARTUP_TIMEOUT_MS = 15_000;

/**
 * 「连不上 …，再试一次…」怎么说：同时发出去的几个请求一起卡住时只说一遍（同一句 5 秒内不重复）；之后再卡住照样要说 ——
 * 第一版记住上一句就再也不说了，同一个原因第二次卡住，终端又是一片空白，正是 onRetry 要治的样子。
 */
export function retryNoter(say, clock = monotonic) {
  let last = '';
  let lastAt = -Infinity;
  return (why) => {
    const now = clock();
    if (why !== last || now - lastAt > 5000) say(`· ${why}，再试一次…`);
    last = why;
    lastAt = now;
  };
}

export function parseArgs(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} 后面要跟一个值`); return argv[++i]; };
    if (a === '-') flags._.push(a);   // zhiqu exec -：从 stdin 读提示
    else if (a === '-p' || a === '--print') flags.print = next();
    else if (a === '-c' || a === '--continue') flags.continue = true;
    else if (a === '--verbose') flags.verbose = true;
    else if (a === '--resume') flags.resume = argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : true;
    else if (a === '--mode') flags.mode = next();
    else if (a === '--model') flags.model = next();
    else if (a === '--effort') flags.effort = next();
    else if (a === '--sandbox-network') flags.sandboxNetwork = next();
    else if (a === '--json') flags.json = true;
    else if (a === '--output-schema') flags.outputSchema = next();
    else if (a === '--max-cost') flags.maxCost = next();
    else if (a === '--timeout') flags.timeout = next();
    else if (a === '-o' || a === '--output') flags.output = next();
    else if (a === '--ephemeral') flags.ephemeral = true;
    else if (a === '--last') flags.last = true;
    else if (a === '--uncommitted') flags.uncommitted = true;
    else if (a === '--base') flags.base = next();
    else if (a === '--commit') flags.commit = next();
    else if (a === '--server') flags.server = next();
    else if (a === '--token') flags.token = next();
    // 直连供应商（zhiqu model set）：地址原样用，不校验格式
    else if (a === '--url') flags.url = next();
    else if (a === '--name') flags.name = next();
    else if (a === '--key') flags.key = next();
    else if (a === '--protocol') flags.protocol = next();
    else if (a === '--max-tokens') flags.maxTokens = next();
    else if (a === '--context-window') flags.contextWindow = next();
    else if (a === '--no-browser') flags.noBrowser = true;
    else if (a === '--allow-broad-root') flags.allowBroadRoot = true;
    else if (a === '--unsafe-full-access') flags.unsafeFullAccess = true;
    else if (a === '--no-mcp') flags.noMcp = true;
    else if (a === '--remove') flags.remove = true;
    else if (a === '--goal') flags.goal = next();
    else if (a === '-v' || a === '--version') flags.version = true;
    else if (a === '-h' || a === '--help') flags.help = true;
    else if (a.startsWith('-')) throw new Error(`不认识的参数：${a}（zhiqu help 查看用法）`);
    else flags._.push(a);
  }
  return flags;
}

const HELP = `zhiqu ${VERSION} —— 知趣·象限的命令行 coding agent

用法
  zhiqu                       在当前目录开一段会话
  zhiqu -p "帮我写个贪吃蛇"    只跑这一句，打印回答后退出
  zhiqu -c                    接着上一段会话
  zhiqu --resume [id]         挑一段会话接着做
  zhiqu --resume <id> --goal continue  接着原目标推进，保留验收标准和已核实的工具记录
  zhiqu --goal "目标"          goal 模式：一直做到目标达成并核对通过（配 -p 可以无人值守；退出码 0 达成 / 2 卡住 / 3 轮数用完）
  zhiqu exec "要做的事"        给脚本和 CI 用：stdout 只有结论，进度走 stderr，默认只读（要写给 --mode auto）
    --json                    stdout 是事件流，一行一个 JSON
    --output-schema <文件>    结论要符合这个 JSON Schema，不符合就让模型重写，还不行退出码 1
    --max-cost <元>           按用户级 price 记账，达到金额上限就停（退出码 4）
    --timeout <时长>          总时长上限，如 200ms / 30s / 10m / 1h（退出码 4）
    -o, --output <文件>       把结论也写进文件
    --ephemeral               不留会话
    --unsafe-full-access      仅用于一次性容器：开放完整 shell、关闭扩展名与命令白名单（默认关闭；必须和 --mode auto 一起用）
    zhiqu exec resume --last "接着做" / zhiqu exec resume <id> "接着做"（不继承上次的档位）
    提示也可以从管道来；参数和管道都有时，管道里的当材料附在后面
    退出码：0 成功，1 失败，2 用法不对，3 轮数用完，4 金额 / 超时上限，130 被中断
  zhiqu review [说明]          只读地审查改动，按 P0–P3 列出真问题（默认看没提交的；没有改动就不叫模型）
    --uncommitted / --base <分支> / --commit <提交>   看哪段（只能给一个）
    --json、--ephemeral 同 exec；-o <文件> 写 JSON（findings、summary、partial、skipped）
    退出码同 exec：有问题也是 0，脚本看 findings
  zhiqu login [--server URL]  登录（浏览器里确认，命令行不接触密码）
  zhiqu login --token zqp_…   用网页里签的个人访问令牌登录
  zhiqu update                更新到 npm 上的最新版（npm 全局装的才替你装；源码目录、npm link 的照实说怎么更新）
  zhiqu trust [--remove]      信任当前目录这个项目：用它的 .zhiqu/settings.json、mcp.json、skills、system.md（没信任过的一律不用）
  zhiqu logout | whoami | models | help | --version
  zhiqu model                  看现在走服务器网关还是直连；set / off 改直连（自己填完整 URL，不校验格式）
  zhiqu mcp                   当 MCP 服务器：让 Claude Code / Claude 桌面版 / Cursor 读写你的知识 Wiki 和任务（见 README）

选项
  --mode plan|ask|auto        档位：只读出计划 / 逐个确认 / 全自动（默认 ask，或 ~/.zhiqu/config.json 里的 mode）
  --model <id>                这次用哪个模型（zhiqu models 列出可用的）
  --effort <档位>             思考档位：instant / medium / high / extra / max（不说就听服务端的默认）
  --sandbox-network <网络>    shell 的系统沙箱能不能联网：on（默认）/ local（只能连本机）/ off（连本机也不行）
  --server <url>              服务器地址（默认 ${DEFAULT_SERVER}${isLoopbackUrl(DEFAULT_SERVER) ? '，即本机的桌面应用' : ''}；也可以设 ZHIQU_SERVER）
  --no-mcp                    这次不连 MCP 服务器
  --allow-broad-root          允许在家目录或根目录下运行

配置
  ~/.zhiqu/config.json        服务器、令牌、默认模型、默认档位
  <工作区>/.zhiqu/            settings.json、system.md、skills/、mcp.json、会话记录`;

const SLASH_HELP = slashHelp();

export async function main(argv) {
  const flags = parseArgs(argv);
  if (flags.version) { process.stdout.write(`${VERSION}\n`); return 0; }
  const cmd = flags._[0];
  if (flags.help || cmd === 'help') { process.stdout.write(`${HELP}\n`); return 0; }
  const cwd = process.cwd();
  if ((flags.maxCost != null || flags.timeout != null) && cmd !== 'exec') {
    process.stderr.write('zhiqu：--max-cost 和 --timeout 只能给 exec 使用\n');
    return 2;
  }
  if (flags.unsafeFullAccess && cmd !== 'exec') {
    process.stderr.write('zhiqu：--unsafe-full-access 只能给 exec 使用（仅用于一次性容器）\n');
    return 2;
  }
  if (cmd === 'exec') {
    const prepared = await prepareExec(flags);
    if (prepared.error) { process.stderr.write(`zhiqu exec：${prepared.error}\n`); return 2; }
    return runAgent(cwd, prepared.flags);
  }
  if (cmd === 'review') {
    const prepared = await prepareReview(flags, cwd);
    if (prepared.error) { process.stderr.write(`zhiqu review：${prepared.error}\n`); return prepared.code; }
    if (prepared.changes.nothing) return reportNothing(prepared.changes, flags);
    return runAgent(cwd, prepared.flags);
  }
  if (cmd === 'login') return login(cwd, flags);
  if (cmd === 'update') {
    const { selfUpdate } = await import('./selfupdate.js');
    return selfUpdate();
  }
  if (cmd === 'logout') {
    saveUserConfig({ token: null });
    process.stdout.write('已删除本机保存的令牌。要让它彻底失效，请在网页「设置 → 命令行」里撤销。\n');
    return 0;
  }
  if (cmd === 'whoami' || cmd === 'models') {
    const settings = resolveSettings(cwd, flags);
    for (const w of settings.warnings) process.stderr.write(`! ${w}\n`);
    const api = new Api({ server: settings.server, token: settings.token });
    if (cmd === 'whoami') {
      const me = await api.get('/api/harness/me');
      process.stdout.write(`${me.nickname || me.username}（${me.username}）· ${settings.server}\n`);
    } else {
      const { models } = await api.get('/api/harness/models');
      for (const m of models) process.stdout.write(`${m.isDefault ? '*' : ' '} ${m.id}  ${m.label}  ${m.modelName}${m.toolCalling ? '' : '  （不支持工具调用）'}\n`);
    }
    return 0;
  }
  if (cmd === 'model') {
    // 直连供应商（第一百二十九轮）：用户自己填完整 URL，不拼路径、不校验格式；配了就不用登录
    const settings = resolveSettings(cwd, flags);
    const cur = settings.direct;
    const sub = flags._[1];
    const mask = (k) => (k ? `${k.slice(0, 4)}…${k.slice(-2)}` : '（没设）');
    if (sub === 'off') {
      saveUserConfig({ direct: null });
      process.stdout.write('已关掉直连，回到服务器网关（下次运行 zhiqu 生效）。\n');
      return 0;
    }
    if (sub !== 'set') {
      if (cur) {
        process.stdout.write(`直连：${cur.model} → ${cur.url}\n`);
        process.stdout.write(`  协议 ${cur.protocol} · 密钥 ${mask(cur.key)} · 窗口 ${cur.contextWindow} · 最大输出 ${cur.maxTokens}\n`);
      } else {
        process.stdout.write(`现在走服务器网关：${settings.server}${settings.model ? ` · 模型 ${settings.model}` : ''}\n`);
      }
      process.stdout.write('改直连：zhiqu model set --url <完整地址> --name <模型名> [--key <密钥>] [--protocol openai|anthropic]\n关掉直连：zhiqu model off\n');
      return 0;
    }
    if (!flags.url || !flags.name) {
      process.stderr.write('用法：zhiqu model set --url <完整接口地址> --name <模型名> [--key <密钥>] [--protocol openai|anthropic] [--max-tokens N] [--context-window N]\n'
        + '  地址原样用，不校验格式（内网 http:// 也行）；不填 --key 就沿用原来那个。\n');
      return 2;
    }
    saveUserConfig({
      direct: {
        protocol: flags.protocol === 'anthropic' ? 'anthropic' : 'openai',
        url: flags.url,
        model: flags.name,
        key: flags.key != null ? flags.key : (cur ? cur.key : ''),
        maxTokens: Number(flags.maxTokens) > 0 ? Number(flags.maxTokens) : (cur ? cur.maxTokens : 8192),
        contextWindow: Number(flags.contextWindow) > 0 ? Number(flags.contextWindow) : (cur ? cur.contextWindow : 64_000),
      },
    });
    process.stdout.write(`已保存直连配置：${flags.name} → ${flags.url}\n`
      + '  下次运行 zhiqu 就不连服务器了（任务 / Wiki / 网页存档用不了）。密钥存在 ~/.zhiqu/config.json（600）。\n');
    return 0;
  }
  if (cmd === 'mcp') {
    // stdout 只走 MCP 协议：配置文件的警告、出错都写 stderr。按需加载 —— 平常跑命令行用不到它
    const settings = resolveSettings(cwd, flags);
    for (const w of settings.warnings) process.stderr.write(`! ${w}\n`);
    const { runMcpServer } = await import('./mcp-server.js');
    return runMcpServer({ api: new Api({ server: settings.server, token: settings.token }), loggedIn: Boolean(settings.token) });
  }
  if (cmd === 'trust') return trustCommand(cwd, flags);
  if (cmd) throw new Error(`不认识的命令：${cmd}（zhiqu help 查看用法）`);
  return runAgent(cwd, flags);
}

// ── 登录 ────────────────────────────────────────────────────────────────

function openBrowser(url) {
  const [bin, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(bin, args, { stdio: 'ignore', detached: true }).unref(); } catch { /* 打不开就让用户自己点 */ }
}

/**
 * 登录完看一次有没有新版本（用户要的，第一百二十六轮）：刚登录的人要一个准话，不看一天的缓存；
 * 问不到就不说（登录已经成了，不能因为这一步说失败），最多等 3 秒。
 */
async function noteUpdate(api, ui) {
  const message = await checkForUpdate(api, { force: true }).then((v) => updateMessage(v)).catch(() => null);
  if (message) ui.warn(message);
}

export async function login(cwd, flags, ui = new Ui()) {
  const settings = resolveSettings(cwd, flags);
  if (!flags.quietWarnings) for (const w of settings.warnings) ui.warn(w);
  const server = stripSlash(flags.server || settings.server);
  if (flags.token) {
    const api = new Api({ server, token: flags.token });
    const me = await api.get('/api/harness/me');
    saveUserConfig({ server, token: flags.token });
    ui.line(`✓ 已登录：${me.nickname || me.username} · ${server}`);
    await noteUpdate(api, ui);
    return 0;
  }
  const api = new Api({ server });
  const start = await api.post('/api/harness/device/start', { clientName: `命令行 · ${hostName()}` });
  const url = server + start.verifyPath;
  ui.line(`在浏览器里打开下面的地址，确认是你本人之后点「允许」：\n\n  ${ui.paint.bold(url)}\n\n设备码：${ui.paint.bold(start.userCode)}（${Math.round(start.expiresIn / 60)} 分钟内有效；也可以在网页「设置 → 命令行」里手动输入）`);
  if (!flags.noBrowser && process.stdout.isTTY) openBrowser(url);
  const deadline = monotonic() + start.expiresIn * 1000;
  while (monotonic() < deadline) {
    await new Promise((r) => setTimeout(r, Math.max(1, start.interval) * 1000));
    const r = await api.post('/api/harness/device/poll', { deviceCode: start.deviceCode });
    if (r.status === 'APPROVED') {
      saveUserConfig({ server, token: r.token });
      const me = await new Api({ server, token: r.token }).get('/api/harness/me');
      ui.line(`✓ 已登录：${me.nickname || me.username} · ${server}（令牌存在 ${path.join(userDir(), 'config.json')}，600 权限）`);
      await noteUpdate(api, ui);
      return 0;
    }
    if (r.status === 'DENIED') { ui.error('网页上拒绝了这次登录'); return 1; }
    if (r.status === 'EXPIRED') break;
  }
  ui.error('设备码过期了，请重新运行 zhiqu login');
  return 1;
}

// ── 启动 ────────────────────────────────────────────────────────────────

/** zhiqu trust [--remove]：信任记录只写用户级 ~/.zhiqu/trusted.json（第二百零八轮） */
function trustCommand(cwd, flags) {
  const root = path.resolve(cwd);
  if (flags.remove) {
    setTrusted(root, false);
    process.stdout.write(`不再信任 ${root}：之后不用它的项目配置。\n`);
    return 0;
  }
  const needed = projectTrustNeeded(root);
  const dir = setTrusted(root, true);
  process.stdout.write(`已信任 ${dir}${needed.length ? `：之后会用它的 ${needed.join('、')}` : '（这个项目里现在没有项目配置）'}。撤销：zhiqu trust --remove\n`);
  return 0;
}

/**
 * 交互式启动、项目里有要信任才用的配置、又没信任过：问一次（用户 2026-12-01 定的）。
 * 选是写进 ~/.zhiqu/trusted.json、重读配置；选否这一次按不信任跑。exec、-p、非终端不问（调用方不叫它）。
 */
export async function askTrust(root, ui) {
  if (isTrusted(root)) return false;
  const needed = projectTrustNeeded(root);
  if (!needed.length) return false;
  ui.line(`这个项目里有项目配置：${needed.join('、')}。它们能改档位、服务器地址、允许的命令，能在你的电脑上起 MCP 进程，能往系统提示里加指令。`);
  const pick = await ui.choose('信任这个项目、用它的配置吗？（克隆来的、不认识的仓库选否）', [
    { key: 'y', label: '信任（记在 ~/.zhiqu/trusted.json，以后不再问）' },
    { key: 'n', label: '这一次不用（按没信任跑）' },
  ], 'n');
  if (pick !== 'y') return false;
  setTrusted(root, true);
  return true;
}

function broadRoot(dir) {
  const d = path.resolve(dir);
  return d === path.parse(d).root || d === os.homedir();
}

async function pickModel(ctx, wanted) {
  const [{ models: remote, defaultModelId }, local] = await Promise.all([
    ctx.api.get('/api/harness/models', { timeoutMs: STARTUP_TIMEOUT_MS }),
    ctx.localModelsReady || Promise.resolve(ctx.localModels || []),
  ]);
  ctx.localModels = local;
  const models = [...remote, ...local];
  ctx.models = models;
  if (!models.length) throw new Error('这个账号还没有可用的模型：请先在网页「设置 → AI 模型」里配一个');
  let model = null;
  if (wanted != null && wanted !== 'default') {
    model = models.find((m) => String(m.id) === String(legacyModelId(wanted)));
    if (!model) ctx.ui.warn(`没有 id 为 ${wanted} 的模型，用默认模型`);
  }
  useModel(ctx, model || remote.find((m) => m.id === defaultModelId) || remote[0] || models[0]);
  if (!ctx.model.toolCalling) {
    ctx.ui.warn(`模型「${ctx.model.label}」不支持工具调用 —— 读写文件、跑命令都靠它。用 /model 换一个 OpenAI 兼容或 Anthropic 的模型`);
  }
}

/**
 * 换模型。本机网关的模型（local-gateway.js）请求从这台电脑直接发：给一个 DirectModel；服务器上的模型走网关（modelClient 为空）。
 * 配了 direct（整个不登录的直连）时照旧用它。子 agent 下次接活时跟着换（subagents.sendInput）。
 */
function useModel(ctx, model) {
  ctx.model = model;
  if (model && model.local) {
    const l = model.local;
    ctx.modelClient = new DirectModel({ protocol: l.protocol, url: l.url, key: l.key, model: l.model, efforts: l.efforts, authHeader: l.authHeader });
  } else {
    ctx.modelClient = ctx.settings && ctx.settings.direct ? new DirectModel(ctx.settings.direct) : null;
  }
}

function loadContext(ctx) {
  ctx.system = systemContent(ctx.root);
  const instructions = loadInstructions(ctx.root, userDir());
  ctx.instructions = instructions;
  ctx.instructionsText = instructionsBlock(instructions, ctx.root, userDir());
  ctx.skills = discoverSkills(ctx.root, userDir());
  ctx.skillsText = skillsBlock(ctx.skills);
}

function selectGoal(ctx, goal = null) {
  ctx.goal = goal;
  ctx.goalChangedFiles = new Set(goal?.files || []);
  ctx.changedFiles = new Set();
  ctx.goalSaidNote = null;
  ctx.evidenceRan = false;
  ctx.checkDeclined = false;
}

function startGoal(ctx, text) {
  const repeated = ctx.goal?.text === text.trim();
  selectGoal(ctx, newGoal(text));
  recordGoal(ctx);
  if (repeated) ctx.ui.note('· 相同文本已新建目标，不沿用上次的验收标准和工具记录。下次如需接续，请用 /goal continue。');
}

function continueGoal(ctx) {
  if (!ctx.goal) { ctx.ui.error('没有目标可以接着追'); return false; }
  const goal = ctx.goal;
  if (goal.status !== 'active') goal.verifyFailures = 0;
  goal.status = 'active';
  goal.pending = false;
  delete goal.verifiedAt;
  goal.blocker = '';
  selectGoal(ctx, goal);
  recordGoal(ctx);
  ctx.ui.note(`· 接续目标「${goal.text}」，沿用原目标的验收标准和仍有效的工具记录。`);
  return true;
}

export function openSession(ctx, flags) {
  if (flags.continue || flags.resume) {
    const id = typeof flags.resume === 'string' ? flags.resume : (ctx.store.last() || {}).id;
    if (!id) {
      ctx.ui.note('这个工作区还没有会话，开一段新的');
    } else {
      resumeInto(ctx, id);
      return;
    }
  }
  selectGoal(ctx);
  ctx.session = ctx.store.create({ model: ctx.model ? ctx.model.label : null });
  ctx.messages = [];
  ctx.todos = [];
  ctx.request = null;
  noteUnfinished(ctx);
}

/** 新开一段会话时跟人说一声：这个项目里上一段没做完（包括进程没正常退出）。模型那边开工时也会被告知（agent.js 的 inheritedCard）。 */
export function noteUnfinished(ctx) {
  if (ctx.exec) return;
  let last = null;
  try { [last] = otherSessions(ctx.store, ctx.session, ctx.root, 1); } catch { return; }
  if (!last || (last.status !== 'unfinished' && last.status !== 'crashed')) return;
  // 没正常结束：说出原因（第一百七十一轮，exitlog.js）；直接回车就接着那一段（原来用户把整段终端输出贴进来说「继续这个」）
  const why = last.status === 'crashed' ? `没正常结束：${exitReason(lastExit(ctx.store.file(last.id)))}` : '没做完';
  ctx.pendingResume = last.id;
  ctx.ui.note(`· 上一段会话「${last.title || '无标题'}」${why}`
    + `${last.todosLeft.length ? `，清单还剩 ${last.todosLeft.length} 项` : ''}：直接回车接着那一段（/resume 也行），或者直接说要做什么（它做到哪，新会话知道）`);
}

/**
 * 应用里的对话（第一百四十七轮，docs/app-resume-plan.md 第 3 步）：服务器上的、这个文件夹里还没有记录的，最多 20 个。
 * 直连（没有服务器）、断网、旧服务器没有这个接口：空的，不挡本地那一段。
 */
export async function appConversations(ctx) {
  if (!ctx.api || typeof ctx.api.get !== 'function') return [];
  const local = new Set(ctx.store.list().map((s) => s.id));
  try {
    const rows = await ctx.api.get('/api/harness/conversations', { timeoutMs: 10_000 });
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => r && typeof r.sessionId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(r.sessionId) && !local.has(r.sessionId))
      .slice(0, 20);
  } catch {
    return [];
  }
}

/**
 * 把一段应用里的对话接进这个文件夹（只有文字）：在这里开一份同 id 的会话记录，前面的问答（和服务器上的摘要）拍扁成「供参考」放进去，
 * 和桌面应用的本机代码助手走同一条路（handoff.js 的 openAppSession）。之后在这里说的每一轮存档回原来那个对话；
 * 之后在桌面应用里选这个文件夹接着说，接的也是这一份。
 * 这段对话在别的文件夹里有完整记录（本机的 ~/.zhiqu/app-sessions.json 记着）：先指路，问一句要不要仍在这里接文字版。
 */
export async function importConversation(ctx, row) {
  const { ui } = ctx;
  const sid = row.sessionId;
  const elsewhere = appFolders(path.join(userDir(), 'app-sessions.json'))[sid];
  if (elsewhere && typeof elsewhere.root === 'string' && path.resolve(elsewhere.root) !== path.resolve(ctx.root)
    && fs.existsSync(path.join(elsewhere.root, '.zhiqu', 'sessions', `${sid}.jsonl`))) {
    const shown = elsewhere.root.startsWith(os.homedir() + path.sep) ? `~/${path.relative(os.homedir(), elsewhere.root)}` : elsewhere.root;
    ui.note(`· 这段对话在 ${shown} 里有完整的记录（带工具调用）：cd 过去再 /resume，接上的是那一份`);
    const yes = await ui.ask('仍要在这里接一份只有文字的？[y/N] › ');
    if (!/^y(es)?$/i.test(String(yes || '').trim())) return false;
  }
  let data;
  try {
    data = await ctx.api.get(`/api/harness/conversations/${encodeURIComponent(String(row.id))}/messages`, { timeoutMs: 15_000 });
  } catch (e) {
    ui.error(`没取到这段对话：${e.message}`);
    return false;
  }
  const history = [];
  if (data && typeof data.summary === 'string' && data.summary.trim()) history.push({ role: 'user', content: `【前情摘要】\n${data.summary}` });
  for (const m of (data && Array.isArray(data.messages) ? data.messages : [])) {
    if (m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string') history.push({ id: m.id, role: m.role, content: m.content });
  }
  // 应用（同一台电脑上的桌面应用）可能正在这个文件夹里跑这段对话
  const lock = ctx.store.lockTurn(sid, 'cli');
  if (lock.busy) { ui.error(new TurnBusyError(lock.busy).message); return false; }
  try {
    openAppSession(ctx.root, sid, history);
  } finally {
    lock.release();
  }
  if (row.title) ctx.store.touch(sid, { title: String(row.title).slice(0, 40) });
  resumeInto(ctx, sid);
  const turns = history.filter((m) => m.role === 'user' && m.id != null).length;
  ui.note(`· 从应用接过来「${row.title || '无标题'}」：前面 ${turns} 句问答${history.length && history[0].id == null ? '和一段摘要' : ''}，只有文字，没有工具记录`);
  return true;
}

/** 把加进来的目录记进会话（下一段接着做时还在）。 */
function saveExtraRoots(ctx) {
  if (!ctx.store || !ctx.session || !ctx.session.id) return;
  ctx.store.touch(ctx.session.id, { extraRoots: ctx.local.extraRoots() });
}

/** 会话里记着的那些目录，重新加进来（/add-dir 加的，续接时还在）。 */
function applyExtraRoots(ctx, roots) {
  for (const r of roots || []) {
    const added = ctx.local.addRoot(r.dir, { writable: Boolean(r.writable) });
    if (added.error && !/已经加过|已经在工作区/.test(added.error)) ctx.ui.warn(`· 加进来的目录用不了了：${added.error}`);
  }
}

export function resumeInto(ctx, id) {
  if (ctx.agents) ctx.agents.forget();   // 上一段会话的子 agent 不跟过来
  const loaded = ctx.store.load(id);
  ctx.session = loaded.meta;
  ctx.messages = loaded.messages;
  if (loaded.mode && MODES.includes(loaded.mode)) ctx.mode = loaded.mode;
  selectGoal(ctx, loaded.goal);
  ctx.todos = loaded.todos || [];
  applyExtraRoots(ctx, loaded.meta && loaded.meta.extraRoots);
  const said = ctx.store.transcript(id);
  // 用户最后一次自己说的话：对话压缩过的话它不在 messages 里了，但仍要置顶（见 agent.js requestBlock）
  const last = said.filter((e) => e.kind === 'message' && e.message.role === 'user' && !e.origin
    && typeof e.message.content === 'string' && !generatedOrigin(e.message.content)).at(-1);
  ctx.request = last ? { text: last.message.content } : null;
  if (ctx.goal && ctx.goal.status === 'active') ctx.ui.note(`· 这段会话有一个还没完成的目标：${ctx.goal.text}（/goal continue 接着追）`);
  const left = unfinished(ctx.todos);
  if (left.length) ctx.ui.note(`· 任务清单还有 ${left.length} 项没做完：${left.map((t) => t.content).join('；')}`);
  ctx.store.touch(id);
  if (!ctx.exec) replayTranscript(ctx.ui, said, { verbose: ctx.verbose, fullLog: path.relative(ctx.root, ctx.store.file(id)) });
  ctx.ui.note(`· 接着「${loaded.meta.title || '（无标题）'}」这段会话（${loaded.messages.length} 条记录${loaded.broken ? `，${loaded.broken} 行坏了已跳过` : ''}）`);
  // 应用里那段对话显示同一个数（第二百六十九轮）：刚接上就报一次
  pushContextUsage(ctx, archivedContextUsage(ctx));
}

/**
 * 底部状态行（第二百七十四轮）：档位、模型、上下文占用，一直贴在输入框下面
 * （Claude Code 那样的 footer）。每 1 秒算一次 —— 上下文占用要扫一遍历史，太频繁会白费力气。
 */
let footerCache = { at: 0, text: '' };
function footerText(ctx) {
  const now = Date.now();
  if (now - footerCache.at < 1000) return footerCache.text;
  // 照 Claude 的状态行排：模型 · 思考档位 · 档位，最后才是上下文占用（第三百零一轮）
  const bits = [];
  if (ctx.model && ctx.model.label) bits.push(`模型 ${ctx.model.label}`);
  if (ctx.effort) bits.push(ctx.effort);
  bits.push(`档位 ${ctx.mode}`);
  try {
    const usage = contextUsageOf(ctx);
    bits.push(`上下文 ${fmtPercent(usage.used, usage.window)}`);
  } catch { /* 算不出来就不显示这一项，不挡别的 */ }
  footerCache = { at: now, text: bits.join(' · ') };
  return footerCache.text;
}

function banner(ctx) {
  const { ui } = ctx;
  const bits = [];
  const n = ctx.instructions.files.length;
  if (n) bits.push(`已加载 ${n} 份说明（${ctx.instructions.files.map((f) => displayPath(f.file, ctx.root, userDir())).join('、')}）`);
  if (ctx.skills.length) bits.push(`${ctx.skills.length} 个 skill`);
  // 档位和模型不再写进欢迎框：它们常驻在底部状态行上，比开场一闪而过管用
  ui.setFooterProvider(() => footerText(ctx));
  ui.showBanner(() => bannerLines({
    cols: ui.cols(), version: VERSION,
    endpoint: ctx.settings.direct ? `直连 ${ctx.settings.direct.url}` : ctx.settings.server,
    folder: path.basename(ctx.root), folderPath: ctx.root,
    goal: ctx.goal && ctx.goal.status === 'active' ? ctx.goal.text : '',
    meta: bits.join(' · '), paint: ui.paint,
  }));
  if (!ctx.model.contextWindowTokens) ui.note(`· ${windowLine(ctx.model)}`);
  const followed = followedSummary(ctx.localModels);
  if (followed) ui.note(`· ${followed}`);
  if (ctx.system.notice) ui.note(`· ${ctx.system.notice}`);
}

async function startMcp(ctx, flags) {
  if (flags.noMcp) return;
  const mcp = new McpManager({ root: ctx.root, userDir: userDir() });
  ctx.mcp = mcp;
  await mcp.start();
  for (const e of mcp.errors) ctx.ui.warn(e);
  for (const s of mcp.status()) {
    if (s.status === 'ready') ctx.ui.note(`· MCP ${s.name}：${s.tools.length} 个工具`);
    else ctx.ui.warn(`MCP ${s.name} 没连上：${s.error}`);
  }
}

async function runAgent(cwd, flags) {
  // exec：stdout 留给结论，进度全走 stderr；stdin 已经读过了，也没有人能回答确认
  const noInput = new PassThrough();
  if (flags.exec) noInput.end();
  const ui = flags.exec ? new Ui({ input: noInput, output: process.stderr, interactive: false }) : new Ui({ commands: SLASH_COMMANDS, composer: true });
  const root = path.resolve(cwd);
  if (broadRoot(root) && !flags.allowBroadRoot) {
    ui.error(`不在 ${root} 下运行：这里是家目录或根目录，工作区会大到把不相干的东西都卷进来。请 cd 到项目目录（确实要的话加 --allow-broad-root）`);
    return 1;
  }
  let settings = resolveSettings(root, flags);
  // 项目信任（第二百零八轮）：交互式才问；问过信任了，重读一遍（档位、服务器、命令白名单换成项目的），不再报「没信任过」
  if (!flags.exec && !flags.print && ui.interactive && process.stdin.isTTY && await askTrust(root, ui)) settings = resolveSettings(root, flags);
  // 配置上的问题（坏掉的配置文件、项目设置里的令牌）一开头就说 —— 原来只在交互横幅的末尾说，-p 单发时一句都不说；
  // 而 config.json 坏了的话下一句就是「还没登录」，不先说清原因，用户只会去重新登录
  for (const w of settings.warnings) ui.warn(w);
  for (const w of terminalWarnings({ interactive: ui.interactive })) ui.warn(w);
  const modeFlag = flags.mode ? normalizeMode(flags.mode) : null;
  if (flags.mode && !modeFlag) throw new Error(`--mode 只接受 plan / ask / auto，收到 ${flags.mode}`);
  if (flags.sandboxNetwork && !normalizeSandboxNetwork(flags.sandboxNetwork)) throw new Error(`--sandbox-network 只接受 ${SANDBOX_NETWORKS.join(' / ')}，收到 ${flags.sandboxNetwork}`);
  if (flags.effort && !normalizeEffort(flags.effort)) throw new Error(`--effort 只接受 ${EFFORTS.join(' / ')}，收到 ${flags.effort}`);
  if (!settings.token && !settings.direct) {
    if (!process.stdin.isTTY || flags.print) {
      ui.error('还没登录：先运行 zhiqu login（或者设置环境变量 ZHIQU_TOKEN）');
      return 1;
    }
    ui.line('还没登录，先登录一下。');
    if (await login(root, { ...flags, quietWarnings: true }, ui) !== 0) return 1;
    Object.assign(settings, resolveSettings(root, flags));
  }
  // 直连（第一百二十九轮）：配了 direct 就不连服务器 —— api 是 null，存档、远程工具、用量都跟着关掉
  const api = settings.direct ? null : new Api({ server: settings.server, token: settings.token, onRetry: retryNoter((text) => ui.note(text)) });
  // 连的是本机 47615、它却没在跑：Mac 上的桌面应用不再带后端，说清楚、给出换到网站的命令（见 desktop.js）
  if (api && await ensureLocalServer({ api, server: settings.server, ui, source: settings.serverSource }) === 'failed') return 1;
  const ctx = {
    ui, api, root, settings, mode: modeFlag || settings.mode, effort: settings.effort, maxRounds: settings.maxRounds, verbose: settings.showThinking,
    // 直连供应商：agent 那一层有它就走它，没有就走 api（见 agent.callModelOnce）
    modelClient: settings.direct ? new DirectModel(settings.direct) : null,
    local: new LocalTools({ root, extensions: settings.extensions, commands: settings.allowedCommands, execTimeoutMs: settings.execTimeoutMs,
      sandbox: flags.exec && flags.unsafeFullAccess ? { kind: 'direct-container' } : detectSandbox(),
      allowAllExtensions: Boolean(flags.exec && flags.unsafeFullAccess),
      sandboxNetwork: settings.sandboxNetwork, sandboxSockets: settings.sandboxSockets }),
    snapshots: new WorkspaceSnapshots(root),
    exec: Boolean(flags.exec), execReadOnly: Boolean(flags.execReadOnly), archiveDisabled: Boolean(flags.ephemeral) || Boolean(settings.direct),
    decide: !flags.exec && ui.interactive ? (questions, opts) => ui.decide(questions, opts) : null,
    store: flags.ephemeral ? null : new SessionStore(root), allow: { write: false, run: false, delete: false, tasks: false, mcp: new Set() },
    usage: { prompt: 0, completion: 0, cached: 0 }, changedFiles: new Set(),
    // 子 agent（第一百二十三轮）：~/.zhiqu/config.json 的 agents 是 false 时关掉
    agents: settings.agents.enabled ? new SubAgents({ runTurn, limits: settings.agents }) : null,
    hooks: collectHooks({ root, trusted: isTrusted(root), user: loadUserConfig() }),
  };
  if (ui.interactive && (ctx.local.jobs || ctx.agents)) {
    ui.watchTasks(() => [
      ...(ctx.local.jobs ? ctx.local.jobs.runningViews() : []),
      ...(ctx.agents ? ctx.agents.runningViews() : []),
    ]);
  }
  if (flags.maxCost != null) {
    ctx.modelGuard = () => {
      const cost = usageCost(ctx.usage, flags.price);
      if (cost + 1e-12 < flags.maxCost) return;
      throw new ExecLimitError(`本次 exec 已记账花费约 ¥${cost.toFixed(6)}，达到 --max-cost ¥${flags.maxCost} 上限，已停止`, 'max_cost');
    };
  }
  // 存到网站上的那一份按一步一条记（第一百二十八轮）：和网页代码模式同一种形状，网页上一步一行、点开看输出 / diff。
  // 终端的显示不受影响（stepLog 只是旁边记一笔）；同一步先 running 后收尾，按 id 留最后那条
  if (!ctx.archiveDisabled) {
    ctx.archiveSteps = [];
    ctx.stepLog = new StepLog((step) => archiveStep(ctx, step));
  }
  if (!ctx.local.sandbox) {
    ui.note(`· ${process.platform === 'linux' ? '没有可用的 bubblewrap（装上 bwrap 才有）' : '这台机器没有可用的系统沙箱'}：没有 shell 工具，跑命令退回白名单。`);
  } else if (ctx.local.sandbox.kind === 'direct-container') {
    ui.note('· 一次性容器模式（--unsafe-full-access）：完整 shell，已关闭扩展名与命令白名单。');
  }
  if (settings.direct) {
    ctx.model = {
      id: null, label: settings.direct.model, modelName: settings.direct.model, toolCalling: true,
      effectiveContextWindow: settings.direct.contextWindow || 64_000,
    };
    ctx.models = [ctx.model];
    ctx.remoteTools = [];
    ui.note(`· 直连模型：${settings.direct.model} → ${settings.direct.url}（不经服务器；任务 / Wiki / 网页存档用不了）`);
  } else {
    // 跟随 Claude Code / Codex 的模型配置（CC Switch、AIS Switch 写的，或者手配的）：和下面几个请求一起查，3 秒拿不到就当没有
    ctx.localModelsReady = followedModels();
    try {
      // 三个请求互不依赖，一起发（原来一个等一个，服务器远的时候启动慢一倍多）
      // 启动时的这几个平常几十毫秒就回：等 15 秒还没回就是服务器卡住了，再等一次就说（原来每个等 30 秒、重来两次）
      const [, , remote] = await Promise.all([
        api.get('/api/harness/me', { timeoutMs: STARTUP_TIMEOUT_MS }),
        pickModel(ctx, flags.model ?? settings.model),
        // 连不上服务器时下一行会报，这里就不再叠一句（原来同一个「连不上」报两遍）
        api.get('/api/harness/tools', { timeoutMs: STARTUP_TIMEOUT_MS }).catch((e) => { if (e.status) ui.warn(`远程工具（Wiki / 计划 / 记忆）拿不到：${e.message}`); return []; }),
      ]);
      ctx.remoteTools = remote;
      // 开工时带上长期记忆（第一百四十三轮；用户定的「自动带上」，开关在网页「设置 → AI 模型」）。拿不到不挡开工：
      // 老服务器没有这个接口（404）、网络抖一下，都只是这一段没有，模型照旧能用 read_memory 查
      ctx.userMemory = await api.get('/api/harness/memory/brief', { timeoutMs: STARTUP_TIMEOUT_MS }).catch(() => null);
    } catch (e) {
      if (e instanceof ApiError && e.auth) { ui.error(e.message); return 1; }
      throw e;
    }
  }
  loadContext(ctx);
  if (flags.ephemeral) {
    ctx.session = { id: `ephemeral-${process.pid}` };
    ctx.messages = [];
    ctx.todos = [];
    ctx.request = null;
  } else {
    if (flags.exec && (flags.continue || flags.resume)) {
      // 接不上就说接不上，不悄悄开一段新的：脚本以为接着上次，模型什么都不记得
      const known = ctx.store.list();
      const found = flags.continue ? ctx.store.last() : known.find((s) => s.id === flags.resume);
      if (!found) { ui.error(flags.continue ? '这个工作区还没有会话，没有可以接着的。' : `没有 ${flags.resume} 这段会话。`); return 1; }
    }
    openSession(ctx, flags);
  }
  // 进程没正常结束时记下原因（第一百七十一轮，exitlog.js）：异常、终端被关、被结束
  const uninstallExit = installExitRecorder(ctx);
  // resume 不继承上次的档位：exec 默认只读，交互模式没给 --mode 时才接着上次的
  if (modeFlag) ctx.mode = modeFlag;
  if ((flags.continue || flags.resume) && flags.goal === 'continue') {
    if (!continueGoal(ctx)) { uninstallExit(); ui.close(); return 2; }
  } else if (flags.goal) {
    startGoal(ctx, flags.goal);
  }
  const updateCheck = checkForUpdate(api).catch(() => ({ level: 'none' }));

  if (flags.exec) {
    await startMcp(ctx, flags);
    const code = flags.review ? await reviewShot(ctx, flags) : await execShot(ctx, flags);
    await flushArchive(ctx);
    ctx.mcp && ctx.mcp.close();
    ui.close();
    uninstallExit();
    return code;
  }

  if (flags.print != null || (flags.goal && !process.stdin.isTTY)) {
    await startMcp(ctx, flags);
    const code = flags.goal ? await goalShot(ctx) : await oneShot(ctx, flags.print);
    await flushArchive(ctx);
    ctx.mcp && ctx.mcp.close();
    ui.close();
    uninstallExit();
    return code;
  }

  banner(ctx);
  // 全局安装才在后台装新版本；装好了右下角绿字，这一轮继续用已经载入的代码。
  // 装不上、或者这一份不是 npm 全局装的，才退回原来那句「运行 zhiqu update」。
  const download = startBackgroundUpdate().catch(() => null);
  download.then((notice) => {
    if (notice && ctx.ui && !ctx.ui.closed) ctx.ui.setUpdateNotice(notice);
  });
  // MCP 在后台连：用户打第一句话的这段时间里它就连好了；第一轮开始前再等它（见 turn）
  ctx.mcpReady = startMcp(ctx, flags).catch((e) => ui.warn(`MCP 启动失败：${e.message}`));
  const verdict = await Promise.race([updateCheck, new Promise((r) => setTimeout(() => r(null), 1500).unref())]);
  if (verdict && verdict.level === 'required') ui.warn(updateMessage(verdict));
  else if (verdict && verdict.level === 'available') {
    download.then((notice) => { if (!notice && ctx.ui && !ctx.ui.closed) ui.warn(updateMessage(verdict)); });
  }
  const onUnhandled = (e) => ui.error(`内部错误（会话没有受影响）：${e && e.message ? e.message : e}`);
  process.on('unhandledRejection', onUnhandled);
  const code = await repl(ctx, flags);
  process.off('unhandledRejection', onUnhandled);
  await flushArchive(ctx);
  ctx.mcp && ctx.mcp.close();
  ui.close();
  uninstallExit();
  return code;
}

/** 无人值守地追一个目标（--goal 配 -p，或者输入不是终端）。退出码：0 达成、2 卡住、3 轮数用完、1 出错 / 被打断。 */
async function goalShot(ctx) {
  const controller = new AbortController();
  ctx.ui.onInterrupt = () => controller.abort();
  process.once('SIGINT', () => controller.abort());
  try {
    const outcome = await runGoal(ctx, { signal: controller.signal, onTurn: (text, result) => { turnNote(ctx, result); archiveTurn(ctx, text, result); } });
    return { achieved: 0, blocked: 2, exhausted: 3 }[outcome] ?? 1;
  } catch (e) {
    ctx.ui.error(e.message);
    return 1;
  }
}

async function oneShot(ctx, prompt) {
  const controller = new AbortController();
  ctx.ui.onInterrupt = () => controller.abort();
  process.once('SIGINT', () => controller.abort());
  try {
    const result = await runTurn(ctx, prompt, { signal: controller.signal });
    archiveTurn(ctx, prompt, result);
    return 0;
  } catch (e) {
    ctx.ui.error(e.message);
    return 1;
  }
}

// ── 交互循环 ────────────────────────────────────────────────────────────

async function readInput(ui) {
  // 干活时排队的消息：这一轮结束后按顺序发出，并把它作为「› 消息」留在记录里 —— 回头看得出这是用户说的
  const queued = ui.interactive ? ui.takeQueued() : undefined;
  if (queued !== undefined) {
    ui.line(`${ui.paint.bold('›')} ${briefInput(queued)}`);   // 粘贴的一大段只留一行摘要
    return queued;
  }
  let text = ui.composer ? await ui.askComposer() : await ui.ask(`${ui.paint.bold('›')} `);
  if (text == null) return null;
  while (text.endsWith('\\')) {
    const more = await ui.ask('  ');
    if (more == null) break;
    text = `${text.slice(0, -1)}\n${more}`;
  }
  return text;
}

/** 打断之后这么久之内的 Ctrl+C 算同一次「停下」，不算「退出」。 */
export const STOP_GRACE_MS = 800;

/**
 * 交互时的 Ctrl+C（第十三轮真终端暴力测试定的）：
 * - 干活时：停下这一轮；正在问的确认一并作废（按不同意算）—— 否则问题还挂着，下一句话被当成回答吃掉；
 *   排队的消息放回输入框、不发 —— 否则停下之后它们接着被发出去，又干起来了。
 *   已经在停了（命令还在收尾）再按，不再每下打一行「已中断」。
 * - 刚停下的那一小会儿（STOP_GRACE_MS）：不算数。想让它停下的人会连按好几下，原来第三下就把程序退了。
 * - 空闲时：按一下提示，两秒内再按一下退出。
 */
export function interruptHandler(ui, running, clock = Date.now) {
  let lastAbort = -Infinity;
  let lastHint = -Infinity;
  return () => {
    const controller = running();
    if (controller) {
      if (controller.signal.aborted) return;
      ui.cancelQuestion();
      controller.abort();
      ui.reclaimSteers();   // 补了还没读到的：和排队的一起放回输入框，不发
      ui.unqueue();
      lastAbort = clock();
      ui.line(ui.paint.yellow('\n（已中断）'));
      return;
    }
    const now = clock();
    if (now - lastAbort < STOP_GRACE_MS) return;
    if (now - lastHint < 2000) { ui.close(); return; }
    lastHint = now;
    ui.line(ui.paint.dim('\n（再按一次 Esc 或 Ctrl+C 退出，或者输入 /exit）'));
  };
}

async function repl(ctx, flags = {}) {
  const { ui } = ctx;
  let running = null;
  ui.onInterrupt = interruptHandler(ui, () => running);
  ui.onTodos = () => {
    const todos = ctx.todos || [];
    if (!todos.length) { ui.note('这段会话还没有清单（模型做三步以上的活时会自己列）。'); return; }
    for (const line of todoLines(todos, ui.paint)) ui.note(line);
  };
  if (flags.goal) {
    await pursue(ctx, (c) => { running = c; });
    running = null;
  }
  for (;;) {
    // 收起上一轮的活动区、空一行、画出下一个提示符 —— 一帧写完。turn / pursue 结束时不自己收：
    // 分开写的话，「收起」和「画提示符」之间那一刻输入框不见（2026-09-27 真终端实录里每轮结尾一次）
    const input = await ui.frame(() => {
      ui.endLive();
      ui.line();
      return readInput(ui);
    });
    if (input == null) break;
    const text = input.trim();
    // 开工前直接回车：接着启动时说的那一段没做完的会话（noteUnfinished 记的）
    if (!text && ctx.pendingResume && !ctx.messages.length) {
      const id = ctx.pendingResume;
      ctx.pendingResume = null;
      resumeInto(ctx, id);
      continue;
    }
    if (!text) continue;
    ctx.pendingResume = null;
    if (text.startsWith('!')) { await runDirectCommand(ctx, text.slice(1).trim()); continue; }
    if (text.startsWith('/')) {
      const r = await slash(ctx, text);
      if (r === 'exit') break;
      if (typeof r === 'object' && r && r.turn) {
        await turn(ctx, r.turn, (c) => { running = c; });
        running = null;
      }
      if (typeof r === 'object' && r && r.review) {
        await reviewTurn(ctx, r.review, (c) => { running = c; });
        running = null;
      }
      if (r === 'goal') {
        await pursue(ctx, (c) => { running = c; });
        running = null;
      }
      continue;
    }
    await turn(ctx, text, (c) => { running = c; });
    running = null;
  }
  return 0;
}

/** 第一轮要等 MCP 服务器起来（工具表里要有它们）；等的时候状态行说在等什么，输入框照常在。 */
async function mcpStarted(ctx) {
  if (!ctx.mcpReady) return;
  ctx.ui.status.set(ctx.ui.paint.dim('… 等 MCP 服务器启动'));
  try {
    await ctx.mcpReady;
  } finally {
    ctx.mcpReady = null;
    ctx.ui.status.clear();
  }
}

function bindRunningInput(ctx, inbox) {
  ctx.ui.steerTo = (t) => inbox.push(t);
  ctx.onSteer = (items) => ctx.ui.steerDelivered(items);
  ctx.ui.onLiveSlash = (text) => {
    slash(ctx, text).catch((e) => ctx.ui.error(e.message || String(e)));
  };
  // Shift+Tab 循环档位（Claude Code 那样）：plan → ask → auto → plan
  ctx.ui.onCycleMode = () => {
    const next = MODES[(Math.max(0, MODES.indexOf(ctx.mode)) + 1) % MODES.length];
    applyMode(ctx, next);
  };
  // 「@」引用文件（Claude Code 那样）：弹文件清单，选中的插回输入行
  ctx.ui.onMention = async () => {
    const files = mentionFiles(ctx);
    if (!files.length) { ctx.ui.note('这个工作区里没有可以引用的文件'); ctx.ui.insertMention('@'); return; }
    const picked = await ctx.ui.pick({ title: '引用哪个文件？（选中后插到输入行）', filterable: true, items: files.map((f) => ({ label: f, value: f })) });
    ctx.ui.insertMention(picked ? `@${picked}` : '@');
  };
}

function unbindRunningInput(ctx, inbox) {
  if (inbox) inbox.close();
  ctx.onSteer = null;
  if (!ctx.ui) return;
  ctx.ui.onLiveSlash = null;
  ctx.ui.reclaimSteers();
}

async function pursue(ctx, setRunning) {
  const controller = new AbortController();
  setRunning(controller);
  // 目标和普通一轮一样能中途补充：回车进当前这一轮，Tab 排到目标的下一轮（runGoal 开头取走）。
  // /mode 不等目标停，马上换档。
  const inbox = new Inbox();
  bindRunningInput(ctx, inbox);
  ctx.ui.beginLive();      // 干活时输入框一直在（见 ui.js）—— 等 MCP 启动的那一段也在
  await mcpStarted(ctx);
  try {
    await runGoal(ctx, { signal: controller.signal, inbox, onTurn: (text, result) => { turnNote(ctx, result); archiveTurn(ctx, text, result); } });
  } catch (e) {
    if (controller.signal.aborted || (e && e.name === 'AbortError')) {
      ctx.ui.note('（已停下；/goal continue 接着追）');
      return;
    }
    ctx.ui.error(e.message);
  } finally {
    unbindRunningInput(ctx, inbox);
  }
}

export async function turn(ctx, text, setRunning) {
  const controller = new AbortController();
  setRunning(controller);
  // 干活中途补充（第一百五十一轮）：这一轮的收件箱在这里建好交给循环 —— 等 MCP 启动那会儿打的字也能补进来。
  // 回车 = 补充给这一轮、Tab = 排到下一轮（ui.js）；模型读到时 onSteer 在输出里留一行；收尾没读到的放回排队最前面，成为下一句
  const inbox = new Inbox();
  bindRunningInput(ctx, inbox);
  ctx.ui.beginLive();      // 干活时输入框一直在（见 ui.js）—— 等 MCP 启动的那一段也在
  try {
    await mcpStarted(ctx);
    const result = await runTurn(ctx, text, { signal: controller.signal, inbox });
    if (controller.signal.aborted) return;
    if (result.changedFiles.length) ctx.ui.note(`· 这一轮改动的文件：${result.changedFiles.join('、')}`);
    ctx.changedFiles = new Set();
    turnNote(ctx, result);
    archiveTurn(ctx, text, result);   // 后台发，不挡下一句话
  } catch (e) {
    if (controller.signal.aborted || (e && e.name === 'AbortError')) return;
    ctx.ui.error(e.message);
    if (e instanceof ApiError && e.auth) ctx.ui.note('（令牌失效了：退出后运行 zhiqu login）');
  } finally {
    unbindRunningInput(ctx, inbox);
  }
}

/** /review：能被 Ctrl+C 打断，干活时输入框一直在，和普通的一轮一样 */
async function reviewTurn(ctx, spec, setRunning) {
  const controller = new AbortController();
  setRunning(controller);
  ctx.ui.beginLive();
  await mcpStarted(ctx);
  try {
    await reviewInSession(ctx, spec, { signal: controller.signal });
  } catch (e) {
    if (controller.signal.aborted || (e && e.name === 'AbortError')) return;
    ctx.ui.error(e.message);
    if (e instanceof ApiError && e.auth) ctx.ui.note('（令牌失效了：退出后运行 zhiqu login）');
  }
}

/** 一轮结束：安静模式下读 / 搜没有留成行，说一句个数。 */
function turnNote(ctx, result) {
  const note = !ctx.verbose && result ? statsNote(result.stats) : '';
  if (note) ctx.ui.note(note);
  // 这一句的输入、命中多少、压缩和清理了几次（第一百四十轮）：命中率塌了、压缩成了风暴，当场看得见
  const used = result ? usageNote(result) : '';
  if (used && (result.usage.reported || result.compactions || result.clears)) ctx.ui.note(used);
}

function canPick(ui) { return ui && ui.interactive === true && typeof ui.pick === 'function'; }

/**
 * 「!命令」：直接跑，不经过模型（Claude Code 那样）。
 * 没有系统沙箱就不开这条 —— 那台机器上跑命令只剩白名单，模型那边守着同样的规矩，
 * 这里直接跑等于把白名单绕过去。
 */
export async function runDirectCommand(ctx, command) {
  const { ui } = ctx;
  if (!command) { ui.note('! 后面要写命令'); return; }
  if (!ctx.local || !ctx.local.sandbox) {
    ui.error('这台机器没有系统沙箱，! 直跑命令不开（要跑命令请让模型来，它守着白名单和沙箱）');
    return;
  }
  const prep = ctx.local.prepareShell({ command });
  if (prep.error) { ui.error(prep.error); return; }
  const policy = ctx.local.shellPolicy || (ctx.mode === 'plan' ? READ_ONLY : WORKSPACE_WRITE);
  ui.step(`运行 ${command}`);
  const r = await ctx.local.commitShell(prep, { policy });
  if (r && r.content) ui.write(r.content.endsWith('\n') ? r.content : `${r.content}\n`);
  else if (r && r.summary) ui.line(r.summary);
}

/** 能被「@」引用的文件：工作区里的普通文件，跳过隐藏目录和 node_modules，也跳过读不了的文件类型。 */
function mentionFiles(ctx) {
  const root = ctx.local && ctx.local.root;
  if (!root) return [];
  const out = [];
  const walk = (dir, rel, depth) => {
    if (out.length >= 300 || depth > 6) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= 300) return;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(path.join(dir, e.name), r, depth + 1); continue; }
      const guard = ctx.local.guard;
      if (guard && !guard.extensionAllowed(r)) continue;
      out.push(r);
    }
  };
  walk(root, '', 0);
  return out.sort();
}

function applyMode(ctx, mode) {
  setMode(ctx, mode);
  ctx.allow.write = false;
  ctx.allow.run = false;
  ctx.ui.line(`档位：${MODE_LABEL[mode]}`);
}

async function chooseModel(ctx) {
  const { ui } = ctx;
  let models = Array.isArray(ctx.models) ? ctx.models : [], defaultModelId = ctx.model && ctx.model.id;
  const direct = Boolean(ctx.settings && ctx.settings.direct);
  if (!direct) {
    try {
      // 服务器上的和跟随 Claude Code / Codex 的一起列（每次重查：在 CC Switch 里换了供应商，这里马上看得到）
      const [data, local] = await Promise.all([
        ctx.api.get('/api/harness/models', { timeoutMs: STARTUP_TIMEOUT_MS }),
        followedModels(),
      ]);
      if (!data || !Array.isArray(data.models) || (!data.models.length && !local.length)) throw new Error('这个账号还没有可用的模型');
      ctx.localModels = local;
      models = [...data.models, ...local]; defaultModelId = data.defaultModelId;
    } catch (e) { ui.error(`模型清单没取到：${e.message}`); return; }
  } else models = [ctx.model];
  if (!models.length) { ui.line('没有可选模型。'); return; }
  let initial = models.findIndex((m) => ctx.model && String(m.id) === String(ctx.model.id));
  if (initial < 0) initial = Math.max(0, models.findIndex((m) => m.id === defaultModelId));
  let effort = Math.max(0, EFFORTS.indexOf(normalizeEffort(ctx.effort) || 'instant'));
  const picked = await ui.pick({
    title: direct ? '思考强度（直连模型在本地配置中修改）' : '选择模型与思考强度',
    selected: initial,
    items: models.map((m) => ({ label: m.label, value: m, current: ctx.model && m.id === ctx.model.id,
      description: `${m.local ? m.local.via : `服务器 · ${m.modelName || ''}`}${m.toolCalling === false ? ' · 不支持工具调用' : ''}`, muted: direct })),
    detail: () => `思考强度：${EFFORTS.map((name, i) => i === effort ? `[${name}]` : name).join('  ')}`,
    horizontal: (delta) => { effort = (effort + delta + EFFORTS.length) % EFFORTS.length; },
  });
  if (picked == null) return;
  ctx.models = models;
  useModel(ctx, picked);
  ctx.effort = EFFORTS[effort];
  saveUserConfig({ effort: ctx.effort });
  ui.line(`模型：${picked.label}\n思考强度：${ctx.effort}`);
  if (picked.toolCalling === false) ui.warn('这个模型不支持工具调用，读写文件和跑命令会受影响');
}

export async function slash(ctx, text) {
  const { ui } = ctx;
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(' ').trim();
  // 直连模式下这两条要改本地配置，不走服务器（第一百二十九轮）
  if (ctx.settings && ctx.settings.direct) {
    const local = {
      '/model': '直连模式：模型名在 ~/.zhiqu/config.json 的 direct.model 里改（或者重跑一次 zhiqu model）',
      '/window': '直连模式：上下文窗口在 ~/.zhiqu/config.json 的 direct.contextWindow 里改',
    }[cmd];
    if (local && !(cmd === '/model' && !arg)) { ui.note(local); return null; }
  }
  switch (cmd) {
    case '/exit': case '/quit': return 'exit';
    case '/help': ui.line(SLASH_HELP); return null;
    case '/goal': {
      if (!arg) {
        if (!ctx.goal) { ui.line('没有目标。/goal <目标> 设一个：它会一直做到目标达成并核对通过'); return null; }
        const achieved = ctx.goal.verifiedAt ? '已达成' : '旧记录标为达成，无法确认核对结果。可用 /goal continue 重新核对';
        const st = { active: '进行中', achieved, blocked: '卡住了' }[ctx.goal.status];
        ui.line(`🎯 ${ctx.goal.text}\n状态：${st} · 已推进 ${ctx.goal.turns} 轮${ctx.goal.blocker ? `\n卡在：${ctx.goal.blocker}` : ''}${ctx.goal.evidence ? `\n证据：${ctx.goal.evidence}` : ''}`);
        return null;
      }
      if (arg === 'clear') { selectGoal(ctx); recordGoal(ctx); ui.line('已放下目标'); return null; }
      if (arg === 'continue') return continueGoal(ctx) ? 'goal' : null;
      startGoal(ctx, arg);
      ui.line(ui.paint.bold(`🎯 目标：${ctx.goal.text}`));
      if (ctx.mode !== 'auto') ui.note(`（现在是 ${ctx.mode} 档：写文件、跑命令还会逐个问你。想让它自己一路做完，/mode auto）`);
      return 'goal';
    }
    case '/mode': {
      if (!arg) {
        if (canPick(ui)) {
          const picked = await ui.pick({ title: '选择档位', selected: Math.max(0, MODES.indexOf(ctx.mode)),
            items: MODES.map((m) => ({ label: `${m} = ${MODE_LABEL[m]}`, value: m, current: m === ctx.mode })) });
          if (picked) applyMode(ctx, picked);
        } else ui.line(`当前档位：${MODE_LABEL[ctx.mode]}\n可选：${MODES.map((m) => `${m} = ${MODE_LABEL[m]}`).join('；')}`);
        return null;
      }
      const m = normalizeMode(arg);
      if (!m) { ui.error('只有 plan / ask / auto 三档（read / write / exec 也认）'); return null; }
      applyMode(ctx, m);
      return null;
    }
    case '/ps': {
      const jobs = ctx.local.jobs ? ctx.local.jobs.list() : [];
      if (!jobs.length) { ui.line('后台没有命令。'); return null; }
      for (const j of jobs) {
        const secs = Math.round(j.millis / 1000);
        ui.line(`${j.id}  ${j.running ? `在跑（${secs} 秒）` : j.stopped ? '已停止' : `已结束，退出码 ${j.exitCode}`}  ${j.command}`);
      }
      return null;
    }
    case '/agents': {
      if (!ctx.agents) { ui.line('子 agent 关着（~/.zhiqu/config.json 里 agents 是 false）。'); return null; }
      if (arg) {
        const a = ctx.agents.get(arg);
        ui.line(a ? ctx.agents.report(a) : `没有 ${arg} 这个子 agent（/agents 看有哪些）。`);
        return null;
      }
      const list = ctx.agents.list();
      if (!list.length) { ui.line('这段会话还没有派过子 agent。'); return null; }
      if (canPick(ui)) {
        const picked = await ui.pick({ title: '选择子 agent（Enter 看结论）',
          items: list.map((a) => ({ label: ctx.agents.row(a), value: a })) });
        if (picked) ui.line(ctx.agents.report(picked));
        return null;
      }
      for (const a of list) ui.line(ctx.agents.row(a));
      ui.line(ui.paint.dim('/agents <编号> 看它的结论'));
      return null;
    }
    case '/stop': {
      if (!arg) {
        if (canPick(ui)) {
          const jobs = ctx.local.jobs.running();
          if (!jobs.length) { ui.line('后台没有在跑的命令。'); return null; }
          const picked = await ui.pick({ title: '停止哪个后台任务？', items: [
            ...jobs.map((j) => ({ label: j.id, description: j.command, value: j.id })),
            { label: '全部停止', value: 'all', muted: true },
          ] });
          if (picked == null) return null;
          const yes = await ui.ask(`确定停止${picked === 'all' ? '全部后台任务' : ` ${picked}`}？[y/N] › `);
          if (/^y(es)?$/i.test(String(yes || '').trim())) return slash(ctx, `/stop ${picked}`);
          return null;
        }
        ui.line('要停哪个：/stop <id>，或者 /stop all（/ps 看有哪些）。'); return null;
      }
      const running = ctx.local.jobs.running().map((j) => j.id);
      for (const id of arg === 'all' ? running : [arg]) {
        const r = await ctx.local.stopJob({ id });
        ui.line(r.error || `已停止 ${id}`);
      }
      if (arg === 'all' && !running.length) ui.line('后台没有在跑的命令。');
      return null;
    }
    case '/effort': {
      if (!arg) {
        if (canPick(ui)) await chooseModel(ctx);
        else ui.line(`思考档位：${ctx.effort || '跟服务端的默认'}\n可选：${EFFORTS.join(' / ')}（instant 不思考，往后越想越久、越费 token）`);
        return null;
      }
      const e = normalizeEffort(arg);
      if (!e) { ui.error(`思考档位只有 ${EFFORTS.join(' / ')}`); return null; }
      ctx.effort = e;
      saveUserConfig({ effort: e });
      ui.line(`思考档位：${e}`);
      return null;
    }
    case '/model': {
      if (!arg) {
        if (canPick(ui)) await chooseModel(ctx);
        else {
          for (const m of ctx.models) ui.line(`${m.id === ctx.model.id ? '*' : ' '} ${m.id}  ${m.label}  ${ui.paint.dim(m.modelName)}${m.toolCalling ? '' : ui.paint.yellow('  不支持工具调用')}`);
          ui.note('/model <id> 切换（只对这次会话有效）；/model default 回到默认');
        }
        return null;
      }
      await pickModel(ctx, arg);
      ui.line(`模型：${ctx.model.label}`);
      return null;
    }
    case '/clear': case '/new':
      if (ctx.agents) await ctx.agents.reset();   // 换一段会话：上一段的子 agent 不跟过来
      selectGoal(ctx);
      ctx.session = ctx.store.create({ model: ctx.model.label });
      ctx.messages = [];
      ctx.todos = [];
      ctx.request = null;
      ui.line('已开一段新会话');
      return null;
    case '/undo': {
      const r = ctx.snapshots ? ctx.snapshots.undo() : { error: '这里没有文件快照' };
      if (r.error) { ui.error(r.error); return null; }
      ctx.changedFiles = new Set();
      if (ctx.local && ctx.local.known) ctx.local.known.clear();
      ui.line(`已回到上一轮开始前的快照 ${r.commit.slice(0, 8)}（只恢复文件，会话记录保留；没进快照的忽略文件不动）`);
      return null;
    }
    case '/rewind': {
      if (!ctx.store || !ctx.session || !ctx.session.id) { ui.error('这段会话还没开，没法退回'); return null; }
      const turns = ctx.store.userTurns(ctx.session.id);
      if (!turns.length) { ui.line('还没有可以退回的话'); return null; }
      let turn = null;
      if (/^\d+$/.test(arg)) {
        turn = turns.find((t) => t.n === Number(arg));
        if (!turn) { ui.error(`没有第 ${arg} 句`); return null; }
      } else if (canPick(ui)) {
        turn = await ui.pick({
          title: '退回到哪一句之前？',
          items: turns.map((t) => ({ label: `${t.n}. ${t.text || '（空）'}`, value: t, description: t.snapshotAt == null ? '没有文件快照' : '文件也会回到当时' })),
        });
        if (!turn) return null;
      } else {
        for (const t of turns) ui.line(`${t.n}. ${t.text || '（空）'}`);
        const picked = await ui.ask('退回到哪一句之前？输入编号（回车取消）› ');
        const n = Number(String(picked || '').trim());
        turn = turns.find((t) => t.n === n);
        if (!turn) return null;
      }
      ctx.store.cutTo(ctx.session.id, turn.keepBytes);
      if (turn.snapshotAt != null && ctx.snapshots) {
        const r = ctx.snapshots.restore(turn.snapshotAt);
        if (r.error) ui.warn(r.error);
        else if (r.commit) ui.line(`文件回到这一句开工时的快照 ${r.commit.slice(0, 8)}`);
      } else ui.note('这一句没有文件快照，只把对话退回去了');
      try {
        const loaded = ctx.store.load(ctx.session.id);
        ctx.messages = loaded.messages;
        ctx.todos = loaded.todos || [];
        selectGoal(ctx, loaded.goal);
        if (loaded.mode && MODES.includes(loaded.mode)) ctx.mode = loaded.mode;
        ctx.store.touch(ctx.session.id, { messages: ctx.messages.length });
      } catch (e) {
        ui.warn(`对话截断了，但读不回来：${e.message}`);
      }
      ctx.changedFiles = new Set();
      if (ctx.local && ctx.local.known) ctx.local.known.clear();
      ui.line(`已退到这句之前：${turn.text || '（空）'}`);
      return null;
    }
    case '/resume': case '/sessions': {
      // 两段（第一百四十七轮）：这个文件夹里的会话记录（带工具调用）；服务器上应用里的对话、这里还没有记录的（只有文字）
      const shown = ctx.store.list().filter((s) => s.id !== ctx.session.id).slice(0, 20);
      const here = shown.find((s) => s.id === arg);
      if (here) { resumeInto(ctx, here.id); return null; }
      if (arg && /^\d+$/.test(arg) && Number(arg) >= 1 && Number(arg) <= shown.length) { resumeInto(ctx, shown[Number(arg) - 1].id); return null; }
      const remote = await appConversations(ctx);
      if (arg) {
        const n = Number(arg);
        const row = /^\d+$/.test(arg) ? remote[n - shown.length - 1] : remote.find((r) => r.sessionId === arg);
        if (!row) { ui.error(`没有 ${arg} 这段会话`); return null; }
        await importConversation(ctx, row);
        return null;
      }
      if (!shown.length && !remote.length) { ui.line('这个工作区没有别的会话，应用里也没有可以接的对话'); return null; }
      if (canPick(ui)) {
        const picked = await ui.pick({ title: '选择要接着做的会话', items: [
          ...shown.map((s) => ({ label: s.title || '（无标题）', value: { kind: 'local', row: s },
            description: `${s.via === 'app' ? '应用记录' : '本地'} · ${localTime(s.updatedAt)} · ${s.messages || 0} 条` })),
          ...remote.map((r) => ({ label: r.title || '（无标题）', value: { kind: 'remote', row: r },
            description: `应用 · 只有文字${r.updatedAt ? ` · ${localTime(r.updatedAt)}` : ''}`, muted: true })),
        ] });
        if (!picked) return null;
        if (picked.kind === 'local') resumeInto(ctx, picked.row.id);
        else await importConversation(ctx, picked.row);
        return null;
      }
      shown.forEach((s, i) => ui.line(`${String(i + 1).padStart(2)}. ${s.via === 'app' ? ui.paint.dim('[应用] ') : ''}${s.title || '（无标题）'}  ${ui.paint.dim(`${localTime(s.updatedAt)} · ${s.messages || 0} 条`)}`));
      if (remote.length) {
        ui.line(ui.paint.dim('应用里的对话（这个文件夹里没有记录：接过来只有文字，没有工具记录）'));
        remote.forEach((r, i) => ui.line(`${String(shown.length + i + 1).padStart(2)}. ${r.title || '（无标题）'}${r.fromCli ? ui.paint.dim('  命令行来的') : ''}  ${ui.paint.dim(r.updatedAt ? localTime(r.updatedAt) : '')}`));
      }
      const pick = await ui.ask('接着哪一段？输入编号（回车取消）› ');
      const n = Number((pick || '').trim());
      if (n >= 1 && n <= shown.length) resumeInto(ctx, shown[n - 1].id);
      else if (n > shown.length && n <= shown.length + remote.length) await importConversation(ctx, remote[n - shown.length - 1]);
      return null;
    }
    case '/compact':
      try { await compactNow(ctx, undefined, { manual: true }); } catch (e) { ui.error(e.message); }
      return null;
    case '/init':
      return { turn: initPrompt(fs.existsSync(path.join(ctx.root, 'ZHIQU.md'))) };
    case '/review': {
      const words = parseReviewWords(rest.filter(Boolean));
      const spec = words.error ? words : reviewSpec(words);
      if (spec.error) { ui.error(spec.error); return null; }
      return { review: spec };
    }
    case '/config': {
      // Claude Code 的 /config：改一项设置。这里不重做一遍设置界面，
      // 而是挑一项就跳到管它的那条命令（/mode、/model…），免得两处各写一份规则。
      const items = [
        { label: `档位：${ctx.mode}`, value: '/mode', description: 'plan / ask / auto' },
        { label: `模型：${ctx.model ? ctx.model.label : '（没选）'}`, value: '/model', description: '换模型，顺便调思考强度' },
        { label: `思考：${ctx.effort || '跟服务端的默认'}`, value: '/effort', description: 'instant / medium / high / extra / max' },
        { label: `上下文窗口：${ctx.model && ctx.model.contextWindowTokens ? ctx.model.contextWindowTokens : '按默认 64K'}`, value: '/window', description: '比如 1m' },
        { label: `显示思考：${ctx.verbose ? '开' : '关'}`, value: '/verbose', description: '把思考过程也显示出来' },
      ];
      if (!canPick(ui)) { for (const it of items) ui.line(`${it.label}  ${ui.paint.dim(it.description)}`); return null; }
      const picked = await ui.pick({ title: '改哪一项？', items });
      if (picked) return slash(ctx, picked.value);
      return null;
    }
    case '/permissions': {
      const rows = [];
      rows.push(['档位', `${ctx.mode} = ${MODE_LABEL[ctx.mode]}`]);
      rows.push(['项目信任', isTrusted(ctx.root) ? '已信任（项目里的 settings.json / mcp.json / skills 都认）' : '没信任（项目里的配置和 skill 都不认）']);
      rows.push(['沙箱', ctx.local && ctx.local.sandbox ? `${ctx.local.sandbox.kind}（有系统沙箱）` : '没有系统沙箱（退回白名单命令，没有 shell）']);
      rows.push(['联网', (ctx.local && ctx.local.sandboxNetwork) || '（默认开）']);
      const cmds = (ctx.local && ctx.local.commands) || [];
      rows.push(['允许的命令', cmds.length ? cmds.join('、') : '（白名单由工具层定）']);
      rows.push(['写文件', ctx.mode === 'plan' ? '只读' : ctx.mode === 'ask' ? '逐个问' : '不问，直接写']);
      const w = Math.max(...rows.map(([k]) => k.length)) + 2;
      for (const [k, v] of rows) ui.line(`${k}${' '.repeat(Math.max(0, w - k.length))}${v}`);
      ui.note(ui.paint.dim('/mode 换档 · ~/.zhiqu/config.json 里改服务器、模型、联网档位'));
      return null;
    }
    case '/diff': {
      const spec = reviewSpec({ uncommitted: true });
      if (spec.error) { ui.error(spec.error); return null; }
      const changes = await collectChanges({ root: ctx.local.root, sandbox: ctx.local.sandbox, target: spec.target });
      if (changes.aborted) return null;
      if (changes.error) { ui.error(changes.error); return null; }
      if (changes.nothing) { ui.line('没有改动。'); return null; }
      const names = [...changes.files.map((f) => f.path), ...changes.untracked];
      ui.line(`改了 ${names.length} 个文件（${changes.label || '没提交的改动'}）：`);
      for (const n of names.slice(0, 40)) ui.line(`  ${n}`);
      if (names.length > 40) ui.line(ui.paint.dim(`  …还有 ${names.length - 40} 个`));
      if (changes.diff && changes.diff.trim()) ui.diff(changes.diff.split('\n'), 200);
      else if (changes.stat) ui.note(changes.stat);
      return null;
    }
    case '/todos': {
      const todos = ctx.todos || [];
      if (!todos.length) { ui.line('这段会话还没有清单（模型做三步以上的活时会自己列）。'); return null; }
      for (const line of todoLines(todos, ui.paint)) ui.line(line);
      return null;
    }
    case '/fork': case '/branch': {
      // 复制一段会话：同样的历史、新的会话号 —— 从这一刻分叉出一条，原来的不动
      const from = ctx.session && ctx.session.id;
      if (!from || !ctx.store) { ui.error('这段会话还没开，没法复制'); return null; }
      const label = arg || (cmd === '/branch' ? '分支' : '副本');
      const raw = [];
      try { eachLine(ctx.store.file(from), (line) => raw.push(line)); } catch (e) { ui.error(`读不出这段会话的记录：${e.message}`); return null; }
      const title = `${(ctx.session && ctx.session.title) || '会话'}（${label}）`;
      const created = ctx.store.create({ model: ctx.model.label, title });
      const id = created.id;
      for (const line of raw) { try { ctx.store.append(id, JSON.parse(line)); } catch { /* 坏的一行跳过 */ } }
      const loaded = ctx.store.load(id);
      selectGoal(ctx, loaded.goal);
      ctx.session = loaded.meta || created;
      ctx.messages = loaded.messages || [];
      // 这段会话里的图存在 sessions/<id>/blobs/：一并复制过去，不然分叉出来的那段图是空的
      try {
        const fromBlobs = ctx.store.blobDir(from);
        if (fs.existsSync(fromBlobs)) fs.cpSync(fromBlobs, ctx.store.blobDir(id), { recursive: true });
      } catch { /* 图复制不了不是致命的 */ }
      ctx.pendingResume = null;
      ui.line(`已经复制成新会话 ${id}（${label}）—— 原来的还在，/resume 能回去`);
      return null;
    }
    case '/loop': {
      if (arg === 'stop' || arg === 'off' || arg === '关') {
        if (ctx.loopTimer) { clearInterval(ctx.loopTimer); ctx.loopTimer = null; ui.line('不循环了'); }
        else ui.line('本来就没有在循环');
        return null;
      }
      const m = /^(\d+(?:\.\d+)?)\s*(?:分钟|分|min|m)?\s+(.+)$/.exec(arg);
      if (!m) { ui.line('用法：/loop <分钟> <要重复做的事>（/loop stop 停掉）'); return null; }
      const minutes = Number(m[1]);
      const prompt = m[2];
      if (ctx.loopTimer) clearInterval(ctx.loopTimer);
      ctx.loopTimer = setInterval(() => { ctx.ui.enqueue(prompt); }, Math.max(1, minutes) * 60_000);
      if (ctx.loopTimer.unref) ctx.loopTimer.unref();
      ui.line(`每隔 ${minutes} 分钟把「${prompt}」再发一次（/loop stop 停掉）`);
      return null;
    }
    case '/batch': {
      if (arg === 'clean' || arg === '清理') {
        const dir = path.join(ctx.root, '.zhiqu', 'batch');
        let dirs = [];
        try { dirs = fs.readdirSync(dir).map((d) => path.join(dir, d)); } catch { /* 没有这一批 */ }
        const removed = removeWorktrees(ctx.root, dirs);
        ui.line(removed.length ? `收掉了 ${removed.length} 个 worktree（分支还在，合并的人自己决定）` : '没有要收的 worktree');
        return null;
      }
      if (!arg) { ui.line('用法：/batch <要做的事>（/batch clean 收掉上一批的 worktree）'); return null; }
      if (!ctx.agents) { ui.error('子 agent 关着（~/.zhiqu/config.json 里 agents 是 false）：/batch 要靠它并行做事'); return null; }
      const repo = repoCheck(ctx.root);
      if (!repo.ok) { ui.error(repo.error); return null; }
      ui.status.set(ui.paint.dim('… 正在把这件事拆成几件'));
      let units;
      try { units = await planBatch(ctx, arg); }
      catch (e) { ui.status.clear(); ui.error(`拆解失败：${e.message}`); return null; }
      ui.status.clear();
      if (!units || !units.length) { ui.error('没拆出来（模型没给出可用的 JSON 数组）—— 换个说法再试，或者自己一件件做'); return null; }
      // 同时能跑几个是配置里的上限（agents.maxConcurrent）：超出的那些派不出去，别悄悄吞掉
      const cap = Math.max(1, Number(ctx.agents.limits && ctx.agents.limits.maxConcurrent) || 3);
      if (units.length > cap) {
        units = units.slice(0, cap);
        ui.note(`同时最多跑 ${cap} 个子 agent（~/.zhiqu/config.json 里 agents.maxConcurrent），所以只做前 ${cap} 件；想多几件就把那个数调大（最多 6）`);
      }
      ui.line(`拆成 ${units.length} 件：`);
      units.forEach((u, i) => ui.line(`  ${i + 1}. ${u.title}`));
      const yes = await ui.ask('按这个计划开始做吗？每一件一个 worktree、一个子 agent。[y/N] › ');
      if (!/^y(es)?$/i.test(String(yes || '').trim())) { ui.line('没做。'); return null; }
      const made = [];
      // 「一句话最多派 N 个」是给模型那一轮定的额度；/batch 是用户自己下的令，不算在那一轮里
      if (ctx.agents.turnSpawned !== undefined) ctx.agents.turnSpawned = 0;
      for (const [i, u] of units.entries()) {
        let wt;
        try { wt = addWorktree(ctx.root, u.title, i); }
        catch (e) { ui.error(`第 ${i + 1} 件的 worktree 没建起来：${e.message}`); continue; }
        made.push({ ...wt, unit: u });
        const r = ctx.agents.spawn(unitContext(ctx, wt.dir), { role: 'worker', task: u.task });
        if (r && r.error) ui.error(`第 ${i + 1} 件派不出去：${r.error}`);
      }
      ui.line(`派出去 ${made.length} 件，每件在自己的 worktree 里：`);
      for (const m of made) ui.line(`  ${m.unit.title}  →  ${m.dir}  （分支 ${m.branch}）`);
      ui.note('做完之后用 /agents 看它们的结论；合并的时候自己 git merge 那些分支（/batch clean 收掉 worktree）');
      return null;
    }
    case '/add-dir': {
      // 加一个目录进来：能读能搜；--write 才让它写；--rm 去掉
      const flags = arg.split(/\s+/).filter(Boolean);
      const write = flags.includes('--write');
      const rm = flags.includes('--rm');
      const target = flags.filter((f) => f !== '--write' && f !== '--rm').join(' ');
      if (!target) {
        const roots = ctx.local.extraRoots();
        if (!roots.length) { ui.line('还没有加别的目录。/add-dir <路径>：加进来能读能搜（加 --write 才让它写；/add-dir --rm <路径> 去掉）'); return null; }
        ui.line('加进来的目录：');
        for (const r of roots) ui.line(`  ${r.dir}  ${r.writable ? '可读可写' : '只读'}`);
        return null;
      }
      const dir = target.startsWith('~') ? path.join(os.homedir(), target.slice(1)) : target;
      if (rm) {
        const gone = ctx.local.removeRoot(dir);
        if (gone.error) { ui.error(gone.error); return null; }
        saveExtraRoots(ctx);
        ui.line(`去掉了 ${gone.dir}`);
        return null;
      }
      const added = ctx.local.addRoot(dir, { writable: write });
      if (added.error) { ui.error(added.error); return null; }
      saveExtraRoots(ctx);
      ui.line(`加进来了：${added.dir}（${added.writable ? '可读可写' : '只读'}）`);
      ui.note(added.writable
        ? '模型现在能读它、也能往里写。它自己的 .git / .zhiqu 一样不许碰。'
        : '模型现在能读它、能搜它。往里写要再加一次 --write（那是往工作区外面写，你自己掂量）。');
      return null;
    }
    case '/status': {
      // Claude Code 的 /status：现在是什么配置，一眼看清
      const rows = [];
      rows.push([`版本`, `zhiqu ${VERSION}`]);
      rows.push([`服务器`, ctx.settings.direct ? `直连 ${ctx.settings.direct.url}` : ctx.settings.server]);
      if (!ctx.settings.direct && ctx.api) {
        try {
          const me = await ctx.api.get('/api/harness/me');
          const who = me && (me.username || me.email || me.name || me.id);
          rows.push([`账号`, who ? String(who) : '（这个接口没给用户名）']);
        } catch { rows.push([`账号`, '（没取到）']); }
      }
      rows.push([`模型`, ctx.model ? `${ctx.model.label}${ctx.model.modelName && ctx.model.modelName !== ctx.model.label ? ` (${ctx.model.modelName})` : ''}` : '（没选）']);
      rows.push([`档位`, `${ctx.mode} = ${MODE_LABEL[ctx.mode]}`]);
      rows.push([`思考`, ctx.effort || '跟服务端的默认']);
      rows.push([`工作区`, ctx.root]);
      rows.push([`会话`, ctx.session && ctx.session.id ? ctx.session.id : '（还没开）']);
      if (ctx.goal && ctx.goal.status === 'active') rows.push([`目标`, ctx.goal.text]);
      rows.push([`说明文件`, ctx.instructions && ctx.instructions.files.length ? `${ctx.instructions.files.length} 份` : '0 份']);
      rows.push([`skill`, ctx.skills && ctx.skills.length ? `${ctx.skills.length} 个` : '0 个']);
      const w = Math.max(...rows.map(([k]) => k.length)) + 2;
      for (const [k, v] of rows) ui.line(`${k}${''.padEnd(w - k.length)}${v}`);
      return null;
    }
    case '/skills': {
      const label = { builtin: '内置', user: '用户', project: '项目' };
      if (!ctx.skills.length) { ui.line('没有 skill。把 SKILL.md 放进 .zhiqu/skills/<名字>/（项目级）或 ~/.zhiqu/skills/<名字>/（用户级）'); return null; }
      for (const s of ctx.skills) ui.line(`${s.name}  ${ui.paint.dim(`（${label[s.source] || s.source}）`)} ${s.description}`);
      return null;
    }
    case '/mcp': {
      const status = ctx.mcp ? ctx.mcp.status() : [];
      if (!status.length) { ui.line('没有配置 MCP 服务器。配置写在 .zhiqu/mcp.json（或 ~/.zhiqu/mcp.json）的 mcpServers 里'); return null; }
      for (const s of status) {
        ui.line(`${s.name}（${s.transport}，${s.source === 'project' ? '项目' : '用户'}）：${s.status === 'ready' ? `${s.tools.length} 个工具` : `没连上 —— ${s.error}`}`);
        if (s.tools.length) ui.note(`    ${s.tools.join('、')}`);
      }
      return null;
    }
    case '/system': {
      if (arg === 'reset') { const f = resetSystemContent(); ctx.system = systemContent(ctx.root); ui.line(`已把 ${f} 换成内置版本`); return null; }
      if (arg === 'diff') { ui.diff(hunks(ctx.system.text, BUILTIN_SYSTEM_PROMPT, 2)); return null; }
      ui.line(`正在用的系统内容：${ctx.system.file}（${ctx.system.source === 'project' ? '工作区' : '用户级'}）\n/system diff 看它和内置版本的差别，/system reset 换回内置版本`);
      return null;
    }
    case '/window': {
      try {
        ui.line(await setWindow(ctx, arg));
      } catch (e) {
        ui.error(`没设成：${e.message}`);
      }
      return null;
    }
    case '/verbose': {
      ctx.verbose = !ctx.verbose;
      saveUserConfig({ showThinking: ctx.verbose });
      ui.line(ctx.verbose ? '显示思考过程：模型的每一段分析、每一次读文件都打印出来（再输一次 /verbose 关掉）'
        : '隐藏思考过程：只显示结论和改了什么，思考时状态行是一个动的小图案（再输一次 /verbose 打开）');
      return null;
    }
    case '/memory': {
      const mem = projectMemory(ctx);
      if (!mem) { ui.line('这里没有项目笔记。'); return null; }
      const words = arg ? arg.split(/\s+/) : [];
      const label = { map: '地图', convention: '约定', pitfall: '坑', decision: '定过的事', command: '命令' };
      const picker = (title) => ui.pick({ title, items: mem.list().map((n) => ({ label: `[${label[n.type] || n.type}] ${n.title}`,
        description: n.body.replace(/\s+/g, ' ').slice(0, 80), value: n })) });
      if (words[0] === 'rm' || words[0] === 'delete') {
        let which = words.slice(1).join(' ');
        if (!which && canPick(ui)) {
          if (!mem.list().length) { ui.line('这个项目里还没有笔记。'); return null; }
          const picked = await picker('选择要删除的项目笔记');
          if (!picked) return null;
          const yes = await ui.ask(`确定删除「${picked.title}」？[y/N] › `);
          if (!/^y(es)?$/i.test(String(yes || '').trim())) return null;
          which = picked.file;
        }
        const r = mem.remove(which);
        if (r.error) ui.error(r.error); else ui.line(`已删除「${r.removed.title}」`);
        return null;
      }
      const notes = mem.list();
      if (!notes.length) { ui.line('这个项目里还没有笔记。模型觉得值得以后每次开工都知道的事会自己记；也可以直接叫它「记进项目笔记」。'); return null; }
      if (canPick(ui)) {
        const picked = await picker('选择项目笔记（Enter 看全文）');
        if (picked) ui.line(termSafe(`[${label[picked.type] || picked.type}] ${picked.title}\n${picked.body}\n${picked.file}`));
        return null;
      }
      notes.forEach((n, i) => ui.line(`${String(i + 1).padStart(2)}. [${label[n.type] || n.type}] ${n.title}  ${ui.paint.dim(`${n.verified || n.created} · ${n.file}`)}\n    ${n.body.replace(/\s+/g, ' ').slice(0, 160)}`));
      ui.note(`· 文件在 ${path.relative(ctx.root, mem.dir)}/，可以直接改；/memory rm <编号> 删一条。新记的下一段会话起生效`);
      return null;
    }
    case '/state': {
      const work = workOf(ctx);
      if (work.isEmpty()) ui.line('这段会话还没有记下什么。');
      else { const md = ui.markdown(); md.feed(`${work.card()}\n`); md.finish(); }
      return null;
    }
    case '/context': case '/cost': case '/usage': {
      // 上下文占用（第二百六十五轮）：先弹一个框 —— 一个长条矩形，填了多少就是上下文占了多少，下面逐类说明。
      // 画的是「现在背着多少」（contextUsageOf），不是 ctx.usage.prompt（那是整段会话累计的输入）。
      const context = contextUsageOf(ctx);
      ui.write(`${contextBarLines(context, { cols: ui.cols(), color: ui.color }).join('\n')}\n`);
      if (!context.windowKnown) ui.note('· 这个模型没填上下文窗口，按默认算的；它实际更大的话用 /window 设，比如 /window 1m');
      for (const note of contextNotes(context, { serverBudget: ctx.serverBudget })) ui.note(note);
      ui.line(`这次会话：输入约 ${ctx.usage.prompt} token${cacheNote(ctx.usage.prompt, ctx.usage.cached)}，输出约 ${ctx.usage.completion} token`);
      // 应用里那段对话显示同一个数（第二百六十九轮）：本地记录里的工具调用、结果、图片，服务器上数不到
      pushContextUsage(ctx, context);
      if (!ctx.api) { ui.note('（直连模式：用量只在本地算，服务器上没有记录）'); return null; }
      try {
        const u = await ctx.api.get('/api/harness/usage');
        ui.line(`今天（命令行）：${u.today.calls} 次调用，输入 ${u.today.promptTokens}${cacheNote(u.today.promptTokens, u.today.cachedTokens)}、输出 ${u.today.completionTokens} token`);
      } catch (e) { ui.note(`（服务器上的用量拿不到：${e.message}）`); }
      return null;
    }
    default:
      ui.error(`不认识的命令 ${cmd}，/help 查看`);
      return null;
  }
}

/** 记录里存的是 UTC（ISO）；给人看的换成本地时间。 */
export function localTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export { loadUserConfig };
