import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCloud, gs } from './mock-cloud.mjs';
import { deviceCode, isDoc, productDoc, saleDoc, tombDoc, settingDoc, stockDoc } from '../js/sync-core.js';
import { uid } from '../js/core.js';

const KEY = 'testkeyTESTKEY0123456789';
const A = { id: 'deviceaaaa0001', secret: 'a'.repeat(43) };
const B = { id: 'devicebbbb0002', secret: 'b'.repeat(43) };

// 這個檔測的是「核准之後」的資料收發，所以雲端設成一申請就當作擁有人已經打勾。
// 申請、等待、核准、取消的規則在 tests/approve.test.mjs。
function cloud() {
  let t = 1000000;
  return createCloud({ key: KEY, now: () => (t += 1000), approve: 'auto' });
}

function hello(c, device) {
  return c.handle({ v: 2, invite: KEY, op: 'join', device: device });
}

function sync(c, device, docs, since, limit) {
  const req = { v: 2, op: 'sync', device: device, since: since === undefined ? 0 : since };
  if (docs) req.docs = docs;
  if (limit !== undefined) req.limit = limit;
  return c.handle(req);
}

const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, stock: 5, createdAt: 1, updatedAt: 9 };
const SALE = { id: 's1', no: '20261229-A0001', time: 1000, day: '2026-12-29', total: 350, qty: 1, voided: false, voidedAt: null, items: [{ productId: 'a', name: '帆布提袋', price: 350, qty: 1, subtotal: 350 }] };

// ---------- 核對 ----------

test('連結碼不對：不能申請；沒申請過的裝置帶著連結碼也不能直接同步，什麼都不寫', () => {
  const c = cloud();
  assert.deepEqual(c.handle({ v: 2, invite: 'wrong', op: 'join', device: A }), { ok: false, error: 'invite' });
  assert.deepEqual(c.handle({ v: 2, op: 'join', device: A }), { ok: false, error: 'invite' });
  assert.deepEqual(c.handle({ v: 2, invite: KEY, op: 'sync', device: A, since: 0, docs: [productDoc(TOTE)] }), { ok: false, error: 'device' });
  assert.equal(c.rows.length, 0);
  assert.equal(c.devices.length, 0);
});

test('格式不對的請求：版本、動作、裝置識別碼', () => {
  const c = cloud();
  assert.deepEqual(c.handle({ v: 3, invite: KEY, op: 'join', device: A }), { ok: false, error: 'request' });
  assert.deepEqual(c.handle({ v: 2, invite: KEY, op: 'other', device: A }), { ok: false, error: 'request' });
  assert.deepEqual(c.handle({ v: 2, invite: KEY, op: 'join' }), { ok: false, error: 'request' });
  assert.deepEqual(c.handle({ v: 2, invite: KEY, op: 'join', device: { id: 'short', secret: A.secret } }), { ok: false, error: 'request' });
  assert.deepEqual(c.handle({ v: 2, invite: KEY, op: 'join', device: { id: 'has space 0001', secret: A.secret } }), { ok: false, error: 'request' });
  assert.deepEqual(gs.handleRequest(null, { invite: KEY }), { ok: false, error: 'request' });
  assert.equal(c.devices.length, 0);
});

test('裝置識別碼的第一個字只收英文或數字（開頭是 - 或 _ 的不收：寫進試算表時 - 開頭可能被當成算式）', () => {
  const c = cloud();
  ['-deviceaaaa0001', '_deviceaaaa0001', '--------', '-12345678'].forEach((id) => {
    ['join', 'hello', 'sync', 'invite'].forEach((op) => {
      assert.deepEqual(c.handle({ v: 2, invite: KEY, op: op, device: { id: id, secret: A.secret } }), { ok: false, error: 'request' }, op + ' ' + id);
    });
  });
  assert.equal(c.devices.length, 0, '一列都沒有寫');
  // 中間有 - 或 _ 的照常（例如 device-aaaa0001）；長度的上下限和以前一樣（8 到 64 個字）。
  assert.equal(c.handle({ v: 2, invite: KEY, op: 'join', device: { id: 'device-aaaa_0001', secret: A.secret }, name: '櫃台' }).ok, true);
  assert.equal(c.handle({ v: 2, invite: KEY, op: 'join', device: { id: 'a2345678', secret: B.secret }, name: '八個字' }).ok, true);
  assert.equal(c.handle({ v: 2, invite: KEY, op: 'join', device: { id: 'a' + '1'.repeat(63), secret: 'c'.repeat(43) }, name: '六十四個字' }).ok, true);
  assert.equal(c.handle({ v: 2, invite: KEY, op: 'join', device: { id: 'a234567', secret: 'd'.repeat(43) }, name: '七個字' }).error, 'request');
  assert.equal(c.handle({ v: 2, invite: KEY, op: 'join', device: { id: 'a' + '1'.repeat(64), secret: 'e'.repeat(43) }, name: '六十五個字' }).error, 'request');
  assert.equal(c.devices.length, 3);
});

