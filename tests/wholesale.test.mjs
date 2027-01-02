// 批發：公司的專案價、出貨與退貨、已結清、搜尋、多台同步、試算表「商品」分頁的專案價、封存。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, addCustomItem, setPrice, wholesalePrice, repriceCart, AREAS, vendorsByArea, findVendors, findWholesale, dateRange, rangeKind, stepRange, rangeText, monthDays, saleNet, wholesaleBill, vendorStock, isReturn, isOwed, isDay, stageOf } from '../js/core.js';
import { isSaleRecord, dailySummary, dailySummaryCsv, salesListCsv, salesDetailCsv, parseCsv } from '../js/csv.js';
import { saleDoc, settingDoc, laterSettle } from '../js/sync-core.js';
import { gs } from './mock-cloud.mjs';
import { doc180 } from './wholesale-180.mjs';
import { loadScript } from './gas-fake.mjs';

const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;
const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, vendorPrices: { v1: 200 }, createdAt: 1, updatedAt: 100 };
const CUP = { id: 'c', barcode: '', name: '隨行杯', category: '', price: 90, stock: null, createdAt: 3, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'all', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
const WS = { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-30' };

const fresh = () => openStore('pos-test', new IDBFactory());
async function device(no) {
  const store = await fresh();
  store.setSync({ no: no, code: 'AB'.charAt(no - 1) });
  return store;
}
const pushed = async (store) => {
  const entries = await store.listDirty(1000);
  const docs = (await store.buildDocs(entries)).docs;
  await store.clearDirty(entries);
  return JSON.parse(JSON.stringify(docs));
};
const ship = (store, time, qty) => store.createSale({ cart: addProduct(emptyCart(), Object.assign({}, TOTE, { price: 200 }), qty || 3), time: time || T, wholesale: WS, promo: B2G1, markedIds: {} });
const saleOf = async (store, id) => (await store.getAllSales()).find((s) => s.id === id);
const stockOf = async (store, id) => (await store.getAllProducts()).find((p) => p.id === id).stock;
// 出貨兩種商品：提袋 3 個 $200、杯子 2 個 $90，合計 $780。
const MUG = Object.assign({}, CUP, { stock: 10 });
async function shipTwo(store) {
  await store.putProducts([TOTE, MUG]);
  const cart = addProduct(addProduct(emptyCart(), Object.assign({}, TOTE, { price: 200 }), 3), MUG, 2);
  return store.createSale({ cart, time: T, wholesale: WS });
}
// 退貨：提袋 2 個 $200、杯子 1 個 $90，合計 $490。
const giveBack = (store, time) => store.createSale({
  cart: addProduct(addProduct(emptyCart(), Object.assign({}, TOTE, { price: 200 }), 2), MUG), time, wholesale: Object.assign({ isReturn: true }, WS)
});

// ---------- 價格 ----------

test('批發的單價：有這家公司的專案價就用，沒有就照牌價；專案價 0 元也算有設定', () => {
  assert.equal(wholesalePrice(TOTE, 'v1'), 200);
  assert.equal(wholesalePrice(TOTE, 'v2'), 350);
  assert.equal(wholesalePrice(TOTE, ''), 350);
  assert.equal(wholesalePrice(Object.assign({}, CUP, { vendorPrices: { v1: 0 } }), 'v1'), 0);
});

test('切換公司：清單照新價格；手動改過單價的與自訂品項不動', () => {
  let cart = addProduct(addProduct(emptyCart(), TOTE), CUP);
  cart = addCustomItem(setPrice(cart, 'p:c', 77), '客製', 500, 'c:1');
  const next = repriceCart(cart, [TOTE, Object.assign({}, CUP, { vendorPrices: { v1: 60 } })], (p) => wholesalePrice(p, 'v1'));
  assert.deepEqual(next.lines.map((l) => l.price), [200, 77, 500]);
});

// ---------- 出貨、退貨、已結清 ----------

test('出貨：記下公司與出貨日、狀態未結清、不套優惠、照扣庫存', async () => {
  const store = await fresh();
  await store.putProduct(TOTE);
  const sale = await ship(store);
  assert.deepEqual(sale.wholesale, WS);
  assert.deepEqual(sale.settle, { paidAt: null, at: T, log: [] });
  assert.deepEqual([sale.total, sale.discount, sale.paid, sale.payMethod], [600, 0, 0, '批發']);
  assert.ok(isOwed(sale) && isSaleRecord(sale));
  assert.equal((await store.getAllProducts())[0].stock, 2);
  assert.deepEqual(dailySummary([sale]), [], '每日只算零售');
});

test('退貨：自己是一張單，數量和金額記成負的；加回庫存；作廢就還原；都不算進每日營業額', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [2, 8]);
  const back = await giveBack(store, T + DAY);
  assert.deepEqual(back.wholesale, WS);
  assert.deepEqual([back.total, back.subtotal, back.discount, back.qty, back.paid, back.payMethod], [-490, -490, 0, -3, 0, '批發']);
  assert.deepEqual(back.items.map((it) => [it.name, it.price, it.qty, it.subtotal]), [['帆布提袋', 200, -2, -400], ['隨行杯', 90, -1, -90]]);
  assert.deepEqual([isReturn(sale), isReturn(back), isOwed(back), isSaleRecord(back)], [false, true, true, true]);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [4, 9]);
  assert.deepEqual([saleNet(sale), saleNet(back)], [{ total: 780, qty: 5 }, { total: -490, qty: -3 }]);
  assert.deepEqual(dailySummary(await store.getAllSales()), []);
  await store.voidSale(back.id, T + DAY + 1);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [2, 8]);
});

test('對方少付的差額：自訂品項按「退貨」，從未結清的總額扣掉，不會動到庫存', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  const less = await store.createSale({ cart: addCustomItem(emptyCart(), '少收', 80), time: T + 1, wholesale: Object.assign({ isReturn: true }, WS) });
  assert.ok(isSaleRecord(less));
  assert.equal(findWholesale([sale, less], '', 'owed').owed, 700);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [2, 8]);
});

test('出貨、退貨：沒選公司、日期不對都不收，也不會動到庫存', async () => {
  const store = await fresh();
  await store.putProduct(TOTE);
  const cart = addProduct(emptyCart(), TOTE);
  for (const kind of [{}, { isReturn: true }]) {
    await assert.rejects(store.createSale({ cart, time: T, wholesale: Object.assign({}, WS, kind, { vendorId: '' }) }), /請先選公司/);
    await assert.rejects(store.createSale({ cart, time: T, wholesale: Object.assign({}, WS, kind, { shipDay: '2026-02-30' }) }), /日期/);
  }
  assert.equal((await store.getAllProducts())[0].stock, 5);
  assert.equal(isDay('2026-02-28'), true);
});

test('已結清：出貨、退貨都能按，記下時間；再按一次不會改掉時間；改回未結清就重新算；作廢的、零售的不能按', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  const back = await giveBack(store, T + 1);
  for (const [one, total] of [[sale, 780], [back, -490]]) {
    const done = await store.settleSale(one.id, 'paid', T + 5000);
    assert.deepEqual([done.settle.paidAt, wholesaleBill(done).paid, wholesaleBill(done).left, isOwed(done)], [T + 5000, total, 0, false]);
    assert.deepEqual((await store.settleSale(one.id, 'paid', T + 9000)).settle, done.settle, '已經是已結清，什麼都不改');
    const undone = await store.settleSale(one.id, 'todo', T + 9999);
    assert.deepEqual([undone.settle.paidAt, wholesaleBill(undone).paid, wholesaleBill(undone).left, isOwed(undone)], [null, 0, total, true]);
    assert.deepEqual(undone.settle.log, [], '和剛出貨的時候一樣，反覆勾也不會愈記愈長');
    assert.ok(isSaleRecord(done) && isSaleRecord(undone));
    assert.equal((await store.settleSale(one.id, 'paid', T + 12000)).settle.paidAt, T + 12000);
  }
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [4, 9], '結清不會動到庫存');
  await store.voidSale(sale.id, T + 20000);
  await assert.rejects(store.settleSale(sale.id, 'todo', T + 30000), /作廢/);
  const retail = await store.createSale({ cart: addProduct(emptyCart(), CUP), payMethod: '轉帳', time: T });
  assert.equal(retail.wholesale, undefined);
  await assert.rejects(store.settleSale(retail.id, 'paid', T), /批發/);
});

