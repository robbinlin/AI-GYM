// 外部負荷的誤差模型（docs/SPORTS_SCIENCE_SPEC.md B.4、B.5）：場地球類共用的部分（羽球的複本）。純計算，不碰 DOM，Node 可測。
// 排球與羽球各放一份逐字相同的複本（js/sports/volleyball/load-core.js、js/sports/badminton/load-core.js；運動之間不能互相 import），
// tests/unit/badminton-load.test.mjs 檢查兩份除了檔頭第一行以外逐字相同；之後請平台搬到 js/sports/shared/（docs/volleyball/PLATFORM_REQUESTS.md）。
//
// 計算本身全部用 js/sports/shared/external-load.js（0.4 秒低通、0.3 m/s 不計、速度區間、高速移動）。這裡只加「± 怎麼來」：
//   距離 D 的 1 個標準差 = √( 比例尺項² ＋ 雜訊項² ＋ 平滑項² ＋ 取樣項² )
//     比例尺項：把整條軌跡依自己的中心放大 k 倍重算距離，k = 1 ± σk（σk：校正的相對比例尺誤差，由各運動依相機算），
//               用 estimate.js 的 propagate 取上下各一個標準差的差的一半（步長＝σk）。
//     雜訊項：  同樣的取樣時刻、同樣的位置雜訊（noiseOf：externalLoad 自己估的 noise；取樣太稀時改用二次差分）、但「站著不動」的人會被算出多少距離（固定種子的模擬，3 次平均）。
//               位置雜訊只會讓距離變多，這一項是偏高的幅度，當成 1 個標準差併進去（不從數字裡扣掉）。
//     平滑項：  0.4 秒低通會把很快的折返削掉一點（偏低）。窗寬加倍再算一次：(D(w) − D(2w)) ÷ 3（削掉的量和窗寬的平方成正比時的外推）。
//     取樣項：  取樣稀時相鄰兩點的直線會抄捷徑（上游追蹤器的平滑也是，平滑項看不到）：每隔一點取樣再算一次，|D(dt) − D(2dt)|。
//   雜訊用 noiseOf 估（二次差分，間隔拉長到約 0.27 秒，對相鄰格相關的雜訊也估得到；相關係數用一階自迴歸近似，相關 > 0.5 的球員由各運動降成信心低）。
//   估不到雜訊（樣本太少）時雜訊項是 NaN，± 也是 NaN，不會當成沒有雜訊。
//   高速移動次數的 1 個標準差 = max( 1, √( 速度門檻項² ＋ 時間項² ＋ 削峰項² ) )
//     速度門檻項：速度乘 m = 1 ± σm（σm² = σk² + (σv / 門檻)²；σv＝雜訊造成的速度誤差 √2·noise／(√每窗樣本數·smoothSec)），次數上下的差的一半。
//     時間項：  「持續 ≥ minSec」的 minSec 前後各差一個取樣間隔，次數上下的差的一半（剛好卡在門檻上的那幾次）。
//     削峰項：  兩次低通會削掉速度的峰值，剛好超過門檻的那幾次會不見：窗寬減半再數一次，兩者的差。最少 ±1 次（計數的解析度）。
//   速度區間：每一區的時間與距離同樣做比例尺項（距離另外分攤雜訊項，依該區占總距離的比例）。
import { externalLoad, splitRuns, LOAD_DEFAULTS } from '../shared/external-load.js';
import { propagate } from '../shared/estimate.js';
import { rng } from '../shared/rng.js';

export const BIAS_RUNS = 3;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };

/** 有效樣本（t、x、y 都是數字）。 */
export const validSamples = (s) => (s || []).filter(p => p && fin(p.t) && fin(p.x) && fin(p.y));

/** 依整條軌跡的中心放大 k 倍（比例尺誤差的模擬）。缺的樣本照樣保留（讓 externalLoad 在同一個地方斷開）。 */
export function scaleSamples(samples, k) {
  const v = validSamples(samples);
  if (!v.length) return samples || [];
  const cx = v.reduce((a, p) => a + p.x, 0) / v.length, cy = v.reduce((a, p) => a + p.y, 0) / v.length;
  return samples.map(p => (p && fin(p.x) && fin(p.y) ? { ...p, x: cx + (p.x - cx) * k, y: cy + (p.y - cy) * k } : p));
}

