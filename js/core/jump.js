// 垂直跳（反向動作跳 CMJ、蹲跳、連續跳）：從姿勢關節點找「離地」與「落地」，用滯空時間換算跳躍高度。
// 純函式，瀏覽器與 Node 測試共用。
//
// 影格格式和其他模組相同：{ t（真實秒數，慢動作已換算）, lm: [[x_px, y_px, z, vis] × 33] | null }
//
// 做法：
//   1. 每一格取「腳的最低點」（兩腳的腳尖、腳跟裡 y 最大的那一點）。站在地上時它不動，離地後才上升；
//      踮腳時腳尖還在地上，所以不會被當成離地；單腳抬起時另一隻腳還在地上，也不會。
//   2. 用前後幾秒的資料估地面高度，腳的最低點高出地面超過門檻（關節點抖動的幾倍）就算在空中。
//   3. 離地、落地的瞬間落在兩格之間：用空中頭兩格（尾兩格）的高度往回（往後）推，估出格與格之間的時間。
//   4. 滯空時間 tf → 跳躍高度 h = g·tf²／8。這個算法假設離地和落地時身體姿勢相同；
//      落地時如果膝蓋彎得比起跳時多，滯空時間會變長、高度被高估，所以另外檢查並標示。
//   5. 滯空中身體只受重力：軀幹中點的軌跡應該是拋物線，量到的重力加速度（像素）和用身高換算的比一比，
//      差很多就表示「影片速度」設錯了（例如慢動作影片卻選了正常速度）。
import { savgol, sgWindowFor, median, hampel, fillGaps, clamp } from './signal.js';
import { LM, bodyHeightPx } from './pose-metrics.js';

export const G = 9.80665;

export const JUMP_DEFAULTS = {
  minFlightS: 0.10,        // 比這短的不算跳（約 1.2 cm）
  maxFlightS: 1.15,        // 比這長的不合理（約 1.6 m）
  thrBodyFrac: 0.012,      // 離地門檻下限：身高（腳踝到鼻子）的 1.2%
  thrSigma: 4,             // 或：腳部訊號雜訊的 4 倍，取大的
  minPeakBodyFrac: 0.03,   // 滯空中腳至少要離地這麼高（身高比例）
  baselineWinS: 1.5,       // 估地面高度用的時間窗（前後各這麼多秒）
  baselinePct: 0.8,        // 地面 = 時間窗內腳最低點的第 80 百分位（腳在空中時 y 比較小）
  mergeGapS: 0.035,        // 兩段「空中」之間隔這麼短就併成一段（雜訊造成的假落地）
  localWinS: 0.5,          // 離地前、落地後各取這麼長的站立影格，重新估那一刻的地面高度
  levelChangeFrac: 0.09,   // 落地的地面和起跳的地面高度差超過身高的 9% → 不是原地跳（跳下箱子、跳上箱子）
  minCmDepthFrac: 0.03,    // 下蹲不到身高的 3% 就不算有反向動作
  chainGapS: 1.0,          // 上一跳落地後這麼短的時間內又起跳 → 連續跳，算觸地時間
  bentLandingFrac: 0.08,   // 落地時「髖到踝」比起跳時短了超過 8% → 落地屈膝，高度可能高估
  minHipRiseShare: 0.3,    // 滯空中髖部至少要上升「滯空時間推算高度」的 30%，否則不算跳
  gravityOkRange: [0.6, 1.6],
  edgeSpeedFrac: 0.3,      // 區段兩端，腳的上下速度不到最快時的這個比例就不算在空中（踮腳、鏡頭飄移造成的慢慢浮起）
};

const pct = (arr, p) => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const k = clamp(p, 0, 1) * (a.length - 1), lo = Math.floor(k), hi = Math.ceil(k);
  return a[lo] + (a[hi] - a[lo]) * (k - lo);
};

/** 一格裡腳的最低點（像素 y，越大越低）。看不清楚的點不採用；全部看不清楚就全部都用。 */
export function footLowY(lm) {
  if (!lm) return NaN;
  const ids = [LM.lheel, LM.rheel, LM.ltoe, LM.rtoe];
  let best = -Infinity, any = false;
  for (const i of ids) if (lm[i][3] >= 0.2 && lm[i][1] > best) { best = lm[i][1]; any = true; }
  if (!any) for (const i of ids) if (lm[i][1] > best) best = lm[i][1];
  return best;
}

