// 批發：切換模式、建公司、填專案價，到出貨、搜尋、收款、退貨。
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
// 商品表單的「各公司的專案價」：先在選單選公司，旁邊那一格就是它的價錢。
const ownBox = (page) => page.locator('#pfVendorPrice');
async function pickInForm(page, company) {
  const id = await page.locator('#pfVendor option', { hasText: company }).first().getAttribute('value');
  await page.locator('#pfVendor').selectOption(id);
}
async function setOwn(page, company, price) {
  await pickInForm(page, company);
  await ownBox(page).fill(price);
}
async function ownOf(page, company) {
  await pickInForm(page, company);
  return ownBox(page).inputValue();
}
async function addInForm(page, name) {
  await page.locator('#pfVendor').selectOption({ label: '＋ 新增公司' });
  await nameCompany(page, name);
}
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

// 直接寫入一張出貨單（lines：商品加上 price 單價、qty 數量），打開紀錄頁的公司清單。
async function seedShipment(page, lines) {
  await page.evaluate(async (list) => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    const cart = list.reduce((c, p) => core.addProduct(c, p, p.qty), core.emptyCart());
    await store.createSale({ cart, time: Date.now(), wholesale: { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-25' } });
  }, lines);
  await page.reload();
  await ready(page);
  await showCompanies(page);
}
async function showCompanies(page) {
  await tab(page, 'sales');
  await page.locator('#salesMode [data-mode="wholesale"]').click();
}
const openSettle = async (page) => {
  await page.locator('#wsList .ws-paid').click();
  await waitVisible(page, '#dlgSettle');
};
const saveSettle = async (page) => {
  await page.locator('#btnSettleOk').click();
  await waitHidden(page, '#dlgSettle');
};
// 收款視窗下面的四個金額：出貨、退貨、應收、實收。
async function waitSums(page, want) {
  const read = () => page.evaluate(() => ['settleShipped', 'settleBack', 'settleDue', 'settleNow'].map((id) => document.getElementById(id).textContent).join(' '));
  for (let n = 0; n < 50 && await read() !== want; n++) await page.waitForTimeout(20);
  assert.equal(await read(), want);
}
const line = (name) => '#settleItems li:has(.item-name:text-is("' + name + '"))';
const backOf = (page, name) => page.locator(line(name) + ' .line-qty').textContent();
async function padIn(page, button, digits) {
  await page.locator(button).click();
  await waitVisible(page, '#dlgPad');
  await page.locator('#padKeys [data-pad="clear"]').click();
  await tapPad(page, '#padKeys', digits);
  await page.locator('#btnPadOk').click();
  await waitHidden(page, '#dlgPad');
}
const lastToast = (page, text) => waitText(page, '#toasts .toast:last-child', text);
const SHIPPED = [Object.assign({}, TOTE, { price: 200, qty: 3 }), Object.assign({}, COASTER, { price: 90, qty: 2 })];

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

test('修改商品：沒有批發價，只有各公司的專案價；公司用選單選，再多也只有一格；隨時可以加新公司，填到一半的不會不見', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  await openProduct(page, 'a');
  assert.match(await page.locator('#dlgProduct label[for="pfPrice"]').textContent(), /^牌價$/);
  assert.doesNotMatch(await page.locator('#dlgProduct').textContent(), /批發價|售價|大盤/);
  await page.locator('#pfPrice').fill('360');

  await waitText(page, '#pfVendor option:checked', '還沒有公司');
  assert.equal(await ownBox(page).isDisabled(), true);        // 沒選公司就不能打，免得不知道打到哪一家
  await waitHidden(page, '#pfVendorsSet');

  await addInForm(page, '阿明商行');                          // 一家公司都還沒有的時候也能加
  await page.keyboard.type('200');                            // 加完直接打它的價錢
  assert.equal(await ownBox(page).inputValue(), '200');
  await waitText(page, '#pfVendorsSet', '已設定：阿明商行 $200');
  await addInForm(page, '大同行');
  assert.equal(await ownBox(page).inputValue(), '');
  assert.equal(await ownBox(page).getAttribute('placeholder'), '照牌價');
  assert.equal(await page.locator('#pfPrice').inputValue(), '360');
  await page.locator('#pfVendor').selectOption({ label: '＋ 新增公司' });      // 按了又取消：還是原本那一家
  await waitVisible(page, '#dlgVendor');
  await page.locator('#vdCancel').click();
  await waitHidden(page, '#dlgVendor');
  await waitText(page, '#pfVendor option:checked', '大同行');
  await page.locator('#pfVendor').scrollIntoViewIfNeeded();
  await shot(page, '商品');
  await ownBox(page).fill('1080');
  await waitText(page, '#pfVendorsSet', '已設定：大同行 $1,080、阿明商行 $200');
  assert.deepEqual(await page.locator('#pfVendor option').allTextContents(), ['選公司', '大同行（$1,080）', '阿明商行（$200）', '＋ 新增公司']);
  assert.equal(await page.locator('#dlgProduct .vendor-price input').count(), 1);
  await setOwn(page, '大同行', '');
  await saveProduct(page);
  const tote = (await dbProducts(page))[0];
  assert.equal(tote.price, 360);
  assert.deepEqual(Object.values(tote.vendorPrices), [200]);

  await openProduct(page, 'a');
  await waitText(page, '#pfVendorsSet', '已設定：阿明商行 $200');
  assert.equal(await ownOf(page, '阿明商行'), '200');
  await page.keyboard.type('190');                            // 選了公司就直接打，蓋掉原本的價錢
  assert.equal(await ownOf(page, '阿明商行'), '190');
  await setOwn(page, '大同行', '八十');
  await pickInForm(page, '阿明商行');
  await page.locator('#pfSave').click();                      // 填錯的那一家不在畫面上：跳過去給他看
  await waitText(page, '#pfVendorsError', '「大同行」的專案價請輸入 0 以上的整數，或留空');
  await waitText(page, '#pfVendor option:checked', '大同行');
  assert.equal(await ownBox(page).inputValue(), '八十');
  await setOwn(page, '大同行', '');
  await setOwn(page, '阿明商行', '');
  await saveProduct(page);
  assert.equal((await dbProducts(page))[0].vendorPrices, undefined);
  noErrors(page);
});

test('批發的商品頁：選公司之後，牌價旁邊多出這家公司的專案價；點商品直接改這一家；不會動到收銀頁排好的單', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER], scale);
  await addCompany(page, '阿明商行');
  await addCompany(page, '大同行');
  await openProduct(page, 'a');
  assert.equal(await page.locator('#pfVendor').inputValue(), '');         // 零售的時候沒有先選哪一家
  await setOwn(page, '阿明商行', '200');
  await setOwn(page, '大同行', '180');
  await saveProduct(page);
  const figures = (id) => '#prodList .row[data-id="' + id + '"] .row-figures';
  await waitHidden(page, '#prodWs');
  await waitText(page, figures('a'), '$350庫存 5');

  await setMode(page, 'wholesale');
  await tab(page, 'products');
  await waitVisible(page, '#prodWs');
  await waitText(page, '#prodVendor option:checked', '請選擇');
  await waitText(page, figures('a'), '$350庫存 5');                        // 還沒選公司：只有牌價
  await tab(page, 'checkout');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartTotal', '$200');
  await tab(page, 'products');
  await waitText(page, '#prodVendor option:checked', '阿明商行');          // 跟著收銀頁選的那一家
  await waitText(page, figures('a'), '牌價$350專案價$200庫存 5');
  await waitText(page, figures('c'), '牌價$150專案價照牌價庫存 12');
  await shot(page, '商品頁');

  await page.locator('#prodVendor').selectOption({ label: '大同行' });
  await waitText(page, figures('a'), '牌價$350專案價$180庫存 5');
  await page.locator('#prodList .row[data-id="c"] .row-main').click();
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfVendor option:checked', '大同行');              // 已經幫他選好，直接打
  await page.keyboard.type('90');
  await saveProduct(page);
  await waitText(page, figures('c'), '牌價$150專案價$90庫存 12');
  await tab(page, 'checkout');
  await waitText(page, '#wsVendor option:checked', '阿明商行');            // 收銀頁那張單不受影響
  await waitText(page, '#cartTotal', '$200');

  await tab(page, 'products');
  await page.locator('#prodVendor').selectOption({ label: '＋ 新增公司' });
  await nameCompany(page, '乙商店');
  await waitText(page, '#prodVendor option:checked', '乙商店');
  await waitText(page, figures('a'), '牌價$350專案價照牌價庫存 5');
  await setMode(page, 'retail');
  await tab(page, 'products');
  await waitHidden(page, '#prodWs');
  await waitText(page, figures('a'), '$350庫存 5');
  noErrors(page);
});

