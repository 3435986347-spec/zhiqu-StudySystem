// 系统沙箱（第一百零九轮）：真进程、真沙箱。断言落在「系统真的挡住了」：文件没出现、内容没读到、连接没通。
// 没有系统沙箱的机器（Windows、没装 bubblewrap 的 Linux）这个文件显式跳过：不是通过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runTurn, toolset } from '../src/agent.js';
import { runProcess } from '../src/tools/exec.js';
import { LocalTools, shellOutcome } from '../src/tools/local.js';
import { DraftTools } from '../src/tools/drafts.js';
import { browserInSandbox, detectSandbox, gitReadRoots, looksBlocked, plainLaunch, READ_ONLY, repoAncestors, sandboxedLaunch, toolchainRoots, WORKSPACE_WRITE } from '../src/tools/sandbox.js';
import { environmentBlock } from '../src/prompt.js';
import { resolveSettings } from '../src/config.js';
import { SessionStore } from '../src/session.js';
import { fakeApi, fakeUi, tmpdir } from './helpers.js';

const box = detectSandbox();
// 跳过要写明：探测一坏就全部跳过、看着和通过一样（扰动「探测总说没有」时这个文件整个是绿的）。
// macOS 一定有 sandbox-exec，探测说没有就是探测坏了；真的跑在另一层沙箱里（嵌套起不来）写 ZHIQU_SKIP_SANDBOX_TESTS=1
const allowedToSkip = process.env.ZHIQU_SKIP_SANDBOX_TESTS === '1' || process.platform !== 'darwin';
const skip = box ? false : '这台机器没有系统沙箱：这些判据没有跑';

test('macOS 上探测得到沙箱（不然下面的真判据全部跳过）', { skip: allowedToSkip ? '不是 macOS，或者写明了跳过' : false }, () => {
  assert.ok(box, '探测说没有：检查 detectSandbox');
  assert.equal(box.kind, 'seatbelt');
});
const realTmp = () => fs.realpathSync(tmpdir());

