// 測試用的假雲端：跑的是和正式小程式同一份判斷邏輯（apps-script/Code.gs 的 handleRequest），
// 只是把試算表換成記憶體裡的陣列。資料分頁的儲存格是純文字，所以這裡每一格也都存成字串。
// 「擁有人在試算表打勾」用 approve()／revoke()／remove() 模擬；改名稱那一格用 rename()。
// legacy: true 時跑的是 1.3.2 的小程式（tests/fixtures/Code-1.3.gs），用來測「小程式還沒更新」的情況。
// script: '1.5' 時跑的是 1.5 的小程式（tests/fixtures/Code-1.5.gs，1.6.0 發布當時 Google 上的那一版，還不懂封存與世代），
// 用來測「App 已經更新、小程式還沒更新」的情況。

import fs from 'node:fs';
import { createHash } from 'node:crypto';

function load(file) {
  const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  const loaded = { exports: {} };
  new Function('module', source)(loaded);
  return loaded.exports;
}

// 小程式裡可以單獨測試的函式。
export const gs = load('../apps-script/Code.gs');
const old = load('./fixtures/Code-1.3.gs');
const v15 = load('./fixtures/Code-1.5.gs');

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

const EMPTY_ROW = { id: '', no: '', code: '', check: '', name: '', hash: '', ok: false, askedAt: '', askedMs: '', okAt: '', seenOn: '' };

