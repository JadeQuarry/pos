import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocator, STALE_MS } from '../js/geo.js';

// 假的瀏覽器定位：記下註冊了哪些追蹤，測試再手動送位置或錯誤進去。
function fakeGeo() {
  const geo = {
    watches: {},
    nextId: 1,
    watchPosition(ok, err, options) {
      const id = geo.nextId++;
      geo.watches[id] = { ok: ok, err: err, options: options };
      return id;
    },
    clearWatch(id) { delete geo.watches[id]; },
    count() { return Object.keys(geo.watches).length; },
    only() {
      const ids = Object.keys(geo.watches);
      assert.equal(ids.length, 1, '應該剛好有一個追蹤');
      return geo.watches[ids[0]];
    },
    send(lat, lng, acc) { geo.only().ok({ coords: { latitude: lat, longitude: lng, accuracy: acc }, timestamp: 1 }); },
    fail(code) { geo.only().err({ code: code, message: 'x' }); }
  };
  return geo;
}

function setup() {
  const geo = fakeGeo();
  const clock = { now: 1000000 };
  const locator = createLocator(geo, { now: () => clock.now });
  return { geo: geo, clock: clock, locator: locator };
}

test('還沒打開時：狀態是關閉，沒有位置', () => {
  const { geo, locator } = setup();
  assert.equal(locator.status(), 'off');
  assert.equal(locator.current(), null);
  assert.equal(geo.count(), 0);
});

test('裝置或瀏覽器不支援定位', () => {
  const locator = createLocator(null);
  locator.start();
  assert.equal(locator.status(), 'unsupported');
  assert.equal(locator.current(), null);
  locator.pause();
  locator.resume();
  assert.equal(locator.status(), 'unsupported');
  locator.stop();
  assert.equal(locator.status(), 'off');
});

test('start：開始追蹤，要求高精確度；重複 start 不會多註冊', () => {
  const { geo, locator } = setup();
  locator.start();
  assert.equal(locator.status(), 'searching');
  assert.equal(geo.only().options.enableHighAccuracy, true);
  locator.start();
  assert.equal(geo.count(), 1);
});

test('收到位置：狀態變成已定位，位置四捨五入到小數 6 位、誤差取整數', () => {
  const { geo, locator } = setup();
  let changes = 0;
  locator.onChange(() => { changes += 1; });
  locator.start();
  const afterStart = changes;
  geo.send(24.1234567, 120.7654321, 12.4);
  assert.equal(locator.status(), 'ok');
  assert.deepEqual(locator.current(), { lat: 24.123457, lng: 120.765432, acc: 12 });
  assert.ok(changes > afterStart, '有新位置要通知畫面');
});

