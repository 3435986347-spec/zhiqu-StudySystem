#!/usr/bin/env node
// 汇总实际产物；不执行候选、不重评分、不调用模型。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionMetrics } from '../ruler/memory-metrics.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DEFAULT_OUT = path.join(REPO, 'benchmark-work/roadmapbench/pilot-20261120');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

function findResults(runs) {
  if (!fs.existsSync(runs)) return [];
  const found = [];
  for (const run of fs.readdirSync(runs).sort()) for (const task of fs.readdirSync(path.join(runs, run)).sort()) {
    const file = path.join(runs, run, task, 'result.json');
    if (fs.existsSync(file)) found.push({ run, task, directory: path.dirname(file), result: readJson(file) });
  }
  return found;
}

function memory(file) {
  if (!fs.existsSync(file)) return null;
  const events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const metrics = sessionMetrics(events);
  return { compactions: metrics.compactions, steps_to_act_after_compaction: metrics.stepsToAct,
    repeated_reads: metrics.repeatedReads, repeated_read_share: metrics.repeatedShare,
    todo_regressions: metrics.todoRegressions, lead_session_cache_hit_rate: metrics.hitRate };
}

const out = path.resolve(process.argv[2] || DEFAULT_OUT);
const candidates = findResults(path.join(out, 'runs'));
const tasks = candidates.map(({ run, task, directory, result }) => {
  const generation = result.generation || {};
  const protocol = readJson(path.join(directory, 'protocol.json'));
  const session = path.join(directory, 'logs/session.jsonl');
  return {
    task_id: task, run_id: run, generation_status: generation.generation_status || null,
    reward: result.reward, valid_score: result.valid_score,
    duration_ms: generation.duration_ms ?? null, rounds: generation.rounds ?? null,
    model_requests: generation.model_requests ?? null, lead_model_requests: generation.lead_model_requests ?? null,
    subagent_model_requests: generation.subagent_model_requests ?? null,
    usage: generation.usage || null, tools: generation.tools || null,
    subagents: (generation.subagents || []).map((agent) => ({ id: agent.id, role: agent.role, status: agent.status,
      task: agent.task, model_calls: agent.model_calls, tokens: agent.tokens, turns: agent.turns,
      usage: agent.usage, calls: agent.calls, tools: agent.byName, changed_files: agent.changed_files,
      error: agent.error, final_answer: agent.final_answer })),
    changed_files: generation.changed_files || [], patch_bytes: result.collection?.patch_bytes ?? null,
    model: generation.model || { id: protocol.model_id, modelName: protocol.model_name },
    memory: memory(session),
    evidence: { result: path.join(directory, 'result.json'), protocol: path.join(directory, 'protocol.json'),
      patch: path.join(directory, 'candidate.patch'), status: path.join(directory, 'git-status.log'),
      grading_output: path.join(directory, 'grading-output.log'), reward: path.join(directory, 'grading-logs/verifier/reward.json'),
      agent_result: path.join(directory, 'logs/agent-result.json'), session,
      terminal_log: path.join(directory, 'logs/agent-terminal.log') },
  };
});
const valid = tasks.filter((task) => task.valid_score && task.reward);
const usage = (key) => tasks.reduce((sum, task) => sum + (task.usage?.[key] || 0), 0);
const summary = {
  schema_version: 1, generated_at: new Date().toISOString(), benchmark: 'RoadmapBench', scope: 'two-task, one-run pilot',
  controls: fs.existsSync(path.join(out, 'control-results.json')) ? readJson(path.join(out, 'control-results.json')) : null,
  resolved: { tasks: valid.filter((task) => task.reward.reward === 1).length, total: tasks.length,
    rate: tasks.length ? valid.filter((task) => task.reward.reward === 1).length / tasks.length : null },
  mean_completion_score: valid.length ? valid.reduce((sum, task) => sum + task.reward.reward, 0) / valid.length : null,
  totals: { model_requests: tasks.reduce((sum, task) => sum + (task.model_requests || 0), 0),
    subagents: tasks.reduce((sum, task) => sum + task.subagents.length, 0),
    prompt_tokens: usage('prompt_tokens'), completion_tokens: usage('completion_tokens'), cached_tokens: usage('cached_tokens'),
    generation_duration_ms: tasks.reduce((sum, task) => sum + (task.duration_ms || 0), 0) },
  limitations: ['Only two tasks, each sampled once; not a full RoadmapBench result.',
    'No single-agent arm: these results cannot establish a causal benefit from subagents.',
    'Token usage is gateway-reported; no exact monetary cost is inferred without a provider bill.'],
  tasks,
};
if (tasks.length !== 2 || valid.length !== 2) throw new Error(`需要两题有效评分，当前 ${tasks.length} 题、${valid.length} 个有效分数`);
writeJson(path.join(out, 'results.json'), summary);
process.stdout.write(`${JSON.stringify({ resolved: summary.resolved, mean_completion_score: summary.mean_completion_score,
  totals: summary.totals, tasks: tasks.map((task) => ({ task_id: task.task_id, reward: task.reward,
    generation_status: task.generation_status, subagents: task.subagents.map((agent) => [agent.id, agent.status]) })) }, null, 2)}\n`);
