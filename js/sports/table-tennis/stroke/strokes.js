// 找出每一拍（功能 C，規格 8.3）：手腕速度的峰值 → 擊球格、持拍手。
// 以網球的 js/sports/tennis/strokes.js（findStrokes、swingLike、wristSpeed）為範本，差別：
//   - 峰值視窗與兩拍最小間隔改成以秒為單位（桌球 0.12 秒與 0.40 秒；網球是 10 格與 32 格、每秒 30 格）
//   - swingLike 的手腕位移門檻由參數傳入（桌球 0.15 m；網球 0.3 m）
//   - 最低手腕速度 1.5 m/s（桌球的揮拍比網球小）
// 平台請求（PLATFORM_REQUESTS.md）：網球的 findStrokes／swingLike 加以秒為單位的可選參數並把這些函式搬到 shared，之後改成重新匯出。
import { J, sides } from './series.js';
import { sub, dist, mid, horiz, heading, wrapDeg, len } from './vec.js';

export const STROKE_TT = {
  minSpeed: 1.5,       // m/s，手腕相對骨盆的速度
  peakHalfSec: 0.25,   // 峰值要是前後 0.25 秒內最大（規格起點 0.12 秒；公開影片上引拍與還原也有尖峰，改 0.25，見 TEST_REPORT）
  minGapSec: 0.50,     // 兩拍至少相隔 0.50 秒（規格起點 0.40；多球練習兩拍隔 0.6–1 秒仍分得開）
  visMin: 0.5,         // 自動判斷持拍手時，只算手腕可見度 ≥ 0.5 的尖峰（被擋住的手腕會亂跳）
  relMin: 0.45,        // 門檻跟著這個人的揮拍速度：上四分位數的 0.45 倍
  swingDisp: 0.15,     // swingLike：擊球前後 0.1 秒手腕位移 ≥ 0.15 m
  swingTurn: 20,       // 或肩膀轉動 ≥ 20°
  edgeSec: 0.15,       // 太靠近影片頭尾的不算
};

/** 每一格的手腕速度（m/s，中央差分）。 */
export function wristSpeed(S, joint) {
  const v = new Float64Array(S.n);
  for (let i = 0; i < S.n; i++) {
    const a = S.world[Math.max(0, i - 1)][joint], b = S.world[Math.min(S.n - 1, i + 1)][joint];
    const d = Math.min(S.n - 1, i + 1) - Math.max(0, i - 1);
    v[i] = d ? dist(a, b) * S.fps / d : 0;
  }
  return v;
}
function peaks(v, minSpeed, half) {
  const out = [];
  for (let i = 2; i < v.length - 2; i++) {
    if (v[i] < minSpeed) continue;
    let isMax = true;
    for (let k = Math.max(0, i - half); k <= Math.min(v.length - 1, i + half); k++) if (v[k] > v[i] || (v[k] === v[i] && k < i)) { isMax = false; break; }
    if (isMax) out.push({ c: i, peak: v[i] });
  }
  return out;
}
/** 肩線、髖線的方位角（度）。 */
export const shoulderHeading = (p) => heading(horiz(sub(p[J.rSh], p[J.lSh])));
export const hipHeading = (p) => heading(horiz(sub(p[J.rHip], p[J.lHip])));

/** 這個速度尖峰像不像揮拍：擊球前後手腕移動夠多，或肩膀有轉。兩個都不成立才排除。 */
export function swingLike(S, c, hand, o = STROKE_TT) {
  const at = (i) => S.world[Math.max(0, Math.min(S.n - 1, i))];
  const wr = sides(hand).hit.wr;
  const w = Math.max(1, Math.round(0.1 * S.fps));
  const rel = (i) => { const p = at(i); return sub(p[wr], mid(p[J.lHip], p[J.rHip])); };
  const disp = len(sub(rel(c + w), rel(c - w)));
  let acc = 0, mn = 0, mx = 0;
  const a = Math.round(0.2 * S.fps), b = Math.round(0.17 * S.fps);
  for (let i = c - a; i < c + b; i++) { acc += wrapDeg(shoulderHeading(at(i + 1)) - shoulderHeading(at(i))); mn = Math.min(mn, acc); mx = Math.max(mx, acc); }
  return disp >= o.swingDisp || mx - mn >= o.swingTurn;
}

/**
 * 回傳 { hand, handAuto, handGuess, strokes: [{ c, t, peak }], speedL, speedR }
 * opts.hand：'R'／'L' 指定持拍手；不給就用「哪隻手揮得比較快」判斷。其他參數見 STROKE_TT。
 */
export function findStrokes(S, opts = {}) {
  const o = { ...STROKE_TT, ...opts };
  const empty = { hand: opts.hand || 'R', handAuto: !opts.hand, strokes: [], speedL: new Float64Array(0), speedR: new Float64Array(0) };
  if (S.n < Math.round(0.6 * S.fps)) return empty;
  const half = Math.max(1, Math.round(o.peakHalfSec * S.fps));
  const minGap = Math.max(1, Math.round(o.minGapSec * S.fps));
  const speedL = wristSpeed(S, J.lWr), speedR = wristSpeed(S, J.rWr);
  const pl = peaks(speedL, o.minSpeed, half), pr = peaks(speedR, o.minSpeed, half);
  const vis = (c, j) => S.img?.[c]?.[j]?.[3] ?? 1;
  const score = (ps, j) => ps.filter(p => vis(p.c, j) >= o.visMin).reduce((s, p) => s + p.peak * p.peak, 0);
  const handGuess = score(pr, J.rWr) >= score(pl, J.lWr) ? 'R' : 'L';
  const hand = opts.hand || handGuess;
  let cand = hand === 'R' ? pr : pl;
  if (cand.length) {
    const top = cand.map(p => p.peak).sort((a, b) => b - a);
    const ref = top[Math.min(top.length - 1, Math.floor(top.length * 0.25))];
    const thr = Math.max(o.minSpeed, ref * o.relMin);
    cand = cand.filter(p => p.peak >= thr);
  }
  cand.sort((a, b) => a.c - b.c);
  const kept = [];
  for (const p of cand) {
    const last = kept[kept.length - 1];
    if (last && p.c - last.c < minGap) { if (p.peak > last.peak) kept[kept.length - 1] = p; }
    else kept.push(p);
  }
  const edge = Math.round(o.edgeSec * S.fps);
  const strokes = kept.filter(p => p.c >= edge && p.c <= S.n - 1 - edge && swingLike(S, p.c, hand, o)).map(p => ({ c: p.c, t: S.t0 + p.c / S.fps, peak: p.peak }));
  return { hand, handAuto: !opts.hand, handGuess, strokes, speedL, speedR };
}
