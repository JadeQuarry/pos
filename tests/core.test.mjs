// 這些日期測試要在「當地時間不等於 UTC」的時區才抓得到用錯 UTC 的毛病。
process.env.TZ = 'Asia/Taipei';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAmount, formatMoney, dayKey, timeText, dateTimeText, saleNo, uid, PAY_METHODS, OLD_PAY_METHODS, payMethodOf,
  cashierCart, madeBy, emptyCart, addProduct, addCustomItem, setQty, setPrice, removeLine, cartTotal,
  calcChange, buildSale, stockChanges, validateProduct, findDuplicateBarcode,
  searchProducts, orderProducts, mergeOrder, starFirst, isStarred, categoriesOf, ean13CheckDigit, makeInternalBarcode, shiftDay, monthStart,
  cleanLoc, setLineLoc, distanceMeters, cleanDeviceName, DEVICE_NAME_MAX
} from '../js/core.js';
import { priceCart } from '../js/promo.js';

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5 };
const POUCH = { id: 'b', barcode: '4710000000002', name: '束口收納袋', category: '收納', price: 880, stock: null };
const COASTER = { id: 'c', barcode: '', name: '木質杯墊', category: '餐桌', price: 150, stock: 12 };
const BOX = { id: 'd', barcode: 'RB-01', name: 'Gift Box', category: '袋類配件', price: 1280, stock: null };
const ALL = [TOTE, POUCH, COASTER, BOX];

// ---------- 金額 ----------

test('parseAmount 接受整數與千分位', () => {
  assert.equal(parseAmount('1200'), 1200);
  assert.equal(parseAmount('1,200'), 1200);
  assert.equal(parseAmount(' 50 '), 50);
  assert.equal(parseAmount('0'), 0);
  assert.equal(parseAmount(350), 350);
});

test('parseAmount 把全形數字當成一般數字', () => {
  assert.equal(parseAmount('１２００'), 1200);
});

test('parseAmount 拒絕空白、小數、負數、文字', () => {
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('   '), null);
  assert.equal(parseAmount('12.5'), null);
  assert.equal(parseAmount('-3'), null);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount(null), null);
  assert.equal(parseAmount(undefined), null);
});

test('parseAmount 拒絕像條碼一樣大的數字（條碼誤入金額欄）', () => {
  assert.equal(parseAmount('4710000000001'), null);
  assert.equal(parseAmount('9999999'), 9999999);
  assert.equal(parseAmount('10000000'), null);
});

test('formatMoney 加千分位', () => {
  assert.equal(formatMoney(0), '0');
  assert.equal(formatMoney(1200), '1,200');
  assert.equal(formatMoney(1234567), '1,234,567');
  assert.equal(formatMoney(-50), '-50');
});

// ---------- 日期 ----------

test('dayKey 用當地日期，凌晨不會被算到前一天', () => {
  assert.equal(dayKey(new Date(2026, 11, 29, 0, 30).getTime()), '2026-12-29');
  assert.equal(dayKey(new Date(2026, 11, 29, 23, 59, 59).getTime()), '2026-12-29');
  assert.equal(dayKey(new Date(2026, 0, 5, 12, 0).getTime()), '2026-01-05');
});

test('timeText 與 dateTimeText 補零', () => {
  const t = new Date(2026, 11, 29, 9, 5, 3).getTime();
  assert.equal(timeText(t), '09:05:03');
  assert.equal(dateTimeText(t), '2026-12-29 09:05:03');
});

test('saleNo 由日期與四位流水號組成', () => {
  assert.equal(saleNo('2026-12-29', 7), '20261229-0007');
  assert.equal(saleNo('2026-12-29', 12345), '20261229-12345');
});

test('shiftDay 前後移動日期，會跨月、跨年與處理閏年', () => {
  assert.equal(shiftDay('2026-12-29', -1), '2026-12-28');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftDay('2028-03-01', -1), '2028-02-29');
  assert.equal(shiftDay('2026-12-29', 0), '2026-12-29');
});

test('monthStart 回傳當月 1 號', () => {
  assert.equal(monthStart('2026-12-29'), '2026-12-01');
  assert.equal(monthStart('2027-01-01'), '2027-01-01');
});

test('uid 不重複', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) seen.add(uid());
  assert.equal(seen.size, 2000);
});

// ---------- 購物車 ----------

test('同一商品加入兩次併成一行、數量為 2', () => {
  const c0 = emptyCart();
  const c1 = addProduct(c0, TOTE);
  const c2 = addProduct(c1, TOTE);
  assert.equal(c2.lines.length, 1);
  assert.deepEqual(c2.lines[0], {
    key: 'p:a', productId: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, qty: 2
  });
});

