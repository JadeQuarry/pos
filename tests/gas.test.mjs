import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript, source } from './gas-fake.mjs';

const DEV = 'device-aaaaaaaa';
const DEV2 = 'device-bbbbbbbb';
const EXEC = 'https://script.google.com/macros/s/AKfycbTESTtestTESTtestTESTtest_-1234567890/exec';

const product = (n) => ({ k: 'product', i: 'p' + n, a: 1000 + n, s: '商品' + n + ' $' + n, v: { id: 'p' + n, name: '商品' + n, price: n, barcode: '00' + n, category: '', createdAt: 1, updatedAt: 1000 + n } });

function ready() {
  const g = loadScript();
  g.api.setup();
  return g;
}

const ask = (g, body) => g.post(Object.assign({ v: 1, key: g.props.KEY }, body)).json;

test('setup：替兩套 App 各建立資料與裝置兩個分頁（有標題列、凍結、加上誤改提醒）並產生鑰匙', () => {
  const g = loadScript();
  g.api.setup();
  assert.deepEqual(Object.keys(g.sheets).sort(), ['devices', 'log', 'stock-devices', 'stock-log']);
  assert.deepEqual(g.sheets['stock-log'].cells[0], g.sheets.log.cells[0]);
  assert.equal(g.sheets['stock-log'].protections.length, 1);
  assert.deepEqual(g.sheets.log.cells[0], ['rev', '時間', '裝置', '種類', '編號', '修改時間', '刪除', '摘要', '內容1', '內容2', '內容3', '內容4', '內容5']);
  assert.deepEqual(g.sheets.devices.cells[0], ['編號', '代號', '裝置識別碼', '登記時間']);
  assert.equal(g.sheets.log.frozen, 1);
  assert.match(g.props.KEY, /^[0-9a-f]{40}$/);
  assert.equal(g.sheets.log.protections.length, 1);
  assert.equal(g.sheets.log.protections[0].warningOnly, true);
  assert.equal(g.sheets.devices.protections.length, 1);
  // 不用會卡住執行的提示視窗（從編輯器執行時，視窗是開在試算表那個分頁，沒去按就一直等）
  assert.equal(g.ui.alerts.length, 0);
  assert.equal(g.ui.toasts.length, 1);
  assert.match(g.ui.toasts[0], /設定完成/);
  assert.equal(g.ui.logs.length, 1);
  assert.match(g.ui.logs[0], /設定完成[\s\S]*部署[\s\S]*顯示連結碼/);
});

test('setup 重複執行：不動已有的資料、鑰匙，也不重複加提醒', () => {
  const g = ready();
  const key = g.props.KEY;
  ask(g, { op: 'hello', device: { id: DEV } });
  ask(g, { op: 'sync', device: { id: DEV }, docs: [product(1)], since: 0 });
  g.api.setup();
  assert.equal(g.props.KEY, key);
  assert.equal(g.sheets.log.cells.length, 2);
  assert.equal(g.sheets.devices.cells.length, 2);
  assert.equal(g.sheets.log.protections.length, 1);
});

test('doPost：還沒 setup、內容不是 JSON、鑰匙不對，各自回對應的錯誤，都是 JSON', () => {
  const g = loadScript();
  assert.deepEqual(g.post({ v: 1, key: 'x'.repeat(40), op: 'hello', device: { id: DEV } }), { mime: 'JSON', json: { ok: false, error: 'server' } });
  g.api.setup();
  assert.deepEqual(g.post('這不是 JSON').json, { ok: false, error: 'request' });
  assert.deepEqual(g.post({ v: 1, key: 'wrong', op: 'hello', device: { id: DEV } }).json, { ok: false, error: 'key' });
  assert.equal(g.lock.held, 0, '每次都要把鎖放掉');
});

test('doPost：登記裝置、上傳、下載一整輪；試算表裡每一格都是文字', () => {
  const g = ready();
  const hello = ask(g, { op: 'hello', device: { id: DEV } });
  assert.deepEqual(hello.device, { no: 1, code: 'A' });
  assert.equal(hello.rev, 0);
  assert.deepEqual(ask(g, { op: 'hello', device: { id: DEV2 } }).device, { no: 2, code: 'B' });
  assert.deepEqual(ask(g, { op: 'hello', device: { id: DEV } }).device, { no: 1, code: 'A' }, '同一台再登記，代號不變');

  const pushed = ask(g, { op: 'sync', device: { id: DEV }, docs: [product(1), product(2), { k: 'product', i: 'gone', a: 5000, d: 1, s: '已刪除' }], since: 0 });
  assert.equal(pushed.ok, true);
  assert.equal(pushed.rev, 3);
  assert.equal(g.sheets.log.cells.length, 4);
  for (const row of g.sheets.log.cells) for (const cell of row) assert.equal(typeof cell, 'string');
  assert.equal(g.sheets.log.cells[1][2], 'A');
  assert.equal(g.sheets.log.cells[3][6], '1');

  const pulled = ask(g, { op: 'sync', device: { id: DEV2 }, since: 0 });
  assert.equal(pulled.more, false);
  assert.deepEqual(pulled.docs.map((d) => [d.r, d.dev, d.k, d.i, d.a, d.d]), [[1, 'A', 'product', 'p1', 1001, undefined], [2, 'A', 'product', 'p2', 1002, undefined], [3, 'A', 'product', 'gone', 5000, 1]]);
  assert.deepEqual(pulled.docs[0].v, product(1).v);
  assert.deepEqual(ask(g, { op: 'sync', device: { id: DEV2 }, since: 3 }).docs, []);
  assert.equal(g.lock.held, 0);
});

