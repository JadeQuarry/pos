// 多台共用的畫面：頁首的同步標示、「更多」的多台共用（含這台的名稱）、申請連結與等待核准、連結新裝置、
// 被雲端停用時換新的身分重新申請。
// 連結碼只在使用者自己要看的時候（連結新裝置）才放到畫面上，視窗關掉就清掉。

import { dayKey, dateTimeText, formatMoney } from './core.js';
import { parseLinkCode, formatLinkCode, cleanName, CLOUD_ROWS_WARN, cloudNearlyFull } from './sync-core.js';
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

// 離現在多久：幾秒、幾分鐘、幾小時、幾天前，不到一個單位的捨去。裝置的時間被往回調時當成剛剛。
export function agoText(ms, now) {
  const sec = Math.floor((now - ms) / 1000);
  if (sec < 1) return '剛剛';
  if (sec < 60) return sec + ' 秒前';
  if (sec < 3600) return Math.floor(sec / 60) + ' 分鐘前';
  if (sec < 86400) return Math.floor(sec / 3600) + ' 小時前';
  return Math.floor(sec / 86400) + ' 天前';
}

// 連不上雲端（不論是這台沒網路，還是網路不穩）。
function unreachable(st) {
  return st.state === 'offline' || st.errorCode === 'network';
}

// 需要使用者處理的錯誤（重試也不會好，或一直沒好）。
function needsAttention(st) {
  return st.state === 'error' && st.errorCode !== 'network' && st.errorCode !== 'busy';
}

// 等待核准時告訴使用者要去哪裡打勾。
const WHERE = '請擁有人打開存放 POS 資料的 Google 試算表，在「裝置-POS」分頁找到這個核對碼，在那一列的「核准」打勾。';

// 這台卡在「要擁有人核准」的哪一關時，頁首標示上的字。沒卡住回 null。
export function gateChip(acc) {
  const state = acc ? acc.state : 'none';
  if (state === 'waiting') return { text: '等待核准', kind: 'bad' };
  if (state === 'granted') return { text: '已核准', kind: 'bad' };
  if (state === 'revoked') return { text: '已取消連結', kind: 'bad' };
  if (state === 'dup') return { text: '裝置已停用', kind: 'bad' };
  if (state === 'removed') return { text: '連結已移除', kind: 'bad' };
  if (state === 'lapsed') return { text: '申請已移除', kind: 'bad' };
  if (state === 'mismatch' || state === 'invite') return { text: '要重新連結', kind: 'bad' };
  return null;
}

// 卡在某一關時的完整說明。pending：這台還沒上傳幾筆；isLinked：這台是不是本來就連結著。
export function describeGate(acc, pending, isLinked) {
  const state = acc ? acc.state : 'none';
  const check = acc && acc.check ? acc.check : '';
  if (state === 'waiting') {
    if (!isLinked) return WHERE + '核准之前，這台讀不到雲端的資料；照常結帳沒問題。';
    return '多台共用現在要擁有人核准，這台正在等待' + (check ? '（核對碼 ' + check + '）' : '') + '。' + WHERE +
      '照常結帳沒問題，' + (pending > 0 ? '有 ' + pending + ' 筆還沒上傳，核准後會自動補傳。' : '核准後會自動恢復同步。');
  }
  if (state === 'granted') return '擁有人已經核准這台。按「完成連結」開始下載雲端的資料。';
  if (state === 'revoked') {
    if (!isLinked) return '這台之前被擁有人取消了。請擁有人在試算表的「裝置-POS」分頁，把這個核對碼那一列的勾打回去。';
    return '擁有人已經取消這台的連結，這台不再和其他裝置同步。這台的商品與交易都還在，照常結帳沒問題。' +
      (pending > 0 ? '有 ' + pending + ' 筆還沒上傳；' : '') + '擁有人在試算表把這一台的勾打回去，就會自動恢復。';
  }
  if (state === 'dup') {
    if (!isLinked) return '這個裝置的身分已經被雲端停用（同一個身分同時有兩支手機在用）。請按「取消申請」，再用連結碼重新申請。';
    return '這個裝置的身分同時有兩支手機在用，雲端已經把它停用，這台不再同步。這台的商品與交易都還在，照常結帳沒問題' +
      (pending > 0 ? '（有 ' + pending + ' 筆還沒上傳）' : '') + '。請通知擁有人。' +
      '要讓這台繼續同步：按「換新的身分重新申請」，貼上連結碼，等擁有人核准；這台的資料都留著，會拿到新的代號。' +
      '確定另一支手機已經不用了，也可以請擁有人把這一台的勾打回去。';
  }
  if (state === 'removed') {
    return '擁有人已經把這台從裝置清單移除，這台不再同步。這台的商品與交易都還在' + (pending > 0 ? '（有 ' + pending + ' 筆沒有上傳）' : '') +
      '。要再連結：先按「解除連結」，再用連結碼重新申請。';
  }
  if (state === 'lapsed') return '這台的申請已經被移除，或等太久過期了。要連結的話，再申請一次。';
  if (state === 'mismatch') {
    return isLinked
      ? '這台的身分和雲端記的不一樣，不能同步。這台的資料都還在。請先按「解除連結」，再用連結碼重新申請。'
      : '這台的身分和雲端記的不一樣。請按「取消申請」，再用連結碼重新申請。';
  }
  if (state === 'invite') {
    return isLinked
      ? '雲端的小程式更新了，而這台原本的連結碼已經換過，所以還沒辦法申請核准。這台的資料都還在。請先按「解除連結」，再用新的連結碼重新申請。'
      : '連結碼不對，或已經換過。請按「取消申請」，再用新的連結碼申請。';
  }
  return '';
}

