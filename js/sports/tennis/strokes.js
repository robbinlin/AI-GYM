// 找出每一次揮拍：手腕速度的峰值 → 擊球格、慣用手、拍型。
import { J, sides } from './series.js';
import { sub, dist, mid, horiz, norm, dot, heading, wrapDeg, len } from './vec.js';

export const TYPE_NAME = { forehand: '正拍', backhand1: '單手反拍', backhand2: '雙手反拍', serve: '發球／高壓', unknown: '未分類' };
export const MIN_SPEED = 2.5;     // m/s，手腕相對骨盆的速度
const PEAK_HALF = 10;            // 峰值要是前後 10 格內最大
const MIN_GAP = 32;              // 兩拍至少相隔的格數（約 1 秒）；更近的只留比較快的那一個，避免把引拍或收拍當成另一拍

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

function peaks(v, minSpeed) {
  const out = [];
  for (let i = 2; i < v.length - 2; i++) {
    if (v[i] < minSpeed) continue;
    let isMax = true;
    for (let k = Math.max(0, i - PEAK_HALF); k <= Math.min(v.length - 1, i + PEAK_HALF); k++) if (v[k] > v[i] || (v[k] === v[i] && k < i)) { isMax = false; break; }
    if (isMax) out.push({ c: i, peak: v[i] });
  }
  return out;
}

/** 肩線、髖線的方位角（度）。 */
export const shoulderHeading = (p) => heading(horiz(sub(p[J.rSh], p[J.lSh])));
export const hipHeading = (p) => heading(horiz(sub(p[J.rHip], p[J.lHip])));

/** 判斷拍型。回傳 { type, twoHand, rot（擊球前肩膀轉了幾度，正＝往正拍方向）, side } */
export function classify(S, c, hand) {
  const { hit, off } = sides(hand);
  const at = (i) => S.world[Math.max(0, Math.min(S.n - 1, i))];
  // 發球／高壓：擊球前後手腕高過頭
  let above = -Infinity;
  for (let i = c - 3; i <= c + 3; i++) { const p = at(i); above = Math.max(above, p[hit.wr][1] - p[J.nose][1]); }
  // 雙手：擊球前兩隻手腕一直貼在一起
  const gaps = [];
  for (let i = c - 8; i <= c + 1; i++) { const p = at(i); gaps.push(dist(p[hit.wr], p[off.wr])); }
  gaps.sort((a, b) => a - b);
  const twoHand = gaps[Math.floor(gaps.length / 2)] < 0.17;
  // 肩膀往哪邊轉：右手正拍從上面看是逆時針
  const rotRaw = wrapDeg(shoulderHeading(at(c)) - shoulderHeading(at(c - 10)));
  const rot = hand === 'L' ? -rotRaw : rotRaw;
  // 引拍時持拍手在身體哪一側（沿肩線量，持拍側為正）
  let side = 0, cnt = 0;
  for (let i = c - 12; i <= c - 4; i++) {
    const p = at(i);
    const lat = norm(horiz(sub(p[hit.sh], p[off.sh])));
    side += dot(sub(p[hit.wr], mid(p[hit.sh], p[off.sh])), lat); cnt++;
  }
  side /= cnt;
  let type;
  if (above > 0.05) type = 'serve';
  else {
    const fore = Math.abs(rot) > 15 ? rot > 0 : side > 0;
    type = fore && !twoHand ? 'forehand' : twoHand ? 'backhand2' : 'backhand1';
    if (twoHand && fore && Math.abs(rot) > 30) type = 'forehand'; // 準備時雙手扶拍，轉向仍是正拍
  }
  return { type, twoHand, rot, side, above };
}

/**
 * 回傳 { hand, strokes: [{ c, peak, type, auto: {…} }], speedL, speedR, handAuto }
 * opts.hand：'R'／'L' 指定慣用手；不給就用「哪隻手揮得比較快」判斷。
 */
export function findStrokes(S, opts = {}) {
  if (S.n < 20) return { hand: opts.hand || 'R', handAuto: !opts.hand, strokes: [], speedL: new Float64Array(0), speedR: new Float64Array(0) };
  const speedL = wristSpeed(S, J.lWr), speedR = wristSpeed(S, J.rWr);
  const minSpeed = opts.minSpeed ?? MIN_SPEED;
  const pl = peaks(speedL, minSpeed), pr = peaks(speedR, minSpeed);
  const score = (ps) => ps.reduce((s, p) => s + p.peak * p.peak, 0);
  const handAuto = score(pr) >= score(pl) ? 'R' : 'L';
  const hand = opts.hand || handAuto;
  let cand = hand === 'R' ? pr : pl;
  // 門檻跟著這個人的揮拍速度調整，避免把撿球、拍球當成一拍
  if (cand.length) {
    const top = cand.map(p => p.peak).sort((a, b) => b - a);
    const ref = top[Math.min(top.length - 1, Math.floor(top.length * 0.25))];
    const thr = Math.max(minSpeed, ref * (opts.relMin ?? 0.45));
    cand = cand.filter(p => p.peak >= thr);
  }
  cand.sort((a, b) => a.c - b.c);
  const kept = [];
  for (const p of cand) {
    const last = kept[kept.length - 1];
    if (last && p.c - last.c < MIN_GAP) { if (p.peak > last.peak) kept[kept.length - 1] = p; }
    else kept.push(p);
  }
  // 太靠近影片開頭或結尾的，前後動作不完整，不列入；手幾乎沒移動、肩膀也沒轉的尖峰不是揮拍
  const strokes = kept.filter(p => p.c >= 8 && p.c <= S.n - 5 && swingLike(S, p.c, hand)).map(p => {
    const auto = classify(S, p.c, hand);
    return { c: p.c, peak: p.peak, type: auto.type, auto };
  });
  return { hand, handAuto: !opts.hand, handGuess: handAuto, strokes, speedL, speedR };
}

/**
 * 這個速度尖峰像不像揮拍。偵測偶爾會讓手腕在一兩格內跳一下，速度很高，但手其實沒有移動多少、肩膀也沒有轉。
 * 兩個條件都不成立才排除，寧可多留（多出來的可以手動移除）。
 */
export function swingLike(S, c, hand) {
  const at = (i) => S.world[Math.max(0, Math.min(S.n - 1, i))];
  const wr = sides(hand).hit.wr;
  const rel = (i) => { const p = at(i); return sub(p[wr], mid(p[J.lHip], p[J.rHip])); };
  const disp = len(sub(rel(c + 6), rel(c - 6)));
  let acc = 0, mn = 0, mx = 0;
  for (let i = c - 12; i < c + 10; i++) { acc += wrapDeg(shoulderHeading(at(i + 1)) - shoulderHeading(at(i))); mn = Math.min(mn, acc); mx = Math.max(mx, acc); }
  return disp >= 0.3 || mx - mn >= 25;
}

/** 這一拍的擊球方向（水平單位向量）：擊球前後持拍手腕的移動方向。 */
export function hitDirection(S, c, hand) {
  const { hit } = sides(hand);
  const a = S.world[Math.max(0, c - 3)][hit.wr], b = S.world[Math.min(S.n - 1, c + 2)][hit.wr];
  const d = horiz(sub(b, a));
  return len(d) > 1e-4 ? norm(d) : [0, 0, -1];
}
