// 小程式第 2 版的判斷：連結碼只能申請，擁有人在試算表打勾才讀得到、寫得進資料。
// 跑的是 apps-script/Code.gs 的 handleRequest；「試算表」是記憶體裡的假雲端，打勾用 c.approve() 模擬。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCloud } from './mock-cloud.mjs';
import { productDoc } from '../js/sync-core.js';

const KEY = 'testkeyTESTKEY0123456789';
const KEY2 = 'newkeyNEWKEY9876543210ab';
const DAY = 24 * 60 * 60 * 1000;
const A = { id: 'deviceaaaa0001', secret: 'a'.repeat(43) };
const B = { id: 'devicebbbb0002', secret: 'b'.repeat(43) };
const C = { id: 'devicecccc0003', secret: 'c'.repeat(43) };
const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 9 };

// 每問一次時間，時鐘走 1 秒；c.clock.now 可以直接往後撥。
function cloud(options) {
  const clock = { now: Date.UTC(2026, 11, 30, 2, 0, 0) };
  const c = createCloud(Object.assign({ key: KEY, now: () => (clock.now += 1000) }, options || {}));
  c.clock = clock;
  return c;
}

const ask = (c, op, device, extra) => c.handle(Object.assign({ v: 2, op: op, device: device }, extra || {}));
const join = (c, device, extra) => ask(c, 'join', device, Object.assign({ invite: KEY }, extra || {}));
const hello = (c, device) => ask(c, 'hello', device);
const sync = (c, device, docs, since) => ask(c, 'sync', device, { docs: docs || [], since: since === undefined ? 0 : since });
const rowOf = (c, device) => c.devices.find((d) => d.id === device.id);
const other = (n) => ({ id: 'deviceother' + String(n).padStart(4, '0'), secret: String(n % 10).repeat(43) });
const rename = (c, device, name, extra) => ask(c, 'rename', device, Object.assign({ name: name }, extra || {}));
const named = (device, name) => Object.assign({ name: name }, device);

// 申請、打勾、問一次：回傳核准後的回應。
function admitted(c, device) {
  join(c, device);
  c.approve(device.id);
  return hello(c, device);
}

// ---------- 申請 ----------

test('申請：加一列、沒打勾，回等待與四位數核對碼；回應裡只有 ok、state、check、time', () => {
  const c = cloud({ picks: [4821] });
  const res = join(c, Object.assign({ name: '櫃台平板' }, A));
  assert.deepEqual(Object.keys(res).sort(), ['check', 'ok', 'state', 'time']);
  assert.equal(res.ok, true);
  assert.equal(res.state, 'pending');
  assert.equal(res.check, '4821');
  assert.ok(Number.isInteger(res.time));
  assert.equal(c.devices.length, 1);
  const row = rowOf(c, A);
  assert.equal(row.ok, false);
  assert.equal(row.check, '4821');
  assert.equal(row.name, '櫃台平板');
  assert.equal(row.no, '');
  assert.equal(row.code, '');
  assert.equal(row.okAt, '');
  assert.notEqual(row.askedAt, '');
  assert.ok(Number.isInteger(row.askedMs));
  // 試算表只存裝置密碼打亂後的樣子，看不到原本的密碼。
  assert.match(row.hash, /^[0-9a-f]{64}$/);
  assert.ok(JSON.stringify(c.devices).indexOf(A.secret) < 0);
  assert.equal(c.rows.length, 0);
});

test('同一台再申請一次（例如回應在半路不見）：同一列、同一個核對碼，不會多一列', () => {
  const c = cloud({ picks: [4821, 1111] });
  const first = join(c, A);
  const again = join(c, A);
  assert.equal(c.devices.length, 1);
  assert.equal(again.state, 'pending');
  assert.equal(again.check, first.check);
  // 第二次不帶連結碼也一樣：這一列已經是它的了，憑的是裝置密碼。
  assert.equal(ask(c, 'join', A).check, first.check);
  assert.equal(c.devices.length, 1);
});

test('核對碼不重複：抽到用過的就再抽；不足四位數前面補 0', () => {
  const c = cloud({ picks: [4821, 4821, 77] });
  assert.equal(join(c, A).check, '4821');
  assert.equal(join(c, B).check, '0077');
});

test('連結碼不對或沒給：拒絕，一列都不加', () => {
  const c = cloud();
  assert.deepEqual(join(c, A, { invite: 'wrong' }), { ok: false, error: 'invite' });
  assert.deepEqual(ask(c, 'join', A), { ok: false, error: 'invite' });
  assert.deepEqual(join(c, A, { invite: KEY + 'x' }), { ok: false, error: 'invite' });
  assert.equal(c.devices.length, 0);
});

