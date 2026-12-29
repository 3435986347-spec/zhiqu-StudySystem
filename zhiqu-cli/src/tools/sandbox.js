// 系统沙箱（第一百零九轮，Codex 同级第 2 步，docs/codex-parity-plan.md）：shell 工具跑的每一条命令都关在这里面。
//
// 规则（execrules.js）拦不住一段脚本 —— 白名单里有 python3 就等于允许任意代码。这一层是操作系统在拦：
//   - 写：工作区 + 这个进程自己的临时目录。.git、.zhiqu 不能写：写一个 hook、改一下设置，下次就跑到沙箱外面去了。
//   - 读：家目录默认不让读，只放工具链和工作区。读到的东西会原样进模型上下文，发给模型服务。
//   - 网：默认开着（2026-11-10 用户定的「所有人都可以联网」；原来是全断，因为本机的数据库可能没有密码、Docker 的 socket 也在本机）。
//     关掉用 --sandbox-network off，只放本机用 local。写范围和读范围不跟着变。
//   - 系统服务：mach-lookup 只放一小撮。放开的话 open、osascript、launchctl 能让系统替它在沙箱外跑东西，读剪贴板、钥匙串。
// 探测（detectSandbox）是真跑一次：嵌套沙箱、用户命名空间被关时 sandbox-exec / bwrap 起不来，当作没有，退回白名单。
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childHome, resolveOnPath } from './exec.js';

export const NETWORK_MODES = ['off', 'local', 'on'];
export const READ_ONLY = 'read-only';
export const WORKSPACE_WRITE = 'workspace-write';

// 不是秘密的工具链变量：mvn 要 JAVA_HOME，虚拟环境要 VIRTUAL_ENV。令牌、云凭据一律不传。
const TOOLCHAIN_ENV = ['JAVA_HOME', 'GOROOT', 'GOPATH', 'GOMODCACHE', 'CARGO_HOME', 'RUSTUP_HOME', 'PYENV_ROOT', 'NVM_DIR', 'VIRTUAL_ENV',
  'CONDA_PREFIX', 'SDKROOT', 'DEVELOPER_DIR', 'LC_ALL', 'LANG'];
// 家目录下放工具链和依赖缓存的地方：只读。子进程的 HOME 不是真家目录，有的工具（Java 的 user.home）还是认真家目录。
const HOME_TOOLCHAINS = ['.m2/repository', '.gradle/caches', '.gradle/wrapper', '.cargo/registry', '.rustup', '.pyenv', '.nvm', '.sdkman', '.rbenv', '.asdf',
  'go/pkg', 'Library/Java', 'Library/Python', '.local/lib', '.local/bin', 'AppData/Roaming/npm', 'AppData/Local/Programs/Python'];
// 放过了工具链，这些还要再挡一遍：.cargo/bin 在 PATH 里就放过了 .cargo，凭据也在那里；工作区就是家目录时也靠这一层。
const HOME_SECRETS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.zhiqu', '.netrc', '.npmrc', '.pypirc', '.git-credentials',
  '.config/gcloud', '.config/gh', '.cargo/credentials', '.cargo/credentials.toml', '.m2/settings.xml', '.m2/settings-security.xml',
  '.gradle/gradle.properties', 'Library/Keychains'];
// 工作区里不让写的：见文件开头。
const PROTECTED = ['.git', '.zhiqu'];

/**
 * 工作区里嵌套的 .git / .zhiqu（第三百零一轮 F26）。bwrap 只能按具体路径挂载，没法写通配；
 * 走一遍工作区把它们找出来（有上限，不跟软链），每个都只读挂回去。
 */
function nestedProtectedDirs(root) {
  const out = [];
  const skip = new Set(['node_modules', 'target', 'build', 'dist', 'out', '.venv', 'venv', '.gradle', '.m2',
    '__pycache__', '.idea', '.vscode', 'coverage']);
  const walk = (dir, depth) => {
    if (depth > 5 || out.length >= 50) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const p = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.name === '.git' || entry.name === '.zhiqu') {
        if (p !== path.join(root, entry.name)) out.push(p);
        continue;
      }
      if (!entry.isDirectory() || skip.has(entry.name)) continue;
      walk(p, depth + 1);
      if (out.length >= 50) return;
    }
  };
  walk(root, 0);
  return out;
}

// 只放基本的目录、日志、通知（实测 git、python3、clang、node、npm、java、mvn 都够）。没有 launchservices、appleevents（open、osascript 叫别的程序）、
// pasteboard（剪贴板）、SecurityServer（钥匙串）、cfprefsd（defaults read 能读到家目录下读不到的偏好设置）。
const MACH_SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership', 'com.apple.system.notification_center',
  'com.apple.system.logger', 'com.apple.logd', 'com.apple.diagnosticd'];

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** 工作区里的 git 目录（工作区是子目录、是 worktree 时都在工作区外面）：要读得到，git status 才跑得起来。 */
export function gitReadRoots(root) {
  const out = [];
  for (let dir = root; ; dir = path.dirname(dir)) {
    const dot = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(dot); } catch { /* 再往上 */ }
    if (st) {
      if (st.isDirectory()) { out.push(dot); break; }
      // worktree：.git 是一个文件，写着真正的 git 目录
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
        if (m) {
          const gitdir = path.resolve(dir, m[1].trim());
          out.push(gitdir);
          try { out.push(path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim())); } catch { /* 不是 worktree 的 gitdir */ }
        }
      } catch { /* 读不了就算了 */ }
      break;
    }
    if (dir === path.dirname(dir)) break;
  }
  return out.map(real);
}

