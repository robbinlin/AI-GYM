// 場地球類外部負荷測試用的合成軌跡（排球的測試用，羽球的測試也 import 這一份；不是測試檔）。真值是解析的移動模型（min-jerk）在 400 Hz 下的積分。
// 球員在場上「站一會兒 → 跑到另一點」反覆，跑的速度峰值 vpk（m/s）；站著時完全不動（站著的晃動另外用 sway 加，真值不算它）。
import { rng } from '../../js/sports/shared/rng.js';

export function normalOf(R) { return () => { let u = 0; while (u <= 1e-12) u = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * R()); }; }

/**
 * o：{ dur（秒）, fps, halfL, halfW（半場的長、寬，公尺）, side（−1／+1：在哪一個半場）, vpk:[最低, 最高], dwell:[最短, 最長], sway（站著晃動的振幅，公尺） }
 * 回傳 { pts:[{t,x,y}]（取樣）, D（真值距離，不含晃動）, at(t), speed(t) }
 */
export function courtPath(seed, o = {}) {
  const { dur = 60, fps = 30, halfL = 9, halfW = 4.5, side = -1, vpk = [4.5, 6.5], dwell = [0.4, 2.5], sway = 0 } = o;
  const R = rng(seed);
  const U = (a, b) => a + (b - a) * R();
  const segs = [];
  let t = 0, p = [side * U(1, halfL - 1), U(-halfW + 0.5, halfW - 0.5)];
  while (t < dur + 1) {
    const w = U(dwell[0], dwell[1]);
    segs.push({ t0: t, t1: t + w, a: p, b: p }); t += w;
    const q = [side * U(0.8, halfL - 0.5), U(-halfW + 0.3, halfW - 0.3)];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const T = Math.max(0.5, 1.875 * d / U(vpk[0], vpk[1]));
    segs.push({ t0: t, t1: t + T, a: p, b: q }); t += T; p = q;
  }
  const seg = (tt) => segs.find(s => tt >= s.t0 && tt <= s.t1) || segs[segs.length - 1];
  const at = (tt) => {
    const s = seg(tt), u = Math.max(0, Math.min(1, (tt - s.t0) / ((s.t1 - s.t0) || 1)));
    const m = 10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5;
    return [s.a[0] + (s.b[0] - s.a[0]) * m, s.a[1] + (s.b[1] - s.a[1]) * m];
  };
  const speed = (tt) => { const a = at(tt - 1e-4), b = at(tt + 1e-4); return Math.hypot(b[0] - a[0], b[1] - a[1]) / 2e-4; };
  let D = 0, prev = null;
  for (let tt = 0; tt <= dur + 1e-9; tt += 1 / 400) { const q = at(tt); if (prev) D += Math.hypot(q[0] - prev[0], q[1] - prev[1]); prev = q; }
  const sw = { fx: U(0.25, 0.6), fy: U(0.25, 0.6), px: U(0, 6.28), py: U(0, 6.28) };
  const pts = [];
  for (let i = 0; i <= Math.round(dur * fps); i++) {
    const tt = i / fps, q = at(tt);
    pts.push({ t: tt, x: q[0] + sway * Math.sin(2 * Math.PI * sw.fx * tt + sw.px), y: q[1] + sway * Math.sin(2 * Math.PI * sw.fy * tt + sw.py) });
  }
  return { pts, D, at, speed, dur };
}

/** 加高斯位置雜訊（固定種子）；缺的樣本照舊是缺的。 */
export function addNoise(pts, sigma, seed) {
  const n = normalOf(rng(seed));
  return pts.map(p => (Number.isFinite(p.x) && Number.isFinite(p.y) ? { ...p, x: p.x + sigma * n(), y: p.y + sigma * n() } : p));
}

/** 真值的高速移動次數：速度（400 Hz）≥ thr 持續 ≥ minSec 的段數。 */
export function truthHsr(path, thr, minSec = 0.3) {
  let n = 0, start = null;
  for (let tt = 0; tt <= path.dur; tt += 1 / 400) {
    const on = path.speed(tt) >= thr;
    if (on && start == null) start = tt;
    if (!on && start != null) { if (tt - start >= minSec) n++; start = null; }
  }
  if (start != null && path.dur - start >= minSec) n++;
  return n;
}

/** 站著不動的人（σ 的雜訊）。 */
export function stillPts(sec, fps, sigma, seed, at = [1, 2]) {
  const n = normalOf(rng(seed));
  return Array.from({ length: Math.round(sec * fps) }, (_, i) => ({ t: i / fps, x: at[0] + sigma * n(), y: at[1] + sigma * n() }));
}

/** 一階自迴歸的位置雜訊（相鄰樣本相關 rho，邊際標準差 sigma；固定種子）。偵測框「偏一陣子」的近似。 */
export function ar1Noise(pts, sigma, rho, seed) {
  const n = normalOf(rng(seed)), c = Math.sqrt(1 - rho * rho);
  let ex = sigma * n(), ey = sigma * n();
  return pts.map(p => { if (!(Number.isFinite(p.x) && Number.isFinite(p.y))) return p; const q = { ...p, x: p.x + ex, y: p.y + ey }; ex = rho * ex + sigma * c * n(); ey = rho * ey + sigma * c * n(); return q; });
}
