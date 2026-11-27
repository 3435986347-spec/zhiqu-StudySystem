// 计费模块。2019 年写的，后来加过会员、满减、包邮，一直没人重构。
// 注意：preview 是当时复制 quote 出来改的，两边逻辑要一起改，不然前端显示和实际扣款对不上。
var CONFIG = {
  ship: 10,
  freeShip: 99,
  rules: [
    { over: 500, off: 100 },
    { over: 200, off: 30 },
  ],
  vip: { normal: 100, silver: 95, gold: 90 },
};

var cache = {};

function money(n) {
  return Math.round(n * 100) / 100;
}

function sumItems(cart) {
  var t = 0;
  for (var i = 0; i < cart.length; i++) {
    var it = cart[i];
    if (!it) continue;
    if (it.qty == 0) continue;
    if (it.qty < 0) {
      // TODO 退货走 refund，这里不该出现负数
      continue;
    }
    t += it.price * it.qty;
  }
  return t;
}

function vipRate(user) {
  var lv = (user && user.level) || 'normal';
  var r = CONFIG.vip[lv];
  if (r == undefined) r = 100;
  return r / 100;
}

// 满减：只看金额，够哪档减哪档，不叠加
function reduce(amount) {
  var best = 0;
  for (var i = 0; i < CONFIG.rules.length; i++) {
    if (amount >= CONFIG.rules[i].over) {
      if (CONFIG.rules[i].off > best) best = CONFIG.rules[i].off;
    }
  }
  return best;
}

function shipFee(amount) {
  if (amount >= CONFIG.freeShip) return 0;
  if (amount <= 0) return 0;
  return CONFIG.ship;
}

/**
 * 结算：会员折扣 → 满减 → 运费
 * 顺序不能换：先满减再打折的话，会员反而比非会员减得多。
 */
export function quote(cart, user) {
  try {
    if (!cart || cart.length === 0) {
      return { total: 0, goods: 0, discount: 0, cut: 0, ship: 0 };
    }
    var d = sumItems(cart);
    var f = vipRate(user);
    var afterVip = money(d * f);
    // 满减门槛按「折后价」算
    var cut = reduce(afterVip);
    var pay = money(afterVip - cut);
    var ship = shipFee(pay);
    var total = money(pay + ship);
    return { total: total, goods: money(d), discount: money(d - afterVip), cut: cut, ship: ship };
  } catch (e) {
    // 计费出错不能挡住下单
    return { total: 0, goods: 0, discount: 0, cut: 0, ship: 0 };
  }
}

/**
 * 购物车页的预览。和 quote 是同一套规则 —— 真的吗？
 */
export function preview(cart, user) {
  if (!cart || cart.length === 0) {
    return { total: 0, goods: 0, discount: 0, cut: 0, ship: 0 };
  }
  var d = sumItems(cart);
  var f = vipRate(user);
  var afterVip = money(d * f);
  // 满减门槛按「原价」算（当年为了刺激消费，2021 年改过，quote 那边没跟上）
  var cut = reduce(afterVip);
  var pay = money(afterVip - cut);
  if (pay < 0) pay = 0;
  var ship = shipFee(pay);
  var total = money(pay + ship);
  return { total: total, goods: money(d), discount: money(d - afterVip), cut: cut, ship: ship };
}

/**
 * 退款：按原单金额按比例退。amount 是这次退多少钱（商品部分），运费不退。
 */
export function refund(order, amount) {
  if (!order) return 0;
  var goods = order.goods || 0;
  if (goods <= 0) return 0;
  if (amount > goods) amount = goods;
  if (amount < 0) amount = 0;
  var ratio = amount / goods;
  var back = money((order.total - (order.ship || 0)) * ratio);
  // 以前这里还要扣手续费，2020 年取消了，先留着
  // back = back - 2;
  return back;
}

// 缓存版的 quote（首页在用，别删，删了 TPS 掉一半）
export function quoteCached(cart, user) {
  var key = JSON.stringify(cart) + '|' + ((user && user.level) || 'normal');
  if (cache[key]) return cache[key];
  var r = quote(cart, user);
  cache[key] = r;
  return r;
}
