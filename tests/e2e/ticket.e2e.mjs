// 號碼牌：一個裝置只給一支手機用。真的瀏覽器跑 App，送往 Google 的連線交給假雲端。
// 「複製的手機」：把第一個瀏覽器環境存的連結設定與號碼牌，在第二個環境載入 App 之前原樣放進去。
// 「過了 5 分鐘」：把假雲端那一台號碼牌記錄裡的時間往前改（雲端和瀏覽器的時鐘不動，免得 App 以為時間不準）。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TOTE, ready, scan, textOf, waitText, waitCount, waitVisible, waitHidden, toastTexts, noErrors
} from './helpers.mjs';
import { createCloud } from '../mock-cloud.mjs';
import { formatLinkCode } from '../../js/sync-core.js';

const DEP = 'AKfycb' + 'x1B2c3D4e5F6g7H8i9J0'.repeat(3);
const KEY = 'testkeyTESTKEY0123456789';
const CODE = formatLinkCode({ dep: DEP, key: KEY });
const MIN = 60 * 1000;
const today = () => { const d = new Date(); return '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); };

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

async function openTab(page, name) {
  await page.locator('#tabs [data-tab="' + name + '"]').click();
  await waitVisible(page, '#view-' + name);
}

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

const clearToasts = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).forEach(t => t.remove()));

// 按「立即同步」並等它做完。
async function syncNow(page) {
  await openTab(page, 'more');
  await clearToasts(page);
  await page.locator('#btnSyncNow').click();
  await waitToast(page, '同步完成');
}

async function sell(page, product) {
  await openTab(page, 'checkout');
  await scan(page, product.barcode);
  await waitCount(page, '#cartLines .line', 1);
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

// 擁有人照核對碼在試算表那一列打勾。
function tickByCheck(cloud, check) {
  const row = cloud.byCheck(check);
  assert.ok(row, '裝置分頁沒有核對碼 ' + check + ' 的列');
  cloud.approve(row.id);
  return row;
}

// 第一支手機申請、被核准、連結好（名稱「櫃台手機」，代號 A）。
async function firstPhone(cloud) {
  const a = await h.open(PHONE, [TOTE], { cloud });
  await openTab(a, 'more');
  await a.locator('#syncCode').fill(CODE);
  await a.locator('#btnSyncLink').click();
  await waitVisible(a, '#dlgSyncLink');
  await a.locator('#syncName').fill('櫃台手機');
  await a.waitForFunction(() => !document.querySelector('#btnSyncLinkGo').disabled, null, { timeout: 8000 });
  await a.locator('#btnSyncLinkGo').click();
  await waitVisible(a, '#syncWaitBox');
  tickByCheck(cloud, await textOf(a, '#syncCheck'));
  await a.locator('#btnSyncLinkGo').click();          // 重新檢查
  await waitHidden(a, '#dlgSyncLink');
  await waitChip(a, '已同步');
  return a;
}

// 第二支手機：連結設定與號碼牌是從第一支整份複製來的（資料庫是空的）。
async function cloneOf(cloud, a) {
  const saved = await a.evaluate(() => ({ sync: localStorage.getItem('pos-sync'), ticket: localStorage.getItem('pos-sync-ticket') }));
  assert.ok(saved.sync && saved.ticket, '第一支有連結設定與號碼牌');
  // 只在這個分頁第一次載入時放進去（之後重新整理不會再蓋掉）。
  const script = 'if (!sessionStorage.getItem("cloned")) { sessionStorage.setItem("cloned", "1"); ' +
    'localStorage.setItem("pos-sync", ' + JSON.stringify(saved.sync) + '); localStorage.setItem("pos-sync-ticket", ' + JSON.stringify(saved.ticket) + '); }';
  const b = await h.open(PHONE, [], { cloud, initScript: { content: script } });
  await waitChip(b, '已同步');
  return b;
}

// 兩支手機共用一個身分，一路同步到被發現：兩支的頁首都顯示「裝置已停用」。回傳 { cloud, a, b, id }。
async function clashed(picks) {
  const cloud = createCloud({ key: KEY, now: () => Date.now(), picks: picks || [1111, 2222] });
  const a = await firstPhone(cloud);
  const id = await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).deviceId);
  const first = await a.evaluate((key) => JSON.parse(localStorage.getItem('pos-sync-ticket'))[key].t, id);
  assert.match(first, /^ticket\d{12}$/);
  const b = await cloneOf(cloud, a);
  assert.equal(cloud.dups.length, 0, '還沒換號，分不出來');
  cloud.tickets[id].at -= 5 * MIN;
  await syncNow(a);                                   // 原本那支拿到新的號碼牌
  await syncNow(b);                                   // 複製的那支帶舊的來，又換了一張
  assert.equal(cloud.dups.length, 0);
  await openTab(a, 'more');
  await clearToasts(a);
  await a.locator('#btnSyncNow').click();             // 原本那支手上的已經作廢
  await waitChip(a, '裝置已停用');
  await waitToast(a, '同時有兩支手機在用');
  await openTab(b, 'more');
  await clearToasts(b);
  await b.locator('#btnSyncNow').click();
  await waitChip(b, '裝置已停用');
  return { cloud, a, b, id };
}

