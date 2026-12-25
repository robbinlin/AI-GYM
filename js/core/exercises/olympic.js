// 抓舉與挺舉共用：找試舉、事件、分期、指標、判讀、信心（docs/lifts/SPEC.md 5.3、5.4、第 6 節）。純函式。
// 事件只由槓鈴（與膝角）決定；膝蓋看不清楚時不硬切第一拉／過渡，改成一段「提拉」，不用槓鈴高度去猜膝蓋的時刻。
// 門檻全部暫定；判讀預設只列為「觀察」。
import { median, savgol, sgWindowFor, movingAverage, linearFit } from '../signal.js';
import { wristCenter } from '../pose-metrics.js';
import { fin, idxAt, interpAt, windowStat, visibleShare, fastPoseSeries } from './common.js';

export const OLY_THRESHOLDS = {
  riseFrac: 0.55,        // 試舉：槓鈴上升超過 0.55 × 身高（沒有姿勢時用 0.9 m）
  riseNoPoseM: 0.9,
  groundBandM: 0.10,     // 兩次試舉之間槓鈴要回到基準 ±10 cm
  liftoffM: 0.015, liftoffV: 0.05, liftoffWinSec: 0.1,
  kneeProm: 5,           // 膝角的局部極值突出量（°）
  kneeVis: 0.5, kneeShare: 0.7,
  catchWinSec: 1.0, catchDropV: 0.15,
  standV: 0.05, standSec: 0.3, standKnee: 160,
  dipMin: 0.08, dipMax: 0.30, dipPauseSec: 0.25, jerkPv: 1.0, jerkAboveRack: 0.25,
  trackLow: 0.90, trackDrop: 0.50, flowLow: 0.35, trackHigh: 0.95,
  fpsHigh: 50, fpsMin: 24,
  // 判讀（觀察）
  firstFwdCm: 2, catchFwdCm: 10, footFwdCm: 15, loopCm: 20, dropSnatchCm: 25, dropCleanCm: 30,
  earlyArmDeg: 20, elbowVis: 0.6, shortExtHip: 165, shortExtKnee: 160, transDipPct: 25,
};

export const PHASE_NAME = { pull1: '第一拉', trans: '過渡', pull2: '第二拉', pull: '提拉', turnover: '翻腕下蹲', recover: '站起', dip: '預蹲', drive: '上挺發力', jerkCatch: '下蹲接槓', jerkRecover: '站起' };
export const PHASE_NAME_SNATCH = { ...PHASE_NAME, turnover: '翻腕下蹲' };
export const PHASE_NAME_CLEAN = { ...PHASE_NAME, turnover: '翻腕接槓' };

/** 速度由正轉負（向下穿過 0）的時刻（內插）。從 i0 起往後找，條件 ok(i) 成立才算。 */
function downCross(t, v, i0, i1, ok = () => true) {
  for (let i = Math.max(1, i0); i <= i1; i++) if (v[i - 1] > 0 && v[i] <= 0 && ok(i)) return { i, t: t[i - 1] + (t[i] - t[i - 1]) * v[i - 1] / (v[i - 1] - v[i]) };
  return null;
}
function upCross(t, v, i0, i1, ok = () => true) {
  for (let i = Math.max(1, i0); i <= i1; i++) if (v[i - 1] < 0 && v[i] >= 0 && ok(i)) return { i, t: t[i - 1] + (t[i] - t[i - 1]) * -v[i - 1] / (v[i] - v[i - 1]) };
  return null;
}

/** 峰值：在 [i0, i1] 內 v 的最大值；位置用拋物線內插到格與格之間。 */
function peakOf(t, v, i0, i1, dt) {
  let ip = i0; for (let i = i0; i <= i1; i++) if (v[i] > v[ip]) ip = i;
  let tp = t[ip];
  if (ip > 0 && ip < v.length - 1) { const a = v[ip - 1], b = v[ip], c = v[ip + 1]; const d = a - 2 * b + c; if (d < 0) tp = t[ip] + Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) * dt; }
  return { i: ip, t: tp, v: v[ip] };
}

/**
 * 「下降後停住」的時刻（接槓）。在 [i0, i1] 內：
 *   1. 用雜訊小的 vyS 找下降最快的那一格（要真的往下掉過，速度 < −minDrop），和之後 vyS 回到 0 的那一格；
 *   2. 平滑會把速度歸零的時刻往後拖（窗的一半左右）：在這兩格之間、速度還低於最快的 30% 的格，用 vy 擬合一條直線（等減速），外推到 0；
 *   3. 擬合不好或外推的位置不合理時，用 vyS 回到 0 的時刻。
 * 回傳 { i, t, vDrop } 或 null。
 */
