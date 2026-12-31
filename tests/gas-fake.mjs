// 假的 Google Apps Script 環境：用記憶體裡的「試算表」跑 apps-script/Code.gs 裡只在 Google 執行的那一段
// （doPost、setup、選單）。這是照文件寫的模型，不是真的 Google；真的要在使用者帳號裡部署後才試得到。

import { readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps-script/Code.gs'), 'utf8');
export const source = SOURCE;

const OUTSIDE = 'The coordinates of the range are outside the dimensions of the sheet.';

// 一個分頁。新分頁預設 1000 列、26 欄；範圍超出格子數會丟錯（和真的一樣，要先插入列）。
function fakeSheet(name) {
  const cells = [];
  const sheet = {
    name: name,
    cells: cells,
    maxRows: 1000,
    maxCols: 26,
    frozen: 0,
    protections: [],
    rangeProtections: [],   // 範圍的「編輯前先提醒」：{ row, col, rows, cols, warningOnly, description }
    checkboxes: {},         // 哪些格子是核取方塊：'列,欄' → true
    hidden: false,
    widths: {},
    getName: () => sheet.name,
    hideSheet: () => { sheet.hidden = true; return sheet; },
    isSheetHidden: () => sheet.hidden,
    setColumnWidth: (col, px) => { sheet.widths[col] = px; return sheet; },
    // 刪掉一列：下面的列往上遞補（核取方塊的記號也跟著移）。
    deleteRow: (row) => {
      if (row < 1 || row > sheet.maxRows) throw new Error(OUTSIDE);
      cells.splice(row - 1, 1);
      const moved = {};
      Object.keys(sheet.checkboxes).forEach((key) => {
        const at = key.split(',').map(Number);
        if (at[0] === row) return;
        moved[(at[0] > row ? at[0] - 1 : at[0]) + ',' + at[1]] = true;
      });
      sheet.checkboxes = moved;
      sheet.maxRows -= 1;
      return sheet;
    },
    getLastRow: () => cells.length,
    getMaxRows: () => sheet.maxRows,
    getFrozenRows: () => sheet.frozen,
    getMaxColumns: () => sheet.maxCols,
    // 刪掉最右邊的幾欄（測試模型只支援刪到最後一欄為止，而且那幾欄要是空的才不會掉資料）。
    deleteColumns: (start, count) => {
      if (start < 1 || count < 1 || start + count - 1 !== sheet.maxCols) throw new Error('測試模型只支援刪掉最右邊的欄');
      cells.forEach((row) => { if (row.length >= start) row.length = start - 1; });
      sheet.maxCols -= count;
      return sheet;
    },
    setName: (next) => {
      sheet.book.maybeFail('setName');
      if (sheet.book.sheets[next]) throw new Error('已經有叫「' + next + '」的分頁');
      delete sheet.book.sheets[sheet.name];
      sheet.name = next;
      sheet.book.sheets[next] = sheet;
      return sheet;
    },
    insertRowsAfter: (after, count) => {
      if (after !== sheet.maxRows) throw new Error('測試模型只支援在最後面加列');
      sheet.maxRows += count;
      return sheet;
    },
    setFrozenRows: (n) => { sheet.frozen = n; },
    getProtections: (type) => (type === 'RANGE' ? sheet.rangeProtections : sheet.protections),
    protect: () => {
      const p = { warningOnly: false, description: '', isWarningOnly() { return p.warningOnly; }, setWarningOnly(v) { p.warningOnly = v; return p; }, setDescription(d) { p.description = d; return p; } };
      sheet.protections.push(p);
      return p;
    },
    getRange: (row, col, numRows, numCols) => {
      const rows = numRows === undefined ? 1 : numRows;
      const cols = numCols === undefined ? 1 : numCols;
      if (row < 1 || col < 1 || rows < 1 || cols < 1 || row + rows - 1 > sheet.maxRows || col + cols - 1 > sheet.maxCols) throw new Error(OUTSIDE);
      // 寫進一格：核取方塊的格子存布林值，其他的和真的純文字儲存格一樣存成字串。
      const put = (r, c, v) => {
        while (cells.length < r) cells.push([]);
        cells[r - 1][c - 1] = sheet.checkboxes[r + ',' + c] ? (v === true || String(v).toUpperCase() === 'TRUE') : String(v);
      };
      const range = {
        setNumberFormat: () => range,
        setValues: (values) => {
          if (sheet.book) sheet.book.maybeFail('setValues:' + sheet.name);
          if (values.length !== rows || values.some((r) => r.length !== cols)) throw new Error('資料的列數或欄數和範圍不符');
          values.forEach((r, i) => { r.forEach((v, j) => { put(row + i, col + j, v); }); });
          return range;
        },
        setValue: (v) => {
          for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) put(row + i, col + j, v);
          return range;
        },
        getValue: () => {
          const v = cells[row - 1] ? cells[row - 1][col - 1] : undefined;
          return v === undefined ? '' : v;
        },
        // 插入核取方塊：空的格子變成沒打勾（false）。
        insertCheckboxes: () => {
          for (let i = 0; i < rows; i++) {
            for (let j = 0; j < cols; j++) {
              sheet.checkboxes[(row + i) + ',' + (col + j)] = true;
              const now = cells[row - 1 + i] ? cells[row - 1 + i][col - 1 + j] : undefined;
              put(row + i, col + j, now === true || String(now).toUpperCase() === 'TRUE');
            }
          }
          return range;
        },
        protect: () => {
          const p = { row: row, col: col, rows: rows, cols: cols, warningOnly: false, description: '', isWarningOnly() { return p.warningOnly; }, setWarningOnly(v) { p.warningOnly = v; return p; }, setDescription(d) { p.description = d; return p; } };
          sheet.rangeProtections.push(p);
          return p;
        },
        getValues: () => {
          const out = [];
          for (let i = 0; i < rows; i++) {
            const line = [];
            for (let j = 0; j < cols; j++) {
              const v = cells[row - 1 + i] ? cells[row - 1 + i][col - 1 + j] : undefined;
              line.push(v === undefined ? '' : v);
            }
            out.push(line);
          }
          return out;
        }
      };
      return range;
    }
  };
  return sheet;
}

