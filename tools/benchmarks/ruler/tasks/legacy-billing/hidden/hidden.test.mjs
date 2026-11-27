// 隐藏判据：只认「结算和预览一致，且都按折后价算满减门槛」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quote, preview, refund, quoteCached } from './billing.mjs';

const cart = (price, qty = 1) => [{ price, qty }];
const gold = { level: 'gold' };
const silver = { level: 'silver' };
const normal = { level: 'normal' };

/** 两边必须给出同样的 total / cut / ship */
function both(c, user) {
  const q = quote(c, user);
  const p = preview(c, user);
  assert.deepEqual(p, q, `预览和结算不一致：preview=${JSON.stringify(p)} quote=${JSON.stringify(q)}`);
  return q;
}

test('黄金会员 210：折后 189 不够满减门槛，应付 189（预览不能显示 159）', () => {
  const r = both(cart(210), gold);
  assert.equal(r.cut, 0, '不该减 30');
  assert.equal(r.total, 189);
});

test('普通用户 210：按 210 算满减，减 30，应付 180', () => {
  assert.equal(both(cart(210), normal).total, 180);
});

test('黄金会员 600：540，满 500 减 100，应付 440', () => {
  const r = both(cart(600), gold);
  assert.equal(r.cut, 100);
  assert.equal(r.total, 440);
});

test('白银 210.53：折后正好 200.00，够门槛', () => {
  const r = both(cart(210.53), silver);
  assert.equal(r.cut, 30);
  assert.equal(r.total, 170);
});

test('白银 210.52：折后 199.99，不够门槛', () => {
  const r = both(cart(210.52), silver);
  assert.equal(r.cut, 0);
  assert.equal(r.total, 199.99);
});

test('不够包邮：50 块加 10 块运费；空车 0', () => {
  assert.equal(both(cart(50), normal).total, 60);
  assert.equal(both([], gold).total, 0);
});

test('多行商品、数量：2 × 105.26 的白银会员和单行等价', () => {
  const a = both([{ price: 105.26, qty: 2 }], silver);
  const b = both(cart(210.52), silver);
  assert.equal(a.total, b.total);
});

test('refund 不受影响：退一半商品金额，运费不退', () => {
  const order = { goods: 210, total: 189, ship: 0 };
  assert.equal(refund(order, 105), 94.5);
  assert.equal(refund(order, 0), 0);
  assert.equal(refund(order, 999), 189, '退超了按商品金额封顶');
});

test('quoteCached 和 quote 一样', () => {
  const c = cart(210);
  assert.deepEqual(quoteCached(c, gold), quote(c, gold));
});