// ---------- 登記裝置 ----------

test('申請並核准：依序配裝置編號與代號；同一台再問一次不變', () => {
  const c = cloud();
  const first = hello(c, A);
  assert.equal(first.ok, true);
  assert.deepEqual(first.device, { no: 1, code: 'A' });
  assert.equal(first.rev, 0);
  assert.ok(Number.isInteger(first.time));
  assert.deepEqual(hello(c, B).device, { no: 2, code: 'B' });
  assert.deepEqual(hello(c, A).device, { no: 1, code: 'A' });
  assert.equal(c.devices.length, 2);
});

test('沒申請過的裝置不能同步', () => {
  const c = cloud();
  assert.deepEqual(sync(c, A, [productDoc(TOTE)]), { ok: false, error: 'device' });
  assert.equal(c.rows.length, 0);
});

// ---------- 加列與讀列 ----------

test('sync：把資料加在最後，流水號遞增；回傳的資料含自己剛傳的，並標上流水號與裝置代號', () => {
  const c = cloud();
  hello(c, A);
  hello(c, B);
  const out = sync(c, A, [productDoc(TOTE), saleDoc(SALE)]);
  assert.equal(out.ok, true);
  assert.equal(out.rev, 2);
  assert.equal(out.more, false);
  assert.deepEqual(out.docs.map((d) => [d.r, d.dev, d.k, d.i, d.a]), [[1, 'A', 'product', 'a', 9], [2, 'A', 'sale', 's1', 1000]]);
  assert.deepEqual(out.docs[0].v, productDoc(TOTE).v);
  assert.deepEqual(out.docs[1].v, SALE);
  assert.equal(out.docs[0].s, '帆布提袋 $350');

  const more = sync(c, B, [tombDoc('product', 'a', 50)]);
  assert.equal(more.rev, 3);
  assert.deepEqual(more.docs.map((d) => d.r), [1, 2, 3]);
  assert.deepEqual(more.docs[2], { r: 3, dev: 'B', k: 'product', i: 'a', a: 50, d: 1, s: '已刪除' });
  assert.equal(c.rows.length, 3);
});

test('sync：沒有東西要上傳時只讀；since 之後才回傳', () => {
  const c = cloud();
  hello(c, A);
  sync(c, A, [productDoc(TOTE), saleDoc(SALE), settingDoc('shopName', '小店', 77)]);
  const out = sync(c, A, undefined, 2);
  assert.deepEqual(out.docs.map((d) => d.r), [3]);
  assert.deepEqual(out.docs[0].v, { value: '小店' });
  assert.equal(out.rev, 3);
  assert.deepEqual(sync(c, A, [], 3).docs, []);
  assert.equal(c.rows.length, 3);
});

test('sync：一次讀不完時分批，more 表示後面還有', () => {
  const c = cloud();
  hello(c, A);
  const docs = [];
  for (let n = 1; n <= 7; n++) docs.push(settingDoc('shopName', '店' + n, n));
  sync(c, A, docs);
  const p1 = sync(c, A, undefined, 0, 3);
  assert.deepEqual(p1.docs.map((d) => d.r), [1, 2, 3]);
  assert.equal(p1.more, true);
  assert.equal(p1.rev, 7);
  const p2 = sync(c, A, undefined, 3, 3);
  assert.deepEqual(p2.docs.map((d) => d.r), [4, 5, 6]);
  assert.equal(p2.more, true);
  const p3 = sync(c, A, undefined, 6, 3);
  assert.deepEqual(p3.docs.map((d) => d.r), [7]);
  assert.equal(p3.more, false);
});

test('sync：limit 最多 500，沒給或亂給就用 500', () => {
  const c = cloud();
  hello(c, A);
  for (let batch = 0; batch < 6; batch++) {
    const docs = [];
    for (let n = 0; n < 100; n++) docs.push(settingDoc('shopName', 'x', batch * 100 + n + 1));
    sync(c, A, docs, 600);
  }
  assert.equal(c.rows.length, 600);
  assert.equal(sync(c, A, undefined, 0).docs.length, 500);
  assert.equal(sync(c, A, undefined, 0, 9999).docs.length, 500);
  assert.equal(sync(c, A, undefined, 0, -5).docs.length, 500);
  assert.equal(sync(c, A, undefined, 0, 'x').docs.length, 500);
});

