process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct } from '../js/core.js';
import { productDoc, stockDoc, saleDoc, promoDoc, settingDoc, tombDoc } from '../js/sync-core.js';

const fresh = () => openStore('pos-test', new IDBFactory());
const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
const DEV_A = { no: 1, code: 'A' };
const DEV_B = { no: 2, code: 'B' };

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '4710000000002', name: '束口收納袋', category: '收納', price: 880, stock: null, createdAt: 2, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };

function cartOf(pairs) {
  let cart = emptyCart();
  pairs.forEach(([product, qty]) => { cart = addProduct(cart, product, qty); });
  return cart;
}

const productOf = async (store, id) => (await store.getAllProducts()).find((p) => p.id === id);
const stockOf = async (store, id) => (await productOf(store, id)).stock;
const dirty = (store) => store.listDirty(100);
const flush = async (store) => store.clearDirty(await store.listDirty(1000));

// 已連結、有兩個商品、沒有待上傳的資料。
async function linked(device) {
  const store = await fresh();
  store.setSync(device || DEV_A);
  await store.putProducts([TOTE, POUCH]);
  await flush(store);
  return store;
}

// 別台做出來的交易（不經過這台的結帳流程）。
function remoteSale(id, time, lines, voidedAt) {
  const items = lines.map(([productId, qty]) => ({ productId: productId, barcode: '', name: 'x', category: '', price: 100, qty: qty, subtotal: 100 * qty, discount: 0, gift: 0, loc: null }));
  const total = items.reduce((s, it) => s + it.subtotal, 0);
  return {
    id: id, no: '20261229-B' + id, time: time, day: '2026-12-29', items: items, subtotal: total, discount: 0, total: total,
    qty: items.reduce((s, it) => s + it.qty, 0), promo: null, payMethod: '現金', paid: total, change: 0, loc: null,
    voided: !!voidedAt, voidedAt: voidedAt || null
  };
}

const NONE = { products: false, sales: false, promos: false, settings: false };

// ---------- 沒連結 ----------

test('沒連結：各種寫入都不留下同步用的紀錄，單號沒有裝置代號', async () => {
  const store = await fresh();
  await store.putProducts([TOTE, POUCH]);
  await store.putProduct(Object.assign({}, TOTE, { price: 400, stock: 9, updatedAt: 200 }));
  const sale = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  await store.voidSale(sale.id, T + 10);
  await store.savePromo(B2G1);
  await store.setActivePromo('p1');
  await store.setMeta('shopName', '小店');
  await store.deletePromo('p1');
  await store.deleteProduct('b');
  assert.equal(sale.no, '20261229-0001');
  assert.equal(store.getSync(), null);
  assert.equal(await store.countDirty(), 0);
  assert.deepEqual(await dirty(store), []);
  const keys = (await store.exportAll()).meta.map((m) => m.key);
  keys.forEach((k) => assert.ok(!/^(dirty|tomb|stock|at|sync):/.test(k), '不該有 ' + k));
});

// ---------- 連結後：這台的寫入會記下「還沒上傳」 ----------

test('連結後新增商品：商品與庫存都待上傳，上傳的內容正確', async () => {
  const store = await fresh();
  store.setSync(DEV_A);
  assert.deepEqual(store.getSync(), DEV_A);
  await store.putProduct(TOTE);
  const entries = await dirty(store);
  assert.deepEqual(entries, [{ kind: 'product', id: 'a', at: 100 }, { kind: 'stock', id: 'a', at: 100 }]);
  assert.equal(await store.countDirty(), 2);
  const built = await store.buildDocs(entries);
  assert.deepEqual(built.docs, [productDoc(TOTE), stockDoc('a', { base: 5, baseAt: 100 })]);
  assert.deepEqual(built.skipped, []);
});

test('不管庫存的新商品：也傳一份「不管庫存」', async () => {
  const store = await fresh();
  store.setSync(DEV_A);
  await store.putProduct(POUCH);
  assert.deepEqual((await store.buildDocs(await dirty(store))).docs, [productDoc(POUCH), stockDoc('b', { base: null, baseAt: 100 })]);
});

test('改商品但庫存沒變：只有商品待上傳；庫存改了：庫存也待上傳，時間是這次修改的時間', async () => {
  const store = await linked();
  await store.putProduct(Object.assign({}, TOTE, { name: '大提袋', updatedAt: 200 }));
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: 200 }]);
  await store.putProduct(Object.assign({}, TOTE, { name: '大提袋', stock: 8, updatedAt: 300 }));
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: 300 }, { kind: 'stock', id: 'a', at: 300 }]);
  assert.deepEqual(await store.getMeta('stock:a'), { base: 8, baseAt: 300 });
  assert.equal(await stockOf(store, 'a'), 8);
});

