import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, PHONE, TABLET, TOTE, POUCH, COASTER, B2G1, NINETY, marked,
  scan, tapPad, seedPromos, dbPromos, dbProducts, dbSales, dbMeta,
  waitText, waitCount, waitVisible, waitHidden, noErrors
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

test('沒有優惠時，商品表單的「優惠」欄寫明還沒有優惠，並有「新增優惠」鍵', async () => {
  const page = await openProducts(ALL);
  await page.locator(prodRow('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  await waitVisible(page, '#pfPromoField');
  await waitText(page, '#pfPromoEmpty .hint', '還沒有優惠。先新增一個（例如買 2 送 1），這個商品才能選它參加。');
  await waitVisible(page, '#pfPromoAdd');
  await waitHidden(page, '#pfPromo');
  await waitHidden(page, '#pfPromoNote');
  // 沒有優惠時存檔，不會幫商品加上標記
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  assert.equal((await dbProducts(page)).find(p => p.id === 'a').promoId, undefined);
  noErrors(page);
});

test('在商品表單按「新增優惠」：建好後回到表單並自動選上，改到一半的內容還在；存檔後商品有標記', async () => {
  const page = await openProducts(ALL);
  await page.locator(prodRow('帆布提袋')).click();
  await waitVisible(page, '#dlgProduct');
  await page.locator('#pfPrice').fill('360');
  await page.locator('#pfPromoAdd').click();
  await waitVisible(page, '#dlgPromo');
  await page.locator('#prBuy').fill('2');
  await page.locator('#prFree').fill('1');
  await page.locator('#prSave').click();
  await waitHidden(page, '#dlgPromo');
  await waitVisible(page, '#dlgProduct');
  await waitVisible(page, '#pfPromo');
  await waitHidden(page, '#pfPromoEmpty');
  const promos = await dbPromos(page);
  assert.equal(promos.length, 1);
  assert.deepEqual(await page.locator('#pfPromo option').allTextContents(), ['不參加', '買 2 送 1']);
  assert.equal(await page.locator('#pfPromo').inputValue(), promos[0].id);
  assert.equal(await page.locator('#pfPrice').inputValue(), '360');
  // 新建的優惠還沒開，表單上要講清楚
  await waitText(page, '#pfPromoNote', '這個優惠目前沒有開啟。到「更多 → 優惠」打勾，結帳才會計算。');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await waitText(page, prodRow('帆布提袋') + ' .row-promo', '買 2 送 1');
  const saved = (await dbProducts(page)).find(p => p.id === 'a');
  assert.equal(saved.promoId, promos[0].id);
  assert.equal(saved.price, 360);
  noErrors(page);
});

test('在商品表單按「新增優惠」後取消：回到表單，仍然是還沒有優惠', async () => {
  const page = await openProducts(ALL);
  await page.locator(prodRow('帆布提袋')).click();
  await page.locator('#pfPromoAdd').click();
  await waitVisible(page, '#dlgPromo');
  await page.locator('#prCancel').click();
  await waitHidden(page, '#dlgPromo');
  await waitVisible(page, '#dlgProduct');
  await waitVisible(page, '#pfPromoEmpty');
  await waitHidden(page, '#pfPromo');
  assert.equal((await dbPromos(page)).length, 0);
  noErrors(page);
});

test('商品表單選到沒開啟的優惠時提醒要去打勾；選開著的或不參加就不提醒', async () => {
  const page = await openProducts(ALL, [B2G1, NINETY], 'p2');
  await page.locator(prodRow('帆布提袋')).click();
  await waitVisible(page, '#pfPromo');
  await waitHidden(page, '#pfPromoNote');
  await page.locator('#pfPromo').selectOption('p1');
  await waitText(page, '#pfPromoNote', '這個優惠目前沒有開啟。到「更多 → 優惠」打勾，結帳才會計算。');
  await page.locator('#pfPromo').selectOption('p2');
  await waitHidden(page, '#pfPromoNote');
  await page.locator('#pfPromo').selectOption('');
  await waitHidden(page, '#pfPromoNote');
  noErrors(page);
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

// ---------- 收銀：自動套用優惠 ----------

const MINUS = '\u2212';
const CUP = { id: 'd', barcode: '4710000000004', name: '陶瓷杯', category: '餐桌', price: 150, stock: 10, createdAt: 4, updatedAt: 4 };
// 帆布提袋 350、陶瓷杯 150 都標記買二送一；束口收納袋 880 沒標記。
const SHELF = [marked(TOTE, 'p1'), POUCH, marked(CUP, 'p1')];
const NTH_HALF = { id: 'p3', name: '第二件半價', type: 'nth', scope: 'all', nth: 2, pay: 50, createdAt: 30, updatedAt: 30 };
const ANY3 = { id: 'p4', name: '任選 3 件 100', type: 'bundle', scope: 'marked', count: 3, price: 100, createdAt: 40, updatedAt: 40 };

async function openCheckout(products, promos, activeId, viewport) {
  const page = await h.open(viewport || PHONE, products);
  if (promos) await seedPromos(page, promos, activeId);
  return page;
}

const cartLine = (name) => '#cartLines .line:has(.line-name:text-is("' + name + '"))';

async function scanAll(page, codes) {
  for (const code of codes) await scan(page, code);
}

async function addCustom(page, name, amount) {
  await page.locator('#btnCustom').click();
  await waitVisible(page, '#dlgCustom');
  await page.locator('#customName').fill(name);
  await tapPad(page, '#customPad', String(amount));
  await page.locator('#btnCustomAdd').click();
  await waitHidden(page, '#dlgCustom');
}

test('買二送一開著：刷 350、350、150，150 那行標「送 1」，貼紙行顯示折扣，結帳鍵是折扣後的金額', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitCount(page, '#cartLines .line', 2);
  await waitText(page, cartLine('陶瓷杯') + ' .line-tag', '送 1');
  await waitCount(page, cartLine('帆布提袋') + ' .line-tag', 0);
  await waitVisible(page, '#cartPromo');
  await waitText(page, '#cartPromoName', '買二送一');
  await waitText(page, '#cartPromoOff', MINUS + '$150');
  await waitText(page, '#cartTotal', '$700');
  await waitText(page, '#cartQty', '3 件');
  noErrors(page);
});

test('優惠開著但還沒湊滿：貼紙行顯示未達條件，金額是原價', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode]);
  await waitText(page, '#cartPromoOff', '未達條件');
  await waitText(page, '#cartTotal', '$700');
  await waitCount(page, '#cartLines .line-tag', 0);
});

