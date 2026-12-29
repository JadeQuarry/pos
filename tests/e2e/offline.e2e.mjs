import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../tools/serve.mjs';
import {
  startHarness, PHONE, TOTE, POUCH, ready,
  scan, dbSales, waitText, waitVisible, waitHidden, noErrors
} from './helpers.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// 等離線快取準備好並接管頁面。
async function controlled(page) {
  await page.waitForFunction(async () => {
    if (!navigator.serviceWorker) return false;
    await navigator.serviceWorker.ready;
    return !!navigator.serviceWorker.controller;
  }, null, { timeout: 8000 });
}

test('開過一次之後，沒有網路也能開啟、切換每個分頁並完成結帳', async () => {
  const page = await h.open(PHONE, [TOTE, POUCH], { serviceWorkers: 'allow' });
  await controlled(page);
  assert.equal(await page.locator('#btnUpdate').isVisible(), false);

  await page.context().setOffline(true);
  await page.reload();
  await ready(page);
  for (const tab of ['products', 'sales', 'more', 'checkout']) {
    await page.locator('#tabs [data-tab="' + tab + '"]').click();
    await waitVisible(page, '#view-' + tab);
  }
  await scan(page, TOTE.barcode);
  await waitText(page, '#cartLines .line .line-name', '帆布提袋');
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  await page.locator('#btnPayNext').click();
  await waitHidden(page, '#dlgPay');
  assert.equal((await dbSales(page)).length, 1);
  // 數字字型也要離線可用
  assert.equal(await page.evaluate(() => document.fonts.check('600 20px "Barlow Condensed"')), true);
  noErrors(page);
});

test('可以安裝到主畫面：manifest 設定正確，圖示尺寸與宣告相符', async () => {
  const page = await h.open(PHONE, []);
  const info = await page.evaluate(async () => {
    const link = document.querySelector('link[rel="manifest"]');
    const m = await (await fetch(link.href)).json();
    const icons = [];
    for (const icon of m.icons) {
      const res = await fetch(new URL(icon.src, link.href));
      const bmp = await createImageBitmap(await res.blob());
      icons.push({
        sizes: icon.sizes, purpose: icon.purpose, declared: icon.type,
        served: res.headers.get('content-type'), actual: bmp.width + 'x' + bmp.height
      });
    }
    return { name: m.name, shortName: m.short_name, display: m.display, start: m.start_url, scope: m.scope, lang: m.lang, icons: icons };
  });
  assert.equal(info.display, 'standalone');
  assert.equal(info.start, './');
  assert.equal(info.scope, './');
  assert.equal(info.lang, 'zh-TW');
  assert.ok(info.name.length > 0 && info.shortName.length > 0 && info.shortName.length <= 12);
  info.icons.forEach(icon => {
    assert.equal(icon.actual, icon.sizes, '圖示實際尺寸要與宣告相同');
    assert.equal(icon.served, 'image/png');
    assert.equal(icon.declared, 'image/png');
  });
  const kinds = info.icons.map(i => i.sizes + ' ' + i.purpose).sort();
  assert.deepEqual(kinds, ['192x192 any', '512x512 any', '512x512 maskable']);
});

test('畫面顯示的版本與離線快取的版本一致', async () => {
  const page = await h.open(PHONE, [], { serviceWorkers: 'allow' });
  await controlled(page);
  await page.locator('#tabs [data-tab="more"]').click();
  const shown = (await page.locator('#appVersion').textContent()).trim();
  assert.match(shown, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(await page.evaluate(() => caches.keys()), ['pos-' + shown]);
});

test('這一版是 1.1.0，離線快取裡有優惠與定位的程式', async () => {
  const page = await h.open(PHONE, [], { serviceWorkers: 'allow' });
  await controlled(page);
  await page.locator('#tabs [data-tab="more"]').click();
  await waitText(page, '#appVersion', '1.1.0');
  const cached = await page.evaluate(async () => {
    const cache = await caches.open('pos-1.1.0');
    return (await cache.keys()).map(r => new URL(r.url).pathname);
  });
  for (const file of ['js/promo.js', 'js/geo.js', 'js/view-promos.js']) {
    assert.ok(cached.some(p => p.endsWith('/' + file)), '離線快取少了 ' + file);
  }
});

test('沒有網路時，優惠照樣計算、結帳照樣記下折扣', async () => {
  const page = await h.open(PHONE, [Object.assign({}, TOTE, { promoId: 'p1' })], { serviceWorkers: 'allow' });
  await controlled(page);
  await page.evaluate(async () => {
    const store = await (await import('./js/store.js')).openStore();
    await store.savePromo({ id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 1, updatedAt: 1 });
    await store.setActivePromo('p1');
  });
  await page.context().setOffline(true);
  await page.reload();
  await ready(page);
  for (let i = 0; i < 3; i++) await scan(page, TOTE.barcode);
  await waitText(page, '#cartTotal', '$700');
  await page.locator('#btnPay').click();
  await page.locator('#payQuick [data-quick="exact"]').click();
  await page.locator('#btnPayDone').click();
  await waitVisible(page, '#payDone');
  const sale = (await dbSales(page))[0];
  assert.deepEqual([sale.subtotal, sale.discount, sale.total], [1050, 350, 700]);
  await page.context().setOffline(false);
  noErrors(page);
});

test('發布新版後出現更新鍵；按下才換成新版，並清掉舊的離線快取', async () => {
  const site = await mkdtemp(path.join(os.tmpdir(), 'pos-update-'));
  const skip = /^(node_modules|\.git|\.superpowers|tests|docs)(\/|$)/;
  await cp(ROOT, site, { recursive: true, filter: (src) => !skip.test(path.relative(ROOT, src)) });
  const server = await startServer(site, 0);
  try {
    const page = await h.open(PHONE, [], { serviceWorkers: 'allow', url: server.url });
    await controlled(page);
    const oldKeys = await page.evaluate(() => caches.keys());
    assert.equal(oldKeys.length, 1);

    // 模擬發布新版：線上的 sw.js 版本號變了
    const swFile = path.join(site, 'sw.js');
    const original = await readFile(swFile, 'utf8');
    const bumped = original.replace(/const VERSION = '[^']+'/, "const VERSION = '9.9.9'");
    assert.notEqual(bumped, original);
    await writeFile(swFile, bumped);
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });

    await waitVisible(page, '#btnUpdate');
    // 還沒按之前，舊版仍照常運作
    assert.deepEqual((await page.evaluate(() => caches.keys())).filter(k => k === oldKeys[0]), oldKeys);

    await Promise.all([page.waitForNavigation(), page.locator('#btnUpdate').click()]);
    await ready(page);
    await page.waitForFunction(async () => {
      const keys = await caches.keys();
      return keys.length === 1 && keys[0] === 'pos-9.9.9';
    }, null, { timeout: 5000 });
    assert.equal(await page.locator('#btnUpdate').isVisible(), false);
  } finally {
    await server.close();
    await rm(site, { recursive: true, force: true });
  }
});
