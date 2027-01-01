// 批發：公司的專案價、出貨、收款狀態、搜尋、多台同步、試算表「商品」分頁的專案價、封存。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, addCustomItem, setPrice, wholesalePrice, repriceCart, findWholesale, wholesaleBill, isOwed, isDay } from '../js/core.js';
import { isSaleRecord, dailySummary, dailySummaryCsv, salesListCsv, salesDetailCsv, parseCsv } from '../js/csv.js';
import { saleDoc, laterSettle } from '../js/sync-core.js';
import { gs } from './mock-cloud.mjs';
import { loadScript } from './gas-fake.mjs';

const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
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
// 收款：back 是每個品項總共退了幾個（省略是都沒退），paid 是總共收了多少，waive 是差額不收了。
const settle = (store, sale, time, paid, back, waive) => store.settleSale(sale.id, { back: back || sale.items.map(() => 0), paid: paid, waive: !!waive }, time);
// 出貨兩種商品：提袋 3 個 $200、杯子 2 個 $90，合計 $780。
const MUG = Object.assign({}, CUP, { stock: 10 });
async function shipTwo(store) {
  await store.putProducts([TOTE, MUG]);
  const cart = addProduct(addProduct(emptyCart(), Object.assign({}, TOTE, { price: 200 }), 3), MUG, 2);
  return store.createSale({ cart, time: T, wholesale: WS });
}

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

// ---------- 出貨與收款 ----------

test('出貨：記下公司與出貨日、狀態未收、不套優惠、照扣庫存', async () => {
  const store = await fresh();
  await store.putProduct(TOTE);
  const sale = await ship(store);
  assert.deepEqual(sale.wholesale, WS);
  assert.deepEqual(sale.settle, { paidAt: null, at: T, log: [] });
  assert.deepEqual([sale.total, sale.discount, sale.paid, sale.payMethod], [600, 0, 0, '批發']);
  assert.ok(isOwed(sale) && isSaleRecord(sale));
  assert.equal((await store.getAllProducts())[0].stock, 2);
  assert.equal(dailySummary([sale])[0].byMethod['批發'], 600);
});

test('出貨：沒選公司、出貨日不對都不收，也不會扣庫存', async () => {
  const store = await fresh();
  await store.putProduct(TOTE);
  const cart = addProduct(emptyCart(), TOTE);
  await assert.rejects(store.createSale({ cart, time: T, wholesale: Object.assign({}, WS, { vendorId: '' }) }), /請先選公司/);
  await assert.rejects(store.createSale({ cart, time: T, wholesale: Object.assign({}, WS, { shipDay: '2026-02-30' }) }), /出貨日/);
  assert.equal((await store.getAllProducts())[0].stock, 5);
  assert.equal(isDay('2026-02-28'), true);
});

test('全部收到就是已結帳，記下結帳時間；再存一次不會改掉時間；改回未收就重新算；作廢的、零售的不能收', async () => {
  const store = await fresh();
  const sale = await ship(store);
  assert.equal((await settle(store, sale, T + 5000, 600)).settle.paidAt, T + 5000);
  const again = await settle(store, sale, T + 9000, 600);
  assert.deepEqual([again.settle.paidAt, again.settle.log.length], [T + 5000, 1], '內容沒變就什麼都不記');
  const undone = await settle(store, sale, T + 9999, 0);
  assert.equal(undone.settle.paidAt, null);
  assert.deepEqual([wholesaleBill(undone).paid, wholesaleBill(undone).left], [0, 600]);
  assert.ok(isOwed(undone) && isSaleRecord(undone));
  await store.voidSale(sale.id, T + 20000);
  await assert.rejects(settle(store, sale, T + 30000, 600), /作廢/);
  const retail = await store.createSale({ cart: addProduct(emptyCart(), CUP), payMethod: '轉帳', time: T });
  assert.equal(retail.wholesale, undefined);
  await assert.rejects(settle(store, retail, T, 90), /批發/);
});

