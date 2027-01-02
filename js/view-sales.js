// 紀錄頁，跟著最上面的模式走。零售：選日期、看當日的營業額與每筆交易、作廢；批發：各公司的出貨與退貨，以及待請款、請款中還是已結清。

import { ALL_PAY_METHODS, isWholesale, isReturn, isSettled, stagesOf, stageOf, stageName, findWholesale, shipRange, monthStart, wholesaleBill, saleNet, soldAt, editBlock, editsOf, isDay, shipDayLog, dayKey, shiftDay, timeText, dateTimeText, cleanLoc, distanceMeters, cleanDeviceName, cutOf } from './core.js';
import { dailySummary, periodSummary } from './csv.js';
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

// 折讓多少。只有折讓、沒有優惠的交易，折扣就全部是折讓：雲端給收銀的那一份沒有 cut，也認得出來。
function saleCut(sale) {
  return sale.promo ? cutOf(sale) : discountOf(sale);
}

function listNos(list) {
  return list.map(function (s) { return s.no; }).join('、');
}

// 批發現在的狀態。作廢的、零售的不標。
function settleMark(sale) {
  if (!isWholesale(sale) || sale.voided) return null;
  const stage = stageOf(sale);
  return h('span', { class: 'row-stage stage-' + stage, text: stageName(stage, isReturn(sale)) });
}

function kindOf(sale) {
  return isReturn(sale) ? '退貨' : '出貨';
}

function describe(sale) {
  const first = sale.items[0];
  const qty = Math.abs(first.qty);   // 退貨單是負的，旁邊已經標了「退貨」
  if (sale.items.length > 1) return first.name + ' 等 ' + sale.items.length + ' 項';
  return qty > 1 ? first.name + ' × ' + qty : first.name;
}

// 日期選單，選「自己選日期」才出現下面的起日、迄日（先填本月到今天）。回傳的函式給現在選的 { from, to }。
function rangePicker(kind, from, to, customBox, draw) {
  kind.addEventListener('change', function () {
    const custom = kind.value === 'custom';
    if (custom && !from.value && !to.value) {
      from.value = monthStart(today());
      to.value = today();
    }
    customBox.hidden = !custom;
    draw();
  });
  from.addEventListener('change', draw);
  to.addEventListener('change', draw);
  return function () { return shipRange(kind.value, today(), from.value, to.value); };
}

