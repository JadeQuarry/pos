// 管理修改交易：從紀錄按「修改內容」，改完原單作廢、存成新的一筆；批發的日期直接改。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, PHONE, TOTE, POUCH, COASTER, ready, scan, dbSales, dbProducts, tapPad, waitText, waitCount, waitVisible, waitHidden, noErrors } from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

// SHOTS=資料夾：順便存下畫面（給人看的，兩倍大）。
const scale = process.env.SHOTS ? { deviceScaleFactor: 2 } : {};
const shot = async (page, name) => { if (process.env.SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: process.env.SHOTS + '/' + name + '.png' }); } };
const tab = (page, name) => page.locator('#tabs [data-tab="' + name + '"]').click();
const lastToast = (page, text) => waitText(page, '#toasts .toast:last-child', text);

async function sell(page, codes) {
  for (const code of codes) await scan(page, code);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
}
async function openFirst(page, list) {
  await page.locator(list + ' .row:not(.voided) .row-main').first().click();
  await waitVisible(page, '#dlgSale');
}
async function seedShip(page, settled, back) {
  await page.evaluate(async ([paid, isReturn]) => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    await store.saveVendor({ id: 'v1', name: '阿明商行' }, 1);
    const tote = (await store.getAllProducts()).find((p) => p.barcode === '4710000000001');
    const cart = core.addProduct(core.emptyCart(), Object.assign({}, tote, { price: 200 }), 3);
    await store.createSale({ cart, time: Date.now(), wholesale: { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-25', isReturn, stage: paid ? 'paid' : 'asking' } });
  }, [settled, !!back]);
  await page.reload();
  await ready(page);
  await tab(page, 'sales');
  await page.locator('#modeChip').click();
  await page.locator('#modeMenu [data-mode="wholesale"]').click();
}

test('修改零售：帶出一樣的內容，重新開啟還在修改；存好後原單註明改成哪一張，原本的清單放回來', async () => {
  const page = await h.open(PHONE, [TOTE, POUCH, COASTER], scale);
  const before = (await dbProducts(page)).find((p) => p.id === TOTE.id).stock;
  await sell(page, [TOTE.barcode, TOTE.barcode]);
  await scan(page, POUCH.barcode);                      // 下一位客人的，結到一半
  await tab(page, 'sales');
  await openFirst(page, '#salesList');
  await waitHidden(page, '#btnSaleDay');
  await shot(page, '1-明細');
  await page.locator('#btnSaleEdit').click();
  await waitVisible(page, '#editBar');
  await waitText(page, '#cartTotal', '$700');
  await waitText(page, '#payLabel', '儲存修改');
  await page.reload();
  await ready(page);
  await waitVisible(page, '#editBar');
  await page.locator('#modeChip').click();
  await page.locator('#modeMenu [data-mode="wholesale"]').click();
  await waitText(page, '#modeChip', '零售');
  // 沒有改就不能存。
  await page.locator('#btnPay').click();
  await waitText(page, '#payTitle', '修改交易');
  await waitText(page, '#payPaid', '$700');
  await page.locator('#btnPayDone').click();
  await lastToast(page, '沒有存成：內容沒有改');
  await page.locator('#btnPayCancel').click();
  await page.locator('.line-minus').click();
  await shot(page, '2-修改中');
  await page.locator('#btnPay').click();
  await waitText(page, '#payChange', '$350');
  await page.locator('#btnPayDone').click();
  await waitHidden(page, '#dlgPay');
  await waitVisible(page, '#view-sales');
  await waitText(page, '#sumTotal', '$350');
  const [a, b] = await dbSales(page);
  const [was, now] = a.voided ? [a, b] : [b, a];
  assert.deepEqual([was.voided, now.voided, now.total, now.no, now.from.id], [true, false, 350, was.no + '改1', was.id]);
  await waitText(page, '#salesList .row.voided .row-void', '已改成 ' + now.no);
  await shot(page, '3-紀錄');
  await openFirst(page, '#salesList');
  assert.match(await page.locator('#saleFrom').textContent(), new RegExp('^修改自 ' + was.no));
  await page.locator('#btnSaleClose').click();
  assert.equal((await dbProducts(page)).find((p) => p.id === TOTE.id).stock, before - 1);
  await tab(page, 'checkout');
  await waitHidden(page, '#editBar');
  await waitText(page, '#cartTotal', '$880');
  await waitText(page, '#payLabel', '結帳');
  noErrors(page);
});

test('不改了：改到一半先問，原單完全沒動；修改中不能再改另一筆', async () => {
  const page = await h.open(PHONE, [TOTE, POUCH]);
  await sell(page, [TOTE.barcode]);
  await sell(page, [POUCH.barcode]);
  await tab(page, 'sales');
  await openFirst(page, '#salesList');
  await page.locator('#btnSaleEdit').click();
  await waitVisible(page, '#editBar');
  await page.locator('.line-plus').click();
  await tab(page, 'sales');
  await page.locator('#salesList .row').nth(1).locator('.row-main').click();
  await page.locator('#btnSaleEdit').click();
  await waitVisible(page, '#view-checkout');
  await waitText(page, '#cartTotal', '$1,760');
  await page.locator('#btnEditCancel').click();
  await page.locator('#btnConfirmOk').click();
  await waitVisible(page, '#view-sales');
  assert.deepEqual((await dbSales(page)).map((s) => s.voided), [false, false]);
  await tab(page, 'checkout');
  await waitCount(page, '#cartLines .line', 0);
  noErrors(page);
});

test('修改已結清的出貨單：先提醒，改了金額就不先選已結清；存好公司和日期不變', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  await seedShip(page, true);
  await openFirst(page, '#wsList');
  await page.locator('#btnSaleEdit').click();
  await waitText(page, '#confirmTitle', '這張已經結清');
  await shot(page, '4-已結清提醒');
  await page.locator('#btnConfirmOk').click();
  await waitVisible(page, '#editBar');
  await waitHidden(page, '#wsBar');
  await waitHidden(page, '#btnReturn');
  await waitText(page, '#wsTotal', '$600');
  await page.locator('.line-price').click();
  await tapPad(page, '#padKeys', '150');
  await page.locator('#btnPadOk').click();
  await waitText(page, '#wsTotal', '$450');
  await page.locator('#btnShip').click();
  await waitVisible(page, '#dlgConfirm');
  assert.match(await page.locator('#confirmMessage').textContent(), /從 \$600 改成 \$450[\s\S]*這次差 \$150/);
  assert.equal(await page.locator('#confirmChoices input:checked').inputValue(), 'todo');
  await shot(page, '5-批發儲存');
  await page.locator('#btnConfirmOk').click();
  await waitVisible(page, '#view-sales');
  await waitText(page, '#wsOwed', '$450');
  const now = (await dbSales(page)).find((s) => !s.voided);
  assert.deepEqual([now.total, now.wholesale.vendorName, now.wholesale.shipDay, now.settle.paidAt], [450, '阿明商行', '2026-12-25', null]);
  noErrors(page);
});

test('修改退貨單：狀態只有未結清、已結清，先照原單的', async () => {
  const page = await h.open(PHONE, [TOTE]);
  await seedShip(page, true, true);
  await openFirst(page, '#wsList');
  await waitText(page, '#btnSaleDay', '改退貨日');
  await page.locator('#btnSaleEdit').click();
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#btnShip');
  await page.locator('.line-minus').click();
  await page.locator('#btnReturn').click();
  await waitVisible(page, '#dlgConfirm');
  assert.deepEqual(await page.locator('#confirmChoices label').allTextContents(), ['未結清', '已結清']);
  assert.equal(await page.locator('#confirmChoices input:checked').inputValue(), 'todo');
  await page.locator('#btnConfirmOk').click();
  await waitVisible(page, '#view-sales');
  const now = (await dbSales(page)).find((s) => !s.voided);
  assert.deepEqual([now.total, now.settle.paidAt], [-400, null]);
  noErrors(page);
});

test('改出貨日：直接改同一張，明細寫出原本的日期', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  await seedShip(page, false);
  await openFirst(page, '#wsList');
  await waitText(page, '#btnSaleDay', '改出貨日');
  await page.locator('#btnSaleDay').click();
  await waitVisible(page, '#dlgShipDay');
  await page.locator('#shipDayInput').fill('2026-12-27');
  await page.locator('#btnShipDayOk').click();
  await waitText(page, '#saleShip', '出貨日 2026-12-27');
  assert.match(await page.locator('#saleDays').textContent(), /出貨日 2026-12-25 改成 2026-12-27/);
  await shot(page, '6-改出貨日');
  const all = await dbSales(page);
  assert.deepEqual([all.length, all[0].wholesale.shipDay, all[0].voided], [1, '2026-12-27', false]);
  noErrors(page);
});
