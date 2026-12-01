// 摘要分块按 token 算（第一百九十八轮，docs/harness-upgrade-plan.md H5）。
// 原来按字数切：transcriptChunks(fresh, window × 0.5 × 3)，假设 3 个字一个 token。中文约 1 字 1 token（estimateTokens 自己也这么算），
// 一块可以到 1.5 倍窗口：摘要请求本身超长、摘要失败、不压缩，最后撞上「连着压缩 3 次就停下」。这个产品的用户大多说中文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactMessages, estimateTokens, transcriptChunks } from '../src/compact.js';

const WINDOW = 32_000;
const SUMMARY = '## 目标\n改好\n## 当前进展和下一步\n接着改';
// 「任务」这类常用字：estimateTokens 按 1 字 1 token 算
const zh = (n) => '把库存模块的扣减改成先校验再落库避免超卖'.repeat(Math.ceil(n / 20)).slice(0, n);

async function chunkSizes(messages) {
  const sizes = [];
  const inputs = [];
  const r = await compactMessages(messages, WINDOW, async (input) => {
    // 每一块记录本身（去掉「到目前为止的摘要」那一段）
    const record = input.includes('【接下来的记录】') ? input.split('【接下来的记录】\n')[1] : input;
    sizes.push(estimateTokens(record));
    inputs.push(record);
    return SUMMARY;
  });
  return { sizes, r, inputs };
}

test('10 万字的中文会话：每一块摘要输入都不超过半个窗口（原来第一块约 4.8 万 token）', async () => {
  const ms = [];
  for (let i = 0; i < 200; i++) ms.push({ role: 'user', content: `第 ${i} 句：${zh(250)}` }, { role: 'assistant', content: zh(250) });
  const { sizes, r } = await chunkSizes(ms);
  assert.ok(r.summarized > 0, '要真的压了');
  assert.ok(sizes.length >= 4, `10 万字该切成好几块，实际 ${sizes.length} 块`);
  for (const s of sizes) assert.ok(s <= WINDOW * 0.5, `有一块 ${s} token，超过半个窗口 ${WINDOW * 0.5}：${sizes.join(', ')}`);
});

test('一条 6 万字的中文回复：按 token 掐头去尾，掐完这一块也不超过半个窗口，说出略去了多少', async () => {
  const ms = [
    { role: 'user', content: '写一份长报告' }, { role: 'assistant', content: zh(60_000) },
    ...Array.from({ length: 30 }, (_, i) => [{ role: 'user', content: `再看 ${i}` }, { role: 'assistant', content: zh(300) }]).flat(),
  ];
  const { sizes, inputs } = await chunkSizes(ms);
  assert.ok(sizes.length >= 1);
  assert.match(inputs.join('\n'), /这一条太长，中间略去 \d+ 字/);
  for (const s of sizes) assert.ok(s <= WINDOW * 0.5, `有一块 ${s} token：${sizes.join(', ')}`);
});

test('transcriptChunks 收 token 预算：英文照样切得开、不丢行，中英混排每块都在预算里', () => {
  const ms = Array.from({ length: 300 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: i % 3 ? `line ${i} ${'word '.repeat(80)}` : `第 ${i} 行 ${zh(120)}` }));
  const chunks = transcriptChunks(ms, 2_000);
  assert.ok(chunks.length > 3);
  for (const c of chunks) assert.ok(estimateTokens(c) <= 2_000, String(estimateTokens(c)));
  // 预算是 token 不是字：英文一个 token 约 3.5 个字符，一块应该远超 2000 个字符（原来按字数切，英文被切成三分之一大小）
  assert.ok(Math.max(...chunks.map((c) => c.length)) > 4_000, String(Math.max(...chunks.map((c) => c.length))));
  const joined = chunks.join('\n');
  for (const i of [0, 1, 150, 299]) assert.ok(joined.includes(i % 3 ? `line ${i} ` : `第 ${i} 行`), `第 ${i} 条丢了`);
});
