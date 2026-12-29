// 短跑 v2：身體質心與質心速度。純函式。歸屬：P3（docs/sprint/SPEC_V2.md 6.4、6.2 的 comSpeed）。
//   SEGMENTS：節段表（de Leva 1996 表 4）
//   comSeries(frames, { fps }) → { t, x, y（像素，和 frames 一樣長的陣列；沒有值是 NaN）, source: 'com' | 'hip', filledPct（0–1） }
//     另有一個不可列舉的 sexDiffPx（男女兩組係數算出的水平差，像素），只給 comSpeed 算 σ_com 用，不會跟著複製到結果裡。
//   comSpeed(com, calib, { stepSec, fps, dirSign }) → { xM, v, vErr（和 com.t 一樣長的陣列）, sdM（σ_com，公尺） } | null
//     xM 是沿線的公尺（calib.toM(x, y)，去掉逐格雜訊）；v 往跑的方向為正。
import { hampel, median, clamp } from '../../core/signal.js';
import { bodyHeightPx } from '../../core/pose-metrics.js';
import { propagate } from '../shared/estimate.js';
import { UNCERT_DEFAULTS } from './uncert.js';

// 數值出處：de Leva 1996（J Biomech 29(9):1223–1230）第 1228 頁的表 4，已對全文的掃描頁逐格核對（女 F、男 M；質量是體重的 %，cm 是質心離起點的 %，起點是近端或頭端）。
//   軀幹用表的第二部分「MIDS → MIDH」（兩肩關節中心的中點 → 兩髖關節中心的中點），小腿用第二部分「KJC → AJC」（膝 → 踝關節中心），
//   因為這兩組端點才對應姿勢模型的點；規格寫的 43.46 % 等質量兩部分相同。
//   前臂＋手：表裡是分開的兩節。手沿著前臂的方向伸直，質心在腕之後「手的質心 % × 手長（WJC → MET3）」，換算成肘 → 腕長度的比例後和前臂合併。
//   頭：表的端點是頭頂 → 下頜角中點，姿勢模型沒有這兩點，用兩耳中點代替質心（我們自己的近似，誤差算在 σ_com 裡）。
const T4 = {
  head: { mass: [6.68, 6.94] },
  trunk: { mass: [42.57, 43.46], cm: [37.82, 43.10] },
  upper: { mass: [2.55, 2.71], cm: [57.54, 57.72] },
  fore: { mass: [1.38, 1.62], cm: [45.59, 45.74], mm: [264.3, 268.9] },
  hand: { mass: [0.56, 0.61], cm: [74.74, 79.00], mm: [78.0, 86.2] },
  thigh: { mass: [14.78, 14.16], cm: [36.12, 40.95] },
  shank: { mass: [4.81, 4.33], cm: [43.52, 43.95] },
  foot: { mass: [1.29, 1.37], cm: [40.14, 44.15] },
};
const pair = (v) => ({ F: v[0], M: v[1] });
const foreHand = [0, 1].map(k => {
  const { fore: f, hand: h } = T4, mass = f.mass[k] + h.mass[k];
  return { mass, cm: (f.mass[k] * f.cm[k] + h.mass[k] * (100 + h.cm[k] * h.mm[k] / f.mm[k])) / mass };
});
const seg = (id, from, to, mass, cm) => ({ id, from, to, mass: pair(mass), cm: pair(cm) });
/** 12 節。from、to：關節點編號（兩個的取中點）；質心＝from ＋ cm % ×（to − from）。 */
export const SEGMENTS = [
  seg('head', [7, 8], [7, 8], T4.head.mass, [0, 0]),
  seg('trunk', [11, 12], [23, 24], T4.trunk.mass, T4.trunk.cm),
  ...[0, 1].flatMap(s => [
    seg(`upper${s}`, [11 + s], [13 + s], T4.upper.mass, T4.upper.cm),
    seg(`fore${s}`, [13 + s], [15 + s], foreHand.map(f => f.mass), foreHand.map(f => f.cm)),
    seg(`thigh${s}`, [23 + s], [25 + s], T4.thigh.mass, T4.thigh.cm),
    seg(`shank${s}`, [25 + s], [27 + s], T4.shank.mass, T4.shank.cm),
    seg(`foot${s}`, [29 + s], [31 + s], T4.foot.mass, T4.foot.cm),
  ]),
];