/** 相鄰樣本的取樣間隔（中位數，秒）。 */
export function sampleDt(samples) {
  const runs = splitRuns(samples);
  const d = [];
  for (const r of runs) for (let i = 1; i < r.length; i++) d.push(r[i].t - r[i - 1].t);
  return median(d);
}

/** 間隔 k 個樣本的二次差分 x[i+k] − 2x[i] + x[i−k]（同一段、間隔均勻的才算）。 */
function secondDiffs(samples, k, dt) {
  const d2 = [];
  for (const r of splitRuns(samples)) {
    for (let i = k; i + k < r.length; i++) {
      const a = r[i].t - r[i - k].t, b = r[i + k].t - r[i].t;
      if (Math.abs(a - b) > 0.25 * dt * k) continue;
      d2.push(r[i + k].x - 2 * r[i].x + r[i - k].x, r[i + k].y - 2 * r[i].y + r[i - k].y);
    }
  }
  return d2;
}
const madSigma = (d2) => { const md = median(d2); return 1.4826 * median(d2.map(v => Math.abs(v - md))) / Math.sqrt(6); };
/** 二次差分的最長間隔（秒）：再長，移動本身就會讓二次差分變大（0.27 秒時約 0.03 m、0.4 秒時約 0.09 m）。 */
export const NOISE_MAX_LAG = 0.2;
/** 雜訊小於這個（公尺）時不估相關係數（移動本身的二次差分就有這麼大，比值沒有意義；雜訊這麼小對距離也沒有影響）。 */
export const RHO_MIN_SIGMA = 0.03;
/** 相鄰樣本的雜訊相關係數超過這個時，球員降成信心低（± 的模型是一階自迴歸，只是近似）。 */
export const RHO_LOW = 0.5;

/**
 * 位置雜訊的估計值 { sigma, rho }（rho＝相鄰樣本之間雜訊的相關係數，一階自迴歸的近似），估不到時回傳 null。
 *   - 二次差分 x[i+k] − 2x[i] + x[i−k] 的 MAD × 1.4826 ÷ √6，間隔 k＝1、2、4 個樣本（k × 取樣間隔 ≤ NOISE_MAX_LAG；k＝1 一定算）取最大的：
 *     偵測框常常「偏 20 cm 偏個半秒」，相鄰格的誤差是相關的，只看相鄰格（k＝1）會低估；拉長間隔才看得到。
 *   - 取樣夠密時再和 externalLoad 自己的估計（原始位置減 smoothSec 移動平均的殘差）取大的。
 *   - rho：一階自迴歸時 Var(d2_k) = σ²(6 − 8ρ^k + 2ρ^{2k})；用 k＝1 與最大的比值解 ρ（把它當成已經不相關，所以 ρ 會低估）。雜訊 < RHO_MIN_SIGMA 時 ρ 記 0。
 *   - 取樣太稀（間隔超過 smoothSec 的一半，例如羽球的 match.track 約每 0.24 秒一筆）而二次差分少於 10 個：回傳 null（不當成沒有雜訊）。
 *   移動本身也會讓二次差分變大，所以這個估計偏大（± 只會變寬）。
 */
export function noiseOf(samples, L, smoothSec = LOAD_DEFAULTS.smoothSec) {
  const dt = sampleDt(samples);
  const sparse = !(dt > 0) || dt > smoothSec / 2 + 1e-9;
  const base = !sparse && fin(L?.noise) ? L.noise : null;
  if (!(dt > 0)) return null;
  const lags = [1, 2, 4].filter(k => k === 1 || k * dt <= NOISE_MAX_LAG + 1e-9);
  const sig = [];
  for (const k of lags) { const d2 = secondDiffs(samples, k, dt); if (d2.length >= 10) sig.push(madSigma(d2)); }
  if (!sig.length) return base != null ? { sigma: base, rho: 0 } : null;
  const s1 = sig[0], sMax = Math.max(...sig);
  let rho = 0;
  if (sig.length > 1 && sMax >= RHO_MIN_SIGMA) {
    const r = Math.min(1, (s1 / sMax) ** 2);
    rho = Math.max(0, Math.min(0.99, (8 - Math.sqrt(Math.max(0, 64 - 8 * (6 - 6 * r)))) / 4));
  }
  return { sigma: Math.max(sMax, base ?? 0), rho };
}

/** Box–Muller 常態亂數（固定種子）。 */
function normal(R) { let u = 0; while (u <= 1e-12) u = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * R()); }

