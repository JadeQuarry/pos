import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  startHarness, PHONE, TOTE, POUCH, COASTER, B2G1, NINETY, marked, ready, seedSales, seedPromos, enableGps,
  scan, dbSales, dbProducts, dbPromos, dbMeta, waitText, waitCount, waitVisible, waitHidden, toastTexts, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ALL = [TOTE, POUCH, COASTER];
const DAY = 24 * 60 * 60 * 1000;
const BOM = '\uFEFF';

async function openMore(page) {
  await page.locator('#tabs [data-tab="more"]').click();
  await waitVisible(page, '#view-more');
}

async function download(page, selector) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.locator(selector).click()
  ]);
  return { name: file.suggestedFilename(), text: (await readFile(await file.path())).toString('utf8') };
}

const lines = (text) => text.slice(1).split('\r\n').filter(l => l !== '');

async function waitToast(page, part) {
  await page.waitForFunction((p) => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent.indexOf(p) >= 0), part, { timeout: 3000 });
}

// 今天兩筆（其中一筆作廢）、三天前一筆
async function withSales() {
  const page = await h.open(PHONE, ALL);
  const now = Date.now();
  await seedSales(page, [
    { items: [[POUCH, 1]], time: now - 3 * DAY },
    { items: [[TOTE, 2], [COASTER, 1]], time: now - 60000 },
    { items: [[TOTE, 1]], method: '轉帳', time: now - 30000, voided: true }
  ]);
  await openMore(page);
  return page;
}

// ---------- 匯出 CSV ----------

test('下載商品清單：Excel 可直接開，13 碼條碼受保護', async () => {
  const page = await h.open(PHONE, ALL);
  await openMore(page);
  const file = await download(page, '[data-export="products"]');
  assert.match(file.name, /^商品清單_\d{8}\.csv$/);
  assert.equal(file.text.charAt(0), BOM);
  const rows = lines(file.text);
  assert.equal(rows[0], '條碼,品名,牌價,分類,庫存,建立時間,更新時間,優惠');
  assert.equal(rows.length, 4);
  assert.ok(rows.some(r => r.indexOf('"=""4710000000001""",帆布提袋,350,提袋,5,') === 0), rows.join('\n'));
  assert.ok(rows.some(r => r.indexOf(',木質杯墊,150,餐桌,12,') === 0));
  noErrors(page);
});

test('下載銷售明細（全部）：每個品項一列，作廢交易標示作廢', async () => {
  const page = await withSales();
  await page.locator('#exportRange [data-range="all"]').click();
  const file = await download(page, '[data-export="detail"]');
  assert.equal(file.name, '銷售明細_全部.csv');
  const rows = lines(file.text);
  assert.equal(rows[0], '單號,日期,時間,狀態,付款方式,條碼,品名,分類,單價,數量,小計,折扣,折後小計,優惠,緯度,經度,定位誤差(公尺),裝置名稱');
  assert.equal(rows.length, 1 + 4);
  assert.equal(rows.filter(r => r.split(',')[3] === '作廢').length, 1);
  // 沒開優惠、沒開 GPS、沒連結（沒有裝置名稱）：折扣 0、折後小計等於小計，優惠、位置與裝置名稱留空。
  assert.ok(rows.some(r => /,正常,現金,,木質杯墊,餐桌,150,1,150,0,150,,,,,$/.test(r)), rows.join('\n'));
});

test('預設期間是今天：只匯出今天的交易', async () => {
  const page = await withSales();
  const file = await download(page, '[data-export="list"]');
  assert.match(file.name, /^交易清單_\d{8}\.csv$/);
  const rows = lines(file.text);
  assert.equal(rows[0], '單號,日期,時間,狀態,付款方式,品項數,件數,合計,實收,找零,原價合計,折扣,優惠,緯度,經度,定位誤差(公尺),裝置名稱');
  assert.equal(rows.length, 1 + 2);
});

