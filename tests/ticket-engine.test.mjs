// 號碼牌（手機這一邊）：存號碼牌、每次連雲端都帶著、被停用時的狀態、換新的身分重新申請。
// 小程式那一邊的規則在 tests/ticket-cloud.test.mjs。這裡用假雲端＋假時間跑真正的同步引擎（js/sync.js）。
// 「複製的手機」：把一台的連結設定與號碼牌整份複製到另一台（資料庫是空的），兩台從此拿著同一個身分。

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

const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const DEP2 = 'AKfycb' + 'y9Z8x7W6v5U4t3S2r1Q0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const T0 = new Date(2026, 11, 31, 10, 0, 0).getTime();
const MIN = 60 * 1000;
const TK = (n) => 'ticket' + String(n).padStart(12, '0');
const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 20, createdAt: 1, updatedAt: 100 };
const copy = (value) => JSON.parse(JSON.stringify(value));

function cartOf(pairs) {
  let cart = emptyCart();
  pairs.forEach(([product, qty]) => { cart = addProduct(cart, product, qty); });
  return cart;
}

function world(options) {
  const clock = { now: T0 };
  const cloud = createCloud(Object.assign({ key: KEY, now: () => clock.now }, options || {}));
  return { clock, cloud, wait: (ms) => { clock.now += ms; } };
}

// 一台裝置。opts.from：同一台重新開啟 App（同一份儲存）；opts.box／opts.idb：和另一個畫面共用儲存；
// opts.lock：畫面之間的鎖；opts.tickets === false：不給號碼牌的儲存格（1.6.4 以前的組法）。
async function device(w, opts) {
  const o = opts || {};
  const idb = o.from ? o.from.idb : (o.idb || new IDBFactory());
  const box = o.from ? o.from.box : (o.box || { saved: null, tickets: null });
  const store = await openStore('pos-test', idb);
  const timers = [];
  let nextId = 1;
  const held = [];
  const d = { store: store, timers: timers, online: true, idb: idb, box: box, sent: [] };
  // 放行所有被拖住的回應。
  d.release = () => { held.splice(0).forEach((resolve) => resolve()); };
  const deps = {
    store: store,
    config: {
      get: () => (box.saved ? copy(box.saved) : null),
      set: (value) => { box.saved = copy(value); },
      clear: () => { box.saved = null; }
    },
    post: async (dep, body) => {
      if (!d.online) throw new Error('offline');
      assert.equal(dep, DEP);
      d.sent.push(copy(body));
      // hold：先讓雲端處理，回應等測試放行才送到（用來排出「回應的順序顛倒」）。
      const answer = w.cloud.handle(body);
      if (d.hold) await new Promise((resolve) => { held.push(resolve); });
      return d.after ? d.after(body, answer) : answer;
    },
    now: () => w.clock.now,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ id: id, fn: fn, ms: ms }); return id; },
    clearTimer: (id) => { const n = timers.findIndex((t) => t.id === id); if (n >= 0) timers.splice(n, 1); },
    isOnline: () => d.online
  };
  if (o.tickets !== false) {
    deps.tickets = {
      get: () => (box.tickets ? copy(box.tickets) : null),
      set: (value) => { box.tickets = copy(value); },
      clear: () => { box.tickets = null; }
    };
  }
  if (o.lock) deps.lock = o.lock;
  d.sync = createSync(deps);
  d.config = () => box.saved;
  // 這台現在存著的號碼牌（存的是 { t: 號碼牌, n: 發號的次序 }）。
  d.ticket = () => {
    const kept = box.tickets && box.saved ? box.tickets[box.saved.deviceId] : undefined;
    return kept && typeof kept === 'object' ? kept.t : kept;
  };
  d.fire = async () => { const t = timers.shift(); assert.ok(t, '沒有排定的動作'); await t.fn(); };
  d.sale = (pairs, time) => store.createSale({ cart: cartOf(pairs), payMethod: '現金', paid: 100000, time: time });
  // 這台送出去的最後一個請求帶的號碼牌。
  d.lastT = () => d.sent[d.sent.length - 1].device.t;
  return d;
}

