process.env.TZ = 'Asia/Taipei';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chipOf, agoText, describeSync, statusLine, rowsText, describeCloudFull, describeRowsLeft, describeSkipped } from '../js/view-sync.js';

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

test('上次同步是多久前：幾秒、幾分鐘、幾小時、幾天，不到一個單位的捨去', () => {
  const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H;
  const ago = (ms) => agoText(1e12, 1e12 + ms);
  assert.equal(ago(0), '剛剛');
  assert.equal(ago(S), '1 秒前');
  assert.equal(ago(M - 1), '59 秒前');
  assert.equal(ago(M), '1 分鐘前');
  assert.equal(ago(H - 1), '59 分鐘前');
  assert.equal(ago(H), '1 小時前');
  assert.equal(ago(D - 1), '23 小時前');
  assert.equal(ago(D), '1 天前');
  assert.equal(ago(-5 * M), '剛剛');   // 裝置的時間被往回調
});

test('「更多」最下面那一行：一切正常時空白，不重複「上次同步」；有事要說才寫', () => {
  assert.equal(statusLine(st({ lastSyncAt: Date.now() }), true), '');
  assert.equal(statusLine(st({ state: 'syncing' }), true), '');   // 每分鐘同步一次，不要一閃一閃
  assert.match(statusLine(st({ state: 'syncing', progress: { kind: 'up', left: 30 } }), true), /還有 30 筆/);
  assert.match(statusLine(st({ pending: 2 }), true), /有 2 筆還沒上傳/);
  assert.match(statusLine(st({}), false), /沒有網路/);
  assert.match(statusLine(st({ state: 'error', errorCode: 'key', error: 'x' }), true), /連結已失效/);
  assert.match(statusLine(st({ lastSyncAt: Date.now(), clockOff: true }), true), /^這台裝置的時間和雲端差了/);
  assert.match(statusLine(st({ state: 'syncing', skipped: [{}] }), true), /^有 1 筆資料內容太長/);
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
  // 雲端（小程式）出錯：這台會自己再試；原因記在試算表的「問題紀錄」分頁，寫出來讓人知道去哪裡看。
  assert.equal(describeSync(st({ state: 'error', errorCode: 'server', error: '雲端出錯了，等一下會再試' }), true),
    '雲端出錯了，等一下會再試。原因記在那份 Google 試算表的「問題紀錄」分頁，請擁有人打開試算表看。');
  assert.equal(describeSync(st({ state: 'error', errorCode: 'server', error: '雲端出錯了，等一下會再試', pending: 3 }), true),
    '雲端出錯了，等一下會再試。原因記在那份 Google 試算表的「問題紀錄」分頁，請擁有人打開試算表看。有 3 筆還沒上傳，資料留在這台，不會不見。');
});

test('說明文字：雲端不接受資料時，建議的做法是已連結時做得到的——匯出 CSV 留底，不叫人下載備份檔（已連結時沒有那一塊）', () => {
  const text = describeSync(st({ state: 'error', errorCode: 'request', error: '雲端不接受這次的資料', pending: 2 }), true);
  assert.match(text, /更新到最新版/);
  assert.match(text, /匯出.*銷售明細/);
  assert.doesNotMatch(text, /備份/);
  assert.match(text, /有 2 筆還沒上傳，資料留在這台，不會不見/);
});

test('說明文字：時間不準、有資料太長沒上傳，會加在後面', () => {
  const text = describeSync(st({ clockOff: true, skipped: [{ kind: 'product', id: 'x' }] }), true);
  assert.match(text, /^已同步。/);
  assert.match(text, /時間和雲端差了 5 分鐘以上/);
  assert.match(text, /有 1 筆資料內容太長，沒有上傳。$/);
});

// ---------- 連結要擁有人核准（1.4.0）----------

import { gateChip, describeGate } from '../js/view-sync.js';

const IDLE = { state: 'idle', pending: 0, lastSyncAt: null, error: '', errorCode: '', clockOff: false, device: { no: 1, code: 'A' }, skipped: [], progress: null };
const acc = (state, check) => ({ state: state, check: check || '', name: '', rows: 0 });