function catchAfter(t, vy, vyS, i0, i1, minDrop) {
  let im = i0; for (let i = i0; i <= i1; i++) if (vyS[i] < vyS[im]) im = i;
  if (!(vyS[im] < -minDrop)) {
    // 幾乎沒有往下掉（借力式的接槓，槓鈴在最高點附近就停住）：最高點之後速度持續 0.1 秒在 ±0.05 m/s 內的第一刻
    const w = Math.max(2, Math.round(0.1 / Math.max(1e-6, t[1] - t[0])));
    for (let i = i0; i + w <= i1; i++) {
      let ok = true; for (let j = i; j <= i + w; j++) if (!(Math.abs(vyS[j]) < 0.05)) { ok = false; break; }
      if (ok) return { i, t: t[i], vDrop: vyS[im], noDrop: true };
    }
    return null;
  }
  let iz = -1; for (let i = im + 1; i <= i1; i++) if (vyS[i - 1] < 0 && vyS[i] >= 0) { iz = i; break; }
  if (iz < 0) return null;
  const tz = t[iz - 1] + (t[iz] - t[iz - 1]) * -vyS[iz - 1] / (vyS[iz] - vyS[iz - 1]);
  const xs = [], ys = [];
  for (let i = im; i < iz; i++) if (vy[i] <= 0.3 * vyS[im]) { xs.push(t[i]); ys.push(vy[i]); }
  let tc = tz;
  if (xs.length >= 3) {
    const f = linearFit(xs, ys);
    const t0 = f.b > 0 ? -f.a / f.b : NaN;
    if (f.r2 > 0.7 && t0 >= xs[xs.length - 1] - 1e-6 && t0 <= tz + 0.02) tc = t0;
  }
  return { i: Math.min(iz, idxAt(t, tc) + 1), t: tc, vDrop: vyS[im] };
}

/** 速度在 i 附近穿過 0：用 ±half 秒內的點擬合直線求零點；結果不合理時回 fallback。 */
function refineZero(t, v, i, half, fallback) {
  const xs = [], ys = [];
  for (let j = Math.max(0, i - 40); j <= Math.min(t.length - 1, i + 40); j++) if (Math.abs(t[j] - fallback) <= half) { xs.push(t[j]); ys.push(v[j]); }
  if (xs.length < 4) return fallback;
  const f = linearFit(xs, ys);
  if (!(Math.abs(f.b) > 1e-6)) return fallback;
  const t0 = -f.a / f.b;
  return Math.abs(t0 - fallback) <= half ? t0 : fallback;
}

/**
 * 「突然起動」的時刻（等加速度）：離開基準 0.5–4 cm 這一段，√(y − 基準) 對時間是一條直線，擬合後外推到 0。
 * 只用位置、不用速度（速度的雜訊太大）。點不夠時退回「第一次高於基準 dy 的那一格」。
 */
function goTime(t, y, v, base, from, to, dy = 0.012) {
  const xs = [], ys = [];
  let first = -1;
  for (let i = from; i <= to; i++) {
    const d = y[i] - base;
    if (first < 0 && d > dy) first = i;
    if (d > 0.005 && d < 0.04) { xs.push(t[i]); ys.push(Math.sqrt(d)); }
    if (d >= 0.04) break;
  }
  if (xs.length >= 3) {
    const f = linearFit(xs, ys);
    if (f.b > 0) { const t0 = -f.a / f.b; if (t0 <= xs[0] && t0 >= xs[0] - 0.3) return t0; }
  }
  if (first < 0) return null;
  return v[first] > 0.05 ? Math.max(t[first] - 0.3, t[first] - 2 * (y[first] - base) / v[first]) : t[first];
}

/**
 * 主函式。
 * inp = { type: 'snatch'|'cnj', k, frames, view, hasPose, heightM, plateM, barPx, pxPerM, barSamples, fps,
 *         camera: { known, moving, compensated }, ellipse }
 * 回傳 { lifts: [...], problems: [{ id, text }], notes: [...], error?: string }
 */
export function analyzeOlympic(inp) {
  const T = OLY_THRESHOLDS;
  const { type } = inp;
  const k0 = inp.k;
  // 三種速度：vy（0.12 秒窗，事件時刻用）、vyS（0.25 秒窗，判斷「靜止」用；雜訊小）、vyP（峰值用，再平均 0.04 秒，減少雜訊把最大值墊高）
  const vyS = k0.y.length >= 9 ? savgol(Array.from(k0.y), sgWindowFor(k0.fps, 0.25), 3, 1, k0.dt) : Array.from(k0.vy);
  const pw = Math.max(1, Math.round(0.04 * k0.fps) | 1);
  const vyP = pw > 1 ? movingAverage(Array.from(k0.vy), pw) : Array.from(k0.vy);
  const k = { ...k0, vyS, vyP };
  inp = { ...inp, k };
  const { t, y } = k;
  const n = t.length;
  const problems = [];
  const fps = inp.fps ?? k.fps;
  if (fps < T.fpsMin) return { lifts: [], problems, error: `這支影片實際約 ${fps.toFixed(0)} fps，抓舉、挺舉至少要 24 fps 才能分析（建議 60 fps 以上，或用慢動作模式拍）。` };
  // 地面基準：靜止、而且在最低的 10 cm 以內的格的中位數
  let yMin = Infinity; for (let i = 0; i < n; i++) if (y[i] < yMin) yMin = y[i];
  const low = []; for (let i = 0; i < n; i++) if (y[i] < yMin + T.groundBandM && Math.abs(vyS[i]) < 0.05) low.push(y[i]);
  const ground = low.length ? median(low) : yMin;
  const rise = inp.hasPose ? T.riseFrac * (inp.heightM || 1.7) : T.riseNoPoseM;
  // 試舉：離開地面帶、而且最高超過 rise 的每一段
  const runs = [];
  for (let i = 0; i < n;) {
    if (y[i] < ground + T.groundBandM) { i++; continue; }
    let j = i; let top = -Infinity;
    while (j < n && y[j] >= ground + T.groundBandM) { if (y[j] > top) top = y[j]; j++; }
    if (top - ground > rise) runs.push({ s: i, e: j - 1 });
    i = j;
  }
  const fs = inp.hasPose && inp.view ? fastPoseSeries(inp.frames, inp.view) : null;
  const lifts = [];
  let prevEnd = 0;
  for (const run of runs) {
    const L = oneLift(inp, run, prevEnd, ground, fs);
    prevEnd = run.e;
    if (L) lifts.push(L);
  }
  lifts.forEach((L, i) => { L.index = i + 1; });
  return { lifts, problems, ground, runs: runs.length };
}

