// 商品表自動跟上（Google 這一邊）：裝置同步送來商品或優惠的修改時，「商品」分頁自己更新，擁有人還沒送出的修改留著。
// 用的是假的 Google 環境（tests/gas-fake.mjs，照文件寫的模型；下拉選單會擋掉不在名單裡的字）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript } from './gas-fake.mjs';
import { gs } from './mock-cloud.mjs';
import { tombDoc } from '../js/sync-core.js';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const D2 = { id: 'device-bbbbbbbb', secret: 'b'.repeat(43) };
const SHEET = '商品';
const COL = { name: 0, barcode: 1, category: 2, price: 3, star: 4, promo: 5, del: 6, id: 7, base: 8 };
const LIST = 10;          // 優惠名單從第 1 列的這一格開始往右放（K1）
const SPARE = 50;
const FLAG = 'FOLLOW_pos';
const SEND = '商品表：把修改送到各台｜';

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '', name: '束口收納袋', category: '收納', price: 880, promoId: 'p1', star: true, createdAt: 2, updatedAt: 100 };
const CUP = { id: 'c', barcode: '4710000000003', name: '隨行杯', category: '', price: 0, createdAt: 3, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
const OFF = { id: 'p2', name: '每滿 $1,000 折 $100', type: 'threshold', scope: 'all', min: 1000, off: 100, createdAt: 11, updatedAt: 11 };
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name + ' $' + p.price });
const promoDoc = (p) => ({ k: 'promo', i: p.id, a: p.updatedAt, v: p, s: p.name });
const saleDoc = (id, at) => ({ k: 'sale', i: id, a: at, s: id + ' $350', v: { id: id, no: id, time: at, day: '2026-01-01', total: 350, subtotal: 350, discount: 0, payMethod: '現金', paid: 350, change: 0,
  voided: false, voidedAt: null, items: [{ productId: 'a', barcode: '', name: '帆布提袋', category: '', price: 350, qty: 1, subtotal: 350, discount: 0, gift: 0 }] } });
const STOCK = { k: 'stock', i: 'a', a: 100, s: '庫存 20', v: { base: 20, baseAt: 100 } };
const later = (p, patch, at) => Object.assign({}, p, patch, { updatedAt: at || 200 });

const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const sync = (g, extra) => ask(g, Object.assign({ op: 'sync', device: D1, since: 0 }, extra || {}));
// 裝置上傳一批資料（一次最多 100 份，多的分批）；每一次都要成功。
function push(g, docs) {
  for (let at = 0; at < docs.length; at += 100) assert.equal(sync(g, { docs: docs.slice(at, at + 100), limit: 1 }).ok, true);
}
// 沒有東西要上傳的一般同步（每台每分鐘一次的那種）。
const poll = (g) => sync(g, { limit: 1 });