test('等待中的新申請滿 5 筆：第 6 筆被拒絕；核准掉一筆就又可以申請', () => {
  const c = cloud();
  for (let n = 1; n <= 5; n++) assert.equal(join(c, other(n)).state, 'pending');
  assert.deepEqual(join(c, A), { ok: false, error: 'full' });
  assert.equal(c.devices.length, 5);
  // 已經在等待的那幾台，再問、再申請都不受影響。
  assert.equal(join(c, other(3)).state, 'pending');
  c.approve(other(1).id);
  assert.equal(join(c, A).state, 'pending');
  assert.equal(c.devices.length, 6);
});

test('等待超過 7 天沒核准的申請，下一筆新申請進來時移除；7 天內的、核准過的都不動', () => {
  const c = cloud();
  join(c, A);                       // 之後會過期
  admitted(c, B);                   // 核准過，有代號
  c.clock.now += 6 * DAY;
  join(c, C);                       // 這時 A 還沒滿 7 天
  assert.equal(c.devices.length, 3);
  c.clock.now += 2 * DAY;           // A 滿 7 天了，C 才 2 天
  join(c, other(1));
  assert.deepEqual(c.devices.map((d) => d.id).sort(), [B.id, C.id, other(1).id].sort());
  // 被移除的那一台再問：雲端不認得它了。
  assert.deepEqual(hello(c, A), { ok: false, error: 'device' });
  // 核准後被取消的列，再久也不移除。
  c.revoke(B.id);
  c.clock.now += 30 * DAY;
  join(c, other(2));
  assert.ok(rowOf(c, B));
});

// ---------- 詢問 ----------

test('詢問（hello）不會加列：沒申請過的回 device；等待中回等待與同一個核對碼；密碼不對回 secret', () => {
  const c = cloud({ picks: [4821] });
  assert.deepEqual(hello(c, A), { ok: false, error: 'device' });
  assert.equal(c.devices.length, 0);
  join(c, A);
  const res = hello(c, A);
  assert.deepEqual(Object.keys(res).sort(), ['check', 'ok', 'state', 'time']);
  assert.equal(res.state, 'pending');
  assert.equal(res.check, '4821');
  assert.deepEqual(hello(c, { id: A.id, secret: 'x'.repeat(43) }), { ok: false, error: 'secret' });
  assert.equal(c.devices.length, 1);
});

test('擁有人刪掉等待中的那一列：那台再問只會得到 device，不會自己加回來', () => {
  const c = cloud();
  join(c, A);
  c.remove(A.id);
  assert.deepEqual(hello(c, A), { ok: false, error: 'device' });
  assert.deepEqual(sync(c, A), { ok: false, error: 'device' });
  assert.equal(c.devices.length, 0);
});

// ---------- 核准 ----------

test('打勾後：第一次詢問拿到代號與目前的列數，並寫下核准時間；申請時再問也一樣', () => {
  const c = cloud();
  join(c, A);
  c.approve(A.id);
  const res = hello(c, A);
  assert.deepEqual(Object.keys(res).sort(), ['device', 'name', 'ok', 'rev', 'state', 'time']);
  assert.equal(res.state, 'approved');
  assert.deepEqual(res.device, { no: 1, code: 'A' });
  assert.equal(res.rev, 0);
  const row = rowOf(c, A);
  assert.equal(row.no, 1);
  assert.equal(row.code, 'A');
  assert.notEqual(row.okAt, '');
  assert.deepEqual(join(c, A).device, { no: 1, code: 'A' });
  assert.deepEqual(hello(c, A).device, { no: 1, code: 'A' });
});

test('編號在核准時才給，照核准的先後；刪掉一列之後，同一個代號不會發給另一台', () => {
  const c = cloud();
  join(c, A);
  join(c, B);
  join(c, C);
  // 先申請的不一定先核准：C 先打勾。
  c.approve(C.id);
  assert.deepEqual(hello(c, C).device, { no: 1, code: 'A' });
  c.approve(A.id);
  assert.deepEqual(hello(c, A).device, { no: 2, code: 'B' });
  // 還在等待的 B 沒有佔用編號。
  assert.equal(rowOf(c, B).no, '');
  c.remove(A.id);
  c.approve(B.id);
  assert.deepEqual(hello(c, B).device, { no: 3, code: 'C' });
});