function oneLift(inp, run, prevEnd, ground, fs) {
  const T = OLY_THRESHOLDS;
  const { k, type } = inp;
  const { t, y, vy, vyS, vyP } = k;
  const n = t.length;
  const fps = inp.fps ?? k.fps;
  const notes = [];
  // ---- 離地 ----
  const iA = Math.max(prevEnd, run.s - Math.round(1.5 / k.dt));
  // 這次試舉前的地面基準（之前 0.5 秒、在地面帶內的格）
  const pre = []; for (let i = Math.max(prevEnd, run.s - Math.round(1.0 / k.dt)); i < run.s; i++) if (y[i] < ground + 0.05 && Math.abs(vyS[i]) < 0.05) pre.push(y[i]);
  const base = pre.length >= 3 ? median(pre) : ground;
  const w = Math.max(1, Math.round(T.liftoffWinSec / k.dt));
  let i0 = -1;
  for (let i = iA; i <= run.e; i++) {
    if (y[i] - base <= T.liftoffM) continue;
    let ok = true; for (let j = i; j <= Math.min(n - 1, i + w); j++) if (!(vyS[j] > T.liftoffV)) { ok = false; break; }
    if (ok) { i0 = i; break; }
  }
  if (i0 < 0) return null;
  // 離地時刻：槓鈴從地上靜止直接被拉起、一開始就有加速度；平滑會讓 y 提早離開基準，
  // 所以用「第一次高於基準 2 cm 的那一格，以等加速度往回推」（和硬舉的起點修正相同）
  let j0 = i0; while (j0 > iA && y[j0] - base > 0.003) j0--;
  const tLiftoff = goTime(t, y, vy, base, j0, Math.min(n - 1, i0 + w * 3)) ?? t[j0];
  // ---- 最高點、峰值速度 ----
  const rise = inp.hasPose ? T.riseFrac * (inp.heightM || 1.7) : T.riseNoPoseM;
  const pk = downCross(t, vy, i0, run.e, (i) => y[i] - base > 0.5 * rise);
  if (!pk) return null;
  const P = peakOf(t, vyP, i0, pk.i, k.dt);
  const iPV = P.i, tPV = P.t, PV = P.v;
  const tPeak = pk.t;
  // ---- 接槓：最高點之後 1 秒內，槓鈴停止下降（y 的局部最小值）----
  const iLim = Math.min(n - 1, idxAt(t, tPeak + T.catchWinSec));
  // 要先真的往下掉過（速度 < −0.15 m/s），才把「速度由負轉正」當成接槓，避免最高點附近的雜訊
  const catchHit = catchAfter(t, vy, vyS, pk.i, iLim, T.catchDropV);
  if (!catchHit) {
    // 下降中沒停住（例如沒接到、或 1 秒內還在往下）：這次不輸出
    return { type, events: { tLiftoff, tPV, tPeak, tCatch: null, tStand: null }, phases: [], metrics: {}, conf: 'low', notes: ['no_catch'], incomplete: true, run };
  }
  const tCatch = catchHit.t, iC = catchHit.i;
  // ---- 站起：|vy| < 0.05 持續 0.3 秒，膝角 ≥ 160°（沒有姿勢時：槓鈴在之後的最高位置附近）----
  const stand = findStand(inp, fs, iC, run.e);
  const tStand = stand ? stand.t : null;
  // ---- 膝蓋事件 ----
  const kneeVisShare = inp.view ? visibleShare(inp.frames, inp.view.side, ['hip', 'kn', 'ank'], T.kneeVis, tLiftoff, tPV) : 0;
  let tKnee1 = null, tKnee2 = null;
  if (fs && kneeVisShare >= T.kneeShare) {
    const a = idxAt(fs.t, tLiftoff), b = idxAt(fs.t, tPV);
    const kn = fs.knee;
    for (let i = a + 1; i < b; i++) {
      if (!(kn[i] >= kn[i - 1] && kn[i] >= kn[i + 1])) continue;
      let lo = Infinity, il = -1; for (let j = i + 1; j <= b; j++) if (kn[j] < lo) { lo = kn[j]; il = j; }
      let lo0 = Infinity; for (let j = a; j < i; j++) if (kn[j] < lo0) lo0 = kn[j];
      if (kn[i] - lo >= T.kneeProm && kn[i] - lo0 >= T.kneeProm && il > i && il < b) {
        // 極值位置也用拋物線內插
        const sub = (j) => { const p = kn[j - 1], q = kn[j], r = kn[j + 1]; const d = p - 2 * q + r; return Math.abs(d) > 1e-9 ? fs.t[j] + 0.5 * (p - r) / d * (fs.t[j + 1] - fs.t[j]) : fs.t[j]; };
        tKnee1 = sub(i); tKnee2 = il > 0 && il < kn.length - 1 ? sub(il) : fs.t[il];
        break;
      }
    }
  }
  const kneeOK = tKnee1 != null && tKnee2 != null && tKnee2 < tPV;
  if (!kneeOK) notes.push(kneeVisShare < T.kneeShare ? 'knee_hidden' : 'knee_events_missing');
  const events = { tLiftoff, tKnee1: kneeOK ? tKnee1 : null, tKnee2: kneeOK ? tKnee2 : null, tPV, tPeak, tCatch, tStand };
  const isClean = type === 'cnj';
  const NAMES = isClean ? PHASE_NAME_CLEAN : PHASE_NAME_SNATCH;
  const phases = [];
  const ph = (id, t0, t1) => { if (fin(t0) && fin(t1) && t1 > t0) phases.push({ id, name: NAMES[id], t0, t1 }); };
  if (kneeOK) { ph('pull1', tLiftoff, tKnee1); ph('trans', tKnee1, tKnee2); ph('pull2', tKnee2, tPV); } else ph('pull', tLiftoff, tPV);
  ph('turnover', tPV, tCatch);
  if (tStand != null) ph('recover', tCatch, tStand);
  // ---- 挺舉：上挺 ----
  let jerk = null;
  if (isClean && stand) {
    jerk = findJerk(inp, fs, stand, run.e);
    if (jerk) {
      Object.assign(events, jerk.events);
      ph('dip', jerk.events.tDip0, jerk.events.tDipLow); ph('drive', jerk.events.tDipLow, jerk.events.tPV2);
      ph('jerkCatch', jerk.events.tPV2, jerk.events.tCatch2); if (jerk.events.tStand2 != null) ph('jerkRecover', jerk.events.tCatch2, jerk.events.tStand2);
    } else notes.push('no_jerk');
  }
  for (const key of ['tDip0', 'tDipLow', 'tPV2', 'tPeak2', 'tCatch2', 'tStand2']) if (isClean && !(key in events)) events[key] = null;
  // ---- 指標 ----
  const yAt = (tt) => interpAt(t, y, tt);
  const vAt = (tt) => interpAt(t, vy, tt);
  const m = {};
  m.PV = PV;
  m.hMax = yAt(tPeak) - base;
  m.hMaxAbs = m.hMax + (inp.plateM ?? 0.45) / 2;
  m.hMaxPct = m.hMaxAbs / (inp.heightM || 1.7) * 100;
  m.dropCm = (yAt(tPeak) - yAt(tCatch)) * 100;
  m.yCatch = yAt(tCatch) - base;
  m.yCatchAbs = m.yCatch + (inp.plateM ?? 0.45) / 2;
  for (const p of phases) m['dur_' + p.id] = p.t1 - p.t0;
  m.pull1Mv = kneeOK ? (yAt(tKnee1) - yAt(tLiftoff)) / (tKnee1 - tLiftoff) : NaN;
  m.vKnee1 = kneeOK ? vAt(tKnee1) : NaN;
  if (kneeOK) {
    let vmin = Infinity; for (let i = idxAt(t, tKnee1); i <= idxAt(t, tKnee2); i++) if (vy[i] < vmin) vmin = vy[i];
    m.transDipPct = m.vKnee1 > 0 ? Math.max(0, 1 - vmin / m.vKnee1) * 100 : NaN;
  } else m.transDipPct = NaN;
  if (jerk) { m.PV2 = jerk.PV2; m.dipCm = jerk.dipCm; m.jerkDropCm = jerk.dropCm; m.jerkHeightAboveRackCm = jerk.aboveRackCm; }
  // 路徑（xf：往選手面對的方向為正，相對離地點）
  const facing = inp.view?.facing;
  const viewOK = !!inp.view && inp.view.level !== 'poor' && !(inp.ellipse && inp.ellipse.yawDeg > 30);
  const camBad = inp.camera && inp.camera.known && inp.camera.moving && !inp.camera.compensated;
  const pathDir = fin(facing) && viewOK && !camBad;
  const x0 = interpAt(t, k.x, tLiftoff);
  const xfAt = (i) => (k.x[i] - x0) * (pathDir ? facing : 1) * 100;
  {
    let xmin = Infinity, xmax = -Infinity;
    for (let i = idxAt(t, tLiftoff); i <= idxAt(t, tCatch); i++) { const v = (k.x[i] - x0) * 100; if (v < xmin) xmin = v; if (v > xmax) xmax = v; }
    m.xRangeCm = xmax - xmin;
  }
  if (pathDir) {
    let back = Infinity; for (let i = idxAt(t, tLiftoff); i <= idxAt(t, tPV); i++) back = Math.min(back, xfAt(i));
    let fwd = -Infinity; for (let i = idxAt(t, kneeOK ? tKnee2 : tLiftoff); i <= idxAt(t, tPeak); i++) fwd = Math.max(fwd, xfAt(i));
    m.dxBackCm = back; m.dxFwdCm = fwd - back;
    m.dxCatchCm = (interpAt(t, k.x, tCatch) - x0) * facing * 100;
    m.dxLoopCm = fwd - m.dxCatchCm;
    if (kneeOK) { let f1 = -Infinity; for (let i = idxAt(t, tLiftoff); i <= idxAt(t, tKnee1); i++) f1 = Math.max(f1, xfAt(i)); m.pull1FwdCm = f1; } else m.pull1FwdCm = NaN;
  } else { m.dxBackCm = m.dxFwdCm = m.dxCatchCm = m.dxLoopCm = m.pull1FwdCm = NaN; }
  // 姿勢
  const poseOK = !!fs && viewOK;
  if (poseOK) {
    const st = fs.t;
    m.hipStart = windowStat(st, fs.hip, tLiftoff - 0.1, tLiftoff);
    m.kneeStart = windowStat(st, fs.knee, tLiftoff - 0.1, tLiftoff);
    m.trunkStart = windowStat(st, fs.trunk, tLiftoff - 0.1, tLiftoff);
    if (inp.barPx && inp.pxPerM) {
      const bx = windowStat(inp.barPx.t, inp.barPx.x, tLiftoff - 0.1, tLiftoff);
      m.barVsFootStartCm = (bx - windowStat(st, fs.midFootX, tLiftoff - 0.1, tLiftoff)) * facing / inp.pxPerM * 100;
      const a0 = windowStat(st, fs.ankX, tLiftoff - 0.1, tLiftoff), a1 = windowStat(st, fs.ankX, tCatch, tCatch + 0.2);
      m.footMoveCm = (a1 - a0) * facing / inp.pxPerM * 100;
    } else { m.barVsFootStartCm = NaN; m.footMoveCm = NaN; }
    m.hipExt = windowStat(st, fs.hip, tPV - 0.05, tPV + 0.05, 'max');
    m.kneeExt = windowStat(st, fs.knee, tPV - 0.05, tPV + 0.05, 'max');
    m.thighCatch = windowStat(st, fs.thigh, tCatch - 0.15, tCatch + 0.15, 'min');
    // 髖高（踝到髖的像素高度）占站直時的比例
    const hipH = st.map((_, i) => fs.ankY[i] - fs.hipY[i]);
    const hc = windowStat(st, hipH, tCatch - 0.15, tCatch + 0.15, 'min');
    const hs = tStand != null ? windowStat(st, hipH, tStand, tStand + 0.2) : windowStat(st, hipH, tCatch, t[run.e], 'max');
    m.hipCatchPct = hs > 0 ? hc / hs * 100 : NaN;
    // 提早彎手：肘看得清楚才評
    const elVis = visibleShare(inp.frames, inp.view.side, ['sh', 'el', 'wr'], T.elbowVis, tLiftoff, tPV);
    m.elbowVisShare = elVis;
    if (elVis >= T.kneeShare) {
      const e0 = windowStat(st, fs.elbow, tLiftoff - 0.1, tLiftoff);
      const eMin = windowStat(st, fs.elbow, tLiftoff, tPV - 0.1, 'min');
      m.elbowBendEarly = e0 - eMin;
    } else m.elbowBendEarly = NaN;
  } else {
    for (const key of ['hipStart', 'kneeStart', 'trunkStart', 'barVsFootStartCm', 'footMoveCm', 'hipExt', 'kneeExt', 'thighCatch', 'hipCatchPct', 'elbowBendEarly']) m[key] = NaN;
  }
  // ---- 追蹤與信心 ----
  const S = inp.barSamples || [];
  let tot = 0, ok = 0, flow = 0, gapFast = 0, run0 = 0;
  const fastA = kneeOK ? tKnee2 : tLiftoff + 0.5 * (tPV - tLiftoff);
  let prevT = null;
  for (const q of S) {
    if (q.t < tLiftoff - 1e-6 || q.t > tCatch + 1e-6) continue;
    tot++;
    const good = q.found && q.conf >= 0.3;
    if (good) { ok++; if (q.mode === 'flow') flow++; run0 = 0; }
    else if (q.t >= fastA && q.t <= tPeak) { run0 += prevT != null ? q.t - prevT : 0; gapFast = Math.max(gapFast, run0); }
    prevT = q.t;
  }
  const trackPct = tot ? ok / tot : 1;
  const flowPct = tot ? flow / tot : 0;
  if (trackPct < 1 - T.trackDrop) return { type, events, phases, metrics: m, conf: 'low', notes: [...notes, 'track_dropped'], dropped: true, trackPct, run };
  let fails = 0, low = false;
  if (trackPct < T.trackHigh) fails++;
  if (trackPct < T.trackLow || flowPct > T.flowLow) { low = true; notes.push('track_low'); }
  if (gapFast > 0.05) { low = true; notes.push('track_gap_fast'); }
  if (fps < T.fpsHigh) { fails++; notes.push('fps_low'); }
  if (!inp.view || inp.view.level !== 'good') fails++;
  if (!kneeOK) fails++;
  // 接槓點比最高點還高（雜訊的零點被當成最高點）：事件不可信，這次試舉標成低信心、不給下落距離
  if (m.dropCm < -1) { low = true; notes.push('peak_inconsistent'); m.dropCm = NaN; }
  const conf = low || fails >= 2 ? 'low' : fails === 1 ? 'medium' : 'high';
  return { type, events, phases, metrics: m, conf, notes, trackPct, flowPct, kneeVisShare, pathDir, poseOK, run };
}

