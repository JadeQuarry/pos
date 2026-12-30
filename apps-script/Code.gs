/**
 * @OnlyCurrentDoc
 *
 * 多台共用：綁在試算表上的小程式。同一支小程式服務兩套 App——POS 收銀與寄賣進銷存，
 * 各用自己的分頁（POS：log、devices；寄賣進銷存：stock-log、stock-devices），資料不會混在一起。
 *
 * 它只做三件事：核對鑰匙、把裝置傳來的資料加在資料分頁的最後、
 * 把某個流水號之後的列傳回去。它不判斷哪一份資料比較新，也不修改或刪除舊的列；
 * 誰比較新由各台裝置用同一條規則自己判斷，所以雲端不會把資料蓋掉。
 *
 * 這個檔案不含任何鑰匙。鑰匙在第一次執行 setup 時產生，存在這份試算表的指令碼屬性裡。
 * 設定步驟見專案的 docs/Google設定步驟.md。
 */

// 每一套 App：連結碼的開頭、網址、用哪兩個分頁、收哪幾種資料。請求裡沒寫是哪一套就當成 POS。
var APPS = {
  pos: {
    name: 'POS 收銀', prefix: 'POS1', url: 'https://jadequarry.github.io/pos/',
    log: 'log', devices: 'devices', kinds: ['product', 'stock', 'sale', 'promo', 'setting']
  },
  stock: {
    name: '寄賣進銷存', prefix: 'STK1', url: 'https://jadequarry.github.io/stock/',
    log: 'stock-log', devices: 'stock-devices', kinds: ['item', 'vendor', 'record', 'setting']
  }
};
var LOG_HEAD = ['rev', '時間', '裝置', '種類', '編號', '修改時間', '刪除', '摘要', '內容1', '內容2', '內容3', '內容4', '內容5'];
var DEVICE_HEAD = ['編號', '代號', '裝置識別碼', '登記時間'];
var JSON_CELLS = 5;        // 內容最多分成幾格
var CELL_CHARS = 45000;    // 一格最多放幾個字（試算表一格的上限是 50000）
var MAX_PUSH = 100;        // 一次最多收幾份
var MAX_PULL = 500;        // 一次最多回傳幾列
var MAX_WAITING = 5;       // 等待核准的新申請最多幾筆
var WAIT_MS = 7 * 24 * 60 * 60 * 1000;   // 等待超過這麼久沒核准，下一筆申請進來時移除
var NAME_MAX = 20;         // 裝置名稱最多幾個字

// ---------- 判斷邏輯（不依賴 Google 的服務，測試時跑的是同一份）----------

// 裝置編號換成字母：1 → A、26 → Z、27 → AA。
function deviceCodeOf(no) {
  if (typeof no !== 'number' || !isFinite(no) || Math.floor(no) !== no || no < 1) return '';
  var n = no;
  var out = '';
  while (n > 0) {
    var r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = (n - 1 - r) / 26;
  }
  return out;
}

function isWhole(v) {
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
}

// 一份資料的形狀：{ k 種類, i 編號, a 修改時間, d: 1 表示已刪除, v 內容, s 摘要 }
// kinds：這套 App 收哪幾種資料；沒給就用 POS 的。
function isDocShape(doc, kinds) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  if ((kinds || APPS.pos.kinds).indexOf(doc.k) < 0) return false;
  if (typeof doc.i !== 'string' || doc.i === '') return false;
  if (!isWhole(doc.a) || doc.a < 1) return false;
  if (doc.d !== undefined && doc.d !== 1) return false;
  if (doc.s !== undefined && typeof doc.s !== 'string') return false;
  if (doc.d === 1) return true;
  return !!doc.v && typeof doc.v === 'object' && !Array.isArray(doc.v);
}

function jsonOf(doc) {
  return doc.d === 1 ? '' : JSON.stringify(doc.v);
}

