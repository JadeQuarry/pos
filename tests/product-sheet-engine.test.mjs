// 商品表和真的 App 程式一起測：擁有人在表上改商品、送出之後，各台裝置同步收到的結果對不對。
// 「表」這一邊跑的是小程式裡同一份規則（readCatalog、planProducts、appendDocs），log 是 tests/mock-cloud.mjs 的假雲端；
// 「裝置」這一邊跑的是 App 真的資料層與同步引擎。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct } from '../js/core.js';
import { createSync } from '../js/sync.js';
import { formatLinkCode } from '../js/sync-core.js';
import { createCloud, gs } from './mock-cloud.mjs';

const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const T = new Date(2026, 11, 31, 10, 0, 0).getTime();

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 20, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '4710000000002', name: '束口收納袋', category: '收納', price: 880, stock: null, createdAt: 2, updatedAt: 100 };
const CUP = { id: 'c', barcode: '', name: '隨行杯', category: '', price: 120, stock: 8, createdAt: 3, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
const COL = { name: 0, barcode: 1, category: 2, price: 3, star: 4, promo: 5, del: 6, id: 7, base: 8 };

function world() {
  const clock = { now: T };
  return { clock, cloud: createCloud({ key: KEY, now: () => clock.now, approve: 'auto' }) };
}

async function device(w) {
  const store = await openStore('pos-test', new IDBFactory());
  const box = { saved: null };
  const d = { store: store, online: true, clockSkew: 0 };
  d.sync = createSync({
    store: store,
    config: {
      get: () => (box.saved ? JSON.parse(JSON.stringify(box.saved)) : null),
      set: (value) => { box.saved = JSON.parse(JSON.stringify(value)); },
      clear: () => { box.saved = null; }
    },
    post: async (dep, body) => {
      if (!d.online) throw new Error('offline');
      return w.cloud.handle(body);
    },
    now: () => w.clock.now + d.clockSkew,
    setTimer: () => 0,
    clearTimer: () => {},
    isOnline: () => d.online
  });
  d.products = async () => (await store.getAllProducts()).slice().sort((x, y) => (x.id < y.id ? -1 : 1));
  d.product = async (id) => (await store.getAllProducts()).find((p) => p.id === id) || null;
  d.byName = async (name) => (await store.getAllProducts()).find((p) => p.name === name) || null;
  d.sale = (pairs, time) => {
    let cart = emptyCart();
    pairs.forEach(([product, qty]) => { cart = addProduct(cart, product, qty); });
    return store.createSale({ cart: cart, payMethod: '現金', paid: 100000, time: time });
  };
  return d;
}

// 兩台已經連結、資料一樣的裝置：三個商品、一個優惠。
async function pair(w) {
  const a = await device(w);
  await a.store.putProducts([TOTE, POUCH, CUP]);
  await a.store.savePromo(B2G1);
  await a.sync.link(CODE, { mode: 'merge' });
  const b = await device(w);
  await b.sync.link(CODE, { mode: 'merge' });
  return { a, b };
}
const both = async (a, b) => { await a.sync.syncNow(); await b.sync.syncNow(); await a.sync.syncNow(); };

// 表：「重新整理」——照 log 現在的樣子畫出每一列的儲存格（keep：表上原本的順序）。
function draw(w, keep) {
  const catalog = gs.readCatalog(w.cloud.archiveEnv());
  const cells = gs.orderProducts(keep || [], catalog).map((p) => gs.productCells(p, catalog.promoNames()));
  cells.of = (id) => cells.find((row) => row[COL.id] === id);
  return cells;
}
// 表：「把修改送到各台」——和小程式做的一樣：重讀 log、算計畫、寫進 log 最後。
let made = 0;
function send(w, cells) {
  const env = w.cloud.archiveEnv();
  const plan = gs.planProducts(cells.map((row, n) => gs.readProductRow(row, n + 2)), gs.readCatalog(env), env.now(), () => 'g' + String(++made).padStart(19, '0'));
  assert.deepEqual(plan.errors, []);
  gs.appendDocs(env, plan.docs);
  return plan;
}
const fresh = (name, price) => [name, '', '', price, false, '', false, '', ''];

test('表上改牌價、設常用、選優惠、加新商品、刪商品：各台同步後都一樣；庫存沒被動到；新商品不管庫存、可以結帳', async () => {
  const w = world();
  const { a, b } = await pair(w);
  await a.sale([[TOTE, 3]], T + 1000);
  await both(a, b);
  assert.equal((await b.product('a')).stock, 17);

  w.clock.now = T + 60000;
  const cells = draw(w);
  assert.deepEqual(cells.map((row) => row[COL.name]), ['隨行杯', '帆布提袋', '束口收納袋'], '第一次畫：照分類、品名排');
  cells.of('a')[COL.price] = 400;
  cells.of('a')[COL.star] = true;
  cells.of('b')[COL.promo] = '買二送一';
  cells.of('c')[COL.del] = true;
  cells.push(fresh('明信片', 20));
  const before = w.cloud.rows.length;
  const plan = send(w, cells);
  assert.deepEqual([plan.changed, plan.added, plan.removed], [2, 1, 1]);
  assert.equal(w.cloud.rows.length, before + 4);
  assert.equal(w.cloud.docAt(before + 1).dev, '表', 'log 的裝置欄寫「表」');

  await both(a, b);
  for (const d of [a, b]) {
    assert.deepEqual((await d.products()).map((p) => p.name), ['帆布提袋', '束口收納袋', '明信片']);
    const tote = await d.product('a');
    assert.deepEqual([tote.price, tote.star, tote.stock, tote.category, tote.barcode], [400, true, 17, '提袋', '4710000000001']);
    assert.equal((await d.product('b')).promoId, 'p1');
    assert.equal(await d.product('c'), null);
    const card = await d.byName('明信片');
    assert.deepEqual([card.price, card.stock, card.promoId, card.barcode, card.category], [20, null, null, '', '']);
    assert.deepEqual([d.sync.status().state, d.sync.status().error, d.sync.status().skipped], ['idle', '', []]);
    assert.equal(d.sync.status().pending, 0, '收到表上的修改，裝置不會又把它傳回去');
  }
  assert.deepEqual(await a.products(), await b.products());

  // 新商品在裝置上可以結帳；另一台看得到這筆交易。
  const card = await b.byName('明信片');
  const sale = await b.sale([[card, 2]], T + 120000);
  assert.equal(sale.total, 40);
  await both(b, a);
  assert.deepEqual((await a.store.getAllSales()).map((s) => s.total).sort((x, y) => x - y), [40, 1050]);
  assert.equal((await a.byName('明信片')).stock, null);
});

test('表是照舊的樣子畫的；之後一台改了同一個商品的分類與庫存，表上只改牌價：送出後三樣都留下', async () => {
  const w = world();
  const { a, b } = await pair(w);
  const cells = draw(w);                                   // 擁有人先打開了表
  w.clock.now = T + 5000;
  await a.store.putProduct(Object.assign({}, TOTE, { category: '袋子', stock: 50, updatedAt: T + 5000 }));
  await both(a, b);
  w.clock.now = T + 60000;
  cells.of('a')[COL.price] = 400;                          // 表上還是舊的分類
  assert.equal(cells.of('a')[COL.category], '提袋');
  send(w, cells);
  await both(a, b);
  for (const d of [a, b]) {
    const tote = await d.product('a');
    assert.deepEqual([tote.price, tote.category, tote.stock], [400, '袋子', 50]);
  }
});

test('表上沒改的商品，別台改了：送出不會把別台的修改蓋回去（什麼都不送）', async () => {
  const w = world();
  const { a, b } = await pair(w);
  const cells = draw(w);
  w.clock.now = T + 5000;
  await b.store.putProduct(Object.assign({}, POUCH, { price: 900, updatedAt: T + 5000 }), { keepStock: true });
  await both(b, a);
  const before = w.cloud.rows.length;
  w.clock.now = T + 60000;
  const plan = send(w, cells);
  assert.deepEqual(plan.docs, []);
  assert.equal(w.cloud.rows.length, before);
  await both(a, b);
  assert.equal((await a.product('b')).price, 900);
});

test('裝置的時鐘比雲端快十分鐘：它改過的商品，表上再改還是會被各台收下', async () => {
  const w = world();
  const { a, b } = await pair(w);
  a.clockSkew = 600000;
  await a.store.putProduct(Object.assign({}, TOTE, { name: '大帆布提袋', updatedAt: T + 600000 }), { keepStock: true });
  await both(a, b);
  w.clock.now = T + 1000;                                  // 雲端的時間比那一次修改還早
  const cells = draw(w);
  assert.equal(cells.of('a')[COL.name], '大帆布提袋');
  cells.of('a')[COL.price] = 400;
  const plan = send(w, cells);
  assert.equal(plan.docs[0].a, T + 600001);
  await both(a, b);
  for (const d of [a, b]) {
    const tote = await d.product('a');
    assert.deepEqual([tote.name, tote.price, tote.stock], ['大帆布提袋', 400, 20]);
  }
});

test('表上送出之後，裝置再改同一個商品：以後改的為準；重新整理後表上是裝置改的樣子，而且沒有待送的修改', async () => {
  const w = world();
  const { a, b } = await pair(w);
  w.clock.now = T + 1000;
  const cells = draw(w);
  cells.of('a')[COL.price] = 400;
  send(w, cells);
  await both(a, b);
  w.clock.now = T + 5000;
  await b.store.putProduct(Object.assign({}, await b.product('a'), { price: 450, updatedAt: T + 5000 }), { keepStock: true });
  await both(b, a);
  assert.equal((await a.product('a')).price, 450);
  const again = draw(w, cells.map((row) => row[COL.id]));
  assert.equal(again.of('a')[COL.price], 450);
  assert.deepEqual(again.map((row) => row[COL.id]), cells.map((row) => row[COL.id]), '順序照表上原本的');
  assert.equal(gs.pendingProducts(again.map((row, n) => gs.readProductRow(row, n + 2))), 0);
  assert.deepEqual(send(w, again).docs, []);
});

test('表上刪掉的商品：各台同步後消失，以前的交易還在；一台離線時賣了它，連上後交易照樣保留、不會出錯', async () => {
  const w = world();
  const { a, b } = await pair(w);
  await a.sale([[TOTE, 2]], T + 1000);
  await both(a, b);
  b.online = false;
  await b.sale([[TOTE, 1]], T + 2000);                     // 離線的那台還在賣
  w.clock.now = T + 60000;
  const cells = draw(w);
  cells.of('a')[COL.del] = true;
  send(w, cells);
  await a.sync.syncNow();
  assert.equal(await a.product('a'), null);
  b.online = true;
  await both(b, a);
  for (const d of [a, b]) {
    assert.equal(await d.product('a'), null);
    assert.deepEqual((await d.store.getAllSales()).map((s) => s.items[0].name + '×' + s.items[0].qty).sort(), ['帆布提袋×1', '帆布提袋×2']);
    assert.deepEqual([d.sync.status().state, d.sync.status().error, d.sync.status().skipped], ['idle', '', []]);
    assert.equal(d.sync.status().pending, 0);
  }
  // 之後在表上重新加一個同名、同條碼的：是另一個商品（新的編號），各台都收得到。
  w.clock.now = T + 120000;
  const next = draw(w, cells.map((row) => row[COL.id]));
  assert.equal(next.of('a'), undefined);
  next.push(['帆布提袋', '4710000000001', '提袋', 350, false, '', false, '', '']);
  send(w, next);
  await both(a, b);
  const back = await a.byName('帆布提袋');
  assert.notEqual(back.id, 'a');
  assert.deepEqual([back.price, back.stock], [350, null]);
  assert.deepEqual(await a.products(), await b.products());
});

test('表上加了很多新商品（一次超過裝置一批收的數量）：裝置分批收完，一個不少', async () => {
  const w = world();
  const { a, b } = await pair(w);
  w.clock.now = T + 60000;
  const cells = draw(w);
  for (let n = 1; n <= 620; n++) cells.push(['新品 ' + n, String(4719000000000 + n), '批次', n, false, '', false, '', '']);
  const plan = send(w, cells);
  assert.equal(plan.added, 620);
  await both(a, b);
  for (const d of [a, b]) {
    const list = await d.products();
    assert.equal(list.length, 623);
    assert.equal(list.filter((p) => p.category === '批次').length, 620);
    assert.deepEqual([d.sync.status().state, d.sync.status().error, d.sync.status().skipped], ['idle', '', []]);
  }
});
