// 號碼牌的規則（小程式這一邊）：一個裝置身分只給一支手機用。
// 每個已核准的裝置多帶一張會更換的號碼牌；同一個身分有兩支手機在用時，其中一支一定會帶著作廢的號碼牌來，
// 小程式就把那一列的勾拿掉、通知擁有人。設計在 docs/2026-12-31-號碼牌設計.md。
// 這裡用假雲端跑和正式小程式同一份判斷（apps-script/Code.gs 的 handleRequest）；時間由測試控制。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createCloud, gs } from './mock-cloud.mjs';
import { productDoc } from '../js/sync-core.js';

const KEY = 'testkeyTESTKEY0123456789';
const A = { id: 'deviceaaaa0001', secret: 'a'.repeat(43) };
const B = { id: 'devicebbbb0002', secret: 'b'.repeat(43) };
const MIN = 60 * 1000;
const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 9 };
const T = (n) => 'ticket' + String(n).padStart(12, '0');
// 記錄裡存的是打亂後的前 32 個字。
const mark = (ticket) => (ticket === '' ? '' : createHash('sha256').update(ticket, 'utf8').digest('hex').slice(0, 32));

// 時間自己控制：c.clock.at 是現在（毫秒），c.wait(ms) 往後撥。
function cloud(options) {
  const clock = { at: 1000000000 };
  const c = createCloud(Object.assign({ key: KEY, now: () => clock.at }, options || {}));
  c.clock = clock;
  c.wait = (ms) => { clock.at += ms; };
  return c;
}

// 帶著號碼牌的裝置（t 是 undefined 就是舊版 App：不帶）。
const dev = (device, t) => (t === undefined ? { id: device.id, secret: device.secret } : { id: device.id, secret: device.secret, t: t });
const join = (c, device, t) => c.handle({ v: 2, invite: KEY, op: 'join', device: Object.assign(dev(device, t), { name: '櫃台' }) });
const hello = (c, device, t) => c.handle({ v: 2, op: 'hello', device: dev(device, t) });
const sync = (c, device, t, docs) => c.handle(Object.assign({ v: 2, op: 'sync', device: dev(device, t), since: 0 }, docs ? { docs: docs } : {}));
const invite = (c, device, t) => c.handle({ v: 2, op: 'invite', device: dev(device, t) });

// 申請並核准一台，拿到第一張號碼牌。
function approved(c, device) {
  assert.equal(join(c, device, '').state, 'pending');
  c.approve(device.id);
  const first = hello(c, device, '');
  assert.equal(first.state, 'approved');
  return first.t;
}

// ---------- 舊版 App ----------

test('舊版 App（不帶號碼牌）：照舊，不發號碼牌、不記錄，回應裡也沒有這一項', () => {
  const c = cloud();
  assert.equal(join(c, A).state, 'pending');
  c.approve(A.id);
  const first = hello(c, A);
  assert.equal(first.state, 'approved');
  assert.equal('t' in first, false);
  for (let n = 0; n < 12; n++) {
    c.wait(MIN);
    const res = sync(c, A, undefined, n === 0 ? [productDoc(TOTE)] : null);
    assert.equal(res.ok, true);
    assert.equal('t' in res, false);
  }
  assert.equal(invite(c, A).ok, true);
  assert.deepEqual(c.tickets, {});
  assert.equal(c.ticketWrites, 0);
  assert.equal(c.dups.length, 0);
});

// ---------- 發號與換號 ----------

test('第一次帶空的號碼牌來：發一張；記錄裡存的是打亂後的樣子，不是號碼牌本身', () => {
  const c = cloud();
  join(c, A, '');
  assert.deepEqual(c.tickets, {}, '還沒核准：不發');
  c.approve(A.id);
  const res = hello(c, A, '');
  assert.equal(res.state, 'approved');
  assert.equal(res.t, T(1));
  assert.deepEqual(c.tickets[A.id], { c: mark(T(1)), p: '', at: c.clock.at });
  assert.equal(JSON.stringify(c.tickets).indexOf(T(1)), -1);
  assert.equal(mark(T(1)).length, 32);
});

