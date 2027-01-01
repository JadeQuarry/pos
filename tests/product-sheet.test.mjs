// 商品表的規則（apps-script/Code.gs 裡不依賴 Google 的那一段）：
// 從 log 算出現在的商品、一個商品在表上的一列、送出時怎麼比對與合併。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gs } from './mock-cloud.mjs';
import { productDoc, promoDoc, tombDoc, isDoc } from '../js/sync-core.js';
import { isProductRecord } from '../js/csv.js';

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '', name: '束口收納袋', category: '收納', price: 880, promoId: 'p1', star: true, createdAt: 2, updatedAt: 100 };
const CUP = { id: 'c', barcode: '4710000000003', name: '隨行杯', category: '', price: 0, createdAt: 3, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
const OFF = { id: 'p2', name: '每滿 $1,000 折 $100', type: 'threshold', scope: 'all', min: 1000, off: 100, createdAt: 11, updatedAt: 11 };
const NOW = 500000;

// 一串資料 → log 的列（和小程式寫進試算表的一樣，每一格都是字串）。
const rowsOf = (docs) => docs.map((doc, n) => gs.docToRow(n + 1, '2026-01-01T00:00:00.000Z', 'A', doc).map((c) => String(c)));
function catalogOf(docs) {
  const c = gs.newCatalog();
  rowsOf(docs).forEach((r) => c.scan(r));
  return c;
}
const BASE = [productDoc(TOTE), productDoc(POUCH), productDoc(CUP), promoDoc(B2G1), promoDoc(OFF)];
// 表上的儲存格（一列 9 格）：照商品現在的樣子畫出來。
const cellsOf = (catalog, ids) => ids.map((id) => gs.productCells(catalog.product(id).v, catalog.promoNames()));
// 表上的列 → 送出的計畫。ids 是新商品依序拿到的編號。
function plan(cells, catalog, now, ids) {
  const pool = (ids || ['new1', 'new2', 'new3']).slice();
  return gs.planProducts(cells.map((c, n) => gs.readProductRow(c, n + 2)), catalog, now === undefined ? NOW : now, () => pool.shift());
}
const COL = { name: 0, barcode: 1, category: 2, price: 3, star: 4, promo: 5, del: 6, id: 7, base: 8 };
const blank = () => ['', '', '', '', false, '', false, '', ''];

test('priceOf：0 到 9,999,999 的整數才收——數字、打出來的字、有逗號、全形數字都可以；其他回 null', () => {
  assert.equal(gs.priceOf(350), 350);
  assert.equal(gs.priceOf(0), 0);
  assert.equal(gs.priceOf(9999999), 9999999);
  assert.equal(gs.priceOf('350'), 350);
  assert.equal(gs.priceOf(' 1,200 '), 1200);
  assert.equal(gs.priceOf('１２０'), 120);
  [10000000, -1, 1.5, '1.5', '', '  ', 'abc', '12元', null, undefined, NaN, Infinity, true, '1e3'].forEach((v) => assert.equal(gs.priceOf(v), null, String(v)));
});

test('cellText：儲存格的內容變成字——條碼被試算表當成數字時，寫成完整的數字，不是科學記號', () => {
  assert.equal(gs.cellText('  帆布提袋 '), '帆布提袋');
  assert.equal(gs.cellText(4710000000001), '4710000000001');
  assert.equal(gs.cellText(12), '12');
  assert.equal(gs.cellText(''), '');
  assert.equal(gs.cellText(null), '');
  assert.equal(gs.cellText(undefined), '');
});

test('現在的商品：同一個編號留修改時間最晚的，和先後順序無關；時間一樣的留先看到的', () => {
  const newer = Object.assign({}, TOTE, { price: 400, updatedAt: 200 });
  const same = Object.assign({}, TOTE, { price: 999, updatedAt: 200 });
  assert.equal(catalogOf([productDoc(TOTE), productDoc(newer)]).product('a').v.price, 400);
  assert.equal(catalogOf([productDoc(newer), productDoc(TOTE)]).product('a').v.price, 400);
  assert.equal(catalogOf([productDoc(newer), productDoc(same)]).product('a').v.price, 400);
  assert.equal(catalogOf([productDoc(newer)]).product('a').at, 200);
  assert.equal(catalogOf([productDoc(TOTE)]).product('zzz'), null);
});

test('現在的商品：有刪除記號的，時間不比記號晚的版本不算；比記號晚的新版本會回來', () => {
  const later = Object.assign({}, TOTE, { updatedAt: 400 });
  assert.equal(catalogOf([productDoc(TOTE), tombDoc('product', 'a', 300)]).product('a'), null);
  assert.equal(catalogOf([tombDoc('product', 'a', 300), productDoc(TOTE)]).product('a'), null, '記號先到，舊版本後到：一樣不算');
  assert.equal(catalogOf([productDoc(TOTE), tombDoc('product', 'a', 100)]).product('a').v.name, '帆布提袋', '記號沒有比較晚：商品還在');
  assert.equal(catalogOf([tombDoc('product', 'a', 300), productDoc(later)]).product('a').at, 400);
  assert.equal(catalogOf([productDoc(later), tombDoc('product', 'a', 300)]).product('a').at, 400);
  // 記號和商品剛好同一個時間：照 log 裡的先後（裝置收資料時也是這樣算，所以每一台、每一次算出來都一樣）。
  const same = Object.assign({}, TOTE, { updatedAt: 300 });
  assert.equal(catalogOf([tombDoc('product', 'a', 300), productDoc(same)]).product('a'), null, '記號先到：同時間的版本不算');
  assert.equal(catalogOf([productDoc(same), tombDoc('product', 'a', 300)]).product('a').at, 300, '商品先到：同時間的記號刪不掉它');
});

test('現在的商品：看不懂的列、不像商品的資料、編號對不上的都跳過；交易與庫存不算在內', () => {
  const c = gs.newCatalog();
  const good = rowsOf([productDoc(TOTE)])[0];
  const broken = good.slice();
  broken[8] = '{這不是 JSON';
  c.scan(broken);
  assert.equal(c.product('a'), null);
  rowsOf([
    { k: 'product', i: 'x1', a: 100, v: { id: 'x1', name: '沒有價格' } },
    { k: 'product', i: 'x2', a: 100, v: { id: 'x2', name: '價格不是整數', price: 1.5 } },
    { k: 'product', i: 'x3', a: 100, v: { id: '別的編號', name: '編號對不上', price: 10 } },
    { k: 'product', i: 'x4', a: 100, v: { id: 'x4', name: '優惠編號不是字', price: 10, promoId: 5 } },
    { k: 'stock', i: 'a', a: 100, v: { base: 5, baseAt: 100 } },
    { k: 'sale', i: 's1', a: 100, v: { id: 's1' } }
  ]).forEach((r) => c.scan(r));
  assert.deepEqual(c.list(), []);
  c.scan(good);
  assert.deepEqual(c.list().map((p) => p.v.id), ['a']);
});

test('現在的優惠：編號對名稱，照名稱排；刪掉的不算；同名的只列一次', () => {
  const c = catalogOf(BASE.concat([promoDoc({ id: 'p3', name: 'A 優惠', type: 'bxgy', scope: 'all', buy: 1, free: 1, createdAt: 12, updatedAt: 12 }),
    tombDoc('promo', 'p2', 50), promoDoc({ id: 'p4', name: '買二送一', type: 'bxgy', scope: 'all', buy: 2, free: 1, createdAt: 13, updatedAt: 13 })]));
  assert.deepEqual(c.promoNames(), { p1: '買二送一', p3: 'A 優惠', p4: '買二送一' });
  assert.deepEqual(c.promoList(), ['A 優惠', '買二送一']);
  assert.equal(c.promoIdOf('買二送一'), 'p1', '同名時用編號排在前面的那一個');
  assert.equal(c.promoIdOf('沒有這個'), '');
  // 沒有名稱（或只有空白）的優惠選不到，不列出來。
  const nameless = catalogOf([promoDoc(B2G1), promoDoc({ id: 'p9', name: '   ', type: 'bxgy', scope: 'all', buy: 1, free: 1, createdAt: 1, updatedAt: 1 })]);
  assert.deepEqual(nameless.promoList(), ['買二送一']);
  assert.deepEqual(nameless.promoNames(), { p1: '買二送一' });
});

test('一個商品在表上的一列：品名、條碼、分類、牌價、常用、優惠的名稱、刪除沒勾、編號、原本的內容', () => {
  const c = catalogOf(BASE);
  const cells = gs.productCells(POUCH, c.promoNames());
  assert.deepEqual(cells.slice(0, 8), ['束口收納袋', '', '收納', 880, true, '買二送一', false, 'b']);
  assert.deepEqual(JSON.parse(cells[8]), { n: '束口收納袋', b: '', c: '收納', p: 880, s: true, o: '買二送一' });
  assert.equal(gs.PRODUCT_HEAD.length, 10);
  assert.deepEqual(gs.PRODUCT_HEAD.slice(0, 8), ['品名', '條碼', '分類', '牌價', '常用', '優惠', '刪除', '編號']);
  // 沒有常用、沒有優惠、沒有分類；優惠的編號對不到任何優惠時當作沒有。
  assert.deepEqual(gs.productCells(CUP, c.promoNames()).slice(0, 8), ['隨行杯', '4710000000003', '', 0, false, '', false, 'c']);
  assert.equal(gs.productCells(Object.assign({}, TOTE, { promoId: '已經刪掉的優惠' }), c.promoNames())[5], '');
});

test('剛畫好的表直接送出：沒有任何修改，什麼都不送；順序照表上的', () => {
  const c = catalogOf(BASE);
  const out = plan(cellsOf(c, ['c', 'a', 'b']).concat([blank(), blank()]), c);
  assert.deepEqual(out.docs, []);
  assert.deepEqual(out.errors, []);
  assert.deepEqual([out.changed, out.added, out.removed], [0, 0, 0]);
  assert.deepEqual(out.order, ['c', 'a', 'b']);
  assert.equal(gs.pendingProducts(cellsOf(c, ['c', 'a', 'b']).concat([blank()]).map((cells, n) => gs.readProductRow(cells, n + 2))), 0);
});

test('改牌價：送出一份完整的商品資料，只有牌價與修改時間不同；App 認得、小程式也收', () => {
  const extra = Object.assign({}, TOTE, { memo: '以後的版本多出來的欄位' });
  const c = catalogOf([productDoc(extra), promoDoc(B2G1)]);
  const cells = cellsOf(c, ['a']);
  cells[0][COL.price] = 400;
  const out = plan(cells, c);
  assert.deepEqual(out.errors, []);
  assert.deepEqual([out.changed, out.added, out.removed], [1, 0, 0]);
  assert.equal(out.docs.length, 1);
  const doc = out.docs[0];
  assert.deepEqual(doc, { k: 'product', i: 'a', a: NOW, v: Object.assign({}, extra, { price: 400, updatedAt: NOW }), s: '帆布提袋 $400' });
  assert.equal(isDoc(doc), true);
  assert.equal(gs.isDocShape(doc), true);
  assert.equal(isProductRecord(doc.v), true);
  assert.equal(Object.prototype.hasOwnProperty.call(doc.v, 'stock'), false);
  // log 裡的商品資料萬一帶著庫存數字（照理不會有）：送出的那一份不帶，庫存是另外管的。
  const odd = catalogOf([{ k: 'product', i: 'a', a: 100, v: Object.assign({}, TOTE, { stock: 5 }) }]);
  const oddCells = cellsOf(odd, ['a']);
  oddCells[0][COL.price] = 400;
  assert.equal(Object.prototype.hasOwnProperty.call(plan(oddCells, odd).docs[0].v, 'stock'), false);
});

test('表上改某一欄的同時，別台改了同一個商品的另一欄：兩邊的修改都留下', () => {
  const old = catalogOf(BASE);
  const cells = cellsOf(old, ['a']);                      // 表是照舊的樣子畫的
  cells[0][COL.price] = 400;                              // 擁有人改牌價
  const now = catalogOf(BASE.concat([productDoc(Object.assign({}, TOTE, { category: '袋子', star: true, updatedAt: 300 }))]));   // 別台改了分類、加了常用
  const out = plan(cells, now);
  assert.deepEqual(out.errors, []);
  assert.equal(out.docs.length, 1);
  assert.deepEqual(out.docs[0].v, Object.assign({}, TOTE, { category: '袋子', star: true, price: 400, updatedAt: NOW }));
});

test('同一欄兩邊都改了：以表上的為準；表上沒改、別台改了：不送任何東西（不會把別台的蓋回去）', () => {
  const old = catalogOf(BASE);
  const now = catalogOf(BASE.concat([productDoc(Object.assign({}, TOTE, { price: 380, updatedAt: 300 }))]));
  const edited = cellsOf(old, ['a']);
  edited[0][COL.price] = 400;
  assert.equal(plan(edited, now).docs[0].v.price, 400);
  const untouched = plan(cellsOf(old, ['a']), now);
  assert.deepEqual(untouched.docs, []);
  assert.deepEqual(untouched.errors, []);
  // 表上改的結果剛好和別台改的一樣：也不用送。
  const sameAs = cellsOf(old, ['a']);
  sameAs[0][COL.price] = 380;
  assert.deepEqual(plan(sameAs, now).docs, []);
  assert.equal(plan(sameAs, now).changed, 0);
});

test('修改時間一定比這個商品目前的晚：裝置的時鐘比較快時，用它的時間加 1', () => {
  const ahead = catalogOf([productDoc(Object.assign({}, TOTE, { updatedAt: NOW + 60000 }))]);
  const cells = cellsOf(ahead, ['a']);
  cells[0][COL.name] = '大帆布提袋';
  const doc = plan(cells, ahead).docs[0];
  assert.equal(doc.a, NOW + 60001);
  assert.equal(doc.v.updatedAt, NOW + 60001);
  assert.equal(doc.s, '大帆布提袋 $350');
});

test('常用：打勾就記 star: true，拿掉勾就不留這一項', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a', 'b']);
  cells[0][COL.star] = true;
  cells[1][COL.star] = false;
  const out = plan(cells, c);
  assert.equal(out.changed, 2);
  assert.equal(out.docs[0].v.star, true);
  assert.equal(Object.prototype.hasOwnProperty.call(out.docs[1].v, 'star'), false);
  assert.equal(out.docs[1].v.promoId, 'p1', '沒動的優惠還在');
});