// 設定好、有一台已核准的裝置；log 裡有三個商品、兩個優惠、一筆庫存、一筆交易。
function ready(options, docs) {
  const g = loadScript(options);
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  push(g, docs || [productDoc(TOTE), productDoc(POUCH), productDoc(CUP), promoDoc(B2G1), promoDoc(OFF), STOCK, saleDoc('s1', 5000)]);
  return g;
}
function press(g, fn, answers) {
  (answers || []).forEach((one) => g.ui.answers.push(one));
  g.api[fn]();
  assert.equal(g.ui.answers.length, 0, '排好的回答都用到了');
}
// 畫好的表（先按一次重新整理）：隨行杯（第 2 列）、帆布提袋（第 3 列）、束口收納袋（第 4 列），下面 50 列預留。
function drawn(options, docs) {
  const g = ready(options, docs);
  press(g, 'productsRefresh');
  return g;
}
const text = (v) => (v === undefined ? '' : v);
const body = (g) => g.sheets[SHEET].cells.slice(1);
const shown = (g) => body(g).filter((r) => r && r[COL.id]).map((r) => r.slice(0, 8).map(text));
const rowOf = (g, id) => g.sheets[SHEET].cells.find((r, n) => n > 0 && r && r[COL.id] === id);
const rowNo = (g, id) => g.sheets[SHEET].cells.findIndex((r, n) => n > 0 && r && r[COL.id] === id) + 1;
const baseOf = (g, id) => JSON.parse(rowOf(g, id)[COL.base]);
const read = (g) => body(g).map((cells, n) => gs.readProductRow(Array.from({ length: 9 }, (x, c) => text((cells || [])[c])), n + 2));
const pending = (g) => gs.pendingProducts(read(g));
const logRows = (g) => g.sheets.log.cells.slice(1);
const lastDoc = (g) => gs.rowToDoc(logRows(g).slice(-1)[0].map(String));
const lastAlert = (g) => g.ui.alerts[g.ui.alerts.length - 1];
const span = (from, to) => Array.from({ length: to - from + 1 }, (x, n) => from + n);
// 某一欄有勾選格（或下拉選單）的列號，由小到大。
const marked = (marks, col) => Object.keys(marks).filter((key) => key.split(',')[1] === String(col)).map((key) => Number(key.split(',')[0])).sort((x, y) => x - y);
const followed = (g) => g.ui.logs.filter((line) => line.indexOf('商品表自動跟上：') === 0).map((line) => JSON.parse(line.slice('商品表自動跟上：'.length)));
// 分頁的格式都對：商品 count 個，名單 names；勾選格與下拉選單剛好蓋到「商品 + 50 列預留」。
function assertShape(g, count, names) {
  const sheet = g.sheets[SHEET];
  const rows = span(2, 1 + count + SPARE);
  assert.deepEqual(marked(sheet.checkboxes, 5), rows, '常用的勾選格');
  assert.deepEqual(marked(sheet.checkboxes, 7), rows, '刪除的勾選格');
  assert.equal(Object.keys(sheet.checkboxes).length, rows.length * 2, '別的欄沒有勾選格');
  assert.deepEqual(sheet.cells[0].slice(LIST).map((v) => String(text(v)).trim()).filter((v) => v !== ''), names, '第一列的優惠名單');
  assert.equal(sheet.maxCols, LIST + Math.max(names.length, 1), '欄數剛好');
  if (names.length === 0) {
    assert.equal(Object.keys(sheet.validations).length, 0, '沒有優惠就沒有下拉選單');
  } else {
    assert.deepEqual(marked(sheet.validations, 6), rows, '優惠的下拉選單');
    assert.equal(Object.keys(sheet.validations).length, rows.length);
    rows.forEach((row) => assert.deepEqual(sheet.validations[row + ',6'], { list: { sheet: SHEET, row: 1, col: 11, rows: 1, cols: names.length }, dropdown: true, allowInvalid: false }));
  }
  const hidden = {};
  span(8, sheet.maxCols).forEach((col) => { hidden[col] = true; });
  assert.deepEqual(sheet.hiddenCols, hidden, '編號以後的欄都隱藏');
  // 表上每一格優惠都在名單裡。
  body(g).forEach((r) => assert.ok(text((r || [])[COL.promo]) === '' || names.indexOf(String(r[COL.promo]).trim()) >= 0, '優惠在名單裡：' + (r || [])[COL.promo]));
}

test('裝置改了牌價：同步之後「商品」分頁那一列自己跟上；別列不動，只寫一次，沒有留下記號', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  const before = sheet.cells.map((cells) => JSON.stringify(cells));
  const writes = sheet.calls.setValues;
  const out = sync(g, { docs: [productDoc(later(TOTE, { price: 400 }))], limit: 1 });
  assert.equal(out.ok, true);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.deepEqual(baseOf(g, 'a'), { n: '帆布提袋', b: '4710000000001', c: '提袋', p: 400, s: false, o: '' });
  const at = rowNo(g, 'a');
  assert.equal(sheet.cells.length, before.length);
  sheet.cells.forEach((cells, n) => { if (n + 1 !== at) assert.equal(JSON.stringify(cells), before[n], '第 ' + (n + 1) + ' 列不動'); });
  assert.equal(sheet.calls.setValues, writes + 1, '只寫了那一列');
  assert.equal(sheet.calls.deleteRow, 0);
  assert.equal(g.props[FLAG], undefined);
  assert.deepEqual(g.ui.errors, []);
  assert.deepEqual(followed(g), [{ sets: 1, adds: 0, drops: 0, list: false }]);
  assert.equal(pending(g), 0);
  assert.equal(g.lock.held, 0);
  assertShape(g, 3, ['每滿 $1,000 折 $100', '買二送一']);
});

test('擁有人改到一半的格子留著：別台改品名、他改牌價——品名跟上、牌價不動；之後按送出只送牌價', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  push(g, [productDoc(later(TOTE, { name: '大提袋' }))]);
  assert.deepEqual(rowOf(g, 'a').slice(0, 4), ['大提袋', '4710000000001', '提袋', 400]);
  assert.equal(baseOf(g, 'a').p, 350);
  assert.equal(pending(g), 1);
  press(g, 'productsSend', [true]);
  assert.match(g.ui.alerts[g.ui.alerts.length - 2], /修改：\n・大提袋：牌價 \$350 → \$400/);
  assert.equal(lastAlert(g), SEND + '已經送出：修改 1 個。各台下次同步（大約一分鐘內）就會更新。');
  const doc = lastDoc(g);
  assert.deepEqual([doc.i, doc.v.name, doc.v.price], ['a', '大提袋', 400]);
  assert.equal(logRows(g).slice(-1)[0][2], '表');
  assert.equal(pending(g), 0);
});

test('兩邊改同一格：擁有人打的留著；送出時寫的是從別台的值改成他打的', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  push(g, [productDoc(later(TOTE, { price: 320 }))]);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(baseOf(g, 'a').p, 320);
  press(g, 'productsSend', [true]);
  assert.match(g.ui.alerts[g.ui.alerts.length - 2], /帆布提袋：牌價 \$320 → \$400/);
  assert.equal(lastDoc(g).v.price, 400);
});