function findStand(inp, fs, iC, iEnd) {
  const T = OLY_THRESHOLDS;
  const { t, y, vyS, dt } = inp.k;
  const n = t.length;
  const w = Math.max(2, Math.round(T.standSec / dt));
  // 站起：靜止 0.3 秒，而且槓鈴比接槓時高（蹲在最低點停住不算站起）；有姿勢時另外要求膝角 ≥ 160°
  const yC = y[iC];
  for (let i = iC + 1; i + w < n && i <= iEnd; i++) {
    let ok = true; for (let j = i; j <= i + w; j++) if (!(Math.abs(vyS[j]) < T.standV)) { ok = false; break; }
    if (!ok) continue;
    if (fs) { const kn = fs.knee[idxAt(fs.t, t[i])]; if (fin(kn) && kn < T.standKnee) continue; if (y[i] < yC + 0.03) continue; }
    else if (y[i] < yC + 0.10) continue;
    return { i, t: t[i] };
  }
  return null;
}

function findJerk(inp, fs, stand, iEnd) {
  const T = OLY_THRESHOLDS;
  const { t, y, vy, vyS, vyP, dt } = inp.k;
  const n = t.length;
  const iS = stand.i;
  const rack = windowStat(t, y, t[iS], t[iS] + T.standSec);
  const lim = Math.min(n - 1, iEnd);
  for (let i = iS + Math.round(T.standSec / dt); i < lim; i++) {
    if (!(vyS[i] < -0.1)) continue;
    // 預蹲起點：往回找速度剛開始變負
    let a = i; while (a > iS && vyS[a - 1] < -0.02) a--;
    const lowC = upCross(t, vyS, i, Math.min(lim, i + Math.round(1.0 / dt)));
    if (!lowC) return null;
    const dip = y[a] - interpAt(t, y, lowC.t);
    if (dip < T.dipMin) { i = lowC.i; continue; }
    if (dip > T.dipMax) return null;
    // 停頓 < 0.25 秒
    let p0 = lowC.i, p1 = lowC.i;
    while (p0 > a && Math.abs(vyS[p0 - 1]) < T.standV) p0--;
    while (p1 < lim && Math.abs(vyS[p1 + 1]) < T.standV) p1++;
    if (t[p1] - t[p0] >= T.dipPauseSec) return null;
    const pk = downCross(t, vy, lowC.i, lim, (j) => y[j] > rack + 0.10);
    if (!pk) return null;
    const P2 = peakOf(t, vyP, lowC.i, pk.i, dt);
    const iPV = P2.i, tPV2 = P2.t;
    if (P2.v < T.jerkPv) return null;
    const cLim = Math.min(lim, idxAt(t, pk.t + T.catchWinSec));
    let c2 = catchAfter(t, vy, vyS, pk.i, cLim, 0.1);
    if (!c2) {
      // 沒有往下掉：最高點之後速度回到 0 附近就算接槓
      for (let j = pk.i; j <= cLim; j++) if (Math.abs(vyS[j]) < T.standV) { c2 = { i: j, t: t[j] }; break; }
    }
    if (!c2) return null;
    const st2 = findStand(inp, fs, c2.i, iEnd);
    const yEnd = st2 ? y[st2.i] : interpAt(t, y, c2.t);
    if (yEnd - rack < T.jerkAboveRack) return null;
    return {
      events: { tDip0: t[a], tDipLow: lowC.t, tPV2, tPeak2: pk.t, tCatch2: c2.t, tStand2: st2 ? st2.t : null },
      PV2: P2.v, dipCm: dip * 100, dropCm: (interpAt(t, y, pk.t) - interpAt(t, y, c2.t)) * 100, aboveRackCm: (yEnd - rack) * 100,
    };
  }
  return null;
}

