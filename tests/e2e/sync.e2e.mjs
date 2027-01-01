// 多台共用：兩個獨立的瀏覽器環境當兩台裝置，送往 Google 的連線都交給假雲端。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER, B2G1, marked, ready, seedSales, seedPromos,
  scan, dbSales, dbProducts, textOf, waitText, waitCount, waitVisible, waitHidden, toastTexts, noErrors
} from './helpers.mjs';
import { createCloud } from '../mock-cloud.mjs';
import { formatLinkCode, endpointOf, guessDeviceName } from '../../js/sync-core.js';

// 測試用的假部署編號與假鑰匙。
const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const DAY = 24 * 60 * 60 * 1000;

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

// 平常的測試：雲端一申請就當作擁有人已經打勾（測的是連結之後的事）。要測等待核准的，用 manualCloud()。
const newCloud = () => createCloud({ key: KEY, now: () => Date.now(), approve: 'auto' });
const manualCloud = (picks) => createCloud({ key: KEY, now: () => Date.now(), picks: picks });
const oldCloud = () => createCloud({ key: KEY, now: () => Date.now(), legacy: true });
const today = () => { const d = new Date(); return '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); };

async function openTab(page, name) {
  await page.locator('#tabs [data-tab="' + name + '"]').click();
  await waitVisible(page, '#view-' + name);
}

// 頁首的同步標示出現指定的字。
async function waitChip(page, text) {
  try {
    await page.waitForFunction(function (want) {
      const chip = document.querySelector('#syncChip');
      return !!chip && !chip.hidden && document.querySelector('#syncChipText').textContent === want;
    }, text, { timeout: 8000 });
  } catch (e) {
    const actual = await page.evaluate(() => {
      const chip = document.querySelector('#syncChip');
      return chip ? (chip.hidden ? '（沒顯示）' : document.querySelector('#syncChipText').textContent) : '（沒有這個元素）';
    });
    assert.fail('同步標示應為「' + text + '」，實際為「' + actual + '」');
  }
}

async function waitToast(page, part) {
  try {
    await page.waitForFunction((p) => Array.from(document.querySelectorAll('#toasts .toast')).some(t => t.textContent.indexOf(p) >= 0), part, { timeout: 8000 });
  } catch (e) {
    assert.fail('等不到提示「' + part + '」，實際：' + JSON.stringify(await toastTexts(page)));
  }
}

// 連結視窗開著、停在「申請連結」那一步：先替這台取名（一定要取，沒取不能申請），再按下去送出申請。
async function apply(page, name) {
  await waitVisible(page, '#dlgSyncLink');
  await page.waitForFunction(() => document.querySelector('#btnSyncLinkGo').textContent === '申請連結', null, { timeout: 8000 });
  if (name !== undefined || (await page.locator('#syncName').inputValue()) === '') await page.locator('#syncName').fill(name === undefined ? '測試機' : name);
  await page.waitForFunction(() => !document.querySelector('#btnSyncLinkGo').disabled, null, { timeout: 8000 });
  await page.locator('#btnSyncLinkGo').click();
}

// 已核准、這台和雲端都有資料：選做法再按「連結」。
async function chooseMode(page, mode) {
  await waitVisible(page, '#syncModeBox');
  await page.locator('#syncMode [data-mode="' + mode + '"]').click();
  await page.locator('#btnSyncLinkGo').click();
}

// 在「更多 → 多台共用」貼上連結碼並連結（雲端自動核准）。mode：這台和雲端都有資料時要選的做法。
async function linkByPaste(page, mode) {
  await openTab(page, 'more');
  await page.locator('#syncCode').fill(CODE);
  await page.locator('#btnSyncLink').click();
  await apply(page);
  if (mode) await chooseMode(page, mode);
  await waitHidden(page, '#dlgSyncLink');
  await waitChip(page, '已同步');
}

// 按「立即同步」並等它做完。
async function syncNow(page) {
  await openTab(page, 'more');
  // 先清掉畫面上舊的提示，才不會把上一次的「同步完成」當成這一次的。
  await page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).forEach(t => t.remove()));
  await page.locator('#btnSyncNow').click();
  await waitToast(page, '同步完成');
}

async function pay(page) {
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  const no = await textOf(page, '#payDoneNo');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
  return no;
}

async function sell(page, product) {
  await openTab(page, 'checkout');
  await scan(page, product.barcode);
  await waitCount(page, '#cartLines .line', 1);
  return pay(page);
}

// 兩台都連結好：A 原本有商品，B 是空的。
async function pair(productsOfA) {
  const cloud = newCloud();
  const a = await h.open(PHONE, productsOfA || [TOTE, POUCH], { cloud });
  await linkByPaste(a);
  const b = await h.open(PHONE, [], { cloud });
  await linkByPaste(b);
  return { cloud, a, b };
}

// 斷線與恢復。被攔下來交給假雲端的連線不受瀏覽器的離線模擬影響，所以兩邊都要設：
// 瀏覽器那邊讓 navigator.onLine 變成 false 並發出 offline／online 事件，假雲端那邊讓連線真的失敗。
async function goOffline(page, cloud) {
  cloud.offline = true;
  await page.context().setOffline(true);
}

async function goOnline(page, cloud) {
  cloud.offline = false;
  await page.context().setOffline(false);
}

const stockOf = async (page, id) => (await dbProducts(page)).find(p => p.id === id).stock;

// ---------- 沒連結 ----------

test('沒連結：沒有同步標示；「更多」有「多台共用」和貼連結碼的欄位；完全不連外', async () => {
  const cloud = newCloud();
  const page = await h.open(PHONE, [TOTE], { cloud });
  assert.equal(await page.locator('#syncChip').isVisible(), false);
  await sell(page, TOTE);
  await openTab(page, 'more');
  await waitVisible(page, '#syncSheet');
  assert.equal(await page.locator('#syncOff').isVisible(), true);
  assert.equal(await page.locator('#syncOn').isVisible(), false);
  assert.equal(await page.locator('#syncCode').isVisible(), true);
  await page.waitForTimeout(2600);   // 超過「有變動後 2 秒同步」的時間
  assert.deepEqual(cloud.requests, []);
  assert.equal((await dbSales(page))[0].no, today() + '-0001');
  noErrors(page);
});

test('貼錯的連結碼：顯示錯誤，不開確認視窗，也不連外', async () => {
  const cloud = newCloud();
  const page = await h.open(PHONE, [], { cloud });
  await openTab(page, 'more');
  await page.locator('#btnSyncLink').click();
  await waitText(page, '#syncCodeError', '請貼上連結碼。');
  await page.locator('#syncCode').fill('這不是連結碼');
  await page.locator('#syncCode').press('Enter');
  await waitText(page, '#syncCodeError', '連結碼不對。請整段複製貼上，開頭是 POS1.');
  assert.equal(await page.locator('#dlgSyncLink').isVisible(), false);
  assert.deepEqual(cloud.requests, []);
  // 重新打字，錯誤訊息就收起來
  await page.locator('#syncCode').fill('POS1.');
  assert.equal(await page.locator('#syncCodeError').isVisible(), false);
});

test('貼了連結碼但取消：離開「更多」分頁後，欄位裡的連結碼會清掉', async () => {
  const cloud = newCloud();
  const page = await h.open(PHONE, [], { cloud });
  await openTab(page, 'more');
  await page.locator('#syncCode').fill(CODE);
  await page.locator('#syncCode').press('Enter');
  await waitVisible(page, '#dlgSyncLink');
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('申請之後') >= 0);
  await page.locator('#btnSyncLinkCancel').click();
  await waitHidden(page, '#dlgSyncLink');
  assert.equal(await page.locator('#syncCode').inputValue(), CODE, '取消後還留著，方便再按一次');
  await openTab(page, 'checkout');
  await openTab(page, 'more');
  assert.equal(await page.locator('#syncCode').inputValue(), '');
  assert.equal(await page.locator('#syncChip').isVisible(), false);
});

test('連結碼格式對、內容不對：申請時說明原因，這台維持沒連結，雲端一列都不加', async () => {
  const cloud = newCloud();
  const page = await h.open(PHONE, [], { cloud });
  await openTab(page, 'more');
  await page.locator('#syncCode').fill(formatLinkCode({ dep: DEP, key: 'wrongwrongwrongwrong' }));
  await page.locator('#btnSyncLink').click();
  await apply(page);
  await page.waitForFunction(() => document.querySelector('#syncLinkProgress').textContent.indexOf('連結碼不對，或已經換過') === 0, null, { timeout: 8000 });
  assert.match(await textOf(page, '#syncLinkProgress'), /POS 共用 → 顯示連結碼/);
  assert.equal(await page.locator('#syncWaitBox').isVisible(), false);
  await page.locator('#btnSyncLinkCancel').click();
  await waitHidden(page, '#dlgSyncLink');
  assert.equal(await page.locator('#syncChip').isVisible(), false);
  assert.equal(await page.locator('#syncOff').isVisible(), true);
  assert.equal(await page.evaluate(() => { const v = JSON.parse(localStorage.getItem('pos-sync') || 'null'); return !!(v && (v.key || v.invite || v.wait)); }), false);
  assert.equal(cloud.devices.length, 0);
});

// ---------- 連結 ----------

test('第一台貼連結碼連結：說明會上傳什麼；連結後標示「已同步」、代號 A，資料傳到雲端', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await openTab(a, 'more');
  await a.locator('#syncCode').fill('  ' + CODE + '  ');
  await a.locator('#btnSyncLink').click();
  await waitVisible(a, '#dlgSyncLink');
  // 視窗先顯示一句一般的說明，數完這台的交易之後才換成有數字的那一句：等的是後面那一句。
  await a.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('核准後') >= 0);
  assert.match(await textOf(a, '#syncLinkInfo'), /商品 2 項、交易 0 筆/);
  assert.equal(await a.locator('#syncMode').isVisible(), false);
  await a.locator('#syncName').fill('第一台');
  await a.locator('#btnSyncLinkGo').click();
  await waitHidden(a, '#dlgSyncLink');
  await waitChip(a, '已同步');
  await waitToast(a, '已連結，這台是 A');
  assert.equal(await a.locator('#syncOff').isVisible(), false);
  assert.equal(await a.locator('#syncOn').isVisible(), true);
  await waitText(a, '#syncDevice', 'A');
  await waitText(a, '#syncPending', '0 筆');
  assert.equal(cloud.rows.length, 4);   // 2 商品＋2 庫存
  // 只連到使用者自己的小程式，用 POST、不觸發預檢的 Content-Type
  assert.ok(cloud.requests.length > 0);
  for (const r of cloud.requests) {
    assert.equal(r.url, endpointOf(DEP));
    assert.equal(r.method, 'POST');
    assert.match(r.type, /^text\/plain/);
  }
  // 重新整理後仍然是已連結
  await a.reload();
  await ready(a);
  await waitChip(a, '已同步');
  noErrors(a);
});

test('第二台用 #link= 網址開啟：自動跳出確認視窗、網址列不留鑰匙；連結後看到第一台的商品', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await linkByPaste(a);

  const b = await h.open(PHONE, [], { cloud, url: h.url + '#link=' + CODE });
  await waitVisible(b, '#dlgSyncLink');
  assert.equal(await b.evaluate(() => location.hash), '');
  assert.equal(b.url().indexOf(KEY), -1);
  await b.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('申請之後') >= 0);
  assert.equal(await b.locator('#syncMode').isVisible(), false);
  await b.locator('#syncName').fill('第二台');
  await b.locator('#btnSyncLinkGo').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  await openTab(b, 'more');
  await waitText(b, '#syncDevice', 'B');
  await openTab(b, 'products');
  await waitCount(b, '#prodList .row', 2);
  assert.equal(await stockOf(b, 'a'), 5);
  assert.equal(await stockOf(b, 'b'), null);
  assert.equal(cloud.rows.length, 4, '第二台不會把剛下載的資料再傳一次');
  noErrors(b);
});

test('App 已經開著時再開連結網址：一樣跳出確認視窗；已經連結的裝置只會提示，不會重複連結', async () => {
  const cloud = newCloud();
  const page = await h.open(PHONE, [TOTE], { cloud });
  await page.evaluate((code) => { location.hash = '#link=' + code; }, CODE);
  await waitVisible(page, '#dlgSyncLink');
  assert.equal(await page.evaluate(() => location.hash), '');
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('申請之後') >= 0);
  await page.locator('#syncName').fill('測試機');
  await page.locator('#btnSyncLinkGo').click();
  await waitHidden(page, '#dlgSyncLink');
  await waitChip(page, '已同步');

  // 同一個連結碼再開一次
  await page.evaluate((code) => { location.hash = '#link=' + code; }, CODE);
  await waitToast(page, '這台已經連結了');
  assert.equal(await page.evaluate(() => location.hash), '');
  assert.equal(await page.locator('#dlgSyncLink').isVisible(), false);
  // 另一份資料的連結碼
  const other = formatLinkCode({ dep: DEP.replace('AKfycb', 'AKfycZ'), key: KEY });
  await page.evaluate((code) => { location.hash = '#link=' + code; }, other);
  await waitToast(page, '這台已經連結到另一份資料');
  assert.equal(await page.locator('#dlgSyncLink').isVisible(), false);
  assert.equal(cloud.devices.length, 1);
});

