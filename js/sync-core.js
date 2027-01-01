// 多台共用的規則：連結碼、每一份資料的格式、庫存怎麼從交易算出來。
// 純邏輯，不碰畫面、資料庫與網路；裝置與雲端小程式用的是同一套格式。

import { cleanArea, cleanDeviceName, DEVICE_NAME_MAX, isWholesale, isReturn, isSettled, wholesaleBill } from './core.js';

export const MAX_DOC_CHARS = 200000;   // 一份資料轉成文字後的上限
export const PUSH_LIMIT = 100;         // 一次最多上傳幾份
export const PULL_LIMIT = 500;         // 一次最多下載幾列

// 雲端的紀錄（試算表的 log 分頁）累積超過這麼多列，就提醒擁有人安排封存舊交易。
// 試算表有容量上限，滿了各台就不能互通。一筆交易大約佔 1 KB；3 萬列離上限還很遠，留時間處理。
export const CLOUD_ROWS_WARN = 30000;

export function cloudNearlyFull(rows) {
  return Number.isInteger(rows) && rows > CLOUD_ROWS_WARN;
}

const KINDS = ['product', 'stock', 'sale', 'promo', 'setting'];
const LINK_PREFIX = 'POS1';
const SAFE = /^[A-Za-z0-9_-]+$/;

function str(v) {
  return v === null || v === undefined ? '' : String(v);
}

// ---------- 裝置代號 ----------

// 裝置編號換成字母：1 → A、26 → Z、27 → AA。不是正整數回空字串。
export function deviceCode(no) {
  if (!Number.isInteger(no) || no < 1) return '';
  let n = no;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = (n - 1 - r) / 26;
  }
  return out;
}

// ---------- 連結碼 ----------
// 連結碼：POS1.<小程式的部署編號>.<一串字>。新版小程式（1.4.0 起）只把它當成「可以申請」的憑證；
// 1.3 以前的小程式把最後那一串字當鑰匙（拿到的人可以讀寫資料）。

export function formatLinkCode(link) {
  return LINK_PREFIX + '.' + link.dep + '.' + link.key;
}

