import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER,
  scan, imeScan, dbSales, dbProducts, textOf, waitText, waitCount, waitVisible, waitHidden, tapPad, toastTexts, noErrors,
  pixelsOf, isStickerYellow, isInk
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

// ---------- 選商品：點一下加 1 件，按住不放就取消 ----------

// 和 App 裡的時間一致：按超過 TAP 毫秒不算「點一下」，按住滿 HOLD 毫秒取消。App 改時間時，這裡跟著改這兩個數字就好。
const TAP = 400;
const HOLD = 700;
const SEC = String(HOLD / 1000);    // 寫在測試名稱與畫面文字裡的秒數
const LONG = HOLD + 150;            // 按這麼久，一定超過 HOLD

const tileOf = (page, name) => page.locator('#pickerList .tile', { hasText: name });
const pickedCount = (page, name) => tileOf(page, name).locator('.tile-count');
const isHolding = (tile) => tile.evaluate((el) => el.classList.contains('holding'));

// 等到有商品牌出現倒數（按超過 TAP 之後），回傳倒數那一層的樣子：[有沒有那一層, 動畫名稱, 動畫長度, 從哪一邊長出來]。
const waitHolding = (page) => page.waitForFunction(() => {
  const el = document.querySelector('#pickerList .tile.holding');
  if (!el) return null;
  const cs = getComputedStyle(el, '::before');
  return [cs.content !== 'none', cs.animationName, cs.animationDuration, cs.transformOrigin.split(' ')[0]];
}).then((handle) => handle.jsonValue());

// 在頁面裡記下：倒數是按下去之後第幾毫秒出現、第幾毫秒消失。（在頁面裡量，比在測試這一頭用等待去量準。）
async function watchPress(page) {
  await page.evaluate(() => {
    const t = window.__press = { down: 0, holdOn: null, holdOff: null };
    window.addEventListener('pointerdown', (e) => {
      if (e.isPrimary === false) return;
      t.down = performance.now(); t.holdOn = null; t.holdOff = null;
    }, true);
    new MutationObserver(() => {
      const on = !!document.querySelector('#pickerList .tile.holding');
      const at = Math.round(performance.now() - t.down);
      if (on && t.holdOn === null) t.holdOn = at;
      if (!on && t.holdOn !== null && t.holdOff === null) t.holdOff = at;
    }).observe(document.querySelector('#pickerList'), { attributes: true, subtree: true, attributeFilter: ['class'] });
  });
}
const pressLog = (page) => page.evaluate(() => window.__press);

// 用滑鼠按住商品牌 ms 毫秒再放開。
async function pressFor(page, tile, ms) {
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

test('「選商品」：點一下加 1 件並標成已選，右上角是數量；再點是再加 1 件，不是取消', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = tileOf(page, '木質杯墊');
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), false);
  assert.equal(await tile.getAttribute('aria-label'), null);

  await tile.click();
  await waitCount(page, '#pickerList .tile.picked', 1);
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), true);
  assert.equal(await pickedCount(page, '木質杯墊').textContent(), '1');
  await waitText(page, '#cartQty', '1 件');
  // 已選的商品牌是價格貼紙的黃色
  assert.equal(await tile.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 210, 63)');

  await tile.click();
  await waitText(page, '#cartQty', '2 件');
  assert.equal(await pickedCount(page, '木質杯墊').textContent(), '2');
  await waitCount(page, '#pickerList .tile.picked', 1);
  // 給報讀軟體的說明：數量與怎麼取消。這顆鍵不是開關，所以不標「已按下」。
  const label = await tile.getAttribute('aria-label');
  assert.match(label, /木質杯墊.*已選 2 件.*點一下加 1 件/);
  assert.ok(label.indexOf('按住 ' + SEC + ' 秒取消') >= 0, label);
  assert.equal(await tile.getAttribute('aria-pressed'), null);
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await waitText(page, '#cartLines .line .line-qty', '2');
  await waitText(page, '#cartTotal', '$300');
  noErrors(page);
});

test('連點五下就是 5 件；手機上只有第一下跳「已加入」的提示，不會洗版', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = tileOf(page, '帆布提袋');
  for (let n = 0; n < 5; n++) await tile.click();
  await waitText(page, '#cartQty', '5 件');
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '5');
  await waitText(page, '#pickerPicked', '已選 1 項・5 件');
  assert.deepEqual((await toastTexts(page)).filter(t => t.indexOf('已加入') >= 0), ['已加入「帆布提袋」']);
});

test(`按住 ${SEC} 秒：取消這個商品、數量歸 0，放開時不會又加回 1 件；手機上跳出「已取消」`, async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = tileOf(page, '木質杯墊');
  for (let n = 0; n < 3; n++) await tile.click();
  await waitText(page, '#cartQty', '3 件');
  await pressFor(page, tile, LONG);
  await waitCount(page, '#pickerList .tile.picked', 0);
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), false);
  assert.equal(await tile.getAttribute('aria-label'), null);
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent === '已取消「木質杯墊」'));
  await page.waitForTimeout(300);
  await waitText(page, '#cartQty', '0 件');
  assert.equal(await page.locator('#pickerPicked').textContent(), '');
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await waitCount(page, '#cartLines .line', 0);
  assert.equal(await page.locator('#btnPay').isDisabled(), true);
  noErrors(page);
});

test(`還按著、滿 ${SEC} 秒的當下就取消，不用等放開；不會提早取消；按超過 ${TAP / 1000} 秒才開始倒數`, async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  await waitCount(page, '#cartLines .line', 1);
  await watchPress(page);
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await waitCount(page, '#cartLines .line', 0);          // 還沒放開就取消了
  const log = await pressLog(page);
  assert.ok(log.holdOn >= TAP - 20 && log.holdOn <= TAP + 200, '倒數在按下去 ' + log.holdOn + ' 毫秒時出現，應該在 ' + TAP + ' 左右');
  assert.ok(log.holdOff >= HOLD - 20 && log.holdOff <= HOLD + 200, '在按下去 ' + log.holdOff + ' 毫秒時取消，應該在 ' + HOLD + ' 左右');
  assert.equal(await isHolding(tile), false);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await waitCount(page, '#cartLines .line', 0);
  // 平板上清單就在旁邊看得到，取消不用另外跳提示
  assert.deepEqual((await toastTexts(page)).filter(t => t.indexOf('已取消') >= 0), []);
  noErrors(page);
});

test('還沒按滿就放開：不取消，也不會多加 1 件；按住時商品牌上有倒數的提示，放開就消失', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = tileOf(page, '木質杯墊');
  await tile.click();
  await tile.click();
  await waitText(page, '#cartQty', '2 件');
  await watchPress(page);
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // 倒數一出現就放開（這時還沒按滿）
  const look = await waitHolding(page);
  await page.mouse.up();
  // 倒數是蓋在商品牌上的一層，從左邊長到右邊；長度 = 取消要按的時間 − 開始算「按住」的時間
  assert.deepEqual(look, [true, 'tile-hold', ((HOLD - TAP) / 1000) + 's', '0px']);
  assert.equal(await isHolding(tile), false);
  const log = await pressLog(page);
  assert.ok(log.holdOn >= TAP - 20, '剛按下去還不算按住（倒數在 ' + log.holdOn + ' 毫秒時出現）');
  assert.ok(log.holdOff < HOLD - 50, '測試要在按滿之前放開（實際在 ' + log.holdOff + ' 毫秒放開）');
  await page.waitForTimeout(HOLD);     // 放開之後就算過了該取消的時間也不會取消
  await waitText(page, '#cartQty', '2 件');
  assert.equal(await pickedCount(page, '木質杯墊').textContent(), '2');
  noErrors(page);
});

