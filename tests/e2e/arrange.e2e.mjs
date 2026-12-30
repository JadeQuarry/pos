// 「選商品」的調整位置：進入調整模式，用滑鼠或手指把商品牌拖到新的位置。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER,
  scan, dbMeta, waitText, waitCount, waitVisible, waitHidden, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ALL = [TOTE, POUCH, COASTER];
const PICK = 250;      // 和 js/arrange.js 的 PICK_MS 一致：手指按住這麼久才拿起來
const HOLD = 700;      // 一般模式「按住取消」的時間（js/view-checkout.js 的 HOLD_MS）

// 很多商品：名稱是「品 001」「品 002」…（照品名排就是照號碼排），清單一定要捲動才看得完。
function manyProducts(count) {
  const list = [];
  for (let n = 1; n <= count; n++) {
    list.push({ id: 'm' + n, barcode: '', name: '品 ' + String(n).padStart(3, '0'), category: '', price: 10 * n, stock: null, createdAt: n, updatedAt: n });
  }
  return list;
}

const ids = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => t.getAttribute('data-id')));
const tile = (page, id) => page.locator('#pickerList .tile[data-id="' + id + '"]');
const leftovers = (page) => page.evaluate(() => document.querySelectorAll('.tile-ghost, .tile-slot, #pickerList .tile.lifted').length);
const scrollTop = (page) => page.evaluate(() => document.querySelector('#pickerList').scrollTop);

// 等清單變成指定的順序（存檔、重畫要一點時間）。
async function waitIds(page, want) {
  try {
    await page.waitForFunction((w) => Array.from(document.querySelectorAll('#pickerList .tile')).map((t) => t.getAttribute('data-id')).join('|') === w, want.join('|'), { timeout: 5000 });
  } catch (e) {
    assert.deepEqual(await ids(page), want);
  }
}
// 等拖曳留下的東西（浮著的商品牌、虛線框）都收乾淨。
const waitClean = (page) => page.waitForFunction(() => document.querySelectorAll('.tile-ghost, .tile-slot, #pickerList .tile.lifted').length === 0, null, { timeout: 5000 });