// 等到這台再送出 more 個請求（從 from 個算起）。要先看到請求真的送出去了，才談得上「它的回應被拖住」；
// 不用固定等幾毫秒，電腦忙的時候才不會等不到。
async function sentMore(d, from, more) {
  const want = from + (more === undefined ? 1 : more);
  for (let n = 0; n < 1000 && d.sent.length < want; n++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(d.sent.length >= want, '等不到請求送出：要 ' + want + ' 個，目前 ' + d.sent.length + ' 個');
}
// 再多等一下，讓「不該送出去的」有機會露出來（排隊中的請求這時不應該送出）。
const grace = () => new Promise((resolve) => setTimeout(resolve, 30));

// 申請 → 擁有人打勾 → 完成連結。
async function linkUp(w, d, name) {
  const got = await d.sync.request(CODE, { name: name || '櫃台' });
  if (got.state === 'pending') {
    w.cloud.approve(d.config().deviceId);
    await d.sync.checkNow();
  }
  assert.equal(d.sync.access().state, 'granted');
  return d.sync.link(undefined, { mode: 'merge' });
}

// 另一支手機：連結設定與號碼牌是從 from 整份複製來的。
async function cloneOf(w, from) {
  const d = await device(w);
  d.box.saved = copy(from.box.saved);
  d.box.tickets = copy(from.box.tickets);
  await d.sync.start();
  return d;
}

// 兩支手機共用同一個身分，一路同步到被發現為止。回傳 { a, b }：a 是原本那支，b 是複製的。
async function clashed(w) {
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await linkUp(w, a);
  const b = await cloneOf(w, a);
  await b.fire();                       // 複製的那支也同步一次（還沒換號，分不出來）
  assert.equal(b.sync.status().state, 'idle');
  w.wait(5 * MIN);
  await a.sync.syncNow();               // 原本那支拿到新的號碼牌
  await b.sync.syncNow();               // 複製的那支帶舊的來，又換了一張
  assert.equal(a.sync.access().state, 'none');
  assert.equal(b.sync.access().state, 'none');
  await a.sync.syncNow();               // 原本那支手上的已經作廢：被發現
  assert.equal(a.sync.access().state, 'dup');
  return { a, b };
}

// ---------- 存與帶 ----------

test('連結後拿到號碼牌：存在另外一格（不在連結設定裡），之後每次連雲端都帶著它', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  const id = a.config().deviceId;
  assert.equal(a.ticket(), TK(1));
  // 存的是號碼牌和它的次序（雲端發的時間）：之後靠次序分辨哪一張比較新。
  assert.deepEqual(a.box.tickets, { [id]: { t: TK(1), n: T0 } });
  assert.equal(JSON.stringify(a.box.saved).indexOf('ticket'), -1, '連結設定裡沒有號碼牌');
  // 申請時還沒有號碼牌：帶空的；核准後第一次問就拿到，之後都帶著。
  assert.equal(a.sent[0].op, 'join');
  assert.equal(a.sent[0].device.t, '');
  const after = a.sent.findIndex((body) => body.device.t === TK(1));
  assert.ok(after > 0);
  a.sent.slice(after).forEach((body) => assert.equal(body.device.t, TK(1), body.op));
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(1));
  await a.sync.shareCode();
  assert.equal(a.sent[a.sent.length - 1].op, 'invite');
  assert.equal(a.lastT(), TK(1));
});

test('過了 5 分鐘的那一次同步拿到新的號碼牌：存起來，下一次帶新的', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  w.wait(5 * MIN);
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(1));
  assert.equal(a.ticket(), TK(2));
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(2));
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(w.cloud.dups.length, 0);
});

test('App 關掉再開（同一份儲存）：帶著存起來的號碼牌，照常同步', async () => {
  const w = world();
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await linkUp(w, a);
  w.wait(5 * MIN);
  await a.sync.syncNow();
  w.wait(5 * MIN);
  await a.sync.syncNow();
  assert.equal(a.ticket(), TK(3));
  const again = await device(w, { from: a });
  await again.sync.start();
  await again.fire();
  assert.equal(again.sent[0].device.t, TK(3));
  assert.equal(again.sync.status().state, 'idle');
  assert.equal(again.sync.access().state, 'none');
  assert.equal(w.cloud.dups.length, 0);
});

test('雲端換了號碼牌、回應在路上不見：下次帶原本那張，雲端補發，不會被停用', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  w.wait(5 * MIN);
  w.cloud.loseNext(1);
  const st = await a.sync.syncNow();
  assert.equal(st.state, 'error');
  assert.equal(a.ticket(), TK(1), '這台沒收到新的');
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(1));
  assert.equal(a.ticket(), TK(3));
  assert.equal(a.sync.status().state, 'idle');
  await a.sync.syncNow();
  assert.equal(a.sync.access().state, 'none');
  assert.equal(w.cloud.dups.length, 0);
});

test('收到的號碼牌樣子不對（不是小程式會發的）：不存，繼續帶原本那張', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  for (const bad of ['short', 'has space in the ticket', 5, { x: 1 }, 'a'.repeat(65), '']) {
    a.after = (body, answer) => Object.assign({}, answer, { t: bad });
    await a.sync.syncNow();
    assert.equal(a.ticket(), TK(1), JSON.stringify(bad));
  }
  a.after = null;
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(1));
});

test('存著的號碼牌壞掉了（不是字、樣子不對）：當成沒有，帶空的', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  const id = a.config().deviceId;
  for (const broken of [{ [id]: 5 }, { [id]: 'bad ticket' }, { [id]: { t: 'bad ticket', n: 1 } }, { [id]: { n: 1 } }, { [id]: null }, 'text', [TK(1)], { other: TK(1) }]) {
    a.box.tickets = broken;
    await a.sync.syncNow();
    assert.equal(a.lastT(), '', JSON.stringify(broken));
    // 只發過第一張的時候，帶空的來雲端會補發一張：存得回去，這台照常同步。
    assert.equal(a.sync.status().state, 'idle');
    assert.match(a.box.tickets[id].t, /^ticket\d{12}$/);
  }
  assert.equal(w.cloud.dups.length, 0);
});

test('小程式還是舊版（不認得號碼牌）：App 照常運作，只是沒有號碼牌可以存', async () => {
  const w = world({ script: '1.5' });
  const a = await device(w);
  await a.store.putProducts([TOTE]);
  await linkUp(w, a);
  w.wait(10 * MIN);
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.box.tickets, null);
  assert.equal(a.lastT(), '');
  assert.ok(w.cloud.rows.length > 0, '資料照常上傳');
});

test('沒有號碼牌的儲存格（1.6.4 以前的組法）：請求裡不帶號碼牌，和以前一模一樣', async () => {
  const w = world();
  const a = await device(w, { tickets: false });
  await linkUp(w, a);
  w.wait(10 * MIN);
  await a.sync.syncNow();
  a.sent.forEach((body) => assert.equal('t' in body.device, false, body.op));
  assert.equal(a.sync.status().state, 'idle');
  assert.deepEqual(w.cloud.tickets, {});
});

