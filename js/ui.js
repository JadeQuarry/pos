// 畫面小工具：建立元素、對話框、提示訊息、確認框、數字鍵盤、提示音。
// 來自資料庫或檔案的文字一律用 textContent 放進畫面。

import { formatMoney } from './core.js';

export function $(selector, root) {
  return (root || document).querySelector(selector);
}

export function $all(selector, root) {
  return Array.prototype.slice.call((root || document).querySelectorAll(selector));
}

// h('button', { class: 'btn', text: '儲存', onclick: fn, dataset: { id: 'a' } }, [子元素…])
export function h(tag, props, children) {
  const el = document.createElement(tag);
  if (props) {
    Object.keys(props).forEach(function (k) {
      const v = props[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'dataset') Object.keys(v).forEach(function (d) { el.setAttribute('data-' + d, v[d]); });
      else if (k.indexOf('on') === 0 && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    });
  }
  (children || []).forEach(function (c) {
    if (c === null || c === undefined || c === false) return;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  });
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

// 負的（批發的退貨）把減號寫在最前面，用比較寬、和數字等高的那個減號。
export function money(n) {
  return (n < 0 ? '\u2212' : '') + '$' + formatMoney(Math.abs(n));
}

// 被取代的價錢，劃掉放在實際用的價錢前面（像特價標籤）：批發有專案價時劃掉牌價。兩個一樣就不用劃。
export function oldPrice(old, now) {
  return old === now ? null : h('s', { class: 'price-old num', text: money(old) });
}

// 真正要「送出」的 Enter。用注音等輸入法選字時按的 Enter 不算。
export function isSubmitEnter(e) {
  return e.key === 'Enter' && !e.isComposing && e.keyCode !== 229;
}

// ---------- 對話框 ----------

const dialogStack = [];

export function topDialog() {
  return dialogStack.length ? dialogStack[dialogStack.length - 1] : null;
}

function placeToasts() {
  const box = $('#toasts');
  const host = topDialog() || document.body;
  if (box && box.parentNode !== host) host.appendChild(box);
}

function forget(dlg) {
  const i = dialogStack.indexOf(dlg);
  if (i >= 0) dialogStack.splice(i, 1);
  placeToasts();
}

// 使用者按返回鍵或 Esc 關掉對話框時，也要從堆疊拿掉。
export function initDialogs() {
  $all('dialog').forEach(function (dlg) {
    dlg.addEventListener('close', function () { forget(dlg); });
  });
}

// focusEl 省略時把焦點放在對話框本身，避免手機一打開就彈出螢幕鍵盤。
export function openDialog(dlg, focusEl) {
  if (dlg.open) return;
  dlg.showModal();
  dialogStack.push(dlg);
  placeToasts();
  try { (focusEl || dlg).focus(); } catch (e) { /* 聚焦失敗不影響使用 */ }
}

// close 事件是稍後才發出的，所以這裡就先把堆疊更新好，
// 緊接著的掃描才不會以為視窗還開著。
export function closeDialog(dlg) {
  if (!dlg.open) return;
  dlg.close();
  forget(dlg);
}

// ---------- 提示訊息 ----------

// kind：省略為一般訊息，'warn' 為提醒，'error' 為錯誤。
export function toast(message, kind) {
  placeToasts();
  const box = $('#toasts');
  const el = h('div', {
    class: 'toast' + (kind ? ' toast-' + kind : ''),
    role: kind === 'error' ? 'alert' : 'status',
    text: message
  });
  box.appendChild(el);
  while (box.children.length > 3) box.removeChild(box.firstChild);
  setTimeout(function () {
    if (el.parentNode) el.parentNode.removeChild(el);
  }, kind === 'error' ? 4200 : 2800);
}

// ---------- 確認框 ----------

// opts.check：多一個勾選框 { text, hint, on }，on 是一打開就勾著，省略是沒勾；這時按確定回傳的是 { checked }，取消一樣是 false。
export function confirmBox(opts) {
  return new Promise(function (resolve) {
    const dlg = $('#dlgConfirm');
    const choices = $('#confirmChoices');
    const ok = $('#btnConfirmOk');
    const cancel = $('#btnConfirmCancel');
    let result = false;
    $('#confirmTitle').textContent = opts.title;
    $('#confirmMessage').textContent = opts.message || '';
    $('#confirmChoice').hidden = !opts.choice;
    $('#confirmChoice').setAttribute('aria-label', opts.choice ? opts.choice.label : '');
    $('#confirmChoiceHint').textContent = opts.choice ? opts.choice.hint : '';
    clear(choices);
    (opts.choice ? opts.choice.options : []).forEach(function (one, n) {
      const radio = h('input', { type: 'radio', name: 'confirmChoice', value: one[0] });
      radio.checked = opts.choice.on ? one[0] === opts.choice.on : n === 0;
      choices.appendChild(h('label', { class: 'switch' }, [radio, h('span', { class: 'switch-text', text: one[1] })]));
    });
    ok.textContent = opts.okText || '確定';
    ok.className = opts.danger ? 'btn danger' : 'btn primary';
    function onOk() { result = opts.choice ? { choice: $('input:checked', choices).value } : true; closeDialog(dlg); }
    function onCancel() { closeDialog(dlg); }
    function onClose() {
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      dlg.removeEventListener('close', onClose);
      resolve(result);
    }
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    dlg.addEventListener('close', onClose);
    openDialog(dlg);
  });
}

// ---------- 螢幕數字鍵盤 ----------
// 藍牙掃描槍連線時 Android 預設會收起螢幕鍵盤，所以金額與數量都用這個鍵盤輸入。

const PAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];
const PAD_LABELS = { clear: '清除', back: '退格' };

export function createPad(container, options) {
  const opts = options || {};
  const maxDigits = opts.maxDigits || 7;
  let digits = '';
  let replaceOnType = false;

  clear(container);
  PAD_KEYS.forEach(function (k) {
    container.appendChild(h('button', { type: 'button', dataset: { pad: k }, text: PAD_LABELS[k] || k }));
  });

  function get() {
    return digits === '' ? 0 : parseInt(digits, 10);
  }

  container.addEventListener('click', function (e) {
    const btn = e.target.closest('[data-pad]');
    if (!btn) return;
    const k = btn.getAttribute('data-pad');
    if (k === 'clear') {
      digits = '';
    } else if (k === 'back') {
      digits = digits.slice(0, -1);
    } else {
      if (replaceOnType || digits === '0') digits = '';
      if (digits.length < maxDigits) digits += k;
    }
    replaceOnType = false;
    if (opts.onChange) opts.onChange(get());
  });

  return {
    get: get,
    // replace 為 true 時，接下來按的第一個數字會取代目前的值（像全選後打字）。
    set: function (n, replace) {
      digits = n > 0 ? String(n) : '';
      replaceOnType = !!replace;
    }
  };
}

let sharedPad = null;
let sharedPadPrefix = '';
let sharedPadCheck = null;

// 開啟數字鍵盤對話框。回傳輸入的整數；取消回 null。
// check(n)（可省略）：每按一下就問一次，回傳 { ok 可不可以按確定, text 數字下面的說明 }。
export function numberPad(opts) {
  return new Promise(function (resolve) {
    const dlg = $('#dlgPad');
    const ok = $('#btnPadOk');
    const cancel = $('#btnPadCancel');
    const display = $('#padValue');
    let result = null;
    const note = $('#padNote');
    const show = function (n) {
      display.textContent = sharedPadPrefix + formatMoney(n);
      const said = sharedPadCheck ? sharedPadCheck(n) : null;
      note.hidden = !said;
      note.textContent = said ? said.text : '';
      ok.disabled = !!said && !said.ok;
    };
    sharedPadCheck = opts.check || null;
    if (!sharedPad) sharedPad = createPad($('#padKeys'), { maxDigits: 7, onChange: function (n) { show(n); } });
    sharedPadPrefix = opts.prefix || '';
    $('#padTitle').textContent = opts.title;
    sharedPad.set(opts.value || 0, true);
    show(opts.value || 0);
    function onOk() { result = sharedPad.get(); closeDialog(dlg); }
    function onCancel() { closeDialog(dlg); }
    function onClose() {
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      dlg.removeEventListener('close', onClose);
      resolve(result);
    }
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    dlg.addEventListener('close', onClose);
    openDialog(dlg);
  });
}

// ---------- 下載檔案 ----------

export function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: filename, style: 'display:none' });
  document.body.appendChild(link);
  link.click();
  setTimeout(function () {
    if (link.parentNode) link.parentNode.removeChild(link);
    URL.revokeObjectURL(url);
  }, 1500);
}

// ---------- 提示音 ----------

let audioCtx = null;
let soundOn = true;

export function setSound(on) {
  soundOn = !!on;
}

// kind：'ok' 短促高音；'error' 低沉長音。
export function beep(kind) {
  if (!soundOn) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const bad = kind === 'error';
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const now = audioCtx.currentTime;
    const len = bad ? 0.3 : 0.07;
    osc.type = bad ? 'square' : 'sine';
    osc.frequency.value = bad ? 220 : 1320;
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + len);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + len);
  } catch (e) { /* 沒有聲音不影響結帳 */ }
}
