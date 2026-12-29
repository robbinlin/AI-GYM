// 短跑 v2：輸入的不確定度。歸屬：P1（docs/sprint/SPEC_V2.md 5.1、5.2、第 3 節）。純函式。
//   eventInputs(contacts, fps) → { td: [{ value, sd, own }…], to: [{ value, sd, own }…], bTD: { value: 0, sd }, bTO: { value: 0, sd } }
//     own＝sd 扣掉地面線那一項（地面線歪了，誤差沿著畫面慢慢變，兩腳差去趨勢之後就沒有了）。bTD、bTO 是整支影片共用的一個輸入，不是每步獨立；propagate 時把用到的 td、to 與這兩個放進同一次呼叫。
//   eventSeen(contacts, 'td' | 'to') → [是不是看得到腳真的著地／離地]
//   eventEdge(contact, det, fps) → { td, to }，每項 { tau, se, ground }（秒）或 null：腳走完門檻高度要多久、外推的直線有多準、地面線的高度誤差換成時間
//   startEdges(start, det, { fps, H }) → { rear, front }，每項 { tau, se }（秒）或 null：起跑時兩隻腳離開起跑架那一刻的外推有多準（v1 用腳尖離開靜止位置的位移外推）
//   stepScatter(contacts, steps) → 步的時間去掉隨步序的趨勢之後的離散 ÷ √2（秒）＝每個事件看得到的各自的誤差；不到 3 步 → 0
//   feetGap(contacts, steps, E) → 單步的時間裡「兩隻腳著地方式不同」那一份的標準差（秒），從這支影片步的時間的奇偶差量（理由見函式）
//   footSigma(contact, det) → 觸地期間腳尖水平位置的離散 ÷ √格數，單位是像素（換成公尺與 0.01 m 的下限由 strideMetrics 用 calib 做）；沒有資料 → null
//   keypointSigma(contacts, det) → σ_kp，像素：所有觸地期間支撐腳的水平與垂直殘差；沒有資料 → null
// contacts：session-v2 傳的是 v1 修正過的觸地 { index, track, tTouch, tOff, xPx, xM, iStart, iEnd, notes }；手動加的觸地 track、iStart、iEnd 是 −1。
//   另外可以有 manual：{ td, to }（這個時刻是使用者自己看畫面定的）、noOff（手動加的著地還沒有標離地時刻）。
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
  manualFrames: 1,                        // 使用者自己看畫面定的時刻：1 格（再加 b_TD／b_TO）
  edgeMaxSec: 0.03,                       // 秒；v1 接受外推結果的範圍：外推失敗的那一次最多差這麼多
  meanShape: 0.7,                         // 平均步的時間：每次著地各自的形狀偏差 ÷ b_TD（暫定；理由見 SPEC_V2 實作紀錄「第一輪審查的修正」）
  footMinM: 0.03,                         // 公尺；5.1 原本 0.01，P1 改成 0.02。真實影片的腳尖關節點和人工點的差約 2.4 % 身高（約 4 公分，docs/sprint/POSE_FEASIBILITY.md P5），
                                          //   其中固定的部分在步長裡抵消。第一輪審查量到每次著地各自的誤差約 0.025 公尺，0.02 的涵蓋率只有 89 %，所以改成 0.03（暫定，11.4 的 C 項量到之後換掉）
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
    const taus = contacts.map(c => c.edge?.[k]?.tau).filter(fin), tau = Math.min(taus.length ? median(taus) : U.edgeSec, U.edgeMaxSec), shared = hyp(floor, tau);
    // 使用者自己定的時刻：1 格 ⊕ 形狀偏差。程式找到的事件共用的偏差在步的時間裡會抵消，人定的那一個沒有同樣的偏差，抵消不了，所以算進各自的誤差
    const byHand = hyp(U.manualFrames / fps, shared);
    const sdOf = (c) => {
      const s = c.added ? { sd: 0, own: 0 } : auto(c);
      return c.added || c.manual?.[k] ? { sd: Math.max(s.sd, byHand), own: Math.max(s.own, byHand) } : s;
    };
    const auto = (c) => {
      if (c.edge === undefined) return { sd: hyp(q, U.edgeSec / 2), own: q };       // 沒有邊緣資料：地面線 2 像素約等於門檻高度的一半
      const e = c.edge?.[k]; if (!e) return { sd: hyp(q, U.edgeMaxSec), own: hyp(q, U.edgeMaxSec) };
      const own = hyp(q, Math.min(e.se, U.edgeMaxSec), fin(e.tau) ? Math.min(Math.max(0, e.tau - tau), U.edgeMaxSec) : 0);
      return { sd: hyp(own, Math.min(e.ground, U.edgeMaxSec)), own };
    };
    return { sd: contacts.map(sdOf), shared };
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

/**
 * 起跑時腳離開起跑架：v1 取腳尖離開靜止位置約 1–3.5 % 身高的影格做直線，外推回位移 0。腳是慢慢開始動的時候（位移對時間是彎的）外推會偏晚，
 * 最多大約是「這幾格的平均位移 ÷ 速度」＝τ；和 eventEdge 一樣從這支影片自己量。取的影格和 start.js 的 off() 相同。
 */