test('連結到一半斷線：這台算已連結，提示資料還沒同步完；網路恢復後自動補齊', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await linkByPaste(a);

  const b = await h.open(PHONE, [], { cloud });
  await openTab(b, 'more');
  await b.locator('#syncCode').fill(CODE);
  await b.locator('#btnSyncLink').click();
  await waitVisible(b, '#dlgSyncLink');
  await b.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('申請之後') >= 0);
  // 登記裝置成功，開始下載時連線斷掉
  const realHandle = cloud.handle;
  cloud.handle = (req) => { if (req && req.op === 'sync') throw new Error('斷線'); return realHandle(req); };
  await b.locator('#syncName').fill('第二台');
  await b.locator('#btnSyncLinkGo').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitToast(b, '資料還沒同步完');
  await waitChip(b, '離線');
  assert.equal(await b.locator('#syncOn').isVisible(), true);
  await waitText(b, '#syncDevice', 'B');
  assert.deepEqual(await dbProducts(b), []);
  // 恢復
  cloud.handle = realHandle;
  await b.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitChip(b, '已同步');
  await openTab(b, 'products');
  await waitCount(b, '#prodList .row', 2);
});

test('這台和雲端都有資料：要先選「合併」或「取代」才能連結；合併後兩邊的都留', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);

  const b = await h.open(PHONE, [COASTER], { cloud });
  await openTab(b, 'more');
  await b.locator('#syncCode').fill(CODE);
  await b.locator('#btnSyncLink').click();
  await apply(b);
  await b.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('這台也有') >= 0);
  assert.match(await textOf(b, '#syncLinkInfo'), /商品 1 項、交易 0 筆/);
  await waitCount(b, '#syncMode [data-mode]', 2);
  assert.equal(await b.locator('#syncMode').isVisible(), true);
  assert.equal(await b.locator('#btnSyncLinkGo').isDisabled(), true);
  await b.locator('#syncMode [data-mode="merge"]').click();
  assert.equal(await b.locator('#syncMode [data-mode="merge"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await b.locator('#btnSyncLinkGo').isDisabled(), false);
  await b.locator('#btnSyncLinkGo').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  assert.deepEqual((await dbProducts(b)).map(p => p.id).sort(), ['a', 'c']);
  await syncNow(a);
  assert.deepEqual((await dbProducts(a)).map(p => p.id).sort(), ['a', 'c']);
});

test('選「用雲端的取代這台」：先下載一份備份檔，連結後這台只剩雲端的資料', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);

  const b = await h.open(PHONE, [COASTER], { cloud });
  await seedSales(b, [{ items: [[COASTER, 1]], time: Date.now() - 60000 }]);
  await openTab(b, 'more');
  await b.locator('#syncCode').fill(CODE);
  await b.locator('#btnSyncLink').click();
  await apply(b);
  await waitVisible(b, '#syncModeBox');
  await waitCount(b, '#syncMode [data-mode]', 2);
  await b.locator('#syncMode [data-mode="replace"]').click();
  // 會刪掉這台的資料，所以再確認一次；按取消就什麼都不做
  await b.locator('#btnSyncLinkGo').click();
  await waitVisible(b, '#dlgConfirm');
  await waitText(b, '#confirmTitle', '用雲端的資料取代這台？');
  assert.match(await textOf(b, '#confirmMessage'), /商品 1 項、交易 1 筆.*會刪除.*先下載一份備份檔/);
  await b.locator('#btnConfirmCancel').click();
  await waitHidden(b, '#dlgConfirm');
  assert.equal(await b.locator('#dlgSyncLink').isVisible(), true);
  assert.deepEqual((await dbProducts(b)).map(p => p.id), ['c']);
  // 擁有人已經核准，但這台還沒按完成：不算已連結。
  await waitChip(b, '已核准');
  assert.equal(await b.evaluate(() => { const v = JSON.parse(localStorage.getItem('pos-sync')); return !!(v && v.code); }), false);

  await b.locator('#btnSyncLinkGo').click();
  await waitVisible(b, '#dlgConfirm');
  const [file] = await Promise.all([
    b.waitForEvent('download'),
    b.locator('#btnConfirmOk').click()
  ]);
  assert.match(file.suggestedFilename(), /^POS備份_\d{8}-\d{4}\.json$/);
  const backup = JSON.parse((await readFile(await file.path())).toString('utf8'));
  assert.deepEqual(backup.products.map(p => p.id), ['c']);
  assert.equal(backup.sales.length, 1);
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  assert.deepEqual((await dbProducts(b)).map(p => p.id), ['a']);
  assert.deepEqual(await dbSales(b), []);
  await openTab(b, 'checkout');
  await waitText(b, '#todayTotal', '$0');
});

test('收銀頁刷到連結碼（QR 碼的網址）：開啟連結確認，不會當成沒建檔的條碼', async () => {
  const cloud = newCloud();
  const page = await h.open(PHONE, [TOTE], { cloud });
  await scan(page, 'https://jadequarry.github.io/pos/#link=' + CODE);
  await waitVisible(page, '#dlgSyncLink');
  assert.equal(await page.locator('#dlgProduct').isVisible(), false);
  assert.equal(await page.locator('#scanBox').inputValue(), '');
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('申請之後') >= 0);
  await page.locator('#btnSyncLinkCancel').click();
  await waitHidden(page, '#dlgSyncLink');
  // 在條碼框用貼的也一樣
  await page.locator('#scanBox').fill(CODE);
  await page.locator('#scanBox').press('Enter');
  await waitVisible(page, '#dlgSyncLink');
  assert.equal(await page.locator('#dlgProduct').isVisible(), false);
  assert.equal(await page.locator('#scanBox').inputValue(), '');
});

// ---------- 平常的同步 ----------

test('一台結帳，另一台同步後紀錄頁有這筆、庫存一致；單號帶各自的裝置代號', async () => {
  const { a, b } = await pair();
  const noA = await sell(a, TOTE);
  assert.equal(noA, today() + '-A0001');
  await waitChip(a, '待上傳 1');
  await waitChip(a, '已同步');
  await syncNow(b);
  await openTab(b, 'sales');
  await waitCount(b, '#salesList .row', 1);
  assert.match(await textOf(b, '#salesList .row'), new RegExp(today() + '-A0001'));
  assert.equal(await stockOf(b, 'a'), 4);
  await waitText(b, '#todayTotal', '$350');

  const noB = await sell(b, TOTE);
  assert.equal(noB, today() + '-B0001');
  await waitChip(b, '已同步');
  await syncNow(a);
  assert.equal(await stockOf(a, 'a'), 3);
  assert.equal((await dbSales(a)).length, 2);
  await openTab(a, 'checkout');
  await waitText(a, '#todayTotal', '$700');
  noErrors(a);
  noErrors(b);
});

test('有人在用的那台：不用按「立即同步」，約 15 秒就看到別台剛結的帳', async () => {
  const { a, b } = await pair();
  await openTab(b, 'sales');      // 點了畫面＝有人在用
  await sell(a, TOTE);
  const began = Date.now();
  while ((await dbSales(b)).length === 0) {
    assert.ok(Date.now() - began < 25000, '25 秒內沒有自動看到');
    await b.waitForTimeout(500);
  }
  assert.ok(await b.evaluate(() => JSON.parse(localStorage.getItem('pos-sync-pace')).n) >= 1);
  noErrors(a);
  noErrors(b);
});

test('一台開啟優惠，另一台同步後收銀頁套用同一個優惠', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [marked(TOTE, 'p1'), POUCH], { cloud });
  await seedPromos(a, [B2G1], null);
  await linkByPaste(a);
  const b = await h.open(PHONE, [], { cloud });
  await linkByPaste(b);
  await openTab(b, 'checkout');
  assert.equal(await b.locator('#cartPromo').isVisible(), false);

  await openTab(a, 'more');
  await a.locator('#promoList .promo-row .promo-on').check();
  await waitChip(a, '已同步');
  await syncNow(a);

  await syncNow(b);
  await openTab(b, 'checkout');
  await waitVisible(b, '#cartPromo');
  await waitText(b, '#cartPromoName', '買二送一');
  await scan(b, TOTE.barcode);
  await scan(b, TOTE.barcode);
  await scan(b, TOTE.barcode);
  await waitText(b, '#cartPromoOff', '\u2212$350');
});

test('一台新增的公司，另一台同步後就有；正在打它的專案價時，別台開關優惠、再加一家公司傳過來，都不會打斷', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await seedPromos(a, [B2G1], null);
  await linkByPaste(a);
  const b = await h.open(PHONE, [], { cloud });
  await linkByPaste(b);
  const addCompany = async (name) => {
    await openTab(a, 'more');
    await a.locator('#btnVendors').click();
    await a.locator('#btnVendorAdd').click();
    await a.locator('#vdName').fill(name);
    await a.locator('#vdSave').click();
    await waitHidden(a, '#dlgVendor');
    await a.locator('#btnVendorsClose').click();
    await syncNow(a);
  };
  await addCompany('阿明商行');
  await syncNow(b);

  await openTab(b, 'products');
  await b.locator('#prodList .row[data-id="a"] .row-main').click();
  await b.locator('#pfVendor').selectOption({ label: '阿明商行' });
  await b.locator('#pfVendorPrice').click();
  await b.keyboard.type('2');
  await a.locator('#promoList .promo-row .promo-on').check();
  await syncNow(a);
  await b.evaluate(() => window.dispatchEvent(new Event('online')));
  await b.waitForFunction(async () => (await (await (await import('./js/store.js')).openStore()).getActivePromoId()) === 'p1', null, { timeout: 8000 });
  await waitChip(b, '已同步');
  await b.keyboard.type('0');
  await addCompany('大同行');
  await b.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitCount(b, '#pfVendor option', 4);      // 選公司、兩家、新增公司
  await b.keyboard.type('0');
  await b.locator('#pfSave').click();
  await waitHidden(b, '#dlgProduct');
  assert.deepEqual(Object.values((await dbProducts(b))[0].vendorPrices), [200]);
  noErrors(a);
  noErrors(b);
});

test('「上次同步」寫出時間和多久前，停在那一頁時會自己往上數', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);
  await waitHidden(a, '#syncStatus');   // 正常時最下面不再寫一次「已同步」
  await goOffline(a, cloud);   // 不再同步，數字才不會歸零
  await waitVisible(a, '#syncStatus');
  const ago = () => textOf(a, '#syncLastAgo');
  assert.match(await textOf(a, '#syncLast'), /^\d\d:\d\d$/);
  assert.match(await ago(), /^(剛剛|\d+ 秒前)$/);
  const secs = (t) => parseInt(t, 10) || 0;
  const first = secs(await ago());
  await a.waitForFunction((n) => (parseInt(document.querySelector('#syncLastAgo').textContent, 10) || 0) >= n + 2, first, { timeout: 8000 });
  noErrors(a);
});

test('斷線時照常結帳，標示「待上傳 1」；恢復連線後自動補傳，變回「已同步」（審查重點 3）', async () => {
  const { cloud, a, b } = await pair();
  await goOffline(a, cloud);
  const no = await sell(a, TOTE);
  assert.equal(no, today() + '-A0001');
  await waitChip(a, '待上傳 1');
  await a.waitForTimeout(2600);
  await waitChip(a, '待上傳 1');
  assert.equal(cloud.rows.length, 4);
  await a.locator('#syncChip').click();
  await waitToast(a, '沒有網路');

  // 等它自己重試失敗兩次（之後要再等 15 秒才會重試），這時恢復連線：應該馬上同步，不是等到下一次重試。
  const before = cloud.requests.length;
  const deadline = Date.now() + 15000;
  while (cloud.requests.length < before + 1 && Date.now() < deadline) await a.waitForTimeout(200);
  assert.ok(cloud.requests.length >= before + 1, '斷線期間應該會自己重試');
  await goOnline(a, cloud);
  await a.waitForFunction(() => document.querySelector('#syncChipText').textContent === '已同步', null, { timeout: 4000 });
  assert.equal(cloud.rows.length, 5);
  await syncNow(b);
  assert.equal(await stockOf(b, 'a'), 4);
});

