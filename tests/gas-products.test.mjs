// 商品表在 Google 執行的那一段：「商品」分頁怎麼畫、選單的兩個動作（重新整理、把修改送到各台）。
// 用的是假的 Google 環境（tests/gas-fake.mjs，照文件寫的模型）；真的 Google 要部署後才試得到。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const SHEET = '商品';
const HEAD = ['品名', '條碼', '分類', '牌價', '常用', '優惠', '刪除', '編號', '原本的內容（請勿修改）', '優惠名單（請勿修改）'];
const COL = { name: 0, barcode: 1, category: 2, price: 3, star: 4, promo: 5, del: 6, id: 7, base: 8 };
const LIST = 10;          // 優惠名單從第 1 列的這一格開始往右放（K1）
const SPARE = 50;
const REFRESH = '商品表：重新整理｜';
const SEND = '商品表：把修改送到各台｜';

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const POUCH = { id: 'b', barcode: '', name: '束口收納袋', category: '收納', price: 880, promoId: 'p1', star: true, createdAt: 2, updatedAt: 100 };
const CUP = { id: 'c', barcode: '4710000000003', name: '隨行杯', category: '', price: 0, createdAt: 3, updatedAt: 100 };
const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
const OFF = { id: 'p2', name: '每滿 $1,000 折 $100', type: 'threshold', scope: 'all', min: 1000, off: 100, createdAt: 11, updatedAt: 11 };
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name + ' $' + p.price });
const promoDoc = (p) => ({ k: 'promo', i: p.id, a: p.updatedAt, v: p, s: p.name });
const SALE = { k: 'sale', i: 's1', a: 5000, s: 'N1 $350', v: { id: 's1', no: 'N1', time: 5000, day: '2026-01-01', total: 350, subtotal: 350, discount: 0, payMethod: '現金', paid: 350, change: 0,
  voided: false, voidedAt: null, items: [{ productId: 'a', barcode: '', name: '帆布提袋', category: '', price: 350, qty: 1, subtotal: 350, discount: 0, gift: 0 }] } };
const STOCK = { k: 'stock', i: 'a', a: 100, s: '庫存 20', v: { base: 20, baseAt: 100 } };

const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const sync = (g, extra) => ask(g, Object.assign({ op: 'sync', device: D1, since: 0 }, extra || {}));
// 裝置上傳一批資料（一次最多 100 份，多的分批）。
// 這個檔案測的是選單的兩個動作在「表還是舊的樣子」時對不對（自動跟上這一次沒做成、或線上部署的還是舊版小程式時就是這樣），
// 所以這裡讓自動跟上先不做：模擬前面有別台在同步、等鎖等了很久，所以留給下一次；留下的記號也拿掉。
// 自動跟上本身的測試在 tests/gas-follow.test.mjs。
function push(g, docs) {
  g.lock.wait = 9000;
  try {
    for (let at = 0; at < docs.length; at += 100) assert.equal(sync(g, { docs: docs.slice(at, at + 100), limit: 1 }).ok, true);
  } finally {
    g.lock.wait = 0;
    delete g.props.FOLLOW_pos;
  }
}

// 設定好、有一台已核准的裝置；log 裡有三個商品、兩個優惠、一筆庫存、一筆交易。
function ready(options, docs) {
  const g = loadScript(options);
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  push(g, docs || [productDoc(TOTE), productDoc(POUCH), productDoc(CUP), promoDoc(B2G1), promoDoc(OFF), STOCK, SALE]);
  return g;
}
// 擁有人從選單按一個動作；answers 是他在詢問視窗的回答（true＝是、false＝否、'close'＝按叉叉；也可以是一個函式，
// 表示「視窗開著的這段時間發生了這些事」，函式回傳的才是回答）。
function press(g, fn, answers) {
  (answers || []).forEach((one) => g.ui.answers.push(one));
  g.api[fn]();
  assert.equal(g.ui.answers.length, 0, '排好的回答都用到了（多一個或少一個視窗都算錯）');
}
const lastAlert = (g) => g.ui.alerts[g.ui.alerts.length - 1];
const logRows = (g) => g.sheets.log.cells.slice(1);
const text = (v) => (v === undefined ? '' : v);
// 表上有商品的那幾列（有編號的），只看前 8 格。
const shown = (g) => g.sheets[SHEET].cells.slice(1).filter((r) => r && r[COL.id]).map((r) => r.slice(0, 8).map(text));
const rowOf = (g, id) => g.sheets[SHEET].cells.find((r, n) => n > 0 && r && r[COL.id] === id);
// 第 n 個預留的空列（從 0 起算）；商品有 count 個。
const spare = (g, count, n) => {
  const cells = g.sheets[SHEET].cells;
  while (cells.length < 2 + count + n) cells.push([]);
  return cells[1 + count + n];
};
const formatOf = (sheet, row, col) => {
  for (let n = sheet.formats.length - 1; n >= 0; n--) {
    const f = sheet.formats[n];
    if (row >= f.row && row < f.row + f.rows && col >= f.col && col < f.col + f.cols) return f.format;
  }
  return undefined;
};
// 畫好的表（先按一次重新整理）。
function drawn(options, docs) {
  const g = ready(options, docs);
  press(g, 'productsRefresh');
  return g;
}

