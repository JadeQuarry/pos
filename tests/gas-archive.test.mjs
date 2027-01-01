// 封存舊交易在 Google 執行的那一段：選單的兩個動作、分頁怎麼換、做到一半出錯會不會壞。
// 用的是假的 Google 環境（tests/gas-fake.mjs，照文件寫的模型）；真的 Google 要部署後才試得到。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const TEMP = 'log-封存中';

const sale = (id, time, qty, voidedAt) => ({
  k: 'sale', i: id, a: voidedAt || time, s: id + ' $' + qty * 100,
  v: { id: id, no: 'N-' + id, time: time, day: '2026-01-01', total: qty * 100, subtotal: qty * 100, discount: 0, payMethod: '現金', paid: qty * 100, change: 0,
    voided: !!voidedAt, voidedAt: voidedAt || null, items: [{ productId: 'p1', barcode: '', name: '商品', category: '', price: 100, qty: qty, subtotal: qty * 100, discount: 0, gift: 0 }] }
});
const PRODUCT = { k: 'product', i: 'p1', a: 1000, s: '商品 $100', v: { id: 'p1', name: '商品', price: 100, barcode: '', category: '', createdAt: 1, updatedAt: 1000 } };
const STOCK = { k: 'stock', i: 'p1', a: NOW - 500 * DAY, s: '庫存 50', v: { base: 50, baseAt: NOW - 500 * DAY } };

const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const sync = (g, extra) => ask(g, Object.assign({ op: 'sync', device: D1, since: 0 }, extra || {}));

// 設定好、有一台已核准的裝置；log 裡有商品、庫存 50、很久以前賣 3 與 2、最近賣 1。
function filled(options) {
  const g = loadScript(options);
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  const docs = [PRODUCT, STOCK, sale('old1', NOW - 400 * DAY, 3), sale('old2', NOW - 380 * DAY, 2), sale('new1', NOW - 5 * DAY, 1)];
  assert.equal(sync(g, { docs: docs }).ok, true);
  return g;
}
const logRows = (g, name) => g.sheets[name || 'log'].cells.slice(1).map((r) => r[3] + ':' + r[4]);
const ARCHIVED = ['product:p1', 'stock:p1', 'sale:new1', 'stock:p1'];

// 擁有人從選單按一個動作；answers 是他在接下來幾個詢問視窗的回答（寫法見 gas-fake.mjs）。
function press(g, fn, answers) {
  answers.forEach((one) => g.ui.answers.push(one));
  g.api[fn]();
  assert.equal(g.ui.answers.length, 0, '排好的回答都用到了（多一個或少一個視窗都算錯）');
}
const lastAlert = (g) => g.ui.alerts[g.ui.alerts.length - 1];
const dayIn = (text) => /比 (\d{4}-\d{2}-\d{2}) 更早/.exec(text)[1];
// 什麼都沒動：log 原樣、沒有留下暫存分頁、世代與記號都沒有、鎖有放開。
function untouched(g, before) {
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
  assert.equal(g.sheets[TEMP], undefined);
  assert.equal(g.props.EPOCH_pos, undefined);
  assert.equal(g.props.FLOOR_pos, undefined);
  assert.equal(g.props.SWAP_pos, undefined);
  assert.equal(g.lock.held, 0);
}

test('setup：log 分頁只留用得到的 13 欄（每一列少佔一半的格子）；重複執行、已經有資料都不受影響', () => {
  const g = filled();
  assert.equal(g.sheets.log.maxCols, 13);
  assert.equal(g.sheets['stock-log'].maxCols, 13);
  const before = JSON.stringify(g.sheets.log.cells);
  g.api.setup();
  assert.equal(g.sheets.log.maxCols, 13);
  assert.equal(JSON.stringify(g.sheets.log.cells), before);
});

// ---------- 選單的兩個動作 ----------

