// 折讓：零售被殺價，結帳時從整筆總額扣掉。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct } from '../js/core.js';
import { priceCart } from '../js/promo.js';
import { dailySummary, salesListCsv, salesDetailCsv, parseCsv, isSaleRecord } from '../js/csv.js';

const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
const TOTE = { id: 'a', barcode: '1', name: '帆布提袋', category: '', price: 350, stock: 10, createdAt: 1, updatedAt: 1 };
const CUP = { id: 'c', barcode: '2', name: '隨行杯', category: '', price: 90, stock: 10, createdAt: 2, updatedAt: 2 };
const B1G1 = { id: 'p', name: '買一送一', type: 'bxgy', scope: 'all', buy: 1, free: 1, createdAt: 1, updatedAt: 1 };
const cart = addProduct(addProduct(emptyCart(), TOTE, 1), CUP, 1);   // 440

async function fresh() {
  globalThis.indexedDB = new IDBFactory();
  const store = await openStore();
  await store.putProduct(TOTE);
  await store.putProduct(CUP);
  return store;
}

test('折讓從總額扣，照各品項的金額比例分攤，總和對得起來', () => {
  const p = priceCart(cart, null, {}, 40);
  assert.deepEqual([p.subtotal, p.discount, p.cut, p.total], [440, 40, 40, 400]);
  assert.deepEqual(p.lines.map((l) => l.discount), [32, 8]);
});

test('有優惠時先折優惠再折讓；最多減到 0', () => {
  const p = priceCart(cart, B1G1, {}, 50);
  assert.deepEqual([p.discount, p.cut, p.total], [140, 50, 300]);
  assert.deepEqual(p.lines.map((l) => [l.discount, l.cut || 0]), [[50, 50], [90, 0]]);
  assert.equal(priceCart(cart, B1G1, {}, 9999).total, 0);
});

test('存進紀錄：營業額照實收，找零照減完的算；沒有折讓的不多寫欄位', async () => {
  const store = await fresh();
  const sale = await store.createSale({ cart, payMethod: '現金', paid: 500, time: T, cut: 40 });
  assert.deepEqual([sale.subtotal, sale.discount, sale.cut, sale.total, sale.change, sale.promo], [440, 40, 40, 400, 100, null]);
  assert.ok(isSaleRecord(sale));
  const plain = await store.createSale({ cart, payMethod: '轉帳', paid: null, time: T + 1 });
  assert.ok(!('cut' in plain) && plain.items.every((it) => !('cut' in it)));
  const both = await store.createSale({ cart, payMethod: '轉帳', paid: null, time: T + 2, promo: B1G1, markedIds: {}, cut: 50 });
  assert.deepEqual([both.promo.name, both.discount, both.cut], ['買一送一', 140, 50]);

  const day = dailySummary([sale, plain, both])[0];
  assert.deepEqual([day.total, day.discount], [400 + 440 + 300, 180]);

  const list = parseCsv(salesListCsv([sale, plain, both]));
  const col = (name) => list.slice(1).filter((r) => r.length > 1).map((r) => r[list[0].indexOf(name)]);
  assert.deepEqual([col('合計'), col('折扣'), col('折讓'), col('優惠')], [['400', '440', '300'], ['40', '0', '140'], ['40', '0', '50'], ['', '', '買一送一']]);
  assert.ok(!parseCsv(salesListCsv([plain]))[0].includes('折讓'));
  const detail = parseCsv(salesDetailCsv([both]));
  assert.deepEqual(detail.slice(1, 3).map((r) => r[detail[0].indexOf('優惠')]), ['', '買一送一']);
});

test('減得比總額多、不是整數的不存；收銀也能折讓，批發不行', async () => {
  const store = await fresh();
  const input = { cart, payMethod: '轉帳', paid: null, time: T };
  for (const cut of [441, -1, 1.5]) await assert.rejects(store.createSale(Object.assign({ cut }, input)));
  assert.equal((await store.createSale(Object.assign({ cut: 440 }, input))).total, 0);
  const wholesale = { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-29' };
  await assert.rejects(store.createSale(Object.assign({ cut: 1, wholesale }, input)));
  store.setRole('cashier');
  assert.equal((await store.createSale(Object.assign({ cut: 40 }, input))).total, 400);
});
