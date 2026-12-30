/**
 * @OnlyCurrentDoc
 *
 * 多台共用：綁在試算表上的小程式。同一支小程式服務兩套 App——POS 收銀與寄賣進銷存，
 * 各用自己的分頁（POS：log、裝置-POS；寄賣進銷存：stock-log、裝置-寄賣），資料不會混在一起。
 *
 * 誰可以連：連結碼只能用來「申請」。每台裝置自己產生一組裝置密碼（這裡只存它打亂後的樣子），
 * 申請之後在裝置分頁多一列；要擁有人在那一列的「核准」打勾，這台才讀得到、寫得進資料。
 * 每一次請求都重新看那個勾，所以把勾拿掉，那一台馬上就被擋下來。
 * 「裝置名稱」是給擁有人認哪一台用的，交易紀錄裡也會記下是哪一台結帳的：申請時由裝置填，
 * 之後只有擁有人能改（直接改那一格），裝置自己不能改；它不影響誰連得上。核准之後，小程式會把那一格現在的名稱告訴裝置。
 *
 * 資料：把核准的裝置傳來的資料加在資料分頁的最後、把某個流水號之後的列傳回去。
 * 它不判斷哪一份資料比較新，也不修改或刪除舊的列；誰比較新由各台裝置用同一條規則自己判斷，
 * 所以雲端不會把資料蓋掉。
 *
 * 這個檔案不含任何連結碼。連結碼裡那一串字在第一次執行 setup 時產生，存在這份試算表的指令碼屬性裡。
 * 設定步驟見專案的 docs/Google設定步驟.md。
 *
 * 封存舊交易（選單「POS 共用 → 封存舊交易」）：log 太長時，把很久以前的交易移出這一份試算表；
 * 做法與規則見下面「封存舊交易的規則」那一段，以及 docs/2026-12-30-封存舊交易設計.md。
 */

// 每一套 App：連結碼的開頭、網址、用哪幾個分頁、收哪幾種資料。請求裡沒寫是哪一套就當成 POS。
// devices 是 1.3 以前的裝置分頁（升級時把裡面的列抄到 devices2，然後隱藏）。
var APPS = {
  pos: {
    name: 'POS 收銀', prefix: 'POS1', url: 'https://jadequarry.github.io/pos/',
    log: 'log', devices: 'devices', devices2: '裝置-POS', kinds: ['product', 'stock', 'sale', 'promo', 'setting']
  },
  stock: {
    name: '寄賣進銷存', prefix: 'STK1', url: 'https://jadequarry.github.io/stock/',
    log: 'stock-log', devices: 'stock-devices', devices2: '裝置-寄賣', kinds: ['item', 'vendor', 'record', 'setting']
  }
};
var LOG_HEAD = ['rev', '時間', '裝置', '種類', '編號', '修改時間', '刪除', '摘要', '內容1', '內容2', '內容3', '內容4', '內容5'];
// 裝置分頁的欄位。最左邊三欄是擁有人會看、會動的；最右邊兩欄是給程式用的。
var DEVICE_HEAD_2 = ['核准', '核對碼', '裝置名稱', '代號', '申請時間', '核准時間', '最後連線', '編號', '裝置識別碼', '驗證（請勿修改）', '申請毫秒（請勿修改）'];
var COL = { ok: 1, check: 2, name: 3, code: 4, askedAt: 5, okAt: 6, seenOn: 7, no: 8, id: 9, hash: 10, askedMs: 11 };
var FREE_COLS = 3;         // 最左邊幾欄不加「編輯前先提醒」（核准、核對碼、裝置名稱）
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

// 把名稱整理乾淨：換行變空白、去掉頭尾空白、最多 NAME_MAX 個字。不是文字或整理完是空的回空字串。
function cleanNameOf(name) {
  var text = typeof name === 'string' ? name : '';
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  return text.substring(0, NAME_MAX).replace(/\s+$/, '');
}

// 要寫進試算表的裝置名稱（申請的人填的）：整理乾淨，沒填就寫「裝置」。
// 開頭是危險的字就補一個空白（和摘要欄同一個做法）。
function deviceNameOf(name) {
  var text = cleanNameOf(name);
  return safeSummary(text === '' ? '裝置' : text);
}

// 回給裝置看的名稱：試算表那一格現在的字（擁有人可能改過），整理乾淨；空的就說「裝置」。
function shownNameOf(row) {
  return cleanNameOf(row.name) || '裝置';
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
  return withEpoch({ ok: true, state: 'approved', device: { no: row.no, code: row.code }, name: shownNameOf(row), rev: env.lastRev(), time: env.now() }, env);
}

// 世代與界線：log 封存過幾次（一開始是 0）、最近一次封存到哪個時間（毫秒）。
// 還沒封存過的時候回應裡不帶這兩項，和以前一模一樣。
function epochOf(env) {
  return env.epoch ? env.epoch() : 0;
}

