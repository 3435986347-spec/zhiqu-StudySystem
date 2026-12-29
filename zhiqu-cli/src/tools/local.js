// 本地七个工具：list_files / read_file / search / write_file / edit_file / delete_file / run_command。全部在用户电脑上执行。
//
// 写入分两步（prepare → commit）：中间是权限这一关（ask 档要给用户看 diff、问 y/n）。commit 时再比一次磁盘，
// 确认期间文件被改过就不写 —— 用户在编辑器里的改动不能被一个旧草稿覆盖。
//
// 「没读过不许改」：改一个已存在的文件之前，这段会话里必须读过它、且读过之后它没被别人改过（记着内容指纹）。
// 整份重写还要求读的是全文 —— 只读了前 2000 行就整份重写，会把没读到的部分冲掉。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import vm from 'node:vm';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WorkspaceGuard, Reason, describe, within, DEFAULT_EXTENSIONS, DEFAULT_MAX_FILE_BYTES } from './guard.js';
import { autorunReason } from '../autorun.js';
import { cropPng, findChrome, forContext, isWebKitHelper, normalizeActions, pageErrorCount, portsFromJobs, previewAddress, PreviewSession, screenshotPage } from './preview.js';
import { checkLocalCommand, describeRefusal, LOCAL_DEFAULT_COMMANDS, ExecRefusal, gitLaunch } from './execrules.js';
import { planLaunch, resolveOnPath, runProcess } from './exec.js';
import { browserInSandbox, describeBoundary, looksBlocked, plainLaunch, sandboxedLaunch, WORKSPACE_WRITE } from './sandbox.js';
import { describeJob, MAX_WAIT_SECONDS, ShellJobs, START_WAIT_MS } from './jobs.js';
import { applyEdit, describeEditError, lenientNote } from './edit.js';
import { applyHunks, describePatchError, parsePatch } from './patch.js';
import { syntaxProblem } from './syntax.js';
import { compileGlob, isIgnored, rulesAt, rulesIn } from './globs.js';
import { searchWithRipgrep } from './rg-search.js';
import { stat as diffStat } from '../render/diff.js';
import { formatBytes } from '../render/term.js';
import { monotonic } from '../clock.js';

export const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'target', 'build', 'dist', 'out', '.idea', '.vscode',
  '__pycache__', '.venv', 'venv', '.gradle', '.next', '.nuxt', 'coverage', '.zhiqu', '.svn', '.hg']);
const MAX_ENTRIES = 500;
const READ_MAX_LINES = 2000;
const READ_MAX_CHARS = 100_000;
// 一次搜索最多看这么多个文件、最多花这么久（第十八轮：原来 3000 个 —— 五万个文件的项目里只搜了开头几十个目录就停，
// 「0 处」而要找的那个在后面；node_modules、build 这类本来就跳过）
const SEARCH_MAX_FILES = 100000;
const SEARCH_TIME_BUDGET_MS = 5000;
const GLOB_MAX = 200;
const SEARCH_MAX_HITS = 80;
const SEARCH_MAX_LINE_CHARS = 400;
const SEARCH_CONTEXT_MAX_LINES = 240;   // 带上下文时整体最多这么多行（第二百零四轮）
/** 搜索时单个文件最多流式扫这么大；再大的跳过并说出来（同步扫，太大会让命令行卡住） */
const SEARCH_STREAM_MAX_BYTES = 512 * 1024 * 1024;
const CHUNK_BYTES = 1 << 20;

/**
 * 写临时文件的兄弟路径：随机名 + fs 的 wx（O_EXCL）打开。
 * 第三百零一轮 F22/F61：原来用 `<目标>.zhiqu-tmp-<pid>`，沙箱里的 shell 能拿到宿主 pid 先建同名软链，
 * 宿主随后 fs.writeFileSync 会跟着软链写到工作区外。随机名不可预测，wx 见到已存在（包括软链）直接失败。
 */
function tempSibling(abs) {
  return `${abs}.zhiqu-tmp-${crypto.randomBytes(8).toString('hex')}`;
}
function writeTemp(abs, text) {
  const tmp = tempSibling(abs);
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
  } catch (e) {
    // 写失败（磁盘满、权限）时把半截临时文件收掉；EEXIST 是别人预置的同名文件，不能删。
    if (e.code !== 'EEXIST') {
      try { fs.rmSync(tmp, { force: true }); } catch { /* 收不掉也不能盖住原错误 */ }
    }
    throw e;
  }
  return tmp;
}
/** 改已有的文件时保住它的权限位（可执行脚本 0755 不能变成 0644）。 */
function keepMode(abs, tmp) {
  try { fs.chmodSync(tmp, fs.statSync(abs).mode); } catch { /* 新文件没有旧权限可保；stat 失败也不挡写入 */ }
}

/**
 * 一段字节是什么（第十六轮）：
 *   binary —— 有 NUL，或一成以上是控制字符（图片改了个 .txt 的名字、数据库转储：原来读进来就是几千个乱码塞进模型的上下文）；
 *   utf8；
 *   gb18030 —— 不是 UTF-8、但按 GB18030 解得通（老的 Windows 项目、老师发的 C 代码常是 GBK；第一版把它们判成了二进制）；
 *   unknown —— 都解不通。
 * partial：只拿到文件的开头一段（末尾可能切在一个字的中间），解码时容许最后几个字节不完整。
 */
export function classifyText(buf, { partial = false } = {}) {
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return 'binary';
  let ctrl = 0;
  for (const b of head) if (b < 32 && b !== 9 && b !== 10 && b !== 12 && b !== 13) ctrl += 1;
  if (head.length && ctrl / head.length > 0.1) return 'binary';
  const decodes = (enc) => {
    for (let k = 0; k <= (partial ? 3 : 0) && k < buf.length; k++) {
      try { new TextDecoder(enc, { fatal: true }).decode(buf.subarray(0, buf.length - k)); return true; } catch { /* 下一个 */ }
    }
    return buf.length === 0;
  };
  if (decodes('utf-8')) return 'utf8';
  if (decodes('gb18030')) return 'gb18030';
  return 'unknown';
}
export function looksBinary(buf) { return classifyText(buf, { partial: true }) === 'binary'; }
const ENCODING_NAME = { gb18030: 'GBK / GB18030', unknown: '认不出的编码' };

function unreadable(e) { return e && (e.code === 'EACCES' || e.code === 'EPERM'); }

/**
 * 超过一次读的上限的文件，按行流式读其中一段，不把整份读进内存（第十六轮：原来一律「超过上限」，
 * 几百 MB 的日志连最后几行都看不了）。offset < 0 = 最后 |offset| 行。返回 { lines, first, eof }；first 为 null 表示不知道行号（从尾巴读的）。
 */
export function readLarge(file, { offset, limit, cap }) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(CHUNK_BYTES);
    if (offset < 0) {
      const want = Math.min(-offset, limit);
      let pos = size;
      let tail = Buffer.alloc(0);
      while (pos > 0) {
        const n = Math.min(CHUNK_BYTES, pos);
        pos -= n;
        fs.readSync(fd, buf, 0, n, pos);
        tail = Buffer.concat([Buffer.from(buf.subarray(0, n)), tail]);
        let nl = 0;
        for (const b of tail) if (b === 10) nl += 1;
        if (nl > want + 1 || tail.length > cap * 4) break;
      }
      let text = tail.toString('utf8');
      if (text.endsWith('\n')) text = text.slice(0, -1);
      const all = text.split('\n');
      if (pos > 0) all.shift();                         // 第一行多半只读到后半截
      let lines = all.slice(-want);
      let chars = 0;
      const keep = [];
      for (let i = lines.length - 1; i >= 0; i--) {     // 从最后一行往前收，收到字数上限为止
        chars += lines[i].length + 1;
        if (chars > cap && keep.length) break;
        keep.unshift(lines[i].length > cap ? lines[i].slice(0, cap) : lines[i]);
      }
      lines = keep;
      return { lines, first: null, eof: true };
    }
    const decoder = new StringDecoder('utf8');
    let lineNo = 1;
    let rest = '';
    let pos = 0;
    let chars = 0;
    const out = [];
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK_BYTES, pos);
      if (n === 0) break;
      pos += n;
      const parts = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = parts.pop();
      for (const line of parts) {
        if (lineNo >= offset) {
          if (out.length >= limit || (chars + line.length + 1 > cap && out.length)) return { lines: out, first: offset, eof: false };
          out.push(line.length > cap ? line.slice(0, cap) : line);
          chars += line.length + 1;
        }
        lineNo += 1;
      }
    }
    if (rest && lineNo >= offset && out.length < limit) out.push(rest.length > cap ? rest.slice(0, cap) : rest);
    return { lines: out, first: offset, eof: true };
  } finally {
    fs.closeSync(fd);
  }
}

export const READ_TOOLS = new Set(['list_files', 'read_file', 'search', 'glob']);

const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

export const DEFAULT_SHELL_SECONDS = 120;
export const MAX_SHELL_SECONDS = 600;
/** 模型给的时限：认不出就用默认，不超过上限 */
export function shellSeconds(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), MAX_SHELL_SECONDS) : DEFAULT_SHELL_SECONDS;
}

/** shell 工具：系统沙箱或 Windows auto 档的明确本机直接通道，下发了就不再给 run_command（见 agent.js 的 toolset）。 */
export function shellSchemas({ background = true, preview = false, direct = false, container = false } = {}) {
  const shellKind = direct ? 'Windows cmd' : 'bash';
  const boundary = container ? '命令在一次性容器内直接运行（没有系统沙箱），边界见「环境」一节。'
    : direct ? 'Windows 本机直接运行，不是系统沙箱，边界见「环境」一节。' : '命令跑在系统沙箱里，边界见「环境」一节。';
  const tools = [
    fn('shell', `在工作区里运行一条 ${shellKind} 命令：管道、重定向、&& 都能用。用来跑测试、构建、查 git、搜东西。${boundary}`
      // 第一百六十九轮：用户那段会话里 158 / 201 次 shell 在用 Python 的 str.replace 改源码（找不到原文不报错）
      + '改已有的源码用 apply_patch / edit_file，不要在这里用 python / sed / perl 替换字符串：找不到原文时它们不报错、什么都不做。'
      + (direct || container ? '' : preview ? '不要在这里起浏览器或 headless-gl（沙箱里起不来）；看页面用 preview_page。' : '不要在这里起浏览器或 headless-gl（沙箱里起不来）。'),
      { command: { type: 'string', description: '一整条 shell 命令，字符串' },
        cwd: { type: 'string', description: '在哪个子目录里运行，默认工作区根' },
        timeout_seconds: { type: 'number', description: `最多跑多久，默认 ${DEFAULT_SHELL_SECONDS}，最多 ${MAX_SHELL_SECONDS}。到点连子进程一起杀` },
        background: { type: 'boolean', description: '放到后台跑（dev server、watch、很长的构建）：起完就回，带回开头的输出和一个 id；用 shell_output 看、shell_stop 停，用完要停' } }, ['command']),
    fn('shell_output', '看后台命令（shell 的 background: true）的新输出和状态。',
      { id: { type: 'string', description: '后台命令的 id，如 job-1' },
        wait_seconds: { type: 'number', description: `等一会儿再回，结束了立刻回。默认 0，最多 ${MAX_WAIT_SECONDS}` } }, ['id']),
    fn('shell_stop', '停掉后台命令，连它的子进程一起。', { id: { type: 'string', description: '后台命令的 id' } }, ['id']),
  ];
  if (background) return tools;
  const [shell] = tools;   // 没有后台命令：参数里也不提，免得模型去试
  delete shell.function.parameters.properties.background;
  return [shell];
}

/** 一次 shell 的结果怎么说（命令行和网页同一种说法）。被挡住的猜测只在沙箱里才说。 */
export function shellOutcome(prep, r, { boundary = '', sandboxed = true } = {}) {
  const secs = ((r.millis || 0) / 1000).toFixed(1);
  const blocked = sandboxed && r.exitCode !== 0 && looksBlocked(r.output);
  const note = blocked ? `\n【这条命令可能被系统沙箱挡住了（${boundary}）。换个做法，或者告诉用户缺什么权限；不要换着花样绕。】` : '';
  return {
    content: `$ ${prep.command}${prep.cwdRel === '.' ? '' : `（在 ${prep.cwdRel}）`}\n退出码 ${r.exitCode}${r.timedOut ? '（超时被强制结束）' : ''}（${secs}s）\n${r.output || '（没有输出）'}${note}`,
    summary: r.timedOut ? `超时（${secs}s）` : r.aborted ? '已中断' : `退出码 ${r.exitCode}（${secs}s）`,
    exitCode: r.exitCode,
    output: r.output || '',
    blocked,
  };
}

