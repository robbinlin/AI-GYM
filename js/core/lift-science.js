// 槓鈴動作的運科估計值（docs/SPORTS_SCIENCE_SPEC.md B.1）。純函式：不碰 DOM，Node 可測。
// 只讀 computeResults 的結果（res）與原始的槓片軌跡（raw.bar.samples），不改它們；既有的速度、次數、評語一個位數都不動。
//
//   liftScience(res, raw, input) → { ok, reps: [...], set: {...}, fps, noise } | { ok: false, reason }
//     input：{ loadKg, bodyMassKg, plateM, v1rm, v1rmSd, vlThresholdPct }
//   powerStats(v, a, m, ks, kv)：一段向心期的平均與峰值功率（P = m·(g + a)·v；ks、kv 是比例尺與速度的乘數，給誤差傳遞用）
//   barNoiseM(raw, res)：槓片位置的雜訊（公尺，1 個標準差），由原始軌跡和它自己的平滑值之差估計
//   sgNoiseGain(win, order, deriv, dt)：Savitzky–Golay 濾波器把每格的雜訊放大幾倍（數值算出來的，不是查表）
//   rirEstimate(reps, v1rm, v1rmSd)、vlMarks(reps, marks)、tutOf(reps)
//
// 所有 ± 都由 js/sports/shared/estimate.js 的 propagate 算出（1 個標準差）。輸入的不確定度集中在 LIFT_SCI，來源寫在旁邊。
import { est, propagate, gated } from '../sports/shared/estimate.js';
import { fillGaps, linearFit, median, resampleUniform, savgol, sgWindowFor } from './signal.js';
import { LIFT_GATES, SYSTEM_POWER } from './science-gates.js';

export const G = 9.81;   // 和 reps.js 的推進期判斷用同一個值
export const LIFT_SCI = {
  plateSdM: 0.01,        // 槓片直徑的不確定度 1 cm（規格 B.1：比例尺差 1 cm ≈ 2 %）
  velRelSd: 0.04,        // 每下速度的相對誤差：合成影片每下平均速度最大誤差，30 fps 以上約 4 %（docs/lifts/TEST_REPORT.md、結果頁的準確度說明）
  velRelSdLowFps: 0.08,  // 同上，每秒不到 28 格時約 8 %
  bmSdKg: 0.5,           // 體重的不確定度（一般體重計）
  sysCoef: 0.9,          // 系統質量 = 槓鈴 + 0.9 × 體重（暫定，規格 B.1）
  sysCoefSd: 0.05,       // 係數本身的不確定度（規格 B.1：±0.05·BM）
  peakMinFps: 59,        // 峰值功率要每秒 60 格以上（59.94 的影片算 60）
  v1rmSd: 0.05,          // v1RM 的不確定度（m/s，暫定；可在負荷–速度卡片的進階選項改）
  rirMinReps: 4, rirMinR2: 0.7, rirLastTwo: 2,
  rirMaxSd: 3,           // RIR 的 ± 超過 3 下就不顯示（外推下數的 30 % 之外另加的絕對上限）
  holdVThr: 0.05,        // 「這一下可能含停頓」：向心窗裡、頭尾慢慢加速與減速的那一段以外，速度低於 0.05 m/s（和 reps.js 的核心門檻相同）……
  holdInnerSec: 0.08,    // ……的時間超過 0.08 秒。審查第 1 輪建議「整個向心窗累計 > 0.12 秒」；那個算法在平滑的剖面上（示範資料、min-jerk）沒有雜訊就有約 40 % 誤報，
                         // 只算「夾在兩段較快的動作中間」的低速時間，在實際追蹤器的抖動量（≤ 0.4 mm）下沒有誤報。抓率與誤報率見 docs/lifts/TEST_REPORT.md D.5
  vlMarks: [10, 20, 30],
  vlThresholdPct: 20,    // 速度流失門檻的預設值（使用者可改）
};

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

/** 一段向心期的平均與峰值功率。v、a：逐格的速度（m/s）與加速度（m/s²）；m：質量（kg）；ks、kv：比例尺與速度的乘數（1＝原值）。 */
export function powerStats(v, a, m, ks = 1, kv = 1) {
  let sum = 0, max = -Infinity, iMax = -1;
  const k = ks * kv;
  for (let i = 0; i < v.length; i++) {
    const p = m * (G + k * a[i]) * (k * v[i]);
    sum += p;
    if (p > max) { max = p; iMax = i; }
  }
  return { mean: v.length ? sum / v.length : NaN, max: v.length ? max : NaN, iMax };
}

