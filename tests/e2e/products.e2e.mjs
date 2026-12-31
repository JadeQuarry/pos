import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  startHarness, PHONE, TOTE, POUCH, COASTER, B2G1, marked, seedPromos,
  scan, dbProducts, waitText, waitCount, waitVisible, waitHidden, noErrors,
  pixelsOf, isStickerYellow, isInk, isPaper
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ALL = [TOTE, POUCH, COASTER];

async function openProducts(products) {
  const page = await h.open(PHONE, products);
  await page.locator('#tabs [data-tab="products"]').click();
  await waitVisible(page, '#view-products');
  return page;
}

const row = (name) => '#prodList .row:has(.row-name:text-is("' + name + '"))';
const fav = (name) => row(name) + ' .row-fav';
const pressed = (page, name) => page.locator(fav(name)).getAttribute('aria-pressed');

// ---------- 建檔 ----------

test('還沒有商品時提示怎麼開始', async () => {
  const page = await openProducts([]);
  await waitVisible(page, '#prodEmpty');
  await waitCount(page, '#prodList .row', 0);
});

test('新增商品後出現在清單', async () => {
  const page = await openProducts([]);
  await page.locator('#btnProdAdd').click();
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfTitle', '新增商品');
  await page.locator('#pfBarcode').fill('4710000000001');
  await page.locator('#pfName').fill('帆布提袋');
  await page.locator('#pfPrice').fill('350');
  await page.locator('#pfStock').fill('5');
  await page.locator('#pfCategory').fill('提袋');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitCount(page, '#prodList .row', 1);
  await waitText(page, '#prodList .row .row-name', '帆布提袋');
  await waitText(page, '#prodList .row .row-price', '$350');
  await waitText(page, '#prodList .row .row-stock', '庫存 5');
  const saved = await dbProducts(page);
  assert.equal(saved.length, 1);
  assert.deepEqual(
    [saved[0].barcode, saved[0].name, saved[0].price, saved[0].category, saved[0].stock],
    ['4710000000001', '帆布提袋', 350, '提袋', 5]
  );
  assert.ok(saved[0].createdAt > 0 && saved[0].updatedAt === saved[0].createdAt);
  noErrors(page);
});

test('必填欄位沒填時不存檔，並指出哪一欄', async () => {
  const page = await openProducts([]);
  await page.locator('#btnProdAdd').click();
  await page.locator('#pfPrice').fill('abc');
  await page.locator('#pfSave').click();
  await waitVisible(page, '#pfNameError');
  await waitVisible(page, '#pfPriceError');
  await waitVisible(page, '#dlgProduct');
  assert.equal((await dbProducts(page)).length, 0);
});