test('出貨、退貨的時候就勾「已結清」：那張單直接是已結清，時間就是當下；0 元的單也可以', async () => {
  const store = await device(1);
  const now = Object.assign({ stage: 'paid' }, WS);
  const sale = await store.createSale({ cart: addProduct(emptyCart(), TOTE), time: T, wholesale: now });
  const back = await store.createSale({ cart: addProduct(emptyCart(), TOTE), time: T + 1, wholesale: Object.assign({ isReturn: true }, now) });
  const free = await store.createSale({ cart: addProduct(emptyCart(), Object.assign({}, TOTE, { price: 0 })), time: T + 2, wholesale: now });
  assert.deepEqual([sale, back, free].map((s) => [s.settle.paidAt, wholesaleBill(s).paid, wholesaleBill(s).left, isSaleRecord(s)]), [[T, 350, 0, true], [T + 1, -350, 0, true], [T + 2, 0, 0, true]]);
  assert.deepEqual(sale.wholesale, WS, '「已結清」只記在收款紀錄裡');
  const other = await device(2);
  await other.applyRemote(await pushed(store));
  assert.deepEqual((await other.getAllSales()).map((s) => s.settle.paidAt).sort(), [T, T + 1, T + 2]);
});

test('請款中：還是未結清、金額和經過都不變；可以和待請款、已結清互換；出貨時就能選；不認得的狀態不存', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  const asking = await store.settleSale(sale.id, 'asking', T + 10);
  assert.deepEqual([asking.settle, stageOf(asking), isOwed(asking), wholesaleBill(asking).left, isSaleRecord(asking)],
    [{ paidAt: null, at: T + 10, log: [], asking: true }, 'asking', true, sale.total, true]);
  assert.match(saleDoc(asking).s, / 請款中 \$/);
  const paid = await store.settleSale(sale.id, 'paid', T + 20, 'asking');
  assert.deepEqual([stageOf(paid), paid.settle.paidAt, 'asking' in paid.settle], ['paid', T + 20, false]);
  // 畫面上還是舊的狀態時，不會把別台的結清蓋掉；看得到已結清、自己要改回來的可以。
  await assert.rejects(store.settleSale(sale.id, 'asking', T + 30, 'todo'), /結清/);
  const again = await store.settleSale(sale.id, 'asking', T + 30, 'paid');
  assert.deepEqual([stageOf(again), again.settle.paidAt, again.settle.log], ['asking', null, []]);
  assert.deepEqual((await store.settleSale(sale.id, 'todo', T + 40)).settle, { paidAt: null, at: T + 40, log: [] }, '和以前的未結清一模一樣');
  await assert.rejects(store.settleSale(sale.id, 'nope', T + 50));
  const now = await store.createSale({ cart: addProduct(emptyCart(), TOTE, 1), time: T + 60, wholesale: Object.assign({ stage: 'asking' }, WS) });
  assert.equal(stageOf(now), 'asking');
  // 退貨沒有請款中；1.14.0 已經存成請款中的當成未結清，照樣可以改成已結清。
  const back = await giveBack(store, T + 70);
  await assert.rejects(store.settleSale(back.id, 'asking', T + 80));
  const old = JSON.parse(JSON.stringify(saleDoc(Object.assign({}, back, { settle: { paidAt: null, at: T + 90, log: [], asking: true } }))));
  await store.applyRemote([old]);
  const got = await saleOf(store, back.id);
  assert.deepEqual([got.settle.asking, stageOf(got), isOwed(got)], [true, 'todo', true]);
  assert.equal(stageOf(await store.settleSale(back.id, 'paid', T + 100, 'todo')), 'paid');
});

test('雲端紀錄的摘要：寫出貨還是退貨、哪一家公司、結清了沒有；負的金額把減號寫在最前面', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  const back = await giveBack(store, T + 1);
  const text = (s) => saleDoc(s).s.replace(/^\S+ /, '');
  assert.deepEqual([text(sale), text(back)], ['$780 出貨 阿明商行 待請款 $780', '-$490 退貨 阿明商行 未結清 -$490']);
  assert.equal(text(await store.settleSale(back.id, 'paid', T + 2)), '-$490 退貨 阿明商行 已結清');
  assert.equal(doc180(sale, 300, [1, 0], false, T + 3).s.replace(/^\S+ /, ''), '$780 出貨 阿明商行 單裡退貨 $200 待請款 $280');
});

// ---------- 1.8.0 的收款視窗記下來的單 ----------

test('1.8.0 記的單（單裡退貨、只收一部分、差額不收）照樣算得對；「已結清」收完剩下的，改回未結清就回到原本還差的', async () => {
  const store = await device(1);
  const sale = await shipTwo(store);
  const old = async (...args) => { await store.applyRemote([doc180(await saleOf(store, sale.id), ...args)]); return saleOf(store, sale.id); };
  const some = await old(300, [2, 0], false, T + 1000);      // 退 2 個提袋，先收 300
  assert.deepEqual(wholesaleBill(some), { back: [2, 0], backQty: 2, backTotal: 400, due: 380, paid: 300, left: 80, waived: 0 });
  assert.equal(await stockOf(store, 'a'), 4, '單裡退的也加回庫存');
  const net = saleNet(some);
  assert.deepEqual([net.total, net.qty, findWholesale([some], '', 'owed').owed], [380, 3, 80]);
  const done = await store.settleSale(sale.id, 'paid', T + 2000);
  assert.deepEqual([done.settle.paidAt, wholesaleBill(done).paid, wholesaleBill(done).left], [T + 2000, 380, 0]);
  const undone = await store.settleSale(sale.id, 'todo', T + 3000);
  assert.deepEqual([undone.settle.paidAt, wholesaleBill(undone).paid, wholesaleBill(undone).left], [null, 300, 80], '之前先收的還在');
  assert.deepEqual(undone.settle.log, some.settle.log);
  const waived = await old(300, [2, 0], true, T + 4000);
  assert.deepEqual([wholesaleBill(waived).waived, wholesaleBill(waived).left, saleNet(waived).total], [80, 0, 300], '不收的差額不算');
  assert.equal(wholesaleBill(await store.settleSale(sale.id, 'todo', T + 5000)).left, 80);
  // 作廢：還沒退的那些才加回來，不會多加。
  await store.voidSale(sale.id, T + 6000);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [5, 10]);
});

test('1.8.0 結清之後又在單裡退貨的：改回未結清，收的錢不會變成比應收多', async () => {
  const store = await device(1);
  const sale = await shipTwo(store);
  for (const [paid, back, at] of [[300, null, 1000], [780, null, 2000], [90, [3, 1], 3000]]) {
    await store.applyRemote([doc180(await saleOf(store, sale.id), paid, back, false, T + at)]);
  }
  const undone = await store.settleSale(sale.id, 'todo', T + 4000);
  assert.deepEqual([undone.settle.paidAt, wholesaleBill(undone).due, wholesaleBill(undone).paid, isSaleRecord(undone)], [null, 90, 90, true]);
});

// ---------- 別台傳來的、匯出、搜尋 ----------

test('別台傳來的批發紀錄不完整或對不起來就不收', () => {
  const sale = { id: 's', no: 's', time: T, day: '2026-12-29', total: 400, items: [{ productId: 'a', name: '提袋', price: 200, qty: 2, subtotal: 400 }], voided: false, voidedAt: null, wholesale: WS };
  const ok = (settleNow) => isSaleRecord(Object.assign({}, sale, { settle: settleNow }));
  const one = (paid, back) => ({ paidAt: null, at: T, log: [{ at: T, paid, back }] });
  assert.equal(ok(one(200, [{ n: 0, q: 1 }])), true);
  [{ paidAt: null, at: T }, { paidAt: 'x', at: T, log: [] }, { paidAt: null, at: T, log: [null] }, one('1', []), one(0, [{ n: 1, q: 1 }]), one(0, [{ n: 0, q: 3 }]),
    one(0, [{ n: 0, q: -1 }]), one(0, [{ n: '0', q: 1 }]), one(201, [{ n: 0, q: 1 }]), one(-1, [])].forEach((bad) => assert.equal(ok(bad), false, JSON.stringify(bad)));

  // 退貨單：整張都是負的。
  const line = { productId: 'a', name: '提袋', price: 200, qty: -2, subtotal: -400 };
  const back = Object.assign({}, sale, { total: -400, subtotal: -400, qty: -2, items: [line], settle: one(-400, []) });
  const okBack = (patch) => isSaleRecord(Object.assign({}, back, patch));
  assert.equal(okBack({}), true);
  [{ settle: one(-401, []) }, { settle: one(1, []) }, { settle: one(0, [{ n: 0, q: -1 }]) }, { settle: one(0, [{ n: 0, q: 1 }]) }, { qty: 2 }, { qty: undefined }, { subtotal: 400 }, { total: 400 },
    { items: [line, Object.assign({}, line, { qty: 1, subtotal: 200 })] }, { wholesale: undefined, settle: undefined }].forEach((bad) => assert.equal(okBack(bad), false, JSON.stringify(bad)));
});

const table = (csv) => { const [head, ...rows] = parseCsv(csv); return rows.map((row) => Object.fromEntries(head.map((title, n) => [title, row[n]]))); };