test('帶現在這一張來、還沒到換號的時間：通過，不發新的，也不寫記錄', () => {
  const c = cloud();
  const t1 = approved(c, A);
  const writes = c.ticketWrites;
  for (let n = 0; n < 4; n++) {
    c.wait(MIN);
    const res = sync(c, A, t1);
    assert.equal(res.ok, true);
    assert.equal('t' in res, false);
  }
  assert.equal(invite(c, A, t1).ok, true);
  assert.equal(hello(c, A, t1).state, 'approved');
  assert.equal(c.ticketWrites, writes);
});

test('發出去滿 5 分鐘：換一張新的，原本那張變成上一張；差 1 毫秒還不換', () => {
  const c = cloud();
  const t1 = approved(c, A);
  assert.equal(gs.TICKET_MS, 5 * MIN);
  c.wait(5 * MIN - 1);
  assert.equal('t' in sync(c, A, t1), false);
  c.wait(1);
  const res = sync(c, A, t1);
  assert.equal(res.ok, true);
  assert.equal(res.t, T(2));
  assert.deepEqual(c.tickets[A.id], { c: mark(T(2)), p: mark(T(1)), at: c.clock.at });
  // 之後帶新的那一張：又是 5 分鐘一輪。
  c.wait(5 * MIN - 1);
  assert.equal('t' in sync(c, A, T(2)), false);
  c.wait(1);
  assert.equal(sync(c, A, T(2)).t, T(3));
  assert.deepEqual(c.tickets[A.id], { c: mark(T(3)), p: mark(T(2)), at: c.clock.at });
});

test('換號的回應在路上不見（手機還帶著上一張）：通過，補發一張新的，剛才那張作廢；連續不見幾次都一樣', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  c.loseNext(1);
  assert.throws(() => sync(c, A, t1), /回應遺失/);
  assert.equal(c.tickets[A.id].c, mark(T(2)), '雲端已經換了');
  // 手機沒收到，下次還是帶第一張。
  c.wait(MIN);
  c.loseNext(1);
  assert.throws(() => sync(c, A, t1), /回應遺失/);
  assert.deepEqual(c.tickets[A.id], { c: mark(T(3)), p: mark(T(1)), at: c.clock.at });
  c.wait(MIN);
  const res = sync(c, A, t1);
  assert.equal(res.ok, true);
  assert.equal(res.t, T(4));
  assert.deepEqual(c.tickets[A.id], { c: mark(T(4)), p: mark(T(1)), at: c.clock.at });
  // 收到了，之後照常。
  c.wait(MIN);
  const next = sync(c, A, T(4));
  assert.equal(next.ok, true);
  assert.equal('t' in next, false);
  assert.equal(c.dups.length, 0);
  assert.equal(c.devices[0].ok, true);
});

test('第一張號碼牌的回應就不見了（手機還是空的）：再來一次照樣發', () => {
  const c = cloud();
  join(c, A, '');
  c.approve(A.id);
  c.loseNext(1);
  assert.throws(() => hello(c, A, ''), /回應遺失/);
  const res = hello(c, A, '');
  assert.equal(res.state, 'approved');
  assert.equal(res.t, T(2));
  // 同一毫秒發的第二張：時間比第一張大 1（後發的一定比較大）。
  assert.deepEqual(c.tickets[A.id], { c: mark(T(2)), p: '', at: c.clock.at + 1 });
  assert.equal(sync(c, A, T(2)).ok, true);
  assert.equal(c.dups.length, 0);
});

// ---------- 發現第二支手機 ----------

