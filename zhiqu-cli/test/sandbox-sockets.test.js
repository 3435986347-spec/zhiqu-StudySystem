// 沙箱补洞：系统服务的 Unix socket（第二百一十三轮，docs/harness-upgrade-plan.md M11）。
// 量出来的（2026-12-01）：
//   - 真 Ubuntu 服务器，本机沙箱（命令行在用户自己的 Linux 电脑上用的 bwrap，根目录只读挂进来）：
//     /run/mysqld/mysqld.sock、/run/dbus/system_bus_socket、/run/snapd.socket 都连得上，联网开着关着都一样 —— 只读挂载挡不住 connect()；
//     有 Docker 的机器上 /var/run/docker.sock 也一样，连上就等于宿主机 root。服务器上的托管沙箱（hosted）只挂几个系统目录，看不到 /run，干净。
//   - macOS（Seatbelt）：联网开着时只放 IP，再单独放 DNS 的 mDNSResponder（外网域名要它）。usbmuxd、portmap、cupsd 仍不放。关着时全挡。
// 改法：
//   - bwrap：/run 换成空的 tmpfs，只把联网要的 DNS 那一份（/run/systemd/resolve）挂回来；
//   - Seatbelt：联网开着时只放 IP（network-outbound (remote ip …)、network-bind / inbound 本机），unix socket 只放工作区和私有目录里的。
// 放行：用户级 ~/.zhiqu/config.json 的 "sandboxSockets": ["/var/run/docker.sock"]（docker 工作流要的话），项目配置改不了。
// 判据第一版把「外面的服务」摆在临时目录里：那里本来就被「读不到临时目录」挡着，绿着什么都没测到 —— 改成直接连系统上现成的服务 socket。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from '../src/tools/exec.js';
import { detectSandbox, sandboxedLaunch, WORKSPACE_WRITE } from '../src/tools/sandbox.js';
import { tmpdir } from './helpers.js';

const box = detectSandbox();
const skip = box ? false : '这台机器没有系统沙箱：这些判据没有跑';
const realTmp = () => fs.realpathSync(tmpdir());

/** 系统上现成的、外面连得上的服务 socket（macOS 的 /var/run 下、Linux 的 /run 下）。连不上的（权限、协议不对）不算样本 */
const CANDIDATES = ['/var/run/mDNSResponder', '/var/run/usbmuxd', '/var/run/portmap.socket', '/private/var/run/cupsd',
  '/run/dbus/system_bus_socket', '/run/mysqld/mysqld.sock', '/run/snapd.socket', '/var/run/docker.sock'];
// 路径用单引号包（外层是 node -e "…"：JSON.stringify 的双引号会把命令截断，第一版判据就是这样，命令根本没跑、绿着什么都没测）
const probe = (p) => `node -e "const s=require('net').connect('${p}');s.on('connect',()=>{console.log('CONNECTED ${p}');process.exit(0)});s.on('error',e=>{console.log('NO ${p} '+e.code);process.exit(0)});setTimeout(()=>{console.log('NO ${p} TIMEOUT');process.exit(0)},1500)"`;

async function inSandbox(command, { network = 'on', root = realTmp(), sockets } = {}) {
  const launch = sandboxedLaunch(box, { command, root, cwd: root, policy: WORKSPACE_WRITE, network, home: realTmp(), env: { PATH: process.env.PATH }, privateDir: realTmp(), sockets });
  return runProcess({ binary: launch.binary, args: launch.args, cwd: root, env: launch.env, timeoutMs: 30_000 });
}
async function outside(command) {
  const root = realTmp();
  return runProcess({ binary: '/bin/sh', args: ['-c', command], cwd: root, env: { PATH: process.env.PATH }, timeoutMs: 30_000 });
}
let reachable = null;
/** 在沙箱外面连得上的那些（对照组：外面都连不上的话，里面连不上什么也说明不了） */
async function reachableSockets() {
  if (reachable) return reachable;
  const present = CANDIDATES.filter((p) => { try { return fs.statSync(p).isSocket(); } catch { return false; } });
  const r = present.length ? await outside(present.map(probe).join('; ')) : { output: '' };
  reachable = present.filter((p) => r.output.includes(`CONNECTED ${p}`));
  return reachable;
}

