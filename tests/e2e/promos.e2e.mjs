import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TOTE, POUCH, COASTER, B2G1, NINETY, marked,
  seedPromos, dbPromos, dbProducts, dbMeta, waitText, waitCount, waitVisible, waitHidden, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ALL = [TOTE, POUCH, COASTER];

async function openMore(products, promos, activeId) {
  const page = await h.open(PHONE, products);
  if (promos) await seedPromos(page, promos, activeId);
  await page.locator('#tabs [data-tab="more"]').click();
  await waitVisible(page, '#view-more');
  return page;
}

async function openProducts(products, promos, activeId) {
  const page = await h.open(PHONE, products);
  if (promos) await seedPromos(page, promos, activeId);
  await page.locator('#tabs [data-tab="products"]').click();
  await waitVisible(page, '#view-products');
  return page;
}

const promoRow = (name) => '#promoList .promo-row:has(.promo-name:text-is("' + name + '"))';
const prodRow = (name) => '#prodList .row:has(.row-name:text-is("' + name + '"))';
const pressed = (page, selector) => page.locator(selector).getAttribute('aria-pressed');

async function openNewPromo(page) {
  await page.locator('#btnPromoAdd').click();
  await waitVisible(page, '#dlgPromo');
}

// ---------- 優惠清單與表單 ----------

test('還沒有優惠時顯示說明', async () => {
  const page = await openMore([]);
  await waitVisible(page, '#promoEmpty');
  await waitCount(page, '#promoList .promo-row', 0);
  noErrors(page);
});

test('新增「買 2 送 1」：名稱留空就用條件當名稱，出現在清單，不會自動開啟', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  await waitText(page, '#prTitle', '新增優惠');
  assert.equal(await page.locator('#prType').inputValue(), 'bxgy');
  await page.locator('#prBuy').fill('2');
  await page.locator('#prFree').fill('1');
  await waitText(page, '#prExplain', '參加的商品每湊滿 3 件，最便宜的 1 件免費。');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');
  await waitCount(page, '#promoList .promo-row', 1);
  await waitText(page, '#promoList .promo-name', '買 2 送 1');
  await waitText(page, '#promoList .promo-desc', '有標記的商品 0 項');
  await waitHidden(page, '#promoEmpty');
  assert.equal(await page.locator('#promoList .promo-on').isChecked(), false);
  const saved = await dbPromos(page);
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].name, saved[0].type, saved[0].scope, saved[0].buy, saved[0].free], ['買 2 送 1', 'bxgy', 'marked', 2, 1]);
  assert.ok(saved[0].id && saved[0].createdAt > 0);
  assert.equal(await dbMeta(page, 'activePromo'), null);
  noErrors(page);
});

test('自己取名的優惠：清單的摘要帶出條件', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  await page.locator('#prBuy').fill('2');
  await page.locator('#prFree').fill('1');
  await page.locator('#prName').fill('週年慶');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');
  await waitText(page, promoRow('週年慶') + ' .promo-desc', '買 2 送 1・有標記的商品 0 項');
});

test('五種種類各自顯示對應的條件欄位與白話說明', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  assert.deepEqual(await page.locator('#prType option').allTextContents(), ['買幾送幾', '第幾件打折', '滿額折', '打折', '任選幾件固定價']);
  await waitVisible(page, '#prBuy');
  await waitHidden(page, '#prNth');
  await waitHidden(page, '#prExplain');

  await page.locator('#prType').selectOption('nth');
  await waitHidden(page, '#prBuy');
  await page.locator('#prNth').fill('2');
  await page.locator('#prNthFold').fill('5');
  await waitText(page, '#prExplain', '參加的商品每湊滿 2 件，最便宜的 1 件打 5 折。');

  await page.locator('#prType').selectOption('threshold');
  await waitHidden(page, '#prNth');
  await page.locator('#prMin').fill('1000');
  await page.locator('#prOff').fill('100');
  await waitText(page, '#prExplain', '參加的商品合計滿 $1,000，折 $100（只折一次）。');
  await page.locator('#prRepeat').check();
  await waitText(page, '#prExplain', '參加的商品合計每滿 $1,000 就折 $100。');

  await page.locator('#prType').selectOption('percent');
  await waitHidden(page, '#prMin');
  await page.locator('#prFold').fill('9');
  await waitText(page, '#prExplain', '參加的商品一律打 9 折。');

  await page.locator('#prType').selectOption('bundle');
  await waitHidden(page, '#prFold');
  await page.locator('#prCount').fill('3');
  await page.locator('#prPrice').fill('100');
  await waitText(page, '#prExplain', '參加的商品任選 3 件共 $100，由貴的開始湊；一組原價不到 $100 就照原價。');
  noErrors(page);
});

