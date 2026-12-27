// 跳躍（docs/badminton/SCIENCE_SPEC.md B.3）與起跳功率（B.1 jumpPower）。純計算，不碰 DOM，Node 可測。只算近端球員（遠端一律不算）。
//
// 偵測（detectFlights）：兩腳同時離地。離地判斷不用垂直跳模組的做法（它假設人原地不動），改用校正：
//   每一格把腳踝（與腳跟、腳尖）的影像點，和「該球員地面位置的正上方那條鉛直線」比高度（auto/track-hi.js 的 heightOnVertical）；
//   騰空期間的地面位置用起跳點與落地點線性內插（空中水平速度不變）。
//   1. 候選：每一格用前後 W 格（0.15、0.3、0.5 秒）的腳點連線當地面位置，兩腳的高度都超過門檻（雜訊的 4 倍、至少 3 cm）。
//   2. 邊界：起跳前最後一格、落地後第一格往外推，直到那一格以更外面的點內插時也在地上。
//   3. 離地、落地的瞬間在兩格之間：用空中頭兩格（尾兩格）的高度，加上重力項後是直線，往外推到高度 0（同 js/core/jump.js 的做法）。
// 起跳＝兩腳同時離地 ≥ 0.12 秒、腳的最高點 ≥ 0.10 m（墊步、跑動中的單腳騰空不算）。
// 滯空法：h = g·tf²／8、δh = (g·tf／4)·σ_tf、σ_tf = √2·σ_端；σ_端 ≤ 30 fps 取 1 格、≥ 50 fps 取 0.5 格（中間線性）。
// 幾何法（髖部上升）：騰空中髖中點的最高高度 − 起跳瞬間的髖高；± 由地面位置的深度誤差（相機高度決定放大多少）與關節點抖動傳遞。
// 落地屈膝（bent）：落地瞬間的髖高比起跳瞬間低超過 max(4 cm, 2·√2·σ髖)：滯空法會高估。
//
//   flightSdEnd(fps)、flightHeightEst(tf, fps)、hipRiseEst(e)、jumpHeightOf(e, fps) → { main, flight, hip, method, inconsistent }
//   detectFlights(series, cam, opts) → [{ i, j, tTo, tLand, tf, peakFoot, hipTo, hipLand, hipRise, sdHip, bent }]
//   jumpPowerEst(hEst, bodyMassKg)（Sayers et al. 1999，js/core/jump-science.js 的 sayers）
//   jumpSummary(match, code, o) → 次數、起跳殺球、高度中位數與最高、功率（介面與總結用）
import { est, propagate, gated } from '../shared/estimate.js';
import { sayers, JUMP_SCI } from '../../core/jump-science.js';
import { G } from '../../core/jump.js';
import { GATES } from './gates.js';
import { heightOnVertical, median, mad, ANKLE_Z, MIN_VIS } from './auto/track-hi.js';

export const JUMP_DEFAULTS = {
  minFlight: 0.12,     // 兩腳同時離地至少這麼久
  maxFlight: 0.8,      // 0.8 秒＝重心升高約 78 cm，比這長的不是起跳
  consistency: 0.5,    // 腳的最高點至少是 g·tf²／8 的這個比例
  minRise: 0.10,       // 腳的最高點至少離地這麼高（墊步只有幾公分）
  minThr: 0.03,        // 離地門檻的下限（m）
  noiseK: 3,           // 候選的門檻＝雜訊的幾倍
  edgeK: 2,            // 邊界與內部的門檻＝雜訊的幾倍（至少 2 cm）
  airFrac: 0.75,       // 內部的格子至少這個比例在門檻以上
  bentMin: 0.04,       // 落地屈膝的判斷下限（m）
};
/** 中位數的 ±：≈ 1.25 × 單次的 ± ÷ √N（常態時中位數的標準誤是平均數的 √(π/2) ≈ 1.25 倍）。 */
export const MEDIAN_K = 1.25;
/** 端點誤差的雜訊項倍數：σ_端 ≥ EDGE_NOISE_K × 腳的高度雜訊 ÷ 起跳速度（擬合只用到端點附近幾格，1 倍太樂觀；第 2 輪審查）。 */
export const EDGE_NOISE_K = 2;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const FOOT = { L: [27, 29, 31], R: [28, 30, 32] };
const NOMINAL = { 27: ANKLE_Z, 28: ANKLE_Z, 29: 0.05, 30: 0.05, 31: 0.03, 32: 0.03 };
const visOk = (p) => p && p[2] >= MIN_VIS && fin(p[0]) && fin(p[1]);
const lerpP = (a, b, u) => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });

