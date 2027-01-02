// 純邏輯：金額、日期、購物車、交易、商品。不碰畫面，也不碰資料庫。
// 語法以舊版 Android Chrome 能跑為準（不用 ?. 與 ??）。

// 結帳畫面可以選的付款方式。
export const PAY_METHODS = ['現金', '轉帳', 'LINE Pay', '台灣Pay'];
// 以前可以選、現在不再提供的付款方式。舊交易（還有尚未更新的裝置傳來的交易）照原本的名稱顯示與統計。
export const OLD_PAY_METHODS = ['行動支付', '信用卡', '其他'];
// 批發出貨時還沒收錢，不選付款方式，這一欄固定記成「批發」。
export const WHOLESALE_METHOD = '批發';
// 統計與顯示時的順序：現在的、批發、以前的。
export const ALL_PAY_METHODS = PAY_METHODS.concat([WHOLESALE_METHOD], OLD_PAY_METHODS);
export const MAX_AMOUNT = 9999999;
export const MAX_QTY = 9999;
export const CART_STORAGE_KEY = 'pos.cart.v1';   // 結帳清單暫存在 localStorage 的名稱
export const MODE_STORAGE_KEY = 'pos.saleMode.v1';   // 收銀模式（零售或批發）也是，這台自己記
export const EDIT_STORAGE_KEY = 'pos.edit.v1';   // 正在修改哪一筆交易，以及修改之前的清單
const MAX_STOCK = 999999;

// ---------- 小工具 ----------

function pad(n, len) {
  let s = String(n);
  while (s.length < len) s = '0' + s;
  return s;
}

function str(v) {
  return v === null || v === undefined ? '' : String(v);
}

export function toHalfWidth(text) {
  return str(text).replace(/[０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
  });
}

let uidCounter = 0;
export function uid() {
  uidCounter = (uidCounter + 1) % 1679616;
  return Date.now().toString(36) + pad(uidCounter.toString(36), 4) + Math.random().toString(36).slice(2, 8);
}

// ---------- 金額 ----------

// 回傳 0 以上的整數；看不懂或超出合理範圍回 null。
export function parseAmount(text) {
  if (typeof text === 'number') {
    return Number.isInteger(text) && text >= 0 && text <= MAX_AMOUNT ? text : null;
  }
  const s = toHalfWidth(text).trim().replace(/[,，]/g, '');
  if (!/^\d+$/.test(s)) return null;
  if (s.length > 9) return null;
  const n = parseInt(s, 10);
  return n <= MAX_AMOUNT ? n : null;
}

export function formatMoney(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// ---------- 日期（一律用裝置當地時間） ----------

export function dayKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2);
}

export function timeText(ms) {
  const d = new Date(ms);
  return pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2);
}

export function dateTimeText(ms) {
  return dayKey(ms) + ' ' + timeText(ms);
}

// 把 'YYYY-MM-DD' 往前或往後移幾天。用當地中午來算，避開日光節約時間的交界。
export function shiftDay(day, delta) {
  const parts = day.split('-');
  const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10) + delta, 12);
  return dayKey(d.getTime());
}

// 從 from 到 to 隔幾天（都是 'YYYY-MM-DD'）。
export function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
}

export function monthStart(day) {
  return day.slice(0, 8) + '01';
}

// code：多台共用時這台裝置的代號（A、B…），放在流水號前面，兩台才不會開出同一個單號；沒連結就沒有。
export function saleNo(day, seq, code) {
  return day.replace(/-/g, '') + '-' + (code || '') + pad(seq, 4);
}

// ---------- 購物車（每個操作都回傳新物件） ----------

export function emptyCart() {
  return { lines: [] };
}

function cloneLines(cart) {
  return cart.lines.map(function (l) { return Object.assign({}, l); });
}

function clampQty(n) {
  return Math.min(MAX_QTY, n);
}

export function addProduct(cart, product, qty) {
  const n = qty === undefined ? 1 : qty;
  const key = 'p:' + product.id;
  const lines = cloneLines(cart);
  const found = lines.find(function (l) { return l.key === key; });
  if (found) {
    found.qty = clampQty(found.qty + n);
  } else {
    lines.push({
      key: key,
      productId: product.id,
      barcode: product.barcode || '',
      name: product.name,
      category: product.category || '',
      price: product.price,
      qty: clampQty(n)
    });
  }
  return { lines: lines };
}

export function addCustomItem(cart, name, price, key) {
  const lines = cloneLines(cart);
  lines.push({
    key: key || 'c:' + uid(),
    productId: null,
    barcode: '',
    name: str(name).trim() || '自訂品項',
    category: '',
    price: price,
    qty: 1
  });
  return { lines: lines };
}

export function setQty(cart, key, qty) {
  if (typeof qty !== 'number' || isNaN(qty)) return cart;
  const q = Math.floor(qty);
  if (q < 1) return removeLine(cart, key);
  const lines = cloneLines(cart);
  lines.forEach(function (l) { if (l.key === key) l.qty = clampQty(q); });
  return { lines: lines };
}