test('適用範圍：滿額折與打折預設全部商品，其餘預設有標記的商品；自己選過就不再跟著種類變', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  assert.equal(await pressed(page, '#prScope [data-scope="marked"]'), 'true');
  await page.locator('#prType').selectOption('percent');
  assert.equal(await pressed(page, '#prScope [data-scope="all"]'), 'true');
  await page.locator('#prType').selectOption('bundle');
  assert.equal(await pressed(page, '#prScope [data-scope="marked"]'), 'true');
  await page.locator('#prScope [data-scope="all"]').click();
  await page.locator('#prType').selectOption('bxgy');
  assert.equal(await pressed(page, '#prScope [data-scope="all"]'), 'true');
});

test('儲存「打 9 折、全部商品」', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  await page.locator('#prType').selectOption('percent');
  await page.locator('#prFold').fill('9');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');
  await waitText(page, '#promoList .promo-name', '打 9 折');
  await waitText(page, '#promoList .promo-desc', '全部商品');
  const saved = (await dbPromos(page))[0];
  assert.deepEqual([saved.type, saved.scope, saved.pay], ['percent', 'all', 90]);
});

test('儲存其餘三種：第 2 件 85 折、每滿 1000 折 100、任選 3 件 100', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  await page.locator('#prType').selectOption('nth');
  await page.locator('#prNth').fill('2');
  await page.locator('#prNthFold').fill('8.5');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');

  await openNewPromo(page);
  await page.locator('#prType').selectOption('threshold');
  await page.locator('#prMin').fill('1000');
  await page.locator('#prOff').fill('100');
  await page.locator('#prRepeat').check();
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');

  await openNewPromo(page);
  await page.locator('#prType').selectOption('bundle');
  await page.locator('#prCount').fill('3');
  await page.locator('#prPrice').fill('100');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');

  await waitCount(page, '#promoList .promo-row', 3);
  const saved = await dbPromos(page);
  assert.deepEqual(saved.map(p => p.name), ['第 2 件 85 折', '每滿 $1,000 折 $100', '任選 3 件 $100']);
  assert.deepEqual([saved[0].nth, saved[0].pay], [2, 85]);
  assert.deepEqual([saved[1].min, saved[1].off, saved[1].repeat, saved[1].scope], [1000, 100, true, 'all']);
  assert.deepEqual([saved[2].count, saved[2].price, saved[2].scope], [3, 100, 'marked']);
  noErrors(page);
});

test('條件不合理不能儲存，並指出原因', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  await page.locator('#prBuy').fill('0');
  await page.locator('#prFree').fill('1');
  await page.locator('#prSave').click();
  await waitVisible(page, '#prError');
  assert.match(await page.locator('#prError').textContent(), /買幾件/);

  await page.locator('#prType').selectOption('percent');
  await waitHidden(page, '#prError');
  await page.locator('#prFold').fill('100');
  await page.locator('#prSave').click();
  await waitVisible(page, '#prError');
  assert.match(await page.locator('#prError').textContent(), /折數/);

  await page.locator('#prType').selectOption('threshold');
  await page.locator('#prMin').fill('500');
  await page.locator('#prOff').fill('600');
  await page.locator('#prSave').click();
  await waitText(page, '#prError', '折的金額不能比門檻高');

  await waitVisible(page, '#dlgPromo');
  assert.deepEqual(await dbPromos(page), []);
});