test('兩支手機拿著同一張號碼牌：換號之後，先拿到新號碼牌的那支再來就被發現，那一列的勾被拿掉、通知擁有人', () => {
  const c = cloud();
  const t1 = approved(c, A);
  assert.equal(sync(c, A, t1, [productDoc(TOTE)]).ok, true);
  const rows = c.rows.length;
  // 還沒換號：兩支都帶第一張，分不出來。
  c.wait(MIN);
  assert.equal(sync(c, A, t1).ok, true);   // 原本那支
  assert.equal(sync(c, A, t1).ok, true);   // 複製的那支
  assert.equal(c.dups.length, 0);
  // 換號的時間到了：原本那支先來，拿到第二張。
  c.wait(5 * MIN);
  assert.equal(sync(c, A, t1).t, T(2));
  // 複製的那支帶著第一張（上一張）來：補發第三張，第二張作廢。
  c.wait(MIN);
  assert.equal(sync(c, A, t1).t, T(3));
  assert.equal(c.dups.length, 0);
  // 原本那支帶著第二張來：兩張都不是。
  c.wait(MIN);
  const more = Object.assign({}, TOTE, { price: 999, updatedAt: 99 });
  assert.deepEqual(sync(c, A, T(2), [productDoc(more)]), { ok: false, error: 'dup' });
  assert.equal(c.rows.length, rows, '那一次送來的資料沒有寫進去');
  assert.equal(c.devices[0].ok, false, '勾被拿掉了');
  assert.deepEqual(c.dups, [{ id: A.id, code: 'A', name: '櫃台' }]);
  assert.equal(c.flagged[A.id], true);
  // 停用的記錄：什麼時候停用的，以及最後一張號碼牌發的時間（之後重新發的次序要比它大）。
  assert.deepEqual(c.tickets[A.id], { dup: c.clock.at, at: c.clock.at - MIN });
  // 之後兩支都一樣：不能同步，問狀態得到「已停用」。
  [T(2), T(3), t1, ''].forEach((ticket) => {
    assert.deepEqual(sync(c, A, ticket), { ok: false, error: 'dup' }, ticket);
    assert.deepEqual(invite(c, A, ticket), { ok: false, error: 'dup' }, ticket);
    const state = hello(c, A, ticket);
    assert.equal(state.ok, true);
    assert.equal(state.state, 'dup');
    assert.equal(state.check, c.devices[0].check);
    assert.equal('t' in state, false);
    assert.equal('device' in state, false);
  });
  assert.equal(c.dups.length, 1, '只通知一次');
  // 另一台不受影響。
  const tb = approved(c, B);
  assert.equal(sync(c, B, tb).ok, true);
});

test('複製的那支先拿到新的號碼牌也一樣：誰帶著作廢的那張來，就在那一次被發現', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  assert.equal(sync(c, A, t1).t, T(2));    // 複製的那支先來
  c.wait(MIN);
  assert.equal(sync(c, A, T(2)).ok, true);  // 它又來一次
  c.wait(MIN);
  // 原本那支帶第一張：這時還算「上一張」，會補發（第二張作廢）。
  assert.equal(sync(c, A, t1).t, T(3));
  c.wait(MIN);
  assert.deepEqual(sync(c, A, T(2)), { ok: false, error: 'dup' });
  assert.equal(c.dups.length, 1);
});

test('手上的號碼牌比上一張還舊（很久以前複製的、或手機還原過備份）：第一次來就被發現', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  assert.equal(sync(c, A, t1).t, T(2));
  c.wait(5 * MIN);
  assert.equal(sync(c, A, T(2)).t, T(3));
  assert.deepEqual(c.tickets[A.id], { c: mark(T(3)), p: mark(T(2)), at: c.clock.at });
  // 第一張已經不是現在這一張，也不是上一張。
  const res = hello(c, A, t1);
  assert.equal(res.state, 'dup');
  assert.equal(c.devices[0].ok, false);
  assert.equal(c.dups.length, 1);
});

test('已經換過號碼牌的裝置，有人帶空的號碼牌來（複製的那支從來沒拿過）：被發現', () => {
  const c = cloud();
  const t1 = approved(c, A);
  // 只發過第一張的時候，空的還算「上一張」（第一張的回應可能不見了）。
  c.wait(5 * MIN);
  assert.equal(sync(c, A, t1).t, T(2));
  assert.deepEqual(sync(c, A, ''), { ok: false, error: 'dup' });
  assert.equal(c.dups.length, 1);
});

test('不是這個裝置的號碼牌（亂猜的、別台的）：一樣算兩張都不是', () => {
  const c = cloud();
  approved(c, A);
  const tb = approved(c, B);
  assert.deepEqual(sync(c, A, tb), { ok: false, error: 'dup' });
  assert.equal(c.devices[0].ok, false);
  assert.equal(c.devices[1].ok, true);
  assert.equal(sync(c, B, tb).ok, true);
});

test('被發現的那一次不會更新「最後連線」，也不會拿到連結碼', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  sync(c, A, t1);
  c.wait(5 * MIN);
  sync(c, A, T(2));
  const seen = c.devices[0].seenOn;
  c.wait(3 * 24 * 60 * MIN);
  assert.deepEqual(invite(c, A, t1), { ok: false, error: 'dup' });
  assert.equal(c.devices[0].seenOn, seen);
});

// ---------- 停用之後 ----------

