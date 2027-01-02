import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROMO_TYPES, PROMO_TYPE_LABELS, parseFold, foldText, validatePromo, isPromo,
  describePromo, explainPromo, markedIdsFor, priceCart, lineTag
} from '../js/promo.js';

// 清單上的一行；productId 省略時用 key 當商品編號，傳 null 表示自訂品項。
const line = (key, price, qty, productId) => ({
  key: key, productId: productId === undefined ? key : productId, barcode: '', name: key, category: '', price: price, qty: qty
});
const cartOf = (...lines) => ({ lines: lines });
// 每個單價各一件的清單。
const each = (...prices) => cartOf(...prices.map((p, i) => line('k' + i, p, 1)));
const promo = (over) => Object.assign({ id: 'p1', name: '測試優惠', scope: 'all' }, over);

const B2G1 = promo({ type: 'bxgy', buy: 2, free: 1, name: '買二送一' });
const NTH2_HALF = promo({ type: 'nth', nth: 2, pay: 50 });
const OVER_1000_OFF_100 = promo({ type: 'threshold', min: 1000, off: 100, repeat: false });
const NINETY = promo({ type: 'percent', pay: 90 });
const ANY3_100 = promo({ type: 'bundle', count: 3, price: 100 });

// 審查重點 1：各行折扣的總和一定等於整筆折扣，應收不會是負的。
function price(cart, p, marked) {
  const r = priceCart(cart, p, marked || {});
  assert.equal(r.lines.length, cart.lines.length, '每一行都要有對應的計價結果');
  assert.equal(r.lines.reduce((s, l) => s + l.discount, 0), r.discount, '各行折扣總和應等於整筆折扣');
  assert.equal(r.total, r.subtotal - r.discount);
  assert.ok(r.total >= 0, '應收不可為負');
  r.lines.forEach((l, i) => {
    assert.equal(l.key, cart.lines[i].key);
    assert.ok(l.discount >= 0 && l.discount <= cart.lines[i].price * cart.lines[i].qty, '單行折扣不可超過該行小計');
  });
  return r;
}
const discounts = (r) => r.lines.map((l) => l.discount);

// ---------- 買幾送幾 ----------

test('買 2 送 1：三件送最便宜的那一件', () => {
  const r = price(cartOf(line('a', 350, 2), line('c', 150, 1)), B2G1);
  assert.equal(r.subtotal, 850);
  assert.equal(r.discount, 150);
  assert.equal(r.total, 700);
  assert.equal(r.qty, 3);
  assert.equal(r.count, 2);
  assert.deepEqual(r.lines, [{ key: 'a', discount: 0, gift: 0 }, { key: 'c', discount: 150, gift: 1 }]);
  assert.deepEqual(r.promo, { id: 'p1', name: '買二送一', type: 'bxgy', text: '買 2 送 1' });
});

test('買 2 送 1：不滿三件不送', () => {
  assert.equal(price(cartOf(line('a', 350, 2)), B2G1).discount, 0);
});

test('買 2 送 1：六件送整張單最便宜的兩件', () => {
  const r = price(each(500, 400, 300, 200, 100, 50), B2G1);
  assert.equal(r.discount, 150);
  assert.deepEqual(discounts(r), [0, 0, 0, 0, 100, 50]);
  assert.deepEqual(r.lines.map((l) => l.gift), [0, 0, 0, 0, 1, 1]);
});

test('買 2 送 1：同一個品項買三件，送其中一件', () => {
  const r = price(cartOf(line('a', 350, 3)), B2G1);
  assert.deepEqual(r.lines, [{ key: 'a', discount: 350, gift: 1 }]);
});

test('買 2 送 1：最便宜的品項數量不夠時，往上一個價位挑', () => {
  const r = price(cartOf(line('a', 350, 5), line('c', 150, 1)), B2G1);
  assert.equal(r.discount, 500);
  assert.deepEqual(r.lines.map((l) => l.gift), [1, 1]);
});

test('買 1 送 1 與買 3 送 2', () => {
  assert.equal(price(each(100, 60), promo({ type: 'bxgy', buy: 1, free: 1 })).discount, 60);
  assert.equal(price(each(100, 90, 80, 70, 60), promo({ type: 'bxgy', buy: 3, free: 2 })).discount, 130);
});