test('選單「商品表」底下有三個動作：重新整理、把修改送到各台、新增公司', () => {
  const g = ready();
  g.api.onOpen();
  const item = g.ui.menus[0].items.find((one) => one[0] === '商品表');
  assert.ok(item, '選單裡有「商品表」');
  assert.deepEqual(item[1], [['重新整理（各台改的帶回來）', 'productsRefresh'], ['把修改送到各台', 'productsSend'], ['新增公司', 'productsAddVendor']]);
});

test('重新整理（第一次）：建立「商品」分頁，一列一個商品，照分類、品名排；庫存與交易不在裡面；log 不動', () => {
  const g = ready();
  const before = JSON.stringify(g.sheets.log.cells);
  press(g, 'productsRefresh');
  const sheet = g.sheets[SHEET];
  assert.ok(sheet, '有「商品」分頁');
  assert.deepEqual(sheet.cells[0].slice(0, 10), HEAD);
  assert.equal(sheet.frozen, 1);
  assert.deepEqual(shown(g), [
    ['隨行杯', '4710000000003', '', 0, false, '', false, 'c'],
    ['帆布提袋', '4710000000001', '提袋', 350, false, '', false, 'a'],
    ['束口收納袋', '', '收納', 880, true, '買二送一', false, 'b']
  ]);
  assert.deepEqual(JSON.parse(rowOf(g, 'b')[COL.base]), { n: '束口收納袋', b: '', c: '收納', p: 880, s: true, o: '買二送一' });
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(g.book.active, sheet, '畫完跳到這個分頁');
  assert.deepEqual(g.ui.alerts, [REFRESH + '「商品」分頁現在是各台最新的樣子，共 3 個商品。'
    + '\n\n在表上改完之後，要從選單按「商品表 → 把修改送到各台」才會生效。']);
  assert.equal(g.ui.dialogs.length, 0, '不用自己做的視窗');
  assert.equal(g.lock.held, 0);
});

test('分頁的樣子：常用與刪除是勾選格；優惠是下拉選單，來源是第一列右邊隱藏的優惠名單（凍結的第一列不會被排序打亂）；商品下面留 50 列給新商品', () => {
  const g = drawn();
  const sheet = g.sheets[SHEET];
  const boxes = Object.keys(sheet.checkboxes);
  const inCol = (col) => boxes.filter((key) => key.split(',')[1] === String(col)).map((key) => Number(key.split(',')[0])).sort((x, y) => x - y);
  const want = Array.from({ length: 3 + SPARE }, (x, n) => n + 2);
  assert.deepEqual(inCol(5), want, '常用：商品 3 列加預留 50 列');
  assert.deepEqual(inCol(7), want, '刪除：一樣');
  assert.equal(boxes.length, want.length * 2, '別的欄沒有勾選格');
  // 優惠名單放在第 1 列，從 K 欄往右，照名稱排；下拉選單指到它。
  assert.deepEqual(sheet.cells[0].slice(LIST), ['每滿 $1,000 折 $100', '買二送一']);
  const rule = sheet.validations['2,6'];
  assert.deepEqual(rule, { list: { sheet: SHEET, row: 1, col: 11, rows: 1, cols: 2 }, dropdown: true, allowInvalid: false });
  assert.equal(sheet.validations[(1 + 3 + SPARE) + ',6'], rule, '預留的最後一列也有');
  assert.equal(sheet.validations[(2 + 3 + SPARE) + ',6'], undefined);
  assert.equal(Object.keys(sheet.validations).length, 3 + SPARE);
  // 剛好用到的欄數（右邊沒用到的欄刪掉）；編號、原本的內容、優惠名單都隱藏。
  assert.equal(sheet.maxCols, 12);
  assert.deepEqual(sheet.hiddenCols, { 8: true, 9: true, 10: true, 11: true, 12: true });
  // 這一頁是給人改的：不加「編輯前先提醒」（整列搬動、排序都會碰到隱藏欄，每次都跳警告只會讓人習慣按掉）。
  assert.equal(sheet.rangeProtections.length + sheet.protections.length, 0);
  assert.match(sheet.notes['1,1'], /把修改送到各台/);
  // 預留的列：只有沒勾的勾選格，讀的時候當成空白。
  assert.deepEqual(Array.from({ length: 9 }, (x, n) => text(sheet.cells[1 + 3][n])), ['', '', '', '', false, '', false, '', '']);
  assert.equal(sheet.cells.length, 1 + 3 + SPARE);
  // 文字欄是純文字（條碼不會被當成數字）、牌價是數字、勾選格不設成文字。
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((col) => formatOf(sheet, 2, col)), ['@', '@', '@', '#,##0', undefined, '@', undefined, '@', '@']);
  assert.equal(formatOf(sheet, 1, 11), '@');
  assert.equal(formatOf(sheet, 900, 2), '@', '預留列以下也一樣（貼很多列進來時條碼才不會變數字）');
});

