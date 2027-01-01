// 檢查正式「商品」分頁用的暫時程式（apps-script/tools/check-products.gs）：只讀不寫，用另一種寫法重算 log 再和分頁比對。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認：它什麼都不會改；分頁和 log 對得上時說對得上，
// 對不上時說得出哪裡不一樣；而且它的算法不靠商品表自己的函式（那些函式壞掉時，它看得出來）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/check-products.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const push = (g, docs) => assert.equal(ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: docs }).ok, true);
// 裝置送資料，但「商品」分頁這一次沒有自動跟上（模擬等鎖等很久所以留給下一次；記號也拿掉）：表上是舊的樣子。
const pushStale = (g, docs) => {
  g.lock.wait = 9000;
  try {
    push(g, docs);
  } finally {
    g.lock.wait = 0;
    delete g.props.FOLLOW_pos;
  }
};
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => {
    const s = g.sheets[key];
    return [key, s.cells, s.maxCols, s.maxRows, s.protections.length, s.frozen, Object.keys(s.checkboxes).length, Object.keys(s.validations).length, s.hiddenCols, s.notes, s.formats.length];
  }),
  props: g.props
});
const reportOf = (g) => JSON.parse(g.ui.logs.filter((line) => line.indexOf('檢查結果：') === 0).pop().slice('檢查結果：'.length));
const product = (id, name, more) => {
  const v = Object.assign({ id: id, barcode: '', name: name, category: '', price: 100, createdAt: 1, updatedAt: 100 }, more || {});
  return { k: 'product', i: id, a: v.updatedAt, s: name, v: v };
};
const promo = (id, name) => ({ k: 'promo', i: id, a: 10, s: name, v: { id: id, name: name, type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 1, updatedAt: 10 } });
const DOCS = [
  product('a', '帆布提袋', { barcode: '0012345678905', category: '提袋', price: 350 }),
  product('b', '束口收納袋', { category: '收納', price: 880, promoId: 'p1', star: true }),
  product('c', '隨行杯', { barcode: '4710000000003', price: 0 }),
  product('old', '已經刪掉的'),
  { k: 'product', i: 'old', a: 300, d: 1, s: '已刪除' },
  product('a', '帆布提袋', { barcode: '0012345678905', category: '提袋', price: 360, updatedAt: 200 }),
  promo('p1', '買二送一'), promo('p2', '每滿 $1,000 折 $100'),
  { k: 'stock', i: 'a', a: 100, s: '庫存 20', v: { base: 20, baseAt: 100 } }
];

// extra：接在小程式後面的程式（除了檢查程式，還可以放「把某個函式換成壞掉的版本」）。
function ready(extra, withSheet) {
  const g = loadScript({ extra: (extra || '') + '\n' + TOOL, expose: ['checkProductsTmp'] });
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  push(g, DOCS);
  if (withSheet !== false) g.api.productsRefresh();
  return g;
}

test('檢查：分頁是照 log 畫的——每一列都對得上，樣子也對；檢查本身什麼都沒有改', () => {
  const g = ready();
  const before = snapshot(g);
  g.api.checkProductsTmp();
  assert.equal(snapshot(g), before, '只讀不寫');
  const r = reportOf(g);
  assert.deepEqual(r.log, { rows: 9, kinds: { product: 6, promo: 2, stock: 1 }, unreadable: 0, products: 3, promos: 2 });
  assert.deepEqual(r.sheet, { products: 3, blankRowsBelow: 50, sameId: 0, deleteTicked: 0, notInLog: 0, missingFromSheet: 0, differ: 0, differAt: [], baseDiffers: 0,
    sortedByCategoryThenName: true, starred: 1, withPromo: 1, withBarcode: 2, priceTypes: { number: 3 }, companies: 0, companiesOff: 0 });
  assert.deepEqual(r.look, { columns: 12, frozen: 1, promoNamesInRow1: 2, hidden: [false, true, true, true, true], formats: ['@', '#,##0', '@'],
    rules: { star: 'CHECKBOX', promo: 'VALUE_IN_RANGE K1:L1', del: 'CHECKBOX', name: null, lastSpare: 'VALUE_IN_RANGE K1:L1', belowSpare: null }, note: true });
  // 結果裡只有數量與列號，沒有商品的內容。
  const line = g.ui.logs.filter((one) => one.indexOf('檢查結果：') === 0).pop();
  ['帆布提袋', '束口收納袋', '隨行杯', '買二送一', '0012345678905', '880'].forEach((word) => assert.equal(line.indexOf(word), -1, word));
});