test('同價位的品項，送清單上比較前面的那一行', () => {
  const r = price(cartOf(line('x', 100, 2), line('y', 100, 1)), B2G1);
  assert.deepEqual(r.lines.map((l) => l.gift), [1, 0]);
});

// ---------- 適用範圍 ----------

test('設成「有標記的商品」時只算有標記的，沒標記的再便宜也不動', () => {
  const marked = promo({ type: 'bxgy', buy: 2, free: 1, scope: 'marked' });
  const r = price(cartOf(line('a', 350, 3), line('b', 150, 3)), marked, { a: true });
  assert.equal(r.discount, 350);
  assert.deepEqual(discounts(r), [350, 0]);
});

test('自訂品項：設成全部商品才算', () => {
  const cart = cartOf(line('c:1', 1200, 1, null), line('a', 350, 2));
  assert.equal(price(cart, B2G1).discount, 350);
  assert.equal(price(cart, promo({ type: 'bxgy', buy: 2, free: 1, scope: 'marked' }), { a: true }).discount, 0);
});

test('0 元的品項不算件數，也不會被當成「送的那件」', () => {
  assert.equal(price(cartOf(line('a', 350, 2), line('z', 0, 1)), B2G1).discount, 0);
});

// ---------- 第幾件打折 ----------

test('第 2 件 5 折：便宜的那件打折', () => {
  const r = price(each(200, 100), NTH2_HALF);
  assert.equal(r.discount, 50);
  assert.deepEqual(r.lines, [{ key: 'k0', discount: 0, gift: 0 }, { key: 'k1', discount: 50, gift: 0 }]);
});

test('第 2 件 5 折：折後價四捨五入到元', () => {
  // 99 元打 5 折是 49.5，四捨五入收 50，所以折 49。
  assert.equal(price(cartOf(line('a', 99, 2)), NTH2_HALF).discount, 49);
});

test('第 3 件 6 折買七件折兩件；第 2 件 85 折', () => {
  assert.equal(price(cartOf(line('a', 100, 7)), promo({ type: 'nth', nth: 3, pay: 60 })).discount, 80);
  assert.equal(price(cartOf(line('a', 120, 2)), promo({ type: 'nth', nth: 2, pay: 85 })).discount, 18);
});

// ---------- 滿額折 ----------

test('滿 1000 折 100：滿了才折，沒勾「每滿」只折一次', () => {
  assert.equal(price(cartOf(line('a', 350, 3)), OVER_1000_OFF_100).discount, 100);
  assert.equal(price(cartOf(line('a', 350, 2)), OVER_1000_OFF_100).discount, 0);
  assert.equal(price(cartOf(line('a', 350, 6)), OVER_1000_OFF_100).discount, 100);
});

test('每滿 1000 折 100：2100 元折 200', () => {
  const every = promo({ type: 'threshold', min: 1000, off: 100, repeat: true });
  assert.equal(price(cartOf(line('a', 350, 6)), every).discount, 200);
});

test('滿額折依各行小計的比例分攤，餘數給小數最大的那一行', () => {
  const r = price(each(700, 350), OVER_1000_OFF_100);
  assert.deepEqual(discounts(r), [67, 33]);
  assert.deepEqual(r.lines.map((l) => l.gift), [0, 0]);
});

test('滿額折只看有標記商品的小計', () => {
  const marked = promo({ type: 'threshold', min: 1000, off: 100, repeat: false, scope: 'marked' });
  assert.equal(price(cartOf(line('a', 600, 1), line('b', 600, 1)), marked, { a: true }).discount, 0);
  assert.deepEqual(discounts(price(cartOf(line('a', 600, 2), line('b', 600, 1)), marked, { a: true })), [100, 0]);
});

test('滿 100 折 100：最多折到 0，不會變負數', () => {
  const r = price(each(100), promo({ type: 'threshold', min: 100, off: 100, repeat: true }));
  assert.equal(r.discount, 100);
  assert.equal(r.total, 0);
});

// ---------- 打折 ----------

