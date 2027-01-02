// 權限是「收銀」的裝置看得到什麼、按得到什麼，以及擁有人改權限之後畫面跟著換。
// SHOTS=資料夾 時順便存下畫面。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, routeCloud, scan, textOf, waitText, waitVisible, waitHidden, waitCount, toastTexts, PHONE, TOTE, POUCH, COASTER, NINETY } from './helpers.mjs';
import { createCloud } from '../mock-cloud.mjs';
import { formatLinkCode } from '../../js/sync-core.js';

const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3), key: KEY });
const SHOTS = process.env.SHOTS || '';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const tab = (page, name) => page.locator('#tabs [data-tab="' + name + '"]').click();
const shown = (page, selector) => page.locator(selector).first().isVisible();

async function shot(page, name) {
  if (!SHOTS) return;
  await page.evaluate(() => document.querySelectorAll('#toasts .toast').forEach((t) => t.remove()));
  await page.screenshot({ path: SHOTS + '/' + name + '.png' });
}

async function link(page, name) {
  await tab(page, 'more');
  await page.locator('#syncCode').fill(CODE);
  await page.locator('#btnSyncLink').click();
  await waitVisible(page, '#dlgSyncLink');
  await page.locator('#syncName').fill(name);
  await page.locator('#btnSyncLinkGo').click();
}

const linked = async (page) => { await waitHidden(page, '#dlgSyncLink'); await waitText(page, '#syncChipText', '已同步'); };

async function sync(page) {
  await tab(page, 'more');
  await page.evaluate(() => document.querySelectorAll('#toasts .toast').forEach((t) => t.remove()));
  await page.locator('#btnSyncNow').click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some((t) => t.textContent === '同步完成'));
}

async function sell(page, product) {
  await tab(page, 'checkout');
  await scan(page, product.barcode);
  await waitCount(page, '#cartLines .line', 1);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
}

// 管理的手機（商品、優惠、公司、一筆批發和一筆零售）已經連上；自動核准，第一台先選成管理。
async function shop() {
  const cloud = createCloud({ key: KEY, now: () => Date.now(), approve: 'manual', roles: true });
  const boss = await h.open(PHONE, [Object.assign({}, TOTE, { vendorPrices: { v1: 200 } }), POUCH, COASTER]);
  await routeCloud(boss, cloud);
  await boss.evaluate(async (promo) => {
    const { openStore } = await import('./js/store.js');
    const store = await openStore();
    await store.savePromo(promo);
    await store.setActivePromo(promo.id);
    await store.saveVendor({ id: 'v1', name: '阿明商行' });
  }, NINETY);
  await boss.reload();
  await link(boss, '老闆手機');
  await waitVisible(boss, '#syncWaitBox');
  cloud.setRole(cloud.devices[0].id, '管理');
  cloud.approve(cloud.devices[0].id);
  await boss.locator('#btnSyncLinkGo').click();
  await linked(boss);
  return { cloud, boss };
}

async function addStaff(cloud, products) {
  const page = await h.open(PHONE, products || []);
  await routeCloud(page, cloud);
  await link(page, '公司手機');
  await waitVisible(page, '#syncWaitBox');
  const row = cloud.devices[cloud.devices.length - 1];
  cloud.approve(row.id);
  await page.locator('#btnSyncLinkGo').click();
  return { page, id: row.id };
}

