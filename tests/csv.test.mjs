process.env.TZ = 'Asia/Taipei';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  excelSafeCode, toCsv, parseCsv, decodeCsvBytes, normalizeBarcode,
  productsCsv, salesDetailCsv, salesListCsv, dailySummary, periodSummary, dailySummaryCsv,
  productTemplateCsv, mapImportRows, buildBackup, validateBackup,
  resolveRange, exportFileName, backupFileName, backupDue
} from '../js/csv.js';

const BOM = '\uFEFF';
const at = (y, mo, d, h, mi, s) => new Date(y, mo - 1, d, h, mi, s).getTime();

// ---------- 編碼與解析 ----------

test('toCsv 以 BOM 開頭、CRLF 換行，特殊字元加引號', () => {
  assert.equal(
    toCsv([['品名', '售價'], ['提袋, "紅"\n大', 350]]),
    BOM + '品名,售價\r\n"提袋, ""紅""\n大",350\r\n'
  );
});

test('toCsv 把 null 與 undefined 輸出成空欄', () => {
  assert.equal(toCsv([['a', null, undefined, 0]]), BOM + 'a,,,0\r\n');
});

test('parseCsv 還原含逗號、引號、換行的欄位', () => {
  const text = BOM + '品名,售價\r\n"提袋, ""紅""\n大",350\r\n';
  assert.deepEqual(parseCsv(text), [['品名', '售價'], ['提袋, "紅"\n大', '350']]);
});

test('parseCsv 接受 LF 換行與沒有結尾換行的檔案', () => {
  assert.deepEqual(parseCsv('a,b\nc,d'), [['a', 'b'], ['c', 'd']]);
});

test('parseCsv 保留中間的空白列，列號才對得上 Excel', () => {
  assert.deepEqual(parseCsv('a,b\r\n\r\nc,d\r\n'), [['a', 'b'], [''], ['c', 'd']]);
});

test('parseCsv 只把欄位開頭的引號當成包覆符號，欄位中間的引號照原樣保留', () => {
  // 有些系統匯出時直接寫 ="0123"（沒有再包一層引號），要能原樣讀進來
  assert.deepEqual(parseCsv('="0123",提袋\r\n5" 盤,x'), [['="0123"', '提袋'], ['5" 盤', 'x']]);
});

test('parseCsv 空字串回空陣列', () => {
  assert.deepEqual(parseCsv(''), []);
});

test('excelSafeCode 保護會被 Excel 改寫的純數字條碼', () => {
  assert.equal(excelSafeCode('4710000000001'), '="4710000000001"');
  assert.equal(excelSafeCode('0123'), '="0123"');
  assert.equal(excelSafeCode('A-12'), 'A-12');
  assert.equal(excelSafeCode('12345'), '12345');
  assert.equal(excelSafeCode(''), '');
  assert.equal(excelSafeCode('0'), '0');
});

test('normalizeBarcode 去掉 Excel 保護外殼、前導符號與空白', () => {
  assert.equal(normalizeBarcode('="4710000000001"'), '4710000000001');
  assert.equal(normalizeBarcode("'0123"), '0123');
  assert.equal(normalizeBarcode('\t4710000000001 '), '4710000000001');
  assert.equal(normalizeBarcode('  RB-01  '), 'RB-01');
  assert.equal(normalizeBarcode(null), '');
});

test('decodeCsvBytes 讀得懂 Excel 另存的 Big5 檔（審查重點 1）', () => {
  // 「條碼,品名,售價\r\n,手工香皂,880\r\n」的 Big5 位元組（由 Python 另行產生）
  const big5 = new Uint8Array([
    0xB1, 0xF8, 0xBD, 0x58, 0x2C, 0xAB, 0x7E, 0xA6, 0x57, 0x2C, 0xB0, 0xE2, 0xBB, 0xF9, 0x0D, 0x0A,
    0x2C, 0xA4, 0xE2, 0xA4, 0x75, 0xAD, 0xBB, 0xA8, 0x6D, 0x2C, 0x38, 0x38, 0x30, 0x0D, 0x0A
  ]);
  assert.equal(decodeCsvBytes(big5), '條碼,品名,售價\r\n,手工香皂,880\r\n');
});

