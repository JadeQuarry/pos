/**
 * @OnlyCurrentDoc
 *
 * 多台共用：綁在試算表上的小程式。同一支小程式服務兩套 App——POS 收銀與寄賣進銷存，
 * 各用自己的分頁（POS：log、裝置-POS；寄賣進銷存：stock-log、裝置-寄賣），資料不會混在一起。
 *
 * 誰可以連：連結碼只能用來「申請」。每台裝置自己產生一組裝置密碼（這裡只存它打亂後的樣子），
 * 申請之後在裝置分頁多一列；要擁有人在那一列的「核准」打勾，這台才讀得到、寫得進資料。
 * 每一次請求都重新看那個勾，所以把勾拿掉，那一台馬上就被擋下來。
 * 「權限」（只有 POS 有）：管理可以做全部的事；收銀只能零售結帳，拿不到金額與公司（見「權限」那一段）。新裝置預設是收銀。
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
    log: 'log', devices: 'devices', devices2: '裝置-POS', kinds: ['product', 'stock', 'sale', 'promo', 'setting'],
    products: '商品',     // 擁有人管理商品用的分頁（見下面「商品表的規則」）
    roles: true           // 裝置分頁有「權限」欄：管理或收銀（見下面「權限」那一段）
  },
  stock: {
    name: '寄賣進銷存', prefix: 'STK1', url: 'https://jadequarry.github.io/stock/',
    log: 'stock-log', devices: 'stock-devices', devices2: '裝置-寄賣', kinds: ['item', 'vendor', 'record', 'setting']
  }
};
var LOG_HEAD = ['rev', '時間', '裝置', '種類', '編號', '修改時間', '刪除', '摘要', '內容1', '內容2', '內容3', '內容4', '內容5'];
var LOG_TIME = 'yyyy-MM-dd HH:mm:ss';      // 「時間」欄的寫法（照試算表的時區）
// 裝置分頁的欄位。最左邊三欄是擁有人會看、會動的；最右邊兩欄是給程式用的。
var DEVICE_HEAD_2 = ['核准', '核對碼', '裝置名稱', '代號', '申請時間', '核准時間', '最後連線', '編號', '裝置識別碼', '驗證（請勿修改）', '申請毫秒（請勿修改）'];
var COL = { ok: 1, check: 2, name: 3, code: 4, askedAt: 5, okAt: 6, seenOn: 7, no: 8, id: 9, hash: 10, askedMs: 11 };
var FREE_COLS = 3;         // 最左邊幾欄不加「編輯前先提醒」（核准、核對碼、裝置名稱）
// 有權限的那一套（POS），「權限」排在裝置名稱右邊，也是擁有人會動的；從代號起的欄位都往右一格，位置一律用 colOf_ 拿。
var ROLE_COL = 4;
var ROLE_HEAD = '權限';
var ROLE_ADMIN = '管理';
var ROLE_CASHIER = '收銀';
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
  // 編號會原樣寫進試算表的「編號」欄。開頭是 = 的字會被試算表當成公式（設成純文字格式也擋不住），
  // 而編號不能像摘要那樣補一個空白（要原樣對得上），所以開頭是這些字的直接不收。
  // App 與商品表產生的編號都是英文與數字，不會遇到；會送這種編號來的只有被改過的程式。
  if (RISKY_FIRST.indexOf(doc.i.charAt(0)) >= 0) return false;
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

// 裝置識別碼的樣子：8 到 64 個英文、數字、底線、減號。它會寫進裝置分頁，所以第一個字只收英文或數字
// （- 開頭的字，試算表可能當成算式）。App 產生的都是英數字開頭。
var DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

// 把內容切成幾格，每格最多 CELL_CHARS 個字。第一格一定是 { 開頭；後面幾格的第一個字如果是危險的字，
// 就把切點往前挪，讓它留在上一格的結尾。讀回來時照順序接起來就是原本的內容。放不下回 null。
// 挪到只剩一個字、下一個字還是危險的字（連續一整格以上都是這些字）：沒有安全的切點，也算放不下。
function splitJson(json) {
  var cells = [];
  var at = 0;
  while (at < json.length && cells.length < JSON_CELLS) {
    var end = Math.min(at + CELL_CHARS, json.length);
    while (end < json.length && end > at + 1 && RISKY_FIRST.indexOf(json.charAt(end)) >= 0) end -= 1;
    if (end < json.length && RISKY_FIRST.indexOf(json.charAt(end)) >= 0) return null;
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
// record 是這一台號碼牌的記錄：勾是小程式因為「重複使用」拿掉的，就是 dup（已停用）。
function deviceStateOf(row, record) {
  if (row.ok === true) return 'approved';
  if (record && record.dup) return 'dup';
  return row.okAt ? 'revoked' : 'pending';
}

// ---------- 號碼牌：一個裝置身分只給一支手機用 ----------
//
// 裝置的身分（識別碼＋裝置密碼）存在手機的瀏覽器裡，擋不住被整份複製到另一支手機。
// 所以每個已核准的裝置再多帶一張「號碼牌」：小程式發的一串亂數，每隔 TICKET_MS 換一張。
// 小程式對每個裝置記三樣（打亂後的樣子，不是號碼牌本身）：現在這一張 c、上一張 p、現在這一張發的時間 at。
// 手機帶來的號碼牌：
//   · 還沒有記錄（第一次，或擁有人把勾打回去之後）：帶什麼來都收，發一張新的。
//   · 是現在這一張：通過；發出去滿 TICKET_MS 就換一張，原本那張變成上一張。
//   · 是上一張：通過，再發一張新的，剛才發的那張作廢（上次的回應在路上不見了；兩支手機共用身分時，後到的那支也走這裡）。
//   · 兩張都不是：有另一支手機用同一個身分換過號碼牌了。把勾拿掉、記成 { dup, at }、通知擁有人。
// 兩支手機拿著同一張時：換號之後先來的拿到新的，後來的帶舊的來又換一張，先來的那支手上的就作廢了，下一次來就被發現。
// 舊版 App（1.6.4 以前）不帶號碼牌：這一列還沒用過號碼牌就照舊；用過了就不收（不然拿掉就繞過去了）。
// 每發一張，回應裡除了號碼牌（t）還附上發的時間（tn），同一個裝置後發的一定比較大：同一支手機開兩個畫面、
// 回應到的先後和發號的先後相反時，手機靠它留下比較新的那一張（見 ticketTime）。
// 完整的設計在 docs/2026-12-31-號碼牌設計.md。

var TICKET_MS = 5 * 60 * 1000;                 // 號碼牌多久換一張
var TICKET_RE = /^[A-Za-z0-9_-]{16,64}$/;      // 號碼牌的樣子
var TICKET_MARK = 32;                          // 記錄裡留打亂後的前幾個字
var TICKET_KEY = 'TK_';                        // 指令碼屬性的名稱：TK_＋哪一套＋_＋裝置識別碼

function ticketMark(ticket, env) {
  return env.hash(ticket).slice(0, TICKET_MARK);
}

// 把存著的記錄整理成三種：null（沒有，或看不懂）、{ dup, at }（因為重複被停用；at 是最後一張發的時間）、{ c, p, at }。
function ticketRecordOf(env, id) {
  if (!env.ticketOf) return null;
  var raw = env.ticketOf(id);
  if (!raw || typeof raw !== 'object') return null;
  if (raw.dup) return { dup: raw.dup, at: raw.at };
  if (typeof raw.c !== 'string' || raw.c === '') return null;
  return { c: raw.c, p: typeof raw.p === 'string' ? raw.p : '', at: raw.at };
}

// 寫進「問題紀錄」的字。
function ticketOwnerOf(row) {
  return '代號 ' + (row.code || '—') + '「' + shownNameOf(row) + '」';
}

function updateProblemOf(row) {
  return ticketOwnerOf(row) + '有一個畫面還在用舊版的 App，不能同步。把那台的 POS 關掉再打開就會更新。';
}

function dupProblemOf(row, sheetName) {
  return ticketOwnerOf(row) + '：同一個身分同時有兩支手機在用，已經自動取消核准。處理方式寫在「' + sheetName + '」分頁那一列「核准」格子的提示裡。';
}

// 寫在那一列「核准」格子提示裡的字。when：發生的時間（給人看的寫法）。
function dupNoteOf(row, when) {
  return when + ' 這個裝置（代號 ' + (row.code || '—') + '）的身分同時有兩支手機在用，已經自動取消核准。兩支都不能同步，各自照常結帳。\n' +
    '處理方式：留下來的那支手機，在 App 的「更多 → 多台共用」按「換新的身分重新申請」；核准新的那一列之後，把這一列刪掉。\n' +
    '確定另一支已經不用了，也可以直接把這一列的勾打回去。';
}

// 這一張號碼牌發的時間，同時是發號的次序（回應裡的 tn）：同一個裝置後發的一定比先發的大。
// 同一支手機開兩個畫面時，兩個回應到的先後可能和發號的先後相反；手機靠這個數字留下比較新的那一張。
// 時鐘沒有往前（同一毫秒，或不同的伺服器差一點）就比上一張大 1；記錄裡的時間離譜（比現在晚 TICKET_MS 以上）就不跟。
function ticketTime(record, now) {
  var last = record && typeof record.at === 'number' ? record.at : NaN;
  return last >= now && last - now < TICKET_MS ? last + 1 : now;
}

// 核對一台已核准的裝置帶來的號碼牌。given：請求裡的號碼牌（undefined 是舊版 App，沒有帶）。
// 回 { t, at }（通過；t 是新發的號碼牌，沒有換就是空字串；at 是發的時間）
// 或 { error }（request 格式不對、update 要先更新 App、dup 被發現重複）。
function ticketGate(row, record, given, env) {
  if (!env.ticketOf) return { t: '' };
  if (given === undefined) {
    if (record && record.c) {
      env.note('裝置要更新 App', updateProblemOf(row));
      return { error: 'update' };
    }
    // 因為重複被停用、擁有人又把勾打回去：記錄清掉，照舊的方式讓它用。
    if (record && record.dup) {
      env.setTicket(row.id, null);
      env.dupCleared(row);
    }
    return { t: '' };
  }
  if (typeof given !== 'string' || (given !== '' && !TICKET_RE.test(given))) return { error: 'request' };
  var now = env.now();
  var at = ticketTime(record, now);
  var mark = given === '' ? '' : ticketMark(given, env);
  var fresh;
  if (!record || !record.c) {
    fresh = env.newTicket();
    env.setTicket(row.id, { c: ticketMark(fresh, env), p: mark, at: at });
    if (record && record.dup) env.dupCleared(row);
    return { t: fresh, at: at };
  }
  if (mark === record.c) {
    // 發出去還不到 TICKET_MS：不換。發的時間看不懂、或比現在晚 TICKET_MS 以上（記錄壞掉了）：當成該換了。
    var age = now - record.at;
    if (age < TICKET_MS && age > -TICKET_MS) return { t: '' };
    fresh = env.newTicket();
    env.setTicket(row.id, { c: ticketMark(fresh, env), p: record.c, at: at });
    return { t: fresh, at: at };
  }
  if (mark === record.p) {
    fresh = env.newTicket();
    env.setTicket(row.id, { c: ticketMark(fresh, env), p: record.p, at: at });
    return { t: fresh, at: at };
  }
  env.setDevice(row.id, { ok: false });
  // 停用的記錄留著最後一張發的時間：擁有人把勾打回去之後重新發的，次序還是比之前的大。
  env.setTicket(row.id, { dup: now, at: record.at });
  env.dupFound(row);
  return { error: 'dup' };
}

// ---------- 權限：管理或收銀 ----------
//
// 擁有人在裝置分頁的「權限」欄選。權限跟著裝置走，每一次請求都重新看那一格，改了下一次同步就生效。
//   · 管理：全部都可以，讀得到全部資料。
//   · 收銀：只能零售結帳。送上來的只收新的零售交易；其他的（改商品、庫存、優惠、公司、作廢、批發）一律不收，
//     在回應的 refused 裡告訴裝置是哪幾份。給它的資料：公司名單不給、商品不帶專案價、
//     每一筆交易（包括它自己的）只給品項的數量與時間，用來算庫存，不給金額、公司、位置。
// 那一格不是「管理」兩個字（空白、打錯）就當成收銀：弄錯時寧可少給。
// 沒有「權限」欄的那一套（env.roles 不是 true）全部照舊。

function roleOf(row, env) {
  return !env.roles || String(row.role).replace(/\s/g, '') === ROLE_ADMIN ? 'admin' : 'cashier';
}

// 收銀裝置可以送的：還沒作廢的零售交易，數量和金額都不是負的。
function cashierMaySend(doc) {
  var v = doc.v;
  if (doc.k !== 'sale' || doc.d === 1 || !saleUsable(v, doc.i)) return false;
  if (v.voided || v.wholesale || v.light || !isWhole(v.total) || v.total < 0) return false;
  return v.items.every(function (it) { return it.qty > 0 && typeof it.productId === 'string' && it.productId !== ''; });   // 自訂品項的金額是自己打的，不收
}

// 收銀裝置看得到的一筆銷售：當天的零售。只挑結帳明細要用的欄位，沒有位置；brief 讓 App 認得這不是完整的那一份。
var CASHIER_SALE = ['id', 'no', 'time', 'day', 'subtotal', 'discount', 'total', 'qty', 'promo', 'payMethod', 'paid', 'change', 'voided', 'voidedAt', 'deviceName'];
var CASHIER_ITEM = ['productId', 'barcode', 'name', 'category', 'price', 'qty', 'subtotal', 'discount', 'gift'];
var DAY_MS = 24 * 60 * 60 * 1000;
var TAIWAN_MS = 8 * 60 * 60 * 1000;

function pick_(from, keys) {
  var out = {};
  keys.forEach(function (key) { if (from[key] !== undefined) out[key] = from[key]; });
  return out;
}

function saleForCashier(v) {
  var out = pick_(v, CASHIER_SALE);
  out.items = v.items.map(function (it) { return pick_(it, CASHIER_ITEM); });
  out.brief = 1;
  return out;
}

// time 和 now 是不是台灣的同一天。now 是小程式的時間，不看裝置送來的日期。
function sameTaiwanDay(time, now) {
  return Math.floor((time + TAIWAN_MS) / DAY_MS) === Math.floor((now + TAIWAN_MS) / DAY_MS);
}

// 給收銀裝置的一份資料。不能給的（批發、以前的銷售、庫存、公司名單）換成一列空的（裝置會略過），流水號才接得下去。
function docForCashier(doc, now) {
  if (doc.bad) return doc;
  var hidden = { r: doc.r, k: 'setting', i: 'hidden', a: 1, d: 1 };
  var v = doc.v;
  if (doc.k === 'stock' || (doc.k === 'setting' && doc.i.indexOf(VENDOR_KEY) === 0)) return hidden;
  if (doc.k === 'sale') {
    if (doc.d === 1 || !saleUsable(v, doc.i) || v.wholesale || !sameTaiwanDay(v.time, now)) return hidden;
    return { r: doc.r, k: 'sale', i: doc.i, a: doc.a, v: saleForCashier(v) };
  }
  var out = { r: doc.r, k: doc.k, i: doc.i, a: doc.a };   // 摘要寫著金額，不給
  if (doc.d === 1) {
    out.d = 1;
    return out;
  }
  out.v = v;
  if (doc.k === 'product' && v) {
    delete v.vendorPrices;
    delete v.stock;
  }
  return out;
}

function roleUpdateProblemOf(row) {
  return ticketOwnerOf(row) + '的權限是「收銀」，但 App 還是舊版，不能同步。把那台的 POS 關掉再打開就會更新。';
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

// 告訴裝置它現在的狀態（state 已經算好）。等待、已取消、已停用的裝置只拿得到自己的核對碼，沒有任何資料。
function answerState(row, env, state) {
  if (state !== 'approved') return { ok: true, state: state, check: row.check, time: env.now() };
  admit(row, env);
  return withRole(withEpoch({ ok: true, state: 'approved', device: { no: row.no, code: row.code }, name: shownNameOf(row), rev: env.lastRev(), time: env.now() }, env), row, env);
}

// 世代與界線：log 封存過幾次（一開始是 0）、最近一次封存到哪個時間（毫秒）。
// 還沒封存過的時候回應裡不帶這兩項，和以前一模一樣。
function epochOf(env) {
  return env.epoch ? env.epoch() : 0;
}

// 有權限欄的那一套，回應裡附上這台現在的權限（admin 或 cashier）。
function withRole(answer, row, env) {
  if (env.roles) answer.role = roleOf(row, env);
  return answer;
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
    hash: hash, ok: false, askedAt: env.stamp(now), askedMs: now, okAt: '', seenOn: '', role: ROLE_CASHIER
  });
  return null;
}

// 處理一次請求。動作（op）：join 申請、hello 問狀態、sync 上傳下載、invite 要連結碼。
// 沒有「改名」這個動作：裝置名稱在申請時填，之後只有擁有人能改（直接改試算表那一格）。
// env 把某一套 App 的兩個分頁包起來：
// { invite, kinds, now(), lastRev(), append(rows), read(since, limit),
//   hash(text), pick(), stamp(ms), day(ms), logTime(ms),
//   devices(), addDevice(row), setDevice(id, patch), dropDevice(id), topNo(), setTopNo(n) }
// 裝置分頁的一列：{ id, no, code, check, name, hash, ok, askedAt, askedMs, okAt, seenOn, role }；env.roles：這一套有沒有「權限」欄
function handleRequest(req, env) {
  if (!req || typeof req !== 'object') return refuse('request');
  // 舊版 App 送來的：請它先更新。1.4.0 起的 App 看到 need 就改用第 2 版。
  if (req.v === 1) return { ok: false, error: 'request', need: 2 };
  if (req.v !== 2) return refuse('request');
  var op = req.op;
  if (op !== 'join' && op !== 'hello' && op !== 'sync' && op !== 'invite') return refuse('request');
  var id = req.device && typeof req.device.id === 'string' ? req.device.id : '';
  var secret = req.device && typeof req.device.secret === 'string' ? req.device.secret : '';
  if (!DEVICE_ID.test(id) || !/^[A-Za-z0-9_-]{40,64}$/.test(secret)) return refuse('request');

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

  // 號碼牌：只核對已核准的裝置（規則在上面「號碼牌」那一段）。
  var given = req.device.t;
  var record = ticketRecordOf(env, id);
  var state = deviceStateOf(mine, record);
  var issued = '';
  var issuedAt = 0;
  if (state === 'approved') {
    var gate = ticketGate(mine, record, given, env);
    if (gate.error === 'dup') state = 'dup';
    else if (gate.error) return refuse(gate.error);
    else {
      issued = gate.t;
      issuedAt = gate.at;
    }
  }
  // 舊版 App 不認得「因為重複被停用」：對它說成已取消。
  if (state === 'dup' && given === undefined) state = 'revoked';

  var answer = serve(req, env, mine, state);
  // 新發的號碼牌跟著這一次的回應走，不管這一次有沒有被拒絕：手機要拿得到。tn 是發的時間（見 ticketTime）。
  if (issued !== '') {
    answer.t = issued;
    answer.tn = issuedAt;
  }
  return answer;
}

// 身分與號碼牌都核對過之後：照動作回應。state 是這一台現在的狀態。
function serve(req, env, mine, state) {
  var op = req.op;
  if (op === 'join' || op === 'hello') return answerState(mine, env, state);
  if (state !== 'approved') return refuse(state);   // pending、revoked 或 dup
  admit(mine, env);

  var cashier = roleOf(mine, env) === 'cashier';
  if (op === 'invite') return cashier ? refuse('role') : { ok: true, invite: env.invite };

  // 收銀裝置的 App 要認得權限（1.11.0 起）：舊版不會把以前下載的銷售、庫存清掉，收銀也還能改商品。
  if (cashier && req.roles !== 1) {
    env.note('裝置要更新 App', roleUpdateProblemOf(mine));
    return refuse('update');
  }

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

  var refused = [];
  if (cashier) {
    docs = docs.filter(function (doc) {
      if (cashierMaySend(doc)) return true;
      refused.push({ k: doc.k, i: doc.i });
      return false;
    });
    req.docs = docs;   // 商品表的自動跟上看的是真的收下來的
  }

  if (docs.length > 0) {
    var rev = env.lastRev();
    var time = env.logTime(env.now());
    var rows = [];
    for (var k = 0; k < docs.length; k++) rows.push(docToRow(rev + k + 1, time, mine.code, docs[k]));
    env.append(rows);
  }

  var last = env.lastRev();
  var got = env.read(req.since, limit);
  var out = [];
  var now = env.now();
  for (var g = 0; g < got.length; g++) {
    var one;
    try {
      one = rowToDoc(got[g]);
    } catch (err) {
      // 這一列讀不懂（多半是被手動改過）：標成壞掉讓裝置略過，免得所有裝置都卡在這一列。
      one = { bad: 1 };
    }
    one.r = req.since + g + 1;   // 流水號照位置算，不依賴儲存格裡的數字
    out.push(cashier ? docForCashier(one, now) : one);
  }
  var reached = out.length > 0 ? out[out.length - 1].r : req.since;
  var answer = withRole(withEpoch({ ok: true, docs: out, rev: last, more: reached < last, name: shownNameOf(mine), time: env.now() }, env), mine, env);
  if (refused.length > 0) answer.refused = refused;
  return answer;
}

// ---------- 封存舊交易的規則（不依賴 Google 的服務）----------
//
// log 只會一直變長，而一份試算表有容量上限。封存就是把很久以前的交易移出這一份 log：
//   · 不是交易的列（商品、庫存、優惠、設定、刪除記號）全部原樣留下。
//   · 交易看「最後時間」（結帳、作廢、批發的收款退貨，最晚的那一個）：在界線之後的留下，其他的移出。
//     批發還沒收到錢的不管多久都留下。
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

// 兩份批發的收款紀錄，x 是不是比 y 晚改（和 App 的 js/sync-core.js 同一條規則）。
function laterSettle(x, y) {
  if (!y) return true;
  if (x.at !== y.at) return x.at > y.at;
  if ((x.paidAt || 0) !== (y.paidAt || 0)) return (x.paidAt || 0) > (y.paidAt || 0);
  return JSON.stringify(x) > JSON.stringify(y);
}

// 批發每一次退貨放回庫存的數量：[{ at 時間, p 商品, q 數量 }]。看不懂的略過。
function returnsOf(v) {
  var out = [];
  (Array.isArray(v.settle.log) ? v.settle.log : []).forEach(function (one) {
    (one && isWhole(one.at) && Array.isArray(one.back) ? one.back : []).forEach(function (b) {
      var it = b ? v.items[b.n] : null;
      if (it && isWhole(b.q) && it.productId !== null && it.productId !== undefined) out.push({ at: one.at, p: String(it.productId), q: b.q });
    });
  });
  return out;
}

// 封存器。floor 是界線（毫秒）：最後時間在它以前（含）的交易移出。
// 用法：每一列先 scan 一次 → settle → 每一列再問 keeps（要不要留）→ extraDocs 是要補在最後面的庫存基準。
function newArchiver(floor) {
  var sales = {};        // 編號 → { maxA 各列修改時間最大的, odd 有看不懂的版本, rec { time, voided, voidedAt, items, ws 是批發, settle 收款紀錄, back 退貨 } }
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
      entry.rec = { time: v.time, voided: !!v.voided, voidedAt: v.voided ? v.voidedAt : 0, items: items, ws: !!v.wholesale, settle: null, back: [] };
    } else if (v.voided && (!entry.rec.voided || v.voidedAt < entry.rec.voidedAt)) {
      // 後來才作廢；兩台各自作廢了同一筆的話，以比較早的作廢時間為準（裝置也是這樣）。
      entry.rec.voided = true;
      entry.rec.voidedAt = v.voidedAt;
    }
    // 批發的收款退貨：以比較晚改的為準（裝置也是這樣）。
    if (entry.rec.ws && v.settle && isWhole(v.settle.at) && laterSettle(v.settle, entry.rec.settle)) {
      entry.rec.settle = v.settle;
      entry.rec.back = returnsOf(v);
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
      // 還沒收到錢的批發，不管多久以前都留著。
      var paid = !!rec && !!rec.settle && isWhole(rec.settle.paidAt);
      var keep = entry.odd || !rec || entry.maxA > floor || last > floor || (rec.ws && !rec.voided && !paid);
      if (keep) count.salesKept += 1;
      else { moved[id] = true; count.salesMoved += 1; }
      if (!rec || rec.time > floor) return;
      // at 這個時間，商品 p 放回 q 個（作廢、退貨）：在盤點之後、界線以前的，算進新的基準。
      var count1 = function (p, q, at, into) {
        var st = Object.prototype.hasOwnProperty.call(stock, p) ? stock[p] : null;
        if (!st || st.base === null || !(at > st.baseAt)) return;
        if (at <= floor) into[p] = (into[p] || 0) + q;
        if (!keep && !touched[p]) { touched[p] = true; touchedOrder.push(p); }
      };
      rec.items.forEach(function (it) {
        count1(it.p, it.q, rec.time, sold);
        if (rec.voided) count1(it.p, it.q, rec.voidedAt, back);
      });
      // 批發退貨：退的那一刻放回；之後又作廢的話，已經退的就不再放一次。
      rec.back.forEach(function (b) {
        count1(b.p, b.q, b.at, back);
        if (rec.voided) count1(b.p, -b.q, rec.voidedAt, back);
      });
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
// floor：界線（毫秒）。比上一次封存的界線早的話，沿用上一次的（界線不往回退）。chunk：一次讀寫幾列（不給就用預設的）。
// skipEmpty 是 true 的話，沒有交易可以移出時什麼都不做——不開新的 log、不交換，世代與界線都不變——回傳的統計多一項 skipped；
// 這時回傳的 floor 是這一次想用的界線（給畫面寫日期用），epoch 是原本的。選單的兩個動作都用這種：
// 白換一次的話，每一台都要把整份 log 重新收一遍，還沒更新的裝置也會被擋在外面。
function runArchive(env, floor, chunk, skipEmpty) {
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
  if (skipEmpty && a.stats().salesMoved === 0) {
    return { before: total, after: total, salesMoved: 0, salesKept: a.stats().salesKept, rebased: 0, epoch: env.epoch(), floor: line, skipped: true };
  }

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
  var time = env.logTime(env.now());
  var more = [];
  for (n = 0; n < extra.length; n++) more.push(docToRow(kept + n + 1, time, '封存', extra[n]));
  if (more.length > 0) out.append(more);

  var next = { epoch: env.epoch() + 1, floor: line };
  env.swapLog(out, next);
  var st = a.stats();
  return { before: total, after: kept + more.length, salesMoved: st.salesMoved, salesKept: st.salesKept, rebased: st.rebased, epoch: next.epoch, floor: line };
}

// ---------- 封存的結果怎麼寫給擁有人看 ----------

// 數字加千分位：31234 → 31,234。
function withCommas(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// r：archive_ 回傳的統計——dry 是不是試算、day 從哪一天開始留、before／after 是 log 前後幾列、
// salesMoved／salesKept 是交易移出與留下幾筆。日期一律寫成「比哪一天更早」：那一天當天的交易是留下的。
function archiveText(r) {
  if (r.salesMoved === 0) {
    return (r.dry ? '試算結果：' : '') + '沒有比 ' + r.day + ' 更早的交易可以移出，' + (r.dry ? '' : '所以沒有封存，')
      + 'log 維持 ' + withCommas(r.before) + ' 列。沒有動到任何資料。';
  }
  if (r.dry) {
    return '試算結果：比 ' + r.day + ' 更早的交易 ' + withCommas(r.salesMoved) + ' 筆會移出，留下 ' + withCommas(r.salesKept) + ' 筆；log 會從 '
      + withCommas(r.before) + ' 列變成 ' + withCommas(r.after) + ' 列。\n\n這只是試算，沒有動到任何資料。要真的封存，請從選單按「開始封存」。';
  }
  return '封存完成。比 ' + r.day + ' 更早的交易 ' + withCommas(r.salesMoved) + ' 筆已經移出，log 從 ' + withCommas(r.before) + ' 列變成 '
    + withCommas(r.after) + ' 列。\n\n各台下次同步會自動跟上；還沒更新到 1.6.0 的裝置要先更新 App 才能同步。';
}

// ---------- 商品表的規則（不依賴 Google 的服務）----------
//
// 擁有人在試算表的「商品」分頁管理商品：一列一個商品，改完從選單送到各台。
// 各台之間本來就靠 log 互通，所以這裡做的只有兩件事：
//   · 把 log 從頭讀一遍，算出「現在」每個商品的樣子（和一台全新的裝置收完 log 看到的一樣），畫在分頁上。
//   · 把分頁上被改過的格子找出來，套在那個商品現在的樣子上，當成一次修改加到 log 最後。
// 沒改的格子不送，所以不會把別台剛改的內容蓋回去。設計見 docs/2026-12-31-商品表設計.md。

var PRICE_MAX = 9999999;      // 牌價的上限，和 App 一樣
var PRICE_HINT = '牌價請填 0 到 9,999,999 的整數';
var SHEET_CODE = '表';        // 從商品表送出的列，log 的「裝置」欄寫這個
var PRODUCT_HEAD = ['品名', '條碼', '分類', '牌價', '常用', '優惠', '刪除', '編號', '原本的內容（請勿修改）', '優惠名單（請勿修改）'];
var PRICE_HEAD_WAS = '單價';  // 以前畫的分頁，「牌價」那一欄的標題
// 各欄是第幾欄。有公司的時候，每家公司的專案價各一欄，插在「牌價」右邊，後面的欄往右移；sides 是有幾欄公司欄。
function colsOf(sides) {
  return { name: 1, barcode: 2, category: 3, price: 4, star: 5 + sides, promo: 6 + sides, del: 7 + sides, id: 8 + sides, base: 9 + sides, promos: 10 + sides };
}
var PCOL = colsOf(0);         // 沒有公司的時候
var PRODUCT_CELLS = PCOL.base;      // 一個商品佔前面幾格（最後一欄的優惠名單和商品無關）

function hasKey(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function compareText(x, y) {
  return x < y ? -1 : (x > y ? 1 : 0);
}

// 全形數字換成半形（和 App 一樣）。
function halfDigits(text) {
  return String(text).replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); });
}

// 儲存格的內容變成字，前後的空白拿掉。數字寫成完整的整數（條碼被試算表當成數字時，不會變成科學記號）。
function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return isFinite(value) && Math.floor(value) === value ? value.toFixed(0) : String(value);
  return String(value).replace(/^\s+|\s+$/g, '');
}

// 牌價：0 到 9,999,999 的整數。數字、打出來的字（可以有逗號、全形數字）都收；看不懂回 null。
function priceOf(value) {
  if (typeof value === 'number') return isWhole(value) && value >= 0 && value <= PRICE_MAX ? value : null;
  if (typeof value !== 'string') return null;
  var text = halfDigits(value).replace(/^\s+|\s+$/g, '').replace(/[,，]/g, '');
  if (!/^[0-9]{1,9}$/.test(text)) return null;
  var n = parseInt(text, 10);
  return n <= PRICE_MAX ? n : null;
}

function isTicked(value) {
  return value === true || String(value).toUpperCase() === 'TRUE';
}

// 和裝置收資料時看的一樣：像不像一個商品、一個優惠。
function looksLikeProduct(v) {
  return !!v && typeof v === 'object' && typeof v.id === 'string' && typeof v.name === 'string' && isWhole(v.price)
    && (v.promoId === null || v.promoId === undefined || typeof v.promoId === 'string');
}

function looksLikePromo(v) {
  return !!v && typeof v === 'object' && typeof v.id === 'string' && v.id !== '' && typeof v.name === 'string' && (v.scope === 'all' || v.scope === 'marked');
}

// 從 log 的列算出「現在」的商品與優惠。用法：每一列 scan 一次，然後問。
// 規則和裝置收資料一樣：同一個編號留修改時間最晚的（一樣晚的留先看到的）；
// 有刪除記號的話，時間不比記號晚的版本不算。看不懂的列跳過。
function newCatalog() {
  var live = { product: {}, promo: {} };     // 編號 → { at 修改時間, v 內容 }
  var tomb = { product: {}, promo: {} };     // 編號 → 刪除記號的時間
  var vendorRows = {};                       // 公司編號 → { at 修改時間, v { name, gone } }

  function scan(row) {
    // 先看種類：log 裡大部分是交易，那些列不用花時間解開內容。
    var kind = String(row[3]);
    var vendor = kind === 'setting' && String(row[4]).indexOf(VENDOR_KEY) === 0;
    if (kind !== 'product' && kind !== 'promo' && !vendor) return;
    var doc;
    try {
      doc = rowToDoc(row);
    } catch (err) {
      return;
    }
    if (!isWhole(doc.a) || doc.a < 1 || doc.i === '') return;
    if (vendor) {
      var value = doc.v ? doc.v.value : null;
      var vid = doc.i.slice(VENDOR_KEY.length);
      if (vid === '' || !value || typeof value.name !== 'string' || cellText(value.name) === '') return;
      if (!hasKey(vendorRows, vid) || doc.a > vendorRows[vid].at) vendorRows[vid] = { at: doc.a, v: value };
      return;
    }
    var kept = live[doc.k];
    var gone = tomb[doc.k];
    var tombAt = hasKey(gone, doc.i) ? gone[doc.i] : 0;
    if (doc.d === 1) {
      if (doc.a > tombAt) gone[doc.i] = doc.a;
      if (hasKey(kept, doc.i) && doc.a > kept[doc.i].at) delete kept[doc.i];
      return;
    }
    if (!(doc.k === 'product' ? looksLikeProduct(doc.v) : looksLikePromo(doc.v)) || doc.v.id !== doc.i) return;
    if (doc.a <= tombAt || (hasKey(kept, doc.i) && doc.a <= kept[doc.i].at)) return;
    kept[doc.i] = { at: doc.a, v: doc.v };
  }

  function idsOf(kind) {
    return Object.keys(live[kind]).sort();
  }

  // 優惠的編號 → 名稱（沒有名稱的不算，選不到）。
  function promoNames() {
    var out = {};
    idsOf('promo').forEach(function (id) {
      var name = cellText(live.promo[id].v.name);
      if (name !== '') out[id] = name;
    });
    return out;
  }

  return {
    scan: scan,
    product: function (id) { return hasKey(live.product, id) ? live.product[id] : null; },
    list: function () { return idsOf('product').map(function (id) { return live.product[id]; }); },
    promoNames: promoNames,
    // 現在的公司 [{ id, name }]，照名稱排。兩台各自建了同名的，第二個起加上（2）、（3），表上的標題才分得出來。
    vendors: function () {
      var out = Object.keys(vendorRows).filter(function (id) { return !vendorRows[id].v.gone; }).map(function (id) {
        return { id: id, name: cellText(vendorRows[id].v.name) };
      }).sort(function (x, y) { return compareText(x.name, y.name) || compareText(x.id, y.id); });
      var seen = {};
      out.forEach(function (v) {
        var base = v.name;
        for (var n = 2; hasKey(seen, v.name); n++) v.name = base + '（' + n + '）';
        seen[v.name] = true;
      });
      return out;
    },
    // 下拉選單用的名稱，照名稱排，同名的只列一次。
    promoList: function () {
      var names = promoNames();
      var seen = {};
      var out = [];
      Object.keys(names).forEach(function (id) {
        if (hasKey(seen, names[id])) return;
        seen[names[id]] = true;
        out.push(names[id]);
      });
      return out.sort(compareText);
    },
    // 名稱 → 編號；沒有這個名稱回空字串。同名時用編號排在前面的那一個。
    promoIdOf: function (name) {
      var names = promoNames();
      var found = '';
      Object.keys(names).sort().some(function (id) {
        if (names[id] !== name) return false;
        found = id;
        return true;
      });
      return found;
    }
  };
}

// ---------- 商品表：各公司的專案價 ----------
//
// 有了公司（批發的客戶，在 App 或選單「商品表 → 新增公司」新增）之後，「牌價」右邊每家公司多一欄專案價；一家公司都沒有時，表和以前一模一樣。
// 哪一欄是哪家公司，記在「原本的內容」那一欄的標題後面（隱藏的）：公司改了名，才知道表上舊的名稱是誰；
// 公司欄互相拖曳對調也沒關係，照標題認。每個商品原本的專案價和其他原本的內容記在同一格。
// 程式裡用 'w:公司編號' 稱呼那家公司的專案價（前面加 w: 才不會和 name、price 這些欄位撞名）。

var VENDOR_KEY = 'vendor:';         // 公司在 log 裡是設定，名稱是 vendor:編號
var VENDOR_NAME_MAX = 20;           // 公司的名稱最多幾個字，和 App 一樣

// 把公司的名稱整理乾淨：換行變空白、去掉頭尾空白（和 App 的 cleanVendorName 一樣，只是太長的不截斷）。
function vendorNameOf(text) {
  return String(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// 一個商品給某家公司的專案價；沒有設定回 null。
function ownPriceOf(p, key) {
  var id = key.slice(2);
  var price = p.vendorPrices && typeof p.vendorPrices === 'object' && hasKey(p.vendorPrices, id) ? p.vendorPrices[id] : null;
  return isWhole(price) && price >= 0 && price <= PRICE_MAX ? price : null;
}

function keysOfVendors(vendors) {
  return vendors.map(function (v) { return 'w:' + v.id; });
}

// 公司在表上的先後：已經在表上的照表上的順序（擁有人可能拖曳過），新的接在後面。keys：表上現在每一個公司欄是哪家。
function arrangeVendors(keys, vendors) {
  var placed = vendors.filter(function (v) { return keys.indexOf('w:' + v.id) >= 0; })
    .sort(function (x, y) { return keys.indexOf('w:' + x.id) - keys.indexOf('w:' + y.id); });
  return placed.concat(vendors.filter(function (v) { return placed.indexOf(v) < 0; }));
}

// 第 1 列要寫的標題（到「優惠名單」為止）。vendors：照表上的先後排好的公司。
function titlesOf(vendors) {
  var titles = PRODUCT_HEAD.slice(0, PCOL.price).concat(vendors.map(function (v) { return v.name; }), PRODUCT_HEAD.slice(PCOL.price));
  if (vendors.length > 0) titles[colsOf(vendors.length).base - 1] += JSON.stringify(vendors);
  return titles;
}

// 第 1 列的內容 → { titles 標題（到「優惠名單」為止）, keys 每一個公司欄是哪家（認不得的、空白的是 ''）, odd 認不得的標題, names 優惠名單 }。
// 不是這裡畫的回 null。「牌價」以前寫「單價」，也算。
// vendors：各台現在的公司（可省略）。擁有人自己在「牌價」右邊插了一欄、打好其中一家的名稱，那一欄就算它的，打好的價錢不用重來。
function readTitles(cells, vendors) {
  var text = cells.map(cellText);
  var left = text.slice(0, PCOL.price);
  if (left[PCOL.price - 1] === PRICE_HEAD_WAS) left[PCOL.price - 1] = PRODUCT_HEAD[PCOL.price - 1];
  if (JSON.stringify(left) !== JSON.stringify(PRODUCT_HEAD.slice(0, PCOL.price))) return null;
  // 公司欄到「常用、優惠、刪除、編號、原本的內容、優惠名單」連續這六欄為止。
  var right = PRODUCT_HEAD.slice(PCOL.price);
  var mark = PCOL.base - PCOL.star;
  var fits = function (at) {
    return right.every(function (title, n) { return n === mark ? text[at + n].indexOf(title) === 0 : text[at + n] === title; });
  };
  var end = PCOL.price;
  while (end + right.length <= text.length && !fits(end)) end += 1;
  if (end + right.length > text.length) return null;
  var known = [];
  var listed = text[end + mark].slice(right[mark].length);
  if (listed !== '') {
    try {
      known = JSON.parse(listed);
    } catch (err) {
      return null;
    }
    if (!Array.isArray(known)) return null;
  }
  (vendors || []).forEach(function (v) {
    if (!known.some(function (one) { return !!one && one.id === v.id; })) known.push(v);
  });
  var used = {};
  var odd = [];
  var keys = text.slice(PCOL.price, end).map(function (title) {
    var found = known.filter(function (v) { return !!v && v.name === title && !hasKey(used, v.id); })[0];
    if (!found) {
      if (title !== '') odd.push(title);
      return '';
    }
    used[found.id] = true;
    return 'w:' + found.id;
  });
  return { titles: text.slice(0, end + right.length), keys: keys, odd: odd, names: text.slice(end + right.length).filter(function (t) { return t !== ''; }) };
}

// 公司欄有沒有看不懂的：標題不是現在的公司，或沒有標題卻有內容。有的話回一句說明，沒有回空字串。
function oddTitle(head, rows) {
  if (head.odd.length > 0) return '牌價右邊有認不得的標題「' + head.odd[0] + '」';
  return rows.some(function (r) { return r.stray; }) ? '牌價右邊有一欄沒有標題' : '';
}
// 遇到看不懂的公司欄，擁有人可以怎麼做（接在上面那一句後面）。
function oddHelp(head) {
  return head.odd.length > 0
    ? '要新增這家公司，請按「商品表 → 新增公司」，名稱填一樣的；不是的話，把標題改回原本的名稱，或按「商品表 → 重新整理」'
    : '請把公司的名稱補回去，或按「商品表 → 重新整理」';
}

function barcodeOf(p) {
  return p.barcode === null || p.barcode === undefined ? '' : halfDigits(cellText(p.barcode));
}

// 一個商品在表上顯示的樣子（也是「原本的內容」那一格記下來的東西）。promoNames：優惠編號 → 名稱；keys：表上有哪幾家公司。
// 專案價只記有設定的，記在 w；都沒有就不寫 w。
function shownProduct(p, promoNames, keys) {
  var own = {};
  (keys || []).forEach(function (key) { if (ownPriceOf(p, key) !== null) own[key.slice(2)] = ownPriceOf(p, key); });
  var shown = {
    n: String(p.name),
    b: p.barcode === null || p.barcode === undefined ? '' : String(p.barcode),
    c: p.category === null || p.category === undefined ? '' : String(p.category),
    p: p.price,
    s: p.star === true,
    o: typeof p.promoId === 'string' && hasKey(promoNames, p.promoId) ? promoNames[p.promoId] : ''
  };
  if (Object.keys(own).length > 0) shown.w = own;
  return shown;
}

// 一個商品在表上的一列：品名、條碼、分類、牌價、各家公司的專案價（沒有設定是空白）、常用、優惠、刪除、編號、原本的內容。
function productCells(p, promoNames, keys) {
  var shown = shownProduct(p, promoNames, keys);
  var own = (keys || []).map(function (key) { return ownPriceOf(p, key) === null ? '' : ownPriceOf(p, key); });
  return [shown.n, shown.b, shown.c, shown.p].concat(own, [shown.s, shown.o, false, p.id, JSON.stringify(shown)]);
}

// 一列裡放文字的格子，開頭像公式的補一個空白（免得寫進去變成公式）。公司欄裡如果是字（例如打錯的）也一樣。
function safeLine(cells) {
  var col = colsOf(cells.length - PRODUCT_CELLS);
  return cells.map(function (value, n) {
    var number = n + 1 === col.price || n + 1 === col.star || n + 1 === col.del || n + 1 === col.base;
    return typeof value === 'string' && !number ? safeSummary(value) : value;
  });
}

// 表上的一列（儲存格的內容）→ 整理過的樣子。rowNumber 是它在表上第幾列，寫錯誤訊息用；keys：表上每一個公司欄是哪家。
function readProductRow(cells, rowNumber, keys) {
  var sides = keys || [];
  var col = colsOf(sides.length);
  var at = function (col) {
    var value = cells[col - 1];
    return value === undefined ? '' : value;
  };
  var base = null;
  var baseText = cellText(at(col.base));
  if (baseText !== '') {
    try {
      var parsed = JSON.parse(baseText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.n === 'string') base = parsed;
    } catch (err) {
      base = null;
    }
  }
  var row = {
    row: rowNumber,
    id: cellText(at(col.id)),
    base: base,
    name: cellText(at(col.name)),
    barcode: halfDigits(cellText(at(col.barcode))),
    category: cellText(at(col.category)),
    price: priceOf(at(col.price)),
    star: isTicked(at(col.star)),
    promo: cellText(at(col.promo)),
    del: isTicked(at(col.del)),
    side: {},          // 各公司的專案價：'w:編號' → { price 數字或 null（空白）, was 原本的, bad 填錯了 }
    stray: false       // 沒有標題的公司欄裡有內容
  };
  var own = base && base.w && typeof base.w === 'object' ? base.w : {};
  var filled = false;
  sides.forEach(function (key, n) {
    var raw = at(PCOL.price + 1 + n);
    var given = cellText(raw) !== '';
    if (key === '') {
      if (given) row.stray = true;
      return;
    }
    var price = given ? priceOf(raw) : null;
    row.side[key] = { price: price, was: hasKey(own, key.slice(2)) ? own[key.slice(2)] : null, bad: given && price === null };
    if (given) filled = true;
  });
  // 品名、條碼、分類、牌價都沒填。
  row.empty = row.name === '' && row.barcode === '' && row.category === '' && cellText(at(col.price)) === '';
  // 空白的列：沒有編號，而且上面四格和專案價都沒填（預留的空列只有沒勾的勾選格）。
  row.blank = row.id === '' && row.empty && !filled;
  return row;
}

// 這一列和「原本的內容」比，哪幾欄被改過。
function changedOf(row) {
  var base = row.base;
  var out = [];
  if (row.name !== cellText(base.n)) out.push('name');
  if (row.barcode !== halfDigits(cellText(base.b))) out.push('barcode');
  if (row.category !== cellText(base.c)) out.push('category');
  if (row.price !== base.p) out.push('price');
  if (row.star !== (base.s === true)) out.push('star');
  if (row.promo !== cellText(base.o)) out.push('promo');
  Object.keys(row.side).forEach(function (key) {
    if (row.side[key].bad || row.side[key].price !== row.side[key].was) out.push(key);
  });
  return out;
}

// 一列固定有的六欄（專案價另外比）、和它原本的內容，各寫成一串字，方便整列比對。
function shownKey(row) {
  return JSON.stringify([row.name, row.barcode, row.category, row.price, row.star, row.promo]);
}

function baseKey(base) {
  return JSON.stringify([cellText(base.n), halfDigits(cellText(base.b)), cellText(base.c), base.p, base.s === true, cellText(base.o)]);
}

// 原本的專案價寫成一串字（公司的先後不算差別）。
function ownKey(base) {
  var own = base.w && typeof base.w === 'object' ? base.w : {};
  return JSON.stringify(Object.keys(own).sort().map(function (id) { return [id, own[id]]; }));
}

// 找出「看起來被搬動過」的列：看得到的欄位換了位置，隱藏的編號與原本的內容卻留在原地
// （例如只選了看得到的欄位去排序，或只剪貼了看得到的格子）。照這樣送出去，商品的內容會張冠李戴。
// 兩種跡象：
//   一、某一列整列的內容，和另一列（它自己也變了）原本的內容一模一樣——這樣的列有兩列以上。
//   二、品名、條碼、牌價或某一家公司的專案價其中一欄，有三列以上的值只是彼此對調（單獨排序了那一欄）。
//      專案價裡有空白的不算：整欄往下挪一列是正常的修正，送出前的清單看得到每一筆改了什麼。
// 兩個商品互換牌價或品名是正常的修正，不算；常用與優惠本來就常常換人，不看。回傳這些列的列號（由小到大）。
function movedRows(rows) {
  var held = rows.filter(function (r) { return !r.blank && r.id !== '' && !!r.base; });
  // 只改了專案價的列不看：六欄都沒變，會對到自己原本的內容。
  var changed = held.filter(function (r) { return shownKey(r) !== baseKey(r.base); });
  var hit = {};
  var from = {};
  changed.forEach(function (r) { from[baseKey(r.base)] = true; });
  // 自己變了的列，內容不會等於自己原本的內容，所以對得上的一定是別列。
  var whole = changed.filter(function (r) { return hasKey(from, shownKey(r)); });
  if (whole.length >= 2) whole.forEach(function (r) { hit[r.row] = true; });
  var fields = [
    { now: function (r) { return r.name; }, was: function (r) { return cellText(r.base.n); } },
    { now: function (r) { return r.barcode; }, was: function (r) { return halfDigits(cellText(r.base.b)); } },
    { now: function (r) { return r.price; }, was: function (r) { return r.base.p; } }
  ];
  Object.keys(held.length > 0 ? held[0].side : {}).forEach(function (key) {
    fields.push({ side: true, now: function (r) { return r.side[key].price; }, was: function (r) { return r.side[key].was; } });
  });
  fields.forEach(function (field) {
    var moved = held.filter(function (r) { return field.now(r) !== field.was(r); });
    if (moved.length < 3) return;
    if (field.side && moved.some(function (r) { return field.now(r) === null || field.was(r) === null; })) return;
    var now = moved.map(function (r) { return JSON.stringify(field.now(r)); }).sort().join('\n');
    var was = moved.map(function (r) { return JSON.stringify(field.was(r)); }).sort().join('\n');
    if (now === was) moved.forEach(function (r) { hit[r.row] = true; });
  });
  return Object.keys(hit).map(Number).sort(function (x, y) { return x - y; });
}

var MOVED_SHOWN = 6;      // 說明裡最多寫出幾個列號

function movedText(list) {
  return '有 ' + list.length + ' 列的內容和別列原本的內容對調了（第 ' + list.slice(0, MOVED_SHOWN).join('、') + (list.length > MOVED_SHOWN ? '…' : '')
    + ' 列）：看起來表上的列被搬動過，但隱藏的編號沒有跟著動。請先按「重新整理」；之後要換順序，請整列一起搬（拖曳最左邊的列號），或用選單「資料 → 排序工作表」。';
}

// 表上有幾列還沒送出：改過的、新加的、勾了刪除的、隱藏的欄被動過的。
function pendingProducts(rows) {
  var n = 0;
  rows.forEach(function (r) {
    if (r.blank) return;
    if (r.id === '') {
      if (!r.del) n += 1;
      return;
    }
    if (!r.base || r.del || changedOf(r).length > 0) n += 1;
  });
  return n;
}

function productDocOf(p) {
  return { k: 'product', i: p.id, a: p.updatedAt, v: p, s: String(p.name) + ' $' + p.price };
}

// 兩份商品資料除了修改時間以外是不是一樣。
function sameProduct(x, y) {
  var plain = function (p) {
    var out = {};
    Object.keys(p).sort().forEach(function (key) {
      if (key === 'vendorPrices' && p[key] && typeof p[key] === 'object') {
        // 公司的先後不算差別。
        out[key] = Object.keys(p[key]).sort().map(function (id) { return [id, p[key][id]]; });
      } else if (key !== 'updatedAt' && key !== 'stock') out[key] = p[key];
    });
    return JSON.stringify(out);
  };
  return plain(x) === plain(y);
}

// 送出的計畫。rows：表上的列（readProductRow 的結果）；catalog：log 裡現在的商品與優惠；
// now：現在的時間（毫秒）；makeId：產生新商品編號的函式。
// 回傳 { docs 要加到 log 的資料, errors [{ row, text }]（row 是 0 表示和某一列無關的說明）, changed, added, removed,
//        notes { changed, added, removed }（給人看的清單）, order 送出之後表上的順序（商品編號） }。
// 有任何一列不通過就什麼都不送（docs 是空的）。
function planProducts(rows, catalog, now, makeId) {
  var nothing = function (errors) {
    return { docs: [], errors: errors, changed: 0, added: 0, removed: 0, notes: { changed: [], added: [], removed: [] }, order: [] };
  };
  var moved = movedRows(rows);
  if (moved.length > 0) return nothing([{ row: 0, text: movedText(moved) }]);

  var errors = [];
  var docs = [];
  var notes = { changed: [], added: [], removed: [] };
  var order = [];
  var seen = {};          // 編號 → 第一次出現在第幾列
  var touched = [];       // 這次改了條碼或新加的：{ row, id }
  var fresh = [];         // 這次新加的：{ row, id }
  var vendorName = {};    // 'w:公司編號' → 名稱
  catalog.vendors().forEach(function (v) { vendorName['w:' + v.id] = v.name; });
  var priceName = function (key) { return '「' + (vendorName[key] || '？') + '」'; };
  var after = {};         // 送出之後每個商品的條碼、品名、分類、牌價
  var glimpse = function (p) {
    return { barcode: barcodeOf(p), name: cellText(p.name), category: cellText(p.category), price: p.price };
  };
  catalog.list().forEach(function (one) { after[one.v.id] = glimpse(one.v); });
  var blankAs = function (text) { return text === '' ? '（沒有）' : text; };
  var money = function (n) { return typeof n === 'number' ? '$' + withCommas(n) : '？'; };

  rows.forEach(function (r) {
    if (r.blank) return;
    var fail = function (text) { errors.push({ row: r.row, text: text }); };
    var promoId = null;
    // 專案價：把 keys 這幾家的寫進商品 p（空白是不設定，照牌價）。有填錯的回 false。
    var putSide = function (p, keys) {
      var wrong = keys.filter(function (key) { return r.side[key].bad; });
      if (wrong.length > 0) {
        fail(priceName(wrong[0]) + '的專案價請填 0 到 9,999,999 的整數，或留空');
        return false;
      }
      var own = {};
      Object.keys(p.vendorPrices && typeof p.vendorPrices === 'object' ? p.vendorPrices : {}).forEach(function (id) { own[id] = p.vendorPrices[id]; });
      keys.forEach(function (key) {
        if (r.side[key].price === null) delete own[key.slice(2)];
        else own[key.slice(2)] = r.side[key].price;
      });
      if (Object.keys(own).length > 0) p.vendorPrices = own;
      else delete p.vendorPrices;
      return true;
    };
    var promoOk = function () {
      if (r.promo === '') return true;
      var found = catalog.promoIdOf(r.promo);
      if (found === '') {
        fail('沒有叫「' + r.promo + '」的優惠');
        return false;
      }
      promoId = found;
      return true;
    };

    // 新的一列。
    if (r.id === '') {
      if (r.del) return;
      var fine = true;
      if (r.name === '') { fail('請填品名'); fine = false; }
      if (r.price === null) { fail(PRICE_HINT); fine = false; }
      if (!promoOk()) fine = false;
      if (!fine) return;
      var id = makeId();
      var made = { id: id, createdAt: now, updatedAt: now, barcode: r.barcode, name: r.name, price: r.price, category: r.category, promoId: promoId };
      if (r.star) made.star = true;
      if (!putSide(made, Object.keys(r.side))) return;
      docs.push(productDocOf(made));
      notes.added.push(r.name + ' ' + money(r.price));
      order.push(id);
      after[id] = glimpse(made);
      touched.push({ row: r.row, id: id });
      fresh.push({ row: r.row, id: id });
      return;
    }

    if (hasKey(seen, r.id)) {
      fail('和第 ' + seen[r.id] + ' 列是同一個商品，請先按「重新整理」');
      return;
    }
    seen[r.id] = r.row;
    if (!r.base) {
      fail('這一列隱藏的欄位被改過，請先按「重新整理」');
      return;
    }
    var cur = catalog.product(r.id);
    var diff = changedOf(r);
    if (!cur) {
      if (r.del || diff.length > 0) fail('這個商品已經被刪掉了，請先按「重新整理」');
      return;
    }
    // 修改時間一定比這個商品目前的晚，各台才會收下（裝置的時鐘比較快時也一樣）。
    var at = Math.max(now, cur.at + 1);
    if (r.del) {
      docs.push({ k: 'product', i: r.id, a: at, d: 1, s: '已刪除' });
      notes.removed.push(cellText(cur.v.name));
      delete after[r.id];
      return;
    }
    order.push(r.id);
    if (diff.length === 0) return;
    if (r.empty) {
      fail('這一列原本是「' + cellText(r.base.n) + '」，現在是空的。要刪掉這個商品請勾「刪除」；不是要刪的話請先按「重新整理」');
      return;
    }
    var has = function (field) { return diff.indexOf(field) >= 0; };
    var good = true;
    if (has('name') && r.name === '') { fail('請填品名'); good = false; }
    if (has('price') && r.price === null) { fail(PRICE_HINT); good = false; }
    if (has('promo') && !promoOk()) good = false;
    if (!good) return;
    // 拿這個商品現在的樣子，只換掉被改過的那幾欄：別台同時改的其他欄位不會被蓋掉。
    var next = {};
    Object.keys(cur.v).forEach(function (key) {
      if (key !== 'stock') next[key] = cur.v[key];
    });
    var said = [];
    if (has('name')) { next.name = r.name; said.push('品名改成「' + r.name + '」'); }
    if (has('barcode')) { next.barcode = r.barcode; said.push('條碼 ' + blankAs(halfDigits(cellText(r.base.b))) + ' → ' + blankAs(r.barcode)); }
    if (has('category')) { next.category = r.category; said.push('分類 ' + blankAs(cellText(r.base.c)) + ' → ' + blankAs(r.category)); }
    if (has('price')) { next.price = r.price; said.push('牌價 ' + money(r.base.p) + ' → ' + money(r.price)); }
    if (has('star')) {
      if (r.star) next.star = true;
      else delete next.star;
      said.push(r.star ? '設成常用' : '取消常用');
    }
    if (has('promo')) { next.promoId = promoId; said.push('優惠 ' + blankAs(cellText(r.base.o)) + ' → ' + blankAs(r.promo)); }
    var sides = diff.filter(function (field) { return hasKey(r.side, field); });
    if (!putSide(next, sides)) return;
    sides.forEach(function (key) {
      var show = function (n) { return n === null ? '（沒有）' : money(n); };
      said.push(priceName(key) + '專案價 ' + show(r.side[key].was) + ' → ' + show(r.side[key].price));
    });
    if (sameProduct(next, cur.v)) return;      // 別台已經改成一樣的了
    next.updatedAt = at;
    docs.push(productDocOf(next));
    notes.changed.push(cellText(r.base.n) + '：' + said.join('、'));
    after[r.id] = glimpse(next);
    if (has('barcode')) touched.push({ row: r.row, id: r.id });
  });

  // 這次改到或新加的條碼，不能和送出之後的其他商品重複。
  var ids = Object.keys(after).sort();
  touched.forEach(function (t) {
    if (!hasKey(after, t.id) || after[t.id].barcode === '') return;
    var mine = after[t.id];
    ids.some(function (id) {
      if (id === t.id || after[id].barcode !== mine.barcode) return false;
      errors.push({ row: t.row, text: '條碼 ' + mine.barcode + ' 已經用在「' + after[id].name + '」' });
      return true;
    });
  });

  // 新加的商品沒有條碼時，品名、分類、牌價不能和現有的商品都相同（不管那個商品有沒有條碼），也不能和這次另一列
  // 新加的、同樣沒有條碼的一模一樣：收銀的時候根本分不出來。有條碼的新商品不在此限（條碼不同就是不同的貨）。
  // 上一次送出其實成功了、只是表沒畫完，擁有人又按一次的時候，這一條（加上條碼那一條）會擋下來，不會多出重複的商品。
  var twinKey = function (g) { return JSON.stringify([g.name, g.category, g.price]); };
  var isFresh = {};
  fresh.forEach(function (t) { isFresh[t.id] = true; });
  var old = {};           // 現有的商品：內容 → 品名
  ids.forEach(function (id) {
    if (isFresh[id] === true) return;
    var key = twinKey(after[id]);
    if (!hasKey(old, key)) old[key] = after[id].name;
  });
  var firstRow = {};      // 這次新加的：內容 → 第一次出現在第幾列
  fresh.forEach(function (t) {
    var mine = after[t.id];
    if (mine.barcode !== '') return;
    var key = twinKey(mine);
    if (hasKey(old, key)) {
      errors.push({ row: t.row, text: '已經有一樣的商品「' + old[key] + '」（品名、分類、牌價都相同）。如果是剛才送出沒有完成，請先按「重新整理」' });
    } else if (hasKey(firstRow, key)) {
      errors.push({ row: t.row, text: '和第 ' + firstRow[key] + ' 列一模一樣（品名、分類、牌價都相同）' });
    } else {
      firstRow[key] = t.row;
    }
  });

  if (errors.length > 0) {
    errors.sort(function (x, y) { return x.row - y.row; });
    return nothing(errors);
  }
  return { docs: docs, errors: [], changed: notes.changed.length, added: notes.added.length, removed: notes.removed.length, notes: notes, order: order };
}

// ---------- 商品表：寫給擁有人看的字 ----------

// 「修改 2 個、新增 1 個、刪除 1 個」：只寫有的那幾種。
function countsText(plan) {
  var parts = [];
  if (plan.changed > 0) parts.push('修改 ' + withCommas(plan.changed) + ' 個');
  if (plan.added > 0) parts.push('新增 ' + withCommas(plan.added) + ' 個');
  if (plan.removed > 0) parts.push('刪除 ' + withCommas(plan.removed) + ' 個');
  return parts.join('、');
}

var PLAN_LINES = 12;      // 確認視窗與錯誤清單最多各列幾行

// 送出之前問擁有人的內容：這一次會改什麼。刪除的排最前面（後果最大）。
function planText(plan) {
  var left = PLAN_LINES;
  var out = '這一次會送到各台：' + countsText(plan) + '。';
  var section = function (title, list) {
    if (list.length === 0) return;
    var shown = list.slice(0, left);
    left -= shown.length;
    out += '\n\n' + title + '：';
    shown.forEach(function (line) { out += '\n・' + line; });
    if (shown.length < list.length) out += '\n……' + (shown.length === 0 ? '共 ' : '還有 ') + withCommas(list.length - shown.length) + ' 個';
  };
  section('刪除（各台都會刪掉這個商品，以前的交易紀錄不受影響）', plan.notes.removed);
  section('修改', plan.notes.changed);
  section('新增', plan.notes.added);
  return out + '\n\n要送出嗎？';
}

function sentText(plan) {
  return '已經送出：' + countsText(plan) + '。各台下次同步（大約一分鐘內）就會更新。';
}

// 不能送出的原因，一列一列寫。row 是 0 的是和某一列無關的說明，單獨成段。
function errorsText(errors) {
  var general = errors.filter(function (e) { return !e.row; });
  var byRow = errors.filter(function (e) { return !!e.row; });
  var out = (byRow.length > 0 ? '有 ' + withCommas(errors.length) + ' 個地方要先改，' : '') + '這一次全部都沒有送出：';
  general.forEach(function (e) { out += '\n\n' + e.text; });
  if (byRow.length === 0) return out;
  out += '\n';
  byRow.slice(0, PLAN_LINES).forEach(function (e) { out += '\n第 ' + e.row + ' 列：' + e.text; });
  if (byRow.length > PLAN_LINES) out += '\n……還有 ' + withCommas(byRow.length - PLAN_LINES) + ' 個';
  return out + '\n\n改好之後再按一次。';
}

// ---------- 商品表：讀 log、寫 log（env 和裝置同步時用的是同一個）----------

// 把 log 從頭讀一遍，算出現在的商品與優惠。chunk：一次讀幾列。
function readCatalog(env, chunk) {
  var catalog = newCatalog();
  var size = chunk || ARCHIVE_CHUNK;
  var total = env.lastRev();
  for (var at = 0; at < total; at += size) {
    env.read(at, Math.min(size, total - at)).forEach(catalog.scan);
  }
  return catalog;
}

// 把計畫裡的資料加到 log 最後（流水號接著編，「裝置」欄寫「表」）。先全部檢查過才寫，而且一次寫完：
// 不會只寫進去一半。回傳寫進去的列。
function appendDocs(env, docs) {
  if (docs.length === 0) return [];
  var rev = env.lastRev();
  var time = env.logTime(env.now());
  var rows = [];
  for (var n = 0; n < docs.length; n++) {
    if (!isDocShape(docs[n], env.kinds)) throw new Error('有一份資料的格式不對，這一次沒有送出');
    var row = docToRow(rev + n + 1, time, SHEET_CODE, docs[n]);
    if (!row) throw new Error('有一份資料的內容太長，這一次沒有送出');
    rows.push(row);
  }
  env.append(rows);
  return rows;
}

// 表上商品的順序：先照 ids（表上原本的順序；已經不在的、重複的略過），其他的接在後面，照分類、品名排。回傳商品的內容。
function orderProducts(ids, catalog) {
  var used = {};
  var out = [];
  (ids || []).forEach(function (id) {
    var one = catalog.product(id);
    if (!one || hasKey(used, id)) return;
    used[id] = true;
    out.push(one.v);
  });
  var rest = [];
  catalog.list().forEach(function (one) {
    if (!hasKey(used, one.v.id)) rest.push(one.v);
  });
  rest.sort(byCategoryName);
  return out.concat(rest);
}

// 照分類、品名排（一樣的再照編號，順序才會每次都相同）。
function byCategoryName(x, y) {
  return compareText(cellText(x.category), cellText(y.category)) || compareText(String(x.name), String(y.name)) || compareText(x.id, y.id);
}

// ---------- 商品表：自動跟上各台的修改 ----------
//
// 各台改了商品或優惠之後，把「商品」分頁改成現在的樣子；擁有人改到一半、還沒送出的格子留著。
// 表上每一列和 log 裡現在的商品比：
//   · 有編號、商品還在：沒被擁有人改過的欄位換成現在的值，改過的不碰；「原本的內容」一律換成現在的樣子
//     （之後送出時只會送擁有人改的那幾欄，確認視窗寫的「從多少改成多少」也才是對的）。
//   · 有編號、商品已經被刪掉：這一列沒有待送的修改，或擁有人也勾了刪除 → 整列拿掉；有待送的修改 → 不動
//     （送出時會告訴他已經被刪掉了）。
//   · 沒有編號的列（擁有人正在打的新商品）、隱藏的欄被改壞的列、編號重複的第二列：不動。
//   · 表上沒有的商品（別台新增的，或那一列被擁有人從表上拿掉）：接在最後一列有內容的列後面，照分類、品名排。
//   · 優惠那一格的字已經不在現在的名單裡（優惠被改名或刪掉了）：退回這個商品現在的優惠；沒有對到商品的列清成空白。
//     這樣表上每一格優惠都在名單裡，下拉選單才加得回去。
// rows：表上的列（readProductRow 的結果）；catalog：log 裡現在的商品與優惠；listed：表上第 1 列現在列出的優惠名稱；
// keys：跟上之後表上有哪幾家公司、照什麼先後（表上現在還沒有的那幾家，當成整欄空白）。
// 回傳 { names 新的優惠名單（和 listed 一樣的話是 null）,
//        sets [{ row 第幾列, cells { 欄號: 要寫進去的值 } }]（只有要改的格子；欄號是跟上之後的第幾欄）,
//        adds [要接在後面的列，寫法見 productCells], after 接在第幾列後面, drops [要整列拿掉的列號，由小到大] }。
// 文字都已經處理成可以直接寫進儲存格的樣子（開頭像公式的補一個空白）。
function followPlan(rows, catalog, listed, keys) {
  var sides = keys || [];
  var col = colsOf(sides.length);
  var names = catalog.promoNames();
  var list = catalog.promoList();
  var inList = {};
  list.forEach(function (name) { inList[name] = true; });
  var text = function (value) { return safeSummary(String(value)); };
  var sets = [];
  var drops = [];
  var onSheet = {};       // 表上有哪些編號
  var after = 1;

  rows.forEach(function (r) {
    if (!r.blank && r.row > after) after = r.row;
    // 對得到商品的列：有編號、這個編號第一次出現、隱藏的「原本的內容」讀得懂。
    var held = r.id !== '' && !hasKey(onSheet, r.id) && !!r.base;
    if (r.id !== '') onSheet[r.id] = true;
    var cur = held ? catalog.product(r.id) : null;
    var mine = held ? changedOf(r) : [];      // 擁有人改過、還沒送出的欄位
    if (held && !cur && (mine.length === 0 || r.del)) {
      drops.push(r.row);
      return;
    }
    var cells = {};
    var any = false;
    var put = function (col, value) {
      cells[col] = value;
      any = true;
    };
    var own = function (field) { return mine.indexOf(field) >= 0; };
    var shown = cur ? shownProduct(cur.v, names, sides) : null;
    if (shown) {
      if (!own('name') && r.name !== cellText(shown.n)) put(col.name, text(shown.n));
      if (!own('barcode') && r.barcode !== halfDigits(cellText(shown.b))) put(col.barcode, text(shown.b));
      if (!own('category') && r.category !== cellText(shown.c)) put(col.category, text(shown.c));
      if (!own('price') && r.price !== shown.p) put(col.price, shown.p);
      sides.forEach(function (key, n) {
        var now = ownPriceOf(cur.v, key);
        if (!own(key) && (hasKey(r.side, key) ? r.side[key].price : null) !== now) put(col.price + 1 + n, now === null ? '' : now);
      });
      if (!own('star') && r.star !== shown.s) put(col.star, shown.s);
    }
    var promoNow = shown ? shown.o : '';
    if (shown && !own('promo')) {
      if (r.promo !== cellText(promoNow)) put(col.promo, text(promoNow));
    } else if (r.promo !== '' && !hasKey(inList, r.promo)) {
      put(col.promo, text(promoNow));
    }
    if (shown && (baseKey(r.base) !== baseKey(shown) || ownKey(r.base) !== ownKey(shown))) put(col.base, JSON.stringify(shown));
    if (any) sets.push({ row: r.row, cells: cells });
  });

  var rest = [];
  catalog.list().forEach(function (one) {
    if (!hasKey(onSheet, one.v.id)) rest.push(one.v);
  });
  rest.sort(byCategoryName);
  var adds = rest.map(function (p) { return safeLine(productCells(p, names, sides)); });

  var same = listed.length === list.length && list.every(function (name, n) { return name === listed[n]; });
  return { names: same ? null : list, sets: sets, adds: adds, after: after, drops: drops };
}

// 裝置送來的資料裡有沒有商品或優惠（有的話，「商品」分頁要跟上）。
function touchesProducts(docs) {
  return Array.isArray(docs) && docs.some(function (doc) { 
    return !!doc && (doc.k === 'product' || doc.k === 'promo' || (doc.k === 'setting' && String(doc.i).indexOf(VENDOR_KEY) === 0));
  });
}

// 第 1 列從第 col 欄起往右 count 格，寫成試算表的寫法：K1、K1:M1。
function headRangeA1(col, count) {
  var letters = function (n) {
    var out = '';
    for (var v = n; v > 0; v = Math.floor((v - 1) / 26)) out = String.fromCharCode(65 + ((v - 1) % 26)) + out;
    return out;
  };
  return count === 1 ? letters(col) + '1' : letters(col) + '1:' + letters(col + count - 1) + '1';
}

// ---------- 問題紀錄：線上出錯時寫給擁有人看的字（不依賴 Google 的服務）----------
//
// 裝置同步是在 Google 那邊執行的；出錯時寫進「執行紀錄」的字，一般的專案在「執行項目」裡看不到
// （那一列的「Cloud 記錄檔」是灰的）。所以另外寫一份在試算表的「問題紀錄」分頁，擁有人打開試算表就看得到。

var PROBLEM_TEXT = 500;        // 原因最多寫這麼多字
var PROBLEM_FRAMES = 5;        // 出錯的位置最多寫幾層
var PROBLEM_HIDDEN = '〔已遮住〕';

// 出錯的原因 → 寫進格子的一行字：訊息＋在程式的哪裡（函式:行號，從最裡面往外）。
// （這裡只管字的內容；寫進格子之前還要過 safeSummary，免得 = 開頭的字被當成公式，見 noteProblem_。）
// hide：不能寫出來的字（連結碼、裝置密碼）；訊息裡如果有，整段換掉。太短的（不到 6 個字）不算，免得一般的字也被換掉。
// 先遮再截斷：被截一半的連結碼才不會漏出去。
function problemText(err, hide) {
  var text;
  if (err && typeof err === 'object' && err.message !== undefined) {
    text = String(err.name || 'Error') + ': ' + String(err.message);
    var frames = [];
    var lines = typeof err.stack === 'string' ? err.stack.split('\n') : [];
    for (var n = 0; n < lines.length && frames.length < PROBLEM_FRAMES; n++) {
      var m = /^\s*at\s+(?:async\s+|new\s+)?([^\s(]+)\s+\(.*:(\d+):\d+\)\s*$/.exec(lines[n]);
      if (m) frames.push(m[1] + ':' + m[2]);
    }
    if (frames.length > 0) text += '（' + frames.join(' ← ') + '）';
  } else {
    text = String(err);
  }
  text = text.replace(/\s*[\r\n]+\s*/g, ' ');
  (hide || []).forEach(function (one) {
    if (typeof one === 'string' && one.length >= 6) text = text.split(one).join(PROBLEM_HIDDEN);
  });
  if (text.length > PROBLEM_TEXT) text = text.slice(0, PROBLEM_TEXT - 1) + '…';
  return text;
}