/** 起跳、落地各一端的時刻誤差（秒，1 個標準差）：≤ 30 fps 取 1 格（遠距離、動態模糊，保守）、≥ 50 fps 取 0.5 格，中間線性。 */
export function flightSdEnd(fps) {
  const frames = fps <= 30 ? 1 : fps >= 50 ? 0.5 : 1 - 0.5 * (fps - 30) / 20;
  return frames / fps;
}
/** 滯空法的高度（公尺）與 ±：h = g·tf²／8；σ_tf = √2·σ_端。 */
export function flightHeightEst(tf, fps, sdEnd = null) {
  // sdEnd：這一跳量到的每一端誤差（雜訊大時比表的值大，見 detectFlights）；沒給用表的值
  const sdTf = Math.SQRT2 * Math.max(flightSdEnd(fps), fin(sdEnd) ? sdEnd : 0);
  const p = propagate(({ tf: x }) => G * x * x / 8, { tf: { value: tf, sd: sdTf } });
  return gated(GATES, 'jumpHeight', est(p.value, p.err, {
    level: 'estimate', inputs: { tf: { value: tf, sd: sdTf, label: '滯空時間（秒）', digits: 3 }, fps: { value: fps, label: '幀率', digits: 0 } },
    formula: 'h = g·tf²／8；± = (g·tf／4)·σ_tf，σ_tf = √2 × 每一端的時刻誤差',
    note: '滯空法假設起跳與落地姿勢相同；殺球落地多半屈膝或單腳先著地，和起跳不同，可能高估。25 fps 的影片低於約 17 cm 的跳躍誤差超過 30 %，只算次數；要到公分等級得用 60 fps 以上。',
    refs: ['Bosco et al. 1983（滯空法）', 'Balsalobre-Fernández et al. 2015（手機高速攝影的效度）'],
    noValueReason: '量不到滯空時間',
  }));
}

/** 一格裡某一隻腳離地的高度：腳踝、腳跟、腳尖各自在地面點 g 正上方的高度，扣掉各點的站立基準，取中位數。 */
function footHeight(cam, lm, foot, g, bias) {
  const hs = [];
  for (const j of FOOT[foot]) if (visOk(lm[j])) hs.push(heightOnVertical(cam, g.x, g.y, lm[j][1]) - NOMINAL[j] - (bias[j] || 0));
  return hs.length ? hs.reduce((a, b) => a + b, 0) / hs.length : NaN;
}
const hipV = (lm) => (visOk(lm[23]) && visOk(lm[24]) ? (lm[23][1] + lm[24][1]) / 2 : NaN);

/**
 * 找出兩腳同時離地的區間。series：auto/track-hi.js 的 poseSeries；cam：校正的相機。
 * o：JUMP_DEFAULTS 的覆寫，另有 sigmaPx（關節點抖動，px）、sigmaP（地面位置雜訊，m）、sigmaK（比例尺相對誤差）——給髖部上升的 ±。
 * 回傳每一段 { i（起跳前最後一格）, j（落地後第一格）, tTo, tLand, tf, peakFoot, hipTo, hipLand, hipRise, sdHip, bent, thr }。
 */
