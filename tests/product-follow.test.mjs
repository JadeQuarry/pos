// 商品表自動跟上各台的修改（apps-script/Code.gs 的 followPlan）：
// 表上每一列和 log 裡現在的商品比，算出要改哪幾格、加哪幾列、拿掉哪幾列，擁有人還沒送出的修改要留著。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gs } from './mock-cloud.mjs';
import { productDoc, promoDoc, tombDoc } from '../js/sync-core.js';

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '', name: '束口收納袋', category: '收納', price: 880, promoId: 'p1', star: true, createdAt: 2, updatedAt: 100 };
const CUP = { id: 'c', barcode: '4710000000003', name: '隨行杯', category: '', price: 0, createdAt: 3, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
const OFF = { id: 'p2', name: '每滿 $1,000 折 $100', type: 'threshold', scope: 'all', min: 1000, off: 100, createdAt: 11, updatedAt: 11 };
const BASE = [productDoc(TOTE), productDoc(POUCH), productDoc(CUP), promoDoc(B2G1), promoDoc(OFF)];
const COL = { name: 0, barcode: 1, category: 2, price: 3, star: 4, promo: 5, del: 6, id: 7, base: 8 };
const P = gs.PCOL;      // 欄號（從 1 起算）：sets 的 cells 用它當鍵
const blank = () => ['', '', '', '', false, '', false, '', ''];

const rowsOf = (docs) => docs.map((doc, n) => gs.docToRow(n + 1, '2026-01-01T00:00:00.000Z', 'A', doc).map((c) => String(c)));
function catalogOf(docs) {
  const c = gs.newCatalog();
  rowsOf(docs).forEach((r) => c.scan(r));
  return c;
}
// 照某個時候的商品畫出來的表（一列 9 格），後面接幾列空白的。
const sheetOf = (catalog, ids, spare) => ids.map((id) => gs.productCells(catalog.product(id).v, catalog.promoNames()))
  .concat(Array.from({ length: spare === undefined ? 2 : spare }, blank));
const read = (cells) => cells.map((c, n) => gs.readProductRow(c, n + 2));
// 表（cells）畫的時候是 was 那時的樣子；現在各台是 now 的樣子。
const follow = (cells, now, was) => gs.followPlan(read(cells), now, (was || now).promoList());
// 把計畫套到表上（和小程式在試算表上做的一樣：先改格子、再把新的列接在後面、最後把要拿掉的列刪掉）。
function apply(cells, plan) {
  const out = cells.map((r) => r.slice());
  plan.sets.forEach((s) => { Object.keys(s.cells).forEach((col) => { out[s.row - 2][Number(col) - 1] = s.cells[col]; }); });
  while (out.length < plan.after - 1 + plan.adds.length) out.push(blank());
  plan.adds.forEach((cellsOfOne, n) => { out[plan.after - 1 + n] = cellsOfOne.slice(); });
  plan.drops.slice().reverse().forEach((row) => { out.splice(row - 2, 1); });
  return out;
}
const NOTHING = (after) => ({ names: null, sets: [], sides: [], adds: [], addSides: [], drops: [], after: after });
const baseOf = (cells) => JSON.parse(cells[COL.base]);
const pending = (cells) => gs.pendingProducts(read(cells));
// 送出的計畫（看「之後按送出會送什麼」）。
const send = (cells, catalog) => {
  let n = 0;
  return gs.planProducts(read(cells), catalog, 900000, () => 'new' + (++n));
};
const later = (p, patch, at) => Object.assign({}, p, patch, { updatedAt: at || 200 });

test('表和各台一樣：什麼都不用改；新的列接在最後一列有內容的列後面', () => {
  const c = catalogOf(BASE);
  assert.deepEqual(follow(sheetOf(c, ['c', 'a', 'b']), c), NOTHING(4));
  // 整張都是空白的：接在標題後面。
  assert.deepEqual(gs.followPlan([], catalogOf([]), []), NOTHING(1));
});

test('別台改了牌價：只有那一列的牌價與「原本的內容」換成新的，其他列不動', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(TOTE, { price: 400 }))]));
  const sheet = sheetOf(was, ['c', 'a', 'b']);
  const plan = follow(sheet, now, was);
  assert.deepEqual(plan.sets.map((s) => s.row), [3]);
  assert.deepEqual(Object.keys(plan.sets[0].cells).map(Number).sort((x, y) => x - y), [P.price, P.base]);
  assert.equal(plan.sets[0].cells[P.price], 400);
  assert.deepEqual(JSON.parse(plan.sets[0].cells[P.base]), { n: '帆布提袋', b: '4710000000001', c: '提袋', p: 400, s: false, o: '' });
  assert.deepEqual([plan.names, plan.adds, plan.drops, plan.after], [null, [], [], 4]);
  const next = apply(sheet, plan);
  assert.equal(next[1][COL.price], 400);
  assert.equal(pending(next), 0, '跟上之後沒有待送的修改');
  assert.deepEqual(follow(next, now), NOTHING(4), '再算一次：沒有東西要改');
});

