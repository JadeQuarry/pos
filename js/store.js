// 資料層：把商品、銷售、設定存進裝置上的 IndexedDB。
// 結帳與作廢各自在單一交易內完成，不會只寫一半。

import { buildSale, stockChanges, dayKey, uid } from './core.js';
import { priceCart, isPromo } from './promo.js';

const STORE_NAMES = ['products', 'sales', 'meta'];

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

function byTime(a, b) {
  return a.time - b.time;
}

function tracksStock(product) {
  return product && product.stock !== null && product.stock !== undefined;
}

function byCreated(a, b) {
  return (a.createdAt || 0) - (b.createdAt || 0);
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

  // 在單一讀寫交易內執行 work；work 丟出錯誤時整筆取消。
  async function write(work) {
    const tx = db.transaction(STORE_NAMES, 'readwrite');
    const finished = done(tx);
    let result;
    try {
      result = await work(tx);
    } catch (e) {
      finished.catch(function () {});
      try { tx.abort(); } catch (ignore) { /* 交易已結束 */ }
      throw e;
    }
    await finished;
    return result;
  }

  function readAll(storeName) {
    return request(db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
  }

  async function applyStock(tx, items, sign) {
    const products = tx.objectStore('products');
    const changes = stockChanges(items, sign);
    for (let i = 0; i < changes.length; i++) {
      const product = await request(products.get(changes[i].productId));
      if (tracksStock(product)) {
        product.stock += changes[i].delta;
        products.put(product);
      }
    }
  }

  return {
    getAllProducts: function () {
      return readAll('products');
    },

    putProduct: function (product) {
      return write(function (tx) {
        tx.objectStore('products').put(product);
        return product;
      });
    },

    putProducts: function (list) {
      return write(function (tx) {
        const products = tx.objectStore('products');
        list.forEach(function (p) { products.put(p); });
      });
    },

    deleteProduct: function (id) {
      return write(function (tx) {
        tx.objectStore('products').delete(id);
      });
    },

    // 配發當日流水號、寫入交易、扣庫存，三件事同進同退。
    // input：{ cart, payMethod, paid, time, promo, markedIds, loc }
    // promo 是目前開著的優惠（沒有就省略），markedIds 是標記了它的商品編號；折扣在這裡重算，不信任畫面傳來的金額。
    createSale: function (input) {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        const seqKey = 'seq:' + dayKey(input.time);
        const row = await request(meta.get(seqKey));
        const seq = (row ? row.value : 0) + 1;
        const cart = input.cart;
        const pricing = cart && Array.isArray(cart.lines) ? priceCart(cart, input.promo || null, input.markedIds || {}) : null;
        const sale = buildSale({
          id: uid(), cart: cart, payMethod: input.payMethod, paid: input.paid, time: input.time, seq: seq,
          pricing: pricing, loc: input.loc || null
        });
        meta.put({ key: seqKey, value: seq });
        tx.objectStore('sales').put(sale);
        await applyStock(tx, sale.items, -1);
        return sale;
      });
    },

    voidSale: function (id, time) {
      return write(async function (tx) {
        const sales = tx.objectStore('sales');
        const sale = await request(sales.get(id));
        if (!sale) throw new Error('找不到這筆交易');
        if (sale.voided) return sale;
        sale.voided = true;
        sale.voidedAt = time;
        sales.put(sale);
        await applyStock(tx, sale.items, 1);
        return sale;
      });
    },

    getSalesByDay: function (day) {
      const index = db.transaction('sales', 'readonly').objectStore('sales').index('day');
      return request(index.getAll(IDBKeyRange.only(day))).then(function (list) { return list.sort(byTime); });
    },

    getSalesInRange: function (fromDay, toDay) {
      const index = db.transaction('sales', 'readonly').objectStore('sales').index('day');
      return request(index.getAll(IDBKeyRange.bound(fromDay, toDay))).then(function (list) { return list.sort(byTime); });
    },

    getAllSales: function () {
      return readAll('sales').then(function (list) { return list.sort(byTime); });
    },

    getMeta: function (key, fallback) {
      return request(db.transaction('meta', 'readonly').objectStore('meta').get(key)).then(function (row) {
        return row ? row.value : fallback;
      });
    },

    setMeta: function (key, value) {
      return write(function (tx) {
        tx.objectStore('meta').put({ key: key, value: value });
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
        return promo;
      });
    },

    // 刪除優惠：原本開著就關掉，商品上指向它的標記一併清掉。同一筆交易內完成。
    deletePromo: function (id) {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        const list = promosFrom(await request(meta.get('promos')));
        meta.put({ key: 'promos', value: list.filter(function (p) { return p.id !== id; }) });
        const active = await request(meta.get('activePromo'));
        if (active && active.value === id) meta.put({ key: 'activePromo', value: null });
        const products = tx.objectStore('products');
        const all = await request(products.getAll());
        all.forEach(function (p) {
          if (p.promoId === id) {
            p.promoId = null;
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
    setActivePromo: function (id) {
      return write(async function (tx) {
        const meta = tx.objectStore('meta');
        if (id !== null) {
          const list = promosFrom(await request(meta.get('promos')));
          if (!list.some(function (p) { return p.id === id; })) throw new Error('找不到這個優惠');
        }
        meta.put({ key: 'activePromo', value: id });
      });
    },

    exportAll: async function () {
      return {
        products: await readAll('products'),
        sales: (await readAll('sales')).sort(byTime),
        meta: await readAll('meta')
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
    }
  };
}