export function detectFlights(series, cam, o = {}) {
  const P = { ...JUMP_DEFAULTS, ...o };
  const n = series.length;
  const ok = series.map(s => s.ok);
  const idx = []; for (let k = 0; k < n; k++) if (ok[k]) idx.push(k);
  if (idx.length < 8) return [];
  const dt = median(idx.slice(1).map((k, q) => (series[k].t - series[idx[q]].t) / (k - idx[q]))) || 0.04;
  // 各點的站立基準：用自己這一格的地面位置算的高度（站在地上時是常數偏差，例如腳尖比腳踝前面）
  const bias = {};
  for (const j of [27, 28, 29, 30, 31, 32]) {
    const foot = j % 2 ? 'L' : 'R';
    const v = idx.map(k => { const s = series[k]; const g = s[foot]; return visOk(s.lm[j]) ? heightOnVertical(cam, g.x, g.y, s.lm[j][1]) - NOMINAL[j] : NaN; });
    bias[j] = median(v) ?? 0;
  }
  // 兩腳的高度：地面位置用 a、b 兩格各自那隻腳的地面位置線性內插（a < k < b）；a、b 是有效格
  const prevOk = (k) => { for (let q = k - 1; q >= 0; q--) if (ok[q]) return q; return -1; };
  const nextOk = (k) => { for (let q = k + 1; q < n; q++) if (ok[q]) return q; return -1; };
  // 端點的地面位置：端點往外跳過 skip 格（約 0.03 秒；剛著地或快離地的那一格常常其實還在空中），再取兩格平均（雜訊小一點）
  const skip = Math.max(0, Math.round(0.03 / dt));
  const endPos = (a, dir) => {
    const use = [];
    let q = a;
    for (let s0 = 0; s0 < skip; s0++) { const r = dir < 0 ? prevOk(q) : nextOk(q); if (r < 0 || Math.abs(series[r].t - series[a].t) > (skip + 1.5) * dt) break; q = r; }
    use.push(q);
    const r = dir < 0 ? prevOk(q) : nextOk(q);
    if (r >= 0 && Math.abs(series[r].t - series[q].t) <= 2.5 * dt) use.push(r);
    const avg = (foot) => ({ x: use.reduce((m, k) => m + series[k][foot].x, 0) / use.length, y: use.reduce((m, k) => m + series[k][foot].y, 0) / use.length });
    return { t: use.reduce((m, k) => m + series[k].t, 0) / use.length, L: avg('L'), R: avg('R') };
  };
  const heightAt = (k, a, b) => {
    const s = series[k]; if (!ok[k]) return NaN;
    const A = endPos(a, -1), B = endPos(b, 1);
    const u = (s.t - A.t) / (B.t - A.t);
    const hL = footHeight(cam, s.lm, 'L', lerpP(A.L, B.L, u), bias);
    const hR = footHeight(cam, s.lm, 'R', lerpP(A.R, B.R, u), bias);
    return Math.min(hL, hR);
  };
  const nearOk = (k, dir, steps) => { let q = k; for (let s = 0; s < steps; s++) { const r = dir < 0 ? prevOk(q) : nextOk(q); if (r < 0) break; q = r; } return q; };
  // 1. 候選：前後 W 格的連線當地面，取幾種 W 的最大值
  const Ws = [0.15, 0.3, 0.5].map(s => Math.max(2, Math.round(s / dt)));
  const cand = new Float64Array(n).fill(NaN);
  for (const k of idx) {
    let best = -Infinity;
    for (const W of Ws) {
      const a = nearOk(k, -1, W), b = nearOk(k, 1, W);
      if (a === k || b === k) continue;
      const h = heightAt(k, a, b);
      if (fin(h) && h > best) best = h;
    }
    if (Number.isFinite(best)) cand[k] = best;
  }
  // 雜訊：最短的 W（站著不動時幾乎是零）的高度的穩健標準差
  const quiet = idx.map(k => { const a = nearOk(k, -1, Ws[0]), b = nearOk(k, 1, Ws[0]); return a !== k && b !== k ? heightAt(k, a, b) : NaN; }).filter(fin);
  const sigH = quiet.length >= 8 ? mad(quiet) : 0.02;
  const thr = Math.max(P.minThr, P.noiseK * sigH), thrE = Math.max(0.02, P.edgeK * sigH);
  // 2. 候選段（中間允許缺一格）
  const runs = [];
  let cur = null;
  for (let k = 0; k < n; k++) {
    const up = fin(cand[k]) && cand[k] > thr;
    if (up) { if (cur && k - cur[1] <= 2) cur[1] = k; else { if (cur) runs.push(cur); cur = [k, k]; } }
  }
  if (cur) runs.push(cur);
  const out = [];
  for (const [a0, b0] of runs) {
    let i = prevOk(a0), j = nextOk(b0);
    if (i < 0 || j < 0) continue;
    // 邊界往外推：那一格用更外面的點內插時也離地，就往外一格
    for (let guard = 0; guard < 12; guard++) {
      let moved = false;
      const ip = prevOk(i);
      if (ip >= 0 && heightAt(i, ip, j) > thrE) { i = ip; moved = true; }
      const jn = nextOk(j);
      if (jn >= 0 && heightAt(j, i, jn) > thrE) { j = jn; moved = true; }
      if (!moved) break;
    }
    // 3. 離地與落地的瞬間（格與格之間）：空中腳的高度 h(s) = a + b·s − ½g·s²（h + ½g·s² 是直線）。
    //    起跳用前半段的格子擬合、取較早的根；落地用後半段、取較晚的根（落地屈膝時腳往上收，後半段不是同一條拋物線）。
    //    根落在端點格之外時（端點那一格其實已經離地，內插的地面位置偏遠、高度被低估），端點往外移一格重算，最多 4 次。
    const fitRoot = (ks, dir, tMid) => {
      const pts = ks.map(k => ({ s: series[k].t - tMid, h: heightAt(k, i, j) })).filter(q => fin(q.h));
      if (pts.length < 2) return null;
      const X = pts.map(q => q.s), Y = pts.map(q => q.h + 0.5 * G * q.s * q.s);
      const mx = X.reduce((m, v) => m + v, 0) / X.length, my = Y.reduce((m, v) => m + v, 0) / Y.length;
      let sxx = 0, sxy = 0; X.forEach((x, q) => { sxx += (x - mx) ** 2; sxy += (x - mx) * (Y[q] - my); });
      if (!(sxx > 1e-12)) return null;
      const bb = sxy / sxx, aa = my - bb * mx;
      const disc = bb * bb + 2 * G * aa;
      if (!(disc >= 0)) return null;
      return tMid + (dir < 0 ? (bb - Math.sqrt(disc)) / G : (bb + Math.sqrt(disc)) / G);
    };
    // 擬合的根最多往外推 max(2 格, 0.1 秒)
    const reach = Math.max(2 * dt, 0.1);
    let inner = [], hs = [], tTo = NaN, tLand = NaN, k1 = -1, kb = -1, good = false;
    for (let iter = 0; iter < 5; iter++) {
      inner = []; for (let k = i + 1; k < j; k++) if (ok[k]) inner.push(k);
      if (inner.length < 2) break;
      hs = inner.map(k => heightAt(k, i, j));
      const air = hs.filter(h => h > thrE).length;
      if (air < P.airFrac * inner.length) break;
      k1 = inner[0]; kb = inner.at(-1);
      const tMid = (series[k1].t + series[kb].t) / 2;
      const half1 = inner.filter(k => series[k].t <= tMid + 1e-9), half2 = inner.filter(k => series[k].t >= tMid - 1e-9);
      const r1 = fitRoot(half1.length >= 2 ? half1 : inner.slice(0, 2), -1, tMid), r2 = fitRoot(half2.length >= 2 ? half2 : inner.slice(-2), 1, tMid);
      const ti0 = series[i].t, tj0 = series[j].t;
      tTo = Math.max(series[k1].t - reach, Math.min(series[k1].t, fin(r1) ? r1 : (ti0 + series[k1].t) / 2));
      tLand = Math.min(series[kb].t + reach, Math.max(series[kb].t, fin(r2) ? r2 : (tj0 + series[kb].t) / 2));
      good = true;
      if (o.debug) o.debug.push({ iter, i, j, r1, r2, hs: inner.map(k => [series[k].t, heightAt(k, i, j)]) });
      // 端點要在根的外側：起跳前最後一格的時刻 ≤ tTo、落地後第一格 ≥ tLand
      let i2 = i, j2 = j;
      while (i2 >= 0 && series[i2].t > tTo + 1e-9) { const q = prevOk(i2); if (q < 0) break; i2 = q; }
      while (j2 >= 0 && series[j2].t < tLand - 1e-9) { const q = nextOk(j2); if (q < 0) break; j2 = q; }
      if (i2 === i && j2 === j) break;
      i = i2; j = j2;
    }
    if (!good) continue;
    const peakFoot = Math.max(...hs.filter(fin));
    const ti = series[i].t, tj = series[j].t;
    const tf = tLand - tTo;
    // 髖部：地面位置用兩腳中點內插
    const midAt = (k) => { const s = series[k]; return { x: (s.L.x + s.R.x) / 2, y: (s.L.y + s.R.y) / 2 }; };
    const gI = midAt(i), gJ = midAt(j);
    const gAt = (t) => lerpP(gI, gJ, (t - ti) / (tj - ti));
    const hipAt = (k, dv = 0, kScale = 1) => {
      const s = series[k]; const v = hipV(s.lm); if (!fin(v)) return NaN;
      let g = k <= i ? midAt(k) : k >= j ? midAt(k) : gAt(s.t);
      if (kScale !== 1) g = { x: cam.C[0] + (g.x - cam.C[0]) * kScale, y: cam.C[1] + (g.y - cam.C[1]) * kScale };
      return heightOnVertical(cam, g.x, g.y, v + dv);
    };
    const kPeak = inner.reduce((a, k) => (fin(hipAt(k)) && (a < 0 || hipAt(k) > hipAt(a)) ? k : a), -1);
    const interpHip = (kA, kB, t, dvA = 0, dvB = 0, ks = 1) => { const a = hipAt(kA, dvA, ks), b = hipAt(kB, dvB, ks); return a + (b - a) * (t - series[kA].t) / (series[kB].t - series[kA].t); };
    const hipTo = interpHip(i, k1, Math.max(ti, tTo)), hipLand = interpHip(kb, j, Math.min(tj, tLand));
    let hipRise = NaN, sdHip = NaN;
    if (kPeak >= 0 && fin(hipTo)) {
      // 最高點：最高的那一格和前後兩格的拋物線頂點
      const peakOf = (dv, ks) => {
        const a = prevOk(kPeak), b = nextOk(kPeak);
        const y1 = hipAt(kPeak, dv, ks);
        if (a <= i || b >= j || a < 0 || b < 0) return y1;
        const y0 = hipAt(a, dv, ks), y2 = hipAt(b, dv, ks);
        const den = y0 - 2 * y1 + y2;
        return den < 0 ? y1 - (y2 - y0) * (y2 - y0) / (8 * den) : y1;
      };
      const rise = ({ dvP, dvT, ks }) => peakOf(dvP, ks) - interpHip(i, k1, Math.max(ti, tTo), dvT, dvT, ks);
      const sPx = fin(o.sigmaPx) ? o.sigmaPx : 2;
      const g0 = gAt(series[kPeak].t), d = Math.hypot(g0.x - cam.C[0], g0.y - cam.C[1]);
      // 地面位置的深度誤差：雜訊估計值，至少 0.05 m（腳踝反投影和髖部正下方本來就差一點：身體前傾、兩腳不對稱）
      const sK = Math.hypot(Math.max(fin(o.sigmaP) ? o.sigmaP : 0.1, 0.05) / d, fin(o.sigmaK) ? o.sigmaK : 0);
      // 起跳瞬間的時刻誤差（每一端的 σ，同滯空法：≤ 30 fps 一格）× 那時髖部的上升速度：起跳的髖高取在 tTo，tTo 差一點，髖高就差 v·δt
      const vHip = Math.abs((hipAt(k1) - hipAt(i)) / Math.max(1e-6, series[k1].t - series[i].t));
      const pr = propagate(rise, { dvP: { value: 0, sd: sPx }, dvT: { value: 0, sd: sPx }, ks: { value: 1, sd: sK } }, { extra: [fin(vHip) ? vHip * flightSdEnd(1 / dt) : 0] });
      hipRise = pr.value; sdHip = pr.err;
    }
    // 落地屈膝的判斷只看髖高本身的抖動（一格的關節點雜訊換成公尺），不含起跳時刻的誤差
    const sigHip = fin(hipAt(i, 1)) && fin(hipAt(i)) ? Math.abs(hipAt(i, 1) - hipAt(i)) * (fin(o.sigmaPx) ? o.sigmaPx : 2) : 0.03;
    const bent = fin(hipTo) && fin(hipLand) && hipTo - hipLand > Math.max(P.bentMin, 2 * Math.SQRT2 * sigHip);
    // 每一端的時刻誤差：表的值（≤ 30 fps 一格、≥ 50 fps 半格），雜訊大時改用「腳的高度雜訊 ÷ 起跳速度」（高幀率、4 px 雜訊時表的半格太樂觀）
    const v0 = G * Math.max(0.05, tf) / 2;
    const sdEnd = Math.max(flightSdEnd(1 / dt), EDGE_NOISE_K * sigH / v0);
    out.push({ i, j, tTo, tLand, tf, sdEnd, peakFoot, hipTo, hipLand, hipRise, sdHip, bent, thr });
  }
  return mergeFlights(out);
}
/** 同一位球員重疊的區間（不同的候選往外推到同一跳）併成一段：留滯空比較長的那一段。 */
export function mergeFlights(list) {
  const out = list.slice().sort((a, b) => a.tTo - b.tTo);
  const merged = [];
  for (const f of out) {
    const L = merged[merged.length - 1];
    if (L && f.tTo < L.tLand) { if (f.tf > L.tf) merged[merged.length - 1] = f; }
    else merged.push(f);
  }
  return merged;
}