test('重新整理（之後）：照表上原本的順序；各台改的帶回來；各台新增的接在最後；各台刪掉的拿掉；勾選格、下拉選單、優惠名單的欄數跟著變', () => {
  const g = drawn();
  // 擁有人把表上的列換了順序（整列一起搬）。
  const cells = g.sheets[SHEET].cells;
  const moved = cells.splice(3, 1)[0];
  cells.splice(1, 0, moved);
  assert.deepEqual(shown(g).map((r) => r[7]), ['b', 'c', 'a']);
  // 裝置那邊：改了牌價、加了一個新商品、刪掉一個、多了一個優惠。
  push(g, [
    productDoc(Object.assign({}, TOTE, { price: 360, updatedAt: 200 })),
    productDoc({ id: 'd', barcode: '', name: '明信片', category: '紙品', price: 20, createdAt: 4, updatedAt: 200 }),
    { k: 'product', i: 'c', a: 300, d: 1, s: '已刪除' },
    promoDoc({ id: 'p3', name: '全館 9 折', type: 'percent', scope: 'all', pay: 90, createdAt: 12, updatedAt: 12 })
  ]);
  press(g, 'productsRefresh');
  assert.deepEqual(shown(g), [
    ['束口收納袋', '', '收納', 880, true, '買二送一', false, 'b'],
    ['帆布提袋', '4710000000001', '提袋', 360, false, '', false, 'a'],
    ['明信片', '', '紙品', 20, false, '', false, 'd']
  ]);
  assert.match(lastAlert(g), /共 3 個商品/);
  const sheet = g.sheets[SHEET];
  assert.deepEqual(sheet.cells[0].slice(LIST), ['全館 9 折', '每滿 $1,000 折 $100', '買二送一']);
  assert.deepEqual(sheet.validations['2,6'].list, { sheet: SHEET, row: 1, col: 11, rows: 1, cols: 3 });
  assert.equal(sheet.maxCols, 13);
  assert.deepEqual(Object.keys(sheet.hiddenCols).map(Number), [8, 9, 10, 11, 12, 13]);
  assert.equal(Object.keys(sheet.checkboxes).length, (3 + SPARE) * 2);
  assert.equal(sheet.cells.length, 1 + 3 + SPARE);
  // 優惠變少：名單縮短，多出來的欄刪掉，沒有殘留的舊名稱。
  push(g, [{ k: 'promo', i: 'p3', a: 400, d: 1, s: '已刪除' }, { k: 'promo', i: 'p2', a: 400, d: 1, s: '已刪除' }]);
  press(g, 'productsRefresh');
  assert.deepEqual(sheet.cells[0].slice(LIST), ['買二送一']);
  assert.equal(sheet.maxCols, 11);
  assert.deepEqual(sheet.validations['2,6'].list, { sheet: SHEET, row: 1, col: 11, rows: 1, cols: 1 });
  assert.deepEqual(Object.keys(sheet.hiddenCols).map(Number), [8, 9, 10, 11]);
  // 連最後一個優惠也刪了：名單清空（那一格還在，但沒有字），下拉選單拿掉，原本掛著優惠的商品那一格變空白。
  push(g, [{ k: 'promo', i: 'p1', a: 500, d: 1, s: '已刪除' }]);
  press(g, 'productsRefresh');
  assert.equal(text(sheet.cells[0][LIST]), '');
  assert.equal(sheet.maxCols, 11);
  assert.equal(Object.keys(sheet.validations).length, 0);
  assert.equal(rowOf(g, 'b')[COL.promo], '');
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有要送的修改。');
});

test('商品變少的時候：下面多出來的舊列、舊的勾選格與下拉選單都清掉', () => {
  const g = drawn();
  push(g, [{ k: 'product', i: 'a', a: 300, d: 1, s: '已刪除' }, { k: 'product', i: 'b', a: 300, d: 1, s: '已刪除' }]);
  press(g, 'productsRefresh');
  const sheet = g.sheets[SHEET];
  assert.deepEqual(shown(g).map((r) => r[7]), ['c']);
  assert.equal(sheet.cells.length, 1 + 1 + SPARE);
  assert.equal(Object.keys(sheet.checkboxes).length, (1 + SPARE) * 2);
  assert.equal(Object.keys(sheet.validations).length, 1 + SPARE);
  assert.equal(sheet.checkboxes[(2 + 1 + SPARE) + ',5'], undefined);
});

test('重新整理時表上有還沒送出的修改：先問；回答「否」表上原樣留著，回答「是」才改回各台現在的樣子', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  spare(g, 3, 0)[COL.name] = '新商品';
  spare(g, 3, 0)[COL.price] = 10;
  press(g, 'productsRefresh', [false]);
  assert.equal(lastAlert(g), REFRESH + '表上有 2 列改了還沒送到各台。重新整理會放棄這些修改，改回各台現在的樣子。要繼續嗎？');
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(spare(g, 3, 0)[COL.name], '新商品');
  press(g, 'productsRefresh', ['close']);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  press(g, 'productsRefresh', [true]);
  assert.equal(rowOf(g, 'a')[COL.price], 350);
  assert.deepEqual(shown(g).map((r) => r[7]), ['c', 'a', 'b']);
  assert.equal(text(spare(g, 3, 0)[COL.name]), '', '沒送出的新列清掉了');
  assert.match(lastAlert(g), /共 3 個商品/);
});