// 雲端紀錄的列數，寫成「1,234 列」。
export function rowsText(rows) {
  return formatMoney(rows) + ' 列';
}

// 雲端的紀錄累積太多（試算表快滿）時的提醒；還沒到門檻回空字串。
export function describeCloudFull(rows) {
  if (!cloudNearlyFull(rows)) return '';
  return '雲端紀錄已經累積 ' + rowsText(rows) + '，超過 ' + rowsText(CLOUD_ROWS_WARN) + '了。' +
    '再累積下去，存資料的試算表會滿，到時各台之間不能互通（各台的資料不會不見）。' +
    '請通知擁有人封存舊交易：在電腦上打開那份試算表，從選單「POS 共用 → 封存舊交易」處理，' +
    '步驟在「更多 → 使用說明」的「封存舊交易」；' +
    '選單裡沒有這一項的話，要先把 Google 上的小程式更新到新版。';
}

// 「雲端紀錄」底下的一行：再幾列就該封存。還沒同步過（不知道幾列）回空字串。
export function describeRowsLeft(rows) {
  if (!Number.isInteger(rows) || rows <= 0) return '';
  if (rows >= CLOUD_ROWS_WARN) return '已經到 ' + rowsText(CLOUD_ROWS_WARN) + '，該封存舊交易了。';
  return '再 ' + rowsText(CLOUD_ROWS_WARN - rows) + '就該封存舊交易（到 ' + rowsText(CLOUD_ROWS_WARN) + '時）。';
}

// floor：雲端封存的界線（毫秒；那一刻以前的交易已經移出雲端），沒封存過是 0。
// 界線的下一毫秒就是「從哪一天起的交易還留著」。
function keptFrom(floor) {
  return dayKey(floor + 1);
}

// 連結之前：這台有 count 筆比界線更早的交易。它們不會上傳。
export function describeSkipped(count, floor) {
  if (!Number.isInteger(floor) || floor <= 0 || !(count > 0)) return '';
  return '雲端只留 ' + keptFrom(floor) + ' 起的交易：這台有 ' + formatMoney(count) + ' 筆更早的交易，它們不會上傳，只留在這台。';
}

// 頁首標示上的字。kind：'ok' 正常、'bad' 需要處理、'' 其他。
// online：這台裝置自己知不知道有沒有網路（false 表示確定沒有）。acc：sync.access()，沒給就當成沒卡住。
export function chipOf(st, online, acc) {
  const gate = gateChip(acc);
  if (gate) return gate;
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
      // 已連結時沒有「備份與還原」，所以建議的是這時做得到的：匯出 CSV。
      parts.push('雲端不接受這次的資料。請先把 POS 更新到最新版再試；還是不行的話，先到「更多」匯出銷售明細留底。');
    } else if (st.errorCode === 'server') {
      // 小程式那一邊出錯：這台會自己再試。原因小程式會寫在試算表上（小程式要是有「問題紀錄」的版本）。
      parts.push('雲端出錯了，等一下會再試。原因記在那份 Google 試算表的「問題紀錄」分頁，請擁有人打開試算表看。');
    } else {
      parts.push(st.error + (/[。！？]$/.test(st.error) ? '' : '。'));
    }
    if (st.pending > 0) parts.push('有 ' + st.pending + ' 筆還沒上傳，資料留在這台，不會不見。');
  } else if (st.pending > 0) {
    parts.push('有 ' + st.pending + ' 筆還沒上傳，幾秒內會自動上傳。');
  } else {
    parts.push('已同步' + (st.lastSyncAt ? '（' + timeOf(st.lastSyncAt) + '）' : '') + '。');
  }
  return parts.join('') + extraNotes(st);
}

// 不管同步得順不順利都要提醒的事。
function extraNotes(st) {
  const parts = [];
  if (st.clockOff) parts.push('這台裝置的時間和雲端差了 5 分鐘以上，請檢查日期與時間設定；時間不準的話，「以比較晚修改的為準」會判斷錯。');
  if (st.skipped.length > 0) parts.push('有 ' + st.skipped.length + ' 筆資料內容太長，沒有上傳。');
  return parts.join('');
}