/** 起跳的事件（兩腳同時離地 ≥ 0.12 秒、腳的最高點 ≥ 0.10 m）。o：JUMP_DEFAULTS 的覆寫等，同 detectFlights。 */
export function detectJumps(series, cam, o = {}) {
  const P = { ...JUMP_DEFAULTS, ...o };
  // 物理上要一致：拋體的腳離地最高點≈ g·tf²／8（落地屈膝時腳收得更高）；腳的最高點不到一半的，是加速跑動時地面內插失準造成的假象
  return detectFlights(series, cam, o).filter(f => f.tf >= P.minFlight && f.tf <= P.maxFlight && f.peakFoot >= P.minRise && f.peakFoot >= P.consistency * G * f.tf * f.tf / 8);
}

/** 幾何法（髖部上升）的估計值。e：事件（hipRise、sdHip）。 */
export function hipRiseEst(e) {
  return gated(GATES, 'hipRise', est(fin(e.hipRise) ? e.hipRise : null, fin(e.sdHip) ? e.sdHip : NaN, {
    level: 'estimate', inputs: { sdHip: { value: e.sdHip, label: '髖部上升的 ±（m）', digits: 3 } },
    formula: '騰空中髖中點的最高高度 − 起跳瞬間的髖高；高度用校正把影像點換成那個地面位置正上方的鉛直高度',
    note: '± 由地面位置的深度誤差（相機越高越小）、關節點抖動、比例尺誤差傳遞；相機在頭部高度時約 ±2–4 cm，相機 4 m 高時約 ±10 cm 以上。',
    refs: ['幾何換算（校正）'], noValueReason: '量不到髖部的位置',
  }));
}

