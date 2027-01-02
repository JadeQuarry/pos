// 批發：切換模式、建公司、填專案價，到出貨、退貨、搜尋、已結清；切到批發時不顯示優惠。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER, B2G1, marked, ready,
  scan, tapPad, seedPromos, dbSales, dbProducts, waitText, waitCount, waitVisible, waitHidden, noErrors, pickDays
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
async function openCompanies(page) {
  await tab(page, 'more');
  await page.locator('#btnVendors').click();
  await waitVisible(page, '#dlgVendors');
}
async function closeCompanies(page) {
  await page.locator('#btnVendorsClose').click();
  await waitHidden(page, '#dlgVendors');
}
async function addCompany(page, name) {
  await openCompanies(page);
  await page.locator('#btnVendorAdd').click();
  await nameCompany(page, name);
  await closeCompanies(page);
}

// 直接寫入一張出貨單（lines：商品加上 price 單價、qty 數量），打開紀錄頁的公司清單。
// settle：那張單的收款紀錄，用來放 1.8.0 的收款視窗存下來的樣子。
async function seedShipment(page, lines, settle) {
  await page.evaluate(async ({ list, old }) => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    const { saleDoc } = await import('./js/sync-core.js');
    await store.saveVendor({ id: 'v1', name: '阿明商行' }, 1);
    const cart = list.reduce((c, p) => core.addProduct(c, p, p.qty), core.emptyCart());
    const sale = await store.createSale({ cart, time: Date.now(), wholesale: { vendorId: 'v1', vendorName: '阿明商行', shipDay: '2026-12-25' } });
    if (old) await store.applyRemote([saleDoc(Object.assign({}, sale, { settle: old }))]);
  }, { list: lines, old: settle || null });
  await page.reload();
  await ready(page);
  await showCompanies(page);
}
async function showCompanies(page) {
  await setMode(page, 'wholesale');
  await tab(page, 'sales');
  await waitVisible(page, '#salesWsPane');
}
const SHIP = '#btnShip';
const BACK = '#btnReturn';
// 按「出貨」或「退貨」，再按確定；stage 是順便選的狀態（不給就是預設的第一個）。
async function submit(page, key, stage) {
  await page.locator(key).click();
  await waitVisible(page, '#dlgConfirm');
  if (stage) await page.locator('#confirmChoices').getByLabel(stage).check();
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgConfirm');
}
// 批發的「紀錄」第 n 筆右邊的狀態選單。
const stageAt = (page, n) => page.locator('#wsList .ws-stage').nth(n || 0);
const stageNow = (page, n) => stageAt(page, n).evaluate((el) => el.selectedOptions[0].textContent);
const PAID_ROW = '#wsList .ws-stage option[value="paid"]:checked';
const pressed = (page) => page.locator('#saleStage [aria-pressed="true"]').textContent();
const rowsOf = (page, selector) => page.locator('#wsList ' + selector).allTextContents();
const lastToast = (page, text) => waitText(page, '#toasts .toast:last-child', text);
const SHIPPED = [Object.assign({}, TOTE, { price: 200, qty: 3 }), Object.assign({}, COASTER, { price: 90, qty: 2 })];

test('最上面一直看得到現在是零售還是批發；「更多」也能切換；重開還在', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  await waitText(page, '#top #modeChip', '零售');
  assert.equal(await page.locator('#view-checkout #saleMode').count(), 0);
  await waitHidden(page, '#wsBar');

  await tab(page, 'more');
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
  // 紀錄跟著模式走：批發只有公司，零售只有每日交易，在那一頁切換也馬上換。
  await tab(page, 'sales');
  await waitText(page, '#wsEmpty', '還沒有批發的紀錄。出貨、退貨之後會列在這裡。');
  await waitHidden(page, '#salesDayPane');
  for (const [mode, seen, gone] of [['retail', '#salesDayPane', '#salesWsPane'], ['wholesale', '#salesWsPane', '#salesDayPane']]) {
    await page.locator('#modeChip').click();
    await page.locator('#modeMenu [data-mode="' + mode + '"]').click();
    await waitVisible(page, seen);
    await waitHidden(page, gone);
  }

  await page.reload();
  await ready(page);
  await waitText(page, '#modeChip', '批發');
  await setMode(page, 'retail');
  await waitText(page, '#modeChip', '零售');
  await waitHidden(page, '#wsBar');
  noErrors(page);
});

