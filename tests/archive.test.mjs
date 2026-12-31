// 封存舊交易的規則（apps-script/Code.gs 裡不依賴 Google 的那一段）：界線怎麼算、哪些列留下、庫存基準怎麼補。
process.env.TZ = 'Asia/Taipei';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gs } from './mock-cloud.mjs';
import { saleDoc, stockDoc, productDoc, stockAfter, voidedEntry } from '../js/sync-core.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(2026, 0, 1, 9, 0, 0).getTime();    // 2026-01-01 09:00
const F = new Date(2026, 5, 1, 0, 0, 0).getTime() - 1; // 界線：2026-06-01 零點的前一毫秒

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '', name: '束口收納袋', category: '收納', price: 880, stock: null, createdAt: 2, updatedAt: 100 };

let serial = 0;
function sale(time, items, voidedAt) {
  serial += 1;
  const s = {
    id: 's' + serial, no: 'N' + serial, time: time, day: '2026-01-01',
    items: items.map(([productId, qty]) => ({ productId: productId, barcode: '', name: 'x', category: '', price: 10, qty: qty, subtotal: 10 * qty, discount: 0, gift: 0 })),
    subtotal: 10, discount: 0, total: 10, payMethod: '現金', paid: 10, change: 0, voided: false, voidedAt: null
  };
  if (voidedAt) { s.voided = true; s.voidedAt = voidedAt; }
  return s;
}
const voidOf = (s, at) => Object.assign({}, s, { voided: true, voidedAt: at });

// 一串資料 → log 的列（和小程式寫進試算表的一樣，每一格都是字串）。
function rowsOf(docs) {
  return docs.map((doc, n) => gs.docToRow(n + 1, '2026-01-01T00:00:00.000Z', 'A', doc).map((c) => String(c)));
}

// 跑完整的兩輪，回傳 { kept: 留下的列, extra: 補在最後的資料, stats }。
function archive(rows, floor) {
  const a = gs.newArchiver(floor);
  rows.forEach((r) => a.scan(r));
  a.settle();
  const kept = rows.filter((r) => a.keeps(r));
  return { kept: kept, extra: a.extraDocs(), stats: a.stats() };
}
const idsOf = (rows) => rows.map((r) => r[3] + ':' + r[4]);

// ---------- 界線的日期 ----------

test('monthsBefore：往前推幾個月的同一天；那個月沒有這一天就用月底；跨年也對', () => {
  assert.equal(gs.monthsBefore('2026-12-30', 12), '2025-12-30');
  assert.equal(gs.monthsBefore('2026-12-30', 3), '2026-09-30');
  assert.equal(gs.monthsBefore('2026-03-31', 1), '2026-02-28');
  assert.equal(gs.monthsBefore('2024-03-31', 1), '2024-02-29');
  assert.equal(gs.monthsBefore('2026-01-15', 1), '2025-12-15');
  assert.equal(gs.monthsBefore('2026-05-31', 14), '2025-03-31');
  assert.equal(gs.monthsBefore('2026-07-31', 1), '2026-06-30');
});

test('archiveText：結果寫給擁有人看——試算、完成、沒有東西可以移出各一種說法；數字加千分位；日期用「比哪一天更早」', () => {
  const big = { day: '2025-12-31', before: 40123, after: 20100, salesMoved: 15000, salesKept: 9000, rebased: 77, months: 12 };
  assert.equal(gs.archiveText(Object.assign({ dry: true }, big)),
    '試算結果：比 2025-12-31 更早的交易 15,000 筆會移出，留下 9,000 筆；log 會從 40,123 列變成 20,100 列。'
    + '\n\n這只是試算，沒有動到任何資料。要真的封存，請從選單按「開始封存」。');
  assert.equal(gs.archiveText(Object.assign({ dry: false }, big)),
    '封存完成。比 2025-12-31 更早的交易 15,000 筆已經移出，log 從 40,123 列變成 20,100 列。'
    + '\n\n各台下次同步會自動跟上；還沒更新到 1.6.0 的裝置要先更新 App 才能同步。');
  const none = { day: '2025-12-31', before: 1273, after: 1273, salesMoved: 0, salesKept: 11, rebased: 0, months: 12, skipped: true };
  assert.equal(gs.archiveText(Object.assign({ dry: true }, none)), '試算結果：沒有比 2025-12-31 更早的交易可以移出，log 維持 1,273 列。沒有動到任何資料。');
  assert.equal(gs.archiveText(Object.assign({ dry: false }, none)), '沒有比 2025-12-31 更早的交易可以移出，所以沒有封存，log 維持 1,273 列。沒有動到任何資料。');
  // 少於一千的不加逗號。
  assert.match(gs.archiveText({ dry: true, day: '2026-01-01', before: 999, after: 100, salesMoved: 1, salesKept: 2 }), /交易 1 筆會移出，留下 2 筆；log 會從 999 列變成 100 列/);
});