// 「商品」分頁自動跟上的結果，寫給人看：只寫有變的。
function followWords(done) {
  var parts = [];
  if (done && done.sets > 0) parts.push('改 ' + done.sets + ' 列');
  if (done && done.adds > 0) parts.push('加 ' + done.adds + ' 列');
  if (done && done.drops > 0) parts.push('拿掉 ' + done.drops + ' 列');
  if (done && done.cols) parts.push('欄位有更新');
  if (done && done.list) parts.push('優惠名單有更新');
  return parts.length > 0 ? parts.join('、') : '沒有要改的';
}

// 「品名」那一格的提示，最後一行如果是「上次自動跟上：…」，把那一行找出來（重畫分頁時要留著）。沒有就回空字串。
var FOLLOW_LINE = '上次自動跟上：';
function followLineOf(note) {
  var lines = String(note === undefined || note === null ? '' : note).split('\n');
  var last = lines[lines.length - 1];
  return last.indexOf(FOLLOW_LINE) === 0 ? last : '';
}

// ---------- 以下只在 Google Apps Script 裡執行 ----------

// 分頁的列數不夠就先往下加。新分頁只有 1000 列，直接寫到格子外面會出錯。
function ensureRows_(sheet, lastRowNeeded) {
  var max = sheet.getMaxRows();
  if (lastRowNeeded > max) sheet.insertRowsAfter(max, Math.max(lastRowNeeded - max, 1000));
}