// 試算表可能把這些字開頭的儲存格當成公式或特殊寫法。
var RISKY_FIRST = "=+-@'";

// 把內容切成幾格，每格最多 CELL_CHARS 個字。第一格一定是 { 開頭；後面幾格的第一個字如果是危險的字，
// 就把切點往前挪，讓它留在上一格的結尾。讀回來時照順序接起來就是原本的內容。放不下回 null。
function splitJson(json) {
  var cells = [];
  var at = 0;
  while (at < json.length && cells.length < JSON_CELLS) {
    var end = Math.min(at + CELL_CHARS, json.length);
    while (end < json.length && end > at + 1 && RISKY_FIRST.indexOf(json.charAt(end)) >= 0) end -= 1;
    cells.push(json.substring(at, end));
    at = end;
  }
  if (at < json.length) return null;
  while (cells.length < JSON_CELLS) cells.push('');
  return cells;
}

// 摘要是給人看的：開頭是危險的字就補一個空白。
function safeSummary(text) {
  return text !== '' && RISKY_FIRST.indexOf(text.charAt(0)) >= 0 ? ' ' + text : text;
}

// 一份資料 → 試算表的一列。內容放不下回 null。
function docToRow(rev, time, code, doc) {
  var cells = splitJson(jsonOf(doc));
  if (!cells) return null;
  var row = [rev, time, code, doc.k, doc.i, doc.a, doc.d === 1 ? 1 : '', safeSummary(doc.s === undefined ? '' : doc.s)];
  return row.concat(cells);
}

// 試算表的一列 → 一份資料（多了 r 流水號與 dev 裝置代號）。儲存格是純文字，所以數字要轉回來。
function rowToDoc(row) {
  var doc = { r: Number(row[0]), dev: String(row[2]), k: String(row[3]), i: String(row[4]), a: Number(row[5]) };
  if (String(row[6]) === '1') {
    doc.d = 1;
  } else {
    var json = '';
    for (var n = 0; n < JSON_CELLS; n++) json += String(row[8 + n] === undefined || row[8 + n] === null ? '' : row[8 + n]);
    doc.v = JSON.parse(json);
  }
  if (String(row[7]) !== '') doc.s = String(row[7]);
  return doc;
}

function refuse(error) {
  return { ok: false, error: error };
}

// ---------- 誰可以連：連結碼只能申請，擁有人在試算表打勾才算數 ----------

function findDevice(devices, id) {
  for (var n = 0; n < devices.length; n++) {
    if (devices[n].id === id) return devices[n];
  }
  return null;
}

function hasNo(row) {
  return isWhole(row.no) && row.no >= 1;
}

// 裝置名稱是申請的人填的：去掉換行與頭尾空白、最多 NAME_MAX 個字，沒填就寫「裝置」。
// 開頭是危險的字就補一個空白（和摘要欄同一個做法）。
function deviceNameOf(name) {
  var text = typeof name === 'string' ? name : '';
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  text = text.substring(0, NAME_MAX).replace(/\s+$/, '');
  return safeSummary(text === '' ? '裝置' : text);
}

// 一列現在的狀態。打勾＝已核准；沒打勾但核准過＝已取消；其餘＝等待核准。
function deviceStateOf(row) {
  if (row.ok === true) return 'approved';
  return row.okAt ? 'revoked' : 'pending';
}

// 四位數的核對碼，同一個分頁裡不重複。它不是密碼，只是讓擁有人對得上是哪一列。
function newCheck(devices, env) {
  var used = {};
  for (var n = 0; n < devices.length; n++) {
    if (devices[n].check) used[devices[n].check] = true;
  }
  for (var tries = 0; tries < 200; tries++) {
    var picked = env.pick();
    var text = ('0000' + (isWhole(picked) && picked >= 0 ? picked % 10000 : 0)).slice(-4);
    if (!used[text]) return text;
  }
  // 抽了很多次都重複（幾乎不可能）：從 0000 起找第一個沒用過的。
  for (var k = 0; k < 10000; k++) {
    var next = ('0000' + k).slice(-4);
    if (!used[next]) return next;
  }
  return '0000';
}