/**
 * 判讀（觀察）。L：一次試舉；release：'full' 才給；single：只有一次試舉。
 * 回傳 [{ id, title, severity: 'info', reps: [index], data, why, fix, drills }]
 */
export function olympicObservations(L, { isClean, single }) {
  const T = OLY_THRESHOLDS;
  const m = L.metrics, out = [];
  const tail = single ? '只有一次試舉，僅供參考。' : '';
  const add = (id, title, data, why, fix) => out.push({ id, title, severity: 'info', reps: [L.index], data: data + (tail ? ' ' + tail : ''), why, fix, drills: [] });
  if (fin(m.pull1FwdCm) && m.pull1FwdCm > T.firstFwdCm) add('ol_first_fwd', '起槓後槓鈴先往前', `第一拉期間槓鈴最多往前 ${m.pull1FwdCm.toFixed(1)} cm（相對離地點；觀察門檻暫定 ${T.firstFwdCm} cm）。`, '第一拉槓鈴離開身體，之後要花力氣把它拉回來，第二拉的位置也會跑掉。', '起槓時肩膀在槓鈴前上方、背闊肌把槓往小腿壓，讓槓鈴往身體靠。');
  if ((fin(m.dxCatchCm) && m.dxCatchCm > T.catchFwdCm) || (fin(m.footMoveCm) && m.footMoveCm > T.footFwdCm)) add('ol_catch_fwd', '往前追槓、往前跳', `接槓時槓鈴在離地點前方 ${fin(m.dxCatchCm) ? m.dxCatchCm.toFixed(1) : '–'} cm、腳往前移了 ${fin(m.footMoveCm) ? m.footMoveCm.toFixed(1) : '–'} cm（觀察門檻暫定 ${T.catchFwdCm}／${T.footFwdCm} cm）。`, '槓鈴往前飛，人就得往前追，接槓位置不穩。', '第二拉往上伸展、不要往前頂；下蹲時腳原地或略往兩側落地。');
  if (fin(m.dxLoopCm) && m.dxLoopCm > T.loopCm) add('ol_loop_big', '槓鈴甩得太遠再拉回來', `從最往前的位置到接槓，槓鈴往回 ${m.dxLoopCm.toFixed(1)} cm（觀察門檻暫定 ${T.loopCm} cm）。`, '槓鈴往前甩得越遠，越難穩定接住。', '第二拉時槓鈴貼著大腿、髖往上而不是往前撞槓。');
  const dropT = isClean ? T.dropCleanCm : T.dropSnatchCm;
  if (fin(m.dropCm) && m.dropCm > dropT) add('ol_drop_big', '拉得太高才下蹲', `從最高點到接槓，槓鈴往下掉了 ${m.dropCm.toFixed(0)} cm（觀察門檻暫定 ${dropT} cm）。`, '槓鈴掉得越多，接槓時的衝擊越大。', '第二拉結束後更快把身體拉到槓鈴下面。');
  if (fin(m.elbowBendEarly) && m.elbowBendEarly > T.earlyArmDeg) add('ol_early_arm', '提早彎手', `峰值速度之前 0.1 秒以前，手肘已經比起槓時多彎 ${m.elbowBendEarly.toFixed(0)}°（觀察門檻暫定 ${T.earlyArmDeg}°）。`, '腿和髖還沒伸展完就用手拉，力量傳不到槓鈴上。', '第二拉手臂放鬆伸直，等腿髖伸展完再拉身體下去。');
  if ((fin(m.hipExt) && m.hipExt < T.shortExtHip) || (fin(m.kneeExt) && m.kneeExt < T.shortExtKnee)) add('ol_short_ext', '沒有完全伸展就下蹲', `第二拉結束時髖角最大 ${fin(m.hipExt) ? m.hipExt.toFixed(0) : '–'}°、膝角最大 ${fin(m.kneeExt) ? m.kneeExt.toFixed(0) : '–'}°（觀察門檻暫定 ${T.shortExtHip}°／${T.shortExtKnee}°；2D 影像站直通常是 165–175°）。`, '伸展不完整，槓鈴得到的速度比較少。', '第二拉時把腳往地板推到底、髖完全打開，再下蹲。');
  if (fin(m.transDipPct) && m.transDipPct > T.transDipPct) add('ol_trans_stall', '過膝後速度掉很多', `過渡期槓鈴速度比第一拉結束時降了 ${m.transDipPct.toFixed(0)}%（觀察門檻暫定 ${T.transDipPct}%）。`, '過膝時停頓太久，第二拉要從比較低的速度開始。', '過膝時膝蓋往前回到槓下的動作要快、連續。');
  return out;
}

