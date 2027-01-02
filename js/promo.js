// 優惠：條件驗證、文字說明、計價。純邏輯，不碰畫面，也不碰資料庫。
// 收銀畫面與寫入交易都用同一支 priceCart，兩邊的金額才不會對不上。

import { formatMoney, parseAmount, toHalfWidth, MAX_AMOUNT } from './core.js';

export const PROMO_TYPES = ['bxgy', 'nth', 'threshold', 'percent', 'bundle'];
export const PROMO_TYPE_LABELS = {
  bxgy: '買幾送幾',
  nth: '第幾件打折',
  threshold: '滿額折',
  percent: '打折',
  bundle: '任選幾件固定價'
};

const SCOPES = ['marked', 'all'];
const MAX_COUNT = 99;      // 件數條件的上限
const MAX_NAME = 20;
const MINUS = '\u2212';    // 減號（比連字號寬，和數字等高）

function str(v) {
  return v === null || v === undefined ? '' : String(v);
}

function money(n) {
  return '$' + formatMoney(n);
}

function intIn(v, min, max) {
  return Number.isInteger(v) && v >= min && v <= max;
}

// ---------- 折數 ----------
// 存的是「付幾成」：5 折存 50、85 折存 85、95 折存 95。

// 一位數是幾折（5 → 50），兩位數照字面（85 → 85），一位小數也收（9.5 → 95）。看不懂回 null。
export function parseFold(text) {
  const s = toHalfWidth(text).trim();
  let pay = null;
  if (/^[1-9]$/.test(s)) pay = parseInt(s, 10) * 10;
  else if (/^[1-9]\.\d$/.test(s)) pay = Math.round(parseFloat(s) * 10);
  else if (/^[1-9]\d$/.test(s)) pay = parseInt(s, 10);
  return pay !== null && pay >= 1 && pay <= 99 ? pay : null;
}

export function foldText(pay) {
  return (pay % 10 === 0 ? String(pay / 10) : String(pay)) + ' 折';
}

// 金額打折後四捨五入到元（全用整數算，避開小數誤差）。
function payAfterFold(amount, pay) {
  return Math.floor((amount * pay + 50) / 100);
}

// ---------- 形狀檢查 ----------

function paramsOk(p) {
  switch (p.type) {
    case 'bxgy':
      return intIn(p.buy, 1, MAX_COUNT) && intIn(p.free, 1, MAX_COUNT);
    case 'nth':
      return intIn(p.nth, 2, MAX_COUNT) && intIn(p.pay, 1, 99);
    case 'threshold':
      return intIn(p.min, 1, MAX_AMOUNT) && intIn(p.off, 1, p.min) &&
        (p.repeat === undefined || typeof p.repeat === 'boolean');
    case 'percent':
      return intIn(p.pay, 1, 99);
    case 'bundle':
      return intIn(p.count, 2, MAX_COUNT) && intIn(p.price, 1, MAX_AMOUNT);
    default:
      return false;
  }
}

// 從資料庫或備份檔讀進來的優惠，形狀對了才拿來用。
export function isPromo(obj) {
  return !!obj && typeof obj === 'object' && typeof obj.id === 'string' && obj.id !== '' &&
    typeof obj.name === 'string' && SCOPES.indexOf(obj.scope) >= 0 && paramsOk(obj);
}

// ---------- 文字說明 ----------

// 條件摘要，例如「買 2 送 1」。條件不完整回空字串。
export function describePromo(p) {
  if (!p || !paramsOk(p)) return '';
  switch (p.type) {
    case 'bxgy': return '買 ' + p.buy + ' 送 ' + p.free;
    case 'nth': return '第 ' + p.nth + ' 件 ' + foldText(p.pay);
    case 'threshold': return (p.repeat ? '每滿 ' : '滿 ') + money(p.min) + ' 折 ' + money(p.off);
    case 'percent': return '打 ' + foldText(p.pay);
    default: return '任選 ' + p.count + ' 件 ' + money(p.price);
  }
}

// 用一句白話說明會怎麼算，給優惠表單顯示。
export function explainPromo(p) {
  if (!p || !paramsOk(p)) return '';
  switch (p.type) {
    case 'bxgy':
      return '參加的商品每湊滿 ' + (p.buy + p.free) + ' 件，最便宜的 ' + p.free + ' 件免費。';
    case 'nth':
      return '參加的商品每湊滿 ' + p.nth + ' 件，最便宜的 1 件打 ' + foldText(p.pay) + '。';
    case 'threshold':
      return p.repeat
        ? '參加的商品合計每滿 ' + money(p.min) + ' 就折 ' + money(p.off) + '。'
        : '參加的商品合計滿 ' + money(p.min) + '，折 ' + money(p.off) + '（只折一次）。';
    case 'percent':
      return '參加的商品一律打 ' + foldText(p.pay) + '。';
    default:
      return '參加的商品任選 ' + p.count + ' 件共 ' + money(p.price) + '，由貴的開始湊；一組原價不到 ' + money(p.price) + ' 就照原價。';
  }
}

