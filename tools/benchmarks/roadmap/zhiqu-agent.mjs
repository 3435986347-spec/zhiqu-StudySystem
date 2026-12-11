#!/usr/bin/env node
// RoadmapBench 单题运行器：只收公开说明与网关凭据；隐藏测试、参考答案不进入本进程。
// 直接复用 zhiqu-cli 的生产 agent 循环、工具与子代理实现，不用补全接口代替 coding agent。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { Api } from '../../../zhiqu-cli/src/api.js';
import { runTurn } from '../../../zhiqu-cli/src/agent.js';
import { BUILTIN_SYSTEM_PROMPT } from '../../../zhiqu-cli/src/prompt.js';
import { LocalTools } from '../../../zhiqu-cli/src/tools/local.js';
import { LOCAL_DEFAULT_COMMANDS } from '../../../zhiqu-cli/src/tools/execrules.js';
import { SessionStore } from '../../../zhiqu-cli/src/session.js';
import { Ui } from '../../../zhiqu-cli/src/ui.js';
import { SubAgents, DEFAULT_AGENT_LIMITS } from '../../../zhiqu-cli/src/subagents.js';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const redact = (value, token) => String(value ?? '').split(token || '\0').join('[REDACTED]')
  .replace(/\b(?:zqp_[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._~+\/-]+=*)/g, '[REDACTED]');
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

export function delegationInstruction(taskId, instruction, arm = 'multi') {
  const delegation = arm === 'single'
    ? `This is the single-agent control arm. Do all implementation and verification yourself; no subagent tools are available.`
    : taskId.startsWith('vbt-')
      ? `You must use exactly three worker subagents for the initial implementation: one for coercion actions, one for examples/getExamples, and one for ISBN. Give them disjoint file ownership. The lead agent must integrate their work, inspect exports, and run the public build/checks.`
      : `You must use two or three worker subagents for the initial implementation. Partition the five targets by cohesive file ownership, keeping the ASCII parser and namespace safety in separate assignments where practical. The lead agent must handle coupling, integrate the work, and run focused public checks.`;
  const execution = arm === 'single'
    ? `Do not attempt to delegate. Inspect the existing code, implement every target, and run the public build/checks yourself.\n`
    : `Use spawn_agent and wait_agent from the shipped zhiqu tools. Workers cannot see this prompt, so include all requirements relevant to their assignment and exact file ownership in each worker task. Do not modify product source files assigned to another worker while it is still running.\n`;
  const completion = arm === 'single'
    ? `Before finishing, inspect the actual diff and run appropriate public build/tests. Report unfinished checks honestly.`
    : `Before finishing, collect every worker result, inspect the actual diff, and run appropriate public build/tests. Report unfinished checks honestly.`;
  return `Work in the existing repository at /app. Implement the complete public roadmap below; do not stop at a plan.\n\n${delegation}\n`
    + execution
    + `Only the public repository and this instruction are available. Do not access GitHub, Hugging Face, target-release source, /tests, /solution, reference patches, or hidden tests. Do not retrieve an upstream solution. You may inspect the existing repository's own source and tests and run already-installed toolchains. Preserve backward compatibility and keep changes focused on the roadmap.\n`
    + `${completion}\n\nPUBLIC ROADMAP (${taskId}):\n${instruction}`;
}

function toolStats(messages) {
  const byName = {};
  let calls = 0;
  for (const message of messages) for (const call of message.tool_calls || []) {
    const name = call.function?.name || 'unknown';
    byName[name] = (byName[name] || 0) + 1;
    calls++;
  }
  return { calls, byName, results: messages.filter((message) => message.role === 'tool').length };
}

async function readPayload() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2_000_000) throw new Error('输入过大');
    chunks.push(chunk);
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!payload.auth?.server || !payload.auth?.token) throw new Error('缺少网关认证');
  if (!Number.isSafeInteger(payload.modelId) || !payload.taskId || !/^[a-z0-9.-]+$/.test(payload.taskId)) throw new Error('任务或模型配置无效');
  const arm = payload.arm || 'multi';
  if (!['multi', 'single'].includes(arm)) throw new Error('对照臂无效');
  const limits = { maxRounds: 80, timeoutMs: 1_800_000, ...payload.limits };
  if (!Number.isSafeInteger(limits.maxRounds) || limits.maxRounds < 1 || limits.maxRounds > 100
      || !Number.isSafeInteger(limits.timeoutMs) || limits.timeoutMs < 1000 || limits.timeoutMs > 1_800_000) throw new Error('轮数或时限无效');
  return { ...payload, arm, limits };
}

