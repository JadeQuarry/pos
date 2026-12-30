// 多台共用：兩個獨立的瀏覽器環境當兩台裝置，送往 Google 的連線都交給假雲端。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER, B2G1, marked, ready, seedSales, seedPromos,
  scan, dbSales, dbProducts, textOf, waitText, waitCount, waitVisible, waitHidden, toastTexts, noErrors
} from './helpers.mjs';
import { createCloud } from '../mock-cloud.mjs';
import { formatLinkCode, endpointOf } from '../../js/sync-core.js';

// 測試用的假部署編號與假鑰匙。
const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const DAY = 24 * 60 * 60 * 1000;

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const newCloud = () => createCloud({ key: KEY, now: () => Date.now() });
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

// 在「更多 → 多台共用」貼上連結碼並連結。mode：這台和雲端都有資料時要選的做法。
async function linkByPaste(page, mode) {
  await openTab(page, 'more');
  await page.locator('#syncCode').fill(CODE);
  await page.locator('#btnSyncLink').click();
  await waitVisible(page, '#dlgSyncLink');
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('雲端') >= 0, null, { timeout: 8000 });
  if (mode) await page.locator('#syncMode [data-mode="' + mode + '"]').click();
  await page.locator('#btnSyncLinkGo').click();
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
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('雲端還沒有資料') >= 0);
  await page.locator('#btnSyncLinkCancel').click();
  await waitHidden(page, '#dlgSyncLink');
  assert.equal(await page.locator('#syncCode').inputValue(), CODE, '取消後還留著，方便再按一次');
  await openTab(page, 'checkout');
  await openTab(page, 'more');
  assert.equal(await page.locator('#syncCode').inputValue(), '');
  assert.equal(await page.locator('#syncChip').isVisible(), false);
});

test('連結碼格式對、鑰匙不對：確認視窗說明連不上的原因，不能按連結', async () => {
  const cloud = newCloud();
  const page = await h.open(PHONE, [], { cloud });
  await openTab(page, 'more');
  await page.locator('#syncCode').fill(formatLinkCode({ dep: DEP, key: 'wrongwrongwrongwrong' }));
  await page.locator('#btnSyncLink').click();
  await waitVisible(page, '#dlgSyncLink');
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('連結碼不對，或鑰匙已經重設') === 0, null, { timeout: 8000 });
  assert.match(await textOf(page, '#syncLinkInfo'), /POS 共用 → 顯示連結碼/);
  assert.equal(await page.locator('#btnSyncLinkGo').isDisabled(), true);
  await page.locator('#btnSyncLinkCancel').click();
  await waitHidden(page, '#dlgSyncLink');
  assert.equal(await page.locator('#syncChip').isVisible(), false);
  assert.equal(await page.evaluate(() => { const v = JSON.parse(localStorage.getItem('pos-sync') || 'null'); return !!(v && v.key); }), false);
});

// ---------- 連結 ----------

test('第一台貼連結碼連結：說明會上傳什麼；連結後標示「已同步」、代號 A，資料傳到雲端', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE, POUCH], { cloud });
  await openTab(a, 'more');
  await a.locator('#syncCode').fill('  ' + CODE + '  ');
  await a.locator('#btnSyncLink').click();
  await waitVisible(a, '#dlgSyncLink');
  await a.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('雲端還沒有資料') >= 0);
  assert.match(await textOf(a, '#syncLinkInfo'), /商品 2 項、交易 0 筆/);
  assert.equal(await a.locator('#syncMode').isVisible(), false);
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
  await b.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('雲端已經有資料') >= 0);
  assert.equal(await b.locator('#syncMode').isVisible(), false);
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
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('雲端還沒有資料') >= 0);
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
  await b.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('雲端已經有資料') >= 0);
  // 登記裝置成功，開始下載時連線斷掉
  const realHandle = cloud.handle;
  cloud.handle = (req) => { if (req && req.op === 'sync') throw new Error('斷線'); return realHandle(req); };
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
  await waitVisible(b, '#dlgSyncLink');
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
  await waitVisible(b, '#dlgSyncLink');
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
  assert.equal(await b.locator('#syncChip').isVisible(), false);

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
  await page.waitForFunction(() => document.querySelector('#syncLinkInfo').textContent.indexOf('雲端還沒有資料') >= 0);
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

test('一台開啟優惠、改店名，另一台同步後收銀頁套用同一個優惠、頁首換成新店名', async () => {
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
  await a.locator('#setShopName').fill('小店鋪');
  await a.locator('#btnShopSave').click();
  await waitChip(a, '已同步');
  await syncNow(a);

  await syncNow(b);
  await waitText(b, '#shopName', '小店鋪');
  await openTab(b, 'checkout');
  await waitVisible(b, '#cartPromo');
  await waitText(b, '#cartPromoName', '買二送一');
  await scan(b, TOTE.barcode);
  await scan(b, TOTE.barcode);
  await scan(b, TOTE.barcode);
  await waitText(b, '#cartPromoOff', '\u2212$350');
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

test('連結失效（鑰匙被重設）：標示「同步失敗」，點了說明要重新連結；資料還在', async () => {
  const { cloud, a } = await pair();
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

// ---------- 連結新裝置、解除連結 ----------

test('「連結新裝置」：顯示 QR 碼與連結碼，可以複製', async () => {
  const cloud = newCloud();
  const a = await h.open(PHONE, [TOTE], { cloud });
  await a.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await linkByPaste(a);
  await a.locator('#btnSyncShare').click();
  await waitVisible(a, '#dlgSyncShare');
  await waitText(a, '#syncShareCode', CODE);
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

test('鑰匙只存在這台的連結設定裡：備份檔、資料庫、CSV、畫面平常都看不到（審查重點 4）', async () => {
  const { a } = await pair();
  await sell(a, TOTE);
  await waitChip(a, '已同步');
  await openTab(a, 'more');
  const [file] = await Promise.all([a.waitForEvent('download'), a.locator('#btnBackup').click()]);
  const backup = (await readFile(await file.path())).toString('utf8');
  assert.equal(backup.indexOf(KEY), -1);
  assert.equal(backup.indexOf(DEP), -1);
  assert.equal(/dirty:|sync:/.test(backup), false);
  await a.locator('#exportRange [data-range="all"]').click();
  const [csv] = await Promise.all([a.waitForEvent('download'), a.locator('[data-export="detail"]').click()]);
  assert.equal((await readFile(await csv.path())).toString('utf8').indexOf(KEY), -1);
  const found = await a.evaluate(async (key) => {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('pos-db'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const all = (name) => new Promise((resolve) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => resolve(r.result); });
    const dump = JSON.stringify([await all('products'), await all('sales'), await all('meta')]);
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { if (localStorage.getItem(localStorage.key(i)).indexOf(key) >= 0) keys.push(localStorage.key(i)); }
    return { inDb: dump.indexOf(key) >= 0, storageKeys: keys, inPage: document.body.textContent.indexOf(key) >= 0, inUrl: location.href.indexOf(key) >= 0 };
  }, KEY);
  assert.deepEqual(found, { inDb: false, storageKeys: ['pos-sync'], inPage: false, inUrl: false });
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

test('已連結時不能還原備份；「清除全部資料」會先解除連結，雲端不受影響', async () => {
  const { cloud, a } = await pair();
  await openTab(a, 'more');
  let chooser = false;
  a.on('filechooser', () => { chooser = true; });
  await a.locator('#btnRestore').click();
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