function withEpoch(answer, env) {
  var epoch = epochOf(env);
  if (epoch > 0) {
    answer.epoch = epoch;
    answer.floor = env.floor ? env.floor() : 0;
  }
  return answer;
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

// 處理一次請求。動作（op）：join 申請、hello 問狀態、sync 上傳下載、invite 要連結碼。
// 沒有「改名」這個動作：裝置名稱在申請時填，之後只有擁有人能改（直接改試算表那一格）。
// env 把某一套 App 的兩個分頁包起來：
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

  // 封存之後 log 整個換過，裝置記的「讀到第幾列」不能再用：世代不合的先擋下來，請它從頭再收。
  // 1.5 以前的 App 不會送世代：還沒封存過照常服務；封存過就請它先更新（它會顯示「請先把 POS 更新到最新版」）。
  var epoch = epochOf(env);
  if (req.epoch === undefined) {
    if (epoch > 0) return refuse('request');
  } else {
    if (!isWhole(req.epoch) || req.epoch < 0) return refuse('request');
    if (req.epoch !== epoch) return { ok: false, error: 'epoch', epoch: epoch, floor: env.floor ? env.floor() : 0 };
  }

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
  return withEpoch({ ok: true, docs: out, rev: last, more: reached < last, name: shownNameOf(mine), time: env.now() }, env);
}

// ---------- 封存舊交易的規則（不依賴 Google 的服務）----------
//
// log 只會一直變長，而一份試算表有容量上限。封存就是把很久以前的交易移出這一份 log：
//   · 不是交易的列（商品、庫存、優惠、設定、刪除記號）全部原樣留下。
//   · 交易看「最後時間」（有作廢就是作廢時間，否則是交易時間）：在界線之後的留下，其他的移出。
//   · 被移出的交易碰到的商品，補一份時間是界線的庫存基準，讓各台算出來的庫存和封存前一樣。
// 寧可多留，不可少留：讀不懂的列、看不懂的交易一律留下。

var KEEP_MONTHS = 12;        // 預設保留最近幾個月的交易
var KEEP_MONTHS_MAX = 120;
var ARCHIVE_CHUNK = 5000;    // 封存時一次讀寫幾列
var TEMP_SUFFIX = '-封存中';   // 封存時新的 log 先寫在「log-封存中」，寫完才換過去

// 要保留幾個月：1 到 120 的整數（數字，或打出來的字）才收；其他回 0。
function keepMonthsOf(value) {
  var text = typeof value === 'number' ? String(value) : (typeof value === 'string' ? value.replace(/^\s+|\s+$/g, '') : '');
  if (!/^[0-9]{1,3}$/.test(text)) return 0;
  var n = parseInt(text, 10);
  return n >= 1 && n <= KEEP_MONTHS_MAX ? n : 0;
}

// day（'yyyy-MM-dd'）往前推 months 個月的同一天；那個月沒有這一天就用月底。
function monthsBefore(day, months) {
  var parts = String(day).split('-');
  var y = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10) - 1 - months;   // 從 0 算的月份
  var d = parseInt(parts[2], 10);
  y += Math.floor(m / 12);
  m = ((m % 12) + 12) % 12;
  var leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  var last = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m];
  if (d > last) d = last;
  return y + '-' + (m < 9 ? '0' : '') + (m + 1) + '-' + (d < 10 ? '0' : '') + d;
}

// 交易的內容裡，算庫存會用到的幾項是不是都在（和裝置收交易時看的一樣）。
function saleUsable(v, id) {
  if (!v || typeof v !== 'object' || v.id !== id) return false;
  if (typeof v.time !== 'number' || !isFinite(v.time)) return false;
  if (!Array.isArray(v.items) || v.items.length === 0) return false;
  for (var n = 0; n < v.items.length; n++) {
    if (!v.items[n] || !isWhole(v.items[n].qty)) return false;
  }
  return !v.voided || isWhole(v.voidedAt);
}