test('複製的手機：換號之後兩支都顯示「裝置已停用」、照常結帳；留下來的那支換新的身分重新申請，核准後拿到新的代號、補傳、接著用', async () => {
  const { cloud, a, b, id } = await clashed();
  assert.equal(cloud.devices[0].ok, false, '試算表上的勾被拿掉');
  assert.equal(cloud.dups.length, 1);
  assert.equal(cloud.flagged[id], true);

  // 停用時的畫面：說明、能按的鍵。
  await openTab(a, 'more');
  await waitVisible(a, '#syncGate');
  assert.match(await textOf(a, '#syncGate'), /同時有兩支手機在用[\s\S]*已經把它停用[\s\S]*商品與交易都還在[\s\S]*換新的身分重新申請[\s\S]*把這一台的勾打回去/);
  assert.equal(await a.locator('#btnSyncNow').isVisible(), false);
  assert.equal(await a.locator('#btnSyncShare').isVisible(), false);
  assert.equal(await a.locator('#btnSyncCheck').isVisible(), true);
  assert.equal(await a.locator('#btnSyncRenew').isVisible(), true);
  assert.equal(await a.locator('#btnSyncUnlink').isVisible(), true);
  assert.equal(await textOf(a, '#syncDevice'), 'A');
  await clearToasts(a);
  await a.locator('#btnSyncCheck').click();
  await waitToast(a, '還是停用的狀態');

  // 照常結帳，資料留在這台。
  const rows = cloud.rows.length;
  assert.equal(await sell(a, TOTE), today() + '-A0001');
  await waitChip(a, '裝置已停用');
  await openTab(a, 'more');
  await waitText(a, '#syncPending', '1 筆');
  assert.match(await textOf(a, '#syncGate'), /有 1 筆還沒上傳/);
  assert.equal(cloud.rows.length, rows);

  // 換新的身分重新申請。
  await a.locator('#btnSyncRenew').click();
  await waitVisible(a, '#dlgSyncRenew');
  assert.equal(await a.locator('#btnSyncRenewGo').isDisabled(), true, '還沒貼連結碼不能按');
  await a.locator('#syncRenewCode').fill('不是連結碼');
  await a.locator('#btnSyncRenewGo').click();
  await waitText(a, '#syncRenewNote', '連結碼不對。請整段複製貼上，開頭是 POS1.');
  assert.equal(cloud.devices.length, 1);
  await a.locator('#syncRenewCode').fill(CODE);
  await clearToasts(a);
  await a.locator('#btnSyncRenewGo').click();
  await waitHidden(a, '#dlgSyncRenew');
  await waitChip(a, '等待核准');
  await waitToast(a, '已經用新的身分送出申請，核對碼 2222');
  await waitToast(a, '（代號 A）刪掉');
  assert.equal((await toastTexts(a)).filter((t) => t.indexOf('核對碼 2222') >= 0).length, 1, '只提示一次（不會同時跳出兩則講同一件事的提示）');
  assert.equal(await a.locator('#syncRenewCode').inputValue(), '', '連結碼不留在欄位裡');
  assert.match(await textOf(a, '#syncGate'), /核對碼 2222[\s\S]*有 1 筆還沒上傳/);
  assert.equal(await a.locator('#btnSyncRenew').isVisible(), false);
  assert.equal(cloud.devices.length, 2);
  assert.equal(cloud.devices[1].name, '櫃台手機');
  assert.equal(cloud.devices[1].ok, false);
  assert.equal(cloud.devices[0].ok, false, '舊的那一列還是沒打勾');

  // 擁有人核准新的那一列。
  tickByCheck(cloud, '2222');
  await clearToasts(a);
  await a.locator('#btnSyncCheck').click();
  await waitChip(a, '已同步');
  await waitText(a, '#syncDevice', 'B');
  await waitText(a, '#syncPending', '0 筆');
  assert.ok(cloud.rows.length > rows, '停用時的那一筆交易補傳了');
  assert.equal(cloud.docAt(cloud.rows.length).dev, 'B');
  assert.equal(await sell(a, TOTE), today() + '-B0002');

  // 這台存的身分換了；號碼牌只留新身分的那一張。
  const now = await a.evaluate(() => ({ sync: JSON.parse(localStorage.getItem('pos-sync')), ticket: JSON.parse(localStorage.getItem('pos-sync-ticket')) }));
  assert.notEqual(now.sync.deviceId, id);
  assert.deepEqual(Object.keys(now.ticket), [now.sync.deviceId]);
  assert.equal('invite' in now.sync, false, '核准之後連結碼不留在這台');

  // 複製的那支還是停用。
  await openTab(b, 'more');
  await clearToasts(b);
  await b.locator('#btnSyncCheck').click();
  await waitToast(b, '還是停用的狀態');
  await waitChip(b, '裝置已停用');
  noErrors(a);
  noErrors(b);
});

