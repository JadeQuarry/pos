import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, PHONE, TOTE, COASTER, NINETY, scan, tapPad, seedPromos, dbSales, waitText, waitVisible, waitHidden, noErrors } from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: process.env.SHOTS + '/' + name + '.png' }) : null;

test('結帳時折讓：應收、找零照減完的算，紀錄寫原價和減了多少', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await shot(page, '1');
  await page.locator('#btnPayCut').click();
  await waitText(page, '#padTitle', '折讓（原本 $350）');
  await tapPad(page, '#padKeys', '999');
  await waitText(page, '#padNote', '最多折讓 $350');
  assert.equal(await page.locator('#btnPadOk').isDisabled(), true);
  await page.locator('#padKeys [data-pad="clear"]').click();
  await tapPad(page, '#padKeys', '50');
  await waitText(page, '#padNote', '折讓後收 $300');
  await shot(page, '2');
  await page.locator('#btnPadOk').click();
  await waitText(page, '#payTotal', '$300');
  await waitText(page, '#payNote', '原價 $350 折讓 \u2212$50');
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

test('優惠折完再減；關掉結帳視窗，折讓就歸零；別的數字鍵盤沒有折讓的說明', async () => {
  const page = await h.open({ width: 360, height: 640 }, [TOTE, COASTER]);
  await seedPromos(page, [NINETY], NINETY.id);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#btnPayCut').click();
  await tapPad(page, '#padKeys', '15');
  await page.locator('#btnPadOk').click();
  await waitText(page, '#payNote', '原價 $350 全館 9 折 \u2212$35 折讓 \u2212$15');
  await waitText(page, '#payTotal', '$300');
  await shot(page, '5');
  const box = await page.locator('#btnPayDone').boundingBox();
  assert.ok(box.y + box.height <= 640, '小手機上「完成結帳」要看得到');
  await page.locator('#btnPayCancel').click();
  await page.locator('#cartLines .line-qty').click();
  await waitHidden(page, '#padNote');
  await page.locator('#btnPadCancel').click();
  await page.locator('#btnPay').click();
  await waitText(page, '#payTotal', '$315');
  noErrors(page);
});