test('decodeCsvBytes 讀 UTF-8 並去掉 BOM', () => {
  // 「BOM 品名,售價\r\n提袋,350\r\n」的 UTF-8 位元組
  const utf8 = new Uint8Array([
    0xEF, 0xBB, 0xBF, 0xE5, 0x93, 0x81, 0xE5, 0x90, 0x8D, 0x2C, 0xE5, 0x94, 0xAE, 0xE5, 0x83, 0xB9, 0x0D, 0x0A,
    0xE6, 0x8F, 0x90, 0xE8, 0xA2, 0x8B, 0x2C, 0x33, 0x35, 0x30, 0x0D, 0x0A
  ]);
  assert.equal(decodeCsvBytes(utf8), '品名,售價\r\n提袋,350\r\n');
});

// ---------- 匯出 ----------

const PRODUCTS = [
  { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: at(2026, 12, 1, 9, 0, 0), updatedAt: at(2026, 12, 29, 14, 5, 6) },
  { id: 'c', barcode: '', name: '木質杯墊', category: '餐桌', price: 150, stock: null, createdAt: at(2026, 12, 2, 10, 30, 0), updatedAt: at(2026, 12, 2, 10, 30, 0) }
];

const SALE_1 = {
  id: 's1', no: '20261228-0001', time: at(2026, 12, 28, 10, 15, 0), day: '2026-12-28',
  items: [
    { productId: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, qty: 2, subtotal: 700 },
    { productId: null, barcode: '', name: '客製禮盒', category: '', price: 1200, qty: 1, subtotal: 1200 }
  ],
  total: 1900, qty: 3, payMethod: '現金', paid: 2000, change: 100, voided: false, voidedAt: null
};
const SALE_2 = {
  id: 's2', no: '20261229-0001', time: at(2026, 12, 29, 11, 0, 5), day: '2026-12-29',
  items: [{ productId: 'c', barcode: '', name: '木質杯墊', category: '餐桌', price: 150, qty: 4, subtotal: 600 }],
  total: 600, qty: 4, payMethod: '轉帳', paid: 600, change: 0, voided: false, voidedAt: null
};
const SALE_3_VOID = {
  id: 's3', no: '20261229-0002', time: at(2026, 12, 29, 16, 45, 30), day: '2026-12-29',
  items: [{ productId: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, qty: 1, subtotal: 350 }],
  total: 350, qty: 1, payMethod: '現金', paid: 500, change: 150, voided: true, voidedAt: at(2026, 12, 29, 16, 50, 0)
};
const SALES = [SALE_1, SALE_2, SALE_3_VOID];

// 以上三筆是 1.0.0 的樣子（沒有折扣與位置欄位）。這一筆是 1.1.0 起的樣子。
const SALE_4_PROMO = {
  id: 's4', no: '20261230-0001', time: at(2026, 12, 30, 9, 30, 0), day: '2026-12-30',
  items: [
    {
      productId: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, qty: 2, subtotal: 700,
      discount: 0, gift: 0, loc: { lat: 24.123457, lng: 120.765432, acc: 12 }
    },
    {
      productId: 'c', barcode: '', name: '木質杯墊', category: '餐桌', price: 150, qty: 1, subtotal: 150,
      discount: 150, gift: 1, loc: { lat: 24.123999, lng: 120.765001, acc: null }
    }
  ],
  subtotal: 850, discount: 150, total: 700, qty: 3,
  promo: { id: 'p1', name: '買二送一', type: 'bxgy', text: '買 2 送 1' },
  payMethod: '現金', paid: 700, change: 0, loc: { lat: 24.123457, lng: 120.765432, acc: 12 },
  voided: false, voidedAt: null
};

const PROMOS = [
  { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 1, updatedAt: 1 },
  { id: 'p2', name: '全館 9 折', type: 'percent', scope: 'all', pay: 90, createdAt: 2, updatedAt: 2 }
];

const DETAIL_HEAD = '單號,日期,時間,狀態,付款方式,條碼,品名,分類,單價,數量,小計,折扣,折後小計,優惠,緯度,經度,定位誤差(公尺),裝置名稱\r\n';
const LIST_HEAD = '單號,日期,時間,狀態,付款方式,品項數,件數,合計,實收,找零,原價合計,折扣,優惠,緯度,經度,定位誤差(公尺),裝置名稱\r\n';

test('productsCsv 輸出表頭與每個商品一列，長條碼受保護、不管庫存者留空', () => {
  assert.equal(
    productsCsv(PRODUCTS),
    BOM +
    '條碼,品名,牌價,分類,庫存,建立時間,更新時間,優惠\r\n' +
    '"=""4710000000001""",帆布提袋,350,提袋,5,2026-12-01 09:00:00,2026-12-29 14:05:06,\r\n' +
    ',木質杯墊,150,餐桌,,2026-12-02 10:30:00,2026-12-02 10:30:00,\r\n'
  );
});