export const COM_DEFAULTS = {     // 全部「暫定」
  visMin: 0.5,                    // 可見度低於這個值的點當成沒有（和 4.5 相同）
  gapSec: 0.1,                    // 補洞超過 0.1 秒才算「補的」；髖不見超過 0.1 秒的影格沒有質心
  filledSegs: 3,                  // 同一格有 ≥ 3 節是補的 → 這一格算「補的」
  maxFilledPct: 0.3,              // 「補的」影格 > 30 % → 整支改用髖
  posSec: 0.1,                    // 位置的平滑窗長（和 v1 的髖相同）
  winSec: [0.18, 0.30],           // 速度的窗長＝步的時間，限在這個範圍
  winDefault: 0.24,               // 不知道步的時間時
  hipOffsetM: 0.15,               // 起跑時髖相對質心前移的量（6.2 的粗估）：改用髖時的誤差
};
const HIPS = [23, 24], EARS = [7, 8], NOSE = 0;
const fin = Number.isFinite;

/** 線性內插補洞；開頭與結尾用最近的值。回傳每一格所在的洞有多長（秒；沒有洞是 0）。整條都沒有值 → 全部 Infinity。 */
function fill(t, v) {
  const n = v.length, gap = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    if (fin(v[i])) continue;
    let b = i; while (b < n && !fin(v[b])) b++;
    const a = i - 1;
    if (a < 0 && b >= n) { gap.fill(Infinity); return gap; }
    const g = a < 0 ? t[b] - t[i] : b >= n ? t[n - 1] - t[a] : t[b] - t[a];
    for (let k = i; k < b; k++) { v[k] = a < 0 ? v[b] : b >= n ? v[a] : v[a] + (v[b] - v[a]) * (t[k] - t[a]) / (t[b] - t[a]); gap[k] = g; }
    i = b - 1;
  }
  return gap;
}