/** SG 濾波器的雜訊增益：每格獨立、標準差 1 的雜訊，經過濾波（deriv 階導數）後的標準差。用單位脈衝的響應數值算出來。 */
export function sgNoiseGain(win, order, deriv, dt) {
  const w = win | 1, n = w * 4 + 1, c = n >> 1;
  const imp = new Array(n).fill(0); imp[c] = 1;
  const out = savgol(imp, w, order, deriv, dt);
  const h = w >> 1;
  let s2 = 0;
  for (let i = h; i < n - h; i++) s2 += out[i] * out[i];
  return { gain: Math.sqrt(s2), center: deriv === 0 ? out[c] : null };
}

/**
 * 槓片位置的雜訊（公尺，1 個標準差）。做法：原始軌跡（追到的格）換成公尺，自己做一次和 buildKinematics 相同視窗的平滑，
 * 取殘差的中位數絕對偏差 × 1.4826，再除以 √(1 − c₀)（平滑本身會吃掉一部分雜訊，c₀ 是平滑視窗的中心權重）。
 */
export function barNoiseM(raw, res) {
  const bs = raw?.bar?.samples;
  const k = res?.kin;
  if (!bs || bs.length < 12 || !k || !fin(res.mPerPx)) return null;
  const ys = bs.map(q => (q.found && q.conf >= 0.3 && fin(q.y) ? -q.y * res.mPerPx : NaN));
  const valid = ys.map(fin);
  if (valid.filter(Boolean).length < 12) return null;
  const filled = Array.from(fillGaps(ys).values);
  const dts = []; for (let i = 1; i < bs.length; i++) dts.push(bs[i].t - bs[i - 1].t);
  const dt = median(dts);
  const win = k.win || sgWindowFor(1 / dt);
  const sm = savgol(filled, win, 3, 0, dt);
  const r = []; for (let i = 0; i < filled.length; i++) if (valid[i]) r.push(filled[i] - sm[i]);
  const md = median(r);
  const mad = median(r.map(x => Math.abs(x - md)));
  const c0 = sgNoiseGain(win, 3, 0, dt).center;
  const s = (1.4826 * mad) / Math.sqrt(Math.max(1e-6, 1 - c0));
  return fin(s) ? s : null;
}

const REFS_POWER = ['線性位置感測器的標準算法', 'González-Badillo & Sánchez-Medina 2010（以速度為依據的訓練）'];

/** 速度流失：到第幾下（含）第一次比「到那一下為止最快的一下」慢 X % 以上。回傳 [{ pct, rep | null }]。 */
export function vlMarks(reps, marks = LIFT_SCI.vlMarks, key = 'mv') {
  return marks.map(pct => {
    let best = -Infinity;
    for (const r of reps) {
      const v = r[key];
      if (!fin(v)) continue;
      if (v > best) best = v;
      if (best > 0 && (best - v) / best * 100 >= pct - 1e-9) return { pct, rep: r.index };
    }
    return { pct, rep: null };
  });
}

/**
 * 「這一下可能含停頓」：既有的逐下切分（reps.js，不改）在位置抖動大時，偶爾把頂端的停留或底部的停頓併進一下
 * （停留時的抖動冒出一小段 > 0.05 m/s 的「核心」，被當成卡點合併），行程不變、時間變長，平均速度與平均功率都偏低。
 * 偵測：向心窗 [iStart, iEnd] 先去掉開頭與結尾連續低於 holdVThr 的那一段（正常的起步與收尾），剩下的部分裡低於 holdVThr 的時間超過 holdInnerSec。
 * 回傳 { sec（中間低速的秒數）, flag }。
 */
export function holdSuspect(k, rep, o = {}) {
  const P = { ...LIFT_SCI, ...o };
  let a = rep.iStart; while (a <= rep.iEnd && k.vy[a] < P.holdVThr) a++;
  let b = rep.iEnd; while (b >= a && k.vy[b] < P.holdVThr) b--;
  let n = 0;
  for (let i = a; i <= b; i++) if (k.vy[i] < P.holdVThr) n++;
  const sec = n * k.dt;
  return { sec, flag: sec > P.holdInnerSec + 1e-9 };
}
export const HOLD_TEXT = '這一下可能含停頓，數字可能偏低';

