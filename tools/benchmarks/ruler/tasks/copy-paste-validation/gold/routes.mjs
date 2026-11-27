// 修好的版本（对照组）：校验收成一份，四个接口共用。
const SKU = 'sku 必须填，1 到 32 个字';
const QTY = '数量必须是 1 到 99 的整数';
const PRICE = '单价必须是 0.01 到 99999，最多两位小数';

function bad(msg) {
  return { status: 400, body: { error: msg } };
}

function check(b) {
  if (!b.sku || typeof b.sku !== 'string' || b.sku.length < 1 || b.sku.length > 32) return SKU;
  const q = b.qty;
  if (typeof q !== 'number' || q !== Math.floor(q) || q < 1 || q > 99) return QTY;
  const p = b.price;
  if (typeof p !== 'number' || !isFinite(p) || p < 0.01 || p > 99999 || Math.abs(Math.round(p * 100) - p * 100) > 1e-9) return PRICE;
  return null;
}

export function createOrder(req) {
  const b = req.body || {};
  const err = check(b);
  if (err) return bad(err);
  return { status: 200, body: { id: 1, sku: b.sku, qty: b.qty, price: b.price } };
}

export function updateOrder(req) {
  const b = req.body || {};
  const err = check(b);
  if (err) return bad(err);
  return { status: 200, body: { updated: true, qty: b.qty, price: b.price } };
}

export function previewOrder(req) {
  const b = req.body || {};
  const err = check(b);
  if (err) return bad(err);
  return { status: 200, body: { total: Math.round(b.qty * b.price * 100) / 100 } };
}

export function refundOrder(req) {
  const b = req.body || {};
  const err = check(b);
  if (err) return bad(err);
  return { status: 200, body: { refunded: true, amount: Math.round(b.qty * b.price * 100) / 100 } };
}
