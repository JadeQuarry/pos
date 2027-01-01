// 同步引擎：連結要擁有人核准。申請、等待、核准後完成連結、被取消、被移除、
// 小程式從舊版更新成新版時這台怎麼換過去、小程式還是舊版時怎麼照舊。
// 「擁有人在試算表打勾」用假雲端的 approve()／revoke()／remove() 模擬。

process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct } from '../js/core.js';
import { createSync } from '../js/sync.js';
import { formatLinkCode } from '../js/sync-core.js';
import { createCloud } from './mock-cloud.mjs';

// 測試用的假部署編號與假連結碼。
const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const KEY2 = 'newkeyNEWKEY9876543210ab';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
const MIN = 60 * 1000;

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 20, createdAt: 1, updatedAt: 100 };

function cartOf(pairs) {
  let cart = emptyCart();
  pairs.forEach(([product, qty]) => { cart = addProduct(cart, product, qty); });
  return cart;
}

// 一個測試世界：一個假雲端（預設要手動打勾）、一個大家共用的時鐘。
function world(options) {
  const clock = { now: T };
  const cloud = createCloud(Object.assign({ key: KEY, now: () => clock.now }, options || {}));
  return { clock, cloud };
}

// 一台裝置。from：傳入之前的裝置，表示「同一台重新開啟 App」。
async function device(w, from) {
  const idb = from ? from.idb : new IDBFactory();
  const box = from ? from.box : { saved: null };
  const store = await openStore('pos-test', idb);
  const timers = [];
  let nextId = 1;
  const d = { store: store, timers: timers, online: true, posts: 0, idb: idb, box: box };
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
      // before：不問雲端，直接回這個答案；after：改掉雲端的答案（模擬比較舊的小程式）。
      const forced = d.before ? d.before(body) : undefined;
      if (forced) return forced;
      const answer = w.cloud.handle(body);
      return d.after ? d.after(body, answer) : answer;
    },
    deviceName: () => d.guess,
    now: () => w.clock.now,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ id: id, fn: fn, ms: ms }); return id; },
    clearTimer: (id) => { const n = timers.findIndex((t) => t.id === id); if (n >= 0) timers.splice(n, 1); },
    isOnline: () => d.online
  });
  d.config = () => box.saved;
  d.fire = async () => { const t = timers.shift(); assert.ok(t, '沒有排定的動作'); await t.fn(); };
  d.sale = (pairs, time) => store.createSale({ cart: cartOf(pairs), payMethod: '現金', paid: 100000, time: time });
  d.stock = async (id) => (await store.getAllProducts()).find((p) => p.id === id).stock;
  return d;
}

// 申請 → 擁有人打勾 → 這台問到核准 → 完成連結。
async function linkUp(w, d, name) {
  const got = await d.sync.request(CODE, { name: name || '測試機' });
  if (got.state === 'pending') {
    w.cloud.approve(d.config().deviceId);
    await d.sync.checkNow();
  }
  assert.equal(d.sync.access().state, 'granted');
  return d.sync.link(undefined, { mode: 'merge' });
}

async function linkedPair(w) {
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await linkUp(w, a, '第一台');
  const b = await device(w);
  await linkUp(w, b, '第二台');
  return { a, b };
}

// ---------- 申請與等待 ----------

test('新裝置申請：顯示核對碼等待核准；這時不算已連結、讀不到雲端的資料、照常結帳而且單號沒有代號', async () => {
  const w = world({ picks: [1111, 4821] });
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await linkUp(w, a);                       // 雲端已經有第一台的資料
  const rows = w.cloud.rows.length;
  assert.ok(rows > 0);

  const b = await device(w);
  const got = await b.sync.request(CODE, { name: '  新平板\n ' });
  assert.deepEqual(got, { state: 'pending', check: '4821', rows: 0 });
  assert.deepEqual(b.sync.access(), { role: 'admin', state: 'waiting', check: '4821', name: '新平板', rows: 0, floor: 0 });
  assert.equal(b.sync.linked(), false);
  assert.equal(b.sync.status().state, 'off');
  assert.equal(b.sync.status().device, null);
  assert.equal(b.store.getSync(), null);
  assert.equal((await b.store.getAllProducts()).length, 0, '還沒核准，什麼都沒下載');
  assert.equal(w.cloud.devices[1].name, '新平板');
  // 等待中照常結帳：和沒連結時一樣。
  const own = { id: 'z', barcode: '', name: '這台自己的', category: '', price: 50, stock: 3, createdAt: 5, updatedAt: 5 };
  await b.store.putProduct(own);
  const sale = await b.sale([[own, 1]], T + 1000);
  assert.equal(sale.no, '20261229-0001');
  assert.equal(await b.store.countDirty(), 0);
  assert.equal(w.cloud.rows.length, rows);
  // 還沒核准就想完成連結：做不到。
  await assert.rejects(() => b.sync.link(undefined, { mode: 'merge' }), (e) => e.code === 'pending');
  await assert.rejects(() => b.sync.cloudInfo(CODE), (e) => e.code === 'pending');
  assert.equal(b.sync.linked(), false);
  assert.equal(w.cloud.devices.length, 2, '同一台再申請不會多一列');
});

