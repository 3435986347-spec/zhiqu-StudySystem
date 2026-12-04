import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, appendFile, symlink, rm, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const { verifyBundle } = await import(process.env.PINGLET_VERIFY_MODULE || new URL('../verify-bundle.mjs', import.meta.url));

async function prepare(t) {
  const temp = await mkdtemp(join(tmpdir(), 'zhiqu-pinglet-bundle-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const output = join(temp, 'pinglet-bundle');
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../prepare-bundle.mjs', import.meta.url)), output], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return output;
}
test('离线包可校验；程序被修改后在安装前拒绝', async t => {
  const output = await prepare(t);
  await verifyBundle(output);
  await appendFile(join(output, 'server.mjs'), '\n// tampered after packaging\n');
  await assert.rejects(verifyBundle(output), /checksum mismatch/);
});
test('离线包不接收指向目录外的符号链接', async t => {
  const output = await prepare(t);
  const outside = join(output, '..', 'outside.txt');
  await writeFile(outside, 'outside the approved bundle');
  await symlink(outside, join(output, 'unexpected-link'));
  // 即使清单列着这条路径、哈希也相同，仍须拒绝链接本身；不能靠“不在清单里”代替这道边界。
  const manifestFile = join(output, 'bundle.manifest.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  manifest.files.push({ path: 'unexpected-link', sha256: createHash('sha256').update(await readFile(outside)).digest('hex') });
  await writeFile(manifestFile, JSON.stringify(manifest));
  await assert.rejects(verifyBundle(output), /symlink/);
});

test('通过 current 符号链接启动时也真的监听 3456', async t => {
  const output = await prepare(t);
  const current = join(output, '..', 'current');
  await symlink(output, current);
  const data = await mkdtemp(join(tmpdir(), 'zhiqu-pinglet-data-'));
  t.after(() => rm(data, { recursive: true, force: true }));
  const child = spawn(process.execPath, [join(current, 'server.mjs')], {
    env: { ...process.env, PINGLET_ADMIN_USER: 'admin', PINGLET_ADMIN_PASSWORD: 'x'.repeat(40), PINGLET_DATA_DIR: data },
    stdio: 'ignore',
  });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  let health = null;
  for (let i = 0; i < 50 && !health; i++) {
    await delay(100);
    try { health = await fetch('http://127.0.0.1:3456/health'); } catch {}
  }
  assert.ok(health && health.ok, '通过 current 符号链接启动时必须监听健康检查；否则部署脚本会一直回退');
});
