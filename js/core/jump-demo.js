// 模擬的垂直跳資料（側面、火柴人）：有已知的離地／落地時刻，給單元測試與「先看示範」用。
// 這是運動學模型畫出來的關節點，不是真人：它只能證明演算法在理想訊號加雜訊下算得對，不是準確度證據。
import { G } from './jump.js';

function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
function gauss(r) { let u = 0, v = 0; while (u === 0) u = r(); v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
const hermite = (p0, m0, p1, m1, T, u) => {
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * T * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * T * m1;
};
const cosEase = u => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, u)))) / 2;

// 人體尺寸（公尺）
const H0 = 0.93;      // 站立時髖高
const ANK = 0.08;     // 平腳時踝高
const LSEG = 0.44;    // 大腿＝小腿
const TORSO = 0.52, HEAD = 0.22;
const RISE = 0.10;    // 踮腳讓髖多升的高度
/** 模型的「身高」：讓 腳踝→鼻子 = 0.89 × 身高（和程式換算比例的假設一致）。 */
export const SYNTH_STATURE = (H0 - ANK + TORSO + HEAD) / 0.89;

/**
 * 產生時間表。jumps 的每一項：
 *   { at（開始下蹲的時刻）, height（滯空時間對應的高度，公尺）, depth（下蹲深度）, down, up（下蹲、蹬伸各花幾秒）,
 *     absorb（落地緩衝秒數）, landDepth, recover, bend（落地時腿比起跳時短幾公尺：屈膝落地）,
 *     chain: true（接在上一跳的緩衝最低點直接起跳：連續跳）, dropFrom（從多高的箱子走下來，公尺；這一項就是「落下」不是跳） }
 */
function buildPlan(jumps) {
  const plan = []; let prev = null;
  for (const j of jumps) {
    const p = { depth: 0.30, down: 0.45, up: 0.28, absorb: 0.22, landDepth: 0.20, recover: 0.5, bend: 0, height: 0.35, ...j };
    if (p.dropFrom) {
      p.tC = p.at; p.v0 = 0; p.rise = 0; p.box = p.dropFrom;
      p.tf = Math.sqrt((2 * (p.dropFrom + p.bend)) / G);
    } else {
      p.rise = RISE; p.box = 0;
      p.tfNominal = Math.sqrt((8 * p.height) / G);
      p.v0 = (G * p.tfNominal) / 2;
      // 屈膝落地：腳要等髖比起跳時低 bend 才碰到地
      p.tf = p.bend > 0 ? (p.v0 + Math.sqrt(p.v0 * p.v0 + 2 * G * p.bend)) / G : p.tfNominal;
      if (p.chain && prev) { p.tA = p.tB = prev.tE; p.bottom = prev.landBottom; }
      else { p.tA = p.at; p.tB = p.tA + p.down; p.bottom = H0 - p.depth; }
      p.tC = p.tB + p.up;
    }
    p.tD = p.tC + p.tf;
    p.tE = p.tD + p.absorb;
    p.landBottom = H0 - p.landDepth;
    p.tF = p.tE + p.recover;
    p.vLand = p.v0 - G * p.tf;
    p.hipLand = H0 + p.rise + p.box + p.v0 * p.tf - 0.5 * G * p.tf * p.tf; // = H0 + rise − bend
    plan.push(p); prev = p;
  }
  return plan;
}