/**
 * 雜訊項：同樣的取樣時刻（含斷開的地方）、位置雜訊 σ、相鄰樣本相關 rho（一階自迴歸）、但站著不動的人，會被算出多少距離（BIAS_RUNS 次平均，固定種子）。
 * σ 不是正數或沒有樣本時回傳 0。
 */
export function stillBias(samples, sigma, opts = {}, rho = 0) {
  if (!(sigma > 0)) return 0;
  const base = (samples || []).filter(p => p && fin(p.t));
  if (base.length < 2) return 0;
  let sum = 0;
  for (let k = 0; k < BIAS_RUNS; k++) {
    const R = rng(9973 * (k + 1) + base.length);
    const c = Math.sqrt(1 - rho * rho);
    let ex = sigma * normal(R), ey = sigma * normal(R);
    const still = base.map(p => { if (!(fin(p.x) && fin(p.y))) return { t: p.t, x: null, y: null }; const q = { t: p.t, x: ex, y: ey }; ex = rho * ex + sigma * c * normal(R); ey = rho * ey + sigma * c * normal(R); return q; });
    sum += externalLoad(still, opts).distance;
  }
  return sum / BIAS_RUNS;
}

/** 速度、門檻、持續時間各自改一點之後的次數：用 propagate 取上下各一個標準差的差的一半（步長＝標準差，次數不是連續函數）。 */
function countSpread(fn, sd) {
  if (!(sd > 0)) return 0;
  return propagate(({ u }) => fn(u), { u: { value: 1, sd } }, { rel: sd }).err;
}

/**
 * 一位球員（或一段時間）的外部負荷與誤差。samples：[{ t, x, y }]（公尺）；o：{ sigmaK（相對比例尺誤差）, opts（externalLoad 的參數）}。
 * 回傳 {
 *   L（externalLoad 的原始輸出）, noise（noiseOf）, flags（externalLoad 的，再依 noiseOf 補 'noisy'）, time,
 *   distance: { value, err, scale, bias }, hsr: { value, err, thr, timing }, zones: [{ from, to, time: { value, err }, distance: { value, err } }],
 *   sigmaK, sigmaV, dt
 * }。σk 不是數字時 err 是 NaN（介面據此顯示缺什麼）。
 */
