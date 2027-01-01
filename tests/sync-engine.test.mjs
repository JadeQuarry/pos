process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct } from '../js/core.js';
import { createSync } from '../js/sync.js';
import { formatLinkCode, PUSH_LIMIT, PULL_LIMIT } from '../js/sync-core.js';
import { createCloud } from './mock-cloud.mjs';

// 測試用的假部署編號與假鑰匙。
const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const T = new Date(2026, 11, 29, 10, 0, 0).getTime();

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 20, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '4710000000002', name: '束口收納袋', category: '收納', price: 880, stock: null, createdAt: 2, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };

function cartOf(pairs) {
  let cart = emptyCart();
  pairs.forEach(([product, qty]) => { cart = addProduct(cart, product, qty); });
  return cart;
}

// 這個檔測的是連結之後的同步規則，兩種小程式都要成立，所以整份會跑兩次：
// 平常對新版小程式（一申請就當作擁有人已經打勾）；tests/sync-engine-legacy.test.mjs 設了 POS_CLOUD=legacy，
// 對 1.3.2 的舊小程式再跑一次。申請、等待、核准、取消的流程在 tests/approve-engine.test.mjs。
const LEGACY = process.env.POS_CLOUD === 'legacy';
const ONLY_LEGACY = LEGACY ? {} : { skip: '只有舊版小程式才有這個行為' };
// tests/sync-engine-15.test.mjs 設了 POS_CLOUD=1.5：對 1.5 的小程式（不懂封存與世代）再跑一次，
// 確認 1.6.0 的 App 多送的那一項不會讓還沒更新的小程式出錯。
const V15 = process.env.POS_CLOUD === '1.5';

// 一個測試世界：一個假雲端、一個大家共用的時鐘。
function world() {
  const clock = { now: T };
  const cloud = createCloud(LEGACY ? { key: KEY, now: () => clock.now, legacy: true } : { key: KEY, now: () => clock.now, approve: 'auto', script: V15 ? '1.5' : undefined });
  return { clock, cloud };
}

// 一台裝置：自己的資料庫、自己的設定、自己的計時器（測試手動觸發）。
// from：傳入之前的裝置，表示「同一台重新開啟 App」——同一個資料庫與設定，資料層和引擎是新的。
async function device(w, from) {
  const idb = from ? from.idb : new IDBFactory();
  const box = from ? from.box : { saved: null };
  const store = await openStore('pos-test', idb);
  const timers = [];
  let nextId = 1;
  const d = { store: store, timers: timers, online: true, posts: 0, clockSkew: 0, idb: idb, box: box };
  d.sync = createSync({
    store: store,
    config: {
      get: () => (box.saved ? JSON.parse(JSON.stringify(box.saved)) : null),
      set: (value) => { box.saved = JSON.parse(JSON.stringify(value)); },
      clear: () => { box.saved = null; }
    },
    post: async (dep, body) => {
      d.posts += 1;
      if (!d.online) throw new Error('offline');
      assert.equal(dep, DEP);
      return w.cloud.handle(body);
    },
    now: () => w.clock.now + d.clockSkew,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ id: id, fn: fn, ms: ms }); return id; },
    clearTimer: (id) => { const n = timers.findIndex((t) => t.id === id); if (n >= 0) timers.splice(n, 1); },
    isOnline: () => d.online
  });
  d.config = () => box.saved;
  // 觸發排定的下一次同步，並等它做完。
  d.fire = async () => { const t = timers.shift(); assert.ok(t, '沒有排定的同步'); await t.fn(); };
  d.sale = (pairs, time) => store.createSale({ cart: cartOf(pairs), payMethod: '現金', paid: 100000, time: time });
  d.stock = async (id) => (await store.getAllProducts()).find((p) => p.id === id).stock;
  return d;
}

async function linkedPair(w) {
  const a = await device(w);
  await a.store.putProducts([TOTE, POUCH]);
  await a.sync.link(CODE, { mode: 'merge' });
  const b = await device(w);
  await b.sync.link(CODE, { mode: 'merge' });
  return { a, b };
}

const snapshot = async (d) => {
  const all = await d.store.exportAll();
  return {
    products: all.products.slice().sort((x, y) => (x.id < y.id ? -1 : 1)),
    sales: all.sales.map((s) => [s.id, s.no, s.total, s.voided]),
    promos: await d.store.getPromos(),
    active: await d.store.getActivePromoId(),
    shop: await d.store.getMeta('shopName', '')
  };
};

// ---------- 連結 ----------

test('還沒連結：狀態是關閉，結帳不會連到雲端', async () => {
  const w = world();
  const a = await device(w);
  await a.sync.start();
  assert.deepEqual(a.sync.status(), { state: 'off', pending: 0, lastSyncAt: null, error: '', errorCode: '', clockOff: false, device: null, skipped: [], progress: null, cloudRows: 0, held: 0, floor: 0 });
  assert.equal(a.sync.linked(), false);
  assert.equal(a.sync.linkCode(), '');
  await a.store.putProduct(TOTE);
  await a.sale([[TOTE, 1]], T);
  assert.equal(a.posts, 0);
  assert.equal(a.timers.length, 0);
  assert.equal(w.cloud.rows.length, 0);
});

