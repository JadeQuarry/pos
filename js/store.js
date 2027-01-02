// 資料層：把商品、銷售、設定存進裝置上的 IndexedDB。
// 結帳與作廢各自在單一交易內完成，不會只寫一半。
//
// 多台共用：連結之後（setSync），每次寫入順便在 meta 記下「這份資料還沒上傳」（dirty:種類:編號），
// 別台傳來的資料由 applyRemote 套用。沒連結時這些都不會發生，行為和以前相同。

import { buildSale, settleNext, stageOf, stockChanges, dayKey, madeBy, uid, isWholesale, isReturn, isSettled, isDay, soldAt, editedNo, editBlock, shipDayLog, cleanDeviceName, cleanArea } from './core.js';
import { priceCart, isPromo } from './promo.js';
import { isProductRecord, isSaleRecord } from './csv.js';
import {
  productDoc, stockDoc, saleDoc, promoDoc, settingDoc, tombDoc, isDoc, stockAfter, voidedEntry, backEntries, leftItems, laterSettle, laterShipDay, saleStamp, isVendorKey, isVendorValue,
  cashierMaySend
} from './sync-core.js';

const STORE_NAMES = ['products', 'sales', 'meta'];

// 各台共用的設定；其餘設定（音效、自動對焦、定位）各台自己管。
// shopName（店名）從 1.4.4 起畫面上不再顯示、也沒有地方可以改；留在這裡是因為還沒更新的裝置可能送來，
// 收下放著就好，不要當成看不懂的資料。
const SHARED_SETTINGS = ['activePromo', 'shopName', 'productOrder'];

// 公司名單也當成各台共用的設定，一家公司一份（vendor:<編號>）：兩台同時各加一個也不會互相蓋掉。
function isShared(key) {
  return SHARED_SETTINGS.indexOf(key) >= 0 || isVendorKey(key);
}

// 權限是「收銀」的裝置不能做的事，在資料層也擋一次：萬一哪個畫面漏了把按鍵收起來，也不會寫進去。
const ADMIN_ONLY = ['putProduct', 'putProducts', 'setProductStar', 'deleteProduct', 'voidSale', 'replaceSale', 'settleSale', 'setShipDay', 'saveVendor', 'savePromo', 'deletePromo', 'setActivePromo', 'importAll'];

// 重算這張清單的金額。批發不套用優惠，也沒有折讓；折讓比總額多、不是整數的不存。
function priced(input, ws) {
  const pricing = priceCart(input.cart, ws ? null : input.promo || null, input.markedIds || {}, ws ? 0 : input.cut || 0);
  if (input.cut && pricing.cut !== input.cut) throw new Error('折讓的金額不對');
  return pricing;
}

function denied() {
  return new Error('這台的權限是「收銀」，不能做這件事');
}

// 「選商品」的排列順序（productOrder）：商品編號的清單。別台傳來的要長這樣才收。
function isOrder(value) {
  return Array.isArray(value) && value.length <= 5000 && value.every(function (id) {
    return typeof id === 'string' && id.length >= 1 && id.length <= 100;
  });
}

