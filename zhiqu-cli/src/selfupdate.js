// zhiqu update（第一百二十六轮，用户要的）：问 npm 最新版、是 npm 全局装的就替人 npm i -g zhiqu@<版本>，装完核对版本。
//
// 用户敲 zhiqu update 时立刻装。用着的时候也可以在后台装（startBackgroundUpdate）：
// 只装 npm 全局那一份，不 sudo，源码目录不动；装好了由界面在右下角说「退出再打开就会用上」，这一轮继续用已经载入的代码。
//   - 只认 npm 全局装的那一份（npm root -g 下的 zhiqu）：npm link 的源码目录、别处拷来的，不动，照实说怎么更新
//     —— 替一个 git 检出跑 npm i -g 会把它换成 npm 上的包，改了一半的代码就不在 PATH 上了。
//   - 没权限（EACCES）不替人 sudo：说清楚、给出命令，让人自己决定。
//   - 子进程不继承环境变量（tools/exec.js 那条规矩的例外：npm 要 HOME、PATH、代理、npm 的配置才能装）——
//     这里只带 npm 用得到的那几个，令牌（ZHIQU_TOKEN）不带。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveOnPath, planLaunch } from './tools/exec.js';
import { compareVersions } from './update.js';
import { VERSION } from './version.js';

export const PACKAGE = 'zhiqu';
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** npm 要的环境：HOME / PATH / 代理 / npm 自己的配置；别的（令牌、云凭据）不带 */
export function npmEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v == null) continue;
    if (/^(PATH|Path|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SystemRoot|ComSpec|PATHEXT|TEMP|TMP|TMPDIR|LANG|LC_ALL|SHELL|USER|LOGNAME)$/.test(k)
      || /^(npm_config_|NPM_CONFIG_)/.test(k) || /^(HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy)$/.test(k)
      || k === 'NODE_EXTRA_CA_CERTS') out[k] = v;
  }
  return out;
}

/** 跑一次 npm，拿回 { code, out, err }。run 可以换成桩（测试用） */
// killAfterMs：本机 npm 子进程最多跑多久（装包慢），到点杀掉。不是对服务器的请求超时 —— 不叫 timeoutMs：
// IdempotencyLockSpanTest 把命令行里的 timeoutMs 都当成请求超时，拿来算服务器要把幂等结果留多久（第一百二十六轮漏跑后端全量，这里红着提交了）
export function runNpm(args, { env = process.env, platform = process.platform, killAfterMs = 300_000, inherit = false, binary: wanted = null } = {}) {
  const binary = wanted || resolveOnPath('npm', env, platform);
  if (!binary) return Promise.resolve({ code: -1, out: '', err: '找不到 npm（装 Node.js 时会一起装上）' });
  const plan = planLaunch({ command: 'npm', binary, args, platform });
  if (plan.error) return Promise.resolve({ code: -1, out: '', err: plan.error });
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      // 就算 inherit 也用管道：输出要一边给用户看、一边留下来（认 EACCES 那段提示靠的就是它，
      // 原来 inherit 时不挂监听，install.out / install.err 永远是空的，「没有写权限」的提示永远出不来 —— 第二百九十轮）。
      child = spawn(plan.binary, plan.args, { env: npmEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
    } catch (e) {
      resolve({ code: -1, out: '', err: e.message });
      return;
    }
    const KEEP = 64 * 1024;   // 装包时 npm 的输出可能很长：留一段尾巴，够认错误就行
    const tail = (buf, chunk) => {
      const next = buf + chunk.toString();
      return next.length > KEEP ? next.slice(next.length - KEEP) : next;
    };
    child.stdout.on('data', (d) => { out = tail(out, d); if (inherit) process.stdout.write(d); });
    child.stderr.on('data', (d) => { err = tail(err, d); if (inherit) process.stderr.write(d); });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经退出 */ } }, killAfterMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: err + e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code == null ? -1 : code, out, err }); });
  });
}

/** 这一份是不是 npm 全局装的：<npm root -g>/zhiqu 就是这个包所在的目录（软链解开再比） */
export function isGlobalInstall(globalRoot, packageRoot = PACKAGE_ROOT) {
  if (!globalRoot) return false;
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const installed = path.join(globalRoot.trim(), PACKAGE);
  // npm link 出来的是一个指到源码目录的软链：那不是装上去的包
  try { if (fs.lstatSync(installed).isSymbolicLink()) return false; } catch { return false; }
  return real(installed) === real(packageRoot);
}

const tail = (s, n = 1200) => { const t = String(s || '').trim(); return t.length > n ? `…${t.slice(-n)}` : t; };

