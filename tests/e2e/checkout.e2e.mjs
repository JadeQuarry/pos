import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER,
  scan, imeScan, dbSales, dbProducts, textOf, waitText, waitCount, waitVisible, waitHidden, tapPad, toastTexts, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ALL = [TOTE, POUCH, COASTER];

// ---------- 掃描 ----------

test('掃描同一條碼兩次：清單一行、數量 2、合計 $700', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await waitCount(page, '#cartLines .line', 1);
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
  await waitText(page, '#cartLines .line .line-qty', '2');
  await waitText(page, '#cartLines .line .line-subtotal', '$700');
  await waitText(page, '#cartTotal', '$700');
  noErrors(page);
});

test('掃描兩種商品：各自一行，合計相加', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, POUCH.barcode);
  await waitCount(page, '#cartLines .line', 2);
  await waitText(page, '#cartTotal', '$1,230');
  await waitText(page, '#cartQty', '2 件');
});

test('掃描未建檔的條碼：跳出新增表單並帶入條碼，存檔後直接進清單', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, '4719999999990');
  await waitVisible(page, '#dlgProduct');
  assert.equal(await page.locator('#pfBarcode').inputValue(), '4719999999990');
  await page.locator('#pfName').fill('明信片');
  await page.locator('#pfPrice').fill('90');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitText(page, '#cartLines .line .line-name', '明信片');
  await waitText(page, '#cartTotal', '$90');
  const saved = (await dbProducts(page)).find(p => p.barcode === '4719999999990');
  assert.equal(saved.name, '明信片');
  assert.equal(saved.price, 90);
  assert.equal(saved.stock, null);
});

test('游標在商品搜尋欄時掃描：條碼不留在搜尋欄，商品進清單（審查重點 2）', async () => {
  const page = await h.open(TABLET, ALL);
  await page.locator('#pickerSearch').click();
  await page.keyboard.type('袋');
  await scan(page, TOTE.barcode);
  await waitCount(page, '#cartLines .line', 1);
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
  assert.equal(await page.locator('#pickerSearch').inputValue(), '袋');
  // 搜尋結果也要回到掃描前的樣子（「袋」符合帆布提袋與束口收納袋）
  await waitCount(page, '#pickerList .tile', 2);
});

test('商品表單開著、游標在品名欄時掃描：條碼進條碼欄，品名不被弄髒', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, '4719999999990');
  await waitVisible(page, '#dlgProduct');
  await page.locator('#pfName').fill('便條紙');
  await page.locator('#pfName').click();
  await scan(page, '4718888888881');
  await page.waitForFunction(() => document.querySelector('#pfBarcode').value === '4718888888881');
  assert.equal(await page.locator('#pfName').inputValue(), '便條紙');
  await waitVisible(page, '#dlgProduct');
});

test('注音輸入法吃掉按鍵內容時，仍能靠實體按鍵位置認出條碼', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#scanBox').click();
  await imeScan(page, TOTE.barcode);
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
  assert.equal(await page.locator('#scanBox').inputValue(), '');
});

test('內建掃描器把整串條碼直接填進輸入框（沒有按鍵事件）也會自動加入', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#scanBox').click();
  await page.keyboard.insertText(POUCH.barcode);
  await waitText(page, '#cartLines .line .line-name', '束口收納袋');
  assert.equal(await page.locator('#scanBox').inputValue(), '');
});

test('在別的分頁掃描：自動切回收銀並加入清單', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#tabs [data-tab="more"]').click();
  await waitVisible(page, '#view-more');
  await scan(page, TOTE.barcode);
  await waitVisible(page, '#view-checkout');
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
});

test('結帳視窗開著時掃描：不加入清單，並提示先關閉視窗', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await scan(page, POUCH.barcode);
  await page.waitForFunction(() => document.querySelectorAll('#toasts .toast').length > 0);
  assert.ok((await toastTexts(page)).some(t => t.indexOf('請先關閉視窗') >= 0));
  await page.locator('#btnPayCancel').click();
  await waitCount(page, '#cartLines .line', 1);
});

