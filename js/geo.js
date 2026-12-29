// 定位追蹤（GPS）。開著的時候持續追蹤裝置的位置，加入品項時直接拿「目前已知的位置」，
// 不必等定位回應，掃描與結帳才不會被卡住。

import { cleanLoc } from './core.js';

// App 從背景回到前景、或定位一直失敗時，超過這麼久的位置就不再相信（裝置可能已經移動）。
export const STALE_MS = 120000;

const PERMISSION_DENIED = 1;

// geo：瀏覽器的 navigator.geolocation（不支援時傳 null）。
// 回傳的 status()：'off' 沒開｜'unsupported' 不支援｜'searching' 定位中｜'ok' 已定位｜'denied' 使用者不允許。
export function createLocator(geo, options) {
  const now = options && options.now ? options.now : function () { return Date.now(); };
  const listeners = [];
  let wanted = false;    // 使用者把「記錄位置」打開了
  let paused = false;    // App 在背景，先不追蹤
  let watchId = null;
  let last = null;       // 目前已知的位置 { lat, lng, acc }
  let lastAt = 0;        // 收到這個位置的時間
  let state = 'off';

  function set(next) {
    state = next;
    listeners.forEach(function (fn) { fn(); });
  }

  function unwatch() {
    if (watchId === null) return;
    try { geo.clearWatch(watchId); } catch (e) { /* 追蹤已經不在了 */ }
    watchId = null;
  }

  function onPosition(position) {
    if (watchId === null) return;
    const c = position && position.coords;
    const loc = c ? cleanLoc({ lat: c.latitude, lng: c.longitude, acc: c.accuracy }) : null;
    if (!loc) return;
    last = loc;
    lastAt = now();
    set('ok');
  }

  function onError(error) {
    if (watchId === null) return;
    if (error && error.code === PERMISSION_DENIED) {
      unwatch();
      last = null;
      set('denied');
      return;
    }
    // 暫時取不到（室內、訊號弱、逾時）：繼續等；已經有位置就先留著用。
    // 但留了超過兩分鐘還是取不到新的，裝置可能已經移動，就不再把它當成當下的位置。
    if (last && now() - lastAt > STALE_MS) last = null;
    if (!last) set('searching');
  }

  function watch() {
    if (watchId !== null) return;
    if (!geo || typeof geo.watchPosition !== 'function') { set('unsupported'); return; }
    try {
      watchId = geo.watchPosition(onPosition, onError, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
    } catch (e) {
      watchId = null;
      set('unsupported');
      return;
    }
    set(last ? 'ok' : 'searching');
  }

  return {
    // 開始追蹤。第一次會讓瀏覽器詢問使用者是否允許定位。
    start: function () {
      wanted = true;
      paused = false;
      watch();
    },

    stop: function () {
      wanted = false;
      paused = false;
      unwatch();
      last = null;
      set('off');
    },

    // App 到背景：停止追蹤省電，位置先留著。
    pause: function () {
      if (!wanted || paused) return;
      paused = true;
      unwatch();
    },

    // App 回到前景：位置太舊就丟掉，重新追蹤。
    resume: function () {
      if (!wanted || !paused) return;
      paused = false;
      if (state === 'denied' || state === 'unsupported') return;
      if (last && now() - lastAt > STALE_MS) last = null;
      watch();
    },

    // 目前已知的位置（複本）；還沒有就回 null。
    current: function () {
      return last ? { lat: last.lat, lng: last.lng, acc: last.acc } : null;
    },

    status: function () {
      return state;
    },

    onChange: function (fn) {
      listeners.push(fn);
    }
  };
}