test('小程式還是舊版：連結失效（鑰匙被重設）時標示「同步失敗」，點了說明要重新連結；資料還在', async () => {
  const cloud = oldCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await linkByPaste(a);
  // 舊版小程式的連結碼等於鑰匙：「連結新裝置」要照實警告。
  await a.locator('#btnSyncShare').click();
  await waitVisible(a, '#dlgSyncShare');
  await waitText(a, '#syncShareCode', CODE);
  assert.match(await textOf(a, '#syncShareNote'), /還是舊版[\s\S]*等於鑰匙[\s\S]*可以讀寫整份資料/);
  await a.locator('#btnSyncShareClose').click();
  await waitHidden(a, '#dlgSyncShare');
  cloud.setKey('anotherkeyANOTHERKEY0000');
  await sell(a, TOTE);
  await waitChip(a, '同步失敗');
  await a.locator('#syncChip').click();
  await waitToast(a, '連結已失效，請重新連結');
  await openTab(a, 'more');
  assert.match(await textOf(a, '#syncStatus'), /連結已失效，請重新連結/);
  await waitText(a, '#syncPending', '1 筆');
  assert.equal((await dbSales(a)).length, 1);
});

test('雲端（小程式）出錯：標示「同步失敗」，說明寫出原因記在試算表的「問題紀錄」分頁；資料還在，雲端恢復後自己補傳', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await linkByPaste(a);
  const real = cloud.handle;
  cloud.handle = () => ({ ok: false, error: 'server' });
  await sell(a, TOTE);
  await waitChip(a, '同步失敗');
  await a.locator('#syncChip').click();
  await waitToast(a, '原因記在那份 Google 試算表的「問題紀錄」分頁');
  await openTab(a, 'more');
  assert.match(await textOf(a, '#syncStatus'), /^雲端出錯了，等一下會再試。原因記在那份 Google 試算表的「問題紀錄」分頁，請擁有人打開試算表看。有 1 筆還沒上傳，資料留在這台，不會不見。/);
  assert.equal((await dbSales(a)).length, 1);
  // 雲端恢復：再同步一次就傳上去了。
  cloud.handle = real;
  await syncNow(a);
  await waitChip(a, '已同步');
  assert.equal(cloud.rows.filter((row) => row[3] === 'sale').length, 1);
  noErrors(a);
});

// ---------- 連結新裝置、解除連結 ----------

test('「連結新裝置」：顯示 QR 碼與連結碼，可以複製', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await a.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await linkByPaste(a);
  await a.locator('#btnSyncShare').click();
  await waitVisible(a, '#dlgSyncShare');
  await waitText(a, '#syncShareCode', CODE);
  assert.match(await textOf(a, '#syncShareNote'), /只能用來申請/);
  assert.equal((await textOf(a, '#syncShareNote')).indexOf('等於鑰匙'), -1);
  const qr = await a.evaluate(() => {
    const canvas = document.querySelector('#syncQr');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    let light = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) dark += 1;
      else if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200) light += 1;
    }
    return { width: canvas.width, height: canvas.height, dark: dark, light: light, total: data.length / 4, shown: canvas.getBoundingClientRect().width };
  });
  assert.equal(qr.width, qr.height);
  assert.ok(qr.dark > qr.total * 0.2 && qr.light > qr.total * 0.3, 'QR 碼應該有黑有白：' + JSON.stringify(qr));
  assert.equal(qr.dark + qr.light, qr.total, 'QR 碼只有黑白兩色（沒有模糊的邊）');
  assert.ok(qr.shown >= 180 && qr.shown <= 412 - 40, 'QR 碼在手機上的大小：' + qr.shown);
  await a.locator('#btnSyncCopy').click();
  await waitToast(a, '已複製');
  assert.equal(await a.evaluate(() => navigator.clipboard.readText()), CODE);
  await a.locator('#btnSyncShareClose').click();
  await waitHidden(a, '#dlgSyncShare');
  // 視窗關掉之後，連結碼與 QR 碼不留在頁面裡
  assert.deepEqual(await a.evaluate((key) => ({
    code: document.querySelector('#syncShareCode').textContent,
    canvas: document.querySelector('#syncQr').width,
    inPage: document.body.textContent.indexOf(key) >= 0
  }), KEY), { code: '', canvas: 1, inPage: false });
  // 用 Esc（手機的返回鍵）關掉也一樣
  await a.locator('#btnSyncShare').click();
  await waitVisible(a, '#dlgSyncShare');
  await waitText(a, '#syncShareCode', CODE);
  await a.keyboard.press('Escape');
  await waitHidden(a, '#dlgSyncShare');
  await a.waitForFunction(() => document.querySelector('#syncShareCode').textContent === '' && document.querySelector('#syncQr').width === 1, null, { timeout: 3000 });
});

test('裝置密碼只存在這台的連結設定裡，連結碼核准後就不留：備份檔、資料庫、CSV、畫面平常都看不到（審查重點 4）', async () => {
  const { a } = await pair();
  await sell(a, TOTE);
  await waitChip(a, '已同步');
  const secret = await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).secret);
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  await openTab(a, 'more');
  await a.locator('#exportRange [data-range="all"]').click();
  const [csv] = await Promise.all([a.waitForEvent('download'), a.locator('[data-export="detail"]').click()]);
  const csvText = (await readFile(await csv.path())).toString('utf8');
  assert.equal(csvText.indexOf(KEY), -1);
  assert.equal(csvText.indexOf(secret), -1);
  const found = await a.evaluate(async (words) => {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('pos-db'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const all = (name) => new Promise((resolve) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => resolve(r.result); });
    const dump = JSON.stringify([await all('products'), await all('sales'), await all('meta')]);
    const where = (word) => {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) { if (localStorage.getItem(localStorage.key(i)).indexOf(word) >= 0) keys.push(localStorage.key(i)); }
      return { inDb: dump.indexOf(word) >= 0, storageKeys: keys, inPage: document.body.textContent.indexOf(word) >= 0, inUrl: location.href.indexOf(word) >= 0 };
    };
    return { code: where(words.key), secret: where(words.secret) };
  }, { key: KEY, secret: secret });
  assert.deepEqual(found.secret, { inDb: false, storageKeys: ['pos-sync'], inPage: false, inUrl: false });
  assert.deepEqual(found.code, { inDb: false, storageKeys: [], inPage: false, inUrl: false }, '核准之後，連結碼不留在這台');
  // 已連結時沒有「備份與還原」；解除連結之後（身分還留在這台）才能下載備份檔，裡面一樣不能有密碼與連結碼。
  await a.locator('#btnSyncUnlink').click();
  await waitVisible(a, '#dlgConfirm');
  await a.locator('#btnConfirmOk').click();
  await waitToast(a, '已解除連結');
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).secret), secret, '身分留著');
  await waitVisible(a, '#btnBackup');
  const [file] = await Promise.all([a.waitForEvent('download'), a.locator('#btnBackup').click()]);
  const backup = (await readFile(await file.path())).toString('utf8');
  assert.equal(backup.indexOf(KEY), -1);
  assert.equal(backup.indexOf(secret), -1);
  assert.equal(backup.indexOf(DEP), -1);
  assert.equal(/dirty:|sync:/.test(backup), false);
});

test('解除連結：這台的資料留著、不再同步；之後結帳的單號沒有裝置代號', async () => {
  const { cloud, a } = await pair();
  await openTab(a, 'more');
  await a.locator('#btnSyncUnlink').click();
  await waitVisible(a, '#dlgConfirm');
  await a.locator('#btnConfirmOk').click();
  await waitToast(a, '已解除連結');
  assert.equal(await a.locator('#syncChip').isVisible(), false);
  assert.equal(await a.locator('#syncOff').isVisible(), true);
  assert.equal((await dbProducts(a)).length, 2);
  const rows = cloud.rows.length;
  const no = await sell(a, TOTE);
  assert.equal(no, today() + '-0001');
  await a.waitForTimeout(2600);
  assert.equal(cloud.rows.length, rows);
  assert.equal(await a.evaluate(() => { const v = JSON.parse(localStorage.getItem('pos-sync') || 'null'); return !!(v && v.key); }), false);
});

test('已連結時不能還原備份（整塊「備份與還原」都不顯示）；「清除全部資料」會先解除連結，雲端不受影響', async () => {
  const { cloud, a } = await pair();
  await openTab(a, 'more');
  assert.equal(await a.locator('#backupSheet').isVisible(), false);
  assert.equal(await a.locator('#btnRestore').isVisible(), false);
  assert.equal(await a.locator('#btnBackup').isVisible(), false);
  // 就算有人不經過按鍵直接觸發，連結中也不會開選檔視窗。
  let chooser = false;
  a.on('filechooser', () => { chooser = true; });
  await a.evaluate(() => document.querySelector('#btnRestore').click());
  await waitToast(a, '先解除連結');
  assert.equal(chooser, false);

  const rows = cloud.rows.length;
  await a.locator('#btnWipe').click();
  await waitVisible(a, '#dlgConfirm');
  assert.match(await textOf(a, '#confirmMessage'), /雲端/);
  await a.locator('#btnConfirmOk').click();
  await waitText(a, '#confirmTitle', '最後確認');
  await Promise.all([a.waitForEvent('load'), a.locator('#btnConfirmOk').click()]);
  await ready(a);
  assert.equal(await a.locator('#syncChip').isVisible(), false);
  assert.deepEqual(await dbProducts(a), []);
  assert.equal(await a.evaluate(() => localStorage.getItem('pos-sync')), null);
  assert.equal(cloud.rows.length, rows);
});

// ---------- 合併後的提醒、備份提醒 ----------

test('合併後兩個不同的商品條碼相同：商品頁提醒；刷條碼時用比較晚修改的那一個', async () => {
  const cloud = newCloud();
  const older = { id: 'x1', barcode: '4719000000017', name: '舊的那個', category: '', price: 100, stock: null, createdAt: 5, updatedAt: 100 };
  const newer = { id: 'x2', barcode: '4719000000017', name: '新的那個', category: '', price: 120, stock: null, createdAt: 6, updatedAt: 200 };
  const a = await h.open(PHONE, [older], { cloud });
  await linkByPaste(a);
  const b = await h.open(PHONE, [newer], { cloud });
  await linkByPaste(b, 'merge');
  await openTab(b, 'products');
  await waitVisible(b, '#prodDupNote');
  const note = await textOf(b, '#prodDupNote');
  assert.match(note, /4719000000017/);
  assert.match(note, /舊的那個/);
  assert.match(note, /新的那個/);
  await openTab(b, 'checkout');
  await scan(b, '4719000000017');
  await waitText(b, '#cartLines .line .line-name', '新的那個');

  await syncNow(a);
  await openTab(a, 'products');
  await waitVisible(a, '#prodDupNote');
  await openTab(a, 'checkout');
  await scan(a, '4719000000017');
  await waitText(a, '#cartLines .line .line-name', '新的那個');
});

test('沒有重複條碼時，商品頁不顯示提醒', async () => {
  const page = await h.open(PHONE, [TOTE, POUCH, COASTER]);
  await openTab(page, 'products');
  await waitCount(page, '#prodList .row', 3);
  assert.equal(await page.locator('#prodDupNote').isVisible(), false);
});

test('已連結的裝置不再提醒「該備份了」；沒連結時照舊提醒', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await seedSales(a, [{ items: [[POUCH, 1]], time: Date.now() - 9 * DAY }]);
  await waitCount(a, '#tabs [data-tab="more"].has-dot', 1);
  await linkByPaste(a);
  await waitCount(a, '#tabs [data-tab="more"].has-dot', 0);
  // 斷線時有還沒上傳的，也不靠這個紅點提醒（頁首已經標示「待上傳」）
  await goOffline(a, cloud);
  await sell(a, TOTE);
  await waitChip(a, '待上傳 1');
  await waitCount(a, '#tabs [data-tab="more"].has-dot', 0);
  await goOnline(a, cloud);
  await waitChip(a, '已同步');
  // 解除連結後恢復提醒
  await openTab(a, 'more');
  await a.locator('#btnSyncUnlink').click();
  await a.locator('#btnConfirmOk').click();
  await waitCount(a, '#tabs [data-tab="more"].has-dot', 1);
});

// ---------- 其他 ----------

