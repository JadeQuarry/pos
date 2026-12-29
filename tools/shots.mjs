// 開發用：放入示範商品後，把各畫面截圖存到指定資料夾，方便檢視版面。
// 用法：node tools/shots.mjs /tmp/shots

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { startHarness, PHONE, TABLET, scan, tapPad } from '../tests/e2e/helpers.mjs';

const out = process.argv[2] || '/tmp/shots';
const only = process.argv[3] || '';

const P = (id, barcode, name, category, price, stock) => ({ id, barcode, name, category, price, stock, createdAt: 1, updatedAt: 1 });
export const DEMO = [
  P('p01', '4710000000001', '帆布提袋', '提袋', 680, 5),
  P('p02', '4710000000002', '束口收納袋', '收納', 880, 3),
  P('p03', '', '木質杯墊', '餐桌', 150, 12),
  P('p04', '4710000000004', '明信片（組）', '紙品', 120, null),
  P('p05', '4710000000005', '小提袋', '提袋', 520, 0),
  P('p06', '4710000000006', '玻璃保溫瓶', '禮品', 1280, 2),
  P('p07', '', '書籤', '餐桌', 250, 6),
  P('p08', '2000000000015', '禮品包裝', '加購', 50, null),
  P('p09', '4710000000009', '手工香皂（小）', '提袋', 350, 8),
  P('p10', '', '迷你徽章', '餐桌', 199, 15),
  P('p11', '4710000000011', '桌曆（中）', '桌上用品', 900, null)
];

const h = await startHarness();
await mkdir(out, { recursive: true });
const shot = async (page, name) => {
  if (only && name.indexOf(only) < 0) return;
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(out, name + '.png') });
};

try {
  // 手機：收銀
  let page = await h.open(PHONE, DEMO);
  await shot(page, 'phone-1-empty');
  await scan(page, '4710000000001');
  await scan(page, '4710000000001');
  await scan(page, '4710000000004');
  await scan(page, '2000000000015');
  await shot(page, 'phone-2-cart');
  await page.locator('#btnPick').click();
  await shot(page, 'phone-3-picker');
  await page.locator('#btnPickerDone').click();
  await page.locator('#btnPay').click();
  await tapPad(page, '#payPad', '2000');
  await shot(page, 'phone-4-pay');
  await page.locator('#btnPayDone').click();
  await shot(page, 'phone-5-done');
  await page.locator('#btnPayNext').click();
  await scan(page, '4719999999990');
  await shot(page, 'phone-6-newproduct');
  await page.locator('#pfCancel').click();
  await page.locator('#btnCustom').click();
  await tapPad(page, '#customPad', '1200');
  await shot(page, 'phone-7-custom');
  await page.locator('#btnCustomCancel').click();

  for (const tab of ['products', 'sales', 'more']) {
    await page.locator('#tabs [data-tab="' + tab + '"]').click();
    await shot(page, 'phone-8-' + tab);
  }

  // 平板橫式：收銀
  page = await h.open(TABLET, DEMO);
  await scan(page, '4710000000002');
  await scan(page, '4710000000006');
  await page.locator('#pickerList .tile', { hasText: '木質杯墊' }).click();
  await shot(page, 'tablet-1-checkout');
  await page.locator('#btnPay').click();
  await shot(page, 'tablet-2-pay');
  await page.locator('#btnPayCancel').click();
  for (const tab of ['products', 'sales', 'more']) {
    await page.locator('#tabs [data-tab="' + tab + '"]').click();
    await shot(page, 'tablet-3-' + tab);
  }
} finally {
  await h.close();
}
console.log('截圖已存到 ' + out);