// 封存器。floor 是界線（毫秒）：最後時間在它以前（含）的交易移出。
// 用法：每一列先 scan 一次 → settle → 每一列再問 keeps（要不要留）→ extraDocs 是要補在最後面的庫存基準。
function newArchiver(floor) {
  var sales = {};        // 編號 → { maxA 各列修改時間最大的, odd 有看不懂的版本, rec { time, voided, voidedAt, items } }
  var stock = {};        // 商品編號 → 最新的庫存基準 { base, baseAt }
  var moved = null;      // settle 之後：要移出的交易編號 → true
  var extra = [];
  var count = { salesMoved: 0, salesKept: 0, rebased: 0 };

  function scan(row) {
    var doc;
    try {
      doc = rowToDoc(row);
    } catch (err) {
      return;
    }
    if (doc.k === 'stock') {
      var b = doc.v;
      if (doc.d === 1 || !b || !isWhole(b.baseAt) || b.baseAt < 1 || !(b.base === null || isWhole(b.base))) return;
      if (!stock[doc.i] || b.baseAt > stock[doc.i].baseAt) stock[doc.i] = { base: b.base, baseAt: b.baseAt };
      return;
    }
    if (doc.k !== 'sale') return;
    var entry = sales[doc.i];
    if (!entry) entry = sales[doc.i] = { maxA: 0, odd: false, rec: null };
    if (isWhole(doc.a) && doc.a > entry.maxA) entry.maxA = doc.a;
    if (doc.d === 1) return;
    if (!saleUsable(doc.v, doc.i)) {
      entry.odd = true;
      return;
    }
    var v = doc.v;
    if (!entry.rec) {
      // 第一個看得懂的版本就是這筆交易；界線以後的交易不會用到品項，不必記。
      var items = [];
      if (v.time <= floor) {
        for (var n = 0; n < v.items.length; n++) {
          var it = v.items[n];
          if (it.productId !== null && it.productId !== undefined) items.push({ p: String(it.productId), q: it.qty });
        }
      }
      entry.rec = { time: v.time, voided: !!v.voided, voidedAt: v.voided ? v.voidedAt : 0, items: items };
    } else if (v.voided && (!entry.rec.voided || v.voidedAt < entry.rec.voidedAt)) {
      // 後來才作廢；兩台各自作廢了同一筆的話，以比較早的作廢時間為準（裝置也是這樣）。
      entry.rec.voided = true;
      entry.rec.voidedAt = v.voidedAt;
    }
  }

  function settle() {
    moved = {};
    var sold = {};
    var back = {};
    var touched = {};
    var touchedOrder = [];
    Object.keys(sales).forEach(function (id) {
      var entry = sales[id];
      var rec = entry.rec;
      var last = rec ? (rec.voided ? rec.voidedAt : rec.time) : 0;
      var keep = entry.odd || !rec || entry.maxA > floor || last > floor;
      if (keep) count.salesKept += 1;
      else { moved[id] = true; count.salesMoved += 1; }
      if (!rec || rec.time > floor) return;
      for (var n = 0; n < rec.items.length; n++) {
        var p = rec.items[n].p;
        var q = rec.items[n].q;
        var st = Object.prototype.hasOwnProperty.call(stock, p) ? stock[p] : null;
        if (!st || st.base === null) continue;
        var counted = false;
        if (rec.time > st.baseAt) { sold[p] = (sold[p] || 0) + q; counted = true; }
        if (rec.voided && rec.voidedAt > st.baseAt) {
          counted = true;
          if (rec.voidedAt <= floor) back[p] = (back[p] || 0) + q;
        }
        if (counted && !keep && !touched[p]) { touched[p] = true; touchedOrder.push(p); }
      }
    });
    touchedOrder.forEach(function (p) {
      var base = stock[p].base - (sold[p] || 0) + (back[p] || 0);
      extra.push({ k: 'stock', i: p, a: floor, v: { base: base, baseAt: floor }, s: '庫存 ' + base + '（封存時結算）' });
      count.rebased += 1;
    });
  }

  function keeps(row) {
    var doc;
    try {
      doc = rowToDoc(row);
    } catch (err) {
      return true;
    }
    return !(doc.k === 'sale' && moved && moved[doc.i] === true);
  }

  return {
    scan: scan,
    settle: settle,
    keeps: keeps,
    extraDocs: function () { return extra.slice(); },
    stats: function () { return { salesMoved: count.salesMoved, salesKept: count.salesKept, rebased: count.rebased }; }
  };
}

// 封存：讀兩輪舊的 log，把要留的列寫進新的 log，最後補上庫存基準，再整個換過去。回傳統計。
// env 除了 handleRequest 用的那些，還要有：epoch()、floor()、beginLog() → { append(rows) }、swapLog(新的 log, { epoch, floor })。
// floor：界線（毫秒）。比上一次封存的界線早的話，沿用上一次的（界線不往回退）。chunk：一次讀寫幾列。
function runArchive(env, floor, chunk) {
  var size = chunk || ARCHIVE_CHUNK;
  var line = Math.max(floor, env.floor());
  var total = env.lastRev();
  var a = newArchiver(line);
  var since;
  var rows;
  var n;
  for (since = 0; since < total; since += size) {
    rows = env.read(since, size);
    for (n = 0; n < rows.length; n++) a.scan(rows[n]);
  }
  a.settle();

  var out = env.beginLog();
  var kept = 0;
  for (since = 0; since < total; since += size) {
    rows = env.read(since, size);
    var keep = [];
    for (n = 0; n < rows.length; n++) {
      if (!a.keeps(rows[n])) continue;
      kept += 1;
      var row = rows[n].slice();
      row[0] = kept;   // 流水號照新的位置重編（裝置只看位置，這一格是給人看的）
      keep.push(row);
    }
    if (keep.length > 0) out.append(keep);
  }
  var extra = a.extraDocs();
  var time = new Date(env.now()).toISOString();
  var more = [];
  for (n = 0; n < extra.length; n++) more.push(docToRow(kept + n + 1, time, '封存', extra[n]));
  if (more.length > 0) out.append(more);

  var next = { epoch: env.epoch() + 1, floor: line };
  env.swapLog(out, next);
  var st = a.stats();
  return { before: total, after: kept + more.length, salesMoved: st.salesMoved, salesKept: st.salesKept, rebased: st.rebased, epoch: next.epoch, floor: line };
}