// 認得連結碼本身，或帶著 #link=<連結碼> 的網址。看不懂回 null。
export function parseLinkCode(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  const inUrl = /[#&?]link=([^&#\s]+)/.exec(s);
  if (inUrl) s = inUrl[1];
  const parts = s.split('.');
  if (parts.length !== 3 || parts[0] !== LINK_PREFIX) return null;
  const dep = parts[1];
  const key = parts[2];
  if (!SAFE.test(dep) || !SAFE.test(key)) return null;
  if (dep.length < 20 || dep.length > 200 || key.length < 16 || key.length > 64) return null;
  return { dep: dep, key: key };
}

export function endpointOf(dep) {
  return 'https://script.google.com/macros/s/' + dep + '/exec';
}

// ---------- 每一份資料（doc）----------
// { k 種類, i 編號, a 修改時間（毫秒）, d: 1 表示已刪除, v 內容, s 給人看的摘要 }

function stamp(record) {
  return record.updatedAt || record.createdAt || 1;
}

// 商品：庫存數字不放進來（庫存另外用 stock 傳，免得改品名蓋掉別台剛填的庫存）。
export function productDoc(product) {
  const v = {};
  Object.keys(product).forEach(function (key) {
    if (key !== 'stock') v[key] = product[key];
  });
  return { k: 'product', i: product.id, a: stamp(product), v: v, s: str(product.name) + ' $' + product.price };
}

// 庫存：最後一次填的數量與時間。base 是 null 表示這個商品不管庫存。
export function stockDoc(productId, stock) {
  const base = stock.base === null || stock.base === undefined ? null : stock.base;
  return {
    k: 'stock', i: productId, a: stock.baseAt,
    v: { base: base, baseAt: stock.baseAt },
    s: base === null ? '不管庫存' : '庫存 ' + base
  };
}

// 交易：會變的只有作廢與批發的結清，修改時間是這幾個時間裡最晚的。
export function saleStamp(sale) {
  const at = sale.voided && sale.voidedAt ? sale.voidedAt : sale.time;
  return isWholesale(sale) && sale.settle && sale.settle.at > at ? sale.settle.at : at;
}

export function saleDoc(sale) {
  return {
    k: 'sale', i: sale.id, a: saleStamp(sale), v: sale,
    s: str(sale.no) + ' ' + dollars(sale.total) + (isWholesale(sale) ? wholesaleText(sale) : '') + saleSuffix(sale)
  };
}

// 摘要裡的金額；退貨單是負的。
function dollars(n) {
  return (n < 0 ? '-$' : '$') + Math.abs(n);
}

// 批發交易的摘要：出貨還是退貨、哪一家公司、結清了沒有。單裡退的貨只有 1.8.0 記的單才有。
function wholesaleText(sale) {
  const bill = wholesaleBill(sale);
  return (isReturn(sale) ? ' 退貨 ' : ' 出貨 ') + sale.wholesale.vendorName + (bill.backTotal > 0 ? ' 單裡退貨 $' + bill.backTotal : '') +
    (isSettled(sale) ? ' 已結清' : ' 未結清 ' + dollars(bill.left));
}

// 兩份收款紀錄（sale.settle），x 是不是比 y 晚改。同一時間改的以已結清的為準，再一樣就比內容：各台都會選到同一份。
// 小程式封存時用同一條規則（apps-script/Code.gs 的 laterSettle）。
export function laterSettle(x, y) {
  if (x.at !== y.at) return x.at > y.at;
  if ((x.paidAt || 0) !== (y.paidAt || 0)) return (x.paidAt || 0) > (y.paidAt || 0);
  return JSON.stringify(x) > JSON.stringify(y);
}

// 交易摘要的後半：是哪一台結帳的（有記才寫）、有沒有作廢。
function saleSuffix(sale) {
  const device = cleanDeviceName(sale.deviceName);
  if (device === '') return sale.voided ? ' 作廢' : '';
  return '（' + device + '）' + (sale.voided ? '作廢' : '');
}

// 公司名單：每家公司是一份設定，名稱是 vendor:<編號>，內容 { name, area, gone }（area 是地區，沒有選就不寫；gone 是已刪除）。
// 用設定來傳，舊版的小程式與 App 都照收（看不懂的設定會略過），不用另外加種類。
export function isVendorKey(key) {
  return typeof key === 'string' && /^vendor:[A-Za-z0-9_-]{1,60}$/.test(key);
}

export function isVendorValue(v) {
  return !!v && typeof v === 'object' && typeof v.name === 'string' && v.name !== '' && v.name.length <= 100;
}

export function promoDoc(promo) {
  return { k: 'promo', i: promo.id, a: stamp(promo), v: promo, s: str(promo.name) };
}

export function settingDoc(name, value, at) {
  return { k: 'setting', i: name, a: at, v: { value: value }, s: isVendorKey(name) && isVendorValue(value) ? vendorSummary(value) : name };
}

function vendorSummary(value) {
  const note = value.gone ? '已刪除' : cleanArea(value.area);
  return '公司 ' + value.name + (note === '' ? '' : '（' + note + '）');
}

// 已刪除的記號：讓別台也刪掉，並且不被舊資料復活。
export function tombDoc(kind, id, at) {
  return { k: kind, i: id, a: at, d: 1, s: '已刪除' };
}

export function isDoc(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (KINDS.indexOf(obj.k) < 0) return false;
  if (typeof obj.i !== 'string' || obj.i === '') return false;
  if (!Number.isInteger(obj.a) || obj.a < 1) return false;
  if (obj.d !== undefined && obj.d !== 1) return false;
  if (obj.s !== undefined && typeof obj.s !== 'string') return false;
  if (obj.d === 1) return true;
  return !!obj.v && typeof obj.v === 'object' && !Array.isArray(obj.v);
}

// ---------- 庫存 ----------

// 這筆交易裡，某個商品一共幾件。
export function saleQty(sale, productId) {
  let total = 0;
  (sale.items || []).forEach(function (it) {
    if (it.productId === productId) total += it.qty;
  });
  return total;
}

// 同一個商品的數量加在一起：[{ p 商品, q 數量 }]。沒有商品的（自訂品項）不算。
function byProduct(items) {
  const sum = {};
  const order = [];
  items.forEach(function (it) {
    if (it.productId === null || it.productId === undefined) return;
    if (!Object.prototype.hasOwnProperty.call(sum, it.productId)) {
      sum[it.productId] = 0;
      order.push(it.productId);
    }
    sum[it.productId] += it.qty;
  });
  return order.map(function (p) { return { p: p, q: sum[p] }; });
}

// 作廢要放回庫存的品項：1.8.0 在單裡已經退回來的就不再算一次。
export function leftItems(sale) {
  const back = isWholesale(sale) ? wholesaleBill(sale).back : [];
  return (sale.items || []).map(function (it, n) { return { productId: it.productId, qty: it.qty - (back[n] || 0) }; });
}

// 1.8.0 在單裡退的某一次（settle.log 的一筆）放回庫存的品項；改少的是負數。
function returnedItems(sale, one) {
  return one.back.map(function (b) { return { productId: sale.items[b.n].productId, qty: b.q }; });
}

// 作廢過的交易留一份簡短的紀錄，重算庫存時用：{ id, t 交易時間, v 作廢時間, items: [{ p 商品, q 數量 }] }
export function voidedEntry(sale) {
  return { id: sale.id, t: sale.time, v: sale.voidedAt, items: byProduct(leftItems(sale)) };
}

// 這筆交易所有放回庫存的紀錄，寫法和 voidedEntry 一樣：1.8.0 在單裡的每一次退貨（v 是退貨的時間），以及作廢。
export function backEntries(sale) {
  if (isLight(sale)) return lightBack(sale);
  const out = [];
  if (isWholesale(sale)) {
    sale.settle.log.forEach(function (one) {
      const items = byProduct(returnedItems(sale, one));
      if (items.length > 0) out.push({ id: sale.id, t: sale.time, v: one.at, items: items });
    });
  }
  if (sale.voided && sale.voidedAt) out.push(voidedEntry(sale));
  return out;
}

// ---------- 收銀裝置上的精簡交易 ----------
// 權限是「收銀」的裝置只留自己當天的交易；其他的（別台的、前幾天的）只留算庫存要用的品項、數量與時間：
// { light: 1, id, time, items: [{ productId, qty }], rets: [{ at, p, q }] 單裡退的貨, sat 收款紀錄的時間, voidedAt }
// 沒有金額、公司、位置，也沒有 day，所以照日期查的畫面看不到它。小程式的 lightSaleOf 是同一種寫法。

export function isLight(sale) {
  return !!sale && sale.light === 1;
}

const isQty = function (n) { return Number.isInteger(n); };
const maybeTime = function (n) { return n === undefined || Number.isInteger(n); };

export function isLightRecord(s) {
  return isLight(s) && typeof s.id === 'string' && s.id !== '' && Number.isFinite(s.time) && maybeTime(s.sat) && maybeTime(s.voidedAt) &&
    Array.isArray(s.items) && s.items.every(function (it) { return !!it && typeof it.productId === 'string' && isQty(it.qty); }) &&
    Array.isArray(s.rets) && s.rets.every(function (b) { return !!b && typeof b.p === 'string' && isQty(b.q) && Number.isInteger(b.at); });
}

export function lightSale(sale) {
  const out = { light: 1, id: sale.id, time: sale.time, items: byProduct(sale.items).map(function (it) { return { productId: it.p, qty: it.q }; }), rets: [] };
  if (isWholesale(sale)) {
    sale.settle.log.forEach(function (one) {
      byProduct(returnedItems(sale, one)).forEach(function (b) { out.rets.push({ at: one.at, p: b.p, q: b.q }); });
    });
    out.sat = sale.settle.at;
  }
  if (sale.voided && sale.voidedAt) out.voidedAt = sale.voidedAt;
  return out;
}

// 同一筆的兩個版本合起來：單裡退的貨以比較晚改的為準，作廢以比較早的時間為準（和完整的交易同一條規則）。
export function mergeLight(x, y) {
  const later = (y.sat || 0) > (x.sat || 0) ? y : x;
  const out = Object.assign({}, later);
  const gone = [x.voidedAt, y.voidedAt].filter(Number.isInteger);
  if (gone.length > 0) out.voidedAt = Math.min.apply(null, gone);
  return out;
}

function lightBack(sale) {
  const out = sale.rets.map(function (b) { return { id: sale.id, t: sale.time, v: b.at, items: [{ p: b.p, q: b.q }] }; });
  if (sale.voidedAt) {
    const left = sale.items.concat(sale.rets.map(function (b) { return { productId: b.p, qty: -b.q }; }));
    out.push({ id: sale.id, t: sale.time, v: sale.voidedAt, items: byProduct(left) });
  }
  return out;
}

// 收銀裝置可以上傳的：還沒作廢的零售交易（小程式的 cashierMaySend 也是這樣看）。
export function cashierMaySend(sale) {
  return !isLight(sale) && !isWholesale(sale) && !sale.voided;
}

// 庫存 ＝ 最後一次填的數量 − 之後賣出的（不論後來有沒有作廢；退貨單是負的，等於加回來）＋ 之後作廢、在單裡退貨而放回來的。
// 賣出、作廢、退貨各自依發生的時間算，所以不管資料到達的先後，各台算出來都一樣。
// stock：{ base, baseAt }；sales：交易（只會用到晚於 baseAt 的）；voided：backEntries 的清單。
export function stockAfter(stock, sales, voided, productId) {
  if (!stock || stock.base === null || stock.base === undefined) return null;
  let n = stock.base;
  (sales || []).forEach(function (sale) {
    if (sale.time > stock.baseAt) n -= saleQty(sale, productId);
  });
  (voided || []).forEach(function (entry) {
    if (entry.v > stock.baseAt) {
      entry.items.forEach(function (it) { if (it.p === productId) n += it.q; });
    }
  });
  return n;
}

// ---------- 裝置的身分與名稱 ----------
// 連結要擁有人核准：每台裝置有自己的裝置密碼，申請時附上一個給擁有人認的名稱。

const SECRET_BYTES = 32;
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const NAME_MAX = DEVICE_NAME_MAX;   // 裝置名稱最多幾個字（小程式也是這個數字）

// 產生一組裝置密碼：32 個亂數位元組，寫成 43 個字（英數、- 和 _）。
// fill(bytes) 負責把亂數填進去（正式環境是 crypto.getRandomValues）。
export function newSecret(fill) {
  const bytes = new Uint8Array(SECRET_BYTES);
  fill(bytes);
  let out = '';
  for (let n = 0; n < bytes.length; n += 3) {
    const a = bytes[n];
    const b = n + 1 < bytes.length ? bytes[n + 1] : 0;
    const c = n + 2 < bytes.length ? bytes[n + 2] : 0;
    out += B64URL.charAt(a >> 2) + B64URL.charAt(((a & 3) << 4) | (b >> 4));
    if (n + 1 < bytes.length) out += B64URL.charAt(((b & 15) << 2) | (c >> 6));
    if (n + 2 < bytes.length) out += B64URL.charAt(c & 63);
  }
  return out;
}

// 從瀏覽器自己報的名稱猜這是哪一種裝置，當成名稱的預設值。猜不出來就寫「裝置」。
// touchPoints：螢幕同時認得幾根手指。新的 iPad 會自稱是 Mac，靠這個分辨。
export function guessDeviceName(userAgent, touchPoints) {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  if (/iPhone|iPod/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android 手機' : 'Android 平板';
  if (/Macintosh/.test(ua)) return touchPoints > 1 ? 'iPad' : 'Mac';
  if (/Windows/.test(ua)) return 'Windows 電腦';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Linux/.test(ua)) return 'Linux 電腦';
  return '裝置';
}

// 使用者填的裝置名稱：換行變空白、去掉頭尾空白、最多 NAME_MAX 個字。不是文字或沒填回空字串。
export function cleanName(text) {
  return cleanDeviceName(text);
}

// 等待核准時多久問一次：已經等了 elapsedMs 毫秒。
export function waitDelay(elapsedMs) {
  if (!(elapsedMs >= 120000)) return 5000;
  return elapsedMs < 600000 ? 15000 : 60000;
}

// ---------- 號碼牌 ----------

// 號碼牌的樣子（和小程式收的一樣）：16 到 64 個英文、數字、底線、減號。
// 一個裝置身分只給一支手機用：規則在小程式（apps-script/Code.gs「號碼牌」那一段）。
export function isTicket(text) {
  return typeof text === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(text);
}

// 同一支手機開好幾個畫面時，讓它們一次只有一個在連雲端：用瀏覽器的 Web Locks 排隊。
// locks：navigator.locks（沒有就傳 undefined）；name：鎖的名稱；waitMs：最多排隊等多久。
// 回傳 lock(fn)：輪到的時候執行 fn，回傳 fn 的結果。
// 這個鎖只是為了排隊，它自己出狀況不能讓同步停擺：瀏覽器沒有這個功能、不讓用、等太久都輪不到
// （佔著鎖的那個畫面可能被系統凍住了），就不排了，直接執行 fn。不管哪一種情況，fn 都只執行一次。
export function lockWith(locks, name, waitMs) {
  return function (fn) {
    if (!locks || typeof locks.request !== 'function') return fn();
    let entered = false;
    let timer = null;
    const options = {};
    if (typeof AbortController === 'function') {
      const stop = new AbortController();
      options.signal = stop.signal;
      timer = setTimeout(function () { if (!entered) stop.abort(); }, waitMs);
    }
    const done = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    let waiting;
    try {
      waiting = locks.request(name, options, function () {
        entered = true;
        done();
        return fn();
      });
    } catch (e) {
      done();
      return fn();
    }
    return Promise.resolve(waiting).then(function (value) {
      done();
      return value;
    }, function (e) {
      done();
      if (entered) throw e;   // 已經輪到了：這是 fn 自己的錯，原樣丟出去
      return fn();            // 沒輪到（不讓用，或等太久被取消）：不排了
    });
  };
}
