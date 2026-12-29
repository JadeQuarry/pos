// 多台共用的規則：連結碼、每一份資料的格式、庫存怎麼從交易算出來。
// 純邏輯，不碰畫面、資料庫與網路；裝置與雲端小程式用的是同一套格式。

export const MAX_DOC_CHARS = 200000;   // 一份資料轉成文字後的上限
export const PUSH_LIMIT = 100;         // 一次最多上傳幾份
export const PULL_LIMIT = 500;         // 一次最多下載幾列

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
// 連結碼等於鑰匙：POS1.<小程式的部署編號>.<鑰匙>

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

// 交易：只會從正常變成作廢，所以修改時間是作廢時間（沒作廢就是交易時間）。
export function saleDoc(sale) {
  return {
    k: 'sale', i: sale.id, a: sale.voided && sale.voidedAt ? sale.voidedAt : sale.time, v: sale,
    s: str(sale.no) + ' $' + sale.total + (sale.voided ? ' 作廢' : '')
  };
}

export function promoDoc(promo) {
  return { k: 'promo', i: promo.id, a: stamp(promo), v: promo, s: str(promo.name) };
}

export function settingDoc(name, value, at) {
  return { k: 'setting', i: name, a: at, v: { value: value }, s: name };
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

// 作廢過的交易留一份簡短的紀錄，重算庫存時用：{ id, t 交易時間, v 作廢時間, items: [{ p 商品, q 數量 }] }
export function voidedEntry(sale) {
  const byProduct = {};
  const order = [];
  (sale.items || []).forEach(function (it) {
    if (it.productId === null || it.productId === undefined) return;
    if (!Object.prototype.hasOwnProperty.call(byProduct, it.productId)) {
      byProduct[it.productId] = 0;
      order.push(it.productId);
    }
    byProduct[it.productId] += it.qty;
  });
  return {
    id: sale.id, t: sale.time, v: sale.voidedAt,
    items: order.map(function (p) { return { p: p, q: byProduct[p] }; })
  };
}

// 庫存 ＝ 最後一次填的數量 − 之後賣出的（不論後來有沒有作廢）＋ 之後作廢而放回來的。
// 賣出與作廢各自依發生的時間算，所以不管資料到達的先後，各台算出來都一樣。
// stock：{ base, baseAt }；sales：交易（只會用到晚於 baseAt 的）；voided：voidedEntry 的清單。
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
