// 編號的檢查（Google 這一邊）：不管裝置送什麼來，試算表裡都不會出現公式。
// 試算表會把 = 開頭的字當成公式，就算那一格設成純文字格式也一樣（2026-12-31 在真的 Google 上演練時看到的；
// 假的 Google 環境 tests/gas-fake.mjs 照這個行為做）。小程式的做法：給人看的字（摘要、名稱）開頭補一個空白；
// 資料內容切格時不讓任何一格用這些字開頭；編號不能補空白（要原樣對得上），所以開頭是這些字的直接不收。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScript } from './gas-fake.mjs';

const D1 = { id: 'device-aaaaaaaa', secret: 'a'.repeat(43) };
const RISKY = ['=', '+', '-', '@', "'"];
const ask = (g, body) => g.post(Object.assign({ v: 2 }, body)).json;
const sync = (g, extra) => ask(g, Object.assign({ op: 'sync', device: D1, since: 0, limit: 1 }, extra || {}));
const TOTE = { id: 'a', barcode: '4710000000001', name: '帆布提袋', category: '提袋', price: 350, promoId: null, createdAt: 1, updatedAt: 100 };
const productDoc = (p) => ({ k: 'product', i: p.id, a: p.updatedAt, v: p, s: p.name + ' $' + p.price });
// 整份試算表裡被當成公式的格子（分頁 → 格子）。
const formulas = (g) => {
  const out = {};
  Object.keys(g.sheets).forEach((name) => { if (Object.keys(g.sheets[name].formulas).length > 0) out[name] = g.sheets[name].formulas; });
  return out;
};

function ready() {
  const g = loadScript();
  g.api.setup();
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  Object.assign(g.sheets['裝置-POS'].cells.find((r, n) => n > 0 && r[9] === D1.id), { 0: true, 3: '管理' });
  assert.equal(sync(g, { docs: [productDoc(TOTE)] }).ok, true);
  return g;
}

test('資料編號開頭是 = + - @ \' 的：整批不收，log 一列都沒多，試算表裡沒有公式', () => {
  RISKY.forEach((first) => {
    const g = ready();
    const rows = g.sheets.log.cells.length;
    const bad = { k: 'product', i: first + 'IMPORTDATA("http://example.invalid")', a: 200, v: { id: 'x', name: '壞的', price: 1 }, s: '壞的 $1' };
    assert.deepEqual(sync(g, { docs: [productDoc(Object.assign({}, TOTE, { updatedAt: 300, price: 400 })), bad] }), { ok: false, error: 'request' }, first);
    assert.equal(g.sheets.log.cells.length, rows, first + '：沒有寫進 log');
    assert.deepEqual(formulas(g), {}, first + '：沒有公式');
    assert.equal(g.lock.held, 0);
    // 這不是程式出錯，是不合格式的請求：不進「問題紀錄」。
    assert.equal(g.sheets['問題紀錄'], undefined);
    // 那一台之後送正常的資料照常。
    assert.equal(sync(g, { docs: [productDoc(Object.assign({}, TOTE, { updatedAt: 300, price: 400 }))] }).ok, true);
  });
});

test('寄賣進銷存那一套也一樣', () => {
  const g = ready();
  assert.equal(ask(g, { op: 'join', app: 'stock', invite: g.props.KEY, device: D1, name: '櫃台' }).ok, true);
  g.sheets['裝置-寄賣'].cells.find((r, n) => n > 0 && r[8] === D1.id)[0] = true;
  const bad = { k: 'item', i: '=1+1', a: 100, s: '品項', v: { id: '=1+1', name: '品項' } };
  assert.deepEqual(ask(g, { op: 'sync', app: 'stock', device: D1, since: 0, docs: [bad] }), { ok: false, error: 'request' });
  assert.equal(g.sheets['stock-log'].cells.length, 1);
  assert.deepEqual(formulas(g), {});
});

test('申請連結：裝置識別碼開頭是 - 或 _ 的不收，裝置分頁一列都沒多', () => {
  const g = ready();
  const rows = g.sheets['裝置-POS'].cells.length;
  ['-A1-B2-C3-D4', '_abcdefgh', '-12345678'].forEach((id) => {
    assert.deepEqual(ask(g, { op: 'join', invite: g.props.KEY, device: { id: id, secret: 'b'.repeat(43) }, name: '平板' }), { ok: false, error: 'request' }, id);
  });
  assert.equal(g.sheets['裝置-POS'].cells.length, rows);
  assert.deepEqual(formulas(g), {});
});

test('不管裝置送什麼（名稱、摘要、內容、編號都用 = 開頭或夾著 =）：收下來的都還是字，整份試算表沒有任何一格變成公式', () => {
  const g = ready();
  // 裝置名稱是 = 開頭：補空白之後照收。
  assert.equal(ask(g, { op: 'join', invite: g.props.KEY, device: { id: 'device-bbbbbbbb', secret: 'b'.repeat(43) }, name: '=HYPERLINK("http://example.invalid","點我")' }).ok, true);
  // 商品的品名、條碼、分類、摘要都是 = 開頭；內容裡到處是 =。編號是正常的。
  const nasty = { id: 'n1', barcode: '=1+1', name: '=SUM(A1:A9)', category: '+分類', price: 5, promoId: null, createdAt: 1, updatedAt: 500, note: '=' .repeat(50) };
  assert.equal(sync(g, { docs: [{ k: 'product', i: 'n1', a: 500, v: nasty, s: '=SUM(A1:A9) $5' }] }).ok, true);
  // 編號中間有 = 的照收。
  assert.equal(sync(g, { docs: [{ k: 'product', i: 'a=b', a: 600, v: Object.assign({}, TOTE, { id: 'a=b', updatedAt: 600 }), s: '帆布提袋 $350' }] }).ok, true);
  // 畫出商品表（品名、條碼、分類會寫進格子）。
  g.api.productsRefresh();
  assert.deepEqual(formulas(g), {}, '沒有公式');
  // 別台收得到，內容一字不差。
  const got = sync(g, { since: 0, limit: 200 }).docs;
  const back = got.find((doc) => doc.i === 'n1');
  assert.deepEqual(back.v, nasty);
  assert.ok(got.some((doc) => doc.i === 'a=b'));
});

test('內容裡有一整格以上的 =（連續 45000 個以上）：整批不收，試算表裡沒有公式；短一點的照收，也沒有公式', () => {
  [45000, 45001, 50000, 90000].forEach((run) => {
    [0, 1, 44995].forEach((pad) => {
      const g = ready();
      const rows = g.sheets.log.cells.length;
      const bad = { k: 'sale', i: 's1', a: 900, s: 's1 $1', v: { id: 's1', n: 'a'.repeat(pad) + '='.repeat(run) } };
      const res = sync(g, { docs: [bad] });
      const what = '前面 ' + pad + ' 個字、連續 ' + run + ' 個';
      assert.deepEqual(formulas(g), {}, what + '：沒有公式');
      if (res.ok) {
        // 收下來的（切點挪得開）：內容一字不差。
        assert.deepEqual(sync(g, { since: 0, limit: 200 }).docs.find((doc) => doc.i === 's1').v, bad.v, what);
      } else {
        assert.deepEqual(res, { ok: false, error: 'request' }, what);
        assert.equal(g.sheets.log.cells.length, rows, what + '：沒有寫進 log');
      }
      assert.equal(g.lock.held, 0);
    });
  });
});
