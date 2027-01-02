// CSV 的編碼與解析、各種匯出、商品匯入對應、每日彙總、備份格式。純邏輯，不碰畫面。

import { PAY_METHODS, OLD_PAY_METHODS, ALL_PAY_METHODS, isDay, isWholesale, isReturn, isSettled, wholesaleBill, payMethodOf, dayKey, timeText, dateTimeText, monthStart, validateProduct, toHalfWidth, cleanLoc, cleanDeviceName, soldAt, cutOf } from './core.js';
import { isPromo } from './promo.js';

const BOM = '\uFEFF';

function str(v) {
  return v === null || v === undefined ? '' : String(v);
}

// ---------- 編碼 ----------

function csvEscape(value) {
  const s = str(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// Excel 直接開 CSV 時，長的純數字會變科學記號、開頭的 0 會被吃掉；
// 寫成 ="…" 可讓 Excel 當成文字顯示。
export function excelSafeCode(code) {
  const s = str(code);
  if (/^\d+$/.test(s) && (s.length > 11 || (s.length > 1 && s.charAt(0) === '0'))) {
    return '="' + s + '"';
  }
  return s;
}

export function toCsv(rows) {
  return BOM + rows.map(function (row) {
    return row.map(csvEscape).join(',');
  }).join('\r\n') + '\r\n';
}

// ---------- 解析 ----------

// 回傳二維字串陣列。空白列會保留（成為 ['']），列號才對得上 Excel。
export function parseCsv(text) {
  let s = str(text);
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let fieldStart = true;   // 引號只有出現在欄位開頭才是包覆符號
  let i = 0;
  const n = s.length;
  while (i < n) {
    const ch = s.charAt(i);
    if (inQuotes) {
      if (ch === '"') {
        if (s.charAt(i + 1) === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && fieldStart) { inQuotes = true; fieldStart = false; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; fieldStart = true; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s.charAt(i + 1) === '\n') i++;
      row.push(field); rows.push(row); row = []; field = ''; fieldStart = true; i++; continue;
    }
    field += ch; fieldStart = false; i++;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

// Excel 的「CSV（逗號分隔）」在繁體中文 Windows 是 Big5，「CSV UTF-8」才是 UTF-8。兩種都收。
export function decodeCsvBytes(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    text = new TextDecoder('big5').decode(bytes);
  }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return text;
}

export function normalizeBarcode(text) {
  let s = str(text).trim();
  const wrapped = /^="(.*)"$/.exec(s);
  if (wrapped) s = wrapped[1];
  s = s.replace(/^['\t]+/, '');
  return toHalfWidth(s).trim();
}

// ---------- 匯出 ----------

function statusText(sale) {
  return sale.voided ? '作廢' : '正常';
}

// 1.0.0 的交易沒有折扣、優惠與位置欄位：折扣當 0，其餘留空。1.4.1 以前的交易沒有裝置名稱：留空。
// 新欄位一律加在最後，原本的欄位位置不動。

function discountOf(record) {
  return Number.isInteger(record.discount) && record.discount > 0 ? record.discount : 0;
}

function promoNameOf(sale) {
  return sale.promo && typeof sale.promo.name === 'string' ? sale.promo.name : '';
}

// 緯度、經度、定位誤差（公尺）三欄；沒有位置就三欄都空白。
function locCells(loc) {
  const l = cleanLoc(loc);
  return l ? [l.lat, l.lng, l.acc === null ? '' : l.acc] : ['', '', ''];
}

const LOC_HEAD = ['緯度', '經度', '定位誤差(公尺)'];

// 開頭像公式的字（= + - @）前面補一個空白，Excel 才不會把它當成公式去算。
function nameCell(name) {
  return /^[=+\-@]/.test(name) ? ' ' + name : name;
}

// 是哪一台結帳的（1.4.1 起、裝置有名稱時才記；沒記的留空）。加在後面，原本的欄位位置不動。
const DEVICE_HEAD = ['裝置名稱'];

function deviceCell(sale) {
  return nameCell(cleanDeviceName(sale.deviceName));
}

// promos：優惠清單，用來把商品上的標記換成優惠名稱（可省略）。
export function productsCsv(products, promos) {
  const names = {};
  (promos || []).forEach(function (p) { names[p.id] = p.name; });
  const rows = [['條碼', '品名', '牌價', '分類', '庫存', '建立時間', '更新時間', '優惠']];
  products.forEach(function (p) {
    rows.push([
      excelSafeCode(p.barcode),
      p.name,
      p.price,
      p.category,
      p.stock === null || p.stock === undefined ? '' : p.stock,
      p.createdAt ? dateTimeText(p.createdAt) : '',
      p.updatedAt ? dateTimeText(p.updatedAt) : '',
      p.promoId && Object.prototype.hasOwnProperty.call(names, p.promoId) ? names[p.promoId] : ''
    ]);
  });
  return toCsv(rows);
}

// 批發的欄位：匯出的期間裡有批發才多出來，放在最後。零售的那幾列留空。退貨單的件數與金額是負的，加總就是淨額。
const WHOLESALE_HEAD = ['公司', '單別', '出貨/退貨日', '結清時間'];
// 1.8.0 可以在出貨單裡退貨、差額不收：匯出的期間裡有這種單才多這兩欄。實際的金額 ＝ 合計 − 退貨金額 − 少收。
const INSIDE_HEAD = ['退貨金額', '少收'];

function hasInside(sale) {
  if (!isWholesale(sale)) return false;
  const bill = wholesaleBill(sale);
  return bill.backQty !== 0 || bill.waived !== 0;
}

function wholesaleCells(sale, inside) {
  const head = inside ? WHOLESALE_HEAD.concat(INSIDE_HEAD) : WHOLESALE_HEAD;
  if (!isWholesale(sale)) return head.map(function () { return ''; });
  const bill = wholesaleBill(sale);
  return [nameCell(sale.wholesale.vendorName), isReturn(sale) ? '退貨' : '出貨', sale.wholesale.shipDay,
    isSettled(sale) ? dateTimeText(sale.settle.paidAt) : ''].concat(inside ? [bill.backTotal, bill.waived] : []);
}

export function salesDetailCsv(sales) {
  const inside = sales.some(hasInside);
  const rows = [['單號', '日期', '時間', '狀態', '付款方式', '條碼', '品名', '分類', '單價', '數量', '小計',
    '折扣', '折後小計', '優惠'].concat(LOC_HEAD, DEVICE_HEAD, inside ? ['退貨數量'] : [])];
  sales.forEach(function (s) {
    const back = isWholesale(s) ? wholesaleBill(s).back : [];
    s.items.forEach(function (it, n) {
      const off = discountOf(it);
      rows.push([
        s.no, dayKey(soldAt(s)), timeText(soldAt(s)), statusText(s), s.payMethod,
        excelSafeCode(it.barcode), it.name, it.category, it.price, it.qty, it.subtotal,
        off, it.subtotal - off, off > cutOf(it) ? promoNameOf(s) : ''
      ].concat(locCells(it.loc), [deviceCell(s)], inside ? [isWholesale(s) ? back[n] : ''] : []));
    });
  });
  return toCsv(rows);
}

// 匯出的期間裡有折讓時，最後多一欄「折讓」：「折扣」裡面折讓佔多少。
// 「合計」是實際收的金額（折扣後）；折扣前的金額另列在「原價合計」。
export function salesListCsv(sales) {
  const ws = sales.some(isWholesale);
  const inside = sales.some(hasInside);
  const cuts = sales.some(function (s) { return cutOf(s) > 0; });
  const rows = [['單號', '日期', '時間', '狀態', '付款方式', '品項數', '件數', '合計', '實收', '找零',
    '原價合計', '折扣', '優惠'].concat(LOC_HEAD, DEVICE_HEAD, ws ? WHOLESALE_HEAD : [], inside ? INSIDE_HEAD : [], cuts ? ['折讓'] : [])];
  sales.forEach(function (s) {
    const off = discountOf(s);
    rows.push([
      s.no, dayKey(soldAt(s)), timeText(soldAt(s)), statusText(s), s.payMethod,
      s.items.length, s.qty, s.total, isWholesale(s) ? wholesaleBill(s).paid : s.paid, s.change,
      s.total + off, off, off > 0 ? promoNameOf(s) : ''
    ].concat(locCells(s.loc), [deviceCell(s)], ws ? wholesaleCells(s, inside) : [], cuts ? [cutOf(s)] : []));
  });
  return toCsv(rows);
}

// 只算零售（1.16.0 起）：批發看的是出貨日，切到批發在紀錄頁看。
export function dailySummary(sales) {
  const byDay = {};
  sales.filter(function (s) { return !isWholesale(s); }).forEach(function (s) {
    let d = byDay[s.day];
    if (!d) {
      d = byDay[s.day] = { day: s.day, count: 0, qty: 0, total: 0, byMethod: {}, voidCount: 0, voidTotal: 0, discount: 0 };
      ALL_PAY_METHODS.forEach(function (m) { d.byMethod[m] = 0; });
    }
    if (s.voided) {
      d.voidCount += 1;
      d.voidTotal += s.total;
      return;
    }
    d.count += 1;
    d.qty += s.qty;
    d.total += s.total;
    d.discount += discountOf(s);
    d.byMethod[payMethodOf(s.payMethod)] += s.total;
  });
  return Object.keys(byDay).sort().map(function (k) { return byDay[k]; });
}

// 整段期間合成一份，欄位和一天的一樣；沒有零售交易是 undefined。
export function periodSummary(sales) {
  return dailySummary(sales.map(function (s) { return Object.assign({}, s, { day: '' }); }))[0];
}

export function dailySummaryCsv(sales) {
  const days = dailySummary(sales);
  // 以前的付款方式：匯出的期間裡有金額才列出那一欄，這樣各欄加起來一定等於營業額。
  const methods = PAY_METHODS.concat(OLD_PAY_METHODS.filter(function (m) {
    return days.some(function (d) { return d.byMethod[m] !== 0; });
  }));
  const rows = [['日期', '交易筆數', '銷售件數', '營業額'].concat(methods, ['作廢筆數', '作廢金額', '折扣合計'])];
  days.forEach(function (d) {
    rows.push([d.day, d.count, d.qty, d.total].concat(
      methods.map(function (m) { return d.byMethod[m]; }),
      [d.voidCount, d.voidTotal, d.discount]
    ));
  });
  return toCsv(rows);
}

// ---------- 商品匯入 ----------

const EXAMPLE_PREFIX = '（範例）';

export function productTemplateCsv() {
  return toCsv([
    ['條碼', '品名', '牌價', '分類', '庫存', '優惠'],
    [excelSafeCode('2000000000015'), EXAMPLE_PREFIX + '帆布提袋', 350, '提袋', 10, ''],
    ['', EXAMPLE_PREFIX + '客製商品，沒有條碼可留空，不管庫存也留空；優惠欄填優惠名稱，不參加就留空', 880, '客製', '', '']
  ]);
}

const HEADER_ALIASES = {
  barcode: ['條碼', '商品條碼', '條碼編號', 'barcode', 'code'],
  name: ['品名', '商品名稱', '名稱', '品項', 'name'],
  price: ['牌價', '售價', '價格', '單價', '定價', 'price'],
  category: ['分類', '類別', 'category'],
  stock: ['庫存', '庫存數量', '數量', 'stock'],
  promo: ['優惠', '優惠名稱', 'promo']
};

function findColumns(header) {
  const cols = { barcode: -1, name: -1, price: -1, category: -1, stock: -1, promo: -1 };
  header.forEach(function (cell, index) {
    const h = str(cell).replace(/^\uFEFF/, '').replace(/\s+/g, '').toLowerCase();
    Object.keys(HEADER_ALIASES).forEach(function (field) {
      if (cols[field] < 0 && HEADER_ALIASES[field].indexOf(h) >= 0) cols[field] = index;
    });
  });
  return cols;
}

function cleanPrice(text) {
  return toHalfWidth(text).trim().replace(/^(nt\$|ntd|\$|＄)\s*/i, '').replace(/\.0+$/, '');
}

// rows 為 parseCsv 的結果；existing 為目前的商品；promos 為優惠清單（可省略）。
// 回傳 { toAdd, toUpdate, errors: [{line, reason}], fatal }；line 為檔案中的列號（表頭是第 1 列）。
// 檔案有「優惠」欄時：填優惠名稱就標記，留空就取消標記；沒有這一欄就不動商品原本的標記。
export function mapImportRows(rows, existing, promos) {
  const result = { toAdd: [], toUpdate: [], errors: [], fatal: false };
  const promoIdByName = {};
  (promos || []).forEach(function (p) { promoIdByName[p.name] = p.id; });
  if (!rows || rows.length === 0) {
    result.fatal = true;
    result.errors.push({ line: 1, reason: '檔案是空的' });
    return result;
  }
  const cols = findColumns(rows[0]);
  const missing = [];
  if (cols.name < 0) missing.push('品名');
  if (cols.price < 0) missing.push('牌價');
  if (missing.length > 0) {
    result.fatal = true;
    result.errors.push({ line: 1, reason: '第一列找不到「' + missing.join('」「') + '」欄位' });
    return result;
  }

  const seenBarcode = {};
  const seenName = {};
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const line = i + 1;
    const cell = function (index) { return index >= 0 && index < row.length ? str(row[index]) : ''; };
    if (row.every(function (c) { return str(c).trim() === ''; })) continue;

    const name = cell(cols.name).trim();
    if (name.indexOf(EXAMPLE_PREFIX) === 0) continue;

    const barcode = normalizeBarcode(cell(cols.barcode));
    if (/^\d+(\.\d+)?e\+?\d+$/i.test(barcode)) {
      result.errors.push({ line: line, reason: '條碼被 Excel 改成科學記號（' + barcode + '），請把該欄設成文字格式後重新存檔' });
      continue;
    }

    const checked = validateProduct({
      barcode: barcode,
      name: name,
      price: cleanPrice(cell(cols.price)),
      category: cell(cols.category),
      stock: cell(cols.stock)
    });
    if (!checked.ok) {
      const reasons = Object.keys(checked.errors).map(function (k) { return checked.errors[k]; });
      result.errors.push({ line: line, reason: reasons.join('；') });
      continue;
    }
    const value = checked.value;

    let promoId;   // undefined 表示檔案沒有「優惠」欄
    if (cols.promo >= 0) {
      const promoName = cell(cols.promo).trim();
      if (promoName === '') {
        promoId = null;
      } else if (Object.prototype.hasOwnProperty.call(promoIdByName, promoName)) {
        promoId = promoIdByName[promoName];
      } else {
        result.errors.push({ line: line, reason: '找不到名稱是「' + promoName + '」的優惠' });
        continue;
      }
    }

    let match = null;
    if (value.barcode) {
      if (seenBarcode[value.barcode]) {
        result.errors.push({ line: line, reason: '條碼 ' + value.barcode + ' 在檔案裡重複出現' });
        continue;
      }
      seenBarcode[value.barcode] = true;
      match = existing.find(function (p) { return p.barcode === value.barcode; }) || null;
    } else {
      if (seenName[value.name]) {
        result.errors.push({ line: line, reason: '沒有條碼的「' + value.name + '」在檔案裡重複出現' });
        continue;
      }
      seenName[value.name] = true;
      match = existing.find(function (p) { return !p.barcode && p.name === value.name; }) || null;
    }

    if (match) {
      const updated = Object.assign({}, match, { name: value.name, price: value.price });
      if (cols.category >= 0) updated.category = value.category;
      if (cols.stock >= 0) updated.stock = value.stock;
      if (promoId !== undefined) updated.promoId = promoId;
      result.toUpdate.push(updated);
    } else {
      if (promoId !== undefined) value.promoId = promoId;
      result.toAdd.push(value);
    }
  }
  return result;
}

// ---------- 備份 ----------

export function buildBackup(data) {
  return {
    app: 'pos',
    version: 1,
    exportedAt: data.exportedAt,
    products: data.products,
    sales: data.sales,
    meta: data.meta || []
  };
}

function absent(v) {
  return v === undefined || v === null;
}

function amountOk(v) {
  return v === undefined || (Number.isInteger(v) && v >= 0);
}

function locOk(v) {
  return absent(v) || cleanLoc(v) !== null;
}

// 商品與交易的形狀檢查：還原備份、套用別台傳來的資料時共用。
// 折扣、優惠、位置是 1.1.0 才有的欄位，舊資料沒有也可以。
export function isProductRecord(p) {
  return !!p && typeof p === 'object' && typeof p.id === 'string' && typeof p.name === 'string' && Number.isInteger(p.price) &&
    (absent(p.promoId) || typeof p.promoId === 'string') &&
    (p.vendorPrices === undefined || (!!p.vendorPrices && typeof p.vendorPrices === 'object' && !Array.isArray(p.vendorPrices)));
}

// 改過日期的經過（1.17.0 起）：沒改過的沒有。
function daysOk(days) {
  return days === undefined || (Array.isArray(days) && days.every(function (one) {
    return !!one && Number.isInteger(one.at) && one.at >= 1 && isDay(one.from) && isDay(one.to);
  }));
}

// 改過的交易是從哪一筆改來的（1.17.0 起）：沒改過的沒有。
function fromOk(from) {
  return absent(from) || (typeof from === 'object' && typeof from.id === 'string' && typeof from.no === 'string' &&
    Number.isInteger(from.time) && Number.isInteger(from.at));
}

// 批發的欄位（1.8.0 起）：零售的交易沒有；有的話要完整。
function wholesaleOk(s) {
  if (s.wholesale === undefined && s.settle === undefined) return true;
  const w = s.wholesale;
  const p = s.settle;
  const whole = function (v) { return Number.isInteger(v); };
  const shaped = !!w && typeof w === 'object' && typeof w.vendorId === 'string' && typeof w.vendorName === 'string' && isDay(w.shipDay) &&
    !!p && typeof p === 'object' && whole(p.at) && p.at >= 1 && (p.paidAt === null || whole(p.paidAt)) &&
    daysOk(w.days) && Array.isArray(p.log) && p.log.every(function (one) {
      return !!one && whole(one.at) && one.at >= 1 && whole(one.paid) &&
        Array.isArray(one.back) && one.back.every(function (b) { return !!b && whole(b.n) && whole(b.q) && !!s.items[b.n]; });
    });
  // 出貨單的數量都是正的，退貨單（1.9.0 起）都是負的，不會混在一張裡。
  const sign = isReturn(s) ? -1 : 1;
  if (!shaped || !s.items.every(function (it) { return !!it && whole(it.price) && whole(it.qty) && it.qty * sign > 0; })) return false;
  // 帳要對得起來：單裡退的不比出貨多（退貨單不會再退），收的不比應收多。
  const bill = wholesaleBill(s);
  return bill.paid * sign >= 0 && bill.paid * sign <= bill.due * sign &&
    bill.back.every(function (q, n) { return q >= 0 && q <= Math.max(0, s.items[n].qty); });
}

export function isSaleRecord(s) {
  return !!s && typeof s === 'object' && typeof s.id === 'string' && Array.isArray(s.items) && s.items.length > 0 &&
    typeof s.total === 'number' && typeof s.time === 'number' && typeof s.day === 'string' &&
    amountOk(s.discount) && amountOk(s.cut) && amountOk(isReturn(s) ? -s.subtotal : s.subtotal) && locOk(s.loc) && wholesaleOk(s) && fromOk(s.from) &&
    (absent(s.promo) || (typeof s.promo === 'object' && typeof s.promo.name === 'string')) &&
    s.items.every(function (it) {
      return !!it && amountOk(it.discount) && amountOk(it.cut) && amountOk(it.gift) && locOk(it.loc);
    });
}

export function validateBackup(obj) {
  const bad = function (error) { return { ok: false, error: error }; };
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.app !== 'pos') {
    return bad('這不是本系統的備份檔');
  }
  if (obj.version !== 1) return bad('備份檔的版本比目前的程式新，請先更新程式');
  if (!Array.isArray(obj.products) || !Array.isArray(obj.sales)) return bad('備份檔內容不完整');
  if (obj.meta !== undefined && !Array.isArray(obj.meta)) return bad('備份檔內容不完整');
  // 還原進來的資料會直接顯示在畫面上、拿來算錢，所以形狀不對的就整份拒絕。
  // 折扣、優惠、位置是 1.1.0 才有的欄位，舊備份沒有也可以。
  const productsOk = obj.products.every(isProductRecord);
  const salesOk = obj.sales.every(isSaleRecord);
  const metaOk = (obj.meta || []).every(function (m) {
    if (!m || m.key !== 'promos') return true;
    return Array.isArray(m.value) && m.value.every(isPromo);
  });
  if (!productsOk || !salesOk || !metaOk) return bad('備份檔內容不完整');
  return { ok: true, error: '' };
}

// ---------- 匯出期間與檔名 ----------

// kind：'today'、'month'、'all'、'custom'。回傳 { from, to, error }；全部期間的 from 與 to 為 null。
export function resolveRange(kind, today, customFrom, customTo) {
  if (kind === 'today') return { from: today, to: today, error: '' };
  if (kind === 'month') return { from: monthStart(today), to: today, error: '' };
  if (kind === 'all') return { from: null, to: null, error: '' };
  const isDay = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(str(v)); };
  if (!isDay(customFrom) || !isDay(customTo)) return { from: null, to: null, error: '請選擇起日與迄日' };
  if (customFrom > customTo) return { from: null, to: null, error: '起日不能晚於迄日' };
  return { from: customFrom, to: customTo, error: '' };
}

export function exportFileName(title, range) {
  const compact = function (day) { return day.replace(/-/g, ''); };
  let span = '全部';
  if (range.from && range.to) {
    span = range.from === range.to ? compact(range.from) : compact(range.from) + '-' + compact(range.to);
  }
  return title + '_' + span + '.csv';
}

export function backupFileName(ms) {
  return 'POS備份_' + dayKey(ms).replace(/-/g, '') + '-' + timeText(ms).slice(0, 5).replace(':', '') + '.json';
}

// ---------- 備份提醒 ----------

const BACKUP_REMIND_MS = 7 * 24 * 60 * 60 * 1000;

// lastBackupAt：上次備份時間（沒備份過為 null）；saleTimes：所有交易的時間。
// 上次備份（或最早一筆交易）已超過 7 天，且之後有新交易，就該提醒。
export function backupDue(lastBackupAt, saleTimes, now) {
  const since = lastBackupAt || 0;
  const fresh = saleTimes.filter(function (t) { return t > since; });
  if (fresh.length === 0) return false;
  const start = lastBackupAt || Math.min.apply(null, fresh);
  return now - start > BACKUP_REMIND_MS;
}