test('購物車操作不改動原本的物件', () => {
  const c0 = emptyCart();
  const c1 = addProduct(c0, TOTE);
  addProduct(c1, TOTE);
  setQty(c1, 'p:a', 9);
  setPrice(c1, 'p:a', 1);
  removeLine(c1, 'p:a');
  assert.equal(c0.lines.length, 0);
  assert.equal(c1.lines[0].qty, 1);
  assert.equal(c1.lines[0].price, 350);
});

test('addProduct 可指定數量，不同商品各自一行並依加入順序排列', () => {
  let c = addProduct(emptyCart(), TOTE, 3);
  c = addProduct(c, POUCH);
  assert.deepEqual(c.lines.map(l => [l.name, l.qty]), [['帆布提袋', 3], ['束口收納袋', 1]]);
});

test('自訂品項每次都是新的一行，沒有商品編號', () => {
  let c = addCustomItem(emptyCart(), '客製禮盒', 1200, 'c1');
  c = addCustomItem(c, '客製禮盒', 1200, 'c2');
  assert.equal(c.lines.length, 2);
  assert.deepEqual(c.lines[0], {
    key: 'c1', productId: null, barcode: '', name: '客製禮盒', category: '', price: 1200, qty: 1
  });
});

test('自訂品項沒填品名時叫「自訂品項」', () => {
  const c = addCustomItem(emptyCart(), '   ', 500, 'c1');
  assert.equal(c.lines[0].name, '自訂品項');
});

test('setQty 改數量，小於 1 即移除，上限 9999', () => {
  let c = addProduct(addProduct(emptyCart(), TOTE), POUCH);
  c = setQty(c, 'p:a', 5);
  assert.equal(c.lines[0].qty, 5);
  c = setQty(c, 'p:a', 10000);
  assert.equal(c.lines[0].qty, 9999);
  c = setQty(c, 'p:a', 0);
  assert.deepEqual(c.lines.map(l => l.key), ['p:b']);
});

test('setQty 收到不是數字的值時維持原數量', () => {
  let c = addProduct(emptyCart(), TOTE, 2);
  c = setQty(c, 'p:a', NaN);
  assert.equal(c.lines[0].qty, 2);
});

test('改單價後合計以新單價計算', () => {
  let c = addProduct(emptyCart(), TOTE, 2);
  c = addCustomItem(c, '客製禮盒', 1200, 'c1');
  c = setPrice(c, 'p:a', 300);
  assert.deepEqual(cartTotal(c), { total: 1800, qty: 3, count: 2 });
});

test('removeLine 只移除指定的行', () => {
  let c = addProduct(addProduct(emptyCart(), TOTE), POUCH);
  c = removeLine(c, 'p:a');
  assert.deepEqual(c.lines.map(l => l.key), ['p:b']);
});

test('空清單合計為 0', () => {
  assert.deepEqual(cartTotal(emptyCart()), { total: 0, qty: 0, count: 0 });
});

// ---------- 找零 ----------

test('calcChange 實收足夠時算出找零', () => {
  assert.deepEqual(calcChange(350, 500), { ok: true, change: 150, short: 0 });
  assert.deepEqual(calcChange(350, 350), { ok: true, change: 0, short: 0 });
});

test('calcChange 實收不足時回報差額', () => {
  assert.deepEqual(calcChange(350, 300), { ok: false, change: 0, short: 50 });
  assert.deepEqual(calcChange(350, null), { ok: false, change: 0, short: 350 });
});

// ---------- 交易 ----------

function sampleCart() {
  let c = addProduct(emptyCart(), TOTE, 2);
  c = setPrice(c, 'p:a', 300);
  return addCustomItem(c, '客製禮盒', 1200, 'c1');
}

test('buildSale 組出完整的現金交易', () => {
  const time = new Date(2026, 11, 29, 14, 5, 6).getTime();
  const sale = buildSale({ id: 's1', cart: sampleCart(), payMethod: '現金', paid: 2000, time, seq: 3 });
  assert.deepEqual(sale, {
    id: 's1',
    no: '20261229-0003',
    time,
    day: '2026-12-29',
    items: [
      { productId: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 300, qty: 2, subtotal: 600, discount: 0, gift: 0, loc: null },
      { productId: null, barcode: '', name: '客製禮盒', category: '', price: 1200, qty: 1, subtotal: 1200, discount: 0, gift: 0, loc: null }
    ],
    subtotal: 1800,
    discount: 0,
    total: 1800,
    qty: 3,
    promo: null,
    payMethod: '現金',
    paid: 2000,
    change: 200,
    loc: null,
    voided: false,
    voidedAt: null
  });
});

