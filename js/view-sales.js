// 紀錄頁：選日期、看當日營業額與每筆交易、作廢；批發出貨的收款狀態（收款、退貨的視窗在 settle-dialog.js）。

import { ALL_PAY_METHODS, isWholesale, isSettled, findWholesale, wholesaleBill, saleNet, dayKey, shiftDay, timeText, dateTimeText, cleanLoc, distanceMeters, cleanDeviceName } from './core.js';
import { dailySummary } from './csv.js';
import { lineTag } from './promo.js';
import { $, $all, h, clear, money, toast, openDialog, closeDialog, confirmBox } from './ui.js';

function today() {
  return dayKey(Date.now());
}

// 清單上的一行摘要：「帆布提袋 等 3 項」或「帆布提袋 × 2」。
// 品項的位置和整筆交易的位置差超過這個距離，才在明細裡另外標出來。
const FAR_METERS = 30;

// 位置的座標文字，點了用 Google 地圖開啟（要有網路；點了才會把座標送給地圖）。
function mapLink(loc) {
  return h('a', {
    href: 'https://www.google.com/maps/search/?api=1&query=' + loc.lat + ',' + loc.lng,
    target: '_blank',
    rel: 'noopener noreferrer',
    text: loc.lat + ', ' + loc.lng
  });
}

// 1.0.0 的交易沒有折扣欄位，當成 0。
function discountOf(record) {
  return Number.isInteger(record.discount) && record.discount > 0 ? record.discount : 0;
}

function promoNameOf(sale) {
  return sale.promo && typeof sale.promo.name === 'string' ? sale.promo.name : '優惠';
}

// 批發的收款狀態：未收，或已結帳。作廢的、零售的不標。
function settleMark(sale) {
  if (!isWholesale(sale) || sale.voided) return null;
  return isSettled(sale) ? h('span', { class: 'row-settled', text: '已結帳' }) : h('span', { class: 'row-owed', text: '未收' });
}

function describe(sale) {
  const first = sale.items[0];
  if (sale.items.length > 1) return first.name + ' 等 ' + sale.items.length + ' 項';
  return first.qty > 1 ? first.name + ' × ' + first.qty : first.name;
}

