// 調整位置：把清單裡的商品牌（.tile）用手指或滑鼠拖到新的位置。
// 這裡只管拖曳本身——拿起來、讓位、放下、被打斷時復原；新的順序怎麼存，由呼叫的人決定（opts.onDrop）。
//
// 拖曳中的畫面：
//   .tile.lifted  被拿起來的那一個（先藏起來，還留在原本的位置，所以放棄時什麼都不用搬回去）
//   .tile-slot    虛線框：放開之後它會落在這裡
//   .tile-ghost   跟著手指走的那一個（放在清單外面，不佔清單的位置，也不擋住下面的商品牌）

const PICK_MS = 250;     // 手指、觸控筆：按住這麼久才拿起來；還沒拿起來就滑動，是在捲動清單
const MOUSE_PX = 4;      // 滑鼠：按住移動這麼多就拿起來
const SWIPE_PX = 8;      // 手指還沒拿起來就移動這麼多：當成捲動，這一下不拿了
const EDGE_PX = 48;      // 拖到離清單上緣或下緣這麼近，清單開始自動捲
const SCROLL_PX = 14;    // 自動捲：每畫一格畫面最多捲這麼多

// 拖曳靠 Pointer Events（Chrome 55、iOS 13 起）。沒有的瀏覽器就不提供調整位置。
export function canArrange() {
  return typeof window.PointerEvent === 'function';
}