test('點最上面的「零售」直接跳出零售、批發兩個選項，選了留在原本那一頁；點別處、Esc、再點一次都會收起來', async () => {
  const page = await h.open({ width: 360, height: 640 }, [TOTE], scale);
  const menu = '#modeMenu';
  const chip = page.locator('#modeChip');
  await waitHidden(page, menu);
  await scan(page, TOTE.barcode);
  await waitCount(page, '#cartLines .line', 1);

  await chip.click();
  await waitVisible(page, menu);
  assert.equal(await chip.getAttribute('aria-expanded'), 'true');
  assert.ok(await page.locator('#view-checkout').isVisible(), '不會跳到「更多」');
  assert.equal(await page.locator(menu + ' [data-mode="retail"]').getAttribute('aria-pressed'), 'true');
  const box = await page.locator(menu).boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 360, '選單要在畫面內：' + JSON.stringify(box));
  await shot(page, '選單-零售');

  await page.locator(menu + ' [data-mode="wholesale"]').click();
  await waitHidden(page, menu);
  await waitText(page, '#modeChip', '批發');
  await waitVisible(page, '#wsBar');
  await waitCount(page, '#cartLines .line', 1);   // 清單留著，價錢照新的模式算
  assert.ok(await page.locator('#view-checkout').isVisible());
  await chip.click();
  await waitVisible(page, menu);
  assert.equal(await page.locator(menu + ' [data-mode="wholesale"]').getAttribute('aria-pressed'), 'true');
  await shot(page, '選單-批發');

  await chip.click();
  await waitHidden(page, menu);
  await chip.click();
  await page.keyboard.press('Escape');
  await waitHidden(page, menu);
  await chip.click();
  await waitVisible(page, menu);
  await page.locator('#wsPay .ws-sum').click();
  await waitHidden(page, menu);
  await waitText(page, '#modeChip', '批發');
  await chip.click();
  await tab(page, 'sales');
  await waitHidden(page, menu);

  await chip.click();
  await page.locator(menu + ' [data-mode="retail"]').click();   // 在別的分頁也能直接換，不會換頁
  await waitText(page, '#modeChip', '零售');
  assert.ok(await page.locator('#view-sales').isVisible());
  noErrors(page);
});

test('「更多」的公司名單：公司再多也只有一行，寫著有幾家；按「管理」打開名單，可以搜尋、新增、改名、刪除', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  const rows = '#vendorList .vendor-row';
  const cardHeight = () => page.locator('#vendorSheet').evaluate((el) => el.offsetHeight);
  await tab(page, 'more');
  await waitText(page, '#vendorCount', '還沒有公司');
  const alone = await cardHeight();
  await openCompanies(page);
  await waitText(page, '#vendorEmpty', '還沒有公司。新增之後，批發時就能選；每個商品可以替各家公司設定專案價，沒設定的照牌價。');
  await waitHidden(page, '#vendorSearch');
  await closeCompanies(page);

  await page.evaluate(async () => {
    const store = await (await import('./js/store.js')).openStore();
    for (let n = 1; n <= 30; n++) await store.saveVendor({ id: 'v' + n, name: '客戶 ' + String(n).padStart(2, '0') }, n);
  });
  await page.reload();
  await ready(page);
  await tab(page, 'more');
  await waitText(page, '#vendorCount', '30 家');
  assert.equal(await cardHeight(), alone);
  await shot(page, '更多-公司名單');

  // 名單自己捲，搜尋、新增、關閉一直看得到；搜尋時視窗不會跟著變大變小。
  await openCompanies(page);
  await waitCount(page, rows, 30);
  await waitHidden(page, '#vendorArea');                      // 都沒有選地區：不分組，也不用選地區
  await waitCount(page, '#vendorList .vendor-area', 0);
  await waitCount(page, '#wsVendor optgroup', 0);
  assert.ok(await page.locator('#vendorList').evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0; }));
  for (const key of ['#vendorSearch', '#btnVendorAdd', '#btnVendorsClose']) {
    const box = await page.locator(key).boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= PHONE.height, key);
  }
  const place = () => page.locator('#dlgVendors').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.top, r.height]; });
  const before = await place();
  await page.locator('#vendorSearch').fill(' 客戶 1');
  await waitCount(page, rows, 10);
  assert.deepEqual(await place(), before);

  // 找不到：打的字直接帶進新增，不用再打一次；存好就看得到新的那一家。
  await page.locator('#vendorSearch').fill('龍門商號');
  await waitText(page, '#vendorEmpty', '沒有符合的公司。按「新增公司」會直接帶入這個名稱。');
  await page.locator('#btnVendorAdd').click();
  await waitVisible(page, '#dlgVendor');
  assert.equal(await page.locator('#vdName').inputValue(), '龍門商號');
  await page.locator('#vdSave').click();
  await waitHidden(page, '#dlgVendor');
  await waitCount(page, rows, 31);
  await waitHidden(page, '#vendorEmpty');
  assert.ok(await page.locator(rows, { hasText: '龍門商號' }).evaluate((row) => {
    const r = row.getBoundingClientRect(), l = row.parentNode.getBoundingClientRect();
    return r.top >= l.top - 1 && r.bottom <= l.bottom + 1;
  }));

  // 有找到的時候按「新增公司」，就是空白的。
  await page.locator('#vendorSearch').fill('龍門');
  await waitCount(page, rows, 1);
  await page.locator('#btnVendorAdd').click();
  assert.equal(await page.locator('#vdName').inputValue(), '');
  await page.locator('#vdCancel').click();

  await page.locator(rows + ' .btn').click();
  await waitText(page, '#vdTitle', '修改公司');
  await nameCompany(page, '龍門貿易');
  await waitText(page, rows + ' b', '龍門貿易');
  await page.locator(rows + ' .btn').click();
  await page.locator('#vdDelete').click();
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgVendor');
  await waitCount(page, rows, 0);
  await closeCompanies(page);
  await waitText(page, '#vendorCount', '30 家');
  await openCompanies(page);                                  // 再打開是全部，不是上次搜尋的
  await waitCount(page, rows, 30);
  noErrors(page);
});

