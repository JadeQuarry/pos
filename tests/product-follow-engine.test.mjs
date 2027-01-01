// 商品表自動跟上，和真的 App 程式一起測：
// 「裝置」跑的是 App 真的資料層與同步引擎；「Google」是假的環境（tests/gas-fake.mjs）裡跑的整支小程式（doPost、選單）。
// 裝置在 App 裡改商品、同步之後，試算表的「商品」分頁要自己變成和裝置上一樣。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct } from '../js/core.js';
import { createSync } from '../js/sync.js';
import { formatLinkCode } from '../js/sync-core.js';
import { loadScript } from './gas-fake.mjs';
import { gs } from './mock-cloud.mjs';

const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const SHEET = '商品';
const COL = { name: 0, barcode: 1, category: 2, price: 3, star: 4, promo: 5, del: 6, id: 7, base: 8 };
const T = new Date(2026, 11, 31, 10, 0, 0).getTime();

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 20, promoId: null, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '0012345', name: '束口收納袋', category: '收納', price: 880, stock: null, promoId: 'p1', createdAt: 2, updatedAt: 100 };
const CUP = { id: 'c', barcode: '', name: '隨行杯', category: '', price: 120, stock: 8, promoId: null, createdAt: 3, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };

// 一份試算表（已經執行過 setup）和一個時鐘。
function world() {
  const g = loadScript();
  g.api.setup();
  return { g: g, clock: { now: T }, code: formatLinkCode({ dep: DEP, key: g.props.KEY }) };
}

async function device(w, name) {
  const store = await openStore('pos-test', new IDBFactory());
  const box = { saved: null };
  const d = { store: store, name: name };
  d.sync = createSync({
    store: store,
    config: {
      get: () => (box.saved ? JSON.parse(JSON.stringify(box.saved)) : null),
      set: (value) => { box.saved = JSON.parse(JSON.stringify(value)); },
      clear: () => { box.saved = null; }
    },
    post: async (dep, body) => w.g.post(body).json,
    now: () => w.clock.now,
    setTimer: () => 0,
    clearTimer: () => {},
    isOnline: () => true
  });
  d.config = () => box.saved;
  d.products = async () => (await store.getAllProducts()).slice().sort((x, y) => (x.id < y.id ? -1 : 1));
  d.sale = (pairs, time) => {
    let cart = emptyCart();
    pairs.forEach(([product, qty]) => { cart = addProduct(cart, product, qty); });
    return store.createSale({ cart: cart, payMethod: '現金', paid: 100000, time: time });
  };
  return d;
}

// 申請 → 擁有人在「裝置-POS」分頁打勾 → 這台問到核准 → 完成連結。
async function linkUp(w, d) {
  const got = await d.sync.request(w.code, { name: d.name });
  assert.equal(got.state, 'pending');
  const row = w.g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === d.config().deviceId);
  assert.ok(row, '裝置分頁有這一台的申請');
  row[3] = '管理';
  row[0] = true;
  await d.sync.checkNow();
  assert.equal(d.sync.access().state, 'granted');
  const st = await d.sync.link(undefined, { mode: 'merge' });
  assert.equal(st.state, 'idle');
}

// 兩台已經連結的裝置（三個商品、一個優惠），而且擁有人已經按過「重新整理」建立了「商品」分頁。
async function setUp() {
  const w = world();
  const a = await device(w, '櫃台');
  await a.store.putProducts([TOTE, POUCH, CUP]);
  await a.store.savePromo(B2G1);
  await linkUp(w, a);
  const b = await device(w, '倉庫');
  await linkUp(w, b);
  w.g.api.productsRefresh();
  return { w: w, a: a, b: b };
}
const tick = (w, ms) => { w.clock.now += ms || 60000; };
const both = async (a, b) => { await a.sync.syncNow(); await b.sync.syncNow(); await a.sync.syncNow(); };
const text = (v) => (v === undefined ? '' : v);
// 表上有商品的列（品名、條碼、分類、牌價、常用、優惠名稱），照編號排。
function sheetRows(w) {
  return w.g.sheets[SHEET].cells.slice(1).filter((r) => r && r[COL.id])
    .map((r) => ({ id: r[COL.id], name: String(r[COL.name]).trim(), barcode: String(text(r[COL.barcode])).trim(), category: String(text(r[COL.category])).trim(), price: r[COL.price], star: r[COL.star] === true, promo: String(text(r[COL.promo])).trim() }))
    .sort((x, y) => (x.id < y.id ? -1 : 1));
}
// 一台裝置上的商品，寫成同樣的樣子（優惠換成名稱）。
async function deviceRows(d) {
  const promos = await d.store.getPromos();
  const nameOf = (id) => { const p = promos.find((one) => one.id === id); return p ? p.name : ''; };
  return (await d.products()).map((p) => ({ id: p.id, name: String(p.name).trim(), barcode: p.barcode ? String(p.barcode) : '', category: p.category ? String(p.category) : '', price: p.price, star: p.star === true, promo: p.promoId ? nameOf(p.promoId) : '' }));
}
const pending = (w) => gs.pendingProducts(w.g.sheets[SHEET].cells.slice(1).map((cells, n) => gs.readProductRow(Array.from({ length: 9 }, (x, c) => text((cells || [])[c])), n + 2)));
const rowOf = (w, id) => w.g.sheets[SHEET].cells.find((r, n) => n > 0 && r && r[COL.id] === id);

