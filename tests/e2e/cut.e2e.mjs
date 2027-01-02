import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, PHONE, TOTE, COASTER, NINETY, scan, tapPad, seedPromos, dbSales, waitText, waitVisible, waitHidden, noErrors } from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: process.env.SHOTS + '/' + name + '.png' }) : null;

// 數字鍵在畫面上的位置：打的時候不能跑掉。
const padTop = async (page) => (await page.locator('#payPad').boundingBox()).y;

test('點應收打成交價：折讓、找零自己算，紀錄寫原價和折讓多少', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await waitText(page, '#payChange', '$0');   // 還沒打實收，不先說還差
  await shot(page, '1');
  const top = await padTop(page);
  await page.locator('#btnPayPrice').click();
  await tapPad(page, '#payPad', '999');
  await waitText(page, '#payNote', '不能比原本的 $350 高');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), true);
  await page.locator('#payPad [data-pad="clear"]').click();
  await waitText(page, '#payTotal', '$350');
  await tapPad(page, '#payPad', '300');
  await waitText(page, '#payTotal', '$300');
  await waitText(page, '#payNote', '原價 $350 折讓 \u2212$50');
  assert.equal(await padTop(page), top, '數字鍵不能上下跑');
  await shot(page, '2');
  await waitText(page, '#btnPayDone', '改好了');
  assert.equal(await page.locator('#payMethods button:not([disabled]), #payQuick button:not([disabled])').count(), 0);
  await page.locator('#btnPayDone').click();
  await waitText(page, '#btnPayDone', '完成結帳');
  // 再改一次，按「取消」：回到剛才的 $300，視窗還開著。
  await page.locator('#btnPayPrice').click();
  await tapPad(page, '#payPad', '100');
  await waitText(page, '#payTotal', '$100');
  await page.locator('#btnPayCancel').click();
  await waitText(page, '#payTotal', '$300');
  await waitVisible(page, '#dlgPay');
  await tapPad(page, '#payPad', '200');
  await waitText(page, '#payChange', '還差 $100');
  await page.locator('#payPad [data-pad="clear"]').click();
  await page.locator('#payQuick [data-quick="500"]').click();
  await waitText(page, '#payChange', '$200');
  await shot(page, '3');
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.cut, sale.change], [300, 50, 200]);
  await page.locator('#btnPayNext').click();
  await page.locator('#tabs [data-tab="sales"]').click();
  await waitText(page, '#sumTotal', '$300');
  await waitText(page, '#salesList .row-promo', '折讓');
  await page.locator('#salesList .row-main').click();
  await waitText(page, '#saleCut', '\u2212$50');
  await waitHidden(page, '#salePromoRow');
  await shot(page, '4');
  noErrors(page);
});

test('優惠折完再減；關掉結帳視窗，折讓就歸零；轉帳也能改價', async () => {
  const page = await h.open({ width: 360, height: 640 }, [TOTE, COASTER]);
  await seedPromos(page, [NINETY], NINETY.id);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#payMethods [data-method="轉帳"]').click();
  await page.locator('#btnPayPrice').click();
  await tapPad(page, '#payPad', '300');
  await waitText(page, '#payNote', '原價 $350 全館 9 折 \u2212$35 折讓 \u2212$15');
  await waitText(page, '#payTotal', '$300');
  await shot(page, '5');
  const box = await page.locator('#btnPayDone').boundingBox();
  assert.ok(box.y + box.height <= 640, '小手機上「完成結帳」要看得到');
  await page.locator('#btnPayDone').click();
  assert.equal(await page.locator('#payMethods [aria-pressed="true"]').textContent(), '轉帳');
  await waitText(page, '#payPaid', '$300');
  // 打到最大的金額也放得下，數字鍵不會跑掉。
  await page.locator('#payMethods [data-method="現金"]').click();
  const top = await padTop(page);
  await tapPad(page, '#payPad', '9999999');
  await waitText(page, '#payPaid', '$9,999,999');
  assert.ok(await page.locator('#payPaid').evaluate((el) => el.scrollWidth <= el.clientWidth), '金額不能超出那一格');
  assert.equal(await padTop(page), top);
  await page.locator('#btnPayCancel').click();
  await page.locator('#btnPay').click();
  await waitText(page, '#payTotal', '$315');
  noErrors(page);
});

test('修改有折讓的交易：折讓照原本的帶出來，可以改；沒有改就不存', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  const pay = async () => { await page.locator('#btnPay').click(); await waitVisible(page, '#dlgPay'); };
  const setPrice = async (n) => { await page.locator('#btnPayPrice').click(); await tapPad(page, '#payPad', n); await page.locator('#btnPayDone').click(); };
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await pay();
  await setPrice('650');
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await page.locator('#tabs [data-tab="sales"]').click();
  await page.locator('#salesList .row-main').click();
  await page.locator('#btnSaleEdit').click();
  await waitVisible(page, '#editBar');
  assert.match(await page.locator('#editWhat').textContent(), /折讓 \$50/);
  await waitText(page, '#cartTotal', '$650');
  await shot(page, '6');
  await pay();
  await waitText(page, '#payNote', '原價 $700 折讓 \u2212$50');
  await page.locator('#btnPayDone').click();
  await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('內容沒有改'));
  assert.equal((await dbSales(page)).length, 1);
  await page.locator('#btnPayCancel').click();
  await page.locator('#cartLines .line-minus').click();
  await waitText(page, '#cartTotal', '$300');
  await pay();
  await setPrice('320');
  await waitText(page, '#payTotal', '$320');
  await page.locator('#btnPayDone').click();
  await waitHidden(page, '#dlgPay');
  await waitText(page, '#sumTotal', '$320');
  const sales = await dbSales(page);
  assert.deepEqual(sales.map((s) => [s.total, s.cut, s.voided]).sort(), [[320, 30, false], [650, 50, true]]);
  noErrors(page);
});