test('buildSale 記下是哪一台結帳的：有裝置名稱就寫進交易（整理乾淨、最多 20 個字）；沒有名稱就沒有這一欄', () => {
  const time = new Date(2026, 11, 29, 14, 5, 6).getTime();
  const base = { id: 's1', cart: sampleCart(), payMethod: '現金', paid: 2000, time, seq: 3, code: 'A' };
  const sale = buildSale(Object.assign({ deviceName: '櫃台平板' }, base));
  assert.equal(sale.deviceName, '櫃台平板');
  assert.equal(sale.no, '20261229-A0003');
  assert.equal(buildSale(Object.assign({ deviceName: '  門口\n那台\t ' }, base)).deviceName, '門口 那台');
  assert.equal(buildSale(Object.assign({ deviceName: '一二三四五六七八九十一二三四五六七八九十多出來的' }, base)).deviceName, '一二三四五六七八九十一二三四五六七八九十');
  [undefined, null, '', '   ', '\n', 123, true, {}, ['櫃台']].forEach((bad) => {
    const plain = buildSale(Object.assign({ deviceName: bad }, base));
    assert.equal(Object.prototype.hasOwnProperty.call(plain, 'deviceName'), false, JSON.stringify(bad));
  });
});

test('cleanDeviceName：換行變空白、去頭尾空白、最多 20 個字；不是文字回空字串', () => {
  assert.equal(cleanDeviceName('  櫃台\r\n平板  '), '櫃台 平板');
  assert.equal(cleanDeviceName('a'.repeat(25)), 'a'.repeat(20));
  assert.equal(cleanDeviceName('一二三四五六七八九十一二三四五六七八九 多'), '一二三四五六七八九十一二三四五六七八九');
  assert.equal(DEVICE_NAME_MAX, 20);
  [undefined, null, 5, {}, [], ''].forEach((v) => assert.equal(cleanDeviceName(v), ''));
});

test('buildSale 非現金付款時實收等於合計、找零為 0', () => {
  const sale = buildSale({ id: 's2', cart: sampleCart(), payMethod: '轉帳', paid: null, time: Date.now(), seq: 1 });
  assert.equal(sale.paid, 1800);
  assert.equal(sale.change, 0);
  assert.equal(sale.payMethod, '轉帳');
});

test('buildSale 拒絕空清單', () => {
  assert.throws(() => buildSale({ id: 's3', cart: emptyCart(), payMethod: '現金', paid: 100, time: Date.now(), seq: 1 }), /清單是空的/);
});

test('buildSale 拒絕現金實收不足', () => {
  assert.throws(() => buildSale({ id: 's4', cart: sampleCart(), payMethod: '現金', paid: 1000, time: Date.now(), seq: 1 }), /實收金額不足/);
});

test('結帳畫面提供的付款方式是現金、轉帳、LINE Pay、台灣Pay 四種；以前有過的三種另外列著，給舊交易用', () => {
  assert.deepEqual(PAY_METHODS, ['現金', '轉帳', 'LINE Pay', '台灣Pay']);
  assert.deepEqual(OLD_PAY_METHODS, ['行動支付', '信用卡', '其他']);
});

test('payMethodOf：現在的與以前的付款方式照原名，其餘（不認得、沒填）歸到「其他」', () => {
  ['現金', '轉帳', 'LINE Pay', '台灣Pay', '行動支付', '信用卡', '其他'].forEach((m) => assert.equal(payMethodOf(m), m));
  ['比特幣', '', undefined, null, 'line pay', 'toString'].forEach((m) => assert.equal(payMethodOf(m), '其他'));
});

test('buildSale：LINE Pay、台灣Pay 和轉帳一樣，實收等於合計、找零為 0', () => {
  ['LINE Pay', '台灣Pay'].forEach((m) => {
    const sale = buildSale({ id: 's5', cart: sampleCart(), payMethod: m, paid: null, time: Date.now(), seq: 1 });
    assert.equal(sale.payMethod, m);
    assert.equal(sale.paid, 1800);
    assert.equal(sale.change, 0);
  });
});

test('buildSale 遇到不認得的付款方式記為「其他」；以前的付款方式照原名記', () => {
  const of = (m) => buildSale({ id: 's5', cart: sampleCart(), payMethod: m, paid: null, time: Date.now(), seq: 1 }).payMethod;
  assert.equal(of('比特幣'), '其他');
  assert.equal(of('信用卡'), '信用卡');
  assert.equal(of('行動支付'), '行動支付');
});

