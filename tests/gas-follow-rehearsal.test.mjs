// 演練「商品表自動跟上」用的暫時程式（apps-script/tools/rehearse-follow.gs）。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認：
// 它演練的每一步結果都對；正式的分頁與屬性完全不會被碰到；不管成功或做到一半出錯，暫時的東西都收得乾乾淨淨。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/rehearse-follow.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
// 所有分頁的內容、格子數、勾選格、下拉選單、隱藏欄、註解、保護、凍結，加上所有的指令碼屬性。
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => {
    const s = g.sheets[key];
    return [key, s.cells, s.maxCols, s.maxRows, s.protections.length, s.rangeProtections.length, s.frozen, Object.keys(s.checkboxes).length, Object.keys(s.validations).length, s.hiddenCols, s.notes];
  }),
  props: g.props
});
const reportOf = (g) => JSON.parse(g.ui.logs.find((line) => line.indexOf('演練結果：') === 0).slice('演練結果：'.length));
const NOTHING = { sets: 0, adds: 0, drops: 0, list: false };
const RULES = (source) => ({ promoFirst: 'VALUE_IN_RANGE ' + source, promoLast: 'VALUE_IN_RANGE ' + source, promoBelow: null, starLast: 'CHECKBOX', delLast: 'CHECKBOX', starBelow: null });

// 設定好、有一台核准的裝置、正式的 log 裡有商品與優惠；withSheet：正式的「商品」分頁也已經畫好。
function ready(withSheet) {
  const g = loadScript({ extra: TOOL, expose: ['tryFollowTmp'] });
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  const docs = [
    { k: 'product', i: 'real1', a: 1000, s: '正式商品', v: { id: 'real1', name: '正式商品', price: 10, barcode: '', category: '', createdAt: 1, updatedAt: 1000 } },
    { k: 'promo', i: 'realpromo', a: 1000, s: '正式優惠', v: { id: 'realpromo', name: '正式優惠', type: 'bxgy', scope: 'all', buy: 2, free: 1, createdAt: 1, updatedAt: 1000 } }
  ];
  assert.equal(ask(g, { op: 'sync', device: D1, since: 0, docs: docs }).ok, true);
  if (withSheet) g.api.productsRefresh();
  return g;
}