test('公司名單點公司名稱：看各品項的出貨、退貨、店面庫存；品項很多也放得下；「修改」照舊', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER], scale);
  await addCompany(page, '阿明商行');
  const names = '#vendorList .vendor-open';
  const table = () => page.locator('#vendorStockTable tr').evaluateAll((trs) => trs.slice(1).map((tr) => Array.from(tr.children, (c) => c.textContent).join(' ')));
  await openCompanies(page);
  await page.locator(names).click();
  await waitText(page, '#vendorStockTitle', '阿明商行');
  await waitVisible(page, '#vendorStockEmpty');
  await waitHidden(page, '#vendorStockTable');
  await page.locator('#btnVendorStockClose').click();
  await closeCompanies(page);

  await setMode(page, 'wholesale');
  const send = async (key, codes) => {
    await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
    for (const code of codes) await scan(page, code);
    await submit(page, key);
    await lastToast(page, (key === SHIP ? '已出貨給「阿明商行」，$1,050' : '「阿明商行」已退貨，$350') + (key === SHIP ? ' 待請款' : ' 未結清'));
  };
  await send(SHIP, [TOTE.barcode, TOTE.barcode, TOTE.barcode]);
  await send(BACK, [TOTE.barcode]);
  await openCompanies(page);
  await page.locator(names).click();
  await waitVisible(page, '#vendorStockTable');
  assert.deepEqual(await table(), ['帆布提袋 3 1 2', '合計 3 1 2']);
  assert.deepEqual(await page.locator('#vendorStockFacts b').allTextContents(), ['33%', '今天', '資料還不夠']);
  await waitText(page, '#vendorStockRateQty', '件數 33%');

  // 很多品項、退得比出貨多：表頭、合計、關閉一直看得到，左右不會超出。
  await page.evaluate(async () => {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    const id = (await store.getVendors())[0].id;
    const make = (n, qty, isReturn) => store.createSale({
      cart: core.addProduct(core.emptyCart(), { id: 'x' + n, barcode: '', name: '很長很長的品名要換行的商品 ' + n, category: '', price: 10 }, qty), time: Date.now() + n,
      wholesale: { vendorId: id, vendorName: '阿明商行', shipDay: '2026-12-25', isReturn }
    });
    for (let n = 10; n < 40; n++) await make(n, 1000, false);
    await make(40, 5, true);
  });
  await page.reload();
  await ready(page);
  await openCompanies(page);
  await page.locator(names).click();
  await waitCount(page, '#vendorStockRows tr', 32);
  await waitText(page, '#vendorStockRows .short', '\u22125');
  for (const at of [0, 9999]) {
    await page.locator('#vendorStockBody').evaluate((el, y) => { el.scrollTop = y; }, at);
    for (const key of ['#vendorStockTable thead th >> nth=0', '#vendorStockSum td >> nth=2', '#btnVendorStockClose']) {
      const box = await page.locator(key).boundingBox();
      const body = await page.locator('#dlgVendorStock').boundingBox();
      assert.ok(box.y >= body.y && box.y + box.height <= body.y + body.height && box.x + box.width <= body.x + body.width, key);
    }
  }
  assert.ok(await page.locator('#vendorStockBody').evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.locator('#btnVendorStockClose').click();
  await page.locator('#vendorList .btn').click();
  await waitText(page, '#vdTitle', '修改公司');
  noErrors(page);
});