test('系统服务的 socket：外面连得上的，沙箱里联网开着、关着、只放本机都连不上', { skip }, async () => {
  const targets = await reachableSockets();
  // 对照组要真连上过：探测命令本身坏了的话 targets 是空的（上面这条断言会红），而不是「全都连不上」
  assert.ok(targets.length > 0, `对照组：这台机器上找不到一个外面连得上的系统服务 socket（${CANDIDATES.join('、')}），这条判据什么都测不到`);
  const dnsSockets = new Set(['/var/run/mDNSResponder', '/private/var/run/mDNSResponder']);
  for (const network of ['on', 'off', 'local']) {
    const r = await inSandbox(targets.map(probe).join('; '), { network });
    for (const p of targets) {
      const allowDns = network === 'on' && dnsSockets.has(p);
      const mark = allowDns ? `CONNECTED ${p}` : `NO ${p}`;
      assert.ok(r.output.includes(mark), `network=${network} 里 ${p} 不符合（要 ${mark}）：\n${r.output}`);
    }
  }
});

test('工作区里自己起的 socket（测试框架、语言服务器）照样能连', { skip }, async () => {
  const root = realTmp();
  const script = "const net=require('net');const p=require('path').join(process.cwd(),'own.sock');const s=net.createServer(c=>c.end('OWN-OK\\n'));s.listen(p,()=>{const c=net.connect(p);c.on('data',d=>{process.stdout.write(String(d));s.close();process.exit(0)});c.on('error',e=>{console.log('ERR:'+e.code);process.exit(0)})})";
  fs.writeFileSync(path.join(root, 'own.js'), script);
  for (const network of ['on', 'off']) {
    const r = await inSandbox('node own.js', { root, network });
    assert.match(r.output, /OWN-OK/, `network=${network}：${r.output}`);
  }
});

test('Seatbelt：联网开着才放行 DNS 的 mDNSResponder，断网和只放本机都不放', () => {
  const root = realTmp();
  const text = (network) => sandboxedLaunch({ kind: 'seatbelt', binary: '/usr/bin/sandbox-exec' }, {
    command: 'true', root, cwd: root, policy: WORKSPACE_WRITE, network, home: root, privateDir: root,
  }).args.join('\n');
  assert.match(text('on'), /mDNSResponder/);
  assert.doesNotMatch(text('off'), /mDNSResponder/);
  assert.doesNotMatch(text('local'), /mDNSResponder/);
});

test('联网开着时照样能连外面的 TCP、解析域名（只收 unix socket，不收 IP）', { skip }, async () => {
  const net = await import('node:net');
  const server = net.createServer((c) => c.end('TCP-OK\n'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const r = await inSandbox(`node -e "require('dns').lookup('localhost',(e,a)=>{console.log(e?'DNSERR:'+e.code:'DNS:'+a);const c=require('net').connect(${port},'127.0.0.1');c.on('data',d=>{process.stdout.write(String(d));process.exit(0)});c.on('error',e=>{console.log('TCPERR:'+e.code);process.exit(0)})})"`, { network: 'on' });
    assert.match(r.output, /DNS:/, r.output);
    assert.match(r.output, /TCP-OK/, r.output);
  } finally { server.close(); }
});

test('用户点名放行的 socket（sockets）能连；没放行的照样连不上', { skip }, async () => {
  const targets = await reachableSockets();
  if (targets.length < 2) return;   // 要两个现成的才分得出放行的和没放行的；上面那条已经断言过至少有一个
  const [allowed, other] = targets;
  const r = await inSandbox(`${probe(allowed)}; ${probe(other)}`, { sockets: [allowed] });
  assert.ok(r.output.includes(`CONNECTED ${allowed}`), `放行的那个要能连：\n${r.output}`);
  assert.ok(r.output.includes(`NO ${other}`), `没放行的不能连：\n${r.output}`);
});

test('sandboxSockets 只认用户级配置：项目的 .zhiqu/settings.json 写了也不算（克隆来的仓库不能给自己开 docker.sock）', async () => {
  const { resolveSettings, setTrusted } = await import('../src/config.js');
  const { write } = await import('./helpers.js');
  const prev = process.env.ZHIQU_HOME;
  process.env.ZHIQU_HOME = realTmp();
  try {
    const root = realTmp();
    write(root, '.zhiqu/settings.json', JSON.stringify({ sandboxSockets: ['/var/run/docker.sock'] }));
    setTrusted(root, true);   // 信任过也不认：这一项本来就只认用户级
    assert.deepEqual(resolveSettings(root, {}).sandboxSockets, []);
    write(process.env.ZHIQU_HOME, 'config.json', JSON.stringify({ sandboxSockets: ['/var/run/docker.sock', 5] }));
    assert.deepEqual(resolveSettings(root, {}).sandboxSockets, ['/var/run/docker.sock']);
  } finally { if (prev == null) delete process.env.ZHIQU_HOME; else process.env.ZHIQU_HOME = prev; }
});