// ---------- 封存視窗的網頁 ----------

// 這個函式不在小程式裡執行：它的內容會原封不動放進封存視窗的網頁，在擁有人的瀏覽器裡跑。
// 所以裡面只能用瀏覽器有的東西，加上 INFO（見 archiveDialogHtml）和 Google 給視窗的 google.script。
function archiveDialogScript() {
  var byId = function (id) { return document.getElementById(id); };
  var busy = false;
  var finished = false;
  var group = function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };

  function refresh() {
    byId('preview').disabled = busy || finished;
    byId('go').disabled = busy || finished || !byId('done').checked;
  }

  function say(text, bad) {
    var el = byId('msg');
    el.textContent = text;
    el.style.color = bad ? '#b3261e' : '';
  }

  function describe(r) {
    if (r.dry) {
      if (r.salesMoved === 0) {
        return '試算結果：沒有 ' + r.day + ' 以前的交易可以移出，log 維持 ' + group(r.before) + ' 列。沒有動到任何資料。';
      }
      return '試算結果：' + r.day + ' 以前的交易 ' + group(r.salesMoved) + ' 筆會移出，留下 ' + group(r.salesKept) + ' 筆；log 會從 '
        + group(r.before) + ' 列變成 ' + group(r.after) + ' 列。這只是試算，沒有動到任何資料。';
    }
    return '封存完成。' + r.day + ' 以前的交易 ' + group(r.salesMoved) + ' 筆已經移出，log 從 ' + group(r.before) + ' 列變成 ' + group(r.after)
      + ' 列。各台下次同步會自動跟上；還沒更新到 1.6.0 的裝置要先更新 App 才能同步。';
  }

  function run(dry) {
    if (busy || finished) return;
    if (!dry && !byId('done').checked) return;
    busy = true;
    refresh();
    say(dry ? '試算中…' : '封存中，請不要關掉這個視窗…');
    google.script.run
      .withSuccessHandler(function (r) {
        busy = false;
        if (!dry) finished = true;
        say(describe(r));
        refresh();
      })
      .withFailureHandler(function (e) {
        busy = false;
        say('沒有完成：' + (e && e.message ? e.message : String(e))
          + (dry ? '' : '。資料不會因此壞掉：不是完全沒動，就是下一次裝置同步時自動接著做完。可以再試一次。'), true);
        refresh();
      })[dry ? 'archivePreview' : 'archiveNow'](byId('months').value);
  }

  byId('rows').textContent = group(INFO.rows);
  byId('done').addEventListener('change', refresh);
  byId('preview').addEventListener('click', function () { run(true); });
  byId('go').addEventListener('click', function () { run(false); });
  byId('close').addEventListener('click', function () { google.script.host.close(); });
  refresh();
}

// 封存視窗的網頁。info：{ id 這一份試算表的編號, rows log 目前幾列, months 預設保留幾個月 }。
// 放進網頁的只有編號該有的那幾種字和整數；其他文字都是寫死的，或由上面的程式用 textContent 放進去。
function archiveDialogHtml(info) {
  var safe = {
    id: /^[A-Za-z0-9_-]+$/.test(String(info.id)) ? String(info.id) : '',
    rows: isWhole(info.rows) && info.rows >= 0 ? info.rows : 0,
    months: keepMonthsOf(info.months) || KEEP_MONTHS
  };
  var button = 'font-size:14px;padding:6px 12px';
  return '<div style="font-family:sans-serif;font-size:14px;line-height:1.6;color:#202124">'
    + '<p style="margin:0 0 10px">log 目前有 <b id="rows"></b> 列。封存會把很久以前的交易移出這一份試算表；商品、庫存、優惠、設定都不動，各台下次同步會自動跟上。</p>'
    + '<h3 style="margin:14px 0 4px;font-size:15px">① 先留一份副本</h3>'
    + '<p style="margin:0 0 6px">移出的交易之後只在副本裡（原本就有它們的裝置上也還在）。按下面的連結會開一個新分頁，在那裡按「建立副本」，做好再回到這裡。</p>'
    + '<p style="margin:0 0 6px"><a id="copy" href="https://docs.google.com/spreadsheets/d/' + safe.id + '/copy" target="_blank" rel="noopener">開啟「建立副本」</a></p>'
    + '<p style="margin:0 0 6px"><label><input id="done" type="checkbox"> 副本已經做好了</label></p>'
    + '<h3 style="margin:14px 0 4px;font-size:15px">② 封存</h3>'
    + '<p style="margin:0 0 8px"><label>保留最近 <input id="months" type="number" min="1" max="' + KEEP_MONTHS_MAX + '" step="1" value="' + safe.months
    + '" style="width:5em;font-size:14px"> 個月的交易</label></p>'
    + '<p style="margin:0 0 8px"><button id="preview" type="button" style="' + button + '">先試算（不會動到資料）</button> '
    + '<button id="go" type="button" style="' + button + '" disabled>開始封存</button></p>'
    + '<p id="msg" role="status" aria-live="polite" style="min-height:4.8em;margin:8px 0"></p>'
    + '<p style="margin:0"><button id="close" type="button" style="' + button + '">關閉</button></p>'
    + '</div>'
    + '<script>var INFO = ' + JSON.stringify(safe) + ';\n(' + archiveDialogScript.toString() + ')();</script>';
}