async function centerOf(page, id) {
  const box = await tile(page, id).boundingBox();
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

// 手機：先打開「選商品」視窗。平板的清單本來就在左邊。
async function openPicker(page) {
  if (await page.locator('#btnPick').isVisible()) {
    await page.locator('#btnPick').click();
    await waitVisible(page, '#dlgPicker');
  }
}

async function startArrange(page) {
  await openPicker(page);
  await page.locator('#btnArrange').click();
  await waitVisible(page, '#arrangeBar');
}

// 滑鼠：按住 from，拖到 to 的正中間放開。
async function mouseDrag(page, fromId, toId) {
  const a = await centerOf(page, fromId);
  const b = await centerOf(page, toId);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 6, a.y + 6);          // 滑鼠動一下就拿起來
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

async function openTab(page, name) {
  await page.locator('#tabs [data-tab="' + name + '"]').click();
  await waitVisible(page, '#view-' + name);
}

// ---------- 進入與離開 ----------

test('「選商品」有「調整位置」鍵；按了之後搜尋與分類收起來，出現說明、「照品名排」「排好了」；按「排好了」恢復', async () => {
  const page = await h.open(PHONE, ALL);
  await openPicker(page);
  assert.equal(await page.locator('#btnArrange').isVisible(), true);
  assert.equal(await page.locator('#btnArrange').textContent(), '調整位置');
  assert.equal(await page.locator('#arrangeBar').isVisible(), false);
  await page.locator('#btnArrange').click();
  await waitVisible(page, '#arrangeBar');
  assert.equal(await page.locator('#pickerSearch').isVisible(), false);
  assert.equal(await page.locator('#pickerCats').isVisible(), false);
  assert.equal(await page.locator('#btnArrange').isVisible(), false);
  assert.match(await page.locator('#arrangeBar').textContent(), /按住商品，拖到想放的位置/);
  assert.equal(await page.locator('#btnArrangeReset').textContent(), '照品名排');
  assert.equal(await page.locator('#btnArrangeDone').textContent(), '排好了');
  assert.equal(await page.locator('#pickerList').evaluate((el) => el.classList.contains('arranging')), true);
  await page.locator('#btnArrangeDone').click();
  await waitHidden(page, '#arrangeBar');
  // 離開之後，清單空白處的系統選單不再被擋（只有調整位置時才擋）
  assert.equal(await page.locator('#pickerList').evaluate((el) => {
    const e = new MouseEvent('contextmenu', { bubbles: false, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  }), false);
  assert.equal(await page.locator('#pickerSearch').isVisible(), true);
  assert.equal(await page.locator('#pickerCats').isVisible(), true);
  assert.equal(await page.locator('#btnArrange').isVisible(), true);
  assert.equal(await page.locator('#pickerList').evaluate((el) => el.classList.contains('arranging')), false);
  assert.equal(await page.locator('#dlgPicker').evaluate((d) => d.open), true, '按「排好了」只離開調整模式，不會把選商品視窗關掉');
  noErrors(page);
});

test('商品不到 2 個時沒有「調整位置」鍵', async () => {
  const one = await h.open(PHONE, [TOTE]);
  await openPicker(one);
  assert.equal(await one.locator('#btnArrange').isVisible(), false);
  const none = await h.open(TABLET, []);
  assert.equal(await none.locator('#btnArrange').isVisible(), false);
  const two = await h.open(TABLET, [TOTE, POUCH]);
  assert.equal(await two.locator('#btnArrange').isVisible(), true);
});

test('瀏覽器不支援拖曳（沒有 Pointer Events）時沒有「調整位置」鍵，其餘照常', async () => {
  const page = await h.open(TABLET, ALL, { initScript: function () { delete window.PointerEvent; } });
  assert.equal(await page.evaluate(() => typeof window.PointerEvent), 'undefined');
  assert.equal(await page.locator('#btnArrange').isVisible(), false);
  await tile(page, 'a').click();
  await waitCount(page, '#cartLines .line', 1);
  noErrors(page);
});

test('進入調整模式時，搜尋和分類會清掉，顯示全部商品', async () => {
  const page = await h.open(TABLET, ALL);
  await page.locator('#pickerSearch').fill('袋');
  await waitCount(page, '#pickerList .tile', 2);
  await page.locator('#btnArrange').click();
  await waitCount(page, '#pickerList .tile', 3);
  await page.locator('#btnArrangeDone').click();
  assert.equal(await page.locator('#pickerSearch').inputValue(), '');
  await waitCount(page, '#pickerList .tile', 3);

  await page.locator('#pickerCats [data-cat="提袋"]').click();
  await waitCount(page, '#pickerList .tile', 1);
  await page.locator('#btnArrange').click();
  await waitCount(page, '#pickerList .tile', 3);
  await page.locator('#btnArrangeDone').click();
  await waitCount(page, '#pickerList .tile', 3);
  assert.equal(await page.locator('#pickerCats [data-cat=""]').getAttribute('aria-pressed'), 'true', '回到「全部」');
});

test('調整位置時在條碼框輸入品名搜尋：清單還是列出全部商品（搬的是整份清單的位置）', async () => {
  const page = await h.open(TABLET, ALL);
  await page.locator('#btnArrange').click();
  await page.locator('#scanBox').fill('袋');
  await page.locator('#scanBox').press('Enter');
  await page.waitForTimeout(200);
  await waitCount(page, '#pickerList .tile', 3);
  const first = await ids(page);
  await mouseDrag(page, first[2], first[0]);
  assert.deepEqual(await dbMeta(page, 'productOrder'), [first[2], first[0], first[1]]);
  noErrors(page);
});

test('手機：調整模式開著時按視窗右上角的「完成」，視窗關掉；再打開是一般模式', async () => {
  const page = await h.open(PHONE, ALL);
  await startArrange(page);
  await page.locator('#btnPickerDone').click();
  await waitHidden(page, '#dlgPicker');
  await openPicker(page);
  assert.equal(await page.locator('#arrangeBar').isVisible(), false);
  assert.equal(await page.locator('#btnArrange').isVisible(), true);
  await tile(page, 'a').click();
  await waitText(page, '#cartQty', '1 件');
});

// ---------- 滑鼠拖曳 ----------

test('滑鼠把第 3 個拖到第 1 個的位置：變成 3、1、2；離開調整模式、重新整理之後都一樣；「商品」分頁照舊照品名', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  assert.equal(first.length, 3);
  const rowsBefore = await page.evaluate(() => Array.from(document.querySelectorAll('#view-products .row-name')).map((e) => e.textContent));
  await page.locator('#btnArrange').click();
  assert.deepEqual(await ids(page), first, '進入調整模式時順序不變');
  await mouseDrag(page, first[2], first[0]);
  const want = [first[2], first[0], first[1]];
  assert.deepEqual(await ids(page), want);
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await dbMeta(page, 'productOrder'), want);
  await page.locator('#btnArrangeDone').click();
  assert.deepEqual(await ids(page), want);
  await page.reload();
  await waitCount(page, '#pickerList .tile', 3);
  assert.deepEqual(await ids(page), want);
  await openTab(page, 'products');
  const rowsAfter = await page.evaluate(() => Array.from(document.querySelectorAll('#view-products .row-name')).map((e) => e.textContent));
  assert.equal(rowsAfter.length, 3);
  if (rowsBefore.length === 3) assert.deepEqual(rowsAfter, rowsBefore);
  noErrors(page);
});

test('滑鼠把第 1 個拖到最後一個的位置：變成最後一個', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  await mouseDrag(page, first[0], first[2]);
  assert.deepEqual(await ids(page), [first[1], first[2], first[0]]);
  // 再搬一次：中間的搬到最前面
  await mouseDrag(page, first[2], first[1]);
  assert.deepEqual(await ids(page), [first[2], first[1], first[0]]);
  assert.deepEqual(await dbMeta(page, 'productOrder'), [first[2], first[1], first[0]]);
  noErrors(page);
});

