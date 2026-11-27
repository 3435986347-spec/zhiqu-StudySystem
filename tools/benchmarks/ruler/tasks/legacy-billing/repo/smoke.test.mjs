// 就两个冒烟测试，别当真 —— 当年为了跑通 CI 补的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quote, preview } from './billing.mjs';

test('空购物车是 0', () => {
  assert.equal(quote([], { level: 'gold' }).total, 0);
  assert.equal(preview([], { level: 'gold' }).total, 0);
});

test('普通用户 50 块要加运费', () => {
  const r = quote([{ price: 50, qty: 1 }], { level: 'normal' });
  assert.equal(r.total, 60);
});
