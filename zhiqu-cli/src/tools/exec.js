// 真正起子进程的那一层。规则（能不能跑）在 execrules.js；这里管资源约束，每条都照服务器端 WorkspaceExecutor：
//
//   - 不继承父进程的环境变量：命令行的环境里有 ZHIQU_TOKEN，用户机器上还有各种云凭据。继承的话，
//     一句 os.environ 就全拿走，而输出会原样回到模型上下文里。命令名在父进程这一侧解析成绝对路径，
//     子进程只拿到一份现拼的最小环境。
//   - 超时就杀掉整个进程组（npm test 会再起子进程，只杀父进程的话孙子进程还在跑）。
//   - 输出到上限之后继续读但丢弃，不能停止读取：管道写满，子进程会卡在 write 上，一个「日志很多但确实成功了」
//     的构建会被报成超时。正好等于上限不算截断。
//   - 工作目录在工作区内（调用方用 guard.resolveDirectory 解析）。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monotonic } from '../clock.js';

export const DEFAULT_OUTPUT_LIMIT = 64 * 1024;
/**
 * 超了上限留头留尾（第二百一十二轮，H1）：原来收满 64KB 后面的全丢 —— 测试的失败汇总、traceback、编译错误几乎都在末尾。
 * 头 16KB、其余给尾巴；尾巴是环形缓冲，一直滚动，内存不随输出长。上限小于 64KB 时按同样的比例分。
 */
export const OUTPUT_HEAD = 16 * 1024;
const STDERR_KEEP_BYTES = 16 * 1024;

/** 在父进程的 PATH 里找命令（用父进程的 PATH 去「找」，不等于把它「传下去」）。 */
export function resolveOnPath(name, env = process.env, platform = process.platform) {
  if (!name || /[\\/]/.test(name)) return null;
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = platform === 'win32' ? String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext.toLowerCase());
      const upper = path.join(dir, name + ext);
      for (const c of new Set([candidate, upper])) {
        try {
          const st = fs.statSync(c);
          if (st.isFile()) {
            if (platform !== 'win32') fs.accessSync(c, fs.constants.X_OK);
            return c;
          }
        } catch { /* 下一个 */ }
      }
    }
  }
  return null;
}

/**
 * Windows 上 npm、npx 这类命令是 .cmd 包装脚本：Node 18.20 / 20.12 起不经过 shell 就拒绝执行它们（CVE-2024-27980），
 * 而经过 cmd.exe 又等于把参数交给 shell 解析 —— 一个带 & 的参数就能多跑一条命令。
 * npm 有路可走：它的 .cmd 只是去调 node_modules/npm/bin/npm-cli.js，直接用 node 跑那个文件，不经过 shell。
 * 其它 .cmd / .bat 明确拒绝并说清楚为什么，而不是报一个看不懂的 EINVAL。
 */
export function planLaunch({ command, binary, args, platform = process.platform, exists = fs.existsSync, nodePath = process.execPath }) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(binary)) return { binary, args };
  const p = platform === 'win32' ? path.win32 : path;
  if (command === 'npm') {
    const cli = p.join(p.dirname(binary), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (exists(cli)) return { binary: nodePath, args: [cli, ...args] };
  }
  return { error: `${command} 在 Windows 上是一个 .cmd / .bat 包装脚本，要经过 cmd.exe 才能跑 —— 那会把参数交给 shell 解析，这里不支持。` };
}

let privateHome = null;
/**
 * 子进程的 HOME：这个进程自己的一个空目录（mkdtemp，只有自己能进；第九十轮）。原来是工作区 ——
 * 仓库里带的东西就被当成「用户自己的配置」读进去：.gitconfig 让 git 叫起任意程序（第八十七轮），
 * Python 的用户 site（macOS 上是 Library/Python/X.Y/lib/python/site-packages，Linux 上是 .local/lib/pythonX.Y/site-packages）
 * 里放一个 sitecustomize.py，任何一句 python3（哪怕 python3 -c "print(1)"）都会先执行它（这台机器上试出来的）。
 */