test('點商品可修改售價，清單跟著更新', async () => {
  const page = await openProducts(ALL);
  await page.locator(row('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfTitle', '修改商品');
  assert.equal(await page.locator('#pfName').inputValue(), '帆布提袋');
  assert.equal(await page.locator('#pfPrice').inputValue(), '350');
  assert.equal(await page.locator('#pfStock').inputValue(), '5');
  await page.locator('#pfPrice').fill('420');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitText(page, row('帆布提袋') + ' .row-price', '$420');
  const saved = (await dbProducts(page)).find(p => p.id === 'a');
  assert.equal(saved.price, 420);
  assert.equal(saved.createdAt, 1);
  assert.ok(saved.updatedAt > 1);
});

test('商品表單的「常用款」：新增時預設沒勾；打勾儲存後清單那一列的星號變成 ★；再打開是勾著的；取消後變回 ☆', async () => {
  const page = await openProducts(ALL);
  await waitCount(page, '#prodList .row-fav[aria-pressed="true"]', 0);
  // 新增商品：預設沒勾
  await page.locator('#btnProdAdd').click();
  await waitVisible(page, '#dlgProduct');
  assert.equal(await page.locator('#pfStar').isChecked(), false);
  await page.locator('#pfCancel').click();
  await waitHidden(page, '#dlgProduct');

  // 修改既有商品：打勾
  await page.locator(row('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  assert.equal(await page.locator('#pfStar').isChecked(), false);
  await page.locator('#pfStar').check();
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitCount(page, '#prodList .row-fav[aria-pressed="true"]', 1);
  assert.equal(await pressed(page, '帆布提袋'), 'true');
  let saved = (await dbProducts(page)).find(p => p.id === 'a');
  assert.equal(saved.star, true);
  assert.equal(saved.price, 350, '其他欄位不變');
  assert.equal(saved.stock, 5);

  // 再打開：勾著；別的商品沒勾
  await page.locator(row('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  assert.equal(await page.locator('#pfStar').isChecked(), true);
  await page.locator('#pfCancel').click();
  await waitHidden(page, '#dlgProduct');
  await page.locator(row('束口收納袋')).click();
  await waitVisible(page, '#dlgProduct');
  assert.equal(await page.locator('#pfStar').isChecked(), false);
  await page.locator('#pfCancel').click();
  await waitHidden(page, '#dlgProduct');

  // 取消打勾
  await page.locator(row('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  await page.locator('#pfStar').uncheck();
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitCount(page, '#prodList .row-star', 0);
  saved = (await dbProducts(page)).find(p => p.id === 'a');
  assert.equal(saved.star === true, false);
  noErrors(page);
});

// ---------- 在清單直接點星號（☆ 一般／★ 常用款） ----------

test('商品清單每一列最左邊有一顆星號鍵：一開始都是 ☆（沒按下），報讀軟體聽得到是哪個商品的', async () => {
  const page = await openProducts(ALL);
  await waitCount(page, '#prodList .row-fav', 3);
  for (const p of ALL) assert.equal(await pressed(page, p.name), 'false');
  assert.equal(await page.getByRole('button', { name: '常用款：帆布提袋', exact: true }).count(), 1);
  // 星號鍵貼著那一列的左邊，在品名的左邊。
  const star = await page.locator(fav('帆布提袋')).boundingBox();
  const name = await page.locator(row('帆布提袋') + ' .row-name').boundingBox();
  const li = await page.locator(row('帆布提袋')).boundingBox();
  assert.ok(star.x - li.x < 2, '貼著列的左邊');
  assert.ok(star.x + star.width <= name.x + 0.5, '在品名左邊');
  // 品名前面不再另外放一顆星（星號鍵就是了），那一列的名稱也不會多唸一次「常用款」。
  assert.equal(await page.locator('#prodList .row-star').count(), 0);
  noErrors(page);
});

test('點 ☆ 變成 ★：不會打開編輯畫面，資料存進去了，其他欄位與庫存不變，那一列留在原位；再點一次變回 ☆', async () => {
  const page = await openProducts(ALL);
  const namesBefore = await page.locator('#prodList .row-name').allTextContents();
  await page.locator(fav('木質杯墊')).click();
  await waitCount(page, fav('木質杯墊') + '[aria-pressed="true"]', 1);
  assert.equal(await page.locator('#dlgProduct').evaluate((d) => d.open), false, '沒有打開編輯畫面');
  let saved = (await dbProducts(page)).find((p) => p.id === 'c');
  assert.equal(saved.star, true);
  assert.ok(saved.updatedAt > COASTER.updatedAt, '修改時間有更新');
  assert.deepEqual(Object.assign({}, saved, { star: undefined, updatedAt: 0 }), Object.assign({}, COASTER, { star: undefined, updatedAt: 0 }));
  assert.equal(await pressed(page, '帆布提袋'), 'false');
  assert.equal(await pressed(page, '束口收納袋'), 'false');
  assert.deepEqual(await page.locator('#prodList .row-name').allTextContents(), namesBefore);
  assert.equal(await page.getByRole('button', { name: '常用款：木質杯墊', exact: true }).getAttribute('aria-pressed'), 'true');
  // 變成常用款之後，品名前面沒有另外再放一顆星：星號鍵就是了。
  assert.equal(await page.locator('#prodList .row-star').count(), 0);
  assert.equal(await page.locator(row('木質杯墊') + ' .row-name').evaluate((el) => el.childElementCount), 0);

  await page.locator(fav('木質杯墊')).click();
  await waitCount(page, fav('木質杯墊') + '[aria-pressed="false"]', 1);
  saved = (await dbProducts(page)).find((p) => p.id === 'c');
  assert.equal(Object.prototype.hasOwnProperty.call(saved, 'star'), false);
  assert.equal(saved.stock, 12);
  noErrors(page);
});

test('在清單點成 ★ 之後：收銀的「選商品」把它排到最前面、商品牌上有星星；重新整理後清單上還是 ★', async () => {
  const page = await openProducts(ALL);
  const tiles = () => page.evaluate(() => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => ({ id: t.getAttribute('data-id'), star: !!t.querySelector('.tile-star') })));
  const openPicker = async () => {
    await page.locator('#tabs [data-tab="checkout"]').click();
    await page.locator('#btnPick').click();
    await waitVisible(page, '#dlgPicker');
    await waitCount(page, '#pickerList .tile', 3);
  };
  await openPicker();
  const base = (await tiles()).map((t) => t.id);
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');

  const last = ALL.find((p) => p.id === base[2]);
  await page.locator('#tabs [data-tab="products"]').click();
  await page.locator(fav(last.name)).click();
  await waitCount(page, fav(last.name) + '[aria-pressed="true"]', 1);
  await openPicker();
  assert.deepEqual(await tiles(), [{ id: base[2], star: true }, { id: base[0], star: false }, { id: base[1], star: false }]);

  await page.reload();
  await page.locator('#tabs [data-tab="products"]').click();
  await waitCount(page, fav(last.name) + '[aria-pressed="true"]', 1);
  await waitCount(page, '#prodList .row-fav[aria-pressed="true"]', 1);
  noErrors(page);
});

test('點那一列的其他地方照舊打開編輯畫面；編輯畫面的「常用款」和清單的星號是同一件事', async () => {
  const page = await openProducts(ALL);
  await page.locator(fav('帆布提袋')).click();
  await waitCount(page, fav('帆布提袋') + '[aria-pressed="true"]', 1);
  // 點品名：打開編輯畫面，「常用款」是勾著的。取消打勾儲存，清單變回 ☆。
  await page.locator(row('帆布提袋') + ' .row-name').click();
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfTitle', '修改商品');
  assert.equal(await page.locator('#pfStar').isChecked(), true);
  await page.locator('#pfStar').uncheck();
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitCount(page, fav('帆布提袋') + '[aria-pressed="false"]', 1);
  // 點價格也是打開編輯畫面。
  await page.locator(row('束口收納袋') + ' .row-price').click();
  await waitVisible(page, '#dlgProduct');
  assert.equal(await page.locator('#pfName').inputValue(), '束口收納袋');
  await page.locator('#pfCancel').click();
  await waitHidden(page, '#dlgProduct');
  noErrors(page);
});

test('用鍵盤也能切換星號：按 Enter 或空白鍵；切換後焦點還在同一個商品的星號鍵上', async () => {
  const page = await openProducts(ALL);
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    return el && el.classList.contains('row-fav') ? el.closest('.row').getAttribute('data-id') : '';
  });
  await page.locator(fav('束口收納袋')).focus();
  await page.keyboard.press('Enter');
  await waitCount(page, fav('束口收納袋') + '[aria-pressed="true"]', 1);
  await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('row-fav'));
  assert.equal(await focused(), 'b');
  await page.keyboard.press('Space');
  await waitCount(page, fav('束口收納袋') + '[aria-pressed="false"]', 1);
  await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('row-fav'));
  assert.equal(await focused(), 'b');
  noErrors(page);
});

test('很快連點兩下星號：兩下都算，最後回到原來的樣子，不會出錯', async () => {
  const page = await openProducts(ALL);
  await page.locator(fav('帆布提袋')).dblclick();
  // 第一下存完是「有星號」，第二下存完才會是「改過、而且沒有星號」：等到這個樣子（等不到就是第二下沒算）。
  let saved;
  for (let n = 0; n < 50; n++) {
    saved = (await dbProducts(page)).find((p) => p.id === 'a');
    if (saved.updatedAt > TOTE.updatedAt && !Object.prototype.hasOwnProperty.call(saved, 'star')) break;
    await page.waitForTimeout(100);
  }
  assert.ok(saved.updatedAt > TOTE.updatedAt, '有存');
  assert.equal(Object.prototype.hasOwnProperty.call(saved, 'star'), false, '兩下都算，回到沒有星號');
  await waitCount(page, fav('帆布提袋') + '[aria-pressed="false"]', 1);
  await page.waitForTimeout(200);
  assert.equal(await pressed(page, '帆布提袋'), 'false');
  noErrors(page);
});

test('搜尋、選分類之後的清單一樣可以點星號；清掉搜尋後還在', async () => {
  const page = await openProducts(ALL);
  await page.locator('#prodSearch').fill('杯墊');
  await waitCount(page, '#prodList .row', 1);
  await page.locator(fav('木質杯墊')).click();
  await waitCount(page, fav('木質杯墊') + '[aria-pressed="true"]', 1);
  assert.equal(await page.locator('#prodSearch').inputValue(), '杯墊', '搜尋的字還在');
  await waitCount(page, '#prodList .row', 1);
  await page.locator('#prodSearch').fill('');
  await waitCount(page, '#prodList .row', 3);
  assert.equal(await pressed(page, '木質杯墊'), 'true');
  await page.locator('#prodCats [data-cat="提袋"]').click();
  await waitCount(page, '#prodList .row', 1);
  await page.locator(fav('帆布提袋')).click();
  await waitCount(page, fav('帆布提袋') + '[aria-pressed="true"]', 1);
  assert.equal(await page.locator('#prodCats [data-cat="提袋"]').getAttribute('aria-pressed'), 'true', '選的分類還在');
  noErrors(page);
});

test('寬 360 的手機：星號鍵夠大好按（至少 44×44），和品名、價格互不重疊；品名很長時價格沒有被擠出畫面', async () => {
  const long = { id: 'L', barcode: '4710000000099', name: '手工皮革多功能旅行收納包（深咖啡色特大款附背帶與防塵套）', category: '很長的分類名稱測試', price: 12345, stock: 3, createdAt: 9, updatedAt: 9 };
  const page = await h.open({ width: 360, height: 640 }, [long, Object.assign({}, COASTER, { star: true })]);
  await page.locator('#tabs [data-tab="products"]').click();
  await waitVisible(page, '#view-products');
  await waitCount(page, '#prodList .row-fav', 2);
  for (const name of [long.name, COASTER.name]) {
    const li = await page.locator(row(name)).boundingBox();
    const star = await page.locator(fav(name)).boundingBox();
    const text = await page.locator(row(name) + ' .row-text').boundingBox();
    const figures = await page.locator(row(name) + ' .row-figures').boundingBox();
    assert.ok(star.width >= 44 && star.height >= 44, name + ' 星號鍵 ' + star.width + '×' + star.height);
    assert.ok(star.x >= li.x - 0.5 && star.x + star.width <= text.x + 0.5, name + ' 星號鍵在文字左邊，不重疊');
    assert.ok(text.x + text.width <= figures.x + 0.5, name + ' 品名和價格不重疊');
    assert.ok(figures.x + figures.width <= 360 + 0.5, name + ' 價格在畫面裡');
    assert.ok(li.x >= 0 && li.x + li.width <= 360 + 0.5, name + ' 整列在畫面裡');
  }
  // 整頁沒有左右捲動。
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  // 兩種狀態畫出來的樣子不一樣（★ 是實心、☆ 是空心），不是只靠報讀軟體分辨。
  const looks = await page.evaluate(() => Array.from(document.querySelectorAll('#prodList .row-fav')).map((b) => {
    const st = getComputedStyle(b, '::before');
    return { pressed: b.getAttribute('aria-pressed'), clip: st.clipPath || st.webkitClipPath, size: st.width + '×' + st.height };
  }));
  const on = looks.find((l) => l.pressed === 'true');
  const off = looks.find((l) => l.pressed === 'false');
  assert.ok(on && off);
  assert.match(on.clip, /^polygon\(/);
  assert.match(off.clip, /^polygon\(evenodd/);
  assert.notEqual(on.clip, off.clip);
  noErrors(page);
});

test('常用款的 ★ 實際畫出來是黃色的，外面一圈深色細邊；☆ 一點黃色都沒有', async () => {
  // 密度 2 的螢幕（手機多半是 2～3），看的是截圖裡一格一格的顏色，不是樣式表怎麼寫。
  const page = await h.open(PHONE, [TOTE, Object.assign({}, COASTER, { star: true })], { deviceScaleFactor: 2 });
  await page.locator('#tabs [data-tab="products"]').click();
  await waitVisible(page, '#view-products');
  await waitCount(page, '#prodList .row-fav', 2);
  const on = pixelsOf(await page.locator(fav(COASTER.name)).screenshot());
  const off = pixelsOf(await page.locator(fav(TOTE.name)).screenshot());
  // 星號在鍵的正中間，26px 見方；只數正中間 32px（密度 2 就是 64 格）見方的那一塊。
  const yellow = (img) => img.count(isStickerYellow, img.middle(64));
  const ink = (img) => img.count(isInk, img.middle(64));
  const seen = (img) => JSON.stringify({ size: img.width + '×' + img.height, middle: img.at(img.width >> 1, img.height >> 1), yellow: yellow(img), ink: ink(img) });
  // ★：正中間是黃色；黃色夠大片，看得出是一顆黃色的星。
  assert.ok(isStickerYellow(on.at(on.width >> 1, on.height >> 1)), '★ 的正中間要是黃色：' + seen(on));
  assert.ok(yellow(on) >= 250, '★ 的黃色要夠大片：' + seen(on));
  // 外面有一圈深色（白底上才看得清楚），但只是細邊：黃色比深色多。
  assert.ok(ink(on) >= 150, '★ 外面要有一圈深色：' + seen(on));
  assert.ok(yellow(on) > ink(on), '深色只是細邊，黃色要比深色多：' + seen(on));
  // ☆：空心，正中間是紙的白色，整顆沒有黃色。
  assert.equal(off.count(isStickerYellow), 0, '☆ 不能有黃色：' + seen(off));
  assert.ok(isPaper(off.at(off.width >> 1, off.height >> 1)), '☆ 的正中間是空的：' + seen(off));
  // 點一下 ☆ 變成 ★：跟著變黃；再點一下變回來。
  await page.locator(fav(TOTE.name)).click();
  await page.waitForFunction((sel) => document.querySelector(sel).getAttribute('aria-pressed') === 'true', '#prodList .row[data-id="a"] .row-fav');
  await page.mouse.move(300, 700);
  const turned = pixelsOf(await page.locator(fav(TOTE.name)).screenshot());
  assert.ok(isStickerYellow(turned.at(turned.width >> 1, turned.height >> 1)) && yellow(turned) >= 250, '點了之後要變成黃色的 ★：' + seen(turned));
  noErrors(page);
});

test('刪除商品需確認，確認後從清單消失', async () => {
  const page = await openProducts(ALL);
  await page.locator(row('束口收納袋')).click();
  await page.locator('#pfDelete').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmCancel').click();
  await waitVisible(page, '#dlgProduct');
  await page.locator('#pfDelete').click();
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgProduct');
  await waitCount(page, '#prodList .row', 2);
  assert.deepEqual((await dbProducts(page)).map(p => p.id).sort(), ['a', 'c']);
});

test('條碼已被別的商品使用時不能存檔，並指出是哪個商品（審查重點 3）', async () => {
  const page = await openProducts(ALL);
  await page.locator('#btnProdAdd').click();
  await page.locator('#pfBarcode').fill(TOTE.barcode);
  await page.locator('#pfName').fill('另一個提袋');
  await page.locator('#pfPrice').fill('100');
  await page.locator('#pfSave').click();
  await waitVisible(page, '#pfBarcodeError');
  assert.match(await page.locator('#pfBarcodeError').textContent(), /帆布提袋/);
  await waitVisible(page, '#dlgProduct');
  assert.equal((await dbProducts(page)).length, 3);
});

test('條碼重複的錯誤出現後，直接在條碼欄刷另一個條碼：換成新條碼並清掉錯誤訊息', async () => {
  const page = await openProducts(ALL);
  await page.locator('#btnProdAdd').click();
  await page.locator('#pfBarcode').fill(TOTE.barcode);
  await page.locator('#pfName').fill('另一個提袋');
  await page.locator('#pfPrice').fill('100');
  await page.locator('#pfSave').click();
  await waitVisible(page, '#pfBarcodeError');
  await page.locator('#pfBarcode').click();
  await scan(page, '4718888888881');
  await page.waitForFunction(() => document.querySelector('#pfBarcode').value === '4718888888881');
  await waitHidden(page, '#pfBarcodeError');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#pfBarcode').inputValue(), '4718888888881');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  assert.equal((await dbProducts(page)).filter(p => p.barcode === '4718888888881').length, 1);
});

test('修改商品時保留自己的條碼不算重複', async () => {
  const page = await openProducts(ALL);
  await page.locator(row('帆布提袋')).click();
  await page.locator('#pfName').fill('帆布提袋（大）');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitCount(page, row('帆布提袋（大）'), 1);
});

test('表單裡按 Enter 跳到下一欄；用輸入法選字時按的 Enter 不算', async () => {
  const page = await openProducts([]);
  await page.locator('#btnProdAdd').click();
  await page.locator('#pfName').fill('提袋');
  await page.locator('#pfName').evaluate((el) => {
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
  });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'pfName');
  await page.locator('#pfName').press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'pfPrice');
});

function ean13Valid(code) {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

test('「自動產生」填入合法的 13 碼店內條碼，每次都不重複', async () => {
  const page = await openProducts(ALL);
  await page.locator('#btnProdAdd').click();
  await page.locator('#pfGen').click();
  await page.waitForFunction(() => document.querySelector('#pfBarcode').value.length === 13);
  const first = await page.locator('#pfBarcode').inputValue();
  assert.ok(ean13Valid(first), first + ' 應通過 EAN-13 檢查碼');
  assert.equal(first.slice(0, 2), '20');
  await page.locator('#pfName').fill('書籤');
  await page.locator('#pfPrice').fill('250');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');

  await page.locator('#btnProdAdd').click();
  await page.locator('#pfGen').click();
  await page.waitForFunction(() => document.querySelector('#pfBarcode').value.length === 13);
  const second = await page.locator('#pfBarcode').inputValue();
  assert.ok(ean13Valid(second));
  assert.notEqual(second, first);
});

// ---------- 清單 ----------

test('搜尋與分類篩選', async () => {
  const page = await openProducts(ALL);
  await waitCount(page, '#prodList .row', 3);
  await page.locator('#prodSearch').fill('收納');
  await waitCount(page, '#prodList .row', 1);
  await waitText(page, '#prodList .row .row-name', '束口收納袋');
  await page.locator('#prodSearch').fill('');
  await page.locator('#prodCats [data-cat="餐桌"]').click();
  await waitCount(page, '#prodList .row', 1);
  await waitText(page, '#prodList .row .row-name', '木質杯墊');
  await page.locator('#prodCats [data-cat=""]').click();
  await waitCount(page, '#prodList .row', 3);
});

test('庫存用完的商品以警示標示，不管庫存的不顯示庫存', async () => {
  const soldOut = Object.assign({}, TOTE, { stock: 0 });
  const page = await openProducts([soldOut, POUCH]);
  await waitCount(page, row('帆布提袋') + ' .row-stock.out', 1);
  await waitCount(page, row('束口收納袋') + ' .row-stock', 0);
});

// ---------- 掃描 ----------

test('在商品頁掃描既有條碼：開啟該商品的修改表單', async () => {
  const page = await openProducts(ALL);
  await scan(page, POUCH.barcode);
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfTitle', '修改商品');
  assert.equal(await page.locator('#pfName').inputValue(), '束口收納袋');
});

test('在商品頁掃描沒建檔的條碼：開新增表單並帶入條碼，存檔後留在商品頁、不進結帳清單', async () => {
  const page = await openProducts(ALL);
  await scan(page, '4719999999990');
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfTitle', '新增商品');
  assert.equal(await page.locator('#pfBarcode').inputValue(), '4719999999990');
  await page.locator('#pfName').fill('明信片');
  await page.locator('#pfPrice').fill('90');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitVisible(page, '#view-products');
  await waitCount(page, '#prodList .row', 4);
  await page.locator('#tabs [data-tab="checkout"]').click();
  await waitCount(page, '#cartLines .line', 0);
});

// ---------- CSV 匯入 ----------

const utf8File = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text, 'utf8') });