for (const withSheet of [false, true]) {
  test('演練自動跟上（正式的「商品」分頁' + (withSheet ? '已經有' : '還沒有') + '）：每一步都對；正式的分頁與屬性完全沒變', () => {
    const g = ready(withSheet);
    const before = snapshot(g);
    g.api.tryFollowTmp();
    assert.equal(snapshot(g), before, '正式的東西沒變，暫時的分頁與屬性都收掉了');
    const r = reportOf(g);
    assert.equal(r.error, undefined, r.error);

    // 什麼都沒變：沒有東西要改；讀得懂下拉選單指到哪裡、有幾列勾選格。
    assert.deepEqual(r.idle, NOTHING);
    assert.deepEqual([r.start.cols, r.start.boxes, r.start.lastRow, r.start.reads, r.start.pending], [12, 53, 54, 'K1:L1', 0]);
    assert.deepEqual(r.start.rules, RULES('K1:L1'));

    // 擁有人改到一半、裝置同時改了一堆：一次跟上。記號用完就拿掉。
    assert.equal(r.flag, null);
    const m = r.merged;
    assert.deepEqual(m.rows, [
      [' =1+1', '', '', 1300, true, '買二送一', false, 'p2'],                       // 別台改的牌價與優惠跟上了
      ['演練大提袋', '0012345678905', '提袋', 400, false, '', false, 'p1'],          // 品名是別台改的，牌價是擁有人待送的
      ['演練新品', '0099', '', 25, false, '買二送一', false, ''],                    // 擁有人正在打的新商品：原樣（往上遞補了一列）
      ['演練新款', '0077', '提袋', 90, true, ' +1 優惠', false, 'p4']                // 別台新增的：接在後面
    ]);
    assert.deepEqual(m.bases, [['=1+1', 1300, '買二送一'], ['演練大提袋', 350, ''], null, ['演練新款', 90, '+1 優惠']]);
    assert.deepEqual(m.list, [' +1 優惠', '每滿 $2,000 折 $200', '買二送一']);
    assert.deepEqual([m.cols, m.boxes, m.lastRow, m.reads, m.pending], [13, 54, 55, 'K1:M1', 2]);
    assert.deepEqual(m.rules, RULES('K1:M1'));
    assert.deepEqual(m.formats, ['@', '#,##0']);
    assert.deepEqual(m.hidden, [false, true, true]);
    assert.deepEqual(r.again, NOTHING);

    // 擁有人待送的優惠被別台刪了：那一格退回去；名單少一欄。
    assert.deepEqual(r.third, { sets: 2, adds: 0, drops: 0, list: true });
    assert.deepEqual(r.shrunk.list, ['每滿 $2,000 折 $200', '買二送一']);
    assert.deepEqual(r.shrunk.rows.map((row) => row[5]), ['買二送一', '', '買二送一', '']);
    assert.deepEqual([r.shrunk.cols, r.shrunk.boxes, r.shrunk.reads, r.shrunk.pending], [12, 54, 'K1:L1', 2]);
    assert.deepEqual(r.shrunk.rules, RULES('K1:L1'));
    assert.deepEqual(r.shrunk.hidden, [false, true, true]);

    // 送出：擁有人待送的照常送，寫的是從別台現在的值改成他打的。
    assert.deepEqual(r.plan, { notes: { changed: ['演練大提袋：牌價 $350 → $400'], added: ['演練新品 $25'], removed: [] }, errors: [] });
    assert.deepEqual(r.sent, { ok: true, differs: false, errors: [], wrote: true });
    assert.deepEqual(r.logTail, ['表|product|p1|', '表|product|g…|']);

    // 一次多 60 個：全部接上，勾選格與下拉選單補到最後一列加 50。
    assert.deepEqual(r.manyDone, { sets: 0, adds: 60, drops: 0, list: false });
    assert.deepEqual([r.many.count, r.many.boxes, r.many.lastRow, r.many.reads, r.many.pending], [64, 114, 115, 'K1:L1', 0]);
    assert.deepEqual(r.many.lastThree.map((row) => [row[0], row[1], row[3], row[7]]), [['演練多 57', '057', 57, 'q57'], ['演練多 58', '058', 58, 'q58'], ['演練多 59', '059', 59, 'q59']]);
    assert.deepEqual(r.many.rules, RULES('K1:L1'));
    assert.deepEqual(r.many.formats, ['@', '#,##0']);

    // 新增兩家公司：牌價右邊多兩欄，後面的欄（勾選格、下拉選單、隱藏、格式）跟著往右移；擁有人待送的牌價還在。
    assert.deepEqual(r.companyDone, { sets: 1, adds: 0, drops: 0, list: false, cols: true });
    assert.deepEqual(r.company.titles, ['品名', '條碼', '分類', '牌價', '0012', '演練公司', '常用', '優惠', '刪除']);
    assert.deepEqual([r.company.cols, r.company.boxes, r.company.lastRow, r.company.reads, r.company.pending], [14, 114, 115, 'M1:N1', 1]);
    assert.deepEqual(r.company.rules, RULES('M1:N1'));
    assert.deepEqual([r.company.formats, r.company.hidden], [['@', '#,##0'], [false, true, true]]);
    assert.deepEqual(r.company.rows.slice(0, 2), [[' =1+1', '', '', 1250, '', '', true, '買二送一', false, 'p2'], ['演練大提袋', '0012345678905', '提袋', 400, '', 300, false, '', false, 'p1']]);
    assert.deepEqual(r.companyAgain, NOTHING);
    // 刪掉一家、另一家改名：只少那一欄；兩家都刪掉就回到原本的樣子。
    assert.deepEqual(r.renamed.titles, ['品名', '條碼', '分類', '牌價', '演練公司（改）', '常用', '優惠', '刪除']);
    assert.deepEqual([r.renamed.cols, r.renamed.reads, r.renamed.pending, r.renamed.rules], [13, 'L1:M1', 1, RULES('L1:M1')]);
    assert.deepEqual(r.renamed.rows[1], ['演練大提袋', '0012345678905', '提袋', 400, 300, false, '', false, 'p1']);
    assert.deepEqual(r.companyGone.titles, ['品名', '條碼', '分類', '牌價', '常用', '優惠', '刪除']);
    assert.deepEqual([r.companyGone.cols, r.companyGone.reads, r.companyGone.pending, r.companyGone.rules, r.companyGone.hidden], [12, 'K1:L1', 1, RULES('K1:L1'), [false, true, true]]);
    assert.equal(r.rejects, true);

    assert.deepEqual([r.cleanup.sheetsSameAsBefore, r.cleanup.propsLeft, r.cleanup.stuck, r.cleanup.realLogRowsBefore === r.cleanup.realLogRowsAfter,
      r.cleanup.realProductsBefore === r.cleanup.realProductsAfter, r.cleanup.realFlagSame], [true, [], [], true, true, true]);
    assert.equal(r.cleanup.realProductsBefore, withSheet ? '52×11' : '沒有');
    // 演練的時候沒有動到正式那一套的記號，也沒有把商品的內容寫進執行紀錄（只有演練結果那一行與數量）。
    assert.equal(g.props.FOLLOW_pos, undefined);
    assert.deepEqual(g.ui.errors, []);
  });
}

test('演練做到一半出錯（每一種寫入、每一次都試）：暫時的分頁與屬性照樣收乾淨，正式的東西沒變，錯誤寫在結果裡', () => {
  const steps = [];
  for (let n = 1; n <= 20; n++) steps.push(['setValues:tmp-演練-商品', n]);
  for (let n = 1; n <= 3; n++) steps.push(['insertColumnsAfter:tmp-演練-商品', n]);
  for (let n = 1; n <= 6; n++) steps.push(['setValues:tmp-演練-log', n]);
  for (let n = 1; n <= 4; n++) steps.push(['deleteColumns:tmp-演練-商品', n]);
  steps.push(['deleteRow:tmp-演練-商品', 1]);
  steps.push(['deleteSheet', 1]);
  let failed = 0;
  steps.forEach(([key, nth]) => {
    const g = ready(true);
    const before = snapshot(g);
    g.failAt(key, nth);
    g.api.tryFollowTmp();
    const r = reportOf(g);
    const label = key + ' 第 ' + nth + ' 次';
    if (key === 'deleteSheet') {
      // 收拾的時候刪分頁失敗：說得出哪一個沒刪掉（留下的只會是暫時的分頁）。
      assert.equal(r.cleanup.stuck.length, 1, label);
      assert.match(r.cleanup.stuck[0], /^tmp-演練-/);
      return;
    }
    assert.equal(snapshot(g), before, label + '：收乾淨了');
    assert.deepEqual([r.cleanup.sheetsSameAsBefore, r.cleanup.propsLeft, r.cleanup.stuck], [true, [], []], label);
    // 跟上的那一段出錯是被接住的（和正式的同步一樣）：演練的結果裡看得到「沒跟上」，或是有錯誤訊息。
    if (r.error !== undefined || g.ui.errors.length > 0) failed += 1;
  });
  assert.ok(failed >= 15, '大部分的步驟真的有讓演練中斷或留下錯誤紀錄：' + failed);
});