test('等待時多久問一次：前 2 分鐘每 5 秒，之後到第 10 分鐘每 15 秒，再之後每分鐘；每次只問狀態', async () => {
  const w = world();
  const b = await device(w);
  await b.sync.request(CODE);
  assert.deepEqual(b.timers.map((t) => t.ms), [5000]);
  const before = w.cloud.calls.length;
  await b.fire();
  assert.deepEqual(b.timers.map((t) => t.ms), [5000]);
  w.clock.now = T + 2 * MIN;
  await b.fire();
  assert.deepEqual(b.timers.map((t) => t.ms), [15000]);
  w.clock.now = T + 10 * MIN;
  await b.fire();
  assert.deepEqual(b.timers.map((t) => t.ms), [60000]);
  assert.deepEqual(w.cloud.calls.slice(before).map((c) => c.op), ['hello', 'hello', 'hello']);
  assert.equal(w.cloud.devices.length, 1);
  assert.equal(b.sync.access().state, 'waiting');
});

test('等待時連不上雲端：等一下再問（5 秒、15 秒、1 分鐘…），連上後照常', async () => {
  const w = world();
  const b = await device(w);
  await b.sync.request(CODE);
  b.online = false;
  await b.fire();
  assert.deepEqual(b.timers.map((t) => t.ms), [5000]);
  await b.fire();
  assert.deepEqual(b.timers.map((t) => t.ms), [15000]);
  assert.equal(b.sync.access().state, 'waiting');
  b.online = true;
  w.cloud.approve(b.config().deviceId);
  await b.fire();
  assert.equal(b.sync.access().state, 'granted');
});

test('擁有人打勾之後：這台問到「已核准」，知道雲端有幾列；按完成連結後拿到代號與全部資料，連結碼不再留在這台', async () => {
  const w = world();
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await linkUp(w, a);
  const b = await device(w);
  await b.sync.request(CODE, { name: '新平板' });
  assert.equal(b.config().invite, KEY);
  w.cloud.approve(b.config().deviceId);
  await b.fire();
  assert.deepEqual(b.sync.access(), { role: 'admin', state: 'granted', check: b.config().check, name: '新平板', rows: w.cloud.rows.length, floor: 0 });
  assert.equal(b.sync.linked(), false, '還沒按完成連結');
  assert.equal(b.timers.length, 0, '核准之後不用再問');
  assert.equal(b.config().invite, undefined);

  const st = await b.sync.link(undefined, { mode: 'merge' });
  assert.equal(st.state, 'idle');
  assert.deepEqual(st.device, { no: 2, code: 'B' });
  assert.equal(b.sync.linked(), true);
  assert.deepEqual(b.sync.access(), { role: 'admin', state: 'none', check: '', name: '新平板', rows: 0, floor: 0 });
  assert.deepEqual((await b.store.getAllProducts()).map((p) => p.name), ['帆布提袋']);
  const cfg = b.config();
  assert.deepEqual(Object.keys(cfg).sort(), ['code', 'dep', 'deviceId', 'fresh', 'name', 'no', 'secret', 'v'].sort());
  assert.match(cfg.secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(cfg).indexOf(KEY), -1);
  const sale = await b.sale([[TOTE, 1]], T + 5000);
  assert.equal(sale.no, '20261229-B0001');
});

