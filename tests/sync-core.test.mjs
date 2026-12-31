import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceCode, formatLinkCode, parseLinkCode, endpointOf,
  productDoc, stockDoc, saleDoc, promoDoc, settingDoc, tombDoc, isDoc,
  saleQty, stockAfter, voidedEntry, MAX_DOC_CHARS, PUSH_LIMIT, PULL_LIMIT, CLOUD_ROWS_WARN, cloudNearlyFull } from '../js/sync-core.js';

// 測試用的假部署編號與假鑰匙（不是真的）。
const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3) + '_-';
const KEY = 'testkeyTESTKEY0123456789_-';
const CODE = 'POS1.' + DEP + '.' + KEY;

// ---------- 裝置代號 ----------

test('deviceCode：1 是 A、26 是 Z、27 是 AA，一路往後排', () => {
  assert.equal(deviceCode(1), 'A');
  assert.equal(deviceCode(2), 'B');
  assert.equal(deviceCode(26), 'Z');
  assert.equal(deviceCode(27), 'AA');
  assert.equal(deviceCode(52), 'AZ');
  assert.equal(deviceCode(53), 'BA');
  assert.equal(deviceCode(702), 'ZZ');
  assert.equal(deviceCode(703), 'AAA');
});

test('deviceCode：不是正整數就沒有代號', () => {
  [0, -1, 1.5, '1', null, undefined, NaN].forEach((v) => assert.equal(deviceCode(v), ''));
});

// ---------- 連結碼 ----------

test('連結碼：組起來再拆開是同一組', () => {
  assert.equal(formatLinkCode({ dep: DEP, key: KEY }), CODE);
  assert.deepEqual(parseLinkCode(CODE), { dep: DEP, key: KEY });
});

test('連結碼：前後有空白或換行照樣認得', () => {
  assert.deepEqual(parseLinkCode('  ' + CODE + '\n'), { dep: DEP, key: KEY });
});

test('連結碼：也認得帶著 #link= 的網址', () => {
  assert.deepEqual(parseLinkCode('https://example.test/pos/#link=' + CODE), { dep: DEP, key: KEY });
  assert.deepEqual(parseLinkCode('#link=' + CODE + '&x=1'), { dep: DEP, key: KEY });
});

test('連結碼：格式不對的一律不認', () => {
  const bad = [
    '', null, undefined, 123, 'POS1', 'POS1.' + DEP, 'POS2.' + DEP + '.' + KEY,
    'POS1.' + DEP + '.' + KEY + '.extra',
    'POS1.' + DEP.slice(0, 19) + '.' + KEY,            // 部署編號太短
    'POS1.' + DEP + '.' + KEY.slice(0, 15),            // 鑰匙太短
    'POS1.' + DEP.replace('x', '!') + '.' + KEY,       // 非法字元
    'POS1.' + DEP + '.' + KEY.replace('t', ' '),
    'https://example.test/pos/#link=不是連結碼',
    '4710000000001'
  ];
  bad.forEach((v) => assert.equal(parseLinkCode(v), null, String(v)));
});

test('endpointOf：小程式的網址', () => {
  assert.equal(endpointOf(DEP), 'https://script.google.com/macros/s/' + DEP + '/exec');
});

// ---------- 各種資料 ----------

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 9, promoId: 'p1' };

test('productDoc：內容不含庫存數字，修改時間用 updatedAt', () => {
  const doc = productDoc(TOTE);
  assert.equal(doc.k, 'product');
  assert.equal(doc.i, 'a');
  assert.equal(doc.a, 9);
  assert.equal(doc.d, undefined);
  assert.deepEqual(doc.v, { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, createdAt: 1, updatedAt: 9, promoId: 'p1' });
  assert.equal(doc.s, '帆布提袋 $350');
  assert.equal(TOTE.stock, 5, '不可改到原本的物件');
  assert.ok(isDoc(doc));
});

test('productDoc：常用款的星號跟著商品一起傳；沒有星號的商品不會多出這一項', () => {
  assert.equal(productDoc(Object.assign({}, TOTE, { star: true })).v.star, true);
  assert.equal('star' in productDoc(TOTE).v, false);
});

test('productDoc：沒有 updatedAt 的舊資料用 createdAt', () => {
  assert.equal(productDoc({ id: 'x', name: '舊', price: 1, createdAt: 7 }).a, 7);
});

