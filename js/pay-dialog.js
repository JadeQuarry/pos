// 結帳對話框：選付款方式、點實收的金額、算找零、寫入交易。

import { PAY_METHODS, calcChange } from './core.js';
import { priceCart } from './promo.js';
import { $, $all, h, clear, money, toast, beep, openDialog, closeDialog, numberPad } from './ui.js';

export function initPayDialog(ctx) {
  const dlg = $('#dlgPay');
  const btnDone = $('#btnPayDone');
  const btnPrice = $('#btnPayPrice');
  const btnPaid = $('#btnPayPaid');
  const methodsBox = $('#payMethods');

  let cart = null;
  let promoIn = { promo: null, markedIds: {} };   // 開啟結帳視窗當下的優惠，畫面與寫入都用這一份
  let total = 0;
  let cut = 0;             // 零售被殺價，另外減多少（原本的應收 − 講好的價錢）
  let given = null;        // 客人給的現金；null 是剛好（應收改了跟著改）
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

  const cashPaid = function () { return given === null ? total : given; };

  // 客人可能會給的金額：湊到整百、整五百、整千，比應收多的才列，最多兩個。
  // 例如 350 是 500、1000；880 是 900、1000；1580 是 1600、2000。
  function likely() {
    return [100, 500, 1000].map(function (n) { return Math.ceil(total / n) * n; })
      .filter(function (n, i, all) { return n > total && all.indexOf(n) === i; }).slice(-2);
  }

  // 客人給多少的按鍵固定兩排：剛好、常見的金額、其他金額；現在選的那一顆是黃的。
  function drawQuick(cash) {
    const box = $('#payQuick');
    const near = likely();
    const paid = cashPaid();
    const known = paid === total || near.indexOf(paid) >= 0;
    const key = function (value, text, on, wide) {
      box.appendChild(h('button', { type: 'button', class: wide ? 'wide' : '', text: text, disabled: !cash, dataset: { quick: value }, 'aria-pressed': on ? 'true' : 'false' }));
    };
    clear(box);
    key('exact', '剛好 ' + money(total), paid === total, near.length < 2);
    near.forEach(function (n) { key(String(n), money(n), paid === n, false); });
    key('other', '其他金額', !known, near.length === 0);
  }

  // 兩格並排只有半個畫面寬：十萬以上的金額字縮小，才放得下。
  function amount(el, n) {
    el.textContent = money(n);
    el.classList.toggle('long', n >= 100000);
  }

  function update() {
    const cash = method === '現金';
    const c = calcChange(total, cashPaid());
    $all('button', methodsBox).forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-method') === method ? 'true' : 'false');
    });
    // 不是收現金（轉帳、LINE Pay、台灣Pay）：實收、找零、客人給多少留著，只是變淡、不能按。
    // 收起來的話視窗會縮小，下面的「取消」「完成結帳」跟著往上跑，手指容易按錯。
    $('#payCash').classList.toggle('off', !cash);
    btnPaid.classList.toggle('off', !cash);
    btnPaid.disabled = !cash;
    drawQuick(cash);
    // 這時實收就是應收的金額、沒有找零（現金選過的金額留著，切回現金還在）。
    amount($('#payPaid'), cash ? cashPaid() : total);
    const change = $('#payChange');
    const short = cash && !c.ok;
    change.textContent = short ? '還差 ' + money(c.short) : money(cash ? c.change : 0);
    change.parentNode.classList.toggle('short', short);
    btnDone.disabled = busy || short;
    btnPrice.disabled = busy;
  }

  // 應收的金額；有優惠或折讓時註明原價與各折了多少。
  function showTotal() {
    const pricing = priceCart(cart, promoIn.promo, promoIn.markedIds, cut);
    total = pricing.total;
    cut = pricing.cut;   // 修改交易時品項變少，原本的折讓可能比總額多：最多減到 0
    amount($('#payTotal'), total);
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
    cut = edit ? edit.cut : 0;
    method = edit ? edit.payMethod : '現金';
    busy = false;
    finished = false;
    afterSale = onDone;
    given = edit && method === '現金' ? edit.paid : null;
    btnDone.textContent = edit ? '儲存修改' : '完成結帳';
    showTotal();
    showForm();
    update();
    openDialog(dlg);
  }

  async function complete() {
    // 連點或掃描槍的 Enter 重複觸發時，只處理第一次。
    if (busy || finished) return;
    const cash = method === '現金';
    const paid = cashPaid();
    if (cash && !calcChange(total, paid).ok) return;
    busy = true;
    btnDone.disabled = true;
    let sale;
    try {
      sale = edit ? await edit.save({ payMethod: method, paid: cash ? paid : null, cut: cut }) : await ctx.store.createSale({
        cart: cart,
        payMethod: method,
        paid: cash ? paid : null,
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
    if (q === 'other') { askPaid(); return; }
    given = q === 'exact' ? null : parseInt(q, 10);
    update();
  });

  // 自己打客人給的金額。打 0（或清除）是剛好。
  async function askPaid() {
    if (busy) return;
    const n = await numberPad({
      title: '實收：客人給多少？', prefix: '$', value: cashPaid(),
      hint: function (v) {
        if (v === 0) return { text: '按「確定」就是剛好 ' + money(total) };
        return v < total ? { text: '還差 ' + money(total - v), bad: true } : { text: '找零 ' + money(v - total) };
      }
    });
    if (n === null || !cart) return;
    given = n === 0 || n === total ? null : n;
    update();
  }

  // 改價：打講好的價錢，差多少就是折讓。打 0（或清除）是回到原價，不是算 $0。
  async function askPrice() {
    if (busy) return;
    const most = total + cut;
    const was = (priceCart(cart, promoIn.promo, promoIn.markedIds, 0).discount > 0 ? '優惠後 ' : '原價 ') + money(most);
    const n = await numberPad({
      title: '改價：算客人多少？', prefix: '$', value: total,
      hint: function (v) {
        if (v === 0) return { text: '按「確定」就是' + was };
        return v > most ? { text: '不能比' + was + ' 高', bad: true } : { text: was + (v < most ? '，折讓 ' + money(most - v) : '') };
      }
    });
    if (n === null || !cart) return;
    cut = n === 0 ? 0 : most - n;
    showTotal();
    update();
  }

  btnPrice.addEventListener('click', askPrice);
  btnPaid.addEventListener('click', askPaid);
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