test('檢查：分頁和 log 對不上的時候說得出哪裡不一樣（被改過的格子、log 裡有而表上沒有的、表上有而 log 裡已經刪掉的）', () => {
  const g = ready();
  const cells = g.sheets['商品'].cells;
  const rowOf = (id) => cells.findIndex((r, n) => n > 0 && r && r[7] === id);
  cells[rowOf('b')][3] = 900;                                    // 表上的牌價被改了
  cells[rowOf('c')][0] = '隨行杯（大）';
  cells[rowOf('c')][4] = true;
  pushStale(g, [product('d', '明信片'), { k: 'product', i: 'a', a: 500, d: 1, s: '已刪除' }]);   // 畫好之後，裝置又加了一個、刪了一個（表沒跟上）
  const before = snapshot(g);
  g.api.checkProductsTmp();
  assert.equal(snapshot(g), before);
  const r = reportOf(g);
  assert.equal(r.log.products, 3);
  assert.deepEqual([r.sheet.products, r.sheet.notInLog, r.sheet.missingFromSheet, r.sheet.differ], [3, 1, 1, 2]);
  assert.deepEqual(r.sheet.differAt.slice().sort(), ['第 ' + (rowOf('b') + 1) + ' 列：牌價', '第 ' + (rowOf('c') + 1) + ' 列：品名、常用'].sort());
  assert.equal(r.sheet.baseDiffers, 0, '「原本的內容」那一格沒被動過');
});

test('檢查：有公司欄的時候欄位往右移，一樣對得上；專案價和 log 不一樣的說得出來；結果裡沒有公司的名稱', () => {
  const g = ready();
  const vendor = (id, name, gone) => ({ k: 'setting', i: 'vendor:' + id, a: gone ? 300 : 100, s: name, v: { value: gone ? { name: name, gone: true } : { name: name } } });
  push(g, [vendor('v1', '阿明商行'), vendor('v2', '大同行'), vendor('v3', '刪掉的公司'), vendor('v3', '刪掉的公司', true),
    product('a', '帆布提袋', { barcode: '0012345678905', category: '提袋', price: 360, vendorPrices: { v1: 200, v3: 1 }, updatedAt: 300 })]);
  g.api.checkProductsTmp();
  let r = reportOf(g);
  assert.deepEqual([r.sheet.products, r.sheet.companies, r.sheet.companiesOff, r.sheet.differ, r.sheet.baseDiffers, r.sheet.starred, r.sheet.withPromo], [3, 2, 0, 0, 0, 1, 1]);
  assert.deepEqual(r.look, { columns: 14, frozen: 1, promoNamesInRow1: 2, hidden: [false, true, true, true, true], formats: ['@', '#,##0', '@'],
    rules: { star: 'CHECKBOX', promo: 'VALUE_IN_RANGE M1:N1', del: 'CHECKBOX', name: null, lastSpare: 'VALUE_IN_RANGE M1:N1', belowSpare: null }, note: true });
  const cells = g.sheets['商品'].cells;
  const row = cells.findIndex((line, n) => n > 0 && line && line[9] === 'a');
  cells[row][cells[0].indexOf('阿明商行')] = 180;            // 表上的專案價被改了，還沒送
  pushStale(g, [vendor('v2', '大同行', true)]);                // 公司刪掉了，表沒跟上
  g.api.checkProductsTmp();
  r = reportOf(g);
  assert.deepEqual([r.sheet.differ, r.sheet.differAt, r.sheet.companiesOff], [1, ['第 ' + (row + 1) + ' 列：專案價'], 1]);
  const line = g.ui.logs.filter((one) => one.indexOf('檢查結果：') === 0).pop();
  ['阿明商行', '大同行', '刪掉的公司'].forEach((word) => assert.equal(line.indexOf(word), -1, word));
});

test('檢查的算法不靠商品表自己的函式：把商品表讀 log 的函式換成壞掉的（少讀最後兩列），檢查看得出分頁不對', () => {
  const broken = '\nfunction readCatalog(env) { var c = newCatalog(); env.read(0, Math.max(0, env.lastRev() - 2)).forEach(c.scan); return c; }\n';
  const g = ready(broken, false);
  push(g, [product('b', '束口收納袋', { category: '收納', price: 999, promoId: 'p1', star: true, updatedAt: 400 }), product('e', '新商品')]);
  g.api.productsRefresh();                                       // 壞掉的版本畫出來的分頁：少了最後兩筆修改
  g.api.checkProductsTmp();
  const r = reportOf(g);
  assert.equal(r.log.products, 4);
  assert.deepEqual([r.sheet.products, r.sheet.missingFromSheet, r.sheet.differ], [3, 1, 1]);
  assert.match(r.sheet.differAt[0], /：牌價$/);
});

test('檢查：還沒有「商品」分頁時只回報 log 的數量，一樣什麼都不改', () => {
  const g = ready('', false);
  const before = snapshot(g);
  g.api.checkProductsTmp();
  assert.equal(snapshot(g), before);
  const r = reportOf(g);
  assert.equal(r.sheet, '沒有「商品」分頁');
  assert.equal(r.log.products, 3);
});