test('重新整理的詢問視窗開著的時候，分頁的第一列被改了：不重畫，說明原因', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  press(g, 'productsRefresh', [() => { g.sheets[SHEET].cells[0][COL.name] = '我把標題改了'; return true; }]);
  assert.equal(lastAlert(g), REFRESH + '沒有完成：「商品」分頁的第一列被改過。表上的內容沒有動。');
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(g.sheets[SHEET].cells[0][COL.name], '我把標題改了');
  assert.equal(g.lock.held, 0);
});

test('把修改送到各台：先列出這一次會改什麼，回答「是」才送——寫進 log 最後，裝置下次同步就收到；表上重畫成送出後的樣子', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'a')[COL.price] = 400;
  rowOf(g, 'a')[COL.star] = true;
  rowOf(g, 'c')[COL.promo] = '每滿 $1,000 折 $100';
  const fresh = spare(g, 3, 0);
  fresh[COL.name] = '明信片';
  fresh[COL.barcode] = 4710000000099;        // 試算表把條碼當成數字
  fresh[COL.category] = '紙品';
  fresh[COL.price] = 20;
  const before = Date.now();
  press(g, 'productsSend', [true]);
  assert.deepEqual(g.ui.alerts.slice(-2), [
    SEND + '這一次會送到各台：修改 2 個、新增 1 個。'
      + '\n\n修改：\n・隨行杯：優惠 （沒有） → 每滿 $1,000 折 $100\n・帆布提袋：牌價 $350 → $400、設成常用'
      + '\n\n新增：\n・明信片 $20\n\n要送出嗎？',
    SEND + '已經送出：修改 2 個、新增 1 個。各台下次同步（大約一分鐘內）就會更新。'
  ]);
  // log 多了三列，「裝置」欄寫「表」，流水號接著編。
  const added = logRows(g).slice(at);
  assert.equal(added.length, 3);
  assert.deepEqual(added.map((r) => [r[0], r[2], r[3]]), [[String(at + 1), '表', 'product'], [String(at + 2), '表', 'product'], [String(at + 3), '表', 'product']]);
  assert.match(added[0][1], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, '時間照試算表的時區寫（細節在 tests/gas-log-time.test.mjs）');
  // 裝置從上次的位置往下收：拿到三份商品。
  const got = sync(g, { since: at });
  assert.equal(got.ok, true);
  const byName = {};
  got.docs.forEach((d) => { byName[d.v.name] = d; });
  assert.ok(byName['帆布提袋'].a >= before);
  assert.deepEqual(byName['帆布提袋'].v, Object.assign({}, TOTE, { price: 400, star: true, updatedAt: byName['帆布提袋'].a }));
  assert.equal(byName['隨行杯'].v.promoId, 'p2');
  const card = byName['明信片'].v;
  assert.match(card.id, /^g[0-9a-f]{19}$/);
  assert.deepEqual(card, { id: card.id, createdAt: card.createdAt, updatedAt: card.createdAt, barcode: '4710000000099', name: '明信片', price: 20, category: '紙品', promoId: null });
  // 表上：照原本的順序，新商品在它被打進去的位置，有編號；沒有還沒送出的修改。
  assert.deepEqual(shown(g), [
    ['隨行杯', '4710000000003', '', 0, false, '每滿 $1,000 折 $100', false, 'c'],
    ['帆布提袋', '4710000000001', '提袋', 400, true, '', false, 'a'],
    ['束口收納袋', '', '收納', 880, true, '買二送一', false, 'b'],
    ['明信片', '4710000000099', '紙品', 20, false, '', false, card.id]
  ]);
  assert.equal(g.sheets[SHEET].cells.length, 1 + 4 + SPARE);
  assert.equal(g.lock.held, 0);
  // 馬上再按一次：沒有東西要送，也不會問。
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有要送的修改。');
  assert.equal(logRows(g).length, at + 3);
});

test('確認視窗回答「否」或按叉叉：什麼都不送，表上的修改原樣留著', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'a')[COL.price] = 400;
  const sheetBefore = JSON.stringify(g.sheets[SHEET].cells);
  press(g, 'productsSend', [false]);
  press(g, 'productsSend', ['close']);
  assert.equal(logRows(g).length, at);
  assert.equal(JSON.stringify(g.sheets[SHEET].cells), sheetBefore);
  assert.match(lastAlert(g), /要送出嗎？$/, '問完就結束，沒有再跳別的視窗');
});

test('送出時別台同時改了同一個商品的另一欄：兩邊的修改都留下；別台新增的商品也一起畫到表上', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  push(g, [productDoc(Object.assign({}, TOTE, { category: '袋子', updatedAt: 200 })),
    productDoc({ id: 'd', barcode: '', name: '明信片', category: '紙品', price: 20, createdAt: 4, updatedAt: 200 })]);
  const at = logRows(g).length;
  press(g, 'productsSend', [true]);
  assert.equal(lastAlert(g), SEND + '已經送出：修改 1 個。各台下次同步（大約一分鐘內）就會更新。');
  const doc = sync(g, { since: at }).docs[0];
  assert.equal(doc.v.category, '袋子');
  assert.equal(doc.v.price, 400);
  assert.deepEqual(shown(g).map((r) => [r[0], r[2], r[3]]), [['隨行杯', '', 0], ['帆布提袋', '袋子', 400], ['束口收納袋', '收納', 880], ['明信片', '紙品', 20]]);
});