/**
 * 跑着的那一份是哪个 npm 装出来的：它自己那个前缀里的 npm（第二百八十七轮）。
 *
 * 机器上可能有两个 npm（homebrew 的、用户自己装到 ~/.local/node 的）。npm 的全局前缀是按**跑它的那个 node**
 * 算的，不是按它自己在哪儿 —— 所以 PATH 上那个 npm 的 `npm root -g` 说的可能是另一处。
 * 原来更新时问的是 PATH 上那个 npm：装到别的前缀去了，正在跑的这份纹丝不动（用户 2026-12-11 撞上：
 * `npm i -g zhiqu@1.3.0` 装完了，`zhiqu` 还是 1.1.2）。
 *
 * 办法：从正在跑的这份所在的位置往上找，找到带 `bin/npm` 的那一层 —— 那就是它自己的前缀。
 */
export function owningNpm(packageRoot = PACKAGE_ROOT, { exists = fs.existsSync, platform = process.platform } = {}) {
  let dir = path.resolve(packageRoot);
  for (let i = 0; i < 5; i++) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
    const bin = platform === 'win32' ? path.join(dir, 'npm.cmd') : path.join(dir, 'bin', 'npm');
    if (exists(bin)) return { prefix: dir, npm: bin };
  }
  return null;
}

/** 用某个指定的 npm（不靠 PATH 上那个）。 */
export function npmAtPrefix(binary, { env = process.env, platform = process.platform } = {}) {
  return (args, opts = {}) => runNpm(args, { ...opts, env, platform, binary });
}

/**
 * PATH 上别的 zhiqu —— 它们会盖住正在跑的这份（谁排在前面，新开的终端跑谁）。
 * 返回 [{ path, version, ahead }]：ahead = 它排在正在跑的那一份前面。
 */
export function otherCopiesOnPath({ packageRoot = PACKAGE_ROOT, env = process.env, platform = process.platform } = {}) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const mine = real(packageRoot);
  const sep = platform === 'win32' ? ';' : ':';
  const names = platform === 'win32' ? ['zhiqu.cmd', 'zhiqu'] : ['zhiqu'];
  const dirs = String(env.PATH || '').split(sep).filter(Boolean);
  const found = [];
  let mineAt = -1;
  dirs.forEach((dir, index) => {
    for (const name of names) {
      const bin = path.join(dir, name);
      let st = null;
      try { st = fs.lstatSync(bin); } catch { continue; }
      if (!st.isFile() && !st.isSymbolicLink()) continue;
      // Unix：<pkg>/bin/zhiqu 是软链 → 往上一级就是包目录。
      // Windows：全局 npm 放的是 <prefix>\zhiqu.cmd，包在 <prefix>\node_modules\zhiqu ——
      // 按软链那套算会算到 prefix 的**父**目录，读不到 package.json，于是把自己报成「另一份」（第二百九十轮）。
      const winPkg = platform === 'win32' ? path.join(dir, 'node_modules', PACKAGE) : null;
      const pkgRoot = winPkg && fs.existsSync(path.join(winPkg, 'package.json'))
        ? winPkg
        : path.dirname(path.dirname(real(bin)));
      let version = null;
      try { version = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')).version || null; } catch { /* 认不出 */ }
      if (real(pkgRoot) === mine) { mineAt = index; continue; }
      found.push({ path: bin, version, ahead: mineAt < 0 || index < mineAt });
    }
  });
  return found;
}

/**
 * zhiqu update。返回退出码：0 已是最新 / 更新好了；1 没更新成（说了为什么、怎么办）。
 * npm：跑 npm 的函数（测试换成桩），签名同 runNpm。
 */
/**
 * PATH 上还有别的 zhiqu 时说清楚。
 * 排在前面的会盖住刚更新的这一份；排在后面的是另一个 Node 的全局目录，这次安装不会盖掉它。
 * updated：刚装上的版本。不传就不说「刚更新到」。
 */
function copiesNotice(others, { updated = '' } = {}) {
  if (!others || !others.length) return '';
  const fmt = (o) => `${o.path}（${o.version || '版本认不出'}）`;
  const ahead = others.filter((o) => o.ahead);
  const behind = others.filter((o) => !o.ahead);
  const parts = [];
  if (ahead.length) {
    parts.push(`PATH 上还有另一份 zhiqu：${ahead.map(fmt).join('、')}。它排在前面 —— 新开的终端跑的是那一份；zsh 里 hash -r 可以立刻换过来。`);
  }
  if (behind.length) {
    const which = updated ? `刚更新到 ${updated}` : '正在跑的这一份';
    parts.push(`另外还有一份装在别的 Node 里：${behind.map(fmt).join('、')}。npm 全局安装只换正在跑的这一个前缀（${which}），不会把另一处的旧包装盖掉。它排在后面，所以现在跑的是${updated ? `刚更新的 ${updated}` : '正在跑的这一份'}。`);
  }
  return `${parts.join('\n')}\n`;
}