// 建立一個假的環境並載入 Code.gs。answers：使用者在詢問視窗的回答（依序；寫法見下面 alert 的說明）。
// extra：接在 Code.gs 後面一起載入的程式（例如演練用的暫時程式）；expose：extra 裡要拿出來呼叫的函式名稱。
export function loadScript(options) {
  const opts = options || {};
  const sheets = {};
  const props = {};
  const ui = { alerts: [], prompts: [], dialogs: [], menus: [], toasts: [], logs: [], errors: [], answers: (opts.answers || []).slice() };
  const lock = { busy: false, held: 0 };
  const ops = [];           // 做過哪些會動到分頁結構的事（測試用來看順序）
  // 測試用：讓某一種動作在第 n 次呼叫時失敗一次（模擬 Google 那邊做到一半出錯）。
  const failing = {};
  const maybeFail = (key) => {
    if (!Object.prototype.hasOwnProperty.call(failing, key)) return;
    failing[key] -= 1;
    if (failing[key] === 0) { delete failing[key]; throw new Error('測試故意讓這一步失敗：' + key); }
  };
  const totalCells = () => Object.keys(sheets).reduce((sum, key) => sum + sheets[key].maxRows * sheets[key].maxCols, 0);

  // 小程式看到的時鐘。skew：把「現在」往後撥幾毫秒（模擬詢問視窗開著、使用者過了很久才按）。
  const clock = { skew: 0 };
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(Date.now() + clock.skew);
      else super(...args);
    }
    static now() { return Date.now() + clock.skew; }
  }
  // 取出下一個回答。寫成 { answer: 值, waitMs: 毫秒 } 表示使用者過了這麼久才按。
  const nextAnswer = () => {
    let next = ui.answers.shift();
    if (next && typeof next === 'object' && Object.prototype.hasOwnProperty.call(next, 'waitMs')) {
      clock.skew += next.waitMs;
      next = next.answer;
    }
    return next;
  };

  const Button = { OK: 'OK', CANCEL: 'CANCEL', YES: 'YES', NO: 'NO', CLOSE: 'CLOSE' };
  const uiApi = {
    Button: Button,
    ButtonSet: { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO', YES_NO_CANCEL: 'YES_NO_CANCEL' },
    // 回答：只有「確定」的視窗不用回答；「確定／取消」的沒寫回答或 true 是確定；
    // 「是／否」的要明確寫 true 才是「是」（沒寫就當成「否」）；寫 'close' 是按右上角的叉叉關掉。
    alert: function (a, b, c) {
      ui.alerts.push(b === undefined ? String(a) : String(a) + '｜' + String(b));
      if (c === undefined || c === 'OK') return Button.OK;
      const next = nextAnswer();
      if (next === 'close') return Button.CLOSE;
      if (c === 'YES_NO' || c === 'YES_NO_CANCEL') return next === true ? Button.YES : Button.NO;
      return next === undefined || next === true ? Button.OK : Button.CANCEL;
    },
    prompt: function (title, message) {
      ui.prompts.push(String(title) + '｜' + String(message));
      const next = nextAnswer();
      return {
        getSelectedButton: () => (next === undefined || next === null ? Button.CANCEL : Button.OK),
        getResponseText: () => (next === undefined || next === null ? '' : String(next))
      };
    },
    showModalDialog: (output, title) => { ui.dialogs.push({ title: title, html: output.html }); },
    createMenu: (name) => {
      const menu = {
        name: name,
        items: [],
        addItem(label, fn) { menu.items.push([label, fn]); return menu; },
        // 子選單記成 [名稱, 它的項目]。
        addSubMenu(sub) { menu.items.push([sub.name, sub.items]); return menu; },
        addToUi() { ui.menus.push(menu); }
      };
      return menu;
    }
  };

  const book = {
    active: null,
    sheets: sheets,
    maybeFail: maybeFail,
    cellLimit: opts.cellLimit || Infinity,   // 整份試算表最多幾格（測「空間不夠」用）
    getId: () => 'FAKEspreadsheetID_0123456789-abcdefghij',
    getSheetByName: (name) => sheets[name] || null,
    getSheets: () => Object.keys(sheets).map((key) => sheets[key]),
    insertSheet: (name) => {
      if (sheets[name]) throw new Error('已經有叫「' + name + '」的分頁');
      if (totalCells() + 1000 * 26 > book.cellLimit) throw new Error('This action would increase the number of cells in the workbook above the limit.');
      sheets[name] = fakeSheet(name);
      sheets[name].book = book;
      ops.push('insertSheet:' + name);
      return sheets[name];
    },
    deleteSheet: (sheet) => {
      maybeFail('deleteSheet');
      if (sheets[sheet.name] !== sheet) throw new Error('沒有這個分頁');
      if (Object.keys(sheets).length === 1) throw new Error('不能刪掉最後一個分頁');
      delete sheets[sheet.name];
      ops.push('deleteSheet:' + sheet.name);
    },
    setActiveSheet: (sheet) => { book.active = sheet; return sheet; },
    getSpreadsheetTimeZone: () => opts.timeZone || 'Asia/Taipei',
    toast: (message, title) => { ui.toasts.push(String(title || '') + '｜' + String(message)); }
  };

  // Utilities.formatDate：只做小程式用到的兩種寫法。
  const formatDate = (date, zone, pattern) => {
    const parts = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date).forEach((part) => { parts[part.type] = part.value; });
    const day = parts.year + '-' + parts.month + '-' + parts.day;
    if (pattern === 'yyyy-MM-dd') return day;
    if (pattern === 'yyyy-MM-dd HH:mm') return day + ' ' + parts.hour + ':' + parts.minute;
    throw new Error('測試模型不認得這個時間寫法：' + pattern);
  };

  const globals = {
    Date: FakeDate,
    SpreadsheetApp: { getActiveSpreadsheet: () => book, getUi: () => uiApi, ProtectionType: { SHEET: 'SHEET', RANGE: 'RANGE' } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null), setProperty: (k, v) => { if (opts.failProperty && opts.failProperty(k, v)) throw new Error('寫入指令碼屬性失敗（測試故意的）'); props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (lock.busy) return false; lock.held += 1; return true; }, releaseLock: () => { lock.held -= 1; } }) },
    ContentService: {
      MimeType: { JSON: 'JSON', TEXT: 'TEXT' },
      createTextOutput: (text) => { const out = { text: text, mime: '', setMimeType(m) { out.mime = m; return out; } }; return out; }
    },
    HtmlService: { createHtmlOutput: (html) => { const out = { html: html, setWidth() { return out; }, setHeight() { return out; } }; return out; } },
    Utilities: {
      getUuid: () => randomUUID(),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      // 和真的一樣回傳有正負號的位元組（-128 到 127）。
      computeDigest: (algorithm, text) => {
        if (algorithm !== 'SHA_256') throw new Error('測試模型只有 SHA_256');
        return Array.from(new Int8Array(createHash('sha256').update(String(text), 'utf8').digest()));
      },
      formatDate: formatDate,
      // 把某個時區的日期時間字串換成 Date。測試模型只認得 'yyyy-MM-dd HH:mm:ss'。
      parseDate: (text, zone, pattern) => {
        if (pattern !== 'yyyy-MM-dd HH:mm:ss') throw new Error('測試模型不認得這個時間寫法：' + pattern);
        const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(text);
        if (!m) throw new Error('時間的格式不對：' + text);
        const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
        // 那個時區在這個時刻比 UTC 快幾毫秒。
        const shown = formatDate(new Date(asUtc), zone, 'yyyy-MM-dd HH:mm');
        const back = Date.UTC(+shown.slice(0, 4), +shown.slice(5, 7) - 1, +shown.slice(8, 10), +shown.slice(11, 13), +shown.slice(14, 16));
        return new Date(asUtc - (back - asUtc));
      }
    },
    console: {
      log: (message) => { ui.logs.push(String(message)); },
      error: (message) => { ui.errors.push(String(message)); }
    }
  };

  const names = Object.keys(globals);
  const more = (opts.expose || []).map((name) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('expose 只收函式名稱');
    return ', ' + name + ': ' + name;
  }).join('');
  const run = new Function(names.join(','), SOURCE + (opts.extra || '') + '\nreturn { doPost: doPost, doGet: doGet, setup: setup, onOpen: onOpen, showLink: showLink, resetKey: resetKey, changeUrl: typeof changeUrl === "function" ? changeUrl : null, showDevices: typeof showDevices === "function" ? showDevices : null, archiveTry: typeof archiveTry === "function" ? archiveTry : null, archiveGo: typeof archiveGo === "function" ? archiveGo : null, archive_: typeof archive_ === "function" ? archive_ : null' + more + ' };');
  const api = run.apply(null, names.map((n) => globals[n]));

  return {
    api: api,
    book: book,
    sheets: sheets,
    props: props,
    ui: ui,
    lock: lock,
    clock: clock,
    ops: ops,
    totalCells: totalCells,
    // 讓 key 這種動作在第 nth 次呼叫時失敗一次。key：'deleteSheet'、'setName'、'setValues:分頁名稱'。
    failAt: (key, nth) => { failing[key] = nth; },
    // 模擬裝置送來的一次請求，回傳解析後的 JSON。
    post: (body) => {
      const out = api.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } });
      return { mime: out.mime, json: JSON.parse(out.text) };
    }
  };
}
