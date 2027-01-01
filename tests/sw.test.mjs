import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function swSource() {
  return readFile(path.join(ROOT, 'sw.js'), 'utf8');
}

async function cachedFiles() {
  const list = /const FILES = \[([\s\S]*?)\];/.exec(await swSource());
  assert.ok(list, 'sw.js 裡找不到 FILES 清單');
  return list[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
}

test('離線快取清單包含 js、css、fonts、icons 底下每一個會用到的檔案', async () => {
  const cached = await cachedFiles();
  const expected = [];
  // 子資料夾（例如 js/vendor）裡的檔案也要算。
  const walk = async (dir) => {
    for (const entry of await readdir(path.join(ROOT, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(dir + '/' + entry.name);
      else expected.push(dir + '/' + entry.name);
    }
  };
  for (const dir of ['js', 'css']) await walk(dir);
  assert.ok(expected.indexOf('js/vendor/qrcode.js') >= 0, '應該要檢查到子資料夾裡的檔案');
  for (const name of await readdir(path.join(ROOT, 'fonts'))) {
    if (name.endsWith('.woff2')) expected.push('fonts/' + name);
  }
  for (const name of await readdir(path.join(ROOT, 'icons'))) {
    if (name !== 'icon-maskable.svg') expected.push('icons/' + name);
  }
  expected.concat(['index.html', 'manifest.webmanifest', './']).forEach((file) => {
    assert.ok(cached.indexOf(file) >= 0, '離線快取清單少了 ' + file + '（沒網路時會開不起來）');
  });
});

test('離線快取清單裡的檔案都真的存在', async () => {
  for (const file of await cachedFiles()) {
    if (file === './') continue;
    await assert.doesNotReject(readFile(path.join(ROOT, file)), '清單裡有不存在的檔案：' + file);
  }
});

test('版本號三個地方一致：js/version.js、sw.js、package.json', async () => {
  const fromVersion = /APP_VERSION = '([^']+)'/.exec(await readFile(path.join(ROOT, 'js/version.js'), 'utf8'))[1];
  const fromSw = /const VERSION = '([^']+)'/.exec(await swSource())[1];
  const fromPackage = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
  assert.equal(fromSw, fromVersion);
  assert.equal(fromPackage, fromVersion);
  assert.equal(fromVersion, '1.14.1');
});
