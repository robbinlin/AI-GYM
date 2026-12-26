// 動力鏈順序（docs/SPORTS_SCIENCE_SPEC.md B.3 的 seqOrder、seqGap、handSpeed、segPeakOmega；D.0）。
// 平台共用的純計算模組：不碰 DOM、不 import 任何東西，Node 可測。網球與高爾夫共用。
//
//   kinematicSequence(frames, { fps, window, hand, segments, up, scale, smooth, minFps, minGapFrames })
//     frames：[{ t（秒）, world: [[x, y, z] × 33] | null }]（MediaPipe 的 33 點；也接受直接給 33 點的陣列，t 由 fps 推）
//     → { peaks: [{ seg, t, value, unit, i }], order, proximalToDistal, gaps, resolvable, reason, ties, fps }
//
// 各段（預設 ['pelvis', 'trunk', 'arm', 'hand']，由近到遠）：
//   pelvis：左右髖連線在水平面上的朝向（繞垂直軸）的角速度 |dθ/dt|（°/s）
//   trunk：左右肩連線的朝向，同上（°/s）
//   arm：持拍（引導）手上臂（肩→肘）方向的角速度（°/s）
//   hand：持拍（引導）手腕的線速度 × scale（m/s；scale 是身高比例尺，世界座標已經是公尺時給 1）
//   自訂：{ id, kind: 'yaw'|'vector'|'point', joints: [a, b]｜[a] , unit?, smoothSec? }
// 垂直軸 up 預設 'y'（朝上或朝下都一樣：繞垂直軸的角速度只看水平面上的投影）。
// window：{ t0, t1 }（秒，含兩端）只在這段時間（例如「下桿／前揮開始 → 擊球」）找峰值；沒給＝整段。
// smooth：角度與位置先做幾格的置中移動平均（格數，取奇數；1＝不平滑）。沒給時依各段的 smoothSec：轉動（yaw）0.04 秒、上臂 0.03 秒、手 0.015 秒
// （骨盆、軀幹的峰寬、訊號小，要多平滑；手的峰窄，平滑多了會壓低峰值）。對稱的平滑不會移動對稱峰值的時刻。
// 峰值時刻：峰頂附近（≥ 峰值的 90 %、左右最多 peakHalfSec＝0.03 秒）做最小平方拋物線，求頂點（不到一格的精度）。
//
// 能不能列順序（規格 B.3）：fps < minFps（預設 120）→ resolvable:false，order／gaps／proximalToDistal 都是 null，reason 說明要用慢動作拍；
// 峰值仍然回傳（segPeakOmega 是隱藏項，只給程式與測試用）。fps 足夠時，相鄰兩段（依 segments 的順序）峰值相隔不到 minGapFrames（預設 2）格的，
// 列在 ties（「分不出先後」）；proximalToDistal：所有分得出先後的相鄰兩段都是由近到遠 → true；有任何一對分得出且順序相反 → false；
// 只有分不出先後的 → null。

export const KINSEQ_DEFAULTS = { minFps: 120, minGapFrames: 2, segments: ['pelvis', 'trunk', 'arm', 'hand'], peakHalfSec: 0.03 };
export const SMOOTH_SEC = { yaw: 0.04, vector: 0.03, point: 0.015 };
export const SEG_NAME = { pelvis: '骨盆', trunk: '軀幹', arm: '上臂', hand: '手' };
const DEG = 180 / Math.PI;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const L = { lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24 };

/** 預設各段的定義（hand：'R'｜'L'＝持拍或引導手）。 */
export function segmentDefs(hand = 'R') {
  const R = hand !== 'L';
  return {
    pelvis: { id: 'pelvis', kind: 'yaw', joints: [L.lHip, L.rHip], unit: '°/s' },
    trunk: { id: 'trunk', kind: 'yaw', joints: [L.lSh, L.rSh], unit: '°/s' },
    arm: { id: 'arm', kind: 'vector', joints: R ? [L.rSh, L.rEl] : [L.lSh, L.lEl], unit: '°/s' },
    hand: { id: 'hand', kind: 'point', joints: R ? [L.rWr] : [L.lWr], unit: 'm/s' },
  };
}