test('批發整個流程：選公司換成專案價、留空照牌價、出貨未收、搜尋、勾已收款、改回未收', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER], scale);
  await addCompany(page, '阿明商行');
  await addCompany(page, '大同行');
  await waitCount(page, '#vendorList .vendor-row', 2);
  await openProduct(page, 'a');
  await setOwn(page, '阿明商行', '200');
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
  await openSettle(page);                                // 勾下去先看金額，按確定才算收到
  await waitText(page, '#settleWho', '阿明商行 出貨 2026-12-25');
  await waitSums(page, '$400 $0 $400 $400');
  await page.locator('#btnSettleCancel').click();
  await waitHidden(page, '#dlgSettle');
  assert.equal(await page.locator('#wsList .ws-paid').isChecked(), false);
  await openSettle(page);
  await saveSettle(page);
  await lastToast(page, '阿明商行 已結帳，實收 $400');
  await waitText(page, '#wsList .row-settled', '已結帳');
  assert.equal(await page.locator('#wsList .ws-paid').isChecked(), true);
  await waitText(page, '#wsOwed', '$0');
  await page.locator('#wsFilter [data-filter="owed"]').click();
  await waitCount(page, '#wsList .row', 0);
  await page.locator('#wsFilter [data-filter="paid"]').click();
  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  assert.match(await page.locator('#saleState').textContent(), /^已結帳 \d{4}-\d\d-\d\d \d\d:\d\d/);
  await page.locator('#btnSaleSettle').click();          // 在明細裡也能改
  await waitText(page, '#settleBeforeText', '已結帳，收了 $400');
  await page.locator('#btnSettleReset').click();
  await waitVisible(page, '#dlgConfirm');
  await waitText(page, '#confirmMessage', '收款會全部拿掉，變成還差 $400。已經登記的退貨不變。');
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgSettle');
  await waitText(page, '#saleState', '未收，還差 $400');
  assert.equal((await dbSales(page))[0].settle.paidAt, null);
  await page.locator('#btnSaleClose').click();
  noErrors(page);
});