test('優惠：選名稱就記那個優惠的編號，清空就是不參加；沒有這個名稱的優惠算錯誤', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a', 'b', 'c']);
  cells[0][COL.promo] = '每滿 $1,000 折 $100';
  cells[1][COL.promo] = '';
  cells[2][COL.promo] = ' 買二送一 ';
  const out = plan(cells, c);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.docs.map((d) => d.v.promoId), ['p2', null, 'p1']);
  const bad = cellsOf(c, ['a']);
  bad[0][COL.promo] = '買三送一';
  const refused = plan(bad, c);
  assert.deepEqual(refused.errors, [{ row: 2, text: '沒有叫「買三送一」的優惠' }]);
  assert.deepEqual(refused.docs, []);
});

test('商品標的優惠已經不存在：表上顯示空白，而且不算修改（不會每次送出都去清它）', () => {
  const ghost = Object.assign({}, TOTE, { promoId: '已經刪掉的優惠' });
  const c = catalogOf([productDoc(ghost), promoDoc(B2G1)]);
  const cells = cellsOf(c, ['a']);
  assert.deepEqual(plan(cells, c).docs, []);
  cells[0][COL.price] = 360;
  assert.equal(plan(cells, c).docs[0].v.promoId, '已經刪掉的優惠', '改別的欄位時原樣留著');
});