test('putProduct 的 keepStock：表單沒動庫存時，保留資料庫裡現在的數量，不當成重新盤點', async () => {
  const store = await linked();
  await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  await flush(store);
  // 表單開著的時候庫存從 5 變成 4；存檔時表單上還是舊的 5
  await store.putProduct(Object.assign({}, TOTE, { name: '大提袋', stock: 5, updatedAt: T + 50 }), { keepStock: true });
  assert.equal(await stockOf(store, 'a'), 4);
  assert.equal((await productOf(store, 'a')).name, '大提袋');
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: T + 50 }]);
  assert.deepEqual(await store.getMeta('stock:a'), { base: 5, baseAt: 100 });
});

test('結帳：單號帶裝置代號、交易待上傳；作廢：時間換成作廢時間，並記進作廢清單', async () => {
  const store = await linked();
  const sale = await store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: T + 1000 });
  assert.equal(sale.no, '20261229-A0001');
  assert.deepEqual(await dirty(store), [{ kind: 'sale', id: sale.id, at: T + 1000 }]);
  assert.equal(await stockOf(store, 'a'), 3);
  assert.deepEqual((await store.buildDocs(await dirty(store))).docs, [saleDoc(sale)]);

  const second = await store.createSale({ cart: cartOf([[POUCH, 1]]), payMethod: '現金', paid: 1000, time: T + 2000 });
  assert.equal(second.no, '20261229-A0002');

  const voided = await store.voidSale(sale.id, T + 5000);
  assert.deepEqual((await dirty(store)).filter((e) => e.id === sale.id), [{ kind: 'sale', id: sale.id, at: T + 5000 }]);
  assert.equal(await stockOf(store, 'a'), 5);
  assert.deepEqual(await store.getMeta('sync:voided'), [{ id: sale.id, t: T + 1000, v: T + 5000, items: [{ p: 'a', q: 2 }] }]);
  assert.equal((await store.buildDocs([{ kind: 'sale', id: sale.id, at: T + 5000 }])).docs[0].a, T + 5000);
  assert.equal(voided.voided, true);
});

test('這台結帳與作廢也照同一條規則：時間在盤點之前的不動庫存（別台的時鐘比較快時，兩邊才會一致）', async () => {
  const a = await linked(DEV_A);
  // 別台（時鐘快 10 分鐘）剛把庫存盤點成 8
  const count = stockDoc('a', { base: 8, baseAt: T + 600000 });
  await a.applyRemote([count]);
  assert.equal(await stockOf(a, 'a'), 8);
  const sale = await a.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: T });
  assert.equal(await stockOf(a, 'a'), 8, '賣出的時間在盤點之前：不扣');
  // 另一台收到同一筆交易，結果相同
  const b = await linked(DEV_B);
  await b.applyRemote([count, saleDoc(sale)]);
  assert.equal(await stockOf(b, 'a'), 8);
  // 作廢的時間也在盤點之前：不加回
  await a.voidSale(sale.id, T + 1000);
  assert.equal(await stockOf(a, 'a'), 8);
  // 盤點之後的交易照常扣、作廢照常加回
  const later = await a.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T + 700000 });
  assert.equal(await stockOf(a, 'a'), 7);
  await a.voidSale(later.id, T + 800000);
  assert.equal(await stockOf(a, 'a'), 8);
});

test('盤點之前賣出、盤點之後才作廢：這台作廢會加回，和別台收到作廢後算出來的一樣', async () => {
  const a = await linked(DEV_A);
  const sale = await a.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  assert.equal(await stockOf(a, 'a'), 4);
  const count = stockDoc('a', { base: 4, baseAt: T + 10 });
  await a.applyRemote([count]);
  assert.equal(await stockOf(a, 'a'), 4);
  const voided = await a.voidSale(sale.id, T + 20);
  assert.equal(await stockOf(a, 'a'), 5);
  const b = await linked(DEV_B);
  await b.applyRemote([count, saleDoc(voided)]);
  assert.equal(await stockOf(b, 'a'), 5);
});

test('連結到一半（還沒有庫存基準）時結帳：照常直接扣庫存', async () => {
  const store = await fresh();
  await store.putProducts([TOTE]);
  store.setSync(DEV_A);   // 已經算連結，但 prepareForSync 還沒跑
  await store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: T });
  assert.equal(await stockOf(store, 'a'), 3);
});

test('已連結時在清單切換星號：只把這個商品標成待上傳（修改時間是切換的時間），不會多傳一份庫存', async () => {
  const store = await linked();
  await store.setProductStar('a', true, T + 30);
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: T + 30 }]);
  const built = await store.buildDocs(await dirty(store));
  assert.equal(built.docs.length, 1);
  assert.equal(built.docs[0].v.star, true);
  assert.equal(built.docs[0].a, T + 30);
  await flush(store);
  await store.setProductStar('a', false, T + 40);
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: T + 40 }]);
  assert.equal(Object.prototype.hasOwnProperty.call((await store.buildDocs(await dirty(store))).docs[0].v, 'star'), false);
});

// ---------- 兩台各自作廢了同一筆交易 ----------

