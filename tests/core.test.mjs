// 這些日期測試要在「當地時間不等於 UTC」的時區才抓得到用錯 UTC 的毛病。
process.env.TZ = 'Asia/Taipei';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAmount, formatMoney, dayKey, timeText, dateTimeText, saleNo, uid, PAY_METHODS,
  emptyCart, addProduct, addCustomItem, setQty, setPrice, removeLine, cartTotal,
  calcChange, buildSale, stockChanges, validateProduct, findDuplicateBarcode,
  searchProducts, categoriesOf, ean13CheckDigit, makeInternalBarcode, shiftDay, monthStart
} from '../js/core.js';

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
      { productId: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 300, qty: 2, subtotal: 600 },
      { productId: null, barcode: '', name: '客製禮盒', category: '', price: 1200, qty: 1, subtotal: 1200 }
    ],
    total: 1800,
    qty: 3,
    payMethod: '現金',
    paid: 2000,
    change: 200,
    voided: false,
    voidedAt: null
  });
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

test('buildSale 遇到不認得的付款方式記為「其他」', () => {
  const sale = buildSale({ id: 's5', cart: sampleCart(), payMethod: '比特幣', paid: null, time: Date.now(), seq: 1 });
  assert.equal(sale.payMethod, '其他');
  assert.deepEqual(PAY_METHODS, ['現金', '轉帳', '行動支付', '信用卡', '其他']);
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
