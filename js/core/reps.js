// 槓鈴軌跡 → 位移、速度、每一下的 VBT 指標。純函式。
import { fillGaps, resampleUniform, savgol, sgWindowFor, median, mean } from './signal.js';

const G = 9.81;

/**
 * 把追蹤結果整理成等間隔的位移／速度／加速度序列。
 * samples: [{ t, x, y }]（像素，y 向下為正；追丟的格為 NaN）
 * opts: { mPerPx, smoothSec, maxGapSec }
 * 回傳 { t, x, y, vx, vy, ay, dt, fps, quality }；x、y 單位公尺，y 向上為正，原點在第一格。
 */
export function buildKinematics(samples, opts) {
  const mPerPx = opts.mPerPx;
  const n = samples.length;
  const t = samples.map(s => s.t);
  const rawX = samples.map(s => s.x), rawY = samples.map(s => s.y);
  const valid = rawY.filter(Number.isFinite).length;
  const fx = fillGaps(rawX), fy = fillGaps(rawY);
  // 連續追丟太久的區段，內插出來的速度不可信，記下來讓後面排除
  const maxGap = opts.maxGapSec ?? 0.2;
  const gapMask = new Uint8Array(n);
  let longGaps = 0;
  for (let i = 0; i < n;) {
    if (Number.isFinite(rawY[i])) { i++; continue; }
    let j = i;
    while (j < n && !Number.isFinite(rawY[j])) j++;
    const dur = (t[Math.min(j, n - 1)] ?? t[n - 1]) - (t[Math.max(0, i - 1)] ?? t[0]);
    if (dur > maxGap) { for (let k = i; k < j; k++) gapMask[k] = 1; longGaps++; }
    i = j;
  }
  const dts = [];
  for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const dt = median(dts);
  const fps = 1 / dt;
  // 時間戳異常（重複或掉格）
  let dropped = 0;
  for (const d of dts) if (d > dt * 1.6) dropped += Math.round(d / dt) - 1;
  const x0 = fx.values[0], y0 = fy.values[0];
  const mx = Array.from(fx.values, v => (v - x0) * mPerPx);
  const my = Array.from(fy.values, v => -(v - y0) * mPerPx);
  const rx = resampleUniform(t, mx, dt), ry = resampleUniform(t, my, dt);
  const rg = resampleUniform(t, Array.from(gapMask), dt);
  const win = sgWindowFor(fps, opts.smoothSec ?? 0.25);
  const order = 3;
  const y = savgol(ry.v, win, order, 0, dt);
  const x = savgol(rx.v, win, order, 0, dt);
  const vy = savgol(ry.v, win, order, 1, dt);
  const vx = savgol(rx.v, win, order, 1, dt);
  // 加速度用較寬的視窗，二階導數對雜訊很敏感
  const winA = sgWindowFor(fps, (opts.smoothSec ?? 0.25) * 1.4);
  const ay = savgol(ry.v, winA, order, 2, dt);
  return {
    t: ry.t, x, y, vx, vy, ay, dt, fps, win,
    gap: Array.from(rg.v, v => v > 0.5),
    quality: { frames: n, tracked: valid, trackedPct: n ? valid / n : 0, filled: fy.filled, longGaps, dropped },
  };
}

/**
 * 找出向心（上升）區段。
 * 起訖點不能直接用「速度 > 0」：槓鈴停在底部或頂部時，追蹤雜訊會讓速度在 0 附近抖動，
 * 起點會被拉進停頓期，平均速度就被低估。做法：
 *   1. 先用明確的速度門檻 vThr 找出確定在上升的核心區段。
 *   2. 從核心兩端往外延伸，只在「速度持續單調下降且仍大於 0」時才繼續；
 *      一碰到雜訊造成的回彈就停。這樣起點會落在速度剛離開雜訊底的地方。
 */