test('手機（兩欄）：滑鼠把下一列的商品拖到上一列', async () => {
  const page = await h.open(PHONE, ALL);
  await startArrange(page);
  const first = await ids(page);
  await mouseDrag(page, first[2], first[0]);
  assert.deepEqual(await ids(page), [first[2], first[0], first[1]]);
  noErrors(page);
});

test('拖曳的時候：被拖的商品浮在游標下面、原位是一個虛線框；放開後兩個都不見', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  const a = await centerOf(page, first[0]);
  const b = await centerOf(page, first[1]);
  const size = await tile(page, first[0]).boundingBox();
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  assert.equal(await leftovers(page), 0, '還沒動，還沒拿起來');
  await page.mouse.move(a.x + 6, a.y + 6);
  assert.equal(await page.locator('.tile-ghost').count(), 1);
  assert.equal(await page.locator('#pickerList .tile-slot').count(), 1);
  // 這時長按不會跳出系統選單（手指底下是虛線框）
  assert.equal(await page.locator('#pickerList .tile-slot').evaluate((el) => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  }), true);
  assert.equal(await page.locator('#pickerList .tile.lifted').count(), 1);
  assert.equal(await tile(page, first[0]).isVisible(), false, '原本那一個先藏起來');
  assert.equal(await page.locator('#pickerList').evaluate((el) => el.classList.contains('dragging')), true);
  // 虛線框和浮著的那一個，大小都和原本的商品牌一樣（浮著的略大一點點）
  const slot = await page.locator('#pickerList .tile-slot').boundingBox();
  assert.ok(Math.abs(slot.height - size.height) <= 1 && Math.abs(slot.width - size.width) <= 1, JSON.stringify([slot, size]));
  const lifted = await page.locator('.tile-ghost').boundingBox();
  assert.ok(lifted.width >= size.width && lifted.width <= size.width * 1.1 && lifted.height >= size.height && lifted.height <= size.height * 1.1, JSON.stringify([lifted, size]));
  // 浮著的那一個跟著游標走，而且不擋住下面的商品
  await page.mouse.move(b.x, b.y, { steps: 5 });
  const ghost = await page.locator('.tile-ghost').boundingBox();
  assert.ok(Math.abs(ghost.x + ghost.width / 2 - b.x) < 20 && Math.abs(ghost.y + ghost.height / 2 - b.y) < 20, JSON.stringify(ghost));
  assert.equal(await page.locator('.tile-ghost').evaluate((el) => getComputedStyle(el).pointerEvents), 'none');
  assert.match(await page.locator('.tile-ghost').textContent(), /\$/, '浮著的那一個看得到品名和價格');
  await page.mouse.up();
  assert.equal(await leftovers(page), 0);
  assert.equal(await page.locator('#pickerList').evaluate((el) => el.classList.contains('dragging')), false);
  assert.deepEqual(await ids(page), [first[1], first[0], first[2]]);
  noErrors(page);
});