test('stockDoc：最後一次填的庫存與時間；不管庫存時 base 是 null', () => {
  assert.deepEqual(stockDoc('a', { base: 5, baseAt: 100 }), { k: 'stock', i: 'a', a: 100, v: { base: 5, baseAt: 100 }, s: '庫存 5' });
  assert.deepEqual(stockDoc('a', { base: null, baseAt: 200 }), { k: 'stock', i: 'a', a: 200, v: { base: null, baseAt: 200 }, s: '不管庫存' });
  assert.ok(isDoc(stockDoc('a', { base: 0, baseAt: 1 })));
});

const SALE = {
  id: 's1', no: '20261229-A0001', time: 1000, day: '2026-12-29', total: 700, qty: 3, voided: false, voidedAt: null,
  items: [{ productId: 'a', name: '帆布提袋', price: 350, qty: 2, subtotal: 700 }, { productId: null, name: '自訂', price: 0, qty: 1, subtotal: 0 }]
};

test('saleDoc：修改時間是交易時間；作廢後是作廢時間', () => {
  const doc = saleDoc(SALE);
  assert.equal(doc.k, 'sale');
  assert.equal(doc.i, 's1');
  assert.equal(doc.a, 1000);
  assert.deepEqual(doc.v, SALE);
  assert.equal(doc.s, '20261229-A0001 $700');
  const voided = saleDoc(Object.assign({}, SALE, { voided: true, voidedAt: 2000 }));
  assert.equal(voided.a, 2000);
  assert.equal(voided.s, '20261229-A0001 $700 作廢');
  assert.ok(isDoc(doc) && isDoc(voided));
});

test('saleDoc：交易記了裝置名稱時，摘要在金額後面用括號寫出是哪一台；沒記就和以前一樣', () => {
  const named = Object.assign({}, SALE, { deviceName: '櫃台平板' });
  const doc = saleDoc(named);
  assert.equal(doc.s, '20261229-A0001 $700（櫃台平板）');
  assert.deepEqual(doc.v, named, '名稱跟著交易內容一起上傳');
  assert.equal(saleDoc(Object.assign({}, named, { voided: true, voidedAt: 2000 })).s, '20261229-A0001 $700（櫃台平板）作廢');
  assert.ok(isDoc(doc));
  // 名稱不是文字或整理後是空的：不寫括號。
  [undefined, null, '', '  ', 7, {}].forEach((bad) => {
    assert.equal(saleDoc(Object.assign({}, SALE, { deviceName: bad })).s, '20261229-A0001 $700');
  });
  // 摘要開頭一定是單號，不會被試算表當成公式。
  assert.equal(saleDoc(Object.assign({}, SALE, { deviceName: '=1+1' })).s, '20261229-A0001 $700（=1+1）');
});

test('promoDoc、settingDoc、tombDoc', () => {
  const promo = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 30 };
  assert.deepEqual(promoDoc(promo), { k: 'promo', i: 'p1', a: 30, v: promo, s: '買二送一' });
  assert.deepEqual(settingDoc('shopName', '小店', 50), { k: 'setting', i: 'shopName', a: 50, v: { value: '小店' }, s: 'shopName' });
  assert.deepEqual(settingDoc('activePromo', null, 60), { k: 'setting', i: 'activePromo', a: 60, v: { value: null }, s: 'activePromo' });
  assert.deepEqual(tombDoc('product', 'a', 77), { k: 'product', i: 'a', a: 77, d: 1, s: '已刪除' });
  [promoDoc(promo), settingDoc('shopName', '小店', 50), tombDoc('promo', 'p1', 5)].forEach((d) => assert.ok(isDoc(d)));
});

test('isDoc：形狀不對的不收', () => {
  const ok = { k: 'product', i: 'a', a: 5, v: { id: 'a' } };
  assert.ok(isDoc(ok));
  const bad = [
    null, undefined, 'x', [], {},
    Object.assign({}, ok, { k: 'other' }),
    Object.assign({}, ok, { i: '' }),
    Object.assign({}, ok, { i: 5 }),
    Object.assign({}, ok, { a: 0 }),
    Object.assign({}, ok, { a: 1.5 }),
    Object.assign({}, ok, { a: '5' }),
    Object.assign({}, ok, { d: 0 }),
    Object.assign({}, ok, { d: true }),
    { k: 'product', i: 'a', a: 5 },                       // 沒刪除卻沒有內容
    { k: 'product', i: 'a', a: 5, v: 'text' },
    Object.assign({}, ok, { s: 5 })
  ];
  bad.forEach((v, n) => assert.equal(isDoc(v), false, '第 ' + n + ' 個'));
  assert.ok(isDoc({ k: 'sale', i: 's', a: 1, d: 1 }), '刪除的可以沒有內容');
});

// ---------- 庫存 ----------

