import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TOTE, POUCH, COASTER, ready, seedSales,
  scan, dbSales, dbProducts, waitText, waitCount, waitVisible, waitHidden, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ALL = [TOTE, POUCH, COASTER];

// 用畫面結一筆帳：刷條碼、選付款方式、實收剛好。
async function sell(page, barcodes, method) {
  for (const code of barcodes) await scan(page, code);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  if (method && method !== '現金') await page.locator('#payMethods [data-method="' + method + '"]').click();
  else await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
}

async function openSales(page) {
  await page.locator('#tabs [data-tab="sales"]').click();
  await waitVisible(page, '#view-sales');
}

test('結兩筆帳後，紀錄頁顯示當日營業額、筆數、件數與兩筆交易（新的在上）', async () => {
  const page = await h.open(PHONE, ALL);
  await sell(page, [TOTE.barcode, TOTE.barcode]);          // 700
  await sell(page, [POUCH.barcode], '轉帳');               // 880
  await openSales(page);
  await waitText(page, '#sumTotal', '$1,580');
  await waitText(page, '#sumCount', '2 筆');
  await waitText(page, '#sumQty', '3 件');
  await waitText(page, '#sumVoid', '0 筆');
  await waitCount(page, '#salesList .row', 2);
  await waitText(page, '#salesList .row:nth-child(1) .row-price', '$880');
  await waitText(page, '#salesList .row:nth-child(2) .row-price', '$700');
  noErrors(page);
});

test('當日摘要列出各付款方式的金額', async () => {
  const page = await h.open(PHONE, ALL);
  await sell(page, [TOTE.barcode]);                         // 現金 350
  await sell(page, [POUCH.barcode], '轉帳');               // 轉帳 880
  await sell(page, [TOTE.barcode], '轉帳');                 // 轉帳 350
  await openSales(page);
  await waitCount(page, '#sumMethods li', 2);
  await waitText(page, '#sumMethods li:nth-child(1)', '現金 $350');
  await waitText(page, '#sumMethods li:nth-child(2)', '轉帳 $1,230');
});

test('當日摘要：LINE Pay、台灣Pay 各自列出；以前用「信用卡」記的交易照原名顯示，排在後面', async () => {
  const page = await h.open(PHONE, ALL);
  const now = Date.now();
  await seedSales(page, [
    { items: [[TOTE, 1]], method: 'LINE Pay', time: now - 4000 },      // 350
    { items: [[POUCH, 1]], method: '台灣Pay', time: now - 3000 },      // 880
    { items: [[COASTER, 1]], method: '信用卡', time: now - 2000 },     // 150（以前的付款方式）
    { items: [[COASTER, 2]], method: 'LINE Pay', time: now - 1000 }    // 300
  ]);
  await openSales(page);
  await waitText(page, '#sumTotal', '$1,680');
  await waitCount(page, '#sumMethods li', 3);
  await waitText(page, '#sumMethods li:nth-child(1)', 'LINE Pay $650');
  await waitText(page, '#sumMethods li:nth-child(2)', '台灣Pay $880');
  await waitText(page, '#sumMethods li:nth-child(3)', '信用卡 $150');
  // 每一筆交易的列上寫著付款方式（新的在上）
  assert.deepEqual(await page.locator('#salesList .row .row-cat').allTextContents(), ['LINE Pay', '信用卡', '台灣Pay', 'LINE Pay']);
  noErrors(page);
});

test('點一筆交易可看明細：品項、合計、實收與找零', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="1000"]').click();
  await page.locator('#payQuick [data-quick="1000"]').click();
  await page.locator('#btnPayDone').click();
  await page.locator('#btnPayNext').click();
  await openSales(page);
  await page.locator('#salesList .row').first().click();
  await waitVisible(page, '#dlgSale');
  assert.match(await page.locator('#saleNo').textContent(), /^\d{8}-0001$/);
  await waitCount(page, '#saleItems li', 2);
  await waitText(page, '#saleItems li:nth-child(1) .item-name', '帆布提袋');
  await waitText(page, '#saleItems li:nth-child(1) .item-calc', '$350 × 2');
  await waitText(page, '#saleItems li:nth-child(1) .item-subtotal', '$700');
  await waitText(page, '#saleTotal', '$1,580');
  await waitText(page, '#salePay', '現金 實收 $2,000 找零 $420');
  await page.locator('#btnSaleClose').click();
  await waitHidden(page, '#dlgSale');
});