test('第一台連結：原有的商品、交易、優惠、設定全部上傳；第二台連結後拿到一模一樣的資料', async () => {
  const w = world();
  const a = await device(w);
  await a.store.putProducts([TOTE, POUCH]);
  await a.store.savePromo(B2G1);
  await a.store.setActivePromo('p1');
  await a.store.setMeta('shopName', '小店');
  const s1 = await a.sale([[TOTE, 2]], T - 5000);
  const s2 = await a.sale([[TOTE, 1], [POUCH, 1]], T - 4000);
  await a.store.voidSale(s2.id, T - 3000);
  assert.equal(await a.stock('a'), 18);

  const result = await a.sync.link(CODE, { mode: 'merge' });
  assert.equal(result.state, 'idle');
  assert.equal(result.pending, 0);
  assert.deepEqual(result.device, { no: 1, code: 'A' });
  assert.equal(a.sync.linked(), true);
  assert.equal(await a.sync.shareCode(), CODE);
  assert.equal(a.sync.linkCode(), LEGACY ? CODE : '', '新版小程式的連結碼不留在這台');
  assert.equal(a.sync.status().lastSyncAt, T);
  // 2 商品＋2 庫存＋1 優惠＋2 交易＋2 設定
  assert.equal(w.cloud.rows.length, 9);
  assert.deepEqual(a.config(), LEGACY
    ? { dep: DEP, key: KEY, deviceId: a.config().deviceId, no: 1, code: 'A', fresh: false }
    : { v: 2, dep: DEP, deviceId: a.config().deviceId, secret: a.config().secret, no: 1, code: 'A', fresh: false, name: '裝置' });

  const b = await device(w);
  const linked = await b.sync.link(CODE, { mode: 'merge' });
  assert.deepEqual(linked.device, { no: 2, code: 'B' });
  assert.deepEqual(await snapshot(b), await snapshot(a));
  assert.equal(await b.stock('a'), 18);
  assert.equal(await b.stock('b'), null);
  assert.equal(w.cloud.rows.length, 9, '第二台不會把剛下載的資料再傳一次');
  assert.deepEqual((await b.store.getAllSales()).map((s) => s.id), [s1.id, s2.id]);
});

test('連結碼不對、鑰匙不對、連不上：連結失敗並說明原因，這台維持沒連結', async () => {
  const w = world();
  const a = await device(w);
  // 錯誤帶代碼（code），畫面用它決定要怎麼說明
  await assert.rejects(() => a.sync.link('亂打的', { mode: 'merge' }), (e) => e.code === 'format' && /連結碼不對/.test(e.message));
  const wrong = formatLinkCode({ dep: DEP, key: 'wrongwrongwrongwrong' });
  await assert.rejects(() => a.sync.link(wrong, { mode: 'merge' }), (e) => (LEGACY ? e.code === 'key' && /鑰匙/.test(e.message) : e.code === 'invite' && /連結碼不對/.test(e.message)));
  await assert.rejects(() => a.sync.cloudInfo(wrong), (e) => e.code === (LEGACY ? 'key' : 'invite'));
  a.online = false;
  await assert.rejects(() => a.sync.link(CODE, { mode: 'merge' }), (e) => e.code === 'network' && /連不上雲端/.test(e.message));
  await assert.rejects(() => a.sync.cloudInfo(CODE), (e) => e.code === 'network');
  assert.equal(a.sync.linked(), false);
  assert.equal(a.sync.status().state, 'off');
  assert.equal(a.store.getSync(), null);
  assert.equal(w.cloud.rows.length, 0);
});

test('cloudInfo：連結前先問雲端有沒有資料', async () => {
  const w = world();
  const a = await device(w);
  assert.deepEqual(await a.sync.cloudInfo(CODE), { rows: 0 });
  await a.store.putProducts([TOTE]);
  await a.sync.link(CODE, { mode: 'merge' });
  const b = await device(w);
  assert.deepEqual(await b.sync.cloudInfo(CODE), { rows: 2 });
  assert.equal(b.sync.linked(), false);
  await assert.rejects(() => b.sync.cloudInfo('亂打的'), /連結碼不對/);
});

test('第二台原本有資料——合併：兩邊的都留；取代：這台只剩雲端的', async () => {
  const w = world();
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await a.sync.link(CODE, { mode: 'merge' });

  const b = await device(w);
  const own = { id: 'z', barcode: '4719999999999', name: '這台自己的', category: '', price: 50, stock: 3, createdAt: 5, updatedAt: 5 };
  await b.store.putProduct(own);
  await b.sale([[own, 1]], T - 100);
  await b.sync.link(CODE, { mode: 'merge' });
  assert.deepEqual((await b.store.getAllProducts()).map((p) => p.id).sort(), ['a', 'z']);
  assert.equal((await b.store.getAllSales()).length, 1);
  await a.sync.syncNow();
  assert.deepEqual((await a.store.getAllProducts()).map((p) => p.id).sort(), ['a', 'z']);
  assert.equal(await a.stock('z'), 2);

  const c = await device(w);
  const gone = { id: 'y', barcode: '', name: '要被取代的', category: '', price: 1, stock: 1, createdAt: 6, updatedAt: 6 };
  await c.store.putProduct(gone);
  await c.sale([[gone, 1]], T - 50);
  await c.store.setMeta('sound', false);
  await c.store.setMeta('barcodeSeq', 7);
  await c.sync.link(CODE, { mode: 'replace' });
  assert.deepEqual((await c.store.getAllProducts()).map((p) => p.id).sort(), ['a', 'z']);
  assert.deepEqual((await c.store.getAllSales()).map((s) => s.no), ['20261229-0001'], '只剩雲端那一筆（第二台賣的）');
  assert.equal(await c.store.getMeta('sound', true), false, '這台自己的設定不受影響');
  assert.equal(await c.store.getMeta('barcodeSeq', 0), 7);
  assert.equal((await c.sale([[TOTE, 1]], T + 10)).no, '20261229-C0002', '當日流水號接著編');
});

