
// 暫時的演練，試完就刪掉：在暫時的分頁上，真的讓小程式記幾筆問題、把「商品」分頁標成沒跟上再標回來，
// 看在真的 Google 上對不對：出錯的原因寫成什麼樣、= 開頭的字會不會被當成公式、同樣的問題只記一列、
// 舊的列會刪、標籤的紅色設得上去也拿得掉、提示讀回來一樣。
// 用法：整段貼在 Code.gs 最下面、存檔，執行 tryProblemsTmp，到「執行記錄」看「演練結果」；做完把這一段刪掉、存檔。
// 只碰名字開頭是「tmp-演練」的分頁；正式的「問題紀錄」「商品」和其他分頁、指令碼屬性都不碰（連結碼只讀來遮住用）。
// 做完全部收掉，小程式記問題的地方也換回正式的「問題紀錄」。結果裡沒有任何資料的內容。
function tryProblemsTmp() {
  var PROBLEMS = 'tmp-演練-問題紀錄';
  var PRODUCTS = 'tmp-演練-商品';
  var TIME = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/;
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var zone = book.getSpreadsheetTimeZone();
  var names = function () { return book.getSheets().map(function (s) { return s.getName(); }); };
  var report = { zone: zone };
  var beforeNames = names();
  var realName = PROBLEM_SHEET;
  var realKeep = PROBLEM_KEEP;
  // 正式的「問題紀錄」現在有幾列（還不存在是 -1）；做完再看一次，應該一樣。
  var realRows = function () {
    var s = book.getSheetByName(realName);
    return s ? s.getLastRow() : -1;
  };
  var realRowsBefore = realRows();
  [PROBLEMS, PRODUCTS].forEach(function (n) { if (book.getSheetByName(n)) throw new Error('已經有叫「' + n + '」的分頁，不演練'); });

  // 演練的這一段時間，問題改記到暫時的分頁，上限改成 3 列（才試得到「舊的先刪」）。
  PROBLEM_SHEET = PROBLEMS;
  PROBLEM_KEEP = 3;
  try {
    var rows = function () {
      var s = book.getSheetByName(PROBLEMS);
      return s && s.getLastRow() > 1 ? s.getRange(2, 1, s.getLastRow() - 1, PROBLEM_HEAD.length).getValues() : [];
    };
    var last = function (list) { return list.length > 0 ? list[list.length - 1] : null; };

    // 1. 一個真的錯誤（在暫時的分頁上，寫入的列欄數和範圍不合），照同步出錯的寫法記下來。
    var products = book.insertSheet(PRODUCTS, book.getNumSheets());
    var real = null;
    try {
      products.getRange(1, 1, 1, 2).setValues([['只有一格']]);
    } catch (err) {
      real = err;
    }
    if (!real) throw new Error('預期會出錯的動作沒有出錯');
    noteProblem_('tmptest', '同步', real, []);
    var sheet = book.getSheetByName(PROBLEMS);
    if (!sheet) throw new Error('問題沒有記下來（暫時的「問題紀錄」沒有建立）');
    var first = rows();
    report.created = {
      atEnd: last(names()) === PROBLEMS,
      head: sheet.getRange(1, 1, 1, PROBLEM_HEAD.length).getValues()[0],
      cols: sheet.getMaxColumns(),
      frozen: sheet.getFrozenRows(),
      // 時間的寫法對不對、哪一套、哪裡、次數、「最近一次」是不是和時間一樣。
      row: first.length === 1 ? [TIME.test(String(first[0][0])), first[0][1], first[0][2], first[0][4], first[0][5] === first[0][0]] : null,
      // 真的 Google 把出錯的原因與位置寫成什麼樣（只有訊息與函式、行號，沒有資料的內容）。
      reason: first.length === 1 ? first[0][3] : null
    };

    // 2. 同一個問題再一次：還是一列，次數 2。
    noteProblem_('tmptest', '同步', real, []);
    var again = rows();
    report.repeat = { rows: again.length, count: last(again) ? last(again)[4] : null };

    // 3. = 開頭的原因、裡面有要遮住的字：寫進去之後是文字（前面補了一個空白）、不是公式；要遮的字不見了。
    //    formula 應該是空的；如果不是空的，表示那一格被試算表當成公式了。
    var SECRET = 'tmpsecret' + 'ZZZZZZZZZZZZZZZZZZZZ';
    noteProblem_('tmptest', '同步', '=1+1 ' + SECRET, [SECRET]);
    var third = last(rows());
    report.formula = {
      value: third ? third[3] : null,
      formula: sheet.getRange(sheet.getLastRow(), 4).getFormula(),
      isText: !!third && typeof third[3] === 'string',
      hidden: !!third && String(third[3]).indexOf(SECRET) < 0
    };

    // 4. 超過上限（演練時是 3 列）：舊的先刪，標題列還在。
    noteProblem_('tmptest', '同步', '第四種', []);
    noteProblem_('tmptest', '同步', '第五種', []);
    var kept = rows();
    report.trim = { rows: kept.length, reasons: kept.map(function (r) { return String(r[3]).slice(0, 12); }), head: sheet.getRange(1, 1).getValue() };

    // 5. 「商品」分頁的標籤與提示（用暫時的分頁）：標成沒跟上 → 紅色＋提醒；標回來 → 沒有顏色＋「上次自動跟上」。
    var app = { products: PRODUCTS };
    var env = { now: function () { return Date.now(); }, logTime: function (ms) { return Utilities.formatDate(new Date(ms), zone, LOG_TIME); } };
    var colorBefore = products.getTabColor();
    markFollow_(book, app, env, null, true, true);
    var badNote = products.getRange(1, 1).getNote();
    var colorBad = products.getTabColor();
    var redSeen = isFollowRed_(products);
    // 這一次不強制寫：因為標籤是紅的，所以照樣要寫、要把紅色拿掉。
    markFollow_(book, app, env, { sets: 1, adds: 0, drops: 0, list: false }, false, false);
    var goodNote = products.getRange(1, 1).getNote();
    report.mark = {
      colorBefore: colorBefore,
      colorBad: colorBad,
      redSeen: redSeen,
      colorAfter: products.getTabColor(),
      badLine: badNote.split('\n').pop().replace(TIME, '〔時間〕'),
      badKeepsHelp: badNote.indexOf(PRODUCT_NOTE) === 0,
      goodLine: followLineOf(goodNote).replace(TIME, '〔時間〕'),
      goodKeepsHelp: goodNote.indexOf(PRODUCT_NOTE) === 0
    };
    // 擁有人自己設的顏色不動。
    products.setTabColor('#00ff00');
    markFollow_(book, app, env, { sets: 1, adds: 0, drops: 0, list: false }, false, true);
    report.mark.ownColorKept = products.getTabColor();
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
  } finally {
    PROBLEM_SHEET = realName;
    PROBLEM_KEEP = realKeep;
    // 收拾：暫時的分頁全部拿掉，再看正式的東西是不是原樣。
    var stuck = [];
    [PROBLEMS, PRODUCTS].forEach(function (n) {
      try {
        var s = book.getSheetByName(n);
        if (s) book.deleteSheet(s);
      } catch (err) {
        stuck.push(n + '：' + String(err && err.message ? err.message : err));
      }
    });
    report.cleanup = {
      stuck: stuck,
      sheetsSameAsBefore: JSON.stringify(names()) === JSON.stringify(beforeNames),
      sheets: names().length,
      realProblemRowsBefore: realRowsBefore,
      realProblemRowsAfter: realRows()
    };
    console.log('演練結果：' + JSON.stringify(report));
  }
}