test('還沒選的商品按住再放開：不會加入（短短點一下才是加入），也沒有倒數', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await watchPress(page);
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.waitForTimeout(LONG + 150);
  assert.equal((await pressLog(page)).holdOn, null, '從頭到尾都沒有出現倒數');
  await page.mouse.up();
  await page.waitForTimeout(200);
  await waitCount(page, '#cartLines .line', 0);
  await tile.click();
  await waitCount(page, '#cartLines .line', 1);
});

test('按住時滑開（像在捲動清單）：不取消，也不加', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  await waitText(page, '#cartLines .line .line-qty', '1');
  await watchPress(page);
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 50, box.y + 50, { steps: 3 });
  await page.waitForTimeout(LONG + 150);
  assert.equal((await pressLog(page)).holdOn, null, '滑開之後不會出現倒數');
  await page.mouse.up();
  await page.waitForTimeout(200);
  await waitText(page, '#cartLines .line .line-qty', '1');
});

test(`手指觸控也一樣：快點兩下是 2 件，按住 ${SEC} 秒取消；長按不會跳出系統選單、不會選到字`, async () => {
  const page = await h.open(PHONE, ALL, { hasTouch: true });
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = tileOf(page, '木質杯墊');
  const box = await tile.boundingBox();
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
  await waitText(page, '#cartQty', '2 件');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x, y: y }] });
  await page.waitForTimeout(LONG);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await waitText(page, '#cartQty', '0 件');
  await page.waitForTimeout(300);
  await waitText(page, '#cartQty', '0 件');
  assert.equal(await tile.evaluate((el) => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  }), true);
  assert.equal(await tile.evaluate((el) => getComputedStyle(el).userSelect), 'none');
  noErrors(page);
});

test('按 0.25 秒放開還算點一下：加 1 件', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await pressFor(page, tile, 250);
  await waitText(page, '#cartLines .line .line-qty', '1');
  await pressFor(page, tile, 250);
  await waitText(page, '#cartLines .line .line-qty', '2');
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '2');
});

test('點的時候手稍微滑了一下、很快放開：照樣加 1 件（手指點按難免會動）', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 45, box.y + 35, { steps: 2 });
  await page.mouse.up();
  await waitText(page, '#cartLines .line .line-qty', '1');
});

test('按住時商品牌重畫了（例如另一台剛同步商品資料進來）：不取消，放開也不會多加', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  await waitText(page, '#cartLines .line .line-qty', '1');
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    document.querySelector('#pickerSearch').dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(HOLD + 200);
  await waitText(page, '#cartLines .line .line-qty', '1');
  assert.equal(await isHolding(tileOf(page, '帆布提袋')), false);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await waitText(page, '#cartLines .line .line-qty', '1');
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '1');
  noErrors(page);
});

test('點了一個商品之後馬上按住另一個：另一個照樣取消，先前點的不受影響', async () => {
  const page = await h.open(TABLET, ALL);
  const a = tileOf(page, '帆布提袋');
  const b = tileOf(page, '木質杯墊');
  await a.click();
  await b.click();
  await waitCount(page, '#cartLines .line', 2);
  await page.waitForTimeout(HOLD + 300);      // 讓前面那兩下完全過去
  await a.click();
  await pressFor(page, b, LONG);
  await waitCount(page, '#cartLines .line', 1);
  await waitText(page, '#cartLines .line .line-qty', '2');
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), false);
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '2');
  noErrors(page);
});

test('滑鼠右鍵按住不會取消，也不會加', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  await waitText(page, '#cartLines .line .line-qty', '1');
  await watchPress(page);
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(LONG + 150);
  assert.equal((await pressLog(page)).holdOn, null, '右鍵按住不會出現倒數');
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(200);
  await waitText(page, '#cartLines .line .line-qty', '1');
});

test('按住取消時手機會震一下；不支援震動的裝置（iPhone、iPad）照樣能取消', async () => {
  const page = await h.open(TABLET, ALL, {
    initScript: function () {
      window.__vib = [];
      Object.defineProperty(Navigator.prototype, 'vibrate', {
        configurable: true, writable: true,
        value: function (ms) { window.__vib.push(ms); return true; }
      });
    }
  });
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  await tile.click();
  await waitText(page, '#cartLines .line .line-qty', '2');
  assert.deepEqual(await page.evaluate(() => window.__vib), [], '加入時不震');
  await pressFor(page, tile, LONG);
  await waitCount(page, '#cartLines .line', 0);
  assert.deepEqual(await page.evaluate(() => window.__vib), [30]);

  // 沒有 navigator.vibrate 的裝置
  await page.evaluate(() => { Navigator.prototype.vibrate = undefined; });
  await tile.click();
  await waitCount(page, '#cartLines .line', 1);
  await pressFor(page, tile, LONG);
  await waitCount(page, '#cartLines .line', 0);
  noErrors(page);
});

test('手指按在已選的商品上往上滑（捲動清單）：停著再久也不會取消', async () => {
  const page = await h.open(PHONE, ALL, { hasTouch: true });
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = tileOf(page, '木質杯墊');
  const box = await tile.boundingBox();
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.touchscreen.tap(x, y);
  await waitText(page, '#cartQty', '1 件');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x, y: y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x, y: y - 30 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x, y: y - 60 }] });
  await page.waitForTimeout(LONG + 150);
  assert.equal(await isHolding(tile), false);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  await waitText(page, '#cartQty', '1 件');
  noErrors(page);
});

// 兩根手指：先把「木質杯墊」「帆布提袋」各點 1 件，回傳兩個商品牌的位置（給 CDP 用，id 是第幾根手指）。
async function twoPicked(page) {
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const boxA = await tileOf(page, '木質杯墊').boundingBox();
  const boxB = await tileOf(page, '帆布提袋').boundingBox();
  const pa = { x: Math.round(boxA.x + boxA.width / 2), y: Math.round(boxA.y + boxA.height / 2), id: 0 };
  const pb = { x: Math.round(boxB.x + boxB.width / 2), y: Math.round(boxB.y + boxB.height / 2), id: 1 };
  await page.touchscreen.tap(pa.x, pa.y);
  await page.touchscreen.tap(pb.x, pb.y);
  await waitText(page, '#cartQty', '2 件');
  // 記下每一次按下去的是哪一根手指（瀏覽器給的編號）
  await page.evaluate(() => {
    window.__downIds = [];
    window.addEventListener('pointerdown', (e) => window.__downIds.push(e.pointerId), true);
  });
  return { pa: pa, pb: pb, cdp: await page.context().newCDPSession(page) };
}

test('按住時第二根手指碰了一下別的商品又放開：照第一根手指的，按住的那個照樣取消，另一個不動', async () => {
  const page = await h.open(PHONE, ALL, { hasTouch: true });
  const t = await twoPicked(page);
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [t.pa] });
  await page.waitForTimeout(100);
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [t.pa, t.pb] });
  // 第二根手指難免會動一下
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [t.pa, { x: t.pb.x + 3, y: t.pb.y + 2, id: 1 }] });
  await page.waitForTimeout(80);
  // 第二根手指放開。（瀏覽器的觸控模擬沒辦法只放開其中一根，所以直接送出「那一根放開了」的訊號。）
  assert.equal(await page.evaluate(() => {
    const id = window.__downIds[window.__downIds.length - 1];
    document.querySelector('#pickerList').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: id, isPrimary: false }));
    return window.__downIds.length >= 2 && id !== window.__downIds[window.__downIds.length - 2];
  }), true, '第二根手指有自己的編號');
  // 第一根手指那一下沒有被打斷：照樣出現倒數，時間到照樣取消
  await waitHolding(page);
  assert.equal(await isHolding(tileOf(page, '木質杯墊')), true, '倒數是在第一根手指按的那個商品上');
  await waitText(page, '#cartQty', '1 件');
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), false);
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '1');
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  await waitText(page, '#cartQty', '1 件');
  noErrors(page);
});