test('沒核准：不能同步、也要不到連結碼，資料分頁一列都不加', () => {
  const c = cloud();
  join(c, A);
  assert.deepEqual(sync(c, A, [productDoc(TOTE)]), { ok: false, error: 'pending' });
  assert.deepEqual(ask(c, 'invite', A), { ok: false, error: 'pending' });
  assert.equal(c.rows.length, 0);
  // 沒申請過的更不行。
  assert.deepEqual(sync(c, B, [productDoc(TOTE)]), { ok: false, error: 'device' });
  assert.equal(c.rows.length, 0);
});

test('核准後同步：上傳、下載和以前一樣，資料列標上這台的代號；沒先問過也會補上編號', () => {
  const c = cloud();
  join(c, A);
  c.approve(A.id);
  // 沒有先 hello，直接同步。
  const res = sync(c, A, [productDoc(TOTE)]);
  assert.equal(res.ok, true);
  assert.equal(res.rev, 1);
  assert.equal(res.docs.length, 1);
  assert.equal(res.docs[0].dev, 'A');
  assert.equal(rowOf(c, A).no, 1);
  assert.notEqual(rowOf(c, A).okAt, '');
  admitted(c, B);
  const got = sync(c, B, [], 0);
  assert.equal(got.docs.length, 1);
  assert.equal(got.docs[0].v.name, '帆布提袋');
});

test('把勾拿掉：同步被拒絕、詢問回已取消；資料不再加；把勾打回去就恢復，代號不變', () => {
  const c = cloud({ picks: [4821] });
  admitted(c, A);
  assert.equal(sync(c, A, [productDoc(TOTE)]).ok, true);
  c.revoke(A.id);
  assert.deepEqual(sync(c, A, [productDoc(Object.assign({}, TOTE, { id: 'z', updatedAt: 20 }))]), { ok: false, error: 'revoked' });
  assert.deepEqual(ask(c, 'invite', A), { ok: false, error: 'revoked' });
  const res = hello(c, A);
  assert.deepEqual(Object.keys(res).sort(), ['check', 'ok', 'state', 'time']);
  assert.equal(res.state, 'revoked');
  assert.equal(res.check, '4821');
  assert.equal(c.rows.length, 1);
  c.approve(A.id);
  assert.deepEqual(hello(c, A).device, { no: 1, code: 'A' });
  assert.equal(sync(c, A, [], 0).docs.length, 1);
});

test('別人拿同一個識別碼、不同的密碼：申請、詢問、同步都回 secret，原本那一台不受影響', () => {
  const c = cloud();
  admitted(c, A);
  const before = JSON.stringify(rowOf(c, A));
  const fake = { id: A.id, secret: 'x'.repeat(43) };
  assert.deepEqual(join(c, fake), { ok: false, error: 'secret' });
  assert.deepEqual(hello(c, fake), { ok: false, error: 'secret' });
  assert.deepEqual(sync(c, fake, [productDoc(TOTE)]), { ok: false, error: 'secret' });
  assert.equal(c.rows.length, 0);
  assert.equal(c.devices.length, 1);
  assert.equal(JSON.stringify(rowOf(c, A)), before);
  assert.equal(sync(c, A).ok, true);
});

// ---------- 換連結碼 ----------

test('換一組連結碼：已核准的照常同步；舊的不能再申請；已核准的裝置要得到新的', () => {
  const c = cloud();
  admitted(c, A);
  c.setKey(KEY2);
  assert.equal(sync(c, A, [productDoc(TOTE)]).ok, true);
  assert.deepEqual(join(c, B), { ok: false, error: 'invite' });
  assert.deepEqual(ask(c, 'invite', A), { ok: true, invite: KEY2 });
  assert.equal(join(c, B, { invite: KEY2 }).state, 'pending');
});

// ---------- 從舊版搬過來的列 ----------

function upgraded() {
  const c = cloud({ legacy: true });
  assert.deepEqual(c.handle({ v: 1, key: KEY, op: 'hello', device: { id: A.id } }).device, { no: 1, code: 'A' });
  assert.deepEqual(c.handle({ v: 1, key: KEY, op: 'hello', device: { id: B.id } }).device, { no: 2, code: 'B' });
  c.handle({ v: 1, key: KEY, op: 'sync', device: { id: A.id }, since: 0, docs: [productDoc(TOTE)] });
  c.upgrade();
  return c;
}

