// 商品頁：清單、搜尋、分類篩選、新增與修改、CSV 批次匯入。

import { searchProducts, categoriesOf, duplicateBarcodes, isStarred, vendorPrice, uid } from './core.js';
import { decodeCsvBytes, parseCsv, mapImportRows, productTemplateCsv } from './csv.js';
import { vendorMenu } from './view-vendors.js';
import { $, h, clear, money, priceTag, toast, openDialog, closeDialog, downloadFile } from './ui.js';

const MAX_ROWS = 500;
const MAX_ERRORS_SHOWN = 5;
const MAX_DUPS_SHOWN = 3;

function tracksStock(p) {
  return p.stock !== null && p.stock !== undefined;
}

function readBytes(file) {
  return new Promise(function (resolve, reject) {
    const reader = new FileReader();
    reader.onload = function () { resolve(new Uint8Array(reader.result)); };
    reader.onerror = function () { reject(reader.error || new Error('讀不到檔案')); };
    reader.readAsArrayBuffer(file);
  });
}

export function initProducts(ctx) {
  const search = $('#prodSearch');
  const fileInput = $('#prodImportFile');
  const dlgImport = $('#dlgImport');

  let cat = '';
  let pending = null;
  let importing = false;

  // ---------- 批發：看哪一家公司的專案價 ----------

  // 和收銀頁選的公司分開記：在這裡看別家的價錢，不會動到收銀頁排到一半的單。
  let vendorId = ctx.state.mode.vendorId;
  let checkoutVendorId = vendorId;
  const showVendorMenu = vendorMenu(ctx, $('#prodVendor'), function (id) {
    vendorId = id;
    render();
  });

  // 現在要看哪一家；零售、還沒選都是空白。
  function vendorNow() {
    return ctx.state.mode.wholesale ? vendorId : '';
  }

  // 收銀頁換了一家公司，這裡就跟著看那一家；收銀頁清空（出貨完）的時候不動。
  ctx.on('mode', function () {
    const chosen = ctx.state.mode.vendorId;
    if (chosen && chosen !== checkoutVendorId) vendorId = chosen;
    checkoutVendorId = chosen;
    render();
  });

  // 名單有變（別台也可能改）：看著的那家被刪掉了就回到「請選擇」。
  ctx.on('vendors', function () {
    if (!ctx.state.vendors.some(function (v) { return v.id === vendorId; })) vendorId = '';
    render();
  });

  // 價錢：選了公司，大字是這家實際用的價錢，前面標出是專案價還是牌價，下面小字對照。批發還沒選公司只有牌價，也標出來；零售不標。
  function pricesOf(p) {
    if (!ctx.state.mode.wholesale) return [h('span', { class: 'row-price num', text: money(p.price) })];
    if (!vendorNow()) return [h('span', { class: 'row-used' }, [priceTag('牌價'), h('b', { class: 'num', text: money(p.price) })])];
    const own = vendorPrice(p, vendorNow());
    return [
      h('span', { class: 'row-used' + (own === null ? '' : ' own') }, [
        priceTag(own === null ? '牌價' : '專案價'), h('b', { class: 'num', text: money(own === null ? p.price : own) })
      ]),
      h('span', { class: 'row-ref', text: own === null ? '沒設專案價' : '牌價 ' + money(p.price) })
    ];
  }

  // ---------- 清單 ----------

  // 多台合併之後，可能有兩個商品用了同一個條碼：提醒使用者處理。
  function renderDupNote(products) {
    const note = $('#prodDupNote');
    const dups = duplicateBarcodes(products);
    note.hidden = dups.length === 0;
    if (dups.length === 0) { note.textContent = ''; return; }
    const shown = dups.slice(0, MAX_DUPS_SHOWN).map(function (d) {
      return d.barcode + '（' + d.products.map(function (p) { return '「' + p.name + '」'; }).join('') + '）';
    });
    note.textContent = '有商品用了同一個條碼：' + shown.join('、') +
      (dups.length > MAX_DUPS_SHOWN ? '，另外還有 ' + (dups.length - MAX_DUPS_SHOWN) + ' 組' : '') +
      '。刷條碼時會用比較晚修改的那一個；請把多的刪掉，或改掉其中一個的條碼。';
  }

  function render() {
    const products = ctx.state.products;
    $('#prodWs').hidden = !ctx.state.mode.wholesale;
    showVendorMenu(vendorId, '請選擇');
    renderDupNote(products);
    const cats = categoriesOf(products);
    if (cat && cats.indexOf(cat) < 0) cat = '';

    const catBox = $('#prodCats');
    clear(catBox);
    if (cats.length > 0) {
      [''].concat(cats).forEach(function (c) {
        catBox.appendChild(h('button', {
          type: 'button', text: c || '全部', dataset: { cat: c },
          'aria-pressed': c === cat ? 'true' : 'false'
        }));
      });
    }

    const list = $('#prodList');
    const empty = $('#prodEmpty');
    clear(list);
    const promoById = {};
    ctx.state.promos.forEach(function (promo) { promoById[promo.id] = promo; });
    const found = searchProducts(products, search.value, cat);
    found.slice(0, MAX_ROWS).forEach(function (p) {
      const meta = [];
      if (p.barcode) meta.push(h('span', { class: 'row-code num', text: p.barcode }));
      if (p.category) meta.push(h('span', { class: 'row-cat', text: p.category }));
      // 優惠貼紙：這個商品參加哪個優惠；那個優惠沒開的時候是空心的。
      const promo = p.promoId && Object.prototype.hasOwnProperty.call(promoById, p.promoId) ? promoById[p.promoId] : null;
      if (promo) {
        meta.push(h('span', { class: 'row-promo' + (promo.id === ctx.state.activePromoId ? '' : ' off'), text: promo.name }));
      }
      const figures = pricesOf(p);
      if (tracksStock(p)) {
        figures.push(h('span', { class: 'row-stock' + (p.stock <= 0 ? ' out' : ''), text: '庫存 ' + p.stock }));
      }
      list.appendChild(h('li', { class: 'row', dataset: { id: p.id } }, [
        // 星號鍵：☆ 一般、★ 常用款（在「選商品」會排最前面）。點一下就切換，不用進編輯畫面。
        h('button', {
          type: 'button', class: 'row-fav',
          'aria-pressed': isStarred(p) ? 'true' : 'false',
          'aria-label': '常用款：' + p.name
        }),
        h('button', { type: 'button', class: 'row-main' }, [
          h('span', { class: 'row-text' }, [
            h('span', { class: 'row-name', text: p.name }),
            meta.length ? h('span', { class: 'row-meta' }, meta) : null
          ]),
          h('span', { class: 'row-figures' }, figures)
        ])
      ]));
    });
    if (found.length > MAX_ROWS) {
      list.appendChild(h('li', { class: 'rows-more', text: '還有 ' + (found.length - MAX_ROWS) + ' 項沒列出，請用搜尋縮小範圍。' }));
    }

    if (products.length === 0) {
      empty.textContent = '還沒有商品。點「新增商品」建第一筆，或在這一頁直接刷條碼；商品多的話可以用 CSV 一次匯入。';
    } else if (found.length === 0) {
      empty.textContent = '沒有符合的商品。';
    } else {
      empty.textContent = '';
    }
    empty.hidden = empty.textContent === '';
  }

  search.addEventListener('input', render);

  $('#prodCats').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    cat = btn.getAttribute('data-cat');
    render();
  });

  function productOf(id) {
    return ctx.state.products.filter(function (p) { return p.id === id; })[0];
  }

  // 點星號鍵：切換常用款。連點幾下就照順序一下一下存，每一下都算；存完清單會重畫。
  let starWork = Promise.resolve();
  function toggleStar(id) {
    starWork = starWork.then(async function () {
      const product = productOf(id);
      if (!product) return;
      try {
        await ctx.store.setProductStar(id, !isStarred(product), Date.now());
        await ctx.reloadProducts();
      } catch (e) {
        toast('儲存失敗：' + e.message, 'error');
        return;
      }
      // 清單重畫之後原本那顆鍵不在了：焦點放回同一個商品的星號鍵（用鍵盤操作才接得下去）。
      // 這段時間使用者已經去點別的地方就不搶。
      if (document.activeElement && document.activeElement !== document.body) return;
      const rows = $('#prodList').children;
      for (let n = 0; n < rows.length; n++) {
        if (rows[n].getAttribute('data-id') !== id) continue;
        const again = rows[n].querySelector('.row-fav');
        if (again) again.focus();
        break;
      }
    });
  }

  $('#prodList').addEventListener('click', function (e) {
    const rowEl = e.target.closest('.row');
    if (!rowEl) return;
    const id = rowEl.getAttribute('data-id');
    if (e.target.closest('.row-fav')) {
      toggleStar(id);
      return;
    }
    const product = productOf(id);
    if (product) ctx.productForm.open({ product: product, vendorId: vendorNow() });
  });

  $('#btnProdAdd').addEventListener('click', function () { ctx.productForm.open({ vendorId: vendorNow() }); });

  // 在商品頁刷條碼：已建檔就開來修改，沒建檔就開新增表單。
  function handleScan(code) {
    const product = ctx.findByBarcode(code);
    if (product) ctx.productForm.open({ product: product, vendorId: vendorNow() });
    else ctx.productForm.open({ barcode: code, note: '條碼 ' + code + ' 還沒建檔。', vendorId: vendorNow() });
  }

  // ---------- CSV 匯入 ----------

  $('#btnProdImport').addEventListener('click', function () { fileInput.click(); });

  $('#btnProdTemplate').addEventListener('click', function () {
    downloadFile('商品匯入範本.csv', productTemplateCsv(), 'text/csv;charset=utf-8');
  });

  fileInput.addEventListener('change', async function () {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';   // 清掉選取，下次選同一個檔也會觸發
    if (!file) return;
    let result;
    try {
      result = mapImportRows(parseCsv(decodeCsvBytes(await readBytes(file))), ctx.state.products, ctx.state.promos);
    } catch (e) {
      toast('讀不到這個檔案：' + e.message, 'error');
      return;
    }
    showImport(file.name, result);
  });

  function showImport(fileName, result) {
    pending = result.fatal ? null : result;
    importing = false;
    const addCount = result.toAdd.length;
    const updateCount = result.toUpdate.length;
    $('#importFile').textContent = fileName;

    const errorBox = $('#importErrors');
    const head = $('#importErrorsHead');
    const hint = $('#importHint');
    clear(errorBox);
    head.hidden = true;
    hint.hidden = true;

    if (result.fatal) {
      $('#importSummary').textContent = result.errors[0].reason;
      hint.textContent = '第一列必須是欄位名稱，至少要有「品名」和「牌價」。可以先下載匯入範本來填。';
      hint.hidden = false;
    } else {
      $('#importSummary').textContent = '將新增 ' + addCount + ' 項、更新 ' + updateCount + ' 項。';
      if (result.errors.length > 0) {
        head.textContent = '有 ' + result.errors.length + ' 列有問題，不會匯入：';
        head.hidden = false;
        result.errors.slice(0, MAX_ERRORS_SHOWN).forEach(function (err) {
          errorBox.appendChild(h('li', { text: '第 ' + err.line + ' 列：' + err.reason }));
        });
        if (result.errors.length > MAX_ERRORS_SHOWN) {
          hint.textContent = '另外還有 ' + (result.errors.length - MAX_ERRORS_SHOWN) + ' 列有問題沒列出。';
          hint.hidden = false;
        }
      }
    }
    $('#btnImportOk').disabled = result.fatal || addCount + updateCount === 0;
    openDialog(dlgImport);
  }

  $('#btnImportCancel').addEventListener('click', function () { closeDialog(dlgImport); });

  $('#btnImportOk').addEventListener('click', async function () {
    if (!pending || importing) return;
    importing = true;
    $('#btnImportOk').disabled = true;
    const now = Date.now();
    const records = pending.toAdd.map(function (value) {
      return Object.assign({ id: uid(), createdAt: now, updatedAt: now }, value);
    }).concat(pending.toUpdate.map(function (p) {
      return Object.assign({}, p, { updatedAt: now });
    }));
    const summary = '已匯入：新增 ' + pending.toAdd.length + ' 項、更新 ' + pending.toUpdate.length + ' 項';
    try {
      await ctx.store.putProducts(records);
      await ctx.reloadProducts();
    } catch (e) {
      importing = false;
      $('#btnImportOk').disabled = false;
      toast('匯入失敗：' + e.message, 'error');
      return;
    }
    closeDialog(dlgImport);
    toast(summary);
  });

  dlgImport.addEventListener('close', function () { pending = null; });

  ctx.on('products', render);
  ctx.on('promos', render);
  render();

  return { show: render, handleScan: handleScan };
}
