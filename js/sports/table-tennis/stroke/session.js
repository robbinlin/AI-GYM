// 單人揮拍分析的整個流程（功能 C，規格 8.4–8.5）：序列 → 找拍 → 拍型 → 指標 → 穩定度 → CSV。純函式。
// 結果物件沿用網球的形狀，另加 sport、algo、fpsSeries（重取樣後的每秒格數）。不和網球的「我的進度」混在一起。
import { buildSeries, FPS_TT } from './series.js';
import { findStrokes, wristSpeed, STROKE_TT } from './strokes.js';
import { classifyHand, swingShape, styleOf, SHOW_DRIVE_LOOP } from './classify.js';
import { strokeMetrics, METRICS_TT, appliesTo } from './metrics.js';
import { sides } from './series.js';

export const ALGO = 'tt-1';
/** 幀率規則（規格 8.2）：< 30 拒絕；< UNDER_FPS 標「低估」。UNDER_FPS 由 10.4 的驗證決定（見 TEST_REPORT）。 */
export const MIN_FPS = 30;
export const UNDER_FPS = 50;
export const STAB_MIN = 8;      // 同一拍型 ≥ 8 拍才給穩定度
export const THIRD_MIN = 5;     // 前／後三分之一各要 ≥ 5 拍

/**
 * raw：runPosePass 的結果（frames、fps、fpsNative、fpsMeasured、slow）。opts：{ hand:'R'|'L'|null, fpsSource（實際拍攝幀率）}。
 * 回傳 { ok, reason, message, result }。
 */
export function analyzeSession(raw, opts = {}) {
  const fpsSource = opts.fpsSource ?? raw.fpsSource ?? (raw.fpsNative && raw.slow ? raw.fpsNative * raw.slow : raw.fps);
  if (Number.isFinite(fpsSource) && fpsSource < MIN_FPS) return { ok: false, reason: 'lowFps', message: `這支影片每秒只有 ${Math.round(fpsSource)} 格，低於 ${MIN_FPS} 格量不到揮拍的速度，請用每秒 60 格以上重拍。`, result: null };
  const S = buildSeries(raw, { fps: FPS_TT });
  if (S.n < Math.round(0.6 * S.fps)) return { ok: false, reason: 'noPose', message: '影片裡偵測到人的時間太短，請確認球員全身都在畫面裡。', result: null };
  const fs = findStrokes(S, { hand: opts.hand || undefined });
  const result = {
    sport: 'table-tennis', algo: ALGO, fpsSeries: S.fps, fpsSource: Number.isFinite(fpsSource) ? +fpsSource.toFixed(2) : null,
    underestimate: Number.isFinite(fpsSource) && fpsSource < UNDER_FPS,
    hand: fs.hand, handAuto: fs.handAuto, handGuess: fs.handGuess,
    detected: S.detected, total: S.total, filled: S.filled,
    strokes: fs.strokes.map(s => ({ c: s.c, t: +s.t.toFixed(3), peak: s.peak, removed: false, added: false, handOverride: null })),
  };
  recompute(result, S);
  return { ok: true, reason: null, message: null, result, S, speed: fs.hand === 'L' ? fs.speedL : fs.speedR };
}

/** 依目前的拍（含移除、補拍、改拍型）重算拍型、指標、穩定度。就地修改 result，回傳 result。 */
export function recompute(result, S) {
  const live = result.strokes.filter(s => !s.removed).sort((a, b) => a.c - b.c);
  let prevT = null, no = 0;
  for (const s of result.strokes) { s.no = null; }
  for (const s of live) {
    const auto = classifyHand(S, s.c, result.hand);
    s.handAuto = auto.hand; s.side = +auto.side.toFixed(4); s.rot = +auto.rot.toFixed(2);
    s.strokeHand = s.handOverride || auto.hand;
    s.typeSource = s.handOverride ? 'manual' : 'auto';
    const shape = swingShape(S, s.c, result.hand);
    s.style = styleOf(shape);
    s.metrics = strokeMetrics(S, s.c, result.hand, s.strokeHand, s.peak, prevT);
    s.no = ++no;
    prevT = s.t;
  }
  result.stability = stability(live);
  result.count = live.length;
  return result;
}

/** 在 t 秒附近（±0.15 秒）補一拍：取持拍手腕速度最大的那一格。回傳新的 stroke 或 null（已經有一拍在 0.2 秒內）。 */
export function addStrokeAt(result, S, t) {
  const v = wristSpeed(S, sides(result.hand).hit.wr);
  const c0 = Math.round((t - S.t0) * S.fps), w = Math.round(0.15 * S.fps);
  let best = -1, bc = null;
  for (let i = Math.max(0, c0 - w); i <= Math.min(S.n - 1, c0 + w); i++) if (v[i] > best) { best = v[i]; bc = i; }
  if (bc == null) return null;
  const tt = S.t0 + bc / S.fps;
  if (result.strokes.some(s => !s.removed && Math.abs(s.t - tt) < 0.2)) return null;
  const s = { c: bc, t: +tt.toFixed(3), peak: best, removed: false, added: true, handOverride: null };
  result.strokes.push(s);
  result.strokes.sort((a, b) => a.c - b.c);
  recompute(result, S);
  return s;
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, a.length - 1)); };
/**
 * 穩定度：≥ 8 拍時，每個指標的平均、標準差、變異係數；interval 的變異係數＝節奏穩定度；
 * 前三分之一與後三分之一的平均差（看疲勞），兩段各不足 5 拍就不給。
 * 分組（第 1 輪審查第 5、6 項：正反手的自動判斷沒有驗證過，統計不按「自動猜」分組）：
 *   ALL＝全部拍（不分正反手）；FH／BH＝使用者確認過拍型（handOverride）的拍。回傳 { ALL, FH, BH }。
 */