test('焦點停在按鈕上時掃描：掃描槍結尾的 Enter 不會誤觸那個按鈕', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnCustom').focus();
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
  assert.equal(await page.locator('#dlgCustom').isVisible(), false);
});

test('條碼前後夾了空白也認得', async () => {
  const page = await h.open(PHONE, ALL);
  await page.keyboard.type(' ' + TOTE.barcode + ' ', { delay: 5 });
  await page.keyboard.press('Enter');
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
});

test('用輸入法選字時按的 Enter 不會把條碼框送出', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#scanBox').fill('杯墊');
  await page.locator('#scanBox').evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#scanBox').inputValue(), '杯墊');
  assert.equal(await page.locator('#dlgPicker').isVisible(), false);
});

test('App 從背景回到前景時，今日營業額會重新計算', async () => {
  const page = await h.open(PHONE, ALL);
  await waitText(page, '#todayTotal', '$0');
  await page.evaluate(async (pouch) => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    await store.createSale({ cart: core.addProduct(core.emptyCart(), pouch), payMethod: '現金', paid: 1000, time: Date.now() });
    document.dispatchEvent(new Event('visibilitychange'));
  }, POUCH);
  await waitText(page, '#todayTotal', '$880');
});

// ---------- 手動輸入與點選 ----------

test('在條碼框手動輸入條碼後按 Enter：加入清單並清空輸入框', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#scanBox').click();
  await page.keyboard.type(POUCH.barcode, { delay: 180 });
  await page.keyboard.press('Enter');
  await waitText(page, '#cartLines .line .line-name', '束口收納袋');
  assert.equal(await page.locator('#scanBox').inputValue(), '');
});

test('在條碼框輸入品名關鍵字：列出符合的商品供點選', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#scanBox').fill('杯墊');
  await page.locator('#scanBox').press('Enter');
  await waitVisible(page, '#dlgPicker');
  await waitCount(page, '#pickerList .tile', 1);
  await page.locator('#pickerList .tile').click();
  await page.locator('#btnPickerDone').click();
  await waitText(page, '#cartLines .line .line-name', '木質杯墊');
});

test('輸入找不到的關鍵字：提示找不到，不開新增表單', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#scanBox').fill('雨傘');
  await page.locator('#scanBox').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('#toasts .toast').length > 0);
  assert.ok((await toastTexts(page)).some(t => t.indexOf('找不到') >= 0));
  assert.equal(await page.locator('#dlgProduct').isVisible(), false);
});

test('沒有條碼的商品可從「選商品」點選加入', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitCount(page, '#pickerList .tile', 3);
  await page.locator('#pickerCats [data-cat="餐桌"]').click();
  await waitCount(page, '#pickerList .tile', 1);
  await page.locator('#pickerList .tile').click();
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await waitText(page, '#cartLines .line .line-name', '木質杯墊');
  await waitText(page, '#cartLines .line .line-qty', '1');
  await waitText(page, '#cartTotal', '$150');
});

// ---------- 選商品：已選的標示與再點一次取消 ----------

const pickedCount = (page, name) => page.locator('#pickerList .tile', { hasText: name }).locator('.tile-count');

test('「選商品」：點一下加入並標成已選，右上角是數量；再點一次就取消', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = page.locator('#pickerList .tile', { hasText: '木質杯墊' });
  assert.equal(await tile.getAttribute('aria-pressed'), 'false');
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), false);

  await tile.click();
  await waitCount(page, '#pickerList .tile.picked', 1);
  assert.equal(await tile.getAttribute('aria-pressed'), 'true');
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), true);
  assert.equal(await pickedCount(page, '木質杯墊').textContent(), '1');
  assert.match(await tile.getAttribute('aria-label'), /木質杯墊.*已選 1 件.*再點一次取消/);
  await waitText(page, '#cartQty', '1 件');
  // 已選的商品牌是價格貼紙的黃色
  assert.equal(await tile.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 210, 63)');

  await tile.click();
  await waitCount(page, '#pickerList .tile.picked', 0);
  assert.equal(await tile.getAttribute('aria-pressed'), 'false');
  assert.equal(await tile.getAttribute('aria-label'), null);
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), false);
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent === '已取消「木質杯墊」'));
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await waitCount(page, '#cartLines .line', 0);
  await waitText(page, '#cartTotal', '$0');
  assert.equal(await page.locator('#btnPay').isDisabled(), true);
  noErrors(page);
});