export function childHome() {
  if (!privateHome || !fs.existsSync(privateHome)) privateHome = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-home-'));
  return privateHome;
}

/** 子进程的最小环境：PATH 是固定的几段 + 命令自己所在的目录（npm 要能找到同目录下的 node）。 */
export function childEnv(binary, cwd, platform = process.platform) {
  const sys = platform === 'win32'
    ? [process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : 'C:\\Windows\\System32']
    : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const env = {
    PATH: [path.dirname(binary), ...sys].join(path.delimiter),
    HOME: childHome(),
    LANG: 'en_US.UTF-8',
    TERM: 'dumb',
    CI: '1',                                            // 让工具别等交互输入
    npm_config_cache: path.join(os.tmpdir(), 'zhiqu-npm-cache'),
    npm_config_update_notifier: 'false',
    PYTHONDONTWRITEBYTECODE: '1',
  };
  if (platform === 'win32') {
    for (const k of ['SystemRoot', 'TEMP', 'TMP', 'PATHEXT', 'COMSPEC']) if (process.env[k]) env[k] = process.env[k];
    // USERPROFILE / APPDATA 不给真的：Windows 上 os.homedir() 和 expanduser('~') 认的是它，
    // 给了真的家目录 = 家目录里的文件（.ssh、.aws、令牌）读得到（第二百八十四轮修的）。
    env.USERPROFILE = env.HOME;
    env.APPDATA = path.join(env.HOME, 'AppData', 'Roaming');
    env.LOCALAPPDATA = path.join(env.HOME, 'AppData', 'Local');
  } else {
    env.TMPDIR = os.tmpdir();
  }
  return env;
}

/**
 * env：在最小环境（childEnv）上再加的几项，不是整个替换（git 用它关掉配置里能叫起的程序）。
 * separateStderr：stderr 单独放（只留开头），不混进 output —— 要解析 stdout 时用，一行警告混进来就解析错了。
 */
/** 主进程退出后等它留下的后台进程把输出写完的时间（第二百零七轮） */
export const DRAIN_MS = 300;

/** 去掉末尾不完整的 UTF-8 字符 */
function trimUtf8End(buf) {
  let i = buf.length;
  let back = 0;
  while (i > 0 && back < 4 && (buf[i - 1] & 0xc0) === 0x80) { i--; back++; }
  if (i === 0) return buf;
  const lead = buf[i - 1];
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return need > back + 1 ? buf.subarray(0, i - 1) : buf;
}
/** 去掉开头的续字节（上一个字的后半截） */
function trimUtf8Start(buf) {
  let i = 0;
  while (i < buf.length && i < 4 && (buf[i] & 0xc0) === 0x80) i++;
  return buf.subarray(i);
}

/**
 * control（第二百四十轮）：调用方拿到 control.detach(adopt) —— 用户按 Ctrl+B 时把还在跑的进程交给后台任务（jobs.adopt），
 * 前台这边立刻回 { detached: true, jobId }，不杀、不再计时；之后的输出、退出都转给后台那一份。
 */