test('確認視窗開著的時候，裝置同步進來別的資料（交易、別的商品）：照樣送出剛才確認的內容', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  press(g, 'productsSend', [() => {
    push(g, [Object.assign({}, SALE, { i: 's2', v: Object.assign({}, SALE.v, { id: 's2', no: 'N2' }) }), productDoc(Object.assign({}, POUCH, { price: 900, updatedAt: 250 }))]);
    return true;
  }]);
  assert.match(lastAlert(g), /已經送出：修改 1 個。/);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.equal(rowOf(g, 'b')[COL.price], 900, '重畫的時候，別台剛改的也帶回來了');
});

test('確認視窗開著的時候，表上的內容又被改了：和剛才列出來的不一樣，所以不送，請擁有人再按一次', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'a')[COL.price] = 400;
  press(g, 'productsSend', [() => { rowOf(g, 'a')[COL.price] = 4000; return true; }]);
  assert.equal(lastAlert(g), SEND + '這段時間表上或各台的資料有變動，和剛才列出來的不一樣。沒有送出任何東西，請再按一次。');
  assert.equal(logRows(g).length, at);
  assert.equal(rowOf(g, 'a')[COL.price], 4000, '表上的修改還在');
  // 視窗開著的時候別台把同一個商品刪了：一樣不送，並且說明原因。
  const h = drawn();
  rowOf(h, 'a')[COL.price] = 400;
  press(h, 'productsSend', [() => { push(h, [{ k: 'product', i: 'a', a: 300, d: 1, s: '已刪除' }]); return true; }]);
  assert.match(lastAlert(h), /第 3 列：這個商品已經被刪掉了，請先按「重新整理」/);
  assert.equal(logRows(h).filter((r) => r[2] === '表').length, 0);
});

test('確認視窗放著超過兩分鐘才回答：為了保險不送，請擁有人從選單再按一次', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'a')[COL.price] = 400;
  press(g, 'productsSend', [{ answer: true, waitMs: 2 * 60 * 1000 + 1 }]);
  assert.equal(lastAlert(g), SEND + '等得比較久，為了保險這一次先不做。沒有送出任何東西，請從選單再按一次。');
  assert.equal(logRows(g).length, at);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
});

test('有地方填錯：一列一列寫出來，而且全部都不送（也不問要不要送）；表上原樣留著讓擁有人改', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'a')[COL.price] = 400;                       // 這一列沒問題
  rowOf(g, 'b')[COL.name] = '';
  rowOf(g, 'c')[COL.barcode] = '4710000000001';         // 和帆布提袋一樣
  spare(g, 3, 0)[COL.name] = '沒有價錢的';
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '有 3 個地方要先改，這一次全部都沒有送出：'
    + '\n\n第 2 列：條碼 4710000000001 已經用在「帆布提袋」\n第 4 列：請填品名\n第 5 列：牌價請填 0 到 9,999,999 的整數'
    + '\n\n改好之後再按一次。');
  assert.equal(logRows(g).length, at);
  assert.equal(rowOf(g, 'a')[COL.price], 400, '表上的修改還在');
  assert.equal(spare(g, 3, 0)[COL.name], '沒有價錢的');
  assert.equal(g.lock.held, 0);
});

test('只選了看得到的欄位去排序（隱藏的編號沒有跟著動）：擋下來並說明怎麼辦，什麼都不送', () => {
  const g = drawn();
  const at = logRows(g).length;
  const rows = g.sheets[SHEET].cells.slice(1, 4);
  const seen = rows.map((r) => r.slice(0, 7));
  [2, 0, 1].forEach((src, n) => { for (let col = 0; col < 7; col++) rows[n][col] = seen[src][col]; });
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '這一次全部都沒有送出：\n\n有 3 列的內容和別列原本的內容對調了（第 2、3、4 列）：看起來表上的列被搬動過，但隱藏的編號沒有跟著動。'
    + '請先按「重新整理」；之後要換順序，請整列一起搬（拖曳最左邊的列號），或用選單「資料 → 排序工作表」。');
  assert.equal(logRows(g).length, at);
  // 照說明先重新整理（會問要不要放棄表上的修改），表就回到對的樣子。
  press(g, 'productsRefresh', [true]);
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有要送的修改。');
});

