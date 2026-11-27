import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from './pipeline.mjs';

const http = (pages) => (url) => Promise.resolve(JSON.stringify(pages[url] || []));

test('一页能抓', async () => {
  const r = await collect(http({ '/a': [{ id: 1 }] }), ['/a']);
  assert.equal(r.items.length, 1);
});