// ---------- 以下只在 Google Apps Script 裡執行 ----------

// 分頁的列數不夠就先往下加。新分頁只有 1000 列，直接寫到格子外面會出錯。
function ensureRows_(sheet, lastRowNeeded) {
  var max = sheet.getMaxRows();
  if (lastRowNeeded > max) sheet.insertRowsAfter(max, Math.max(lastRowNeeded - max, 1000));
}

// 一列要寫進「核准」以外各欄的字（照 DEVICE_HEAD_2 的順序，從第 2 欄起）。
function deviceCells_(row) {
  return [row.check, row.name, row.code, row.askedAt, row.okAt, row.seenOn, row.no, row.id, row.hash, row.askedMs].map(function (v) {
    return v === undefined || v === null ? '' : String(v);
  });
}

// 這套 App 的裝置分頁。沒有就建立；有 1.3 以前的舊分頁就把裡面的列照抄過來（沒打勾，等各台自己來認領），
// 然後把舊分頁隱藏起來（不刪）。重複呼叫不會重做。
function deviceSheet_(book, app, name) {
  var sheet = book.getSheetByName(app.devices2);
  if (sheet) return sheet;
  var width = DEVICE_HEAD_2.length;
  sheet = book.insertSheet(app.devices2);
  sheet.getRange(1, 1, 1, width).setValues([DEVICE_HEAD_2]);
  sheet.setFrozenRows(1);
  // 「核准」是核取方塊，其餘都當純文字（免得像數字或日期的字被自動轉掉）。
  sheet.getRange(1, 2, sheet.getMaxRows(), width - 1).setNumberFormat('@');
  // 擁有人會動的三欄不加提醒（打勾、改名稱時才不會每次跳視窗）；其餘的欄位改之前先提醒。
  sheet.getRange(1, FREE_COLS + 1, sheet.getMaxRows(), width - FREE_COLS).protect()
    .setDescription('POS 多台共用的裝置清單：這幾欄是程式在用的，請不要手動修改').setWarningOnly(true);
  sheet.setColumnWidth(COL.ok, 60);
  sheet.setColumnWidth(COL.check, 80);
  sheet.setColumnWidth(COL.name, 170);
  sheet.setColumnWidth(COL.code, 60);

  var top = 0;
  var old = book.getSheetByName(app.devices);
  if (old) {
    var count = old.getLastRow() - 1;
    if (count > 0) {
      var rows = old.getRange(2, 1, count, 4).getValues().map(function (r) {
        var no = Number(r[0]);
        if (no > top) top = no;
        return deviceCells_({ check: '', name: '', code: String(r[1]), askedAt: String(r[3]), okAt: '', seenOn: '', no: String(r[0]), id: String(r[2]), hash: '', askedMs: '' });
      });
      ensureRows_(sheet, count + 1);
      sheet.getRange(2, 2, count, width - 1).setNumberFormat('@').setValues(rows);
      sheet.getRange(2, 1, count, 1).insertCheckboxes().setValue(false);
    }
    old.hideSheet();
  }
  var props = PropertiesService.getScriptProperties();
  var known = Number(props.getProperty('TOP_' + name)) || 0;
  if (top > known) props.setProperty('TOP_' + name, String(top));
  return sheet;
}

// 指令碼屬性裡的正整數（世代、界線）；沒有或不是數字就是 0。
function propNumber_(props, key) {
  var n = parseInt(props.getProperty(key) || '0', 10);
  return n > 0 ? n : 0;
}

// 封存的最後一步：刪掉舊的 log、把暫存分頁改名成 log、記下新的世代與界線。
// 開始之前先在指令碼屬性留一個記號（swapLog 做的），所以做到一半斷掉也沒關係：
// 下一次有人進來（裝置同步、或再按一次封存）看到記號，就從斷掉的地方接著做完。回傳有沒有做事。
function finishSwap_(book, app, name, props) {
  var mark = props.getProperty('SWAP_' + name);
  if (!mark) return false;
  var next = JSON.parse(mark);
  var temp = book.getSheetByName(app.log + TEMP_SUFFIX);
  if (temp) {
    var old = book.getSheetByName(app.log);
    if (old) book.deleteSheet(old);
    temp.setName(app.log);
  }
  props.setProperty('EPOCH_' + name, String(next.epoch));
  props.setProperty('FLOOR_' + name, String(next.floor));
  props.deleteProperty('SWAP_' + name);
  return true;
}