test('匯入 UTF-8 的 CSV：先看摘要，確認後新增與更新', async () => {
  const page = await openProducts(ALL);
  const csv = '\uFEFF條碼,品名,售價,分類,庫存\r\n' +
    '="4710000000001",帆布提袋（大）,420,提袋,8\r\n' +
    '4710000000009,雨傘,120,單品,30\r\n' +
    ',書籤,250,餐桌,\r\n';
  await page.locator('#prodImportFile').setInputFiles(utf8File('商品.csv', csv));
  await waitVisible(page, '#dlgImport');
  await waitText(page, '#importSummary', '將新增 2 項、更新 1 項。');
  await waitCount(page, '#importErrors li', 0);
  await page.locator('#btnImportOk').click();
  await waitHidden(page, '#dlgImport');
  await waitCount(page, '#prodList .row', 5);
  const all = await dbProducts(page);
  const tote = all.find(p => p.id === 'a');
  assert.deepEqual([tote.name, tote.price, tote.stock], ['帆布提袋（大）', 420, 8]);
  const umbrella = all.find(p => p.barcode === '4710000000009');
  assert.deepEqual([umbrella.name, umbrella.price, umbrella.category, umbrella.stock], ['雨傘', 120, '單品', 30]);
  assert.ok(typeof umbrella.id === 'string' && umbrella.id.length > 0 && umbrella.createdAt > 0);
  assert.equal(all.find(p => p.name === '書籤').stock, null);
  noErrors(page);
});

