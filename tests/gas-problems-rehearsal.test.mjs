// 演練「問題紀錄」用的暫時程式（apps-script/tools/rehearse-problems.gs）。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認：
// 它演練的每一步結果都對；正式的分頁與指令碼屬性完全不會被碰到；不管成功或做到一半出錯，暫時的東西都收得乾乾淨淨，
// 而且做完之後，小程式記問題的地方有換回正式的「問題紀錄」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/rehearse-problems.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const HEAD = ['時間', '哪一套', '哪裡出問題', '原因', '次數', '最近一次'];
const REAL = '問題紀錄';
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name + ' $' + p.price });
const saleDoc = (id, at) => ({ k: 'sale', i: id, a: at, s: id + ' $350', v: { id: id, no: id, time: at, day: '2026-01-01', total: 350, subtotal: 350, discount: 0, payMethod: '現金', paid: 350, change: 0,
  voided: false, voidedAt: null, items: [{ productId: 'a', barcode: '', name: '帆布提袋', category: '', price: 350, qty: 1, subtotal: 350, discount: 0, gift: 0 }] } });
// 所有分頁的內容、格子數、註解、標籤顏色、凍結，加上所有的指令碼屬性。
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => {
    const s = g.sheets[key];
    return [key, s.cells, s.maxCols, s.maxRows, s.frozen, s.notes, s.tabColor, s.hiddenCols, s.protections.length];
  }),
  props: g.props
});
const reportOf = (g) => JSON.parse(g.ui.logs.filter((line) => line.indexOf('演練結果：') === 0).pop().slice('演練結果：'.length));

// 設定好、有一台核准的裝置、「商品」分頁畫好了。withProblems：正式的「問題紀錄」已經有一列。
function ready(withProblems) {
  const g = loadScript({ extra: TOOL, expose: ['tryProblemsTmp'] });
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  assert.equal(ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: [productDoc(TOTE)] }).ok, true);
  g.api.productsRefresh();
  if (withProblems) {
    g.failAt('setValues:log', 1, '正式的一筆問題');
    assert.equal(ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: [saleDoc('s1', 5000)] }).error, 'server');
    assert.equal(g.sheets[REAL].cells.length, 2);
  }
  g.ui.logs.length = 0;
  g.ui.errors.length = 0;
  return g;
}

for (const withProblems of [false, true]) {
  test('演練一次（正式的「問題紀錄」' + (withProblems ? '已經有一列' : '還不存在') + '）：每一步的結果都對；正式的東西完全沒變，暫時的分頁收掉了', () => {
    const g = ready(withProblems);
    const before = snapshot(g);
    g.api.tryProblemsTmp();
    assert.equal(snapshot(g), before, '正式的分頁與屬性完全沒變');
    const r = reportOf(g);
    assert.equal(r.error, undefined);
    assert.equal(r.zone, 'Asia/Taipei');
    // 1. 第一次出問題：分頁建在最後面，標題、欄數、凍結都對；那一列有時間、哪一套、哪裡、次數 1。
    assert.deepEqual(r.created.head, HEAD);
    assert.deepEqual([r.created.atEnd, r.created.cols, r.created.frozen], [true, 6, 1]);
    assert.deepEqual(r.created.row, [true, 'tmptest', '同步', '1', true]);
    assert.match(r.created.reason, /^Error: 資料的列數或欄數和範圍不符（.*tryProblemsTmp:\d+.*）$/, '真的出錯時寫下的原因（含出錯的位置）');
    // 2. 同樣的問題再一次：還是一列，次數 2。
    assert.deepEqual(r.repeat, { rows: 1, count: '2' });
    // 3. = 開頭的原因：前面補了一個空白，所以是文字、不是公式；要遮的字不見了。
    assert.deepEqual(r.formula, { value: ' =1+1 〔已遮住〕', formula: '', isText: true, hidden: true });
    // 4. 超過上限（演練時是 3 列）：舊的先刪，標題列還在。
    assert.deepEqual(r.trim, { rows: 3, reasons: [' =1+1 〔已遮住〕', '第四種', '第五種'], head: '時間' });
    // 5. 標籤與提示。
    assert.deepEqual(r.mark, {
      colorBefore: null, colorBad: '#d93025', redSeen: true, colorAfter: null,
      badLine: '⚠ 〔時間〕 各台的修改沒有帶上來，這一頁可能不是最新的。請按「POS 共用 → 商品表 → 重新整理」；原因記在「tmp-演練-問題紀錄」分頁。',
      badKeepsHelp: true,
      goodLine: '上次自動跟上：〔時間〕（改 1 列）',
      goodKeepsHelp: true,
      ownColorKept: '#00ff00'
    });
    assert.deepEqual([r.cleanup.stuck, r.cleanup.sheetsSameAsBefore, r.cleanup.realProblemRowsBefore, r.cleanup.realProblemRowsAfter],
      [[], true, withProblems ? 2 : -1, withProblems ? 2 : -1]);
    assert.deepEqual(g.ui.errors, [], '沒有多出錯誤紀錄');
    // 結果裡沒有連結碼。
    assert.equal(g.ui.logs.join('\n').indexOf(g.props.KEY), -1);
  });
}