export function setPrice(cart, key, price) {
  if (!Number.isInteger(price) || price < 0 || price > MAX_AMOUNT) return cart;
  const lines = cloneLines(cart);
  lines.forEach(function (l) { if (l.key === key) { l.price = price; l.fixed = true; } });   // fixed：手動改過，切換零售與批發時不動它
  return { lines: lines };
}

export function removeLine(cart, key) {
  return { lines: cloneLines(cart).filter(function (l) { return l.key !== key; }) };
}

// 記下這一行加入當下的位置（GPS）。沒有可用的位置就維持原樣。
export function setLineLoc(cart, key, loc) {
  const clean = cleanLoc(loc);
  if (!clean) return cart;
  const lines = cloneLines(cart);
  lines.forEach(function (l) { if (l.key === key) l.loc = clean; });
  return { lines: lines };
}

export function cartTotal(cart) {
  let total = 0;
  let qty = 0;
  cart.lines.forEach(function (l) {
    total += l.price * l.qty;
    qty += l.qty;
  });
  return { total: total, qty: qty, count: cart.lines.length };
}

// ---------- 位置 ----------

// 整理成 { lat, lng, acc }：經緯度取到小數 6 位（約 0.1 公尺），acc 是誤差公尺數（沒有就 null）。
// 不合理的位置回 null。
export function cleanLoc(loc) {
  if (!loc || typeof loc !== 'object') return null;
  const lat = loc.lat;
  const lng = loc.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !isFinite(lat) || !isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const acc = typeof loc.acc === 'number' && isFinite(loc.acc) && loc.acc >= 0 ? Math.round(loc.acc) : null;
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, acc: acc };
}

// 兩個位置相距幾公尺（近距離用的簡算，誤差遠小於 GPS 本身）。
export function distanceMeters(a, b) {
  const toRad = Math.PI / 180;
  const x = (b.lng - a.lng) * toRad * Math.cos((a.lat + b.lat) / 2 * toRad);
  const y = (b.lat - a.lat) * toRad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

// ---------- 找零與交易 ----------

export function calcChange(total, paid) {
  const p = typeof paid === 'number' && !isNaN(paid) ? paid : 0;
  if (p >= total) return { ok: true, change: p - total, short: 0 };
  return { ok: false, change: 0, short: total - p };
}

// 沒有優惠時的計價：折扣全為 0。
function plainPricing(cart) {
  const totals = cartTotal(cart);
  return {
    subtotal: totals.total,
    discount: 0,
    total: totals.total,
    promo: null,
    lines: cart.lines.map(function (l) { return { key: l.key, discount: 0, gift: 0 }; })
  };
}

// 計價結果要和清單一行一行對得上，金額也要合，才准寫進紀錄。
function checkPricing(cart, pricing) {
  const subtotal = cartTotal(cart).total;
  let sum = 0;
  const ok = !!pricing && Array.isArray(pricing.lines) && pricing.lines.length === cart.lines.length &&
    pricing.subtotal === subtotal && Number.isInteger(pricing.discount) &&
    pricing.lines.every(function (p, i) {
      const l = cart.lines[i];
      if (!p || p.key !== l.key || !Number.isInteger(p.discount) || !Number.isInteger(p.gift)) return false;
      sum += p.discount;
      return p.discount >= 0 && p.discount <= l.price * l.qty && p.gift >= 0 && p.gift <= l.qty;
    }) &&
    sum === pricing.discount && pricing.total === subtotal - pricing.discount;
  if (!ok) throw new Error('折扣計算與清單不一致，請重新結帳');
}

function lastLineLoc(cart) {
  for (let i = cart.lines.length - 1; i >= 0; i--) {
    const loc = cleanLoc(cart.lines[i].loc);
    if (loc) return loc;
  }
  return null;
}

// 這筆（或這個品項）結帳時另外減了多少，已經算在 discount 裡。沒有折讓的不寫 cut。
export function cutOf(record) {
  return Number.isInteger(record.cut) && record.cut > 0 ? record.cut : 0;
}

// 付款方式的名稱：認得的（現在的與以前的）照原名，其餘歸到「其他」。
export function payMethodOf(name) {
  return ALL_PAY_METHODS.indexOf(name) >= 0 ? name : '其他';
}

// input：{ id, cart, payMethod, paid, time, seq, pricing, loc, wholesale }
// wholesale：批發才有，{ vendorId, vendorName, shipDay, isReturn 是不是退貨, stage 現在的狀態（見 stagesOf，沒有寫就是第一個） }。
// 這時不看付款方式與實收；清單上的數量一律是正的，退貨單存的時候才變成負的。
// pricing 是 priceCart 的結果（沒開優惠可省略）；loc 是結帳當下的位置（沒有可省略）。
export function buildSale(input) {
  const cart = input.cart;
  if (!cart || cart.lines.length === 0) throw new Error('清單是空的');
  const ws = input.wholesale || null;
  if (ws && (typeof ws.vendorId !== 'string' || ws.vendorId === '' || cleanVendorName(ws.vendorName) === '')) throw new Error('請先選公司');
  if (ws && !isDay(ws.shipDay)) throw new Error('請填日期');
  const sign = ws && ws.isReturn === true ? -1 : 1;
  const method = ws ? WHOLESALE_METHOD : payMethodOf(input.payMethod);
  const pricing = input.pricing || plainPricing(cart);
  checkPricing(cart, pricing);
  const total = sign * pricing.total;
  let paid = ws ? 0 : total;
  let change = 0;
  if (method === '現金') {
    const c = calcChange(total, input.paid);
    if (!c.ok) throw new Error('實收金額不足');
    paid = input.paid;
    change = c.change;
  }
  const day = dayKey(input.time);
  // 品項用自己加入當下的位置；當時還沒定到位的，用結帳當下的補上。
  const saleLoc = cleanLoc(input.loc) || lastLineLoc(cart);
  const promo = pricing.promo;
  const sale = {
    id: input.id,
    no: saleNo(day, input.seq, input.code),
    time: input.time,
    day: day,
    items: cart.lines.map(function (l, i) {
      const item = {
        productId: l.productId,
        barcode: l.barcode,
        name: l.name,
        category: l.category,
        price: l.price,
        qty: sign * l.qty,
        subtotal: sign * l.price * l.qty,
        discount: pricing.lines[i].discount,
        gift: pricing.lines[i].gift,
        loc: cleanLoc(l.loc) || saleLoc
      };
      const less = cutOf(pricing.lines[i]);
      if (less > 0) item.cut = less;
      return item;
    }),
    subtotal: sign * pricing.subtotal,
    discount: pricing.discount,
    total: total,
    qty: sign * cartTotal(cart).qty,
    // 優惠開著但這一筆沒折到，就不記。
    promo: pricing.discount > cutOf(pricing) && promo ? { id: promo.id, name: promo.name, type: promo.type, text: promo.text } : null,
    payMethod: method,
    paid: paid,
    change: change,
    loc: saleLoc,
    voided: false,
    voidedAt: null
  };
  if (cutOf(pricing) > 0) sale.cut = pricing.cut;   // 折讓（1.18.0 起）
  if (ws) {
    sale.wholesale = { vendorId: ws.vendorId, vendorName: cleanVendorName(ws.vendorName), shipDay: ws.shipDay };
    sale.settle = { paidAt: null, at: input.time, log: [] };   // 見下面「批發的結清」
    if (ws.stage) sale.settle = settleNext(sale, ws.stage, input.time);
  }
  // 是哪一台結帳的：那台當下的名稱。那台還沒有名稱（沒連結，或用以前的版本連結、當時沒取名）就不寫這一欄。
  const deviceName = cleanDeviceName(input.deviceName);
  if (deviceName !== '') sale.deviceName = deviceName;
  return sale;
}

// ---------- 批發 ----------
// 公司（批發的客戶）：{ id, name, area }，area 是地區，空白是沒有選。商品上的 vendorPrices 是 { 公司編號: 專案價 }，可以沒有；沒有設定的公司照牌價。

export const VENDOR_NAME_MAX = 20;

// 把公司的名稱整理乾淨：換行變空白、去掉頭尾空白、最多 VENDOR_NAME_MAX 個字。
export function cleanVendorName(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, VENDOR_NAME_MAX).trim();
}