test('裝置新增商品：接在表的最後面，有勾選格與下拉選單，條碼開頭的 0 還在；下面還是留 50 列空白的', () => {
  const g = drawn();
  const BAG = { id: 'x1', barcode: '0099', name: '束口袋', category: '收納', price: 120, promoId: 'p1', createdAt: 5, updatedAt: 200 };
  push(g, [productDoc(BAG)]);
  const sheet = g.sheets[SHEET];
  assert.deepEqual(sheet.cells[4].slice(0, 8), ['束口袋', '0099', '收納', 120, false, '買二送一', false, 'x1']);
  assert.deepEqual(baseOf(g, 'x1'), { n: '束口袋', b: '0099', c: '收納', p: 120, s: false, o: '買二送一' });
  assert.deepEqual(shown(g).map((r) => r[7]), ['c', 'a', 'b', 'x1'], '原本的列不搬位置');
  assert.equal(pending(g), 0);
  assertShape(g, 4, ['每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual(followed(g), [{ sets: 0, adds: 1, drops: 0, list: false }]);
  // 再一個：常用款、沒有分類（照分類排在前面，但還是接在後面，不插隊）。
  push(g, [productDoc({ id: 'x2', barcode: '', name: '圍裙', category: '', price: 600, promoId: null, star: true, createdAt: 6, updatedAt: 210 })]);
  assert.deepEqual(shown(g).map((r) => r[7]), ['c', 'a', 'b', 'x1', 'x2']);
  assert.deepEqual(rowOf(g, 'x2').slice(0, 7), ['圍裙', '', '', 600, true, '', false]);
  assertShape(g, 5, ['每滿 $1,000 折 $100', '買二送一']);
});

test('擁有人正在下面打新商品：別台新增的接在他那一列後面，他打的不動', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  sheet.cells[5][COL.name] = '我正在打的新品';      // 第 6 列（第 5 列空著）
  sheet.cells[5][COL.price] = 50;
  push(g, [productDoc({ id: 'x1', barcode: '', name: '束口袋', category: '收納', price: 120, promoId: null, createdAt: 5, updatedAt: 200 })]);
  assert.deepEqual([0, 1, 2, 3].map((c) => text(sheet.cells[5][c])), ['我正在打的新品', '', '', 50]);
  assert.equal(rowNo(g, 'x1'), 7);
  assert.equal(pending(g), 1);
  // 勾選格與下拉選單蓋到「最後一列有內容的列 + 50」。
  assert.deepEqual(marked(sheet.checkboxes, 5), span(2, 7 + SPARE));
  assert.deepEqual(marked(sheet.validations, 6), span(2, 7 + SPARE));
});

test('裝置刪了商品：那一列整列拿掉（用刪除列），下面的往上遞補，勾選格與下拉選單跟著列走', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  const rows = sheet.maxRows;
  rowOf(g, 'b')[COL.price] = 900;                    // 下面那一列有擁有人待送的修改
  push(g, [tombDoc('product', 'a', 300)]);
  assert.deepEqual(shown(g).map((r) => r[7]), ['c', 'b']);
  assert.equal(sheet.calls.deleteRow, 1);
  assert.equal(sheet.maxRows, rows - 1);
  assert.equal(rowOf(g, 'b')[COL.price], 900, '下面那一列待送的修改還在');
  assert.equal(pending(g), 1);
  assertShape(g, 2, ['每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual(followed(g), [{ sets: 0, adds: 0, drops: 1, list: false }]);
});

test('裝置刪了商品，可是那一列有擁有人還沒送出的修改：不動；他勾了刪除的那一列直接拿掉', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  rowOf(g, 'c')[COL.del] = true;
  push(g, [tombDoc('product', 'a', 300), tombDoc('product', 'c', 300)]);
  assert.deepEqual(shown(g).map((r) => r[7]), ['a', 'b']);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  press(g, 'productsSend');
  assert.match(lastAlert(g), /第 2 列：這個商品已經被刪掉了，請先按「重新整理」/);
});

test('裝置把優惠改名：第一列的名單、下拉選單、掛著它的商品那一格一起換', () => {
  const g = drawn();
  push(g, [promoDoc(Object.assign({}, B2G1, { name: '買 2 送 1', updatedAt: 200 }))]);
  assert.equal(rowOf(g, 'b')[COL.promo], '買 2 送 1');
  assert.equal(baseOf(g, 'b').o, '買 2 送 1');
  assert.equal(pending(g), 0);
  assertShape(g, 3, ['每滿 $1,000 折 $100', '買 2 送 1']);
  assert.deepEqual(followed(g), [{ sets: 1, adds: 0, drops: 0, list: true }]);
  assert.deepEqual(g.ui.errors, []);
});

test('擁有人選了優惠還沒送，那個優惠被別台改名：他選的那一格退回商品現在的優惠（不會卡住下拉選單）', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.promo] = '買二送一';             // 帆布提袋原本沒有優惠
  rowOf(g, 'c')[COL.promo] = '每滿 $1,000 折 $100';   // 隨行杯選了另一個，這個沒被改名
  push(g, [promoDoc(Object.assign({}, B2G1, { name: '買 2 送 1', updatedAt: 200 }))]);
  assert.equal(rowOf(g, 'a')[COL.promo], '');
  assert.equal(rowOf(g, 'c')[COL.promo], '每滿 $1,000 折 $100', '還在名單裡的選擇留著');
  assert.equal(pending(g), 1);
  assertShape(g, 3, ['每滿 $1,000 折 $100', '買 2 送 1']);
  assert.deepEqual(g.ui.errors, []);
});

