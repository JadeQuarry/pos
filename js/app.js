// 啟動程式：開資料庫、接上各分頁、切換分頁、處理掃描槍。

import { openStore } from './store.js';
import { dayKey, madeBy, indexByBarcode } from './core.js';
import { createSync } from './sync.js';
import { guessDeviceName, cloudNearlyFull, lockWith } from './sync-core.js';
import { dailySummary, backupDue } from './csv.js';
import { priceCart, markedIdsFor } from './promo.js';
import { createScanDetector, classifyKey, keyCharFromEvent } from './scanner.js';
import { createLocator } from './geo.js';
import { $, $all, money, toast, beep, setSound, initDialogs, topDialog } from './ui.js';
import { initProductForm } from './product-form.js';
import { initPayDialog } from './pay-dialog.js';
import { initCheckout } from './view-checkout.js';
import { initProducts } from './view-products.js';
import { initSales } from './view-sales.js';
import { initMore } from './view-more.js';
import { initPromos } from './view-promos.js';
import { initVendors } from './view-vendors.js';
import { initSync } from './view-sync.js';

// 左上角與分頁標題：已經取了裝置名稱（申請連結時取的）就顯示它，否則顯示這個。
const DEFAULT_TITLE = 'POS 收銀';

// 多台共用的連結設定（小程式位置、這台的裝置密碼與編號；申請時的連結碼）只放在這裡，不進資料庫與備份檔。
const SYNC_STORAGE_KEY = 'pos-sync';

const syncConfig = {
  get: function () {
    try {
      const value = JSON.parse(localStorage.getItem(SYNC_STORAGE_KEY));
      return value && typeof value === 'object' ? value : null;
    } catch (e) {
      return null;
    }
  },
  set: function (value) {
    try { localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(value)); } catch (e) { /* 存不了：這次開著的期間照常同步，重開後要重新連結 */ }
  },
  clear: function () {
    try { localStorage.removeItem(SYNC_STORAGE_KEY); } catch (e) { /* 沒有也沒關係 */ }
  }
};

// 號碼牌（一個裝置只給一支手機用；js/sync.js 開頭有說明）另外存一格，和上面的連結設定一樣只放在這台。
// 分開存的原因：連結設定常常整份重寫，同一支手機開兩個畫面時，比較舊的那個畫面會把新的號碼牌蓋掉；
// 這一格只在收到新號碼牌的那一刻寫入，內容是 { 裝置識別碼: { t: 號碼牌, n: 雲端發號的次序 } }。
// 存不進去（空間滿了、瀏覽器不讓存）時先記在記憶體，這次開著的期間照常用。
const TICKET_STORAGE_KEY = 'pos-sync-ticket';
let ticketMemory = null;

const syncTickets = {
  get: function () {
    try {
      const value = JSON.parse(localStorage.getItem(TICKET_STORAGE_KEY));
      if (value && typeof value === 'object') return value;
    } catch (e) { /* 讀不到就用記憶體裡的 */ }
    return ticketMemory;
  },
  set: function (value) {
    ticketMemory = value;
    try { localStorage.setItem(TICKET_STORAGE_KEY, JSON.stringify(value)); } catch (e) { /* 存不了：見上面的說明 */ }
  },
  clear: function () {
    ticketMemory = null;
    try { localStorage.removeItem(TICKET_STORAGE_KEY); } catch (e) { /* 沒有也沒關係 */ }
  }
};

// 今天做了幾次「有人在用」的快同步（js/sync.js 的 FAST_PER_DAY）。存起來，重開 App 才不會重新算。
const PACE_STORAGE_KEY = 'pos-sync-pace';
let paceMemory = null;

const syncPace = {
  get: function () {
    try {
      const value = JSON.parse(localStorage.getItem(PACE_STORAGE_KEY));
      if (value && typeof value === 'object') return value;
    } catch (e) { /* 讀不到就用記憶體裡的 */ }
    return paceMemory;
  },
  set: function (value) {
    paceMemory = value;
    try { localStorage.setItem(PACE_STORAGE_KEY, JSON.stringify(value)); } catch (e) { /* 存不了：這次開著的期間照算 */ }
  }
};