function quadFit(ts, ys) {
  // y = a·t² + b·t + c 的最小平方解（t 先減平均，數值比較穩）
  const n = ts.length; if (n < 4) return null;
  const tm = ts.reduce((s, v) => s + v, 0) / n;
  let s0 = n, s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) { const x = ts[i] - tm, x2 = x * x; s1 += x; s2 += x2; s3 += x2 * x; s4 += x2 * x2; y0 += ys[i]; y1 += ys[i] * x; y2 += ys[i] * x2; }
  const det = s4 * (s2 * s0 - s1 * s1) - s3 * (s3 * s0 - s1 * s2) + s2 * (s3 * s1 - s2 * s2);
  if (Math.abs(det) < 1e-18) return null;
  const a = (y2 * (s2 * s0 - s1 * s1) - s3 * (y1 * s0 - s1 * y0) + s2 * (y1 * s1 - s2 * y0)) / det;
  const b = (s4 * (y1 * s0 - y0 * s1) - y2 * (s3 * s0 - s1 * s2) + s2 * (s3 * y0 - s2 * y1)) / det;
  const c = (s4 * (s2 * y0 - s1 * y1) - s3 * (s3 * y0 - s2 * y1) + y2 * (s3 * s1 - s2 * s2)) / det;
  let sse = 0, sst = 0; const ym = y0 / n;
  for (let i = 0; i < n; i++) { const x = ts[i] - tm; const e = ys[i] - (a * x * x + b * x + c); sse += e * e; sst += (ys[i] - ym) ** 2; }
  return { a, b, c, tm, r2: sst > 0 ? 1 - sse / sst : NaN, n, apexT: Math.abs(a) > 1e-12 ? tm - b / (2 * a) : NaN, apexY: Math.abs(a) > 1e-12 ? c - b * b / (4 * a) : NaN };
}

const lerpAt = (t, ts, vs) => {
  const n = ts.length; if (!n) return NaN;
  if (t <= ts[0]) return vs[0]; if (t >= ts[n - 1]) return vs[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; }
  const f = (t - ts[lo]) / Math.max(1e-9, ts[hi] - ts[lo]);
  return vs[lo] + (vs[hi] - vs[lo]) * f;
};

/**
 * 格與格之間的離地／落地時刻。
 * 給空中最靠近地面的幾格：s（離第一格多久，秒，≥0）與 h（腳離地的高度，像素），往回推到高度 0 的時刻。
 * 有重力加速度（像素/秒²）時用拋體模型 h = h0 + v·s − ½g·s²（先把重力項移到左邊，剩下的是直線），否則用直線。
 * 回傳 { tau（第一格之前多久離地）, v（離地附近的速度，像素/秒） }。
 */
function edgeFit(ss, hs, gPx) {
  const n = ss.length; if (n < 2) return null;
  const g = Number.isFinite(gPx) && gPx > 0 ? gPx : 0;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { const y = hs[i] + 0.5 * g * ss[i] * ss[i]; sx += ss[i]; sy += y; sxx += ss[i] * ss[i]; sxy += ss[i] * y; }
  const den = n * sxx - sx * sx; if (Math.abs(den) < 1e-12) return null;
  const v = (n * sxy - sx * sy) / den, h0 = Math.max(0, (sy - v * sx) / n);
  if (!(v > 0)) return null;
  // 解 h0 + v·s − ½g·s² = 0 的負根
  const tau = g > 0 ? (-v + Math.sqrt(v * v + 2 * g * h0)) / g : h0 / v;
  return Number.isFinite(tau) ? { tau, v } : null;
}

/**
 * 主要入口。
 * opts.heightM：身高（公尺），用來把像素換成公尺（下蹲深度、髖部上升、重力檢查用；跳躍高度本身只用到時間）。
 * opts.overrides：手動修正 [{ index（第幾跳，從 1 起算）, iTakeoff（空中的第一格）, iLanding（落地後的第一格） }]。
 */
