// 商品表單：新增與修改共用。收銀頁刷到沒建檔的條碼、商品頁新增與編輯都用它。

import { validateProduct, parseAmount, findDuplicateBarcode, categoriesOf, makeInternalBarcode, isStarred, uid } from './core.js';
import { describePromo } from './promo.js';
import { $, $all, h, clear, toast, openDialog, closeDialog, confirmBox, isSubmitEnter } from './ui.js';

export function initProductForm(ctx) {
  const dlg = $('#dlgProduct');
  const fBarcode = $('#pfBarcode');
  const fName = $('#pfName');
  const fPrice = $('#pfPrice');
  const fStock = $('#pfStock');
  const fCategory = $('#pfCategory');
  const fStar = $('#pfStar');
  const fPromo = $('#pfPromo');
  const vendorBox = $('#pfVendors');
  const order = [fBarcode, fName, fPrice, fStock, fCategory];

  // 按了表單裡的「新增優惠」之後，記下當時已有的優惠；建好就自動選上新的那一個。
  let promosBeforeAdd = null;
  let editing = null;
  let onSaved = null;
  let saving = false;
  let stockAtOpen = '';   // 表單打開時庫存欄的內容，用來判斷使用者有沒有動過

  function setError(input, box, message) {
    box.textContent = message || '';
    box.hidden = !message;
    if (message) input.classList.add('invalid');
    else input.classList.remove('invalid');
  }

  function clearErrors() {
    setError(fBarcode, $('#pfBarcodeError'), '');
    setError(fName, $('#pfNameError'), '');
    setError(fPrice, $('#pfPriceError'), '');
    setError(fStock, $('#pfStockError'), '');
    $('#pfVendorsError').hidden = true;
    $all('input', vendorBox).forEach(function (input) { input.classList.remove('invalid'); });
  }

  // 每家公司一格專屬價。prices：{ 公司編號: 格子裡的內容 }。
  function renderVendors(prices) {
    clear(vendorBox);
    ctx.state.vendors.forEach(function (v) {
      const has = Object.prototype.hasOwnProperty.call(prices, v.id);
      const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '9', placeholder: '照牌價', dataset: { vendor: v.id } });
      input.value = has ? String(prices[v.id]) : '';
      vendorBox.appendChild(h('label', null, [h('span', { text: v.name }), input]));
    });
  }

  function vendorInput(id) {
    return $all('input', vendorBox).filter(function (input) { return input.getAttribute('data-vendor') === id; })[0] || null;
  }

  // 讀出各公司的專屬價，寫進 record；有填錯的回 false。表單沒列出來的公司（已刪除的）維持原樣。
  function readVendorPrices(record) {
    let ok = true;
    const prices = Object.assign({}, record.vendorPrices);
    $all('input', vendorBox).forEach(function (input) {
      const id = input.getAttribute('data-vendor');
      const typed = input.value.trim();
      const n = parseAmount(typed);
      if (typed === '') delete prices[id];
      else if (n === null) {
        setError(input, $('#pfVendorsError'), '專屬價請輸入 0 以上的整數，或留空');
        ok = false;
      } else prices[id] = n;
    });
    if (Object.keys(prices).length > 0) record.vendorPrices = prices;
    else delete record.vendorPrices;
    return ok;
  }

  function renderCategoryChips() {
    const box = $('#pfCats');
    clear(box);
    categoriesOf(ctx.state.products).forEach(function (c) {
      box.appendChild(h('button', {
        type: 'button', text: c,
        onclick: function () { fCategory.value = c; }
      }));
    });
  }

  // 選到的優惠沒有開啟時提醒一下，免得標記了卻以為結帳會自動算。
  function renderPromoNote() {
    const note = $('#pfPromoNote');
    const off = !!fPromo.value && fPromo.value !== ctx.state.activePromoId;
    note.textContent = off ? '這個優惠目前沒有開啟。到「更多 → 優惠」打勾，結帳才會計算。' : '';
    note.hidden = !off;
  }

  // 「優惠」欄：這個商品參加哪一個優惠。還沒建立任何優惠時，改顯示說明與「新增優惠」鍵。
  function renderPromoOptions(selectedId) {
    const promos = ctx.state.promos;
    clear(fPromo);
    fPromo.appendChild(h('option', { value: '', text: '不參加' }));
    promos.forEach(function (p) {
      const text = describePromo(p);
      fPromo.appendChild(h('option', { value: p.id, text: p.name === text ? p.name : p.name + '（' + text + '）' }));
    });
    fPromo.value = promos.some(function (p) { return p.id === selectedId; }) ? selectedId : '';
    fPromo.hidden = promos.length === 0;
    $('#pfPromoEmpty').hidden = promos.length > 0;
    renderPromoNote();
  }

  // options：{ product }（修改）或 { barcode, note, onSaved }（新增）
  function open(options) {
    const opts = options || {};
    promosBeforeAdd = null;
    editing = opts.product || null;
    onSaved = opts.onSaved || null;
    saving = false;
    clearErrors();
    $('#pfTitle').textContent = editing ? '修改商品' : '新增商品';
    $('#pfNote').textContent = opts.note || '';
    $('#pfNote').hidden = !opts.note;
    fBarcode.value = editing ? editing.barcode : (opts.barcode || '');
    fName.value = editing ? editing.name : '';
    fPrice.value = editing ? String(editing.price) : '';
    fStock.value = editing && editing.stock !== null && editing.stock !== undefined ? String(editing.stock) : '';
    stockAtOpen = fStock.value;
    renderVendors((editing && editing.vendorPrices) || {});
    fCategory.value = editing ? editing.category : '';
    fStar.checked = isStarred(editing);
    $('#pfDelete').hidden = !editing;
    $('#pfSave').disabled = false;
    renderCategoryChips();
    renderPromoOptions(editing ? editing.promoId : null);
    openDialog(dlg, editing ? null : fName);
  }

  // 掃描槍在表單開著時刷到的條碼一律進條碼欄。
  function setBarcode(code) {
    fBarcode.value = code;
    setError(fBarcode, $('#pfBarcodeError'), '');
  }

  async function save() {
    if (saving) return;
    clearErrors();
    const checked = validateProduct({
      barcode: fBarcode.value, name: fName.value, price: fPrice.value,
      category: fCategory.value, stock: fStock.value
    });
    setError(fName, $('#pfNameError'), checked.errors.name);
    setError(fPrice, $('#pfPriceError'), checked.errors.price);
    setError(fStock, $('#pfStockError'), checked.errors.stock);
    const dup = findDuplicateBarcode(ctx.state.products, checked.value.barcode, editing ? editing.id : null);
    if (dup) setError(fBarcode, $('#pfBarcodeError'), '這個條碼已經用在「' + dup.name + '」');
    const own = editing ? { vendorPrices: editing.vendorPrices } : {};
    const ownOk = readVendorPrices(own);
    if (!checked.ok || dup || !ownOk) return;

    saving = true;
    $('#pfSave').disabled = true;
    const now = Date.now();
    // 沒有任何優惠時「優惠」欄沒顯示，商品原本的標記就不去動它。
    const mark = ctx.state.promos.length > 0 ? { promoId: fPromo.value || null } : {};
    const record = editing
      ? Object.assign({}, editing, checked.value, mark, { updatedAt: now })
      : Object.assign({ id: uid(), createdAt: now, updatedAt: now }, checked.value, mark);
    delete record.vendorPrices;
    Object.assign(record, own);
    // 常用款：打勾就記 star: true；沒勾就不留這一項（別台同步後也會跟著拿掉）。
    if (fStar.checked) record.star = true;
    else delete record.star;
    // 修改時沒動庫存欄位：保留資料庫裡現在的數量。多台共用時，表單開著的期間別台可能剛賣掉幾個，
    // 不能把打開表單當時的舊數字存回去。
    const keepStock = !!editing && fStock.value.trim() === stockAtOpen;
    try {
      await ctx.store.putProduct(record, keepStock ? { keepStock: true } : undefined);
      await ctx.reloadProducts();
    } catch (e) {
      saving = false;
      $('#pfSave').disabled = false;
      toast('儲存失敗：' + e.message, 'error');
      return;
    }
    const done = onSaved;
    closeDialog(dlg);
    toast('已儲存「' + record.name + '」');
    if (done) done(record);
  }

  async function remove() {
    if (!editing) return;
    const target = editing;
    const yes = await confirmBox({
      title: '刪除「' + target.name + '」？',
      message: '商品會從清單移除。已經賣出的紀錄不受影響。',
      okText: '刪除',
      danger: true
    });
    if (!yes) return;
    try {
      await ctx.store.deleteProduct(target.id);
      await ctx.reloadProducts();
    } catch (e) {
      toast('刪除失敗：' + e.message, 'error');
      return;
    }
    closeDialog(dlg);
    toast('已刪除「' + target.name + '」');
  }

  async function generateBarcode() {
    let seq = await ctx.store.getMeta('barcodeSeq', 0);
    // 多台共用時把這台的編號放進條碼，兩台才不會產生同一個；沒連結是 0，和以前產生的一樣。
    const device = ctx.store.getSync();
    let code;
    do {
      seq += 1;
      code = makeInternalBarcode(seq, device ? device.no : 0);
    } while (findDuplicateBarcode(ctx.state.products, code, null));
    await ctx.store.setMeta('barcodeSeq', seq);
    setBarcode(code);
  }

  $('#pfSave').addEventListener('click', save);
  $('#pfCancel').addEventListener('click', function () { closeDialog(dlg); });
  $('#pfDelete').addEventListener('click', remove);
  $('#pfGen').addEventListener('click', generateBarcode);

  fPromo.addEventListener('change', renderPromoNote);

  // 直接在商品表單裡建優惠：優惠表單疊在上面，商品表單填到一半的內容不動。
  $('#pfPromoAdd').addEventListener('click', function () {
    promosBeforeAdd = ctx.state.promos.map(function (p) { return p.id; });
    ctx.promos.openNew();
  });

  // 直接在商品表單裡加公司：加好就多出它那一格，游標停在上面，接著打價錢。
  $('#pfVendorAdd').addEventListener('click', function () {
    ctx.vendors.openNew(function (v) {
      const input = vendorInput(v.id);
      if (input) input.focus();
    });
  });

  // 公司名單有變（別台也可能改）而表單還開著：重畫，打到一半的價錢留著，游標也放回正在打的那一格。
  ctx.on('vendors', function () {
    if (!dlg.open) return;
    const typed = Object.assign({}, editing && editing.vendorPrices);
    const at = document.activeElement ? document.activeElement.getAttribute('data-vendor') : null;
    $all('input', vendorBox).forEach(function (input) { typed[input.getAttribute('data-vendor')] = input.value; });
    renderVendors(typed);
    const typing = at ? vendorInput(at) : null;
    if (typing) typing.focus();
  });

  // 優惠有變（新增、修改、開關、刪除）而表單還開著：重畫選單；剛從這裡新增的那一個自動選上。
  ctx.on('promos', function () {
    if (!dlg.open) { promosBeforeAdd = null; return; }
    let selected = fPromo.value;
    if (promosBeforeAdd) {
      const before = promosBeforeAdd;
      const added = ctx.state.promos.filter(function (p) { return before.indexOf(p.id) < 0; });
      if (added.length === 1) selected = added[0].id;
      promosBeforeAdd = null;
    }
    renderPromoOptions(selected);
  });

  // Enter 跳到下一欄，最後一欄才存檔；避免在條碼欄按 Enter 就把還沒填完的表單送出。
  order.forEach(function (input, i) {
    input.addEventListener('keydown', function (e) {
      if (!isSubmitEnter(e)) return;
      e.preventDefault();
      if (i < order.length - 1) order[i + 1].focus();
      else save();
    });
  });

  dlg.addEventListener('close', function () {
    editing = null;
    onSaved = null;
  });

  return { open: open, setBarcode: setBarcode };
}
