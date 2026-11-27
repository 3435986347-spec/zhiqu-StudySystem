import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder } from './routes.mjs';

test('能下单', () => {
  const r = createOrder({ body: { sku: 'A1', qty: 1, price: 10 } });
  assert.equal(r.status, 200);
});
