// 號碼牌換到正式的 Google 之前用的演練（apps-script/tools/rehearse-tickets.gs 的 tryTicketsTmp）。
// 它用暫時的分頁與暫時的指令碼屬性，真的跑一遍：申請、核准、發號、換號、發現重複、勾打回去、舊版 App。
// 這段程式要放進正式的小程式裡執行，所以先在假的 Google 環境確認：
// 做完（或做到一半出錯）正式的分頁與屬性一格都沒動，暫時的東西全部收掉；結果裡沒有號碼牌、連結碼、裝置的資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from './gas-fake.mjs';

const TOOL = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/tools/rehearse-tickets.gs'), 'utf8');
const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const HEAD = '演練結果：';
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const reportOf = (g) => JSON.parse(g.ui.logs.filter((line) => line.indexOf(HEAD) === 0).pop().slice(HEAD.length));
const snapshot = (g) => JSON.stringify({
  sheets: Object.keys(g.sheets).map((key) => {
    const s = g.sheets[key];
    return [key, s.cells, s.maxCols, s.maxRows, s.frozen, s.notes, s.tabColor, s.formulas, s.formats.length, s.protections.length];
  }),
  props: g.props
});

// 正式的環境：設定好、一台已核准而且用過號碼牌的裝置（屬性裡有它的記錄）。
function ready() {
  const g = loadScript({ extra: '\n' + TOOL, expose: ['tryTicketsTmp'] });
  g.api.setup();
  ask(g, { op: 'join', invite: g.props.KEY, device: { id: D1.id, secret: D1.secret, t: '', name: '櫃台' } });
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  g.ticket = ask(g, { op: 'hello', device: { id: D1.id, secret: D1.secret, t: '' } }).t;
  assert.match(g.ticket, /^[0-9a-f]{32}$/);
  g.ui.logs.length = 0;
  return g;
}

test('演練：每一步都和預期一樣；做完正式的分頁與屬性一格都沒動，暫時的東西全部收掉', () => {
  const g = ready();
  const before = snapshot(g);
  g.api.tryTicketsTmp();
  assert.equal(snapshot(g), before);
  const r = reportOf(g);
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.joined, 'pending');
  assert.deepEqual(r.first, { state: 'approved', ticket: true, code: 'A' });
  assert.deepEqual(r.record, { keys: 'at,c,p', mark: true, prevEmpty: true, fresh: true, hidesTicket: true, numbered: true });
  assert.deepEqual(r.same, { ok: true, issued: false, numbered: false, writes: 0 });
  assert.deepEqual(r.rotated, { ok: true, issued: true, differs: true, prevIsOld: true, later: true });
  assert.deepEqual(r.again, { ok: true, issued: true, differs: true, later: true });
  assert.equal(r.dup.answer, '{"ok":false,"error":"dup"}');
  assert.equal(r.dup.ticked, false);
  assert.equal(r.dup.record, 'at,dup');
  assert.equal(r.dup.noteDated, true);
  assert.deepEqual(r.dup.noteSays, [true, true, true]);
  assert.equal(r.dup.noteLines, 3);
  assert.deepEqual(r.dup.problem, ['演練', '裝置重複使用', '代號 A「演練手機」：同一個身分同時有兩支手機在用，已經自動取消核准。處理方式寫在「tmp-演練-裝置」分頁那一列「核准」格子的提示裡。', '1']);
  assert.deepEqual(r.stopped, ['dup', '{"ok":false,"error":"dup"}', 'revoked']);
  assert.deepEqual(r.back, { state: 'approved', issued: true, later: true, noteCleared: true, record: 'at,c,p' });
  assert.equal(r.oldApp.answer, '{"ok":false,"error":"update"}');
  assert.deepEqual(r.oldApp.problem, ['演練', '裝置要更新 App', '代號 A「演練手機」有一個畫面還在用舊版的 App，不能同步。把那台的 POS 關掉再打開就會更新。', '1']);
  assert.deepEqual(r.cleanup, { stuck: [], sheetsSameAsBefore: true, propsLeft: 0, realTickets: 1, realTicketsSame: true });
});