test('新的一列：產生新的商品——編號、建立與修改時間、整理過的品名條碼牌價、常用、優惠；沒有庫存這一項', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a']).concat([['  玻璃杯 ', '４７１0000000009 ', ' 杯子', ' 1,200 ', true, '買二送一', false, '', ''], blank(), ['貼紙', '', '', 30, false, '', false, '', '']]);
  const out = plan(cells, c, NOW, ['n1', 'n2']);
  assert.deepEqual(out.errors, []);
  assert.deepEqual([out.changed, out.added, out.removed], [0, 2, 0]);
  assert.deepEqual(out.docs[0], { k: 'product', i: 'n1', a: NOW,
    v: { id: 'n1', createdAt: NOW, updatedAt: NOW, barcode: '4710000000009', name: '玻璃杯', price: 1200, category: '杯子', promoId: 'p1', star: true }, s: '玻璃杯 $1200' });
  assert.deepEqual(out.docs[1].v, { id: 'n2', createdAt: NOW, updatedAt: NOW, barcode: '', name: '貼紙', price: 30, category: '', promoId: null });
  assert.equal(isProductRecord(out.docs[0].v), true);
  assert.equal(isDoc(out.docs[1]), true);
  assert.deepEqual(out.order, ['a', 'n1', 'n2'], '新商品留在它被打進去的位置');
});

