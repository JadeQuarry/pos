// 換算舊時間用的暫時程式（apps-script/tools/convert-log-time.gs）：
// 把 log、stock-log「時間」欄裡舊的寫法（世界標準時間，結尾有 Z）換成現在的寫法（試算表時區的當地時間）。
// 這段程式是要放進正式的小程式裡、對正式的 log 執行的，所以先在假的 Google 環境確認：
// 演練什麼都不會改；正式換算只動「時間」那一欄、其他格子一個都不變、重複執行沒有關係；出錯或有裝置正在同步時不會寫到一半。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/convert-log-time.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const TEMP = 'tmp-演練-時間';
const NEW = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const product = (id, name, price) => ({ k: 'product', i: id, a: 100, s: name + ' $' + price, v: { id: id, barcode: '', name: name, category: '', price: price, promoId: null, createdAt: 1, updatedAt: 100 } });
const item = (id) => ({ k: 'item', i: id, a: 100, s: '品項' + id, v: { id: id, name: '品項' + id, createdAt: 1, updatedAt: 100 } });

// 舊的寫法 → 台北時間應該是什麼。包含換日的前後一秒、沒有毫秒的寫法。
const CASES = [
  ['2026-12-29T02:00:00.000Z', '2026-12-29 10:00:00'],
  ['2026-12-31T05:22:00.280Z', '2026-12-31 13:22:00'],
  ['2026-12-31T15:59:59.999Z', '2026-12-31 23:59:59'],
  ['2026-12-31T16:00:00.000Z', '2027-01-01 00:00:00'],
  ['2026-06-30T23:30:15Z', '2026-07-01 07:30:15']
];

// 設定好、有一台已核准的裝置；log 有 CASES 那幾列（時間是舊的寫法），stock-log 有兩列。
function ready(options) {
  const g = loadScript(Object.assign({ extra: '\n' + TOOL, expose: ['tryLogTimeTmp', 'convertLogTimeTmp'] }, options || {}));
  g.api.setup();
  ['pos', 'stock'].forEach((app) => {
    assert.equal(ask(g, { op: 'join', app: app, invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
    Object.assign(g.sheets[app === 'stock' ? '裝置-寄賣' : '裝置-POS'].cells.find((r, n) => n > 0 && r[app === 'stock' ? 8 : 9] === D1.id), app === 'stock' ? { 0: true } : { 0: true, 3: '管理' });
  });
  assert.equal(ask(g, { op: 'sync', device: D1, since: 0, docs: CASES.map((one, n) => product('p' + n, '提袋' + n, 100 + n)) }).ok, true);
  assert.equal(ask(g, { op: 'sync', app: 'stock', device: D1, since: 0, docs: [item('i1'), item('i2')] }).ok, true);
  CASES.forEach((one, n) => { g.sheets.log.cells[n + 1][1] = one[0]; });
  g.sheets['stock-log'].cells[1][1] = '2026-12-30T00:00:00.000Z';
  g.sheets['stock-log'].cells[2][1] = '2026-12-30T00:00:01.500Z';
  g.ui.logs.length = 0;
  return g;
}
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => {
    const s = g.sheets[key];
    return [key, s.cells, s.maxCols, s.maxRows, s.protections.length, s.frozen, s.formats.length];
  }),
  props: g.props
});
const times = (g, name) => g.sheets[name || 'log'].cells.slice(1).map((r) => r[1]);
const others = (g, name) => JSON.stringify(g.sheets[name || 'log'].cells.map((r) => r.filter((cell, col) => col !== 1)));
const reportOf = (g, head) => JSON.parse(g.ui.logs.filter((line) => line.indexOf(head) === 0).pop().slice(head.length));
const TRY = '演練結果：';
const DONE = '換算結果：';
const sheetIn = (report, name) => report.sheets.find((one) => one.name === name);
// 最後一次寫進這個格子的格式。
function formatOf(sheet, row, col) {
  for (let n = sheet.formats.length - 1; n >= 0; n--) {
    const f = sheet.formats[n];
    if (row >= f.row && row < f.row + f.rows && col >= f.col && col < f.col + f.cols) return f.format;
  }
  return null;
}

// ---------- 演練 ----------