// ---------- 平常的同步 ----------

test('一台結帳，另一台同步後看到同一筆交易，庫存也一樣；單號帶各自的裝置代號', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  const sa = await a.sale([[TOTE, 3]], T + 1000);
  assert.equal(sa.no, '20261229-A0001');
  assert.equal(await a.store.countDirty(), 1);
  await a.sync.syncNow();
  assert.equal(a.sync.status().pending, 0);
  await b.sync.syncNow();
  assert.deepEqual((await b.store.getAllSales()).map((s) => s.no), ['20261229-A0001']);
  assert.equal(await b.stock('a'), 17);
  const sb = await b.sale([[TOTE, 1]], T + 2000);
  assert.equal(sb.no, '20261229-B0001');
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(await a.stock('a'), 16);
  assert.deepEqual(await snapshot(a), await snapshot(b));
});

test('兩台各自離線賣同一個商品，連上後兩邊庫存相同，等於原本的數量減掉兩台賣出的總和（審查重點 1）', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  a.online = false;
  b.online = false;
  await a.sale([[TOTE, 2]], T + 1000);
  await b.sale([[TOTE, 5]], T + 1100);
  await a.sale([[TOTE, 1]], T + 1200);
  const bs = await b.sale([[TOTE, 4]], T + 1300);
  await b.store.voidSale(bs.id, T + 1400);
  assert.equal(await a.stock('a'), 17);
  assert.equal(await b.stock('a'), 15);
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'offline');
  a.online = true;
  b.online = true;
  await b.sync.syncNow();
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.equal(await a.stock('a'), 12);
  assert.equal(await b.stock('a'), 12);
  assert.deepEqual(await snapshot(a), await snapshot(b));
});

test('雲端收到了但回應在半路不見：下次重送，別台的交易與庫存只算一次（審查重點 2）', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  await a.sale([[TOTE, 2]], T + 1000);
  w.cloud.loseNext(1);
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'error');
  assert.equal(a.sync.status().error, '連不上雲端');
  assert.equal(a.sync.status().errorCode, 'network');
  assert.equal(a.sync.status().pending, 1);
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.sync.status().errorCode, '');
  assert.equal(a.sync.status().pending, 0);
  await b.sync.syncNow();
  assert.equal((await b.store.getAllSales()).length, 1);
  assert.equal(await b.stock('a'), 18);
  assert.equal(await a.stock('a'), 18);
});

test('離線時照常結帳，待上傳累計；恢復連線後自動補齊（審查重點 3）', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  a.online = false;
  await a.sale([[TOTE, 1]], T + 1000);
  await a.sale([[TOTE, 1]], T + 2000);
  assert.equal(a.timers.length, 1, '有變動後會排一次同步');
  assert.equal(a.timers[0].ms, 2000);
  await a.fire();
  assert.equal(a.sync.status().state, 'offline');
  assert.equal(a.sync.status().pending, 2);
  assert.equal(a.timers.length, 1, '失敗後會排重試');
  a.online = true;
  await a.fire();
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.sync.status().pending, 0);
  await b.sync.syncNow();
  assert.equal(await b.stock('a'), 18);
});

test('連續失敗時重試間隔是 5 秒、15 秒、1 分鐘、5 分鐘，之後維持 5 分鐘；成功後回到每分鐘一次', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  a.online = false;
  await a.sale([[TOTE, 1]], T + 1000);
  const seen = [];
  for (let n = 0; n < 6; n++) {
    await a.fire();
    seen.push(a.timers[0].ms);
    assert.equal(a.timers.length, 1);
  }
  assert.deepEqual(seen, [5000, 15000, 60000, 300000, 300000, 300000]);
  a.online = true;
  await a.fire();
  assert.equal(a.sync.status().state, 'idle');
  assert.deepEqual(a.timers.map((t) => t.ms), [60000]);
});

