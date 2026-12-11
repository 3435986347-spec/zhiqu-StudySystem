// 上下文占用（第二百六十五轮）：/usage 弹出的长条 + 每类说明。
// 用户 2026-12-06：/usage 之后弹出一个长条矩形框，填了多少表示当前上下文占用了多少，下面说明占用情况。
// 判据管三件事：拆分和 estimatedPrompt 对得上（漏一项长条就骗人）；长条按比例填、非零类别至少一格、各类一色；
// 窄终端和没有颜色时也画得出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextUsageOf, estimatedPrompt, systemText } from '../src/agent.js';
import { CATEGORIES, contextUsageFromTokens, DEFAULT_WINDOW, splitMessages } from '../src/context-usage.js';
import { contextBarLines, contextSegments } from '../src/render/context-bar.js';
import { displayWidth } from '../src/render/term.js';
import { estimateMessages, estimateTokens, IMAGE_TOKENS } from '../src/compact.js';
import { resumeInto, slash } from '../src/cli.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { PassThrough } from 'node:stream';
import readline from 'node:readline';
import { createBridge, runHosted } from '../src/host/code-host.js';
import { openAppSession } from '../src/handoff.js';
import { startFakeHarness } from './fixtures/fake-harness.js';
import fs from 'node:fs';
import path from 'node:path';
import { fakeUi, tmpdir, write } from './helpers.js';

function makeCtx({ window = 64_000, known = true } = {}) {
  const root = tmpdir();
  const store = new SessionStore(root);
  return {
    ui: fakeUi([]), root, mode: 'auto', maxRounds: 10,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0, cached: 0 }, changedFiles: new Set(),
    system: { text: '系统内容' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [],
    model: { id: 1, label: '假模型', effectiveContextWindow: window, ...(known ? { contextWindowTokens: window } : {}) },
  };
}
const byKey = (u) => Object.fromEntries(u.categories.map((c) => [c.key, c.tokens]));
const filledOf = (text) => (text.match(/█/g) || []).length;