// 已核准的列：還沒有編號就給一個（接在用過的最大編號後面，刪掉列也不會重發），
// 還沒寫核准時間就寫上；「最後連線」一天只寫一次。
function admit(row, env) {
  var now = env.now();
  var patch = {};
  var changed = false;
  if (!hasNo(row)) {
    var top = env.topNo();
    patch.no = (isWhole(top) && top > 0 ? top : 0) + 1;
    patch.code = deviceCodeOf(patch.no);
    env.setTopNo(patch.no);
    changed = true;
  }
  if (!row.okAt) {
    patch.okAt = env.stamp(now);
    changed = true;
  }
  var today = env.day(now);
  if (row.seenOn !== today) {
    patch.seenOn = today;
    changed = true;
  }
  if (changed) {
    env.setDevice(row.id, patch);
    for (var key in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) row[key] = patch[key];
    }
  }
}

// 告訴裝置它現在的狀態。等待與已取消的裝置只拿得到自己的核對碼，沒有任何資料。
function answerState(row, env) {
  var state = deviceStateOf(row);
  if (state !== 'approved') return { ok: true, state: state, check: row.check, time: env.now() };
  admit(row, env);
  return { ok: true, state: 'approved', device: { no: row.no, code: row.code }, rev: env.lastRev(), time: env.now() };
}

// 申請（join）：新裝置加一列；從舊版搬過來的列由原本那台認領。兩種都要連結碼，而且一律先不打勾。
// 回 null 表示可以繼續（mine 已經是它的列）；否則回拒絕的原因。
function joinDevice(req, env, devices, mine, id, hash) {
  if (typeof req.invite !== 'string' || !env.invite || req.invite !== env.invite) return refuse('invite');
  var now = env.now();
  if (mine) {
    // 舊版搬過來的列。把勾拿掉：不讓「先被打勾、後來才有人來認領」的列直接通過。
    var patch = { hash: hash, ok: false, askedAt: env.stamp(now), askedMs: now };
    if (!mine.check) patch.check = newCheck(devices, env);
    if (!mine.name) patch.name = deviceNameOf(req.device.name);
    env.setDevice(id, patch);
    return null;
  }
  // 新的申請。先清掉等太久的，再看等待中的是不是已經太多。
  var waiting = 0;
  for (var n = 0; n < devices.length; n++) {
    var d = devices[n];
    if (d.ok === true || d.okAt || hasNo(d)) continue;
    if (isWhole(d.askedMs) && now - d.askedMs > WAIT_MS) env.dropDevice(d.id);
    else waiting += 1;
  }
  if (waiting >= MAX_WAITING) return refuse('full');
  env.addDevice({
    id: id, no: '', code: '', check: newCheck(env.devices(), env), name: deviceNameOf(req.device.name),
    hash: hash, ok: false, askedAt: env.stamp(now), askedMs: now, okAt: '', seenOn: ''
  });
  return null;
}

