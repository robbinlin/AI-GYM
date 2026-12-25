// 高爾夫揮桿的事件（規格 9.7）：準備 AD、起桿 TA、上桿頂點 TOP、估計擊球時刻 IMP、收桿 FIN。純函式，不碰 DOM。
// 不用手速峰值當擊球：下桿時手在擊球前就開始減速，峰值比擊球早。擊球改用「手回到準備位置」。
import { handFn, speed2, speed3, peaks, subframe, argExt, stillRuns, crossing, mkEvent, clampI } from '../swing/events.js';
import { secToFrames } from '../swing/series.js';
import { J } from '../swing/vec.js';
import { median } from '../../core/signal.js';

export const GOLF_EV = {
  stillSpeed: 0.05,     // 準備：手速 < 0.05 身高／秒……
  stillSec: 0.4,        // ……持續 ≥ 0.4 秒
  stillBase: 0.1,       // 靜止判斷用前後 0.1 秒的位移換算速度（降低抖動的影響）
  adPoseSec: 0.2,       // 準備姿勢取靜止區段最後 0.2 秒
  taRise: 0.10, taHold: 0.10, taStart: 0.02,
  topBand: 0.05,
  finFrac: 0.10,
  minDownPeak: 1.0,     // 下桿手速峰值至少 1 身高／秒（約 1.7 m/s）
  minSec: 1.0,          // 兩次揮桿的峰值至少相隔 1 秒
  minRise: 0.25,        // 上桿頂點的手至少比準備時高 0.25 身高（排除空揮、晃桿）
};

/** 用前後 base 秒的位移換算的手速（身高／秒）：靜止判斷用，比逐格的中央差分不怕抖動。 */
export function slowSpeed(S, hf, U, base = GOLF_EV.stillBase) {
  const k = secToFrames(base, S.fps), v = new Float64Array(S.n);
  for (let i = 0; i < S.n; i++) { const lo = clampI(S, i - k), hi = clampI(S, i + k); const a = hf(lo), b = hf(hi); v[i] = hi > lo ? Math.hypot(b[0] - a[0], b[1] - a[1]) * S.fps / (hi - lo) / U : 0; }
  return v;
}

/**
 * 找出每一次揮桿。c：{ U, declared（'front'｜'side'）, hand（'R'｜'L'｜null） }
 * 回傳 { reps: [{ events: { AD, TA, TOP, IMP, FIN }, a, b, partial, extra }], handGuess, vh }
 */
export function findSwings(S, c) {
  const hf = handFn(S, 'two');
  const vh = speed2(S, hf, c.U);
  const vs = slowSpeed(S, hf, c.U);
  const ve = eventSpeed(S, c, vh);
  const pk = peaks(vh, S.fps, { minSec: GOLF_EV.minSec, relMin: 0.45, absMin: GOLF_EV.minDownPeak });
  const reps = [];
  const votes = { R: 0, L: 0 };
  for (const p of pk) {
    const r = swingAround(S, c, p.i, { hf, vh, vs, ve });
    if (!r) continue;
    reps.push(r);
    if (r.extra.handGuess) votes[r.extra.handGuess]++;
  }
  return { reps, handGuess: votes.L > votes.R ? 'L' : votes.R ? 'R' : null, vh };
}

/** 使用者在時間 t 補一次：t 前後 0.4 秒內手速最大的那一格當下桿峰值。 */
export function swingAt(S, t, c) {
  const hf = handFn(S, 'two');
  const vh = speed2(S, hf, c.U), vs = slowSpeed(S, hf, c.U), ve = eventSpeed(S, c, vh);
  const i0 = Math.round((t - S.t0) * S.fps), k = secToFrames(0.4, S.fps);
  const ip = argExt(vh, i0 - k, i0 + k, 'max');
  if (ip < 0) return null;
  // 使用者補的：不管手速夠不夠快、上桿夠不夠高、準備時手夠不夠低（自動找的會因為這些漏掉），
  // 但一樣要回到擊球位置、時間要合理（下桿 ≤ 0.8 秒、上桿 ≤ 2.5 秒、起桿在頂點之前），信心最多「中」（session.js）
  return swingAround(S, c, ip, { hf, vh, vs, ve }, true);
}
/**
 * 手停下來的時刻（上桿頂點）：把手的速度投影到「停下來之前的移動方向」，得到一個有正負號的速度
 * （停之前為正、往回揮之後為負），平滑約 0.03 秒後找它越過 0 的時刻（格內內插）。
 * 停下來那一刻速度的大小是 V 字形，直接取最小值很容易被抖動帶走；有正負號的速度在停點附近穿過 0，比較穩。
 */