/**
 * 一跳要顯示的高度：兩法都算；主數字用 ± 較小的那一個並寫明方法；兩者相差超過 2 個合成標準差時兩個都列、標「兩種方法不一致」。
 * 幀率 ≤ 30 時，滯空法估不準（低於約 17 cm、25 fps）的跳躍高度一律不顯示（次數照算），不拿幾何法替代：那個 ± 沒有實拍檢查過。
 */
export function jumpHeightOf(e, fps) {
  const flight = flightHeightEst(e.tf, fps, fin(e.sdEnd) ? e.sdEnd : fin(e.sdTf) ? e.sdTf / Math.SQRT2 : null);
  const hip = hipRiseEst(e);
  const shown = [flight, hip].filter(x => x.show);
  const inconsistent0 = shown.length === 2 && Math.abs(flight.value - hip.value) > 2 * Math.hypot(flight.err, hip.err);
  let main = null, method = null;
  if (flight.show) {
    // 幾何法只在「兩法一致、沒有人工修正過邊界、幀率 > 30」時才當主數字（它的 ± 沒有實拍檢查過，姿勢改變造成的關節點偏移也沒有算進去）；其餘一律用滯空法，幾何法只當對照
    const hipOk = hip.show && !inconsistent0 && !e.nudged && fps > 30 && hip.err < flight.err;
    main = hipOk ? hip : flight;
    method = main === hip ? 'hip' : 'flight';
  } else {
    main = est(null, null, { level: 'estimate', noValueReason: `${flight.reason || '估不準'}（只算次數）` });
    main.show = false; main.reason = flight.reason ? `${flight.reason}（只算次數）` : '估不準（只算次數）';
  }
  const inconsistent = inconsistent0;
  return { main, flight, hip, method, inconsistent, bent: !!e.bent };
}