test('因為重複被停用的裝置，舊版 App（不帶號碼牌）來問：對它說成「已取消」（它不認得新的說法）', () => {
  const c = cloud();
  approved(c, A);
  sync(c, A, T(99));
  assert.equal(c.dups.length, 1);
  assert.equal(hello(c, A).state, 'revoked');
  assert.deepEqual(sync(c, A), { ok: false, error: 'revoked' });
  assert.equal(c.dups.length, 1);
});

test('擁有人把勾打回去：下一支來的帶什麼都收，發一張新的，那一列的提示清掉；另一支再來又被停用', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  sync(c, A, t1);            // 原本那支拿到第二張
  c.wait(MIN);
  sync(c, A, t1);            // 複製的那支拿到第三張
  c.wait(MIN);
  assert.equal(sync(c, A, T(2)).error, 'dup');
  assert.equal(c.flagged[A.id], true);

  c.approve(A.id);
  c.wait(MIN);
  const back = hello(c, A, T(2));
  assert.equal(back.state, 'approved');
  assert.equal(back.t, T(4));
  assert.deepEqual(c.tickets[A.id], { c: mark(T(4)), p: mark(T(2)), at: c.clock.at });
  assert.equal(c.flagged[A.id], undefined, '提示清掉了');
  assert.equal(sync(c, A, T(4)).ok, true);
  // 另一支還在用：帶著第三張來，又被停用，再通知一次。
  c.wait(MIN);
  assert.deepEqual(sync(c, A, T(3)), { ok: false, error: 'dup' });
  assert.equal(c.devices[0].ok, false);
  assert.equal(c.dups.length, 2);
  assert.equal(c.flagged[A.id], true);
});

test('擁有人把勾打回去之後，來的是舊版 App：照舊讓它用，記錄與提示清掉', () => {
  const c = cloud();
  approved(c, A);
  sync(c, A, T(99));
  c.approve(A.id);
  const res = sync(c, A);
  assert.equal(res.ok, true);
  assert.equal('t' in res, false);
  assert.equal(c.tickets[A.id], undefined);
  assert.equal(c.flagged[A.id], undefined);
});

test('擁有人自己把勾拿掉再打回去（不是因為重複）：記錄還在，帶原本那張照常通過；帶別張還是會被發現', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.revoke(A.id);
  assert.equal(hello(c, A, t1).state, 'revoked');
  assert.deepEqual(sync(c, A, 'x'.repeat(20)), { ok: false, error: 'revoked' }, '已取消的不核對號碼牌');
  assert.equal(c.dups.length, 0);
  assert.deepEqual(c.tickets[A.id].c, mark(t1));
  c.approve(A.id);
  const res = sync(c, A, t1);
  assert.equal(res.ok, true);
  assert.deepEqual(sync(c, A, 'x'.repeat(20)), { ok: false, error: 'dup' });
});

test('擁有人把那一列刪掉、同一個身分重新申請並核准：記錄還在，帶原本那張照常通過', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.remove(A.id);
  assert.deepEqual(sync(c, A, t1), { ok: false, error: 'device' });
  assert.equal(join(c, A, t1).state, 'pending');
  c.approve(A.id);
  const res = sync(c, A, t1);
  assert.equal(res.ok, true);
  assert.equal(c.dups.length, 0);
});

test('等待核准的裝置不核對、不發號碼牌', () => {
  const c = cloud();
  assert.equal(join(c, A, '').state, 'pending');
  assert.equal(hello(c, A, 'y'.repeat(20)).state, 'pending');
  assert.deepEqual(sync(c, A, ''), { ok: false, error: 'pending' });
  assert.deepEqual(c.tickets, {});
  assert.equal(c.dups.length, 0);
});

// ---------- 用過號碼牌之後，不帶的不收 ----------

test('已經用過號碼牌的裝置，收到不帶號碼牌的請求：不收（不然拿掉就繞過去了），勾還在，問題紀錄寫一筆請那台更新', () => {
  const c = cloud();
  const t1 = approved(c, A);
  ['sync', 'hello', 'invite'].forEach((op) => {
    assert.deepEqual(c.handle({ v: 2, op: op, device: dev(A), since: 0 }), { ok: false, error: 'update' }, op);
  });
  assert.equal(c.devices[0].ok, true);
  assert.equal(c.dups.length, 0);
  assert.deepEqual(c.tickets[A.id].c, mark(t1), '記錄沒有動');
  assert.equal(c.notes.length, 3);
  assert.equal(c.notes[0].where, '裝置要更新 App');
  assert.match(c.notes[0].text, /代號 A/);
  assert.match(c.notes[0].text, /櫃台/);
  assert.match(c.notes[0].text, /舊版/);
  // 帶著號碼牌的照常。
  assert.equal(sync(c, A, t1).ok, true);
});

