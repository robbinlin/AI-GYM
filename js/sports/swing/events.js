// 事件偵測的共用工具（規格 5.4）。純函式，不碰 DOM。所有視窗以秒計。
import { J, sides, mid2 } from './vec.js';
import { quantile } from './plane.js';

/**
 * 手的位置（畫面）：mode 'two'＝兩手腕中點（打擊、高爾夫）；'one'＝慣用手的食指根部（可見度 ≥ 0.5），否則手腕。
 * 回傳 (i) → [x, y]。
 */
export function handFn(S, mode, hand, raw = false) {
  const { hit } = sides(hand);
  const src = raw && S.imgRaw ? S.imgRaw : S.img;
  if (mode === 'two') return (i) => { const p = src[clampI(S, i)]; return mid2(p[J.lWr], p[J.rWr]); };
  return (i) => { const p = src[clampI(S, i)]; const q = p[hit.index][3] >= 0.5 ? p[hit.index] : p[hit.wr]; return [q[0], q[1]]; };
}
export const clampI = (S, i) => Math.max(0, Math.min(S.n - 1, i));
/** 關節（或點函式）在畫面上的速度序列 ÷ U（身高／秒），中央差分。 */
export function speed2(S, pt, U) {
  const f = typeof pt === 'function' ? pt : (i) => S.img[clampI(S, i)][pt];
  const v = new Float64Array(S.n);
  for (let i = 0; i < S.n; i++) {
    const lo = Math.max(0, i - 1), hi = Math.min(S.n - 1, i + 1);
    const a = f(lo), b = f(hi);
    v[i] = hi > lo ? Math.hypot(b[0] - a[0], b[1] - a[1]) * S.fps / (hi - lo) / U : 0;
  }
  return v;
}
/** 某個分量（0＝x、1＝y）的速度（像素／秒，帶正負號），中央差分。 */
export function vel1(S, pt, d) {
  const f = typeof pt === 'function' ? pt : (i) => S.img[clampI(S, i)][pt];
  const v = new Float64Array(S.n);
  for (let i = 0; i < S.n; i++) { const lo = Math.max(0, i - 1), hi = Math.min(S.n - 1, i + 1); v[i] = hi > lo ? (f(hi)[d] - f(lo)[d]) * S.fps / (hi - lo) : 0; }
  return v;
}
/** 世界座標的速度（m/s）。joint 可以是關節編號或 (i) → [x,y,z] 的函式。 */
export function speed3(S, joint) {
  const f = typeof joint === 'function' ? joint : (i) => S.world[i][joint];
  const v = new Float64Array(S.n);
  for (let i = 0; i < S.n; i++) {
    const lo = Math.max(0, i - 1), hi = Math.min(S.n - 1, i + 1);
    const a = f(lo), b = f(hi);
    v[i] = hi > lo ? Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * S.fps / (hi - lo) : 0;
  }
  return v;
}

/**
 * 區域最大值：前後 minSec 內最大；低於「這段影片較快那幾次（前 25%）的 relMin 倍」或 absMin 的不算。
 * 回傳 [{ i, v }]（依時間排序）。
 */
export function peaks(v, fps, { minSec = 0.6, relMin = 0.45, absMin = 0, lo = 0, hi = v.length - 1 } = {}) {
  const half = Math.max(1, Math.round(minSec * fps));
  const out = [];
  for (let i = Math.max(1, lo); i <= Math.min(v.length - 2, hi); i++) {
    if (!(v[i] >= absMin)) continue;
    let isMax = true;
    for (let k = Math.max(0, i - half); k <= Math.min(v.length - 1, i + half); k++) if (v[k] > v[i] || (v[k] === v[i] && k < i)) { isMax = false; break; }
    if (isMax) out.push({ i, v: v[i] });
  }
  if (!out.length) return out;
  const ref = quantile(out.map(p => p.v), 0.75);
  return out.filter(p => p.v >= Math.max(absMin, ref * relMin));
}
/**
 * 峰值的細修：平滑過的速度找到峰值 i 之後，在沒有平滑的序列（S.imgRaw）上、前後 half 格內再找一次最大值並配拋物線。
 * 平滑會把「慢慢加速、突然停下」的不對稱峰值往前拉（出手、擊球都是這樣）。pt 是 (S, i) 之外的同一個點函式：ptRaw(i)。
 */
