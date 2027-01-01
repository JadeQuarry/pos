// 問題紀錄（Google 這一邊）：線上出錯時，小程式把時間與原因寫進試算表的「問題紀錄」分頁；
// 「商品」分頁沒跟上時標籤變紅、提示裡寫提醒，跟上之後變回來並寫上「上次自動跟上」的時間與結果。
// 用的是假的 Google 環境（tests/gas-fake.mjs）；真的 Google 要部署後才試得到。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const D2 = { id: 'device-bbbbbbbb', secret: 'b'.repeat(43) };
const LOGTAB = '問題紀錄';
const HEAD = ['時間', '哪一套', '哪裡出問題', '原因', '次數', '最近一次'];
const SHEET = '商品';
const COL = { price: 3, id: 7 };
const FLAG = 'FOLLOW_pos';
const RED = '#d93025';
const TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const FAKE = '測試故意讓這一步失敗';

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const CUP = { id: 'c', barcode: '4710000000003', name: '隨行杯', category: '', price: 0, createdAt: 3, updatedAt: 100 };
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name + ' $' + p.price });
const saleDoc = (id, at) => ({ k: 'sale', i: id, a: at, s: id + ' $350', v: { id: id, no: id, time: at, day: '2026-01-01', total: 350, subtotal: 350, discount: 0, payMethod: '現金', paid: 350, change: 0,
  voided: false, voidedAt: null, items: [{ productId: 'a', barcode: '', name: '帆布提袋', category: '', price: 350, qty: 1, subtotal: 350, discount: 0, gift: 0 }] } });
const later = (p, patch, at) => Object.assign({}, p, patch, { updatedAt: at || 200 });
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const sync = (g, extra) => ask(g, Object.assign({ op: 'sync', device: D1, since: 0 }, extra || {}));
const push = (g, docs) => sync(g, { docs: docs, limit: 1 });

// 這個時區在這一刻的當地時間（測試自己算，和小程式無關）。
function local(ms, zone) {
  const parts = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: zone || 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).forEach((part) => { parts[part.type] = part.value; });
  return parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second;
}
// 設定好、有一台已核准的裝置；log 裡有兩個商品。
function ready(options) {
  const g = loadScript(options);
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  assert.equal(push(g, [productDoc(TOTE), productDoc(CUP)]).ok, true);
  return g;
}
// 「商品」分頁畫好了（先按一次重新整理）。
function drawn(options) {
  const g = ready(options);
  g.api.productsRefresh();
  return g;
}
const problems = (g) => (g.sheets[LOGTAB] ? g.sheets[LOGTAB].cells.slice(1) : []);
const rowOf = (g, id) => g.sheets[SHEET].cells.find((r, n) => n > 0 && r && r[COL.id] === id);
const noteOf = (g) => g.sheets[SHEET].notes['1,1'];
const lastLine = (g) => noteOf(g).split('\n').pop();
// 最後一次寫進這個格子的格式。
function formatOf(sheet, row, col) {
  for (let n = sheet.formats.length - 1; n >= 0; n--) {
    const f = sheet.formats[n];
    if (row >= f.row && row < f.row + f.rows && col >= f.col && col < f.col + f.cols) return f.format;
  }
  return null;
}

// ---------- 同步請求處理失敗 ----------