test('公司用縣市分地區：新增、修改時用選的；名單和選公司的選單照地區分組，由北到南；可以只看一個地區', async () => {
  const page = await h.open(PHONE, [TOTE], scale);
  const rows = '#vendorList .vendor-row';
  await page.evaluate(async () => {
    const store = await (await import('./js/store.js')).openStore();
    const list = [['v1', '阿明商行', '台中市'], ['v2', '大同行', '台北市'], ['v3', '龍門商號', '台中市'], ['v4', '小森雜貨', ''], ['v5', '丁丁文具', '']];
    for (const [id, name, area] of list) await store.saveVendor({ id, name, area }, 1);
  });
  await page.reload();
  await ready(page);
  await openCompanies(page);
  await waitCount(page, rows, 5);
  const shown = () => page.locator('#vendorList li').evaluateAll((els) => els.map((el) => (el.querySelector('b') || el).textContent));
  const choices = () => page.locator('#vendorArea option').allTextContents();
  const focused = () => page.evaluate(() => document.activeElement.id);
  assert.deepEqual(await shown(), ['台北市（1）', '大同行', '台中市（2）', '阿明商行', '龍門商號', '未分類（2）', '丁丁文具', '小森雜貨']);
  assert.deepEqual(await choices(), ['全部地區', '台北市（1）', '台中市（2）', '未分類（2）']);

  // 只看一個地區，再搭配搜尋。
  await page.locator('#vendorArea').selectOption('台中市');
  await waitCount(page, rows, 2);
  await page.locator('#vendorSearch').fill('龍');
  await waitCount(page, rows, 1);
  await page.locator('#vendorSearch').fill('大同');
  await waitText(page, '#vendorEmpty', '這個地區沒有符合的公司，其他地區有 1 家。按「新增公司」會直接帶入這個名稱。');
  await page.locator('#vendorSearch').fill('春天花坊');
  await waitText(page, '#vendorEmpty', '這個地區沒有符合的公司。按「新增公司」會直接帶入這個名稱。');
  await page.locator('#vendorSearch').fill('');

  // 正在看台中市的時候新增，地區先選好台中市；改選別的地區，就回到全部地區。
  const fill = async (name, area) => {
    await waitVisible(page, '#dlgVendor');
    if (name) await page.locator('#vdName').fill(name);
    if (area) await page.locator('#vdArea').selectOption(area);
    await page.locator('#vdSave').click();
    await waitHidden(page, '#dlgVendor');
  };
  await page.locator('#btnVendorAdd').click();
  assert.equal(await page.locator('#vdArea').inputValue(), '台中市');
  assert.equal(await page.locator('#vdArea option').count(), 23);
  await page.locator('#vdName').fill('天天百貨');
  await page.locator('#vdName').press('Enter');               // 打完名稱按 Enter 是跳到地區，還不存
  assert.equal(await focused(), 'vdArea');
  await fill();
  assert.deepEqual(await shown(), ['台中市（3）', '天天百貨', '阿明商行', '龍門商號']);
  await page.locator('#btnVendorAdd').click();
  await fill('光復書局', '花蓮縣');
  await waitCount(page, rows, 7);
  assert.equal(await page.locator('#vendorArea').inputValue(), '*');

  // 把未分類的一家一家分好：分好就從畫面上拿掉，全部分完回到全部地區。
  await page.locator('#vendorArea').selectOption({ label: '未分類（2）' });
  await waitCount(page, rows, 2);
  await page.locator(rows + ' .btn').first().click();
  assert.equal(await page.locator('#vdArea').inputValue(), '');
  assert.equal(await focused(), 'dlgVendor');                 // 修改時不跳出鍵盤，才不會擋住地區
  await fill('', '高雄市');
  assert.deepEqual(await shown(), ['未分類（1）', '小森雜貨']);
  await page.locator(rows + ' .btn').first().click();
  await fill('', '台北市');
  const all = ['台北市（2）', '大同行', '小森雜貨', '台中市（3）', '天天百貨', '阿明商行', '龍門商號', '高雄市（1）', '丁丁文具', '花蓮縣（1）', '光復書局'];
  assert.deepEqual(await shown(), all);
  assert.equal(await page.locator('#vendorArea').inputValue(), '*');
  await page.locator(rows, { hasText: '丁丁文具' }).locator('.btn').click();      // 修改時是原本選的地區
  assert.equal(await page.locator('#vdArea').inputValue(), '高雄市');
  await page.locator('#vdCancel').click();
  await closeCompanies(page);

  // 收銀頁、商品頁、修改商品的選單都照地區分組，「＋ 新增公司」在最後。
  const grouped = ['台北市：大同行、小森雜貨', '台中市：天天百貨、阿明商行、龍門商號', '高雄市：丁丁文具', '花蓮縣：光復書局'];
  const groups = (select) => page.locator(select + ' optgroup').evaluateAll((els) => els.map((g) => g.label + '：' + Array.from(g.children, (o) => o.textContent).join('、')));
  assert.deepEqual(await groups('#wsVendor'), grouped);
  assert.deepEqual(await groups('#prodVendor'), grouped);
  await openProduct(page, 'a');
  assert.deepEqual(await groups('#pfVendor'), grouped);
  assert.equal(await page.locator('#pfVendor > option').last().textContent(), '＋ 新增公司');
  await page.locator('#pfCancel').click();
  await setMode(page, 'wholesale');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await page.reload();
  await ready(page);
  assert.equal(await page.locator('#wsVendor option:checked').textContent(), '阿明商行');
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
  await shot(page, '標示-沒選公司');
  await tab(page, 'checkout');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await scan(page, TOTE.barcode);
  await waitText(page, '#wsTotal', '$200');
  await tab(page, 'products');
  await waitText(page, '#prodVendor option:checked', '阿明商行');          // 跟著收銀頁選的那一家
  await waitText(page, figures('a'), '$350$200庫存 5');
  await waitText(page, figures('c'), '$150庫存 12');
  await shot(page, '商品頁');
  await page.locator('#prodList .row[data-id="a"] .row-main').click();
  await waitVisible(page, '#dlgProduct');
  await shot(page, '標示-修改商品');
  await saveProduct(page);

  await page.locator('#prodVendor').selectOption({ label: '大同行' });
  await waitText(page, figures('a'), '$350$180庫存 5');
  await page.locator('#prodList .row[data-id="c"] .row-main').click();
  await waitVisible(page, '#dlgProduct');
  await waitText(page, '#pfVendor option:checked', '大同行');              // 已經幫他選好，直接打
  await page.keyboard.type('90');
  await saveProduct(page);
  await waitText(page, figures('c'), '$150$90庫存 12');
  await tab(page, 'checkout');
  await waitText(page, '#wsVendor option:checked', '阿明商行');            // 收銀頁那張單不受影響
  await waitText(page, '#wsTotal', '$200');

  await tab(page, 'products');
  await page.locator('#prodVendor').selectOption({ label: '＋ 新增公司' });
  await nameCompany(page, '乙商店');
  await waitText(page, '#prodVendor option:checked', '乙商店');
  await waitText(page, figures('a'), '$350庫存 5');
  await setMode(page, 'retail');
  await tab(page, 'products');
  await waitHidden(page, '#prodWs');
  await waitText(page, figures('a'), '$350庫存 5');
  noErrors(page);
});

