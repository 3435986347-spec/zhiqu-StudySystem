import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_SYSTEM_PROMPT } from '../src/prompt.js';

test('L5：系统提示明确不为了变绿改测试，也不假设未声明的库可用', () => {
  assert.match(BUILTIN_SYSTEM_PROMPT, /不要为了让测试变绿去改测试/);
  assert.match(BUILTIN_SYSTEM_PROMPT, /证据证明测试本身错了/);
  assert.match(BUILTIN_SYSTEM_PROMPT, /使用库或框架之前先确认它已经在项目的依赖/);
  assert.match(BUILTIN_SYSTEM_PROMPT, /依赖清单.*lockfile.*现有 import/);
});