// ---------- 兩支手機共用一個身分 ----------

test('複製的手機：換號之後被發現，兩支都變成「已停用」，不再同步；各自的資料留在各自那一台', async () => {
  const w = world();
  const { a, b } = await clashed(w);
  assert.equal(w.cloud.devices[0].ok, false, '勾被拿掉');
  assert.equal(w.cloud.dups.length, 1);
  // 原本那支：不算出錯，仍然算已連結，每分鐘問一次。
  assert.equal(a.sync.linked(), true);
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.sync.status().error, '');
  assert.deepEqual(a.timers.map((t) => t.ms), [60000]);
  assert.equal(a.config().dup, true);
  // 複製的那支下一次同步也收到已停用。
  await b.sync.syncNow();
  assert.equal(b.sync.access().state, 'dup');
  assert.deepEqual(b.timers.map((t) => t.ms), [60000]);
  // 停用期間照常結帳，資料留在這台。
  const rows = w.cloud.rows.length;
  await a.sale([[TOTE, 1]], w.clock.now);
  assert.ok((await a.store.countDirty()) > 0);
  assert.deepEqual(a.timers.map((t) => t.ms), [60000], '不會因為有新資料就提前同步');
  await a.fire();
  assert.equal(w.cloud.rows.length, rows);
  assert.equal(a.sync.access().state, 'dup');
  assert.ok(a.sync.status().pending > 0);
  // 每分鐘問的是狀態（hello），不是同步。
  assert.equal(a.sent[a.sent.length - 1].op, 'hello');
  // 做不了的事：立即同步沒有作用、要不到連結碼。
  const before = a.sent.length;
  await a.sync.syncNow();
  assert.equal(a.sent[a.sent.length - 1].op, 'hello');
  assert.ok(a.sent.length > before);
  await assert.rejects(() => a.sync.shareCode(), (e) => e.code === 'dup');
});

test('停用的狀態會存下來：App 關掉再開還是已停用，並且繼續每分鐘問', async () => {
  const w = world();
  const { a } = await clashed(w);
  const again = await device(w, { from: a });
  await again.sync.start();
  assert.equal(again.sync.access().state, 'dup');
  assert.equal(again.sync.linked(), true);
  assert.deepEqual(again.timers.map((t) => t.ms), [0]);
  await again.fire();
  assert.equal(again.sent[0].op, 'hello');
  assert.equal(again.sync.access().state, 'dup');
  assert.deepEqual(again.timers.map((t) => t.ms), [60000]);
});

test('擁有人把勾打回去：先問到的那支自動恢復、補傳沒上傳的資料；另一支如果還在用，兩支又一起停用', async () => {
  const w = world();
  const { a, b } = await clashed(w);
  await b.sync.syncNow();
  await a.sale([[TOTE, 2]], w.clock.now);
  const rows = w.cloud.rows.length;
  w.cloud.approve(a.config().deviceId);
  w.wait(MIN);
  await a.fire();                                  // 每分鐘問一次的那一次
  assert.equal(a.sync.access().state, 'none');
  assert.equal(a.config().dup, undefined);
  assert.equal(a.sync.status().state, 'idle');
  assert.ok(w.cloud.rows.length > rows, '沒上傳的補傳了');
  assert.equal(await a.store.countDirty(), 0);
  assert.equal(w.cloud.flagged[a.config().deviceId], undefined);
  // 另一支還在用：它一問，又被發現。
  w.wait(MIN);
  await b.fire();
  assert.equal(b.sync.access().state, 'dup');
  assert.equal(w.cloud.devices[0].ok, false);
  assert.equal(w.cloud.dups.length, 2);
  await a.sync.syncNow();
  assert.equal(a.sync.access().state, 'dup');
});

test('停用時連不上雲端：等一下再問（5 秒、15 秒…），連上後照常', async () => {
  const w = world();
  const { a } = await clashed(w);
  a.online = false;
  await a.fire();
  assert.deepEqual(a.timers.map((t) => t.ms), [5000]);
  await a.fire();
  assert.deepEqual(a.timers.map((t) => t.ms), [15000]);
  assert.equal(a.sync.access().state, 'dup');
  a.online = true;
  await a.fire();
  assert.deepEqual(a.timers.map((t) => t.ms), [60000]);
});

// ---------- 換新的身分重新申請 ----------

