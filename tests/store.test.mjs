process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, addCustomItem, setLineLoc } from '../js/core.js';

const fresh = () => openStore('pos-test', new IDBFactory());
const at = (y, mo, d, h, mi, s) => new Date(y, mo - 1, d, h, mi, s || 0).getTime();

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 1 };
const POUCH = { id: 'b', barcode: '4710000000002', name: '束口收納袋', category: '收納', price: 880, stock: null, createdAt: 2, updatedAt: 2 };

async function seeded() {
  const store = await fresh();
  await store.putProducts([TOTE, POUCH]);
  return store;
}

function cartOf(pairs) {
  let cart = emptyCart();
  pairs.forEach(([product, qty]) => { cart = addProduct(cart, product, qty); });
  return cart;
}

const stockOf = async (store, id) => (await store.getAllProducts()).find(p => p.id === id).stock;

// ---------- 商品 ----------

test('商品可新增、修改、刪除', async () => {
  const store = await fresh();
  await store.putProduct(TOTE);
  await store.putProduct(Object.assign({}, TOTE, { price: 420 }));
  assert.deepEqual((await store.getAllProducts()).map(p => [p.id, p.price]), [['a', 420]]);
  await store.deleteProduct('a');
  assert.deepEqual(await store.getAllProducts(), []);
});

// ---------- 常用款的星號：在商品清單直接切換 ----------

test('setProductStar：設成常用款只多出 star 與新的修改時間，其他欄位不變；再取消就沒有 star 這一項', async () => {
  const store = await seeded();
  const on = await store.setProductStar('a', true, 5000);
  assert.deepEqual(on, Object.assign({}, TOTE, { star: true, updatedAt: 5000 }));
  assert.deepEqual((await store.getAllProducts()).find(p => p.id === 'a'), Object.assign({}, TOTE, { star: true, updatedAt: 5000 }));
  // 別的商品不受影響
  assert.deepEqual((await store.getAllProducts()).find(p => p.id === 'b'), POUCH);

  const off = await store.setProductStar('a', false, 6000);
  assert.equal(Object.prototype.hasOwnProperty.call(off, 'star'), false);
  assert.deepEqual((await store.getAllProducts()).find(p => p.id === 'a'), Object.assign({}, TOTE, { updatedAt: 6000 }));
});

test('setProductStar：庫存照資料庫裡現在的數量（剛賣掉的不會被加回去）', async () => {
  const store = await seeded();
  await store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 30, 9, 0) });
  assert.equal(await stockOf(store, 'a'), 3);
  await store.setProductStar('a', true, at(2026, 12, 30, 9, 1));
  assert.equal(await stockOf(store, 'a'), 3);
});

test('setProductStar：商品已經不在了就回 null，不會憑空多出一個商品', async () => {
  const store = await seeded();
  await store.deleteProduct('a');
  assert.equal(await store.setProductStar('a', true, 5000), null);
  assert.deepEqual((await store.getAllProducts()).map(p => p.id), ['b']);
});

test('putProducts 一次寫入多筆', async () => {
  const store = await seeded();
  assert.deepEqual((await store.getAllProducts()).map(p => p.id).sort(), ['a', 'b']);
});

test('重新開啟資料庫後資料還在', async () => {
  const factory = new IDBFactory();
  const first = await openStore('pos-test', factory);
  await first.putProduct(TOTE);
  const second = await openStore('pos-test', factory);
  assert.equal((await second.getAllProducts()).length, 1);
});

// ---------- 結帳 ----------

test('同一天的單號依序遞增，換一天重新從 0001 開始', async () => {
  const store = await seeded();
  const s1 = await store.createSale({ cart: cartOf([[POUCH, 1]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 10, 0) });
  const s2 = await store.createSale({ cart: cartOf([[POUCH, 1]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 11, 0) });
  const s3 = await store.createSale({ cart: cartOf([[POUCH, 1]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 30, 9, 0) });
  assert.deepEqual([s1.no, s2.no, s3.no], ['20261229-0001', '20261229-0002', '20261230-0001']);
  assert.notEqual(s1.id, s2.id);
});

test('createSale 把交易存進資料庫並回傳內容', async () => {
  const store = await seeded();
  const sale = await store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 10, 0) });
  assert.equal(sale.total, 700);
  assert.equal(sale.change, 300);
  const stored = await store.getAllSales();
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0], sale);
});