/**
 * 工作区是仓库的子目录时，它上面到仓库顶层的那几层目录（含顶层）。git 要 chdir 到顶层再 getcwd（读不了就「unable to get current working directory」，
 * 什么 git 命令都跑不了；第一百一十四轮才发现：之前的样本工作区都是仓库顶层），还要读各层的 .gitignore / .gitattributes。
 * 只放这几层目录本身和这两个文件：能看到文件名，读不到别的文件的内容。
 */
export function repoAncestors(root) {
  const chain = [];
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return chain;
    if (dir === path.dirname(dir)) return [];   // 到头了也没有：不是仓库，什么都不放
    chain.push(path.dirname(dir));
  }
}
const GIT_RULE_FILES = ['.gitignore', '.gitattributes'];

/** 家目录下要放读的工具链：PATH 里的、工具链变量指的、约定的那几个。 */
export function toolchainRoots({ home, env = process.env }) {
  const out = new Set();
  const add = (p) => { if (p && path.isAbsolute(p) && under(real(p), home)) out.add(real(p)); };
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir) || !under(real(dir), home)) continue;
    add(dir);
    // ~/.local/node/bin → ~/.local/node（库在 lib 下）；但 ~/bin 不能带上整个家目录，~/.local/bin 不能带上 ~/.local/share
    const parent = path.dirname(real(dir));
    if (path.basename(real(dir)) === 'bin' && parent !== home && parent !== path.join(home, '.local') && !(process.platform === 'win32' && parent === path.join(home, '.cargo'))) add(parent);
  }
  for (const key of ['JAVA_HOME', 'GOROOT', 'GOPATH', 'GOMODCACHE', 'CARGO_HOME', 'RUSTUP_HOME', 'PYENV_ROOT', 'NVM_DIR', 'VIRTUAL_ENV', 'CONDA_PREFIX']) add(env[key]);
  for (const rel of HOME_TOOLCHAINS) {
    const p = path.join(home, rel);
    if (fs.existsSync(p)) out.add(real(p));
  }
  return [...out];
}

function seatbeltProfile({ policy, network, toolchains, gitRoots, repoChain, secrets, sockets = [] }) {
  const params = {};
  const param = (prefix, list) => list.map((value, i) => { params[`${prefix}${i}`] = value; return `(param "${prefix}${i}")`; });
  const subpaths = (prefix, list) => param(prefix, list).map((p) => `(subpath ${p})`).join(' ');
  const rules = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork)',
    // 别的进程的路径、命令行参数看不到：令牌、密钥常在命令行里。两条要一起：process-info 管 proc_pidpath、lsof，sysctl 管 ps 走的 kern.proc*。
    // 光写 (allow process-info* (target same-sandbox)) 不够，deny default 拦不住 process-info（实测）
    '(deny process-info*)',
    '(allow process-info* (target same-sandbox))',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
    '(allow ipc-posix-sem ipc-posix-shm)',
    '(allow pseudo-tty)',
    `(allow mach-lookup ${MACH_SERVICES.map((s) => `(global-name "${s}")`).join(' ')})`,
    // 读：先全放，再把别人的东西收回来，再放工具链和工作区。后面的规则盖前面的。metadata 不收：解析路径时要逐级看父目录。
    '(allow file-read-metadata)',
    '(allow file-read* file-map-executable)',
    '(allow file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/dtracehelper"))',
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath (param "HOME")))',
  ];
  if (toolchains.length) rules.push(`(allow file-read* file-map-executable ${subpaths('TOOL', toolchains)})`);
  if (gitRoots.length) rules.push(`(allow file-read* ${subpaths('GIT', gitRoots)})`);
  if (repoChain.length) {
    const literal = repoChain.flatMap((dir) => [dir, ...GIT_RULE_FILES.map((f) => path.join(dir, f))]);
    rules.push(`(allow file-read* ${param('CHAIN', literal).map((p) => `(literal ${p})`).join(' ')})`);
  }
  rules.push('(allow file-read* file-map-executable (subpath (param "ROOT")) (subpath (param "PRIVATE")))');
  if (secrets.length) rules.push(`(deny file-read* file-map-executable ${subpaths('SECRET', secrets)})`);
  // 写。系统的工具有两个不听 TMPDIR：xcrun（git、python3、clang 这些都经过它，写不了缓存就每次报一行错）、mktemp。只放这两种名字，别的程序留在那儿的东西照样读不到
  rules.push('(allow file-read* file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/(xcrun_db|tmp\\.)"))');
  rules.push('(allow file-write-data (literal "/dev/null") (literal "/dev/zero"))');
  rules.push('(allow file-write* (subpath (param "PRIVATE")))');
  if (policy === WORKSPACE_WRITE) {
    rules.push('(allow file-write* (subpath (param "ROOT")))');
    rules.push(`(deny file-write* ${PROTECTED.map((d) => `(subpath (string-append (param "ROOT") "/${d}"))`).join(' ')})`);
    // 嵌套仓库的 .git / .zhiqu 也要挡（第三百零一轮 F26）：subpath 只挡顶层，
    // 而 sub/.git/hooks 一样能在下一次 git 时执行。用路径段正则匹配任意深度；
    // 不拼 root（root 里可能有空格、引号，拼进 sandbox 字符串会解析失败）。
    rules.push('(deny file-write* (regex #"(^|/)\\.git(/|$)") (regex #"(^|/)\\.zhiqu(/|$)"))');
  }
  // Unix socket（第二百一十三轮，M11）：只放工作区和私有目录里的（测试框架、语言服务器自己起的），联网开着关着都一样。
  // 原来联网开着时 (allow network*) 连 /var/run 下的系统服务也放了（mDNSResponder、cupsd、usbmuxd 都连得上）；关着时连工作区里自己的也不放。
  // 用户在 ~/.zhiqu/config.json 的 sandboxSockets 里点名的另外放（docker 那种工作流）
  rules.push('(allow network-bind network-inbound network-outbound (local unix-socket (subpath (param "ROOT"))) (local unix-socket (subpath (param "PRIVATE"))))');
  if (sockets.length) rules.push(`(allow network-outbound ${param('SOCK', sockets).map((p) => `(remote unix-socket (path-literal ${p}))`).join(' ')})`);
  // 网
  if (network === 'local') {
    rules.push('(allow network-bind (local ip "localhost:*"))');
    rules.push('(allow network-inbound (local ip "localhost:*"))');
    rules.push('(allow network-outbound (remote ip "localhost:*"))');
  } else if (network === 'on') {
    // 只放 IP：(allow network*) 连 unix socket 也放了
    rules.push('(allow network-bind network-inbound (local ip))');
    rules.push('(allow network-outbound (remote ip))');
    // 外网域名走 mDNSResponder。只放这一个 socket，cupsd / usbmuxd / docker 仍不放。
    rules.push('(allow network-outbound (remote unix-socket (path-literal "/var/run/mDNSResponder")) (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))');
    rules.push('(allow mach-lookup (global-name "com.apple.dnssd.service") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.trustd.agent") (global-name "com.apple.trustd"))');
  }
  return { text: rules.join('\n'), params };
}