test('start：已連結的裝置重新開啟後，單號照樣帶裝置代號、變動照樣待上傳，並立刻接著同步', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  await b.sale([[TOTE, 2]], T + 500);
  await b.sync.syncNow();

  const again = await device(w, a);
  assert.equal(again.store.getSync(), null, '剛開啟、還沒 start 之前不知道自己連結過');
  await again.sync.start();
  assert.equal(again.sync.linked(), true);
  assert.deepEqual(again.store.getSync(), { no: 1, code: 'A' });
  assert.deepEqual(again.sync.status().device, { no: 1, code: 'A' });
  assert.deepEqual(again.timers.map((t) => t.ms), [0], 'start 之後馬上排一次同步');
  await again.fire();
  assert.equal(again.sync.status().state, 'idle');
  assert.equal(await again.stock('a'), 18);

  const s = await again.sale([[TOTE, 1]], T + 1000);
  assert.equal(s.no, '20261229-A0001');
  assert.equal(await again.store.countDirty(), 1);
  assert.deepEqual(again.timers.map((t) => t.ms), [2000], '本機有變動後約 2 秒同步');
  await again.fire();
  await b.sync.syncNow();
  assert.equal(await b.stock('a'), 17);
});

test('start：沒連結過的裝置什麼都不做', async () => {
  const w = world();
  const a = await device(w);
  await a.sync.start();
  assert.equal(a.sync.linked(), false);
  assert.equal(a.store.getSync(), null);
  assert.equal(a.timers.length, 0);
  assert.equal(a.posts, 0);
});

test('鑰匙被重設：狀態變成失敗並說明要重新連結，資料不動，也不再自動重試', ONLY_LEGACY, async () => {
  const w = world();
  const { a } = await linkedPair(w);
  await a.sale([[TOTE, 1]], T + 1000);
  w.cloud.setKey('anotherkeyANOTHERKEY0000');
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'error');
  assert.equal(a.sync.status().error, '連結已失效，請重新連結');
  assert.equal(a.sync.status().errorCode, 'key');
  assert.equal(a.sync.status().pending, 1);
  assert.equal(a.timers.length, 0);
  assert.equal((await a.store.getAllSales()).length, 1);
  assert.equal(a.sync.linked(), true);
});

test('雲端不認得這台（裝置名單被清掉）：自動重新登記後繼續同步', ONLY_LEGACY, async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  w.cloud.devices.length = 0;
  await a.sale([[TOTE, 1]], T + 1000);
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.sync.status().pending, 0);
  assert.equal(w.cloud.devices.length, 1);
  await b.sync.syncNow();
  assert.equal(await b.stock('a'), 19);
});

test('解除連結後結帳不再標成待上傳；重新連結後，這段期間的交易會補上雲端', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  const id = a.config().deviceId;
  a.online = false;
  await a.sale([[TOTE, 1]], T + 800);
  assert.equal(await a.store.countDirty(), 1);
  await a.sync.unlink();
  a.online = true;
  assert.equal(await a.store.countDirty(), 0, '解除連結後不留待上傳的記號');
  assert.equal(await a.store.getCursor(), 0);
  assert.equal(a.sync.linked(), false);
  assert.equal(a.sync.status().state, 'off');
  assert.equal(a.store.getSync(), null);
  // 解除連結後只留這台的身分（新版小程式多留裝置密碼與是哪一支小程式，連回來才是同一台）。
  assert.equal(a.config().deviceId, id);
  assert.deepEqual(Object.keys(a.config()).sort(), LEGACY ? ['deviceId'] : ['deviceId', 'dep', 'secret'].sort());
  const s = await a.sale([[TOTE, 2]], T + 1000);
  assert.equal(s.no, '20261229-0002');
  assert.equal(await a.store.countDirty(), 0);
  assert.equal(a.timers.length, 0);

  await b.sale([[TOTE, 1]], T + 1500);
  await b.sync.syncNow();

  const back = await a.sync.link(CODE, { mode: 'merge' });
  assert.deepEqual(back.device, { no: 1, code: 'A' }, '同一台裝置重新連結，代號不變');
  await b.sync.syncNow();
  assert.equal((await b.store.getAllSales()).length, 3, '解除前沒傳到的、解除期間賣的，重新連結後都補上');
  assert.equal(await a.stock('a'), 16);
  assert.equal(await b.stock('a'), 16);
});

test('unlink 的 forget：連這台的識別碼也丟掉（清除全部資料時用），之後再連結會拿到新的代號', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  await a.sync.unlink({ forget: true });
  assert.equal(a.config(), null);
  const back = await a.sync.link(CODE, { mode: 'merge' });
  assert.deepEqual(back.device, { no: 3, code: 'C' });
  // 還沒連結的裝置呼叫 unlink：不出錯；沒說要丟就保留識別碼
  const c = await device(w);
  await c.sync.cloudInfo(CODE);
  const id = c.config().deviceId;
  await c.sync.unlink();
  assert.equal(c.config().deviceId, id);
  assert.equal(c.sync.linked(), false);
  await c.sync.unlink({ forget: true });
  assert.equal(c.config(), null);
  assert.equal(b.sync.linked(), true);
});