/**
 * 起跳功率（等效垂直跳）：Sayers et al. 1999，P = 60.7·h(cm) + 45.3·BM − 2055（W）；± 是公式的估計標準誤 355 W 與 60.7·δh 的平方和。
 * hEst：jumpHeightOf 的 main（公尺）；bm：體重（kg，選填）。h 不顯示或沒填體重時隱藏，原因寫清楚。
 */
export function jumpPowerEst(hEst, bm) {
  const note = '站立垂直跳的公式（Sayers et al. 1999，用蹲跳推得），套用在殺球起跳是外推；這是由跳躍高度與體重換算的代理量，不是量到的力或功率。高度用滯空法時可能高估（殺球落地多半屈膝），功率跟著高估。';
  const missing = fin(bm) && bm > 0 ? [] : ['體重'];
  if (!hEst || !hEst.show) {
    const e = est(null, null, { level: 'estimate', missing, noValueReason: '跳躍高度沒有顯示（估不準），功率也不算' });
    return gated(GATES, 'jumpPower', e);
  }
  const hCm = hEst.value * 100, sdCm = hEst.err * 100;
  const p = missing.length ? { value: null, err: NaN } : propagate(({ h, m }) => sayers(h, m), { h: { value: hCm, sd: sdCm }, m: { value: bm, sd: 0 } }, { extra: [JUMP_SCI.sayersSeeW] });
  const e = est(p.value, p.err, {
    level: 'estimate', missing,
    inputs: { h: { value: hCm, sd: sdCm, label: '跳躍高度（cm）', digits: 1 }, bm: { value: missing.length ? null : bm, label: '體重（kg）', digits: 1 } },
    formula: 'P = 60.7·h(cm) + 45.3·體重(kg) − 2055（W）；± = √(355² + (60.7·δh)²)',
    note, refs: ['Sayers et al. 1999（估計標準誤 355 W）'],
  });
  return gated(GATES, 'jumpPower', e);
}
/** 每公斤的起跳功率（W／kg）：P 與 ± 都除以體重（體重當成確切值）。 */
export function perKg(pEst, bm) {
  if (!pEst.show) return pEst;
  return est(pEst.value / bm, pEst.err / bm, { level: pEst.level, inputs: pEst.inputs, formula: `${pEst.formula} ÷ 體重`, note: pEst.note, refs: pEst.refs });
}