test('saleQty：同一個商品在一筆交易裡的數量合計', () => {
  const sale = { items: [{ productId: 'a', qty: 2 }, { productId: 'b', qty: 1 }, { productId: 'a', qty: 3 }, { productId: null, qty: 9 }] };
  assert.equal(saleQty(sale, 'a'), 5);
  assert.equal(saleQty(sale, 'b'), 1);
  assert.equal(saleQty(sale, 'z'), 0);
});

test('voidedEntry：記下作廢的交易時間、作廢時間與各商品數量', () => {
  const sale = { id: 's3', time: 160, voided: true, voidedAt: 170, items: [{ productId: 'a', qty: 4 }, { productId: 'a', qty: 1 }, { productId: null, qty: 2 }] };
  assert.deepEqual(voidedEntry(sale), { id: 's3', t: 160, v: 170, items: [{ p: 'a', q: 5 }] });
});

const SALES = [
  { id: 's1', time: 50, voided: false, items: [{ productId: 'a', qty: 2 }] },                                   // 盤點之前賣的
  { id: 's2', time: 150, voided: false, items: [{ productId: 'a', qty: 3 }, { productId: 'b', qty: 1 }] },       // 盤點之後賣的
  { id: 's3', time: 160, voided: true, voidedAt: 170, items: [{ productId: 'a', qty: 4 }] },                     // 之後賣、之後作廢
  { id: 's4', time: 60, voided: true, voidedAt: 180, items: [{ productId: 'a', qty: 5 }] },                      // 之前賣、之後作廢
  { id: 's5', time: 20, voided: true, voidedAt: 90, items: [{ productId: 'a', qty: 6 }] }                        // 之前賣、之前就作廢
];
const VOIDED = SALES.filter((s) => s.voided).map(voidedEntry);

test('stockAfter：最後一次填的數量，扣掉之後賣出的，加回之後作廢的', () => {
  // 10 −（3＋4）＋（4＋5）＝ 12
  assert.equal(stockAfter({ base: 10, baseAt: 100 }, SALES, VOIDED, 'a'), 12);
  assert.equal(stockAfter({ base: 7, baseAt: 100 }, SALES, VOIDED, 'b'), 6);
});

test('stockAfter：剛好在盤點那一刻的交易不算（要晚於才算）', () => {
  assert.equal(stockAfter({ base: 10, baseAt: 150 }, SALES, VOIDED, 'a'), 10 - 4 + 4 + 5);
  assert.equal(stockAfter({ base: 10, baseAt: 180 }, SALES, VOIDED, 'a'), 10);
});

test('stockAfter：沒有交易時等於填的數量；可以是負的', () => {
  assert.equal(stockAfter({ base: 3, baseAt: 100 }, [], [], 'a'), 3);
  assert.equal(stockAfter({ base: 1, baseAt: 100 }, SALES, [], 'a'), 1 - 7);
});

test('stockAfter：不管庫存（base 是 null）或沒有紀錄，回 null', () => {
  assert.equal(stockAfter({ base: null, baseAt: 100 }, SALES, VOIDED, 'a'), null);
  assert.equal(stockAfter(null, SALES, VOIDED, 'a'), null);
  assert.equal(stockAfter(undefined, SALES, VOIDED, 'a'), null);
});

test('上限的數值', () => {
  assert.equal(MAX_DOC_CHARS, 200000);
  assert.equal(PUSH_LIMIT, 100);
  assert.equal(PULL_LIMIT, 500);
});

// ---------- 裝置的身分與名稱（1.4.0：連結要擁有人核准）----------

import { newSecret, guessDeviceName, cleanName, waitDelay } from '../js/sync-core.js';

