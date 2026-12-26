// 外部負荷（docs/SPORTS_SCIENCE_SPEC.md B.4、B.5、B.6、C.2；D.0）。平台共用的純計算模組：不碰 DOM、不 import 任何東西，Node 可測。
// 輸入是球員在地面上的軌跡（公尺），由各運動自己的追蹤產生；這裡不認識任何運動的資料結構。
// badminton/stats.js 的 movementStats 不改（羽球的舊輸出保持不變），新的外部負荷一律用這裡。
//
//   externalLoad(samples, { smoothSec, deadband, zones, hsr, accel, maxGap })
//     samples：[{ t（秒）, x, y（公尺）, conf? }]；x 或 y 是 null 的樣本＝缺（軌跡在那裡斷開）
//     → { distance, time, zones:[{ from, to, time, distance }], hsrCount, accelCount, decelCount, noise, flags, runs, n, peakSpeed }
//   temporalLoad(rallies, { maxRest }) → { work, rest, ratio, effectiveShare, density, n, untimed, durations, rests, span, longBreaks }
//   pairSpacing(a, b, { wide, maxDt, both }) → 兩條軌跡（同隊兩人）的間距統計
//   coverArea(samples, { p }) → 位置的 95 % 橢圓面積（平方公尺）
//
// 做法（規格 B.4 的 dist、zones、hsr、accel）：
//   1. 依時間排序；缺的樣本或相鄰樣本間隔 > maxGap（預設 0.5 秒）處切開，每一段各自算。
//   2. 位置做 smoothSec（預設 0.4 秒）的置中移動平均（低通）。
//   3. 速度＝平滑後位置在 smoothSec 時間窗兩端的差 ÷ 時間（再一次低通，只用來判斷「有沒有在動」、速度區間、高速與加減速）。
//   4. 距離＝平滑後位置相鄰樣本之間的位移，只加「速度 ≥ deadband（預設 0.3 m/s）」的那幾步（去掉站著時的抖動）。
//   5. 速度區間：每一步的時間與距離依那一步的速度歸到區間（門檻預設 1.0、2.5、4.0 m/s，暫定）。
//   6. 高速移動：速度 ≥ hsr.speed（預設 4.0 m/s）持續 ≥ hsr.minSec（0.3 秒）算一次；中間掉到門檻下不超過 bridgeSec（0.15 秒）不切斷。
//   7. 加減速：速度對時間微分（同樣用 smoothSec 的時間窗），a ≥ accel.thr（預設 2.5 m/s²）持續 ≥ accel.minSec（0.3 秒）算一次加速，
//      ≤ −thr 算一次減速。位置雜訊估計值（noise）> accel.maxNoise（預設 0.15 m）時不算，accelCount／decelCount 是 null、flags 有 'accelNoisy'。
//   noise：原始位置減平滑位置的殘差，用 MAD 估標準差（扣掉移動平均本身吸收的部分）。

export const LOAD_DEFAULTS = {
  smoothSec: 0.4,
  deadband: 0.3,
  zones: [1.0, 2.5, 4.0],
  hsr: { speed: 4.0, minSec: 0.3, bridgeSec: 0.15 },
  accel: { thr: 2.5, minSec: 0.3, maxNoise: 0.15, bridgeSec: 0.15 },
  maxGap: 0.5,
};
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
const quantile = (a, q) => { const b = a.filter(fin).slice().sort((p, r) => p - r); if (!b.length) return null; const x = (b.length - 1) * q, i = Math.floor(x), f = x - i; return i + 1 < b.length ? b[i] + (b[i + 1] - b[i]) * f : b[i]; };

/** 依時間排序並切成連續的段落（缺的樣本、間隔 > maxGap 都切開）。 */
export function splitRuns(samples, maxGap = LOAD_DEFAULTS.maxGap) {
  const s = (samples || []).filter(p => p && fin(p.t)).slice().sort((a, b) => a.t - b.t);
  const runs = [];
  let cur = [];
  for (const p of s) {
    const ok = fin(p.x) && fin(p.y);
    if (!ok) { if (cur.length) runs.push(cur); cur = []; continue; }
    if (cur.length && p.t - cur[cur.length - 1].t > maxGap) { runs.push(cur); cur = []; }
    if (cur.length && p.t <= cur[cur.length - 1].t) continue;   // 同一個時刻的重複樣本
    cur.push(p);
  }
  if (cur.length) runs.push(cur);
  return runs;
}