function bwrapArgs({ root, cwd, policy, network, toolchains, gitRoots, repoChain, secrets, privateDir, home = '', sockets = [] }) {
  const args = ['--die-with-parent', '--new-session', '--unshare-all'];
  if (network !== 'off') args.push('--share-net');   // bwrap 分不出本机和外网：local 也只能全放（说明里写着）
  args.push('--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc');
  // /run 换成空的（第二百一十三轮，M11）：只读挂载挡不住 connect() —— 真 Ubuntu 上 mysql、dbus、snapd 的 socket 原来都连得上，
  // 有 Docker 的机器上 docker.sock 也是（连上就等于宿主机 root）。/var/run 是 /run 的软链，一起盖住。
  // 联网要的 DNS：/etc/resolv.conf 在 systemd-resolved 的机器上指向 /run/systemd/resolve，那一份挂回来（只读，里面没有 socket 能用：解析走的是 127.0.0.53 的 UDP）
  // 家目录单独挡（第二百八十五轮，P2-2）：原来只靠「/home、/root 这两个目录名」的约定 ——
  // 家目录在别处（/data/users/x、/srv/home、/Users/…）时，沙箱里读得到用户的家目录（~/.ssh、~/.aws、令牌）。
  // 换成空的 tmpfs。工作区、工具链那几处是后面重新挂上去的：bwrap 的挂载按顺序来，后面的盖前面的。
  const hidden = ['/home', '/root', '/tmp', '/var/tmp', '/run', '/mnt', '/media'];
  if (home && home !== '/' && fs.existsSync(home)) hidden.push(home);
  for (const dir of hidden) {
    if (fs.existsSync(dir)) args.push('--tmpfs', dir);
  }
  if (network !== 'off') args.push('--ro-bind-try', '/run/systemd/resolve', '/run/systemd/resolve');
  for (const s of sockets) args.push('--bind', s, s);
  for (const dir of [...toolchains, ...gitRoots]) args.push('--ro-bind-try', dir, dir);
  // 上面几层的目录 bwrap 自己会建空的（chdir、getcwd 没问题），缺的只是那两个文件
  for (const dir of repoChain) for (const f of GIT_RULE_FILES) args.push('--ro-bind-try', path.join(dir, f), path.join(dir, f));
  args.push('--bind', privateDir, privateDir);
  args.push(policy === WORKSPACE_WRITE ? '--bind' : '--ro-bind', root, root);
  // 嵌套的 .git / .zhiqu：在可写的工作区上再盖一层只读挂载（后面的挂载盖前面的）。
  if (policy === WORKSPACE_WRITE) {
    for (const p of nestedProtectedDirs(root)) args.push('--ro-bind-try', p, p);
  }
  // bwrap 只能挡已有的路径（Seatbelt 按名字挡，没有的也算）：工作区里还没有 .git / .zhiqu 时放一个只读的空目录占住，
  // 不然命令能建出来（第一百零九轮，容器里试出来的）。占位要在工作区上留一个挂载点，跑完收掉（sandboxedLaunch）。
  const placeholders = [];
  if (policy === WORKSPACE_WRITE) {
    const empty = path.join(privateDir, 'empty');
    fs.mkdirSync(empty, { recursive: true, mode: 0o700 });
    for (const d of PROTECTED) {
      const p = path.join(root, d);
      if (fs.existsSync(p)) args.push('--ro-bind', p, p);
      else { args.push('--ro-bind', empty, p); placeholders.push(p); }
    }
  }
  // 挡敏感文件/目录：bwrap 对目录不能 --ro-bind /dev/null（会报 Is a directory），目录用空 tmpfs、文件用 /dev/null 覆盖
  for (const s of secrets) {
    try {
      const st = fs.lstatSync(s);
      if (st.isDirectory()) args.push('--tmpfs', s);
      else args.push('--ro-bind', '/dev/null', s);
    } catch { /* 不存在 */ }
  }
  args.push('--chdir', cwd);
  return { args, placeholders };
}