test('productsCsv 的「優惠」欄填優惠名稱；優惠已經不在或沒標記就留空', () => {
  const products = [
    Object.assign({}, PRODUCTS[0], { promoId: 'p1' }),
    Object.assign({}, PRODUCTS[1], { promoId: 'gone' })
  ];
  const rows = parseCsv(productsCsv(products, PROMOS));
  assert.deepEqual(rows.map(r => r[7]), ['優惠', '買二送一', '']);
});

test('salesDetailCsv 每個品項一列，作廢交易標示「作廢」', () => {
  assert.equal(
    salesDetailCsv(SALES),
    BOM +
    DETAIL_HEAD +
    '20261228-0001,2026-12-28,10:15:00,正常,現金,"=""4710000000001""",帆布提袋,提袋,350,2,700,0,700,,,,,\r\n' +
    '20261228-0001,2026-12-28,10:15:00,正常,現金,,客製禮盒,,1200,1,1200,0,1200,,,,,\r\n' +
    '20261229-0001,2026-12-29,11:00:05,正常,轉帳,,木質杯墊,餐桌,150,4,600,0,600,,,,,\r\n' +
    '20261229-0002,2026-12-29,16:45:30,作廢,現金,"=""4710000000001""",帆布提袋,提袋,350,1,350,0,350,,,,,\r\n'
  );
});

test('salesDetailCsv 有折扣與位置的交易：折扣、折後小計、優惠名稱、緯度、經度、誤差', () => {
  assert.equal(
    salesDetailCsv([SALE_4_PROMO]),
    BOM +
    DETAIL_HEAD +
    '20261230-0001,2026-12-30,09:30:00,正常,現金,"=""4710000000001""",帆布提袋,提袋,350,2,700,0,700,,24.123457,120.765432,12,\r\n' +
    '20261230-0001,2026-12-30,09:30:00,正常,現金,,木質杯墊,餐桌,150,1,150,150,0,買二送一,24.123999,120.765001,,\r\n'
  );
});

test('salesListCsv 每筆交易一列', () => {
  assert.equal(
    salesListCsv(SALES),
    BOM +
    LIST_HEAD +
    '20261228-0001,2026-12-28,10:15:00,正常,現金,2,3,1900,2000,100,1900,0,,,,,\r\n' +
    '20261229-0001,2026-12-29,11:00:05,正常,轉帳,1,4,600,600,0,600,0,,,,,\r\n' +
    '20261229-0002,2026-12-29,16:45:30,作廢,現金,1,1,350,500,150,350,0,,,,,\r\n'
  );
});

test('salesListCsv 有折扣與位置的交易：合計是實收的金額，另列原價合計與折扣', () => {
  assert.equal(
    salesListCsv([SALE_4_PROMO]),
    BOM +
    LIST_HEAD +
    '20261230-0001,2026-12-30,09:30:00,正常,現金,2,3,700,700,0,850,150,買二送一,24.123457,120.765432,12,\r\n'
  );
});

test('交易清單與銷售明細的最後一欄是「裝置名稱」：記了是哪一台結帳的就填，沒記的（舊交易、沒連結）留空', () => {
  const named = Object.assign({}, SALES[0], { deviceName: '櫃台平板' });
  const list = parseCsv(salesListCsv([named, SALES[1]]));
  assert.equal(list[0][list[0].length - 1], '裝置名稱');
  assert.deepEqual(list.slice(1).map((r) => r[r.length - 1]), ['櫃台平板', '']);
  assert.equal(list[0].length, 17);
  list.forEach((r) => assert.equal(r.length, 17));
  const detail = parseCsv(salesDetailCsv([named, SALES[1]]));
  assert.equal(detail[0][detail[0].length - 1], '裝置名稱');
  assert.deepEqual(detail.slice(1).map((r) => r[r.length - 1]), ['櫃台平板', '櫃台平板', '']);
  detail.forEach((r) => assert.equal(r.length, 18));
  // 原本的欄位位置都沒動。
  assert.deepEqual(list[0].slice(0, 16), LIST_HEAD.trim().split(',').slice(0, 16));
  assert.deepEqual(detail[0].slice(0, 17), DETAIL_HEAD.trim().split(',').slice(0, 17));
});