test('別台改了品名、條碼、分類、常用、優惠：每一欄都跟上', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(CUP, { name: '保溫杯', barcode: '0012345', category: '杯子', star: true, promoId: 'p2' }))]));
  const plan = follow(sheetOf(was, ['a', 'b', 'c']), now, was);
  assert.deepEqual(plan.sets.length, 1);
  const cells = plan.sets[0].cells;
  assert.equal(plan.sets[0].row, 4);
  assert.deepEqual([cells[P.name], cells[P.barcode], cells[P.category], cells[P.star], cells[P.promo]], ['保溫杯', '0012345', '杯子', true, '每滿 $1,000 折 $100']);
  assert.equal(Object.prototype.hasOwnProperty.call(cells, P.price), false, '牌價沒變就不寫');
  assert.equal(Object.prototype.hasOwnProperty.call(cells, P.del), false);
  assert.equal(Object.prototype.hasOwnProperty.call(cells, P.id), false);
  assert.deepEqual(JSON.parse(cells[P.base]), { n: '保溫杯', b: '0012345', c: '杯子', p: 0, s: true, o: '每滿 $1,000 折 $100' });
});

test('別台取消常用、拿掉優惠、清掉條碼與分類：格子變回空的', () => {
  const was = catalogOf(BASE);
  const plain = { id: 'b', barcode: '', name: '束口收納袋', category: '', price: 880, promoId: null, createdAt: 2, updatedAt: 200 };
  const now = catalogOf(BASE.concat([productDoc(plain)]));
  const plan = follow(sheetOf(was, ['a', 'b', 'c']), now, was);
  assert.deepEqual(plan.sets.map((s) => s.row), [3]);
  const cells = plan.sets[0].cells;
  assert.deepEqual([cells[P.category], cells[P.star], cells[P.promo]], ['', false, '']);
});

test('擁有人改了牌價還沒送，別台改了同一個商品的品名：品名跟上，牌價留著，之後送出只送牌價', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(TOTE, { name: '大提袋' }))]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  sheet[0][COL.price] = 400;
  const plan = follow(sheet, now, was);
  assert.deepEqual(plan.sets.map((s) => s.row), [2]);
  assert.equal(plan.sets[0].cells[P.name], '大提袋');
  assert.equal(Object.prototype.hasOwnProperty.call(plan.sets[0].cells, P.price), false, '擁有人改的那一格不碰');
  const next = apply(sheet, plan);
  assert.deepEqual(next[0].slice(0, 4), ['大提袋', '4710000000001', '提袋', 400]);
  assert.deepEqual(baseOf(next[0]), { n: '大提袋', b: '4710000000001', c: '提袋', p: 350, s: false, o: '' });
  assert.deepEqual(gs.changedOf(read(next)[0]), ['price']);
  const out = send(next, now);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.notes.changed, ['大提袋：牌價 $350 → $400']);
  assert.deepEqual([out.docs[0].v.name, out.docs[0].v.price], ['大提袋', 400]);
});

test('兩邊改同一欄：擁有人打的留著，「原本的內容」換成別台的值——送出時寫的是從別台的值改成他打的', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(TOTE, { price: 320 }))]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  sheet[0][COL.price] = 400;
  const plan = follow(sheet, now, was);
  assert.deepEqual(Object.keys(plan.sets[0].cells).map(Number), [P.base]);
  const next = apply(sheet, plan);
  assert.equal(next[0][COL.price], 400);
  assert.equal(baseOf(next[0]).p, 320);
  assert.deepEqual(send(next, now).notes.changed, ['帆布提袋：牌價 $320 → $400']);
});

test('擁有人改成的值和別台改的一樣：跟上之後就不算待送的修改', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(TOTE, { price: 400, star: true }))]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  sheet[0][COL.price] = 400;
  assert.equal(pending(sheet), 1);
  const next = apply(sheet, follow(sheet, now, was));
  assert.equal(pending(next), 0);
  assert.deepEqual(next[0].slice(0, 5), ['帆布提袋', '4710000000001', '提袋', 400, true]);
  assert.deepEqual(send(next, now).docs, []);
});

