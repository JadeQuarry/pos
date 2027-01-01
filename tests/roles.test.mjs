// 權限：管理與收銀。上半部是小程式（試算表的「權限」欄、收什麼、給什麼），下半部是 App 這一邊（權限一變，這台的資料跟著換）。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, addCustomItem } from '../js/core.js';
import { createSync } from '../js/sync.js';
import { formatLinkCode, lightSale, saleDoc } from '../js/sync-core.js';
import { createCloud, gs } from './mock-cloud.mjs';
import { doc180 } from './wholesale-180.mjs';
import { loadScript } from './gas-fake.mjs';

const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const T = new Date(2026, 11, 29, 10, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;
const TOTE = { id: 'a', barcode: '1', name: '帆布提袋', category: '', price: 350, stock: 100, vendorPrices: { v1: 200 }, createdAt: 1, updatedAt: 100 };
const CUP = { id: 'c', barcode: '2', name: '隨行杯', category: '', price: 90, stock: 50, createdAt: 2, updatedAt: 100 };
const WS = { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-29' };

// ---------- 小程式 ----------

const DEV = '裝置-POS';
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const D2 = { id: 'device-bbbbbbbb', secret: 'b'.repeat(43) };
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const rowOf = (g, d) => g.sheets[DEV].cells.find((r, n) => n > 0 && r.includes(d.id));
const sync = (g, d, extra) => ask(g, Object.assign({ op: 'sync', device: d, since: 0, roles: 1 }, extra || {}));
function admit(g, d, role) {
  ask(g, { op: 'join', invite: g.props.KEY, device: d });
  rowOf(g, d)[0] = true;
  if (role) rowOf(g, d)[3] = role;
  return ask(g, { op: 'hello', device: d });
}
const retail = (id, extra) => Object.assign({
  id: id, no: '20261229-B0001', time: T, day: '2026-12-29', total: 700, subtotal: 700, discount: 0, payMethod: '現金', paid: 1000, change: 300, voided: false,
  items: [{ productId: 'a', name: '帆布提袋', barcode: '1', price: 350, qty: 2, subtotal: 700 }]
}, extra || {});
const sdoc = (v) => ({ k: 'sale', i: v.id, a: v.voidedAt || v.time, v: v, s: '單號 $700 阿明商行' });
const ready = () => { const g = loadScript(); g.api.setup(); return g; };

test('新裝置的「權限」是收銀，從選單選；改成管理，下一次就是管理；空白或打錯當成收銀', () => {
  const g = ready();
  assert.equal(admit(g, D1).role, 'cashier');
  assert.equal(rowOf(g, D1)[3], '收銀');
  const menu = g.sheets[DEV].validations['2,4'];
  assert.deepEqual([menu.values, menu.allowInvalid], [['管理', '收銀'], false]);
  rowOf(g, D1)[3] = '管理';
  assert.equal(sync(g, D1).role, 'admin');
  for (const odd of ['', '管理員', 'admin']) {
    rowOf(g, D1)[3] = odd;
    assert.equal(sync(g, D1).role, 'cashier', odd);
  }
});

test('以前的裝置分頁：自動插入「權限」欄，核准過的是管理、還沒核准的是收銀；其他欄原樣往右一格；只做一次；做到一半斷掉會接著做', () => {
  const old = () => {
    const g = ready();
    admit(g, D1, '管理');
    ask(g, { op: 'join', invite: g.props.KEY, device: D2 });
    const sheet = g.sheets[DEV];
    sheet.cells.forEach((r) => r.splice(3, 1));
    sheet.validations = {};
    return { g, sheet, before: JSON.parse(JSON.stringify(sheet.cells)) };
  };
  const without = (sheet) => sheet.cells.map((r) => r.filter((c, n) => n !== 3));
  const a = old();
  assert.equal(sync(a.g, D1).role, 'admin');
  assert.deepEqual(a.sheet.cells.map((r) => r[3]), ['權限', '管理', '收銀']);
  assert.deepEqual(without(a.sheet), a.before);
  assert.deepEqual(Object.keys(a.sheet.validations).sort(), ['2,4', '3,4']);
  sync(a.g, D1);
  assert.equal(a.sheet.cells[0].length, 12);

  const b = old();
  b.sheet.cells.forEach((r) => r.splice(3, 0, ''));       // 欄插好了，標題和內容還沒寫就斷掉
  assert.equal(sync(b.g, D1).role, 'admin');
  assert.deepEqual(b.sheet.cells.map((r) => r[3]), ['權限', '管理', '收銀']);
  assert.deepEqual(without(b.sheet), b.before);
});

test('寄賣進銷存那一套沒有「權限」欄，回應裡也沒有', () => {
  const g = ready();
  assert.equal(g.sheets['裝置-寄賣'].cells[0].indexOf('權限'), -1);
  ask(g, { app: 'stock', op: 'join', invite: g.props.KEY, device: D1 });
  g.sheets['裝置-寄賣'].cells[1][0] = true;
  assert.equal('role' in ask(g, { app: 'stock', op: 'sync', device: D1, since: 0 }), false);
});

test('收銀送上來的：新的零售交易照收；其他的都不收，不寫進 log，並說是哪幾份', () => {
  const g = ready();
  admit(g, D1, '收銀');
  const bad = [
    { k: 'product', i: 'a', a: 200, v: Object.assign({}, TOTE, { price: 1 }) },
    { k: 'product', i: 'a', a: 200, d: 1 },
    { k: 'stock', i: 'a', a: 200, v: { base: 1, baseAt: 200 } },
    { k: 'promo', i: 'p', a: 200, v: { id: 'p' } },
    { k: 'setting', i: 'vendor:v1', a: 200, v: { value: { name: '阿明商行' } } },
    { k: 'setting', i: 'activePromo', a: 200, v: { value: null } },
    sdoc(retail('void', { voided: true, voidedAt: T + 1 })),
    { k: 'sale', i: 'gone', a: 200, d: 1 },
    sdoc(retail('ws', { wholesale: WS, settle: { at: T, paidAt: 0, log: [] } })),
    sdoc(lightSale(retail('light'))),
    sdoc(retail('minus', { items: [{ productId: 'a', qty: -2, price: 350, subtotal: -700 }] })),
    sdoc(retail('owe', { total: -5 }))
  ];
  const res = sync(g, D1, { docs: bad.concat(sdoc(retail('ok'))) });
  assert.equal(res.ok, true);
  assert.deepEqual(res.refused, bad.map((d) => ({ k: d.k, i: d.i })));
  assert.deepEqual(g.sheets.log.cells.slice(1).map((r) => r[4]), ['ok']);
  assert.deepEqual(ask(g, { op: 'invite', device: D1 }), { ok: false, error: 'role' });
});

test('給收銀的：沒有專案價、公司名單、摘要；交易（自己的也是）只有品項和數量；流水號照樣接得下去', () => {
  const g = ready();
  admit(g, D1, '管理');
  admit(g, D2, '收銀');
  const docs = [
    { k: 'product', i: 'a', a: 100, v: TOTE, s: '帆布提袋 $350' },
    { k: 'setting', i: 'vendor:v1', a: 100, v: { value: { name: '阿明商行' } }, s: '公司 阿明商行' },
    sdoc(retail('s1', { deviceName: '櫃台', loc: { lat: 1, lng: 2 } })),
    sdoc(retail('s2', { voided: true, voidedAt: T + 5, wholesale: WS, settle: { at: T + 3, paidAt: 0, log: [] } }))
  ];
  assert.equal(sync(g, D1, { docs: docs }).refused, undefined);
  const res = sync(g, D2);
  assert.deepEqual(res.docs.map((d) => d.r), [1, 2, 3, 4]);
  const text = JSON.stringify(res);
  for (const word of ['700', '350,"qty', '1000', '阿明', 'vendor', '200}', '櫃台"', 'lat', 'summary']) assert.equal(text.indexOf(word), -1, word);
  assert.equal(res.docs[0].v.price, 350, '牌價要結帳用，照給');
  assert.deepEqual(res.docs[2].v, { light: 1, id: 's1', time: T, items: [{ productId: 'a', qty: 2 }], rets: [] });
  assert.deepEqual(res.docs[3].v, { light: 1, id: 's2', time: T, items: [{ productId: 'a', qty: 2 }], rets: [], sat: T + 3, voidedAt: T + 5 });
  assert.equal(sync(g, D1).docs[0].v.vendorPrices.v1, 200, '管理的照舊');
});

test('收銀而且 App 還是舊版（不認得權限）：不給資料，問題紀錄寫一筆', () => {
  const g = ready();
  admit(g, D1, '收銀');
  assert.deepEqual(sync(g, D1, { roles: undefined }), { ok: false, error: 'update' });
  assert.match(g.sheets['問題紀錄'].cells[1].join(), /權限是「收銀」，但 App 還是舊版/);
  rowOf(g, D1)[3] = '管理';
  assert.equal(sync(g, D1, { roles: undefined }).ok, true, '管理的舊版照常');
});

// ---------- App ----------

function world() {
  const clock = { now: T };
  return { clock, cloud: createCloud({ key: KEY, now: () => clock.now, approve: 'auto', roles: true }) };
}

async function device(w, from) {
  const idb = from ? from.idb : new IDBFactory();
  const box = from ? from.box : { saved: null };
  const store = await openStore('pos-test', idb);
  const d = { store, idb, box, online: true, roles: [] };
  d.sync = createSync({
    store,
    config: { get: () => box.saved && JSON.parse(box.saved), set: (v) => { box.saved = JSON.stringify(v); }, clear: () => { box.saved = null; } },
    post: async (dep, body) => {
      if (!d.online) throw new Error('offline');
      if (d.failAt && --d.failAt === 0) throw new Error('offline');
      return w.cloud.handle(body);
    },
    now: () => w.clock.now, setTimer: () => 1, clearTimer: () => {}, isOnline: () => d.online
  });
  d.sync.onRole((lost) => d.roles.push([store.isCashier() ? '收銀' : '管理', lost]));
  d.id = () => JSON.parse(box.saved).deviceId;
  d.role = (role) => w.cloud.setRole(d.id(), role);
  d.raw = () => new Promise((resolve) => { idb.open('pos-test').onsuccess = (e) => { const q = e.target.result.transaction('sales').objectStore('sales').getAll(); q.onsuccess = () => { e.target.result.close(); resolve(q.result); }; }; });
  d.sell = (p, qty, extra) => store.createSale(Object.assign({ cart: addProduct(emptyCart(), p, qty), payMethod: '現金', paid: 100000, time: ++w.clock.now }, extra || {}));
  d.stock = async () => Object.fromEntries((await store.getAllProducts()).map((p) => [p.id, p.stock]));
  d.product = async (id) => (await store.getAllProducts()).find((p) => p.id === id);
  return d;
}

// 一台管理（有商品、公司）和一台剛連結的收銀。
async function pair(w) {
  const boss = await device(w);
  await boss.store.putProducts([TOTE, CUP]);
  await boss.store.saveVendor({ id: 'v1', name: '阿明商行' }, T);
  await boss.sync.request(CODE);
  boss.role('管理');
  await boss.sync.link(CODE, { mode: 'merge' });
  const staff = await device(w);
  await staff.sync.link(CODE, { mode: 'merge' });
  return { boss, staff };
}

const settle = async (...list) => { for (const d of list.concat(list)) await d.sync.syncNow(); };

test('連結成收銀：沒有專案價和公司名單，庫存和管理的一樣；管理的功能在資料層也擋住', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  assert.equal(staff.sync.access().role, 'cashier');
  assert.equal(boss.sync.access().role, 'admin');
  assert.deepEqual(staff.roles, [['收銀', 0]]);
  assert.equal((await staff.product('a')).vendorPrices, undefined);
  assert.deepEqual(await staff.store.getVendors(), []);
  assert.deepEqual(await staff.stock(), { a: 100, c: 50 });
  const sale = await staff.sell(TOTE, 2);
  for (const run of [
    () => staff.store.putProduct(TOTE), () => staff.store.deleteProduct('a'), () => staff.store.voidSale(sale.id, T), () => staff.store.setActivePromo(null),
    () => staff.store.setMeta('productOrder', ['a']), () => staff.store.saveVendor({ id: 'x', name: '新' }), () => staff.sell(TOTE, 1, { wholesale: WS })
  ]) await assert.rejects(run, /收銀/);
  await staff.store.setMeta('sound', false);   // 這台自己的設定可以
  await settle(staff, boss);
  assert.equal((await boss.store.getAllSales())[0].total, 700, '收銀的交易，管理看得到金額');
  assert.deepEqual(await boss.stock(), { a: 98, c: 50 });
});

test('別台的零售、批發、退貨、作廢：收銀的庫存都跟著對，但手上沒有金額、公司；管理作廢收銀今天的單，收銀也看得到', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  const own = await staff.sell(CUP, 3);
  await boss.sell(TOTE, 1);
  await boss.sell(TOTE, 10, { wholesale: WS });
  await boss.sell(TOTE, 4, { wholesale: Object.assign({ isReturn: true }, WS) });
  const gone = await boss.sell(CUP, 5);
  await settle(staff, boss);
  await boss.store.voidSale(gone.id, ++w.clock.now);
  await boss.store.voidSale(own.id, ++w.clock.now);
  await settle(boss, staff);
  assert.deepEqual(await staff.stock(), { a: 93, c: 50 });
  assert.deepEqual(await staff.stock(), await boss.stock());
  const mine = await staff.store.getAllSales();
  assert.deepEqual(mine.map((s) => [s.id, s.voided]), [[own.id, true]]);
  assert.equal(JSON.stringify(await staff.raw()).includes('阿明'), false);
  assert.equal((await staff.raw()).filter((s) => 'total' in s).length, 1);
});