test('優惠變多、變少、全部刪光：名單的欄數跟著加減，下拉選單指到新的範圍；沒有優惠就沒有下拉選單', () => {
  const g = drawn();
  push(g, [promoDoc({ id: 'p3', name: '+1 優惠', type: 'bxgy', scope: 'marked', buy: 1, free: 1, createdAt: 12, updatedAt: 12 })]);
  assert.equal(g.sheets[SHEET].cells[0][LIST], ' +1 優惠', '開頭像公式的名稱補一個空白');
  assertShape(g, 3, ['+1 優惠', '每滿 $1,000 折 $100', '買二送一']);
  push(g, [tombDoc('promo', 'p3', 300), tombDoc('promo', 'p2', 300)]);
  assertShape(g, 3, ['買二送一']);
  assert.equal(rowOf(g, 'b')[COL.promo], '買二送一');
  push(g, [tombDoc('promo', 'p1', 400)]);
  assertShape(g, 3, []);
  assert.equal(rowOf(g, 'b')[COL.promo], '');
  assert.equal(pending(g), 0);
  // 又有了：下拉選單回來。
  push(g, [promoDoc({ id: 'p9', name: '全館 9 折', type: 'percent', scope: 'all', percent: 10, createdAt: 13, updatedAt: 500 })]);
  assertShape(g, 3, ['全館 9 折']);
  assert.deepEqual(g.ui.errors, []);
});

test('沒有「商品」分頁：不會自己建立；同步照常，記號不留', () => {
  const g = ready();
  const out = sync(g, { docs: [productDoc(later(TOTE, { price: 400 }))], limit: 1 });
  assert.equal(out.ok, true);
  assert.equal(g.sheets[SHEET], undefined);
  assert.equal(g.props[FLAG], undefined);
  assert.deepEqual(g.ui.errors, []);
  assert.deepEqual(followed(g), []);
});

test('「商品」分頁不是這裡建立的（第一列被改過）：不碰它', () => {
  const g = drawn();
  g.sheets[SHEET].cells[0][COL.price] = '售價';
  const before = JSON.stringify(g.sheets[SHEET].cells);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(JSON.stringify(g.sheets[SHEET].cells), before);
  assert.equal(g.props[FLAG], undefined);
  assert.deepEqual(g.ui.errors, []);
});

test('只送交易、庫存、設定，或沒有東西要送：完全不讀也不寫「商品」分頁', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  const calls = JSON.stringify(sheet.calls);
  push(g, [saleDoc('s2', 6000), { k: 'stock', i: 'a', a: 300, s: '庫存 9', v: { base: 9, baseAt: 300 } },
    { k: 'setting', i: 'promoOn', a: 300, s: '優惠', v: { id: 'promoOn', value: 'p1' } }]);
  assert.equal(poll(g).ok, true);
  assert.equal(JSON.stringify(sheet.calls), calls);
  assert.equal(g.props[FLAG], undefined);
  assert.deepEqual(followed(g), []);
});

test('被拒絕的請求（不認得的裝置、世代不合）不會留下記號，也不動表', () => {
  const g = drawn();
  const calls = JSON.stringify(g.sheets[SHEET].calls);
  const doc = productDoc(later(TOTE, { price: 400 }));
  assert.deepEqual(ask(g, { op: 'sync', device: D2, since: 0, docs: [doc] }), { ok: false, error: 'device' });
  assert.equal(sync(g, { docs: [doc], epoch: 7 }).error, 'epoch');
  assert.equal(g.props[FLAG], undefined);
  assert.equal(JSON.stringify(g.sheets[SHEET].calls), calls);
  assert.equal(rowOf(g, 'a')[COL.price], 350);
});

