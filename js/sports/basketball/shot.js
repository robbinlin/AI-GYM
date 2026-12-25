// 籃球投籃的事件（規格 9.4）：下沉最低 DIP、定點 SP、估計出手 REL、離地 TO、落地 LD、最高點 AP。純函式，不碰 DOM。
// 每一次投籃＝投籃手速度的一個峰值，而且峰值時手腕高於肩膀（排除運球、傳球）。沒有偵測球。
import { J, sides } from '../swing/vec.js';
import { handFn, speed2, peaks, subframe, argExt, mkEvent, clampI, refinePeak } from '../swing/events.js';
import { ang2, P } from '../swing/plane.js';
import { secToFrames } from '../swing/series.js';
import { analyzeJumps } from '../../core/jump.js';

export const BK_EV = { minSec: 1.2, absMin: 1.2, relMin: 0.45, dipWin: 1.5, spFrac: 0.15, apexMinFrames: 5, apexResid: 0.01 };

const kneeAng = (p, side) => ang2(p[side.hip], p[side.knee], p[side.ank]);
const elbowAng = (p, s) => ang2(p[s.sh], p[s.el], p[s.wr]);

/** 慣用手：兩手腕中點的速度峰值（手腕在肩膀以上）那一刻，哪一隻手腕比較高就投了幾票。 */
function guessHand(S, U) {
  const v = speed2(S, handFn(S, 'two'), U);
  let r = 0, l = 0;
  for (const p of peaks(v, S.fps, { minSec: BK_EV.minSec, absMin: BK_EV.absMin * 0.7 })) {
    const q = S.img[p.i];
    if (Math.min(q[J.rWr][1], q[J.lWr][1]) > Math.min(q[J.rSh][1], q[J.lSh][1])) continue;
    if (q[J.rWr][1] < q[J.lWr][1]) r++; else l++;
  }
  return l > r ? 'L' : 'R';
}

/** 找出每一次投籃。c：{ U, hand, declared } */
export function findShots(S, c) {
  const handGuess = guessHand(S, c.U);
  const hand = c.hand || handGuess;
  const hf = handFn(S, 'one', hand), v = speed2(S, hf, c.U), { hit } = sides(hand);
  const jumps = jumpsOf(S, c);
  const reps = [];
  for (const p of peaks(v, S.fps, { minSec: BK_EV.minSec, absMin: BK_EV.absMin, relMin: BK_EV.relMin })) {
    const q = S.img[p.i];
    if (!(q[hit.wr][1] < q[hit.sh][1])) continue;   // 峰值時手腕要高於肩膀
    const r = shotAround(S, c, hand, p.i, v, jumps);
    if (r) reps.push(r);
  }
  return { reps, handGuess, v };
}
export function shotAt(S, t, c) {
  const hand = c.hand || 'R';
  const hf = handFn(S, 'one', hand), v = speed2(S, hf, c.U);
  const i0 = Math.round((t - S.t0) * S.fps), k = secToFrames(0.4, S.fps);
  const ip = argExt(v, i0 - k, i0 + k, 'max');
  return ip < 0 ? null : shotAround(S, c, hand, ip, v, jumpsOf(S, c));
}

/** 用垂直跳的離地／落地（js/core/jump.js）找滯空；跳投本來就會往前飄，放寬「不是原地跳」的限制。 */
export function jumpsOf(S, c) {
  const frames = [];
  for (let i = 0; i < S.n; i++) frames.push({ t: S.t0 + i / S.fps, lm: S.gap[i] ? null : S.img[i] });
  const r = analyzeJumps(frames, { heightM: c.heightM || 1.7, params: { levelChangeFrac: 0.25 } });
  return r.ok ? [...r.jumps, ...r.others].filter(j => Number.isFinite(j.tTakeoff) && Number.isFinite(j.tLanding)).sort((a, b) => a.tTakeoff - b.tTakeoff) : [];
}