test('換新的身分重新申請：這台產生新的識別碼與密碼去申請，資料與還沒上傳的都留著；核准後拿到新的代號，接著同步', async () => {
  const w = world({ picks: [1111, 2222] });
  const { a, b } = await clashed(w);
  await a.sale([[TOTE, 1]], w.clock.now);
  const dirty = await a.store.countDirty();
  assert.ok(dirty > 0);
  const old = copy(a.config());
  const rows = w.cloud.rows.length;

  const acc = await a.sync.renew(CODE);
  assert.equal(acc.state, 'waiting');
  assert.equal(acc.check, '2222');
  assert.equal(acc.name, '櫃台');
  const now = a.config();
  assert.notEqual(now.deviceId, old.deviceId);
  assert.notEqual(now.secret, old.secret);
  assert.match(now.deviceId, /^[0-9a-z]{12,}$/);
  assert.match(now.secret, /^[A-Za-z0-9_-]{40,64}$/);
  assert.equal(now.dup, undefined);
  assert.equal(now.invite, KEY);
  assert.equal(a.sync.linked(), true, '仍然算已連結：資料留著等補傳');
  assert.equal(a.sync.status().device.code, 'A', '核准之前單號還是舊的代號');
  assert.equal(await a.store.countDirty(), dirty);
  assert.equal((a.box.tickets || {})[old.deviceId], undefined, '舊身分的號碼牌丟掉了');
  // 雲端：多一列等待核准（名稱一樣），舊的那一列還是沒打勾。
  assert.equal(w.cloud.devices.length, 2);
  assert.deepEqual(w.cloud.devices.map((r) => [r.id === old.deviceId, r.ok, r.name, r.check]), [[true, false, '櫃台', '1111'], [false, false, '櫃台', '2222']]);
  assert.deepEqual(a.timers.map((t) => t.ms), [5000], '等待核准，每 5 秒問一次');

  // 擁有人核准新的那一列。
  w.cloud.approve(now.deviceId);
  await a.fire();
  assert.equal(a.sync.access().state, 'none');
  assert.equal(a.sync.status().device.code, 'B');
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.config().invite, undefined, '核准之後連結碼不留在這台');
  assert.ok(w.cloud.rows.length > rows, '沒上傳的交易補傳了');
  assert.equal(await a.store.countDirty(), 0);
  assert.equal(w.cloud.docAt(w.cloud.rows.length).dev, 'B');
  // 新的身分有自己的號碼牌，之後照常換號。
  assert.match(a.ticket(), /^ticket\d{12}$/);
  w.wait(5 * MIN);
  await a.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(a.sync.access().state, 'none');
  // 新開的單號用新的代號。
  const sale = await a.sale([[TOTE, 1]], w.clock.now);
  assert.match(sale.no, /-B\d{4}$/);
  // 複製的那支還是停用（舊的那一列沒有打勾）。
  await b.sync.syncNow();
  assert.equal(b.sync.access().state, 'dup');
  assert.equal(w.cloud.devices[0].ok, false);
});

test('換新的身分：連結碼不對（已經換過）就不動，這台維持已停用、身分不變；再用對的連結碼成功，雲端只多一列', async () => {
  const w = world();
  const { a } = await clashed(w);
  const old = copy(a.config());
  await assert.rejects(() => a.sync.renew(formatLinkCode({ dep: DEP, key: 'wrongWRONGwrong123456789' })), (e) => e.code === 'invite');
  assert.equal(a.sync.access().state, 'dup');
  assert.deepEqual(a.config(), old);
  assert.equal(w.cloud.devices.length, 1);
  const acc = await a.sync.renew(CODE);
  assert.equal(acc.state, 'waiting');
  assert.equal(w.cloud.devices.length, 2);
});

test('換新的身分：連不上雲端就不動；之後再按一次，用的是同一組新身分（雲端不會多出兩列）', async () => {
  const w = world();
  const { a } = await clashed(w);
  const old = copy(a.config());
  a.online = false;
  await assert.rejects(() => a.sync.renew(CODE), (e) => e.code === 'network');
  assert.equal(a.sync.access().state, 'dup');
  assert.deepEqual(a.config(), old);
  assert.deepEqual(a.timers.map((t) => t.ms), [60000], '照舊每分鐘問一次');
  // 雲端收到了、回應在路上不見：這台以為沒成功。
  a.online = true;
  w.cloud.loseNext(1);
  await assert.rejects(() => a.sync.renew(CODE), (e) => e.code === 'network');
  assert.equal(a.sync.access().state, 'dup');
  assert.equal(w.cloud.devices.length, 2, '雲端其實已經多了一列');
  const acc = await a.sync.renew(CODE);
  assert.equal(acc.state, 'waiting');
  assert.equal(w.cloud.devices.length, 2, '同一組新身分，對到同一列');
  assert.equal(a.config().deviceId, w.cloud.devices[1].id);
});

test('換新的身分：不是連結碼、或是另一份試算表的連結碼，不會送出任何請求', async () => {
  const w = world();
  const { a } = await clashed(w);
  const sent = a.sent.length;
  await assert.rejects(() => a.sync.renew('亂打的'), (e) => e.code === 'format');
  await assert.rejects(() => a.sync.renew(formatLinkCode({ dep: DEP2, key: KEY })), (e) => e.code === 'format' && /另一份/.test(e.message));
  assert.equal(a.sent.length, sent);
  assert.equal(a.sync.access().state, 'dup');
});

test('換新的身分：只有「已停用」的時候能用', async () => {
  const w = world();
  const a = await device(w);
  await assert.rejects(() => a.sync.renew(CODE), /不需要/);
  await linkUp(w, a);
  const before = copy(a.config());
  await assert.rejects(() => a.sync.renew(CODE), /不需要/);
  assert.deepEqual(a.config(), before);
  w.cloud.revoke(a.config().deviceId);
  await a.sync.syncNow();
  assert.equal(a.sync.access().state, 'revoked');
  await assert.rejects(() => a.sync.renew(CODE), /不需要/);
});

test('換新的身分之後等待核准時，App 關掉再開：還在等，核對碼還在，核准後照常', async () => {
  const w = world({ picks: [1111, 2222] });
  const { a } = await clashed(w);
  await a.sync.renew(CODE);
  const again = await device(w, { from: a });
  await again.sync.start();
  assert.equal(again.sync.access().state, 'waiting');
  assert.equal(again.sync.access().check, '2222');
  assert.equal(again.sync.linked(), true);
  w.cloud.approve(again.config().deviceId);
  await again.fire();
  assert.equal(again.sync.access().state, 'none');
  assert.equal(again.sync.status().device.code, 'B');
});

