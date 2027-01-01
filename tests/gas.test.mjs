import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript, source } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const D2 = { id: 'device-bbbbbbbb', secret: 'b'.repeat(43) };
const EXEC = 'https://script.google.com/macros/s/AKfycbTESTtestTESTtestTESTtest_-1234567890/exec';
const POS_DEVICES = '裝置-POS';
const STOCK_DEVICES = '裝置-寄賣';
const DEVICE_HEAD = ['核准', '核對碼', '裝置名稱', '代號', '申請時間', '核准時間', '最後連線', '編號', '裝置識別碼', '驗證（請勿修改）', '申請毫秒（請勿修改）'];
const POS_HEAD = DEVICE_HEAD.slice(0, 3).concat('權限', DEVICE_HEAD.slice(3));
const OLD_DEVICE_HEAD = ['編號', '代號', '裝置識別碼', '登記時間'];
const LOG_HEAD = ['rev', '時間', '裝置', '種類', '編號', '修改時間', '刪除', '摘要', '內容1', '內容2', '內容3', '內容4', '內容5'];

const product = (n) => ({ k: 'product', i: 'p' + n, a: 1000 + n, s: '商品' + n + ' $' + n, v: { id: 'p' + n, name: '商品' + n, price: n, barcode: '00' + n, category: '', createdAt: 1, updatedAt: 1000 + n } });

function ready(options) {
  const g = loadScript(options);
  g.api.setup();
  return g;
}

const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const join = (g, device, extra) => ask(g, Object.assign({ op: 'join', invite: g.props.KEY, device: device }, extra || {}));
const hello = (g, device, extra) => ask(g, Object.assign({ op: 'hello', device: device }, extra || {}));
const sync = (g, device, extra) => ask(g, Object.assign({ op: 'sync', device: device, since: 0 }, extra || {}));

// 裝置分頁裡這一台的那一列（陣列，第一格是「核准」）。
function rowOf(g, device, sheet) {
  return g.sheets[sheet || POS_DEVICES].cells.find((r, n) => n > 0 && r[sheet === STOCK_DEVICES ? 8 : 9] === device.id);
}

// 擁有人在試算表打勾，或把勾拿掉。
function tick(g, device, value, sheet) {
  const row = rowOf(g, device, sheet);
  assert.ok(row, '裝置分頁沒有這一台');
  row[0] = value !== false;
  if (!sheet) row[3] = '管理';   // 新申請的預設是收銀；這個檔案測的是其他規則，一律選成管理
}

// 申請、打勾、再問一次：回傳核准後的回應。
function admitted(g, device) {
  join(g, device);
  tick(g, device);
  return hello(g, device);
}

// 1.3.2 留下來的試算表：舊的裝置分頁有兩台，資料分頁有一列。
function oldBook() {
  const g = loadScript();
  const put = (name, rows) => {
    const sheet = g.book.insertSheet(name);
    rows.forEach((r) => sheet.cells.push(r.slice()));
  };
  put('log', [LOG_HEAD, ['1', '2026-12-29T02:00:00.000Z', 'A', 'product', 'p1', '1001', '', '商品1 $1', JSON.stringify(product(1).v), '', '', '', '']]);
  put('devices', [OLD_DEVICE_HEAD, ['1', 'A', D1.id, '2026-12-29T01:00:00.000Z'], ['2', 'B', D2.id, '2026-12-29T01:05:00.000Z']]);
  put('stock-log', [LOG_HEAD]);
  put('stock-devices', [OLD_DEVICE_HEAD]);
  g.props.KEY = '0123456789abcdef0123456789abcdef01234567';
  return g;
}