test('選單「封存舊交易」底下有兩個動作：「先試算」與「開始封存」', () => {
  const g = filled();
  g.api.onOpen();
  const item = g.ui.menus[0].items.find((one) => one[0] === '封存舊交易');
  assert.ok(item, '選單裡有「封存舊交易」');
  assert.deepEqual(item[1], [['先試算（不會動到資料）', 'archiveTry'], ['開始封存', 'archiveGo']]);
});

test('先試算：先問要保留幾個月（寫出 log 目前幾列），再回報會移出幾筆、剩幾列；什麼都不動', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  press(g, 'archiveTry', ['12']);
  assert.equal(g.ui.prompts.length, 1);
  assert.match(g.ui.prompts[0], /^封存舊交易：先試算｜/);
  assert.match(g.ui.prompts[0], /log 目前有 5 列/);
  assert.match(g.ui.prompts[0], /1 到 120 的整數/);
  assert.match(g.ui.prompts[0], /不填直接按「確定」就是 12/);
  assert.match(g.ui.prompts[0], /試算只會告訴你會移出幾筆，不會動到資料/);
  assert.equal(g.ui.alerts.length, 1);
  assert.match(lastAlert(g), /^封存舊交易：先試算｜試算結果：比 \d{4}-\d{2}-\d{2} 更早的交易 2 筆會移出，留下 1 筆；log 會從 5 列變成 4 列。/);
  assert.match(lastAlert(g), /沒有動到任何資料/);
  untouched(g, before);
  assert.equal(sync(g).ok, true, '裝置照常同步');
});

test('不開自己做的視窗：兩個動作都只用試算表內建的詢問視窗（同時登入好幾個 Google 帳號時，自己做的視窗裡的按鈕會被 Google 拒絕）', () => {
  const g = filled();
  press(g, 'archiveTry', ['12']);
  press(g, 'archiveGo', [true, '12']);
  assert.equal(g.ui.dialogs.length, 0);
});

test('月數不填直接按確定就是 12 個月；前後的空白不算；填 13 就多留一個月', () => {
  const g = filled();
  press(g, 'archiveTry', ['12']);
  const day12 = dayIn(lastAlert(g));
  press(g, 'archiveTry', ['']);
  assert.equal(dayIn(lastAlert(g)), day12);
  assert.match(lastAlert(g), /2 筆會移出，留下 1 筆/);
  press(g, 'archiveTry', ['   ']);
  assert.equal(dayIn(lastAlert(g)), day12, '只打空白也算沒填');
  assert.match(lastAlert(g), /2 筆會移出，留下 1 筆/);
  press(g, 'archiveTry', [' 13 ']);
  assert.ok(dayIn(lastAlert(g)) < day12, '界線往前一個月');
  assert.match(lastAlert(g), /1 筆會移出，留下 2 筆/, '380 天前的那一筆在 13 個月以內，留下');
});

test('問月數時按取消或關掉：什麼都不做，也不再跳視窗', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  press(g, 'archiveTry', [null]);
  assert.equal(g.ui.alerts.length, 0);
  press(g, 'archiveGo', [true, null]);
  assert.equal(g.ui.prompts.length, 2);
  assert.equal(g.ui.alerts.length, 1, '只有前面問副本的那一個');
  untouched(g, before);
});

test('log 很長的時候，詢問視窗裡的列數加千分位', () => {
  const g = filled();
  for (let n = 0; n < 31229; n++) g.sheets.log.cells.push(['x']);     // 只看詢問視窗怎麼寫，問完就按取消
  press(g, 'archiveTry', [null]);
  assert.match(g.ui.prompts[0], /log 目前有 31,234 列/);
});

test('月數亂填：說明要填什麼，不執行', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  let alerts = 0;
  ['abc', '0', '121', '1.5', '十二', '-3'].forEach((bad, n) => {
    if (n % 2 === 0) { press(g, 'archiveGo', [true, bad]); alerts += 2; } else { press(g, 'archiveTry', [bad]); alerts += 1; }
    assert.equal(g.ui.alerts.length, alerts, bad + '：只多跳一個說明');
    assert.match(lastAlert(g), /1 到 120 的整數/, bad);
    assert.ok(lastAlert(g).indexOf('「' + bad + '」') >= 0, '把他打的字寫出來：' + bad);
    assert.match(lastAlert(g), /資料沒有動/, bad);
  });
  untouched(g, before);
});

