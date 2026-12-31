// 同一支手機開好幾個畫面時，讓它們一次只有一個在連雲端：用瀏覽器的 Web Locks（js/sync-core.js 的 lockWith）。
// 這個鎖只是為了排隊；它本身出任何狀況（瀏覽器沒有、不讓用、等太久）都不能讓同步停擺，也不能讓同一件事做兩次。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockWith } from '../js/sync-core.js';

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms || 0));

// 假的 Web Locks：一次只讓一個進去；options.signal 被取消時，還在排隊的會被拒絕。
function fakeLocks() {
  let busy = false;
  const queue = [];
  const api = { requests: [], granted: 0 };
  const next = () => {
    if (busy || queue.length === 0) return;
    const job = queue.shift();
    if (job.dead) { next(); return; }
    busy = true;
    api.granted += 1;
    Promise.resolve().then(job.callback).then((value) => { busy = false; job.resolve(value); next(); }, (err) => { busy = false; job.reject(err); next(); });
  };
  api.request = (name, options, callback) => {
    api.requests.push(name);
    return new Promise((resolve, reject) => {
      const job = { callback: callback, resolve: resolve, reject: reject, dead: false };
      if (options && options.signal) {
        options.signal.addEventListener('abort', () => {
          if (queue.indexOf(job) >= 0) { job.dead = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }
        });
      }
      queue.push(job);
      next();
    });
  };
  // 佔住鎖，直到呼叫回傳的函式。
  api.occupy = () => { let free; api.request('x', {}, () => new Promise((resolve) => { free = resolve; })); return () => free(); };
  return api;
}

test('瀏覽器沒有 Web Locks：直接做', async () => {
  for (const locks of [undefined, null, {}, { request: 'no' }]) {
    const lock = lockWith(locks, 'pos-sync', 50);
    assert.equal(await lock(async () => 'done'), 'done');
  }
});

test('有 Web Locks：用指定的名稱排隊，一次只有一個在做，結果原樣傳回來', async () => {
  const locks = fakeLocks();
  const lock = lockWith(locks, 'pos-sync', 1000);
  const order = [];
  const first = lock(async () => { order.push('1 開始'); await tick(15); order.push('1 結束'); return 'a'; });
  const second = lock(async () => { order.push('2 開始'); return 'b'; });
  assert.deepEqual(await Promise.all([first, second]), ['a', 'b']);
  assert.deepEqual(order, ['1 開始', '1 結束', '2 開始']);
  assert.deepEqual(locks.requests, ['pos-sync', 'pos-sync']);
});

test('輪到之後，做的事自己失敗：錯誤原樣丟出來，而且那件事只做一次', async () => {
  const locks = fakeLocks();
  const lock = lockWith(locks, 'pos-sync', 1000);
  let runs = 0;
  await assert.rejects(() => lock(async () => { runs += 1; throw new Error('連不上'); }), /連不上/);
  assert.equal(runs, 1);
  // 鎖有放開：下一個照常。
  assert.equal(await lock(async () => 'next'), 'next');
});

test('瀏覽器不讓用這個鎖（一呼叫就丟錯、或回傳失敗）：不排隊，直接做，只做一次', async () => {
  let runs = 0;
  const throwing = { request: () => { throw new Error('SecurityError'); } };
  assert.equal(await lockWith(throwing, 'pos-sync', 1000)(async () => { runs += 1; return 'ok'; }), 'ok');
  const rejecting = { request: () => Promise.reject(new Error('SecurityError')) };
  assert.equal(await lockWith(rejecting, 'pos-sync', 1000)(async () => { runs += 1; return 'ok'; }), 'ok');
  assert.equal(runs, 2);
});

test('等太久都輪不到（佔著鎖的那個畫面被系統凍住了）：不等了，直接做；之後鎖放開也不會再做一次', async () => {
  const locks = fakeLocks();
  const free = locks.occupy();
  const lock = lockWith(locks, 'pos-sync', 30);
  let runs = 0;
  const started = Date.now();
  assert.equal(await lock(async () => { runs += 1; return 'went ahead'; }), 'went ahead');
  assert.ok(Date.now() - started >= 25, '有等一下');
  assert.equal(runs, 1);
  free();
  await tick(20);
  assert.equal(runs, 1);
  assert.equal(locks.granted, 1, '被取消的那一個沒有再輪到');
});

test('在期限內輪到了：不會被取消，做完才放開', async () => {
  const locks = fakeLocks();
  const free = locks.occupy();
  const lock = lockWith(locks, 'pos-sync', 200);
  let runs = 0;
  const work = lock(async () => { runs += 1; await tick(260); return 'done'; });
  await tick(20);
  assert.equal(runs, 0, '還在排隊');
  free();
  assert.equal(await work, 'done', '輪到之後做超過期限也不會被打斷');
  assert.equal(runs, 1);
});

test('沒辦法取消排隊的瀏覽器（沒有 AbortController）：照樣排隊', async () => {
  const locks = fakeLocks();
  const keep = globalThis.AbortController;
  globalThis.AbortController = undefined;
  try {
    const lock = lockWith(locks, 'pos-sync', 30);
    assert.equal(await lock(async () => 'ok'), 'ok');
  } finally {
    globalThis.AbortController = keep;
  }
});
