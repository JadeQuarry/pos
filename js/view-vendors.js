// 公司名單（批發的客戶）：更多頁的那一行、打開的名單、新增修改刪除的視窗，以及各頁共用的「選公司」選單。

import { uid, cleanVendorName, findVendors, vendorsByArea, AREAS } from './core.js';
import { $, h, clear, toast, openDialog, closeDialog, confirmBox, isSubmitEnter } from './ui.js';

const NEW_VENDOR = '+';   // 選單最後一項「新增公司」的值（公司的編號不會有這個字）
const ALL_AREAS = '*';    // 名單上「全部地區」的值（空白是「未分類」）

// 有公司選了地區才分組；都沒有選的話，分組只會多一個「未分類」。
function hasAreas(groups) {
  return groups.some(function (g) { return g.area !== ''; });
}

// 選公司的選單（收銀頁、商品頁、商品表單共用），照地區分組。最後一項是「＋ 新增公司」，加好就直接選上它，按取消就維持原本那一家。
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
    const groups = vendorsByArea(ctx.state.vendors);
    const split = hasAreas(groups);
    groups.forEach(function (g) {
      const box = split ? select.appendChild(h('optgroup', { label: g.name })) : select;
      g.list.forEach(function (v) { box.appendChild(h('option', { value: v.id, text: textOf ? textOf(v) : v.name })); });
    });
    select.appendChild(h('option', { value: NEW_VENDOR, text: '＋ 新增公司' }));
    select.value = id;
  };
}

export function initVendors(ctx) {
  const dlg = $('#dlgVendor');
  const fName = $('#vdName');
  const fArea = $('#vdArea');
  const dlgList = $('#dlgVendors');
  const search = $('#vendorSearch');
  const areaPick = $('#vendorArea');
  const list = $('#vendorList');
  const empty = $('#vendorEmpty');
  let area = ALL_AREAS;     // 名單現在只看哪個地區
  let editing = null;
  let onSaved = null;
  let saving = false;

  // 「更多」只寫有幾家，名單在自己的視窗裡：公司再多，「更多」也不會變長。
  function render() {
    const total = ctx.state.vendors.length;
    const groups = vendorsByArea(ctx.state.vendors);
    const split = hasAreas(groups);
    // 正在看的地區一家都不剩（改到別的地區、刪掉了）就回到全部。
    if (!split || !groups.some(function (g) { return g.area === area; })) area = ALL_AREAS;
    const named = findVendors(ctx.state.vendors, search.value);
    const found = vendorsByArea(named).filter(function (g) { return area === ALL_AREAS || g.area === area; });
    $('#vendorCount').textContent = total > 0 ? total + ' 家' : '還沒有公司';
    clear(list);
    found.forEach(function (g) {
      if (split) list.appendChild(h('li', { class: 'vendor-area', text: areaText(g) }));
      g.list.forEach(function (v) {
        list.appendChild(h('li', { class: 'vendor-row', dataset: { id: v.id } }, [
          h('b', { text: v.name }),
          h('button', { type: 'button', class: 'btn', text: '修改', 'aria-label': '修改 ' + v.name })
        ]));
      });
    });
    clear(areaPick);
    areaPick.appendChild(h('option', { value: ALL_AREAS, text: '全部地區' }));
    groups.forEach(function (g) { areaPick.appendChild(h('option', { value: g.area, text: areaText(g) })); });
    areaPick.value = area;
    areaPick.hidden = !split;
    search.hidden = total === 0;
    empty.hidden = found.length > 0;
    empty.textContent = total === 0 ? '還沒有公司。新增之後，批發時就能選；每個商品可以替各家公司設定專案價，沒設定的照牌價。'
      : (area === ALL_AREAS ? '' : '這個地區') + '沒有符合的公司' + (named.length > 0 ? '，其他地區有 ' + named.length + ' 家' : '') + '。按「新增公司」會直接帶入這個名稱。';
  }

  function areaText(group) {
    return group.name + '（' + group.list.length + '）';
  }

  // 清掉搜尋，列出這個地區的公司。
  function showArea(value) {
    search.value = '';
    area = value;
    render();
  }

  function setError(text) {
    $('#vdNameError').textContent = text;
    $('#vdNameError').hidden = text === '';
  }

  // vendor：要修改的公司，null 是新增。done(公司)：存好之後呼叫（可省略）。name、inArea：新增時先填好的名稱、地區（可省略）。
  function open(vendor, done, name, inArea) {
    editing = vendor;
    onSaved = done || null;
    setError('');
    $('#vdTitle').textContent = vendor ? '修改公司' : '新增公司';
    $('#vdDelete').hidden = !vendor;
    fName.value = vendor ? vendor.name : cleanVendorName(name);
    fArea.value = vendor ? vendor.area : inArea || '';
    openDialog(dlg, vendor ? null : fName);   // 修改不一定是改名稱：先不跳出鍵盤，才不會擋住地區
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
    const vendor = { id: editing ? editing.id : uid(), name: name, area: fArea.value };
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
    const row = e.target.closest('.vendor-row');
    if (!row) return;
    const found = ctx.state.vendors.filter(function (v) { return v.id === row.getAttribute('data-id'); })[0];
    if (found) open(found);
  });
  $('#btnVendors').addEventListener('click', function () {
    showArea(ALL_AREAS);
    openDialog(dlgList);
    list.scrollTop = 0;
  });
  $('#btnVendorsClose').addEventListener('click', function () { closeDialog(dlgList); });
  search.addEventListener('input', render);
  areaPick.addEventListener('change', function () {
    area = areaPick.value;
    render();
    list.scrollTop = 0;
  });
  // 搜尋沒找到的話，打的字直接帶進新增的表單；正在看某個地區，就先選好那個地區。存好捲到新的那一家。
  $('#btnVendorAdd').addEventListener('click', function () {
    open(null, function (vendor) {
      showArea(vendor.area === area ? area : ALL_AREAS);
      const row = list.querySelector('[data-id="' + vendor.id + '"]');
      if (row) row.scrollIntoView({ block: 'nearest' });
    }, list.firstChild ? '' : search.value, area === ALL_AREAS ? '' : area);
  });
  $('#vdSave').addEventListener('click', save);
  $('#vdDelete').addEventListener('click', remove);
  $('#vdCancel').addEventListener('click', function () { closeDialog(dlg); });
  // 打完名稱按 Enter 跳到地區，不直接存：不然還沒選地區就存好了。
  fName.addEventListener('keydown', function (e) { if (isSubmitEnter(e)) { e.preventDefault(); fArea.focus(); } });
  [''].concat(AREAS).forEach(function (name) { fArea.appendChild(h('option', { value: name, text: name || '未分類' })); });
  ctx.on('vendors', render);
  render();

  return { openNew: function (done) { open(null, done); } };
}