test('從舊版搬過來的列：沒打勾、沒有核對碼；認領要連結碼，代號不變，進入等待；核准後接著用', () => {
  const c = upgraded();
  assert.deepEqual(c.devices.map((d) => [d.id, d.no, d.code, d.ok, d.check, d.hash]), [[A.id, 1, 'A', false, '', ''], [B.id, 2, 'B', false, '', '']]);
  // 還沒認領：問也沒用、同步也沒用。
  assert.deepEqual(hello(c, A), { ok: false, error: 'device' });
  assert.deepEqual(sync(c, A), { ok: false, error: 'device' });
  assert.deepEqual(ask(c, 'join', A), { ok: false, error: 'invite' });
  const res = join(c, A);
  assert.equal(res.state, 'pending');
  assert.match(res.check, /^\d{4}$/);
  assert.equal(c.devices.length, 2);
  assert.equal(rowOf(c, A).no, 1);
  c.approve(A.id);
  assert.deepEqual(hello(c, A).device, { no: 1, code: 'A' });
  // 舊版留下的資料都還在，新申請的裝置編號接在舊的後面。
  assert.equal(sync(c, A, [], 0).docs.length, 1);
  assert.deepEqual(admitted(c, C).device, { no: 3, code: 'C' });
});

test('舊列先被打勾、後來才有人來認領：認領時勾會被拿掉，要擁有人再勾一次', () => {
  const c = upgraded();
  c.approve(B.id);
  assert.equal(join(c, B).state, 'pending');
  assert.equal(rowOf(c, B).ok, false);
  assert.deepEqual(sync(c, B), { ok: false, error: 'pending' });
});

test('等待中的新申請已經滿 5 筆時，從舊版搬過來的裝置仍然可以認領', () => {
  const c = upgraded();
  for (let n = 1; n <= 5; n++) join(c, other(n));
  assert.deepEqual(join(c, C), { ok: false, error: 'full' });
  assert.equal(join(c, A).state, 'pending');
  assert.equal(join(c, B).state, 'pending');
});

// ---------- 其他 ----------

test('最後連線：同一天只寫一次，隔天再寫一次', () => {
  const c = cloud();
  admitted(c, A);
  const seen = () => c.writes.filter((w) => w.id === A.id && w.patch.seenOn !== undefined).length;
  assert.equal(seen(), 1);
  assert.match(rowOf(c, A).seenOn, /^\d{4}-\d{2}-\d{2}$/);
  sync(c, A);
  hello(c, A);
  sync(c, A, [productDoc(TOTE)]);
  assert.equal(seen(), 1);
  c.clock.now += DAY;
  sync(c, A);
  sync(c, A);
  assert.equal(seen(), 2);
});

test('裝置名稱：最多 20 個字、換行拿掉、危險的開頭補空白、沒填寫成「裝置」；之後再申請不覆蓋', () => {
  const c = cloud();
  join(c, Object.assign({ name: '一二三四五六七八九十一二三四五六七八九十多出來的' }, A));
  assert.equal(rowOf(c, A).name, '一二三四五六七八九十一二三四五六七八九十');
  join(c, Object.assign({ name: '  櫃台\n平板\t ' }, B));
  assert.equal(rowOf(c, B).name, '櫃台 平板');
  ['=HYPERLINK("x")', '+1', '-1', '@a', "'a"].forEach((name, n) => {
    const d = other(n + 1);
    join(c, Object.assign({ name: name }, d));
    assert.equal(rowOf(c, d).name, ' ' + name.slice(0, 19).trim());
    c.remove(d.id);
  });
  join(c, C);
  assert.equal(rowOf(c, C).name, '裝置');
  join(c, Object.assign({ name: 123 }, other(9)));
  assert.equal(rowOf(c, other(9)).name, '裝置');
  // 擁有人可能已經在試算表改了名稱：再申請不覆蓋。
  join(c, Object.assign({ name: '別的名字' }, B));
  assert.equal(rowOf(c, B).name, '櫃台 平板');
});

// ---------- 名稱：回報給裝置、裝置自己改名 ----------

test('核准後的回應帶上試算表裡現在的名稱；等待中、被取消的回應不帶', () => {
  const c = cloud();
  const waiting = join(c, named(A, '櫃台平板'));
  assert.equal(waiting.name, undefined);
  assert.equal(hello(c, A).name, undefined);
  c.approve(A.id);
  assert.equal(hello(c, A).name, '櫃台平板');
  assert.equal(join(c, A).name, '櫃台平板');
  assert.equal(sync(c, A).name, '櫃台平板');
  c.revoke(A.id);
  assert.deepEqual(Object.keys(hello(c, A)).sort(), ['check', 'ok', 'state', 'time']);
});