test('已核准、這台也有資料：可以選「用雲端的取代這台」', async () => {
  const w = world();
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await linkUp(w, a);
  const b = await device(w);
  await b.store.putProduct({ id: 'z', barcode: '', name: '這台自己的', category: '', price: 50, stock: 3, createdAt: 5, updatedAt: 5 });
  await b.sync.request(CODE);
  w.cloud.approve(b.config().deviceId);
  await b.sync.checkNow();
  assert.ok(b.sync.access().rows > 0);
  await b.sync.link(undefined, { mode: 'replace' });
  assert.deepEqual((await b.store.getAllProducts()).map((p) => p.id), ['a']);
});

test('擁有人刪掉等待中的那一列：這台顯示申請已被移除，不再問、也不會自己加回去；可以再申請一次', async () => {
  const w = world({ picks: [4821, 7730] });
  const b = await device(w);
  await b.sync.request(CODE, { name: '新平板' });
  w.cloud.remove(b.config().deviceId);
  await b.fire();
  assert.equal(b.sync.access().state, 'lapsed');
  assert.equal(b.timers.length, 0);
  assert.equal(w.cloud.devices.length, 0);
  const again = await b.sync.reapply();
  assert.deepEqual(again, { role: 'admin', state: 'waiting', check: '7730', name: '新平板', rows: 0, floor: 0 });
  assert.equal(w.cloud.devices.length, 1);
  assert.deepEqual(b.timers.map((t) => t.ms), [5000]);
});

test('取消申請：不再問雲端，這台回到沒連結；身分留著，之後再申請還是同一列', async () => {
  const w = world();
  const b = await device(w);
  await b.sync.request(CODE);
  const id = b.config().deviceId;
  const secret = b.config().secret;
  b.sync.cancelRequest();
  assert.equal(b.sync.access().state, 'none');
  assert.equal(b.timers.length, 0);
  assert.deepEqual(b.config(), { deviceId: id, secret: secret, dep: DEP });
  assert.equal(b.sync.linked(), false);
  const posts = b.posts;
  await b.sync.checkNow();
  await b.sync.syncNow();
  assert.equal(b.posts, posts);
  await b.sync.request(CODE);
  assert.equal(w.cloud.devices.length, 1);
  assert.equal(b.config().secret, secret);
});

test('申請不成功：連結碼不對、等待核准的申請太多、連不上——各自說明原因，這台維持沒連結', async () => {
  const w = world();
  const b = await device(w);
  const wrong = formatLinkCode({ dep: DEP, key: 'wrongwrongwrongwrong' });
  await assert.rejects(() => b.sync.request(wrong), (e) => e.code === 'invite' && /連結碼不對/.test(e.message));
  await assert.rejects(() => b.sync.request('亂打的'), (e) => e.code === 'format');
  for (let n = 0; n < 5; n++) await (await device(w)).sync.request(CODE);
  await assert.rejects(() => b.sync.request(CODE), (e) => e.code === 'full' && /太多/.test(e.message));
  b.online = false;
  await assert.rejects(() => b.sync.request(CODE), (e) => e.code === 'network');
  assert.equal(b.sync.linked(), false);
  assert.equal(b.sync.access().state, 'none');
  assert.equal(b.timers.length, 0);
  assert.equal(w.cloud.devices.length, 5);
});

test('申請送到了、回應在半路不見：再申請一次是同一列、同一個核對碼（審查重點 1）', async () => {
  const w = world();
  const b = await device(w);
  w.cloud.loseNext(1);
  await assert.rejects(() => b.sync.request(CODE, { name: '新平板' }), (e) => e.code === 'network');
  assert.equal(w.cloud.devices.length, 1);
  const check = w.cloud.devices[0].check;
  const secret = b.config().secret;
  const got = await b.sync.request(CODE, { name: '新平板' });
  assert.equal(got.state, 'pending');
  assert.equal(got.check, check);
  assert.equal(w.cloud.devices.length, 1);
  assert.equal(b.config().secret, secret);
});

test('重新開啟 App：等待中的接著問；已核准還沒按完成的維持原狀', async () => {
  const w = world();
  const b = await device(w);
  await b.sync.request(CODE, { name: '新平板' });
  const check = b.config().check;
  const again = await device(w, b);
  await again.sync.start();
  assert.deepEqual(again.sync.access(), { role: 'admin', state: 'waiting', check: check, name: '新平板', rows: 0, floor: 0 });
  assert.deepEqual(again.timers.map((t) => t.ms), [0]);
  w.cloud.approve(again.config().deviceId);
  await again.fire();
  assert.equal(again.sync.access().state, 'granted');
  const third = await device(w, again);
  await third.sync.start();
  assert.equal(third.sync.access().state, 'granted');
  assert.equal(third.timers.length, 0);
  await third.sync.link(undefined, { mode: 'merge' });
  assert.equal(third.sync.linked(), true);
});

