import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, runZhiqu, tmpdir, write } from './helpers.js';

const zhiqu = (args, options) => runZhiqu('exec', args, options);
const pricedHome = () => {
  const home = tmpdir();
  write(home, '.zhiqu/config.json', JSON.stringify({ price: { hit: 1, miss: 2, output: 3 } }));
  return home;
};

test('参数校验：--timeout 要正的时长；--max-cost 要非负金额和用户级 price；项目配置不能替用户定价', async (t) => {
  const { url, seen } = await fakeServer(t, [{ text: '不该调用' }]);
  for (const [args, why] of [
    [['看', '--timeout', 'nope'], /timeout/], [['看', '--timeout', '-1s'], /timeout/],
    [['看', '--max-cost', '-1'], /max-cost/], [['看', '--max-cost', '1'], /price/],
  ]) {
    const r = await zhiqu(args, { url, home: tmpdir() });
    assert.equal(r.code, 2, `${args.join(' ')}：${r.stderr}`);
    assert.match(r.stderr, why);
  }
  const root = tmpdir();
  write(root, '.zhiqu/settings.json', JSON.stringify({ price: { hit: 1, miss: 2, output: 3 } }));
  const project = await zhiqu(['看', '--max-cost', '1'], { url, root, home: tmpdir() });
  assert.equal(project.code, 2);
  assert.match(project.stderr, /用户级|~\/\.zhiqu\/config\.json/);
  assert.equal(seen.length, 0);
});

test('max-cost 按命中 / 未命中 / 输出价结算：达到上限退出 4，不再发第二次，JSON 给出原因', async (t) => {
  const { url, seen } = await fakeServer(t, [{ calls: [{ name: 'list_files' }] }, { text: '不该到' }]);
  const r = await zhiqu(['看', '--max-cost', '0.000181', '--json'], { url, home: pricedHome() });
  assert.equal(r.code, 4, r.stderr);
  assert.equal(seen.length, 1, '第一次返回 100 输入（40 命中）+ 7 输出，正好 ¥0.000181');
  assert.match(r.stderr, /花费.*上限|max-cost/);
  const events = r.stdout.trim().split('\n').map((x) => JSON.parse(x));
  assert.equal(events.at(-1).type, 'turn.failed');
  assert.equal(events.at(-1).reason, 'max_cost');
});

test('没到金额上限照常完成；max-cost 0 在第一次模型调用前就停下', async (t) => {
  const okServer = await fakeServer(t, [{ calls: [{ name: 'list_files' }] }, { text: '完成' }]);
  const ok = await zhiqu(['看', '--max-cost', '0.001'], { url: okServer.url, home: pricedHome() });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout, '完成\n');
  assert.equal(okServer.seen.length, 2);

  const zeroServer = await fakeServer(t, [{ text: '不该调用' }]);
  const zero = await zhiqu(['看', '--max-cost', '0'], { url: zeroServer.url, home: pricedHome() });
  assert.equal(zero.code, 4);
  assert.equal(zeroServer.seen.length, 0);
});

test('timeout 从 exec 开始计时：挂起的模型被中断，退出 4，JSON 原因是 timeout', async (t) => {
  const { url } = await fakeServer(t, [{ hang: true }]);
  const started = Date.now();
  const r = await zhiqu(['看', '--timeout', '200ms', '--json'], { url });
  assert.equal(r.code, 4, r.stderr);
  assert.ok(Date.now() - started < 5000, `超时花了 ${Date.now() - started}ms`);
  assert.match(r.stderr, /timeout|超时/);
  const events = r.stdout.trim().split('\n').map((x) => JSON.parse(x));
  assert.equal(events.at(-1).type, 'turn.failed');
  assert.equal(events.at(-1).reason, 'timeout');
});

test('这两个开关只给 exec；普通 -p 和 review 不误接受', async () => {
  for (const sub of ['-p', 'review']) {
    const args = sub === '-p' ? ['看', '--timeout', '1s'] : ['--timeout', '1s'];
    const r = await runZhiqu(sub, args, { url: 'http://127.0.0.1:1' });
    assert.equal(r.code, 2, `${sub}：${r.stderr}`);
    assert.match(r.stderr, /只能给 exec|只给 exec/);
  }
});
