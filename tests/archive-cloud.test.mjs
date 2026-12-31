// 封存之後的通訊：世代（epoch）與界線（floor）、舊版 App 被要求更新、log 怎麼換。
// 跑的是和正式小程式同一份邏輯（handleRequest、runArchive），試算表換成記憶體裡的陣列。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCloud, gs } from './mock-cloud.mjs';
import { productDoc, saleDoc, stockDoc } from '../js/sync-core.js';

const KEY = 'testkeyTESTKEY0123456789';
const A = { id: 'deviceaaaa0001', secret: 'a'.repeat(43) };
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(2026, 0, 1, 9, 0, 0).getTime();
const F = new Date(2026, 5, 1, 0, 0, 0).getTime() - 1;

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 9 };
const sale = (id, time, qty) => ({
  id: id, no: 'N-' + id, time: time, day: '2026-01-01', total: 350 * qty, subtotal: 350 * qty, discount: 0, payMethod: '現金', paid: 350 * qty, change: 0,
  voided: false, voidedAt: null, items: [{ productId: 'a', barcode: '', name: '帆布提袋', category: '', price: 350, qty: qty, subtotal: 350 * qty, discount: 0, gift: 0 }]
});

function cloud() {
  let t = F + 200 * DAY;
  const c = createCloud({ key: KEY, now: () => (t += 1000), approve: 'auto' });
  assert.equal(c.handle({ v: 2, invite: KEY, op: 'join', device: A }).ok, true);
  return c;
}
const sync = (c, extra) => c.handle(Object.assign({ v: 2, op: 'sync', device: A, since: 0 }, extra || {}));

// 雲端有：商品、庫存 20、界線以前賣 2 與 1、界線以後賣 1。
function filled() {
  const c = cloud();
  const docs = [productDoc(TOTE), stockDoc('a', { base: 20, baseAt: T0 }), saleDoc(sale('s1', T0 + DAY, 2)), saleDoc(sale('s2', T0 + 2 * DAY, 1)), saleDoc(sale('s3', F + DAY, 1))];
  assert.equal(sync(c, { docs: docs }).ok, true);
  return c;
}

test('還沒封存過：回應和以前一樣，沒有 epoch 與 floor；App 送 epoch 0 或不送都照常', () => {
  const c = filled();
  const plain = sync(c);
  assert.equal(plain.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'epoch'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'floor'), false);
  const withEpoch = sync(c, { epoch: 0 });
  assert.equal(withEpoch.ok, true);
  assert.equal(withEpoch.docs.length, 5);
  assert.equal(Object.prototype.hasOwnProperty.call(c.handle({ v: 2, op: 'hello', device: A }), 'epoch'), false);
});

test('封存：log 換成留下的列加上補的庫存基準，流水號照新的位置重編；回傳統計', () => {
  const c = filled();
  const result = c.archive(F);
  assert.deepEqual(result, { before: 5, after: 4, salesMoved: 2, salesKept: 1, rebased: 1, epoch: 1, floor: F });
  assert.deepEqual(c.rows.map((r) => r[0]), ['1', '2', '3', '4']);
  assert.deepEqual(c.rows.map((r) => r[3] + ':' + r[4]), ['product:a', 'stock:a', 'sale:s3', 'stock:a']);
  assert.deepEqual(c.docAt(4).v, { base: 17, baseAt: F });
  assert.equal(c.docAt(4).a, F);
  assert.equal(c.rows[3][7], '庫存 17（封存時結算）');
  assert.ok(c.rows.every((r) => r.length === 13 && r.every((cell) => typeof cell === 'string')));
});

test('封存之後：送舊世代的同步被擋下來（不收資料、不給資料），回應裡有新的世代與界線；改送新的就照常，回應也帶著', () => {
  const c = filled();
  c.archive(F);
  const before = c.rows.length;
  const stale = sync(c, { epoch: 0, since: 5, docs: [saleDoc(sale('s9', F + 9 * DAY, 1))] });
  assert.deepEqual(stale, { ok: false, error: 'epoch', epoch: 1, floor: F });
  assert.equal(c.rows.length, before, '沒有收下');
  const fresh = sync(c, { epoch: 1, docs: [saleDoc(sale('s9', F + 9 * DAY, 1))] });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.epoch, 1);
  assert.equal(fresh.floor, F);
  assert.equal(fresh.docs.length, before + 1);
  const state = c.handle({ v: 2, op: 'hello', device: A });
  assert.equal(state.epoch, 1);
  assert.equal(state.floor, F);
});

test('封存之後，舊版 App（不會送 epoch）同步被要求更新，什麼都不收；申請與問狀態照常', () => {
  const c = filled();
  c.archive(F);
  const before = c.rows.length;
  assert.deepEqual(sync(c, { docs: [saleDoc(sale('s9', F + 9 * DAY, 1))] }), { ok: false, error: 'request' });
  assert.equal(c.rows.length, before);
  assert.equal(c.handle({ v: 2, op: 'hello', device: A }).ok, true);
  assert.equal(c.handle({ v: 2, invite: KEY, op: 'join', device: A }).ok, true);
});

