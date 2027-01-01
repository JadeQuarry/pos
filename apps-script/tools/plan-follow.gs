// 暫時的檢查，試完就刪掉：只讀不寫。算一下正式的「商品」分頁如果現在自動跟上，會改到哪些地方。
// 部署新版本之前先看一眼，第一次真的動到正式的分頁時才不會有意外。
// 結果只有數量、列號與欄位名稱，不寫商品的內容。不讀寫指令碼屬性，不改任何分頁。
function planFollowTmp() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var app = APPS.pos;
  var report = { sheet: false };
  var sheet = book.getSheetByName(app.products);
  var log = book.getSheetByName(app.log);
  if (sheet && log && sheet.getLastRow() > 0 && productSheetOk_(sheet)) {
    // 只讀 log 的最小環境。不用 sheetEnv_：它遇到沒做完的封存會接著做完，那就不是只讀了。
    var env = {
      lastRev: function () { return Math.max(0, log.getLastRow() - 1); },
      read: function (since, limit) {
        var last = log.getLastRow() - 1;
        if (last <= since) return [];
        return log.getRange(since + 2, 1, Math.min(limit, last - since), LOG_HEAD.length).getValues();
      }
    };
    var catalog = readCatalog(env);
    var now = readProductSheet_(sheet, catalog.vendors());
    var rows = now.rows;
    var keys = keysOfVendors(arrangeVendors(now.head.keys, catalog.vendors()));
    var was = colsOf(now.head.keys.length);      // 現在各欄是第幾欄
    var col = colsOf(keys.length);               // 跟上之後
    var plan = followPlan(rows, catalog, now.head.names, keys);
    var names = catalog.promoList();
    var fieldOf = {};
    keys.forEach(function (key, n) { fieldOf[col.price + 1 + n] = '專案價'; });
    Object.keys(col).forEach(function (key) { fieldOf[col[key]] = key; });
    report = {
      sheet: true,
      logRows: env.lastRev(),
      products: catalog.list().length,
      promos: names.length,
      sheetProducts: rows.filter(function (r) { return r.id !== ''; }).length,
      pending: pendingProducts(rows),
      sets: plan.sets.length,
      setsAt: plan.sets.slice(0, 30).map(function (one) {
        return '第 ' + one.row + ' 列：' + Object.keys(one.cells).map(function (n) { return fieldOf[n]; }).join('、');
      }),
      adds: plan.adds.length,
      after: plan.after,
      drops: plan.drops,
      companies: [now.head.keys.length, keys.length],      // 公司欄現在幾欄、跟上之後幾欄
      listChanges: plan.names !== null,
      rule: promoRuleOf_(sheet, was.promo),
      ruleWanted: names.length > 0 ? headRangeA1(col.promos + 1, names.length) : '',
      boxes: checkboxRows_(sheet, was.star),
      lastRow: sheet.getLastRow(),
      maxRows: sheet.getMaxRows()
    };
  }
  console.log('試算結果：' + JSON.stringify(report));
}