// 處理一次請求。env 把某一套 App 的兩個分頁包起來：
// { invite, kinds, now(), lastRev(), append(rows), read(since, limit),
//   hash(text), pick(), stamp(ms), day(ms),
//   devices(), addDevice(row), setDevice(id, patch), dropDevice(id), topNo(), setTopNo(n) }
// 裝置分頁的一列：{ id, no, code, check, name, hash, ok, askedAt, askedMs, okAt, seenOn }
function handleRequest(req, env) {
  if (!req || typeof req !== 'object') return refuse('request');
  // 舊版 App 送來的：請它先更新。1.4.0 起的 App 看到 need 就改用第 2 版。
  if (req.v === 1) return { ok: false, error: 'request', need: 2 };
  if (req.v !== 2) return refuse('request');
  var op = req.op;
  if (op !== 'join' && op !== 'hello' && op !== 'sync' && op !== 'invite') return refuse('request');
  var id = req.device && typeof req.device.id === 'string' ? req.device.id : '';
  var secret = req.device && typeof req.device.secret === 'string' ? req.device.secret : '';
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id) || !/^[A-Za-z0-9_-]{40,64}$/.test(secret)) return refuse('request');

  var hash = env.hash(secret);
  var devices = env.devices();
  var mine = findDevice(devices, id);

  if (op === 'join' && (!mine || !mine.hash)) {
    var refused = joinDevice(req, env, devices, mine, id, hash);
    if (refused) return refused;
    mine = findDevice(env.devices(), id);
    if (!mine) return refuse('server');
  }

  // 從這裡開始，憑的是裝置密碼，不看連結碼。
  if (!mine || !mine.hash) return refuse('device');
  if (mine.hash !== hash) return refuse('secret');
  if (op === 'join' || op === 'hello') return answerState(mine, env);

  var state = deviceStateOf(mine);
  if (state !== 'approved') return refuse(state);   // pending 或 revoked
  admit(mine, env);

  if (op === 'invite') return { ok: true, invite: env.invite };

  var docs = req.docs === undefined ? [] : req.docs;
  if (!Array.isArray(docs) || docs.length > MAX_PUSH) return refuse('request');
  if (!isWhole(req.since) || req.since < 0) return refuse('request');
  for (var d = 0; d < docs.length; d++) {
    if (!isDocShape(docs[d], env.kinds)) return refuse('request');
    if (!splitJson(jsonOf(docs[d]))) return refuse('request');   // 內容太長，五格放不下
  }
  var limit = isWhole(req.limit) && req.limit > 0 ? Math.min(req.limit, MAX_PULL) : MAX_PULL;

  if (docs.length > 0) {
    var rev = env.lastRev();
    var time = new Date(env.now()).toISOString();
    var rows = [];
    for (var k = 0; k < docs.length; k++) rows.push(docToRow(rev + k + 1, time, mine.code, docs[k]));
    env.append(rows);
  }

  var last = env.lastRev();
  var got = env.read(req.since, limit);
  var out = [];
  for (var g = 0; g < got.length; g++) {
    var one;
    try {
      one = rowToDoc(got[g]);
    } catch (err) {
      // 這一列讀不懂（多半是被手動改過）：標成壞掉讓裝置略過，免得所有裝置都卡在這一列。
      one = { bad: 1 };
    }
    one.r = req.since + g + 1;   // 流水號照位置算，不依賴儲存格裡的數字
    out.push(one);
  }
  var reached = out.length > 0 ? out[out.length - 1].r : req.since;
  return { ok: true, docs: out, rev: last, more: reached < last, time: env.now() };
}

// ---------- 以下只在 Google Apps Script 裡執行 ----------

// 分頁的列數不夠就先往下加。新分頁只有 1000 列，直接寫到格子外面會出錯。
function ensureRows_(sheet, lastRowNeeded) {
  var max = sheet.getMaxRows();
  if (lastRowNeeded > max) sheet.insertRowsAfter(max, Math.max(lastRowNeeded - max, 1000));
}

