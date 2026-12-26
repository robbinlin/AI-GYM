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

/**
 * 推估 1RM 的信心帶（校正問題的 delta 法，docs/SPORTS_SCIENCE_SPEC.md B.1）：
 *   σ² = (s²/b²)·(1/n + (e1RM − L̄)²/Sxx) + (σ_v1RM/b)²，s² 是直線的殘差變異數（自由度 n − 2）。
 * 顯示 ±1.96σ。只有兩個重量時直線一定通過兩點、沒有殘差，回傳 { twoPoint: true }（介面寫「兩點推估，無法給誤差範圍」）。
 * fit：fitLoadVelocity 的結果；回傳 null（沒有可用的直線）或 { e1rm, sd, half95, lo, hi, n, s, twoPoint }。
 */
export function e1rmBand(fit, sigmaV1rm = V1RM_SD_DEFAULT) {
  if (!fit || fit.invalid || !Number.isFinite(fit.e1rm)) return null;
  const n = fit.n, L = fit.loads, V = fit.vs, b = fit.slope, a = fit.intercept;
  if (n < 3) return { twoPoint: true, e1rm: fit.e1rm, n };
  const Lm = L.reduce((s, x) => s + x, 0) / n;
  let sxx = 0, sse = 0;
  for (let i = 0; i < n; i++) { sxx += (L[i] - Lm) ** 2; sse += (V[i] - (a + b * L[i])) ** 2; }
  const s2 = sse / (n - 2);
  const sv = Number.isFinite(sigmaV1rm) && sigmaV1rm >= 0 ? sigmaV1rm : V1RM_SD_DEFAULT;
  const sd = Math.sqrt((s2 / (b * b)) * (1 / n + (fit.e1rm - Lm) ** 2 / sxx) + (sv / b) ** 2);
  const half95 = 1.96 * sd;
  return { twoPoint: false, e1rm: fit.e1rm, sd, half95, lo: fit.e1rm - half95, hi: fit.e1rm + half95, n, s: Math.sqrt(s2), sigmaV1rm: sv };
}
