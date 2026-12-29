import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyCharFromEvent, classifyKey, createScanDetector } from '../js/scanner.js';

// 依序餵入一串字元，回傳最後一個字元的時間。
function type(det, text, start, gap, inEditable) {
  let t = start;
  for (let i = 0; i < text.length; i++) {
    if (i > 0) t += gap;
    const r = det.feed({ kind: 'char', char: text.charAt(i), time: t, inEditable: !!inEditable });
    assert.equal(r, null, '字元本身不應該觸發掃描');
  }
  return t;
}

const enter = (det, time, inEditable) => det.feed({ kind: 'enter', time, inEditable: !!inEditable });
const tab = (det, time, inEditable) => det.feed({ kind: 'tab', time, inEditable: !!inEditable });

// ---------- 掃描判定 ----------

test('沒有輸入框時：快速輸入加 Enter 判定為掃描', () => {
  const det = createScanDetector();
  const last = type(det, '4710000000001', 1000, 10, false);
  assert.deepEqual(enter(det, last + 10), { code: '4710000000001', fast: true, startedInEditable: false });
});

test('沒有輸入框時：慢速輸入加 Enter 也收（不看速度）', () => {
  const det = createScanDetector();
  const last = type(det, 'RB-01', 1000, 300, false);
  const r = enter(det, last + 300);
  assert.equal(r.code, 'RB-01');
  assert.equal(r.fast, false);
});

test('沒有輸入框時：少於 3 個字元不算掃描', () => {
  const det = createScanDetector();
  assert.equal(enter(det, type(det, '12', 1000, 10) + 10), null);
  assert.equal(enter(det, type(det, '123', 2000, 10) + 10).code, '123');
});

test('在輸入框裡：人慢慢打字加 Enter 不算掃描', () => {
  const det = createScanDetector();
  const last = type(det, '12345678', 1000, 250, true);
  assert.equal(enter(det, last + 250, true), null);
});

test('在輸入框裡：快速輸入加 Enter 判定為掃描，並標記是從輸入框開始', () => {
  const det = createScanDetector();
  const last = type(det, '4710000000001', 1000, 15, true);
  assert.deepEqual(enter(det, last + 15, true), { code: '4710000000001', fast: true, startedInEditable: true });
});

test('在輸入框裡：快速但少於 6 個字元不算掃描（打字快的人偶爾也會連按幾個鍵）', () => {
  const det = createScanDetector();
  assert.equal(enter(det, type(det, '12345', 1000, 10, true) + 10, true), null);
  assert.equal(enter(det, type(det, '123456', 2000, 10, true) + 10, true).code, '123456');
});

test('在輸入框裡：字元間隔超過 80 毫秒就當成人在打字', () => {
  const det = createScanDetector();
  assert.equal(enter(det, type(det, '4710000000001', 1000, 90, true) + 10, true), null);
  assert.equal(enter(det, type(det, '4710000000001', 5000, 70, true) + 10, true).code, '4710000000001');
});

test('在輸入框裡：中間只要有一次停頓就不算掃描', () => {
  const det = createScanDetector();
  let t = type(det, '4710', 1000, 10, true);
  t = type(det, '0001', t + 200, 10, true);
  assert.equal(enter(det, t + 10, true), null);
});

test('在輸入框裡：字打得快但隔了一下才按 Enter 不算掃描', () => {
  const det = createScanDetector();
  const last = type(det, '47100000', 1000, 10, true);
  assert.equal(enter(det, last + 300, true), null);
});

test('Shift 之類的修飾鍵不會打斷掃描', () => {
  const det = createScanDetector();
  det.feed({ kind: 'modifier', time: 1000 });
  det.feed({ kind: 'char', char: 'A', time: 1005 });
  det.feed({ kind: 'modifier', time: 1010 });
  det.feed({ kind: 'char', char: 'B', time: 1015 });
  det.feed({ kind: 'char', char: '1', time: 1025 });
  assert.equal(enter(det, 1035).code, 'AB1');
});

test('退格、方向鍵等其他按鍵會清掉先前累積的字元', () => {
  const det = createScanDetector();
  type(det, 'ab', 1000, 10);
  det.feed({ kind: 'other', time: 1030 });
  const last = type(det, 'cde', 1040, 10);
  assert.equal(enter(det, last + 10).code, 'cde');
});

test('上一次沒結尾的殘留字元不會接到下一次掃描前面', () => {
  const det = createScanDetector();
  type(det, '999', 1000, 10);
  const last = type(det, '4710000000001', 3000, 10);
  assert.equal(enter(det, last + 10).code, '4710000000001');
});