test('拿起來又放回原位：順序不變，也不會存檔', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  const a = await centerOf(page, first[1]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 8, a.y + 8);
  await page.mouse.up();
  assert.deepEqual(await ids(page), first);
  assert.equal(await leftovers(page), 0);
  assert.equal(await dbMeta(page, 'productOrder'), null);
});

test('不在調整模式時，拖商品不會搬動它（那是點選用的）', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await mouseDrag(page, first[2], first[0]);
  await page.waitForTimeout(PICK + 100);
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await ids(page), first);
  assert.equal(await dbMeta(page, 'productOrder'), null);
  // 進去又出來之後也一樣
  await page.locator('#btnArrange').click();
  await page.locator('#btnArrangeDone').click();
  await mouseDrag(page, first[2], first[0]);
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await ids(page), first);
  noErrors(page);
});

// ---------- 調整模式裡不會誤加、誤取消 ----------

test('調整模式裡點商品不會加進清單，按住已選的商品也不會取消；刷條碼照常加入；離開後點一下照常加 1 件', async () => {
  const page = await h.open(TABLET, ALL);
  await tile(page, 'a').click();
  await waitText(page, '#cartLines .line .line-qty', '1');
  await page.locator('#btnArrange').click();
  await tile(page, 'a').click();
  await tile(page, 'b').click();
  await page.waitForTimeout(200);
  await waitCount(page, '#cartLines .line', 1);
  await waitText(page, '#cartLines .line .line-qty', '1');
  // 按住不動超過「按住取消」的時間
  const a = await centerOf(page, 'a');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.waitForTimeout(HOLD + 250);
  assert.equal(await page.locator('#pickerList .tile.holding').count(), 0);
  await page.mouse.up();
  await waitCount(page, '#cartLines .line', 1);
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartLines .line .line-qty', '2');
  await page.locator('#btnArrangeDone').click();
  await tile(page, 'a').click();
  await waitText(page, '#cartLines .line .line-qty', '3');
  noErrors(page);
});

// ---------- 手指 ----------

test('手指：按住一下它才浮起來，拖到別的商品上放開就搬過去', async () => {
  const page = await h.open(PHONE, ALL, { hasTouch: true });
  await startArrange(page);
  const first = await ids(page);
  const a = await centerOf(page, first[2]);
  const b = await centerOf(page, first[0]);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
  await page.waitForTimeout(100);
  assert.equal(await leftovers(page), 0, '才按 0.1 秒，還沒浮起來');
  await page.waitForTimeout(PICK - 100 + 120);
  assert.equal(await page.locator('.tile-ghost').count(), 1, '按住超過 ' + PICK + ' 毫秒，浮起來了');
  for (let n = 1; n <= 6; n++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(a.x + (b.x - a.x) * n / 6), y: Math.round(a.y + (b.y - a.y) * n / 6) }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.deepEqual(await ids(page), [first[2], first[0], first[1]]);
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await dbMeta(page, 'productOrder'), [first[2], first[0], first[1]]);
  noErrors(page);
});

test('手指很快滑動是捲動清單：清單往下捲、沒有東西被搬走', async () => {
  const page = await h.open(PHONE, manyProducts(40), { hasTouch: true });
  await startArrange(page);
  const first = await ids(page);
  assert.equal(await scrollTop(page), 0);
  const a = await centerOf(page, first[4]);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
  for (let n = 1; n <= 8; n++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x, y: a.y - 30 * n }] });
  }
  await page.waitForTimeout(PICK + 150);            // 就算手指停著超過拿起來的時間，也不會變成拖曳
  assert.equal(await leftovers(page), 0);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(200);
  assert.ok((await scrollTop(page)) > 100, '清單捲動了（scrollTop=' + (await scrollTop(page)) + '）');
  assert.deepEqual(await ids(page), first);
  assert.equal(await dbMeta(page, 'productOrder'), null);
  noErrors(page);
});