/** 問題提示（第 2.3 節的文字）。 */
export function olympicProblems(lifts, { fps, plateR, mPerPx }) {
  const out = [];
  if (fps < OLY_THRESHOLDS.fpsHigh) out.push({ id: 'oly_fps', text: `這支影片實際約 ${fps.toFixed(0)} fps。抓舉、挺舉的槓鈴最快每秒超過 2 公尺，這個幀率下峰值速度會偏低、分期時間只能到 ±${(1 / fps).toFixed(2)} 秒。建議用 60 fps 或慢動作模式重拍。` });
  const hidden = lifts.filter(L => L.notes?.includes('knee_hidden'));
  if (hidden.length) {
    const pct = Math.round((1 - Math.min(...hidden.map(L => L.kneeVisShare ?? 0))) * 100);
    out.push({ id: 'oly_knee_hidden', text: `靠鏡頭這一側的膝蓋有 ${pct}% 的影格看不清楚（常被槓片擋住），所以沒有切出『第一拉／過渡』，只給整段提拉的數字。` });
  }
  const bad = lifts.filter(L => L.dropped || L.notes?.includes('track_low') || L.notes?.includes('track_gap_fast'));
  if (bad.length) {
    const pct = Math.round(Math.min(...bad.map(L => L.trackPct ?? 0)) * 100);
    out.push({ id: 'oly_track', text: `槓片在最快的那一段追丟了（只追到 ${pct}%）。奧舉需要整片槓片從地面到頭頂全程在畫面裡。請重新對位，或站遠一點重拍。` });
  }
  if (plateR < 30 && Number.isFinite(mPerPx)) out.push({ id: 'oly_resolution', text: `槓片在畫面裡偏小：槓鈴路徑的前後位移解析度約 ${(mPerPx * 100).toFixed(1)} cm／像素，3 cm 以內的差異請不要解讀。` });
  return out;
}