// 公司的地區：22 個縣市，由北到南，東部和離島在最後。一律用選的，才不會出現「台中」「臺中」「中市」好幾種寫法。
export const AREAS = [
  '基隆市', '台北市', '新北市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '台中市', '彰化縣', '南投縣', '雲林縣',
  '嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣'
];

// 看不懂的地區當成沒有選。
export function cleanArea(area) {
  return AREAS.indexOf(area) >= 0 ? area : '';
}

// 公司照地區分組：[{ area, name, list }]，由北到南，沒有選地區的「未分類」在最後。沒有公司的地區不列，組裡的順序不變。
export function vendorsByArea(vendors) {
  return AREAS.concat('').map(function (area) {
    return { area: area, name: area || '未分類', list: vendors.filter(function (v) { return v.area === area; }) };
  }).filter(function (group) { return group.list.length > 0; });
}

// 公司名稱裡有沒有 query，不分大小寫；沒打就都算有。
function vendorNamed(name, query) {
  return str(name).toLowerCase().indexOf(str(query).trim().toLowerCase()) >= 0;
}

// 公司名單裡名稱找得到 query 的，順序不變。
export function findVendors(vendors, query) {
  return vendors.filter(function (v) { return vendorNamed(v.name, query); });
}

// 'YYYY-MM-DD'，而且真的有這一天。
export function isDay(text) {
  return typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text) && shiftDay(text, 0) === text;
}

function priceOk(v) {
  return Number.isInteger(v) && v >= 0 && v <= MAX_AMOUNT;
}

