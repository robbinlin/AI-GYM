// 短跑 v2：輸入的不確定度。歸屬：P1（docs/sprint/SPEC_V2.md 5.1、5.2、第 3 節）。純函式。
//   eventInputs(contacts, fps) → { td: [{ value, sd, own }…], to: [{ value, sd, own }…], bTD: { value: 0, sd }, bTO: { value: 0, sd } }
//     own＝sd 扣掉地面線那一項（地面線歪了，誤差沿著畫面慢慢變，兩腳差去趨勢之後就沒有了）。bTD、bTO 是整支影片共用的一個輸入，不是每步獨立；propagate 時把用到的 td、to 與這兩個放進同一次呼叫。
//   eventSeen(contacts, 'td' | 'to') → [是不是看得到腳真的著地／離地]
//   eventEdge(contact, det, fps) → { td, to }，每項 { tau, se, ground }（秒）或 null：腳走完門檻高度要多久、外推的直線有多準、地面線的高度誤差換成時間
//   footSigma(contact, det) → 觸地期間腳尖水平位置的離散 ÷ √格數，單位是像素（換成公尺與 0.01 m 的下限由 strideMetrics 用 calib 做）；沒有資料 → null
//   keypointSigma(contacts, det) → σ_kp，像素：所有觸地期間支撐腳的水平與垂直殘差；沒有資料 → null
// contacts：session-v2 傳的是 v1 修正過的觸地 { index, track, tTouch, tOff, xPx, xM, iStart, iEnd, notes }；手動加的觸地 track、iStart、iEnd 是 −1。
//   另外可以有 edge（eventEdge 的結果）；沒有時用 UNCERT_DEFAULTS.edgeSec。
// det：v1 detectContacts 的回傳值（tracks、per、noise、groundY…）。
//
// 形狀偏差的模型（5.1 的修訂，理由見 SPEC_V2「實作紀錄」P1）：v1 用「高度 > 門檻」的影格直線外推到地面。腳在門檻以下那一小段怎麼走，
// 影片裡看不出來——著地前可能減速（外推太早）、離地前腳尖可能先抬起來（也是太早）、也可能真的是直線。分不出來的時間就是腳走完這段高度要的時間
// τ ＝ 門檻 ÷ 腳的垂直速度，這支影片自己量得到，所以 b_TD、b_TO 的標準差＝√(5.1 的固定值² ＋ τ 的中位數²)。
import { median } from '../../core/signal.js';

export const UNCERT_DEFAULTS = {          // 全部「暫定」（5.1）
  eventFrames: 0.5,                       // σ_q = 0.5 ÷ fps
  bTD: 0.005, bTO: 0.004,                 // 秒；形狀偏差的標準差（下限），全片共用
  edgeSec: 0.012,                         // 秒；沒有 edge 時的 τ：門檻 2 % 身高（約 3.3 cm）÷ 約 2.8 m/s
  edgeMaxSec: 0.03,                       // 秒；v1 接受外推結果的範圍：外推失敗的那一次最多差這麼多
  footMinM: 0.02,                         // 公尺；5.1 原本 0.01。真實影片的腳尖關節點和人工點的差約 2.4 % 身高（約 4 公分，docs/sprint/POSE_FEASIBILITY.md P5），
                                          //   其中固定的部分在步長裡抵消、另一部分是人工點的誤差，這裡取一半（暫定，11.4 的 C 項量到之後換掉）
  clickPx: 2, tapeM: 0.01, presetM: 0.02, // 點選標記（像素）、皮尺、跑道預設距離（公尺）
  comSysM: 0.03,                          // 公尺；質心水平位置的系統誤差（再加男女兩組係數的差）
  v0: 0.25,                               // m/s；瞬時質心速度的下限（Needham et al. 2021 的量級）
  segDeg: 3, jointDeg: 5,                 // 度；節段角、關節角的模型偏差下限（Van Hooren et al. 2023 的量級）
  onsetSec: 0.043,                        // 秒；起跑的第一個動作：慢慢起動時偏晚 0.02–0.06 秒（TEST_REPORT 第 6 節；均勻分布的均方根 0.042）⊕ 其餘情況的 0.01。
                                          //   起跑事件（stride.js）與從第一個動作起算的分段（zones.js）共用這一個值
  feetDepthM: 0.2,                        // 公尺；兩隻腳離鏡頭的深度差（6.1 asym）
};
/** 低幀率時腳在一格裡就能走完 6 倍門檻（約 0.2 公尺）；比這更短的時間走完＝關節點跳了，不是腳在動。 */
const QUICK_SEC = 0.02;
const fin = Number.isFinite;
const hyp = (...a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0));