test('兩台各自作廢同一筆交易：以比較早的作廢時間為準——別台的比較早就改用它的，比較晚就不理', async () => {
  const store = await linked();                      // 帆布提袋庫存 5，盤點時間 100
  const sale = remoteSale('x1', T, [['a', 2]]);
  await store.applyRemote([saleDoc(sale)]);
  assert.equal(await stockOf(store, 'a'), 3);
  await store.voidSale('x1', T + 500);               // 這台在 T+500 作廢
  assert.equal(await stockOf(store, 'a'), 5);
  await flush(store);

  // 別台的作廢比較晚：不理它。
  let changed = await store.applyRemote([saleDoc(remoteSale('x1', T, [['a', 2]], T + 900))]);
  assert.deepEqual(changed, NONE);
  assert.equal((await store.getAllSales())[0].voidedAt, T + 500);

  // 別台的作廢比較早：改用比較早的那個時間。庫存不變（兩個時間都在盤點之後）。
  changed = await store.applyRemote([saleDoc(remoteSale('x1', T, [['a', 2]], T + 200))]);
  assert.equal(changed.sales, true);
  assert.equal((await store.getAllSales())[0].voidedAt, T + 200);
  assert.equal(await stockOf(store, 'a'), 5);
  assert.deepEqual(await dirty(store), [], '只是對齊時間，不用再上傳');
});

test('兩個作廢時間中間剛好盤點過：改用比較早的時間之後，庫存和「一開始就只知道比較早的那個」的裝置算出來一樣', async () => {
  // 交易在 T 賣 2；甲在 T+200 作廢，乙在 T+900 作廢；有人在 T+600 盤點成 10。
  const sale = remoteSale('x1', T, [['a', 2]]);
  const early = remoteSale('x1', T, [['a', 2]], T + 200);
  const late = remoteSale('x1', T, [['a', 2]], T + 900);
  const count = stockDoc('a', { base: 10, baseAt: T + 600 });

  // 這一台先知道比較晚的那個作廢，後來才收到比較早的。
  const one = await linked();
  await one.applyRemote([saleDoc(sale), saleDoc(late), count]);
  assert.equal(await stockOf(one, 'a'), 12, '作廢（T+900）在盤點之後，放回 2');
  await one.applyRemote([saleDoc(early)]);
  assert.equal(await stockOf(one, 'a'), 10, '改成 T+200 作廢：在盤點之前，不再另外放回');

  // 另一台一開始就只收到比較早的。
  const two = await linked(DEV_B);
  await two.applyRemote([saleDoc(sale), saleDoc(early), count, saleDoc(late)]);
  assert.equal(await stockOf(two, 'a'), 10);
  assert.equal((await one.getAllSales())[0].voidedAt, T + 200);
  assert.equal((await two.getAllSales())[0].voidedAt, T + 200);

  // 重新開啟（重算作廢清單）之後再盤點一次，兩台還是一樣。
  const again = stockDoc('a', { base: 7, baseAt: T + 100 });
  await one.applyRemote([Object.assign({}, again, { a: T + 1000, v: { base: 7, baseAt: T + 1000 } })]);
  await two.applyRemote([Object.assign({}, again, { a: T + 1000, v: { base: 7, baseAt: T + 1000 } })]);
  assert.equal(await stockOf(one, 'a'), await stockOf(two, 'a'));
});

test('常用款的星號：別台傳來的商品帶著星號，這台收下後也有；別台拿掉星號，這台跟著沒有', async () => {
  const b = await fresh();
  await b.applyRemote([productDoc(Object.assign({}, TOTE, { star: true, updatedAt: 200 }))]);
  assert.equal((await productOf(b, 'a')).star, true);
  await b.applyRemote([productDoc(Object.assign({}, TOTE, { updatedAt: 300 }))]);
  assert.equal('star' in (await productOf(b, 'a')), false);
});

test('刪商品：留下刪除記號，上傳的是「已刪除」', async () => {
  const store = await linked();
  await store.deleteProduct('a', T + 9);
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: T + 9 }]);
  assert.equal(await store.getMeta('tomb:product:a'), T + 9);
  assert.deepEqual((await store.buildDocs(await dirty(store))).docs, [tombDoc('product', 'a', T + 9)]);
  assert.equal(await productOf(store, 'a'), undefined);
});

test('優惠與設定：新增優惠、開啟優惠、改店名都待上傳；只屬於這台的設定不上傳', async () => {
  const store = await linked();
  await store.savePromo(B2G1);
  await store.setActivePromo('p1', T + 3);
  await store.setMeta('shopName', '小店', T + 4);
  await store.setMeta('sound', false);
  await store.setMeta('gps', true);
  const entries = await dirty(store);
  assert.deepEqual(entries, [
    { kind: 'promo', id: 'p1', at: 10 },
    { kind: 'setting', id: 'activePromo', at: T + 3 },
    { kind: 'setting', id: 'shopName', at: T + 4 }
  ]);
  assert.deepEqual((await store.buildDocs(entries)).docs, [promoDoc(B2G1), settingDoc('activePromo', 'p1', T + 3), settingDoc('shopName', '小店', T + 4)]);
});