test('演練：正式的分頁與指令碼屬性完全沒動，暫時的分頁用完就刪；回報時區、每個分頁有幾列要換、頭尾的例子與時差', () => {
  const g = ready();
  const before = snapshot(g);
  g.api.tryLogTimeTmp();
  assert.equal(snapshot(g), before, '什麼都沒變');
  assert.equal(g.sheets[TEMP], undefined, '暫時的分頁刪掉了');
  assert.equal(g.lock.held, 0);
  const r = reportOf(g, TRY);
  assert.equal(r.zone, 'Asia/Taipei');
  assert.deepEqual(r.tmpLeft, [], '沒有留下暫時的分頁');
  const log = sheetIn(r, 'log');
  assert.deepEqual([log.rows, log.old, log.done, log.other, log.odd], [5, 5, 0, 0, 0]);
  assert.deepEqual(log.first, CASES[0]);
  assert.deepEqual(log.last, CASES[4]);
  assert.deepEqual(log.offsets, { '+08:00': 5 }, '每一列都是加 8 小時');
  assert.equal(log.asText, true, '寫進去之後還是純文字');
  assert.equal(log.match, true, '暫時分頁上換完的結果和算出來的一樣');
  const stock = sheetIn(r, 'stock-log');
  assert.deepEqual([stock.rows, stock.old], [2, 2]);
});

test('演練：回報裡只有時間與數量，沒有其他欄的內容', () => {
  const g = ready();
  g.api.tryLogTimeTmp();
  const text = g.ui.logs.join('\n');
  assert.equal(text.indexOf('提袋'), -1);
  assert.equal(text.indexOf('品項'), -1);
  assert.equal(text.indexOf(D1.id), -1);
  assert.equal(text.indexOf(g.props.KEY), -1);
});

test('演練：暫時的分頁已經存在（上一次沒收乾淨或剛好同名）就不做', () => {
  const g = ready();
  g.book.insertSheet(TEMP);
  const before = snapshot(g);
  assert.throws(() => g.api.tryLogTimeTmp(), /已經有叫「tmp-演練-時間」的分頁/);
  assert.equal(snapshot(g), before);
});

test('演練：暫時分頁寫入出錯，也會把暫時的分頁刪掉，正式的分頁沒動', () => {
  const g = ready();
  const before = snapshot(g);
  g.failAt('setValues:' + TEMP, 1);
  assert.throws(() => g.api.tryLogTimeTmp(), /測試故意讓這一步失敗/);
  assert.equal(g.sheets[TEMP], undefined);
  assert.equal(snapshot(g), before);
});

test('演練：第一列的標題不是這裡建立的樣子，就不試（也不開暫時的分頁）', () => {
  const g = ready();
  g.sheets.log.cells[0][1] = '別的';
  g.sheets['stock-log'].cells[0][1] = '別的';
  const before = snapshot(g);
  g.ops.length = 0;
  g.api.tryLogTimeTmp();
  assert.equal(snapshot(g), before);
  assert.deepEqual(g.ops.filter((one) => one.indexOf('insertSheet') === 0), []);
  const r = reportOf(g, TRY);
  assert.deepEqual(r.sheets.map((one) => one.skipped), ['標題列不一樣', '標題列不一樣']);
});

test('演練：如果試算表把寫進去的時間自動轉成日期（不再是文字），回報看得出來', () => {
  const g = ready();
  const before = snapshot(g);
  g.quirks.parseDates = true;
  g.api.tryLogTimeTmp();
  g.quirks.parseDates = false;
  const log = sheetIn(reportOf(g, TRY), 'log');
  assert.equal(log.asText, false);
  assert.equal(log.match, false);
  assert.equal(snapshot(g), before, '正式的分頁沒動');
});

test('演練：做完之後還有名字開頭是 tmp- 的分頁，回報會列出來', () => {
  const g = ready();
  g.book.insertSheet('tmp-演練-別的');
  g.api.tryLogTimeTmp();
  assert.deepEqual(reportOf(g, TRY).tmpLeft, ['tmp-演練-別的']);
});

// ---------- 正式換算 ----------