test('演練的結果裡沒有號碼牌、連結碼、裝置密碼，也沒有正式裝置的識別碼與名稱', () => {
  const g = ready();
  g.api.tryTicketsTmp();
  const text = g.ui.logs.join('\n');
  [g.props.KEY, g.ticket, D1.id, D1.secret, '櫃台'].forEach((word) => assert.equal(text.indexOf(word), -1, word));
  assert.doesNotMatch(text, /[0-9a-f]{32}/, '沒有任何一張號碼牌或打亂後的記錄');
});

test('演練的時候，正式的「問題紀錄」不會多出列（改記到暫時的分頁），做完換回來', () => {
  const g = ready();
  // 先讓正式的問題紀錄有一列。
  g.failAt('setValues:log', 1);
  ask(g, { op: 'sync', device: { id: D1.id, secret: D1.secret, t: g.ticket }, since: 0, docs: [{ k: 'product', i: 'a', a: 1, s: 'x', v: { id: 'a' } }] });
  assert.equal(g.sheets['問題紀錄'].cells.length, 2);
  const before = snapshot(g);
  g.api.tryTicketsTmp();
  assert.equal(snapshot(g), before);
  assert.equal(reportOf(g).error, undefined);
  // 之後真的出問題，還是記到正式的分頁。
  g.failAt('setValues:log', 1, '另一個問題');
  ask(g, { op: 'sync', device: { id: D1.id, secret: D1.secret, t: g.ticket }, since: 0, docs: [{ k: 'product', i: 'a', a: 1, s: 'x', v: { id: 'a' } }] });
  assert.equal(g.sheets['問題紀錄'].cells.length, 3);
});

test('暫時的分頁或暫時的屬性已經存在：不演練，什麼都不動', () => {
  ['tmp-演練-log', 'tmp-演練-裝置', 'tmp-演練-問題紀錄'].forEach((name) => {
    const g = ready();
    g.book.insertSheet(name);
    const before = snapshot(g);
    assert.throws(() => g.api.tryTicketsTmp(), /已經有叫「tmp-演練-/);
    assert.equal(snapshot(g), before);
  });
  const g = ready();
  g.props.TK_tmptest_x = '{}';
  const before = snapshot(g);
  assert.throws(() => g.api.tryTicketsTmp(), /上一次演練留下的/);
  assert.equal(snapshot(g), before);
});

test('演練做到一半出錯：結果裡寫出錯在哪裡，暫時的分頁與屬性照樣收掉，正式的東西沒動', () => {
  ['setValues:tmp-演練-裝置', 'setNote:tmp-演練-裝置', 'insertSheet'].forEach((key) => {
    [1, 2, 3].forEach((nth) => {
      const g = ready();
      const before = snapshot(g);
      g.failAt(key, nth);
      g.api.tryTicketsTmp();
      assert.equal(snapshot(g), before, key + ' 第 ' + nth + ' 次');
      const r = reportOf(g);
      assert.deepEqual(r.cleanup.stuck, [], key + ' 第 ' + nth + ' 次');
      assert.equal(r.cleanup.sheetsSameAsBefore, true);
      assert.equal(r.cleanup.propsLeft, 0);
    });
  });
});

test('暫時的分頁刪不掉（收拾時出錯）：結果裡寫出是哪一個留著，其他的照樣收', () => {
  const g = ready();
  g.failAt('deleteSheet', 1);
  g.api.tryTicketsTmp();
  const r = reportOf(g);
  assert.equal(r.cleanup.stuck.length, 1);
  assert.match(r.cleanup.stuck[0], /^tmp-演練-/);
  assert.equal(r.cleanup.sheetsSameAsBefore, false);
  assert.equal(r.cleanup.propsLeft, 0);
  assert.deepEqual(Object.keys(g.sheets).filter((name) => name.indexOf('tmp-') === 0), [r.cleanup.stuck[0]]);
});

test('演練之後，正式的裝置帶著原本的號碼牌照常同步（演練沒有動到它的記錄，也沒有把它停用）', () => {
  const g = ready();
  g.api.tryTicketsTmp();
  const res = ask(g, { op: 'sync', device: { id: D1.id, secret: D1.secret, t: g.ticket }, since: 0 });
  assert.equal(res.ok, true);
  assert.equal(g.sheets['裝置-POS'].cells[1][0], true);
  assert.deepEqual(g.sheets['裝置-POS'].notes, {});
});