test('新的一列有問題：沒有品名、牌價看不懂——一列一列寫出來，而且全部都不送', () => {
  const c = catalogOf(BASE);
  const good = cellsOf(c, ['a']);
  good[0][COL.price] = 400;
  const cells = good.concat([['', '', '', 100, false, '', false, '', ''], ['筆', '', '', '', false, '', false, '', ''], ['尺', '', '', -5, false, '', false, '', ''],
    ['墊板', '', '', '一百', false, '', false, '', ''], ['', '', '', 'abc', false, '買三送一', false, '', '']]);
  const out = plan(cells, c);
  assert.deepEqual(out.docs, [], '有一列不通過，連好的那一列也不送');
  assert.deepEqual([out.changed, out.added, out.removed], [0, 0, 0]);
  assert.deepEqual(out.errors, [
    { row: 3, text: '請填品名' },
    { row: 4, text: '牌價請填 0 到 9,999,999 的整數' },
    { row: 5, text: '牌價請填 0 到 9,999,999 的整數' },
    { row: 6, text: '牌價請填 0 到 9,999,999 的整數' },
    { row: 7, text: '請填品名' },
    { row: 7, text: '牌價請填 0 到 9,999,999 的整數' },
    { row: 7, text: '沒有叫「買三送一」的優惠' }
  ]);
});

test('原有的商品改壞了：品名清空、牌價打錯——算錯誤；沒動到的欄位即使原本就怪也不擋', () => {
  const odd = { id: 'o', barcode: '', name: '', category: '', price: 50, createdAt: 1, updatedAt: 100 };   // 品名本來就是空的（別的地方匯入的）
  const c = catalogOf(BASE.concat([productDoc(odd)]));
  const cells = cellsOf(c, ['a', 'b', 'o']);
  cells[0][COL.name] = '   ';
  cells[1][COL.price] = '';
  cells[2][COL.price] = 60;
  const out = plan(cells, c);
  assert.deepEqual(out.errors, [{ row: 2, text: '請填品名' }, { row: 3, text: '牌價請填 0 到 9,999,999 的整數' }]);
  const fine = cellsOf(c, ['o']);
  fine[0][COL.price] = 60;
  assert.deepEqual(plan(fine, c).errors, []);
  assert.equal(plan(fine, c).docs[0].v.price, 60);
});

test('勾了刪除：送出刪除記號，時間比這個商品目前的晚；新的一列勾了刪除就當作沒有這一列', () => {
  const c = catalogOf(BASE.concat([productDoc(Object.assign({}, CUP, { updatedAt: NOW + 5 }))]));
  const cells = cellsOf(c, ['a', 'b', 'c']).concat([['打錯的', '', '', 10, false, '', true, '', '']]);
  cells[0][COL.del] = true;
  cells[0][COL.price] = 999;            // 同一列又改了別的：以刪除為準
  cells[2][COL.del] = true;
  const out = plan(cells, c);
  assert.deepEqual(out.errors, []);
  assert.deepEqual([out.changed, out.added, out.removed], [0, 0, 2]);
  assert.deepEqual(out.docs, [{ k: 'product', i: 'a', a: NOW, d: 1, s: '已刪除' }, { k: 'product', i: 'c', a: NOW + 6, d: 1, s: '已刪除' }]);
  assert.equal(isDoc(out.docs[0]), true);
  assert.equal(gs.isDocShape(out.docs[1]), true);
  assert.deepEqual(out.order, ['b']);
});

test('商品已經被刪掉（別台刪的，或上一次送出刪的）：表上對它還有修改或勾了刪除就算錯誤；沒有修改就略過', () => {
  const old = catalogOf(BASE);
  const now = catalogOf(BASE.concat([tombDoc('product', 'a', 300), tombDoc('product', 'c', 300)]));
  const cells = cellsOf(old, ['a', 'b', 'c']);
  cells[0][COL.price] = 400;
  const out = plan(cells, now);
  assert.deepEqual(out.errors, [{ row: 2, text: '這個商品已經被刪掉了，請先按「重新整理」' }]);
  const quiet = plan(cellsOf(old, ['a', 'b']), now);
  assert.deepEqual(quiet.errors, []);
  assert.deepEqual(quiet.docs, []);
  assert.deepEqual(quiet.order, ['b']);
  const again = cellsOf(old, ['a']);
  again[0][COL.del] = true;
  assert.equal(plan(again, now).errors.length, 1);
});

test('條碼：這次改到或新加的，不能和其他商品重複；原本就重複、這次沒碰的不管；和這次要刪掉的商品重複可以', () => {
  const twin = { id: 'd', barcode: '4710000000001', name: '同條碼的舊商品', category: '', price: 10, createdAt: 4, updatedAt: 100 };
  const c = catalogOf(BASE.concat([productDoc(twin)]));
  // 沒碰條碼：原本重複的不擋。
  const other = cellsOf(c, ['a', 'd']);
  other[0][COL.price] = 400;
  assert.deepEqual(plan(other, c).errors, []);
  // 改成別人的條碼。
  const taken = cellsOf(c, ['b', 'c']);
  taken[0][COL.barcode] = '4710000000003';
  assert.deepEqual(plan(taken, c).errors, [{ row: 2, text: '條碼 4710000000003 已經用在「隨行杯」' }]);
  // 兩個新商品用同一個條碼。
  const two = cellsOf(c, ['b']).concat([['甲', '999', '', 1, false, '', false, '', ''], ['乙', '９９９', '', 1, false, '', false, '', '']]);
  assert.deepEqual(plan(two, c).errors, [{ row: 3, text: '條碼 999 已經用在「乙」' }, { row: 4, text: '條碼 999 已經用在「甲」' }]);
  // 清空條碼可以；兩個都空白不算重複。
  const cleared = cellsOf(c, ['a', 'c']);
  cleared[0][COL.barcode] = '';
  cleared[1][COL.barcode] = '  ';
  assert.deepEqual(plan(cleared, c).errors, []);
  assert.deepEqual(plan(cleared, c).docs.map((d) => d.v.barcode), ['', '']);
  // 把舊商品刪掉，同一次把它的條碼給新商品。
  const swap = cellsOf(c, ['c']).concat([['新的杯子', '4710000000003', '', 5, false, '', false, '', '']]);
  swap[0][COL.del] = true;
  assert.deepEqual(plan(swap, c).errors, []);
});