export const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * 这条命令怎么起：{ binary, args, env }。env 是在 childEnv 上再加的。
 * home、env 能传进来：判据用假的家目录，不碰用户真的 ~/.ssh。
 */
export function sandboxedLaunch(box, { command, root, cwd, policy = WORKSPACE_WRITE, network: wantedNetwork = 'off', home = os.homedir(), env = process.env, privateDir = childHome(), hosted = false, sockets: wantedSockets = [] }) {
  // 用户点名放行的 Unix socket（第二百一十三轮）：只认绝对路径、真的是 socket 的
  // Seatbelt 按真实路径比（/var/run 是 /private/var/run 的软链）：解开软链再放；软链本身和真实路径都放，连哪个都行
  const sockets = [...new Set((Array.isArray(wantedSockets) ? wantedSockets : []).filter((p) => typeof p === 'string' && path.isAbsolute(p))
    .filter((p) => { try { return fs.statSync(p).isSocket(); } catch { return false; } }).flatMap((p) => [p, fs.realpathSync(p)]))];
  // 认不出的一律断网：两边都是「不是 off 就开网」，写错一个字不能把网打开
  const network = NETWORK_MODES.includes(wantedNetwork) ? wantedNetwork : 'off';
  if (hosted) {
    // 服务器上只有这一种：没有 bubblewrap 就是不跑，不能退回上面那份（那份的根目录是整个系统）
    if (box.kind !== 'bwrap') throw new Error('服务器上的沙箱要 bubblewrap');
    return hostedLaunch(box, { command, root, cwd, policy, privateDir, network });
  }
  const realHome = real(home);
  const realRoot = real(root);
  const priv = real(privateDir);
  const toolchains = toolchainRoots({ home: realHome, env });
  const gitRoots = gitReadRoots(realRoot);
  const repoChain = repoAncestors(realRoot);
  const secrets = HOME_SECRETS.map((rel) => path.join(realHome, rel));
  const extra = shellEnv({ home: realHome, env, privateDir: priv });
  const shell = shellBinary();
  if (box.kind === 'seatbelt') {
    const { text, params } = seatbeltProfile({ policy, network, toolchains, gitRoots, repoChain, secrets, sockets });
    const defines = Object.entries({ ...params, ROOT: realRoot, PRIVATE: priv, HOME: realHome }).flatMap(([k, v]) => ['-D', `${k}=${v}`]);
    return { binary: box.binary, args: [...defines, '-p', text, shell, '-c', reapJobs(command)], env: extra };
  }
  const { args, placeholders } = bwrapArgs({ root: realRoot, cwd: real(cwd), policy, network, toolchains, gitRoots, repoChain, secrets, privateDir: priv, home: realHome, sockets });
  const full = [...args, '--', shell, '-c', reapJobs(command)];
  // 工作区绑成了单独的挂载点，git 往上找仓库碰到挂载边界就停（「not a git repository … up to mount point」）：工作区是仓库子目录时什么 git 都跑不了
  extra.GIT_DISCOVERY_ACROSS_FILESYSTEM = '1';
  if (!placeholders.length) return { binary: box.binary, args: full, env: extra };
  // 外面包一层 sh 只为跑完收掉占位。挡不挡得住不靠它：被杀了来不及收，也只是留一个空目录
  return { binary: '/bin/sh', args: ['-c', `"$0" "$@"; code=$?; rmdir ${placeholders.map(shellQuote).join(' ')} 2>/dev/null; exit $code`, box.binary, ...full], env: extra };
}