test('隔天：已上傳的不留金額，還沒上傳的留到傳完；庫存不變；沒有網路重新開 App 也會清', async () => {
  const w = world();
  const { staff } = await pair(w);
  await staff.sell(TOTE, 1);
  await staff.sync.syncNow();
  staff.online = false;
  await staff.sell(TOTE, 2);
  w.clock.now = T + DAY;
  const again = await device(w, staff);
  again.online = false;
  await again.sync.start();
  assert.equal(again.store.isCashier(), true, '重新開啟也記得是收銀');
  assert.deepEqual((await again.store.getAllSales()).map((s) => s.total), [700], '只剩還沒上傳的');
  again.online = true;
  await again.sync.syncNow();
  assert.deepEqual(await again.store.getAllSales(), []);
  assert.equal(w.cloud.rows.filter((r) => r[3] === 'sale').length, 2);
  assert.deepEqual(await again.stock(), { a: 97, c: 50 });
});

test('管理改成收銀：別台的金額、專案價、公司都清掉；自己今天的零售留著；沒傳上去的修改丟掉、換回雲端的；批發和作廢先留著，改回管理就補傳', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  staff.role('管理');
  await settle(staff);
  await settle(staff);
  assert.deepEqual(staff.roles.pop(), ['管理', 0]);
  assert.equal((await staff.product('a')).vendorPrices.v1, 200);
  await boss.sell(TOTE, 1);
  await staff.sell(CUP, 1);
  await settle(boss, staff);
  assert.equal((await staff.store.getAllSales()).length, 2);

  staff.online = false;
  const ws = await staff.sell(TOTE, 5, { wholesale: WS });
  const late = await staff.sell(CUP, 2);
  await staff.store.putProduct(Object.assign({}, await staff.product('a'), { price: 1, updatedAt: ++w.clock.now }));
  staff.role('收銀');
  staff.online = true;
  await settle(staff);
  assert.deepEqual(staff.roles.pop(), ['收銀', 1]);
  assert.deepEqual([(await staff.product('a')).price, (await staff.product('a')).vendorPrices], [350, undefined]);
  assert.deepEqual(await staff.store.getVendors(), []);
  assert.deepEqual([staff.sync.status().pending, staff.sync.status().held], [0, 1]);
  const day = await staff.store.getSalesByDay('2026-12-29');
  assert.deepEqual(day.map((s) => s.total), [90, 180], '今天的清單只有自己的零售');
  assert.ok(w.cloud.rows.some((r) => r[4] === late.id));
  assert.ok(!w.cloud.rows.some((r) => r[4] === ws.id));

  staff.role('管理');
  await settle(staff, boss);
  assert.equal(staff.sync.status().held, 0);
  assert.ok((await boss.store.getAllSales()).some((s) => s.id === ws.id), '批發補傳了');
  assert.deepEqual((await staff.store.getAllSales()).map((s) => s.id), (await boss.store.getAllSales()).map((s) => s.id));
  assert.deepEqual(await staff.stock(), await boss.stock());
  assert.deepEqual(await staff.store.getAllProducts(), await boss.store.getAllProducts());
});