test('自動產生的店內條碼帶裝置編號，兩台不會產生同一個', async () => {
  const { a, b } = await pair();
  const gen = async (page) => {
    await openTab(page, 'products');
    await page.locator('#btnProdAdd').click();
    await waitVisible(page, '#dlgProduct');
    await page.locator('#pfGen').click();
    await page.waitForFunction(() => document.querySelector('#pfBarcode').value.length === 13);
    const code = await page.locator('#pfBarcode').inputValue();
    await page.locator('#pfCancel').click();
    return code;
  };
  const codeA = await gen(a);
  const codeB = await gen(b);
  assert.match(codeA, /^2001\d{9}$/);
  assert.match(codeB, /^2002\d{9}$/);
});

test('修改商品時沒動庫存欄位：不會把別台剛賣掉的數量蓋回去', async () => {
  const { a, b } = await pair();
  // B 先把商品表單打開（庫存欄顯示 5）
  await openTab(b, 'products');
  await b.locator('#prodList .row', { hasText: '帆布提袋' }).locator('.row-main').click();
  await waitVisible(b, '#dlgProduct');
  assert.equal(await b.locator('#pfStock').inputValue(), '5');
  // 這時 A 賣掉 1 個，B 在背景同步到了
  await sell(a, TOTE);
  await waitChip(a, '已同步');
  await b.evaluate(() => window.dispatchEvent(new Event('online')));
  await b.waitForFunction(async () => {
    const m = await import('./js/store.js');
    const list = await (await m.openStore()).getAllProducts();
    return list.find(p => p.id === 'a').stock === 4;
  }, null, { timeout: 8000 });
  // B 只改了售價就存檔
  await b.locator('#pfPrice').fill('380');
  await b.locator('#pfSave').click();
  await waitHidden(b, '#dlgProduct');
  assert.equal(await stockOf(b, 'a'), 4);
  await waitChip(b, '已同步');
  await syncNow(a);
  const tote = (await dbProducts(a)).find(p => p.id === 'a');
  assert.equal(tote.price, 380);
  assert.equal(tote.stock, 4);
});

test('平板橫式：同步標示與「多台共用」正常顯示', async () => {
  const cloud = newCloud();
  const a = await h.open(TABLET, [TOTE], { cloud });
  await linkByPaste(a);
  assert.equal(await a.locator('#syncChip').isVisible(), true);
  await waitText(a, '#syncDevice', 'A');
  // 這台的名稱在平板上也看得到、沒有超出那一塊。
  await openTab(a, 'more');
  await waitVisible(a, '#syncNameRow');
  const fit = await a.evaluate(() => {
    const rect = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { left: r.left, right: r.right, height: r.height }; };
    return { sheet: rect('#syncSheet'), name: rect('#syncDeviceName'), sideways: document.documentElement.scrollWidth > window.innerWidth };
  });
  assert.equal(fit.sideways, false);
  assert.ok(fit.name.left >= fit.sheet.left && fit.name.right <= fit.sheet.right && fit.name.height > 0, JSON.stringify(fit));
  noErrors(a);
});

// ---------- 調整商品位置 ----------

const pickerIds = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => t.getAttribute('data-id')));

test('調整商品位置：一台排好，另一台同步後「選商品」也是同樣的順序；正在看的那一台會自己跟著變', async () => {
  const { a, b } = await pair([TOTE, POUCH, COASTER]);
  await openTab(a, 'checkout');
  await a.locator('#btnPick').click();
  await waitVisible(a, '#dlgPicker');
  const first = await pickerIds(a);
  assert.equal(first.length, 3);
  // B 也開著「選商品」，一開始和 A 一樣照品名
  await openTab(b, 'checkout');
  await b.locator('#btnPick').click();
  await waitVisible(b, '#dlgPicker');
  assert.deepEqual(await pickerIds(b), first);

  // A：把第 3 個拖到第 1 個
  await a.locator('#btnArrange').click();
  const from = await a.locator('#pickerList .tile[data-id="' + first[2] + '"]').boundingBox();
  const to = await a.locator('#pickerList .tile[data-id="' + first[0] + '"]').boundingBox();
  await a.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await a.mouse.down();
  await a.mouse.move(from.x + from.width / 2 + 6, from.y + from.height / 2 + 6);
  await a.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await a.mouse.up();
  const want = [first[2], first[0], first[1]];
  assert.deepEqual(await pickerIds(a), want);
  await a.locator('#btnArrangeDone').click();
  await waitChip(a, '已同步');

  // B：收到之後，開著的清單自己換成新的順序
  await b.evaluate(() => window.dispatchEvent(new Event('online')));
  await b.waitForFunction((w) => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => t.getAttribute('data-id')).join('|') === w, want.join('|'), { timeout: 8000 });
  noErrors(a);
  noErrors(b);
});


// ---------- 連結要擁有人核准（1.4.0）----------

// 貼上連結碼、填名稱、送出申請，停在等待核准的畫面。回傳畫面上的核對碼。
async function applyAndWait(page, name) {
  await openTab(page, 'more');
  await page.locator('#syncCode').fill(CODE);
  await page.locator('#btnSyncLink').click();
  await waitVisible(page, '#dlgSyncLink');
  await apply(page, name);
  await waitVisible(page, '#syncWaitBox');
  return textOf(page, '#syncCheck');
}

// 擁有人照裝置畫面上的核對碼，在試算表那一列打勾。
function tickByCheck(cloud, check) {
  const row = cloud.byCheck(check);
  assert.ok(row, '裝置分頁沒有核對碼 ' + check + ' 的列');
  cloud.approve(row.id);
  return row;
}

test('第二台申請連結：顯示核對碼等待核准，這時什麼都沒下載；擁有人照核對碼打勾後，自動連上並看到第一台的商品', async () => {
  const cloud = manualCloud([1111, 4821]);
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  const first = await applyAndWait(a, '第一台');
  assert.equal(first, '1111');
  tickByCheck(cloud, first);
  await a.locator('#btnSyncLinkGo').click();          // 重新檢查
  await waitHidden(a, '#dlgSyncLink');
  await waitChip(a, '已同步');
  const rows = cloud.rows.length;
  assert.ok(rows > 0);

  const b = await h.open(PHONE, [], { cloud });
  await openTab(b, 'more');
  await b.locator('#syncCode').fill(CODE);
  await b.locator('#btnSyncLink').click();
  await waitVisible(b, '#dlgSyncLink');
  // 申請前：說明要等擁有人打勾；名稱要自己取，先空著。
  assert.match(await textOf(b, '#syncLinkInfo'), /要等擁有人在試算表把這台打勾/);
  assert.equal(await b.locator('#syncName').inputValue(), '');
  await b.locator('#syncName').fill('新平板');
  await apply(b);
  await waitVisible(b, '#syncWaitBox');
  await waitText(b, '#syncLinkTitle', '等待擁有人核准');
  await waitText(b, '#syncCheck', '4821');
  assert.match(await textOf(b, '#syncWaitInfo'), /「裝置-POS」分頁[\s\S]*打勾/);
  assert.equal(await b.locator('#syncNameBox').isVisible(), false);
  assert.equal(await b.locator('#syncCode').inputValue(), '', '申請送出後，欄位裡的連結碼清掉');
  await waitChip(b, '等待核准');
  // 等待中：雲端多了一列沒打勾的，名稱是剛才填的；這台什麼都沒拿到。
  const row = cloud.byCheck('4821');
  assert.equal(row.ok, false);
  assert.equal(row.name, '新平板');
  assert.deepEqual(await dbProducts(b), []);
  assert.equal(cloud.rows.length, rows);
  await b.locator('#btnSyncLinkGo').click();          // 重新檢查：還沒核准
  await b.waitForFunction(() => document.querySelector('#syncLinkProgress').textContent.indexOf('還沒核准') >= 0, null, { timeout: 8000 });
  assert.equal(await b.locator('#syncWaitBox').isVisible(), true);

  tickByCheck(cloud, '4821');
  await b.locator('#btnSyncLinkGo').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  await waitToast(b, '已連結，這台是 B');
  await openTab(b, 'products');
  await waitCount(b, '#prodList .row', 2);
  // 連結碼與裝置密碼都不在畫面上；核准之後連結碼不留在這台。
  const kept = await b.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')));
  assert.equal(kept.invite, undefined);
  assert.equal(JSON.stringify(kept).indexOf('testkeyTESTKEY'), -1);
  assert.equal(await b.evaluate((s) => document.body.textContent.indexOf(s) >= 0, kept.secret), false);
  noErrors(a);
  noErrors(b);
});

test('等待時不用一直按：開著視窗放著，擁有人打勾後幾秒內自己連上', async () => {
  const cloud = manualCloud([4821]);
  const b = await h.open(PHONE, [], { cloud });
  const check = await applyAndWait(b);
  tickByCheck(cloud, check);
  // 等待時每 5 秒問一次，所以最慢 5 秒多會發現。
  await b.waitForFunction(() => !document.querySelector('#dlgSyncLink').open, null, { timeout: 12000 });
  await waitChip(b, '已同步');
  noErrors(b);
});

test('等待核准時先關掉視窗：「多台共用」一直顯示核對碼與說明，照常結帳；取消申請就回到沒連結', async () => {
  const cloud = manualCloud([4821]);
  const b = await h.open(PHONE, [TOTE], { cloud });
  await applyAndWait(b, '櫃台平板');
  await b.locator('#btnSyncLinkHide').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '等待核准');
  assert.equal(await b.locator('#syncOff').isVisible(), false);
  assert.equal(await b.locator('#syncOn').isVisible(), false);
  assert.equal(await b.locator('#syncWait').isVisible(), true);
  await waitText(b, '#syncWaitCheck', '4821');
  await waitText(b, '#syncWaitName', '櫃台平板');
  assert.match(await textOf(b, '#syncWaitText'), /「裝置-POS」分頁[\s\S]*照常結帳沒問題/);
  assert.equal(await b.locator('#btnSyncFinish').isVisible(), false);
  // 照常結帳，單號沒有裝置代號。
  const no = await sell(b, TOTE);
  assert.equal(no, today() + '-0001');
  // 重新開啟 App：還在等。
  await b.reload();
  await ready(b);
  await waitChip(b, '等待核准');
  await openTab(b, 'more');
  await waitText(b, '#syncWaitCheck', '4821');
  await b.locator('#btnSyncCancel').click();
  await waitToast(b, '已取消申請');
  assert.equal(await b.locator('#syncOff').isVisible(), true);
  assert.equal(await b.locator('#syncWait').isVisible(), false);
  assert.equal(await b.locator('#syncChip').isVisible(), false);
  assert.equal(cloud.rows.length, 0);
  noErrors(b);
});

test('視窗關著的時候被核准：標示變成「已核准」並提示；到「多台共用」按「完成連結」，兩邊都有資料時先選怎麼處理', async () => {
  const cloud = manualCloud([1111, 4821]);
  const a = await h.open(PHONE, [TOTE], { cloud });
  tickByCheck(cloud, await applyAndWait(a));
  await a.locator('#btnSyncLinkGo').click();
  await waitChip(a, '已同步');

  const b = await h.open(PHONE, [COASTER], { cloud });
  const check = await applyAndWait(b);
  await b.locator('#btnSyncLinkHide').click();
  await waitHidden(b, '#dlgSyncLink');
  tickByCheck(cloud, check);
  await b.locator('#btnSyncRecheck').click();
  await waitChip(b, '已核准');
  await waitToast(b, '擁有人已經核准這台');
  assert.equal(await b.locator('#syncOn').isVisible(), false, '還沒按完成，不算已連結');
  assert.deepEqual((await dbProducts(b)).map((p) => p.id), ['c']);
  await b.locator('#btnSyncFinish').click();
  await waitVisible(b, '#dlgSyncLink');
  await b.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('這台也有') >= 0, null, { timeout: 8000 });
  await chooseMode(b, 'merge');
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  assert.deepEqual((await dbProducts(b)).map((p) => p.id).sort(), ['a', 'c']);
  noErrors(b);
});