test('第二根手指也按很久：它按的那個商品不會被取消', async () => {
  const page = await h.open(PHONE, ALL, { hasTouch: true });
  const t = await twoPicked(page);
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [t.pa] });
  await page.waitForTimeout(250);
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [t.pa, t.pb] });
  await waitText(page, '#cartQty', '1 件');           // 第一根手指按的那個，時間到就取消
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), false);
  await page.waitForTimeout(LONG + 150);              // 第二根手指也按超過該取消的時間了
  assert.equal(await isHolding(tileOf(page, '帆布提袋')), false);
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  await waitText(page, '#cartQty', '1 件');
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '1');
  noErrors(page);
});

test('上一下的「放開」沒被收到（例如放開時手指已經滑到畫面外）：下一下照常，按住別的商品一樣取消', async () => {
  const page = await h.open(PHONE, ALL, {
    hasTouch: true,
    // 比 App 先收到 pointerup；__dropUp 是 true 時把那一次吃掉，App 就收不到
    initScript: function () {
      window.addEventListener('pointerup', function (e) {
        if (window.__dropUp) { window.__dropUp = false; e.stopImmediatePropagation(); }
      }, true);
    }
  });
  const t = await twoPicked(page);
  await page.waitForTimeout(HOLD + 300);      // 讓前面那兩下完全過去
  await page.evaluate(() => { window.__dropUp = true; });
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [t.pa] });
  await page.waitForTimeout(150);
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await page.evaluate(() => window.__dropUp), false, '那一次放開確實被吃掉了');
  // 馬上按住另一個商品
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [t.pb] });
  await page.waitForTimeout(LONG + 150);
  await t.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => document.querySelectorAll('#pickerList .tile.picked').length === 1);
  assert.equal(await pickedCount(page, '帆布提袋').isVisible(), false);
  assert.equal(await pickedCount(page, '木質杯墊').isVisible(), true);
  noErrors(page);
});

test('瀏覽器把這一下收走時（開始捲動清單，移動還很小）：不會取消', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  await waitText(page, '#cartLines .line .line-qty', '1');
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await waitHolding(page);
  // 瀏覽器開始捲動時送出的訊號
  await tile.evaluate((el) => {
    el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, isPrimary: true }));
  });
  assert.equal(await isHolding(tile), false);
  await page.waitForTimeout(HOLD);     // 早就超過該取消的時間了
  await waitText(page, '#cartLines .line .line-qty', '1');
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '1');
  // （真的被瀏覽器收走的那一下，之後不會再有放開或點擊，所以這裡不放開滑鼠。）
});

test('按住還沒選的商品、按到一半它被刷條碼加進來：不會被取消', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.waitForTimeout(TAP + 30);       // 已經過了「開始倒數」的時間點（當時還沒選，所以沒有倒數）
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartLines .line .line-qty', '1');
  await page.waitForTimeout(HOLD);
  await waitText(page, '#cartLines .line .line-qty', '1');
  await page.mouse.up();
  await page.waitForTimeout(200);
  await waitText(page, '#cartLines .line .line-qty', '1');
  noErrors(page);
});

test('系統設定成「減少動態效果」時，按住的提示不跑動畫，直接整片變深', async () => {
  const page = await h.open(TABLET, ALL);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  const look = await waitHolding(page);
  assert.deepEqual([look[0], look[1]], [true, 'none']);
  await waitCount(page, '#cartLines .line', 0);          // 時間到一樣取消
  await page.mouse.up();
});

test('已選的數量跟著清單的加減鍵變；數量是 3 的時候按住，整項取消', async () => {
  const page = await h.open(TABLET, ALL);
  const tile = tileOf(page, '帆布提袋');
  await tile.click();
  await waitText(page, '#cartLines .line .line-qty', '1');
  await page.locator('.line-plus').click();
  await page.locator('.line-plus').click();
  await waitText(page, '#cartLines .line .line-qty', '3');
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '3');
  await page.locator('.line-minus').click();
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '2');
  await page.locator('.line-plus').click();
  await pressFor(page, tile, LONG);
  await waitCount(page, '#cartLines .line', 0);
  await waitCount(page, '#pickerList .tile.picked', 0);
  await waitText(page, '#cartTotal', '$0');
  noErrors(page);
});

test('掃描槍刷到的商品在「選商品」也標成已選，數量是刷的次數；在這裡再點一下就接著加', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartLines .line .line-qty', '2');
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitCount(page, '#pickerList .tile.picked', 1);
  assert.equal(await pickedCount(page, '帆布提袋').textContent(), '2');
  assert.equal(await pickedCount(page, '束口收納袋').isVisible(), false);
  await tileOf(page, '帆布提袋').click();
  await waitText(page, '#cartQty', '3 件');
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

test('庫存不夠的商品點選時照樣提醒；按住取消後再選，一樣提醒', async () => {
  const page = await h.open(TABLET, [Object.assign({}, TOTE, { stock: 0 }), POUCH]);
  const tile = tileOf(page, '帆布提袋');
  const warnings = () => page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).filter(t => t.textContent.indexOf('已經沒有庫存') >= 0).length);
  await tile.click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent.indexOf('已經沒有庫存') >= 0));
  await waitCount(page, '#pickerList .tile.picked', 1);
  await pressFor(page, tile, LONG);
  await waitCount(page, '#pickerList .tile.picked', 0);
  await waitCount(page, '#cartLines .line', 0);
  const before = await warnings();
  await tile.click();
  await waitCount(page, '#cartLines .line', 1);
  assert.equal(await warnings(), before + 1);
});

test('手機的「選商品」視窗蓋住了清單，所以每加入一項都提示一下', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await page.locator('#pickerList .tile', { hasText: '束口收納袋' }).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent.indexOf('已加入') >= 0 && t.textContent.indexOf('束口收納袋') >= 0));
  // 提示要顯示在視窗上層，才看得到
  assert.equal(await page.evaluate(() => document.querySelector('#dlgPicker').contains(document.querySelector('#toasts'))), true);
});

test('手機「選商品」選了很多、關掉視窗後：清單回到最上面，從第一項開始看；之後刷條碼照樣捲到剛加入的那一項', async () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ id: 'm' + i, barcode: '47200000000' + (10 + i), name: '商品' + (10 + i), category: '', price: 100, stock: null, createdAt: i + 1, updatedAt: i + 1 }));
  const page = await h.open(PHONE, many);
  for (const close of [() => page.locator('#btnPickerDone').click(), () => page.keyboard.press('Escape')]) {
    await page.locator('#btnPick').click();
    for (const p of many) await page.locator('#pickerList .tile', { hasText: p.name }).click();
    await close();
    await waitHidden(page, '#dlgPicker');
    await page.waitForFunction(() => document.querySelector('.ticket-paper').scrollTop === 0, null, { timeout: 3000 });
    await scan(page, many[14].barcode);
    await page.waitForFunction(() => document.querySelector('.ticket-paper').scrollTop > 0, null, { timeout: 3000 });
  }
  noErrors(page);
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
  // 一打開實收就是剛好，可以直接完成。
  await waitText(page, '#payPaid', '$880');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
  await tapPad(page, '#payPad', '500');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), true);
  await waitText(page, '#payChangeLabel', '還差');
  await waitText(page, '#payChange', '$380');
  await page.locator('#payQuick [data-quick="1000"]').click();
  await waitText(page, '#payPaid', '$1,000');
  await waitText(page, '#payChangeLabel', '找零');
  await waitText(page, '#payChange', '$120');
  assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
  // 按「清除」是回到剛好。
  await page.locator('#payPad [data-pad="clear"]').click();
  await waitText(page, '#payPaid', '$880');
  await waitText(page, '#payChange', '$0');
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
    const body = document.querySelector('#picker').getBoundingClientRect();
    return Math.abs(done.right - body.right) <= 1;
  });
  assert.equal(await doneAtRight(), true);
  await tileOf(page, '木質杯墊').click();
  await waitText(page, '#pickerPicked', '已選 1 項・1 件');
  assert.equal(await doneAtRight(), true);
  assert.equal(await page.locator('#pickerPicked').isVisible(), true);
  await tileOf(page, '帆布提袋').click();
  await waitText(page, '#pickerPicked', '已選 2 項・2 件');
  // 連點加數量：項數不變，件數跟著加
  await tileOf(page, '帆布提袋').click();
  await waitText(page, '#pickerPicked', '已選 2 項・3 件');
  // 按住取消，跟著減
  await pressFor(page, tileOf(page, '木質杯墊'), LONG);
  await waitText(page, '#pickerPicked', '已選 1 項・2 件');
  await pressFor(page, tileOf(page, '帆布提袋'), LONG);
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