export function startEdges(start, det, { fps, H } = {}) {
  const one = (track, tOff) => {
    const T = det?.tracks?.[track]; if (!T || !fin(tOff) || !(fps > 0) || !(H > 0)) return null;
    const rest = (a) => median(a.slice(0, start.iStaticEnd + 1).filter(fin)), x0 = rest(T.toeX), y0 = rest(T.toeY), d = T.toeX.map((x, i) => Math.hypot(x - x0, T.toeY[i] - y0));
    const sig = 1.4826 * median(d.slice(0, start.iStaticEnd + 1).filter(fin)) || 0.5, lo = Math.max(3 * sig, 0.01 * H), hi = Math.max(lo * 2.5, 0.035 * H);
    let iL = start.iMove; while (iL + 1 < d.length && !(d[iL] > 0.03 * H && d[iL + 1] > 0.03 * H)) iL++;
    const ts = [], ds = [];
    for (let i = Math.max(start.iMove, iL - Math.round(0.1 * fps)); i < d.length; i++) { if (!fin(d[i])) continue; if ((d[i] > hi && ts.length >= 3) || d[i] > 0.1 * H) break; if (d[i] >= lo) { ts.push(i / fps); ds.push(d[i]); } }
    const m = ts.length; if (m < 2) return null;
    const tm = ts.reduce((a, b) => a + b, 0) / m, dm = ds.reduce((a, b) => a + b, 0) / m;
    let sxx = 0, sxy = 0; ts.forEach((x, q) => { sxx += (x - tm) ** 2; sxy += (x - tm) * (ds[q] - dm); });
    const v = sxy / sxx; if (!(v > 0)) return null;
    let sse = 0; ts.forEach((x, q) => { sse += (ds[q] - dm - v * (x - tm)) ** 2; });
    const s = Math.max(m > 2 ? Math.sqrt(sse / (m - 2)) : 0, sig);
    return { tau: dm / v, se: (s / v) * Math.sqrt(1 / m + (dm / v) ** 2 / sxx) };
  };
  return start ? { rear: one(start.rear, start.tRearOff), front: one(start.front, start.tFrontOff) } : { rear: null, front: null };
}

export function stepScatter(contacts, steps) {
  const n = steps.length; if (n < 3) return 0;
  const y = steps.map(i => contacts[i + 1].tTouch - contacts[i].tTouch), xm = steps.reduce((a, b) => a + b, 0) / n, ym = y.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, sxy = 0; steps.forEach((x, q) => { sxx += (x - xm) ** 2; sxy += (x - xm) * (y[q] - ym); });
  const b = sxy / sxx, sse = steps.reduce((s, x, q) => s + (y[q] - ym - b * (x - xm)) ** 2, 0);
  return Math.sqrt(sse / (n - 2) / 2);
}

/**
 * 兩隻腳著地的方式不同時，兩邊的外推各差各的：b_TD 在步的時間裡不會抵消，而是一步多、下一步少同樣的量。這個量從影片看得到——步的時間的奇偶差。
 * 用最小平方解「截距＋斜率 × 步序 ± g」（和 asym.js 相同），回傳 √(g² ＋ g 的標準誤²)；標準誤取「各事件自己的誤差傳過來的」與「殘差算出來的」較大的。
 * g 裡也有跑者真的兩腳不一樣的部分，影片分不開，所以整個都算進誤差。
 * 解不出來（可用的步不到 3 步，或全是同一隻腳起算的）：沒有證據說兩次著地一樣，當成各自獨立，√2 × b_TD。
 * 看不到的情況：真正的兩腳差剛好和著地方式的差抵消，步的時間就沒有奇偶差。
 */
export function feetGap(contacts, steps, E) {
  const none = Math.SQRT2 * E.bTD.sd, n = steps.length; if (n < 3) return none;
  const im = steps.reduce((a, b) => a + b, 0) / n, sgn = steps.map(i => (i % 2 ? -1 : 1)), y = steps.map(i => contacts[i + 1].tTouch - contacts[i].tTouch);
  // g 的係數：把 ±1 對「截距、步序」去掉投影之後的部分 r，g ＝ Σ r·y ÷ Σ r²
  const sm = sgn.reduce((a, b) => a + b, 0) / n, sxx = steps.reduce((s, i) => s + (i - im) ** 2, 0), k = steps.reduce((s, i, q) => s + (i - im) * sgn[q], 0) / sxx;
  const r = steps.map((i, q) => sgn[q] - sm - k * (i - im)), rr = r.reduce((s, x) => s + x * x, 0); if (!(rr > 1e-9)) return none;
  const g = r.reduce((s, x, q) => s + x * y[q], 0) / rr;
  const w = contacts.map(() => 0); steps.forEach((i, q) => { w[i + 1] += r[q] / rr; w[i] -= r[q] / rr; });      // 相鄰兩步共用一次著地
  const own = Math.sqrt(w.reduce((s, x, i) => s + (x ? (x * E.td[i].sd) ** 2 : 0), 0));
  const ym = y.reduce((a, b) => a + b, 0) / n, z = y.map((v, q) => v - ym - g * (sgn[q] - sm)), b = steps.reduce((s, i, q) => s + (i - im) * z[q], 0) / sxx;
  const sse = steps.reduce((s, i, q) => s + (z[q] - b * (i - im)) ** 2, 0), seen = n > 3 ? Math.sqrt(sse / (n - 3) / rr) : 0;
  return hyp(g, Math.max(own, seen));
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
