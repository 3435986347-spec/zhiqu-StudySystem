#!/usr/bin/env node
// 不调用模型：验证对照提示词、工具面和原始多代理提示词兼容性。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolset } from '../../../zhiqu-cli/src/agent.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const source = fs.readFileSync(path.join(root, 'tools/benchmarks/roadmap/zhiqu-agent.mjs'), 'utf8');
const start = source.indexOf('export function delegationInstruction');
const end = source.indexOf('function toolStats', start);
assert(start >= 0 && end > start);
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source.slice(start, end)).toString('base64')}`;
const { delegationInstruction } = await import(moduleUrl);
const agentNames = new Set(['spawn_agent', 'wait_agent', 'send_input', 'close_agent']);
const baseCtx = { mode: 'auto', local: { allowedTools: new Set() }, remoteTools: [], skills: [] };
const singleTools = toolset({ ...baseCtx, agents: null }).map((entry) => entry.schema.function.name);
const multiTools = toolset({ ...baseCtx, agents: {} }).map((entry) => entry.schema.function.name);
assert([...agentNames].every((name) => !singleTools.includes(name)));
assert([...agentNames].every((name) => multiTools.includes(name)));

const oldRuns = [
  ['plr-1.39.0-roadmap', 'pilot-20261120-013904'],
  ['vbt-1.2.0-roadmap', 'pilot-20261120-015217'],
];
for (const [task, run] of oldRuns) {
  const instruction = fs.readFileSync(path.join(root, `benchmark-work/roadmapbench/controls/${task}/instruction.md`), 'utf8');
  const original = fs.readFileSync(path.join(root, `benchmark-work/roadmapbench/pilot-20261120/runs/${run}/${task}/logs/prompt.txt`), 'utf8');
  assert.equal(delegationInstruction(task, instruction, 'multi'), original, `${task} 多代理提示词必须逐字保持`);
  const single = delegationInstruction(task, instruction, 'single');
  assert(single.includes('single-agent control arm'));
  assert(single.includes('Do not attempt to delegate.'));
  assert(single.endsWith(instruction));
  assert(!single.includes('You must use'));
}
console.log('协议测试通过：原多代理提示词逐字不变，单代理工具表不含任何子代理工具。');