// ---------- 解除連結與清除 ----------

test('解除連結再連回來（沒有被停用）：身分與號碼牌都留著，照常通過，還是同一個代號', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  w.wait(5 * MIN);
  await a.sync.syncNow();
  const id = a.config().deviceId;
  await a.sync.unlink();
  assert.deepEqual(a.box.tickets, { [id]: { t: TK(2), n: T0 + 5 * MIN } }, '號碼牌留著');
  w.wait(20 * MIN);
  const got = await a.sync.request(CODE, { name: '櫃台' });
  assert.equal(got.state, 'approved');
  assert.equal(a.sent[a.sent.length - 1].device.t, TK(2));
  await a.sync.link(undefined, { mode: 'merge' });
  assert.equal(a.sync.status().device.code, 'A');
  assert.equal(a.config().deviceId, id);
  assert.equal(w.cloud.dups.length, 0);
  assert.equal(w.cloud.devices[0].ok, true);
});

test('已停用時解除連結、再用連結碼申請：這個身分不能用了，自動換一組新的去申請', async () => {
  const w = world({ picks: [1111, 2222] });
  const { a } = await clashed(w);
  const old = a.config().deviceId;
  const oldSecret = a.config().secret;
  await a.sync.unlink();
  assert.equal(a.sync.linked(), false);
  const got = await a.sync.request(CODE, { name: '櫃台' });
  assert.deepEqual(got, { state: 'pending', check: '2222', rows: 0 });
  assert.notEqual(a.config().deviceId, old);
  assert.notEqual(a.config().secret, oldSecret, '密碼也是新的');
  assert.equal(a.box.tickets, null, '舊身分的號碼牌丟掉了');
  assert.equal(w.cloud.devices.length, 2);
  assert.equal(w.cloud.devices[0].ok, false);
  w.cloud.approve(a.config().deviceId);
  await a.sync.checkNow();
  await a.sync.link(undefined, { mode: 'merge' });
  assert.equal(a.sync.status().device.code, 'B');
  assert.equal(a.sync.status().state, 'idle');
});

test('清除全部資料（連身分一起丟）：號碼牌也清掉', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  assert.notEqual(a.box.tickets, null);
  await a.sync.unlink({ forget: true });
  assert.equal(a.box.saved, null);
  assert.equal(a.box.tickets, null);
});

// ---------- 同一支手機開兩個畫面 ----------

// 兩個畫面之間的鎖：一次只讓一個進去（和瀏覽器的 Web Locks 一樣）。
function sharedLock() {
  let line = Promise.resolve();
  return (fn) => {
    const turn = line.then(fn, fn);
    line = turn.then(() => {}, () => {});
    return turn;
  };
}

test('同一支手機開兩個畫面（共用儲存）：輪流同步、跨過好幾次換號，都不會被當成兩支手機', async () => {
  const w = world();
  const lock = sharedLock();
  const one = await device(w, { lock: lock });
  await linkUp(w, one);
  const two = await device(w, { box: one.box, idb: one.idb, lock: lock });
  await two.sync.start();
  await two.fire();
  for (let round = 0; round < 6; round++) {
    w.wait(3 * MIN);
    await one.sync.syncNow();
    await two.sync.syncNow();
    w.wait(3 * MIN);
    await two.sync.syncNow();
    await one.sync.syncNow();
  }
  assert.equal(one.sync.access().state, 'none');
  assert.equal(two.sync.access().state, 'none');
  assert.equal(w.cloud.dups.length, 0);
  assert.equal(w.cloud.devices[0].ok, true);
  assert.ok(w.cloud.ticketWrites >= 6, '真的換過好幾次');
});

test('兩個畫面同時送出、回應的順序顛倒：有鎖就排隊，不會出事', async () => {
  const w = world();
  const lock = sharedLock();
  const one = await device(w, { lock: lock });
  await linkUp(w, one);
  const two = await device(w, { box: one.box, idb: one.idb, lock: lock });
  await two.sync.start();
  await two.fire();
  w.wait(5 * MIN);
  // 第一個畫面的回應被拖住；第二個畫面這時也要同步。
  one.hold = true;
  const sentOne = one.sent.length;
  const first = one.sync.syncNow();
  const second = two.sync.syncNow();
  await sentMore(one, sentOne);
  await grace();
  assert.equal(two.sent.filter((body) => body.op === 'sync').length, 1, '第二個畫面還在排隊（只有剛開啟時那一次）');
  one.hold = false;
  one.release();
  await first;
  await second;
  await one.sync.syncNow();
  await two.sync.syncNow();
  assert.equal(w.cloud.dups.length, 0);
  assert.equal(one.sync.access().state, 'none');
  assert.equal(two.sync.access().state, 'none');
});

// 萬一鎖沒有作用（瀏覽器沒有這個功能，或拿著鎖的畫面卡住太久、另一個畫面等不到就先做了）：
// 兩個回應到的先後可能和雲端發號的先後相反。靠雲端附上的次序（tn）留下比較新的那一張。

// 沒有鎖的兩個畫面，停在要換號的時候。
async function twoScreens(w) {
  const one = await device(w);
  await linkUp(w, one);
  const two = await device(w, { box: one.box, idb: one.idb });
  await two.sync.start();
  await two.fire();
  w.wait(5 * MIN);
  return { one, two };
}

