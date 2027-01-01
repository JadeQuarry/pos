// 公司名單（批發的客戶）：更多頁的清單，以及新增、改名、刪除的視窗（收銀頁、商品表單也會開）。

import { uid, cleanVendorName } from './core.js';
import { $, h, clear, toast, openDialog, closeDialog, confirmBox, isSubmitEnter } from './ui.js';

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
      message: '之後不能再選這家公司，它的專屬價也不再使用。以前的出貨紀錄和未收款都還在。',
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