test('正式換算：「時間」欄換成台北時間，其他格子一個都不變，仍是純文字；裝置收到的資料和換算前一樣', () => {
  const g = ready();
  const beforeOthers = [others(g), others(g, 'stock-log')];
  const beforeDocs = JSON.stringify(ask(g, { op: 'sync', device: D1, since: 0 }).docs);
  const rowsBefore = g.sheets.log.cells.length;
  g.ui.logs.length = 0;
  g.api.convertLogTimeTmp();
  assert.deepEqual(times(g), CASES.map((one) => one[1]));
  assert.deepEqual(times(g, 'stock-log'), ['2026-12-30 08:00:00', '2026-12-30 08:00:01']);
  assert.deepEqual([others(g), others(g, 'stock-log')], beforeOthers, '其他欄完全一樣');
  assert.equal(g.sheets.log.cells.length, rowsBefore);
  times(g).forEach((one) => assert.equal(typeof one, 'string'));
  assert.equal(formatOf(g.sheets.log, 2, 2), '@');
  assert.equal(formatOf(g.sheets.log, 6, 2), '@');
  assert.equal(g.lock.held, 0, '鎖放開了');
  assert.equal(JSON.stringify(ask(g, { op: 'sync', device: D1, since: 0 }).docs), beforeDocs);
  const r = reportOf(g, DONE);
  assert.equal(r.zone, 'Asia/Taipei');
  const log = sheetIn(r, 'log');
  assert.deepEqual([log.rows, log.old, log.written, log.othersSame, log.left], [5, 5, 5, true, 0]);
  assert.deepEqual(log.offsets, { '+08:00': 5 });
  assert.deepEqual([sheetIn(r, 'stock-log').written, sheetIn(r, 'stock-log').othersSame], [2, true]);
});

test('正式換算：只寫「時間」那一欄（一次寫完），不碰別的範圍', () => {
  const g = ready();
  const log = g.sheets.log;
  const formats = log.formats.length;
  const sets = log.calls.setValues;
  g.api.convertLogTimeTmp();
  assert.equal(log.calls.setValues, sets + 1, '一個分頁只寫一次');
  const added = log.formats.slice(formats);
  assert.deepEqual(added.map((f) => [f.row, f.col, f.rows, f.cols, f.format]), [[2, 2, 5, 1, '@']], '只動第 2 欄、第 2 到 6 列');
});

test('重複執行：已經換過的不再動，什麼都不寫', () => {
  const g = ready();
  g.api.convertLogTimeTmp();
  const before = snapshot(g);
  const sets = [g.sheets.log.calls.setValues, g.sheets['stock-log'].calls.setValues];
  g.ui.logs.length = 0;
  g.api.convertLogTimeTmp();
  assert.equal(snapshot(g), before);
  assert.deepEqual([g.sheets.log.calls.setValues, g.sheets['stock-log'].calls.setValues], sets);
  const log = sheetIn(reportOf(g, DONE), 'log');
  assert.deepEqual([log.rows, log.old, log.done, log.written], [5, 0, 5, 0]);
});

test('新舊混在一起（換算之後又有新的列）：只換舊的，新的原樣', () => {
  const g = ready();
  g.sheets.log.cells[2][1] = '2026-12-31 13:22:00';     // 這一列已經是新的寫法
  g.api.convertLogTimeTmp();
  assert.deepEqual(times(g), CASES.map((one) => one[1]));
  const log = sheetIn(reportOf(g, DONE), 'log');
  assert.deepEqual([log.old, log.done, log.written], [4, 1, 5]);
});

test('試算表設成別的時區，就照那個時區換（不是寫死加 8 小時）', () => {
  const g = ready({ timeZone: 'America/New_York' });
  g.api.convertLogTimeTmp();
  assert.deepEqual(times(g), ['2026-12-28 21:00:00', '2026-12-31 00:22:00', '2026-12-31 10:59:59', '2026-12-31 11:00:00', '2026-06-30 19:30:15']);
  const log = sheetIn(reportOf(g, DONE), 'log');
  assert.deepEqual(log.offsets, { '-05:00': 4, '-04:00': 1 }, '冬天減 5 小時、夏天減 4 小時');
});

test('「時間」欄有人改成別的字：那一格原樣留著，其他列照換，回報有幾格看不懂', () => {
  const g = ready();
  g.sheets.log.cells[3][1] = '昨天下午';
  g.sheets.log.cells[4][1] = '';
  g.api.convertLogTimeTmp();
  assert.deepEqual(times(g), ['2026-12-29 10:00:00', '2026-12-31 13:22:00', '昨天下午', '', '2026-07-01 07:30:15']);
  const log = sheetIn(reportOf(g, DONE), 'log');
  assert.deepEqual([log.old, log.other, log.written, log.othersSame], [3, 2, 5, true]);
});

test('看起來像舊寫法、但其實不存在的時間（13 月、99 秒）：原樣留著', () => {
  const g = ready();
  g.sheets.log.cells[3][1] = '2026-13-45T99:99:99Z';
  g.api.convertLogTimeTmp();
  assert.equal(times(g)[2], '2026-13-45T99:99:99Z');
  const log = sheetIn(reportOf(g, DONE), 'log');
  assert.deepEqual([log.old, log.other], [4, 1]);
});