test('刪優惠：留下刪除記號；被取消標記的商品、原本開著的優惠設定也一起待上傳', async () => {
  const store = await linked();
  await store.savePromo(B2G1);
  await store.putProduct(Object.assign({}, TOTE, { promoId: 'p1', updatedAt: 150 }));
  await store.setActivePromo('p1', T + 1);
  await flush(store);
  await store.deletePromo('p1', T + 20);
  const entries = await dirty(store);
  assert.deepEqual(entries, [
    { kind: 'product', id: 'a', at: T + 20 },
    { kind: 'promo', id: 'p1', at: T + 20 },
    { kind: 'setting', id: 'activePromo', at: T + 20 }
  ]);
  const docs = (await store.buildDocs(entries)).docs;
  assert.equal(docs[0].v.promoId, null);
  assert.equal(docs[0].v.updatedAt, T + 20);
  assert.deepEqual(docs[1], tombDoc('promo', 'p1', T + 20));
  assert.deepEqual(docs[2], settingDoc('activePromo', null, T + 20));
  assert.equal(await store.getActivePromoId(), null);
});

test('clearDirty：只清掉上傳之後沒再改過的；上傳途中又改的留著', async () => {
  const store = await fresh();
  store.setSync(DEV_A);
  await store.putProduct(Object.assign({}, TOTE, { updatedAt: 200 }));
  const sent = await dirty(store);
  await store.putProduct(Object.assign({}, TOTE, { name: '又改了', updatedAt: 300 }));
  await store.clearDirty(sent);
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: 300 }]);
});

test('buildDocs：資料已經不在、也沒有刪除記號的，略過並回報', async () => {
  const store = await linked();
  const built = await store.buildDocs([{ kind: 'sale', id: 'ghost', at: 5 }, { kind: 'product', id: 'ghost', at: 6 }, { kind: 'product', id: 'a', at: 100 }]);
  assert.deepEqual(built.docs, [productDoc(TOTE)]);
  assert.deepEqual(built.skipped, [{ kind: 'sale', id: 'ghost', at: 5 }, { kind: 'product', id: 'ghost', at: 6 }]);
});

test('onLocalChange：連結後有資料要上傳才通知；沒連結不通知', async () => {
  const store = await fresh();
  let calls = 0;
  store.onLocalChange(() => { calls += 1; });
  await store.putProduct(TOTE);
  assert.equal(calls, 0);
  store.setSync(DEV_A);
  await store.putProduct(Object.assign({}, TOTE, { updatedAt: 200 }));
  assert.equal(calls, 1);
  await store.setMeta('sound', false);
  assert.equal(calls, 1);
  await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  assert.equal(calls, 2);
});

test('exportAll（備份用）不含待上傳紀錄與同步進度', async () => {
  const store = await linked();
  const sale = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  await store.voidSale(sale.id, T + 1);
  await store.applyRemote([], 12);
  const keys = (await store.exportAll()).meta.map((m) => m.key);
  assert.ok(keys.length > 0);
  keys.forEach((k) => assert.ok(!/^(dirty|sync):/.test(k), '備份不該有 ' + k));
  assert.equal(await store.countDirty(), 1);
});

// ---------- 第一次連結 ----------

test('prepareForSync：替每個商品記下目前的庫存當基準、重建作廢清單、把全部資料標成待上傳；重複執行不改基準', async () => {
  const store = await fresh();
  await store.putProducts([TOTE, POUCH]);
  const s1 = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  const s2 = await store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: T + 10 });
  await store.voidSale(s2.id, T + 20);
  await store.savePromo(B2G1);
  await store.setActivePromo('p1');
  await store.setMeta('shopName', '小店');
  assert.equal(await stockOf(store, 'a'), 4);

  store.setSync(DEV_A);
  await store.prepareForSync(T + 100);
  assert.deepEqual(await store.getMeta('stock:a'), { base: 4, baseAt: T + 100 });
  assert.deepEqual(await store.getMeta('stock:b'), { base: null, baseAt: T + 100 });
  assert.deepEqual(await store.getMeta('sync:voided'), [{ id: s2.id, t: T + 10, v: T + 20, items: [{ p: 'a', q: 2 }] }]);
  assert.equal(await store.getMeta('at:activePromo'), T + 100);
  assert.equal(await store.getMeta('at:shopName'), T + 100);
  const entries = await dirty(store);
  assert.deepEqual(entries.map((e) => e.kind + ':' + e.id).sort(), [
    'product:a', 'product:b', 'promo:p1', 'sale:' + s1.id, 'sale:' + s2.id, 'setting:activePromo', 'setting:shopName', 'stock:a', 'stock:b'
  ].sort());
  assert.equal(entries.find((e) => e.id === s2.id).at, T + 20);

  await store.prepareForSync(T + 999);
  assert.deepEqual(await store.getMeta('stock:a'), { base: 4, baseAt: T + 100 });
  assert.equal(await store.getMeta('at:shopName'), T + 100);
});

