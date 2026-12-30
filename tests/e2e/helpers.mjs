// 端對端測試共用工具：開伺服器、開 Chrome、模擬掃描槍、讀資料庫。

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../tools/serve.mjs';

function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch (e) {
    return createRequire('/opt/npm-tools/node_modules/')('playwright');
  }
}

export const PHONE = { width: 412, height: 915 };
export const TABLET = { width: 1280, height: 800 };

export const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 1 };
export const POUCH = { id: 'b', barcode: '4710000000002', name: '束口收納袋', category: '收納', price: 880, stock: null, createdAt: 2, updatedAt: 2 };
export const COASTER = { id: 'c', barcode: '', name: '木質杯墊', category: '餐桌', price: 150, stock: 12, createdAt: 3, updatedAt: 3 };

export const B2G1 = { id: 'p1', name: '買二送一', type: 'bxgy', scope: 'marked', buy: 2, free: 1, createdAt: 10, updatedAt: 10 };
export const NINETY = { id: 'p2', name: '全館 9 折', type: 'percent', scope: 'all', pay: 90, createdAt: 20, updatedAt: 20 };

// 商品標記成參加某個優惠。
export const marked = (product, promoId) => Object.assign({}, product, { promoId: promoId });

export async function startHarness() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const server = await startServer(root, 0);
  const browser = await loadPlaywright().chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    // 測試只連本機；其餘連線（Chrome 自己的背景連線）導向不存在的代理，避免往外送。
    args: ['--no-sandbox', '--no-first-run', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps', '--proxy-server=http://127.0.0.1:9'],
    // 測試機沒有設定語系時，Linux 版 Chrome 會把中文下載檔名丟掉（變成 download）。
    // Android 一律是 UTF-8，所以這裡明確指定，才測得到真實情況。
    env: Object.assign({}, process.env, { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' })
  });
  const contexts = [];

  return {
    url: server.url,

    // 每次呼叫都是全新的瀏覽器環境（資料庫是空的），可預先放入商品。
    async open(viewport, products, options) {
      const opts = options || {};
      const settings = {
        viewport: viewport,
        locale: 'zh-TW',
        timezoneId: 'Asia/Taipei',
        acceptDownloads: true,
        serviceWorkers: opts.serviceWorkers || 'block'
      };
      // 定位：geolocation 是假裝的所在位置；permissions 給 ['geolocation'] 才算使用者允許。
      if (opts.geolocation) settings.geolocation = opts.geolocation;
      // 觸控螢幕（手機、POS 機）：給 hasTouch 才能送出手指的點按。
      if (opts.hasTouch) settings.hasTouch = true;
      if (opts.permissions) settings.permissions = opts.permissions;
      const context = await browser.newContext(settings);
      contexts.push(context);
      if (opts.initScript) await context.addInitScript(opts.initScript);
      // 多台共用：頁面一開就可能連雲端（例如用 #link= 網址開啟），所以要在載入前就接上假雲端。
      if (opts.cloud) await routeCloud(context, opts.cloud);
      const page = await context.newPage();
      page.errors = [];
      page.on('pageerror', function (e) { page.errors.push('pageerror: ' + e.message); });
      page.on('console', function (m) { if (m.type() === 'error') page.errors.push('console: ' + m.text()); });
      page.on('response', function (r) { if (r.status() >= 400) page.errors.push('HTTP ' + r.status() + ' ' + r.url()); });
      await page.goto(opts.url || server.url);
      await ready(page);
      if (products && products.length) {
        await page.evaluate(async function (list) {
          const m = await import('./js/store.js');
          await (await m.openStore()).putProducts(list);
        }, products);
        await page.reload();
        await ready(page);
      }
      return page;
    },

    async close() {
      for (const c of contexts) await c.close();
      await browser.close();
      await server.close();
    }
  };
}

// 多台共用：把送往 Google 的連線交給假雲端（tests/mock-cloud.mjs 的 createCloud）。
// target 可以是頁面或瀏覽器環境。cloud.offline = true 時讓連線失敗；cloud.requests 記下每一次連線。
export async function routeCloud(target, cloud) {
  const context = typeof target.context === 'function' ? target.context() : target;
  cloud.requests = cloud.requests || [];
  await context.route('https://script.google.com/**', async function (route) {
    const request = route.request();
    cloud.requests.push({ url: request.url(), method: request.method(), type: request.headers()['content-type'] || '' });
    if (cloud.offline) { await route.abort('internetdisconnected'); return; }
    let body = null;
    try { body = JSON.parse(request.postData() || ''); } catch (e) { body = null; }
    let result;
    try { result = cloud.handle(body); } catch (e) { await route.abort('failed'); return; }
    await route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify(result)
    });
  });
}

export async function ready(page) {
  await page.waitForFunction(function () { return document.documentElement.getAttribute('data-ready') === '1'; }, null, { timeout: 5000 });
}