test('setup：替兩套 App 各建立資料與裝置兩個分頁（有標題列、凍結、加上誤改提醒）並產生連結碼用的那一串字', () => {
  const g = loadScript();
  g.api.setup();
  assert.deepEqual(Object.keys(g.sheets).sort(), ['log', 'stock-log', POS_DEVICES, STOCK_DEVICES].sort());
  assert.deepEqual(g.sheets['stock-log'].cells[0], g.sheets.log.cells[0]);
  assert.deepEqual(g.sheets.log.cells[0], LOG_HEAD);
  assert.deepEqual(g.sheets[POS_DEVICES].cells[0], POS_HEAD);
  assert.deepEqual(g.sheets[STOCK_DEVICES].cells[0], DEVICE_HEAD);
  assert.equal(g.sheets.log.frozen, 1);
  assert.equal(g.sheets[POS_DEVICES].frozen, 1);
  assert.match(g.props.KEY, /^[0-9a-f]{40}$/);
  assert.equal(g.sheets.log.protections.length, 1);
  assert.equal(g.sheets.log.protections[0].warningOnly, true);
  // 裝置分頁：「核准」「核對碼」「裝置名稱」「權限」四欄不加提醒（打勾、改名稱、選權限時才不會每次跳視窗），其餘的加。
  const dev = g.sheets[POS_DEVICES];
  assert.equal(dev.protections.length, 0);
  assert.equal(dev.rangeProtections.length, 1);
  assert.equal(dev.rangeProtections[0].warningOnly, true);
  assert.equal(dev.rangeProtections[0].col, 5);
  assert.equal(dev.rangeProtections[0].cols, DEVICE_HEAD.length - 3);
  // 不用會卡住執行的提示視窗（從編輯器執行時，視窗是開在試算表那個分頁，沒去按就一直等）
  assert.equal(g.ui.alerts.length, 0);
  assert.equal(g.ui.toasts.length, 1);
  assert.match(g.ui.toasts[0], /設定完成/);
  assert.equal(g.ui.logs.length, 1);
  assert.match(g.ui.logs[0], /設定完成[\s\S]*部署[\s\S]*顯示連結碼/);
});

test('setup 重複執行：不動已有的資料、裝置、連結碼，也不重複加提醒', () => {
  const g = ready();
  const key = g.props.KEY;
  admitted(g, D1);
  sync(g, D1, { docs: [product(1)] });
  const before = JSON.stringify([g.sheets.log.cells, g.sheets[POS_DEVICES].cells]);
  g.api.setup();
  assert.equal(g.props.KEY, key);
  assert.equal(JSON.stringify([g.sheets.log.cells, g.sheets[POS_DEVICES].cells]), before);
  assert.equal(g.sheets.log.protections.length, 1);
  assert.equal(g.sheets[POS_DEVICES].rangeProtections.length, 1);
});

test('從 1.3.2 升級：舊的裝置列照抄到新分頁（沒打勾、還沒有核對碼與驗證），舊分頁隱藏不刪，資料分頁一格都不動', () => {
  const g = oldBook();
  const logBefore = JSON.stringify(g.sheets.log.cells);
  const oldBefore = JSON.stringify(g.sheets.devices.cells);
  g.api.setup();
  assert.equal(JSON.stringify(g.sheets.log.cells), logBefore);
  assert.equal(JSON.stringify(g.sheets.devices.cells), oldBefore);
  assert.equal(g.sheets.devices.hidden, true);
  assert.equal(g.sheets['stock-devices'].hidden, true);
  assert.equal(g.sheets.log.hidden, false);
  assert.deepEqual(g.sheets[POS_DEVICES].cells, [
    POS_HEAD,
    [false, '', '', '管理', 'A', '2026-12-29T01:00:00.000Z', '', '', '1', D1.id, '', ''],
    [false, '', '', '管理', 'B', '2026-12-29T01:05:00.000Z', '', '', '2', D2.id, '', '']
  ]);
  assert.deepEqual(g.sheets[STOCK_DEVICES].cells, [DEVICE_HEAD]);
  assert.equal(g.props.KEY, '0123456789abcdef0123456789abcdef01234567', '原本的那一串字留著，當成連結碼');
  // 再執行一次不會重抄。
  g.api.setup();
  assert.equal(g.sheets[POS_DEVICES].cells.length, 3);
  // 舊的那一台認領自己的列：代號不變，要等打勾。
  assert.deepEqual(hello(g, D1), { ok: false, error: 'device' });
  assert.equal(join(g, D1).state, 'pending');
  assert.equal(g.sheets[POS_DEVICES].cells.length, 3);
  assert.deepEqual(sync(g, D1), { ok: false, error: 'pending' });
  tick(g, D1);
  assert.deepEqual(hello(g, D1).device, { no: 1, code: 'A' });
  assert.equal(sync(g, D1).docs.length, 1, '舊版留下的資料都還在');
  // 新申請的裝置，編號接在舊的後面。
  const D3 = { id: 'device-cccccccc', secret: 'c'.repeat(43) };
  assert.deepEqual(admitted(g, D3).device, { no: 3, code: 'C' });
});