test('擁有人把已連結那一台的勾拿掉：標示「已取消連結」、說明原因與還沒上傳幾筆，照常結帳；勾打回去後恢復並補傳', async () => {
  const { cloud, a, b } = await pair([TOTE]);
  const id = await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).deviceId);
  cloud.revoke(id);
  const no = await sell(a, TOTE);
  assert.equal(no, today() + '-A0001');
  await waitChip(a, '已取消連結');
  await waitToast(a, '擁有人已經取消這台的連結');
  await openTab(a, 'more');
  assert.equal(await a.locator('#syncOn').isVisible(), true);
  await waitVisible(a, '#syncGate');
  assert.match(await textOf(a, '#syncGate'), /已經取消這台的連結[\s\S]*商品與交易都還在[\s\S]*有 1 筆還沒上傳[\s\S]*勾打回去/);
  await waitText(a, '#syncPending', '1 筆');
  assert.equal(await a.locator('#btnSyncNow').isVisible(), false);
  assert.equal(await a.locator('#btnSyncShare').isVisible(), false);
  assert.equal(await a.locator('#btnSyncCheck').isVisible(), true);
  assert.equal(await a.locator('#btnSyncUnlink').isVisible(), true);
  await a.locator('#btnSyncCheck').click();
  await waitToast(a, '還是取消的狀態');
  // 其他台不受影響。
  await syncNow(b);
  assert.deepEqual(await dbSales(b), []);

  cloud.approve(id);
  await a.locator('#btnSyncCheck').click();
  await waitChip(a, '已同步');
  await waitToast(a, '恢復同步');
  await waitText(a, '#syncPending', '0 筆');
  assert.equal(await a.locator('#syncGate').isVisible(), false);
  assert.equal(await a.locator('#btnSyncNow').isVisible(), true);
  await syncNow(b);
  assert.equal((await dbSales(b)).length, 1);
  noErrors(a);
});

test('擁有人刪掉等待中的申請：這台顯示申請已被移除，可以再申請一次', async () => {
  const cloud = manualCloud([4821, 7730]);
  const b = await h.open(PHONE, [], { cloud });
  const check = await applyAndWait(b);
  await b.locator('#btnSyncLinkHide').click();
  await waitHidden(b, '#dlgSyncLink');
  cloud.remove(cloud.byCheck(check).id);
  await b.locator('#btnSyncRecheck').click();
  await waitChip(b, '申請已移除');
  assert.match(await textOf(b, '#syncWaitText'), /已經被移除[\s\S]*再申請一次/);
  assert.equal(await b.locator('#btnSyncRecheck').isVisible(), false);
  await b.locator('#btnSyncReapply').click();
  await waitVisible(b, '#syncWaitBox');
  await waitText(b, '#syncCheck', '7730');
  assert.equal(cloud.devices.length, 1);
  noErrors(b);
});

test('小程式更新成新版之後：已連結的裝置自己變成「等待核准」，寫出核對碼，照常結帳；擁有人打勾後恢復並補傳', async () => {
  const cloud = oldCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).key), KEY);
  cloud.upgrade();
  const rows = cloud.rows.length;
  const no = await sell(a, TOTE);
  assert.equal(no, today() + '-A0001');
  await waitChip(a, '等待核准');
  await waitToast(a, '多台共用現在要擁有人核准');
  await openTab(a, 'more');
  await waitVisible(a, '#syncGate');
  const gate = await textOf(a, '#syncGate');
  const check = /核對碼 (\d{4})/.exec(gate);
  assert.ok(check, gate);
  assert.match(gate, /「裝置-POS」分頁[\s\S]*有 1 筆還沒上傳，核准後會自動補傳/);
  await waitText(a, '#syncDevice', 'A');
  assert.equal(cloud.rows.length, rows);
  const kept = await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')));
  assert.equal(kept.key, undefined);
  assert.equal(kept.v, 2);
  tickByCheck(cloud, check[1]);
  await a.locator('#btnSyncCheck').click();
  await waitChip(a, '已同步');
  await waitText(a, '#syncPending', '0 筆');
  assert.ok(cloud.rows.length > rows);
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).invite), undefined);
  noErrors(a);
});

test('等待核准的畫面在寬 360 的手機上：不超出螢幕，核對碼完整，三顆鍵都按得到', async () => {
  const cloud = manualCloud([4821]);
  const b = await h.open({ width: 360, height: 640 }, [], { cloud });
  await applyAndWait(b, '一二三四五六七八九十一二三四五六七八九十');
  const box = await b.evaluate(() => {
    const rect = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const dlg = document.querySelector('#dlgSyncLink');
    return {
      view: { w: window.innerWidth, h: window.innerHeight },
      sideways: document.documentElement.scrollWidth > window.innerWidth || dlg.scrollWidth > dlg.clientWidth,
      dlg: rect('#dlgSyncLink'),
      check: rect('#syncCheck'),
      buttons: ['#btnSyncLinkCancel', '#btnSyncLinkHide', '#btnSyncLinkGo'].map(rect),
      labels: ['#btnSyncLinkCancel', '#btnSyncLinkHide', '#btnSyncLinkGo'].map((s) => document.querySelector(s).textContent)
    };
  });
  assert.equal(box.sideways, false);
  assert.ok(box.dlg.left >= 0 && box.dlg.right <= box.view.w && box.dlg.top >= 0 && box.dlg.bottom <= box.view.h, JSON.stringify(box.dlg));
  assert.ok(box.check.left >= box.dlg.left && box.check.right <= box.dlg.right, JSON.stringify(box.check));
  assert.deepEqual(box.labels, ['取消申請', '先關掉', '重新檢查']);
  box.buttons.forEach((r, n) => {
    assert.ok(r.left >= box.dlg.left && r.right <= box.dlg.right, '第 ' + (n + 1) + ' 顆鍵超出視窗：' + JSON.stringify(r));
    assert.ok(r.height >= 44, '第 ' + (n + 1) + ' 顆鍵太矮：' + r.height);
    assert.ok(r.bottom <= box.view.h, '第 ' + (n + 1) + ' 顆鍵在畫面外');
  });
  // 名稱很長時，「多台共用」那一塊也不會被撐開。
  await b.locator('#btnSyncLinkHide').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitVisible(b, '#syncWait');
  assert.equal(await b.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  noErrors(b);
});

// ---------- 這台的名稱 ----------

// 把設定檔裡的名稱拿掉再重新開啟：模擬「用 1.4.0 以前的版本連結的裝置」（當時連結不用取名）。
async function forgetName(page) {
  await page.evaluate(() => { const v = JSON.parse(localStorage.getItem('pos-sync')); delete v.name; localStorage.setItem('pos-sync', JSON.stringify(v)); });
  await page.reload();
  await ready(page);
}

// 假雲端的裝置分頁裡，這個頁面那一台的列。
async function rowOfPage(cloud, page) {
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).deviceId);
  const row = cloud.devices.find((d) => d.id === id);
  assert.ok(row, '裝置分頁沒有這一台');
  return row;
}

// 一台用指定名稱申請、被核准、連結好的裝置，停在「更多」分頁。
async function linkedAs(cloud, name, size) {
  const page = await h.open(size || PHONE, [TOTE], { cloud });
  const check = await applyAndWait(page, name);
  tickByCheck(cloud, check);
  await page.locator('#btnSyncLinkGo').click();
  await waitHidden(page, '#dlgSyncLink');
  await waitChip(page, '已同步');
  await openTab(page, 'more');
  return page;
}

test('已連結：「多台共用」顯示這台的名稱，重新整理後還在；App 裡沒有改名的地方，也不會送「改名」到雲端', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  const row = await rowOfPage(cloud, a);
  await waitVisible(a, '#syncNameRow');
  await waitText(a, '#syncDeviceName', '櫃台平板');
  assert.equal(row.name, '櫃台平板');
  // 連結後名稱就固定：沒有「改名」鍵，也沒有改名的視窗。
  assert.equal(await a.locator('#btnSyncRename').count(), 0);
  assert.equal(await a.locator('#dlgSyncName').count(), 0);
  assert.equal(await a.locator('#syncNameRow button, #syncNameRow input').count(), 0);
  assert.match(await textOf(a, '#syncNameRow'), /擁有人.*試算表/, '說明要改找誰');
  await waitText(a, '#syncDevice', 'A');
  await a.reload();
  await ready(a);
  await openTab(a, 'more');
  await waitText(a, '#syncDeviceName', '櫃台平板');
  assert.equal(cloud.calls.filter((c) => c.op === 'rename').length, 0);
  noErrors(a);
});

test('擁有人在試算表改了名稱：這台同步之後，畫面上的名稱跟著變', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  (await rowOfPage(cloud, a)).name = '門口那台';
  await syncNow(a);
  await waitText(a, '#syncDeviceName', '門口那台');
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).name), '門口那台');
  noErrors(a);
});

test('小程式還是舊版：不顯示名稱；更新成新版後這台帶著預設名稱等待核准，核准後顯示擁有人在試算表改的名稱', async () => {
  const cloud = oldCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);
  await forgetName(a);   // 這台是用以前的版本連結的：當時沒有取名
  await openTab(a, 'more');
  await waitText(a, '#syncDevice', 'A');
  assert.equal(await a.locator('#syncNameRow').isVisible(), false);
  cloud.upgrade();
  await sell(a, TOTE);
  await waitChip(a, '等待核准');
  await openTab(a, 'more');
  const guess = guessDeviceName(await a.evaluate(() => navigator.userAgent), await a.evaluate(() => navigator.maxTouchPoints));
  assert.notEqual(guess, '裝置');
  const row = await rowOfPage(cloud, a);
  assert.equal(row.name, guess, '認領時帶上預設名稱，擁有人核准時比較好認');
  await waitVisible(a, '#syncNameRow');
  await waitText(a, '#syncDeviceName', guess);
  // 擁有人核准時順手在試算表改了名稱。
  row.name = '櫃台 POS 機';
  cloud.approve(row.id);
  await a.locator('#btnSyncCheck').click();
  await waitChip(a, '已同步');
  await waitText(a, '#syncDeviceName', '櫃台 POS 機');
  noErrors(a);
});

test('被擁有人取消的裝置：名稱還看得到', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  cloud.revoke((await rowOfPage(cloud, a)).id);
  await a.locator('#btnSyncNow').click();
  await waitChip(a, '已取消連結');
  await waitVisible(a, '#syncGate');
  assert.equal(await a.locator('#syncNameRow').isVisible(), true);
  assert.equal(await textOf(a, '#syncDeviceName'), '櫃台平板');
  noErrors(a);
});

test('名稱 20 個字在寬 360 的手機上：「多台共用」不被撐開，名稱完整換行顯示', async () => {
  const cloud = manualCloud();
  const long = '一二三四五六七八九十一二三四五六七八九十';
  const a = await linkedAs(cloud, long, { width: 360, height: 640 });
  await waitText(a, '#syncDeviceName', long);
  const rect = (sel) => a.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }, sel);
  assert.equal(await a.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  const sheet = await rect('#syncSheet');
  const name = await rect('#syncDeviceName');
  assert.ok(name.left >= sheet.left && name.right <= sheet.right, '名稱超出那一塊：' + JSON.stringify({ name, sheet }));
  assert.equal(await a.evaluate(() => { const el = document.querySelector('#syncDeviceName'); return el.scrollWidth > el.clientWidth; }), false, '名稱沒有被切掉');
  noErrors(a);
});

// ---------- 常用款的星號會同步 ----------

test('一台在商品的編輯畫面勾了「常用款」：另一台同步後，那個商品也排在「選商品」最前面、有星星', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH, COASTER], { cloud });
  await linkByPaste(a);
  const b = await h.open(PHONE, [], { cloud });
  await linkByPaste(b);
  const tiles = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => ({ id: t.getAttribute('data-id'), star: !!t.querySelector('.tile-star') })));
  const openPicker = async (page) => { await openTab(page, 'checkout'); await page.locator('#btnPick').click(); await waitVisible(page, '#dlgPicker'); await waitCount(page, '#pickerList .tile', 3); };
  await openPicker(b);
  const base = (await tiles(b)).map((t) => t.id);
  assert.equal((await tiles(b)).some((t) => t.star), false);
  await b.locator('#btnPickerDone').click();
  await waitHidden(b, '#dlgPicker');

  // 第一台：把原本排最後的那個商品設成常用款。
  const last = base[2];
  const name = [TOTE, POUCH, COASTER].find((p) => p.id === last).name;
  await openTab(a, 'products');
  await a.locator('#prodList .row:has(.row-name:text-is("' + name + '"))').click();
  await waitVisible(a, '#dlgProduct');
  await a.locator('#pfStar').check();
  await a.locator('#pfSave').click();
  await waitHidden(a, '#dlgProduct');
  await syncNow(a);

  await syncNow(b);
  await openPicker(b);
  assert.deepEqual(await tiles(b), [{ id: last, star: true }, { id: base[0], star: false }, { id: base[1], star: false }]);
  noErrors(a);
  noErrors(b);
});