test('不能和既有的優惠同名', async () => {
  const page = await openMore([], [B2G1]);
  await openNewPromo(page);
  await page.locator('#prBuy').fill('3');
  await page.locator('#prFree').fill('1');
  await page.locator('#prName').fill('買二送一');
  await page.locator('#prSave').click();
  await waitText(page, '#prNameError', '已經有同名的優惠');
  assert.equal((await dbPromos(page)).length, 1);
});

test('打開一個優惠會關掉另一個；重新整理後還記得；也可以全部關掉', async () => {
  const page = await openMore([], [B2G1, NINETY]);
  const first = page.locator(promoRow('買二送一') + ' .promo-on');
  const second = page.locator(promoRow('全館 9 折') + ' .promo-on');
  await first.check();
  assert.equal(await dbMeta(page, 'activePromo'), 'p1');
  await second.check();
  await waitCount(page, '#promoList .promo-on:checked', 1);
  assert.equal(await first.isChecked(), false);
  assert.equal(await dbMeta(page, 'activePromo'), 'p2');

  await page.reload();
  await page.locator('#tabs [data-tab="more"]').click();
  await waitCount(page, '#promoList .promo-on:checked', 1);
  assert.equal(await page.locator(promoRow('全館 9 折') + ' .promo-on').isChecked(), true);

  await page.locator(promoRow('全館 9 折') + ' .promo-on').uncheck();
  await waitCount(page, '#promoList .promo-on:checked', 0);
  assert.equal(await dbMeta(page, 'activePromo'), null);
  noErrors(page);
});

test('修改優惠的條件，清單的摘要跟著變，建立時間不變', async () => {
  const page = await openMore([], [B2G1]);
  await page.locator(promoRow('買二送一') + ' .promo-edit').click();
  await waitVisible(page, '#dlgPromo');
  await waitText(page, '#prTitle', '修改優惠');
  assert.equal(await page.locator('#prType').inputValue(), 'bxgy');
  assert.equal(await page.locator('#prBuy').inputValue(), '2');
  assert.equal(await page.locator('#prFree').inputValue(), '1');
  assert.equal(await page.locator('#prName').inputValue(), '買二送一');
  assert.equal(await pressed(page, '#prScope [data-scope="marked"]'), 'true');
  await page.locator('#prBuy').fill('3');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');
  await waitText(page, promoRow('買二送一') + ' .promo-desc', '買 3 送 1・有標記的商品 0 項');
  const saved = (await dbPromos(page))[0];
  assert.deepEqual([saved.id, saved.buy, saved.createdAt], ['p1', 3, 10]);
  assert.ok(saved.updatedAt > 10);
});

test('名稱原本就是條件的優惠，改條件後名稱跟著換', async () => {
  const auto = Object.assign({}, B2G1, { name: '買 2 送 1' });
  const page = await openMore([], [auto]);
  await page.locator('#promoList .promo-edit').click();
  await waitVisible(page, '#dlgPromo');
  assert.equal(await page.locator('#prName').inputValue(), '');
  await page.locator('#prBuy').fill('3');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');
  await waitText(page, '#promoList .promo-name', '買 3 送 1');
});

test('刪除優惠要確認；刪除後標記它的商品取消標記，原本開著也一併關掉', async () => {
  const page = await openMore([marked(TOTE, 'p1'), marked(POUCH, 'p2')], [B2G1, NINETY], 'p1');
  await waitText(page, promoRow('買二送一') + ' .promo-desc', '買 2 送 1・有標記的商品 1 項');
  await page.locator(promoRow('買二送一') + ' .promo-edit').click();
  await page.locator('#prDelete').click();
  await waitVisible(page, '#dlgConfirm');
  await page.locator('#btnConfirmCancel').click();
  await waitVisible(page, '#dlgPromo');
  assert.equal((await dbPromos(page)).length, 2);

  await page.locator('#prDelete').click();
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgPromo');
  await waitCount(page, '#promoList .promo-row', 1);
  assert.deepEqual((await dbPromos(page)).map(p => p.id), ['p2']);
  assert.equal(await dbMeta(page, 'activePromo'), null);
  const products = await dbProducts(page);
  assert.equal(products.find(p => p.id === 'a').promoId, null);
  assert.equal(products.find(p => p.id === 'b').promoId, 'p2');
  noErrors(page);
});