test('同步處理時出錯：裝置照樣收到「雲端出錯了」；試算表多一個「問題紀錄」分頁，寫了時間、哪一套、哪裡、原因', () => {
  const g = ready();
  assert.equal(g.sheets[LOGTAB], undefined, '平常沒有這個分頁');
  const sheets = Object.keys(g.sheets).length;
  g.failAt('setValues:log', 1);
  const before = local(Date.now());
  const out = g.post({ v: 2, op: 'sync', device: D1, since: 0, limit: 1, docs: [saleDoc('s1', 5000)] });
  const after = local(Date.now());
  assert.deepEqual(out, { mime: 'JSON', json: { ok: false, error: 'server' } });
  assert.equal(g.lock.held, 0, '鎖放開了');
  const tab = g.sheets[LOGTAB];
  assert.ok(tab, '出問題時才建立');
  assert.equal(Object.keys(g.sheets).length, sheets + 1);
  assert.equal(Object.keys(g.sheets).pop(), LOGTAB, '放在最後面');
  assert.deepEqual(tab.cells[0], HEAD);
  assert.equal(tab.frozen, 1);
  assert.equal(tab.maxCols, HEAD.length, '多的欄刪掉了');
  assert.equal(problems(g).length, 1);
  const row = problems(g)[0];
  assert.match(row[0], TIME);
  assert.ok([before, after].indexOf(row[0]) >= 0, row[0] + ' 應該是 ' + before + ' 或 ' + after);
  assert.equal(row[1], 'POS 收銀');
  assert.equal(row[2], '同步');
  // 出錯的位置最多寫 5 層；假的 Google 環境自己佔了兩層，所以這裡看得到的最外面一層是 handleRequest。
  assert.match(row[3], new RegExp('^Error: ' + FAKE + '：setValues:log（.*append:\\d+ ← .*handleRequest:\\d+）$'));
  assert.equal(row[4], '1');
  assert.equal(row[5], row[0]);
  // 每一格都是純文字（原因如果是 = 開頭，才不會被當成公式）。
  for (let col = 1; col <= HEAD.length; col++) assert.equal(formatOf(tab, 2, col), '@', '第 ' + col + ' 欄');
  for (let col = 1; col <= HEAD.length; col++) assert.equal(formatOf(tab, 1, col), '@', '標題列第 ' + col + ' 欄');
  assert.equal(formatOf(tab, 900, 4), '@', '整頁都先設成純文字');
});

test('寫進去的原因不含裝置密碼、連結碼、裝置送來的內容', () => {
  const g = ready();
  const key = g.props.KEY;
  g.failAt('setValues:log', 1, '壞了：' + key + '｜' + D1.secret);
  assert.equal(push(g, [saleDoc('秘密的交易', 5000)]).error, 'server');
  const text = JSON.stringify(g.sheets[LOGTAB].cells);
  assert.equal(text.indexOf(key), -1, '連結碼');
  assert.equal(text.indexOf(D1.secret), -1, '裝置密碼');
  assert.equal(text.indexOf('秘密的交易'), -1, '裝置送來的內容');
  assert.match(problems(g)[0][3], /^Error: 壞了：〔已遮住〕｜〔已遮住〕/);
});

test('申請連結時出錯：申請用的連結碼也遮住', () => {
  const g = ready();
  const key = g.props.KEY;
  g.failAt('setValues:裝置-POS', 1, '寫不進去 ' + key + ' ' + D2.secret);
  assert.equal(ask(g, { op: 'join', invite: key, device: D2, name: '平板' }).error, 'server');
  const text = JSON.stringify(g.sheets[LOGTAB].cells);
  assert.equal(text.indexOf(key), -1);
  assert.equal(text.indexOf(D2.secret), -1);
});

test('申請用的連結碼打錯、舊版請求帶的鑰匙：出現在錯誤訊息裡也遮住（和這裡存的連結碼不一樣的字也要遮）', () => {
  const g = ready();
  const typed = 'x'.repeat(40);
  g.failAt('getProperty:KEY', 1, '讀不到，沒辦法比對 ' + typed);
  assert.equal(ask(g, { op: 'join', invite: typed, device: D2, name: '平板' }).error, 'server');
  assert.equal(JSON.stringify(g.sheets[LOGTAB].cells).indexOf(typed), -1);
  const old = 'y'.repeat(40);
  g.failAt('getProperty:KEY', 1, '讀不到 ' + old);
  assert.equal(g.post({ v: 1, key: old, op: 'hello', device: { id: D1.id } }).json.error, 'server');
  assert.equal(JSON.stringify(g.sheets[LOGTAB].cells).indexOf(old), -1);
  assert.equal(problems(g).length, 2);
});

