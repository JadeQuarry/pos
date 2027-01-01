// 批發：切換模式、建公司、填專屬價，到出貨、搜尋、勾已收款。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER, ready,
  scan, tapPad, dbSales, dbProducts, waitText, waitCount, waitVisible, waitHidden, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

// SHOTS=資料夾：順便存下畫面（給人看的，兩倍大）。
const scale = process.env.SHOTS ? { deviceScaleFactor: 2 } : {};
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/' + name + '.png' }); };
const tab = (page, name) => page.locator('#tabs [data-tab="' + name + '"]').click();
const priceBox = (page, company) => page.locator('#pfVendors label', { hasText: company }).locator('input');
const openProduct = async (page, id) => {
  await tab(page, 'products');
  await page.locator('#prodList .row[data-id="' + id + '"] .row-main').click();
  await waitVisible(page, '#dlgProduct');
};
const saveProduct = async (page) => {
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
};
async function setMode(page, mode) {
  await tab(page, 'more');
  await page.locator('#view-more #saleMode [data-mode="' + mode + '"]').click();
  await tab(page, 'checkout');
}
async function nameCompany(page, name) {
  await waitVisible(page, '#dlgVendor');
  await page.locator('#vdName').fill(name);
  await page.locator('#vdSave').click();
  await waitHidden(page, '#dlgVendor');
}
async function addCompany(page, name) {
  await tab(page, 'more');
  await page.locator('#btnVendorAdd').click();
  await nameCompany(page, name);
}

test('最上面一直看得到現在是零售還是批發；點它會到「更多」切換；收銀頁沒有切換鍵；重開還在', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  await waitText(page, '#top #modeChip', '零售');
  assert.equal(await page.locator('#view-checkout #saleMode').count(), 0);
  await waitHidden(page, '#wsBar');

  await page.locator('#modeChip').click();
  await waitVisible(page, '#view-more #saleMode');
  assert.equal(await page.locator('#saleMode [data-mode="retail"]').getAttribute('aria-pressed'), 'true');
  await page.locator('#saleMode [data-mode="wholesale"]').click();
  await waitText(page, '#modeChip', '批發');
  assert.equal(await page.locator('#saleMode [data-mode="wholesale"]').getAttribute('aria-pressed'), 'true');
  await shot(page, '更多');
  for (const name of ['sales', 'products', 'checkout']) {
    await tab(page, name);
    assert.ok(await page.locator('#modeChip').isVisible(), name);
  }
  await waitVisible(page, '#wsBar');
  await tab(page, 'sales');
  await page.locator('#salesMode [data-mode="wholesale"]').click();
  await waitText(page, '#wsEmpty', '還沒有批發出貨。到「更多」把收銀模式切到「批發」，出貨之後會列在這裡。');

  await page.reload();
  await ready(page);
  await waitText(page, '#modeChip', '批發');
  await setMode(page, 'retail');
  await waitText(page, '#modeChip', '零售');
  await waitHidden(page, '#wsBar');
  noErrors(page);
});

test('修改商品：沒有批發價，只有各公司的專屬價；隨時可以加新公司和它的價錢，填到一半的不會不見', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  await openProduct(page, 'a');
  assert.match(await page.locator('#dlgProduct label[for="pfPrice"]').textContent(), /^牌價$/);
  assert.doesNotMatch(await page.locator('#dlgProduct').textContent(), /批發價|售價|大盤/);
  await page.locator('#pfPrice').fill('360');

  await page.locator('#pfVendorAdd').click();                 // 一家公司都還沒有的時候也能加
  await nameCompany(page, '阿明商行');
  await page.keyboard.type('200');                            // 加完直接打它的價錢
  assert.equal(await priceBox(page, '阿明商行').inputValue(), '200');
  await page.locator('#pfVendorAdd').click();
  await nameCompany(page, '大同行');
  assert.equal(await priceBox(page, '阿明商行').inputValue(), '200');
  assert.equal(await page.locator('#pfPrice').inputValue(), '360');
  assert.equal(await priceBox(page, '大同行').getAttribute('placeholder'), '照牌價');
  await page.locator('#pfVendorAdd').scrollIntoViewIfNeeded();
  await shot(page, '商品');
  await saveProduct(page);
  const tote = (await dbProducts(page))[0];
  assert.equal(tote.price, 360);
  assert.deepEqual(Object.values(tote.vendorPrices), [200]);

  await openProduct(page, 'a');
  assert.equal(await priceBox(page, '阿明商行').inputValue(), '200');
  await priceBox(page, '大同行').fill('八十');
  await page.locator('#pfSave').click();
  await waitText(page, '#pfVendorsError', '專屬價請輸入 0 以上的整數，或留空');
  await priceBox(page, '大同行').fill('');
  await priceBox(page, '阿明商行').fill('');
  await saveProduct(page);
  assert.equal((await dbProducts(page))[0].vendorPrices, undefined);
  noErrors(page);
});

