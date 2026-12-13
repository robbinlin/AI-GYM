// 每一拍的指標。座標：y 朝上（series.js 已轉好）。
import { J, sides } from './series.js';
import { sub, mid, horiz, norm, dot, angleBetween, jointAngle, wrapDeg, UP } from './vec.js';
import { shoulderHeading, hipHeading } from './strokes.js';

export const shMid = (p) => mid(p[J.lSh], p[J.rSh]);
export const hipMid = (p) => mid(p[J.lHip], p[J.rHip]);
/** 身體面向的方向：鼻子減肩中點的水平分量。 */
export function forward(p) {
  const f = norm(horiz(sub(p[J.nose], shMid(p))));
  if (f[0] === 0 && f[2] === 0) { const lat = norm(horiz(sub(p[J.rSh], p[J.lSh]))); return [lat[2], 0, -lat[0]]; }
  return f;
}
export const trunkLean = (p) => angleBetween(sub(shMid(p), hipMid(p)), UP);
export const kneeAngles = (p) => [jointAngle(p[J.lHip], p[J.lKnee], p[J.lAnk]), jointAngle(p[J.rHip], p[J.rKnee], p[J.rAnk])];

// 指標定義：key、名稱、單位、目標文字、哪些拍型適用、怎樣算超標
export const METRICS = [
  { key: 'turn', name: '引拍轉肩', unit: '°', target: '≥ 60°', types: ['forehand', 'backhand2'], bad: v => v < 35, goal: 60, dir: 'min', limit: 35 },
  { key: 'knee', name: '引拍時膝蓋', unit: '°', target: '115–130°', types: ['forehand', 'backhand1', 'backhand2', 'serve'], bad: v => v > 135, goal: 125, dir: 'max', limit: 135 },
  { key: 'lean', name: '上身前傾', unit: '°', target: '≤ 10°', types: ['forehand', 'backhand1', 'backhand2'], bad: v => v > 15, goal: 10, dir: 'max', limit: 15 },
  { key: 'finish', name: '收拍高度', unit: 'cm', target: '高過肩膀', types: ['forehand', 'backhand1', 'backhand2'], bad: v => v < 0, goal: 10, dir: 'min', limit: 0 },
  { key: 'offImpact', name: '非持拍手（擊球時）', unit: 'cm', target: '收在胸前', types: ['forehand'], bad: v => v < -10, goal: 0, dir: 'min', limit: -10 },
  { key: 'offPrep', name: '非持拍手（引拍時）', unit: 'cm', target: '肩下 10 cm 內', types: ['forehand'], bad: v => v > 20, goal: 10, dir: 'max', limit: 20 },
  { key: 'xfactor', name: '肩髖扭轉', unit: '°', target: '約 30°（參考）', types: ['forehand', 'backhand2'], bad: () => false, goal: 30, dir: 'min', limit: 15, refOnly: true },
  { key: 'elbow', name: '擊球手肘', unit: '°', target: '120–150°（描述）', types: ['forehand', 'backhand1', 'serve'], bad: () => false, goal: 135, dir: 'none', refOnly: true },
];
export const METRIC = Object.fromEntries(METRICS.map(m => [m.key, m]));
export const applies = (key, type) => METRIC[key].types.includes(type);

/**
 * 算一拍的指標。frames：可用 f(i) 取得第 i 格的關節（i 可以超出範圍，自行夾住）。
 * 回傳 { turn, knee, lean, finish, offImpact, offPrep, xfactor, elbow, turnSign }；不適用的是 null。
 */
export function strokeMetrics(at, c, hand, type) {
  const { hit, off } = sides(hand);
  const pc = at(c);
  const out = { turn: null, knee: null, lean: null, finish: null, offImpact: null, offPrep: null, xfactor: null, elbow: null, turnSign: 0, kneeFrame: c };
  // 上身前傾（擊球格）
  out.lean = trunkLean(pc);
  // 引拍時膝蓋：c−25 到 c 的最小值
  let kmin = Infinity;
  for (let i = c - 25; i <= c; i++) { const [l, r] = kneeAngles(at(i)); const k = Math.min(l, r); if (k < kmin) { kmin = k; out.kneeFrame = i; } }
  out.knee = kmin;
  // 引拍轉肩：c−25 到 c−3，肩線方位和擊球格的最大差
  const hc = shoulderHeading(pc);
  let tmax = 0, tsign = 0, xmax = 0;
  for (let i = c - 25; i <= c - 3; i++) {
    const p = at(i);
    const d = wrapDeg(shoulderHeading(p) - hc);
    if (Math.abs(d) > tmax) { tmax = Math.abs(d); tsign = Math.sign(d); }
    const x = Math.abs(wrapDeg(shoulderHeading(p) - hipHeading(p)));
    if (x > xmax) xmax = x;
  }
  out.turn = tmax; out.turnSign = tsign; out.xfactor = xmax;
  // 非持拍手（擊球時）：手腕相對肩中點、沿身體前方的距離
  out.offImpact = dot(sub(pc[off.wr], shMid(pc)), forward(pc)) * 100;
  // 非持拍手（引拍時）：c−25 到 c−5，手腕比同側肩膀低多少（取抬得最高的那一刻）
  let drop = Infinity;
  for (let i = c - 25; i <= c - 5; i++) { const p = at(i); drop = Math.min(drop, (p[off.sh][1] - p[off.wr][1]) * 100); }
  out.offPrep = drop;
  // 收拍高度：c+2 到 c+20，持拍手腕比肩中點高多少
  let fin = -Infinity;
  for (let i = c + 2; i <= c + 20; i++) { const p = at(i); fin = Math.max(fin, (p[hit.wr][1] - shMid(p)[1]) * 100); }
  out.finish = fin;
  out.elbow = jointAngle(pc[hit.sh], pc[hit.el], pc[hit.wr]);
  for (const m of METRICS) if (!m.types.includes(type)) out[m.key] = null;
  return out;
}

/** 這一拍有哪些指標超標。 */
export function flagsOf(metrics) {
  const out = [];
  for (const m of METRICS) { const v = metrics[m.key]; if (v != null && Number.isFinite(v) && m.bad(v)) out.push(m.key); }
  return out;
}