test('擁有人在試算表改了名稱：下一次同步、詢問回的是新名稱；回之前先整理乾淨，試算表那一格不動', () => {
  const c = cloud();
  admitted(c, named(A, '櫃台平板'));
  c.rename(A.id, '倉庫手機');
  assert.equal(sync(c, A).name, '倉庫手機');
  assert.equal(hello(c, A).name, '倉庫手機');
  // 擁有人打的字不一定乾淨：頭尾空白、換行拿掉，最多 20 個字；清成空的就回「裝置」。
  c.rename(A.id, '  門口\n那台  ');
  assert.equal(sync(c, A).name, '門口 那台');
  assert.equal(rowOf(c, A).name, '  門口\n那台  ');
  c.rename(A.id, '一二三四五六七八九十一二三四五六七八九十多出來的');
  assert.equal(sync(c, A).name, '一二三四五六七八九十一二三四五六七八九十');
  c.rename(A.id, '');
  assert.equal(sync(c, A).name, '裝置');
  assert.equal(hello(c, A).name, '裝置');
  assert.equal(rowOf(c, A).name, '');
});

test('裝置不能自己改名：小程式沒有這個動作，名稱只有擁有人能在試算表改', () => {
  const c = cloud();
  admitted(c, named(A, '櫃台平板'));
  join(c, named(B, '我的手機'));
  const before = c.writes.length;
  // 已核准的、等待中的、沒申請過的，送「改名」都一樣被拒絕。
  assert.deepEqual(rename(c, A, '自己改'), { ok: false, error: 'request' });
  assert.deepEqual(rename(c, B, '自己改'), { ok: false, error: 'request' });
  assert.deepEqual(rename(c, C, '自己改'), { ok: false, error: 'request' });
  assert.equal(c.writes.length, before, '裝置分頁一格都沒被動到');
  assert.equal(rowOf(c, A).name, '櫃台平板');
  assert.equal(rowOf(c, B).name, '我的手機');
  // 申請、詢問、同步裡夾帶新名稱也沒用：已經有名稱的列不會被蓋掉。
  join(c, named(A, '夾帶'));
  hello(c, named(A, '夾帶'));
  ask(c, 'sync', named(A, '夾帶'), { docs: [], since: 0, name: '夾帶' });
  assert.equal(rowOf(c, A).name, '櫃台平板');
  assert.equal(sync(c, A).name, '櫃台平板');
});

test('第 1 版的請求：拒絕並告知要用第 2 版，什麼都不寫', () => {
  const c = cloud();
  assert.deepEqual(c.handle({ v: 1, key: KEY, op: 'hello', device: { id: A.id } }), { ok: false, error: 'request', need: 2 });
  assert.deepEqual(c.handle({ v: 1, key: KEY, op: 'sync', device: { id: A.id }, since: 0, docs: [productDoc(TOTE)] }), { ok: false, error: 'request', need: 2 });
  assert.equal(c.devices.length, 0);
  assert.equal(c.rows.length, 0);
});

test('格式不對的請求：版本、動作、識別碼、裝置密碼', () => {
  const c = cloud();
  assert.deepEqual(c.handle({ v: 3, op: 'join', device: A, invite: KEY }), { ok: false, error: 'request' });
  assert.deepEqual(c.handle({ op: 'join', device: A, invite: KEY }), { ok: false, error: 'request' });
  assert.deepEqual(join(c, undefined), { ok: false, error: 'request' });
  assert.deepEqual(ask(c, 'other', A, { invite: KEY }), { ok: false, error: 'request' });
  assert.deepEqual(join(c, { id: 'short', secret: A.secret }), { ok: false, error: 'request' });
  assert.deepEqual(join(c, { id: 'has space 0001', secret: A.secret }), { ok: false, error: 'request' });
  assert.deepEqual(join(c, { id: A.id }), { ok: false, error: 'request' });
  assert.deepEqual(join(c, { id: A.id, secret: 'tooshort' }), { ok: false, error: 'request' });
  assert.deepEqual(join(c, { id: A.id, secret: 'has space'.repeat(6) }), { ok: false, error: 'request' });
  assert.deepEqual(c.handle(null), { ok: false, error: 'request' });
  assert.equal(c.devices.length, 0);
});

test('測試用的請求紀錄裡不留連結碼與裝置密碼', () => {
  const c = cloud();
  join(c, A);
  c.approve(A.id);
  sync(c, A);
  const text = JSON.stringify(c.calls);
  assert.ok(text.indexOf(KEY) < 0);
  assert.ok(text.indexOf(A.secret) < 0);
  assert.equal(c.calls.length, 2);
  assert.equal(c.calls[0].op, 'join');
  assert.equal(c.calls[0].device.id, A.id);
});