function risingSegments(k, opts) {
  const { t, y, vy } = k;
  const n = t.length;
  const vThr = opts.vThr ?? 0.05;
  const cores = [];
  let i = 0;
  while (i < n) {
    if (vy[i] > vThr) {
      let e = i;
      while (e < n - 1 && vy[e + 1] > vThr) e++;
      cores.push({ s: i, e });
      i = e + 1;
    } else i++;
  }
  // 合併：兩個核心之間速度只是短暫掉到門檻下、沒有真的往下走（卡點）
  const merged = [];
  for (const c of cores) {
    const last = merged[merged.length - 1];
    if (last) {
      const gap = t[c.s] - t[last.e];
      let lo = Infinity, vmin = Infinity;
      for (let j = last.e; j <= c.s; j++) { if (y[j] < lo) lo = y[j]; if (vy[j] < vmin) vmin = vy[j]; }
      const dip = y[last.e] - lo;
      if (gap <= (opts.mergeGapSec ?? 0.5) && dip <= (opts.mergeDipM ?? 0.015) && vmin > -vThr) { last.e = c.e; continue; }
    }
    merged.push({ ...c });
  }
  // 往外延伸到速度剛離開雜訊底的地方
  for (const c of merged) {
    const floor = opts.extFloor ?? 0, tol = opts.extTol ?? 0;
    let s = c.s;
    while (s > 0 && vy[s - 1] > floor && vy[s - 1] < vy[s] + tol) s--;
    let e = c.e;
    while (e < n - 1 && vy[e + 1] > floor && vy[e + 1] < vy[e] + tol) e++;
    c.s = s; c.e = e;
  }
  return merged;
}

/**
 * 切出每一下並計算指標。
 * opts: { minRomM, relRom, exercise }
 * 回傳 reps: [{ index, tStart, tBottom?, tEnd, rom, duration, mv, mpv, pv, tPeak, ... }]
 */
export function detectReps(k, opts = {}) {
  const { t, x, y, vy, ay, dt } = k;
  const n = t.length;
  if (n < 5) return [];
  let cands = risingSegments(k, opts).map(seg => ({ ...seg, rom: y[seg.e] - y[seg.s] }));
  // （可選）中途停住又再拉：兩段上升間隔很短、第二段起點明顯比第一段起點高 → 併成一下（硬舉用；預設不做）
  if (opts.mergeHitch) cands = mergeHitches(cands, k, opts.mergeHitch);
  const minRom = opts.minRomM ?? 0.10;
  let ok = cands.filter(c => c.rom >= minRom && !k.gap.slice(c.s, c.e + 1).some(Boolean));
  // （可選）水平位移大於垂直行程的上升段不算一下（臥推的出槓、回槓是橫移；預設不做）
  if (opts.maxDxRatio != null) ok = ok.filter(c => Math.abs(x[c.e] - x[c.s]) <= opts.maxDxRatio * c.rom);
  if (!ok.length) return [];
  // 以「較大的那幾下」為基準，排除出槓、回槓、調整站位這些小動作
  const roms = ok.map(c => c.rom).sort((a, b) => a - b);
  const refRom = roms[Math.floor(roms.length * 0.75)];
  ok = ok.filter(c => c.rom >= refRom * (opts.relRom ?? 0.6));
  const reps = [];
  for (const c of ok) {
    const s = c.s, e = c.e;
    const duration = t[e] - t[s];
    // 太短或快得不合理的區段是追蹤跳動，不是真的一下
    if (duration < (opts.minDurSec ?? 0.2) || (y[e] - y[s]) / duration > (opts.maxMv ?? 3.5)) continue;
    // 向心階段
    let pv = -Infinity, ip = s, sum = 0, cnt = 0;
    for (let i = s; i <= e; i++) { if (vy[i] > pv) { pv = vy[i]; ip = i; } sum += vy[i]; cnt++; }
    const rom = y[e] - y[s];
    const mv = rom / duration;
    // 推進階段：從起點到加速度第一次低於 -g（之後只是在「放掉」槓鈴）
    let ie = e;
    for (let i = ip; i <= e; i++) { if (ay[i] < -G) { ie = i; break; } }
    let mpv = mv;
    if (ie > s) mpv = (y[ie] - y[s]) / (t[ie] - t[s]);
    // 卡點：第一個速度高峰之後、最高速度之前的速度低谷
    let sticking = null;
    {
      let firstPeak = -1;
      for (let i = s + 1; i < e; i++) { if (vy[i] >= vy[i - 1] && vy[i] > vy[i + 1] && vy[i] > 0.05) { firstPeak = i; break; } }
      if (firstPeak > 0 && firstPeak < e - 2) {
        let lo = Infinity, il = -1;
        for (let i = firstPeak + 1; i < e; i++) { if (vy[i] < lo) { lo = vy[i]; il = i; } if (vy[i] > vy[firstPeak] * 1.02) break; }
        if (il > 0 && lo < vy[firstPeak] * 0.85 && il < e - 1) {
          sticking = { t: t[il], v: lo, atRomPct: (y[il] - y[s]) / rom, dropPct: 1 - lo / vy[firstPeak] };
        }
      }
    }
    // 離心階段：向心起點之前的下降區段
    let es = s;
    while (es > 0 && vy[es - 1] <= 0.01) es--;
    // 往前找到真正開始下降的那一格（速度開始明顯為負）
    let ecStart = es, ecEnd = s;
    while (ecStart < s && vy[ecStart] > -0.03) ecStart++;
    while (ecEnd > ecStart && vy[ecEnd] > -0.03) ecEnd--;
    let ecc = null;
    if (ecEnd > ecStart) {
      const er = y[ecStart] - y[ecEnd];
      if (er >= rom * 0.5) {
        let peakDown = 0;
        for (let i = ecStart; i <= ecEnd; i++) if (-vy[i] > peakDown) peakDown = -vy[i];
        ecc = { tStart: t[ecStart], tEnd: t[ecEnd], rom: er, duration: t[ecEnd] - t[ecStart], mv: er / Math.max(dt, t[ecEnd] - t[ecStart]), pv: peakDown, pause: t[s] - t[ecEnd] };
      }
    }
    // 槓鈴路徑的水平偏移：以這一下的起點（離心起點，沒有就用向心起點）為基準
    const a0 = ecc ? ecStart : s;
    const xRef = x[a0];
    let xMin = Infinity, xMax = -Infinity;
    for (let i = a0; i <= e; i++) { const d = x[i] - xRef; if (d < xMin) xMin = d; if (d > xMax) xMax = d; }
    reps.push({
      ...(c.hitch ? { hitch: c.hitch } : {}),
      iStart: s, iEnd: e, iPeak: ip, iEccStart: ecc ? ecStart : null,
      tStart: t[s], tEnd: t[e], tPeak: t[ip],
      rom, duration, mv, mpv, pv,
      timeToPeak: t[ip] - t[s],
      propulsivePct: (t[ie] - t[s]) / duration,
      sticking, ecc,
      xAtBottom: x[s] - xRef, xAtTop: x[e] - xRef, xMin, xMax, xRange: xMax - xMin,
    });
  }
  reps.forEach((r, i) => { r.index = i + 1; });
  return reps;
}