test('手指拖曳中清單不會跟著捲動（否則商品會從手指下面跑掉）', async () => {
  const page = await h.open(PHONE, manyProducts(40), { hasTouch: true });
  await startArrange(page);
  const first = await ids(page);
  const a = await centerOf(page, first[2]);
  const b = await centerOf(page, first[6]);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
  await page.waitForTimeout(PICK + 120);
  for (let n = 1; n <= 8; n++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(a.x + (b.x - a.x) * n / 8), y: Math.round(a.y + (b.y - a.y) * n / 8) }] });
  }
  assert.equal(await scrollTop(page), 0, '拖曳時清單沒有捲動');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const after = await ids(page);
  assert.equal(after.indexOf(first[2]), 6, '搬到第 7 個的位置');
  assert.equal(await leftovers(page), 0);
  noErrors(page);
});

// 從頁面裡送出一個手指的訊號（不經過瀏覽器的手勢判斷，用來單獨檢查這邊自己的規則）。
function finger(page, type, id, x, y) {
  return page.evaluate((a) => {
    const target = a.type === 'pointerdown' ? document.elementFromPoint(a.x, a.y) : window;
    target.dispatchEvent(new PointerEvent(a.type, { bubbles: true, cancelable: true, pointerId: a.id, pointerType: 'touch', isPrimary: true, clientX: a.x, clientY: a.y }));
  }, { type: type, id: id, x: x, y: y });
}

test('手指還沒浮起來就移動了：這一下不拿（就算瀏覽器沒有把它當成捲動收走）；沒移動的才會浮起來', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  const a = await centerOf(page, first[0]);
  await finger(page, 'pointerdown', 71, a.x, a.y);
  await finger(page, 'pointermove', 71, a.x + 30, a.y);
  await page.waitForTimeout(PICK + 120);
  assert.equal(await leftovers(page), 0, '移動過的那一下沒有拿起來');
  await finger(page, 'pointerup', 71, a.x + 30, a.y);
  // 對照：按著不動（只抖了一點點），時間到就浮起來；這段時間別的手指在別處移動也不影響
  await finger(page, 'pointerdown', 72, a.x, a.y);
  await finger(page, 'pointermove', 72, a.x + 3, a.y + 3);
  await finger(page, 'pointermove', 99, a.x + 200, a.y + 200);
  await page.waitForTimeout(PICK + 120);
  assert.equal(await page.locator('.tile-ghost').count(), 1);
  await finger(page, 'pointerup', 72, a.x + 3, a.y + 3);
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await ids(page), first);
  noErrors(page);
});

test('拖曳中別的手指碰到、移動、放開：都不影響正在拖的那一個', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  const a = await centerOf(page, first[0]);
  const b = await centerOf(page, first[1]);
  const c = await centerOf(page, first[2]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 6, a.y + 6);
  await page.mouse.move(b.x, b.y, { steps: 5 });
  const before = await page.locator('.tile-ghost').boundingBox();
  await finger(page, 'pointerdown', 81, c.x, c.y);
  await page.waitForTimeout(PICK + 120);
  assert.equal(await page.locator('.tile-ghost').count(), 1, '沒有多拿起一個');
  assert.equal(await page.locator('#pickerList .tile-slot').count(), 1);
  await finger(page, 'pointermove', 81, 5, 5);
  assert.deepEqual(await page.locator('.tile-ghost').boundingBox(), before, '浮著的那一個沒有被別的手指帶走');
  await finger(page, 'pointerup', 81, 5, 5);
  assert.equal(await page.locator('.tile-ghost').count(), 1, '別的手指放開，不會把正在拖的放下');
  await page.mouse.up();
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await ids(page), [first[1], first[0], first[2]]);
  noErrors(page);
});

test('滑鼠右鍵拖不動商品', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  const a = await centerOf(page, first[0]);
  const b = await centerOf(page, first[2]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(b.x, b.y, { steps: 5 });
  assert.equal(await leftovers(page), 0);
  await page.mouse.up({ button: 'right' });
  assert.deepEqual(await ids(page), first);
});