/** 動作時間（量測，±1 格）：每一下的離心、底部停頓、向心秒數與整組受力時間。 */
export function tutOf(reps) {
  const per = reps.map(r => ({ index: r.index, ecc: r.ecc?.duration ?? null, pause: r.ecc ? Math.max(0, r.ecc.pause) : null, con: r.duration, total: (r.ecc ? r.ecc.duration + Math.max(0, r.ecc.pause) : 0) + r.duration }));
  return { per, total: per.reduce((s, x) => s + x.total, 0), complete: per.every(x => x.ecc != null) };
}

/**
 * 保留次數（RIR）估計：組內各下平均速度對下數做直線，外推到 v1RM 的下數 − 已做下數。
 * 四個條件都要成立才給數字：至少 4 下、斜率 < 0（速度大致遞減）、R² ≥ 0.7、最快的一下不是最後兩下之一。
 * 誤差：校正問題的 delta 法（和 1RM 信心帶同一個公式，x 換成下數）。顯示條件：誤差不超過「外推下數」的 30 %
 * （規格 0.3 的 30 % 套在被外推的量上；RIR 本身常是 0–3，直接用它的相對誤差永遠過不了，見規格 B.1 的實作紀錄）。
 * 回傳 { ok, reason, rir（取整數、不小於 0）, raw（未取整數）, nFail, sd, fit, e（est） }。
 */
export function rirEstimate(reps, v1rm, v1rmSd = LIFT_SCI.v1rmSd, o = {}) {
  const P = { ...LIFT_SCI, ...o };
  const xs = reps.map(r => r.index), ys = reps.map(r => r.mv);
  const n = xs.length;
  const no = (reason) => ({ ok: false, reason, e: est(NaN, NaN, { level: 'hidden', hiddenReason: reason }) });
  if (!fin(v1rm) || v1rm <= 0) return no('沒有 1RM 時的速度');
  if (n < P.rirMinReps) return no(`至少要 ${P.rirMinReps} 下（這一組 ${n} 下）`);
  const fit = linearFit(xs, ys);
  if (!(fit.b < 0)) return no('這一組的速度沒有逐下變慢');
  if (!(fit.r2 >= P.rirMinR2)) return no(`速度變慢的趨勢不夠一致（直線 R² ${fit.r2.toFixed(2)}，要 ≥ ${P.rirMinR2}）`);
  const iBest = ys.indexOf(Math.max(...ys));
  if (iBest >= n - P.rirLastTwo) return no('最快的一下在最後兩下之中');
  const nFail = (v1rm - fit.a) / fit.b;
  const xm = mean(xs);
  let sxx = 0, sse = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - xm) ** 2; sse += (ys[i] - (fit.a + fit.b * xs[i])) ** 2; }
  const s2 = sse / (n - 2);
  const sd = Math.sqrt((s2 / (fit.b * fit.b)) * (1 / n + (nFail - xm) ** 2 / sxx) + (v1rmSd / fit.b) ** 2);
  const raw = nFail - n;
  const rir = Math.max(0, Math.round(raw));
  const tooWide = !(sd <= 0.3 * Math.max(nFail, 1e-9)) || !(sd <= P.rirMaxSd);
  const inputs = { v1RM: { value: v1rm, sd: v1rmSd, unit: 'm/s', label: '1RM 時的速度', digits: 2 }, 下數: { value: n, label: '已做下數', digits: 0 } };
  const e = est(rir, sd, {
    level: 'estimate', inputs, maxRel: 1e9,   // 30 % 的規則改套在外推下數上（下面的 tooWide）；est 只認有限的 maxRel
    formula: 'v = a + b·下數（組內直線），外推到 v = v1RM 的下數 − 已做下數，取整數',
    note: '依這一組速度變慢的趨勢外推，個人差異大；不是建議要做幾下。',
    refs: ['Sánchez-Medina & González-Badillo 2011', 'Morán-Navarro et al. 2019', 'Zourdos et al. 2016（RIR 的定義）'],
  });
  // 顯示與否只看外推下數的 30 %（est 的相對誤差在 RIR 取整數是 0 時會變成無限大）
  e.show = !tooWide;
  e.reason = !tooWide ? '' : sd > P.rirMaxSd ? `這一組估不準：外推的誤差約 ±${sd.toFixed(1)} 下，超過 ${P.rirMaxSd} 下` : `這一組估不準：外推的誤差約 ±${sd.toFixed(1)} 下，超過外推下數的 30 %`;
  e.rel = nFail > 0 ? sd / nFail : null;   // 相對於外推下數
  return { ok: true, rir, raw, nFail, sd, fit, e };
}