test('資料很多時分批：一次最多上傳 ' + PUSH_LIMIT + ' 份、下載 ' + PULL_LIMIT + ' 列，直到全部做完', async () => {
  const w = world();
  const a = await device(w);
  const many = [];
  for (let n = 0; n < 320; n++) many.push({ id: 'm' + String(n).padStart(4, '0'), barcode: '', name: '商品' + n, category: '', price: n + 1, stock: n, createdAt: n + 1, updatedAt: n + 1 });
  await a.store.putProducts(many);
  await a.sync.link(CODE, { mode: 'merge' });
  assert.equal(w.cloud.rows.length, 640);
  const pushes = w.cloud.calls.filter((c) => c.op === 'sync' && c.docs && c.docs.length > 0);
  assert.equal(pushes.length, 7);
  assert.ok(pushes.every((c) => c.docs.length <= PUSH_LIMIT));

  const b = await device(w);
  const before = w.cloud.calls.length;
  await b.sync.link(CODE, { mode: 'merge' });
  const pulls = w.cloud.calls.slice(before).filter((c) => c.op === 'sync');
  assert.ok(pulls.length >= 2);
  assert.equal((await b.store.getAllProducts()).length, 320);
  assert.equal(await b.stock('m0319'), 319);
  assert.equal(w.cloud.rows.length, 640);
});

test('已連結的裝置一次同步要收的資料超過 ' + PULL_LIMIT + ' 列：同一次同步內分批收完', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  const many = [];
  for (let n = 0; n < 320; n++) many.push({ id: 'm' + String(n).padStart(4, '0'), barcode: '', name: '商品' + n, category: '', price: n + 1, stock: n, createdAt: n + 1, updatedAt: n + 1 });
  await a.store.putProducts(many);
  await a.sync.syncNow();
  assert.equal(a.sync.status().pending, 0);
  const before = w.cloud.calls.length;
  await b.sync.syncNow();
  assert.equal(b.sync.status().state, 'idle');
  assert.equal((await b.store.getAllProducts()).length, 322);
  assert.equal(await b.stock('m0319'), 319);
  assert.equal(w.cloud.calls.slice(before).length, 2, '640 列分兩次收');
});

test('這台的時間和雲端差超過 5 分鐘：提醒時間不準，仍然照常同步', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  assert.equal(a.sync.status().clockOff, false);
  a.clockSkew = 6 * 60 * 1000;
  await a.sync.syncNow();
  assert.equal(a.sync.status().clockOff, true);
  assert.equal(a.sync.status().state, 'idle');
  a.clockSkew = 4 * 60 * 1000;
  await a.sync.syncNow();
  assert.equal(a.sync.status().clockOff, false);
});

test('內容太長的一筆不上傳，其餘照常；狀態裡指出是哪一筆', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  await a.store.putProduct({ id: 'big', barcode: '', name: '長'.repeat(200001), category: '', price: 1, stock: null, createdAt: 9, updatedAt: 900 });
  await a.sale([[TOTE, 1]], T + 1000);
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.sync.status().pending, 0);
  assert.deepEqual(a.sync.status().skipped, [{ kind: 'product', id: 'big' }]);
  await b.sync.syncNow();
  assert.equal(await b.stock('a'), 19);
  assert.equal((await b.store.getAllProducts()).some((p) => p.id === 'big'), false);

  // 之後把它改短：照常上傳，並從名單拿掉
  await a.store.putProduct({ id: 'big', barcode: '', name: '改短了', category: '', price: 1, stock: null, createdAt: 9, updatedAt: 1900 });
  await a.sync.syncNow();
  assert.deepEqual(a.sync.status().skipped, []);
  assert.deepEqual(await a.store.getMeta('sync:skipped', null), []);
  await b.sync.syncNow();
  assert.equal((await b.store.getAllProducts()).find((p) => p.id === 'big').name, '改短了');
});

test('雲端說還有資料卻一筆都沒給：當成雲端出錯，等一下再試，不會一直重複問', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  const realHandle = w.cloud.handle;
  let asked = 0;
  w.cloud.handle = (req) => {
    if (req.op !== 'sync') return realHandle(req);
    asked += 1;
    return { ok: true, rev: 99, time: w.clock.now, docs: [], more: true };
  };
  await a.sync.syncNow();
  assert.equal(asked, 1);
  assert.equal(a.sync.status().state, 'error');
  assert.equal(a.sync.status().error, '雲端出錯了，等一下會再試');
  assert.deepEqual(a.timers.map((t) => t.ms), [5000]);
});

test('雲端有一列壞掉（被手動改過）：略過那一列，其他資料照常同步，不會卡住', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  await a.sale([[TOTE, 1]], T + 1000);
  await a.store.setMeta('shopName', '小店', T + 1100);
  await a.sale([[TOTE, 2]], T + 1200);
  await a.sync.syncNow();
  const saleRows = w.cloud.rows.map((row, n) => (row[3] === 'sale' ? n : -1)).filter((n) => n >= 0);
  w.cloud.rows[saleRows[0]][8] = '{"壞掉';
  await b.sync.syncNow();
  assert.equal(b.sync.status().state, 'idle');
  assert.equal((await b.store.getAllSales()).length, 1);
  assert.equal(await b.store.getMeta('shopName', ''), '小店');
  assert.equal(await b.stock('a'), 18);
  assert.equal(await b.store.getCursor(), w.cloud.rows.length);
});

