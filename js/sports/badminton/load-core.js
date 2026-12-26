// 外部負荷的誤差模型（docs/SPORTS_SCIENCE_SPEC.md B.4、B.5）：場地球類共用的部分（羽球的複本）。純計算，不碰 DOM，Node 可測。
// 排球與羽球各放一份逐字相同的複本（js/sports/volleyball/load-core.js、js/sports/badminton/load-core.js；運動之間不能互相 import），
// tests/unit/badminton-load.test.mjs 檢查兩份除了檔頭第一行以外逐字相同；之後請平台搬到 js/sports/shared/（docs/volleyball/PLATFORM_REQUESTS.md）。
//
// 計算本身全部用 js/sports/shared/external-load.js（0.4 秒低通、0.3 m/s 不計、速度區間、高速移動）。這裡只加「± 怎麼來」：
//   距離 D 的 1 個標準差 = √( 比例尺項² ＋ 雜訊項² ＋ 平滑項² )
//     比例尺項：把整條軌跡依自己的中心放大 k 倍重算距離，k = 1 ± σk（σk：校正的相對比例尺誤差，由各運動依相機算），
//               用 estimate.js 的 propagate 取上下各一個標準差的差的一半（步長＝σk）。
//     雜訊項：  同樣的取樣時刻、同樣的位置雜訊（noiseOf：externalLoad 自己估的 noise；取樣太稀時改用二次差分）、但「站著不動」的人會被算出多少距離（固定種子的模擬，3 次平均）。
//               位置雜訊只會讓距離變多，這一項是偏高的幅度，當成 1 個標準差併進去（不從數字裡扣掉）。
//     平滑項：  0.4 秒低通會把很快的折返削掉一點（偏低）。窗寬加倍再算一次：(D(w) − D(2w)) ÷ 3（削掉的量和窗寬的平方成正比時的外推）。
//   高速移動次數的 1 個標準差 = √( 速度門檻項² ＋ 時間項² )
//     速度門檻項：速度乘 m = 1 ± σm（σm² = σk² + (σv / 門檻)²；σv＝雜訊造成的速度誤差 √2·noise／(√每窗樣本數·smoothSec)），次數上下的差的一半。
//     時間項：  「持續 ≥ minSec」的 minSec 前後各差一個取樣間隔，次數上下的差的一半（剛好卡在門檻上的那幾次）。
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

/**
 * 位置雜訊的估計值。externalLoad 自己的估計（原始位置減 smoothSec 移動平均的殘差）需要移動平均的窗裡至少有 3 個樣本；
 * 取樣間隔超過 smoothSec 的一半時（例如羽球的 match.track 約每 0.24 秒一筆、窗裡只有自己一筆）它會回報 0，
 * 這時改用等間隔三點的二次差分：x[i+1] − 2x[i] + x[i−1] 的 MAD × 1.4826 ÷ √6（白雜訊時的標準差）。
 * 移動本身也會讓二次差分變大，所以這個估計偏大（± 只會變寬，不會變窄）。
 */
export function noiseOf(samples, L, smoothSec = LOAD_DEFAULTS.smoothSec) {
  const dt = sampleDt(samples);
  if (!(dt > 0) || dt <= smoothSec / 2 + 1e-9) return fin(L?.noise) ? L.noise : null;
  const d2 = [];
  for (const r of splitRuns(samples)) {
    for (let i = 1; i + 1 < r.length; i++) {
      const a = r[i].t - r[i - 1].t, b = r[i + 1].t - r[i].t;
      if (Math.abs(a - b) > 0.25 * dt) continue;
      d2.push(r[i + 1].x - 2 * r[i].x + r[i - 1].x, r[i + 1].y - 2 * r[i].y + r[i - 1].y);
    }
  }
  if (d2.length < 10) return fin(L?.noise) ? L.noise : null;
  const md = median(d2);
  return 1.4826 * median(d2.map(v => Math.abs(v - md))) / Math.sqrt(6);
}

/** Box–Muller 常態亂數（固定種子）。 */
function normal(R) { let u = 0; while (u <= 1e-12) u = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * R()); }

/**
 * 雜訊項：同樣的取樣時刻（含斷開的地方）、位置雜訊 σ、但站著不動的人，會被算出多少距離（BIAS_RUNS 次平均，固定種子）。
 * σ 不是正數或沒有樣本時回傳 0。
 */
