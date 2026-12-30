import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TOTE, POUCH, COASTER, enableGps, ready,
  scan, tapPad, dbSales, dbMeta, waitText, waitCount, waitVisible, waitHidden, toastTexts, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ALL = [TOTE, POUCH, COASTER];
const HERE = { latitude: 24.123456, longitude: 120.654321, accuracy: 12 };
const HERE_LOC = { lat: 24.123456, lng: 120.654321, acc: 12 };
// 往北約 1 公里
const THERE = { latitude: 24.132456, longitude: 120.654321, accuracy: 30 };
const THERE_LOC = { lat: 24.132456, lng: 120.654321, acc: 30 };
const ALLOWED = { geolocation: HERE, permissions: ['geolocation'] };
const MAP = 'https://www.google.com/maps/search/?api=1&query=';

// 使用者按了「不允許」。
const DENY = function () {
  navigator.geolocation.watchPosition = function (ok, err) {
    setTimeout(function () { err({ code: 1, message: 'denied' }); }, 20);
    return 1;
  };
  navigator.geolocation.clearWatch = function () {};
};

// 一直定不到位，直到測試呼叫 window.sendFix()。
const SLOW = function () {
  let deliver = null;
  navigator.geolocation.watchPosition = function (ok) { deliver = ok; return 1; };
  navigator.geolocation.clearWatch = function () {};
  window.sendFix = function () {
    if (deliver) deliver({ coords: { latitude: 24.5, longitude: 121.5, accuracy: 40 }, timestamp: Date.now() });
  };
};

const NONE = function () {
  Object.defineProperty(navigator, 'geolocation', { value: undefined, configurable: true });
};

async function openMore(page) {
  await page.locator('#tabs [data-tab="more"]').click();
  await waitVisible(page, '#view-more');
}

async function openCheckout(page) {
  await page.locator('#tabs [data-tab="checkout"]').click();
  await waitVisible(page, '#view-checkout');
}

async function pay(page) {
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
}

async function openDetail(page) {
  await page.locator('#tabs [data-tab="sales"]').click();
  await waitVisible(page, '#view-sales');
  await page.locator('#salesList .row').first().click();
  await waitVisible(page, '#dlgSale');
}

async function waitInfo(page, part) {
  await page.waitForFunction(function (p) {
    return document.querySelector('#gpsInfo').textContent.indexOf(p) >= 0;
  }, part, { timeout: 3000 });
}

test('預設開啟：沒動過開關的裝置就會記位置——頁首顯示「已定位」，設定裡是開的，交易與品項都記下位置', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await waitText(page, '#gpsChipText', '已定位');
  assert.equal(await dbMeta(page, 'gps'), null, '沒有人動過開關，資料庫裡不會有這個設定');
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.deepEqual(sale.loc, HERE_LOC);
  assert.deepEqual(sale.items[0].loc, HERE_LOC);
  await openMore(page);
  assert.equal(await page.locator('#setGps').isChecked(), true);
  await waitInfo(page, '已定位');
  noErrors(page);
});

test('手動關掉過的裝置維持關閉：重新整理（更新版本）之後還是關的，頁首沒有標示，交易不記位置', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await waitText(page, '#gpsChipText', '已定位');
  await openMore(page);
  await page.locator('#setGps').uncheck();
  await waitHidden(page, '#gpsChip');
  assert.equal(await dbMeta(page, 'gps'), false);

  await page.reload();
  await ready(page);
  await waitHidden(page, '#gpsChip');
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.equal(sale.loc, null);
  assert.equal(sale.items[0].loc, null);
  await waitHidden(page, '#gpsChip');
  await openMore(page);
  assert.equal(await page.locator('#setGps').isChecked(), false);
  await waitHidden(page, '#gpsInfo');
  noErrors(page);
});