test('退貨：應收扣掉退的，退回來的加回庫存；改成退比較少就扣回來；營業額算在出貨那天、只算應收', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [2, 8]);
  const back = await settle(store, sale, T + 1000, 0, [2, 1]);
  assert.deepEqual(wholesaleBill(back), { back: [2, 1], backQty: 3, backTotal: 490, due: 290, paid: 0, left: 290, waived: 0 });
  assert.equal(isOwed(back), true, '只登記退貨，還沒收錢');
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [4, 9]);
  const day = dailySummary(await store.getAllSales())[0];
  assert.deepEqual([day.total, day.qty, day.byMethod['批發']], [290, 2, 290]);
  const fixed = await settle(store, sale, T + 2000, 490, [1, 1]);
  assert.deepEqual([wholesaleBill(fixed).due, fixed.settle.paidAt], [490, T + 2000]);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [3, 9]);
  assert.deepEqual(fixed.settle.log, [
    { at: T + 1000, paid: 0, back: [{ n: 0, q: 2 }, { n: 1, q: 1 }] },
    { at: T + 2000, paid: 490, back: [{ n: 0, q: -1 }] }
  ]);
  // 作廢：還沒退的那些才加回來，不會多加。
  await store.voidSale(sale.id, T + 3000);
  assert.deepEqual([await stockOf(store, 'a'), await stockOf(store, 'c')], [5, 10]);
});

test('沒收齊：留在未收，只差多少算多少；之後收齊、或差額不收了才是已結帳；全部退回來也算結清', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  const some = await settle(store, sale, T + 1000, 500);
  assert.deepEqual([some.settle.paidAt, wholesaleBill(some).paid, wholesaleBill(some).left], [null, 500, 280]);
  assert.deepEqual([findWholesale([some], '', 'owed').owed, findWholesale([some], '', 'paid').list.length], [280, 0]);
  const waived = await settle(store, sale, T + 2000, 700, null, true);
  assert.deepEqual([waived.settle.paidAt, wholesaleBill(waived).left, wholesaleBill(waived).waived], [T + 2000, 0, 80]);
  assert.equal(dailySummary([waived])[0].total, 700, '不收的差額不算營業額');
  assert.equal((await settle(store, sale, T + 3000, 700)).settle.paidAt, null, '拿掉「差額不收了」又變回未收');
  assert.equal((await settle(store, sale, T + 4000, 780)).settle.paidAt, T + 4000);
  const all = await settle(store, sale, T + 5000, 0, [3, 2]);
  assert.deepEqual([wholesaleBill(all).due, wholesaleBill(all).paid, all.settle.paidAt !== null], [0, 0, true]);
  assert.equal(await stockOf(store, 'a'), 5);
});

test('視窗打開之後這張單被別台改過：不會拿舊的數字蓋掉，要重新打開再填', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  await settle(store, sale, T + 1000, 500);
  await assert.rejects(store.settleSale(sale.id, { back: [0, 0], paid: 280, waive: false, from: sale.settle.at }, T + 2000), /剛剛在別台改過/);
  assert.equal(wholesaleBill(await saleOf(store, sale.id)).paid, 500);
});

test('收款填錯：退的比出貨多、負的、小數，實收比應收多，都不收，庫存也不動', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  for (const [back, paid, want] of [
    [[4, 0], 0, /「帆布提袋」出貨 3 個，退貨請填 0 到 3/], [[0, -1], 0, /「隨行杯」出貨 2 個，退貨請填 0 到 2/], [[0.5, 0], 0, /退貨請填/],
    [[0], 0, /退貨/], [[3, 0], 181, /實收不能比應收 \$180 多/], [[0, 0], -1, /實收/], [[0, 0], NaN, /實收/]
  ]) await assert.rejects(settle(store, sale, T + 1000, paid, back), want);
  assert.deepEqual((await saleOf(store, sale.id)).settle, sale.settle);
  assert.equal(await stockOf(store, 'a'), 2);
});

test('別台傳來的收款紀錄不完整或對不起來就不收', () => {
  const sale = { id: 's', no: 's', time: T, day: '2026-12-29', total: 400, items: [{ productId: 'a', name: '提袋', price: 200, qty: 2, subtotal: 400 }], voided: false, voidedAt: null, wholesale: WS };
  const ok = (settleNow) => isSaleRecord(Object.assign({}, sale, { settle: settleNow }));
  const one = (paid, back) => ({ paidAt: null, at: T, log: [{ at: T, paid, back }] });
  assert.equal(ok(one(200, [{ n: 0, q: 1 }])), true);
  [{ paidAt: null, at: T }, { paidAt: 'x', at: T, log: [] }, { paidAt: null, at: T, log: [null] }, one('1', []), one(0, [{ n: 1, q: 1 }]), one(0, [{ n: 0, q: 3 }]),
    one(0, [{ n: 0, q: -1 }]), one(0, [{ n: '0', q: 1 }]), one(201, [{ n: 0, q: 1 }]), one(-1, [])].forEach((bad) => assert.equal(ok(bad), false, JSON.stringify(bad)));
});

