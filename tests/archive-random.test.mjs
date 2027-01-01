// 封存前後的一致性：用亂數產生一長串操作（三台裝置各自賣、批發出貨與退貨、結清、作廢、改庫存、有時同步有時不同步；
// 另外還有一台沒更新的 1.8.0，在出貨單裡退貨、只收一部分），
// 然後封存，檢查：每一台的庫存和封存前一樣；之後才加入的新裝置算出來的庫存也一樣；繼續操作之後各台仍然一致。
// 亂數是固定種子的，所以每次跑的內容都一樣；哪一組失敗，訊息裡會寫種子。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, wholesaleBill, dayKey } from '../js/core.js';
import { createSync } from '../js/sync.js';
import { formatLinkCode } from '../js/sync-core.js';
import { createCloud, gs } from './mock-cloud.mjs';
import { doc180 } from './wholesale-180.mjs';

const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2025, 0, 1, 9, 0, 0).getTime();

const PRODUCTS = [
  { id: 'p1', barcode: '', name: '甲', category: '', price: 100, stock: 500, createdAt: 1, updatedAt: 100 },
  { id: 'p2', barcode: '', name: '乙', category: '', price: 200, stock: 300, createdAt: 2, updatedAt: 100 },
  { id: 'p3', barcode: '', name: '丙（不管庫存）', category: '', price: 300, stock: null, createdAt: 3, updatedAt: 100 },
  { id: 'p4', barcode: '', name: '丁', category: '', price: 400, stock: 100, createdAt: 4, updatedAt: 100 }
];

function rng(seed) {
  let x = seed >>> 0;
  const next = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}

async function device(w, name) {
  const store = await openStore('pos-test', new IDBFactory());
  const box = { saved: null };
  const d = { name, store };
  d.sync = createSync({
    store,
    config: { get: () => (box.saved ? JSON.parse(JSON.stringify(box.saved)) : null), set: (v) => { box.saved = JSON.parse(JSON.stringify(v)); }, clear: () => { box.saved = null; } },
    post: async (dep, body) => w.cloud.handle(body),
    now: () => w.clock.now,
    setTimer: () => 0,
    clearTimer: () => {},
    isOnline: () => true
  });
  d.stocks = async () => {
    const out = {};
    (await store.getAllProducts()).forEach((p) => { out[p.id] = p.stock; });
    return out;
  };
  d.syncOk = async () => {
    await d.sync.syncNow();
    const st = d.sync.status();
    assert.equal(st.state, 'idle', name + ' 同步失敗：' + st.error);
  };
  return d;
}

async function act(r, w, d) {
  w.clock.now += r.int(0, 12) * DAY + r.int(1, 3600) * 1000;
  const roll = r.next();
  const products = await d.store.getAllProducts();
  const live = (await d.store.getAllSales()).filter((s) => !s.voided);
  if (roll < 0.6) {
    let cart = emptyCart();
    const lines = r.int(1, 3);
    for (let n = 0; n < lines; n++) cart = addProduct(cart, r.pick(products), r.int(1, 3));
    const isReturn = r.chance(0.3);
    const wholesale = r.chance(0.5) ? { vendorId: 'v1', vendorName: '阿明商行', shipDay: dayKey(w.clock.now), isReturn, stage: r.pick(isReturn ? ['todo', 'paid'] : ['todo', 'asking', 'paid']) } : null;
    await d.store.createSale({ cart, payMethod: '現金', paid: 1000000, time: w.clock.now, wholesale });
  } else if (roll < 0.7) {
    if (live.length > 0) await d.store.voidSale(r.pick(live).id, w.clock.now);
  } else if (roll < 0.88) {
    // 批發改狀態。出貨單有一半是那台 1.8.0 登記的：在單裡退貨、只收一部分、差額不收，直接傳到雲端。
    const open = live.filter((s) => s.wholesale);
    if (open.length > 0) {
      const sale = r.pick(open);
      if (sale.qty > 0 && r.chance(0.5)) {
        const back = sale.items.map((it) => r.int(0, it.qty));
        const due = sale.total - sale.items.reduce((sum, it, n) => sum + it.price * back[n], 0);
        const doc = doc180(sale, r.pick([0, due, due, r.int(0, due)]), back, r.chance(0.5), w.clock.now);
        w.cloud.rows.push(gs.docToRow(w.cloud.rows.length + 1, 't', 'Z', doc).map(String));
      } else await d.store.settleSale(sale.id, r.pick(sale.qty < 0 ? ['todo', 'paid'] : ['todo', 'asking', 'paid', 'paid']), w.clock.now);
    }
  } else if (roll < 0.96) {
    const tracked = products.filter((p) => p.stock !== null && p.stock !== undefined);
    const p = r.pick(tracked);
    await d.store.putProduct(Object.assign({}, p, { stock: r.int(0, 400), updatedAt: w.clock.now }));
  }
  if (r.chance(0.5)) await d.syncOk();
}

async function settleAll(devices) {
  for (let round = 0; round < 3; round++) for (const d of devices) await d.syncOk();
}