// ---------- 交易：優惠 ----------

const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'all', buy: 2, free: 1 };

// 帆布提袋 350 × 2、木質杯墊 150 × 1：買二送一會送杯墊。
function promoCart() {
  return addProduct(addProduct(emptyCart(), TOTE, 2), COASTER, 1);
}

test('buildSale 帶入優惠計價：記下原價、折扣與各品項的分攤，應收為折扣後', () => {
  const cart = promoCart();
  const sale = buildSale({ id: 's6', cart, payMethod: '現金', paid: 700, time: Date.now(), seq: 1, pricing: priceCart(cart, B2G1, {}) });
  assert.equal(sale.subtotal, 850);
  assert.equal(sale.discount, 150);
  assert.equal(sale.total, 700);
  assert.equal(sale.qty, 3);
  assert.deepEqual(sale.promo, { id: 'p1', name: '買二送一', type: 'bxgy', text: '買 2 送 1' });
  assert.deepEqual(sale.items.map(it => [it.name, it.subtotal, it.discount, it.gift]),
    [['帆布提袋', 700, 0, 0], ['木質杯墊', 150, 150, 1]]);
  assert.equal(sale.paid, 700);
  assert.equal(sale.change, 0);
});

test('buildSale 現金實收與找零以折扣後的金額為準', () => {
  const cart = promoCart();
  const pricing = priceCart(cart, B2G1, {});
  assert.throws(() => buildSale({ id: 's7', cart, payMethod: '現金', paid: 600, time: Date.now(), seq: 1, pricing }), /實收金額不足/);
  assert.equal(buildSale({ id: 's7', cart, payMethod: '現金', paid: 1000, time: Date.now(), seq: 1, pricing }).change, 300);
  assert.equal(buildSale({ id: 's7', cart, payMethod: '轉帳', paid: null, time: Date.now(), seq: 1, pricing }).paid, 700);
});

test('buildSale 優惠開著但這一筆沒折到時，不記優惠', () => {
  const cart = addProduct(emptyCart(), TOTE, 2);
  const sale = buildSale({ id: 's8', cart, payMethod: '轉帳', paid: null, time: Date.now(), seq: 1, pricing: priceCart(cart, B2G1, {}) });
  assert.equal(sale.discount, 0);
  assert.equal(sale.total, 700);
  assert.equal(sale.promo, null);
});

test('buildSale 計價結果和清單對不上時拒絕，不把錯的金額寫進紀錄', () => {
  const cart = promoCart();
  const good = priceCart(cart, B2G1, {});
  const tryWith = (pricing) => () => buildSale({ id: 's9', cart, payMethod: '轉帳', paid: null, time: Date.now(), seq: 1, pricing });
  assert.throws(tryWith(priceCart(addProduct(emptyCart(), TOTE, 1), B2G1, {})), /折扣計算與清單不一致/);
  assert.throws(tryWith(Object.assign({}, good, { subtotal: 1 })), /折扣計算與清單不一致/);
  assert.throws(tryWith(Object.assign({}, good, { discount: 999, total: -149 })), /折扣計算與清單不一致/);
  assert.throws(tryWith(Object.assign({}, good, { total: 1 })), /折扣計算與清單不一致/);
  assert.throws(tryWith(Object.assign({}, good, {
    lines: [{ key: 'p:a', discount: -150, gift: 0 }, { key: 'p:c', discount: 300, gift: 1 }]
  })), /折扣計算與清單不一致/);
  assert.doesNotThrow(tryWith(good));
});

// ---------- 位置 ----------

const HERE = { lat: 24.1, lng: 120.6, acc: 8 };
const THERE = { lat: 24.2, lng: 120.7, acc: 15 };

test('cleanLoc 把經緯度整理到小數 6 位、誤差取整數', () => {
  assert.deepEqual(cleanLoc({ lat: 24.1234567, lng: 120.7654321, acc: 12.4 }), { lat: 24.123457, lng: 120.765432, acc: 12 });
  assert.deepEqual(cleanLoc({ lat: -33.8688, lng: 151.2093, acc: 0, at: 123, extra: 'x' }), { lat: -33.8688, lng: 151.2093, acc: 0 });
});

test('cleanLoc 沒有誤差值或誤差不合理時，誤差留空', () => {
  assert.deepEqual(cleanLoc({ lat: 24.1, lng: 120.6 }), { lat: 24.1, lng: 120.6, acc: null });
  assert.deepEqual(cleanLoc({ lat: 24.1, lng: 120.6, acc: -5 }), { lat: 24.1, lng: 120.6, acc: null });
  assert.deepEqual(cleanLoc({ lat: 24.1, lng: 120.6, acc: 'far' }), { lat: 24.1, lng: 120.6, acc: null });
});