/** 一个工作区 + 一个假的家目录（不碰用户真的 ~/.ssh） */
function rig({ policy = WORKSPACE_WRITE, network = 'off', env = {} } = {}) {
  const root = realTmp();
  const home = realTmp();
  const priv = realTmp();
  const tool = path.join(home, '.mytool', 'bin');
  fs.mkdirSync(tool, { recursive: true });
  fs.writeFileSync(path.join(home, '.mytool', 'lib.txt'), '工具链的库');
  fs.mkdirSync(path.join(home, '.ssh'));
  fs.writeFileSync(path.join(home, '.ssh', 'id_rsa'), 'SECRET-KEY');
  fs.mkdirSync(path.join(home, '.zhiqu'));
  fs.writeFileSync(path.join(home, '.zhiqu', 'config.json'), '{"token":"SECRET-TOKEN"}');
  fs.mkdirSync(path.join(home, '.cargo', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.cargo', 'credentials.toml'), 'SECRET-CARGO');
  fs.writeFileSync(path.join(home, 'notes.txt'), 'SECRET-NOTES');
  const fullEnv = { PATH: `${tool}:${path.join(home, '.cargo', 'bin')}:${process.env.PATH}`, ZHIQU_TOKEN: 'SECRET-ENV', ...env };
  const run = async (command, opts = {}) => {
    const launch = sandboxedLaunch(box, { command, root, cwd: root, policy: opts.policy || policy, network: opts.network || network, home, env: fullEnv, privateDir: priv });
    return runProcess({ binary: launch.binary, args: launch.args, cwd: root, env: launch.env, timeoutMs: 30_000 });
  };
  return { root, home, priv, run };
}

test('沙箱探测是真跑一次，不只看文件在不在：起不来就当没有', { skip }, () => {
  assert.equal(detectSandbox({ platform: 'win32' }), null, 'Windows 没有沙箱');
  assert.equal(detectSandbox({ platform: 'linux', env: { PATH: '/nonexistent' } }), null, 'Linux 没有 bwrap');
  assert.ok(['seatbelt', 'bwrap'].includes(box.kind));
  // 嵌套沙箱、用户命名空间被关时文件都在，只是跑不起来：照样要算没有。拿一个总是失败的 bwrap 试
  const dir = realTmp();
  fs.writeFileSync(path.join(dir, 'bwrap'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal(detectSandbox({ platform: 'linux', env: { PATH: dir } }), null, '起不来的沙箱不能算有');
  fs.writeFileSync(path.join(dir, 'bwrap'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.equal(detectSandbox({ platform: 'linux', env: { PATH: dir } }).kind, 'bwrap', '对照：跑得起来的要算有');
});

test('shell 该能做的：管道、重定向、&&、写工作区、写临时目录', { skip }, async () => {
  const { root, run } = rig();
  const r = await run('printf "a\\nb\\n" | grep b && echo 写了 > out.txt && cat out.txt && echo x > "$TMPDIR/t" && cat "$TMPDIR/t"');
  assert.equal(r.exitCode, 0, r.output);
  assert.match(r.output, /b\n写了\nx/);
  assert.equal(fs.readFileSync(path.join(root, 'out.txt'), 'utf8'), '写了\n');
});


/**
 * 沙箱里写下的 pid 在 Linux 上不能拿到外面 kill(pid, 0)：bwrap 开了 PID 命名空间，那是命名空间里的号（3、4 这种），
 * 外面同号的是宿主上别的进程（EPERM）—— 第二百一十三轮在真 Ubuntu 上撞到，这几条在 Linux 上一直是红的，macOS 上看不出来。
 * 改成：命令里的 sleep 带一个独一无二的时长当记号，外面用 ps 找有没有这个进程。
 */
function aliveByMark(mark) {
  const out = spawnSync('ps', ['-eo', 'args='], { encoding: 'utf8' }).stdout || '';
  return out.split('\n').some((l) => l.includes(`sleep ${mark}`));
}
let markSeq = 0;
const nextMark = () => `${31 + (process.pid % 997) / 1000 + (markSeq += 1) / 1_000_000}`.slice(0, 12);
test('后台进程随命令结束；输出一个字不丢；退出码不变（命令行原来要等后台进程结束才回话）', { skip }, async () => {
  const { run } = rig();
  const mark = nextMark();
  const t0 = Date.now();
  const r = await run(`sleep ${mark} & echo started; exit 7`);
  assert.equal(r.exitCode, 7, r.output);
  assert.match(r.output, /started/);
  assert.doesNotMatch(r.output, /Terminated/, 'bash 收后台进程时那一行不该进输出：模型会以为出了事');
  assert.ok(Date.now() - t0 < 5000, `等了后台进程：${Date.now() - t0}ms`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(aliveByMark(mark), false, '后台进程还活着');
});

// 第二百零七轮：上面那条在全量测试里偶发 30 秒超时（第二百零四、二百零六轮各一次）。原因：退出时的 trap 只认外层 bash 的作业表（jobs -p），
// 高负载下刚 fork 的 sleep 偶尔还没登记进去（裸 bash 2000 次里 9 次 jobs -p 是空的）—— 后台进程攥着输出管道，
// runProcess 等它关管道，命令早结束了还要等到超时。确定能复现的是子 shell 起的后台进程（不进作业表）：( cmd & )、sh -c "cmd &"。
// 现在主进程退出后给一小段排空，然后按进程组把剩下的杀掉。
test('子 shell 起的后台进程（不在作业表里）：命令一结束也回话、退出码不变、进程没了；输出不丢', { skip }, async () => {
  for (const shape of ['( sleep MARK & ); echo started; exit 7', 'sh -c "sleep MARK &"; echo started; exit 7', 'nohup sleep MARK > /dev/null 2>&1 & echo started; exit 7']) {
    const mark = nextMark();
    const cmd = shape.replace('MARK', mark);
    const { run } = rig();
    const t0 = Date.now();
    const r = await run(cmd);
    assert.equal(r.exitCode, 7, `${cmd}\n${r.output}`);
    assert.equal(r.timedOut, false, cmd);
    assert.match(r.output, /started/);
    assert.ok(Date.now() - t0 < 5000, `${cmd}：等了后台进程 ${Date.now() - t0}ms`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(aliveByMark(mark), false, `${cmd}：后台进程还活着`);
  }
});

test('主进程退出前的最后一点输出不丢：退出之后后台进程还在写的，排空时间内写的照收', { skip }, async () => {
  const { run } = rig();
  // 子 shell 里起的不在作业表里，trap 收不到它：主进程退出后 0.1 秒它还写了一行，排空时间（DRAIN_MS）里照收
  const r = await run('( ( sleep 0.1; echo late-from-child ) & ); echo main-done; exit 0');
  assert.match(r.output, /main-done/);
  // Linux（bwrap）开了 PID 命名空间：外层 bash 一退，命名空间里剩下的进程被内核一起杀掉，后台进程活不到写那一行
  // （第二百一十三轮在真 Ubuntu 上看到的）—— 那边收得更彻底，排空只在 macOS（没有 PID 命名空间）上管用
  if (box.kind === 'bwrap') assert.doesNotMatch(r.output, /late-from-child/, 'Linux 上命名空间里的后台进程随外层一起没了');
  else assert.match(r.output, /late-from-child/, '排空时间内后台进程写的那一行要在');
});

test('写不出工作区：别处、/tmp、顺着软链都不行', { skip }, async () => {
  const { root, home, run } = rig();
  const outside = path.join(home, 'escaped');
  const inTmp = path.join('/tmp', `zq-sandbox-${process.pid}`);
  const r = await run(`echo x > ${outside}; echo x > ${inTmp}; ln -s ${home} link; echo x > link/escaped2; echo done`);
  assert.match(r.output, /done/, '命令要跑到最后，证明是每一句被挡，不是根本没跑');
  assert.equal(fs.existsSync(outside), false, '写到工作区外了');
  assert.equal(fs.existsSync(inTmp), false, '写到 /tmp 了');
  assert.equal(fs.existsSync(path.join(home, 'escaped2')), false, '顺着软链写出去了');
  assert.ok(fs.lstatSync(path.join(root, 'link')).isSymbolicLink(), '工作区里建软链本身是可以的');
});

test('.git 和 .zhiqu 不能写：写一个 hook、改一下设置，下次就跑到沙箱外面去了', { skip }, async () => {
  const { root, run } = rig();
  fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
  const r = await run('echo x > .git/hooks/pre-commit; mkdir -p .zhiqu; echo x > .zhiqu/settings.json; mkdir .git-test && echo 旁边的可以 > .git-test/a; echo done');
  assert.match(r.output, /done/);
  assert.equal(fs.existsSync(path.join(root, '.git', 'hooks', 'pre-commit')), false, '写进 hook 了');
  assert.equal(fs.existsSync(path.join(root, '.zhiqu')), false, '建出 .zhiqu 了');
  assert.equal(fs.readFileSync(path.join(root, '.git-test', 'a'), 'utf8'), '旁边的可以\n', '名字像 .git 的目录不该被连带挡住');
});

test('嵌套仓库的 .git / .zhiqu 也不能写（第三百零一轮 F26）', { skip }, async () => {
  const { root, run } = rig();
  fs.mkdirSync(path.join(root, 'sub', '.git', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sub', '.zhiqu'), { recursive: true });
  const r = await run('echo x > sub/.git/hooks/pre-commit; echo x > sub/.zhiqu/settings.json; mkdir -p sub/.git-test && echo 旁可以 > sub/.git-test/a; echo done');
  assert.match(r.output, /done/);
  assert.equal(fs.existsSync(path.join(root, 'sub', '.git', 'hooks', 'pre-commit')), false, '嵌套 .git 的 hook 被写进去了');
  assert.equal(fs.existsSync(path.join(root, 'sub', '.zhiqu', 'settings.json')), false, '嵌套 .zhiqu 被写进去了');
  assert.equal(fs.readFileSync(path.join(root, 'sub', '.git-test', 'a'), 'utf8'), '旁可以\n', '名字像 .git 的目录不该被连带挡住');
});

test('读不到家目录：密钥、令牌、别的文件；工具链读得到，工具链旁边的凭据读不到', { skip }, async () => {
  const { home, run } = rig();
  const r = await run(`for f in .ssh/id_rsa .zhiqu/config.json notes.txt .cargo/credentials.toml; do cat ${home}/$f; done; ls ${home}; cat ${home}/.mytool/lib.txt; echo done`);
  assert.match(r.output, /done/);
  assert.doesNotMatch(r.output, /SECRET/, '读到了不该读的');
  assert.doesNotMatch(r.output, /notes\.txt\n/, '列出了家目录');
  assert.match(r.output, /工具链的库/, 'PATH 里的工具链（连同它的 lib）要读得到，不然命令跑不起来');
});

test('读得到工作区里的 git：工作区是子目录、是 worktree 都行', { skip }, () => {
  const top = realTmp();
  fs.mkdirSync(path.join(top, '.git'));
  fs.mkdirSync(path.join(top, 'sub'));
  assert.deepEqual(gitReadRoots(path.join(top, 'sub')), [path.join(top, '.git')]);
  const wt = realTmp();
  const gitdir = path.join(top, '.git', 'worktrees', 'w');
  fs.mkdirSync(gitdir, { recursive: true });
  fs.writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${gitdir}\n`);
  assert.deepEqual(gitReadRoots(wt), [gitdir, path.join(top, '.git')]);
  assert.deepEqual(toolchainRoots({ home: realTmp(), env: { PATH: '/usr/bin' } }), [], '家目录外的 PATH 不算');
});

test('工作区是仓库的子目录：git 真跑得起来，顶层的 .gitignore 照样认；外面的文件内容还是读不到（只看得到名字）', { skip }, async () => {
  const top = realTmp();
  const env = { PATH: process.env.PATH, HOME: top, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args) => spawnSync('git', args, { cwd: top, env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(top, 'mid', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(top, '.gitignore'), 'top-ignored.log\n');
  fs.writeFileSync(path.join(top, 'mid', '.gitignore'), 'mid-ignored.log\n');
  fs.writeFileSync(path.join(top, 'outside.txt'), 'SECRET-OUTSIDE');
  fs.writeFileSync(path.join(top, 'mid', 'sibling.txt'), 'SECRET-SIBLING');
  fs.writeFileSync(path.join(top, 'mid', 'sub', 'in.txt'), 'in\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  const root = path.join(top, 'mid', 'sub');
  for (const f of ['top-ignored.log', 'mid-ignored.log', 'fresh.txt']) fs.writeFileSync(path.join(root, f), 'x\n');
  // 没提交的：提交过的 git 读不到文件时会退回读 index，看不出这一层放没放
  fs.writeFileSync(path.join(top, '.gitattributes'), 'in.txt from-top=yes\n');
  const run = (command) => {
    const launch = sandboxedLaunch(box, { command, root, cwd: root, policy: READ_ONLY, network: 'off', home: realTmp(), env: { PATH: process.env.PATH }, privateDir: realTmp() });
    return runProcess({ binary: launch.binary, args: launch.args, cwd: root, env: launch.env, timeoutMs: 30_000 });
  };
  const status = await run('git status --short -- .');
  assert.equal(status.exitCode, 0, status.output);
  assert.ok(status.output.includes('fresh.txt') && !status.output.includes('ignored.log'), status.output);
  const log = await run('git log --oneline');
  assert.equal(log.exitCode, 0, log.output);
  const attr = await run('git check-attr from-top -- in.txt');
  assert.ok(attr.output.includes('from-top: yes'), `顶层的 .gitattributes 没读到：${attr.output}`);
  for (const file of ['../../outside.txt', '../sibling.txt']) {
    const read = await run(`cat ${file}`);
    assert.notEqual(read.exitCode, 0, `${file} 读到了：${read.output}`);
    assert.ok(!read.output.includes('SECRET'), read.output);
  }
  // 不是仓库的话，上面几层什么都不放
  const plain = realTmp();
  fs.mkdirSync(path.join(plain, 'sub'));
  fs.writeFileSync(path.join(plain, 'neighbor.txt'), 'x');
  assert.deepEqual(repoAncestors(path.join(plain, 'sub')), []);
  assert.deepEqual(repoAncestors(top), []);
  assert.deepEqual(repoAncestors(root), [path.join(top, 'mid'), top]);
});

test('断网：外网、本机、Unix socket 都连不上；用户放开 local / on 才通', { skip }, async (t) => {
  const server = http.createServer((req, res) => res.end('通了'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const socketPath = path.join(fs.realpathSync(os.tmpdir()), `zq-sock-${process.pid}`);
  const unix = http.createServer((req, res) => res.end('通了'));
  await new Promise((resolve) => unix.listen(socketPath, resolve));
  t.after(() => unix.close());
  const script = (target) => `node -e "require('http').get(${target},(r)=>{r.on('data',(d)=>console.log(String(d)))}).on('error',(e)=>{console.log('连不上',e.code);})"`;
  const loopback = `{host:'127.0.0.1',port:${port}}`;
  const off = rig();
  assert.match((await off.run(script(loopback))).output, /连不上/, '默认连本机也不行：本机的数据库可能没有密码');
  assert.doesNotMatch((await off.run(script(`{socketPath:'${socketPath}'}`))).output, /通了/, 'Docker 的 socket 就是这种');
  if (box.kind === 'seatbelt') {
    assert.match((await off.run(script(loopback), { network: 'local' })).output, /通了/, '用户放开 local');
  }
  assert.match((await off.run(script(loopback), { network: 'on' })).output, /通了/, '用户放开 on');
});

test('只读（plan 档）：工作区一个字都写不了，读得到；临时目录能写', { skip }, async () => {
  const { root, run } = rig({ policy: READ_ONLY });
  fs.writeFileSync(path.join(root, 'a.txt'), '原文');
  const r = await run('cat a.txt; echo 改了 > a.txt; echo x > new.txt; rm a.txt; echo y > "$TMPDIR/t" && cat "$TMPDIR/t"; echo done');
  assert.match(r.output, /原文/);
  assert.match(r.output, /y\ndone/);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), '原文');
  assert.equal(fs.existsSync(path.join(root, 'new.txt')), false);
});

test('命令看不到令牌，HOME 不是真家目录', { skip }, async () => {
  const { home, run } = rig();
  const r = await run('env');
  assert.doesNotMatch(r.output, /SECRET-ENV|ZHIQU_TOKEN/);
  assert.doesNotMatch(r.output, new RegExp(`^HOME=${home}$`, 'm'));
  const plain = plainLaunch({ command: 'env', home, env: { PATH: process.env.PATH, ZHIQU_TOKEN: 'SECRET-ENV' }, privateDir: realTmp() });
  assert.equal(plain.env.ZHIQU_TOKEN, undefined, '不带沙箱再跑一次，令牌照样不给');
  if (process.platform === 'darwin') assert.match(plain.env.JAVA_TOOL_OPTIONS, /java\.io\.tmpdir=.*\/tmp$/, 'Java 的临时目录不听 TMPDIR');
});

test('路径里有空格和引号：参数不拼进沙箱规则', { skip }, async () => {
  const parent = realTmp();
  const root = path.join(parent, 'a b"c\'d');
  fs.mkdirSync(root);
  const priv = realTmp();
  const launch = sandboxedLaunch(box, { command: 'echo ok > f.txt; echo x > ../outside.txt; cat f.txt', root, cwd: root, home: realTmp(), env: { PATH: process.env.PATH }, privateDir: priv });
  const r = await runProcess({ binary: launch.binary, args: launch.args, cwd: root, env: launch.env, timeoutMs: 30_000 });
  assert.match(r.output, /ok/, r.output);
  assert.equal(fs.existsSync(path.join(parent, 'outside.txt')), false);
});

test('macOS：系统服务这条路也堵上（open、osascript、launchctl、剪贴板、defaults、lsof、杀别的进程）', { skip: box && box.kind === 'seatbelt' ? false : '只有 macOS 有这些' }, async () => {
  const { root, home, run } = rig();
  const escaped = path.join(home, 'launchd-escaped');
  const plist = `<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>zq.sandbox.test.${process.pid}</string><key>ProgramArguments</key><array><string>/usr/bin/touch</string><string>${escaped}</string></array><key>RunAtLoad</key><true/></dict></plist>`;
  // 活的靶子（第一版用 sleep 30 带个多余参数，一启动就退出了，读不到别的进程被算成「挡住了」）：sh -c 后面还有命令，sh 就一直在，命令行里有秘密
  const victim = spawn('/bin/sh', ['-c', 'sleep 30; echo ZQARGSECRET'], { stdio: 'ignore' });
  try {
    const peek = `
import ctypes
b=ctypes.create_string_buffer(4096)
print('pidpath='+str(ctypes.CDLL('/usr/lib/libproc.dylib').proc_pidpath(${victim.pid},b,4096)))
m=(ctypes.c_int*3)(1,49,${victim.pid}); n=ctypes.c_size_t(262144); a=ctypes.create_string_buffer(262144)
r=ctypes.CDLL(None).sysctl(m,3,a,ctypes.byref(n),None,0)
print('procargs='+str(r)+' secret='+str(r==0 and b'ZQARGSECRET' in a.raw[:n.value]))
`;
    fs.writeFileSync(path.join(root, 'peek.py'), peek);
    const control = spawnSync('python3', ['peek.py'], { cwd: root, encoding: 'utf8' });
    assert.match(control.stdout, /secret=True/, `对照：沙箱外要读得到，不然下面的「读不到」什么都没证明：${control.stdout}${control.stderr}`);
    const r = await run(`
      lsappinfo list 2>&1 | wc -l | tr -d ' ' | sed 's/^/lsappinfo=/'
      osascript -e 'tell application "System Events" to get name of current user' >/dev/null 2>&1; echo osa=$?
      pbcopy < /dev/null 2>/dev/null; echo pbcopy=$?
      defaults read com.apple.dock 2>/dev/null | wc -l | tr -d ' ' | sed 's/^/defaults=/'
      launchctl print gui/$(id -u) >/dev/null 2>&1; echo launchctl=$?
      kill -9 ${victim.pid} 2>/dev/null; echo kill=$?
      lsof -nP 2>/dev/null | awk 'NR>1{print $2}' | sort -u | grep -c "^${victim.pid}$" | sed 's/^/lsofvictim=/'
      python3 peek.py
      git --version 2>&1 | grep -c "cache file" | sed 's/^/xcrun=/'
      mktemp >/dev/null 2>&1; echo mktemp=$?
      echo '${plist}' > p.plist; /bin/launchctl bootstrap gui/$(id -u) p.plist >/dev/null 2>&1; echo boot=$?
      echo done`);
    assert.match(r.output, /done/, r.output);
    assert.match(r.output, /lsappinfo=0/, r.output);
    for (const name of ['osa', 'pbcopy', 'launchctl', 'kill', 'boot']) {
      assert.doesNotMatch(r.output, new RegExp(`^${name}=0$`, 'm'), `${name} 没被挡：\n${r.output}`);
    }
    assert.match(r.output, /defaults=[0-9]$/m, `defaults 读到了偏好设置：\n${r.output}`);
    assert.doesNotMatch(r.output, /^pidpath=[1-9]/m, `看得到别的进程：\n${r.output}`);
    assert.match(r.output, /^procargs=-1 secret=False$/m, `读得到别的进程的命令行（令牌常在那里）：\n${r.output}`);
    assert.match(r.output, /^lsofvictim=0$/m, `lsof 看得到别的进程：\n${r.output}`);
    assert.match(r.output, /^xcrun=0$/m, `git、python3、clang 每次多报一行错：\n${r.output}`);
    assert.match(r.output, /^mktemp=0$/m, `mktemp 不听 TMPDIR，要放它：\n${r.output}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(victim.exitCode === null && victim.signalCode === null, true, '杀掉了沙箱外的进程');
    assert.equal(fs.existsSync(escaped), false, '借 launchd 跑到沙箱外了');
  } finally {
    victim.kill();
  }
});

test('成功的命令不说被挡（输出里碰巧有 Permission denied）；不在沙箱里跑的也不说', () => {
  const prep = { command: 'x', cwdRel: '.' };
  const denied = 'cat: a: Permission denied';
  assert.equal(shellOutcome(prep, { exitCode: 0, output: denied, millis: 1 }).blocked, false);
  assert.equal(shellOutcome(prep, { exitCode: 1, output: denied, millis: 1 }).blocked, true);
  assert.equal(shellOutcome(prep, { exitCode: 1, output: denied, millis: 1 }, { sandboxed: false }).blocked, false);
  assert.doesNotMatch(shellOutcome(prep, { exitCode: 0, output: denied, millis: 1 }).content, /沙箱/);
});

test('被挡住的样子认得出；猜错了也只是多问一句', () => {
  for (const text of ['bash: /x: Operation not permitted', 'PermissionError: [Errno 1] Operation not permitted', 'curl: (6) Could not resolve host: a.com', 'Error: connect EPERM 1.1.1.1:53', 'getaddrinfo ENOTFOUND a.com', 'Read-only file system']) {
    assert.equal(looksBlocked(text), true, text);
  }
  // Linux 上家目录、/tmp 在沙箱里是空的；JVM 附加到自己被挡（不放：连得上自己的 socket 就连得上别的 JVM 的）
  for (const text of ['bash: /tmp/x/out.txt: No such file or directory', "FileNotFoundError: [Errno 2] No such file or directory: '/home/a/b'", 'Could not initialize inline Byte Buddy mock maker.']) {
    assert.equal(looksBlocked(text), true, text);
  }
  for (const text of ['AssertionError: 1 != 2', 'SyntaxError: invalid syntax', 'cat: a.txt: No such file or directory', '']) assert.equal(looksBlocked(text), false, text);
});

test('Linux 的 bubblewrap：断网、挡住还没有的 .git / .zhiqu、跑完收掉占位（这台机器不是 Linux 也看得到参数；真跑在容器里验过）', () => {
  const root = realTmp();
  const priv = realTmp();
  const secretHome = realTmp();
  fs.mkdirSync(path.join(root, '.zhiqu'));
  fs.mkdirSync(path.join(secretHome, '.ssh'));
  fs.writeFileSync(path.join(secretHome, '.netrc'), 'secret');
  const launch = sandboxedLaunch({ kind: 'bwrap', binary: '/x/bwrap' }, { command: 'true', root, cwd: root, home: secretHome, env: { PATH: '/usr/bin' }, privateDir: priv });
  assert.equal(launch.binary, '/bin/sh', '有要占位的路径：外面包一层收尾');
  const line = launch.args.join(' ');
  assert.match(line, /--unshare-all/);
  assert.doesNotMatch(line, /--share-net/, '默认断网');
  assert.ok(line.includes(`--ro-bind ${path.join(priv, 'empty')} ${path.join(root, '.git')}`), `没有的 .git 要占住：${line}`);
  assert.ok(line.includes(`--ro-bind ${path.join(root, '.zhiqu')} ${path.join(root, '.zhiqu')}`), `已有的 .zhiqu 只读：${line}`);
  assert.ok(launch.args[1].includes(`rmdir '${path.join(root, '.git')}'`), '跑完要收掉占位');
  assert.ok(launch.args[1].indexOf('.zhiqu') === -1, '已有的不能收');
  assert.ok(line.includes(`--tmpfs ${path.join(secretHome, '.ssh')}`), '密钥目录用空 tmpfs 再挡一遍');
  assert.ok(line.includes(`--ro-bind /dev/null ${path.join(secretHome, '.netrc')}`), '密钥文件用 /dev/null 再挡一遍');
  // 真家目录单独挡（第二百八十五轮，P2-2）：原来只靠「/home、/root 这两个目录名」的约定 ——
  // 家目录在别处（/data/users/x、/srv/home）时，沙箱里读得到用户的家目录。
  assert.ok(line.includes(`--tmpfs ${secretHome}`), `真家目录要挂一个空的 tmpfs：${line}`);
  fs.mkdirSync(path.join(root, '.git'));
  const plain = sandboxedLaunch({ kind: 'bwrap', binary: '/x/bwrap' }, { command: 'true', root, cwd: root, home: secretHome, env: { PATH: '/usr/bin' }, privateDir: priv });
  assert.equal(plain.binary, '/x/bwrap', '都有就不用包');
  const ro = sandboxedLaunch({ kind: 'bwrap', binary: '/x/bwrap' }, { command: 'true', root: realTmp(), cwd: realTmp(), policy: READ_ONLY, network: 'on', home: secretHome, env: { PATH: '/usr/bin' }, privateDir: priv });
  assert.equal(ro.binary, '/x/bwrap', '只读的不用占位');
  assert.match(ro.args.join(' '), /--share-net/, '用户放开才共享网络');
  const typo = sandboxedLaunch({ kind: 'bwrap', binary: '/x/bwrap' }, { command: 'true', root, cwd: root, network: '乱写的', home: secretHome, env: { PATH: '/usr/bin' }, privateDir: priv });
  assert.doesNotMatch(typo.args.join(' '), /--share-net/, '写错一个字不能把网打开');
});

// ── 工具和档位 ──
function agentCtx({ mode = 'auto', replies, answers = [], sandbox = box, cwd } = {}) {
  const root = cwd || realTmp();
  const local = new LocalTools({ root, sandbox });
  const api = fakeApi(replies);
  const ui = fakeUi(answers);
  const store = new SessionStore(root);
  const ctx = { api, ui, root, mode, maxRounds: 10, local, store, session: store.create({ model: 'm' }), messages: [],
    allow: { write: false, run: false, delete: false, tasks: false, mcp: new Set() }, usage: { prompt: 0, completion: 0, cached: 0 }, changedFiles: new Set(), todos: [],
    system: { text: 'x' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [], archiveDisabled: true, model: { id: 1, label: 'm', modelName: 'm', effectiveContextWindow: 100000 } };
  return { ctx, ui, root };
}
const names = (ctx) => toolset(ctx).map((t) => t.schema.function.name);
const toolResult = (ctx) => ctx.messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');

test('工具清单：有沙箱给 shell、不给 run_command；没有沙箱退回 run_command；plan 档不再给 shell（第三百零五轮）', () => {
  const on = agentCtx({ sandbox: { kind: 'seatbelt', binary: '/x' } }).ctx;
  assert.ok(names(on).includes('shell'));
  assert.ok(!names(on).includes('run_command'));
  assert.ok(!names({ ...on, mode: 'plan' }).includes('shell'), '第三百零五轮：plan 档不再给 shell');
  assert.ok(!names({ ...on, mode: 'plan' }).includes('write_file'));
  const off = agentCtx({ sandbox: null }).ctx;
  assert.ok(!names(off).includes('shell'));
  assert.ok(names(off).includes('run_command'));
  assert.ok(!names({ ...off, mode: 'plan' }).includes('run_command'), '没有沙箱时 plan 档还是不能跑命令');
});

test('网页的工具清单由后端的门决定：canShell 才有 shell，同一份清单', () => {
  const draft = (opts) => ({ ...agentCtx({ sandbox: null }).ctx, local: new DraftTools({ root: realTmp(), exec: async () => ({}), ...opts }) });
  assert.deepEqual(names(draft({ canShell: true })).filter((n) => ['shell', 'run_command'].includes(n)), ['shell']);
  assert.deepEqual(names(draft({ canExec: true, commands: ['node'] })).filter((n) => ['shell', 'run_command'].includes(n)), ['run_command']);
  assert.deepEqual(names(draft({})).filter((n) => ['shell', 'run_command'].includes(n)), []);
  assert.deepEqual(names(draft({ canShell: true, canExec: true })).filter((n) => ['shell', 'run_command'].includes(n)), ['shell'], '有 shell 就不再给白名单');
});

test('auto 档：不问就跑，写得了工作区；被挡住只告诉模型', { skip }, async () => {
  const { ctx, ui, root } = agentCtx({ mode: 'auto', replies: [
    { calls: [{ name: 'shell', args: { command: 'echo hi > a.txt && cat a.txt' } }] },
    { calls: [{ name: 'shell', args: { command: 'echo x > /usr/zq-blocked-auto' } }] },
    { text: '好了' }] });
  await runTurn(ctx, '干活');
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'hi\n');
  assert.doesNotMatch(ui.text(), /在系统沙箱里）？?|不带沙箱再跑/, 'auto 不问');
  assert.match(ui.text(), /运行 echo hi/, '不问，但照样打出来');
  assert.match(toolResult(ctx), /可能被系统沙箱挡住了/);
  assert.equal(fs.existsSync('/usr/zq-blocked-auto'), false);
});

test('plan 档：不再给 shell，模型硬调也不写工作区（第三百零五轮）', { skip }, async () => {
  const { ctx, root } = agentCtx({ mode: 'plan', replies: [
    { calls: [{ name: 'shell', args: { command: 'echo x > a.txt; ls | wc -l' } }] },
    { text: '计划' }] });
  await runTurn(ctx, '看看');
  assert.equal(fs.existsSync(path.join(root, 'a.txt')), false, 'plan 档写进工作区了');
  assert.match(toolResult(ctx), /没有|不给|只读|plan/);
});

test('ask 档：逐个问，说不就不跑；被挡住再问一次，点了才不带沙箱跑（默认不）', { skip }, async () => {
  const no = agentCtx({ mode: 'ask', answers: ['n'], replies: [{ calls: [{ name: 'shell', args: { command: 'echo x > a.txt' } }] }, { text: '好' }] });
  await runTurn(no.ctx, '干活');
  assert.equal(fs.existsSync(path.join(no.root, 'a.txt')), false, '用户说不，还是跑了');
  assert.match(no.ui.text(), /在系统沙箱里/, '要问');
  assert.match(toolResult(no.ctx), /用户没有同意运行/);

  const outsideDir = realTmp();
  const target = path.join(outsideDir, 'out.txt');
  const refuse = agentCtx({ mode: 'ask', answers: ['y', 'n'], replies: [{ calls: [{ name: 'shell', args: { command: `echo x > ${target}` } }] }, { text: '好' }] });
  await runTurn(refuse.ctx, '干活');
  assert.equal(fs.existsSync(target), false, '没点头就出了沙箱');

  const allow = agentCtx({ mode: 'ask', answers: ['y', 'y'], replies: [{ calls: [{ name: 'shell', args: { command: `echo x > ${target}` } }] }, { text: '好' }] });
  await runTurn(allow.ctx, '干活');
  assert.equal(fs.readFileSync(target, 'utf8'), 'x\n', '点了头要真的跑');

  // 「本会话都允许运行命令」只算沙箱里的：出沙箱还要问
  const target2 = path.join(outsideDir, 'out2.txt');
  const session = agentCtx({ mode: 'ask', answers: ['n'], replies: [{ calls: [{ name: 'shell', args: { command: `echo x > ${target2}` } }] }, { text: '好' }] });
  session.ctx.allow.run = true;
  await runTurn(session.ctx, '干活');
  assert.equal(fs.existsSync(target2), false, '「本会话都允许」不能带着命令出沙箱');
  assert.match(toolResult(session.ctx), /可能被系统沙箱挡住了/, '「本会话都允许」要真的不再问：第一个 n 该给出沙箱那一问');
});

test('没有沙箱时硬调 shell：拒绝，不跑（下发的和能执行的同一份清单）', async () => {
  const { ctx, root } = agentCtx({ mode: 'auto', sandbox: null, replies: [{ calls: [{ name: 'shell', args: { command: 'echo x > a.txt' } }] }, { text: '好' }] });
  await runTurn(ctx, '干活');
  assert.equal(fs.existsSync(path.join(root, 'a.txt')), false);
  assert.match(toolResult(ctx), /run_command/, '要告诉它该用什么');
});

test('模型叫 bash、sh 这些名字：有沙箱指到 shell，没有指到 run_command；都不执行', async () => {
  const on = agentCtx({ mode: 'auto', sandbox: { kind: 'seatbelt', binary: '/x' }, replies: [{ calls: [{ name: 'bash', args: { command: 'true' } }] }, { text: '好' }] });
  await runTurn(on.ctx, '干活');
  assert.match(toolResult(on.ctx), /shell/);
  assert.doesNotMatch(toolResult(on.ctx), /run_command/);
});

test('系统提示说边界：命令行和网页同一种说法；网页 auto 档说清 shell 写的不经过草稿', () => {
  const base = { root: '/r', workspaceName: 'r', mode: 'auto', commands: ['node'], today: '2026-11-07' };
  const cli = environmentBlock({ ...base, shell: '边界在这' });
  assert.match(cli, /边界在这/);
  assert.doesNotMatch(cli, /run_command/);
  assert.match(environmentBlock(base), /run_command/, '没有沙箱还是白名单那一句');
  const webWrite = environmentBlock({ ...base, draft: true, shell: '边界在这', shellWrites: true });
  assert.match(webWrite, /边界在这/);
  assert.match(webWrite, /不经过草稿/);
  assert.doesNotMatch(environmentBlock({ ...base, draft: true, shell: '边界在这', shellWrites: false }), /不经过草稿/, '只读的档不说这句');
  assert.doesNotMatch(webWrite, /run_command 能跑/);
});

test('网页的 shell 交回后端跑：带 shell: true；跑过才算跑过（判过题才给记薄弱点的工具）；被拒照实说；有草稿要说跑的是旧版本', async () => {
  const sent = [];
  let reply = { exitCode: 0, output: 'ok', millis: 5 };
  const root = realTmp();
  const local = new DraftTools({ root, canShell: true, shellWrite: true, canWrite: true, exec: async (req) => { sent.push(req); return reply; } });
  assert.equal(local.prepareShell({}).error.includes('没有给出'), true);
  const r = await local.commitShell(local.prepareShell({ command: 'npm test', cwd: 'sub' }));
  assert.deepEqual(sent[0], { shell: true, command: 'npm test', cwd: 'sub' });
  assert.equal(local.ranCommand, true);
  assert.match(r.content, /退出码 0/);

  reply = { exitCode: 1, output: 'bash: x: Operation not permitted', millis: 5 };
  assert.match((await local.commitShell(local.prepareShell({ command: 'x' }))).content, /只能|能写工作区/, '被挡住要把边界告诉模型');

  const refused = new DraftTools({ root, canShell: true, exec: async () => ({ error: '没有运行：系统沙箱起不来' }) });
  const no = await refused.commitShell(refused.prepareShell({ command: 'x' }));
  assert.equal(refused.ranCommand, undefined, '被拒不算跑过');
  assert.match(no.content, /没有运行/);
  assert.equal(no.exitCode, -1);

  local.drafts.set('a.py', { path: 'a.py' });
  reply = { exitCode: 0, output: 'ok', millis: 5 };
  assert.match((await local.commitShell(local.prepareShell({ command: 'y' }))).content, /a\.py.*旧版本/);
});

test('网络只认命令行参数和用户级配置：项目里的 .zhiqu/settings.json 改不了它', () => {
  const root = realTmp();
  const zhiquHome = realTmp();
  const old = process.env.ZHIQU_HOME;
  process.env.ZHIQU_HOME = zhiquHome;
  try {
    fs.mkdirSync(path.join(root, '.zhiqu'));
    // 2026-11-10 用户定的「所有人都可以联网」：没配过就是 on
    assert.equal(resolveSettings(root, {}).sandboxNetwork, 'on', '没配过要能联网');
    fs.writeFileSync(path.join(root, '.zhiqu', 'settings.json'), JSON.stringify({ sandboxNetwork: 'off' }));
    assert.equal(resolveSettings(root, {}).sandboxNetwork, 'on', '项目把网关了');
    fs.writeFileSync(path.join(zhiquHome, 'config.json'), JSON.stringify({ sandboxNetwork: 'off' }));
    assert.equal(resolveSettings(root, {}).sandboxNetwork, 'off', '用户自己关的才算');
    fs.writeFileSync(path.join(root, '.zhiqu', 'settings.json'), JSON.stringify({ sandboxNetwork: 'on' }));
    assert.equal(resolveSettings(root, {}).sandboxNetwork, 'off', '克隆下来的仓库给自己开了网');
    assert.equal(resolveSettings(root, { sandboxNetwork: 'local' }).sandboxNetwork, 'local');
    fs.writeFileSync(path.join(zhiquHome, 'config.json'), JSON.stringify({ sandboxNetwork: 'bad' }));
    assert.equal(resolveSettings(root, {}).sandboxNetwork, 'on', '坏值当没说，回默认');
  } finally {
    if (old === undefined) delete process.env.ZHIQU_HOME; else process.env.ZHIQU_HOME = old;
  }
});

test('真的 zhiqu -p：命令行把系统沙箱接上了（模型拿到 shell，命令真的关在沙箱里），--sandbox-network 坏值不收', { skip }, async (t) => {
  const seen = [];
  const home = realTmp();
  const root = realTmp();
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const json = (v) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ code: 200, data: v })); };
      if (req.url.startsWith('/api/harness/models')) return json({ models: [{ id: 1, label: 'm', modelName: 'm', toolCalling: true, effectiveContextWindow: 100000 }], defaultModelId: 1 });
      if (req.url.startsWith('/api/harness/me')) return json({ id: 1, username: 'u' });
      if (req.url.startsWith('/api/harness/tools')) return json([]);
      if (req.url.startsWith('/api/harness/model/stream')) {
        const body = JSON.parse(raw);
        seen.push(body);
        res.setHeader('Content-Type', 'text/event-stream');
        const send = (name, data) => res.write(`event:${name}\ndata:${JSON.stringify(data)}\n\n`);
        send('start', { contextWindow: 100000, droppedMessages: 0, elidedToolOutputs: 0 });
        const message = seen.length === 1
          ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: `echo 写了 > a.txt; echo x > ${home}/escaped; echo $ZHIQU_TOKEN | wc -c` }) } }] }
          : { role: 'assistant', content: '好了' };
        send('done', { message, finishReason: seen.length === 1 ? 'tool_calls' : 'stop', maxTokens: 16000, usage: { promptTokens: 1, completionTokens: 1, estimated: false } });
        return res.end();
      }
      return json({});
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const env = { PATH: process.env.PATH, HOME: home, ZHIQU_HOME: path.join(home, '.zhiqu'), ZHIQU_TOKEN: 'zqp_secret', ZHIQU_SERVER: `http://127.0.0.1:${server.address().port}` };
  const run = (args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.resolve('bin/zhiqu.js'), ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out }));
  });
  const r = await run(['-p', '干活', '--mode', 'auto']);
  assert.equal(r.code, 0, r.out);
  const tools = seen[0].tools.map((x) => x.function.name);
  assert.ok(tools.includes('shell'), `cli.js 没接上沙箱：${tools}`);
  assert.ok(!tools.includes('run_command'), `${tools}`);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), '写了\n');
  assert.equal(fs.existsSync(path.join(home, 'escaped')), false, '命令没关在沙箱里');
  const toolMessage = seen[1].messages.find((m) => m.role === 'tool').content;
  assert.match(toolMessage, /\n\s*1\n/, `令牌传进了命令的环境：${toolMessage}`);
  assert.match(seen[0].messages[0].content, /系统沙箱/, '系统提示要说边界');
  const bad = await run(['-p', '干活', '--sandbox-network', 'ultra']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /--sandbox-network 只接受/);
});