test('號碼牌的格式不對（不是文字、太短、太長、有別的符號）：不收，不算重複', () => {
  const c = cloud();
  const t1 = approved(c, A);
  [1, null, true, {}, [], 'short', 'a'.repeat(15), 'a'.repeat(65), 'has space ticket 0001', '=ticket0000000001', 'ticket/0000000001'].forEach((bad) => {
    assert.deepEqual(c.handle({ v: 2, op: 'sync', device: { id: A.id, secret: A.secret, t: bad }, since: 0 }), { ok: false, error: 'request' }, JSON.stringify(bad));
  });
  assert.equal(c.dups.length, 0);
  assert.equal(c.devices[0].ok, true);
  assert.equal(sync(c, A, t1).ok, true);
  // 16 個字與 64 個字的格式是對的（只是不是它的號碼牌）。
  approved(c, B);
  assert.deepEqual(sync(c, B, 'b'.repeat(64)), { ok: false, error: 'dup' });
  assert.deepEqual(sync(c, A, 'a'.repeat(16)), { ok: false, error: 'dup' });
});

test('裝置密碼不對的人帶什麼號碼牌來都一樣：先擋在密碼那一關，不會害別人被停用', () => {
  const c = cloud();
  const t1 = approved(c, A);
  const thief = { id: A.id, secret: 'z'.repeat(43) };
  assert.deepEqual(sync(c, thief, 'q'.repeat(20)), { ok: false, error: 'secret' });
  assert.deepEqual(hello(c, thief, ''), { ok: false, error: 'secret' });
  assert.equal(c.devices[0].ok, true);
  assert.equal(c.dups.length, 0);
  assert.equal(sync(c, A, t1).ok, true);
});

// ---------- 新發的號碼牌一定送得到 ----------

test('換號的那一次請求如果被拒絕（資料格式不對）：回應裡還是帶著新的號碼牌', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  const res = sync(c, A, t1, [{ k: 'nope', i: 'x', a: 1, v: {} }]);
  assert.deepEqual(res, { ok: false, error: 'request', t: T(2), tn: c.clock.at });
  assert.equal(sync(c, A, T(2)).ok, true);
  assert.equal(c.dups.length, 0);
});

test('申請（join）一個已經核准的身分，也核對號碼牌、也會換號', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  const res = join(c, A, t1);
  assert.equal(res.state, 'approved');
  assert.equal(res.t, T(2));
  assert.equal(join(c, A, 'w'.repeat(20)).state, 'dup');
  assert.equal(c.dups.length, 1);
});

test('要連結碼（invite）也會換號，回應同時帶連結碼與新的號碼牌', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  assert.deepEqual(invite(c, A, t1), { ok: true, invite: KEY, t: T(2), tn: c.clock.at });
});

test('記錄壞掉（被改成看不懂的樣子）：當成沒有記錄，帶什麼來都收、重新發', () => {
  const c = cloud();
  const t1 = approved(c, A);
  [{}, { c: 5 }, { c: '', p: '' }, { at: 1 }].forEach((broken, n) => {
    c.tickets[A.id] = broken;
    const res = sync(c, A, t1);
    assert.equal(res.ok, true, JSON.stringify(broken));
    assert.equal(res.t, T(n + 2));
    assert.deepEqual(c.tickets[A.id], { c: mark(T(n + 2)), p: mark(t1), at: c.clock.at });
  });
  assert.equal(c.dups.length, 0);
});

test('發的時間看不懂（不是數字）：當成該換了', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.tickets[A.id].at = 'x';
  assert.equal(sync(c, A, t1).t, T(2));
});

// ---------- 發號的次序（tn） ----------
// 同一支手機開兩個畫面時，兩個回應到的先後可能和發號的先後相反。手機要知道哪一張比較新，才不會讓舊的蓋掉新的。

