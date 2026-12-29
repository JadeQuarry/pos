process.env.TZ = 'Asia/Taipei';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chipOf, describeSync } from '../js/view-sync.js';

const base = { state: 'idle', pending: 0, lastSyncAt: null, error: '', errorCode: '', clockOff: false, device: { no: 1, code: 'A' }, skipped: [], progress: null };
const st = (over) => Object.assign({}, base, over);

test('頁首標示：已同步、待上傳、同步中', () => {
  assert.deepEqual(chipOf(st({}), true), { text: '已同步', kind: 'ok' });
  assert.deepEqual(chipOf(st({ pending: 3 }), true), { text: '待上傳 3', kind: '' });
  assert.deepEqual(chipOf(st({ state: 'syncing', pending: 3 }), true), { text: '同步中', kind: '' });
});

test('頁首標示：連不上雲端時不嚇人——有還沒上傳的顯示「待上傳」，沒有就顯示「離線」', () => {
  assert.deepEqual(chipOf(st({ state: 'offline', errorCode: 'network', error: '連不上雲端' }), false), { text: '離線', kind: '' });
  assert.deepEqual(chipOf(st({ state: 'offline', errorCode: 'network', pending: 2 }), false), { text: '待上傳 2', kind: '' });
  // 裝置說有網路、但連不到雲端
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'network', pending: 0 }), true), { text: '離線', kind: '' });
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'network', pending: 1 }), true), { text: '待上傳 1', kind: '' });
});

test('頁首標示：這台裝置自己知道沒有網路時，不用等同步失敗就先顯示「離線」', () => {
  assert.deepEqual(chipOf(st({}), false), { text: '離線', kind: '' });
  assert.deepEqual(chipOf(st({ pending: 1 }), false), { text: '待上傳 1', kind: '' });
});

test('頁首標示：需要使用者處理的才顯示「同步失敗」；雲端正在忙只算同步中', () => {
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'key', error: '連結已失效，請重新連結' }), true), { text: '同步失敗', kind: 'bad' });
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'request' }), true), { text: '同步失敗', kind: 'bad' });
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'server' }), true), { text: '同步失敗', kind: 'bad' });
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'other', pending: 4 }), true), { text: '同步失敗', kind: 'bad' });
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'busy' }), true), { text: '同步中', kind: '' });
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'busy', pending: 2 }), true), { text: '待上傳 2', kind: '' });
  // 連結失效時就算這台沒網路，也要讓使用者知道要重新連結
  assert.deepEqual(chipOf(st({ state: 'error', errorCode: 'key' }), false), { text: '同步失敗', kind: 'bad' });
});

test('說明文字：已同步、待上傳、同步中的進度', () => {
  assert.equal(describeSync(st({}), true), '已同步。');
  // 今天同步的只寫時間；不是今天的，前面多寫月-日。（用「今天」當基準，這個測試哪一天跑結果都一樣。）
  const today = new Date();
  today.setHours(9, 5, 0, 0);
  assert.equal(describeSync(st({ lastSyncAt: today.getTime() }), true), '已同步（09:05）。');
  assert.equal(describeSync(st({ lastSyncAt: new Date(2020, 0, 2, 9, 5, 0).getTime() }), true), '已同步（01-02 09:05）。');
  assert.equal(describeSync(st({ pending: 2 }), true), '有 2 筆還沒上傳，幾秒內會自動上傳。');
  assert.equal(describeSync(st({ state: 'syncing' }), true), '同步中。');
  assert.equal(describeSync(st({ state: 'syncing', progress: { kind: 'down', done: 500, total: 1280 } }), true), '同步中（下載中：500／1280 列）。');
  assert.equal(describeSync(st({ state: 'syncing', progress: { kind: 'up', left: 30 } }), true), '同步中（上傳中：還有 30 筆）。');
});

test('說明文字：沒有網路時說明可以照常結帳，不說「幾秒內會自動上傳」', () => {
  assert.equal(describeSync(st({ pending: 1 }), false), '這台裝置現在沒有網路。照常結帳沒問題：有 1 筆還沒上傳，連上後會自動補傳。');
  assert.equal(describeSync(st({}), false), '這台裝置現在沒有網路。照常結帳沒問題，連上後會自動同步。');
  assert.equal(describeSync(st({ state: 'offline', errorCode: 'network', pending: 1 }), false), '這台裝置現在沒有網路。照常結帳沒問題：有 1 筆還沒上傳，連上後會自動補傳。');
  assert.equal(describeSync(st({ state: 'error', errorCode: 'network', pending: 0 }), true), '連不上雲端，可能是網路不穩。照常結帳沒問題，連上後會自動同步。');
});

test('說明文字：連結失效、雲端不接受、其他錯誤，都說明資料還在', () => {
  assert.match(describeSync(st({ state: 'error', errorCode: 'key', error: '連結已失效，請重新連結', pending: 2 }), true), /^連結已失效，請重新連結：.*這台的資料都還在。有 2 筆還沒上傳，資料留在這台，不會不見。$/);
  assert.match(describeSync(st({ state: 'error', errorCode: 'key', error: '連結已失效，請重新連結' }), false), /^連結已失效，請重新連結/);
  assert.match(describeSync(st({ state: 'error', errorCode: 'request', error: '雲端不接受這次的資料' }), true), /^雲端不接受這次的資料。請先把 POS 更新到最新版/);
  assert.equal(describeSync(st({ state: 'error', errorCode: 'server', error: '雲端出錯了，等一下會再試' }), true), '雲端出錯了，等一下會再試。');
});

test('說明文字：時間不準、有資料太長沒上傳，會加在後面', () => {
  const text = describeSync(st({ clockOff: true, skipped: [{ kind: 'product', id: 'x' }] }), true);
  assert.match(text, /^已同步。/);
  assert.match(text, /時間和雲端差了 5 分鐘以上/);
  assert.match(text, /有 1 筆資料內容太長，沒有上傳。$/);
});
