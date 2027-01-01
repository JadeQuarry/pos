// 暫時的檢查，只讀不寫，看完就刪掉：用另一種寫法把正式的 log 從頭算一遍，和「商品」分頁上畫出來的逐列比對，
// 順便看分頁的樣子（勾選格、下拉選單、隱藏欄、凍結、欄數）。它不呼叫商品表自己的那幾個函式（那樣等於自己對自己），
// 也不寫任何格子、不動任何屬性；結果只寫在執行紀錄裡，而且只有數量與列號，沒有商品的內容。
function checkProductsTmp() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var report = {};
  var whole = function (n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; };
  var trim = function (x) { return x === null || x === undefined ? '' : String(x).replace(/^\s+|\s+$/g, ''); };

  // 1. log → 現在的商品與優惠（同一個編號留修改時間最晚的；有刪除記號的，不比記號晚的不算）。
  var log = book.getSheetByName('log');
  var rows = log.getLastRow() > 1 ? log.getRange(2, 1, log.getLastRow() - 1, 13).getValues() : [];
  var live = { product: {}, promo: {} };
  var gone = { product: {}, promo: {} };
  var vendor = {};        // 公司（批發的客戶）：記在設定裡，名稱是 vendor:編號；一樣留修改時間最晚的，有 gone 的是刪掉了
  var kinds = {};
  var unreadable = 0;
  rows.forEach(function (r) {
    var kind = String(r[3]);
    kinds[kind] = (kinds[kind] || 0) + 1;
    var id = String(r[4]);
    var at = Number(r[5]);
    if (kind === 'setting' && id.indexOf('vendor:') === 0) {
      var one = null;
      try { one = JSON.parse(r.slice(8, 13).join('')).value; } catch (err) { unreadable += 1; return; }
      if (one && trim(one.name) !== '' && (!vendor[id.slice(7)] || at > vendor[id.slice(7)].at)) vendor[id.slice(7)] = { at: at, name: trim(one.name), gone: !!one.gone };
      return;
    }
    if (kind !== 'product' && kind !== 'promo') return;
    if (!whole(at) || at < 1 || id === '') { unreadable += 1; return; }
    var mark = gone[kind][id] || 0;
    if (String(r[6]) === '1') {
      if (at > mark) gone[kind][id] = at;
      if (live[kind][id] && at > live[kind][id].at) delete live[kind][id];
      return;
    }
    var v;
    try { v = JSON.parse(r.slice(8, 13).join('')); } catch (err) { unreadable += 1; return; }
    if (!v || typeof v !== 'object' || v.id !== id || typeof v.name !== 'string') { unreadable += 1; return; }
    if (kind === 'product' && !whole(v.price)) { unreadable += 1; return; }
    if (at <= mark || (live[kind][id] && at <= live[kind][id].at)) return;
    live[kind][id] = { at: at, v: v };
  });
  var promoName = {};
  Object.keys(live.promo).forEach(function (id) {
    var name = trim(live.promo[id].v.name);
    if (name !== '') promoName[id] = name;
  });
  var want = {};
  var own = {};           // 各公司的專案價：商品編號 → { 公司編號: 價錢 }
  Object.keys(live.product).forEach(function (id) {
    var v = live.product[id].v;
    want[id] = [trim(v.name), trim(v.barcode), trim(v.category), v.price, v.star === true,
      typeof v.promoId === 'string' && Object.prototype.hasOwnProperty.call(promoName, v.promoId) ? promoName[v.promoId] : ''];
    own[id] = v.vendorPrices || {};
  });
  report.log = { rows: rows.length, kinds: kinds, unreadable: unreadable, products: Object.keys(want).length, promos: Object.keys(promoName).length };

  // 2. 「商品」分頁上畫出來的。
  var sheet = book.getSheetByName('商品');
  if (!sheet) {
    report.sheet = '沒有「商品」分頁';
    console.log('檢查結果：' + JSON.stringify(report));
    return;
  }
  var last = sheet.getLastRow();
  // 有公司的時候，「牌價」右邊每家公司多一欄，後面的欄往右移 more 欄。
  var titles = sheet.getRange(1, 1, 1, sheet.getMaxColumns()).getValues()[0].map(trim);
  var more = Math.max(0, titles.lastIndexOf('編號') - 7);
  var columnOf = {};      // 公司編號 → 在第幾格（從 0 起）
  Object.keys(vendor).forEach(function (id) {
    var n = titles.slice(4, 4 + more).indexOf(vendor[id].name);
    if (!vendor[id].gone && n >= 0) columnOf[id] = 4 + n;
  });
  var companies = Object.keys(columnOf);
  var alive = Object.keys(vendor).filter(function (id) { return !vendor[id].gone; }).length;
  var ownOf = function (prices) { return JSON.stringify(companies.map(function (id) { return prices && prices[id] !== undefined ? prices[id] : ''; })); };
  var wide = last > 1 ? sheet.getRange(2, 1, last - 1, 9 + more).getValues() : [];
  var cells = wide.map(function (c) { return c.slice(0, 4).concat(c.slice(4 + more)); });      // 拿掉公司欄，剩下固定的九格
  var FIELDS = ['品名', '條碼', '分類', '牌價', '常用', '優惠'];
  var seen = {};
  var diffs = [];
  var count = 0;
  var dup = 0;
  var ticked = 0;
  var baseBad = 0;
  var notInLog = 0;
  var blankBelow = 0;
  var orderOk = true;
  var before = null;
  var cmp = function (x, y) { return x < y ? -1 : (x > y ? 1 : 0); };
  cells.forEach(function (c, n) {
    var id = trim(c[7]);
    if (id === '') { blankBelow += 1; return; }
    count += 1;
    if (seen[id]) dup += 1;
    seen[id] = true;
    if (c[6] === true) ticked += 1;
    var got = [trim(c[0]), trim(c[1]), trim(c[2]), c[3], c[4] === true, trim(c[5])];
    var key = [got[2], got[0], id];
    if (before && (cmp(before[0], key[0]) || cmp(before[1], key[1]) || cmp(before[2], key[2])) > 0) orderOk = false;
    before = key;
    if (!Object.prototype.hasOwnProperty.call(want, id)) { notInLog += 1; return; }
    var w = want[id];
    var off = [];
    for (var f = 0; f < 6; f++) { if (got[f] !== w[f]) off.push(FIELDS[f]); }
    if (JSON.stringify(companies.map(function (id) { return wide[n][columnOf[id]]; })) !== ownOf(own[id])) off.push('專案價');
    if (off.length > 0 && diffs.length < 5) diffs.push('第 ' + (n + 2) + ' 列：' + off.join('、'));
    if (off.length > 0) diffs.total = (diffs.total || 0) + 1;
    try {
      var b = JSON.parse(trim(c[8]));
      if (JSON.stringify([trim(b.n), trim(b.b), trim(b.c), b.p, b.s === true, trim(b.o)]) !== JSON.stringify(w) || ownOf(b.w) !== ownOf(own[id])) baseBad += 1;
    } catch (err) { baseBad += 1; }
  });
  var missing = Object.keys(want).filter(function (id) { return !seen[id]; }).length;
  var ruleAt = function (r, c) {
    var v = sheet.getRange(r, c).getDataValidation();
    if (!v) return null;
    var values = v.getCriteriaValues();
    return String(v.getCriteriaType()) + (values.length > 0 && values[0] && typeof values[0].getA1Notation === 'function' ? ' ' + values[0].getA1Notation() + (v.getAllowInvalid() ? '（可以打別的）' : '') : '');
  };
  var width = sheet.getMaxColumns();
  var types = {};
  cells.forEach(function (c) { if (trim(c[7]) !== '') { var t = typeof c[3]; types[t] = (types[t] || 0) + 1; } });
  report.sheet = {
    products: count, blankRowsBelow: blankBelow, sameId: dup, deleteTicked: ticked, notInLog: notInLog, missingFromSheet: missing,
    differ: diffs.total || 0, differAt: diffs.slice(0, 5), baseDiffers: baseBad, sortedByCategoryThenName: orderOk,
    starred: cells.filter(function (c) { return trim(c[7]) !== '' && c[4] === true; }).length,
    withPromo: cells.filter(function (c) { return trim(c[7]) !== '' && trim(c[5]) !== ''; }).length,
    withBarcode: cells.filter(function (c) { return trim(c[7]) !== '' && trim(c[1]) !== ''; }).length,
    priceTypes: types,
    companies: more, companiesOff: more - companies.length + alive - companies.length      // 公司欄有幾欄；表上多的、少的各算一欄
  };
  report.look = {
    columns: width, frozen: sheet.getFrozenRows(),
    promoNamesInRow1: titles.slice(10 + more).filter(function (v) { return v !== ''; }).length,
    hidden: [7, 8, 9, 10, 11].map(function (c) { return c + more <= width ? sheet.isColumnHiddenByUser(c + more) : null; }),
    formats: [sheet.getRange(2, 2).getNumberFormat(), sheet.getRange(2, 4).getNumberFormat(), sheet.getRange(2, 6 + more).getNumberFormat()],
    rules: { star: ruleAt(2, 5 + more), promo: ruleAt(2, 6 + more), del: ruleAt(2, 7 + more), name: ruleAt(2, 1),
      lastSpare: ruleAt(1 + count + 50, 6 + more), belowSpare: ruleAt(2 + count + 50, 6 + more) },
    note: sheet.getRange(1, 1).getNote().length > 0
  };
  console.log('檢查結果：' + JSON.stringify(report));
}
