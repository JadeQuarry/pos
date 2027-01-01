// 批發的收款視窗：退了什麼、收了多少，一起填（算法在 core.js 的「批發的收款與退貨」）。
// 退貨用刷的（刷一下退 1 個），也可以搜尋、按加減、點數字直接打。品項再多，金額都固定在視窗下面。

import { wholesaleBill, isSettled, searchProducts } from './core.js';
import { $, h, clear, money, toast, beep, openDialog, closeDialog, confirmBox, numberPad } from './ui.js';

const LONG = 6;   // 品項到這個數量才給搜尋框，視窗也撐到最高（搜尋時視窗才不會忽大忽小）

export function initSettleDialog(ctx) {
  const dlg = $('#dlgSettle');
  const list = $('#settleItems');
  const search = $('#settleSearch');

  let sale = null;
  let was = null;          // 打開時的帳
  let back = [];           // 每個品項一共退幾個
  let beforeAll = null;    // 按「全部退」之前填的
  let typed = null;        // 自己填的這次收多少；null 是照應收帶
  let agreed = 0;          // 說過不收的差額有多少；差額變得比它大就要重新勾
  let saved = null;
  let busy = false;

  function figures() {
    let backTotal = 0;
    let backQty = 0;
    back.forEach(function (q, n) { backQty += q; backTotal += sale.items[n].price * q; });
    const due = sale.total - backTotal;
    const rest = due - was.paid;      // 還要收多少；負的是之前收多了，要退還
    const now = rest < 0 || typed === null || typed > rest ? rest : typed;
    const gap = rest - now;
    return { backTotal: backTotal, backQty: backQty, due: due, rest: rest, now: now, gap: gap, waive: gap > 0 && gap <= agreed };
  }

  function isFull() {
    return back.every(function (q, n) { return q === sale.items[n].qty; });
  }

  function drawSums() {
    const f = figures();
    $('#settleShipped').textContent = money(sale.total);
    $('#settleBackQty').textContent = f.backQty > 0 ? f.backQty + ' 件' : '';
    $('#settleBack').textContent = (f.backTotal > 0 ? '\u2212' : '') + money(f.backTotal);
    $('#settleDue').textContent = money(f.due);
    $('#settleNowLabel').textContent = f.rest < 0 ? '退還對方' : (was.paid > 0 ? '這次收' : '實收');
    $('#settleNow').textContent = money(Math.abs(f.now));
    $('#settleNow').setAttribute('aria-label', $('#settleNowLabel').textContent + ' ' + money(Math.abs(f.now)) + (f.rest > 0 ? '，點一下修改' : ''));
    $('#settleNow').disabled = f.rest <= 0;
    $('#btnSettleFull').hidden = f.rest <= 0;
    $('#btnSettleFull').textContent = f.gap === 0 ? '還沒收' : '收齊';
    $('#settleWaiveRow').hidden = f.gap === 0;
    $('#settleWaive').checked = f.waive;
    $('#settleWaiveText').textContent = '差額 ' + money(f.gap) + ' 不收了';
    $('#settleOutcome').textContent = f.gap > 0 && !f.waive ? '按確定先記未收，還差 ' + money(f.gap)
      : '按確定就是已結帳' + (f.waive ? '，少收 ' + money(f.gap) : '');
    $('#btnSettleAll').textContent = isFull() ? '取消全部退' : '全部退';
  }

  // 一個品項的退貨數量變了：只改那一行，不重排，手指底下的按鍵才不會跑掉。
  function drawQty(li, n) {
    const qty = $('.line-qty', li);
    qty.textContent = String(back[n]);
    qty.setAttribute('aria-label', '退 ' + back[n] + ' 個，點一下修改');
    $('.line-minus', li).disabled = back[n] === 0;
    $('.line-plus', li).disabled = back[n] === sale.items[n].qty;
    li.classList.toggle('on', back[n] > 0);
  }

  // just：剛刷到的品項，排第一個；其次是有退的，再來照出貨的順序。
  function draw(just) {
    const rank = function (n) { return n === just ? 0 : (back[n] > 0 ? 1 : 2); };
    const shown = searchProducts(sale.items, search.value).map(function (it) { return sale.items.indexOf(it); })
      .sort(function (a, b) { return rank(a) - rank(b) || a - b; });
    clear(list);
    shown.forEach(function (n) {
      const it = sale.items[n];
      const li = h('li', { class: 'settle-row' + (n === just ? ' flash' : ''), dataset: { n: n } }, [
        h('span', { class: 'item-text' }, [
          h('span', { class: 'item-name', text: it.name }),
          h('span', { class: 'item-calc num', text: money(it.price) + ' × ' + it.qty })
        ]),
        h('span', { class: 'settle-tag', text: '退' }),
        h('span', { class: 'stepper' }, [
          h('button', { type: 'button', class: 'line-minus', 'aria-label': '少退一個', text: '−' }),
          h('button', { type: 'button', class: 'line-qty num' }),
          h('button', { type: 'button', class: 'line-plus', 'aria-label': '多退一個', text: '+' })
        ])
      ]);
      drawQty(li, n);
      list.appendChild(li);
    });
    $('#settleEmpty').hidden = shown.length > 0;
    list.scrollTop = 0;
    drawSums();
  }

  // id：哪一筆（打開時讀最新的，別台可能剛改過）。onSaved(改好的交易)：存好之後呼叫（可省略）。
  async function open(id, onSaved) {
    sale = await ctx.store.getSale(id);
    saved = onSaved || null;
    was = wholesaleBill(sale);
    back = was.back.slice();
    beforeAll = null;
    agreed = was.waived;
    typed = was.waived > 0 ? 0 : null;
    const settled = isSettled(sale);
    $('#settleCompany').textContent = sale.wholesale.vendorName;
    $('#settleShip').textContent = '出貨 ' + sale.wholesale.shipDay;
    $('#settleBefore').hidden = was.paid === 0 && !(settled && was.due > 0);
    $('#settleBeforeText').textContent = (settled ? '已結帳，收了 ' : '之前收了 ') + money(was.paid);
    $('#btnSettleReset').textContent = settled ? '改回未收' : '歸零';
    dlg.classList.toggle('long', sale.items.length >= LONG);
    search.value = '';
    draw();
    openDialog(dlg);
  }

  async function save(input) {
    if (busy) return;
    busy = true;
    try {
      const next = await ctx.store.settleSale(sale.id, Object.assign({ from: sale.settle.at }, input), Date.now());
      const bill = wholesaleBill(next);
      closeDialog(dlg);
      if (next.settle.at !== sale.settle.at) {
        toast(sale.wholesale.vendorName + (isSettled(next) ? ' 已結帳，實收 ' + money(bill.paid) : ' 未收，還差 ' + money(bill.left)));
      }
      if (saved) saved(next);
      await ctx.afterSale();
    } catch (e) {
      toast('沒有存成：' + e.message, 'error');
    } finally {
      busy = false;
    }
  }

  // 刷到條碼：這張單裡的那一項退 1 個。商品後來換過條碼的，用商品編號也對得到。
  function scan(code) {
    const known = ctx.findByBarcode(code);
    const hits = sale.items.filter(function (it) { return it.barcode === code || (known && it.productId === known.id); })
      .map(function (it) { return sale.items.indexOf(it); });
    const n = hits.filter(function (i) { return back[i] < sale.items[i].qty; })[0];
    search.value = '';
    if (n !== undefined) {
      back[n] += 1;
      beep('ok');
      draw(n);
      return;
    }
    beep('error');
    draw(hits[0]);
    if (hits.length > 0) {
      const it = sale.items[hits[0]];
      toast('「' + it.name + '」出貨 ' + it.qty + ' 個，已經全部退了', 'error');
    } else {
      toast('這張出貨單沒有' + (known ? '「' + known.name + '」' : '條碼 ' + code), 'error');
    }
  }

  search.addEventListener('input', function () { draw(); });

  list.addEventListener('click', async function (e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const li = btn.closest('li');
    const n = Number(li.getAttribute('data-n'));
    const it = sale.items[n];
    if (btn.classList.contains('line-qty')) {
      const q = await numberPad({ title: it.name + ' 退幾個', value: back[n] });
      if (q === null) return;
      if (q > it.qty) {
        toast('「' + it.name + '」出貨 ' + it.qty + ' 個，退貨請填 0 到 ' + it.qty, 'error');
        return;
      }
      back[n] = q;
    } else {
      back[n] += btn.classList.contains('line-plus') ? 1 : -1;
    }
    drawQty(li, n);
    drawSums();
  });

  $('#btnSettleAll').addEventListener('click', function () {
    if (isFull()) {
      back = beforeAll || back.map(function () { return 0; });
    } else {
      beforeAll = back;
      back = sale.items.map(function (it) { return it.qty; });
    }
    draw();
  });

  $('#settleNow').addEventListener('click', async function () {
    const f = figures();
    const n = await numberPad({ title: $('#settleNowLabel').textContent, value: f.now, prefix: '$' });
    if (n === null) return;
    if (n > f.rest) {
      toast('最多收 ' + money(f.rest), 'error');
      return;
    }
    typed = n === f.rest ? null : n;
    drawSums();
  });

  $('#btnSettleFull').addEventListener('click', function () {
    typed = figures().gap === 0 ? 0 : null;
    drawSums();
  });

  $('#settleWaive').addEventListener('change', function () {
    agreed = $('#settleWaive').checked ? figures().gap : 0;
    drawSums();
  });

  $('#btnSettleReset').addEventListener('click', async function () {
    const yes = await confirmBox({
      title: isSettled(sale) ? '改回未收？' : '收款歸零？',
      message: '收款會全部拿掉，變成還差 ' + money(was.due) + '。已經登記的退貨不變。',
      okText: $('#btnSettleReset').textContent
    });
    if (yes) await save({ back: was.back, paid: 0, waive: false });
  });

  $('#btnSettleCancel').addEventListener('click', function () { closeDialog(dlg); });
  $('#btnSettleOk').addEventListener('click', function () {
    const f = figures();
    save({ back: back, paid: was.paid + f.now, waive: f.waive });
  });

  return { open: open, scan: scan };
}