// ---------- 選商品：清空 ----------
// 手機的「選商品」視窗蓋住了清單，原本要清空得先按「完成」回去。視窗上方另外放一顆「清空」：
// 清的是整張清單，和收銀頁那顆一樣先問一次（1.7.1 是不問直接清；它就在「完成」旁邊，1.7.2 改成先問）。

// 在「選商品」視窗按「清空」，等確認的視窗出現。
async function askPickerClear(page) {
  await page.locator('#btnPickerClear').click();
  await waitVisible(page, '#dlgConfirm');
}
// 按「清空」並在確認的視窗按「清空」。
async function pickerClear(page) {
  await askPickerClear(page);
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgConfirm');
}

const clearToastsNow = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).forEach((t) => t.remove()));
const hasToast = (page, part) => page.waitForFunction((p) => Array.from(document.querySelectorAll('#toasts .toast')).some((t) => t.textContent.indexOf(p) >= 0), part, { timeout: 8000 });

test('手機的「選商品」視窗：有選東西時「完成」左邊出現「清空」；按了先問一次，取消就不動，確認才清掉；清完牌上的數字與「已選」都消失，視窗還開著可以接著選', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  assert.equal(await page.locator('#btnPickerClear').isVisible(), false, '沒選東西時不出現');
  await tileOf(page, '木質杯墊').click();
  await tileOf(page, '帆布提袋').click();
  await tileOf(page, '帆布提袋').click();
  await waitText(page, '#pickerPicked', '已選 2 項・3 件');
  assert.equal(await page.locator('#btnPickerClear').isVisible(), true);
  assert.equal(await textOf(page, '#btnPickerClear'), '清空');
  await clearToastsNow(page);
  // 先問：和收銀頁那顆同一個確認視窗，疊在「選商品」視窗上面。
  await askPickerClear(page);
  assert.equal(await textOf(page, '#confirmTitle'), '清空清單？');
  assert.equal(await textOf(page, '#confirmMessage'), '清單上的品項會全部移除。');
  assert.equal(await textOf(page, '#btnConfirmOk'), '清空');
  assert.equal(await page.locator('#btnConfirmOk').isVisible(), true);
  assert.equal(await page.locator('#pickerPicked').textContent(), '已選 2 項・3 件', '還沒確認之前什麼都沒動');
  const untouched = async (why) => {
    assert.equal(await page.locator('#dlgConfirm').evaluate((d) => d.open), false, why);
    assert.equal(await page.locator('#dlgPicker').evaluate((d) => d.open), true, why + '：「選商品」視窗還開著');
    assert.equal(await page.locator('#pickerPicked').textContent(), '已選 2 項・3 件', why);
    assert.equal(await page.locator('#pickerList .tile.picked').count(), 2, why);
    assert.equal(await page.locator('#btnPickerClear').isVisible(), true, why);
    assert.equal((await toastTexts(page)).filter((t) => t.indexOf('已清空') >= 0).length, 0, why);
  };
  // 按「取消」：不動。
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  await untouched('按取消');
  // 按返回鍵（Esc）：只關掉確認的視窗，一樣不動。
  await askPickerClear(page);
  await page.keyboard.press('Escape');
  await waitHidden(page, '#dlgConfirm');
  await untouched('按返回鍵');
  // 按「清空」確認：清掉。
  await pickerClear(page);
  await waitCount(page, '#pickerList .tile.picked', 0);
  assert.equal(await page.locator('#pickerPicked').textContent(), '');
  assert.equal(await page.locator('#btnPickerClear').isVisible(), false, '清完就收起來');
  assert.equal(await page.locator('#dlgPicker').evaluate((d) => d.open), true, '視窗還開著');
  await hasToast(page, '已清空');
  // 焦點不留在已經收起來的按鈕上（回到視窗本身，和剛打開時一樣）。
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'dlgPicker');
  // 接著選、接著刷都照常。
  await tileOf(page, '束口收納袋').click();
  await waitText(page, '#pickerPicked', '已選 1 項・1 件');
  await scan(page, TOTE.barcode);
  await waitText(page, '#pickerPicked', '已選 2 項・2 件');
  assert.equal(await page.locator('#btnPickerClear').isVisible(), true);
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await waitCount(page, '#cartLines .line', 2);
  await waitText(page, '#cartTotal', '$1,230');
  noErrors(page);
});

test('「選商品」的「清空」清的是整張清單：刷條碼加的、自訂品項也一起清；回到收銀頁清單是空的、不能結帳，重新整理也還是空的', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await page.locator('#btnCustom').click();
  await tapPad(page, '#customPad', '120');
  await page.locator('#btnCustomAdd').click();
  await waitCount(page, '#cartLines .line', 2);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitText(page, '#pickerPicked', '已選 2 項・3 件');
  await pickerClear(page);
  await waitCount(page, '#pickerList .tile.picked', 0);
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await waitCount(page, '#cartLines .line', 0);
  assert.equal(await page.locator('#cartEmpty').isVisible(), true);
  await waitText(page, '#cartTotal', '$0');
  await waitText(page, '#cartQty', '0 件');
  assert.equal(await page.locator('#btnPay').isDisabled(), true);
  assert.equal(await page.locator('#btnClear').isDisabled(), true);
  await page.reload();
  await waitVisible(page, '#btnPick');
  await page.waitForFunction(() => document.querySelector('#cartQty').textContent === '0 件');
  assert.equal(await page.locator('#cartLines .line').count(), 0, '存著的清單也清掉了');
  assert.equal((await dbSales(page)).length, 0, '清空不是結帳，不會有交易');
  noErrors(page);
});