test('勾了「刪除」還沒送：勾留著，其他欄位照常跟上；送出時還是刪除', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(TOTE, { price: 400 }))]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  sheet[0][COL.del] = true;
  const plan = follow(sheet, now, was);
  assert.equal(plan.sets[0].cells[P.price], 400);
  assert.deepEqual(plan.drops, []);
  const next = apply(sheet, plan);
  assert.equal(next[0][COL.del], true);
  assert.deepEqual(send(next, now).notes.removed, ['帆布提袋']);
});

test('別台刪了商品：那一列沒有待送的修改就整列拿掉；擁有人也勾了刪除的一樣拿掉', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([tombDoc('product', 'a', 300), tombDoc('product', 'c', 300)]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  sheet[2][COL.del] = true;
  sheet[2][COL.price] = 5;
  const plan = follow(sheet, now, was);
  assert.deepEqual(plan.drops, [2, 4]);
  assert.deepEqual(plan.sets, []);
  const next = apply(sheet, plan);
  assert.deepEqual(next.map((r) => r[COL.id]), ['b', '', '']);
  assert.deepEqual(follow(next, now), NOTHING(2));
});

test('別台刪了商品，可是那一列有擁有人還沒送出的修改：不動（送出時會告訴他已經被刪掉了）', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([tombDoc('product', 'a', 300)]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  sheet[0][COL.price] = 400;
  const plan = follow(sheet, now, was);
  assert.deepEqual(plan, NOTHING(4));
  assert.deepEqual(send(sheet, now).errors.map((e) => e.text), ['這個商品已經被刪掉了，請先按「重新整理」']);
});

test('別台新增的商品：接在最後一列有內容的列後面，照分類、品名排；擁有人打到一半的新列不動', () => {
  const was = catalogOf(BASE);
  const BAG = { id: 'x1', barcode: '0099', name: '束口袋', category: '收納', price: 120, promoId: 'p1', createdAt: 5, updatedAt: 200 };
  const APRON = { id: 'x2', barcode: '', name: '圍裙', category: '', price: 600, promoId: null, star: true, createdAt: 5, updatedAt: 200 };
  const now = catalogOf(BASE.concat([productDoc(BAG), productDoc(APRON)]));
  const sheet = sheetOf(was, ['a', 'b', 'c'], 4);
  sheet[4][COL.name] = '我正在打的新品';       // 第 6 列（中間隔一列空白）
  sheet[4][COL.price] = 50;
  const plan = follow(sheet, now, was);
  assert.equal(plan.after, 6);
  assert.deepEqual(plan.adds.map((r) => r.slice(0, 8)), [
    ['圍裙', '', '', 600, true, '', false, 'x2'],
    ['束口袋', '0099', '收納', 120, false, '買二送一', false, 'x1']
  ]);
  assert.deepEqual(JSON.parse(plan.adds[1][8]), { n: '束口袋', b: '0099', c: '收納', p: 120, s: false, o: '買二送一' });
  assert.deepEqual([plan.sets, plan.drops], [[], []]);
  const next = apply(sheet, plan);
  assert.deepEqual(next.map((r) => r[COL.id]), ['a', 'b', 'c', '', '', 'x2', 'x1']);
  assert.deepEqual(next[4].slice(0, 4), ['我正在打的新品', '', '', 50]);
  assert.equal(pending(next), 1, '只有擁有人自己打的那一列是待送的');
  assert.deepEqual(follow(next, now), NOTHING(8));
});

test('擁有人把一列從表上拿掉（沒有勾刪除）：商品還在，所以會回到表的最後面', () => {
  const c = catalogOf(BASE);
  const sheet = sheetOf(c, ['a', 'c']);
  const plan = follow(sheet, c);
  assert.deepEqual(plan.adds.map((r) => r[7]), ['b']);
  assert.equal(plan.after, 3);
});