test('頁首標示：卡在核准的某一關時，先講這件事（都用需要處理的樣子）；沒卡住照原本的', () => {
  assert.deepEqual(chipOf(IDLE, true, acc('waiting', '4821')), { text: '等待核准', kind: 'bad' });
  assert.deepEqual(chipOf(IDLE, true, acc('granted')), { text: '已核准', kind: 'bad' });
  assert.deepEqual(chipOf(IDLE, true, acc('revoked')), { text: '已取消連結', kind: 'bad' });
  assert.deepEqual(chipOf(IDLE, true, acc('removed')), { text: '連結已移除', kind: 'bad' });
  assert.deepEqual(chipOf(IDLE, true, acc('lapsed')), { text: '申請已移除', kind: 'bad' });
  assert.deepEqual(chipOf(IDLE, true, acc('mismatch')), { text: '要重新連結', kind: 'bad' });
  assert.deepEqual(chipOf(IDLE, true, acc('invite')), { text: '要重新連結', kind: 'bad' });
  // 就算離線、還有待上傳的，卡住的事也排在前面。
  assert.deepEqual(chipOf(Object.assign({}, IDLE, { state: 'offline', pending: 3 }), false, acc('revoked')), { text: '已取消連結', kind: 'bad' });
  assert.deepEqual(chipOf(IDLE, true, acc('none')), { text: '已同步', kind: 'ok' });
  assert.deepEqual(chipOf(IDLE, true), { text: '已同步', kind: 'ok' });
  assert.equal(gateChip(acc('none')), null);
  assert.equal(gateChip(undefined), null);
});

test('說明：等待核准——寫出核對碼、要去哪裡打勾、照常結帳、有幾筆等著補傳', () => {
  const linked = describeGate(acc('waiting', '4821'), 2, true);
  assert.match(linked, /核對碼 4821/);
  assert.match(linked, /「裝置-POS」分頁/);
  assert.match(linked, /打勾/);
  assert.match(linked, /照常結帳沒問題/);
  assert.match(linked, /有 2 筆還沒上傳，核准後會自動補傳/);
  assert.match(describeGate(acc('waiting', '4821'), 0, true), /核准後會自動恢復同步/);
  // 核對碼還沒拿到（申請還在路上）：不寫空的括號。
  assert.equal(describeGate(acc('waiting', ''), 0, true).indexOf('（核對碼'), -1);
  const fresh = describeGate(acc('waiting', '4821'), 0, false);
  assert.match(fresh, /讀不到雲端的資料/);
  assert.match(fresh, /「裝置-POS」分頁/);
});

test('說明：被取消、被移除、申請被移除、身分對不上、連結碼換過——各自說清楚資料還在、接下來要做什麼', () => {
  const revoked = describeGate(acc('revoked'), 3, true);
  assert.match(revoked, /已經取消這台的連結/);
  assert.match(revoked, /商品與交易都還在/);
  assert.match(revoked, /有 3 筆還沒上傳/);
  assert.match(revoked, /把這一台的勾打回去/);
  assert.equal(describeGate(acc('revoked'), 0, true).indexOf('筆還沒上傳'), -1);
  assert.match(describeGate(acc('revoked', '4821'), 0, false), /之前被擁有人取消了/);
  const removed = describeGate(acc('removed'), 1, true);
  assert.match(removed, /從裝置清單移除/);
  assert.match(removed, /有 1 筆沒有上傳/);
  assert.match(removed, /解除連結/);
  assert.match(describeGate(acc('lapsed'), 0, false), /再申請一次/);
  assert.match(describeGate(acc('mismatch'), 0, true), /身分和雲端記的不一樣[\s\S]*解除連結/);
  assert.match(describeGate(acc('invite'), 0, true), /連結碼已經換過[\s\S]*新的連結碼/);
  assert.match(describeGate(acc('granted'), 0, false), /完成連結/);
  assert.equal(describeGate(acc('none'), 0, true), '');
  assert.equal(describeGate(undefined, 0, true), '');
  // 這些說明裡不能出現「鑰匙」這個舊說法，也不用「惟」。
  ['waiting', 'granted', 'revoked', 'removed', 'lapsed', 'mismatch', 'invite'].forEach((s) => {
    [true, false].forEach((on) => {
      const text = describeGate(acc(s, '4821'), 2, on);
      assert.equal(text.indexOf('鑰匙'), -1, s);
      assert.equal(text.indexOf('惟'), -1, s);
    });
  });
});