test('擁有人把勾打回去：先檢查的那支恢復同步；另一支還在用，一檢查兩支又一起停用。之後用掃 QR 碼開啟的連結碼換新的身分', async () => {
  const { cloud, a, b, id } = await clashed([1111, 3333]);
  cloud.approve(id);
  await openTab(a, 'more');
  await clearToasts(a);
  await a.locator('#btnSyncCheck').click();
  await waitChip(a, '已同步');
  await waitToast(a, '恢復同步');
  assert.equal(cloud.flagged[id], undefined, '試算表那一格的提示清掉了');
  assert.equal(await a.locator('#btnSyncRenew').isVisible(), false);
  assert.equal(await a.locator('#btnSyncNow').isVisible(), true);

  // 另一支還開著：它一檢查，雲端又發現了。
  await openTab(b, 'more');
  await clearToasts(b);
  await b.locator('#btnSyncCheck').click();
  await waitToast(b, '還是停用的狀態');
  assert.equal(cloud.devices[0].ok, false);
  assert.equal(cloud.dups.length, 2);
  await openTab(a, 'more');
  await clearToasts(a);
  await a.locator('#btnSyncNow').click();
  await waitChip(a, '裝置已停用');

  // 用相機掃連結用的 QR 碼，會用「…#link=連結碼」開啟 POS：停用的裝置直接跳出換新身分的視窗，連結碼已經帶進去。
  await a.evaluate((code) => { location.hash = '#link=' + code; }, CODE);
  await waitVisible(a, '#dlgSyncRenew');
  assert.equal(await a.locator('#syncRenewCode').inputValue(), CODE);
  assert.equal(await a.evaluate(() => location.hash), '', '連結碼不留在網址上');
  assert.equal(await a.locator('#btnSyncRenewGo').isDisabled(), false);
  await a.locator('#btnSyncRenewGo').click();
  await waitHidden(a, '#dlgSyncRenew');
  await waitChip(a, '等待核准');
  tickByCheck(cloud, '3333');
  await a.locator('#btnSyncCheck').click();
  await waitChip(a, '已同步');
  await waitText(a, '#syncDevice', 'B');
  noErrors(a);
  noErrors(b);
});