export function loadWithError(samples, o = {}) {
  const opts = o.opts || {};
  const sigmaK = fin(o.sigmaK) ? Math.abs(o.sigmaK) : NaN;
  const L = externalLoad(samples, opts);
  const smoothSec = opts.smoothSec ?? LOAD_DEFAULTS.smoothSec;
  const hsr = { ...LOAD_DEFAULTS.hsr, ...(fin(opts.hsr) ? { speed: opts.hsr } : opts.hsr || {}) };
  const dt = sampleDt(samples);
  const nz = noiseOf(samples, L, smoothSec);
  // 估不到雜訊（樣本太少）時不當成沒有雜訊：雜訊項是 NaN，± 跟著是 NaN（介面寫「算不出誤差範圍」）
  const noise = nz ? nz.sigma : NaN, rho = nz ? nz.rho : NaN;
  const flags = L.flags.slice();
  if (fin(noise) && noise > 0.15 && !flags.includes('noisy')) flags.push('noisy');
  if (fin(rho) && rho > RHO_LOW) flags.push('correlated');
  if (!nz && L.n >= 2) flags.push('noNoise');
  const bias = fin(noise) ? stillBias(samples, noise, opts, rho) : NaN;
  // 距離：比例尺項（propagate，步長＝σk）＋雜訊項
  const scaleErr = fin(sigmaK) ? (sigmaK > 0 ? propagate(({ k }) => externalLoad(scaleSamples(samples, k), opts).distance, { k: { value: 1, sd: sigmaK } }, { rel: sigmaK }).err : 0) : NaN;
  // 平滑項：低通會把折返的距離削掉一點（削掉的量大約和窗寬的平方成正比）。用 2 倍窗寬再算一次，(D(w) − D(2w)) ÷ 3 是窗寬 w 時少算的估計
  const smooth = Math.abs(L.distance - externalLoad(samples, { ...opts, smoothSec: 2 * smoothSec }).distance) / 3;
  // 取樣項：取樣越稀，相鄰兩點的直線越會抄捷徑（上游追蹤器的平滑也一樣，平滑項看不到）。每隔一點取樣再算一次，|D(dt) − D(2dt)| 當成少算的幅度
  // 間隔加倍之後，原本斷開的門檻（maxGap）也要加倍：否則少一筆觀測就在那裡切斷，切斷處的距離會被當成「取樣少算」
  const sampling = Math.abs(L.distance - externalLoad(decimate(samples), { ...opts, maxGap: 2 * (opts.maxGap ?? LOAD_DEFAULTS.maxGap) }).distance);
  const distance = { value: L.distance, err: Math.hypot(scaleErr, bias, smooth, sampling), scale: scaleErr, bias, smooth, sampling };
  const base = { L, noise: fin(noise) ? noise : null, rho: fin(rho) ? rho : null, flags, time: L.time, dt, sigmaK, distance };
  if (o.only === 'distance') return base;
  // 速度區間：比例尺上下各一個標準差重算
  let Lp = null, Lm = null;
  if (fin(sigmaK) && sigmaK > 0) { Lp = externalLoad(scaleSamples(samples, 1 + sigmaK), opts); Lm = externalLoad(scaleSamples(samples, 1 - sigmaK), opts); }
  const zones = L.zones.map((z, i) => {
    const tErr = Lp ? Math.abs(Lp.zones[i].time - Lm.zones[i].time) / 2 : (fin(sigmaK) ? 0 : NaN);
    const dS = Lp ? Math.abs(Lp.zones[i].distance - Lm.zones[i].distance) / 2 : (fin(sigmaK) ? 0 : NaN);
    const share = L.distance > 0 ? z.distance / L.distance : 0;
    return { from: z.from, to: z.to, time: { value: z.time, err: tErr }, distance: { value: z.distance, err: Math.hypot(dS, bias * share, smooth * share, sampling * share) } };
  });
  // 高速移動：速度門檻（比例尺＋雜訊造成的速度誤差）、持續時間（一個取樣間隔）、低通削掉的峰值（窗寬減半再數一次）；最少 ±1 次（計數的解析度）
  const kWin = dt > 0 ? Math.max(1, smoothSec / dt) : 1;
  const sigmaV = fin(noise) ? Math.SQRT2 * noise / (Math.sqrt(kWin) * smoothSec) : NaN;
  const sigmaM = fin(sigmaK) && fin(sigmaV) ? Math.hypot(sigmaK, sigmaV / hsr.speed) : NaN;
  const count = (h, extra = {}) => externalLoad(samples, { ...opts, ...extra, hsr: { ...hsr, ...h } }).hsrCount;
  const thrErr = fin(sigmaM) ? countSpread((u) => count({ speed: hsr.speed / u }), sigmaM) : NaN;
  const timing = dt > 0 ? countSpread((u) => count({ minSec: hsr.minSec * u }), dt / hsr.minSec) : 0;
  const atten = Math.abs(count({}, { smoothSec: smoothSec / 2 }) - L.hsrCount);
  const hErr = fin(thrErr) ? Math.max(HSR_ERR_FLOOR, Math.hypot(thrErr, timing, atten)) : NaN;
  return { ...base, sigmaV, zones, hsr: { value: L.hsrCount, err: hErr, thr: thrErr, timing, atten } };
}

/** 高速移動次數的 ± 下限（次）：計數的解析度，估計值不會寫成「± 0」。 */
export const HSR_ERR_FLOOR = 1;
/** 每隔一點取一個（每一段各自從第一點開始）。 */
export function decimate(samples) {
  const out = [];
  let k = 0;
  for (const p of samples || []) {
    if (!p || !fin(p.x) || !fin(p.y)) { out.push(p); k = 0; continue; }
    if (k % 2 === 0) out.push(p);
    k++;
  }
  return out;
}

/**
 * 加總（同一台相機的多位球員）：比例尺誤差是同一個相機來的（完全相關，直接相加）、平滑項與取樣項也是同一個方向的偏差（直接相加），雜訊項彼此獨立（平方和）。
 * items：loadWithError 的結果陣列。回傳 { value, err, n }。
 */
export function sumDistance(items) {
  let v = 0, sc = 0, b2 = 0, sm = 0;
  for (const it of items) { v += it.distance.value; sc += it.distance.scale; b2 += it.distance.bias ** 2; sm += (it.distance.smooth || 0) + (it.distance.sampling || 0); }
  return { value: v, err: Math.hypot(sc, Math.sqrt(b2), sm), n: items.length };
}