function shotAround(S, c, hand, ip, v, jumps) {
  const fps = S.fps, F = (s) => secToFrames(s, fps), { hit, off } = sides(hand);
  const relF = refinePeak(S, handFn(S, 'one', hand, true), c.U, ip) ?? subframe(v, ip), tRel = S.t0 + relF / fps;
  // 出手前後 2 格手肘要 ≥ 140°，否則事件最多「中」
  let elbowOk = false; for (let i = ip - 2; i <= ip + 2; i++) if (elbowAng(P(S, i), hit) >= 140) elbowOk = true;
  const ev = { REL: mkEvent(S, relF, { pm: Math.max(0.5 / fps, 0.015), conf: elbowOk ? 'high' : 'mid' }) };
  // 下沉最低：出手前 1.5 秒內，兩腳較彎的那隻膝蓋角最小
  // 正面看膝蓋是朝鏡頭彎的，角度量不準：改用髖中點最低的那一格
  const knee = c.declared === 'front' ? (i) => -(P(S, i)[J.lHip][1] + P(S, i)[J.rHip][1]) : (i) => Math.min(kneeAng(P(S, i), hit), kneeAng(P(S, i), off));
  // 最低點附近通常很平，抖動會讓最小值亂跳：先平滑約 0.08 秒，± 值取「離最小值 1° 以內（正面：0.3% 身高）」那一段的一半
  const kw = Math.max(1, Math.round(fps * 0.04)), lo0 = clampI(S, ip - F(BK_EV.dipWin));
  const ks = []; for (let i = lo0; i < ip; i++) { let s = 0, n = 0; for (let m = i - kw; m <= i + kw; m++) { s += knee(clampI(S, m)); n++; } ks.push(s / n); }
  let iDip = -1, kMin = Infinity;
  ks.forEach((k, j) => { if (k < kMin) { kMin = k; iDip = lo0 + j; } });
  if (iDip >= 0) {
    const band = c.declared === 'front' ? 0.006 * c.U : 1;
    let a = iDip, b = iDip; while (a > lo0 && ks[a - 1 - lo0] < kMin + band) a--; while (b < ip - 1 && ks[b + 1 - lo0] < kMin + band) b++;
    ev.DIP = mkEvent(S, iDip, { pm: Math.max(0.5 / fps, (b - a) / fps / 2) });
  }
  // 定點：DIP 到 REL 之間、手腕高於肩膀的區段裡，手肘角最後一個區域最小值
  let iSP = null, oneMotion = false;
  if (iDip >= 0) {
    const el = (i) => elbowAng(P(S, i), hit);
    const k = Math.max(1, Math.round(fps * 0.02));
    const elS = (i) => { let s = 0, n = 0; for (let m = i - k; m <= i + k; m++) { s += el(clampI(S, m)); n++; } return s / n; };
    // 區域最小值：前後 0.05 秒內最小（平台上取最後一格）
    const w = Math.max(1, Math.round(fps * 0.05));
    for (let i = ip - 1; i > iDip; i--) {
      const p = P(S, i);
      if (!(p[hit.wr][1] < p[hit.sh][1])) continue;
      const e = elS(i);
      let isMin = true;
      for (let m = Math.max(0, i - w); m <= Math.min(ip, i + w); m++) if (elS(m) < e - 1e-9) { isMin = false; break; }
      // 下沉之後手肘要先伸直一些再彎回來（至少 10°）才算有停頓點；一路伸直的一段式在下沉時就已經是最彎
      if (isMin) { let mx = -Infinity; for (let m = iDip; m < i; m++) mx = Math.max(mx, elS(m)); if (!(mx >= e + 10)) isMin = false; }
      if (isMin) { iSP = i; break; }
    }
    // 區域最小值要比出手時明顯彎（差 ≥ 15°），否則算一段式
    if (iSP != null && el(ip) - el(iSP) < 15) iSP = null;
    if (iSP == null) {
      oneMotion = true;
      for (let i = iDip; i < ip; i++) { const p = P(S, i), q = P(S, i + 1); if (p[hit.wr][1] >= p[J.nose][1] && q[hit.wr][1] < q[J.nose][1]) { iSP = i + (p[hit.wr][1] - p[J.nose][1]) / (p[hit.wr][1] - q[hit.wr][1]); break; } }
    }
    if (iSP != null) ev.SP = mkEvent(S, iSP, { pm: Math.max(0.5 / fps, 0.02), conf: oneMotion ? 'mid' : 'high', note: oneMotion ? 'oneMotion' : null });
  }
  // 滯空：出手前後的那一跳
  const j = jumps.find(x => tRel >= x.tTakeoff - 0.3 && tRel <= x.tLanding + 0.1);
  let ground = null;
  if (j) {
    const fTo = (j.tTakeoff - S.t0) * fps, fLd = (j.tLanding - S.t0) * fps;
    ev.TO = mkEvent(S, fTo, { pm: Math.max(0.5 / fps, j.takeoffErrS || 0) });
    ev.LD = mkEvent(S, fLd, { pm: Math.max(0.5 / fps, j.landingErrS || 0) });
    // 最高點：滯空中髖中點高度配拋物線（≥ 5 格、殘差 ≤ 0.01 U）；配不好就用中點
    const ts = [], ys = [];
    for (let i = Math.ceil(fTo) + 1; i <= Math.floor(fLd) - 1; i++) { const p = P(S, i); ts.push(i); ys.push((p[J.lHip][1] + p[J.rHip][1]) / 2); }
    let apF = null, apNote = 'mid';
    if (ts.length >= BK_EV.apexMinFrames) {
      const q = quad(ts, ys);
      if (q && q.a > 0 && q.resid <= BK_EV.apexResid * c.U && q.vertex > fTo && q.vertex < fLd) { apF = q.vertex; apNote = null; }
    }
    if (apF == null) apF = (fTo + fLd) / 2;
    ev.AP = mkEvent(S, apF, { pm: apNote ? Math.max(0.5 / fps, (fLd - fTo) / fps * 0.1) : Math.max(0.5 / fps, 0.008), conf: apNote ? 'mid' : 'high', note: apNote ? 'apexMid' : null });
    ground = j.groundPx?.before ?? null;
  }
  // 地面：起跳前站立時腳的最低點（footLowY）的中位數
  const iA = ev.TO ? Math.round(ev.TO.fi) : ip;
  const gs = []; for (let i = clampI(S, iA - F(0.6)); i < clampI(S, iA - F(0.1)); i++) { const p = P(S, i); gs.push(Math.max(...[J.lHeel, J.rHeel, J.lToe, J.rToe].map(x => p[x][1]))); }
  gs.sort((a, b) => a - b);
  const groundY = gs.length ? gs[gs.length >> 1] : ground;
  // 籃框方向：出手時手腕往哪邊動（畫面 x）
  const a1 = P(S, ip - 1)[hit.wr][0], b1 = P(S, ip + 1)[hit.wr][0];
  const hoopSign = Math.sign(b1 - a1) || 1;
  const a = clampI(S, ip - F(1.8)), b = clampI(S, ip + F(1.2));
  return { events: ev, a, b, partial: ip - F(1.0) < 0 || ip + F(0.3) > S.n - 1, extra: { hand, ip, oneMotion, groundY, hoopSign, jumped: !!j, jump: j ? { heightM: j.heightM, flightS: j.flightS } : null, peak: v[ip] } };
}
function quad(xs, ys) {
  const n = xs.length, m = xs.reduce((s, x) => s + x, 0) / n;
  let s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) { const x = xs[i] - m; s1 += x; s2 += x * x; s3 += x ** 3; s4 += x ** 4; y0 += ys[i]; y1 += ys[i] * x; y2 += ys[i] * x * x; }
  const M = [[s4, s3, s2], [s3, s2, s1], [s2, s1, n]], R = [y2, y1, y0];
  const det = (A) => A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  const D = det(M); if (Math.abs(D) < 1e-12) return null;
  const sol = [0, 1, 2].map(k => det(M.map((r, i) => r.map((v, j) => (j === k ? R[i] : v)))) / D);
  const [a, b, cc] = sol;
  let sse = 0; for (let i = 0; i < n; i++) { const x = xs[i] - m; sse += (ys[i] - (a * x * x + b * x + cc)) ** 2; }
  return { a, b, c: cc, vertex: m - b / (2 * a), resid: Math.sqrt(sse / n) };
}