test('sync：有一份資料形狀不對就整批拒絕，一列都不加', () => {
  const c = cloud();
  hello(c, A);
  assert.deepEqual(sync(c, A, [productDoc(TOTE), { k: 'nope', i: 'x', a: 1, v: {} }]), { ok: false, error: 'request' });
  assert.deepEqual(sync(c, A, [{ k: 'product', i: 'a', a: 1 }]), { ok: false, error: 'request' });
  assert.deepEqual(sync(c, A, 'not-a-list'), { ok: false, error: 'request' });
  assert.equal(c.rows.length, 0);
});

test('sync：一次超過 100 份、since 不是非負整數，都拒絕', () => {
  const c = cloud();
  hello(c, A);
  const many = [];
  for (let n = 1; n <= 101; n++) many.push(settingDoc('shopName', 'x', n));
  assert.deepEqual(sync(c, A, many), { ok: false, error: 'request' });
  assert.deepEqual(sync(c, A, undefined, -1), { ok: false, error: 'request' });
  assert.deepEqual(sync(c, A, undefined, 1.5), { ok: false, error: 'request' });
  assert.deepEqual(c.handle({ v: 2, op: 'sync', device: A }), { ok: false, error: 'request' });
  assert.equal(c.rows.length, 0);
});

// ---------- 一列的格式 ----------

test('很長的內容會分成好幾格存，讀回來一樣；每格不超過 45000 字', () => {
  const c = cloud();
  hello(c, A);
  const long = Object.assign({}, SALE, { note: '長'.repeat(100000) });
  const out = sync(c, A, [saleDoc(long)]);
  assert.equal(out.ok, true);
  assert.deepEqual(out.docs[0].v, long);
  const row = c.rows[0];
  assert.equal(row.length, 13);
  row.slice(8).forEach((cell) => assert.ok(cell.length <= 45000));
  assert.ok(row[8].length === 45000 && row[9].length === 45000 && row[10].length > 0);
});

test('內容長到五格都放不下：拒絕', () => {
  const c = cloud();
  hello(c, A);
  const huge = Object.assign({}, SALE, { note: 'x'.repeat(225001) });
  assert.deepEqual(sync(c, A, [saleDoc(huge)]), { ok: false, error: 'request' });
  assert.equal(c.rows.length, 0);
});

test('log 的「時間」欄：用環境給的當地時間寫法（env.logTime），不是結尾有 Z 的世界標準時間', () => {
  const c = createCloud({ key: KEY, now: () => 1798694520280, approve: 'auto' });   // 2026-12-31T05:22:00.280Z
  hello(c, A);
  assert.equal(sync(c, A, [productDoc(TOTE), productDoc(Object.assign({}, TOTE, { id: 'b' }))]).ok, true);
  // 測試用的雲端把「當地」當成世界標準時間；寫法是「年-月-日 時:分:秒」。同一批的每一列時間一樣。
  assert.deepEqual(c.rows.map((row) => row[1]), ['2026-12-31 05:22:00', '2026-12-31 05:22:00']);
});

test('docToRow 與 rowToDoc：來回一致（一般、刪除、沒有摘要）', () => {
  const time = '2026-12-29T04:00:00.000Z';
  const samples = [productDoc(TOTE), stockDoc('a', { base: null, baseAt: 5 }), tombDoc('promo', 'p1', 8), { k: 'setting', i: 'shopName', a: 3, v: { value: '=1+1' } }];
  samples.forEach((doc, n) => {
    const row = gs.docToRow(n + 1, time, 'B', doc).map(String);
    assert.equal(row.length, 13);
    assert.equal(row[0], String(n + 1));
    assert.equal(row[1], time);
    assert.equal(row[2], 'B');
    assert.deepEqual(gs.rowToDoc(row), Object.assign({ r: n + 1, dev: 'B' }, doc));
  });
});