test('cleanLoc 不合理的位置回 null', () => {
  [null, undefined, 'here', 7, {}, { lat: 24.1 }, { lat: 91, lng: 120 }, { lat: 24, lng: 181 }, { lat: -91, lng: 0 },
    { lat: NaN, lng: 120 }, { lat: '24.1', lng: 120.6 }, { lat: Infinity, lng: 0 }].forEach((v) => {
    assert.equal(cleanLoc(v), null, JSON.stringify(v));
  });
});

test('distanceMeters 算兩個位置相距幾公尺', () => {
  const a = { lat: 24, lng: 120 };
  assert.equal(distanceMeters(a, a), 0);
  // 緯度差 0.001 度約 111 公尺；在北緯 24 度，經度差 0.001 度約 102 公尺。
  assert.ok(Math.abs(distanceMeters(a, { lat: 24.001, lng: 120 }) - 111.2) < 1);
  assert.ok(Math.abs(distanceMeters(a, { lat: 24, lng: 120.001 }) - 101.6) < 1);
  assert.equal(distanceMeters(a, { lat: 24.001, lng: 120.001 }), distanceMeters({ lat: 24.001, lng: 120.001 }, a));
});

test('setLineLoc 在指定的行記下位置，不改動原本的清單', () => {
  const before = promoCart();
  const after = setLineLoc(before, 'p:c', { lat: 24.1234567, lng: 120.7654321, acc: 12.4, at: 99 });
  assert.deepEqual(after.lines[1].loc, { lat: 24.123457, lng: 120.765432, acc: 12 });
  assert.equal(after.lines[0].loc, undefined);
  assert.equal(before.lines[1].loc, undefined);
});

test('setLineLoc 沒有位置可記時，清單維持原樣', () => {
  const cart = setLineLoc(promoCart(), 'p:a', HERE);
  assert.deepEqual(setLineLoc(cart, 'p:a', null), cart);
  assert.deepEqual(setLineLoc(cart, 'p:a', { lat: 999, lng: 0 }).lines[0].loc, HERE);
});

test('buildSale 記下位置：品項用自己加入當下的，沒有的用結帳當下的', () => {
  const cart = setLineLoc(promoCart(), 'p:a', HERE);
  const sale = buildSale({ id: 's10', cart, payMethod: '轉帳', paid: null, time: Date.now(), seq: 1, loc: Object.assign({ at: 5 }, THERE) });
  assert.deepEqual(sale.loc, THERE);
  assert.deepEqual(sale.items.map(it => it.loc), [HERE, THERE]);
});

test('buildSale 結帳當下沒有位置時，交易用最後一個有位置的品項', () => {
  let cart = setLineLoc(promoCart(), 'p:a', HERE);
  cart = setLineLoc(addProduct(cart, POUCH), 'p:b', THERE);
  const sale = buildSale({ id: 's11', cart, payMethod: '轉帳', paid: null, time: Date.now(), seq: 1 });
  assert.deepEqual(sale.loc, THERE);
  assert.deepEqual(sale.items.map(it => it.loc), [HERE, THERE, THERE]);
});

test('buildSale 清單上的位置資料壞掉時當成沒有', () => {
  const cart = promoCart();
  cart.lines[0].loc = { lat: 'x', lng: 1 };
  const sale = buildSale({ id: 's12', cart, payMethod: '轉帳', paid: null, time: Date.now(), seq: 1 });
  assert.equal(sale.loc, null);
  assert.deepEqual(sale.items.map(it => it.loc), [null, null]);
});

test('stockChanges 合併同商品並略過自訂品項', () => {
  const items = [
    { productId: 'a', qty: 2 }, { productId: null, qty: 1 }, { productId: 'b', qty: 1 }, { productId: 'a', qty: 3 }
  ];
  assert.deepEqual(stockChanges(items, -1), [{ productId: 'a', delta: -5 }, { productId: 'b', delta: -1 }]);
  assert.deepEqual(stockChanges(items, 1), [{ productId: 'a', delta: 5 }, { productId: 'b', delta: 1 }]);
});

// ---------- 商品 ----------

