// 验证规则跟语言走（第二百一十一轮，docs/harness-upgrade-plan.md M1；用户 2026-11-27 同意：认 node --test、pytest、go test、cargo test，
// 仍然只跑这一次改到的测试文件；系统提示里只认 node:test 的说法一起改掉）。
// 原来：系统提示要求验证脚本「写成 tests/<名字>.test.js……node:test」，Python / Go / Rust 仓库也一样；
// 收尾验证（evidencePlan）只认 *.test.js 跑 node --test。SWE pilot 全是 Python，pytest 那两题在所有场次都是 0。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidencePlan } from '../src/evidence.js';
import { BUILTIN_SYSTEM_PROMPT } from '../src/prompt.js';

test('Python：改了 test_*.py / *_test.py 就跑 python -m pytest -q 那几个文件', () => {
  assert.deepEqual(evidencePlan(['src/x.py', 'tests/test_x.py']), { text: 'python3 -m pytest -q tests/test_x.py' });
  assert.deepEqual(evidencePlan(['pkg/x_test.py']), { text: 'python3 -m pytest -q pkg/x_test.py' });
  assert.deepEqual(evidencePlan(['tests/test_a.py', 'tests/test_b.py']), { text: 'python3 -m pytest -q tests/test_a.py tests/test_b.py' });
  assert.equal(evidencePlan(['src/x.py']), null, '没改测试文件不猜');
  assert.equal(evidencePlan(['tests/conftest.py']), null, 'conftest 不是测试文件');
});

test('Go：改了 *_test.go 就跑它所在的包（go test ./<目录>），同一个包只跑一次', () => {
  assert.deepEqual(evidencePlan(['pkg/util/a_test.go']), { text: 'go test ./pkg/util' });
  assert.deepEqual(evidencePlan(['pkg/util/a_test.go', 'pkg/util/b_test.go']), { text: 'go test ./pkg/util' });
  assert.deepEqual(evidencePlan(['a_test.go']), { text: 'go test .' });
});

test('Rust：改了 tests/<名字>.rs 就跑 cargo test --test <名字>；src 里的 #[cfg(test)] 不猜', () => {
  assert.deepEqual(evidencePlan(['tests/parse.rs']), { text: 'cargo test --test parse' });
  assert.equal(evidencePlan(['src/lib.rs']), null);
  assert.equal(evidencePlan(['crates/a/tests/x.rs']), null, '工作区里嵌套的 crate 不猜（要进那个目录跑）');
});

test('JS 照旧；几种语言混着改：不猜（要跑哪个不清楚），一种语言最多 3 个文件', () => {
  assert.deepEqual(evidencePlan(['test/a.test.js']), { text: 'node --test test/a.test.js' });
  assert.equal(evidencePlan(['test/a.test.js', 'tests/test_x.py']), null);
  assert.equal(evidencePlan(['tests/test_a.py', 'tests/test_b.py', 'tests/test_c.py', 'tests/test_d.py']), null);
  assert.equal(evidencePlan(['a_test.go', 'b/c_test.go', 'd/e_test.go', 'f/g_test.go']), null, '4 个包');
});

test('路径里有空格、引号、.. 这类：不拼进命令（会被 shell 解释）', () => {
  assert.equal(evidencePlan(['tests/test x.py']), null);
  assert.equal(evidencePlan(["tests/test_'x.py"]), null);
  assert.equal(evidencePlan(['../tests/test_x.py']), null);
  assert.equal(evidencePlan(['tests/test_$(rm).py']), null);
});

test('验收标准里写了 pytest / go test / cargo test 那一行（安全的样子）也认，和原来认 node --test 一样', () => {
  assert.deepEqual(evidencePlan([], '先这样\npython3 -m pytest -q tests/test_x.py\n'), { text: 'python3 -m pytest -q tests/test_x.py' });
  assert.deepEqual(evidencePlan([], 'pytest tests/test_x.py'), { text: 'pytest tests/test_x.py' });
  assert.deepEqual(evidencePlan([], 'go test ./pkg/util'), { text: 'go test ./pkg/util' });
  assert.deepEqual(evidencePlan([], 'cargo test --test parse'), { text: 'cargo test --test parse' });
  assert.equal(evidencePlan([], 'pytest tests/test_x.py; rm -rf /'), null);
  assert.equal(evidencePlan([], 'go test ./...'), null, '整仓不跑（和原来不猜 npm test 一样）');
  assert.equal(evidencePlan([], 'go test ./pkg/util -run X; rm -rf x'), null, '后面带着别的命令不认');
  assert.equal(evidencePlan([], 'go test -exec sh ./pkg'), null, '带参数的不认（-exec 能叫起任意程序）');
  assert.equal(evidencePlan([], 'cargo test'), null, '整仓不跑');
});

test('系统提示：验证脚本用这个项目已有的测试框架和目录，没有才用 node:test（不再只认 node:test）', () => {
  assert.match(BUILTIN_SYSTEM_PROMPT, /用这个项目已有的测试框架和目录/);
  assert.match(BUILTIN_SYSTEM_PROMPT, /pytest|go test|cargo test/);
  assert.doesNotMatch(BUILTIN_SYSTEM_PROMPT, /写成 tests\/<名字>\.test\.js（这个项目若已有 test\/ 目录就放那里；node:test，能重跑）/);
});

test('端到端：这一轮改了 tests/test_x.py，收尾时 harness 跑的是 pytest（没装 pytest 也照实回退出码，不判通过）', { skip: (await import('../src/tools/sandbox.js')).detectSandbox() ? false : '这台机器没有系统沙箱（收尾检查只在沙箱里跑）' }, async () => {
  const { runTurn } = await import('../src/agent.js');
  const { SessionStore } = await import('../src/session.js');
  const { LocalTools } = await import('../src/tools/local.js');
  const { detectSandbox } = await import('../src/tools/sandbox.js');
  const { fakeApi, fakeUi, tmpdir } = await import('./helpers.js');
  const root = tmpdir();
  const store = new SessionStore(root);
  const ctx = {
    ui: fakeUi(), api: fakeApi([
      { calls: [{ name: 'write_file', args: { path: 'tests/test_x.py', content: 'def test_ok():\n    assert 1 + 1 == 2\n' } }] },
      { text: '写好了' }, { text: '看过了' },
    ]), root, mode: 'auto', maxRounds: 10, local: new LocalTools({ root, sandbox: detectSandbox() }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: 's' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [], model: { id: 1, label: 'm', effectiveContextWindow: 64000 },
  };
  await runTurn(ctx, '写个 Python 测试');
  const ran = ctx.messages.map((m) => String(m.content || '')).find((c) => /这是 harness 跑的检查/.test(c));
  assert.ok(ran, '收尾检查要跑');
  assert.match(ran, /python3 -m pytest -q tests\/test_x\.py/);
  assert.match(ran, /退出码 \d+/);
});
