// 每一拍的指標（規格 8.4 的指標表）。全部是描述性的（refOnly）：不出問題卡、不標紅、沒有「目標」。
// 量法沿用網球 metrics.js 的 trunkLean、kneeAngles、jointAngle、轉肩、肩髖扭轉，時間窗用秒數換算成格數；
// 目標與門檻不沿用。座標：y 朝上（series.js 已轉好）。可見度不夠的指標不回報（null）。
import { J, sides } from './series.js';
import { sub, mid, angleBetween, jointAngle, wrapDeg, UP } from './vec.js';
import { shoulderHeading, hipHeading } from './strokes.js';
import { swingShape } from './classify.js';

export const shMid = (p) => mid(p[J.lSh], p[J.rSh]);
export const hipMid = (p) => mid(p[J.lHip], p[J.rHip]);
export const trunkLean = (p) => angleBetween(sub(shMid(p), hipMid(p)), UP);
export const kneeAngles = (p) => [jointAngle(p[J.lHip], p[J.lKnee], p[J.lAnk]), jointAngle(p[J.rHip], p[J.rKnee], p[J.rAnk])];

/** 指標表：key、名稱、單位、小數位數、適用的拍型（null＝全部）。 */
export const METRICS_TT = [
  { key: 'wristPeak', name: '手腕峰值速度', unit: 'm/s', digits: 1 },
  { key: 'swingAngle', name: '揮拍軌跡仰角', unit: '°', digits: 0, unstable: true },   // 公開影片重跑兩次，同一拍最多差 10°（TEST_REPORT 4.3）
  { key: 'dropDepth', name: '引拍下沉', unit: '倍軀幹長', digits: 2 },
  { key: 'knee', name: '引拍時膝蓋角度', unit: '°', digits: 0 },
  { key: 'lean', name: '擊球時上身前傾', unit: '°', digits: 0 },
  { key: 'turn', name: '引拍轉肩', unit: '°', digits: 0, hands: ['FH'] },
  { key: 'xfactor', name: '肩髖扭轉', unit: '°', digits: 0, hands: ['FH'] },
  { key: 'elbow', name: '擊球時手肘角度', unit: '°', digits: 0, unstable: true },        // 重跑最多差 6°
  { key: 'finish', name: '收拍高度（相對肩中點）', unit: 'cm', digits: 0 },
  { key: 'interval', name: '和上一拍的間隔', unit: '秒', digits: 2 },
];
export const METRIC_TT = Object.fromEntries(METRICS_TT.map(m => [m.key, m]));
export const appliesTo = (key, hand) => !METRIC_TT[key].hands || METRIC_TT[key].hands.includes(hand);
export function fmtMetric(key, v) {
  const m = METRIC_TT[key];
  if (v == null || !Number.isFinite(v) || !m) return '—';
  const s = v.toFixed(m.digits).replace('-', '−');
  return m.unit === '°' ? `${s}°` : `${s} ${m.unit}`;
}

/** 可見度門檻（規格 8.4：膝蓋指標要髖、膝、踝 ≥ 0.5）。 */
export const VIS_MIN = 0.5;
const visOk = (S, i, joints) => {
  const p = S.img[Math.max(0, Math.min(S.n - 1, i))];
  return joints.every(j => (p?.[j]?.[3] ?? 0) >= VIS_MIN);
};

/**
 * 一拍的指標。c：擊球格；hand：持拍手 'R'／'L'；strokeHand：'FH'／'BH'；prevT：上一拍的時間（秒）或 null。
 * 回傳 { wristPeak, swingAngle, dropDepth, knee, lean, turn, xfactor, elbow, finish, interval }（不適用或看不到的是 null）。
 */
export function strokeMetrics(S, c, hand, strokeHand, peak, prevT = null) {
  const { hit, off } = sides(hand);
  const f = S.fps;
  const at = (i) => S.world[Math.max(0, Math.min(S.n - 1, i))];
  const arm = [hit.sh, hit.el, hit.wr];
  const armVis = visOk(S, c, arm);
  const hipVis = visOk(S, c, [J.lHip, J.rHip]);
  const out = { wristPeak: null, swingAngle: null, dropDepth: null, knee: null, lean: null, turn: null, xfactor: null, elbow: null, finish: null, interval: null };
  if (armVis) out.wristPeak = peak;
  if (armVis && hipVis) { const sh = swingShape(S, c, hand); out.swingAngle = sh.swingAngle; out.dropDepth = sh.dropDepth; }
  // 膝蓋：擊球前 0.5 秒內兩膝角度較小者的最小值；髖、膝、踝可見度都要 ≥ 0.5
  {
    let best = Infinity, okAll = true;
    for (let i = c - Math.round(0.5 * f); i <= c; i++) {
      if (!visOk(S, i, [J.lHip, J.rHip, J.lKnee, J.rKnee, J.lAnk, J.rAnk])) { okAll = false; break; }
      const k = kneeAngles(at(i)); best = Math.min(best, k[0], k[1]);
    }
    if (okAll && Number.isFinite(best)) out.knee = best;
  }
  if (visOk(S, c, [J.lSh, J.rSh]) && hipVis) out.lean = trunkLean(at(c));
  if (strokeHand === 'FH' && visOk(S, c, [J.lSh, J.rSh])) {
    // 引拍轉肩：擊球前 0.5–0.05 秒的肩線方位與擊球時的最大差
    const h0 = shoulderHeading(at(c));
    let mx = 0;
    for (let i = c - Math.round(0.5 * f); i <= c - Math.round(0.05 * f); i++) mx = Math.max(mx, Math.abs(wrapDeg(shoulderHeading(at(i)) - h0)));
    out.turn = mx;
    if (hipVis) {
      let xf = 0;
      for (let i = c - Math.round(0.5 * f); i <= c; i++) { const p = at(i); xf = Math.max(xf, Math.abs(wrapDeg(shoulderHeading(p) - hipHeading(p)))); }
      out.xfactor = xf;
    }
  }
  if (armVis) out.elbow = jointAngle(at(c)[hit.sh], at(c)[hit.el], at(c)[hit.wr]);
  if (armVis && visOk(S, c, [off.sh])) {
    // 收拍高度：擊球後 0.05–0.35 秒手腕最高點，相對肩中點（cm）
    let hi = -Infinity;
    for (let i = c + Math.round(0.05 * f); i <= c + Math.round(0.35 * f); i++) { const p = at(i); hi = Math.max(hi, p[hit.wr][1] - shMid(p)[1]); }
    out.finish = hi * 100;
  }
  const t = S.t0 + c / f;
  if (prevT != null) out.interval = t - prevT;
  return out;
}