test('交易 CSV：批發多寫公司、單別、日期、結清時間；退貨的數量和金額是負的；每日彙總只算零售', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  await store.settleSale(sale.id, 'paid', T + 60000);
  const back = await giveBack(store, T + 1);
  await store.createSale({ cart: addProduct(emptyCart(), CUP), payMethod: '轉帳', time: T + 2 });
  const sales = await store.getAllSales();
  const list = table(salesListCsv(sales));
  const pick = (row) => ['件數', '合計', '實收', '公司', '單別', '出貨/退貨日', '結清時間'].map((k) => row[k]);
  assert.deepEqual(list.map(pick), [
    ['5', '780', '780', '阿明商行', '出貨', '2026-12-30', '2026-12-29 10:01:00'],
    ['-3', '-490', '0', '阿明商行', '退貨', '2026-12-30', ''],
    ['1', '90', '90', '', '', '', '']
  ]);
  assert.deepEqual([list[0]['退貨金額'], list[0]['少收']], [undefined, undefined], '用不到的欄位不列');
  const detail = table(salesDetailCsv(sales));
  assert.deepEqual(detail.map((row) => [row['數量'], row['小計'], row['折後小計'], row['退貨數量']]), [['3', '600', '600', undefined], ['2', '180', '180', undefined], ['-2', '-400', '-400', undefined], ['-1', '-90', '-90', undefined], ['1', '90', '90', undefined]]);
  const day = table(dailySummaryCsv(sales))[0];
  assert.deepEqual([day['交易筆數'], day['營業額'], day['批發'], day['轉帳']], ['1', '90', undefined, '90']);
  assert.deepEqual(table(dailySummaryCsv([back])), []);
});

test('交易 CSV：有 1.8.0 在單裡退貨、少收的才多那幾欄', async () => {
  const store = await device(1);
  const sale = await shipTwo(store);
  await store.applyRemote([doc180(sale, 500, [1, 0], true, T + 60000)]);
  const sales = await store.getAllSales();
  const row = table(salesListCsv(sales))[0];
  assert.deepEqual(['合計', '實收', '單別', '結清時間', '退貨金額', '少收'].map((k) => row[k]), ['780', '500', '出貨', '2026-12-29 10:01:00', '200', '80']);
  assert.deepEqual(table(salesDetailCsv(sales)).map((one) => one['退貨數量']), ['1', '0']);
});

test('公司名單的搜尋：名稱裡有打的字就算，不分大小寫，頭尾空白不算；沒打就是全部，順序不變', () => {
  const all = [{ id: '1', name: 'ABC 商行' }, { id: '2', name: '阿明商行' }, { id: '3', name: '大同行' }];
  const ids = (query) => findVendors(all, query).map((v) => v.id);
  assert.deepEqual([ids(''), ids('  '), ids(' abc '), ids('商行'), ids('乙')], [['1', '2', '3'], ['1', '2', '3'], ['1'], ['1', '2'], []]);
});

test('公司照地區分組：22 個縣市由北到南，沒選的「未分類」在最後；沒有公司的地區不列，同一個地區裡順序不變', () => {
  const all = [['1', '台中市'], ['2', ''], ['3', '台北市'], ['4', '台中市'], ['5', '金門縣'], ['6', '基隆市']].map(([id, area]) => ({ id, name: id, area }));
  assert.deepEqual(vendorsByArea(all).map((g) => [g.area, g.name, g.list.map((v) => v.id).join('')]),
    [['基隆市', '基隆市', '6'], ['台北市', '台北市', '3'], ['台中市', '台中市', '14'], ['金門縣', '金門縣', '5'], ['', '未分類', '2']]);
  assert.deepEqual(vendorsByArea([]), []);
  assert.deepEqual([AREAS.length, new Set(AREAS).size], [22, 22]);
});

test('搜尋公司、只看未結清；未結清的總額是出貨減掉退貨，不含作廢的；日期新的在前', () => {
  const make = (id, name, shipDay, total, paidAt, voided) => ({ id, time: T, total, qty: total < 0 ? -1 : 1, items: [], voided: !!voided, wholesale: { vendorId: id, vendorName: name, shipDay }, settle: { paidAt, at: T, log: [] } });
  const all = [make('1', '阿明商行', '2026-12-01', 100, null), make('2', 'ABC 行', '2026-12-03', 200, null), make('3', '阿明商行', '2026-12-02', 400, T), make('4', '阿明商行', '2026-12-04', 800, null, true),
    make('5', 'ABC 行', '2026-12-05', -50, null), make('6', 'ABC 行', '2026-12-06', -70, T), { id: 'r', total: 9 }];
  assert.deepEqual(findWholesale(all, '', 'all').list.map((s) => s.id), ['6', '5', '4', '2', '3', '1']);
  const { owed, back, count } = findWholesale(all, '', 'all');
  assert.deepEqual([owed, back, count], [250, -50, 3], 'back 是其中退貨的部分');
  assert.deepEqual(findWholesale(all, '阿明', 'owed').list.map((s) => s.id), ['1']);
  assert.deepEqual(findWholesale(all, 'abc', 'all').list.map((s) => s.id), ['6', '5', '2']);
  assert.deepEqual(findWholesale(all, '', 'paid').list.map((s) => s.id), ['6', '3']);
  all[1].settle.asking = true;
  const ids = (filter) => findWholesale(all, '', filter).list.map((s) => s.id);
  assert.deepEqual([ids('owed'), ids('todo'), ids('asking')], [['5', '2', '1'], ['1'], ['2']], '作廢的都不列；待請款、請款中只有出貨');
  assert.equal(findWholesale(all.slice(4), '', 'owed').owed, -50, '只剩退貨就是負的');
  const between = (from, to, filter) => findWholesale(all, '', filter || 'all', { from, to }).list.map((s) => s.id);
  assert.deepEqual([between('2026-12-02', '2026-12-04'), between('2026-12-05', ''), between('', '2026-12-01'), between('', ''), between('2026-12-02', '2026-12-04', 'owed')],
    [['4', '2', '3'], ['6', '5'], ['1'], ['6', '5', '4', '2', '3', '1'], ['2']], '頭尾兩天都算');
  assert.equal(findWholesale(all, '', 'all', { from: '2026-12-02', to: '2026-12-31' }).owed, 150, '總額只算列出來的');
});

test('紀錄的日期按鈕：今天、昨天、本月（算到月底）、上個月；前後一天、前後一個月；跨年、閏年', () => {
  const now = '2027-01-01';
  const on = (kind) => { const r = dateRange(kind, now); return [r.from, r.to]; };
  assert.deepEqual(['all', 'today', 'yesterday', 'month', 'last'].map(on), [['', ''], ['2027-01-01', '2027-01-01'], ['2026-12-31', '2026-12-31'], ['2027-01-01', '2027-01-31'], ['2026-12-01', '2026-12-31']]);
  const step = (from, to, dir) => { const r = stepRange({ from, to }, dir); return r && [r.from, r.to]; };
  assert.deepEqual([step('2027-01-01', '2027-01-01', -1), step('2027-01-01', '2027-01-31', -1), step('2027-01-01', '2027-01-31', 1), step('2028-01-01', '2028-01-31', 1), step('2027-01-02', '2027-01-05', 1), step('', '', 1)],
    [['2026-12-31', '2026-12-31'], ['2026-12-01', '2026-12-31'], ['2027-02-01', '2027-02-28'], ['2028-02-01', '2028-02-29'], null, null]);
  const kinds = ['today', 'yesterday', 'month', 'last'];
  assert.deepEqual([rangeKind(dateRange('yesterday', now), now, kinds), rangeKind(dateRange('last', now), now, kinds), rangeKind({ from: '2026-12-30', to: '2026-12-30' }, now, kinds)], ['yesterday', 'last', '']);
});

test('紀錄的日期寫給人看：一天寫星期、整個月寫月份、一段寫幾天；不是今年的才寫年；月曆從星期日排', () => {
  const text = (from, to) => rangeText({ from, to }, '2027-01-02');
  assert.deepEqual([text('2027-01-02', '2027-01-02'), text('2026-12-31', '2026-12-31'), text('2026-12-01', '2026-12-31'), text('2027-01-03', '2027-01-05'), text('2026-12-10', '2026-12-16'), text('2026-12-30', '2027-01-02')],
    ['1 月 2 日 週六', '2026 年 12 月 31 日 週四', '2026 年 12 月', '1 月 3 日 – 1 月 5 日，3 天', '2026 年 12 月 10 日 – 12 月 16 日，7 天', '2026 年 12 月 30 日 – 2027 年 1 月 2 日，4 天']);
  const cells = monthDays('2027-02-01');
  assert.deepEqual([cells.length, cells[0], cells[1], cells[cells.length - 1]], [29, '', '2027-02-01', '2027-02-28']);
});