test('改回管理的途中斷線：還是收銀（不能改商品），接著收完才算管理，專案價不會被蓋掉', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  for (let n = 0; n < 510; n++) await boss.store.putProduct(Object.assign({}, CUP, { id: 'x' + n, name: 'x' + n, updatedAt: 200 + n }));
  await settle(boss, staff);
  staff.role('管理');
  staff.failAt = 3;
  await staff.sync.syncNow();
  assert.equal(staff.store.isCashier(), true);
  const again = await device(w, staff);
  await again.sync.start();
  assert.equal(again.store.isCashier(), true);
  await again.sync.syncNow();
  assert.equal(again.store.isCashier(), false);
  assert.equal((await again.product('a')).vendorPrices.v1, 200);
  assert.equal(w.cloud.rows.filter((r) => r[3] === 'product' && r[4] === 'a').length, 1, '沒有把少了專案價的傳上去');
});

test('收銀時解除連結，再連回來變成管理：專案價、完整的交易都補得回來', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  await boss.sell(TOTE, 1);
  await staff.sell(TOTE, 2);
  await settle(boss, staff);
  await staff.sync.unlink();
  assert.equal(staff.store.isCashier(), false);
  staff.role('管理');
  await staff.sync.link(CODE, { mode: 'merge' });
  await settle(boss);
  assert.deepEqual(await staff.store.getAllProducts(), await boss.store.getAllProducts());
  assert.deepEqual((await staff.store.getAllSales()).map((s) => s.total), [350, 700]);
  assert.equal(w.cloud.rows.filter((r) => r[3] === 'product').length, 2);
});