test('一台在商品清單點了星號：另一台同步後清單上也是 ★、「選商品」排最前面；另一台再點掉，第一台也變回 ☆', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH, COASTER], { cloud });
  await linkByPaste(a);
  const b = await h.open(PHONE, [], { cloud });
  await linkByPaste(b);
  const fav = (name) => '#prodList .row:has(.row-name:text-is("' + name + '")) .row-fav';
  const tiles = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => ({ id: t.getAttribute('data-id'), star: !!t.querySelector('.tile-star') })));

  await openTab(a, 'products');
  await a.locator(fav('木質杯墊')).click();
  await waitCount(a, fav('木質杯墊') + '[aria-pressed="true"]', 1);
  await syncNow(a);

  await syncNow(b);
  await openTab(b, 'products');
  await waitCount(b, fav('木質杯墊') + '[aria-pressed="true"]', 1);
  await waitCount(b, '#prodList .row-fav[aria-pressed="true"]', 1);
  await openTab(b, 'checkout');
  await b.locator('#btnPick').click();
  await waitVisible(b, '#dlgPicker');
  await waitCount(b, '#pickerList .tile', 3);
  assert.deepEqual((await tiles(b))[0], { id: 'c', star: true });
  await b.locator('#btnPickerDone').click();
  await waitHidden(b, '#dlgPicker');
  // 庫存沒有因為點星號被動到（雲端多的只有商品這一份，沒有多一份庫存）。
  assert.equal((await dbProducts(b)).find((p) => p.id === 'c').stock, 12);

  // 第二台點掉。
  await openTab(b, 'products');
  await b.locator(fav('木質杯墊')).click();
  await waitCount(b, fav('木質杯墊') + '[aria-pressed="false"]', 1);
  await syncNow(b);
  await syncNow(a);
  await waitCount(a, fav('木質杯墊') + '[aria-pressed="false"]', 1);
  assert.equal(Object.prototype.hasOwnProperty.call((await dbProducts(a)).find((p) => p.id === 'c'), 'star'), false);
  noErrors(a);
  noErrors(b);
});

// ---------- 雲端紀錄快滿的提醒（超過 3 萬列） ----------

// 假裝雲端已經累積了很多列：資料照舊，只有每個回應裡回報的列數多加 box.extra。
function grown(cloud, extra) {
  const real = cloud.handle;
  const box = { extra: extra };
  cloud.handle = function (body) {
    const res = real.call(cloud, body);
    if (res && res.ok === true && typeof res.rev === 'number') res.rev += box.extra;
    return res;
  };
  return box;
}
const moreDot = (page) => page.locator('#tabs [data-tab="more"]').evaluate((el) => el.classList.contains('has-dot'));
const waitDot = (page, want) => page.waitForFunction((on) => document.querySelector('#tabs [data-tab="more"]').classList.contains('has-dot') === on, want);
const listed = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' 列';

test('已連結、雲端紀錄不多：「更多」沒有提醒點，也沒有快滿的提醒；「多台共用」看得到雲端紀錄目前幾列，賣出後跟著變多', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH, COASTER], { cloud });
  await linkByPaste(a);
  assert.ok(cloud.rows.length > 0);
  await waitText(a, '#syncRows', listed(cloud.rows.length));
  assert.equal(await a.locator('#syncRows').isVisible(), true);
  assert.equal(await moreDot(a), false);
  assert.equal(await a.locator('#cloudFullNote').isHidden(), true);
  const before = cloud.rows.length;
  await openTab(a, 'checkout');
  await scan(a, TOTE.barcode);
  await pay(a);
  await syncNow(a);
  assert.ok(cloud.rows.length > before);
  await waitText(a, '#syncRows', listed(cloud.rows.length));
  assert.equal(await moreDot(a), false);
  noErrors(a);
});

test('雲端紀錄超過 3 萬列：「更多」分頁出現提醒點，「更多」最上面有一行提醒，寫出目前幾列、會怎樣、找誰處理；剛好 3 萬列不算', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);
  assert.equal(await moreDot(a), false);
  const rows = cloud.rows.length;
  const box = grown(cloud, 30000);
  await syncNow(a);
  await waitDot(a, true);
  await waitVisible(a, '#cloudFullNote');
  const note = await textOf(a, '#cloudFullNote');
  assert.ok(note.indexOf('已經累積 ' + listed(30000 + rows)) >= 0, note);
  assert.match(note, /超過 30,000 列/);
  assert.match(note, /資料不會不見/);
  assert.match(note, /擁有人/);
  assert.match(note, /封存/);
  await waitText(a, '#syncRows', listed(30000 + rows));
  // 提醒在「更多」這一頁的最上面，比第一張卡片還前面。
  const noteBox = await a.locator('#cloudFullNote').boundingBox();
  const firstSheet = await a.locator('#view-more .sheet').first().boundingBox();
  assert.ok(noteBox.y + noteBox.height <= firstSheet.y + 0.5);
  // 在別的分頁也看得到提醒點。
  await openTab(a, 'checkout');
  assert.equal(await moreDot(a), true);

  // 剛好 3 萬列：不提醒。再多一列：提醒。
  box.extra = 30000 - rows;
  await syncNow(a);
  await waitDot(a, false);
  assert.equal(await a.locator('#cloudFullNote').isHidden(), true);
  await waitText(a, '#syncRows', listed(30000));
  box.extra = 30001 - rows;
  await syncNow(a);
  await waitDot(a, true);
  await waitVisible(a, '#cloudFullNote');
  noErrors(a);
});

test('快滿的提醒：重新整理後還在；解除連結後提醒點與那一行都消失', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);
  grown(cloud, 40000);
  await syncNow(a);
  await waitDot(a, true);
  await a.reload();
  await waitDot(a, true);
  await openTab(a, 'more');
  await waitVisible(a, '#cloudFullNote');

  await a.locator('#btnSyncUnlink').click();
  await waitVisible(a, '#dlgConfirm');
  await a.locator('#btnConfirmOk').click();
  await waitToast(a, '已解除連結');
  await waitDot(a, false);
  assert.equal(await a.locator('#cloudFullNote').isHidden(), true);
  noErrors(a);
});

test('寬 360 的手機：快滿的提醒整段在畫面裡，不會讓頁面左右捲動，也不會蓋到下面的卡片', async () => {
  const cloud = newCloud();
  const a = await h.open({ width: 360, height: 640 }, [TOTE], { cloud });
  await linkByPaste(a);
  grown(cloud, 1234567);
  await syncNow(a);
  await waitVisible(a, '#cloudFullNote');
  await a.locator('#cloudFullNote').scrollIntoViewIfNeeded();
  const noteBox = await a.locator('#cloudFullNote').boundingBox();
  const firstSheet = await a.locator('#view-more .sheet').first().boundingBox();
  assert.ok(noteBox.x >= 0 && noteBox.x + noteBox.width <= 360 + 0.5, JSON.stringify(noteBox));
  assert.ok(noteBox.y + noteBox.height <= firstSheet.y + 0.5, '不蓋到下面的卡片');
  assert.equal(await a.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  // 「多台共用」裡的列數也沒有超出卡片。
  await a.locator('#syncRows').scrollIntoViewIfNeeded();
  const rowsBox = await a.locator('#syncRows').boundingBox();
  assert.ok(rowsBox.x >= 0 && rowsBox.x + rowsBox.width <= 360 + 0.5);
  noErrors(a);
});

test('還沒連結的裝置：沒有快滿的提醒', async () => {
  const page = await h.open(PHONE, [TOTE]);
  await openTab(page, 'more');
  assert.equal(await page.locator('#cloudFullNote').isHidden(), true);
  assert.equal(await moreDot(page), false);
  assert.equal(await page.locator('#syncRows').isVisible(), false);
  noErrors(page);
});

// ---------- 雲端封存舊交易之後（1.6.0）----------

const cloudSales = (cloud) => Array.from(new Set(cloud.rows.filter((r) => r[3] === 'sale').map((r) => r[4])));
const keptFromOf = (page, floor) => page.evaluate((f) => import('./js/core.js').then((m) => m.dayKey(f + 1)), floor);

// 第一台原本就有一筆 400 天前的交易和一筆 5 天前的交易，連結後都傳上雲端；第二台是空的，連結後拿到同一份。
async function agedCloud() {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await seedSales(a, [{ items: [[TOTE, 1]], time: Date.now() - 400 * DAY }, { items: [[POUCH, 1]], time: Date.now() - 5 * DAY }]);
  await linkByPaste(a);
  const b = await h.open(PHONE, [], { cloud });
  await linkByPaste(b);
  assert.equal(cloudSales(cloud).length, 2);
  assert.equal((await dbSales(b)).length, 2);
  return { cloud, a, b, floor: Date.now() - 365 * DAY };
}

test('雲端封存舊交易之後：已連結的裝置照常同步、舊交易還在這台；「多台共用」寫出雲端只留哪一天起的交易，列數變少', async () => {
  const { cloud, a, b, floor } = await agedCloud();
  const rowsBefore = cloud.rows.length;
  const result = cloud.archive(floor);
  assert.equal(result.salesMoved, 1);
  assert.ok(cloud.rows.length < rowsBefore);
  for (const page of [a, b]) {
    await syncNow(page);
    await waitChip(page, '已同步');
    await waitText(page, '#syncRows', listed(cloud.rows.length));
    await waitVisible(page, '#syncFloorNote');
    const note = await textOf(page, '#syncFloorNote');
    assert.ok(note.indexOf('雲端只留 ' + (await keptFromOf(page, floor)) + ' 起的交易') >= 0, note);
    assert.equal((await dbSales(page)).length, 2, '舊交易還留在這台');
    await openTab(page, 'sales');
    await openTab(page, 'more');
  }
  assert.equal(cloudSales(cloud).length, 1, '舊交易沒有被傳回雲端');
  // 之後照常互通：第一台賣一筆，第二台收得到。
  await openTab(a, 'checkout');
  await scan(a, TOTE.barcode);
  await pay(a);
  await syncNow(a);
  await syncNow(b);
  assert.equal((await dbSales(b)).length, 3);
  noErrors(a);
  noErrors(b);
});

test('封存之後才連結的新裝置：商品一樣，交易只有界線之後的；沒封存過的雲端不會出現「只留哪一天起」那一行', async () => {
  const { cloud, a, floor } = await agedCloud();
  assert.equal(await a.locator('#syncFloorNote').evaluate((el) => el.hidden), true, '沒封存過：那一行是收起來的');
  cloud.archive(floor);
  const c = await h.open(PHONE, [], { cloud });
  await linkByPaste(c);
  assert.deepEqual((await dbProducts(c)).map((p) => p.id).sort(), ['a', 'b']);
  const sales = await dbSales(c);
  assert.equal(sales.length, 1);
  assert.ok(sales[0].time > floor);
  await waitVisible(c, '#syncFloorNote');
  noErrors(c);
});

test('這台有比界線更早的交易、要連到封存過的雲端：連結視窗寫出有幾筆不會上傳；連結後它們還在這台，雲端只多了界線之後的那一筆', async () => {
  const { cloud, floor } = await agedCloud();
  cloud.archive(floor);
  const before = cloudSales(cloud).length;
  const d = await h.open(PHONE, [COASTER], { cloud });
  await seedSales(d, [
    { items: [[COASTER, 1]], time: Date.now() - 500 * DAY },
    { items: [[COASTER, 2]], time: Date.now() - 450 * DAY },
    { items: [[COASTER, 1]], time: Date.now() - 2 * DAY }
  ]);
  await openTab(d, 'more');
  await d.locator('#syncCode').fill(CODE);
  await d.locator('#btnSyncLink').click();
  await apply(d);
  await waitVisible(d, '#syncModeBox');
  const info = await d.locator('#syncLinkInfo').textContent();
  assert.ok(info.indexOf('雲端只留 ' + (await keptFromOf(d, floor)) + ' 起的交易：這台有 2 筆更早的交易，它們不會上傳，只留在這台。') >= 0, info);
  await chooseMode(d, 'merge');
  await waitHidden(d, '#dlgSyncLink');
  await waitChip(d, '已同步');
  assert.equal(cloudSales(cloud).length, before + 1);
  assert.equal((await dbSales(d)).length, 3 + before, '這台原本的三筆都在，另外收到雲端的');
  noErrors(d);
});

// ---------- 左上角顯示這台的裝置名稱（1.4.4 起；以前顯示的是店名）----------

async function titleOf(page) {
  return { head: await textOf(page, '#appTitle'), tab: await page.title() };
}

test('左上角顯示這台的裝置名稱：沒連結是「POS 收銀」；申請時取了名字就顯示；核准、重新整理後照舊；解除連結回到「POS 收銀」', async () => {
  const cloud = manualCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  assert.deepEqual(await titleOf(a), { head: 'POS 收銀', tab: 'POS 收銀' });

  const check = await applyAndWait(a, '櫃台平板');
  await waitText(a, '#appTitle', '櫃台平板');
  tickByCheck(cloud, check);
  await a.locator('#btnSyncLinkGo').click();
  await waitHidden(a, '#dlgSyncLink');
  await waitChip(a, '已同步');
  assert.deepEqual(await titleOf(a), { head: '櫃台平板', tab: '櫃台平板｜POS 收銀' });

  await a.reload();
  await ready(a);
  await waitText(a, '#appTitle', '櫃台平板');
  assert.equal(await a.title(), '櫃台平板｜POS 收銀');

  await openTab(a, 'more');
  await a.locator('#btnSyncUnlink').click();
  await waitVisible(a, '#dlgConfirm');
  await a.locator('#btnConfirmOk').click();
  await waitToast(a, '已解除連結');
  await waitText(a, '#appTitle', 'POS 收銀');
  assert.equal(await a.title(), 'POS 收銀');
  noErrors(a);
});

test('擁有人在試算表改了裝置名稱：同步之後，左上角與分頁標題跟著換', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  await waitText(a, '#appTitle', '櫃台平板');
  cloud.rename((await rowOfPage(cloud, a)).id, '大廳收銀');
  await syncNow(a);
  await waitText(a, '#appTitle', '大廳收銀');
  assert.equal(await a.title(), '大廳收銀｜POS 收銀');
  noErrors(a);
});