test('批發整個流程：選公司換成專案價、留空照牌價；選商品按「出貨」先記待請款；搜尋、改成請款中、已結清，再改回來', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER], scale);
  await addCompany(page, '阿明商行');
  await addCompany(page, '大同行');
  await waitText(page, '#vendorCount', '2 家');
  await openProduct(page, 'a');
  await setOwn(page, '阿明商行', '200');
  await saveProduct(page);

  await tab(page, 'checkout');
  await waitHidden(page, '#wsPay');
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartTotal', '$700');
  await setMode(page, 'wholesale');
  await waitHidden(page, '#btnPay');
  await waitText(page, '#wsPay', '2 件$700 退貨 出貨');
  for (const key of [SHIP, BACK]) {
    await page.locator(key).click();
    await lastToast(page, '請先選公司');
  }
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await waitText(page, '#wsTotal', '$400');
  await page.locator('#wsVendor').selectOption({ label: '大同行' });
  await waitText(page, '#wsTotal', '$700');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await page.locator('#wsShipDay').fill('2026-12-25');
  await page.reload();                                   // 重開還在
  await ready(page);
  await waitText(page, '#wsTotal', '$400');
  await shot(page, '收銀');
  await page.locator(SHIP).click();
  await waitVisible(page, '#dlgConfirm');
  await waitText(page, '#confirmTitle', '出貨給「阿明商行」？');
  await waitText(page, '#confirmMessage', '出貨日 2026-12-25 2 件，合計 $400');
  await shot(page, '出貨');
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  assert.equal((await dbSales(page)).length, 0);
  await submit(page, SHIP);
  await lastToast(page, '已出貨給「阿明商行」，$400 待請款');
  await waitText(page, '#wsTotal', '$0');
  assert.deepEqual([await page.locator(SHIP).isDisabled(), await page.locator(BACK).isDisabled()], [true, true]);
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.wholesale.vendorName, sale.wholesale.shipDay, sale.settle.paidAt], [400, '阿明商行', '2026-12-25', null]);
  // 出完貨還是批發；公司要重新選、日期回到今天，才不會沿用上一張的。
  await waitText(page, '#modeChip', '批發');
  assert.equal(await page.locator('#wsVendor').inputValue(), '');
  assert.equal(await page.locator('#wsShipDay').inputValue(), sale.day);

  await tab(page, 'sales');
  await waitText(page, '#wsOwed', '$400');
  await page.locator('#wsSearch').fill('大同');
  await waitCount(page, '#wsList .row', 0);
  await waitText(page, '#wsEmpty', '沒有符合的紀錄。');
  await page.locator('#wsSearch').fill('阿明');
  await waitCount(page, '#wsList .row', 1);
  await stageAt(page).selectOption('asking');            // 選了就記下來；請款中還是未結清
  await lastToast(page, '「阿明商行」出貨 $400 改成請款中');
  await waitText(page, '#wsOwed', '$400');
  for (const [filter, rows] of [['todo', 0], ['asking', 1], ['owed', 1], ['paid', 0], ['all', 1]]) {
    await page.locator('#wsFilter [data-filter="' + filter + '"]').click();
    await waitCount(page, '#wsList .row', rows);
  }
  await shot(page, '請款中');
  await stageAt(page).selectOption('paid');
  await lastToast(page, '「阿明商行」出貨 $400 已結清');
  await waitText(page, '#wsOwed', '$0');
  assert.equal(await stageNow(page), '已結清');
  await page.locator('#wsFilter [data-filter="owed"]').click();
  await waitCount(page, '#wsList .row', 0);
  await page.locator('#wsFilter [data-filter="paid"]').click();

  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  await waitText(page, '#saleTitleText', '出貨明細');
  await waitText(page, '#saleWho', '阿明商行');
  await waitText(page, '#saleShip', '出貨日 2026-12-25');
  assert.match(await page.locator('#saleState').textContent(), /^已結清 \d{4}-\d\d-\d\d \d\d:\d\d$/);
  await waitText(page, '#saleTotal', '$400');
  await waitHidden(page, '#saleSums');
  await waitHidden(page, '#saleLog');
  assert.equal(await pressed(page), '已結清');
  await shot(page, '明細');
  const stage = (name) => page.locator('#saleStage').getByText(name).click();
  await stage('請款中');                                  // 在明細裡也能改
  await waitText(page, '#confirmTitle', '改回「請款中」？');
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  assert.equal(await pressed(page), '已結清');
  await stage('請款中');
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#saleState', '請款中');
  assert.equal(await pressed(page), '請款中');
  await stage('待請款');                                  // 沒有結清時間可以拿掉，不用問
  await waitText(page, '#saleState', '待請款');
  assert.deepEqual((await dbSales(page))[0].settle.log, []);
  await stage('已結清');
  await waitText(page, '#saleStage [aria-pressed="true"]', '已結清');
  await page.locator('#btnSaleClose').click();
  noErrors(page);
});

