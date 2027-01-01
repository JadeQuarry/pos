// 號碼牌（Google 這一邊）：記錄存在指令碼屬性、發現重複時把勾拿掉並寫提示與問題紀錄。
// 規則本身在 tests/ticket-cloud.test.mjs；這裡用假的 Google 環境（tests/gas-fake.mjs）看小程式實際碰了哪些東西。
// 時間：正式的小程式用現在的時間，這裡要「過了 5 分鐘」就直接把記錄裡的時間往前改。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadScript } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const D2 = { id: 'device-bbbbbbbb', secret: 'b'.repeat(43) };
const DEV = '裝置-POS';
const LOGTAB = '問題紀錄';
const MIN = 60 * 1000;
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const dev = (device, t) => (t === undefined ? { id: device.id, secret: device.secret } : { id: device.id, secret: device.secret, t: t });
const hello = (g, device, t) => ask(g, { op: 'hello', device: dev(device, t) });
const sync = (g, device, t, docs) => ask(g, Object.assign({ op: 'sync', device: dev(device, t), since: 0, limit: 1 }, docs ? { docs: docs } : {}));
const mark = (ticket) => createHash('sha256').update(ticket, 'utf8').digest('hex').slice(0, 32);
const keyOf = (device, app) => 'TK_' + (app || 'pos') + '_' + device.id;
const recordOf = (g, device, app) => (g.props[keyOf(device, app)] === undefined ? undefined : JSON.parse(g.props[keyOf(device, app)]));
// 把這一台的記錄「發的時間」往前改 ms 毫秒（等於時間過了這麼久）。
const age = (g, device, ms) => {
  const record = recordOf(g, device);
  record.at -= ms;
  g.props[keyOf(device)] = JSON.stringify(record);
};
const rowAt = (g, device, tab) => g.sheets[tab || DEV].cells.findIndex((r, n) => n > 0 && r[tab === '裝置-寄賣' ? 8 : 9] === device.id) + 1;   // 第幾列（標題是 1）
const tick = (g, device, tab) => { g.sheets[tab || DEV].cells[rowAt(g, device, tab) - 1][0] = true; if (!tab) g.sheets[DEV].cells[rowAt(g, device) - 1][3] = '管理'; };
const ticked = (g, device) => g.sheets[DEV].cells[rowAt(g, device) - 1][0];
const noteOf = (g, device) => g.sheets[DEV].notes[rowAt(g, device) + ',1'];
const problems = (g) => (g.sheets[LOGTAB] ? g.sheets[LOGTAB].cells.slice(1) : []);
const PRODUCT = { k: 'product', i: 'a', a: 100, s: '帆布提袋 $350', v: { id: 'a', barcode: '', name: '帆布提袋', category: '', price: 350, promoId: null, createdAt: 1, updatedAt: 100 } };

// 設定好、D1 申請並核准（名稱「櫃台」）、拿到第一張號碼牌。
function ready() {
  const g = loadScript();
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: Object.assign(dev(D1, ''), { name: '櫃台' }) }).state, 'pending');
  tick(g, D1);
  const first = hello(g, D1, '');
  assert.equal(first.state, 'approved');
  g.first = first.t;
  g.propOps.length = 0;
  return g;
}

// 兩支手機共用 D1 的身分，走到被發現為止。回傳被發現那一次的回應。
function clash(g) {
  age(g, D1, 5 * MIN);
  const second = sync(g, D1, g.first).t;          // 原本那支拿到第二張
  const third = sync(g, D1, g.first).t;           // 複製的那支帶第一張來，拿到第三張
  assert.ok(second && third && second !== third);
  g.second = second;
  g.third = third;
  return sync(g, D1, second, [PRODUCT]);          // 原本那支帶第二張來
}

// ---------- 記錄存在哪裡 ----------