function sheetEnv_(app) {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var log = book.getSheetByName(app.log);
  var dev = book.getSheetByName(app.devices);
  if (!log || !dev) throw new Error('還沒執行 setup');
  return {
    key: PropertiesService.getScriptProperties().getProperty('KEY'),
    kinds: app.kinds,
    now: function () { return Date.now(); },
    lastRev: function () { return Math.max(0, log.getLastRow() - 1); },
    append: function (rows) {
      var first = log.getLastRow() + 1;
      ensureRows_(log, first + rows.length - 1);
      // 先設成純文字再寫入，免得試算表把像數字或日期的文字自動轉掉。
      log.getRange(first, 1, rows.length, LOG_HEAD.length).setNumberFormat('@').setValues(rows);
    },
    read: function (since, limit) {
      var last = log.getLastRow() - 1;
      if (last <= since) return [];
      return log.getRange(since + 2, 1, Math.min(limit, last - since), LOG_HEAD.length).getValues();
    },
    devices: function () {
      var count = dev.getLastRow() - 1;
      if (count < 1) return [];
      return dev.getRange(2, 1, count, 3).getValues().map(function (r) {
        return { no: Number(r[0]), code: String(r[1]), id: String(r[2]) };
      });
    },
    addDevice: function (device) {
      var row = dev.getLastRow() + 1;
      ensureRows_(dev, row);
      dev.getRange(row, 1, 1, DEVICE_HEAD.length).setNumberFormat('@')
        .setValues([[device.no, device.code, device.id, new Date().toISOString()]]);
    }
  };
}

function answer_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// 裝置同步時呼叫的入口。
function doPost(e) {
  var req;
  try {
    req = JSON.parse(e && e.postData ? e.postData.contents : '');
  } catch (err) {
    return answer_(refuse('request'));
  }
  if (!req || typeof req !== 'object') return answer_(refuse('request'));
  // 是哪一套 App 送來的。沒寫就是 POS；不認得的一律拒絕。
  var name = req.app === undefined ? 'pos' : req.app;
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(APPS, name)) return answer_(refuse('request'));
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return answer_(refuse('busy'));
  try {
    return answer_(handleRequest(req, sheetEnv_(APPS[name])));
  } catch (err) {
    return answer_(refuse('server'));
  } finally {
    lock.releaseLock();
  }
}

// 用瀏覽器直接開網址時只顯示一句話，不透露任何資料。
function doGet() {
  return ContentService.createTextOutput('POS 多台共用的服務運作中。').setMimeType(ContentService.MimeType.TEXT);
}

function newKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
}

function prepareSheet_(book, name, head) {
  var sheet = book.getSheetByName(name) || book.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, head.length).setValues([head]);
    sheet.setFrozenRows(1);
  }
  sheet.getRange(1, 1, sheet.getMaxRows(), head.length).setNumberFormat('@');
  // 這兩個分頁是給程式用的，手動增刪列會讓各台對不起來：加上「編輯前先提醒」（不是鎖住，仍然可以看、可以複製）。
  if (sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length === 0) {
    sheet.protect().setDescription('POS 多台共用的資料，請不要手動修改').setWarningOnly(true);
  }
  return sheet;
}

// 第一次使用時執行一次：建立分頁與鑰匙。重複執行不會動到已有的資料與鑰匙。
function setup() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(APPS).forEach(function (name) {
    prepareSheet_(book, APPS[name].log, LOG_HEAD);
    prepareSheet_(book, APPS[name].devices, DEVICE_HEAD);
  });
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('KEY')) props.setProperty('KEY', newKey_());
  // 結果寫在執行紀錄裡，並在試算表右下角顯示幾秒。不用會跳出來等人按的視窗：
  // 從編輯器執行時，那種視窗是開在試算表的分頁，沒切過去按就會一直卡著。
  console.log('設定完成。接下來：右上角「部署」→「新增部署作業」→ 類型選「網頁應用程式」→ 執行身分選「我」、誰可以存取選「所有人」→ 部署，並把得到的網址（結尾是 /exec）複製起來。然後回到試算表重新整理，從選單「POS 共用」→「顯示連結碼」，第一次會請你貼上那個網址。');
  try {
    book.toast('設定完成。下一步：到程式編輯器按「部署」。', 'POS 共用', 15);
  } catch (err) {
    // 沒有畫面可以顯示也沒關係。
  }
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('POS 共用')
    .addItem('顯示連結碼', 'showLink')
    .addItem('更換部署網址', 'changeUrl')
    .addItem('重設鑰匙（所有裝置要重新連結）', 'resetKey')
    .addToUi();
}

