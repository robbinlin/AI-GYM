// 划船機：逐格序列（把手位置、座椅位置、各關節角度）與每一槳的角度、行程。純函式。
// 規格：docs/rowing/SPEC.md 第 5.1、5.3、5.4 節。方向一律用 dir（拉槳方向）取代 pose-metrics 的 facing。
import { savgol, sgWindowFor, median, fillGaps, hampel, clamp } from '../../core/signal.js';
import { angleAt, SIDE_INDEX } from '../../core/pose-metrics.js';

export const SERIES_DEFAULTS = {
  maxGapSec: 0.3,        // 缺口超過這麼長不補（暫定）
  smoothSec: 0.2,        // savgol 窗長
  visMin: 0.5,           // 關節「看得到」的可見度
  sitHeightFrac: 0.78,   // 髖–膝＋膝–踝＋髖–肩 約為身高的 0.78 倍（一般人體節段比例表：大腿 0.245、小腿 0.246、髖到肩 0.288；規格原寫 0.72，見 SPEC 12；估計值）
};

// 把手與座椅位置的平滑階數。試過 3、4 階與「長窗找極值、短窗定時刻」：入水點兩側不對稱（回槳尾段慢、拉槳起動快），
// 0.2 秒的窗會把入水點往前推約 13 ms、結束點往後約 10 ms（拉回比偏小約 0.05–0.09）；短窗能減少偏差，但 30 fps 時雜訊造成的
// 最大誤差會超過 1 格，所以維持 2 階、0.2 秒（見 docs/rowing/TEST_REPORT.md）
const SORDER = 2;
const deg = (r) => r * 180 / Math.PI;
export const pct = (arr, p) => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const k = clamp(p, 0, 1) * (a.length - 1), lo = Math.floor(k), hi = Math.ceil(k);
  return a[lo] + (a[hi] - a[lo]) * (k - lo);
};

/** 去極值 → 補洞（> maxGap 格的缺口留空）→ 平滑。回傳 Float64Array（留空處 NaN）。 */
export function cleanSeries(raw, fps, o = {}) {
  const maxGap = Math.max(1, Math.round((o.maxGapSec ?? SERIES_DEFAULTS.maxGapSec) * fps));
  const h = hampel(raw, 3, 4, o.minAbs ?? 0);
  const n = h.length;
  const keep = new Uint8Array(n);
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(h[i])) continue;
    keep[i] = 1;
    if (last >= 0 && i - last - 1 <= maxGap) for (let k = last + 1; k < i; k++) keep[k] = 1;
    last = i;
  }
  if (last < 0) return new Float64Array(n).fill(NaN);
  const filled = fillGaps(h).values;
  const win = sgWindowFor(fps, o.smoothSec ?? SERIES_DEFAULTS.smoothSec);
  const order = o.order ?? 2;
  const sm = filled.length >= order + 3 ? savgol(Array.from(filled), Math.max(win, order + 3 | 1), order, 0, 1 / fps) : Float64Array.from(filled);
  for (let i = 0; i < n; i++) if (!keep[i]) sm[i] = NaN;
  // 頭尾在第一個／最後一個有效值之外的部分不外推
  for (let i = 0; i < n && !Number.isFinite(h[i]); i++) sm[i] = NaN;
  for (let i = n - 1; i >= 0 && !Number.isFinite(h[i]); i--) sm[i] = NaN;
  return sm;
}

/**
 * 逐格序列。view：analyzeView 的結果（只用 side）。
 * 回傳 { t, fps, dir, unitLen, origin: 'ankle'|'ankle_fixed'|'knee', handle: 'wrist'|'seat', s, seat, knee, hip, trunk, shin, elbow, handleY,
 *        wristX, kneeX, valid, vis: { ank, wr, sh, hip, kn, el }（每格可見度）, px: {…原始像素座標…}, sitLenPx }
 */