test('第一張號碼牌：32 個字的亂數；記錄存在指令碼屬性（打亂後的樣子），號碼牌本身不在屬性裡、也不在任何分頁上', () => {
  const g = ready();
  assert.match(g.first, /^[0-9a-f]{32}$/);
  const record = recordOf(g, D1);
  assert.deepEqual(Object.keys(record).sort(), ['at', 'c', 'p']);
  assert.equal(record.c, mark(g.first));
  assert.equal(record.p, '');
  assert.ok(Math.abs(record.at - Date.now()) < 5000);
  assert.equal(JSON.stringify(g.props).indexOf(g.first), -1, '屬性裡沒有號碼牌本身');
  Object.keys(g.sheets).forEach((name) => {
    assert.equal(JSON.stringify(g.sheets[name].cells).indexOf(g.first), -1, name);
    assert.equal(JSON.stringify(g.sheets[name].notes).indexOf(g.first), -1, name);
  });
  // 「裝置」分頁的欄位沒有因為號碼牌多一欄。
  assert.equal(g.sheets[DEV].cells[0].length, 12);
});

test('平常發號碼牌不會去動「核准」格子的提示（擁有人自己寫的提示留著）', () => {
  const g = loadScript();
  g.api.setup();
  ask(g, { op: 'join', invite: g.props.KEY, device: Object.assign(dev(D1, ''), { name: '櫃台' }) });
  tick(g, D1);
  g.sheets[DEV].notes[rowAt(g, D1) + ',1'] = '老闆的手機';
  const first = hello(g, D1, '').t;
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.equal(noteOf(g, D1), '老闆的手機');
  g.props[keyOf(D1)] = '壞掉的記錄';
  assert.match(sync(g, D1, first).t, /^[0-9a-f]{32}$/);
  assert.equal(noteOf(g, D1), '老闆的手機');
});

test('每一張都不一樣', () => {
  const g = ready();
  const seen = { [g.first]: true };
  let last = g.first;
  for (let n = 0; n < 20; n++) {
    age(g, D1, 5 * MIN);
    const next = sync(g, D1, last).t;
    assert.match(next, /^[0-9a-f]{32}$/);
    assert.equal(seen[next], undefined);
    seen[next] = true;
    last = next;
  }
});

test('平常的同步（沒到換號的時間）：號碼牌的記錄只讀一次、不寫；不碰「裝置」分頁的提示', () => {
  const g = ready();
  const notes = g.sheets[DEV].calls.setNote;
  for (let n = 0; n < 3; n++) {
    g.propOps.length = 0;
    const res = sync(g, D1, g.first, n === 0 ? [PRODUCT] : null);
    assert.equal(res.ok, true);
    assert.equal('t' in res, false);
    assert.deepEqual(g.propOps.filter((op) => op.indexOf('TK_') >= 0), ['get:' + keyOf(D1)]);
    // 一次同步總共讀幾次指令碼屬性（Google 有每日上限）：加了號碼牌之後還是 4 次，和加之前一樣
    // （「世代」原本同一次請求會讀兩次，改成只讀一次，剛好把號碼牌多讀的那一次抵掉）。
    if (n > 0) assert.deepEqual(g.propOps, ['get:SWAP_pos', 'get:KEY', 'get:' + keyOf(D1), 'get:EPOCH_pos']);
  }
  assert.equal(g.sheets[DEV].calls.setNote, notes);
  assert.equal(g.sheets[LOGTAB], undefined);
});

test('舊版 App（不帶號碼牌）、還沒用過號碼牌的裝置：照舊，不寫任何號碼牌的屬性', () => {
  const g = loadScript();
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: Object.assign(dev(D1), { name: '櫃台' }) }).state, 'pending');
  tick(g, D1);
  assert.equal(hello(g, D1).state, 'approved');
  const res = sync(g, D1, undefined, [PRODUCT]);
  assert.equal(res.ok, true);
  assert.equal('t' in res, false);
  assert.deepEqual(Object.keys(g.props).filter((k) => k.indexOf('TK_') === 0), []);
  assert.deepEqual(g.propOps.filter((op) => op.indexOf('set:TK_') === 0 || op.indexOf('delete:TK_') === 0), []);
});

test('換號：寫一次屬性，新的記錄是 { 新的那張, 原本那張, 現在 }', () => {
  const g = ready();
  age(g, D1, 5 * MIN);
  g.propOps.length = 0;
  const res = sync(g, D1, g.first);
  assert.match(res.t, /^[0-9a-f]{32}$/);
  assert.notEqual(res.t, g.first);
  assert.deepEqual(g.propOps.filter((op) => op.indexOf('TK_') >= 0), ['get:' + keyOf(D1), 'set:' + keyOf(D1)]);
  const record = recordOf(g, D1);
  assert.equal(record.c, mark(res.t));
  assert.equal(record.p, mark(g.first));
  assert.ok(Math.abs(record.at - Date.now()) < 5000);
});

