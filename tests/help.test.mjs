// App 的「使用說明」：商品表與封存各有一段一步一步的說明；
// 而且 App、說明文件裡提到的試算表選單（「POS 共用 → …」），都要和小程式真的選單一字不差。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadScript } from './gas-fake.mjs';

const root = new URL('../', import.meta.url);
const read = (file) => readFile(new URL(file, root), 'utf8');
const html = await read('index.html');

// 真的選單：最上層的項目 → null；子選單 → 它底下的項目名稱。
function menuOf() {
  const g = loadScript();
  g.api.onOpen();
  const top = {};
  g.ui.menus[0].items.forEach(([label, more]) => { top[label] = Array.isArray(more) ? more.map((one) => one[0]) : null; });
  return top;
}
// 說明裡可以只寫括號前面那一段（「裝置清單（核准新裝置）」寫成「裝置清單」）。
const same = (label, said) => label === said || label.split('（')[0] === said;

// 使用說明的每一段（<details>）：標題 → 裡面的 HTML。
function sections(source) {
  const out = {};
  const re = /<details[^>]*>\s*<summary>([^<]+)<\/summary>([\s\S]*?)<\/details>/g;
  let m;
  while ((m = re.exec(source))) out[m[1]] = m[2];
  return out;
}
const textOf = (fragment) => fragment.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
// 編號清單（<ol>）裡的每一步。
function steps(fragment) {
  const list = /<ol>([\s\S]*?)<\/ol>/.exec(fragment);
  if (!list) return [];
  return Array.from(list[1].matchAll(/<li>([\s\S]*?)<\/li>/g)).map((m) => textOf(m[1]));
}
const HELP = sections(html);
const PRODUCTS = '在試算表改商品（商品表）';
const ARCHIVE = '封存舊交易';

test('App 與說明文件裡提到的試算表選單，都是小程式裡真的有的（一字不差）', async () => {
  const menu = menuOf();
  const files = ['index.html', 'js/view-sync.js', 'README.md', 'docs/Google設定步驟.md', 'apps-script/Code.gs'];
  let seen = 0;
  for (const file of files) {
    const source = await read(file);
    for (const m of source.matchAll(/「POS 共用 → ([^」]*)」/g)) {
      const parts = m[1].split(' → ');
      const top = Object.keys(menu).find((label) => same(label, parts[0]));
      assert.ok(top, file + '：選單裡沒有「' + parts[0] + '」');
      assert.ok(parts.length <= 2, file + '：選單只有兩層：' + m[0]);
      if (parts.length === 2) {
        assert.ok(Array.isArray(menu[top]), file + '：「' + parts[0] + '」底下沒有子選單：' + m[0]);
        assert.ok(menu[top].some((label) => same(label, parts[1])), file + '：「' + parts[0] + '」底下沒有「' + parts[1] + '」');
      }
      seen += 1;
    }
  }
  assert.ok(seen >= 20, '真的有檢查到東西：' + seen);
});

test('使用說明有「在試算表改商品（商品表）」：新增、刪除、送出是編號的步驟，注意事項寫清楚', () => {
  const part = HELP[PRODUCTS];
  assert.ok(part, '有這一段');
  const text = textOf(part);
  const list = steps(part);
  assert.ok(list.length >= 3, '步驟用編號：' + list.length);
  // 步驟：改格子、新增、刪除（打勾）、送出。
  const joined = list.join('｜');
  ['常用', '優惠', '空白的列', '「刪除」', '打勾', '按「是」才送出'].forEach((word) => assert.ok(joined.indexOf(word) >= 0, '步驟裡有「' + word + '」'));
  assert.ok(list[list.length - 1].indexOf('「POS 共用 → 商品表 → 把修改送到各台」') >= 0, '最後一步是送出');
  assert.ok(joined.indexOf('送出後') >= 0 && joined.indexOf('消失') >= 0, '寫明刪掉的那一列送出後就不在表上了');
  // 其他要知道的。
  ['電腦', '「POS 共用 → 商品表 → 重新整理（各台改的帶回來）」', '沒有按「把修改送到各台」就不會生效', '自己跟上', '還沒送出的格子會留著',
    '不算刪商品', '庫存', '排序工作表', '整批都不送', 'Google 設定步驟'].forEach((word) => assert.ok(text.indexOf(word) >= 0, '說明裡有「' + word + '」'));
  assert.doesNotMatch(text, /惟/);
});