// 這個商品給這家公司的專案價；沒有設定是 null。vendorId 空白是還沒選公司。
export function vendorPrice(product, vendorId) {
  const own = product.vendorPrices;
  const set = vendorId && own && typeof own === 'object' && Object.prototype.hasOwnProperty.call(own, vendorId) && priceOk(own[vendorId]);
  return set ? own[vendorId] : null;
}

// 這家公司拿這個商品的單價：有專案價就用專案價，沒有就照牌價。
export function wholesalePrice(product, vendorId) {
  const own = vendorPrice(product, vendorId);
  return own === null ? product.price : own;
}

// 切換零售、批發或換了公司：清單上的商品照新的價格。自訂品項、手動改過單價的、商品已經不在的維持原樣。
// priceFor(商品) 回傳這個商品現在該賣多少。
export function repriceCart(cart, products, priceFor) {
  const byId = Object.create(null);
  products.forEach(function (p) { byId[p.id] = p; });
  const lines = cloneLines(cart);
  lines.forEach(function (l) {
    if (l.fixed !== true && l.productId && byId[l.productId]) l.price = priceFor(byId[l.productId]);
  });
  return { lines: lines };
}

// 這筆是不是代號 code 的裝置開的（單號是「日期-代號流水號」，改過的後面有「改1」）。
export function madeBy(sale, code) {
  return new RegExp('-' + code + '\\d+(改\\d+)?$').test(str(sale.no));
}

// 裝置變成「收銀」時的清單：不能有自己打的金額。自訂品項拿掉；手動改過的單價回到牌價，商品已經不在、查不到牌價的也拿掉。
export function cashierCart(cart, products) {
  const byId = Object.create(null);
  products.forEach(function (p) { byId[p.id] = p; });
  const lines = cloneLines(cart).filter(function (l) { return l.productId && (!l.fixed || byId[l.productId]); });
  lines.forEach(function (l) {
    if (!l.fixed) return;
    delete l.fixed;
    l.price = byId[l.productId].price;
  });
  return { lines: lines };
}

export function isWholesale(sale) {
  return !!sale && !!sale.wholesale && typeof sale.wholesale === 'object';
}

// 退貨單：和出貨單一樣，只是數量和金額都是負的，庫存與營業額照著加減就對。
export function isReturn(sale) {
  return isWholesale(sale) && sale.qty < 0;
}

export function isSettled(sale) {
  return isWholesale(sale) && !!sale.settle && Number.isInteger(sale.settle.paidAt);
}

// 批發的狀態，照先後排：[代號, 名稱]。出貨是跟公司請款；退貨沒有請款，只分結清了沒有。
// 代號和存的資料兩種單共用；'paid' 以外的都是「未結清」。
const SHIP_STAGES = [['todo', '待請款'], ['asking', '請款中'], ['paid', '已結清']];
const BACK_STAGES = [['todo', '未結清'], ['paid', '已結清']];

export function stagesOf(back) {
  return back ? BACK_STAGES : SHIP_STAGES;
}

// 1.14.0 的退貨單可以存成請款中：當成未結清。
export function stageOf(sale) {
  if (isSettled(sale)) return 'paid';
  return sale.settle.asking === true && !isReturn(sale) ? 'asking' : 'todo';
}

// back：是不是退貨。這種單沒有的狀態會出錯。
export function stageName(stage, back) {
  return stagesOf(back).filter(function (s) { return s[0] === stage; })[0][1];
}

// 還沒結清的批發（作廢的不算）。
export function isOwed(sale) {
  return isWholesale(sale) && !sale.voided && !isSettled(sale);
}

// ---------- 修改交易（管理） ----------
//
// 改品項、數量、金額、付款方式：原單作廢，另外存成新的一筆（store.js 的 replaceSale），不會直接蓋掉原本的金額。
// 新單的 from：{ id, no 原單, time 最早那一張的結帳時間, at 什麼時候改的, by 哪一台改的 }。
// 新單的 day 和最早那一張同一天，營業額才會留在那一天；time 是修改的時間，庫存和作廢原單一起從那時候算。
// 改批發的出貨日、退貨日：直接改 wholesale.shipDay，經過記在 wholesale.days：[{ at, by, from 原本的日期, to }]。

// 這筆是什麼時候賣的：改過的單，是最早那一張的時間。
export function soldAt(sale) {
  return sale.from ? sale.from.time : sale.time;
}

// 修改之後的單號：0001 → 0001改1 → 0001改2。
export function editedNo(no) {
  const m = /^(.*)改(\d+)$/.exec(no);
  return m ? m[1] + '改' + (parseInt(m[2], 10) + 1) : no + '改1';
}

// 把一筆交易變回清單。單價固定成當初的，不跟著現在的牌價、專案價變；退貨單的數量變回正的。
export function cartOfSale(sale) {
  return {
    lines: sale.items.map(function (it, n) {
      const line = {
        key: it.productId ? 'p:' + it.productId : 'c:edit' + n,
        productId: it.productId || null, barcode: it.barcode || '', name: it.name, category: it.category || '',
        price: it.price, qty: Math.abs(it.qty), fixed: true
      };
      const loc = cleanLoc(it.loc);
      if (loc) line.loc = loc;
      return line;
    })
  };
}

