// 離線快取：把整個 App 的檔案存進裝置，之後沒有網路也能開。
// 發布新版時改這裡的 VERSION（與 js/version.js 相同），使用者會看到「有新版本」的更新鍵。

const VERSION = '1.8.0';
const CACHE = 'pos-' + VERSION;
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'fonts/barlow-condensed-600.woff2',
  'js/app.js',
  'js/arrange.js',
  'js/core.js',
  'js/csv.js',
  'js/promo.js',
  'js/geo.js',
  'js/scanner.js',
  'js/store.js',
  'js/sync-core.js',
  'js/sync.js',
  'js/view-sync.js',
  'js/view-vendors.js',
  'js/vendor/qrcode.js',
  'js/ui.js',
  'js/version.js',
  'js/product-form.js',
  'js/pay-dialog.js',
  'js/settle-dialog.js',
  'js/view-checkout.js',
  'js/view-products.js',
  'js/view-sales.js',
  'js/view-more.js',
  'js/view-promos.js',
  'icons/favicon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png'
];

self.addEventListener('install', function (event) {
  // cache: 'reload' 讓新版一定抓到伺服器上最新的檔案，不被瀏覽器的暫存擋住。
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(FILES.map(function (f) { return new Request(f, { cache: 'reload' }); }));
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        return k.indexOf('pos-') === 0 && k !== CACHE;
      }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

// 新版裝好後先等著，使用者按了更新鍵才接手，避免結帳到一半畫面被換掉。
self.addEventListener('message', function (event) {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(function (cache) {
      return cache.match(request, { ignoreSearch: true }).then(function (hit) {
        return hit || fetch(request);
      });
    })
  );
});