test('升級時漏了執行 setup：第一個請求進來時自己補做', () => {
  const g = oldBook();
  assert.equal(join(g, D2).state, 'pending');
  assert.equal(g.sheets.devices.hidden, true);
  assert.equal(g.sheets[POS_DEVICES].cells.length, 3);
  assert.equal(rowOf(g, D2)[4], 'B');
});

test('doPost：還沒 setup、內容不是 JSON、連結碼不對，各自回對應的錯誤，都是 JSON', () => {
  const g = loadScript();
  assert.deepEqual(g.post({ v: 2, invite: 'x'.repeat(40), op: 'join', device: D1 }), { mime: 'JSON', json: { ok: false, error: 'server' } });
  g.api.setup();
  assert.deepEqual(g.post('這不是 JSON').json, { ok: false, error: 'request' });
  assert.deepEqual(join(g, D1, { invite: 'wrong' }), { ok: false, error: 'invite' });
  assert.deepEqual(g.post({ v: 1, key: g.props.KEY, op: 'hello', device: { id: D1.id } }).json, { ok: false, error: 'request', need: 2 });
  assert.equal(g.lock.held, 0, '每次都要把鎖放掉');
  assert.equal(g.sheets[POS_DEVICES].cells.length, 1);
});

test('doPost：處理時出錯會回 server，並把原因寫進執行紀錄（給擁有人查問題用）；紀錄裡沒有請求的內容，被拒絕的請求不寫', () => {
  const g = loadScript();
  const out = g.post({ v: 2, invite: 'x'.repeat(40), op: 'join', device: D1 });
  assert.deepEqual(out.json, { ok: false, error: 'server' });
  assert.equal(g.ui.errors.length, 1);
  assert.match(g.ui.errors[0], /同步請求處理失敗[\s\S]*還沒執行 setup/);
  assert.ok(g.ui.errors[0].indexOf(D1.secret) < 0 && g.ui.errors[0].indexOf('x'.repeat(40)) < 0, '紀錄裡不能有裝置密碼或連結碼');
  assert.equal(g.lock.held, 0, '出錯也要把鎖放掉');
  // 被拒絕（連結碼不對、格式不對）不是出錯，不寫紀錄。
  g.api.setup();
  assert.deepEqual(join(g, D1, { invite: 'wrong' }), { ok: false, error: 'invite' });
  assert.deepEqual(g.post('這不是 JSON').json, { ok: false, error: 'request' });
  assert.equal(g.ui.errors.length, 1);
});