test('清單是空的時候，貼紙行仍顯示目前開著哪個優惠', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await waitVisible(page, '#cartPromo');
  await waitText(page, '#cartPromoName', '買二送一');
  await waitText(page, '#cartPromoOff', '');
});

test('沒標記的商品不算件數', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, POUCH.barcode]);
  await waitText(page, '#cartPromoOff', '未達條件');
  await waitText(page, '#cartTotal', '$1,580');
});

test('沒有建立優惠時，收銀頁沒有「優惠」鍵，也沒有貼紙行', async () => {
  const page = await openCheckout(SHELF);
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitHidden(page, '#btnPromo');
  await waitHidden(page, '#cartPromo');
  await waitText(page, '#cartTotal', '$850');
});

test('有優惠但沒開：點「優惠」鍵可以開啟，鍵會亮起來，金額跟著變', async () => {
  const page = await openCheckout(SHELF, [B2G1, NINETY]);
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitVisible(page, '#btnPromo');
  assert.equal(await pressed(page, '#btnPromo'), 'false');
  await waitHidden(page, '#cartPromo');
  await waitText(page, '#cartTotal', '$850');

  await page.locator('#btnPromo').click();
  await waitVisible(page, '#dlgPromoPick');
  await waitCount(page, '#promoPickList [data-pick]', 3);
  assert.equal(await pressed(page, '#promoPickList [data-pick=""]'), 'true');
  await page.locator('#promoPickList [data-pick="p1"]').click();
  await waitHidden(page, '#dlgPromoPick');
  assert.equal(await pressed(page, '#btnPromo'), 'true');
  await waitText(page, '#cartPromoOff', MINUS + '$150');
  await waitText(page, '#cartTotal', '$700');
  assert.equal(await dbMeta(page, 'activePromo'), 'p1');
  noErrors(page);
});