/** 置中移動平均（時間窗 win 秒；兩端只用得到的樣本）。回傳 [{ t, x, y }]。 */
export function smoothRun(run, win) {
  const n = run.length, half = win / 2, out = new Array(n);
  let lo = 0, hi = -1, sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const t = run[i].t;
    while (hi + 1 < n && run[hi + 1].t <= t + half + 1e-9) { hi++; sx += run[hi].x; sy += run[hi].y; }
    while (run[lo].t < t - half - 1e-9) { sx -= run[lo].x; sy -= run[lo].y; lo++; }
    const c = hi - lo + 1;
    out[i] = { t, x: sx / c, y: sy / c, k: c };
  }
  return out;
}

/** 在時刻 t 線性內插（t 在範圍外時取端點）。 */
function interp(arr, t, key) {
  const n = arr.length;
  if (t <= arr[0].t) return arr[0][key];
  if (t >= arr[n - 1].t) return arr[n - 1][key];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m].t <= t) lo = m; else hi = m; }
  const a = arr[lo], b = arr[hi], u = (t - a.t) / (b.t - a.t);
  return a[key] + (b[key] - a[key]) * u;
}

/** 時間窗 win 的中央差分（窗在段落兩端時縮短、改成單邊）。key：要微分的欄位；回傳每一個樣本的導數。 */
function windowDeriv(arr, win, keys) {
  const n = arr.length, t0 = arr[0].t, t1 = arr[n - 1].t;
  return arr.map(p => {
    const a = Math.max(t0, p.t - win / 2), b = Math.min(t1, p.t + win / 2);
    if (!(b > a)) return keys.map(() => 0);
    return keys.map(k => (interp(arr, b, k) - interp(arr, a, k)) / (b - a));
  });
}

/**
 * 一段之內「≥ thr 持續 ≥ minSec」的次數。vals、ts 同長度；sign＝+1 比 ≥ thr，−1 比 ≤ −thr。
 * 中間短暫掉到門檻以下（不超過 bridge 秒）不切斷（雜訊讓一次動作被切成兩段太短的而漏算）。
 */
export function countBouts(ts, vals, thr, minSec, sign = 1, bridge = 0) {
  let n = 0, start = null, last = null;
  const close = () => { if (start != null && last - start >= minSec - 1e-9) n++; start = null; };
  for (let i = 0; i < ts.length; i++) {
    const on = sign > 0 ? vals[i] >= thr : vals[i] <= -thr;
    if (on) { if (start == null) start = ts[i]; last = ts[i]; } else if (start != null && ts[i] - last > bridge + 1e-9) close();
  }
  close();
  return n;
}

const normHsr = (h) => (fin(h) ? { ...LOAD_DEFAULTS.hsr, speed: h } : { ...LOAD_DEFAULTS.hsr, ...(h || {}) });
const normAccel = (a) => (fin(a) ? { ...LOAD_DEFAULTS.accel, thr: a } : { ...LOAD_DEFAULTS.accel, ...(a || {}) });

