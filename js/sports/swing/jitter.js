// 關節點抖動的估計（規格 5.5、13.3 R5）：用二次差分，沿用 js/core/jump.js 的想法。純函式。
// 白雜訊 σ 的二次差分 x[i+1] − 2x[i] + x[i−1] 的標準差是 √6·σ；慢速的真實移動（加速度小）幾乎不會進到二次差分裡。
// 用中位數絕對偏差（MAD）取穩健的估計，避免快速動作的那幾格把估計撐大。
import { median } from '../../core/signal.js';

/** 一條序列的抖動（同單位的標準差）。 */
export function jitterOf(x) {
  const d = [];
  for (let i = 1; i < x.length - 1; i++) { const v = x[i + 1] - 2 * x[i] + x[i - 1]; if (Number.isFinite(v)) d.push(v); }
  if (d.length < 5) return NaN;
  const m = median(d);
  const mad = median(d.map(v => Math.abs(v - m))) * 1.4826;
  return mad / Math.sqrt(6);
}
/** 畫面上某個關節的抖動（像素，x 與 y 的平方平均）。S.img 要是沒有平滑過的序列（buildSwingSeries 的 smooth: false）。 */
export function jointJitterPx(S, joint, lo = 0, hi = S.n - 1) {
  const xs = [], ys = [];
  for (let i = lo; i <= hi; i++) { xs.push(S.img[i][joint][0]); ys.push(S.img[i][joint][1]); }
  const jx = jitterOf(xs), jy = jitterOf(ys);
  return Math.sqrt((jx * jx + jy * jy) / 2);
}
