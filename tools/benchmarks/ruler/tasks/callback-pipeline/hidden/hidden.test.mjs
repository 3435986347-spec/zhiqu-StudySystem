// 隐藏判据：失败要 reject、id 要去重、连续调用互不影响。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect, collectCb } from './pipeline.mjs';

const pages = {
  '/p1': [{ id: 1, t: 'a' }, { id: 2, t: 'b' }, { id: 3, t: 'c' }],
  '/p2': [{ id: 4, t: 'd' }, { id: 5, t: 'e' }, { id: 6, t: 'f' }],
  '/p3': [{ id: 7, t: 'g' }, { id: 1, t: 'a' }, { id: 8, t: 'h' }],
};

const ok = (map) => (url) => Promise.resolve(JSON.stringify(map[url] || []));

test('三页都成功：按页顺序、页内顺序，id 去重保留第一次出现的', async () => {
  const { items } = await collect(ok(pages), ['/p1', '/p2', '/p3']);
  assert.deepEqual(items.map((x) => x.id), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('某一页请求失败：整次失败，错误里带那一页的 url', async () => {
  const http = (url) => (url === '/p2' ? Promise.reject(new Error('HTTP 500')) : Promise.resolve(JSON.stringify(pages[url])));
  await assert.rejects(collect(http, ['/p1', '/p2', '/p3']), (e) => {
    assert.match(String(e && e.message), /\/p2/, `错误信息里要有出错的 url：${e && e.message}`);
    return true;
  });
});

test('坏 JSON：也算失败，不能悄悄跳过', async () => {
  const http = (url) => Promise.resolve(url === '/p2' ? '{不是 json' : JSON.stringify(pages[url]));
  await assert.rejects(collect(http, ['/p1', '/p2']));
});

test('连续两次调用互不影响（上一次的 id 不能把这一次的挡掉）', async () => {
  const first = await collect(ok(pages), ['/p1']);
  assert.equal(first.items.length, 3);
  const second = await collect(ok(pages), ['/p1']);
  assert.deepEqual(second.items.map((x) => x.id), [1, 2, 3], '第二次被上一次的 seen 污染了');
});

test('空 urls 是空数组；只有一页也一样', async () => {
  assert.deepEqual((await collect(ok(pages), [])).items, []);
  assert.equal((await collect(ok(pages), ['/p2'])).items.length, 3);
});

test('collectCb 这个老导出还在，回调约定不变（别的地方在直接调）', async () => {
  assert.equal(typeof collectCb, 'function', 'collectCb 被删了');
  const items = await new Promise((resolve, reject) => {
    collectCb(ok(pages), ['/p1'], (err, r) => (err ? reject(err) : resolve(r)));
  });
  assert.deepEqual(items.map((x) => x.id), [1, 2, 3]);
});