test('每日彙總（全部）：每天一列，作廢不計入營業額', async () => {
  const page = await withSales();
  await page.locator('#exportRange [data-range="all"]').click();
  const file = await download(page, '[data-export="daily"]');
  assert.equal(file.name, '每日彙總_全部.csv');
  const rows = lines(file.text);
  assert.equal(rows[0], '日期,交易筆數,銷售件數,營業額,現金,轉帳,LINE Pay,台灣Pay,作廢筆數,作廢金額,折扣合計');
  assert.equal(rows.length, 1 + 2);
  assert.match(rows[1], /^\d{4}-\d{2}-\d{2},1,1,880,880,0,0,0,0,0,0$/);
  assert.match(rows[2], /^\d{4}-\d{2}-\d{2},1,3,850,850,0,0,0,1,350,0$/);
});

test('有優惠、有記錄位置的交易：銷售明細與交易清單帶出折扣、優惠名稱、緯度、經度', async () => {
  const CUP = { id: 'd', barcode: '4710000000004', name: '陶瓷杯', category: '餐桌', price: 150, stock: 10, createdAt: 4, updatedAt: 4 };
  const page = await h.open(PHONE, [marked(TOTE, 'p1'), marked(CUP, 'p1')], {
    geolocation: { latitude: 24.123456, longitude: 120.654321, accuracy: 12 }, permissions: ['geolocation']
  });
  await seedPromos(page, [B2G1], 'p1');
  await enableGps(page);
  await waitText(page, '#gpsChipText', '已定位');
  for (const code of [TOTE.barcode, TOTE.barcode, CUP.barcode]) await scan(page, code);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await openMore(page);

  const detail = lines((await download(page, '[data-export="detail"]')).text);
  assert.equal(detail.length, 1 + 2);
  // 最後一欄是裝置名稱：這台沒連結，所以是空的。
  assert.match(detail[1], /,帆布提袋,提袋,350,2,700,0,700,,24\.123456,120\.654321,12,$/);
  assert.match(detail[2], /,陶瓷杯,餐桌,150,1,150,150,0,買二送一,24\.123456,120\.654321,12,$/);

  const list = lines((await download(page, '[data-export="list"]')).text);
  assert.equal(list.length, 1 + 1);
  assert.match(list[1], /,正常,現金,2,3,700,700,0,850,150,買二送一,24\.123456,120\.654321,12,$/);

  const daily = lines((await download(page, '[data-export="daily"]')).text);
  assert.match(daily[1], /^\d{4}-\d{2}-\d{2},1,3,700,700,0,0,0,0,0,150$/);
  noErrors(page);
});

test('下載商品清單：「優惠」欄是商品標記的優惠名稱', async () => {
  const page = await h.open(PHONE, [marked(TOTE, 'p1'), POUCH, marked(COASTER, 'p2')]);
  await seedPromos(page, [B2G1, NINETY]);
  await openMore(page);
  const rows = lines((await download(page, '[data-export="products"]')).text);
  assert.ok(rows.some(r => /帆布提袋,350,提袋,5,.*,買二送一$/.test(r)), rows.join('\n'));
  assert.ok(rows.some(r => /木質杯墊,150,餐桌,12,.*,全館 9 折$/.test(r)), rows.join('\n'));
  assert.ok(rows.some(r => /束口收納袋,880,收納,,.*,$/.test(r)), rows.join('\n'));
});

test('備份、清除、還原之後：優惠清單、開著的優惠、商品標記與 GPS 設定都回來', async () => {
  const page = await h.open(PHONE, [marked(TOTE, 'p1'), POUCH]);
  await seedPromos(page, [B2G1, NINETY], 'p1');
  await page.evaluate(async function () {
    const m = await import('./js/store.js');
    await (await m.openStore()).setMeta('gps', true);
  });
  await openMore(page);
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#btnBackup').click()]);
  const path = await file.path();

  await page.locator('#btnWipe').click();
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#confirmTitle', '最後確認');
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  assert.deepEqual(await dbPromos(page), []);
  assert.equal(await dbMeta(page, 'activePromo'), null);

  await openMore(page);
  await page.locator('#restoreFile').setInputFiles(path);
  await waitVisible(page, '#dlgConfirm');
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  assert.deepEqual((await dbPromos(page)).map(p => p.name), ['買二送一', '全館 9 折']);
  assert.equal(await dbMeta(page, 'activePromo'), 'p1');
  assert.equal(await dbMeta(page, 'gps'), true);
  assert.equal((await dbProducts(page)).find(p => p.id === 'a').promoId, 'p1');
  await waitVisible(page, '#cartPromo');
  await waitText(page, '#cartPromoName', '買二送一');
});