test('「換新的身分」的視窗開著時，擁有人把勾打回去：這台一問到就自己恢復，視窗跟著關掉（不用換了），連結碼不留在欄位裡', async () => {
  const { cloud, a, id } = await clashed([1111, 5555]);
  const rows = cloud.devices.length;
  await openTab(a, 'more');
  await a.locator('#btnSyncRenew').click();
  await waitVisible(a, '#dlgSyncRenew');
  await a.locator('#syncRenewCode').fill(CODE);
  cloud.approve(id);
  await clearToasts(a);
  // 回到 App、網路恢復時會馬上問一次雲端（平常是每分鐘問一次）。
  await a.evaluate(() => { window.dispatchEvent(new Event('online')); });
  await waitHidden(a, '#dlgSyncRenew');
  await waitToast(a, '恢復同步');
  await waitChip(a, '已同步');
  assert.equal(await a.locator('#syncRenewCode').inputValue(), '');
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).deviceId), id, '還是原本的身分');
  assert.equal(cloud.devices.length, rows, '試算表沒有多出一列');
  noErrors(a);
});

test('按下「申請」的那一刻擁有人剛好把勾打回去（這台正在問雲端，回應還在路上）：不換了，視窗關掉並說明，只提示一次', async () => {
  const { cloud, a, id } = await clashed([1111, 6666]);
  const rows = cloud.devices.length;
  await openTab(a, 'more');
  await a.locator('#btnSyncRenew').click();
  await waitVisible(a, '#dlgSyncRenew');
  await a.locator('#syncRenewCode').fill(CODE);
  cloud.approve(id);
  let release;
  cloud.hold = new Promise((resolve) => { release = resolve; });
  const asked = cloud.requests.length;
  await a.evaluate(() => { window.dispatchEvent(new Event('online')); });
  for (let n = 0; n < 80 && cloud.requests.length === asked; n++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(cloud.requests.length, asked + 1, '這台正在問雲端');
  await clearToasts(a);
  await a.locator('#btnSyncRenewGo').click();
  await a.waitForFunction(() => document.querySelector('#syncRenewNote').textContent.indexOf('申請中') >= 0, null, { timeout: 8000 });
  cloud.hold = null;
  release();
  await waitHidden(a, '#dlgSyncRenew');
  await waitToast(a, '不用換新的身分');
  await waitChip(a, '已同步');
  assert.equal((await toastTexts(a)).length, 1, JSON.stringify(await toastTexts(a)));
  assert.equal(await a.locator('#syncRenewCode').inputValue(), '');
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).deviceId), id, '還是原本的身分');
  assert.equal(cloud.devices.length, rows, '沒有送出新的申請');
  assert.equal(await a.locator('#btnSyncRenew').isVisible(), false);
  noErrors(a);
});

test('同一個瀏覽器開兩個分頁（同一支手機的兩個畫面）：輪流同步、換了好幾次號碼牌，都不會被當成兩支手機', async () => {
  const cloud = createCloud({ key: KEY, now: () => Date.now(), picks: [1111] });
  const one = await firstPhone(cloud);
  const id = await one.evaluate(() => JSON.parse(localStorage.getItem('pos-sync')).deviceId);
  const two = await one.context().newPage();
  two.errors = [];
  two.on('pageerror', function (e) { two.errors.push('pageerror: ' + e.message); });
  two.on('console', function (m) { if (m.type() === 'error') two.errors.push('console: ' + m.text()); });
  await two.goto(h.url);
  await ready(two);
  await waitChip(two, '已同步');
  const seen = {};
  for (let round = 0; round < 3; round++) {
    cloud.tickets[id].at -= 5 * MIN;
    await syncNow(one);
    await syncNow(two);
    cloud.tickets[id].at -= 5 * MIN;
    await syncNow(two);
    await syncNow(one);
    seen[await one.evaluate((key) => JSON.parse(localStorage.getItem('pos-sync-ticket'))[key].t, id)] = true;
  }
  assert.equal(Object.keys(seen).length, 3, '號碼牌真的一直在換');
  assert.equal(cloud.dups.length, 0);
  assert.equal(cloud.devices[0].ok, true);
  await waitChip(one, '已同步');
  await waitChip(two, '已同步');
  // 瀏覽器有畫面之間的鎖（這個測試靠它）。
  assert.equal(await one.evaluate(() => !!(navigator.locks && navigator.locks.request)), true);
  noErrors(one);
  noErrors(two);
});