const shellBinary = () => (fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh');

// ── 服务器上的沙箱（第一百一十七轮，用户要的：网页版在服务器上跑命令）────────────────────
// 和上面那份不是一回事。上面的命令是用户在自己电脑上让模型跑的，要用他的工具链，根目录只读、挡住家目录就够。
// 这里是所有注册用户都能叫起的命令，跑在放着数据库和主密钥的机器上：不做「全部能读，挡住要紧的」（漏一个就是所有人的数据），
// 只做「只给这几样」：/usr、/etc 的一个小子集、这段对话的临时空间（/work）、/tmp。别的路径在里面根本不存在。
const HOSTED_ETC = ['alternatives', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'localtime', 'mime.types', 'ssl/openssl.cnf'];
const HOSTED_LIMITS = 'ulimit -c 0 && ulimit -u 128 && ulimit -n 256 && ulimit -f 65536 && ulimit -t 90';
const HOSTED_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const HOSTED_WORK = '/work';

function hostedBwrapArgs({ root, cwd, policy, privateDir, network = 'off' }) {
  // 不用 --unshare-all：它对 user、cgroup 是「能开就开」，开不了就悄悄不开。这里开不了就该起不来
  // 不要 --as-pid-1：那样 1 号进程是 exec 出来的命令，AppArmor 切配置时内核把 --die-with-parent 设的 pdeathsig 清了（第一百一十九轮在真服务器上撞到，容器里没有
  // AppArmor 看不到）：外层一死，里面的进程就成了没人管的孤儿。1 号留给 bwrap，它没有 exec 过，外层一死它就死，整个 PID 命名空间跟着没了
  const args = ['--die-with-parent', '--new-session', '--unshare-user', '--disable-userns', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup',
    '--uid', '1000', '--gid', '1000', '--hostname', 'sandbox', '--cap-drop', 'ALL', '--clearenv'];
  // 网络：先 --unshare-net 再 --share-net（bwrap 按顺序认，后面的盖前面的）。bwrap 分不出本机和外网，所以 local 在这里等于 on
  if (network !== 'off') args.push('--share-net');
  args.push('--ro-bind', '/usr', '/usr');
  // /bin、/lib 这些在 merged-usr 上是软链，老系统上是目录
  for (const name of ['bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32']) {
    const p = `/${name}`;
    let st = null;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) args.push('--symlink', fs.readlinkSync(p), p);
    else if (st.isDirectory()) args.push('--ro-bind', p, p);
  }
  for (const rel of HOSTED_ETC) args.push('--ro-bind-try', `/etc/${rel}`, `/etc/${rel}`);
  // 解释器和 JDK 的配置在 /etc/python3、/etc/java-17-openjdk 这种名字下
  try {
    for (const name of fs.readdirSync('/etc')) if (/^(python3(\.\d+)?|java-\d+-openjdk)$/.test(name)) args.push('--ro-bind', `/etc/${name}`, `/etc/${name}`);
  } catch { /* 读不了就算了 */ }
  // 真的 /etc/passwd 列着服务器上的账号，这里给一份假的（whoami、python 的 getpass 要它）
  const files = path.join(privateDir, 'hosted-etc');
  fs.mkdirSync(files, { recursive: true, mode: 0o700 });
  const fake = { passwd: 'sandbox:x:1000:1000::/tmp:/bin/bash\n', group: 'sandbox:x:1000:\n', hosts: '127.0.0.1 localhost sandbox\n' };
  for (const [name, text] of Object.entries(fake)) {
    fs.writeFileSync(path.join(files, name), text);
    args.push('--ro-bind', path.join(files, name), `/etc/${name}`);
  }
  // 联网：把解析和公开证书放进去。不挂整个 /etc（里面有 shadow、账号），也不挂 /run（系统服务的 socket 在那儿）。
  // resolv.conf 只留 nameserver / options，不带服务器自己的 search 域。没有 nameserver 时用公开解析，不然「能联网」仍然打不开外网域名。
  if (network !== 'off') {
    const dns = hostedNameService(privateDir);
    args.push('--ro-bind', dns.resolv, '/etc/resolv.conf');
    args.push('--ro-bind', dns.nss, '/etc/nsswitch.conf');
    for (const dir of ['/etc/ssl/certs', '/etc/ca-certificates', '/etc/pki/tls/certs']) {
      try { if (fs.statSync(dir).isDirectory()) args.push('--ro-bind', dir, dir); } catch { /* 这台机器没有这份证书目录 */ }
    }
  }
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp');
  args.push(policy === WORKSPACE_WRITE ? '--bind' : '--ro-bind', root, HOSTED_WORK);
  args.push('--remount-ro', '/');   // 根目录是 bwrap 建的内存盘：不收的话 /etc 写得进去（碰不到服务器，但占内存，也能盖掉里面的 ld.so.preload）
  args.push('--remount-ro', '/proc');   // 不收的话命令能把 oom_score_adj 调回 0（普通权限就能调回最初的值，真跑才看到）：内存不够时先杀的就不是它了
  const rel = path.relative(root, cwd);
  args.push('--chdir', rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.posix.join(HOSTED_WORK, rel.split(path.sep).join('/')) : HOSTED_WORK);
  const env = { HOME: '/tmp', TMPDIR: '/tmp', PATH: HOSTED_PATH, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TERM: 'dumb', CI: '1', PAGER: 'cat', GIT_PAGER: 'cat', PYTHONDONTWRITEBYTECODE: '1', npm_config_cache: '/tmp/npm-cache' };
  for (const [k, v] of Object.entries(env)) args.push('--setenv', k, v);
  return args;
}

/** 沙箱里的 DNS：写成普通文件再挂进去。宿主的 resolv.conf 常常是指向 /run 的软链，而 /run 在这里不存在。 */
function hostedNameService(privateDir) {
  const dir = path.join(privateDir, 'hosted-dns');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let text = '';
  try { text = fs.readFileSync('/etc/resolv.conf', 'utf8'); } catch { text = ''; }
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => /^(nameserver|options)\s+/i.test(line));
  const body = `${(lines.length ? lines : ['nameserver 1.1.1.1', 'nameserver 8.8.8.8']).join('\n')}\n`;
  const resolv = path.join(dir, 'resolv.conf');
  const nss = path.join(dir, 'nsswitch.conf');
  fs.writeFileSync(resolv, body, { mode: 0o644 });
  fs.writeFileSync(nss, 'passwd: files\ngroup: files\nhosts: files dns\nnetworks: files\n', { mode: 0o644 });
  return { resolv, nss };
}

/**
 * 外面包一层 sh：优先级最低（后端和 MySQL 先）、内存不够时先杀它（oom_score_adj 只能往上调，里面的进程调不回来）。
 * 限额设不上就不跑：一条没限额的命令不该跑在这台机器上。
 */