async function main() {
  const payload = await readPayload();
  const root = fs.realpathSync('/app');
  const instruction = fs.readFileSync('/task/instruction.md', 'utf8');
  const prompt = delegationInstruction(payload.taskId, instruction, payload.arm);
  const logs = '/logs';
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, 'prompt.txt'), prompt, { mode: 0o600 });
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const controller = new AbortController();
  const requests = [];
  let log = '';
  let timedOut = false;
  let interrupted = false;
  let protocolError = null;
  let modelMismatch = null;
  let lastRequestStarted = -Infinity;
  let pacingWaitMs = 0;
  const output = new Writable({ write(chunk, _encoding, done) {
    const text = chunk.toString();
    if (log.length < 8_000_000) log += text.slice(0, 8_000_000 - log.length);
    done();
  } });
  const input = new PassThrough(); input.end();
  const ui = new Ui({ input, output, interactive: false, color: false });
  const api = new Api({ server: payload.auth.server, token: payload.auth.token });
  const metadata = await api.get('/api/harness/models', { retry: false, timeoutMs: 15_000 });
  const model = (metadata.models || []).find((entry) => entry.id === payload.modelId);
  if (!model || model.toolCalling !== true || model.modelName !== 'deepseek-flash') throw new Error('指定模型不可用或不是约定的 deepseek-flash');
  const originalStream = api.stream;
  api.stream = async function (pathname, body, onEvent, options) {
    if (pathname !== '/api/harness/model/stream' || body.modelId !== model.id) {
      protocolError = '非协议模型请求'; controller.abort(); throw new Error(protocolError);
    }
    if (payload.arm === 'single' && body.tools.some((tool) => /^(?:spawn_agent|wait_agent|send_input|close_agent)$/.test(tool.function.name))) {
      protocolError = '单代理对照出现了子代理工具'; controller.abort(); throw new Error(protocolError);
    }
    // 网关限流按请求开始时间计；子代理也走同一个节流器。
    const waitMs = Math.max(0, Math.ceil(lastRequestStarted + 1200 - performance.now()));
    const waitStarted = performance.now();
    if (waitMs) await new Promise((resolve, reject) => {
      const signal = options?.signal || controller.signal;
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(); };
      const timer = setTimeout(finish, waitMs);
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('请求节流被中断')); };
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    }).finally(() => { pacingWaitMs += performance.now() - waitStarted; });
    const requestStarted = performance.now(); lastRequestStarted = requestStarted;
    const childPrompt = body.messages.find((message) => message.role === 'user'
      && typeof message.content === 'string' && message.content.startsWith('你是主 agent 派出来的子 agent'));
    const agentId = childPrompt ? /^你是主 agent 派出来的子 agent\s+(\S+)/.exec(childPrompt.content)?.[1] || 'unknown-child' : 'lead';
    const item = { index: requests.length + 1, agent_id: agentId, agent_round: body.tools.length > 0,
      requested_model_id: body.modelId, started_ms: Math.round(requestStarted - started), messages: body.messages.length,
      reasoning: body.reasoning || null, requested_max_tokens: body.maxTokens, tools: body.tools.map((tool) => tool.function.name) };
    requests.push(item);
    let verified = false;
    try {
      await originalStream.call(api, pathname, body, (name, data) => {
        if (name === 'start') {
          item.actual_model = { id: data.model?.id, label: data.model?.label, modelName: data.model?.modelName,
            providerType: data.model?.providerType };
          item.context_window = data.contextWindow; item.max_tokens = data.maxTokens;
          item.dropped_messages = data.droppedMessages || 0; item.elided_tool_outputs = data.elidedToolOutputs || 0;
          if (data.model?.id !== model.id || data.model?.modelName !== model.modelName) {
            modelMismatch = '网关返回的模型与协议不符'; controller.abort(); throw new Error(modelMismatch);
          }
          verified = true;
        } else if (!verified) {
          protocolError = '模型元数据之前收到了数据'; controller.abort(); throw new Error(protocolError);
        }
        if (name === 'done') {
          item.finish_reason = data.finishReason;
          item.usage = { promptTokens: data.usage?.promptTokens ?? null, completionTokens: data.usage?.completionTokens ?? null,
            cachedTokens: data.usage?.cachedTokens ?? null, estimated: data.usage?.estimated ?? true };
        }
        onEvent(name, data);
      }, options);
      if (!verified) { protocolError = '模型流缺少 start 元数据'; throw new Error(protocolError); }
    } catch (error) {
      item.error = redact(error.message, payload.auth.token); throw error;
    } finally { item.duration_ms = Math.round(performance.now() - requestStarted); }
  };
  const extraCommands = payload.taskId.startsWith('vbt-') ? ['pnpm', 'npx'] : [];
  const allowedCommands = [...new Set([...LOCAL_DEFAULT_COMMANDS, ...extraCommands])];
  const local = new LocalTools({ root, commands: allowedCommands, execTimeoutMs: 180_000 });
  local.chrome = null;
  const store = new SessionStore(root);
  const session = store.create({ model: model.label || model.modelName });
  const ctx = {
    api, ui, root, mode: 'auto', effort: 'high', maxRounds: payload.limits.maxRounds,
    local, store, session, messages: [], modelClient: null,
    agents: payload.arm === 'multi' ? new SubAgents({ runTurn, limits: DEFAULT_AGENT_LIMITS }) : null,
    allow: { write: false, run: false, delete: false, tasks: false, mcp: new Set() },
    usage: { prompt: 0, completion: 0, cached: 0 }, changedFiles: new Set(), todos: [],
    system: { text: BUILTIN_SYSTEM_PROMPT }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    archiveDisabled: true, verbose: false, model,
  };
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, payload.limits.timeoutMs);
  const interrupt = () => { interrupted = true; controller.abort(); };
  process.once('SIGTERM', interrupt); process.once('SIGINT', interrupt);
  let status = 'completed'; let error = null; let result = null;
  try {
    result = await runTurn(ctx, prompt, { signal: controller.signal });
    if (timedOut) status = 'timeout';
    else if (interrupted) status = 'interrupted';
    else if (result?.stalled) status = 'stalled';
    else if (!result?.finalText && requests.filter((request) => request.agent_id === 'lead' && request.agent_round).length >= payload.limits.maxRounds) status = 'round_limit';
  } catch (caught) {
    status = modelMismatch ? 'model_mismatch' : protocolError ? 'protocol_error' : timedOut ? 'timeout'
      : interrupted ? 'interrupted' : 'gateway_error';
    error = redact(modelMismatch || protocolError || caught.message, payload.auth.token);
  } finally {
    clearTimeout(timer); controller.abort();
    if (ctx.agents) await ctx.agents.stopAll(interrupted ? 'interrupted' : 'closed');
    process.removeListener('SIGTERM', interrupt); process.removeListener('SIGINT', interrupt);
    api.stream = originalStream; ui.close();
  }
  const subagents = (ctx.agents?.list() || []).map((agent) => ({
    id: agent.id, role: agent.role, task: agent.task, status: agent.status, stop_reason: agent.stopReason,
    started_at: new Date(agent.startedAt).toISOString(), ended_at: agent.endedAt ? new Date(agent.endedAt).toISOString() : null,
    model_calls: agent.calls, turns: agent.turns, tokens: agent.tokens, usage: agent.ctx.usage,
    ...toolStats(agent.ctx.messages), changed_files: [...agent.changedFiles], error: agent.error,
    final_answer: redact(agent.result?.finalText || '', payload.auth.token),
  }));
  const sessionFile = store.file(session.id);
  if (fs.existsSync(sessionFile)) fs.copyFileSync(sessionFile, path.join(logs, 'session.jsonl'));
  fs.writeFileSync(path.join(logs, 'agent-terminal.log'), redact(log, payload.auth.token), { mode: 0o600 });
  const leadTools = toolStats(ctx.messages);
  const allTools = { calls: leadTools.calls + subagents.reduce((sum, agent) => sum + agent.calls, 0),
    lead: leadTools, subagents: Object.fromEntries(subagents.map((agent) => [agent.id, { calls: agent.calls, byName: agent.byName }])) };
  const diagnostic = {
    schema_version: 1, task_id: payload.taskId, arm: payload.arm, generation_status: status, started_at: startedAt,
    duration_ms: Math.round(performance.now() - started), prompt_sha256: sha256(prompt), model,
    limits: payload.limits, effort: 'high', allowed_commands: allowedCommands,
    subagent_limits: payload.arm === 'multi' ? DEFAULT_AGENT_LIMITS : null,
    rounds: requests.filter((request) => request.agent_id === 'lead' && request.agent_round && request.finish_reason != null).length,
    model_requests: requests.length, lead_model_requests: requests.filter((request) => request.agent_id === 'lead').length,
    subagent_model_requests: requests.filter((request) => request.agent_id !== 'lead').length,
    usage: { prompt_tokens: ctx.usage.prompt, completion_tokens: ctx.usage.completion, cached_tokens: ctx.usage.cached,
      estimated: requests.some((request) => request.usage?.estimated !== false),
      missing_usage: requests.filter((request) => !request.usage).length },
    transport_wait_ms: Math.round(pacingWaitMs), tools: allTools, subagents,
    changed_files: (result?.changedFiles || [...ctx.changedFiles]).map((file) => redact(file, payload.auth.token)),
    final_answer: redact(result?.finalText || '', payload.auth.token), requests,
    session: 'session.jsonl', source: { node: process.version, worker_sha256: sha256(fs.readFileSync(new URL(import.meta.url))),
      system_prompt_sha256: sha256(BUILTIN_SYSTEM_PROMPT) },
    ...(error ? { error } : {}),
  };
  writeJson(path.join(logs, 'agent-result.json'), JSON.parse(redact(JSON.stringify(diagnostic), payload.auth.token)));
  process.stdout.write(`${JSON.stringify({ task_id: payload.taskId, generation_status: status, rounds: diagnostic.rounds,
    model_requests: diagnostic.model_requests, subagents: subagents.map((agent) => ({ id: agent.id, status: agent.status })),
    usage: diagnostic.usage, error })}\n`);
  process.exitCode = status === 'completed' ? 0 : 2;
}

main().catch((error) => {
  // 不回显 stdin；其中含真实凭据。
  process.stderr.write(`Roadmap worker 初始化失败：${redact(error.message, process.env.ZHIQU_TOKEN)}\n`);
  process.exitCode = 1;
});