test('收銀的手機：只有收銀、紀錄、更多；零售照常結帳、優惠照算；管理的按鍵都不在；紀錄只有自己今天的', async () => {
  const { cloud, boss } = await shop();
  await sell(boss, POUCH);
  await sync(boss);
  const { page } = await addStaff(cloud);
  await linked(page);
  await shot(page, '更多');
  assert.equal(await shown(page, '#syncOn'), true);
  assert.equal(await textOf(page, '#syncRole'), '收銀');
  for (const gone of ['#syncRoleNote', '#syncNameNote', '#syncRowsLeft']) assert.equal(await shown(page, gone), false, gone);
  // 使用說明：有收銀自己的一段，做不到的事不寫。
  await page.evaluate(() => document.querySelectorAll('.help details').forEach((d) => { d.open = true; }));
  const help = await page.locator('.help').innerText();
  assert.match(help, /收銀可以做什麼[\s\S]*各台/);
  for (const word of ['自訂品項', '調整位置', '批發', '專案價', '庫存', '建檔時', '備份檔']) assert.equal(help.includes(word), false, word);
  await page.locator('#cashierHelp').scrollIntoViewIfNeeded();
  await shot(page, '說明');
  await page.evaluate(() => document.querySelectorAll('.help details').forEach((d) => { d.open = false; }));
  for (const gone of ['#saleMode', '#promoSheet', '#vendorSheet', '#exportRange', '#btnWipe', '#btnSyncShare', '#btnSyncUnlink', '#modeChip', '#modeMenu', '#tabs [data-tab="products"]', '#syncRows']) {
    assert.equal(await shown(page, gone), false, gone);
  }

  await tab(page, 'checkout');
  await scan(page, TOTE.barcode);
  await waitCount(page, '#cartLines .line', 1);
  await shot(page, '收銀');
  assert.equal(await textOf(page, '#cartTotal'), '$315', '優惠照算');
  for (const gone of ['#btnCustom', '#btnPromo', '#btnShip', '#wsBar', 'button.line-price']) assert.equal(await shown(page, gone), false, gone);
  await page.locator('#btnPick').click();
  await waitVisible(page, '#dlgPicker');
  assert.equal(await shown(page, '#btnArrange'), false);
  assert.equal(await page.locator('#dlgPicker .tile-stock').count(), 0, '收銀看不到庫存');
  await shot(page, '選商品');
  await page.locator('#btnPickerDone').click();
  await page.locator('#btnClear').click();
  await page.locator('#btnConfirmOk').click();
  await waitCount(page, '#cartLines .line', 0);
  await scan(page, '4719999999999');
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast')).some((t) => t.textContent.includes('請管理的裝置建檔')));
  assert.equal(await shown(page, '#dlgProduct'), false);

  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  assert.equal(await shown(page, '#btnPayCut'), true, '收銀也能折讓');
  await page.locator('#btnPayCancel').click();
  await page.locator('#btnClear').click();
  await page.locator('#btnConfirmOk').click();
  await waitCount(page, '#cartLines .line', 0);

  await sell(page, TOTE);
  await tab(page, 'sales');
  await waitCount(page, '#salesList .row', 1);
  assert.equal(await textOf(page, '#salesTodayOnly'), '這台今天的零售。');
  assert.equal(await textOf(page, '#sumTotal'), '$315');
  assert.equal(await textOf(page, '#todayTotal'), '$315');
  for (const gone of ['#salesWsPane', '#btnDayPrev', '#salesDay', '#salesDate', '#salesCustom']) assert.equal(await shown(page, gone), false, gone);
  await shot(page, '紀錄');
  await page.locator('#salesWho [data-who="all"]').click();
  await waitCount(page, '#salesList .row', 2);
  assert.match(await textOf(page, '#salesTodayOnly'), /每一台今天的零售/);
  assert.equal(await textOf(page, '#sumTotal'), '$1,107', '315 加上老闆手機的 792');
  assert.equal(await textOf(page, '#todayTotal'), '$315', '最上面的還是這台的');
  assert.match(await textOf(page, '#salesList'), /老闆手機/);
  await shot(page, '各台');
  await page.locator('#salesList .row-main', { hasText: '老闆手機' }).click();
  await waitVisible(page, '#dlgSale');
  assert.equal(await shown(page, '#btnSaleVoid'), false);
  assert.match(await textOf(page, '#saleItems'), /束口收納袋/);
  await shot(page, '別台明細');
  await page.locator('#btnSaleClose').click();
  await page.locator('#salesWho [data-who="mine"]').click();
  await waitCount(page, '#salesList .row', 1);
  await page.locator('#salesList .row-main').click();
  await waitVisible(page, '#dlgSale');
  assert.equal(await shown(page, '#btnSaleVoid'), false);
  await shot(page, '明細');
  await page.locator('#btnSaleClose').click();

  await sync(page);
  await sync(boss);
  await tab(boss, 'sales');
  await waitCount(boss, '#salesList .row', 2);
  assert.equal(await shown(boss, '#salesWho'), false);
  assert.equal(await shown(boss, '#salesTodayOnly'), false);
});