/** 事件在不在統計裡：使用者否決（ok === false）的不算。 */
export const counted = (e) => e.ok !== false;
/**
 * 自動找到的起跳、跨步要經人確認才計入統計（SCIENCE_SPEC C.2「未達標的對應項目降級」）：
 * 奧運男雙轉播 1 段（29 秒回合、近端兩人，人工逐格標了 2 跳）上，自動找到 9 跳、只有 1 跳對得上（精確 11 %、召回 50 %），
 * 合成資料的 ≥ 90 % 在實拍上不成立。所以自動事件只列在事件清單裡當候選；次數、高度、功率、跨步只算「確認過的」。
 */
export const REQUIRE_CONFIRM = true;
export const confirmedOrAll = (e) => (REQUIRE_CONFIRM ? e.ok === true : counted(e));

/**
 * 一位球員（近端）的跳躍統計。match.sci.jumps 裡這位球員、選到的回合（rallyIds，依時間對回合）、到 upTo 為止的事件。
 * 回傳 { has, n, count（次數 est）, smash（起跳殺球次數 est）, heights:[每一跳的 jumpHeightOf], median, max（est）, power（最高一跳的功率 est）, powerKg }。
 * 細看沒跑（沒有 match.sci）→ has:false，所有數字的原因寫「重新細看後顯示」。
 */