test('備份、清除、還原之後：常用款的星號還在', async () => {
  const page = await h.open(PHONE, [Object.assign({}, TOTE, { star: true }), POUCH]);
  await openMore(page);
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#btnBackup').click()]);
  const path = await file.path();
  await page.locator('#btnWipe').click();
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#confirmTitle', '最後確認');
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  assert.equal((await dbProducts(page)).length, 0);
  await openMore(page);
  await page.locator('#restoreFile').setInputFiles(path);
  await waitVisible(page, '#dlgConfirm');
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  const back = await dbProducts(page);
  assert.equal(back.find(p => p.id === 'a').star, true);
  assert.equal(back.find(p => p.id === 'b').star === true, false);
});

test('GPS 手動關掉的那台：備份、清除（回到預設的開）、還原之後還是關的', async () => {
  const page = await h.open(PHONE, [TOTE]);
  await page.evaluate(async function () {
    const m = await import('./js/store.js');
    await (await m.openStore()).setMeta('gps', false);
  });
  await openMore(page);
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#btnBackup').click()]);
  const path = await file.path();

  await page.locator('#btnWipe').click();
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#confirmTitle', '最後確認');
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  assert.equal(await dbMeta(page, 'gps'), null);
  await openMore(page);
  assert.equal(await page.locator('#setGps').isChecked(), true, '清除之後是全新的狀態：預設開啟');

  await page.locator('#restoreFile').setInputFiles(path);
  await waitVisible(page, '#dlgConfirm');
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  assert.equal(await dbMeta(page, 'gps'), false);
  await openMore(page);
  assert.equal(await page.locator('#setGps').isChecked(), false);
  assert.equal(await page.locator('#gpsChip').isHidden(), true);
});

test('自訂期間：只匯出起迄日之間的交易', async () => {
  const page = await withSales();
  const old = await page.evaluate(async (ms) => (await import('./js/core.js')).dayKey(ms), Date.now() - 3 * DAY);
  await page.locator('#exportRange [data-range="custom"]').click();
  await waitVisible(page, '#exportFrom');
  await page.locator('#exportFrom').fill(old);
  await page.locator('#exportTo').fill(old);
  const file = await download(page, '[data-export="detail"]');
  assert.equal(file.name, '銷售明細_' + old.replace(/-/g, '') + '.csv');
  const rows = lines(file.text);
  assert.equal(rows.length, 1 + 1);
  assert.match(rows[1], /束口收納袋/);
});

test('自訂期間的起日晚於迄日：提示錯誤，不下載', async () => {
  const page = await withSales();
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.locator('#exportRange [data-range="custom"]').click();
  await page.locator('#exportFrom').fill('2026-12-10');
  await page.locator('#exportTo').fill('2026-12-01');
  await page.locator('[data-export="detail"]').click();
  await waitToast(page, '起日不能晚於迄日');
  await page.waitForTimeout(300);
  assert.equal(downloaded, false);
});

test('期間內沒有交易：提示沒有資料，不下載空檔', async () => {
  const page = await h.open(PHONE, ALL);
  await openMore(page);
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.locator('[data-export="detail"]').click();
  await waitToast(page, '沒有交易');
  await page.waitForTimeout(300);
  assert.equal(downloaded, false);
});