test('這台本來有資料：說明收銀只能用雲端的，不能選合併', async () => {
  const { cloud } = await shop();
  const { page } = await addStaff(cloud, [COASTER]);
  await waitVisible(page, '#syncModeBox');
  assert.match(await textOf(page, '#syncLinkInfo'), /權限是「收銀」/);
  assert.equal(await shown(page, '#syncMode [data-mode="merge"]'), false);
  await page.locator('#btnSyncLinkGo').click();
  await page.locator('#btnConfirmOk').click();
  await linked(page);
  assert.equal(await page.evaluate(() => document.body.classList.contains('cashier')), true);
});

test('擁有人改權限：正停在商品頁、批發模式的手機，下一次同步就變成收銀；改回管理又都回來；重新開啟維持一樣', async () => {
  const { cloud, boss } = await shop();
  await tab(boss, 'more');
  await tab(boss, 'checkout');
  await scan(boss, POUCH.barcode);
  await waitCount(boss, '#cartLines .line', 1);
  await boss.locator('#btnCustom').click();
  await waitVisible(boss, '#dlgCustom');
  await boss.locator('#customPad button', { hasText: /^5$/ }).click();
  await boss.locator('#btnCustomAdd').click();
  await waitCount(boss, '#cartLines .line', 2);
  await boss.locator('#btnCustom').click();   // 視窗開著的時候被改成收銀
  await waitVisible(boss, '#dlgCustom');
  await boss.evaluate(() => document.querySelector('#saleMode [data-mode="wholesale"]').click());
  cloud.setRole(cloud.devices[0].id, '收銀');
  await boss.evaluate(() => document.querySelector('#tabs [data-tab="products"]').click());
  await boss.evaluate(() => document.querySelector('#modeChip').click());   // 零售／批發的選單也開著
  await boss.evaluate(() => window.dispatchEvent(new Event('online')));
  await boss.waitForFunction(() => document.body.classList.contains('cashier'));
  await waitVisible(boss, '#view-checkout');
  await waitHidden(boss, '#dlgCustom');
  await waitHidden(boss, '#modeMenu');
  await waitVisible(boss, '#btnPay');
  await waitCount(boss, '#cartLines .line', 1);
  assert.ok((await toastTexts(boss)).some((t) => t.includes('權限是「收銀」')));
  await boss.reload();
  await waitVisible(boss, '#btnPay');
  await waitCount(boss, '#cartLines .line', 1);
  assert.equal(await shown(boss, '#tabs [data-tab="products"]'), false);

  cloud.setRole(cloud.devices[0].id, '管理');
  await boss.evaluate(() => window.dispatchEvent(new Event('online')));
  await boss.waitForFunction(() => !document.body.classList.contains('cashier'));
  await tab(boss, 'more');
  await waitText(boss, '#vendorCount', '1 家');
  assert.equal(await shown(boss, '#syncRole'), true);
  await waitText(boss, '#syncRole', '管理');
  assert.match(await textOf(boss, '#syncRoleNote'), /什麼都能做/);
  assert.equal(await shown(boss, '#cashierHelp'), false);
  await boss.locator('#syncRole').scrollIntoViewIfNeeded();
  await shot(boss, '管理的更多');
});
