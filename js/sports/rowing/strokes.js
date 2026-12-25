// 划船機：切槳（入水點＝把手位置 s 的局部最小值、結束點＝相鄰入水點之間的最大值）。純函式。
// 規格：docs/rowing/SPEC.md 5.2。門檻全部暫定。
import { median } from '../../core/signal.js';
import { pct } from './metrics.js';

export const DEFAULTS = {
  promFrac: 0.25,         // 局部極值的突出量 ≥ 0.25 ×（s 的 P95 − P5）
  minLenFracMedian: 0.6,  // 行程 ≥ 0.6 × 全片行程中位數
  minLen: 0.5,            // 行程 ≥ 腿長的一半（座椅切槳時改用 0.25：座椅行程比把手短）
  minLenSeat: 0.25,
  minCycleSec: 1.2,       // 一槳 1.2–5 秒（12–50 次／分）
  maxCycleSec: 5,
  maxMissFrac: 0.2,       // 一槳內 > 20% 的影格沒有人 → 不輸出
};

/** 三點二次內插：回傳極值的（時間, 值）。 */
function refine(t, v, i) {
  if (i <= 0 || i >= v.length - 1 || !Number.isFinite(v[i - 1]) || !Number.isFinite(v[i + 1])) return { t: t[i], v: v[i] };
  const a = v[i - 1], b = v[i], c = v[i + 1];
  const den = a - 2 * b + c;
  if (Math.abs(den) < 1e-12) return { t: t[i], v: b };
  const d = Math.max(-1, Math.min(1, 0.5 * (a - c) / den));
  const dt = d >= 0 ? t[i + 1] - t[i] : t[i] - t[i - 1];
  return { t: t[i] + d * dt, v: b - 0.25 * (a - c) * d };
}

/**
 * 交替找谷與峰（每次擺幅 ≥ delta 才算），NaN 的地方中斷（缺口兩側不連成一段）。
 * 每一段（開頭、缺口之後）的第一個谷要先有 ≥ delta 的下降、第一個峰要先有 ≥ delta 的上升才算（審查第 8 項）。
 * 回傳 [{ i, kind: 'min'|'max' }]，依時間排序、谷峰交替。
 */
export function extrema(v, delta) {
  const out = [];
  let mode = 0;   // 0 尚未決定、1 找峰、-1 找谷
  let mnI = -1, mxI = -1, fallToMin = 0, riseToMax = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (!Number.isFinite(x)) { mode = 0; mnI = mxI = -1; continue; }
    // 在這一段（沒有缺口）裡，目前的最小值之前降了多少、最大值之前升了多少：
    // 影片從拉槳中途開始（或缺口之後）時，第一格只是「一段的開頭」，不是真正的谷或峰
    if (mnI < 0 || x < v[mnI]) { fallToMin = mxI >= 0 ? v[mxI] - x : 0; mnI = i; }
    if (mxI < 0 || x > v[mxI]) { riseToMax = mnI >= 0 && mnI !== i ? x - v[mnI] : 0; mxI = i; }
    if (mode === 0) {
      if (x - v[mnI] >= delta) { if (fallToMin >= delta) pushX(out, mnI, 'min', v); mode = 1; mxI = i; }
      else if (v[mxI] - x >= delta) { if (riseToMax >= delta) pushX(out, mxI, 'max', v); mode = -1; mnI = i; }
    } else if (mode === 1) {
      if (v[mxI] - x >= delta) { pushX(out, mxI, 'max', v); mode = -1; mnI = i; }
    } else if (x - v[mnI] >= delta) { pushX(out, mnI, 'min', v); mode = 1; mxI = i; }
  }
  return out;
}
function pushX(out, i, kind, v) {
  const last = out[out.length - 1];
  if (last && last.kind === kind) { if ((kind === 'min' && v[i] < v[last.i]) || (kind === 'max' && v[i] > v[last.i])) last.i = i; return; }
  out.push({ i, kind });
}