test('窄手機（寬 360）：標題、「已選」、「清空」、「完成」排在同一列，互不重疊、不超出畫面；「清空」夠大好按，和「完成」之間有間隔', async () => {
  const page = await h.open({ width: 360, height: 640 }, ALL);
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitText(page, '#pickerPicked', '已選 2 項・3 件');
  const measure = () => page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    const title = box('#pickerTitle'), picked = box('#pickerPicked'), clear = box('#btnPickerClear'), done = box('#btnPickerDone');
    const el = document.querySelector('#pickerPicked');
    const words = document.createRange();
    words.selectNodeContents(document.querySelector('#btnPickerClear'));
    const text = words.getBoundingClientRect();
    return {
      order: title.right <= picked.left && picked.right <= clear.left && clear.right <= done.left,
      sameRow: Math.abs((clear.top + clear.bottom) / 2 - (done.top + done.bottom) / 2) <= 1,
      whole: el.scrollWidth <= el.clientWidth,
      big: clear.width >= 44 && clear.height >= 44,
      gap: Math.round(done.left - clear.right) >= 8,
      textInside: text.left >= clear.left && text.right <= clear.right,
      inView: done.right <= window.innerWidth && document.documentElement.scrollWidth <= document.documentElement.clientWidth
    };
  });
  assert.deepEqual(await measure(), { order: true, sameRow: true, whole: true, big: true, gap: true, textInside: true, inView: true });
  // 把帆布提袋的數量改成 qty，再回到「選商品」視窗。
  const setFirstQty = async (qty) => {
    await page.locator('#btnPickerDone').click();
    await waitHidden(page, '#dlgPicker');
    await page.locator('#cartLines .line', { hasText: '帆布提袋' }).locator('.line-qty').click();
    await waitVisible(page, '#dlgPad');
    await page.locator('#padKeys [data-pad="clear"]').click();
    await tapPad(page, '#padKeys', qty);
    await page.locator('#btnPadOk').click();
    await waitHidden(page, '#dlgPad');
    await page.locator('#btnPick').click();
    await waitVisible(page, '#dlgPicker');
  };
  // 「清空」做得比「完成」窄，就是為了這個：件數到三位數，「已選」那一段還是整段看得到。
  await setFirstQty('887');
  await waitText(page, '#pickerPicked', '已選 2 項・888 件');
  assert.deepEqual(await measure(), { order: true, sameRow: true, whole: true, big: true, gap: true, textInside: true, inView: true });
  // 數字再大：「已選」那一段放不下就用「…」收尾，兩顆鍵還是完整、不重疊、不超出畫面。
  await setFirstQty('9998');
  await waitText(page, '#pickerPicked', '已選 2 項・9999 件');
  const crowded = await measure();
  assert.deepEqual({ order: crowded.order, sameRow: crowded.sameRow, big: crowded.big, gap: crowded.gap, textInside: crowded.textInside, inView: crowded.inView },
    { order: true, sameRow: true, big: true, gap: true, textInside: true, inView: true });
  noErrors(page);
});

test('平板橫式（清單就在旁邊）：沒有另外的「清空」；清單旁原本那顆照舊，要先確認才清', async () => {
  const page = await h.open(TABLET, ALL);
  await waitCount(page, '#pickerList .tile', 3);
  await tileOf(page, '帆布提袋').click();
  await waitCount(page, '#cartLines .line', 1);
  assert.equal(await page.locator('#btnPickerClear').isVisible(), false);
  await page.locator('#btnClear').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmCancel').click();
  await waitCount(page, '#cartLines .line', 1);
  noErrors(page);
});

test('「選商品」正在調整位置時按「清空」：清單清掉，調整位置照常進行（還在調整模式）', async () => {
  const page = await h.open(PHONE, ALL);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await tileOf(page, '帆布提袋').click();
  await waitText(page, '#pickerPicked', '已選 1 項・1 件');
  await page.locator('#btnArrange').click();
  await waitVisible(page, '#arrangeBar');
  await pickerClear(page);
  await waitCount(page, '#pickerList .tile.picked', 0);
  assert.equal(await page.locator('#arrangeBar').isVisible(), true);
  assert.equal(await page.locator('#picker').evaluate((el) => el.classList.contains('arranging-mode')), true);
  await page.locator('#btnArrangeDone').click();
  await waitHidden(page, '#arrangeBar');
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await waitCount(page, '#cartLines .line', 0);
  noErrors(page);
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
    // 找零、快速鍵、數字鍵留著（視窗才不會縮小），只是不能按。
    assert.deepEqual([await page.locator('#payCash').isVisible(), await page.locator('#payPad').isVisible()], [true, true]);
    assert.equal(await page.locator('#btnPayPaid:not([disabled]), #payCash button:not([disabled]), #payPad button:not([disabled])').count(), 0);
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

// 結帳視窗、「取消」「完成結帳」兩顆鍵現在在畫面上的位置與大小；找零、快速鍵那一塊和數字鍵有沒有變淡、能不能按。
const payLayout = (page) => page.evaluate(() => {
  const box = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10); };
  const keys = Array.from(document.querySelectorAll('#payCash button, #payPad button'));
  return {
    dialog: box('#dlgPay'), cancel: box('#btnPayCancel'), done: box('#btnPayDone'), pad: box('#payPad'),
    faded: ['#btnPayPaid', '#payCash', '#payPad'].map((sel) => Number(getComputedStyle(document.querySelector(sel)).opacity)),
    usable: keys.filter((b) => !b.disabled).length,
    keys: keys.length,
    short: document.querySelector('#payChange').classList.contains('short'),
    inView: document.querySelector('#dlgPay').getBoundingClientRect().bottom <= window.innerHeight
  };
});

test('選轉帳、LINE Pay、台灣Pay：結帳視窗和選現金時一樣大，「取消」「完成結帳」不會跑掉；數字鍵留著但變淡、不能按；切回現金，原本打的金額還在', async () => {
  for (const vp of [PHONE, { width: 360, height: 640 }, TABLET]) {
    const page = await h.open(vp, ALL);
    await scan(page, POUCH.barcode);
    await page.locator('#btnPay').click();
    await waitVisible(page, '#dlgPay');
    // 應收、實收左右並排，一樣大。
    const [due, got] = await page.evaluate(() => ['#btnPayPrice', '#btnPayPaid'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left, right: r.right, y: r.top, w: Math.round(r.width), h: r.height }; }));
    assert.deepEqual([due.y, due.w, due.h, due.right < got.x], [got.y, got.w, got.h, true]);
    // 現金：先帶剛好，找零 $0。
    await waitText(page, '#payChange', '$0');
    const cash = await payLayout(page);
    assert.deepEqual([cash.faded, cash.usable, cash.keys, cash.short, cash.inView], [[1, 1, 1], 15, 15, false, true]);
    for (const m of ['轉帳', 'LINE Pay', '台灣Pay']) {
      await page.locator('#payMethods [data-method="' + m + '"]').click();
      await page.waitForFunction(() => document.querySelector('#payCash').classList.contains('off'));
      const other = await payLayout(page);
      assert.deepEqual([other.dialog, other.cancel, other.done, other.pad], [cash.dialog, cash.cancel, cash.done, cash.pad], vp.width + ' ' + m + '：視窗與按鍵的位置、大小都不變');
      assert.ok(other.faded.every((n) => n > 0.2 && n < 0.6), m + '：那一塊要變淡（' + other.faded + '）');
      assert.deepEqual([other.usable, other.keys, other.inView], [0, 15, true], m + '：15 顆鍵都還在，但都不能按');
      // 不是收現金：實收就是應收的金額、沒有找零；不會留著「還差」。
      await waitText(page, '#payPaid', '$880');
      await waitText(page, '#payChange', '$0');
      assert.equal(other.short, false);
      assert.equal(await page.locator('#btnPayDone').isDisabled(), false);
    }
    // 變淡的鍵按了沒有反應。
    await page.locator('#payPad [data-pad="5"]').click({ force: true });
    await page.locator('#payQuick [data-quick="1000"]').click({ force: true });
    await waitText(page, '#payPaid', '$880');
    // 切回現金：鍵恢復、不再變淡，還是剛好。
    await page.locator('#payMethods [data-method="現金"]').click();
    await waitText(page, '#payPaid', '$880');
    await waitText(page, '#payChange', '$0');
    const back = await payLayout(page);
    assert.deepEqual([back.dialog, back.done, back.faded, back.usable, back.short], [cash.dialog, cash.done, [1, 1, 1], 15, false]);
    noErrors(page);
  }
});