test('validateProduct 整理欄位並通過', () => {
  const r = validateProduct({ name: ' 帆布提袋 ', price: '350', barcode: ' 4710000000001 ', category: ' 提袋 ', stock: '' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { barcode: '4710000000001', name: '帆布提袋', price: 350, category: '提袋', stock: null });
});

test('validateProduct 把條碼裡的全形數字轉成半形（才刷得到）', () => {
  assert.equal(validateProduct({ name: '袋', price: '10', barcode: '４７１０' }).value.barcode, '4710');
});

test('validateProduct 品名空白、售價不是數字時兩欄都報錯', () => {
  const r = validateProduct({ name: '', price: 'x' });
  assert.equal(r.ok, false);
  assert.equal(typeof r.errors.name, 'string');
  assert.equal(typeof r.errors.price, 'string');
  assert.ok(r.errors.name.length > 0 && r.errors.price.length > 0);
});

test('validateProduct 售價可為 0，庫存可為整數（含負數）', () => {
  assert.equal(validateProduct({ name: '贈品', price: '0', stock: '5' }).value.stock, 5);
  assert.equal(validateProduct({ name: '贈品', price: '0', stock: '-2' }).value.stock, -2);
  assert.equal(validateProduct({ name: '贈品', price: '0' }).value.price, 0);
});

test('validateProduct 庫存不是整數時報錯', () => {
  assert.equal(validateProduct({ name: '袋', price: '10', stock: '1.5' }).ok, false);
  assert.equal(typeof validateProduct({ name: '袋', price: '10', stock: 'abc' }).errors.stock, 'string');
});

test('findDuplicateBarcode 找出別的商品用了同一條碼', () => {
  assert.equal(findDuplicateBarcode(ALL, '4710000000001', null), TOTE);
  assert.equal(findDuplicateBarcode(ALL, '4710000000001', 'a'), null);
  assert.equal(findDuplicateBarcode(ALL, '9999', null), null);
});

test('findDuplicateBarcode 空條碼不算重複', () => {
  assert.equal(findDuplicateBarcode(ALL, '', null), null);
});

test('searchProducts 比對品名、條碼、分類，不分大小寫', () => {
  const names = (list) => list.map(p => p.name).sort();
  assert.deepEqual(names(searchProducts(ALL, '袋', '')), ['Gift Box', '束口收納袋', '帆布提袋'].sort());
  assert.deepEqual(names(searchProducts(ALL, 'gift', '')), ['Gift Box']);
  assert.deepEqual(names(searchProducts(ALL, '0002', '')), ['束口收納袋']);
  assert.deepEqual(names(searchProducts(ALL, '', '餐桌')), ['木質杯墊']);
  assert.deepEqual(names(searchProducts(ALL, '提袋', '餐桌')), []);
  assert.equal(searchProducts(ALL, '', '').length, 4);
});

test('searchProducts 依品名排序', () => {
  const list = [{ id: '1', name: 'Charlie', barcode: '', category: '' }, { id: '2', name: 'alpha', barcode: '', category: '' }, { id: '3', name: 'Bravo', barcode: '', category: '' }];
  assert.deepEqual(searchProducts(list, '', '').map(p => p.name), ['alpha', 'Bravo', 'Charlie']);
});

test('categoriesOf 列出不重複、非空白的分類', () => {
  const list = ALL.concat([{ id: 'e', name: '吊牌', barcode: '', category: '', price: 10, stock: null }, { id: 'f', name: '雨傘', barcode: '', category: '提袋', price: 99, stock: null }]);
  assert.deepEqual(categoriesOf(list).slice().sort(), ['提袋', '收納', '袋類配件', '餐桌'].sort());
});

// ---------- 內部條碼 ----------

test('ean13CheckDigit 算出正確檢查碼', () => {
  assert.equal(ean13CheckDigit('400638133393'), 1);
  assert.equal(ean13CheckDigit('200000000001'), 5);
});

test('makeInternalBarcode 產生 20 開頭的 13 碼', () => {
  assert.equal(makeInternalBarcode(1), '2000000000015');
  assert.equal(makeInternalBarcode(123), '2000000001234');
});

// ---------- 多台共用：單號的裝置代號、店內條碼的裝置編號 ----------

test('saleNo：連結後單號在流水號前面多一個裝置代號；沒有代號時和以前一樣', () => {
  assert.equal(saleNo('2026-12-29', 1, 'A'), '20261229-A0001');
  assert.equal(saleNo('2026-12-29', 12, 'AB'), '20261229-AB0012');
  assert.equal(saleNo('2026-12-29', 7, ''), '20261229-0007');
  assert.equal(saleNo('2026-12-29', 7, undefined), '20261229-0007');
});

test('makeInternalBarcode：把裝置編號放進條碼，兩台不會產生同一個；沒連結時和以前一樣', () => {
  const body = '200300000001';
  assert.equal(makeInternalBarcode(1, 3), body + ean13CheckDigit(body));
  assert.equal(makeInternalBarcode(1, 3).length, 13);
  assert.notEqual(makeInternalBarcode(1, 3), makeInternalBarcode(1, 4));
  assert.equal(makeInternalBarcode(1, 0), '2000000000015');
  assert.equal(makeInternalBarcode(1), '2000000000015');
  assert.equal(makeInternalBarcode(123), '2000000001234');
  assert.equal(makeInternalBarcode(5, 123).slice(0, 4), '2023', '裝置編號超過兩位數時取後兩位');
  assert.equal(makeInternalBarcode(5, 123).length, 13);
});

// ---------- 條碼對照與重複條碼（多台合併後可能出現） ----------

test('indexByBarcode：條碼對到商品；沒有條碼的不列入', async () => {
  const { indexByBarcode } = await import('../js/core.js');
  const a = { id: 'a', barcode: '111', name: 'A', updatedAt: 5 };
  const b = { id: 'b', barcode: '', name: 'B', updatedAt: 5 };
  const map = indexByBarcode([a, b]);
  assert.deepEqual(Object.keys(map), ['111']);
  assert.equal(map['111'], a);
});

test('indexByBarcode：兩個商品同一個條碼時，用比較晚修改的；一樣晚就用排在前面的', async () => {
  const { indexByBarcode } = await import('../js/core.js');
  const older = { id: 'x1', barcode: '999', name: '舊', updatedAt: 100 };
  const newer = { id: 'x2', barcode: '999', name: '新', updatedAt: 200 };
  assert.equal(indexByBarcode([older, newer])['999'], newer);
  assert.equal(indexByBarcode([newer, older])['999'], newer);
  const tie = { id: 'x3', barcode: '999', name: '同時', updatedAt: 200 };
  assert.equal(indexByBarcode([newer, tie])['999'], newer);
  // 沒有修改時間的當成最舊
  assert.equal(indexByBarcode([{ id: 'n', barcode: '999', name: '沒時間' }, older])['999'], older);
});

test('indexByBarcode：條碼剛好是 constructor、__proto__ 這類字也照常對照', async () => {
  const { indexByBarcode } = await import('../js/core.js');
  const c = { id: 'c', barcode: 'constructor', name: 'C', updatedAt: 1 };
  const p = { id: 'p', barcode: '__proto__', name: 'P', updatedAt: 1 };
  const map = indexByBarcode([c, p]);
  assert.equal(Object.prototype.hasOwnProperty.call(map, 'constructor'), true);
  assert.equal(map.constructor, c);
  assert.equal(Object.prototype.hasOwnProperty.call(map, '__proto__'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(indexByBarcode([]), 'constructor'), false);
});

test('duplicateBarcodes：列出被兩個以上商品共用的條碼，各組裡比較晚修改的排前面', async () => {
  const { duplicateBarcodes } = await import('../js/core.js');
  const list = [
    { id: 'a', barcode: '111', name: 'A', updatedAt: 1 },
    { id: 'b', barcode: '222', name: 'B', updatedAt: 1 },
    { id: 'c', barcode: '222', name: 'C', updatedAt: 9 },
    { id: 'd', barcode: '', name: 'D', updatedAt: 1 },
    { id: 'e', barcode: '', name: 'E', updatedAt: 1 }
  ];
  const dups = duplicateBarcodes(list);
  assert.equal(dups.length, 1);
  assert.equal(dups[0].barcode, '222');
  assert.deepEqual(dups[0].products.map((p) => p.id), ['c', 'b']);
  assert.deepEqual(duplicateBarcodes(list.slice(0, 2)), []);
  assert.deepEqual(duplicateBarcodes([]), []);
});

// ---------- 「選商品」自訂排列 ----------

const P = (id, name) => ({ id: id, name: name, price: 10 });

test('isStarred：只有 star 剛好是 true 才算常用款', () => {
  assert.equal(isStarred({ id: 'a', star: true }), true);
  [{ id: 'a' }, { id: 'a', star: false }, { id: 'a', star: 1 }, { id: 'a', star: 'true' }, { id: 'a', star: null }, null, undefined].forEach((p) => {
    assert.equal(isStarred(p), false, JSON.stringify(p));
  });
});

test('starFirst：有星號的排前面，兩邊各自維持原本的先後；不改動傳進來的陣列', () => {
  const list = [{ id: 'a' }, { id: 'b', star: true }, { id: 'c' }, { id: 'd', star: true }, { id: 'e', star: 'yes' }, { id: 'f', star: false }];
  assert.deepEqual(starFirst(list).map(p => p.id), ['b', 'd', 'a', 'c', 'e', 'f']);
  assert.deepEqual(list.map(p => p.id), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(starFirst([]), []);
  assert.deepEqual(starFirst([{ id: 'a' }, { id: 'b' }]).map(p => p.id), ['a', 'b'], '都沒有星號：順序不變');
  assert.deepEqual(starFirst([{ id: 'a', star: true }, { id: 'b', star: true }]).map(p => p.id), ['a', 'b'], '都有星號：順序不變');
});

test('orderProducts：沒有自訂順序時照品名，和 searchProducts 一樣', () => {
  const list = [P('b', '乙'), P('a', '甲'), P('c', '丙')];
  const want = searchProducts(list, '', '').map(p => p.id);
  assert.deepEqual(orderProducts(list, []).map(p => p.id), want);
  assert.deepEqual(orderProducts(list, null).map(p => p.id), want);
  assert.deepEqual(orderProducts(list, 'abc').map(p => p.id), want);
  assert.deepEqual(list.map(p => p.id), ['b', 'a', 'c'], '不改動傳入的陣列');
});

test('orderProducts：清單裡的照清單順序排前面，其餘照品名排後面', () => {
  const list = [P('a', '甲'), P('b', '乙'), P('c', '丙'), P('d', '丁')];
  const rest = searchProducts([P('a', '甲'), P('d', '丁')], '', '').map(p => p.id);
  assert.deepEqual(orderProducts(list, ['c', 'b']).map(p => p.id), ['c', 'b'].concat(rest));
  // 超過 10 個也一樣（舊版瀏覽器的排序在超過 10 個時不保證順序穩定）
  const many = [];
  for (let n = 0; n < 30; n++) many.push(P('p' + n, '品' + String(n).padStart(2, '0')));
  const order = many.map(p => p.id).reverse();
  assert.deepEqual(orderProducts(many, order).map(p => p.id), order);
});

test('orderProducts：清單裡有已刪除的、重複的、不是字串的編號都略過', () => {
  const list = [P('a', '甲'), P('b', '乙')];
  assert.deepEqual(orderProducts(list, ['x', 'b', 7, 'b', 'a', null]).map(p => p.id), ['b', 'a']);
  // 重複的編號以第一次出現的位置為準
  assert.deepEqual(orderProducts(list, ['b', 'a', 'b']).map(p => p.id), ['b', 'a']);
  // 編號剛好和物件內建的名字一樣也不會出錯
  const odd = [P('constructor', '甲'), P('toString', '乙'), P('a', '丙')];
  assert.deepEqual(orderProducts(odd, ['a']).map(p => p.id)[0], 'a');
  assert.deepEqual(orderProducts(odd, ['toString', 'a', 'constructor']).map(p => p.id), ['toString', 'a', 'constructor']);
});

test('mergeOrder：畫面上的新順序在前，沒列出來的接在後面、先後不變', () => {
  assert.deepEqual(mergeOrder(['c', 'a', 'b'], ['a', 'b', 'c', 'd', 'e']), ['c', 'a', 'b', 'd', 'e']);
  assert.deepEqual(mergeOrder(['b', 'a'], ['a', 'b']), ['b', 'a']);
  assert.deepEqual(mergeOrder([], ['a']), ['a']);
});

test('cashierCart：拿掉自訂品項；手動改過的單價回到牌價，商品已經不在的改價行也拿掉；其他照舊', () => {
  const p = (id, price) => ({ id, name: id, barcode: '', category: '', price });
  let c = emptyCart();
  for (const one of [p('a', 100), p('b', 200), p('gone', 300), p('gone2', 50)]) c = addProduct(c, one, 2);
  c = addCustomItem(c, '客製', 500, 'c:1');
  const key = (id) => c.lines.find((l) => l.productId === id).key;
  c = setPrice(setPrice(c, key('b'), 1), key('gone'), 1);
  const before = JSON.stringify(c);
  const out = cashierCart(c, [p('a', 100), p('b', 200)]);
  assert.deepEqual(out.lines.map((l) => [l.productId, l.price, l.qty, l.fixed]), [['a', 100, 2, undefined], ['b', 200, 2, undefined], ['gone2', 50, 2, undefined]]);
  assert.equal(JSON.stringify(c), before, '不改到原本的清單');
});

test('madeBy：單號裡的代號是不是這一台', () => {
  assert.deepEqual(['20261229-B0001', '20261229-AB0001', '20261229-B10001', '20261229-0001', undefined].map((no) => madeBy({ no: no }, 'B')), [true, false, true, false, false]);
  assert.equal(madeBy({ no: '20261229-0001' }, ''), true, '沒有代號（沒連結過）');
});