// ---------- 雲端紀錄的列數與快滿的提醒 ----------

test('已停用（同一個身分有兩支手機在用）：頁首標示、說明寫出資料還在、照常結帳、幾筆沒上傳、要怎麼讓這台繼續用', () => {
  assert.deepEqual(gateChip(acc('dup')), { text: '裝置已停用', kind: 'bad' });
  assert.deepEqual(chipOf(Object.assign({}, IDLE, { pending: 3 }), true, acc('dup')), { text: '裝置已停用', kind: 'bad' });
  const text = describeGate(acc('dup'), 3, true);
  assert.match(text, /同時有兩支手機在用/);
  assert.match(text, /已經把它停用/);
  assert.match(text, /不再同步/);
  assert.match(text, /商品與交易都還在/);
  assert.match(text, /照常結帳/);
  assert.match(text, /有 3 筆還沒上傳/);
  assert.match(text, /換新的身分重新申請/);
  assert.match(text, /連結碼/);
  assert.match(text, /擁有人/);
  assert.match(text, /把這一台的勾打回去/);
  assert.equal(describeGate(acc('dup'), 0, true).indexOf('筆還沒上傳'), -1);
  // 還沒連結的裝置（申請時就遇到）：請它取消再申請。
  const asking = describeGate(acc('dup', '4821'), 0, false);
  assert.match(asking, /已經被雲端停用/);
  assert.match(asking, /取消申請/);
  assert.equal(asking.indexOf('換新的身分重新申請'), -1);
  assert.equal(text.indexOf('惟'), -1);
});

test('雲端紀錄的列數：加千分位，後面接「列」', () => {
  assert.equal(rowsText(0), '0 列');
  assert.equal(rowsText(987), '987 列');
  assert.equal(rowsText(1234), '1,234 列');
  assert.equal(rowsText(30001), '30,001 列');
  assert.equal(rowsText(1234567), '1,234,567 列');
});

test('快滿的提醒：超過 3 萬列才有字；寫出目前幾列、門檻、會怎樣、資料不會不見、要找擁有人封存', () => {
  assert.equal(describeCloudFull(0), '');
  assert.equal(describeCloudFull(30000), '');
  const text = describeCloudFull(30412);
  assert.match(text, /30,412 列/);
  assert.match(text, /30,000 列/);
  assert.match(text, /試算表會滿/);
  assert.match(text, /不能互通/);
  assert.match(text, /資料不會不見/);
  assert.match(text, /擁有人/);
  assert.match(text, /封存/);
  assert.doesNotMatch(text, /惟/);
  // 1.6.0 起：寫出要去哪裡按，還有選單裡沒有的時候怎麼辦。
  assert.match(text, /電腦/);
  assert.match(text, /POS 共用 → 封存舊交易/);
  assert.match(text, /小程式更新/);
});

test('再幾列就該封存：寫出還差幾列與門檻；到了改寫該封存了；還不知道幾列就不寫', () => {
  [0, undefined, null, NaN, -1, 1.5].forEach((v) => assert.equal(describeRowsLeft(v), '', String(v)));
  assert.equal(describeRowsLeft(1234), '再 28,766 列就該封存舊交易（到 30,000 列時）。');
  assert.equal(describeRowsLeft(29999), '再 1 列就該封存舊交易（到 30,000 列時）。');
  assert.equal(describeRowsLeft(30000), '已經到 30,000 列，該封存舊交易了。');
  assert.equal(describeRowsLeft(45000), '已經到 30,000 列，該封存舊交易了。');
});

test('連結視窗：這台有比界線更早的交易時，寫出有幾筆、不會上傳、只留在這台；沒有就不寫', () => {
  const floor = new Date(2026, 0, 1, 0, 0, 0).getTime() - 1;
  assert.equal(describeSkipped(0, floor), '');
  assert.equal(describeSkipped(5, 0), '');
  const text = describeSkipped(1234, floor);
  assert.match(text, /2026-01-01 起/);
  assert.match(text, /1,234 筆更早的交易/);
  assert.match(text, /不會上傳/);
  assert.match(text, /只留在這台/);
});
