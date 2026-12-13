// 矯正版骨架：拿球員自己的動作，只修正診斷出來的問題，其他節奏保留。
// 這是用規則推算的示意，不是真人示範。
import { J, sides } from './series.js';
import { add, sub, mul, lerp, norm, cross, dot, len, horiz, rotY, rotAxis, smoothstep, bump, UP } from './vec.js';
import { shMid, hipMid, forward, trunkLean } from './metrics.js';

const UPPER = Array.from({ length: 23 }, (_, i) => i);          // 0–22：頭、肩、手臂、手
const FEET = [J.lAnk, J.rAnk, J.lHeel, J.rHeel, J.lToe, J.rToe];
export const TURN_TARGET = 65, LEAN_TARGET = 8, KNEE_DROP = 0.10;
/** 哪些問題會做矯正（依拍型）。反拍、發球只做扶正與膝蓋。 */
export const CORRECTABLE = { forehand: ['turn', 'lean', 'knee', 'offPrep', 'offImpact', 'finish'], backhand1: ['lean', 'knee'], backhand2: ['lean', 'knee'], serve: ['knee'] };

function moveHand(p, s, target, w) {
  const d = mul(sub(target, p[s.wr]), w);
  for (const j of [s.wr, s.index, s.pinky, s.thumb]) p[j] = add(p[j], d);
}
function kneeIK(hip, knee0, ankle, hip0, fwd) {
  const l1 = len(sub(knee0, hip0)), l2 = len(sub(ankle, knee0));
  const axis0 = norm(sub(ankle, hip0));
  let bend = sub(sub(knee0, hip0), mul(axis0, dot(sub(knee0, hip0), axis0)));
  if (len(bend) < 0.01) bend = fwd;
  const v = sub(ankle, hip);
  const d = Math.min(len(v), l1 + l2 - 1e-4), axis = norm(v);
  bend = norm(sub(bend, mul(axis, dot(bend, axis))));
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  return add(add(hip, mul(axis, a)), mul(bend, h));
}

/**
 * 修正一格。p0：這一格原本的 33 個關節；t：距離擊球格的格數。
 * ctx：{ hand, type, fix: Set(要修的問題), metrics, dir（擊球方向） }
 */
export function correctFrame(p0, t, ctx) {
  const p = p0.map(q => q.slice());
  const { hit, off } = sides(ctx.hand);
  const fix = ctx.fix;
  if (fix.has('turn')) {
    const deficit = Math.max(0, TURN_TARGET - ctx.metrics.turn);
    const ruleSign = -(ctx.hand === 'L' ? -1 : 1) * (ctx.type === 'forehand' ? 1 : -1);
    const sign = ctx.metrics.turn > 10 && ctx.metrics.turnSign ? ctx.metrics.turnSign : ruleSign;
    const ang = sign * deficit * bump(t, -30, -13, -2);
    if (Math.abs(ang) > 0.01) {
      const pivot = hipMid(p);
      for (const j of UPPER) p[j] = rotY(p[j], pivot, ang);
      for (const j of [J.lHip, J.rHip]) p[j] = rotY(p[j], pivot, ang * 0.4);
      for (const j of [J.lKnee, J.rKnee]) p[j] = rotY(p[j], pivot, ang * 0.2);
    }
  }
  if (fix.has('lean')) {
    const L = trunkLean(p);
    if (L > LEAN_TARGET) {
      const pivot = hipMid(p);
      const axis = norm(cross(sub(shMid(p), pivot), UP));
      for (const j of UPPER) p[j] = rotAxis(p[j], pivot, axis, L - LEAN_TARGET);
    }
  }
  if (fix.has('knee')) {
    const drop = KNEE_DROP * bump(t, -26, -9, 3);
    if (drop > 1e-4) {
      const fwd = forward(p);
      const hip0 = [p[J.lHip], p[J.rHip]], knee0 = [p[J.lKnee], p[J.rKnee]];
      for (let j = 0; j < 33; j++) if (!FEET.includes(j) && j !== J.lKnee && j !== J.rKnee) p[j] = [p[j][0], p[j][1] - drop, p[j][2]];
      p[J.lKnee] = kneeIK(p[J.lHip], knee0[0], p[J.lAnk], hip0[0], fwd);
      p[J.rKnee] = kneeIK(p[J.rHip], knee0[1], p[J.rAnk], hip0[1], fwd);
    }
  }
  if (fix.has('offPrep')) {
    const w = smoothstep(-28, -20, t) * (1 - smoothstep(-8, -5, t));
    if (w > 1e-3) {
      const sm = shMid(p), lat = norm(horiz(sub(p[off.sh], sm)));
      const wr = add(add(add(sm, mul(ctx.dir, 0.42)), mul(lat, 0.12)), mul(UP, -0.06));
      const el = add(lerp(p[off.sh], wr, 0.5), mul(UP, -0.06));
      p[off.el] = lerp(p[off.el], el, w);
      moveHand(p, off, wr, w);
    }
  }
  if (fix.has('offImpact')) {
    const w = smoothstep(-5, 3, t) * (1 - smoothstep(10, 16, t));
    if (w > 1e-3) {
      const sm = shMid(p), fwd = forward(p), lat = norm(horiz(sub(p[off.sh], sm)));
      const wr = add(add(add(sm, mul(fwd, 0.18)), mul(UP, -0.18)), mul(lat, 0.05));
      const el = add(add(add(p[off.sh], mul(UP, -0.24)), mul(fwd, 0.06)), mul(lat, 0.04));
      p[off.el] = lerp(p[off.el], el, w);
      moveHand(p, off, wr, w);
    }
  }
  if (fix.has('finish')) {
    const w = smoothstep(1, 9, t);
    if (w > 1e-3) {
      const fwd = forward(p);
      const wr = add(add(p[off.sh], mul(UP, 0.20)), mul(fwd, 0.08));
      const el = add(add(p[J.nose], mul(fwd, 0.16)), mul(UP, -0.10));
      p[hit.el] = lerp(p[hit.el], el, w);
      moveHand(p, hit, wr, w);
    }
  }
  return p;
}

/** 建立一拍的矯正版：回傳 at(i) 函式（i 是整段序列的格數）。 */
export function makeCorrected(at, c, ctx) {
  const cache = new Map();
  return (i) => {
    if (!cache.has(i)) cache.set(i, correctFrame(at(i), i - c, ctx));
    return cache.get(i);
  };
}