// 每一筆還在手上的批發：收款退貨的帳。
async function bills(d, ids) {
  const out = {};
  (await d.store.getAllSales()).forEach((s) => { if (s.wholesale && ids.has(s.id)) out[s.id] = [s.voided, s.settle.paidAt, wholesaleBill(s)]; });
  return out;
}

async function assertSame(devices, label) {
  const first = await devices[0].stocks();
  const held = await Promise.all(devices.map(async (d) => (await d.store.getAllSales()).map((s) => s.id)));
  const shared = new Set(held[0].filter((id) => held.every((ids) => ids.includes(id))));
  const firstBills = await bills(devices[0], shared);
  for (const d of devices.slice(1)) {
    assert.deepEqual(await d.stocks(), first, label + '：' + d.name + ' 和 ' + devices[0].name + ' 的庫存不一樣');
    assert.deepEqual(await bills(d, shared), firstBills, label + '：' + d.name + ' 和 ' + devices[0].name + ' 的收款紀錄不一樣');
  }
  return first;
}

async function scenario(seed) {
  const r = rng(seed);
  const w = { clock: { now: START }, cloud: null };
  w.cloud = createCloud({ key: KEY, now: () => w.clock.now, approve: 'auto' });
  const a = await device(w, 'A');
  await a.store.putProducts(PRODUCTS);
  await a.sync.link(CODE, { mode: 'merge' });
  const b = await device(w, 'B');
  await b.sync.link(CODE, { mode: 'merge' });
  const c = await device(w, 'C');
  await c.sync.link(CODE, { mode: 'merge' });
  const devices = [a, b, c];

  for (let n = 0; n < 45; n++) await act(r, w, r.pick(devices));
  await settleAll(devices);
  const before = await assertSame(devices, '種子 ' + seed + ' 封存前');
  const rowsBefore = w.cloud.rows.length;

  // 界線：現在往前 20 到 300 天。
  const floor = w.clock.now - r.int(20, 300) * DAY;
  const result = w.cloud.archive(floor);
  assert.ok(result.after <= rowsBefore + result.rebased);

  // 一、原本的三台：同步後庫存和封存前一樣。
  await settleAll(devices);
  for (const d of devices) assert.deepEqual(await d.stocks(), before, '種子 ' + seed + '：' + d.name + ' 封存後庫存變了（移出 ' + result.salesMoved + ' 筆、補 ' + result.rebased + ' 個基準）');

  // 二、之後才加入的新裝置：庫存一樣；交易只有雲端留下的那些。
  const fresh = await device(w, '新');
  await fresh.sync.link(CODE, { mode: 'merge' });
  await fresh.syncOk();
  assert.deepEqual(await fresh.stocks(), before, '種子 ' + seed + '：新裝置的庫存和舊裝置不一樣');
  const cloudSales = Array.from(new Set(w.cloud.rows.filter((row) => row[3] === 'sale').map((row) => row[4]))).sort();
  assert.deepEqual((await fresh.store.getAllSales()).map((s) => s.id).sort(), cloudSales);
  // 舊裝置手上的交易一筆都沒少。
  assert.ok((await a.store.getAllSales()).length >= cloudSales.length);

  // 三、繼續操作（包含作廢已經封存的舊交易）：四台仍然一致。
  const all = devices.concat([fresh]);
  for (let n = 0; n < 25; n++) await act(r, w, r.pick(all));
  await settleAll(all);
  await assertSame(all, '種子 ' + seed + ' 封存後繼續操作');

  // 四、再封存一次，界線往後推：一樣不變，再來一台新的也一樣。
  const again = await assertSame(all, '種子 ' + seed);
  w.cloud.archive(w.clock.now - r.int(1, 15) * DAY);
  await settleAll(all);
  for (const d of all) assert.deepEqual(await d.stocks(), again, '種子 ' + seed + '：' + d.name + ' 第二次封存後庫存變了');
  const fresh2 = await device(w, '新2');
  await fresh2.sync.link(CODE, { mode: 'merge' });
  await fresh2.syncOk();
  assert.deepEqual(await fresh2.stocks(), again, '種子 ' + seed + '：第二次封存後才加入的裝置庫存不一樣');
  return result;
}

// 平常跑 60 組；想多跑可以設 POS_SEEDS（例如 POS_SEEDS=500）。
const SEEDS = Number(process.env.POS_SEEDS) > 0 ? Number(process.env.POS_SEEDS) : 60;

test('亂數產生的 ' + SEEDS + ' 組操作：封存前後各台庫存不變，新裝置一致，繼續操作與第二次封存也一致', async () => {
  let moved = 0;
  let rebased = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const result = await scenario(seed);
    moved += result.salesMoved;
    rebased += result.rebased;
  }
  // 這 40 組裡真的有交易被移出、也真的補過庫存基準（不然等於沒測到）。
  assert.ok(moved > 200, '移出的交易只有 ' + moved + ' 筆');
  assert.ok(rebased > 40, '補的基準只有 ' + rebased + ' 個');
});