test('在 App 裡改牌價、品名、常用：同步之後，試算表的「商品」分頁自己變成和裝置上一樣', async () => {
  const { w, a, b } = await setUp();
  assert.deepEqual(sheetRows(w), await deviceRows(a), '一開始就一樣');
  tick(w);
  await a.store.putProduct(Object.assign({}, await a.products().then((list) => list[0]), { name: '大提袋', price: 400, updatedAt: w.clock.now }));
  await a.store.setProductStar('c', true, w.clock.now);
  await a.sync.syncNow();
  assert.deepEqual(sheetRows(w), await deviceRows(a));
  assert.deepEqual(rowOf(w, 'a').slice(0, 5), ['大提袋', '4710000000001', '提袋', 400, false]);
  assert.equal(rowOf(w, 'c')[COL.star], true);
  assert.equal(pending(w), 0);
  await b.sync.syncNow();
  assert.deepEqual(sheetRows(w), await deviceRows(b), '另一台收到的也和表上一樣');
  assert.deepEqual(w.g.ui.errors, []);
});

test('在 App 裡新增、刪除商品，改優惠的名稱、刪優惠：表都跟上', async () => {
  const { w, a, b } = await setUp();
  tick(w);
  await a.store.putProduct({ id: 'x1', barcode: '0099', name: '明信片', category: '紙品', price: 20, stock: null, promoId: 'p1', createdAt: w.clock.now, updatedAt: w.clock.now });
  await a.store.deleteProduct('c', w.clock.now);
  await a.sync.syncNow();
  assert.deepEqual(sheetRows(w).map((r) => r.id), ['a', 'b', 'x1']);
  assert.deepEqual(sheetRows(w), await deviceRows(a));
  assert.equal(rowOf(w, 'x1')[COL.barcode], '0099', '條碼開頭的 0 還在');
  tick(w);
  await a.store.savePromo(Object.assign({}, B2G1, { name: '買 2 送 1', updatedAt: w.clock.now }));
  await a.sync.syncNow();
  assert.deepEqual(sheetRows(w).map((r) => r.promo), ['', '買 2 送 1', '買 2 送 1']);
  assert.deepEqual(sheetRows(w), await deviceRows(a));
  tick(w);
  await a.store.deletePromo('p1', w.clock.now);
  await a.sync.syncNow();
  assert.deepEqual(sheetRows(w).map((r) => r.promo), ['', '', '']);
  assert.deepEqual(sheetRows(w), await deviceRows(a));
  assert.equal(Object.keys(w.g.sheets[SHEET].validations).length, 0, '沒有優惠了，下拉選單也拿掉');
  await b.sync.syncNow();
  assert.deepEqual(sheetRows(w), await deviceRows(b));
  assert.equal(pending(w), 0);
  assert.deepEqual(w.g.ui.errors, []);
});

test('結帳、作廢、改庫存不會動到「商品」分頁', async () => {
  const { w, a } = await setUp();
  const sheet = w.g.sheets[SHEET];
  const calls = JSON.stringify(sheet.calls);
  const cells = JSON.stringify(sheet.cells);
  tick(w);
  const sale = await a.sale([[TOTE, 2]], w.clock.now);
  await a.sync.syncNow();
  tick(w);
  await a.store.voidSale(sale.id, w.clock.now);
  await a.store.putProduct(Object.assign({}, TOTE, { stock: 50, updatedAt: 100 }));     // 只改庫存
  await a.sync.syncNow();
  assert.equal(JSON.stringify(sheet.cells), cells);
  assert.deepEqual(w.g.ui.errors, []);
  // 只改庫存時 App 也會送一份商品資料（裡面沒有庫存），所以表會被讀一次、但沒有東西要寫。
  assert.equal(JSON.parse(JSON.stringify(sheet.calls)).setValues, JSON.parse(calls).setValues);
});