// list：裝著 .tile 的清單（它自己會捲動）。opts.onDrop(ids)：放開而且順序有變時，傳入清單上由前到後的商品編號。
export function initArrange(list, opts) {
  let on = false;
  let pend = null;     // 按下去、還沒拿起來的那一下：{ tile, x, y, lastX, lastY, id, mouse, timer }
  let drag = null;     // 拿起來了：{ tile, ghost, slot, id, offX, offY, x, y, before }
  let frame = 0;

  function idsNow() {
    return Array.prototype.map.call(list.querySelectorAll('.tile'), function (t) { return t.getAttribute('data-id'); });
  }

  function clearPend() {
    if (!pend) return;
    clearTimeout(pend.timer);
    pend = null;
  }

  // 依手指現在的位置：移動浮著的那一個；手指底下是別的商品牌，虛線框就搬到它的位置，它讓到旁邊。
  function place() {
    drag.ghost.style.left = (drag.x - drag.offX) + 'px';
    drag.ghost.style.top = (drag.y - drag.offY) + 'px';
    const under = document.elementFromPoint(drag.x, drag.y);
    const over = under && under.closest ? under.closest('.tile') : null;
    if (!over || over.parentNode !== list) return;
    const slotFirst = drag.slot.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING;
    list.insertBefore(drag.slot, slotFirst ? over.nextSibling : over);
  }

  // 手指停在清單上緣或下緣附近時，每一格畫面捲一點，離邊緣越近捲越快。
  function tick() {
    frame = 0;
    if (!drag) return;
    const box = list.getBoundingClientRect();
    let step = 0;
    if (drag.y < box.top + EDGE_PX) step = -SCROLL_PX * Math.min(1, (box.top + EDGE_PX - drag.y) / EDGE_PX);
    else if (drag.y > box.bottom - EDGE_PX) step = SCROLL_PX * Math.min(1, (drag.y - (box.bottom - EDGE_PX)) / EDGE_PX);
    if (!step) return;
    const was = list.scrollTop;
    list.scrollTop = was + step;
    if (list.scrollTop !== was) place();
    frame = requestAnimationFrame(tick);
  }

  function moveTo(x, y) {
    drag.x = x;
    drag.y = y;
    place();
    if (!frame) frame = requestAnimationFrame(tick);
  }

  function pickup() {
    const p = pend;
    clearPend();
    const box = p.tile.getBoundingClientRect();
    const ghost = document.createElement('div');
    ghost.className = 'tile-ghost';
    ghost.style.width = box.width + 'px';
    ghost.style.height = box.height + 'px';
    ghost.appendChild(p.tile.cloneNode(true));
    const slot = document.createElement('div');
    slot.className = 'tile-slot';
    slot.style.height = box.height + 'px';
    drag = {
      tile: p.tile, ghost: ghost, slot: slot, id: p.id,
      offX: p.x - box.left, offY: p.y - box.top, x: p.lastX, y: p.lastY, before: idsNow()
    };
    list.insertBefore(slot, p.tile);
    p.tile.classList.add('lifted');
    list.parentNode.appendChild(ghost);
    list.classList.add('dragging');
    if (navigator.vibrate) navigator.vibrate(15);
    moveTo(drag.x, drag.y);
  }

  // commit：放下（落在虛線框的位置）；不是就放棄（被拿起來的那一個一直都在原位，把它顯示回來就好）。
  function finish(commit) {
    const d = drag;
    if (!d) return;
    drag = null;
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    if (commit) list.insertBefore(d.tile, d.slot);
    if (d.slot.parentNode) d.slot.parentNode.removeChild(d.slot);
    if (d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    d.tile.classList.remove('lifted');
    list.classList.remove('dragging');
    if (!commit) return;
    const now = idsNow();
    if (now.join('\n') !== d.before.join('\n')) opts.onDrop(now);
  }

  list.addEventListener('pointerdown', function (e) {
    if (!on || drag || e.isPrimary === false) return;
    clearPend();
    const tile = e.target.closest('.tile');
    const mouse = e.pointerType === 'mouse';
    if (!tile || tile.parentNode !== list || (mouse && e.button !== 0)) return;
    pend = { tile: tile, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, id: e.pointerId, mouse: mouse, timer: 0 };
    if (!mouse) pend.timer = setTimeout(pickup, PICK_MS);
  });

  // 手指可能移到清單外面，所以移動、放開都聽整個視窗。
  window.addEventListener('pointermove', function (e) {
    if (drag) {
      if (e.pointerId === drag.id) moveTo(e.clientX, e.clientY);
      return;
    }
    if (!pend || e.pointerId !== pend.id) return;
    pend.lastX = e.clientX;
    pend.lastY = e.clientY;
    const limit = pend.mouse ? MOUSE_PX : SWIPE_PX;
    if (Math.abs(e.clientX - pend.x) <= limit && Math.abs(e.clientY - pend.y) <= limit) return;
    if (pend.mouse) pickup();
    else clearPend();
  }, true);

  function release(e, commit) {
    if (drag && e.pointerId === drag.id) finish(commit);
    else if (pend && e.pointerId === pend.id) clearPend();
  }
  window.addEventListener('pointerup', function (e) { release(e, true); }, true);
  // 瀏覽器把這一下收走（例如它判定是在捲動）：放棄。
  window.addEventListener('pointercancel', function (e) { release(e, false); }, true);

  // 手指拿起商品之後的移動，不要讓瀏覽器拿去捲動清單。只在調整模式掛上，平常捲動不受影響。
  function holdStill(e) {
    if (drag) e.preventDefault();
  }

  // 調整位置時按住不放，手機會想跳出系統選單（那會把這一下收走）。這時手指底下可能是虛線框而不是商品牌，所以整個清單都擋。
  list.addEventListener('contextmenu', function (e) {
    if (on) e.preventDefault();
  });

  function cancel() {
    clearPend();
    finish(false);
  }

  return {
    start: function () {
      if (on) return;
      on = true;
      list.classList.add('arranging');
      list.addEventListener('touchmove', holdStill, { passive: false });
    },
    stop: function () {
      if (!on) return;
      cancel();
      on = false;
      list.classList.remove('arranging');
      list.removeEventListener('touchmove', holdStill, { passive: false });
    },
    active: function () { return on; },
    // 放棄拖到一半的那一次（清單要重畫之前呼叫）。
    cancel: cancel
  };
}