test('keepMonthsOf：1 到 120 的整數才收（數字或打出來的字都可以），其他回 0', () => {
  assert.equal(gs.keepMonthsOf(12), 12);
  assert.equal(gs.keepMonthsOf('12'), 12);
  assert.equal(gs.keepMonthsOf(' 3 '), 3);
  assert.equal(gs.keepMonthsOf(1), 1);
  assert.equal(gs.keepMonthsOf(120), 120);
  [0, 121, -1, 1.5, '1.5', '', 'abc', '12個月', null, undefined, NaN, Infinity].forEach((v) => assert.equal(gs.keepMonthsOf(v), 0, String(v)));
});

// ---------- 哪些列留下 ----------

test('不是交易的列全部原樣留下：商品的每一個版本、庫存、刪除記號、設定', () => {
  const docs = [
    productDoc(TOTE),
    productDoc(Object.assign({}, TOTE, { price: 400, updatedAt: 200 })),
    stockDoc('a', { base: 5, baseAt: 100 }),
    { k: 'product', i: 'gone', a: 300, d: 1 },
    { k: 'setting', i: 'activePromo', a: 50, v: { value: null } },
    { k: 'promo', i: 'p1', a: 10, v: { id: 'p1', name: '買二送一' } }
  ];
  const rows = rowsOf(docs);
  const out = archive(rows, F);
  assert.deepEqual(out.kept, rows);
  assert.deepEqual(out.extra, []);
});

test('交易：最後時間在界線之後的留下，其他的移出；界線當下那一毫秒算「以前」', () => {
  const old = sale(F - DAY, [['a', 1]]);
  const edge = sale(F, [['a', 1]]);
  const next = sale(F + 1, [['a', 1]]);
  const recent = sale(F + 30 * DAY, [['a', 2]]);
  const rows = rowsOf([productDoc(TOTE), saleDoc(old), saleDoc(edge), saleDoc(next), saleDoc(recent)]);
  const out = archive(rows, F);
  assert.deepEqual(idsOf(out.kept), ['product:a', 'sale:' + next.id, 'sale:' + recent.id]);
  assert.equal(out.stats.salesMoved, 2);
  assert.equal(out.stats.salesKept, 2);
});

test('很久以前的交易、最近才作廢：兩個版本的列都留下（作廢要讓各台知道）', () => {
  const s = sale(F - 100 * DAY, [['a', 1]]);
  const rows = rowsOf([saleDoc(s), saleDoc(voidOf(s, F + 5 * DAY))]);
  const out = archive(rows, F);
  assert.equal(out.kept.length, 2);
});

test('很久以前賣的、也是很久以前作廢的：兩個版本的列都移出', () => {
  const s = sale(F - 100 * DAY, [['a', 1]]);
  const rows = rowsOf([saleDoc(s), saleDoc(voidOf(s, F - 90 * DAY)), productDoc(TOTE)]);
  const out = archive(rows, F);
  assert.deepEqual(idsOf(out.kept), ['product:a']);
  assert.equal(out.stats.salesMoved, 1);
});

test('寧可多留：讀不懂的列、內容看不懂的交易、修改時間在界線之後的交易列，都留下', () => {
  const good = sale(F - 10 * DAY, [['a', 1]]);
  const odd = sale(F - 10 * DAY, [['a', 1]]);
  const late = sale(F - 10 * DAY, [['a', 1]]);
  const rows = rowsOf([saleDoc(good), saleDoc(odd), saleDoc(late)]);
  rows[1][8] = JSON.stringify(Object.assign({}, odd, { items: 'oops' }));   // 內容的形狀不對
  rows[2][5] = String(F + 99);                                               // 修改時間那一格在界線之後
  const broken = rows[0].slice();
  broken[4] = 'zz';
  broken[8] = '{這不是 JSON';
  rows.push(broken);
  const out = archive(rows, F);
  assert.deepEqual(idsOf(out.kept), ['sale:' + odd.id, 'sale:' + late.id, 'sale:zz']);
});

