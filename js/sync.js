// 多台共用的引擎：把這台還沒上傳的資料傳到雲端、把別台的資料抓下來套用；失敗了就等一下再試。
// 不碰畫面。時間、計時器、網路連線都由外面傳進來，測試時可以換成假的。

import { uid } from './core.js';
import { parseLinkCode, formatLinkCode, endpointOf, PUSH_LIMIT, PULL_LIMIT, MAX_DOC_CHARS } from './sync-core.js';

const RETRY_MS = [5000, 15000, 60000, 300000];   // 連續失敗時的重試間隔
const IDLE_MS = 60000;                            // 平常每隔多久同步一次
const LOCAL_MS = 2000;                            // 這台有變動後多久同步
const CLOCK_LIMIT_MS = 5 * 60 * 1000;             // 和雲端的時間差超過這麼多就提醒
const TIMEOUT_MS = 25000;

const MESSAGES = {
  key: '連結已失效，請重新連結',
  request: '雲端不接受這次的資料',
  busy: '雲端正在忙，等一下會再試',
  server: '雲端出錯了，等一下會再試',
  device: '雲端不認得這台裝置',
  network: '連不上雲端'
};

function syncError(code, message) {
  const e = new Error(message || MESSAGES[code] || MESSAGES.network);
  e.code = code;
  return e;
}

// 正式環境用的連線：對使用者自己的小程式送一次 POST。
// 用 text/plain 送，瀏覽器才不會先多問一次；不帶 Google 的登入狀態，避免多帳號時被轉去別的頁面。
export function httpPost(dep, body) {
  const work = fetch(endpointOf(dep), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
    redirect: 'follow',
    credentials: 'omit',
    cache: 'no-store'
  }).then(function (res) {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  });
  const timeout = new Promise(function (resolve, reject) {
    setTimeout(function () { reject(new Error('逾時')); }, TIMEOUT_MS);
  });
  return Promise.race([work, timeout]);
}

// 這一版認得的共用資料種類。之後的版本多認得一種（例如新的共用設定）時加 1：
// 已連結的裝置更新後第一次開啟，會把雲端的資料從頭再收一次，補上舊版當時看不懂而略過的那些。
// 記在資料庫的 sync:schema（和下載進度放在一起；沒有這一項的是 1）。2：多了商品排列順序（productOrder）。
const PULL_SCHEMA = 2;