test('現金打到一半改成轉帳再改回來：打過的金額還在；改成轉帳直接結帳的話，記的是應收的金額，不是剛才打的', async () => {
  const page = await h.open(PHONE, ALL);
  await scan(page, POUCH.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await tapPad(page, '#payPad', '1000');
  await waitText(page, '#payChange', '$120');
  await page.locator('#payMethods [data-method="轉帳"]').click();
  await waitText(page, '#payPaid', '$880');
  await waitText(page, '#payChange', '$0');
  await page.locator('#payMethods [data-method="現金"]').click();
  await waitText(page, '#payPaid', '$1,000');
  await waitText(page, '#payChange', '$120');
  await page.locator('#payMethods [data-method="轉帳"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await waitText(page, '#payDoneLabel', '轉帳收款');
  await waitText(page, '#payDoneChange', '$880');
  const sales = await dbSales(page);
  assert.deepEqual(sales.map((s) => [s.payMethod, s.paid, s.change, s.total]), [['轉帳', 880, 0, 880]]);
  // 下一筆：回到現金、鍵都可以按、沒有留著上一筆打的金額，是這一筆的剛好。
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await waitText(page, '#payPaid', '$350');
  const again = await payLayout(page);
  assert.deepEqual([again.faded, again.usable], [[1, 1, 1], 16]);
  assert.equal(await page.locator('#payMethods [aria-pressed="true"]').textContent(), '現金');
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

test('「剛好」鍵是黃色粗體，寬度大約是旁邊金額鍵的兩倍，還在同一排；窄手機上結帳視窗一樣放得下', async () => {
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
    assert.equal(look.plusBg, 'rgb(238, 243, 238)', '旁邊的金額鍵是淡色');
    assert.ok(look.ratio >= 1.8 && look.ratio <= 2.2, '寬度比 ' + look.ratio);
    assert.deepEqual([look.bold, look.plusEqual, look.sameRow, look.first, look.inView, look.noScroll], [true, true, true, true, true, true], JSON.stringify(look));
    assert.equal(await textFitsIn('#payQuick button')(page), true);
  }
});

test('客人給多少：剛好之外，列湊到整百、整五百、整千的金額；窄手機也放得下；選到的是黃的', async () => {
  const want = { 90: ['$100', '$500', '$1,000'], 350: ['$400', '$500', '$1,000'], 880: ['$900', '$1,000'], 1000: [], 1580: ['$1,600', '$2,000'], 12340: ['$12,400', '$12,500', '$13,000'] };
  const goods = Object.keys(want).map((price, i) => priced(20 + i, Number(price)));
  for (const vp of [{ width: 360, height: 640 }, { width: 320, height: 640 }]) {
    const page = await h.open(vp, goods);
    const places = new Set();
    for (const g of goods) {
      await scan(page, g.barcode);
      await page.locator('#btnPay').click();
      await waitVisible(page, '#dlgPay');
      assert.deepEqual(await page.locator('#payQuick button').allTextContents(), ['剛好'].concat(want[g.price]));
      assert.equal(await textFitsIn('#payQuick button')(page), true, vp.width + ' ' + g.price);
      places.add(JSON.stringify((await payLayout(page)).pad));
      const last = page.locator('#payQuick button').last();
      await last.click();
      assert.equal(await page.locator('#payQuick [aria-pressed="true"]').count(), 1);
      assert.equal(await last.evaluate((b) => getComputedStyle(b).backgroundColor), 'rgb(255, 210, 63)');
      await page.locator('#btnPayCancel').click();
      await page.locator('#btnClear').click();
      await page.locator('#btnConfirmOk').click();
    }
    assert.equal(places.size, 1, '有沒有金額鍵，數字鍵都在同一個位置');
    noErrors(page);
  }
});

// ---------- 清單每一行的金額：螢幕再窄也不能被切掉 ----------
// 寬 320 的小手機（或把手機的顯示大小調大）時，一行排不下「單價＋加減鍵＋小計」。
// 規則：先把小計那一欄縮窄；還是排不下，小計就換到下一行靠右。一般寬度的畫面不能因此改變。

const priced = (n, price) => ({ id: 'n' + n, barcode: '47100000001' + n, name: '商品 ' + price, category: '', price: price, stock: null, createdAt: 100 + n, updatedAt: 100 + n });
const PRICED = [150, 880, 1200, 12800, 128000].map((price, i) => priced(10 + i, price));
const SUB_COLUMN = 96;    // 小計那一欄原本的寬度
const STEPPER = 140;      // 加減鍵那一組的寬度

async function openPriced(viewport, products) {
  const list = products || PRICED;
  const page = await h.open(viewport, list);
  for (const p of list) await scan(page, p.barcode);
  await waitCount(page, '#cartLines .line', list.length);
  return page;
}

// 每一行：單價、加減鍵、小計（量的是字，不是外面的框）的左右緣，各在第幾列，整行多高。
const cartLayout = (page) => page.evaluate(() => {
  const paper = document.querySelector('.ticket-paper');
  const pr = paper.getBoundingClientRect();
  const textBox = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
  const mid = (r) => r.top + r.height / 2;
  return {
    left: pr.left + 14, right: pr.right - 14,
    sideways: paper.scrollWidth - paper.clientWidth,
    lines: Array.from(document.querySelectorAll('#cartLines .line')).map((li) => {
      const price = li.querySelector('.line-price').getBoundingClientRect();
      const stepper = li.querySelector('.stepper').getBoundingClientRect();
      const sub = textBox(li.querySelector('.line-subtotal'));
      const keys = Array.from(li.querySelectorAll('.stepper button')).map((b) => b.getBoundingClientRect());
      return {
        price: li.querySelector('.line-price').textContent, subtotal: li.querySelector('.line-subtotal').textContent,
        priceLeft: price.left, priceRight: price.right, priceRow: mid(price),
        stepLeft: stepper.left, stepRight: stepper.right, stepRow: mid(stepper),
        subLeft: sub.left, subRight: sub.right, subRow: mid(sub),
        smallestKey: Math.min.apply(null, keys.map((k) => Math.min(k.width, k.height))),
        height: li.getBoundingClientRect().height
      };
    })
  };
});

const near = (a, b) => Math.abs(a - b) <= 0.6;
const sameRow = (l) => Math.abs(l.priceRow - l.stepRow) < 3 && Math.abs(l.subRow - l.stepRow) < 3;

test('窄螢幕（寬 320、340、360）：每一行的單價、加減鍵、小計都完整在紙條裡，紙條不會左右捲動', async () => {
  for (const width of [320, 340, 360]) {
    const page = await openPriced({ width: width, height: 900 });
    const cart = await cartLayout(page);
    assert.equal(cart.sideways, 0, width + ' 寬：紙條不該能左右捲動');
    for (const l of cart.lines) {
      const where = width + ' 寬、單價 ' + l.price + '：' + JSON.stringify(l);
      assert.ok(l.subRight <= cart.right + 0.6, '小計超出紙條右邊的內緣（' + cart.right + '）。' + where);
      assert.ok(l.subLeft >= cart.left - 0.6, '小計超出紙條左邊。' + where);
      assert.ok(l.stepRight <= cart.right + 0.6 && l.priceLeft >= cart.left - 0.6, '單價或加減鍵超出紙條。' + where);
      assert.ok(l.priceRight <= l.stepLeft + 0.6, '單價和加減鍵疊在一起。' + where);
      if (Math.abs(l.subRow - l.stepRow) < 3) assert.ok(l.subLeft >= l.stepRight + 5, '同一行時，小計的字和加減鍵之間要留空隙。' + where);
      assert.ok(l.smallestKey >= 44, '加減鍵不能縮小（要好按）。' + where);
    }
  }
});

test('一般寬度（360、375、412、平板橫式）、單價四位數以內：三樣在同一行，位置和原本一樣', async () => {
  for (const viewport of [{ width: 360, height: 900 }, { width: 375, height: 900 }, PHONE, TABLET]) {
    const page = await openPriced(viewport, PRICED.slice(0, 3));
    const cart = await cartLayout(page);
    for (const l of cart.lines) {
      const where = viewport.width + ' 寬、單價 ' + l.price + '：' + JSON.stringify(l);
      assert.ok(sameRow(l), '單價、加減鍵、小計要在同一行。' + where);
      assert.ok(near(l.priceLeft, cart.left), '單價靠左。' + where);
      assert.ok(near(l.subRight, cart.right), '小計的字靠右對齊紙條內緣。' + where);
      assert.ok(near(l.stepRight, cart.right - SUB_COLUMN), '加減鍵的右緣要在小計欄（' + SUB_COLUMN + 'px）的左邊，每一行對齊。' + where);
      assert.ok(near(l.stepRight - l.stepLeft, STEPPER), '加減鍵的寬度不變。' + where);
    }
    assert.deepEqual(cart.lines.slice(0, 2).map((l) => Math.round(l.height)), [105, 105], viewport.width + ' 寬：每一行的高度不變');
  }
});

test('寬 320、單價三位數：小計那一欄縮窄，三樣仍然排在同一行', async () => {
  const page = await openPriced({ width: 320, height: 640 }, PRICED.slice(0, 2));
  const cart = await cartLayout(page);
  for (const l of cart.lines) {
    const where = '單價 ' + l.price + '：' + JSON.stringify(l);
    assert.ok(sameRow(l), '單價、加減鍵、小計要在同一行。' + where);
    assert.ok(near(l.subRight, cart.right), '小計的字靠右對齊紙條內緣。' + where);
    assert.ok(near(l.stepRight - l.stepLeft, STEPPER), '加減鍵的寬度不變。' + where);
  }
  assert.ok(near(cart.lines[0].stepLeft, cart.lines[1].stepLeft), '兩行的加減鍵要對齊');
  // 沒有換行，所以每一行和一般寬度時一樣高（最後一行少一條 1px 的分隔線）。
  assert.deepEqual(cart.lines.map((l) => Math.round(l.height)), [105, 104]);
});

test('更窄的畫面（寬 300）、單價三位數：小計欄縮到只比金額寬一點，還是排在同一行', async () => {
  const page = await openPriced({ width: 300, height: 640 }, PRICED.slice(0, 2));
  const cart = await cartLayout(page);
  for (const l of cart.lines) {
    const where = '單價 ' + l.price + '：' + JSON.stringify(l);
    assert.ok(sameRow(l), '單價、加減鍵、小計要在同一行。' + where);
    assert.ok(near(l.subRight, cart.right), '小計的字靠右對齊紙條內緣。' + where);
    assert.ok(l.subLeft >= l.stepRight + 5, '小計的字和加減鍵之間要留空隙。' + where);
  }
  assert.equal(cart.sideways, 0);
});

test('縮窄之後還是排不下（寬 320、單價五位數以上）：小計換到下一行靠右，單價靠左、加減鍵靠右', async () => {
  const page = await openPriced({ width: 320, height: 900 }, PRICED.slice(3));
  const cart = await cartLayout(page);
  for (const l of cart.lines) {
    const where = '單價 ' + l.price + '：' + JSON.stringify(l);
    assert.ok(Math.abs(l.priceRow - l.stepRow) < 3, '單價和加減鍵在同一行。' + where);
    assert.ok(l.subRow > l.stepRow + 20, '小計要換到下一行。' + where);
    assert.ok(near(l.subRight, cart.right), '換行後的小計靠右。' + where);
    assert.ok(near(l.stepRight, cart.right), '加減鍵靠右。' + where);
    assert.ok(near(l.priceLeft, cart.left), '單價靠左。' + where);
  }
});

test('寬 360：單價五位數時縮窄小計欄就排得下，不換行；六位數才換行', async () => {
  const page = await openPriced({ width: 360, height: 900 }, PRICED.slice(3));
  const cart = await cartLayout(page);
  assert.ok(sameRow(cart.lines[0]), '單價 $12,800 那一行不該換行：' + JSON.stringify(cart.lines[0]));
  assert.ok(near(cart.lines[0].subRight, cart.right));
  assert.ok(cart.lines[1].subRow > cart.lines[1].stepRow + 20, '單價 $128,000 那一行排不下，小計要換行：' + JSON.stringify(cart.lines[1]));
});

test('寬 320：單價不長、數量多到小計變長時（880 × 20 = $17,600），小計一樣完整', async () => {
  const page = await openPriced({ width: 320, height: 640 }, PRICED.slice(1, 2));
  for (let i = 0; i < 19; i++) await page.locator('.line-plus').click();
  await waitText(page, '.line-subtotal', '$17,600');
  const cart = await cartLayout(page);
  const l = cart.lines[0];
  assert.equal(cart.sideways, 0);
  assert.ok(l.subRight <= cart.right + 0.6 && l.subLeft >= cart.left - 0.6, JSON.stringify(l));
  if (Math.abs(l.subRow - l.stepRow) < 3) assert.ok(l.subLeft >= l.stepRight + 5, '小計的字貼到加減鍵上：' + JSON.stringify(l));
  assert.equal(await textOf(page, '#cartTotal'), '$17,600');
});

test('小計長到七位數、比小計欄還寬時（128,000 × 10 = $1,280,000）：欄位跟著變寬，金額完整、不貼著加減鍵', async () => {
  const page = await openPriced(PHONE, PRICED.slice(4));
  for (let i = 0; i < 9; i++) await page.locator('.line-plus').click();
  await waitText(page, '.line-subtotal', '$1,280,000');
  const cart = await cartLayout(page);
  const l = cart.lines[0];
  assert.equal(cart.sideways, 0, '紙條不該能左右捲動');
  assert.ok(near(l.subRight, cart.right), '小計的字要靠右對齊紙條內緣：' + JSON.stringify(l));
  assert.ok(l.subLeft >= cart.left, JSON.stringify(l));
  if (Math.abs(l.subRow - l.stepRow) < 3) assert.ok(l.subLeft >= l.stepRight + 5, '小計的字貼到加減鍵上：' + JSON.stringify(l));
});

test('剛好擠得進一行、但小計會貼著加減鍵時（寬 310、150 × 10 = $1,500）：換到下一行，不硬擠', async () => {
  const page = await openPriced({ width: 310, height: 640 }, PRICED.slice(0, 1));
  for (let i = 0; i < 9; i++) await page.locator('.line-plus').click();
  await waitText(page, '.line-subtotal', '$1,500');
  const cart = await cartLayout(page);
  const l = cart.lines[0];
  assert.ok(l.subRow > l.stepRow + 20, '小計要換到下一行：' + JSON.stringify(l));
  assert.ok(near(l.subRight, cart.right) && l.subLeft >= cart.left, JSON.stringify(l));
  assert.equal(cart.sideways, 0);
});

// ---------- 常用款（星號）：一律排在「選商品」最前面 ----------

const tileIds = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => t.getAttribute('data-id')));
const tileStars = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => !!t.querySelector('.tile-star')));
const withStar = (list, ids) => list.map((p) => (ids.indexOf(p.id) >= 0 ? Object.assign({}, p, { star: true }) : p));