test('原因一樣、但是不同一套 App 或不同地方出的問題：各記各的，不併成一列', () => {
  const g = drawn();
  assert.equal(ask(g, { op: 'join', app: 'stock', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  g.sheets['裝置-寄賣'].cells.find((r, n) => n > 0 && r[8] === D1.id)[0] = true;
  const item = { k: 'item', i: 'i1', a: 100, s: '品項', v: { id: 'i1', name: '品項', createdAt: 1, updatedAt: 100 } };
  // 三次都丟同一個字串（沒有出錯位置，所以寫進去的原因一模一樣）。
  g.failAt('setValues:stock-log', 1, { raw: '一樣的原因' });
  assert.equal(ask(g, { op: 'sync', app: 'stock', device: D1, since: 0, docs: [item] }).error, 'server');
  g.failAt('setValues:log', 1, { raw: '一樣的原因' });
  assert.equal(push(g, [saleDoc('s1', 5000)]).error, 'server');
  g.failAt('setValues:' + SHEET, 1, { raw: '一樣的原因' });
  assert.equal(push(g, [productDoc(later(TOTE, { price: 400 }))]).ok, true);
  assert.deepEqual(problems(g).map((r) => r.slice(1, 5)), [
    ['寄賣進銷存', '同步', '一樣的原因', '1'],
    ['POS 收銀', '同步', '一樣的原因', '1'],                  // 和上一列只差「哪一套」
    ['POS 收銀', '商品表自動跟上', '一樣的原因', '1']        // 和上一列只差「哪裡出問題」
  ]);
});

test('分頁的格式被清掉、空白的列被刪掉之後：再寫進去的格子還是純文字', () => {
  const g = ready();
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  const tab = g.sheets[LOGTAB];
  tab.formats.length = 0;                 // 擁有人按了「清除格式」
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);         // 同樣的問題：改次數與最近一次
  assert.equal(problems(g)[0][4], '2');
  assert.equal(formatOf(tab, 2, 5), '@');
  assert.equal(formatOf(tab, 2, 6), '@');
  tab.formats.length = 0;
  g.failAt('setValues:log', 1, '另一種錯');
  push(g, [saleDoc('s1', 5000)]);         // 新的一列
  for (let col = 1; col <= HEAD.length; col++) assert.equal(formatOf(tab, 3, col), '@', '第 ' + col + ' 欄');
});

test('原因的第一個字是 =、+、-、@：前面補一個空白，才不會被試算表當成公式（純文字格式擋不住）；同樣的問題照樣併成一列', () => {
  const g = ready();
  const tab = () => g.sheets[LOGTAB];
  ['=HYPERLINK("http://example.invalid","點我")', '+1 加購', '-5', '@某人'].forEach((thrown, n) => {
    g.failAt('setValues:log', 1, { raw: thrown });
    assert.equal(push(g, [saleDoc('s1', 5000)]).error, 'server');
    assert.equal(problems(g).length, n + 1);
    assert.equal(problems(g)[n][3], ' ' + thrown, '寫進去的是原本的字，前面多一個空白');
    assert.equal(tab().getRange(n + 2, 4).getFormula(), '', '不是公式');
  });
  assert.deepEqual(tab().formulas, {}, '整個分頁沒有任何一格變成公式');
  // 同一個問題再來一次：認得是同一列。
  g.failAt('setValues:log', 1, { raw: '@某人' });
  push(g, [saleDoc('s1', 5000)]);
  assert.equal(problems(g).length, 4);
  assert.equal(problems(g)[3][4], '2');
});

test('同樣的問題連續發生：只記一列，次數加一、「最近一次」更新；不一樣的問題才另起一列', () => {
  const g = ready();
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  const first = problems(g)[0][0];
  g.clock.skew = 75 * 1000;
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  g.clock.skew = 150 * 1000;
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  assert.equal(problems(g).length, 1);
  assert.equal(problems(g)[0][0], first, '第一次的時間不變');
  assert.equal(problems(g)[0][4], '3');
  assert.notEqual(problems(g)[0][5], first, '最近一次往後了');
  assert.match(problems(g)[0][5], TIME);
  assert.equal(formatOf(g.sheets[LOGTAB], 2, 5), '@');
  // 換一個原因：新的一列，次數從 1 算。
  g.failAt('setValues:log', 1, '另一種錯');
  push(g, [saleDoc('s1', 5000)]);
  assert.equal(problems(g).length, 2);
  assert.equal(problems(g)[1][4], '1');
  // 再回到前一個原因：和「最後一列」不一樣，所以也另起一列（只比最後一列，不往上找）。
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  assert.equal(problems(g).length, 3);
});

test('最多留最近 200 列，舊的先刪', () => {
  const g = ready();
  g.failAt('setValues:log', 1, '第 0 種');
  push(g, [saleDoc('s1', 5000)]);
  for (let n = 1; n <= 200; n++) {
    g.failAt('setValues:log', 1, '第 ' + n + ' 種');
    push(g, [saleDoc('s1', 5000)]);
  }
  const rows = problems(g);
  assert.equal(rows.length, 200);
  assert.match(rows[0][3], /^Error: 第 1 種/, '最舊的（第 0 種）刪掉了');
  assert.match(rows[199][3], /^Error: 第 200 種/);
  assert.deepEqual(g.sheets[LOGTAB].cells[0], HEAD, '標題列還在');
});

test('寄賣進銷存那一套出錯：「哪一套」寫寄賣進銷存', () => {
  const g = ready();
  assert.equal(ask(g, { op: 'join', app: 'stock', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  g.sheets['裝置-寄賣'].cells.find((r, n) => n > 0 && r[8] === D1.id)[0] = true;
  g.failAt('setValues:stock-log', 1);
  const item = { k: 'item', i: 'i1', a: 100, s: '品項', v: { id: 'i1', name: '品項', createdAt: 1, updatedAt: 100 } };
  assert.equal(ask(g, { op: 'sync', app: 'stock', device: D1, since: 0, docs: [item] }).error, 'server');
  assert.deepEqual(problems(g)[0].slice(1, 3), ['寄賣進銷存', '同步']);
});

test('不算問題的不記：連結碼不對、裝置沒核准、內容不是 JSON、雲端正在忙', () => {
  const g = ready();
  assert.equal(ask(g, { op: 'join', invite: 'wrong', device: D2, name: '平板' }).error, 'invite');
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D2, name: '平板' }).ok, true);
  assert.equal(ask(g, { op: 'sync', device: D2, since: 0 }).error, 'pending');
  assert.equal(g.post('這不是 JSON').json.error, 'request');
  g.lock.busy = true;
  assert.equal(sync(g, {}).error, 'busy');
  g.lock.busy = false;
  assert.equal(sync(g, { limit: 1 }).ok, true);
  assert.equal(g.sheets[LOGTAB], undefined);
});

test('已經有一個叫「問題紀錄」、但不是這裡建立的分頁（標題列不一樣）：不寫進去，裝置照樣收到回應', () => {
  const g = ready();
  const mine = g.book.insertSheet(LOGTAB);
  mine.getRange(1, 1, 1, 2).setValues([['我自己的筆記', '不要動']]);
  const before = JSON.stringify(mine.cells);
  g.failAt('setValues:log', 1);
  assert.equal(push(g, [saleDoc('s1', 5000)]).error, 'server');
  assert.equal(JSON.stringify(g.sheets[LOGTAB].cells), before);
  assert.ok(g.ui.errors.some((line) => line.indexOf('「問題紀錄」分頁不是這支小程式建立的樣子') >= 0));
});

test('擁有人把「問題紀錄」整頁清空（連標題列）：下一次出問題會把標題列補回去再寫；只清掉舊的列也照常', () => {
  const g = ready();
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  g.sheets[LOGTAB].cells.length = 0;                      // 整頁清空
  g.failAt('setValues:log', 1);
  assert.equal(push(g, [saleDoc('s1', 5000)]).error, 'server');
  assert.deepEqual(g.sheets[LOGTAB].cells[0], HEAD);
  assert.equal(problems(g).length, 1);
  assert.equal(problems(g)[0][4], '1');
  g.sheets[LOGTAB].cells.length = 1;                      // 只留標題列
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  assert.equal(problems(g).length, 1);
  assert.equal(problems(g)[0][4], '1', '前一列已經不在，所以從 1 算');
});

test('問題紀錄自己寫不進去（建立分頁失敗、寫入失敗）：不影響回給裝置的內容，鎖有放開', () => {
  const g = ready();
  g.failAt('setValues:log', 1);
  g.failAt('insertSheet', 1);
  assert.deepEqual(g.post({ v: 2, op: 'sync', device: D1, since: 0, limit: 1, docs: [saleDoc('s1', 5000)] }), { mime: 'JSON', json: { ok: false, error: 'server' } });
  assert.equal(g.lock.held, 0);
  assert.equal(g.sheets[LOGTAB], undefined);
  assert.ok(g.ui.errors.some((line) => line.indexOf('問題紀錄寫不進去：') === 0));
  // 分頁已經有了、寫入那一下失敗：一樣。
  g.failAt('setValues:log', 1);
  push(g, [saleDoc('s1', 5000)]);
  assert.equal(problems(g).length, 1);
  g.failAt('setValues:log', 1, '另一種錯');
  g.failAt('setValues:' + LOGTAB, 1);
  assert.equal(push(g, [saleDoc('s1', 5000)]).error, 'server');
  assert.equal(problems(g).length, 1);
  assert.equal(g.lock.held, 0);
  // 之後恢復正常。
  assert.equal(push(g, [saleDoc('s1', 5000)]).ok, true);
});

test('指令碼屬性讀不到（例如當天的用量用完了）造成同步失敗：照樣記得下來', () => {
  const g = ready();
  // 第 1 次讀連結碼失敗 → 同步處理失敗；記問題時再讀一次（要遮住用）又失敗 → 還是要記。
  g.failAt('getProperty:KEY', 1, 'Service invoked too many times for one day: properties');
  const out = sync(g, { limit: 1 });
  assert.equal(out.error, 'server');
  assert.equal(problems(g).length, 1);
  assert.match(problems(g)[0][3], /^Error: Service invoked too many times for one day: properties/);
  // 一次同步自己會讀幾次連結碼：數出來，讓「記問題時為了遮住而讀的那一次」失敗。
  g.propOps.length = 0;
  assert.equal(push(g, [saleDoc('s0', 4000)]).ok, true);
  const reads = g.propOps.filter((op) => op === 'get:KEY').length;
  g.failAt('getProperty:KEY', reads + 1, '這一次也讀不到');
  g.failAt('setValues:log', 1);
  assert.equal(push(g, [saleDoc('s1', 5000)]).error, 'server');
  assert.equal(problems(g).length, 2, '連結碼讀不到，問題還是記得下來');
  assert.match(problems(g)[1][3], /^Error: 測試故意讓這一步失敗：setValues:log/);
});

test('照試算表設定的時區寫時間', () => {
  const g = ready({ timeZone: 'America/New_York' });
  g.failAt('setValues:log', 1);
  const before = local(Date.now(), 'America/New_York');
  push(g, [saleDoc('s1', 5000)]);
  const after = local(Date.now(), 'America/New_York');
  assert.ok([before, after].indexOf(problems(g)[0][0]) >= 0);
});

test('平常的同步（成功的）不會碰「問題紀錄」，也不多讀指令碼屬性', () => {
  const g = drawn();
  g.propOps.length = 0;
  assert.equal(sync(g, { limit: 1 }).ok, true);
  const polls = g.propOps.length;
  assert.equal(push(g, [saleDoc('s1', 5000)]).ok, true);
  assert.equal(g.sheets[LOGTAB], undefined);
  g.propOps.length = 0;
  assert.equal(sync(g, { limit: 1 }).ok, true);
  assert.equal(g.propOps.length, polls, '一般同步讀屬性的次數和以前一樣');
});

// ---------- 商品表沒跟上 ----------

test('商品表自動跟上出錯：同步照常成功；「問題紀錄」記一列、「商品」分頁的標籤變紅、提示最後多一行提醒', () => {
  const g = drawn();
  assert.equal(g.sheets[SHEET].tabColor, null);
  g.failAt('setValues:' + SHEET, 1);
  const before = local(Date.now());
  assert.equal(push(g, [productDoc(later(TOTE, { price: 400 }))]).ok, true);
  const after = local(Date.now());
  assert.equal(rowOf(g, 'a')[COL.price], 350, '這一次沒跟上');
  assert.equal(g.props[FLAG], '1');
  assert.equal(problems(g).length, 1);
  assert.deepEqual(problems(g)[0].slice(1, 3), ['POS 收銀', '商品表自動跟上']);
  assert.match(problems(g)[0][3], new RegExp('^Error: ' + FAKE + '：setValues:商品（.*followProducts_:\\d+.*）$'));
  assert.equal(g.sheets[SHEET].tabColor, RED);
  const line = lastLine(g);
  assert.ok([before, after].some((time) => line === '⚠ ' + time + ' 各台的修改沒有帶上來，這一頁可能不是最新的。請按「POS 共用 → 商品表 → 重新整理」；原因記在「問題紀錄」分頁。'), line);
  assert.ok(noteOf(g).indexOf('在這一頁改商品：') === 0, '原本的說明還在前面');
});

test('之後補做成功：標籤變回原來的顏色，提示最後一行換成「上次自動跟上：時間（改了什麼）」', () => {
  const g = drawn();
  g.failAt('setValues:' + SHEET, 1);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(g.sheets[SHEET].tabColor, RED);
  const before = local(Date.now());
  assert.equal(push(g, [saleDoc('s2', 6000)]).ok, true);       // 下一次有資料送來：補做
  const after = local(Date.now());
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(g.props[FLAG], undefined);
  assert.equal(g.sheets[SHEET].tabColor, null);
  assert.ok([before, after].some((time) => lastLine(g) === '上次自動跟上：' + time + '（改 1 列）'), lastLine(g));
  assert.equal(noteOf(g).indexOf('⚠'), -1, '提醒拿掉了');
  assert.equal(problems(g).length, 1, '問題紀錄留著，不會自己消失');
});

test('平常跟上（沒出過錯）：提示最後一行寫上次自動跟上的時間與結果；沒有「問題紀錄」分頁', () => {
  const g = drawn();
  assert.equal(noteOf(g).indexOf('上次自動跟上'), -1);
  const before = local(Date.now());
  assert.equal(push(g, [productDoc(later(TOTE, { price: 400 })), productDoc({ id: 'n', barcode: '', name: '新商品', category: '', price: 5, createdAt: 9, updatedAt: 300 })]).ok, true);
  const after = local(Date.now());
  assert.ok([before, after].some((time) => lastLine(g) === '上次自動跟上：' + time + '（改 1 列、加 1 列）'), lastLine(g));
  assert.equal(g.sheets[SHEET].tabColor, null);
  assert.equal(g.sheets[LOGTAB], undefined);
  assert.equal(noteOf(g).split('上次自動跟上：').length, 2, '只有一行，不會越疊越多');
  // 再跟一次：換成新的那一行。
  g.clock.skew = 90 * 1000;
  push(g, [productDoc(later(CUP, { price: 10 }, 400))]);
  assert.equal(noteOf(g).split('上次自動跟上：').length, 2);
  assert.match(lastLine(g), /^上次自動跟上：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}（改 1 列）$/);
});

test('沒有東西要改的跟上（例如只送來一筆交易、或表本來就是最新的）：不碰提示也不碰標籤', () => {
  const g = drawn();
  const calls = JSON.stringify(g.sheets[SHEET].calls);
  const note = noteOf(g);
  // 送來的商品和表上一樣（改的是表上看不到的欄位）。
  assert.equal(push(g, [productDoc(later(TOTE, {}, 300))]).ok, true);
  assert.equal(noteOf(g), note);
  assert.equal(g.sheets[SHEET].calls.setNote, JSON.parse(calls).setNote);
  assert.equal(g.sheets[SHEET].calls.setTabColor, JSON.parse(calls).setTabColor);
});

test('出錯之後表其實已經是最新的（例如擁有人自己改好了）：下一次跟上發現沒有要改的，也會把紅色標籤與提醒拿掉', () => {
  const g = drawn();
  g.failAt('setValues:' + SHEET, 1);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(g.sheets[SHEET].tabColor, RED);
  // 擁有人自己把那一格改成新的牌價，「原本的內容」也對上了。
  const row = rowOf(g, 'a');
  row[COL.price] = 400;
  row[8] = JSON.stringify(Object.assign(JSON.parse(row[8]), { p: 400 }));
  // 又有裝置送來商品的修改（改的是表上看不到的欄位）：這一次沒有東西要改。
  assert.equal(push(g, [productDoc(later(CUP, {}, 300))]).ok, true);
  assert.equal(g.props[FLAG], undefined);
  assert.equal(g.sheets[SHEET].tabColor, null);
  assert.match(lastLine(g), /^上次自動跟上：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}（沒有要改的）$/);
});