// 模型给的正则：灾难性回溯（(a+)+b）能把进程卡死，主循环、Ctrl+C 都动不了。跑在带时限的 vm 里（实测能打断正在跑的正则，一次约 50 微秒）
const REGEX_BUDGET_MS = 1500;
const REGEX_SCAN = new vm.Script('found = []; for (let i = 0; i < lines.length; i++) { if (re.test(lines[i])) found.push(i); }');
function scanRegex(context, re, lines) {
  context.re = re;
  context.lines = lines;
  try {
    REGEX_SCAN.runInContext(context, { timeout: REGEX_BUDGET_MS });
    return context.found;
  } catch { return null; } finally { context.lines = null; }
}

const actionsDescription = 'actions 按顺序做：wait（ms，最多 5000）、click（x、y）、drag（x、y、x2、y2）、key（text：Enter、Escape 这类名字，或一串字符）。一次最多 8 个。'
  + ' Chrome 还支持 hold（keys 为 1–4 个字母、数字或按键名组成的数组，ms 为 1–5000 毫秒）。相邻 hold 保持共同的键，其余松开，最后全部松开。';

export function previewSchema() {
  return fn('preview_page', [
    '把工作区里的一个 .html 页面渲染出来给你看（排版、颜色、WebGL / 3D）。',
    '这一轮留着同一个浏览器，回合结束才关。按真实时间画，没有虚拟时间。timeout_seconds 是墙钟，到点就停，不会多画出那段时间的动画。',
    actionsDescription,
    'frames 取 2 到 4 时隔 200ms 连拍，只把帧差数字给你，图只附最后一张。',
    '没有 Chrome、用系统 WebKit 时：动作是页面里合成的事件（处理函数照常收到，isTrusted 为 false），不能打开本机端口。',
    'path 只能是工作区里的 html，或这一轮后台命令拉起的 http://127.0.0.1 / localhost。',
    '在沙箱外面跑。不要用 shell 起 Playwright、Chrome、Chromium 或 headless-gl。',
  ].join('\n'), {
    path: { type: 'string', description: '相对工作区根的 .html（或带 index.html 的目录），或本会话后台拉起的 127.0.0.1 / localhost 地址' },
    width: { type: 'integer', description: '视口宽度，默认 1200（320–2000）' },
    height: { type: 'integer', description: '视口高度，默认 900（240–2000）' },
    actions: { type: 'array', description: '打开之后按顺序做的动作', items: { type: 'object' } },
    frames: { type: 'integer', description: '连拍几张，1–4，默认 1。大于 1 只附最后一张，并给出帧差' },
    timeout_seconds: { type: 'integer', description: '这一次最多等多少秒（墙钟），默认 90，最多 300' },
  }, ['path']);
}

/** 截图存哪、存多少：<工作区>/.zhiqu/shots/，总量超过 40MB 就删最旧的。 */
export const SHOTS_DIR = '.zhiqu/shots';
export const SHOTS_MAX_BYTES = 40 * 1024 * 1024;

export function checkSchema() {
  return fn('check_page', [
    '在页面里跑一段你写的检查脚本（async 函数体，可以 await），把 return 的 JSON 拿回来。用来量东西、点按钮、等状态、读画布像素 —— 比只看一张图准。',
    '可在脚本前用浏览器输入操作。' + actionsDescription,
    '脚本在页面里跑，和页面自己的脚本同一个环境：没有 require / process，读不到 Node 的东西。',
    '页面里已经放好一个 zq：zq.wait(毫秒)、zq.waitFor(() => 条件, 超时毫秒)、zq.click(选择器)、zq.drag(x1, y1, x2, y2, 步数)、zq.rect(选择器)、zq.text(选择器)、zq.errors()、zq.raf()、zq.grab(选择器?)（截当前画面这一块的像素，WebGL 也行；返回句柄）、zq.luma(句柄)、zq.diff(甲, 乙, 阈值)、zq.shimmer({ frames, step, canvas, threshold })（慢速变化下亮度来回跳变的像素）。',
    'grab / luma / diff / shimmer / drag / waitFor / wait 是异步的，要 await（不 await 拿到的是 Promise，取不到字段）；rect / text / click / errors 是同步的。',
    'click / drag 是页面里合成的事件：处理函数照常收到，isTrusted 为 false。',
    'path 是工作区里的 .html，或这一轮后台命令拉起的 http://127.0.0.1 / localhost。screenshot 默认 true（跑完附一张最终画面），只要数据就设 false。',
    'timeout_seconds 是墙钟，默认 90，最多 300。脚本死循环会被停下，这个页面作废。',
  ].join('\n'), {
    path: { type: 'string', description: '相对工作区根的 .html（或带 index.html 的目录），或本会话后台拉起的 127.0.0.1 / localhost 地址' },
    actions: { type: 'array', description: '运行脚本前的浏览器输入动作', items: { type: 'object' } },
    script: { type: 'string', description: 'async 函数体：可以直接 await，最后 return 一个能写成 JSON 的值（对象、数组、数字、字符串、布尔）' },
    width: { type: 'integer', description: '视口宽度，默认 1200（320–2000）' },
    height: { type: 'integer', description: '视口高度，默认 900（240–2000）' },
    screenshot: { type: 'boolean', description: '跑完是否附一张最终画面的图，默认 true' },
    timeout_seconds: { type: 'integer', description: '这一次最多等多少秒（墙钟），默认 90，最多 300' },
  }, ['path', 'script']);
}

export function viewShotSchema() {
  return fn('view_shot', [
    '把之前存下的截图（preview_page / check_page 存进 .zhiqu/shots/ 的）按区域裁出来再看一遍，可以放大看细节。',
    'file 是工具结果里给的那个路径（.zhiqu/shots/xxx.png）。x / y / w / h 是像素坐标，不给就看整张。',
    '上下文里只留最近两张图；要对照更早的画面就用这个。',
  ].join('\n'), {
    file: { type: 'string', description: '.zhiqu/shots/ 里的截图路径，照工具结果里给的那一行写' },
    x: { type: 'integer', description: '左上角 x（像素），默认 0' },
    y: { type: 'integer', description: '左上角 y（像素），默认 0' },
    w: { type: 'integer', description: '宽（像素），默认到图边' },
    h: { type: 'integer', description: '高（像素），默认到图边' },
    scale: { type: 'integer', description: '放大几倍（1–8，最近邻）。不给就自动放大到长边约 900 像素' },
  }, ['file']);
}

/** 返回值给模型看：短的缩进排版，太长就压成一行、再长就截断并说总字数。 */
export function formatJson(value) {
  let text;
  try { text = JSON.stringify(value, null, 2); } catch { text = String(value); }
  if (text.length > 8000) { try { text = JSON.stringify(value); } catch { /* 用上面那份 */ } }
  return text.length > 20000 ? `${text.slice(0, 20000)}\n…（共 ${text.length} 字，只给前面这些）` : text;
}

function errorsLine(errors) {
  if (pageErrorCount(errors) == null) return '页面报错：未知（没有完整探针结果）';
  const e = errors;
  const list = [...(e.errors || []), ...(e.rejections || []), ...(e.console || [])];
  if (!list.length) return '页面报错：没有';
  const shown = list.slice(0, 10).map((x) => `「${String(x).slice(0, 300)}」`).join('；');
  return `页面报错 ${list.length} 条：${shown}${list.length > 10 ? '（只列前 10 条）' : ''}`;
}

