// 暫時的演練，試完就刪掉：在暫時的分頁上，真的把「商品」分頁畫出來、改幾格、送出一次，
// 看勾選格、下拉選單、純文字的條碼、隱藏欄、增減欄數這些在真的 Google 上對不對。
// 走的是和選單「商品表」同一段程式（refreshProducts_、previewProducts_、sendProducts_），只是換成暫時的那一套分頁。
// 只碰名字開頭是「tmp-演練」的分頁、和結尾是 tmptest 的指令碼屬性；正式的 log、商品、裝置清單都不碰。做完全部收掉。
function tryProductsTmp() {
  var NAME = 'tmptest';
  var app = { name: '演練', prefix: 'TMP1', url: '', log: 'tmp-演練-log', devices: 'tmp-演練-舊裝置', devices2: 'tmp-演練-裝置', products: 'tmp-演練-商品', kinds: APPS.pos.kinds };
  var KEYS = ['SWAP_', 'EPOCH_', 'FLOOR_', 'TOP_'];
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var mine = [app.products, app.log, app.log + TEMP_SUFFIX, app.devices2, app.devices];
  var names = function () { return book.getSheets().map(function (s) { return s.getName(); }); };
  var report = {};
  var beforeNames = names();
  var realLog = book.getSheetByName(APPS.pos.log);
  var realRows = realLog.getLastRow();
  var realProducts = function () {
    var s = book.getSheetByName(APPS.pos.products);
    return s ? s.getLastRow() + '×' + s.getMaxColumns() : '沒有';
  };
  var realProductsBefore = realProducts();
  mine.forEach(function (n) { if (book.getSheetByName(n)) throw new Error('已經有叫「' + n + '」的分頁，不演練'); });
  KEYS.forEach(function (k) { if (props.getProperty(k + NAME) !== null) throw new Error('已經有 ' + k + NAME + ' 這個屬性，不演練'); });

  // 一格的規則（勾選格、下拉選單）寫成看得懂的樣子。
  var ruleAt = function (sheet, r, c) {
    var v = sheet.getRange(r, c).getDataValidation();
    if (!v) return null;
    var out = { type: String(v.getCriteriaType()), allowInvalid: v.getAllowInvalid() };
    var values = v.getCriteriaValues();
    if (values.length > 0 && values[0] && typeof values[0].getA1Notation === 'function') out.source = values[0].getA1Notation();
    return out;
  };
  // 分頁現在的樣子。count：商品有幾個。
  var look = function (sheet, count) {
    var width = sheet.getMaxColumns();
    var last = sheet.getLastRow();
    return {
      cols: width,
      lastRow: last,
      frozen: sheet.getFrozenRows(),
      head: sheet.getRange(1, 1, 1, width).getValues()[0],
      rows: count > 0 ? sheet.getRange(2, 1, count, PRODUCT_CELLS).getValues() : [],
      spare: sheet.getRange(2 + count, 1, 1, PRODUCT_CELLS).getValues()[0],
      formats: [sheet.getRange(2, PCOL.barcode).getNumberFormat(), sheet.getRange(2, PCOL.price).getNumberFormat(), sheet.getRange(2, PCOL.promo).getNumberFormat()],
      hidden: [PCOL.del, PCOL.id, PCOL.base, PCOL.promos, PROMO_COL].map(function (c) { return sheet.isColumnHiddenByUser(c); }),
      rules: {
        star: ruleAt(sheet, 2, PCOL.star), promo: ruleAt(sheet, 2, PCOL.promo), del: ruleAt(sheet, 2, PCOL.del), name: ruleAt(sheet, 2, PCOL.name),
        lastSpare: ruleAt(sheet, 1 + count + SPARE_ROWS, PCOL.promo), belowSpare: ruleAt(sheet, 2 + count + SPARE_ROWS, PCOL.promo),
        starBelowSpare: ruleAt(sheet, 2 + count + SPARE_ROWS, PCOL.star)
      },
      note: sheet.getRange(1, 1).getNote().length > 0,
      pending: pendingProducts(readProductRows_(sheet))
    };
  };
  var rowOfId = function (sheet, id) {
    var ids = sheet.getRange(2, PCOL.id, sheet.getLastRow() - 1, 1).getValues();
    for (var n = 0; n < ids.length; n++) {
      if (cellText(ids[n][0]) === id) return n + 2;
    }
    throw new Error('表上找不到 ' + id);
  };

  try {
    // 1. 暫時的 log：三個商品（條碼開頭是 0 的、品名像公式又掛著優惠的、單價 0 的）、兩個優惠（一個名稱裡有逗號）、一筆庫存、一筆交易。
    var now = Date.now();
    var product = function (id, name, barcode, category, price, more) {
      var v = { id: id, barcode: barcode, name: name, category: category, price: price, promoId: null, createdAt: 1000, updatedAt: 1000 };
      Object.keys(more || {}).forEach(function (key) { v[key] = more[key]; });
      return { k: 'product', i: id, a: 1000, s: name + ' $' + price, v: v };
    };
    var promo = function (id, name, scope) {
      return { k: 'promo', i: id, a: 1000, s: name, v: { id: id, name: name, type: 'bxgy', scope: scope, buy: 2, free: 1, createdAt: 1000, updatedAt: 1000 } };
    };
    var gone = function (kind, id) { return { k: kind, i: id, a: now, d: 1, s: '已刪除' }; };
    prepareSheet_(book, app.log, LOG_HEAD);
    var env = sheetEnv_(app, NAME);
    appendDocs(env, [
      product('p1', '演練提袋', '0012345678905', '提袋', 350),
      product('p2', '=1+1', '', '', 1200, { promoId: 'm2', star: true }),
      product('p3', '演練杯', '4710000000003', '杯子', 0),
      promo('m1', '買二送一', 'marked'),
      promo('m2', '每滿 $1,000 折 $100', 'all'),
      { k: 'stock', i: 'p1', a: 1000, s: '庫存 20', v: { base: 20, baseAt: 1000 } },
      { k: 'sale', i: 's1', a: 2000, s: 'N1 $350', v: { id: 's1', no: 'N1', time: 2000, day: '2026-01-01', total: 350, subtotal: 350, discount: 0, payMethod: '現金', paid: 350, change: 0,
        voided: false, voidedAt: null, items: [{ productId: 'p1', barcode: '', name: '演練提袋', category: '', price: 350, qty: 1, subtotal: 350, discount: 0, gift: 0 }] } }
    ]);

    // 2. 「重新整理」：建立暫時的商品分頁。畫出來的再讀回去，應該和原本一樣（沒有待送的修改）。
    var first = refreshProducts_(book, app, NAME, {});
    var sheet = first.sheet;
    report.draw1 = look(sheet, first.count);

    // 3. 像擁有人一樣改格子：改單價、打勾常用、選優惠、勾刪除、在空白列打一個新商品（條碼開頭是 0）。
    var r1 = rowOfId(sheet, 'p1');
    sheet.getRange(r1, PCOL.price).setValue(400);
    sheet.getRange(r1, PCOL.star).setValue(true);
    sheet.getRange(r1, PCOL.promo).setValue('買二送一');
    sheet.getRange(rowOfId(sheet, 'p3'), PCOL.del).setValue(true);
    var blankRow = 2 + first.count;
    sheet.getRange(blankRow, PCOL.name).setValue('演練新品');
    sheet.getRange(blankRow, PCOL.barcode).setValue('0099');
    sheet.getRange(blankRow, PCOL.category).setValue('新分類');
    sheet.getRange(blankRow, PCOL.price).setValue(25);
    report.pendingBeforeSend = pendingProducts(readProductRows_(sheet));

    // 4. 這時候「別台」多了一個優惠（名稱開頭是 +）：重畫時優惠名單要多一欄。
    appendDocs(env, [promo('m3', '+1 優惠', 'marked')]);

    // 5. 「把修改送到各台」：先算，再照算出來的送。
    var plan = previewProducts_(book, app, NAME);
    report.plan = { changed: plan.changed, added: plan.added, removed: plan.removed, notes: plan.notes, errors: plan.errors, text: plan.errors.length > 0 ? errorsText(plan.errors) : planText(plan) };
    var state = {};
    var out = sendProducts_(book, app, NAME, plan.notes, state);
    report.sent = { ok: !!out.plan, differs: !!out.differs, errors: out.errors || [], wrote: !!state.sent };
    var catalog = readCatalog(sheetEnv_(app, NAME));
    report.draw2 = look(sheet, catalog.list().length);
    report.products = catalog.list().map(function (one) {
      return [one.v.id.charAt(0) === 'g' ? 'g…' : one.v.id, one.v.name, one.v.barcode, one.v.category, one.v.price, one.v.star === true, one.v.promoId];
    });
    var log = book.getSheetByName(app.log);
    report.logTail = log.getRange(log.getLastRow() - 2, 1, 3, 7).getValues().map(function (r) {
      return [r[0], r[2], r[3], String(r[4]).charAt(0) === 'g' ? 'g…' : r[4], r[6]].join('|');
    });
    // 再送一次：沒有東西要送。
    report.again = previewProducts_(book, app, NAME).docs.length;

    // 6. 優惠變少（刪掉兩個）：重新整理後名單縮短、多的欄刪掉，掛著已刪優惠的商品那一格變空白，而且不算修改。
    appendDocs(env, [gone('promo', 'm2'), gone('promo', 'm3')]);
    var third = refreshProducts_(book, app, NAME, {});
    report.draw3 = look(sheet, third.count);
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
  } finally {
    // 7. 收拾：暫時的分頁與屬性全部拿掉，再看正式的東西是不是原樣。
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
      sheets: names().length,
      realLogRowsBefore: realRows,
      realLogRowsAfter: book.getSheetByName(APPS.pos.log).getLastRow(),
      realProductsBefore: realProductsBefore,
      realProductsAfter: realProducts(),
      propsLeft: KEYS.filter(function (k) { return props.getProperty(k + NAME) !== null; })
    };
    console.log('演練結果：' + JSON.stringify(report));
  }
}
