// 優惠：更多頁的優惠清單、優惠表單，以及收銀頁用來切換優惠的視窗。

import { uid } from './core.js';
import { PROMO_TYPES, PROMO_TYPE_LABELS, validatePromo, describePromo, explainPromo } from './promo.js';
import { $, $all, h, clear, toast, openDialog, closeDialog, confirmBox } from './ui.js';

// 每個種類的條件欄位（依畫面順序）：[validatePromo 用的欄位名稱, 輸入框]
const COND_FIELDS = {
  bxgy: [['buy', '#prBuy'], ['free', '#prFree']],
  nth: [['nth', '#prNth'], ['pay', '#prNthFold']],
  threshold: [['min', '#prMin'], ['off', '#prOff']],
  percent: [['pay', '#prFold']],
  bundle: [['count', '#prCount'], ['price', '#prPrice']]
};

// 整筆折扣的種類通常是全部商品都算；挑件數的種類通常只有部分商品參加。
const DEFAULT_SCOPE = { bxgy: 'marked', nth: 'marked', threshold: 'all', percent: 'all', bundle: 'marked' };

// 存的是付幾成（50、85），輸入框裡寫的是幾折（5、85）。
function foldInput(pay) {
  return pay % 10 === 0 ? String(pay / 10) : String(pay);
}

