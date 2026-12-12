// 执行命令前的规则 —— 与服务器端 WorkspaceExecutor.check（Java）是同一套，共用 conformance/workspace-rules.json。
//
// 先说清楚它不是什么：白名单里有 python3 / node，允许它们就等于允许任意代码 —— 这一层关不住一段恶意脚本。
// 它真正守的是「只能跑用户看得见的代码」：
//   - 禁行内代码（-c / -e / --eval= / node -pe / python3 -Bc …）：否则模型可以把任意程序当成一个参数传进来；
//   - 禁 npm exec / x / create / init / dlx：它们会下载并运行别人的包；
//   - 参数不接受绝对路径与 ..：命令的作用范围跟着工作区走；
//   - 只接受命令名 + 参数数组，不接受 shell 字符串（没有管道、重定向、$(…)）。
// 命令行在这一套外面多放开两件（行内代码、git 的只读子命令），只在命令行那一层：见文件末尾的 checkLocalCommand。
// 放开行内代码要付的代价：那一层还得扫一遍代码内容 —— 里面不许删东西（删除只有 delete_file 一条路，见 DELETE_CALLS）。
export const ExecRefusal = Object.freeze({
  OK: 'OK', EMPTY: 'EMPTY', COMMAND_NOT_ALLOWED: 'COMMAND_NOT_ALLOWED', NULL_ARG: 'NULL_ARG',
  INLINE_CODE: 'INLINE_CODE', REMOTE_CODE: 'REMOTE_CODE', ABSOLUTE_PATH: 'ABSOLUTE_PATH', PARENT_ESCAPE: 'PARENT_ESCAPE',
  GIT_SUBCOMMAND: 'GIT_SUBCOMMAND', GIT_OPTION: 'GIT_OPTION',   // 只有命令行那一层（checkLocalCommand）会给
  INLINE_DELETE: 'INLINE_DELETE',   // 只有放开行内代码的那一层会给出（命令行 + 有系统沙箱）
});

export const DEFAULT_COMMANDS = ['java', 'javac', 'python3', 'python', 'node', 'npm', 'go', 'gcc', 'g++', 'cargo', 'mvn'];

const INLINE_CODE_FLAGS = new Set(['-c', '-e', '--eval', '--command', '--exec', '-command', '--execute',
  '-E', '--expression', '-i', '--interactive', '--print', '--call']);
// 各解释器自己的行内代码短参数（会被合写）。不能一刀切：go build -p 4、java -cp 都是正经参数。
const INLINE_SHORT_LETTERS = { node: 'epi', python: 'ci', python3: 'ci' };
const NPM_REMOTE_SUBCOMMANDS = new Set(['exec', 'x', 'create', 'init', 'dlx']);

/**
 * 删除只有一条路：delete_file（挪进 .zhiqu/trash/，能恢复）。
 *
 * `rm` 不在允许清单里，命令名那一层就挡住了；但行内代码是另一条路 ——
 * `python3 -c "import shutil; shutil.rmtree('x')"`、`node -e "fs.rmSync('x')"` 删掉就没了，
 * 绕过了「挪进回收站」这一步（审查报告 P2-3）。所以放开行内代码的那一层要再扫一遍内容。
 *
 * 扫的是**删除调用**，不是路径：路径扫不出来（路径藏在字符串里），能认出来的是「这个调用会删东西」。
 */
