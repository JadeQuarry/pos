// 暫時的演練，試完就刪掉：在暫時的分頁上，把「公司與專案價」從頭走一次，看在真的 Google 上對不對：
// 從選單新增公司、在那幾欄打專案價、送出、有公司時按「重新整理」、打錯、清空再送出。
// 走的是和選單「商品表」同一段程式（addVendor_、previewProducts_、sendProducts_、refreshProducts_），只是換成暫時的那一套分頁。
// 只碰名字開頭是「tmp-演練」的分頁、和結尾是 tmptest 的指令碼屬性；正式的 log、商品、裝置清單都不碰。做完全部收掉。
function tryCompaniesTmp() {
  var NAME = 'tmptest';
  var app = { name: '演練', prefix: 'TMP1', url: '', log: 'tmp-演練-log', devices: 'tmp-演練-舊裝置', devices2: 'tmp-演練-裝置', products: 'tmp-演練-商品', kinds: APPS.pos.kinds };
  var KEYS = ['SWAP_', 'EPOCH_', 'FLOOR_', 'TOP_', 'FOLLOW_'];
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var mine = [app.products, app.log, app.log + TEMP_SUFFIX, app.devices2, app.devices];
  var names = function () { return book.getSheets().map(function (s) { return s.getName(); }); };
  var report = {};
  var beforeNames = names();
  var realRows = book.getSheetByName(APPS.pos.log).getLastRow();
  var realProducts = function () {
    var s = book.getSheetByName(APPS.pos.products);
    return s ? s.getLastRow() + '×' + s.getMaxColumns() : '沒有';
  };
  var realProductsBefore = realProducts();
  mine.forEach(function (n) { if (book.getSheetByName(n)) throw new Error('已經有叫「' + n + '」的分頁，不演練'); });
  KEYS.forEach(function (k) { if (props.getProperty(k + NAME) !== null) throw new Error('已經有 ' + k + NAME + ' 這個屬性，不演練'); });

  // 分頁現在的樣子（只有兩個商品）：標題、看得到的內容、第一個公司欄的格式、隱藏的欄、勾選格與下拉選單的範圍、待送的數量。
  var look = function (sheet) {
    var head = readTitles_(sheet);
    var col = colsOf(head.keys.length);
    var width = sheet.getMaxColumns();
    return {
      cols: width,
      titles: head.titles.slice(0, col.del),
      rows: sheet.getRange(2, 1, 2, col.del).getValues(),
      formats: [1, 2].map(function (r) { return sheet.getRange(r, col.price + 1).getNumberFormat(); }),
      hidden: [col.del, col.id, width].map(function (c) { return sheet.isColumnHiddenByUser(c); }),
      boxes: checkboxRows_(sheet, col.star),
      reads: promoRuleOf_(sheet, col.promo),
      pending: pendingProducts(readProductRows_(sheet))
    };
  };

  try {
    prepareSheet_(book, app.log, LOG_HEAD);
    var product = function (id, name, barcode, price) {
      return { k: 'product', i: id, a: 1000, s: name + ' $' + price, v: { id: id, barcode: barcode, name: name, category: '', price: price, promoId: null, createdAt: 1000, updatedAt: 1000 } };
    };
    appendDocs(sheetEnv_(app, NAME), [
      product('p1', '演練提袋', '0012345678905', 350),
      product('p2', '演練杯', '', 120),
      { k: 'promo', i: 'm1', a: 1000, s: '買二送一', v: { id: 'm1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 1000, updatedAt: 1000 } }
    ]);
    var sheet = refreshProducts_(book, app, NAME, {}).sheet;

    // 1. 從選單新增兩家公司（一家的名稱像公式）；同名的再加一次會被擋。
    var add = function (name) {
      var done = addVendor_(book, app, NAME, name, {});
      return { exists: !!done.exists, odd: done.odd || '' };
    };
    report.added = [add('演練公司'), add('=2+2'), add('演練公司')];
    report.start = look(sheet);

    // 某個商品、某家公司的那一格。
    var cell = function (productName, vendorName) {
      var titles = readTitles_(sheet).titles;
      var rows = sheet.getRange(2, 1, 2, 1).getValues();
      var row = cellText(rows[0][0]) === productName ? 2 : 3;
      return sheet.getRange(row, titles.indexOf(vendorName) + 1);
    };
    var send = function () {
      var plan = previewProducts_(book, app, NAME);
      if (plan.errors.length > 0) return { changed: [], errors: plan.errors, ok: false };
      return { changed: plan.notes.changed, errors: [], ok: !!sendProducts_(book, app, NAME, plan.notes, {}).plan };
    };
    // 各台同步之後會看到的：每個商品的牌價，和各家公司的專案價。
    var prices = function () {
      var catalog = readCatalog(sheetEnv_(app, NAME));
      return catalog.list().map(function (one) {
        var own = one.v.vendorPrices || {};
        return [one.v.name, one.v.price].concat(catalog.vendors().filter(function (v) { return own[v.id] !== undefined; })
          .map(function (v) { return v.name + ' ' + own[v.id]; }).sort());
      });
    };

    // 2. 打專案價、送出；3. 有公司的時候整頁重畫。
    cell('演練提袋', '=2+2').setValue(300);
    cell('演練提袋', '演練公司').setValue(310);
    cell('演練杯', '演練公司').setValue(100);
    report.sent = send();
    report.prices = prices();
    report.afterSend = look(sheet);
    refreshProducts_(book, app, NAME, {});
    report.refreshed = look(sheet);

    // 4. 打的不是數字：整批不送；5. 清空：照牌價。
    cell('演練提袋', '=2+2').setValue('三百');
    report.wrong = send();
    cell('演練提袋', '=2+2').setValue('');
    report.cleared = send();
    report.pricesEnd = prices();
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
  } finally {
    // 收拾：暫時的分頁與屬性全部拿掉，再看正式的東西是不是原樣。
    var stuck = [];
    mine.forEach(function (n) {
      try {
        var s = book.getSheetByName(n);
        if (s) book.deleteSheet(s);
      } catch (err) {
        stuck.push(n + '：' + String(err && err.message ? err.message : err));
      }
    });
    KEYS.forEach(function (k) { props.deleteProperty(k + NAME); });
    report.cleanup = {
      stuck: stuck,
      sheetsSameAsBefore: JSON.stringify(names()) === JSON.stringify(beforeNames),
      realLogRowsBefore: realRows,
      realLogRowsAfter: book.getSheetByName(APPS.pos.log).getLastRow(),
      realProductsBefore: realProductsBefore,
      realProductsAfter: realProducts(),
      propsLeft: KEYS.filter(function (k) { return props.getProperty(k + NAME) !== null; })
    };
    console.log('演練結果：' + JSON.stringify(report));
  }
}