// ---------- 已連結之後 ----------

test('擁有人把勾拿掉：這台停止同步、每分鐘問一次，交易留在這台；把勾打回去就自動補傳，一筆不少（審查重點 4）', async () => {
  const w = world();
  const { a, b } = await linkedPair(w);
  const rows = w.cloud.rows.length;
  w.cloud.revoke(a.config().deviceId);
  await a.sale([[TOTE, 1]], T + 1000);
  const st = await a.sync.syncNow();
  assert.equal(st.state, 'idle', '不是壞掉，是被取消');
  assert.equal(st.errorCode, '');
  assert.equal(st.pending, 1);
  assert.equal(a.sync.access().state, 'revoked');
  assert.equal(a.sync.linked(), true);
  assert.deepEqual(a.timers.map((t) => t.ms), [60000]);
  assert.equal(w.cloud.rows.length, rows);
  // 被取消的期間再結帳：單號照舊，不會一直去吵雲端。
  const posts = a.posts;
  const second = await a.sale([[TOTE, 2]], T + 2000);
  assert.equal(second.no, '20261229-A0002');
  assert.deepEqual(a.timers.map((t) => t.ms), [60000]);
  assert.equal(a.posts, posts);
  await a.fire();
  assert.equal(a.sync.access().state, 'revoked');
  assert.equal(a.sync.status().pending, 2);
  // 其他台不受影響。
  assert.equal((await b.sync.syncNow()).state, 'idle');
  assert.equal(await b.stock('a'), 20);

  w.cloud.approve(a.config().deviceId);
  await a.fire();
  assert.equal(a.sync.access().state, 'none');
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.sync.status().pending, 0);
  assert.deepEqual(a.sync.status().device, { no: 1, code: 'A' });
  await b.sync.syncNow();
  assert.equal((await b.store.getAllSales()).length, 2);
  assert.equal(await b.stock('a'), 17);
  assert.equal(await a.stock('a'), 17);
});

test('擁有人刪掉已連結的那一列：這台顯示連結已被移除，資料與沒上傳的交易都留著，不會自己重新登記', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  w.cloud.remove(a.config().deviceId);
  await a.sale([[TOTE, 1]], T + 1000);
  const st = await a.sync.syncNow();
  assert.equal(st.state, 'idle');
  assert.equal(st.pending, 1);
  assert.equal(a.sync.access().state, 'removed');
  assert.equal(a.timers.length, 0);
  assert.equal(w.cloud.devices.length, 1);
  assert.equal((await a.store.getAllSales()).length, 1);
  const posts = a.posts;
  await a.sync.syncNow();
  await a.sync.checkNow();
  assert.equal(a.posts, posts, '不再去問');
  // 解除連結之後，用連結碼重新申請：是新的申請，要再核准一次。
  await a.sync.unlink();
  assert.equal((await a.sync.request(CODE)).state, 'pending');
});

test('雲端記的身分和這台不一樣：停下來說明，不重試', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  w.cloud.devices[0].hash = 'f'.repeat(64);
  const st = await a.sync.syncNow();
  assert.equal(st.state, 'idle');
  assert.equal(a.sync.access().state, 'mismatch');
  assert.equal(a.timers.length, 0);
});

test('換一組連結碼：已連結的照常同步；「連結新裝置」向雲端要到的是新的；拿舊的來申請會被拒絕', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  assert.equal(await a.sync.shareCode(), CODE);
  w.cloud.setKey(KEY2);
  await a.sale([[TOTE, 1]], T + 1000);
  assert.equal((await a.sync.syncNow()).state, 'idle');
  assert.equal(a.sync.status().pending, 0);
  assert.equal(await a.sync.shareCode(), formatLinkCode({ dep: DEP, key: KEY2 }));
  assert.equal(a.sync.linkCode(), '');
  assert.equal(a.sync.linkedDep(), DEP);
  const c = await device(w);
  await assert.rejects(() => c.sync.request(CODE), (e) => e.code === 'invite');
  assert.equal((await c.sync.request(formatLinkCode({ dep: DEP, key: KEY2 }))).state, 'pending');
  // 沒網路時要不到連結碼。
  a.online = false;
  await assert.rejects(() => a.sync.shareCode(), (e) => e.code === 'network');
});