test('預設開著、但沒有允許定位：頁首顯示「未允許」，照常結帳、位置留空；到設定關掉之後標示消失', async () => {
  const page = await h.open(PHONE, ALL, { initScript: DENY });
  await waitText(page, '#gpsChipText', '未允許');
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.equal(sale.total, 350);
  assert.equal(sale.loc, null);
  assert.equal(sale.items[0].loc, null);
  await openMore(page);
  assert.equal(await page.locator('#setGps').isChecked(), true);
  await waitInfo(page, '沒有允許定位');
  await page.locator('#setGps').uncheck();
  await waitHidden(page, '#gpsChip');
  await waitHidden(page, '#gpsInfo');
  noErrors(page);
});

test('關掉之後再打開：顯示已定位與誤差，頁首出現「已定位」；重新整理後仍開著', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await openMore(page);
  await page.locator('#setGps').uncheck();
  await waitHidden(page, '#gpsChip');
  assert.equal(await dbMeta(page, 'gps'), false);
  await page.locator('#setGps').check();
  await waitText(page, '#gpsChipText', '已定位');
  await waitVisible(page, '#gpsChip');
  await waitInfo(page, '已定位');
  await waitInfo(page, '誤差約 12 公尺');
  assert.equal(await dbMeta(page, 'gps'), true);

  await page.reload();
  await waitText(page, '#gpsChipText', '已定位');
  await openMore(page);
  assert.equal(await page.locator('#setGps').isChecked(), true);
  noErrors(page);
});

test('開著時刷條碼並結帳：交易與品項都記下緯度、經度；明細顯示位置，可點開地圖', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.deepEqual(sale.loc, HERE_LOC);
  assert.deepEqual(sale.items[0].loc, HERE_LOC);

  await openDetail(page);
  await waitVisible(page, '#saleLoc');
  await waitText(page, '#saleLocLink', '24.123456, 120.654321');
  const link = page.locator('#saleLocLink');
  assert.equal(await link.getAttribute('href'), MAP + '24.123456,120.654321');
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.match(await link.getAttribute('rel'), /noopener/);
  assert.match(await page.locator('#saleLoc').textContent(), /誤差約 12 公尺/);
  await waitCount(page, '#saleItems .item-loc', 0);
  noErrors(page);
});

test('用點選加入的品項與自訂品項也記下位置', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  await page.locator('#btnPick').click();
  await page.locator('#pickerList .tile', { hasText: '木質杯墊' }).click();
  await page.locator('#btnPickerDone').click();
  await page.locator('#btnCustom').click();
  await tapPad(page, '#customPad', '1200');
  await page.locator('#btnCustomAdd').click();
  await waitCount(page, '#cartLines .line', 2);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.deepEqual(sale.items.map(it => it.loc), [HERE_LOC, HERE_LOC]);
});

test('移動之後再刷：新品項用新位置，先前的保留原位置；明細另外標出位置不同的品項', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  await scan(page, TOTE.barcode);
  await page.context().setGeolocation(THERE);
  await waitInfo(page, '誤差約 30 公尺');
  await scan(page, POUCH.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.deepEqual(sale.items.map(it => it.loc), [HERE_LOC, THERE_LOC]);
  assert.deepEqual(sale.loc, THERE_LOC);

  await openDetail(page);
  await waitText(page, '#saleLocLink', '24.132456, 120.654321');
  await waitCount(page, '#saleItems .item-loc', 1);
  const itemLink = page.locator('#saleItems li:nth-child(1) .item-loc a');
  assert.equal(await itemLink.getAttribute('href'), MAP + '24.123456,120.654321');
  assert.match(await itemLink.textContent(), /24\.123456, 120\.654321/);
  noErrors(page);
});

test('同一個品項再刷一次，位置更新成最後一次刷的地方', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  await scan(page, TOTE.barcode);
  await page.context().setGeolocation(THERE);
  await waitInfo(page, '誤差約 30 公尺');
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.equal(sale.items[0].qty, 2);
  assert.deepEqual(sale.items[0].loc, THERE_LOC);
});

