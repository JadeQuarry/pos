// 更多頁：匯出 CSV、備份與還原（沒連結多台共用時才顯示）、設定、資料與版本。

import { dayKey, dateTimeText, monthStart, searchProducts, CART_STORAGE_KEY } from './core.js';
import {
  productsCsv, salesDetailCsv, salesListCsv, dailySummaryCsv,
  resolveRange, exportFileName, backupFileName, buildBackup, validateBackup
} from './csv.js';
import { $, $all, toast, confirmBox, downloadFile, isSubmitEnter } from './ui.js';
import { APP_VERSION } from './version.js';

const CSV_MIME = 'text/csv';
const EXPORTS = {
  detail: { title: '銷售明細', build: salesDetailCsv },
  list: { title: '交易清單', build: salesListCsv },
  daily: { title: '每日彙總', build: dailySummaryCsv }
};

function today() {
  return dayKey(Date.now());
}

function canShareFiles() {
  try {
    return !!(navigator.share && navigator.canShare &&
      navigator.canShare({ files: [new File(['x'], 'x.csv', { type: CSV_MIME })] }));
  } catch (e) {
    return false;
  }
}

function readText(file) {
  return new Promise(function (resolve, reject) {
    const reader = new FileReader();
    reader.onload = function () { resolve(String(reader.result)); };
    reader.onerror = function () { reject(reader.error || new Error('讀不到檔案')); };
    reader.readAsText(file, 'utf-8');
  });
}

