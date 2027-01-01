// 1.8.0 的收款視窗存出來的收款紀錄：那一版可以在出貨單裡退貨、只收一部分、差額不收。
// 1.9.0 起沒有那個視窗，退貨自己是一張單；但已經存下來的單照樣要顯示、要算對，測試用這裡產生。算法照抄 1.8.0 的 settleNext。
import { wholesaleBill } from '../js/core.js';
import { saleDoc } from '../js/sync-core.js';

// back：每個品項一共退了幾個（省略是都沒退）；paid：一共收了多少；waive：差額不收了。
export function settle180(sale, paid, back, waive, time) {
  const was = sale.settle;
  const bill = wholesaleBill(sale);
  const now = back || sale.items.map(() => 0);
  const due = sale.total - sale.items.reduce((sum, it, n) => sum + it.price * now[n], 0);
  const closed = paid === due || !!waive;
  const at = Math.max(time, was.at + 1);
  const one = { at, paid: paid - bill.paid, back: [] };
  now.forEach((q, n) => { if (q !== bill.back[n]) one.back.push({ n, q: q - bill.back[n] }); });
  const moved = one.paid !== 0 || one.back.length > 0;
  if (!moved && closed === (was.paidAt !== null)) return was;
  return { paidAt: closed ? (was.paidAt !== null ? was.paidAt : time) : null, at, log: moved ? was.log.concat([one]) : was.log };
}

// 一台還是 1.8.0 的裝置登記之後傳出來的那一份。
export function doc180(sale, paid, back, waive, time) {
  return JSON.parse(JSON.stringify(saleDoc(Object.assign({}, sale, { settle: settle180(sale, paid, back, waive, time) }))));
}