async function openPickerOf(products, viewport) {
  const page = await h.open(viewport || PHONE, products);
  if (await page.locator('#btnPick').isVisible()) {
    await page.locator('#btnPick').click();
    await waitVisible(page, '#dlgPicker');
  }
  await waitCount(page, '#pickerList .tile', products.length);
  return page;
}

test('「選商品」：有星號的常用款排在最前面，商品牌上有星星；其他商品照原本的順序接在後面', async () => {
  const plain = await openPickerOf(ALL);
  const base = await tileIds(plain);
  assert.deepEqual(await tileStars(plain), [false, false, false]);

  const last = base[2];
  const page = await openPickerOf(withStar(ALL, [last]));
  assert.deepEqual(await tileIds(page), [last, base[0], base[1]]);
  assert.deepEqual(await tileStars(page), [true, false, false]);
  assert.equal(await page.locator('#pickerList .tile[data-id="' + last + '"] .tile-star').isVisible(), true);
  // 報讀軟體也聽得到「常用款」。
  assert.equal(await page.locator('#pickerList').getByRole('button', { name: /常用款/ }).count(), 1);

  // 點一下照常加入；變成「已選」之後星星還在，說明裡也有「常用款」。
  await page.locator('#pickerList .tile[data-id="' + last + '"]').click();
  await page.waitForFunction((id) => document.querySelector('#pickerList .tile[data-id="' + id + '"]').classList.contains('picked'), last);
  assert.deepEqual(await tileStars(page), [true, false, false]);
  assert.match(await page.locator('#pickerList .tile[data-id="' + last + '"]').getAttribute('aria-label'), /常用款/);
  noErrors(page);
});

