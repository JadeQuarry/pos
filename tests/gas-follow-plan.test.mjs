// 部署前先看一眼用的暫時程式（apps-script/tools/plan-follow.gs）：只讀不寫，算正式的「商品」分頁如果現在自動跟上會改到哪裡。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認：它什麼都不會改、不碰指令碼屬性；
// 分頁是新的時候說沒有東西要改，是舊的時候說得出要改幾列、加幾列、拿掉哪幾列；結果裡沒有商品的內容。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/plan-follow.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const push = (g, docs) => assert.equal(ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: docs }).ok, true);
// 裝置送資料，但「商品」分頁這一次沒有自動跟上（線上部署的還是舊版小程式時就是這樣）：表上是舊的樣子。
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
const reportOf = (g) => JSON.parse(g.ui.logs.filter((line) => line.indexOf('試算結果：') === 0).pop().slice('試算結果：'.length));
const product = (id, name, more) => {
  const v = Object.assign({ id: id, barcode: '', name: name, category: '', price: 100, promoId: null, createdAt: 1, updatedAt: 100 }, more || {});
  return { k: 'product', i: id, a: v.updatedAt, s: name, v: v };
};
const promo = (id, name, at) => ({ k: 'promo', i: id, a: at || 10, s: name, v: { id: id, name: name, type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 1, updatedAt: at || 10 } });

function ready(withSheet) {
  const g = loadScript({ extra: '\n' + TOOL, expose: ['planFollowTmp'] });
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  push(g, [product('a', '帆布提袋', { price: 350 }), product('b', '束口收納袋', { promoId: 'p1' }), product('c', '隨行杯'), promo('p1', '買二送一')]);
  if (withSheet !== false) g.api.productsRefresh();
  return g;
}

test('試算：分頁和各台一樣的時候，沒有東西要改；本身什麼都沒有改，也不碰指令碼屬性', () => {
  const g = ready();
  const before = snapshot(g);
  const ops = g.propOps.length;
  g.api.planFollowTmp();
  assert.equal(snapshot(g), before, '只讀不寫');
  assert.equal(g.propOps.length, ops, '沒有讀寫指令碼屬性');
  assert.deepEqual(reportOf(g), { sheet: true, logRows: 4, products: 3, promos: 1, sheetProducts: 3, pending: 0, sets: 0, setsAt: [], adds: 0, after: 4, drops: [],
    companies: [0, 0], listChanges: false, rule: 'K1', ruleWanted: 'K1', boxes: 53, lastRow: 54, maxRows: 1000 });
});

test('試算：有公司欄的時候欄位往右移，一樣算得對；說得出專案價要改幾列、公司欄會變成幾欄；結果裡沒有公司的名稱', () => {
  const g = ready();
  const vendor = (id, name, at) => ({ k: 'setting', i: 'vendor:' + id, a: at, s: name, v: { value: { name: name } } });
  push(g, [vendor('v1', '阿明商行', 100), vendor('v2', '大同行', 100)]);
  g.api.planFollowTmp();
  let r = reportOf(g);
  assert.deepEqual([r.companies, r.pending, r.sets, r.rule, r.ruleWanted, r.boxes], [[2, 2], 0, 0, 'M1', 'M1', 53]);
  pushStale(g, [vendor('v3', '乙商店', 200), product('a', '帆布提袋', { price: 350, vendorPrices: { v1: 200, v3: 150 }, updatedAt: 200 })]);
  const before = snapshot(g);
  g.api.planFollowTmp();
  assert.equal(snapshot(g), before, '只讀不寫');
  r = reportOf(g);
  assert.deepEqual([r.companies, r.pending, r.sets, r.rule, r.ruleWanted], [[2, 3], 0, 1, 'M1', 'N1']);
  assert.match(r.setsAt[0], /^第 \d+ 列：專案價、專案價、base$/);
  const line = g.ui.logs.filter((one) => one.indexOf('試算結果：') === 0).pop();
  ['阿明商行', '大同行', '乙商店', '200'].forEach((word) => assert.equal(line.indexOf(word), -1, word));
});

test('試算：分頁是舊的（各台改過、表還沒跟上）時，說得出要改哪幾列的哪幾欄、加幾列、拿掉哪幾列；結果裡沒有商品的內容', () => {
  const g = ready();
  g.sheets['商品'].cells[2][3] = 999;                       // 擁有人在第 3 列改了牌價，還沒送
  pushStale(g, [
    product('a', '大提袋', { price: 400, updatedAt: 200 }),      // 改品名與牌價
    product('d', '明信片', { updatedAt: 200 }),                   // 新增
    { k: 'product', i: 'c', a: 300, d: 1, s: '已刪除' },          // 刪除
    promo('p1', '買兩件送一件', 200),                              // 優惠改名
    promo('p2', '全館九折', 200)                                   // 多一個優惠
  ]);
  const before = snapshot(g);
  g.api.planFollowTmp();
  assert.equal(snapshot(g), before, '只讀不寫');
  const r = reportOf(g);
  assert.deepEqual([r.logRows, r.products, r.promos, r.sheetProducts, r.pending], [9, 3, 2, 3, 1]);
  assert.equal(r.sets, 2);
  assert.equal(r.setsAt.length, 2);
  assert.ok(r.setsAt.some((line) => /^第 \d+ 列：name、price、base$/.test(line)) || r.setsAt.some((line) => /^第 \d+ 列：name、base$/.test(line)), r.setsAt.join('｜'));
  assert.ok(r.setsAt.some((line) => /^第 \d+ 列：promo、base$/.test(line)), r.setsAt.join('｜'));
  assert.deepEqual([r.adds, r.drops.length, r.listChanges, r.rule, r.ruleWanted], [1, 1, true, 'K1', 'K1:L1']);
  const line = g.ui.logs.filter((one) => one.indexOf('試算結果：') === 0).pop();
  ['帆布提袋', '大提袋', '束口收納袋', '隨行杯', '明信片', '買二送一', '買兩件送一件', '全館九折', '999', '400'].forEach((word) => assert.equal(line.indexOf(word), -1, word));
});

test('試算：還沒有「商品」分頁（或它不是這裡建立的）時只說沒有，一樣什麼都不改', () => {
  const g = ready(false);
  const before = snapshot(g);
  g.api.planFollowTmp();
  assert.equal(snapshot(g), before);
  assert.deepEqual(reportOf(g), { sheet: false });
  const h = ready();
  h.sheets['商品'].cells[0][0] = '我改了標題';
  h.api.planFollowTmp();
  assert.deepEqual(reportOf(h), { sheet: false });
});