test('作廢一筆交易：營業額扣掉、標示作廢、庫存回補、今日金額更新', async () => {
  const page = await h.open(PHONE, ALL);
  await sell(page, [TOTE.barcode, TOTE.barcode]);          // 700，庫存 5 → 3
  await sell(page, [POUCH.barcode]);                      // 880
  assert.equal((await dbProducts(page)).find(p => p.id === 'a').stock, 3);
  await openSales(page);
  await page.locator('#salesList .row', { hasText: '$700' }).click();
  await waitVisible(page, '#dlgSale');
  await page.locator('#btnSaleVoid').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgSale');
  await waitText(page, '#sumTotal', '$880');
  await waitText(page, '#sumCount', '1 筆');
  await waitText(page, '#sumVoid', '1 筆');
  await waitCount(page, '#salesList .row.voided', 1);
  await waitText(page, '#todayTotal', '$880');
  assert.equal((await dbProducts(page)).find(p => p.id === 'a').stock, 5);
  const voided = (await dbSales(page)).find(s => s.total === 700);
  assert.equal(voided.voided, true);
  assert.ok(voided.voidedAt > 0);
});

test('作廢要先確認，取消就不作廢', async () => {
  const page = await h.open(PHONE, ALL);
  await sell(page, [POUCH.barcode]);
  await openSales(page);
  await page.locator('#salesList .row').first().click();
  await page.locator('#btnSaleVoid').click();
  await page.locator('#btnConfirmCancel').click();
  await waitVisible(page, '#dlgSale');
  assert.equal((await dbSales(page))[0].voided, false);
});

test('已作廢的交易明細標示作廢，且不能再作廢', async () => {
  const page = await h.open(PHONE, ALL);
  await sell(page, [POUCH.barcode]);
  await openSales(page);
  await page.locator('#salesList .row').first().click();
  await page.locator('#btnSaleVoid').click();
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgSale');
  await page.locator('#salesList .row').first().click();
  await waitVisible(page, '#dlgSale');
  await waitVisible(page, '#saleVoided');
  assert.equal(await page.locator('#btnSaleVoid').isVisible(), false);
});

test('切到前一天顯示沒有交易，按「今天」回來', async () => {
  const page = await h.open(PHONE, ALL);
  await sell(page, [POUCH.barcode]);
  await openSales(page);
  await waitCount(page, '#salesList .row', 1);
  const today = await page.locator('#salesDay').inputValue();
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(await page.locator('#btnDayNext').isDisabled(), true);
  await page.locator('#btnDayPrev').click();
  await waitCount(page, '#salesList .row', 0);
  await waitVisible(page, '#salesEmpty');
  await waitText(page, '#sumTotal', '$0');
  assert.notEqual(await page.locator('#salesDay').inputValue(), today);
  assert.equal(await page.locator('#btnDayNext').isDisabled(), false);
  await page.locator('#btnDayToday').click();
  await waitCount(page, '#salesList .row', 1);
  assert.equal(await page.locator('#salesDay').inputValue(), today);
});

test('可查看過去某一天的交易', async () => {
  const page = await h.open(PHONE, ALL);
  // 直接寫入一筆三天前的交易，再重新載入
  await page.evaluate(async (pouch) => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    const time = Date.now() - 3 * 24 * 60 * 60 * 1000;
    await store.createSale({ cart: core.addProduct(core.emptyCart(), pouch), payMethod: '現金', paid: 1000, time });
  }, POUCH);
  await page.reload();
  await ready(page);
  await waitText(page, '#todayTotal', '$0');
  await openSales(page);
  await waitCount(page, '#salesList .row', 0);
  await page.locator('#btnDayPrev').click();
  await page.locator('#btnDayPrev').click();
  await page.locator('#btnDayPrev').click();
  await waitCount(page, '#salesList .row', 1);
  await waitText(page, '#sumTotal', '$880');
});