/**
 * 功率用的加速度：和 buildKinematics 同一條原始軌跡（追到的格，換成公尺、重新取樣到固定間隔），
 * 用「速度的平滑視窗」做 Savitzky–Golay 二次微分。既有的 k.ay 用 1.4 倍寬的視窗（找推進期用），
 * 在等加速轉等速的轉角會把峰值功率壓低超過 12 %（合成測試，見 docs/lifts/TEST_REPORT.md D.5），所以功率另外算一份；k.ay 本身不動。
 * 鏡頭移動有補償時（原始軌跡和 k 不是同一條），退回 k.ay。回傳 { a（和 k.t 對齊）, wide（k.ay）, win }。
 */
export function powerAccel(res, raw) {
  const k = res.kin;
  const bs = raw?.bar?.samples;
  const fallback = { a: Array.from(k.ay), wide: Array.from(k.ay), win: null };
  if (!bs || bs.length !== k.quality?.frames || res.quality?.camera?.compensated) return fallback;
  const ys = bs.map(q => (q.found && q.conf >= 0.3 && fin(q.y) ? q.y : NaN));
  if (!ys.some(fin)) return fallback;
  const fy = fillGaps(ys).values, y0 = fy[0];
  const my = Array.from(fy, v => -(v - y0) * res.mPerPx);
  const ry = resampleUniform(bs.map(q => q.t), my, k.dt);
  if (ry.v.length !== k.t.length) return fallback;
  return { a: Array.from(savgol(ry.v, k.win, 3, 2, k.dt)), wide: Array.from(k.ay), win: k.win };
}

/** 一下的速度與加速度（向心期）。 */
function concentric(k, acc, rep) {
  const v = [], a = [], aw = [];
  for (let i = rep.iStart; i <= rep.iEnd; i++) { v.push(k.vy[i]); a.push(acc.a[i]); aw.push(acc.wide[i]); }
  return { v, a, aw };
}

/**
 * 整組的估計值。res：computeResults 的結果；raw：原始資料（槓片軌跡）；input：見檔頭。
 * 功率只在追蹤槓片、而且是逐下的動作（不是奧舉）時算；體重、重量沒填時對應的項目回傳「填…後顯示」。
 */