test('封存舊交易之後，收銀也接得上，庫存一樣', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  await boss.sell(TOTE, 7);
  await settle(boss, staff);
  w.clock.now = T + 3 * DAY;
  w.cloud.archive(T + DAY);
  await staff.sell(CUP, 1);
  await settle(staff, boss);
  assert.deepEqual(await staff.stock(), { a: 93, c: 49 });
  assert.deepEqual(await staff.stock(), await boss.stock());
});

test('小程式和 App 的精簡寫法是同一種（含 1.8.0 在單裡退貨、作廢、自訂品項）', async () => {
  const store = await openStore('x', new IDBFactory());
  await store.putProducts([TOTE, CUP]);
  const mixed = await store.createSale({ cart: addCustomItem(addProduct(emptyCart(), TOTE, 2), '客製', 500, 'c:1'), payMethod: '現金', paid: 9999, time: T });
  const shipped = await store.createSale({ cart: addProduct(addProduct(emptyCart(), TOTE, 3), CUP, 2), time: T, wholesale: WS });
  const old = doc180(shipped, 0, [1, 2], false, T + 60000).v;
  assert.equal(lightSale(old).rets.length, 2);
  for (const sale of [mixed, old, Object.assign({}, old, { voided: true, voidedAt: old.time + 9e6 })]) {
    assert.deepEqual(gs.lightSaleOf(JSON.parse(JSON.stringify(sale))), lightSale(sale));
  }
  assert.equal(saleDoc(mixed).v.items.length, 2);
});