test('條碼被試算表當成數字：照完整的數字讀，和原本一樣就不算修改', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a']);
  cells[0][COL.barcode] = 4710000000001;
  assert.deepEqual(plan(cells, c).docs, []);
  cells[0][COL.barcode] = 4710000000002;
  assert.equal(plan(cells, c).docs[0].v.barcode, '4710000000002');
});

test('隱藏的欄被動過（原本的內容不見或看不懂）、同一個編號出現兩次：算錯誤，請擁有人先重新整理', () => {
  const c = catalogOf(BASE);
  const lost = cellsOf(c, ['a', 'b']);
  lost[0][COL.base] = '';
  lost[1][COL.base] = '{壞掉';
  assert.deepEqual(plan(lost, c).errors, [
    { row: 2, text: '這一列隱藏的欄位被改過，請先按「重新整理」' },
    { row: 3, text: '這一列隱藏的欄位被改過，請先按「重新整理」' }
  ]);
  const twice = cellsOf(c, ['a', 'b', 'a']);
  assert.deepEqual(plan(twice, c).errors, [{ row: 4, text: '和第 2 列是同一個商品，請先按「重新整理」' }]);
  // 表上有、log 裡從來沒有的編號。
  const stray = cellsOf(c, ['a']);
  stray[0][COL.id] = '不存在的編號';
  stray[0][COL.price] = 1;
  assert.deepEqual(plan(stray, c).errors, [{ row: 2, text: '這個商品已經被刪掉了，請先按「重新整理」' }]);
});

test('空白的列不算：沒有編號，品名、條碼、分類、牌價都沒填（只有勾選格的預留列、不小心勾到的也一樣）', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a']).concat([blank(), ['', '', '', '', true, '', false, '', ''], ['', '', '', '', false, '買二送一', true, '', ''], ['', ' ', '  ', '', false, '', false, '', '']]);
  const out = plan(cells, c);
  assert.deepEqual(out.docs, []);
  assert.deepEqual(out.errors, []);
  assert.equal(gs.readProductRow(blank(), 9).blank, true);
  assert.equal(gs.readProductRow(['', '', '', 0, false, '', false, '', ''], 9).blank, false, '牌價填了 0 就不算空白');
});

test('還沒送出的修改有幾列：改過的、新加的、勾了刪除的都算；沒動的與空白的不算', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a', 'b', 'c']).concat([blank(), ['新商品', '', '', 5, false, '', false, '', ''], ['', '', '', '', false, '', true, '', '']]);
  const count = (list) => gs.pendingProducts(list.map((one, n) => gs.readProductRow(one, n + 2)));
  assert.equal(count(cells), 1);
  cells[0][COL.category] = '包包';
  cells[2][COL.del] = true;
  assert.equal(count(cells), 3);
  cells[1][COL.base] = '';
  assert.equal(count(cells), 4, '隱藏的欄被動過的也算，重新整理前要先問');
  // 新打的一列又勾了刪除：等於沒有這一列，不算。
  assert.equal(count(cellsOf(c, ['a']).concat([['打錯的', '', '', 5, false, '', true, '', '']])), 0);
});

test('表上的順序：照表上原本的順序，刪掉的拿掉；表上沒有的商品（別台新增的）接在最後，照分類、品名排', () => {
  const more = [
    { id: 'x', barcode: '', name: '乙', category: '文具', price: 1, createdAt: 5, updatedAt: 100 },
    { id: 'y', barcode: '', name: '甲', category: '文具', price: 1, createdAt: 6, updatedAt: 100 },
    { id: 'z', barcode: '', name: '丙', category: '', price: 1, createdAt: 7, updatedAt: 100 }
  ];
  const c = catalogOf(BASE.concat(more.map(productDoc)));
  const ids = (list) => list.map((p) => p.id);
  // 第一次畫（表上什麼都沒有）：照分類、品名排；沒有分類的排最前面。
  assert.deepEqual(ids(gs.orderProducts([], c)), ['z', 'c', 'a', 'b', 'x', 'y']);
  // 表上已經有順序：照表上的（不在了的、重複的略過），其他的接在後面。
  assert.deepEqual(ids(gs.orderProducts(['c', 'a', '已經不在的', 'c'], c)), ['c', 'a', 'z', 'b', 'x', 'y']);
  assert.deepEqual(gs.orderProducts(['b'], c)[0], POUCH, '給的是商品現在的內容');
});

// ---------- 給人看的清單與訊息 ----------

test('送出的計畫附一份給人看的清單：改了哪幾欄（原本 → 現在）、新增的、刪除的', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a', 'b', 'c']).concat([['明信片', '', '紙品', 1200, false, '', false, '', '']]);
  cells[0][COL.name] = '大帆布提袋';
  cells[0][COL.barcode] = '';
  cells[0][COL.category] = '袋子';
  cells[0][COL.price] = 1400;
  cells[0][COL.star] = true;
  cells[0][COL.promo] = '買二送一';
  cells[1][COL.star] = false;
  cells[1][COL.promo] = '';
  cells[2][COL.del] = true;
  const out = plan(cells, c);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.notes, {
    changed: ['帆布提袋：品名改成「大帆布提袋」、條碼 4710000000001 → （沒有）、分類 提袋 → 袋子、牌價 $350 → $1,400、設成常用、優惠 （沒有） → 買二送一',
      '束口收納袋：取消常用、優惠 買二送一 → （沒有）'],
    added: ['明信片 $1,200'],
    removed: ['隨行杯']
  });
  // 沒有東西要送：清單是空的。
  assert.deepEqual(plan(cellsOf(c, ['a']), c).notes, { changed: [], added: [], removed: [] });
  // 有錯誤：清單也是空的（什麼都不會送）。
  const bad = cellsOf(c, ['a']);
  bad[0][COL.name] = '';
  assert.deepEqual(plan(bad, c).notes, { changed: [], added: [], removed: [] });
});