export function jumpSummary(match, code, o = {}) {
  const sci = match.sci;
  const none = (why) => { const e = est(null, null, { level: 'estimate', noValueReason: why }); return gated(GATES, 'jumpCount', e); };
  if (!sci) return { has: false, n: 0, count: none('資料不足：要先做「運科細看」（近端球員）'), smash: none('資料不足：要先做「運科細看」'), heights: [], median: none('資料不足'), max: none('資料不足'), power: none('資料不足') };
  const fps = sci.fps;
  const wins = rallyWindows(match, o.rallyIds);
  const inWin = (t) => wins.some(w => t >= w.a - 0.5 && t <= w.b + 0.5);
  const all = sci.jumps.filter(e => e.player === code && counted(e) && inWin(e.tTo) && (!fin(o.upTo) || e.tTo <= o.upTo));
  const list = all.filter(confirmedOrAll);
  const pending = all.length - list.length;
  const covered = (sci.meta?.coverage?.[code] || []).length > 0 || sci.jumps.some(e => e.player === code) || Object.prototype.hasOwnProperty.call(sci.bodyPx || {}, code);
  if (!covered) return { has: false, n: 0, count: none('遠端球員不算跳躍（畫面裡太小）'), smash: none('遠端球員不算'), heights: [], median: none('遠端球員不算'), max: none('遠端球員不算'), power: none('遠端球員不算') };
  const unconf = list.filter(e => e.ok !== true).length;
  const cnt = (n, u, key, what, pendingOf = pending) => {
    const err = u > 0 ? Math.max(1, 0.1 * u) : 0;
    const cov = (sci.meta?.coverage?.[code] || []).length, nR = wins.length;
    const e = est(n, err, { level: u > 0 ? 'estimate' : 'measure', formula: what, note: `${u > 0 ? `${u} 筆是自動找的、還沒有人確認：合成測試的誤差約每 10 次 ±1 次（至少 ±1）。` : '已確認的次數，是下限：自動偵測可能漏掉（實拍召回約 50 %），沒找到的不在清單裡。'}細看了 ${cov}／${nR} 個回合。`, refs: ['Bahr & Bahr 2014（跳躍負荷的概念，排球、穿戴式裝置）'] });
    if (list.length === 0 && pending === 0) { e.show = false; e.value = null; e.reason = `細看的回合裡沒有找到（自動偵測可能漏，不寫 0；細看了 ${cov}／${nR} 個回合）`; }
    if (!e.show && n === 0 && err > 0) e.reason = `次數太少（± ${err.toFixed(0)} 次）`;
    if (pendingOf > 0) { if (n === 0) { e.show = false; e.value = null; e.reason = `自動找到 ${pendingOf} 次，要在事件清單確認後才計入（實拍檢查的誤報多）`; } else e.note += `另有 ${pendingOf} 次自動找到、還沒確認，沒有計入。`; }
    return gated(GATES, u > 0 ? key : `${key}Confirmed`, e);
  };
  const smashes = list.filter(e => e.smash);
  const heights = list.map(e => ({ e, ...jumpHeightOf(e, e.fps || fps) }));
  // 兩種方法不一致的那一跳不進中位數、最高與功率（不知道哪一個對）
  const shownH = heights.filter(x => x.main.show && !x.inconsistent);
  const pick = (arr, f) => (arr.length ? arr.reduce((a, b) => (f(b) > f(a) ? b : a)) : null);
  const best = pick(shownH, x => x.main.value);
  const medV = shownH.length ? median(shownH.map(x => x.main.value)) : null;
  const medE = shownH.length ? (shownH.length > 1 ? MEDIAN_K : 1) * median(shownH.map(x => x.main.err)) / Math.sqrt(shownH.length) : NaN;
  const noneWhy = list.length ? '每一跳的高度都估不準（只算次數）' : pending ? `自動找到 ${pending} 跳，確認後才計入` : '沒有起跳';
  const medEst = shownH.length ? gated(GATES, 'jumpHeight', est(medV, medE, { level: 'estimate', formula: '顯示得出高度的那幾跳的中位數；± ≈ 1.25 × 單跳的 ± ÷ √N', note: `只算確認過、高度顯示得出來的 ${shownH.length} 跳（共 ${list.length} 跳）。滯空法在殺球落地屈膝時可能高估。` })) : none(noneWhy);
  const bm = o.bodyMassKg;
  const power = best ? jumpPowerEst(best.main, bm) : jumpPowerEst(null, bm);
  if (!best && pending && power.reason && !/填體重/.test(power.reason)) power.reason = `自動找到的 ${pending} 跳確認後才算`;
  return {
    has: true, n: list.length, unconfirmed: unconf, fps,
    count: cnt(list.length, unconf, 'jumpCount', '兩腳同時離地 ≥ 0.12 秒的次數'),
    smash: cnt(smashes.length, smashes.filter(e => e.ok !== true).length, 'jumpCount', '起跳區間和一次自己的頭頂殺球重疊的次數', all.filter(e => e.smash).length - smashes.length),
    heights, median: medEst, max: best ? best.main : none(noneWhy), pending,
    best, power, powerKg: power.show ? perKg(power, bm) : power,
  };
}

/** 回合的時間窗（選到的回合；rallyIds 為 null＝全部）。有 tStart／tEnd 用它們，沒有用第一拍與最後一拍。 */
export function rallyWindows(match, rallyIds = null) {
  const want = rallyIds ? new Set(rallyIds) : null;
  return (match.rallies || []).filter(r => !want || want.has(r.id)).map(r => {
    const ts = (r.shots || []).map(s => s.t).filter(fin);
    const a = fin(r.tStart) ? r.tStart : ts.length ? Math.min(...ts) : null;
    const b = fin(r.tEnd) ? r.tEnd : ts.length ? Math.max(...ts) + 0.8 : null;
    return { id: r.id, r, a, b };
  }).filter(w => fin(w.a) && fin(w.b) && w.b > w.a);
}
