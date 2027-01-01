// 公司名單（批發的客戶）：更多頁的清單、新增改名刪除的視窗，以及各頁共用的「選公司」選單。

import { uid, cleanVendorName } from './core.js';
import { $, h, clear, toast, openDialog, closeDialog, confirmBox, isSubmitEnter } from './ui.js';

const NEW_VENDOR = '+';   // 選單最後一項「新增公司」的值（公司的編號不會有這個字）

// 選公司的選單（收銀頁、商品頁、商品表單共用）。最後一項是「＋ 新增公司」，加好就直接選上它，按取消就維持原本那一家。
// onPick(公司編號)：使用者選了哪一家（空白是不選）。
// 回傳 show(編號, 還沒選的時候寫什麼, 每家寫什麼)：照現在的名單重畫；第三個省略就只寫公司名稱。
export function vendorMenu(ctx, select, onPick) {
  let shown = '';
  select.addEventListener('change', function () {
    if (select.value !== NEW_VENDOR) { onPick(select.value); return; }
    select.value = shown;
    ctx.vendors.openNew(function (v) { onPick(v.id); });
  });
  return function (id, blank, textOf) {
    shown = id;
    clear(select);
    select.appendChild(h('option', { value: '', text: blank }));
    ctx.state.vendors.forEach(function (v) {
      select.appendChild(h('option', { value: v.id, text: textOf ? textOf(v) : v.name }));
    });
    select.appendChild(h('option', { value: NEW_VENDOR, text: '＋ 新增公司' }));
    select.value = id;
  };
}

export function initVendors(ctx) {
  const dlg = $('#dlgVendor');
  const fName = $('#vdName');
  const list = $('#vendorList');
  let editing = null;
  let onSaved = null;
  let saving = false;

  function render() {
    clear(list);
    ctx.state.vendors.forEach(function (v) {
      list.appendChild(h('li', { class: 'vendor-row', dataset: { id: v.id } }, [
        h('b', { text: v.name }),
        h('button', { type: 'button', class: 'btn', text: '修改', 'aria-label': '修改 ' + v.name })
      ]));
    });
    $('#vendorEmpty').hidden = ctx.state.vendors.length > 0;
  }

  function setError(text) {
    $('#vdNameError').textContent = text;
    $('#vdNameError').hidden = text === '';
  }

  // vendor：要修改的公司，null 是新增。done(公司)：存好之後呼叫（可省略）。
  function open(vendor, done) {
    editing = vendor;
    onSaved = done || null;
    setError('');
    $('#vdTitle').textContent = vendor ? '修改公司' : '新增公司';
    $('#vdDelete').hidden = !vendor;
    fName.value = vendor ? vendor.name : '';
    openDialog(dlg, fName);
  }

  async function store(vendor) {
    if (saving) return false;
    saving = true;
    try {
      await ctx.store.saveVendor(vendor, Date.now());
      await ctx.reloadVendors();
      return true;
    } catch (e) {
      toast('儲存失敗：' + e.message, 'error');
      return false;
    } finally {
      saving = false;
    }
  }

  async function save() {
    const name = cleanVendorName(fName.value);
    if (name === '') { setError('請輸入公司名稱'); return; }
    const same = ctx.state.vendors.some(function (v) { return v.name === name && (!editing || v.id !== editing.id); });
    if (same) { setError('已經有叫「' + name + '」的公司'); return; }
    const vendor = { id: editing ? editing.id : uid(), name: name };
    const done = onSaved;
    if (!(await store(vendor))) return;
    closeDialog(dlg);
    toast('已儲存「' + name + '」');
    if (done) done(vendor);
  }

  async function remove() {
    const target = editing;
    if (!target) return;
    const yes = await confirmBox({
      title: '刪除「' + target.name + '」？',
      message: '之後不能再選這家公司，它的專案價也不再使用。以前的出貨、退貨和未結清的都還在。',
      okText: '刪除',
      danger: true
    });
    if (!yes || !(await store({ id: target.id, name: target.name, gone: true }))) return;
    closeDialog(dlg);
    toast('已刪除「' + target.name + '」');
  }

  list.addEventListener('click', function (e) {
    const row = e.target.closest('button') && e.target.closest('.vendor-row');
    if (!row) return;
    const found = ctx.state.vendors.filter(function (v) { return v.id === row.getAttribute('data-id'); })[0];
    if (found) open(found);
  });
  $('#btnVendorAdd').addEventListener('click', function () { open(null); });
  $('#vdSave').addEventListener('click', save);
  $('#vdDelete').addEventListener('click', remove);
  $('#vdCancel').addEventListener('click', function () { closeDialog(dlg); });
  fName.addEventListener('keydown', function (e) { if (isSubmitEnter(e)) { e.preventDefault(); save(); } });
  ctx.on('vendors', render);
  render();

  return { openNew: function (done) { open(null, done); } };
}