test('createSale 記下是哪一台結帳的：結帳時帶了裝置名稱就存進交易；沒帶就沒有這一欄', async () => {
  const store = await seeded();
  const named = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 10, 0), deviceName: '櫃台平板' });
  const plain = await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 10, 5) });
  assert.equal(named.deviceName, '櫃台平板');
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'deviceName'), false);
  const stored = await store.getAllSales();
  assert.deepEqual(stored.map((s) => s.deviceName).sort(), ['櫃台平板', undefined].sort());
  // 作廢之後名稱還在。
  const voided = await store.voidSale(named.id, at(2026, 12, 29, 11, 0));
  assert.equal(voided.deviceName, '櫃台平板');
});

test('有管庫存的商品賣出後扣庫存，不管庫存的維持 null', async () => {
  const store = await seeded();
  let cart = cartOf([[TOTE, 2], [POUCH, 1]]);
  cart = addCustomItem(cart, '客製禮盒', 1200, 'c1');
  await store.createSale({ cart, payMethod: '轉帳', paid: null, time: at(2026, 12, 29, 10, 0) });
  assert.equal(await stockOf(store, 'a'), 3);
  assert.equal(await stockOf(store, 'b'), null);
});

test('庫存不夠時照樣賣出，庫存變負數', async () => {
  const store = await seeded();
  await store.createSale({ cart: cartOf([[TOTE, 7]]), payMethod: '轉帳', paid: null, time: at(2026, 12, 29, 10, 0) });
  assert.equal(await stockOf(store, 'a'), -2);
});

test('空清單結帳會失敗，且不佔用流水號', async () => {
  const store = await seeded();
  await assert.rejects(store.createSale({ cart: emptyCart(), payMethod: '現金', paid: 100, time: at(2026, 12, 29, 10, 0) }), /清單是空的/);
  assert.deepEqual(await store.getAllSales(), []);
  const next = await store.createSale({ cart: cartOf([[POUCH, 1]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 10, 5) });
  assert.equal(next.no, '20261229-0001');
});

test('現金實收不足時結帳失敗，庫存不變', async () => {
  const store = await seeded();
  await assert.rejects(store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 500, time: at(2026, 12, 29, 10, 0) }), /實收金額不足/);
  assert.deepEqual(await store.getAllSales(), []);
  assert.equal(await stockOf(store, 'a'), 5);
});

// ---------- 作廢 ----------

test('作廢後庫存回補，重複作廢不會再補一次', async () => {
  const store = await seeded();
  const sale = await store.createSale({ cart: cartOf([[TOTE, 2]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 10, 0) });
  const voidTime = at(2026, 12, 29, 10, 30);
  const voided = await store.voidSale(sale.id, voidTime);
  assert.equal(voided.voided, true);
  assert.equal(voided.voidedAt, voidTime);
  assert.equal(await stockOf(store, 'a'), 5);
  await store.voidSale(sale.id, at(2026, 12, 29, 11, 0));
  assert.equal(await stockOf(store, 'a'), 5);
  const stored = (await store.getAllSales())[0];
  assert.equal(stored.voided, true);
  assert.equal(stored.voidedAt, voidTime);
});

test('作廢的交易裡有已刪除的商品時不出錯（審查重點 4）', async () => {
  const store = await seeded();
  const sale = await store.createSale({ cart: cartOf([[TOTE, 2], [POUCH, 1]]), payMethod: '現金', paid: 2000, time: at(2026, 12, 29, 10, 0) });
  await store.deleteProduct('a');
  const voided = await store.voidSale(sale.id, at(2026, 12, 29, 10, 30));
  assert.equal(voided.voided, true);
  assert.deepEqual((await store.getAllProducts()).map(p => p.id), ['b']);
});

test('作廢不存在的交易會失敗', async () => {
  const store = await seeded();
  await assert.rejects(store.voidSale('nope', 1), /找不到/);
});

// ---------- 查詢 ----------

async function withThreeDays() {
  const store = await seeded();
  const mk = (time) => store.createSale({ cart: cartOf([[POUCH, 1]]), payMethod: '現金', paid: 1000, time });
  await mk(at(2026, 12, 29, 15, 0));
  await mk(at(2026, 11, 30, 9, 0));
  await mk(at(2026, 12, 29, 9, 0));
  await mk(at(2027, 1, 1, 9, 0));
  return store;
}

test('getSalesByDay 只回當天，依時間由早到晚', async () => {
  const store = await withThreeDays();
  const list = await store.getSalesByDay('2026-12-29');
  assert.deepEqual(list.map(s => s.time), [at(2026, 12, 29, 9, 0), at(2026, 12, 29, 15, 0)]);
});

test('getSalesInRange 只回範圍內（含頭尾兩天）', async () => {
  const store = await withThreeDays();
  const list = await store.getSalesInRange('2026-12-01', '2026-12-31');
  assert.deepEqual(list.map(s => s.day), ['2026-12-29', '2026-12-29']);
  const edge = await store.getSalesInRange('2026-11-30', '2026-12-29');
  assert.equal(edge.length, 3);
});

test('getAllSales 依時間由早到晚', async () => {
  const store = await withThreeDays();
  assert.deepEqual((await store.getAllSales()).map(s => s.day), ['2026-11-30', '2026-12-29', '2026-12-29', '2027-01-01']);
});

// ---------- 設定 ----------

test('getMeta 沒有值時回預設值，setMeta 之後讀得到', async () => {
  const store = await fresh();
  assert.equal(await store.getMeta('shopName', '我的店'), '我的店');
  await store.setMeta('shopName', '小店鋪');
  assert.equal(await store.getMeta('shopName', '我的店'), '小店鋪');
});

// ---------- 備份 ----------

test('exportAll 匯出全部資料，importAll 整份取代', async () => {
  const source = await seeded();
  await source.setMeta('shopName', '小店鋪');
  await source.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 500, time: at(2026, 12, 29, 10, 0) });
  const dump = await source.exportAll();
  assert.equal(dump.products.length, 2);
  assert.equal(dump.sales.length, 1);
  assert.ok(dump.meta.some(m => m.key === 'shopName' && m.value === '小店鋪'));

  const target = await fresh();
  await target.putProduct({ id: 'old', barcode: '', name: '舊資料', category: '', price: 1, stock: null, createdAt: 0, updatedAt: 0 });
  await target.importAll(JSON.parse(JSON.stringify(dump)));
  assert.deepEqual((await target.getAllProducts()).map(p => p.id).sort(), ['a', 'b']);
  assert.equal((await target.getAllSales()).length, 1);
  assert.equal(await target.getMeta('shopName', ''), '小店鋪');
  // 還原後流水號要接續，不可重號
  const next = await target.createSale({ cart: cartOf([[POUCH, 1]]), payMethod: '現金', paid: 1000, time: at(2026, 12, 29, 12, 0) });
  assert.equal(next.no, '20261229-0002');
});

