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
    var rows = readProductRows_(sheet);
    var cols = sheet.getMaxColumns();
    var listed = [];
    if (cols >= PROMO_COL) {
      sheet.getRange(1, PROMO_COL, 1, cols - PROMO_COL + 1).getValues()[0].forEach(function (value) {
        var name = cellText(value);
        if (name !== '') listed.push(name);
      });
    }
    var plan = followPlan(rows, catalog, listed);
    var names = catalog.promoList();
    var fieldOf = {};
    Object.keys(PCOL).forEach(function (key) { fieldOf[PCOL[key]] = key; });
    report = {
      sheet: true,
      logRows: env.lastRev(),
      products: catalog.list().length,
      promos: names.length,
      sheetProducts: rows.filter(function (r) { return r.id !== ''; }).length,
      pending: pendingProducts(rows),
      sets: plan.sets.length,
      setsAt: plan.sets.slice(0, 30).map(function (one) {
        return '第 ' + one.row + ' 列：' + Object.keys(one.cells).map(function (col) { return fieldOf[col]; }).join('、');
      }),
      adds: plan.adds.length,
      after: plan.after,
      drops: plan.drops,
      listChanges: plan.names !== null,
      rule: promoRuleOf_(sheet),
      ruleWanted: names.length > 0 ? headRangeA1(PROMO_COL, names.length) : '',
      boxes: checkboxRows_(sheet),
      lastRow: sheet.getLastRow(),
      maxRows: sheet.getMaxRows()
    };
  }
  console.log('試算結果：' + JSON.stringify(report));
}