// 試算表「商品」分頁上「品名」那一格的提示：擁有人一打開分頁就看得到，要和 App 的說明講同一件事。
function noteOnSheet() {
  const g = loadScript();
  g.api.setup();
  g.api.productsRefresh();
  return g.sheets['商品'].notes['1,1'];
}

test('試算表「商品」分頁上的提示：刪商品寫成打勾 → 送出 → 那一列消失；只刪列不算刪商品；表會自己跟上', () => {
  const note = noteOnSheet();
  assert.ok(note, '有提示');
  const lines = note.split('\n');
  assert.ok(note.indexOf('「POS 共用 → 商品表 → 把修改送到各台」才會生效') >= 0, '改完要送出');
  // 刪商品那一行：怎麼刪、刪完那一列會怎樣、只刪列為什麼不算。
  const del = lines.find((line) => line.indexOf('刪商品：') === 0);
  assert.ok(del, '刪商品自己一行');
  ['「刪除」打勾', '送出', '消失', '不算刪商品', '各台都還有它', '回到表上'].forEach((word) => assert.ok(del.indexOf(word) >= 0, '刪商品那一行有「' + word + '」'));
  assert.equal(note.indexOf('只刪掉表上的列不會刪商品'), -1, '原本那一句太短、看不懂，拿掉了');
  // 新增自己一行；各台改的會自己跟上，沒送出的格子留著。
  assert.ok(lines.some((line) => line.indexOf('新商品：') === 0 && line.indexOf('空白的列') >= 0), '新商品自己一行');
  ['自己跟上', '還沒送出的格子會留著', '排序工作表', '庫存'].forEach((word) => assert.ok(note.indexOf(word) >= 0, '提示裡有「' + word + '」'));
  // 和 App 的說明用同樣的說法。
  const help = textOf(HELP[PRODUCTS]);
  ['不算刪商品', '自己跟上', '還沒送出的格子會留著'].forEach((word) => assert.ok(help.indexOf(word) >= 0, 'App 的說明也有「' + word + '」'));
  assert.doesNotMatch(note, /惟/);
});

test('使用說明有「封存舊交易」：四個步驟照順序——先更新各台、建立副本、先試算、開始封存', () => {
  const part = HELP[ARCHIVE];
  assert.ok(part, '有這一段');
  const text = textOf(part);
  const list = steps(part);
  assert.equal(list.length, 4);
  assert.match(list[0], /更新到最新版/);
  assert.match(list[1], /「檔案 → 建立副本」/);
  assert.match(list[1], /不要刪/);
  assert.match(list[2], /「POS 共用 → 封存舊交易 → 先試算（不會動到資料）」/);
  assert.match(list[3], /「POS 共用 → 封存舊交易 → 開始封存」/);
  assert.match(list[3], /按「是」/);
  assert.match(list[3], /自己把數字打進去/);
  assert.match(list[3], /不能復原/);
  ['3 萬列', '12 個月', '電腦', '商品、庫存、優惠、設定都不變', '有裝置正在同步', '沒有封存', 'Google 設定步驟'].forEach((word) => assert.ok(text.indexOf(word) >= 0, '說明裡有「' + word + '」'));
  assert.doesNotMatch(text, /惟/);
});

test('「多台裝置共用」那一段：封存不再寫舊的做法，改成指到新的兩段', () => {
  const text = textOf(HELP['多台裝置共用']);
  assert.equal(html.indexOf('照視窗做'), -1, '舊的寫法（封存有視窗）拿掉了');
  assert.ok(text.indexOf('「封存舊交易」') >= 0);
  assert.ok(text.indexOf('「' + PRODUCTS + '」') >= 0);
  // 兩段新的說明排在「多台裝置共用」後面。
  const order = Object.keys(HELP);
  assert.deepEqual(order.slice(order.indexOf('多台裝置共用'), order.indexOf('多台裝置共用') + 3), ['多台裝置共用', PRODUCTS, ARCHIVE]);
});