test('收款視窗：刷一下退 1 個，也能按加減、點數字打；應收跟著變；沒收齊留在未收，下次接著收，差額可以不收', async () => {
  const page = await h.open(PHONE, [TOTE, POUCH, COASTER], scale);
  await seedShipment(page, SHIPPED);
  await openSettle(page);
  await waitSums(page, '$780 $0 $780 $780');
  await waitText(page, '#settleOutcome', '按確定就是已結帳');
  await scan(page, TOTE.barcode);
  await waitSums(page, '$780 −$200 $580 $580');
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);                        // 出貨只有 3 個
  await lastToast(page, '「帆布提袋」出貨 3 個，已經全部退了');
  await scan(page, POUCH.barcode);
  await lastToast(page, '這張出貨單沒有「束口收納袋」');
  await scan(page, '4710000000099');
  await lastToast(page, '這張出貨單沒有條碼 4710000000099');
  await waitSums(page, '$780 −$600 $180 $180');
  await page.locator(line('帆布提袋') + ' .line-minus').click();
  await padIn(page, line('木質杯墊') + ' .line-qty', '9');
  await lastToast(page, '「木質杯墊」出貨 2 個，退貨請填 0 到 2');
  assert.equal(await backOf(page, '木質杯墊'), '0');
  await padIn(page, line('木質杯墊') + ' .line-qty', '1');
  await waitSums(page, '$780 −$490 $290 $290');
  await shot(page, '收款');

  await padIn(page, '#settleNow', '300');
  await lastToast(page, '最多收 $290');
  await waitSums(page, '$780 −$490 $290 $290');
  await page.locator('#btnSettleFull').click();          // 只登記退貨，錢還沒收
  await waitSums(page, '$780 −$490 $290 $0');
  await waitText(page, '#settleOutcome', '按確定先記未收，還差 $290');
  await page.locator('#btnSettleFull').click();
  await waitSums(page, '$780 −$490 $290 $290');
  await padIn(page, '#settleNow', '100');
  await waitText(page, '#settleOutcome', '按確定先記未收，還差 $190');
  await scan(page, TOTE.barcode);                        // 又退一個：應收比剛剛打的還少，就照應收
  await waitSums(page, '$780 −$690 $90 $90');
  await page.locator(line('帆布提袋') + ' .line-minus').click();
  await waitSums(page, '$780 −$490 $290 $100');
  await saveSettle(page);
  await lastToast(page, '阿明商行 未收，還差 $190');
  await waitText(page, '#wsOwed', '$190');
  await waitText(page, '#wsList .row-figures', '$290退貨 $490還差 $190');
  assert.equal(await page.locator('#wsList .ws-paid').isChecked(), false);
  assert.deepEqual((await dbProducts(page)).filter((p) => p.stock !== null).map((p) => [p.name, p.stock]).sort(), [['帆布提袋', 4], ['木質杯墊', 11]].sort());

  await openSettle(page);                                // 下次再來收：只要填這次收的
  await waitText(page, '#settleBeforeText', '之前收了 $100');
  await waitText(page, '#settleNowLabel', '這次收');
  await waitSums(page, '$780 −$490 $290 $190');
  assert.equal(await backOf(page, '帆布提袋') + await backOf(page, '木質杯墊'), '21');
  await waitHidden(page, '#settleWaiveRow');
  await padIn(page, '#settleNow', '150');
  await waitText(page, '#settleWaiveText', '差額 $40 不收了');
  await page.locator('#settleWaive').check();
  await waitText(page, '#settleOutcome', '按確定就是已結帳，少收 $40');
  await page.locator(line('帆布提袋') + ' .line-minus').click();      // 差額變大了：不能當作也不收
  assert.equal(await page.locator('#settleWaive').isChecked(), false);
  await waitText(page, '#settleOutcome', '按確定先記未收，還差 $240');
  await page.locator(line('帆布提袋') + ' .line-plus').click();
  await waitText(page, '#settleOutcome', '按確定就是已結帳，少收 $40');
  await saveSettle(page);
  await lastToast(page, '阿明商行 已結帳，實收 $250');
  await waitText(page, '#wsOwed', '$0');
  await waitText(page, '#wsList .row-figures', '$250退貨 $490少收 $40');
  await page.locator('#salesMode [data-mode="day"]').click();
  await waitText(page, '#sumTotal', '$250');
  await waitText(page, '#salesList .row-price', '$250');
  noErrors(page);
});