test('資料超過分頁原本的 1000 列：自動加列，繼續收、繼續給', () => {
  const g = ready();
  ask(g, { op: 'hello', device: { id: DEV } });
  let n = 0;
  for (let batch = 0; batch < 12; batch++) {
    const docs = [];
    for (let i = 0; i < 100; i++) docs.push(product(++n));
    const res = ask(g, { op: 'sync', device: { id: DEV }, docs: docs, since: n, limit: 1 });
    assert.equal(res.ok, true, '第 ' + (batch + 1) + ' 批：' + JSON.stringify(res).slice(0, 80));
  }
  assert.equal(g.sheets.log.cells.length, 1201);
  assert.ok(g.sheets.log.maxRows >= 1201);
  let since = 0;
  let got = 0;
  for (;;) {
    const res = ask(g, { op: 'sync', device: { id: DEV }, since: since });
    got += res.docs.length;
    if (res.docs.length > 0) since = res.docs[res.docs.length - 1].r;
    if (!res.more) break;
  }
  assert.equal(got, 1200);
  assert.equal(since, 1200);
});

test('登記的裝置超過分頁原本的列數也沒問題', () => {
  const g = ready();
  g.sheets.devices.maxRows = 3;   // 標題列＋2 台就滿了
  for (let i = 1; i <= 5; i++) {
    assert.equal(ask(g, { op: 'hello', device: { id: 'device-0000000' + i } }).device.no, i);
  }
  assert.equal(g.sheets.devices.cells.length, 6);
});

test('別的請求正在處理（拿不到鎖）：回 busy，不動資料', () => {
  const g = ready();
  ask(g, { op: 'hello', device: { id: DEV } });
  g.lock.busy = true;
  assert.deepEqual(ask(g, { op: 'sync', device: { id: DEV }, docs: [product(1)], since: 0 }), { ok: false, error: 'busy' });
  assert.equal(g.sheets.log.cells.length, 1);
});

test('同一支小程式、同一把鑰匙服務兩套 App：寄賣進銷存的資料寫在自己的分頁，裝置編號也各自算', () => {
  const g = ready();
  ask(g, { op: 'hello', device: { id: DEV } });
  ask(g, { op: 'sync', device: { id: DEV }, docs: [product(1)], since: 0 });
  const hello = ask(g, { app: 'stock', op: 'hello', device: { id: DEV2 } });
  assert.deepEqual(hello.device, { no: 1, code: 'A' });
  assert.equal(hello.rev, 0);
  const item = { k: 'item', i: 'i1', a: 5, s: '品項一', v: { id: 'i1', name: '品項一', price: 100 } };
  const pushed = ask(g, { app: 'stock', op: 'sync', device: { id: DEV2 }, docs: [item], since: 0 });
  assert.equal(pushed.ok, true);
  assert.deepEqual(pushed.docs.map((d) => [d.r, d.k, d.i]), [[1, 'item', 'i1']]);
  assert.equal(g.sheets['stock-log'].cells.length, 2);
  assert.equal(g.sheets['stock-devices'].cells.length, 2);
  assert.equal(g.sheets.log.cells.length, 2, 'POS 的分頁不受影響');
  assert.equal(g.sheets.devices.cells.length, 2);
  // POS 的資料不能傳到寄賣進銷存那邊，反過來也不行；沒登記過的 App 一律拒絕
  assert.deepEqual(ask(g, { app: 'stock', op: 'sync', device: { id: DEV2 }, docs: [product(2)], since: 0 }), { ok: false, error: 'request' });
  assert.deepEqual(ask(g, { op: 'sync', device: { id: DEV }, docs: [item], since: 0 }), { ok: false, error: 'request' });
  assert.deepEqual(ask(g, { app: 'other', op: 'hello', device: { id: DEV } }), { ok: false, error: 'request' });
  assert.deepEqual(ask(g, { app: 'pos', op: 'hello', device: { id: DEV } }).device, { no: 1, code: 'A' });
});