function sheetEnv_(app, name) {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  finishSwap_(book, app, name, props);
  var log = book.getSheetByName(app.log);
  if (!log) throw new Error('還沒執行 setup');
  var dev = deviceSheet_(book, app, name);
  var zone = book.getSpreadsheetTimeZone();
  var width = DEVICE_HEAD_2.length;

  // 這一台在第幾列（標題是第 1 列）；找不到回 0。用識別碼找，不靠位置，所以擁有人可以排序、刪列。
  function rowOf(id) {
    var count = dev.getLastRow() - 1;
    if (count < 1) return 0;
    var ids = dev.getRange(2, COL.id, count, 1).getValues();
    for (var n = 0; n < ids.length; n++) {
      if (String(ids[n][0]) === id) return n + 2;
    }
    return 0;
  }

  return {
    invite: props.getProperty('KEY'),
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
    // 封存用的：log 封存過幾次、最近一次封存到哪個時間。
    epoch: function () { return propNumber_(props, 'EPOCH_' + name); },
    floor: function () { return propNumber_(props, 'FLOOR_' + name); },
    // 開一個暫存分頁來寫新的 log（上次沒做完留下的先清掉）。舊的 log 在交換之前完全不動。
    beginLog: function () {
      var left = book.getSheetByName(app.log + TEMP_SUFFIX);
      if (left) book.deleteSheet(left);
      trimColumns_(log, LOG_HEAD.length);   // 舊 log 右邊沒用到的欄先刪掉，空出格子放新的
      var sheet = prepareSheet_(book, app.log + TEMP_SUFFIX, LOG_HEAD);
      var at = 2;
      return {
        sheet: sheet,
        append: function (rows) {
          ensureRows_(sheet, at + rows.length - 1);
          sheet.getRange(at, 1, rows.length, LOG_HEAD.length).setNumberFormat('@').setValues(rows);
          at += rows.length;
        }
      };
    },
    // 新的 log 寫完了：留下記號，然後交換。
    swapLog: function (writer, next) {
      props.setProperty('SWAP_' + name, JSON.stringify({ epoch: next.epoch, floor: next.floor }));
      finishSwap_(book, app, name, props);
      log = book.getSheetByName(app.log);
    },
    // 裝置密碼打亂後的樣子（SHA-256，十六進位）。
    hash: function (text) {
      var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text);
      var out = '';
      for (var n = 0; n < bytes.length; n++) out += ('0' + ((bytes[n] + 256) % 256).toString(16)).slice(-2);
      return out;
    },
    pick: function () { return Math.floor(Math.random() * 10000); },
    // 給人看的時間，照這份試算表的時區寫。
    stamp: function (ms) { return Utilities.formatDate(new Date(ms), zone, 'yyyy-MM-dd HH:mm'); },
    day: function (ms) { return Utilities.formatDate(new Date(ms), zone, 'yyyy-MM-dd'); },
    devices: function () {
      var count = dev.getLastRow() - 1;
      if (count < 1) return [];
      var out = [];
      dev.getRange(2, 1, count, width).getValues().forEach(function (r) {
        var id = String(r[COL.id - 1]);
        if (id === '') return;   // 沒有識別碼的列不是裝置（例如手動多勾出來的空白列）
        var no = String(r[COL.no - 1]);
        var ms = String(r[COL.askedMs - 1]);
        out.push({
          ok: r[COL.ok - 1] === true || String(r[COL.ok - 1]).toUpperCase() === 'TRUE',
          check: String(r[COL.check - 1]), name: String(r[COL.name - 1]), code: String(r[COL.code - 1]),
          askedAt: String(r[COL.askedAt - 1]), okAt: String(r[COL.okAt - 1]), seenOn: String(r[COL.seenOn - 1]),
          no: no === '' ? '' : Number(no), id: id, hash: String(r[COL.hash - 1]), askedMs: ms === '' ? '' : Number(ms)
        });
      });
      return out;
    },
    addDevice: function (row) {
      var at = dev.getLastRow() + 1;
      ensureRows_(dev, at);
      dev.getRange(at, 2, 1, width - 1).setNumberFormat('@').setValues([deviceCells_(row)]);
      dev.getRange(at, COL.ok).insertCheckboxes().setValue(row.ok === true);
    },
    setDevice: function (id, patch) {
      var at = rowOf(id);
      if (!at) throw new Error('裝置分頁沒有這一列');
      for (var key in patch) {
        if (!Object.prototype.hasOwnProperty.call(patch, key) || !COL[key]) continue;
        if (key === 'ok') dev.getRange(at, COL.ok).setValue(patch.ok === true);
        else dev.getRange(at, COL[key]).setNumberFormat('@').setValue(String(patch[key]));
      }
    },
    dropDevice: function (id) {
      var at = rowOf(id);
      if (at) dev.deleteRow(at);
    },
    // 用過的最大編號：記在指令碼屬性裡，刪掉列也不會把同一個代號發給另一台。也看分頁裡現有的，取大的。
    topNo: function () {
      var top = Number(props.getProperty('TOP_' + name)) || 0;
      var count = dev.getLastRow() - 1;
      if (count > 0) {
        dev.getRange(2, COL.no, count, 1).getValues().forEach(function (r) {
          var n = Number(r[0]);
          if (n > top) top = n;
        });
      }
      return top;
    },
    setTopNo: function (n) { props.setProperty('TOP_' + name, String(n)); }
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
    return answer_(handleRequest(req, sheetEnv_(APPS[name], name)));
  } catch (err) {
    // 原因寫進執行紀錄（只有擁有人在 Apps Script 的「執行項目」看得到），查問題用。不寫請求的內容。
    console.error('同步請求處理失敗：' + (err && err.stack ? err.stack : String(err)));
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

// 把分頁最右邊多出來的欄刪掉，只留前 keep 欄。
function trimColumns_(sheet, keep) {
  var extra = sheet.getMaxColumns() - keep;
  if (extra > 0) sheet.deleteColumns(keep + 1, extra);
}

function prepareSheet_(book, name, head) {
  var sheet = book.getSheetByName(name) || book.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, head.length).setValues([head]);
    sheet.setFrozenRows(1);
  }
  // 右邊沒用到的欄刪掉：試算表的上限是算格子數的，每一列只佔用得到的這幾格，同樣的空間放得下兩倍的列。
  trimColumns_(sheet, head.length);
  sheet.getRange(1, 1, sheet.getMaxRows(), head.length).setNumberFormat('@');
  // 這兩個分頁是給程式用的，手動增刪列會讓各台對不起來：加上「編輯前先提醒」（不是鎖住，仍然可以看、可以複製）。
  if (sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length === 0) {
    sheet.protect().setDescription('POS 多台共用的資料，請不要手動修改').setWarningOnly(true);
  }
  return sheet;
}