test('開始封存：先問副本做好了沒（寫出要怎麼做副本、log 目前幾列）；按「否」或關掉就什麼都不做，連月數都不問', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  press(g, 'archiveGo', [false]);
  assert.equal(g.ui.alerts.length, 1, '按「否」之後沒有別的視窗');
  assert.equal(g.ui.prompts.length, 0);
  const asked = lastAlert(g);
  assert.match(asked, /^封存舊交易：開始封存｜/);
  assert.match(asked, /log 目前有 5 列/);
  assert.match(asked, /檔案 → 建立副本/);
  assert.match(asked, /副本已經做好了嗎/);
  untouched(g, before);
  press(g, 'archiveGo', ['close']);
  assert.equal(g.ui.alerts.length, 2);
  assert.equal(g.ui.prompts.length, 0);
  untouched(g, before);
});

test('開始封存：最後一步是自己打要保留幾個月，寫明按確定就開始、不能復原；沒填就不做（連按兩下滑鼠不會就這樣開始封存）', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  press(g, 'archiveGo', [true, '']);
  assert.equal(g.ui.prompts.length, 1);
  assert.match(g.ui.prompts[0], /^封存舊交易：開始封存｜要保留最近幾個月的交易？請填 1 到 120 的整數/);
  assert.match(g.ui.prompts[0], /按「確定」就開始封存，這個動作不能復原/);
  assert.equal(g.ui.prompts[0].indexOf('不填'), -1, '真的要封存的那一個沒有「不填就是 12」');
  assert.equal(g.ui.prompts[0].indexOf('不會動到資料'), -1);
  assert.equal(g.ui.alerts.length, 2);
  assert.equal(lastAlert(g), '封存舊交易：開始封存｜沒有填要保留幾個月。這一次沒有執行，資料沒有動。');
  untouched(g, before);
  press(g, 'archiveGo', [true, '   ']);
  assert.equal(lastAlert(g), '封存舊交易：開始封存｜沒有填要保留幾個月。這一次沒有執行，資料沒有動。');
  untouched(g, before);
});

test('開始封存、回答「是」：log 換成留下的列加一份庫存基準；新的 log 一樣有標題、凍結、誤改提醒、13 欄；世代變 1；最後跳出結果', () => {
  const g = filled();
  press(g, 'archiveGo', [true, '12']);
  assert.equal(g.ui.alerts.length, 2, '一個問副本、一個結果');
  assert.equal(g.ui.prompts.length, 1);
  assert.deepEqual(logRows(g), ARCHIVED);
  const log = g.sheets.log;
  assert.deepEqual(log.cells[0].slice(0, 3), ['rev', '時間', '裝置']);
  assert.deepEqual(log.cells.slice(1).map((r) => r[0]), ['1', '2', '3', '4']);
  assert.equal(log.frozen, 1);
  assert.equal(log.maxCols, 13);
  assert.equal(log.protections.length, 1);
  assert.equal(log.protections[0].warningOnly, true);
  assert.equal(g.sheets[TEMP], undefined);
  assert.equal(g.props.EPOCH_pos, '1');
  assert.equal(g.props.SWAP_pos, undefined);
  assert.equal(g.lock.held, 0);
  // 界線是「12 個月前的那一天」零點的前一毫秒（試算表的時區）。
  const floor = Number(g.props.FLOOR_pos);
  assert.ok(floor < NOW - 360 * DAY && floor > NOW - 370 * DAY, String(floor));
  const firstKept = new Date(floor + 1 + 8 * 3600000).toISOString();
  assert.equal(firstKept.slice(11, 23), '00:00:00.000', '界線的下一毫秒剛好是台灣時間零點');
  // 結果寫給擁有人看：哪一天以前的、移出幾筆、log 變幾列、舊版的裝置要先更新。
  assert.equal(lastAlert(g), '封存舊交易：開始封存｜封存完成。比 ' + firstKept.slice(0, 10) + ' 更早的交易 2 筆已經移出，log 從 5 列變成 4 列。'
    + '\n\n各台下次同步會自動跟上；還沒更新到 1.6.0 的裝置要先更新 App 才能同步。');
  // 補的庫存基準：50 − 3 − 2 ＝ 45。
  assert.equal(JSON.parse(log.cells[4][8]).base, 45);
  // 裝置：舊的世代被擋，新的世代照常，拿到的就是新的 log。
  assert.deepEqual(sync(g, { epoch: 0 }), { ok: false, error: 'epoch', epoch: 1, floor: floor });
  const fresh = sync(g, { epoch: 1 });
  assert.equal(fresh.ok, true);
  assert.deepEqual(fresh.docs.map((d) => d.k + ':' + d.i), ARCHIVED);
  // 寄賣那一套的 log 沒有被動到。
  assert.equal(g.sheets['stock-log'].cells.length, 1);
});