function hostedLaunch(box, { command, root, cwd, policy, privateDir, network = 'off' }) {
  const inner = `${HOSTED_LIMITS} || { echo '限额设不上，这条命令没有运行' >&2; exit 126; }; ${reapJobs(command)}`;
  // 1 号进程是 bwrap，里面的命令读得到它的 /proc/1/cmdline 和 environ：参数放文件里（--args，打开就删，bwrap 读完就关），不写在命令行上（服务器上的真路径、账号 id）；
  // env -i：它的环境是空的，调用方带了什么都进不来
  const argsFile = path.join(real(privateDir), `hosted-args-${crypto.randomBytes(8).toString('hex')}`);
  const argv = hostedBwrapArgs({ root: real(root), cwd: real(cwd), policy, privateDir: real(privateDir), network });
  fs.writeFileSync(argsFile, `${argv.join('\0')}\0`, { mode: 0o600 });
  return {
    binary: '/bin/sh',
    args: ['-c', 'echo 1000 > /proc/self/oom_score_adj; exec 3<"$1"; rm -f "$1"; shift; exec env -i PATH=/usr/bin:/bin nice -n 19 "$0" --args 3 "$@"', box.binary, argsFile, '--', '/bin/bash', '-c', inner],
    env: { PATH: '/usr/bin:/bin' },
    argsFile,
  };
}

// 探测不只看起不起得来：边界得真的在（Ubuntu 的 AppArmor 规则、内核开关都可能让它起不来或者不完整）。
// 网络这一条只在「应该断网」时验：允许联网时服务器本来就可能没有外网，拿它当判据会把好沙箱判死。
export const hostedProbe = (network) => 'echo x > /work/.probe && rm /work/.probe && [ ! -e /home ] && [ ! -e /root ] && [ ! -e /var ] && [ ! -e /etc/shadow ]'
  + (network === 'off' ? ' && ! (exec 3<>/dev/tcp/1.1.1.1/53) 2>/dev/null' : '');

/**
 * 命令一结束，它起的后台进程一起结束（第一百零九轮）：不收的话命令行要等它结束才回话，网页把它留在外面接着跑。
 * 要长跑的进程、看输出、停，是第 5 步的事。exit 码不受影响。
 */
const reapJobs = (command) => `trap 'p=$(jobs -p); disown -a 2>/dev/null; kill $p 2>/dev/null' EXIT; ${command}`;   // 先 disown：不然 bash 多打一行 Terminated

/** 命令看到的环境：不继承令牌和云凭据，HOME 是自己的空目录。 */
function shellEnv({ home, env, privateDir }) {
  const tmp = path.join(privateDir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const childPath = String(env.PATH || '').split(path.delimiter).filter((d) => path.isAbsolute(d));
  const extra = { PATH: childPath.join(path.delimiter) || (process.platform === 'win32' ? 'C:\\Windows\\System32' : '/usr/bin:/bin'), TMPDIR: tmp, HOME: privateDir, GIT_PAGER: 'cat', PAGER: 'cat', npm_config_cache: path.join(privateDir, 'npm-cache') };
  if (process.platform === 'win32') Object.assign(extra, {
    USERPROFILE: privateDir, TEMP: tmp, TMP: tmp, ComSpec: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
    SystemRoot: process.env.SystemRoot || 'C:\\Windows', WINDIR: process.env.WINDIR || 'C:\\Windows', PATHEXT: '.COM;.EXE;.BAT;.CMD',
    LOCALAPPDATA: path.join(privateDir, 'AppData', 'Local'), APPDATA: path.join(privateDir, 'AppData', 'Roaming'), GIT_TERMINAL_PROMPT: '0',
  });
  for (const key of TOOLCHAIN_ENV) if (env[key]) extra[key] = env[key];
  // 真家目录下的 rustup / cargo：HOME 换了就找不到了
  for (const [key, dir] of [['CARGO_HOME', '.cargo'], ['RUSTUP_HOME', '.rustup']]) {
    if (!extra[key] && fs.existsSync(path.join(home, dir))) extra[key] = path.join(home, dir);
  }
  // Java 的临时目录不听 TMPDIR（macOS 上它问系统要，那里写不了）。代价是每次多打一行 Picked up JAVA_TOOL_OPTIONS
  if (process.platform === 'darwin') extra.JAVA_TOOL_OPTIONS = `-Djava.io.tmpdir=${tmp}`;
  return extra;
}

/** ask 档用户当场同意，或 Windows 桌面 auto 档明确要求时：本机直接执行；环境照样干净，令牌不给子进程。 */
export function plainLaunch({ command, home = os.homedir(), env = process.env, privateDir = childHome(), reap = true }) {
  const clean = shellEnv({ home: real(home), env, privateDir: real(privateDir) });
  const body = reap ? reapJobs(command) : String(command);
  if (process.platform === 'win32') {
    const binary = env.ComSpec || process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
    const directory = fs.mkdtempSync(path.join(real(privateDir), 'windows-shell-'));
    const file = path.join(directory, 'command.cmd');
    fs.writeFileSync(file, '@echo off\r\n@chcp 65001>nul\r\n' + String(command) + '\r\n', 'utf8');
    return { binary, args: ['/d', '/s', '/c', file], env: clean, cleanupDir: directory };
  }
  return { binary: shellBinary(), args: ['-c', body], env: clean };
}

/**
 * 这台机器有没有能用的系统沙箱。不只看文件在不在：真跑一次。
 * 返回 { kind, binary } 或 null（调用方退回白名单）。
 */
export function detectSandbox({ platform = process.platform, env = process.env, probe = true, hosted = false, network = 'on' } = {}) {
  if (hosted) return detectHostedSandbox({ platform, env, probe, network });
  let box = null;
  if (platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) box = { kind: 'seatbelt', binary: '/usr/bin/sandbox-exec' };
  else if (platform === 'linux') {
    const binary = resolveOnPath('bwrap', env);
    if (binary) box = { kind: 'bwrap', binary };
  }
  if (!box || !probe) return box;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-probe-'));
  try {
    const launch = sandboxedLaunch(box, { command: 'exit 0', root: dir, cwd: dir, policy: READ_ONLY, env, privateDir: dir });
    const r = spawnSync(launch.binary, launch.args, { stdio: 'ignore', timeout: 5000, cwd: dir, env: { PATH: launch.env.PATH, HOME: dir } });
    return r.status === 0 ? box : null;
  } catch { return null; } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 留着也无妨 */ }
  }
}