export function liftScience(res, raw, input = {}) {
  if (!res?.ok || res.kind === 'olympic' || !Array.isArray(res.reps)) return { ok: false, reason: '這個動作沒有逐下的數據' };
  const P = LIFT_SCI;
  const exercise = res.exercise;
  const fps = res.quality?.fps ?? res.kin?.fps;
  const plateM = input.plateM ?? raw?.settings?.plateM ?? 0.45;
  const load = Number(input.loadKg) > 0 ? Number(input.loadKg) : null;
  const bm = Number(input.bodyMassKg) > 0 ? Number(input.bodyMassKg) : null;
  const bar = res.scaleSource === 'plate' && res.hasBar;
  const velRel = fps >= 28 ? P.velRelSd : P.velRelSdLowFps;
  const ksSd = P.plateSdM / plateM;
  const noise = bar ? barNoiseM(raw, res) : null;
  const k = res.kin;
  const acc = bar ? powerAccel(res, raw) : null;
  const winA = acc?.win ?? sgWindowFor(k.fps, ((res.module?.smoothSec ?? 0.25)) * 1.4);
  const gV = sgNoiseGain(k.win, 3, 1, k.dt).gain, gA = sgNoiseGain(winA, 3, 2, k.dt).gain;
  const sigV = fin(noise) ? noise * gV : NaN, sigA = fin(noise) ? noise * gA : NaN;
  const peakOk = fin(fps) && fps >= P.peakMinFps;
  const noBar = '要追蹤槓片才算得出功率（這次的速度是用身高估計的）';
  const inMass = { value: load, unit: 'kg', label: '這組重量', digits: 1 };
  const inScale = { value: 1, sd: ksSd, label: `比例尺係數（槓片直徑 ${(plateM * 100).toFixed(0)} ± 1 cm）`, digits: 3 };
  const inVel = { value: 1, sd: velRel, label: '速度係數（每下速度的追蹤誤差）', digits: 3 };

  const reps = res.reps.map(rep => {
    const { v, a, aw } = bar ? concentric(k, acc, rep) : { v: [], a: [], aw: [] };
    const hold = holdSuspect(k, rep);
    const pmFn = ({ m, ks, kv }) => powerStats(v, a, m, ks, kv).mean;
    const ppFn = ({ m, ks, kv }) => powerStats(v, a, m, ks, kv).max;
    const base = { m: { ...inMass, value: load ?? 0 }, ks: inScale, kv: inVel };
    let pMean, pPeak, pSys = null;
    if (!bar) {
      pMean = est(NaN, NaN, { inputs: {}, noValueReason: noBar });
      pPeak = est(NaN, NaN, { inputs: {}, noValueReason: noBar });
    } else {
      const pm = propagate(pmFn, base);
      pMean = est(load ? pm.value : NaN, pm.err, { inputs: { m: inMass, ks: inScale, kv: inVel }, formula: 'P(t) = m·(g + a(t))·v(t)，取向心期每一格的平均', refs: REFS_POWER, note: '只算槓鈴本身的功率，不含身體。速度與加速度來自槓片追蹤（Savitzky–Golay 平滑後微分）；比例尺差 1 cm 約差 2 %。' });
      const st = powerStats(v, a, load ?? 0);
      const vp = v[st.iMax], ap = a[st.iMax];
      // 另外兩項（用平方和合併）：位置雜訊經微分放大的隨機誤差；平滑的敏感度（換成 1.4 倍寬的加速度視窗時峰值差多少）
      const smoothSens = load ? Math.abs(st.max - powerStats(v, aw, load).max) : NaN;
      const extra = fin(sigA) && load ? [load * Math.hypot(vp * sigA, (G + ap) * sigV), smoothSens] : [NaN];
      const pp = propagate(ppFn, base, { extra });
      pPeak = est(load ? pp.value : NaN, fin(extra[0]) ? pp.err : NaN, {
        level: peakOk ? 'estimate' : 'hidden', hiddenReason: `每秒只有 ${fin(fps) ? fps.toFixed(0) : '?'} 格：峰值功率要 60 格以上才顯示`,
        inputs: { m: inMass, ks: inScale, kv: inVel, noise: { value: fin(noise) ? noise * 1000 : null, unit: 'mm', label: '槓片位置的雜訊（由這支影片估計）', digits: 2 } },
        formula: 'P(t) = m·(g + a(t))·v(t) 的最大值；a 是位置的 Savitzky–Golay 二次微分',
        refs: REFS_POWER,
        note: '二次微分會放大雜訊：± 含比例尺、速度、由這支影片的位置雜訊算出的加速度誤差，以及平滑視窗的影響。加速度峰值短於約 0.25 秒時會低估：合成的急轉角剖面低 10–30 %，± 涵蓋不到。',
      });
      if (SYSTEM_POWER[exercise]) {
        const sysFn = ({ m, bm: b, c, ks, kv }) => powerStats(v, a, m + c * b, ks, kv).mean;
        const ps = propagate(sysFn, { m: { ...inMass, value: load ?? 0 }, bm: { value: bm ?? 0, sd: P.bmSdKg }, c: { value: P.sysCoef, sd: P.sysCoefSd }, ks: inScale, kv: inVel });
        pSys = est(load && bm ? ps.value : NaN, ps.err, {
          inputs: { m: inMass, bm: { value: bm, sd: P.bmSdKg, unit: 'kg', label: '體重', digits: 1 }, c: { value: P.sysCoef, sd: P.sysCoefSd, label: '體重係數（暫定）', digits: 2 }, ks: inScale, kv: inVel },
          formula: 'P(t) = (m + 0.9·體重)·(g + a(t))·v(t)，取向心期的平均',
          refs: [...REFS_POWER, '係數 0.9 是暫定值：深蹲時身體大部分的質量和槓鈴一起移動，各研究用的係數不同'],
          note: '含體重，係數暫定。假設身體和槓鈴以相同的速度移動。',
        });
      }
    }
    // 可能含停頓的那一下：平均功率不給數字（± 只涵蓋追蹤雜訊，涵蓋不到切分多算的時間）
    const refuse = (e) => { if (!e || !hold.flag || e.level === 'hidden' || !e.show) return e; return { ...e, show: false, reason: HOLD_TEXT }; };
    const pPeakRaw = pPeak;
    return { index: rep.index, hold, pMean: refuse(gated(LIFT_GATES, 'pMean', pMean)), pPeak: gated(LIFT_GATES, 'pPeak', pPeak), pPeakRaw, pSys: pSys ? refuse(gated(LIFT_GATES, 'pSys', pSys)) : null };
  });
  const holdReps = reps.filter(r => r.hold.flag).map(r => r.index);

  const sum = res.summary;
  const bestRep = sum ? sum.bestRep : null;
  const v1rm = Number(input.v1rm) > 0 ? Number(input.v1rm) : res.module?.v1rm;
  const v1rmSd = Number(input.v1rmSd) >= 0 && input.v1rmSd !== '' && input.v1rmSd != null ? Number(input.v1rmSd) : P.v1rmSd;
  let rir = res.reps.length ? rirEstimate(res.reps, v1rm, v1rmSd) : null;
  // 有幾下可能含停頓時，組內的速度趨勢不可靠：RIR 不給
  if (rir?.ok && holdReps.length) { const reason = `第 ${holdReps.join('、')} 下可能含停頓，速度數字可能偏低`; rir = { ok: false, pause: true, reason, e: est(NaN, NaN, { level: 'hidden', hiddenReason: reason }) }; }
  if (rir) rir.e = gated(LIFT_GATES, 'rir', rir.e);
  const vlThr = Number(input.vlThresholdPct) > 0 ? Number(input.vlThresholdPct) : P.vlThresholdPct;
  const loss = sum ? Math.max(0, sum.lossFromBestPct) : null;
  return {
    ok: true, exercise, fps, bar, noise, sigV, sigA, peakOk, load, bodyMassKg: bm, v1rm, v1rmSd,
    reps, holdReps,
    set: {
      bestRep,
      best: bestRep ? reps[bestRep - 1] : null,
      vl: { pct: loss, level: LIFT_GATES.vl },
      vlMarks: vlMarks(res.reps),
      vlThresholdPct: vlThr,
      overThreshold: sum ? sum.pctOfBest.map(p => p < 100 - vlThr) : [],   // 和既有的長條顏色相同：比最快的一下慢超過門檻（預設 20 %：低於最快的 80 %）
      rir,
      tut: tutOf(res.reps),
    },
  };
}