test('退貨：選商品按「退貨」自己記一張單，庫存加回來、金額是負的；未結清的總額是出貨減掉退貨；一樣改狀態、改回、作廢', async () => {
  const page = await h.open(PHONE, [Object.assign({}, TOTE, { vendorPrices: { v1: 200 } }), COASTER], scale);
  await seedShipment(page, SHIPPED);
  await setMode(page, 'wholesale');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  await scan(page, TOTE.barcode);
  await scan(page, TOTE.barcode);
  await page.locator(BACK).click();
  await waitText(page, '#confirmTitle', '「阿明商行」退貨？');
  const today = await page.locator('#wsShipDay').inputValue();
  await waitText(page, '#confirmMessage', '退貨日 ' + today + ' 2 件，合計 $400');
  await waitText(page, '#btnConfirmOk', '確定退貨');
  await shot(page, '退貨');
  await page.locator('#btnConfirmOk').click();
  await lastToast(page, '「阿明商行」已退貨，$400 未結清');
  const back = (await dbSales(page)).find((s) => s.total < 0);
  assert.deepEqual([back.total, back.qty, back.items[0].qty, back.wholesale.shipDay], [-400, -2, -2, today]);
  const stock = async () => (await dbProducts(page)).find((p) => p.id === 'a').stock;
  assert.equal(await stock(), 4, '出貨 3 個、退回 2 個');
  await waitText(page, '#todayTotal', '$0');             // 「今日」只算零售

  await showCompanies(page);
  await waitText(page, '#wsOwed', '$380');
  await waitText(page, '#wsOwedCount', '2 筆');
  await waitText(page, '#wsOwedParts', '出貨 $780，退貨 −$400');
  assert.deepEqual([await rowsOf(page, '.row-price'), await rowsOf(page, '.row-ship')], [['−$400', '$780'], ['退貨 ' + today, '出貨 2026-12-25']]);
  await shot(page, '紀錄');
  // 照出貨、退貨時選的日期篩選，未結清的總額跟著變。
  const only = async (kind, rows, owed) => {
    await page.locator('#wsDates [data-date="' + kind + '"]').click();
    await waitText(page, '#wsOwed', owed);
    assert.deepEqual(await rowsOf(page, '.row-ship'), rows);
  };
  await waitHidden(page, '#wsDates .date-cal');
  await waitHidden(page, '#wsDates .date-line');         // 「全部」沒有前後
  await only('today', ['退貨 ' + today], '−$400');
  await page.locator('#wsDates [data-date="custom"]').click();
  await waitVisible(page, '#wsDates .date-cal');
  assert.equal(await page.locator('#wsDates [data-month="1"]').isDisabled(), false, '出貨日可以選以後的');
  await pickDays(page, '#wsDates', '2026-12-20', '2026-12-25');
  await waitText(page, '#wsOwed', '$780');
  assert.deepEqual(await rowsOf(page, '.row-ship'), ['出貨 2026-12-25']);
  await shot(page, '篩選日期');
  await pickDays(page, '#wsDates', '2026-12-20', '2026-12-24');
  await waitText(page, '#wsEmpty', '沒有符合的紀錄。');
  await only('all', ['退貨 ' + today, '出貨 2026-12-25'], '$380');
  await waitHidden(page, '#wsDates .date-cal');
  await stageAt(page).selectOption('paid');
  await lastToast(page, '「阿明商行」退貨 $400 已結清');
  await waitText(page, '#wsOwed', '$780');
  await waitHidden(page, '#wsOwedParts');
  assert.deepEqual([await stageNow(page, 0), await stageNow(page, 1)], ['已結清', '待請款']);
  assert.deepEqual(await stageAt(page).locator('option').allTextContents(), ['未結清', '已結清'], '退貨沒有請款中');
  await stageAt(page).selectOption('todo');              // 改回來先問一次
  await waitText(page, '#confirmTitle', '改回「未結清」？');
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  await waitCount(page, PAID_ROW, 1);                    // 取消的話選單回到原本的
  await stageAt(page).selectOption('todo');
  await page.locator('#btnConfirmOk').click();
  await waitText(page, '#wsOwed', '$380');
  assert.equal(await stageNow(page), '未結清');

  await setMode(page, 'retail');                         // 零售的紀錄沒有批發的單，也沒有公司
  await tab(page, 'sales');
  await waitText(page, '#salesEmpty', '這一天沒有零售交易。');
  await waitText(page, '#sumTotal', '$0');
  await waitCount(page, '#salesList .row', 0);
  await waitHidden(page, '#salesWsPane');
  await shot(page, '每日交易');
  await showCompanies(page);
  await page.locator('#wsList .row-main').first().click();
  await waitText(page, '#saleTitleText', '退貨明細');
  await waitText(page, '#saleShip', '退貨日 ' + today);
  assert.deepEqual(await page.locator('#saleStage button').allTextContents(), ['未結清', '已結清']);
  await waitText(page, '#saleItems li', '帆布提袋$200 × −2−$400');
  await waitText(page, '#saleTotal', '−$400');
  await shot(page, '退貨明細');
  await page.locator('#btnSaleVoid').click();
  await waitText(page, '#confirmMessage', '這家公司的帳會拿掉這筆退貨 $400，有管庫存的商品會把數量扣掉。 作廢之後不能復原。');
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgSale');
  await waitText(page, '#wsOwed', '$780');
  assert.equal(await stock(), 2);
  await waitCount(page, '#wsList .ws-stage', 1);         // 作廢的不能改
  await page.locator('#wsList .row-main').first().click();       // 作廢的只能看
  await waitVisible(page, '#dlgSale');
  await waitHidden(page, '#saleStage');
  noErrors(page);
});