test('店名不再使用：設定裡沒有店名；這台以前存的、別台（舊版）傳來的店名都不會顯示', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  assert.equal(await a.locator('#setShopName').count(), 0);
  assert.equal(await a.locator('#btnShopSave').count(), 0);

  // 另一台還是舊版：它把店名存起來、傳上雲端。
  const b = await h.open(PHONE, [], { cloud });
  const check = await applyAndWait(b, '倉庫手機');
  tickByCheck(cloud, check);
  await b.locator('#btnSyncLinkGo').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  // 第三台是舊版的 App（1.4.3 以前改店名時會把店名送上雲端；那時候也還沒有號碼牌，所以請求裡不帶）。
  // 不能借第二台的身分來送：第二台是新版，帶過號碼牌了，同一個身分再不帶號碼牌來，雲端不收（會說要先更新 App）。
  const old = { id: 'olddevice0001-ABCDEF', secret: 'oldsecret0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' };
  const joined = cloud.handle({ v: 2, app: 'pos', op: 'join', invite: KEY, device: Object.assign({ name: '舊版手機' }, old) });
  assert.equal(joined.ok, true, JSON.stringify(joined));
  tickByCheck(cloud, joined.check);
  const sent = cloud.handle({ v: 2, app: 'pos', op: 'sync', since: 0, limit: 1, device: old, docs: [{ k: 'setting', i: 'shopName', a: Date.now(), v: { value: '舊版設的店名' } }] });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.ok(cloud.rows.some((r) => r[3] === 'setting' && r[4] === 'shopName'), '店名應該已經在雲端（模擬舊版的裝置）');

  await syncNow(a);
  assert.deepEqual(await titleOf(a), { head: '櫃台平板', tab: '櫃台平板｜POS 收銀' });
  await syncNow(b);
  await b.reload();
  await ready(b);
  assert.deepEqual(await titleOf(b), { head: '倉庫手機', tab: '倉庫手機｜POS 收銀' });
  // 收下來的店名只是放著，畫面上哪裡都不會出現。
  for (const page of [a, b]) {
    await openTab(page, 'more');
    assert.equal(await page.evaluate(() => document.body.textContent.indexOf('舊版設的店名')), -1);
  }
  noErrors(a);
  noErrors(b);
});

test('裝置名稱 20 個字、寬 360 的手機、定位與同步兩個標示都在：名稱縮成「…」，零售或批發、標示和今日金額都留在畫面內', async () => {
  const cloud = manualCloud();
  const long = '一二三四五六七八九十一二三四五六七八九十';
  const a = await linkedAs(cloud, long, { width: 360, height: 640 });
  await openTab(a, 'checkout');
  await waitText(a, '#appTitle', long);
  await waitVisible(a, '#gpsChip');
  await waitVisible(a, '#syncChip');
  assert.equal(await a.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, '頁面不能橫向捲動');
  for (const today of ['$0', '$128,000']) {
    await a.evaluate((text) => { document.querySelector('#todayTotal').textContent = text; }, today);
    for (const selector of ['#modeChip', '#gpsChip', '#syncChip', '#todayChip']) {
      const box = await a.locator(selector).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 360, selector + ' 超出畫面：' + today + ' ' + JSON.stringify(box));
    }
  }
  await a.evaluate(() => { document.querySelector('#todayTotal').textContent = '$0'; });
  const title = await a.evaluate(() => { const el = document.querySelector('#appTitle'); const r = el.getBoundingClientRect(); return { cut: el.scrollWidth > el.clientWidth, width: r.width, height: r.height }; });
  assert.equal(title.cut, true, '名稱太長時要縮短顯示');
  assert.ok(title.width >= 60, '名稱至少要看得到開頭幾個字：' + JSON.stringify(title));
  assert.ok(title.height < 40, '名稱只佔一行：' + JSON.stringify(title));
  noErrors(a);
});

test('頁首的標示換字時位置不動：手機、平板、電腦寬度都一樣（1.13.8）', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板', { width: 360, height: 640 });
  await waitVisible(a, '#gpsChip');
  await waitVisible(a, '#syncChip');
  for (const width of [360, 412, 599, 600, 768, 1280]) {
    await a.setViewportSize({ width: width, height: 800 });
    // 只換字和顏色（平常由定位、同步、今日的營業額來換），量每一個標示的左邊、右邊和上下。
    const seen = await a.evaluate(() => {
      const el = (id) => document.getElementById(id);
      const box = () => ['appTitle', 'modeChip', 'gpsChip', 'syncChip', 'todayChip', 'main'].map((id) => {
        const r = el(id).getBoundingClientRect();
        return id + ' ' + [r.left, r.right, r.top, r.bottom].map((n) => Math.round(n * 10) / 10).join(',');
      }).join(' | ');
      const inside = (id, textId) => {
        const t = el(textId).getBoundingClientRect();
        return t.width > 0 && t.left >= 0 && t.right <= window.innerWidth;
      };
      const overlap = () => {
        const g = el('gpsChipText').getBoundingClientRect(), s = el('syncChipText').getBoundingClientRect(), d = el('todayChip').getBoundingClientRect();
        return g.right > s.left || s.right > d.left || el('todayTotal').getBoundingClientRect().right > d.right;
      };
      const out = [];
      const gps = [['定位中', ''], ['已定位', 'ok'], ['未允許', 'bad'], ['無定位', 'bad']];
      const syncs = [['同步中', ''], ['已同步', 'ok'], ['離線', ''], ['待上傳 1', ''], ['待上傳 128', ''], ['同步失敗', 'bad'], ['裝置已停用', 'bad']];
      for (const g of gps) for (const s of syncs) for (const total of ['$0', '$12,345', '$128,000', '$1,234,567']) {
        el('gpsChip').className = 'gps-chip ' + g[1];
        el('gpsChipText').textContent = g[0];
        el('syncChip').className = 'sync-chip ' + s[1];
        el('syncChipText').textContent = s[0];
        el('todayTotal').textContent = total;
        el('todayChip').classList.toggle('long', total.length > 8);   // 和 app.js 的 refreshToday 一樣
        out.push({ say: g[0] + '／' + s[0] + '／' + total, box: box(), ok: inside('gpsChip', 'gpsChipText') && inside('syncChip', 'syncChipText') && !overlap() });
      }
      return out;
    });
    for (const one of seen) {
      assert.equal(one.box, seen[0].box, '寬 ' + width + '，' + one.say + '：位置和「' + seen[0].say + '」不同');
      assert.ok(one.ok, '寬 ' + width + '，' + one.say + '：字超出畫面或疊到旁邊');
    }
  }
  noErrors(a);
});

// ---------- 紀錄頁的清單直接顯示結帳裝置（1.4.4）----------

// 紀錄頁清單上，單號是 no 的那一列寫的結帳裝置；沒有寫回 null。
async function rowDeviceOf(page, no) {
  await openTab(page, 'sales');
  const row = page.locator('#salesList .row', { hasText: no });
  await row.waitFor({ timeout: 8000 });
  const el = row.locator('.row-device');
  return (await el.count()) === 0 ? null : el.textContent();
}

test('紀錄頁的清單直接顯示結帳裝置：自己結的、別台結的各寫各的名稱；還沒連結時結的那一筆不顯示', async () => {
  const cloud = manualCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  const early = await sell(a, TOTE);
  assert.equal(await rowDeviceOf(a, early), null);

  const check = await applyAndWait(a, '櫃台平板');
  tickByCheck(cloud, check);
  await a.locator('#btnSyncLinkGo').click();
  await waitHidden(a, '#dlgSyncLink');
  await waitChip(a, '已同步');
  const no = await sell(a, TOTE);
  assert.equal(await rowDeviceOf(a, no), '櫃台平板');
  assert.equal(await rowDeviceOf(a, early), null);
  await syncNow(a);

  const b = await h.open(PHONE, [], { cloud });
  const check2 = await applyAndWait(b, '倉庫手機');
  tickByCheck(cloud, check2);
  await b.locator('#btnSyncLinkGo').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  assert.equal(await rowDeviceOf(b, no), '櫃台平板');
  assert.equal(await rowDeviceOf(b, early), null);
  const no2 = await sell(b, TOTE);
  assert.equal(await rowDeviceOf(b, no2), '倉庫手機');
  noErrors(a);
  noErrors(b);
});

test('紀錄頁的清單在寬 360 的手機上、裝置名稱 20 個字、交易已作廢：金額完整、名稱換行不超出、不能橫向捲動', async () => {
  const cloud = manualCloud();
  const long = '一二三四五六七八九十一二三四五六七八九十';
  const a = await linkedAs(cloud, long, { width: 360, height: 640 });
  const no = await sell(a, TOTE);
  await openTab(a, 'sales');
  await a.locator('#salesList .row', { hasText: no }).click();
  await waitVisible(a, '#dlgSale');
  await a.locator('#btnSaleVoid').click();
  await waitVisible(a, '#dlgConfirm');
  await a.locator('#btnConfirmOk').click();
  await a.waitForFunction(() => !!document.querySelector('#salesList .row.voided'), null, { timeout: 8000 });
  if (await a.locator('#dlgSale').isVisible()) await a.locator('#btnSaleClose').click();
  await waitHidden(a, '#dlgSale');
  assert.equal(await rowDeviceOf(a, no), long);
  const box = await a.evaluate(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const row = document.querySelector('#salesList .row');
    const price = row.querySelector('.row-price');
    const device = row.querySelector('.row-device');
    return {
      sideways: document.documentElement.scrollWidth > window.innerWidth,
      row: rect(row), price: rect(price), device: rect(device), text: rect(row.querySelector('.row-text')),
      priceCut: price.scrollWidth > price.clientWidth,
      deviceCut: device.scrollWidth > device.clientWidth
    };
  });
  assert.equal(box.sideways, false, '頁面不能橫向捲動');
  assert.ok(box.price.right <= 360 && box.price.left >= box.text.right, '金額要完整、不和左邊的字疊在一起：' + JSON.stringify(box));
  assert.equal(box.priceCut, false);
  assert.ok(box.device.left >= box.text.left - 1 && box.device.right <= box.text.right + 1, '裝置名稱超出文字那一塊：' + JSON.stringify(box));
  assert.equal(box.deviceCut, false, '裝置名稱要完整看得到（換行）');
  noErrors(a);
});

// ---------- 交易記下是哪一台結帳的 ----------

// 打開紀錄頁第一筆（最新的）交易的明細，回傳「結帳裝置」那一行的字；沒有那一行回 null。
async function deviceLineOf(page, no) {
  await openTab(page, 'sales');
  await page.locator('#salesList .row', { hasText: no }).click();
  await waitVisible(page, '#dlgSale');
  await waitText(page, '#saleNo', no);
  // 沒有記的時候那一行要整個收起來（不是留一行空白）。
  const hidden = await page.evaluate(() => document.querySelector('#saleDevice').hidden);
  const text = hidden ? null : await textOf(page, '#saleDevice');
  await page.locator('#btnSaleClose').click();
  await waitHidden(page, '#dlgSale');
  return text;
}

async function downloadCsv(page, kind) {
  await openTab(page, 'more');
  await page.locator('#exportRange [data-range="all"]').click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-export="' + kind + '"]').click()
  ]);
  const text = (await readFile(await file.path())).toString('utf8');
  return text.slice(1).split('\r\n').filter((l) => l !== '').map((l) => l.split(','));
}

