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
  // 欄位左右移動之後，記在「第幾欄」上的東西都要跟著移。to：原本的欄 → 新的欄（0 是刪掉了）；
  // 插入新欄時 from、count 是「從哪一欄的右邊插入、插入幾欄」，新的欄沿用 from 那一欄的樣子。
  const moveCols = (to, from, count) => {
    const fresh = Array.from({ length: count || 0 }, (x, n) => from + 1 + n);
    const span = (one) => {           // 一段連續的欄 { col, cols } 移動之後的樣子；整段都刪掉了回 null
      const left = Array.from({ length: one.cols }, (x, n) => one.col + n).filter((col) => to(col) > 0);
      if (left.length === 0) return null;
      const end = to(left[left.length - 1]);
      return { col: to(left[0]), cols: end - to(left[0]) + 1 };
    };
    ['checkboxes', 'validations', 'notes', 'formulas'].forEach((name) => {
      const moved = {};
      Object.keys(sheet[name]).forEach((key) => {
        const at = key.split(',').map(Number);
        if (to(at[1]) > 0) moved[at[0] + ',' + to(at[1])] = sheet[name][key];
        if (at[1] === from && (name === 'checkboxes' || name === 'validations')) fresh.forEach((col) => { moved[at[0] + ',' + col] = sheet[name][key]; });
      });
      sheet[name] = moved;
    });
    ['hiddenCols', 'widths'].forEach((name) => {
      const moved = {};
      Object.keys(sheet[name]).forEach((col) => {
        if (to(Number(col)) > 0) moved[to(Number(col))] = sheet[name][col];
        if (Number(col) === from) fresh.forEach((one) => { moved[one] = sheet[name][col]; });
      });
      sheet[name] = moved;
    });
    sheet.formats = sheet.formats.map((f) => {
      const next = span(f);
      if (!next) return null;
      if (f.col + f.cols - 1 === from) next.cols += count;
      return Object.assign({}, f, next);
    }).filter((f) => f !== null);
    // 下拉選單指到的名單也跟著移（同一個規則物件好幾格共用，只移一次）。
    const rules = new Set();
    Object.values(sheet.book ? sheet.book.sheets : {}).forEach((one) => { Object.values(one.validations).forEach((rule) => { if (rule.list.sheet === sheet.name) rules.add(rule); }); });
    rules.forEach((rule) => {
      const next = span(rule.list);
      if (!next) throw new Error('測試模型不支援刪掉下拉選單的名單');
      rule.list = Object.assign({}, rule.list, next);
    });
  };
  const sheet = {
    name: name,
    cells: cells,
    maxRows: 1000,
    maxCols: 26,
    frozen: 0,
    protections: [],
    rangeProtections: [],   // 範圍的「編輯前先提醒」：{ row, col, rows, cols, warningOnly, description }
    checkboxes: {},         // 哪些格子是核取方塊：'列,欄' → true
    validations: {},        // 哪些格子有下拉選單之類的規則：'列,欄' → 規則
    formats: [],            // 設過的數字格式（後設的蓋掉先設的）：{ row, col, rows, cols, format }
    hiddenCols: {},         // 隱藏的欄：欄 → true
    notes: {},              // 註解：'列,欄' → 文字
    formulas: {},           // 被當成公式的格子：'列,欄' → 寫進去的字（開頭是 =）
    hidden: false,
    widths: {},
    calls: { getValues: 0, setValues: 0, deleteRow: 0, setTabColor: 0, setNote: 0 },   // 這個分頁被讀、被寫、被刪列、改標籤顏色、寫註解各幾次（測試用）
    getName: () => sheet.name,
    tabColor: null,         // 分頁標籤的顏色（null 是沒有設）
    setTabColor: (color) => {
      if (sheet.book) sheet.book.maybeFail('setTabColor:' + sheet.name);
      sheet.calls.setTabColor += 1;
      sheet.tabColor = color === null || color === undefined ? null : String(color);
      return sheet;
    },
    getTabColor: () => sheet.tabColor,
    // 一次刪掉連續幾列（從 row 開始往下 count 列）。
    deleteRows: (row, count) => {
      if (sheet.book) sheet.book.maybeFail('deleteRows:' + sheet.name);
      if (row < 1 || count < 1 || row + count - 1 > sheet.maxRows) throw new Error(OUTSIDE);
      for (let n = 0; n < count; n++) {
        if (sheet.book) sheet.book.failingOff = true;
        try { sheet.deleteRow(row); } finally { if (sheet.book) sheet.book.failingOff = false; }
        sheet.calls.deleteRow -= 1;
      }
      return sheet;
    },
    hideSheet: () => { sheet.hidden = true; return sheet; },
    isSheetHidden: () => sheet.hidden,
    setColumnWidth: (col, px) => { sheet.widths[col] = px; return sheet; },
    isColumnHiddenByUser: (col) => !!sheet.hiddenCols[col],
    hideColumns: (col, count) => { for (let n = 0; n < (count || 1); n++) sheet.hiddenCols[col + n] = true; return sheet; },
    showColumns: (col, count) => { for (let n = 0; n < (count || 1); n++) delete sheet.hiddenCols[col + n]; return sheet; },
    // 刪掉一列：下面的列往上遞補（核取方塊、下拉選單、註解的記號也跟著移）。
    deleteRow: (row) => {
      if (sheet.book) sheet.book.maybeFail('deleteRow:' + sheet.name);
      if (row < 1 || row > sheet.maxRows) throw new Error(OUTSIDE);
      sheet.calls.deleteRow += 1;
      cells.splice(row - 1, 1);
      const shift = (marks) => {
        const moved = {};
        Object.keys(marks).forEach((key) => {
          const at = key.split(',').map(Number);
          if (at[0] === row) return;
          moved[(at[0] > row ? at[0] - 1 : at[0]) + ',' + at[1]] = marks[key];
        });
        return moved;
      };
      sheet.checkboxes = shift(sheet.checkboxes);
      sheet.validations = shift(sheet.validations);
      sheet.notes = shift(sheet.notes);
      sheet.formulas = shift(sheet.formulas);
      sheet.maxRows -= 1;
      return sheet;
    },
    getLastRow: () => cells.length,
    getMaxRows: () => sheet.maxRows,
    getFrozenRows: () => sheet.frozen,
    getMaxColumns: () => sheet.maxCols,
    // 刪掉連續幾欄：右邊的往左遞補，勾選格、下拉選單、註解、公式、格式、隱藏、欄寬都跟著移。
    deleteColumns: (start, count) => {
      if (sheet.book) sheet.book.maybeFail('deleteColumns:' + sheet.name);
      if (start < 1 || count < 1 || start + count - 1 > sheet.maxCols || count >= sheet.maxCols) throw new Error(OUTSIDE);
      cells.forEach((row) => { row.splice(start - 1, count); });
      moveCols((col) => (col < start ? col : (col < start + count ? 0 : col - count)));
      sheet.maxCols -= count;
      return sheet;
    },
    // 在第 after 欄右邊加幾欄空白的。新的欄沿用左邊那一欄的格式、隱藏、欄寬與驗證規則
    // （真的 Google 至少沿用格式；規則也沿用是照最壞的情況模擬，勾選格跑到不該有的欄時測試才看得到）。
    insertColumnsAfter: (after, count) => {
      if (sheet.book) sheet.book.maybeFail('insertColumnsAfter:' + sheet.name);
      if (after < 1 || after > sheet.maxCols || count < 1) throw new Error(OUTSIDE);
      cells.forEach((row) => { if (row.length > after) row.splice(after, 0, ...Array.from({ length: count }, () => undefined)); });
      moveCols((col) => (col <= after ? col : col + count), after, count);
      sheet.maxCols += count;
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
      // 這一格最後設的數字格式（沒設過是 undefined）。
      const formatAt = (r, c) => {
        for (let n = sheet.formats.length - 1; n >= 0; n--) {
          const f = sheet.formats[n];
          if (r >= f.row && r < f.row + f.rows && c >= f.col && c < f.col + f.cols) return f.format;
        }
        return undefined;
      };
      // 寫進一格：核取方塊的格子存布林值；設成數字格式的格子，數字與布林值照原樣存（和真的一樣）；
      // 其他的（純文字，或沒設過格式——這個模型一律當純文字）存成字串。
      const put = (r, c, v) => {
        // 有下拉選單、而且設成「不收名單以外的字」的格子：小程式寫進去的字不在名單裡就丟錯（和真的一樣）。空白可以。
        const rule = sheet.validations[r + ',' + c];
        if (rule && !rule.allowInvalid && String(v) !== '') {
          const from = sheet.book.sheets[rule.list.sheet];
          const allowed = rule.values ? rule.values.slice() : [];
          for (let i = 0; !rule.values && i < rule.list.rows; i++) {
            for (let j = 0; j < rule.list.cols; j++) {
              const one = from && from.cells[rule.list.row - 1 + i] ? from.cells[rule.list.row - 1 + i][rule.list.col - 1 + j] : undefined;
              if (one !== undefined && one !== '') allowed.push(String(one));
            }
          }
          if (allowed.indexOf(String(v)) < 0) throw new Error('您在儲存格輸入的資料違反了此儲存格所設定的資料驗證規則（第 ' + r + ' 列第 ' + c + ' 欄：' + String(v) + '）');
        }
        while (cells.length < r) cells.push([]);
        // 開頭是 = 的字會被當成公式——就算那一格設成純文字格式也一樣（2026-12-31 在真的 Google 上演練時看到的）。
        // 這個模型不會算公式：格子的值一律變成 #ERROR!，原本的字記在 formulas，getFormula 讀得到。
        delete sheet.formulas[r + ',' + c];
        if (typeof v === 'string' && v.charAt(0) === '=' && !sheet.checkboxes[r + ',' + c]) {
          sheet.formulas[r + ',' + c] = v;
          cells[r - 1][c - 1] = '#ERROR!';
          return;
        }
        if (sheet.checkboxes[r + ',' + c]) cells[r - 1][c - 1] = v === true || String(v).toUpperCase() === 'TRUE';
        else if ((typeof v === 'number' || typeof v === 'boolean') && formatAt(r, c) !== undefined && formatAt(r, c) !== '@') cells[r - 1][c - 1] = v;
        // 假設狀況（預設關著）：試算表連純文字的格子也把「年-月-日 時:分:秒」自動轉成日期。演練程式要看得出來。
        else if (sheet.book && sheet.book.quirks.parseDates && typeof v === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) cells[r - 1][c - 1] = new Date(v.replace(' ', 'T') + 'Z');
        else cells[r - 1][c - 1] = String(v);
      };
      const each = (fn) => { for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) fn(row + i, col + j); };
      // 最後面整列都沒有內容的列不算（getLastRow 只算到有內容的最後一列）。
      const trim = () => {
        while (cells.length > 0 && (cells[cells.length - 1] || []).every((v) => v === undefined || v === '')) cells.pop();
      };
      const range = {
        at: { sheet: sheet, row: row, col: col, rows: rows, cols: cols },
        setNumberFormat: (format) => { sheet.formats.push({ row: row, col: col, rows: rows, cols: cols, format: format }); return range; },
        // 清掉內容：核取方塊的格子變成沒打勾（它一定有值），其他的變成空的。
        clearContent: () => {
          each((r, c) => {
            if (!cells[r - 1]) return;
            if (sheet.checkboxes[r + ',' + c]) cells[r - 1][c - 1] = false;
            else cells[r - 1][c - 1] = undefined;
          });
          trim();
          return range;
        },
        // 拿掉核取方塊與下拉選單。和真的一樣：原本是核取方塊的格子，裡面的 TRUE／FALSE 會留下來。
        clearDataValidations: () => {
          each((r, c) => { delete sheet.checkboxes[r + ',' + c]; delete sheet.validations[r + ',' + c]; });
          return range;
        },
        // 一格只有一個規則：設了下拉選單，原本的勾選格就不見了（反過來也是，見 insertCheckboxes）。
        setDataValidation: (rule) => { each((r, c) => { delete sheet.checkboxes[r + ',' + c]; sheet.validations[r + ',' + c] = rule; }); return range; },
        // 這一格（範圍的左上角）的規則：勾選格、下拉選單，沒有就是 null。只做演練程式讀得到的那幾項。
        getDataValidation: () => {
          const key = row + ',' + col;
          if (sheet.checkboxes[key]) return { getCriteriaType: () => 'CHECKBOX', getCriteriaValues: () => [], getAllowInvalid: () => false };
          const rule = sheet.validations[key];
          if (!rule) return null;
          if (rule.values) return { getCriteriaType: () => 'VALUE_IN_LIST', getCriteriaValues: () => [rule.values.slice(), rule.dropdown], getAllowInvalid: () => rule.allowInvalid };
          const source = sheet.book.sheets[rule.list.sheet].getRange(rule.list.row, rule.list.col, rule.list.rows, rule.list.cols);
          return { getCriteriaType: () => 'VALUE_IN_RANGE', getCriteriaValues: () => [source, rule.dropdown], getAllowInvalid: () => rule.allowInvalid };
        },
        // 整個範圍每一格的規則（沒有的是 null）。
        getDataValidations: () => {
          const out = [];
          for (let i = 0; i < rows; i++) {
            const line = [];
            for (let j = 0; j < cols; j++) line.push(sheet.getRange(row + i, col + j).getDataValidation());
            out.push(line);
          }
          return out;
        },
        getA1Notation: () => {
          const letters = (n) => { let out = ''; for (let v = n; v > 0; v = Math.floor((v - 1) / 26)) out = String.fromCharCode(65 + ((v - 1) % 26)) + out; return out; };
          const first = letters(col) + row;
          return rows === 1 && cols === 1 ? first : first + ':' + letters(col + cols - 1) + (row + rows - 1);
        },
        getNumberFormat: () => { const f = formatAt(row, col); return f === undefined ? '0.###############' : f; },
        setNote: (text) => {
          if (sheet.book) sheet.book.maybeFail('setNote:' + sheet.name);
          sheet.calls.setNote += 1;
          each((r, c) => { sheet.notes[r + ',' + c] = String(text); });
          return range;
        },
        setWrap: () => range,
        getNote: () => sheet.notes[row + ',' + col] || '',
        clearNote: () => {
          if (sheet.book) sheet.book.maybeFail('clearNote:' + sheet.name);
          each((r, c) => { delete sheet.notes[r + ',' + c]; });
          return range;
        },
        // 這一格如果被當成公式，回寫進去的那串字；不是公式回空字串（和真的一樣）。
        getFormula: () => sheet.formulas[row + ',' + col] || '',
        getFormulas: () => {
          const out = [];
          for (let i = 0; i < rows; i++) {
            const line = [];
            for (let j = 0; j < cols; j++) line.push(sheet.formulas[(row + i) + ',' + (col + j)] || '');
            out.push(line);
          }
          return out;
        },
        setValues: (values) => {
          if (sheet.book) sheet.book.maybeFail('setValues:' + sheet.name);
          sheet.calls.setValues += 1;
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
        // 插入核取方塊。和真的一樣：範圍裡每一格都變成沒打勾（原本的內容不留）。
        insertCheckboxes: () => {
          each((r, c) => {
            delete sheet.validations[r + ',' + c];
            sheet.checkboxes[r + ',' + c] = true;
            put(r, c, false);
          });
          return range;
        },
        protect: () => {
          const p = { row: row, col: col, rows: rows, cols: cols, warningOnly: false, description: '', isWarningOnly() { return p.warningOnly; }, setWarningOnly(v) { p.warningOnly = v; return p; }, setDescription(d) { p.description = d; return p; } };
          sheet.rangeProtections.push(p);
          return p;
        },
        getValues: () => {
          sheet.calls.getValues += 1;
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
  const lock = { busy: false, held: 0, wait: 0 };   // wait：每次等鎖花掉幾毫秒（模擬前面有別台在同步）
  const ops = [];           // 做過哪些會動到分頁結構的事（測試用來看順序）
  const propOps = [];       // 讀寫過哪些指令碼屬性
  // 測試用：讓某一種動作在第 n 次呼叫時失敗一次（模擬 Google 那邊做到一半出錯）。
  const failing = {};
  const failText = {};
  const maybeFail = (key) => {
    if (book.failingOff) return;
    if (!Object.prototype.hasOwnProperty.call(failing, key)) return;
    failing[key] -= 1;
    if (failing[key] === 0) {
      delete failing[key];
      const text = failText[key];
      delete failText[key];
      // { raw: 值 }：直接丟那個值（不是 Error、沒有出錯位置），模擬程式直接 throw 一個字串。
      if (text && typeof text === 'object') throw text.raw;
      throw new Error(text === undefined ? '測試故意讓這一步失敗：' + key : text);
    }
  };
  const totalCells = () => Object.keys(sheets).reduce((sum, key) => sum + sheets[key].maxRows * sheets[key].maxCols, 0);

  // 小程式看到的時鐘。skew：把「現在」往後撥幾毫秒（模擬詢問視窗開著、使用者過了很久才按）。
  const clock = { skew: 0 };
  // quirks：假設真的 Google 有某種不一樣的行為（見 put）。hooks.flush：小程式呼叫 flush() 的那一刻要發生的事
  // （模擬這段時間有人動了試算表），只做一次。
  const quirks = { parseDates: false };
  const hooks = { flush: null };
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(Date.now() + clock.skew);
      else super(...args);
    }
    static now() { return Date.now() + clock.skew; }
  }
  // 取出下一個回答。寫成 { answer: 值, waitMs: 毫秒 } 表示使用者過了這麼久才按；
  // 寫成函式表示「視窗開著的這段時間發生了這些事」——先執行它，它回傳的才是回答。
  const nextAnswer = () => {
    let next = ui.answers.shift();
    if (typeof next === 'function') next = next();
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
    quirks: quirks,
    cellLimit: opts.cellLimit || Infinity,   // 整份試算表最多幾格（測「空間不夠」用）
    getId: () => 'FAKEspreadsheetID_0123456789-abcdefghij',
    getSheetByName: (name) => sheets[name] || null,
    getSheets: () => Object.keys(sheets).map((key) => sheets[key]),
    getNumSheets: () => Object.keys(sheets).length,
    insertSheet: (name, index) => {
      maybeFail('insertSheet');
      if (index !== undefined && (index < 0 || index > Object.keys(sheets).length)) throw new Error('分頁的位置超出範圍');
      if (sheets[name]) throw new Error('已經有叫「' + name + '」的分頁');
      if (totalCells() + 1000 * 26 > book.cellLimit) throw new Error('This action would increase the number of cells in the workbook above the limit.');
      const made = fakeSheet(name);
      made.book = book;
      // 照位置排進去：物件的鍵照加入的順序排，所以整個重排一次。
      const order = Object.keys(sheets).map((key) => [key, sheets[key]]);
      order.splice(index === undefined ? order.length : index, 0, [name, made]);
      order.forEach((pair) => { delete sheets[pair[0]]; });
      order.forEach((pair) => { sheets[pair[0]] = pair[1]; });
      ops.push('insertSheet:' + name);
      return made;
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

  // Utilities.formatDate：只做小程式用到的三種寫法。
  const formatDate = (date, zone, pattern) => {
    const parts = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(date).forEach((part) => { parts[part.type] = part.value; });
    const day = parts.year + '-' + parts.month + '-' + parts.day;
    if (pattern === 'yyyy-MM-dd') return day;
    if (pattern === 'yyyy-MM-dd HH:mm') return day + ' ' + parts.hour + ':' + parts.minute;
    if (pattern === 'yyyy-MM-dd HH:mm:ss') return day + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second;
    throw new Error('測試模型不認得這個時間寫法：' + pattern);
  };

  const globals = {
    Date: FakeDate,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => book,
      getUi: () => uiApi,
      flush: () => { if (hooks.flush) { const fn = hooks.flush; hooks.flush = null; fn(); } },
      ProtectionType: { SHEET: 'SHEET', RANGE: 'RANGE' },
      // 下拉選單的規則：做「從某個範圍選」和「從寫好的幾個字選」這兩種。
      newDataValidation: () => {
        const rule = { list: null, dropdown: false, allowInvalid: true };
        const builder = {
          requireValueInRange(range, dropdown) { rule.list = { sheet: range.at.sheet.name, row: range.at.row, col: range.at.col, rows: range.at.rows, cols: range.at.cols }; rule.dropdown = dropdown !== false; return builder; },
          requireValueInList(values, dropdown) { rule.list = { sheet: null }; rule.values = values.slice(); rule.dropdown = dropdown !== false; return builder; },
          setAllowInvalid(allow) { rule.allowInvalid = !!allow; return builder; },
          build() { if (!rule.list) throw new Error('測試模型的下拉選單一定要指定來源範圍'); return rule; }
        };
        return builder;
      }
    },
    // propOps：小程式讀寫過哪些指令碼屬性（'get:KEY'、'set:KEY'、'delete:KEY'）。Google 對讀寫次數有每日上限，測試用它來數。
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => { maybeFail('getProperty:' + k); propOps.push('get:' + k); return Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null; },
      setProperty: (k, v) => { propOps.push('set:' + k); if (opts.failProperty && opts.failProperty(k, v)) throw new Error('寫入指令碼屬性失敗（測試故意的）'); props[k] = String(v); },
      deleteProperty: (k) => { propOps.push('delete:' + k); delete props[k]; },
      getKeys: () => { propOps.push('keys'); return Object.keys(props); }
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { clock.skew += lock.wait; if (lock.busy) return false; lock.held += 1; return true; }, releaseLock: () => { lock.held -= 1; } }) },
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
  const run = new Function(names.join(','), SOURCE + (opts.extra || '') + '\nreturn { doPost: doPost, doGet: doGet, setup: setup, onOpen: onOpen, showLink: showLink, resetKey: resetKey, changeUrl: typeof changeUrl === "function" ? changeUrl : null, showDevices: typeof showDevices === "function" ? showDevices : null, archiveTry: typeof archiveTry === "function" ? archiveTry : null, archiveGo: typeof archiveGo === "function" ? archiveGo : null, archive_: typeof archive_ === "function" ? archive_ : null, productsRefresh: typeof productsRefresh === "function" ? productsRefresh : null, productsSend: typeof productsSend === "function" ? productsSend : null, productsAddVendor: typeof productsAddVendor === "function" ? productsAddVendor : null' + more + ' };');
  const api = run.apply(null, names.map((n) => globals[n]));

  return {
    api: api,
    book: book,
    sheets: sheets,
    props: props,
    ui: ui,
    lock: lock,
    clock: clock,
    quirks: quirks,
    hooks: hooks,
    ops: ops,
    propOps: propOps,
    totalCells: totalCells,
    // 讓 key 這種動作在第 nth 次呼叫時失敗一次。key：'deleteSheet'、'setName'、'setValues:分頁名稱'、'deleteColumns:分頁名稱'、'deleteRow:分頁名稱'。
    // 第三個參數：失敗時的訊息（沒給就是「測試故意讓這一步失敗：…」）。
    failAt: (key, nth, text) => { failing[key] = nth; if (text !== undefined) failText[key] = text; },
    // 模擬裝置送來的一次請求，回傳解析後的 JSON。
    post: (body) => {
      const out = api.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } });
      return { mime: out.mime, json: JSON.parse(out.text) };
    }
  };
}