test('按「出貨」「退貨」的時候就選狀態：記下來就是那個狀態；下一張又從未結清開始', async () => {
  const page = await h.open(PHONE, [TOTE]);
  await addCompany(page, '阿明商行');
  await setMode(page, 'wholesale');
  for (const stage of ['已結清', '未結清', '']) {
    await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
    await scan(page, TOTE.barcode);
    await submit(page, BACK, stage);
    await lastToast(page, '「阿明商行」已退貨，$350 ' + (stage || '未結清'));
  }
  assert.deepEqual((await dbSales(page)).map((s) => s.settle.paidAt !== null), [true, false, false]);
  await page.locator('#btnPick').click();
  await page.locator('#btnPickerDone').click();
  await scan(page, TOTE.barcode);
  await page.locator('#btnClear').click();               // 別的確認視窗沒有那些選項
  await waitVisible(page, '#dlgConfirm');
  await waitHidden(page, '#confirmChoice');
  noErrors(page);
});

test('1.8.0 收款視窗記下來的單（單裡退貨、只收一部分）：金額、經過照樣看得到，按「已結清」收完剩下的', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER], scale);
  const at = new Date('2026-12-26T10:00:00+08:00').getTime();
  await seedShipment(page, SHIPPED, { paidAt: null, at: at + 9e9, log: [{ at, paid: 100, back: [{ n: 0, q: 2 }] }] });
  await waitText(page, '#wsOwed', '$280');
  await waitText(page, '#wsList .row-figures', '$380退貨 $400還差 $280');
  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  assert.deepEqual(await page.locator('#saleSums b').allTextContents(), ['$780', '−$400', '$380', '$100']);
  await waitText(page, '#saleState', '待請款，還差 $280');
  await waitText(page, '#saleItems li:nth-child(1)', '帆布提袋$200 × 3退 2$200');
  await waitText(page, '#saleLog li', '2026-12-26 10:00 退貨 2 件 $400，收 $100');
  await waitHidden(page, '#saleTotal');                  // 合計就是上面的出貨，不寫兩次
  await shot(page, '舊的明細');
  await page.locator('#saleStage [data-stage="paid"]').click();
  await waitText(page, '#saleStage [aria-pressed="true"]', '已結清');
  assert.deepEqual(await page.locator('#saleSums b').allTextContents(), ['$780', '−$400', '$380', '$380']);
  await page.locator('#btnSaleClose').click();
  await waitText(page, '#wsOwed', '$0');
  await waitText(page, '#wsList .row-figures', '$380退貨 $400');
  noErrors(page);
});

test('清單、明細開著的時候別台改了這張單：已經結清的不會被改掉；被作廢的會說明，不會存進去', async () => {
  const page = await h.open(PHONE, [TOTE, COASTER]);
  await seedShipment(page, SHIPPED);
  const elsewhere = (what) => page.evaluate(async (name) => {
    const store = await (await import('./js/store.js')).openStore();
    const sale = (await store.getAllSales())[0];
    if (name === 'void') await store.voidSale(sale.id, Date.now());
    else await store.settleSale(sale.id, 'paid', 1000);
  }, what);
  await elsewhere('settle');
  await stageAt(page).selectOption('asking');
  await lastToast(page, '沒有存成：這筆已經在別的地方結清了');
  await waitCount(page, PAID_ROW, 1);                    // 清單換成最新的
  assert.equal((await dbSales(page))[0].settle.paidAt, 1000, '時間還是別台結清的那個時間');
  await page.locator('#wsList .row-main').click();
  await waitVisible(page, '#dlgSale');
  await elsewhere('void');
  await page.locator('#saleStage [data-stage="todo"]').click();
  await page.locator('#btnConfirmOk').click();
  await lastToast(page, '沒有存成：這筆已經作廢');
  assert.equal((await dbSales(page))[0].settle.paidAt, 1000);
  await page.locator('#btnSaleClose').click();
  await waitCount(page, '#wsList .ws-stage', 0);          // 清單跟著換成最新的
  noErrors(page);
});