export function initSales(ctx) {
  const dayInput = $('#salesDay');
  const dlgSale = $('#dlgSale');

  let day = today();
  let followToday = true;   // 沒有特別選日期時，跨日後自動跟著換到新的一天
  let sales = [];
  let viewing = null;
  let ticket = 0;

  async function render() {
    const mine = ++ticket;
    const list = await ctx.store.getSalesByDay(day);
    if (mine !== ticket) return;   // 期間又換了日期，丟掉舊結果
    sales = list;

    dayInput.value = day;
    $('#btnDayNext').disabled = day >= today();

    const s = dailySummary(sales)[0] || { count: 0, qty: 0, total: 0, byMethod: {}, voidCount: 0, discount: 0 };
    $('#sumTotal').textContent = money(s.total);
    $('#sumCount').textContent = s.count + ' 筆';
    $('#sumQty').textContent = s.qty + ' 件';
    $('#sumDiscount').textContent = money(s.discount);
    $('#sumVoid').textContent = s.voidCount + ' 筆';
    const methods = $('#sumMethods');
    clear(methods);
    // 現在的付款方式在前，批發、以前的（舊交易才有）排在後面；有金額的才列。
    ALL_PAY_METHODS.forEach(function (m) {
      if (s.byMethod[m] > 0) {
        methods.appendChild(h('li', null, [h('span', { text: m }), ' ', h('b', { class: 'num', text: money(s.byMethod[m]) })]));
      }
    });

    const box = $('#salesList');
    clear(box);
    sales.slice().reverse().forEach(function (sale) {
      const meta = [
        h('span', { class: 'row-code num', text: sale.no }),
        h('span', { class: 'row-cat', text: sale.payMethod })
      ];
      if (isWholesale(sale)) meta.push(h('span', { class: 'row-device', text: sale.wholesale.vendorName }), settleMark(sale));
      if (discountOf(sale) > 0) meta.push(h('span', { class: 'row-promo', text: promoNameOf(sale) }));
      if (sale.voided) meta.push(h('span', { class: 'row-void', text: '作廢' }));
      // 哪一台結帳的（1.4.4 起直接寫在清單上）；沒有記名稱的舊交易不寫。
      const device = cleanDeviceName(sale.deviceName);
      if (device !== '') meta.push(h('span', { class: 'row-device', text: device }));
      box.appendChild(h('li', { class: 'row' + (sale.voided ? ' voided' : ''), dataset: { id: sale.id } }, [
        h('button', { type: 'button', class: 'row-main' }, [
          h('span', { class: 'row-text' }, [
            h('span', { class: 'row-name', text: timeText(sale.time).slice(0, 5) + ' ' + describe(sale) }),
            h('span', { class: 'row-meta' }, meta)
          ]),
          h('span', { class: 'row-figures' }, [h('span', { class: 'row-price num', text: money(saleNet(sale).total) })])
        ])
      ]));
    });
    $('#salesEmpty').hidden = sales.length > 0;
  }

  // ---------- 公司（批發） ----------

  const MAX_ROWS = 200;
  const wsSearch = $('#wsSearch');
  let pane = 'day';        // 'day' 每日交易、'wholesale' 公司
  let filter = 'all';
  let wsSales = [];
  let wsTicket = 0;

  function drawWholesale() {
    const found = findWholesale(wsSales, wsSearch.value, filter);
    $('#wsOwed').textContent = money(found.owed);
    $('#wsOwedCount').textContent = found.count + ' 筆';
    const box = $('#wsList');
    clear(box);
    found.list.slice(0, MAX_ROWS).forEach(function (sale) {
      const meta = [h('span', { class: 'row-ship', text: '出貨 ' + sale.wholesale.shipDay }), settleMark(sale)];
      if (sale.voided) meta.push(h('span', { class: 'row-void', text: '作廢' }));
      else if (isSettled(sale)) meta.push(h('span', { class: 'row-device', text: dateTimeText(sale.settle.paidAt).slice(0, 16) }));
      const bill = wholesaleBill(sale);
      const small = function (label, n, bad) { return n > 0 ? h('span', { class: 'row-stock' + (bad ? ' out' : ''), text: label + ' ' + money(n) }) : null; };
      const tick = h('input', { type: 'checkbox', class: 'ws-paid', 'aria-label': '已收款：' + sale.wholesale.vendorName + ' ' + sale.no });
      tick.checked = isSettled(sale);
      box.appendChild(h('li', { class: 'row' + (sale.voided ? ' voided' : ''), dataset: { id: sale.id } }, [
        h('button', { type: 'button', class: 'row-main' }, [
          h('span', { class: 'row-text' }, [
            h('span', { class: 'row-name', text: sale.wholesale.vendorName }),
            h('span', { class: 'row-items', text: describe(sale) }),
            h('span', { class: 'row-meta' }, meta)
          ]),
          h('span', { class: 'row-figures' }, [
            h('span', { class: 'row-price num', text: money(saleNet(sale).total) }),
            small('退貨', bill.backTotal),
            bill.paid > 0 && !sale.voided ? small('還差', bill.left, true) : null,
            small('少收', bill.waived)
          ])
        ]),
        sale.voided ? null : h('label', { class: 'row-paid' }, [tick, h('span', { text: '已收款' })])
      ]));
    });
    if (found.list.length > MAX_ROWS) {
      box.appendChild(h('li', { class: 'rows-more', text: '還有 ' + (found.list.length - MAX_ROWS) + ' 筆沒列出，請用搜尋縮小範圍。' }));
    }
    const empty = $('#wsEmpty');
    empty.hidden = found.list.length > 0;
    empty.textContent = wsSales.length === 0 ? '還沒有批發出貨。到「更多」把收銀模式切到「批發」，出貨之後會列在這裡。' : '沒有符合的紀錄。';
  }

  async function renderWholesale() {
    const mine = ++wsTicket;
    const all = await ctx.store.getAllSales();
    if (mine !== wsTicket) return;
    wsSales = all.filter(isWholesale);
    drawWholesale();
  }

  function renderPane() {
    $all('#salesMode button').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-mode') === pane ? 'true' : 'false'); });
    $('#salesDayPane').hidden = pane !== 'day';
    $('#salesWsPane').hidden = pane !== 'wholesale';
    return pane === 'day' ? render() : renderWholesale();
  }

  $('#salesMode').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    pane = btn.getAttribute('data-mode');
    renderPane();
  });
  wsSearch.addEventListener('input', drawWholesale);
  $('#wsFilter').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    filter = btn.getAttribute('data-filter');
    $all('button', $('#wsFilter')).forEach(function (b) { b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'); });
    drawWholesale();
  });
  $('#wsList').addEventListener('click', function (e) {
    const rowEl = e.target.closest('.row');
    const sale = rowEl && wsSales.filter(function (s) { return s.id === rowEl.getAttribute('data-id'); })[0];
    if (!sale) return;
    if (e.target.closest('.row-main')) { showDetail(sale); return; }
    // 勾「已收款」：先打開收款視窗填退貨和實收，按了確定，清單重畫時才會真的打勾。點在字上時瀏覽器會再點一次勾選框，只算那一次。
    if (!e.target.classList.contains('ws-paid')) return;
    e.preventDefault();
    ctx.settle.open(sale.id);
  });
  $('#btnSaleSettle').addEventListener('click', function () {
    ctx.settle.open(viewing.id, function (next) { if (viewing && viewing.id === next.id) showDetail(next); });
  });

  // 明細最上面：批發的公司、金額、收了沒有；最下面：每一次收款、退貨的經過。
  function showWholesale(sale, bill) {
    $('#saleWs').hidden = !bill;
    $('#saleTotalRow').hidden = !!bill;
    $('#salePay').hidden = !!bill;
    const log = $('#saleLog');
    clear(log);
    log.hidden = !bill || sale.settle.log.length === 0;
    if (!bill) return;
    $('#saleWho').textContent = sale.wholesale.vendorName;
    $('#saleShip').textContent = '出貨日 ' + sale.wholesale.shipDay;
    $('#saleShipped').textContent = money(sale.total);
    $('#saleBack').textContent = (bill.backTotal > 0 ? '\u2212' : '') + money(bill.backTotal);
    $('#saleDue').textContent = money(bill.due);
    $('#saleGot').textContent = money(bill.paid);
    const state = $('#saleState');
    state.hidden = sale.voided;
    state.classList.toggle('owed', !isSettled(sale));
    state.textContent = isSettled(sale) ? '已結帳 ' + dateTimeText(sale.settle.paidAt).slice(0, 16) + (bill.waived > 0 ? '，少收 ' + money(bill.waived) : '')
      : '未收，還差 ' + money(bill.left);
    $('#btnSaleSettle').hidden = sale.voided;
    $('#btnSaleSettle').classList.toggle('primary', !isSettled(sale));
    sale.settle.log.forEach(function (one) {
      const qty = one.back.reduce(function (sum, b) { return sum + b.q; }, 0);
      const total = one.back.reduce(function (sum, b) { return sum + b.q * sale.items[b.n].price; }, 0);
      const parts = [];
      if (one.back.length > 0) parts.push((total < 0 ? '退貨改少 ' : '退貨 ') + Math.abs(qty) + ' 件 ' + money(Math.abs(total)));
      if (one.paid !== 0) parts.push((one.paid < 0 ? '退還 ' : '收 ') + money(Math.abs(one.paid)));
      log.appendChild(h('li', null, [h('span', { class: 'num', text: dateTimeText(one.at).slice(0, 16) }), ' ' + parts.join('，')]));
    });
  }

  function setDay(value, follow) {
    day = value;
    followToday = follow;
    render();
  }

  $('#btnDayPrev').addEventListener('click', function () { setDay(shiftDay(day, -1), false); });
  $('#btnDayNext').addEventListener('click', function () {
    const next = shiftDay(day, 1);
    setDay(next, next === today());
  });
  $('#btnDayToday').addEventListener('click', function () { setDay(today(), true); });
  dayInput.addEventListener('change', function () {
    if (/^\d{4}-\d{2}-\d{2}$/.test(dayInput.value)) setDay(dayInput.value, dayInput.value === today());
    else dayInput.value = day;
  });

  // ---------- 明細與作廢 ----------

  function showDetail(sale) {
    viewing = sale;
    const bill = isWholesale(sale) ? wholesaleBill(sale) : null;
    $('#saleVoided').hidden = !sale.voided;
    $('#saleNo').textContent = sale.no;
    $('#saleTime').textContent = dateTimeText(sale.time);
    const items = $('#saleItems');
    clear(items);
    const promoType = sale.promo && typeof sale.promo.type === 'string' ? sale.promo.type : '';
    const saleLoc = cleanLoc(sale.loc);
    sale.items.forEach(function (it, n) {
      const back = bill ? bill.back[n] : 0;
      const itemLoc = cleanLoc(it.loc);
      const moved = itemLoc && saleLoc && distanceMeters(itemLoc, saleLoc) > FAR_METERS;
      // 被送或被折的品項標出來（滿額折、打折這類整筆折扣不標在品項上）。
      const tag = lineTag(promoType, { discount: discountOf(it), gift: Number.isInteger(it.gift) ? it.gift : 0 });
      items.appendChild(h('li', null, [
        h('span', { class: 'item-text' }, [
          h('span', { class: 'item-name', text: it.name }),
          h('span', { class: 'item-calc num' }, [
            money(it.price) + ' × ' + it.qty,
            tag ? h('span', { class: 'item-tag', text: tag }) : null,
            back > 0 ? h('span', { class: 'item-tag', text: '退 ' + back }) : null
          ]),
          moved ? h('span', { class: 'item-loc' }, ['加入時的位置 ', mapLink(itemLoc)]) : null
        ]),
        h('span', { class: 'item-subtotal num', text: money(it.subtotal - it.price * back) })
      ]));
    });
    const off = discountOf(sale);
    $('#saleBreakdown').hidden = off === 0;
    $('#saleSubtotal').textContent = money(sale.total + off);
    $('#salePromoName').textContent = promoNameOf(sale);
    $('#saleDiscount').textContent = '\u2212' + money(off);
    $('#saleTotal').textContent = money(sale.total);
    const pay = $('#salePay');
    clear(pay);
    // 各段之間放一個空白，螢幕閱讀器與複製貼上時才不會黏在一起。
    pay.appendChild(h('span', { text: sale.payMethod }));
    if (sale.payMethod === '現金') {
      pay.appendChild(document.createTextNode(' '));
      pay.appendChild(h('span', { text: '實收 ' + money(sale.paid) }));
      pay.appendChild(document.createTextNode(' '));
      pay.appendChild(h('span', { text: '找零 ' + money(sale.change) }));
    }
    showWholesale(sale, bill);
    // 是哪一台結帳的（那台有名稱時才有記；舊交易、沒連結時結的帳沒有這一行）。
    const device = cleanDeviceName(sale.deviceName);
    $('#saleDevice').hidden = device === '';
    $('#saleDevice').textContent = device === '' ? '' : '結帳裝置 ' + device;
    const locBox = $('#saleLoc');
    clear(locBox);
    locBox.hidden = !saleLoc;
    if (saleLoc) {
      locBox.appendChild(document.createTextNode('位置 '));
      const link = mapLink(saleLoc);
      link.id = 'saleLocLink';
      locBox.appendChild(link);
      if (saleLoc.acc !== null) locBox.appendChild(document.createTextNode('（誤差約 ' + saleLoc.acc + ' 公尺）'));
    }
    const note = $('#saleVoidNote');
    note.textContent = sale.voided ? '已於 ' + dateTimeText(sale.voidedAt) + ' 作廢' : '';
    note.hidden = !sale.voided;
    $('#btnSaleVoid').hidden = sale.voided;
    openDialog(dlgSale);
  }

  $('#salesList').addEventListener('click', function (e) {
    const rowEl = e.target.closest('.row');
    if (!rowEl) return;
    const id = rowEl.getAttribute('data-id');
    const sale = sales.filter(function (s) { return s.id === id; })[0];
    if (sale) showDetail(sale);
  });

  $('#btnSaleClose').addEventListener('click', function () { closeDialog(dlgSale); });

  $('#btnSaleVoid').addEventListener('click', async function () {
    const sale = viewing;
    if (!sale || sale.voided) return;
    const yes = await confirmBox({
      title: '作廢 ' + sale.no + '？',
      message: '營業額會扣掉這筆 ' + money(saleNet(sale).total) + '，有管庫存的商品會把數量加回去。\n作廢之後不能復原。',
      okText: '作廢',
      danger: true
    });
    if (!yes) return;
    try {
      await ctx.store.voidSale(sale.id, Date.now());
    } catch (e) {
      toast('作廢失敗：' + e.message, 'error');
      return;
    }
    closeDialog(dlgSale);
    toast('已作廢 ' + sale.no);
    await ctx.afterSale();
  });

  dlgSale.addEventListener('close', function () { viewing = null; });

  ctx.on('sales', function () {
    if (ctx.state.tab === 'sales') renderPane();
  });

  return {
    show: function () {
      if (followToday) day = today();
      renderPane();
    }
  };
}