// options：{ key, now, app, legacy, approve, picks }
// now：回傳目前時間（毫秒）的函式，測試可以自己控制。app：'pos'（預設）或 'stock'。
// approve：'manual'（預設，要自己呼叫 approve()）或 'auto'（一申請就當作擁有人已經打勾）。
// picks：核對碼依序抽到的數字；用完之後從 1000 往上數。
export function createCloud(options) {
  const opts = options || {};
  const state = {
    key: opts.key,
    legacy: !!opts.legacy,
    auto: opts.approve === 'auto',
    rows: [],          // 資料分頁：每一列是字串陣列
    devices: [],       // 裝置分頁
    calls: [],         // 收到的請求（已拿掉連結碼與裝置密碼）
    writes: [],        // 小程式改過裝置分頁的哪些格子：{ id, patch }
    lost: 0,           // 接下來幾次「雲端處理了，但回應在路上不見」
    picks: (opts.picks || []).slice(),
    nextPick: 1000,
    top: 0,            // 用過的最大裝置編號
    epoch: 0,          // 封存過幾次
    floor: 0,          // 最近一次封存的界線（毫秒）
    held: {}           // 自動核准時，被 revoke() 取消的那幾台
  };
  const now = opts.now || function () { return Date.now(); };
  const find = function (id) { return state.devices.find(function (d) { return d.id === id; }); };

  const shared = {
    kinds: gs.APPS[opts.app || 'pos'].kinds,
    now: now,
    lastRev: function () { return state.rows.length; },
    // log「時間」欄的寫法：年-月-日 時:分:秒。這個測試用的雲端把「當地」當成世界標準時間。
    logTime: function (ms) { return new Date(ms).toISOString().slice(0, 19).replace('T', ' '); },
    append: function (rows) {
      rows.forEach(function (row) { state.rows.push(row.map(function (cell) { return String(cell); })); });
    },
    read: function (since, limit) { return state.rows.slice(since, since + limit); },
    // 封存用的：世代、界線、寫新的 log、整個換過去。
    epoch: function () { return state.epoch; },
    floor: function () { return state.floor; },
    beginLog: function () {
      const fresh = [];
      return { rows: fresh, append: function (rows) { rows.forEach(function (row) { fresh.push(row.map(function (cell) { return String(cell); })); }); } };
    },
    swapLog: function (writer, next) {
      // state.rows 這個陣列測試會直接拿著看，所以是換內容，不是換成另一個陣列。
      state.rows.splice.apply(state.rows, [0, state.rows.length].concat(writer.rows));
      state.epoch = next.epoch;
      state.floor = next.floor;
    }
  };

  // 1.3.2 的小程式看到的環境。
  const oldEnv = Object.assign({}, shared, {
    devices: function () { return state.devices.map(function (d) { return { no: d.no, id: d.id, code: d.code }; }); },
    addDevice: function (device) { state.devices.push(Object.assign({}, EMPTY_ROW, device)); }
  });
  Object.defineProperty(oldEnv, 'key', { get: function () { return state.key; } });

  // 第 2 版的小程式看到的環境。
  const env = Object.assign({}, shared, {
    hash: function (text) { return createHash('sha256').update(String(text), 'utf8').digest('hex'); },
    pick: function () { return state.picks.length > 0 ? state.picks.shift() : state.nextPick++; },
    stamp: function (ms) { return new Date(ms).toISOString(); },
    day: function (ms) { return new Date(ms).toISOString().slice(0, 10); },
    devices: function () {
      return state.devices.map(function (d) {
        const row = Object.assign({}, d);
        // 自動核准：認領過（有驗證）的列一律當成打了勾，除非測試特別取消它。
        if (state.auto && row.hash && !state.held[row.id]) row.ok = true;
        return row;
      });
    },
    addDevice: function (row) { state.devices.push(Object.assign({}, EMPTY_ROW, row)); },
    setDevice: function (id, patch) {
      const row = find(id);
      if (!row) throw new Error('沒有這一列：' + id);
      Object.assign(row, patch);
      state.writes.push({ id: id, patch: Object.assign({}, patch) });
    },
    dropDevice: function (id) {
      const at = state.devices.findIndex(function (d) { return d.id === id; });
      if (at >= 0) state.devices.splice(at, 1);
    },
    topNo: function () {
      return state.devices.reduce(function (max, d) { return typeof d.no === 'number' && d.no > max ? d.no : max; }, state.top);
    },
    setTopNo: function (n) { state.top = n; }
  });
  Object.defineProperty(env, 'invite', { get: function () { return state.key; } });

  function must(id) {
    const row = find(id);
    if (!row) throw new Error('裝置分頁沒有這一台：' + id);
    return row;
  }

  return {
    // 等同於對小程式送一次 POST。
    handle: function (request) {
      const seen = copy(request);
      const logged = copy(request);
      if (logged && typeof logged === 'object') {
        delete logged.key;
        delete logged.invite;
        if (logged.device && typeof logged.device === 'object') delete logged.device.secret;
      }
      state.calls.push(logged);
      const answer = copy(state.legacy ? old.handleRequest(seen, oldEnv) : (opts.script === '1.5' ? v15 : gs).handleRequest(seen, env));
      if (state.lost > 0) {
        state.lost -= 1;
        throw new Error('回應遺失');
      }
      return answer;
    },
    rows: state.rows,
    devices: state.devices,
    calls: state.calls,
    writes: state.writes,
    // 接下來 n 次：雲端照常處理，但回應遺失（模擬網路在回程斷掉）。
    loseNext: function (n) { state.lost = n; },
    // 換一組連結碼（舊版：重設鑰匙）。
    setKey: function (key) { state.key = key; },
    // 擁有人在試算表做的事：打勾、把勾拿掉、刪掉那一列。
    approve: function (id) { must(id).ok = true; delete state.held[id]; },
    revoke: function (id) { must(id).ok = false; state.held[id] = true; },
    remove: function (id) { must(id); env.dropDevice(id); },
    // 擁有人直接改「裝置名稱」那一格（打什麼就存什麼，沒有經過小程式整理）。
    rename: function (id, name) { must(id).name = name; },
    // 擁有人按了「封存舊交易」：界線以前的交易移出 log。回傳小程式給的統計。
    archive: function (floor) {
      if (state.legacy || opts.script === '1.5') throw new Error('這一版的小程式沒有封存');
      return gs.runArchive(env, floor);
    },
    archiveEnv: function () { return env; },
    get epoch() { return state.epoch; },
    get floor() { return state.floor; },
    // 用核對碼找那一台（畫面測試用：照裝置上顯示的核對碼去打勾）。
    byCheck: function (check) { return state.devices.find(function (d) { return d.check === check; }) || null; },
    // 小程式從 1.3.2 更新成第 2 版：舊的裝置列照抄過來，沒打勾、還沒認領。
    upgrade: function () {
      if (!state.legacy) throw new Error('已經是第 2 版');
      state.legacy = false;
      state.devices.forEach(function (d, n) {
        state.devices[n] = Object.assign({}, EMPTY_ROW, { id: d.id, no: d.no, code: d.code });
      });
    },
    get legacy() { return state.legacy; },
    // 讀出某一列還原後的資料，方便測試檢查。
    docAt: function (rev) { return gs.rowToDoc(state.rows[rev - 1]); }
  };
}