test('clearSyncState：清掉待上傳、進度與庫存基準；商品、交易與刪除記號留著', async () => {
  const store = await linked();
  await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  await store.deleteProduct('b', T + 5);
  await store.applyRemote([], 9);
  await store.clearSyncState();
  assert.equal(await store.countDirty(), 0);
  assert.equal(await store.getCursor(), 0);
  assert.equal(await store.getMeta('sync:voided', null), null);
  assert.equal(await store.getMeta('stock:a', null), null);
  assert.equal(await store.getMeta('tomb:product:b'), T + 5);
  assert.equal((await store.getAllProducts()).length, 1);
  assert.equal((await store.getAllSales()).length, 1);
});

// ---------- 套用別台的資料 ----------

test('clearShared（連結時選「取代」）：清掉商品、交易、優惠、店名與同步紀錄；這台自己的設定、流水號、條碼序號留著', async () => {
  const store = await linked();
  await store.savePromo(B2G1);
  await store.setActivePromo('p1', T);
  await store.setMeta('shopName', '小店', T);
  await store.setMeta('sound', false);
  await store.setMeta('gps', true);
  await store.setMeta('barcodeSeq', 7);
  await store.setMeta('lastBackupAt', T - 5);
  const sale = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  await store.voidSale(sale.id, T + 10);
  await store.deleteProduct('b', T + 20);
  await store.applyRemote([], 12);

  await store.clearShared();

  assert.deepEqual(await store.getAllProducts(), []);
  assert.deepEqual(await store.getAllSales(), []);
  assert.deepEqual(await store.getPromos(), []);
  assert.equal(await store.getActivePromoId(), null);
  assert.equal(await store.getMeta('shopName', ''), '');
  assert.equal(await store.countDirty(), 0);
  assert.equal(await store.getCursor(), 0);
  const keys = (await store.exportAll()).meta.map((m) => m.key).sort();
  assert.deepEqual(keys, ['barcodeSeq', 'gps', 'lastBackupAt', 'seq:2026-12-29', 'sound']);
  assert.equal(await store.getMeta('sound', true), false);
  assert.equal(await store.getMeta('barcodeSeq', 0), 7);
  // 當日流水號接著編，不會和這台以前開過的單號重複
  await store.putProduct(TOTE);
  const next = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T + 100 });
  assert.equal(next.no, '20261229-A0002');
});

test('applyRemote：新商品與它的庫存；不會把收到的資料又標成待上傳', async () => {
  const store = await fresh();
  store.setSync(DEV_B);
  const changed = await store.applyRemote([productDoc(TOTE), stockDoc('a', { base: 5, baseAt: 100 }), productDoc(POUCH), stockDoc('b', { base: null, baseAt: 100 })]);
  assert.deepEqual(changed, { products: true, sales: false, promos: false, settings: false });
  assert.deepEqual(await productOf(store, 'a'), TOTE);
  assert.deepEqual(await productOf(store, 'b'), POUCH);
  assert.equal(await store.countDirty(), 0);
});

test('applyRemote：比較新的商品取代舊的並保留這台的庫存；比較舊或一樣的不動', async () => {
  const store = await linked(DEV_B);
  await store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: T });
  await flush(store);
  const newer = Object.assign({}, TOTE, { name: '大提袋', price: 400, updatedAt: 200 });
  assert.equal((await store.applyRemote([productDoc(newer)])).products, true);
  assert.deepEqual(await productOf(store, 'a'), Object.assign({}, newer, { stock: 3 }));
  assert.deepEqual(await store.applyRemote([productDoc(Object.assign({}, TOTE, { name: '更舊', updatedAt: 150 }))]), NONE);
  assert.deepEqual(await store.applyRemote([productDoc(Object.assign({}, newer, { name: '同一毫秒' }))]), NONE);
  assert.equal((await productOf(store, 'a')).name, '大提袋');
});

test('applyRemote：這台有還沒上傳的修改，但雲端的比較新：採用雲端的，並取消那筆待上傳；這台比較新就留著', async () => {
  const store = await linked(DEV_B);
  await store.putProduct(Object.assign({}, TOTE, { name: '這台改的', updatedAt: 200 }));
  await store.applyRemote([productDoc(Object.assign({}, TOTE, { name: '別台改的', updatedAt: 300 }))]);
  assert.equal((await productOf(store, 'a')).name, '別台改的');
  assert.deepEqual(await dirty(store), []);

  await store.putProduct(Object.assign({}, TOTE, { name: '這台又改', updatedAt: 500 }));
  assert.deepEqual(await store.applyRemote([productDoc(Object.assign({}, TOTE, { name: '別台舊的', updatedAt: 400 }))]), NONE);
  assert.equal((await productOf(store, 'a')).name, '這台又改');
  assert.deepEqual(await dirty(store), [{ kind: 'product', id: 'a', at: 500 }]);
});