test('同一筆交易有一列看得懂、另一列看不懂：整筆留下（看不懂的那一列可能是比較新的寫法）', () => {
  const s = sale(F - 50 * DAY, [['a', 1]]);
  const rows = rowsOf([saleDoc(s), saleDoc(s)]);
  rows[1][8] = JSON.stringify(Object.assign({}, s, { items: [{ productId: 'a', qty: '很多' }] }));
  const out = archive(rows, F);
  assert.equal(out.kept.length, 2);
  assert.equal(out.stats.salesMoved, 0);
});

test('別種資料剛好和被移出的交易同一個編號：不受影響，照樣留下', () => {
  const s = sale(F - 50 * DAY, [['a', 1]]);
  const rows = rowsOf([saleDoc(s), productDoc(Object.assign({}, TOTE, { id: s.id })), stockDoc(s.id, { base: 3, baseAt: T0 })]);
  const out = archive(rows, F);
  assert.deepEqual(idsOf(out.kept), ['product:' + s.id, 'stock:' + s.id]);
});

// ---------- 庫存基準 ----------

test('被移出的交易碰到的商品：補一份新的庫存基準，時間是界線，數量是「界線當下」的庫存', () => {
  const s1 = sale(T0 + DAY, [['a', 2]]);                 // 界線以前賣 2
  const s2 = sale(T0 + 2 * DAY, [['a', 1], ['b', 4]]);   // 界線以前賣 1；b 不管庫存
  const s3 = sale(F + DAY, [['a', 1]]);                  // 界線以後賣 1（留下）
  const rows = rowsOf([productDoc(TOTE), stockDoc('a', { base: 20, baseAt: T0 }), stockDoc('b', { base: null, baseAt: T0 }), saleDoc(s1), saleDoc(s2), saleDoc(s3)]);
  const out = archive(rows, F);
  assert.deepEqual(out.extra, [{ k: 'stock', i: 'a', a: F, v: { base: 17, baseAt: F }, s: '庫存 17（封存時結算）' }]);
  assert.equal(out.stats.rebased, 1);
  // 新裝置只有留下的交易：照新的基準算，和原本全部交易照舊基準算的一樣。
  assert.equal(stockAfter({ base: 17, baseAt: F }, [s3], [], 'a'), stockAfter({ base: 20, baseAt: T0 }, [s1, s2, s3], [], 'a'));
});

test('基準之前就賣掉的不重複扣；最新的庫存基準才算數（log 裡比較舊的基準不管）', () => {
  const before = sale(T0 - DAY, [['a', 9]]);   // 盤點之前賣的：不算
  const after = sale(T0 + DAY, [['a', 2]]);
  const rows = rowsOf([stockDoc('a', { base: 99, baseAt: T0 - 5 * DAY }), saleDoc(before), stockDoc('a', { base: 10, baseAt: T0 }), saleDoc(after)]);
  const out = archive(rows, F);
  assert.deepEqual(out.extra.map((d) => d.v), [{ base: 8, baseAt: F }]);
});

test('界線以前作廢放回來的加回去；界線以後才作廢的不加（那筆留在 log，各台自己會加）', () => {
  const a1 = sale(T0 + DAY, [['a', 3]]);                       // 賣 3，界線以前作廢 → 淨 0
  const a2 = sale(T0 + 2 * DAY, [['a', 2]]);                   // 賣 2，界線以後作廢 → 基準裡先扣 2
  const a3 = sale(T0 + 3 * DAY, [['a', 1]]);                   // 賣 1，沒作廢
  const v1 = voidOf(a1, T0 + 10 * DAY);
  const v2 = voidOf(a2, F + DAY);
  const rows = rowsOf([stockDoc('a', { base: 20, baseAt: T0 }), saleDoc(a1), saleDoc(a2), saleDoc(a3), saleDoc(v1), saleDoc(v2)]);
  const out = archive(rows, F);
  assert.deepEqual(out.extra.map((d) => d.v), [{ base: 17, baseAt: F }]);
  // a2 的兩列都留下（最近才作廢）
  assert.equal(out.kept.filter((r) => r[4] === a2.id).length, 2);
  // 驗算：新裝置拿到的是 a2（已作廢），照新的基準算 = 舊裝置照舊基準算
  const full = stockAfter({ base: 20, baseAt: T0 }, [v1, v2, a3], [voidedEntry(v1), voidedEntry(v2)], 'a');
  const fresh = stockAfter({ base: 17, baseAt: F }, [v2], [voidedEntry(v2)], 'a');
  assert.equal(fresh, full);
  assert.equal(full, 19);
});

