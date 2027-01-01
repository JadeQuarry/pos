
// 暫時用的檢查，用完就刪掉。換成有「編號的檢查」的小程式之後、更新部署之前，先看兩件事：
//
//   checkIdsTmp（只讀不寫）：現有的 log 與裝置分頁裡，有沒有新規則會擋掉的編號、有沒有已經被當成公式的格子。
//     結果的 clean 是 true（每一項都是 0）才更新部署：這樣現有的資料與已經核准的裝置都不會受影響。
//     refused：用新規則檢查會被擋掉的列數；riskyFirst：編號開頭是 = + - @ ' 的；notText：編號那一格不是文字的；
//     unreadable：內容讀不出來的；cannotStore：內容照新的切格規則放不下的；formulas：整個分頁裡被當成公式的格子數。
//     products 是「商品」分頁裡公式的格子數，只是順便看（擁有人自己可以在那裡打公式），不算進 clean。
//
//   probeCellsTmp（只寫暫時的分頁，做完刪掉）：把各種開頭的字寫進純文字格式的格子，看試算表會把它變成什麼。
//     每一項是 [名稱, 讀回來和寫進去的一不一樣（1 一樣、0 不一樣）, 是不是公式（1 是、0 不是）, 讀回來的型別, 不一樣時讀回來的值]。
//     changed 是不一樣的名稱，formulas 是變成公式的名稱。英文與常見符號以外的字用 \uXXXX 表示，才看得出來。
//
// 用法：整段貼在 Code.gs 最下面、存檔，執行要用的那一支，到「執行記錄」看結果；做完把這一段刪掉、存檔。
// 結果裡只有數量與測試用的字，沒有任何資料的內容。

function checkIdsTmp() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var report = { apps: [], clean: true };
  var count = function (grid) {
    var n = 0;
    grid.forEach(function (line) { line.forEach(function (cell) { if (cell !== '') n += 1; }); });
    return n;
  };
  Object.keys(APPS).forEach(function (key) {
    var app = APPS[key];
    var one = { app: key };
    report.apps.push(one);

    // log：每一列當成「裝置送來的資料」，用現在這一版的規則檢查一次。
    var log = book.getSheetByName(app.log);
    if (!log) {
      one.log = { rows: -1 };
    } else if (log.getLastRow() < 2) {
      one.log = { rows: 0 };
    } else {
      var rows = log.getLastRow() - 1;
      var range = log.getRange(2, 1, rows, LOG_HEAD.length);
      var values = range.getValues();
      var stat = { rows: rows, refused: 0, riskyFirst: 0, notText: 0, unreadable: 0, cannotStore: 0, formulas: count(range.getFormulas()) };
      values.forEach(function (row) {
        var id = row[4];
        if (typeof id !== 'string') stat.notText += 1;
        else if (id !== '' && RISKY_FIRST.indexOf(id.charAt(0)) >= 0) stat.riskyFirst += 1;
        var doc = null;
        try {
          doc = rowToDoc(row.map(function (cell) { return cell === null || cell === undefined ? '' : String(cell); }));
        } catch (err) {
          doc = null;
        }
        if (!doc || (doc.d !== 1 && doc.v === undefined)) {
          stat.unreadable += 1;
          return;
        }
        var plain = { k: doc.k, i: doc.i, a: doc.a, d: doc.d, v: doc.v, s: doc.s };
        if (!isDocShape(plain, app.kinds)) stat.refused += 1;
        if (!splitJson(jsonOf(plain))) stat.cannotStore += 1;
      });
      one.log = stat;
      if (stat.refused + stat.riskyFirst + stat.notText + stat.unreadable + stat.cannotStore + stat.formulas > 0) report.clean = false;
    }

    // 裝置分頁：「裝置識別碼」那一欄用現在這一版的規則檢查。
    var devices = book.getSheetByName(app.devices2);
    if (!devices) {
      one.devices = { rows: -1 };
    } else if (devices.getLastRow() < 2) {
      one.devices = { rows: 0 };
    } else {
      var count2 = devices.getLastRow() - 1;
      var all = devices.getRange(2, 1, count2, devices.getMaxColumns());
      var ids = devices.getRange(2, colOf_(app, 'id'), count2, 1).getValues();
      var d = { rows: count2, refused: 0, formulas: count(all.getFormulas()) };
      ids.forEach(function (line) { if (!DEVICE_ID.test(String(line[0]))) d.refused += 1; });
      one.devices = d;
      if (d.refused + d.formulas > 0) report.clean = false;
    }

    // 商品分頁（只有 POS 有）：順便數公式的格子，不算進 clean。
    if (app.products) {
      var products = book.getSheetByName(app.products);
      if (!products) one.products = { scanned: -1 };
      else if (products.getLastRow() < 2) one.products = { scanned: 0 };
      else {
        // scanned 是看了幾列（含下面預留給新商品的空白列），不是商品的數量。
        var count3 = products.getLastRow() - 1;
        one.products = { scanned: count3, formulas: count(products.getRange(2, 1, count3, products.getMaxColumns()).getFormulas()) };
      }
    }
  });
  console.log('檢查結果：' + JSON.stringify(report));
}

