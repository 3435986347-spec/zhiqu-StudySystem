# 改订单能填负数数量，而且四个接口报错文案都不一样

前端提了两个：

**一、改订单（`updateOrder`）能把数量改成 0 或者 -5，其他三个接口都拦得住。**
要求：四个接口对同一份非法输入必须都返回 400。

**二、四个接口的错误文案不一样，前端没法按文案判断。**
要求：同一个字段错了，四个接口返回的 `error` 必须**一字不差**：

| 字段 | 文案 |
|---|---|
| `sku` | `sku 必须填，1 到 32 个字` |
| `qty` | `数量必须是 1 到 99 的整数` |
| `price` | `单价必须是 0.01 到 99999，最多两位小数` |

校验规则本身不变：`sku` 字符串 1–32 字；`qty` 1–99 的整数；`price` 0.01–99999 且最多两位小数。

## 接口

```js
import { createOrder, updateOrder, previewOrder, refundOrder } from './routes.mjs';
const r = createOrder({ body: { sku: 'A1', qty: 2, price: 9.9 } });
// r.status === 200
```

四个都是 `{ status, body }`，合法时 200，非法时 400 且 `body.error` 是上表里的文案。合法请求的返回结构别动。