// 不能修改內容的原因；可以改是空白。1.8.0 在單裡退過貨、只收一部分、少收的，帳記在單裡，搬不到新的一筆。
export function editBlock(sale) {
  if (sale.voided) return '這筆已經作廢，不能修改。';
  if (!isWholesale(sale)) return '';
  const bill = wholesaleBill(sale);
  return bill.backQty !== 0 || bill.waived !== 0 || (bill.paid !== 0 && !isSettled(sale))
    ? '這張單以前在單裡退過貨或只收了一部分，不能直接修改。請作廢之後重開。' : '';
}

// 批發的日期改過幾次：[{ at, by, from, to }]。
export function shipDayLog(sale) {
  return isWholesale(sale) && Array.isArray(sale.wholesale.days) ? sale.wholesale.days : [];
}

// 這些交易之間誰改成誰。next(sale)：這筆改成了哪幾筆；
// twice(sale)：兩台在同步之前各自改了同一張單，兩張都還在算錢，要作廢其中一張。
export function editsOf(sales) {
  const byId = Object.create(null);
  const after = Object.create(null);
  const alive = Object.create(null);
  sales.forEach(function (s) {
    byId[s.id] = s;
    if (s.from) (after[s.from.id] = after[s.from.id] || []).push(s);
  });
  function rootOf(sale) {
    const seen = Object.create(null);
    let id = sale.id;
    while (byId[id] && byId[id].from && !seen[id]) { seen[id] = true; id = byId[id].from.id; }
    return id;
  }
  sales.forEach(function (s) {
    if (s.from && !s.voided) { const root = rootOf(s); alive[root] = (alive[root] || 0) + 1; }
  });
  return {
    next: function (sale) { return after[sale.id] || []; },
    twice: function (sale) { return !!sale.from && !sale.voided && alive[rootOf(sale)] > 1; }
  };
}

// ---------- 批發的結清 ----------
//
// sale.settle：{ paidAt 結清時間（null 是還沒結清）, at 這份紀錄什麼時候改的（各台以比較晚改的為準）, log 每一次的經過, asking 是 true 就是請款中（1.14.0 起） }。
// 沒有 asking 的未結清就是待請款：以前記的單、還沒更新的裝置改過的單都是這樣。
// log 的每一筆：{ at 時間, paid 這次收了多少（退貨單是負的）, back [{ n 第幾個品項（從 0 起）, q 這次退幾個 }] }。
// 1.8.0 可以在出貨單裡退貨、分次收款、差額不收；1.9.0 起退貨自己是一張單，只有已結清和未結清，back 一律是空的。
// 那時候存下來的單照舊要算對，所以下面還是照經過算；庫存也要知道每一次是什麼時候退的：盤點之後才退的，才要加回庫存。

// 這張單現在的帳：{ back 每個品項在單裡退了幾個, backQty 一共退幾個, backTotal 退貨金額, due 應收（合計 − 單裡退的）,
//   paid 已經收了多少, left 還差多少, waived 結清時不收了的差額 }。退貨單的 due、paid、left 是負的。
export function wholesaleBill(sale) {
  const back = sale.items.map(function () { return 0; });
  let paid = 0;
  sale.settle.log.forEach(function (one) {
    paid += one.paid;
    one.back.forEach(function (b) { back[b.n] += b.q; });
  });
  let backQty = 0;
  let backTotal = 0;
  sale.items.forEach(function (it, n) {
    backQty += back[n];
    backTotal += it.price * back[n];
  });
  const due = sale.total - backTotal;
  const gap = due - paid;
  const closed = sale.settle.paidAt !== null;
  return { back: back, backQty: backQty, backTotal: backTotal, due: due, paid: paid, left: closed ? 0 : gap, waived: closed ? gap : 0 };
}

// 改成 stage 這個狀態：算出新的收款紀錄。本來就是那個狀態，回傳原本的那一份。
export function settleNext(sale, stage, time) {
  const was = sale.settle;
  stageName(stage, isReturn(sale));   // 不認得的狀態在這裡就會出錯，不會存進去
  if (stage === stageOf(sale)) return was;
  const closed = stage === 'paid';
  // 一定比上一次改的晚：這台的時鐘比別台慢時，各台還是會採用這一次。
  const at = Math.max(time, was.at + 1);
  const made = function (log) {
    const next = { paidAt: closed ? time : null, at: at, log: log };
    if (stage === 'asking') next.asking = true;
    return next;
  };
  if (!closed && was.paidAt === null) return made(was.log);   // 待請款和請款中之間換，帳不變
  // 改回來：結清時（和之後）收的都拿掉；1.8.0 在那之前先收的、在單裡退的留著。
  const log = closed ? was.log : was.log.map(function (one) {
    return one.at < was.paidAt ? one : Object.assign({}, one, { paid: 0 });
  }).filter(function (one) { return one.paid !== 0 || one.back.length > 0; });
  const bill = wholesaleBill(Object.assign({}, sale, { settle: { paidAt: null, log: log } }));
  // 結清：還差的一次收完。改回來時不用收；但 1.8.0 結清之後又在單裡退貨的，先收的可能比應收多，多的要扣掉。
  const moved = closed || Math.abs(bill.paid) > Math.abs(bill.due) ? bill.left : 0;
  return made(moved === 0 ? log : log.concat([{ at: at, paid: moved, back: [] }]));
}

