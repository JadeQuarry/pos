// 演練商品表用的暫時程式（apps-script/tools/rehearse-products.gs）：在暫時的分頁上真的畫一次、改幾格、送一次。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認兩件事：
// 正式的分頁與屬性完全不會被碰到；不管成功或做到一半出錯，暫時的東西都收得乾乾淨淨。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/rehearse-products.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const HEAD = ['品名', '條碼', '分類', '牌價', '常用', '優惠', '刪除', '編號', '原本的內容（請勿修改）', '優惠名單（請勿修改）'];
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

// 設定好、有一台核准的裝置、正式的 log 裡有商品與優惠；withSheet：正式的「商品」分頁也已經畫好。
function ready(withSheet) {
  const g = loadScript({ extra: TOOL, expose: ['tryProductsTmp'] });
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
  test('演練（正式的「商品」分頁' + (withSheet ? '已經有' : '還沒有') + '）：暫時的分頁畫出來、改幾格、送出、優惠增減都對；正式的分頁與屬性完全沒變', () => {
    const g = ready(withSheet);
    const before = snapshot(g);
    g.api.tryProductsTmp();
    assert.equal(snapshot(g), before, '正式的東西沒變，暫時的分頁與屬性都收掉了');
    const r = reportOf(g);
    assert.equal(r.error, undefined, r.error);

    // 第一次畫：三個商品，沒有待送的修改（寫進去的讀回來和原本一樣）。
    const d1 = r.draw1;
    assert.deepEqual([d1.cols, d1.frozen, d1.lastRow, d1.pending], [12, 1, 1 + 3 + 50, 0]);
    assert.deepEqual(d1.head, HEAD.concat(['每滿 $1,000 折 $100', '買二送一']));
    assert.deepEqual(d1.rows.map((row) => row.slice(0, 8)), [
      [' =1+1', '', '', 1200, true, '每滿 $1,000 折 $100', false, 'p2'],
      ['演練提袋', '0012345678905', '提袋', 350, false, '', false, 'p1'],
      ['演練杯', '4710000000003', '杯子', 0, false, '', false, 'p3']
    ]);
    assert.deepEqual(d1.spare, ['', '', '', '', false, '', false, '', '']);
    assert.deepEqual(d1.formats, ['@', '#,##0', '@']);
    assert.deepEqual(d1.hidden, [false, true, true, true, true]);
    assert.deepEqual(d1.rules, {
      star: { type: 'CHECKBOX', allowInvalid: false },
      promo: { type: 'VALUE_IN_RANGE', allowInvalid: false, source: 'K1:L1' },
      del: { type: 'CHECKBOX', allowInvalid: false },
      name: null,
      lastSpare: { type: 'VALUE_IN_RANGE', allowInvalid: false, source: 'K1:L1' },
      belowSpare: null,
      starBelowSpare: null
    });
    assert.equal(d1.note, true);

    // 改了三列（改一個、刪一個、加一個）。
    assert.equal(r.pendingBeforeSend, 3);
    assert.deepEqual([r.plan.changed, r.plan.added, r.plan.removed, r.plan.errors], [1, 1, 1, []]);
    assert.deepEqual(r.plan.notes, { changed: ['演練提袋：牌價 $350 → $400、設成常用、優惠 （沒有） → 買二送一'], added: ['演練新品 $25'], removed: ['演練杯'] });
    assert.match(r.plan.text, /^這一次會送到各台：修改 1 個、新增 1 個、刪除 1 個。/);
    assert.deepEqual(r.sent, { ok: true, differs: false, errors: [], wrote: true });

    // 送出之後：表重畫了（多一個優惠，名單多一欄），沒有待送的修改；log 裡現在的商品是改過的樣子。
    const d2 = r.draw2;
    assert.deepEqual([d2.cols, d2.pending, d2.lastRow], [13, 0, 1 + 3 + 50]);
    assert.deepEqual(d2.head.slice(10), [' +1 優惠', '每滿 $1,000 折 $100', '買二送一']);
    assert.equal(d2.rules.promo.source, 'K1:M1');
    assert.deepEqual(d2.hidden, [false, true, true, true, true]);
    assert.deepEqual(d2.rows.map((row) => row.slice(0, 7)), [
      [' =1+1', '', '', 1200, true, '每滿 $1,000 折 $100', false],
      ['演練提袋', '0012345678905', '提袋', 400, true, '買二送一', false],
      ['演練新品', '0099', '新分類', 25, false, '', false]
    ]);
    assert.match(d2.rows[2][7], /^g[0-9a-f]{19}$/);
    assert.deepEqual(r.products, [
      ['g…', '演練新品', '0099', '新分類', 25, false, null],
      ['p1', '演練提袋', '0012345678905', '提袋', 400, true, 'm1'],
      ['p2', '=1+1', '', '', 1200, true, 'm2']
    ]);
    assert.deepEqual(r.logTail, ['9|表|product|p1|', '10|表|product|p3|1', '11|表|product|g…|']);
    assert.equal(r.again, 0);

    // 優惠變少：名單只剩一個、多的欄刪掉；掛著已刪優惠的那一格變空白，不算修改。
    const d3 = r.draw3;
    assert.deepEqual([d3.cols, d3.pending], [11, 0]);
    assert.deepEqual(d3.head.slice(10), ['買二送一']);
    assert.equal(d3.rules.promo.source, 'K1');
    assert.equal(d3.rows[0][5], '');
    assert.deepEqual(d3.hidden, [false, true, true, true, true]);

    assert.deepEqual([r.cleanup.sheetsSameAsBefore, r.cleanup.propsLeft, r.cleanup.stuck, r.cleanup.realLogRowsBefore === r.cleanup.realLogRowsAfter, r.cleanup.realProductsBefore === r.cleanup.realProductsAfter],
      [true, [], [], true, true]);
    assert.equal(r.cleanup.realProductsBefore, withSheet ? '52×11' : '沒有');
  });
}