test('doPost：申請 → 試算表打勾 → 上傳、下載一整輪；「核准」欄是核取方塊，其餘每一格都是文字', () => {
  const g = ready();
  const asked = join(g, Object.assign({ name: '櫃台平板' }, D1));
  assert.equal(asked.state, 'pending');
  assert.match(asked.check, /^\d{4}$/);
  const row = rowOf(g, D1);
  assert.equal(row[0], false);
  assert.equal(g.sheets[POS_DEVICES].checkboxes['2,1'], true);
  assert.equal(row[1], asked.check);
  assert.equal(row[2], '櫃台平板');
  assert.equal(row[3], '收銀', '新裝置預設是收銀');
  assert.equal(row[4], '');
  assert.match(row[5], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, '申請時間照試算表的時區寫，給人看的');
  assert.equal(row[8], '');
  assert.match(row[10], /^[0-9a-f]{64}$/);
  assert.match(row[11], /^\d{13}$/);
  assert.ok(JSON.stringify(g.sheets[POS_DEVICES].cells).indexOf(D1.secret) < 0, '試算表裡沒有裝置密碼');
  for (const cell of row.slice(1)) assert.equal(typeof cell, 'string');

  // 還沒打勾：什麼都拿不到，也寫不進去。
  assert.deepEqual(sync(g, D1, { docs: [product(1)] }), { ok: false, error: 'pending' });
  assert.equal(g.sheets.log.cells.length, 1);

  tick(g, D1);
  const ok = hello(g, D1);
  assert.deepEqual(ok.device, { no: 1, code: 'A' });
  assert.equal(ok.rev, 0);
  assert.equal(row[4], 'A');
  assert.equal(row[8], '1');
  assert.match(row[6], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.match(row[7], /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(row[0], true);
  assert.deepEqual(admitted(g, D2).device, { no: 2, code: 'B' });
  assert.deepEqual(hello(g, D1).device, { no: 1, code: 'A' }, '同一台再問，代號不變');

  const pushed = sync(g, D1, { docs: [product(1), product(2), { k: 'product', i: 'gone', a: 5000, d: 1, s: '已刪除' }] });
  assert.equal(pushed.ok, true);
  assert.equal(pushed.rev, 3);
  assert.equal(g.sheets.log.cells.length, 4);
  for (const line of g.sheets.log.cells) for (const cell of line) assert.equal(typeof cell, 'string');
  assert.equal(g.sheets.log.cells[1][2], 'A');
  assert.equal(g.sheets.log.cells[3][6], '1');

  const pulled = sync(g, D2);
  assert.equal(pulled.more, false);
  assert.deepEqual(pulled.docs.map((d) => [d.r, d.dev, d.k, d.i, d.a, d.d]), [[1, 'A', 'product', 'p1', 1001, undefined], [2, 'A', 'product', 'p2', 1002, undefined], [3, 'A', 'product', 'gone', 5000, 1]]);
  assert.deepEqual(pulled.docs[0].v, product(1).v);
  assert.deepEqual(sync(g, D2, { since: 3 }).docs, []);
  assert.equal(g.lock.held, 0);
});

test('裝置名稱：擁有人直接改那一格，裝置下次同步就拿到；小程式只讀不寫，裝置自己送「改名」會被拒絕', () => {
  const g = ready();
  join(g, Object.assign({ name: '櫃台平板' }, D1));
  tick(g, D1);
  assert.equal(hello(g, D1).name, '櫃台平板');
  admitted(g, Object.assign({ name: '我的手機' }, D2));
  const row = rowOf(g, D1);
  assert.equal(sync(g, D1).name, '櫃台平板');
  assert.equal(sync(g, D2).name, '我的手機');

  // 擁有人直接在試算表改那一格（打什麼就是什麼，頭尾可能有空白）。
  row[2] = '  門口那台 ';
  assert.equal(sync(g, D1).name, '門口那台');
  assert.equal(hello(g, D1).name, '門口那台');
  assert.equal(row[2], '  門口那台 ', '小程式只是讀，不會回頭改擁有人打的字');
  assert.equal(sync(g, D2).name, '我的手機', '別台不受影響');
  row[2] = '';
  assert.equal(sync(g, D1).name, '裝置');

  // 裝置自己不能改：沒有這個動作，試算表一格都不動。
  row[2] = '門口那台';
  const before = JSON.stringify(g.sheets[POS_DEVICES].cells);
  assert.deepEqual(ask(g, { op: 'rename', device: D1, name: '自己改' }), { ok: false, error: 'request' });
  assert.equal(JSON.stringify(g.sheets[POS_DEVICES].cells), before);
  assert.equal(g.sheets.log.cells.length, 1);
  assert.equal(g.lock.held, 0);
});

test('把勾拿掉＝取消那一台；打回去就恢復。刪掉那一列＝移除，那台要重新申請', () => {
  const g = ready();
  admitted(g, D1);
  admitted(g, D2);
  tick(g, D1, false);
  assert.deepEqual(sync(g, D1, { docs: [product(1)] }), { ok: false, error: 'revoked' });
  assert.equal(hello(g, D1).state, 'revoked');
  assert.equal(sync(g, D2).ok, true, '其他台不受影響');
  tick(g, D1);
  assert.equal(sync(g, D1, { docs: [product(1)] }).ok, true);
  // 擁有人把 D1 那一列刪掉。
  const cells = g.sheets[POS_DEVICES].cells;
  cells.splice(cells.indexOf(rowOf(g, D1)), 1);
  assert.deepEqual(sync(g, D1), { ok: false, error: 'device' });
  assert.deepEqual(hello(g, D1), { ok: false, error: 'device' });
  assert.equal(join(g, D1).state, 'pending');
  tick(g, D1);
  assert.deepEqual(hello(g, D1).device, { no: 3, code: 'C' }, '用過的編號不重發');
});

test('等待超過 7 天的申請：下一筆新申請進來時，那一列會從分頁刪掉', () => {
  const g = ready();
  join(g, D1);
  rowOf(g, D1)[11] = String(Date.now() - 8 * 24 * 60 * 60 * 1000);
  join(g, D2);
  assert.equal(rowOf(g, D1), undefined);
  assert.ok(rowOf(g, D2));
  assert.equal(g.sheets[POS_DEVICES].cells.length, 2);
  assert.equal(g.sheets[POS_DEVICES].checkboxes['2,1'], true);
});

test('資料超過分頁原本的 1000 列：自動加列，繼續收、繼續給', () => {
  const g = ready();
  admitted(g, D1);
  let n = 0;
  for (let batch = 0; batch < 12; batch++) {
    const docs = [];
    for (let i = 0; i < 100; i++) docs.push(product(++n));
    const res = sync(g, D1, { docs: docs, since: n, limit: 1 });
    assert.equal(res.ok, true, '第 ' + (batch + 1) + ' 批：' + JSON.stringify(res).slice(0, 80));
  }
  assert.equal(g.sheets.log.cells.length, 1201);
  assert.ok(g.sheets.log.maxRows >= 1201);
  let since = 0;
  let got = 0;
  for (;;) {
    const res = sync(g, D1, { since: since });
    got += res.docs.length;
    if (res.docs.length > 0) since = res.docs[res.docs.length - 1].r;
    if (!res.more) break;
  }
  assert.equal(got, 1200);
  assert.equal(since, 1200);
});

test('裝置超過分頁原本的列數也沒問題', () => {
  const g = ready();
  g.sheets[POS_DEVICES].maxRows = 3;   // 標題列＋2 台就滿了
  for (let i = 1; i <= 5; i++) {
    const d = { id: 'device-0000000' + i, secret: String(i).repeat(43) };
    assert.equal(admitted(g, d).device.no, i);
  }
  assert.equal(g.sheets[POS_DEVICES].cells.length, 6);
});

test('別的請求正在處理（拿不到鎖）：回 busy，不動資料', () => {
  const g = ready();
  admitted(g, D1);
  g.lock.busy = true;
  assert.deepEqual(sync(g, D1, { docs: [product(1)] }), { ok: false, error: 'busy' });
  assert.equal(g.sheets.log.cells.length, 1);
});

test('同一支小程式、同一組連結碼服務兩套 App：寄賣進銷存的資料與裝置寫在自己的分頁，各自核准、編號各自算', () => {
  const g = ready();
  admitted(g, D1);
  sync(g, D1, { docs: [product(1)] });
  const stock = { app: 'stock' };
  assert.equal(join(g, D2, stock).state, 'pending');
  assert.equal(rowOf(g, D2), undefined, 'POS 的裝置分頁沒有它');
  tick(g, D2, true, STOCK_DEVICES);
  const ok = hello(g, D2, stock);
  assert.deepEqual(ok.device, { no: 1, code: 'A' });
  assert.equal(ok.rev, 0);
  // 在寄賣進銷存核准，不等於在 POS 核准。
  assert.deepEqual(sync(g, D2), { ok: false, error: 'device' });
  const item = { k: 'item', i: 'i1', a: 5, s: '品項一', v: { id: 'i1', name: '品項一', price: 100 } };
  const pushed = sync(g, D2, { app: 'stock', docs: [item] });
  assert.equal(pushed.ok, true);
  assert.deepEqual(pushed.docs.map((d) => [d.r, d.k, d.i]), [[1, 'item', 'i1']]);
  assert.equal(g.sheets['stock-log'].cells.length, 2);
  assert.equal(g.sheets[STOCK_DEVICES].cells.length, 2);
  assert.equal(g.sheets.log.cells.length, 2, 'POS 的分頁不受影響');
  assert.equal(g.sheets[POS_DEVICES].cells.length, 2);
  // POS 的資料不能傳到寄賣進銷存那邊，反過來也不行；不認得的 App 一律拒絕
  assert.deepEqual(sync(g, D2, { app: 'stock', docs: [product(2)] }), { ok: false, error: 'request' });
  assert.deepEqual(sync(g, D1, { docs: [item] }), { ok: false, error: 'request' });
  assert.deepEqual(join(g, D1, { app: 'other' }), { ok: false, error: 'request' });
  assert.deepEqual(hello(g, D1, { app: 'pos' }).device, { no: 1, code: 'A' });
});

test('doGet：用瀏覽器直接開網址只看到一句話，沒有任何資料或連結碼', () => {
  const g = ready();
  const out = g.api.doGet();
  assert.equal(out.mime, 'TEXT');
  assert.equal(out.text.indexOf(g.props.KEY), -1);
  assert.match(out.text, /運作中/);
});

test('選單：開啟試算表時加上「POS 共用」，四個項目加「商品表」「封存舊交易」兩個子選單', () => {
  const g = ready();
  g.api.onOpen();
  assert.equal(g.ui.menus.length, 1);
  assert.equal(g.ui.menus[0].name, 'POS 共用');
  assert.deepEqual(g.ui.menus[0].items, [
    ['顯示連結碼', 'showLink'],
    ['裝置清單（核准新裝置）', 'showDevices'],
    ['更換部署網址', 'changeUrl'],
    ['換一組連結碼', 'resetKey'],
    ['商品表', [['重新整理（各台改的帶回來）', 'productsRefresh'], ['把修改送到各台', 'productsSend'], ['新增公司', 'productsAddVendor']]],
    ['封存舊交易', [['先試算（不會動到資料）', 'archiveTry'], ['開始封存', 'archiveGo']]]
  ]);
});

test('裝置清單：跳到 POS 的裝置分頁，並提醒怎麼核准', () => {
  const g = ready();
  g.api.showDevices();
  assert.equal(g.book.active, g.sheets[POS_DEVICES]);
  assert.equal(g.ui.toasts.length, 2);
  assert.match(g.ui.toasts[1], /核對碼[\s\S]*打勾/);
});

test('顯示連結碼：第一次要貼上部署網址（會記住），之後直接顯示；說明寫的是「只能申請」，不再說它等於鑰匙', () => {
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
  const html = g.ui.dialogs[0].html;
  const code = 'POS1.AKfycbTESTtestTESTtestTESTtest_-1234567890.' + g.props.KEY;
  assert.ok(html.indexOf(code) >= 0);
  assert.ok(html.indexOf('https://jadequarry.github.io/pos/#link=' + code) >= 0);
  // 同一個視窗裡也有寄賣進銷存的連結碼（開頭不同，App 才不會連錯）
  const stockCode = 'STK1.AKfycbTESTtestTESTtestTESTtest_-1234567890.' + g.props.KEY;
  assert.ok(html.indexOf(stockCode) >= 0);
  assert.ok(html.indexOf('https://jadequarry.github.io/stock/#link=' + stockCode) >= 0);
  assert.equal(html.indexOf('等於鑰匙'), -1);
  assert.match(html, /只能用來申請/);
  assert.match(html, /打勾/);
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

test('換一組連結碼：確認後換新的，舊的不能再申請；已核准的裝置照常同步；取消就不變', () => {
  const g = loadScript({ answers: [false, true] });
  g.api.setup();
  const old = g.props.KEY;
  admitted(g, D1);
  g.api.resetKey();
  assert.equal(g.props.KEY, old);
  g.api.resetKey();
  assert.notEqual(g.props.KEY, old);
  assert.match(g.props.KEY, /^[0-9a-f]{40}$/);
  assert.match(g.ui.alerts.join('\n'), /已經核准的裝置不受影響/);
  assert.equal(sync(g, D1, { docs: [product(1)] }).ok, true);
  assert.deepEqual(join(g, D2, { invite: old }), { ok: false, error: 'invite' });
  assert.equal(join(g, D2).state, 'pending');
  assert.deepEqual(ask(g, { op: 'invite', device: D1 }), { ok: true, invite: g.props.KEY });
});

test('小程式只要求「這一份試算表」的權限：不用雲端硬碟、信件、對外連線、ScriptApp 這些服務，也不含任何連結碼', () => {
  assert.match(source, /@OnlyCurrentDoc/);
  for (const name of ['DriveApp', 'GmailApp', 'MailApp', 'UrlFetchApp', 'ScriptApp', 'CalendarApp', 'DocumentApp', 'Session.']) {
    assert.equal(source.indexOf(name), -1, '不應該用到 ' + name);
  }
  assert.equal(/['"][0-9a-f]{40}['"]/.test(source), false);
  assert.equal(/AKfycb/.test(source), false);
});