test('拿起來的時候手機輕震一下；不支援震動的裝置照樣能拖', async () => {
  const page = await h.open(TABLET, ALL, {
    initScript: function () {
      window.__vib = [];
      Object.defineProperty(Navigator.prototype, 'vibrate', {
        configurable: true, writable: true,
        value: function (ms) { window.__vib.push(ms); return true; }
      });
    }
  });
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  await mouseDrag(page, first[2], first[0]);
  assert.deepEqual(await page.evaluate(() => window.__vib), [15]);
  await page.evaluate(() => { Navigator.prototype.vibrate = undefined; });
  // 現在是 3、1、2；再把最前面的（原本的第 3 個）拖到最後面，回到 1、2、3
  await mouseDrag(page, first[2], first[1]);
  assert.deepEqual(await ids(page), first);
  noErrors(page);
});

test('商品超過 240 個：畫面上只列前 240 個；搬動之後，沒列出來的商品還在順序裡，彼此先後不變', async () => {
  const page = await h.open(TABLET, manyProducts(245));
  await page.locator('#btnArrange').click();
  await waitCount(page, '#pickerList .tile', 240);
  const first = await ids(page);
  assert.deepEqual(first.slice(0, 3), ['m1', 'm2', 'm3']);
  await mouseDrag(page, 'm2', 'm1');
  const saved = await dbMeta(page, 'productOrder');
  assert.equal(saved.length, 245);
  assert.deepEqual(saved.slice(0, 3), ['m2', 'm1', 'm3']);
  assert.deepEqual(saved.slice(240), ['m241', 'm242', 'm243', 'm244', 'm245']);
  noErrors(page);
});

// ---------- 自動捲動 ----------

test('商品很多：拖到清單下緣會自動往下捲，可以放到原本看不到的位置', async () => {
  const page = await h.open(PHONE, manyProducts(40));
  await startArrange(page);
  const first = await ids(page);
  const a = await centerOf(page, first[0]);
  const list = await page.locator('#pickerList').boundingBox();
  // 一開始不用捲就看得到幾個
  const visible = await page.evaluate(() => {
    const box = document.querySelector('#pickerList').getBoundingClientRect();
    return Array.from(document.querySelectorAll('#pickerList .tile')).filter((t) => t.getBoundingClientRect().top < box.bottom).length;
  });
  assert.ok(visible >= 6 && visible < 30, '一開始看得到 ' + visible + ' 個');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 6, a.y + 6);
  await page.mouse.move(a.x, list.y + list.height - 12, { steps: 6 });
  await page.waitForTimeout(900);
  const top = await scrollTop(page);
  assert.ok(top > 150, '自動捲了（scrollTop=' + top + '）');
  await page.mouse.up();
  const after = await ids(page);
  assert.ok(after.indexOf(first[0]) >= visible, '放到原本看不到的位置（現在是第 ' + (after.indexOf(first[0]) + 1) + ' 個，一開始只看得到 ' + visible + ' 個）');
  assert.equal(after.length, 40);
  assert.deepEqual(after.slice().sort(), first.slice().sort(), '一個都沒少');
  // 放開後不再捲
  const stopped = await scrollTop(page);
  await page.waitForTimeout(300);
  assert.equal(await scrollTop(page), stopped);
  // 拖回清單上緣會往上捲
  const lifted = first[0];
  await tile(page, lifted).scrollIntoViewIfNeeded();
  const settled = await scrollTop(page);
  const c = await centerOf(page, lifted);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 6, c.y - 6);
  await page.mouse.move(c.x, list.y + 10, { steps: 6 });
  await page.waitForTimeout(900);
  assert.ok((await scrollTop(page)) < settled - 100, '往上捲了');
  await page.mouse.up();
  assert.equal(await leftovers(page), 0);
  noErrors(page);
});

// ---------- 照品名排、新商品、分類與搜尋 ----------