// =====================================================================
// 動作模組（snatch.js、cnj.js 用）
// =====================================================================
const fx = (v, d = 2) => (fin(v) ? v.toFixed(d) : '');

function olyCsv(res) {
  const isClean = res.exercise === 'cnj';
  const ev = ['tLiftoff', 'tKnee1', 'tKnee2', 'tPV', 'tPeak', 'tCatch', 'tStand', ...(isClean ? ['tDip0', 'tDipLow', 'tPV2', 'tPeak2', 'tCatch2', 'tStand2'] : [])];
  const mk = ['PV', 'hMax', 'hMaxPct', 'dropCm', 'yCatch', 'pull1Mv', 'vKnee1', 'transDipPct', 'dxBackCm', 'dxFwdCm', 'dxCatchCm', 'dxLoopCm', 'xRangeCm', 'hipStart', 'kneeStart', 'trunkStart', 'barVsFootStartCm', 'hipExt', 'kneeExt', 'thighCatch', 'hipCatchPct', 'footMoveCm', ...(isClean ? ['PV2', 'dipCm', 'jerkDropCm', 'jerkHeightAboveRackCm'] : [])];
  const snake = (s) => s.replace(/^PV/, 'pv').replace(/PV/g, 'Pv').replace(/([A-Z])/g, '_$1').toLowerCase();
  const header = ['attempt', 'conf', ...ev.map(e => snake(e) + '_s'), ...mk.map(snake), 'notes'];
  const rows = (res.lifts || []).map(L => [L.index, L.conf, ...ev.map(e => fx(L.events[e], 3)), ...mk.map(key => fx(L.metrics[key], 3)), (L.notes || []).join(' ')]);
  return { header, rows, replace: true };
}