export function initPromos(ctx) {
  const dlg = $('#dlgPromo');
  const fType = $('#prType');
  const fName = $('#prName');
  const fRepeat = $('#prRepeat');
  const list = $('#promoList');

  let editing = null;
  let scope = 'marked';
  let scopeTouched = false;   // 使用者自己選過適用範圍，就不再跟著種類換預設值
  let saving = false;

  PROMO_TYPES.forEach(function (t) {
    fType.appendChild(h('option', { value: t, text: PROMO_TYPE_LABELS[t] }));
  });

  function promoOf(id) {
    return ctx.state.promos.filter(function (p) { return p.id === id; })[0] || null;
  }

  function markedCount(id) {
    return ctx.state.products.filter(function (p) { return p.promoId === id; }).length;
  }

  function scopeText(promo) {
    return promo.scope === 'all' ? '全部商品' : '有標記的商品 ' + markedCount(promo.id) + ' 項';
  }

  // 名稱就是條件摘要時不重複寫一次。
  function summaryOf(promo) {
    const text = describePromo(promo);
    return (promo.name === text ? '' : text + '・') + scopeText(promo);
  }

  // ---------- 更多頁的清單 ----------

  function renderList() {
    const promos = ctx.state.promos;
    clear(list);
    promos.forEach(function (p) {
      const box = h('input', { type: 'checkbox', class: 'promo-on' });
      box.checked = p.id === ctx.state.activePromoId;
      list.appendChild(h('li', { class: 'promo-row', dataset: { id: p.id } }, [
        h('label', { class: 'switch' }, [
          box,
          h('span', { class: 'switch-text' }, [
            h('b', { class: 'promo-name', text: p.name }),
            h('small', { class: 'promo-desc', text: summaryOf(p) })
          ])
        ]),
        h('button', { type: 'button', class: 'btn promo-edit', text: '修改' })
      ]));
    });
    $('#promoEmpty').hidden = promos.length > 0;
    $('#promoHint').hidden = promos.length === 0;
  }

  // 開一個會關掉其他的；把開著的關掉就是不使用優惠。
  async function activate(id) {
    const promo = id ? promoOf(id) : ctx.activePromo();
    try {
      await ctx.setActivePromo(id);
    } catch (e) {
      toast('切換失敗：' + e.message, 'error');
      renderList();
      return false;
    }
    if (id) toast('已開啟「' + promo.name + '」');
    else toast(promo ? '已關閉「' + promo.name + '」' : '已關閉優惠');
    return true;
  }

  list.addEventListener('change', function (e) {
    const box = e.target;
    if (!box.classList || !box.classList.contains('promo-on')) return;
    activate(box.checked ? box.closest('.promo-row').getAttribute('data-id') : null);
  });

  list.addEventListener('click', function (e) {
    const btn = e.target.closest('.promo-edit');
    if (!btn) return;
    const promo = promoOf(btn.closest('.promo-row').getAttribute('data-id'));
    if (promo) open(promo);
  });

  $('#btnPromoAdd').addEventListener('click', function () { open(null); });

  // ---------- 收銀頁的切換視窗 ----------

  const dlgPick = $('#dlgPromoPick');
  const pickList = $('#promoPickList');

  function openChooser() {
    const activeId = ctx.state.activePromoId;
    clear(pickList);
    const option = function (id, name, note) {
      return h('button', {
        type: 'button', dataset: { pick: id },
        'aria-pressed': (id || null) === (activeId || null) ? 'true' : 'false'
      }, [h('b', { text: name }), note ? h('small', { text: note }) : null]);
    };
    pickList.appendChild(option('', '不使用優惠', ''));
    ctx.state.promos.forEach(function (p) { pickList.appendChild(option(p.id, p.name, summaryOf(p))); });
    openDialog(dlgPick);
  }

  let picking = false;
  pickList.addEventListener('click', async function (e) {
    const btn = e.target.closest('[data-pick]');
    if (!btn || picking) return;
    const id = btn.getAttribute('data-pick') || null;
    picking = true;
    // 先切換完成再關視窗：視窗一關，收銀頁的金額就已經是新的。
    if (id !== ctx.state.activePromoId) await activate(id);
    picking = false;
    closeDialog(dlgPick);
  });

  $('#btnPromoPickClose').addEventListener('click', function () { closeDialog(dlgPick); });

  // ---------- 表單 ----------

  function readForm() {
    const type = fType.value;
    const input = { id: editing ? editing.id : undefined, name: fName.value, type: type, scope: scope, repeat: fRepeat.checked };
    (COND_FIELDS[type] || []).forEach(function (pair) { input[pair[0]] = $(pair[1]).value; });
    return input;
  }

  function clearErrors() {
    $('#prError').textContent = '';
    $('#prError').hidden = true;
    $('#prNameError').textContent = '';
    $('#prNameError').hidden = true;
    $all('input.invalid', dlg).forEach(function (i) { i.classList.remove('invalid'); });
  }

  function showType() {
    const type = fType.value;
    $all('.promo-cond', dlg).forEach(function (box) { box.hidden = box.getAttribute('data-for') !== type; });
    if (!scopeTouched) scope = DEFAULT_SCOPE[type] || 'marked';
  }

  // 條件每改一次，就更新白話說明、名稱欄的提示字與適用範圍的說明。
  function refresh() {
    const value = validatePromo(readForm(), ctx.state.promos).value;
    const explain = explainPromo(value);
    $('#prExplain').textContent = explain;
    $('#prExplain').hidden = !explain;
    fName.placeholder = describePromo(value) || '例如：買二送一';
    $all('#prScope button').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-scope') === scope ? 'true' : 'false');
    });
    $('#prScopeHint').textContent = scope === 'all'
      ? '清單上的品項都算，自訂品項也算。'
      : '到「商品」分頁，在商品的「優惠」欄選這個優惠，才會算進來。' + (editing ? '目前有 ' + markedCount(editing.id) + ' 項。' : '');
  }

  function open(promo) {
    editing = promo || null;
    saving = false;
    scopeTouched = !!editing;
    clearErrors();
    $('#prTitle').textContent = editing ? '修改優惠' : '新增優惠';
    $all('.promo-cond input[type="text"]', dlg).forEach(function (i) { i.value = ''; });
    fRepeat.checked = false;
    fType.value = editing ? editing.type : PROMO_TYPES[0];
    scope = editing ? editing.scope : DEFAULT_SCOPE[PROMO_TYPES[0]];
    if (editing) {
      const p = editing;
      if (p.type === 'bxgy') {
        $('#prBuy').value = String(p.buy);
        $('#prFree').value = String(p.free);
      } else if (p.type === 'nth') {
        $('#prNth').value = String(p.nth);
        $('#prNthFold').value = foldInput(p.pay);
      } else if (p.type === 'threshold') {
        $('#prMin').value = String(p.min);
        $('#prOff').value = String(p.off);
        fRepeat.checked = !!p.repeat;
      } else if (p.type === 'percent') {
        $('#prFold').value = foldInput(p.pay);
      } else {
        $('#prCount').value = String(p.count);
        $('#prPrice').value = String(p.price);
      }
    }
    // 名稱原本就是條件摘要的，留空讓它之後跟著條件變。
    fName.value = editing && editing.name !== describePromo(editing) ? editing.name : '';
    $('#prDelete').hidden = !editing;
    $('#prSave').disabled = false;
    showType();
    refresh();
    openDialog(dlg);
  }

  async function save() {
    if (saving) return;
    clearErrors();
    const checked = validatePromo(readForm(), ctx.state.promos);
    if (!checked.ok) {
      const wrong = (COND_FIELDS[fType.value] || []).filter(function (pair) { return !!checked.errors[pair[0]]; });
      wrong.forEach(function (pair) { $(pair[1]).classList.add('invalid'); });
      const message = wrong.length ? checked.errors[wrong[0][0]] : (checked.errors.type || '');
      if (message) {
        $('#prError').textContent = message;
        $('#prError').hidden = false;
      }
      if (checked.errors.name) {
        $('#prNameError').textContent = checked.errors.name;
        $('#prNameError').hidden = false;
        fName.classList.add('invalid');
      }
      return;
    }

    saving = true;
    $('#prSave').disabled = true;
    const now = Date.now();
    const record = Object.assign({
      id: editing ? editing.id : uid(),
      createdAt: editing ? editing.createdAt : now,
      updatedAt: now
    }, checked.value);
    try {
      await ctx.store.savePromo(record);
      await ctx.reloadPromos();
    } catch (e) {
      saving = false;
      $('#prSave').disabled = false;
      toast('儲存失敗：' + e.message, 'error');
      return;
    }
    closeDialog(dlg);
    toast('已儲存「' + record.name + '」');
  }

  async function remove() {
    if (!editing) return;
    const target = editing;
    const count = markedCount(target.id);
    const yes = await confirmBox({
      title: '刪除「' + target.name + '」？',
      message: (count > 0 ? '有 ' + count + ' 項商品標記了這個優惠，會一併取消標記。\n' : '') + '已經結帳的紀錄不受影響。',
      okText: '刪除',
      danger: true
    });
    if (!yes) return;
    try {
      await ctx.store.deletePromo(target.id);
      await ctx.reloadProducts();
      await ctx.reloadPromos();
    } catch (e) {
      toast('刪除失敗：' + e.message, 'error');
      return;
    }
    closeDialog(dlg);
    toast('已刪除「' + target.name + '」');
  }

  fType.addEventListener('change', function () {
    clearErrors();
    showType();
    refresh();
  });
  dlg.addEventListener('input', refresh);
  fRepeat.addEventListener('change', refresh);
  $('#prScope').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-scope]');
    if (!btn) return;
    scope = btn.getAttribute('data-scope');
    scopeTouched = true;
    refresh();
  });

  $('#prSave').addEventListener('click', save);
  $('#prCancel').addEventListener('click', function () { closeDialog(dlg); });
  $('#prDelete').addEventListener('click', remove);
  dlg.addEventListener('close', function () { editing = null; });

  ctx.on('promos', renderList);
  ctx.on('products', renderList);
  renderList();

  return { show: renderList, activate: activate, openChooser: openChooser, openNew: function () { open(null); } };
}