test('在收銀頁換成另一個優惠、再關掉：金額每次都重算', async () => {
  const page = await openCheckout(SHELF, [B2G1, NINETY], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitText(page, '#cartTotal', '$700');

  await page.locator('#btnPromo').click();
  assert.equal(await pressed(page, '#promoPickList [data-pick="p1"]'), 'true');
  await page.locator('#promoPickList [data-pick="p2"]').click();
  await waitHidden(page, '#dlgPromoPick');
  await waitText(page, '#cartPromoName', '全館 9 折');
  await waitText(page, '#cartPromoOff', MINUS + '$85');
  await waitText(page, '#cartTotal', '$765');
  await waitCount(page, '#cartLines .line-tag', 0);

  await page.locator('#btnPromo').click();
  await page.locator('#promoPickList [data-pick=""]').click();
  await waitHidden(page, '#dlgPromoPick');
  await waitHidden(page, '#cartPromo');
  await waitText(page, '#cartTotal', '$850');
  assert.equal(await pressed(page, '#btnPromo'), 'false');
  assert.equal(await dbMeta(page, 'activePromo'), null);
});

test('結帳：應收是折扣後金額並註明原價；寫入的交易與畫面一致；送的那件也扣庫存（審查重點 2、3）', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await page.locator('#btnPay').click();
  await waitVisible(page, '#dlgPay');
  await waitText(page, '#payTotal', '$700');
  await waitText(page, '#payWas s', '$850');
  await waitText(page, '#payNote', '原價 $850 買二送一 ' + MINUS + '$150');
  await tapPad(page, '#payPad', '1000');
  await waitText(page, '#payChange', '$300');
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await waitText(page, '#payDoneChange', '$300');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
  await waitCount(page, '#cartLines .line', 0);
  await waitText(page, '#todayTotal', '$700');

  const sales = await dbSales(page);
  assert.equal(sales.length, 1);
  const sale = sales[0];
  assert.deepEqual([sale.subtotal, sale.discount, sale.total, sale.paid, sale.change, sale.qty], [850, 150, 700, 1000, 300, 3]);
  assert.deepEqual(sale.promo, { id: 'p1', name: '買二送一', type: 'bxgy', text: '買 2 送 1' });
  assert.deepEqual(sale.items.map(it => [it.name, it.qty, it.subtotal, it.discount, it.gift]),
    [['帆布提袋', 2, 700, 0, 0], ['陶瓷杯', 1, 150, 150, 1]]);
  const products = await dbProducts(page);
  assert.equal(products.find(p => p.id === 'a').stock, 3);
  assert.equal(products.find(p => p.id === 'd').stock, 9);
  noErrors(page);
});

test('結帳視窗的「剛好」鍵用折扣後的金額；沒折扣時不顯示原價註記', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await waitText(page, '#payPaid', '$700');
  await waitText(page, '#payChange', '$0');
  await page.locator('#btnPayCancel').click();
  await waitHidden(page, '#dlgPay');

  await page.locator(cartLine('陶瓷杯') + ' .line-remove').click();
  await page.locator('#btnPay').click();
  await waitText(page, '#payTotal', '$700');
  await waitHidden(page, '#payNote');
  assert.equal(await page.locator('#payWas').textContent(), '');
});

test('非現金付款也用折扣後的金額入帳', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await page.locator('#btnPay').click();
  await page.locator('#payMethods [data-method="轉帳"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await waitText(page, '#payDoneChange', '$700');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.total, sale.paid, sale.change, sale.discount], [700, 700, 0, 150]);
});

test('第二件半價：便宜的那行標出折多少', async () => {
  const page = await openCheckout(SHELF, [NTH_HALF], 'p3');
  await scanAll(page, [TOTE.barcode, CUP.barcode]);
  await waitText(page, cartLine('陶瓷杯') + ' .line-tag', MINUS + '$75');
  await waitText(page, '#cartPromoName', '第二件半價');
  await waitText(page, '#cartPromoOff', MINUS + '$75');
  await waitText(page, '#cartTotal', '$425');
});