// ---------- 發現重複 ----------

test('同一個身分有兩支手機：勾被拿掉、屬性記成停用、那一列「核准」格子有提示、問題紀錄寫一筆；那一次送來的資料沒有寫進 log', () => {
  const g = ready();
  const logRows = g.sheets.log.cells.length;
  assert.equal(ticked(g, D1), true);
  const out = clash(g);
  assert.deepEqual(out, { ok: false, error: 'dup' });
  assert.equal(g.lock.held, 0);
  assert.equal(ticked(g, D1), false, '勾被拿掉');
  assert.equal(g.sheets.log.cells.length, logRows);
  const record = recordOf(g, D1);
  assert.deepEqual(Object.keys(record), ['dup', 'at']);
  assert.ok(Math.abs(record.dup - Date.now()) < 5000);
  // 提示寫在那一列的「核准」格子。
  const note = noteOf(g, D1);
  assert.match(note, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} 這個裝置（代號 A）的身分同時有兩支手機在用，已經自動取消核准。/);
  assert.match(note, /換新的身分重新申請/);
  assert.match(note, /把這一列刪掉/);
  assert.match(note, /把這一列的勾打回去/);
  assert.equal(Object.keys(g.sheets[DEV].notes).length, 1, '只有這一格有提示');
  // 問題紀錄。
  const rows = problems(g);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1], 'POS 收銀');
  assert.equal(rows[0][2], '裝置重複使用');
  assert.equal(rows[0][3], '代號 A「櫃台」：同一個身分同時有兩支手機在用，已經自動取消核准。處理方式寫在「裝置-POS」分頁那一列「核准」格子的提示裡。');
  assert.equal(rows[0][4], '1');
  // 號碼牌不會出現在任何地方。
  [g.first, g.second, g.third].forEach((ticket) => {
    assert.equal(JSON.stringify(g.props).indexOf(ticket), -1);
    Object.keys(g.sheets).forEach((name) => {
      assert.equal(JSON.stringify(g.sheets[name].cells).indexOf(ticket), -1, name);
      assert.equal(JSON.stringify(g.sheets[name].notes).indexOf(ticket), -1, name);
    });
  });
  // 之後兩支來問，都是已停用；不會再寫一次提示或問題紀錄。
  const notes = g.sheets[DEV].calls.setNote;
  assert.equal(hello(g, D1, g.second).state, 'dup');
  assert.deepEqual(sync(g, D1, g.third), { ok: false, error: 'dup' });
  assert.equal(g.sheets[DEV].calls.setNote, notes);
  assert.equal(problems(g).length, 1);
  assert.equal(problems(g)[0][4], '1');
});

test('提示寫在對的那一列：擁有人把分頁重新排過、前面有別的裝置也一樣；別台不受影響', () => {
  const g = ready();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: Object.assign(dev(D2, ''), { name: '平板' }) }).state, 'pending');
  tick(g, D2);
  const t2 = hello(g, D2, '').t;
  // 擁有人把兩列對調（用識別碼找列，不靠位置）。
  const cells = g.sheets[DEV].cells;
  const swap = cells[1];
  cells[1] = cells[2];
  cells[2] = swap;
  assert.equal(rowAt(g, D1), 3);
  assert.deepEqual(clash(g), { ok: false, error: 'dup' });
  assert.equal(ticked(g, D1), false);
  assert.equal(ticked(g, D2), true);
  assert.deepEqual(Object.keys(g.sheets[DEV].notes), ['3,1']);
  assert.equal(sync(g, D2, t2).ok, true);
  assert.equal(recordOf(g, D2).c, mark(t2));
});