test('epoch 要是 0 以上的整數，不是就當成格式不對', () => {
  const c = filled();
  [-1, 1.5, '0', null, {}].forEach((bad) => {
    assert.deepEqual(sync(c, { epoch: bad }), { ok: false, error: 'request' }, JSON.stringify(bad));
  });
});

test('App 記的世代比雲端新（例如雲端重建過）：一樣擋下來並告訴它現在的世代', () => {
  const c = filled();
  assert.deepEqual(sync(c, { epoch: 3 }), { ok: false, error: 'epoch', epoch: 0, floor: 0 });
});

test('再封存一次：世代再加 1；界線比上一次早的話不會往回退，也不會多移出什麼', () => {
  const c = filled();
  c.archive(F);
  const rows = c.rows.map((r) => r.slice());
  const again = c.archive(F - 30 * DAY);
  assert.equal(again.epoch, 2);
  assert.equal(again.floor, F);
  assert.equal(again.salesMoved, 0);
  assert.deepEqual(c.rows, rows);
});

test('封存兩次、界線往後推：第二次從上一次補的基準接著算，庫存還是對的', () => {
  const c = filled();
  c.archive(F);                                   // 基準變成 17（界線 F）
  sync(c, { epoch: 1, docs: [saleDoc(sale('s4', F + 2 * DAY, 3))] });
  const F2 = F + 100 * DAY;
  const result = c.archive(F2);                   // s3（賣 1）、s4（賣 3）都在新界線以前
  assert.equal(result.salesMoved, 2);
  assert.equal(result.epoch, 2);
  const last = c.docAt(c.rows.length);
  assert.deepEqual(last.v, { base: 13, baseAt: F2 });
  assert.deepEqual(c.rows.map((r) => r[3]), ['product', 'stock', 'stock', 'stock']);
});

test('沒有東西可以移出時可以整個跳過（選單的兩個動作用這種）：log、世代、界線都不動，連新的 log 都不開；有東西可以移出就照常', () => {
  const c = filled();
  const env = c.archiveEnv();
  let began = 0;
  const watched = Object.assign({}, env, { beginLog: function () { began += 1; return env.beginLog(); } });
  const before = JSON.stringify(c.rows);
  const early = T0 - DAY;                                   // 界線在所有交易之前
  assert.deepEqual(gs.runArchive(watched, early, 0, true), { before: 5, after: 5, salesMoved: 0, salesKept: 3, rebased: 0, epoch: 0, floor: early, skipped: true });
  assert.equal(began, 0);
  assert.equal(JSON.stringify(c.rows), before);
  assert.equal(c.epoch, 0);
  assert.equal(c.floor, 0);
  assert.equal(sync(c, { epoch: 0 }).ok, true, '裝置用原本的世代照常同步');
  // 有東西可以移出：照常封存，回傳的統計沒有 skipped。
  const real = gs.runArchive(watched, F, 0, true);
  assert.equal(real.salesMoved, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(real, 'skipped'), false);
  assert.equal(began, 1);
  assert.equal(c.epoch, 1);
  assert.equal(c.floor, F);
  // 封存過之後又沒有東西可以移出：世代、界線維持上一次的；回傳的界線是「這一次想用的」，給畫面寫日期用。
  const later = F + DAY / 2;                                // 留下的那一筆是界線後一天賣的，還在這條新界線之後
  const again = gs.runArchive(watched, later, 0, true);
  assert.deepEqual(again, { before: 4, after: 4, salesMoved: 0, salesKept: 1, rebased: 0, epoch: 1, floor: later, skipped: true });
  assert.equal(began, 1);
  assert.equal(c.epoch, 1);
  assert.equal(c.floor, F);
});

test('沒說要跳過的（原本的行為）：沒有東西可以移出也照樣換一次，世代加 1', () => {
  const c = filled();
  const result = gs.runArchive(c.archiveEnv(), T0 - DAY);
  assert.equal(result.salesMoved, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'skipped'), false);
  assert.equal(result.epoch, 1);
  assert.equal(c.epoch, 1);
  assert.equal(c.floor, T0 - DAY);
  assert.equal(c.rows.length, 5);
});

test('一次讀寫的列數有上限：列數超過一批也照樣處理完（這裡用小批量驗證分批的邏輯）', () => {
  const c = cloud();
  const docs = [stockDoc('a', { base: 500, baseAt: T0 })];
  for (let n = 0; n < 40; n++) docs.push(saleDoc(sale('o' + n, T0 + DAY + n, 1)));
  for (let n = 0; n < 23; n++) docs.push(saleDoc(sale('k' + n, F + DAY + n, 1)));
  assert.equal(sync(c, { docs: docs }).ok, true);
  const result = gs.runArchive(c.archiveEnv(), F, 7);   // 一批 7 列
  assert.equal(result.before, 64);
  assert.equal(result.salesMoved, 40);
  assert.equal(result.salesKept, 23);
  assert.equal(result.after, 25);
  assert.deepEqual(c.docAt(25).v, { base: 460, baseAt: F });
  assert.deepEqual(c.rows.map((r) => r[0]), Array.from({ length: 25 }, (x, n) => String(n + 1)));
});
