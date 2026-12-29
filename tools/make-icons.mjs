// 由 SVG 產生主畫面用的 PNG 圖示。改了 icons/*.svg 之後執行：node tools/make-icons.mjs

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function loadSharp() {
  try {
    return createRequire(import.meta.url)('sharp');
  } catch (e) {
    return createRequire('/opt/npm-tools/node_modules/')('sharp');
  }
}

const sharp = loadSharp();
const icons = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../icons');
const jobs = [
  ['favicon.svg', 'icon-192.png', 192],
  ['favicon.svg', 'icon-512.png', 512],
  ['icon-maskable.svg', 'icon-maskable-512.png', 512]
];

for (const [source, target, size] of jobs) {
  await sharp(path.join(icons, source), { density: 300 }).resize(size, size).png().toFile(path.join(icons, target));
  console.log(target + ' ' + size + 'x' + size);
}