test('別台把優惠改名：名單換新的，掛著它的列跟著改；擁有人待送的選擇還在名單裡就留著', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([promoDoc(Object.assign({}, B2G1, { name: '買 2 送 1', updatedAt: 200 }))]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  sheet[2][COL.promo] = '每滿 $1,000 折 $100';      // 擁有人替隨行杯選了另一個優惠，還沒送
  const plan = follow(sheet, now, was);
  assert.deepEqual(plan.names, ['每滿 $1,000 折 $100', '買 2 送 1']);
  assert.deepEqual(plan.sets.map((s) => s.row), [3]);
  assert.equal(plan.sets[0].cells[P.promo], '買 2 送 1');
  assert.equal(JSON.parse(plan.sets[0].cells[P.base]).o, '買 2 送 1');
  const next = apply(sheet, plan);
  assert.equal(next[2][COL.promo], '每滿 $1,000 折 $100');
  assert.equal(pending(next), 1);
  assert.deepEqual(follow(next, now), NOTHING(4));
});

test('擁有人待送的優惠已經不在名單裡（被改名或刪掉）：那一格退回這個商品現在的優惠', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([promoDoc(Object.assign({}, B2G1, { name: '買 2 送 1', updatedAt: 200 })), tombDoc('promo', 'p2', 300)]));
  const sheet = sheetOf(was, ['a', 'b', 'c'], 3);
  sheet[0][COL.promo] = '買二送一';                  // 帆布提袋：原本沒有優惠，擁有人選了舊名稱
  sheet[1][COL.promo] = '每滿 $1,000 折 $100';        // 束口收納袋：原本買二送一，擁有人換成一個後來被刪掉的
  sheet[3][COL.name] = '新品';                        // 新的一列，也選了舊名稱
  sheet[3][COL.price] = 10;
  sheet[3][COL.promo] = '買二送一';
  sheet[4][COL.promo] = '每滿 $1,000 折 $100';        // 空白列只選了優惠
  const plan = follow(sheet, now, was);
  assert.deepEqual(plan.names, ['買 2 送 1']);
  const next = apply(sheet, plan);
  assert.deepEqual(next.map((r) => r[COL.promo]), ['', '買 2 送 1', '', '', '', '']);
  assert.equal(pending(next), 1, '只剩新的那一列');
  const list = { '買 2 送 1': true, '': true };
  next.forEach((r) => assert.ok(list[r[COL.promo]], '每一格的優惠都在新的名單裡：' + r[COL.promo]));
  assert.deepEqual(follow(next, now), NOTHING(5));
});

test('別台刪了優惠：掛著它的商品那一格變空白，名單縮短', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([tombDoc('promo', 'p1', 300)]));
  const plan = follow(sheetOf(was, ['a', 'b', 'c']), now, was);
  assert.deepEqual(plan.names, ['每滿 $1,000 折 $100']);
  assert.deepEqual(plan.sets.map((s) => [s.row, s.cells[P.promo]]), [[3, '']]);
});

test('別台新增了優惠：只有名單變長，列都不用動', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([promoDoc({ id: 'p3', name: '全館 9 折', type: 'percent', scope: 'all', percent: 10, createdAt: 12, updatedAt: 12 })]));
  const plan = follow(sheetOf(was, ['a', 'b', 'c']), now, was);
  assert.deepEqual(plan.names, ['全館 9 折', '每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual([plan.sets, plan.adds, plan.drops], [[], [], []]);
});

test('表上的名單和現在的不一樣（例如上一次做到一半）：就算商品都沒變，也要回報新的名單', () => {
  const c = catalogOf(BASE);
  const sheet = sheetOf(c, ['a', 'b', 'c']);
  assert.deepEqual(gs.followPlan(read(sheet), c, ['買二送一']).names, ['每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual(gs.followPlan(read(sheet), c, []).names, ['每滿 $1,000 折 $100', '買二送一']);
  assert.equal(gs.followPlan(read(sheet), c, ['每滿 $1,000 折 $100', '買二送一']).names, null);
  assert.equal(gs.followPlan([], catalogOf([productDoc(CUP)]), []).names, null, '沒有優惠，名單本來就是空的');
});

test('隱藏的欄被改壞的列、編號重複的第二列：不動（送出時會請擁有人先重新整理）', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(TOTE, { price: 400 })), productDoc(later(POUCH, { price: 900 }))]));
  const sheet = sheetOf(was, ['a', 'b', 'c', 'a'], 1);
  sheet[1][COL.base] = '被改壞了';
  const plan = follow(sheet, now, was);
  assert.deepEqual(plan.sets.map((s) => s.row), [2], '只有第一個帆布提袋跟上');
  assert.deepEqual([plan.adds, plan.drops], [[], []], '壞掉的那一列還是算「表上有這個商品」，不會再加一列');
});