const AX = { x: 0, y: 1, z: 2 };
/** 置中移動平均（k 格，奇數；缺的值不算）。 */
function smoothArr(v, k) {
  if (k <= 1) return v.slice();
  const h = k >> 1, out = new Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(v.length - 1, i + h); j++) if (fin(v[j])) { s += v[j]; c++; }
    out[i] = fin(v[i]) && c ? s / c : null;
  }
  return out;
}
/** 角度去纏繞（相鄰兩格差超過 π 時加減 2π）。 */
function unwrap(a) {
  const out = a.slice();
  let off = 0, prev = null;
  for (let i = 0; i < a.length; i++) {
    if (!fin(a[i])) { out[i] = null; continue; }
    if (prev != null) { let d = a[i] + off - prev; while (d > Math.PI) { off -= 2 * Math.PI; d -= 2 * Math.PI; } while (d < -Math.PI) { off += 2 * Math.PI; d += 2 * Math.PI; } }
    out[i] = a[i] + off; prev = out[i];
  }
  return out;
}
/** 中央差分（端點用單邊）；缺的值附近回傳 null。 */
function deriv(v, ts) {
  const n = v.length, out = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const a = i > 0 && fin(v[i - 1]) ? i - 1 : i, b = i < n - 1 && fin(v[i + 1]) ? i + 1 : i;
    if (a === b || !fin(v[a]) || !fin(v[b])) continue;
    out[i] = (v[b] - v[a]) / (ts[b] - ts[a]);
  }
  return out;
}

/** 一段的速度曲線（每一格；量不到是 null）。 */
function segSpeed(def, poses, ts, upAxis, k, scale) {
  const n = poses.length;
  const h = [0, 1, 2].filter(i => i !== upAxis);   // 水平面的兩個軸
  if (def.kind === 'yaw') {
    const [a, b] = def.joints;
    const ang = poses.map(p => (p && p[a] && p[b] ? Math.atan2(p[b][h[1]] - p[a][h[1]], p[b][h[0]] - p[a][h[0]]) : null));
    const th = smoothArr(unwrap(ang), k);
    return deriv(th, ts).map(w => (fin(w) ? Math.abs(w) * DEG : null));
  }
  if (def.kind === 'vector') {
    const [a, b] = def.joints;
    const comps = [0, 1, 2].map(c => smoothArr(poses.map(p => (p && p[a] && p[b] ? p[b][c] - p[a][c] : null)), k));
    const unit = [];
    for (let i = 0; i < n; i++) {
      const v = comps.map(cc => cc[i]);
      const len = v.every(fin) ? Math.hypot(...v) : 0;
      unit.push(len > 1e-9 ? v.map(x => x / len) : null);
    }
    const out = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const ia = i > 0 && unit[i - 1] ? i - 1 : i, ib = i < n - 1 && unit[i + 1] ? i + 1 : i;
      if (ia === ib || !unit[ia] || !unit[ib]) continue;
      const u = unit[ia], v = unit[ib];
      const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      const cr = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
      out[i] = Math.atan2(cr, dot) / (ts[ib] - ts[ia]) * DEG;
    }
    return out;
  }
  // point：線速度
  const [j] = def.joints;
  const comps = [0, 1, 2].map(c => smoothArr(poses.map(p => (p && p[j] ? p[j][c] : null)), k));
  const d = comps.map(cc => deriv(cc, ts));
  return d[0].map((_, i) => (fin(d[0][i]) && fin(d[1][i]) && fin(d[2][i]) ? Math.hypot(d[0][i], d[1][i], d[2][i]) * scale : null));
}

/**
 * 在 [i0, i1] 找最大值，再用峰頂附近（值 ≥ 峰值的 frac、左右最多 maxHalf 格、至少各 1 格）的最小平方拋物線求頂點的時刻與大小。
 * 寬而平的峰（骨盆）只用三點內插時雜訊會讓時刻偏好幾格；用峰頂一段一起擬合比較穩。頂點落在擬合範圍外時退回最大的那一格。
 */
function peakOf(sp, ts, i0, i1, maxHalf = 1, frac = 0.9) {
  let bi = -1, bv = -Infinity;
  for (let i = i0; i <= i1; i++) if (fin(sp[i]) && sp[i] > bv) { bv = sp[i]; bi = i; }
  if (bi < 0) return null;
  let a = bi, b = bi;
  while (a - 1 >= i0 && bi - (a - 1) <= maxHalf && fin(sp[a - 1]) && (sp[a - 1] >= frac * bv || bi - a < 1)) a--;
  while (b + 1 <= i1 && (b + 1) - bi <= maxHalf && fin(sp[b + 1]) && (sp[b + 1] >= frac * bv || b - bi < 1)) b++;
  if (b - a < 2) return { t: ts[bi], value: bv, i: bi };
  // 最小平方擬合 y = c0 + c1·u + c2·u²（u＝時間 − 峰值格的時間）
  let S0 = 0, S1 = 0, S2 = 0, S3 = 0, S4 = 0, Y0 = 0, Y1 = 0, Y2 = 0;
  for (let i = a; i <= b; i++) { const u = ts[i] - ts[bi], y = sp[i], u2 = u * u; S0++; S1 += u; S2 += u2; S3 += u2 * u; S4 += u2 * u2; Y0 += y; Y1 += u * y; Y2 += u2 * y; }
  const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const A = [[S0, S1, S2], [S1, S2, S3], [S2, S3, S4]], D = det3(A);
  if (!(Math.abs(D) > 1e-30)) return { t: ts[bi], value: bv, i: bi };
  const col = (k, v) => A.map((r, j) => r.map((x, c) => (c === k ? v[j] : x)));
  const Y = [Y0, Y1, Y2];
  const c0 = det3(col(0, Y)) / D, c1 = det3(col(1, Y)) / D, c2 = det3(col(2, Y)) / D;
  if (!(c2 < 0)) return { t: ts[bi], value: bv, i: bi };
  const u = -c1 / (2 * c2);
  if (u < ts[a] - ts[bi] || u > ts[b] - ts[bi]) return { t: ts[bi], value: bv, i: bi };
  return { t: ts[bi] + u, value: c0 + c1 * u + c2 * u * u, i: bi };
}

