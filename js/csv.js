// CSV 的編碼與解析、各種匯出、商品匯入對應、每日彙總、備份格式。純邏輯，不碰畫面。

import { PAY_METHODS, dayKey, timeText, dateTimeText, monthStart, validateProduct, toHalfWidth } from './core.js';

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

export function productsCsv(products) {
  const rows = [['條碼', '品名', '售價', '分類', '庫存', '建立時間', '更新時間']];
  products.forEach(function (p) {
    rows.push([
      excelSafeCode(p.barcode),
      p.name,
      p.price,
      p.category,
      p.stock === null || p.stock === undefined ? '' : p.stock,
      p.createdAt ? dateTimeText(p.createdAt) : '',
      p.updatedAt ? dateTimeText(p.updatedAt) : ''
    ]);
  });
  return toCsv(rows);
}

export function salesDetailCsv(sales) {
  const rows = [['單號', '日期', '時間', '狀態', '付款方式', '條碼', '品名', '分類', '單價', '數量', '小計']];
  sales.forEach(function (s) {
    s.items.forEach(function (it) {
      rows.push([
        s.no, dayKey(s.time), timeText(s.time), statusText(s), s.payMethod,
        excelSafeCode(it.barcode), it.name, it.category, it.price, it.qty, it.subtotal
      ]);
    });
  });
  return toCsv(rows);
}

export function salesListCsv(sales) {
  const rows = [['單號', '日期', '時間', '狀態', '付款方式', '品項數', '件數', '合計', '實收', '找零']];
  sales.forEach(function (s) {
    rows.push([
      s.no, dayKey(s.time), timeText(s.time), statusText(s), s.payMethod,
      s.items.length, s.qty, s.total, s.paid, s.change
    ]);
  });
  return toCsv(rows);
}

export function dailySummary(sales) {
  const byDay = {};
  sales.forEach(function (s) {
    let d = byDay[s.day];
    if (!d) {
      d = byDay[s.day] = { day: s.day, count: 0, qty: 0, total: 0, byMethod: {}, voidCount: 0, voidTotal: 0 };
      PAY_METHODS.forEach(function (m) { d.byMethod[m] = 0; });
    }
    if (s.voided) {
      d.voidCount += 1;
      d.voidTotal += s.total;
      return;
    }
    d.count += 1;
    d.qty += s.qty;
    d.total += s.total;
    const method = PAY_METHODS.indexOf(s.payMethod) >= 0 ? s.payMethod : '其他';
    d.byMethod[method] += s.total;
  });
  return Object.keys(byDay).sort().map(function (k) { return byDay[k]; });
}

export function dailySummaryCsv(sales) {
  const rows = [['日期', '交易筆數', '銷售件數', '營業額'].concat(PAY_METHODS, ['作廢筆數', '作廢金額'])];
  dailySummary(sales).forEach(function (d) {
    rows.push([d.day, d.count, d.qty, d.total].concat(
      PAY_METHODS.map(function (m) { return d.byMethod[m]; }),
      [d.voidCount, d.voidTotal]
    ));
  });
  return toCsv(rows);
}

// ---------- 商品匯入 ----------

const EXAMPLE_PREFIX = '（範例）';

export function productTemplateCsv() {
  return toCsv([
    ['條碼', '品名', '售價', '分類', '庫存'],
    [excelSafeCode('2000000000015'), EXAMPLE_PREFIX + '帆布提袋', 350, '提袋', 10],
    ['', EXAMPLE_PREFIX + '客製商品，沒有條碼可留空，不管庫存也留空', 880, '客製', '']
  ]);
}

const HEADER_ALIASES = {
  barcode: ['條碼', '商品條碼', '條碼編號', 'barcode', 'code'],
  name: ['品名', '商品名稱', '名稱', '品項', 'name'],
  price: ['售價', '價格', '單價', '定價', 'price'],
  category: ['分類', '類別', 'category'],
  stock: ['庫存', '庫存數量', '數量', 'stock']
};

function findColumns(header) {
  const cols = { barcode: -1, name: -1, price: -1, category: -1, stock: -1 };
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

// rows 為 parseCsv 的結果；existing 為目前的商品。
// 回傳 { toAdd, toUpdate, errors: [{line, reason}], fatal }；line 為檔案中的列號（表頭是第 1 列）。
export function mapImportRows(rows, existing) {
  const result = { toAdd: [], toUpdate: [], errors: [], fatal: false };
  if (!rows || rows.length === 0) {
    result.fatal = true;
    result.errors.push({ line: 1, reason: '檔案是空的' });
    return result;
  }
  const cols = findColumns(rows[0]);
  const missing = [];
  if (cols.name < 0) missing.push('品名');
  if (cols.price < 0) missing.push('售價');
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
      result.toUpdate.push(updated);
    } else {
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

export function validateBackup(obj) {
  const bad = function (error) { return { ok: false, error: error }; };
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.app !== 'pos') {
    return bad('這不是本系統的備份檔');
  }
  if (obj.version !== 1) return bad('備份檔的版本比目前的程式新，請先更新程式');
  if (!Array.isArray(obj.products) || !Array.isArray(obj.sales)) return bad('備份檔內容不完整');
  // 還原進來的資料會直接顯示在畫面上，所以形狀不對的就整份拒絕。
  const productsOk = obj.products.every(function (p) {
    return p && typeof p.id === 'string' && typeof p.name === 'string' && Number.isInteger(p.price);
  });
  const salesOk = obj.sales.every(function (s) {
    return s && typeof s.id === 'string' && Array.isArray(s.items) && s.items.length > 0 &&
      typeof s.total === 'number' && typeof s.time === 'number' && typeof s.day === 'string';
  });
  if (!productsOk || !salesOk) return bad('備份檔內容不完整');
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