test('「裝置名稱」欄：名稱裡有逗號、引號照常包起來；開頭像公式的補一個空白；不是文字的當成沒有', () => {
  const sale = (name) => Object.assign({}, SALES[1], { deviceName: name });
  const cell = (name) => { const rows = parseCsv(salesListCsv([sale(name)])); return rows[1][rows[1].length - 1]; };
  assert.equal(cell('一樓, "A" 櫃'), '一樓, "A" 櫃');
  ['=HYPERLINK("x")', '+1', '-1', '@a'].forEach((risky) => assert.equal(cell(risky), ' ' + risky));
  assert.equal(cell('  門口\n那台 '), '門口 那台');
  [123, null, undefined, {}, ''].forEach((bad) => assert.equal(cell(bad), ''));
  const detail = parseCsv(salesDetailCsv([sale('=1+1')]));
  assert.equal(detail[1][detail[1].length - 1], ' =1+1');
});

test('dailySummary 依日期彙總，作廢不計入營業額但另外計數', () => {
  assert.deepEqual(dailySummary([SALE_3_VOID, SALE_2, SALE_1]), [
    {
      day: '2026-12-28', count: 1, qty: 3, total: 1900,
      byMethod: { '現金': 1900, '轉帳': 0, 'LINE Pay': 0, '台灣Pay': 0, '批發': 0, '行動支付': 0, '信用卡': 0, '其他': 0 },
      voidCount: 0, voidTotal: 0, discount: 0
    },
    {
      day: '2026-12-29', count: 1, qty: 4, total: 600,
      byMethod: { '現金': 0, '轉帳': 600, 'LINE Pay': 0, '台灣Pay': 0, '批發': 0, '行動支付': 0, '信用卡': 0, '其他': 0 },
      voidCount: 1, voidTotal: 350, discount: 0
    }
  ]);
});

test('dailySummary 加總當天的折扣，作廢的交易不算', () => {
  const day = (id, discount, voided) => Object.assign({}, SALE_4_PROMO, {
    id: id, discount: discount, subtotal: 850, total: 850 - discount, voided: voided
  });
  const summary = dailySummary([day('x', 150, false), day('y', 100, false), day('z', 50, true)]);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].discount, 250);
  assert.equal(summary[0].total, 700 + 750);
  assert.equal(summary[0].voidTotal, 800);
});

test('periodSummary：好幾天合成一份，各項等於每一天加起來；不會動到原本的交易', () => {
  const sales = [SALE_3_VOID, SALE_2, SALE_1];
  const days = dailySummary(sales);
  const all = periodSummary(sales);
  assert.ok(days.length > 1);
  for (const key of ['count', 'qty', 'total', 'voidCount', 'voidTotal', 'discount']) assert.equal(all[key], days.reduce((n, d) => n + d[key], 0), key);
  for (const m of Object.keys(all.byMethod)) assert.equal(all.byMethod[m], days.reduce((n, d) => n + d.byMethod[m], 0), m);
  assert.deepEqual(dailySummary(sales), days);
  assert.equal(periodSummary([]), undefined);
});

test('dailySummary 沒有交易時回空陣列', () => {
  assert.deepEqual(dailySummary([]), []);
});

test('dailySummaryCsv 每天一列', () => {
  assert.equal(
    dailySummaryCsv(SALES),
    BOM +
    '日期,交易筆數,銷售件數,營業額,現金,轉帳,LINE Pay,台灣Pay,作廢筆數,作廢金額,折扣合計\r\n' +
    '2026-12-28,1,3,1900,1900,0,0,0,0,0,0\r\n' +
    '2026-12-29,1,4,600,0,600,0,0,1,350,0\r\n'
  );
});

// 付款方式不同的交易（每筆 4 件）。
const paidBy = (id, day, method, total, voided) => Object.assign({}, SALE_2, {
  id: id, day: day, payMethod: method, total: total, paid: total, voided: !!voided
});

test('dailySummary：LINE Pay、台灣Pay 各自統計；以前的付款方式照原名，不認得的歸到「其他」', () => {
  const days = dailySummary([
    paidBy('a', '2026-12-29', 'LINE Pay', 100), paidBy('b', '2026-12-29', '台灣Pay', 200),
    paidBy('c', '2026-12-29', '信用卡', 300), paidBy('d', '2026-12-29', '比特幣', 400),
    paidBy('e', '2026-12-29', 'LINE Pay', 50)
  ]);
  assert.equal(days.length, 1);
  assert.deepEqual(days[0].byMethod, { '現金': 0, '轉帳': 0, 'LINE Pay': 150, '台灣Pay': 200, '批發': 0, '行動支付': 0, '信用卡': 300, '其他': 400 });
  assert.equal(days[0].total, 1050);
});

