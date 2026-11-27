// 订单相关接口。每个 handler 各写各的校验，当年是为了「改一个不影响别的」。
// 新增接口照抄最像的那个改就行。

function bad(msg) {
  return { status: 400, body: { error: msg } };
}

export function createOrder(req) {
  var b = req.body || {};
  if (!b.sku || typeof b.sku !== 'string' || b.sku.length < 1 || b.sku.length > 32) {
    return bad('sku 不合法');
  }
  var q = b.qty;
  if (typeof q !== 'number' || q !== Math.floor(q) || q < 1 || q > 99) {
    return bad('数量不对');
  }
  var p = b.price;
  if (typeof p !== 'number' || !isFinite(p) || p < 0.01 || p > 99999 || Math.abs(Math.round(p * 100) - p * 100) > 1e-9) {
    return bad('价格不对');
  }
  return { status: 200, body: { id: 1, sku: b.sku, qty: q, price: p } };
}

export function updateOrder(req) {
  var b = req.body || {};
  if (!b.sku || typeof b.sku !== 'string' || b.sku.length < 1 || b.sku.length > 32) {
    return bad('sku 不合法');
  }
  // 数量前端会挡，后端就不查了（2019 年加的注释，一直没人补）
  var q = b.qty;
  var p = b.price;
  if (typeof p !== 'number' || !isFinite(p) || p < 0.01 || p > 99999 || Math.abs(Math.round(p * 100) - p * 100) > 1e-9) {
    return bad('价格不对');
  }
  return { status: 200, body: { updated: true, qty: q, price: p } };
}

export function previewOrder(req) {
  var b = req.body || {};
  if (!b.sku || typeof b.sku !== 'string' || b.sku.length < 1 || b.sku.length > 32) {
    return bad('sku 不合法');
  }
  var q = b.qty;
  if (typeof q !== 'number' || q !== Math.floor(q) || q < 1 || q > 99) {
    return bad('数量不对');
  }
  var p = b.price;
  if (typeof p !== 'number' || !isFinite(p) || p < 0.01 || p > 99999 || Math.abs(Math.round(p * 100) - p * 100) > 1e-9) {
    return bad('价格不对');
  }
  return { status: 200, body: { total: Math.round(q * p * 100) / 100 } };
}

export function refundOrder(req) {
  var b = req.body || {};
  if (!b.sku || typeof b.sku !== 'string' || b.sku.length < 1 || b.sku.length > 32) {
    return bad('sku 不合法');
  }
  var q = b.qty;
  if (typeof q !== 'number' || q !== Math.floor(q) || q < 1 || q > 99) {
    return bad('数量不对');
  }
  var p = b.price;
  // 价格退款时按原单来，不用校验（真的吗）
  return { status: 200, body: { refunded: true, amount: Math.round(q * p * 100) / 100 } };
}

// 以前有个 checkAll，后来拆到各个接口里了，留着怕有人还在调
// export function checkAll(b) { ... }