test('沒有比界線更早的交易：「開始封存」也不動 log——不開暫存分頁、世代不變、裝置不用重新收；並說明沒有封存', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  press(g, 'archiveGo', [true, '120']);        // 留 10 年：沒有東西可以移出
  assert.match(lastAlert(g), /^封存舊交易：開始封存｜沒有比 \d{4}-\d{2}-\d{2} 更早的交易可以移出，所以沒有封存，log 維持 5 列。沒有動到任何資料。$/);
  untouched(g, before);
  assert.equal(g.ops.indexOf('insertSheet:' + TEMP), -1, '連暫存分頁都沒有開');
  assert.equal(sync(g, { epoch: 0 }).ok, true, '裝置用原本的世代照常同步');
  press(g, 'archiveTry', ['120']);
  assert.match(lastAlert(g), /^封存舊交易：先試算｜試算結果：沒有比 \d{4}-\d{2}-\d{2} 更早的交易可以移出，log 維持 5 列。沒有動到任何資料。$/);
  untouched(g, before);
  assert.equal(g.ops.indexOf('insertSheet:' + TEMP), -1);
});

test('有裝置正在同步（鎖被占著）：不做，說明原因，什麼都沒動', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  g.lock.busy = true;
  press(g, 'archiveGo', [true, '12']);
  assert.match(lastAlert(g), /沒有完成：有裝置正在同步，請過一分鐘再試一次/);
  press(g, 'archiveTry', ['12']);
  assert.match(lastAlert(g), /沒有完成：有裝置正在同步，請過一分鐘再試一次/);
  g.lock.busy = false;
  untouched(g, before);
});

test('詢問視窗開著等了超過兩分鐘才按：這一次不做，請擁有人再按一次（一次執行有時間上限，要留給封存本身）；兩分鐘內按的照常', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  press(g, 'archiveGo', [true, { answer: '12', waitMs: 121000 }]);
  assert.match(lastAlert(g), /等得比較久/);
  assert.match(lastAlert(g), /資料沒有動/);
  assert.match(lastAlert(g), /再按一次/);
  untouched(g, before);
  press(g, 'archiveTry', [{ answer: '12', waitMs: 121000 }]);
  assert.match(lastAlert(g), /等得比較久/);
  untouched(g, before);
  press(g, 'archiveGo', [{ answer: true, waitMs: 60000 }, { answer: '12', waitMs: 59000 }]);
  assert.match(lastAlert(g), /封存完成/);
  assert.deepEqual(logRows(g), ARCHIVED);
});

