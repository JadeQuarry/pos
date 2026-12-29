// 多台共用的畫面：頁首的同步標示、「更多」的多台共用、連結確認、連結新裝置。
// 連結碼等於鑰匙：只在使用者自己要看的時候（連結新裝置）才放到畫面上，視窗關掉就清掉。

import { dayKey, dateTimeText } from './core.js';
import { parseLinkCode, formatLinkCode } from './sync-core.js';
import qrcode from './vendor/qrcode.js';
import { $, $all, toast, openDialog, closeDialog, confirmBox, topDialog, isSubmitEnter } from './ui.js';

const QR_SIZE = 240;   // QR 碼在畫面上大約的邊長（CSS 像素）
const QR_QUIET = 4;    // 四周留白的格數（規格要求至少 4 格，掃描器才認得出邊界）

const MODE_HINT = {
  merge: '兩邊的商品與交易都保留。同一個商品以比較晚修改的為準。',
  replace: '這台現有的商品、交易與優惠會刪除，換成雲端的。開始前會先下載一份備份檔。'
};

// 今天的只寫時間，其他日子加上日期。
function timeOf(ms) {
  const text = dateTimeText(ms);
  return dayKey(ms) === dayKey(Date.now()) ? text.slice(11, 16) : text.slice(5, 16);
}

// 連不上雲端（不論是這台沒網路，還是網路不穩）。
function unreachable(st) {
  return st.state === 'offline' || st.errorCode === 'network';
}

// 需要使用者處理的錯誤（重試也不會好，或一直沒好）。
function needsAttention(st) {
  return st.state === 'error' && st.errorCode !== 'network' && st.errorCode !== 'busy';
}

// 頁首標示上的字。kind：'ok' 正常、'bad' 需要處理、'' 其他。
// online：這台裝置自己知不知道有沒有網路（false 表示確定沒有）。
export function chipOf(st, online) {
  const waiting = st.pending > 0 ? '待上傳 ' + st.pending : '';
  if (st.state === 'syncing') return { text: '同步中', kind: '' };
  if (needsAttention(st)) return { text: '同步失敗', kind: 'bad' };
  if (unreachable(st) || online === false) return { text: waiting || '離線', kind: '' };
  if (st.state === 'error') return { text: waiting || '同步中', kind: '' };   // 雲端正在忙，等一下會再試
  return waiting ? { text: waiting, kind: '' } : { text: '已同步', kind: 'ok' };
}

function progressText(st) {
  const p = st.progress;
  if (p && p.kind === 'down' && p.total > 0) return '下載中：' + Math.min(p.done, p.total) + '／' + p.total + ' 列';
  if (p && p.kind === 'up') return '上傳中：還有 ' + p.left + ' 筆';
  return '';
}

// 一段完整的說明（點頁首標示、或在「更多」看到的）。online：這台裝置自己知不知道有沒有網路。
export function describeSync(st, online) {
  const parts = [];
  if (st.state === 'syncing') {
    const progress = progressText(st);
    parts.push(progress ? '同步中（' + progress + '）。' : '同步中。');
  } else if (unreachable(st) || (online === false && !needsAttention(st))) {
    parts.push(online === false ? '這台裝置現在沒有網路。' : '連不上雲端，可能是網路不穩。');
    parts.push(st.pending > 0
      ? '照常結帳沒問題：有 ' + st.pending + ' 筆還沒上傳，連上後會自動補傳。'
      : '照常結帳沒問題，連上後會自動同步。');
  } else if (st.state === 'error') {
    if (st.errorCode === 'key') {
      parts.push('連結已失效，請重新連結：先按「解除連結」，再用新的連結碼連結一次。這台的資料都還在。');
    } else if (st.errorCode === 'request') {
      parts.push('雲端不接受這次的資料。請先把 POS 更新到最新版再試；還是不行的話，先下載一份備份檔留著。');
    } else {
      parts.push(st.error + (/[。！？]$/.test(st.error) ? '' : '。'));
    }
    if (st.pending > 0) parts.push('有 ' + st.pending + ' 筆還沒上傳，資料留在這台，不會不見。');
  } else if (st.pending > 0) {
    parts.push('有 ' + st.pending + ' 筆還沒上傳，幾秒內會自動上傳。');
  } else {
    parts.push('已同步' + (st.lastSyncAt ? '（' + timeOf(st.lastSyncAt) + '）' : '') + '。');
  }
  if (st.clockOff) parts.push('這台裝置的時間和雲端差了 5 分鐘以上，請檢查日期與時間設定；時間不準的話，「以比較晚修改的為準」會判斷錯。');
  if (st.skipped.length > 0) parts.push('有 ' + st.skipped.length + ' 筆資料內容太長，沒有上傳。');
  return parts.join('');
}