// 清單上每一行要標的小字：送幾件、折多少。整筆折扣（滿額折、打折）不標在行上。
export function lineTag(type, line) {
  if (line.gift > 0) return '送 ' + line.gift;
  if (line.discount > 0 && (type === 'nth' || type === 'bundle')) return MINUS + money(line.discount);
  return '';
}

// ---------- 表單驗證 ----------

// input 的條件欄位是表單上的字串；others 是其他優惠（用來擋同名）。
// 回傳 { ok, errors: { 欄位: 訊息 }, value }；value 只留這個種類用得到的條件。
export function validatePromo(input, others) {
  const errors = {};
  const type = str(input.type);
  const value = { name: str(input.name).trim(), type: type, scope: input.scope === 'all' ? 'all' : 'marked' };

  const pieces = function (field, min, label) {
    const n = parseAmount(input[field]);
    if (n === null || n < min || n > MAX_COUNT) errors[field] = label + '請輸入 ' + min + ' 到 ' + MAX_COUNT + ' 的整數';
    else value[field] = n;
  };
  const amount = function (field, label) {
    const n = parseAmount(input[field]);
    if (n === null || n < 1) errors[field] = label + '請輸入 1 以上的整數';
    else value[field] = n;
  };
  const fold = function () {
    const pay = parseFold(input.pay);
    if (pay === null) errors.pay = '折數請輸入 1 到 99（5 是 5 折，85 是 85 折）';
    else value.pay = pay;
  };

  if (type === 'bxgy') {
    pieces('buy', 1, '買幾件');
    pieces('free', 1, '送幾件');
  } else if (type === 'nth') {
    pieces('nth', 2, '第幾件');
    fold();
  } else if (type === 'threshold') {
    amount('min', '滿多少元');
    amount('off', '折多少元');
    if (!errors.min && !errors.off && value.off > value.min) errors.off = '折的金額不能比門檻高';
    value.repeat = input.repeat === true;
  } else if (type === 'percent') {
    fold();
  } else if (type === 'bundle') {
    pieces('count', 2, '任選幾件');
    amount('price', '固定價');
  } else {
    errors.type = '請選擇優惠種類';
  }

  if (!value.name && Object.keys(errors).length === 0) value.name = describePromo(value);
  if (value.name.length > MAX_NAME) {
    errors.name = '名稱最多 ' + MAX_NAME + ' 個字';
  } else if (value.name && (others || []).some(function (o) { return o.id !== input.id && o.name === value.name; })) {
    errors.name = '已經有同名的優惠';
  }
  return { ok: Object.keys(errors).length === 0, errors: errors, value: value };
}

// ---------- 計價 ----------

// 哪些商品標記了這個優惠：{ 商品編號: true }。
export function markedIdsFor(products, promoId) {
  const out = {};
  if (!promoId) return out;
  products.forEach(function (p) { if (p.promoId === promoId) out[p.id] = true; });
  return out;
}

// 由便宜到貴（同價依清單順序）從參加的行裡取 n 件；每取一批就呼叫 take(行, 件數)。
function takeCheapest(items, n, take) {
  const sorted = items.slice().sort(function (a, b) { return a.price - b.price || a.index - b.index; });
  let left = n;
  for (let i = 0; i < sorted.length && left > 0; i++) {
    const k = Math.min(sorted[i].qty, left);
    take(sorted[i], k);
    left -= k;
  }
}

// 把 total 依 weight 的比例分給 parts（最大餘數法；餘數一樣大時給前面的），分完的總和一定等於 total。
function allocate(parts, total, give) {
  if (!(total > 0)) return;
  const sum = parts.reduce(function (s, p) { return s + p.weight; }, 0);
  if (!(sum > 0)) return;
  let used = 0;
  const shares = parts.map(function (p, order) {
    const exact = total * p.weight;
    const base = Math.min(p.weight, Math.floor(exact / sum));
    used += base;
    return { part: p, base: base, rem: exact - base * sum, order: order };
  });
  const byRemainder = shares.slice().sort(function (a, b) { return b.rem - a.rem || a.order - b.order; });
  let left = total - used;
  // 正常情況一輪就分完；數字大到浮點數不精確時，多跑幾輪把差額補齊，總和仍然對得上。
  let guard = 0;
  while (left !== 0 && guard < 4) {
    for (let i = 0; i < byRemainder.length && left !== 0; i++) {
      const s = byRemainder[i];
      if (left > 0 && s.base < s.part.weight) { s.base += 1; left -= 1; }
      else if (left < 0 && s.base > 0) { s.base -= 1; left += 1; }
    }
    guard += 1;
  }
  shares.forEach(function (s) { if (s.base > 0) give(s.part, s.base); });
}

