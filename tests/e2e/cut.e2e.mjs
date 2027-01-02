import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, PHONE, TOTE, COASTER, NINETY, scan, tapPad, seedPromos, dbSales, waitText, waitVisible, waitHidden, noErrors } from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: process.env.SHOTS + '/' + name + '.png' }) : null;

// 數字鍵和「完成結帳」在畫面上的位置：打的時候不能跑掉。
const places = (page) => page.evaluate(() => ['#payPad', '#btnPayDone'].map((s) => document.querySelector(s).getBoundingClientRect().top));
// 數字鍵現在打的是哪一格（黃框的那一格）。
const typingIn = (page) => page.locator('.pay-field[aria-pressed="true"]').evaluateAll((els) => els.map((el) => el.id).join());
const clearPad = (page) => page.locator('#payPad [data-pad="clear"]').click();
// 改價：點應收那一格，直接打講好的價錢。
const setPrice = async (page, n) => { await page.locator('#btnPayPrice').click(); await tapPad(page, '#payPad', n); };

test('點應收直接打成交價：原價劃掉，折讓、找零自己算，紀錄寫原價和折讓多少', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  for (let i = 0; i < 3; i++) await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await waitText(page, '#payTotal', '$1,050');
  await waitText(page, '#payPaid', '$1,050');
  await waitText(page, '#payWas', '');
  assert.equal(await typingIn(page), 'btnPayPaid');
  assert.equal(await page.locator('#btnPayPrice .pay-pen').isVisible(), true, '應收要有鉛筆');
  await shot(page, '1');
  const at = await places(page);

  // 打得比原價高：說不行、不能完成；點回實收就不算。
  await page.locator('#btnPayPrice').click();
  assert.equal(await typingIn(page), 'btnPayPrice');
  await tapPad(page, '#payPad', '9999');
  await waitText(page, '#payNote', '不能比原本的 $1,050 高');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), true);
  await page.locator('#btnPayPaid').click();
  await waitText(page, '#payTotal', '$1,050');
  await waitHidden(page, '#payNote');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), false);

  // 1,050 改成 1,000：1,050 劃掉，實收是剛好的話跟著變，可以直接完成。
  await setPrice(page, '1000');
  await waitText(page, '#payTotal', '$1,000');
  await waitText(page, '#payWas s', '$1,050');
  assert.match(await page.locator('#payWas s').evaluate((el) => getComputedStyle(el).textDecorationLine), /line-through/);
  await waitText(page, '#payNote', '原價 $1,050 折讓 −$50');
  await waitText(page, '#payPaid', '$1,000');
  await waitText(page, '#payChange', '$0');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
  assert.deepEqual(await places(page), at, '數字鍵和「完成結帳」不能上下跑');
  await shot(page, '2');

  // 客人給 1,500；再改一次價，1,500 留著、找零重算；按「清除」就是原價。
  await page.locator('#btnPayPaid').click();
  await tapPad(page, '#payPad', '1500');
  await waitText(page, '#payChange', '$500');
  await shot(page, '3');
  await page.locator('#btnPayPrice').click();
  await clearPad(page);
  await waitText(page, '#payTotal', '$1,050');
  await waitText(page, '#payWas', '');
  await waitHidden(page, '#payNote');
  await waitText(page, '#payChange', '$450');
  await tapPad(page, '#payPad', '1000');
  await waitText(page, '#payChange', '$500');
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await waitText(page, '#payDoneChange', '$500');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.cut, sale.paid, sale.change], [1000, 50, 1500, 500]);
  await page.locator('#btnPayNext').click();
  await page.locator('#tabs [data-tab="sales"]').click();
  await waitText(page, '#sumTotal', '$1,000');
  await waitText(page, '#salesList .row-promo', '折讓');
  await page.locator('#salesList .row-main').click();
  await waitText(page, '#saleCut', '−$50');
  await waitHidden(page, '#salePromoRow');
  await shot(page, '4');
  noErrors(page);
});