test('clearAll 清空所有資料', async () => {
  const store = await seeded();
  await store.setMeta('shopName', '小店鋪');
  await store.createSale({ cart: cartOf([[TOTE, 1]]), payMethod: '現金', paid: 500, time: at(2026, 12, 29, 10, 0) });
  await store.clearAll();
  assert.deepEqual(await store.getAllProducts(), []);
  assert.deepEqual(await store.getAllSales(), []);
  assert.equal(await store.getMeta('shopName', '預設'), '預設');
});

// ---------- 結帳：優惠與位置 ----------

const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'all', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
const NINETY = { id: 'p2', name: '全館 9 折', type: 'percent', scope: 'all', pay: 90, createdAt: 20, updatedAt: 20 };

test('createSale 帶優惠：記下折扣；送的那件也扣庫存，作廢時補回（審查重點 3）', async () => {
  const store = await seeded();
  const sale = await store.createSale({
    cart: cartOf([[TOTE, 3]]), payMethod: '現金', paid: 700, time: at(2026, 12, 29, 10, 0), promo: B2G1, markedIds: {}
  });
  assert.equal(sale.subtotal, 1050);
  assert.equal(sale.discount, 350);
  assert.equal(sale.total, 700);
  assert.equal(sale.change, 0);
  assert.deepEqual(sale.promo, { id: 'p1', name: '買二送一', type: 'bxgy', text: '買 2 送 1' });
  assert.deepEqual((await store.getAllSales())[0], sale);
  assert.equal(await stockOf(store, 'a'), 2);
  await store.voidSale(sale.id, at(2026, 12, 29, 10, 30));
  assert.equal(await stockOf(store, 'a'), 5);
});

test('createSale 的優惠設成「有標記的商品」時只折有標記的', async () => {
  const store = await seeded();
  const marked = Object.assign({}, B2G1, { scope: 'marked' });
  const sale = await store.createSale({
    cart: cartOf([[TOTE, 3], [POUCH, 3]]), payMethod: '轉帳', paid: null, time: at(2026, 12, 29, 10, 0), promo: marked, markedIds: { b: true }
  });
  assert.equal(sale.discount, 880);
  assert.equal(sale.total, 2810);
  assert.deepEqual(sale.items.map(it => it.gift), [0, 1]);
});

test('createSale 沒開優惠時折扣為 0', async () => {
  const store = await seeded();
  const sale = await store.createSale({ cart: cartOf([[TOTE, 3]]), payMethod: '轉帳', paid: null, time: at(2026, 12, 29, 10, 0), promo: null });
  assert.equal(sale.discount, 0);
  assert.equal(sale.total, 1050);
  assert.equal(sale.promo, null);
});

