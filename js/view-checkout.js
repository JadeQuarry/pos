// 收銀頁：結帳清單、條碼輸入框、選商品、自訂品項。

import {
  cashierCart, emptyCart, addProduct, addCustomItem, setQty, setPrice, removeLine, setLineLoc,
  searchProducts, orderProducts, mergeOrder, starFirst, isStarred, categoriesOf, CART_STORAGE_KEY,
  MODE_STORAGE_KEY, EDIT_STORAGE_KEY, cartOfSale, cutOf, isWholesale, isReturn, stageOf, dayKey, isDay, vendorPrice, wholesalePrice, repriceCart, stagesOf, stageName
} from './core.js';
import { initArrange, canArrange } from './arrange.js';
import { lineTag, markedIdsFor, priceCart } from './promo.js';
import { vendorMenu } from './view-vendors.js';
import { $, $all, h, clear, money, oldPrice, toast, beep, openDialog, closeDialog, confirmBox, numberPad, createPad, isSubmitEnter } from './ui.js';

const MAX_TILES = 240;
const WIDE = '(min-width: 900px)';

function loadCart() {
  try {
    const saved = JSON.parse(localStorage.getItem(CART_STORAGE_KEY));
    const ok = saved && Array.isArray(saved.lines) && saved.lines.every(function (l) {
      return l && typeof l.key === 'string' && typeof l.name === 'string' &&
        Number.isInteger(l.price) && Number.isInteger(l.qty) && l.qty > 0;
    });
    return ok ? { lines: saved.lines } : emptyCart();
  } catch (e) {
    return emptyCart();
  }
}

function saveCart(cart) {
  try { localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart)); } catch (e) { /* 存不了就只留在記憶體 */ }
}

// 收銀模式：{ wholesale 是不是批發, vendorId 公司（空白是還沒選）, shipDay 自己選的出貨日或退貨日（空白是今天） }
function modeOf(wholesale) {
  return { wholesale: wholesale, vendorId: '', shipDay: '' };
}

function loadMode() {
  try {
    const m = JSON.parse(localStorage.getItem(MODE_STORAGE_KEY));
    if (m && m.wholesale === true) {
      return { wholesale: true, vendorId: typeof m.vendorId === 'string' ? m.vendorId : '', shipDay: isDay(m.shipDay) ? m.shipDay : '' };
    }
  } catch (e) { /* 讀不到就當零售 */ }
  return modeOf(false);
}

// 正在修改的那一筆：{ id, no, ws, back 是不是退貨, vendorName, shipDay, total, stage 批發的狀態, payMethod, paid, promoId 原本套用的優惠,
//   was 原本的清單（用來看有沒有改）, keep { cart, mode } 修改之前的清單與模式，改完放回去 }。沒有在修改是 null。
// 和清單一樣存著：改到一半重新開啟，還是在修改，不會變成另外結一筆。
function loadEdit() {
  try {
    const e = JSON.parse(localStorage.getItem(EDIT_STORAGE_KEY));
    return e && typeof e.id === 'string' && e.keep && e.keep.cart && Array.isArray(e.keep.cart.lines) && e.keep.mode ? e : null;
  } catch (e) {
    return null;
  }
}

function saveEdit(edit) {
  try {
    if (edit) localStorage.setItem(EDIT_STORAGE_KEY, JSON.stringify(edit));
    else localStorage.removeItem(EDIT_STORAGE_KEY);
  } catch (e) { /* 存不了就只留在記憶體 */ }
}

// 清單的內容，用來看有沒有改過。
function linesText(cart) {
  return JSON.stringify(cart.lines.map(function (l) { return [l.productId, l.name, l.price, l.qty]; }));
}

// 看起來像條碼（英數符號、沒有空白），才值得開新增表單；中文關鍵字找不到就只提示。
function looksLikeBarcode(text) {
  return /^[\x21-\x7E]{3,}$/.test(text);
}

