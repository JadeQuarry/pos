// 管理修改交易：改內容是「作廢原單、存成新的一筆」，改批發的日期是直接改並留下紀錄。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, addCustomItem, setQty, setPrice, cartOfSale, soldAt, editedNo, madeBy, editsOf, editBlock, isSettled, stageOf, shipDayLog } from '../js/core.js';
import { isSaleRecord, dailySummary, salesListCsv, parseCsv } from '../js/csv.js';
import { saleDoc, saleStamp } from '../js/sync-core.js';
import { doc180 } from './wholesale-180.mjs';

const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;
const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 10, createdAt: 1, updatedAt: 100 };
const WS = { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-30' };
const LOC = { lat: 25.03, lng: 121.56, acc: 10 };

async function device(no) {
  const store = await openStore('pos-test', new IDBFactory());
  if (no) store.setSync({ no, code: 'AB'.charAt(no - 1) });
  await store.putProduct(TOTE);
  return store;
}
const pushed = async (store) => {
  const entries = await store.listDirty(1000);
  const docs = (await store.buildDocs(entries)).docs;
  await store.clearDirty(entries);
  return JSON.parse(JSON.stringify(docs));
};
const stockOf = async (store) => (await store.getAllProducts())[0].stock;
const sell = (store, more) => store.createSale(Object.assign({ cart: addProduct(emptyCart(), TOTE, 3), time: T, payMethod: '現金', paid: 2000, loc: LOC, deviceName: '櫃台' }, more));
const change = (store, sale, qty, more) => store.replaceSale(sale.id, Object.assign({ cart: setQty(cartOfSale(sale), 'p:a', qty), time: T + DAY, payMethod: '現金', paid: 1000, by: '辦公室' }, more));

test('帶回清單：品名、單價、數量、位置都和當初一樣，單價不會跟著現在的牌價變；退貨單的數量變回正的', async () => {
  const store = await device();
  const cart = addCustomItem(setPrice(addProduct(emptyCart(), TOTE, 2), 'p:a', 300), '客製', 500, 'c:1');
  const back = await store.createSale({ cart, time: T, wholesale: Object.assign({ isReturn: true }, WS), loc: LOC });
  const lines = cartOfSale(back).lines;
  assert.deepEqual(lines.map((l) => [l.productId, l.name, l.price, l.qty, l.fixed]), [['a', '帆布提袋', 300, 2, true], [null, '客製', 500, 1, true]]);
  assert.deepEqual(lines[0].loc, LOC);
});

test('單號：原本的後面加「改1」，再改是「改2」；還是認得出是哪一台開的', () => {
  assert.equal(editedNo('20261229-A0003'), '20261229-A0003改1');
  assert.equal(editedNo('20261229-A0003改1'), '20261229-A0003改2');
  assert.equal(madeBy({ no: '20261229-A0003改1' }, 'A'), true);
  assert.equal(madeBy({ no: '20261229-A0003改1' }, 'B'), false);
});

test('修改零售：原單作廢、新單連回原單，營業額留在原本那天，庫存照新的數量', async () => {
  const store = await device();
  const old = await sell(store);
  assert.equal(await stockOf(store), 7);
  const next = await change(store, old, 2);
  const was = await store.getSale(old.id);
  assert.deepEqual([was.voided, was.voidedAt, was.total], [true, T + DAY, 1050]);
  assert.deepEqual([next.no, next.day, next.total, next.paid, next.change, next.deviceName], [old.no + '改1', old.day, 700, 1000, 300, '櫃台']);
  assert.deepEqual(next.from, { id: old.id, no: old.no, time: T, at: T + DAY, by: '辦公室' });
  assert.deepEqual(next.loc, LOC);
  assert.equal(soldAt(next), T);
  assert.ok(isSaleRecord(next));
  assert.equal(await stockOf(store), 8);
  const days = dailySummary(await store.getAllSales());
  assert.deepEqual(days.map((d) => [d.day, d.count, d.total, d.voidCount]), [['2026-12-29', 1, 700, 1]]);
  const again = await change(store, next, 1, { time: T + 2 * DAY });
  assert.deepEqual([again.no, soldAt(again), again.from.id], [old.no + '改2', T, next.id]);
  assert.equal(await stockOf(store), 9);
});

test('匯出：改過的單寫原本的日期和時間', async () => {
  const store = await device();
  const next = await change(store, await sell(store), 2);
  const row = parseCsv(salesListCsv([next]))[1];
  assert.deepEqual(row.slice(0, 4), [next.no, '2026-12-29', '10:00:00', '正常']);
});

test('修改失敗（實收不足、已經作廢、找不到、清單空的）：原單和庫存都不變', async () => {
  const store = await device();
  const old = await sell(store);
  await assert.rejects(change(store, old, 3, { paid: 1 }), /實收金額不足/);
  await assert.rejects(store.replaceSale(old.id, { cart: emptyCart(), time: T + 1, payMethod: '轉帳' }), /清單是空的/);
  await assert.rejects(store.replaceSale('nope', { cart: cartOfSale(old), time: T + 1, payMethod: '轉帳' }), /找不到/);
  assert.equal((await store.getSale(old.id)).voided, false);
  assert.equal(await stockOf(store), 7);
  await store.voidSale(old.id, T + 5);
  await assert.rejects(change(store, old, 2), /已經作廢/);
  assert.equal((await store.getAllSales()).length, 1);
  assert.equal(await stockOf(store), 10);
});

test('修改批發：公司、日期、出貨或退貨照原單；金額一樣時結清時間留著，金額變了是新的時間', async () => {
  const store = await device();
  const old = await sell(store, { wholesale: Object.assign({ isReturn: true, stage: 'paid' }, WS) });
  const open = await change(store, old, 2, { stage: 'todo' });
  assert.deepEqual(open.wholesale, WS);
  assert.deepEqual([open.total, open.qty, stageOf(open)], [-700, -2, 'todo']);
  const kept = await change(store, open, 3, { time: T + DAY + 1 });
  assert.equal(stageOf(kept), 'todo', '沒有另外選就照原單');
  const asking = await sell(store, { wholesale: Object.assign({ stage: 'asking' }, WS) });
  assert.equal(stageOf(await change(store, asking, 3)), 'asking', '請款中也留著');
  await store.voidSale((await store.getAllSales()).find((s) => s.from && s.from.id === asking.id).id, T + 2 * DAY);
  const paid = await change(store, kept, 1, { stage: 'paid', time: T + 2 * DAY });
  assert.equal(paid.settle.paidAt, T + 2 * DAY);
  const same = await store.replaceSale(paid.id, { cart: setPrice(setQty(cartOfSale(paid), 'p:a', 2), 'p:a', 175), time: T + 3 * DAY, stage: 'paid' });
  assert.deepEqual([same.total, same.settle.paidAt], [-350, T + 2 * DAY]);
  assert.ok(isSaleRecord(same));
  assert.equal(await stockOf(store), 12);
});

test('1.8.0 在單裡退過貨、只收一部分的單不能改內容', async () => {
  const store = await device();
  const sale = await sell(store, { wholesale: WS });
  const inside = [doc180(sale, 0, [1], false, T + 1), doc180(sale, 300, null, false, T + 1), doc180(sale, 1000, null, true, T + 1)];
  inside.forEach((one) => assert.match(editBlock(one.v), /作廢/));
  await store.applyRemote([inside[0]]);
  await assert.rejects(change(store, sale, 1), /作廢/);
  assert.equal(editBlock(await sell(store)), '');
  assert.equal(editBlock(await sell(store, { wholesale: Object.assign({ stage: 'paid' }, WS) })), '');
});

test('收銀不能修改交易，也不能改日期', async () => {
  const store = await device(1);
  const old = await sell(store);
  store.setRole('cashier');
  await assert.rejects(change(store, old, 2), /收銀/);
  await assert.rejects(store.setShipDay(old.id, '2026-12-31', T, ''), /收銀/);
});

test('改出貨日：直接改，留下時間、裝置和原本的日期；金額、庫存、結清不變；同一天、作廢、零售、日期不對都不改', async () => {
  const store = await device(1);
  const old = await sell(store, { wholesale: Object.assign({ stage: 'paid' }, WS) });
  const next = await store.setShipDay(old.id, '2026-12-28', T + 1000, '辦公室');
  assert.equal(next.wholesale.shipDay, '2026-12-28');
  assert.deepEqual(shipDayLog(next), [{ at: T + 1000, by: '辦公室', from: '2026-12-30', to: '2026-12-28' }]);
  assert.deepEqual([next.total, next.no, isSettled(next), saleStamp(next)], [old.total, old.no, true, T + 1000]);
  assert.equal(await stockOf(store), 7);
  assert.ok(isSaleRecord(next));
  assert.equal(shipDayLog(await store.setShipDay(old.id, '2026-12-28', T + 2000, '')).length, 1);
  await assert.rejects(store.setShipDay(old.id, '2026-02-30', T + 2000, ''), /日期/);
  // 時鐘比較慢的那台改的，還是排在後面。
  assert.equal(shipDayLog(await store.setShipDay(old.id, '2026-12-27', T, ''))[1].at, T + 1001);
  const edited = await change(store, next, 1);
  assert.deepEqual([edited.wholesale.shipDay, shipDayLog(edited).length], ['2026-12-27', 2], '改內容時日期照最新的，經過也留著');
  await assert.rejects(store.setShipDay(old.id, '2026-12-31', T + DAY, ''), /已經作廢/);
  await assert.rejects(store.setShipDay((await sell(store)).id, '2026-12-31', T, ''), /批發/);
});

test('兩台：修改會同步，庫存一樣；一台改日期、另一台結清，兩件事都留得住，不管先後', async () => {
  const [a, b, c, d] = [await device(1), await device(2), await device(), await device()];
  for (const s of [c, d]) s.setSync({ no: 2, code: 'B' });
  const old = await sell(a, { wholesale: WS });
  const first = await pushed(a);
  for (const s of [b, c, d]) await s.applyRemote(first);
  await a.setShipDay(old.id, '2026-12-27', T + 5000, '甲');
  const day = await pushed(a);
  await b.settleSale(old.id, 'paid', T + 1000);
  const paid = (await pushed(b)).filter((x) => x.k === 'sale');
  await a.applyRemote(paid);
  await b.applyRemote(day);
  await c.applyRemote(day.concat(paid));
  await d.applyRemote(paid.concat(day));
  for (const s of [a, b, c, d]) {
    const now = await s.getSale(old.id);
    assert.deepEqual([now.wholesale.shipDay, now.settle.paidAt], ['2026-12-27', T + 1000]);
  }
  const next = await change(a, await a.getSale(old.id), 1, { stage: 'paid' });
  const docs = await pushed(a);
  await b.applyRemote(docs);
  await b.applyRemote(docs);
  assert.deepEqual([(await b.getSale(old.id)).voided, (await b.getSale(next.id)).total], [true, 350]);
  assert.equal(await stockOf(a), 9);
  assert.equal(await stockOf(b), 9);
});

test('兩台在同步之前各自改了同一張單：找得出兩張都還算錢，提醒作廢其中一張', async () => {
  const [a, b] = [await device(1), await device(2)];
  const old = await sell(a);
  await b.applyRemote(await pushed(a));
  const one = await change(a, old, 2);
  const two = await change(b, await b.getSale(old.id), 1);
  await a.applyRemote(await pushed(b));
  const links = editsOf(await a.getAllSales());
  assert.deepEqual(links.next(old).map((s) => s.id).sort(), [one.id, two.id].sort());
  assert.deepEqual([links.twice(one), links.twice(two), links.twice(old)], [true, true, false]);
  await a.voidSale(two.id, T + 2 * DAY);
  assert.equal(editsOf(await a.getAllSales()).twice(one), false);
});

test('別台傳來的修改紀錄形狀不對就不收', async () => {
  const store = await device();
  const next = await change(store, await sell(store, { wholesale: WS }), 2);
  const bad = (more) => isSaleRecord(Object.assign({}, next, more));
  assert.ok(bad({}));
  assert.equal(bad({ from: 'x' }), false);
  assert.equal(bad({ from: { id: 'x', no: 1, time: 1, at: 1 } }), false);
  assert.equal(bad({ wholesale: Object.assign({}, WS, { days: [{ at: 'x' }] }) }), false);
  assert.ok(saleDoc(next).s.indexOf('改1') > 0);
});