test('解除連結後再連回來：同一台、同一個身分，那一列的勾還在就直接通過；清掉身分之後是新的申請', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  await a.sync.unlink();
  assert.equal(a.sync.linked(), false);
  const got = await a.sync.request(CODE);
  assert.equal(got.state, 'approved');
  const st = await a.sync.link(CODE, { mode: 'merge' });
  assert.deepEqual(st.device, { no: 1, code: 'A' });
  assert.equal(w.cloud.devices.length, 2);
  await a.sync.unlink({ forget: true });
  assert.equal(a.config(), null);
  assert.equal((await a.sync.request(CODE)).state, 'pending');
  assert.equal(w.cloud.devices.length, 3);
});

test('解除連結之後被擁有人取消：再申請時知道自己被取消了；把勾打回去才通過', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  await a.sync.unlink();
  w.cloud.revoke(a.config().deviceId);
  const got = await a.sync.request(CODE);
  assert.equal(got.state, 'revoked');
  assert.equal(a.sync.access().state, 'revoked');
  assert.equal(a.sync.linked(), false);
  assert.deepEqual(a.timers.map((t) => t.ms), [60000]);
  w.cloud.approve(a.config().deviceId);
  await a.fire();
  assert.equal(a.sync.access().state, 'granted');
});

test('重新開啟 App：被取消的已連結裝置接著問，打勾後恢復同步', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  w.cloud.revoke(a.config().deviceId);
  await a.sync.syncNow();
  const again = await device(w, a);
  await again.sync.start();
  assert.equal(again.sync.access().state, 'revoked');
  assert.equal(again.sync.linked(), true);
  assert.equal(again.store.getSync().code, 'A');
  w.cloud.approve(again.config().deviceId);
  await again.fire();
  assert.equal(again.sync.access().state, 'none');
  assert.equal(again.sync.status().state, 'idle');
});

// ---------- 小程式從舊版更新成新版 ----------

// 兩台用舊的方式連結好的裝置。
async function legacyPair() {
  const w = world({ legacy: true });
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await a.sync.link(CODE, { mode: 'merge' });
  const b = await device(w);
  await b.sync.link(CODE, { mode: 'merge' });
  assert.deepEqual(Object.keys(a.config()).sort(), ['code', 'dep', 'deviceId', 'fresh', 'key', 'no'].sort());
  return { w, a, b };
}