test('applyRemote：刪除會刪掉這台的商品；之後收到更舊的版本不會復活，更晚的修改會復活並算回庫存', async () => {
  const store = await linked(DEV_B);
  assert.equal((await store.applyRemote([tombDoc('product', 'a', 300)])).products, true);
  assert.equal(await productOf(store, 'a'), undefined);
  assert.equal(await store.getMeta('tomb:product:a'), 300);
  assert.deepEqual(await store.applyRemote([productDoc(Object.assign({}, TOTE, { updatedAt: 250 }))]), NONE);
  assert.equal(await productOf(store, 'a'), undefined);
  const revived = Object.assign({}, TOTE, { name: '復活', updatedAt: 400 });
  assert.equal((await store.applyRemote([productDoc(revived)])).products, true);
  assert.deepEqual(await productOf(store, 'a'), Object.assign({}, revived, { stock: 5 }));
});

test('applyRemote：這台的商品比刪除還新，就不刪', async () => {
  const store = await linked(DEV_B);
  await store.putProduct(Object.assign({}, TOTE, { name: '剛改', updatedAt: 500 }));
  await flush(store);
  assert.deepEqual(await store.applyRemote([tombDoc('product', 'a', 300)]), NONE);
  assert.equal((await productOf(store, 'a')).name, '剛改');
});

test('applyRemote：別台的新交易會扣庫存；同一筆再收到一次不重複扣；盤點之前的交易不扣', async () => {
  const store = await linked(DEV_B);
  const s = remoteSale('0001', 150, [['a', 2], ['b', 1]]);
  assert.deepEqual(await store.applyRemote([saleDoc(s)]), { products: true, sales: true, promos: false, settings: false });
  assert.equal(await stockOf(store, 'a'), 3);
  assert.equal(await stockOf(store, 'b'), null);
  assert.deepEqual(await store.getAllSales(), [s]);
  assert.deepEqual(await store.applyRemote([saleDoc(s)]), NONE);
  assert.equal(await stockOf(store, 'a'), 3);

  const old = remoteSale('0002', 50, [['a', 1]]);
  assert.deepEqual(await store.applyRemote([saleDoc(old)]), { products: false, sales: true, promos: false, settings: false });
  assert.equal(await stockOf(store, 'a'), 3);
  assert.equal((await store.getAllSales()).length, 2);
  assert.equal(await store.countDirty(), 0);
});

test('applyRemote：作廢會把數量加回來；直接收到作廢後的版本，淨變動也正確', async () => {
  const store = await linked(DEV_B);
  const s = remoteSale('0001', 150, [['a', 2]]);
  await store.applyRemote([saleDoc(s)]);
  assert.equal(await stockOf(store, 'a'), 3);
  const sVoid = Object.assign({}, s, { voided: true, voidedAt: 170 });
  assert.deepEqual(await store.applyRemote([saleDoc(sVoid)]), { products: true, sales: true, promos: false, settings: false });
  assert.equal(await stockOf(store, 'a'), 5);
  assert.equal((await store.getAllSales())[0].voided, true);
  assert.equal((await store.getAllSales())[0].voidedAt, 170);
  assert.deepEqual(await store.applyRemote([saleDoc(sVoid)]), NONE);
  assert.deepEqual(await store.applyRemote([saleDoc(s)]), NONE, '已作廢的不會被舊版本改回正常');
  assert.equal((await store.getAllSales())[0].voided, true);

  // 這台沒看過、收到時已經作廢：盤點之後賣的 → 淨變動 0
  await store.applyRemote([saleDoc(remoteSale('0002', 160, [['a', 4]], 180))]);
  assert.equal(await stockOf(store, 'a'), 5);
  // 盤點之前賣的、之後才作廢 → 東西回到架上，要加回來
  await store.applyRemote([saleDoc(remoteSale('0003', 60, [['a', 5]], 190))]);
  assert.equal(await stockOf(store, 'a'), 10);
  assert.deepEqual((await store.getMeta('sync:voided')).map((e) => e.id).sort(), ['0001', '0002', '0003']);
});

test('applyRemote：收到比較新的盤點數量就重算；比較舊的盤點不理', async () => {
  const store = await linked(DEV_B);
  await store.applyRemote([
    saleDoc(remoteSale('0001', 150, [['a', 2]], 170)),
    saleDoc(remoteSale('0002', 160, [['a', 4]], 180)),
    saleDoc(remoteSale('0003', 60, [['a', 5]], 190))
  ]);
  // 新盤點：165 的時候是 10 個。之後作廢放回來的有 2＋4＋5
  assert.equal((await store.applyRemote([stockDoc('a', { base: 10, baseAt: 165 })])).products, true);
  assert.equal(await stockOf(store, 'a'), 21);
  assert.deepEqual(await store.getMeta('stock:a'), { base: 10, baseAt: 165 });

  await store.applyRemote([saleDoc(remoteSale('0004', 200, [['a', 1]]))]);
  assert.equal(await stockOf(store, 'a'), 20);

  await store.applyRemote([stockDoc('a', { base: 7, baseAt: 195 })]);
  assert.equal(await stockOf(store, 'a'), 6);

  assert.deepEqual(await store.applyRemote([stockDoc('a', { base: 99, baseAt: 120 })]), NONE);
  assert.equal(await stockOf(store, 'a'), 6);
});