test('planText：送出前給擁有人看的確認內容——幾個、各是什麼；刪除的排最前面並寫明後果', () => {
  const notes = { changed: ['帆布提袋：牌價 $350 → $400', '束口收納袋：設成常用'], added: ['明信片 $20'], removed: ['隨行杯'] };
  assert.equal(gs.planText({ changed: 2, added: 1, removed: 1, notes: notes }),
    '這一次會送到各台：修改 2 個、新增 1 個、刪除 1 個。'
    + '\n\n刪除（各台都會刪掉這個商品，以前的交易紀錄不受影響）：\n・隨行杯'
    + '\n\n修改：\n・帆布提袋：牌價 $350 → $400\n・束口收納袋：設成常用'
    + '\n\n新增：\n・明信片 $20'
    + '\n\n要送出嗎？');
  assert.equal(gs.planText({ changed: 1, added: 0, removed: 0, notes: { changed: ['帆布提袋：牌價 $350 → $400'], added: [], removed: [] } }),
    '這一次會送到各台：修改 1 個。\n\n修改：\n・帆布提袋：牌價 $350 → $400\n\n要送出嗎？');
});

test('planText：東西很多時最多列 12 行，其餘的寫還有幾個；數量照實寫', () => {
  const many = (word, count) => Array.from({ length: count }, (x, n) => word + (n + 1));
  const text = gs.planText({ changed: 30, added: 1200, removed: 2, notes: { changed: many('改', 30), added: many('新', 1200), removed: many('刪', 2) } });
  const lines = text.split('\n');
  assert.equal(lines[0], '這一次會送到各台：修改 30 個、新增 1,200 個、刪除 2 個。');
  assert.equal(lines.filter((line) => line.charAt(0) === '・').length, 12);
  assert.deepEqual(lines.filter((line) => /^……/.test(line)), ['……還有 20 個', '……共 1,200 個']);
  assert.ok(text.indexOf('・刪2') > 0 && text.indexOf('・改10') > 0 && text.indexOf('・改11') < 0 && text.indexOf('・新1') < 0, text);
});

test('sentText：送出之後的訊息——只寫有的那幾種', () => {
  assert.equal(gs.sentText({ changed: 2, added: 1, removed: 0 }), '已經送出：修改 2 個、新增 1 個。各台下次同步（大約一分鐘內）就會更新。');
  assert.equal(gs.sentText({ changed: 0, added: 0, removed: 3 }), '已經送出：刪除 3 個。各台下次同步（大約一分鐘內）就會更新。');
});

test('errorsText：一列一列寫出要改的地方，最多 12 行；和某一列無關的說明（列是 0）單獨一段', () => {
  assert.equal(gs.errorsText([{ row: 2, text: '請填品名' }, { row: 5, text: '牌價請填 0 到 9,999,999 的整數' }]),
    '有 2 個地方要先改，這一次全部都沒有送出：\n\n第 2 列：請填品名\n第 5 列：牌價請填 0 到 9,999,999 的整數\n\n改好之後再按一次。');
  const many = Array.from({ length: 15 }, (x, n) => ({ row: n + 2, text: '請填品名' }));
  const lines = gs.errorsText(many).split('\n');
  assert.equal(lines[0], '有 15 個地方要先改，這一次全部都沒有送出：');
  assert.equal(lines.filter((line) => /^第 \d+ 列：/.test(line)).length, 12);
  assert.ok(lines.indexOf('……還有 3 個') > 0);
  assert.equal(gs.errorsText([{ row: 0, text: '表上的列被搬動過。' }]), '這一次全部都沒有送出：\n\n表上的列被搬動過。');
});

// ---------- 列被搬動過（只排序了看得到的欄位，隱藏的編號沒有跟著動）----------

const MOVED = /看起來表上的列被搬動過/;
// 把看得到的幾欄（from 到 to，含）照 order 重排，隱藏的編號與原本的內容留在原地——就是「只選了一部分的欄位去排序」。
function shuffle(cells, order, from, to) {
  const before = cells.map((row) => row.slice());
  order.forEach((src, n) => { for (let col = from; col <= to; col++) cells[n][col] = before[src][col]; });
  return cells;
}

test('看得到的欄位被整塊重排（隱藏的編號沒動）：擋下來，只給一段說明，什麼都不送', () => {
  const c = catalogOf(BASE);
  const cells = shuffle(cellsOf(c, ['a', 'b', 'c']), [2, 0, 1], COL.name, COL.del);
  const out = plan(cells, c);
  assert.deepEqual(out.docs, []);
  assert.equal(out.errors.length, 1);
  assert.equal(out.errors[0].row, 0);
  assert.equal(out.errors[0].text, '有 3 列的內容和別列原本的內容對調了（第 2、3、4 列）：看起來表上的列被搬動過，但隱藏的編號沒有跟著動。'
    + '請先按「重新整理」；之後要換順序，請整列一起搬（拖曳最左邊的列號），或用選單「資料 → 排序工作表」。');
  // 只有兩列對調也算。
  const two = shuffle(cellsOf(c, ['a', 'b', 'c']), [1, 0, 2], COL.name, COL.del);
  assert.match(plan(two, c).errors[0].text, /^有 2 列的內容和別列原本的內容對調了（第 2、3 列）/);
  // 重排之後又改了別的格子：還是擋得住。
  const edited = shuffle(cellsOf(c, ['a', 'b', 'c']), [2, 0, 1], COL.name, COL.del);
  edited[0][COL.price] = 77;
  assert.match(plan(edited, c).errors[0].text, MOVED);
  assert.equal(plan(edited, c).errors.length, 1);
});