test('dailySummaryCsv：以前的付款方式只有在匯出的期間裡有金額時才多出那一欄；各欄加起來等於營業額', () => {
  const rows = parseCsv(dailySummaryCsv([
    paidBy('a', '2026-12-28', 'LINE Pay', 100), paidBy('b', '2026-12-28', '信用卡', 300),
    paidBy('c', '2026-12-29', '台灣Pay', 200), paidBy('d', '2026-12-29', '比特幣', 400)
  ]));
  assert.deepEqual(rows[0], ['日期', '交易筆數', '銷售件數', '營業額', '現金', '轉帳', 'LINE Pay', '台灣Pay', '信用卡', '其他', '作廢筆數', '作廢金額', '折扣合計']);
  assert.deepEqual(rows[1], ['2026-12-28', '2', '8', '400', '0', '0', '100', '0', '300', '0', '0', '0', '0']);
  assert.deepEqual(rows[2], ['2026-12-29', '2', '8', '600', '0', '0', '0', '200', '0', '400', '0', '0', '0']);
  rows.slice(1).forEach((r) => {
    assert.equal(r.slice(4, 10).reduce((sum, v) => sum + Number(v), 0), Number(r[3]));
  });
});

test('dailySummaryCsv：以前的付款方式如果只有作廢的交易，不會多出那一欄', () => {
  const rows = parseCsv(dailySummaryCsv([paidBy('a', '2026-12-28', '現金', 100), paidBy('b', '2026-12-28', '信用卡', 300, true)]));
  assert.deepEqual(rows[0], ['日期', '交易筆數', '銷售件數', '營業額', '現金', '轉帳', 'LINE Pay', '台灣Pay', '作廢筆數', '作廢金額', '折扣合計']);
  assert.deepEqual(rows[1], ['2026-12-28', '1', '4', '100', '100', '0', '0', '0', '1', '300', '0']);
});

test('dailySummaryCsv 最後一欄是當天的折扣合計', () => {
  const rows = parseCsv(dailySummaryCsv([SALE_4_PROMO]));
  assert.equal(rows[0][rows[0].length - 1], '折扣合計');
  assert.deepEqual(rows[1], ['2026-12-30', '1', '3', '700', '700', '0', '0', '0', '0', '0', '150']);
});

test('productTemplateCsv 的表頭可被匯入程式辨識，範例列不會被匯入', () => {
  const rows = parseCsv(productTemplateCsv());
  assert.deepEqual(rows[0], ['條碼', '品名', '牌價', '分類', '庫存', '優惠']);
  assert.ok(rows.length >= 2);
  const r = mapImportRows(rows, [], PROMOS);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.toAdd, []);
  assert.deepEqual(r.toUpdate, []);
});

// ---------- 匯入 ----------

const EXISTING = [
  { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 111, updatedAt: 222 },
  { id: 'c', barcode: '', name: '木質杯墊', category: '餐桌', price: 150, stock: 12, createdAt: 333, updatedAt: 444 }
];

test('mapImportRows 新條碼為新增，既有條碼為更新並保留原編號', () => {
  const rows = [
    ['條碼', '品名', '售價', '分類', '庫存'],
    ['4710000000009', '雨傘', '120', '單品', '30'],
    ['="4710000000001"', '帆布提袋（大）', '420', '提袋', '8']
  ];
  const r = mapImportRows(rows, EXISTING);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.toAdd, [{ barcode: '4710000000009', name: '雨傘', price: 120, category: '單品', stock: 30 }]);
  assert.deepEqual(r.toUpdate, [
    { id: 'a', barcode: '4710000000001', name: '帆布提袋（大）', category: '提袋', price: 420, stock: 8, createdAt: 111, updatedAt: 222 }
  ]);
});

test('mapImportRows 沒有條碼的列依品名比對既有的無條碼商品', () => {
  const rows = [['品名', '牌價'], ['木質杯墊', '180'], ['書籤', '250']];
  const r = mapImportRows(rows, EXISTING);
  assert.deepEqual(r.toUpdate.map(p => [p.id, p.price]), [['c', 180]]);
  assert.deepEqual(r.toAdd.map(p => p.name), ['書籤']);
});

test('mapImportRows 檔案沒有分類或庫存欄時，更新不會洗掉原有的值', () => {
  const rows = [['品名', '售價'], ['木質杯墊', '180']];
  const updated = mapImportRows(rows, EXISTING).toUpdate[0];
  assert.equal(updated.category, '餐桌');
  assert.equal(updated.stock, 12);
});

