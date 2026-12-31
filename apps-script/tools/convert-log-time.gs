
// 暫時用的程式，用完就刪掉：把 log、stock-log「時間」欄裡舊的寫法（世界標準時間，像 2026-12-31T05:22:00.280Z）
// 換成現在的寫法（試算表時區的當地時間，像 2026-12-31 13:22:00）。
// 現在的小程式寫新的列本來就用當地時間；這裡處理的是以前留下來的列。
//
// 用法：整段貼在 Code.gs 最下面、存檔。
//   1. 先執行 tryLogTimeTmp（演練）：把「時間」欄抄到暫時的分頁上換算一次、核對、再把暫時的分頁刪掉；正式的分頁不動。
//      到「執行記錄」看「演練結果」：zone 是試算表的時區、offsets 是每一列加了幾小時（台北應該全部是 +08:00）；
//      asText、match 都是 true 表示寫進去之後還是純文字、和算出來的一樣；tmpLeft 是空的表示暫時的分頁收掉了。
//   2. 沒問題再執行 convertLogTimeTmp（正式換算）。「換算結果」裡 othersSame 是 true、left 是 0 就是好了。
//   3. 把這一段刪掉、存檔。
//
// 只會寫 log、stock-log 的「時間」那一欄（這一欄是給人看的，小程式不會讀它），其他格子不碰。
// 已經換過的不會再動，所以重複執行沒有關係。結果裡只有時間與數量，沒有其他欄的內容。

var LOG_TIME_OLD_TMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/;
var LOG_TIME_NEW_TMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
var LOG_TIME_TEMP_TMP = 'tmp-演練-時間';

// 兩套 App 的資料分頁。
function logTimeSheetsTmp_() {
  return Object.keys(APPS).map(function (key) { return APPS[key].log; });
}

// 差幾分鐘 → 「+08:00」這種寫法。
function logTimeOffsetTmp_(minutes) {
  if (!isFinite(minutes) || Math.floor(minutes) !== minutes) return '看不懂';
  var abs = Math.abs(minutes);
  var two = function (n) { return (n < 10 ? '0' : '') + n; };
  return (minutes < 0 ? '-' : '+') + two(Math.floor(abs / 60)) + ':' + two(abs % 60);
}

// 「時間」那一欄的值（getValues 讀出來的 [[值], …]）→ 要寫回去的樣子與統計。
// old：舊寫法、這一次會換的；done：已經是新寫法；other：別的字或空白（原樣留著）；odd：不是文字的格子（有的話整個分頁不寫）。
// offsets：換算後和原本差多少（每一種各有幾列）；first、last：第一列與最後一列的 [原本, 換算後]。
function logTimePlanTmp_(values, zone) {
  var out = [];
  var stat = { old: 0, done: 0, other: 0, odd: 0, offsets: {}, first: null, last: null };
  for (var n = 0; n < values.length; n++) {
    var cell = values[n][0];
    if (typeof cell !== 'string') { stat.odd += 1; out.push([cell]); continue; }
    var m = LOG_TIME_OLD_TMP.exec(cell);
    var ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
    // 月份寫 13、秒數寫 99 那種不存在的時間不算舊寫法，原樣留著。
    if (!m || isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== cell.slice(0, 19)) {
      if (LOG_TIME_NEW_TMP.test(cell)) stat.done += 1; else stat.other += 1;
      out.push([cell]);
      continue;
    }
    var text = Utilities.formatDate(new Date(ms), zone, LOG_TIME);
    // 把換完的字當成世界標準時間來看，和原本差幾分鐘，就是這一列加了多少。
    var p = LOG_TIME_NEW_TMP.exec(text);
    var key = p ? logTimeOffsetTmp_((Date.UTC(+p[1], +p[2] - 1, +p[3], +p[4], +p[5], +p[6]) - ms) / 60000) : '看不懂';
    stat.offsets[key] = (stat.offsets[key] || 0) + 1;
    stat.old += 1;
    if (!stat.first) stat.first = [cell, text];
    stat.last = [cell, text];
    out.push([text]);
  }
  return { out: out, stat: stat };
}

// 把統計抄進回報裡。
function logTimeNoteTmp_(one, stat) {
  ['old', 'done', 'other', 'odd', 'offsets', 'first', 'last'].forEach(function (key) { one[key] = stat[key]; });
}