test('已選的數量跟著清單變；數量是 3 的時候再點一次，整項取消', async () => {
  const page = await h.open(TABLET, ALL);
  await page.locator('#pickerList .tile', { hasText: '帆布提袋' }).click();
  await waitText(page, '#cartLines .line .line-qty', '1');
  await page.locator('.line-plus').click();
  await page.locator('.line-plus').click();
  await waitText(page, '#cartLines .line .line-qty', '3');
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '3');
  await page.locator('.line-minus').click();
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '2');
  await page.locator('.line-plus').click();
  await page.locator('#pickerList .tile', { hasText: '帆布提袋' }).click();
  await waitCount(page, '#cartLines .line', 0);
  await waitCount(page, '#pickerList .tile.picked', 0);
  await waitText(page, '#cartTotal', '$0');
  // 平板上清單就在旁邊看得到，取消不用另外跳提示
  assert.deepEqual((await toastTexts(page)).filter(t => t.indexOf('已取消') >= 0), []);
  noErrors(page);
});

test('掃描槍刷到的商品在「選商品」也標成已選；再刷一次是加 1，不是取消', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartLines .line .line-qty', '2');
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitCount(page, '#pickerList .tile.picked', 1);
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '2');
  assert.equal(await page.locator('#pickerList .tile', { hasText: '束口收納袋' }).getAttribute('aria-pressed'), 'false');
});

test('從清單移除、清空清單、結完帳之後，已選的標示都會消失', async () => {
  const page = await h.open(TABLET, ALL);
  await page.locator('#pickerList .tile', { hasText: '帆布提袋' }).click();
  await page.locator('#pickerList .tile', { hasText: '木質杯墊' }).click();
  await waitCount(page, '#pickerList .tile.picked', 2);
  await page.locator('#cartLines .line', { hasText: '帆布提袋' }).locator('.line-remove').click();
  await waitCount(page, '#pickerList .tile.picked', 1);
  await page.locator('#btnClear').click();
  await page.locator('#btnConfirmOk').click();
  await waitCount(page, '#pickerList .tile.picked', 0);

  await page.locator('#pickerList .tile', { hasText: '束口收納袋' }).click();
  await waitCount(page, '#pickerList .tile.picked', 1);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
  await waitCount(page, '#pickerList .tile.picked', 0);
  assert.equal((await dbSales(page)).length, 1);
  noErrors(page);
});

test('搜尋、切換分類、重新整理頁面之後，已選的標示還在', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await page.locator('#pickerList .tile', { hasText: '木質杯墊' }).click();
  await waitCount(page, '#pickerList .tile.picked', 1);
  await page.locator('#pickerSearch').fill('袋');
  await waitCount(page, '#pickerList .tile', 2);
  await waitCount(page, '#pickerList .tile.picked', 0);
  await page.locator('#pickerSearch').fill('');
  await waitCount(page, '#pickerList .tile', 3);
  await waitCount(page, '#pickerList .tile.picked', 1);
  await page.locator('#pickerCats [data-cat="餐桌"]').click();
  await waitCount(page, '#pickerList .tile.picked', 1);
  assert.equal(await pickedCount(page, '木質杯墊').textContent(), '1');

  await page.reload();
  await page.waitForFunction(() => document.documentElement.getAttribute('data-ready') === '1');
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitCount(page, '#pickerList .tile.picked', 1);
  assert.equal(await pickedCount(page, '木質杯墊').textContent(), '1');
});