test('拆分：五类加起来就是 estimatedPrompt；工具结果和调用参数进「工具调用与结果」，图按张进「图片」，思考进「消息」', () => {
  const ctx = makeCtx();
  ctx.messages.push(
    { role: 'user', content: '读一下 a.txt' },
    { role: 'assistant', content: '好', reasoning_content: '想'.repeat(50), tool_calls: [{ id: '1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] },
    { role: 'tool', tool_call_id: '1', content: '内'.repeat(300) },
    { role: 'user', content: [{ type: 'text', text: '看这张' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] },
    { role: 'assistant', content: '看完了' },
  );
  const u = contextUsageOf(ctx);
  assert.deepEqual(u.categories.map((c) => c.key), ['system', 'tools', 'messages', 'toolCalls', 'images']);
  assert.deepEqual(CATEGORIES.map((c) => c.key), ['system', 'tools', 'messages', 'toolCalls', 'images']);
  assert.equal(u.used, estimatedPrompt(ctx));
  assert.equal(u.categories.reduce((n, c) => n + c.tokens, 0), estimatedPrompt(ctx), '长条上的每一格都要有出处');
  assert.equal(u.free, u.window - u.used);
  const by = byKey(u);
  assert.equal(by.system, estimateTokens(systemText(ctx)));
  assert.equal(by.images, IMAGE_TOKENS, '图按张算，不是按 base64 的字数');
  assert.equal(by.toolCalls, estimateTokens(JSON.stringify(ctx.messages[1].tool_calls)) + 4 + estimateTokens('内'.repeat(300)));
  assert.equal(by.messages, 4 + estimateTokens('读一下 a.txt') + 4 + estimateTokens('好') + estimateTokens('想'.repeat(50)) + 4 + estimateTokens('看这张') + 4 + estimateTokens('看完了'));
  // 纯函数那一层：拆历史和 estimateMessages 逐条对得上
  const parts = splitMessages(ctx.messages);
  assert.equal(parts.messages + parts.toolCalls + parts.images, estimateMessages(ctx.messages));
  // 空历史：只剩系统提示和工具表
  const empty = contextUsageOf(makeCtx());
  assert.deepEqual(byKey(empty), { ...byKey(empty), messages: 0, toolCalls: 0, images: 0 });
  assert.ok(empty.used > 0, '系统提示和工具表一开工就占地方');
});

test('窗口：模型没填上下文窗口时按默认算并在 /usage 里说明，不给假的百分比', async () => {
  const unknown = contextUsageOf(makeCtx({ known: false, window: undefined }));
  assert.equal(unknown.window, DEFAULT_WINDOW);
  assert.equal(unknown.windowKnown, false);
  const known = contextUsageOf(makeCtx({ window: 128_000 }));
  assert.equal(known.window, 128_000);
  assert.equal(known.windowKnown, true);
  const a = makeCtx({ known: false, window: undefined });
  await slash(a, '/usage');
  assert.match(a.ui.text(), /按默认/, a.ui.text());
  const b = makeCtx({ window: 128_000 });
  await slash(b, '/usage');
  assert.ok(!/按默认/.test(b.ui.text()), b.ui.text());
});

test('/usage：把现在的上下文占用报给服务器（应用里那段对话显示同一个数）；报不上去不影响 /usage；直连模式不发', async () => {
  const ctx = makeCtx({ window: 100_000 });
  ctx.messages.push({ role: 'user', content: '你好' }, { role: 'assistant', content: '在' });
  const posts = [];
  ctx.api = { post: async (p, body) => { posts.push([p, body]); return { stored: true }; }, get: async () => { throw new Error('没有这个接口'); } };
  await slash(ctx, '/usage');
  assert.equal(posts.length, 1, '没有把占用报给服务器');
  assert.equal(posts[0][0], `/api/harness/sessions/${ctx.session.id}/context`);
  assert.deepEqual(posts[0][1].contextUsage, contextUsageOf(ctx), '报的不是 /usage 画的这一份');

  const broken = makeCtx({ window: 100_000 });
  broken.api = { post: async () => { throw new Error('服务器不在'); }, get: async () => { throw new Error('服务器不在'); } };
  await slash(broken, '/usage');
  assert.match(broken.ui.text(), /上下文占用/, '报不上去不该让 /usage 出不来');

  const direct = makeCtx({ window: 100_000 });
  await slash(direct, '/usage');
  assert.match(direct.ui.text(), /直连模式/);
});

test('恢复会话时也报一次（第二百六十九轮）：应用里打开这段对话就是命令行 /usage 的数', () => {
  const root = tmpdir();
  const ctx = makeCtx({ root });
  const first = ctx.store.create();
  ctx.store.append(first.id, { type: 'message', message: { role: 'user', content: '第一段' } });
  ctx.store.append(first.id, { type: 'message', message: { role: 'assistant', content: '好' } });
  const posts = [];
  ctx.api = { post: async (p, body) => { posts.push([p, body]); return {}; } };
  ctx.session = ctx.store.create();
  ctx.messages = [];
  resumeInto(ctx, first.id);
  assert.equal(posts.length, 1, '恢复会话时没有报一次');
  assert.equal(posts[0][0], `/api/harness/sessions/${first.id}/context`);
  assert.deepEqual(posts[0][1].contextUsage, contextUsageOf(ctx));
});

test('长条：按占用比例填；非零的类别至少一格；各类格数加起来等于填的格数；超了不越界', () => {
  const u = contextUsageFromTokens({ system: 2_000, tools: 9_600, messages: 318, window: 100_000 });
  const seg = contextSegments(u, 50);
  assert.equal(seg.width, 50);
  assert.equal(seg.filled, 6, '12% × 50 格 = 6 格');
  assert.deepEqual(seg.cells.filter((c) => c.cells > 0).map((c) => [c.key, c.cells]), [['system', 1], ['tools', 4], ['messages', 1]]);
  assert.equal(seg.cells.reduce((n, c) => n + c.cells, 0), seg.filled);
  // 类别比格子多（用得很少）：只给最大的几类各一格
  const tiny = contextSegments(contextUsageFromTokens({ system: 10, tools: 9, messages: 8, toolCalls: 7, images: 6, window: 100_000 }), 20);
  assert.equal(tiny.filled, 1);
  assert.deepEqual(tiny.cells.filter((c) => c.cells > 0).map((c) => c.key), ['system']);
  // 满了：整条都是满的，剩余 0
  const full = contextSegments(contextUsageFromTokens({ system: 60_000, tools: 40_000, window: 100_000 }), 30);
  assert.equal(full.filled, 30);
  const over = contextUsageFromTokens({ system: 90_000, tools: 40_000, window: 100_000 });
  assert.equal(over.free, 0, '超了就是超了：剩余不能是负数');
  assert.equal(contextSegments(over, 30).filled, 30);
  // 空的上下文也画得出来
  const none = contextSegments(contextUsageFromTokens({ window: 100_000 }), 30);
  assert.equal(none.filled, 0);
});

test('分色：长条上每一类一种颜色，图例的色块和长条上那一段同色；没有颜色时一个转义符都不带', () => {
  const u = contextUsageFromTokens({ system: 2_000, tools: 9_600, messages: 1_000, toolCalls: 500, images: 300, window: 100_000 });
  const colored = contextBarLines(u, { cols: 80, color: true });
  const bar = colored.find((l) => l.includes('█'));
  // 五类的色块各取一个颜色：五个必须互不相同（只数长条上有几种颜色会漏 —— 两类同色时种类还是五种）
  const swatches = CATEGORIES.map((c) => {
    const legend = colored.find((l) => l.includes(c.label));
    assert.ok(legend, `图例里要有「${c.label}」`);
    const swatch = /\u001b\[([0-9;]+)m■/.exec(legend);
    assert.ok(swatch, `「${c.label}」的色块要上色：${legend}`);
    assert.ok(bar.includes(`\u001b[${swatch[1]}m`), `长条上「${c.label}」那一段要和图例同色（${swatch[1]}）`);
    return swatch[1];
  });
  assert.equal(new Set(swatches).size, CATEGORIES.length, `五类要五种颜色：${swatches.join(' ')}`);
  assert.equal(new Set(colored.map((l) => displayWidth(l))).size, 1, '80 列时框的各行不等宽');
  assert.match(bar.replace(/\u001b\[[0-9;]*m/g, ''), /\d+%/, '百分比标在长条这一行上');
  const plain = contextBarLines(u, { cols: 80, color: false });
  assert.ok(!plain.some((l) => l.includes('\u001b')), '没有颜色时不能带转义符');
  assert.equal(plain.length, colored.length);
});

test('窄终端：12 到 60 列每一行都不出界，长条至少 4 格，图例还在', () => {
  const u = contextUsageFromTokens({ system: 2_000, tools: 9_600, messages: 1_000, toolCalls: 500, images: 300, window: 20_000 });
  for (const cols of [60, 40, 30, 20, 12]) {
    const lines = contextBarLines(u, { cols, color: false });
    for (const line of lines) assert.ok(displayWidth(line) <= cols, `${cols} 列时这一行出界了（${displayWidth(line)}）：${line}`);
    // 用户 2026-12-06：左右竖线和上方的圆角没对齐 —— 框的每一行必须一样宽（上边框原来少一格）
    const widths = new Set(lines.map((l) => displayWidth(l)));
    assert.equal(widths.size, 1, `${cols} 列时框的各行不等宽：${lines.map((l) => displayWidth(l)).join(' / ')}`);
    const bar = lines.find((l) => l.includes('█'));
    assert.ok(bar, `${cols} 列时要有长条`);
    assert.ok(filledOf(bar) >= 4, `${cols} 列时填了 ${filledOf(bar)} 格`);
    assert.ok(lines.some((l) => /剩余/.test(l)), `${cols} 列时图例里要有剩余空间（太窄时截短）`);
    if (cols >= 20) assert.ok(lines.some((l) => /剩余空间/.test(l)), `${cols} 列时图例里要有完整的「剩余空间」`);
  }
});

/** 假后端：按脚本回模型调用（和 code-host.test.js 同一套）。 */
function fakeBackend(replies) {
  const toHost = new PassThrough();
  const fromHost = new PassThrough();
  let n = 0;
  readline.createInterface({ input: fromHost }).on('line', (line) => {
    const msg = JSON.parse(line);
    const reply = (m) => toHost.write(JSON.stringify(m) + '\n');
    if (msg.type !== 'model') return;
    const r = replies[Math.min(n++, replies.length - 1)];
    reply({ type: 'event', id: msg.id, name: 'start', data: { contextWindow: 1_000_000 } });
    const calls = (r.calls || []).map((c, i) => ({ id: 'c' + n + '_' + i, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
    const message = { role: 'assistant', content: r.text || '' };
    if (calls.length) message.tool_calls = calls;
    reply({ type: 'event', id: msg.id, name: 'done', data: { message, finishReason: calls.length ? 'tool_calls' : 'stop', maxTokens: 16384,
      usage: { promptTokens: 1000, completionTokens: 10 } } });
  });
  return createBridge({ input: toHost, output: fromHost });
}

test('代码模式宿主：收尾时把上下文占用一起交回 —— 五类齐全、加起来等于 used，工具表和工具结果都算进去了', async () => {
  const root = tmpdir();
  write(root, 'a.txt', '内容\n'.repeat(200));
  const bridge = fakeBackend([{ calls: [{ name: 'read_file', args: { path: 'a.txt' } }] }, { text: '读完了' }]);
  const result = await runHosted(bridge, { type: 'run', root, message: '读一下 a.txt', maxRounds: 10,
    model: { id: 6, label: '测试模型', modelName: 'fake', effectiveContextWindow: 1_000_000, contextWindowTokens: 1_000_000 } });
  const u = result.contextUsage;
  assert.ok(u, '宿主没有交回上下文占用');
  assert.deepEqual(u.categories.map((c) => c.key), ['system', 'tools', 'messages', 'toolCalls', 'images']);
  assert.equal(u.categories.reduce((n, c) => n + c.tokens, 0), u.used);
  assert.equal(u.window, 1_000_000);
  assert.equal(u.windowKnown, true);
  const by = Object.fromEntries(u.categories.map((c) => [c.key, c.tokens]));
  assert.ok(by.tools > 0, '工具表要算进去');
  assert.ok(by.toolCalls > 0, '读过文件：工具结果要算进「工具调用与结果」');
  assert.ok(by.system > 0 && by.messages > 0);
});

test('宿主的 context 命令（第二百六十九轮）：只读会话记录算占用，不调模型、不写任何东西；没有记录就说没有', async () => {
  const server = await startFakeHarness();
  const root = tmpdir();
  const home = tmpdir();
  try {
    const run = (sessionId) => runHosted(fakeBackend([{ text: '不该调模型' }]), { type: 'run', root, home, message: '', history: [], command: 'context',
      sessionId, canShell: false, level: 'READ', model: { id: 1 },
      local: { server: server.url, token: 'zqp_' + 'a'.repeat(24) } });

    // 没有这段会话的记录：照实说，文件夹里不留任何东西
    const missing = await run('no-such-session');
    assert.match(missing.error, /没有这段会话的记录/);
    assert.equal(missing.contextUsage, null);
    assert.ok(!fs.existsSync(path.join(root, '.zhiqu', 'sessions', 'no-such-session.jsonl')), '没有记录却建了一份');

    // 有记录：数出来，文件一个字都没多
    openAppSession(root, 's1', [{ role: 'user', content: '读一下 a.txt' }, { role: 'assistant', content: '读完了' }]);
    const file = path.join(root, '.zhiqu', 'sessions', 's1.jsonl');
    const before = fs.readFileSync(file, 'utf8');
    const result = await run('s1');
    assert.equal(result.error, null);
    assert.ok(result.contextUsage, '没有交回上下文占用');
    const by = Object.fromEntries(result.contextUsage.categories.map((c) => [c.key, c.tokens]));
    assert.ok(by.messages > 0 && by.system > 0 && by.tools > 0, JSON.stringify(by));
    assert.equal(result.contextUsage.window, 64_000, '窗口跟的是服务器给的那个模型（假服务器里是 64K）');
    assert.equal(fs.readFileSync(file, 'utf8'), before, '只读的命令不该往会话记录里写东西');
    assert.ok(!server.requests.some((r) => r.route === 'POST /api/harness/model/stream'), '只算占用却调了模型');
  } finally {
    await server.close();   // 断言抛了也要关：不然这个进程不退出，后面全挂住
  }
});

test('/usage：先弹上下文占用的框（长条 + 每类说明），原来的会话 / 今天用量还在；长条画的是现在的上下文，不是累计输入', async () => {
  const ctx = makeCtx({ window: 100_000 });
  ctx.usage = { prompt: 900_000, completion: 800, cached: 450_000 };
  ctx.messages.push({ role: 'user', content: '你好' }, { role: 'assistant', content: '在' });
  await slash(ctx, '/usage');
  const out = ctx.ui.text();
  assert.match(out, /上下文占用/);
  assert.match(out, /[█░]/);
  for (const label of ['系统提示', '工具', '消息', '工具调用与结果', '图片', '剩余空间']) assert.ok(out.includes(label), `少了「${label}」`);
  assert.match(out, /这次会话：输入约 900000 token（缓存命中 450000，50%），输出约 800 token/);
  assert.match(out, /直连模式/, '没有服务器时照旧说明');
  const before = filledOf(out);
  assert.ok(before > 0 && before < 20, `累计输入 90 万，长条不能跟着满：${before} 格`);
  // 历史变长，长条跟着变长
  const grown = makeCtx({ window: 100_000 });
  grown.messages.push({ role: 'user', content: '字'.repeat(30_000) });
  await slash(grown, '/usage');
  assert.ok(filledOf(grown.ui.text()) > before + 10, '历史多了 3 万 token，长条要长一大截');
  // 框是一次写出来的（弹出来是一整块，不是半行半行地漏出来）
  assert.match(out, /╭[─ ]*上下文占用/);
  assert.match(out, /╰[─]*╯/);
});
