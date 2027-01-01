
// 演練「公司與專案價」用的暫時程式（apps-script/tools/rehearse-companies.gs）。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認：
// 它演練的每一步結果都對；正式的分頁與屬性完全不會被碰到；不管成功或做到一半出錯，暫時的東西都收得乾乾淨淨。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/rehearse-companies.gs'), 'utf8');
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => {
    const s = g.sheets[key];
    return [key, s.cells, s.maxCols, s.maxRows, s.protections.length, s.rangeProtections.length, s.frozen, Object.keys(s.checkboxes).length, Object.keys(s.validations).length, s.hiddenCols, s.notes];
  }),
  props: g.props
});
const reportOf = (g) => JSON.parse(g.ui.logs.find((line) => line.indexOf('演練結果：') === 0).slice('演練結果：'.length));

// 設定好、正式的「商品」分頁也已經畫好。
function ready() {
  const g = loadScript({ extra: TOOL, expose: ['tryCompaniesTmp'] });
  g.api.setup();
  g.api.productsRefresh();
  return g;
}

test('演練公司與專案價：每一步都對；正式的分頁與屬性完全沒變', () => {
  const g = ready();
  const before = snapshot(g);
  g.api.tryCompaniesTmp();
  assert.equal(snapshot(g), before, '正式的東西沒變，暫時的分頁與屬性都收掉了');
  const r = reportOf(g);
  assert.equal(r.error, undefined, r.error);

  // 從選單新增公司：牌價右邊多出那幾欄，新的接在後面（名稱像公式的照樣是文字）；同名的不會再加一次。
  assert.deepEqual(r.added, [{ exists: false, odd: '' }, { exists: false, odd: '' }, { exists: true, odd: '' }]);
  assert.deepEqual(r.start.titles, ['品名', '條碼', '分類', '牌價', '演練公司', '=2+2', '常用', '優惠', '刪除']);
  assert.deepEqual([r.start.cols, r.start.boxes, r.start.reads, r.start.pending, r.start.formats, r.start.hidden], [13, 52, 'M1', 0, ['@', '#,##0'], [false, true, true]]);

  // 打專案價、送出：各台看到的就是表上打的；送出之後表上沒有待送的。
  assert.deepEqual(r.sent, { changed: ['演練提袋：「演練公司」專案價 （沒有） → $310、「=2+2」專案價 （沒有） → $300', '演練杯：「演練公司」專案價 （沒有） → $100'], errors: [], ok: true });
  assert.deepEqual(r.prices, [['演練提袋', 350, '=2+2 300', '演練公司 310'], ['演練杯', 120, '演練公司 100']]);
  assert.deepEqual([r.afterSend.rows, r.afterSend.pending], [[['演練提袋', '0012345678905', '', 350, 310, 300, false, '', false], ['演練杯', '', '', 120, 100, '', false, '', false]], 0]);
  // 有公司的時候按「重新整理」，整頁重畫出來的和送出之後一樣。
  assert.deepEqual(r.refreshed, r.afterSend);

  // 打錯（不是數字）不會送；清空就是照牌價。
  assert.deepEqual(r.wrong, { changed: [], errors: [{ row: 2, text: '「=2+2」的專案價請填 0 到 9,999,999 的整數，或留空' }], ok: false });
  assert.deepEqual(r.cleared, { changed: ['演練提袋：「=2+2」專案價 $300 → （沒有）'], errors: [], ok: true });
  assert.deepEqual(r.pricesEnd, [['演練提袋', 350, '演練公司 310'], ['演練杯', 120, '演練公司 100']]);

  assert.deepEqual([r.cleanup.sheetsSameAsBefore, r.cleanup.propsLeft, r.cleanup.stuck, r.cleanup.realLogRowsBefore === r.cleanup.realLogRowsAfter,
    r.cleanup.realProductsBefore === r.cleanup.realProductsAfter], [true, [], [], true, true]);
  assert.deepEqual(g.ui.errors, []);
});

test('演練公司做到一半出錯：暫時的分頁與屬性照樣收乾淨，正式的東西沒變，錯誤寫在結果裡', () => {
  const steps = [];
  for (let n = 1; n <= 8; n++) steps.push(['setValues:tmp-演練-商品', n]);
  for (let n = 1; n <= 2; n++) steps.push(['insertColumnsAfter:tmp-演練-商品', n]);
  for (let n = 1; n <= 4; n++) steps.push(['setValues:tmp-演練-log', n]);
  let failed = 0;
  steps.forEach(([key, nth]) => {
    const g = ready();
    const before = snapshot(g);
    g.failAt(key, nth);
    g.api.tryCompaniesTmp();
    const r = reportOf(g);
    const label = key + ' 第 ' + nth + ' 次';
    assert.equal(snapshot(g), before, label + '：收乾淨了');
    assert.deepEqual([r.cleanup.sheetsSameAsBefore, r.cleanup.propsLeft, r.cleanup.stuck], [true, [], []], label);
    if (r.error !== undefined) failed += 1;
  });
  assert.ok(failed >= 10, '大部分的步驟真的有讓演練中斷：' + failed);
});