test('勾了刪除：確認視窗把要刪的排在最前面、寫明各台都會刪掉；回答「是」才送出刪除記號，表上那一列拿掉', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'c')[COL.del] = true;
  rowOf(g, 'a')[COL.del] = true;
  rowOf(g, 'b')[COL.price] = 900;
  press(g, 'productsSend', [false]);
  assert.equal(lastAlert(g), SEND + '這一次會送到各台：修改 1 個、刪除 2 個。'
    + '\n\n刪除（各台都會刪掉這個商品，以前的交易紀錄不受影響）：\n・隨行杯\n・帆布提袋'
    + '\n\n修改：\n・束口收納袋：牌價 $880 → $900\n\n要送出嗎？');
  assert.equal(logRows(g).length, at);
  assert.equal(rowOf(g, 'c')[COL.del], true, '勾還在');
  press(g, 'productsSend', [true]);
  assert.equal(lastAlert(g), SEND + '已經送出：修改 1 個、刪除 2 個。各台下次同步（大約一分鐘內）就會更新。');
  const got = sync(g, { since: at }).docs;
  assert.deepEqual(got.map((d) => [d.k, d.i, d.d]), [['product', 'c', 1], ['product', 'a', 1], ['product', 'b', undefined]]);
  assert.deepEqual(shown(g).map((r) => r[7]), ['b']);
  assert.equal(g.sheets[SHEET].cells.length, 1 + 1 + SPARE);
});

test('新打的一列勾了刪除：不問、不送，當作沒有這一列', () => {
  const g = drawn();
  const at = logRows(g).length;
  const fresh = spare(g, 3, 0);
  fresh[COL.name] = '打錯的';
  fresh[COL.price] = 5;
  fresh[COL.del] = true;
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有要送的修改。');
  assert.equal(logRows(g).length, at);
});

test('有裝置正在同步（鎖被占著）：兩個動作都不做，說明原因，表與 log 都沒動', () => {
  const g = drawn();
  rowOf(g, 'a')[COL.price] = 400;
  const before = JSON.stringify([g.sheets.log.cells, g.sheets[SHEET].cells]);
  g.lock.busy = true;
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有完成：有裝置正在同步，請過一分鐘再試一次。沒有送出任何東西，表上的修改還在。');
  press(g, 'productsRefresh', [true]);
  assert.equal(lastAlert(g), REFRESH + '沒有完成：有裝置正在同步，請過一分鐘再試一次。表上的內容沒有動。');
  g.lock.busy = false;
  assert.equal(JSON.stringify([g.sheets.log.cells, g.sheets[SHEET].cells]), before);
  assert.equal(g.lock.held, 0);
  assert.equal(g.ui.errors.length, 2, '原因也記在執行紀錄');
  // 回答了「是」之後才被占住：一樣沒有送出。
  press(g, 'productsSend', [() => { g.lock.busy = true; return true; }]);
  assert.equal(lastAlert(g), SEND + '沒有完成：有裝置正在同步，請過一分鐘再試一次。沒有送出任何東西，表上的修改還在。');
  g.lock.busy = false;
  assert.equal(JSON.stringify([g.sheets.log.cells, g.sheets[SHEET].cells]), before);
});

test('還沒執行 setup、還沒有「商品」分頁、有一個同名但第一列不一樣的分頁：不做，說明要怎麼辦', () => {
  const none = loadScript();
  none.api.productsRefresh();
  none.api.productsSend();
  assert.deepEqual(none.ui.alerts, ['還沒執行 setup。請到「擴充功能 → Apps Script」執行 setup。', '還沒執行 setup。請到「擴充功能 → Apps Script」執行 setup。']);

  const g = ready();
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '還沒有「商品」分頁。請先從選單按「商品表 → 重新整理」。');

  const NOT_OURS = '已經有一個叫「商品」的分頁，但第一列和這裡建立的不一樣（可能是你自己的分頁，或是欄位被移動、刪除過）。'
    + '請把那個分頁改成別的名字，再按一次「商品表 → 重新整理」，就會建立新的。';
  const other = ready();
  const mine = other.book.insertSheet(SHEET);
  mine.getRange(1, 1, 2, 2).setValues([['我自己的表', '隨便'], ['不要動', '我']]);
  const before = JSON.stringify(mine.cells);
  press(other, 'productsRefresh');
  assert.equal(lastAlert(other), REFRESH + NOT_OURS);
  press(other, 'productsSend');
  assert.equal(lastAlert(other), SEND + NOT_OURS);
  assert.equal(JSON.stringify(mine.cells), before);
  // 我們的表被刪掉一欄（剩不到該有的欄數）、或標題被改：一樣不動它。
  const cut = drawn();
  cut.sheets[SHEET].cells[0][COL.price] = '售價';
  press(cut, 'productsSend');
  assert.equal(lastAlert(cut), SEND + NOT_OURS);
  press(cut, 'productsRefresh');
  assert.equal(lastAlert(cut), REFRESH + NOT_OURS);
});

test('已經有一個叫「商品」、但完全空白的分頁：直接拿來用', () => {
  const g = ready();
  g.book.insertSheet(SHEET);
  press(g, 'productsRefresh');
  assert.match(lastAlert(g), /共 3 個商品/);
  assert.deepEqual(shown(g).map((r) => r[7]), ['c', 'a', 'b']);
});

test('一個優惠都沒有：優惠欄沒有下拉選單；在那一欄打字，送出時會說沒有這個優惠', () => {
  const g = drawn(undefined, [productDoc(TOTE)]);
  const sheet = g.sheets[SHEET];
  assert.equal(Object.keys(sheet.validations).length, 0);
  assert.equal(sheet.maxCols, 11);
  assert.equal(text(sheet.cells[0][LIST]), '');
  rowOf(g, 'a')[COL.promo] = '買二送一';
  press(g, 'productsSend');
  assert.match(lastAlert(g), /第 2 列：沒有叫「買二送一」的優惠/);
});