/**
 * 用着的时候在后台把新版本装上（Claude Code 右下角那句绿字）。
 * 不是全局安装、已经最新、问不到版本、装不上：返回 null，不挡当前这一轮。
 * 返回的那句交给界面画在状态行右边。
 */
export async function startBackgroundUpdate({ current = VERSION, packageRoot = PACKAGE_ROOT, npmAt = npmAtPrefix, env = process.env, platform = process.platform } = {}) {
  if (env && env.ZHIQU_NO_UPDATE) return null;
  const owner = owningNpm(packageRoot, { platform });
  if (!owner) return null;
  const runner = npmAt(owner.npm, { env, platform });
  const root = await runner(['root', '-g']);
  if (!isGlobalInstall(root.code === 0 ? root.out : '', packageRoot)) return null;
  const view = await runner(['view', PACKAGE, 'version']);
  const latest = String(view.out || '').trim().split('\n').pop().trim();
  if (view.code !== 0 || !/^\d+\.\d+\.\d+/.test(latest)) return null;
  if (compareVersions(current, latest) >= 0) return null;
  const install = await runner(['install', '-g', `${PACKAGE}@${latest}`]);
  if (install.code !== 0) return null;
  let now = null;
  try { now = JSON.parse(fs.readFileSync(path.join(root.out.trim(), PACKAGE, 'package.json'), 'utf8')).version; } catch { return null; }
  if (now !== latest) return null;
  return `新版本 ${latest} 已下载，退出再打开就会用上`;
}

export async function selfUpdate({ write = (s) => process.stdout.write(s), npm = runNpm, current = VERSION, packageRoot = PACKAGE_ROOT, npmAt = npmAtPrefix, env = process.env, platform = process.platform } = {}) {
  write(`现在是 ${current}，去 npm 上看最新版…\n`);
  // 问哪个 npm：要问「装上正在跑的这一份的那个 npm」（第二百八十七轮）—— 机器上可能有两个 npm 前缀，
  // 问错一个就装到别处去了，正在跑的这份纹丝不动。
  const owner = owningNpm(packageRoot, { platform });
  const runner = owner ? npmAt(owner.npm, { env, platform }) : npm;
  const view = await runner(['view', PACKAGE, 'version']);
  const latest = String(view.out || '').trim().split('\n').pop().trim();
  if (view.code !== 0 || !/^\d+\.\d+\.\d+/.test(latest)) {
    write(`问不到 npm 上的版本：${tail(view.err || view.out) || `npm 退出码 ${view.code}`}\n网络不通或者 npm 的源配错了；也可以自己跑：npm i -g ${PACKAGE}\n`);
    return 1;
  }
  if (compareVersions(current, latest) >= 0) {
    write(compareVersions(current, latest) === 0 ? `已经是最新版（${current}）。\n` : `npm 上最新的是 ${latest}，你这一份（${current}）不比它旧，不用更新。\n`);
    return 0;
  }
  const root = await runner(['root', '-g']);
  if (!isGlobalInstall(root.code === 0 ? root.out : '', packageRoot)) {
    write(`npm 上有 ${latest}，但这一份 zhiqu 不是 npm 全局装的（在 ${packageRoot}），不替你动它。\n`
      + `是源码目录（npm link）就 git pull；要换成 npm 上的版本：npm i -g ${PACKAGE}@${latest}\n`
      + copiesNotice(otherCopiesOnPath({ packageRoot, env, platform })));
    return 1;
  }
  write(`更新到 ${latest}：${owner ? owner.npm : 'npm'} install -g ${PACKAGE}@${latest}\n`);
  const install = await runner(['install', '-g', `${PACKAGE}@${latest}`], { inherit: true });
  if (install.code !== 0) {
    const denied = /EACCES|EPERM|permission denied/i.test(`${install.err}${install.out}`);
    write(`没装上（npm 退出码 ${install.code}）。${denied
      ? `全局目录没有写权限：不替你用 sudo。可以自己跑 sudo npm i -g ${PACKAGE}@${latest}，或者把 npm 的全局目录换到自己能写的地方（npm config set prefix ~/.npm-global）`
      : `可以再试一次，或者自己跑：npm i -g ${PACKAGE}@${latest}`}\n`);
    return 1;
  }
  // 核对：装上去的那一份的 package.json（不靠 npm 的输出）
  let now = null;
  try { now = JSON.parse(fs.readFileSync(path.join(root.out.trim(), PACKAGE, 'package.json'), 'utf8')).version; } catch { /* 读不到 */ }
  if (now !== latest) {
    write(`npm 说装好了，可装上去的是 ${now || '（读不到）'}，不是 ${latest}。再跑一次 zhiqu update，或者 npm i -g ${PACKAGE}@${latest}\n`);
    return 1;
  }
  write(`✓ 已更新：${current} → ${latest}\n`);
  write(copiesNotice(otherCopiesOnPath({ packageRoot, env, platform }), { updated: latest }));
  return 0;
}