export function initCheckout(ctx) {
  const scanBox = $('#scanBox');
  const linesBox = $('#cartLines');
  const dlgPicker = $('#dlgPicker');
  const pickerSearch = $('#pickerSearch');
  const dlgCustom = $('#dlgCustom');
  const wide = window.matchMedia(WIDE);

  let cart = loadCart();
  let pickerCat = '';
  let mode = loadMode();
  let shipping = false;
  let edit = loadEdit();

  // ---------- 零售與批發 ----------

  const wsVendor = $('#wsVendor');
  const wsShipDay = $('#wsShipDay');
  const showVendorMenu = vendorMenu(ctx, wsVendor, function (id) {
    setMode(Object.assign({}, mode, { vendorId: id }));
  });

  function vendorNow() {
    return ctx.state.vendors.filter(function (v) { return v.id === mode.vendorId; })[0] || null;
  }

  // 沒有自己選日期就是今天：一直停在批發、放著過了一夜，也會跟著換成新的一天。
  function shipDayNow() {
    return mode.shipDay || dayKey(Date.now());
  }

  // 要不要顯示庫存。收銀不用知道（改回管理、資料還沒收完的那一段也不顯示）。
  function showsStock(p) {
    return !ctx.isCashier() && p.stock !== null && p.stock !== undefined;
  }

  // 這個商品現在該賣多少：零售照牌價；批發照公司的專案價，沒有設定的照牌價。
  function priceOf(product) {
    return mode.wholesale ? wholesalePrice(product, mode.vendorId) : product.price;
  }

  // 這個商品現在用的是不是這家公司的專案價。
  function isDeal(product) {
    return mode.wholesale && vendorPrice(product, mode.vendorId) !== null;
  }

  // 最上面的「零售／批發」、「更多」裡的切換鍵，以及收銀頁選公司和日期的那一列、最下面的鍵。
  function renderMode() {
    const name = mode.wholesale ? '批發' : '零售';
    const chip = $('#modeChip');
    chip.textContent = name;
    chip.classList.toggle('wholesale', mode.wholesale);
    chip.setAttribute('aria-label', '收銀模式：' + name + '，點一下切換');
    $all('#saleMode button, #modeMenu button').forEach(function (b) {
      b.setAttribute('aria-pressed', (b.getAttribute('data-mode') === 'wholesale') === mode.wholesale ? 'true' : 'false');
    });
    document.body.classList.toggle('wholesale', mode.wholesale);   // 各頁的優惠跟著藏起來（見 app.css）
    $('#wsPay').hidden = !mode.wholesale;
    $('#wsBar').hidden = !mode.wholesale || !!edit;   // 修改時公司和日期照原單
    $('#btnPay').hidden = mode.wholesale;
    $('#editBar').hidden = !edit;
    $('#editWhat').textContent = edit ? edit.no + (edit.ws ? '　' + edit.vendorName + ' ' + (edit.back ? '退貨' : '出貨') : '') + (edit.cut > 0 ? '　折讓 \u2212' + money(edit.cut) : '') : '';
    $('#payLabel').textContent = edit ? '儲存修改' : '結帳';
    $('#btnShip').hidden = !!edit && edit.back;
    $('#btnReturn').hidden = !!edit && !edit.back;
    $('#btnShip').textContent = edit ? '儲存修改' : '出貨';
    $('#btnReturn').textContent = edit ? '儲存修改' : '退貨';
    $('#cartEmpty').textContent = mode.wholesale ? '選公司，刷條碼或點「選商品」，再按「出貨」或「退貨」。' : '刷條碼，或點「選商品」開始結帳。';
    showVendorMenu(mode.vendorId, '請選擇');
    wsShipDay.value = shipDayNow();
  }

  // 換成零售、批發或另一家公司：清單與商品牌都照新的價格，商品頁也跟著換。
  function setMode(next) {
    mode = next;
    ctx.state.mode = mode;
    try { localStorage.setItem(MODE_STORAGE_KEY, JSON.stringify(mode)); } catch (e) { /* 存不了就只留在記憶體 */ }
    cart = repriceCart(cart, ctx.state.products, priceOf);
    renderMode();
    renderPicker();
    render();
    ctx.emit('mode');
  }

  function pickMode(e) {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    showModeMenu(false);
    if (edit) { toast('正在修改 ' + edit.no + '，改完或按「不改了」之後再切換。', 'warn'); return; }
    const wholesale = btn.getAttribute('data-mode') === 'wholesale';
    if (wholesale !== mode.wholesale) setMode(modeOf(wholesale));
  }

  // 點最上面的「零售／批發」，就在它下面列出兩種，直接選，不換頁。
  const modeChip = $('#modeChip');
  const modeMenu = $('#modeMenu');

  function showModeMenu(on) {
    modeMenu.hidden = !on;
    modeChip.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!on) return;
    // 裝置名稱有長有短，標示的位置不固定：選單對齊它，靠右邊放不下就往左移。
    const at = modeChip.getBoundingClientRect();
    modeMenu.style.top = (at.bottom + 6) + 'px';
    modeMenu.style.left = Math.max(8, Math.min(at.left, window.innerWidth - modeMenu.offsetWidth - 8)) + 'px';
  }

  $('#saleMode').addEventListener('click', pickMode);
  modeMenu.addEventListener('click', pickMode);
  modeChip.addEventListener('click', function () { showModeMenu(modeMenu.hidden); });
  document.addEventListener('pointerdown', function (e) {
    if (!modeMenu.hidden && !modeMenu.contains(e.target) && !modeChip.contains(e.target)) showModeMenu(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || modeMenu.hidden) return;
    showModeMenu(false);
    modeChip.focus();
  });
  window.addEventListener('resize', function () { showModeMenu(false); });
  ctx.on('tab', function () { showModeMenu(false); });

  wsShipDay.addEventListener('change', function () {
    setMode(Object.assign({}, mode, { shipDay: wsShipDay.value }));
  });

  // 權限變成「收銀」：只剩零售，清單上自己打的金額（自訂品項、改過的單價）不留。
  ctx.on('role', function () {
    showModeMenu(false);
    if (ctx.isCashier()) {
      setArranging(false);
      closeDialog(dlgCustom);
      if (edit) { cart = edit.keep.cart; edit = null; saveEdit(null); }
      cart = cashierCart(cart, ctx.state.products);
      setMode(modeOf(false));
    }
    else render();
  });

  // 名單有變（別台也可能改）：選著的公司被刪掉了就回到「請選擇」。
  ctx.on('vendors', function () {
    if (mode.vendorId && !vendorNow()) setMode(Object.assign({}, mode, { vendorId: '' }));
    else renderMode();
  });

  // 放著過了一夜再回來：畫面上的日期換成新的一天。
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') renderMode();
  });

  // 批發的「出貨」「退貨」：清單記成一張單，不收錢。確認時順便選狀態，沒選就是待請款。
  async function ship(isReturn) {
    const vendor = vendorNow();
    if (!vendor) { toast('請先選公司', 'warn'); wsVendor.focus(); return; }
    if (shipping) return;
    shipping = true;
    const verb = isReturn ? '退貨' : '出貨';
    const shipDay = shipDayNow();
    try {
      const sold = cart;
      const totals = priceCart(sold, null, {});
      const answer = await confirmBox({
        title: isReturn ? '「' + vendor.name + '」退貨？' : '出貨給「' + vendor.name + '」？',
        message: verb + '日 ' + shipDay + '\n' + totals.qty + ' 件，合計 ' + money(totals.total),
        choice: { label: '狀態', options: stagesOf(isReturn), hint: '之後在紀錄頁可以改。' },
        okText: '確定' + verb
      });
      if (!answer) return;
      const sale = await ctx.store.createSale({
        cart: sold,
        time: Date.now(),
        wholesale: { vendorId: vendor.id, vendorName: vendor.name, shipDay: shipDay, isReturn: isReturn, stage: answer.choice },
        loc: ctx.currentLoc(),
        deviceName: ctx.sync.access().name
      });
      cart = emptyCart();
      setMode(modeOf(true));   // 還是批發；公司要重新選，免得下一張沿用這一家的價錢
      beep('ok');
      toast((isReturn ? '「' + vendor.name + '」已退貨，' : '已出貨給「' + vendor.name + '」，') + money(totals.total) + ' ' + stageName(answer.choice, isReturn));
      ctx.afterSale(sale);
    } catch (e) {
      beep('error');
      toast(verb + '失敗：' + e.message, 'error');
    } finally {
      shipping = false;
    }
  }

  $('#btnShip').addEventListener('click', function () { if (edit) saveWholesale(); else ship(false); });
  $('#btnReturn').addEventListener('click', function () { if (edit) saveWholesale(); else ship(true); });

  // ---------- 修改交易 ----------
  // 把原單的內容帶到清單上改；按「儲存修改」才作廢原單、存成新的一筆，中途不改了，原單就完全沒動。

  // 修改時照原單套用的優惠算，不管現在開著哪一個；那個優惠已經刪掉了就沒有折扣。
  function editPromoInput() {
    const promo = ctx.state.promos.filter(function (p) { return p.id === edit.promoId; })[0] || null;
    return { promo: promo, markedIds: promo ? markedIdsFor(ctx.state.products, promo.id) : {} };
  }

  function priceNow() {
    if (mode.wholesale) return priceCart(cart, null, {});
    if (!edit) return ctx.price(cart);
    const input = editPromoInput();
    return priceCart(cart, input.promo, input.markedIds, edit.cut);
  }

  // 回傳有沒有開始。
  function startEdit(sale) {
    if (edit) { toast('正在修改 ' + edit.no + '，先改完或按「不改了」。', 'warn'); ctx.switchTab('checkout'); return false; }
    const ws = isWholesale(sale);
    const was = cartOfSale(sale);
    edit = {
      id: sale.id, no: sale.no, ws: ws, back: isReturn(sale), total: sale.total, stage: ws ? stageOf(sale) : '',
      vendorName: ws ? sale.wholesale.vendorName : '', shipDay: ws ? sale.wholesale.shipDay : '',
      payMethod: sale.payMethod, paid: sale.paid, promoId: sale.promo ? sale.promo.id : '', cut: cutOf(sale),
      was: linesText(was), keep: { cart: cart, mode: mode }
    };
    saveEdit(edit);
    cart = was;
    const known = ws && ctx.state.vendors.some(function (v) { return v.id === sale.wholesale.vendorId; });
    setMode(ws ? { wholesale: true, vendorId: known ? sale.wholesale.vendorId : '', shipDay: '' } : modeOf(false));
    ctx.switchTab('checkout');
    const now = priceNow().total;
    if (!ws && now !== sale.total) toast('當初的優惠改過或刪掉了，合計從 ' + money(sale.total) + ' 變成 ' + money(now) + '，請確認。', 'warn');
    return true;
  }

  function endEdit() {
    const keep = edit.keep;
    edit = null;
    cart = keep.cart;
    setMode(keep.mode);
    saveEdit(null);
  }

  async function saveNew(input) {
    return ctx.store.replaceSale(edit.id, Object.assign({ cart: cart, time: Date.now(), by: ctx.sync.access().name }, input));
  }

  async function saved(sale) {
    const no = edit.no;
    endEdit();
    toast('已把 ' + no + ' 改成 ' + sale.no);
    await ctx.afterSale(sale);
    ctx.switchTab('sales');
  }

  async function saveWholesale() {
    if (shipping) return;
    shipping = true;
    try {
      const total = priceNow().total * (edit.back ? -1 : 1);
      const gap = Math.abs(total) - Math.abs(edit.total);
      const wasPaid = edit.stage === 'paid';
      const answer = await confirmBox({
        title: '儲存修改？',
        message: '「' + edit.vendorName + '」' + (edit.back ? '退貨' : '出貨') + '，' + (gap === 0 ? '合計 ' + money(total) + '，金額沒變。'
          : '合計從 ' + money(edit.total) + ' 改成 ' + money(total) + '。') +
          (wasPaid && gap !== 0 ? '\n原單已經結清，這次差 ' + money(Math.abs(gap)) + '，記得跟公司算清楚。' : '') + '\n原單會作廢，留在紀錄裡。',
        choice: {
          label: '狀態', options: stagesOf(edit.back), on: wasPaid && gap !== 0 ? 'todo' : edit.stage,
          hint: wasPaid && gap !== 0 ? '差額也算清楚了，再選「已結清」。' : '之後可以在紀錄頁改。'
        },
        okText: '儲存修改'
      });
      if (!answer) return;
      if (linesText(cart) === edit.was && answer.choice === edit.stage) { toast('內容沒有改，不用儲存。', 'warn'); return; }
      const sale = await saveNew({ stage: answer.choice });
      beep('ok');
      await saved(sale);
    } catch (e) {
      beep('error');
      toast('沒有存成：' + e.message, 'error');
    } finally {
      shipping = false;
    }
  }

  function saveRetail() {
    ctx.pay.open(cart, saved, {
      promoIn: editPromoInput(), payMethod: edit.payMethod, paid: edit.paid, cut: edit.cut,
      save: function (pay) {
        if (linesText(cart) === edit.was && pay.cut === (edit.cut || 0) && pay.payMethod === edit.payMethod && (pay.paid === null || pay.paid === edit.paid)) {
          return Promise.reject(new Error('內容沒有改'));
        }
        const input = editPromoInput();
        return saveNew({ payMethod: pay.payMethod, paid: pay.paid, promo: input.promo, markedIds: input.markedIds, cut: pay.cut });
      }
    });
  }

  $('#btnEditCancel').addEventListener('click', async function () {
    if (linesText(cart) !== edit.was &&
      !(await confirmBox({ title: '不改了？', message: '剛才改的不會存，原單 ' + edit.no + ' 維持原樣。', okText: '不改了' }))) return;
    endEdit();
    ctx.switchTab('sales');
  });

  // ---------- 清單 ----------

  function removeIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M6 6l12 12M18 6L6 18');
    svg.appendChild(path);
    return svg;
  }

  // 優惠貼紙行與「優惠」鍵：有建立優惠才有鍵；有開優惠才有貼紙行。
  function renderPromo(pricing) {
    const promo = mode.wholesale ? null : edit ? editPromoInput().promo : ctx.activePromo();   // 批發不套用優惠
    const btn = $('#btnPromo');
    btn.hidden = mode.wholesale || !!edit || ctx.state.promos.length === 0;
    btn.setAttribute('aria-pressed', promo ? 'true' : 'false');
    $('#cartPromo').hidden = !promo;
    if (!promo) return;
    $('#cartPromoName').textContent = promo.name;
    const off = $('#cartPromoOff');
    const promoOff = pricing.discount - (pricing.cut || 0);   // 修改有折讓的交易：折讓寫在上面那一條
    if (promoOff > 0) {
      off.className = 'num';
      off.textContent = '\u2212' + money(promoOff);
    } else {
      off.className = 'pending';
      off.textContent = pricing.count > 0 ? '未達條件' : '';
    }
  }

  function render(flashKey) {
    // 用目前開著的優惠算一次：每一行送幾件或折多少、整張單折多少。
    const pricing = priceNow();
    const promoType = pricing.promo ? pricing.promo.type : '';
    clear(linesBox);
    const byId = Object.create(null);
    ctx.state.products.forEach(function (p) { byId[p.id] = p; });
    cart.lines.forEach(function (l, i) {
      // 批發：照專案價的劃掉牌價；自己改過單價的，劃掉原本該賣的價錢。零售照舊。
      const product = mode.wholesale && mode.vendorId ? byId[l.productId] : null;
      const deal = !!product && l.fixed !== true && isDeal(product);
      const old = product ? (l.fixed === true ? priceOf(product) : product.price) : l.price;
      const oldEl = oldPrice(old, l.price);
      const price = [oldEl, h('span', { class: deal ? 'deal' : '', text: money(l.price) })];
      const tag = lineTag(promoType, pricing.lines[i]);
      linesBox.appendChild(h('li', { class: 'line' + (l.key === flashKey ? ' flash' : ''), dataset: { key: l.key } }, [
        h('div', { class: 'line-top' }, [
          h('span', { class: 'line-name', text: l.name }),
          tag ? h('span', { class: 'line-tag', text: tag }) : null,
          h('button', { type: 'button', class: 'line-remove', 'aria-label': '移除 ' + l.name }, [removeIcon()])
        ]),
        h('div', { class: 'line-bottom' }, [
          ctx.isCashier() ? h('span', { class: 'line-price num fixed', text: money(l.price) })
            : h('button', { type: 'button', class: 'line-price num', 'aria-label': (deal ? '專案價 ' : '單價 ') + l.price + ' 元' + (oldEl ? '，原本 ' + old + ' 元' : '') + '，點一下修改' }, price),
          h('div', { class: 'stepper' }, [
            h('button', { type: 'button', class: 'line-minus', 'aria-label': '減少數量', text: '−' }),
            h('button', { type: 'button', class: 'line-qty num', 'aria-label': '數量 ' + l.qty + '，點一下修改', text: String(l.qty) }),
            h('button', { type: 'button', class: 'line-plus', 'aria-label': '增加數量', text: '+' })
          ]),
          h('span', { class: 'line-subtotal num', text: money(l.price * l.qty) })
        ])
      ]));
    });
    $('#cartEmpty').hidden = pricing.count > 0;
    $('#cartQty').textContent = $('#wsQty').textContent = pricing.qty + ' 件';
    $('#cartTotal').textContent = $('#wsTotal').textContent = money(pricing.total);
    ['#btnPay', '#btnShip', '#btnReturn', '#btnClear'].forEach(function (id) { $(id).disabled = pricing.count === 0; });
    renderPromo(pricing);
    saveCart(cart);
    markPicked();
    if (flashKey) {
      const el = $all('.line', linesBox).filter(function (n) { return n.getAttribute('data-key') === flashKey; })[0];
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    }
  }

  function lineOf(key) {
    return cart.lines.filter(function (l) { return l.key === key; })[0] || null;
  }

  function add(product) {
    const key = 'p:' + product.id;
    const isNew = !lineOf(key);
    cart = addProduct(cart, Object.assign({}, product, { price: priceOf(product) }));
    // 記下加入當下的位置（沒開記錄位置或還沒定到位時不會記，也不會等）。
    cart = setLineLoc(cart, key, ctx.currentLoc());
    render(key);
    beep('ok');
    // 手機的選商品視窗會蓋住清單，另外提示一下有加進去。連點加數量時只提示第一下，其餘看右上角的數字。
    if (dlgPicker.open && isNew) toast('已加入「' + product.name + '」');
    if (showsStock(product) && !edit) {   // 修改時，庫存已經扣過原單的數量，比不準
      const line = lineOf(key);
      if (line && line.qty > product.stock) {
        toast(product.stock > 0
          ? '「' + product.name + '」庫存只剩 ' + product.stock
          : '「' + product.name + '」已經沒有庫存', 'warn');
      }
    }
  }

  linesBox.addEventListener('click', async function (e) {
    const lineEl = e.target.closest('.line');
    const btn = e.target.closest('button');
    if (!lineEl || !btn) return;
    const key = lineEl.getAttribute('data-key');
    const line = lineOf(key);
    if (!line) return;
    if (btn.classList.contains('line-remove')) {
      cart = removeLine(cart, key);
      render();
    } else if (btn.classList.contains('line-minus')) {
      cart = setQty(cart, key, line.qty - 1);
      render();
    } else if (btn.classList.contains('line-plus')) {
      cart = setQty(cart, key, line.qty + 1);
      render();
    } else if (btn.classList.contains('line-qty')) {
      const n = await numberPad({ title: line.name + ' 的數量', value: line.qty });
      if (n !== null) { cart = setQty(cart, key, n); render(); }
    } else if (btn.classList.contains('line-price')) {
      const n = await numberPad({ title: line.name + ' 的單價', value: line.price, prefix: '$' });
      if (n !== null) { cart = setPrice(cart, key, n); render(); }
    }
  });

  // 清空之前先問一次。清單下面的「清空」和手機「選商品」視窗裡的「清空」問的是同一句。
  function askClear() {
    return confirmBox({ title: '清空清單？', message: '清單上的品項會全部移除。', okText: '清空', danger: true });
  }

  $('#btnClear').addEventListener('click', async function () {
    if (cart.lines.length === 0) return;
    if (await askClear()) { cart = emptyCart(); render(); }
  });

  // 手機的「選商品」視窗蓋住了清單：在視窗裡也能把整張清單清掉（刷條碼、自訂品項加的也算）。
  // 和上面那一顆一樣先問一次（1.7.1 是不問直接清；這顆就在「完成」旁邊容易按錯，1.7.2 改成先問）。
  $('#btnPickerClear').addEventListener('click', async function () {
    if (cart.lines.length === 0) return;
    if (!(await askClear())) return;
    cart = emptyCart();
    render();
    // 這顆鍵清完就收起來了：焦點放回視窗本身，和剛打開時一樣。
    try { dlgPicker.focus(); } catch (e) { /* 聚焦失敗不影響使用 */ }
    toast('已清空清單');
  });

  $('#btnPromo').addEventListener('click', function () { ctx.promos.openChooser(); });

  // 優惠被開關、修改或刪除時，金額要重算。
  ctx.on('promos', function () { render(); });

  $('#btnPay').addEventListener('click', function () {
    if (cart.lines.length === 0) return;
    if (edit) { saveRetail(); return; }
    ctx.pay.open(cart, function (sale) {
      cart = emptyCart();
      render();
      ctx.afterSale(sale);
    });
  });

  // ---------- 條碼與文字輸入 ----------

  // 掃描槍刷到的條碼：有就加入，沒有就開新增表單，存檔後直接加入。
  function handleScan(code) {
    const product = ctx.findByBarcode(code);
    if (product) { add(product); return; }
    beep('error');
    if (ctx.isCashier()) { toast('找不到條碼 ' + code + '，請管理的裝置建檔。', 'error'); return; }
    ctx.productForm.open({
      barcode: code,
      note: '找不到條碼 ' + code + '。填好品名與牌價，儲存後會直接加入清單。',
      vendorId: mode.vendorId,
      onSaved: add
    });
  }

  // 手動輸入：先當條碼找，找不到再當關鍵字列出商品。
  function submitText(text) {
    const q = String(text || '').trim();
    if (!q) return;
    // 貼上或刷進來的是多台共用的連結碼：開啟連結確認，不當成條碼或品名。
    if (ctx.tryLinkCode(q)) return;
    const product = ctx.findByBarcode(q);
    if (product) { add(product); return; }
    const matches = searchProducts(ctx.state.products, q, '');
    if (matches.length > 0) {
      pickerCat = '';
      pickerSearch.value = q;
      renderPicker();
      if (!wide.matches) openDialog(dlgPicker);
      return;
    }
    if (looksLikeBarcode(q)) { handleScan(q); return; }
    beep('error');
    toast('找不到「' + q + '」', 'error');
  }

  let burstTimer = null;
  let lastLength = 0;

  function submitScanBox() {
    clearTimeout(burstTimer);
    const text = scanBox.value;
    scanBox.value = '';
    lastLength = 0;
    submitText(text);
  }

  scanBox.addEventListener('keydown', function (e) {
    if (isSubmitEnter(e)) { e.preventDefault(); submitScanBox(); }
  });

  // 有些內建掃描器不送按鍵，而是把整串條碼一次填進輸入框：一次多出 4 個字元以上就自動送出。
  scanBox.addEventListener('input', function (e) {
    const grew = typeof e.data === 'string' ? e.data.length : scanBox.value.length - lastLength;
    lastLength = scanBox.value.length;
    if (grew >= 4 && looksLikeBarcode(scanBox.value.trim())) {
      clearTimeout(burstTimer);
      burstTimer = setTimeout(submitScanBox, 80);
    }
  });

  // ---------- 選商品 ----------

  // 已選的標示：清單裡有的商品，商品牌變成黃色、右上角標出數量。點一下加 1 件，按住不放就取消。
  // 清單每次有變（刷條碼、加減數量、移除、清空、結完帳）都會重新標一次。
  function markPicked() {
    const qtyById = {};
    let pieces = 0;
    cart.lines.forEach(function (l) {
      if (l.key.indexOf('p:') === 0) qtyById[l.key.slice(2)] = l.qty;
      pieces += l.qty;
    });
    // 手機的「選商品」視窗會蓋住清單，在標題旁寫出整張清單目前有幾項、共幾件（刷條碼與自訂品項也算）。
    $('#pickerPicked').textContent = cart.lines.length > 0 ? '已選 ' + cart.lines.length + ' 項・' + pieces + ' 件' : '';
    // 同一列的「清空」：清單有東西才出現。
    $('#btnPickerClear').hidden = cart.lines.length === 0;
    $all('.tile', $('#pickerList')).forEach(function (tile) {
      const id = tile.getAttribute('data-id');
      const qty = Object.prototype.hasOwnProperty.call(qtyById, id) ? qtyById[id] : 0;
      const count = $('.tile-count', tile);
      if (qty > 0) {
        tile.classList.add('picked');
        tile.setAttribute('aria-label', ($('.tile-star', tile) ? '常用款，' : '') + $('.tile-name', tile).textContent + '，' + ($('.tile-price', tile).classList.contains('deal') ? '專案價 ' : '') + $('.tile-price', tile).textContent + '，已選 ' + qty + ' 件，點一下加 1 件，按住 ' + (HOLD_MS / 1000) + ' 秒取消');
        count.textContent = String(qty);
        count.hidden = false;
      } else {
        tile.classList.remove('picked');
        tile.removeAttribute('aria-label');
        count.textContent = '';
        count.hidden = true;
      }
    });
  }

  function renderPicker() {
    const products = ctx.state.products;
    arrange.cancel();   // 商品牌要重畫了，拖到一半的那一次放棄
    $('#btnArrange').hidden = !(canArrange() && products.length >= 2);
    const cats = categoriesOf(products);
    if (pickerCat && cats.indexOf(pickerCat) < 0) pickerCat = '';

    const catBox = $('#pickerCats');
    clear(catBox);
    if (cats.length > 0) {
      [''].concat(cats).forEach(function (c) {
        catBox.appendChild(h('button', {
          type: 'button', text: c || '全部', dataset: { cat: c },
          'aria-pressed': c === pickerCat ? 'true' : 'false'
        }));
      });
    }

    const list = $('#pickerList');
    const empty = $('#pickerEmpty');
    clearPress();   // 商品牌要重畫了，還按著的那一下不算
    clear(list);
    // 調整位置時列出全部商品；平常照搜尋與分類篩選。兩種都照自己排的順序，而且常用款（星號）一律排在最前面。
    const found = starFirst(orderProducts(arrange.active() ? products : searchProducts(products, pickerSearch.value, pickerCat), ctx.state.productOrder));
    $('#arrangeStarHint').hidden = !products.some(isStarred);
    found.slice(0, MAX_TILES).forEach(function (p) {
      const stock = showsStock(p)
        ? h('span', { class: 'tile-stock' + (p.stock <= 0 ? ' out' : ''), text: p.stock > 0 ? '剩 ' + p.stock : '缺貨' })
        : null;
      const starred = isStarred(p);
      list.appendChild(h('button', { type: 'button', class: 'tile' + (starred ? ' starred' : ''), dataset: { id: p.id } }, [
        starred ? h('span', { class: 'tile-star', role: 'img', 'aria-label': '常用款' }) : null,
        h('span', { class: 'tile-name', text: p.name }),
        h('span', { class: 'tile-foot' }, [
          oldPrice(p.price, priceOf(p)),
          h('span', { class: 'tile-price num' + (isDeal(p) ? ' deal' : ''), text: money(priceOf(p)) }),
          stock
        ]),
        h('span', { class: 'tile-count num', hidden: true })
      ]));
    });
    markPicked();
    if (products.length === 0) {
      empty.textContent = ctx.isCashier() ? '還沒有商品。' : '還沒有商品。到「商品」分頁新增，或直接刷條碼建檔。';
    } else if (found.length === 0) {
      empty.textContent = '沒有符合的商品。';
    } else if (found.length > MAX_TILES) {
      empty.textContent = '還有 ' + (found.length - MAX_TILES) + ' 項沒列出，請用搜尋縮小範圍。';
    } else {
      empty.textContent = '';
    }
    empty.hidden = empty.textContent === '';
  }

  pickerSearch.addEventListener('input', renderPicker);

  $('#pickerCats').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    pickerCat = btn.getAttribute('data-cat');
    renderPicker();
  });

  // 商品牌的點按：點一下（短按）加 1 件，連點就一直加；已選的商品按住滿 HOLD_MS 就取消，整項拿掉、數量歸 0。
  // 按超過 TAP_MS 就不算「點一下」，放開不會加 1；已選的商品從這時候開始顯示倒數，倒數跑 HOLD_MS − TAP_MS。
  // TAP_MS 用 Android 預設的「長按」時間：超過這個時間，手機本來就不會再把它當成點一下。
  // 要調「按住多久取消」只改 HOLD_MS（要比 TAP_MS 大）；倒數的長度和報讀文字會跟著變，tests/e2e/checkout.e2e.mjs 的 HOLD 也要跟著改。
  const TAP_MS = 400;
  const HOLD_MS = 700;
  const MOVE_PX = 10;
  const pickerList = $('#pickerList');
  // 倒數動畫的長度交給 CSS（.tile.holding::before）用。
  pickerList.style.setProperty('--hold-sweep', (HOLD_MS - TAP_MS) + 'ms');
  let press = null;         // 按著、還有可能變成「取消」的那一下：{ tile, x, y, timer }
  let downId = -1;          // 這一下是哪一根手指（或滑鼠）按的；別的手指的移動、放開都不管
  let tapTimer = 0;
  let tooLong = false;      // 這一下按得太久，放開不算「點一下」
  let skipClickUntil = 0;   // 在這個時間之前到的 click 不算（按太久之後放開的那一下）

  function productOfTile(tile) {
    const id = tile.getAttribute('data-id');
    return ctx.state.products.filter(function (p) { return p.id === id; })[0] || null;
  }

  // 這一下不會變成「取消」了（放開、滑開、或商品牌重畫了）。
  function clearPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press.tile.classList.remove('holding');
    press = null;
  }

  // 上一下整個結束。回傳它是不是按得太久（不算「點一下」）。
  function endPress() {
    const wasLong = tooLong;
    clearPress();
    clearTimeout(tapTimer);
    tooLong = false;
    return wasLong;
  }

  function cancelPicked(tile) {
    const key = 'p:' + tile.getAttribute('data-id');
    const line = lineOf(key);
    if (!line) return;
    cart = removeLine(cart, key);
    render();
    if (navigator.vibrate) navigator.vibrate(30);
    // 手機的選商品視窗會蓋住清單，另外提示一下已經拿掉。
    if (dlgPicker.open) toast('已取消「' + line.name + '」');
  }

  pickerList.addEventListener('pointerdown', function (e) {
    if (arrange.active()) return;        // 調整位置時，按住是用來拖的
    if (e.isPrimary === false) return;   // 第二根手指不算，照第一根的
    endPress();
    skipClickUntil = 0;
    downId = e.pointerId;
    const tile = e.target.closest('.tile');
    if (!tile || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const mine = press = { tile: tile, x: e.clientX, y: e.clientY, timer: 0 };
    tapTimer = setTimeout(function () {
      tooLong = true;
      if (press === mine && tile.classList.contains('picked')) tile.classList.add('holding');
    }, TAP_MS);
    mine.timer = setTimeout(function () {
      // 有出現倒數的才取消：按下去的時候還沒選、按到一半才被刷進來的不算。
      const holding = tile.classList.contains('holding');
      clearPress();
      if (holding) cancelPicked(tile);
    }, HOLD_MS);
  });
  // 手指滑開了（多半是在捲動清單）：不會取消。放開的位置可能在清單外面，所以聽整個視窗。
  // 瀏覽器自己判定是在捲動時會送 pointercancel，一樣當成放開。
  window.addEventListener('pointermove', function (e) {
    if (!press || e.pointerId !== downId) return;
    if (Math.abs(e.clientX - press.x) > MOVE_PX || Math.abs(e.clientY - press.y) > MOVE_PX) clearPress();
  }, true);
  function release(e) {
    if (e.pointerId !== downId) return;
    // 按太久之後放開，緊接著的那一下 click 不算；之後就恢復正常。
    if (endPress()) skipClickUntil = Date.now() + 400;
  }
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  // 長按不要跳出系統選單。
  pickerList.addEventListener('contextmenu', function (e) {
    if (e.target.closest('.tile')) e.preventDefault();
  });
  pickerList.addEventListener('click', function (e) {
    const tile = e.target.closest('.tile');
    if (!tile || arrange.active() || Date.now() < skipClickUntil) return;
    const product = productOfTile(tile);
    if (product) add(product);
  });

  // ---------- 調整位置 ----------

  // 放開時存下新的順序：畫面上排好的在前，沒列在畫面上的（超過上限的）接在後面。
  const arrange = initArrange(pickerList, {
    onDrop: function (shownIds) {
      const all = orderProducts(ctx.state.products, ctx.state.productOrder).map(function (p) { return p.id; });
      const saved = ctx.setProductOrder(mergeOrder(shownIds, all));
      // 常用款固定在最前面：拖過界的（沒有星號的拖進常用款之間，或常用款拖到後面）放開後回到自己那一區。
      const byId = {};
      ctx.state.products.forEach(function (p) { byId[p.id] = p; });
      const shown = shownIds.map(function (id) { return byId[id]; }).filter(Boolean);
      const settled = starFirst(shown).map(function (p) { return p.id; });
      if (settled.join('\n') !== shownIds.join('\n')) saved.then(renderPicker);
    }
  });

  function setArranging(next) {
    if (next === arrange.active()) return;
    if (next) {
      // 搬的是整份清單的位置：先把搜尋與分類清掉，列出全部。
      pickerSearch.value = '';
      pickerCat = '';
      arrange.start();
    } else {
      arrange.stop();
    }
    $('#picker').classList.toggle('arranging-mode', next);
    $('#arrangeBar').hidden = !next;
    renderPicker();
  }

  $('#btnArrange').addEventListener('click', function () { setArranging(true); });
  $('#btnArrangeDone').addEventListener('click', function () { setArranging(false); });
  dlgPicker.addEventListener('close', function () {
    setArranging(false);
    // 在視窗裡每加一項，後面的清單都會捲到那一項；選完回來要從第一項開始看。
    $('.ticket-paper').scrollTop = 0;
  });
  $('#btnArrangeReset').addEventListener('click', async function () {
    const ok = await confirmBox({
      title: '排回照品名的順序？',
      message: '你排好的位置會清掉；已連結的其他裝置也會跟著變。',
      okText: '照品名排'
    });
    if (!ok) return;
    await ctx.setProductOrder([]);
    renderPicker();
  });

  $('#btnPick').addEventListener('click', function () { openDialog(dlgPicker); });
  $('#btnPickerDone').addEventListener('click', function () { closeDialog(dlgPicker); });

  // 手機：商品清單放在全螢幕視窗裡；寬螢幕：直接放在收銀頁左側。
  function placePicker() {
    if (wide.matches) closeDialog(dlgPicker);
    (wide.matches ? $('#pickerPane') : $('#pickerSlot')).appendChild($('#picker'));
  }
  if (wide.addEventListener) wide.addEventListener('change', placePicker);
  else wide.addListener(placePicker);

  // ---------- 自訂品項 ----------

  const customPad = createPad($('#customPad'), {
    maxDigits: 7,
    onChange: function (n) {
      $('#customAmount').textContent = money(n);
      $('#btnCustomAdd').disabled = n <= 0;
    }
  });

  $('#btnCustom').addEventListener('click', function () {
    $('#customName').value = '';
    customPad.set(0, false);
    $('#customAmount').textContent = money(0);
    $('#btnCustomAdd').disabled = true;
    openDialog(dlgCustom);
  });

  $('#btnCustomCancel').addEventListener('click', function () { closeDialog(dlgCustom); });

  $('#btnCustomAdd').addEventListener('click', function () {
    const amount = customPad.get();
    if (amount <= 0) return;
    cart = addCustomItem(cart, $('#customName').value, amount);
    const key = cart.lines[cart.lines.length - 1].key;
    cart = setLineLoc(cart, key, ctx.currentLoc());
    closeDialog(dlgCustom);
    render(key);
  });

  placePicker();
  if (mode.vendorId && !vendorNow()) mode.vendorId = '';
  ctx.state.mode = mode;
  renderMode();
  renderPicker();
  render();

  return {
    handleScan: handleScan,
    startEdit: startEdit,
    // 商品資料有變（新增、改價、庫存變動、優惠標記）時重畫商品清單，折扣也重算。
    // 批發的清單照最新的價錢：出貨前常常是排到一半才發現還沒填這家公司的專案價，填完回來就要對。
    refreshProducts: function () {
      if (mode.wholesale) cart = repriceCart(cart, ctx.state.products, priceOf);
      renderPicker();
      render();
    },
    // 「自動停在條碼輸入框」：設成不彈出螢幕鍵盤，讓內建掃描器把條碼填進來。
    applyAutoFocus: function (on) {
      if (on) scanBox.setAttribute('inputmode', 'none');
      else scanBox.removeAttribute('inputmode');
    }
  };
}