test('current 回傳的是複本，改它不影響下一次', () => {
  const { geo, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  locator.current().lat = 0;
  assert.deepEqual(locator.current(), { lat: 24.1, lng: 120.6, acc: 8 });
});

test('位置更新時用最新的', () => {
  const { geo, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  geo.send(24.2, 120.7, 15);
  assert.deepEqual(locator.current(), { lat: 24.2, lng: 120.7, acc: 15 });
});

test('收到不合理的座標時不採用，保留原本的', () => {
  const { geo, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  geo.send(NaN, 120.7, 15);
  assert.deepEqual(locator.current(), { lat: 24.1, lng: 120.6, acc: 8 });
});

test('使用者不允許定位：狀態變成未允許，停止追蹤，沒有位置', () => {
  const { geo, locator } = setup();
  let changes = 0;
  locator.onChange(() => { changes += 1; });
  locator.start();
  geo.send(24.1, 120.6, 8);
  const before = changes;
  geo.fail(1);
  assert.equal(locator.status(), 'denied');
  assert.equal(locator.current(), null);
  assert.equal(geo.count(), 0);
  assert.ok(changes > before);
});

test('暫時收不到訊號：還沒定到位就繼續找；已經定到位就留著原本的位置', () => {
  const { geo, locator } = setup();
  locator.start();
  geo.fail(2);
  assert.equal(locator.status(), 'searching');
  geo.fail(3);
  assert.equal(locator.status(), 'searching');
  assert.equal(geo.count(), 1);
  geo.send(24.1, 120.6, 8);
  geo.fail(3);
  assert.equal(locator.status(), 'ok');
  assert.deepEqual(locator.current(), { lat: 24.1, lng: 120.6, acc: 8 });
});

test('一直收不到新位置，而原本的位置已經超過兩分鐘：不再使用舊位置，回到定位中；收到新位置就恢復', () => {
  const { geo, clock, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  let changes = 0;
  locator.onChange(() => { changes += 1; });

  // 剛好兩分鐘：還可以用
  clock.now += STALE_MS;
  geo.fail(3);
  assert.equal(locator.status(), 'ok');
  assert.deepEqual(locator.current(), { lat: 24.1, lng: 120.6, acc: 8 });
  assert.equal(changes, 0);

  // 超過兩分鐘還是收不到：裝置可能已經移動，舊位置不能再當成「當下的位置」
  clock.now += 1;
  geo.fail(2);
  assert.equal(locator.current(), null);
  assert.equal(locator.status(), 'searching');
  assert.equal(changes, 1);
  assert.equal(geo.count(), 1, '追蹤要繼續，不能停');

  geo.send(24.2, 120.7, 20);
  assert.equal(locator.status(), 'ok');
  assert.deepEqual(locator.current(), { lat: 24.2, lng: 120.7, acc: 20 });
});

test('stop：停止追蹤，狀態回到關閉，位置清掉', () => {
  const { geo, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  locator.stop();
  assert.equal(locator.status(), 'off');
  assert.equal(locator.current(), null);
  assert.equal(geo.count(), 0);
});

test('被拒絕之後再 start 會重新詢問', () => {
  const { geo, locator } = setup();
  locator.start();
  geo.fail(1);
  locator.start();
  assert.equal(locator.status(), 'searching');
  assert.equal(geo.count(), 1);
});

test('pause／resume：App 到背景時停止追蹤但留著位置，回來時位置還新就繼續用', () => {
  const { geo, clock, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  locator.pause();
  assert.equal(geo.count(), 0);
  assert.deepEqual(locator.current(), { lat: 24.1, lng: 120.6, acc: 8 });
  clock.now += STALE_MS - 1;
  locator.resume();
  assert.equal(geo.count(), 1);
  assert.equal(locator.status(), 'ok');
  assert.deepEqual(locator.current(), { lat: 24.1, lng: 120.6, acc: 8 });
});

test('resume 時位置已經超過兩分鐘：丟掉舊位置，重新找', () => {
  const { geo, clock, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  locator.pause();
  clock.now += STALE_MS + 1;
  locator.resume();
  assert.equal(locator.status(), 'searching');
  assert.equal(locator.current(), null);
  geo.send(25.0, 121.5, 20);
  assert.deepEqual(locator.current(), { lat: 25, lng: 121.5, acc: 20 });
});

test('在前景一直開著時，位置不會因為時間久了就被丟掉（沒移動就不會有新的回報）', () => {
  const { geo, clock, locator } = setup();
  locator.start();
  geo.send(24.1, 120.6, 8);
  clock.now += STALE_MS * 10;
  assert.deepEqual(locator.current(), { lat: 24.1, lng: 120.6, acc: 8 });
});

test('關著的時候 pause／resume 不會開始追蹤', () => {
  const { geo, locator } = setup();
  locator.pause();
  locator.resume();
  assert.equal(geo.count(), 0);
  assert.equal(locator.status(), 'off');
});

test('被拒絕之後 resume 不會自己再去問', () => {
  const { geo, locator } = setup();
  locator.start();
  geo.fail(1);
  locator.pause();
  locator.resume();
  assert.equal(geo.count(), 0);
  assert.equal(locator.status(), 'denied');
});

test('重複 pause 或沒 pause 就 resume 都不會多註冊', () => {
  const { geo, locator } = setup();
  locator.start();
  locator.resume();
  assert.equal(geo.count(), 1);
  locator.pause();
  locator.pause();
  locator.resume();
  locator.resume();
  assert.equal(geo.count(), 1);
});

test('瀏覽器的定位功能本身丟出錯誤時，當成不支援，不讓程式壞掉', () => {
  const broken = { watchPosition() { throw new Error('blocked'); }, clearWatch() {} };
  const locator = createLocator(broken);
  locator.start();
  assert.equal(locator.status(), 'unsupported');
  assert.equal(locator.current(), null);
});