// ---------- 多台 ----------

test('兩台：公司名單、退貨單、已結清會同步；一台按已結清、另一台作廢，不管先後兩件事都留得住', async () => {
  const a = await device(1);
  const b = await device(2);
  await a.saveVendor({ id: 'v1', name: '阿明商行' }, T);
  const sale = await shipTwo(a);
  const back = await giveBack(a, T + 1);
  const first = await pushed(a);
  first.forEach((d) => assert.equal(gs.isDocShape(d), true, '小程式收得下：' + d.k));
  await b.applyRemote(first);
  assert.deepEqual(await b.getVendors(), [{ id: 'v1', name: '阿明商行', area: '' }]);
  assert.deepEqual([isOwed(await saleOf(b, sale.id)), isOwed(await saleOf(b, back.id))], [true, true]);
  assert.deepEqual([await stockOf(b, 'a'), await stockOf(b, 'c')], [4, 9]);

  for (const one of [sale, back]) {
    await a.settleSale(one.id, 'paid', T + 5000);
    await b.voidSale(one.id, T + 3000);
  }
  const fromA = await pushed(a);
  const fromB = await pushed(b);
  await a.applyRemote(fromB);
  await b.applyRemote(fromA);
  const c = await device(1);
  await c.applyRemote(first.concat(fromA, fromB));
  const d = await device(1);
  await d.applyRemote(fromB.concat(fromA, first));
  for (const store of [a, b, c, d]) {
    for (const one of [sale, back]) {
      const got = await saleOf(store, one.id);
      assert.deepEqual([got.voided, got.voidedAt, got.settle.paidAt], [true, T + 3000, T + 5000]);
    }
    assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [5, 10], '兩張都作廢，庫存回到原本的');
  }
});

test('結清狀態以比較晚改的為準；這台時鐘比較慢也蓋得過去', async () => {
  const a = await device(1);
  const b = await device(2);
  const sale = await ship(a);
  await b.applyRemote(await pushed(a));
  await a.settleSale(sale.id, 'paid', T + 90000);
  await b.applyRemote(await pushed(a));
  await b.settleSale(sale.id, 'todo', T + 10);          // b 的時鐘慢
  await a.applyRemote(await pushed(b));
  assert.equal((await saleOf(a, sale.id)).settle.paidAt, null);
  assert.ok(saleDoc(await saleOf(a, sale.id)).a > T + 90000);
});

test('兩台各自改了同一張單的收款紀錄：以比較晚存的那一次為準，兩台的帳和庫存都一樣；剛好同一時間也選到同一份', async () => {
  const a = await device(1);
  const b = await device(2);
  const sale = await shipTwo(a);
  const first = await pushed(a);
  await b.applyRemote(first);
  assert.equal(await stockOf(b, 'a'), 2);
  const fromA = [doc180(sale, 0, [3, 0], false, T + 5000)];
  const fromB = [doc180(sale, 380, [1, 1], false, T + 6000)];
  await a.applyRemote(fromA.concat(fromB));
  await b.applyRemote(fromB.concat(fromA));
  const late = await device(1);
  await late.applyRemote(first.concat(fromB, fromA));
  for (const store of [a, b, late]) {
    assert.deepEqual(wholesaleBill(await saleOf(store, sale.id)).back, [1, 1]);
    assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [3, 9]);
  }
  const x = { paidAt: null, at: 5, log: [{ at: 5, paid: 1, back: [] }] };
  const y = { paidAt: null, at: 5, log: [{ at: 5, paid: 2, back: [] }] };
  const paid = { paidAt: 5, at: 5, log: [] };
  assert.notEqual(laterSettle(x, y), laterSettle(y, x));
  assert.deepEqual([laterSettle(x, x), laterSettle(paid, x), laterSettle(x, paid)], [false, true, false]);
});

test('盤點之前的退貨不會再加一次，之後的才加：退貨單、1.8.0 在單裡退的都一樣，重複收到也不會多加', async () => {
  const a = await device(1);
  const b = await device(2);
  const sale = await shipTwo(a);
  await b.applyRemote(await pushed(a));
  const early = [doc180(sale, 0, [1, 0], false, T + 1000)];
  await a.applyRemote(early);
  await giveBack(a, T + 1500);                       // 退 2 個提袋
  await b.applyRemote(early.concat(await pushed(a)));
  assert.deepEqual([await stockOf(a, 'a'), await stockOf(b, 'a')], [5, 5]);
  const counted = Object.assign({}, (await b.getAllProducts()).find((p) => p.id === 'a'), { stock: 100, updatedAt: T + 2000 });
  await b.putProduct(counted);                       // b 盤點：現在有 100 個（退回來的已經在裡面）
  await a.applyRemote(await pushed(b));
  assert.equal(await stockOf(a, 'a'), 100);
  const late = [doc180(await saleOf(a, sale.id), 0, [3, 0], false, T + 3000)];
  await a.applyRemote(late);
  await giveBack(a, T + 3500);
  assert.equal(await stockOf(a, 'a'), 104);
  const docs = late.concat(await pushed(a));
  await b.applyRemote(docs);
  assert.equal(await stockOf(b, 'a'), 104);
  await b.applyRemote(docs);
  assert.equal(await stockOf(b, 'a'), 104);
});

test('這台的商品還沒有盤點紀錄時收到退貨：庫存數字留著，不會變成不管庫存', async () => {
  const a = await device(1);
  const sale = await shipTwo(a);
  await giveBack(a, T + 1000);
  const docs = (await pushed(a)).filter((d) => d.k === 'sale').concat([doc180(sale, 0, [1, 0], false, T + 1000)]);
  const b = await fresh();
  await b.putProducts([TOTE, MUG]);
  b.setSync({ no: 2, code: 'B' });
  await b.applyRemote(docs);
  assert.deepEqual([await stockOf(b, 'a'), await stockOf(b, 'c')], [5, 10]);
});

test('刪掉的公司：各台的名單都拿掉，比較舊的名單回來也不會復活；「取代這台」會清掉名單', async () => {
  const a = await device(1);
  const b = await device(2);
  await a.saveVendor({ id: 'v1', name: '阿明商行' }, T);
  const old = await pushed(a);
  await b.applyRemote(old);
  await a.saveVendor({ id: 'v1', name: '阿明商行', gone: true }, T + 1);
  await b.applyRemote(await pushed(a));
  await b.applyRemote(old);
  assert.deepEqual(await b.getVendors(), []);
  await b.saveVendor({ id: 'v2', name: '乙' }, T);
  await b.clearShared();
  assert.deepEqual(await b.getVendors(), []);
});

test('公司的地區：跟著公司同步到各台，小程式照收；改成不選就沒有了；看不懂的地區當成沒選', async () => {
  const a = await device(1);
  const b = await device(2);
  await a.saveVendor({ id: 'v1', name: '阿明商行', area: '台中市' }, T);
  await a.saveVendor({ id: 'v2', name: '大同行' }, T);
  const docs = await pushed(a);
  docs.forEach((d) => assert.equal(gs.isDocShape(d), true));
  assert.deepEqual(docs.map((d) => d.s).sort(), ['公司 大同行', '公司 阿明商行（台中市）']);
  const areas = async (store) => (await store.getVendors()).map((v) => v.name + '＝' + v.area);
  await b.applyRemote(docs);
  assert.deepEqual(await areas(b), ['大同行＝', '阿明商行＝台中市']);
  await b.saveVendor({ id: 'v1', name: '阿明商行', area: '' }, T + 1);
  await a.applyRemote(await pushed(b));
  assert.deepEqual(await areas(a), ['大同行＝', '阿明商行＝']);
  await a.applyRemote([settingDoc('vendor:v2', { name: '大同行', area: '月球' }, T + 2)]);
  assert.deepEqual(await areas(a), ['大同行＝', '阿明商行＝']);
  await assert.rejects(a.saveVendor({ id: 'v2', name: '大同行', area: '月球' }, T + 3), /公司資料不正確/);
});

test('沒連結時建的公司，連結後會補傳', async () => {
  const a = await fresh();
  await a.saveVendor({ id: 'v1', name: '阿明商行' }, T);
  a.setSync({ no: 1, code: 'A' });
  await a.prepareForSync(T + 10);
  assert.ok((await pushed(a)).some((d) => d.i === 'vendor:v1' && d.v.value.name === '阿明商行'));
});

// ---------- 封存 ----------