test('結帳之後又退貨：算出要退還多少；明細最上面是金額和狀態，品項標出退幾個，下面是每一次的經過', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER], scale);
  await seedShipment(page, SHIPPED);
  await openSettle(page);
  await saveSettle(page);
  await openSettle(page);
  await waitText(page, '#settleBeforeText', '已結帳，收了 $780');
  await waitSums(page, '$780 $0 $780 $0');
  await scan(page, TOTE.barcode);
  await waitText(page, '#settleNowLabel', '退還對方');
  await waitSums(page, '$780 −$200 $580 $200');
  assert.equal(await page.locator('#settleNow').isDisabled(), true);
  await saveSettle(page);
  await lastToast(page, '阿明商行 已結帳，實收 $580');

  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  await waitText(page, '#saleWho', '阿明商行');
  await waitText(page, '#saleShip', '出貨日 2026-12-25');
  assert.deepEqual(await page.locator('#saleWs b').allTextContents(), ['$780', '−$200', '$580', '$580']);
  assert.match(await page.locator('#saleState').textContent(), /^已結帳 /);
  await waitText(page, '#saleItems li:nth-child(1)', '帆布提袋$200 × 3退 1$400');
  await waitText(page, '#saleItems li:nth-child(2)', '木質杯墊$90 × 2$180');
  assert.deepEqual((await page.locator('#saleLog li').allTextContents()).map((t) => t.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d /, '')), ['收 $780', '退貨 1 件 $200，退還 $200']);
  await waitHidden(page, '#saleTotal');                  // 合計就是上面的出貨，不寫兩次
  const order = await page.evaluate(() => ['saleWs', 'saleItems', 'saleLog'].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().top)));
  assert.ok(order[0] < order[1] && order[1] < order[2], JSON.stringify(order));
  await shot(page, '明細');
  await page.locator('#btnSaleVoid').click();
  assert.match(await page.locator('#confirmMessage').textContent(), /這筆 \$580/);
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgSale');
  assert.equal((await dbProducts(page)).find((p) => p.id === 'a').stock, 5);
  assert.equal(await page.locator('#wsList .ws-paid').count(), 0);
  await page.locator('#wsList .row-main').click();       // 作廢的只能看
  await waitVisible(page, '#dlgSale');
  await waitHidden(page, '#btnSaleSettle');
  noErrors(page);
});

test('明細、收款視窗開著的時候別台改了這張單：不會蓋掉別台收的錢，再打開就是最新的', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  await seedShipment(page, SHIPPED);
  const elsewhere = (paid) => page.evaluate(async (n) => {
    const store = await (await import('./js/store.js')).openStore();
    const sale = (await store.getAllSales())[0];
    await store.settleSale(sale.id, { back: [0, 0], paid: n, waive: false }, Date.now());
  }, paid);
  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  await elsewhere(100);
  await page.locator('#btnSaleSettle').click();
  await waitText(page, '#settleBeforeText', '之前收了 $100');
  await elsewhere(300);
  await page.locator('#btnSettleOk').click();
  await lastToast(page, '沒有存成：這張單剛剛在別台改過，請關掉重新打開再填');
  await page.locator('#btnSettleCancel').click();
  await waitHidden(page, '#dlgSettle');
  await page.locator('#btnSaleSettle').click();
  await waitText(page, '#settleBeforeText', '之前收了 $300');
  await saveSettle(page);
  assert.deepEqual((await dbSales(page))[0].settle.log.map((one) => one.paid), [100, 200, 480]);
  noErrors(page);
});