test('跟上的時候出錯：同步照常回應、資料照樣進 log；留下記號，下一次有裝置送資料來（例如一筆交易）時補做', () => {
  const g = drawn();
  const rows = logRows(g).length;
  g.failAt('setValues:' + SHEET, 1);
  const out = sync(g, { docs: [productDoc(later(TOTE, { price: 400 }))], limit: 1 });
  assert.equal(out.ok, true);
  assert.equal(out.rev, rows + 1);
  assert.equal(logRows(g).length, rows + 1);
  assert.equal(rowOf(g, 'a')[COL.price], 350, '這一次沒跟上');
  assert.equal(g.props[FLAG], '1');
  assert.equal(g.ui.errors.length, 1);
  assert.match(g.ui.errors[0], /^商品表自動跟上沒有完成（第 1 次）：/);
  assert.equal(g.lock.held, 0);
  // 沒有東西要送的一般同步不會補做（那種請求每分鐘都有，不能每次都去讀記號）。
  assert.equal(poll(g).ok, true);
  assert.equal(rowOf(g, 'a')[COL.price], 350);
  assert.equal(g.props[FLAG], '1');
  // 下一次有資料送來（一筆交易）：補做，記號清掉。
  push(g, [saleDoc('s2', 6000)]);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(g.props[FLAG], undefined);
  assert.equal(g.ui.errors.length, 1);
});

test('連續失敗 3 次就先放棄，不會一直試；之後有新的商品修改會再試，連同前面沒跟上的一起補上', () => {
  const g = drawn();
  g.failAt('setValues:' + SHEET, 1);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(g.props[FLAG], '1');
  g.failAt('setValues:' + SHEET, 1);
  push(g, [saleDoc('s2', 6000)]);
  assert.equal(g.props[FLAG], '2');
  g.failAt('setValues:' + SHEET, 1);
  push(g, [saleDoc('s3', 6100)]);
  assert.equal(g.props[FLAG], undefined, '第 3 次失敗：放棄');
  assert.equal(g.ui.errors.length, 3);
  assert.match(g.ui.errors[2], /^商品表自動跟上沒有完成（第 3 次）：/);
  const calls = JSON.stringify(g.sheets[SHEET].calls);
  push(g, [saleDoc('s4', 6200)]);
  assert.equal(JSON.stringify(g.sheets[SHEET].calls), calls, '放棄之後不再試');
  assert.equal(rowOf(g, 'a')[COL.price], 350);
  push(g, [productDoc(later(CUP, { price: 10 }, 300))]);
  assert.equal(rowOf(g, 'c')[COL.price], 10);
  assert.equal(rowOf(g, 'a')[COL.price], 400, '前面沒跟上的也補上了');
  assert.equal(g.props[FLAG], undefined);
});

test('這一次請求已經等了很久（前面有別台在同步）：先不做，留給下一次，免得裝置等到逾時', () => {
  const g = drawn();
  g.lock.wait = 9000;
  const out = sync(g, { docs: [productDoc(later(TOTE, { price: 400 }))], limit: 1 });
  assert.equal(out.ok, true);
  assert.equal(rowOf(g, 'a')[COL.price], 350);
  assert.equal(g.props[FLAG], '0');
  assert.deepEqual(g.ui.errors, []);
  g.lock.wait = 0;
  push(g, [saleDoc('s2', 6000)]);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(g.props[FLAG], undefined);
  // 只有交易、而且也等了很久：這一次還是不做，記號照舊留著（沒有多寫一次）。
  const h = drawn();
  h.lock.wait = 9000;
  push(h, [productDoc(later(TOTE, { price: 400 }))]);
  const before = h.propOps.length;
  push(h, [saleDoc('s2', 6000)]);
  assert.deepEqual(h.propOps.slice(before).filter((op) => op.indexOf(FLAG) >= 0), ['get:' + FLAG]);
  assert.equal(h.props[FLAG], '0');
});

test('另一套 App（寄賣進銷存）的同步不會碰「商品」分頁', () => {
  const g = drawn();
  const stock = { app: 'stock' };
  assert.equal(ask(g, Object.assign({ op: 'join', invite: g.props.KEY, device: D2, name: '倉庫' }, stock)).ok, true);
  g.sheets['裝置-寄賣'].cells.find((r, n) => n > 0 && r[8] === D2.id)[0] = true;
  const calls = JSON.stringify(g.sheets[SHEET].calls);
  const from = g.propOps.length;
  const item = { k: 'item', i: 'i1', a: 100, s: '品項', v: { id: 'i1', name: '品項' } };
  assert.equal(ask(g, Object.assign({ op: 'sync', device: D2, since: 0, docs: [item] }, stock)).ok, true);
  assert.equal(JSON.stringify(g.sheets[SHEET].calls), calls);
  assert.equal(g.props.FOLLOW_stock, undefined);
  assert.deepEqual(g.propOps.slice(from).filter((op) => op.indexOf('FOLLOW') >= 0), [], '那一套沒有商品表，連記號都不讀');
});

test('有沒有「商品」分頁，回給裝置的內容都一樣（跟上是回應算好之後才做的）', () => {
  const plain = ready();
  const withSheet = drawn();
  const body = { docs: [productDoc(later(TOTE, { price: 400 })), saleDoc('s9', 7000)], since: 3, limit: 50 };
  const strip = (out) => Object.assign({}, out, { time: 0 });
  assert.deepEqual(strip(sync(withSheet, body)), strip(sync(plain, body)));
});

