// 暫時的演練，試完就刪掉：在暫時的分頁上，真的讓「商品」分頁自動跟上幾次。
// 把「裝置送來的修改」寫進暫時的 log，再走和同步之後同一段程式（followAfter_、followProducts_），
// 看在真的 Google 上對不對：只改要改的那幾格、擁有人待送的修改留著、用刪除列拿掉商品、補勾選格、換下拉選單。
// 只碰名字開頭是「tmp-演練」的分頁、和結尾是 tmptest 的指令碼屬性；正式的 log、商品、裝置清單都不碰。做完全部收掉。
function tryFollowTmp() {
  var NAME = 'tmptest';
  var app = { name: '演練', prefix: 'TMP1', url: '', log: 'tmp-演練-log', devices: 'tmp-演練-舊裝置', devices2: 'tmp-演練-裝置', products: 'tmp-演練-商品', kinds: APPS.pos.kinds };
  var KEYS = ['SWAP_', 'EPOCH_', 'FLOOR_', 'TOP_', 'FOLLOW_'];
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  // 演練裡會故意讓它出錯；出錯時寫的「問題紀錄」也導到暫時的分頁，正式的那一個不碰。
  var PROBLEMS = 'tmp-演練-問題紀錄';
  var realProblems = PROBLEM_SHEET;
  var mine = [app.products, app.log, app.log + TEMP_SUFFIX, app.devices2, app.devices, PROBLEMS];
  var names = function () { return book.getSheets().map(function (s) { return s.getName(); }); };
  var report = {};
  var beforeNames = names();
  var realRows = book.getSheetByName(APPS.pos.log).getLastRow();
  var realProducts = function () {
    var s = book.getSheetByName(APPS.pos.products);
    return s ? s.getLastRow() + '×' + s.getMaxColumns() : '沒有';
  };
  var realProductsBefore = realProducts();
  var realFlagBefore = props.getProperty('FOLLOW_pos');
  mine.forEach(function (n) { if (book.getSheetByName(n)) throw new Error('已經有叫「' + n + '」的分頁，不演練'); });
  KEYS.forEach(function (k) { if (props.getProperty(k + NAME) !== null) throw new Error('已經有 ' + k + NAME + ' 這個屬性，不演練'); });

  // 一格的規則（勾選格、下拉選單）寫成看得懂的樣子。
  var ruleAt = function (sheet, r, c) {
    var v = sheet.getRange(r, c).getDataValidation();
    if (!v) return null;
    var values = v.getCriteriaValues();
    return String(v.getCriteriaType()) + (values.length > 0 && values[0] && typeof values[0].getA1Notation === 'function' ? ' ' + values[0].getA1Notation() : '');
  };
  var shortId = function (id) { return String(id).charAt(0) === 'g' ? 'g…' : String(id); };
  // 分頁現在的樣子：看得到的標題、有內容的列（到編號為止）、每一列「原本的內容」裡的牌價與優惠、名單、規則。
  var look = function (sheet) {
    var width = sheet.getMaxColumns();
    var last = sheet.getLastRow();
    var head = readTitles_(sheet);
    var col = colsOf(head.keys.length);
    var cells = last > 1 ? sheet.getRange(2, 1, last - 1, col.base).getValues() : [];
    var rows = [];
    var bases = [];
    cells.forEach(function (line) {
      if (cellText(line[col.name - 1]) === '' && cellText(line[col.id - 1]) === '') return;
      var shown = line.slice(0, col.id);
      shown[col.id - 1] = shortId(shown[col.id - 1]);
      rows.push(shown);
      var base = null;
      try { base = JSON.parse(String(line[col.base - 1])); } catch (err) { base = null; }
      bases.push(base ? [base.n, base.p, base.o] : null);
    });
    var boxes = checkboxRows_(sheet, col.star);
    return {
      cols: width,
      titles: head.titles.slice(0, col.del),
      list: sheet.getRange(1, col.promos + 1, 1, width - col.promos).getValues()[0],
      rows: rows,
      bases: bases,
      boxes: boxes,
      lastRow: last,
      rules: {
        promoFirst: ruleAt(sheet, 2, col.promo), promoLast: ruleAt(sheet, 1 + boxes, col.promo), promoBelow: ruleAt(sheet, 2 + boxes, col.promo),
        starLast: ruleAt(sheet, 1 + boxes, col.star), delLast: ruleAt(sheet, 1 + boxes, col.del), starBelow: ruleAt(sheet, 2 + boxes, col.star)
      },
      // 有公司的時候看第一個公司欄（沒有的話那一格是「常用」，所以看牌價）。
      formats: [sheet.getRange(1 + boxes, col.barcode).getNumberFormat(), sheet.getRange(1 + boxes, head.keys.length > 0 ? col.price + 1 : col.price).getNumberFormat()],
      hidden: [col.del, col.id, width].map(function (c) { return sheet.isColumnHiddenByUser(c); }),
      reads: promoRuleOf_(sheet, col.promo),
      pending: pendingProducts(readProductRows_(sheet))
    };
  };
  var rowOfId = function (sheet, id) {
    var ids = sheet.getRange(2, colsOf(readTitles_(sheet).keys.length).id, sheet.getLastRow() - 1, 1).getValues();
    for (var n = 0; n < ids.length; n++) {
      if (cellText(ids[n][0]) === id) return n + 2;
    }
    throw new Error('表上找不到 ' + id);
  };

  PROBLEM_SHEET = PROBLEMS;
  try {
    var product = function (id, name, barcode, category, price, at, more) {
      var v = { id: id, barcode: barcode, name: name, category: category, price: price, promoId: null, createdAt: 1000, updatedAt: at };
      Object.keys(more || {}).forEach(function (key) { v[key] = more[key]; });
      return { k: 'product', i: id, a: at, s: name + ' $' + price, v: v };
    };
    var promo = function (id, name, at) {
      return { k: 'promo', i: id, a: at, s: name, v: { id: id, name: name, type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 1000, updatedAt: at } };
    };
    var gone = function (kind, id, at) { return { k: kind, i: id, a: at, d: 1, s: '已刪除' }; };

    // 1. 暫時的 log 與第一次畫：三個商品、兩個優惠。
    prepareSheet_(book, app.log, LOG_HEAD);
    var env = sheetEnv_(app, NAME);
    // 「裝置」送來的資料：和同步時一樣加在 log 最後（裝置代號寫 Z）。
    var device = function (docs) {
      var rev = env.lastRev();
      var time = new Date().toISOString();
      env.append(docs.map(function (doc, n) { return docToRow(rev + n + 1, time, 'Z', doc); }));
    };
    device([
      product('p1', '演練提袋', '0012345678905', '提袋', 350, 1000),
      product('p2', '=1+1', '', '', 1200, 1000, { promoId: 'm2', star: true }),
      product('p3', '演練杯', '4710000000003', '杯子', 0, 1000),
      promo('m1', '買二送一', 1000),
      promo('m2', '每滿 $1,000 折 $100', 1000)
    ]);
    var sheet = refreshProducts_(book, app, NAME, {}).sheet;

    // 2. 什麼都沒變的時候跟上：不該有任何東西要改（也確認小程式讀得懂真的 Google 回報的下拉選單與勾選格）。
    report.idle = followProducts_(book, app, env);
    report.start = look(sheet);

    // 3. 擁有人改到一半（還沒送出）：p1 改牌價、p3 勾刪除、第一個空白列打一個新商品。
    sheet.getRange(rowOfId(sheet, 'p1'), PCOL.price).setValue(400);
    sheet.getRange(rowOfId(sheet, 'p3'), PCOL.del).setValue(true);
    var blankRow = sheet.getLastRow() - SPARE_ROWS + 1;
    sheet.getRange(blankRow, PCOL.name).setValue('演練新品');
    sheet.getRange(blankRow, PCOL.barcode).setValue('0099');
    sheet.getRange(blankRow, PCOL.price).setValue(25);
    sheet.getRange(blankRow, PCOL.promo).setValue('買二送一');

    // 4. 「裝置」同時改了一堆：p1 改品名、p2 改牌價與優惠、多一個 p4、刪掉 p3、優惠 m2 改名、多一個名稱像公式的優惠。
    device([
      product('p1', '演練大提袋', '0012345678905', '提袋', 350, 2000),
      product('p2', '=1+1', '', '', 1300, 2000, { promoId: 'm1', star: true }),
      product('p4', '演練新款', '0077', '提袋', 90, 2000, { star: true, promoId: 'm3' }),
      gone('product', 'p3', 2000),
      promo('m2', '每滿 $2,000 折 $200', 2000),
      promo('m3', '+1 優惠', 2000)
    ]);
    // 走同步之後的那一段：留記號 → 跟上 → 記號拿掉。
    followAfter_(app, NAME, { op: 'sync', docs: [{ k: 'product' }] }, { ok: true }, env, Date.now());
    report.flag = props.getProperty('FOLLOW_' + NAME);
    report.merged = look(sheet);

    // 5. 再跟一次：沒有東西要改。
    report.again = followProducts_(book, app, env);

    // 6. 擁有人替 p1 選了「+1 優惠」還沒送，裝置把那個優惠刪了：那一格退回去，名單少一欄。
    sheet.getRange(rowOfId(sheet, 'p1'), PCOL.promo).setValue(' +1 優惠');
    device([gone('promo', 'm3', 3000)]);
    report.third = followProducts_(book, app, env);
    report.shrunk = look(sheet);

    // 7. 擁有人按送出：他待送的（p1 的牌價、新商品）照常送，寫的是「從別台現在的值改成他打的」。
    var plan = previewProducts_(book, app, NAME);
    report.plan = { notes: plan.notes, errors: plan.errors };
    var state = {};
    var out = sendProducts_(book, app, NAME, plan.notes, state);
    report.sent = { ok: !!out.plan, differs: !!out.differs, errors: out.errors || [], wrote: !!state.sent };
    var log = book.getSheetByName(app.log);
    report.logTail = log.getRange(log.getLastRow() - 1, 1, 2, 7).getValues().map(function (r) {
      return [r[2], r[3], shortId(r[4]), r[6]].join('|');
    });

    // 8. 「裝置」一次多了 60 個商品：全部接在後面，勾選格與下拉選單補到「最後一列 + 預留的空白列」。
    var many = [];
    for (var n = 0; n < 60; n++) many.push(product('q' + (n < 10 ? '0' : '') + n, '演練多 ' + (n < 10 ? '0' : '') + n, '0' + n, '多', n, 4000));
    device(many);
    report.manyDone = followProducts_(book, app, env);
    var after = look(sheet);
    report.many = { count: after.rows.length, lastThree: after.rows.slice(-3), boxes: after.boxes, lastRow: after.lastRow, rules: after.rules, formats: after.formats, pending: after.pending, reads: after.reads };

    // 9. 「裝置」新增兩家公司、替 p1 填了其中一家的專案價；同時擁有人改了 p2 的牌價還沒送。
    //    牌價右邊要多兩欄，後面的欄（勾選格、下拉選單、隱藏）跟著往右移。公司名稱故意取成「0012」，看標題會不會變成數字。
    var vendor = function (id, name, at, out) {
      return { k: 'setting', i: 'vendor:' + id, a: at, s: name, v: { value: out ? { name: name, gone: true } : { name: name } } };
    };
    sheet.getRange(rowOfId(sheet, 'p2'), PCOL.price).setValue(1250);
    device([vendor('v1', '演練公司', 5000), vendor('v2', '0012', 5000), product('p1', '演練大提袋', '0012345678905', '提袋', 400, 900000000000000, { vendorPrices: { v1: 300 } })]);
    report.companyDone = followProducts_(book, app, env);
    report.company = look(sheet);
    report.company.rows = report.company.rows.slice(0, 2);
    report.companyAgain = followProducts_(book, app, env);

    // 10. 刪掉一家、另一家改名，再把剩下的也刪掉：欄跟著減少，最後回到沒有公司的樣子。
    device([vendor('v2', '0012', 6000, true), vendor('v1', '演練公司（改）', 6000)]);
    followProducts_(book, app, env);
    report.renamed = look(sheet);
    report.renamed.rows = report.renamed.rows.slice(0, 2);
    device([vendor('v1', '演練公司（改）', 7000, true)]);
    followProducts_(book, app, env);
    report.companyGone = look(sheet);
    report.companyGone.rows = report.companyGone.rows.slice(0, 2);

    // 11. 最後記一件事：下拉選單擋不擋小程式寫進去、不在名單裡的字（真的 Google 上的行為；放最後，不影響前面的結果）。
    var probe = sheet.getRange(rowOfId(sheet, 'p2'), PCOL.promo);
    var kept = probe.getValue();
    try {
      probe.setValue('不在名單裡的字');
      SpreadsheetApp.flush();
      report.rejects = false;
      probe.setValue(kept);
    } catch (err) {
      report.rejects = true;
    }
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
  } finally {
    PROBLEM_SHEET = realProblems;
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
      sheets: names().length,
      realLogRowsBefore: realRows,
      realLogRowsAfter: book.getSheetByName(APPS.pos.log).getLastRow(),
      realProductsBefore: realProductsBefore,
      realProductsAfter: realProducts(),
      realFlagSame: props.getProperty('FOLLOW_pos') === realFlagBefore,
      propsLeft: KEYS.filter(function (k) { return props.getProperty(k + NAME) !== null; })
    };
    console.log('演練結果：' + JSON.stringify(report));
  }
}
