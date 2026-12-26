// 負荷–速度曲線（load–velocity profile）與 1RM 推估。純函式。
import { linearFit } from './signal.js';

import { EXERCISES, EXERCISE_IDS } from './exercises/index.js';

// 1RM 時的平均速度（v1RM）預設值，單位 m/s。個人差異不小，介面上允許修改。
// 數值放在各動作模組（ex.v1rm）；v1rm 為 null 的動作（抓舉、挺舉）不提供負荷–速度曲線，不在這張表裡。
export const V1RM_DEFAULT = Object.fromEntries(EXERCISE_IDS.filter(id => EXERCISES[id].v1rm != null).map(id => [id, EXERCISES[id].v1rm]));

/**
 * points：[{ load（kg）, v（m/s，該重量最快一下的平均速度） }]
 * 回傳 null（資料不足）或 { slope, intercept, r2, e1rm, v1rm, loads, n, loadAt(v), vAt(load), quality }
 */
export function fitLoadVelocity(points, v1rm) {
  // 同一個重量只留最快的一筆
  const best = new Map();
  for (const p of points) {
    if (!(p.load > 0) || !(p.v > 0)) continue;
    const k = Math.round(p.load * 2) / 2;
    if (!best.has(k) || best.get(k) < p.v) best.set(k, p.v);
  }
  const loads = [...best.keys()].sort((a, b) => a - b);
  if (loads.length < 2) return null;
  const vs = loads.map(l => best.get(l));
  const fit = linearFit(loads, vs);
  const slope = fit.b, intercept = fit.a;
  if (!Number.isFinite(slope) || slope >= 0) {
    return { invalid: true, reason: '重量增加時速度沒有下降，無法推估。請確認每筆重量輸入正確，並且每一下都盡全力推起。', loads, vs, n: loads.length };
  }
  const e1rm = (v1rm - intercept) / slope;
  const span = (loads[loads.length - 1] - loads[0]) / Math.max(1, e1rm);
  let quality = 'low';
  if (loads.length >= 4 && fit.r2 >= 0.95 && span >= 0.3) quality = 'good';
  else if (loads.length >= 3 && fit.r2 >= 0.9 && span >= 0.2) quality = 'ok';
  return {
    slope, intercept, r2: fit.r2, e1rm, v1rm, loads, vs, n: loads.length, quality, span,
    loadAt: v => (v - intercept) / slope,
    vAt: load => intercept + slope * load,
    v0: intercept, l0: -intercept / slope,
  };
}

/** v1RM 的不確定度預設值（m/s，暫定；docs/SPORTS_SCIENCE_SPEC.md B.1）。負荷–速度卡片的進階選項可以改。 */
export const V1RM_SD_DEFAULT = 0.05;
/** 直線殘差的下限（m/s）：每個點是一下的平均速度，本身就有約 ±0.03 m/s 的誤差（規格 B.1 的 vl 列），殘差估得比它小只是運氣。 */
export const LV_RESID_FLOOR = 0.03;
/** 信心帶要重量跨距至少是推估 1RM 的這個比例才顯示（規格 B.1：「三種重量、跨 30 % 以上」）。 */
export const LV_MIN_SPAN = 0.3;

