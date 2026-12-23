import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { budgetGuardMiddleware, MiddlewarePipeline } from '../src/middleware.js';
import { compareSemver, LocalDesktopDaemon, verifyFileSha256 } from '../src/host/local-daemon.js';
import { tmpdir } from './helpers.js';

test('MiddlewarePipeline 按序执行前后钩子并在预算超限时中止', async () => {
  const trace = [];
  const pipe = new MiddlewarePipeline([
    budgetGuardMiddleware({ maxRounds: 3, maxCost: 1.0, costOf: (u) => u.cost }),
    {
      beforeModel: () => { trace.push('beforeModel'); },
      beforeTool: (_s, call) => {
        trace.push(`beforeTool:${call.name}`);
        if (call.name === 'forbidden') return { block: true, message: 'blocked by policy' };
      },
      afterTool: (_s, _c, res) => `${res}|audited`,
    },
  ]);

  assert.equal((await pipe.runBeforeModel({ round: 1, usage: { cost: 0.2 } })).stop, false);
  assert.equal((await pipe.runBeforeModel({ round: 3, usage: { cost: 0.2 } })).reason, 'max_rounds');
  assert.equal((await pipe.runBeforeModel({ round: 1, usage: { cost: 1.2 } })).reason, 'max_cost');

  assert.equal((await pipe.runBeforeTool({}, { name: 'read_file' })).block, false);
  assert.equal((await pipe.runBeforeTool({}, { name: 'forbidden' })).block, true);
  assert.equal(await pipe.runAfterTool({}, { name: 'read_file' }, 'ok'), 'ok|audited');
  assert.ok(trace.includes('beforeModel') && trace.includes('beforeTool:forbidden'));
});

test('LocalDesktopDaemon 统一管理跨平台文件夹授权、家目录拒收、版本对比与 SHA-256 校验', () => {
  const dir = tmpdir();
  const stateFile = path.join(dir, 'folders.json');
  const home = '/Users/alice';
  const daemon = new LocalDesktopDaemon({ stateFile, homeDir: home });

  // 拒绝家目录及其父目录
  assert.equal(daemon.handle({ action: 'folders.authorize', path: '/Users/alice' }).ok, false);
  assert.equal(daemon.handle({ action: 'folders.authorize', path: '/Users' }).ok, false);

  // 正常项目目录授权持久化
  const ok = daemon.handle({ action: 'folders.authorize', path: '/Users/alice/work/app' });
  assert.equal(ok.ok, true);
  assert.equal(daemon.handle({ action: 'folders.check', path: '/Users/alice/work/app/' }).authorized, true);

  // 跨平台版本号对比与安装包 SHA-256 校验
  assert.equal(compareSemver('2.1.0', '2.0.7'), 1);
  assert.equal(compareSemver('2.1.0', '2.1.0'), 0);
  const pkg = path.join(dir, 'installer.bin');
  fs.writeFileSync(pkg, 'zhiqu-desktop-binary');
  const sha = crypto.createHash('sha256').update('zhiqu-desktop-binary').digest('hex');
  assert.equal(verifyFileSha256(pkg, sha), true);
  assert.equal(daemon.handle({ action: 'update.verify', filePath: pkg, expectedSha256: '0'.repeat(64) }).valid, false);
});