export function initSales(ctx) {
  const MAX_ROWS = 200;
  const dayInput = $('#salesDay');
  const dlgSale = $('#dlgSale');

  const dateKind = $('#salesDate');
  const retailRange = rangePicker(dateKind, $('#salesFrom'), $('#salesTo'), $('#salesCustom'), function () { render(); });
  const shipRangeNow = rangePicker($('#wsDate'), $('#wsFrom'), $('#wsTo'), $('#wsCustom'), function () { drawWholesale(); });

  let day = today();
  let followToday = true;   // 沒有特別選日期時，跨日後自動跟著換到新的一天
  let sales = [];
  let who = 'mine';        // 收銀在看哪一台的：'mine' 這台、'all' 各台
  let viewing = null;
  let links = editsOf([]);   // 清單上的交易誰改成誰
  let ticket = 0;

  // 清單上標出作廢、改成了哪一張；兩台各改了一次的也標出來。
  function addEditMarks(sale, meta) {
    const next = links.next(sale);
    if (sale.voided) meta.push(h('span', { class: 'row-void', text: next.length > 0 ? '已改成 ' + listNos(next) : '作廢' }));
    if (links.twice(sale)) meta.push(h('span', { class: 'row-void', text: '重複修改' }));
  }

  async function render() {
    const mine = ++ticket;
    const oneDay = dateKind.value === 'day';
    const range = oneDay ? { from: day, to: day } : retailRange();
    const list = (await ctx.store.getSalesInRange(range.from || '0000-00-00', range.to || '9999-12-31'))
      .filter(function (s) { return !isWholesale(s); })   // 批發的切到批發看
      .sort(function (a, b) { return a.day < b.day ? -1 : a.day > b.day ? 1 : 0; });   // 改過的單算在原本那一天，同一天的維持時間順序
    if (mine !== ticket) return;   // 期間又換了日期，丟掉舊結果
    const mineOnly = ctx.isCashier() && who === 'mine';
    sales = mineOnly ? list.filter(ctx.madeHere) : list;
    links = editsOf(sales);
    $('#salesTodayOnly').textContent = mineOnly ? '這台今天的零售。' : '每一台今天的零售，別台的要同步之後才看得到。';

    dayInput.value = day;
    $('#salesDayNav').hidden = !oneDay;
    $('#btnDayNext').disabled = day >= today();

    const s = periodSummary(sales) || { count: 0, qty: 0, total: 0, byMethod: {}, voidCount: 0, discount: 0 };
    $('#sumTotal').textContent = money(s.total);
    $('#sumCount').textContent = s.count + ' 筆';
    $('#sumQty').textContent = s.qty + ' 件';
    $('#sumDiscount').textContent = money(s.discount);
    $('#sumVoid').textContent = s.voidCount + ' 筆';
    const methods = $('#sumMethods');
    clear(methods);
    // 現在的付款方式在前，以前的（舊交易才有）排在後面；有金額的才列。
    ALL_PAY_METHODS.forEach(function (m) {
      if (s.byMethod[m] !== 0 && s.byMethod[m] !== undefined) {
        methods.appendChild(h('li', null, [h('span', { text: m }), ' ', h('b', { class: 'num', text: money(s.byMethod[m]) })]));
      }
    });

    const box = $('#salesList');
    clear(box);
    const days = dailySummary(sales);
    let heading = '';
    sales.slice().reverse().slice(0, oneDay ? sales.length : MAX_ROWS).forEach(function (sale) {
      // 看好幾天：每一天前面寫日期和那天的合計。
      if (!oneDay && sale.day !== heading) {
        heading = sale.day;
        const d = days.filter(function (one) { return one.day === heading; })[0];
        box.appendChild(h('li', { class: 'rows-day' }, [h('span', { text: heading + '，' + d.count + ' 筆' }), ' ', h('b', { class: 'num', text: money(d.total) })]));
      }
      const meta = [
        h('span', { class: 'row-code num', text: sale.no }),
        h('span', { class: 'row-cat', text: sale.payMethod })
      ];
      if (discountOf(sale) > saleCut(sale)) meta.push(h('span', { class: 'row-promo', text: promoNameOf(sale) }));
      if (saleCut(sale) > 0) meta.push(h('span', { class: 'row-promo', text: '折讓' }));
      addEditMarks(sale, meta);
      // 哪一台結帳的（1.4.4 起直接寫在清單上）；沒有記名稱的舊交易不寫。
      const device = cleanDeviceName(sale.deviceName);
      if (device !== '') meta.push(h('span', { class: 'row-device', text: device }));
      box.appendChild(h('li', { class: 'row' + (sale.voided ? ' voided' : ''), dataset: { id: sale.id } }, [
        h('button', { type: 'button', class: 'row-main' }, [
          h('span', { class: 'row-text' }, [
            h('span', { class: 'row-name', text: timeText(soldAt(sale)).slice(0, 5) + ' ' + describe(sale) }),
            h('span', { class: 'row-meta' }, meta)
          ]),
          h('span', { class: 'row-figures' }, [h('span', { class: 'row-price num', text: money(sale.total) })])
        ])
      ]));
    });
    if (!oneDay && sales.length > MAX_ROWS) {
      box.appendChild(h('li', { class: 'rows-more', text: '還有 ' + (sales.length - MAX_ROWS) + ' 筆沒列出，合計有算進去。請把日期選短一點。' }));
    }
    $('#salesEmpty').hidden = sales.length > 0;
    $('#salesEmpty').textContent = oneDay ? '這一天沒有零售交易。' : '這段期間沒有零售交易。';
  }

  // ---------- 公司（批發） ----------

  const wsSearch = $('#wsSearch');
  let filter = 'all';
  let wsSales = [];
  let wsTicket = 0;

  function drawWholesale() {
    const found = findWholesale(wsSales, wsSearch.value, filter, shipRangeNow());
    $('#wsOwed').textContent = money(found.owed);
    $('#wsOwedCount').textContent = found.count + ' 筆';
    $('#wsOwedParts').hidden = found.back === 0;
    $('#wsOwedParts').textContent = '出貨 ' + money(found.owed - found.back) + '，退貨 ' + money(found.back);
    const box = $('#wsList');
    links = editsOf(wsSales);
    clear(box);
    found.list.slice(0, MAX_ROWS).forEach(function (sale) {
      const kind = kindOf(sale);
      const meta = [h('span', { class: 'row-ship' }, [h('span', { class: isReturn(sale) ? 'row-back' : '', text: kind }), ' ' + sale.wholesale.shipDay])];
      addEditMarks(sale, meta);
      if (!sale.voided && isSettled(sale)) meta.push(h('span', { class: 'row-device', text: dateTimeText(sale.settle.paidAt).slice(0, 16) }));
      const bill = wholesaleBill(sale);
      const small = function (label, n, bad) { return n > 0 ? h('span', { class: 'row-stock' + (bad ? ' out' : ''), text: label + ' ' + money(n) }) : null; };
      const pick = h('select', { class: 'ws-stage', 'aria-label': '狀態：' + sale.wholesale.vendorName + ' ' + kind + ' ' + sale.no },
        stagesOf(isReturn(sale)).map(function (s) { return h('option', { value: s[0], text: s[1] }); }));
      pick.value = stageOf(sale);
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
        sale.voided ? null : h('span', { class: 'row-pick stage-' + pick.value }, [pick])
      ]));
    });
    if (found.list.length > MAX_ROWS) {
      box.appendChild(h('li', { class: 'rows-more', text: '還有 ' + (found.list.length - MAX_ROWS) + ' 筆沒列出，請用搜尋縮小範圍。' }));
    }
    const empty = $('#wsEmpty');
    empty.hidden = found.list.length > 0;
    empty.textContent = wsSales.length === 0 ? '還沒有批發的紀錄。出貨、退貨之後會列在這裡。' : '沒有符合的紀錄。';
  }

  async function renderWholesale() {
    const mine = ++wsTicket;
    const all = await ctx.store.getAllSales();
    if (mine !== wsTicket) return;
    wsSales = all.filter(isWholesale);
    drawWholesale();
  }

  function renderPane() {
    if (ctx.isCashier()) {       // 收銀：只看今天的零售
      day = today();
      followToday = true;
      dateKind.value = 'day';
      $('#salesCustom').hidden = true;
    }
    const wholesale = ctx.state.mode.wholesale && !ctx.isCashier();
    $('#salesDayPane').hidden = wholesale;
    $('#salesWsPane').hidden = !wholesale;
    return wholesale ? renderWholesale() : render();
  }

  $('#salesWho').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-who]');
    if (!btn) return;
    who = btn.getAttribute('data-who');
    $all('button', $('#salesWho')).forEach(function (b) { b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'); });
    render();
  });
  wsSearch.addEventListener('input', drawWholesale);
  $('#wsFilter').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    filter = btn.getAttribute('data-filter');
    $all('button', $('#wsFilter')).forEach(function (b) { b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'); });
    drawWholesale();
  });
  function wsSaleAt(el) {
    const id = el.closest('.row').getAttribute('data-id');
    return wsSales.filter(function (s) { return s.id === id; })[0];
  }
  $('#wsList').addEventListener('click', function (e) {
    const sale = e.target.closest('.row-main') && wsSaleAt(e.target);
    if (sale) showDetail(sale);
  });
  $('#wsList').addEventListener('change', async function (e) {
    const sale = e.target.classList.contains('ws-stage') && wsSaleAt(e.target);
    if (!sale) return;
    if (!(await settle(sale, e.target.value))) drawWholesale();   // 沒有改成：選單回到原本的狀態
  });
  $('#saleStage').addEventListener('click', async function (e) {
    const btn = e.target.closest('[data-stage]');
    if (!btn || !viewing || btn.getAttribute('data-stage') === stageOf(viewing)) return;
    const next = await settle(viewing, btn.getAttribute('data-stage'));
    if (next && viewing && viewing.id === next.id) showDetail(next);
  });

  // 選了就記下來；已結清的改回來會把結清時間拿掉，先問一次。回傳存好的那一筆，沒有改成的是 null。
  async function settle(sale, stage) {
    const name = stageName(stage, isReturn(sale));
    const what = '「' + sale.wholesale.vendorName + '」' + kindOf(sale) + ' ' + money(Math.abs(saleNet(sale).total));
    if (isSettled(sale) && stage !== 'paid' && !(await confirmBox({ title: '改回「' + name + '」？', message: what + '\n結清的時間會拿掉，之後可以再改成「已結清」。', okText: '改回' + name }))) return null;
    let next = null;
    try {
      next = await ctx.store.settleSale(sale.id, stage, Date.now(), stageOf(sale));
      toast(what + (stage === 'paid' ? ' ' : ' 改成') + name);
    } catch (e) {
      toast('沒有存成：' + e.message, 'error');
    }
    await ctx.afterSale();
    return next;
  }

  // 明細最上面：批發的公司、日期、狀態。1.8.0 可以在出貨單裡退貨、只收一部分、差額不收：
  // 那種單多列出貨、退貨、應收、實收，最下面還有每一次的經過。
  function showWholesale(sale, bill) {
    const settled = isSettled(sale);
    const parts = !!bill && (bill.backQty > 0 || bill.waived > 0 || (bill.paid !== 0 && !settled) || sale.settle.log.length > 1);
    const log = $('#saleLog');
    clear(log);
    $('#saleTitleText').textContent = bill ? kindOf(sale) + '明細' : '交易明細';
    $('#saleWs').hidden = !bill;
    $('#salePay').hidden = !!bill;
    $('#saleTotalRow').hidden = parts;
    $('#saleSums').hidden = log.hidden = !parts;
    if (!bill) return;
    $('#saleWho').textContent = sale.wholesale.vendorName;
    $('#saleShip').textContent = kindOf(sale) + '日 ' + sale.wholesale.shipDay;
    const state = $('#saleState');
    state.hidden = sale.voided;
    state.classList.toggle('owed', !settled);
    state.textContent = settled ? '已結清 ' + dateTimeText(sale.settle.paidAt).slice(0, 16) + (bill.waived > 0 ? '，少收 ' + money(bill.waived) : '')
      : stageName(stageOf(sale), isReturn(sale)) + (parts ? '，還差 ' + money(bill.left) : '');
    $('#saleStage').hidden = sale.voided;
    const stages = $('#saleStage');
    clear(stages);
    stagesOf(isReturn(sale)).forEach(function (s) {
      stages.appendChild(h('button', { type: 'button', dataset: { stage: s[0] }, 'aria-pressed': s[0] === stageOf(sale) ? 'true' : 'false', text: s[1] }));
    });
    const days = $('#saleDays');
    clear(days);
    days.hidden = shipDayLog(sale).length === 0;
    shipDayLog(sale).forEach(function (one) {
      days.appendChild(h('li', null, [h('span', { class: 'num', text: dateTimeText(one.at).slice(0, 16) }),
        ' ' + kindOf(sale) + '日 ' + one.from + ' 改成 ' + one.to + byText(one.by)]));
    });
    if (!parts) return;
    $('#saleShipped').textContent = money(sale.total);
    $('#saleBack').textContent = money(-bill.backTotal);
    $('#saleDue').textContent = money(bill.due);
    $('#saleGot').textContent = money(bill.paid);
    sale.settle.log.forEach(function (one) {
      const qty = one.back.reduce(function (sum, b) { return sum + b.q; }, 0);
      const total = one.back.reduce(function (sum, b) { return sum + b.q * sale.items[b.n].price; }, 0);
      const said = [];
      if (one.back.length > 0) said.push((total < 0 ? '退貨改少 ' : '退貨 ') + Math.abs(qty) + ' 件 ' + money(Math.abs(total)));
      if (one.paid !== 0) said.push((one.paid < 0 ? '退還 ' : '收 ') + money(Math.abs(one.paid)));
      log.appendChild(h('li', null, [h('span', { class: 'num', text: dateTimeText(one.at).slice(0, 16) }), ' ' + said.join('，')]));
    });
  }

  function byText(name) {
    const by = cleanDeviceName(name);
    return by === '' ? '' : '（' + by + '）';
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
    $('#saleTime').textContent = dateTimeText(soldAt(sale));
    const items = $('#saleItems');
    clear(items);
    const promoType = sale.promo && typeof sale.promo.type === 'string' ? sale.promo.type : '';
    const saleLoc = cleanLoc(sale.loc);
    sale.items.forEach(function (it, n) {
      const back = bill ? bill.back[n] : 0;
      const itemLoc = cleanLoc(it.loc);
      const moved = itemLoc && saleLoc && distanceMeters(itemLoc, saleLoc) > FAR_METERS;
      // 被送或被折的品項標出來（滿額折、打折這類整筆折扣不標在品項上）。
      const tag = lineTag(promoType, { discount: discountOf(it) - cutOf(it), gift: Number.isInteger(it.gift) ? it.gift : 0 });
      items.appendChild(h('li', null, [
        h('span', { class: 'item-text' }, [
          h('span', { class: 'item-name', text: it.name }),
          h('span', { class: 'item-calc num' }, [
            money(it.price) + ' × ' + String(it.qty).replace('-', '\u2212'),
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
    const less = saleCut(sale);
    $('#salePromoRow').hidden = off === less;
    $('#salePromoName').textContent = promoNameOf(sale);
    $('#saleDiscount').textContent = '\u2212' + money(off - less);
    $('#saleCutRow').hidden = less === 0;
    $('#saleCut').textContent = '\u2212' + money(less);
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
    const next = links.next(sale);
    note.textContent = !sale.voided ? '' : '已於 ' + dateTimeText(sale.voidedAt) + (next.length > 0 ? ' 改成 ' + listNos(next) + '，這張作廢' : ' 作廢');
    note.hidden = !sale.voided;
    $('#saleFrom').hidden = !sale.from;
    $('#saleFrom').textContent = sale.from ? '修改自 ' + sale.from.no + '，' + dateTimeText(sale.from.at).slice(0, 16) + byText(sale.from.by) : '';
    $('#saleTwice').hidden = !links.twice(sale);
    $('#saleTwice').textContent = '同一張單在兩台各改了一次，兩張都算進金額了。請留一張，把另一張作廢。';
    $('#btnSaleVoid').hidden = $('#saleEdit').hidden = sale.voided;
    $('#btnSaleDay').hidden = !bill;
    $('#btnSaleDay').textContent = '改' + kindOf(sale) + '日';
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
      message: (isWholesale(sale) ? '這家公司的帳會拿掉這筆' + kindOf(sale) + ' ' + money(Math.abs(saleNet(sale).total)) : '營業額會扣掉這筆 ' + money(sale.total)) +
        '，有管庫存的商品會把數量' + (isReturn(sale) ? '扣掉' : '加回去') + '。\n作廢之後不能復原。',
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

  $('#btnSaleEdit').addEventListener('click', async function () {
    const sale = viewing;
    if (!sale) return;
    const block = editBlock(sale);
    if (block) { toast(block, 'warn'); return; }
    if (isSettled(sale) && !(await confirmBox({
      title: '這張已經結清',
      message: '錢在 ' + dateTimeText(sale.settle.paidAt).slice(0, 16) + ' 結清了。改了金額，差額要再跟「' + sale.wholesale.vendorName + '」算清楚。',
      okText: '還是要改'
    }))) return;
    closeDialog(dlgSale);
    ctx.editSale(sale);
  });

  // 改出貨日、退貨日。
  const dlgShipDay = $('#dlgShipDay');
  const shipDayInput = $('#shipDayInput');
  let moving = null;
  $('#btnSaleDay').addEventListener('click', function () {
    moving = viewing;
    if (!moving) return;
    $('#shipDayTitle').textContent = '改' + kindOf(moving) + '日';
    shipDayInput.value = moving.wholesale.shipDay;
    openDialog(dlgShipDay);
  });
  $('#btnShipDayCancel').addEventListener('click', function () { closeDialog(dlgShipDay); });
  $('#btnShipDayOk').addEventListener('click', async function () {
    const sale = moving;
    const day = shipDayInput.value;
    if (!sale) return;
    if (!isDay(day)) { toast('請填日期', 'warn'); return; }
    moving = null;             // 連點只算一次
    closeDialog(dlgShipDay);
    if (day === sale.wholesale.shipDay) return;
    let next;
    try {
      next = await ctx.store.setShipDay(sale.id, day, Date.now(), ctx.sync.access().name);
    } catch (e) {
      toast('沒有存成：' + e.message, 'error');
      return;
    }
    toast(kindOf(sale) + '日改成 ' + day);
    await ctx.afterSale();
    if (viewing && viewing.id === next.id) showDetail(next);
  });

  dlgSale.addEventListener('close', function () { viewing = null; });

  ctx.on('role', function () {
    closeDialog(dlgShipDay);
    closeDialog(dlgSale);
    wsSales = [];
    if (ctx.state.tab === 'sales') renderPane();
  });

  ctx.on('mode', function () {
    if (ctx.state.tab === 'sales') renderPane();
  });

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