test('不允許定位：狀態顯示未允許，仍可結帳，位置留空（審查重點 4）', async () => {
  const page = await h.open(PHONE, ALL, { initScript: DENY });
  await enableGps(page);
  await waitText(page, '#gpsChipText', '未允許');
  await waitInfo(page, '沒有允許定位');
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.equal(sale.total, 350);
  assert.equal(sale.loc, null);
  assert.equal(sale.items[0].loc, null);
  await openDetail(page);
  await waitHidden(page, '#saleLoc');
  noErrors(page);
});

test('裝置不支援定位：狀態顯示無定位，仍可結帳', async () => {
  const page = await h.open(PHONE, ALL, { initScript: NONE });
  await enableGps(page);
  await waitText(page, '#gpsChipText', '無定位');
  await waitInfo(page, '不支援定位');
  await scan(page, TOTE.barcode);
  await pay(page);
  assert.equal((await dbSales(page))[0].loc, null);
  noErrors(page);
});

test('還沒定到位就刷：不會卡住；結帳時已經定到位，就用當下的位置補上', async () => {
  const page = await h.open(PHONE, ALL, { initScript: SLOW });
  await enableGps(page);
  await waitText(page, '#gpsChipText', '定位中');
  await scan(page, TOTE.barcode);
  await waitCount(page, '#cartLines .line', 1);
  await page.evaluate(() => window.sendFix());
  await waitText(page, '#gpsChipText', '已定位');
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.deepEqual(sale.loc, { lat: 24.5, lng: 121.5, acc: 40 });
  assert.deepEqual(sale.items[0].loc, { lat: 24.5, lng: 121.5, acc: 40 });
});

test('一直定不到位：照樣結帳，位置留空', async () => {
  const page = await h.open(PHONE, ALL, { initScript: SLOW });
  await enableGps(page);
  await waitText(page, '#gpsChipText', '定位中');
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.equal(sale.loc, null);
  assert.equal(sale.items[0].loc, null);
  noErrors(page);
});

test('關掉開關：頁首標示消失，之後加入的品項不記位置', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  await openMore(page);
  await page.locator('#setGps').uncheck();
  await waitHidden(page, '#gpsChip');
  await waitHidden(page, '#gpsInfo');
  assert.equal(await dbMeta(page, 'gps'), false);
  await openCheckout(page);
  await scan(page, TOTE.barcode);
  await pay(page);
  const sale = (await dbSales(page))[0];
  assert.equal(sale.loc, null);
  assert.equal(sale.items[0].loc, null);
});

test('被拒絕之後把開關關掉再打開，會重新詢問', async () => {
  const page = await h.open(PHONE, ALL, { initScript: DENY });
  await enableGps(page);
  await waitText(page, '#gpsChipText', '未允許');
  await page.evaluate(() => {
    window.asked = 0;
    const original = navigator.geolocation.watchPosition;
    navigator.geolocation.watchPosition = function (ok, err) { window.asked += 1; return original(ok, err); };
  });
  await openMore(page);
  await page.locator('#setGps').uncheck();
  await page.locator('#setGps').check();
  await waitText(page, '#gpsChipText', '未允許');
  assert.equal(await page.evaluate(() => window.asked), 1);
});

test('點頁首的定位標示會說明目前的狀態', async () => {
  const page = await h.open(PHONE, ALL, ALLOWED);
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  await page.locator('#gpsChip').click();
  await page.waitForFunction(() => document.querySelectorAll('#toasts .toast').length > 0, null, { timeout: 3000 });
  assert.ok((await toastTexts(page)).some(t => t.indexOf('誤差約 12 公尺') >= 0));
});

test('小螢幕手機（360 寬）：頁首的店名、定位標示、今日金額排得下', async () => {
  const page = await h.open({ width: 360, height: 640 }, ALL, ALLOWED);
  await page.evaluate(async function () {
    const m = await import('./js/store.js');
    await (await m.openStore()).setMeta('shopName', '很長很長很長的店名測試');
  });
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  for (const selector of ['#gpsChip', '#todayChip']) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 360, selector + ' 超出畫面：' + JSON.stringify(box));
  }
});