test('mapImportRows 更新既有商品時，常用款的星號保留（檔案裡沒有星號這一欄）', () => {
  const existing = EXISTING.map((p) => (p.name === '木質杯墊' ? Object.assign({}, p, { star: true }) : p));
  const rows = [['品名', '售價'], ['木質杯墊', '180']];
  const updated = mapImportRows(rows, existing).toUpdate[0];
  assert.equal(updated.star, true);
  assert.equal(updated.price, 180);
});

test('mapImportRows 認得表頭別名與欄位順序不同的檔案', () => {
  const rows = [['商品名稱', 'Price', 'Barcode', '類別', '庫存數量'], ['便條紙', '90', 'EU-1', '紙品', '']];
  const r = mapImportRows(rows, []);
  assert.deepEqual(r.toAdd, [{ barcode: 'EU-1', name: '便條紙', price: 90, category: '紙品', stock: null }]);
});

test('mapImportRows 把有問題的列記成錯誤並帶 Excel 列號，其餘照常', () => {
  const rows = [
    ['條碼', '品名', '售價'],
    ['111', '好的', '100'],
    ['222', '', '100'],
    ['', '', ''],
    ['333', '價錢怪', 'abc']
  ];
  const r = mapImportRows(rows, []);
  assert.deepEqual(r.toAdd.map(p => p.name), ['好的']);
  assert.deepEqual(r.errors.map(e => e.line), [3, 5]);
  assert.ok(r.errors.every(e => typeof e.reason === 'string' && e.reason.length > 0));
});

test('mapImportRows 檔內重複條碼只收第一筆', () => {
  const rows = [['條碼', '品名', '售價'], ['111', '甲', '100'], ['111', '乙', '200']];
  const r = mapImportRows(rows, []);
  assert.deepEqual(r.toAdd.map(p => p.name), ['甲']);
  assert.deepEqual(r.errors.map(e => e.line), [3]);
});

test('mapImportRows 指出被 Excel 改成科學記號的條碼', () => {
  const rows = [['條碼', '品名', '售價'], ['4.71E+12', '壞掉的條碼', '100']];
  const r = mapImportRows(rows, []);
  assert.deepEqual(r.toAdd, []);
  assert.match(r.errors[0].reason, /科學記號/);
});

test('mapImportRows 接受 Excel 帶貨幣符號與 .00 的售價', () => {
  const rows = [['品名', '售價'], ['甲', 'NT$1,200.00'], ['乙', '$350'], ['丙', '99.50']];
  const r = mapImportRows(rows, []);
  assert.deepEqual(r.toAdd.map(p => [p.name, p.price]), [['甲', 1200], ['乙', 350]]);
  assert.deepEqual(r.errors.map(e => e.line), [4]);
});

test('mapImportRows 的「優惠」欄：填名稱就標記，留空就取消標記，找不到的名稱列為錯誤', () => {
  const existing = [
    { id: 'a', barcode: '4710000000001', name: '帆布提袋', price: 350, category: '提袋', stock: 5, promoId: null },
    { id: 'c', barcode: '', name: '木質杯墊', price: 150, category: '餐桌', stock: null, promoId: 'p1' }
  ];
  const r = mapImportRows([
    ['條碼', '品名', '售價', '優惠'],
    ['4710000000001', '帆布提袋', '350', '買二送一'],
    ['', '木質杯墊', '150', ''],
    ['', '新商品', '100', ' 全館 9 折 '],
    ['', '沒優惠的新商品', '120', ''],
    ['', '寫錯的', '200', '不存在的優惠']
  ], existing, PROMOS);
  assert.deepEqual(r.toUpdate.map(p => [p.id, p.promoId]), [['a', 'p1'], ['c', null]]);
  assert.deepEqual(r.toAdd.map(p => [p.name, p.promoId]), [['新商品', 'p2'], ['沒優惠的新商品', null]]);
  assert.deepEqual(r.errors, [{ line: 6, reason: '找不到名稱是「不存在的優惠」的優惠' }]);
});

test('mapImportRows 檔案沒有「優惠」欄時，既有商品的標記不動', () => {
  const existing = [{ id: 'c', barcode: '', name: '木質杯墊', price: 150, category: '餐桌', stock: null, promoId: 'p1' }];
  const r = mapImportRows([['品名', '售價'], ['木質杯墊', '180'], ['新商品', '100']], existing, PROMOS);
  assert.equal(r.toUpdate[0].promoId, 'p1');
  assert.equal(r.toUpdate[0].price, 180);
  assert.equal(r.toAdd[0].promoId, undefined);
});