test('盤點之前賣的、盤點之後（界線以前）才作廢：照裝置的算法一樣加回去', () => {
  const s = sale(T0 - DAY, [['a', 4]]);
  const v = voidOf(s, T0 + DAY);
  const rows = rowsOf([stockDoc('a', { base: 10, baseAt: T0 }), saleDoc(s), saleDoc(v)]);
  const out = archive(rows, F);
  assert.deepEqual(out.extra.map((d) => d.v), [{ base: 14, baseAt: F }]);
  assert.equal(stockAfter({ base: 10, baseAt: T0 }, [v], [voidedEntry(v)], 'a'), 14);
});

test('不用補的情況：沒有被移出的交易碰到它、基準本來就比界線新、不管庫存、沒有基準', () => {
  const keptOnly = sale(F + DAY, [['a', 1]]);
  const old = sale(T0 + DAY, [['c', 1], ['d', 1], ['e', 2]]);
  const rows = rowsOf([
    stockDoc('a', { base: 10, baseAt: T0 }), saleDoc(keptOnly),          // a：只有留下的交易碰到
    stockDoc('c', { base: 10, baseAt: F + 5 }),                          // c：基準比界線新
    stockDoc('d', { base: null, baseAt: T0 }),                           // d：不管庫存
    saleDoc(old)                                                         // e：沒有基準
  ]);
  const out = archive(rows, F);
  assert.deepEqual(out.extra, []);
  assert.equal(out.stats.rebased, 0);
});

test('只被「留下的舊交易」（很久以前賣、最近才作廢）碰到的商品：不補基準，原本的基準照用', () => {
  const s = sale(T0 + DAY, [['a', 2]]);
  const rows = rowsOf([stockDoc('a', { base: 10, baseAt: T0 }), saleDoc(s), saleDoc(voidOf(s, F + DAY))]);
  const out = archive(rows, F);
  assert.equal(out.kept.length, 3);
  assert.deepEqual(out.extra, []);
});

test('同一筆交易有兩個作廢的版本（兩台各自作廢）：以比較早的作廢時間為準，不管哪一個先傳上來（和裝置一樣）', () => {
  const s = sale(T0 + DAY, [['a', 1]]);
  const early = voidOf(s, T0 + 2 * DAY);       // 界線以前
  const late = voidOf(s, F + 3 * DAY);         // 界線以後
  for (const order of [[early, late], [late, early]]) {
    const rows = rowsOf([stockDoc('a', { base: 10, baseAt: T0 }), saleDoc(s), saleDoc(order[0]), saleDoc(order[1]), saleDoc(sale(T0 + 5 * DAY, [['a', 4]]))]);
    const out = archive(rows, F);
    // 賣 1、界線以前就作廢放回 1；另一筆賣 4 → 6。
    assert.deepEqual(out.extra.map((d) => d.v), [{ base: 6, baseAt: F }]);
    // 這筆交易有一列的時間在界線之後，所以三列都留著：各台重收時才對得齊作廢時間。
    assert.equal(out.kept.filter((r) => r[4] === s.id).length, 3);
  }
});

test('自訂品項（沒有商品編號）不影響任何商品的庫存', () => {
  const s = sale(T0 + DAY, [[null, 5], ['a', 1]]);
  const rows = rowsOf([stockDoc('a', { base: 10, baseAt: T0 }), saleDoc(s)]);
  assert.deepEqual(archive(rows, F).extra.map((d) => d.v), [{ base: 9, baseAt: F }]);
});