test('寫完之後的核對：換算的這一瞬間有人動了別的格子，回報 othersSame 是 false', () => {
  const g = ready();
  g.hooks.flush = () => { g.sheets.log.cells[2][7] = '被人改了'; };
  g.api.convertLogTimeTmp();
  const log = sheetIn(reportOf(g, DONE), 'log');
  assert.deepEqual([log.written, log.othersSame, log.left], [5, false, 0]);
  assert.equal(sheetIn(reportOf(g, DONE), 'stock-log').othersSame, true, '另一個分頁沒事');
});

test('寫完之後的核對：時間那一欄和算出來的不一樣（有人改了，或沒有寫成功），回報看得出來', () => {
  const g = ready();
  g.hooks.flush = () => { g.sheets.log.cells[2][1] = '2026-01-01 00:00:00'; };
  g.api.convertLogTimeTmp();
  assert.deepEqual([sheetIn(reportOf(g, DONE), 'log').othersSame, sheetIn(reportOf(g, DONE), 'log').left], [false, 0]);

  const h = ready();
  h.hooks.flush = () => { h.sheets.log.cells[2][1] = CASES[1][0]; };      // 又變回舊的寫法
  h.api.convertLogTimeTmp();
  assert.deepEqual([sheetIn(reportOf(h, DONE), 'log').othersSame, sheetIn(reportOf(h, DONE), 'log').left], [false, 1]);
});

test('「時間」欄有不是文字的格子（被試算表轉成日期或數字）：這個分頁整個不寫，另一個分頁照常', () => {
  const g = ready();
  g.sheets.log.cells[3][1] = new Date(Date.UTC(2026, 11, 31, 5, 0, 0));
  const before = JSON.stringify(g.sheets.log.cells);
  g.api.convertLogTimeTmp();
  assert.equal(JSON.stringify(g.sheets.log.cells), before, 'log 沒有動');
  const r = reportOf(g, DONE);
  assert.deepEqual([sheetIn(r, 'log').odd, sheetIn(r, 'log').written, sheetIn(r, 'log').skipped], [1, 0, '有不是文字的格子']);
  assert.deepEqual(times(g, 'stock-log'), ['2026-12-30 08:00:00', '2026-12-30 08:00:01']);
});

test('第一列的標題不是這裡建立的樣子（不是我們的 log）：不寫', () => {
  const g = ready();
  g.sheets.log.cells[0][1] = '別的';
  const before = JSON.stringify(g.sheets.log.cells);
  g.api.convertLogTimeTmp();
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(sheetIn(reportOf(g, DONE), 'log').skipped, '標題列不一樣');
});

test('有裝置正在同步（拿不到鎖）：什麼都不寫，請過一下再試', () => {
  const g = ready();
  const before = snapshot(g);
  g.lock.busy = true;
  assert.throws(() => g.api.convertLogTimeTmp(), /有裝置正在同步，請過一分鐘再試一次/);
  assert.equal(snapshot(g), before);
});

test('寫入時出錯：錯誤照樣丟出來、鎖有放開；那個分頁沒有寫到一半', () => {
  const g = ready();
  const before = JSON.stringify(g.sheets.log.cells);
  g.failAt('setValues:log', 1);
  assert.throws(() => g.api.convertLogTimeTmp(), /測試故意讓這一步失敗/);
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(g.lock.held, 0);
  // 再執行一次就完成。
  g.api.convertLogTimeTmp();
  assert.deepEqual(times(g), CASES.map((one) => one[1]));
});

test('只有標題、沒有資料的分頁：跳過', () => {
  const g = ready();
  g.sheets['stock-log'].cells.length = 1;
  g.api.convertLogTimeTmp();
  const stock = sheetIn(reportOf(g, DONE), 'stock-log');
  assert.deepEqual([stock.rows, stock.written], [0, 0]);
  assert.deepEqual(times(g), CASES.map((one) => one[1]));
});

test('換算之後的寫法，和小程式現在寫新的列用的是同一個（接下去同步進來的列長得一樣）', () => {
  const g = ready();
  g.api.convertLogTimeTmp();
  assert.equal(ask(g, { op: 'sync', device: D1, since: 0, docs: [product('z', '新的', 5)] }).ok, true);
  times(g).forEach((one) => assert.match(one, NEW));
});