export function stability(live) {
  const out = {};
  const groups = { ALL: live, FH: live.filter(s => s.handOverride === 'FH'), BH: live.filter(s => s.handOverride === 'BH') };
  for (const [g, ss] of Object.entries(groups)) {
    if (ss.length < STAB_MIN) { out[g] = { n: ss.length, enough: false, metrics: {} }; continue; }
    const metrics = {};
    for (const m of METRICS_TT) {
      const vals = ss.map(s => (g === 'ALL' || appliesTo(m.key, g) ? s.metrics?.[m.key] : null)).filter(Number.isFinite);
      if (vals.length < STAB_MIN) { metrics[m.key] = { n: vals.length, mean: null, sd: null, cv: null, drift: null }; continue; }
      const mu = mean(vals), sdv = sd(vals);
      const k = Math.floor(vals.length / 3);
      const drift = k >= THIRD_MIN ? mean(vals.slice(-k)) - mean(vals.slice(0, k)) : null;
      metrics[m.key] = { n: vals.length, mean: mu, sd: sdv, cv: Math.abs(mu) > 1e-9 ? sdv / Math.abs(mu) : null, drift };
    }
    out[g] = { n: ss.length, enough: true, metrics, rhythmCv: metrics.interval?.cv ?? null };
  }
  return out;
}

/** CSV 的一格（公式開頭字元加單引號；數字不加）。 */
/** 公式開頭字元（=、+、-、@、Tab、CR，前面有空白或換行也算）加單引號；純數字（含負數、指數）不加。 */
export const csvSafe = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s.trimStart()) && !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s) ? `'${s}` : s; };
const num = (v, d) => (v == null || !Number.isFinite(v) ? '' : v.toFixed(d));
export const CSV_COL = { wristPeak: 'Wrist_Peak_mps', swingAngle: 'Swing_Angle_deg', dropDepth: 'Drop_Depth', knee: 'Knee_deg', lean: 'Lean_deg', turn: 'Turn_deg', xfactor: 'XFactor_deg', elbow: 'Elbow_deg', finish: 'Finish_cm', interval: 'Interval_s' };
export const STROKE_CSV_FIELDS = ['Stroke_No', 'Time_Sec', 'Hand', 'Stroke_Type', 'Type_Source', 'Wrist_Peak_mps', 'Swing_Angle_deg', 'Drop_Depth', 'Knee_deg', 'Lean_deg', 'Turn_deg', 'XFactor_deg', 'Elbow_deg', 'Finish_cm', 'Interval_s'];
/** 揮拍分析的 CSV（8.5）：檔頭一列註解寫幀率、模型、algo。 */
export function sessionCsv(result, { model = '', fileName = '' } = {}) {
  const unstable = METRICS_TT.filter(m => m.unstable).map(m => CSV_COL[m.key]).join('、');
  const head = `# 桌球揮拍分析 algo=${ALGO} 拍攝幀率=${result.fpsSource ?? '?'} 分析幀率=${result.fpsSeries} 姿勢模型=${model}${fileName ? ` 影片=${fileName}` : ''}${result.underestimate ? ' 手腕速度低估' : ''}；Type_Source=自動 的 Stroke_Type 是自動猜的（沒有驗證過）；不穩定（重跑一次差到 6–10°）：${unstable}；數值來自單一鏡頭的姿勢估計，沒有和動作捕捉比對；手腕不是球拍；參考範圍未經校正`;
  const rows = result.strokes.filter(s => !s.removed).map(s => [
    s.no, num(s.t, 2), result.hand, (SHOW_DRIVE_LOOP && s.style !== 'none' ? `${s.strokeHand}-${s.style}` : s.strokeHand), s.typeSource === 'manual' ? '手動' : '自動',
    num(s.metrics.wristPeak, 2), num(s.metrics.swingAngle, 1), num(s.metrics.dropDepth, 3), num(s.metrics.knee, 1), num(s.metrics.lean, 1),
    num(s.metrics.turn, 1), num(s.metrics.xfactor, 1), num(s.metrics.elbow, 1), num(s.metrics.finish, 1), num(s.metrics.interval, 3),
  ]);
  const q = (x) => { const s = csvSafe(x); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\uFEFF' + [[head], STROKE_CSV_FIELDS, ...rows].map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
}
export { STROKE_TT, FPS_TT };