test('全館 9 折（全部商品）：自訂品項一起折，行上不另外標', async () => {
  const page = await openCheckout(SHELF, [NINETY], 'p2');
  await scan(page, TOTE.barcode);
  await addCustom(page, '客製禮盒', 1200);
  await waitCount(page, '#cartLines .line', 2);
  await waitText(page, '#cartPromoOff', MINUS + '$155');
  await waitText(page, '#cartTotal', '$1,395');
  await waitCount(page, '#cartLines .line-tag', 0);
});

test('任選 3 件 100：三件 50 元的商品共收 100', async () => {
  const items = [
    { id: 'x', barcode: '4710000000011', name: '明信片', category: '紙品', price: 50, stock: null, promoId: 'p4', createdAt: 1, updatedAt: 1 },
    { id: 'y', barcode: '4710000000012', name: '書籤', category: '紙品', price: 50, stock: null, promoId: 'p4', createdAt: 2, updatedAt: 2 }
  ];
  const page = await openCheckout(items, [ANY3], 'p4');
  await scanAll(page, ['4710000000011', '4710000000011', '4710000000012']);
  await waitText(page, '#cartPromoOff', MINUS + '$50');
  await waitText(page, '#cartTotal', '$100');
  await waitText(page, cartLine('明信片') + ' .line-tag', MINUS + '$34');
  await waitText(page, cartLine('書籤') + ' .line-tag', MINUS + '$16');
});

test('優惠開著時改數量、刪品項，折扣跟著重算', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitText(page, '#cartTotal', '$700');
  await page.locator(cartLine('陶瓷杯') + ' .line-plus').click();
  // 四件仍只送一件（最便宜的 150）：350×2 + 150×2 − 150
  await waitText(page, '#cartTotal', '$850');
  await waitText(page, cartLine('陶瓷杯') + ' .line-tag', '送 1');
  await page.locator(cartLine('陶瓷杯') + ' .line-remove').click();
  await waitText(page, '#cartTotal', '$700');
  await waitText(page, '#cartPromoOff', '未達條件');
});

test('改了單價，送的是改價後最便宜的那件', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, CUP.barcode, CUP.barcode]);
  await waitText(page, cartLine('陶瓷杯') + ' .line-tag', '送 1');
  await page.locator(cartLine('帆布提袋') + ' .line-price').click();
  await waitVisible(page, '#dlgPad');
  await tapPad(page, '#padKeys', '100');
  await page.locator('#btnPadOk').click();
  await waitHidden(page, '#dlgPad');
  await waitText(page, cartLine('帆布提袋') + ' .line-tag', '送 1');
  await waitCount(page, cartLine('陶瓷杯') + ' .line-tag', 0);
  await waitText(page, '#cartTotal', '$300');
});

test('在商品頁把標記拿掉後，回到收銀頁那個商品就不算了', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitText(page, '#cartTotal', '$700');
  await page.locator('#tabs [data-tab="products"]').click();
  await page.locator(prodRow('陶瓷杯')).click();
  await waitVisible(page, '#dlgProduct');
  await page.locator('#pfPromo').selectOption('');
  await page.locator('#pfSave').click();
  await waitHidden(page, '#dlgProduct');
  await page.locator('#tabs [data-tab="checkout"]').click();
  await waitText(page, '#cartTotal', '$850');
  await waitText(page, '#cartPromoOff', '未達條件');
});

test('重新整理後，清單與折扣都還在', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitText(page, '#cartTotal', '$700');
  await page.reload();
  await waitCount(page, '#cartLines .line', 2);
  await waitText(page, '#cartTotal', '$700');
  await waitText(page, cartLine('陶瓷杯') + ' .line-tag', '送 1');
});

test('平板橫式：「優惠」鍵與貼紙行正常顯示', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1', TABLET);
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitVisible(page, '#btnPromo');
  await waitText(page, '#cartPromoOff', MINUS + '$150');
  await waitText(page, '#cartTotal', '$700');
  noErrors(page);
});

