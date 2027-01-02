// 結帳對話框：選付款方式、輸入實收、算找零、寫入交易。

import { PAY_METHODS, calcChange } from './core.js';
import { priceCart } from './promo.js';
import { $, $all, h, clear, money, toast, beep, openDialog, closeDialog, createPad, numberPad } from './ui.js';

export function initPayDialog(ctx) {
  const dlg = $('#dlgPay');
  const btnDone = $('#btnPayDone');
  const btnCut = $('#btnPayCut');
  const methodsBox = $('#payMethods');

  let cart = null;
  let promoIn = { promo: null, markedIds: {} };   // 開啟結帳視窗當下的優惠，畫面與寫入都用這一份
  let total = 0;
  let cut = 0;             // 零售被殺價，另外減多少
  let method = '現金';
  let busy = false;
  let finished = false;
  let afterSale = null;
  let edit = null;         // 正在修改交易，見 open

  // 修改交易時，原本是用現在不再提供的付款方式付的，多列那一種。
  function drawMethods(extra) {
    clear(methodsBox);
    PAY_METHODS.concat(extra && PAY_METHODS.indexOf(extra) < 0 ? [extra] : []).forEach(function (m) {
      methodsBox.appendChild(h('button', { type: 'button', text: m, dataset: { method: m } }));
    });
  }

  const pad = createPad($('#payPad'), { maxDigits: 7, onChange: update });

  function update() {
    const cash = method === '現金';
    const paid = pad.get();
    const c = calcChange(total, paid);
    $all('button', methodsBox).forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-method') === method ? 'true' : 'false');
    });
    // 不是收現金（轉帳、LINE Pay、台灣Pay）：實收、數字鍵、找零那一塊留著，只是變淡、不能按。
    // 以前是整塊收起來，視窗會縮小、下面的「取消」「完成結帳」跟著往上跑，手指容易按錯。
    const cashBox = $('#payCash');
    if (cash) cashBox.classList.remove('off');
    else cashBox.classList.add('off');
    $all('button', cashBox).forEach(function (b) { b.disabled = !cash; });
    // 這時實收就是應收的金額、沒有找零（打到一半的現金金額留在數字鍵裡，切回現金還在）。
    $('#payPaid').textContent = money(cash ? paid : total);
    const change = $('#payChange');
    const short = cash && !c.ok;
    change.textContent = short ? '還差 ' + money(c.short) : money(cash ? c.change : 0);
    if (short) change.classList.add('short');
    else change.classList.remove('short');
    btnDone.disabled = busy || short;
    btnCut.disabled = busy;
  }

  // 應收的金額；有優惠或折讓時註明原價與各折了多少。
  function showTotal() {
    const pricing = priceCart(cart, promoIn.promo, promoIn.markedIds, cut);
    total = pricing.total;
    cut = pricing.cut;   // 修改交易時品項變少，原本的折讓可能比總額多：最多減到 0
    $('#payTotal').textContent = money(total);
    const note = $('#payNote');
    clear(note);
    note.hidden = pricing.discount === 0;
    if (note.hidden) return;
    const promoOff = pricing.discount - pricing.cut;
    [
      '原價 ' + money(pricing.subtotal),
      promoOff > 0 ? pricing.promo.name + ' \u2212' + money(promoOff) : '',
      pricing.cut > 0 ? '折讓 \u2212' + money(pricing.cut) : ''
    ].filter(Boolean).forEach(function (text, i) {
      if (i > 0) note.appendChild(document.createTextNode(' '));
      note.appendChild(h('span', { text: text }));
    });
  }

  function showForm() {
    $('#payForm').hidden = false;
    $('#payDone').hidden = true;
  }

  // onDone(sale)：交易寫入後呼叫，讓收銀頁清空清單。
  // editing：修改交易才有，{ promoIn, payMethod, paid, cut, save }。付款方式、實收和折讓先帶原本的，
  // 按下去改呼叫 save({ payMethod, paid, cut })，存好就關掉，不顯示「結帳完成」。
  function open(currentCart, onDone, editing) {
    cart = currentCart;
    edit = editing || null;
    promoIn = edit ? edit.promoIn : ctx.promoInput();
    drawMethods(edit ? edit.payMethod : '');
    $('#payTitle').textContent = edit ? '修改交易' : '結帳';
    btnDone.textContent = edit ? '儲存修改' : '完成結帳';
    cut = edit ? edit.cut : 0;
    method = edit ? edit.payMethod : '現金';
    busy = false;
    finished = false;
    afterSale = onDone;
    pad.set(edit && method === '現金' ? edit.paid : 0, true);
    showTotal();
    showForm();
    update();
    openDialog(dlg);
  }

  async function complete() {
    // 連點或掃描槍的 Enter 重複觸發時，只處理第一次。
    if (busy || finished) return;
    const cash = method === '現金';
    if (cash && !calcChange(total, pad.get()).ok) return;
    busy = true;
    btnDone.disabled = true;
    let sale;
    try {
      sale = edit ? await edit.save({ payMethod: method, paid: cash ? pad.get() : null, cut: cut }) : await ctx.store.createSale({
        cart: cart,
        payMethod: method,
        paid: cash ? pad.get() : null,
        time: Date.now(),
        promo: promoIn.promo,
        markedIds: promoIn.markedIds,
        cut: cut,
        loc: ctx.currentLoc(),
        // 記下是哪一台結帳的：這台當下的名稱（申請連結時填的；沒有名稱就是空的，不會記）。
        deviceName: ctx.sync.access().name
      });
    } catch (e) {
      busy = false;
      update();
      beep('error');
      toast((edit ? '沒有存成：' : '結帳失敗：') + e.message, 'error');
      return;
    }
    busy = false;
    if (edit) {
      const done = afterSale;
      closeDialog(dlg);
      beep('ok');
      done(sale);
      return;
    }
    finished = true;
    $('#payDoneNo').textContent = sale.no;
    // 名稱是英文結尾的（LINE Pay、台灣Pay），和「收款」之間空一格比較好讀。
    $('#payDoneLabel').textContent = cash ? '找零' : sale.payMethod + (/[A-Za-z0-9]$/.test(sale.payMethod) ? ' 收款' : '收款');
    $('#payDoneChange').textContent = money(cash ? sale.change : sale.total);
    $('#payForm').hidden = true;
    $('#payDone').hidden = false;
    beep('ok');
    if (afterSale) afterSale(sale);
  }

  methodsBox.addEventListener('click', function (e) {
    const btn = e.target.closest('[data-method]');
    if (!btn || busy) return;
    method = btn.getAttribute('data-method');
    update();
  });

  $('#payQuick').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-quick]');
    if (!btn || busy) return;
    const q = btn.getAttribute('data-quick');
    pad.set(q === 'exact' ? total : Math.min(9999999, pad.get() + parseInt(q, 10)), true);
    update();
  });

  // 折讓：打要減多少，下面會寫折讓後收多少。打 0 就是不減。
  btnCut.addEventListener('click', async function () {
    if (busy || !cart) return;
    const most = total + cut;
    const n = await numberPad({
      title: '折讓（原本 ' + money(most) + '）', value: cut, prefix: '\u2212$',
      check: function (v) {
        return v > most ? { ok: false, text: '最多折讓 ' + money(most) } : { ok: true, text: '折讓後收 ' + money(most - v) };
      }
    });
    if (n === null || !cart) return;
    cut = n;
    showTotal();
    update();
  });

  btnDone.addEventListener('click', complete);
  $('#btnPayCancel').addEventListener('click', function () { if (!busy) closeDialog(dlg); });
  $('#btnPayNext').addEventListener('click', function () { closeDialog(dlg); });

  // 交易寫入途中不讓返回鍵或 Esc 關掉視窗。
  dlg.addEventListener('cancel', function (e) { if (busy) e.preventDefault(); });
  dlg.addEventListener('close', function () {
    cart = null;
    afterSale = null;
    edit = null;
    finished = false;
    showForm();
  });

  return {
    open: open,
    // 結帳完成畫面還開著：下一位客人的商品一刷就收起來。
    dismissIfFinished: function () {
      if (dlg.open && finished) { closeDialog(dlg); return true; }
      return false;
    }
  };
}