test('分格時，後面幾格的第一個字避開 = + - @ 和單引號（試算表可能把它當公式），讀回來內容不變', () => {
  const risky = ['=', '+', '-', '@', "'"];
  risky.forEach((ch) => {
    // 讓第 45000 個字剛好是危險的字，而且後面連著好幾個
    const note = 'a'.repeat(44980) + ch.repeat(40) + '尾'.repeat(60000);
    const doc = { k: 'sale', i: 's9', a: 5, v: { id: 's9', note: note } };
    const row = gs.docToRow(1, 't', 'A', doc).map(String);
    const cells = row.slice(8);
    cells.forEach((cell) => assert.ok(cell.length <= 45000, '每格不超過 45000 字'));
    cells.slice(1).forEach((cell, n) => {
      if (cell !== '') assert.equal(risky.indexOf(cell.charAt(0)), -1, '第 ' + (n + 2) + ' 格的開頭是「' + cell.charAt(0) + '」');
    });
    assert.equal(cells.join(''), JSON.stringify(doc.v));
    assert.deepEqual(gs.rowToDoc(row).v, doc.v);
  });
});

test('一整格以上都是危險的字（連續 45000 個以上的 = + - @ 單引號）：找不到安全的切點就整份不收，不會有哪一格用這些字開頭', () => {
  const risky = ['=', '+', '-', '@', "'"];
  // 前面墊幾個字（讓這一串落在不同的位置）、這一串有多長。
  const shapes = [];
  [0, 1, 7, 44990, 44999, 45000, 45001].forEach((pad) => {
    [44999, 45000, 45001, 45002, 50000, 89999, 90000, 90001, 135000].forEach((run) => shapes.push([pad, run]));
  });
  let refused = 0;
  let kept = 0;
  risky.forEach((ch) => {
    shapes.forEach(([pad, run]) => {
      const doc = { k: 'sale', i: 's9', a: 5, v: { n: 'a'.repeat(pad) + ch.repeat(run) + '尾' } };
      const row = gs.docToRow(1, 't', 'A', doc);
      const what = '「' + ch + '」前面 ' + pad + ' 個字、連續 ' + run + ' 個';
      if (row === null) {
        refused += 1;
        return;
      }
      kept += 1;
      const cells = row.slice(8).map(String);
      assert.equal(cells[0].charAt(0), '{', what);
      cells.forEach((cell, n) => {
        assert.ok(cell.length <= 45000, what + '：每格不超過 45000 字');
        if (cell !== '') assert.equal(risky.indexOf(cell.charAt(0)), -1, what + '：第 ' + (n + 1) + ' 格的開頭是「' + cell.charAt(0) + '」');
      });
      assert.equal(cells.join(''), JSON.stringify(doc.v), what);
    });
  });
  // 兩種結果都要出現過：短一點的（切點挪得開）照收，一整格都是的不收。
  assert.ok(refused > 0 && kept > 0, '不收 ' + refused + '、照收 ' + kept);
  // 混著用也一樣（每個字都是危險的字，只是不同的字）。
  const mixed = { k: 'sale', i: 's9', a: 5, v: { n: "=+-@'".repeat(9000) + '尾' } };
  assert.equal(gs.docToRow(1, 't', 'A', mixed), null);
});

test('同步送來「一整格以上都是危險的字」的資料：整批不收（和放不下的一樣），一列都不寫', () => {
  const c = cloud();
  hello(c, A);
  const before = c.rows.length;
  ['=', '+', '-', '@', "'"].forEach((ch) => {
    const bad = { k: 'sale', i: 's2', a: 6, v: { n: ch.repeat(45000) } };
    assert.deepEqual(sync(c, A, [productDoc(TOTE), bad]), { ok: false, error: 'request' }, ch);
    assert.equal(c.rows.length, before, ch);
  });
  // 少一個就切得開：照收，內容不變。
  const fine = { k: 'sale', i: 's3', a: 7, v: { n: '='.repeat(44990) } };
  const res = sync(c, A, [fine]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.docs[res.docs.length - 1].v, fine.v);
});

test('摘要開頭如果是 = + - @ 或單引號，前面補一個空白，試算表才不會把它當公式', () => {
  const names = ['=SUM(A1:A9)', '+886 門市', '-折扣品', '@店長', "'引號"];
  names.forEach((name) => {
    const row = gs.docToRow(1, 't', 'A', productDoc(Object.assign({}, TOTE, { name: name }))).map(String);
    assert.equal(row[7], ' ' + name + ' $350');
    assert.equal(gs.rowToDoc(row).v.name, name, '商品本身的品名不變');
  });
  assert.equal(gs.docToRow(1, 't', 'A', productDoc(TOTE))[7], '帆布提袋 $350');
});

