// 短跑 v2：著地、觸地中點、離地三個時刻的 2D 角度。歸屬：P1（docs/sprint/SPEC_V2.md 6.3）。純函式。
//   anglesAt(frames, tracks, t, o) → { trunk, thigh, shank, knee, hip }，每個都是 est()，單位是度。
//     frames：正規化後的影格；tracks：v1 trackFeet 的兩條腳軌跡（tracks[track].src[i]＝第 i 格這隻腳是模型標的左 0／右 1）；t：秒，可以落在兩格之間。
//     o：{ calib, sigmaKpPx（可以是 null）, width, track（0｜1；手動加的觸地是 null → 只有 trunk 算得出來）, dirSign, fps, point（'td'|'mid'|'to'）,
//          sigmaT（這個時刻的標準差，秒；沒有給時用 uncert.js 的預設值算） }
// 定義：軀幹＝髖中點→肩中點、大腿＝髖→膝、小腿＝踝→膝，偏離鉛直的角度，往跑的方向為正；膝角＝髖–膝–踝、髖角＝肩–髖–膝的夾角（伸直是 180°）。
// 每個角度：t 前後 0.02 秒的影格各算一個角度，用最小平方取 t 的值與斜率（角速度）。著地與離地那一刻角速度會突然改變，
// 所以 'td'、'to' 用在 t 轉折的兩段直線（兩側斜率各自一個）；'mid' 用二次曲線。影格不夠時退回一條直線；兩側都要有影格。
// ±² ＝ (√2·σ_kp ÷ 節段像素長)² ＋ (角速度 × σ_t)² ＋ 透視項² ＋ 模型下限² ＋ 各影格對那條線的殘差²（兩腿交叉、左右對調時會跳）。
import { est, propagate } from '../shared/estimate.js';
import { median } from '../../core/signal.js';
import { UNCERT_DEFAULTS } from './uncert.js';

export const ANGLE_KEYS = ['trunk', 'thigh', 'shank', 'knee', 'hip'];
export const HALF_WIN = 0.02;      // 秒
const STILL = 0.1;                 // 支撐腳的腳尖可以偏離多少（軀幹長度的倍數，約 5 公分）
const VIS = 0.5;                   // 關節點可見度低於這個就不用
const VIEW = Math.tan(32.5 * Math.PI / 180);   // 1 倍鏡頭的水平半視角（4.2）
const D = 180 / Math.PI, fin = Number.isFinite;
const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 0, Math.min(p[3], q[3])];
/** a→b 往上（或往下）偏離鉛直的角度，往跑的方向為正。 */
const lean = (a, b, up, dir) => Math.atan2((b[0] - a[0]) * dir, up ? a[1] - b[1] : b[1] - a[1]) * D;
const between = (p, q, r) => { const u = [p[0] - q[0], p[1] - q[1]], v = [r[0] - q[0], r[1] - q[1]]; return Math.atan2(Math.abs(u[0] * v[1] - u[1] * v[0]), u[0] * v[0] + u[1] * v[1]) * D; };
/** 透視項（度）：α 換到視角 θ 的地方差多少。 */
const persp = (deg, cosT) => { const a = deg / D; return Math.abs(a - Math.atan2(Math.sin(a) * cosT, Math.cos(a))) * D; };

/** 在 dt ＝ 0 的值、斜率（兩側不同時取比較大的）、殘差的標準差。 */
function fitAt(use, point) {
  const lsq = (basis) => {                                                 // 正規方程＋高斯消去；解不出來 → null
    const n = use.length, k = basis.length; if (n < k) return null;
    const X = use.map(x => basis.map(b => b(x.dt * 100))), A = basis.map((_, p) => [...basis.map((_, q) => X.reduce((s, r) => s + r[p] * r[q], 0)), X.reduce((s, r, i) => s + r[p] * use[i].a, 0)]);
    for (let p = 0; p < k; p++) {
      let m = p; for (let q = p + 1; q < k; q++) if (Math.abs(A[q][p]) > Math.abs(A[m][p])) m = q;
      if (Math.abs(A[m][p]) < 1e-6) return null;
      [A[p], A[m]] = [A[m], A[p]];
      for (let q = 0; q < k; q++) if (q !== p) { const f = A[q][p] / A[p][p]; for (let j = p; j <= k; j++) A[q][j] -= f * A[p][j]; }
    }
    const c = A.map((r, p) => r[k] / r[p]), sse = X.reduce((s, r, i) => s + (use[i].a - r.reduce((q, v, p) => q + v * c[p], 0)) ** 2, 0);
    return { c, res: n > k ? Math.sqrt(sse / (n - k)) : 0 };
  };
  const one = () => 1, x = (t) => t, before = use.filter(u => u.dt < 0).length, after = use.filter(u => u.dt > 0).length;
  if (before >= 2 && after >= 2) {
    const f = lsq(point === 'mid' ? [one, x, (t) => t * t] : [one, (t) => Math.min(t, 0), (t) => Math.max(t, 0)]);
    if (f) return { value: f.c[0], w: 100 * (point === 'mid' ? f.c[1] : Math.max(Math.abs(f.c[1]), Math.abs(f.c[2]))), res: f.res };
  }
  const f = lsq([one, x]);
  return f ? { value: f.c[0], w: 100 * f.c[1], res: f.res } : { value: use.reduce((s, u) => s + u.a, 0) / use.length, w: 0, res: 0 };
}