test('一次送來 120 個新商品：全部接上，預留的空白列維持 50 列', () => {
  const g = drawn();
  const many = Array.from({ length: 120 }, (x, n) => ({ id: 'm' + String(n).padStart(3, '0'), barcode: '', name: '新品 ' + String(n).padStart(3, '0'), category: '新', price: n, promoId: null, createdAt: 9, updatedAt: 200 }));
  push(g, many.map(productDoc));
  assert.equal(shown(g).length, 123);
  assert.deepEqual(shown(g).slice(0, 3).map((r) => r[7]), ['c', 'a', 'b']);
  assert.deepEqual(shown(g).slice(3).map((r) => r[7]), many.map((p) => p.id));
  assert.equal(pending(g), 0);
  assertShape(g, 123, ['每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual(g.ui.errors, []);
});

test('要改的列很多又很分散：合成一整塊一次寫；夾在中間、擁有人改到一半的列照樣留著', () => {
  const many = Array.from({ length: 40 }, (x, n) => ({ id: 'm' + String(n).padStart(2, '0'), barcode: '', name: '商品 ' + String(n).padStart(2, '0'), category: '類', price: 100, promoId: null, createdAt: 9, updatedAt: 100 }));
  const g = drawn(undefined, many.map(productDoc).concat([promoDoc(B2G1)]));
  const sheet = g.sheets[SHEET];
  rowOf(g, 'm05')[COL.name] = '我改的名字';          // 沒被別台改的列，有待送的修改
  rowOf(g, 'm06')[COL.name] = '我也改了這個';        // 別台也改了這一列的牌價
  const writes = sheet.calls.setValues;
  // 別台改了偶數那幾個的牌價（20 列，彼此不相鄰）。
  push(g, many.filter((p, n) => n % 2 === 0).map((p) => productDoc(later(p, { price: 250 }))));
  assert.equal(sheet.calls.setValues, writes + 1, '一整塊寫一次');
  many.forEach((p, n) => assert.equal(rowOf(g, p.id)[COL.price], n % 2 === 0 ? 250 : 100, p.id));
  assert.equal(rowOf(g, 'm05')[COL.name], '我改的名字');
  assert.equal(rowOf(g, 'm06')[COL.name], '我也改了這個');
  assert.equal(baseOf(g, 'm06').p, 250);
  assert.equal(pending(g), 2);
  assert.deepEqual(followed(g).slice(-1), [{ sets: 20, adds: 0, drops: 0, list: false }]);
});

test('表畫到一半壞掉（內容與勾選格都被清掉）：下一次跟上會把它補回來', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  sheet.cells.length = 1;
  sheet.checkboxes = {};
  sheet.validations = {};
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.deepEqual(shown(g), [
    ['隨行杯', '4710000000003', '', 0, false, '', false, 'c'],
    ['帆布提袋', '4710000000001', '提袋', 400, false, '', false, 'a'],
    ['束口收納袋', '', '收納', 880, true, '買二送一', false, 'b']
  ]);
  assertShape(g, 3, ['每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual(g.ui.errors, []);
});

test('第一列的優惠名單被人動過：下一次跟上會修好（名單與下拉選單）', () => {
  const g = drawn();
  g.sheets[SHEET].cells[0][LIST] = '被改掉了';
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assertShape(g, 3, ['每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual(followed(g), [{ sets: 1, adds: 0, drops: 0, list: true }]);
});

test('預留的空白列以外，擁有人自己多打的列（沒有勾選格的地方）：補勾選格時，他打的「常用」不會被洗掉', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  // 第 60 列在預留列（到第 54 列）以外：沒有勾選格、沒有下拉選單。
  while (sheet.cells.length < 60) sheet.cells.push([]);
  sheet.cells[59] = ['遠處的新品', '', '', 70, 'TRUE', '', '', '', ''];
  push(g, [productDoc({ id: 'x1', barcode: '', name: '束口袋', category: '收納', price: 120, promoId: null, createdAt: 5, updatedAt: 200 })]);
  assert.equal(rowNo(g, 'x1'), 61);
  assert.deepEqual(sheet.cells[59].slice(0, 5), ['遠處的新品', '', '', 70, true]);
  assert.deepEqual(marked(sheet.checkboxes, 5), span(2, 61 + SPARE));
  assert.deepEqual(g.ui.errors, []);
});

test('送出的確認視窗開著的時候，別台改了同一個商品：表跟上了，所以這一次不送，請他再按一次', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  const rows = logRows(g).length;
  press(g, 'productsSend', [() => {
    push(g, [productDoc(later(TOTE, { price: 320 }))]);
    return true;
  }]);
  assert.equal(lastAlert(g), SEND + '這段時間表上或各台的資料有變動，和剛才列出來的不一樣。沒有送出任何東西，請再按一次。');
  assert.equal(logRows(g).length, rows + 1, '只多了別台那一列');
  press(g, 'productsSend', [true]);
  assert.match(g.ui.alerts[g.ui.alerts.length - 2], /帆布提袋：牌價 \$320 → \$400/);
  assert.equal(lastDoc(g).v.price, 400);
});

// ---------- 比較少見的情形 ----------

const NAMES = ['每滿 $1,000 折 $100', '買二送一'];
const formatOf = (sheet, row, col) => {
  for (let n = sheet.formats.length - 1; n >= 0; n--) {
    const f = sheet.formats[n];
    if (row >= f.row && row < f.row + f.rows && col >= f.col && col < f.col + f.cols) return f.format;
  }
  return undefined;
};

test('商品資料有送來，但表上要顯示的都沒變（例如 App 只改了庫存）：不寫，也不留紀錄', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  const cells = JSON.stringify(sheet.cells);
  const writes = sheet.calls.setValues;
  push(g, [productDoc(later(TOTE, {}, 300))]);          // 只有修改時間變了
  assert.equal(JSON.stringify(sheet.cells), cells);
  assert.equal(sheet.calls.setValues, writes);
  assert.deepEqual(followed(g), []);
  assert.equal(g.props[FLAG], undefined);
});

test('沒有任何優惠的時候改商品：不會每次都把名單重做一遍', () => {
  const g = drawn(undefined, [productDoc(TOTE), productDoc(CUP)]);
  assertShape(g, 2, []);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.deepEqual(followed(g), [{ sets: 1, adds: 0, drops: 0, list: false }]);
  assertShape(g, 2, []);
});

test('下拉選單不見了（上一次換名單做到一半），或被改成可以打名單以外的字：下一次跟上會補好', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  sheet.validations = {};                                 // 勾選格都在，只有下拉選單沒了
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assertShape(g, 3, NAMES);
  assert.deepEqual(followed(g), [{ sets: 1, adds: 0, drops: 0, list: true }]);
  Object.keys(sheet.validations).forEach((key) => { sheet.validations[key] = Object.assign({}, sheet.validations[key], { allowInvalid: true }); });
  push(g, [productDoc(later(TOTE, { price: 410 }, 300))]);
  assertShape(g, 3, NAMES);
  assert.deepEqual(followed(g).slice(-1), [{ sets: 1, adds: 0, drops: 0, list: true }]);
});

test('整張「商品」分頁是空的（連標題都沒有，可能是擁有人自己新增的分頁）：不會把商品寫進去', () => {
  const g = ready();
  g.book.insertSheet(SHEET);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(g.sheets[SHEET].cells.length, 0);
  assert.equal(g.sheets[SHEET].calls.setValues, 0);
  assert.equal(g.props[FLAG], undefined);
  assert.deepEqual(g.ui.errors, []);
});

test('擁有人打了開頭像公式的字還沒送，同一列別台又改了別的欄位：整列寫回去時補一個空白，不會變成公式', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.name] = '=SUM(1)';
  rowOf(g, 'a')[COL.category] = '+新分類';
  push(g, [productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(rowOf(g, 'a')[COL.name], ' =SUM(1)');
  assert.equal(rowOf(g, 'a')[COL.category], ' +新分類');
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.deepEqual(gs.changedOf(read(g)[rowNo(g, 'a') - 2]), ['name', 'category'], '他改的兩欄還是待送的修改');
});

test('相鄰的兩列一次寫；不相鄰的各寫各的（中間沒動的列不重寫）', () => {
  const g = drawn();                                      // 隨行杯（第 2 列）、帆布提袋（第 3 列）、束口收納袋（第 4 列）
  const sheet = g.sheets[SHEET];
  let writes = sheet.calls.setValues;
  push(g, [productDoc(later(CUP, { price: 5 })), productDoc(later(TOTE, { price: 400 }))]);
  assert.equal(sheet.calls.setValues, writes + 1);
  writes = sheet.calls.setValues;
  push(g, [productDoc(later(CUP, { price: 6 }, 300)), productDoc(later(POUCH, { price: 900 }, 300))]);
  assert.equal(sheet.calls.setValues, writes + 2);
  assert.deepEqual(shown(g).map((r) => r[3]), [6, 400, 900]);
});

test('分頁的列數不夠放預留的空白列：先加列；新加的列格式也對（條碼是文字、牌價是數字）', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  // 把分頁縮成只有 56 列（畫表時設的格式也只到那裡）。
  sheet.maxRows = 56;
  sheet.formats.forEach((f) => { f.rows = Math.max(0, Math.min(f.rows, 56 - f.row + 1)); });
  assert.equal(formatOf(sheet, 58, 2), undefined);
  const more = Array.from({ length: 5 }, (x, n) => ({ id: 'n' + n, barcode: '00' + n, name: '新品 ' + n, category: '新', price: 70 + n, promoId: null, createdAt: 9, updatedAt: 200 }));
  push(g, more.map(productDoc));
  assert.deepEqual(g.ui.errors, []);
  assert.ok(sheet.maxRows >= 59);
  assertShape(g, 8, NAMES);
  assert.deepEqual([1, 2, 3, 4, 6, 8, 9].map((col) => formatOf(sheet, 58, col)), ['@', '@', '@', '#,##0', '@', '@', '@']);
  assert.equal(formatOf(sheet, 58, 12), '@', '最右邊的優惠名單那幾欄也是文字');
  // 再多到要寫在新加的列上：牌價是數字、條碼開頭的 0 還在。
  const many = Array.from({ length: 60 }, (x, n) => ({ id: 'q' + String(n).padStart(2, '0'), barcode: '0' + n, name: '更多 ' + String(n).padStart(2, '0'), category: '新', price: n, promoId: null, createdAt: 9, updatedAt: 300 }));
  push(g, many.map(productDoc));
  assert.deepEqual(rowOf(g, 'q59').slice(0, 4), ['更多 59', '059', '新', 59]);
  assert.equal(typeof rowOf(g, 'q59')[COL.price], 'number');
  assert.equal(rowNo(g, 'q59'), 69);
  assertShape(g, 68, NAMES);
});