test('交易 CSV：批發多寫公司、出貨日、退貨、少收、結帳時間；營業額＝合計−退貨−少收；明細寫每項退幾個', async () => {
  const store = await fresh();
  const sale = await shipTwo(store);
  await settle(store, sale, T + 60000, 500, [1, 0], true);
  await store.createSale({ cart: addProduct(emptyCart(), CUP), payMethod: '轉帳', time: T + 1 });
  const sales = await store.getAllSales();
  const table = (csv) => { const [head, ...rows] = parseCsv(csv); return rows.map((row) => Object.fromEntries(head.map((title, n) => [title, row[n]]))); };
  const [ws, retail] = table(salesListCsv(sales));
  assert.deepEqual(['合計', '實收', '公司', '出貨日', '退貨金額', '少收', '結帳時間'].map((k) => ws[k]), ['780', '500', '阿明商行', '2026-12-30', '200', '80', '2026-12-29 10:01:00']);
  assert.deepEqual(['公司', '出貨日', '退貨金額', '少收', '結帳時間'].map((k) => retail[k]), ['', '', '', '', '']);
  assert.equal(table(dailySummaryCsv(sales))[0]['營業額'], String(500 + 90));
  assert.deepEqual(table(salesDetailCsv(sales)).map((row) => row['退貨數量']), ['1', '0', '']);
});

test('搜尋公司、只看未收、未收總額不含作廢的；出貨日新的在前', () => {
  const make = (id, name, shipDay, total, paidAt, voided) => ({ id, time: T, total, items: [], voided: !!voided, wholesale: { vendorId: id, vendorName: name, shipDay }, settle: { paidAt, at: T, log: [] } });
  const all = [make('1', '阿明商行', '2026-12-01', 100, null), make('2', 'ABC 行', '2026-12-03', 200, null), make('3', '阿明商行', '2026-12-02', 400, T), make('4', '阿明商行', '2026-12-04', 800, null, true), { id: 'r', total: 9 }];
  assert.deepEqual(findWholesale(all, '', 'all').list.map((s) => s.id), ['4', '2', '3', '1']);
  assert.deepEqual([findWholesale(all, '', 'all').owed, findWholesale(all, '', 'all').count], [300, 2]);
  assert.deepEqual(findWholesale(all, '阿明', 'owed').list.map((s) => s.id), ['1']);
  assert.deepEqual(findWholesale(all, 'abc', 'all').list.map((s) => s.id), ['2']);
  assert.deepEqual(findWholesale(all, '', 'paid').list.map((s) => s.id), ['3']);
});

// ---------- 多台 ----------

test('兩台：公司名單、收款狀態會同步；一台收款、另一台作廢，不管先後兩件事都留得住', async () => {
  const a = await device(1);
  const b = await device(2);
  await a.saveVendor({ id: 'v1', name: '阿明商行' }, T);
  const sale = await ship(a);
  const first = await pushed(a);
  first.forEach((d) => assert.equal(gs.isDocShape(d), true, '小程式收得下：' + d.k));
  await b.applyRemote(first);
  assert.deepEqual(await b.getVendors(), [{ id: 'v1', name: '阿明商行' }]);
  assert.equal(isOwed(await saleOf(b, sale.id)), true);

  await settle(a, sale, T + 5000, 600);
  await b.voidSale(sale.id, T + 3000);
  const fromA = await pushed(a);
  const fromB = await pushed(b);
  await a.applyRemote(fromB);
  await b.applyRemote(fromA);
  const c = await device(1);
  await c.applyRemote(first.concat(fromA, fromB));
  const d = await device(1);
  await d.applyRemote(fromB.concat(fromA, first));
  for (const store of [a, b, c, d]) {
    const got = await saleOf(store, sale.id);
    assert.deepEqual([got.voided, got.voidedAt, got.settle.paidAt], [true, T + 3000, T + 5000]);
  }
});

test('收款狀態以比較晚改的為準；這台時鐘比較慢也蓋得過去', async () => {
  const a = await device(1);
  const b = await device(2);
  const sale = await ship(a);
  await b.applyRemote(await pushed(a));
  await settle(a, sale, T + 90000, 600);
  await b.applyRemote(await pushed(a));
  await settle(b, sale, T + 10, 0);                 // b 的時鐘慢
  const back = await pushed(b);
  await a.applyRemote(back);
  assert.equal((await saleOf(a, sale.id)).settle.paidAt, null);
  assert.ok(saleDoc(await saleOf(a, sale.id)).a > T + 90000);
});