export function stopTime(S, hf, i0, half) {
  const v = (i) => { const a = hf(Math.max(0, i - 1)), b = hf(Math.min(S.n - 1, i + 1)); return [(b[0] - a[0]) / 2, (b[1] - a[1]) / 2, ((b[2] ?? 0) - (a[2] ?? 0)) / 2]; };
  let u = [0, 0, 0];
  for (let i = Math.max(1, i0 - half); i < i0; i++) { const q = v(i); u = [u[0] + q[0], u[1] + q[1], u[2] + q[2]]; }
  const L = Math.hypot(...u);
  if (L < 1e-9) return i0;
  u = u.map(x => x / L);
  const lo = Math.max(1, i0 - half), hi = Math.min(S.n - 2, i0 + half);
  const raw = []; for (let i = lo; i <= hi; i++) { const q = v(i); raw.push(q[0] * u[0] + q[1] * u[1] + q[2] * u[2]); }
  const k = Math.max(0, Math.round(S.fps * 0.015));
  const sm = raw.map((_, j) => { let s = 0, c = 0; for (let m = Math.max(0, j - k); m <= Math.min(raw.length - 1, j + k); m++) { s += raw[m]; c++; } return s / c; });
  // 從最小值往兩邊找最靠近 i0 的正→負穿越
  let best = null;
  for (let j = 0; j < sm.length - 1; j++) if (sm[j] > 0 && sm[j + 1] <= 0) { const f = lo + j + sm[j] / (sm[j] - sm[j + 1]); if (best == null || Math.abs(f - i0) < Math.abs(best - i0)) best = f; }
  return best ?? i0;
}
/**
 * 起桿（規格 9.7 的 TA，抗抖動的做法）：手離開準備位置的距離 d(t) 在剛起桿時大約是 c·(t − t0)²，
 * 所以 √d 對時間是直線：取 d 在「抖動的 4 倍（至少 0.004 身高）」到 0.06 身高之間的格配直線，外插到 0 就是 t0。
 * 規格原本的做法（往回找到手速降到峰值 2%）在畫面雜訊 2 px、120 fps 時，手速的雜訊就超過門檻，會晚 30–50 毫秒。
 * 後方沿目標線：起桿時手主要朝鏡頭移動，改用 3D（世界座標）的手離開距離（÷ 1.7 m）。回傳 { f（小數格）, pm（秒） }。
 */