function olySummary(res, meta = {}) {
  const ex = res.exercise === 'cnj' ? '挺舉' : '抓舉';
  const f = (v, d = 2) => (fin(v) ? v.toFixed(d) : '–');
  const load = Number(meta.loadKg) > 0 ? ` ${Number(meta.loadKg)} kg` : '';
  const lines = [`${ex}${load} × ${res.lifts.length} 次試舉`];
  for (const L of res.lifts) {
    const m = L.metrics;
    const phase = L.phases.map(p => `${p.name} ${f(p.t1 - p.t0)} s`).join('、');
    lines.push(`第 ${L.index} 次：峰值速度 ${f(m.PV)} m/s${fin(m.PV2) ? `（上挺 ${f(m.PV2)} m/s）` : ''}｜最高點離地 ${f(m.hMaxAbs)} m（身高的 ${f(m.hMaxPct, 0)}%）｜下落 ${f(m.dropCm, 0)} cm｜信心 ${{ high: '高', medium: '中', low: '低' }[L.conf]}`);
    if (phase) lines.push(`　分期：${phase}`);
  }
  const ids = new Set((res.problems ?? []).map(p => p.id));
  const notes = [];
  if (ids.has('oly_fps')) notes.push('幀率偏低，峰值速度可能低估');
  if (ids.has('oly_knee_hidden')) notes.push('膝蓋看不清楚，沒有切第一拉／過渡');
  if (ids.has('oly_track') || ids.has('track_weak')) notes.push('槓片追蹤品質不佳');
  if (ids.has('plate_ellipse')) notes.push('鏡頭不在正側面');
  if (ids.has('camera_moving')) notes.push('鏡頭有移動');
  if (notes.length) lines.push('資料品質提醒：' + notes.join('、'));
  lines.push('（手機影片分析的原型，準確度尚未以實驗室設備驗證；判讀門檻暫定）');
  return lines.join('\n');
}

/** 判讀：依上線分級。'full' → 觀察；其他 → 不給判讀（只有數字）。 */
function olyDiagnose(release) {
  return (lifts, _pose, ctx = {}) => {
    const warnings = [];
    if (ctx.view && ctx.view.level === 'poor') warnings.push({ id: 'view', title: '拍攝角度偏離側面太多', text: `估計偏離正側面約 ${ctx.view.yawDeg.toFixed(0)}°。這次不給姿勢指標與路徑的前後判讀，垂直方向的速度照常。` });
    if (!ctx.view) warnings.push({ id: 'no_pose', title: '沒有姿勢資料', text: '判斷不出選手面向哪一邊，槓鈴路徑只給左右擺幅的絕對值；也沒有切第一拉／過渡、沒有姿勢指標。' });
    const notes = [];
    if (release === 'full') {
      const single = lifts.length === 1;
      for (const L of lifts) if (L.conf !== 'low') notes.push(...olympicObservations(L, { isClean: ctx.type === 'cnj', single }));
    } else warnings.push({ id: 'oly_numbers', title: '只給數字', text: '抓舉、挺舉的判讀還沒有足夠的真實影片驗證，這一版只顯示分期時間、速度與路徑的數字，不給好壞判讀。' });
    return { main: [], notes, good: [], warnings };
  };
}

export function makeOlympicExercise(type, { release, demo }) {
  const clean = type === 'cnj';
  return {
    id: type,
    name: clean ? '挺舉' : '抓舉',
    label: (clean ? '挺舉' : '抓舉') + (release === 'full' ? '（分期＋槓鈴路徑）' : '（分期與數字，參考值）'),
    kind: 'olympic',
    release,
    minRomM: 0.5,
    v1rm: null,
    smoothSec: 0.12,
    capabilities: { poseDiag: false, repScore: false, poseOnly: false, live: false, lvp: false, footRef: false, poseTable: null, phases: true },
    barAnchor: (lm) => wristCenter(lm),
    tracker: { searchR: 0.8 },
    guide: [
      '手機固定（腳架或靠穩）；正側面拍，看到的槓片要是正圓；不要用超廣角（0.5×）。',
      '鏡頭約在髖部高度（約 1 公尺），距離 4–6 公尺。',
      '站直後手臂舉到最高時，槓片上緣離畫面上緣還要有一成以上的空間；腳和地面也要在畫面裡。',
      '用 45 cm 的膠片；直拍比較容易把整個行程放進畫面。',
      '一次試舉一支影片最準；多次也可以，中間槓鈴要放回地上。',
    ],
    fpsNote: '抓舉和挺舉很快，請用 60 fps 以上拍；30 fps 的峰值速度會偏低，分期時間只能到 ±0.03 秒。',
    thresholds: OLY_THRESHOLDS,
    segment: () => [],
    analyze: (inp) => analyzeOlympic({ ...inp, type }),
    poseMetrics: () => null,
    diagnose: olyDiagnose(release),
    score: null,
    csv: olyCsv,
    summary: olySummary,
    demo,
  };
}
