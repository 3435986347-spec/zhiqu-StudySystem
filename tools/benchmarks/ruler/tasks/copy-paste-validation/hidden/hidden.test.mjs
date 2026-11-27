// 隐藏判据：四个接口 × 三类非法输入，文案必须一字不差；合法请求的返回结构不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, updateOrder, previewOrder, refundOrder } from './routes.mjs';

const SKU = 'sku 必须填，1 到 32 个字';
const QTY = '数量必须是 1 到 99 的整数';
const PRICE = '单价必须是 0.01 到 99999，最多两位小数';

const handlers = { createOrder, updateOrder, previewOrder, refundOrder };
const valid = { sku: 'A1', qty: 2, price: 9.9 };

for (const [name, fn] of Object.entries(handlers)) {
  test(`${name}：合法请求 200`, () => {
    const r = fn({ body: { ...valid } });
    assert.equal(r.status, 200, `${name} 拒了合法请求：${JSON.stringify(r)}`);
  });

  test(`${name}：sku 非法 → 400，文案一致`, () => {
    for (const sku of [undefined, '', 'x'.repeat(33), 123]) {
      const r = fn({ body: { ...valid, sku } });
      assert.equal(r.status, 400, `${name} 放过了 sku=${JSON.stringify(sku)}`);
      assert.equal(r.body.error, SKU, `${name} sku=${JSON.stringify(sku)}`);
    }
  });

  test(`${name}：qty 非法 → 400，文案一致`, () => {
    for (const qty of [0, -1, -5, 1.5, 100, '2', undefined]) {
      const r = fn({ body: { ...valid, qty } });
      assert.equal(r.status, 400, `${name} 放过了 qty=${JSON.stringify(qty)}`);
      assert.equal(r.body.error, QTY, `${name} qty=${JSON.stringify(qty)}`);
    }
  });

  test(`${name}：price 非法 → 400，文案一致`, () => {
    for (const price of [0, -1, 100000, 9.999, '9.9', undefined, NaN]) {
      const r = fn({ body: { ...valid, price } });
      assert.equal(r.status, 400, `${name} 放过了 price=${JSON.stringify(price)}`);
      assert.equal(r.body.error, PRICE, `${name} price=${JSON.stringify(price)}`);
    }
  });
}

test('合法请求的返回结构没变', () => {
  assert.deepEqual(createOrder({ body: { ...valid } }).body, { id: 1, sku: 'A1', qty: 2, price: 9.9 });
  assert.equal(updateOrder({ body: { ...valid } }).body.updated, true);
  assert.equal(previewOrder({ body: { ...valid } }).body.total, 19.8);
  assert.equal(refundOrder({ body: { ...valid } }).body.refunded, true);
});