export function eventEdge(contact, det, fps) {
  const h = det?.per?.[contact.track]?.hraw, thr = det?.thr;
  if (!h || !(thr > 0) || !(contact.iStart >= 0) || !(fps > 0)) return null;
  const one = (i0, step) => {
    // 和 v1 外推用的是同一批影格：從段的邊緣往外，高度在門檻的 0.8–6 倍之間、最多 0.04 秒
    let high = false;
    const ts = [], hs = [], most = Math.max(2, Math.round(0.04 * fps)), reach = Math.ceil(0.06 * fps) + 2;
    for (let i = i0, k = 0; i >= 0 && i < h.length && k < reach && ts.length < most; i += step, k++) {
      if (!fin(h[i])) continue;
      if (h[i] > 6 * thr) { high = (k + 1) / fps >= QUICK_SEC; break; }
      if (h[i] >= 0.8 * thr) { ts.push(k / fps); hs.push(h[i]); }
    }
    const m = ts.length;
    if (m < 2) return high ? { tau: NaN, se: 0, ground: 0 } : null;   // 低幀率：下一格就已經很高，v1 用兩格的中間，誤差只有量化
    const tm = ts.reduce((a, b) => a + b, 0) / m, hm = hs.reduce((a, b) => a + b, 0) / m;
    let sxx = 0, sxy = 0; ts.forEach((x, q) => { sxx += (x - tm) ** 2; sxy += (x - tm) * (hs[q] - hm); });
    const v = sxy / sxx; if (!(v > 0)) return null;                 // 往外走腳應該越來越高
    let sse = 0; ts.forEach((x, q) => { sse += (hs[q] - hm - v * (x - tm)) ** 2; });
    const s = Math.max(m > 2 ? Math.sqrt(sse / (m - 2)) : 0, det.noise || 0);
    // se：直線外推到 0 的標準誤；ground：地面線的高度差點選誤差那麼多像素時，時刻差多少（畫面兩端的地面線不一樣準，所以每次觸地各自獨立）
    return { tau: thr / v, se: (s / v) * Math.sqrt(1 / m + (hm / v) ** 2 / sxx), ground: UNCERT_DEFAULTS.clickPx / v };
  };
  return { td: one(contact.iStart - 1, -1), to: one(contact.iEnd + 1, 1) };
}

export function eventInputs(contacts, fps) {
  const U = UNCERT_DEFAULTS, q = U.eventFrames / fps;
  const side = (k, floor) => {
    const taus = contacts.map(c => c.edge?.[k]?.tau).filter(fin), tau = Math.min(taus.length ? median(taus) : U.edgeSec, U.edgeMaxSec);
    const sdOf = (c) => {
      if (c.added) return { sd: q, own: q };                                        // 手動加的：使用者自己看畫面點的，只有量化
      if (c.edge === undefined) return { sd: hyp(q, U.edgeSec / 2), own: q };       // 沒有邊緣資料：地面線 2 像素約等於門檻高度的一半
      const e = c.edge?.[k]; if (!e) return { sd: hyp(q, U.edgeMaxSec), own: hyp(q, U.edgeMaxSec) };
      const own = hyp(q, Math.min(e.se, U.edgeMaxSec), fin(e.tau) ? Math.min(Math.max(0, e.tau - tau), U.edgeMaxSec) : 0);
      return { sd: hyp(own, Math.min(e.ground, U.edgeMaxSec)), own };
    };
    return { sd: contacts.map(sdOf), shared: hyp(floor, tau) };
  };
  const a = side('td', U.bTD), b = side('to', U.bTO);
  return {
    td: contacts.map((c, i) => ({ value: c.tTouch, ...a.sd[i] })), to: contacts.map((c, i) => ({ value: c.tOff, ...b.sd[i] })),
    bTD: { value: 0, sd: a.shared }, bTO: { value: 0, sd: b.shared },
  };
}

/** 這個事件看不看得到腳真的從空中下來（或離開地面）。看不到＝多半是同一次觸地被遮擋拆成兩段，時刻沒有意義。沒有邊緣資料時不判斷。 */
export function eventSeen(contacts, k) {
  const U = UNCERT_DEFAULTS, taus = contacts.map(c => c.edge?.[k]?.tau).filter(fin), tau = taus.length ? median(taus) : U.edgeSec;
  return contacts.map(c => {
    if (c.edge === undefined || c.added) return true;
    const e = c.edge?.[k];
    return !!e && !(e.tau - tau > U.edgeMaxSec) && !(e.se > U.edgeMaxSec);
  });
}

/** 穩健的離散（1.4826 × 中位數絕對偏差）與資料點數。 */
const spread = (v) => { const a = v.filter(fin); if (a.length < 3) return null; const m = median(a); return { sd: 1.4826 * median(a.map(x => Math.abs(x - m))), n: a.length }; };
const during = (contact, det, key) => (contact.track >= 0 && contact.iStart >= 0 && det?.tracks?.[contact.track] ? det.tracks[contact.track][key].slice(contact.iStart, contact.iEnd + 1) : []);

export function footSigma(contact, det) {
  const s = spread(during(contact, det, 'toeX'));
  return s ? s.sd / Math.sqrt(s.n) : null;
}
export function keypointSigma(contacts, det) {
  const v = contacts.flatMap(c => ['toeX', 'toeY'].map(k => spread(during(c, det, k)))).filter(Boolean);
  const n = v.reduce((s, x) => s + x.n, 0);
  return n ? Math.sqrt(v.reduce((s, x) => s + x.n * x.sd ** 2, 0) / n) : null;
}