test('沒有鎖、兩個畫面的回應順序顛倒：比較舊的那一張晚到，不會蓋掉比較新的；之後兩個畫面都照常', async () => {
  const w = world();
  const { one, two } = await twoScreens(w);
  one.hold = true;
  const sentOne = one.sent.length;
  const first = one.sync.syncNow();       // 雲端先處理這一個：發第 2 張，回應被拖住
  await sentMore(one, sentOne);
  await two.sync.syncNow();               // 第二個畫面帶同一張（已經變成上一張）：雲端再發第 3 張，先到
  assert.equal(one.ticket(), TK(3));
  one.hold = false;
  one.release();
  await first;                            // 第 2 張晚到：比存著的舊，不存
  assert.equal(one.ticket(), TK(3));
  await one.sync.syncNow();
  await two.sync.syncNow();
  assert.equal(one.lastT(), TK(3));
  assert.equal(w.cloud.dups.length, 0);
  assert.equal(one.sync.access().state, 'none');
  assert.equal(two.sync.access().state, 'none');
});

test('沒有鎖、兩個回應照發號的先後到：後到的比較新，就算它帶去的不是現在存著的那一張，也要存', async () => {
  const w = world();
  const { one, two } = await twoScreens(w);
  one.hold = true;
  two.hold = true;
  const sentOne = one.sent.length;
  const sentTwo = two.sent.length;
  const first = one.sync.syncNow();       // 雲端：發第 2 張
  await sentMore(one, sentOne);
  const second = two.sync.syncNow();      // 雲端：再發第 3 張
  await sentMore(two, sentTwo);
  assert.equal(two.lastT(), TK(1), '第二個畫面送出時，第一個的回應還沒到：帶的還是第 1 張');
  one.hold = false;
  one.release();
  await first;
  assert.equal(one.ticket(), TK(2));
  two.hold = false;
  two.release();
  await second;
  assert.equal(one.ticket(), TK(3));
  await one.sync.syncNow();
  await two.sync.syncNow();
  assert.equal(w.cloud.dups.length, 0);
});

test('對照：沒有鎖的話，另一個畫面的回應還在路上時這個畫面又送一次，帶的是已經被換掉的那一張，就被當成兩支手機（所以還是要有鎖）', async () => {
  const w = world();
  const { one, two } = await twoScreens(w);
  one.hold = true;
  two.hold = true;
  const sentOne = one.sent.length;
  const sentTwo = two.sent.length;
  const first = one.sync.syncNow();       // 雲端：發第 2 張
  await sentMore(one, sentOne);
  const second = two.sync.syncNow();      // 雲端：再發第 3 張（第 2 張作廢），回應還在路上
  await sentMore(two, sentTwo);
  one.hold = false;
  one.release();
  await first;                            // 這個畫面存了第 2 張
  await one.sync.syncNow();               // 又送一次：帶的是第 2 張
  assert.equal(one.lastT(), TK(2));
  assert.equal(w.cloud.dups.length, 1);
  two.hold = false;
  two.release();
  await second;
});

test('雲端發的次序比存著的小、但這一次帶去的就是存著的那一張：照收（雲端那邊重新開始發的時候，不會卡在舊的那一張）', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  const id = a.config().deviceId;
  a.box.tickets = { [id]: { t: TK(1), n: T0 + 1000 * 24 * 60 * MIN } };
  w.wait(5 * MIN);
  await a.sync.syncNow();
  assert.deepEqual(a.box.tickets[id], { t: TK(2), n: T0 + 5 * MIN });
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(2));
  assert.equal(w.cloud.dups.length, 0);
});

test('回應裡沒有次序：照舊直接存（當成不知道次序）', async () => {
  const w = world();
  const { one, two } = await twoScreens(w);
  const id = one.config().deviceId;
  // 第一個畫面的回應（第 2 張）沒有次序、而且晚到：照以前的做法直接存（這就是沒有次序時的老問題）。
  one.hold = true;
  one.after = (body, answer) => { const res = Object.assign({}, answer); delete res.tn; return res; };
  const sentOne = one.sent.length;
  const first = one.sync.syncNow();
  await sentMore(one, sentOne);
  await two.sync.syncNow();
  one.hold = false;
  one.release();
  await first;
  assert.deepEqual(one.box.tickets[id], { t: TK(2), n: null });
});