test('mapImportRows 認得「優惠名稱」這個表頭；沒有傳優惠清單時，有填名稱的列都算找不到', () => {
  const rows = [['品名', '售價', '優惠名稱'], ['新商品', '100', '買二送一']];
  assert.equal(mapImportRows(rows, [], PROMOS).toAdd[0].promoId, 'p1');
  assert.equal(mapImportRows(rows, []).errors.length, 1);
});

test('mapImportRows 缺少必要欄位時整份拒絕並說明缺哪一欄', () => {
  const r = mapImportRows([['條碼', '品名'], ['111', '甲']], []);
  assert.equal(r.fatal, true);
  assert.deepEqual(r.toAdd, []);
  assert.match(r.errors[0].reason, /牌價/);
});

test('mapImportRows 空檔案整份拒絕', () => {
  const r = mapImportRows([], []);
  assert.equal(r.fatal, true);
  assert.equal(r.errors.length, 1);
});

// ---------- 備份 ----------

test('buildBackup 產生的內容可通過 validateBackup', () => {
  const backup = buildBackup({ products: PRODUCTS, sales: SALES, meta: [{ key: 'shopName', value: '小店' }], exportedAt: 1234 });
  assert.equal(backup.app, 'pos');
  assert.equal(backup.version, 1);
  assert.equal(backup.exportedAt, 1234);
  assert.equal(backup.products.length, 2);
  assert.equal(backup.sales.length, 3);
  assert.deepEqual(validateBackup(JSON.parse(JSON.stringify(backup))), { ok: true, error: '' });
});

test('validateBackup 拒絕不是本系統備份的內容', () => {
  assert.equal(validateBackup({}).ok, false);
  assert.equal(validateBackup(null).ok, false);
  assert.equal(validateBackup([1, 2]).ok, false);
  assert.equal(validateBackup({ app: 'pos', version: 1, products: 'x', sales: [] }).ok, false);
  assert.equal(validateBackup({ app: 'other', version: 1, products: [], sales: [] }).ok, false);
  assert.ok(validateBackup({}).error.length > 0);
});

test('validateBackup 拒絕版本較新的備份', () => {
  assert.equal(validateBackup({ app: 'pos', version: 2, products: [], sales: [] }).ok, false);
});

test('validateBackup 拒絕缺少必要欄位的商品或交易', () => {
  assert.equal(validateBackup({ app: 'pos', version: 1, products: [{ name: '沒有編號' }], sales: [] }).ok, false);
  assert.equal(validateBackup({ app: 'pos', version: 1, products: [], sales: [{ id: 's1' }] }).ok, false);
});

test('validateBackup 拒絕內容會讓畫面壞掉的備份（售價不是整數、交易沒有品項或缺日期金額）', () => {
  const wrap = (products, sales) => ({ app: 'pos', version: 1, products, sales });
  assert.equal(validateBackup(wrap([{ id: 'a', name: '袋', price: '350' }], [])).ok, false);
  assert.equal(validateBackup(wrap([], [{ id: 's1', items: [], total: 0, time: 1, day: '2026-12-29' }])).ok, false);
  assert.equal(validateBackup(wrap([], [{ id: 's1', items: [{ name: '袋', price: 1, qty: 1, subtotal: 1 }], total: '1', time: 1, day: '2026-12-29' }])).ok, false);
  assert.equal(validateBackup(wrap([], [{ id: 's1', items: [{ name: '袋', price: 1, qty: 1, subtotal: 1 }], total: 1, time: 1 }])).ok, false);
});

test('validateBackup 接受 1.1.0 的新欄位：商品的優惠標記、交易的折扣與位置、優惠清單', () => {
  const backup = buildBackup({
    products: [Object.assign({}, PRODUCTS[0], { promoId: 'p1' }), Object.assign({}, PRODUCTS[1], { promoId: null })],
    sales: [SALE_1, SALE_4_PROMO],
    meta: [{ key: 'promos', value: PROMOS }, { key: 'activePromo', value: 'p1' }, { key: 'gps', value: true }],
    exportedAt: 1
  });
  assert.deepEqual(validateBackup(JSON.parse(JSON.stringify(backup))), { ok: true, error: '' });
});

