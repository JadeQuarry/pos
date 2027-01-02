// 權限：管理與收銀。上半部是小程式（試算表的「權限」欄、收什麼、給什麼），下半部是 App 這一邊（權限一變，這台的資料跟著換）。
process.env.TZ = 'Asia/Taipei';

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../js/store.js';
import { emptyCart, addProduct, addCustomItem, setPrice } from '../js/core.js';
import { createSync } from '../js/sync.js';
import { formatLinkCode } from '../js/sync-core.js';
import { createCloud } from './mock-cloud.mjs';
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
    sdoc(retail('minus', { items: [{ productId: 'a', qty: -2, price: 350, subtotal: -700 }] })),
    sdoc(retail('owe', { total: -5 })),
    sdoc(retail('custom', { items: retail('x').items.concat({ productId: null, name: '客製', price: 500, qty: 1, subtotal: 500 }) })),
    sdoc(retail('noid', { items: [{ name: '客製', price: 500, qty: 1, subtotal: 500 }] }))
  ];
  const res = sync(g, D1, { docs: bad.concat(sdoc(retail('ok'))) });
  assert.equal(res.ok, true);
  assert.deepEqual(res.refused, bad.map((d) => ({ k: d.k, i: d.i })));
  assert.deepEqual(g.sheets.log.cells.slice(1).map((r) => r[4]), ['ok']);
  assert.deepEqual(ask(g, { op: 'invite', device: D1 }), { ok: false, error: 'role' });
});

test('給收銀的：沒有庫存、專案價、公司名單、批發、摘要；流水號照樣接得下去', () => {
  const g = ready();
  g.clock.skew = (T + 60000) - Date.now();
  admit(g, D1, '管理');
  admit(g, D2, '收銀');
  const docs = [
    { k: 'product', i: 'a', a: 100, v: Object.assign({}, TOTE, { stock: 77 }), s: '帆布提袋 $350' },
    { k: 'stock', i: 'a', a: 100, v: { base: 88, baseAt: 100 }, s: '庫存 88' },
    { k: 'setting', i: 'vendor:v1', a: 100, v: { value: { name: '阿明商行' } }, s: '公司 阿明商行' },
    sdoc(retail('ws', { no: '20261229-B0002', wholesale: WS, settle: { at: T + 3, paidAt: 0, log: [] } })),
    { k: 'sale', i: 'gone', a: 200, d: 1 }
  ];
  assert.equal(sync(g, D1, { docs: docs }).refused, undefined);
  const res = sync(g, D2);
  const hidden = (r) => ({ r: r, k: 'setting', i: 'hidden', a: 1, d: 1 });
  assert.equal(res.docs[0].v.price, 350, '牌價要結帳用，照給');
  assert.equal('stock' in res.docs[0].v || 'vendorPrices' in res.docs[0].v || 's' in res.docs[0], false);
  assert.deepEqual(res.docs.slice(1), [2, 3, 4, 5].map(hidden));
  assert.equal(sync(g, D1).docs[0].v.vendorPrices.v1, 200, '管理的照舊');
});