test('回應在路上時存著的那一張被（另一個畫面）換過了：照次序決定——比存著的大才存；有一邊不知道次序就直接存', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  const id = a.config().deviceId;
  // 送出時帶第 1 張；回應在路上時，把存著的換成 stored；回應裡的號碼牌與次序改成 patch。回傳最後存著的。
  async function arrive(stored, patch) {
    a.box.tickets = { [id]: { t: TK(1), n: null } };
    a.hold = true;
    a.after = (body, answer) => Object.assign({}, answer, patch);
    const before = a.sent.length;
    const going = a.sync.syncNow();
    await sentMore(a, before);
    assert.equal(a.lastT(), TK(1));
    a.box.tickets = { [id]: copy(stored) };
    a.hold = false;
    a.release();
    await going;
    return a.box.tickets[id];
  }
  const kept = { t: TK(9), n: 100 };
  assert.deepEqual(await arrive(kept, { t: TK(40), tn: 101 }), { t: TK(40), n: 101 }, '比存著的大：存');
  assert.deepEqual(await arrive(kept, { t: TK(41), tn: 100 }), kept, '一樣大：不存');
  assert.deepEqual(await arrive(kept, { t: TK(42), tn: 99 }), kept, '比存著的小：不存');
  assert.deepEqual(await arrive({ t: TK(9), n: null }, { t: TK(43), tn: 5 }), { t: TK(43), n: 5 }, '存著的不知道次序：存');
  assert.deepEqual(await arrive(TK(9), { t: TK(44), tn: 5 }), { t: TK(44), n: 5 }, '存著的是一串字（不知道次序）：存');
  assert.deepEqual(await arrive({ t: TK(9), n: 'soon' }, { t: TK(46), tn: 5 }), { t: TK(46), n: 5 }, '存著的次序不是數字（當成不知道）：存');
  for (const odd of ['9999999999999', null, NaN, Infinity, {}]) {
    assert.deepEqual(await arrive(kept, { t: TK(45), tn: odd }), { t: TK(45), n: null }, '回應的次序不是數字：存 ' + String(odd));
  }
  assert.equal(w.cloud.dups.length, 0);
});

test('存著的是只有號碼牌、沒有次序的寫法（一串字）：照樣認得、照樣帶；換號之後存成有次序的寫法', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  const id = a.config().deviceId;
  a.box.tickets = { [id]: TK(1) };
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(1));
  assert.deepEqual(a.box.tickets, { [id]: TK(1) }, '沒有換號就不動它');
  w.wait(5 * MIN);
  await a.sync.syncNow();
  assert.deepEqual(a.box.tickets, { [id]: { t: TK(2), n: T0 + 5 * MIN } });
  assert.equal(w.cloud.dups.length, 0);
});

test('存著的那一筆樣子不對（號碼牌不是字、次序不是數字）：號碼牌不對就當成沒有；次序不對就當成不知道次序', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  const id = a.config().deviceId;
  a.box.tickets = { [id]: { t: 5, n: 1 } };
  await a.sync.syncNow();
  assert.equal(a.lastT(), '');
  assert.equal(a.ticket(), TK(2), '雲端補發的存回去了');
  a.box.tickets = { [id]: { t: TK(2), n: 'soon' } };
  await a.sync.syncNow();
  assert.equal(a.lastT(), TK(2));
  w.wait(6 * MIN);
  await a.sync.syncNow();
  assert.deepEqual(a.box.tickets[id], { t: TK(3), n: T0 + 6 * MIN });
  assert.equal(w.cloud.dups.length, 0);
});

test('同一個畫面裡，「連結新裝置」和同步同時進行：一個一個送，不會被當成兩支手機（不靠瀏覽器的鎖）', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  w.wait(5 * MIN);
  const before = a.sent.length;
  a.hold = true;
  const syncing = a.sync.syncNow();
  const sharing = a.sync.shareCode();
  await sentMore(a, before);
  await grace();
  // 兩個都要連雲端，但是只有一個送出去了（它的回應被拖住），另一個在排隊。
  assert.equal(a.sent.length, before + 1);
  const firstOp = a.sent[before].op;
  assert.equal(a.sent[before].device.t, TK(1));
  a.hold = false;
  a.release();
  await syncing;
  assert.equal(await sharing, CODE);
  // 後送的那一個帶的是剛換的那一張（前一個的回應處理完才輪到它）。
  assert.deepEqual(a.sent.slice(before).map((body) => body.op).sort(), ['invite', 'sync']);
  assert.notEqual(a.sent[before + 1].op, firstOp);
  assert.equal(a.sent[before + 1].device.t, TK(2));
  await a.sync.syncNow();
  assert.equal(w.cloud.dups.length, 0);
  assert.equal(a.sync.access().state, 'none');
});

test('對照：同一個畫面裡不排隊的話（拿掉號碼牌的儲存格就不排），兩個請求會同時送出去', async () => {
  const w = world();
  const a = await device(w, { tickets: false });
  await linkUp(w, a);
  const before = a.sent.length;
  a.hold = true;
  const syncing = a.sync.syncNow();
  const sharing = a.sync.shareCode();
  await sentMore(a, before, 2);
  assert.equal(a.sent.length, before + 2);
  a.hold = false;
  a.release();
  await syncing;
  assert.equal(await sharing, CODE);
});

test('按下換新的身分時，擁有人剛好把勾打回去：這台已經恢復了，不用換；之後照常定時同步（計時器沒有不見）', async () => {
  const w = world();
  const { a } = await clashed(w);
  w.cloud.approve(a.config().deviceId);
  // 每分鐘問一次的那一次正在路上（回應被拖住），使用者這時按了「換新的身分重新申請」。
  a.hold = true;
  const before = a.sent.length;
  const polling = a.fire();
  await sentMore(a, before);
  const renewing = a.sync.renew(CODE);
  const failed = assert.rejects(renewing, /不需要/);
  await grace();
  assert.equal(a.sent.length, before + 1, '換新身分的申請沒有送出去（在等那一次問完）');
  a.hold = false;
  a.release();
  await polling;
  await failed;
  assert.equal(a.sync.access().state, 'none');
  assert.equal(w.cloud.devices.length, 1, '沒有多申請一列');
  assert.equal(a.timers.length, 1, '下一次同步有排上');
  w.wait(MIN);
  await a.fire();
  assert.equal(a.sync.status().state, 'idle');
  assert.equal(a.timers.length, 1);
});

// ---------- 補：邊角 ----------