test('「照品名排」：先確認；按取消不變，按確定就排回品名順序', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  await mouseDrag(page, first[2], first[0]);
  const mine = [first[2], first[0], first[1]];
  await page.locator('#btnArrangeReset').click();
  await waitVisible(page, '#dlgConfirm');
  assert.match(await page.locator('#dlgConfirm').textContent(), /照品名/);
  await page.locator('#btnConfirmCancel').click();
  await waitHidden(page, '#dlgConfirm');
  await page.waitForTimeout(250);
  assert.deepEqual(await ids(page), mine);
  assert.deepEqual(await dbMeta(page, 'productOrder'), mine);
  await page.locator('#btnArrangeReset').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgConfirm');
  await waitIds(page, first);
  assert.deepEqual(await dbMeta(page, 'productOrder'), []);
  assert.equal(await page.locator('#arrangeBar').isVisible(), true, '還在調整模式');
  noErrors(page);
});

test('排過位置之後才新增的商品排在最後面', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  await mouseDrag(page, first[2], first[0]);
  await page.locator('#btnArrangeDone').click();
  // 品名用「一」開頭：照品名排的話會在最前面
  await page.evaluate(async () => {
    const m = await import('./js/store.js');
    await (await m.openStore()).putProducts([{ id: 'n1', barcode: '', name: '一號新品', category: '', price: 5, stock: null, createdAt: 9, updatedAt: 9 }]);
  });
  await page.reload();
  await waitCount(page, '#pickerList .tile', 4);
  assert.deepEqual(await ids(page), [first[2], first[0], first[1], 'n1']);
});

test('選了分類或搜尋時，結果也照自己排的順序', async () => {
  const page = await h.open(TABLET, [TOTE, POUCH, COASTER, { id: 'd', barcode: '', name: '麻布提袋', category: '提袋', price: 300, stock: null, createdAt: 4, updatedAt: 4 }]);
  await page.locator('#pickerSearch').fill('袋');
  await waitCount(page, '#pickerList .tile', 3);
  const byName = await ids(page);
  await page.locator('#pickerSearch').fill('');
  await page.locator('#btnArrange').click();
  // 把「袋」的搜尋結果裡原本最後一個搬到全部的最前面
  await mouseDrag(page, byName[2], (await ids(page))[0]);
  await page.locator('#btnArrangeDone').click();
  await page.locator('#pickerSearch').fill('袋');
  await waitCount(page, '#pickerList .tile', 3);
  assert.equal((await ids(page))[0], byName[2]);
  await page.locator('#pickerSearch').fill('');
  await page.locator('#pickerCats [data-cat="提袋"]').click();
  await waitCount(page, '#pickerList .tile', 2);
  const all = await page.evaluate(async () => (await (await import('./js/store.js')).openStore()).getMeta('productOrder', []));
  const inCat = await ids(page);
  assert.ok(all.indexOf(inCat[0]) < all.indexOf(inCat[1]), '分類裡的先後和整份順序一致');
});

// ---------- 被打斷 ----------

test('拖到一半瀏覽器把這一下收走：商品回到原位，順序不變', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  const a = await centerOf(page, first[0]);
  const b = await centerOf(page, first[2]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 6, a.y + 6);
  await page.mouse.move(b.x, b.y, { steps: 5 });
  assert.equal(await page.locator('.tile-ghost').count(), 1);
  await page.evaluate(() => {
    document.querySelector('#pickerList').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, isPrimary: true }));
  });
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await ids(page), first);
  assert.equal(await dbMeta(page, 'productOrder'), null);
  await page.mouse.up();
  assert.deepEqual(await ids(page), first);
  noErrors(page);
});