test('給收銀的銷售：只有小程式台灣時間的當天、只有零售，不看裝置寫的日期；沒有位置和認不得的欄位', () => {
  const g = ready();
  const dayStart = Date.UTC(2026, 11, 28, 16);   // 台灣 12/29 00:00
  g.clock.skew = (dayStart + 5 * 3600000) - Date.now();
  admit(g, D1, '管理');
  admit(g, D2, '收銀');
  const item = { productId: 'a', name: '帆布提袋', barcode: '1', category: '', price: 350, qty: 2, subtotal: 700, discount: 0, gift: 0 };
  const at = (id, time, extra) => sdoc(retail(id, Object.assign({ time: time, deviceName: '櫃台' }, extra || {})));
  const loc = { lat: 1, lng: 2, acc: 3 };
  sync(g, D1, { docs: [
    at('before', dayStart - 1),                       // 昨天最後一刻，日期卻寫 12/29
    at('first', dayStart, { loc: loc, secret: 'x', items: [Object.assign({ loc: loc, secret: 'x' }, item)] }),
    at('void', dayStart + 1, { voided: true, voidedAt: dayStart + 9 }),
    at('last', dayStart + 24 * 3600000 - 1),
    at('after', dayStart + 24 * 3600000)
  ] });
  const ids = (res) => res.docs.filter((d) => d.k === 'sale').map((d) => d.i);
  const res = sync(g, D2, { day: '2026-12-28', today: '2026-12-28', time: 1 });
  assert.deepEqual(ids(res), ['first', 'void', 'last']);
  const first = res.docs[1];
  assert.equal('s' in first, false);
  assert.deepEqual(first.v, { id: 'first', no: '20261229-B0001', time: dayStart, day: '2026-12-29', total: 700, subtotal: 700, discount: 0, payMethod: '現金', paid: 1000, change: 300, voided: false, deviceName: '櫃台', items: [item], brief: 1 });
  assert.deepEqual([res.docs[2].v.voided, res.docs[2].v.voidedAt], [true, dayStart + 9]);
  g.clock.skew = (dayStart + 24 * 3600000) - Date.now();
  assert.deepEqual(ids(sync(g, D2)), ['after'], '過了台灣的半夜，從頭要也拿不到昨天的');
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

test('連結成收銀：沒有專案價、公司名單和庫存；管理的功能在資料層也擋住', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  assert.equal(staff.sync.access().role, 'cashier');
  assert.equal(boss.sync.access().role, 'admin');
  assert.deepEqual(staff.roles, [['收銀', 0]]);
  assert.equal((await staff.product('a')).vendorPrices, undefined);
  assert.deepEqual(await staff.store.getVendors(), []);
  assert.deepEqual(await staff.stock(), { a: null, c: null });
  const sale = await staff.sell(TOTE, 2);
  for (const run of [
    () => staff.store.putProduct(TOTE), () => staff.store.deleteProduct('a'), () => staff.store.voidSale(sale.id, T), () => staff.store.setActivePromo(null),
    () => staff.store.setMeta('productOrder', ['a']), () => staff.store.saveVendor({ id: 'x', name: '新' }), () => staff.sell(TOTE, 1, { wholesale: WS }),
    () => staff.store.createSale({ cart: addCustomItem(addProduct(emptyCart(), TOTE, 1), '客製', 500, 'c:1'), payMethod: '現金', paid: 9999, time: T }),
    () => staff.store.createSale({ cart: setPrice(addProduct(emptyCart(), TOTE, 1), addProduct(emptyCart(), TOTE, 1).lines[0].key, 1), payMethod: '現金', paid: 9999, time: T })
  ]) await assert.rejects(run, /收銀/);
  await staff.store.setMeta('sound', false);   // 這台自己的設定可以
  await settle(staff, boss);
  assert.equal((await boss.store.getAllSales())[0].total, 700, '收銀的交易，管理看得到金額');
  assert.deepEqual(await boss.stock(), { a: 98, c: 50 });
});

test('收銀折讓的交易：現在的小程式收得下，管理看得到折讓多少', async () => {
  const g = ready();
  admit(g, D1, '收銀');
  const res = sync(g, D1, { docs: [sdoc(retail('cut', { discount: 50, cut: 50 }))] });
  assert.deepEqual([res.ok, res.refused || [], g.sheets.log.cells[1][4]], [true, [], 'cut']);

  const w = world();
  const { boss, staff } = await pair(w);
  const sale = await staff.sell(TOTE, 2, { cut: 50 });
  await settle(staff, boss);
  const got = (await boss.store.getAllSales())[0];
  assert.deepEqual([got.id, got.total, got.cut], [sale.id, 650, 50]);
  assert.equal((await staff.store.getAllSales())[0].cut, 50, '自己這台的也還在');
});

test('收銀看得到各台今天的零售，沒有批發、位置和庫存；管理作廢的也跟著變', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  const own = await staff.sell(CUP, 3);
  const other = await boss.sell(TOTE, 1, { loc: { lat: 25, lng: 121, acc: 5 } });
  await boss.sell(TOTE, 10, { wholesale: WS });
  await boss.sell(TOTE, 4, { wholesale: Object.assign({ isReturn: true }, WS) });
  const gone = await boss.sell(CUP, 5);
  await settle(staff, boss);
  await boss.store.voidSale(gone.id, ++w.clock.now);
  const at = ++w.clock.now;
  await boss.store.voidSale(own.id, at);
  await settle(boss, staff);
  const got = await staff.store.getSalesByDay('2026-12-29');
  assert.deepEqual(got.map((s) => [s.id, s.total, s.voided]), [[own.id, 270, true], [other.id, 350, false], [gone.id, 450, true]]);
  assert.equal(got[0].voidedAt, at);
  assert.equal((await staff.raw()).length, 3, '沒有批發');
  assert.equal(JSON.stringify(got).includes('121'), false, '沒有位置');
  await assert.rejects(() => staff.store.voidSale(other.id, T), /收銀/);
  assert.deepEqual(await staff.stock(), { a: null, c: null });
  assert.equal(await staff.store.getMeta('stock:a', 'none'), 'none');
  assert.deepEqual(await boss.stock(), { a: 93, c: 50 });

  staff.role('管理');
  await settle(staff);
  assert.deepEqual(await staff.store.getAllSales(), await boss.store.getAllSales(), '改回管理換成完整的（有位置）');
  assert.equal((await staff.store.getAllSales()).find((s) => s.id === other.id).loc.lat, 25);
});

