// 紀錄頁選日期：一排按鈕，下面一行寫現在看的是哪幾天、左右箭頭換前後；按「自選」才出現月曆，點開始和結束兩天。
// 零售和批發共用。這裡只管選了哪幾天，要怎麼篩選由 view-sales.js 決定。

import { dayKey, monthStart, monthRange, dateRange, stepRange, rangeKind, rangeText, monthDays } from './core.js';
import { h, clear } from './ui.js';

const NAMES = { all: '全部', today: '今天', yesterday: '昨天', month: '本月', last: '上個月', custom: '自選' };
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

// kinds：要哪幾個按鈕，第一個是預設的。future：可不可以選以後的日期。onChange()：換了日期。
// 回傳 { range() 現在選的 { from, to }（空白是不限）, refresh() 照現在的日期重畫（跨日用）, reset() 回到預設 }。
export function datePicker(box, kinds, future, onChange) {
  let kind = kinds[0];
  let custom = null;      // kind 是 'custom' 時選的 { from, to }
  let open = false;       // 月曆開著
  let half = false;       // 月曆點了開始那一天，還沒點結束
  let shownMonth = '';    // 月曆翻到哪個月（那個月的 1 號）

  const buttons = h('div', { class: 'date-kinds', role: 'group', 'aria-label': '看哪幾天' }, kinds.concat('custom').map(function (k) {
    return h('button', { type: 'button', text: NAMES[k], dataset: { date: k } });
  }));
  const prev = h('button', { type: 'button', class: 'btn on-leaf', text: '‹', dataset: { step: '-1' } });
  const next = h('button', { type: 'button', class: 'btn on-leaf', text: '›', dataset: { step: '1' } });
  const label = h('span', { class: 'date-text', role: 'status' });
  const line = h('div', { class: 'date-line' }, [prev, label, next]);
  const calendar = h('div', { class: 'date-cal' });
  [buttons, calendar, line].forEach(function (el) { box.appendChild(el); });

  function today() {
    return dayKey(Date.now());
  }

  function range() {
    return kind === 'custom' ? custom : dateRange(kind, today());
  }

  // 選到的剛好是哪個按鈕，就算按了那個按鈕：放著過了一夜，「今天」才會跟著換。
  function choose(next) {
    kind = rangeKind(next, today(), kinds) || 'custom';
    custom = next;
  }

  function drawCalendar() {
    calendar.hidden = !open;
    clear(calendar);
    if (!open) return;
    const now = range();
    const cells = monthDays(shownMonth).map(function (day) {
      if (day === '') return h('span');
      const edge = day === now.from || day === now.to;
      return h('button', {
        type: 'button', class: edge ? 'end' : day > now.from && day < now.to ? 'in' : '', text: String(parseInt(day.slice(8), 10)),
        disabled: !future && day > today(), 'aria-label': rangeText({ from: day, to: day }, today()), 'aria-pressed': edge ? 'true' : 'false', dataset: { day: day }
      });
    });
    calendar.appendChild(h('div', { class: 'date-month' }, [
      h('button', { type: 'button', text: '‹', 'aria-label': '前一個月', dataset: { month: '-1' } }),
      h('b', { text: parseInt(shownMonth.slice(0, 4), 10) + ' 年 ' + parseInt(shownMonth.slice(5, 7), 10) + ' 月' }),
      h('button', { type: 'button', text: '›', 'aria-label': '後一個月', disabled: !future && shownMonth >= monthStart(today()), dataset: { month: '1' } })
    ]));
    calendar.appendChild(h('div', { class: 'date-grid' }, WEEK.map(function (w) { return h('small', { text: w }); }).concat(cells)));
    calendar.appendChild(h('p', { class: 'date-tip', text: half ? '再點結束那一天；只看這一天就不用點。' : '點開始和結束兩天。' }));
  }

  function draw() {
    const now = range();
    Array.prototype.forEach.call(buttons.children, function (b) {
      const k = b.getAttribute('data-date');
      b.setAttribute('aria-pressed', (open ? k === 'custom' : k === kind) ? 'true' : 'false');
      if (k === 'custom') b.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    const back = stepRange(now, -1);
    const ahead = stepRange(now, 1);
    const unit = now.from === now.to ? '一天' : '一個月';
    line.hidden = now.from === '';
    label.textContent = now.from === '' ? '' : rangeText(now, today());
    prev.hidden = next.hidden = open || !back;
    prev.setAttribute('aria-label', '前' + unit);
    next.setAttribute('aria-label', '後' + unit);
    next.disabled = !ahead || (!future && ahead.from > today());
    drawCalendar();
  }

  function changed() {
    draw();
    onChange();
  }

  buttons.addEventListener('click', function (e) {
    const btn = e.target.closest('[data-date]');
    if (!btn) return;
    const k = btn.getAttribute('data-date');
    half = false;
    if (k !== 'custom') {
      kind = k;
      open = false;
      changed();
      return;
    }
    // 自選：打開月曆，先停在現在看的那幾天；再按一次收起來，選的日期留著。
    open = !open;
    const to = range().to;
    shownMonth = monthStart(to === '' || (!future && to > today()) ? today() : to);
    draw();
  });

  line.addEventListener('click', function (e) {
    const btn = e.target.closest('[data-step]');
    if (!btn) return;
    choose(stepRange(range(), parseInt(btn.getAttribute('data-step'), 10)));
    changed();
  });

  calendar.addEventListener('click', function (e) {
    const turn = e.target.closest('[data-month]');
    if (turn) {
      const dir = turn.getAttribute('data-month');
      shownMonth = stepRange(monthRange(shownMonth), parseInt(dir, 10)).from;
      drawCalendar();
      focus('[data-month="' + dir + '"]');
      return;
    }
    const cell = e.target.closest('[data-day]');
    if (!cell) return;
    const day = cell.getAttribute('data-day');
    const start = range().from;
    choose(!half ? { from: day, to: day } : day < start ? { from: day, to: start } : { from: start, to: day });
    half = !half;
    changed();
    focus('[data-day="' + day + '"]');
  });

  // 月曆整個重畫，用鍵盤操作時游標要留在原本那一顆。
  function focus(selector) {
    const el = calendar.querySelector(selector);
    if (el) el.focus({ preventScroll: true });
  }

  draw();
  return {
    range: range,
    refresh: draw,
    reset: function () {
      kind = kinds[0];
      open = half = false;
      draw();
    }
  };
}