// 第一次使用、或小程式換新版之後執行一次：建立分頁與連結碼用的那一串字；
// 從 1.3 以前升級時，把舊的裝置清單搬到新的裝置分頁。重複執行不會動到已有的資料。
function setup() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(APPS).forEach(function (name) {
    prepareSheet_(book, APPS[name].log, LOG_HEAD);
    deviceSheet_(book, APPS[name], name);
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
    .addItem('裝置清單（核准新裝置）', 'showDevices')
    .addItem('更換部署網址', 'changeUrl')
    .addItem('換一組連結碼', 'resetKey')
    .addItem('封存舊交易', 'showArchive')
    .addToUi();
}

// ---------- 封存舊交易：視窗與執行 ----------

// 算出界線：今天往前推 months 個月的那一天，凌晨零點的前一毫秒（照試算表的時區）。
function archiveFloor_(book, nowMs, months) {
  var zone = book.getSpreadsheetTimeZone();
  var today = Utilities.formatDate(new Date(nowMs), zone, 'yyyy-MM-dd');
  var day = monthsBefore(today, months);
  return Utilities.parseDate(day + ' 00:00:00', zone, 'yyyy-MM-dd HH:mm:ss').getTime() - 1;
}

// 封存（dry 是 true 的話只試算：新的 log 照樣寫進暫存分頁，但最後不交換，把暫存分頁刪掉）。
function archive_(months, dry) {
  var keep = keepMonthsOf(months);
  if (!keep) throw new Error('要保留幾個月，請填 1 到 120 的整數');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('有裝置正在同步，請過一分鐘再試一次');
  try {
    var book = SpreadsheetApp.getActiveSpreadsheet();
    var env = sheetEnv_(APPS.pos, 'pos');   // 上次封存如果沒做完，這裡會先接著做完
    if (dry) {
      env.swapLog = function (writer) { book.deleteSheet(writer.sheet); };
    }
    var result;
    try {
      result = runArchive(env, archiveFloor_(book, env.now(), keep));
    } catch (err) {
      // 還沒到交換那一步就出錯：舊的 log 沒動，把寫到一半的暫存分頁清掉。已經留下交換記號的就不要碰，下次接著做。
      if (!PropertiesService.getScriptProperties().getProperty('SWAP_pos')) {
        var left = book.getSheetByName(APPS.pos.log + TEMP_SUFFIX);
        if (left) {
          try { book.deleteSheet(left); } catch (ignore) { /* 清不掉也沒關係，下次封存開始時會再清 */ }
        }
      }
      throw err;
    }
    result.dry = !!dry;
    result.months = keep;
    // 實際的界線是哪一天開始留（界線可能沿用上一次封存的）。
    result.day = Utilities.formatDate(new Date(result.floor + 1), book.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
    console.log((dry ? '封存試算：' : '封存完成：') + JSON.stringify(result));
    return result;
  } finally {
    lock.releaseLock();
  }
}

// 視窗裡的兩顆鍵。
function archivePreview(months) { return archive_(months, true); }
function archiveNow(months) { return archive_(months, false); }

// 選單「封存舊交易」：開視窗。副本要擁有人自己用 Google 的「建立副本」做——
// 小程式只能動這一份試算表，沒有權限替你複製（試過，Google 會拒絕），也不打算多要權限。
function showArchive() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var log = book.getSheetByName(APPS.pos.log);
  if (!log) {
    SpreadsheetApp.getUi().alert('還沒執行 setup。請到「擴充功能 → Apps Script」執行 setup。');
    return;
  }
  var info = { id: String(book.getId()), rows: Math.max(0, log.getLastRow() - 1), months: KEEP_MONTHS };
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(archiveDialogHtml(info)).setWidth(520).setHeight(560), '封存舊交易');
}

