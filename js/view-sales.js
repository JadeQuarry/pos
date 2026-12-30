// 紀錄頁：選日期、看當日營業額與每筆交易、作廢。

import { PAY_METHODS, OLD_PAY_METHODS, dayKey, shiftDay, timeText, dateTimeText, cleanLoc, distanceMeters, cleanDeviceName } from './core.js';
import { dailySummary } from './csv.js';
import { lineTag } from './promo.js';
import { $, h, clear, money, toast, openDialog, closeDialog, confirmBox } from './ui.js';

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
    // 現在的付款方式在前，以前的（舊交易才有）排在後面；有金額的才列。
    PAY_METHODS.concat(OLD_PAY_METHODS).forEach(function (m) {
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
          h('span', { class: 'row-figures' }, [h('span', { class: 'row-price num', text: money(sale.total) })])
        ])
      ]));
    });
    $('#salesEmpty').hidden = sales.length > 0;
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
    $('#saleVoided').hidden = !sale.voided;
    $('#saleNo').textContent = sale.no;
    $('#saleTime').textContent = dateTimeText(sale.time);
    const items = $('#saleItems');
    clear(items);
    const promoType = sale.promo && typeof sale.promo.type === 'string' ? sale.promo.type : '';
    const saleLoc = cleanLoc(sale.loc);
    sale.items.forEach(function (it) {
      const itemLoc = cleanLoc(it.loc);
      const moved = itemLoc && saleLoc && distanceMeters(itemLoc, saleLoc) > FAR_METERS;
      // 被送或被折的品項標出來（滿額折、打折這類整筆折扣不標在品項上）。
      const tag = lineTag(promoType, { discount: discountOf(it), gift: Number.isInteger(it.gift) ? it.gift : 0 });
      items.appendChild(h('li', null, [
        h('span', { class: 'item-text' }, [
          h('span', { class: 'item-name', text: it.name }),
          h('span', { class: 'item-calc num' }, [
            money(it.price) + ' × ' + it.qty,
            tag ? h('span', { class: 'item-tag', text: tag }) : null
          ]),
          moved ? h('span', { class: 'item-loc' }, ['加入時的位置 ', mapLink(itemLoc)]) : null
        ]),
        h('span', { class: 'item-subtotal num', text: money(it.subtotal) })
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
      message: '營業額會扣掉這筆 ' + money(sale.total) + '，有管庫存的商品會把數量加回去。\n作廢之後不能復原。',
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
    if (ctx.state.tab === 'sales') render();
  });

  return {
    show: function () {
      if (followToday) day = today();
      render();
    }
  };
}