export function initMore(ctx) {
  const store = ctx.store;
  const settings = ctx.state.settings;
  const fromInput = $('#exportFrom');
  const toInput = $('#exportTo');
  const restoreInput = $('#restoreFile');

  let rangeKind = 'today';

  // ---------- 匯出 ----------

  function currentRange() {
    return resolveRange(rangeKind, today(), fromInput.value, toInput.value);
  }

  function renderRange() {
    $all('#exportRange button').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-range') === rangeKind ? 'true' : 'false');
    });
    $('#exportCustom').hidden = rangeKind !== 'custom';
    const r = currentRange();
    let text;
    if (r.error) text = r.error;
    else if (!r.from) text = '全部期間的交易';
    else if (r.from === r.to) text = r.from + ' 的交易';
    else text = r.from + ' 至 ' + r.to + ' 的交易';
    $('#exportRangeText').textContent = text;
  }

  $('#exportRange').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-range]');
    if (!btn) return;
    rangeKind = btn.getAttribute('data-range');
    if (rangeKind === 'custom' && !fromInput.value && !toInput.value) {
      fromInput.value = monthStart(today());
      toInput.value = today();
    }
    renderRange();
  });
  fromInput.addEventListener('change', renderRange);
  toInput.addEventListener('change', renderRange);

  // 組出要匯出的檔名與內容；沒有資料或期間有誤時提示並回傳 null。
  async function buildExport(kind) {
    if (kind === 'products') {
      const products = searchProducts(ctx.state.products, '', '');
      if (products.length === 0) { toast('還沒有商品，沒有東西可以匯出', 'warn'); return null; }
      return { name: exportFileName('商品清單', { from: today(), to: today() }), text: productsCsv(products, ctx.state.promos) };
    }
    const range = currentRange();
    if (range.error) { toast(range.error, 'error'); return null; }
    const sales = range.from ? await store.getSalesInRange(range.from, range.to) : await store.getAllSales();
    if (sales.length === 0) { toast('這段期間沒有交易，沒有東西可以匯出', 'warn'); return null; }
    return { name: exportFileName(EXPORTS[kind].title, range), text: EXPORTS[kind].build(sales) };
  }

  $('#view-more').addEventListener('click', async function (e) {
    const exportBtn = e.target.closest('[data-export]');
    const shareBtn = e.target.closest('[data-share]');
    if (!exportBtn && !shareBtn) return;
    let file;
    try {
      file = await buildExport((exportBtn || shareBtn).getAttribute(exportBtn ? 'data-export' : 'data-share'));
    } catch (err) {
      toast('匯出失敗：' + err.message, 'error');
      return;
    }
    if (!file) return;
    if (exportBtn) {
      downloadFile(file.name, file.text, CSV_MIME + ';charset=utf-8');
      toast('已下載 ' + file.name);
      return;
    }
    try {
      await navigator.share({ files: [new File([file.text], file.name, { type: CSV_MIME })], title: file.name });
    } catch (err) {
      // 使用者自己關掉分享視窗不算錯誤。
      if (!err || err.name !== 'AbortError') toast('無法分享：' + (err && err.message ? err.message : err), 'error');
    }
  });

  // ---------- 備份與還原 ----------

  // 已連結多台共用的裝置不顯示這一塊：資料已經在使用者的 Google 試算表，各台也都有一份。
  // 沒連結（含申請了還在等核准）的裝置，資料只在這一台，照舊顯示。
  // 連結時選「用雲端的取代這台」之前自動存的那一份備份不受影響（那時還沒連結）。
  async function renderBackupInfo() {
    const linked = ctx.sync.linked();
    $('#backupSheet').hidden = linked;   // 先收起來再去讀資料庫，畫面才不會閃一下
    if (linked) return;
    const last = await store.getMeta('lastBackupAt', null);
    $('#backupInfo').textContent = last
      ? '上次備份：' + dateTimeText(last).slice(0, 16)
      : '尚未備份。資料只存在這台裝置，建議每週下載一次備份檔。';
  }

  // 下載一份備份檔。失敗會丟出錯誤。
  async function downloadBackup() {
    const data = await store.exportAll();
    const now = Date.now();
    const backup = buildBackup({ products: data.products, sales: data.sales, meta: data.meta, exportedAt: now });
    downloadFile(backupFileName(now), JSON.stringify(backup), 'application/json');
    await store.setMeta('lastBackupAt', now);
    await renderBackupInfo();
    ctx.emit('backup');
  }

  $('#btnBackup').addEventListener('click', async function () {
    try {
      await downloadBackup();
    } catch (e) {
      toast('備份失敗：' + e.message, 'error');
      return;
    }
    toast('已下載備份檔');
  });

  $('#btnRestore').addEventListener('click', function () {
    // 還原是把整份資料換掉；連結中這樣做，各台的資料會對不起來。
    if (ctx.sync.linked()) {
      toast('已連結多台共用時不能還原備份。要還原的話，先解除連結。', 'warn');
      return;
    }
    restoreInput.click();
  });

  restoreInput.addEventListener('change', async function () {
    const file = restoreInput.files && restoreInput.files[0];
    restoreInput.value = '';
    if (!file) return;
    let backup = null;
    try {
      backup = JSON.parse(await readText(file));
    } catch (e) {
      backup = null;
    }
    const checked = validateBackup(backup);
    if (!checked.ok) { toast(checked.error, 'error'); return; }
    const yes = await confirmBox({
      title: '用備份檔取代目前的資料？',
      message: '備份檔內容：商品 ' + backup.products.length + ' 項、交易 ' + backup.sales.length + ' 筆' +
        (backup.exportedAt ? '，備份時間 ' + dateTimeText(backup.exportedAt).slice(0, 16) : '') +
        '。\n這台裝置上現有的商品、交易與設定會被取代，不能復原。',
      okText: '還原',
      danger: true
    });
    if (!yes) return;
    try {
      await store.importAll(backup);
    } catch (e) {
      toast('還原失敗，原本的資料沒有變動：' + e.message, 'error');
      return;
    }
    restart();
  });

  // 整份資料換掉之後，重新載入讓每個畫面都從新資料開始。
  function restart() {
    try { localStorage.removeItem(CART_STORAGE_KEY); } catch (e) { /* 沒有也沒關係 */ }
    location.reload();
  }

  // ---------- 設定 ----------

  async function saveShopName() {
    const name = $('#setShopName').value.trim();
    await store.setMeta('shopName', name);
    settings.shopName = name;
    $('#setShopName').value = name;
    ctx.applySettings();
    toast(name ? '已儲存店名' : '已清除店名');
  }
  $('#btnShopSave').addEventListener('click', saveShopName);
  $('#setShopName').addEventListener('keydown', function (e) {
    if (isSubmitEnter(e)) { e.preventDefault(); saveShopName(); }
  });

  $('#setSound').addEventListener('change', async function () {
    settings.sound = $('#setSound').checked;
    await store.setMeta('sound', settings.sound);
    ctx.applySettings();
  });

  $('#setAutoFocus').addEventListener('change', async function () {
    settings.autoFocus = $('#setAutoFocus').checked;
    await store.setMeta('autoFocus', settings.autoFocus);
    ctx.applySettings();
  });

  $('#setGps').addEventListener('change', async function () {
    settings.gps = $('#setGps').checked;
    await store.setMeta('gps', settings.gps);
    ctx.applySettings();
  });

  // ---------- 資料與版本 ----------

  async function renderStorageInfo() {
    let persisted = false;
    try {
      persisted = !!(navigator.storage && navigator.storage.persisted && await navigator.storage.persisted());
    } catch (e) {
      persisted = false;
    }
    // 已連結時沒有「備份與還原」那一塊，所以不叫人去下載備份檔。
    const linked = ctx.sync.linked();
    let local;
    if (persisted) local = '資料存在這台裝置，已設為長期保存，瀏覽器不會自動清掉。';
    else if (linked) local = '資料存在這台裝置的瀏覽器裡，裝置空間不足或清除瀏覽資料時可能被清掉。';
    else local = '資料存在這台裝置的瀏覽器裡。裝置空間不足或清除瀏覽資料時可能被清掉，請定期下載備份檔。';
    $('#storageInfo').textContent = local + (linked ? '已連結多台共用，你的 Google 試算表裡也有一份。' : '');
  }

  $('#btnWipe').addEventListener('click', async function () {
    const first = await confirmBox({
      title: '清除全部資料？',
      message: ctx.sync.linked()
        ? '這台的商品、交易紀錄與設定都會刪除，不能復原；這台也會解除連結。\n雲端和其他裝置的資料不受影響。建議先下載備份檔。'
        : '商品、交易紀錄與設定都會刪除，不能復原。\n建議先下載備份檔。',
      okText: '繼續',
      danger: true
    });
    if (!first) return;
    const second = await confirmBox({
      title: '最後確認',
      message: '真的要把這台裝置上的 POS 資料全部清除嗎？',
      okText: '全部清除',
      danger: true
    });
    if (!second) return;
    try {
      // 先解除連結並丟掉這台的識別碼：流水號歸零之後，不能再沿用同一個裝置代號。
      await ctx.sync.unlink({ forget: true });
      await store.clearAll();
    } catch (e) {
      toast('清除失敗：' + e.message, 'error');
      return;
    }
    restart();
  });

  // 連結或解除連結之後，備份與資料存放的說明要跟著換。
  ctx.on('linked', function () {
    renderBackupInfo();
    renderStorageInfo();
  });

  function show() {
    $('#setShopName').value = settings.shopName || '';
    $('#setSound').checked = !!settings.sound;
    $('#setAutoFocus').checked = !!settings.autoFocus;
    $('#setGps').checked = !!settings.gps;
    $('#appVersion').textContent = APP_VERSION;
    const shareable = canShareFiles();
    $all('[data-share]').forEach(function (b) { b.hidden = !shareable; });
    renderRange();
    renderBackupInfo();
    renderStorageInfo();
  }

  return { show: show, downloadBackup: downloadBackup };
}