test('窄手機、金額很大：合計和「退貨」「出貨」都放得下，兩顆不會碰在一起', async () => {
  const page = await h.open({ width: 360, height: 640 }, [Object.assign({}, TOTE, { price: 9999999 })], scale);
  await addCompany(page, '阿明商行');
  await setMode(page, 'wholesale');
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  for (let n = 0; n < 3; n++) await scan(page, TOTE.barcode);
  await waitText(page, '#wsTotal', '$29,999,997');
  await shot(page, '收銀-窄');
  const box = await page.evaluate(() => {
    const at = (id) => document.getElementById(id).getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('wsTotal'));
    return { sum: range.getBoundingClientRect().right, back: [at('btnReturn').left, at('btnReturn').right, at('btnReturn').height], ship: [at('btnShip').left, at('btnShip').right], wide: document.documentElement.scrollWidth };
  });
  assert.ok(box.sum <= box.back[0] && box.back[1] + 6 <= box.ship[0] && box.ship[1] <= 360 && box.wide <= 360 && box.back[2] >= 48, JSON.stringify(box));
  noErrors(page);
});

test('切到批發：商品頁的優惠貼紙、修改商品的優惠欄、更多的優惠都不顯示；存檔不會弄掉商品原本的優惠；切回零售就回來', async () => {
  const page = await h.open(PHONE, [marked(TOTE, 'p1')], scale);
  await seedPromos(page, [B2G1], 'p1');
  await page.reload();
  await ready(page);
  const shown = async () => {
    const seen = [];
    await tab(page, 'checkout');
    for (const id of ['#btnPromo', '#cartPromo']) seen.push(await page.locator(id).isVisible());
    await tab(page, 'more');
    for (const id of ['#promoSheet', '#promoHelp']) seen.push(await page.locator(id).isVisible());
    await tab(page, 'products');
    seen.push(await page.locator('#prodList .row-promo').isVisible());
    await openProduct(page, 'a');
    seen.push(await page.locator('#pfPromoField').isVisible());
    await saveProduct(page);
    return seen;
  };
  assert.deepEqual(await shown(), [true, true, true, true, true, true]);
  await setMode(page, 'wholesale');
  assert.deepEqual(await shown(), [false, false, false, false, false, false]);
  assert.equal((await dbProducts(page))[0].promoId, 'p1');
  await page.reload();                                   // 重開還是批發，一樣藏著
  await ready(page);
  assert.deepEqual(await shown(), [false, false, false, false, false, false]);
  await setMode(page, 'retail');
  assert.deepEqual(await shown(), [true, true, true, true, true, true]);
  noErrors(page);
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
  await waitText(page, '#wsTotal', '$1,050');
  for (const id of ['a', 'b']) {
    await openProduct(page, id);
    await setOwn(page, '阿明商行', '200');
    await saveProduct(page);
  }
  await tab(page, 'checkout');
  await waitText(page, '#wsTotal', '$900');
  noErrors(page);
});

test('收銀清單和選商品：有專案價的劃掉牌價；沒有的只有一個價錢；改過單價的劃掉原本的；零售不劃', async () => {
  const LONG_NAME = Object.assign({}, POUCH, { name: '手工刺繡大容量束口收納袋' });
  const page = await h.open({ width: 360, height: 800 }, [TOTE, LONG_NAME, COASTER], scale);
  await addCompany(page, '阿明商行');
  for (const [id, price] of [['a', '200'], ['b', '640']]) {
    await openProduct(page, id);
    await setOwn(page, '阿明商行', price);
    await saveProduct(page);
  }
  await tab(page, 'checkout');
  await scan(page, TOTE.barcode);
  await waitCount(page, '#cartLines .price-old, #pickerList .price-old', 0);
  await setMode(page, 'wholesale');
  await waitCount(page, '#cartLines .price-old, #pickerList .price-old', 0);                // 還沒選公司
  await page.locator('#wsVendor').selectOption({ label: '阿明商行' });
  const priceIn = (id) => '#cartLines .line[data-key="p:' + id + '"] .line-price';
  await waitText(page, priceIn('a'), '$350$200');

  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  const tile = (id) => '#pickerList .tile[data-id="' + id + '"]';
  await waitText(page, tile('b') + ' .tile-foot', '$880$640');
  await waitText(page, tile('c') + ' .tile-foot', '$150剩 12');
  await page.locator(tile('c')).click();
  assert.match(await page.locator(tile('c')).getAttribute('aria-label'), /木質杯墊，\$150，已選 1 件/);
  assert.match(await page.locator(tile('a')).getAttribute('aria-label'), /帆布提袋，專案價 \$200，已選 1 件/);
  await shot(page, '標示-選商品');
  await page.locator('#btnPickerDone').click();
  await scan(page, POUCH.barcode);
  await waitText(page, priceIn('c'), '$150');
  await page.locator('#cartLines .line[data-key="p:b"] .line-price').click();
  await waitVisible(page, '#dlgPad');
  await page.locator('#padKeys [data-pad="clear"]').click();
  await tapPad(page, '#padKeys', '600');
  await page.locator('#btnPadOk').click();
  await waitText(page, priceIn('b'), '$640$600');
  await waitCount(page, '#cartLines .deal', 1);          // 改過的不是專案價，不用藍色
  await shot(page, '標示-收銀');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360));
  await setMode(page, 'retail');
  await waitCount(page, '#cartLines .price-old, #pickerList .price-old', 0);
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
  await waitText(page, '#wsTotal', '$210');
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
  await submit(page, SHIP);
  await waitText(page, '#wsTotal', '$0');
  assert.equal((await dbSales(page))[0].wholesale.shipDay, '2027-01-02');
  noErrors(page);
});