export function analyzeJumps(frames, opts = {}) {
  const P = { ...JUMP_DEFAULTS, ...(opts.params || {}) };
  const n = frames?.length || 0;
  const valid = n ? frames.filter(f => f.lm).length : 0;
  if (n < 8 || valid < 8) return { ok: false, error: '可用的影格太少，沒辦法分析跳躍。', jumps: [], others: [] };
  const t = Float64Array.from(frames, f => f.t);
  const dts = []; for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const dt = median(dts), fps = 1 / dt;
  const bodyH = bodyHeightPx(frames);
  if (!(bodyH > 20)) return { ok: false, error: '畫面裡的人太小，或頭、腳沒有入鏡。', jumps: [], others: [] };
  const heightM = opts.heightM || 1.7;
  const mPerPx = (heightM * 0.89) / bodyH;
  const gPxExp = G / mPerPx;

  // --- 訊號 ---
  const rawFoot = frames.map(f => footLowY(f.lm));
  const footH = hampel(rawFoot, 2, 5, bodyH * 0.04);
  const gapMask = footH.map(v => !Number.isFinite(v));
  let foot = fillGaps(footH).values;
  const footRaw = foot; // 沒有平滑過的：離地、落地的邊緣用它來推（平滑會把轉折磨圓）
  const dF = []; for (let i = 1; i < n; i++) if (!gapMask[i] && !gapMask[i - 1]) dF.push(Math.abs(foot[i] - foot[i - 1]));
  // 關節點的抖動量。只看相鄰兩格的差會把「人真的在動」也算進去：片段短、人從頭到尾都在蹲和跳時，
  // 30 fps 量到的抖動是 240 fps 的五倍，離地門檻跟著變成 5 公分，起跳被判晚、落地被判早（實拍量到少 12%）。
  // 二次差分會把等速的移動消掉；再取偏小的分位數，只看比較安靜的那些影格。三種估法取最小的。
  const d2F = []; for (let i = 1; i < n - 1; i++) if (!gapMask[i - 1] && !gapMask[i] && !gapMask[i + 1]) d2F.push(Math.abs(foot[i + 1] - 2 * foot[i] + foot[i - 1]));
  const s1 = (1.4826 * median(dF)) / Math.SQRT2 || 0;
  const s2 = d2F.length >= 6 ? (1.4826 * median(d2F)) / Math.sqrt(6) : s1;
  const s3 = d2F.length >= 12 ? pct(d2F, 0.25) / 0.3186 / Math.sqrt(6) : s2;
  const sigmaRaw = Math.min(s1, s2, s3) || 0;
  let wF = Math.round(fps * 0.035); if (wF % 2 === 0) wF += 1;
  let sigma = sigmaRaw;
  if (wF >= 5 && n > wF + 2) {
    foot = savgol(foot, wF, 2);
    sigma = sigmaRaw * Math.sqrt((3 * (3 * wF * wF - 7)) / (4 * wF * (wF * wF - 4)));
  } else wF = 1;
  const mid = (lm, a, b) => (lm ? (lm[a][1] + lm[b][1]) / 2 : NaN);
  const hipRaw = fillGaps(hampel(frames.map(f => mid(f.lm, LM.lhip, LM.rhip)), 2, 5, bodyH * 0.05)).values;
  const shRaw = fillGaps(hampel(frames.map(f => mid(f.lm, LM.lsh, LM.rsh)), 2, 5, bodyH * 0.05)).values;
  const comRaw = hipRaw.map((v, i) => (v + shRaw[i]) / 2);
  const wH = Math.min(sgWindowFor(fps, 0.08), n % 2 ? n : n - 1);
  const hip = n > wH + 2 ? savgol(hipRaw, wH, 2) : hipRaw;
  const com = n > wH + 2 ? savgol(comRaw, wH, 2) : comRaw;
  // 滯空「太久」而被排除的那幾段，量身體下墜的加速度（像素／秒²）：軀幹中點、髖、肩各配一條拋物線，取配得上的那幾條的中位數。
  // 真人滯空時會擺臂、收腿，單看一個點常常配不好，這時又沒有別的資料可用。量到的值在實拍上偏大（1.3–2 倍），
  // 只夠用來分辨「差了 4 倍、8 倍」的慢動作，所以只用在這裡；正常找到的跳躍仍然只看軀幹中點（見下面的 fit）。
  const gravityFit = (a, b) => {
    const gsv = []; let best = NaN;
    for (const series of [comRaw, hipRaw, shRaw]) {
      const ts = [], ys = [];
      for (let k = a + 1; k <= b - 1; k++) if (!gapMask[k]) { ts.push(t[k]); ys.push(series[k]); }
      const q = quadFit(ts, ys);
      if (q && q.a > 0 && q.r2 > 0.9) { gsv.push(2 * q.a); if (!(best >= q.r2)) best = q.r2; }
    }
    return gsv.length ? { gPx: median(gsv), r2: best } : null;
  };
  // 腿長（髖到踝的垂直距離）：用來看落地時有沒有比起跳時彎
  const leg = fillGaps(frames.map(f => (f.lm ? (f.lm[LM.lank][1] + f.lm[LM.rank][1]) / 2 - (f.lm[LM.lhip][1] + f.lm[LM.rhip][1]) / 2 : NaN))).values;

  // --- 地面高度（隨時間慢慢變，容許人前後移動一點）---
  const stride = Math.max(1, Math.round(fps / 30));
  const half = Math.max(3, Math.round(P.baselineWinS * fps));
  const baseT = [], baseV = [];
  for (let i = 0; i < n; i += stride) {
    const seg = [];
    for (let k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k += stride) if (!gapMask[k]) seg.push(foot[k]);
    baseT.push(t[i]); baseV.push(seg.length ? pct(seg, P.baselinePct) : NaN);
  }
  const baseFilled = fillGaps(baseV).values;
  const base = Float64Array.from(t, tt => lerpAt(tt, baseT, baseFilled));
  const thr = Math.max(P.thrSigma * sigma, P.thrBodyFrac * bodyH);

  // --- 第一輪：找「明顯在空中」的區段當種子 ---
  // 種子用比較高的門檻：落地後站的位置常常和起跳前差一點（正面拍時往前、往後一步，地面在畫面上就高一點或低一點），
  // 用低門檻會把「站在稍微不同的位置」也當成在空中，前後兩跳就黏在一起。
  const seedThr = Math.max(2.5 * thr, P.minPeakBodyFrac * bodyH);
  const seed = new Uint8Array(n);
  for (let i = 0; i < n; i++) seed[i] = base[i] - foot[i] > seedThr ? 1 : 0;
  let runs = [];
  for (let i = 0; i < n; i++) {
    if (!seed[i]) continue;
    let j = i; while (j + 1 < n && seed[j + 1]) j++;
    runs.push([i, j]); i = j;
  }
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && t[r[0]] - t[last[1]] <= P.mergeGapS + dt * 1.01 && r[0] - last[1] <= Math.max(2, Math.round(P.mergeGapS * fps) + 1)) last[1] = r[1];
    else merged.push([r[0], r[1]]);
  }
  runs = merged;

  // 某一段影格裡「站在地上」時腳的高度：不看種子，也不看其他種子前後幾格（那是正要起跳或剛落地）
  const guard = Math.max(1, Math.round(0.07 * fps));
  const nearSeed = new Uint8Array(n);
  for (const [a0, b0] of runs) for (let k = Math.max(0, a0 - guard); k <= Math.min(n - 1, b0 + guard); k++) nearSeed[k] = 1;
  const groundNear = (from, to) => {
    const seg = [];
    for (let k = Math.max(0, from); k <= Math.min(n - 1, to); k++) if (!nearSeed[k] && !gapMask[k]) seg.push(foot[k]);
    return seg.length >= 2 ? median(seg) : NaN;
  };
  const win = Math.max(2, Math.round(P.localWinS * fps));

  // --- 第二輪：用起跳前、落地後各自的地面高度，把邊界往外推到真正離地、落地的那一格 ---
  const flights = [];
  const air = new Uint8Array(n);
  for (const [a0, b0] of runs) {
    let a = a0, b = b0;
    let gB = groundNear(a0 - guard - win, a0 - guard - 1), gA = groundNear(b0 + guard + 1, b0 + guard + win);
    if (!Number.isFinite(gB)) gB = base[a0];
    if (!Number.isFinite(gA)) gA = base[b0];
    const level = Math.abs(gA - gB) > P.levelChangeFrac * bodyH; // 起跳和落地的地面不一樣高（箱子）
    if (level) {
      // 從箱子上下來：腳是「離開箱面」（往上或往下都算），不是往上離地
      while (a < b && !(Math.abs(foot[a] - gB) > thr)) a++;
    } else {
      while (a > 0 && gB - foot[a - 1] > thr) a--;
    }
    while (b < n - 1 && gA - foot[b + 1] > thr) b++;
    flights.push({ a, b, gB, gA, level });
  }
  // 幾個種子往外推成同一段時（鏡頭晃動、地面估偏），併成一段，不然同一跳會被列好幾次
  {
    const fm = [];
    for (const f of flights.sort((x, y) => x.a - y.a)) {
      const L = fm[fm.length - 1];
      if (L && f.a <= L.b + 1) { if (f.b > L.b) { L.b = f.b; L.gA = f.gA; } } else fm.push(f);
    }
    flights.length = 0; flights.push(...fm);
  }
  // --- 第三輪：用腳的上下速度修邊界 ---
  // 上面兩輪只看「腳比地面高多少」。真人起跳前會先踮腳，模型的腳尖點跟著慢慢浮起來；手持拍攝時整個畫面也會慢慢飄。
  // 這些都會讓腳「高於地面」卻還沒離地，拍得愈快、這段慢慢浮起的影格愈多，離地就被提早得愈多（實拍 240 fps 提早了 0.3 秒）。
  // 真正離地後腳是用起跳速度往上衝的，落地前是用同樣的速度往下掉：把區段兩端「速度不到最快時三成」的影格退掉，
  // 並改用緊鄰邊界那幾格的高度當作起跳前、落地後的地面。
  {
    const st = Math.max(1, Math.round(0.012 * fps)); // 量速度的跨距：高幀率時跨兩三格，單格的抖動才不會被當成速度
    const up = (i) => { const p = Math.max(0, i - st), q = Math.min(n - 1, i + st); return q > p ? (foot[p] - foot[q]) / (t[q] - t[p]) : 0; };
    const lw = Math.max(2, Math.round(0.05 * fps));
    const medOf = (from, to) => { const v = []; for (let k = Math.max(0, from); k <= Math.min(n - 1, to); k++) if (!gapMask[k]) v.push(foot[k]); return v.length ? median(v) : NaN; };
    for (const f of flights) {
      if (f.level || f.b - f.a < 2) continue; // 跳下、跳上箱子的那一段不是這個形狀
      let m = f.a; for (let k = f.a; k <= f.b; k++) if (foot[k] < foot[m]) m = k;
      // 這一跳往上、往下最快的速度：取第 90 百分位，不取最大值（最大值常常是一格抖動）
      const ups = [], dns = [];
      for (let k = f.a; k <= m; k++) ups.push(up(k));
      for (let k = m; k <= f.b; k++) dns.push(-up(k));
      const vu = ups.length >= 10 ? pct(ups, 0.9) : Math.max(0, ...ups), vd = dns.length >= 10 ? pct(dns, 0.9) : Math.max(0, ...dns);
      // 相鄰三格速度的中位數：單獨一格的抖動不會讓它停在錯的地方
      const upM = (i) => { const v = [up(Math.max(f.a, i - 1)), up(i), up(Math.min(f.b, i + 1))].sort((x, y) => x - y); return v[1]; };
      // 從速度最快的地方往外走，走到速度掉到三成以下為止；外面那些「還沒快起來」「已經慢下來」的影格就不算在空中。
      //（從兩端往內走行不通：實拍裡踮腳、挪腳本身就有一小段不慢的動作，會讓它停在太外面。）
      let iu = f.a, bu = -Infinity; for (let k = f.a; k <= m; k++) { const u = upM(k); if (u > bu) { bu = u; iu = k; } }
      let id = f.b, bd = -Infinity; for (let k = m; k <= f.b; k++) { const u = -upM(k); if (u > bd) { bd = u; id = k; } }
      let a = iu, b = id;
      if (vu > 0) while (a > f.a && upM(a - 1) >= P.edgeSpeedFrac * vu) a--;
      if (vd > 0) while (b < f.b && -upM(b + 1) >= P.edgeSpeedFrac * vd) b++;
      if (a !== f.a) { const g = medOf(a - lw, a - 1); if (Number.isFinite(g)) f.gB = g; f.a = a; f.trimmed = true; }
      // 落地：地面取「腳停下來之後」那一小段的高度（落地後 0.03–0.13 秒），不用更後面的。
      // 落地後人會蹲下、站起、挪動，手持時畫面也會飄，拿半秒後的高度當地面，會把還在往下掉的最後幾格當成已經落地
      //（實拍 240 fps 的一跳因此早了 5 格）。地面改了，落地格跟著重找；兩者互相影響，來回三次。
      const g1 = Math.max(1, Math.round(0.03 * fps)), g2 = Math.max(g1 + 2, Math.round(0.13 * fps));
      for (let it = 0; it < 3; it++) {
        const g = medOf(b + 1 + g1, b + g2);
        if (!Number.isFinite(g)) break;
        let nb = m; while (nb < n - 2 && g - foot[nb + 1] > thr) nb++;
        if (nb < id) nb = Math.max(nb, Math.min(id, f.b)); // 至少包含往下掉得最快的那一格
        f.gA = g;
        if (nb === b) break;
        b = nb;
      }
      if (b !== f.b) { f.b = b; f.trimmed = true; }
    }
  }
  for (const f of flights) for (let k = f.a; k <= f.b; k++) air[k] = 1;

  // --- 逐段量測 ---
  const jumps = [], others = [], rejected = [];
  const ovr = new Map((opts.overrides || []).map(o => [o.index, o]));
  let prevLanding = null, prevKind = null, num = 0;
  for (const fl of flights) {
    let { a, b } = fl; const { gB, gA } = fl;
    const notes = [];
    if (a <= 0 || b >= n - 1) { rejected.push({ reason: 'cut', t: t[a] }); continue; } // 影片開始時已經在空中，或還沒落地影片就結束
    const lvl = (gA - gB) / bodyH; // 正：落地的地面比較低
    const kind = Math.abs(lvl) > P.levelChangeFrac ? (lvl > 0 ? 'drop' : 'step_up') : 'jump';
    let peak = 0; for (let k = a; k <= b; k++) peak = Math.max(peak, (gB + (gA - gB) * ((k - a) / Math.max(1, b - a))) - foot[k]);
    if (kind === 'jump' && peak < Math.max(2.5 * thr, P.minPeakBodyFrac * bodyH)) { rejected.push({ reason: 'low', t: t[a] }); continue; }

    const index = kind === 'jump' ? num + 1 : null;
    const o = index != null ? ovr.get(index) : null;
    const auto = { iTakeoff: a, iLanding: b + 1 };
    let tTo, tLand, eTo, eLand;
    // 手動：使用者指定「空中的第一格」與「落地後的第一格」。只有被改動的那一邊改用相鄰兩格的中間，
    // 沒動的那一邊保留自動估計（不然只調落地格，起跳時刻也會跟著跳動）
    const oOk = !!o && Number.isInteger(o.iTakeoff) && Number.isInteger(o.iLanding) && o.iTakeoff >= 1 && o.iLanding > o.iTakeoff && o.iLanding <= n - 1;
    // 先不管手動，兩邊都算出自動的時刻；「自動認定的離地格、落地格」要和這兩個時刻對得上，才知道使用者改了哪一邊
    let manTo = false, manLand = false;
    {
      const gUse = Number.isFinite(gPxExp) ? gPxExp : NaN;
      // 邊緣用幾格來推：大約 0.035 秒的資料（30 fps 是 2 格，240 fps 是 9 格），不超過空中格數的一半
      const K = Math.max(2, Math.min(Math.round(0.035 * fps) + 1, Math.floor((b - a + 1) / 2)));
      // 邊緣的基準高度：腳「離開前一瞬間」和「落地後一瞬間」所在的高度，而不是整段的地面高度。
      // 踮腳蹬地、腳尖先著地時，模型的腳尖點會比平踩時高 2–3 cm（實拍量到的）；
      // 用整段的地面高度往回推，會把起跳算早、落地算晚，而且拍得再快也不會消失。
      const W = Math.max(2, Math.round(0.05 * fps));
      const localOff = (from, to, g0) => {
        const v = []; for (let k = from; k <= to; k++) if (k >= 0 && k < n && !gapMask[k] && Number.isFinite(footRaw[k])) v.push(g0 - footRaw[k]);
        if (!v.length) return 0;
        v.sort((x, y) => x - y);
        const m = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
        return Math.max(-thr, Math.min(thr, m));
      };
      const oTo = localOff(a - W, a - 1, gB), oLand = localOff(b + 1, b + W, gA);
      // 緊鄰的那一格（還算在地上）如果就在基準高度上，離地一定在它之後；它高出一些才可能已經離地。
      // 所以往回推最多一格，再加上「以這一跳的速度升到那一格高度」的時間（留五成餘裕、容許一個抖動量）。
      // 拍得慢（基準只有兩三格可看）時分不出「踮著腳還在地上」和「剛離地」，就不放寬：離地一定落在相鄰兩格之間。
      const capOf = (near, v) => dt + (W >= 3 ? (1.5 * Math.max(0, Math.min(thr, near + sigmaRaw))) / v : 0);
      const nearTo = gB - footRaw[a - 1] - oTo, nearLand = gA - footRaw[b + 1] - oLand;
      let eT = null, eL = null;
      if (kind === 'jump' && Number.isFinite(gUse)) {
        // 主要做法：速度用整段滯空時間反推（v = g·T/2），再看邊緣那幾格的高度各自對應離地後多久。
        // 只看邊緣兩三格的斜率在 30 fps、小跳或收腳時很不穩（實拍上會把離地推早一兩格）。
        let gTo = dt / 2, gLand = dt / 2, v = NaN;
        const one = (k0, dir, g0, off, T) => {
          let sum = 0, cnt = 0;
          for (let i = 0; i < K; i++) {
            const k = k0 + dir * i; if (k < a || k > b) break; if (gapMask[k]) continue;
            const sdt = Math.abs(t[k] - t[k0]); if (sdt > T / 3) break;
            const disc = v * v - 2 * gUse * (g0 - footRaw[k] - off);
            if (disc < 0) continue; // 腳比拋物線的頂點還高：已經在收腳，這一格不能用
            sum += (v - Math.sqrt(disc)) / gUse - sdt; cnt++;
          }
          return cnt ? { tau: sum / cnt, cnt } : null;
        };
        for (let it = 0; it < 6; it++) {
          const T = t[b] - t[a] + gTo + gLand; v = (gUse * T) / 2;
          eT = one(a, 1, gB, oTo, T); eL = one(b, -1, gA, oLand, T);
          gTo = eT ? Math.max(0, Math.min(eT.tau, capOf(nearTo, v))) : dt / 2;
          gLand = eL ? Math.max(0, Math.min(eL.tau, capOf(nearLand, v))) : dt / 2;
        }
        const err = e => Math.hypot(0.15 * dt, (2.5 * sigmaRaw) / v / Math.sqrt(e.cnt));
        if (eT && !manTo) { tTo = t[a] - gTo; eTo = err(eT); }
        if (eL && !manLand) { tLand = t[b] + gLand; eLand = err(eL); }
      } else {
        // 不知道比例尺（沒有身高）或不是往上跳的一段：退回只看邊緣幾格的做法
        if (!manTo && kind === 'jump' && a + K - 1 <= b) {
          const ss = [], hs = []; for (let k = a; k < a + K; k++) { ss.push(t[k] - t[a]); hs.push(gB - footRaw[k] - oTo); }
          const e = edgeFit(ss, hs, gUse);
          if (e) { tTo = t[a] - Math.min(e.tau, capOf(nearTo, e.v)); eTo = Math.hypot(0.15 * dt, ((2.5 * sigmaRaw) / e.v) * Math.sqrt(1 / (K - 1) + 0.25)); }
        }
        if (!manLand && b - K + 1 >= a) {
          const ss = [], hs = []; for (let k = b; k > b - K; k--) { ss.push(t[b] - t[k]); hs.push(gA - footRaw[k] - oLand); }
          const e = edgeFit(ss, hs, gUse);
          if (e) { tLand = t[b] + Math.min(e.tau, capOf(nearLand, e.v)); eLand = Math.hypot(0.15 * dt, ((2.5 * sigmaRaw) / e.v) * Math.sqrt(1 / (K - 1) + 0.25)); }
        }
      }
      // 推不出來（從箱子上下來的那一段、收腳、缺格）：取相鄰兩格的中間，並標示
      if (tTo == null && !manTo) { tTo = (t[a - 1] + t[a]) / 2; eTo = 0.29 * (t[a] - t[a - 1]); notes.push('edge_fallback'); }
      if (tLand == null && !manLand) { tLand = (t[b] + t[b + 1]) / 2; eLand = 0.29 * (t[b + 1] - t[b]); notes.push('edge_fallback'); }
    }
    // 顯示用的格數跟著估計的時刻走：離地格＝時刻之後的第一格，落地格＝時刻（含）之後的第一格。
    // 高幀率時估計的時刻可以比「腳高於門檻」的範圍多出一兩格；格數不跟著走的話，使用者把落地格往後移一格，高度反而變小。
    { let k = a; while (k > 1 && t[k - 1] > tTo) k--; while (k < n - 1 && t[k] <= tTo) k++; auto.iTakeoff = k; }
    { let k = b + 1; while (k > 1 && t[k - 1] >= tLand) k--; while (k < n - 1 && t[k] < tLand) k++; auto.iLanding = k; }
    manTo = oOk && o.iTakeoff !== auto.iTakeoff; manLand = oOk && o.iLanding !== auto.iLanding;
    const manual = manTo || manLand;
    if (manTo) { a = o.iTakeoff; tTo = (t[a - 1] + t[a]) / 2; eTo = 0.29 * (t[a] - t[a - 1]); }
    if (manLand) { b = o.iLanding - 1; tLand = (t[b] + t[b + 1]) / 2; eLand = 0.29 * (t[b + 1] - t[b]); }
    const flightS = tLand - tTo;
    if (!(flightS >= P.minFlightS) || flightS > P.maxFlightS) {
      const rj = { reason: flightS > P.maxFlightS ? 'long' : 'short', t: tTo, flightS };
      // 滯空「太久」常常是慢動作影片沒有設定倍率：量一下這一段的重力，之後用來提示
      if (rj.reason === 'long' && b - a - 1 >= 5) {
        const gq = gravityFit(a, b); if (gq) { rj.gPx = gq.gPx; rj.gR2 = gq.r2; }
      }
      rejected.push(rj); continue;
    }
    let gapIn = 0; for (let k = Math.max(0, a - 2); k <= Math.min(n - 1, b + 2); k++) if (gapMask[k]) gapIn++;
    // 這一段有很多格沒抓到人（例如有人從鏡頭前走過）：腳的位置是補出來的，不能當成一跳
    if (gapIn > Math.max(2, 0.3 * (b - a + 1))) { rejected.push({ reason: 'occluded', t: tTo }); continue; }
    let edgeGap = false; for (const c of [a, b]) for (let k = Math.max(0, c - 3); k <= Math.min(n - 1, c + 3); k++) if (gapMask[k]) edgeGap = true;
    if (edgeGap) notes.push('edge_gap');

    const heightFlight = (G * flightS * flightS) / 8;
    const heightErrM = (G * flightS / 4) * Math.hypot(eTo, eLand);

    // 髖部：站立高度、反向動作的最低點、動作開始
    const chained = prevLanding != null && tTo - prevLanding <= P.chainGapS;
    const tPre0 = Math.max(t[0], tTo - 2.5, prevLanding != null ? prevLanding + 0.02 : -Infinity);
    let iS = 0; while (iS < a - 1 && t[iS] < tPre0) iS++;
    let iBottom = iS, tSearch = Math.max(tPre0, tTo - 1.5);
    for (let k = iS; k < a; k++) if (t[k] >= tSearch && hip[k] > hip[iBottom]) iBottom = k;
    const pre = []; for (let k = iS; k <= iBottom; k++) pre.push(hip[k]);
    const hipStand = chained ? NaN : pct(pre, 0.1);
    let cm = null;
    if (!chained && Number.isFinite(hipStand)) {
      const depthPx = hip[iBottom] - hipStand;
      if (depthPx >= P.minCmDepthFrac * bodyH) {
        const lim = Math.max(0.1 * depthPx, 0.008 * bodyH);
        let k = iBottom; while (k > iS && hip[k] - hipStand > lim) k--;
        let tOn = t[k];
        if (k < iBottom) { const y0 = hip[k] - hipStand, y1 = hip[k + 1] - hipStand; if (y1 > y0) tOn = t[k] + (t[k + 1] - t[k]) * clamp((lim - y0) / (y1 - y0), 0, 1); }
        const ttt = tTo - tOn;
        cm = { depthM: depthPx * mPerPx, tOnset: tOn, tBottom: t[iBottom], timeToTakeoffS: ttt, rsiMod: ttt > 0.05 ? heightFlight / ttt : NaN, eccS: t[iBottom] - tOn, conS: tTo - t[iBottom] };
      }
    }
    // 滯空中的軌跡（軀幹中點）：頂點、重力
    let apexY = Infinity, apexT = NaN, hipMin = Infinity;
    for (let k = a; k <= b; k++) { if (com[k] < apexY) { apexY = com[k]; apexT = t[k]; } if (hip[k] < hipMin) hipMin = hip[k]; }
    let fit = null;
    if (b - a - 1 >= 5) { const ts = [], ys = []; for (let k = a + 1; k <= b - 1; k++) if (!gapMask[k]) { ts.push(t[k]); ys.push(comRaw[k]); } fit = quadFit(ts, ys); }
    if (fit && fit.a > 0 && fit.r2 > 0.9 && fit.apexT > tTo && fit.apexT < tLand) { apexY = fit.apexY; apexT = fit.apexT; }
    const comAtTo = lerpAt(tTo, t, com);
    const heightTrajM = (comAtTo - apexY) * mPerPx;
    const hipRiseM = Number.isFinite(hipStand) ? (hipStand - hipMin) * mPerPx : NaN;
    if (kind === 'jump' && !(heightTrajM >= P.minHipRiseShare * heightFlight - 0.01)) { rejected.push({ reason: 'no_rise', t: tTo, flightS, gPx: fit && fit.a > 0 && fit.r2 > 0.97 ? 2 * fit.a : NaN }); continue; }
    // 落地姿勢
    // 比的是「剛離地」和「快落地」這兩個還在空中的時刻：腳一踩平，髖到踝的距離就會變（腳尖朝下時踝比較高），
    // 拿落地後的第一格來比，量到的是腳踩平了沒有，不是腿彎了沒有
    const legTo = leg[a], legLand = leg[b];
    const legStand = pct(Array.from(leg), 0.9);
    const bent = (legTo - legLand) / legStand;
    if (bent > P.bentLandingFrac) notes.push('bent_landing');
    let legMinAfter = Infinity; for (let k = b + 1; k < n && t[k] <= tLand + 0.6; k++) legMinAfter = Math.min(legMinAfter, leg[k]);
    const landingDepthFrac = Number.isFinite(legMinAfter) ? 1 - legMinAfter / legStand : NaN;

    const rec = {
      kind, index, iTakeoff: manTo ? o.iTakeoff : auto.iTakeoff, iLanding: manLand ? o.iLanding : auto.iLanding, auto, manual,
      tTakeoff: tTo, tLanding: tLand, flightS, heightM: heightFlight, heightErrM, vTakeoff: (G * flightS) / 2,
      tApex: apexT, heightTrajM, hipRiseM, cm,
      contactS: chained ? tTo - prevLanding : null,
      rsi: chained && tTo - prevLanding > 0.03 ? heightFlight / (tTo - prevLanding) : null,
      afterDrop: chained && prevKind === 'drop',
      gPx: fit && fit.a > 0 ? 2 * fit.a : NaN, gR2: fit ? fit.r2 : NaN, gAlt: (b - a - 1 >= 5 ? gravityFit(a, b)?.gPx : NaN) ?? NaN,
      groundPx: { before: gB, after: gA },
      bentLandingFrac: bent, landingDepthFrac, levelChange: lvl, dropHeightM: kind === 'jump' ? null : (gA - gB) * mPerPx, notes,
    };
    if (kind === 'jump') { num++; jumps.push(rec); } else others.push(rec);
    prevLanding = tLand; prevKind = kind;
  }

  // --- 重力檢查（影片速度有沒有設對）---
  let gs = jumps.filter(j => Number.isFinite(j.gPx) && j.gR2 > 0.9).map(j => j.gPx);
  if (!gs.length) gs = rejected.filter(r => Number.isFinite(r.gPx)).map(r => r.gPx);
  // 軀幹中點配不好（擺臂、收腿）時就沒有東西可以檢查，倍率只設對一半的慢動作影片會直接過關（實拍：8 倍的檔用 4 倍算，
  // 得到 48.8 cm 而且標成可信）。這時改看多點配出來的值：它在實拍上偏大 1.3–2 倍，所以只在「連偏大的值都明顯太小」時採用，
  // 也就是只用來抓「影片比設定的還慢」，不用來判斷太快。
  if (!gs.length) {
    const alt = [...jumps, ...others].map(j => j.gAlt).filter(Number.isFinite);
    if (alt.length && median(alt) / gPxExp < P.gravityOkRange[0]) gs = alt;
  }
  let gravity = { known: false };
  if (gs.length) {
    const gPx = median(gs), ratio = gPx / gPxExp;
    const [lo, hi] = P.gravityOkRange;
    gravity = {
      known: true, gPx, expectedPx: gPxExp, ratio, gMeasured: gPx * mPerPx,
      status: ratio < lo ? 'slower' : ratio > hi ? 'faster' : 'ok',
      // 實際的時間比設定的慢幾倍（>1：影片其實是慢動作，倍率設太小）
      timeFactor: Math.sqrt(1 / ratio),
    };
    // 最接近的常見倍率（2、4、8 倍或其倒數），給「用這個倍率重算」用
    const cand = [0.125, 0.25, 0.5, 1, 2, 4, 8];
    gravity.suggest = cand.reduce((bst, c) => (Math.abs(Math.log(c / gravity.timeFactor)) < Math.abs(Math.log(bst / gravity.timeFactor)) ? c : bst), 1);
  }

  // --- 可信度 ---
  for (const j of jumps) {
    let c = 2;
    if (fps < 50 || j.notes.includes('edge_fallback') || j.notes.includes('edge_gap') || j.heightErrM / Math.max(0.01, j.heightM) > 0.1) c = Math.min(c, 1);
    if (fps < 24 || j.notes.includes('bent_landing') || j.notes.includes('pose_gaps') || (gravity.known && gravity.status !== 'ok')) c = 0;
    j.confidence = ['low', 'medium', 'high'][c];
  }

  const hs = jumps.map(j => j.heightM);
  const best = hs.length ? Math.max(...hs) : NaN, avg = hs.length ? hs.reduce((s, v) => s + v, 0) / hs.length : NaN;
  const rsis = jumps.filter(j => j.rsi != null).map(j => j.rsi);
  const hipStandAll = pct(Array.from(hip).filter((_, i) => !air[i]), 0.1);
  return {
    ok: true, jumps, others, rejected,
    summary: {
      count: jumps.length, bestM: best, meanM: avg, bestIndex: hs.length ? hs.indexOf(best) + 1 : null,
      sdM: hs.length > 1 ? Math.sqrt(hs.reduce((s, v) => s + (v - avg) ** 2, 0) / (hs.length - 1)) : NaN,
      meanRsi: rsis.length ? rsis.reduce((s, v) => s + v, 0) / rsis.length : NaN, rsiCount: rsis.length,
      meanContactS: rsis.length ? jumps.filter(j => j.rsi != null).reduce((s, j) => s + j.contactS, 0) / rsis.length : NaN,
    },
    gravity,
    scale: { bodyHpx: bodyH, mPerPx, heightM },
    quality: { fps, dt, frames: n, posePct: valid / n, sigmaPx: sigma, thrPx: thr, smoothWin: wF },
    series: {
      t: Array.from(t),
      footM: Array.from(foot, (v, i) => (base[i] - v) * mPerPx),
      hipM: Array.from(hip, v => (hipStandAll - v) * mPerPx),
      air: Array.from(air),
    },
  };
}

/** 一格的時間誤差會讓高度差多少（公尺）：h = g·tf²/8 → dh = g·tf/4 · dtf。給說明文字用。 */
export function heightErrorPerFrame(heightM, fps) {
  const tf = Math.sqrt((8 * heightM) / G);
  return (G * tf) / 4 / fps;
}