test('小程式更新之後：已連結的裝置自己換成新的方式——產生裝置密碼、認領原本那一列、等待核准；代號不變，照常結帳', async () => {
  const { w, a } = await legacyPair();
  await a.sale([[TOTE, 1]], T + 1000);
  w.cloud.upgrade();
  const rows = w.cloud.rows.length;
  const st = await a.sync.syncNow();
  assert.equal(st.state, 'idle');
  assert.equal(st.errorCode, '');
  assert.equal(st.pending, 1);
  assert.deepEqual(st.device, { no: 1, code: 'A' });
  assert.equal(a.sync.linked(), true);
  const acc = a.sync.access();
  assert.equal(acc.state, 'waiting');
  assert.match(acc.check, /^\d{4}$/);
  const cfg = a.config();
  assert.equal(cfg.v, 2);
  assert.equal(cfg.key, undefined);
  assert.equal(cfg.invite, KEY);
  assert.match(cfg.secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(cfg.code, 'A');
  assert.deepEqual(a.timers.map((t) => t.ms), [5000]);
  assert.equal(w.cloud.devices.length, 2, '認領原本那一列，不是多一列');
  assert.equal(w.cloud.devices[0].no, 1);
  assert.equal(w.cloud.rows.length, rows, '還沒核准，什麼都沒寫進去');
  // 等待期間照常結帳，單號照舊。
  const sale = await a.sale([[TOTE, 2]], T + 2000);
  assert.equal(sale.no, '20261229-A0002');
  assert.deepEqual(a.timers.map((t) => t.ms), [5000]);
  await a.fire();
  assert.equal(a.sync.access().state, 'waiting');
});

test('換版後擁有人逐台打勾：每一台自動補傳等待期間的交易，兩台最後一致', async () => {
  const { w, a, b } = await legacyPair();
  w.cloud.upgrade();
  await a.sale([[TOTE, 1]], T + 1000);
  await a.sync.syncNow();
  await b.sale([[TOTE, 2]], T + 1500);
  await b.sync.syncNow();
  assert.equal(b.sync.access().state, 'waiting');
  assert.notEqual(a.sync.access().check, b.sync.access().check);
  // 照畫面上的核對碼去打勾。
  w.cloud.approve(w.cloud.byCheck(a.sync.access().check).id);
  await a.fire();
  assert.equal(a.sync.access().state, 'none');
  assert.equal(a.sync.status().pending, 0);
  assert.equal(a.config().invite, undefined);
  assert.equal(await a.stock('a'), 19, '另一台還沒核准，它的交易還沒來');
  w.cloud.approve(w.cloud.byCheck(b.sync.access().check).id);
  await b.fire();
  assert.deepEqual(b.sync.status().device, { no: 2, code: 'B' });
  await a.sync.syncNow();
  assert.equal(await a.stock('a'), 17);
  assert.equal(await b.stock('a'), 17);
  assert.equal((await a.store.getAllSales()).length, 2);
});

test('換版時認領的回應在半路不見：下次再認領，還是同一列、同一組裝置密碼', async () => {
  const { w, a } = await legacyPair();
  w.cloud.upgrade();
  // 認領送到了（雲端已經記下這台的驗證），但第一次的回應沒有回來。
  const real = w.cloud.handle;
  let lost = false;
  w.cloud.handle = (req) => {
    const res = real(req);
    if (req.op === 'join' && !lost) { lost = true; throw new Error('回應遺失'); }
    return res;
  };
  const st = await a.sync.syncNow();
  assert.equal(st.state, 'error');
  assert.equal(st.errorCode, 'network');
  assert.notEqual(w.cloud.devices[0].hash, '');
  const secret = a.config().secret;
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(a.sync.linked(), true);
  assert.deepEqual(a.sync.status().device, { no: 1, code: 'A' });
  await a.fire();
  assert.equal(a.sync.access().state, 'waiting');
  assert.match(a.sync.access().check, /^\d{4}$/);
  assert.equal(a.config().secret, secret);
  assert.equal(w.cloud.devices.length, 2);
  assert.deepEqual(a.sync.status().device, { no: 1, code: 'A' });
  w.cloud.approve(a.config().deviceId);
  await a.fire();
  assert.equal(a.sync.access().state, 'none');
  assert.equal(a.sync.status().state, 'idle');
});

test('換版時連結碼已經被換過：這台說明要重新連結，資料與交易都留著，不重試', async () => {
  const { w, a } = await legacyPair();
  w.cloud.upgrade();
  w.cloud.setKey(KEY2);
  await a.sale([[TOTE, 1]], T + 1000);
  const st = await a.sync.syncNow();
  assert.equal(st.state, 'idle');
  assert.equal(st.pending, 1);
  assert.equal(a.sync.access().state, 'invite');
  assert.equal(a.timers.length, 0);
  assert.equal(a.sync.linked(), true);
  // 解除連結，用新的連結碼再申請：認領原本那一列，代號不變。
  await a.sync.unlink();
  const got = await a.sync.request(formatLinkCode({ dep: DEP, key: KEY2 }));
  assert.equal(got.state, 'pending');
  w.cloud.approve(a.config().deviceId);
  await a.sync.checkNow();
  const linked = await a.sync.link(undefined, { mode: 'merge' });
  assert.deepEqual(linked.device, { no: 1, code: 'A' });
});

// ---------- 小程式還是舊版 ----------

test('小程式還沒更新：新的連結先試新的方式，被拒絕就照舊的方式，不用核准', async () => {
  const w = world({ legacy: true });
  const a = await device(w);
  const got = await a.sync.request(CODE, { name: '新平板' });
  assert.equal(got.state, 'legacy');
  assert.equal(got.rows, 0);
  assert.equal(a.sync.access().state, 'none');
  assert.deepEqual(w.cloud.calls.map((c) => [c.v, c.op]), [[2, 'join'], [1, 'hello']]);
  const st = await a.sync.link(CODE, { mode: 'merge' });
  assert.equal(st.state, 'idle');
  assert.deepEqual(st.device, { no: 1, code: 'A' });
  assert.equal(a.config().key, KEY);
  assert.equal(a.config().v, undefined);
  assert.equal(a.sync.linkCode(), CODE);
});

// ---------- 不該外流的東西 ----------

// ---------- 這台的名稱：記住、跟著試算表、改名 ----------

const rowFor = (w, d) => w.cloud.devices.find((row) => row.id === d.config().deviceId);

test('完成連結之後：這台記得申請時填的名稱，重新開啟 App 還在；連結碼一樣不留', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a, '  櫃台\n平板 ');
  assert.equal(a.sync.access().name, '櫃台 平板');
  assert.equal(a.config().name, '櫃台 平板');
  assert.equal(a.config().invite, undefined);
  const again = await device(w, a);
  await again.sync.start();
  assert.equal(again.sync.access().name, '櫃台 平板');
  // 連結之後 App 不能改名：引擎沒有這個功能，名稱只跟著試算表。
  assert.equal(a.sync.rename, undefined);
  assert.equal(w.cloud.calls.filter((c) => c.op === 'rename').length, 0);
});

