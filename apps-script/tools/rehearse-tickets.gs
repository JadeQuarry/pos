
// 暫時的演練，試完就刪掉：號碼牌（一個裝置只給一支手機用）換到正式的部署之前，
// 用暫時的分頁與暫時的指令碼屬性，在真的 Google 上照正式的程式跑一遍：
// 申請 → 核准 → 發第一張 → 沒到時間不換 → 到時間換一張 → 帶上一張來補發 → 帶作廢的來被發現（勾拿掉、寫提示、記問題）
// → 已停用時怎麼回 → 把勾打回去恢復 → 舊版 App 不帶號碼牌。
// 用法：整段貼在 Code.gs 最下面、存檔，執行 tryTicketsTmp，到「執行記錄」看「演練結果」；做完把這一段刪掉、存檔。
// 只碰名字開頭是「tmp-演練」的分頁，和名稱裡有 _tmptest 的指令碼屬性；正式的「裝置」「log」「問題紀錄」分頁、
// 正式裝置的號碼牌記錄都不碰（連結碼只讀來申請用，不會寫出來）。做完全部收掉。
// 結果裡只有對不對、幾個字、狀態，沒有號碼牌、連結碼，也沒有正式裝置的任何資料。
function tryTicketsTmp() {
  var NAME = 'tmptest';
  var LOG = 'tmp-演練-log';
  var DEV = 'tmp-演練-裝置';
  var OLD = 'tmp-演練-舊裝置';
  var PROBLEMS = 'tmp-演練-問題紀錄';
  var TEMP = [LOG, LOG + TEMP_SUFFIX, DEV, OLD, PROBLEMS];
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var names = function () { return book.getSheets().map(function (s) { return s.getName(); }); };
  var tmpKeys = function () { return props.getKeys().filter(function (k) { return k.indexOf('_' + NAME) >= 0; }); };
  // 正式裝置的號碼牌記錄：幾筆、內容合起來打亂後的樣子（只用來比對前後一不一樣，不寫出來）。
  var realTickets = function () {
    var keys = props.getKeys().filter(function (k) { return k.indexOf(TICKET_KEY) === 0 && k.indexOf('_' + NAME) < 0; }).sort();
    var all = keys.map(function (k) { return k + '=' + props.getProperty(k); }).join('\n');
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, all);
    var mark = '';
    for (var n = 0; n < bytes.length; n++) mark += ('0' + ((bytes[n] + 256) % 256).toString(16)).slice(-2);
    return { count: keys.length, mark: mark };
  };

  TEMP.forEach(function (n) { if (book.getSheetByName(n)) throw new Error('已經有叫「' + n + '」的分頁，不演練'); });
  if (tmpKeys().length > 0) throw new Error('上一次演練留下的暫時屬性還在，不演練');
  if (Object.prototype.hasOwnProperty.call(APPS, NAME)) throw new Error('已經有叫 ' + NAME + ' 的 App，不演練');

  var report = {};
  var beforeNames = names();
  var realBefore = realTickets();
  var realProblem = PROBLEM_SHEET;
  // 演練的這一段時間：多一套叫「演練」的 App（分頁都是暫時的），問題改記到暫時的分頁。
  PROBLEM_SHEET = PROBLEMS;
  APPS[NAME] = { name: '演練', prefix: 'TMP1', url: '', log: LOG, devices: OLD, devices2: DEV, kinds: APPS.pos.kinds };
  try {
    var rid = Utilities.getUuid().replace(/-/g, '');
    var device = { id: 'tmpdevice' + rid.slice(0, 8), secret: 's' + (rid + Utilities.getUuid().replace(/-/g, '')).slice(0, 42) };
    var key = TICKET_KEY + NAME + '_' + device.id;
    var isTicket = function (t) { return typeof t === 'string' && /^[0-9a-f]{32}$/.test(t); };
    var who = function (t) { return t === undefined ? { id: device.id, secret: device.secret } : { id: device.id, secret: device.secret, t: t }; };
    // 每一次請求都重新包一次環境，和正式收到請求時一樣。
    var call = function (req) { return handleRequest(req, sheetEnv_(APPS[NAME], NAME)); };
    var hello = function (t) { return call({ v: 2, op: 'hello', device: who(t) }); };
    var sync = function (t) { return call({ v: 2, op: 'sync', device: who(t), since: 0 }); };
    var record = function () {
      var raw = props.getProperty(key);
      return raw ? JSON.parse(raw) : null;
    };
    var keysOf = function (obj) { return obj ? Object.keys(obj).sort().join(',') : ''; };
    var lastProblem = function () {
      var s = book.getSheetByName(PROBLEMS);
      if (!s || s.getLastRow() < 2) return null;
      var row = s.getRange(s.getLastRow(), 1, 1, PROBLEM_HEAD.length).getValues()[0];
      return [String(row[1]), String(row[2]), String(row[3]), String(row[4])];
    };

    // 1. 申請：暫時的裝置分頁多一列，等待核准。
    prepareSheet_(book, LOG, LOG_HEAD);
    var env = sheetEnv_(APPS[NAME], NAME);
    var joined = handleRequest({ v: 2, op: 'join', invite: env.invite, device: Object.assign(who(''), { name: '演練手機' }) }, env);
    report.joined = joined.state;
    var sheet = book.getSheetByName(DEV);
    var ids = sheet.getRange(2, COL.id, Math.max(1, sheet.getLastRow() - 1), 1).getValues();
    var at = 0;
    for (var n = 0; n < ids.length; n++) if (String(ids[n][0]) === device.id) at = n + 2;
    if (!at) throw new Error('暫時的裝置分頁沒有這一列');
    var cell = sheet.getRange(at, COL.ok);

    // 2. 擁有人打勾 → 第一張號碼牌。
    cell.setValue(true);
    var first = hello('');
    var t1 = first.t;
    report.first = { state: first.state, ticket: isTicket(t1), code: first.device ? first.device.code : '' };
    var raw1 = props.getProperty(key);
    var r1 = record();
    report.record = {
      keys: keysOf(r1),
      mark: !!r1 && r1.c === env.hash(String(t1)).slice(0, TICKET_MARK),
      prevEmpty: !!r1 && r1.p === '',
      fresh: !!r1 && Math.abs(r1.at - Date.now()) < 60000,
      hidesTicket: !!raw1 && raw1.indexOf(String(t1)) < 0,
      // 回應裡附的次序（tn）就是記錄裡發的時間。
      numbered: !!r1 && typeof first.tn === 'number' && first.tn === r1.at
    };

    // 3. 帶同一張再來（還沒到換號的時間）：通過、不發新的、記錄不動。
    var same = sync(t1);
    report.same = { ok: same.ok === true, issued: 't' in same, numbered: 'tn' in same, writes: props.getProperty(key) === raw1 ? 0 : 1 };

    // 4. 把記錄裡的時間往前改 5 分鐘（等於時間到了）：換一張，原本那張變成上一張。
    r1.at -= TICKET_MS;
    props.setProperty(key, JSON.stringify(r1));
    var rotated = sync(t1);
    var t2 = rotated.t;
    var r2 = record();
    // later：後發的次序一定比記錄裡上一張的大（手機靠這個留下比較新的那一張）。
    // 這一步的上一張時間是上面往前改過的，所以和第一張比只能說「不會比較小」（同一毫秒做完時會一樣大）。
    report.rotated = {
      ok: rotated.ok === true, issued: isTicket(t2), differs: t2 !== t1, prevIsOld: !!r2 && r2.p === r1.c,
      later: !!r2 && rotated.tn === r2.at && rotated.tn > r1.at && rotated.tn >= first.tn
    };

    // 5. 另一支手機帶著上一張來：補發一張，第二張作廢。
    var again = sync(t1);
    var t3 = again.t;
    report.again = { ok: again.ok === true, issued: isTicket(t3), differs: t3 !== t2 && t3 !== t1, later: again.tn > rotated.tn };

    // 6. 第一支帶著作廢的第二張來：被發現。勾拿掉、記成停用、那一格有提示、問題紀錄多一列。
    var found = sync(t2);
    var note = cell.getNote();
    report.dup = {
      answer: JSON.stringify(found),
      ticked: cell.getValue() === true,
      record: keysOf(record()),
      noteDated: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} /.test(note),
      noteSays: [note.indexOf('（代號 A）') >= 0, note.indexOf('換新的身分重新申請') >= 0, note.indexOf('把這一列的勾打回去') >= 0],
      noteLines: note === '' ? 0 : note.split('\n').length,
      problem: lastProblem()
    };

    // 7. 已停用：新版 App 問狀態、同步；舊版 App（不帶號碼牌）問狀態。
    report.stopped = [hello(t3).state, JSON.stringify(sync(t3)), hello(undefined).state];

    // 8. 擁有人把勾打回去：帶什麼來都收，發新的，提示清掉。
    cell.setValue(true);
    var back = hello(t3);
    var t4 = back.t;
    report.back = { state: back.state, issued: isTicket(t4) && t4 !== t3, later: back.tn > again.tn, noteCleared: cell.getNote() === '', record: keysOf(record()) };

    // 9. 用過號碼牌之後，舊版 App 不帶號碼牌來同步：不收，問題紀錄寫一筆。
    var old = sync(undefined);
    report.oldApp = { answer: JSON.stringify(old), problem: lastProblem() };
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
  } finally {
    PROBLEM_SHEET = realProblem;
    delete APPS[NAME];
    // 收拾：暫時的分頁與屬性全部拿掉，再看正式的東西是不是原樣。
    var stuck = [];
    TEMP.forEach(function (n) {
      try {
        var s = book.getSheetByName(n);
        if (s) book.deleteSheet(s);
      } catch (err) {
        stuck.push(n);
      }
    });
    try {
      tmpKeys().forEach(function (k) { props.deleteProperty(k); });
    } catch (err) {
      stuck.push('屬性');
    }
    var realAfter = realTickets();
    report.cleanup = {
      stuck: stuck,
      sheetsSameAsBefore: JSON.stringify(names()) === JSON.stringify(beforeNames),
      propsLeft: tmpKeys().length,
      realTickets: realAfter.count,
      realTicketsSame: realAfter.count === realBefore.count && realAfter.mark === realBefore.mark
    };
  }
  console.log('演練結果：' + JSON.stringify(report));
}