// 「更多 → 多台共用」最下面那一行。正常時（含平常自動做的同步）不寫，上面的「上次同步」已經說了；有事要說才寫。
export function statusLine(st, online) {
  const c = chipOf(st, online);
  const quiet = c.kind === 'ok' || (st.state === 'syncing' && progressText(st) === '');
  return quiet ? extraNotes(st) : describeSync(st, online);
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

  // 連結視窗開著時的狀態。連結碼只放在記憶體裡，視窗一關就丟掉。
  let pendingCode = '';
  let step = '';         // 'ask' 填名稱申請、'wait' 等待核准、'ready' 已核准（或舊版小程式）準備連結
  let needMode = false;
  let mode = '';
  let ready = false;     // 已經知道雲端的狀況，可以按「連結」
  let busy = false;      // 正在申請或連結
  let localSummary = ''; // 這台現有的資料（「商品 N 項、交易 M 筆」），取代前再確認時用
  let shareCode = '';    // 「連結新裝置」視窗開著時顯示的連結碼
  let renewBusy = false; // 正在用新的身分重新申請（這個裝置被雲端停用時）
  let lastGate = sync.access().state;

  const online = function () { return navigator.onLine !== false; };

  // ---------- 頁首標示與「更多」裡的狀態 ----------

  function renderWaitCard(acc) {
    const lead = {
      waiting: '已經送出申請，等擁有人核准。',
      granted: '擁有人已經核准這台。',
      revoked: '這台的連結被擁有人取消了。',
      dup: '沒辦法申請。',
      lapsed: '申請沒有成功。',
      mismatch: '沒辦法申請。',
      invite: '沒辦法申請。'
    };
    $('#syncWaitLead').textContent = lead[acc.state] || '';
    $('#syncWaitCheck').textContent = acc.check || '—';
    $('#syncWaitName').textContent = acc.name || '—';
    // 已核准時上面那一行已經說了，這裡只講接下來要按什麼。
    $('#syncWaitText').textContent = acc.state === 'granted' ? '按「完成連結」開始下載雲端的資料。' : describeGate(acc, 0, false);
    $('#btnSyncFinish').hidden = acc.state !== 'granted';
    $('#btnSyncRecheck').hidden = !(acc.state === 'waiting' || acc.state === 'revoked');
    $('#btnSyncReapply').hidden = acc.state !== 'lapsed';
  }

  // 「上次同步」：時間，下面小字寫多久前。
  function renderLast(st) {
    $('#syncLast').textContent = st.lastSyncAt ? timeOf(st.lastSyncAt) : '還沒有';
    $('#syncLastAgo').textContent = st.lastSyncAt ? agoText(st.lastSyncAt, Date.now()) : '';
  }

  // 看得到那一格的時候每秒重寫一次，「幾秒前」才會往上數。
  setInterval(function () {
    if (document.visibilityState === 'visible' && $('#syncLast').offsetParent !== null) renderLast(sync.status());
  }, 1000);

  function render() {
    const st = sync.status();
    const acc = sync.access();
    const on = sync.linked();
    const asking = !on && acc.state !== 'none';
    const chip = $('#syncChip');
    chip.hidden = !(on || asking);
    if (!chip.hidden) {
      const c = chipOf(st, online(), acc);
      chip.className = 'sync-chip' + (c.kind ? ' ' + c.kind : '');
      $('#syncChipText').textContent = c.text;
      // 狀態也寫進給螢幕閱讀器的說明裡。
      chip.setAttribute('aria-label', '多台共用：' + c.text + '。點一下看說明');
    }
    $('#syncOff').hidden = on || asking;
    $('#syncWait').hidden = !asking;
    $('#syncOn').hidden = !on;
    if (asking) renderWaitCard(acc);
    if (on) {
      const gated = acc.state !== 'none';
      $('#syncDevice').textContent = st.device ? st.device.code : '';
      renderLast(st);
      $('#syncPending').textContent = st.pending + ' 筆';
      $('#syncRows').textContent = rowsText(st.cloudRows);
      const leftText = describeRowsLeft(st.cloudRows);
      $('#syncRowsLeft').hidden = leftText === '';
      $('#syncRowsLeft').textContent = leftText;
      // 這台的名稱：連結時取的，之後固定，這裡只顯示（用以前的版本連結的沒有名稱，就不顯示這一行）。
      // 新版小程式：擁有人可以在試算表改，下一次同步會跟著變。舊版小程式的試算表沒有名稱這一欄。
      $('#syncNameRow').hidden = !acc.name;
      $('#syncDeviceName').textContent = acc.name;
      const cashier = acc.role === 'cashier';
      // 收銀改不了名稱與權限：不寫要去哪裡改。
      $('#syncNameNote').hidden = cashier;
      $('#syncNameNote').textContent = '名稱在連結後就固定，交易紀錄會記下它。' +
        (sync.linkCode() === '' ? '要改的話，請擁有人到試算表「裝置-POS」分頁改「裝置名稱」。' : '');
      // 這台的權限：照現在真的能做的寫（改回管理、資料還沒收完的那一段還是收銀）。
      $('#syncRole').textContent = cashier ? '收銀' : '管理';
      $('#syncRoleNote').hidden = cashier;
      $('#syncRoleNote').textContent = '這台什麼都能做。要改的話，到試算表「裝置-POS」分頁改「權限」。';
      $('#syncGate').hidden = !gated;
      $('#syncGate').textContent = gated ? describeGate(acc, st.pending, true) : '';
      const line = gated ? '' : statusLine(st, online());
      $('#syncStatus').hidden = line === '';
      $('#syncStatus').textContent = line;
      // 收銀的裝置不能自己解除連結（解除之後就不再上傳）；已經被取消、移除的才可以。
      $('#btnSyncUnlink').hidden = cashier && !gated;
      $('#syncHeldNote').hidden = st.held === 0;
      $('#syncHeldNote').textContent = '這台還有 ' + st.held + ' 筆以前是管理時留下、還沒上傳的批發、作廢或自訂品項，收銀不能傳。請擁有人先把權限改回「管理」，等它傳完再改成「收銀」。';
      // 卡住的時候「立即同步」「連結新裝置」都做不了：收起來，換成「重新檢查」。
      $('#btnSyncNow').hidden = gated;
      $('#btnSyncShare').hidden = gated;
      $('#btnSyncCheck').hidden = !(acc.state === 'waiting' || acc.state === 'revoked' || acc.state === 'dup');
      // 被雲端停用（同一個身分有兩支手機在用）：多一個「換新的身分重新申請」。
      $('#btnSyncRenew').hidden = acc.state !== 'dup';
    }
    // 雲端紀錄累積太多：「更多」最上面出現一行提醒（分頁上的提醒點由 app.js 管）。沒連結就沒有。
    const full = on && acc.role !== 'cashier' ? describeCloudFull(st.cloudRows) : '';
    $('#cloudFullNote').hidden = full === '';
    $('#cloudFullNote').textContent = full;
    if (busy && step === 'ready') showProgress(progressText(st) || '連結中…', false);
    followGate(acc);
  }

  // 說明目前的狀況（點頁首標示時）。
  function explain() {
    const st = sync.status();
    const acc = sync.access();
    if (acc.state !== 'none') return describeGate(acc, st.pending, sync.linked());
    return describeSync(st, online());
  }

  $('#syncChip').addEventListener('click', function () {
    const st = sync.status();
    toast(explain(), chipOf(st, online(), sync.access()).kind === 'ok' ? undefined : 'warn');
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
    if (sync.access().state !== 'none') toast(explain(), 'warn');
    else if (st.state === 'idle') toast('同步完成');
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
    lastGate = 'none';
    render();
    ctx.emit('linked');
    toast('已解除連結');
  });

  // ---------- 等待核准、被取消：重新檢查 ----------

  // 問雲端一次，並用一句話說結果。
  async function recheck(btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    let acc;
    try {
      acc = await sync.checkNow();
    } catch (e) {
      btn.disabled = false;
      toast('檢查時出錯：' + (e && e.message ? e.message : e), 'error');
      return;
    }
    btn.disabled = false;
    render();
    if (acc.state === 'waiting') toast(online() ? '還沒核准。' : '這台裝置現在沒有網路，連上後會自動檢查。', 'warn');
    else if (acc.state === 'revoked') toast(online() ? '這台的連結還是取消的狀態。' : '這台裝置現在沒有網路，連上後會自動檢查。', 'warn');
    else if (acc.state === 'dup') toast(online() ? '這個裝置還是停用的狀態。' : '這台裝置現在沒有網路，連上後會自動檢查。', 'warn');
  }

  $('#btnSyncCheck').addEventListener('click', function () { recheck($('#btnSyncCheck')); });
  $('#btnSyncRecheck').addEventListener('click', function () { recheck($('#btnSyncRecheck')); });

  $('#btnSyncFinish').addEventListener('click', function () {
    if (!topDialog()) openCurrent();
  });

  $('#btnSyncReapply').addEventListener('click', async function () {
    const btn = $('#btnSyncReapply');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      await sync.reapply();
    } catch (e) {
      btn.disabled = false;
      toast(askFailed(e), 'error');
      return;
    }
    btn.disabled = false;
    render();
    if (sync.access().state === 'waiting' && !topDialog()) openCurrent();
  });

  $('#btnSyncCancel').addEventListener('click', function () {
    sync.cancelRequest();
    lastGate = 'none';
    render();
    toast('已取消申請');
  });

  // ---------- 被雲端停用：換新的身分重新申請 ----------

  const dlgRenew = $('#dlgSyncRenew');
  const renewInput = $('#syncRenewCode');

  function showRenewNote(message, failed) {
    const box = $('#syncRenewNote');
    box.textContent = message || '';
    box.hidden = !message;
    box.className = 'note sync-progress' + (failed ? ' failed' : '');
  }

  function renderRenew() {
    $('#btnSyncRenewGo').disabled = renewBusy || renewInput.value.trim() === '';
    $('#btnSyncRenewCancel').disabled = renewBusy;
    renewInput.disabled = renewBusy;
  }

  // code：已經拿到的連結碼（掃 QR 碼開啟的）；沒有就讓使用者自己貼。
  function openRenew(code) {
    renewBusy = false;
    renewInput.value = code || '';
    showRenewNote('', false);
    renderRenew();
    openDialog(dlgRenew);
  }

  async function submitRenew() {
    if (renewBusy) return;
    const text = renewInput.value.trim();
    if (text === '') return;
    if (!parseLinkCode(text)) { showRenewNote('連結碼不對。請整段複製貼上，開頭是 POS1.', true); return; }
    const oldCode = sync.status().device ? sync.status().device.code : '';
    renewBusy = true;
    renderRenew();
    showRenewNote('申請中…', false);
    let acc;
    try {
      acc = await sync.renew(text);
    } catch (e) {
      renewBusy = false;
      renderRenew();
      if (sync.access().state !== 'dup') {
        // 等的那一下狀態變了（例如擁有人剛好把勾打回去，這台已經恢復）：不用換了。
        const now = sync.access();
        closeDialog(dlgRenew);
        lastGate = now.state;
        render();
        if (now.state === 'none') toast('擁有人已經核准，這台恢復同步了，不用換新的身分。');
        else toast(describeGate(now, sync.status().pending, sync.linked()), 'warn');
        return;
      }
      showRenewNote(e && e.code === 'format' ? e.message : askFailed(e), true);
      return;
    }
    renewBusy = false;
    renewInput.value = '';   // 連結碼不留在畫面上
    closeDialog(dlgRenew);
    lastGate = acc.state;
    render();
    if (acc.state === 'waiting') {
      toast('已經用新的身分送出申請' + (acc.check ? '，核對碼 ' + acc.check : '') + '。請擁有人在試算表把這個核對碼那一列打勾，' +
        '再把舊的那一列' + (oldCode ? '（代號 ' + oldCode + '）' : '') + '刪掉。', 'warn');
    } else if (acc.state === 'none') {
      toast('已經換成新的身分，恢復同步。');
    } else {
      toast(describeGate(acc, sync.status().pending, sync.linked()), 'warn');
    }
  }

  $('#btnSyncRenew').addEventListener('click', function () {
    if (!topDialog()) openRenew('');
  });
  $('#btnSyncRenewGo').addEventListener('click', submitRenew);
  $('#btnSyncRenewCancel').addEventListener('click', function () {
    if (!renewBusy) closeDialog(dlgRenew);
  });
  renewInput.addEventListener('input', function () {
    showRenewNote('', false);
    renderRenew();
  });
  renewInput.addEventListener('keydown', function (e) {
    if (isSubmitEnter(e)) { e.preventDefault(); submitRenew(); }
  });
  // 申請進行中不讓返回鍵或 Esc 把視窗關掉；關掉之後連結碼不留在欄位裡。
  dlgRenew.addEventListener('cancel', function (e) {
    if (renewBusy) e.preventDefault();
  });
  dlgRenew.addEventListener('close', function () {
    renewInput.value = '';
    showRenewNote('', false);
  });

  // ---------- 申請連結 ----------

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
    $('#syncModeBox').hidden = !(step === 'ready' && needMode);
    $all('#syncMode [data-mode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-mode') === mode ? 'true' : 'false');
      b.disabled = busy;
    });
    $('#syncModeHint').textContent = mode ? MODE_HINT[mode] : '選一個才能繼續。';
    // 申請前一定要先替這台取名（連結後不能改）；沒取名不能按。
    $('#btnSyncLinkGo').disabled = busy || (step === 'ask' && cleanName($('#syncName').value) === '') ||
      (step === 'ready' && (!ready || (needMode && !mode)));
    $('#btnSyncLinkCancel').disabled = busy;
    $('#btnSyncLinkHide').disabled = busy;
    $('#syncName').disabled = busy;
  }

  // 視窗現在是哪一步：換標題、該顯示的區塊與按鍵上的字。
  function showStep(next) {
    step = next;
    $('#syncLinkTitle').textContent = step === 'wait' ? '等待擁有人核准' : '連結這台裝置';
    $('#syncLinkInfo').hidden = step === 'wait';
    $('#syncNameBox').hidden = step !== 'ask';
    $('#syncWaitBox').hidden = step !== 'wait';
    $('#btnSyncLinkHide').hidden = step !== 'wait';
    $('#btnSyncLinkCancel').textContent = step === 'wait' ? '取消申請' : '取消';
    $('#btnSyncLinkGo').textContent = step === 'ask' ? '申請連結' : (step === 'wait' ? '重新檢查' : '連結');
    renderMode();
  }

  // 申請或詢問不成功時的說明。
  function askFailed(e) {
    const code = e && e.code;
    if (code === 'invite') return '連結碼不對，或已經換過。請到試算表的選單「POS 共用 → 顯示連結碼」重新複製一次。';
    if (code === 'key') return '連結碼不對，或鑰匙已經重設。請到試算表的選單「POS 共用 → 顯示連結碼」重新複製一次。';
    if (code === 'full') return '等待核准的申請太多。請擁有人先到試算表的「裝置-POS」分頁，把不需要的申請刪掉，再試一次。';
    if (code === 'secret') return '這台的身分和雲端記的不一樣，沒辦法申請。請到「更多 → 清除全部資料」之後再試，或請擁有人把這台舊的那一列刪掉。';
    if (code === 'network') return online() ? '連不上雲端。請確認網路正常，再試一次。' : '這台裝置現在沒有網路。連上網路後再試一次。';
    return (e && e.message ? e.message : '雲端出錯了') + '。請等一下再試。';
  }

  function showWait(acc) {
    $('#syncCheck').textContent = acc.check || '…';
    $('#syncWaitInfo').textContent = acc.state === 'revoked'
      ? '這台之前被擁有人取消了。請擁有人在試算表的「裝置-POS」分頁，把這個核對碼那一列的勾打回去。'
      : WHERE;
    showStep('wait');
  }

  // 已核准（或小程式是舊版，不用核准）：說明連結後會發生什麼事。兩邊都有資料時要選怎麼處理，否則直接開始。
  async function enterReady(rows) {
    needMode = false;
    mode = '';
    ready = false;
    showStep('ready');
    $('#syncLinkInfo').textContent = '正在準備…';
    let sales;
    try {
      sales = await store.countSales();
    } catch (e) {
      $('#syncLinkInfo').textContent = '讀不到這台的資料：' + (e && e.message ? e.message : e) + '。請關掉這個視窗再試一次。';
      return;
    }
    if (step !== 'ready' || !dlgLink.open) return;   // 等的時候視窗被關掉了
    const products = ctx.state.products.length;
    const hasLocal = products > 0 || sales > 0;
    const hasCloud = rows > 0;
    const cashier = sync.access().role === 'cashier';
    const mine = '商品 ' + products + ' 項、交易 ' + sales + ' 筆';
    localSummary = mine;
    let text;
    if (cashier && hasLocal) {
      text = '這台的權限是「收銀」，只能用雲端的資料。這台現有的' + mine + '不會上傳，連結時會換成雲端的。這台的資料要留著用的話，先請擁有人到試算表把權限改成「管理」。';
      needMode = true;
      mode = 'replace';
    } else if (cashier) {
      text = '這台的權限是「收銀」：連結後可以零售結帳，看得到今天的零售。';
    } else if (!hasCloud && hasLocal) {
      text = '雲端還沒有資料。連結後，這台的' + mine + '會上傳到雲端；之後其他裝置連結，就會拿到同一份。';
    } else if (!hasCloud) {
      text = '雲端還沒有資料。連結後，這台新增的商品與交易會自動上傳。';
    } else if (!hasLocal) {
      text = '雲端已經有資料。連結後會下載到這台，之後各台自動保持一致。';
    } else {
      text = '雲端已經有資料，這台也有' + mine + '。這台的資料要怎麼處理？';
      needMode = true;
    }
    // 雲端封存過：比界線更早的交易不會從這台補傳上去，先講清楚。
    const floor = sync.access().floor;
    let skipped = 0;
    if (floor > 0 && sales > 0) {
      try { skipped = await store.countSalesUpTo(floor); } catch (ignore) { /* 數不出來就不寫這一句 */ }
      if (step !== 'ready' || !dlgLink.open) return;
    }
    const note = describeSkipped(skipped, floor);
    $('#syncLinkInfo').textContent = text + (note ? '\n' + note : '');
    ready = true;
    $('#syncMode [data-mode="merge"]').hidden = cashier;
    renderMode();
    if (!needMode) finish('merge');
  }

  // 開啟連結視窗：說明申請之後會發生什麼事，填這台的名稱，按「申請連結」。
  async function openLink(code) {
    pendingCode = code;
    needMode = false;
    mode = '';
    ready = false;
    busy = false;
    $('#syncName').value = '';   // 名稱要自己取，不先填預設值
    $('#syncLinkInfo').textContent = '申請之後，要等擁有人在試算表把這台打勾，才會開始同步。';
    showProgress('', false);
    showStep('ask');
    openDialog(dlgLink);
    // 這台已經有資料的話，先講清楚核准之後它們會怎麼樣。
    let sales = 0;
    try {
      sales = await store.countSales();
    } catch (e) { /* 讀不到就用上面那句一般的說明 */ }
    if (pendingCode !== code || step !== 'ask') return;
    const products = ctx.state.products.length;
    $('#syncLinkInfo').textContent = products > 0 || sales > 0
      ? '申請之後，要等擁有人在試算表把這台打勾。核准後，這台的商品 ' + products + ' 項、交易 ' + sales + ' 筆會上傳到雲端；雲端已經有資料的話，會先問你要合併還是取代。'
      : '申請之後，要等擁有人在試算表把這台打勾。核准後，雲端的資料會下載到這台，之後各台自動保持一致。';
  }

  // 已經申請過（等待中、已核准）：把視窗開在目前那一步。
  function openCurrent() {
    const acc = sync.access();
    pendingCode = '';
    busy = false;
    showProgress('', false);
    if (acc.state === 'granted') {
      openDialog(dlgLink);
      enterReady(acc.rows);
    } else {
      showWait(acc);
      openDialog(dlgLink);
    }
  }

  // 視窗開著等核准時，狀態一變就跟著走；視窗沒開時，用提示告訴使用者。
  function followGate(acc) {
    const before = lastGate;
    lastGate = acc.state;
    // 正在換新的身分：狀態會從「已停用」變成「等待核准」，結果由那一段自己說，這裡不重複提示。
    if (renewBusy) return;
    // 「換新的身分」的視窗開著，這台卻已經不是停用了（擁有人把勾打回去、這台恢復了）：不用換了，視窗關掉。
    if (dlgRenew.open && acc.state !== 'dup') closeDialog(dlgRenew);
    if (dlgLink.open && step === 'wait' && !busy) {
      if (acc.state === 'granted') { enterReady(acc.rows); return; }
      if (acc.state === 'waiting' || acc.state === 'revoked') { showWait(acc); return; }
      // 申請被移除、身分對不上…：關掉視窗，「多台共用」那一塊有說明與按鍵。
      closeDialog(dlgLink);
      if (acc.state !== 'none') toast(describeGate(acc, 0, sync.linked()), 'warn');
      return;
    }
    if (before === acc.state || dlgLink.open) return;
    const on = sync.linked();
    if (acc.state === 'granted') toast('擁有人已經核准這台。到「更多 → 多台共用」按「完成連結」。', 'warn');
    else if (acc.state === 'none' && on && (before === 'waiting' || before === 'revoked' || before === 'dup')) toast('擁有人已經核准，恢復同步。');
    else if (acc.state === 'waiting' && on) toast(describeGate(acc, sync.status().pending, true), 'warn');
    else if (acc.state === 'revoked' || acc.state === 'removed' || acc.state === 'invite' || acc.state === 'mismatch' || acc.state === 'dup') toast(describeGate(acc, sync.status().pending, on), 'warn');
    else if (acc.state === 'lapsed') toast(describeGate(acc, 0, false), 'warn');
  }

  // 這段文字如果是連結碼（或含連結碼的網址），就開啟連結視窗並回傳 true；不是就回傳 false。
  function tryLink(text) {
    const link = parseLinkCode(text);
    if (!link) return false;
    const code = formatLinkCode(link);
    if (dlgLink.open) return true;   // 已經在問了
    if (sync.linked()) {
      // 這個裝置被雲端停用了、拿到的又是同一份資料的連結碼：就是要換新的身分重新申請。
      if (sync.access().state === 'dup' && sync.linkedDep() === link.dep) {
        if (topDialog()) toast('請先關閉視窗，再用連結碼重新申請。', 'warn');
        else openRenew(code);
        return true;
      }
      toast(sync.linkedDep() === link.dep
        ? '這台已經連結了。'
        : '這台已經連結到另一份資料。要換的話，先到「更多 → 多台共用」解除連結。', 'warn');
      return true;
    }
    if (topDialog()) {
      toast('請先關閉視窗，再連結。', 'warn');
      return true;
    }
    const acc = sync.access();
    if (acc.state === 'waiting' || acc.state === 'revoked' || acc.state === 'granted') {
      toast('這台已經送出申請了。要換一組連結碼，先到「更多 → 多台共用」按「取消申請」。', 'warn');
      openCurrent();
      return true;
    }
    if (acc.state !== 'none') sync.cancelRequest();   // 之前沒成功的申請：直接用新的連結碼重來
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

  // 貼了連結碼但沒有連結就離開「更多」：把欄位清掉，連結碼不留在畫面上。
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
    if (busy) return;
    if (step === 'wait') {
      sync.cancelRequest();
      lastGate = 'none';
      closeDialog(dlgLink);
      render();
      toast('已取消申請');
      return;
    }
    closeDialog(dlgLink);
  });

  $('#btnSyncLinkHide').addEventListener('click', function () {
    if (!busy) closeDialog(dlgLink);
  });

  // 申請或連結進行中不讓返回鍵或 Esc 把視窗關掉。
  dlgLink.addEventListener('cancel', function (e) {
    if (busy) e.preventDefault();
  });

  dlgLink.addEventListener('close', function () {
    pendingCode = '';
    ready = false;
    step = '';
    render();
  });

  // 送出申請。
  async function ask() {
    const code = pendingCode;
    busy = true;
    renderMode();
    showProgress('申請中…', false);
    let got;
    try {
      got = await sync.request(code, { name: $('#syncName').value });
    } catch (e) {
      busy = false;
      renderMode();
      showProgress(askFailed(e), true);
      return;
    }
    busy = false;
    showProgress('', false);
    // 申請送出去了：欄位裡的連結碼不用再留在畫面上。
    codeInput.value = '';
    setCodeError('');
    if (!dlgLink.open) return;
    if (got.state === 'approved' || got.state === 'legacy') enterReady(got.rows);
    else showWait(sync.access());
  }

  // 完成連結。useMode：'merge' 或 'replace'。
  async function finish(useMode) {
    const code = pendingCode;
    if (useMode === 'replace') {
      // 會刪掉這台的資料，再確認一次。
      const yes = await confirmBox({
        title: '用雲端的資料取代這台？',
        message: '這台現有的' + localSummary + '（還有優惠）會刪除，換成雲端的，不能復原。\n開始前會先下載一份備份檔。',
        okText: '取代並連結',
        danger: true
      });
      if (!yes || step !== 'ready' || busy) return;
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
      st = await sync.link(code || undefined, { mode: useMode, name: $('#syncName').value });
    } catch (e) {
      busy = false;
      renderMode();
      showProgress('沒有連結成功：' + (e && e.message ? e.message : e) + '。這台的資料沒有變動。', true);
      return;
    }
    busy = false;
    lastGate = 'none';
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
  }

  // 取名：一邊打字一邊決定「申請連結」能不能按；打完按 Enter 就送出（中文輸入法選字時的 Enter 不算）。
  $('#syncName').addEventListener('input', renderMode);
  $('#syncName').addEventListener('keydown', function (e) {
    if (!isSubmitEnter(e)) return;
    e.preventDefault();
    if (!busy && step === 'ask') $('#btnSyncLinkGo').click();
  });

  $('#btnSyncLinkGo').addEventListener('click', async function () {
    if (busy) return;
    if (step === 'ask') {
      if (pendingCode && cleanName($('#syncName').value) !== '') ask();
      return;
    }
    if (step === 'wait') {
      busy = true;
      renderMode();
      showProgress('檢查中…', false);
      try {
        await sync.checkNow();
      } catch (e) { /* 結果看下面的狀態 */ }
      busy = false;
      renderMode();
      const acc = sync.access();
      showProgress(acc.state === 'waiting' ? (online() ? '還沒核准。' : '這台裝置現在沒有網路，連上後會自動檢查。') : '', false);
      render();
      return;
    }
    if (step === 'ready' && ready && !(needMode && !mode)) finish(needMode ? mode : 'merge');
  });

  // ---------- 連結新裝置 ----------

  function showShareInfo(message, failed) {
    const box = $('#syncShareInfo');
    box.textContent = message || '';
    box.hidden = !message;
    box.className = 'note sync-progress' + (failed ? ' failed' : '');
  }

  $('#btnSyncShare').addEventListener('click', async function () {
    if (!sync.linked()) return;
    shareCode = '';
    $('#syncShareBody').hidden = true;
    $('#btnSyncCopy').disabled = true;
    showShareInfo('正在向雲端要連結碼…', false);
    openDialog(dlgShare);
    let code;
    try {
      code = await sync.shareCode();
    } catch (e) {
      const why = e && e.code === 'network'
        ? (online() ? '連不上雲端，所以拿不到連結碼。請確認網路正常，關掉這個視窗再試一次。' : '這台裝置現在沒有網路。連上網路後才能顯示連結碼。')
        : '拿不到連結碼：' + (e && e.message ? e.message : e) + '。請關掉這個視窗，等一下再試。';
      if (dlgShare.open) showShareInfo(why, true);
      return;
    }
    if (!dlgShare.open || !code) return;
    shareCode = code;
    $('#syncShareCode').textContent = code;
    // 雲端的小程式還是舊版時，連結碼仍然等於鑰匙：照實寫，不要讓人以為外流也沒關係。
    $('#syncShareNote').textContent = sync.linkCode() !== ''
      ? '雲端的小程式還是舊版：這組連結碼等於鑰匙，拿到的人可以讀寫整份資料。不要傳給別人，也不要把這個畫面截圖貼到公開的地方。更新小程式之後，連結碼就只能用來申請，要擁有人打勾才連得上。'
      : '新裝置申請之後會顯示核對碼，要擁有人在試算表的「裝置-POS」分頁把它打勾才連得上。連結碼本身只能用來申請；還是不要公開張貼，免得有人亂申請。';
    try {
      drawQr($('#syncQr'), location.origin + location.pathname + '#link=' + code);
      $('#syncQr').hidden = false;
    } catch (e) {
      // 畫不出來（極舊的瀏覽器）：還有下面的連結碼可以用。
      $('#syncQr').hidden = true;
    }
    showShareInfo('', false);
    $('#syncShareBody').hidden = false;
    $('#btnSyncCopy').disabled = false;
  });

  $('#btnSyncCopy').addEventListener('click', async function () {
    const code = shareCode;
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
    shareCode = '';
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