// deps：{ store, config: { get, set, clear }, post(dep, body), now(), setTimer(fn, ms), clearTimer(id), isOnline() }
// config 存的是 { dep, key, deviceId, no, code, fresh }；解除連結後只留 { deviceId }。
export function createSync(deps) {
  const store = deps.store;
  const config = deps.config;
  const post = deps.post || httpPost;
  const now = deps.now || function () { return Date.now(); };
  const setTimer = deps.setTimer || function (fn, ms) { return setTimeout(fn, ms); };
  const clearTimer = deps.clearTimer || function (id) { clearTimeout(id); };
  const isOnline = deps.isOnline || function () { return true; };

  let cfg = null;
  let state = 'off';
  let pending = 0;
  let lastSyncAt = null;
  let error = '';
  let errorCode = '';
  let clockOff = false;
  let skipped = [];
  let progress = null;
  let timer = null;
  let failures = 0;
  let running = null;
  const statusListeners = [];
  const remoteListeners = [];

  function linked() {
    return !!(cfg && cfg.dep && cfg.key);
  }

  function status() {
    return {
      state: state,
      pending: pending,
      lastSyncAt: lastSyncAt,
      error: error,
      errorCode: errorCode,
      clockOff: clockOff,
      device: linked() ? { no: cfg.no, code: cfg.code } : null,
      skipped: skipped.map(function (s) { return { kind: s.kind, id: s.id }; }),
      progress: progress ? Object.assign({}, progress) : null
    };
  }

  function emit() {
    statusListeners.forEach(function (fn) {
      try { fn(); } catch (ignore) { /* 畫面更新失敗不影響同步 */ }
    });
  }

  function cancel() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function schedule(ms) {
    cancel();
    timer = setTimer(function () {
      timer = null;
      return run();
    }, ms);
  }

  function adopt(device) {
    cfg.no = device.no;
    cfg.code = device.code;
    config.set(cfg);
    store.setSync({ no: cfg.no, code: cfg.code });
  }

  async function call(op, extra) {
    const body = Object.assign({ v: 1, key: cfg.key, op: op, device: { id: cfg.deviceId } }, extra || {});
    let res;
    try {
      res = await post(cfg.dep, body);
    } catch (e) {
      throw syncError('network');
    }
    if (!res || res.ok !== true) {
      throw syncError(res && typeof res.error === 'string' && MESSAGES[res.error] ? res.error : 'server');
    }
    return res;
  }

  // 雲端不認得這台（例如裝置名單被清掉）就重新登記一次再試。
  async function callSync(extra) {
    try {
      return await call('sync', extra);
    } catch (e) {
      if (e.code !== 'device') throw e;
      const hello = await call('hello');
      adopt(hello.device);
      return call('sync', extra);
    }
  }

  function noteTime(res) {
    if (typeof res.time === 'number') clockOff = Math.abs(res.time - now()) > CLOCK_LIMIT_MS;
  }

  function merge(into, more) {
    Object.keys(into).forEach(function (k) { if (more && more[k]) into[k] = true; });
  }

  // 內容太長、傳不上去的資料：記下是哪一筆，畫面上會提醒。
  async function skip(kind, id) {
    if (!skipped.some(function (s) { return s.kind === kind && s.id === id; })) {
      skipped.push({ kind: kind, id: id });
      await store.setMeta('sync:skipped', skipped);
    }
  }

  // 之前傳不上去的，這次傳成功了（例如內容改短了）：從名單拿掉。
  async function unskip(docs) {
    const left = skipped.filter(function (s) {
      return !docs.some(function (d) { return d.k === s.kind && d.i === s.id; });
    });
    if (left.length !== skipped.length) {
      skipped = left;
      await store.setMeta('sync:skipped', skipped);
    }
  }

  // 雲端說「還有」卻沒給任何資料：進度不會前進，當成雲端出錯，免得一直重複問。
  function checkProgress(res) {
    if (res.more && (!res.docs || res.docs.length === 0)) throw syncError('server');
  }

  // 剛連結（或上次連結沒做完）：先把雲端全部抓下來，再決定這台有哪些雲端還沒有、要上傳。
  async function firstPull(changes) {
    await store.clearSyncState();
    await store.rebuildVoided();
    const known = {};
    let cursor = 0;
    for (;;) {
      const res = await callSync({ since: cursor, limit: PULL_LIMIT });
      noteTime(res);
      checkProgress(res);
      const docs = res.docs || [];
      docs.forEach(function (d) {
        const key = d.k + ':' + d.i;
        if (!(known[key] >= d.a)) known[key] = d.a;
      });
      if (docs.length > 0) cursor = docs[docs.length - 1].r;
      merge(changes, await store.applyRemote(docs, cursor));
      progress = { kind: 'down', done: cursor, total: res.rev };
      emit();
      if (!res.more) break;
    }
    await store.prepareForSync(now(), known);
    // 剛才是用這一版從頭收的，之後更新到同一版不必再重收。
    await store.setMeta('sync:schema', PULL_SCHEMA);
    cfg.fresh = false;
    config.set(cfg);
  }

  // 平常的同步：上傳一批、下載一批，直到兩邊都沒有新的。
  async function exchange(changes) {
    for (;;) {
      const entries = await store.listDirty(PUSH_LIMIT);
      const built = await store.buildDocs(entries);
      const docs = [];
      for (let n = 0; n < built.docs.length; n++) {
        const doc = built.docs[n];
        if (doc.d !== 1 && JSON.stringify(doc.v).length > MAX_DOC_CHARS) await skip(doc.k, doc.i);
        else docs.push(doc);
      }
      const cursor = await store.getCursor();
      const res = await callSync({ docs: docs, since: cursor, limit: PULL_LIMIT });
      noteTime(res);
      await store.clearDirty(entries);
      if (skipped.length > 0) await unskip(docs);
      checkProgress(res);
      const pulled = res.docs || [];
      const next = pulled.length > 0 ? pulled[pulled.length - 1].r : cursor;
      merge(changes, await store.applyRemote(pulled, next));
      pending = await store.countDirty();
      progress = pending > 0 ? { kind: 'up', left: pending } : (res.more ? { kind: 'down', done: next, total: res.rev } : null);
      emit();
      if (!res.more && pending === 0) break;
    }
  }

  function run() {
    if (!linked()) return Promise.resolve();
    if (running) return running;
    cancel();
    running = (async function () {
      const changes = { products: false, sales: false, promos: false, settings: false };
      state = 'syncing';
      error = '';
      errorCode = '';
      emit();
      try {
        if (cfg.fresh) await firstPull(changes);
        await exchange(changes);
        failures = 0;
        lastSyncAt = now();
        progress = null;
        state = 'idle';
        schedule(IDLE_MS);
      } catch (e) {
        progress = null;
        errorCode = e && e.code ? e.code : 'other';
        error = errorCode === 'other' ? '同步時出錯：' + (e && e.message ? e.message : '') : e.message;
        try { pending = await store.countDirty(); } catch (ignore) { /* 維持原本的數字 */ }
        if (errorCode === 'key') {
          // 鑰匙不對，重試也沒用：等使用者重新連結。
          state = 'error';
        } else {
          state = errorCode === 'network' && !isOnline() ? 'offline' : 'error';
          failures += 1;
          schedule(RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
        }
      }
      running = null;
      emit();
      if (changes.products || changes.sales || changes.promos || changes.settings) {
        remoteListeners.forEach(function (fn) {
          try { fn(changes); } catch (ignore) { /* 畫面更新失敗不影響同步 */ }
        });
      }
    })();
    return running;
  }

  // 這台有新的資料要上傳：過一下就同步（正在重試等待中就不提前，照原本排的時間）。
  store.onLocalChange(function () {
    if (!linked()) return;
    store.countDirty().then(function (n) {
      pending = n;
      emit();
    }).catch(function () { /* 下次同步時會更新 */ });
    if (!running && failures === 0 && errorCode !== 'key') schedule(LOCAL_MS);
  });

  async function hello(link, deviceId) {
    let res;
    try {
      res = await post(link.dep, { v: 1, key: link.key, op: 'hello', device: { id: deviceId } });
    } catch (e) {
      throw syncError('network');
    }
    if (!res || res.ok !== true) {
      if (res && res.error === 'key') throw syncError('key', '連結碼不對，或鑰匙已經重設');
      throw syncError(res && res.error === 'busy' ? 'busy' : 'server');
    }
    return res;
  }

  // 這台裝置的識別碼：第一次用到時產生，之後（含解除連結再連回來）都用同一個。
  function deviceIdOf() {
    const saved = config.get();
    if (saved && saved.deviceId) return saved.deviceId;
    const id = uid();
    config.set({ deviceId: id });
    return id;
  }

  return {
    // App 開啟時呼叫：之前連結過就接著同步。
    start: async function () {
      const saved = config.get();
      if (!saved || !saved.dep || !saved.key || !saved.deviceId) return;
      cfg = saved;
      // 上次收資料的時候還是舊版：從頭再收一次。資料是「比較新的才採用」，重收不會弄亂。
      if (!((await store.getMeta('sync:schema', 1)) >= PULL_SCHEMA)) {
        await store.setCursor(0);
        await store.setMeta('sync:schema', PULL_SCHEMA);
      }
      store.setSync({ no: cfg.no, code: cfg.code });
      const saveSkipped = await store.getMeta('sync:skipped', []);
      skipped = Array.isArray(saveSkipped) ? saveSkipped : [];
      pending = await store.countDirty();
      state = 'idle';
      emit();
      schedule(0);
    },

    linked: linked,
    status: status,

    // 連結新裝置時顯示用。連結碼等於鑰匙，只能顯示給使用者本人。
    linkCode: function () {
      return linked() ? formatLinkCode({ dep: cfg.dep, key: cfg.key }) : '';
    },

    // 連結前先問雲端目前有幾列資料（用來決定要不要問「合併」還是「取代」）。
    cloudInfo: async function (text) {
      const link = parseLinkCode(text);
      if (!link) throw syncError('format', '連結碼不對');
      const res = await hello(link, deviceIdOf());
      return { rows: res.rev };
    },

    // 連結。options.mode：'merge' 這台的資料和雲端的合併；'replace' 先清空這台，只留雲端的。
    // 連結碼不對或連不上雲端會丟出錯誤；之後的同步如果沒做完，這台仍算已連結，會自動重試。
    link: async function (text, options) {
      const link = parseLinkCode(text);
      if (!link) throw syncError('format', '連結碼不對');
      if (linked()) throw new Error('這台已經連結了，要先解除連結');
      const deviceId = deviceIdOf();
      const res = await hello(link, deviceId);
      if (options && options.mode === 'replace') await store.clearShared();
      cfg = { dep: link.dep, key: link.key, deviceId: deviceId, no: res.device.no, code: res.device.code, fresh: true };
      config.set(cfg);
      store.setSync({ no: cfg.no, code: cfg.code });
      failures = 0;
      skipped = [];
      await run();
      return status();
    },

    // 解除連結：這台的資料留著，不再同步。這台的識別碼也留著，之後連回來還是同一個代號。
    // options.forget：連識別碼也丟掉（清除全部資料時用——流水號歸零了，不能再沿用同一個代號）。
    unlink: async function (options) {
      cancel();
      if (running) {
        try { await running; } catch (ignore) { /* 做到哪裡算哪裡 */ }
      }
      cancel();
      const saved = config.get();
      const deviceId = cfg ? cfg.deviceId : (saved && saved.deviceId ? saved.deviceId : null);
      cfg = null;
      if (deviceId && !(options && options.forget)) config.set({ deviceId: deviceId });
      else config.clear();
      store.setSync(null);
      await store.clearSyncState();
      state = 'off';
      pending = 0;
      lastSyncAt = null;
      error = '';
      errorCode = '';
      clockOff = false;
      skipped = [];
      progress = null;
      failures = 0;
      emit();
    },

    // 立刻同步一次；做完（不論成功失敗）回傳狀態。
    syncNow: function () {
      if (!linked()) return Promise.resolve(status());
      cancel();
      return run().then(status);
    },

    onStatus: function (fn) { statusListeners.push(fn); },
    onRemote: function (fn) { remoteListeners.push(fn); }
  };
}
