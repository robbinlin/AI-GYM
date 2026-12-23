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
// dir：'min'＝越大越好（低於 limit 超標）、'max'＝越小越好（高於 limit 超標）、'range'＝落在 lo–hi 之間（goalLo–goalHi 是建議範圍）、'none'＝只描述
// digits：顯示幾位小數；unit：'°'、'cm' 或其他文字單位（例如「倍軀幹長」）
export const METRICS = [
  { key: 'turn', name: '引拍轉肩', unit: '°', target: '≥ 60°', types: ['forehand', 'backhand2'], bad: v => v < 35, goal: 60, dir: 'min', limit: 35 },
  { key: 'knee', name: '引拍時膝蓋', unit: '°', target: '115–130°', types: ['forehand', 'backhand1', 'backhand2', 'serve'], bad: v => v > 135, goal: 125, dir: 'max', limit: 135 },
  { key: 'lean', name: '上身前傾', unit: '°', target: '≤ 10°', types: ['forehand', 'backhand1', 'backhand2'], bad: v => v > 15, goal: 10, dir: 'max', limit: 15 },
  { key: 'finish', name: '收拍高度', unit: 'cm', target: '高過肩膀', types: ['forehand', 'backhand1', 'backhand2'], bad: v => v < 0, goal: 10, dir: 'min', limit: 0 },
  { key: 'offImpact', name: '非持拍手（擊球時）', unit: 'cm', target: '收在胸前', types: ['forehand'], bad: v => v < -10, goal: 0, dir: 'min', limit: -10 },
  { key: 'offPrep', name: '非持拍手（引拍時）', unit: 'cm', target: '肩下 10 cm 內', types: ['forehand'], bad: v => v > 20, goal: 10, dir: 'max', limit: 20 },
  { key: 'xfactor', name: '肩髖扭轉', unit: '°', target: '約 30°（參考）', types: ['forehand', 'backhand2'], bad: () => false, goal: 30, dir: 'min', limit: 15, refOnly: true },
  { key: 'elbow', name: '擊球手肘', unit: '°', target: '120–150°（描述）', types: ['forehand', 'backhand1', 'serve'], bad: () => false, goal: 135, dir: 'none', refOnly: true },
  // 揮拍空間（規格第 7 節）：由 spacing.js 計算，不在 strokeMetrics 裡。門檻是幾何推導的暫定值；lo／hi＝建議範圍加上 ±0.08 的緩衝帶。
  // 單手反拍只顯示數字、永不超標（noFlag）。是否顯示分類由 SPACING_MODE 決定。
  { key: 'space', name: '揮拍空間（手腕離身體）', short: '揮拍空間', unit: '倍軀幹長', digits: 2, target: '0.65–1.25（暫定）', types: ['forehand', 'backhand1'], noFlag: ['backhand1'], bad: v => v < 0.57 || v > 1.33, dir: 'range', lo: 0.57, hi: 1.33, goalLo: 0.65, goalHi: 1.25, spacing: true },
];
export const METRIC = Object.fromEntries(METRICS.map(m => [m.key, m]));
export const applies = (key, type) => METRIC[key].types.includes(type);

/** 數值的顯示文字（含單位）。不適用或不是有限值時回傳「—」。 */
export function fmtValue(key, v) {
  const m = METRIC[key];
  if (v == null || !Number.isFinite(v) || !m) return '—';
  const d = m.digits ?? 0;
  const num = (d ? v.toFixed(d) : `${Math.round(v)}`).replace('-', '−');
  return m.unit === '°' ? `${num}°` : `${num} ${m.unit}`;
}
/** 只有數字（表格、橫條圖用）。 */
export function fmtNum(key, v) {
  const m = METRIC[key];
  if (v == null || !Number.isFinite(v)) return '—';
  const d = m?.digits ?? 0;
  return (d ? v.toFixed(d) : `${Math.round(v)}`).replace('-', '−');
}
/** 表頭用的單位文字。 */
export const unitLabel = (key) => { const u = METRIC[key].unit; return u === '°' ? '°' : u; };
/** 超出門檻多少（沒超標時是到門檻的距離，用在「最亂的一拍」的排序）。範圍型指標取離較近那一端的距離。 */
export function excess(key, v) {
  const m = METRIC[key];
  if (m.dir === 'range') return v < m.lo ? m.lo - v : v > m.hi ? v - m.hi : Math.min(v - m.lo, m.hi - v);
  return Math.abs(v - m.limit);
}
/**
 * 兩種界線（介面上一律這樣分）：
 * - 目標：想達到的地方（取自目標文字），用來算「離目標的差距」與「未達標」；
 * - 問題門檻：超過才算「問題」、結果頁才會出問題卡的界線，比目標寬（METRIC.limit；範圍型是建議範圍加上緩衝帶）。
 * 轉肩 ≥ 60°、膝蓋 ≤ 130°（115–130° 的上緣）、前傾 ≤ 10°、收拍高過肩膀（≥ 0 cm）、非持拍手收在胸前（≥ 0 cm）、引拍時肩下 10 cm 內（≤ 10 cm）。
 */