test('兩個常用款：都排在前面，彼此照原本的先後；重新整理後一樣', async () => {
  const plain = await openPickerOf(ALL);
  const base = await tileIds(plain);
  const page = await openPickerOf(withStar(ALL, [base[2], base[1]]));
  assert.deepEqual(await tileIds(page), [base[1], base[2], base[0]]);
  await page.reload();
  if (await page.locator('#btnPick').isVisible()) { await page.locator('#btnPick').click(); await waitVisible(page, '#dlgPicker'); }
  await waitCount(page, '#pickerList .tile', 3);
  assert.deepEqual(await tileIds(page), [base[1], base[2], base[0]]);
});

test('搜尋與選分類時，結果裡的常用款也排前面', async () => {
  const more = ALL.concat([{ id: 'd', barcode: '', name: '帆布筆袋', category: '提袋', price: 200, stock: null, createdAt: 4, updatedAt: 4 }]);
  const plain = await openPickerOf(more);
  await plain.locator('#pickerSearch').fill('帆布');
  await waitCount(plain, '#pickerList .tile', 2);
  const base = await tileIds(plain);

  const page = await openPickerOf(withStar(more, [base[1]]));
  await page.locator('#pickerSearch').fill('帆布');
  await waitCount(page, '#pickerList .tile', 2);
  assert.deepEqual(await tileIds(page), [base[1], base[0]]);
  await page.locator('#pickerSearch').fill('');
  await page.locator('#pickerCats [data-cat="提袋"]').click();
  await waitCount(page, '#pickerList .tile', 2);
  assert.deepEqual(await tileIds(page), [base[1], base[0]]);
  assert.deepEqual(await tileStars(page), [true, false]);
});

test('「選商品」：常用款的星星實際畫出來是黃色的，外面一圈深色細邊；商品牌變成已選（黃底）時星星整顆是深色的', async () => {
  // 密度 2 的螢幕，看的是截圖裡一格一格的顏色。
  const page = await h.open(PHONE, withStar(ALL, ['a']), { deviceScaleFactor: 2 });
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  await waitCount(page, '#pickerList .tile', 3);
  const star = '#pickerList .tile[data-id="a"] .tile-star';
  const seen = (img) => JSON.stringify({ size: img.width + '×' + img.height, middle: img.at(img.width >> 1, img.height >> 1), yellow: img.count(isStickerYellow), ink: img.count(isInk) });
  const plain = pixelsOf(await page.locator(star).screenshot());
  assert.ok(isStickerYellow(plain.at(plain.width >> 1, plain.height >> 1)), '星星的正中間要是黃色：' + seen(plain));
  assert.ok(plain.count(isStickerYellow) >= 120, '星星的黃色要夠大片：' + seen(plain));
  assert.ok(plain.count(isInk) >= 30, '星星外面要有一圈深色：' + seen(plain));
  assert.ok(plain.count(isStickerYellow) > plain.count(isInk), '深色只是細邊，黃色要比深色多：' + seen(plain));
  // 點一下選進清單：商品牌變成黃底。黃底上放黃色的星只剩一圈邊，看起來像空心的 ☆（在「商品」清單那是「不是常用款」），
  // 所以已選的商品牌上，星星整顆是深色的。
  await page.locator('#pickerList .tile[data-id="a"]').click();
  await page.waitForFunction(() => document.querySelector('#pickerList .tile[data-id="a"]').classList.contains('picked'));
  await page.mouse.move(206, 880);
  const picked = pixelsOf(await page.locator(star).screenshot());
  assert.ok(isInk(picked.at(picked.width >> 1, picked.height >> 1)), '已選的商品牌上，星星的正中間要是深色：' + seen(picked));
  assert.ok(picked.count(isInk) >= 280, '已選的商品牌上，星星整顆是深色的：' + seen(picked));
  noErrors(page);
});

test('平板（清單在左邊）也一樣：常用款在最前面、有星星', async () => {
  const plain = await openPickerOf(ALL, TABLET);
  const base = await tileIds(plain);
  const page = await openPickerOf(withStar(ALL, [base[2]]), TABLET);
  assert.deepEqual(await tileIds(page), [base[2], base[0], base[1]]);
  assert.deepEqual(await tileStars(page), [true, false, false]);
});

test('寬 360 的手機：常用款又已選、品名很長時，星星、品名、右上角的數量互不重疊，都在商品牌裡', async () => {
  const long = { id: 'z', barcode: '', name: '很長很長很長很長的商品名稱測試用', category: '', price: 1280, stock: 3, createdAt: 9, updatedAt: 9, star: true };
  const page = await openPickerOf([long, TOTE], { width: 360, height: 640 });
  await page.locator('#pickerList .tile[data-id="z"]').click();
  await page.waitForFunction(() => document.querySelector('#pickerList .tile[data-id="z"]').classList.contains('picked'));
  const box = await page.evaluate(() => {
    const plain = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
    const tile = document.querySelector('#pickerList .tile[data-id="z"]');
    const name = tile.querySelector('.tile-name');
    // 品名實際畫出來的每一行字（不是那一格的外框：外框本來就會伸到數量底下，靠內距把字讓開）。
    const all = document.createRange();
    all.selectNodeContents(name);
    const first = document.createRange();
    first.setStart(name.firstChild, 0);
    first.setEnd(name.firstChild, 1);
    return {
      tile: plain(tile.getBoundingClientRect()),
      star: plain(tile.querySelector('.tile-star').getBoundingClientRect()),
      count: plain(tile.querySelector('.tile-count').getBoundingClientRect()),
      lines: Array.from(all.getClientRects()).map(plain),
      firstChar: plain(first.getBoundingClientRect())
    };
  });
  const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
  assert.ok(box.star.width >= 10 && box.star.height >= 10, '星星要看得到：' + JSON.stringify(box.star));
  assert.ok(box.star.left >= box.tile.left && box.star.right <= box.tile.right && box.star.top >= box.tile.top && box.star.bottom <= box.tile.bottom, '星星要在商品牌裡：' + JSON.stringify(box));
  assert.ok(apart(box.star, box.count), '星星和數量重疊了：' + JSON.stringify(box));
  assert.ok(box.lines.length >= 1 && box.lines.every((line) => apart(line, box.count)), '品名的字和數量重疊了：' + JSON.stringify(box));
  assert.ok(box.firstChar.left >= box.star.right, '品名的第一個字要在星星右邊：' + JSON.stringify({ star: box.star, firstChar: box.firstChar }));
  assert.ok(box.firstChar.top < box.star.bottom && box.firstChar.bottom > box.star.top, '星星要和品名第一行同一行：' + JSON.stringify({ star: box.star, firstChar: box.firstChar }));
  noErrors(page);
});
