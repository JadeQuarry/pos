// 演練封存用的暫時程式（apps-script/tools/rehearse-archive.gs）：在暫時的分頁上真的封存一次。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認兩件事：
// 正式的分頁與屬性完全不會被碰到；不管成功或做到一半出錯，暫時的東西都收得乾乾淨淨。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/rehearse-archive.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
// 所有分頁的內容、欄數、保護、凍結，加上所有的指令碼屬性。
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => [key, g.sheets[key].cells, g.sheets[key].maxCols, g.sheets[key].protections.length, g.sheets[key].frozen]),
  props: g.props
});
const reportOf = (g) => JSON.parse(g.ui.logs.find((line) => line.indexOf('演練結果：') === 0).slice('演練結果：'.length));

// 設定好、有一台核准的裝置、正式的 log 裡有一件商品和一筆交易。
function ready() {
  const g = loadScript({ extra: TOOL, expose: ['tryArchiveTmp'] });
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  const docs = [
    { k: 'product', i: 'real1', a: 1000, s: '正式商品', v: { id: 'real1', name: '正式商品', price: 10, barcode: '', category: '', createdAt: 1, updatedAt: 1000 } },
    { k: 'sale', i: 'realsale', a: NOW - 2 * DAY, s: '正式交易', v: { id: 'realsale', no: 'R1', time: NOW - 2 * DAY, day: 'x', total: 10, subtotal: 10, discount: 0, payMethod: '現金', paid: 10, change: 0,
      voided: false, voidedAt: null, items: [{ productId: 'real1', barcode: '', name: '正式商品', category: '', price: 10, qty: 1, subtotal: 10, discount: 0, gift: 0 }] } }
  ];
  assert.equal(ask(g, { op: 'sync', device: D1, since: 0, docs: docs }).ok, true);
  return g;
}

test('演練：暫時的 log 真的封存一次（移出 3 筆、補庫存基準 45、世代變 1），再封存一次什麼都不動；正式的分頁與屬性完全沒變', () => {
  const g = ready();
  const before = snapshot(g);
  g.api.tryArchiveTmp();
  assert.equal(snapshot(g), before, '正式的東西沒變，暫時的分頁與屬性都收掉了');
  const r = reportOf(g);
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual([r.result.before, r.result.after, r.result.salesMoved, r.result.salesKept, r.result.rebased, r.result.epoch], [6, 4, 3, 1, 1, 1]);
  assert.equal(Object.prototype.hasOwnProperty.call(r.result, 'skipped'), false);
  assert.equal(r.rows.length, 4);
  assert.equal(r.rows[0], '1 product:p1');
  assert.match(r.rows[1], /^2 stock:p1 \{"base":50,/);
  assert.equal(r.rows[2], '3 sale:new1');
  assert.equal(r.rows[3], '4 stock:p1 {"base":45,"baseAt":' + r.floorWanted + '}');
  assert.equal(r.header, 'rev,時間,裝置');
  assert.equal(r.cols, 13);
  assert.equal(r.frozen, 1);
  assert.deepEqual(r.warningOnly, [true]);
  assert.equal(r.tempLeft, false);
  assert.deepEqual(r.props, { epoch: '1', floor: String(r.floorWanted), swap: null });
  assert.equal(r.again.skipped, true);
  assert.equal(r.again.salesMoved, 0);
  assert.equal(r.epochAfterAgain, '1');
  assert.deepEqual(r.cleanup, { sheetsSameAsBefore: true, sheets: 4, realLogRowsBefore: 3, realLogRowsAfter: 3, propsLeft: [] });
  // 正式的裝置照常同步，世代沒有被演練影響。
  const again = ask(g, { op: 'sync', device: D1, since: 0, epoch: 0 });
  assert.equal(again.ok, true);
  assert.equal(again.docs.length, 2);
});

for (const [label, key, nth] of [
  ['刪掉舊的暫時 log 時', 'deleteSheet', 1],
  ['把暫存分頁改名時', 'setName', 1],
  ['寫新的暫時 log 時', 'setValues:tmp-演練-log-封存中', 2],
  ['一開始寫假資料時', 'setValues:tmp-演練-log', 2]
]) {
  test('演練做到一半出錯（' + label + '）：報告裡有原因，暫時的東西一樣收乾淨，正式的分頁與屬性沒變', () => {
    const g = ready();
    const before = snapshot(g);
    g.failAt(key, nth);
    g.api.tryArchiveTmp();
    assert.equal(snapshot(g), before);
    const r = reportOf(g);
    assert.match(r.error, /測試故意/);
    assert.equal(r.cleanup.sheetsSameAsBefore, true);
    assert.deepEqual(r.cleanup.propsLeft, []);
  });
}

test('已經有同名的暫時分頁或屬性：直接不做，也不刪任何東西', () => {
  const g = ready();
  g.book.insertSheet('tmp-演練-log');
  let before = snapshot(g);
  assert.throws(() => g.api.tryArchiveTmp(), /不演練/);
  assert.equal(snapshot(g), before);

  const h = ready();
  h.props.EPOCH_tmptest = '9';
  before = snapshot(h);
  assert.throws(() => h.api.tryArchiveTmp(), /不演練/);
  assert.equal(snapshot(h), before);
});

test('演練的程式只碰自己那幾個名字：不出現正式分頁的名字，也不直接指定正式的屬性', () => {
  // 讀程式本身：用到正式 log 的地方只有「讀它有幾列」。
  const uses = TOOL.split('\n').filter((line) => line.indexOf('APPS.pos') >= 0).map((line) => line.trim());
  assert.deepEqual(uses, [
    "var app = { name: '演練', prefix: 'TMP1', url: '', log: 'tmp-演練-log', devices: 'tmp-演練-舊裝置', devices2: 'tmp-演練-裝置', kinds: APPS.pos.kinds };",
    'var realRows = book.getSheetByName(APPS.pos.log).getLastRow();',
    'realLogRowsAfter: book.getSheetByName(APPS.pos.log).getLastRow(),'
  ]);
  assert.equal(/_pos\b/.test(TOOL), false, '沒有 EPOCH_pos、FLOOR_pos、SWAP_pos 這些正式的屬性名稱');
  assert.equal(/['"](log|stock-log|裝置-POS|裝置-寄賣)['"]/.test(TOOL), false);
});
