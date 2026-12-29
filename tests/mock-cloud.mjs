// 測試用的假雲端：跑的是和正式小程式同一份判斷邏輯（apps-script/Code.gs 的 handleRequest），
// 只是把試算表換成記憶體裡的陣列。試算表的儲存格設成純文字，所以這裡每一格也都存成字串。

import fs from 'node:fs';

const source = fs.readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
const loaded = { exports: {} };
new Function('module', source)(loaded);

// 小程式裡可以單獨測試的函式。
export const gs = loaded.exports;

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

// options：{ key, now, app }。now 是回傳目前時間（毫秒）的函式，測試可以自己控制；app 是 'pos'（預設）或 'stock'。
export function createCloud(options) {
  const opts = options || {};
  const state = {
    key: opts.key,
    rows: [],          // log 分頁：每一列是字串陣列
    devices: [],       // devices 分頁
    calls: [],         // 收到的請求（已拿掉鑰匙）
    lost: 0            // 接下來幾次「雲端處理了，但回應在路上不見」
  };
  const now = opts.now || function () { return Date.now(); };

  const env = {
    kinds: gs.APPS[opts.app || 'pos'].kinds,
    now: now,
    lastRev: function () { return state.rows.length; },
    append: function (rows) {
      rows.forEach(function (row) { state.rows.push(row.map(function (cell) { return String(cell); })); });
    },
    read: function (since, limit) { return state.rows.slice(since, since + limit); },
    devices: function () { return state.devices.map(function (d) { return Object.assign({}, d); }); },
    addDevice: function (device) { state.devices.push(Object.assign({}, device)); }
  };
  Object.defineProperty(env, 'key', { get: function () { return state.key; } });

  return {
    // 等同於對小程式送一次 POST。
    handle: function (request) {
      const seen = copy(request);
      const logged = copy(request);
      delete logged.key;
      state.calls.push(logged);
      const answer = copy(gs.handleRequest(seen, env));
      if (state.lost > 0) {
        state.lost -= 1;
        throw new Error('回應遺失');
      }
      return answer;
    },
    rows: state.rows,
    devices: state.devices,
    calls: state.calls,
    // 接下來 n 次：雲端照常處理，但回應遺失（模擬網路在回程斷掉）。
    loseNext: function (n) { state.lost = n; },
    setKey: function (key) { state.key = key; },
    // 讀出某一列還原後的資料，方便測試檢查。
    docAt: function (rev) { return gs.rowToDoc(state.rows[rev - 1]); }
  };
}