// 這筆算多少營業額、幾件：就是合計（退貨單是負的）；1.8.0 在出貨單裡退的、不收了的差額也扣掉。
export function saleNet(sale) {
  if (!isWholesale(sale)) return { total: sale.total, qty: sale.qty };
  const bill = wholesaleBill(sale);
  return { total: bill.due - bill.waived, qty: sale.qty - bill.backQty };
}

// ---------- 紀錄頁選日期（零售是結帳那天，批發是出貨日、退貨日） ----------
// 範圍是 { from, to }，頭尾兩天都算；空白是不限。

export function monthRange(day) {
  const from = monthStart(day);
  return { from: from, to: shiftDay(monthStart(shiftDay(from, 31)), -1) };
}

// 每個按鈕是哪幾天。出貨日可以選以後的，所以「本月」算到月底。
export function dateRange(kind, today) {
  if (kind === 'today') return { from: today, to: today };
  if (kind === 'yesterday') return { from: shiftDay(today, -1), to: shiftDay(today, -1) };
  if (kind === 'month') return monthRange(today);
  if (kind === 'last') return monthRange(shiftDay(monthStart(today), -1));
  return { from: '', to: '' };
}

// 這幾天剛好是 kinds 裡的哪一個按鈕；都不是就是空白。
export function rangeKind(range, today, kinds) {
  return kinds.filter(function (k) {
    const r = dateRange(k, today);
    return r.from === range.from && r.to === range.to;
  })[0] || '';
}

function isWholeMonth(range) {
  return range.from !== '' && range.from === monthStart(range.from) && range.to === monthRange(range.from).to;
}

// 前後一格：一天換一天，整個月換一個月；其他的（全部、自己選的一段）沒有前後，回傳 null。
export function stepRange(range, dir) {
  if (range.from === '') return null;
  if (range.from === range.to) return { from: shiftDay(range.from, dir), to: shiftDay(range.to, dir) };
  return isWholeMonth(range) ? monthRange(shiftDay(dir < 0 ? range.from : range.to, dir)) : null;
}

// 寫給人看的：'1 月 2 日 週六'、'2026 年 12 月'、'12 月 10 日 – 12 月 16 日，7 天'。不是今年的才寫年。
export function rangeText(range, today) {
  const num = function (day, at, size) { return parseInt(day.slice(at, at + size), 10); };
  const year = function (day) { return num(day, 0, 4) + ' 年 '; };
  const date = function (day) { return num(day, 5, 2) + ' 月 ' + num(day, 8, 2) + ' 日'; };
  const from = range.from;
  const to = range.to;
  if (isWholeMonth(range)) return year(from) + num(from, 5, 2) + ' 月';
  const thisYear = today.slice(0, 4);
  const first = (from.slice(0, 4) === thisYear && to.slice(0, 4) === thisYear ? '' : year(from)) + date(from);
  if (from === to) return first + ' 週' + '日一二三四五六'[new Date(num(from, 0, 4), num(from, 5, 2) - 1, num(from, 8, 2)).getDay()];
  return first + ' – ' + (from.slice(0, 4) === to.slice(0, 4) ? '' : year(to)) + date(to) + '，' + (daysBetween(from, to) + 1) + ' 天';
}

// 月曆上的格子：first 是那個月的 1 號；1 號之前（從星期日算起）補空白。
export function monthDays(first) {
  const cells = [];
  for (let n = new Date(parseInt(first.slice(0, 4), 10), parseInt(first.slice(5, 7), 10) - 1, 1).getDay(); n > 0; n--) cells.push('');
  for (let day = first; day <= monthRange(first).to; day = shiftDay(day, 1)) cells.push(day);
  return cells;
}

// 紀錄頁的公司清單：名稱找得到 query、狀態符合 filter（'all'、'owed' 未結清、'paid' 已結清、'todo' 待請款、'asking' 請款中；後兩種只有出貨）、出貨日或退貨日在 range 裡（沒給就不限），日期新的在前。
// 作廢的只出現在「全部」。回傳 { list, count, owed, back }：owed 是列出來的這些未結清的金額（出貨減掉退貨），
// back 是其中退貨的部分（負的），count 是筆數。
export function findWholesale(sales, query, filter, range) {
  const list = sales.filter(function (s) {
    if (!isWholesale(s) || !vendorNamed(s.wholesale.vendorName, query)) return false;
    if (range && ((range.from && s.wholesale.shipDay < range.from) || (range.to && s.wholesale.shipDay > range.to))) return false;
    if (filter === 'owed') return isOwed(s);
    if (filter === 'paid') return !s.voided && isSettled(s);
    return filter === 'all' || (!s.voided && !isReturn(s) && stageOf(s) === filter);
  }).sort(function (a, b) {
    return a.wholesale.shipDay === b.wholesale.shipDay ? b.time - a.time : (a.wholesale.shipDay < b.wholesale.shipDay ? 1 : -1);
  });
  const owing = list.filter(isOwed);
  const sum = function (some) { return some.reduce(function (n, s) { return n + wholesaleBill(s).left; }, 0); };
  return { list: list, count: owing.length, owed: sum(owing), back: sum(owing.filter(isReturn)) };
}