test('優惠折完再減；轉帳也能改價；關掉結帳視窗，折讓就歸零', async () => {
  const page = await h.open({ width: 360, height: 640 }, [TOTE, COASTER]);
  const keysOn = () => page.locator('#payPad button:not([disabled])').count();
  await seedPromos(page, [NINETY], NINETY.id);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitText(page, '#payTotal', '$315');
  await waitText(page, '#payWas s', '$350');
  await waitText(page, '#payNote', '原價 $350 全館 9 折 −$35');
  const at = await places(page);
  // 轉帳：數字鍵平常不能按，點了應收才能按。
  await page.locator('#payMethods [data-method="轉帳"]').click();
  assert.deepEqual([await typingIn(page), await keysOn()], ['', 0]);
  await page.locator('#btnPayPrice').click();
  assert.deepEqual([await typingIn(page), await keysOn()], ['btnPayPrice', 12]);
  await tapPad(page, '#payPad', '300');
  await waitText(page, '#payTotal', '$300');
  await waitText(page, '#payWas s', '$350');
  await waitText(page, '#payNote', '原價 $350 全館 9 折 −$35 折讓 −$15');
  await waitText(page, '#payPaid', '$300');
  await shot(page, '5');
  // 換付款方式，改好的價錢留著。
  await page.locator('#payMethods [data-method="LINE Pay"]').click();
  assert.deepEqual([await typingIn(page), await keysOn()], ['', 0]);
  await waitText(page, '#payTotal', '$300');
  await page.locator('#payMethods [data-method="現金"]').click();
  assert.equal(await typingIn(page), 'btnPayPaid');
  await waitText(page, '#payPaid', '$300');
  assert.deepEqual(await places(page), at);
  const box = await page.locator('#btnPayDone').boundingBox();
  assert.ok(box.y + box.height <= 640, '小手機上「完成結帳」要看得到');
  await page.locator('#btnPayCancel').click();
  await page.locator('#btnPay').click();
  await waitText(page, '#payTotal', '$315');
  await waitText(page, '#payNote', '原價 $350 全館 9 折 −$35');
  noErrors(page);
});

test('窄手機：劃掉的原價不會碰到鉛筆，五位數和最大的金額都不會超出那一格', async () => {
  const BIG = Object.assign({}, TOTE, { price: 12340 });
  for (const width of [360, 320]) {
    const page = await h.open({ width, height: 640 }, [BIG]);
    const fits = () => page.evaluate(() => {
      const side = (sel) => document.querySelector(sel).getBoundingClientRect();
      const s = document.querySelector('#payWas s');
      return {
        whole: Array.from(document.querySelectorAll('.pay-field-top, .pay-field b')).every((el) => el.scrollWidth <= el.clientWidth),
        apart: !s || side('.pay-pen').right + 2 <= s.getBoundingClientRect().left
      };
    });
    await scan(page, BIG.barcode);
    await page.locator('#btnPay').click();
    await waitVisible(page, '#dlgPay');
    const at = await places(page);
    await setPrice(page, '12010');
    await waitText(page, '#payWas s', '$12,340');
    assert.deepEqual(await fits(), { whole: true, apart: true }, '寬 ' + width);
    await page.locator('#btnPayPaid').click();
    await tapPad(page, '#payPad', '9999999');
    await waitText(page, '#payPaid', '$9,999,999');
    assert.deepEqual(await fits(), { whole: true, apart: true }, '寬 ' + width);
    assert.deepEqual(await places(page), at);
    noErrors(page);
  }
});

test('優惠名稱長、手機窄：改價以後數字鍵不會往下跑，「折讓」和金額不會斷成兩行', async () => {
  const LONG = Object.assign({}, NINETY, { name: '週年慶全館 9 折' });
  for (const width of [390, 320]) {
    const page = await h.open({ width, height: 700 }, [TOTE]);
    await seedPromos(page, [LONG], LONG.id);
    for (let i = 0; i < 3; i++) await scan(page, TOTE.barcode);
    await page.locator('#btnPay').click();
    await waitVisible(page, '#dlgPay');
    await waitText(page, '#payNote', '原價 $1,050 週年慶全館 9 折 −$105');
    const at = await places(page);
    await setPrice(page, '900');
    await waitText(page, '#payNote', '原價 $1,050 週年慶全館 9 折 −$105 折讓 −$45');
    assert.deepEqual(await places(page), at, '寬 ' + width);
    const last = await page.locator('#payNote span').last().evaluate((el) => el.getBoundingClientRect().height);
    assert.ok(last < 30, '「折讓 −$45」要在同一行（寬 ' + width + '）');
    noErrors(page);
  }
});

test('修改有折讓的交易：折讓照原本的帶出來，可以改；沒有改就不存', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  const pay = async () => { await page.locator('#btnPay').click(); await waitVisible(page, '#dlgPay'); };
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await pay();
  await setPrice(page, '650');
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
  await waitText(page, '#payWas s', '$700');
  await waitText(page, '#payNote', '原價 $700 折讓 −$50');
  await page.locator('#btnPayDone').click();
  await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('內容沒有改'));
  assert.equal((await dbSales(page)).length, 1);
  await page.locator('#btnPayCancel').click();
  await page.locator('#cartLines .line-minus').click();
  await waitText(page, '#cartTotal', '$300');
  await pay();
  await setPrice(page, '320');
  await waitText(page, '#payTotal', '$320');
  await page.locator('#btnPayDone').click();
  await waitHidden(page, '#dlgPay');
  await waitText(page, '#sumTotal', '$320');
  const sales = await dbSales(page);
  assert.deepEqual(sales.map((s) => [s.total, s.cut, s.voided]).sort(), [[320, 30, false], [650, 50, true]]);
  noErrors(page);
});
