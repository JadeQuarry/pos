// 問題紀錄的文字規則（apps-script/Code.gs 的 problemText、followWords、followLineOf）：
// 線上出錯時，寫進試算表「問題紀錄」分頁的那一行原因長什麼樣；「商品」分頁提示裡「上次自動跟上」那一行怎麼寫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gs } from './mock-cloud.mjs';

// Apps Script（V8）丟出來的錯誤，stack 長這樣：第一行是訊息，後面每一行「at 函式 (檔名:行:欄)」。
function fakeError(message, frames) {
  const err = new Error(message);
  err.stack = 'Error: ' + message + '\n' + frames.map((one) => '    at ' + one).join('\n');
  return err;
}

test('原因：訊息＋出錯的位置（函式:行號，從最裡面往外）', () => {
  const err = fakeError('資料的列數或欄數和範圍不符', ['followProducts_ (巨集:1923:15)', 'followAfter_ (巨集:1860:18)', 'doPost (巨集:1420:5)']);
  assert.equal(gs.problemText(err, []), 'Error: 資料的列數或欄數和範圍不符（followProducts_:1923 ← followAfter_:1860 ← doPost:1420）');
});

test('位置最多寫 5 層；看不懂的那幾行跳過', () => {
  const err = fakeError('壞了', ['a (巨集:1:1)', 'b (巨集:2:1)', '這一行不是位置', 'c (巨集:3:1)', 'd (巨集:4:1)', 'e (巨集:5:1)', 'f (巨集:6:1)', 'g (巨集:7:1)']);
  assert.equal(gs.problemText(err, []), 'Error: 壞了（a:1 ← b:2 ← c:3 ← d:4 ← e:5）');
});

test('沒有位置可寫（沒有 stack、或 stack 只有訊息）：只寫訊息', () => {
  const plain = new Error('壞了');
  plain.stack = undefined;
  assert.equal(gs.problemText(plain, []), 'Error: 壞了');
  assert.equal(gs.problemText(fakeError('壞了', []), []), 'Error: 壞了');
  const typed = new TypeError('x is not a function');
  typed.stack = 'TypeError: x is not a function\n    at run (巨集:10:3)';
  assert.equal(gs.problemText(typed, []), 'TypeError: x is not a function（run:10）');
});

test('不是 Error 的東西（字串、undefined、物件）：照字面寫', () => {
  assert.equal(gs.problemText('直接丟一個字串', []), '直接丟一個字串');
  assert.equal(gs.problemText(undefined, []), 'undefined');
  assert.equal(gs.problemText(null, []), 'null');
  assert.equal(gs.problemText({ message: '只有訊息' }, []), 'Error: 只有訊息');
});

test('訊息裡的換行壓成一行（一個問題在表上只佔一格、一行字）', () => {
  const err = fakeError('第一行\n第二行\r\n第三行', ['run (巨集:10:3)']);
  err.message = '第一行\n第二行\r\n第三行';
  assert.equal(gs.problemText(err, []), 'Error: 第一行 第二行 第三行（run:10）');
});

test('連結碼、裝置密碼出現在訊息裡就遮住；太短的字（不到 6 個字）不當成要遮的東西', () => {
  const key = 'K'.repeat(43);
  const secret = 's'.repeat(43);
  const err = fakeError('比對失敗：' + key + ' 和 ' + secret + '，再一次 ' + key, ['check (巨集:5:1)']);
  const text = gs.problemText(err, [key, secret, undefined, 12345, '', 'ab']);
  assert.equal(text.indexOf(key), -1);
  assert.equal(text.indexOf(secret), -1);
  assert.equal(text, 'Error: 比對失敗：〔已遮住〕 和 〔已遮住〕，再一次 〔已遮住〕（check:5）');
  // 「ab」太短，不遮（不然一般的字都會被換掉）。
  assert.equal(gs.problemText(new Error('abc lab'), ['ab']).indexOf('〔已遮住〕'), -1);
});

test('太長就截斷：最多 500 個字，最後用「…」表示後面還有', () => {
  const err = new Error('長'.repeat(900));
  err.stack = undefined;
  const text = gs.problemText(err, []);
  assert.equal(text.length, 500);
  assert.equal(text.slice(-1), '…');
  assert.equal(text.slice(0, 10), 'Error: 長長長');
  // 剛好 500 個字不截。
  const exact = new Error('字'.repeat(500 - 'Error: '.length));
  exact.stack = undefined;
  assert.equal(gs.problemText(exact, []).length, 500);
  assert.notEqual(gs.problemText(exact, []).slice(-1), '…');
});

test('遮住在截斷之前做（被截一半的連結碼不會漏出去）', () => {
  const key = 'K'.repeat(43);
  const err = new Error('前'.repeat(480) + key);
  err.stack = undefined;
  const text = gs.problemText(err, [key]);
  assert.equal(text.indexOf('K'), -1);
});

test('上次自動跟上的結果：只寫有變的；什麼都沒變寫「沒有要改的」', () => {
  assert.equal(gs.followWords({ sets: 2, adds: 1, drops: 1, list: true }), '改 2 列、加 1 列、拿掉 1 列、優惠名單有更新');
  assert.equal(gs.followWords({ sets: 1, adds: 0, drops: 0, list: false }), '改 1 列');
  assert.equal(gs.followWords({ sets: 0, adds: 3, drops: 0, list: false }), '加 3 列');
  assert.equal(gs.followWords({ sets: 0, adds: 0, drops: 2, list: false }), '拿掉 2 列');
  assert.equal(gs.followWords({ sets: 0, adds: 0, drops: 0, list: true }), '優惠名單有更新');
  assert.equal(gs.followWords({ sets: 0, adds: 0, drops: 0, list: false }), '沒有要改的');
  assert.equal(gs.followWords(null), '沒有要改的');
});

test('從提示裡找出「上次自動跟上」那一行（重畫分頁時要留著）；警告那一行不留', () => {
  const base = '在這一頁改商品：……\n庫存、優惠的內容在 App 裡管。';
  assert.equal(gs.followLineOf(base + '\n\n上次自動跟上：2026-12-31 15:40:12（改 1 列）'), '上次自動跟上：2026-12-31 15:40:12（改 1 列）');
  assert.equal(gs.followLineOf(base), '');
  assert.equal(gs.followLineOf(''), '');
  assert.equal(gs.followLineOf(undefined), '');
  assert.equal(gs.followLineOf(base + '\n\n⚠ 2026-12-31 15:40:12 各台的修改沒有帶上來……'), '');
});