test('一個商品都沒有：一樣建立分頁，只有標題與預留的空列；直接打新商品就可以送', () => {
  const g = drawn(undefined, [promoDoc(B2G1)]);
  assert.match(lastAlert(g), /共 0 個商品/);
  assert.equal(g.sheets[SHEET].cells.length, 1 + SPARE);
  const fresh = spare(g, 0, 0);
  fresh[COL.name] = '第一個商品';
  fresh[COL.price] = '１２０';
  fresh[COL.promo] = '買二送一';
  press(g, 'productsSend', [true]);
  assert.match(lastAlert(g), /已經送出：新增 1 個。/);
  assert.deepEqual(shown(g).map((r) => r.slice(0, 6)), [['第一個商品', '', '', 120, false, '買二送一']]);
});

test('貼了很多新商品（超過預留的 50 列、沒有勾選格的列也算）：全部送出；表的列數不夠會自己加', () => {
  const g = drawn();
  const at = logRows(g).length;
  g.sheets[SHEET].insertRowsAfter(1000, 1000);          // 擁有人按了最下面的「新增 1000 列」
  for (let n = 0; n < 1100; n++) {
    const row = spare(g, 3, n);
    row[COL.name] = '新品 ' + (n + 1);
    row[COL.barcode] = String(4719000000000 + n);
    row[COL.price] = n;
  }
  press(g, 'productsSend', [true]);
  assert.match(lastAlert(g), /已經送出：新增 1,100 個。/);
  assert.equal(logRows(g).length, at + 1100);
  const sheet = g.sheets[SHEET];
  assert.equal(shown(g).length, 1103);
  assert.equal(sheet.cells.length, 1 + 1103 + SPARE);
  assert.ok(sheet.maxRows >= 1 + 1103 + SPARE);
  assert.equal(Object.keys(sheet.checkboxes).length, (1103 + SPARE) * 2);
  assert.equal(sheet.cells[1103][COL.name], '新品 1100');
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有要送的修改。');
});

test('裝置那邊有一千多個商品：重新整理時分頁的列數不夠會自己加，每一個都畫得出來', () => {
  const many = [];
  for (let n = 1; n <= 1020; n++) many.push(productDoc({ id: 'm' + n, barcode: '', name: '商品 ' + String(n).padStart(4, '0'), category: '', price: n, createdAt: 1, updatedAt: 100 }));
  const g = ready(undefined, many);
  press(g, 'productsRefresh');
  assert.equal(lastAlert(g), REFRESH + '「商品」分頁現在是各台最新的樣子，共 1,020 個商品。\n\n在表上改完之後，要從選單按「商品表 → 把修改送到各台」才會生效。');
  const sheet = g.sheets[SHEET];
  assert.equal(shown(g).length, 1020);
  assert.ok(sheet.maxRows >= 1 + 1020 + SPARE, '列數 ' + sheet.maxRows);
  assert.equal(sheet.cells.length, 1 + 1020 + SPARE);
  assert.equal(sheet.cells[1020][COL.name], '商品 1020');
  assert.equal(formatOf(sheet, sheet.maxRows, 2), '@', '新加的列也是純文字');
});

test('品名、條碼、優惠名稱開頭是 = + - @ 或單引號：寫進格子前補一個空白，不會被試算表當成公式；讀回來和原本一樣，不算修改', () => {
  const risky = [
    productDoc({ id: 'r1', barcode: '+886', name: '=SUM(A1:A9)', category: '-特價', price: 10, promoId: 'px', createdAt: 1, updatedAt: 100 }),
    productDoc({ id: 'r2', barcode: '', name: "'引號開頭", category: '@店內', price: 20, createdAt: 1, updatedAt: 100 }),
    promoDoc({ id: 'px', name: '+1 優惠', type: 'bxgy', scope: 'marked', buy: 1, free: 1, createdAt: 1, updatedAt: 100 })
  ];
  const g = drawn(undefined, risky);
  const sheet = g.sheets[SHEET];
  const r1 = rowOf(g, 'r1');
  assert.deepEqual(r1.slice(0, 6), [' =SUM(A1:A9)', ' +886', ' -特價', 10, false, ' +1 優惠']);
  assert.deepEqual(rowOf(g, 'r2').slice(0, 3), [" '引號開頭", '', ' @店內']);
  assert.equal(sheet.cells[0][LIST], ' +1 優惠');
  const starts = sheet.cells.slice(1, 3).map((r) => r.slice(0, 9).filter((v) => typeof v === 'string' && v !== '').map((v) => v.charAt(0)));
  assert.ok(starts.every((list) => list.every((ch) => '=+-@\''.indexOf(ch) < 0)), JSON.stringify(starts));
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有要送的修改。');
  // 改別的欄位：這些開頭特別的內容原樣留著。
  r1[COL.price] = 15;
  press(g, 'productsSend', [true]);
  const doc = sync(g, { since: logRows(g).length - 1 }).docs[0];
  assert.deepEqual([doc.v.name, doc.v.barcode, doc.v.category, doc.v.promoId, doc.v.price], ['=SUM(A1:A9)', '+886', '-特價', 'px', 15]);
});

