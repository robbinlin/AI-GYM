// 畫面平面的幾何（規格 5.1–5.3、4.5）：角度、縮短檢查、投影轉角、身高像素。純函式，不碰 DOM。
// 畫面座標：x 向右、y 向下（像素）。S 是 series.js 的序列。
import { J, DEG, clamp, horiz, sub, heading, wrapDeg, mid2, dist2 } from './vec.js';
import { median } from '../../core/signal.js';

/** 畫面上以 b 為頂點、ba 與 bc 的夾角（0–180°）。 */
export function ang2(a, b, c) {
  const ux = a[0] - b[0], uy = a[1] - b[1], vx = c[0] - b[0], vy = c[1] - b[1];
  const d = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (d < 1e-9) return NaN;
  return Math.acos(clamp((ux * vx + uy * vy) / d, -1, 1)) * DEG;
}
/** 線段 a→b 和鉛直線（往上）的夾角（0–180°），不分左右。 */
export function tilt(a, b) { return Math.atan2(Math.abs(b[0] - a[0]), -(b[1] - a[1])) * DEG; }
/** 帶正負號的傾斜：往 dirSign（+1＝畫面右、−1＝畫面左）那一側倒為正。 */
export function tiltSigned(a, b, dirSign) { return Math.atan2((b[0] - a[0]) * (dirSign >= 0 ? 1 : -1), -(b[1] - a[1])) * DEG; }
/** 線段和水平線的夾角（−90–90°，往上為正）。dirSign：線段指向畫面哪一側算「前」（只影響 0° 的定義，不影響大小）。 */
export function elevation(a, b) { return Math.atan2(-(b[1] - a[1]), Math.abs(b[0] - a[0])) * DEG; }

export const P = (S, i) => S.img[Math.max(0, Math.min(S.n - 1, i))];
export const shMid2 = (p) => mid2(p[J.lSh], p[J.rSh]);
export const hipMid2 = (p) => mid2(p[J.lHip], p[J.rHip]);
/** 頭的位置：兩耳中點；耳朵看不到時用鼻子。 */
export function head2(p) { return p[J.lEar][3] >= 0.5 && p[J.rEar][3] >= 0.5 ? mid2(p[J.lEar], p[J.rEar]) : [p[J.nose][0], p[J.nose][1]]; }

/** 一個值陣列的第 q 分位（0–1）。 */
export function quantile(arr, q) {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const k = clamp(q, 0, 1) * (a.length - 1), lo = Math.floor(k), hi = Math.ceil(k);
  return a[lo] + (a[hi] - a[lo]) * (k - lo);
}

/** 肢段在畫面上的長度序列。seg：[關節 a, 關節 b]（也可以是函式 p → [點 a, 點 b]）。 */
export function segLen(S, seg, i) {
  const p = P(S, i);
  if (typeof seg === 'function') { const [a, b] = seg(p); return dist2(a, b); }
  return dist2(p[seg[0]], p[seg[1]]);
}
/** 這個肢段在整段序列的第 90 百分位長度（只用偵測到的格；可以給 ref 的範圍）。 */
export function segRef(S, seg, lo = 0, hi = S.n - 1) {
  const out = [];
  for (let i = lo; i <= hi; i++) if (!S.gap[i]) out.push(segLen(S, seg, i));
  if (!out.length) for (let i = lo; i <= hi; i++) out.push(segLen(S, seg, i));
  return quantile(out, 0.9);
}
/** 縮短比 fs（規格 5.2）：第 i 格的畫面長度 ÷ 第 90 百分位長度。 */
export function foreshort(S, seg, i, ref) { const r = ref ?? segRef(S, seg); return r > 1e-6 ? segLen(S, seg, i) / r : NaN; }
/** 縮短比對應的信心上限：≥ 0.85 可得高；0.70–0.85 最多中；< 0.70 否決。 */
export const FS_HIGH = 0.85, FS_MIN = 0.70;
export const fsGrade = (fs) => (!(fs >= FS_MIN) ? 'low' : fs >= FS_HIGH ? 'high' : 'mid');

/**
 * 身高像素 U（規格 4.5）：兩種算法都算。
 *   A：站直的那幾格 bodyHeightPx（腳踝到鼻子）÷ 0.89 的中位數；standFrames 沒給就用整段的第 90 百分位
 *   B：小腿＋大腿＋軀幹（髖中點到肩中點）＋頭頸（肩中點到鼻子 × 1.55），各取整段的第 90 百分位
 * prefer：'A'（站直的準備姿勢）或 'B'（蹲低的準備姿勢：打擊、高爾夫）。
 * 回傳 { U, A, B, diff（相對差）, scale（差超過 12%） }
 */