test('小螢幕手機（360×640）：三行品項加貼紙行時，動作列、貼紙行與結帳鍵都在畫面內', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1', { width: 360, height: 640 });
  await scanAll(page, [TOTE.barcode, POUCH.barcode, CUP.barcode, CUP.barcode]);
  await waitCount(page, '#cartLines .line', 3);
  for (const selector of ['#cartPromo', '#btnPromo', '#btnClear', '#btnPay']) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box, selector + ' 應該看得到');
    assert.ok(box.x >= 0 && box.x + box.width <= 360, selector + ' 左右超出畫面：' + JSON.stringify(box));
    assert.ok(box.y >= 0 && box.y + box.height <= 640, selector + ' 上下超出畫面：' + JSON.stringify(box));
  }
});

test('更窄的手機（320 寬）：動作列的四顆鍵排得下', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1', { width: 320, height: 640 });
  for (const selector of ['#btnPick', '#btnCustom', '#btnPromo', '#btnClear']) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 320, selector + ' 超出畫面：' + JSON.stringify(box));
  }
});

// 「選商品」是手機與平板直放時最常按的鍵：用黃色外框標出來。整塊黃色留給開著的「優惠」鍵，兩者才分得出來。
const YELLOW = 'rgb(255, 210, 63)';
const actionLook = (page) => page.evaluate(() => {
  const look = (selector) => {
    const el = document.querySelector(selector);
    const s = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return {
      frame: Array.from(new Set([s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor])).join(' / '),
      frameWidth: Array.from(new Set([s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth])).join(' / '),
      frameStyle: s.borderTopStyle,
      bg: s.backgroundColor,
      color: s.color,
      bold: Number(s.fontWeight) >= 700,
      char: Math.round(parseFloat(s.fontSize)),
      left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height)
    };
  };
  return { pick: look('#btnPick'), custom: look('#btnCustom'), promo: look('#btnPromo'), clear: look('#btnClear'), row: Math.round(document.querySelector('.cart-actions').getBoundingClientRect().left) };
});

test('收銀頁的「選商品」鍵有黃色外框、字加粗、中間不塗滿；旁邊的鍵照舊', async () => {
  const page = await openCheckout(SHELF, [B2G1], null);
  const look = await actionLook(page);
  assert.equal(look.pick.frame, YELLOW, '「選商品」四邊的外框都要是價格貼紙的黃色');
  assert.equal(look.pick.frameWidth, '2px');
  assert.equal(look.pick.frameStyle, 'solid');
  assert.equal(look.pick.bg, 'rgba(0, 0, 0, 0)', '「選商品」中間不塗滿');
  assert.equal(look.pick.color, 'rgb(255, 255, 255)');
  assert.equal(look.pick.bold, true);
  assert.equal(look.custom.frame, 'rgb(53, 100, 90)', '「自訂品項」維持原本的框線');
  assert.equal(look.custom.frameWidth, '1px');
  assert.equal(look.custom.bold, false);
  assert.equal(look.promo.frame, 'rgb(53, 100, 90)', '沒開優惠時「優惠」鍵維持原本的框線');
  assert.equal(look.promo.bg, 'rgba(0, 0, 0, 0)');
});

test('優惠開著時，「優惠」鍵照舊整塊黃色，「選商品」只有外框：兩顆分得出來', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await waitVisible(page, '#cartPromo');
  const look = await actionLook(page);
  assert.equal(look.promo.bg, YELLOW, '開著的「優惠」鍵要整塊黃色');
  assert.equal(look.promo.bold, true);
  assert.equal(look.pick.bg, 'rgba(0, 0, 0, 0)', '「選商品」不能也整塊黃色');
  assert.equal(look.pick.frame, YELLOW);
  assert.equal(await page.locator('#cartPromoName').textContent(), '買二送一', '清單底下的優惠貼紙行還在');
});