test('出問題時去哪裡看：「多台裝置共用」提到「問題紀錄」分頁；商品表那一段提到紅色標籤與上次自動跟上', async () => {
  const sync = textOf(HELP['多台裝置共用']);
  assert.ok(sync.indexOf('「問題紀錄」分頁') >= 0, '多台裝置共用');
  assert.ok(sync.indexOf('出問題才會出現') >= 0, '平常沒有這個分頁');
  const products = textOf(HELP[PRODUCTS]);
  ['標籤變成紅色', '「POS 共用 → 商品表 → 重新整理」', '「問題紀錄」分頁', '上次自動跟上'].forEach((word) => assert.ok(products.indexOf(word) >= 0, '商品表那一段有「' + word + '」'));
  // 小程式真的會寫這幾個字（說明和實際對得上）。
  const code = await read('apps-script/Code.gs');
  assert.ok(code.indexOf("var PROBLEM_SHEET = '問題紀錄';") >= 0);
  assert.ok(code.indexOf("var FOLLOW_LINE = '上次自動跟上：';") >= 0);
  // 同步失敗時 App 的說明也指到同一個分頁。
  const view = await read('js/view-sync.js');
  assert.ok(view.indexOf('「問題紀錄」分頁') >= 0);
});

test('一個裝置只給一支手機用：「多台裝置共用」說明會被停用、怎麼恢復、換手機要做什麼；用的字和畫面、小程式對得上', async () => {
  const sync = textOf(HELP['多台裝置共用']);
  ['一個裝置只給一支手機用', '號碼牌', '幾分鐘內', '「裝置已停用」', '照常結帳', '「換新的身分重新申請」', '連結碼', '新的代號',
    '把舊的那一列刪掉', '把勾打回去', '「問題紀錄」分頁', '換手機', '還原過備份'].forEach((word) => assert.ok(sync.indexOf(word) >= 0, '說明裡有「' + word + '」'));
  assert.doesNotMatch(sync, /惟/);
  // 畫面上真的是這幾個字。
  const view = await read('js/view-sync.js');
  assert.ok(view.indexOf("text: '裝置已停用'") >= 0);
  assert.ok(html.indexOf('<button id="btnSyncRenew" type="button" class="btn" hidden>換新的身分重新申請</button>') >= 0);
  assert.ok(html.indexOf('<h2 id="syncRenewTitle" class="dlg-title">換新的身分重新申請</h2>') >= 0);
  // 小程式寫給擁有人看的提示也用同一個說法。
  const code = await read('apps-script/Code.gs');
  assert.ok(code.indexOf('按「換新的身分重新申請」') >= 0);
  assert.ok(code.indexOf("'裝置重複使用'") >= 0);
});

test('快滿的提醒：寫出步驟在使用說明的哪一段', async () => {
  const { describeCloudFull } = await import('../js/view-sync.js');
  assert.match(describeCloudFull(30412), /使用說明/);
  assert.match(describeCloudFull(30412), /「封存舊交易」/);
});

test('使用說明「沒有條碼的商品」有一點說「選商品」視窗的「清空」：清的是整張清單（刷條碼、自訂品項也算），會先問一次', () => {
  const part = sections(html)['沒有條碼的商品'];
  assert.ok(part, '有這一段');
  const about = (part.match(/<li>[\s\S]*?<\/li>/g) || []).filter((li) => li.indexOf('「清空」') >= 0 && li.indexOf('「選商品」') >= 0);
  assert.equal(about.length, 1);
  assert.match(about[0], /整張清單/);
  assert.match(about[0], /刷條碼/);
  assert.match(about[0], /自訂品項/);
  assert.match(about[0], /會先問一次/);
  assert.doesNotMatch(about[0], /不會再問/);
});
