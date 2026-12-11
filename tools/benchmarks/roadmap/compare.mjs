#!/usr/bin/env node
// 汇总两题 × 两臂 × 三遍；只读实际产物，不执行候选、不重评分、不调用模型。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DEFAULT_OUT = path.join(REPO, 'benchmark-work/roadmapbench/replication-20261120');
const AGENT_TOOLS = new Set(['spawn_agent', 'wait_agent', 'send_input', 'close_agent']);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const round = (value) => value == null ? null : Number(value.toFixed(6));

function locateNew(out, task, arm, repetition) {
  const runs = path.join(out, 'runs');
  if (!fs.existsSync(runs)) return null;
  const matches = [];
  for (const run of fs.readdirSync(runs)) {
    const directory = path.join(runs, run, task);
    const protocolPath = path.join(directory, 'protocol.json');
    if (!fs.existsSync(protocolPath)) continue;
    const protocol = readJson(protocolPath);
    if (protocol.arm === arm && protocol.repetition === repetition) matches.push(directory);
  }
  if (matches.length > 1) throw new Error(`${task} ${arm} r${repetition} 有重复结果`);
  return matches[0] || null;
}

function loadRun(directory, task, arm, repetition, reused) {
  if (!directory || !fs.existsSync(path.join(directory, 'result.json'))) {
    throw new Error(`缺少 ${task} ${arm} r${repetition} 的有效结果`);
  }
  const result = readJson(path.join(directory, 'result.json'));
  const protocol = readJson(path.join(directory, 'protocol.json'));
  const generation = result.generation;
  if (!result.valid_score || !result.reward || !generation) throw new Error(`${directory} 评分或生成证据不完整`);
  if (['gateway_error', 'protocol_error', 'model_mismatch'].includes(generation.generation_status)) {
    throw new Error(`${directory} 是基础设施／协议异常，必须移出能力汇总目录`);
  }
  if ((protocol.arm || 'multi') !== arm || (protocol.repetition || 1) !== repetition || protocol.task_id !== task) {
    throw new Error(`${directory} 的协议身份不符`);
  }
  if (protocol.model_id !== 5 || protocol.model_name !== 'deepseek-flash' || protocol.max_rounds !== 80
      || protocol.effort !== 'high' || generation.model?.id !== 5 || generation.model?.modelName !== 'deepseek-flash') {
    throw new Error(`${directory} 的模型或轮数协议不符`);
  }
  const workers = generation.subagents || [];
  const requests = generation.requests || [];
  if (arm === 'single') {
    if (generation.arm !== 'single' || generation.subagent_model_requests !== 0 || workers.length !== 0
        || requests.some((request) => request.agent_id !== 'lead'
          || (request.tools || []).some((name) => AGENT_TOOLS.has(name)))) {
      throw new Error(`${directory} 的单代理隔离校验失败`);
    }
  } else if (workers.length < 2 || generation.subagent_model_requests <= 0) {
    throw new Error(`${directory} 没有实际执行多代理分工`);
  }
  const usage = generation.usage || {};
  return {
    task_id: task, arm, repetition, run_id: result.run_id, reused,
    reward: result.reward.reward, phases_passed: result.reward.phases_passed, total_phases: result.reward.total_phases,
    resolved: result.reward.reward === 1, generation_status: generation.generation_status,
    completed: generation.generation_status === 'completed', duration_ms: generation.duration_ms,
    rounds: generation.rounds, model_requests: generation.model_requests,
    lead_model_requests: generation.lead_model_requests, subagent_model_requests: generation.subagent_model_requests,
    tool_calls: generation.tools?.calls ?? null,
    usage: { prompt_tokens: usage.prompt_tokens ?? 0, completion_tokens: usage.completion_tokens ?? 0,
      cached_tokens: usage.cached_tokens ?? 0, estimated: usage.estimated ?? true, missing_usage: usage.missing_usage ?? null },
    patch_bytes: result.collection?.patch_bytes ?? null,
    workers: workers.map((worker) => ({ id: worker.id, status: worker.status, model_calls: worker.model_calls,
      tokens: worker.tokens, tool_calls: worker.calls })),
    worker_count: workers.length, budget_workers: workers.filter((worker) => worker.status === 'budget').length,
    prompt_sha256: generation.prompt_sha256, worker_sha256: generation.source?.worker_sha256 || null,
    evidence: { directory, result: path.join(directory, 'result.json'), protocol: path.join(directory, 'protocol.json'),
      grading: path.join(directory, 'grading-output.log'), reward: path.join(directory, 'grading-logs/verifier/reward.json'),
      patch: path.join(directory, 'candidate.patch'), agent: path.join(directory, 'logs/agent-result.json') },
  };
}

function aggregate(runs) {
  const scores = runs.map((run) => run.reward);
  const durations = runs.map((run) => run.duration_ms);
  return {
    runs: runs.length, rewards: scores, resolved: runs.filter((run) => run.resolved).length,
    resolved_rate: mean(runs.map((run) => Number(run.resolved))), mean_completion_score: mean(scores),
    min_completion_score: Math.min(...scores), max_completion_score: Math.max(...scores),
    completed: runs.filter((run) => run.completed).length, completed_rate: mean(runs.map((run) => Number(run.completed))),
    generation_statuses: Object.fromEntries([...new Set(runs.map((run) => run.generation_status))].map((status) =>
      [status, runs.filter((run) => run.generation_status === status).length])),
    mean_duration_ms: mean(durations), min_duration_ms: Math.min(...durations), max_duration_ms: Math.max(...durations),
    mean_model_requests: mean(runs.map((run) => run.model_requests)),
    mean_tool_calls: mean(runs.map((run) => run.tool_calls)),
    mean_prompt_tokens: mean(runs.map((run) => run.usage.prompt_tokens)),
    mean_completion_tokens: mean(runs.map((run) => run.usage.completion_tokens)),
    mean_cached_tokens: mean(runs.map((run) => run.usage.cached_tokens)),
    total_prompt_tokens: sum(runs.map((run) => run.usage.prompt_tokens)),
    total_completion_tokens: sum(runs.map((run) => run.usage.completion_tokens)),
    total_cached_tokens: sum(runs.map((run) => run.usage.cached_tokens)),
    missing_usage_requests: sum(runs.map((run) => run.usage.missing_usage || 0)),
    total_workers: sum(runs.map((run) => run.worker_count)),
    budget_workers: sum(runs.map((run) => run.budget_workers)),
    mean_patch_bytes: mean(runs.map((run) => run.patch_bytes)),
  };
}

