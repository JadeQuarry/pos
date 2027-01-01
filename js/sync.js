// 多台共用的引擎：把這台還沒上傳的資料傳到雲端、把別台的資料抓下來套用；失敗了就等一下再試。
// 不碰畫面。時間、計時器、網路連線都由外面傳進來，測試時可以換成假的。
//
// 誰可以連（1.4.0 起）：連結碼只能用來「申請」。這台自己產生一組裝置密碼，申請之後要等擁有人
// 在試算表打勾，才讀得到、寫得進資料。等待核准或被取消的期間照常結帳，資料留在這台，之後補傳。
// 小程式還是舊版（1.3 以前）時照舊的方式連；它更新之後會要求換版，這台就自己改用新的方式。
//
// 號碼牌（1.7.0 起）：一個裝置身分只給一支手機用。核准之後雲端會發一張號碼牌，每隔幾分鐘換一張；
// 這台每次連雲端都帶著最新的那一張。同一個身分有兩支手機在用時，雲端會發現並把這個裝置停用（dup）：
// 兩支都不再同步，照常結帳，等擁有人處理；要留下來的那支用 renew() 換一組新的身分重新申請。
// 號碼牌另外存一格（deps.tickets），不和連結設定放在一起；帶著身分的請求一次只送一個（見 guarded）。
// 雲端每發一張都附上次序（tn）：萬一兩個畫面的回應到的先後顛倒，照次序留比較新的那一張（見 keepTicket）。

//
// 權限（1.11.0 起）：擁有人在試算表的「權限」欄選這台是管理還是收銀，雲端在每次的回應附上（role）。
// 收銀的裝置只拿得到當天的零售，拿不到以前的銷售、庫存、公司名單、專案價，也只能送新的零售交易。
// 權限一變，這台手上的資料就要跟著換：變收銀先把不該留的清掉，變管理要把缺的補回來，兩種都從頭再收一次。
// 變管理時要等整份收完（cfg.lift）才算數，不然專案價還沒補回來就能改商品，會把缺了專案價的傳上去。

import { uid, dayKey } from './core.js';
import { parseLinkCode, formatLinkCode, endpointOf, PUSH_LIMIT, PULL_LIMIT, MAX_DOC_CHARS, newSecret, cleanName, waitDelay, isTicket } from './sync-core.js';

const RETRY_MS = [5000, 15000, 60000, 300000];   // 連續失敗時的重試間隔
const IDLE_MS = 60000;                            // 沒人在用時每隔多久同步一次
const FAST_MS = 15000;                            // 有人在用時每隔多久同步一次
const ACTIVE_MS = 120000;                         // 最後一次碰畫面、刷條碼之後多久內算「有人在用」
// 每台一天最多做幾次快的（大約 2 小時），用完就回到每分鐘，隔天重新算。這是為了不撞到 Google 的每日上限：
// 小程式同步一次要讀 4 次指令碼屬性，一般帳號一天只有 5 萬次，用完的話所有裝置當天都不能同步。
// 十台每天開 12 小時、每台都用滿，大約用掉九成。
export const FAST_PER_DAY = 480;
const LOCAL_MS = 2000;                            // 這台有變動後多久同步
const CLOCK_LIMIT_MS = 5 * 60 * 1000;             // 和雲端的時間差超過這麼多就提醒
const TIMEOUT_MS = 25000;