test('匯入的 CSV 有「優惠」欄：填名稱就標記，留空就取消標記，名稱找不到的那一列不匯入', async () => {
  const page = await h.open(PHONE, [TOTE, marked(POUCH, 'p1')]);
  await seedPromos(page, [B2G1]);
  await page.locator('#tabs [data-tab="products"]').click();
  const csv = '\uFEFF條碼,品名,售價,優惠\r\n' +
    '4710000000001,帆布提袋,350,買二送一\r\n' +
    '4710000000002,束口收納袋,880,\r\n' +
    ',新商品,100,買二送一\r\n' +
    ',寫錯的,200,不存在的優惠\r\n';
  await page.locator('#prodImportFile').setInputFiles(utf8File('商品.csv', csv));
  await waitVisible(page, '#dlgImport');
  await waitText(page, '#importSummary', '將新增 1 項、更新 2 項。');
  await waitText(page, '#importErrors li', '第 5 列：找不到名稱是「不存在的優惠」的優惠');
  await page.locator('#btnImportOk').click();
  await waitHidden(page, '#dlgImport');
  const all = await dbProducts(page);
  assert.equal(all.find(p => p.id === 'a').promoId, 'p1');
  assert.equal(all.find(p => p.id === 'b').promoId, null);
  assert.equal(all.find(p => p.name === '新商品').promoId, 'p1');
  assert.equal(all.length, 3);
  await waitCount(page, '#prodList .row-promo', 2);
  noErrors(page);
});