export function takeawayTime(S, c, hf, ad, i1) {
  const fps = S.fps;
  const side = c.declared === 'side';
  const pos = side ? (i) => { const w = S.world[i]; return [(w[J.lWr][0] + w[J.rWr][0]) / 2 / 1.7, (w[J.lWr][1] + w[J.rWr][1]) / 2 / 1.7, (w[J.lWr][2] + w[J.rWr][2]) / 2 / 1.7]; }
    : (i) => { const p = hf(i); return [p[0] / c.U, p[1] / c.U, 0]; };
  // 準備位置：靜止區段最後 0.3 秒（不要用整段：前一次收桿回來時手還在慢慢移動）
  const b0 = ad ? Math.min(ad.b, i1 - 1) : Math.max(0, i1 - secToFrames(0.2, fps));
  const a0 = Math.max(ad ? ad.a : 0, b0 - secToFrames(0.3, fps));
  const P0 = [0, 1, 2].map(k => median(Array.from({ length: b0 - a0 + 1 }, (_, j) => pos(a0 + j)[k])));
  const d = (i) => { const p = pos(i); return Math.hypot(p[0] - P0[0], p[1] - P0[1], p[2] - P0[2]); };
  // 準備姿勢的抖動（距離的標準差）
  const dd = []; for (let i = a0; i <= b0; i++) dd.push(d(i));
  const sd = dd.length > 2 ? Math.sqrt(dd.reduce((s, v) => s + v * v, 0) / dd.length) : 0;
  const lo = Math.max(0.004, 4 * sd), hi = Math.max(lo * 2.5, 0.06);
  // 從準備的最後一格往後，找到手離開超過 hi 的第一格；在那之前、離開超過 lo 的格拿來配直線
  let jh = b0; while (jh < S.n - 1 && d(jh) <= hi && jh < b0 + secToFrames(1.5, fps)) jh++;
  let k = jh; while (k > b0 && d(k - 1) > lo) k--;
  const xs = [], ys = [];
  for (let i = k; i <= jh; i++) { const v = d(i); if (v < lo || v > hi) continue; xs.push(i); ys.push(Math.sqrt(v)); }
  if (xs.length >= 3) {
    const n = xs.length, mx = xs.reduce((s, x) => s + x, 0) / n, my = ys.reduce((s, y) => s + y, 0) / n;
    let sxy = 0, sxx = 0; for (let j = 0; j < n; j++) { sxy += (xs[j] - mx) * (ys[j] - my); sxx += (xs[j] - mx) ** 2; }
    const b = sxx ? sxy / sxx : 0;
    if (b > 0) {
      const t0 = mx - my / b;
      // 外插的不確定（2 倍標準誤差）：殘差 ÷ 斜率，加上離資料中心越遠越不準
      let sse = 0; for (let j = 0; j < n; j++) sse += (ys[j] - (my + b * (xs[j] - mx))) ** 2;
      const se = n > 2 ? Math.sqrt(sse / (n - 2)) / b * Math.sqrt(1 / n + (t0 - mx) ** 2 / sxx) : 0;
      if (t0 <= jh && t0 >= b0 - secToFrames(0.4, fps)) return { f: Math.max(0, t0), pm: Math.max(0.5 / fps, (k - t0) / fps / 2, 2 * se / fps) };
    }
  }
  return { f: k, pm: Math.max(0.5 / fps, (jh - k) / fps / 2) };
}
/** 兩手腕中點的 3D 位置（世界座標，以髖中點為原點）。 */
export const worldHand = (S) => (i) => { const w = S.world[clampI(S, i)]; return [(w[J.lWr][0] + w[J.rWr][0]) / 2, (w[J.lWr][1] + w[J.rWr][1]) / 2, (w[J.lWr][2] + w[J.rWr][2]) / 2]; };
/**
 * 起桿與收桿用的手速。正面：畫面上的手速。後方沿目標線：起桿與擊球前後手主要是朝鏡頭或遠離鏡頭移動，
 * 畫面上幾乎看不到，所以改用世界座標（3D）的手速（÷ 1.7 m 換成身高／秒；門檻都是相對峰值的比例，單位不影響）。
 */
export function eventSpeed(S, c, vh) {
  if (c.declared !== 'side') return vh;
  const v = speed3(S, (i) => { const w = S.world[i]; return [(w[J.lWr][0] + w[J.rWr][0]) / 2, (w[J.lWr][1] + w[J.rWr][1]) / 2, (w[J.lWr][2] + w[J.rWr][2]) / 2]; });
  for (let i = 0; i < v.length; i++) v[i] /= 1.7;
  return v;
}