test('新增優惠時沒有刪除鍵', async () => {
  const page = await openMore([]);
  await openNewPromo(page);
  await waitHidden(page, '#prDelete');
  await page.locator('#prCancel').click();
  await waitHidden(page, '#dlgPromo');
  assert.deepEqual(await dbPromos(page), []);
});

// ---------- 商品標記 ----------

test('沒有優惠時，商品表單沒有「優惠」欄', async () => {
  const page = await openProducts(ALL);
  await page.locator(prodRow('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  await waitHidden(page, '#pfPromoField');
});

test('有優惠後可在商品表單標記：清單出現貼紙、優惠的參加商品數加一；改回不參加貼紙消失', async () => {
  const page = await openProducts(ALL, [B2G1, NINETY]);
  await waitCount(page, '#prodList .row-promo', 0);
  await page.locator(prodRow('帆布提袋')).click();
  await waitVisible(page, '#pfPromoField');
  assert.deepEqual(await page.locator('#pfPromo option').allTextContents(), ['不參加', '買二送一（買 2 送 1）', '全館 9 折（打 9 折）']);
  assert.equal(await page.locator('#pfPromo').inputValue(), '');
  await page.locator('#pfPromo').selectOption('p1');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitText(page, prodRow('帆布提袋') + ' .row-promo', '買二送一');
  await waitCount(page, '#prodList .row-promo', 1);
  const saved = (await dbProducts(page)).find(p => p.id === 'a');
  assert.equal(saved.promoId, 'p1');
  assert.equal(saved.price, 350);

  await page.locator('#tabs [data-tab="more"]').click();
  await waitText(page, promoRow('買二送一') + ' .promo-desc', '買 2 送 1・有標記的商品 1 項');

  await page.locator('#tabs [data-tab="products"]').click();
  await page.locator(prodRow('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  assert.equal(await page.locator('#pfPromo').inputValue(), 'p1');
  await page.locator('#pfPromo').selectOption('');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitCount(page, '#prodList .row-promo', 0);
  assert.equal((await dbProducts(page)).find(p => p.id === 'a').promoId, null);
  noErrors(page);
});

test('新增商品時可以直接標記優惠', async () => {
  const page = await openProducts([], [B2G1]);
  await page.locator('#btnProdAdd').click();
  await waitVisible(page, '#pfPromoField');
  await page.locator('#pfName').fill('新商品');
  await page.locator('#pfPrice').fill('100');
  await page.locator('#pfPromo').selectOption('p1');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  assert.equal((await dbProducts(page))[0].promoId, 'p1');
});

test('優惠沒開時商品上的貼紙是空心的，開了變實心', async () => {
  const page = await openProducts([marked(TOTE, 'p1'), POUCH], [B2G1]);
  await waitCount(page, '#prodList .row-promo.off', 1);
  await page.locator('#tabs [data-tab="more"]').click();
  await page.locator(promoRow('買二送一') + ' .promo-on').check();
  await page.locator('#tabs [data-tab="products"]').click();
  await waitCount(page, '#prodList .row-promo', 1);
  await waitCount(page, '#prodList .row-promo.off', 0);
});

test('商品標記的優惠已經不存在時，不顯示貼紙', async () => {
  const page = await openProducts([marked(TOTE, 'gone')], [B2G1]);
  await waitCount(page, '#prodList .row', 1);
  await waitCount(page, '#prodList .row-promo', 0);
  noErrors(page);
});