test('出錯之後擁有人自己把標籤顏色拿掉、表也改好了：補做時沒有要改的，還是會把提醒那一行換掉', () => {
  const g = drawn();
  g.failAt('setValues:' + SHEET, 1);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(lastLine(g).indexOf('⚠'), 0);
  g.sheets[SHEET].setTabColor(null);
  const row = rowOf(g, 'a');
  row[COL.price] = 400;
  row[8] = JSON.stringify(Object.assign(JSON.parse(row[8]), { p: 400 }));
  assert.equal(push(g, [saleDoc('s2', 6000)]).ok, true);        // 補做：沒有東西要改
  assert.equal(g.props[FLAG], undefined);
  assert.equal(noteOf(g).indexOf('⚠'), -1);
  assert.match(lastLine(g), /^上次自動跟上：.*（沒有要改的）$/);
});

test('標籤被擁有人自己設成別的顏色：不是我們的紅色，跟上、重新整理都不去動它', () => {
  const g = drawn();
  g.sheets[SHEET].setTabColor('#00ff00');
  const calls = g.sheets[SHEET].calls.setTabColor;
  assert.equal(push(g, [productDoc(later(TOTE, {}, 300))]).ok, true);          // 沒有東西要改
  assert.equal(push(g, [productDoc(later(TOTE, { price: 400 }, 400))]).ok, true);   // 有東西要改
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(lastLine(g).indexOf('上次自動跟上：'), 0);
  g.api.productsRefresh();
  assert.equal(g.sheets[SHEET].tabColor, '#00ff00');
  assert.equal(g.sheets[SHEET].calls.setTabColor, calls, '一次都沒有改標籤的顏色');
});