test('寫新的 log 寫到一半出錯：跳出「沒有完成」、原因記在執行紀錄；舊的 log 完全沒動，裝置照常；再按一次就成功（上次留下的暫存分頁會先清掉）', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  g.failAt('setValues:' + TEMP, 2);            // 第 1 次是標題列，第 2 次是資料
  press(g, 'archiveGo', [true, '12']);
  assert.match(lastAlert(g), /沒有完成：測試故意讓這一步失敗/);
  assert.match(lastAlert(g), /資料不會因此壞掉/);
  assert.equal(g.ui.errors.length, 1);
  assert.match(g.ui.errors[0], /封存沒有完成/);
  assert.match(g.ui.errors[0], /測試故意/);
  untouched(g, before);
  assert.equal(sync(g).ok, true);
  press(g, 'archiveGo', [true, '12']);
  assert.match(lastAlert(g), /封存完成/);
  assert.equal(g.sheets[TEMP], undefined);
  assert.deepEqual(logRows(g), ARCHIVED);
});

test('試算做到一半出錯：一樣跳出「沒有完成」，並說資料沒有動', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  g.failAt('setValues:' + TEMP, 2);
  press(g, 'archiveTry', ['12']);
  assert.match(lastAlert(g), /^封存舊交易：先試算｜沒有完成：測試故意讓這一步失敗：setValues:log-封存中。資料沒有動。$/);
  untouched(g, before);
});

test('還沒執行 setup 就按：請擁有人先執行 setup，不問月數', () => {
  const g = loadScript();
  g.api.archiveGo();
  g.api.archiveTry();
  assert.equal(g.ui.prompts.length, 0);
  assert.equal(g.ui.alerts.length, 2);
  assert.match(g.ui.alerts[0], /還沒執行 setup/);
  assert.match(g.ui.alerts[1], /還沒執行 setup/);
});

// ---------- 底下直接呼叫封存本身（archive_），看分頁怎麼換、做到一半出錯會不會壞 ----------

test('archive_：回傳統計；試算（dry）不動任何東西', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  const tried = g.api.archive_('12', true);
  assert.equal(tried.dry, true);
  assert.deepEqual([tried.before, tried.after, tried.salesMoved, tried.salesKept, tried.rebased, tried.months], [5, 4, 2, 1, 1, 12]);
  assert.match(tried.day, /^\d{4}-\d{2}-\d{2}$/);
  untouched(g, before);
  const done = g.api.archive_(12, false);
  assert.equal(done.dry, false);
  assert.deepEqual([done.before, done.after, done.salesMoved, done.salesKept, done.rebased, done.epoch], [5, 4, 2, 1, 1, 1]);
  assert.equal(g.props.FLOOR_pos, String(done.floor));
  assert.equal(done.day, tried.day);
});

test('archive_：月數不對就不做（選單那一層會先擋掉，這裡是最後一道）', () => {
  const g = filled();
  const before = JSON.stringify(g.sheets.log.cells);
  assert.throws(() => g.api.archive_('abc', false), /1 到 120/);
  assert.throws(() => g.api.archive_(0, false), /1 到 120/);
  assert.throws(() => g.api.archive_(undefined, true), /1 到 120/);
  untouched(g, before);
});

for (const [label, key, nth] of [['刪舊 log 的時候', 'deleteSheet', 1], ['改名的時候', 'setName', 1]]) {
  test('交換做到一半出錯（' + label + '）：下一次裝置同步進來會先把交換做完，log 是完整的新內容，不會兩頭落空', () => {
    const g = filled();
    g.failAt(key, nth);
    assert.throws(() => g.api.archive_(12, false), /測試故意/);
    assert.ok(g.props.SWAP_pos, '留下「準備交換」的記號');
    assert.equal(g.lock.held, 0);
    // 裝置用舊的世代來同步：小程式先把交換做完，再告訴它世代變了。
    const answer = sync(g, { epoch: 0 });
    assert.equal(answer.error, 'epoch');
    assert.equal(answer.epoch, 1);
    assert.equal(g.props.SWAP_pos, undefined);
    assert.equal(g.props.EPOCH_pos, '1');
    assert.equal(g.sheets[TEMP], undefined);
    assert.deepEqual(logRows(g), ARCHIVED);
    assert.equal(sync(g, { epoch: 1 }).docs.length, 4);
  });
}

