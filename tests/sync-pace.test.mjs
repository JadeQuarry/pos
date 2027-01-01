// 多久同步一次：有人在用的那台約 15 秒，放著沒人碰的每分鐘；一天能用的快同步有上限。
// 為什麼不全部 15 秒：小程式每次同步要讀 4 次指令碼屬性，Google 給一般帳號一天 5 萬次；
// 而且小程式一次只處理一個請求，每次 1.3～2 秒，十台都 15 秒就排不完。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { createSync, FAST_PER_DAY } from '../js/sync.js';
import { formatLinkCode } from '../js/sync-core.js';
import { createCloud } from './mock-cloud.mjs';

const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
const SEC = 1000;
const TOTE = { id: 'a', barcode: '', name: '帆布提袋', category: '', price: 350, stock: 20, createdAt: 1, updatedAt: 100 };

async function linked() {
  const d = { now: T, online: true, posts: 0, visible: true, pace: null, timers: [] };
  const cloud = createCloud({ key: KEY, now: () => d.now, approve: 'auto' });
  d.store = await openStore('pos-test', new IDBFactory());
  let saved = null;
  let nextId = 1;
  d.sync = createSync({
    store: d.store,
    config: { get: () => saved, set: (v) => { saved = JSON.parse(JSON.stringify(v)); }, clear: () => { saved = null; } },
    post: async (dep, body) => {
      d.posts += 1;
      if (!d.online) throw new Error('offline');
      return cloud.handle(body);
    },
    now: () => d.now,
    setTimer: (fn, ms) => { const id = nextId++; d.timers.push({ id, fn, ms }); return id; },
    clearTimer: (id) => { d.timers = d.timers.filter((t) => t.id !== id); },
    isOnline: () => d.online,
    isVisible: () => d.visible,
    pace: { get: () => d.pace, set: (v) => { d.pace = v; } }
  });
  // 時間走到下一次排定的同步，並等它做完。
  d.fire = async () => { const t = d.timers.shift(); assert.ok(t, '沒有排定的同步'); d.now += t.ms; await t.fn(); };
  d.waits = () => d.timers.map((t) => t.ms);
  await d.sync.link(CODE, { mode: 'merge' });
  return d;
}

test('放著沒人碰：每分鐘一次', async () => {
  const d = await linked();
  assert.deepEqual(d.waits(), [60 * SEC]);
  await d.fire();
  assert.deepEqual(d.waits(), [60 * SEC]);
});

test('有人在用：每 15 秒一次，最後一次碰它 2 分鐘後回到每分鐘', async () => {
  const d = await linked();
  d.sync.touch();
  const seen = [];
  for (let n = 0; n < 9; n++) { seen.push(d.waits()[0]); await d.fire(); }
  assert.deepEqual(seen, Array(8).fill(15 * SEC).concat(60 * SEC));
});

test('放了一陣子再碰它：馬上同步，不等那一分鐘', async () => {
  const d = await linked();
  d.now += 40 * SEC;
  d.sync.touch();
  assert.deepEqual(d.waits(), [0]);
});

test('連續點很多下：只排一次，不會越點越往後延', async () => {
  const d = await linked();
  d.now += 5 * SEC;
  d.sync.touch();
  assert.deepEqual(d.waits(), [10 * SEC]);
  const first = d.timers[0].id;
  d.now += 4 * SEC;
  d.sync.touch();
  d.sync.touch();
  assert.deepEqual(d.timers.map((t) => t.id), [first]);
});

test('剛結帳、2 秒後就要上傳：點畫面不會把它往後延', async () => {
  const d = await linked();
  await d.store.putProduct(TOTE);
  assert.deepEqual(d.waits(), [2 * SEC]);
  d.sync.touch();
  assert.deepEqual(d.waits(), [2 * SEC]);
});

test('畫面沒亮著：不加快', async () => {
  const d = await linked();
  d.sync.touch();
  d.visible = false;
  await d.fire();
  assert.deepEqual(d.waits(), [60 * SEC]);
});

test('同步失敗、等著重試：點畫面不會提前，間隔照樣拉長', async () => {
  const d = await linked();
  d.online = false;
  d.sync.touch();
  const seen = [];
  for (let n = 0; n < 4; n++) {
    await d.fire();
    d.sync.touch();
    seen.push(d.waits()[0]);
  }
  assert.deepEqual(seen, [5 * SEC, 15 * SEC, 60 * SEC, 300 * SEC]);
});

test('還沒連結：點畫面不會連到雲端', async () => {
  const d = await linked();
  await d.sync.unlink();
  const before = d.posts;
  d.now += 60 * SEC;
  d.sync.touch();
  assert.deepEqual(d.waits(), []);
  assert.equal(d.posts, before);
});

test('一天的快同步用完：回到每分鐘，隔天重新算', async () => {
  const d = await linked();
  d.sync.touch();
  await d.fire();
  assert.equal(d.pace.n, 1, '做了一次快的就記一次');
  d.pace = { day: d.pace.day, n: FAST_PER_DAY };
  d.sync.touch();
  await d.fire();
  assert.deepEqual(d.waits(), [60 * SEC]);
  d.now += 40 * SEC;
  d.sync.touch();
  assert.deepEqual(d.waits(), [60 * SEC], '用完了，再碰也不加快');
  d.now += 24 * 3600 * SEC;
  await d.fire();
  d.now += 40 * SEC;
  d.sync.touch();
  assert.deepEqual(d.waits(), [0]);
});

test('十台每天開 12 小時、快同步全部用完，讀屬性的次數也不超過 Google 一天 5 萬次', () => {
  const perDevice = 12 * 60 + FAST_PER_DAY * 0.75;   // 一次快的只多花 15 秒該有的那 3/4 次
  const reads = 10 * (perDevice * 4 + 12 * 12);      // 每次讀 4 次；號碼牌每 5 分鐘寫 1 次
  assert.ok(reads < 50000 * 0.95, String(reads));
});