test('批發整個流程：選公司換成專屬價、留空照牌價、出貨未收、搜尋、勾已收款、改回未收', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER], scale);
  await addCompany(page, '阿明商行');
  await addCompany(page, '大同行');
  await waitCount(page, '#vendorList .vendor-row', 2);
  await openProduct(page, 'a');
  await priceBox(page, '阿明商行').fill('200');
  await saveProduct(page);

  await tab(page, 'checkout');
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartTotal', '$700');
  await setMode(page, 'wholesale');
  await waitText(page, '#payLabel', '出貨');
  await waitText(page, '#cartTotal', '$700');
  await page.locator('#btnPay').click();
  await waitText(page, '#toasts .toast:last-child', '請先選公司');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await waitText(page, '#cartTotal', '$400');
  await page.locator('#wsVendor').selectOption({ label: '大同行' });
  await waitText(page, '#cartTotal', '$700');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await page.locator('#wsShipDay').fill('2026-12-25');
  await page.reload();                                   // 重開還在
  await ready(page);
  await waitText(page, '#cartTotal', '$400');
  await shot(page, '收銀');
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  assert.equal((await dbSales(page)).length, 0);
  await page.locator('#btnPay').click();
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#cartTotal', '$0');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.wholesale.vendorName, sale.wholesale.shipDay, sale.settle.paidAt], [400, '阿明商行', '2026-12-25', null]);
  // 出完貨還是批發；公司要重新選、出貨日回到今天，才不會沿用上一張的。
  await waitText(page, '#modeChip', '批發');
  await waitText(page, '#payLabel', '出貨');
  assert.equal(await page.locator('#wsVendor').inputValue(), '');
  assert.equal(await page.locator('#wsShipDay').inputValue(), sale.day);

  await tab(page, 'sales');
  await waitText(page, '#salesList .row-owed', '未收');
  await waitText(page, '#salesMode [data-mode="wholesale"]', '公司');
  await page.locator('#salesMode [data-mode="wholesale"]').click();
  await waitText(page, '#wsOwed', '$400');
  await page.locator('#wsSearch').fill('大同');
  await waitCount(page, '#wsList .row', 0);
  await waitText(page, '#wsEmpty', '沒有符合的紀錄。');
  await page.locator('#wsSearch').fill('阿明');
  await waitCount(page, '#wsList .row', 1);
  await shot(page, '紀錄');
  await page.locator('#wsList .ws-paid').check();
  await waitText(page, '#wsList .row-settled', '已結帳');
  await waitText(page, '#wsOwed', '$0');
  await page.locator('#wsFilter [data-filter="owed"]').click();
  await waitCount(page, '#wsList .row', 0);
  await page.locator('#wsFilter [data-filter="paid"]').click();
  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  assert.match(await page.locator('#salePaidNote').textContent(), /結帳時間 \d{4}-\d\d-\d\d \d\d:\d\d/);
  await page.locator('#salePaid').uncheck();
  await waitText(page, '#salePaidNote', '未收');
  assert.equal((await dbSales(page))[0].settle.paidAt, null);
  await page.locator('#btnSaleClose').click();
  noErrors(page);
});

test('出貨清單開著的時候才去填這家公司的專屬價：回到收銀頁就是新的價錢；自己改過單價的不動', async () => {
  const page = await h.open(PHONE, [TOTE, POUCH]);
  await addCompany(page, '阿明商行');
  await setMode(page, 'wholesale');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await scan(page, TOTE.barcode);
  await scan(page, POUCH.barcode);
  await page.locator('#cartLines .line[data-key="p:b"] .line-price').click();
  await waitVisible(page, '#dlgPad');
  await page.locator('#padKeys [data-pad="clear"]').click();
  await tapPad(page, '#padKeys', '700');
  await page.locator('#btnPadOk').click();
  await waitText(page, '#cartTotal', '$1,050');
  for (const id of ['a', 'b']) {
    await openProduct(page, id);
    await priceBox(page, '阿明商行').fill('200');
    await saveProduct(page);
  }
  await tab(page, 'checkout');
  await waitText(page, '#cartTotal', '$900');
  noErrors(page);
});

test('在收銀頁直接新增公司；切回零售恢復牌價，零售結帳不受影響', async () => {
  const page = await h.open(TABLET, [Object.assign({}, TOTE, { vendorPrices: { x: 1 } })]);
  await setMode(page, 'wholesale');
  await page.locator('#wsVendor').selectOption('+');
  await nameCompany(page, '乙商店');
  assert.equal(await page.locator('#wsVendor option:checked').textContent(), '乙商店');
  await scan(page, TOTE.barcode);
  await setMode(page, 'retail');
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.payMethod, sale.wholesale], [350, '現金', undefined]);
  noErrors(page);
});

test('一直停在批發過了一夜：沒有自己選出貨日的話，就是新的這一天', async () => {
  const page = await h.open(PHONE, [TOTE]);
  await page.clock.setFixedTime(new Date('2027-01-01T20:00:00+08:00'));
  await addCompany(page, '阿明商行');
  await setMode(page, 'wholesale');
  assert.equal(await page.locator('#wsShipDay').inputValue(), '2027-01-01');
  await page.clock.setFixedTime(new Date('2027-01-02T09:00:00+08:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));      // 隔天拿起來用
  assert.equal(await page.locator('#wsShipDay').inputValue(), '2027-01-02');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#cartTotal', '$0');
  assert.equal((await dbSales(page))[0].wholesale.shipDay, '2027-01-02');
  noErrors(page);
});