/**
 * 切槳。series：buildSeries 的結果；用 series.handle（'wrist'＝把手 s、'seat'＝座椅位置）。
 * 回傳 { strokes: [{ index, tCatch, tFinish, tNextCatch, iCatch, iFinish, iNext, length }], dropped: [{ tCatch, reason }], key: 's'|'seat', delta }
 */
export function segmentStrokes(series, o = {}) {
  const P = { ...DEFAULTS, ...o };
  const key = series.handle === 'wrist' ? 's' : 'seat';
  const v = series[key], t = series.t;
  const range = pct(v, 0.95) - pct(v, 0.05);
  const delta = Math.max(0.05, P.promFrac * range);
  const ex = extrema(v, delta);
  // 入水點：谷；結束點：相鄰兩谷之間 v 的最大值
  const mins = ex.filter(e => e.kind === 'min').map(e => e.i);
  const cand = [];
  for (let k = 0; k + 1 < mins.length; k++) {
    const a = mins[k], b = mins[k + 1];
    let gap = false, mx = -1;
    for (let i = a; i <= b; i++) { if (!Number.isFinite(v[i])) { gap = true; break; } if (mx < 0 || v[i] > v[mx]) mx = i; }
    if (gap) { cand.push({ gap: true, tCatch: t[a], span: t[b] - t[a] }); continue; }
    // 座椅切槳：座椅在腿蹬直之後就停在最後面（一段平台），結束點取「第一次到達平台」的那一刻（比把手的結束點早）
    if (key === 'seat') { const thr = v[mx] - 0.03 * (v[mx] - v[a]); let j = mx; while (j > a && v[j - 1] >= thr) j--; mx = j; }
    const c = refine(t, v, a), f = key === 'seat' ? { t: t[mx], v: -v[mx] } : refine(t, v.map(x => -x), mx), nx = refine(t, v, b);
    cand.push({ iCatch: a, iFinish: mx, iNext: b, tCatch: c.t, tFinish: f.t, tNextCatch: nx.t, length: -f.v - c.v });
  }
  const medLen = median(cand.filter(c => !c.gap).map(c => c.length));
  const medCyc = median(cand.filter(c => !c.gap).map(c => c.tNextCatch - c.tCatch));
  const minLen = key === 's' ? P.minLen : P.minLenSeat;
  const strokes = [], dropped = [];
  for (const c of cand) {
    if (c.gap) {
      // 跨過缺口的兩個入水點之間：照槳週期的中位數估計少了幾槳（缺口之後的第一個入水點要先確認，所以可能少不只一槳）
      const k = Number.isFinite(medCyc) && medCyc > 0 ? Math.max(1, Math.round(c.span / medCyc)) : (c.span <= P.maxCycleSec ? 1 : 0);
      for (let q = 0; q < k && q < 10; q++) dropped.push({ tCatch: c.tCatch, reason: 'missing', missing: true });
      continue;
    }
    const cyc = c.tNextCatch - c.tCatch;
    let miss = 0;
    for (let i = c.iCatch; i <= c.iNext; i++) if (!series.valid[i]) miss++;
    const missFrac = miss / Math.max(1, c.iNext - c.iCatch + 1);
    let reason = null;
    if (c.length < P.minLenFracMedian * medLen || c.length < minLen) reason = 'short';
    else if (cyc < P.minCycleSec || cyc > P.maxCycleSec) reason = 'cycle';
    else if (missFrac > P.maxMissFrac) reason = 'missing';
    if (reason) { dropped.push({ tCatch: c.tCatch, reason, missing: reason === 'missing' }); continue; }
    if (!(c.tFinish > c.tCatch && c.tNextCatch > c.tFinish)) { dropped.push({ tCatch: c.tCatch, reason: 'order' }); continue; }
    strokes.push({ ...c, index: strokes.length + 1 });
  }
  return { strokes, dropped, key, delta };
}