export function buildSeries(frames, view, o = {}) {
  const P = { ...SERIES_DEFAULTS, ...o };
  const S = SIDE_INDEX[view.side];
  const n = frames.length;
  const t = frames.map(f => f.t);
  const dts = []; for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const fps = o.fps ?? (dts.length ? 1 / median(dts) : 30);
  const col = (j, c) => frames.map(f => (f.lm ? f.lm[j][c] : NaN));
  const visOf = (j) => frames.map(f => (f.lm ? f.lm[j][3] : 0));
  const vis = { ank: visOf(S.ank), wr: visOf(S.wr), sh: visOf(S.sh), hip: visOf(S.hip), kn: visOf(S.kn), el: visOf(S.el) };
  const valid = frames.map(f => !!f.lm);
  const nValid = valid.filter(Boolean).length || 1;
  const fracVis = (v) => v.filter(x => x >= P.visMin).length / nValid;
  const ankleOk = fracVis(vis.ank) >= 0.6, wristOk = fracVis(vis.wr) >= 0.6;
  const raw = { Ax: col(S.ank, 0), Ay: col(S.ank, 1), Kx: col(S.kn, 0), Ky: col(S.kn, 1), Px: col(S.hip, 0), Py: col(S.hip, 1), Sx: col(S.sh, 0), Sy: col(S.sh, 1), Ex: col(S.el, 0), Ey: col(S.el, 1), Wx: col(S.wr, 0), Wy: col(S.wr, 1) };
  // 看不清楚的關節不採用（避免模型亂猜的位置把序列拉歪）
  const mask = (arr, v) => arr.map((x, i) => (v[i] >= 0.2 ? x : NaN));
  for (const [k, v] of [['Ax', vis.ank], ['Ay', vis.ank], ['Wx', vis.wr], ['Wy', vis.wr], ['Ex', vis.el], ['Ey', vis.el]]) raw[k] = mask(raw[k], v);
  // 拉槳方向：髖永遠在腳踝的後方（腳踝看不到時用膝：膝也一直在髖的前方）
  const dirA = median(raw.Px.map((x, i) => x - raw.Ax[i]));
  const dirK = median(raw.Px.map((x, i) => x - raw.Kx[i]));
  const dir = (ankleOk && Number.isFinite(dirA) ? Math.sign(dirA) : Math.sign(dirK)) || 1;
  const fwd = -dir;   // 往飛輪
  // 長度：大腿、小腿、軀幹（第 90 百分位）
  const thigh = raw.Px.map((x, i) => Math.hypot(x - raw.Kx[i], raw.Py[i] - raw.Ky[i]));
  const shinL = raw.Ax.map((x, i) => Math.hypot(x - raw.Kx[i], raw.Ay[i] - raw.Ky[i]));
  const torso = raw.Px.map((x, i) => Math.hypot(x - raw.Sx[i], raw.Py[i] - raw.Sy[i]));
  const thighP = pct(thigh, 0.9), shinP = pct(shinL, 0.9), torsoP = pct(torso, 0.9);
  const unitLen = Number.isFinite(shinP) ? thighP + shinP : thighP * 2;
  const sitLenPx = unitLen + torsoP;
  const fpsC = fps;
  const cs = (arr, minAbs = 0, order = 2, smoothSec = P.smoothSec) => cleanSeries(arr, fpsC, { ...P, minAbs, order, smoothSec });
  const px = {};
  for (const k in raw) px[k] = cs(raw[k], unitLen * 0.03);
  const ang = { knee: [], hip: [], trunk: [], shin: [], elbow: [] };
  for (let i = 0; i < n; i++) {
    const A = [raw.Ax[i], raw.Ay[i]], K = [raw.Kx[i], raw.Ky[i]], Hp = [raw.Px[i], raw.Py[i]], Sh = [raw.Sx[i], raw.Sy[i]], E = [raw.Ex[i], raw.Ey[i]], Wr = [raw.Wx[i], raw.Wy[i]];
    ang.knee.push(angleAt(Hp, K, A));
    ang.hip.push(angleAt(Sh, Hp, K));
    ang.trunk.push(deg(Math.atan2((Sh[0] - Hp[0]) * fwd, Hp[1] - Sh[1])));
    ang.shin.push(deg(Math.atan2((K[0] - A[0]) * fwd, A[1] - K[1])));
    ang.elbow.push(angleAt(Sh, E, Wr));
  }
  const out = { t, fps, dir, unitLen, sitLenPx, ankleOk, wristOk, valid, vis, px, origin: null };
  for (const k in ang) out[k] = cs(ang[k], 8);
  // 把手位置 s：手腕相對腳踝（看不到腳踝：相對膝，規格第 6 節），沿拉槳方向，除以腿長
  // 腳踝常常看不清楚時：腳固定在腳踏板上，鏡頭固定時腳踝在畫面上不動，所以用「看得清楚的那幾格」的中位數當固定原點；
  // 連 10% 的影格都看不清楚才退回用膝（膝會動，入水點的時刻會偏，行程不給）
  let origin = 'ankle', oX = raw.Ax;
  if (!ankleOk) {
    const good = raw.Ax.filter((x, i) => vis.ank[i] >= P.visMin && Number.isFinite(x));
    if (good.length >= 0.1 * nValid && good.length >= 5) { const ax = median(good); oX = raw.Ax.map(() => ax); origin = 'ankle_fixed'; }
    else { oX = raw.Kx; origin = 'knee'; }
  }
  out.origin = origin;
  out.s = cs(raw.Wx.map((x, i) => (x - oX[i]) * dir / unitLen), 0.05, SORDER);
  out.seat = origin !== 'knee' ? cs(raw.Px.map((x, i) => (x - oX[i]) * dir / unitLen), 0.05, SORDER) : cs(raw.Px.map((x, i) => (x - raw.Kx[i]) * dir / unitLen), 0.05, SORDER);
  out.handleY = px.Wy;
  out.handle = wristOk ? 'wrist' : 'seat';
  return out;
}