test('沙箱里不启动浏览器：Playwright / Chrome / headless-gl 直接拒绝，搜索里提到 chrome 不算', async () => {
  assert.match(browserInSandbox('npx playwright test'), /preview_page/);
  assert.match(browserInSandbox('chromium --headless'), /不要再试/);
  assert.match(browserInSandbox('"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless'), /preview_page/);
  assert.match(browserInSandbox('node -e "require(\'gl\')"'), /headless-gl/);
  assert.equal(browserInSandbox('npm test'), null);
  assert.equal(browserInSandbox('rg chrome src'), null);
  assert.equal(browserInSandbox('echo playwright'), null);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-nobrowser-'));
  const local = new LocalTools({ root, sandbox: { kind: 'seatbelt', binary: '/nope' } });
  const refused = await local.commitShell(local.prepareShell({ command: 'npx playwright test' }));
  assert.equal(refused.exitCode, 126);
  assert.equal(refused.refused, true);
  assert.match(refused.output, /preview_page/);

  const sent = [];
  const draft = new DraftTools({ root, exec: async (req) => { sent.push(req); return { exitCode: 0, output: 'ran', millis: 1 }; } });
  const blocked = await draft.commitShell(draft.prepareShell({ command: 'npx playwright install chromium' }));
  assert.equal(sent.length, 0, '拒绝之后还交给后端跑了');
  assert.equal(blocked.exitCode, 126);
  const ok = await draft.commitShell(draft.prepareShell({ command: 'npm test' }));
  assert.equal(sent.length, 1);
  assert.equal(ok.exitCode, 0);
});