test('擁有人把勾打回去：下一次連線的手機帶什麼來都收，發一張新的，提示清掉；另一支再來又被停用，問題紀錄的次數加一', () => {
  const g = ready();
  clash(g);
  tick(g, D1);
  const back = hello(g, D1, g.second);
  assert.equal(back.state, 'approved');
  assert.match(back.t, /^[0-9a-f]{32}$/);
  assert.equal(noteOf(g, D1), undefined, '提示清掉了');
  assert.deepEqual(recordOf(g, D1).c, mark(back.t));
  assert.equal(sync(g, D1, back.t).ok, true);
  // 另一支還在用。
  assert.deepEqual(sync(g, D1, g.third), { ok: false, error: 'dup' });
  assert.equal(ticked(g, D1), false);
  assert.match(noteOf(g, D1), /同時有兩支手機在用/);
  assert.equal(problems(g).length, 1, '同樣的問題連續發生只記一列');
  assert.equal(problems(g)[0][4], '2');
});

test('寫提示失敗（或問題紀錄寫不進去）也不影響：勾照樣拿掉、記錄照樣寫、手機照樣收到已停用', () => {
  const g = ready();
  g.failAt('setNote:' + DEV, 1);
  assert.deepEqual(clash(g), { ok: false, error: 'dup' });
  assert.equal(ticked(g, D1), false);
  assert.deepEqual(Object.keys(recordOf(g, D1)), ['dup', 'at']);
  assert.equal(noteOf(g, D1), undefined);
  assert.equal(problems(g).length, 1, '問題紀錄還是有寫');
  assert.equal(g.lock.held, 0);

  const h = ready();
  h.failAt('insertSheet', 1);
  assert.deepEqual(clash(h), { ok: false, error: 'dup' });
  assert.equal(ticked(h, D1), false);
  assert.match(noteOf(h, D1), /同時有兩支手機在用/);
  assert.equal(h.sheets[LOGTAB], undefined);

  // 清掉提示失敗：手機照樣恢復。
  const k = ready();
  clash(k);
  tick(k, D1);
  k.failAt('clearNote:' + DEV, 1);
  const back = hello(k, D1, k.second);
  assert.equal(back.state, 'approved');
  assert.match(back.t, /^[0-9a-f]{32}$/);
});

// ---------- 舊版 App ----------

test('用過號碼牌的裝置收到不帶號碼牌的請求：不收，勾還在、記錄不動；問題紀錄寫一筆，連續發生只記一列', () => {
  const g = ready();
  const before = g.props[keyOf(D1)];
  for (let n = 1; n <= 3; n++) {
    assert.deepEqual(sync(g, D1, undefined, [PRODUCT]), { ok: false, error: 'update' });
    assert.equal(problems(g).length, 1);
    assert.equal(problems(g)[0][4], String(n));
  }
  assert.equal(problems(g)[0][2], '裝置要更新 App');
  assert.equal(problems(g)[0][3], '代號 A「櫃台」有一個畫面還在用舊版的 App，不能同步。把那台的 POS 關掉再打開就會更新。');
  assert.equal(ticked(g, D1), true);
  assert.equal(g.props[keyOf(D1)], before);
  assert.equal(g.sheets.log.cells.length, 1, '資料沒有寫進去');
  assert.equal(sync(g, D1, g.first).ok, true);
});

test('因為重複被停用、擁有人把勾打回去、來的是舊版 App：照舊讓它用，屬性刪掉、提示清掉', () => {
  const g = ready();
  clash(g);
  assert.equal(hello(g, D1).state, 'revoked', '舊版 App 不認得「已停用」，對它說成已取消');
  tick(g, D1);
  const res = sync(g, D1);
  assert.equal(res.ok, true);
  assert.equal('t' in res, false);
  assert.equal(g.props[keyOf(D1)], undefined);
  assert.equal(noteOf(g, D1), undefined);
});

// ---------- 其他 ----------

test('記錄的屬性壞掉（不是看得懂的內容）：當成沒有記錄，帶什麼來都收、重新發', () => {
  ['不是 JSON', '[]', '"字"', '5', '{}', '{"c":""}', 'null'].forEach((broken) => {
    const g = ready();
    g.props[keyOf(D1)] = broken;
    const res = sync(g, D1, g.first);
    assert.equal(res.ok, true, broken);
    assert.match(res.t, /^[0-9a-f]{32}$/, broken);
    assert.deepEqual(recordOf(g, D1).p, mark(g.first), broken);
    assert.equal(ticked(g, D1), true);
  });
});