test('庫存不夠的商品點選時照樣提醒，取消後再選也一樣', async () => {
  const page = await h.open(TABLET, [Object.assign({}, TOTE, { stock: 0 }), POUCH]);
  const tile = page.locator('#pickerList .tile', { hasText: '帆布提袋' });
  await tile.click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent.indexOf('已經沒有庫存') >= 0));
  await waitCount(page, '#pickerList .tile.picked', 1);
  await tile.click();
  await waitCount(page, '#pickerList .tile.picked', 0);
  await waitCount(page, '#cartLines .line', 0);
});

test('手機的「選商品」視窗蓋住了清單，所以每加入一項都提示一下', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await page.locator('#pickerList .tile', { hasText: '束口收納袋' }).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent.indexOf('已加入') >= 0 && t.textContent.indexOf('束口收納袋') >= 0));
  // 提示要顯示在視窗上層，才看得到
  assert.equal(await page.evaluate(() => document.querySelector('#dlgPicker').contains(document.querySelector('#toasts'))), true);
});

test('平板橫式：商品清單直接顯示在收銀頁左側，點一下就加入', async () => {
  const page = await h.open(TABLET, ALL);
  await waitCount(page, '#pickerList .tile', 3);
  assert.equal(await page.locator('#btnPick').isVisible(), false);
  await page.locator('#pickerList .tile', { hasText: '束口收納袋' }).click();
  await waitText(page, '#cartLines .line .line-name', '束口收納袋');
});

// ---------- 改清單 ----------

test('加減鍵改數量，減到 0 就移除', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await page.locator('.line-plus').click();
  await waitText(page, '.line-qty', '2');
  await page.locator('.line-minus').click();
  await page.locator('.line-minus').click();
  await waitCount(page, '#cartLines .line', 0);
  await waitVisible(page, '#cartEmpty');
});

test('點數量用數字鍵盤直接改成 12', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('.line-qty').click();
  await waitVisible(page, '#dlgPad');
  await page.locator('#padKeys [data-pad="clear"]').click();
  await tapPad(page, '#padKeys', '12');
  await page.locator('#btnPadOk').click();
  await waitText(page, '.line-qty', '12');
  await waitText(page, '#cartTotal', '$10,560');
});

test('點單價可改價（折扣），合計跟著變', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await page.locator('.line-price').click();
  await waitVisible(page, '#dlgPad');
  await page.locator('#padKeys [data-pad="clear"]').click();
  await tapPad(page, '#padKeys', '300');
  await page.locator('#btnPadOk').click();
  await waitText(page, '.line-price', '$300');
  await waitText(page, '#cartTotal', '$600');
});

test('刪除鍵移除單一品項；清空需確認', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, POUCH.barcode);
  await page.locator('.line[data-key="p:a"] .line-remove').click();
  await waitCount(page, '#cartLines .line', 1);
  await page.locator('#btnClear').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmCancel').click();
  await waitCount(page, '#cartLines .line', 1);
  await page.locator('#btnClear').click();
  await page.locator('#btnConfirmOk').click();
  await waitCount(page, '#cartLines .line', 0);
});

test('自訂品項：輸入品名與金額後加入清單', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnCustom').click();
  await waitVisible(page, '#dlgCustom');
  await page.locator('#customName').fill('客製禮盒');
  await tapPad(page, '#customPad', '1200');
  await page.locator('#btnCustomAdd').click();
  await waitHidden(page, '#dlgCustom');
  await waitText(page, '#cartLines .line .line-name', '客製禮盒');
  await waitText(page, '#cartTotal', '$1,200');
});

test('重新整理頁面後清單還在', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartTotal', '$700');
  await page.reload();
  await page.waitForFunction(() => document.documentElement.getAttribute('data-ready') === '1');
  await waitText(page, '#cartLines .line .line-qty', '2');
  await waitText(page, '#cartTotal', '$700');
});