export function stillBias(samples, sigma, opts = {}) {
  if (!(sigma > 0)) return 0;
  const base = (samples || []).filter(p => p && fin(p.t));
  if (base.length < 2) return 0;
  let sum = 0;
  for (let k = 0; k < BIAS_RUNS; k++) {
    const R = rng(9973 * (k + 1) + base.length);
    const still = base.map(p => (fin(p.x) && fin(p.y) ? { t: p.t, x: sigma * normal(R), y: sigma * normal(R) } : { t: p.t, x: null, y: null }));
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
  const noise = fin(nz) ? nz : 0;
  const flags = L.flags.slice();
  if (noise > 0.15 && !flags.includes('noisy')) flags.push('noisy');
  const bias = stillBias(samples, noise, opts);
  // 距離：比例尺項（propagate，步長＝σk）＋雜訊項
  const scaleErr = fin(sigmaK) ? (sigmaK > 0 ? propagate(({ k }) => externalLoad(scaleSamples(samples, k), opts).distance, { k: { value: 1, sd: sigmaK } }, { rel: sigmaK }).err : 0) : NaN;
  // 平滑項：低通會把折返的距離削掉一點（削掉的量大約和窗寬的平方成正比）。用 2 倍窗寬再算一次，(D(w) − D(2w)) ÷ 3 是窗寬 w 時少算的估計
  const smooth = Math.abs(L.distance - externalLoad(samples, { ...opts, smoothSec: 2 * smoothSec }).distance) / 3;
  const distance = { value: L.distance, err: Math.hypot(scaleErr, bias, smooth), scale: scaleErr, bias, smooth };
  // 速度區間：比例尺上下各一個標準差重算
  let Lp = null, Lm = null;
  if (fin(sigmaK) && sigmaK > 0) { Lp = externalLoad(scaleSamples(samples, 1 + sigmaK), opts); Lm = externalLoad(scaleSamples(samples, 1 - sigmaK), opts); }
  const zones = L.zones.map((z, i) => {
    const tErr = Lp ? Math.abs(Lp.zones[i].time - Lm.zones[i].time) / 2 : (fin(sigmaK) ? 0 : NaN);
    const dS = Lp ? Math.abs(Lp.zones[i].distance - Lm.zones[i].distance) / 2 : (fin(sigmaK) ? 0 : NaN);
    const share = L.distance > 0 ? z.distance / L.distance : 0;
    return { from: z.from, to: z.to, time: { value: z.time, err: tErr }, distance: { value: z.distance, err: Math.hypot(dS, bias * share, smooth * share) } };
  });
  // 高速移動：速度門檻（比例尺＋雜訊造成的速度誤差）與持續時間（一個取樣間隔）
  const kWin = dt > 0 ? Math.max(1, smoothSec / dt) : 1;
  const sigmaV = Math.SQRT2 * noise / (Math.sqrt(kWin) * smoothSec);
  const sigmaM = fin(sigmaK) ? Math.hypot(sigmaK, sigmaV / hsr.speed) : NaN;
  const count = (h) => externalLoad(samples, { ...opts, hsr: { ...hsr, ...h } }).hsrCount;
  const thrErr = fin(sigmaM) ? countSpread((u) => count({ speed: hsr.speed / u }), sigmaM) : NaN;
  const timing = dt > 0 ? countSpread((u) => count({ minSec: hsr.minSec * u }), dt / hsr.minSec) : 0;
  return {
    L, noise: fin(nz) ? nz : L.noise, flags, time: L.time, dt, sigmaK, sigmaV,
    distance, zones,
    hsr: { value: L.hsrCount, err: Math.hypot(thrErr, timing), thr: thrErr, timing },
  };
}

/**
 * 加總（同一台相機的多位球員）：比例尺誤差是同一個相機來的（完全相關，直接相加）、平滑項也是同一個方向的偏差（直接相加），雜訊項彼此獨立（平方和）。
 * items：loadWithError 的結果陣列。回傳 { value, err, n }。
 */
export function sumDistance(items) {
  let v = 0, sc = 0, b2 = 0, sm = 0;
  for (const it of items) { v += it.distance.value; sc += it.distance.scale; b2 += it.distance.bias ** 2; sm += it.distance.smooth || 0; }
  return { value: v, err: Math.hypot(sc, Math.sqrt(b2), sm), n: items.length };
}