test('紅色不分大小寫都認得（Google 回傳的顏色寫法可能和設進去的不一樣）', () => {
  const g = drawn();
  g.failAt('setValues:' + SHEET, 1);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  g.sheets[SHEET].tabColor = RED.toUpperCase();
  assert.equal(push(g, [saleDoc('s2', 6000)]).ok, true);
  assert.equal(g.sheets[SHEET].tabColor, null);
});

test('連續失敗 3 次先放棄：問題紀錄同一列次數是 3，標籤一直是紅的；按「重新整理」之後變回來、提醒拿掉', () => {
  const g = drawn();
  [productDoc(later(TOTE, { price: 400 })), saleDoc('s2', 6000), saleDoc('s3', 6100)].forEach((doc) => {
    g.failAt('setValues:' + SHEET, 1);
    assert.equal(push(g, [doc]).ok, true);
  });
  assert.equal(g.props[FLAG], undefined, '放棄了');
  assert.equal(problems(g).length, 1);
  assert.equal(problems(g)[0][4], '3');
  assert.equal(g.sheets[SHEET].tabColor, RED);
  assert.equal(lastLine(g).indexOf('⚠'), 0);
  g.api.productsRefresh();
  assert.equal(g.sheets[SHEET].tabColor, null);
  assert.equal(noteOf(g).indexOf('⚠'), -1);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
});