test('onRemote：套用了別台的資料才通知，並說明哪些要重讀；只有自己的資料時不通知', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  const seen = [];
  b.sync.onRemote((changes) => seen.push(changes));
  await b.sale([[TOTE, 1]], T + 500);
  await b.sync.syncNow();
  assert.deepEqual(seen, []);
  await a.sale([[TOTE, 1]], T + 1000);
  await a.store.setMeta('shopName', '新店名', T + 1100);
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.deepEqual(seen, [{ products: true, sales: true, promos: false, settings: true }]);
});

test('onStatus：狀態改變時通知', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  const states = [];
  a.sync.onStatus(() => states.push(a.sync.status().state));
  await a.sale([[TOTE, 1]], T + 1000);
  await a.sync.syncNow();
  assert.ok(states.indexOf('syncing') >= 0);
  assert.equal(states[states.length - 1], 'idle');
});

test('連結到一半斷線：這台算是已連結，之後自動接著做完，資料不會漏傳', async () => {
  const w = world();
  const a = await device(w);
  const many = [];
  for (let n = 0; n < 150; n++) many.push({ id: 'm' + String(n).padStart(4, '0'), barcode: '', name: '商品' + n, category: '', price: n + 1, stock: n, createdAt: n + 1, updatedAt: n + 1 });
  await a.store.putProducts(many);
  await a.sync.link(CODE, { mode: 'merge' });

  const b = await device(w);
  const own = { id: 'z', barcode: '', name: '這台自己的', category: '', price: 50, stock: 3, createdAt: 5, updatedAt: 5 };
  await b.store.putProduct(own);
  // 新版小程式：第 1 次是申請（馬上核准），第 2 次開始下載時斷線。
  // 舊版小程式：先試新版的申請（被拒絕）、再照舊的方式登記，所以是第 3 次開始下載。
  const cut = LEGACY ? 3 : 2;
  let count = 0;
  const realHandle = w.cloud.handle;
  w.cloud.handle = (req) => { count += 1; if (count === cut) throw new Error('斷線'); return realHandle(req); };
  const result = await b.sync.link(CODE, { mode: 'merge' });
  assert.equal(result.state, 'error');
  assert.equal(b.sync.linked(), true);
  assert.equal(b.config().fresh, true);
  w.cloud.handle = realHandle;
  await b.fire();
  assert.equal(b.sync.status().state, 'idle');
  assert.equal(b.config().fresh, false);
  assert.equal((await b.store.getAllProducts()).length, 151);
  await a.sync.syncNow();
  assert.equal((await a.store.getAllProducts()).some((p) => p.id === 'z'), true);
  assert.equal(w.cloud.rows.length, 302);
});

// ---------- 商品排列順序、更新後補收 ----------

test('商品排列順序：連結前就排好的會帶上雲端；之後任何一台重排，別台同步後一樣', async () => {
  const w = world();
  const a = await device(w);
  await a.store.putProducts([TOTE, POUCH]);
  await a.store.setMeta('productOrder', ['b', 'a']);
  await a.sync.link(CODE, { mode: 'merge' });
  const b = await device(w);
  await b.sync.link(CODE, { mode: 'merge' });
  assert.deepEqual(await b.store.getMeta('productOrder'), ['b', 'a']);
  w.clock.now += 1000;
  await b.store.setMeta('productOrder', ['a', 'b'], w.clock.now);
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.deepEqual(await a.store.getMeta('productOrder'), ['a', 'b']);
});