test('演練完之後，小程式記問題的地方換回正式的「問題紀錄」，上限也換回 200 列', () => {
  const g = ready(false);
  g.api.tryProblemsTmp();
  assert.equal(g.sheets[REAL], undefined);
  for (let n = 1; n <= 5; n++) {
    g.failAt('setValues:log', 1, '演練之後的第 ' + n + ' 種');
    assert.equal(ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: [saleDoc('s1', 5000)] }).error, 'server');
  }
  assert.equal(g.sheets[REAL].cells.length, 6, '五筆都在（不是演練時的 3 列上限）');
  assert.equal(g.sheets['tmp-演練-問題紀錄'], undefined);
});

test('暫時的分頁已經存在（上一次沒收乾淨或剛好同名）：不演練，什麼都不動', () => {
  ['tmp-演練-問題紀錄', 'tmp-演練-商品'].forEach((name) => {
    const g = ready(true);
    g.book.insertSheet(name);
    const before = snapshot(g);
    assert.throws(() => g.api.tryProblemsTmp(), new RegExp('已經有叫「' + name + '」的分頁，不演練'));
    assert.equal(snapshot(g), before);
    // 記問題的地方沒有被換掉。
    g.failAt('setValues:log', 1, '之後的問題');
    ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: [saleDoc('s1', 5000)] });
    assert.equal(g.sheets[REAL].cells.length, 3);
  });
});

test('演練做到一半出錯（每一種寫入、每一次都試）：暫時的分頁照樣收乾淨，正式的東西沒變，記問題的地方有換回來', () => {
  // 一次完整的演練：暫時的「問題紀錄」寫 6 次（標題、第一列、改次數、= 開頭那一列、第四種、第五種），
  // 新增分頁 2 次，刪多的欄 1 次，刪舊的列 1 次，寫提示 3 次，改標籤顏色 3 次。
  const steps = [];
  for (let n = 1; n <= 6; n++) steps.push(['setValues:tmp-演練-問題紀錄', n]);
  for (let n = 1; n <= 2; n++) steps.push(['insertSheet', n]);
  steps.push(['deleteColumns:tmp-演練-問題紀錄', 1]);
  steps.push(['deleteRows:tmp-演練-問題紀錄', 1]);
  for (let n = 1; n <= 3; n++) steps.push(['setNote:tmp-演練-商品', n]);
  for (let n = 1; n <= 3; n++) steps.push(['setTabColor:tmp-演練-商品', n]);
  const mustNotice = steps.length;
  // 暫時的「商品」分頁那一次寫入本來就是故意要它出錯的（拿來當「真的錯誤」），換成別的錯也一樣照常演練，所以不要求看得出來。
  steps.push(['setValues:tmp-演練-商品', 1]);
  steps.push(['deleteSheet', 1]);
  let noticed = 0;
  steps.forEach(([key, nth]) => {
    const g = ready(true);
    const before = snapshot(g);
    g.failAt(key, nth);
    g.api.tryProblemsTmp();
    const r = reportOf(g);
    const label = key + ' 第 ' + nth + ' 次';
    if (key === 'deleteSheet') {
      assert.equal(r.cleanup.stuck.length, 1, label);
      assert.match(r.cleanup.stuck[0], /^tmp-演練-/);
    } else {
      assert.equal(snapshot(g), before, label + '：收乾淨了');
      assert.deepEqual([r.cleanup.stuck, r.cleanup.sheetsSameAsBefore], [[], true], label);
    }
    // 出錯要看得出來：結果裡有錯誤，或那一步的結果和正常的不一樣（被接住的寫入失敗會寫在執行紀錄）。
    if (r.error !== undefined || g.ui.errors.length > 0) noticed += 1;
    // 不管怎樣，記問題的地方都換回正式的。
    g.failAt('setValues:log', 1, '之後的問題 ' + label);
    ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: [saleDoc('s1', 5000)] });
    assert.equal(g.sheets[REAL].cells.length, 3, label + '：之後的問題記在正式的分頁');
  });
  assert.equal(noticed, mustNotice, '每一步出錯都看得出來（結果裡有錯誤，或執行紀錄有一行）');
});
