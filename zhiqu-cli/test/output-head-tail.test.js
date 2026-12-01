// 命令输出和工具输出改成「头 + 尾」截断（第二百一十二轮，docs/harness-upgrade-plan.md H1）。
// 原来 runProcess 收满 64KB 以后后面的全丢，capToolOutput 也只留前面 cap 个字 —— 测试运行器的失败汇总、Python 的 traceback、
// 编译错误几乎都在输出末尾，模型看不到失败的是哪一条，要再跑一次 `| tail`。Codex CLI、Claude Code 都是留头留尾、中间省略。
//   - runProcess：留头 16KB、尾 48KB（环形缓冲：尾巴一直滚动，内存不随输出长），中间写明省略了多少字节；
//   - capToolOutput：头三成、尾七成，中间写明省略了多少字、怎么取全文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capToolOutput } from '../src/agent.js';
import { OUTPUT_HEAD, runProcess } from '../src/tools/exec.js';
import { tmpdir, write } from './helpers.js';

const node = process.execPath;

test('命令输出 200KB、最后一行是 FAILED：结果里有这一行（原来只留前 64KB）；开头也在；中间说省略了多少', async () => {
  const root = tmpdir();
  write(root, 'big.js', [
    "console.log('=== test session starts ===');",
    "for (let i = 0; i < 4000; i++) console.log('PASSED test_' + i + ' ' + 'x'.repeat(40));",
    "console.log('FAILED tests/test_x.py::test_edge - AssertionError: 1 != 2');",
    "console.log('=== 1 failed, 4000 passed ===');",
    'process.exitCode = 1;',
  ].join('\n'));
  const r = await runProcess({ binary: node, args: ['big.js'], cwd: root, timeoutMs: 20_000 });
  assert.equal(r.exitCode, 1);
  assert.equal(r.truncated, true);
  assert.match(r.output, /^=== test session starts ===/);
  assert.match(r.output, /FAILED tests\/test_x\.py::test_edge - AssertionError: 1 != 2/);
  assert.match(r.output, /=== 1 failed, 4000 passed ===/);
  assert.match(r.output, /中间省略了 \d+ 字节/);
  assert.ok(r.output.length < 70 * 1024, String(r.output.length));
});

test('2MB 的输出：内存里只留头和尾（输出不随它长），照样拿到真实退出码', async () => {
  const root = tmpdir();
  write(root, 'huge.js', 'for (let i = 0; i < 20000; i++) process.stdout.write("y".repeat(100) + "\\n"); console.log("THE-END"); process.exitCode = 3;');
  const r = await runProcess({ binary: node, args: ['huge.js'], cwd: root, timeoutMs: 20_000 });
  assert.equal(r.exitCode, 3);
  assert.match(r.output, /THE-END/);
  assert.ok(r.output.length < 70 * 1024);
});

test('outputLimit 小于头的大小时也对：头尾各按比例分，不越界', async () => {
  const root = tmpdir();
  write(root, 'out.js', 'process.stdout.write("A".repeat(500) + "B".repeat(5000) + "Z".repeat(500));');
  const r = await runProcess({ binary: node, args: ['out.js'], cwd: root, timeoutMs: 10_000, outputLimit: 1000 });
  assert.equal(r.truncated, true);
  assert.match(r.output, /^A+/);
  assert.match(r.output, /Z+\n【输出超过/s);
  assert.ok(OUTPUT_HEAD > 0);
});

test('多字节字符跨在切口上：不出现半个字（乱码 \\ufffd）', async () => {
  const root = tmpdir();
  write(root, 'zh.js', 'for (let i = 0; i < 30000; i++) process.stdout.write("中文输出");');
  const r = await runProcess({ binary: node, args: ['zh.js'], cwd: root, timeoutMs: 20_000 });
  assert.equal(r.truncated, true);
  assert.ok(!r.output.includes('�'), '切口上有半个字');
});

test('capToolOutput：头三成、尾七成；中间说省略了多少字、怎么取全文；末尾那行在', () => {
  const text = `开头那行\n${'中'.repeat(30_000)}\n最后一行：Error: boom`;
  const out = capToolOutput(text, 8000);
  assert.ok(out.length < 3300, String(out.length));
  assert.match(out, /^开头那行/);
  assert.match(out, /最后一行：Error: boom$/);
  assert.match(out, /中间省略了 \d+ 字/);
  const head = out.indexOf('中间省略');
  assert.ok(head > 600 && head < 1200, `头大约三成：${head}`);
});

test('不超的照原样，不加说明', () => {
  assert.equal(capToolOutput('短的', 8000), '短的');
});

// 扰动时补的（第二百一十二轮）：每一处各要一个只有它照得出的样本
test('尾巴的切口落在一个字中间（总字节数让尾的起点不是 3 的倍数）：尾巴开头不出现半个字', async () => {
  const root = tmpdir();
  // 头 16KB、尾 48KB：总长 = 1 个 ASCII + 三字节的中文，尾巴的起点落在某个字的第 2 / 3 字节上
  // 尾巴留的是最后 48KB（49152 字节，3 的倍数）：末尾垫一个 ASCII，从末尾往回数的切口才会落在三字节的字中间
  write(root, 'zh2.js', 'process.stdout.write("字".repeat(40000) + "z");');
  const r = await runProcess({ binary: node, args: ['zh2.js'], cwd: root, timeoutMs: 20_000 });
  assert.equal(r.truncated, true);
  const tailPart = r.output.split('…\n')[1] || '';
  assert.ok(tailPart.length > 1000, '要真的有尾巴');
  assert.ok(!tailPart.includes('�'), '尾巴开头有半个字');
});

test('终端那一路（onOutput）照样拿到全部输出：截的只是给模型的那份', async () => {
  const root = tmpdir();
  write(root, 'big2.js', 'for (let i = 0; i < 3000; i++) console.log("line-" + i + "-" + "x".repeat(40));');
  let seen = 0;
  let last = '';
  const r = await runProcess({ binary: node, args: ['big2.js'], cwd: root, timeoutMs: 20_000, onOutput: (s) => { seen += s.length; last = (last + s).slice(-200); } });
  assert.equal(r.truncated, true);
  assert.ok(seen > 130_000, `终端拿到了 ${seen} 字`);
  assert.match(last, /line-2999-/);
});

test('capToolOutput 不切开 emoji（代理对）', () => {
  // 前面垫一个 ASCII：按 UTF-16 切的话切口落在代理对中间（头 840、尾 1960 都是偶数，不垫的话碰巧切在边界上）
  const out = capToolOutput(`a${'🎉'.repeat(10_000)}`, 8000);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out), '有半个 emoji');
});
