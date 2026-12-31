
// 暫時的演練，試完就刪掉：用假的舊交易，在暫時的分頁上真的封存一次，看「換掉 log」那一步在真的 Google 上對不對。
// 只碰名字開頭是「tmp-演練」的分頁、和結尾是 tmptest 的指令碼屬性；正式的 log、裝置清單都不碰。做完全部收掉。
function tryArchiveTmp() {
  var NAME = 'tmptest';
  var app = { name: '演練', prefix: 'TMP1', url: '', log: 'tmp-演練-log', devices: 'tmp-演練-舊裝置', devices2: 'tmp-演練-裝置', kinds: APPS.pos.kinds };
  var KEYS = ['SWAP_', 'EPOCH_', 'FLOOR_', 'TOP_'];
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var mine = [app.log, app.log + TEMP_SUFFIX, app.devices2, app.devices];
  var names = function () { return book.getSheets().map(function (s) { return s.getName(); }); };
  var report = {};
  var beforeNames = names();
  var realRows = book.getSheetByName(APPS.pos.log).getLastRow();
  mine.forEach(function (n) { if (book.getSheetByName(n)) throw new Error('已經有叫「' + n + '」的分頁，不演練'); });
  KEYS.forEach(function (k) { if (props.getProperty(k + NAME) !== null) throw new Error('已經有 ' + k + NAME + ' 這個屬性，不演練'); });
  try {
    // 1. 暫時的 log：商品、庫存 50、很久以前賣 3、賣 2、賣 1 之後又作廢、最近賣 1。
    var now = Date.now();
    var DAY = 24 * 60 * 60 * 1000;
    var sale = function (id, time, qty, voidedAt) {
      return { k: 'sale', i: id, a: voidedAt || time, s: id + ' $' + qty * 100, v: { id: id, no: 'N-' + id, time: time, day: '2025-01-01', total: qty * 100, subtotal: qty * 100, discount: 0,
        payMethod: '現金', paid: qty * 100, change: 0, voided: !!voidedAt, voidedAt: voidedAt || null,
        items: [{ productId: 'p1', barcode: '', name: '演練商品', category: '', price: 100, qty: qty, subtotal: qty * 100, discount: 0, gift: 0 }] } };
    };
    var docs = [
      { k: 'product', i: 'p1', a: 1000, s: '演練商品 $100', v: { id: 'p1', name: '演練商品', price: 100, barcode: '', category: '', createdAt: 1, updatedAt: 1000 } },
      { k: 'stock', i: 'p1', a: now - 500 * DAY, s: '庫存 50', v: { base: 50, baseAt: now - 500 * DAY } },
      sale('old1', now - 400 * DAY, 3),
      sale('old2', now - 380 * DAY, 2),
      sale('old3', now - 390 * DAY, 1, now - 385 * DAY),
      sale('new1', now - 5 * DAY, 1)
    ];
    var log = prepareSheet_(book, app.log, LOG_HEAD);
    var rows = docs.map(function (d, n) { return docToRow(n + 1, new Date(now).toISOString(), 'A', d); });
    log.getRange(2, 1, rows.length, LOG_HEAD.length).setNumberFormat('@').setValues(rows);

    // 2. 真的封存（保留最近 12 個月），走的是和選單「開始封存」同一段程式。
    var env = sheetEnv_(app, NAME);
    var floor = archiveFloor_(book, env.now(), 12);
    report.result = runArchive(env, floor, 0, true);

    // 3. 換好之後的樣子。
    var after = book.getSheetByName(app.log);
    var got = after.getRange(2, 1, after.getLastRow() - 1, LOG_HEAD.length).getValues();
    report.rows = got.map(function (r) { return r[0] + ' ' + r[3] + ':' + r[4] + (r[3] === 'stock' ? ' ' + r[8] : ''); });
    report.header = after.getRange(1, 1, 1, 3).getValues()[0].join(',');
    report.cols = after.getMaxColumns();
    report.frozen = after.getFrozenRows();
    report.warningOnly = after.getProtections(SpreadsheetApp.ProtectionType.SHEET).map(function (p) { return p.isWarningOnly(); });
    report.tempLeft = !!book.getSheetByName(app.log + TEMP_SUFFIX);
    report.props = { epoch: props.getProperty('EPOCH_' + NAME), floor: props.getProperty('FLOOR_' + NAME), swap: props.getProperty('SWAP_' + NAME) };
    report.floorWanted = floor;

    // 4. 再封存一次：已經沒有東西可以移出，應該什麼都不動，世代維持 1。
    report.again = runArchive(sheetEnv_(app, NAME), archiveFloor_(book, Date.now(), 12), 0, true);
    report.epochAfterAgain = props.getProperty('EPOCH_' + NAME);
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
  } finally {
    // 5. 收拾：暫時的分頁與屬性全部拿掉，再看正式的東西是不是原樣。
    mine.forEach(function (n) { var s = book.getSheetByName(n); if (s) book.deleteSheet(s); });
    KEYS.forEach(function (k) { props.deleteProperty(k + NAME); });
    report.cleanup = {
      sheetsSameAsBefore: JSON.stringify(names()) === JSON.stringify(beforeNames),
      sheets: names().length,
      realLogRowsBefore: realRows,
      realLogRowsAfter: book.getSheetByName(APPS.pos.log).getLastRow(),
      propsLeft: KEYS.filter(function (k) { return props.getProperty(k + NAME) !== null; })
    };
    console.log('演練結果：' + JSON.stringify(report));
  }
}