test('一張單品項很多：金額和按鍵一直在下面看得到；可以搜尋，刷到的、有退的排最上面；全部退再改少，按錯可以取消', async () => {
  const many = Array.from({ length: 30 }, (x, n) => ({ id: 'm' + (n + 1), barcode: String(4720000000001 + n), name: '品項 ' + (n + 1), category: '', price: 10, qty: 12 }));
  for (const size of [PHONE, { width: 360, height: 640 }]) {
    const page = await h.open(size, [], scale);
    await seedShipment(page, many);
    await openSettle(page);
    const names = () => page.locator('#settleItems .item-name').allTextContents();
    const inView = () => page.evaluate(() => ['settleShipped', 'settleBack', 'settleDue', 'settleNow', 'btnSettleOk'].every((id) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.top >= 0 && r.bottom <= window.innerHeight && (at === el || el.contains(at));
    }));
    const room = await page.evaluate(() => { const box = document.getElementById('settleItems'); return [box.clientHeight, box.scrollHeight > box.clientHeight]; });
    assert.ok(room[0] >= 150 && room[1], '品項區 ' + JSON.stringify(room));
    assert.ok(await inView());
    await page.evaluate(() => { const box = document.getElementById('settleItems'); box.scrollTop = box.scrollHeight; });
    assert.ok(await inView());

    await scan(page, many[24].barcode);                  // 刷到的那一項跳到最上面，捲回去給他看
    assert.deepEqual((await names()).slice(0, 2), ['品項 25', '品項 1']);
    assert.equal(await page.evaluate(() => document.getElementById('settleItems').scrollTop), 0);
    await page.locator('#settleSearch').fill('品項 17');
    assert.deepEqual(await names(), ['品項 17']);
    await padIn(page, line('品項 17') + ' .line-qty', '12');
    assert.ok(await inView());
    await page.locator('#settleSearch').fill('沒有這個');
    await waitText(page, '#settleEmpty', '這張出貨單沒有符合的品項。');
    await page.locator('#settleSearch').focus();
    await scan(page, many[2].barcode);                   // 游標停在搜尋框也照樣刷，搜尋字清掉
    assert.deepEqual((await names()).slice(0, 4), ['品項 3', '品項 17', '品項 25', '品項 1']);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#settleSearch').inputValue(), '');
    assert.equal((await names()).length, 30);
    await shot(page, '收款-很多品項');
    await waitSums(page, '$3,600 −$140 $3,460 $3,460');

    await page.locator('#btnSettleAll').click();
    await waitSums(page, '$3,600 −$3,600 $0 $0');
    await waitText(page, '#btnSettleAll', '取消全部退');
    await page.locator('#btnSettleAll').click();
    await waitSums(page, '$3,600 −$140 $3,460 $3,460');
    await page.locator('#btnSettleAll').click();
    await padIn(page, line('品項 3') + ' .line-qty', '5');              // 有賣掉 7 個
    await waitText(page, '#btnSettleAll', '全部退');
    await waitSums(page, '$3,600 −$3,530 $70 $70');
    await saveSettle(page);
    await waitText(page, '#wsList .row-figures', '$70退貨 $3,530');
    noErrors(page);
  }
});

test('出貨清單開著的時候才去填這家公司的專案價：回到收銀頁就是新的價錢；自己改過單價的不動', async () => {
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
    await setOwn(page, '阿明商行', '200');
    await saveProduct(page);
  }
  await tab(page, 'checkout');
  await waitText(page, '#cartTotal', '$900');
  noErrors(page);
});

test('批發收銀刷到沒建檔的條碼：新增商品的表單已經選好這張單的公司，填了專案價就照它加進清單', async () => {
  const page = await h.open(PHONE, [TOTE]);
  await addCompany(page, '阿明商行');
  await setMode(page, 'wholesale');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await scan(page, '4710000000099');
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfVendor option:checked', '阿明商行');
  await page.keyboard.type('陶杯');                           // 新商品還是從品名開始填
  assert.equal(await page.locator('#pfName').inputValue(), '陶杯');
  await page.locator('#pfPrice').fill('300');
  await ownBox(page).fill('210');
  await saveProduct(page);
  await waitText(page, '#cartTotal', '$210');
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