test('9 折：整筆打折後四捨五入，再分攤到各行', () => {
  const r = price(each(350, 150), NINETY);
  assert.equal(r.discount, 50);
  assert.deepEqual(discounts(r), [35, 15]);
});

test('95 折的四捨五入', () => {
  // 199 × 0.95 = 189.05，收 189，折 10。
  assert.equal(price(each(199), promo({ type: 'percent', pay: 95 })).discount, 10);
});

test('分攤的餘數一樣大時，給清單上比較前面的那一行', () => {
  // 85 折，共折 15：7.5、4.5、3 → 7、4、3 還差 1，給第一行。
  assert.deepEqual(discounts(price(each(50, 30, 20), promo({ type: 'percent', pay: 85 }))), [8, 4, 3]);
});

// ---------- 任選幾件固定價 ----------

test('任選 3 件 100：每三件一組改收 100，湊不滿的照原價', () => {
  assert.equal(price(cartOf(line('a', 50, 3)), ANY3_100).discount, 50);
  assert.equal(price(cartOf(line('a', 50, 4)), ANY3_100).discount, 50);
  assert.equal(price(cartOf(line('a', 50, 7)), ANY3_100).discount, 100);
});

test('任選 3 件 100：一組原價不到 100 就照原價，不會反而變貴', () => {
  assert.equal(price(cartOf(line('a', 30, 3)), ANY3_100).discount, 0);
});

test('任選 3 件 100：由貴的開始湊，組內依比例分攤', () => {
  // (60,50,40) 原價 150 折 50；(30,20,10) 原價 60 不到 100，不動。
  const r = price(each(60, 50, 40, 30, 20, 10), ANY3_100);
  assert.equal(r.discount, 50);
  assert.deepEqual(discounts(r), [20, 17, 13, 0, 0, 0]);
});

// ---------- 沒有優惠與極端數量 ----------

test('沒有開優惠：折扣為 0，promo 為 null', () => {
  const r = price(cartOf(line('a', 350, 2), line('c', 150, 1)), null);
  assert.equal(r.subtotal, 850);
  assert.equal(r.discount, 0);
  assert.equal(r.total, 850);
  assert.equal(r.promo, null);
  assert.deepEqual(discounts(r), [0, 0]);
});

test('空清單', () => {
  assert.deepEqual(priceCart({ lines: [] }, B2G1, {}), {
    subtotal: 0, discount: 0, cut: 0, total: 0, qty: 0, count: 0,
    promo: { id: 'p1', name: '買二送一', type: 'bxgy', text: '買 2 送 1' }, lines: []
  });
});

test('數量很大時仍算得出來，而且夠快', () => {
  const started = Date.now();
  assert.equal(price(cartOf(line('a', 100, 9999), line('b', 90, 9999)), B2G1).discount, 599940);
  assert.equal(price(cartOf(line('a', 50, 9999)), ANY3_100).discount, 166650);
  assert.ok(Date.now() - started < 1000, '兩萬件應在一秒內算完');
});

test('優惠資料壞掉（不認得的種類）時當成沒有優惠', () => {
  const r = price(each(100, 100, 100), promo({ type: 'mystery' }));
  assert.equal(r.discount, 0);
  assert.equal(r.promo, null);
});

// ---------- 折數 ----------

test('parseFold：一位數是幾折，兩位數照字面，接受一位小數與全形', () => {
  assert.equal(parseFold('5'), 50);
  assert.equal(parseFold('9'), 90);
  assert.equal(parseFold('85'), 85);
  assert.equal(parseFold('95'), 95);
  assert.equal(parseFold('9.5'), 95);
  assert.equal(parseFold('８５'), 85);
  assert.equal(parseFold(' 7 '), 70);
  assert.equal(parseFold('10'), 10);
  assert.equal(parseFold(5), 50);
});

test('parseFold：0、100、空白、多位小數、文字都不收', () => {
  ['0', '100', '', '5.55', 'abc', '0.5', '-5', null, undefined].forEach((v) => {
    assert.equal(parseFold(v), null, String(v));
  });
});

test('foldText：整十寫成幾折，其餘照寫', () => {
  assert.equal(foldText(50), '5 折');
  assert.equal(foldText(85), '85 折');
  assert.equal(foldText(90), '9 折');
  assert.equal(foldText(95), '95 折');
  assert.equal(foldText(10), '1 折');
});

