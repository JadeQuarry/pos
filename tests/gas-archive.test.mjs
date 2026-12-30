// 封存舊交易在 Google 執行的那一段：選單與視窗、分頁怎麼換、做到一半出錯會不會壞。
// 用的是假的 Google 環境（tests/gas-fake.mjs，照文件寫的模型）；真的 Google 要部署後才試得到。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const TEMP = 'log-封存中';

const sale = (id, time, qty, voidedAt) => ({
  k: 'sale', i: id, a: voidedAt || time, s: id + ' $' + qty * 100,
  v: { id: id, no: 'N-' + id, time: time, day: '2026-01-01', total: qty * 100, subtotal: qty * 100, discount: 0, payMethod: '現金', paid: qty * 100, change: 0,
    voided: !!voidedAt, voidedAt: voidedAt || null, items: [{ productId: 'p1', barcode: '', name: '商品', category: '', price: 100, qty: qty, subtotal: qty * 100, discount: 0, gift: 0 }] }
});
const PRODUCT = { k: 'product', i: 'p1', a: 1000, s: '商品 $100', v: { id: 'p1', name: '商品', price: 100, barcode: '', category: '', createdAt: 1, updatedAt: 1000 } };
const STOCK = { k: 'stock', i: 'p1', a: NOW - 500 * DAY, s: '庫存 50', v: { base: 50, baseAt: NOW - 500 * DAY } };

const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const sync = (g, extra) => ask(g, Object.assign({ op: 'sync', device: D1, since: 0 }, extra || {}));

// 設定好、有一台已核准的裝置；log 裡有商品、庫存 50、很久以前賣 3 與 2、最近賣 1。
function filled(options) {
  const g = loadScript(options);
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[8] === D1.id)[0] = true;
  const docs = [PRODUCT, STOCK, sale('old1', NOW - 400 * DAY, 3), sale('old2', NOW - 380 * DAY, 2), sale('new1', NOW - 5 * DAY, 1)];
  assert.equal(sync(g, { docs: docs }).ok, true);
  return g;
}
const logRows = (g, name) => g.sheets[name || 'log'].cells.slice(1).map((r) => r[3] + ':' + r[4]);

test('setup：log 分頁只留用得到的 13 欄（每一列少佔一半的格子）；重複執行、已經有資料都不受影響', () => {
  const g = filled();
  assert.equal(g.sheets.log.maxCols, 13);
  assert.equal(g.sheets['stock-log'].maxCols, 13);
  const before = JSON.stringify(g.sheets.log.cells);
  g.api.setup();
  assert.equal(g.sheets.log.maxCols, 13);
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
});

test('選單有「封存舊交易」；按了開一個視窗：有「建立副本」的連結（這一份試算表的）、月數預設 12、目前幾列', () => {
  const g = filled();
  g.api.onOpen();
  const items = g.ui.menus[0].items.map((item) => item[0]);
  assert.ok(items.indexOf('封存舊交易') >= 0, items.join('、'));
  assert.equal(g.ui.menus[0].items.find((item) => item[0] === '封存舊交易')[1], 'showArchive');
  g.api.showArchive();
  const dialog = g.ui.dialogs[g.ui.dialogs.length - 1];
  assert.equal(dialog.title, '封存舊交易');
  assert.ok(dialog.html.indexOf('https://docs.google.com/spreadsheets/d/FAKEspreadsheetID_0123456789-abcdefghij/copy') >= 0);
  assert.match(dialog.html, /id="months"[^>]*value="12"/);
  assert.match(dialog.html, /"rows":5/);
  assert.ok(dialog.html.indexOf(g.props.KEY) < 0, '視窗裡不能有連結碼用的那一串字');
});