// 這家公司各品項出了幾個、退了幾個、店面還有幾個（出貨減退貨；店家賣掉幾個系統不知道，沒有扣）。作廢的不算。
// 自訂品項不列：沒有商品可以對，退貨時也拿它記少付的差額。名稱用現在的，商品刪掉了就用最近一張單上的。
// 回傳 { rows: [{ id, name, out, back, left }] 照品名排, out, back, left 合計件數, outMoney, backMoney 合計金額（照各張單上的單價）,
//   lastShip 最近的出貨日（沒有是空白）, perMonth }。
// perMonth：估計每 30 天賣多少 { qty, money }，當作再次補貨時前面的貨大致賣完了：最後一次出貨之前出的，扣掉到那天為止退的，除以第一次到最後一次隔的天數。
// 出貨不到 3 天，或前後不到 28 天，估不準，是 null。
export function vendorStock(sales, vendorId, products) {
  const names = Object.create(null);
  products.forEach(function (p) { names[p.id] = p.name; });
  const byId = Object.create(null);
  const moves = [];         // 每張單：{ day 日期, out, back 件數, outMoney, backMoney 金額 }
  sales.forEach(function (s) {
    if (!isWholesale(s) || s.voided || s.wholesale.vendorId !== vendorId) return;
    const inside = wholesaleBill(s).back;   // 1.8.0 在出貨單裡退的
    const day = s.wholesale.shipDay;
    const move = { day: day, out: 0, back: 0, outMoney: 0, backMoney: 0 };
    moves.push(move);
    s.items.forEach(function (it, n) {
      if (!it.productId) return;
      const row = byId[it.productId] || (byId[it.productId] = { id: it.productId, name: '', out: 0, back: 0, left: 0, at: -1 });
      if (s.time > row.at) { row.at = s.time; row.name = it.name; }
      const out = Math.max(it.qty, 0);
      const back = Math.max(-it.qty, 0) + inside[n];
      row.out += out;
      row.back += back;
      move.out += out;
      move.back += back;
      move.outMoney += out * it.price;
      move.backMoney += back * it.price;
    });
  });
  const sum = { rows: [], out: 0, back: 0, left: 0, outMoney: 0, backMoney: 0, lastShip: '', perMonth: null };
  Object.keys(byId).forEach(function (id) {
    const r = byId[id];
    const row = { id: id, name: names[id] || r.name, out: r.out, back: r.back, left: r.out - r.back };
    sum.rows.push(row);
    sum.out += row.out;
    sum.back += row.back;
    sum.left += row.left;
  });
  sum.rows.sort(byName);
  moves.forEach(function (m) {
    sum.outMoney += m.outMoney;
    sum.backMoney += m.backMoney;
  });
  const days = moves.filter(function (m) { return m.out > 0; }).map(function (m) { return m.day; }).sort();
  if (days.length === 0) return sum;
  const last = days[days.length - 1];
  const span = daysBetween(days[0], last);
  sum.lastShip = last;
  if (new Set(days).size >= 3 && span >= 28) {
    const pace = function (out, back) {
      const sold = moves.reduce(function (n, m) { return n + (m.day < last ? m[out] : 0) - (m.day <= last ? m[back] : 0); }, 0);
      return Math.round(Math.max(sold, 0) * 30 / span);
    };
    sum.perMonth = { qty: pace('out', 'back'), money: pace('outMoney', 'backMoney') };
  }
  return sum;
}

// ---------- 裝置名稱 ----------

export const DEVICE_NAME_MAX = 20;   // 裝置名稱最多幾個字（小程式也是這個數字）

// 把裝置名稱整理乾淨：換行變空白、去掉頭尾空白、最多 DEVICE_NAME_MAX 個字。不是文字或沒填回空字串。
export function cleanDeviceName(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DEVICE_NAME_MAX).trim();
}

// sign 為 -1 表示賣出扣庫存，+1 表示作廢回補。
export function stockChanges(items, sign) {
  const out = [];
  items.forEach(function (it) {
    if (it.productId === null || it.productId === undefined) return;
    const found = out.find(function (o) { return o.productId === it.productId; });
    if (found) found.delta += sign * it.qty;
    else out.push({ productId: it.productId, delta: sign * it.qty });
  });
  return out;
}

// ---------- 商品 ----------