function difference(multi, single) {
  const ratio = (a, b) => b === 0 ? null : a / b;
  return {
    resolved_rate: multi.resolved_rate - single.resolved_rate,
    mean_completion_score: multi.mean_completion_score - single.mean_completion_score,
    completed_rate: multi.completed_rate - single.completed_rate,
    mean_duration_ms: multi.mean_duration_ms - single.mean_duration_ms,
    duration_ratio: ratio(multi.mean_duration_ms, single.mean_duration_ms),
    mean_model_requests: multi.mean_model_requests - single.mean_model_requests,
    model_request_ratio: ratio(multi.mean_model_requests, single.mean_model_requests),
    mean_prompt_tokens: multi.mean_prompt_tokens - single.mean_prompt_tokens,
    prompt_token_ratio: ratio(multi.mean_prompt_tokens, single.mean_prompt_tokens),
    mean_completion_tokens: multi.mean_completion_tokens - single.mean_completion_tokens,
    completion_token_ratio: ratio(multi.mean_completion_tokens, single.mean_completion_tokens),
  };
}

const out = path.resolve(process.argv[2] || DEFAULT_OUT);
const manifest = readJson(path.join(out, 'matrix-manifest.json'));
const reused = new Map(manifest.reused_runs.map((run) => [`${run.task_id}:${run.arm}:${run.repetition}`, run]));
const tasks = [...new Set([...manifest.plan.map((run) => run.task_id), ...manifest.reused_runs.map((run) => run.task_id)])];
const cells = [...manifest.plan.map((run) => ({ ...run, reused: false })),
  ...manifest.reused_runs.map((run) => ({ task_id: run.task_id, arm: run.arm, repetition: run.repetition, reused: true }))];
const runs = cells.map((cell) => {
  const key = `${cell.task_id}:${cell.arm}:${cell.repetition}`;
  const directory = cell.reused ? reused.get(key).path : locateNew(out, cell.task_id, cell.arm, cell.repetition);
  return loadRun(directory, cell.task_id, cell.arm, cell.repetition, cell.reused);
});
for (const task of tasks) for (const arm of ['multi', 'single']) {
  const count = runs.filter((run) => run.task_id === task && run.arm === arm).length;
  if (count !== 3) throw new Error(`${task} ${arm} 需要三遍，当前 ${count}`);
}
if (runs.length !== 12) throw new Error(`需要十二遍结果，当前 ${runs.length}`);
const byTask = Object.fromEntries(tasks.map((task) => {
  const multiRuns = runs.filter((run) => run.task_id === task && run.arm === 'multi');
  const singleRuns = runs.filter((run) => run.task_id === task && run.arm === 'single');
  const multi = aggregate(multiRuns); const single = aggregate(singleRuns);
  return [task, { multi, single, observed_multi_minus_single: difference(multi, single) }];
}));
const multiAll = aggregate(runs.filter((run) => run.arm === 'multi'));
const singleAll = aggregate(runs.filter((run) => run.arm === 'single'));
const output = {
  schema_version: 1, generated_at: new Date().toISOString(), benchmark: 'RoadmapBench',
  scope: 'two tasks × two arms × three runs; initial multi-agent runs reused',
  protocol: { repository_commit: manifest.repository_commit, cli_tree: manifest.cli_tree,
    new_worker_sha256: manifest.worker_sha256, model_id: manifest.model_id, model_name: manifest.model_name,
    effort: manifest.effort, max_rounds: manifest.max_rounds },
  by_task: byTask,
  overall: { multi: multiAll, single: singleAll, observed_multi_minus_single: difference(multiAll, singleAll) },
  runs,
  infrastructure_exclusions: fs.existsSync(path.join(out, 'infrastructure-exclusions.json'))
    ? readJson(path.join(out, 'infrastructure-exclusions.json')) : null,
  limitations: [
    'Three runs per task and arm support descriptive stability estimates, not strong statistical significance claims.',
    'The first multi-agent run per task is reused; its prompt is byte-identical, but its worker harness hash predates single-arm support.',
    'Differences are observed multi-minus-single effects under this protocol, not proof of a universal causal benefit.',
    'Gateway usage may be incomplete; missing request usage is reported and no exact monetary cost is inferred.',
  ],
};
writeJson(path.join(out, 'comparison.json'), output);
const display = { by_task: Object.fromEntries(tasks.map((task) => [task, {
  multi: { rewards: byTask[task].multi.rewards, resolved_rate: byTask[task].multi.resolved_rate,
    mean_score: round(byTask[task].multi.mean_completion_score), completed: byTask[task].multi.completed },
  single: { rewards: byTask[task].single.rewards, resolved_rate: byTask[task].single.resolved_rate,
    mean_score: round(byTask[task].single.mean_completion_score), completed: byTask[task].single.completed },
  observed_score_difference: round(byTask[task].observed_multi_minus_single.mean_completion_score),
}])) };
process.stdout.write(`${JSON.stringify(display, null, 2)}\n`);