test('寫進 log 的時候出錯：說沒有送出任何東西、原因記在執行紀錄；log 沒有多出半套資料，表上的修改還在', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'a')[COL.price] = 400;
  g.failAt('setValues:log', 1);
  press(g, 'productsSend', [true]);
  assert.equal(lastAlert(g), SEND + '沒有完成：測試故意讓這一步失敗：setValues:log。沒有送出任何東西，表上的修改還在。');
  assert.equal(logRows(g).length, at);
  assert.equal(rowOf(g, 'a')[COL.price], 400);
  assert.match(g.ui.errors[0], /商品表沒有完成/);
  assert.equal(g.lock.held, 0);
});

test('已經寫進 log、重畫表的時候才出錯：明說修改已經送出、請重新整理；沒重新整理就再按一次，也不會重複送', () => {
  const g = drawn();
  const at = logRows(g).length;
  rowOf(g, 'a')[COL.price] = 400;
  const fresh = spare(g, 3, 0);
  fresh[COL.name] = '明信片';
  fresh[COL.price] = 20;
  g.failAt('deleteColumns:' + SHEET, 1);
  // 多一個優惠，重畫時欄數會變——讓重畫在還沒清掉舊內容之前就失敗（最壞的情況：表上看起來像還沒送）。
  press(g, 'productsSend', [() => { push(g, [{ k: 'promo', i: 'p2', a: 400, d: 1, s: '已刪除' }]); return true; }]);
  assert.equal(lastAlert(g), SEND + '沒有完成：測試故意讓這一步失敗：deleteColumns:' + SHEET + '。修改已經送到各台了，只是表上還沒更新：請按「商品表 → 重新整理」。');
  assert.equal(logRows(g).filter((r) => r[2] === '表').length, 2, '資料其實已經送出');
  assert.equal(spare(g, 3, 0)[COL.name], '明信片', '表還是舊的樣子');
  // 沒照說明做、直接再按一次送出：新的那一列被擋下來，不會多出第二個「明信片」。
  press(g, 'productsSend');
  assert.match(lastAlert(g), /第 5 列：已經有一樣的商品「明信片」（品名、分類、牌價都相同）。如果是剛才送出沒有完成，請先按「重新整理」/);
  assert.equal(logRows(g).filter((r) => r[2] === '表').length, 2);
  // 照說明重新整理（表上看起來有沒送出的修改，所以會先問）。
  press(g, 'productsRefresh', [true]);
  assert.deepEqual(shown(g).map((r) => [r[0], r[3]]), [['隨行杯', 0], ['帆布提袋', 400], ['束口收納袋', 880], ['明信片', 20]]);
  press(g, 'productsSend');
  assert.equal(lastAlert(g), SEND + '沒有要送的修改。');
  assert.equal(logRows(g).length, at + 3, 'log 只多了優惠的刪除記號和那兩份商品');
});

test('重新整理畫到一半出錯：說明再按一次；再按一次就畫好', () => {
  const g = drawn();
  push(g, [productDoc(Object.assign({}, TOTE, { price: 360, updatedAt: 200 }))]);
  g.failAt('setValues:' + SHEET, 2);
  press(g, 'productsRefresh');
  assert.equal(lastAlert(g), REFRESH + '沒有完成：測試故意讓這一步失敗：setValues:' + SHEET + '。請再按一次「商品表 → 重新整理」。');
  assert.equal(g.lock.held, 0);
  press(g, 'productsRefresh');
  assert.deepEqual(shown(g).map((r) => [r[7], r[3]]), [['c', 0], ['a', 360], ['b', 880]]);
  assert.equal(Object.keys(g.sheets[SHEET].checkboxes).length, (3 + SPARE) * 2);
});

test('寄賣那一套的分頁不受影響：兩個動作只讀寫 POS 的 log 與「商品」分頁', () => {
  const g = drawn();
  const stockLog = JSON.stringify(g.sheets['stock-log'].cells);
  const devices = JSON.stringify(g.sheets['裝置-POS'].cells);
  rowOf(g, 'a')[COL.price] = 400;
  press(g, 'productsSend', [true]);
  assert.equal(JSON.stringify(g.sheets['stock-log'].cells), stockLog);
  assert.equal(JSON.stringify(g.sheets['裝置-POS'].cells), devices);
  assert.deepEqual(Object.keys(g.sheets).sort(), ['log', 'stock-log', SHEET, '裝置-POS', '裝置-寄賣'].sort());
});

test('封存過的 log（世代不是 0）：重新整理與送出照常；裝置用新的世代同步收得到', () => {
  const g = drawn();
  // 模擬封存過：世代 1。
  g.props.EPOCH_pos = '1';
  g.props.FLOOR_pos = '1000';
  rowOf(g, 'a')[COL.price] = 400;
  const at = logRows(g).length;
  press(g, 'productsSend', [true]);
  assert.match(lastAlert(g), /已經送出：修改 1 個。/);
  const got = sync(g, { since: at, epoch: 1 });
  assert.equal(got.ok, true);
  assert.equal(got.docs[0].v.price, 400);
});