test('隨機操作：不管權限怎麼換、順序怎麼亂，最後收銀和管理的庫存都一樣', async () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  for (let round = 0; round < 8; round++) {
    const w = world();
    const { boss, staff } = await pair(w);
    for (let step = 0; step < 45; step++) {
      w.clock.now += 1000 * (1 + rnd(3600 * 3));
      const d = rnd(2) ? boss : staff;
      const p = rnd(2) ? TOTE : CUP;
      const cashier = d.store.isCashier();
      const what = rnd(8);
      if (what < 3) await d.sell(p, 1 + rnd(4));
      else if (what === 3 && !cashier) await d.sell(p, 1 + rnd(4), { wholesale: Object.assign({ isReturn: !!rnd(2) }, WS) });
      else if (what === 4 && !cashier) { const all = await d.store.getAllSales(); if (all.length) await d.store.voidSale(all[rnd(all.length)].id, w.clock.now); }
      else if (what === 5 && !cashier) { const now = await d.product(p.id); await d.store.putProduct(Object.assign({}, now, { stock: rnd(200), updatedAt: w.clock.now })); }
      else if (what === 6) await d.sync.syncNow();
      else if (what === 7 && rnd(3) === 0) staff.role(rnd(2) ? '管理' : '收銀');
    }
    staff.role('管理');
    await settle(staff, boss);
    staff.role('收銀');
    await settle(staff);
    assert.deepEqual(await staff.stock(), await boss.stock(), '第 ' + round + ' 回');
    assert.equal(staff.sync.status().held, 0);
  }
});