export function bodyScale(S, { prefer = 'A', standFrames = null } = {}) {
  const hA = [];
  const idx = standFrames && standFrames.length ? standFrames : Array.from({ length: S.n }, (_, i) => i);
  for (const i of idx) { const p = P(S, i); if (S.gap[i]) continue; hA.push(Math.max(p[J.lAnk][1], p[J.rAnk][1]) - p[J.nose][1]); }
  const A = (standFrames && standFrames.length ? median(hA) : quantile(hA, 0.9)) / 0.89;
  const sideMax = (a1, b1, a2, b2) => Math.max(segRef(S, [a1, b1]), segRef(S, [a2, b2]));
  const shank = sideMax(J.lKnee, J.lAnk, J.rKnee, J.rAnk);
  const thigh = sideMax(J.lHip, J.lKnee, J.rHip, J.rKnee);
  const trunk = segRef(S, (p) => [shMid2(p), hipMid2(p)]);
  const neck = segRef(S, (p) => [shMid2(p), p[J.nose]]);
  const B = shank + thigh + trunk + neck * 1.55;
  const U = prefer === 'B' ? B : A;
  const diff = Number.isFinite(A) && Number.isFinite(B) && B > 0 ? Math.abs(A - B) / Math.max(A, B) : NaN;
  return { U: Number.isFinite(U) && U > 0 ? U : (Number.isFinite(A) ? A : B), A, B, diff, scale: diff > 0.12 };
}
/** 軀幹的畫面長度 T2（肩中點到髖中點）的第 90 百分位。 */
export const trunkRef = (S) => segRef(S, (p) => [shMid2(p), hipMid2(p)]);

// ---- 投影轉角（規格 5.3）----
export const TURN_SMALL = 25;          // 小於這個角度不給數字
export const TURN_MIN_DX = 40;         // |dx0| 小於這個像素數否決（small）
const lineDx = (p, lj, rj) => p[rj][0] - p[lj][0];
const t2y = (p) => Math.abs(shMid2(p)[1] - hipMid2(p)[1]);
/**
 * 準備姿勢的參考值：dx0（右減左的 x，像素）與 T2y0（軀幹長的 y 分量），取 frames 的中位數。
 * line：'sh'（肩線）或 'hip'（髖線）。
 */
export function turnRef(S, line, frames) {
  const [lj, rj] = line === 'hip' ? [J.lHip, J.rHip] : [J.lSh, J.rSh];
  const dx = [], ty = [], hd = [];
  for (const i of frames) { const p = P(S, i); dx.push(lineDx(p, lj, rj)); ty.push(t2y(p)); hd.push(heading3(S, line, i)); }
  return { line, lj, rj, dx0: median(dx), ty0: median(ty), h0: circMean(hd) };
}
function circMean(degs) { let x = 0, y = 0; for (const d of degs) { if (!Number.isFinite(d)) continue; x += Math.cos(d / DEG); y += Math.sin(d / DEG); } return Math.atan2(y, x) * DEG; }
/** 3D 方位（度）：肩線或髖線（右減左）的水平方位。 */
export function heading3(S, line, i) {
  const w = S.world[Math.max(0, Math.min(S.n - 1, i))];
  const [lj, rj] = line === 'hip' ? [J.lHip, J.rHip] : [J.lSh, J.rSh];
  return heading(horiz(sub(w[rj], w[lj])));
}
/** 第 i 格的投影轉角（度）：acos(r)，r＝(dx ÷ T2y) ÷ (dx0 ÷ T2y0)。回傳 { deg, r, turn3D, small（< 25°） }。 */
export function turnP(S, ref, i) {
  const p = P(S, i);
  const ty = t2y(p);
  const r0 = ref.ty0 > 1e-6 && ty > 1e-6 ? (lineDx(p, ref.lj, ref.rj) / ty) / (ref.dx0 / ref.ty0) : lineDx(p, ref.lj, ref.rj) / ref.dx0;
  const r = clamp(r0, -1, 1);
  const deg = Math.acos(r) * DEG;
  const turn3D = Math.abs(wrapDeg(heading3(S, ref.line, i) - ref.h0));
  return { deg, r: r0, turn3D, small: deg < TURN_SMALL };
}
/** 投影轉角的信心（規格 5.3）：|dx0| 太小否決；和 3D 差 > 30° 否決；≤ 15° 才可能高；側傾 > 15° 最多中。 */
export function turnGrade(ref, t, sideTiltDeg = 0) {
  const reasons = [], caps = [];
  if (!(Math.abs(ref.dx0) >= TURN_MIN_DX)) reasons.push('small');
  const d = Math.abs(t.deg - t.turn3D);
  if (d > 30) reasons.push('plane');
  else if (d > 15) caps.push('plane3d');
  if (Math.abs(sideTiltDeg) > 15) caps.push('sideTilt');
  return { reasons, caps, diff3D: d };
}

/** 視角檢查（規格 6.4）：w＝|dx0(肩)| ÷ U。回傳 'front'（≥ 0.16）、'side'（≤ 0.11）或 'oblique'。 */
export const VIEW_W = { front: 0.16, side: 0.11, frontHigh: 0.21, sideHigh: 0.07 };
export function viewOf(w) { return w >= VIEW_W.front ? 'front' : w <= VIEW_W.side ? 'side' : 'oblique'; }
/**
 * 視角是不是「夠正」（M0 用合成人形掃過：肩寬約身高的 0.23；鏡頭方位偏 25° 時 w ≈ 0.21、偏 30° 時 ≈ 0.20、偏 15° 的側面 w ≈ 0.06）。
 * 回傳 true＝偏了一些（需要這個視角的指標信心最多「中」）。
 */
export function viewNear(w, declared) {
  if (!Number.isFinite(w)) return false;
  if (declared === 'front') return w < VIEW_W.frontHigh;
  if (declared === 'side') return w > VIEW_W.sideHigh;
  return false;
}