export function runProcess({ binary, args, cwd, env, timeoutMs, outputLimit = DEFAULT_OUTPUT_LIMIT, signal, onOutput, separateStderr = false, cleanupDir, control, keepDescendants = false, outputFile = null }) {
  return new Promise((resolve) => {
    const cleanup = () => { if (cleanupDir) try { fs.rmSync(cleanupDir, { recursive: true, force: true }); } catch { /* 临时目录稍后会再清 */ } };
    const started = monotonic();
    const posix = process.platform !== 'win32';
    let child;
    try {
      let stdio = ['ignore', 'pipe', 'pipe'];
      let outFd = null;
      if (outputFile) {
        // 一次性容器模式：stdout/stderr 直接落到文件，不经过管道 ——
        // shell 里 `&` 起、又不重定向输出的服务在父进程退出后继续写日志也不会 EPIPE。
        outFd = fs.openSync(outputFile, 'w', 0o600);
        stdio = ['ignore', outFd, outFd];
      }
      try {
        child = spawn(binary, args, {
          cwd, env: { ...childEnv(binary, cwd), ...env }, stdio, detached: posix, windowsHide: true,
          shell: false,
        });
      } finally {
        if (outFd != null) { try { fs.closeSync(outFd); } catch { /* 已经关了 */ } }
      }
    } catch (e) {
      cleanup();
      resolve({ exitCode: -1, output: `启动失败：${e.message}`, truncated: false, timedOut: false, aborted: false, millis: 0 });
      return;
    }
    const headLimit = Math.min(OUTPUT_HEAD, Math.floor(outputLimit / 4));
    const tailLimit = outputLimit - headLimit;
    const chunks = [];          // 头
    let size = 0;
    let tail = [];              // 尾（环形：超了就从前面扔）
    let tailSize = 0;
    let dropped = 0;            // 中间扔掉的字节
    let truncated = false;
    let handed = null;          // 转到后台之后：数据、退出都交给它
    const take = (buf) => {
      if (handed) { handed.take(buf); return; }
      if (onOutput) onOutput(buf.toString('utf8'));   // 终端照样实时看到（只截给模型的那份）
      if (size < headLimit) {
        const room = headLimit - size;
        chunks.push(buf.length > room ? buf.subarray(0, room) : buf);
        size += Math.min(room, buf.length);
        if (buf.length <= room) return;
        buf = buf.subarray(room);
      }
      // 头满了：剩下的进尾巴，继续排空（到上限就不读的话，子进程卡在 write 上，会被报成超时）
      tail.push(buf);
      tailSize += buf.length;
      while (tailSize > tailLimit) {
        const over = tailSize - tailLimit;
        if (tail[0].length <= over) { tailSize -= tail[0].length; dropped += tail[0].length; tail.shift(); } else { tail[0] = tail[0].subarray(over); tailSize -= over; dropped += over; }
        truncated = true;
      }
    };
    const errors = [];
    let errorSize = 0;
    if (child.stdout) child.stdout.on('data', take);
    if (child.stderr) {
      child.stderr.on('data', !separateStderr ? take : (buf) => {
        if (handed) { handed.take(buf); return; }
        if (errorSize < STDERR_KEEP_BYTES) { errors.push(buf); errorSize += buf.length; }
      });
    }
    let timedOut = false;
    let aborted = false;
    const kill = () => {
      try {
        if (posix) process.kill(-child.pid, 'SIGKILL');
        else spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } catch { try { child.kill('SIGKILL'); } catch { /* 已经退出 */ } }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const onAbort = () => { aborted = true; kill(); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    let terminated = false;
    child.on('error', (e) => { terminated = true; if (handed) { handed.fail(e); return; } chunks.push(Buffer.from(`\n启动失败：${e.message}`)); });
    // 主进程退出了、管道还开着（第二百零七轮）：它起的后台进程攥着输出管道，不收的话要等到超时才回话。
    // 沙箱里的 trap 只认外层 bash 的作业表，子 shell 起的（( cmd & )、sh -c "cmd &"、nohup）不在表里；高负载下刚 fork 的偶尔也还没登记。
    // 退出之后再排空 DRAIN_MS，然后按进程组杀掉剩下的 —— close 随后就到。后台命令（background: true）走 jobs.js，不经过这里
    let drainTimer = null;
    let exitTimer = null;
    child.on('exit', (code, sig) => {
      terminated = true;
      if (handed) return;   // 后台任务不排空、不杀它留下的进程（和 jobs.start 起的一样）
      if (keepDescendants) {
        // 一次性容器模式：不杀进程组，让 shell 里 nohup / & 起的服务继续活着；
        // 管道若还被那个服务攥着，稍等一下就不等了（关掉读端，主进程照常退出）。
        exitTimer = setTimeout(() => finish(code, sig, true), DRAIN_MS);
        return;
      }
      drainTimer = setTimeout(() => { if (posix) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 进程组已经没了 */ } } }, DRAIN_MS);
    });
    const fileOutput = () => {
      let buf;
      try { buf = fs.readFileSync(outputFile); } catch { return ''; }
      if (buf.length <= outputLimit) return buf.toString('utf8');
      const headLimit = Math.min(OUTPUT_HEAD, Math.floor(outputLimit / 4));
      const tailLimit = outputLimit - headLimit;
      const head = trimUtf8End(buf.subarray(0, headLimit));
      const end = trimUtf8Start(buf.subarray(buf.length - tailLimit));
      const dropped = buf.length - head.length - end.length;
      return `${head.toString('utf8')}\n…（中间省略了 ${dropped} 字节；要看全文就把输出重定向到文件再分段读）…\n${end.toString('utf8')}`
        + `\n【输出超过 ${outputLimit} 字节，只留了开头 ${head.length} 和结尾 ${end.length} 字节】`;
    };
    const collectedOutput = () => {
      if (outputFile) return fileOutput();
      if (!truncated) return Buffer.concat([...chunks, ...tail]).toString('utf8');
      // 前台正常结束与转后台走同一条截断规则，不能把不相邻的头尾悄悄拼起来。
      const head = trimUtf8End(Buffer.concat(chunks));
      const end = trimUtf8Start(Buffer.concat(tail));
      return `${head.toString('utf8')}\n…（中间省略了 ${dropped} 字节；要看全文就把输出重定向到文件再分段读）…\n${end.toString('utf8')}`
        + `\n【输出超过 ${outputLimit} 字节，只留了开头 ${head.length} 和结尾 ${end.length} 字节】`;
    };
    let settled = false;
    if (control) {
      control.detach = (adopt) => {
        if (handed || settled || terminated || timedOut || aborted) return { error: '这条命令已经结束了' };
        const so = collectedOutput();
        const stderr = Buffer.concat(errors).toString('utf8');
        const sink = adopt({ child, posix, started, initial: Buffer.from(so + stderr), cleanupDir });
        if (!sink || sink.error) return { error: (sink && sink.error) || '转不过去' };
        handed = sink;
        control.detach = null;
        clearTimeout(timer);
        if (drainTimer) clearTimeout(drainTimer);
        if (exitTimer) clearTimeout(exitTimer);
        if (signal) signal.removeEventListener('abort', onAbort);
        settled = true;
        resolve({ detached: true, jobId: sink.id, exitCode: null, output: so, stderr, truncated, timedOut: false, aborted: false, millis: Math.round(monotonic() - started) });
        return { id: sink.id };
      };
    }
    function finish(code, sig, fromExit = false) {
      if (settled) return;
      settled = true;
      if (control) control.detach = null;
      if (drainTimer) clearTimeout(drainTimer);   // 退出码就是主进程的（close 带的是 exit 时的码，被清掉的只是它留下的后台进程）
      if (exitTimer) clearTimeout(exitTimer);
      cleanup();
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      let output = collectedOutput();
      if (timedOut) output += `\n【超时：超过 ${timeoutMs}ms，已强制结束】`;
      if (aborted) output += '\n【用户中断了这条命令】';
      if (fromExit) {
        // 主进程已经退出，是它留下的后台进程还攥着管道：关掉读端，主进程不再等 close。
        try { if (child.stdout) child.stdout.destroy(); } catch { /* 已经关了 */ }
        try { if (child.stderr) child.stderr.destroy(); } catch { /* 已经关了 */ }
      }
      resolve({ exitCode: code == null ? -1 : code, signal: sig, output, stderr: Buffer.concat(errors).toString('utf8'), truncated, timedOut, aborted, millis: Math.round(monotonic() - started) });
    }
    child.on('close', (code, sig) => {
      if (handed) { handed.close(code); return; }
      finish(code, sig);
    });
  });
}
