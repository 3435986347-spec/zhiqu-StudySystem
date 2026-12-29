// --unsafe-full-access：默认关闭；只在 exec + --mode auto 下生效；开放完整 shell 并关闭扩展名白名单。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepareExec } from '../src/execmode.js';
import { toolset } from '../src/agent.js';
import { WorkspaceGuard } from '../src/tools/guard.js';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir, write } from './helpers.js';

test('开关默认关闭，且必须和 --mode auto 一起用', async () => {
  const ok = await prepareExec({ _: ['exec', 'hello'], mode: 'auto', unsafeFullAccess: true });
  assert.equal(ok.error, undefined);
  assert.equal(ok.flags.unsafeFullAccess, true);
  const noAuto = await prepareExec({ _: ['exec', 'hello'], unsafeFullAccess: true });
  assert.match(noAuto.error, /--mode auto/);
  const off = await prepareExec({ _: ['exec', 'hello'], mode: 'auto' });
  assert.equal(off.flags.unsafeFullAccess, undefined);
});

test('开关打开后：完整 shell 下发，run_command 不再下发，扩展名白名单关闭', async () => {
  const root = tmpdir();
  write(root, 'sequences.fasta', '>x\nACGT\n');
  const local = new LocalTools({
    root,
    sandbox: { kind: 'direct-container' },
    allowAllExtensions: true,
  });
  const ctx = { mode: 'auto', local, exec: true, execReadOnly: false, remoteTools: [] };
  const names = toolset(ctx).map((t) => t.schema.function.name);
  assert.ok(names.includes('shell'), '应下发 shell');
  assert.ok(!names.includes('run_command'), '有 shell 时不再下发 run_command');

  const read = local.readFile({ path: 'sequences.fasta' });
  assert.equal(read.error, undefined);
  assert.match(read.content, /ACGT/);

  const prep = local.prepareShell({ command: 'printf shell-ok' });
  const r = await local.commitShell(prep, { policy: 'workspace-write' });
  assert.equal(r.exitCode, 0);
  assert.match(r.output, /shell-ok/);
});

test('默认 Guard 仍然拦截白名单外扩展名（开关没有偷偷放开）', () => {
  const root = tmpdir();
  write(root, 'x.fasta', '>x\nACGT\n');
  const g = new WorkspaceGuard(root);
  assert.equal(g.extensionAllowed(path.join(root, 'x.fasta')), false);
  const g2 = new WorkspaceGuard(root, { allowAllExtensions: true });
  assert.equal(g2.extensionAllowed(path.join(root, 'x.fasta')), true);
});

// 一次性容器模式：zhiqu 进程退出后，shell 里 nohup/& 起的服务和 startJob 起的服务都要还活着。
test('一次性容器模式：shell 起的后台进程在 zhiqu 退出后仍存活', async () => {
  const root = tmpdir();
  const pidFile = path.join(root, 'bg.pid');
  const script = path.join(root, 'run.mjs');
  write(root, 'run.mjs', `
    import { LocalTools } from ${JSON.stringify(new URL('../src/tools/local.js', import.meta.url).href)};
    const t = new LocalTools({ root: ${JSON.stringify(root)}, sandbox: { kind: 'direct-container' }, allowAllExtensions: true });
    const prep = t.prepareShell({ command: "nohup sh -c 'echo $$ > ${pidFile}; sleep 30' >/dev/null 2>&1 & echo started" });
    const r = await t.commitShell(prep, { policy: 'workspace-write' });
    if (r.exitCode !== 0) process.exit(3);
  `);
  execFileSync(process.execPath, [script], { cwd: root, timeout: 15000 });
  let pid = 0;
  for (let i = 0; i < 30 && !pid; i++) {
    try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()); } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  assert.ok(pid > 1, '后台进程没有写出 pid');
  await new Promise((r) => setTimeout(r, 200));
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  try { process.kill(pid, 'SIGKILL'); } catch { /* 已经退出 */ }
  assert.equal(alive, true, 'zhiqu 退出后 shell 起的后台进程被收掉了');
});