test('每一張號碼牌都附上發的時間（tn），和記錄裡的一樣；這一次沒有發，回應裡就沒有 tn', () => {
  const c = cloud();
  join(c, A, '');
  c.approve(A.id);
  const first = hello(c, A, '');
  assert.equal(first.t, T(1));
  assert.equal(first.tn, c.clock.at);
  assert.equal(c.tickets[A.id].at, first.tn);
  c.wait(MIN);
  const same = sync(c, A, T(1));
  assert.equal(same.ok, true);
  assert.equal('t' in same, false);
  assert.equal('tn' in same, false);
  c.wait(5 * MIN);
  const next = sync(c, A, T(1));
  assert.equal(next.t, T(2));
  assert.equal(next.tn, c.clock.at);
  assert.ok(next.tn > first.tn);
  // 被拒絕的那一次如果換了號，一樣附上。
  c.wait(5 * MIN);
  const refused = c.handle({ v: 2, op: 'sync', device: dev(A, T(2)), since: -1 });
  assert.equal(refused.ok, false);
  assert.equal(refused.t, T(3));
  assert.equal(refused.tn, c.clock.at);
});

test('舊版 App（不帶號碼牌）的回應裡沒有 tn', () => {
  const c = cloud();
  join(c, A);
  c.approve(A.id);
  assert.equal('tn' in hello(c, A), false);
  assert.equal('tn' in sync(c, A), false);
});

test('同一個裝置後發的一定比先發的大：時鐘沒有往前（同一毫秒、或倒退一點）就往後挪 1 毫秒', () => {
  const c = cloud();
  approved(c, A);
  const at1 = c.tickets[A.id].at;
  // 回應不見，手機帶空的再來（上一張是空的）：同一毫秒又發一張。
  const again = hello(c, A, '');
  assert.equal(again.t, T(2));
  assert.equal(again.tn, at1 + 1);
  assert.equal(c.tickets[A.id].at, at1 + 1);
  // 時鐘倒退 3 秒（不同的伺服器差一點）：還是比上一張大。
  c.clock.at -= 3000;
  const third = hello(c, A, '');
  assert.equal(third.t, T(3));
  assert.equal(third.tn, at1 + 2);
  assert.equal(c.tickets[A.id].at, at1 + 2);
  // 時鐘追上之後照時鐘。
  c.clock.at += 60000;
  const later = hello(c, A, '');
  assert.equal(later.tn, c.clock.at);
});

test('記錄裡的時間比現在晚了 5 分鐘以上（壞掉了，或時鐘被調過）：不跟著它；帶現在這一張來就當成該換了，照現在的時間發', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.tickets[A.id].at = c.clock.at + 5 * MIN;
  const res = sync(c, A, t1);
  assert.equal(res.t, T(2));
  assert.equal(res.tn, c.clock.at);
  assert.equal(c.tickets[A.id].at, c.clock.at);
  // 晚不到 5 分鐘（伺服器之間的時鐘差一點）：不算壞掉，還沒到換號的時間。
  c.tickets[A.id].at = c.clock.at + 5 * MIN - 1;
  assert.equal('t' in sync(c, A, T(2)), false);
  // 這時要補發（帶上一張來）：比記錄裡的再大 1。
  const again = sync(c, A, t1);
  assert.equal(again.t, T(3));
  assert.equal(again.tn, c.clock.at + 5 * MIN);
  assert.equal(c.dups.length, 0);
});

test('被發現重複、擁有人把勾打回去之後重新發的那一張，次序還是比停用前發的大（停用的記錄留著最後發的時間）', () => {
  const c = cloud();
  const t1 = approved(c, A);
  c.wait(5 * MIN);
  assert.equal(sync(c, A, t1).t, T(2));
  const third = sync(c, A, t1);                       // 同一毫秒補發：比第二張大 1
  assert.equal(third.t, T(3));
  assert.equal(third.tn, c.clock.at + 1);
  assert.deepEqual(sync(c, A, T(2)), { ok: false, error: 'dup' });
  assert.deepEqual(c.tickets[A.id], { dup: c.clock.at, at: c.clock.at + 1 });
  c.approve(A.id);
  const back = hello(c, A, T(3));                     // 同一毫秒重新發
  assert.equal(back.t, T(4));
  assert.equal(back.tn, c.clock.at + 2);
  assert.deepEqual(c.tickets[A.id], { c: mark(T(4)), p: mark(T(3)), at: c.clock.at + 2 });
});