test('寄賣進銷存那一套各記各的：屬性的名稱不一樣，提示寫在它自己的裝置分頁，問題紀錄寫它的名稱', () => {
  const g = ready();
  assert.equal(ask(g, { op: 'join', app: 'stock', invite: g.props.KEY, device: Object.assign(dev(D1, ''), { name: '櫃台' }) }).state, 'pending');
  tick(g, D1, '裝置-寄賣');
  const first = ask(g, { op: 'hello', app: 'stock', device: dev(D1, '') });
  assert.equal(first.state, 'approved');
  assert.notEqual(first.t, g.first);
  assert.equal(recordOf(g, D1, 'stock').c, mark(first.t));
  assert.equal(recordOf(g, D1).c, mark(g.first), 'POS 的記錄沒有動');
  // 寄賣那一套帶它自己的號碼牌：通過（讀的是它自己的記錄，不是 POS 的）。
  assert.equal(ask(g, { op: 'sync', app: 'stock', device: dev(D1, first.t), since: 0 }).ok, true);
  assert.deepEqual(ask(g, { op: 'sync', app: 'stock', device: dev(D1, g.first), since: 0 }), { ok: false, error: 'dup' }, 'POS 的號碼牌在寄賣那一套不算數');
  tick(g, D1, '裝置-寄賣');
  const again = ask(g, { op: 'hello', app: 'stock', device: dev(D1, '') });
  assert.equal(again.state, 'approved');
  // 寄賣那一套帶錯號碼牌：只停它自己。
  assert.deepEqual(ask(g, { op: 'sync', app: 'stock', device: dev(D1, 'z'.repeat(20)), since: 0 }), { ok: false, error: 'dup' });
  assert.equal(g.sheets['裝置-寄賣'].cells[1][0], false);
  assert.equal(ticked(g, D1), true);
  assert.match(g.sheets['裝置-寄賣'].notes['2,1'], /同時有兩支手機在用/);
  assert.deepEqual(g.sheets[DEV].notes, {});
  assert.equal(problems(g)[0][1], '寄賣進銷存');
  assert.match(problems(g)[0][3], /處理方式寫在「裝置-寄賣」分頁/);
  assert.equal(problems(g)[0][4], '2', '前面那一次也記了');
  assert.equal(sync(g, D1, g.first).ok, true);
});

test('同步出錯時，問題紀錄裡不會出現號碼牌（和連結碼、裝置密碼一樣遮住）', () => {
  const g = ready();
  g.failAt('setValues:log', 1, '寫不進去 ' + g.first + ' 結束');
  assert.deepEqual(sync(g, D1, g.first, [PRODUCT]), { ok: false, error: 'server' });
  const text = problems(g)[0][3];
  assert.equal(text.indexOf(g.first), -1);
  assert.match(text, /寫不進去 〔已遮住〕 結束/);
});

test('換號的那一次如果後面出錯（資料寫不進去）：手機沒拿到新的，下次帶原本那張來，照「上一張」補發，不算重複', () => {
  const g = ready();
  age(g, D1, 5 * MIN);
  g.failAt('setValues:log', 1);
  assert.deepEqual(sync(g, D1, g.first, [PRODUCT]), { ok: false, error: 'server' });
  assert.notEqual(recordOf(g, D1).c, mark(g.first), '雲端已經換了');
  const res = sync(g, D1, g.first, [PRODUCT]);
  assert.equal(res.ok, true);
  assert.match(res.t, /^[0-9a-f]{32}$/);
  assert.equal(ticked(g, D1), true);
  assert.equal(sync(g, D1, res.t).ok, true);
});

test('「世代」同一次請求只讀一次屬性；封存換過 log 之後，同一個環境再問會拿到新的', () => {
  const g = loadScript({ extra: "\nfunction envTmp() { return sheetEnv_(APPS.pos, 'pos'); }", expose: ['envTmp'] });
  g.api.setup();
  const env = g.api.envTmp();
  g.propOps.length = 0;
  assert.equal(env.epoch(), 0);
  assert.equal(env.epoch(), 0);
  assert.deepEqual(g.propOps, ['get:EPOCH_pos']);
  const writer = env.beginLog();
  env.swapLog(writer, { epoch: 1, floor: 12345 });
  assert.equal(env.epoch(), 1, '換過之後重新讀');
  assert.equal(env.floor(), 12345);
  // 另一次請求（新的環境）也讀得到。
  assert.equal(g.api.envTmp().epoch(), 1);
});