test('封存：很久以前還沒結清的出貨、退貨都留著；已結清的、作廢的照常移出', () => {
  const floor = T + 1e9;
  const a = gs.newArchiver(floor);
  const sale = (id, paidAt, at, voidedAt, sign) => saleDoc({ id, no: id, time: T, day: '2026-12-29', total: sign || 1, qty: sign || 1, items: [{ productId: 'a', price: 1, qty: sign || 1 }], voided: !!voidedAt, voidedAt: voidedAt || null, wholesale: WS, settle: { paidAt, at, log: [] } });
  const docs = [
    sale('owed', null, T),
    sale('paid', null, T), sale('paid', T + 5, T + 5), sale('paid', null, T),
    sale('undo', T + 5, T + 5), sale('undo', null, T + 6),
    sale('void', null, T, T + 7),
    sale('back-owed', null, T, null, -1), sale('back-paid', T + 5, T + 5, null, -1), sale('back-void', null, T, T + 7, -1)
  ];
  const rows = docs.map((d, n) => gs.docToRow(n + 1, 't', 'A', d).map(String));
  rows.forEach(a.scan);
  a.settle();
  assert.deepEqual([...new Set(rows.filter(a.keeps).map((r) => r[4]))], ['owed', 'undo', 'back-owed']);
});