test('newSecret：向亂數來源要 32 個位元組，轉成 43 個字，只有英數、- 和 _', () => {
  let asked = null;
  const counting = (bytes) => { asked = bytes; for (let n = 0; n < bytes.length; n++) bytes[n] = n * 7 + 1; };
  const one = newSecret(counting);
  assert.ok(asked instanceof Uint8Array);
  assert.equal(asked.length, 32);
  assert.match(one, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(newSecret(counting), one, '同樣的位元組得到同樣的字');
  const other = newSecret((bytes) => { for (let n = 0; n < bytes.length; n++) bytes[n] = 255 - n; });
  assert.match(other, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(other, one);
  // 和標準的 base64url 寫法一致（對得起來，之後要換做法也不會認不得）。
  const bytes = new Uint8Array(32);
  counting(bytes);
  assert.equal(one, Buffer.from(bytes).toString('base64url'));
  assert.equal(newSecret((b) => { b.fill(255); }), '_'.repeat(42) + '8');
});

test('guessDeviceName：從瀏覽器自己報的名稱猜是哪一種裝置，猜不出來就寫「裝置」', () => {
  const ua = {
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    ipadOld: 'Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1',
    mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    phone: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    tablet: 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
  };
  assert.equal(guessDeviceName(ua.iphone, 5), 'iPhone');
  assert.equal(guessDeviceName(ua.ipadOld, 5), 'iPad');
  // 新的 iPad 會自稱是 Mac；有觸控螢幕的「Mac」其實是 iPad。
  assert.equal(guessDeviceName(ua.mac, 5), 'iPad');
  assert.equal(guessDeviceName(ua.mac, 0), 'Mac');
  assert.equal(guessDeviceName(ua.mac), 'Mac');
  assert.equal(guessDeviceName(ua.phone, 5), 'Android 手機');
  assert.equal(guessDeviceName(ua.tablet, 5), 'Android 平板');
  assert.equal(guessDeviceName(ua.windows, 0), 'Windows 電腦');
  assert.equal(guessDeviceName(ua.windows, 10), 'Windows 電腦');
  assert.equal(guessDeviceName(ua.chromebook, 0), 'Chromebook');
  assert.equal(guessDeviceName(ua.linux, 0), 'Linux 電腦');
  assert.equal(guessDeviceName('', 0), '裝置');
  assert.equal(guessDeviceName(undefined), '裝置');
  assert.equal(guessDeviceName('SomethingElse/1.0', 0), '裝置');
});

test('cleanName：去掉頭尾空白與換行、最多 20 個字；不是文字就當成沒填', () => {
  assert.equal(cleanName('  櫃台平板 '), '櫃台平板');
  assert.equal(cleanName('櫃台\n平板\t二號'), '櫃台 平板 二號');
  assert.equal(cleanName('一二三四五六七八九十一二三四五六七八九十多出來的'), '一二三四五六七八九十一二三四五六七八九十');
  assert.equal(cleanName('一二三四五六七八九十一二三四五六七八九 尾巴'), '一二三四五六七八九十一二三四五六七八九', '截斷後結尾的空白也拿掉');
  assert.equal(cleanName('   '), '');
  assert.equal(cleanName(''), '');
  assert.equal(cleanName(undefined), '');
  assert.equal(cleanName(123), '');
});

test('waitDelay：等待核准時，前 2 分鐘每 5 秒問一次，之後到第 10 分鐘每 15 秒，再之後每分鐘', () => {
  assert.equal(waitDelay(0), 5000);
  assert.equal(waitDelay(119999), 5000);
  assert.equal(waitDelay(120000), 15000);
  assert.equal(waitDelay(599999), 15000);
  assert.equal(waitDelay(600000), 60000);
  assert.equal(waitDelay(24 * 3600 * 1000), 60000);
  // 時間被往回調、或沒有記下開始的時間：當成剛開始等。
  assert.equal(waitDelay(-5000), 5000);
  assert.equal(waitDelay(NaN), 5000);
  assert.equal(waitDelay(undefined), 5000);
});

// ---------- 雲端紀錄快滿的提醒 ----------

test('cloudNearlyFull：雲端紀錄超過 3 萬列才算該提醒；剛好 3 萬列還不算；不是 0 以上的整數一律不算', () => {
  assert.equal(CLOUD_ROWS_WARN, 30000);
  assert.equal(cloudNearlyFull(0), false);
  assert.equal(cloudNearlyFull(29999), false);
  assert.equal(cloudNearlyFull(30000), false);
  assert.equal(cloudNearlyFull(30001), true);
  assert.equal(cloudNearlyFull(900000), true);
  [undefined, null, NaN, '30001', 30001.5, -1, Infinity].forEach((v) => assert.equal(cloudNearlyFull(v), false, String(v)));
});

// ---------- 號碼牌的樣子 ----------

test('號碼牌的樣子：16 到 64 個英文、數字、底線、減號的文字才算', async () => {
  const { isTicket } = await import('../js/sync-core.js');
  ['a'.repeat(16), 'a'.repeat(64), 'ticket000000000001', 'A-b_C-d_E-f_0123', '0123456789abcdef0123456789abcdef'].forEach((t) => assert.equal(isTicket(t), true, t));
  ['', 'a'.repeat(15), 'a'.repeat(65), 'has space in ticket', 'ticket/000000000001', '=ticket0000000001', '號碼牌號碼牌號碼牌號碼牌號碼牌號碼牌'].forEach((t) => assert.equal(isTicket(t), false, t));
  [undefined, null, 5, true, {}, ['a'.repeat(16)], 1234567890123456].forEach((t) => assert.equal(isTicket(t), false, JSON.stringify(t)));
});