test('validateBackup 拒絕形狀不對的新欄位', () => {
  const wrap = (over) => Object.assign({ app: 'pos', version: 1, products: [], sales: [], meta: [] }, over);
  const product = (over) => [Object.assign({ id: 'a', name: '袋', price: 350 }, over)];
  const sale = (over) => [Object.assign({}, SALE_4_PROMO, over)];
  const item = (over) => sale({ items: [Object.assign({}, SALE_4_PROMO.items[0], over)] });
  const bad = (backup, why) => assert.equal(validateBackup(backup).ok, false, why);

  assert.equal(validateBackup(wrap({ products: product({ promoId: 'p1' }), sales: sale({}) })).ok, true);
  bad(wrap({ products: product({ promoId: 7 }) }), '商品的優惠標記不是文字');
  bad(wrap({ sales: sale({ discount: -1 }) }), '折扣是負的');
  bad(wrap({ sales: sale({ discount: 1.5 }) }), '折扣不是整數');
  bad(wrap({ sales: sale({ discount: '150' }) }), '折扣是文字');
  bad(wrap({ sales: sale({ loc: { lat: 'x', lng: 120 } }) }), '交易的位置不是數字');
  bad(wrap({ sales: sale({ loc: { lat: 95, lng: 120 } }) }), '緯度超出範圍');
  bad(wrap({ sales: item({ loc: 'here' }) }), '品項的位置不是物件');
  bad(wrap({ sales: item({ discount: -5 }) }), '品項的折扣是負的');
  bad(wrap({ sales: sale({ promo: { name: 7 } }) }), '交易上的優惠名稱不是文字');
  bad(wrap({ meta: [{ key: 'promos', value: [{ id: 'p1', name: '壞的', type: 'bxgy', scope: 'all', buy: 0, free: 1 }] }] }), '優惠的條件不合理');
  bad(wrap({ meta: [{ key: 'promos', value: '不是清單' }] }), '優惠清單不是清單');
  bad(wrap({ meta: '不是清單' }), 'meta 不是清單');
});

// ---------- 匯出期間與檔名 ----------

test('resolveRange 算出今天、本月、全部的起迄日', () => {
  assert.deepEqual(resolveRange('today', '2026-12-29'), { from: '2026-12-29', to: '2026-12-29', error: '' });
  assert.deepEqual(resolveRange('month', '2026-12-29'), { from: '2026-12-01', to: '2026-12-29', error: '' });
  assert.deepEqual(resolveRange('all', '2026-12-29'), { from: null, to: null, error: '' });
});

test('resolveRange 自訂期間要有起迄日，且起日不能晚於迄日', () => {
  assert.deepEqual(resolveRange('custom', '2026-12-29', '2026-11-01', '2026-11-30'), { from: '2026-11-01', to: '2026-11-30', error: '' });
  assert.ok(resolveRange('custom', '2026-12-29', '', '2026-11-30').error.length > 0);
  assert.ok(resolveRange('custom', '2026-12-29', '2026-11-01', '').error.length > 0);
  assert.ok(resolveRange('custom', '2026-12-29', '2026-12-02', '2026-12-01').error.length > 0);
});

test('exportFileName 依期間組出檔名', () => {
  assert.equal(exportFileName('銷售明細', { from: '2026-12-29', to: '2026-12-29' }), '銷售明細_20261229.csv');
  assert.equal(exportFileName('銷售明細', { from: '2026-12-01', to: '2026-12-29' }), '銷售明細_20261201-20261229.csv');
  assert.equal(exportFileName('每日彙總', { from: null, to: null }), '每日彙總_全部.csv');
});

test('backupFileName 帶日期與時分', () => {
  assert.equal(backupFileName(at(2026, 12, 29, 14, 5, 6)), 'POS備份_20261229-1405.json');
  assert.equal(backupFileName(at(2026, 1, 5, 9, 0, 0)), 'POS備份_20260105-0900.json');
});

// ---------- 備份提醒 ----------

const DAY = 24 * 60 * 60 * 1000;

test('backupDue：上次備份超過 7 天，且之後有新交易才提醒', () => {
  const now = at(2026, 12, 29, 12, 0, 0);
  assert.equal(backupDue(now - 8 * DAY, [now - DAY], now), true);
  assert.equal(backupDue(now - 6 * DAY, [now - DAY], now), false);
  assert.equal(backupDue(now - 8 * DAY, [], now), false);
});

test('backupDue：備份之前的交易不算新交易', () => {
  const now = at(2026, 12, 29, 12, 0, 0);
  assert.equal(backupDue(now - 8 * DAY, [now - 9 * DAY], now), false);
});

test('backupDue：從沒備份過時，以最早一筆交易起算 7 天', () => {
  const now = at(2026, 12, 29, 12, 0, 0);
  assert.equal(backupDue(null, [now - 8 * DAY, now - DAY], now), true);
  assert.equal(backupDue(null, [now - 2 * DAY], now), false);
  assert.equal(backupDue(null, [], now), false);
});