test('雲端沒有回報名稱（1.4.0 的小程式）：完成連結之後，申請時填的名稱還在', async () => {
  const w = world();
  const a = await device(w);
  a.after = (body, answer) => { delete answer.name; return answer; };
  await linkUp(w, a, '櫃台平板');
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.sync.access().name, '櫃台平板');
  assert.equal(a.config().name, '櫃台平板');
});

test('擁有人核准之前先在試算表改了名稱：這台一問到「已核准」就顯示擁有人改的，不用等到連結完', async () => {
  const w = world();
  const a = await device(w);
  await a.sync.request(CODE, { name: '新平板' });
  assert.equal(a.sync.access().name, '新平板');
  w.cloud.rename(a.config().deviceId, '倉庫平板');
  w.cloud.approve(a.config().deviceId);
  await a.fire();
  assert.equal(a.sync.access().state, 'granted');
  assert.equal(a.sync.linked(), false);
  assert.equal(a.sync.access().name, '倉庫平板');
  assert.equal(a.config().name, '倉庫平板');
  // 等待中問到的回應沒有名稱：維持自己填的。
  const b = await device(w);
  await b.sync.request(CODE, { name: '第二台' });
  w.cloud.rename(b.config().deviceId, '被改了');
  await b.fire();
  assert.equal(b.sync.access().state, 'waiting');
  assert.equal(b.sync.access().name, '第二台');
});

test('擁有人在試算表改了名稱：這台下一次同步就跟著改，並通知畫面；那一格清空就顯示「裝置」', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  assert.equal(a.sync.access().name, '第一台');
  w.cloud.rename(a.config().deviceId, '  門口那台 ');
  const names = [];
  a.sync.onStatus(() => { names.push(a.sync.access().name); });
  await a.sync.syncNow();
  assert.equal(a.sync.access().name, '門口那台');
  assert.equal(a.config().name, '門口那台');
  assert.equal(names[names.length - 1], '門口那台', '最後一次通知時已經是新名稱');
  w.cloud.rename(a.config().deviceId, '');
  await a.sync.syncNow();
  assert.equal(a.sync.access().name, '裝置');
});

test('小程式更新之後換到新的方式：認領時帶上這台的預設名稱；那一列已經有名稱就不蓋掉，核准後以試算表為準', async () => {
  const { w, a, b } = await legacyPair();
  w.cloud.upgrade();
  // 擁有人在第二台認領之前，先在試算表替它填了名稱。
  w.cloud.rename(b.config().deviceId, '倉庫手機');
  a.guess = '  Android\n平板 ';
  b.guess = 'iPhone';
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.equal(rowFor(w, a).name, 'Android 平板');
  assert.equal(rowFor(w, b).name, '倉庫手機');
  assert.equal(a.sync.access().state, 'waiting');
  assert.equal(a.sync.access().name, 'Android 平板');
  w.cloud.approve(a.config().deviceId);
  w.cloud.approve(b.config().deviceId);
  await a.fire();
  await b.fire();
  assert.equal(a.sync.access().state, 'none');
  assert.equal(a.sync.access().name, 'Android 平板');
  assert.equal(b.sync.access().name, '倉庫手機');
  assert.equal(b.config().name, '倉庫手機');
  // 代號照舊。
  assert.deepEqual(a.sync.status().device, { no: 1, code: 'A' });
});

