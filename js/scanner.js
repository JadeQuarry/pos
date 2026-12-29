// 掃描槍判定。掃描槍對裝置來說就是一把打字很快、最後按 Enter 的鍵盤。
// 這裡只做判斷，不碰畫面：把按鍵一個個餵進來，成立時回傳條碼。

const MODIFIER_KEYS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'NumLock', 'ScrollLock', 'Fn', 'FnLock'];

const SHIFT_DIGITS = ')!@#$%^&*(';

const CODE_CHARS = {
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  Period: ['.', '>'],
  Comma: [',', '<'],
  Slash: ['/', '?'],
  Semicolon: [';', ':'],
  Space: [' ', ' '],
  NumpadSubtract: ['-', '-'],
  NumpadAdd: ['+', '+'],
  NumpadDecimal: ['.', '.'],
  NumpadDivide: ['/', '/'],
  NumpadMultiply: ['*', '*']
};

// 把一次按鍵還原成字元。平常直接用 key；中文輸入法啟用時 key 會變成
// "Process" 或 "Unidentified"，這時改用實體按鍵位置（code）還原。
export function keyCharFromEvent(ev) {
  const key = ev.key;
  if (typeof key === 'string' && key.length === 1) return key;
  const code = ev.code || '';
  const shift = !!ev.shiftKey;
  let m = /^Digit(\d)$/.exec(code);
  if (m) return shift ? SHIFT_DIGITS.charAt(parseInt(m[1], 10)) : m[1];
  m = /^Numpad(\d)$/.exec(code);
  if (m) return m[1];
  m = /^Key([A-Z])$/.exec(code);
  if (m) return shift ? m[1] : m[1].toLowerCase();
  if (CODE_CHARS[code]) return CODE_CHARS[code][shift ? 1 : 0];
  return null;
}

export function classifyKey(ev) {
  const key = ev.key;
  const code = ev.code || '';
  if (key === 'Enter' || code === 'Enter' || code === 'NumpadEnter') return 'enter';
  if (key === 'Tab' || code === 'Tab') return 'tab';
  if (MODIFIER_KEYS.indexOf(key) >= 0) return 'modifier';
  if (keyCharFromEvent(ev) !== null) return 'char';
  // 螢幕鍵盤（輸入法）送來的按鍵沒有可用資訊，當成不相干，不要清掉緩衝。
  if ((key === 'Unidentified' || key === 'Process' || key === undefined) && !code) return 'modifier';
  return 'other';
}

// minLength：沒有輸入框時，至少幾個字元才算條碼
// minFastLength：在輸入框裡，至少幾個連續快速字元才算掃描
// fastGapMs：字元間隔在這個毫秒數內算「快」
// （在輸入框裡門檻設得嚴：掃描槍每字只隔幾毫秒到幾十毫秒，人打字再快也很難連 6 鍵都在 80 毫秒內）
// idleResetMs：超過這個毫秒數沒有新字元，之前累積的就作廢
export function createScanDetector(options) {
  const opts = options || {};
  const minLength = opts.minLength || 3;
  const minFastLength = opts.minFastLength || 6;
  const fastGapMs = opts.fastGapMs || 80;
  const idleResetMs = opts.idleResetMs || 500;

  let buffer = '';
  let lastTime = 0;
  let fast = true;
  let startedInEditable = false;

  function reset() {
    buffer = '';
    lastTime = 0;
    fast = true;
    startedInEditable = false;
  }

  function feed(input) {
    const kind = input.kind;
    const time = input.time;
    if (kind === 'modifier') return null;
    if (kind === 'char') {
      if (buffer !== '' && time - lastTime > idleResetMs) reset();
      if (buffer === '') {
        startedInEditable = !!input.inEditable;
        fast = true;
      } else if (time - lastTime > fastGapMs) {
        fast = false;
      }
      buffer += input.char;
      lastTime = time;
      return null;
    }
    if (kind === 'enter' || kind === 'tab') {
      if (buffer === '') return null;
      const gap = time - lastTime;
      const code = buffer;
      const wasFast = fast && gap <= fastGapMs;
      const started = startedInEditable;
      reset();
      if (gap > idleResetMs) return null;
      if (kind === 'tab' || started) {
        if (!wasFast || code.length < minFastLength) return null;
      } else if (code.length < minLength) {
        return null;
      }
      return { code: code, fast: wasFast, startedInEditable: started };
    }
    reset();
    return null;
  }

  function peek() {
    return { buffer: buffer, startedInEditable: startedInEditable };
  }

  return { feed: feed, reset: reset, peek: peek };
}