function request(req) {
  return new Promise(function (resolve, reject) {
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
}

function done(tx) {
  return new Promise(function (resolve, reject) {
    tx.oncomplete = function () { resolve(); };
    tx.onerror = function () { reject(tx.error); };
    tx.onabort = function () { reject(tx.error || new Error('資料庫交易中止')); };
  });
}

// 改過的單排在原單旁邊：照最早那一張的時間，一樣就照存下來的先後。
function byTime(a, b) {
  return soldAt(a) - soldAt(b) || a.time - b.time;
}

function tracksStock(product) {
  return product && product.stock !== null && product.stock !== undefined;
}

function byCreated(a, b) {
  return (a.createdAt || 0) - (b.createdAt || 0);
}

// 一份資料的修改時間。
function stamp(record) {
  return record.updatedAt || record.createdAt || 1;
}

function prefixRange(prefix) {
  return IDBKeyRange.bound(prefix, prefix + '\uffff');
}

// 優惠清單整份存在 meta 的 promos；讀出來時把形狀不對的濾掉。
function promosFrom(row) {
  const list = row && Array.isArray(row.value) ? row.value.filter(isPromo) : [];
  return list.sort(byCreated);
}

export function openStore(name, idb) {
  const factory = idb || (typeof indexedDB !== 'undefined' ? indexedDB : null);
  return new Promise(function (resolve, reject) {
    if (!factory) { reject(new Error('這個瀏覽器不支援本機資料庫')); return; }
    const req = factory.open(name || 'pos-db', 1);
    req.onupgradeneeded = function () {
      const db = req.result;
      if (!db.objectStoreNames.contains('products')) {
        db.createObjectStore('products', { keyPath: 'id' }).createIndex('barcode', 'barcode', { unique: false });
      }
      if (!db.objectStoreNames.contains('sales')) {
        const sales = db.createObjectStore('sales', { keyPath: 'id' });
        sales.createIndex('day', 'day', { unique: false });
        sales.createIndex('time', 'time', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = function () { resolve(makeStore(req.result)); };
    req.onerror = function () { reject(req.error); };
  });
}

function makeStore(db) {
  // 之後若有新版要升級資料庫，讓舊分頁先放手。
  db.onversionchange = function () { db.close(); };

  let syncDevice = null;         // { no, code }：有值表示這台已連結
  let cashier = false;           // 這台的權限是「收銀」
  let touched = false;           // 這次寫入有沒有記下待上傳的資料
  const changeListeners = [];

  // 在單一讀寫交易內執行 work；work 丟出錯誤時整筆取消。
  async function write(work) {
    const tx = db.transaction(STORE_NAMES, 'readwrite');
    const finished = done(tx);
    let result;
    try {
      result = await work(tx);
    } catch (e) {
      touched = false;
      finished.catch(function () {});
      try { tx.abort(); } catch (ignore) { /* 交易已結束 */ }
      throw e;
    }
    await finished;
    if (touched) {
      touched = false;
      changeListeners.forEach(function (fn) {
        try { fn(); } catch (ignore) { /* 通知失敗不影響已經寫好的資料 */ }
      });
    }
    return result;
  }

  function readAll(storeName) {
    return request(db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
  }

  // 記下「這份資料還沒上傳」。沒連結時什麼都不做。
  function mark(tx, kind, id, at) {
    if (!syncDevice) return;
    tx.objectStore('meta').put({ key: 'dirty:' + kind + ':' + id, value: at });
    touched = true;
  }

  async function metaValue(tx, key) {
    const row = await request(tx.objectStore('meta').get(key));
    return row ? row.value : undefined;
  }

  // 這台結帳（sign −1）或作廢（sign ＋1）時改庫存；at 是發生的時間。退貨單的數量是負的，剛好反過來。
  // 沒連結：直接加減。連結後：只有發生在「最後一次盤點」之後的才算——和套用別台資料時是同一條規則，
  // 這樣就算某一台的時鐘比較快，各台算出來的庫存還是一樣。
  async function applyStock(tx, items, sign, at) {
    const products = tx.objectStore('products');
    const changes = stockChanges(items, sign);
    for (let i = 0; i < changes.length; i++) {
      const product = await request(products.get(changes[i].productId));
      if (!tracksStock(product)) continue;
      if (syncDevice) {
        const stock = await metaValue(tx, 'stock:' + product.id);
        if (stock && stock.base !== null && stock.base !== undefined && !(at > stock.baseAt)) continue;
      }
      product.stock += changes[i].delta;
      products.put(product);
    }
  }

  // 寫入一個商品。options.keepStock：表單沒動庫存欄位，保留資料庫裡現在的數量。
  // 連結後：新商品或庫存數字被改過，就記成「最後一次填的庫存」，另外上傳。
  async function saveProduct(tx, product, options) {
    const products = tx.objectStore('products');
    const keep = !!(options && options.keepStock);
    let row = product;
    if (keep || syncDevice) {
      const old = await request(products.get(product.id));
      if (keep && old) row = Object.assign({}, product, { stock: old.stock });
      if (syncDevice) {
        const at = stamp(row);
        const next = row.stock === undefined ? null : row.stock;
        const before = old && old.stock !== undefined ? old.stock : null;
        if (!old || (!keep && before !== next)) {
          tx.objectStore('meta').put({ key: 'stock:' + row.id, value: { base: next, baseAt: at } });
          mark(tx, 'stock', row.id, at);
        }
        mark(tx, 'product', row.id, at);
      }
    }
    products.put(row);
    return row;
  }

  // 「sync:voided」：作廢過的交易，以及 1.8.0 在出貨單裡退的貨，重算庫存時用（見 sync-core.js 的 backEntries）。
  async function rebuildVoided(tx) {
    const sales = await request(tx.objectStore('sales').getAll());
    const voided = [];
    sales.forEach(function (s) { backEntries(s).forEach(function (e) { voided.push(e); }); });
    tx.objectStore('meta').put({ key: 'sync:voided', value: voided });
    return sales;
  }

  // 這台剛作廢的那一筆：清單裡換成最新的。
  async function keepBack(tx, sale) {
    if (!syncDevice) return;
    const list = ((await metaValue(tx, 'sync:voided')) || []).filter(function (e) { return e.id !== sale.id; });
    tx.objectStore('meta').put({ key: 'sync:voided', value: list.concat(backEntries(sale)) });
  }

  // 作廢一筆交易：放回庫存、記下待上傳。
  async function voidIn(tx, sale, time) {
    sale.voided = true;
    sale.voidedAt = time;
    tx.objectStore('sales').put(sale);
    await applyStock(tx, leftItems(sale), 1, time);
    await keepBack(tx, sale);
    mark(tx, 'sale', sale.id, saleStamp(sale));
  }

  // 有沒有還沒上傳（dirty）或雲端不收、先留著（held）的記號。
  async function waitingUp(tx, id) {
    return (await metaValue(tx, 'dirty:sale:' + id)) !== undefined || (await metaValue(tx, 'held:sale:' + id)) !== undefined;
  }

  // 收銀時從雲端收到的交易（brief：欄位不全）拿掉。自己開的是完整的，不會動到。
  async function dropBrief(tx) {
    const sales = tx.objectStore('sales');
    (await request(sales.getAll())).forEach(function (s) { if (s.brief) sales.delete(s.id); });
  }

  const api = {
    getAllProducts: function () {
      return readAll('products');
    },

    putProduct: function (product, options) {
      return write(function (tx) {
        // 沒連結、也不用保留庫存：和以前一樣直接寫入。
        if (!syncDevice && !(options && options.keepStock)) {
          tx.objectStore('products').put(product);
          return product;
        }
        return saveProduct(tx, product, options);
      });
    },

    putProducts: function (list) {
      return write(async function (tx) {
        if (!syncDevice) {
          const products = tx.objectStore('products');
          list.forEach(function (p) { products.put(p); });
          return;
        }
        for (let i = 0; i < list.length; i++) await saveProduct(tx, list[i]);
      });
    },

    // 只改「常用款」這一項（在商品清單點星號時用）：讀出資料庫裡現在的商品，改完存回去。
    // 其他欄位、庫存都照現在的，不會把畫面上比較舊的內容存回去。商品已經不在了（剛被刪掉）回 null。
    setProductStar: function (id, starred, time) {
      return write(async function (tx) {
        const old = await request(tx.objectStore('products').get(id));
        if (!old) return null;
        const next = Object.assign({}, old, { updatedAt: time });
        if (starred) next.star = true;
        else delete next.star;
        return saveProduct(tx, next);
      });
    },

    deleteProduct: function (id, time) {
      return write(function (tx) {
        tx.objectStore('products').delete(id);
        if (syncDevice) {
          const at = time || Date.now();
          tx.objectStore('meta').put({ key: 'tomb:product:' + id, value: at });
          mark(tx, 'product', id, at);
        }
      });
    },

    // 配發當日流水號、寫入交易、扣庫存，三件事同進同退。
    // input.wholesale：批發才有，內容見 core.js 的 buildSale；批發不套用優惠。退貨單的數量是負的，扣庫存就變成加回去。
    // input：{ cart, payMethod, paid, time, promo, markedIds, cut, loc, deviceName }（deviceName：這台當下的名稱，記下是哪一台結帳的）
    // cut：結帳時另外減多少（可省略），只有零售可以用。
    // promo 是目前開著的優惠（沒有就省略），markedIds 是標記了它的商品編號；折扣在這裡重算，不信任畫面傳來的金額。
    createSale: function (input) {
      // 收銀只能零售，也不能自己打金額（自訂品項、改過的單價）；折讓可以（cut）。
      if (cashier && (input.wholesale || input.cart.lines.some(function (l) { return !l.productId || l.fixed; }))) return Promise.reject(denied());
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        const seqKey = 'seq:' + dayKey(input.time);
        const row = await request(meta.get(seqKey));
        const seq = (row ? row.value : 0) + 1;
        const cart = input.cart;
        const pricing = cart && Array.isArray(cart.lines) ? priced(input, !!input.wholesale) : null;
        const sale = buildSale({
          id: uid(), cart: cart, payMethod: input.payMethod, paid: input.paid, time: input.time, seq: seq,
          code: syncDevice ? syncDevice.code : '',
          pricing: pricing, loc: input.loc || null,
          deviceName: input.deviceName, wholesale: input.wholesale || null
        });
        meta.put({ key: seqKey, value: seq });
        tx.objectStore('sales').put(sale);
        await applyStock(tx, sale.items, -1, sale.time);
        mark(tx, 'sale', sale.id, saleStamp(sale));
        return sale;
      });
    },

    voidSale: function (id, time) {
      return write(async function (tx) {
        const sales = tx.objectStore('sales');
        const sale = await request(sales.get(id));
        if (!sale) throw new Error('找不到這筆交易');
        if (sale.voided) return sale;
        await voidIn(tx, sale, time);
        return sale;
      });
    },

    // 修改一筆交易的內容：原單作廢、存成新的一筆，同一筆交易內完成，失敗就都不動。回傳新的那一筆。
    // input：{ cart, payMethod, paid, time, promo, markedIds, cut 折讓（沒有寫就是沒有折讓）, stage 批發的狀態（沒有寫就照原單）, by 是哪一台改的 }。
    // 公司、出貨或退貨、日期、結帳裝置、位置都照原單；營業額留在原本那一天（見 core.js 的「修改交易」）。
    replaceSale: function (id, input) {
      return write(async function (tx) {
        const sales = tx.objectStore('sales');
        const old = await request(sales.get(id));
        if (!old) throw new Error('找不到這筆交易');
        const block = editBlock(old);
        if (block) throw new Error(block);
        const ws = isWholesale(old);
        const time = Math.max(input.time, old.time + 1);   // 這台的時鐘比較慢時，也要排在原單後面
        const sale = buildSale({
          id: uid(), cart: input.cart, payMethod: input.payMethod, paid: input.paid, time: time, seq: 0,
          pricing: priced(input, ws), loc: old.loc,
          deviceName: old.deviceName, wholesale: ws ? Object.assign({ isReturn: isReturn(old) }, old.wholesale) : null
        });
        sale.no = editedNo(old.no);
        sale.day = old.day;
        sale.from = { id: old.id, no: old.no, time: soldAt(old), at: time, by: cleanDeviceName(input.by) };
        if (ws) {
          sale.wholesale = old.wholesale;
          // 金額沒變、本來就結清的，結清時間留著原本的。
          const stage = input.stage || stageOf(old);
          sale.settle = settleNext(sale, stage, stage === 'paid' && isSettled(old) && old.total === sale.total ? old.settle.paidAt : time);
        }
        await voidIn(tx, old, time);
        sales.put(sale);
        await applyStock(tx, sale.items, -1, time);
        mark(tx, 'sale', sale.id, saleStamp(sale));
        return sale;
      });
    },

    // 改批發的出貨日、退貨日：不影響金額和庫存，直接改，記下什麼時候、哪一台改的。
    setShipDay: function (id, day, time, by) {
      return write(async function (tx) {
        const sales = tx.objectStore('sales');
        const sale = await request(sales.get(id));
        if (!sale || !isWholesale(sale)) throw new Error('找不到這筆批發紀錄');
        if (sale.voided) throw new Error('這筆已經作廢');
        if (!isDay(day)) throw new Error('請填日期');
        const was = sale.wholesale.shipDay;
        if (day === was) return sale;
        const days = shipDayLog(sale);
        // 一定比上一次改的晚：這台的時鐘比別台慢時，各台還是會採用這一次。
        const at = Math.max(time, days.length > 0 ? days[days.length - 1].at + 1 : 1);
        sale.wholesale = Object.assign({}, sale.wholesale, { shipDay: day, days: days.concat([{ at: at, by: cleanDeviceName(by), from: was, to: day }]) });
        sales.put(sale);
        mark(tx, 'sale', sale.id, saleStamp(sale));
        return sale;
      });
    },

    // 批發改狀態（stage 見 core.js 的 stagesOf）。作廢的不能改。
    // from：畫面上看到的狀態。畫面還沒換新、別台其實已經結清的，不讓它不知不覺被改回來。
    settleSale: function (id, stage, time, from) {
      return write(async function (tx) {
        const sales = tx.objectStore('sales');
        const sale = await request(sales.get(id));
        if (!sale || !isWholesale(sale)) throw new Error('找不到這筆批發紀錄');
        if (sale.voided) throw new Error('這筆已經作廢');
        if (from && from !== 'paid' && stage !== 'paid' && stageOf(sale) === 'paid') throw new Error('這筆已經在別的地方結清了');
        const next = settleNext(sale, stage, time);
        if (next === sale.settle) return sale;
        sale.settle = next;
        sales.put(sale);
        mark(tx, 'sale', sale.id, saleStamp(sale));
        return sale;
      });
    },

    // ---------- 公司名單 ----------

    // [{ id, name, area }]，照名稱的筆劃排；刪掉的不列。
    getVendors: function () {
      return request(db.transaction('meta', 'readonly').objectStore('meta').getAll(prefixRange('vendor:'))).then(function (rows) {
        return rows.filter(function (r) { return isVendorValue(r.value) && !r.value.gone; }).map(function (r) {
          return { id: r.key.slice(7), name: r.value.name, area: cleanArea(r.value.area) };
        }).sort(function (a, b) { return a.name.localeCompare(b.name, 'zh-Hant') || (a.id < b.id ? -1 : 1); });
      });
    },

    // 新增一家公司，或改名稱、地區，或刪除（gone）。以前的紀錄留著當時的名稱，不受影響。
    saveVendor: function (vendor, time) {
      return write(async function (tx) {
        const key = 'vendor:' + vendor.id;
        const value = { name: vendor.name };
        if (vendor.area) value.area = vendor.area;
        if (vendor.gone) value.gone = true;
        if (!isVendorKey(key) || !isVendorValue(value) || cleanArea(value.area) !== (value.area || '')) throw new Error('公司資料不正確');
        const meta = tx.objectStore('meta');
        meta.put({ key: key, value: value });
        const at = Math.max(time || Date.now(), ((await metaValue(tx, 'at:' + key)) || 0) + 1);
        if (syncDevice) {
          meta.put({ key: 'at:' + key, value: at });
          mark(tx, 'setting', key, at);
        }
      });
    },

    getSalesByDay: function (day) {
      const index = db.transaction('sales', 'readonly').objectStore('sales').index('day');
      return request(index.getAll(IDBKeyRange.only(day))).then(function (list) {
        return list.filter(function (s) { return !cashier || !isWholesale(s); }).sort(byTime);
      });
    },

    getSalesInRange: function (fromDay, toDay) {
      const index = db.transaction('sales', 'readonly').objectStore('sales').index('day');
      return request(index.getAll(IDBKeyRange.bound(fromDay, toDay))).then(function (list) { return list.sort(byTime); });
    },

    getAllSales: function () {
      return readAll('sales').then(function (list) { return list.sort(byTime); });
    },

    getSale: function (id) {
      return request(db.transaction('sales', 'readonly').objectStore('sales').get(id));
    },

    // 交易筆數（含作廢）。
    // 這台有幾筆「最後時間（作廢時間，沒作廢就是交易時間）在 floor 以前（含）」的交易。floor 是 0 就是 0 筆。
    countSalesUpTo: function (floor) {
      if (!Number.isInteger(floor) || floor <= 0) return Promise.resolve(0);
      return readAll('sales').then(function (rows) {
        return rows.filter(function (s) { return saleStamp(s) <= floor; }).length;
      });
    },

    countSales: function () {
      return request(db.transaction('sales', 'readonly').objectStore('sales').index('day').count());
    },

    getMeta: function (key, fallback) {
      return request(db.transaction('meta', 'readonly').objectStore('meta').get(key)).then(function (row) {
        return row ? row.value : fallback;
      });
    },

    // time：共用的設定（店名）要記下是什麼時候改的，各台才知道誰比較新。
    setMeta: function (key, value, time) {
      if (cashier && isShared(key)) return Promise.reject(denied());
      return write(function (tx) {
        const meta = tx.objectStore('meta');
        meta.put({ key: key, value: value });
        if (syncDevice && SHARED_SETTINGS.indexOf(key) >= 0) {
          const at = time || Date.now();
          meta.put({ key: 'at:' + key, value: at });
          mark(tx, 'setting', key, at);
        }
      });
    },

    // ---------- 優惠 ----------

    getPromos: function () {
      return request(db.transaction('meta', 'readonly').objectStore('meta').get('promos')).then(promosFrom);
    },

    // 新增，或取代同編號的優惠。
    savePromo: function (promo) {
      return write(async function (tx) {
        if (!isPromo(promo)) throw new Error('優惠資料不正確');
        const meta = tx.objectStore('meta');
        const list = promosFrom(await request(meta.get('promos')));
        const next = list.filter(function (p) { return p.id !== promo.id; }).concat([promo]).sort(byCreated);
        meta.put({ key: 'promos', value: next });
        mark(tx, 'promo', promo.id, stamp(promo));
        return promo;
      });
    },

    // 刪除優惠：原本開著就關掉，商品上指向它的標記一併清掉。同一筆交易內完成。
    deletePromo: function (id, time) {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        const at = time || Date.now();
        const list = promosFrom(await request(meta.get('promos')));
        meta.put({ key: 'promos', value: list.filter(function (p) { return p.id !== id; }) });
        if (syncDevice) {
          meta.put({ key: 'tomb:promo:' + id, value: at });
          mark(tx, 'promo', id, at);
        }
        const active = await request(meta.get('activePromo'));
        if (active && active.value === id) {
          meta.put({ key: 'activePromo', value: null });
          if (syncDevice) {
            meta.put({ key: 'at:activePromo', value: at });
            mark(tx, 'setting', 'activePromo', at);
          }
        }
        const products = tx.objectStore('products');
        const all = await request(products.getAll());
        all.forEach(function (p) {
          if (p.promoId === id) {
            p.promoId = null;
            if (syncDevice) {
              p.updatedAt = at;
              mark(tx, 'product', p.id, at);
            }
            products.put(p);
          }
        });
      });
    },

    // 目前開著的優惠編號；沒開，或那個優惠已經不在了，回 null。
    getActivePromoId: function () {
      const meta = db.transaction('meta', 'readonly').objectStore('meta');
      return Promise.all([request(meta.get('activePromo')), request(meta.get('promos'))]).then(function (rows) {
        const id = rows[0] ? rows[0].value : null;
        if (!id) return null;
        return promosFrom(rows[1]).some(function (p) { return p.id === id; }) ? id : null;
      });
    },

    // 開啟某個優惠（一次只開一個）；傳 null 為全部關掉。
    setActivePromo: function (id, time) {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        if (id !== null) {
          const list = promosFrom(await request(meta.get('promos')));
          if (!list.some(function (p) { return p.id === id; })) throw new Error('找不到這個優惠');
        }
        meta.put({ key: 'activePromo', value: id });
        if (syncDevice) {
          const at = time || Date.now();
          meta.put({ key: 'at:activePromo', value: at });
          mark(tx, 'setting', 'activePromo', at);
        }
      });
    },

    // 備份用：不含待上傳的紀錄與同步進度（那些只對這台裝置有意義）。
    exportAll: async function () {
      return {
        products: await readAll('products'),
        sales: (await api.getAllSales()),
        meta: (await readAll('meta')).filter(function (m) { return !/^(dirty|sync|held):/.test(m.key); })
      };
    },

    // 整份取代：先清空再寫入，同一筆交易，失敗就維持原狀。
    importAll: function (data) {
      return write(function (tx) {
        STORE_NAMES.forEach(function (n) { tx.objectStore(n).clear(); });
        (data.products || []).forEach(function (p) { tx.objectStore('products').put(p); });
        (data.sales || []).forEach(function (s) { tx.objectStore('sales').put(s); });
        (data.meta || []).forEach(function (m) { tx.objectStore('meta').put(m); });
      });
    },

    clearAll: function () {
      return write(function (tx) {
        STORE_NAMES.forEach(function (n) { tx.objectStore(n).clear(); });
      });
    },

    // ---------- 多台共用 ----------

    // 連結時選「取代」：清掉各台共用的資料（商品、交易、優惠、店名）與同步用的紀錄，換成雲端的。
    // 這台自己的設定、當日流水號、條碼序號留著——流水號接著編，才不會和這台以前開過的單號重複。
    clearShared: function () {
      return write(function (tx) {
        tx.objectStore('products').clear();
        tx.objectStore('sales').clear();
        const meta = tx.objectStore('meta');
        ['promos', 'trimmed'].concat(SHARED_SETTINGS).forEach(function (key) { meta.delete(key); });
        ['dirty:', 'held:', 'sync:', 'stock:', 'tomb:', 'at:', 'vendor:'].forEach(function (prefix) { meta.delete(prefixRange(prefix)); });
      });
    },

    // device：{ no, code }；傳 null 表示沒連結。
    setSync: function (device) {
      syncDevice = device && device.code ? { no: device.no, code: device.code } : null;
    },

    // 這台的權限：'cashier' 是收銀，其他都當成管理（沒連結的也是）。
    setRole: function (role) {
      cashier = role === 'cashier';
    },

    isCashier: function () {
      return cashier;
    },

    // 這台的權限變成「收銀」：把不該留在這台的清掉，之後從頭再收一次雲端給收銀的資料。
    // · 商品的專案價、公司名單：拿掉。
    // · 還沒上傳的修改（商品、庫存、優惠、設定）：雲端不收了，這台的版本丟掉，回傳丟掉幾項（重收時會換成雲端的）。
    // · 庫存：拿掉，收銀不用知道。
    // · 交易：只留這台自己今天的、以及還沒上傳的；其他的拿掉（別台今天的零售，重收時雲端會再給一份）。
    // · 還沒上傳、雲端又不收的交易（批發、作廢過的、有自訂品項的）：不能丟，記成 held 先留著，改回管理時補傳。
    // all：剛連結的裝置，這台的商品、優惠、設定都不是雲端來的，全部清掉。code：這台的代號，用來認哪些是自己開的單。
    toCashier: function (options) {
      const opts = options || {};
      return write(async function (tx) {
        const products = tx.objectStore('products');
        const sales = tx.objectStore('sales');
        const meta = tx.objectStore('meta');
        let lost = 0;
        if (opts.all) {
          products.clear();
          ['promos'].concat(SHARED_SETTINGS).forEach(function (key) { meta.delete(key); });
          ['tomb:', 'at:'].forEach(function (prefix) { meta.delete(prefixRange(prefix)); });
        }
        const dirty = await request(meta.getAllKeys(prefixRange('dirty:')));
        for (let n = 0; n < dirty.length; n++) {
          const rest = dirty[n].slice(6);
          const cut = rest.indexOf(':');
          const kind = rest.slice(0, cut);
          const id = rest.slice(cut + 1);
          if (kind === 'sale') continue;
          meta.delete(dirty[n]);
          lost += 1;
          if (kind === 'product') {
            products.delete(id);
            meta.delete('tomb:product:' + id);
          } else if (kind === 'promo') {
            const list = promosFrom(await request(meta.get('promos')));
            meta.put({ key: 'promos', value: list.filter(function (p) { return p.id !== id; }) });
            meta.delete('tomb:promo:' + id);
          } else if (kind === 'setting') {
            meta.delete(id);
            meta.delete('at:' + id);
          }
        }
        meta.delete(prefixRange('stock:'));
        meta.delete(prefixRange('vendor:'));
        meta.delete(prefixRange('at:vendor:'));
        (await request(products.getAll())).forEach(function (p) {
          delete p.vendorPrices;
          p.stock = null;
          products.put(p);
        });
        const list = await request(sales.getAll());
        for (let n = 0; n < list.length; n++) {
          const s = list[n];
          if (await waitingUp(tx, s.id)) {
            if (cashierMaySend(s)) continue;
            const at = await metaValue(tx, 'dirty:sale:' + s.id);
            if (at !== undefined) meta.put({ key: 'held:sale:' + s.id, value: at });
            meta.delete('dirty:sale:' + s.id);
            continue;
          }
          if (!opts.all && !(s.day === opts.today && !isWholesale(s) && madeBy(s, opts.code || ''))) sales.delete(s.id);
        }
        await rebuildVoided(tx);
        meta.put({ key: 'trimmed', value: true });
        meta.put({ key: 'sync:cursor', value: 0 });
        return lost;
      });
    },

    // 從「收銀」變回「管理」：準備從頭收一次完整的資料。這台的商品少了專案價和庫存，時間改成最早，
    // 雲端的版本一定會蓋過來；先前留著沒上傳的交易排回去補傳。
    toAdmin: function () {
      return write(async function (tx) {
        const products = tx.objectStore('products');
        const meta = tx.objectStore('meta');
        (await request(products.getAll())).forEach(function (p) {
          p.updatedAt = 1;
          products.put(p);
        });
        const held = await request(meta.getAll(prefixRange('held:')));
        held.forEach(function (row) {
          meta.put({ key: 'dirty:' + row.key.slice(5), value: row.value });
          meta.delete(row.key);
        });
        await dropBrief(tx);       // 換成完整的
        await rebuildVoided(tx);   // 庫存要從頭算，作廢的清單先對好
        meta.delete('trimmed');
        meta.put({ key: 'sync:cursor', value: 0 });
      });
    },

    // 收銀裝置：今天以前、已經上傳的交易拿掉（雲端有）。回傳拿掉幾筆。
    trimSales: function (today) {
      return write(async function (tx) {
        const old = await request(tx.objectStore('sales').index('day').getAll(IDBKeyRange.upperBound(today, true)));
        let count = 0;
        for (let n = 0; n < old.length; n++) {
          if (await waitingUp(tx, old[n].id)) continue;
          tx.objectStore('sales').delete(old[n].id);
          count += 1;
        }
        return count;
      });
    },

    // 雲端不收的那幾筆：先留在這台，不再一直重送。
    holdDirty: function (entries) {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        for (let n = 0; n < entries.length; n++) {
          const name = entries[n].kind + ':' + entries[n].id;
          const at = await metaValue(tx, 'dirty:' + name);
          if (at === undefined) continue;
          meta.put({ key: 'held:' + name, value: at });
          meta.delete('dirty:' + name);
        }
      });
    },

    countHeld: function () {
      return request(db.transaction('meta', 'readonly').objectStore('meta').count(prefixRange('held:')));
    },

    getSync: function () {
      return syncDevice ? { no: syncDevice.no, code: syncDevice.code } : null;
    },

    // 有新的待上傳資料寫好之後呼叫 fn。
    onLocalChange: function (fn) {
      changeListeners.push(fn);
    },

    // 還沒上傳的資料：[{ kind, id, at }]，依種類與編號排序（商品會排在它的庫存前面）。
    listDirty: function (limit) {
      const meta = db.transaction('meta', 'readonly').objectStore('meta');
      return request(meta.getAll(prefixRange('dirty:'), limit)).then(function (rows) {
        return rows.map(function (row) {
          const rest = row.key.slice(6);
          const cut = rest.indexOf(':');
          return { kind: rest.slice(0, cut), id: rest.slice(cut + 1), at: row.value };
        });
      });
    },

    countDirty: function () {
      return request(db.transaction('meta', 'readonly').objectStore('meta').count(prefixRange('dirty:')));
    },

    // 把待上傳的項目換成要傳出去的資料。資料已經不在、也沒有刪除記號的，放進 skipped。
    buildDocs: async function (entries) {
      const tx = db.transaction(STORE_NAMES, 'readonly');
      const products = tx.objectStore('products');
      const sales = tx.objectStore('sales');
      const meta = tx.objectStore('meta');
      const docs = [];
      const skipped = [];
      let promos = null;
      for (let n = 0; n < entries.length; n++) {
        const e = entries[n];
        let doc = null;
        if (e.kind === 'product') {
          const row = await request(products.get(e.id));
          if (row) {
            doc = productDoc(row);
          } else {
            const tomb = await request(meta.get('tomb:product:' + e.id));
            if (tomb) doc = tombDoc('product', e.id, tomb.value);
          }
        } else if (e.kind === 'stock') {
          const row = await request(meta.get('stock:' + e.id));
          if (row) doc = stockDoc(e.id, row.value);
        } else if (e.kind === 'sale') {
          const row = await request(sales.get(e.id));
          if (row) doc = saleDoc(row);
        } else if (e.kind === 'promo') {
          if (!promos) promos = promosFrom(await request(meta.get('promos')));
          const found = promos.filter(function (p) { return p.id === e.id; })[0];
          if (found) {
            doc = promoDoc(found);
          } else {
            const tomb = await request(meta.get('tomb:promo:' + e.id));
            if (tomb) doc = tombDoc('promo', e.id, tomb.value);
          }
        } else if (e.kind === 'setting' && isShared(e.id)) {
          const value = await request(meta.get(e.id));
          const at = await request(meta.get('at:' + e.id));
          doc = settingDoc(e.id, value ? value.value : null, at ? at.value : e.at);
        }
        if (doc) docs.push(doc);
        else skipped.push(e);
      }
      return { docs: docs, skipped: skipped };
    },

    // 上傳成功後清掉待上傳的記號；上傳途中又被改過的（時間變了）留著，下次再傳。
    clearDirty: function (entries) {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        for (let n = 0; n < entries.length; n++) {
          const key = 'dirty:' + entries[n].kind + ':' + entries[n].id;
          const row = await request(meta.get(key));
          if (row && row.value === entries[n].at) meta.delete(key);
        }
      });
    },

    getCursor: function () {
      return request(db.transaction('meta', 'readonly').objectStore('meta').get('sync:cursor')).then(function (row) {
        return row && Number.isInteger(row.value) ? row.value : 0;
      });
    },

    setCursor: function (rev) {
      return write(function (tx) {
        tx.objectStore('meta').put({ key: 'sync:cursor', value: rev });
      });
    },

    // 重建「作廢過的交易」清單（重算庫存時用）。連結時在下載雲端資料之前先做一次。
    rebuildVoided: function () {
      return write(async function (tx) {
        await rebuildVoided(tx);
      });
    },

    // 連結時（已下載完雲端的資料之後）執行：
    // 替還沒有庫存基準的商品，以目前的數量當基準；把雲端還沒有、或這台比較新的資料標成待上傳。
    // known：{ '種類:編號': 雲端已有的修改時間 }，省略表示雲端什麼都沒有。
    // floor：雲端封存到哪個時間（毫秒；沒封存過是 0）。最後時間在那之前（含）的交易已經移出雲端，
    // 不再補傳上去，只留在這台。
    prepareForSync: function (now, known, floor) {
      const cloud = known || {};
      const line = Number.isInteger(floor) && floor > 0 ? floor : 0;
      const has = function (kind, id, at) {
        const key = kind + ':' + id;
        return Object.prototype.hasOwnProperty.call(cloud, key) && cloud[key] >= at;
      };
      const want = function (tx, kind, id, at) {
        if (!has(kind, id, at)) mark(tx, kind, id, at);
      };
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        // 收銀裝置的商品、優惠、設定都是雲端來的，沒有要補傳的。
        const products = cashier ? [] : await request(tx.objectStore('products').getAll());
        for (let n = 0; n < products.length; n++) {
          const p = products[n];
          let stock = await metaValue(tx, 'stock:' + p.id);
          if (!stock) {
            stock = { base: tracksStock(p) ? p.stock : null, baseAt: now };
            meta.put({ key: 'stock:' + p.id, value: stock });
          }
          want(tx, 'product', p.id, stamp(p));
          want(tx, 'stock', p.id, stock.baseAt);
        }
        const sales = await rebuildVoided(tx);
        sales.forEach(function (s) {
          const at = saleStamp(s);
          if (at <= line || s.brief) return;   // brief：收銀時收到的別台的交易，雲端本來就有
          if (!cashier || cashierMaySend(s)) want(tx, 'sale', s.id, at);
          else if (!has('sale', s.id, at)) meta.put({ key: 'held:sale:' + s.id, value: at });
        });
        if (cashier) return;
        promosFrom(await request(meta.get('promos'))).forEach(function (p) {
          want(tx, 'promo', p.id, stamp(p));
        });
        const vendorKeys = (await request(meta.getAllKeys(prefixRange('vendor:')))).filter(isVendorKey);
        const shared = SHARED_SETTINGS.concat(vendorKeys);
        for (let n = 0; n < shared.length; n++) {
          const name = shared[n];
          const row = await request(meta.get(name));
          if (!row) continue;
          let at = await metaValue(tx, 'at:' + name);
          if (!at) {
            at = now;
            meta.put({ key: 'at:' + name, value: at });
          }
          want(tx, 'setting', name, at);
        }
        const tombs = await request(meta.getAll(prefixRange('tomb:')));
        tombs.forEach(function (row) {
          const rest = row.key.slice(5);
          const cut = rest.indexOf(':');
          const kind = rest.slice(0, cut);
          const id = rest.slice(cut + 1);
          // 商品或優惠如果又存在了（被比較晚的修改救回來），就不傳刪除記號。
          const alive = kind === 'product'
            ? products.some(function (p) { return p.id === id; })
            : false;
          if (!alive) want(tx, kind, id, row.value);
        });
      });
    },

    // 解除連結時清掉同步用的紀錄：待上傳、下載進度、作廢清單、庫存基準。商品、交易與刪除記號留著。
    // 收銀時收到的別台的交易也清掉。
    clearSyncState: function () {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        meta.delete(prefixRange('dirty:'));
        meta.delete(prefixRange('held:'));
        meta.delete(prefixRange('sync:'));
        meta.delete(prefixRange('stock:'));
        await dropBrief(tx);
      });
    },

    // 套用別台傳來的資料。每一份都和手上的比修改時間，比較新才採用；
    // 同一份資料重複套用、順序不同，結果都一樣。
    // cursor：順便記下已經處理到雲端的第幾號。
    // 回傳 { products, sales, promos, settings }：哪些畫面需要重新讀取。
    applyRemote: function (docs, cursor) {
      return write(async function (tx) {
        const products = tx.objectStore('products');
        const sales = tx.objectStore('sales');
        const meta = tx.objectStore('meta');
        const changed = { products: false, sales: false, promos: false, settings: false };
        const recompute = {};          // 要整個重算庫存的商品
        let promoList = null;
        let promosTouched = false;
        let voided = null;
        let voidedTouched = false;

        async function voidedList() {
          if (!voided) {
            const saved = await metaValue(tx, 'sync:voided');
            voided = Array.isArray(saved) ? saved : [];
          }
          return voided;
        }

        async function rememberVoid(sale) {
          const list = await voidedList();
          if (!list.some(function (e) { return e.id === sale.id; })) {
            list.push(voidedEntry(sale));
            voidedTouched = true;
          }
        }

        // 把一筆交易的數量依「發生的時間」加減到庫存上：賣出的時間晚於盤點才扣，作廢的時間晚於盤點才加回。
        async function shiftStock(sale, countSale, countVoid) {
          const items = voidedEntry(sale).items;
          for (let n = 0; n < items.length; n++) {
            const pid = items[n].p;
            if (recompute[pid]) continue;
            const stock = await metaValue(tx, 'stock:' + pid);
            if (!stock || stock.base === null || stock.base === undefined) continue;
            let delta = 0;
            if (countSale && sale.time > stock.baseAt) delta -= items[n].q;
            if (countVoid && sale.voidedAt > stock.baseAt) delta += items[n].q;
            if (delta === 0) continue;
            const p = await request(products.get(pid));
            if (!p) continue;
            if (!tracksStock(p)) { recompute[pid] = true; continue; }
            p.stock += delta;
            products.put(p);
            changed.products = true;
          }
        }

        async function applyProduct(doc) {
          const local = await request(products.get(doc.i));
          const tombAt = (await metaValue(tx, 'tomb:product:' + doc.i)) || 0;
          const localAt = local ? stamp(local) : 0;
          if (doc.d === 1) {
            if (doc.a > tombAt) meta.put({ key: 'tomb:product:' + doc.i, value: doc.a });
            if (local && doc.a > localAt) {
              products.delete(doc.i);
              meta.delete('dirty:product:' + doc.i);
              changed.products = true;
            }
            return;
          }
          if (!isProductRecord(doc.v) || doc.v.id !== doc.i) return;
          if (doc.a <= tombAt || (local && doc.a <= localAt)) return;
          const row = Object.assign({}, doc.v);
          row.stock = local && local.stock !== undefined ? local.stock : null;
          products.put(row);
          meta.delete('dirty:product:' + doc.i);
          if (!local) recompute[doc.i] = true;
          changed.products = true;
        }

        async function applyStockDoc(doc) {
          const v = doc.v;
          if (doc.d === 1 || !v || !Number.isInteger(v.baseAt) || v.baseAt < 1) return;
          if (!(v.base === null || Number.isInteger(v.base))) return;
          const current = await metaValue(tx, 'stock:' + doc.i);
          if (current && v.baseAt <= current.baseAt) return;
          meta.put({ key: 'stock:' + doc.i, value: { base: v.base, baseAt: v.baseAt } });
          meta.delete('dirty:stock:' + doc.i);
          recompute[doc.i] = true;
        }

        async function applySale(doc) {
          const remote = doc.v;
          if (doc.d === 1 || !isSaleRecord(remote) || remote.id !== doc.i) return;
          if (!remote.items.every(function (it) { return Number.isInteger(it.qty); })) return;
          if (remote.voided && !Number.isInteger(remote.voidedAt)) return;
          const local = await request(sales.get(doc.i));
          if (isWholesale(remote)) { await applyWholesale(local, remote); return; }
          if (!local) {
            sales.put(remote);
            changed.sales = true;
            await shiftStock(remote, true, !!remote.voided);
            if (remote.voided) await rememberVoid(remote);
          } else if (remote.voided && !local.voided) {
            local.voided = true;
            local.voidedAt = remote.voidedAt;
            sales.put(local);
            changed.sales = true;
            await shiftStock(local, false, true);
            await rememberVoid(local);
          } else if (remote.voided && local.voided && remote.voidedAt < local.voidedAt) {
            // 兩台各自作廢了同一筆交易：以比較早的作廢時間為準，每一台才會記成同一個時間。
            // 庫存是照作廢時間算的；各台記的不一樣的話，盤點（或封存的界線）剛好落在兩個時間中間時，
            // 算出來會差這一筆的數量。
            await moveVoid(local, remote.voidedAt);
            sales.put(local);
            changed.sales = true;
          }
        }

        // 這筆交易放回庫存的紀錄換成最新的。
        async function replaceBack(sale) {
          voided = (await voidedList()).filter(function (e) { return e.id !== sale.id; }).concat(backEntries(sale));
          voidedTouched = true;
        }

        // 這筆交易碰到、有管庫存的商品都從盤點重算。
        async function recount(sale) {
          for (let n = 0; n < sale.items.length; n++) {
            const pid = sale.items[n].productId;
            if (pid === null || pid === undefined || recompute[pid]) continue;
            const stock = await metaValue(tx, 'stock:' + pid);
            if (stock && stock.base !== null && stock.base !== undefined) recompute[pid] = true;
          }
        }

        // 批發：收款退貨、日期和作廢各自合併——一台收款、另一台作廢，兩件事都留得住。收款退貨以比較晚改的那一份為準，
        // 作廢以比較早的時間為準。庫存牽涉到每一次退貨的時間，不一筆一筆加減，直接從盤點重算。
        async function applyWholesale(local, remote) {
          const next = Object.assign({}, local || remote);
          if (local && isWholesale(local)) {
            const paid = laterSettle(remote.settle, local.settle);
            const gone = remote.voided && (!local.voided || remote.voidedAt < local.voidedAt);
            const moved = laterShipDay(remote, local);
            if (!paid && !gone && !moved) return;
            if (moved) next.wholesale = remote.wholesale;
            if (paid) next.settle = remote.settle;
            if (gone) { next.voided = true; next.voidedAt = remote.voidedAt; }
          }
          sales.put(next);
          changed.sales = true;
          await replaceBack(next);
          await recount(next);
        }

        // 把一筆已作廢交易的作廢時間改早：作廢清單跟著改；原本算在盤點之後（放回過）、
        // 現在變成盤點之前的，把放回的數量扣回去。
        async function moveVoid(sale, earlier) {
          const was = sale.voidedAt;
          sale.voidedAt = earlier;
          const entry = voidedEntry(sale);
          const list = await voidedList();
          let found = false;
          for (let n = 0; n < list.length; n++) {
            if (list[n].id === sale.id) { list[n] = entry; found = true; }
          }
          if (!found) list.push(entry);
          voidedTouched = true;
          for (let n = 0; n < entry.items.length; n++) {
            const pid = entry.items[n].p;
            if (recompute[pid]) continue;
            const stock = await metaValue(tx, 'stock:' + pid);
            if (!stock || stock.base === null || stock.base === undefined) continue;
            if (!(was > stock.baseAt) || earlier > stock.baseAt) continue;
            const p = await request(products.get(pid));
            if (!p) continue;
            if (!tracksStock(p)) { recompute[pid] = true; continue; }
            p.stock -= entry.items[n].q;
            products.put(p);
            changed.products = true;
          }
        }

        async function applyPromo(doc) {
          if (!promoList) promoList = promosFrom(await request(meta.get('promos')));
          const tombAt = (await metaValue(tx, 'tomb:promo:' + doc.i)) || 0;
          let index = -1;
          promoList.forEach(function (p, n) { if (p.id === doc.i) index = n; });
          const localAt = index >= 0 ? stamp(promoList[index]) : 0;
          if (doc.d === 1) {
            if (doc.a > tombAt) meta.put({ key: 'tomb:promo:' + doc.i, value: doc.a });
            if (index >= 0 && doc.a > localAt) {
              promoList.splice(index, 1);
              meta.delete('dirty:promo:' + doc.i);
              promosTouched = true;
            }
            return;
          }
          if (!isPromo(doc.v) || doc.v.id !== doc.i) return;
          if (doc.a <= tombAt || (index >= 0 && doc.a <= localAt)) return;
          if (index >= 0) promoList[index] = doc.v;
          else promoList.push(doc.v);
          meta.delete('dirty:promo:' + doc.i);
          promosTouched = true;
        }

        async function applySetting(doc) {
          if (doc.d === 1 || !isShared(doc.i)) return;
          const value = doc.v ? doc.v.value : undefined;
          if (doc.i === 'activePromo' && !(value === null || typeof value === 'string')) return;
          if (doc.i === 'shopName' && (typeof value !== 'string' || value.length > 100)) return;
          if (doc.i === 'productOrder' && !isOrder(value)) return;
          if (isVendorKey(doc.i) && !isVendorValue(value)) return;
          const localAt = (await metaValue(tx, 'at:' + doc.i)) || 0;
          if (doc.a <= localAt) return;
          meta.put({ key: doc.i, value: value });
          meta.put({ key: 'at:' + doc.i, value: doc.a });
          meta.delete('dirty:setting:' + doc.i);
          changed.settings = true;
          if (doc.i === 'activePromo') changed.promos = true;
        }

        const list = Array.isArray(docs) ? docs : [];
        for (let n = 0; n < list.length; n++) {
          const doc = list[n];
          if (!isDoc(doc)) continue;
          if (doc.k === 'product') await applyProduct(doc);
          else if (doc.k === 'stock') await applyStockDoc(doc);
          else if (doc.k === 'sale') await applySale(doc);
          else if (doc.k === 'promo') await applyPromo(doc);
          else if (doc.k === 'setting') await applySetting(doc);
        }

        // 盤點數量有變、或剛收到的新商品：從盤點數量與之後的交易重算。
        const ids = Object.keys(recompute);
        if (ids.length > 0) {
          const rows = {};
          let from = Infinity;
          for (let n = 0; n < ids.length; n++) {
            const stock = (await metaValue(tx, 'stock:' + ids[n])) || null;
            rows[ids[n]] = stock;
            if (stock && stock.base !== null && stock.base !== undefined && stock.baseAt < from) from = stock.baseAt;
          }
          let recent = [];
          if (from !== Infinity) recent = await request(sales.index('time').getAll(IDBKeyRange.lowerBound(from, true)));
          const voids = await voidedList();
          for (let n = 0; n < ids.length; n++) {
            const p = await request(products.get(ids[n]));
            if (!p) continue;
            const next = stockAfter(rows[ids[n]], recent, voids, ids[n]);
            if (p.stock !== next) {
              p.stock = next;
              products.put(p);
              changed.products = true;
            }
          }
        }

        if (promosTouched) {
          meta.put({ key: 'promos', value: promoList.sort(byCreated) });
          changed.promos = true;
        }
        if (voidedTouched) meta.put({ key: 'sync:voided', value: voided });
        if (cursor !== undefined) meta.put({ key: 'sync:cursor', value: cursor });
        return changed;
      });
    }
  };

  ADMIN_ONLY.forEach(function (name) {
    const run = api[name];
    api[name] = function () {
      return cashier ? Promise.reject(denied()) : run.apply(api, arguments);
    };
  });
  return api;
}