function swingAround(S, c, ip, { hf, vh, vs, ve }, lenient = false) {
  const fps = S.fps, F = (s) => secToFrames(s, fps);
  const y = (i) => hf(i)[1], x = (i) => hf(i)[0];
  // 上桿頂點附近：下桿峰值前 2 秒內手最高的那一格
  let iHi = -1, yHi = Infinity;
  for (let i = clampI(S, ip - F(2.0)); i < ip; i++) if (y(i) < yHi) { yHi = y(i); iHi = i; }
  if (iHi < 0 || iHi >= ip - 1) return null;
  // 上桿手速峰值：頂點前 1.5 秒內最大
  const iBs = argExt(vh, iHi - F(1.5), iHi, 'max');
  if (iBs < 0) return null;
  // 上桿頂點：上桿峰值與下桿峰值之間手速最小
  const iTop = argExt(c.declared === 'side' ? ve : vh, iBs, ip, 'min');
  if (iTop <= iBs || iTop >= ip) return null;
  // 後方沿目標線：頂點附近手主要沿目標線（朝鏡頭）移動，畫面上的速度很小，改用 3D 的手位置找停點
  const topF = c.declared === 'side' ? stopTime(S, worldHand(S), iTop, F(0.08)) : stopTime(S, hf, iTop, F(0.08));
  const vt = c.declared === 'side' ? ve : vh;
  const vmin = vt[iTop], band = vmin + GOLF_EV.topBand * vt[argExt(vt, iTop, ip, 'max')];
  let la = iTop, lb = iTop;
  while (la > iBs && vt[la - 1] < band) la--;
  while (lb < ip && vt[lb + 1] < band) lb++;
  const pmTop = Math.max(0.5 / fps, (lb - la) / fps / 2);
  // 起桿：往回找到「手速一路 ≥ 上桿峰值 10%」的起點 i1，再往回找到手速降到峰值 2%（或抖動底線）的 i2
  const iBe = argExt(ve, iHi - F(1.5), iHi, 'max');
  const vb = ve[iBe];
  // 「手速一路 ≥ 上桿峰值 10%」的起點：用平滑過（約 0.05 秒）的手速，避免準備時的抖動被當成已經開始
  // 用前後 0.05 秒的位移換算的速度（3D 的世界座標抖動在 120 fps 時比門檻還大，逐格的速度不能用）
  const posE = c.declared === 'side' ? (() => { const wh = worldHand(S); return (i) => { const w = wh(i); return [w[0] / 1.7, w[1] / 1.7, w[2] / 1.7]; }; })() : (i) => { const p = hf(i); return [p[0] / c.U, p[1] / c.U, 0]; };
  const kk = Math.max(1, Math.round(fps * 0.05));
  const veS = (i) => { const a = posE(clampI(S, i - kk)), b = posE(clampI(S, i + kk)); return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * fps / (2 * kk); };
  const vbS = Math.max(...Array.from({ length: Math.max(1, iHi - Math.max(0, iHi - F(1.5))) }, (_, j) => veS(Math.max(0, iHi - F(1.5)) + j)));
  let i1 = iBe;
  while (i1 > 0 && veS(i1 - 1) >= GOLF_EV.taRise * vbS) i1--;
  // 準備：起桿前的靜止區段（用位移換算的手速）
  const runs = stillRuns(vs, GOLF_EV.stillSpeed, GOLF_EV.stillSec, fps, 0, i1);
  const ad = runs.length ? runs[runs.length - 1] : null;
  const ta = takeawayTime(S, c, hf, ad, i1);
  const taF = ta.f, i2 = Math.floor(taF);
  const pmTa = Math.max(0.5 / fps, ta.pm);
  // 頂點的手要比準備時明顯高（排除晃桿與偵測跳動）
  const adEnd = ad ? Math.max(ad.a, Math.min(ad.b, Math.floor(taF) - 1)) : Math.max(0, i2 - F(0.2));
  const adFrames = [];
  for (let i = Math.max(ad ? ad.a : 0, adEnd - F(GOLF_EV.adPoseSec) + 1); i <= adEnd; i++) adFrames.push(i);
  if (!adFrames.length) adFrames.push(adEnd);
  const hx0 = median(adFrames.map(i => x(i))), hy0 = median(adFrames.map(i => y(i)));
  if (!lenient && (hy0 - yHi) / c.U < GOLF_EV.minRise) return null;
  // 準備時手要在肩膀以下夠低（大約大腿高度；高於「肩膀往下半個軀幹」就不是準備姿勢，例如收桿後把手放下來的那一段）
  const shY = median(adFrames.map(i => (S.img[i][J.lSh][1] + S.img[i][J.rSh][1]) / 2)), hipY = median(adFrames.map(i => (S.img[i][J.lHip][1] + S.img[i][J.rHip][1]) / 2));
  if (!lenient && !(hy0 > shY + 0.5 * (hipY - shY))) return null;
  // 慣用手：起桿後手往哪邊走。正面（胸口朝鏡頭）：往畫面左＝右手球員。後方：準備時右肩比較靠近鏡頭＝右手。
  let handGuess = null, tgtSign = 1;
  const dxBack = x(iBs) - x(Math.round(taF));
  if (c.declared === 'side') {
    const zr = median(adFrames.map(i => S.world[i][J.rSh][2])), zl = median(adFrames.map(i => S.world[i][J.lSh][2]));
    handGuess = zr >= zl ? 'R' : 'L';
  } else handGuess = dxBack < 0 ? 'R' : 'L';
  tgtSign = dxBack < 0 ? 1 : -1;   // 目標在畫面的哪一側（正面視角；起桿往反方向）
  const ballSign = Math.sign(hx0 - median(adFrames.map(i => (S.img[i][J.lHip][0] + S.img[i][J.rHip][0]) / 2))) || 1;
  // 估計擊球時刻：正面＝手的 x 越過準備時的 x；後方＝手到準備位置的畫面距離最小
  let impF = null;
  if (c.declared === 'side') {
    const d = new Float64Array(S.n).fill(Infinity);
    for (let i = iTop; i <= clampI(S, ip + F(0.3)); i++) d[i] = Math.hypot(x(i) - hx0, y(i) - hy0);
    const im = argExt(d, iTop + 1, clampI(S, ip + F(0.3)), 'min');
    impF = im > 0 ? subframe(d, im) : null;
  } else {
    const xs = new Float64Array(S.n);
    for (let i = 0; i < S.n; i++) xs[i] = x(i);
    const dir = Math.sign(hx0 - x(iTop)) || 1;
    impF = crossing(xs, hx0, iTop, dir, clampI(S, ip + F(0.4)));
  }
  if (impF == null) return null;   // 手沒有回到準備位置：不是一次完整的揮桿（晃桿、試揮到一半）；補的也一樣
  // 時間要合理：下桿（頂點到擊球）≤ 0.8 秒、上桿（起桿到頂點）≤ 2.5 秒，起桿在頂點之前（排除收桿後把手放下來的那一段被當成下桿）
  if (impF != null && (impF - topF > F(0.8) || topF - taF > F(2.5) || taF >= topF)) return null;
  const ev = {};
  ev.AD = mkEvent(S, adEnd, { pm: F(GOLF_EV.adPoseSec) / fps / 2, conf: ad ? 'high' : 'low', note: ad ? null : 'noAddress' });
  ev.TA = mkEvent(S, taF, { pm: pmTa, conf: ad ? 'high' : 'mid' });
  ev.TOP = mkEvent(S, topF, { pm: pmTop });
  ev.IMP = impF == null ? null : mkEvent(S, impF, { pm: Math.max(0.5 / fps, 0.004) });
  if (ev.IMP) {
    const vDown = ve[argExt(ve, iTop, clampI(S, Math.ceil(impF) + F(0.1)), 'max')];
    let fi = Math.ceil(impF);
    while (fi < S.n - 1 && ve[fi] >= GOLF_EV.finFrac * vDown) fi++;
    ev.FIN = fi < S.n - 1 ? mkEvent(S, fi) : null;
  }
  const partial = !ad || !ev.IMP || !ev.FIN;
  const a = clampI(S, (ad ? ad.a : i2) - F(0.2)), b = clampI(S, (ev.FIN ? ev.FIN.i : ip) + F(0.3));
  return { events: ev, a, b, partial, extra: { handGuess, tgtSign, ballSign, adFrames, ip, iBs, hand0: [hx0, hy0], peakDown: vh[ip], peakBack: vb } };
}