test('換號的那一次被雲端擋下來（剛封存過，世代不合）：新的號碼牌照樣存起來，馬上重試時帶的就是新的那一張', async () => {
  const w = world();
  const a = await device(w);
  await linkUp(w, a);
  w.cloud.archive(T0 - 1000);
  w.wait(5 * MIN);
  const writes = w.cloud.ticketWrites;
  const before = a.sent.length;
  await a.sync.syncNow();
  assert.equal(a.sync.status().state, 'idle');
  assert.deepEqual(a.sent.slice(before).map((body) => [body.op, body.device.t]), [['sync', TK(1)], ['sync', TK(2)]]);
  assert.equal(w.cloud.ticketWrites, writes + 1, '雲端只換了一次（沒有因為手機沒存到而再補發）');
  assert.equal(a.ticket(), TK(2));
});

test('換新的身分只丟掉舊身分的號碼牌，別的身分的不動', async () => {
  const w = world();
  const { a } = await clashed(w);
  const old = a.config().deviceId;
  a.box.tickets = Object.assign({ otherdevice0001: TK(50) }, a.box.tickets);
  await a.sync.renew(CODE);
  assert.deepEqual(a.box.tickets, { otherdevice0001: TK(50) });
  assert.equal(a.box.tickets[old], undefined);
});

test('申請被移除之後再申請一次：請求裡一樣帶著號碼牌那一項（還沒有就是空的）', async () => {
  const w = world();
  const a = await device(w);
  await a.sync.request(CODE, { name: '櫃台' });
  w.cloud.remove(a.config().deviceId);
  await a.sync.checkNow();
  assert.equal(a.sync.access().state, 'lapsed');
  await a.sync.reapply();
  const last = a.sent[a.sent.length - 1];
  assert.equal(last.op, 'join');
  assert.equal(last.device.t, '');
  assert.equal(a.sync.access().state, 'waiting');
});

test('用全新的身分再申請（reapply asNew）：舊身分的號碼牌丟掉', async () => {
  const w = world();
  const a = await device(w);
  await a.sync.request(CODE, { name: '櫃台' });
  const old = a.config().deviceId;
  w.cloud.remove(old);
  await a.sync.checkNow();
  a.box.tickets = { [old]: TK(9) };
  await a.sync.reapply({ asNew: true });
  assert.notEqual(a.config().deviceId, old);
  assert.equal(a.box.tickets, null);
});

test('已停用時解除連結再申請：換身分的那一次回應在路上不見，下次申請用的是同一組新身分（雲端不會多出好幾列）', async () => {
  const w = world();
  const { a } = await clashed(w);
  const old = a.config().deviceId;
  await a.sync.unlink();
  let joins = 0;
  a.after = (body, answer) => {
    if (body.op === 'join' && ++joins === 2) throw new Error('回應遺失');
    return answer;
  };
  await assert.rejects(() => a.sync.request(CODE, { name: '櫃台' }), (e) => e.code === 'network');
  a.after = null;
  assert.equal(w.cloud.devices.length, 2, '雲端已經收到新身分的申請');
  const saved = a.config().deviceId;
  assert.notEqual(saved, old, '新的身分已經存下來了');
  const got = await a.sync.request(CODE, { name: '櫃台' });
  assert.equal(got.state, 'pending');
  assert.equal(a.config().deviceId, saved);
  assert.equal(w.cloud.devices.length, 2);
});

test('已停用時按「重新檢查」：真的去問雲端；擁有人已經把勾打回去就恢復', async () => {
  const w = world();
  const { a } = await clashed(w);
  const before = a.sent.length;
  let acc = await a.sync.checkNow();
  assert.equal(acc.state, 'dup');
  assert.equal(a.sent.length, before + 1);
  assert.equal(a.sent[before].op, 'hello');
  w.cloud.approve(a.config().deviceId);
  acc = await a.sync.checkNow();
  assert.equal(acc.state, 'none');
  assert.equal(a.sync.status().state, 'idle');
});

test('換新的身分那一次申請也和其他畫面排隊（走同一把鎖）', async () => {
  const w = world();
  let locked = 0;
  const lock = (fn) => { locked += 1; return fn(); };
  const a = await device(w, { lock: lock });
  await a.store.putProducts([TOTE]);
  await linkUp(w, a);
  const b = await cloneOf(w, a);
  await b.fire();
  w.wait(5 * MIN);
  await a.sync.syncNow();
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(a.sync.access().state, 'dup');
  const before = locked;
  const sent = a.sent.length;
  await a.sync.renew(CODE);
  assert.equal(a.sent.length, sent + 1);
  assert.equal(locked, before + 1);
});

test('換過一次新身分之後又被停用（新的身分又被複製）：再換一次，用的是另一組新的', async () => {
  const w = world();
  const { a } = await clashed(w);
  const first = a.config().deviceId;
  await a.sync.renew(CODE);
  const second = a.config().deviceId;
  w.cloud.approve(second);
  await a.fire();
  assert.equal(a.sync.access().state, 'none');
  // 新的身分又被複製到另一支手機。
  const c = await cloneOf(w, a);
  await c.fire();
  w.wait(5 * MIN);
  await a.sync.syncNow();
  await c.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(a.sync.access().state, 'dup');
  await a.sync.renew(CODE);
  const third = a.config().deviceId;
  assert.equal(new Set([first, second, third]).size, 3);
  assert.equal(w.cloud.devices.length, 3);
  assert.deepEqual(w.cloud.devices.map((r) => r.id), [first, second, third]);
});