// ---------- 試算表的「商品」分頁 ----------

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const SHEET = '商品';
const SEND = '商品表：把修改送到各台｜';
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name });
const vendorDoc = (id, name, at, gone) => ({ k: 'setting', i: 'vendor:' + id, a: at || 100, v: { value: gone ? { name, gone } : { name, area: '台中市' } }, s: name });
const promoDoc = (p) => ({ k: 'promo', i: p.id, a: p.updatedAt, v: p, s: p.name });
const sync = (g, docs) => {
  const out = g.post({ v: 2, op: 'sync', device: D1, since: 0, docs: docs, limit: 1 }).json;
  assert.equal(out.ok, true);
};
function ready(docs) {
  const g = loadScript();
  g.api.setup();
  g.post({ v: 2, op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' });
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  sync(g, docs);
  g.api.productsRefresh();
  return g;
}
// 整張表的內容（空的格子是空字串）。
const plain = (g) => { const s = g.sheets[SHEET]; return s.getRange(1, 1, s.getLastRow(), s.maxCols).getValues(); };
const heads = (g) => plain(g)[0].map((v) => String(v).trim());
// 某個標題在第幾格（從 0 起）；找不到就讓測試失敗，不會改到別的格子。
const at = (g, title) => {
  const n = heads(g).findIndex((one) => one === title || (title === '原本的內容' && one.indexOf(title) === 0));
  assert.ok(n >= 0, '表上沒有「' + title + '」這一欄：' + heads(g).join('、'));
  return n;
};
// 公司欄：「牌價」和「常用」中間的那幾欄 { 標題: 第幾格（從 0 起） }。
const columns = (g) => {
  const out = {};
  heads(g).slice(at(g, '牌價') + 1, at(g, '常用')).forEach((head, n) => { out[head] = at(g, '牌價') + 1 + n; });
  return out;
};
const rowOf = (g, id) => { const col = at(g, '編號'); return g.sheets[SHEET].cells.find((r, n) => n > 0 && r && r[col] === id); };
const put = (g, id, title, value) => { rowOf(g, id)[at(g, title)] = value; };
const prices = (g, id) => {
  const cols = columns(g);
  const row = rowOf(g, id);
  return Object.keys(cols).map((head) => { const v = row[cols[head]]; return head + '=' + (v === undefined ? '' : v); }).join(' ');
};
const lastDoc = (g) => gs.rowToDoc(g.sheets.log.cells.slice(-1)[0].map(String));
const lastAlert = (g) => g.ui.alerts[g.ui.alerts.length - 1];
const noProblem = (g) => assert.equal(g.sheets['問題紀錄'], undefined, JSON.stringify(g.ui.errors));
const send = (g) => { g.ui.answers.push(true); g.api.productsSend(); };
const START = [productDoc(TOTE), productDoc(CUP)];
const VENDORS = [vendorDoc('v1', '阿明商行'), vendorDoc('v2', '大同行')];
// 分頁的樣子：公司欄在「牌價」右邊；勾選格、下拉選單、隱藏欄、格式都在對的欄。rows：有幾列（商品＋擁有人新打的）。
function assertShape(g, companies, rows, names, label) {
  const sheet = g.sheets[SHEET];
  const n = companies.length;
  const list = Math.max(names.length, 1);
  const note = label || '';
  assert.deepEqual(heads(g).slice(0, 8 + n), ['品名', '條碼', '分類', '牌價', ...companies, '常用', '優惠', '刪除', '編號'], note);
  assert.deepEqual(heads(g).slice(10 + n).filter((v) => v !== ''), names, note);
  assert.equal(sheet.maxCols, 10 + n + list, note + '：欄數剛好');
  const spots = (col) => Array.from({ length: rows + 50 }, (x, k) => (k + 2) + ',' + col);
  assert.deepEqual(Object.keys(sheet.checkboxes).sort(), spots(5 + n).concat(spots(7 + n)).sort(), note + '：勾選格');
  assert.deepEqual(Object.keys(sheet.validations).sort(), names.length > 0 ? spots(6 + n).sort() : [], note + '：下拉選單');
  Object.values(sheet.validations).forEach((rule) => assert.deepEqual(rule, { list: { sheet: SHEET, row: 1, col: 11 + n, rows: 1, cols: names.length }, dropdown: true, allowInvalid: false }, note));
  assert.deepEqual(Object.keys(sheet.hiddenCols).map(Number).sort((x, y) => x - y), Array.from({ length: 3 + list }, (x, k) => 8 + n + k), note + '：隱藏的欄');
  const format = (row, col) => sheet.getRange(row, col).getNumberFormat();
  const last = 1 + rows + 50;
  assert.deepEqual([2, last].flatMap((row) => [1, 2, 3, 4, 6 + n, 8 + n, 9 + n].map((col) => format(row, col))), [2, last].flatMap(() => ['@', '@', '@', '#,##0', '@', '@', '@']), note + '：格式');
  companies.forEach((name, k) => assert.deepEqual([1, 2, last].map((row) => format(row, 5 + k)), ['@', '#,##0', '#,##0'], note + '：' + name + '的格式'));
  [5 + n, 7 + n].forEach((col) => assert.notEqual(format(2, col), '@', note + '：勾選格的欄不能是純文字'));
}

test('商品分頁：沒有公司就和以前一樣；在 App 新增公司之後，「牌價」右邊自己多出那家公司的一欄', () => {
  const g = ready(START.concat([promoDoc(B2G1)]));
  assertShape(g, [], 2, ['買二送一']);
  sync(g, VENDORS);
  assertShape(g, ['大同行', '阿明商行'], 2, ['買二送一']);
  assert.equal(prices(g, 'a'), '大同行= 阿明商行=200');
  assert.equal(prices(g, 'c'), '大同行= 阿明商行=');
  noProblem(g);
  g.api.productsSend();
  assert.match(lastAlert(g), /沒有要送的修改/);
  // 之後再加一家：接在現有的公司右邊，原本的欄不搬位置。
  sync(g, [vendorDoc('v3', '乙商店')]);
  assertShape(g, ['大同行', '阿明商行', '乙商店'], 2, ['買二送一']);
  // 重新整理畫出來的，和自己跟上的一模一樣。
  const before = plain(g);
  g.api.productsRefresh();
  assertShape(g, ['大同行', '阿明商行', '乙商店'], 2, ['買二送一']);
  assert.deepEqual(plain(g), before);
  noProblem(g);
});

test('商品分頁：刪掉一家公司只拿掉它那一欄；一家都不剩時，表和沒有公司的時候一模一樣', () => {
  const never = ready(START.concat([promoDoc(B2G1)]));
  const g = ready(START.concat([promoDoc(B2G1)], VENDORS));
  sync(g, [vendorDoc('v2', '大同行', 300, true)]);
  assertShape(g, ['阿明商行'], 2, ['買二送一']);
  assert.equal(prices(g, 'a'), '阿明商行=200');
  sync(g, [vendorDoc('v1', '阿明商行', 300, true)]);
  assertShape(g, [], 2, ['買二送一']);
  assert.deepEqual(plain(g), plain(never));
  noProblem(g);
  // 用「重新整理」拿掉也一樣。
  const h = ready(START.concat([promoDoc(B2G1)], VENDORS));
  h.lock.wait = 9000;                       // 這一次沒有自動跟上
  sync(h, [vendorDoc('v1', '阿明商行', 300, true), vendorDoc('v2', '大同行', 300, true)]);
  h.lock.wait = 0;
  assertShape(h, ['大同行', '阿明商行'], 2, ['買二送一']);
  h.api.productsRefresh();
  assertShape(h, [], 2, ['買二送一']);
  assert.deepEqual(plain(h), plain(never));
});

test('商品分頁：改專案價、清掉專案價、新商品帶專案價，送出後各台收到；別家公司的價錢不動', () => {
  const g = ready(START.concat(VENDORS));
  put(g, 'a', '大同行', '1,80');
  send(g);
  assert.match(g.ui.alerts.slice(-2)[0], /「大同行」專案價 （沒有） → \$180/);
  assert.deepEqual(lastDoc(g).v.vendorPrices, { v1: 200, v2: 180 });
  put(g, 'a', '阿明商行', '');
  send(g);
  assert.match(g.ui.alerts.slice(-2)[0], /「阿明商行」專案價 \$200 → （沒有）/);
  assert.deepEqual(lastDoc(g).v.vendorPrices, { v2: 180 });
  put(g, 'a', '大同行', '');
  send(g);
  assert.equal('vendorPrices' in lastDoc(g).v, false);
  const line = g.sheets[SHEET].cells[3];
  line[0] = '新杯墊'; line[3] = 50; line[at(g, '阿明商行')] = 30;
  send(g);
  assert.deepEqual([lastDoc(g).v.name, lastDoc(g).v.price, lastDoc(g).v.vendorPrices], ['新杯墊', 50, { v1: 30 }]);
  assert.equal(prices(g, lastDoc(g).i), '大同行= 阿明商行=30');
  assertShape(g, ['大同行', '阿明商行'], 3, []);
  noProblem(g);
});

test('商品分頁：兩家公司的欄被拖曳對調，價錢跟著標題走；之後加公司、重新整理都照拖曳過的順序', () => {
  const g = ready(START.concat(VENDORS));
  const cols = columns(g);
  g.sheets[SHEET].cells.forEach((r) => { const t = r[cols['大同行']]; r[cols['大同行']] = r[cols['阿明商行']]; r[cols['阿明商行']] = t; });
  g.api.productsSend();
  assert.match(lastAlert(g), /沒有要送的修改/);
  sync(g, [vendorDoc('v3', '乙商店'), productDoc(Object.assign({}, TOTE, { vendorPrices: { v1: 199, v2: 150 }, updatedAt: 200 }))]);
  assert.equal(prices(g, 'a'), '阿明商行=199 大同行=150 乙商店=');
  g.api.productsRefresh();
  assert.equal(prices(g, 'a'), '阿明商行=199 大同行=150 乙商店=');
  noProblem(g);
});

test('商品分頁：公司的名稱和標題同名、像公式、像數字，都認得', () => {
  const g = ready(START.concat([vendorDoc('v1', '常用'), vendorDoc('v2', '=1+1'), vendorDoc('v4', '0012')]));
  assert.deepEqual(heads(g).slice(3, 10), ['牌價', '0012', '=1+1', '常用', '常用', '優惠', '刪除']);
  assert.equal(rowOf(g, 'a')[6], 200);
  g.api.productsSend();
  assert.match(lastAlert(g), /沒有要送的修改/);
  sync(g, [productDoc(Object.assign({}, TOTE, { vendorPrices: { v1: 1, v2: 2, v4: 4 }, updatedAt: 200 }))]);
  assert.deepEqual(rowOf(g, 'a').slice(3, 8), [350, 4, 2, 1, false]);
  noProblem(g);
});

test('自動跟上：公司增減、改名、優惠換名單的時候，擁有人還沒送出的修改一格都不會少', () => {
  const g = ready(START.concat([promoDoc(B2G1)], VENDORS));
  put(g, 'a', '牌價', 360); put(g, 'a', '大同行', 111); put(g, 'a', '常用', true); put(g, 'a', '優惠', '買二送一');
  put(g, 'c', '刪除', true);
  const line = g.sheets[SHEET].cells[3];                  // 預留的空白列
  line[0] = '新杯墊'; line[3] = 50; line[at(g, '阿明商行')] = 30;
  sync(g, [vendorDoc('v3', '乙商店')]);
  assertShape(g, ['大同行', '阿明商行', '乙商店'], 3, ['買二送一']);
  assert.equal(prices(g, 'a'), '大同行=111 阿明商行=200 乙商店=');
  sync(g, [promoDoc(Object.assign({}, B2G1, { id: 'p2', name: '另一個' }))]);
  sync(g, [vendorDoc('v1', '阿明貿易', 300), vendorDoc('v3', '乙商店', 300, true)]);
  assertShape(g, ['大同行', '阿明貿易'], 3, ['另一個', '買二送一']);
  sync(g, [productDoc(Object.assign({}, TOTE, { vendorPrices: { v1: 199, v2: 150 }, updatedAt: 200 })), productDoc({ id: 'n', name: '別台新增', price: 10, vendorPrices: { v1: 5 }, updatedAt: 400, createdAt: 400 })]);
  assert.equal(prices(g, 'a'), '大同行=111 阿明貿易=199');
  assert.equal(prices(g, 'n'), '大同行= 阿明貿易=5');
  noProblem(g);
  send(g);
  const asked = g.ui.alerts.slice(-2)[0];
  assert.match(asked, /帆布提袋：牌價 \$350 → \$360、設成常用、優惠 （沒有） → 買二送一、「大同行」專案價 \$150 → \$111/);
  assert.match(lastAlert(g), /修改 1 個、新增 1 個、刪除 1 個/);
  const docs = g.sheets.log.cells.slice(-3).map((r) => gs.rowToDoc(r.map(String)));
  const tote = docs.find((d) => d.i === 'a').v;
  assert.deepEqual([tote.price, tote.star, tote.promoId, tote.vendorPrices], [360, true, 'p1', { v1: 199, v2: 111 }]);
  assert.equal(docs.find((d) => d.i === 'c').d, 1);
  const made = docs.find((d) => d.v && d.v.name === '新杯墊').v;
  assert.deepEqual([made.price, made.vendorPrices], [50, { v1: 30 }]);
  assertShape(g, ['大同行', '阿明貿易'], 3, ['另一個', '買二送一']);
});

test('自動跟上做到一半出錯：不會變成「擁有人把價錢刪掉」，下一次同步就補成和沒出錯一樣', () => {
  const change = [vendorDoc('v3', '乙商店'), vendorDoc('v2', '大同行', 300, true), vendorDoc('v1', '阿明貿易', 300), promoDoc(Object.assign({}, B2G1, { id: 'p2', name: '另一個' })),
    productDoc(Object.assign({}, TOTE, { vendorPrices: { v1: 199, v3: 150 }, updatedAt: 200 }))];
  const begin = () => {
    const g = ready(START.concat([promoDoc(B2G1)], VENDORS));
    put(g, 'c', '牌價', 95);                 // 擁有人還沒送出的
    return g;
  };
  const good = begin();
  sync(good, change);
  assertShape(good, ['阿明貿易', '乙商店'], 2, ['另一個', '買二送一']);
  let crashed = 0;
  ['deleteColumns', 'insertColumnsAfter', 'setValues'].forEach((step) => {
    for (let nth = 1; nth <= 5; nth++) {
      const g = begin();
      const label = step + ' 第 ' + nth + ' 次';
      g.failAt(step + ':' + SHEET, nth);
      sync(g, change);
      if (g.sheets['問題紀錄'] === undefined) continue;      // 沒有做到這麼多次
      crashed += 1;
      // 這時候按「把修改送到各台」：只看得到擁有人自己改的那一格（先不送）。
      g.ui.answers.push(false);
      g.api.productsSend();
      const asked = lastAlert(g).split('\n').filter((one) => one.indexOf('・') === 0);
      assert.deepEqual(asked, ['・隨行杯：牌價 $90 → $95'], label + '：' + lastAlert(g));
      sync(g, [{ k: 'setting', i: 'other', a: 400, v: { value: 1 }, s: '' }]);      // 下一次同步（內容和商品無關）
      assertShape(g, ['阿明貿易', '乙商店'], 2, ['另一個', '買二送一'], label);
      assert.deepEqual(plain(g), plain(good), label);
    }
  });
  assert.ok(crashed >= 5, '真的有出錯的次數：' + crashed);
});

test('商品分頁：專案價填錯、標題認不得、標題被清掉，都整批不送，也不自動跟上', () => {
  const g = ready(START.concat(VENDORS));
  const before = g.sheets.log.cells.length;
  put(g, 'a', '大同行', '八十');
  g.api.productsSend();
  assert.match(lastAlert(g), /「大同行」的專案價請填 0 到 9,999,999 的整數，或留空/);
  put(g, 'a', '大同行', 80);
  const col = at(g, '大同行');
  ['新公司', ''].forEach((title) => {
    g.sheets[SHEET].cells[0][col] = title;
    g.api.productsSend();
    assert.match(lastAlert(g), title ? /認不得的標題「新公司」。要新增這家公司，請按「商品表 → 新增公司」，名稱填一樣的；/ : /有一欄沒有標題。請把公司的名稱補回去，或按「商品表 → 重新整理」/);
    assert.match(lastAlert(g), /沒有送出任何東西，表上的修改還在。$/);
  });
  assert.equal(g.sheets.log.cells.length, before);
  const held = plain(g);
  sync(g, [productDoc(Object.assign({}, CUP, { price: 95, updatedAt: 500 }))]);
  assert.deepEqual(plain(g), held, '認不得的時候整張表不動');
  assert.match(JSON.stringify(g.sheets['問題紀錄'].cells), /有一欄沒有標題/);
});

test('商品分頁：表上有認不得的欄時，「重新整理」先問過才拿掉', () => {
  const g = ready(START.concat(VENDORS));
  const sheet = g.sheets[SHEET];
  sheet.insertColumnsAfter(4, 1);
  sheet.cells[0][4] = '備註';
  sheet.cells[1][4] = '自己記的';
  const before = plain(g);
  g.ui.answers.push(false);
  g.api.productsRefresh();
  assert.match(lastAlert(g), /認不得的標題「備註」/);
  assert.deepEqual(plain(g), before, '回答「否」就不動');
  g.ui.answers.push(true);
  g.api.productsRefresh();
  assertShape(g, ['大同行', '阿明商行'], 2, []);
  assert.equal(prices(g, 'a'), '大同行= 阿明商行=200');
});

// 從試算表的選單新增公司。name：在詢問視窗填的名稱；不給就是按取消。
const addVendor = (g, name) => { g.ui.answers.push(name); g.api.productsAddVendor(); };

test('試算表的「新增公司」：填名稱就好；各台收到的和在 App 新增的一樣，「牌價」右邊馬上多出它那一欄，還沒送出的修改留著', async () => {
  const g = ready(START.concat([promoDoc(B2G1)], VENDORS));
  put(g, 'c', '阿明商行', 70);
  const before = g.sheets.log.cells.length;
  addVendor(g, '  乙\n商店 ');
  assert.match(g.ui.prompts[0], /^商品表：新增公司｜請填公司的名稱（最多 20 個字）/);
  assert.match(lastAlert(g), /^商品表：新增公司｜已新增「乙 商店」/);
  assert.equal(g.sheets.log.cells.length, before + 1);
  assertShape(g, ['大同行', '阿明商行', '乙 商店'], 2, ['買二送一']);
  assert.equal(prices(g, 'c'), '大同行= 阿明商行=70 乙 商店=');
  assert.equal(g.book.active, g.sheets[SHEET]);
  const store = await device(1);
  await store.applyRemote([lastDoc(g)]);
  const [added] = await store.getVendors();
  assert.equal(added.name, '乙 商店');
  put(g, 'a', '乙 商店', 150);
  send(g);
  assert.match(lastAlert(g), /已經送出：修改 2 個/);
  assertShape(g, ['大同行', '阿明商行', '乙 商店'], 2, ['買二送一']);
  assert.equal(prices(g, 'a'), '大同行= 阿明商行=200 乙 商店=150');
  const sent = g.sheets.log.cells.slice(-2).map((row) => gs.rowToDoc(row.map(String)).v.vendorPrices);
  assert.ok(sent.some((own) => own[added.id] === 150), JSON.stringify(sent));
  noProblem(g);
});

test('試算表的「新增公司」：取消、沒填、太長、已經有這家、正在同步、還沒 setup，都不會動到任何東西', () => {
  const g = ready(START.concat(VENDORS));
  const before = [plain(g), g.sheets.log.cells.length];
  const alerts = g.ui.alerts.length;
  addVendor(g, undefined);
  assert.equal(g.ui.alerts.length, alerts, '取消就安靜結束');
  [['  \n ', /沒有填公司的名稱/], ['一二三四五六七八九十一二三四五六七八九十一', /最多 20 個字，現在是 21 個字/], [' 阿明商行', /已經有叫「阿明商行」的公司/]].forEach(([name, want]) => {
    addVendor(g, name);
    assert.match(lastAlert(g), want);
  });
  g.lock.busy = true;
  addVendor(g, '乙商店');
  g.lock.busy = false;
  assert.match(lastAlert(g), /沒有完成：有裝置正在同步，請過一分鐘再試一次。沒有新增公司/);
  assert.deepEqual([plain(g), g.sheets.log.cells.length], before);
  const empty = loadScript();
  empty.api.productsAddVendor();
  assert.match(lastAlert(empty), /還沒執行 setup/);
  assert.deepEqual(empty.ui.prompts, []);
});

test('試算表的「新增公司」：還沒有「商品」分頁也能新增，按「重新整理」就有它那一欄；那個分頁是自己的就先擋下來', () => {
  const g = ready(START);
  g.book.deleteSheet(g.sheets[SHEET]);
  addVendor(g, '乙商店');
  assert.match(lastAlert(g), /已新增「乙商店」.*按「商品表 → 重新整理」/s);
  assert.equal(g.sheets[SHEET], undefined);
  g.api.productsRefresh();
  assertShape(g, ['乙商店'], 2, []);
  g.sheets[SHEET].cells[0][0] = '我的筆記';
  const before = g.sheets.log.cells.length;
  g.api.productsAddVendor();
  assert.match(lastAlert(g), /已經有一個叫「商品」的分頁/);
  assert.equal(g.sheets.log.cells.length, before);
});

test('先在表上插一欄、打好公司的名稱和價錢：之後用選單或在 App 新增同名的公司，那一欄就是它的，價錢不用重打', () => {
  [(g) => addVendor(g, '乙商店'), (g) => sync(g, [vendorDoc('v3', '乙商店')])].forEach((add) => {
    const g = ready(START.concat(VENDORS));
    const sheet = g.sheets[SHEET];
    sheet.insertColumnsAfter(4, 1);
    sheet.cells[0][4] = '乙商店';
    sheet.cells[1][4] = 55;
    const id = sheet.cells[1][at(g, '編號')];
    // 這段時間別台改了商品：認不得那一欄，所以先不跟上，分頁的標籤變紅。
    sync(g, [productDoc(Object.assign({}, CUP, { price: 95, updatedAt: 500 }))]);
    assert.equal(sheet.getTabColor(), '#d93025');
    add(g);
    assertShape(g, ['乙商店', '大同行', '阿明商行'], 2, []);
    assert.equal(sheet.getTabColor() || '', '');
    assert.equal(rowOf(g, 'c')[at(g, '牌價')], 95);
    assert.match(prices(g, id), /^乙商店=55 /);
    send(g);
    assert.match(lastAlert(g), /已經送出：修改 1 個/);
    assertShape(g, ['乙商店', '大同行', '阿明商行'], 2, []);
    assert.match(prices(g, id), /^乙商店=55 /);
    assert.ok(Object.values(lastDoc(g).v.vendorPrices).includes(55));
  });
});

test('先在表上打好兩家新公司：一家一家新增，第一家新增完會講還差哪一家，兩家的價錢都不會不見', () => {
  const g = ready(START.concat(VENDORS));
  const sheet = g.sheets[SHEET];
  sheet.insertColumnsAfter(4, 2);
  sheet.cells[0].splice(4, 2, '乙商店', '丙商店');
  sheet.cells[1].splice(4, 2, 55, 66);
  const id = sheet.cells[1][at(g, '編號')];
  addVendor(g, '丙商店');
  assert.match(lastAlert(g), /已新增「丙商店」.*表還沒跟著改：牌價右邊有認不得的標題「乙商店」。要新增這家公司，請按「商品表 → 新增公司」/s);
  addVendor(g, '乙商店');
  assert.match(lastAlert(g), /已新增「乙商店」.*填好專案價之後/s);
  assertShape(g, ['乙商店', '丙商店', '大同行', '阿明商行'], 2, []);
  assert.match(prices(g, id), /^乙商店=55 丙商店=66 /);
  noProblem(g);
});

test('試算表的「新增公司」：新增了但表沒改成，講清楚；下一次同步就補上', () => {
  const g = ready(START.concat(VENDORS));
  const before = g.sheets.log.cells.length;
  put(g, 'c', '阿明商行', 70);
  g.failAt('insertColumnsAfter:' + SHEET, 1);
  addVendor(g, '乙商店');
  assert.match(lastAlert(g), /「乙商店」已經新增了.*按「商品表 → 重新整理」/s);
  assert.equal(g.sheets.log.cells.length, before + 1);
  sync(g, [productDoc(Object.assign({}, CUP, { price: 95, updatedAt: 500 }))]);
  assertShape(g, ['大同行', '阿明商行', '乙商店'], 2, []);
  assert.equal(prices(g, 'c'), '大同行= 阿明商行=70 乙商店=');
});

test('商品分頁：公司欄被整欄刪掉、或多插了一欄空白的，都不算修改；下一次跟上就變回來', () => {
  const g = ready(START.concat(VENDORS));
  const sheet = g.sheets[SHEET];
  sheet.deleteColumns(at(g, '阿明商行') + 1, 1);
  sheet.insertColumnsAfter(4, 1);
  g.api.productsSend();
  assert.match(lastAlert(g), /沒有要送的修改/);
  sync(g, [productDoc(Object.assign({}, CUP, { vendorPrices: { v1: 70 }, updatedAt: 500 }))]);
  assertShape(g, ['大同行', '阿明商行'], 2, []);
  assert.equal(prices(g, 'a'), '大同行= 阿明商行=200');
  assert.equal(prices(g, 'c'), '大同行= 阿明商行=70');
  noProblem(g);
});

test('商品分頁：一次改好幾個商品的專案價，一起送得出去；整欄往下挪一列也可以', () => {
  const g = ready(START.concat([productDoc(Object.assign({}, CUP, { id: 'd', name: '杯墊' }))], VENDORS));
  put(g, 'a', '阿明商行', 210); put(g, 'c', '阿明商行', 70); put(g, 'd', '阿明商行', 30);
  send(g);
  assert.match(lastAlert(g), /已經送出：修改 3 個/);
  assert.deepEqual(['a', 'c', 'd'].map((id) => prices(g, id)), ['大同行= 阿明商行=210', '大同行= 阿明商行=70', '大同行= 阿明商行=30']);
  // 原本填錯一列：第一個清掉、後面的往下挪。
  put(g, 'a', '大同行', 1); put(g, 'c', '大同行', 2);
  send(g);
  put(g, 'a', '大同行', ''); put(g, 'c', '大同行', 1); put(g, 'd', '大同行', 2);
  send(g);
  assert.match(lastAlert(g), /已經送出：修改 3 個/);
  noProblem(g);
});

test('商品分頁：只排序了某一家公司那一欄（價錢跑到別的商品去），送出會被擋下來', () => {
  const g = ready([productDoc(TOTE), productDoc(Object.assign({}, CUP, { vendorPrices: { v1: 70 } })), productDoc(Object.assign({}, CUP, { id: 'd', name: '杯墊', vendorPrices: { v1: 30 } }))].concat(VENDORS));
  const before = g.sheets.log.cells.length;
  put(g, 'a', '阿明商行', 30); put(g, 'c', '阿明商行', 200); put(g, 'd', '阿明商行', 70);
  g.api.productsSend();
  assert.match(lastAlert(g), /有 3 列的內容和別列原本的內容對調了/);
  assert.equal(g.sheets.log.cells.length, before);
});

// ---------- 「單價」改成「牌價」 ----------

const headOf = (g) => g.sheets[SHEET].cells[0][3];

test('以前畫的「商品」分頁標題還是「單價」：照樣認得，重新整理、送出、自動跟上之後都換成「牌價」', () => {
  const g = ready(START);
  assert.equal(headOf(g), '牌價');
  const old = () => { g.sheets[SHEET].cells[0][3] = '單價'; };

  old();
  put(g, 'a', '單價', 360);
  send(g);
  assert.match(g.ui.alerts.slice(-2)[0], /帆布提袋：牌價 \$350 → \$360/);
  assert.equal(lastDoc(g).v.price, 360);
  assert.equal(headOf(g), '牌價');

  old();
  sync(g, [productDoc(Object.assign({}, CUP, { price: 95, updatedAt: 500 }))]);
  assert.equal(rowOf(g, 'c')[3], 95, '別台改的價錢有跟上');
  assert.equal(headOf(g), '牌價');

  old();
  g.api.productsRefresh();
  assert.equal(headOf(g), '牌價');

  old();
  sync(g, VENDORS);
  assertShape(g, ['大同行', '阿明商行'], 2, []);
  noProblem(g);
});

// ---------- 各公司的店面庫存 ----------

test('店面庫存：同一家的出貨、退貨照品項加總；作廢的、別家的、零售的、自訂品項不算', async () => {
  const store = await fresh();
  await shipTwo(store);                       // 提袋 3、杯子 2
  await giveBack(store, T + DAY);             // 退提袋 2、杯子 1
  await ship(store, T + 2 * DAY, 4);          // 提袋 4
  const gone = await ship(store, T + 3 * DAY, 9);
  await store.voidSale(gone.id, T + 3 * DAY + 1);
  await store.createSale({ cart: addProduct(emptyCart(), TOTE, 7), time: T, wholesale: { vendorId: 'v2', vendorName: '大同行', shipDay: '2026-12-30' } });
  await store.createSale({ cart: addProduct(emptyCart(), TOTE, 1), time: T, payMethod: 'cash', paid: 350 });
  await store.createSale({ cart: addCustomItem(emptyCart(), '少付的差額', 50), time: T, wholesale: Object.assign({ isReturn: true }, WS) });
  const sales = await store.getAllSales();
  assert.deepEqual(vendorStock(sales, 'v1', [TOTE, MUG]), {
    rows: [{ id: 'a', name: '帆布提袋', out: 7, back: 2, left: 5 }, { id: 'c', name: '隨行杯', out: 2, back: 1, left: 1 }], out: 9, back: 3, left: 6, outMoney: 1580, backMoney: 490, lastShip: '2026-12-30', perMonth: null
  });
  assert.deepEqual(vendorStock(sales, 'v2', [TOTE]).rows, [{ id: 'a', name: '帆布提袋', out: 7, back: 0, left: 7 }]);
  assert.deepEqual(vendorStock(sales, 'v9', [TOTE]), { rows: [], out: 0, back: 0, left: 0, outMoney: 0, backMoney: 0, lastShip: '', perMonth: null });
});

test('店面庫存：1.8.0 在出貨單裡退的也算；商品改名用新的，刪掉了用單上的；退得比出貨多是負的', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  const old = Object.assign({}, sale, { settle: { paidAt: null, at: T + 5, log: [{ at: T + 5, paid: 0, back: [{ n: 0, q: 2 }] }] } });
  assert.deepEqual(vendorStock([old], 'v1', [Object.assign({}, TOTE, { name: '大提袋' })]).rows.map((r) => [r.name, r.out, r.back, r.left]),
    [['大提袋', 3, 2, 1], ['隨行杯', 2, 0, 2]]);
  const back = await giveBack(store, T + DAY);
  assert.deepEqual(vendorStock([back], 'v1', []).rows.map((r) => [r.name, r.left]), [['帆布提袋', -2], ['隨行杯', -1]]);
});

test('估計每月賣出：最後一次出貨之前出的，扣掉到那天為止退的；出貨不到 3 天、前後不到 28 天不估', async () => {
  const store = await fresh();
  let n = 0;
  const move = (day, qty, isReturn) => store.createSale({ cart: addProduct(emptyCart(), TOTE, qty), time: T + ++n, wholesale: { vendorId: 'v1', vendorName: '阿明商行', shipDay: day, isReturn } });
  const pace = async () => { const s = vendorStock(await store.getAllSales(), 'v1', [TOTE]); return [s.lastShip, s.perMonth && s.perMonth.qty]; };
  await move('2026-10-01', 20);
  await move('2026-10-21', 20);
  assert.deepEqual(await pace(), ['2026-10-21', null], '只出貨 2 天');
  await move('2026-10-28', 10);
  assert.deepEqual(await pace(), ['2026-10-28', null], '前後只有 27 天');
  await move('2026-10-28', 2, true);
  await move('2026-11-30', 30);
  assert.deepEqual(await pace(), ['2026-11-30', 24], '60 天賣了 20＋20＋10−2 ＝ 48 個');
  await move('2026-12-05', 9, true);
  assert.deepEqual(await pace(), ['2026-11-30', 24], '最後一次出貨之後才退的，是還沒估進去的那一批');
  await move('2026-11-01', 90, true);
  assert.deepEqual(await pace(), ['2026-11-30', 0], '退得比出貨多，不會是負的');
});

test('退貨率、每月賣出的金額照單上的單價：退一個貴的，金額的比例比件數高', async () => {
  const store = await fresh();
  let n = 0;
  const move = (day, tote, mug, isReturn) => {
    let cart = emptyCart();
    if (tote) cart = addProduct(cart, TOTE, tote);
    if (mug) cart = addProduct(cart, CUP, mug);
    return store.createSale({ cart, time: T + ++n, wholesale: { vendorId: 'v1', vendorName: '阿明商行', shipDay: day, isReturn } });
  };
  await move('2026-10-01', 2, 8);             // $700 ＋ $720
  await move('2026-10-16', 2, 0);             // $700
  await move('2026-10-20', 2, 0, true);       // −$700
  await move('2026-11-30', 0, 8);             // $720
  const s = vendorStock(await store.getAllSales(), 'v1', [TOTE, CUP]);
  assert.deepEqual([s.out, s.back, s.outMoney, s.backMoney], [20, 2, 2840, 700]);
  assert.deepEqual(s.perMonth, { qty: 5, money: 710 });
});