const MESSAGES = {
  key: '連結已失效，請重新連結',
  request: '雲端不接受這次的資料',
  busy: '雲端正在忙，等一下會再試',
  server: '雲端出錯了，等一下會再試',
  device: '雲端不認得這台裝置',
  network: '連不上雲端',
  invite: '連結碼不對，或已經換過',
  full: '等待核准的申請太多，請擁有人先到試算表處理',
  secret: '這台的身分和雲端記的不一樣',
  pending: '要等擁有人核准',
  epoch: '雲端的資料整理過（封存舊交易），這台還沒對上，等一下會再試',
  revoked: '擁有人已經取消這台的連結',
  role: '這台的權限是「收銀」，不能做這件事',
  update: '這台的 App 要先更新：把 POS 關掉再打開',
  dup: '這個裝置的身分有另一支手機在用，雲端已經把它停用'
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
// 3：多了公司名單（vendor:）與批發的收款狀態。4：多了批發的退貨單（數量和金額是負的）。
const PULL_SCHEMA = 4;

// deps：{ store, config: { get, set, clear }, post(dep, body), now(), setTimer(fn, ms), clearTimer(id), isOnline(), random(bytes),
//         deviceName()（這台的預設名稱，例如「Android 手機」；舊裝置換到新方式時用），
//         tickets: { get, set, clear }（號碼牌的儲存格，內容是 { 裝置識別碼: { t: 號碼牌, n: 次序 } }；沒給就不帶號碼牌，和 1.6.4 以前一樣），
//         isVisible()（畫面是不是亮著）、pace: { get, set }（今天做了幾次快的同步：{ day, n }；沒給就只記在記憶體），
//         lock(fn)（同一支手機開好幾個畫面時，讓它們一次只有一個在連雲端；沒給就只在這個畫面裡排隊） }
// config 存的東西（只在這台裝置的 localStorage，不進資料庫、備份檔、CSV）：
//   舊版小程式：{ dep, key, deviceId, no, code, fresh, name }（name：連結時取的名稱；1.4.1 以前連結的沒有）
//   已連結：    { v: 2, dep, deviceId, secret, no, code, fresh, name }（name 是這台的名稱，以試算表上的為準）
//   申請之後還沒連結：多 invite（連結碼裡那一串字）、name、check（核對碼），以及下面其中一個：
//     wait: { at }（等待核准）、ok: { no, code, rows }（已核准，等使用者按完成）、
//     revoked（被取消）、lapsed（申請被移除或過期）、removed（已連結的那一列被刪掉）、
//     mismatch（身分對不上）、badInvite（換版時連結碼已經換過）、joining（申請還沒送到）、
//     dup（同一個身分有兩支手機在用，雲端把這個裝置停用了）
//   解除連結後只留身分：{ deviceId, secret, dep }（舊版是 { deviceId }）
export function createSync(deps) {
  const store = deps.store;
  const config = deps.config;
  const post = deps.post || httpPost;
  const now = deps.now || function () { return Date.now(); };
  const setTimer = deps.setTimer || function (fn, ms) { return setTimeout(fn, ms); };
  const clearTimer = deps.clearTimer || function (id) { clearTimeout(id); };
  const isOnline = deps.isOnline || function () { return true; };
  const isVisible = deps.isVisible || function () { return true; };
  let paceMemory = null;
  const pace = deps.pace || { get: function () { return paceMemory; }, set: function (v) { paceMemory = v; } };
  const tickets = deps.tickets || null;
  const lock = deps.lock || function (fn) { return fn(); };

  let cfg = null;
  let state = 'off';
  let pending = 0;
  let lastSyncAt = null;
  let error = '';
  let errorCode = '';
  let clockOff = false;
  let cloudRows = 0;       // 雲端的紀錄目前有幾列（快滿的提醒用）
  let skipped = [];
  let held = 0;            // 收銀裝置上，雲端不收、先留在這台的有幾筆
  let progress = null;
  let timer = null;
  let timerDue = 0;        // 排定的那一次是什麼時候
  let touchedAt = null;    // 最後一次有人碰這台
  let failures = 0;
  let running = null;
  let gateFailures = 0;   // 問「核准了沒」連續失敗幾次
  let lane = Promise.resolve();   // 帶著身分的請求在這個畫面裡排的隊
  let renewing = null;    // 換新的身分時準備好的那一組（送出去卻沒收到回應時，下次用同一組，才對得上同一列）
  const statusListeners = [];
  const remoteListeners = [];
  const roleListeners = [];

  // 已連結＝這台的資料會同步、單號帶裝置代號。換版後等待核准、或被取消的裝置仍然算（資料留著等補傳）。
  function linked() {
    return !!(cfg && cfg.dep && (cfg.key || (cfg.v === 2 && cfg.code)));
  }

  // 這台現在卡在哪一關。none 表示沒有卡住（可能已連結，也可能根本沒申請）。
  function accessState() {
    if (!cfg || cfg.v !== 2) return 'none';
    if (cfg.mismatch) return 'mismatch';
    if (cfg.badInvite) return 'invite';
    if (cfg.removed) return 'removed';
    if (cfg.lapsed) return 'lapsed';
    if (cfg.dup) return 'dup';
    if (cfg.revoked) return 'revoked';
    if (cfg.wait || cfg.joining) return 'waiting';
    if (cfg.ok) return 'granted';
    return 'none';
  }

  // 這台的權限：'admin' 或 'cashier'。已核准、還沒按完成的，看雲端說它會是哪一種。
  function role() {
    if (!cfg) return 'admin';
    return (cfg.ok ? cfg.ok.role : cfg.role) === 'cashier' ? 'cashier' : 'admin';
  }

  function access() {
    return {
      role: role(),
      state: accessState(),
      check: cfg && cfg.check ? cfg.check : '',
      name: cfg && cfg.name ? cfg.name : '',
      rows: cfg && cfg.ok ? cfg.ok.rows : 0,
      // 雲端封存到哪個時間（毫秒；沒封存過是 0）：那之前的交易不會從這台補傳上去。
      floor: cfg && cfg.ok && cfg.ok.floor ? cfg.ok.floor : 0
    };
  }

  function save() {
    config.set(cfg);
  }

  function makeSecret() {
    const fill = deps.random || (typeof crypto !== 'undefined' && crypto && crypto.getRandomValues
      ? function (bytes) { crypto.getRandomValues(bytes); }
      : null);
    if (!fill) throw syncError('random', '這個瀏覽器不能產生安全的裝置密碼，沒辦法連結');
    return newSecret(fill);
  }

  // ---------- 號碼牌 ----------

  // 存著的號碼牌：{ 裝置識別碼: { t: 號碼牌, n: 發號的次序 } }。讀不懂就當成沒有。
  function allTickets() {
    const all = tickets.get();
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  }

  // 雲端附在號碼牌上的次序（發的時間）。不是數字就當成不知道（null）。
  function orderOf(n) {
    return typeof n === 'number' && isFinite(n) ? n : null;
  }

  // 存著的那一筆整理成 { t, n }：號碼牌（樣子不對就是空字串）和它的次序（不知道就是 null）。
  // 只存一串字的寫法也認得，當成不知道次序。
  function entryOf(value) {
    if (typeof value === 'string') return { t: isTicket(value) ? value : '', n: null };
    if (!value || typeof value !== 'object') return { t: '', n: null };
    return { t: isTicket(value.t) ? value.t : '', n: orderOf(value.n) };
  }

  // 這個身分現在的號碼牌（每次要送出請求時才讀：另一個畫面可能剛換過）。沒有就是空字串。
  function ticketOf(id) {
    return entryOf(allTickets()[id]).t;
  }

  // 雲端在回應裡發了新的號碼牌：存起來（不管這一次的請求有沒有被拒絕）。
  // 回應到的先後不一定是雲端發號的先後（另一個畫面的回應可能晚到），所以不是「後到的就存」：
  //   · 這一次帶去的就是現在存著的那一張：雲端是看了它才發的，一定比它新，存。
  //   · 存著的已經被別的回應換過了：照雲端附的次序（tn），比存著的大才存。
  //   · 有一邊不知道次序（回應沒有附，或存著的沒有記）：照舊直接存。
  function keepTicket(body, res) {
    if (!tickets || !res || !isTicket(res.t)) return;
    const id = body && body.device && typeof body.device.id === 'string' ? body.device.id : '';
    if (id === '') return;
    const all = allTickets();
    const had = entryOf(all[id]);
    const sent = typeof body.device.t === 'string' ? body.device.t : '';
    const n = orderOf(res.tn);
    if (sent !== had.t && n !== null && had.n !== null && !(n > had.n)) return;
    all[id] = { t: res.t, n: n };
    tickets.set(all);
  }

  // 這個身分不用了：把它的號碼牌丟掉。
  function dropTicket(id) {
    if (!tickets) return;
    const all = allTickets();
    delete all[id];
    if (Object.keys(all).length === 0) tickets.clear();
    else tickets.set(all);
  }

  // 帶著身分的請求一次只送一個：先在這個畫面裡排隊，再和其他畫面排隊（deps.lock）。
  // fn 輪到的時候才執行，所以請求裡帶的一定是當下最新的號碼牌；回應回來、新的號碼牌存好之後才換下一個。
  // 不這樣做的話，另一個請求的回應還在路上時，這一個可能帶著已經被換掉的號碼牌送出去，被雲端當成兩支手機。
  // （回應到的先後顛倒、舊的蓋掉新的這一種，另外有次序擋著：見 keepTicket。）
  function guarded(fn) {
    if (!tickets) return fn();
    const turn = lane.then(function () { return lock(fn); });
    lane = turn.then(function () { /* 輪到下一個 */ }, function () { /* 這一個失敗也換下一個 */ });
    return turn;
  }

  // 請求裡代表這台的那一段。
  function identity(id, secret) {
    const d = { id: id, secret: secret };
    if (tickets) d.t = ticketOf(id);
    return d;
  }

  function me() {
    return identity(cfg.deviceId, cfg.secret);
  }

  // 這台的名稱在申請時填，之後這台自己不能改，只有擁有人能改（直接改試算表「裝置名稱」那一格）。
  // 雲端說了那一格現在的名稱：跟著改。沒說（比較舊的小程式）或不是文字就不動。有改回 true，由呼叫的人存檔。
  function noteName(value) {
    const name = cleanName(value);
    if (name === '' || !cfg || cfg.v !== 2 || cfg.name === name) return false;
    cfg.name = name;
    return true;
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
      progress: progress ? Object.assign({}, progress) : null,
      cloudRows: linked() ? cloudRows : 0,
      held: linked() ? held : 0,
      floor: linked() && cfg.floor ? cfg.floor : 0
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

  // fast：這一次是因為有人在用才提早的，真的做了才算進今天的次數。
  function schedule(ms, fast) {
    cancel();
    timerDue = now() + ms;
    timer = setTimer(function () {
      timer = null;
      if (fast) pace.set({ day: dayKey(now()), n: fastUsed() + 1 });
      return run();
    }, ms);
  }

  // 今天已經做了幾次快的。
  function fastUsed() {
    const saved = pace.get();
    return saved && saved.day === dayKey(now()) && saved.n > 0 ? saved.n : 0;
  }

  function canHurry() {
    return touchedAt !== null && now() - touchedAt < ACTIVE_MS && isVisible() && fastUsed() < FAST_PER_DAY;
  }

  // 同步成功之後排下一次。
  function scheduleNext() {
    const fast = canHurry();
    schedule(fast ? FAST_MS : IDLE_MS, fast);
  }

  function adopt(device) {
    cfg.no = device.no;
    cfg.code = device.code;
    config.set(cfg);
    store.setSync({ no: cfg.no, code: cfg.code });
  }

  // 送一次請求。雲端拒絕時丟出帶代碼的錯誤；need 是雲端要求的通訊版本（舊版 App 遇到新版小程式時才有）。
  async function send(dep, body) {
    let res;
    try {
      res = await post(dep, body);
    } catch (e) {
      throw syncError('network');
    }
    keepTicket(body, res);
    if (!res || res.ok !== true) {
      const e = syncError(res && typeof res.error === 'string' && MESSAGES[res.error] ? res.error : 'server');
      if (res && res.need !== undefined) e.need = res.need;
      // 雲端封存過、世代不合：新的世代與界線帶在錯誤上，由 syncOnce 處理。
      if (res && res.error === 'epoch') {
        e.epoch = res.epoch;
        e.floor = res.floor;
      }
      throw e;
    }
    return res;
  }

  function call(op, extra) {
    return send(cfg.dep, Object.assign({ v: 1, key: cfg.key, op: op, device: { id: cfg.deviceId } }, extra || {}));
  }

  async function callSync(extra) {
    // epoch：這台記的雲端世代（封存過幾次）。舊的小程式不認得這一項，會直接略過。
    if (cfg.v === 2) {
      return guarded(function () {
        return send(cfg.dep, Object.assign({ v: 2, op: 'sync', device: me(), epoch: cfg.epoch || 0, roles: 1 }, extra || {}));
      });
    }
    // 舊版小程式。雲端不認得這台（例如裝置名單被清掉）就重新登記一次再試。
    try {
      return await call('sync', extra);
    } catch (e) {
      // 小程式已經更新成新版：改丟「要換版」，由 run 處理。
      if (e.need === 2) throw syncError('upgrade', '雲端的小程式已經更新');
      if (e.code !== 'device') throw e;
      const hello = await call('hello');
      adopt(hello.device);
      return call('sync', extra);
    }
  }

  // 雲端說了這台現在的狀態（申請或詢問的回應）：記下來。
  function applyState(res) {
    delete cfg.joining;
    delete cfg.lapsed;
    delete cfg.removed;
    delete cfg.mismatch;
    delete cfg.badInvite;
    delete cfg.dup;
    if (typeof res.check === 'string' && res.check !== '') cfg.check = res.check;
    if (res.state === 'approved') {
      delete cfg.wait;
      delete cfg.revoked;
      delete cfg.invite;   // 核准之後憑的是裝置密碼，連結碼不用再留在這台
      noteName(res.name);  // 名稱以試算表上的為準（下面兩條路都會存檔）
      if (cfg.code) {
        // 本來就連結著的（換版後被核准、被取消後恢復）：接著用，代號以雲端說的為準。
        adopt(res.device);
        return;
      }
      cfg.ok = { role: res.role === 'cashier' ? 'cashier' : 'admin', no: res.device.no, code: res.device.code, rows: res.rev, floor: Number.isInteger(res.floor) && res.floor > 0 ? res.floor : 0 };
    } else if (res.state === 'revoked') {
      delete cfg.wait;
      cfg.revoked = true;
    } else if (res.state === 'dup') {
      // 同一個身分有兩支手機在用，雲端把這個裝置停用了。
      delete cfg.wait;
      delete cfg.revoked;
      cfg.dup = true;
    } else {
      delete cfg.revoked;
      if (!cfg.wait) cfg.wait = { at: now() };
    }
    save();
  }

  // 雲端用錯誤代碼表示「現在不能同步」：記成對應的狀態。不是這幾種就回 false。
  function gateFrom(code) {
    if (!cfg || cfg.v !== 2) return false;
    if (code === 'pending') {
      if (!cfg.wait) cfg.wait = { at: now() };
    } else if (code === 'revoked') {
      delete cfg.wait;
      cfg.revoked = true;
    } else if (code === 'dup') {
      delete cfg.wait;
      delete cfg.revoked;
      cfg.dup = true;
    } else if (code === 'device') {
      // 這台的那一列不見了：已連結的＝被移除；還在申請的＝申請被移除或過期。
      delete cfg.wait;
      delete cfg.revoked;
      delete cfg.joining;
      if (linked()) cfg.removed = true;
      else cfg.lapsed = true;
    } else if (code === 'secret') {
      delete cfg.wait;
      delete cfg.joining;
      cfg.mismatch = true;
    } else {
      return false;
    }
    save();
    return true;
  }

  // 送出申請（或認領從舊版搬過來的那一列）。連結碼不對、身分對不上會記成狀態；連不上就丟錯，之後再試。
  async function joinNow() {
    let res;
    try {
      res = await guarded(function () {
        return send(cfg.dep, { v: 2, op: 'join', invite: cfg.invite, device: Object.assign(me(), { name: cfg.name || '' }) });
      });
    } catch (e) {
      if (e.code === 'invite') {
        delete cfg.joining;
        delete cfg.wait;
        cfg.badInvite = true;
        save();
        return;
      }
      if (gateFrom(e.code)) return;
      throw e;
    }
    applyState(res);
  }

  // 小程式更新成新版了：這台產生自己的裝置密碼，拿原本的鑰匙當連結碼去認領自己那一列（代號不變）。
  async function migrate() {
    const secret = makeSecret();
    cfg.v = 2;
    cfg.secret = secret;
    cfg.invite = cfg.key;
    delete cfg.key;
    // 舊的方式沒有名稱：帶上猜的預設名稱（例如「Android 手機」），擁有人核准時比較好認。
    // 那一列如果已經有名稱，小程式不會蓋掉；核准後以試算表上的為準。
    if (!cfg.name) {
      const guess = cleanName(typeof deps.deviceName === 'function' ? deps.deviceName() : deps.deviceName);
      if (guess !== '') cfg.name = guess;
    }
    cfg.joining = true;
    save();   // 先存檔再申請：回應如果在半路不見，下次用同一組密碼再申請，才對得上同一列
    await joinNow();
  }

  // 問雲端「核准了沒」。
  async function pollOnce() {
    try {
      applyState(await guarded(function () { return send(cfg.dep, { v: 2, op: 'hello', device: me() }); }));
    } catch (e) {
      if (!gateFrom(e.code)) throw e;
    }
  }

  // 照現在的狀態排下一次要問的時間（等待中問得勤，被取消、被停用的每分鐘問一次；其他狀態等使用者處理）。
  function scheduleGate() {
    const st = accessState();
    if (st === 'waiting') schedule(cfg.joining ? RETRY_MS[0] : waitDelay(now() - cfg.wait.at));
    else if (st === 'revoked' || st === 'dup') schedule(IDLE_MS);
  }

  // 計時器被取消之後，照現在的狀態把下一次排回去：沒卡住就馬上同步一次，卡住的照各自的間隔問。
  function resume() {
    if (!cfg) return;
    if (accessState() === 'none') {
      if (linked() && !running) schedule(0);
    } else {
      scheduleGate();
    }
  }

  // 每一次同步的回應都看一下：和雲端的時間差，以及這台現在的名稱。
  function noteTime(res) {
    if (typeof res.time === 'number') clockOff = Math.abs(res.time - now()) > CLOCK_LIMIT_MS;
    // 每次同步的回應都帶著雲端的紀錄目前有幾列。
    if (Number.isInteger(res.rev) && res.rev >= 0) cloudRows = res.rev;
    if (noteName(res.name)) config.set(cfg);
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

  // 雲端說的權限和這台現在的不一樣：丟出去給 syncOnce 換過來再重收。舊的小程式不會說，當成管理。
  function checkRole(res) {
    const next = res.role === 'cashier' ? 'cashier' : 'admin';
    if (next === (cfg.lift ? 'admin' : role())) return;
    const e = syncError('role');
    e.role = next;
    throw e;
  }

  async function changeRole(next, changes) {
    if (next === 'cashier') {
      // 清掉之前先擋住，免得這段時間又存進不該有的修改。
      store.setRole('cashier');
      const lost = await store.toCashier({ all: !!cfg.fresh, today: dayKey(now()), code: cfg.code });
      cfg.role = 'cashier';
      delete cfg.lift;
      config.set(cfg);
      roleListeners.forEach(function (fn) {
        try { fn(cfg.fresh ? 0 : lost); } catch (ignore) { /* 畫面更新失敗不影響同步 */ }
      });
    } else {
      cfg.lift = true;
      config.set(cfg);
      await store.toAdmin();
    }
    Object.keys(changes).forEach(function (k) { changes[k] = true; });
  }

  // 變回管理，而且整份都收完了。
  function finishLift(changes) {
    if (!cfg.lift) return;
    delete cfg.lift;
    delete cfg.role;
    held = 0;
    config.set(cfg);
    store.setRole(null);
    Object.keys(changes).forEach(function (k) { changes[k] = true; });
    roleListeners.forEach(function (fn) {
      try { fn(0); } catch (ignore) { /* 畫面更新失敗不影響同步 */ }
    });
  }

  // 收銀裝置：今天以前、已經上傳的交易拿掉。沒連上網路也照做。
  async function trim(changes) {
    if (!store.isCashier()) return;
    try {
      if (await store.trimSales(dayKey(now())) > 0 && changes) changes.sales = true;
      held = await store.countHeld();
    } catch (ignore) { /* 下一次同步時再做 */ }
  }

  // 剛連結（或上次連結沒做完）：先把雲端全部抓下來，再決定這台有哪些雲端還沒有、要上傳。
  async function firstPull(changes) {
    await store.clearSyncState();
    // 這台以前是收銀、解除連結之後再連回來：手上的商品少了專案價，要讓雲端的蓋過來。
    if (role() === 'admin' && await store.getMeta('trimmed', false)) await store.toAdmin();
    await store.rebuildVoided();
    const known = {};
    let cursor = 0;
    for (;;) {
      const res = await callSync({ since: cursor, limit: PULL_LIMIT });
      noteTime(res);
      checkRole(res);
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
    await store.prepareForSync(now(), known, cfg.floor || 0);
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
      const refused = entries.filter(function (e) {
        return (res.refused || []).some(function (x) { return x.k === e.kind && x.i === e.id; });
      });
      await store.clearDirty(entries.filter(function (e) { return refused.indexOf(e) < 0; }));
      checkRole(res);
      if (refused.length > 0) await store.holdDirty(refused);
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

  // 等待核准、被取消、申請還沒送到：問雲端一次。核准了而且本來就連結著，就馬上接著同步。
  function runGate() {
    running = (async function () {
      let failed = false;
      try {
        if (cfg.joining) await joinNow();
        else await pollOnce();
      } catch (e) {
        failed = true;
      }
      if (linked()) {
        try { pending = await store.countDirty(); } catch (ignore) { /* 維持原本的數字 */ }
      }
      running = null;
      if (failed) {
        gateFailures += 1;
        schedule(RETRY_MS[Math.min(gateFailures, RETRY_MS.length) - 1]);
        emit();
        return;
      }
      gateFailures = 0;
      if (accessState() === 'none' && linked()) {
        emit();
        await run();
        return;
      }
      scheduleGate();
      emit();
    })();
    return running;
  }

  // 雲端封存過舊交易之後，log 整個換過（世代加 1）：這台記的「讀到第幾列」不能再用。
  // 雲端會擋下來並告訴我們新的世代與界線：記下來、把位置歸零，從頭再收一次。
  // 手上的資料不動，收到的照平常的規則（比較新才採用），沒傳上去的照樣補傳。
  // 正常只會遇到一次；連續好幾次都不合就當成出錯，等下次再試。
  const EPOCH_TRIES = 2;
  async function syncOnce(changes) {
    for (let tries = 0; ; tries++) {
      try {
        if (cfg.fresh) await firstPull(changes);
        await exchange(changes);
        finishLift(changes);
        return;
      } catch (e) {
        if (e && e.code === 'role' && e.role && tries < EPOCH_TRIES) {
          await changeRole(e.role, changes);
          continue;
        }
        if (!e || e.code !== 'epoch' || tries >= EPOCH_TRIES || !Number.isInteger(e.epoch) || e.epoch < 0) throw e;
        cfg.epoch = e.epoch;
        cfg.floor = Number.isInteger(e.floor) && e.floor > 0 ? e.floor : 0;
        config.set(cfg);
        await store.setCursor(0);
      }
    }
  }

  function runSync() {
    running = (async function () {
      const changes = { products: false, sales: false, promos: false, settings: false };
      state = 'syncing';
      error = '';
      errorCode = '';
      emit();
      try {
        try {
          await syncOnce(changes);
        } catch (e) {
          if (!e || e.code !== 'upgrade') throw e;
          await migrate();
          // 換版之後要等擁有人核准（或連結碼已經換過）：先停在這裡，不算出錯。
          if (accessState() !== 'none') throw syncError('gate', '');
          await syncOnce(changes);
        }
        failures = 0;
        lastSyncAt = now();
        progress = null;
        state = 'idle';
        scheduleNext();
      } catch (e) {
        progress = null;
        const code = e && e.code ? e.code : 'other';
        try { pending = await store.countDirty(); } catch (ignore) { /* 維持原本的數字 */ }
        if (code === 'gate' || gateFrom(code)) {
          // 不是壞掉，是現在不能同步（等待核准、被取消、被移除）：資料留在這台，之後補傳。
          state = 'idle';
          failures = 0;
          gateFailures = 0;
          scheduleGate();
        } else {
          errorCode = code;
          error = errorCode === 'other' ? '同步時出錯：' + (e && e.message ? e.message : '') : e.message;
          if (errorCode === 'key') {
            // 鑰匙不對，重試也沒用：等使用者重新連結。
            state = 'error';
          } else {
            state = errorCode === 'network' && !isOnline() ? 'offline' : 'error';
            failures += 1;
            schedule(RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
          }
        }
      }
      await trim(changes);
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

  function run() {
    if (!cfg) return Promise.resolve();
    if (running) return running;
    const st = accessState();
    if (st === 'waiting' || st === 'revoked' || st === 'dup') {
      cancel();
      return runGate();
    }
    // 其餘卡住的狀態（已核准等使用者按完成、申請被移除、身分對不上…）要使用者處理，不自己重試。
    if (st !== 'none' || !linked()) return Promise.resolve();
    cancel();
    return runSync();
  }

  // 這台有新的資料要上傳：過一下就同步（正在重試等待中就不提前，照原本排的時間）。
  store.onLocalChange(function () {
    if (!linked()) return;
    store.countDirty().then(function (n) {
      pending = n;
      emit();
    }).catch(function () { /* 下次同步時會更新 */ });
    if (!running && failures === 0 && errorCode !== 'key' && accessState() === 'none') schedule(LOCAL_MS);
  });

  // 舊版小程式的登記。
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

  // 解除連結或取消申請後留在這台的身分：之後連回同一支小程式，還是同一台。
  function identityOf(c) {
    if (!c || !c.deviceId) return null;
    return c.secret && c.dep ? { deviceId: c.deviceId, secret: c.secret, dep: c.dep } : { deviceId: c.deviceId };
  }

  // 用連結碼申請。回傳 { state, check, rows, device }：
  //   pending  等待核准（check 是核對碼）   approved 已核准（rows 是雲端目前有幾列）
  //   revoked  這台之前被取消了             legacy   小程式還是舊版（照舊的方式，不用核准）
  async function request(text, options) {
    const link = parseLinkCode(text);
    if (!link) throw syncError('format', '連結碼不對');
    if (linked()) throw new Error('這台已經連結了，要先解除連結');
    const saved = config.get() || {};
    let deviceId = saved.deviceId || uid();
    // 裝置密碼只給原本那一支小程式用；連到另一支就重新產生。
    let secret = saved.secret && saved.dep === link.dep ? saved.secret : makeSecret();
    const name = cleanName(options && options.name) || (typeof saved.name === 'string' ? saved.name : '');
    cancel();
    cfg = null;
    const join = function () {
      return guarded(function () {
        return send(link.dep, { v: 2, op: 'join', invite: link.key, device: Object.assign(identity(deviceId, secret), { name: name }) });
      });
    };
    // 先把身分存起來再申請：回應如果在半路不見，下次用同一組密碼再申請，才對得上同一列。
    config.set({ deviceId: deviceId, secret: secret, dep: link.dep });
    let res;
    try {
      res = await join();
      if (res.state === 'dup') {
        // 留在這台的身分因為重複使用被雲端停用了：不能再用，換一組新的去申請。
        dropTicket(deviceId);
        deviceId = uid();
        secret = makeSecret();
        config.set({ deviceId: deviceId, secret: secret, dep: link.dep });
        res = await join();
      }
    } catch (e) {
      // 小程式看不懂第 2 版（還沒更新）：照舊的方式登記。
      if (e.code === 'request' && e.need === undefined) {
        const old = await hello(link, deviceId);
        return { state: 'legacy', check: '', rows: old.rev, device: old.device };
      }
      throw e;
    }
    cfg = { v: 2, dep: link.dep, deviceId: deviceId, secret: secret, invite: link.key, name: name };
    applyState(res);
    gateFailures = 0;
    scheduleGate();
    emit();
    return { state: res.state, check: cfg.check || '', rows: cfg.ok ? cfg.ok.rows : 0 };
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
      if (!saved || !saved.dep || !saved.deviceId) return;
      if (!saved.key && saved.v !== 2) return;   // 只留著身分（解除連結後）
      cfg = saved;
      store.setRole(cfg.role);
      if (!linked()) {
        // 申請過、還沒連結（等待核准、被取消…）：接著問。
        emit();
        if (accessState() === 'waiting' || accessState() === 'revoked') schedule(0);
        return;
      }
      // 上次收資料的時候還是舊版：從頭再收一次。資料是「比較新的才採用」，重收不會弄亂。
      if (!((await store.getMeta('sync:schema', 1)) >= PULL_SCHEMA)) {
        await store.setCursor(0);
        await store.setMeta('sync:schema', PULL_SCHEMA);
      }
      store.setSync({ no: cfg.no, code: cfg.code });
      const saveSkipped = await store.getMeta('sync:skipped', []);
      skipped = Array.isArray(saveSkipped) ? saveSkipped : [];
      await trim(null);
      pending = await store.countDirty();
      // 還沒連上雲端之前，先用這台上次讀到第幾列（讀完的時候就等於雲端的列數）。
      cloudRows = await store.getCursor();
      state = 'idle';
      emit();
      schedule(0);
    },

    linked: linked,
    status: status,
    access: access,

    // 舊版小程式的連結碼（等於鑰匙）。新版小程式的連結碼不留在這台，要用 shareCode() 向雲端要。
    linkCode: function () {
      return linked() && cfg.key ? formatLinkCode({ dep: cfg.dep, key: cfg.key }) : '';
    },

    // 連結新裝置時顯示用的連結碼。新版小程式：向雲端要目前的那一組（要有網路）。
    shareCode: async function () {
      if (!linked()) return '';
      if (cfg.v !== 2) return formatLinkCode({ dep: cfg.dep, key: cfg.key });
      const res = await guarded(function () { return send(cfg.dep, { v: 2, op: 'invite', device: me() }); });
      return formatLinkCode({ dep: cfg.dep, key: res.invite });
    },

    // 這台連結的是哪一支小程式（部署編號）；沒連結回空字串。
    linkedDep: function () {
      return linked() ? cfg.dep : '';
    },

    request: request,

    // 連結前先問雲端目前有幾列資料（用來決定要不要問「合併」還是「取代」）。
    // 新版小程式要先核准才問得到：還在等就丟 pending。
    cloudInfo: async function (text) {
      const got = await request(text);
      if (got.state === 'legacy' || got.state === 'approved') return { rows: got.rows };
      throw syncError('pending', '已經送出申請，要等擁有人核准');
    },

    // 連結。options.mode：'merge' 這台的資料和雲端的合併；'replace' 先清空這台，只留雲端的。options.name：這台的名稱。
    // 已經核准（access().state 是 granted）就直接完成；否則先申請，核准了或小程式是舊版才往下做。
    // 連結碼不對或連不上雲端會丟出錯誤；之後的同步如果沒做完，這台仍算已連結，會自動重試。
    link: async function (text, options) {
      if (linked()) throw new Error('這台已經連結了，要先解除連結');
      const asked = typeof text === 'string' && text !== '' ? parseLinkCode(text) : null;
      if (typeof text === 'string' && text !== '' && !asked) throw syncError('format', '連結碼不對');
      let old = null;
      if (!(cfg && cfg.ok && (!asked || asked.dep === cfg.dep))) {
        // 申請過、還沒核准，又沒有帶連結碼：只能等。
        if (!asked && cfg && accessState() !== 'none') throw syncError('pending', '已經送出申請，要等擁有人核准');
        const got = await request(text, options);
        if (got.state === 'legacy') old = got;
        else if (got.state !== 'approved') throw syncError('pending', '已經送出申請，要等擁有人核准');
      }
      if (options && options.mode === 'replace') await store.clearShared();
      cancel();
      if (old) {
        cfg = { dep: asked.dep, key: asked.key, deviceId: deviceIdOf(), no: old.device.no, code: old.device.code, fresh: true };
        // 小程式還是舊版：它不管名稱，所以名稱只記在這台（交易會記下它）。小程式更新後換到新的方式時，拿它去認領那一列。
        const typed = cleanName(options && options.name);
        if (typed !== '') cfg.name = typed;
      } else {
        const name = cfg.name;
        cfg = { v: 2, dep: cfg.dep, deviceId: cfg.deviceId, secret: cfg.secret, no: cfg.ok.no, code: cfg.ok.code, fresh: true };
        if (name) cfg.name = name;   // 這台的名稱留著，「更多 → 多台共用」要顯示
      }
      config.set(cfg);
      store.setSync({ no: cfg.no, code: cfg.code });
      failures = 0;
      gateFailures = 0;
      skipped = [];
      await run();
      return status();
    },

    // 馬上問一次「核准了沒」（回到畫面、網路恢復、按「重新檢查」時）。做完回傳 access()。
    checkNow: function () {
      const st = accessState();
      if (st !== 'waiting' && st !== 'revoked' && st !== 'dup') return Promise.resolve(access());
      cancel();
      return run().then(access);
    },

    // 取消申請（還沒連結的裝置）：不再問雲端，這台的身分留著。雲端那一列留給擁有人處理，放著 7 天也會自己移除。
    cancelRequest: function () {
      if (!cfg || linked()) return;
      cancel();
      const keep = identityOf(cfg);
      cfg = null;
      if (keep) config.set(keep);
      else config.clear();
      gateFailures = 0;
      emit();
    },

    // 申請被移除或過期之後再申請一次（用當初那組連結碼）。asNew：換一個全新的身分再申請（身分對不上時用）。
    reapply: async function (options) {
      if (!cfg || cfg.v !== 2 || !cfg.invite) throw syncError('invite');
      if (options && options.asNew) {
        dropTicket(cfg.deviceId);
        cfg.deviceId = uid();
        cfg.secret = makeSecret();
      }
      delete cfg.lapsed;
      delete cfg.mismatch;
      delete cfg.badInvite;
      delete cfg.removed;
      cfg.joining = true;
      save();
      gateFailures = 0;
      cancel();
      await run();
      return access();
    },

    // 這個裝置被雲端停用了（同一個身分有兩支手機在用）：這台換一組新的身分，用連結碼重新申請。
    // 這台的商品、交易、還沒上傳的資料都留著，仍然算已連結；擁有人核准新的那一列之後拿到新的代號，接著同步。
    // 連結碼不對、連不上雲端會丟出錯誤，這台維持原狀（還是已停用），可以再試。做完回傳 access()。
    renew: async function (text) {
      const link = parseLinkCode(text);
      if (!link) throw syncError('format', '連結碼不對');
      if (!cfg || cfg.v !== 2 || !linked() || accessState() !== 'dup') throw new Error('這台現在不需要換新的身分');
      if (link.dep !== cfg.dep) throw syncError('format', '這組連結碼是另一份資料的。請用這台原本連結的那一份試算表的連結碼。');
      cancel();
      if (running) {
        try { await running; } catch (ignore) { /* 做到哪裡算哪裡 */ }
      }
      cancel();
      let res;
      let next;
      try {
        // 等的那一下狀態可能變了（例如擁有人剛好把勾打回去，這台已經恢復）。
        if (!cfg || accessState() !== 'dup') throw new Error('這台現在不需要換新的身分');
        if (!renewing) renewing = { id: uid(), secret: makeSecret() };
        next = renewing;
        const name = cfg.name || '';
        res = await guarded(function () {
          return send(link.dep, { v: 2, op: 'join', invite: link.key, device: Object.assign(identity(next.id, next.secret), { name: name }) });
        });
        if (!cfg) throw new Error('這台已經解除連結');
      } catch (e) {
        // 沒有換成：上面把計時器取消了，照現在的狀態把下一次排回去。
        resume();
        throw e;
      }
      // 申請送到了：從這裡起這台就是新的身分。
      dropTicket(cfg.deviceId);
      cfg.deviceId = next.id;
      cfg.secret = next.secret;
      cfg.invite = link.key;
      delete cfg.check;
      delete cfg.wait;
      delete cfg.revoked;
      renewing = null;
      gateFailures = 0;
      applyState(res);
      if (accessState() === 'none' && linked()) {
        // 馬上就核准了（平常不會，要等擁有人打勾）：接著同步。
        emit();
        await run();
        return access();
      }
      scheduleGate();
      emit();
      return access();
    },

    // 解除連結：這台的資料留著，不再同步。這台的識別碼也留著，之後連回來還是同一個代號。
    // options.forget：連識別碼也丟掉（清除全部資料時用——流水號歸零了，不能再沿用同一個代號）。
    unlink: async function (options) {
      cancel();
      if (running) {
        try { await running; } catch (ignore) { /* 做到哪裡算哪裡 */ }
      }
      cancel();
      const keep = identityOf(cfg || config.get());
      cfg = null;
      renewing = null;
      if (keep && !(options && options.forget)) {
        config.set(keep);
      } else {
        config.clear();
        if (tickets) tickets.clear();
      }
      store.setSync(null);
      store.setRole(null);
      await store.clearSyncState();
      state = 'off';
      pending = 0;
      lastSyncAt = null;
      error = '';
      errorCode = '';
      clockOff = false;
      cloudRows = 0;
      skipped = [];
      held = 0;
      progress = null;
      failures = 0;
      gateFailures = 0;
      emit();
    },

    // 立刻同步一次；做完（不論成功失敗）回傳狀態。
    // 有人碰了這台（點畫面、打字、刷條碼、回到 App）：接下來同步得勤一點；離上次同步已經有一陣子就馬上做。
    // 只會把排定的那一次提前，不會往後延；失敗後等著重試時不提前。
    touch: function () {
      touchedAt = now();
      if (timer === null || running || failures > 0 || lastSyncAt === null) return;
      if (!linked() || accessState() !== 'none' || !canHurry()) return;
      const wait = Math.max(0, lastSyncAt + FAST_MS - now());
      if (now() + wait < timerDue) schedule(wait, true);
    },

    syncNow: function () {
      if (!linked()) return Promise.resolve(status());
      cancel();
      return run().then(status);
    },

    onStatus: function (fn) { statusListeners.push(fn); },
    // 這台的權限變了。fn(lost)：變成收銀時，有幾項還沒上傳的修改雲端不收、已經丟掉。
    onRole: function (fn) { roleListeners.push(fn); },
    onRemote: function (fn) { remoteListeners.push(fn); }
  };
}