/** 見檔頭。 */
export function kinematicSequence(frames, o = {}) {
  const P = { ...KINSEQ_DEFAULTS, ...o };
  const list = (frames || []).map((f, i) => (Array.isArray(f) ? { t: fin(P.fps) ? i / P.fps : i, world: f } : f));
  const ts = list.map(f => f.t);
  const poses = list.map(f => f.world || null);
  let fps = P.fps;
  if (!fin(fps) || fps <= 0) {
    const d = []; for (let i = 1; i < ts.length; i++) if (ts[i] > ts[i - 1]) d.push(ts[i] - ts[i - 1]);
    d.sort((a, b) => a - b);
    fps = d.length ? 1 / d[d.length >> 1] : 0;
  }
  const defs = segmentDefs(P.hand);
  const segs = (P.segments || KINSEQ_DEFAULTS.segments).map(s => (typeof s === 'string' ? defs[s] : s)).filter(Boolean);
  const upAxis = AX[P.up] ?? 1;
  const kOf = (def) => Math.max(1, (fin(P.smooth) ? Math.round(P.smooth) : Math.round(fps * (def.smoothSec ?? SMOOTH_SEC[def.kind] ?? 0.02))) | 1);
  const scale = fin(P.scale) ? P.scale : 1;
  const w = P.window || {};
  const t0 = fin(w.t0) ? w.t0 : -Infinity, t1 = fin(w.t1) ? w.t1 : Infinity;
  let i0 = ts.findIndex(t => t >= t0 - 1e-9), i1 = -1;
  for (let i = ts.length - 1; i >= 0; i--) if (ts[i] <= t1 + 1e-9) { i1 = i; break; }
  const out = { peaks: [], order: null, proximalToDistal: null, gaps: null, resolvable: false, reason: '', ties: [], fps };
  if (i0 < 0 || i1 < i0) { out.reason = '找峰值的時間窗裡沒有影格'; return out; }
  const missing = [];
  for (const def of segs) {
    const sp = segSpeed(def, poses, ts, upAxis, kOf(def), scale);
    const pk = peakOf(sp, ts, i0, i1, Math.max(1, Math.round(fps * P.peakHalfSec)));
    if (!pk) { missing.push(def.id); continue; }
    out.peaks.push({ seg: def.id, t: pk.t, value: pk.value, unit: def.unit || (def.kind === 'point' ? 'm/s' : '°/s'), i: pk.i });
  }
  if (missing.length) { out.reason = `量不到${missing.map(id => SEG_NAME[id] || id).join('、')}的動作，不列順序`; return out; }
  if (!(fps >= P.minFps)) {
    out.reason = `幀率不足（每秒 ${Math.round(fps)} 格；要 ${P.minFps} 格以上），不列順序。相鄰兩段的峰值常只差 20–50 毫秒，請用慢動作拍。`;
    return out;
  }
  out.resolvable = true;
  const byId = Object.fromEntries(out.peaks.map(p => [p.seg, p]));
  out.order = out.peaks.slice().sort((a, b) => a.t - b.t).map(p => p.seg);
  const frameSec = 1 / fps;
  out.gaps = [];
  let bad = false, unsure = false;
  for (let i = 1; i < segs.length; i++) {
    const a = byId[segs[i - 1].id], b = byId[segs[i].id];
    const dt = b.t - a.t, frames = dt / frameSec;
    const ok = Math.abs(frames) >= P.minGapFrames - 1e-9;
    out.gaps.push({ a: a.seg, b: b.seg, ms: dt * 1000, frames, resolvable: ok });
    if (!ok) { out.ties.push([a.seg, b.seg]); unsure = true; }
    else if (dt < 0) bad = true;
  }
  out.proximalToDistal = bad ? false : unsure ? null : true;
  return out;
}