// ---------- 文字說明 ----------

test('describePromo：條件摘要', () => {
  assert.equal(describePromo(B2G1), '買 2 送 1');
  assert.equal(describePromo(NTH2_HALF), '第 2 件 5 折');
  assert.equal(describePromo(OVER_1000_OFF_100), '滿 $1,000 折 $100');
  assert.equal(describePromo(promo({ type: 'threshold', min: 1000, off: 100, repeat: true })), '每滿 $1,000 折 $100');
  assert.equal(describePromo(NINETY), '打 9 折');
  assert.equal(describePromo(ANY3_100), '任選 3 件 $100');
  assert.equal(describePromo(promo({ type: 'mystery' })), '');
});

test('explainPromo：用白話說明會怎麼算', () => {
  assert.equal(explainPromo(B2G1), '參加的商品每湊滿 3 件，最便宜的 1 件免費。');
  assert.equal(explainPromo(promo({ type: 'bxgy', buy: 3, free: 2 })), '參加的商品每湊滿 5 件，最便宜的 2 件免費。');
  assert.equal(explainPromo(NTH2_HALF), '參加的商品每湊滿 2 件，最便宜的 1 件打 5 折。');
  assert.equal(explainPromo(OVER_1000_OFF_100), '參加的商品合計滿 $1,000，折 $100（只折一次）。');
  assert.equal(explainPromo(promo({ type: 'threshold', min: 1000, off: 100, repeat: true })), '參加的商品合計每滿 $1,000 就折 $100。');
  assert.equal(explainPromo(NINETY), '參加的商品一律打 9 折。');
  assert.equal(explainPromo(ANY3_100), '參加的商品任選 3 件共 $100，由貴的開始湊；一組原價不到 $100 就照原價。');
});

test('種類清單與名稱', () => {
  assert.deepEqual(PROMO_TYPES, ['bxgy', 'nth', 'threshold', 'percent', 'bundle']);
  assert.deepEqual(PROMO_TYPES.map((t) => PROMO_TYPE_LABELS[t]), ['買幾送幾', '第幾件打折', '滿額折', '打折', '任選幾件固定價']);
});

// ---------- 表單驗證 ----------

test('validatePromo：買 2 送 1，名稱留空就用條件當名稱', () => {
  const r = validatePromo({ name: '  ', type: 'bxgy', scope: 'marked', buy: '2', free: '1' }, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { name: '買 2 送 1', type: 'bxgy', scope: 'marked', buy: 2, free: 1 });
});

test('validatePromo：名稱去頭尾空白，數字接受全形', () => {
  const r = validatePromo({ name: ' 週年慶 ', type: 'nth', scope: 'all', nth: '２', pay: '8.5' }, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { name: '週年慶', type: 'nth', scope: 'all', nth: 2, pay: 85 });
});

test('validatePromo：各種類只留下自己用得到的條件', () => {
  assert.deepEqual(validatePromo({ type: 'threshold', scope: 'all', min: '1,000', off: '100', repeat: true, buy: '9' }, []).value,
    { name: '每滿 $1,000 折 $100', type: 'threshold', scope: 'all', min: 1000, off: 100, repeat: true });
  assert.deepEqual(validatePromo({ type: 'percent', scope: 'all', pay: '9' }, []).value,
    { name: '打 9 折', type: 'percent', scope: 'all', pay: 90 });
  assert.deepEqual(validatePromo({ type: 'bundle', scope: 'marked', count: '3', price: '100' }, []).value,
    { name: '任選 3 件 $100', type: 'bundle', scope: 'marked', count: 3, price: 100 });
});

test('validatePromo：適用範圍不認得時當成「有標記的商品」', () => {
  assert.equal(validatePromo({ type: 'percent', scope: 'whatever', pay: '9' }, []).value.scope, 'marked');
});