const idxAt = (t, time) => {
  let lo = 0, hi = t.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < time) lo = m + 1; else hi = m; }
  if (lo > 0 && Math.abs(t[lo - 1] - time) < Math.abs(t[lo] - time)) lo--;
  return lo;
};
export { idxAt };
/** 某時刻 ±1 格的中位數。 */
export function valueAt(series, arr, time) {
  const i = idxAt(series.t, time);
  return median([arr[i - 1], arr[i], arr[i + 1]].filter(Number.isFinite));
}

/** 用坐姿的身體長度估比例尺：（大腿＋小腿＋軀幹）像素 ≈ 身高 × 0.78（暫定）。 */
export function mPerPxFromSitting(series, heightM, frac = SERIES_DEFAULTS.sitHeightFrac) {
  if (!(heightM > 0) || !(series.sitLenPx > 0)) return null;
  return heightM * frac / series.sitLenPx;
}

/**
 * 每一槳的角度與行程（5.3、5.4）。stroke：{ tCatch, tFinish, tNextCatch }。
 * 回傳 { length, lengthCm, catch: { shin, trunk, knee, hip, elbow }, finish: { trunk, knee, elbow, handleHeight }, handleRise }
 */
export function strokeMetrics(series, st, o = {}) {
  const v = (arr, tt) => valueAt(series, arr, tt);
  const sC = v(series.s, st.tCatch), sF = v(series.s, st.tFinish);
  const length = series.handle === 'wrist' && series.origin !== 'knee' ? sF - sC : NaN;
  const lengthCm = Number.isFinite(length) && o.mPerPx ? length * series.unitLen * o.mPerPx * 100 : null;
  const catchA = { shin: series.ankleOk ? v(series.shin, st.tCatch) : NaN, trunk: v(series.trunk, st.tCatch), knee: series.ankleOk ? v(series.knee, st.tCatch) : NaN, hip: v(series.hip, st.tCatch), elbow: series.wristOk ? v(series.elbow, st.tCatch) : NaN };
  // 把手高度：結束點時（手腕 y − 肩 y）÷（髖 y − 肩 y）
  const wy = v(series.px.Wy, st.tFinish), sy = v(series.px.Sy, st.tFinish), hy = v(series.px.Py, st.tFinish);
  const handleHeight = series.wristOk && Math.abs(hy - sy) > 1 ? (wy - sy) / (hy - sy) : NaN;
  const finOk = series.handle === 'wrist';   // 座椅切槳時的「結束點」是腿蹬直的那一刻，不是真正的結束點：結束點的角度不給
  const finishA = { trunk: finOk ? v(series.trunk, st.tFinish) : NaN, knee: series.ankleOk && finOk ? v(series.knee, st.tFinish) : NaN, elbow: series.wristOk ? v(series.elbow, st.tFinish) : NaN, handleHeight };
  let handleRise = NaN;
  if (series.wristOk) {
    const i0 = idxAt(series.t, st.tCatch), i1 = idxAt(series.t, st.tFinish);
    let lo = Infinity, hi = -Infinity;
    for (let i = i0; i <= i1; i++) { const y = series.px.Wy[i]; if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); } }
    if (hi > lo) handleRise = (hi - lo) / series.unitLen;
  }
  return { length, lengthCm, catch: catchA, finish: finishA, handleRise };
}