test('收銀手上別台的交易：隔天清掉（沒有網路也清）；被取消核准後解除連結也清掉；再連到別的地方也不會傳上去', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  await boss.sell(TOTE, 1);
  const own = await staff.sell(CUP, 1);
  await settle(boss, staff);
  assert.equal((await staff.raw()).length, 2);
  await staff.sync.unlink();
  assert.deepEqual((await staff.raw()).map((s) => s.id), [own.id]);
  await staff.sync.link(CODE, { mode: 'merge' });
  await settle(staff);
  assert.equal((await staff.raw()).length, 2);
  w.clock.now = T + DAY;
  const again = await device(w, staff);
  again.online = false;
  await again.sync.start();
  assert.deepEqual(await again.raw(), []);
});

test('隔天：已上傳的整筆拿掉，還沒上傳的留到傳完；沒有網路重新開 App 也會清', async () => {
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
  assert.deepEqual(await again.raw(), []);
});

test('管理改成收銀：批發、庫存、專案價、公司都清掉；自己今天的零售留著，別台今天的換成沒有位置的；沒傳上去的修改丟掉、換回雲端的；批發和作廢先留著，改回管理就補傳', async () => {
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
  assert.deepEqual(await staff.stock(), { a: null, c: null });
  assert.deepEqual((await staff.raw()).map((s) => [!!s.brief, !!s.wholesale]).sort(), [[false, false], [false, false], [false, true], [true, false]], '自己的兩筆零售、先留著的批發、別台今天的零售');
  const day = await staff.store.getSalesByDay('2026-12-29');
  assert.deepEqual(day.map((s) => s.total), [350, 90, 180], '今天的清單只有零售');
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

test('管理時打過金額、還沒上傳的自訂品項，改成收銀後先留著，改回管理就補傳', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  staff.role('管理');
  await settle(staff);
  staff.online = false;
  const custom = await staff.store.createSale({ cart: addCustomItem(emptyCart(), '客製', 500, 'c:1'), payMethod: '現金', paid: 500, time: ++w.clock.now });
  staff.role('收銀');
  staff.online = true;
  await settle(staff);
  assert.deepEqual([staff.sync.status().pending, staff.sync.status().held], [0, 1]);
  assert.ok(!w.cloud.rows.some((r) => r[4] === custom.id));
  staff.role('管理');
  await settle(staff, boss);
  assert.equal((await boss.store.getAllSales()).find((s) => s.id === custom.id).total, 500);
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

test('封存舊交易之後，收銀也接得上；改回管理，庫存一樣', async () => {
  const w = world();
  const { boss, staff } = await pair(w);
  await boss.sell(TOTE, 7);
  await settle(boss, staff);
  w.clock.now = T + 3 * DAY;
  w.cloud.archive(T + DAY);
  await staff.sell(CUP, 1);
  await settle(staff, boss);
  assert.deepEqual(await staff.stock(), { a: null, c: null });
  staff.role('管理');
  await settle(staff, boss);
  assert.deepEqual(await staff.stock(), { a: 93, c: 49 });
  assert.deepEqual(await staff.stock(), await boss.stock());
});

test('隨機操作：不管權限怎麼換、順序怎麼亂，改回管理後庫存和交易都對得上；收銀手上沒有庫存和別台的交易', async () => {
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
    assert.deepEqual(await staff.stock(), await boss.stock(), '第 ' + round + ' 回');
    assert.deepEqual(await staff.store.getAllSales(), await boss.store.getAllSales(), '第 ' + round + ' 回');
    assert.equal(staff.sync.status().held, 0);
    staff.role('收銀');
    await settle(staff);
    assert.deepEqual(await staff.stock(), { a: null, c: null });
    const code = JSON.parse(staff.box.saved).code;
    assert.ok((await staff.raw()).every((s) => !s.wholesale && (s.no.includes('-' + code) || (s.brief === 1 && s.loc === undefined))));
  }
});