export function comSeries(frames, { fps } = {}) {
  const P = COM_DEFAULTS, n = frames.length, t = frames.map(f => f.t);
  const H = n ? bodyHeightPx(frames) : NaN, minAbs = fin(H) ? H * 0.05 : 0;
  const nan = () => new Array(n).fill(NaN);
  const finish = (x, y, source, filledPct, sexDiffPx) => Object.defineProperty({ t, x, y, source, filledPct }, 'sexDiffPx', { value: sexDiffPx, enumerable: false });
  // 每個關節點各自去突波（v1 的 hampel）；x、y 有一個是突波就兩個都不要
  const raw = {};
  const joint = (i) => (raw[i] ??= (() => {
    const pick = (k) => hampel(frames.map(f => (f.lm && f.lm[i][3] >= P.visMin ? f.lm[i][k] : NaN)), 3, 4, minAbs);
    const x = pick(0), y = pick(1);
    for (let k = 0; k < n; k++) if (!fin(x[k]) || !fin(y[k])) { x[k] = NaN; y[k] = NaN; }
    return { x, y };
  })());
  // 髖：兩側的中點；只看得到一側時用那一側（側面看兩側幾乎重疊）
  const hip = { x: nan(), y: nan() };
  for (let k = 0; k < n; k++) for (const c of ['x', 'y']) { const v = HIPS.map(i => joint(i)[c][k]).filter(fin); if (v.length) hip[c][k] = v.reduce((a, b) => a + b, 0) / v.length; }
  const hipGap = fill(t, hip.x); fill(t, hip.y);
  const first = frames.findIndex((f, k) => HIPS.some(i => fin(joint(i).x[k])));
  let last = n - 1; while (last >= 0 && !HIPS.some(i => fin(joint(i).x[last]))) last--;
  const ok = (k) => first >= 0 && k >= first && k <= last && hipGap[k] <= P.gapSec + 1e-9;
  const hipOnly = (pct) => finish(hip.x.map((v, k) => (ok(k) ? v : NaN)), hip.y.map((v, k) => (ok(k) ? v : NaN)), 'hip', pct, 0);
  if (first < 0) return finish(nan(), nan(), 'hip', 1, 0);
  // 其他點補洞時補「相對髖的位置」：人一直在前進，直接補畫面位置會讓看不到的手臂留在原地
  const done = {};
  const joint2 = (i) => (done[i] ??= (() => {
    const j = joint(i), x = j.x.map((v, k) => v - hip.x[k]), y = j.y.map((v, k) => v - hip.y[k]);
    const gap = fill(t, x); fill(t, y);
    return { x: x.map((v, k) => v + hip.x[k]), y: y.map((v, k) => v + hip.y[k]), gap };
  })());
  // 兩耳都看不到的時間太長就整支改用鼻子（不逐格換，換了質心會跳）
  const seen = (ids) => { let c = 0; for (let k = first; k <= last; k++) if (ids.every(i => fin(joint(i).x[k]))) c++; return c; };
  const ears = [EARS, [7], [8], [NOSE]].map(ids => [ids, seen(ids)]);
  const need = 0.7 * (last - first + 1);
  const headIds = (ears.find(([, c]) => c >= need) ?? ears.reduce((a, b) => (b[1] > a[1] ? b : a)))[0];
  const at = (ids, c, k) => ids.reduce((s, i) => s + joint2(i)[c][k], 0) / ids.length;
  const never = (i) => !joint(i).x.some(fin);
  const segs = SEGMENTS.map(s => {
    if (s.id === 'head') return { ...s, from: headIds, to: headIds };
    // 沒有腳點的姿勢來源（coco17）：腳的質量放在腳踝
    if (s.id.startsWith('foot') && (never(s.from[0]) || never(s.to[0]))) { const a = [s.from[0] - 2]; return { ...s, from: a, to: a }; }
    return s;
  });
  // 質心：男女兩組各算一次，取平均
  const both = { F: { x: nan(), y: nan() }, M: { x: nan(), y: nan() } };
  for (const g of ['F', 'M']) {
    const total = segs.reduce((s, q) => s + q.mass[g], 0);
    for (const c of ['x', 'y']) for (let k = 0; k < n; k++) {
      let s = 0;
      for (const q of segs) { const a = at(q.from, c, k), b = at(q.to, c, k); s += q.mass[g] * (a + (b - a) * q.cm[g] / 100); }
      both[g][c][k] = s / total;
    }
  }
  let filled = 0, m = 0, d2 = 0, nd = 0;
  const x = nan(), y = nan();
  for (let k = first; k <= last; k++) {
    m++;
    const lost = segs.filter(q => [...q.from, ...q.to].some(i => joint2(i).gap[k] > P.gapSec + 1e-9)).length;
    if (lost >= P.filledSegs || !ok(k)) filled++;
    if (!ok(k)) continue;
    x[k] = (both.F.x[k] + both.M.x[k]) / 2; y[k] = (both.F.y[k] + both.M.y[k]) / 2;
    if (fin(x[k])) { d2 += (both.F.x[k] - both.M.x[k]) ** 2; nd++; }
  }
  const pct = filled / m;
  if (pct > P.maxFilledPct || !nd) return hipOnly(pct);
  return finish(x, y, 'com', pct, Math.sqrt(d2 / nd));
}

/**
 * 局部二次多項式（Savitzky–Golay；用真實時間，所以影格間隔不均勻也對）：在每一格求 deriv 階（0 或 1）的值。
 * 只用同一段連續有值的影格；靠近頭尾時窗不縮短，用同一個多項式在端點求值。
 */