test('匯入 Excel 另存的 Big5 CSV：中文品名正確', async () => {
  const page = await openProducts([]);
  // 「條碼,品名,售價\r\n,手工香皂,880\r\n」的 Big5 位元組
  const big5 = Buffer.from([
    0xB1, 0xF8, 0xBD, 0x58, 0x2C, 0xAB, 0x7E, 0xA6, 0x57, 0x2C, 0xB0, 0xE2, 0xBB, 0xF9, 0x0D, 0x0A,
    0x2C, 0xA4, 0xE2, 0xA4, 0x75, 0xAD, 0xBB, 0xA8, 0x6D, 0x2C, 0x38, 0x38, 0x30, 0x0D, 0x0A
  ]);
  await page.locator('#prodImportFile').setInputFiles({ name: 'big5.csv', mimeType: 'text/csv', buffer: big5 });
  await waitText(page, '#importSummary', '將新增 1 項、更新 0 項。');
  await page.locator('#btnImportOk').click();
  await waitText(page, '#prodList .row .row-name', '手工香皂');
  await waitText(page, '#prodList .row .row-price', '$880');
});

test('匯入的檔案有幾列有問題：列出原因，其餘照常匯入', async () => {
  const page = await openProducts([]);
  const csv = '條碼,品名,售價\r\n111,好的,100\r\n222,,100\r\n333,價錢怪,abc\r\n444,也好,50\r\n';
  await page.locator('#prodImportFile').setInputFiles(utf8File('有錯.csv', csv));
  await waitText(page, '#importSummary', '將新增 2 項、更新 0 項。');
  await waitCount(page, '#importErrors li', 2);
  assert.match(await page.locator('#importErrors li').first().textContent(), /第 3 列/);
  await page.locator('#btnImportOk').click();
  await waitCount(page, '#prodList .row', 2);
});