export function pruneShots(dir, maxBytes = SHOTS_MAX_BYTES) {
  try {
    const files = fs.readdirSync(dir).filter((n) => /^shot-[\d-]+\.png$/.test(n))
      .map((n) => { const st = fs.statSync(path.join(dir, n)); return { n, size: st.size, at: st.mtimeMs }; })
      .sort((a, b) => a.at - b.at);
    let total = files.reduce((s, x) => s + x.size, 0);
    while (total > maxBytes && files.length > 1) {
      const old = files.shift();
      fs.rmSync(path.join(dir, old.n), { force: true });
      total -= old.size;
    }
  } catch { /* 清不掉就留着 */ }
}
export function localSchemas() {
  return [
    fn('list_files', '列出工作区里某个目录的文件和子目录（默认展开两层）。读不了的文件（密钥、证书这类）会标出来。',
      { path: { type: 'string', description: '相对工作区根的目录，默认是根' },
        depth: { type: 'integer', description: '展开几层，1–3，默认 2' } }),
    fn('read_file', '读取一个文件的内容。长文件一次最多给 2000 行，用 offset 接着读；很大的文件（日志）用负的 offset 看最后几行。改文件之前必须先读过。',
      { path: { type: 'string', description: '相对工作区根的路径' },
        offset: { type: 'integer', description: '从第几行开始（1 起），默认 1；负数 = 最后几行（-100 就是最后 100 行）' },
        limit: { type: 'integer', description: '最多读几行，默认 2000' },
        line_numbers: { type: 'boolean', description: '每行前面带「行号<Tab>」，对着报错里的行号找时用，默认否。改文件时 old_string 里不要带行号' } }, ['path']),
    fn('search', '在工作区的文件里搜索，返回「路径:行号: 内容」。默认按字面文本；regex=true 时按正则。默认跳过 .gitignore 忽略的文件和 node_modules 这类目录。',
      { query: { type: 'string', description: '要找的文字；regex=true 时是 JavaScript 正则' },
        regex: { type: 'boolean', description: '按正则找，默认否（原样匹配）。一行一行匹配，不跨行' },
        glob: { type: 'string', description: '只看这些文件。*.py 不带斜杠，哪一层的都算；src/**/*.js 带斜杠，从工作区根开始算；*.{js,ts} 多选一' },
        path: { type: 'string', description: '只在这个目录里找（或者只找这一个文件），默认整个工作区' },
        ignore_case: { type: 'boolean', description: '忽略大小写，默认否' },
        include_ignored: { type: 'boolean', description: '连 .gitignore 忽略的也搜，默认否' },
        context: { type: 'integer', description: '命中行前后各带几行（0–5），默认 0。上下文行写成「路径-行号- 」，段之间用 --' },
        files_only: { type: 'boolean', description: '只列有命中的文件和处数，不列每一行，默认否' } }, ['query']),
    fn('glob', '按文件名找文件，只返回路径（一行一个）。*.java 哪一层都算；src/**/*Test.java 从工作区根算。默认跳过 .gitignore 和 node_modules。找目录结构用 list_files，找文件里的字用 search。',
      { pattern: { type: 'string', description: '文件名通配。*.py、src/**/*.js、*.{js,ts}' },
        path: { type: 'string', description: '只在这个目录里找，默认整个工作区' },
        include_ignored: { type: 'boolean', description: '连 .gitignore 忽略的也列，默认否' } }, ['pattern']),
    // 写整份和改一段是两个工具（第九十二轮拆开）：原来一个 write_file 三种用法、参数互相打架，
    // old_string + content 被当成「换成空」一声不响删代码（第八十六轮）。现在每个工具的参数都是必填的那几个
    fn('write_file', [
      '写文件：新建，或者整份重写一个读过全文的文件；append=true 时把 content 追加到末尾（长文件分几次写，就先写开头再一段段追加）。',
      '只改已有文件里的一段用 edit_file，不要整份重写。上级目录不存在会自动建。',
    ].join('\n'), {
      path: { type: 'string', description: '相对工作区根的路径' },
      content: { type: 'string', description: '要写入（或追加）的完整内容' },
      append: { type: 'boolean', description: '为 true 时把 content 追加到文件末尾' },
    }, ['path', 'content']),
    fn('edit_file', [
      '改已有文件里的一段：把 old_string 换成 new_string。改之前先 read_file 读过（读到那一段就行）。',
      'old_string 必须和文件里的原文一字不差（缩进也算）、且只出现一次；同样的一段要全部替换就加 replace_all=true。要删掉一段就给 new_string=""。',
    ].join('\n'), {
      path: { type: 'string', description: '相对工作区根的路径' },
      old_string: { type: 'string', description: '要被替换的原文' },
      new_string: { type: 'string', description: '替换成的新文字' },
      replace_all: { type: 'boolean', description: 'old_string 出现几处就换几处（改名这类）' },
    }, ['path', 'old_string', 'new_string']),
    fn('apply_patch', [
      '一次改多个文件，要么全成要么全不成。格式：',
      '*** Begin Patch',
      '*** Add File: 路径',
      '+新文件的每一行都 + 开头',
      '*** Update File: 路径',
      '*** Move to: 新路径（可选，改名）',
      '@@ 可选：定位用的一行，比如所在的函数',
      ' 上下文（一个空格开头，照原文）',
      '-要删的行',
      '+要加的行',
      '*** Delete File: 路径',
      '*** End Patch',
      '要改、要删的文件必须先 read_file 读过。每段前后带 2–3 行上下文，要能唯一定位：出现几处会被拒绝。一个文件改一小段用 edit_file 就行。',
      '也收 git diff 那种 unified diff（--- a/x、+++ b/x、@@ -1,3 +1,4 @@），原样交上来就行。',
    ].join('\n'), { patch: { type: 'string', description: '整个补丁，从 *** Begin Patch 到 *** End Patch' } }, ['patch']),
    fn('delete_file', [
      '删除工作区里的一个文件（只能是文件，不能是目录）。',
      '和改文件一样：这段会话里读过或写过、之后没被改过的文件才能删。',
      '不是直接抹掉：挪进 .zhiqu/trash/ 里，要恢复挪回来就行。验证脚本（.tmp-*.js）要先收成 tests/*.test.js 才能删；一次性的预览页可以删。',
    ].join('\n'), { path: { type: 'string', description: '相对工作区根的路径' } }, ['path']),
    fn('run_command', '在工作区里运行一条命令（命令名 + 参数数组，不经过 shell）。用来跑测试、构建、运行刚写好的程序。',
      { command: { type: 'string', description: '命令名，如 node、python3、npm' },
        args: { type: 'array', items: { type: 'string' }, description: '参数，一项一个' },
        cwd: { type: 'string', description: '在哪个子目录里运行，默认工作区根' } }, ['command']),
  ];
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * 验证脚本默认留下（testagent-review-plan 3.5 第 2 条，第一百七十四轮）。
 * `.tmp-*.js` 在收成 tests/<名字>.test.js（或已有的 test/ 目录）并且里面有断言之前，delete_file 和补丁里的删除都不放行。
 * 一次性预览页（html）不在此列。收成之后临时副本可以删。
 * 只有 node --check、或文件还是空的，不算收成。
 */
function importsTestRunner(body) {
  const code = String(body || '').replace(/\/\*[\s\S]*?\*\//g, '');
  return code.split('\n').some((line) => /(?:from|require\()\s*['"]node:(?:test|assert)/.test(line.replace(/\/\/.*$/, '')));
}

export function tempScriptHold(root, rel) {
  const norm = String(rel || '').replace(/\\/g, '/');
  if (!/(?:^|\/)\.tmp-[^/]+\.(?:js|mjs|cjs)$/i.test(norm)) return null;
  const stem = path.posix.basename(norm).replace(/^\.tmp-/i, '').replace(/\.(?:mjs|cjs|js)$/i, '').replace(/\.test$/i, '') || 'check';
  const candidates = [`tests/${stem}.test.js`, `test/${stem}.test.js`];
  for (const kept of candidates) {
    let body = '';
    try { body = fs.readFileSync(path.join(root, ...kept.split('/')), 'utf8'); } catch { continue; }
    if (body.trim().length >= 40 && importsTestRunner(body)) return null;
  }
  return `${norm} 是验证脚本，不能直接删。先收成 ${candidates[0]}（node:test，里面要有断言；这个项目若用 test/ 目录就放 ${candidates[1]}）。那个文件在了，才能删这个临时副本。一次性的预览页（html）可以删。`;
}

/*
 * 模型不许改、不许删的目录。.zhiqu 是命令行自己的配置：settings.json 里有允许跑的命令、mcp.json 里的服务器
 * 下次启动就会被拉起来、system.md 和 skills 是模型自己的指令 —— 让模型写它们，等于让它给自己加权限、
 * 改自己的规矩（auto 档连问都不问）。.git 是版本库本身。读不拦：那里没有令牌（令牌只在 ~/.zhiqu/config.json）。
 * 这是命令行自己的规矩，所以放在这里，不放进与服务器共用一致性用例的 WorkspaceGuard。
 */
const PROTECTED_DIRS = new Set(['.zhiqu', '.git']);

/** 按「软链都解开之后」的真实位置算相对路径：cfg -> .zhiqu 这种目录软链不能成为绕过去的路。 */
function realRelative(root, abs) {
  let existing = abs;
  const tail = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    tail.unshift(path.basename(existing));
    existing = parent;
  }
  let real = existing;
  try { real = fs.realpathSync.native(existing); } catch { /* 用原样 */ }
  return path.relative(root, path.join(real, ...tail)).split(path.sep).join('/');
}
const lineCount = (s) => (s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0));

export class LocalTools {
  /** sandbox：detectSandbox() 的结果；没给（null）就没有 shell，退回白名单的 run_command。sandboxNetwork 只由用户级配置和命令行参数定 */
  constructor({ root, extensions, maxFileBytes, commands, execTimeoutMs = 120_000, sandbox = null, sandboxNetwork = 'off', sandboxSockets = [], home, rg, extraRoots = [], allowAllExtensions = false } = {}) {
    this.sandbox = sandbox;
    this.sandboxNetwork = sandboxNetwork;
    this.sandboxSockets = sandboxSockets;
    // 预览截图用的浏览器（第一百三十四轮）：宿主进程里找。沙箱里跑不了 Chrome，所以 hosted（服务器 / 桌面后端那份）不给。
    this.chrome = findChrome();
    // 沙箱要挡的家目录（第一百二十九轮）：不给就是这个进程的 HOME（命令行）。桌面外壳起的宿主自己的 HOME 是一个空目录，
    // 照它算会挡错地方 —— 家目录下的工具链读不到、工作区就是家目录时 ~/.ssh 漏出去 —— 所以外壳把真的家目录交过来
    this.home = home;
    this.jobs = new ShellJobs({ persist: Boolean(sandbox && sandbox.kind === 'direct-container') });
    this.guard = new WorkspaceGuard(root, {
      extensions: extensions || DEFAULT_EXTENSIONS, maxFileBytes: maxFileBytes || DEFAULT_MAX_FILE_BYTES,
      extraRoots: extraRoots || [], allowAllExtensions,
    });
    this.root = this.guard.root;
    this.givenRoot = path.resolve(root);   // 给的那个写法（macOS 上 /tmp 和 /private/tmp 是同一处）：判绝对路径在不在工作区里两种都认
    this.commands = commands || LOCAL_DEFAULT_COMMANDS;
    this.execTimeoutMs = execTimeoutMs;
    this.rg = rg === undefined ? resolveOnPath('rg') : rg;
    /** rel → { hash, full }：这段会话里读过 / 写过的文件，以及当时的内容指纹。 */
    this.known = new Map();
    // 最后写它的是谁（第二百零五轮，M10）：rel → { who, hash }。主 agent 和子 agent 共用同一份（子 agent 的 LocalTools 是原型链上的一层），
    // 别人改过时说得出是谁改的，不再一律说「可能是用户在编辑器里改的」。who 是 null 的是主 agent
    this.lastWriters = new Map();
    this.writer = null;
    /**
     * 草稿层（第九十四轮，DraftTools）：绝对路径 → 改过之后的内容。网页 / 桌面应用的代码模式里改动不落盘，
     * 之后读、改、搜同一个文件看到的是草稿。命令行里是 null，一切照旧。
     */
    this.overlay = null;
  }

  /** 这一轮后台命令正在听的端口（命令里写明的，加上 lsof 看见的）。 */
  localPorts() {
    const jobs = this.jobs && typeof this.jobs.running === 'function' ? this.jobs.running() : [];
    return portsFromJobs(jobs, (pid) => {
      try {
        const r = spawnSync('lsof', ['-nP', '-a', `-g${pid}`, '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8', timeout: 2000 });
        return (r && r.stdout) || '';
      } catch { return ''; }
    });
  }

  async closePreview() {
    if (!this.previewSession) return;
    const session = this.previewSession;
    this.previewSession = null;
    await session.close();
  }

  /**
   * 预览。Chrome 这一轮留着同一个调试会话；系统 WebKit 和测试里的假浏览器仍是截完就关。
   * 图先挂在这里，由 agent 循环跟着工具结果补一条带图的 user 消息（工具结果本身只能是文本）。
   */
  /**
   * 截图存进 <工作区>/.zhiqu/shots/，返回相对路径；草稿模式不落盘（确认之前不该在工作区里留东西）。
   * 总量超过 SHOTS_MAX_BYTES 就删最旧的。存不了（没有写权限之类）返回 null，不影响看图。
   */
  saveShot(buf) {
    if (!buf || this.overlay) return null;
    try {
      const dir = path.join(this.root, SHOTS_DIR);
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date();
      const p2 = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
      let name; let n = 0;
      do { name = `shot-${stamp}-${String(++n).padStart(3, '0')}.png`; } while (fs.existsSync(path.join(dir, name)));
      fs.writeFileSync(path.join(dir, name), buf);
      pruneShots(dir);
      return `${SHOTS_DIR}/${name}`;
    } catch { return null; }
  }

  /** 可编程检查（第二百六十七轮）：模型写的脚本在页面里跑，return 的 JSON 带回来。 */
  async checkPage(args, signal) {
    if (!this.chrome) return { error: '这台机器上没找到 Chrome / Chromium，也没有系统 WebKit（macOS 需要 swiftc）。可以用环境变量 ZHIQU_CHROME 指定浏览器' };
    if (isWebKitHelper(this.chrome)) return { error: '系统 WebKit 这条路不支持可编程检查：装一个 Chrome / Chromium，或者用 ZHIQU_CHROME 指一个。' };
    const rel = String((args && args.path) || '').trim();
    if (!rel) return { error: '没说检查哪个页面' };
    const actions = normalizeActions(args?.actions);
    if (actions.error) return actions;
    const script = String((args && args.script) || '');
    if (!script.trim()) return { error: '没有给检查脚本（script）' };
    const address = previewAddress(rel, this.localPorts());
    if (address && address.error) return { error: address.error };
    if (!address && this.draftOf(rel)) return { error: `${rel} 还只是草稿（没落盘），检查的是磁盘上的旧版本。先在草稿卡片上确认写入，再检查。` };
    if (!this.previewSession) this.previewSession = new PreviewSession({ chrome: this.chrome, root: this.root });
    const started = Date.now();
    let r;
    try {
      r = await this.previewSession.check({
        path: address ? null : rel, url: address ? address.url : null, script, actions, signal,
        width: args.width, height: args.height, screenshot: args.screenshot !== false,
        timeoutMs: args.timeout_seconds ? Math.min(300, Math.max(15, Number(args.timeout_seconds) || 0)) * 1000 : undefined,
      });
    } catch (e) { return { error: `检查没做成：${e.message}` }; }
    if (r.error) return { error: r.error };
    const lines = [`检查脚本跑完了（${r.width}×${r.height}，${((Date.now() - started) / 1000).toFixed(1)} 秒）。返回：`, formatJson(r.value), errorsLine(r.errors)];
    if (actions.length) lines.push('- 脚本前已执行 CDP 输入，脚本内 zq.click / drag 为合成事件。');
    if (r.renderer) lines.push(`- 渲染：${r.renderer}`);
    let saved = null;
    if (r.shot) {
      const small = forContext(r.shot);
      if (small.error) return { error: small.error };
      this.pendingImage = small;
      saved = this.saveShot(Buffer.from(r.shot.base64, 'base64'));
      lines.push('下面这张是跑完时的画面。');
    }
    if (saved) lines.push(`截图存在 ${saved}（之后可以用 view_shot 按区域重看）。`);
    return { content: lines.join('\n'), summary: `检查完成${r.shot ? '，附截图' : ''}`, value: r.value, errorCount: pageErrorCount(r.errors), observed: { grid: false, frames: 1 } };
  }

  /** 回看存下的截图：按区域裁剪、放大（第二百六十七轮）。只认 .zhiqu/shots/ 里的普通文件。 */
  viewShot(args) {
    const rel = String((args && args.file) || '').trim().replace(/\\/g, '/');
    if (!/^\.zhiqu\/shots\/shot-[\d-]+\.png$/.test(rel)) return { error: 'view_shot 只能看 .zhiqu/shots/ 里的截图（preview_page / check_page 存下的，路径照工具结果里给的写）' };
    const file = path.join(this.root, rel);
    let st;
    try { st = fs.lstatSync(file); } catch { return { error: `找不到 ${rel}` }; }
    if (!st.isFile()) return { error: `${rel} 不是普通文件` };
    try {
      const real = fs.realpathSync(file); const root = fs.realpathSync(this.root);
      if (real !== root && !real.startsWith(root + path.sep)) return { error: `${rel} 不在工作区里` };
    } catch { return { error: `读不了 ${rel}` }; }
    let buf;
    try { buf = fs.readFileSync(file); } catch { return { error: `读不了 ${rel}` }; }
    const crop = cropPng(buf, { x: args.x, y: args.y, w: args.w, h: args.h, scale: args.scale });
    if (!crop) return { error: '这张图认不了（只认 8 位 RGB / RGBA、不隔行的 PNG）' };
    const small = forContext({ mediaType: 'image/png', base64: crop.png.toString('base64'), bytes: crop.png.length, width: crop.width, height: crop.height });
    if (small.error) return { error: small.error };
    this.pendingImage = small;
    const s = crop.source;
    return { content: `这是 ${rel} 的 (${s.x}, ${s.y}) 起 ${s.w}×${s.h} 这一块${crop.scale > 1 ? `，放大 ${crop.scale} 倍` : ''}。`, summary: `看截图 ${s.w}×${s.h}` };
  }
  async previewPage(args, signal) {
    if (!this.chrome) return { error: '这台机器上没找到 Chrome / Chromium，也没有系统 WebKit（macOS 需要 swiftc）。可以用环境变量 ZHIQU_CHROME 指定浏览器' };
    const rel = String((args && args.path) || '').trim();
    if (!rel) return { error: '没说预览哪个页面' };
    const address = previewAddress(rel, this.localPorts());
    if (address && address.error) return { error: address.error };
    const actions = normalizeActions(args && args.actions);
    if (actions && actions.error) return { error: actions.error };
    const frames = args && args.frames != null ? Number(args.frames) : 1;
    if (!Number.isInteger(frames) || frames < 1 || frames > 4) return { error: 'frames 要是 1 到 4 的整数' };
    const oneShot = isWebKitHelper(this.chrome) || /\.(mjs|js|sh)$/i.test(this.chrome);
    if (oneShot) {
      if (actions.some(a => a.type === 'hold')) return { error: '连续按键 hold 需要 Chrome / Chromium，这个浏览器不支持。' };
      // 系统 WebKit 助手（第二百六十六轮起也能点、能连拍）：打开本机端口还是不行
      if (address) {
        return { error: '这个浏览器只能预览工作区里的 .html，不能打开本机端口。' };
      }
      if (this.draftOf(rel)) return { error: `${rel} 还只是草稿（没落盘），预览看到的是磁盘上的旧版本。先在草稿卡片上确认写入，再看。` };
      const shot = await screenshotPage({ root: this.root, rel, width: args.width, height: args.height, chrome: this.chrome,
        actions: actions || [], frames,
        timeoutMs: args.timeout_seconds ? Math.min(300, Math.max(15, Number(args.timeout_seconds) || 0)) * 1000 : undefined });
      if (shot.error) return { error: shot.error };
      const small = forContext(shot);
      if (small.error) return { error: small.error };
      this.pendingImage = small;
      const saved = this.saveShot(Buffer.from(shot.base64, 'base64'));
      return { content: `已经把 ${rel} 渲染成一张图（${shot.width}×${shot.height}，${Math.round(shot.bytes / 1024)}KB${small.originalBytes ? `，给你看的是压小到 ${Math.round(small.bytes / 1024)}KB 的 JPEG` : ''}），就是下面这张。${shot.page ? `\n${shot.page}` : ''}${saved ? `\n截图存在 ${saved}（之后可以用 view_shot 按区域重看）。` : ''}`,
        summary: `已截图 ${shot.width}×${shot.height}`, errorCount: shot.errorCount ?? null,
        observed: { grid: /亮度格/.test(String(shot.page || '')), frames: Number(shot.frames) || 1 } };
    }
    if (!address && this.draftOf(rel)) return { error: `${rel} 还只是草稿（没落盘），预览看到的是磁盘上的旧版本。先在草稿卡片上确认写入，再看。` };
    if (!this.previewSession) this.previewSession = new PreviewSession({ chrome: this.chrome, root: this.root });
    let shot;
    try {
      shot = await this.previewSession.show({
        path: address ? null : rel, url: address ? address.url : null, actions, signal, frames,
        width: args.width, height: args.height,
        timeoutMs: args.timeout_seconds ? Math.min(300, Math.max(15, Number(args.timeout_seconds) || 0)) * 1000 : undefined,
      });
    } catch (e) {
      return { error: `预览没做成：${e.message}` };
    }
    if (shot.error) return { error: shot.error };
    const small = forContext(shot);
    if (small.error) return { error: small.error };
    this.pendingImage = small;
    const saved = this.saveShot(Buffer.from(shot.base64, 'base64'));
    return { content: `已经把 ${rel} 渲染成一张图（${shot.width}×${shot.height}，${Math.round(shot.bytes / 1024)}KB${small.originalBytes ? `，给你看的是压小到 ${Math.round(small.bytes / 1024)}KB 的 JPEG` : ''}），就是下面这张。${shot.page ? `\n${shot.page}` : ''}${saved ? `\n截图存在 ${saved}（之后可以用 view_shot 按区域重看）。` : ''}`,
      summary: `已截图 ${shot.width}×${shot.height}`, errorCount: shot.errorCount ?? null,
      // harness 记下见过的截图（第二百一十轮，M4）：有没有亮度格、连拍了几张（帧差要不止一张）
      observed: { grid: /亮度格/.test(String(shot.page || '')), frames: Number(shot.frames) || 1 } };
  }

  /** 取走刚截的图（agent 循环用；没有就是 null） */
  takePendingImage() {
    const shot = this.pendingImage || null;
    this.pendingImage = null;
    return shot;
  }

  /**
   * 加一个目录进来（/add-dir）：能读、能搜；writable 才让它写。
   * 加进来的目录自己的 .git / .zhiqu 一样不许碰（保护目录那套照旧）。
   */
  addRoot(dir, { writable = false } = {}) {
    const abs = path.resolve(String(dir || '').trim());
    let st;
    try { st = fs.statSync(abs); } catch { return { error: `这个目录不在：${abs}` }; }
    if (!st.isDirectory()) return { error: `不是一个目录：${abs}` };
    let real = abs;
    try { real = fs.realpathSync.native(abs); } catch { /* 解不开就用它自己 */ }
    if (real === this.guard.root || within(this.guard.root, real)) return { error: '这个目录已经在工作区里了' };
    if (this.guard.extraRoots.some((r) => r.dir === real)) return { error: '这个目录已经加过了' };
    this.guard.extraRoots.push({ dir: real, writable: Boolean(writable) });
    return { dir: real, writable: Boolean(writable) };
  }

  /** 去掉一个加进来的目录。 */
  removeRoot(dir) {
    const abs = path.resolve(String(dir || '').trim());
    let real = abs;
    try { real = fs.realpathSync.native(abs); } catch { /* 解不开就用它自己 */ }
    const at = this.guard.extraRoots.findIndex((r) => r.dir === real || r.dir === abs);
    if (at < 0) return { error: `这个目录没加进来：${abs}` };
    const [gone] = this.guard.extraRoots.splice(at, 1);
    return { dir: gone.dir };
  }

  /** 现在能访问哪些目录（加进来的那些）。 */
  extraRoots() {
    return this.guard.extraRoots.map((r) => ({ dir: r.dir, writable: r.writable }));
  }

  /** 这个路径有草稿就返回它的绝对路径（路径照写入的规矩判过） */
  draftOf(p) {    if (!this.overlay || !this.overlay.size || typeof p !== 'string' || !p) return null;
    const w = this.guard.resolveWritable(p);
    return w.reason === Reason.OK && this.overlay.has(w.path) ? w.path : null;
  }

  // ── 读 ────────────────────────────────────────────────────────────────

  /**
   * 落在工作区里面的绝对路径换成相对路径，再交给原来的检查（第八十八轮：评测里模型三次把工作区根 /work/base_repo 当 cwd 传进来，
   * 被当成「超出工作区」拒掉，每次白花一轮）。外面的、相对的原样往下走，照旧由 guard 判（软链跳出去也还是它拦）。
   * 只在命令行这一层：服务器端的工作区和一致性用例照旧只认相对路径。
   */
  inWorkspace(args, key) {
    const value = args && args[key];
    if (typeof value !== 'string' || !path.isAbsolute(value)) return args;
    for (const base of [this.givenRoot, this.root]) {
      const rel = path.relative(base, path.normalize(value));   // 工作区根本身是 ''，往下当根处理
      if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) return { ...args, [key]: rel.split(path.sep).join('/') };
    }
    return args;
  }

  listFiles(args = {}) {
    args = this.inWorkspace(args, 'path');
    const dir = this.guard.resolveDirectory(args.path);
    if (dir.reason !== Reason.OK) return { error: describe(dir.reason, args.path || '.') };
    const depth = Math.max(1, Math.min(3, Number(args.depth) || 2));
    const lines = [];
    let count = 0;
    let truncated = false;
    let rootDenied = false;
    const walk = (abs, level) => {
      let names;
      try {
        names = fs.readdirSync(abs, { withFileTypes: true });
      } catch (e) {
        // 读不了的目录不是空目录（原来列出来是「（空目录）」）
        if (level === 0) rootDenied = true;
        else if (unreadable(e) && lines.length) lines[lines.length - 1] += ' （没有读权限）';
        return;
      }
      names.sort((a, b) => (Number(b.isDirectory()) - Number(a.isDirectory())) || a.name.localeCompare(b.name));
      for (const d of names) {
        if (count >= MAX_ENTRIES) { truncated = true; return; }
        const indent = '  '.repeat(level);
        const child = path.join(abs, d.name);
        if (d.isSymbolicLink()) { lines.push(`${indent}${d.name} → （软链，不跟随）`); count++; continue; }
        if (d.isDirectory()) {
          if (SKIPPED_DIRS.has(d.name)) { lines.push(`${indent}${d.name}/ （略过）`); count++; continue; }
          lines.push(`${indent}${d.name}/`);
          count++;
          if (level + 1 < depth) walk(child, level + 1);
          continue;
        }
        let size = 0;
        try { size = fs.statSync(child).size; } catch { /* 读不到大小就算 0 */ }
        const readable = this.guard.extensionAllowed(child);
        // 不在清单里的不一定是密钥（.rst 原来也标成「可能含密钥」，第八十六轮），只说读不了、为什么
        lines.push(`${indent}${d.name}  ${readable ? formatBytes(size) : '（这类文件读不了：不在能读的清单里）'}`);
        count++;
      }
    };
    walk(dir.path, 0);
    // 截断必须说出来：模型会把「500 个」当成「一共 500 个」，然后下「这里没有 X」的结论
    if (truncated) lines.push(`（条目太多，只列出了前 ${MAX_ENTRIES} 个 —— 这不是全部，请进到子目录再看）`);
    const shown = this.guard.display(dir.path);
    return {
      content: rootDenied ? `${shown}：（没有读权限，列不出来）`
        : lines.length ? `${shown === '.' ? '工作区根' : shown}：\n${lines.join('\n')}` : `${shown}：（空目录）`,
      summary: `${count} 项${truncated ? '（已截断）' : ''}`,
    };
  }

  /**
   * maxChars：这个模型一次能看的量（agent 按窗口算好传进来）。原来这里按 10 万字切、agent 再按窗口从中间截断 ——
   * 头部写着「共 300 行」、`full` 也记成读全了，模型实际只看到前一段，却被允许整份重写，没看到的部分就被冲掉了。
   */
  readFile(args = {}, { maxChars } = {}) {
    args = this.inWorkspace(args, 'path');
    const drafted = this.draftOf(args.path);
    const r = drafted ? { reason: Reason.OK, path: drafted } : this.guard.resolveReadable(args.path);
    if (r.reason === Reason.TOO_LARGE && r.path) return this.readLargeFile(r, args, maxChars);
    if (r.reason !== Reason.OK) return { error: describe(r.reason, args.path, this.guard.maxFileBytes) };
    let buf;
    try {
      buf = drafted ? this.overlay.get(drafted) : fs.readFileSync(r.path);
    } catch (e) {
      return { error: unreadable(e) ? `没有读权限：${this.guard.display(r.path)}` : `读不了 ${this.guard.display(r.path)}：${e.code || e.message}` };
    }
    const kind = classifyText(buf);
    let text = kind === 'gb18030' ? new TextDecoder('gb18030').decode(buf) : buf.toString('utf8');
    const badChars = kind === 'unknown' ? (text.match(/\ufffd/g) || []).length : 0;
    if (kind === 'binary' || (kind === 'unknown' && badChars > text.length / 10)) {
      return { error: `${this.guard.display(r.path)} 看起来是二进制文件（${formatBytes(buf.length)}，不是文本）：不读进上下文。要知道里面是什么，看文件名、来源，或者用能解析它的命令` };
    }
    const all = text.split('\n');
    if (text.endsWith('\n')) all.pop();
    const total = all.length;
    const limit = Math.max(1, Math.min(READ_MAX_LINES, Number(args.limit) || READ_MAX_LINES));
    // 负数 = 最后几行（工具说明一直这么写，原来只有太大的文件那一支认，普通文件当成 1 整份读出来，第二百零四轮）
    const raw = Math.trunc(Number(args.offset) || 0);
    const offset = raw < 0 ? Math.max(1, total + raw + 1) : Math.max(1, raw || 1);
    let slice = all.slice(offset - 1, offset - 1 + (raw < 0 ? Math.min(limit, -raw) : limit));
    const cap = Math.max(200, Math.min(READ_MAX_CHARS, Number(maxChars) || READ_MAX_CHARS));
    let chars = 0;
    let cut = slice.length;
    for (let i = 0; i < slice.length; i++) { chars += slice[i].length + 1; if (chars > cap) { cut = i; break; } }
    slice = slice.slice(0, Math.max(1, cut));
    // 一行就超过上限（压缩过的 js、生成的数据）：只给这一行的前一段，并且不算读全
    const longLine = slice.length === 1 && slice[0].length > cap ? slice[0].length : 0;
    if (longLine) slice[0] = slice[0].slice(0, cap);
    const end = offset - 1 + slice.length;
    const full = !longLine && offset === 1 && end >= total;
    const rel = this.guard.display(r.path);
    const prev = this.known.get(rel);
    const hash = sha(buf);
    // 不是 UTF-8 的不算读全：整份重写会把编码改掉（write_file 那边也会拒绝改它）
    const utf8 = kind === 'utf8';
    this.known.set(rel, { hash, full: utf8 && (full || Boolean(prev && prev.hash === hash && prev.full)) });
    const encodingNote = utf8 ? '' : `【这个文件不是 UTF-8，是 ${ENCODING_NAME[kind]}${kind === 'gb18030' ? '，已按它解码' : '，认不出的字节显示成 �'}；不能用 write_file / edit_file 改它（会把编码改掉）—— 要改先和用户确认要不要转成 UTF-8】\n`;
    // 开头 / 结尾的空行在这份输出里看不出来：第一行空着和标题下面换的那一行一个样，最后几行空着和文件结尾一个样 ——
    // 整份重写时就悄悄丢了（第六十九轮：HumanEval 8 题失败里 6 题是「开头的空行没了」，题目明说一个字节都不许改）。标题里说出来
    const blank = (l) => /^\s*$/.test(l);
    let lead = 0;
    if (!longLine && offset === 1) while (lead < slice.length && blank(slice[lead])) lead++;
    let trail = 0;
    if (!longLine && end >= total) while (trail < slice.length - lead && blank(slice[slice.length - 1 - trail])) trail++;
    const blankNote = (lead ? `；开头${lead === 1 ? '第 1 行' : ` ${lead} 行`}是空行` : '') + (trail ? `；最后${trail === 1 ? '一行' : ` ${trail} 行`}是空行` : '');
    const header = longLine
      ? `【${rel} 第 ${offset} 行（共 ${total} 行）：这一行有 ${longLine} 字，只显示了前 ${cap} 字 —— 压缩过的 / 生成的文件不要整份重写，也别对着它改】`
      : full
        ? `【${rel}，共 ${total} 行${blankNote}】`
        : `【${rel} 第 ${offset}–${end} 行（共 ${total} 行）${blankNote}${end < total ? `；没读完，用 offset=${end + 1} 接着读` : ''}】`;
    // 行号（第二百零四轮，默认关）：cat -n 的样子，「行号<Tab>正文」。只是给模型看的，known / 读全照旧
    const body = args.line_numbers ? slice.map((l, i) => `${offset + i}\t${l}`) : slice;
    return { content: `${encodingNote}${header}\n${body.join('\n')}`, summary: `${full ? `${total} 行` : `第 ${offset}–${end} 行 / 共 ${total} 行`}${utf8 ? '' : `（${ENCODING_NAME[kind]}）`}` };
  }

  /** 太大的文件：流式读一段（offset < 0 读最后几行）。不算读全 —— 不能整份重写。 */
  readLargeFile(r, args, maxChars) {
    const rel = this.guard.display(r.path);
    const cap = Math.max(200, Math.min(READ_MAX_CHARS, Number(maxChars) || READ_MAX_CHARS));
    const limit = Math.max(1, Math.min(READ_MAX_LINES, Number(args.limit) || READ_MAX_LINES));
    const raw = Number(args.offset);
    const offset = raw < 0 ? Math.max(-READ_MAX_LINES, Math.trunc(raw)) : Math.max(1, Math.trunc(raw) || 1);
    let head;
    try {
      const probe = Buffer.alloc(8192);
      const fd = fs.openSync(r.path, 'r');
      try { fs.readSync(fd, probe, 0, 8192, 0); } finally { fs.closeSync(fd); }
      if (looksBinary(probe)) return { error: `${rel} 看起来是二进制文件（${formatBytes(r.size)}，不是文本）：不读进上下文` };
      head = readLarge(r.path, { offset, limit, cap });
    } catch (e) {
      return { error: unreadable(e) ? `没有读权限：${rel}` : `读不了 ${rel}：${e.code || e.message}` };
    }
    const n = head.lines.length;
    const where = head.first == null ? `最后 ${n} 行` : `第 ${head.first}–${head.first + n - 1} 行`;
    // 最后几行（流式读）不知道总行数，给不出真实行号：照实说，不编
    const numbered = args.line_numbers && head.first != null ? head.lines.map((l, i) => `${head.first + i}\t${l}`) : head.lines;
    const noNumbers = args.line_numbers && head.first == null ? '；文件太大不知道总行数，最后几行给不出行号' : '';
    const next = head.first == null ? '' : head.eof ? '；已经到文件末尾' : `；用 offset=${head.first + n} 接着读`;
    return {
      content: `【${rel} ${where}（文件 ${formatBytes(r.size)}，太大，不能整份读${next}；offset=-100 看最后 100 行，search 找关键字${noNumbers}）】\n${numbered.join('\n')}`,
      summary: `${where} / ${formatBytes(r.size)}`,
    };
  }

  search(args = {}, { forceJs = false } = {}) {
    args = this.inWorkspace(args, 'path');
    const query = args.query == null ? '' : String(args.query);
    if (!query) return { error: '没有给出要搜索的文字' };
    // path 可以是目录，也可以是一个文件（第十二轮：原来给文件报「不是一个普通文件」，模型以为搜索坏了、改成一段段读）
    const dir = this.guard.resolveDirectory(args.path);
    const drafted = dir.reason === Reason.OK ? null : this.draftOf(args.path);
    const single = dir.reason === Reason.OK ? null : drafted ? { reason: Reason.OK, path: drafted } : this.guard.resolveReadable(args.path);
    if (dir.reason !== Reason.OK && single.reason !== Reason.OK) return { error: describe(dir.reason, args.path || '.') };
    const ic = Boolean(args.ignore_case);
    const needle = ic ? query.toLowerCase() : query;
    let regex = null;
    if (args.regex) {
      // 写错了照实说，不悄悄退回字面：那样搜不到，模型会以为真的没有
      try { regex = new RegExp(query, ic ? 'i' : ''); } catch (e) {
        return { error: `正则写错了：${e.message}（JavaScript 语法；忽略大小写用 ignore_case，不用 (?i)）` };
      }
    }
    const glob = args.glob ? compileGlob(args.glob) : null;
    if (args.glob && !glob) return { error: `glob 写错了：${args.glob}（比如 *.py、src/**/*.js、*.{js,ts}）` };
    const regexContext = regex ? vm.createContext({}) : null;
    // 上下文行和只列文件名（第二百零四轮，M9；默认都关）：命中先按 { file, lineNo, line } 记，最后再排版
    const around = Math.max(0, Math.min(5, Math.trunc(Number(args.context) || 0)));
    const filesOnly = Boolean(args.files_only);
    const rgFiles = !forceJs && !regex && !this.overlay && this.rg && /^[\x00-\x7F]+$/.test(query) && !/[\0\r\n]/.test(query) ? [] : null;
    const hits = [];
    let files = 0;
    let truncated = null;
    // 跳过了什么要说出来（第十六轮）：原来太大的、读不了的一声不吭地跳过 —— 「1 处」其实是「在能看的那些里 1 处」，
    // 模型据此下「别处没有」的结论
    const skipped = { huge: [], binary: [], denied: 0, ignored: 0 };
    const started = monotonic();
    const buf = Buffer.alloc(CHUNK_BYTES);      // 一次搜索共用一块（原来每个文件新分配 1MB，五万个文件就是五十 GB 的分配）
    const record = (file, lineNo, line, count = 1) => {
      // files_only：上限按文件数算，同一个文件的命中只计数（第二百零四轮暴力测试：一个文件 200 处就占满了上限，后面的文件看不到）
      if (filesOnly) {
        const last = hits[hits.length - 1];
        if (last && last.file === file) { last.count += count; return true; }
        if (hits.length >= SEARCH_MAX_HITS) { truncated = `有命中的文件太多，只列出了前 ${SEARCH_MAX_HITS} 个`; return false; }
        hits.push({ file, lineNo, line, count });
        return true;
      }
      if (hits.length >= SEARCH_MAX_HITS) { truncated = `命中太多，只列出了前 ${SEARCH_MAX_HITS} 条`; return false; }
      hits.push({ file, lineNo, line });
      return true;
    };
    /** 一段连续的行，firstNo 是第一行的行号。返回 false 就不用接着搜了 */
    const onLines = (file, firstNo, lines) => {
      if (regex) {
        const found = scanRegex(regexContext, regex, lines);
        if (!found) { truncated = `这个正则太慢（一段文字跑了 ${REGEX_BUDGET_MS / 1000} 秒还没完），停在这里。换个写法，比如不要嵌套的重复`; return false; }
        for (const i of found) if (!record(file, firstNo + i, lines[i])) return false;
        return true;
      }
      for (let i = 0; i < lines.length; i++) {
        if ((ic ? lines[i].toLowerCase() : lines[i]).includes(needle) && !record(file, firstNo + i, lines[i])) return false;
      }
      return true;
    };
    // 有草稿的文件搜草稿（草稿都是 UTF-8 文本，不大）
    const scanDraft = (file) => {
      const lines = this.overlay.get(file).toString('utf8').split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      onLines(file, 1, lines);
    };
    const scan = (file) => {
      if (rgFiles) { rgFiles.push(file); return; }
      if (this.overlay && this.overlay.has(file)) { scanDraft(file); return; }
      let fd;
      try { fd = fs.openSync(file, 'r'); } catch (e) { if (unreadable(e)) skipped.denied += 1; return; }
      try {
        let decoder = null;
        let pos = 0;
        let lineNo = 1;
        let rest = '';
        for (;;) {
          const n = fs.readSync(fd, buf, 0, CHUNK_BYTES, pos);
          if (n === 0) break;
          if (pos === 0) {
            const kind = classifyText(buf.subarray(0, n), { partial: n === CHUNK_BYTES });
            if (kind === 'binary') { skipped.binary.push(this.guard.display(file)); return; }
            // GBK 的文件按 GBK 解：原来当 UTF-8 解，里面的中文永远搜不到
            decoder = new TextDecoder(kind === 'gb18030' ? 'gb18030' : 'utf-8');
          }
          pos += n;
          const parts = (rest + decoder.decode(buf.subarray(0, n), { stream: true })).split('\n');
          rest = parts.pop();
          if (!onLines(file, lineNo, parts)) return;
          lineNo += parts.length;
        }
        if (rest) onLines(file, lineNo, [rest]);
      } catch (e) {
        if (unreadable(e)) skipped.denied += 1;
      } finally {
        fs.closeSync(fd);
      }
    };
    const useIgnore = !args.include_ignored;
    const relOf = (abs) => path.relative(this.root, abs).split(path.sep).join('/');
    const walk = (abs, rules) => {
      let names;
      try { names = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { if (unreadable(e)) skipped.denied += 1; return; }
      for (const d of names) {
        if (truncated) return;
        const child = path.join(abs, d.name);
        if (d.isSymbolicLink()) continue;
        if (d.isDirectory()) {
          if (SKIPPED_DIRS.has(d.name)) continue;
          if (useIgnore && isIgnored(rules, child, true)) { skipped.ignored += 1; continue; }
          walk(child, useIgnore ? rules.concat(rulesIn(child)) : rules);
          continue;
        }
        if (!this.guard.extensionAllowed(child)) continue;
        if (glob && !glob(relOf(child))) continue;
        if (useIgnore && isIgnored(rules, child, false)) { skipped.ignored += 1; continue; }
        let st;
        try { st = fs.statSync(child); } catch { continue; }
        if (st.size > SEARCH_STREAM_MAX_BYTES) { skipped.huge.push(`${this.guard.display(child)}（${formatBytes(st.size)}）`); continue; }
        if (++files > SEARCH_MAX_FILES) { truncated = `文件太多，只搜了前 ${SEARCH_MAX_FILES} 个`; return; }
        if (monotonic() - started > SEARCH_TIME_BUDGET_MS) { truncated = `搜了 ${SEARCH_TIME_BUDGET_MS / 1000} 秒（${files - 1} 个文件）还没搜完，先停在这里`; return; }
        scan(child);
      }
    };
    // 明确指定的 path 就是要搜它：它自己被忽略也照搜（走下去的时候规则照样算）
    if (single) scan(single.path); else walk(dir.path, useIgnore ? rulesAt(dir.path) : []);
    // 新建的草稿磁盘上还没有，走目录时看不到
    if (!single && this.overlay) {
      for (const abs of this.overlay.keys()) {
        if (!truncated && !fs.existsSync(abs) && (abs + path.sep).startsWith(dir.path + path.sep) && (!glob || glob(relOf(abs)))) scanDraft(abs);
      }
    }
    if (rgFiles) {
      const fast = searchWithRipgrep({ rg: this.rg, files: rgFiles, query, ignoreCase: ic, filesOnly,
        timeoutMs: Math.max(1, SEARCH_TIME_BUDGET_MS - (monotonic() - started)) });
      if (!fast) return this.search(args, { forceJs: true });
      for (const h of fast.hits) if (!record(h.file, h.lineNo, h.line, h.count || 1)) break;
    }
    const body = hits.length ? this.formatHits(hits, { around, filesOnly }) : '（没有找到）';
    const notes = [];
    // 截断必须说出来：模型把「80 条」当成「一共 80 条」就会给出错误结论
    if (truncated) notes.push(`${truncated} —— 这不是全部结果，请缩小范围再搜`);
    if (skipped.huge.length) notes.push(`跳过了 ${skipped.huge.length} 个太大的文件（超过 ${formatBytes(SEARCH_STREAM_MAX_BYTES)}）：${skipped.huge.slice(0, 5).join('、')} —— 那里面有没有，没搜`);
    if (skipped.binary.length) notes.push(`跳过了 ${skipped.binary.length} 个二进制文件：${skipped.binary.slice(0, 5).join('、')}`);
    if (skipped.denied) notes.push(`有 ${skipped.denied} 个文件 / 目录没有读权限，没搜到里面`);
    if (skipped.ignored) notes.push(`.gitignore 忽略了 ${skipped.ignored} 个文件 / 目录，没搜；要搜它们给 include_ignored: true`);
    // 字面没搜到，query 又像正则：多半是想按正则找（评测里 210 次搜索 28 次是空的）
    if (!hits.length && !regex && /[\\^$*+?()[\]{}|]/.test(query)) notes.push('query 是按字面找的；要按正则找给 regex: true');
    const partial = truncated || skipped.huge.length || skipped.denied;
    return { content: notes.length ? `${body}\n${notes.map((n) => `（${n}）`).join('\n')}` : body,
      summary: `${hits.length} 处${truncated ? '（已截断）' : partial ? '（有没搜到的）' : ''}` };
  }

  /**
   * 搜索结果排版：默认「路径:行号: 内容」一行一处（和原来一字不差）；files_only 只列文件和处数；
   * around > 0 时前后各带几行，上下文行「路径-行号- 」，挨着 / 重叠的合成一段，段之间 --（rg -C 的样子）。
   */
  formatHits(hits, { around = 0, filesOnly = false } = {}) {
    const cut = (line) => (line.length > SEARCH_MAX_LINE_CHARS ? `${line.slice(0, SEARCH_MAX_LINE_CHARS)}…` : line).trimEnd();
    // 保留缩进：模型常把搜到的那行直接拿去当 old_string，去掉缩进就对不上了
    if (filesOnly) return hits.map((h) => `${this.guard.display(h.file)}（${h.count} 处）`).join('\n');
    if (!around) return hits.map((h) => `${this.guard.display(h.file)}:${h.lineNo}: ${cut(h.line)}`).join('\n');
    const out = [];
    let listed = 0;   // 已经排进去的命中数（截断时说「前 N 处」）
    const byFile = new Map();
    for (const h of hits) { if (!byFile.has(h.file)) byFile.set(h.file, []); byFile.get(h.file).push(h); }
    for (const [file, list] of byFile) {
      const all = this.linesOf(file);
      const shown = this.guard.display(file);
      const hit = new Set(list.map((h) => h.lineNo));
      let lastEnd = -1;
      for (const h of list) {
        listed += 1;
        const from = Math.max(1, h.lineNo - around);
        const to = Math.min(all ? all.length : h.lineNo, h.lineNo + around);
        if (from > lastEnd + 1 && out.length) out.push('--');
        for (let n = Math.max(from, lastEnd + 1); n <= to; n++) {
          const text = all ? all[n - 1] : h.line;
          out.push(hit.has(n) ? `${shown}:${n}: ${cut(text)}` : `${shown}-${n}- ${cut(text)}`);
        }
        lastEnd = Math.max(lastEnd, to);
        // 带上下文的输出整体封顶（第二百零四轮暴力测试：80 处 × 11 行 = 近 800 行）：停在完整的一段后面，说出来
        if (out.length >= SEARCH_CONTEXT_MAX_LINES) {
          out.push(`（带上下文的结果太长，只列出了前 ${listed} 处（一共 ${hits.length} 处）；缩小范围、减小 context，或者先用 files_only 看在哪些文件里）`);
          return out.join('\n');
        }
      }
    }
    return out.join('\n');
  }

  /** 取上下文用：一个文件的全部行（草稿优先，按搜的时候一样的编码解）。读不了给 null（就只给命中那一行） */
  linesOf(file) {
    try {
      const buf = this.overlay && this.overlay.has(file) ? this.overlay.get(file) : fs.readFileSync(file);
      const kind = classifyText(buf);
      const text = kind === 'gb18030' ? new TextDecoder('gb18030').decode(buf) : buf.toString('utf8');
      const lines = text.split('\n');
      if (text.endsWith('\n')) lines.pop();
      return lines;
    } catch { return null; }
  }

  /** 按文件名找文件，只返回路径。上限 GLOB_MAX，多了就停并说出来。 */
  glob(args = {}) {
    args = this.inWorkspace(args, 'path');
    const pattern = args.pattern == null ? '' : String(args.pattern).trim();
    if (!pattern) return { error: '没有给出 pattern（比如 *.java、src/**/*Test.java）' };
    const match = compileGlob(pattern);
    if (!match) return { error: `pattern 写错了：${pattern}（比如 *.py、src/**/*.js、*.{js,ts}）` };
    const dir = this.guard.resolveDirectory(args.path || '.');
    if (dir.reason !== Reason.OK) return { error: describe(dir.reason, args.path || '.') };
    const hits = [];
    let truncated = null;
    const useIgnore = !args.include_ignored;
    const relOf = (abs) => path.relative(this.root, abs).split(path.sep).join('/');
    const started = monotonic();
    const consider = (abs) => {
      const rel = relOf(abs);
      if (!match(rel)) return;
      if (hits.length >= GLOB_MAX) { truncated = `匹配太多，只列出了前 ${GLOB_MAX} 个`; return; }
      hits.push(this.guard.display(abs));
    };
    const walk = (abs, rules) => {
      if (truncated) return;
      if (monotonic() - started > SEARCH_TIME_BUDGET_MS) { truncated = `找了 ${SEARCH_TIME_BUDGET_MS / 1000} 秒还没找完，先停在这里`; return; }
      let names;
      try { names = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
      for (const d of names) {
        if (truncated) return;
        const child = path.join(abs, d.name);
        if (d.isSymbolicLink()) continue;
        if (d.isDirectory()) {
          if (SKIPPED_DIRS.has(d.name)) continue;
          if (useIgnore && isIgnored(rules, child, true)) continue;
          walk(child, useIgnore ? rules.concat(rulesIn(child)) : rules);
          continue;
        }
        if (!d.isFile() || !this.guard.extensionAllowed(child)) continue;
        if (useIgnore && isIgnored(rules, child, false)) continue;
        consider(child);
      }
    };
    walk(dir.path, useIgnore ? rulesAt(dir.path) : []);
    if (this.overlay) {
      const prefix = dir.path.endsWith(path.sep) ? dir.path : dir.path + path.sep;
      for (const abs of this.overlay.keys()) {
        if (truncated) break;
        if (abs !== dir.path && !abs.startsWith(prefix)) continue;
        if (fs.existsSync(abs)) continue;
        if (!this.guard.extensionAllowed(abs)) continue;
        consider(abs);
      }
    }
    hits.sort();
    const body = hits.length ? hits.join('\n') : '（没有找到）';
    const note = truncated ? `\n（${truncated} —— 这不是全部，请把 pattern 写窄一点）` : '';
    return { content: body + note, summary: `${hits.length} 个${truncated ? '（已截断）' : ''}` };
  }

  // ── 写 ────────────────────────────────────────────────────────────────

  /**
   * 落在 .zhiqu / .git 里就返回那个目录名。大小写不敏感：macOS 默认的文件系统上 .ZHIQU 就是 .zhiqu。
   * **逐段看**（第二百八十四轮修的）：原来只看第一段，`sub/.git/hooks/pre-commit`（嵌套仓库的钩子）
   * 就漏过去了 —— 写进去的话，下次 git commit 在沙箱外、以用户全部权限跑它。
   */
  protectedDir(abs) {
    for (const seg of realRelative(this.root, abs).split('/')) {
      const low = seg.toLowerCase();
      if (PROTECTED_DIRS.has(low)) return low;
    }
    return null;
  }

  protectedError(dir, rel, verb) {
    return dir === '.zhiqu'
      ? `${rel} 在 .zhiqu 里 —— 那是命令行自己的配置（允许的命令、MCP 服务器、系统内容），不能由你来${verb}。要改的话，把要改成什么告诉用户，让用户自己改。`
      : `${rel} 在 .git 里 —— 那是版本库本身，不能由你来${verb}。`;
  }

  /** write_file：整份写入 / 追加 */
  prepareWrite(args = {}) {
    return this.prepareChange(args, false);
  }

  /** edit_file：把一段原文换成新的 */
  prepareEdit(args = {}) {
    return this.prepareChange(args, true);
  }

  /** 要改的这个文件：路径、保护目录、大小、编码。write_file、edit_file、apply_patch 同一套 */
  changeTarget(given) {
    const w = this.guard.resolveWritable(given, { allowExtension: Boolean(autorunReason(given, null, 'x')) });
    if (w.reason !== Reason.OK) return { error: describe(w.reason, given, this.guard.maxFileBytes) };
    const rel = this.guard.display(w.path);
    const guarded = this.protectedDir(w.path);
    if (guarded) return { error: this.protectedError(guarded, rel, '改') };
    const drafted = Boolean(this.overlay && this.overlay.has(w.path));
    const exists = drafted || fs.existsSync(w.path);
    // 太大的文件只能分段读，也就不能改（先读进整个文件再拒绝，几百 MB 就白占了内存）
    if (!drafted && exists && fs.statSync(w.path).size > this.guard.maxFileBytes) {
      return { error: `${this.guard.display(w.path)} 太大（${formatBytes(fs.statSync(w.path).size)}，超过 ${formatBytes(this.guard.maxFileBytes)}）：只能分段读，不能用 write_file / edit_file 改` };
    }
    const current = drafted ? this.overlay.get(w.path) : exists ? fs.readFileSync(w.path) : null;
    const currentKind = current ? classifyText(current) : 'utf8';
    if (currentKind !== 'utf8') {
      return { error: `${this.guard.display(w.path)} 不是 UTF-8 编码（${ENCODING_NAME[currentKind] || '二进制'}）：用 write_file / edit_file 改会把整个文件的编码换掉，原来的中文就成了乱码。先和用户确认要不要转成 UTF-8（比如 iconv -f GB18030 -t UTF-8），转好再改` };
    }
    return { w, rel, exists, current, currentText: current ? current.toString('utf8') : '', known: this.known.get(rel) };
  }

  /** 被谁改过：登记表里最后写它的是别人、而且磁盘上就是那一版，说是谁；否则照旧「可能是用户」 */
  changedBy(rel, current) {
    const last = this.lastWriters.get(rel);
    if (last && last.who !== this.writer && last.hash === sha(current)) {
      return last.who ? `被子 agent ${last.who} 改过了（${last.who} 刚改过它；它可能还在改，先 wait_agent 或者分开改的范围）` : '被主 agent 改过了';
    }
    return '被改过了（可能是用户在编辑器里改的）';
  }

  /** 记下是谁写的 */
  noteWriter(rel, text) {
    this.lastWriters.set(rel, { who: this.writer, hash: sha(Buffer.from(text, 'utf8')) });
  }

  /** 读过、之后没被别人改过（没有这个文件不用读） */
  staleError({ exists, known, rel, current }) {
    if (!exists) return null;
    if (!known) return `改动一个已存在的文件之前必须先 read_file 读过它：${rel}。没读过就改，是拿想象中的内容覆盖真实内容。`;
    if (known.hash !== sha(current)) return `${rel} 在你读过之后${this.changedBy(rel, current)}，请重新 read_file 再改。`;
    return null;
  }

  /** 两个工具后面是同一套检查：读过、没被别人改过、读全了才能整份写、UTF-8、大小 */
  /**
   * 压缩拿走了整份内容的文件，降成「没读全」（第二百轮，M6）：原来 known.full 一直是 true，模型可以凭记忆整份重写一个早就看不到的文件。
   * hash 留着：edit_file 只要求读过、没被别处改过，照常能用；整份重写要先重新 read_file。
   */
  forgetUnseen({ reads = new Set(), writes = [] } = {}) {
    const seen = new Set(reads);
    for (const p of writes) {
      const rel = this.inWorkspace({ path: p }, 'path').path;
      const w = this.guard.resolveWritable(rel);
      if (w && w.path) seen.add(this.guard.display(w.path));
    }
    let n = 0;
    for (const [rel, k] of this.known) {
      if (k.full && !seen.has(rel)) { this.known.set(rel, { ...k, full: false }); n++; }
    }
    return n;
  }

  prepareChange(args, replacing) {
    args = this.inWorkspace(args, 'path');
    const target = this.changeTarget(args.path);
    if (target.error) return target;
    const { w, rel, exists, current, currentText, known } = target;
    // 参数给错了工具：拒绝、说该用哪一个，不猜着做 —— 原来分不清要整份写还是替换，按替换做、new_string 缺了当成空，
    // 一声不响删代码（第八十六轮，见 edit.js）
    if (!replacing && (args.old_string != null || args.new_string != null)) return { error: describeEditError({ kind: 'wrong_tool' }, rel) };
    if (replacing && args.content != null) return { error: describeEditError({ kind: 'with_content' }, rel) };
    const appending = !replacing && Boolean(args.append);
    const stale = this.staleError(target);
    if (stale) return { error: stale };
    if (exists) {
      if (!replacing && !appending && !known.full) {
        return { error: `${rel} 你只读了一部分，整份重写会把没读到的部分冲掉。请用 edit_file 只改要改的那一段，或者先把全文读完。` };
      }
    }
    let newText;
    let kind;
    let replaced = 0;
    let lenient = null;
    if (replacing) {
      if (!exists) return { error: `edit_file 只能改已存在的文件：${rel} 不存在。新建文件用 write_file。` };
      // 规矩在 edit.js（用例表 conformance/text-edit.json）
      const r = applyEdit(currentText, args.old_string, args.new_string, { replaceAll: Boolean(args.replace_all) });
      if (r.error) return { error: describeEditError(r.error, rel), unchanged: r.error.kind === 'no_change' };
      newText = r.text;
      replaced = r.replaced;
      lenient = r.lenient || null;
      kind = 'replace';
    } else {
      if (args.content == null) return { error: 'write_file 要给 content：整份写入的内容（append=true 时是要追加的内容）。改一段用 edit_file。' };
      newText = appending ? currentText + String(args.content) : String(args.content);
      kind = appending && exists ? 'append' : (exists ? 'overwrite' : 'create');
    }
    const bytes = Buffer.byteLength(newText, 'utf8');
    if (bytes > this.guard.maxFileBytes) {
      return { error: `写完之后 ${rel} 会有 ${bytes} 字节，超过 ${this.guard.maxFileBytes} 字节的上限。请拆成几个文件。` };
    }
    return {
      rel, abs: w.path, kind, replaced, lenient, creating: !exists, oldText: currentText, newText, baseline: current ? sha(current) : null,
      newDirectories: exists ? [] : this.guard.missingParents(args.path),
    };
  }

  commitWrite(prep) {
    const now = fs.existsSync(prep.abs) ? sha(fs.readFileSync(prep.abs)) : null;
    if (now !== prep.baseline) {
      return { error: `${prep.rel} 在确认期间被改过了，没有写入。请重新读一遍再改。` };
    }
    fs.mkdirSync(path.dirname(prep.abs), { recursive: true });
    const tmp = writeTemp(prep.abs, prep.newText);
    try {
      keepMode(prep.abs, tmp);
      fs.renameSync(tmp, prep.abs);      // 临时文件 + 改名：中途失败不会留下半截源码
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* 已经改名走了 */ }
    }
    this.known.set(prep.rel, { hash: sha(Buffer.from(prep.newText, 'utf8')), full: true });
    this.noteWriter(prep.rel, prep.newText);
    const { added, removed } = diffStat(prep.oldText, prep.newText);
    const lines = lineCount(prep.newText);
    const what = { create: '已新建', overwrite: '已重写', append: '已追加到', replace: '已修改' }[prep.kind];
    const dirs = prep.newDirectories.length ? `，连同新建目录 ${prep.newDirectories.join('、')}` : '';
    const times = (prep.replaced > 1 ? `，替换了 ${prep.replaced} 处` : '') + lenientNote(prep.lenient);
    // 写完立刻查语法（JSON / JS）：写坏了当场说，不等它接着写别的、跑起来才发现（见 syntax.js）
    const syntax = syntaxProblem(prep.abs, prep.rel, prep.newText);
    const warn = syntax ? `\n⚠ 写进去的内容有语法错误 —— 先修好它再做别的：\n${syntax}` : '';
    return { content: `${what} ${prep.rel}${dirs}（+${added} -${removed}${times}，现在共 ${lines} 行）${warn}`, summary: `+${added} -${removed}`, added, removed, syntax };
  }

  // ── 补丁 ────────────────────────────────────────────────────

  /**
   * apply_patch：一次改多个文件。这一步把所有文件的结果都算好、查完，一个字节都不动；哪个文件不行，整个补丁都不打。
   * 每个文件的规矩和 write_file / edit_file / delete_file 同一套。
   */
  preparePatch(args = {}) {
    const parsed = parsePatch(args.patch);
    if (parsed.error) return { error: describePatchError(parsed.error) };
    const writes = [];
    const deletes = [];
    const seen = new Set();
    const once = (abs, rel) => {
      if (seen.has(abs)) return `${rel} 在补丁里出现了不止一次，一个文件都没改。同一个文件的改动写在一个 *** Update File 里。`;
      seen.add(abs);
      return null;
    };
    const fits = (rel, text) => {
      const bytes = Buffer.byteLength(text, 'utf8');
      return bytes > this.guard.maxFileBytes ? `写完之后 ${rel} 会有 ${bytes} 字节，超过 ${this.guard.maxFileBytes} 字节的上限，一个文件都没改。请拆成几个文件。` : null;
    };
    const nothing = (message) => ({ error: `${message}（补丁整个没打，一个文件都没改）` });
    for (const op of parsed.ops) {
      const given = this.inWorkspace({ path: op.path }, 'path').path;
      if (op.type === 'delete') {
        const d = this.prepareDelete({ path: given });
        if (d.error) return nothing(d.error);
        const dup = once(d.abs, d.rel);
        if (dup) return { error: dup };
        deletes.push(d);
        continue;
      }
      const target = this.changeTarget(given);
      if (target.error) return nothing(target.error);
      const dup = once(target.w.path, target.rel);
      if (dup) return { error: dup };
      if (op.type === 'add') {
        if (target.exists) return nothing(`${target.rel} 已经存在，不能 Add File。要改它用 *** Update File（先 read_file 读过）`);
        const tooBig = fits(target.rel, op.content);
        if (tooBig) return { error: tooBig };
        writes.push({ rel: target.rel, abs: target.w.path, kind: 'create', replaced: 0, creating: true, oldText: '', newText: op.content, baseline: null,
          newDirectories: this.guard.missingParents(given) });
        continue;
      }
      if (!target.exists) return nothing(`${target.rel} 不存在，不能 Update File。新建用 *** Add File`);
      const stale = this.staleError(target);
      if (stale) return nothing(stale);
      const hunks = op.hunks.filter((h) => h.lines.length);
      const r = hunks.length ? applyHunks(target.currentText, hunks) : { text: target.currentText };
      if (r.error) return { error: describePatchError(r.error, target.rel), unchanged: r.error.kind === 'no_change' };
      const tooBig = fits(target.rel, r.text);
      if (tooBig) return { error: tooBig };
      if (op.moveTo) {
        const destGiven = this.inWorkspace({ path: op.moveTo }, 'path').path;
        const dest = this.changeTarget(destGiven);
        if (dest.error) return nothing(dest.error);
        if (dest.exists) return nothing(`${dest.rel} 已经存在，不能改名过去`);
        const dupDest = once(dest.w.path, dest.rel);
        if (dupDest) return { error: dupDest };
        const d = this.prepareDelete({ path: given });
        if (d.error) return nothing(d.error);
        deletes.push(d);
        writes.push({ rel: dest.rel, abs: dest.w.path, kind: 'create', replaced: 0, creating: true, oldText: target.currentText, newText: r.text, baseline: null,
          newDirectories: this.guard.missingParents(destGiven), movedFrom: target.rel });
      } else {
        writes.push({ rel: target.rel, abs: target.w.path, kind: 'replace', replaced: 0, creating: false, oldText: target.currentText, newText: r.text, baseline: sha(target.current), newDirectories: [] });
      }
    }
    return { writes, deletes, files: writes.length + deletes.length - writes.filter((w) => w.movedFrom).length };
  }

  /** 写完之后那一句话 + 语法检查。真写和草稿共用 */
  patchLines(prep) {
    const lines = [];
    const syntax = [];
    let added = 0;
    let removed = 0;
    for (const w of prep.writes) {
      const d = diffStat(w.oldText, w.newText);
      added += d.added;
      removed += d.removed;
      lines.push(`${w.movedFrom ? `${w.movedFrom} → ` : ''}${w.rel}（+${d.added} -${d.removed}）`);
      const problem = syntaxProblem(w.abs, w.rel, w.newText);
      if (problem) syntax.push(`⚠ ${w.rel} 写进去的内容有语法错误 —— 先修好它再做别的：\n${problem}`);
    }
    return { lines, syntax, added, removed };
  }

  /**
   * 真写：先对一遍（确认期间被改过就一个都不动）；先全写成临时文件，再一起改名，再删；中间任何一步出错全部退回。
   */
  commitPatch(prep) {
    for (const x of [...prep.writes, ...prep.deletes]) {
      const now = fs.existsSync(x.abs) ? sha(fs.readFileSync(x.abs)) : null;
      if (now !== x.baseline) return { error: `${x.rel} 在确认期间被改过了，一个文件都没改。请重新读一遍再改。` };
    }
    const temps = [];
    const madeDirs = [];
    const renamed = [];
    const trashed = [];
    try {
      for (const w of prep.writes) {
        const made = fs.mkdirSync(path.dirname(w.abs), { recursive: true });
        if (made) madeDirs.push(made);
        const tmp = writeTemp(w.abs, w.newText);
        temps.push(tmp);
      }
      prep.writes.forEach((w, i) => {
        const backup = fs.existsSync(w.abs) ? fs.readFileSync(w.abs) : null;
        keepMode(w.abs, temps[i]);
        fs.renameSync(temps[i], w.abs);
        renamed.push({ w, backup });
      });
      for (const d of prep.deletes) {
        const r = this.commitDelete(d);
        if (r.error) throw new Error(r.error);
        trashed.push({ d, where: path.join(this.root, ...r.trashed.split('/')), shown: r.trashed });
      }
    } catch (e) {
      for (const { d, where } of trashed.reverse()) {
        try { fs.renameSync(where, d.abs); this.known.set(d.rel, { hash: d.baseline, full: true }); } catch { /* 下面说 */ }
      }
      for (const { w, backup } of renamed.reverse()) {
        try { if (backup) fs.writeFileSync(w.abs, backup); else fs.rmSync(w.abs, { force: true }); } catch { /* 下面说 */ }
      }
      for (const t of temps) { try { fs.rmSync(t, { force: true }); } catch { /* 已经改名走了 */ } }
      for (const dir of madeDirs.reverse()) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 留个空目录不要紧 */ } }
      return { error: `打补丁时出错（${e.message}），已经全部退回，一个文件都没改。` };
    }
    for (const w of prep.writes) { this.known.set(w.rel, { hash: sha(Buffer.from(w.newText, 'utf8')), full: true }); this.noteWriter(w.rel, w.newText); }
    const { lines, syntax, added, removed } = this.patchLines(prep);
    const gone = trashed.filter(({ d }) => !prep.writes.some((w) => w.movedFrom === d.rel)).map(({ d, shown }) => `${d.rel}（已删除，挪进了 ${shown}）`);
    const body = [...lines, ...gone].map((l) => `  ${l}`).join('\n');
    return { content: `补丁已打上（${prep.files} 个文件）：\n${body}${syntax.length ? `\n${syntax.join('\n')}` : ''}`,
      summary: `${prep.files} 个文件 +${added} -${removed}`, changed: [...prep.writes.map((w) => w.rel), ...prep.deletes.map((d) => `${d.rel}（已删除）`)], syntax: syntax[0] };
  }

  // ── 删除 ──────────────────────────────────────────────────────────────

  /**
   * 删除也分两步（中间是权限这一关）。规矩和改文件一样：这段会话里读过或写过、之后没被别人改过才能删 ——
   * 没看过就删，和没读过就改一样，是拿想象中的文件做决定。
   * 路径的判定就是写入那一套（工作区内、不跟软链、只许普通文件、扩展名白名单），外加 .git / .zhiqu 里的不许删。
   */
  prepareDelete(args = {}) {
    args = this.inWorkspace(args, 'path');
    const w = this.guard.resolveWritable(args.path);
    if (w.reason !== Reason.OK) return { error: describe(w.reason, args.path, this.guard.maxFileBytes) };
    const rel = this.guard.display(w.path);
    const guarded = this.protectedDir(w.path);
    if (guarded) return { error: this.protectedError(guarded, rel, '删') };
    if (!fs.existsSync(w.path)) return { error: `${rel} 不存在，没什么可删的。` };
    const current = fs.readFileSync(w.path);
    const known = this.known.get(rel);
    if (!known) return { error: `删除一个文件之前必须先 read_file 看过它：${rel}。没看过就删，是拿想象中的文件做决定。` };
    if (known.hash !== sha(current)) return { error: `${rel} 在你读过之后${this.changedBy(rel, current)}，请重新 read_file 看过再决定删不删。` };
    const held = tempScriptHold(this.root, rel);
    if (held) return { error: held };
    const text = current.toString('utf8');
    return { rel, abs: w.path, baseline: known.hash, lines: lineCount(text), bytes: current.length };
  }

  commitDelete(prep) {
    const now = fs.existsSync(prep.abs) ? sha(fs.readFileSync(prep.abs)) : null;
    if (now !== prep.baseline) return { error: `${prep.rel} 在确认期间被改过了，没有删除。请重新读一遍再决定。` };
    // 回收站必须在工作区里：.zhiqu 可能是软链（用户自己建的，或仓库里带的），
    // 直接往 .zhiqu/trash 挪会把文件移出工作区（第三百零一轮 F28）。指向外面时宁可不删。
    const zhiquDir = path.join(this.root, '.zhiqu');
    let trashBase = zhiquDir;
    try {
      const rootReal = fs.realpathSync(this.root);
      const zhiquReal = fs.realpathSync(zhiquDir);
      const inside = zhiquReal === rootReal || zhiquReal.startsWith(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep);
      if (!inside) return { error: '.zhiqu 是指向工作区外的软链，回收站不可用；没有删除。' };
      if (!fs.statSync(zhiquReal).isDirectory()) return { error: '.zhiqu 不是目录，回收站不可用；没有删除。' };
      trashBase = zhiquReal;
    } catch { /* .zhiqu 还不存在：下面 mkdir 会建一个真的 */ }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const trashed = path.join(trashBase, 'trash', stamp, ...prep.rel.split('/'));
    fs.mkdirSync(path.dirname(trashed), { recursive: true });
    fs.renameSync(prep.abs, trashed);   // 同一个卷里改名：不是抹掉，挪回来就恢复
    this.known.delete(prep.rel);
    const where = this.guard.display(trashed);
    return { content: `已删除 ${prep.rel}（挪进了 ${where}，要恢复就挪回原处）`, trashed: where };
  }

  // ── 运行 ──────────────────────────────────────────────────────────────

  prepareRun(args = {}) {
    args = this.inWorkspace(args, 'cwd');
    const argv = Array.isArray(args.args) ? args.args.map((a) => (a == null ? a : String(a))) : [];
    if (args.args != null && !Array.isArray(args.args)) {
      return { error: 'args 必须是数组，一项一个参数（不接受一整条 shell 命令）' };
    }
    // 行内代码只有有系统沙箱时才放开（第二百八十四轮）：没沙箱时它是在用户权限下跑的，
    // 参数检查看不到代码字符串里的路径（~/.ssh、~/.aws…）。
    const check = checkLocalCommand(this.commands, args.command, argv, { inlineCode: Boolean(this.sandbox) });
    if (check.refusal !== ExecRefusal.OK) {
      const deleting = /^(rm|del|erase|rmdir|unlink)$/i.test(String(args.command || '').trim());
      return { error: describeRefusal(check, this.commands) + (deleting ? '删除文件用 delete_file（一次一个，删掉的挪进 .zhiqu/trash/，能恢复）。' : '') };
    }
    const dir = this.guard.resolveDirectory(args.cwd);
    if (dir.reason !== Reason.OK) return { error: `工作目录不可用：${describe(dir.reason, args.cwd || '.')}` };
    const command = String(args.command).trim();
    const binary = resolveOnPath(command);
    if (!binary) return { error: `这台机器上找不到命令：${command}` };
    // git：终端里摆的是模型给的那条，真正跑的多几个关掉外部程序的参数和环境（gitLaunch）
    const git = command === 'git' ? gitLaunch(argv, os.devNull) : null;
    const launch = planLaunch({ command, binary, args: git ? git.args : argv });
    if (launch.error) return { error: launch.error };
    return { command, args: argv, binary: launch.binary, launchArgs: launch.args, env: git ? git.env : undefined, cwd: dir.path, cwdRel: this.guard.display(dir.path) };
  }

  prepareShell(args = {}) {
    args = this.inWorkspace(args, 'cwd');
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    if (!command) return { error: '没有给出要运行的命令（command 是一整条 shell 命令，字符串）' };
    const dir = this.guard.resolveDirectory(args.cwd);
    if (dir.reason !== Reason.OK) return { error: `工作目录不可用：${describe(dir.reason, args.cwd || '.')}` };
    return { command, cwd: dir.path, cwdRel: this.guard.display(dir.path), timeoutSeconds: args.timeout_seconds == null ? null : shellSeconds(args.timeout_seconds) };
  }

  /** unsandboxed：只有 ask 档用户当场点了才有（agent.js 的 shell 分支） */
  /** 这条命令的超时（没给 timeout_seconds 就是默认的） */
  shellTimeoutMs(prep) {
    return prep && prep.timeoutSeconds ? prep.timeoutSeconds * 1000 : this.execTimeoutMs;
  }

  /**
   * control：传进来的对象会多一个 background()（第二百四十轮，Ctrl+B）—— 把正在跑的这条交给后台任务，
   * 这里立刻回「已转到后台」，进程接着跑、进 /ps，模型用 shell_output 接着看。
   */
  async commitShell(prep, { policy = WORKSPACE_WRITE, unsandboxed = false, plainOptions = {}, signal, onOutput, control } = {}) {
    const directContainer = Boolean(this.sandbox && this.sandbox.kind === 'direct-container');
    const plain = unsandboxed || directContainer;
    if (!plain) {
      const why = browserInSandbox(prep.command);
      if (why) return { content: `$ ${prep.command}\n${why}`, summary: '没有运行', exitCode: 126, output: why, blocked: false, refused: true };
    }
    const launch = plain ? plainLaunch({ command: prep.command, ...plainOptions, reap: !directContainer })
      : sandboxedLaunch(this.sandbox, { command: prep.command, root: this.root, cwd: prep.cwd, policy, network: this.sandboxNetwork, home: this.home, sockets: this.sandboxSockets });
    const timeoutMs = this.shellTimeoutMs(prep);
    const inner = {};
    if (control) control.background = () => (inner.detach ? inner.detach((o) => this.jobs.adopt({ ...o, command: prep.command })) : { error: '这条命令已经结束了' });
    const shellLog = directContainer ? path.join(os.tmpdir(), `zhiqu-shell-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.log`) : null;
    const r = await runProcess({ binary: launch.binary, args: launch.args, cwd: prep.cwd, env: launch.env, timeoutMs, signal, onOutput, cleanupDir: launch.cleanupDir, control: inner, keepDescendants: directContainer, outputFile: shellLog });
    if (control) control.background = null;
    if (r.detached) {
      const secs = (r.millis / 1000).toFixed(1);
      return {
        detached: true,
        jobId: r.jobId,
        exitCode: null,
        output: r.output || '',
        summary: `转到后台：${r.jobId}`,
        content: `$ ${prep.command}${prep.cwdRel === '.' ? '' : `（在 ${prep.cwdRel}）`}\n用户按 Ctrl+B 把这条命令转到了后台（前台跑了 ${secs}s），编号 ${r.jobId}，它还在跑，没有被停掉。`
          + `\n用 shell_output 看它后面的输出、等它结束（wait_seconds），用 shell_stop 停掉。不要再跑一遍同一条命令。`
          + `\n转之前的输出：\n${r.output || '（还没有输出）'}`,
      };
    }
    return shellOutcome(prep, r, { boundary: describeBoundary({ policy, network: this.sandboxNetwork, kind: this.sandbox && this.sandbox.kind }), sandboxed: !plain });
  }

  /** background: true。起完等一小会儿：立刻失败的（端口被占、命令写错）当场看得到 */
  async startJob(prep, { policy = WORKSPACE_WRITE, unsandboxed = false, plainOptions = {}, signal } = {}) {
    const directContainer = Boolean(this.sandbox && this.sandbox.kind === 'direct-container');
    const plain = unsandboxed || directContainer;
    if (!plain) {
      const why = browserInSandbox(prep.command);
      if (why) return { error: why };
    }
    const launch = plain ? plainLaunch({ command: prep.command, ...plainOptions, reap: !directContainer })
      : sandboxedLaunch(this.sandbox, { command: prep.command, root: this.root, cwd: prep.cwd, policy, network: this.sandboxNetwork, home: this.home, sockets: this.sandboxSockets });
    const started = this.jobs.start({ ...launch, cwd: prep.cwd, command: prep.command });
    if (started.error) return { error: started.error };
    const snap = await this.jobs.read(started.id, { waitMs: START_WAIT_MS, signal });
    return { id: started.id, content: describeJob(snap, { boundary: describeBoundary({ policy, network: this.sandboxNetwork, direct: unsandboxed, kind: this.sandbox && this.sandbox.kind }) }), snap, policy };
  }

  async readJob(args = {}, { signal } = {}) {
    const wait = Math.min(Math.max(Number(args.wait_seconds) || 0, 0), MAX_WAIT_SECONDS);
    const snap = await this.jobs.read(String(args.id || ''), { waitMs: wait * 1000, signal });
    if (snap.error) return { error: snap.error };
    return { content: describeJob(snap, { boundary: describeBoundary({ network: this.sandboxNetwork }) }), snap };
  }

  async stopJob(args = {}) {
    const snap = await this.jobs.stop(String(args.id || ''));
    if (snap.error) return { error: snap.error };
    return { content: `已停止 ${describeJob(snap)}`, snap };
  }

  async commitRun(prep, { signal, onOutput } = {}) {
    const r = await runProcess({ binary: prep.binary, args: prep.launchArgs || prep.args, cwd: prep.cwd, env: prep.env, timeoutMs: this.execTimeoutMs, signal, onOutput });
    const line = [prep.command, ...prep.args].join(' ');
    const secs = (r.millis / 1000).toFixed(1);
    return {
      content: `$ ${line}${prep.cwdRel === '.' ? '' : `（在 ${prep.cwdRel}）`}\n退出码 ${r.exitCode}（${secs}s）\n${r.output || '（没有输出）'}`,
      summary: r.timedOut ? `超时（${secs}s）` : r.aborted ? '已中断' : `退出码 ${r.exitCode}（${secs}s）`,
      exitCode: r.exitCode,
      output: r.output,
    };
  }
}