test('有勾選格的列比「商品 + 50 列」還多：換名單時，下拉選單一樣蓋滿有勾選格的列', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  sheet.getRange(55, 5, 26, 1).insertCheckboxes();         // 之前補過勾選格，補到第 80 列
  sheet.getRange(55, 7, 26, 1).insertCheckboxes();
  push(g, [promoDoc(Object.assign({}, B2G1, { name: '買 2 送 1', updatedAt: 200 }))]);
  assert.deepEqual(marked(sheet.checkboxes, 5), span(2, 80));
  assert.deepEqual(marked(sheet.validations, 6), span(2, 80));
  assert.equal(rowOf(g, 'b')[COL.promo], '買 2 送 1');
});

test('別台一次刪了兩個商品：拿掉的是那兩列，不是別的', () => {
  const g = drawn();
  push(g, [tombDoc('product', 'a', 300), tombDoc('product', 'c', 300)]);
  assert.deepEqual(shown(g).map((r) => r[7]), ['b']);
  assert.equal(g.sheets[SHEET].calls.deleteRow, 2);
  assertShape(g, 1, NAMES);
});

test('「常用」那一欄有一格不是勾選格了（例如從別的地方貼上蓋掉）：補回勾選格，下面原本的打勾還在', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  // 第 3 列的「常用」被貼成優惠那一欄的下拉選單與文字。
  delete sheet.checkboxes['3,5'];
  sheet.validations['3,5'] = sheet.validations['3,6'];
  sheet.cells[2][COL.star] = '買二送一';
  assert.equal(rowOf(g, 'b')[COL.star], true, '第 4 列（束口收納袋）原本就是常用');
  push(g, [productDoc(later(CUP, { price: 5 }))]);
  assert.deepEqual(g.ui.errors, []);
  assertShape(g, 3, NAMES);
  assert.equal(sheet.cells[2][COL.star], false, '那一格變回沒打勾的勾選格');
  assert.equal(rowOf(g, 'b')[COL.star], true);
  assert.equal(rowOf(g, 'c')[COL.price], 5);
});

