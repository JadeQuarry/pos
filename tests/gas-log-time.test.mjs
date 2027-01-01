// log 的「時間」欄（資料送到 Google 的時間）：照試算表設定的時區，寫成「年-月-日 時:分:秒」。
// 這一欄是給人看的，小程式不會把它讀回來用；所以這裡只管寫進去的樣子，以及同步、封存、商品表都還是對的。
// 用的是假的 Google 環境（tests/gas-fake.mjs）；真的 Google 要部署後才試得到。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const DAY = 24 * 60 * 60 * 1000;
const SHAPE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const sync = (g, extra) => ask(g, Object.assign({ op: 'sync', device: D1, since: 0 }, extra || {}));

// 這個時區在這一刻的當地時間（和小程式無關，測試自己算）。
function local(ms, zone) {
  const parts = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).forEach((part) => { parts[part.type] = part.value; });
  return parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second;
}
// 執行 fn，回傳它執行的那一刻可能的寫法（秒數剛好跳一格時前後兩個都算對）。
function during(zone, fn) {
  const before = local(Date.now(), zone);
  fn();
  return [before, local(Date.now(), zone)];
}

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name + ' $' + p.price });

// 設定好、有一台已核准的裝置。
function ready(options, app) {
  const g = loadScript(options);
  g.api.setup();
  const body = { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' };
  if (app) body.app = app;
  assert.equal(ask(g, body).ok, true);
  Object.assign(g.sheets[app === 'stock' ? '裝置-寄賣' : '裝置-POS'].cells.find((r, n) => n > 0 && r[app === 'stock' ? 8 : 9] === D1.id), app === 'stock' ? { 0: true } : { 0: true, 3: '管理' });
  return g;
}
const timesOf = (g, name) => g.sheets[name || 'log'].cells.slice(1).map((r) => r[1]);
// 最後一次寫進這個格子的格式。
function formatOf(sheet, row, col) {
  for (let n = sheet.formats.length - 1; n >= 0; n--) {
    const f = sheet.formats[n];
    if (row >= f.row && row < f.row + f.rows && col >= f.col && col < f.col + f.cols) return f.format;
  }
  return null;
}

test('裝置同步寫進 log 的「時間」：試算表時區（台北）的當地時間，年-月-日 時:分:秒', () => {
  const g = ready();
  const ok = during('Asia/Taipei', () => assert.equal(sync(g, { docs: [productDoc(TOTE)] }).ok, true));
  const times = timesOf(g);
  assert.equal(times.length, 1);
  assert.match(times[0], SHAPE);
  assert.ok(ok.indexOf(times[0]) >= 0, times[0] + ' 應該是 ' + ok.join(' 或 '));
  assert.equal(times[0].indexOf('Z'), -1);
  assert.equal(times[0].indexOf('T'), -1);
});

test('試算表設成別的時區，就照那個時區寫（不是寫死加 8 小時）', () => {
  const g = ready({ timeZone: 'America/New_York' });
  const ok = during('America/New_York', () => assert.equal(sync(g, { docs: [productDoc(TOTE)] }).ok, true));
  const time = timesOf(g)[0];
  assert.ok(ok.indexOf(time) >= 0, time + ' 應該是 ' + ok.join(' 或 '));
  assert.notEqual(time, local(Date.now(), 'Asia/Taipei'));
});

test('時間那一格是純文字（不會被試算表自動轉成日期），其他欄和以前一樣', () => {
  const g = ready();
  assert.equal(sync(g, { docs: [productDoc(TOTE)] }).ok, true);
  const log = g.sheets.log;
  assert.equal(formatOf(log, 2, 2), '@');
  assert.equal(typeof log.cells[1][1], 'string');
  assert.deepEqual(log.cells[1].slice(2, 8).map(String), ['A', 'product', 'a', '100', '', '帆布提袋 $350']);
  // 裝置收得回來，內容一樣（時間欄不參與）。
  const got = sync(g, { since: 0 });
  assert.deepEqual(got.docs.map((doc) => [doc.k, doc.i, doc.a, doc.v.price]), [['product', 'a', 100, 350]]);
});

test('寄賣進銷存的 stock-log 也一樣', () => {
  const g = ready(null, 'stock');
  const item = { k: 'item', i: 'i1', a: 100, s: '品項', v: { id: 'i1', name: '品項', createdAt: 1, updatedAt: 100 } };
  const ok = during('Asia/Taipei', () => assert.equal(ask(g, { op: 'sync', app: 'stock', device: D1, since: 0, docs: [item] }).ok, true));
  const time = timesOf(g, 'stock-log')[0];
  assert.ok(ok.indexOf(time) >= 0, time + ' 應該是 ' + ok.join(' 或 '));
});

test('從商品表送出的列（「裝置」欄是「表」）也用同樣的寫法', () => {
  const g = ready();
  assert.equal(sync(g, { docs: [productDoc(TOTE)] }).ok, true);
  g.api.productsRefresh();
  const row = g.sheets['商品'].cells.find((r, n) => n > 0 && r && r[7] === 'a');
  row[3] = 400;                       // 擁有人在表上改牌價
  g.ui.answers.push(true);
  const ok = during('Asia/Taipei', () => g.api.productsSend());
  assert.equal(g.ui.answers.length, 0);
  const last = g.sheets.log.cells[g.sheets.log.cells.length - 1];
  assert.equal(last[2], '表');
  assert.match(last[1], SHAPE);
  assert.ok(ok.indexOf(last[1]) >= 0, last[1] + ' 應該是 ' + ok.join(' 或 '));
});

test('封存時補的庫存基準那一列（「裝置」欄是「封存」）也用同樣的寫法；留下的列時間不變', () => {
  const g = ready();
  const NOW = Date.now();
  const sale = (id, time, qty) => ({
    k: 'sale', i: id, a: time, s: id + ' $' + qty * 100,
    v: { id: id, no: 'N-' + id, time: time, day: '2026-01-01', total: qty * 100, subtotal: qty * 100, discount: 0, payMethod: '現金', paid: qty * 100, change: 0,
      voided: false, voidedAt: null, items: [{ productId: 'p1', barcode: '', name: '商品', category: '', price: 100, qty: qty, subtotal: qty * 100, discount: 0, gift: 0 }] }
  });
  const docs = [
    { k: 'product', i: 'p1', a: 1000, s: '商品 $100', v: { id: 'p1', name: '商品', price: 100, barcode: '', category: '', createdAt: 1, updatedAt: 1000 } },
    { k: 'stock', i: 'p1', a: NOW - 500 * DAY, s: '庫存 50', v: { base: 50, baseAt: NOW - 500 * DAY } },
    sale('old1', NOW - 400 * DAY, 3), sale('new1', NOW - 5 * DAY, 1)
  ];
  assert.equal(sync(g, { docs: docs }).ok, true);
  const kept = timesOf(g)[0];
  [true, '12'].forEach((one) => g.ui.answers.push(one));
  const ok = during('Asia/Taipei', () => g.api.archiveGo());
  assert.equal(g.ui.answers.length, 0);
  const rows = g.sheets.log.cells.slice(1);
  const added = rows.filter((r) => r[2] === '封存');
  assert.equal(added.length, 1, '補了一列庫存基準');
  assert.match(added[0][1], SHAPE);
  assert.ok(ok.indexOf(added[0][1]) >= 0, added[0][1] + ' 應該是 ' + ok.join(' 或 '));
  rows.filter((r) => r[2] !== '封存').forEach((r) => assert.equal(r[1], kept, '留下的列照原樣搬過去'));
});