test('擁有人在表上改牌價還沒送，手機同時改了同一個商品的品名：表上兩個都看得到；送出之後每一台都是兩邊的結果', async () => {
  const { w, a, b } = await setUp();
  rowOf(w, 'a')[COL.price] = 400;                       // 擁有人在表上改，還沒按送出
  tick(w);
  await a.store.putProduct(Object.assign({}, TOTE, { name: '大提袋', updatedAt: w.clock.now }));
  await a.sync.syncNow();
  assert.deepEqual(rowOf(w, 'a').slice(0, 4), ['大提袋', '4710000000001', '提袋', 400]);
  assert.equal(pending(w), 1);
  tick(w);
  w.g.ui.answers.push(true);
  w.g.api.productsSend();
  assert.match(w.g.ui.alerts[w.g.ui.alerts.length - 2], /大提袋：牌價 \$350 → \$400/);
  await both(a, b);
  for (const d of [a, b]) {
    const p = (await d.products()).find((one) => one.id === 'a');
    assert.deepEqual([p.name, p.price], ['大提袋', 400], d.name);
  }
  assert.equal((await a.products()).find((one) => one.id === 'a').stock, 20, '庫存不受影響');
  assert.deepEqual(sheetRows(w), await deviceRows(b));
  assert.equal(pending(w), 0);
});

test('亂數：兩台裝置輪流在 App 裡亂改商品與優惠，每次同步完，表上的商品都和裝置上一模一樣', async () => {
  const { w, a, b } = await setUp();
  let seed = 20261231;
  const rnd = () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  let made = 0;
  for (let round = 0; round < 60; round++) {
    const d = pick([a, b]);
    tick(w, 5000);
    const list = await d.products();
    const promos = await d.store.getPromos();
    const what = Math.floor(rnd() * 8);
    if (what === 0 && list.length > 0) await d.store.putProduct(Object.assign({}, pick(list), { price: Math.floor(rnd() * 30) * 10, updatedAt: w.clock.now }));
    if (what === 1 && list.length > 0) await d.store.putProduct(Object.assign({}, pick(list), { name: pick(['提袋', '杯子', '=公式', '+加號', '筆記本']) + round, category: pick(['', '袋', '杯']), updatedAt: w.clock.now }));
    if (what === 2 && list.length > 0) { const p = pick(list); await d.store.setProductStar(p.id, p.star !== true, w.clock.now); }
    if (what === 3 && list.length > 2) await d.store.deleteProduct(pick(list).id, w.clock.now);
    if (what === 4) { made += 1; await d.store.putProduct({ id: 'r' + made, barcode: rnd() < 0.5 ? '00' + made : '', name: '新品' + made, category: pick(['', '袋']), price: 50, stock: null, promoId: promos.length > 0 && rnd() < 0.5 ? pick(promos).id : null, createdAt: w.clock.now, updatedAt: w.clock.now }); }
    if (what === 5 && list.length > 0) await d.store.putProduct(Object.assign({}, pick(list), { promoId: promos.length > 0 && rnd() < 0.7 ? pick(promos).id : null, updatedAt: w.clock.now }));
    if (what === 6) {
      if (promos.length > 0 && rnd() < 0.5) await d.store.savePromo(Object.assign({}, pick(promos), { name: pick(['買二送一', '買 2 送 1', '+1 優惠', '滿額折']) , updatedAt: w.clock.now }));
      else await d.store.savePromo({ id: 'q' + round, name: '優惠' + round, type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: w.clock.now, updatedAt: w.clock.now });
    }
    if (what === 7 && promos.length > 0) await d.store.deletePromo(pick(promos).id, w.clock.now);
    await both(a, b);
    assert.deepEqual(await deviceRows(a), await deviceRows(b), '第 ' + round + ' 輪：兩台一致');
    assert.deepEqual(sheetRows(w), await deviceRows(a), '第 ' + round + ' 輪：表和裝置一致');
    assert.equal(pending(w), 0, '第 ' + round + ' 輪：表上沒有憑空多出待送的修改');
  }
  assert.deepEqual(w.g.ui.errors, []);
  assert.ok(sheetRows(w).length > 0);
});