/** 外部負荷。見檔頭。 */
export function externalLoad(samples, opts = {}) {
  const o = { ...LOAD_DEFAULTS, ...opts };
  const H = normHsr(opts.hsr), A = normAccel(opts.accel);
  const edges = (o.zones || []).filter(fin).slice().sort((a, b) => a - b);
  const zones = [0, ...edges].map((from, i) => ({ from, to: i < edges.length ? edges[i] : Infinity, time: 0, distance: 0 }));
  const zoneOf = (v) => { let k = 0; while (k < edges.length && v >= edges[k]) k++; return k; };
  const runs = splitRuns(samples, o.maxGap);
  let distance = 0, time = 0, hsrCount = 0, accelCount = 0, decelCount = 0, peakSpeed = 0, n = 0;
  const resid = [];
  let wK = 0, wN = 0;
  const flags = [];
  for (const run of runs) {
    n += run.length;
    if (run.length < 2) continue;
    const sm = smoothRun(run, o.smoothSec);
    for (let i = 0; i < run.length; i++) { resid.push(run[i].x - sm[i].x, run[i].y - sm[i].y); wK += sm[i].k; wN++; }
    const vel = windowDeriv(sm, o.smoothSec, ['x', 'y']);
    const sp = vel.map(([vx, vy]) => Math.hypot(vx, vy));
    const ts = sm.map(p => p.t);
    for (let i = 1; i < sm.length; i++) {
      const dt = sm[i].t - sm[i - 1].t;
      const v = (sp[i] + sp[i - 1]) / 2;
      const step = Math.hypot(sm[i].x - sm[i - 1].x, sm[i].y - sm[i - 1].y);
      const z = zones[zoneOf(v)];
      time += dt; z.time += dt;
      if (v >= o.deadband) { distance += step; z.distance += step; }
    }
    for (const v of sp) if (v > peakSpeed) peakSpeed = v;
    hsrCount += countBouts(ts, sp, H.speed, H.minSec, 1, H.bridgeSec);
    const spArr = sm.map((p, i) => ({ t: p.t, s: sp[i] }));
    const acc = windowDeriv(spArr, o.smoothSec, ['s']).map(a => a[0]);
    accelCount += countBouts(ts, acc, A.thr, A.minSec, 1, A.bridgeSec);
    decelCount += countBouts(ts, acc, A.thr, A.minSec, -1, A.bridgeSec);
  }
  // 位置雜訊：殘差的 MAD（x、y 合在一起）；移動平均用了 k 個樣本時，白雜訊的殘差變異數是 σ²(1 − 1/k)
  let noise = null;
  if (resid.length >= 10) {
    const md = median(resid);
    const mad = median(resid.map(r => Math.abs(r - md)));
    const kBar = wN ? wK / wN : 1;
    noise = (1.4826 * mad) / Math.sqrt(Math.max(1e-6, 1 - 1 / Math.max(1, kBar)));
  }
  if (!runs.some(r => r.length >= 2)) flags.push('noData');
  if (runs.length > 1) flags.push('gaps');
  const accelNoisy = noise == null || noise > A.maxNoise;
  if (accelNoisy) flags.push('accelNoisy');
  if (noise != null && noise > 0.15) flags.push('noisy');
  return {
    distance, time, zones, hsrCount,
    accelCount: accelNoisy ? null : accelCount, decelCount: accelNoisy ? null : decelCount,
    noise, flags, runs: runs.length, n, peakSpeed,
  };
}

/**
 * 時間結構（規格 B.4 workRest、B.5、B.6）。rallies：[{ tStart, tEnd }]，依比賽順序；沒有時間（任一端不是數字、或 tEnd ≤ tStart）的回合不算，
 * 也不會被當成 0 秒；它前後兩個回合之間的休息也不算（中間隔著一個不知道多長的回合）。
 * o.maxRest：休息超過這麼久（秒，例如局間）不算進休息，記在 longBreaks。
 * 回傳 { n, untimed, work, rest, ratio（work／rest）, effectiveShare（work ÷ 第一回合開始到最後回合結束）, density（回合數／分鐘）,
 *        span, durations, rests, longBreaks, meanRally, meanRest }。算不出來的欄位是 null。
 */
export function temporalLoad(rallies, o = {}) {
  const maxRest = fin(o.maxRest) ? o.maxRest : Infinity;
  const list = (rallies || []).map(r => (r && fin(r.tStart) && fin(r.tEnd) && r.tEnd > r.tStart ? { tStart: r.tStart, tEnd: r.tEnd } : null));
  const timed = list.filter(Boolean);
  const durations = timed.map(r => r.tEnd - r.tStart);
  const rests = [], longBreaks = [];
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    if (!a || !b) continue;
    const g = b.tStart - a.tEnd;
    if (!(g >= 0)) continue;   // 重疊或順序亂掉的：不算
    if (g > maxRest) longBreaks.push(g); else rests.push(g);
  }
  const work = durations.reduce((s, d) => s + d, 0);
  const rest = rests.reduce((s, d) => s + d, 0);
  const span = timed.length ? Math.max(...timed.map(r => r.tEnd)) - Math.min(...timed.map(r => r.tStart)) - longBreaks.reduce((s, d) => s + d, 0) : 0;
  return {
    n: timed.length, untimed: list.length - timed.length,
    work, rest, ratio: rests.length && rest > 0 ? work / rest : null,
    effectiveShare: span > 0 ? work / span : null,
    density: span > 0 ? timed.length / (span / 60) : null,
    span, durations, rests, longBreaks,
    meanRally: durations.length ? work / durations.length : null,
    meanRest: rests.length ? rest / rests.length : null,
  };
}