test('重新整理、送出之後重畫：「上次自動跟上」那一行留著', () => {
  const g = drawn();
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  const line = lastLine(g);
  assert.equal(line.indexOf('上次自動跟上：'), 0);
  g.api.productsRefresh();
  assert.equal(lastLine(g), line);
  assert.equal(noteOf(g).split('上次自動跟上：').length, 2);
  // 從表上送出一個修改（送出之後整張重畫）。
  rowOf(g, 'c')[COL.price] = 20;
  g.ui.answers.push(true);
  g.api.productsSend();
  assert.equal(g.ui.answers.length, 0);
  assert.equal(lastLine(g), line);
});

test('狀態寫不上去（寫提示失敗、改標籤顏色失敗）不算沒跟上：表有更新、沒有留下記號、不進問題紀錄', () => {
  const g = drawn();
  g.failAt('setNote:' + SHEET, 1);
  assert.equal(push(g, [productDoc(later(TOTE, { price: 400 }))]).ok, true);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(g.props[FLAG], undefined);
  assert.equal(g.sheets[LOGTAB], undefined);
  assert.equal(g.ui.errors.filter((line) => line.indexOf('「商品」分頁的狀態沒有寫上去：') === 0).length, 1);
  // 補做成功、要把紅色改回來的那一下失敗：一樣算有跟上。
  g.failAt('setValues:' + SHEET, 1);
  push(g, [productDoc(later(TOTE, { price: 500 }, 300))]);
  assert.equal(g.sheets[SHEET].tabColor, RED);
  g.failAt('setTabColor:' + SHEET, 1);
  assert.equal(push(g, [saleDoc('s2', 6000)]).ok, true);
  assert.equal(rowOf(g, 'a')[COL.price], 500);
  assert.equal(g.props[FLAG], undefined);
  assert.equal(g.ui.errors.filter((line) => line.indexOf('「商品」分頁的狀態沒有寫上去：') === 0).length, 2);
  assert.equal(problems(g).length, 1, '只有前面故意出錯的那一筆');
});

test('出錯時連狀態也寫不上去（寫提示失敗）：問題紀錄照樣有、記號照樣留、同步照常成功', () => {
  const g = drawn();
  g.failAt('setValues:' + SHEET, 1);
  g.failAt('setNote:' + SHEET, 1);
  assert.equal(push(g, [productDoc(later(TOTE, { price: 400 }))]).ok, true);
  assert.equal(g.props[FLAG], '1');
  assert.equal(problems(g).length, 1);
  assert.equal(g.lock.held, 0);
});
