// 假的 Google Apps Script 環境：用記憶體裡的「試算表」跑 apps-script/Code.gs 裡只在 Google 執行的那一段
// （doPost、setup、選單）。這是照文件寫的模型，不是真的 Google；真的要在使用者帳號裡部署後才試得到。

import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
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
    getName: () => name,
    getLastRow: () => cells.length,
    getMaxRows: () => sheet.maxRows,
    insertRowsAfter: (after, count) => {
      if (after !== sheet.maxRows) throw new Error('測試模型只支援在最後面加列');
      sheet.maxRows += count;
      return sheet;
    },
    setFrozenRows: (n) => { sheet.frozen = n; },
    getProtections: () => sheet.protections,
    protect: () => {
      const p = { warningOnly: false, description: '', setWarningOnly(v) { p.warningOnly = v; return p; }, setDescription(d) { p.description = d; return p; } };
      sheet.protections.push(p);
      return p;
    },
    getRange: (row, col, numRows, numCols) => {
      const rows = numRows === undefined ? 1 : numRows;
      const cols = numCols === undefined ? 1 : numCols;
      if (row < 1 || col < 1 || rows < 1 || cols < 1 || row + rows - 1 > sheet.maxRows || col + cols - 1 > sheet.maxCols) throw new Error(OUTSIDE);
      const range = {
        setNumberFormat: () => range,
        setValues: (values) => {
          if (values.length !== rows || values.some((r) => r.length !== cols)) throw new Error('資料的列數或欄數和範圍不符');
          values.forEach((r, i) => {
            while (cells.length < row + i) cells.push([]);
            r.forEach((v, j) => { cells[row - 1 + i][col - 1 + j] = String(v); });
          });
          return range;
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

// 建立一個假的環境並載入 Code.gs。answers：使用者在提示視窗的回答（依序）。
export function loadScript(options) {
  const opts = options || {};
  const sheets = {};
  const props = {};
  const ui = { alerts: [], prompts: [], dialogs: [], menus: [], toasts: [], logs: [], answers: (opts.answers || []).slice() };
  const lock = { busy: false, held: 0 };

  const Button = { OK: 'OK', CANCEL: 'CANCEL' };
  const uiApi = {
    Button: Button,
    ButtonSet: { OK_CANCEL: 'OK_CANCEL' },
    alert: function (a, b, c) {
      ui.alerts.push(b === undefined ? String(a) : String(a) + '｜' + String(b));
      if (c === undefined) return Button.OK;
      const next = ui.answers.shift();
      return next === undefined || next === true ? Button.OK : Button.CANCEL;
    },
    prompt: function (title, message) {
      ui.prompts.push(String(title) + '｜' + String(message));
      const next = ui.answers.shift();
      return {
        getSelectedButton: () => (next === undefined || next === null ? Button.CANCEL : Button.OK),
        getResponseText: () => (next === undefined || next === null ? '' : String(next))
      };
    },
    showModalDialog: (output, title) => { ui.dialogs.push({ title: title, html: output.html }); },
    createMenu: (name) => {
      const menu = { name: name, items: [], addItem(label, fn) { menu.items.push([label, fn]); return menu; }, addToUi() { ui.menus.push(menu); } };
      return menu;
    }
  };

  const book = {
    getSheetByName: (name) => sheets[name] || null,
    insertSheet: (name) => { sheets[name] = fakeSheet(name); return sheets[name]; },
    toast: (message, title) => { ui.toasts.push(String(title || '') + '｜' + String(message)); }
  };

  const globals = {
    SpreadsheetApp: { getActiveSpreadsheet: () => book, getUi: () => uiApi, ProtectionType: { SHEET: 'SHEET' } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (lock.busy) return false; lock.held += 1; return true; }, releaseLock: () => { lock.held -= 1; } }) },
    ContentService: {
      MimeType: { JSON: 'JSON', TEXT: 'TEXT' },
      createTextOutput: (text) => { const out = { text: text, mime: '', setMimeType(m) { out.mime = m; return out; } }; return out; }
    },
    HtmlService: { createHtmlOutput: (html) => { const out = { html: html, setWidth() { return out; }, setHeight() { return out; } }; return out; } },
    Utilities: { getUuid: () => randomUUID() },
    console: { log: (message) => { ui.logs.push(String(message)); } }
  };

  const names = Object.keys(globals);
  const run = new Function(names.join(','), SOURCE + '\nreturn { doPost: doPost, doGet: doGet, setup: setup, onOpen: onOpen, showLink: showLink, resetKey: resetKey, changeUrl: typeof changeUrl === "function" ? changeUrl : null };');
  const api = run.apply(null, names.map((n) => globals[n]));

  return {
    api: api,
    sheets: sheets,
    props: props,
    ui: ui,
    lock: lock,
    // 模擬裝置送來的一次請求，回傳解析後的 JSON。
    post: (body) => {
      const out = api.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } });
      return { mime: out.mime, json: JSON.parse(out.text) };
    }
  };
}