// 演練：正式的分頁只讀不寫。把「時間」欄抄到暫時的分頁，照正式換算的寫法寫一次再讀回來——還是純文字嗎、和算出來的一樣嗎。
function tryLogTimeTmp() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var zone = book.getSpreadsheetTimeZone();
  if (book.getSheetByName(LOG_TIME_TEMP_TMP)) throw new Error('已經有叫「' + LOG_TIME_TEMP_TMP + '」的分頁，不演練');
  var report = { zone: zone, sheets: [], tmpLeft: null };
  try {
    logTimeSheetsTmp_().forEach(function (name) {
      var sheet = book.getSheetByName(name);
      if (!sheet) { report.sheets.push({ name: name, skipped: '沒有這個分頁' }); return; }
      var count = Math.max(0, sheet.getLastRow() - 1);
      var one = { name: name, rows: count };
      report.sheets.push(one);
      if (String(sheet.getRange(1, 2).getValue()) !== LOG_HEAD[1]) { one.skipped = '標題列不一樣'; return; }
      if (count < 1) return;
      var values = sheet.getRange(2, 2, count, 1).getValues();
      var plan = logTimePlanTmp_(values, zone);
      logTimeNoteTmp_(one, plan.stat);
      if (plan.stat.odd > 0) { one.skipped = '有不是文字的格子'; return; }
      var temp = book.insertSheet(LOG_TIME_TEMP_TMP);
      try {
        ensureRows_(temp, count + 1);
        temp.getRange(2, 2, count, 1).setNumberFormat('@').setValues(values);      // 先放成和正式分頁一樣的樣子
        temp.getRange(2, 2, count, 1).setNumberFormat('@').setValues(plan.out);    // 再照正式換算的寫法寫
        SpreadsheetApp.flush();
        var got = temp.getRange(2, 2, count, 1).getValues();
        one.asText = got.every(function (r) { return typeof r[0] === 'string'; });
        one.match = got.length === plan.out.length && got.every(function (r, n) { return r[0] === plan.out[n][0]; });
      } finally {
        book.deleteSheet(temp);
      }
    });
  } finally {
    var left = book.getSheetByName(LOG_TIME_TEMP_TMP);
    if (left) book.deleteSheet(left);
    // 做完之後名字開頭是 tmp- 的分頁（應該一個都沒有）。
    report.tmpLeft = book.getSheets().map(function (s) { return s.getName(); }).filter(function (n) { return n.indexOf('tmp-') === 0; });
  }
  console.log('演練結果：' + JSON.stringify(report));
}

// 正式換算。和裝置同步用同一把鎖，所以換算的這幾秒不會有新的列插進來。
function convertLogTimeTmp() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var zone = book.getSpreadsheetTimeZone();
  var report = { zone: zone, sheets: [] };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('有裝置正在同步，請過一分鐘再試一次');
  try {
    logTimeSheetsTmp_().forEach(function (name) {
      var sheet = book.getSheetByName(name);
      if (!sheet) { report.sheets.push({ name: name, skipped: '沒有這個分頁' }); return; }
      var count = Math.max(0, sheet.getLastRow() - 1);
      var one = { name: name, rows: count, written: 0 };
      report.sheets.push(one);
      if (String(sheet.getRange(1, 2).getValue()) !== LOG_HEAD[1]) { one.skipped = '標題列不一樣'; return; }
      if (count < 1) return;
      var width = LOG_HEAD.length;
      var before = sheet.getRange(2, 1, count, width).getValues();
      var plan = logTimePlanTmp_(before.map(function (r) { return [r[1]]; }), zone);
      logTimeNoteTmp_(one, plan.stat);
      if (plan.stat.odd > 0) { one.skipped = '有不是文字的格子'; return; }
      if (plan.stat.old === 0) return;
      sheet.getRange(2, 2, count, 1).setNumberFormat('@').setValues(plan.out);
      SpreadsheetApp.flush();
      one.written = count;
      // 寫完整個分頁再讀一次：其他欄一格都沒變、時間欄就是剛才算出來的、沒有舊的寫法留著。
      var after = sheet.getRange(2, 1, count, width).getValues();
      var same = after.length === before.length;
      var left = 0;
      for (var n = 0; n < after.length; n++) {
        if (typeof after[n][1] === 'string' && LOG_TIME_OLD_TMP.test(after[n][1])) left += 1;
        if (!same) continue;
        if (after[n][1] !== plan.out[n][0]) same = false;
        for (var c = 0; same && c < width; c++) {
          if (c !== 1 && (typeof after[n][c] !== typeof before[n][c] || String(after[n][c]) !== String(before[n][c]))) same = false;
        }
      }
      one.othersSame = same;
      one.left = left;
    });
  } finally {
    lock.releaseLock();
  }
  console.log('換算結果：' + JSON.stringify(report));
}