test('applyRemote：別台把商品改成不管庫存、或開始管庫存', async () => {
  const store = await linked(DEV_B);
  await store.applyRemote([stockDoc('a', { base: null, baseAt: 300 })]);
  assert.equal(await stockOf(store, 'a'), null);
  await store.applyRemote([saleDoc(remoteSale('0001', 310, [['a', 1], ['b', 2]]))]);
  assert.equal(await stockOf(store, 'a'), null);
  await store.applyRemote([stockDoc('b', { base: 20, baseAt: 305 })]);
  assert.equal(await stockOf(store, 'b'), 18);
});

test('applyRemote：同一批裡先到交易、後到商品與庫存，結果一樣', async () => {
  const store = await fresh();
  store.setSync(DEV_B);
  await store.applyRemote([saleDoc(remoteSale('0001', 150, [['a', 2]])), stockDoc('a', { base: 5, baseAt: 100 }), productDoc(TOTE)]);
  assert.equal(await stockOf(store, 'a'), 3);
});

test('applyRemote：優惠的新增、修改、刪除', async () => {
  const store = await linked(DEV_B);
  assert.deepEqual(await store.applyRemote([promoDoc(B2G1)]), { products: false, sales: false, promos: true, settings: false });
  assert.deepEqual(await store.getPromos(), [B2G1]);
  const renamed = Object.assign({}, B2G1, { name: '買 2 送 1', updatedAt: 30 });
  await store.applyRemote([promoDoc(renamed)]);
  assert.deepEqual(await store.getPromos(), [renamed]);
  assert.deepEqual(await store.applyRemote([promoDoc(Object.assign({}, B2G1, { name: '舊', updatedAt: 20 }))]), NONE);
  assert.deepEqual(await store.applyRemote([promoDoc({ id: 'p9', name: '壞的', type: 'nope', scope: 'all', createdAt: 1, updatedAt: 99 })]), NONE);

  assert.equal((await store.applyRemote([tombDoc('promo', 'p1', 40)])).promos, true);
  assert.deepEqual(await store.getPromos(), []);
  assert.equal(await store.getMeta('tomb:promo:p1'), 40);
  assert.deepEqual(await store.applyRemote([promoDoc(renamed)]), NONE);
  assert.deepEqual(await store.getPromos(), []);
});

test('applyRemote：目前開著的優惠與店名，以比較晚設定的為準', async () => {
  const store = await linked(DEV_B);
  await store.applyRemote([promoDoc(B2G1)]);
  assert.deepEqual(await store.applyRemote([settingDoc('activePromo', 'p1', 50), settingDoc('shopName', '小店', 51)]), { products: false, sales: false, promos: true, settings: true });
  assert.equal(await store.getActivePromoId(), 'p1');
  assert.equal(await store.getMeta('shopName'), '小店');
  assert.deepEqual(await store.applyRemote([settingDoc('activePromo', null, 40), settingDoc('shopName', '舊店名', 45)]), NONE);
  assert.equal(await store.getActivePromoId(), 'p1');
  await store.applyRemote([settingDoc('activePromo', null, 60)]);
  assert.equal(await store.getActivePromoId(), null);
  // 這台自己的設定比較晚：不被蓋掉
  await store.setMeta('shopName', '這台取的', 80);
  assert.deepEqual(await store.applyRemote([settingDoc('shopName', '別台取的', 70)]), NONE);
  assert.equal(await store.getMeta('shopName'), '這台取的');
  // 不認得的設定不收
  assert.deepEqual(await store.applyRemote([settingDoc('sound', false, 999), settingDoc('shopName', 12345, 999)]), NONE);
});

test('applyRemote：自己傳上去又收回來的資料不算變動', async () => {
  const store = await linked();
  const sale = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  await store.savePromo(B2G1);
  await store.setMeta('shopName', '小店', T + 1);
  const docs = (await store.buildDocs(await dirty(store))).docs;
  assert.equal(docs.length, 3);
  assert.deepEqual(await store.applyRemote(docs.concat([productDoc(TOTE), stockDoc('a', { base: 5, baseAt: 100 })])), NONE);
  assert.equal(await stockOf(store, 'a'), 4);
  assert.equal((await store.getAllSales())[0].id, sale.id);
});