test('先試算：回報會移出幾筆、剩幾列，但什麼都不動——log 原樣、沒有留下暫存分頁、世代不變、鎖有放開', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  const result = g.api.archivePreview('12');
  assert.equal(result.dry, true);
  assert.equal(result.before, 5);
  assert.equal(result.after, 4);
  assert.equal(result.salesMoved, 2);
  assert.equal(result.salesKept, 1);
  assert.match(result.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(g.sheets[TEMP], undefined);
  assert.equal(g.props.EPOCH_pos, undefined);
  assert.equal(g.props.SWAP_pos, undefined);
  assert.equal(g.lock.held, 0);
  assert.equal(sync(g).ok, true, '裝置照常同步');
});

test('開始封存：log 換成留下的列加一份庫存基準；新的 log 一樣有標題、凍結、誤改提醒、13 欄；世代變 1；裝置要用新的世代', () => {
  const g = filled();
  const result = g.api.archiveNow(12);
  assert.equal(result.dry, false);
  assert.deepEqual([result.before, result.after, result.salesMoved, result.salesKept, result.rebased, result.epoch], [5, 4, 2, 1, 1, 1]);
  assert.deepEqual(logRows(g), ['product:p1', 'stock:p1', 'sale:new1', 'stock:p1']);
  const log = g.sheets.log;
  assert.deepEqual(log.cells[0].slice(0, 3), ['rev', '時間', '裝置']);
  assert.deepEqual(log.cells.slice(1).map((r) => r[0]), ['1', '2', '3', '4']);
  assert.equal(log.frozen, 1);
  assert.equal(log.maxCols, 13);
  assert.equal(log.protections.length, 1);
  assert.equal(log.protections[0].warningOnly, true);
  assert.equal(g.sheets[TEMP], undefined);
  assert.equal(g.props.EPOCH_pos, '1');
  assert.equal(g.props.FLOOR_pos, String(result.floor));
  assert.equal(g.props.SWAP_pos, undefined);
  assert.equal(g.lock.held, 0);
  // 界線是「12 個月前的那一天」零點的前一毫秒（試算表的時區）。
  assert.ok(result.floor < NOW - 360 * DAY && result.floor > NOW - 370 * DAY, String(result.floor));
  assert.equal(new Date(result.floor + 1 + 8 * 3600000).toISOString().slice(11, 23), '00:00:00.000', '界線的下一毫秒剛好是台灣時間零點');
  // 補的庫存基準：50 − 3 − 2 ＝ 45。
  assert.equal(JSON.parse(log.cells[4][8]).base, 45);
  // 裝置：舊的世代被擋，新的世代照常，拿到的就是新的 log。
  assert.deepEqual(sync(g, { epoch: 0 }), { ok: false, error: 'epoch', epoch: 1, floor: result.floor });
  const fresh = sync(g, { epoch: 1 });
  assert.equal(fresh.ok, true);
  assert.deepEqual(fresh.docs.map((d) => d.k + ':' + d.i), ['product:p1', 'stock:p1', 'sale:new1', 'stock:p1']);
  // 寄賣那一套的 log 沒有被動到。
  assert.equal(g.sheets['stock-log'].cells.length, 1);
});

test('月數不對、或有裝置正在同步（鎖被占著）：不做，說明原因，什麼都沒動', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  assert.throws(() => g.api.archiveNow('abc'), /1 到 120/);
  assert.throws(() => g.api.archiveNow(0), /1 到 120/);
  g.lock.busy = true;
  assert.throws(() => g.api.archiveNow(12), /正在同步/);
  assert.throws(() => g.api.archivePreview(12), /正在同步/);
  g.lock.busy = false;
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(g.props.EPOCH_pos, undefined);
  assert.equal(g.lock.held, 0);
});

test('寫新的 log 寫到一半出錯：舊的 log 完全沒動，世代不變，裝置照常；再按一次就成功（上次留下的暫存分頁會先清掉）', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  g.failAt('setValues:' + TEMP, 2);            // 第 1 次是標題列，第 2 次是資料
  assert.throws(() => g.api.archiveNow(12), /測試故意/);
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(g.sheets[TEMP], undefined, '寫到一半的暫存分頁有清掉');
  assert.equal(g.props.EPOCH_pos, undefined);
  assert.equal(g.props.SWAP_pos, undefined);
  assert.equal(g.lock.held, 0);
  assert.equal(sync(g).ok, true);
  const result = g.api.archiveNow(12);
  assert.equal(result.epoch, 1);
  assert.equal(g.sheets[TEMP], undefined);
  assert.deepEqual(logRows(g), ['product:p1', 'stock:p1', 'sale:new1', 'stock:p1']);
});