test('像公式的字（開頭是 = + - @）寫進格子前補一個空白；讀回來不算修改', () => {
  const was = catalogOf(BASE);
  const ODD = { id: 'x1', barcode: '-12', name: '=1+1', category: '@分類', price: 5, promoId: 'p3', createdAt: 5, updatedAt: 200 };
  const now = catalogOf(BASE.concat([productDoc(ODD), productDoc(later(TOTE, { name: '+大提袋', promoId: 'p3' })),
    promoDoc({ id: 'p3', name: '+1 優惠', type: 'bxgy', scope: 'marked', buy: 1, free: 1, createdAt: 12, updatedAt: 12 })]));
  const sheet = sheetOf(was, ['a', 'b', 'c'], 3);
  sheet[3][COL.name] = '新的一列';
  sheet[3][COL.promo] = '已經沒有的優惠';
  const plan = follow(sheet, now, was);
  assert.equal(plan.sets[0].cells[P.name], ' +大提袋');
  assert.equal(plan.sets[0].cells[P.promo], ' +1 優惠', '現有的列換優惠時也一樣補空白');
  assert.deepEqual(plan.sets[1], { row: 5, cells: { [P.promo]: '' } }, '新的一列：不在名單裡的優惠清成空白');
  assert.deepEqual(plan.adds[0].slice(0, 6), [' =1+1', ' -12', ' @分類', 5, false, ' +1 優惠']);
  assert.deepEqual(plan.names, ['+1 優惠', '每滿 $1,000 折 $100', '買二送一'], '名單是原本的名稱（寫進格子時才補空白）');
  const next = apply(sheet, plan);
  assert.equal(pending(next), 1, '只有新的那一列');
  assert.deepEqual(follow(next, now), NOTHING(6));
});

test('品名前後有空白、條碼是全形數字的商品：跟上之後不會每次都覺得要再改一次', () => {
  const was = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(later(TOTE, { name: '  大提袋 ', barcode: '１２３' }))]));
  const sheet = sheetOf(was, ['a', 'b', 'c']);
  const next = apply(sheet, follow(sheet, now, was));
  assert.equal(pending(next), 0);
  assert.deepEqual(follow(next, now), NOTHING(4));
});

// ---------- 亂數：不管表上與各台各自怎麼改，跟上之後「按送出會送什麼」都和沒跟上時一樣 ----------