test('裝置支援分享時顯示「分享」，按下後把 CSV 檔交給系統', async () => {
  const page = await h.open(PHONE, ALL, {
    initScript: () => {
      window.__shared = [];
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d) => !!(d && d.files && d.files.length) });
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (d) => {
          const f = d.files[0];
          window.__shared.push({ name: f.name, type: f.type, text: await f.text() });
        }
      });
    }
  });
  await openMore(page);
  await waitVisible(page, '[data-share="products"]');
  await page.locator('[data-share="products"]').click();
  await page.waitForFunction(() => window.__shared.length === 1);
  const shared = await page.evaluate(() => window.__shared[0]);
  assert.match(shared.name, /^商品清單_\d{8}\.csv$/);
  assert.equal(shared.type, 'text/csv');
  assert.match(shared.text, /條碼,品名,牌價/);
});

test('裝置不支援分享時不顯示「分享」', async () => {
  const page = await h.open(PHONE, ALL, {
    initScript: () => {
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    }
  });
  await openMore(page);
  await waitCount(page, '[data-share]:visible', 0);
});

// ---------- 備份與還原 ----------

test('下載備份、清除全部資料、再還原：商品與交易都回來', async () => {
  const page = await withSales();
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#btnBackup').click()]);
  assert.match(file.suggestedFilename(), /^POS備份_\d{8}-\d{4}\.json$/);
  const path = await file.path();
  const backup = JSON.parse((await readFile(path)).toString('utf8'));
  assert.equal(backup.app, 'pos');
  assert.equal(backup.products.length, 3);
  assert.equal(backup.sales.length, 3);

  await page.locator('#saleMode [data-mode="wholesale"]').click();
  await waitText(page, '#modeChip', '批發');
  await page.locator('#btnWipe').click();
  await waitText(page, '#confirmTitle', '清除全部資料？');
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#confirmTitle', '最後確認');
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  assert.equal((await dbProducts(page)).length, 0);
  assert.equal((await dbSales(page)).length, 0);
  await waitText(page, '#modeChip', '零售');      // 收銀模式也是這台的設定，一起清掉

  await openMore(page);
  await page.locator('#restoreFile').setInputFiles(path);
  await waitVisible(page, '#dlgConfirm');
  assert.match(await page.locator('#confirmMessage').textContent(), /商品 3 項/);
  await Promise.all([page.waitForNavigation(), page.locator('#btnConfirmOk').click()]);
  await ready(page);
  assert.equal((await dbProducts(page)).length, 3);
  const sales = await dbSales(page);
  assert.equal(sales.length, 3);
  assert.equal(sales.filter(s => s.voided).length, 1);
  await waitText(page, '#todayTotal', '$850');
});

test('清除全部資料要確認兩次，中途取消就什麼都不動', async () => {
  const page = await withSales();
  await page.locator('#btnWipe').click();
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  await page.locator('#btnWipe').click();
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#confirmTitle', '最後確認');
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  assert.equal((await dbProducts(page)).length, 3);
  assert.equal((await dbSales(page)).length, 3);
});

test('還原時選到不是備份的檔案：拒絕，原本的資料不動', async () => {
  const page = await withSales();
  await page.locator('#restoreFile').setInputFiles({ name: '商品.csv', mimeType: 'text/csv', buffer: Buffer.from('品名,售價\r\n甲,100\r\n') });
  await waitToast(page, '不是本系統的備份檔');
  assert.equal(await page.locator('#dlgConfirm').isVisible(), false);
  assert.equal((await dbProducts(page)).length, 3);

  await page.locator('#restoreFile').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"app":"other","version":1,"products":[],"sales":[]}') });
  await page.waitForFunction(() => document.querySelectorAll('#toasts .toast').length >= 1);
  assert.equal((await dbProducts(page)).length, 3);
});