for (const [label, key, nth] of [['刪舊 log 的時候', 'deleteSheet', 1], ['改名的時候', 'setName', 1]]) {
  test('交換做到一半出錯（' + label + '）：下一次裝置同步進來會先把交換做完，log 是完整的新內容，不會兩頭落空', () => {
    const g = filled();
    g.failAt(key, nth);
    assert.throws(() => g.api.archiveNow(12), /測試故意/);
    assert.ok(g.props.SWAP_pos, '留下「準備交換」的記號');
    assert.equal(g.lock.held, 0);
    // 裝置用舊的世代來同步：小程式先把交換做完，再告訴它世代變了。
    const answer = sync(g, { epoch: 0 });
    assert.equal(answer.error, 'epoch');
    assert.equal(answer.epoch, 1);
    assert.equal(g.props.SWAP_pos, undefined);
    assert.equal(g.props.EPOCH_pos, '1');
    assert.equal(g.sheets[TEMP], undefined);
    assert.deepEqual(logRows(g), ['product:p1', 'stock:p1', 'sale:new1', 'stock:p1']);
    assert.equal(sync(g, { epoch: 1 }).docs.length, 4);
  });
}

test('交換做完、世代還沒記下就出錯：下一次進來補記，不會再換一次，也不會把世代多加', () => {
  let armed = true;
  const g = filled({ failProperty: (k) => { if (k === 'EPOCH_pos' && armed) { armed = false; return true; } return false; } });
  assert.throws(() => g.api.archiveNow(12), /測試故意/);
  assert.deepEqual(logRows(g), ['product:p1', 'stock:p1', 'sale:new1', 'stock:p1'], '分頁已經換好');
  assert.ok(g.props.SWAP_pos);
  assert.equal(sync(g, { epoch: 0 }).epoch, 1);
  assert.equal(g.props.EPOCH_pos, '1');
  assert.equal(g.props.SWAP_pos, undefined);
  assert.equal(sync(g, { epoch: 1 }).docs.length, 4);
});

test('試算表快滿、舊的 log 還是 26 欄：封存前先把沒用到的欄刪掉，才有位置放新的 log', () => {
  const g = filled();
  g.sheets.log.maxCols = 26;                               // 模擬 1.5 以前建立、還沒執行過新版 setup 的 log
  g.book.cellLimit = g.totalCells() + 1000 * 13;           // 再多一個 1000 列 26 欄的分頁就超過
  assert.throws(() => g.book.insertSheet('放不下'), /above the limit/);
  const result = g.api.archiveNow(12);
  assert.equal(result.epoch, 1);
  assert.equal(g.sheets.log.maxCols, 13);
});

test('空間真的不夠放新的 log：封存失敗、說明原因，舊的 log 沒動', () => {
  const g = filled();
  g.book.cellLimit = g.totalCells() + 10;
  const before = JSON.stringify(g.sheets.log.cells);
  assert.throws(() => g.api.archiveNow(12), /above the limit/);
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(g.props.EPOCH_pos, undefined);
  assert.equal(g.lock.held, 0);
  assert.equal(sync(g).ok, true);
});

test('封存過一次再封存：世代再加 1；保留的月數改少，界線往後推', () => {
  const g = filled();
  const first = g.api.archiveNow(12);
  const second = g.api.archiveNow(1);
  assert.equal(second.epoch, 2);
  assert.ok(second.floor > first.floor);
  assert.equal(second.salesMoved, 0, '最近 5 天的那一筆還在保留的範圍內');
  assert.equal(g.props.EPOCH_pos, '2');
});