/** 某一刻的姿勢（公尺，y 向上）：髖高、腳尖／腳踝／腳跟高。 */
function stateAt(t, plan) {
  let hip = H0, toe = 0, rise = 0, box = 0, air = false;
  // 還沒走下箱子之前，人站在箱子上
  const drop = plan.find(p => p.dropFrom && t < p.tC);
  if (drop) return { hip: H0 + drop.box, toe: drop.box, ank: drop.box + ANK, heel: drop.box, air: false };
  for (let k = 0; k < plan.length; k++) {
    const p = plan[k], next = plan[k + 1];
    if (!p.dropFrom && t >= p.tA && t < p.tB) { hip = H0 - p.depth * cosEase((t - p.tA) / (p.tB - p.tA)); break; }
    if (!p.dropFrom && t >= p.tB && t < p.tC) { hip = hermite(p.bottom, 0, H0 + p.rise, p.v0, p.tC - p.tB, (t - p.tB) / (p.tC - p.tB)); rise = Math.min(p.rise, Math.max(0, hip - H0)); break; }
    if (t >= p.tC && t < p.tD) {
      const tau = t - p.tC, u = tau / p.tf;
      hip = H0 + p.rise + p.box + p.v0 * tau - 0.5 * G * tau * tau;
      toe = hip - (H0 + p.rise) + p.bend * u * u; // 腿在空中逐漸收短
      rise = p.rise; air = true; break;
    }
    if (t >= p.tD && t < p.tE) {
      hip = hermite(p.hipLand, p.vLand, p.landBottom, 0, p.tE - p.tD, (t - p.tD) / (p.tE - p.tD));
      rise = Math.min(RISE, Math.max(0, hip - H0)); break;
    }
    if (t >= p.tE && t < p.tF && !(next && next.chain)) { hip = p.landBottom + (H0 - p.landBottom) * cosEase((t - p.tE) / (p.tF - p.tE)); break; }
  }
  return air ? { hip, toe, ank: toe + ANK + rise, heel: toe + 1.2 * rise, air } : { hip, toe: 0, ank: ANK + rise, heel: 1.2 * rise, air };
}

/** 其他動作（測「不該被當成跳」用）：只蹲不跳、踮腳、原地踏步。回傳 (t) → { hip, feet: [近側, 遠側] 各 { toe, ank, heel } } */
function otherMotion(kind) {
  if (kind === 'squats') return t => { const u = (t % 2.4) / 2.4; const d = 0.35 * cosEase(u < 0.5 ? u * 2 : 2 - u * 2); const f = { toe: 0, ank: ANK, heel: 0 }; return { hip: H0 - d, feet: [f, f] }; };
  if (kind === 'calf') return t => { const u = (t % 1.6) / 1.6; const r = RISE * cosEase(u < 0.5 ? u * 2 : 2 - u * 2); const f = { toe: 0, ank: ANK + r, heel: 1.2 * r }; return { hip: H0 + r, feet: [f, f] }; };
  if (kind === 'march') return t => {
    const u = (t % 1.2) / 1.2; const lift = x => 0.18 * cosEase(x < 0.5 ? x * 2 : 2 - x * 2);
    const a = u < 0.5 ? lift(u * 2) : 0, b = u >= 0.5 ? lift((u - 0.5) * 2) : 0;
    return { hip: H0, feet: [{ toe: a, ank: ANK + a, heel: a }, { toe: b, ank: ANK + b, heel: b }] };
  };
  return null;
}

function landmarks(hipH, feet, o, noise, r) {
  // 側面、面向畫面右邊；近側 = 左
  const { pxPerM, groundY, x0 } = o;
  const P = (x, y) => [x0 + x * pxPerM, groundY - y * pxPerM];
  const lm = Array.from({ length: 33 }, () => [x0, groundY, 0, 0.9]);
  const crouch = Math.max(0, H0 - hipH);
  const lean = 0.35 * crouch;
  const set = (i, xy, vis) => { lm[i] = [xy[0] + noise * gauss(r), xy[1] + noise * gauss(r), 0, vis]; };
  const sides = [{ sh: 11, el: 13, wr: 15, hip: 23, kn: 25, ank: 27, heel: 29, toe: 31, ear: 7, dx: 0, vis: 0.95 }, { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, ank: 28, heel: 30, toe: 32, ear: 8, dx: 0.03, vis: 0.7 }];
  sides.forEach((S, k) => {
    const f = feet[k];
    const hx = -0.02 - 0.5 * lean + S.dx, ax = -0.04 + S.dx;
    const d = Math.min(2 * LSEG - 1e-6, Math.hypot(ax - hx, hipH - f.ank));
    const mx = (hx + ax) / 2, my = (hipH + f.ank) / 2, off = Math.sqrt(Math.max(0, LSEG * LSEG - (d / 2) ** 2));
    const nx = (hipH - f.ank) / d, ny = -(ax - hx) / d; // 垂直於髖→踝，朝前（+x）
    set(S.hip, P(hx, hipH), S.vis);
    set(S.kn, P(mx + nx * off, my + ny * off), S.vis);
    set(S.ank, P(ax, f.ank), S.vis);
    set(S.heel, P(ax - 0.05, f.heel), S.vis * 0.9);
    set(S.toe, P(ax + 0.17, f.toe), S.vis * 0.9);
    const sx = hx + lean + 0.02, sy = hipH + TORSO * Math.cos(Math.min(0.9, lean * 2));
    set(S.sh, P(sx, sy), S.vis);
    set(S.el, P(sx + 0.03, sy - 0.28), S.vis * 0.9);
    set(S.wr, P(sx + 0.06, sy - 0.54), S.vis * 0.9);
    set(S.ear, P(sx + 0.03, sy + 0.17), S.vis);
    if (k === 0) { set(0, P(sx + 0.1, sy + HEAD), 0.95); for (const i of [1, 2, 3, 4, 5, 6, 9, 10]) set(i, P(sx + 0.08, sy + HEAD + 0.02), 0.9); }
  });
  for (const i of [17, 18, 19, 20, 21, 22]) lm[i] = [...lm[i % 2 ? 15 : 16]];
  return lm;
}