// ---------- Student t 分位數（信心帶用；不連外、不用套件） ----------
function lgamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5; tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015; for (const ci of c) ser += ci / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function betacf(x, a, b) {
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap; if (Math.abs(d) < 1e-300) d = 1e-300; d = 1 / d; let hh = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-300) d = 1e-300; c = 1 + aa / c; if (Math.abs(c) < 1e-300) c = 1e-300; d = 1 / d; hh *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-300) d = 1e-300; c = 1 + aa / c; if (Math.abs(c) < 1e-300) c = 1e-300; d = 1 / d;
    const del = d * c; hh *= del; if (Math.abs(del - 1) < 1e-12) break;
  }
  return hh;
}
/** 正規化的不完全 beta 函數 I_x(a, b)。 */
function ibeta(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(x, a, b) / a : 1 - bt * betacf(1 - x, b, a) / b;
}
/** Student t 分布（自由度 df，可以是小數）的累積機率。 */
export function tCdf(t, df) {
  const x = df / (df + t * t), ib = ibeta(x, df / 2, 0.5);
  return t >= 0 ? 1 - ib / 2 : ib / 2;
}
/** Student t 分布的分位數（p > 0.5）；自由度很大時就是常態的分位數。 */
export function tQuantile(p, df) {
  if (!(df > 0)) return NaN;
  if (df > 1e7) df = 1e7;
  let lo = 0, hi = 1e4;
  for (let i = 0; i < 200 && hi - lo > 1e-12; i++) { const m = (lo + hi) / 2; if (tCdf(m, df) < p) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/**
 * 推估 1RM 的信心帶（校正問題的 delta 法，docs/SPORTS_SCIENCE_SPEC.md B.1）：
 *   σ² = (s²/b²)·(1/n + (e1RM − L̄)²/Sxx) + (σ_v1RM/b)²，s² 是直線的殘差變異數（自由度 n − 2）。
 * 95 % 信心帶 = ±t·σ。殘差那一項是由 n − 2 個自由度估出來的，所以用 Student t 的分位數，自由度用 Welch–Satterthwaite 合併
 * （σ_v1RM 當成已知）：ν = σ⁴ ÷（殘差項² ÷ (n − 2)）。σ_v1RM 很大時 t → 1.96；殘差主導、只有三個重量時 t 可到 12.7（審查第 1 輪：用 1.96 時實際只涵蓋 70–90 %）。
 * 殘差的標準差不小於 LV_RESID_FLOOR（小於它時用下限）；自由度一律用 n − 2 的 Welch–Satterthwaite。重量跨距不到 LV_MIN_SPAN 時 narrow = true（介面不顯示信心帶）。
 * 涵蓋率（1000–4000 組合成資料，各種情境）寫在 docs/lifts/TEST_REPORT.md D.5。
 * 只有兩個重量時直線一定通過兩點、沒有殘差，回傳 { twoPoint: true }（介面寫「兩點推估，無法給誤差範圍」）。
 * fit：fitLoadVelocity 的結果；回傳 null（沒有可用的直線）或 { e1rm, sd, half95, lo, hi, n, s, df, t, twoPoint }。
 */
export function e1rmBand(fit, sigmaV1rm = V1RM_SD_DEFAULT) {
  if (!fit || fit.invalid || !Number.isFinite(fit.e1rm)) return null;
  const n = fit.n, L = fit.loads, V = fit.vs, b = fit.slope, a = fit.intercept;
  if (n < 3) return { twoPoint: true, e1rm: fit.e1rm, n };
  const Lm = L.reduce((s, x) => s + x, 0) / n;
  let sxx = 0, sse = 0;
  for (let i = 0; i < n; i++) { sxx += (L[i] - Lm) ** 2; sse += (V[i] - (a + b * L[i])) ** 2; }
  const s2raw = sse / (n - 2);
  const floored = s2raw < LV_RESID_FLOOR ** 2;
  const s2 = floored ? LV_RESID_FLOOR ** 2 : s2raw;
  const sv = Number.isFinite(sigmaV1rm) && sigmaV1rm >= 0 ? sigmaV1rm : V1RM_SD_DEFAULT;
  const A = (s2 / (b * b)) * (1 / n + (fit.e1rm - Lm) ** 2 / sxx), B = (sv / b) ** 2;
  const sd = Math.sqrt(A + B);
  // 用了下限時自由度照樣是 n − 2（第 2 輪審查：殘差剛好估得小的那幾組才會顯示，當成已知會讓顯示的帶子太窄）
  const df = !(A > 0) ? Infinity : (A + B) ** 2 / (A * A / (n - 2));
  const t = tQuantile(0.975, df);
  const half95 = t * sd;
  return { twoPoint: false, e1rm: fit.e1rm, sd, half95, lo: fit.e1rm - half95, hi: fit.e1rm + half95, n, s: Math.sqrt(s2raw), sUsed: Math.sqrt(s2), floored, sigmaV1rm: sv, df, t, narrow: !(fit.span >= LV_MIN_SPAN) };
}