/**
 * 併掉「中途停住又再拉」：前一段終點到後一段起點不到 maxGapSec，而且後一段的起點比前一段的起點高 minRiseM 以上。
 * 併起來的段落帶 hitch: { tStart, tEnd }（停住的那一段時間）。
 */
function mergeHitches(cands, k, o) {
  const { t, y } = k;
  const maxGap = o.maxGapSec ?? 0.4, minRise = o.minRiseM ?? 0.15;
  const out = [];
  for (const c of cands) {
    const last = out[out.length - 1];
    const minSeg = o.minSegM ?? 0.10;
    if (last && t[c.s] - t[last.e] < maxGap && y[c.s] - y[last.s] > minRise && last.rom >= minSeg && c.rom >= minSeg && y[c.s] <= y[last.e]) {
      last.hitch = { tStart: t[last.e], tEnd: t[c.s] };
      last.e = c.e; last.rom = y[last.e] - y[last.s];
      continue;
    }
    out.push({ ...c });
  }
  return out;
}

/** 整組摘要：最快的一下、速度流失、平均值。 */
export function summarizeSet(reps, key = 'mv') {
  if (!reps.length) return null;
  const vals = reps.map(r => r[key]);
  const best = Math.max(...vals);
  const iBest = vals.indexOf(best);
  const last = vals[vals.length - 1];
  const first = vals[0];
  return {
    count: reps.length,
    best, bestRep: iBest + 1, first, last,
    mean: mean(vals),
    lossFromBestPct: best > 0 ? (best - last) / best * 100 : 0,
    lossFromFirstPct: first > 0 ? (first - last) / first * 100 : 0,
    pctOfBest: vals.map(v => (best > 0 ? v / best * 100 : 0)),
    meanRom: mean(reps.map(r => r.rom)),
    romCv: reps.length > 1 ? sd(reps.map(r => r.rom)) / mean(reps.map(r => r.rom)) * 100 : 0,
  };
}

function sd(a) { const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / Math.max(1, a.length - 1)); }