/**
 * 產生影格。
 * o.fps：真實幀率；o.timeScale：把時間戳乘上這個數（模擬「慢動作影片卻設成正常速度」）；
 * o.noisePx：關節點抖動（像素標準差）；o.phase：第一格的時間位移（秒），用來讓離地落在格與格之間的不同位置。
 */
export function makeJumpFrames(o = {}) {
  const opt = { fps: 60, duration: null, noisePx: 1.5, seed: 7, pxPerM: 330, groundY: 1150, x0: 330, width: 720, height: 1280, phase: 0, timeScale: 1, jumps: [{ at: 1.0, height: 0.35 }], motion: null, dropFrames: [], ...o };
  const r = rng(opt.seed);
  const plan = opt.motion ? [] : buildPlan(opt.jumps);
  const other = opt.motion ? otherMotion(opt.motion) : null;
  const duration = opt.duration ?? (plan.length ? plan[plan.length - 1].tF + 0.8 : 6);
  const frames = [];
  const drop = new Set(opt.dropFrames);
  for (let i = 0; ; i++) {
    const tr = opt.phase + i / opt.fps;
    if (tr > duration) break;
    let hipH, feet;
    if (other) ({ hip: hipH, feet } = other(tr));
    else { const s = stateAt(tr, plan); hipH = s.hip; const f = { toe: s.toe, ank: s.ank, heel: s.heel }; feet = [f, f]; }
    const lm = drop.has(i) ? null : landmarks(hipH, feet, opt, opt.noisePx, r);
    frames.push({ t: tr * opt.timeScale, lm, world: null });
  }
  const truth = plan.map(p => ({
    drop: !!p.dropFrom, tTakeoff: p.tC * opt.timeScale, tLanding: p.tD * opt.timeScale, flightS: p.tf * opt.timeScale,
    heightM: p.dropFrom ? null : (G * p.tf * p.tf) / 8, nominalHeightM: p.dropFrom ? null : p.height,
    depthM: p.chain || p.dropFrom ? null : p.depth, tOnset: p.chain || p.dropFrom ? null : p.tA * opt.timeScale, bend: p.bend,
  }));
  return { frames, truth, width: opt.width, height: opt.height, fps: opt.fps / opt.timeScale, heightM: SYNTH_STATURE };
}

/** 「先看示範」用：三下反向動作跳，60 fps。 */
export function makeJumpDemoRaw() {
  const jumps = [{ at: 1.2, height: 0.34 }, { at: 4.4, height: 0.37, depth: 0.33 }, { at: 7.6, height: 0.31, depth: 0.26, bend: 0.0 }];
  const s = makeJumpFrames({ fps: 60, jumps, noisePx: 1.2, seed: 11, phase: 0.004 });
  return { source: 'demo', width: s.width, height: s.height, fps: 60, slow: 1, frames: s.frames, bar: null, settings: { exercise: 'cmj', heightM: s.heightM, loadKg: 0, plateM: 0.45 }, truth: s.truth };
}