test('加入數量超過庫存時提醒，但仍可加入', async () => {
  const page = await h.open(PHONE, ALL);
  for (let i = 0; i < 6; i++) await scan(page, TOTE.barcode);
  await waitText(page, '.line-qty', '6');
  assert.ok((await toastTexts(page)).some(t => t.indexOf('庫存') >= 0));
});

// ---------- 結帳 ----------

test('現金結帳：實收 1000、應收 350，找零 $650；完成後清單清空、交易入帳、庫存扣 1', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await waitText(page, '#payTotal', '$350');
  await tapPad(page, '#payPad', '1000');
  await waitText(page, '#payPaid', '$1,000');
  await waitText(page, '#payChange', '$650');
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await waitText(page, '#payDoneChange', '$650');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
  await waitCount(page, '#cartLines .line', 0);

  const sales = await dbSales(page);
  assert.equal(sales.length, 1);
  assert.equal(sales[0].total, 350);
  assert.equal(sales[0].paid, 1000);
  assert.equal(sales[0].change, 650);
  assert.equal(sales[0].payMethod, '現金');
  assert.match(sales[0].no, /^\d{8}-0001$/);
  assert.equal((await dbProducts(page)).find(p => p.id === 'a').stock, 4);
  await waitText(page, '#todayTotal', '$350');
  noErrors(page);
});

test('現金實收不足時不能完成結帳，補足後才可以', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), true);
  await tapPad(page, '#payPad', '500');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), true);
  await waitText(page, '#payChange', '還差 $380');
  await page.locator('#payQuick [data-quick="500"]').click();
  await waitText(page, '#payPaid', '$1,000');
  await waitText(page, '#payChange', '$120');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
});

test('「剛好」鍵把實收設成應收金額', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await waitText(page, '#payPaid', '$880');
  await waitText(page, '#payChange', '$0');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
});

test('完成結帳連點兩下只會產生一筆交易（審查重點 5）', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.evaluate(() => {
    const btn = document.querySelector('#btnPayDone');
    btn.click();
    btn.click();
  });
  await waitVisible(page, '#payDone');
  assert.equal((await dbSales(page)).length, 1);
});

test('轉帳付款不必輸入實收：自訂品項 1200 以轉帳結帳', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnCustom').click();
  await page.locator('#customName').fill('客製禮盒');
  await tapPad(page, '#customPad', '1200');
  await page.locator('#btnCustomAdd').click();
  await page.locator('#btnPay').click();
  await page.locator('#payMethods [data-method="轉帳"]').click();
  assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  const sales = await dbSales(page);
  assert.equal(sales.length, 1);
  assert.equal(sales[0].payMethod, '轉帳');
  assert.equal(sales[0].paid, 1200);
  assert.equal(sales[0].change, 0);
  assert.deepEqual(sales[0].items.map(i => [i.name, i.productId, i.price]), [['客製禮盒', null, 1200]]);
});

test('結帳完成畫面還開著時直接掃下一位客人的商品：自動收起並加入新清單', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await scan(page, TOTE.barcode);
  await waitHidden(page, '#dlgPay');
  await waitCount(page, '#cartLines .line', 1);
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
});

async function insideViewport(page, selector, height) {
  const box = await page.locator(selector).boundingBox();
  return !!box && box.y >= 0 && box.y + box.height <= height;
}

test('小螢幕手機（360×640）：結帳視窗的找零與「完成結帳」不必捲動就看得到', async () => {
  const page = await h.open({ width: 360, height: 640 }, ALL);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  assert.ok(await insideViewport(page, '#btnPayDone', 640), '「完成結帳」應該在畫面內');
  assert.ok(await insideViewport(page, '#payChange', 640), '找零金額應該在畫面內');
  assert.ok(await insideViewport(page, '#payTotal', 640), '應收金額應該在畫面內');
});