function sumQty(items) {
  return items.reduce(function (s, it) { return s + it.qty; }, 0);
}

function sumAmount(items) {
  return items.reduce(function (s, it) { return s + it.price * it.qty; }, 0);
}

function spread(items, discount, out) {
  const parts = items.map(function (it) { return { weight: it.price * it.qty, index: it.index }; });
  allocate(parts, discount, function (part, amount) { out[part.index].discount += amount; });
}

const APPLY = {
  // 每滿 buy+free 件送 free 件，送整張單最便宜的。
  bxgy: function (p, items, out) {
    const gifts = Math.floor(sumQty(items) / (p.buy + p.free)) * p.free;
    takeCheapest(items, gifts, function (it, k) {
      out[it.index].gift += k;
      out[it.index].discount += k * it.price;
    });
  },

  // 每滿 nth 件有一件打折，打折的是最便宜的。
  nth: function (p, items, out) {
    const count = Math.floor(sumQty(items) / p.nth);
    takeCheapest(items, count, function (it, k) {
      out[it.index].discount += k * (it.price - payAfterFold(it.price, p.pay));
    });
  },

  // 參加品項的小計滿 min 就折 off；repeat 為每滿都折。最多折到 0。
  threshold: function (p, items, out) {
    const amount = sumAmount(items);
    const times = p.repeat ? Math.floor(amount / p.min) : (amount >= p.min ? 1 : 0);
    spread(items, Math.min(amount, times * p.off), out);
  },

  percent: function (p, items, out) {
    const amount = sumAmount(items);
    spread(items, amount - payAfterFold(amount, p.pay), out);
  },

  // 由貴到便宜每 count 件一組，每組改收 price；一組原價不到 price 就不動。
  bundle: function (p, items, out) {
    const sorted = items.slice().sort(function (a, b) { return b.price - a.price || a.index - b.index; });
    const pieces = [];
    sorted.forEach(function (it) { for (let i = 0; i < it.qty; i++) pieces.push(it); });
    const groups = Math.floor(pieces.length / p.count);
    for (let g = 0; g < groups; g++) {
      const chunk = pieces.slice(g * p.count, (g + 1) * p.count);
      const amount = chunk.reduce(function (s, it) { return s + it.price; }, 0);
      const parts = chunk.map(function (it) { return { weight: it.price, index: it.index }; });
      allocate(parts, amount - p.price, function (part, value) { out[part.index].discount += value; });
    }
  }
};

// 算出整張清單的原價、折扣與應收。
// promo：目前開著的優惠（沒有就傳 null）；markedIds：標記了這個優惠的商品編號。
// cut：結帳時另外減多少（零售被殺價，可省略），在優惠折完之後再減，最多減到 0。
// 回傳的 discount 是優惠加折讓，cut 是其中折讓的部分；
// lines 與 cart.lines 同順序：{ key, discount（分攤到這一行的折扣，含折讓）, gift（送幾件）, cut（有折讓才有，其中折讓的部分） }。
export function priceCart(cart, promo, markedIds, cut) {
  const lines = cart.lines.map(function (l) { return { key: l.key, discount: 0, gift: 0 }; });
  let subtotal = 0;
  let qty = 0;
  cart.lines.forEach(function (l) {
    subtotal += l.price * l.qty;
    qty += l.qty;
  });

  const usable = isPromo(promo);
  if (usable) {
    const marked = markedIds || {};
    const items = [];
    cart.lines.forEach(function (l, index) {
      if (!(l.price > 0) || !(l.qty > 0)) return;
      if (promo.scope !== 'all') {
        const id = l.productId;
        if (id === null || id === undefined || !Object.prototype.hasOwnProperty.call(marked, id) || marked[id] !== true) return;
      }
      items.push({ index: index, price: l.price, qty: l.qty });
    });
    APPLY[promo.type](promo, items, lines);
  }

  const before = lines.reduce(function (s, l) { return s + l.discount; }, 0);
  const less = Math.min(cut > 0 ? cut : 0, subtotal - before);
  // 依各行折完優惠之後的金額按比例分攤，和滿額折一樣。
  allocate(cart.lines.map(function (l, index) {
    return { weight: l.price * l.qty - lines[index].discount, index: index };
  }), less, function (part, amount) {
    lines[part.index].discount += amount;
    lines[part.index].cut = amount;
  });
  const discount = before + less;
  return {
    subtotal: subtotal,
    discount: discount,
    cut: less,
    total: subtotal - discount,
    qty: qty,
    count: cart.lines.length,
    promo: usable ? { id: promo.id, name: promo.name, type: promo.type, text: describePromo(promo) } : null,
    lines: lines
  };
}