function detectHostedSandbox({ platform, env, probe, network = 'on' }) {
  const binary = platform === 'linux' ? resolveOnPath('bwrap', env) : null;
  if (!binary) return null;
  const box = { kind: 'bwrap', binary };
  if (!probe) return box;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-probe-'));
  const priv = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-probe-'));
  try {
    const launch = hostedLaunch(box, { command: hostedProbe(network), root: dir, cwd: dir, policy: WORKSPACE_WRITE, privateDir: priv, network });
    const r = spawnSync(launch.binary, launch.args, { stdio: 'ignore', timeout: 5000, cwd: dir, env: launch.env });
    return r.status === 0 ? box : null;
  } catch { return null; } finally {
    for (const d of [dir, priv]) try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 留着也无妨 */ }
  }
}

/**
 * 沙箱里起不了浏览器（用户 2026-11-13：Playwright、Chromium 因崩溃上报目录不可写而起不来，
 * 换三个浏览器都是系统限制）。认出来就不要跑，免得再换 Firefox / headless-gl 各崩一次。
 * headless-gl 也要 WindowServer 这些服务，在沙箱里一样起不来。看页面用 preview_page（沙箱外面、软件渲染）。
 * 只认「像在启动」的写法：grep / rg 提到 chrome 不算。
 */
export function browserInSandbox(command) {
  const s = String(command || '');
  if (!launchesBrowser(s)) return null;
  return '沙箱里起不了浏览器（Playwright、Chrome、Chromium、Firefox、WebKit 都一样）：崩溃上报目录写不进去，图形和崩溃上报用的系统服务也不给。换一个浏览器不会好，不要再试。'
    + 'headless-gl 在沙箱里同样起不来。看页面（含 WebGL）用 preview_page：它在沙箱外面截图，用软件渲染。';
}

/** 一条命令被 ; && || | 拆开之后，某一段是不是在启动这个程序 */
function segmentStarts(s, name) {
  const re = new RegExp(`(?:^|[\\n;&|\`]|&&|\\|\\|)\\s*(?:sudo\\s+)?(?:[\\w./~-]+\\/)?${name}\\b`, 'i');
  return re.test(s);
}