// 同一支手機開好幾個畫面時，讓它們一次只有一個在連雲端（瀏覽器的 Web Locks）。
// 很舊的瀏覽器沒有這個功能：那就只在各自的畫面裡排隊。最多排 40 秒（一次連線最久 25 秒），
// 還輪不到就不等了：佔著鎖的那個畫面可能被系統凍住了，同步不能因此停擺。
const syncLock = lockWith(typeof navigator !== 'undefined' ? navigator.locks : undefined, 'pos-sync', 40000);

// 用「…/pos/#link=連結碼」開啟時，把網址裡的連結碼拿出來，並立刻從網址列拿掉（連結碼不留在網址與瀏覽紀錄的這一頁）。
// 回傳原本的網址；不是這種網址就回傳空字串。
function takeLinkFromUrl() {
  const href = location.href;
  if ((location.hash || '').indexOf('#link=') !== 0) return '';
  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch (e) {
    location.hash = '';
  }
  return href;
}

// 頁首定位標示上的字。
const GPS_CHIP_TEXT = { ok: '已定位', searching: '定位中', denied: '未允許', unsupported: '無定位' };

function isEditable(el) {
  if (!el || el.disabled || el.readOnly) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  return ['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].indexOf(el.type) < 0;
}

function acceptsScan(el) {
  return !!el && el.getAttribute && el.getAttribute('data-scan') === 'accept';
}

// 離線快取（Service Worker）。有新版時不自動切換，等使用者按更新鍵，
// 才不會結帳到一半畫面被換掉。
function initOffline() {
  if (!('serviceWorker' in navigator)) return;
  const btn = $('#btnUpdate');
  let waiting = null;
  let updating = false;

  function offer(worker) {
    waiting = worker;
    btn.hidden = false;
  }

  function track(worker) {
    worker.addEventListener('statechange', function () {
      // 已經有舊版在服務時，新版裝好才算「有更新」；第一次安裝不算。
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker);
    });
  }

  navigator.serviceWorker.register('sw.js').then(function (reg) {
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    if (reg.installing) track(reg.installing);
    reg.addEventListener('updatefound', function () {
      if (reg.installing) track(reg.installing);
    });
    // 每次回到這個 App 就順便看看有沒有新版；沒網路時略過。
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') reg.update().catch(function () {});
    });
  }).catch(function () { /* 不支援或被封鎖時照常使用，只是不能離線 */ });

  btn.addEventListener('click', function () {
    if (!waiting) return;
    updating = true;
    btn.disabled = true;
    waiting.postMessage('skip-waiting');
  });

  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (updating) location.reload();
  });
}

