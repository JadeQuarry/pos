import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  startHarness, PHONE, TOTE, POUCH, COASTER, B2G1, marked, seedPromos,
  scan, dbProducts, waitText, waitCount, waitVisible, waitHidden, noErrors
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

test('商品表單的「常用款」：新增時預設沒勾；打勾儲存後清單那一列有星星；再打開是勾著的；取消後星星消失', async () => {
  const page = await openProducts(ALL);
  assert.equal(await page.locator('#prodList .row-star').count(), 0);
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
  await waitCount(page, '#prodList .row-star', 1);
  assert.equal(await page.locator(row('帆布提袋') + ' .row-star').count(), 1);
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