export function localQuad(t, v, winSec, deriv) {
  const n = t.length, out = new Array(n).fill(NaN);
  for (let a = 0; a < n; a++) {
    if (!fin(v[a])) continue;
    let b = a; while (b + 1 < n && fin(v[b + 1])) b++;
    if (b - a >= 3) {
      const dt = median(t.slice(a + 1, b + 1).map((x, i) => x - t[a + i]));
      const h = Math.max(2, Math.round(winSec / dt / 2));
      for (let i = a; i <= b; i++) {
        const lo = clamp(i - h, a, Math.max(a, b - 2 * h)), hi = Math.min(b, lo + 2 * h);
        const S = [0, 0, 0, 0, 0], Y = [0, 0, 0], w = t[hi] - t[lo];     // 時間除以窗長，數值比較穩
        for (let k = lo; k <= hi; k++) { const u = (t[k] - t[i]) / w; let p = 1; for (let j = 0; j < 5; j++) { S[j] += p; if (j < 3) Y[j] += p * (v[k] - v[i]); p *= u; } }
        const [s0, s1, s2, s3, s4] = S, [y0, y1, y2] = Y;
        const D = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2);
        out[i] = deriv ? (s0 * (y1 * s4 - y2 * s3) - y0 * (s1 * s4 - s2 * s3) + s2 * (s1 * y2 - s2 * y1)) / D / w
          : v[i] + (y0 * (s2 * s4 - s3 * s3) - s1 * (y1 * s4 - y2 * s3) + s2 * (y1 * s3 - y2 * s2)) / D;
      }
    }
    a = b;
  }
  return out;
}

export function comSpeed(com, calib, { stepSec, fps, dirSign } = {}) {
  const P = COM_DEFAULTS;
  if (!calib?.toM || !com?.t?.length) return null;
  const { t, x, y } = com, n = t.length;
  const rawM = x.map((v, i) => (fin(v) ? calib.toM(v, y[i]) : NaN));
  if (!rawM.some(fin)) return null;
  const xM = localQuad(t, rawM, P.posSec, 0);
  // 公尺變大的方向在畫面上可能往左；v 一律往跑的方向為正
  const c = x.findIndex(fin), sgn = (Math.sign(calib.toM(x[c] + 1, y[c]) - calib.toM(x[c] - 1, y[c])) || 1) * (dirSign < 0 ? -1 : 1);
  const v = localQuad(t, rawM, stepSec > 0 ? clamp(stepSec, ...P.winSec) : P.winDefault, 1).map(q => q * sgn);
  const hip = com.source !== 'com';
  // √(σ_v0² ＋ (v·σ_scale)²)：真速度＝v × (1 ＋ 比例尺誤差) ＋ 瞬時速度的誤差（改用髖時再加髖相對質心每秒移動的量）
  const vErr = v.map((q, i) => (fin(q) ? propagate((o) => o.v * (1 + o.scale) + o.v0 + o.hip, { v: q, scale: { value: 0, sd: calib.scaleRel(x[i]) ?? NaN }, v0: { value: 0, sd: UNCERT_DEFAULTS.v0 }, hip: { value: 0, sd: hip ? P.hipOffsetM : 0 } }).err : NaN));
  for (let i = 0; i < n; i++) if (!(calib.scaleRel(x[i]) >= 0)) vErr[i] = NaN;       // 比例尺的誤差算不出來時不可以當成 0
  const xs = x.filter(fin), xMid = median(xs), yMid = median(y.filter(fin));
  const mPerPx = Math.abs(calib.toM(xMid + 0.5, yMid) - calib.toM(xMid - 0.5, yMid));
  const sdM = propagate((sys, sex, h) => sys + sex + h, [{ value: 0, sd: UNCERT_DEFAULTS.comSysM }, { value: 0, sd: (com.sexDiffPx ?? 0) * mPerPx }, { value: 0, sd: hip ? P.hipOffsetM : 0 }]).err;
  return { xM, v, vErr, sdM };
}