// 掃描槍：很快地逐字輸入，最後按 Enter。
export async function scan(page, code) {
  await page.keyboard.type(code, { delay: 5 });
  await page.keyboard.press('Enter');
}

// 注音等輸入法啟用時的實體按鍵：key 被輸入法吃掉，只剩實體按鍵位置（code）。
export async function imeScan(page, code) {
  await page.evaluate(async function (text) {
    const fire = function (key, code) {
      (document.activeElement || document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: key, code: code, bubbles: true, cancelable: true })
      );
    };
    for (const ch of text) {
      fire('Process', /\d/.test(ch) ? 'Digit' + ch : 'Key' + ch.toUpperCase());
      await new Promise(function (r) { setTimeout(r, 5); });
    }
    fire('Enter', 'Enter');
  }, code);
}

// 直接寫入交易（可指定時間與作廢），再重新載入頁面。
// entries：[{ items: [[商品, 數量], …], method, time, voided }]
export async function seedSales(page, entries) {
  await page.evaluate(async function (list) {
    const store = await (await import('./js/store.js')).openStore();
    const core = await import('./js/core.js');
    for (const e of list) {
      let cart = core.emptyCart();
      e.items.forEach(function (pair) { cart = core.addProduct(cart, pair[0], pair[1]); });
      const cash = !e.method || e.method === '現金';
      const sale = await store.createSale({ cart: cart, payMethod: e.method || '現金', paid: cash ? 100000 : null, time: e.time });
      if (e.voided) await store.voidSale(sale.id, e.time + 60000);
    }
  }, entries);
  await page.reload();
  await ready(page);
}

// 直接寫入優惠（可指定開著哪一個），再重新載入頁面。
export async function seedPromos(page, promos, activeId) {
  await page.evaluate(async function (args) {
    const store = await (await import('./js/store.js')).openStore();
    for (const p of args.promos) await store.savePromo(p);
    if (args.activeId) await store.setActivePromo(args.activeId);
  }, { promos: promos, activeId: activeId || null });
  await page.reload();
  await ready(page);
}

// 直接把「記錄位置」打開，再重新載入頁面。
export async function enableGps(page) {
  await page.evaluate(async function () {
    const m = await import('./js/store.js');
    await (await m.openStore()).setMeta('gps', true);
  });
  await page.reload();
  await ready(page);
}

export function dbPromos(page) {
  return page.evaluate(async function () {
    const m = await import('./js/store.js');
    return (await m.openStore()).getPromos();
  });
}

export function dbMeta(page, key) {
  return page.evaluate(async function (k) {
    const m = await import('./js/store.js');
    return (await m.openStore()).getMeta(k, null);
  }, key);
}

export function dbSales(page) {
  return page.evaluate(async function () {
    const m = await import('./js/store.js');
    return (await m.openStore()).getAllSales();
  });
}

export function dbProducts(page) {
  return page.evaluate(async function () {
    const m = await import('./js/store.js');
    return (await m.openStore()).getAllProducts();
  });
}

const squash = function (s) { return String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim(); };

export async function textOf(page, selector) {
  return squash(await page.locator(selector).first().textContent());
}

// 反覆查看直到符合；逾時就報出實際看到的內容。選擇器可用 Playwright 的寫法（如 :has、:text-is）。
async function poll(read, matches) {
  const deadline = Date.now() + 3000;
  let actual = await read();
  while (!matches(actual) && Date.now() < deadline) {
    await new Promise(function (r) { setTimeout(r, 40); });
    actual = await read();
  }
  return actual;
}

export async function waitText(page, selector, want) {
  const read = async function () {
    const loc = page.locator(selector).first();
    return (await loc.count()) ? squash(await loc.textContent()) : '（找不到元素）';
  };
  const actual = await poll(read, function (t) { return t === want; });
  if (actual !== want) assert.fail(selector + ' 應為「' + want + '」，實際為「' + actual + '」');
}

export async function waitCount(page, selector, want) {
  const actual = await poll(function () { return page.locator(selector).count(); }, function (n) { return n === want; });
  if (actual !== want) assert.fail(selector + ' 應有 ' + want + ' 個，實際 ' + actual + ' 個');
}

export async function waitVisible(page, selector) {
  try {
    await page.locator(selector).first().waitFor({ state: 'visible', timeout: 3000 });
  } catch (e) {
    assert.fail('等不到 ' + selector + ' 出現');
  }
}

export async function waitHidden(page, selector) {
  try {
    await page.locator(selector).first().waitFor({ state: 'hidden', timeout: 3000 });
  } catch (e) {
    assert.fail('等不到 ' + selector + ' 消失');
  }
}

// 在螢幕數字鍵盤上依序點數字。
export async function tapPad(page, padSelector, digits) {
  for (const d of String(digits)) {
    await page.locator(padSelector + ' [data-pad="' + d + '"]').click();
  }
}

export async function toastTexts(page) {
  return page.locator('#toasts .toast').allTextContents();
}

export function noErrors(page) {
  assert.deepEqual(page.errors, [], '頁面不應該有錯誤訊息');
}