// 跳到 POS 的裝置分頁。核准、取消都在那裡做：打勾＝核准，把勾拿掉＝取消那一台。
function showDevices() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  book.setActiveSheet(deviceSheet_(book, APPS.pos, 'pos'));
  try {
    book.toast('新裝置畫面上的核對碼，和這裡某一列的核對碼相同，就在那一列的「核准」打勾。不認得的申請不要勾，可以把那一列刪掉。', 'POS 共用', 20);
  } catch (err) {
    // 沒有畫面可以顯示也沒關係。
  }
}

function deploymentIdFrom_(url) {
  var m = /\/macros\/s\/([A-Za-z0-9_-]+)\/exec/.exec(String(url || ''));
  return m ? m[1] : '';
}

// 顯示連結碼。連結碼只能用來申請；申請之後要在裝置分頁打勾才連得上。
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
  // 每一套 App 各有自己的連結碼（開頭不同），後面那一串字相同。內容只有英數與 . _ -，可以直接放進網頁。
  var html = '<div style="font-family:sans-serif;font-size:14px;line-height:1.6">'
    + '<p>連結碼只能用來申請：新裝置輸入之後，要你在裝置分頁把它打勾，才連得上。還是不要公開張貼，免得有人亂申請。</p>';
  Object.keys(APPS).forEach(function (name) {
    var app = APPS[name];
    var code = app.prefix + '.' + dep + '.' + key;
    html += '<h3 style="margin:14px 0 4px;font-size:15px">' + app.name + '</h3>'
      + '<p style="margin:0 0 4px"><a href="' + app.url + '#link=' + code + '" target="_blank" rel="noopener">在這台電腦開啟並連結</a></p>'
      + '<textarea readonly style="width:100%;height:64px;font-size:12px" onclick="this.select()">' + code + '</textarea>';
  });
  html += '<p>申請之後，裝置會顯示四位數的核對碼。回到這份試算表，從選單「POS 共用 → 裝置清單」找到同一個核對碼，在那一列的「核准」打勾。</p>'
    + '<p>其他裝置：在已經核准的裝置上，到 App 的「更多 → 多台共用 → 連結新裝置」，用新裝置的相機掃 QR 碼；'
    + '或把上面的連結碼貼到新裝置的「更多 → 多台共用」。</p>'
    + '</div>';
  ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(480).setHeight(520), '連結碼');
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

// 有人拿著連結碼亂申請時使用。舊的連結碼立刻不能再用來申請；已經核准的裝置不受影響。
// （要擋掉某一台已經核准的裝置，是到裝置分頁把它的勾拿掉，不是用這個。）
function resetKey() {
  var ui = SpreadsheetApp.getUi();
  var sure = ui.alert('換一組連結碼？', '換了之後，舊的連結碼不能再用來申請。已經核准的裝置不受影響，資料也不會不見。', ui.ButtonSet.OK_CANCEL);
  if (sure !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().setProperty('KEY', newKey_());
  ui.alert('已經換好。請從選單「顯示連結碼」取得新的連結碼。');
}

// 讓測試可以直接載入判斷邏輯；在 Apps Script 裡沒有 module，這一行不會執行。
if (typeof module !== 'undefined') {
  module.exports = {
    APPS: APPS, handleRequest: handleRequest, docToRow: docToRow, rowToDoc: rowToDoc, deviceCodeOf: deviceCodeOf, isDocShape: isDocShape,
    deviceNameOf: deviceNameOf, deviceStateOf: deviceStateOf,
    KEEP_MONTHS: KEEP_MONTHS, keepMonthsOf: keepMonthsOf, monthsBefore: monthsBefore, newArchiver: newArchiver, runArchive: runArchive,
    archiveDialogHtml: archiveDialogHtml
  };
}