test('每一筆交易記下是哪一台結帳的：明細顯示「結帳裝置」，試算表的摘要、另一台的紀錄頁、匯出的 CSV 都看得到', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  const no = await sell(a, TOTE);
  assert.equal(no, today() + '-A0001');
  assert.equal((await dbSales(a))[0].deviceName, '櫃台平板');
  assert.equal(await deviceLineOf(a, no), '結帳裝置 櫃台平板');
  // 傳到雲端：試算表那一列的摘要寫出是哪一台。
  await syncNow(a);
  const saleRow = cloud.rows.find((r) => r[3] === 'sale');
  assert.equal(saleRow[7], no + ' $350（櫃台平板）');

  // 第二台：看得到第一台那筆是誰結的；自己結的記自己的名稱。
  const b = await h.open(PHONE, [], { cloud });
  const check = await applyAndWait(b, '倉庫手機');
  tickByCheck(cloud, check);
  await b.locator('#btnSyncLinkGo').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '已同步');
  assert.equal(await deviceLineOf(b, no), '結帳裝置 櫃台平板');
  const no2 = await sell(b, TOTE);
  assert.equal(no2, today() + '-B0001');
  assert.equal(await deviceLineOf(b, no2), '結帳裝置 倉庫手機');

  // 匯出的 CSV：最後一欄是「裝置名稱」。
  const list = await downloadCsv(b, 'list');
  assert.equal(list[0][list[0].length - 1], '裝置名稱');
  const byNo = {};
  list.slice(1).forEach((r) => { byNo[r[0]] = r[r.length - 1]; });
  assert.equal(byNo[no], '櫃台平板');
  assert.equal(byNo[no2], '倉庫手機');
  const detail = await downloadCsv(b, 'detail');
  assert.equal(detail[0][detail[0].length - 1], '裝置名稱');
  assert.deepEqual(detail.slice(1).map((r) => r[r.length - 1]).sort(), ['倉庫手機', '櫃台平板']);
  noErrors(a);
  noErrors(b);
});

test('擁有人在試算表改名之後：之後的交易記新名稱，之前的交易維持當時的名稱', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  const first = await sell(a, TOTE);
  (await rowOfPage(cloud, a)).name = '門口那台';
  await syncNow(a);
  await waitText(a, '#syncDeviceName', '門口那台');
  const second = await sell(a, TOTE);
  assert.equal(await deviceLineOf(a, first), '結帳裝置 櫃台平板');
  assert.equal(await deviceLineOf(a, second), '結帳裝置 門口那台');
  noErrors(a);
});

test('沒有名稱的時候不記：沒連結的裝置、用以前的版本連結的裝置，交易明細沒有「結帳裝置」，CSV 那一欄留空', async () => {
  const cloud = oldCloud();
  const lone = await h.open(PHONE, [TOTE], { cloud });
  const no = await sell(lone, TOTE);
  assert.equal(Object.prototype.hasOwnProperty.call((await dbSales(lone))[0], 'deviceName'), false);
  assert.equal(await deviceLineOf(lone, no), null);
  const list = await downloadCsv(lone, 'list');
  assert.equal(list[0][list[0].length - 1], '裝置名稱');
  assert.equal(list[1][list[1].length - 1], '');
  // 用以前的版本、舊版小程式連結的裝置：有代號，沒有名稱。
  await linkByPaste(lone);
  await forgetName(lone);
  const linkedNo = await sell(lone, TOTE);
  assert.equal(linkedNo, today() + '-A0002');
  assert.equal(await deviceLineOf(lone, linkedNo), null);
  await syncNow(lone);
  assert.equal(cloud.rows.filter((r) => r[3] === 'sale').pop()[7], linkedNo + ' $350');
  noErrors(lone);
});

test('申請之後、還在等待核准時結的帳：也記下這台的名稱；核准連結後一起傳上去', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  const b = await h.open(PHONE, [TOTE], { cloud });
  const check = await applyAndWait(b, '倉庫手機');
  await b.locator('#btnSyncLinkHide').click();
  await waitHidden(b, '#dlgSyncLink');
  const no = await sell(b, TOTE);
  assert.equal(no, today() + '-0001', '還沒連結，單號沒有代號');
  assert.equal(await deviceLineOf(b, no), '結帳裝置 倉庫手機');
  noErrors(a);
  noErrors(b);
});

// ---------- 連結前一定要取名 ----------

test('申請連結一定要先取名：名稱欄先空著（灰字舉例），沒取不能按「申請連結」；旁邊寫明連結後不能改、交易會記下它', async () => {
  const cloud = manualCloud([4821]);
  const b = await h.open(PHONE, [], { cloud });
  await openTab(b, 'more');
  await b.locator('#syncCode').fill(CODE);
  await b.locator('#btnSyncLink').click();
  await waitVisible(b, '#dlgSyncLink');
  await b.waitForFunction(() => document.querySelector('#btnSyncLinkGo').textContent === '申請連結');
  assert.equal(await b.locator('#syncName').inputValue(), '');
  assert.match(await b.locator('#syncName').getAttribute('placeholder'), /櫃台平板/);
  assert.equal(await b.locator('#syncName').getAttribute('maxlength'), '20');
  const hint = await textOf(b, '#syncNameBox');
  assert.match(hint, /取一個好認的名稱/);
  assert.match(hint, /連結後不能改名/);
  assert.match(hint, /每一筆交易都會記下/);
  assert.equal(await b.locator('#btnSyncLinkGo').isDisabled(), true, '沒取名不能申請');
  // 只打空白不算。
  await b.locator('#syncName').fill('   ');
  assert.equal(await b.locator('#btnSyncLinkGo').isDisabled(), true);
  await b.locator('#syncName').press('Enter');
  await b.waitForTimeout(300);
  assert.equal(cloud.devices.length, 0, '沒取名時按 Enter 也不會送出申請');
  await b.locator('#syncName').fill('倉庫手機');
  assert.equal(await b.locator('#btnSyncLinkGo').isDisabled(), false);
  // 清掉又不能按。
  await b.locator('#syncName').fill('');
  assert.equal(await b.locator('#btnSyncLinkGo').isDisabled(), true);
  await b.locator('#syncName').fill('倉庫手機');
  await b.locator('#btnSyncLinkGo').click();
  await waitVisible(b, '#syncWaitBox');
  assert.equal(cloud.byCheck('4821').name, '倉庫手機');
  // 關掉再開：名稱不會偷偷帶出預設值。
  await b.locator('#btnSyncLinkCancel').click();
  await waitHidden(b, '#dlgSyncLink');
  await b.locator('#syncCode').fill(CODE);
  await b.locator('#btnSyncLink').click();
  await waitVisible(b, '#dlgSyncLink');
  await b.waitForFunction(() => document.querySelector('#btnSyncLinkGo').textContent === '申請連結');
  assert.equal(await b.locator('#syncName').inputValue(), '');
  noErrors(b);
});

test('用 QR 碼的網址開啟連結視窗：一樣要先取名才能申請', async () => {
  const cloud = manualCloud([4821]);
  const b = await h.open(PHONE, [], { cloud, url: h.url + '#link=' + CODE });
  await waitVisible(b, '#dlgSyncLink');
  await b.waitForFunction(() => document.querySelector('#btnSyncLinkGo').textContent === '申請連結');
  assert.equal(await b.locator('#syncName').inputValue(), '');
  assert.equal(await b.locator('#btnSyncLinkGo').isDisabled(), true);
  await b.locator('#syncName').fill('倉庫手機');
  await b.locator('#syncName').press('Enter');
  await waitVisible(b, '#syncWaitBox');
  assert.equal(cloud.byCheck('4821').name, '倉庫手機');
  noErrors(b);
});

test('小程式還是舊版時連結：取的名稱記在這台，「多台共用」看得到、交易也會記；小程式更新後拿這個名稱去認領，不是預設名稱', async () => {
  const cloud = oldCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await openTab(a, 'more');
  await a.locator('#syncCode').fill(CODE);
  await a.locator('#btnSyncLink').click();
  await apply(a, '櫃台平板');
  await waitHidden(a, '#dlgSyncLink');
  await waitChip(a, '已同步');
  await openTab(a, 'more');
  await waitVisible(a, '#syncNameRow');
  await waitText(a, '#syncDeviceName', '櫃台平板');
  // 舊版小程式的試算表沒有「裝置名稱」欄：這裡不會叫人去試算表改。
  assert.doesNotMatch(await textOf(a, '#syncNameRow'), /試算表/);
  assert.match(await textOf(a, '#syncNameRow'), /固定/);
  const no = await sell(a, TOTE);
  assert.equal(await deviceLineOf(a, no), '結帳裝置 櫃台平板');
  await syncNow(a);
  assert.equal(cloud.rows.filter((r) => r[3] === 'sale').pop()[7], no + ' $350（櫃台平板）');
  // 小程式更新成新版：認領時用的是當初取的名稱。
  cloud.upgrade();
  await sell(a, TOTE);
  await waitChip(a, '等待核准');
  const row = await rowOfPage(cloud, a);
  assert.equal(row.name, '櫃台平板');
  cloud.approve(row.id);
  await openTab(a, 'more');
  await a.locator('#btnSyncCheck').click();
  await waitChip(a, '已同步');
  await waitText(a, '#syncDeviceName', '櫃台平板');
  assert.match(await textOf(a, '#syncNameRow'), /擁有人.*試算表/);
  noErrors(a);
});

// ---------- 已連結的裝置不顯示「備份與還原」 ----------

test('沒連結的裝置：「更多」有「備份與還原」；申請了還在等核准時也有（資料還只在這台）', async () => {
  const cloud = manualCloud([4821]);
  const b = await h.open(PHONE, [TOTE], { cloud });
  await openTab(b, 'more');
  await waitVisible(b, '#backupSheet');
  assert.equal(await b.locator('#btnBackup').isVisible(), true);
  assert.equal(await b.locator('#btnRestore').isVisible(), true);
  assert.match(await textOf(b, '#backupInfo'), /尚未備份/);
  assert.match(await textOf(b, '#storageInfo'), /請定期下載備份檔|已設為長期保存/);
  await applyAndWait(b, '倉庫手機');
  await b.locator('#btnSyncLinkHide').click();
  await waitHidden(b, '#dlgSyncLink');
  await waitChip(b, '等待核准');
  assert.equal(await b.locator('#backupSheet').isVisible(), true, '還沒連結，資料只在這台');
  noErrors(b);
});

test('連結多台共用之後：「更多」不再顯示「備份與還原」，說明也不再叫人下載備份檔；重新整理後一樣；解除連結後又出現', async () => {
  const cloud = manualCloud();
  const a = await linkedAs(cloud, '櫃台平板');
  assert.equal(await a.locator('#backupSheet').isVisible(), false);
  assert.equal(await a.locator('#btnBackup').isVisible(), false);
  assert.equal(await a.locator('#btnRestore').isVisible(), false);
  const info = await textOf(a, '#storageInfo');
  assert.match(info, /Google 試算表裡也有一份/);
  assert.doesNotMatch(info, /備份檔/);
  // 其他區塊照常。
  assert.equal(await a.locator('#syncSheet').isVisible(), true);
  assert.equal(await a.locator('[data-export="list"]').isVisible(), true);
  await a.reload();
  await ready(a);
  await openTab(a, 'more');
  await waitText(a, '#syncDevice', 'A');
  assert.equal(await a.locator('#backupSheet').isVisible(), false);
  // 解除連結：資料又只在這台，備份與還原回來。
  await a.locator('#btnSyncUnlink').click();
  await waitVisible(a, '#dlgConfirm');
  await a.locator('#btnConfirmOk').click();
  await waitToast(a, '已解除連結');
  await waitVisible(a, '#backupSheet');
  assert.equal(await a.locator('#btnBackup').isVisible(), true);
  assert.match(await textOf(a, '#storageInfo'), /請定期下載備份檔|已設為長期保存/);
  assert.doesNotMatch(await textOf(a, '#storageInfo'), /Google 試算表/);
  noErrors(a);
});

test('小程式還是舊版時連結的裝置、被擁有人取消的裝置：一樣算已連結，不顯示「備份與還原」', async () => {
  const cloud = oldCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await linkByPaste(a);
  await openTab(a, 'more');
  await waitText(a, '#syncDevice', 'A');
  assert.equal(await a.locator('#backupSheet').isVisible(), false);
  assert.equal(await a.locator('#btnBackup').isVisible(), false);
  const other = manualCloud();
  const b = await linkedAs(other, '櫃台平板');
  other.revoke((await rowOfPage(other, b)).id);
  await b.locator('#btnSyncNow').click();
  await waitChip(b, '已取消連結');
  assert.equal(await b.locator('#backupSheet').isVisible(), false);
  assert.equal(await b.locator('#btnBackup').isVisible(), false);
  noErrors(a);
  noErrors(b);
});