export function refinePeak(S, ptRaw, U, i, half = 2) {
  if (!S.imgRaw || S.win === 0) return null;
  // 半格位置的速度（相鄰兩格的差）：中央差分會把兩格的速度平均，不對稱的峰值會被拉向慢的那一邊
  const lo = Math.max(0, i - half - 1), hi = Math.min(S.n - 2, i + half + 1);
  const v = new Float64Array(S.n);
  for (let k = lo; k <= hi; k++) { const a = ptRaw(k), b = ptRaw(k + 1); v[k] = Math.hypot(b[0] - a[0], b[1] - a[1]) * S.fps / U; }
  const j = argExt(v, Math.max(lo + 1, i - half - 1), Math.min(hi - 1, i + half), 'max');
  return j < 0 ? null : subframe(v, j) + 0.5;
}
/** 用峰值（或谷值）前後三點配拋物線，回傳格內的位置（小數格）。 */
export function subframe(v, i) {
  if (i <= 0 || i >= v.length - 1) return i;
  const a = v[i - 1], b = v[i], c = v[i + 1];
  const den = a - 2 * b + c;
  if (Math.abs(den) < 1e-12) return i;
  const d = 0.5 * (a - c) / den;
  return i + Math.max(-0.5, Math.min(0.5, d));
}
/** 區段內的最大值或最小值所在的格（kind：'max'／'min'）。 */
export function argExt(v, lo, hi, kind = 'max') {
  let best = -1, bv = kind === 'max' ? -Infinity : Infinity;
  for (let i = Math.max(0, lo); i <= Math.min(v.length - 1, hi); i++) { const x = v[i]; if (!Number.isFinite(x)) continue; if (kind === 'max' ? x > bv : x < bv) { bv = x; best = i; } }
  return best;
}
/** 速度低於門檻、持續至少 minSec 的區段：[{ a, b }]（格，含）。 */
export function stillRuns(v, thr, minSec, fps, lo = 0, hi = v.length - 1) {
  const need = Math.max(1, Math.round(minSec * fps));
  const out = [];
  let s = -1;
  for (let i = lo; i <= hi + 1; i++) {
    const still = i <= hi && v[i] < thr;
    if (still && s < 0) s = i;
    if (!still && s >= 0) { if (i - s >= need) out.push({ a: s, b: i - 1 }); s = -1; }
  }
  return out;
}
/** 從 from 開始（往 step 方向找），x 第一次往 dir（+1 往上越過、−1 往下越過）越過 level 的位置（小數格，線性內插）。找不到回 null。 */
export function crossing(x, level, from, dir, to = null, step = 1) {
  const end = to ?? (step > 0 ? x.length - 1 : 0);
  for (let i = from; step > 0 ? i < end : i > end; i += step) {
    const a = x[i], b = x[i + step];
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const hit = dir > 0 ? a < level && b >= level : a > level && b <= level;
    if (hit) { const u = (level - a) / (b - a); return i + step * u; }
  }
  return null;
}
/** 事件的輸出格式：{ t, i（最近的格）, fi（小數格）, pm（± 秒，至少 0.5 格）, conf, manual, note }。 */
export function mkEvent(S, fi, { pm = 0, conf = 'high', note = null } = {}) {
  if (fi == null || !Number.isFinite(fi)) return null;
  const f = Math.max(0, Math.min(S.n - 1, fi));
  return { t: S.t0 + f / S.fps, i: Math.round(f), fi: f, pm: Math.max(pm, 0.5 / S.fps), conf, manual: false, note };
}
/** 手動移格之後的事件。 */
export function shiftEvent(S, ev, frames) {
  if (!ev || !frames) return ev;
  const f = Math.max(0, Math.min(S.n - 1, Math.round(ev.fi) + frames));
  return { ...ev, fi: f, i: f, t: S.t0 + f / S.fps, manual: true, conf: ev.conf === 'low' ? 'mid' : ev.conf };
}