test('「選商品」加了外框之後位置和大小不變：同一排最左邊、和旁邊的鍵一樣高、沒有變寬', async () => {
  for (const vp of [PHONE, { width: 360, height: 640 }, { width: 320, height: 640 }, { width: 768, height: 1024 }]) {
    const page = await openCheckout(SHELF, [B2G1], 'p1', vp);
    const look = await actionLook(page);
    const where = vp.width + ' 寬：' + JSON.stringify(look);
    assert.equal(look.pick.left, look.row, '「選商品」要在這一排的最左邊。' + where);
    assert.deepEqual([look.custom.top, look.promo.top, look.clear.top], [look.pick.top, look.pick.top, look.pick.top], '四顆鍵要在同一排。' + where);
    assert.deepEqual([look.pick.height, look.custom.height, look.promo.height], [44, 44, 44], where);
    // 兩顆鍵的字一樣大、內距加框線也一樣寬，所以少一個字就剛好窄一個字寬（外框多的 1px 從內距扣回來）。
    assert.equal(look.pick.char, look.custom.char, where);
    assert.equal(look.custom.width - look.pick.width, look.pick.char, '「選商品」比「自訂品項」少一個字，就該剛好窄一個字寬。' + where);
    assert.ok(look.clear.left + look.clear.width <= vp.width, '「清空」超出畫面。' + where);
  }
});

// ---------- 紀錄：顯示折扣 ----------

async function openSales(page) {
  await page.locator('#tabs [data-tab="sales"]').click();
  await waitVisible(page, '#view-sales');
}

test('紀錄頁：當日折扣、交易列的優惠名稱，明細列出原價、折扣與合計', async () => {
  const page = await openCheckout(SHELF, [B2G1], 'p1');
  await scanAll(page, [TOTE.barcode, TOTE.barcode, CUP.barcode]);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');

  await openSales(page);
  await waitText(page, '#sumTotal', '$700');
  await waitText(page, '#sumDiscount', '$150');
  await waitText(page, '#salesList .row .row-price', '$700');
  await waitText(page, '#salesList .row .row-promo', '買二送一');
  await page.locator('#salesList .row').click();
  await waitVisible(page, '#dlgSale');
  await waitVisible(page, '#saleBreakdown');
  await waitText(page, '#saleSubtotal', '$850');
  await waitText(page, '#salePromoName', '買二送一');
  await waitText(page, '#saleDiscount', MINUS + '$150');
  await waitText(page, '#saleTotal', '$700');
  await waitText(page, '#saleItems li:nth-child(2) .item-tag', '送 1');
  await waitCount(page, '#saleItems li:nth-child(1) .item-tag', 0);
  noErrors(page);
});

test('沒有折扣的交易：明細不顯示原價與折扣，當日折扣為 $0', async () => {
  const page = await openCheckout(SHELF);
  await scan(page, TOTE.barcode);
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await openSales(page);
  await waitText(page, '#sumDiscount', '$0');
  await waitCount(page, '#salesList .row-promo', 0);
  await page.locator('#salesList .row').click();
  await waitVisible(page, '#dlgSale');
  await waitHidden(page, '#saleBreakdown');
  await waitText(page, '#saleTotal', '$350');
});

test('1.0.0 留下的舊交易（沒有折扣與位置欄位）照常顯示，可以作廢（審查重點 5）', async () => {
  const page = await openCheckout([TOTE]);
  await page.evaluate(async function () {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    const now = Date.now();
    const day = core.dayKey(now);
    const dump = await store.exportAll();
    dump.sales = [{
      id: 'old1', no: core.saleNo(day, 1), time: now, day: day,
      items: [{ productId: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, qty: 1, subtotal: 350 }],
      total: 350, qty: 1, payMethod: '現金', paid: 500, change: 150, voided: false, voidedAt: null
    }];
    await store.importAll(dump);
  });
  await page.reload();
  await waitText(page, '#todayTotal', '$350');
  await openSales(page);
  await waitText(page, '#sumTotal', '$350');
  await waitText(page, '#sumDiscount', '$0');
  await waitCount(page, '#salesList .row-promo', 0);
  await page.locator('#salesList .row').click();
  await waitVisible(page, '#dlgSale');
  await waitHidden(page, '#saleBreakdown');
  await waitText(page, '#saleTotal', '$350');
  await waitCount(page, '#saleItems .item-tag', 0);
  await page.locator('#btnSaleVoid').click();
  await page.locator('#btnConfirmOk').click();
  await waitHidden(page, '#dlgSale');
  await waitText(page, '#sumTotal', '$0');
  assert.equal((await dbProducts(page))[0].stock, 6);
  noErrors(page);
});
