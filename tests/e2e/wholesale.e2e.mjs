// 批發（大盤）：從建大盤、填專屬價，到出貨、搜尋、勾已收款。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TABLET, TOTE, COASTER, ready,
  scan, dbSales, dbProducts, waitText, waitCount, waitVisible, waitHidden, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/' + name + '.png' }); };
const tab = (page, name) => page.locator('#tabs [data-tab="' + name + '"]').click();

async function addVendor(page, name) {
  await tab(page, 'more');
  await page.locator('#btnVendorAdd').click();
  await page.locator('#vdName').fill(name);
  await page.locator('#vdSave').click();
  await waitHidden(page, '#dlgVendor');
}

test('批發整個流程：建大盤、填專屬價、出貨未收、搜尋、勾已收款、改回未收', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  await addVendor(page, '阿明商行');
  await addVendor(page, '大同行');
  await waitCount(page, '#vendorList .vendor-row', 2);

  await tab(page, 'products');
  await page.locator('#prodList .row[data-id="a"] .row-main').click();
  await page.locator('#pfWholesale').fill('250');
  await page.locator('#pfVendors label', { hasText: '阿明商行' }).locator('input').fill('200');
  await page.locator('#pfWholesale').scrollIntoViewIfNeeded();
  await shot(page, '商品');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  const tote = (await dbProducts(page)).find((p) => p.id === 'a');
  assert.equal(tote.wholesale, 250);
  assert.deepEqual(Object.values(tote.vendorPrices), [200]);

  await tab(page, 'checkout');
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartTotal', '$700');
  await page.locator('#saleMode [data-mode="wholesale"]').click();
  await waitText(page, '#cartTotal', '$500');
  await waitText(page, '#payLabel', '出貨');
  await page.locator('#btnPay').click();
  await waitText(page, '#toasts .toast:last-child', '請先選大盤');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await waitText(page, '#cartTotal', '$400');
  await page.locator('#wsShipDay').fill('2026-12-25');
  await page.reload();                                   // 重開還在
  await ready(page);
  await waitText(page, '#cartTotal', '$400');
  await shot(page, '收銀');
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgConfirm');
  await shot(page, '確認出貨');
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  assert.equal((await dbSales(page)).length, 0);
  await page.locator('#btnPay').click();
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#payLabel', '結帳');               // 自動切回零售
  await waitText(page, '#cartTotal', '$0');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.wholesale.vendorName, sale.wholesale.shipDay, sale.settle.paidAt], [400, '阿明商行', '2026-12-25', null]);

  await tab(page, 'sales');
  await waitText(page, '#salesList .row-owed', '未收');
  await page.locator('#salesMode [data-mode="wholesale"]').click();
  await waitText(page, '#wsOwed', '$400');
  await page.locator('#wsSearch').fill('大同');
  await waitCount(page, '#wsList .row', 0);
  await waitText(page, '#wsEmpty', '沒有符合的紀錄。');
  await page.locator('#wsSearch').fill('阿明');
  await waitCount(page, '#wsList .row', 1);
  await shot(page, '紀錄-未收');
  await page.locator('#wsList .ws-paid').check();
  await waitText(page, '#wsList .row-settled', '已結帳');
  await waitText(page, '#wsOwed', '$0');
  await shot(page, '紀錄-已結帳');
  await page.locator('#wsFilter [data-filter="owed"]').click();
  await waitCount(page, '#wsList .row', 0);
  await page.locator('#wsFilter [data-filter="paid"]').click();
  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  assert.match(await page.locator('#salePaidNote').textContent(), /結帳時間 \d{4}-\d\d-\d\d \d\d:\d\d/);
  await shot(page, '明細');
  await page.locator('#salePaid').uncheck();
  await waitText(page, '#salePaidNote', '未收');
  assert.equal((await dbSales(page))[0].settle.paidAt, null);
  await page.locator('#btnSaleClose').click();
  noErrors(page);
});

test('在收銀頁直接新增大盤；切回零售恢復售價，零售結帳不受影響', async () => {
  const page = await h.open(TABLET, [TOTE]);
  await page.locator('#saleMode [data-mode="wholesale"]').click();
  await page.locator('#wsVendor').selectOption('+');
  await page.locator('#vdName').fill('乙商店');
  await page.locator('#vdSave').click();
  await waitHidden(page, '#dlgVendor');
  assert.equal(await page.locator('#wsVendor option:checked').textContent(), '乙商店');
  await shot(page, '平板');
  await scan(page, TOTE.barcode);
  await page.locator('#saleMode [data-mode="retail"]').click();
  await waitHidden(page, '#wsBar');
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.payMethod, sale.wholesale], [350, '現金', undefined]);
  noErrors(page);
});