// 裝置分頁的某一欄在第幾欄（key 是 COL 的名稱）。有「權限」欄的，代號以後都往右一格。
function colOf_(app, key) {
  return app.roles && COL[key] >= ROLE_COL ? COL[key] + 1 : COL[key];
}

// 裝置分頁的標題列。
function deviceHead_(app) {
  var head = DEVICE_HEAD_2.slice();
  if (app.roles) head.splice(ROLE_COL - 1, 0, ROLE_HEAD);
  return head;
}

// 權限那一欄：只能從「管理」「收銀」選。
function roleMenu_(sheet, from, count) {
  sheet.getRange(from, ROLE_COL, count, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList([ROLE_ADMIN, ROLE_CASHIER], true).setAllowInvalid(false).build());
}

// 1.10 以前的裝置分頁沒有「權限」欄：插在裝置名稱右邊。已經核准的填「管理」（和以前一樣什麼都能做），其他的填「收銀」。
// 標題最後才寫：做到一半斷掉的話，下一次看到那一格還是空的，就接著做完。
function addRoleCol_(sheet) {
  var two = sheet.getRange(1, ROLE_COL, 1, 2).getValues()[0];
  if (String(two[0]) === ROLE_HEAD) return;
  if (String(two[0]) === DEVICE_HEAD_2[ROLE_COL - 1]) sheet.insertColumnsAfter(ROLE_COL - 1, 1);
  else if (String(two[0]) !== '' || String(two[1]) !== DEVICE_HEAD_2[ROLE_COL - 1]) throw new Error('裝置分頁的欄位被移動過，找不到放「權限」的地方');
  var count = sheet.getLastRow() - 1;
  if (count > 0) {
    var oks = sheet.getRange(2, COL.ok, count, 1).getValues();
    sheet.getRange(2, ROLE_COL, count, 1).setNumberFormat('@').setValues(oks.map(function (r) {
      return [r[0] === true || String(r[0]).toUpperCase() === 'TRUE' ? ROLE_ADMIN : ROLE_CASHIER];
    }));
    roleMenu_(sheet, 2, count);
  }
  sheet.setColumnWidth(ROLE_COL, 70);
  sheet.getRange(1, ROLE_COL).setValue(ROLE_HEAD);
}