const DELETE_CALLS = [
  /\bfs\.(?:promises\.)?(?:rm|rmdir|unlink)(?:Sync)?\s*\(/,   // node: fs.rm / fs.rmSync / fs.promises.rm …
  /\b(?:rmSync|rmdirSync|unlinkSync)\s*\(/,                     // node: 解构出来的写法（const { rmSync } = require('fs')）
  /\bos\.(?:remove|unlink|rmdir|removedirs)\s*\(/,             // python
  /\bshutil\.rmtree\s*\(/,                                     // python
  /\.\s*(?:unlink|rmdir)\s*\(/,                                // python: Path('x').unlink()
  /\bos\.Remove(?:All)?\s*\(/,                                 // go
  /\bFiles\.delete(?:IfExists)?\s*\(/,                         // java
  /\bfile\.delete\s*\(/,                                       // java
  /(?:^|[\s;&|(])rm\s+(?:-[a-zA-Z]*[rf]|--[a-z-]*(?:recursive|force)[a-z-]*)/,   // shell: rm -rf / rm --recursive
];

/** 代码里有没有删东西：命中就返回认出来的那一段（给模型看：它要知道是哪儿被拒了）。 */
export function deleteCallIn(text) {
  const s = String(text || '');
  for (const re of DELETE_CALLS) {
    const m = re.exec(s);
    if (m) return m[0].trim();
  }
  return null;
}

/**
 * 这条命令里哪些参数是「行内代码」：行内代码开关（-c / -e / --eval…）后面的那些参数。
 * `--eval=…` 的代码写在同一个参数里（等号后面），合写的短参数（-pe、-Bc）后面是下一个参数。
 */
// node 的 --import / --experimental-loader 可以带 data: / http(s): 值，等于把一段没写进文件的代码跑起来。
// 这不是短参数合写，长参数带 = 的精确匹配也认不出来；单独判值的 URL scheme。
const CODE_URL_FLAGS = new Set(['--import', '--experimental-loader', '--loader']);
function codeUrlFlag(arg, next) {
  const eq = arg.indexOf('=');
  const flag = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
  if (!CODE_URL_FLAGS.has(flag)) return null;
  const value = eq > 0 ? arg.slice(eq + 1) : (next == null ? '' : String(next));
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) ? value : null;
}

function shortFlagCluster(arg, letters) {
  if (!letters || !arg.startsWith('-') || arg.startsWith('--')) return null;
  // 短参数可以合写、也可以把值贴在后面：python3 -cprint(1)、-Bcprint(1)、node -pfoo。
  // 第三百零一轮 F23：原来只认 /^-[A-Za-z]+$/，贴了值的写法整个被漏掉。
  const m = /^-([A-Za-z]+)/.exec(arg);
  if (!m) return null;
  const cluster = m[1];
  const at = [...cluster].findIndex((ch) => letters.includes(ch));
  if (at < 0) return null;
  return cluster.slice(at + 1) + arg.slice(1 + cluster.length);
}

function inlineCodeArgs(name, list) {
  const letters = INLINE_SHORT_LETTERS[name] || '';
  for (let i = 0; i < list.length; i++) {
    const arg = String(list[i]);
    const flag = arg.startsWith('--') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (INLINE_CODE_FLAGS.has(flag)) {
      const eq = arg.indexOf('=');
      return eq >= 0 ? [arg.slice(eq + 1), ...list.slice(i + 1)] : list.slice(i + 1);
    }
    const codeUrl = codeUrlFlag(arg, list[i + 1]);
    if (codeUrl !== null) return [codeUrl, ...list.slice(i + 1)];
    const rest = shortFlagCluster(arg, letters);
    if (rest !== null) {
      // 贴了值就把余下的当代码；没贴值（-pe / -Bc）代码在后面的参数里。
      return rest ? [rest, ...list.slice(i + 1)] : list.slice(i + 1);
    }
  }
  return [];
}

function escapesUp(arg) {
  const parts = arg.replace(/\\/g, '/').split('/');
  const stack = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return true;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return false;
}

/** inlineCode：命令行自己那一层放开行内代码（见 checkLocalCommand）；服务器端和一致性用例走默认的不放 */
export function checkCommand(allowedCommands, command, args, { inlineCode = false } = {}) {
  const name = command == null ? '' : String(command).trim();
  if (name === '') return { refusal: ExecRefusal.EMPTY };
  if (!allowedCommands.includes(name)) return { refusal: ExecRefusal.COMMAND_NOT_ALLOWED, arg: name };
  const list = Array.isArray(args) ? args : [];
  if (name === 'npm' && list.length && list[0] != null && NPM_REMOTE_SUBCOMMANDS.has(String(list[0]))) {
    return { refusal: ExecRefusal.REMOTE_CODE, arg: String(list[0]) };
  }
  const letters = inlineCode ? '' : INLINE_SHORT_LETTERS[name] || '';
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (raw == null) return { refusal: ExecRefusal.NULL_ARG };
    const arg = String(raw);
    const flag = arg.startsWith('--') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (!inlineCode && INLINE_CODE_FLAGS.has(flag)) return { refusal: ExecRefusal.INLINE_CODE, arg };
    if (codeUrlFlag(arg, list[i + 1]) !== null) return { refusal: ExecRefusal.INLINE_CODE, arg };
    // letters 非空才查短参数；cluster 里只要有会执行代码的字母就拒，不管值是不是贴在后面（F23）。
    if (letters && shortFlagCluster(arg, letters) !== null) {
      return { refusal: ExecRefusal.INLINE_CODE, arg };
    }
    if (arg.startsWith('/') || arg.startsWith('~') || /^[A-Za-z]:[\\/]/.test(arg) || arg.startsWith('\\\\')) {
      return { refusal: ExecRefusal.ABSOLUTE_PATH, arg };
    }
    if (escapesUp(arg)) return { refusal: ExecRefusal.PARENT_ESCAPE, arg };
  }
  // 放开行内代码的那一层（命令行 + 有系统沙箱）：代码里不许删东西 —— 删除只有 delete_file 一条路（挪进回收站）
  if (inlineCode) {
    for (const code of inlineCodeArgs(name, list)) {
      const hit = deleteCallIn(code);
      if (hit) return { refusal: ExecRefusal.INLINE_DELETE, arg: hit };
    }
  }
  return { refusal: ExecRefusal.OK };
}

export function describeRefusal(check, allowedCommands) {
  switch (check.refusal) {
    case ExecRefusal.EMPTY: return '没有给出要执行的命令';
    case ExecRefusal.COMMAND_NOT_ALLOWED: return `命令不在允许清单里：${check.arg}（允许的是 ${allowedCommands.join('、')}；只接受命令名，不接受路径或 shell 语句）`;
    case ExecRefusal.NULL_ARG: return '参数里有空值';
    case ExecRefusal.INLINE_CODE: return `不接受行内代码参数 ${check.arg} —— 只能执行工作区里已经存在的文件，那样用户才看得到要跑的是什么。先用 write_file 把代码写成文件再运行`;
    case ExecRefusal.REMOTE_CODE: return `不接受 npm ${check.arg} —— 它会下载并运行别人的包，那段代码用户没看过`;
    case ExecRefusal.ABSOLUTE_PATH: return `参数不接受绝对路径：${check.arg}`;
    case ExecRefusal.PARENT_ESCAPE: return `参数不接受跳出工作区的路径：${check.arg}`;
    case ExecRefusal.GIT_SUBCOMMAND: return `只能跑 git 的 ${GIT_READ_ONLY.join(' / ')}（只读；第一个参数就是子命令，前面不接受 -c、-C 这类全局参数）：${check.arg || '（没有子命令）'}`;
    case ExecRefusal.GIT_OPTION: return `git 不接受这个参数：${check.arg}（会写文件或者叫起别的程序）`;
    case ExecRefusal.INLINE_DELETE: return `行内代码里不能删东西（${check.arg}）—— 删除只有一条路：delete_file（一次一个，删掉的挪进 .zhiqu/trash/，要恢复挪回来就行）。`;
    default: return '';
  }
}

// ── 命令行自己多放开的两件（第八十七轮，2026-10-31 用户定的）──────────────────────────
// 服务器端的工作区照旧（上面那份 checkCommand，一致性用例只管它）：那边跑在服务器上，「只能跑用户看过的文件」是唯一真正的安全判定。
// 命令行跑在用户自己的电脑上，跑之前整条命令（连同行内的那段代码）都摆在终端里 —— ask 档逐条问，auto 档照样打出来：
//   - 行内代码（python3 -c、node -e …）放开：评测里被拒 12 次，每次多花「写文件 → 跑 → 删」两轮，那段代码用户照样看得见；
//   - git 只放只读的 status / diff / log：子命令前面不许有全局参数（-c、-C、--git-dir…，第一个参数就得是子命令），
//     会写文件、会叫别的程序的几个参数不认；真正跑的时候还要关掉仓库配置能叫起来的程序（见 gitLaunch）。
export const LOCAL_DEFAULT_COMMANDS = [...DEFAULT_COMMANDS, 'git'];
export const GIT_READ_ONLY = ['status', 'diff', 'log'];
const GIT_REFUSED_FLAGS = new Set(['--output', '--ext-diff', '--textconv', '--show-signature']);

/**
 * inlineCode：**有系统沙箱时**才放开行内代码。
 * 没有沙箱时那行代码是在用户自己的权限下跑的 —— `python3 -c "print(open('~/.ssh/id_rsa').read())"`
 * 参数检查只看得到「一个参数」，看不到参数里面的路径（第二百八十四轮修的）。
 * 这时唯一真正的安全判定是「只能跑工作区里已经存在的文件，用户看得到要跑的是什么」（CLAUDE.md 里的规矩）。
 */
export function checkLocalCommand(allowedCommands, command, args, { inlineCode = true } = {}) {
  const check = checkCommand(allowedCommands, command, args, { inlineCode });
  if (check.refusal !== ExecRefusal.OK || String(command).trim() !== 'git') return check;
  const list = Array.isArray(args) ? args.map(String) : [];
  if (!GIT_READ_ONLY.includes(list[0])) return { refusal: ExecRefusal.GIT_SUBCOMMAND, arg: list[0] || '' };
  for (const arg of list.slice(1)) {
    const flag = arg.startsWith('--') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (GIT_REFUSED_FLAGS.has(flag)) return { refusal: ExecRefusal.GIT_OPTION, arg };
  }
  return check;
}

/**
 * git 真正跑的参数和环境：不读 HOME 下的 .gitconfig（第八十七轮时子进程的 HOME 还是工作区，克隆下来的仓库里可以带一个；
 * 第九十轮起 HOME 是这个进程自己的空目录，这一层留着：HOME 以后再变也不至于又开一个口子）；
 * 不起分页器、不叫 fsmonitor、不验签名、diff / log 不用外部 diff 和 textconv —— 这些都能按配置叫起别的程序。
 * fsmonitor、外部 diff、textconv 写在仓库自己的 .git/config 里也关掉了；剩下的只有那里面的过滤器（filter.*.clean）——
 * 克隆不带 .git/config，能改它的人本来就能让你下一次 git 命令跑任何东西。
 */
export function gitLaunch(args, devNull) {
  const [sub, ...rest] = args;
  return {
    args: ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'color.ui=never',
      sub, ...(sub === 'status' ? [] : ['--no-ext-diff', '--no-textconv']), ...rest],
    env: { GIT_CONFIG_GLOBAL: devNull, GIT_OPTIONAL_LOCKS: '0' },   // 后一项：status 不顺手重写 .git/index（只读，也不和用户自己的 git 抢锁）
  };
}