test('更矮的螢幕（320×520）：「完成結帳」仍固定在視窗底部看得到', async () => {
  const page = await h.open({ width: 320, height: 520 }, ALL);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  assert.ok(await insideViewport(page, '#btnPayDone', 520), '「完成結帳」應該在畫面內');
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
});

test('清單是空的時候不能結帳', async () => {
  const page = await h.open(PHONE, ALL);
  assert.equal(await page.locator('#btnPay').isDisabled(), true);
});

// ---------- 選商品：目前選了幾項 ----------

test('手機的「選商品」視窗，標題旁顯示目前選了幾項、共幾件；沒選時不顯示', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  assert.equal(await page.locator('#pickerPicked').textContent(), '');
  // 沒有計數的時候，「完成」還是靠在視窗右邊
  const doneAtRight = () => page.evaluate(() => {
    const done = document.querySelector('#btnPickerDone').getBoundingClientRect();
    const search = document.querySelector('#pickerSearch').getBoundingClientRect();
    return Math.abs(done.right - search.right) <= 1;
  });
  assert.equal(await doneAtRight(), true);
  await page.locator('#pickerList .tile', { hasText: '木質杯墊' }).click();
  await waitText(page, '#pickerPicked', '已選 1 項・1 件');
  assert.equal(await doneAtRight(), true);
  assert.equal(await page.locator('#pickerPicked').isVisible(), true);
  await page.locator('#pickerList .tile', { hasText: '帆布提袋' }).click();
  await waitText(page, '#pickerPicked', '已選 2 項・2 件');
  // 再點一次取消，跟著減
  await page.locator('#pickerList .tile', { hasText: '木質杯墊' }).click();
  await waitText(page, '#pickerPicked', '已選 1 項・1 件');
  await page.locator('#pickerList .tile', { hasText: '帆布提袋' }).click();
  await waitCount(page, '#pickerList .tile.picked', 0);
  assert.equal(await page.locator('#pickerPicked').textContent(), '');
  assert.equal(await doneAtRight(), true);
  noErrors(page);
});

test('「已選幾項」算的是整張清單：同一個商品刷兩次是 1 項 2 件，自訂品項也算一項', async () => {
  const page = await h.open({ width: 360, height: 640 }, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await page.locator('#btnCustom').click();
  await tapPad(page, '#customPad', '120');
  await page.locator('#btnCustomAdd').click();
  await waitCount(page, '#cartLines .line', 2);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitText(page, '#pickerPicked', '已選 2 項・3 件');
  // 窄手機上：標題、計數、「完成」排在同一列，互不重疊，也沒有被切掉
  const row = await page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    const title = box('#pickerTitle'), picked = box('#pickerPicked'), done = box('#btnPickerDone');
    const el = document.querySelector('#pickerPicked');
    // 標題的字實際到哪裡（不是標題那一格到哪裡）
    const words = document.createRange();
    words.selectNodeContents(document.querySelector('#pickerTitle'));
    return {
      order: title.right <= picked.left && picked.right <= done.left,
      nextToTitle: picked.left - words.getBoundingClientRect().right <= 16,
      sameRow: picked.top >= done.top && picked.bottom <= done.bottom,
      whole: el.scrollWidth <= el.clientWidth,
      inView: done.right <= window.innerWidth
    };
  });
  assert.deepEqual(row, { order: true, nextToTitle: true, sameRow: true, whole: true, inView: true });
  // 結完帳就歸零
  await page.locator('#btnPickerDone').click();
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  assert.equal(await page.locator('#pickerPicked').textContent(), '');
});

// ---------- 結帳：付款方式與「剛好」鍵 ----------

const textFitsIn = (selector) => (page) => page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).every((b) => {
  const r = document.createRange();
  r.selectNodeContents(b);
  const t = r.getBoundingClientRect(), o = b.getBoundingClientRect();
  return t.left >= o.left && t.right <= o.right;
}), selector);