// 直接從資料庫刪掉一項（模擬舊版留下來的資料庫：裡面沒有這一項）。
function dropMeta(d, key) {
  return new Promise((resolve, reject) => {
    const open = d.idb.open('pos-test');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').delete(key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  });
}

test('更新到認得新資料的版本：已連結的裝置把雲端的資料從頭再收一次，補上舊版當時看不懂而略過的；之後不再重收', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  assert.equal(await a.store.getMeta('sync:schema'), 4, '新連結的裝置直接記下這一版的記號');
  w.clock.now += 1000;
  await a.store.setMeta('productOrder', ['b', 'a'], w.clock.now);
  const back = await a.store.createSale({ cart: addProduct(emptyCart(), TOTE), time: w.clock.now, wholesale: { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-30', isReturn: true } });
  await a.sync.syncNow();
  // 模擬 B 當時還是舊版：那幾列已經收過（進度在最後面）但看不懂、沒有套用；設定裡也沒有新版的記號。
  await b.store.setCursor(w.cloud.rows.length);
  await dropMeta(b, 'sync:schema');
  assert.equal(await b.store.getMeta('productOrder', null), null);

  const updated = await device(w, b);
  await updated.sync.start();
  await updated.fire();
  assert.deepEqual(await updated.store.getMeta('productOrder'), ['b', 'a']);
  assert.ok((await updated.store.getAllSales()).some((s) => s.id === back.id), '批發的退貨單（1.8.0 會略過）也補收到');
  assert.equal(await updated.store.getMeta('sync:schema'), 4);
  assert.equal(await updated.store.getCursor(), w.cloud.rows.length);
  assert.deepEqual(await snapshot(updated), await snapshot(a), '重收一次不會把資料弄亂');

  // 已經有記號的：再開啟不會把進度歸零
  await updated.store.setCursor(3);
  const again = await device(w, updated);
  await again.sync.start();
  assert.equal(await again.store.getCursor(), 3);
});

// ---------- 雲端紀錄目前有幾列（快滿的提醒用） ----------

test('status().cloudRows：還沒連結是 0；連結、同步之後是雲端回報的列數；別台上傳後，下一次同步跟著變多', async () => {
  const w = world();
  const a = await device(w);
  await a.sync.start();
  assert.equal(a.sync.status().cloudRows, 0);
  await a.store.putProducts([TOTE, POUCH]);
  await a.sync.link(CODE, { mode: 'merge' });
  assert.ok(w.cloud.rows.length > 0);
  assert.equal(a.sync.status().cloudRows, w.cloud.rows.length);

  const b = await device(w);
  await b.sync.link(CODE, { mode: 'merge' });
  assert.equal(b.sync.status().cloudRows, w.cloud.rows.length);
  const before = w.cloud.rows.length;
  await b.sale([[TOTE, 1]], T + 1000);
  await b.sync.syncNow();
  assert.ok(w.cloud.rows.length > before);
  assert.equal(b.sync.status().cloudRows, w.cloud.rows.length);
  assert.equal(a.sync.status().cloudRows, before, '第一台還沒同步，還是舊的數字');
  await a.sync.syncNow();
  assert.equal(a.sync.status().cloudRows, w.cloud.rows.length);
});

test('重新開啟 App、還沒連上雲端之前：cloudRows 先用這台上次讀到第幾列', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  await a.sync.syncNow();
  const rows = w.cloud.rows.length;
  assert.ok(rows > 0);
  const again = await device(w, a);
  again.online = false;
  await again.sync.start();
  assert.equal(again.sync.status().cloudRows, rows);
});

test('解除連結後 cloudRows 歸 0', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  assert.ok(a.sync.status().cloudRows > 0);
  await a.sync.unlink();
  assert.equal(a.sync.status().cloudRows, 0);
});

test('解除連結後改連另一份（空的）雲端：連線的過程中不會還帶著舊雲端的列數', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  // 同一個商品改兩次：舊雲端多兩列，換到新雲端時只會傳最後的樣子，所以舊的列數一定比新的多，不會剛好一樣。
  await a.store.putProduct(Object.assign({}, TOTE, { price: 400, updatedAt: T + 10 }));
  await a.sync.syncNow();
  await a.store.putProduct(Object.assign({}, TOTE, { price: 450, updatedAt: T + 20 }));
  await a.sync.syncNow();
  const old = a.sync.status().cloudRows;
  assert.equal(old, w.cloud.rows.length);
  await a.sync.unlink();
  // 換一份全新的雲端；每次收到請求時，記下這台當下自己以為雲端有幾列。
  const next = world().cloud;
  const seen = [];
  const real = next.handle;
  next.handle = function (body) {
    seen.push(a.sync.status().cloudRows);
    return real.call(next, body);
  };
  w.cloud = next;
  await a.sync.link(CODE, { mode: 'merge' });
  assert.ok(seen.length > 0);
  assert.ok(next.rows.length > 0 && next.rows.length < old, '新雲端 ' + next.rows.length + ' 列，舊雲端 ' + old + ' 列');
  assert.deepEqual(seen.filter((n) => n === old), [], '沒有任何一刻還是舊雲端的 ' + old + ' 列');
  assert.equal(a.sync.status().cloudRows, next.rows.length);
});

// ---------- 雲端封存舊交易之後 ----------

const DAYMS = 24 * 60 * 60 * 1000;
const NOT_LEGACY = LEGACY || V15 ? { skip: '這一版的小程式沒有封存' } : {};
const saleIds = async (d) => (await d.store.getAllSales()).map((s) => s.id).sort();
const cloudSaleIds = (w) => w.cloud.rows.filter((r) => r[3] === 'sale').map((r) => r[4]);

// 兩台已連結，庫存 20 是 500 天前盤的；400 天前賣 3、10 天前賣 2，都同步好了。回傳 { w, a, b, old, recent }。
async function agedPair() {
  const w = world();
  w.clock.now = T - 500 * DAYMS;
  const { a, b } = await linkedPair(w);
  const old = await a.sale([[TOTE, 3]], T - 400 * DAYMS);
  const recent = await b.sale([[TOTE, 2]], T - 10 * DAYMS);
  w.clock.now = T;
  await a.sync.syncNow();
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(await a.stock('a'), 15);
  assert.equal(await b.stock('a'), 15);
  return { w, a, b, old, recent };
}
const FLOOR = T - 365 * DAYMS;

test('雲端封存之後：各台下一次同步自動跟上，商品與庫存不變，舊交易還留在各台，之後照常互通', NOT_LEGACY, async () => {
  const { w, a, b, old, recent } = await agedPair();
  const result = w.cloud.archive(FLOOR);
  assert.equal(result.salesMoved, 1);
  assert.deepEqual(cloudSaleIds(w), [recent.id]);

  for (const d of [a, b]) {
    await d.sync.syncNow();
    const st = d.sync.status();
    assert.equal(st.state, 'idle', st.error);
    assert.equal(st.error, '');
    assert.equal(st.pending, 0);
    assert.equal(st.cloudRows, w.cloud.rows.length);
    assert.equal(st.floor, FLOOR);
    assert.equal(await d.store.getCursor(), w.cloud.rows.length);
    assert.equal(await d.stock('a'), 15);
    assert.deepEqual(await saleIds(d), [old.id, recent.id].sort(), '舊交易還在這台');
    assert.equal(d.config().epoch, 1);
  }
  // 舊交易沒有被傳回雲端。
  assert.deepEqual(cloudSaleIds(w), [recent.id]);

  // 之後照常：一台賣出，另一台收到，庫存一樣。
  const next = await a.sale([[TOTE, 1]], T + 1000);
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.equal(await a.stock('a'), 14);
  assert.equal(await b.stock('a'), 14);
  assert.ok((await saleIds(b)).indexOf(next.id) >= 0);
});

test('封存之後才加入的新裝置：商品、庫存和舊裝置一樣，交易只有界線之後的', NOT_LEGACY, async () => {
  const { w, a, recent } = await agedPair();
  w.cloud.archive(FLOOR);
  const c = await device(w);
  await c.sync.link(CODE, { mode: 'merge' });
  assert.equal(c.sync.status().state, 'idle', c.sync.status().error);
  assert.equal(await c.stock('a'), 15);
  assert.deepEqual(await saleIds(c), [recent.id]);
  assert.equal(c.sync.status().floor, FLOOR);
  await a.sync.syncNow();
  assert.deepEqual((await c.store.getAllProducts()).map((p) => [p.id, p.price, p.stock]).sort(), (await a.store.getAllProducts()).map((p) => [p.id, p.price, p.stock]).sort());
});

test('封存之後解除連結再連回來：已經封存的舊交易不會補傳回雲端，還是留在這台；庫存不變', NOT_LEGACY, async () => {
  const { w, a, old, recent } = await agedPair();
  w.cloud.archive(FLOOR);
  await a.sync.syncNow();
  await a.sync.unlink();
  await a.sync.link(CODE, { mode: 'merge' });
  assert.equal(a.sync.status().state, 'idle', a.sync.status().error);
  assert.deepEqual(cloudSaleIds(w), [recent.id]);
  assert.deepEqual(await saleIds(a), [old.id, recent.id].sort());
  assert.equal(await a.stock('a'), 15);
  assert.equal(a.sync.status().pending, 0);
});

test('封存的時候有一台離線、手上有還沒上傳的交易：連上後補傳得上去，兩台庫存一樣', NOT_LEGACY, async () => {
  const { w, a, b } = await agedPair();
  b.online = false;
  const offline = await b.sale([[TOTE, 4]], T - 1000);
  await b.sync.syncNow();
  assert.equal(b.sync.status().pending > 0, true);
  w.cloud.archive(FLOOR);
  await a.sync.syncNow();
  b.online = true;
  await b.sync.syncNow();
  assert.equal(b.sync.status().state, 'idle', b.sync.status().error);
  assert.equal(b.sync.status().pending, 0);
  assert.ok(cloudSaleIds(w).indexOf(offline.id) >= 0);
  await a.sync.syncNow();
  assert.equal(await a.stock('a'), 11);
  assert.equal(await b.stock('a'), 11);
});

test('連結之前就知道雲端封存到哪裡：核准的回應帶著界線，access() 看得到；這台有幾筆那之前的交易也數得出來', NOT_LEGACY, async () => {
  const { w } = await agedPair();
  w.cloud.archive(FLOOR);
  const c = await device(w);
  await c.store.putProduct(TOTE);
  await c.sale([[TOTE, 1]], T - 390 * DAYMS);
  await c.sale([[TOTE, 1]], T - 380 * DAYMS);
  await c.sale([[TOTE, 1]], T - 5 * DAYMS);
  const got = await c.sync.request(CODE, { name: '新平板' });
  assert.equal(got.state, 'approved');
  assert.equal(c.sync.access().floor, FLOOR);
  assert.equal(await c.store.countSalesUpTo(FLOOR), 2);
  assert.equal(await c.store.countSalesUpTo(0), 0);
  // 連結後：界線以前的兩筆只留在這台，之後的那一筆傳上去。
  const before = cloudSaleIds(w).length;
  await c.sync.link(CODE, { mode: 'merge' });
  assert.equal(cloudSaleIds(w).length, before + 1);
  assert.equal((await c.store.getAllSales()).length, 4);
});

test('雲端一直說世代不合（不該發生）：試幾次就停，當成出錯等下次，不會沒完沒了地重送', NOT_LEGACY, async () => {
  const { w, a } = await agedPair();
  const real = w.cloud.handle;
  let n = 100;
  w.cloud.handle = function (body) {
    if (body && body.op === 'sync') return { ok: false, error: 'epoch', epoch: (n += 1), floor: 0 };
    return real.call(w.cloud, body);
  };
  const before = a.posts;
  await a.sync.syncNow();
  assert.ok(a.posts - before <= 4, '送了 ' + (a.posts - before) + ' 次');
  assert.equal(a.sync.status().state, 'error');
  assert.equal(a.sync.status().errorCode, 'epoch');
});