// 把文字畫成 QR 碼。每一格是整數個像素，邊緣才不會糊。
function drawQr(canvas, text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const units = count + QR_QUIET * 2;
  const ratio = Math.max(1, Math.min(4, Math.ceil(window.devicePixelRatio || 1)));
  const cell = Math.max(2, Math.floor(QR_SIZE * ratio / units));
  const size = units * cell;
  canvas.width = size;
  canvas.height = size;
  canvas.style.width = Math.round(size / ratio) + 'px';
  canvas.style.height = Math.round(size / ratio) + 'px';
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, size, size);
  pen.fillStyle = '#000';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) pen.fillRect((col + QR_QUIET) * cell, (row + QR_QUIET) * cell, cell, cell);
    }
  }
}

function wipeCanvas(canvas) {
  canvas.width = 1;
  canvas.height = 1;
  canvas.style.width = '';
  canvas.style.height = '';
}

// 瀏覽器不給用剪貼簿功能時的老方法：選起來再複製。
function copyBySelection(el) {
  try {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const ok = document.execCommand('copy');
    selection.removeAllRanges();
    return !!ok;
  } catch (e) {
    return false;
  }
}

export function initSync(ctx) {
  const sync = ctx.sync;
  const store = ctx.store;
  const dlgLink = $('#dlgSyncLink');
  const dlgShare = $('#dlgSyncShare');
  const codeInput = $('#syncCode');

  // 連結確認視窗開著時的狀態。連結碼只放在記憶體裡，視窗一關就丟掉。
  let pendingCode = '';
  let needMode = false;
  let mode = '';
  let ready = false;     // 已經問到雲端的狀況，可以按「連結」
  let busy = false;      // 正在連結
  let localSummary = ''; // 這台現有的資料（「商品 N 項、交易 M 筆」），取代前再確認時用

  const online = function () { return navigator.onLine !== false; };

  // ---------- 頁首標示與「更多」裡的狀態 ----------

  function render() {
    const st = sync.status();
    const on = sync.linked();
    const chip = $('#syncChip');
    chip.hidden = !on;
    if (on) {
      const c = chipOf(st, online());
      chip.className = 'sync-chip' + (c.kind ? ' ' + c.kind : '');
      $('#syncChipText').textContent = c.text;
      // 手機上正常時只顯示圖示，所以狀態也寫進給螢幕閱讀器的說明裡。
      chip.setAttribute('aria-label', '多台共用：' + c.text + '。點一下看說明');
    }
    ctx.layoutHeader();
    $('#syncOff').hidden = on;
    $('#syncOn').hidden = !on;
    if (on) {
      $('#syncDevice').textContent = st.device ? st.device.code : '';
      $('#syncLast').textContent = st.lastSyncAt ? timeOf(st.lastSyncAt) : '還沒有';
      $('#syncPending').textContent = st.pending + ' 筆';
      $('#syncStatus').textContent = describeSync(st, online());
    }
    if (busy) showProgress(progressText(st) || '連結中…', false);
  }

  $('#syncChip').addEventListener('click', function () {
    const st = sync.status();
    toast(describeSync(st, online()), chipOf(st, online()).kind === 'ok' ? undefined : 'warn');
  });

  $('#btnSyncNow').addEventListener('click', async function () {
    const btn = $('#btnSyncNow');
    if (btn.disabled) return;
    btn.disabled = true;
    let st;
    try {
      st = await sync.syncNow();
    } catch (e) {
      btn.disabled = false;
      toast('同步時出錯：' + (e && e.message ? e.message : e), 'error');
      return;
    }
    btn.disabled = false;
    if (st.state === 'idle') toast('同步完成');
    else toast(describeSync(st, online()), 'warn');
  });

  $('#btnSyncUnlink').addEventListener('click', async function () {
    const left = sync.status().pending;
    const yes = await confirmBox({
      title: '解除連結？',
      message: '這台的商品與交易都會留著，只是不再和其他裝置同步。\n雲端和其他裝置的資料不受影響，之後可以再連結回來。' +
        (left > 0 ? '\n目前有 ' + left + ' 筆還沒上傳：解除後它們只留在這台，重新連結時才會補傳。' : ''),
      okText: '解除連結',
      danger: true
    });
    if (!yes) return;
    try {
      await sync.unlink();
    } catch (e) {
      toast('解除連結失敗：' + e.message, 'error');
      return;
    }
    render();
    ctx.emit('linked');
    toast('已解除連結');
  });

  // ---------- 連結 ----------

  function setCodeError(message) {
    const box = $('#syncCodeError');
    box.textContent = message || '';
    box.hidden = !message;
    if (message) codeInput.classList.add('invalid');
    else codeInput.classList.remove('invalid');
  }

  function showProgress(message, failed) {
    const box = $('#syncLinkProgress');
    box.textContent = message || '';
    box.hidden = !message;
    box.className = 'note sync-progress' + (failed ? ' failed' : '');
  }

  function renderMode() {
    $('#syncModeBox').hidden = !needMode;
    $all('#syncMode [data-mode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-mode') === mode ? 'true' : 'false');
      b.disabled = busy;
    });
    $('#syncModeHint').textContent = mode ? MODE_HINT[mode] : '選一個才能繼續。';
    $('#btnSyncLinkGo').disabled = busy || !ready || (needMode && !mode);
    $('#btnSyncLinkCancel').disabled = busy;
  }

  // 問不到雲端時的說明。
  function askFailed(e) {
    if (e && e.code === 'key') return '連結碼不對，或鑰匙已經重設。請到試算表的選單「POS 共用 → 顯示連結碼」重新複製一次。';
    if (e && e.code === 'network') return online() ? '連不上雲端。請確認網路正常，關掉這個視窗再試一次。' : '這台裝置現在沒有網路。連上網路後再試一次。';
    return (e && e.message ? e.message : '雲端出錯了') + '。請關掉這個視窗，等一下再試。';
  }

  // 開啟連結確認視窗：先問雲端目前有沒有資料，再說明連結後會發生什麼事。
  async function openLink(code) {
    pendingCode = code;
    needMode = false;
    mode = '';
    ready = false;
    busy = false;
    $('#syncLinkInfo').textContent = '正在詢問雲端…';
    showProgress('', false);
    renderMode();
    openDialog(dlgLink);
    let info;
    let sales;
    try {
      sales = await store.countSales();
      info = await sync.cloudInfo(code);
    } catch (e) {
      if (pendingCode !== code) return;
      $('#syncLinkInfo').textContent = askFailed(e);
      return;
    }
    if (pendingCode !== code) return;   // 視窗已經關掉，或換了一個連結碼
    const products = ctx.state.products.length;
    const hasLocal = products > 0 || sales > 0;
    const hasCloud = info.rows > 0;
    const mine = '商品 ' + products + ' 項、交易 ' + sales + ' 筆';
    localSummary = mine;
    let text;
    if (!hasCloud && hasLocal) {
      text = '雲端還沒有資料。連結後，這台的' + mine + '會上傳到雲端；之後其他裝置連結，就會拿到同一份。';
    } else if (!hasCloud) {
      text = '雲端還沒有資料。連結後，這台新增的商品與交易會自動上傳。';
    } else if (!hasLocal) {
      text = '雲端已經有資料。連結後會下載到這台，之後各台自動保持一致。';
    } else {
      text = '雲端已經有資料，這台也有' + mine + '。這台的資料要怎麼處理？';
      needMode = true;
    }
    $('#syncLinkInfo').textContent = text;
    ready = true;
    renderMode();
  }

  // 這段文字如果是連結碼（或含連結碼的網址），就開啟連結確認並回傳 true；不是就回傳 false。
  function tryLink(text) {
    const link = parseLinkCode(text);
    if (!link) return false;
    const code = formatLinkCode(link);
    if (dlgLink.open) return true;   // 已經在問了
    if (sync.linked()) {
      toast(sync.linkCode() === code
        ? '這台已經連結了。'
        : '這台已經連結到另一份資料。要換的話，先到「更多 → 多台共用」解除連結。', 'warn');
      return true;
    }
    if (topDialog()) {
      toast('請先關閉視窗，再連結。', 'warn');
      return true;
    }
    openLink(code);
    return true;
  }

  function submitCode() {
    const text = codeInput.value.trim();
    if (!text) { setCodeError('請貼上連結碼。'); return; }
    if (!parseLinkCode(text)) { setCodeError('連結碼不對。請整段複製貼上，開頭是 POS1.'); return; }
    setCodeError('');
    tryLink(text);
  }

  // 貼了連結碼但沒有連結就離開「更多」：把欄位清掉，鑰匙不留在畫面上。
  ctx.on('tab', function () {
    if (ctx.state.tab !== 'more' && codeInput.value !== '') {
      codeInput.value = '';
      setCodeError('');
    }
  });

  $('#btnSyncLink').addEventListener('click', submitCode);
  codeInput.addEventListener('keydown', function (e) {
    if (isSubmitEnter(e)) { e.preventDefault(); submitCode(); }
  });
  codeInput.addEventListener('input', function () { setCodeError(''); });

  $('#syncMode').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-mode]');
    if (!btn || busy) return;
    mode = btn.getAttribute('data-mode');
    renderMode();
  });

  $('#btnSyncLinkCancel').addEventListener('click', function () {
    if (!busy) closeDialog(dlgLink);
  });

  // 連結進行中不讓返回鍵或 Esc 把視窗關掉。
  dlgLink.addEventListener('cancel', function (e) {
    if (busy) e.preventDefault();
  });

  dlgLink.addEventListener('close', function () {
    pendingCode = '';
    ready = false;
  });

  $('#btnSyncLinkGo').addEventListener('click', async function () {
    if (busy || !ready || !pendingCode || (needMode && !mode)) return;
    const code = pendingCode;
    const useMode = needMode ? mode : 'merge';
    if (useMode === 'replace') {
      // 會刪掉這台的資料，再確認一次。
      const yes = await confirmBox({
        title: '用雲端的資料取代這台？',
        message: '這台現有的' + localSummary + '（還有優惠）會刪除，換成雲端的，不能復原。\n開始前會先下載一份備份檔。',
        okText: '取代並連結',
        danger: true
      });
      if (!yes || pendingCode !== code || busy) return;
    }
    busy = true;
    renderMode();
    let st;
    try {
      if (useMode === 'replace') {
        showProgress('先下載這台的備份檔…', false);
        await ctx.downloadBackup();
      }
      showProgress('連結中…', false);
      st = await sync.link(code, { mode: useMode });
    } catch (e) {
      busy = false;
      renderMode();
      showProgress('沒有連結成功：' + (e && e.message ? e.message : e) + '。這台的資料沒有變動。', true);
      return;
    }
    busy = false;
    closeDialog(dlgLink);
    codeInput.value = '';
    setCodeError('');
    try {
      await ctx.reloadAll();
    } catch (e) { /* 畫面等下一次同步或切換分頁時會更新 */ }
    render();
    ctx.emit('linked');
    const name = st.device ? st.device.code : '';
    if (st.state === 'idle') toast('已連結，這台是 ' + name);
    else toast('已連結（這台是 ' + name + '），但資料還沒同步完：' + describeSync(st, online()), 'warn');
  });

  // ---------- 連結新裝置 ----------

  $('#btnSyncShare').addEventListener('click', function () {
    const code = sync.linkCode();
    if (!code) return;
    $('#syncShareCode').textContent = code;
    try {
      drawQr($('#syncQr'), location.origin + location.pathname + '#link=' + code);
      $('#syncQr').hidden = false;
    } catch (e) {
      // 畫不出來（極舊的瀏覽器）：還有下面的連結碼可以用。
      $('#syncQr').hidden = true;
    }
    openDialog(dlgShare);
  });

  $('#btnSyncCopy').addEventListener('click', async function () {
    const code = sync.linkCode();
    if (!code) return;
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
        ok = true;
      }
    } catch (e) {
      ok = false;
    }
    if (!ok) ok = copyBySelection($('#syncShareCode'));
    if (ok) toast('已複製連結碼');
    else toast('這台不能自動複製，請長按上面的連結碼自己複製。', 'warn');
  });

  // 視窗關掉就把畫面上的連結碼與 QR 碼清掉。
  function clearShare() {
    $('#syncShareCode').textContent = '';
    wipeCanvas($('#syncQr'));
  }

  $('#btnSyncShareClose').addEventListener('click', function () {
    clearShare();
    closeDialog(dlgShare);
  });
  // 用返回鍵或 Esc 關掉的也一樣。
  dlgShare.addEventListener('close', clearShare);

  sync.onStatus(render);
  // 這台裝置的網路斷了或恢復了：標示馬上跟著變，不用等下一次同步。
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  render();

  return { render: render, tryLink: tryLink };
}