test('結帳畫面的付款方式只有四種：現金、轉帳、LINE Pay、台灣Pay；窄手機上字不會被切掉', async () => {
  const page = await h.open({ width: 360, height: 640 }, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  assert.deepEqual(await page.locator('#payMethods button').allTextContents(), ['現金', '轉帳', 'LINE Pay', '台灣Pay']);
  assert.equal(await page.locator('#payMethods [aria-pressed="true"]').textContent(), '現金');
  assert.equal(await textFitsIn('#payMethods button')(page), true);
});

test('用 LINE Pay、台灣Pay 結帳：不必輸入實收，完成畫面寫出是哪一種收款，交易照樣記下來', async () => {
  const page = await h.open(PHONE, ALL);
  for (const m of ['LINE Pay', '台灣Pay']) {
    await scan(page, POUCH.barcode);
    await page.locator('#btnPay').click();
    await waitVisible(page, '#dlgPay');
    await page.locator('#payMethods [data-method="' + m + '"]').click();
    assert.equal(await page.locator('#payCash').isVisible(), false);
    assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
    await page.locator('#btnPayDone').click();
    await waitVisible(page, '#payDone');
    await waitText(page, '#payDoneLabel', m + ' 收款');
    await waitText(page, '#payDoneChange', '$880');
    await page.locator('#btnPayNext').click();
    await waitHidden(page, '#dlgPay');
  }
  const sales = await dbSales(page);
  assert.deepEqual(sales.map(s => [s.payMethod, s.paid, s.change]).sort(), [['LINE Pay', 880, 0], ['台灣Pay', 880, 0]]);
  noErrors(page);
});

test('轉帳結帳的完成畫面寫「轉帳收款」', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#payMethods [data-method="轉帳"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await waitText(page, '#payDoneLabel', '轉帳收款');
});

test('「剛好」鍵是黃色粗體，寬度大約是旁邊加值鍵的兩倍，還在同一排；窄手機上結帳視窗一樣放得下', async () => {
  for (const vp of [PHONE, { width: 360, height: 640 }]) {
    const page = await h.open(vp, ALL);
    await scan(page, POUCH.barcode);
    await page.locator('#btnPay').click();
    await waitVisible(page, '#dlgPay');
    const look = await page.evaluate(() => {
      const exact = document.querySelector('#payQuick [data-quick="exact"]');
      const plus = Array.from(document.querySelectorAll('#payQuick [data-quick]:not([data-quick="exact"])'));
      const s = getComputedStyle(exact);
      const dlg = document.querySelector('#dlgPay');
      const box = dlg.getBoundingClientRect();
      return {
        bg: s.backgroundColor,
        bold: Number(s.fontWeight) >= 700,
        plusBg: getComputedStyle(plus[0]).backgroundColor,
        ratio: Math.round(10 * exact.getBoundingClientRect().width / plus[0].getBoundingClientRect().width) / 10,
        plusEqual: plus.every(b => Math.abs(b.getBoundingClientRect().width - plus[0].getBoundingClientRect().width) < 1),
        sameRow: plus.every(b => Math.abs(b.getBoundingClientRect().top - exact.getBoundingClientRect().top) < 1),
        first: exact === document.querySelector('#payQuick').firstElementChild,
        inView: box.top >= 0 && box.bottom <= window.innerHeight,
        noScroll: dlg.scrollHeight <= dlg.clientHeight
      };
    });
    assert.equal(look.bg, 'rgb(255, 210, 63)', '剛好鍵要是價格貼紙的黃色');
    assert.equal(look.plusBg, 'rgb(238, 243, 238)', '加值鍵維持淡色');
    assert.ok(look.ratio >= 1.8 && look.ratio <= 2.2, '寬度比 ' + look.ratio);
    assert.deepEqual([look.bold, look.plusEqual, look.sameRow, look.first, look.inView, look.noScroll], [true, true, true, true, true, true], JSON.stringify(look));
    assert.equal(await textFitsIn('#payQuick button')(page), true);
  }
});