test('交換做完、世代還沒記下就出錯：下一次進來補記，不會再換一次，也不會把世代多加', () => {
  let armed = true;
  const g = filled({ failProperty: (k) => { if (k === 'EPOCH_pos' && armed) { armed = false; return true; } return false; } });
  assert.throws(() => g.api.archive_(12, false), /測試故意/);
  assert.deepEqual(logRows(g), ARCHIVED, '分頁已經換好');
  assert.ok(g.props.SWAP_pos);
  assert.equal(sync(g, { epoch: 0 }).epoch, 1);
  assert.equal(g.props.EPOCH_pos, '1');
  assert.equal(g.props.SWAP_pos, undefined);
  assert.equal(sync(g, { epoch: 1 }).docs.length, 4);
});

test('試算表快滿、舊的 log 還是 26 欄：封存前先把沒用到的欄刪掉，才有位置放新的 log', () => {
  const g = filled();
  g.sheets.log.maxCols = 26;                               // 模擬 1.5 以前建立、還沒執行過新版 setup 的 log
  g.book.cellLimit = g.totalCells() + 1000 * 13;           // 再多一個 1000 列 26 欄的分頁就超過
  assert.throws(() => g.book.insertSheet('放不下'), /above the limit/);
  const result = g.api.archive_(12, false);
  assert.equal(result.epoch, 1);
  assert.equal(g.sheets.log.maxCols, 13);
});

test('空間真的不夠放新的 log：封存失敗、說明原因，舊的 log 沒動', () => {
  const g = filled();
  g.book.cellLimit = g.totalCells() + 10;
  const before = JSON.stringify(g.sheets.log.cells);
  assert.throws(() => g.api.archive_(12, false), /above the limit/);
  untouched(g, before);
  assert.equal(sync(g).ok, true);
  // 從選單按：把 Google 的原因寫出來（它句尾的句點拿掉，後面接我們的說明）。
  press(g, 'archiveGo', [true, '12']);
  assert.equal(lastAlert(g), '封存舊交易：開始封存｜沒有完成：This action would increase the number of cells in the workbook above the limit'
    + '。資料不會因此壞掉：不是完全沒動，就是下一次裝置同步時自動接著做完。可以再試一次。');
  untouched(g, before);
});

test('封存過一次再封存：世代再加 1；保留的月數改少，界線往後推，庫存基準接著算', () => {
  const g = filled();
  assert.equal(sync(g, { docs: [sale('mid1', NOW - 100 * DAY, 4)] }).ok, true);
  const first = g.api.archive_(12, false);
  assert.equal(first.epoch, 1);
  assert.equal(first.salesMoved, 2);
  const second = g.api.archive_(1, false);
  assert.equal(second.epoch, 2);
  assert.ok(second.floor > first.floor);
  assert.equal(second.salesMoved, 1, '100 天前的那一筆這次移出；最近 5 天的那一筆還在保留的範圍內');
  assert.equal(g.props.EPOCH_pos, '2');
  assert.equal(g.props.FLOOR_pos, String(second.floor));
  const last = g.sheets.log.cells[g.sheets.log.cells.length - 1];
  assert.equal(last[3] + ':' + last[4], 'stock:p1');
  assert.equal(JSON.parse(last[8]).base, 41, '50 − 3 − 2 − 4');
});

test('封存過之後，沒有東西可以移出的那一次不算數：世代與界線維持上一次的', () => {
  const g = filled();
  const first = g.api.archive_(12, false);
  const rows = JSON.stringify(g.sheets.log.cells);
  const again = g.api.archive_(1, false);
  assert.equal(again.skipped, true);
  assert.equal(again.salesMoved, 0);
  assert.equal(again.epoch, 1);
  assert.equal(g.props.EPOCH_pos, '1');
  assert.equal(g.props.FLOOR_pos, String(first.floor));
  assert.equal(JSON.stringify(g.sheets.log.cells), rows);
  assert.equal(g.sheets[TEMP], undefined);
  assert.equal(sync(g, { epoch: 1 }).ok, true);
});