test('applyRemote：形狀不對的資料略過，不影響同一批其他資料', async () => {
  const store = await linked(DEV_B);
  const bad = [
    null, { k: 'product', i: 'x', a: 5, v: { id: 'x' } },                         // 商品沒有品名與售價
    { k: 'product', i: 'y', a: 5, v: Object.assign({}, TOTE, { id: 'z' }) },      // 編號對不上
    { k: 'sale', i: 's9', a: 5, v: { id: 's9', items: [] } },                     // 交易沒有品項
    { k: 'sale', i: 's8', a: 150, v: remoteSale('other', 150, [['a', 1]]) },      // 編號對不上
    { k: 'stock', i: 'a', a: 900, v: { base: 'many', baseAt: 900 } },
    { k: 'stock', i: 'a', a: 900, v: { base: 1 } }
  ];
  const good = remoteSale('0001', 150, [['a', 1]]);
  const changed = await store.applyRemote(bad.concat([saleDoc(good)]));
  assert.deepEqual(changed, { products: true, sales: true, promos: false, settings: false });
  assert.deepEqual((await store.getAllProducts()).map((p) => p.id).sort(), ['a', 'b']);
  assert.deepEqual((await store.getAllSales()).map((s) => s.id), ['0001']);
  assert.equal(await stockOf(store, 'a'), 4);
});

test('countSales：交易筆數（含作廢），不用把交易全部讀出來', async () => {
  const store = await fresh();
  assert.equal(await store.countSales(), 0);
  await store.putProducts([TOTE]);
  const sale = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T });
  await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: T + 1 });
  await store.voidSale(sale.id, T + 2);
  assert.equal(await store.countSales(), 2);
});

test('下載進度：applyRemote 可以順便記下處理到第幾號；沒記過是 0', async () => {
  const store = await linked(DEV_B);
  assert.equal(await store.getCursor(), 0);
  await store.applyRemote([productDoc(Object.assign({}, TOTE, { updatedAt: 200 }))], 7);
  assert.equal(await store.getCursor(), 7);
  await store.setCursor(12);
  assert.equal(await store.getCursor(), 12);
});

// ---------- 商品排列順序（各台共用的設定） ----------

test('商品排列順序：連結後存檔會待上傳，上傳的是整份編號清單；沒連結不留同步紀錄', async () => {
  const store = await linked();
  await store.setMeta('productOrder', ['b', 'a'], T + 5);
  const entries = await dirty(store);
  assert.deepEqual(entries, [{ kind: 'setting', id: 'productOrder', at: T + 5 }]);
  assert.deepEqual((await store.buildDocs(entries)).docs, [settingDoc('productOrder', ['b', 'a'], T + 5)]);

  const solo = await fresh();
  await solo.setMeta('productOrder', ['x']);
  assert.equal(await solo.countDirty(), 0);
  assert.deepEqual(await solo.getMeta('productOrder', []), ['x']);
});

test('applyRemote：商品排列順序以比較晚排的為準；格式不對的整份不收', async () => {
  const store = await linked(DEV_B);
  assert.deepEqual(await store.applyRemote([settingDoc('productOrder', ['b', 'a'], 50)]), { products: false, sales: false, promos: false, settings: true });
  assert.deepEqual(await store.getMeta('productOrder'), ['b', 'a']);
  assert.deepEqual(await store.applyRemote([settingDoc('productOrder', ['a', 'b'], 40)]), NONE);
  assert.deepEqual(await store.getMeta('productOrder'), ['b', 'a']);
  // 清空（照品名排）也是一種順序
  await store.applyRemote([settingDoc('productOrder', [], 60)]);
  assert.deepEqual(await store.getMeta('productOrder'), []);
  // 壞掉的內容：整份不收
  const many = [];
  for (let n = 0; n < 5001; n++) many.push('p' + n);
  for (const bad of ['a,b', null, { 0: 'a', length: 1 }, ['a', 7], ['a', ['b']], ['a', ''], ['x'.repeat(101)], many]) {
    assert.deepEqual(await store.applyRemote([settingDoc('productOrder', bad, 999)]), NONE, JSON.stringify(bad).slice(0, 40));
  }
  assert.deepEqual(await store.getMeta('productOrder'), []);
  // 剛好在上限內的收
  await store.applyRemote([settingDoc('productOrder', many.slice(0, 5000).concat(), 1000), settingDoc('shopName', '小店', 1000)]);
  assert.equal((await store.getMeta('productOrder')).length, 5000);
  await store.applyRemote([settingDoc('productOrder', ['y'.repeat(100)], 1001)]);
  assert.deepEqual(await store.getMeta('productOrder'), ['y'.repeat(100)]);
});

test('商品排列順序跟著備份走；連結時選「取代」會清掉', async () => {
  const store = await linked();
  await store.setMeta('productOrder', ['b', 'a'], T);
  const backup = await store.exportAll();
  assert.deepEqual(backup.meta.filter((m) => m.key === 'productOrder'), [{ key: 'productOrder', value: ['b', 'a'] }]);
  await store.clearShared();
  assert.equal(await store.getMeta('productOrder', null), null);
});

