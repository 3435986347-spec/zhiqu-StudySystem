import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PreviewSession, normalizeActions } from '../src/tools/preview.js';
import { LocalTools, checkSchema, previewSchema } from '../src/tools/local.js';
import { tmpdir } from './helpers.js';

const hold = (keys, ms = 250) => ({ type: 'hold', keys, ms });
const drive = [hold(['w']), hold(['w', 'a', 'Space'], 120), hold(['w', 'a'])];
function driver(log, sleep) {
  const s = new PreviewSession({ sleep: sleep || (async ms => { log.push(ms); }) });
  s.cdp = { call: async (method, p) => { log.push([p.type, p.code, p.key]); } };
  return s;
}

test('连续阶段保持油门，短拉手刹，再先放手刹后回正', async () => {
  const log = [];
  await driver(log).act(drive);
  assert.deepEqual(log, [
    ['keyDown', 'KeyW', 'w'], 250, ['keyDown', 'KeyA', 'a'], ['keyDown', 'Space', ' '], 120,
    ['keyUp', 'Space', ' '], 250, ['keyUp', 'KeyA', 'a'], ['keyUp', 'KeyW', 'w'],
  ]);
});

test('hold 拒绝不完整、重复、越界及不支持的组合，保留原来的单键动作', () => {
  assert.deepEqual(normalizeActions(drive), drive);
  for (const bad of [hold('w'), hold([]), hold(['w','W']), hold(['q','w','e','r','t']),
    hold(['Meta']), hold(['w'], 0), hold(['a'], 1.1), hold(['a'], 5001)]) {
    assert.ok(normalizeActions([bad]).error);
  }
  assert.deepEqual(normalizeActions([{type:'key', text:'abc'}]), [{type:'key', text:'abc'}]);
  for (const schema of [previewSchema(), checkSchema()]) {
    assert.match(schema.function.description, /hold/);
    assert.ok(schema.function.parameters.properties.actions);
  }
});

test('中途故障或取消保证释放组合，停止后续动作', async () => {
  for (const abort of [false, true]) {
    const log = [];
    const controller = new AbortController();
    const s = driver(log, async () => {
      if (abort) controller.abort();
      else throw new Error('等待失败');
    });
    await assert.rejects(s.act([hold(['ArrowLeft','w']), hold(['e'])], { signal: controller.signal }));
    assert.deepEqual(log.map(e => e.slice(0,2)), [
      ['keyDown','ArrowLeft'], ['keyDown','KeyW'], ['keyUp','KeyW'], ['keyUp','ArrowLeft'],
    ]);
  }
});

test('WebKit 不伪装支持连续输入，check_page 在运行脚本前接收动作并区分未知报错', async () => {
  const local = new LocalTools({ root: tmpdir() });
  local.chrome = '/tmp/zhiqu-webkit-shot';
  assert.match((await local.previewPage({path:'p.html', actions:drive})).error, /Chrome/);
  local.chrome = '/mock/chrome';
  const seen = [];
  local.previewSession = { async check(opts) {
    seen.push(opts.actions);
    return {value: 0, errors: seen.length === 1 ? null : { errors: [], rejections: ['x'], console: ['y'] }};
  } };
  const args = { path: 'p.html', script: 'return 0', actions: drive };
  const r = await local.checkPage(args);
  assert.deepEqual(seen[0], drive);
  assert.equal(r.errorCount, null);
  assert.match(r.content, /未知/);
  assert.equal((await local.checkPage(args)).errorCount, 2);
  assert.ok((await local.checkPage({...args,actions:[hold(['bad'])]})).error);
  assert.equal(seen.length, 2);
});

test('点按补上 event.code，按 Enter 开始、W 驾驶的页面能收到', async () => {
  const log = [];
  await driver(log).act([{ type: 'key', text: 'Enter' }, { type: 'key', text: 'w' }]);
  assert.deepEqual(log.map(e => e[1]), ['Enter', 'Enter', 'KeyW', 'KeyW']);
});

test('预览取最后一次交互之后的报错，不用加载阶段的零报错代替', async () => {
  const s = driver([]);
  const reports = [];
  s.ensure = async () => {};
  s.pageUrl = async () => ({ url: 'http://127.0.0.1:12345/game.html', reports });
  s.cdp = {
    once: async () => {},
    async call(method) {
      if (method === 'Page.navigate') reports.push({ final: true, errors: [], rejections: [], consoleErrors: [] });
      if (method === 'Page.captureScreenshot') return { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
      if (method === 'Runtime.evaluate') return { result: { value: JSON.stringify({ errors: [], rejections: [], console: ['after input'] }) } };
    },
  };
  const shot = await s.show({ path: 'game.html', actions: drive });
  assert.equal(shot.errorCount, 1);
  assert.match(shot.page, /after input/);
});
