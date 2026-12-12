import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { gitEnv } from '../src/batch.js';
import { resolveOnPath } from '../src/tools/exec.js';

test('/batch 的 git 子进程不继承 ZHIQU_TOKEN，也不读系统/用户 git 配置（第三百零一轮 F62）', () => {
  const git = resolveOnPath('git');
  assert.ok(git, '这台机器上没有 git，判据跑不了');
  const old = process.env.ZHIQU_TOKEN;
  process.env.ZHIQU_TOKEN = 'zqp_secret_should_not_leak';
  try {
    const env = gitEnv(git, process.cwd());
    assert.equal(env.ZHIQU_TOKEN, undefined, 'git 子进程拿到了 ZHIQU_TOKEN');
    assert.equal(env.GIT_CONFIG_GLOBAL, os.devNull, '没有把用户 git 配置指到 /dev/null');
    assert.equal(env.GIT_CONFIG_NOSYSTEM, '1', '没有关掉系统 git 配置');
    assert.notEqual(env.HOME, process.env.HOME, 'git 子进程拿到了真实家目录');
  } finally {
    if (old === undefined) delete process.env.ZHIQU_TOKEN;
    else process.env.ZHIQU_TOKEN = old;
  }
});
