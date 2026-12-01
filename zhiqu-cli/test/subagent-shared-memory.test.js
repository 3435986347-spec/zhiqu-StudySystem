// 子 agent 共享内存测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SubAgents } from '../src/subagents.js';

test('共享内存基本操作', () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'done', stalled: false }) });
  
  // 测试设置和获取
  const result1 = agents.sharedMemory.set('key1', 'value1', 'agent-1', { lock: true });
  assert.ok(result1.ok);
  assert.equal(result1.changed, true);
  
  const result2 = agents.sharedMemory.get('key1', 'agent-1');
  assert.ok(result2.ok);
  assert.equal(result2.value, 'value1');
  
  // 测试锁冲突
  const result3 = agents.sharedMemory.set('key1', 'value2', 'agent-2');
  assert.ok(!result3.ok);
  assert.match(result3.conflict, /被 agent-1 锁住/);
  
  // 测试解锁
  const result4 = agents.sharedMemory.unlock('key1', 'agent-1');
  assert.ok(result4.ok);
  
  // 解锁后可以写入
  const result5 = agents.sharedMemory.set('key1', 'value2', 'agent-2');
  assert.ok(result5.ok);
  assert.equal(result5.previous, 'value1');
});

test('共享内存冲突记录', () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'done', stalled: false }) });
  
  // 创建冲突
  agents.sharedMemory.set('test', 'value1', 'agent-1', { lock: true });
  agents.sharedMemory.set('test', 'value2', 'agent-2'); // 这个会失败但记录冲突
  
  const conflicts = agents.sharedMemory.drainConflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].key, 'test');
  assert.ok(conflicts[0].conflicts.some(c => c.description.includes('尝试写被')));
  
  // 清空后应该为空
  const empty = agents.sharedMemory.drainConflicts();
  assert.equal(empty.length, 0);
});

test('协调建议 - 文件重叠检测', () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'done', stalled: false }) });
  
  // 模拟两个 agent 改相同文件
  const agent1 = {
    id: 'worker-1',
    role: 'worker',
    changedFiles: new Set(['src/file1.js', 'src/file2.js']),
    status: 'running' // 需要设为 running 状态
  };
  
  const agent2 = {
    id: 'worker-2', 
    role: 'worker',
    changedFiles: new Set(['src/file2.js', 'src/file3.js']), // file2.js 重叠
    status: 'running' // 需要设为 running 状态
  };
  
  // 需要手动添加到 agents map 才能被 coordinationAdvice 检测到
  agents.agents.set('worker-1', agent1);
  agents.agents.set('worker-2', agent2);
  
  const advice = agents.coordinationAdvice();
  assert.ok(advice);
  assert.match(advice, /有 1 个文件被多个子 agent 同时改动/);
  assert.match(advice, /src\/file2\.js/);
});

test('共享内存状态报告', () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'done', stalled: false }) });
  
  // 设置一些数据
  agents.sharedMemory.set('data:1', 'value1', 'agent-1');
  agents.sharedMemory.set('data:2', 'value2', 'agent-2', { lock: true });
  
  const status = agents.sharedMemoryStatus();
  assert.equal(status.size, 2);
  assert.equal(status.locked, 1);
  assert.equal(status.accessCount, 2); // 两次设置访问
});

test('子 agent 上下文包含共享内存访问', () => {
  const agents = new SubAgents({ runTurn: async () => ({ finalText: 'done', stalled: false }) });
  
  const parent = {
    ui: { note: () => {}, step: () => {}, result: () => {}, warn: () => {}, error: () => {}, line: () => {} },
    mode: 'auto',
    execReadOnly: false,
    local: { known: new Map() },
    changedFiles: new Set()
  };
  
  const agent = {
    id: 'worker-1',
    role: 'worker',
    changedFiles: new Set()
  };
  
  const ctx = agents.childContext(parent, agent);
  assert.ok(ctx.sharedMemory);
  assert.equal(typeof ctx.sharedMemory.get, 'function');
  assert.equal(typeof ctx.sharedMemory.set, 'function');
  assert.equal(typeof ctx.sharedMemory.unlock, 'function');
  assert.equal(typeof ctx.sharedMemory.myLocks, 'function');
  
  // 测试通过上下文访问
  const setResult = ctx.sharedMemory.set('test', 'value', { lock: false });
  assert.ok(setResult.ok);
  
  const getResult = ctx.sharedMemory.get('test');
  assert.ok(getResult.ok);
  assert.equal(getResult.value, 'value');
});