test('字元過期後才來的 Enter 不算掃描', () => {
  const det = createScanDetector();
  const last = type(det, '4710000000001', 1000, 10);
  assert.equal(enter(det, last + 5000), null);
});

test('沒有任何字元時 Enter 不算掃描', () => {
  const det = createScanDetector();
  assert.equal(enter(det, 1000), null);
});

test('掃描成立後緩衝清空，下一次從頭開始', () => {
  const det = createScanDetector();
  enter(det, type(det, '111111', 1000, 10) + 10);
  assert.equal(enter(det, type(det, '222222', 1200, 10) + 10).code, '222222');
});

test('以 Tab 結尾：快速輸入才算掃描', () => {
  const det = createScanDetector();
  assert.equal(tab(det, type(det, '4710000000001', 1000, 10) + 10).code, '4710000000001');
  assert.equal(tab(det, type(det, '4710000000001', 5000, 300) + 300), null);
});

test('peek 讓呼叫端知道一串輸入是否剛開始', () => {
  const det = createScanDetector();
  assert.equal(det.peek().buffer, '');
  det.feed({ kind: 'char', char: '4', time: 1000, inEditable: true });
  assert.deepEqual(det.peek(), { buffer: '4', startedInEditable: true });
});

// ---------- 按鍵轉字元 ----------

test('keyCharFromEvent 直接採用單一字元的 key', () => {
  assert.equal(keyCharFromEvent({ key: '7', code: 'Digit7', shiftKey: false }), '7');
  assert.equal(keyCharFromEvent({ key: 'A', code: 'KeyA', shiftKey: true }), 'A');
  assert.equal(keyCharFromEvent({ key: '-', code: 'Minus', shiftKey: false }), '-');
});

test('keyCharFromEvent 在輸入法吃掉 key 時改用實體按鍵位置還原', () => {
  assert.equal(keyCharFromEvent({ key: 'Process', code: 'Digit4', shiftKey: false }), '4');
  assert.equal(keyCharFromEvent({ key: 'Unidentified', code: 'KeyA', shiftKey: true }), 'A');
  assert.equal(keyCharFromEvent({ key: 'Unidentified', code: 'KeyA', shiftKey: false }), 'a');
  assert.equal(keyCharFromEvent({ key: 'Process', code: 'Numpad9', shiftKey: false }), '9');
  assert.equal(keyCharFromEvent({ key: 'Process', code: 'Minus', shiftKey: false }), '-');
  assert.equal(keyCharFromEvent({ key: 'Process', code: 'Period', shiftKey: false }), '.');
  assert.equal(keyCharFromEvent({ key: 'Process', code: 'Slash', shiftKey: false }), '/');
});

test('keyCharFromEvent 對非字元按鍵回 null', () => {
  assert.equal(keyCharFromEvent({ key: 'Enter', code: 'Enter' }), null);
  assert.equal(keyCharFromEvent({ key: 'Shift', code: 'ShiftLeft' }), null);
  assert.equal(keyCharFromEvent({ key: 'Unidentified', code: '' }), null);
  assert.equal(keyCharFromEvent({ key: 'ArrowLeft', code: 'ArrowLeft' }), null);
});

test('classifyKey 分出字元、結尾鍵、修飾鍵與其他', () => {
  assert.equal(classifyKey({ key: 'a', code: 'KeyA' }), 'char');
  assert.equal(classifyKey({ key: 'Process', code: 'Digit4' }), 'char');
  assert.equal(classifyKey({ key: 'Enter', code: 'Enter' }), 'enter');
  assert.equal(classifyKey({ key: 'Enter', code: 'NumpadEnter' }), 'enter');
  assert.equal(classifyKey({ key: 'Tab', code: 'Tab' }), 'tab');
  assert.equal(classifyKey({ key: 'Shift', code: 'ShiftLeft' }), 'modifier');
  assert.equal(classifyKey({ key: 'CapsLock', code: 'CapsLock' }), 'modifier');
  assert.equal(classifyKey({ key: 'Backspace', code: 'Backspace' }), 'other');
  assert.equal(classifyKey({ key: 'Escape', code: 'Escape' }), 'other');
});

test('classifyKey 把螢幕鍵盤送來、認不出的按鍵當成不相干（不清緩衝）', () => {
  assert.equal(classifyKey({ key: 'Unidentified', code: '' }), 'modifier');
});