test('只有某一欄被單獨排序（三列以上互相對調）：品名、條碼、牌價都擋得住', () => {
  const list = [TOTE, POUCH, CUP, { id: 'd', barcode: '4710000000004', name: '明信片', category: '紙品', price: 20, createdAt: 4, updatedAt: 100 }];
  const c = catalogOf(list.map(productDoc).concat([promoDoc(B2G1)]));
  const fresh = () => cellsOf(c, ['a', 'b', 'c', 'd']);
  [COL.name, COL.barcode, COL.price].forEach((col) => {
    const out = plan(shuffle(fresh(), [1, 2, 3, 0], col, col), c);
    assert.equal(out.errors.length, 1, '第 ' + col + ' 欄');
    assert.match(out.errors[0].text, MOVED);
    assert.deepEqual(out.docs, []);
  });
  // 剛好三列互相對調也擋得住（兩列的話是正常的對換，見下一個測試）。
  [COL.name, COL.barcode, COL.price].forEach((col) => {
    const three = cellsOf(c, ['a', 'c', 'd']);
    assert.match(plan(shuffle(three, [1, 2, 0], col, col), c).errors[0].text, MOVED, '第 ' + col + ' 欄');
  });
  // 連牌價帶品名一起、但沒有包含常用與優惠那幾欄：也擋得住。
  assert.match(plan(shuffle(fresh(), [3, 2, 1, 0], COL.name, COL.price), c).errors[0].text, MOVED);
});

test('不是搬動的正常修改不會被擋：兩個商品的牌價或品名互換、一串改名、常用與優惠換人、把一個商品改得和另一個一樣', () => {
  const c = catalogOf(BASE);
  const fresh = () => cellsOf(c, ['a', 'b', 'c']);
  // 兩個商品的牌價打反了，換回來。
  const prices = shuffle(fresh(), [1, 0, 2], COL.price, COL.price);
  assert.deepEqual(plan(prices, c).errors, []);
  assert.equal(plan(prices, c).changed, 2);
  // 兩個商品的品名打反了，換回來。
  assert.deepEqual(plan(shuffle(fresh(), [1, 0, 2], COL.name, COL.name), c).errors, []);
  // 一串改名：小 → 中、中 → 大、大 → 特大（每個新名字都是別人原本的名字，只有最後一個不是）。
  const sizes = ['小', '中', '大'].map((name, n) => ({ id: 's' + n, barcode: '', name: name, category: '', price: 100 * (n + 1), createdAt: 1, updatedAt: 100 }));
  const sc = catalogOf(sizes.map(productDoc));
  const chain = cellsOf(sc, ['s0', 's1', 's2']);
  chain[0][COL.name] = '中';
  chain[1][COL.name] = '大';
  chain[2][COL.name] = '特大';
  assert.deepEqual(plan(chain, sc).errors, []);
  assert.equal(plan(chain, sc).changed, 3);
  // 常用與優惠換人（勾選格和下拉選單本來就常常這樣改）。
  const stars = shuffle(shuffle(fresh(), [1, 2, 0], COL.star, COL.star), [1, 2, 0], COL.promo, COL.promo);
  assert.deepEqual(plan(stars, c).errors, []);
  // 把一個商品改得和另一個（沒動的）一模一樣：怪，但不是搬動。
  const twins = [{ id: 't1', barcode: '', name: '甲', category: '', price: 10, createdAt: 1, updatedAt: 100 }, { id: 't2', barcode: '', name: '乙', category: '', price: 20, createdAt: 1, updatedAt: 100 }];
  const tc = catalogOf(twins.map(productDoc));
  const same = cellsOf(tc, ['t1', 't2']);
  same[0][COL.name] = '乙';
  same[0][COL.price] = 20;
  assert.deepEqual(plan(same, tc).errors, []);
  // 只有一列變成別列原本的樣子（那一列自己改成全新的內容）：一列不算搬動，兩列以上才算。
  const shift = cellsOf(tc, ['t1', 't2']);
  shift[0][COL.name] = '乙';
  shift[0][COL.price] = 20;
  shift[1][COL.name] = '丙';
  shift[1][COL.price] = 30;
  assert.deepEqual(plan(shift, tc).errors, []);
  assert.equal(plan(shift, tc).changed, 2);
  // 兩列各自改得和另外兩列（沒動的）一模一樣：來源沒有動，不是搬動。
  const four = twins.concat([{ id: 't3', barcode: '', name: '丙', category: '', price: 30, createdAt: 1, updatedAt: 100 }, { id: 't4', barcode: '', name: '丁', category: '', price: 40, createdAt: 1, updatedAt: 100 }]);
  const fc = catalogOf(four.map(productDoc));
  const copies = cellsOf(fc, ['t1', 't2', 't3', 't4']);
  copies[0][COL.name] = '丙';
  copies[0][COL.price] = 30;
  copies[1][COL.name] = '丁';
  copies[1][COL.price] = 40;
  assert.deepEqual(plan(copies, fc).errors, []);
});

test('有編號的列被清成空白：不當成「品名沒填」，直接說明要刪除請勾「刪除」；勾了刪除就照刪', () => {
  const c = catalogOf(BASE);
  const cells = cellsOf(c, ['a', 'b']);
  cells[0][COL.name] = '';
  cells[0][COL.barcode] = '';
  cells[0][COL.category] = '';
  cells[0][COL.price] = '';
  const out = plan(cells, c);
  assert.deepEqual(out.errors, [{ row: 2, text: '這一列原本是「帆布提袋」，現在是空的。要刪掉這個商品請勾「刪除」；不是要刪的話請先按「重新整理」' }]);
  assert.equal(gs.pendingProducts(cells.map((one, n) => gs.readProductRow(one, n + 2))), 1);
  cells[0][COL.del] = true;
  const gone = plan(cells, c);
  assert.deepEqual(gone.errors, []);
  assert.equal(gone.removed, 1);
});

