// 封存視窗（擁有人在試算表選單按「封存舊交易」開的那個）：把小程式產生的網頁放進瀏覽器，
// 用假的 google.script.run 代替 Google，確認兩顆鍵的行為與顯示的文字。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, noErrors } from './helpers.mjs';
import { gs } from '../mock-cloud.mjs';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

// 假的 Google：記下被呼叫了什麼；測試用 window.__finish(結果) 或 window.__fail(訊息) 決定回什麼。
const STUB = `<script>
  window.__calls = [];
  window.__closed = false;
  (function () {
    var pending = null;
    function runner(ok, bad) {
      var call = function (name) { return function (months) { window.__calls.push([name, months]); pending = { ok: ok, bad: bad }; }; };
      return { archivePreview: call('archivePreview'), archiveNow: call('archiveNow') };
    }
    window.google = { script: {
      host: { close: function () { window.__closed = true; } },
      run: { withSuccessHandler: function (ok) { return { withFailureHandler: function (bad) { return runner(ok, bad); } }; } }
    } };
    window.__finish = function (result) { var p = pending; pending = null; p.ok(result); };
    window.__fail = function (message) { var p = pending; pending = null; p.bad(new Error(message)); };
  })();
</script>`;

async function openDialog(info, viewport) {
  const page = await h.open(viewport || { width: 520, height: 560 }, []);
  page.errors.length = 0;
  await page.setContent('<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>封存舊交易</title></head><body>' + STUB
    + gs.archiveDialogHtml(Object.assign({ id: 'abcDEF_123-xyz', rows: 31204, months: 12 }, info || {})) + '</body></html>');
  return page;
}
const disabled = (page, id) => page.locator('#' + id).isDisabled();
const msg = (page) => page.locator('#msg').textContent();
const PREVIEW = { dry: true, months: 12, day: '2026-01-01', salesMoved: 23000, salesKept: 8000, rebased: 12, before: 31204, after: 8216, epoch: 1, floor: 1 };

test('一打開：寫出目前幾列（有千分位）、「建立副本」的連結是這一份試算表的、月數預設 12；還沒勾「副本已經做好了」之前不能開始封存', async () => {
  const page = await openDialog();
  assert.equal(await page.locator('#rows').textContent(), '31,204');
  assert.equal(await page.locator('#copy').getAttribute('href'), 'https://docs.google.com/spreadsheets/d/abcDEF_123-xyz/copy');
  assert.equal(await page.locator('#copy').getAttribute('target'), '_blank');
  assert.equal(await page.locator('#months').inputValue(), '12');
  assert.equal(await disabled(page, 'go'), true);
  assert.equal(await disabled(page, 'preview'), false);
  await page.locator('#done').check();
  assert.equal(await disabled(page, 'go'), false);
  await page.locator('#done').uncheck();
  assert.equal(await disabled(page, 'go'), true);
  assert.deepEqual(await page.evaluate(() => window.__calls), []);
  noErrors(page);
});

test('先試算：把月數交給小程式，等的時候兩顆鍵都不能按；結果寫出會移出幾筆、log 變幾列，並說明沒有動到資料', async () => {
  const page = await openDialog();
  await page.locator('#months').fill('6');
  await page.locator('#preview').click();
  assert.deepEqual(await page.evaluate(() => window.__calls), [['archivePreview', '6']]);
  assert.match(await msg(page), /試算中/);
  assert.equal(await disabled(page, 'preview'), true);
  assert.equal(await disabled(page, 'go'), true);
  await page.evaluate((r) => window.__finish(r), PREVIEW);
  const text = await msg(page);
  assert.match(text, /2026-01-01 以前的交易 23,000 筆會移出/);
  assert.match(text, /留下 8,000 筆/);
  assert.match(text, /從 31,204 列變成 8,216 列/);
  assert.match(text, /沒有動到任何資料/);
  assert.equal(await disabled(page, 'preview'), false);
  assert.equal(await disabled(page, 'go'), true, '還沒勾副本');
  noErrors(page);
});