test('演練做到一半出錯（每一種寫入、每一次都試）：暫時的分頁與屬性照樣收乾淨，正式的東西沒變，錯誤寫在結果裡', () => {
  const steps = [];
  for (let n = 1; n <= 12; n++) steps.push(['setValues:tmp-演練-商品', n]);
  for (let n = 1; n <= 4; n++) steps.push(['setValues:tmp-演練-log', n]);
  for (let n = 1; n <= 2; n++) steps.push(['deleteColumns:tmp-演練-商品', n]);
  steps.push(['deleteSheet', 1]);
  let failed = 0;
  steps.forEach(([key, nth]) => {
    const g = ready(true);
    const before = snapshot(g);
    g.failAt(key, nth);
    let thrown = null;
    try { g.api.tryProductsTmp(); } catch (err) { thrown = err; }
    const r = reportOf(g);
    assert.equal(thrown, null, key + ' 第 ' + nth + ' 次');
    if (key === 'deleteSheet') {
      // 收拾的時候有一個暫時的分頁刪不掉：其他的照樣收，結果裡寫明是哪一個沒收掉（不會假裝沒事）。
      assert.equal(r.cleanup.stuck.length, 1);
      assert.match(r.cleanup.stuck[0], /^tmp-演練-商品：測試故意讓這一步失敗/);
      assert.equal(r.cleanup.sheetsSameAsBefore, false);
      assert.deepEqual(Object.keys(g.sheets).filter((name) => name.indexOf('tmp-演練') === 0), ['tmp-演練-商品']);
      assert.deepEqual(r.cleanup.propsLeft, []);
      return;
    }
    assert.deepEqual(r.cleanup.stuck, []);
    if (r.error) {
      failed += 1;
      assert.match(r.error, /測試故意讓這一步失敗/);
    }
    assert.equal(snapshot(g), before, key + ' 第 ' + nth + ' 次失敗後，正式的東西沒變、暫時的都收掉');
    assert.deepEqual([r.cleanup.sheetsSameAsBefore, r.cleanup.propsLeft], [true, []]);
  });
  assert.ok(failed >= 12, '這些失敗點大部分真的有打到（' + failed + ' 個）');
});

test('已經有同名的暫時分頁或屬性：不演練，什麼都不動', () => {
  ['tmp-演練-商品', 'tmp-演練-log', 'tmp-演練-裝置'].forEach((name) => {
    const g = ready(true);
    g.book.insertSheet(name).getRange(1, 1).setValue('別人的');
    const before = snapshot(g);
    assert.throws(() => g.api.tryProductsTmp(), /不演練/);
    assert.equal(snapshot(g), before);
  });
  const h = ready(true);
  h.props.EPOCH_tmptest = '3';
  const before = snapshot(h);
  assert.throws(() => h.api.tryProductsTmp(), /不演練/);
  assert.equal(snapshot(h), before);
});