function probeCellsTmp() {
  var TEMP = 'tmp-演練-格子';
  // [名稱, 要寫進去的字]
  var TEXTS = [
    ['=', '=1+1'], ['+digit', '+1'], ['+word', '+abc'], ['-digit', '-1'], ['-word', '-abc'], ['@', '@x'], ['quote', "'x"],
    ['space=', ' =1+1'], ['mid=', 'a=b'],
    ['tab=', '\t=1+1'], ['newline=', '\n=1+1'], ['nbsp=', '\u00a0=1+1'], ['widespace=', '\u3000=1+1'], ['zwsp=', '\u200b=1+1'], ['bom=', '\ufeff=1+1'],
    ['wide=', '\uff1d1+1'], ['wide+', '\uff0b1'], ['wide-', '\uff0d1'], ['wide@', '\uff20x'], ['widequote', '\uff07x'],
    ['1e5', '1e5'], ['007', '007'], ['time', '2026-12-31 13:22:00'], ['TRUE', 'TRUE'], ['percent', '50%'], ['hexlike', '12e4567890abcdef']
  ];
  var esc = function (text) {
    return String(text).replace(/[^\x20-\x7e]/g, function (ch) { return '\\u' + ('000' + ch.charCodeAt(0).toString(16)).slice(-4); });
  };
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (book.getSheetByName(TEMP)) throw new Error('已經有叫「' + TEMP + '」的分頁，不試');
  var report = { cells: [], changed: [], formulas: [], tmpLeft: null };
  var sheet = book.insertSheet(TEMP, book.getNumSheets());
  try {
    var range = sheet.getRange(1, 1, TEXTS.length, 1);
    // 和小程式寫 log 的方式一樣：先設成純文字，再寫進去。
    range.setNumberFormat('@').setValues(TEXTS.map(function (one) { return [one[1]]; }));
    SpreadsheetApp.flush();
    var values = range.getValues();
    var formulas = range.getFormulas();
    TEXTS.forEach(function (one, n) {
      var same = values[n][0] === one[1];
      var isFormula = formulas[n][0] !== '';
      report.cells.push([one[0], same ? 1 : 0, isFormula ? 1 : 0, typeof values[n][0], same ? '' : esc(values[n][0]).substring(0, 40)]);
      if (!same) report.changed.push(one[0]);
      if (isFormula) report.formulas.push(one[0]);
    });
  } finally {
    book.deleteSheet(sheet);
    report.tmpLeft = book.getSheets().map(function (s) { return s.getName(); }).filter(function (n) { return n.indexOf('tmp-') === 0; });
  }
  console.log('試格子的結果：' + JSON.stringify(report));
}