test('還原要先確認，取消就不還原', async () => {
  const page = await withSales();
  const backup = { app: 'pos', version: 1, exportedAt: 1, products: [], sales: [], meta: [] };
  await page.locator('#restoreFile').setInputFiles({ name: 'empty.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  assert.equal((await dbProducts(page)).length, 3);
});

test('備份後顯示上次備份時間', async () => {
  const page = await withSales();
  await page.waitForFunction(() => /尚未備份/.test(document.querySelector('#backupInfo').textContent));
  await Promise.all([page.waitForEvent('download'), page.locator('#btnBackup').click()]);
  await page.waitForFunction(() => /上次備份：\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(document.querySelector('#backupInfo').textContent));
  assert.ok((await dbMeta(page, 'lastBackupAt')) > 0);
});

test('超過 7 天沒備份又有新交易：「更多」分頁出現提醒點，備份後消失', async () => {
  const page = await h.open(PHONE, ALL);
  const now = Date.now();
  await seedSales(page, [
    { items: [[POUCH, 1]], time: now - 9 * DAY },
    { items: [[TOTE, 1]], time: now - 60000 }
  ]);
  await waitCount(page, '#tabs [data-tab="more"].has-dot', 1);
  await openMore(page);
  await Promise.all([page.waitForEvent('download'), page.locator('#btnBackup').click()]);
  await waitCount(page, '#tabs [data-tab="more"].has-dot', 0);
});

test('剛開始使用、交易還不滿 7 天：不提醒備份', async () => {
  const page = await h.open(PHONE, ALL);
  await seedSales(page, [{ items: [[TOTE, 1]], time: Date.now() - 60000 }]);
  await waitCount(page, '#tabs [data-tab="more"]', 1);
  await waitCount(page, '#tabs [data-tab="more"].has-dot', 0);
});

// ---------- 設定 ----------

test('店名已經拿掉：設定裡沒有店名欄位；以前存過的店名不會顯示，沒連結的裝置左上角與分頁標題是「POS 收銀」', async () => {
  const page = await h.open(PHONE, []);
  await page.evaluate(async function () {
    const m = await import('./js/store.js');
    await (await m.openStore()).setMeta('shopName', '小店鋪');
  });
  await page.reload();
  await ready(page);
  await waitText(page, '#appTitle', 'POS 收銀');
  assert.equal(await page.title(), 'POS 收銀');
  await openMore(page);
  assert.equal(await page.locator('#setShopName').count(), 0);
  assert.equal(await page.locator('#btnShopSave').count(), 0);
  assert.equal(await page.evaluate(() => document.querySelector('#view-more').textContent.indexOf('店名')), -1, '「更多」頁不該再出現「店名」');
  noErrors(page);
});

test('提示音開關會記住', async () => {
  const page = await h.open(PHONE, ALL);
  await openMore(page);
  assert.equal(await page.locator('#setSound').isChecked(), true);
  await page.locator('#setSound').uncheck();
  await page.waitForFunction(async () => (await (await (await import('./js/store.js')).openStore()).getMeta('sound', true)) === false);
  await page.reload();
  await ready(page);
  await openMore(page);
  assert.equal(await page.locator('#setSound').isChecked(), false);
});

test('開啟「自動停在條碼輸入框」：條碼框保持選取且不彈出螢幕鍵盤，內建掃描器填入的條碼會加入清單', async () => {
  const page = await h.open(PHONE, ALL);
  assert.equal(await page.locator('#scanBox').getAttribute('inputmode'), null);
  await openMore(page);
  await page.locator('#setAutoFocus').check();
  await page.locator('#tabs [data-tab="checkout"]').click();
  await page.waitForFunction(() => document.activeElement === document.querySelector('#scanBox'));
  assert.equal(await page.locator('#scanBox').getAttribute('inputmode'), 'none');

  await page.keyboard.insertText(TOTE.barcode);
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
  await page.locator('.line-plus').click();
  await waitText(page, '.line-qty', '2');
  await page.waitForFunction(() => document.activeElement === document.querySelector('#scanBox'));
  await page.keyboard.insertText(POUCH.barcode);
  await waitCount(page, '#cartLines .line', 2);

  await page.reload();
  await ready(page);
  await page.waitForFunction(() => document.activeElement === document.querySelector('#scanBox'));
  assert.equal(await page.locator('#scanBox').getAttribute('inputmode'), 'none');
});

test('「自動停在條碼輸入框」開著時，仍可在商品搜尋欄打字', async () => {
  const page = await h.open(PHONE, ALL);
  await openMore(page);
  await page.locator('#setAutoFocus').check();
  await page.locator('#tabs [data-tab="checkout"]').click();
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await page.locator('#pickerSearch').click();
  await page.keyboard.type('收納');
  await waitCount(page, '#pickerList .tile', 1);
  assert.equal(await page.locator('#pickerSearch').inputValue(), '收納');
});

test('使用說明裡有優惠與 GPS 的說明', async () => {
  const page = await h.open(PHONE, []);
  await openMore(page);
  const summaries = await page.locator('.help summary').allTextContents();
  assert.ok(summaries.some(s => s.indexOf('優惠') >= 0), summaries.join('｜'));
  assert.ok(summaries.some(s => s.indexOf('GPS') >= 0), summaries.join('｜'));
});

test('使用說明裡有「在試算表改商品（商品表）」與「封存舊交易」：點開看得到編號的步驟，手機上不會被撐寬', async () => {
  const page = await h.open(PHONE, []);
  await openMore(page);
  for (const [title, count] of [['在試算表改商品（商品表）', 4], ['封存舊交易', 4]]) {
    const part = page.locator('.help details').filter({ has: page.locator('summary', { hasText: new RegExp('^' + title.replace(/[（）]/g, '\\$&') + '$') }) });
    assert.equal(await part.count(), 1, title);
    assert.equal(await part.locator('ol > li').first().isVisible(), false, '還沒點開時是收起來的');
    await part.locator('summary').click();
    await part.locator('ol > li').first().waitFor({ state: 'visible' });
    assert.equal(await part.locator('ol > li').count(), count, title + ' 的步驟數');
    // 編號看得到（清單有往內縮，數字不會被切在畫面外）、字和其他說明一樣大。
    const box = await part.locator('ol > li').first().evaluate((li) => {
      const list = li.parentElement;
      const other = list.parentElement.querySelector('ul > li');
      return { type: getComputedStyle(list).listStyleType, pad: parseFloat(getComputedStyle(list).paddingLeft), size: getComputedStyle(li).fontSize, otherSize: getComputedStyle(other).fontSize, left: li.getBoundingClientRect().left };
    });
    assert.equal(box.type, 'decimal');
    assert.ok(box.pad >= 22, '編號有位置放：' + box.pad);
    assert.equal(box.size, box.otherSize);
    assert.ok(box.left >= 22);
  }
  // 出問題時去哪裡看：商品表那一段有紅色標籤的說明，「多台裝置共用」有「問題紀錄」分頁。
  const products = page.locator('.help details').filter({ has: page.locator('summary', { hasText: /^在試算表改商品（商品表）$/ }) });
  assert.equal(await products.locator('li', { hasText: '標籤變成紅色' }).isVisible(), true);
  const shared = page.locator('.help details').filter({ has: page.locator('summary', { hasText: /^多台裝置共用$/ }) });
  await shared.locator('summary').click();
  // 這一段裡提到「問題紀錄」分頁的不只一點（裝置被停用那一點也有）：這裡要的是「同步出問題去哪裡看」那一點。
  await shared.locator('li', { hasText: '同步出問題' }).filter({ hasText: '「問題紀錄」分頁' }).waitFor({ state: 'visible' });
  // 都點開之後，整頁沒有橫向捲動。
  const wide = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  assert.ok(wide.scroll <= wide.client, '沒有被撐寬：' + JSON.stringify(wide));
  noErrors(page);
});

test('顯示版本與資料保存狀態', async () => {
  const page = await h.open(PHONE, ALL);
  await openMore(page);
  assert.match(await page.locator('#appVersion').textContent(), /^\d+\.\d+\.\d+$/);
  await page.waitForFunction(() => document.querySelector('#storageInfo').textContent.indexOf('資料存在這台裝置') >= 0);
});

test('在「更多」分頁刷條碼：切回收銀並加入清單', async () => {
  const page = await h.open(PHONE, ALL);
  await openMore(page);
  await scan(page, TOTE.barcode);
  await waitVisible(page, '#view-checkout');
  await waitCount(page, '#cartLines .line', 1);
  assert.deepEqual(await toastTexts(page), []);
});