/** 軌跡在時刻 t 的位置（相鄰樣本內插；離最近的樣本超過 maxDt 回傳 null）。arr 已依時間排序。 */
function posAt(arr, t, maxDt) {
  const n = arr.length;
  if (!n) return null;
  let lo = 0, hi = n - 1;
  if (t <= arr[0].t) return arr[0].t - t <= maxDt ? arr[0] : null;
  if (t >= arr[hi].t) return t - arr[hi].t <= maxDt ? arr[hi] : null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m].t <= t) lo = m; else hi = m; }
  const a = arr[lo], b = arr[hi];
  if (b.t - a.t > 2 * maxDt) { const near = t - a.t <= b.t - t ? a : b; return Math.abs(near.t - t) <= maxDt ? near : null; }
  const u = (t - a.t) / (b.t - a.t);
  return { t, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}
const stats3 = (v) => ({ median: median(v), p10: quantile(v, 0.1), p90: quantile(v, 0.9) });

/**
 * 同隊兩人的間距（規格 B.5 partnerGap、C.2 搭檔間距）。a、b：[{ t, x, y }]（同一個座標系，x 橫向、y 縱向）。
 * 以 a 的時刻為準，b 內插（離 b 的樣本超過 maxDt＝0.1 秒的時刻不算）。
 * o.wide：間距大於這個（公尺，預設 3.5，暫定）的時間比例；o.both(pa, pb)：另外算「兩人同時符合條件」的時間比例（例如一起上網）。
 * 回傳 { n, dist:{median,p10,p90}, lateral, depth（|Δx|、|Δy|）, frontBack（縱向差 > 橫向差的比例）, sideBySide, wideShare, bothShare }。
 */
export function pairSpacing(a, b, o = {}) {
  const maxDt = fin(o.maxDt) ? o.maxDt : 0.1, wide = fin(o.wide) ? o.wide : 3.5;
  const A = (a || []).filter(p => p && fin(p.t) && fin(p.x) && fin(p.y)).sort((p, q) => p.t - q.t);
  const B = (b || []).filter(p => p && fin(p.t) && fin(p.x) && fin(p.y)).sort((p, q) => p.t - q.t);
  const d = [], lat = [], dep = [];
  let fb = 0, wideN = 0, bothN = 0;
  for (const pa of A) {
    const pb = posAt(B, pa.t, maxDt);
    if (!pb) continue;
    const dx = Math.abs(pa.x - pb.x), dy = Math.abs(pa.y - pb.y), dd = Math.hypot(dx, dy);
    d.push(dd); lat.push(dx); dep.push(dy);
    if (dy > dx) fb++;
    if (dd > wide) wideN++;
    if (o.both && o.both(pa, pb)) bothN++;
  }
  const n = d.length;
  return {
    n, dist: stats3(d), lateral: stats3(lat), depth: stats3(dep),
    frontBack: n ? fb / n : null, sideBySide: n ? 1 - fb / n : null,
    wideShare: n ? wideN / n : null, bothShare: n && o.both ? bothN / n : null,
  };
}

/**
 * 涵蓋面積（規格 B.5 coverArea）：位置的共變異數橢圓（預設 95 %）面積 π · χ²₂(p) · √det(Σ)。樣本少於 5 個回傳 null。
 * χ²₂(p) ＝ −2 ln(1 − p)（兩個自由度的卡方分布有解析解）。
 */
export function coverArea(samples, o = {}) {
  const p = fin(o.p) ? o.p : 0.95;
  const s = (samples || []).filter(q => q && fin(q.x) && fin(q.y));
  if (s.length < 5) return null;
  const mx = s.reduce((a, q) => a + q.x, 0) / s.length, my = s.reduce((a, q) => a + q.y, 0) / s.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const q of s) { sxx += (q.x - mx) ** 2; syy += (q.y - my) ** 2; sxy += (q.x - mx) * (q.y - my); }
  const k = s.length - 1;
  sxx /= k; syy /= k; sxy /= k;
  const det = Math.max(0, sxx * syy - sxy * sxy);
  return Math.PI * (-2 * Math.log(1 - p)) * Math.sqrt(det);
}