function deploymentIdFrom_(url) {
  var m = /\/macros\/s\/([A-Za-z0-9_-]+)\/exec/.exec(String(url || ''));
  return m ? m[1] : '';
}

// 顯示連結碼。連結碼等於鑰匙，只給自己的裝置用。
function showLink() {
  var ui = SpreadsheetApp.getUi();
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key) {
    ui.alert('還沒執行 setup。請到「擴充功能 → Apps Script」執行 setup。');
    return;
  }
  // 部署網址第一次要自己貼上（小程式沒辦法可靠地知道自己被部署在哪個網址），之後會記住。
  var dep = PropertiesService.getScriptProperties().getProperty('DEP') || askUrl_();
  if (!dep) return;
  // 每一套 App 各有自己的連結碼（開頭不同），鑰匙是同一把。內容只有英數與 . _ -，可以直接放進網頁。
  var html = '<div style="font-family:sans-serif;font-size:14px;line-height:1.6">'
    + '<p>連結碼等於鑰匙，只給自己的裝置用，不要傳給別人。</p>';
  Object.keys(APPS).forEach(function (name) {
    var app = APPS[name];
    var code = app.prefix + '.' + dep + '.' + key;
    html += '<h3 style="margin:14px 0 4px;font-size:15px">' + app.name + '</h3>'
      + '<p style="margin:0 0 4px"><a href="' + app.url + '#link=' + code + '" target="_blank" rel="noopener">在這台電腦開啟並連結</a></p>'
      + '<textarea readonly style="width:100%;height:64px;font-size:12px" onclick="this.select()">' + code + '</textarea>';
  });
  html += '<p>其他裝置：先連好這台電腦，再到 App 的「更多 → 多台共用 → 連結新裝置」，用新裝置的相機掃 QR 碼；'
    + '或把上面的連結碼貼到新裝置的「更多 → 多台共用」。</p>'
    + '</div>';
  ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(480).setHeight(470), '連結碼');
}

// 問部署網址並記下來。回傳部署編號；取消或貼錯回傳空字串。
function askUrl_() {
  var ui = SpreadsheetApp.getUi();
  var reply = ui.prompt('請貼上網頁應用程式的網址', '「部署」之後得到的網址，結尾是 /exec。', ui.ButtonSet.OK_CANCEL);
  if (reply.getSelectedButton() !== ui.Button.OK) return '';
  var dep = deploymentIdFrom_(reply.getResponseText());
  if (!dep) {
    ui.alert('這不是網頁應用程式的網址（結尾要是 /exec）。');
    return '';
  }
  PropertiesService.getScriptProperties().setProperty('DEP', dep);
  return dep;
}

// 重新部署成另一個網址之後使用（平常用不到）。換了之後，所有裝置要用新的連結碼重新連結。
function changeUrl() {
  if (askUrl_()) SpreadsheetApp.getUi().alert('已更新。請從選單「顯示連結碼」取得新的連結碼。');
}

// 懷疑連結碼外流、或有裝置遺失時使用。舊的連結碼立刻失效。
function resetKey() {
  var ui = SpreadsheetApp.getUi();
  var sure = ui.alert('重設鑰匙？', '重設後，所有已連結的裝置都要用新的連結碼重新連結。資料不會不見。', ui.ButtonSet.OK_CANCEL);
  if (sure !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().setProperty('KEY', newKey_());
  ui.alert('已重設。請從選單「顯示連結碼」取得新的連結碼。');
}

// 讓測試可以直接載入判斷邏輯；在 Apps Script 裡沒有 module，這一行不會執行。
if (typeof module !== 'undefined') {
  module.exports = { APPS: APPS, handleRequest: handleRequest, docToRow: docToRow, rowToDoc: rowToDoc, deviceCodeOf: deviceCodeOf, isDocShape: isDocShape, deviceNameOf: deviceNameOf, deviceStateOf: deviceStateOf };
}
