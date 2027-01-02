// 結帳對話框：選付款方式、打應收（改價）和實收、算找零、寫入交易。

import { PAY_METHODS, calcChange } from './core.js';
import { priceCart } from './promo.js';
import { $, $all, h, clear, money, oldPrice, toast, beep, openDialog, closeDialog, createPad } from './ui.js';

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
  let typing = 'paid';     // 數字鍵現在打的是哪一格：'paid' 實收、'price' 應收（講好的價錢）
  let over = 0;            // 打的價錢比原本的應收還高：那個數字；沒有就是 0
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

  const pad = createPad($('#payPad'), { maxDigits: 7, onChange: typed });

  // 打 0（或按「清除」）是回到原本的金額：應收是原價，實收是剛好。
  function typed(n) {
    if (busy) return;
    if (typing === 'paid') given = n === 0 || n === total ? null : n;
    else {
      const most = total + cut;
      over = n > most ? n : 0;
      cut = n === 0 || over ? 0 : most - n;
      showTotal();
    }
    update();
  }

  // 換打另一格：接下來按的第一個數字會取代那一格現在的金額。
  function typeIn(field) {
    if (over) { over = 0; showTotal(); }   // 打太高的不算，回到原價
    typing = field;
    pad.set(field === 'price' ? total : cashPaid(), true);
  }

  // 客人可能會給的金額：湊到整百、整五百、整千，比應收多的才列。
  // 例如 350 是 400、500、1000；90 是 100、500、1000；1580 是 1600、2000。
  function likely() {
    return [100, 500, 1000].map(function (n) { return Math.ceil(total / n) * n; })
      .filter(function (n, i, all) { return n > total && n <= 9999999 && all.indexOf(n) === i; });
  }

  // 客人給多少的按鍵固定一排：剛好、常見的金額；現在選的那一顆是黃的。別的金額用數字鍵打。
  function drawQuick(cash) {
    const box = $('#payQuick');
    const key = function (value, text, on) {
      box.appendChild(h('button', { type: 'button', text: text, disabled: !cash, dataset: { quick: value }, 'aria-pressed': on ? 'true' : 'false' }));
    };
    clear(box);
    box.classList.toggle('long', total >= 10000);
    key('exact', '剛好', cashPaid() === total);
    likely().forEach(function (n) { key(String(n), money(n), cashPaid() === n); });
  }

  // 兩格並排只有半個畫面寬：十萬以上的金額字縮小，才放得下。
  function amount(el, n) {
    el.textContent = money(n);
    el.classList.toggle('long', n >= 100000);
  }

  function update() {
    const cash = method === '現金';
    const price = typing === 'price';
    const c = calcChange(total, cashPaid());
    $all('button', methodsBox).forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-method') === method ? 'true' : 'false');
    });
    // 不是收現金（轉帳、LINE Pay、台灣Pay）：實收、找零、快速鍵、數字鍵留著，只是變淡、不能按。
    // 收起來的話視窗會縮小，下面的「取消」「完成結帳」跟著往上跑，手指容易按錯。
    // 點了應收要改價的話，數字鍵照樣能按。
    $('#payCash').classList.toggle('off', !cash);
    btnPaid.classList.toggle('off', !cash);
    btnPaid.disabled = !cash;
    $('#payPad').classList.toggle('off', !cash && !price);
    $all('button', $('#payPad')).forEach(function (b) { b.disabled = !cash && !price; });
    btnPrice.setAttribute('aria-pressed', price ? 'true' : 'false');
    btnPaid.setAttribute('aria-pressed', cash && !price ? 'true' : 'false');
    drawQuick(cash);
    // 這時實收就是應收的金額、沒有找零（現金選過的金額留著，切回現金還在）。
    amount($('#payPaid'), cash ? cashPaid() : total);
    const short = cash && !c.ok;
    $('#payChangeLabel').textContent = short ? '還差' : '找零';
    $('#payChange').textContent = money(short ? c.short : cash ? c.change : 0);
    $('#payChange').classList.toggle('short', short);
    btnDone.disabled = busy || short || over > 0;
    btnPrice.disabled = busy;
  }

  // 應收的金額；有優惠或折讓時劃掉原價，下面寫原價多少、各折了多少。
  function showTotal() {
    const pricing = priceCart(cart, promoIn.promo, promoIn.markedIds, cut);
    total = pricing.total;
    cut = pricing.cut;   // 修改交易時品項變少，原本的折讓可能比總額多：最多減到 0
    amount($('#payTotal'), over || total);
    $('#payTotal').classList.toggle('bad', over > 0);
    const was = $('#payWas');
    const old = over ? null : oldPrice(pricing.subtotal, total);
    clear(was);
    if (old) was.appendChild(old);
    was.classList.toggle('long', pricing.subtotal >= 100000);
    const promoOff = pricing.discount - pricing.cut;
    const say = over ? ['不能比原本的 ' + money(total) + ' 高'] : [
      old ? '原價 ' + money(pricing.subtotal) : '',
      promoOff > 0 ? pricing.promo.name + ' \u2212' + money(promoOff) : '',
      pricing.cut > 0 ? '折讓 \u2212' + money(pricing.cut) : ''
    ].filter(Boolean);
    const note = $('#payNote');
    clear(note);
    note.hidden = say.length === 0;
    note.classList.toggle('bad', over > 0);
    say.forEach(function (text, i) {
      if (i > 0) note.appendChild(document.createTextNode(' '));
      note.appendChild(h('span', { text: text }));
    });
  }

  // 改價以後，兩格下面那行字會變長（原價、優惠、折讓），窄手機可能變成兩行。
  // 一打開就照最長的樣子留好高度，數字鍵才不會在打到一半時往下跑。
  function reserveNote() {
    const box = $('#payNote').parentNode;
    const now = cut;
    box.style.minHeight = '';
    cut = total + cut;
    showTotal();
    box.style.minHeight = box.offsetHeight + 'px';
    cut = now;
    showTotal();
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
    over = 0;
    btnDone.textContent = edit ? '儲存修改' : '完成結帳';
    showTotal();
    given = edit && method === '現金' && edit.paid !== total ? edit.paid : null;
    typeIn('paid');
    showForm();
    update();
    openDialog(dlg);
    reserveNote();
  }

  async function complete() {
    // 連點或掃描槍的 Enter 重複觸發時，只處理第一次。
    if (busy || finished) return;
    const cash = method === '現金';
    const paid = cashPaid();
    if (over || (cash && !calcChange(total, paid).ok)) return;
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
    typeIn('paid');
    update();
  });

  $('#payQuick').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-quick]');
    if (!btn || busy) return;
    const q = btn.getAttribute('data-quick');
    given = q === 'exact' ? null : parseInt(q, 10);
    typeIn('paid');
    update();
  });

  function pick(field) {
    if (busy) return;
    typeIn(field);
    update();
  }
  btnPrice.addEventListener('click', function () { pick('price'); });
  btnPaid.addEventListener('click', function () { pick('paid'); });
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
