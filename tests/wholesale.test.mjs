// 批發：公司的專屬價、出貨、收款狀態、搜尋、多台同步、試算表「商品」分頁的專屬價、封存。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, addCustomItem, setPrice, wholesalePrice, repriceCart, findWholesale, isOwed, isDay } from '../js/core.js';
import { isSaleRecord, dailySummary, salesListCsv, parseCsv } from '../js/csv.js';
import { saleDoc } from '../js/sync-core.js';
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

// ---------- 價格 ----------

test('批發的單價：有這家公司的專屬價就用，沒有就照牌價；專屬價 0 元也算有設定', () => {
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
  assert.deepEqual(sale.settle, { paidAt: null, at: T });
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

test('勾已收款記下結帳時間，拿掉就改回未收；作廢的、零售的不能勾', async () => {
  const store = await fresh();
  const sale = await ship(store);
  assert.equal((await store.settleSale(sale.id, true, T + 5000)).settle.paidAt, T + 5000);
  assert.equal((await store.settleSale(sale.id, true, T + 9000)).settle.paidAt, T + 5000, '重複勾不會改掉結帳時間');
  assert.equal(parseCsv(salesListCsv(await store.getAllSales()))[1][8], '600');
  assert.equal((await store.settleSale(sale.id, false, T + 9999)).settle.paidAt, null);
  await store.voidSale(sale.id, T + 20000);
  await assert.rejects(store.settleSale(sale.id, true, T + 30000), /作廢/);
  const retail = await store.createSale({ cart: addProduct(emptyCart(), CUP), payMethod: '轉帳', time: T });
  assert.equal(retail.wholesale, undefined);
  await assert.rejects(store.settleSale(retail.id, true, T), /批發/);
});

test('搜尋公司、只看未收、未收總額不含作廢的；出貨日新的在前', () => {
  const make = (id, name, shipDay, total, paidAt, voided) => ({ id, time: T, total, voided: !!voided, wholesale: { vendorId: id, vendorName: name, shipDay }, settle: { paidAt, at: T } });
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

  await a.settleSale(sale.id, true, T + 5000);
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
  await a.settleSale(sale.id, true, T + 90000);
  await b.applyRemote(await pushed(a));
  await b.settleSale(sale.id, false, T + 10);       // b 的時鐘慢
  const back = await pushed(b);
  await a.applyRemote(back);
  assert.equal((await saleOf(a, sale.id)).settle.paidAt, null);
  assert.ok(saleDoc(await saleOf(a, sale.id)).a > T + 90000);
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
  const sale = (id, settle, voidedAt) => saleDoc({ id, no: id, time: T, day: '2026-12-29', total: 1, items: [{ productId: 'a', qty: 1 }], voided: !!voidedAt, voidedAt: voidedAt || null, wholesale: WS, settle });
  const docs = [
    sale('owed', { paidAt: null, at: T }),
    sale('paid', { paidAt: null, at: T }), sale('paid', { paidAt: T + 5, at: T + 5 }), sale('paid', { paidAt: null, at: T }),
    sale('undo', { paidAt: T + 5, at: T + 5 }), sale('undo', { paidAt: null, at: T + 6 }),
    sale('void', { paidAt: null, at: T }, T + 7)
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
// 看得到的專屬價欄位：{ 標題: 欄號（從 0 起） }。
const columns = (g) => {
  const out = {};
  g.sheets[SHEET].cells[0].forEach((head, n) => { if (n > 9 && !g.sheets[SHEET].hiddenCols[n + 1]) out[head] = n; });
  return out;
};
const rowOf = (g, id) => g.sheets[SHEET].cells.find((r, n) => n > 0 && r && r[7] === id);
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

test('商品分頁：沒有公司就和以前一樣；新增公司之後自己多出那家公司的一欄，沒有別的欄', () => {
  const g = ready(START);
  assert.deepEqual(columns(g), {});
  sync(g, VENDORS);
  assert.deepEqual(Object.keys(columns(g)), ['大同行', '阿明商行']);
  assert.equal(prices(g, 'a'), '大同行= 阿明商行=200');
  assert.equal(prices(g, 'c'), '大同行= 阿明商行=');
  noProblem(g);
  g.api.productsSend();
  assert.match(lastAlert(g), /沒有要送的修改/);
});

test('商品分頁：改專屬價、清掉專屬價、新商品帶專屬價，送出後各台收到；別家公司的價錢不動', () => {
  const g = ready(START.concat(VENDORS));
  const cols = columns(g);
  rowOf(g, 'a')[cols['大同行']] = '1,80';
  send(g);
  assert.match(g.ui.alerts.slice(-2)[0], /「大同行」專屬價 （沒有） → \$180/);
  assert.deepEqual(lastDoc(g).v.vendorPrices, { v1: 200, v2: 180 });
  rowOf(g, 'a')[cols['阿明商行']] = '';
  send(g);
  assert.match(g.ui.alerts.slice(-2)[0], /「阿明商行」專屬價 \$200 → （沒有）/);
  assert.deepEqual(lastDoc(g).v.vendorPrices, { v2: 180 });
  rowOf(g, 'a')[cols['大同行']] = '';
  send(g);
  assert.equal('vendorPrices' in lastDoc(g).v, false);
  const line = g.sheets[SHEET].cells[3] = [];
  line[0] = '新杯墊'; line[3] = 50; line[cols['阿明商行']] = 30;
  send(g);
  assert.deepEqual([lastDoc(g).v.name, lastDoc(g).v.price, lastDoc(g).v.vendorPrices], ['新杯墊', 50, { v1: 30 }]);
  assert.equal(prices(g, lastDoc(g).i), '大同行= 阿明商行=30');
  noProblem(g);
});

test('商品分頁：專屬價填錯、標題認不得，都整批不送', () => {
  const g = ready(START.concat(VENDORS));
  const cols = columns(g);
  const before = g.sheets.log.cells.length;
  rowOf(g, 'a')[cols['大同行']] = '八十';
  g.api.productsSend();
  assert.match(lastAlert(g), /「大同行」的專屬價請填 0 到 9,999,999 的整數，或留空/);
  rowOf(g, 'a')[cols['大同行']] = 80;
  g.sheets[SHEET].cells[0][cols['大同行']] = '新公司';
  g.api.productsSend();
  assert.match(lastAlert(g), /認不得的標題「新公司」/);
  assert.equal(g.sheets.log.cells.length, before);
});

test('商品分頁：兩家公司的欄被拖曳對調，價錢跟著標題走', () => {
  const g = ready(START.concat(VENDORS));
  const cols = columns(g);
  g.sheets[SHEET].cells.forEach((r) => { const t = r[cols['大同行']]; r[cols['大同行']] = r[cols['阿明商行']]; r[cols['阿明商行']] = t; });
  g.api.productsSend();
  assert.match(lastAlert(g), /沒有要送的修改/);
});

test('自動跟上：別台改的專屬價帶上來，擁有人還沒送出的留著；加公司、加優惠、刪公司時整塊搬動也一樣', () => {
  const g = ready(START.concat(VENDORS));
  rowOf(g, 'a')[columns(g)['大同行']] = 111;            // 還沒送出
  sync(g, [productDoc(Object.assign({}, TOTE, { vendorPrices: { v1: 199, v2: 150 }, updatedAt: 200 }))]);
  assert.equal(prices(g, 'a'), '大同行=111 阿明商行=199');
  sync(g, [vendorDoc('v3', '乙商店')]);
  assert.equal(prices(g, 'a'), '乙商店= 大同行=111 阿明商行=199');
  sync(g, [promoDoc(B2G1), promoDoc(Object.assign({}, B2G1, { id: 'p2', name: '另一個' }))]);
  assert.equal(prices(g, 'a'), '乙商店= 大同行=111 阿明商行=199');
  sync(g, [vendorDoc('v1', '阿明貿易', 300), vendorDoc('v3', '乙商店', 300, true)]);
  assert.equal(prices(g, 'a'), '大同行=111 阿明貿易=199');
  sync(g, [productDoc({ id: 'n', name: '新的', price: 10, vendorPrices: { v1: 5 }, updatedAt: 400, createdAt: 400 })]);
  assert.equal(prices(g, 'n'), '大同行= 阿明貿易=5');
  noProblem(g);
  send(g);
  assert.match(g.ui.alerts.slice(-2)[0], /修改 1 個/);
  assert.deepEqual(lastDoc(g).v.vendorPrices, { v1: 199, v2: 111 });
  sync(g, [vendorDoc('v1', '阿明貿易', 500, true), vendorDoc('v2', '大同行', 500, true)]);
  assert.deepEqual(columns(g), {});
  noProblem(g);
});

test('自動跟上做到一半出錯：不會變成「擁有人把價錢刪掉」', () => {
  for (const nth of [1, 2, 3]) {
    const g = ready(START.concat([promoDoc(B2G1)], VENDORS));
    g.failAt('setValues:' + SHEET, nth);
    sync(g, [vendorDoc('v3', '乙商店'), productDoc(Object.assign({}, TOTE, { vendorPrices: { v1: 199 }, updatedAt: 200 }))]);
    g.ui.answers.length = 0;
    g.api.productsSend();
    assert.doesNotMatch(g.ui.alerts.join('\n'), /→ （沒有）/, '第 ' + nth + ' 次寫入失敗');
    sync(g, [productDoc(Object.assign({}, TOTE, { vendorPrices: { v1: 198 }, updatedAt: 300 }))]);
    assert.equal(prices(g, 'a'), '乙商店= 大同行= 阿明商行=198', '第 ' + nth + ' 次寫入失敗之後補上');
  }
});

// ---------- 「單價」改成「牌價」 ----------

const headOf = (g) => g.sheets[SHEET].cells[0][3];

test('以前畫的「商品」分頁標題還是「單價」：照樣認得，重新整理、送出、自動跟上之後都換成「牌價」', () => {
  const g = ready(START);
  assert.equal(headOf(g), '牌價');
  const old = () => { g.sheets[SHEET].cells[0][3] = '單價'; };

  old();
  rowOf(g, 'a')[3] = 360;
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
  noProblem(g);
});