function randomOf(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scenario(seed) {
  const rnd = randomOf(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const chance = (p) => rnd() < p;
  const NAMES = ['提袋', '收納袋', '隨行杯', '圍裙', '杯墊', '筆記本', '=公式', '+加號', ' 有空白 '];
  const CATS = ['', '袋', '杯', '文具'];
  const promoList = [
    { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 1, updatedAt: 10 },
    { id: 'p2', name: '滿千折百', type: 'threshold', scope: 'all', min: 1000, off: 100, createdAt: 1, updatedAt: 10 }
  ];
  const count = 3 + Math.floor(rnd() * 6);
  const products = [];
  for (let n = 0; n < count; n++) {
    const p = { id: 'k' + n, barcode: chance(0.5) ? '47100000' + String(n).padStart(5, '0') : '', name: pick(NAMES) + n, category: pick(CATS), price: Math.floor(rnd() * 20) * 50,
      promoId: chance(0.4) ? pick(['p1', 'p2']) : null, createdAt: 1, updatedAt: 100 };
    if (chance(0.3)) p.star = true;
    products.push(p);
  }
  const docs0 = products.map(productDoc).concat(promoList.map(promoDoc));
  const was = catalogOf(docs0);
  // 表是照 was 畫的，順序打亂。
  const ids = products.map((p) => p.id).sort(() => rnd() - 0.5);
  let sheet = sheetOf(was, ids, 6);
  // 擁有人在表上亂改。
  const namesWas = was.promoList();
  for (let n = 0; n < 4; n++) {
    const row = sheet[Math.floor(rnd() * ids.length)];
    const what = Math.floor(rnd() * 7);
    if (what === 0) row[COL.name] = pick(NAMES) + '改';
    if (what === 1) row[COL.price] = Math.floor(rnd() * 20) * 50;
    if (what === 2) row[COL.star] = !row[COL.star];
    if (what === 3) row[COL.promo] = pick(namesWas.concat(['']));
    if (what === 4) row[COL.del] = true;
    if (what === 5) row[COL.category] = pick(CATS);
    if (what === 6) row[COL.barcode] = chance(0.5) ? '' : '99' + Math.floor(rnd() * 100000);
  }
  if (chance(0.4)) {
    sheet[ids.length + 1][COL.name] = '表上新增' + seed;
    sheet[ids.length + 1][COL.price] = 30;
  }
  if (chance(0.3)) sheet.splice(Math.floor(rnd() * ids.length), 1);      // 把一列從表上拿掉
  // 各台同時也在改。
  const docs1 = docs0.slice();
  let at = 200;
  for (let n = 0; n < 4; n++) {
    const p = pick(products);
    const what = Math.floor(rnd() * 6);
    at += 10;
    if (what === 0) docs1.push(productDoc(Object.assign({}, p, { name: pick(NAMES) + '別台', updatedAt: at })));
    if (what === 1) docs1.push(productDoc(Object.assign({}, p, { price: Math.floor(rnd() * 20) * 50, updatedAt: at })));
    if (what === 2) docs1.push(tombDoc('product', p.id, at));
    if (what === 3) docs1.push(productDoc({ id: 'n' + n, barcode: '', name: '別台新增' + n, category: pick(CATS), price: 70, promoId: null, createdAt: at, updatedAt: at }));
    if (what === 4) docs1.push(productDoc(Object.assign({}, p, { promoId: pick(['p1', 'p2', null]), star: chance(0.5) ? true : undefined, updatedAt: at })));
    if (what === 5 && chance(0.5)) docs1.push(promoDoc(Object.assign({}, promoList[0], { name: '買 2 送 1', updatedAt: at })));
  }
  return { sheet: sheet, was: was, now: catalogOf(docs1) };
}

test('亂數 300 組：跟上之後再算一次沒有東西要改；按送出會送的內容，和沒跟上時一模一樣', () => {
  let compared = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const s = scenario(seed);
    const plan = gs.followPlan(read(s.sheet), s.now, s.was.promoList());
    const next = apply(s.sheet, plan);
    const label = '種子 ' + seed;
    // 一、收斂：再算一次沒有東西要改。
    const again = gs.followPlan(read(next), s.now, s.now.promoList());
    assert.deepEqual([again.names, again.sets, again.adds, again.drops], [null, [], [], []], label + '：跟上之後還有東西要改');
    // 二、每一格的優惠都在新的名單裡（下拉選單才加得回去）。
    const ok = { '': true };
    s.now.promoList().forEach((name) => { ok[name] = true; });
    next.forEach((r) => assert.ok(ok[gs.cellText(r[COL.promo])], label + '：優惠不在名單裡 ' + r[COL.promo]));
    // 三、沒有待送修改的商品列，內容就是各台現在的樣子。
    read(next).forEach((r) => {
      if (r.id === '' || !r.base || r.del || gs.changedOf(r).length > 0) return;
      const cur = s.now.product(r.id);
      assert.ok(cur, label + '：表上留著已經刪掉的商品 ' + r.id);
      assert.equal(JSON.stringify(gs.readProductRow(gs.productCells(cur.v, s.now.promoNames()), r.row)), JSON.stringify(r), label + '：第 ' + r.row + ' 列');
    });
    // 四、現在的商品在表上都找得到。
    const onSheet = {};
    next.forEach((r) => { if (r[COL.id] !== '') onSheet[r[COL.id]] = true; });
    s.now.list().forEach((one) => assert.ok(onSheet[one.v.id], label + '：表上少了 ' + one.v.id));
    // 五、送出的內容一樣。有兩種情形照規則本來就會不一樣，那幾組不比：
    //   · 擁有人待送的優惠已經不在名單裡（那一格退回去了；沒跟上的話送出會被擋）。
    //   · 擁有人勾了刪除、而別台已經把它刪了（那一列直接拿掉；沒跟上的話送出會說「已經被刪掉了」）。
    const before = send(s.sheet, s.now);
    const stale = read(s.sheet).some((r) => r.promo !== '' && !ok[r.promo] && (r.id === '' || !r.base || gs.changedOf(r).indexOf('promo') >= 0));
    const fulfilled = read(s.sheet).some((r) => r.id !== '' && !!r.base && r.del && !s.now.product(r.id));
    if (stale || fulfilled) continue;
    const after = send(next, s.now);
    assert.equal(after.errors.length > 0, before.errors.length > 0, label + '：一邊被擋、一邊沒有');
    if (before.errors.length > 0) continue;
    const plain = (docs) => docs.map((d) => JSON.stringify(d)).sort();
    assert.deepEqual(plain(after.docs), plain(before.docs), label + '：送出的內容不一樣');
    compared += 1;
  }
  assert.ok(compared >= 150, '真的比到的組數夠多：' + compared);
});