test('小程式還是舊版時連結：取的名稱記在這台（交易會用到）；小程式更新後換到新方式，拿這個名稱去認領，不用預設名稱', async () => {
  const w = world({ legacy: true });
  const a = await device(w);
  a.guess = 'Android 手機';
  await a.store.putProducts([TOTE]);
  await a.sync.link(CODE, { mode: 'merge', name: '  櫃台\n平板 ' });
  assert.equal(a.sync.linked(), true);
  assert.equal(a.sync.linkCode(), CODE, '還是舊的連結方式');
  assert.equal(a.sync.access().name, '櫃台 平板');
  assert.equal(a.config().name, '櫃台 平板');
  const again = await device(w, a);
  await again.sync.start();
  assert.equal(again.sync.access().name, '櫃台 平板');
  // 連結時沒取名的（以前的版本連結的）沒有名稱，設定檔也沒有這一項。
  const b = await device(w);
  await b.sync.link(CODE, { mode: 'merge' });
  assert.equal(b.sync.access().name, '');
  assert.equal(Object.prototype.hasOwnProperty.call(b.config(), 'name'), false);
  w.cloud.upgrade();
  await a.sync.syncNow();
  assert.equal(a.sync.access().state, 'waiting');
  assert.equal(rowFor(w, a).name, '櫃台 平板');
  assert.equal(a.sync.access().name, '櫃台 平板');
});

test('換版時沒有預設名稱可用：照舊寫成「裝置」', async () => {
  const { w, a } = await legacyPair();
  w.cloud.upgrade();
  await a.sync.syncNow();
  assert.equal(rowFor(w, a).name, '裝置');
  w.cloud.approve(a.config().deviceId);
  await a.fire();
  assert.equal(a.sync.access().name, '裝置');
});

test('1.4.0 留下來的設定檔沒有名稱：同步一次就補上；雲端沒說名稱（1.4.0 的小程式）就維持原狀', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  const saved = Object.assign({}, a.box.saved);
  delete saved.name;
  a.box.saved = saved;
  const again = await device(w, a);
  again.after = (body, answer) => { delete answer.name; return answer; };
  await again.sync.start();
  assert.equal(again.sync.access().name, '');
  await again.fire();
  assert.equal(again.sync.status().state, 'idle');
  assert.equal(again.sync.access().name, '');
  again.after = null;
  await again.sync.syncNow();
  assert.equal(again.sync.access().name, '第一台');
  assert.equal(again.config().name, '第一台');
  // 雲端回了奇怪的東西（不是文字）：不理它。
  again.after = (body, answer) => { answer.name = { bad: 1 }; return answer; };
  await again.sync.syncNow();
  assert.equal(again.sync.access().name, '第一台');
});

test('裝置密碼與連結碼只在設定檔裡：資料庫、備份檔都沒有', async () => {
  const w = world();
  const { a } = await linkedPair(w);
  await a.sale([[TOTE, 1]], T + 1000);
  await a.sync.syncNow();
  const secret = a.config().secret;
  const dump = JSON.stringify(await a.store.exportAll());
  assert.equal(dump.indexOf(secret), -1);
  assert.equal(dump.indexOf(KEY), -1);
  assert.equal(JSON.stringify(a.sync.status()).indexOf(secret), -1);
  assert.equal(JSON.stringify(a.sync.access()).indexOf(secret), -1);
  // 等待中的裝置也一樣。
  const b = await device(w);
  await b.sync.request(CODE);
  const text = JSON.stringify([await b.store.exportAll(), b.sync.status(), b.sync.access()]);
  assert.equal(text.indexOf(b.config().secret), -1);
  assert.equal(text.indexOf(KEY), -1);
});

test('瀏覽器不能產生安全的亂數：不讓它連結，不退而求其次', async () => {
  const w = world();
  const b = await device(w);
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
  try {
    await assert.rejects(() => b.sync.request(CODE), (e) => e.code === 'random' && /裝置密碼/.test(e.message));
  } finally {
    Object.defineProperty(globalThis, 'crypto', real);
  }
  assert.equal(w.cloud.calls.length, 0);
  assert.equal(b.sync.linked(), false);
});