test('零售的紀錄選日期區間：整段期間的合計，清單照日期分開；超過 200 筆只列 200 筆，合計照算；切回看一天就和原本一樣', async () => {
  const page = await h.open(PHONE, ALL, process.env.SHOTS ? { deviceScaleFactor: 2 } : {});
  await page.evaluate(async ({ tote, pouch }) => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    const sell = (p, day, clock, payMethod) => store.createSale({ cart: core.addProduct(core.emptyCart(), p), payMethod, paid: 1000, time: new Date(day + 'T' + clock).getTime() });
    await sell(tote, '2026-11-30', '10:00', '現金');
    await sell(pouch, '2026-12-01', '11:00', '現金');
    await sell(tote, '2026-12-01', '15:00', '轉帳');
    await sell(tote, '2026-12-03', '09:30', '現金');
    await store.voidSale((await sell(pouch, '2026-12-03', '12:00', '現金')).id, Date.now());
    await store.saveVendor({ id: 'v1', name: '阿明商行' }, 1);
    await store.createSale({ cart: core.addProduct(core.emptyCart(), tote), time: new Date('2026-12-02T10:00').getTime(), wholesale: { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-02' } });
  }, { tote: TOTE, pouch: POUCH });
  await openSales(page);
  await waitHidden(page, '#salesCustom');
  await waitCount(page, '.rows-day', 0);
  await page.locator('#salesDate').selectOption('custom');
  await waitVisible(page, '#salesCustom');
  await waitHidden(page, '#salesDayNav');
  await page.locator('#salesFrom').fill('2026-12-01');
  await page.locator('#salesTo').fill('2026-12-03');
  await waitText(page, '#sumTotal', '$1,580');
  await waitText(page, '#sumCount', '3 筆');
  await waitText(page, '#sumVoid', '1 筆');
  await waitText(page, '#sumMethods', '現金 $1,230轉帳 $350');
  assert.deepEqual(await page.locator('.rows-day').allTextContents(), ['2026-12-03，1 筆 $350', '2026-12-01，2 筆 $1,230'], '批發那天不列');
  assert.deepEqual(await page.locator('#salesList .row-price').allTextContents(), ['$880', '$350', '$350', '$880']);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/零售區間.png' });
  await page.locator('#salesList .row-main').last().click();
  await waitVisible(page, '#dlgSale');
  await waitText(page, '#saleTotal', '$880');
  await page.locator('#btnSaleClose').click();
  await page.locator('#salesDate').selectOption('all');
  await waitText(page, '#sumTotal', '$1,930');
  await waitHidden(page, '#salesCustom');

  await page.evaluate(async (tote) => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    for (let n = 0; n < 200; n++) await store.createSale({ cart: core.addProduct(core.emptyCart(), tote), payMethod: '現金', paid: 1000, time: new Date('2026-10-01T10:00').getTime() + n * 1000 });
  }, TOTE);
  await page.locator('#salesDate').selectOption('last');
  await page.locator('#salesDate').selectOption('all');
  await waitText(page, '#sumCount', '204 筆');
  await waitCount(page, '#salesList .row', 200);
  await waitText(page, '.rows-more', '還有 5 筆沒列出，合計有算進去。請把日期選短一點。');
  await page.locator('#salesDate').selectOption('custom');
  await page.locator('#salesFrom').fill('2020-01-01');
  await page.locator('#salesTo').fill('2020-01-02');
  await waitText(page, '#salesEmpty', '這段期間沒有零售交易。');
  await page.locator('#salesDate').selectOption('day');
  await waitVisible(page, '#salesDayNav');
  await waitHidden(page, '#salesCustom');
  await waitText(page, '#salesEmpty', '這一天沒有零售交易。');
  noErrors(page);
});

test('點頁首的今日金額會切到紀錄頁', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#todayChip').click();
  await waitVisible(page, '#view-sales');
});