test('createSale 記下品項與結帳當下的位置', async () => {
  const store = await seeded();
  const cart = setLineLoc(cartOf([[TOTE, 1]]), 'p:a', { lat: 24.1, lng: 120.6, acc: 8 });
  const sale = await store.createSale({
    cart, payMethod: '轉帳', paid: null, time: at(2026, 12, 29, 10, 0), loc: { lat: 24.2, lng: 120.7, acc: 15 }
  });
  assert.deepEqual(sale.loc, { lat: 24.2, lng: 120.7, acc: 15 });
  assert.deepEqual(sale.items[0].loc, { lat: 24.1, lng: 120.6, acc: 8 });
  assert.deepEqual((await store.getAllSales())[0].loc, { lat: 24.2, lng: 120.7, acc: 15 });
});

// ---------- 優惠清單 ----------

test('優惠可新增與修改，依建立時間排序', async () => {
  const store = await fresh();
  assert.deepEqual(await store.getPromos(), []);
  await store.savePromo(NINETY);
  await store.savePromo(B2G1);
  assert.deepEqual((await store.getPromos()).map(p => p.id), ['p1', 'p2']);
  await store.savePromo(Object.assign({}, B2G1, { name: '買三送一', buy: 3, updatedAt: 30 }));
  const list = await store.getPromos();
  assert.deepEqual(list.map(p => [p.id, p.name]), [['p1', '買三送一'], ['p2', '全館 9 折']]);
  assert.equal(list[0].buy, 3);
});

test('savePromo 拒絕形狀不對的優惠', async () => {
  const store = await fresh();
  await assert.rejects(store.savePromo({ id: 'x', name: '壞的', type: 'bxgy', scope: 'all', buy: 0, free: 1 }), /優惠資料不正確/);
  assert.deepEqual(await store.getPromos(), []);
});

test('getPromos 濾掉資料庫裡壞掉的優惠', async () => {
  const store = await fresh();
  await store.setMeta('promos', [B2G1, { id: 'bad' }, 'x', null]);
  assert.deepEqual((await store.getPromos()).map(p => p.id), ['p1']);
  await store.setMeta('promos', '不是清單');
  assert.deepEqual(await store.getPromos(), []);
});

test('目前開著哪個優惠會記住，也可以關掉', async () => {
  const store = await fresh();
  await store.savePromo(B2G1);
  assert.equal(await store.getActivePromoId(), null);
  await store.setActivePromo('p1');
  assert.equal(await store.getActivePromoId(), 'p1');
  await store.setActivePromo(null);
  assert.equal(await store.getActivePromoId(), null);
});

test('不能開啟不存在的優惠；開著的優惠已不存在時視為沒開', async () => {
  const store = await fresh();
  await assert.rejects(store.setActivePromo('ghost'), /找不到這個優惠/);
  await store.setMeta('activePromo', 'ghost');
  assert.equal(await store.getActivePromoId(), null);
});

test('deletePromo：從清單移除、關掉開關、清掉商品上的標記，其他商品不動', async () => {
  const store = await fresh();
  await store.savePromo(B2G1);
  await store.savePromo(NINETY);
  await store.setActivePromo('p1');
  await store.putProducts([Object.assign({}, TOTE, { promoId: 'p1' }), Object.assign({}, POUCH, { promoId: 'p2' })]);
  await store.deletePromo('p1');
  assert.deepEqual((await store.getPromos()).map(p => p.id), ['p2']);
  assert.equal(await store.getActivePromoId(), null);
  const products = await store.getAllProducts();
  assert.equal(products.find(p => p.id === 'a').promoId, null);
  assert.equal(products.find(p => p.id === 'b').promoId, 'p2');
});

test('deletePromo 刪掉沒開著的優惠時，開著的那個不受影響', async () => {
  const store = await fresh();
  await store.savePromo(B2G1);
  await store.savePromo(NINETY);
  await store.setActivePromo('p2');
  await store.deletePromo('p1');
  assert.equal(await store.getActivePromoId(), 'p2');
});

test('備份來回後，優惠清單、開關與商品上的標記都在', async () => {
  const source = await fresh();
  await source.savePromo(B2G1);
  await source.setActivePromo('p1');
  await source.putProduct(Object.assign({}, TOTE, { promoId: 'p1' }));
  const dump = JSON.parse(JSON.stringify(await source.exportAll()));
  const target = await fresh();
  await target.importAll(dump);
  assert.deepEqual((await target.getPromos()).map(p => p.name), ['買二送一']);
  assert.equal(await target.getActivePromoId(), 'p1');
  assert.equal((await target.getAllProducts())[0].promoId, 'p1');
});
