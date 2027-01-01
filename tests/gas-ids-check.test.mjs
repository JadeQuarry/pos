// 部署「編號的檢查」之前用的暫時程式（apps-script/tools/check-ids.gs）。
// checkIdsTmp：只讀不寫，看現有的 log 與裝置分頁有沒有新規則會擋掉的編號、有沒有已經被當成公式的格子。
// probeCellsTmp：在暫時的分頁上，看各種開頭的字寫進純文字格式的格子之後會變成什麼。
// 這段程式是要放進正式的小程式裡執行的，所以先在假的 Google 環境確認：檢查的那一支完全不會寫任何東西，數得對；
// 試格子的那一支只碰暫時的分頁，做完（或做到一半出錯）都會刪掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/check-ids.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const D2 = { id: 'device-bbbbbbbb', secret: 'b'.repeat(43) };
const TEMP = 'tmp-演練-格子';
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const product = (id, name, at) => ({ k: 'product', i: id, a: at || 100, s: name + ' $5', v: { id: id, barcode: '', name: name, category: '', price: 5, promoId: null, createdAt: 1, updatedAt: at || 100 } });
const saleDoc = (id, at) => ({ k: 'sale', i: id, a: at, s: id + ' $350', v: { id: id, no: id, time: at, day: '2026-01-01', total: 350, subtotal: 350, discount: 0, payMethod: '現金', paid: 350, change: 0,
  voided: false, voidedAt: null, items: [] } });
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => {
    const s = g.sheets[key];
    return [key, s.cells, s.maxCols, s.maxRows, s.frozen, s.notes, s.tabColor, s.formulas, s.formats.length, s.protections.length];
  }),
  props: g.props
});
const writes = (g) => Object.keys(g.sheets).map((key) => [key, g.sheets[key].calls.setValues, g.sheets[key].calls.deleteRow, g.sheets[key].calls.setNote, g.sheets[key].calls.setTabColor]);
const reportOf = (g, head) => JSON.parse(g.ui.logs.filter((line) => line.indexOf(head) === 0).pop().slice(head.length));
const CHECK = '檢查結果：';
const PROBE = '試格子的結果：';
const appIn = (report, name) => report.apps.find((one) => one.app === name);

// 設定好、兩台裝置（一台核准、一台還在等）、log 有三個商品、一筆交易、一筆刪除。
function ready() {
  const g = loadScript({ extra: '\n' + TOOL, expose: ['checkIdsTmp', 'probeCellsTmp'] });
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D2, name: '平板' }).ok, true);
  const docs = [product('a', '帆布提袋'), product('b', '收納袋'), product('c', '隨行杯'), saleDoc('s1', 5000), { k: 'product', i: 'c', a: 200, d: 1, s: '已刪除' }];
  assert.equal(ask(g, { op: 'sync', device: D1, since: 0, limit: 1, docs: docs }).ok, true);
  g.ui.logs.length = 0;
  return g;
}

// ---------- checkIdsTmp ----------

test('檢查現有的資料：完全不寫任何東西（分頁、屬性、鎖都沒動）；正常的資料全部是 0', () => {
  const g = ready();
  const before = snapshot(g);
  const wrote = JSON.stringify(writes(g));
  g.propOps.length = 0;
  g.api.checkIdsTmp();
  assert.equal(snapshot(g), before);
  assert.equal(JSON.stringify(writes(g)), wrote, '一次寫入都沒有');
  assert.deepEqual(g.propOps, [], '沒有讀寫指令碼屬性');
  assert.equal(g.lock.held, 0);
  const r = reportOf(g, CHECK);
  assert.deepEqual(appIn(r, 'pos').log, { rows: 5, refused: 0, riskyFirst: 0, notText: 0, unreadable: 0, cannotStore: 0, formulas: 0 });
  assert.deepEqual(appIn(r, 'pos').devices, { rows: 2, refused: 0, formulas: 0 });
  assert.deepEqual(appIn(r, 'pos').products, { scanned: -1 }, '還沒有商品分頁');
  assert.equal(appIn(r, 'stock').products, undefined, '寄賣那一套沒有商品分頁');
  assert.deepEqual(appIn(r, 'stock').log, { rows: 0 });
  assert.deepEqual(appIn(r, 'stock').devices, { rows: 0 });
  assert.equal(r.clean, true, '全部是 0：可以部署');
});