function launchesBrowser(s) {
  if (/\b(?:npx|pnpm|yarn|bunx|bun)\b[^\n;&|]*\bplaywright\b/i.test(s)) return true;
  if (/\bplaywright\s+(?:test|install|open|codegen|show-trace)\b/i.test(s)) return true;
  if (/(?:^|[\n;&|`]|&&|\|\|)\s*(?:sudo\s+)?["'][^"'\n]*(?:Google Chrome|Chromium|Microsoft Edge)\.app\b/i.test(s)) return true;
  if (segmentStarts(s, 'google-chrome(?:-stable)?') || segmentStarts(s, 'chromium(?:-browser)?')
    || segmentStarts(s, 'chromedriver') || segmentStarts(s, 'firefox') || segmentStarts(s, 'msedge')
    || segmentStarts(s, 'chrome')) return true;
  if (/\b(?:playwright|puppeteer)\b[\s\S]{0,180}\.(?:launch|chromium|firefox|webkit)\b/.test(s)) return true;
  if (/\brequire\(\s*['"](?:gl|headless-gl)['"]\s*\)/.test(s)) return true;
  if (/\bfrom\s+['"](?:gl|headless-gl)['"]/.test(s)) return true;
  if (/\bheadless-gl\b/.test(s) && /\b(?:node|npm|npx)\b/.test(s)) return true;
  return false;
}

/** 这段输出像不像被沙箱挡了。猜错了只是多问一句 / 多提醒一句，所以宁可多猜。 */
export function looksBlocked(output) {
  const text = String(output || '');
  return /Operation not permitted|Permission denied|Read-only file system|EPERM|EACCES|EROFS|Could not resolve host|nodename nor servname|Name or service not known|Temporary failure in name resolution|getaddrinfo|Network is unreachable|ENETUNREACH|ENOTFOUND|EAI_AGAIN|Connection refused|ECONNREFUSED/i.test(text)
    // JVM 附加到自己（Mockito 5 的 inline mock maker）要连系统临时目录里的 .java_pid socket。不放：别的 JVM 的 socket 也在那儿，连上就能往里面加载代码、跳出沙箱
    || /Could not initialize inline Byte Buddy|Could not self-attach|AttachNotSupportedException/.test(text)
    // Linux 上家目录、/tmp 在沙箱里是空的：被挡的样子是「没有这个文件」
    || /(?:\/home\/|\/root\/|\/tmp\/|\/var\/tmp\/|\/mnt\/|\/media\/|\/run\/user\/)[^\n]*No such file or directory|No such file or directory[^\n]*(?:\/home\/|\/root\/|\/tmp\/|\/var\/tmp\/|\/mnt\/|\/media\/|\/run\/user\/)/.test(text);
}

/**
 * 没有系统沙箱的直接 shell：命令文本里写明要写到工作区外、或写进 .git / .zhiqu，就不执行。
 * 挡不住程序运行起来之后自己算出的路径。相对路径、以及只读的工作区外路径，这里不拦。
 */
/** 没有系统沙箱的只读档：能查、能联外网，命令文本里写明要改文件就不跑。挡不住程序自己算出来的路径。 */
export function readOnlyRefusal(command) {
  const text = String(command || '');
  const no = '这一档是只读的，这条命令会改文件，没有运行。要写文件用草稿，或切到 auto。';
  if (/(?:^|[\s;&|])\d?>>?\s*\S/.test(text)) return no;
  if (/\b(?:rm|rmdir|mv|mkdir|touch|tee|unlink|del|erase)\b/i.test(text)) return no;
  if (/(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|unlinkSync|rmSync|mkdirSync)\s*\(/.test(text)) return no;
  return null;
}

export function directWriteRefusal(command, root) {
  const text = String(command || '');
  let base;
  try { base = fs.realpathSync(root); } catch { base = path.resolve(root); }
  const hits = [];
  const consider = (raw) => {
    let s = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
    if (!s || s === '-' || s.startsWith('-')) return;
    const outsideShaped = s.startsWith('/') || s.startsWith('~') || /^[A-Za-z]:[\\/]/.test(s) || s.split(/[\\/]/).includes('..');
    const sensitive = /(^|[\\/])\.(?:git|zhiqu)([\\/]|$)/.test(s);
    if (!outsideShaped && !sensitive) return;
    let resolved;
    if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) resolved = path.resolve(os.homedir(), s.replace(/^~[\\/]?/, ''));
    else resolved = path.resolve(base, s);
    const rel = path.relative(base, resolved);
    const norm = rel.split(path.sep).join('/');
    const leaves = rel.startsWith('..') || path.isAbsolute(rel);
    const reserved = norm === '.git' || norm.startsWith('.git/') || norm === '.zhiqu' || norm.startsWith('.zhiqu/');
    if ((leaves || reserved) && !hits.includes(s)) hits.push(s);
  };
  for (const seg of text.split(/&&|\|\||[;&|\n]/)) {
    const cd = /^\s*cd\s+([^\s]+)/.exec(seg);
    if (cd) consider(cd[1]);
    const parts = seg.trim().split(/\s+/).filter(Boolean);
    const cmd = (parts[0] || '').replace(/^.*[\\/]/, '');
    if (/^(cp|mv|move|copy|install|tee|rm|del|rmdir|erase)$/i.test(cmd) && parts.length >= 2) consider(parts[parts.length - 1]);
  }
  for (const m of text.matchAll(/(?<![=])(\d?>>?)\s*([^\s|&;]+)/g)) consider(m[2]);
  for (const m of text.matchAll(/(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|copyFile)\s*\(\s*(['"])([^'"]+)\1/g)) consider(m[2]);
  if (!hits.length) return null;
  return `这条命令要写到工作区外或 .git / .zhiqu（${hits.join('、')}），直接 shell 没有系统沙箱，这种写入不执行。写工作区里的文件，或改用草稿工具。程序在运行中自己算出的路径，这一层看不到。`;
}

/** 给人和模型看的一句话：现在关在什么里面。 */
export function describeBoundary({ policy = WORKSPACE_WRITE, network = 'off', hosted = false, direct = false, kind = '' } = {}) {
  if (kind === 'direct-container') return '一次性容器内的完整 shell（不是系统沙箱）：命令以当前用户直接运行，能读写容器内文件、能联网；扩展名与命令白名单已关闭';
  if (direct) return 'Windows 本机直接运行，不是系统沙箱；能联网。auto 档能写工作区；只读档不执行写文件。命令里写明的工作区外路径、以及 .git / .zhiqu，会被拒绝。程序自己算出来的路径挡不住。改代码仍用草稿工具，shell 用来跑测试和构建';
  if (hosted) {
    return `服务器上的隔离环境，工作目录是 ${HOSTED_WORK}（就是工作区）；${policy === READ_ONLY ? '工作区只读，只能写 /tmp' : '只能写工作区和 /tmp'}；${network === 'off' ? '不能联网' : '能联网'}；只有系统目录，读不到别的文件；`
      + '一条命令最多 60 秒，内存和进程数有限，超了会被杀；不能起后台进程（background 用不了）；每条命令是一个新的 bash，/tmp 也不留到下一条（要留的放工作区）';
  }
  const write = policy === READ_ONLY ? '只读（只能写临时目录 $TMPDIR）' : '能写工作区（.git、.zhiqu 除外）和临时目录 $TMPDIR，别处都不能写';
  // local：bwrap 分不出本机和外网（它只有「开 / 关」两档），所以那一档其实等于能联网 ——
  // 说成「只能连本机」是骗模型（第二百八十四轮）。
  const net = network === 'on' ? '能联网'
    : network === 'local' ? (kind === 'bwrap' ? '这一档等于能联网（bwrap 分不出本机和外网）' : '只能连本机')
    : '不能联网（连本机也不行）';
  return `${write}；${net}；家目录下除了工具链都读不到；临时文件放 $TMPDIR，不要放 /tmp；起不了浏览器（用 preview_page）；每条命令是一个新的 bash，cd、变量留不到下一条，& 起的进程随命令结束（要一直跑用 background: true）`;
}