test('每分鐘一次、沒有送資料的一般同步：一次都不讀寫跟上用的記號（就算有記號留著）；只送交易時只讀一次', () => {
  const g = drawn();
  g.failAt('setValues:' + SHEET, 1);
  push(g, [productDoc(later(TOTE, { price: 400 }))]);     // 留下記號
  assert.equal(g.props[FLAG], '1');
  let from = g.propOps.length;
  for (let n = 0; n < 5; n++) assert.equal(poll(g).ok, true);
  assert.deepEqual(g.propOps.slice(from).filter((op) => op.indexOf('FOLLOW') >= 0), []);
  // 和還沒有這個功能的時候比：一般同步讀寫指令碼屬性的次數沒有變多。
  const perPoll = (g.propOps.length - from) / 5;
  const plain = ready();
  from = plain.propOps.length;
  poll(plain);
  assert.equal(perPoll, plain.propOps.length - from);
  // 沒有記號的時候只送交易：讀一次記號，沒有就結束，不寫。
  const h = drawn();
  from = h.propOps.length;
  push(h, [saleDoc('s2', 6000)]);
  assert.deepEqual(h.propOps.slice(from).filter((op) => op.indexOf('FOLLOW') >= 0), ['get:' + FLAG]);
  // 送商品修改、一次就跟上：不讀記號，做完清一次。
  from = h.propOps.length;
  push(h, [productDoc(later(TOTE, { price: 400 }))]);
  assert.deepEqual(h.propOps.slice(from).filter((op) => op.indexOf('FOLLOW') >= 0), ['delete:' + FLAG]);
});