test('新的一列和現有的商品一模一樣（沒有條碼，品名、分類、牌價都相同）：擋下來——上一次送出沒畫完又重送時，不會多出重複的商品', () => {
  const c = catalogOf(BASE);
  const dup = () => ['束口收納袋', '', ' 收納 ', '880', false, '', false, '', ''];
  const out = plan(cellsOf(c, ['a', 'b']).concat([dup()]), c);
  assert.deepEqual(out.errors, [{ row: 4, text: '已經有一樣的商品「束口收納袋」（品名、分類、牌價都相同）。如果是剛才送出沒有完成，請先按「重新整理」' }]);
  assert.deepEqual(out.docs, []);
  // 有一項不同就是另一個商品。
  ['大束口收納袋', null].forEach((name, n) => {
    const other = dup();
    if (n === 0) other[0] = name; else other[3] = 900;
    assert.deepEqual(plan(cellsOf(c, ['a', 'b']).concat([other]), c).errors, []);
  });
  // 同一次打了兩列一模一樣的新商品。
  const twice = cellsOf(c, ['a']).concat([['明信片', '', '', 20, false, '', false, '', ''], blank(), ['明信片', '', '', 20, true, '', false, '', '']]);
  assert.deepEqual(plan(twice, c).errors, [{ row: 5, text: '和第 3 列一模一樣（品名、分類、牌價都相同）' }]);
  // 同一次把舊的刪掉、再加一個一樣的：可以。
  const swap = cellsOf(c, ['b']).concat([dup()]);
  swap[0][COL.del] = true;
  assert.deepEqual(plan(swap, c).errors, []);
  // 現有的那一個有條碼、新的沒有條碼，品名、分類、牌價都相同：一樣擋（收銀的時候分不出來）。
  const noCode = cellsOf(c, ['a']).concat([['帆布提袋', '', '提袋', 350, false, '', false, '', '']]);
  assert.deepEqual(plan(noCode, c).errors, [{ row: 3, text: '已經有一樣的商品「帆布提袋」（品名、分類、牌價都相同）。如果是剛才送出沒有完成，請先按「重新整理」' }]);
  // 新的有自己的條碼：條碼不同就是不同的貨，可以。
  const ownCode = cellsOf(c, ['a']).concat([['帆布提袋', '4710000000777', '提袋', 350, false, '', false, '', '']]);
  assert.deepEqual(plan(ownCode, c).errors, []);
  assert.equal(plan(ownCode, c).added, 1);
});

// ---------- 讀 log、寫 log ----------

// 一個只有 log 的假環境（和小程式看到的試算表一樣：每一格都是字串）。
function fakeEnv(docs, now) {
  const rows = rowsOf(docs || []);
  const calls = [];
  return {
    rows: rows,
    calls: calls,
    kinds: gs.APPS.pos.kinds,
    now: () => now || NOW,
    // log「時間」欄的寫法（這裡把「當地」當成世界標準時間）。
    logTime: (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' '),
    lastRev: () => rows.length,
    append: (more) => { calls.push(more.length); more.forEach((r) => rows.push(r.map((cell) => String(cell)))); },
    read: (since, limit) => rows.slice(since, since + limit)
  };
}

test('readCatalog：把 log 從頭讀到尾（一次讀幾列都一樣），算出現在的商品與優惠', () => {
  const docs = BASE.concat([productDoc(Object.assign({}, TOTE, { price: 400, updatedAt: 200 })), tombDoc('product', 'c', 300),
    { k: 'sale', i: 's1', a: 5, s: 'N1', v: { id: 's1' } }, { k: 'stock', i: 'a', a: 5, v: { base: 1, baseAt: 5 } }]);
  [undefined, 1, 2, 3, 1000].forEach((chunk) => {
    const c = gs.readCatalog(fakeEnv(docs), chunk);
    assert.deepEqual(c.list().map((p) => [p.v.id, p.v.price]), [['a', 400], ['b', 880]], '一次讀 ' + chunk + ' 列');
    assert.deepEqual(c.promoList(), ['每滿 $1,000 折 $100', '買二送一']);
  });
  assert.deepEqual(gs.readCatalog(fakeEnv([])).list(), []);
});

test('appendDocs：把計畫裡的資料加到 log 最後——流水號接著編、裝置欄寫「表」、一次寫完；回傳寫進去的列', () => {
  const env = fakeEnv(BASE, Date.UTC(2026, 11, 31, 1, 2, 3));
  const c = gs.readCatalog(env);
  const cells = cellsOf(c, ['a']).concat([['明信片', '', '', 20, false, '', false, '', '']]);
  cells[0][COL.price] = 400;
  const out = plan(cells, c, env.now());
  const rows = gs.appendDocs(env, out.docs);
  assert.equal(rows.length, 2);
  assert.deepEqual(env.calls, [2], '一次寫完');
  assert.equal(env.rows.length, BASE.length + 2);
  assert.deepEqual(env.rows.slice(-2).map((r) => r.slice(0, 5)), [
    [String(BASE.length + 1), '2026-12-31 01:02:03', '表', 'product', 'a'],
    [String(BASE.length + 2), '2026-12-31 01:02:03', '表', 'product', 'new1']
  ]);
  const back = gs.rowToDoc(env.rows[env.rows.length - 2]);
  assert.equal(back.dev, '表');
  assert.equal(back.v.price, 400);
  // 沒有東西要寫：不碰 log。
  assert.deepEqual(gs.appendDocs(env, []), []);
  assert.deepEqual(env.calls, [2]);
});

test('appendDocs：有一份資料不合格式或太長，就整批都不寫', () => {
  const env = fakeEnv(BASE);
  const good = productDoc(Object.assign({}, TOTE, { price: 400, updatedAt: 200 }));
  const huge = productDoc({ id: 'h', name: '很長', price: 1, memo: 'x'.repeat(230000), createdAt: 1, updatedAt: 200 });
  assert.throws(() => gs.appendDocs(env, [good, huge]), /內容太長/);
  assert.throws(() => gs.appendDocs(env, [good, { k: 'product', i: '', a: 5, v: {} }]), /格式不對/);
  assert.throws(() => gs.appendDocs(env, [good, { k: '別的種類', i: 'x', a: 5, v: {} }]), /格式不對/);
  assert.equal(env.rows.length, BASE.length);
  assert.deepEqual(env.calls, []);
});
