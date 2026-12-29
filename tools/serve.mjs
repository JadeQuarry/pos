// 測試與本機預覽用的小型靜態伺服器。
// 掛在 /pos/ 底下，模擬 GitHub Pages 的專案網址，才抓得到寫死根目錄路徑的毛病。

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const BASE = '/pos/';

export function startServer(root, port) {
  const server = http.createServer(async function (req, res) {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (pathname.indexOf(BASE) !== 0) { res.writeHead(404); res.end('not found'); return; }
      let file = path.normalize(path.join(root, pathname.slice(BASE.length)));
      if (file !== root && file.indexOf(root + path.sep) !== 0) { res.writeHead(403); res.end('forbidden'); return; }
      const info = await stat(file);
      if (info.isDirectory()) file = path.join(file, 'index.html');
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(body);
    } catch (e) {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise(function (resolve) {
    server.listen(port || 0, '127.0.0.1', function () {
      const actual = server.address().port;
      resolve({
        port: actual,
        url: 'http://127.0.0.1:' + actual + BASE,
        close: function () { return new Promise(function (done) { server.close(done); }); }
      });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  startServer(root, Number(process.env.PORT) || 8080).then(function (s) {
    console.log('POS 預覽：' + s.url);
  });
}