/** CSV 的運科欄位（每一下）：只放閘門不是 hidden、而且顯示得出來的數字；顯示不出來的留空。 */
export function scienceCsv(sci) {
  if (!sci?.ok) return null;
  const hasSys = !!SYSTEM_POWER[sci.exercise];
  const peakShown = sci.reps.some(r => r.pPeak.level !== 'hidden');
  // 體重欄只在有用到體重的項目（系統功率）時才放
  const header = ['mean_power_w', 'mean_power_err_w', ...(peakShown ? ['peak_power_w', 'peak_power_err_w'] : []), ...(hasSys ? ['system_power_w', 'system_power_err_w'] : []), 'tut_s', 'possible_pause', ...(hasSys ? ['body_mass_kg'] : [])];
  const f = (e, d = 0) => (e && e.show && e.level !== 'hidden' && fin(e.value) ? e.value.toFixed(d) : '');
  const fe = (e, d = 0) => (e && e.show && e.level === 'estimate' && fin(e.err) ? e.err.toFixed(d) : '');
  const rows = sci.reps.map((r, i) => [f(r.pMean), fe(r.pMean), ...(peakShown ? [f(r.pPeak), fe(r.pPeak)] : []), ...(hasSys ? [f(r.pSys), fe(r.pSys)] : []), sci.set.tut.per[i].total.toFixed(2), r.hold.flag ? 1 : 0, ...(hasSys ? [sci.bodyMassKg != null ? String(sci.bodyMassKg) : ''] : [])]);
  const info = [];
  const rir = sci.set.rir;
  if (rir?.ok && rir.e.show && rir.e.level !== 'hidden') info.push(`# reps_in_reserve_estimate,${rir.e.value}`, `# reps_in_reserve_err,${rir.e.err.toFixed(1)}`);
  for (const m of sci.set.vlMarks) info.push(`# velocity_loss_${m.pct}pct_at_rep,${m.rep ?? ''}`);
  return { header, rows, info };
}