/** 每個角度用到的關節點與式子。p：{ hipM, sh, hip, knee, ank } */
const DEF = {
  trunk: { pts: ['hipM', 'sh'], f: (p, d) => lean(p.hipM, p.sh, true, d), segs: ['trunk'], floor: 'segDeg' },
  thigh: { pts: ['hip', 'knee'], f: (p, d) => lean(p.hip, p.knee, false, d), segs: ['thigh'], floor: 'segDeg' },
  shank: { pts: ['ank', 'knee'], f: (p, d) => lean(p.ank, p.knee, true, d), segs: ['shank'], floor: 'segDeg' },
  knee: { pts: ['hip', 'knee', 'ank'], f: (p) => between(p.hip, p.knee, p.ank), segs: ['thigh', 'shank'], floor: 'jointDeg' },
  hip: { pts: ['sh', 'hip', 'knee'], f: (p) => between(p.sh, p.hip, p.knee), segs: ['trunk', 'thigh'], floor: 'jointDeg' },
};

export function anglesAt(frames, tracks, t, { calib, sigmaKpPx, width = 1280, track, dirSign = 1, fps, point = 'mid', sigmaT } = {}) {
  const U = UNCERT_DEFAULTS;
  const near = [];
  frames.forEach((f, i) => { if (f.lm && Math.abs(f.t - t) <= Math.max(HALF_WIN, 1 / fps) + 1e-9) near.push(i); });
  // 觸地中點時兩腿正在交叉，模型常把支撐腿的點畫到另一條腿上。支撐腳應該不動：腳尖離開前後 0.04 秒的中位數太遠的影格，腿的角度不用
  const T = tracks?.[track], still = point === 'mid' && T?.toeX ? ['toeX', 'toeY'].map(k => median(T[k].filter((x, i) => frames[i].lm && Math.abs(frames[i].t - t) <= 2 * HALF_WIN))) : null;
  const pose = near.map(i => {
    const l = frames[i].lm, src = track == null ? -1 : tracks?.[track]?.src?.[i];
    const p = { hipM: mid(l[23], l[24]), sh: mid(l[11], l[12]) };
    if (still && Math.hypot(T.toeX[i] - still[0], T.toeY[i] - still[1]) > STILL * Math.hypot(p.sh[0] - p.hipM[0], p.sh[1] - p.hipM[1])) return { dt: frames[i].t - t, p };
    if (src === 0 || src === 1) { p.hip = l[23 + src]; p.knee = l[25 + src]; p.ank = l[27 + src]; }
    return { dt: frames[i].t - t, p };
  });
  const q = U.eventFrames / fps, sTd = Math.hypot(q, U.bTD, U.edgeSec), sTo = Math.hypot(q, U.bTO, U.edgeSec);
  const sT = sigmaT ?? (point === 'td' ? sTd : point === 'to' ? sTo : Math.hypot(sTd, sTo) / 2);
  const out = {};
  for (const k of ANGLE_KEYS) {
    const def = DEF[k];
    const use = pose.filter(x => def.pts.every(j => x.p[j] && x.p[j][3] >= VIS)).map(x => ({ ...x, a: def.f(x.p, dirSign) }));
    if (!use.some(x => x.dt <= 1e-9) || !use.some(x => x.dt >= -1e-9)) { out[k] = est(null, null, { noValueReason: '這個時刻的關節點看不清楚' }); continue; }
    const { value, w, res } = fitAt(use, point);                           // 度、度／秒、度
    // 關節點雜訊：每一個用到的點的 x、y 都差 σ_kp，對最近那一格的角度做誤差傳遞
    const c = use.reduce((b, x) => (Math.abs(x.dt) < Math.abs(b.dt) ? x : b)).p, inputs = { t: { value: 0, sd: sT } };
    for (const j of def.pts) for (const a of [0, 1]) inputs[`${j}${'xy'[a]}`] = { value: c[j][a], sd: sigmaKpPx ?? NaN };
    const a0 = def.f(c, dirSign);
    const fn = (v) => value + w * v.t + def.f(Object.fromEntries(def.pts.map(j => [j, [v[`${j}x`], v[`${j}y`]]])), dirSign) - a0;
    const cosT = Math.cos(Math.atan((c.hipM[0] - width / 2) / (width / 2) * VIEW));
    const extra = [res, ...def.segs.map(s => persp(DEF[s].f(c, dirSign), cosT)), U[def.floor]];
    const r = propagate(fn, inputs, { extra });
    out[k] = est(r.value, sigmaKpPx == null ? NaN : r.err, { inputs, formula: '這個時刻前後影格的角度做直線，取這個時刻的值' });
  }
  return out;
}