test('doGet：用瀏覽器直接開網址只看到一句話，沒有任何資料或鑰匙', () => {
  const g = ready();
  const out = g.api.doGet();
  assert.equal(out.mime, 'TEXT');
  assert.equal(out.text.indexOf(g.props.KEY), -1);
  assert.match(out.text, /運作中/);
});

test('選單：開啟試算表時加上「POS 共用」', () => {
  const g = ready();
  g.api.onOpen();
  assert.equal(g.ui.menus.length, 1);
  assert.equal(g.ui.menus[0].name, 'POS 共用');
  assert.deepEqual(g.ui.menus[0].items.map((i) => i[1]), ['showLink', 'changeUrl', 'resetKey']);
});

test('顯示連結碼：第一次要貼上部署網址（會記住），之後直接顯示；連結碼是 POS1.部署編號.鑰匙', () => {
  const g = loadScript({ answers: ['這不是網址', EXEC] });
  g.api.showLink();
  assert.match(g.ui.alerts[0], /還沒執行 setup/);
  g.api.setup();
  g.api.showLink();
  assert.equal(g.ui.prompts.length, 1);
  assert.match(g.ui.alerts[g.ui.alerts.length - 1], /結尾要是 \/exec/);
  assert.equal(g.ui.dialogs.length, 0);
  g.api.showLink();
  assert.equal(g.ui.prompts.length, 2);
  assert.equal(g.props.DEP, 'AKfycbTESTtestTESTtestTESTtest_-1234567890');
  assert.equal(g.ui.dialogs.length, 1);
  const code = 'POS1.AKfycbTESTtestTESTtestTESTtest_-1234567890.' + g.props.KEY;
  assert.ok(g.ui.dialogs[0].html.indexOf(code) >= 0);
  assert.ok(g.ui.dialogs[0].html.indexOf('https://jadequarry.github.io/pos/#link=' + code) >= 0);
  // 同一個視窗裡也有寄賣進銷存的連結碼（開頭不同，App 才不會連錯）
  const stockCode = 'STK1.AKfycbTESTtestTESTtestTESTtest_-1234567890.' + g.props.KEY;
  assert.ok(g.ui.dialogs[0].html.indexOf(stockCode) >= 0);
  assert.ok(g.ui.dialogs[0].html.indexOf('https://jadequarry.github.io/stock/#link=' + stockCode) >= 0);
  g.api.showLink();
  assert.equal(g.ui.prompts.length, 2, '已經記住部署網址，不再問');
  assert.equal(g.ui.dialogs.length, 2);
});

test('顯示連結碼：貼網址時按取消，什麼都不做', () => {
  const g = loadScript({ answers: [null] });
  g.api.setup();
  g.api.showLink();
  assert.equal(g.ui.dialogs.length, 0);
  assert.equal(g.props.DEP, undefined);
});

test('更換部署網址：換成新的；取消或貼錯就維持原本的', () => {
  const other = 'https://script.google.com/macros/s/AKfycbOTHERotherOTHERotherOTHER999/exec';
  const g = loadScript({ answers: [EXEC, other, null, '亂貼'] });
  g.api.setup();
  g.api.showLink();
  g.api.changeUrl();
  assert.equal(g.props.DEP, 'AKfycbOTHERotherOTHERotherOTHER999');
  g.api.changeUrl();
  assert.equal(g.props.DEP, 'AKfycbOTHERotherOTHERotherOTHER999');
  g.api.changeUrl();
  assert.equal(g.props.DEP, 'AKfycbOTHERotherOTHERotherOTHER999');
});

test('重設鑰匙：確認後換一把新的，舊的馬上失效；取消就不變', () => {
  const g = loadScript({ answers: [false, true] });
  g.api.setup();
  const old = g.props.KEY;
  ask(g, { op: 'hello', device: { id: DEV } });
  g.api.resetKey();
  assert.equal(g.props.KEY, old);
  g.api.resetKey();
  assert.notEqual(g.props.KEY, old);
  assert.match(g.props.KEY, /^[0-9a-f]{40}$/);
  assert.deepEqual(g.post({ v: 1, key: old, op: 'hello', device: { id: DEV } }).json, { ok: false, error: 'key' });
});

test('小程式只要求「這一份試算表」的權限：不用雲端硬碟、信件、對外連線、ScriptApp 這些服務，也不含任何鑰匙', () => {
  assert.match(source, /@OnlyCurrentDoc/);
  for (const name of ['DriveApp', 'GmailApp', 'MailApp', 'UrlFetchApp', 'ScriptApp', 'CalendarApp', 'DocumentApp', 'Session.']) {
    assert.equal(source.indexOf(name), -1, '不應該用到 ' + name);
  }
  assert.equal(/['"][0-9a-f]{40}['"]/.test(source), false);
  assert.equal(/AKfycb/.test(source), false);
});