test('validatePromo：不合理的條件會被擋下並指出是哪一欄', () => {
  const bad = (input, field) => {
    const r = validatePromo(Object.assign({ scope: 'all' }, input), []);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.ok(r.errors[field], '應指出 ' + field + '：' + JSON.stringify(r.errors));
  };
  bad({ type: 'bxgy', buy: '0', free: '1' }, 'buy');
  bad({ type: 'bxgy', buy: '2', free: '' }, 'free');
  bad({ type: 'bxgy', buy: '100', free: '1' }, 'buy');
  bad({ type: 'nth', nth: '1', pay: '5' }, 'nth');
  bad({ type: 'nth', nth: '2', pay: '0' }, 'pay');
  bad({ type: 'percent', pay: '100' }, 'pay');
  bad({ type: 'threshold', min: '0', off: '100' }, 'min');
  bad({ type: 'threshold', min: '500', off: '600' }, 'off');
  bad({ type: 'threshold', min: '500', off: '0' }, 'off');
  bad({ type: 'bundle', count: '1', price: '100' }, 'count');
  bad({ type: 'bundle', count: '3', price: '' }, 'price');
  bad({ type: 'mystery' }, 'type');
});

test('validatePromo：不能和其他優惠同名，但修改自己時不算', () => {
  const others = [{ id: 'x', name: '買二送一' }];
  const input = { name: '買二送一', type: 'bxgy', scope: 'all', buy: '2', free: '1' };
  assert.ok(validatePromo(input, others).errors.name);
  assert.equal(validatePromo(Object.assign({ id: 'x' }, input), others).ok, true);
});

test('validatePromo：名稱太長會被擋下', () => {
  const r = validatePromo({ name: '很'.repeat(21), type: 'percent', scope: 'all', pay: '9' }, []);
  assert.ok(r.errors.name);
});

// ---------- 資料檢查 ----------

test('isPromo：形狀正確才算', () => {
  assert.equal(isPromo(B2G1), true);
  assert.equal(isPromo(NTH2_HALF), true);
  assert.equal(isPromo(OVER_1000_OFF_100), true);
  assert.equal(isPromo(NINETY), true);
  assert.equal(isPromo(ANY3_100), true);
});

test('isPromo：缺編號、種類不認得、條件不是整數或超出範圍都不算', () => {
  assert.equal(isPromo(null), false);
  assert.equal(isPromo('買二送一'), false);
  assert.equal(isPromo({ name: 'x', type: 'bxgy', scope: 'all', buy: 2, free: 1 }), false);
  assert.equal(isPromo(promo({ type: 'mystery' })), false);
  assert.equal(isPromo(promo({ type: 'bxgy', buy: '2', free: 1 })), false);
  assert.equal(isPromo(promo({ type: 'bxgy', buy: 2, free: 0 })), false);
  assert.equal(isPromo(promo({ type: 'percent', pay: 100 })), false);
  assert.equal(isPromo(promo({ type: 'threshold', min: 100, off: 200, repeat: false })), false);
  assert.equal(isPromo(promo({ type: 'bundle', count: 3, price: 1.5 })), false);
  assert.equal(isPromo(promo({ type: 'percent', pay: 90, scope: 'some' })), false);
  assert.equal(isPromo(promo({ type: 'percent', pay: 90, name: 7 })), false);
});

// ---------- 其他 ----------

test('markedIdsFor：只收標記了這個優惠的商品', () => {
  const products = [{ id: 'a', promoId: 'p1' }, { id: 'b', promoId: 'p2' }, { id: 'c' }, { id: 'd', promoId: null }, { id: 'e', promoId: 'p1' }];
  assert.deepEqual(markedIdsFor(products, 'p1'), { a: true, e: true });
  assert.deepEqual(markedIdsFor(products, null), {});
});

test('lineTag：送幾件、折多少；整筆折扣的種類不標在行上', () => {
  assert.equal(lineTag('bxgy', { discount: 300, gift: 2 }), '送 2');
  assert.equal(lineTag('nth', { discount: 75, gift: 0 }), '−$75');
  assert.equal(lineTag('bundle', { discount: 1050, gift: 0 }), '−$1,050');
  assert.equal(lineTag('threshold', { discount: 67, gift: 0 }), '');
  assert.equal(lineTag('percent', { discount: 35, gift: 0 }), '');
  assert.equal(lineTag('bxgy', { discount: 0, gift: 0 }), '');
});