test('一次性容器模式：startJob 起的 HTTP 服务在 zhiqu 退出后仍可访问', async () => {
  const root = tmpdir();
  const pidFile = path.join(root, 'http.pid');
  const port = 18000 + Math.floor(Math.random() * 1000);
  const script = path.join(root, 'run-job.mjs');
  write(root, 'run-job.mjs', `
    import { LocalTools } from ${JSON.stringify(new URL('../src/tools/local.js', import.meta.url).href)};
    const t = new LocalTools({ root: ${JSON.stringify(root)}, sandbox: { kind: 'direct-container' }, allowAllExtensions: true });
    const prep = t.prepareShell({ command: "echo $$ > ${pidFile}; exec python3 -m http.server ${port} --bind 127.0.0.1" });
    const r = await t.startJob(prep, { policy: 'workspace-write' });
    if (r.error) process.exit(3);
  `);
  execFileSync(process.execPath, [script], { cwd: root, timeout: 15000 });
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(pid > 1);
  let ok = false;
  for (let i = 0; i < 30 && !ok; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      ok = res.ok;
    } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  try { process.kill(pid, 'SIGKILL'); } catch { /* 已经退出 */ }
  assert.equal(ok, true, 'zhiqu 退出后 HTTP 服务不可访问');
  assert.equal(alive, true, 'zhiqu 退出后 startJob 的进程被收掉了');
});

// shell 里用 & 起一个不重定向输出、每次请求都写日志的 HTTP 服务：
// 工具调用要立刻返回；zhiqu 退出后连续请求仍正常（不能因为父进程退出、管道读端关闭而 EPIPE 死掉）。
test('一次性容器模式：& 起的不重定向输出、持续写日志的 HTTP 服务在 zhiqu 退出后连续请求仍正常', async () => {
  const root = tmpdir();
  const pidFile = path.join(root, 'logsvc.pid');
  const port = 19000 + Math.floor(Math.random() * 1000);
  write(root, 'server.py', `
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        print("request", self.path, flush=True)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ok")
    def log_message(self, *args):
        print("log", *args, flush=True)
HTTPServer(("127.0.0.1", ${port}), H).serve_forever()
`);
  const script = path.join(root, 'run-bg.mjs');
  write(root, 'run-bg.mjs', `
    import { LocalTools } from ${JSON.stringify(new URL('../src/tools/local.js', import.meta.url).href)};
    const t = new LocalTools({ root: ${JSON.stringify(root)}, sandbox: { kind: 'direct-container' }, allowAllExtensions: true });
    const prep = t.prepareShell({ command: "python3 server.py & echo $! > ${pidFile}" });
    const started = Date.now();
    const r = await t.commitShell(prep, { policy: 'workspace-write' });
    if (r.exitCode !== 0) process.exit(3);
    if (Date.now() - started > 3000) process.exit(4);
  `);
  const t0 = Date.now();
  execFileSync(process.execPath, [script], { cwd: root, timeout: 10000 });
  assert.ok(Date.now() - t0 < 5000, '工具调用没有立刻返回');
  let pid = 0;
  for (let i = 0; i < 30 && !pid; i++) {
    try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()); } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  assert.ok(pid > 1, '后台服务没有写出 pid');
  // 连续 3 次请求：每次服务都会往 stdout/stderr 写日志
  for (let i = 0; i < 3; i++) {
    let ok = false;
    for (let j = 0; j < 30 && !ok; j++) {
      try { const res = await fetch(`http://127.0.0.1:${port}/ping${i}`); ok = res.ok; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    assert.equal(ok, true, `第 ${i + 1} 次请求失败（服务可能因 EPIPE 退出）`);
    await new Promise((r) => setTimeout(r, 100));
  }
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  try { process.kill(pid, 'SIGKILL'); } catch { /* 已经退出 */ }
  assert.equal(alive, true, 'zhiqu 退出后写日志的 HTTP 服务死了');
});