async function main() {
  let linkFromUrl = takeLinkFromUrl();
  const store = await openStore();
  // 多台共用的同步引擎。畫面都接好之後才啟動（見下面的 sync.start），別台的資料進來時畫面才收得到通知。
  const sync = createSync({
    store: store,
    config: syncConfig,
    tickets: syncTickets,
    lock: syncLock,
    isOnline: function () { return navigator.onLine !== false; },
    isVisible: function () { return document.visibilityState === 'visible'; },
    pace: syncPace,
    // 這台的預設名稱（已連結的舊裝置換到「要核准」的新方式時，寫進試算表給擁有人認）。
    deviceName: function () { return guessDeviceName(navigator.userAgent, navigator.maxTouchPoints); }
  });
  async function readProductOrder() {
    const order = await store.getMeta('productOrder', []);
    return Array.isArray(order) ? order : [];
  }
  const state = {
    products: [],
    byBarcode: {},
    productOrder: [],      // 「選商品」裡自己排的順序（商品編號的清單；空的就是照品名）
    promos: [],            // 優惠清單
    vendors: [],           // 公司名單 [{ id, name }]
    activePromoId: null,   // 目前開著哪一個優惠（一次只開一個）
    mode: null,            // 現在是零售還是批發、選了哪一家公司（收銀頁管，見 view-checkout.js 的 modeOf）
    tab: 'checkout',
    settings: {
      sound: await store.getMeta('sound', true),
      autoFocus: await store.getMeta('autoFocus', false),
      // 記錄位置預設開啟（1.4.3 起）：沒動過開關的裝置是開的；自己關掉過的（存的是 false）維持關閉。
      gps: await store.getMeta('gps', true)
    }
  };
  const locator = createLocator(navigator.geolocation || null);
  const views = {};
  const listeners = {};

  const ctx = {
    store: store,
    state: state,
    sync: sync,

    on: function (name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
    },
    emit: function (name) {
      (listeners[name] || []).forEach(function (fn) { fn(); });
    },

    // 這台的權限是不是「收銀」（只能零售結帳、只看今天的零售）。
    isCashier: function () { return store.isCashier(); },
    // 這筆是不是這台開的。
    madeHere: function (sale) { const device = store.getSync(); return madeBy(sale, device ? device.code : ''); },

    findByBarcode: function (code) {
      return code && Object.prototype.hasOwnProperty.call(state.byBarcode, code) ? state.byBarcode[code] : null;
    },

    reloadProducts: async function () {
      state.products = await store.getAllProducts();
      state.byBarcode = indexByBarcode(state.products);
      state.productOrder = await readProductOrder();
      ctx.emit('products');
    },

    // 存下「選商品」的排列順序。畫面由呼叫的人自己更新（拖曳放開時清單已經是新的順序）。
    setProductOrder: async function (ids) {
      await store.setMeta('productOrder', ids);
      state.productOrder = ids;
    },

    // ---------- 位置 ----------

    // 加入品項或結帳當下要記的位置；沒開「記錄位置」或還沒定到位時是 null，不會等。
    currentLoc: function () {
      return state.settings.gps ? locator.current() : null;
    },

    // ---------- 優惠 ----------

    reloadPromos: async function () {
      state.promos = await store.getPromos();
      state.activePromoId = await store.getActivePromoId();
      ctx.emit('promos');
    },

    // 名單真的有變才通知：別台改任何共用的設定都會走到這裡，不能每次都把正在打的專案價、選公司的選單重畫。
    reloadVendors: async function () {
      const before = JSON.stringify(state.vendors);
      state.vendors = await store.getVendors();
      if (JSON.stringify(state.vendors) !== before) ctx.emit('vendors');
    },

    // 開啟某個優惠（會關掉其他的）；傳 null 為不使用優惠。
    setActivePromo: async function (id) {
      await store.setActivePromo(id);
      await ctx.reloadPromos();
    },

    activePromo: function () {
      return state.promos.filter(function (p) { return p.id === state.activePromoId; })[0] || null;
    },

    // 結帳要帶進資料庫的優惠資訊：開著的優惠，以及哪些商品標記了它。
    promoInput: function () {
      const promo = ctx.activePromo();
      return { promo: promo, markedIds: promo ? markedIdsFor(state.products, promo.id) : {} };
    },

    // 用目前開著的優惠算出清單的原價、折扣與應收。
    price: function (cart) {
      const input = ctx.promoInput();
      return priceCart(cart, input.promo, input.markedIds);
    },

    // 交易有變動（結帳、作廢、批發結清）：庫存、今日營業額、備份提醒都要更新。
    afterSale: async function () {
      await ctx.reloadProducts();
      await refreshToday();
      await refreshMoreDot();
      ctx.emit('sales');
    },

    // ---------- 多台共用 ----------

    // 這段文字如果是連結碼，就開啟連結確認並回傳 true。
    tryLinkCode: function (text) {
      return !!views.sync && views.sync.tryLink(text);
    },

    // 下載一份備份檔（連結時選「取代」之前會先做）。
    downloadBackup: function () {
      return views.more.downloadBackup();
    },

    // 整份資料可能都變了（剛連結、剛收到別台的資料）：全部重新讀取。
    reloadAll: async function () {
      await ctx.reloadProducts();
      await ctx.reloadPromos();
      await ctx.reloadVendors();
      applySettings();
      await refreshToday();
      await refreshMoreDot();
      ctx.emit('sales');
    },

    layoutHeader: layoutHeader,
    switchTab: switchTab,
    applySettings: applySettings
  };

  // 定位與同步兩個標示都在時，手機的頁首會太擠，交給樣式把正常的那個縮成只剩圖示。
  function layoutHeader() {
    const both = !$('#gpsChip').hidden && !$('#syncChip').hidden;
    $('#top').classList.toggle('chips-2', both);
  }

  // 左上角與分頁標題顯示這台的裝置名稱（1.4.4 起；以前顯示的店名已經拿掉）。
  // 名稱是申請連結時取的，核准之後以擁有人在試算表那一格寫的為準；沒有名稱（沒連結）就顯示「POS 收銀」。
  function renderTitle() {
    const name = sync.access().name;
    $('#appTitle').textContent = name || DEFAULT_TITLE;
    document.title = name ? name + '｜POS 收銀' : DEFAULT_TITLE;
  }

  function applySettings() {
    renderTitle();
    setSound(state.settings.sound);
    views.checkout.applyAutoFocus(state.settings.autoFocus);
    applyGps();
    refocusScanBox();
  }

  // 權限是「收銀」時，管理才有的都收起來（class 是 admin-only 的，見 app.css）；正停在商品頁就回到收銀。
  function applyRole() {
    const on = ctx.isCashier();
    const changed = document.body.classList.contains('cashier') !== on;
    document.body.classList.toggle('cashier', on);
    if (on && state.tab === 'products') switchTab('checkout');
    if (changed) ctx.emit('role');
  }

  // ---------- 定位 ----------

  function gpsDetail() {
    const status = locator.status();
    if (status === 'ok') {
      const loc = locator.current();
      return '已定位' + (loc && loc.acc !== null ? '，誤差約 ' + loc.acc + ' 公尺' : '') + '。';
    }
    if (status === 'searching') return '定位中。在戶外或靠窗比較快；還沒定到位就加入的品項，結帳時會用當下的位置補上。';
    if (status === 'denied') return '瀏覽器沒有允許定位，目前不會記錄位置。請到瀏覽器的網站設定把「位置」改成允許，再把這個開關關掉重開。';
    if (status === 'unsupported') return '這台裝置或瀏覽器不支援定位，不會記錄位置。';
    return '';
  }

  function renderGps() {
    const on = !!state.settings.gps;
    const status = locator.status();
    const chip = $('#gpsChip');
    chip.hidden = !on || status === 'off';
    chip.className = 'gps-chip' + (status === 'ok' ? ' ok' : (status === 'searching' ? '' : ' bad'));
    $('#gpsChipText').textContent = GPS_CHIP_TEXT[status] || '';
    const info = $('#gpsInfo');
    info.textContent = on ? '定位狀態：' + gpsDetail() : '';
    info.hidden = !on || status === 'off';
    layoutHeader();
  }

  // 開關打開就開始追蹤（第一次瀏覽器會詢問是否允許），關掉就停。
  function applyGps() {
    const on = !!state.settings.gps;
    if (on && locator.status() === 'off') locator.start();
    else if (!on && locator.status() !== 'off') locator.stop();
    renderGps();
  }

  locator.onChange(renderGps);
  $('#gpsChip').addEventListener('click', function () {
    toast(gpsDetail(), locator.status() === 'ok' ? undefined : 'warn');
  });
  // App 到背景時停止追蹤省電；回到前景再接著追，位置太舊就重新定位。
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') locator.resume();
    else locator.pause();
  });

  // 「自動停在條碼輸入框」開啟時：在收銀頁、沒有視窗開著、使用者也沒在別的欄位打字，就把焦點放回條碼框。
  function refocusScanBox() {
    if (!state.settings.autoFocus || state.tab !== 'checkout' || topDialog()) return;
    const box = $('#scanBox');
    const active = document.activeElement;
    if (active === box || isEditable(active)) return;
    try { box.focus({ preventScroll: true }); } catch (e) { box.focus(); }
  }

  // 「更多」分頁上的提醒點。
  // 沒連結：超過 7 天沒備份、期間又有新交易。
  // 已連結多台共用：不提醒備份（資料在雲端也有一份，還沒傳上去的由頁首的同步標示提醒）；
  // 改成雲端的紀錄累積太多、試算表快滿的時候提醒，說明寫在「更多」最上面。
  async function refreshMoreDot() {
    const tab = $('#tabs [data-tab="more"]');
    if (sync.linked()) {
      if (!ctx.isCashier() && cloudNearlyFull(sync.status().cloudRows)) tab.classList.add('has-dot');
      else tab.classList.remove('has-dot');
      return;
    }
    const last = await store.getMeta('lastBackupAt', null);
    const sales = last ? await store.getSalesInRange(dayKey(last), '9999-12-31') : await store.getAllSales();
    const due = backupDue(last, sales.map(function (s) { return s.time; }), Date.now());
    if (sync.linked()) return;   // 查資料的這段時間剛好連結了：交給上面那一段
    if (due) tab.classList.add('has-dot');
    else tab.classList.remove('has-dot');
  }

  async function refreshToday() {
    // 收銀看得到別台的交易，但這裡只算自己這台的，才對得上手邊的錢。
    const list = await store.getSalesByDay(dayKey(Date.now()));
    const summary = dailySummary(ctx.isCashier() ? list.filter(ctx.madeHere) : list)[0];
    $('#todayTotal').textContent = money(summary ? summary.total : 0);
  }

  function switchTab(name) {
    state.tab = name;
    $all('.view').forEach(function (v) { v.hidden = v.id !== 'view-' + name; });
    $all('#tabs button').forEach(function (b) {
      if (b.getAttribute('data-tab') === name) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    if (views[name] && views[name].show) views[name].show();
    ctx.emit('tab');
    refocusScanBox();
  }

  initDialogs();
  await ctx.reloadProducts();
  await ctx.reloadPromos();
  await ctx.reloadVendors();
  ctx.productForm = initProductForm(ctx);
  ctx.pay = initPayDialog(ctx);
  views.checkout = initCheckout(ctx);
  ctx.on('products', views.checkout.refreshProducts);
  views.products = initProducts(ctx);
  views.sales = initSales(ctx);
  views.more = initMore(ctx);
  ctx.promos = initPromos(ctx);
  ctx.vendors = initVendors(ctx);
  views.sync = initSync(ctx);
  ctx.on('backup', refreshMoreDot);
  ctx.on('linked', refreshMoreDot);
  ctx.on('linked', applyRole);
  // 擁有人在試算表改了這台的權限。
  sync.onRole(async function (lost) {
    applyRole();
    try { await ctx.reloadAll(); } catch (e) { /* 讀取失敗：下次同步或切換分頁時會再更新 */ }
    toast(ctx.isCashier() ? '這台的權限是「收銀」：只能零售結帳。' + (lost > 0 ? '還沒上傳的 ' + lost + ' 項修改（商品、優惠或設定）雲端沒有收。' : '')
      : '這台的權限改成「管理」了。', lost > 0 ? 'warn' : undefined);
  });
  // 申請、核准、解除連結、擁有人改了名稱：同步的狀態一有變動，左上角的裝置名稱就跟著更新。
  sync.onStatus(renderTitle);
  // 每次同步都會知道雲端的紀錄有幾列：太多了就在「更多」分頁標提醒點，降回來就拿掉。
  sync.onStatus(refreshMoreDot);

  // 別台的資料套用進來之後，把受影響的畫面重新讀一次。
  sync.onRemote(async function (changes) {
    try {
      // 別台重排了商品位置：清單要照新的順序重畫。
      const reordered = changes.settings && JSON.stringify(await readProductOrder()) !== JSON.stringify(state.productOrder);
      if (changes.products || reordered) await ctx.reloadProducts();
      if (changes.promos || changes.settings) await ctx.reloadPromos();
      if (changes.settings) await ctx.reloadVendors();
      if (changes.sales) {
        await refreshToday();
        ctx.emit('sales');
      }
    } catch (e) { /* 讀取失敗：下次同步或切換分頁時會再更新 */ }
  });

  // 之前連結過就接著同步。這時畫面還沒顯示、不能結帳，所以單號一定帶得到這台的代號。
  await sync.start();
  applyRole();

  // 網路恢復、或回到這個 App 時，馬上同步一次（放在背景時計時器可能被暫停）。
  // 還在等擁有人核准的裝置：馬上問一次「核准了沒」。
  window.addEventListener('online', function () {
    if (sync.linked()) sync.syncNow();
    else sync.checkNow();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (sync.linked()) sync.syncNow();
    else sync.checkNow();
    sync.touch();
  });

  // 有人在用這台的時候同步得勤一點（約 15 秒一次）；剛打開 App 也算。掃描槍等同鍵盤。
  sync.touch();
  ['pointerdown', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () { sync.touch(); }, { capture: true, passive: true });
  });

  // 點完按鈕或關掉視窗後，焦點常會跑掉；稍等畫面更新完再放回條碼框。
  document.addEventListener('click', function () { setTimeout(refocusScanBox, 0); });
  $all('dialog').forEach(function (dlg) {
    dlg.addEventListener('close', function () { setTimeout(refocusScanBox, 0); });
  });

  $('#tabs').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-tab]');
    if (btn) switchTab(btn.getAttribute('data-tab'));
  });
  $('#todayChip').addEventListener('click', function () { switchTab('sales'); });

  // App 放在背景過夜再回來時，「今日」要換成新的一天。
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') refreshToday();
  });

  // ---------- 掃描槍 ----------
  // 掃描槍等同一把打字很快、最後按 Enter 的鍵盤。在整頁最前面攔截按鍵，
  // 判定為掃描時就不讓 Enter 再去觸發按鈕或送出表單。

  const detector = createScanDetector();
  let snapshot = null;

  function restore(snap, value) {
    if (snap.el.value === value) return;
    snap.el.value = value;
    snap.el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function routeScan(rawCode) {
    const code = rawCode.trim();
    if (!code) return;
    ctx.pay.dismissIfFinished();   // 上一筆的完成畫面還開著就收起，繼續處理這次掃描
    // 刷到的是「連結新裝置」的 QR 碼：開啟連結確認，不當成商品條碼。
    if (ctx.tryLinkCode(code)) return;
    const dlg = topDialog();
    if (dlg && dlg.id === 'dlgProduct') { ctx.productForm.setBarcode(code); return; }
    if (dlg && dlg.id !== 'dlgPicker') {
      beep('error');
      toast('請先關閉視窗再刷條碼', 'error');
      return;
    }
    if (!dlg && views[state.tab] && views[state.tab].handleScan && state.tab !== 'checkout') {
      views[state.tab].handleScan(code);
      return;
    }
    if (state.tab !== 'checkout') switchTab('checkout');
    views.checkout.handleScan(code);
  }

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const kind = classifyKey(e);
    const editable = isEditable(e.target);
    const result = detector.feed({
      kind: kind,
      char: kind === 'char' ? keyCharFromEvent(e) : '',
      time: Date.now(),
      inEditable: editable
    });
    // 一串輸入的第一個字：記下輸入框原本的內容，萬一事後判定是掃描才能還原。
    if (kind === 'char' && detector.peek().buffer.length === 1) {
      snapshot = editable ? { el: e.target, value: e.target.value } : null;
    }
    if (!result) return;

    e.preventDefault();
    e.stopPropagation();
    const snap = snapshot;
    snapshot = null;
    if (snap && result.startedInEditable) {
      // 條碼欄：整欄換成這次刷到的條碼；收銀頁的條碼框清空；其他欄位還原成刷之前的內容。
      const value = snap.el === $('#scanBox') ? '' : (acceptsScan(snap.el) ? result.code.trim() : snap.value);
      restore(snap, value);
      // 輸入法可能在這之後才把組字中的內容寫進欄位，稍後再還原一次。
      setTimeout(function () { restore(snap, value); }, 60);
    }
    routeScan(result.code);
  }, true);

  // ---------- 完成啟動 ----------

  applySettings();
  await refreshToday();
  await refreshMoreDot();
  switchTab('checkout');
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(function () { /* 沒拿到持久化也能用，只是要記得備份 */ });
  }
  document.documentElement.setAttribute('data-ready', '1');
  // 畫面顯示出來之後才能聚焦（隱藏中的元素收不到焦點）。
  refocusScanBox();
  initOffline();

  // 用連結網址開啟（掃了「連結新裝置」的 QR 碼）：問要不要連結。App 已經開著時再掃一次也一樣。
  if (linkFromUrl) ctx.tryLinkCode(linkFromUrl);
  linkFromUrl = '';
  window.addEventListener('hashchange', function () {
    const href = takeLinkFromUrl();
    if (href) ctx.tryLinkCode(href);
  });
}

main().catch(function (e) {
  const box = document.getElementById('fatal');
  box.textContent = '無法啟動：' + (e && e.message ? e.message : e) + '。請確認不是在無痕模式，並重新整理頁面。';
  box.hidden = false;
  document.documentElement.setAttribute('data-ready', '1');
});