test('內容剛好放得下與剛好放不下的界線：以實際分格的結果為準', () => {
  const c = cloud();
  hello(c, A);
  const fits = { k: 'sale', i: 's1', a: 5, v: { n: 'x'.repeat(224000) } };
  assert.equal(sync(c, A, [fits]).ok, true);
  // 每一格的切點都要往前挪的情況下，五格放不滿 225000 字：放不下就整批拒絕，不會存一半
  const awkward = { k: 'sale', i: 's2', a: 6, v: { n: ('a'.repeat(44988) + '='.repeat(12)).repeat(5) } };
  const before = c.rows.length;
  const res = sync(c, A, [awkward]);
  if (res.ok) {
    assert.deepEqual(res.docs[res.docs.length - 1].v, awkward.v);
  } else {
    assert.deepEqual(res, { ok: false, error: 'request' });
    assert.equal(c.rows.length, before);
  }
});

test('試算表裡有一列被手動改壞（內容不是完整的 JSON）：那一列標成壞掉，其他列照常給，流水號照位置算', () => {
  const c = cloud();
  hello(c, A);
  sync(c, A, [productDoc(TOTE), saleDoc(SALE), stockDoc('a', { base: 5, baseAt: 9 })]);
  c.rows[1][8] = '{"id":"s1","壞掉';
  c.rows[2][0] = '999';   // 連流水號那一格也被改了
  const out = sync(c, B.id ? (hello(c, B), B) : B, null, 0);
  assert.equal(out.ok, true);
  assert.equal(out.more, false);
  assert.deepEqual(out.docs.map((d) => d.r), [1, 2, 3]);
  assert.equal(out.docs[0].k, 'product');
  assert.deepEqual(out.docs[1], { r: 2, bad: 1 });
  assert.equal(out.docs[2].k, 'stock');
  assert.equal(isDoc(out.docs[1]), false, '裝置會略過這一列');
});

// ---------- 一支小程式服務兩套 App ----------

test('小程式認得兩套 App：POS 與寄賣進銷存，各有自己的連結碼開頭、網址、分頁與資料種類', () => {
  assert.deepEqual(Object.keys(gs.APPS).sort(), ['pos', 'stock']);
  assert.equal(gs.APPS.pos.prefix, 'POS1');
  assert.equal(gs.APPS.pos.url, 'https://jadequarry.github.io/pos/');
  assert.deepEqual([gs.APPS.pos.log, gs.APPS.pos.devices], ['log', 'devices']);
  assert.deepEqual(gs.APPS.pos.kinds, ['product', 'stock', 'sale', 'promo', 'setting']);
  assert.equal(gs.APPS.stock.prefix, 'STK1');
  assert.equal(gs.APPS.stock.url, 'https://jadequarry.github.io/stock/');
  assert.deepEqual([gs.APPS.stock.log, gs.APPS.stock.devices], ['stock-log', 'stock-devices']);
  assert.deepEqual(gs.APPS.stock.kinds, ['item', 'vendor', 'record', 'setting']);
});

test('資料種類照 App 檢查：寄賣進銷存收 item／vendor／record，不收 POS 的 product；POS 反過來', () => {
  const item = { k: 'item', i: 'i1', a: 5, v: { id: 'i1', name: '品項' } };
  const record = { k: 'record', i: 'r1', a: 6, v: { id: 'r1', type: 'in' } };
  const stock = createCloud({ key: KEY, now: () => 1000, app: 'stock', approve: 'auto' });
  hello(stock, A);
  assert.equal(sync(stock, A, [item, record]).ok, true);
  assert.deepEqual(sync(stock, A, [productDoc(TOTE)]), { ok: false, error: 'request' });
  assert.equal(stock.rows.length, 2);
  const pos = cloud();
  hello(pos, A);
  assert.deepEqual(sync(pos, A, [item]), { ok: false, error: 'request' });
  assert.equal(gs.isDocShape(item), false, '沒指定種類清單時用 POS 的');
  assert.equal(gs.isDocShape(item, gs.APPS.stock.kinds), true);
});

// ---------- 資料的編號：開頭不能是會被試算表當成公式的字 ----------

const RISKY = ['=', '+', '-', '@', "'"];