export const GOAL = { turn: 60, knee: 130, lean: 10, finish: 0, offImpact: 0, offPrep: 10, xfactor: 30 };
export const GOAL_VS_ISSUE = '「目標」是想達到的值；「問題門檻」比目標寬，超過才算問題（結果頁的問題卡用這條線）。';
/** 離目標的差距（規格 8.3.1）。0＝達標。範圍型：離建議範圍最近那一端的距離。 */
export function gapOf(key, v) {
  const m = METRIC[key];
  if (v == null || !Number.isFinite(v) || !m) return null;
  if (m.dir === 'range') return Math.max(0, m.goalLo - v, v - m.goalHi);
  const goal = GOAL[key] ?? m.goal;
  if (m.dir === 'min') return Math.max(0, goal - v);
  if (m.dir === 'max') return Math.max(0, v - goal);
  return 0;
}
/** 範圍型指標落在建議範圍的哪一邊：-1 下方、0 範圍內、1 上方。其他指標回傳 0。 */
export const bandSide = (key, v) => { const m = METRIC[key]; if (!m || m.dir !== 'range' || v == null) return 0; return v < m.goalLo ? -1 : v > m.goalHi ? 1 : 0; };
/** 目標的文字：例如「≥ 60°」。 */
export function goalText(key) {
  const m = METRIC[key];
  if (m.dir === 'range') return `${m.goalLo}–${m.goalHi}（暫定）`;
  if (m.dir === 'none') return m.target;
  const g = GOAL[key] ?? m.goal;
  return `${m.dir === 'min' ? '≥' : '≤'} ${fmtValue(key, g)}`;
}
/** 問題門檻的文字：例如「< 35°」。只描述、不判斷的指標回傳 null。 */
export function issueText(key) {
  const m = METRIC[key];
  if (!m || m.refOnly || m.dir === 'none') return null;
  if (m.dir === 'range') return `< ${m.lo} 或 > ${m.hi}`;
  return `${m.dir === 'min' ? '<' : '>'} ${fmtValue(key, m.limit)}`;
}
/** 圖上要畫的線：goal＝目標（實線）、issue＝問題門檻（虛線）、band＝建議範圍（淡色帶，範圍型才有）。 */
export function refLines(key) {
  const m = METRIC[key];
  if (!m) return { goal: [], issue: [], band: null };
  if (m.dir === 'range') return { goal: [], issue: m.refOnly ? [] : [m.lo, m.hi], band: [m.goalLo, m.goalHi] };
  if (m.dir === 'none') return { goal: [], issue: [], band: null };
  return { goal: [GOAL[key] ?? m.goal], issue: m.refOnly || m.limit == null ? [] : [m.limit], band: null };
}
/** 門檻線（橫條圖的虛線）：一般指標一條，範圍型兩條。 */
export const thresholds = (key) => { const m = METRIC[key]; return m.dir === 'range' ? [m.lo, m.hi] : m.limit != null ? [m.limit] : []; };

/**
 * 算一拍的指標。frames：可用 f(i) 取得第 i 格的關節（i 可以超出範圍，自行夾住）。
 * 回傳 { turn, knee, lean, finish, offImpact, offPrep, xfactor, elbow, turnSign, kneeFrame, frames }；不適用的是 null。
 * frames：每個指標的量測格（整段序列的格數，規格 8.4），停格對照用。揮拍空間不在這裡算（spacing.js）。
 */
export function strokeMetrics(at, c, hand, type) {
  const { hit, off } = sides(hand);
  const pc = at(c);
  const out = { turn: null, knee: null, lean: null, finish: null, offImpact: null, offPrep: null, xfactor: null, elbow: null, turnSign: 0, kneeFrame: c };
  const frames = { turn: c - 3, xfactor: c - 3, knee: c, offPrep: c - 5, finish: c + 2, lean: c, offImpact: c, elbow: c, space: c };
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
    if (Math.abs(d) > tmax) { tmax = Math.abs(d); tsign = Math.sign(d); frames.turn = i; }
    const x = Math.abs(wrapDeg(shoulderHeading(p) - hipHeading(p)));
    if (x > xmax) { xmax = x; frames.xfactor = i; }
  }
  out.turn = tmax; out.turnSign = tsign; out.xfactor = xmax;
  // 非持拍手（擊球時）：手腕相對肩中點、沿身體前方的距離
  out.offImpact = dot(sub(pc[off.wr], shMid(pc)), forward(pc)) * 100;
  // 非持拍手（引拍時）：c−25 到 c−5，手腕比同側肩膀低多少（取抬得最高的那一刻）
  let drop = Infinity;
  for (let i = c - 25; i <= c - 5; i++) { const p = at(i); const dd = (p[off.sh][1] - p[off.wr][1]) * 100; if (dd < drop) { drop = dd; frames.offPrep = i; } }
  out.offPrep = drop;
  // 收拍高度：c+2 到 c+20，持拍手腕比肩中點高多少
  let fin = -Infinity;
  for (let i = c + 2; i <= c + 20; i++) { const p = at(i); const f = (p[hit.wr][1] - shMid(p)[1]) * 100; if (f > fin) { fin = f; frames.finish = i; } }
  out.finish = fin;
  out.elbow = jointAngle(pc[hit.sh], pc[hit.el], pc[hit.wr]);
  frames.knee = out.kneeFrame;
  for (const m of METRICS) if (!m.spacing && !m.types.includes(type)) out[m.key] = null;
  out.frames = frames;
  return out;
}

/** 這一拍有哪些指標超標。揮拍空間另外判斷（要看信心、拍型與 SPACING_MODE，見 session.js）。 */
export function flagsOf(metrics) {
  const out = [];
  for (const m of METRICS) { if (m.spacing) continue; const v = metrics[m.key]; if (v != null && Number.isFinite(v) && m.bad(v)) out.push(m.key); }
  return out;
}