test('匯入的檔案缺少必要欄位：說明原因且不能匯入', async () => {
  const page = await openProducts(ALL);
  await page.locator('#prodImportFile').setInputFiles(utf8File('缺欄.csv', '條碼,品名\r\n111,甲\r\n'));
  await waitVisible(page, '#dlgImport');
  assert.match(await page.locator('#importSummary').textContent(), /售價/);
  assert.equal(await page.locator('#btnImportOk').isDisabled(), true);
  await page.locator('#btnImportCancel').click();
  await waitHidden(page, '#dlgImport');
  assert.equal((await dbProducts(page)).length, 3);
});

test('同一個檔案可以連續選兩次（取消後重選仍會跳出摘要）', async () => {
  const page = await openProducts([]);
  const file = utf8File('商品.csv', '品名,售價\r\n甲,100\r\n');
  await page.locator('#prodImportFile').setInputFiles(file);
  await waitVisible(page, '#dlgImport');
  await page.locator('#btnImportCancel').click();
  await waitHidden(page, '#dlgImport');
  await page.locator('#prodImportFile').setInputFiles(file);
  await waitVisible(page, '#dlgImport');
});

test('下載匯入範本：檔名與表頭正確，Excel 可直接開', async () => {
  const page = await openProducts([]);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#btnProdTemplate').click()
  ]);
  assert.equal(download.suggestedFilename(), '商品匯入範本.csv');
  const bytes = await readFile(await download.path());
  assert.deepEqual(Array.from(bytes.slice(0, 3)), [0xEF, 0xBB, 0xBF]);
  assert.equal(bytes.toString('utf8').slice(1).split('\r\n')[0], '條碼,品名,售價,分類,庫存,優惠');
});