// 一列要寫進「核准」以外各欄的字（照 deviceHead_ 的順序，從第 2 欄起）。
function deviceCells_(row, app) {
  var cells = [row.check, row.name, row.code, row.askedAt, row.okAt, row.seenOn, row.no, row.id, row.hash, row.askedMs];
  if (app.roles) cells.splice(ROLE_COL - 2, 0, row.role);
  return cells.map(function (v) {
    return v === undefined || v === null ? '' : String(v);
  });
}

// 這套 App 的裝置分頁。沒有就建立；有 1.3 以前的舊分頁就把裡面的列照抄過來（沒打勾，等各台自己來認領），
// 然後把舊分頁隱藏起來（不刪）。重複呼叫不會重做。
function deviceSheet_(book, app, name) {
  var sheet = book.getSheetByName(app.devices2);
  if (sheet) {
    if (app.roles) addRoleCol_(sheet);
    return sheet;
  }
  var head = deviceHead_(app);
  var width = head.length;
  var free = FREE_COLS + (app.roles ? 1 : 0);
  sheet = book.insertSheet(app.devices2);
  sheet.getRange(1, 1, 1, width).setValues([head]);
  sheet.setFrozenRows(1);
  // 「核准」是核取方塊，其餘都當純文字（免得像數字或日期的字被自動轉掉）。
  sheet.getRange(1, 2, sheet.getMaxRows(), width - 1).setNumberFormat('@');
  // 擁有人會動的幾欄不加提醒（打勾、改名稱、選權限時才不會每次跳視窗）；其餘的欄位改之前先提醒。
  sheet.getRange(1, free + 1, sheet.getMaxRows(), width - free).protect()
    .setDescription('POS 多台共用的裝置清單：這幾欄是程式在用的，請不要手動修改').setWarningOnly(true);
  sheet.setColumnWidth(COL.ok, 60);
  sheet.setColumnWidth(COL.check, 80);
  sheet.setColumnWidth(COL.name, 170);
  sheet.setColumnWidth(colOf_(app, 'code'), 60);
  if (app.roles) sheet.setColumnWidth(ROLE_COL, 70);

  var top = 0;
  var old = book.getSheetByName(app.devices);
  if (old) {
    var count = old.getLastRow() - 1;
    if (count > 0) {
      var rows = old.getRange(2, 1, count, 4).getValues().map(function (r) {
        var no = Number(r[0]);
        if (no > top) top = no;
        return deviceCells_({ check: '', name: '', code: String(r[1]), askedAt: String(r[3]), okAt: '', seenOn: '', no: String(r[0]), id: String(r[2]), hash: '', askedMs: '', role: ROLE_ADMIN }, app);
      });
      ensureRows_(sheet, count + 1);
      sheet.getRange(2, 2, count, width - 1).setNumberFormat('@').setValues(rows);
      sheet.getRange(2, 1, count, 1).insertCheckboxes().setValue(false);
      if (app.roles) roleMenu_(sheet, 2, count);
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
  var width = deviceHead_(app).length;
  var at_ = {};           // 各欄在第幾欄
  Object.keys(COL).forEach(function (key) { at_[key] = colOf_(app, key); });
  if (app.roles) at_.role = ROLE_COL;
  var epochSeen = null;   // 這一次請求已經讀到的「世代」（還沒讀是 null）

  // 這一台在第幾列（標題是第 1 列）；找不到回 0。用識別碼找，不靠位置，所以擁有人可以排序、刪列。
  function rowOf(id) {
    var count = dev.getLastRow() - 1;
    if (count < 1) return 0;
    var ids = dev.getRange(2, at_.id, count, 1).getValues();
    for (var n = 0; n < ids.length; n++) {
      if (String(ids[n][0]) === id) return n + 2;
    }
    return 0;
  }

  return {
    invite: props.getProperty('KEY'),
    kinds: app.kinds,
    roles: app.roles === true,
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
    // 同一次請求會問好幾次「世代」：只讀一次屬性（Google 對屬性的讀寫有每日上限）。封存換過 log 之後才重讀。
    epoch: function () {
      if (epochSeen === null) epochSeen = propNumber_(props, 'EPOCH_' + name);
      return epochSeen;
    },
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
      epochSeen = null;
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
    // 寫進 log「時間」欄的（資料送到這裡的時間）：一樣照試算表的時區，寫到秒。這一欄是給人看的，程式不會讀回來用。
    logTime: function (ms) { return Utilities.formatDate(new Date(ms), zone, LOG_TIME); },
    day: function (ms) { return Utilities.formatDate(new Date(ms), zone, 'yyyy-MM-dd'); },
    devices: function () {
      var count = dev.getLastRow() - 1;
      if (count < 1) return [];
      var out = [];
      dev.getRange(2, 1, count, width).getValues().forEach(function (r) {
        var id = String(r[at_.id - 1]);
        if (id === '') return;   // 沒有識別碼的列不是裝置（例如手動多勾出來的空白列）
        var no = String(r[at_.no - 1]);
        var ms = String(r[at_.askedMs - 1]);
        out.push({
          ok: r[at_.ok - 1] === true || String(r[at_.ok - 1]).toUpperCase() === 'TRUE',
          check: String(r[at_.check - 1]), name: String(r[at_.name - 1]), code: String(r[at_.code - 1]),
          askedAt: String(r[at_.askedAt - 1]), okAt: String(r[at_.okAt - 1]), seenOn: String(r[at_.seenOn - 1]),
          no: no === '' ? '' : Number(no), id: id, hash: String(r[at_.hash - 1]), askedMs: ms === '' ? '' : Number(ms),
          role: app.roles ? String(r[at_.role - 1]) : ''
        });
      });
      return out;
    },
    addDevice: function (row) {
      var at = dev.getLastRow() + 1;
      ensureRows_(dev, at);
      dev.getRange(at, 2, 1, width - 1).setNumberFormat('@').setValues([deviceCells_(row, app)]);
      dev.getRange(at, at_.ok).insertCheckboxes().setValue(row.ok === true);
      if (app.roles) roleMenu_(dev, at, 1);
    },
    setDevice: function (id, patch) {
      var at = rowOf(id);
      if (!at) throw new Error('裝置分頁沒有這一列');
      for (var key in patch) {
        if (!Object.prototype.hasOwnProperty.call(patch, key) || !at_[key]) continue;
        if (key === 'ok') dev.getRange(at, at_.ok).setValue(patch.ok === true);
        else dev.getRange(at, at_[key]).setNumberFormat('@').setValue(String(patch[key]));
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
        dev.getRange(2, at_.no, count, 1).getValues().forEach(function (r) {
          var n = Number(r[0]);
          if (n > top) top = n;
        });
      }
      return top;
    },
    setTopNo: function (n) { props.setProperty('TOP_' + name, String(n)); },
    // 號碼牌的記錄：存在指令碼屬性，每個裝置一筆（規則在上面「號碼牌」那一段）。
    // 存的是打亂後的樣子與時間，沒有號碼牌本身；不放在試算表上，所以「裝置」分頁的欄位不用改。
    ticketOf: function (id) {
      var raw = props.getProperty(TICKET_KEY + name + '_' + id);
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch (err) {
        return null;
      }
    },
    setTicket: function (id, record) {
      if (record) props.setProperty(TICKET_KEY + name + '_' + id, JSON.stringify(record));
      else props.deleteProperty(TICKET_KEY + name + '_' + id);
    },
    newTicket: function () { return Utilities.getUuid().replace(/-/g, ''); },
    // 發現同一個身分有兩支手機在用（勾已經拿掉了）：在那一列「核准」的格子寫提示，並記進「問題紀錄」。
    // 這兩件事做不成也不能影響回給手機的內容。
    dupFound: function (row) {
      try {
        var at = rowOf(row.id);
        if (at) dev.getRange(at, at_.ok).setNote(dupNoteOf(row, Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd HH:mm')));
      } catch (err) {
        console.error('裝置重複使用的提示寫不進去：' + (err && err.stack ? err.stack : String(err)));
      }
      noteProblem_(name, '裝置重複使用', dupProblemOf(row, app.devices2), []);
    },
    // 擁有人把勾打回去、手機重新拿到號碼牌之後：把那一格的提示清掉。
    dupCleared: function (row) {
      try {
        var at = rowOf(row.id);
        if (at) dev.getRange(at, at_.ok).clearNote();
      } catch (err) {
        console.error('裝置重複使用的提示清不掉：' + (err && err.stack ? err.stack : String(err)));
      }
    },
    note: function (where, text) { noteProblem_(name, where, text, []); }
  };
}

function answer_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// 裝置同步時呼叫的入口。
function doPost(e) {
  var started = Date.now();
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
    var env = sheetEnv_(APPS[name], name);
    var answer = handleRequest(req, env);
    // 回給裝置的內容到這裡已經算好了；下面這一步做不做得成都不影響它。
    followAfter_(APPS[name], name, req, answer, env, started);
    return answer_(answer);
  } catch (err) {
    // 原因寫進執行紀錄，也記到試算表的「問題紀錄」分頁（執行紀錄在一般的專案看不到）。查問題用，不寫請求的內容。
    console.error('同步請求處理失敗：' + (err && err.stack ? err.stack : String(err)));
    noteProblem_(name, '同步', err, [req.invite, req.key, req.device && req.device.secret, req.device && req.device.t]);
    return answer_(refuse('server'));
  } finally {
    lock.releaseLock();
  }
}

// ---------- 問題紀錄：寫進試算表（規則在上面「問題紀錄：線上出錯時寫給擁有人看的字」）----------

var PROBLEM_SHEET = '問題紀錄';
var PROBLEM_HEAD = ['時間', '哪一套', '哪裡出問題', '原因', '次數', '最近一次'];
var PROBLEM_KEEP = 200;        // 最多留最近這麼多列，舊的先刪

// 記一筆問題。name：哪一套 App（'pos'、'stock'）；where：哪裡出問題；err：丟出來的錯誤；hide：不能寫出來的字。
// 平常沒有這個分頁，第一次出問題才建立（放在最後面）。同樣的問題連續發生只記一列：次數加一、「最近一次」更新。
// 這裡做不成（例如試算表滿了）就算了，只寫執行紀錄；絕對不能影響回給裝置的內容，所以整段包起來。
function noteProblem_(name, where, err, hide) {
  try {
    var book = SpreadsheetApp.getActiveSpreadsheet();
    var now = Utilities.formatDate(new Date(), book.getSpreadsheetTimeZone(), LOG_TIME);
    var label = safeSummary(Object.prototype.hasOwnProperty.call(APPS, name) ? APPS[name].name : String(name));
    where = safeSummary(String(where));
    // 連結碼也遮住（裝置送來的那一份之外，這裡自己存的那一份）。讀不到就算了：出問題的可能正是指令碼屬性，還是要記得下來。
    var secrets = (hide || []).slice();
    try {
      secrets.push(PropertiesService.getScriptProperties().getProperty('KEY'));
    } catch (unread) {
      secrets.push(null);
    }
    // 開頭是 =、+、-、@ 的字，前面補一個空白：試算表會把 = 開頭的字當成公式，設成純文字格式也擋不住
    // （2026-12-31 在真的 Google 上演練時看到的）。log 的摘要、商品表的格子用的是同一個做法。
    var text = safeSummary(problemText(err, secrets));
    var width = PROBLEM_HEAD.length;
    var sheet = book.getSheetByName(PROBLEM_SHEET);
    if (!sheet) {
      sheet = book.insertSheet(PROBLEM_SHEET, book.getNumSheets());
      trimColumns_(sheet, width);
      sheet.getRange(1, 1, sheet.getMaxRows(), width).setNumberFormat('@');
      sheet.getRange(1, 1, 1, width).setValues([PROBLEM_HEAD]);
      sheet.setFrozenRows(1);
      sheet.setColumnWidth(1, 150);
      sheet.setColumnWidth(2, 100);
      sheet.setColumnWidth(3, 140);
      sheet.setColumnWidth(4, 620);
      sheet.setColumnWidth(5, 50);
      sheet.setColumnWidth(6, 150);
      sheet.getRange(1, 4, sheet.getMaxRows(), 1).setWrap(true);
    } else if (sheet.getLastRow() === 0) {
      // 被整頁清空了（連標題列）：當成要重新開始記，把標題列補回去。
      ensureRows_(sheet, 2);
      sheet.getRange(1, 1, 1, width).setNumberFormat('@').setValues([PROBLEM_HEAD]);
    } else {
      var head = sheet.getRange(1, 1, 1, width).getValues()[0];
      for (var c = 0; c < width; c++) {
        if (String(head[c]) !== PROBLEM_HEAD[c]) {
          console.error('「問題紀錄」分頁不是這支小程式建立的樣子，這一次的問題沒有寫進去');
          return;
        }
      }
    }
    var last = sheet.getLastRow();
    if (last >= 2) {
      var prev = sheet.getRange(last, 1, 1, width).getValues()[0];
      if (String(prev[1]) === label && String(prev[2]) === where && String(prev[3]) === text) {
        sheet.getRange(last, 5, 1, 2).setNumberFormat('@').setValues([[String((Number(prev[4]) || 1) + 1), now]]);
        return;
      }
    }
    ensureRows_(sheet, last + 1);
    sheet.getRange(last + 1, 1, 1, width).setNumberFormat('@').setValues([[now, label, where, text, '1', now]]);
    if (last > PROBLEM_KEEP) sheet.deleteRows(2, last - PROBLEM_KEEP);
  } catch (again) {
    console.error('問題紀錄寫不進去：' + (again && again.stack ? again.stack : String(again)));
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
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('POS 共用')
    .addItem('顯示連結碼', 'showLink')
    .addItem('裝置清單（核准新裝置）', 'showDevices')
    .addItem('更換部署網址', 'changeUrl')
    .addItem('換一組連結碼', 'resetKey')
    .addSubMenu(ui.createMenu('商品表')
      .addItem('重新整理（各台改的帶回來）', 'productsRefresh')
      .addItem('把修改送到各台', 'productsSend')
      .addItem('新增公司', 'productsAddVendor'))
    .addSubMenu(ui.createMenu('封存舊交易')
      .addItem('先試算（不會動到資料）', 'archiveTry')
      .addItem('開始封存', 'archiveGo'))
    .addToUi();
}

// ---------- 封存舊交易：選單的兩個動作 ----------
//
// 只用試算表內建的詢問視窗，整個動作由選單直接在小程式這一邊執行（和「更換部署網址」一樣）。
// 不用自己做的視窗：那種視窗裡的按鈕要回頭呼叫小程式（google.script.run），擁有人的瀏覽器同時登入好幾個
// Google 帳號時，Google 會把那一次呼叫算在另一個帳號頭上而拒絕（PERMISSION_DENIED；在真的試算表上遇過）。
// 副本也要擁有人自己用 Google 的「檔案 → 建立副本」做——小程式只能動這一份試算表，
// 沒有權限替你複製（試過，Google 會拒絕），也不打算多要權限。

// 詢問視窗開著的時間，可能算在「一次執行最多跑幾分鐘」裡面。等超過這麼久就不往下做，把時間留給封存本身。
var ASK_LIMIT_MS = 2 * 60 * 1000;

// 算出界線：今天往前推 months 個月的那一天，凌晨零點的前一毫秒（照試算表的時區）。
function archiveFloor_(book, nowMs, months) {
  var zone = book.getSpreadsheetTimeZone();
  var today = Utilities.formatDate(new Date(nowMs), zone, 'yyyy-MM-dd');
  var day = monthsBefore(today, months);
  return Utilities.parseDate(day + ' 00:00:00', zone, 'yyyy-MM-dd HH:mm:ss').getTime() - 1;
}

// 封存（dry 是 true 的話只試算：新的 log 照樣寫進暫存分頁，但最後不交換，把暫存分頁刪掉）。
// 沒有交易可以移出的話什麼都不動（見 runArchive 的 skipEmpty），回傳的統計裡 salesMoved 是 0。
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
      result = runArchive(env, archiveFloor_(book, env.now(), keep), 0, true);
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

// 錯誤訊息最後面的句號先拿掉（後面還要接一句話）。
function plainMessage_(err) {
  return String(err && err.message ? err.message : err).replace(/[。.\s]+$/, '');
}

// 兩個動作共用。試算：問要保留幾個月 → 執行 → 跳出結果。
// 真的封存：先問副本做好了沒 → 問要保留幾個月 → 執行 → 跳出結果。月數放在最後、而且一定要自己填：
// 內建視窗的「確定」和「是」在同一個位置，最後一步如果只是按鍵，連按兩下滑鼠就會開始這個不能復原的動作。
function archiveAsk_(dry) {
  var ui = SpreadsheetApp.getUi();
  var title = dry ? '封存舊交易：先試算' : '封存舊交易：開始封存';
  var log = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(APPS.pos.log);
  if (!log) {
    ui.alert('還沒執行 setup。請到「擴充功能 → Apps Script」執行 setup。');
    return;
  }
  var started = Date.now();
  var intro = 'log 目前有 ' + withCommas(Math.max(0, log.getLastRow() - 1))
    + ' 列。封存會把很久以前的交易移出這一份試算表；商品、庫存、優惠、設定都不動，各台下次同步會自動跟上。';
  if (!dry) {
    var sure = ui.alert(title, intro
      + '\n\n移出的交易之後只在副本裡（原本就有它們的裝置上也還在），所以要先留一份副本：選單「檔案 → 建立副本」。那一份副本就是封存檔，之後不要刪。'
      + '\n\n副本已經做好了嗎？還沒做好請按「否」，做好副本再來一次。按「是」之後會再問要保留幾個月。', ui.ButtonSet.YES_NO);
    if (sure !== ui.Button.YES) return;
  }
  var reply = ui.prompt(title, dry
    ? intro + '\n\n要保留最近幾個月的交易？請填 1 到 ' + KEEP_MONTHS_MAX + ' 的整數；不填直接按「確定」就是 ' + KEEP_MONTHS + '。'
      + '\n\n試算只會告訴你會移出幾筆，不會動到資料。'
    : '要保留最近幾個月的交易？請填 1 到 ' + KEEP_MONTHS_MAX + ' 的整數，例如 ' + KEEP_MONTHS + '。'
      + '\n\n填好按「確定」就開始封存，這個動作不能復原。', ui.ButtonSet.OK_CANCEL);
  if (reply.getSelectedButton() !== ui.Button.OK) return;
  var typed = String(reply.getResponseText()).replace(/^\s+|\s+$/g, '');
  if (typed === '' && !dry) {
    ui.alert(title, '沒有填要保留幾個月。這一次沒有執行，資料沒有動。', ui.ButtonSet.OK);
    return;
  }
  var months = typed === '' ? KEEP_MONTHS : keepMonthsOf(typed);
  if (!months) {
    ui.alert(title, '「' + typed + '」不是 1 到 ' + KEEP_MONTHS_MAX + ' 的整數。這一次沒有執行，資料沒有動。', ui.ButtonSet.OK);
    return;
  }
  if (Date.now() - started > ASK_LIMIT_MS) {
    ui.alert(title, '等得比較久，為了保險這一次先不做。資料沒有動，請從選單再按一次。', ui.ButtonSet.OK);
    return;
  }
  var result;
  try {
    result = archive_(months, dry);
  } catch (err) {
    // 原因也寫進執行紀錄（擁有人在 Apps Script 的「執行項目」看得到），查問題用。
    console.error('封存沒有完成：' + (err && err.stack ? err.stack : String(err)));
    ui.alert(title, '沒有完成：' + plainMessage_(err)
      + (dry ? '。資料沒有動。' : '。資料不會因此壞掉：不是完全沒動，就是下一次裝置同步時自動接著做完。可以再試一次。'), ui.ButtonSet.OK);
    return;
  }
  ui.alert(title, archiveText(result), ui.ButtonSet.OK);
}

// 選單「封存舊交易」底下的兩個動作。
function archiveTry() { archiveAsk_(true); }
function archiveGo() { archiveAsk_(false); }

// ---------- 商品表：「商品」分頁與選單的兩個動作 ----------
//
// 規則在上面「商品表的規則」；這裡是它在試算表上的樣子與兩個動作。和封存一樣，只用選單直接執行與內建的詢問視窗。
// 分頁的樣子（沒有公司時）：A～G 是擁有人看和改的（品名、條碼、分類、牌價、常用、優惠、刪除）；H 編號與 I 原本的內容隱藏；
// 優惠的下拉選單要有一份名單當來源，放在第 1 列從 K 欄往右（隱藏）——第 1 列是凍結的標題，排序整張工作表時不會被打亂。
// 有公司時，每家公司的專案價各一欄插在「牌價」右邊，後面的欄往右移（見 colsOf）。
// 這一頁不加「編輯前先提醒」：它本來就是給人改的，整列搬動、排序都會碰到隱藏欄，每次都跳警告只會讓人習慣按掉；
// 隱藏欄有沒有被動過，送出的時候會檢查。

var SPARE_ROWS = 50;                        // 商品下面留幾列空白的給新商品（有勾選格與下拉選單）
var PROMO_COL = PRODUCT_HEAD.length + 1;    // 優惠名單從第 1 列的這一欄開始往右放（沒有公司的時候）
var NO_SETUP = '還沒執行 setup。請到「擴充功能 → Apps Script」執行 setup。';
var PRODUCT_NOT_OURS = '已經有一個叫「商品」的分頁，但第一列和這裡建立的不一樣（可能是你自己的分頁，或是欄位被移動、刪除過）。'
  + '請把那個分頁改成別的名字，再按一次「商品表 → 重新整理」，就會建立新的。';
var PRODUCT_NOTE = '在這一頁改商品：改完要從選單按「POS 共用 → 商品表 → 把修改送到各台」才會生效。'
  + '\n新商品：直接打在下面空白的列。'
  + '\n刪商品：在那一列的「刪除」打勾，送出之後那一列就會從表上消失。只把列刪掉、沒有打勾，不算刪商品：各台都還有它，之後會再回到表上。'
  + '\n各台在 App 裡改的商品，這一頁會自己跟上；你還沒送出的格子會留著。'
  + '\n要換順序請整列一起搬（拖曳最左邊的列號），或用「資料 → 排序工作表」。'
  + '\n專案價：「牌價」右邊每家公司一欄，留空就照牌價。要多一家公司，按「POS 共用 → 商品表 → 新增公司」，或在 App 裡新增。'
  + '\n庫存、優惠的內容、公司改名和刪除在 App 裡管。';

// 寫進文字格子之前：開頭是試算表可能當成公式的字，就補一個空白（讀回來時 cellText 會把它去掉，所以不算修改）。
function safeCell(text) {
  return safeSummary(String(text));
}

// 這個分頁可不可以用：完全空白，或第一列就是這裡建立時寫的標題（以前寫的也算）。
function productSheetOk_(sheet) {
  return sheet.getLastRow() === 0 || readTitles_(sheet) !== null;
}

// 第 1 列寫了什麼（vendors 也見 readTitles）；不是這裡建立的、或整張空白，回 null。
function readTitles_(sheet, vendors) {
  return sheet.getLastRow() === 0 ? null : readTitles(sheet.getRange(1, 1, 1, sheet.getMaxColumns()).getValues()[0], vendors);
}

// 讀整張表：{ head 第 1 列（見 readTitles）, raw 第 2 列起每一列的儲存格, rows 整理過的樣子（見 readProductRow） }。
function readProductSheet_(sheet, vendors) {
  var head = readTitles_(sheet, vendors);
  var last = sheet.getLastRow();
  var raw = !head || last < 2 ? [] : sheet.getRange(2, 1, last - 1, colsOf(head.keys.length).base).getValues();
  return { head: head, raw: raw, rows: raw.map(function (cells, n) { return readProductRow(cells, n + 2, head.keys); }) };
}

function readProductRows_(sheet) {
  return readProductSheet_(sheet).rows;
}

// 送出之前讀表上的列。公司欄的標題認不得的話不送，免得價錢算到別家公司。
function rowsToSend_(sheet, catalog) {
  if (!sheet || !productSheetOk_(sheet)) throw new Error('「商品」分頁不見了，或第一列被改過');
  var now = readProductSheet_(sheet, catalog.vendors());
  var odd = now.head ? oddTitle(now.head, now.rows) : '';
  if (odd !== '') throw new Error(odd + '。' + oddHelp(now.head));
  return now.rows;
}

// 公司欄跟著公司增減：拿掉不要的（公司刪掉了、多出來的空白欄），缺的在公司欄的最右邊插入空白的。後面的欄——連同勾選格、
// 下拉選單、格式、隱藏——由試算表自己往左右移。keys：表上現在每一個公司欄是哪家；vendors：要變成的樣子（見 arrangeVendors）。
// 這裡只動欄，標題和價錢由後面寫；中途出錯時，多出來的空白欄沒有標題也沒有內容，讀的時候不算數，下一次會拿掉。
function fitVendorCols_(sheet, keys, vendors) {
  var wanted = keysOfVendors(vendors);
  var kept = 0;
  for (var n = keys.length - 1; n >= 0; n--) {
    if (wanted.indexOf(keys[n]) < 0) sheet.deleteColumns(PCOL.price + 1 + n, 1);
    else kept += 1;
  }
  var more = vendors.length - kept;
  if (more === 0) return;
  var first = PCOL.price + 1 + kept;
  sheet.insertColumnsAfter(first - 1, more);
  sheet.showColumns(first, more);
  for (var k = kept; k < vendors.length; k++) sheet.setColumnWidth(PCOL.price + 1 + k, sideWidth(vendors[k].name));
  sideFormat_(sheet, 1, sheet.getMaxRows(), first, more);
}

// 公司欄的格式：標題是文字（公司的名稱像數字或日期也照原樣），下面是數字。from：從第幾列開始設、設幾列。
function sideFormat_(sheet, from, count, first, cols) {
  if (cols === 0) return;
  sheet.getRange(from, first, count, cols).setNumberFormat('#,##0');
  if (from === 1) sheet.getRange(1, first, 1, cols).setNumberFormat('@');
}

// 公司欄的欄寬：名稱長的寬一點，標題才看得完。
function sideWidth(name) {
  return Math.min(200, Math.max(90, 24 + name.length * 14));
}

// 把商品畫到分頁上（整頁重畫）。products：照要畫的順序排好的商品；catalog：現在的商品與優惠。
function drawProducts_(sheet, products, catalog) {
  var names = catalog.promoList();
  var promoNames = catalog.promoNames();
  var count = products.length;
  var filled = count + SPARE_ROWS;          // 有勾選格與下拉選單的列數
  var head = readTitles_(sheet, catalog.vendors());      // 還沒畫過是 null
  var vendors = arrangeVendors(head ? head.keys : [], catalog.vendors());
  var keys = keysOfVendors(vendors);
  var col = colsOf(keys.length);
  var list = col.promos + 1;                // 優惠名單從這一欄開始
  var width = col.promos + Math.max(names.length, 1);
  // 要寫的內容先全部準備好，再開始動分頁。
  var rows = products.map(function (p) { return safeLine(productCells(p, promoNames, keys)); });
  var titles = titlesOf(vendors).map(safeCell);

  // 欄數剛好夠用：公司欄先對好；最右邊不夠就加，多的（新分頁預設的、或以前優惠比較多時留下的）刪掉。
  if (head) fitVendorCols_(sheet, head.keys, vendors);
  var cols = sheet.getMaxColumns();
  if (cols < width) sheet.insertColumnsAfter(cols, width - cols);
  else trimColumns_(sheet, width);
  ensureRows_(sheet, 1 + filled);
  var maxRows = sheet.getMaxRows();

  // 舊的內容、勾選格、下拉選單全部清掉再重畫（商品變少時，下面才不會留著舊的列）。
  var body = sheet.getRange(2, 1, maxRows - 1, width);
  body.clearDataValidations();
  body.clearContent();

  // 文字欄設成純文字（條碼才不會被當成數字、開頭的 0 才不會不見）；牌價、專案價是數字；勾選格那兩欄不設。
  sheet.getRange(1, col.name, maxRows, 3).setNumberFormat('@');
  sheet.getRange(1, col.promo, maxRows, 1).setNumberFormat('@');
  sheet.getRange(1, col.id, maxRows, width - col.id + 1).setNumberFormat('@');
  sheet.getRange(2, col.price, maxRows - 1, 1).setNumberFormat('#,##0');
  sideFormat_(sheet, 1, maxRows, col.price + 1, keys.length);

  sheet.getRange(1, 1, 1, titles.length).setValues([titles]);
  sheet.getRange(1, list, 1, width - col.promos).clearContent();
  if (names.length > 0) sheet.getRange(1, list, 1, names.length).setValues([names.map(safeCell)]);

  // 勾選格要先插入再填值（插入的時候，那一格會被設成沒打勾）。
  sheet.getRange(2, col.star, filled, 1).insertCheckboxes();
  sheet.getRange(2, col.del, filled, 1).insertCheckboxes();
  if (count > 0) sheet.getRange(2, 1, count, col.base).setValues(rows);

  // 下拉選單最後才加：加了之後，不在名單裡的字寫不進去。
  if (names.length > 0) {
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(sheet.getRange(1, list, 1, names.length), true).setAllowInvalid(false).build();
    sheet.getRange(2, col.promo, filled, 1).setDataValidation(rule);
  }

  sheet.setFrozenRows(1);
  sheet.hideColumns(col.id, width - col.id + 1);
  sheet.setColumnWidth(col.name, 220);
  sheet.setColumnWidth(col.barcode, 150);
  sheet.setColumnWidth(col.category, 110);
  sheet.setColumnWidth(col.price, 80);
  vendors.forEach(function (v, n) { sheet.setColumnWidth(col.price + 1 + n, sideWidth(v.name)); });
  sheet.setColumnWidth(col.star, 50);
  sheet.setColumnWidth(col.promo, 200);
  sheet.setColumnWidth(col.del, 50);
  // 提示：說明之外，「上次自動跟上」那一行留著；沒跟上的提醒拿掉（這一頁現在是最新的了），標籤變回原來的顏色。
  var kept = followLineOf(sheet.getRange(1, 1).getNote());
  sheet.getRange(1, 1).setNote(PRODUCT_NOTE + (kept ? '\n\n' + kept : ''));
  if (isFollowRed_(sheet)) sheet.setTabColor(null);
}

// 新商品的編號：g 加 19 個十六進位的字（App 自己產生的編號不會長這樣，不會撞在一起）。
function makeProductId_() {
  return 'g' + Utilities.getUuid().replace(/-/g, '').slice(0, 19);
}

// 整段在小程式的鎖裡做（和裝置同步用同一把），不會和同步搶著讀寫 log。詢問視窗絕對不能開在鎖裡面：
// 視窗開著的時候鎖一直占著，每一台裝置都會同步不了。
function withProductLock_(work) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('有裝置正在同步，請過一分鐘再試一次');
  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}

function logProductError_(err) {
  // 原因也寫進執行紀錄（擁有人在 Apps Script 的「執行項目」看得到），查問題用。
  console.error('商品表沒有完成：' + (err && err.stack ? err.stack : String(err)));
}

// 下面四個是選單動作在鎖裡面做的事。app、name：哪一套 App（選單用的是 POS；演練用的暫時程式會給另一套暫時的分頁）。

// 「重新整理」：把商品分頁畫成各台現在的樣子（沒有這個分頁就建立）。state.touched：開始動分頁了沒有。
function refreshProducts_(book, app, name, state) {
  var env = sheetEnv_(app, name);
  var catalog = readCatalog(env);
  var target = book.getSheetByName(app.products);
  if (target && !productSheetOk_(target)) throw new Error('「商品」分頁的第一列被改過');
  // 表上原本的順序留著；別台新增的接在最後。
  var ids = [];
  if (target) {
    readProductRows_(target).forEach(function (r) { if (r.id !== '') ids.push(r.id); });
  }
  var products = orderProducts(ids, catalog);
  state.touched = true;
  if (!target) target = book.insertSheet(app.products);
  drawProducts_(target, products, catalog);
  return { sheet: target, count: products.length };
}

// 「把修改送到各台」的第一步：只讀不寫，算出這一次會送什麼。
function previewProducts_(book, app, name) {
  var env = sheetEnv_(app, name);
  var catalog = readCatalog(env);
  return planProducts(rowsToSend_(book.getSheetByName(app.products), catalog), catalog, env.now(), makeProductId_);
}

// 第二步：重新讀一次、重新算一次（詢問視窗開著的時候，表和 log 都可能變了），和剛才列出來的（notes）一樣才寫進 log，
// 然後把表畫成送出之後的樣子。state.sent：寫進 log 了沒有。回傳 { errors } 或 { differs: true } 或 { plan }。
function sendProducts_(book, app, name, notes, state) {
  var env = sheetEnv_(app, name);
  var catalog = readCatalog(env);
  var target = book.getSheetByName(app.products);
  var plan = planProducts(rowsToSend_(target, catalog), catalog, env.now(), makeProductId_);
  if (plan.errors.length > 0) return { errors: plan.errors };
  if (JSON.stringify(plan.notes) !== JSON.stringify(notes)) return { differs: true };
  var written = appendDocs(env, plan.docs);
  state.sent = true;
  // 剛寫進去的也算進「現在的商品」，表就畫成送出之後的樣子，不用把 log 再讀一遍。
  written.forEach(catalog.scan);
  drawProducts_(target, orderProducts(plan.order, catalog), catalog);
  return { plan: plan };
}

// 「新增公司」：和在 App 新增一樣寫進 log（各台同步後就會有），再讓「商品」分頁跟上——「牌價」右邊多出它那一欄，
// 擁有人還沒送出的修改留著。state.sent：寫進 log 了沒有。
// 回傳 { exists: true } 已經有同名的；或 { sheet 商品分頁（沒有是 null）, odd 表上還有別的認不得的標題、所以沒跟上的說明 }。
function addVendor_(book, app, name, vendorName, state) {
  var env = sheetEnv_(app, name);
  var vendors = readCatalog(env).vendors();
  if (vendors.some(function (v) { return v.name === vendorName; })) return { exists: true };
  var id = makeProductId_();
  appendDocs(env, [{ k: 'setting', i: VENDOR_KEY + id, a: env.now(), v: { value: { name: vendorName } }, s: '公司 ' + vendorName }]);
  state.sent = true;
  var sheet = book.getSheetByName(app.products);
  if (!sheet) return { sheet: null, odd: '' };
  // 擁有人可能先在表上打好了好幾家新公司：還有沒新增的，就等最後一家新增完再一起跟上。
  var now = readProductSheet_(sheet, vendors.concat([{ id: id, name: vendorName }]));
  var odd = oddTitle(now.head, now.rows);
  if (odd !== '') return { sheet: sheet, odd: odd + '。' + oddHelp(now.head) };
  markFollow_(book, app, env, followProducts_(book, app, env), false, true);
  return { sheet: sheet, odd: '' };
}

// ---------- 商品表：自動跟上各台的修改 ----------
//
// 裝置同步時送來商品或優惠的修改（含刪除）：加進 log 之後，同一次請求、還在鎖裡，
// 就把「商品」分頁改成現在的樣子（規則見 followPlan）。這一步出任何錯都不影響同步。
// 沒做成（出錯，或這一次請求已經等太久）就留一個記號（指令碼屬性 FOLLOW_pos），下一次有裝置「送資料來」時再試
// ——不管送的是什麼，例如一筆交易；連續失敗 FOLLOW_TRIES 次就先放棄。之後有新的商品修改一定會再做，
// 而且每一次都是整張表重新比對，前面沒跟上的會一起補上。
// 沒有送資料來的一般同步（每台每分鐘一次）完全不碰這一段，連記號都不讀：指令碼屬性一天能讀寫的次數有上限
// （Google 給一般帳號的是五萬次），不能花在每分鐘都會來的請求上。
// 「商品」分頁只由選單「重新整理」建立；沒有那個分頁就什麼都不做。

var FOLLOW_TRIES = 3;
var FOLLOW_BUDGET_MS = 8000;     // 這一次請求已經花了這麼久（多半是在等鎖）就留給下一次：裝置等 25 秒沒回應會當成失敗
var FOLLOW_RUNS = 8;             // 要改的列分散成超過這麼多段，就合成一整塊一次寫

function followAfter_(app, name, req, answer, env, started) {
  try {
    if (!app.products || !answer || answer.ok !== true || req.op !== 'sync') return;
    if (!Array.isArray(req.docs) || req.docs.length === 0) return;
    var props = PropertiesService.getScriptProperties();
    var key = 'FOLLOW_' + name;
    // 這一次送來的有商品或優惠：一定要跟上。沒有的話（例如只有交易），看上一次有沒有留下「還沒做成」的記號。
    var fresh = touchesProducts(req.docs);
    var waiting = fresh ? '0' : props.getProperty(key);
    if (waiting === null) return;
    if (Date.now() - started > FOLLOW_BUDGET_MS) {
      if (fresh) props.setProperty(key, '0');
      return;
    }
    var book = SpreadsheetApp.getActiveSpreadsheet();
    try {
      var done = followProducts_(book, app, env);
      props.deleteProperty(key);
      var changed = !!done && (done.sets > 0 || done.adds > 0 || done.drops > 0 || done.list || done.cols === true);
      // 只寫數量，不寫商品的內容。
      if (changed) console.log('商品表自動跟上：' + JSON.stringify(done));
      // 有改到東西、或這一次是把先前沒做成的補起來（或標籤還是紅的）：在分頁上寫「上次自動跟上」，標籤變回原來的顏色。
      if (done) markFollow_(book, app, env, done, false, changed || Number(waiting) > 0);
    } catch (err) {
      var tries = (Number(waiting) || 0) + 1;
      console.error('商品表自動跟上沒有完成（第 ' + tries + ' 次）：' + (err && err.stack ? err.stack : String(err)));
      if (tries >= FOLLOW_TRIES) props.deleteProperty(key);
      else props.setProperty(key, String(tries));
      noteProblem_(name, '商品表自動跟上', err, []);
      markFollow_(book, app, env, null, true, true);
    }
  } catch (err) {
    console.error('商品表自動跟上沒有完成：' + (err && err.stack ? err.stack : String(err)));
    noteProblem_(name, '商品表自動跟上', err, []);
  }
}

// 把自動跟上的結果寫在「商品」分頁上，擁有人打開就看得到：
// 做成了 → 「品名」那一格的提示最後一行寫「上次自動跟上：時間（改了什麼）」，分頁的標籤變回原來的顏色；
// 沒做成 → 標籤變紅，提示最後一行寫提醒（原因在「問題紀錄」分頁）。
// 這一步自己出錯不算「沒跟上」（表已經是對的了），所以包起來，只寫執行紀錄。
// force：一定要寫（有改到東西、出錯、或補做成功）。沒有 force 的時候，只有標籤還是我們設的紅色才寫（表已經是最新的，把提醒拿掉）。
// 擁有人自己把標籤設成別的顏色的話不去動它：只有我們設的那個紅色才會被改回來。
var FOLLOW_RED = '#d93025';
function isFollowRed_(sheet) {
  return String(sheet.getTabColor() || '').toLowerCase() === FOLLOW_RED;
}
function markFollow_(book, app, env, done, bad, force) {
  try {
    var sheet = book.getSheetByName(app.products);
    if (!sheet) return;
    var red = isFollowRed_(sheet);
    if (!force && !red) return;
    var when = env.logTime(env.now());
    var line = bad
      ? '⚠ ' + when + ' 各台的修改沒有帶上來，這一頁可能不是最新的。請按「POS 共用 → 商品表 → 重新整理」；原因記在「' + PROBLEM_SHEET + '」分頁。'
      : FOLLOW_LINE + when + '（' + followWords(done) + '）';
    sheet.getRange(1, 1).setNote(PRODUCT_NOTE + '\n\n' + line);
    if (bad) sheet.setTabColor(FOLLOW_RED);
    else if (red) sheet.setTabColor(null);
  } catch (err) {
    console.error('「商品」分頁的狀態沒有寫上去：' + (err && err.stack ? err.stack : String(err)));
  }
}

// 優惠那一欄（第 col 欄，看第 2 列）現在的下拉選單指到哪裡，寫成 K1、K1:L1 這樣。
// 沒有下拉選單、不是「從範圍選」、或設成可以打名單以外的字：回空字串。
function promoRuleOf_(sheet, col) {
  if (sheet.getMaxRows() < 2) return '';
  var rule = sheet.getRange(2, col).getDataValidation();
  if (!rule || String(rule.getCriteriaType()) !== 'VALUE_IN_RANGE' || rule.getAllowInvalid()) return '';
  var values = rule.getCriteriaValues();
  return values.length > 0 && values[0] && typeof values[0].getA1Notation === 'function' ? values[0].getA1Notation() : '';
}

// 第 col 欄（常用）從第 2 列起，連續幾列有勾選格（畫表時商品和預留的空白列都有）。
function checkboxRows_(sheet, col) {
  var max = sheet.getMaxRows();
  if (max < 2) return 0;
  var rules = sheet.getRange(2, col, max - 1, 1).getDataValidations();
  var n = 0;
  while (n < rules.length && rules[n][0] && String(rules[n][0].getCriteriaType()) === 'CHECKBOX') n += 1;
  return n;
}

// 把「商品」分頁改成各台現在的樣子，擁有人還沒送出的修改留著。env：讀 log 用的（和同步用的是同一個）。
// 沒有這個分頁、或它不是這裡建立的：什麼都不做，回 null。其他時候回傳做了什麼（只有數量）。
// 寫的時候守三件事：
//   · 原本的列不搬位置（擁有人可能正在那一列打字）。要拿掉的列用「刪除列」，下面的列自己往上遞補。
//   · 一列的每一格一次寫進去：品名、價錢和隱藏的編號、原本的內容不會只寫到一半。
//     公司有增減時欄位會移動，所以先把欄對好，再把整張表連同標題一次寫進去。
//   · 優惠那一欄有下拉選單時，名單以外的字寫不進去。所以名單要換的時候先把下拉選單拿掉，寫完再加回去
//     （中途出錯的話，下一次會發現下拉選單不對而重做）。
function followProducts_(book, app, env) {
  var sheet = book.getSheetByName(app.products);
  if (!sheet || !readTitles_(sheet)) return null;
  var catalog = readCatalog(env);
  var now = readProductSheet_(sheet, catalog.vendors());
  var head = now.head;
  var raw = now.raw;
  // 擁有人在公司欄打了認不得的標題（例如直接在表上打了一家還沒新增的公司）：跟上會把那一欄弄丟，所以不動，等他新增或按「重新整理」。
  var odd = oddTitle(head, now.rows);
  if (odd !== '') throw new Error(odd + '，這一次沒有跟上。' + oddHelp(head));
  var names = catalog.promoList();
  var vendors = arrangeVendors(head.keys, catalog.vendors());
  var keys = keysOfVendors(vendors);
  var was = colsOf(head.keys.length);      // 現在各欄是第幾欄
  var col = colsOf(keys.length);           // 跟上之後
  var list = col.promos + 1;               // 優惠名單從這一欄開始
  var width = col.promos + Math.max(names.length, 1);
  var plan = followPlan(now.rows, catalog, head.names, keys);
  var titles = titlesOf(vendors);
  var reshape = JSON.stringify(head.keys) !== JSON.stringify(keys);          // 公司有增減，欄要跟著動
  var retitle = JSON.stringify(head.titles) !== JSON.stringify(titles);      // 標題要換（公司增減、改名，或以前寫的「單價」）
  var relist = plan.names !== null || promoRuleOf_(sheet, was.promo) !== (names.length > 0 ? headRangeA1(was.promos + 1, names.length) : '');
  var done = { sets: plan.sets.length, adds: plan.adds.length, drops: plan.drops.length, list: relist };
  if (retitle) done.cols = true;
  if (!relist && !retitle && done.sets === 0 && done.adds === 0 && done.drops === 0) return done;

  // 一、公司有增減、或優惠名單要換：先拿掉優惠那一欄的下拉選單，再把欄對好、換第 1 列右邊的名單（欄數剛好夠用）。
  if (reshape || relist) {
    sheet.getRange(2, was.promo, sheet.getMaxRows() - 1, 1).clearDataValidations();
    if (reshape) fitVendorCols_(sheet, head.keys, vendors);
    var cols = sheet.getMaxColumns();
    if (cols < width) sheet.insertColumnsAfter(cols, width - cols);
    else trimColumns_(sheet, width);
    sheet.getRange(1, list, 1, width - col.promos).setNumberFormat('@').clearContent();
    if (names.length > 0) sheet.getRange(1, list, 1, names.length).setValues([names.map(safeCell)]);
    sheet.hideColumns(col.id, width - col.id + 1);
  }

  // 二、改格子。沒有要改的格子照讀到的樣子寫回去（文字開頭像公式的補一個空白，免得寫回去變成公式）。
  var from = keys.map(function (key) { return head.keys.indexOf(key); });      // 每一個公司欄原本是第幾個；新的是 -1
  var lineAt = function (row) {        // 第 row 列原本的內容，照跟上之後的欄位排
    var cells = raw[row - 2];
    return cells.slice(0, PCOL.price).concat(from.map(function (n) { return n < 0 ? '' : cells[PCOL.price + n]; }), cells.slice(was.star - 1));
  };
  var patched = {};
  plan.sets.forEach(function (one) {
    var line = lineAt(one.row);
    Object.keys(one.cells).forEach(function (n) { line[Number(n) - 1] = one.cells[n]; });
    patched[one.row] = line;
  });
  var linesOf = function (first, last) {
    var lines = [];
    for (var at = first; at <= last; at++) lines.push(safeLine(hasKey(patched, at) ? patched[at] : lineAt(at)));
    return lines;
  };
  if (reshape) {
    sheet.getRange(1, 1, 1 + raw.length, col.base).setValues([titles.slice(0, col.base).map(safeCell)].concat(linesOf(2, 1 + raw.length)));
  } else {
    if (retitle) {
      sideFormat_(sheet, 1, sheet.getMaxRows(), col.price + 1, keys.length);      // 擁有人自己插的公司欄，格式也要對
      sheet.getRange(1, 1, 1, titles.length).setValues([titles.map(safeCell)]);
    }
    var runs = [];      // 相鄰的列合成一段：{ first 第幾列開始, last 到第幾列 }
    plan.sets.forEach(function (one) {
      var tail = runs[runs.length - 1];
      if (tail && tail.last + 1 === one.row) tail.last = one.row;
      else runs.push({ first: one.row, last: one.row });
    });
    if (runs.length > FOLLOW_RUNS) runs = [{ first: runs[0].first, last: runs[runs.length - 1].last }];
    runs.forEach(function (run) {
      sheet.getRange(run.first, 1, run.last - run.first + 1, col.base).setValues(linesOf(run.first, run.last));
    });
  }

  // 三、勾選格要蓋到「最後一列有內容的列 + 預留的空白列」。不夠的補上：補的時候那幾格會被設成沒打勾，
  // 所以先把原本的值讀起來、補完再寫回去（擁有人可能在預留列以外的地方自己打了東西）。
  var usedTo = plan.after + plan.adds.length;
  var haveTo = 1 + checkboxRows_(sheet, col.star);
  var wantTo = usedTo + SPARE_ROWS;
  var more = wantTo > haveTo ? wantTo - haveTo : 0;
  if (more > 0) {
    ensureRows_(sheet, wantTo);
    [col.star, col.del].forEach(function (one) {
      var range = sheet.getRange(haveTo + 1, one, more, 1);
      var ticks = range.getValues().map(function (line) { return [isTicked(line[0])]; });
      range.insertCheckboxes();
      if (ticks.some(function (line) { return line[0]; })) range.setValues(ticks);
    });
    sheet.getRange(haveTo + 1, col.name, more, 3).setNumberFormat('@');
    sheet.getRange(haveTo + 1, col.promo, more, 1).setNumberFormat('@');
    sheet.getRange(haveTo + 1, col.id, more, width - col.id + 1).setNumberFormat('@');
    sheet.getRange(haveTo + 1, col.price, more, 1).setNumberFormat('#,##0');
    sideFormat_(sheet, haveTo + 1, more, col.price + 1, keys.length);
  }

  // 四、表上沒有的商品接在後面。
  if (plan.adds.length > 0) sheet.getRange(plan.after + 1, 1, plan.adds.length, col.base).setValues(plan.adds);

  // 五、下拉選單：拿掉過的整欄重加；只是多了幾列的，加在新的那幾列。
  if (names.length > 0 && (reshape || relist || more > 0)) {
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(sheet.getRange(1, list, 1, names.length), true).setAllowInvalid(false).build();
    if (reshape || relist) sheet.getRange(2, col.promo, Math.max(haveTo, wantTo) - 1, 1).setDataValidation(rule);
    else sheet.getRange(haveTo + 1, col.promo, more, 1).setDataValidation(rule);
  }

  // 六、最後才把要拿掉的列刪掉，由下往上（前面幾步用的列號才不會跑掉）。
  for (var d = plan.drops.length - 1; d >= 0; d--) sheet.deleteRow(plan.drops[d]);
  return done;
}

// 選單「商品表 → 重新整理」。
function productsRefresh() {
  var ui = SpreadsheetApp.getUi();
  var title = '商品表：重新整理';
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book.getSheetByName(APPS.pos.log)) {
    ui.alert(NO_SETUP);
    return;
  }
  var sheet = book.getSheetByName(APPS.pos.products);
  if (sheet && !productSheetOk_(sheet)) {
    ui.alert(title, PRODUCT_NOT_OURS, ui.ButtonSet.OK);
    return;
  }
  if (sheet) {
    var now = readProductSheet_(sheet);
    var pending = pendingProducts(now.rows);
    var odd = now.head ? oddTitle(now.head, now.rows) : '';
    var lose = [];
    if (pending > 0) lose.push('表上有 ' + withCommas(pending) + ' 列改了還沒送到各台。重新整理會放棄這些修改，改回各台現在的樣子。');
    if (odd !== '') {
      lose.push(odd + '，重新整理會把那一欄拿掉。'
        + (now.head.odd.length > 0 ? '要新增這家公司的話請按「否」，改按「商品表 → 新增公司」，名稱填一樣的。' : ''));
    }
    if (lose.length > 0 && ui.alert(title, lose.join('\n\n') + '要繼續嗎？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  }
  var count;
  var state = { touched: false };
  try {
    count = withProductLock_(function () {
      var done = refreshProducts_(book, APPS.pos, 'pos', state);
      book.setActiveSheet(done.sheet);
      return done.count;
    });
  } catch (err) {
    logProductError_(err);
    ui.alert(title, '沒有完成：' + plainMessage_(err) + (state.touched ? '。請再按一次「商品表 → 重新整理」。' : '。表上的內容沒有動。'), ui.ButtonSet.OK);
    return;
  }
  console.log('商品表重新整理：共 ' + count + ' 個商品');
  ui.alert(title, '「商品」分頁現在是各台最新的樣子，共 ' + withCommas(count) + ' 個商品。'
    + '\n\n在表上改完之後，要從選單按「商品表 → 把修改送到各台」才會生效。', ui.ButtonSet.OK);
}

// 選單「商品表 → 把修改送到各台」：先算一次、列出這一次會改什麼，擁有人回答「是」才真的寫進 log。
function productsSend() {
  var ui = SpreadsheetApp.getUi();
  var title = '商品表：把修改送到各台';
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book.getSheetByName(APPS.pos.log)) {
    ui.alert(NO_SETUP);
    return;
  }
  var sheet = book.getSheetByName(APPS.pos.products);
  if (!sheet || sheet.getLastRow() === 0) {
    ui.alert(title, '還沒有「商品」分頁。請先從選單按「商品表 → 重新整理」。', ui.ButtonSet.OK);
    return;
  }
  if (!productSheetOk_(sheet)) {
    ui.alert(title, PRODUCT_NOT_OURS, ui.ButtonSet.OK);
    return;
  }
  var started = Date.now();
  var notSent = '。沒有送出任何東西，表上的修改還在。';

  // 第一步（只讀不寫）：這一次會送什麼。
  var first;
  try {
    first = withProductLock_(function () { return previewProducts_(book, APPS.pos, 'pos'); });
  } catch (err) {
    logProductError_(err);
    ui.alert(title, '沒有完成：' + plainMessage_(err) + notSent, ui.ButtonSet.OK);
    return;
  }
  if (first.errors.length > 0) {
    ui.alert(title, errorsText(first.errors), ui.ButtonSet.OK);
    return;
  }
  if (first.docs.length === 0) {
    ui.alert(title, '沒有要送的修改。', ui.ButtonSet.OK);
    return;
  }
  var sure = ui.alert(title, planText(first), ui.ButtonSet.YES_NO);
  if (sure !== ui.Button.YES) return;
  if (Date.now() - started > ASK_LIMIT_MS) {
    ui.alert(title, '等得比較久，為了保險這一次先不做。沒有送出任何東西，請從選單再按一次。', ui.ButtonSet.OK);
    return;
  }

  // 第二步：和剛才列出來的一樣才寫（見 sendProducts_）。
  var state = { sent: false };
  var outcome;
  try {
    outcome = withProductLock_(function () { return sendProducts_(book, APPS.pos, 'pos', first.notes, state); });
  } catch (err) {
    logProductError_(err);
    ui.alert(title, '沒有完成：' + plainMessage_(err)
      + (state.sent ? '。修改已經送到各台了，只是表上還沒更新：請按「商品表 → 重新整理」。' : notSent), ui.ButtonSet.OK);
    return;
  }
  if (outcome.errors) {
    ui.alert(title, errorsText(outcome.errors), ui.ButtonSet.OK);
    return;
  }
  if (outcome.differs) {
    ui.alert(title, '這段時間表上或各台的資料有變動，和剛才列出來的不一樣。沒有送出任何東西，請再按一次。', ui.ButtonSet.OK);
    return;
  }
  console.log('商品表送出：' + countsText(outcome.plan));
  ui.alert(title, sentText(outcome.plan), ui.ButtonSet.OK);
}

// 選單「商品表 → 新增公司」。
function productsAddVendor() {
  var ui = SpreadsheetApp.getUi();
  var title = '商品表：新增公司';
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book.getSheetByName(APPS.pos.log)) {
    ui.alert(NO_SETUP);
    return;
  }
  var sheet = book.getSheetByName(APPS.pos.products);
  if (sheet && !productSheetOk_(sheet)) {
    ui.alert(title, PRODUCT_NOT_OURS, ui.ButtonSet.OK);
    return;
  }
  var reply = ui.prompt(title, '請填公司的名稱（最多 ' + VENDOR_NAME_MAX + ' 個字）。'
    + '\n\n和在 App 新增一樣：各台同步之後都會有這家公司，「商品」分頁的「牌價」右邊也會多出它的一欄，用來填專案價。', ui.ButtonSet.OK_CANCEL);
  if (reply.getSelectedButton() !== ui.Button.OK) return;
  var name = vendorNameOf(reply.getResponseText());
  var notAdded = '。沒有新增公司，表上的內容沒有動。';
  if (name === '') {
    ui.alert(title, '沒有填公司的名稱' + notAdded, ui.ButtonSet.OK);
    return;
  }
  if (name.length > VENDOR_NAME_MAX) {
    ui.alert(title, '公司的名稱最多 ' + VENDOR_NAME_MAX + ' 個字，現在是 ' + name.length + ' 個字' + notAdded, ui.ButtonSet.OK);
    return;
  }
  var state = { sent: false };
  var done;
  try {
    done = withProductLock_(function () { return addVendor_(book, APPS.pos, 'pos', name, state); });
  } catch (err) {
    logProductError_(err);
    ui.alert(title, state.sent
      ? '「' + name + '」已經新增了，各台同步後就會有；只是表還沒跟著改：' + plainMessage_(err) + '。請按「商品表 → 重新整理」。'
      : '沒有完成：' + plainMessage_(err) + notAdded, ui.ButtonSet.OK);
    return;
  }
  if (done.exists) {
    ui.alert(title, '已經有叫「' + name + '」的公司' + notAdded, ui.ButtonSet.OK);
    return;
  }
  if (done.sheet) book.setActiveSheet(done.sheet);
  var next = '「牌價」右邊有它那一欄：填好專案價之後，按「商品表 → 把修改送到各台」。留空就照牌價。';
  if (!done.sheet) next = '要在這裡填它的專案價，請按「商品表 → 重新整理」，建立「商品」分頁。';
  else if (done.odd !== '') next = '表還沒跟著改：' + done.odd + '。';
  ui.alert(title, '已新增「' + name + '」，各台同步後就會有。\n\n' + next, ui.ButtonSet.OK);
}

// 跳到 POS 的裝置分頁。核准、取消都在那裡做：打勾＝核准，把勾拿掉＝取消那一台。
function showDevices() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  book.setActiveSheet(deviceSheet_(book, APPS.pos, 'pos'));
  try {
    book.toast('新裝置畫面上的核對碼，和這裡某一列的核對碼相同，就在那一列的「核准」打勾。不認得的申請不要勾，可以把那一列刪掉。「權限」選管理或收銀，新裝置預設是收銀。', 'POS 共用', 20);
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
    archiveText: archiveText,
    PRODUCT_HEAD: PRODUCT_HEAD, priceOf: priceOf, cellText: cellText, newCatalog: newCatalog, productCells: productCells, readProductRow: readProductRow,
    planProducts: planProducts, pendingProducts: pendingProducts, orderProducts: orderProducts,
    PCOL: PCOL, changedOf: changedOf, followPlan: followPlan, touchesProducts: touchesProducts, headRangeA1: headRangeA1,
    planText: planText, sentText: sentText, errorsText: errorsText, readCatalog: readCatalog, appendDocs: appendDocs,
    problemText: problemText, followWords: followWords, followLineOf: followLineOf, DEVICE_ID: DEVICE_ID, RISKY_FIRST: RISKY_FIRST,
    TICKET_MS: TICKET_MS, docForCashier: docForCashier, dupNoteOf: dupNoteOf, dupProblemOf: dupProblemOf, updateProblemOf: updateProblemOf
  };
}