test('檢查的結果裡只有數量：沒有商品名稱、裝置名稱、裝置識別碼、連結碼', () => {
  const g = ready();
  g.api.checkIdsTmp();
  const text = g.ui.logs.join('\n');
  ['帆布提袋', '收納袋', '櫃台', '平板', D1.id, D2.id, g.props.KEY].forEach((word) => assert.equal(text.indexOf(word), -1, word));
});

test('log 裡有新規則會擋掉的編號（開頭是 = + - @ \'）：數得出來，clean 是 false', () => {
  const g = ready();
  // 假裝舊版小程式曾經收過這種編號：直接改格子（- 開頭的在這個模型裡還是文字）。
  g.sheets.log.cells[2][4] = '-old';
  g.sheets.log.cells[3][4] = '@old';
  const before = snapshot(g);
  g.api.checkIdsTmp();
  assert.equal(snapshot(g), before);
  const r = reportOf(g, CHECK);
  assert.deepEqual(appIn(r, 'pos').log, { rows: 5, refused: 2, riskyFirst: 2, notText: 0, unreadable: 0, cannotStore: 0, formulas: 0 });
  assert.equal(r.clean, false);
});

test('log 裡有已經被當成公式的格子（不管在哪一欄）、不是文字的編號、讀不出來的內容：都數得出來', () => {
  const g = ready();
  g.sheets.log.formulas['2,5'] = '=x';            // 編號那一欄是公式
  g.sheets.log.cells[1][4] = '#ERROR!';
  g.sheets.log.formulas['3,8'] = '=y';            // 摘要那一欄是公式
  g.sheets.log.cells[3][4] = 12345;               // 編號被轉成數字
  g.sheets.log.cells[4][8] = '{壞掉的內容';       // 內容讀不出來
  g.api.checkIdsTmp();
  const log = appIn(reportOf(g, CHECK), 'pos').log;
  assert.equal(log.formulas, 2);
  assert.equal(log.notText, 1);
  assert.equal(log.unreadable, 1);
  assert.equal(reportOf(g, CHECK).clean, false);
});

test('log 裡有照新的切格規則放不下的內容（一整格以上都是 =）：數得出來，clean 是 false', () => {
  const g = ready();
  // 假裝舊版小程式收過：第 2 列的內容換成三格，第二格、第三格整格都是 =（舊的切法切得出這種樣子）。
  const json = JSON.stringify({ id: 'a', n: '='.repeat(45000) });
  g.sheets.log.cells[1][8] = json.slice(0, 13);
  g.sheets.log.cells[1][9] = json.slice(13, 14);
  g.sheets.log.cells[1][10] = json.slice(14);
  const before = snapshot(g);
  g.api.checkIdsTmp();
  assert.equal(snapshot(g), before);
  const log = appIn(reportOf(g, CHECK), 'pos').log;
  assert.equal(log.cannotStore, 1);
  assert.equal(log.unreadable, 0);
  assert.equal(log.refused, 0);
  assert.equal(reportOf(g, CHECK).clean, false);
});

test('商品分頁：順便數公式的格子，不算進 clean（擁有人自己可以在那裡打公式）', () => {
  const g = ready();
  g.api.productsRefresh();
  g.ui.logs.length = 0;
  const before = snapshot(g);
  g.api.checkIdsTmp();
  assert.equal(snapshot(g), before);
  const first = appIn(reportOf(g, CHECK), 'pos').products;
  assert.equal(first.formulas, 0);
  assert.ok(first.scanned >= 2, '兩個商品都看到了（下面預留的空白列也算在內）');
  g.sheets['商品'].formulas['2,4'] = '=350*0.9';
  g.api.checkIdsTmp();
  assert.deepEqual(appIn(reportOf(g, CHECK), 'pos').products, { scanned: first.scanned, formulas: 1 });
  assert.equal(reportOf(g, CHECK).clean, true);
});