test('試算結果沒有可以移出的：直接說沒有', async () => {
  const page = await openDialog({ rows: 40 });
  await page.locator('#preview').click();
  await page.evaluate((r) => window.__finish(r), Object.assign({}, PREVIEW, { salesMoved: 0, salesKept: 30, before: 40, after: 40 }));
  assert.match(await msg(page), /沒有 2026-01-01 以前的交易可以移出，log 維持 40 列/);
  noErrors(page);
});

test('開始封存：勾了副本才按得下去；完成後寫出結果，兩顆鍵都不能再按（不會不小心再封存一次）', async () => {
  const page = await openDialog();
  await page.locator('#done').check();
  await page.locator('#go').click();
  assert.deepEqual(await page.evaluate(() => window.__calls), [['archiveNow', '12']]);
  assert.match(await msg(page), /封存中/);
  assert.equal(await disabled(page, 'go'), true);
  await page.evaluate((r) => window.__finish(r), Object.assign({}, PREVIEW, { dry: false }));
  const text = await msg(page);
  assert.match(text, /封存完成/);
  assert.match(text, /23,000 筆已經移出/);
  assert.match(text, /從 31,204 列變成 8,216 列/);
  assert.match(text, /各台下次同步會自動跟上/);
  assert.match(text, /先更新 App/);
  assert.equal(await disabled(page, 'go'), true);
  assert.equal(await disabled(page, 'preview'), true);
  noErrors(page);
});

test('小程式回報失敗：寫出原因；封存失敗時另外說明資料不會壞、可以再試；兩顆鍵恢復可以按', async () => {
  const page = await openDialog();
  await page.locator('#done').check();
  await page.locator('#go').click();
  await page.evaluate(() => window.__fail('有裝置正在同步，請過一分鐘再試一次'));
  let text = await msg(page);
  assert.match(text, /^沒有完成：有裝置正在同步，請過一分鐘再試一次/);
  assert.match(text, /資料不會因此壞掉/);
  assert.equal(await disabled(page, 'go'), false);
  await page.locator('#preview').click();
  await page.evaluate(() => window.__fail('要保留幾個月，請填 1 到 120 的整數'));
  text = await msg(page);
  assert.equal(text, '沒有完成：要保留幾個月，請填 1 到 120 的整數');
  assert.equal(await disabled(page, 'preview'), false);
  noErrors(page);
});

test('等待中連點不會送出第二次；「關閉」會關掉視窗', async () => {
  const page = await openDialog();
  await page.locator('#preview').click();
  // 等待中按鍵是灰的；就算按鍵被硬打開再按，也不會送出第二次。
  await page.evaluate(() => {
    for (const id of ['preview', 'go']) {
      const button = document.getElementById(id);
      button.disabled = false;
      button.click();
    }
  });
  assert.equal(await page.evaluate(() => window.__calls.length), 1);
  await page.locator('#close').click();
  assert.equal(await page.evaluate(() => window.__closed), true);
  noErrors(page);
});

test('視窗內容放得進 Google 給的大小（寬 520、高 560），不用左右捲動', async () => {
  const page = await openDialog();
  await page.locator('#done').check();
  await page.locator('#go').click();
  await page.evaluate((r) => window.__finish(r), Object.assign({}, PREVIEW, { dry: false }));
  const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, h: document.documentElement.scrollHeight }));
  assert.ok(size.w <= size.cw, JSON.stringify(size));
  assert.ok(size.h <= 560, '內容高 ' + size.h);
  noErrors(page);
});

test('試算表的編號如果混進奇怪的字：不會放進網頁', () => {
  const html = gs.archiveDialogHtml({ id: '"><script>alert(1)</script>', rows: 5, months: 12 });
  assert.equal(html.indexOf('alert(1)'), -1);
  assert.ok(html.indexOf('"id":""') >= 0);
});