test('拖到一半商品資料變了（例如另一台剛同步進來）：放棄這一次，沒有留下浮著的商品或虛線框', async () => {
  const page = await h.open(TABLET, ALL);
  const first = await ids(page);
  await page.locator('#btnArrange').click();
  const a = await centerOf(page, first[0]);
  const b = await centerOf(page, first[2]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 6, a.y + 6);
  await page.mouse.move(b.x, b.y, { steps: 5 });
  assert.equal(await page.locator('.tile-ghost').count(), 1);
  // 讓清單重畫一次（和商品資料更新時走的是同一段程式）
  await page.evaluate(() => {
    document.querySelector('#pickerSearch').dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelectorAll('.tile-ghost, .tile-slot').length === 0);
  await page.mouse.up();
  assert.equal(await leftovers(page), 0);
  assert.deepEqual(await ids(page), first);
  assert.equal(await page.locator('#arrangeBar').isVisible(), true, '還在調整模式');
  noErrors(page);
});

test('手機：拖到一半「選商品」視窗被關掉：放棄這一次，也離開調整模式', async () => {
  const page = await h.open(PHONE, ALL);
  await startArrange(page);
  const first = await ids(page);
  const a = await centerOf(page, first[0]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 6, a.y + 6);
  assert.equal(await page.locator('.tile-ghost').count(), 1);
  await page.evaluate(() => document.querySelector('#dlgPicker').close());
  await waitHidden(page, '#dlgPicker');
  await waitClean(page);
  await page.mouse.up();
  await openPicker(page);
  assert.deepEqual(await ids(page), first);
  assert.equal(await page.locator('#arrangeBar').isVisible(), false);
  noErrors(page);
});

// ---------- 常用款（星號）和自己排的位置 ----------

const star = (list, ids) => list.map((p) => (ids.indexOf(p.id) >= 0 ? Object.assign({}, p, { star: true }) : p));
const setOrder = (page, order) => page.evaluate(async (o) => { const m = await import('./js/store.js'); await (await m.openStore()).setMeta('productOrder', o); }, order);

test('常用款排在最前面，兩邊各自照排好的位置；沒排過就各自照品名', async () => {
  const page = await h.open(TABLET, star(manyProducts(5), ['m2', 'm4']));
  await waitIds(page, ['m2', 'm4', 'm1', 'm3', 'm5']);
  await setOrder(page, ['m5', 'm4', 'm3', 'm2', 'm1']);
  await page.reload();
  await waitCount(page, '#pickerList .tile', 5);
  await waitIds(page, ['m4', 'm2', 'm5', 'm3', 'm1']);
  noErrors(page);
});

test('調整位置時有常用款：說明會寫「常用款固定排在最前面」；沒有常用款就不寫', async () => {
  const none = await h.open(TABLET, manyProducts(3));
  await startArrange(none);
  assert.equal(await none.locator('#arrangeStarHint').isVisible(), false);

  const page = await h.open(TABLET, star(manyProducts(3), ['m3']));
  await startArrange(page);
  await waitVisible(page, '#arrangeStarHint');
  assert.match(await page.locator('#arrangeStarHint').textContent(), /常用款.*最前面/);
  await waitIds(page, ['m3', 'm1', 'm2']);
});

test('調整位置時把沒有星號的拖到常用款前面：放開後常用款還是在最前面，被拖的那個排到其他商品的最前面', async () => {
  const page = await h.open(TABLET, star(manyProducts(4), ['m1']));
  await waitIds(page, ['m1', 'm2', 'm3', 'm4']);
  await startArrange(page);
  await mouseDrag(page, 'm4', 'm1');
  await waitClean(page);
  await waitIds(page, ['m1', 'm4', 'm2', 'm3']);
  const saved = await dbMeta(page, 'productOrder');
  assert.deepEqual(saved.filter((id) => id !== 'm1'), ['m4', 'm2', 'm3']);
  await page.locator('#btnArrangeDone').click();
  await waitIds(page, ['m1', 'm4', 'm2', 'm3']);
  await page.reload();
  await waitCount(page, '#pickerList .tile', 4);
  await waitIds(page, ['m1', 'm4', 'm2', 'm3']);
  noErrors(page);
});

test('調整位置時搬動常用款彼此的先後：照搬的結果；把常用款拖到其他商品後面，放開後它回到常用款那一區', async () => {
  const page = await h.open(TABLET, star(manyProducts(4), ['m1', 'm2']));
  await waitIds(page, ['m1', 'm2', 'm3', 'm4']);
  await startArrange(page);
  await mouseDrag(page, 'm2', 'm1');
  await waitClean(page);
  await waitIds(page, ['m2', 'm1', 'm3', 'm4']);
  await mouseDrag(page, 'm2', 'm4');
  await waitClean(page);
  await waitIds(page, ['m1', 'm2', 'm3', 'm4']);
  noErrors(page);
});