test('裝置分頁裡有新規則會擋掉的識別碼（開頭是 - 或 _）、或公式：數得出來', () => {
  const g = ready();
  g.sheets['裝置-POS'].cells[2][9] = '-device-bbbbbbb';
  g.api.checkIdsTmp();
  assert.deepEqual(appIn(reportOf(g, CHECK), 'pos').devices, { rows: 2, refused: 1, formulas: 0 });
  assert.equal(reportOf(g, CHECK).clean, false);
  g.sheets['裝置-POS'].cells[2][9] = D2.id;
  g.sheets['裝置-POS'].formulas['2,3'] = '=z';
  g.api.checkIdsTmp();
  assert.deepEqual(appIn(reportOf(g, CHECK), 'pos').devices, { rows: 2, refused: 0, formulas: 1 });
  assert.equal(reportOf(g, CHECK).clean, false);
});

test('還沒 setup（分頁都不存在）：說沒有分頁，不出錯', () => {
  const g = loadScript({ extra: '\n' + TOOL, expose: ['checkIdsTmp', 'probeCellsTmp'] });
  g.api.checkIdsTmp();
  const r = reportOf(g, CHECK);
  assert.deepEqual(appIn(r, 'pos').log, { rows: -1 });
  assert.deepEqual(appIn(r, 'pos').devices, { rows: -1 });
});

// ---------- probeCellsTmp ----------

test('試格子：只碰暫時的分頁，做完刪掉；回報每一種字寫進去之後一不一樣、是不是公式、是不是文字', () => {
  const g = ready();
  const before = snapshot(g);
  g.api.probeCellsTmp();
  assert.equal(snapshot(g), before);
  assert.equal(g.sheets[TEMP], undefined);
  const r = reportOf(g, PROBE);
  assert.deepEqual(r.tmpLeft, []);
  const by = {};
  r.cells.forEach((one) => { by[one[0]] = one.slice(1); });
  // 這個模型：= 開頭的變成公式（值是 #ERROR!），其他的都還是原本的字。
  assert.deepEqual(by['='], [0, 1, 'string', '#ERROR!']);
  const names = ['+digit', '+word', '-digit', '-word', '@', 'quote', 'space=', 'mid=', 'tab=', 'newline=', 'nbsp=', 'widespace=', 'zwsp=', 'bom=',
    'wide=', 'wide+', 'wide-', 'wide@', 'widequote', '1e5', '007', 'time', 'TRUE', 'percent', 'hexlike'];
  names.forEach((name) => assert.deepEqual(by[name], [1, 0, 'string', ''], name));
  assert.equal(r.cells.length, names.length + 1);
  assert.deepEqual(r.changed, ['=']);
  assert.deepEqual(r.formulas, ['=']);
  // 結果的字都是看得見的（英文、數字、常見符號）：特殊的字不會原樣印出來。
  assert.ok(/^[\x20-\x7e]+$/.test(JSON.stringify(r).replace(/tmp-[^"]*/g, '')));
});

test('試格子：讀回來不一樣的字會寫出來，看不見的字用 \\uXXXX 表示', () => {
  const g = ready();
  // 讓假的環境把某一格讀回來變成別的字（含全形與看不見的字）。
  g.hooks.flush = () => { g.sheets[TEMP].cells[6][0] = 'x\u200b\uff1d'; };
  g.api.probeCellsTmp();
  const r = reportOf(g, PROBE);
  const quote = r.cells.find((one) => one[0] === 'quote');
  assert.deepEqual(quote, ['quote', 0, 0, 'string', 'x\\u200b\\uff1d']);
  assert.deepEqual(r.changed, ['=', 'quote']);
});

test('試格子：暫時的分頁已經存在就不做；做到一半出錯也會把暫時的分頁刪掉', () => {
  const g = ready();
  g.book.insertSheet(TEMP);
  const before = snapshot(g);
  assert.throws(() => g.api.probeCellsTmp(), /已經有叫「tmp-演練-格子」的分頁/);
  assert.equal(snapshot(g), before);

  const h = ready();
  const clean = snapshot(h);
  h.failAt('setValues:' + TEMP, 1);
  assert.throws(() => h.api.probeCellsTmp(), /測試故意讓這一步失敗/);
  assert.equal(h.sheets[TEMP], undefined);
  assert.equal(snapshot(h), clean);
});