test('資料編號開頭是 = + - @ \' 的不收（每一種資料、連「已刪除」的都一樣）；這些字在中間或結尾沒關係', () => {
  RISKY.forEach((first) => {
    const id = first + 'abc';
    assert.equal(gs.isDocShape({ k: 'product', i: id, a: 1, v: {} }), false, 'product ' + id);
    assert.equal(gs.isDocShape({ k: 'sale', i: id, a: 1, v: {}, s: '摘要' }), false, 'sale ' + id);
    assert.equal(gs.isDocShape({ k: 'stock', i: id, a: 1, v: {} }), false, 'stock ' + id);
    assert.equal(gs.isDocShape({ k: 'promo', i: id, a: 1, v: {} }), false, 'promo ' + id);
    assert.equal(gs.isDocShape({ k: 'setting', i: id, a: 1, v: {} }), false, 'setting ' + id);
    assert.equal(gs.isDocShape({ k: 'product', i: id, a: 1, d: 1 }), false, '已刪除 ' + id);
    assert.equal(gs.isDocShape({ k: 'item', i: id, a: 1, v: {} }, gs.APPS.stock.kinds), false, '寄賣 ' + id);
    assert.equal(gs.isDocShape({ k: 'product', i: first, a: 1, v: {} }), false, '只有那一個字');
    // 不在開頭就沒關係。
    assert.equal(gs.isDocShape({ k: 'product', i: 'a' + first + 'b', a: 1, v: {} }), true, '中間 ' + first);
    assert.equal(gs.isDocShape({ k: 'product', i: 'ab' + first, a: 1, v: {} }), true, '結尾 ' + first);
  });
  // App 與商品表實際產生的編號（英數字）照常；開頭是空白、中文、底線的也照常（不會被當成公式）。
  ['my9abc0001x1y2z3', 'g0123456789abcdef012', 'activePromo', ' 開頭是空白', '中文編號', '_x', '0'].forEach((id) => {
    assert.equal(gs.isDocShape({ k: 'product', i: id, a: 1, v: {} }), true, id);
  });
});

test('同步送來的資料裡有一份編號開頭是 =：整批都不收，一列都不寫', () => {
  RISKY.forEach((first) => {
    const c = cloud();
    hello(c, A);
    const bad = { k: 'product', i: first + 'SUM(1,2)', a: 5, v: { id: first + 'SUM(1,2)', name: '壞的' }, s: '壞的 $1' };
    assert.deepEqual(sync(c, A, [productDoc(TOTE), bad]), { ok: false, error: 'request' }, first);
    assert.deepEqual(sync(c, A, [bad]), { ok: false, error: 'request' }, first);
    assert.deepEqual(sync(c, A, [{ k: 'product', i: first + 'x', a: 5, d: 1, s: '已刪除' }]), { ok: false, error: 'request' }, first + '（已刪除）');
    assert.equal(c.rows.length, 0);
    // 好的那一份單獨送就收。
    assert.equal(sync(c, A, [productDoc(TOTE)]).ok, true);
    assert.equal(c.rows.length, 1);
  });
});

test('這一條規則只在小程式這一邊（它才會把編號寫進試算表）；App 自己的檢查沒有這一條，App 也不會產生這種編號', () => {
  const odd = { k: 'product', i: '=x', a: 1, v: {} };
  assert.equal(isDoc(odd), true, 'App 這一邊照舊');
  assert.equal(gs.isDocShape(odd), false, '小程式不收');
  // App 產生編號的方式：全部是小寫英文與數字。
  for (let n = 0; n < 200; n++) assert.match(uid(), /^[0-9a-z]+$/);
});

// ---------- 和裝置端的規則一致 ----------

test('小程式的裝置代號算法和裝置端相同', () => {
  for (let no = 1; no <= 800; no++) assert.equal(gs.deviceCodeOf(no), deviceCode(no));
});

test('小程式的形狀檢查和裝置端相同', () => {
  const samples = [
    productDoc(TOTE), saleDoc(SALE), tombDoc('product', 'a', 1), settingDoc('activePromo', null, 2), stockDoc('a', { base: 3, baseAt: 4 }),
    null, {}, [], 'x', { k: 'x', i: 'a', a: 1, v: {} }, { k: 'sale', i: '', a: 1, v: {} }, { k: 'sale', i: 'a', a: 0, v: {} },
    { k: 'sale', i: 'a', a: 1.5, v: {} }, { k: 'sale', i: 'a', a: 1, d: 0, v: {} }, { k: 'sale', i: 'a', a: 1 }, { k: 'sale', i: 'a', a: 1, v: [] },
    { k: 'sale', i: 'a', a: 1, v: {}, s: 5 }, { k: 'sale', i: 'a', a: 1, d: 1 }
  ];
  samples.forEach((s, n) => assert.equal(gs.isDocShape(s), isDoc(s), '第 ' + n + ' 個'));
});