test('兩台同時登記了同一張出貨單：以比較晚存的那一次為準，兩台的帳和庫存都一樣；剛好同一時間也選到同一份', async () => {
  const a = await device(1);
  const b = await device(2);
  const sale = await shipTwo(a);
  const first = await pushed(a);
  await b.applyRemote(first);
  assert.equal(await stockOf(b, 'a'), 2);
  await settle(a, sale, T + 5000, 0, [3, 0]);
  await settle(b, sale, T + 6000, 380, [1, 1], false);
  const fromA = await pushed(a);
  const fromB = await pushed(b);
  await a.applyRemote(fromB);
  await b.applyRemote(fromA);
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

test('退貨之後才盤點的不會再加一次；盤點之後才改退貨，只加減改的那幾個', async () => {
  const a = await device(1);
  const b = await device(2);
  const sale = await shipTwo(a);
  await b.applyRemote(await pushed(a));
  await settle(a, sale, T + 1000, 0, [1, 0]);
  await b.applyRemote(await pushed(a));
  const counted = Object.assign({}, (await b.getAllProducts()).find((p) => p.id === 'a'), { stock: 100, updatedAt: T + 2000 });
  await b.putProduct(counted);                       // b 盤點：現在有 100 個（退回來的那個已經在裡面）
  await a.applyRemote(await pushed(b));
  assert.equal(await stockOf(a, 'a'), 100);
  await settle(a, sale, T + 3000, 0, [3, 0]);
  assert.equal(await stockOf(a, 'a'), 102);
  const docs = await pushed(a);
  await b.applyRemote(docs);
  assert.equal(await stockOf(b, 'a'), 102);
  await b.applyRemote(docs);
  assert.equal(await stockOf(b, 'a'), 102, '重複收到也不會多加');
});

test('這台的商品還沒有盤點紀錄時收到批發的退貨：庫存數字留著，不會變成不管庫存', async () => {
  const a = await device(1);
  const sale = await shipTwo(a);
  await settle(a, sale, T + 1000, 0, [1, 0]);
  const docs = (await pushed(a)).filter((d) => d.k === 'sale');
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

test('沒連結時建的公司，連結後會補傳', async () => {
  const a = await fresh();
  await a.saveVendor({ id: 'v1', name: '阿明商行' }, T);
  a.setSync({ no: 1, code: 'A' });
  await a.prepareForSync(T + 10);
  assert.ok((await pushed(a)).some((d) => d.i === 'vendor:v1' && d.v.value.name === '阿明商行'));
});

// ---------- 封存 ----------

test('封存：很久以前還沒收到錢的批發留著；收到錢的、作廢的照常移出', () => {
  const floor = T + 1e9;
  const a = gs.newArchiver(floor);
  const sale = (id, paidAt, at, voidedAt) => saleDoc({ id, no: id, time: T, day: '2026-12-29', total: 1, items: [{ productId: 'a', price: 1, qty: 1 }], voided: !!voidedAt, voidedAt: voidedAt || null, wholesale: WS, settle: { paidAt, at, log: [] } });
  const docs = [
    sale('owed', null, T),
    sale('paid', null, T), sale('paid', T + 5, T + 5), sale('paid', null, T),
    sale('undo', T + 5, T + 5), sale('undo', null, T + 6),
    sale('void', null, T, T + 7)
  ];
  const rows = docs.map((d, n) => gs.docToRow(n + 1, 't', 'A', d).map(String));
  rows.forEach(a.scan);
  a.settle();
  assert.deepEqual([...new Set(rows.filter(a.keeps).map((r) => r[4]))], ['owed', 'undo']);
});

// ---------- 試算表的「商品」分頁 ----------

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const SHEET = '商品';
const SEND = '商品表：把修改送到各台｜';
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name });
const vendorDoc = (id, name, at, gone) => ({ k: 'setting', i: 'vendor:' + id, a: at || 100, v: { value: gone ? { name, gone } : { name } }, s: name });
const promoDoc = (p) => ({ k: 'promo', i: p.id, a: p.updatedAt, v: p, s: p.name });
const sync = (g, docs) => {
  const out = g.post({ v: 2, op: 'sync', device: D1, since: 0, docs: docs, limit: 1 }).json;
  assert.equal(out.ok, true);
};
function ready(docs) {
  const g = loadScript();
  g.api.setup();
  g.post({ v: 2, op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' });
  g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[8] === D1.id)[0] = true;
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