export function validateProduct(input) {
  const errors = {};
  const name = str(input.name).trim();
  if (!name) errors.name = '請輸入品名';

  const price = parseAmount(input.price);
  if (price === null) errors.price = '牌價請輸入 0 以上的整數';

  let stock = null;
  const stockText = toHalfWidth(input.stock).trim();
  if (stockText !== '') {
    if (/^-?\d{1,7}$/.test(stockText) && Math.abs(parseInt(stockText, 10)) <= MAX_STOCK) {
      stock = parseInt(stockText, 10);
    } else {
      errors.stock = '庫存請輸入整數，不管庫存就留空白';
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors: errors,
    value: {
      barcode: toHalfWidth(input.barcode).trim(),
      name: name,
      price: price,
      category: str(input.category).trim(),
      stock: stock
    }
  };
}

export function findDuplicateBarcode(products, barcode, exceptId) {
  if (!barcode) return null;
  const found = products.find(function (p) { return p.barcode === barcode && p.id !== exceptId; });
  return found || null;
}

// 條碼 → 商品 的對照表（刷條碼時用）。
// 多台合併之後，可能有兩個商品用了同一個條碼：用比較晚修改的那一個；一樣晚就用排在前面的。
export function indexByBarcode(products) {
  const map = Object.create(null);   // 沒有原型，條碼是 constructor 之類的字也不會出錯
  products.forEach(function (p) {
    if (!p.barcode) return;
    const current = map[p.barcode];
    if (!current || (p.updatedAt || 0) > (current.updatedAt || 0)) map[p.barcode] = p;
  });
  return map;
}

// 被兩個以上商品共用的條碼：[{ barcode, products }]，各組裡比較晚修改的排前面（刷條碼時用的就是第一個）。
export function duplicateBarcodes(products) {
  const groups = Object.create(null);
  products.forEach(function (p) {
    if (!p.barcode) return;
    (groups[p.barcode] = groups[p.barcode] || []).push(p);
  });
  return Object.keys(groups).filter(function (code) { return groups[code].length > 1; }).map(function (code) {
    const list = groups[code].slice().sort(function (x, y) { return (y.updatedAt || 0) - (x.updatedAt || 0); });
    return { barcode: code, products: list };
  });
}

function byName(a, b) {
  return str(a.name).localeCompare(str(b.name), 'zh-Hant');
}

export function searchProducts(products, query, category) {
  const q = str(query).trim().toLowerCase();
  const cat = str(category);
  return products.filter(function (p) {
    if (cat && p.category !== cat) return false;
    if (!q) return true;
    return str(p.name).toLowerCase().indexOf(q) >= 0 ||
      str(p.barcode).toLowerCase().indexOf(q) >= 0 ||
      str(p.category).toLowerCase().indexOf(q) >= 0;
  }).sort(byName);
}

// 「選商品」的排列。order 是使用者自己排的商品編號清單：清單裡有的照清單順序排在前面，
// 其餘的（之後才新增的商品）照品名排在後面。order 不是陣列就當成沒排過。回傳新的陣列。
export function orderProducts(products, order) {
  const rank = Object.create(null);
  (Array.isArray(order) ? order : []).forEach(function (id, n) {
    if (!(id in rank)) rank[id] = n;   // 重複的編號以第一次出現的位置為準
  });
  const listed = [];
  const rest = [];
  products.forEach(function (p) { (p.id in rank ? listed : rest).push(p); });
  listed.sort(function (a, b) { return rank[a.id] - rank[b.id]; });
  return listed.concat(rest.sort(byName));
}

// 常用款（星號）：商品資料裡 star 剛好是 true 才算。在商品的編輯畫面勾選，跟著商品同步到每一台。
export function isStarred(product) {
  return !!product && product.star === true;
}

// 「選商品」裡常用款一律排在最前面：有星號的在前、其餘在後，兩邊各自維持傳進來的先後。回傳新的陣列。
export function starFirst(products) {
  return products.filter(isStarred).concat(products.filter(function (p) { return !isStarred(p); }));
}

// 調整位置之後要存的順序：畫面上排好的（shownIds）在前，沒列在畫面上的接在後面、彼此先後不變。
export function mergeOrder(shownIds, allIds) {
  const shown = Object.create(null);
  shownIds.forEach(function (id) { shown[id] = true; });
  return shownIds.concat(allIds.filter(function (id) { return !shown[id]; }));
}

export function categoriesOf(products) {
  const seen = {};
  const out = [];
  products.forEach(function (p) {
    const c = str(p.category).trim();
    if (c && !seen[c]) { seen[c] = true; out.push(c); }
  });
  return out.sort(function (a, b) { return a.localeCompare(b, 'zh-Hant'); });
}

// ---------- 店內自編條碼（EAN-13，20 開頭為店內用號段） ----------

export function ean13CheckDigit(first12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += parseInt(first12.charAt(i), 10) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10;
}

// deviceNo：多台共用時這台裝置的編號，放進條碼裡，兩台才不會產生同一個；沒連結是 0（和以前產生的一樣）。
export function makeInternalBarcode(seq, deviceNo) {
  const body = '20' + pad((deviceNo || 0) % 100, 2) + pad(seq, 8);
  return body + ean13CheckDigit(body);
}
