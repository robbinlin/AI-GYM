// 合成骨架（已知答案）：給單元測試與「先看示範（模擬資料）」用。純計算，不碰 DOM。
// 規格 8.1：側面／正面骨架，30 與 60 fps，關節點加 σ = 0.004 H 的雜訊（H＝站直時腳踝到鼻子的像素高）。
// 每個產生器回傳 { frames: [{ t, lm, world: null }], width, height, fps, truth }。
import { rng } from '../shared/rng.js';

// 身體比例（以 H 為單位，H＝站直時腳踝到鼻子）：小腿＋大腿＋軀幹＋頸頭 = 1
export const BODY = { shank: 0.27, thigh: 0.27, trunk: 0.33, head: 0.13, upperArm: 0.19, forearm: 0.17, ankleH: 0.045, shoulderHalf: 0.12, hipHalf: 0.08, footFwd: 0.12, heelBack: 0.04 };
const rad = (d) => d * Math.PI / 180;
const dir = (d) => [Math.cos(rad(d)), Math.sin(rad(d))];

/** 高斯雜訊（固定種子）。 */
export function gauss(seed) {
  const r = rng(seed);
  return () => { let u = 0, v = 0; while (u === 0) u = r(); v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
}
const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : (1 - Math.cos(Math.PI * x)) / 2);

/**
 * 分段的關鍵影格：keys = [{ t, v }]（t 遞增）；兩個關鍵之間用 cosine 緩動。回傳 f(t)。
 */
export function track(keys) {
  return (t) => {
    if (t <= keys[0].t) return keys[0].v;
    for (let i = 1; i < keys.length; i++) {
      if (t <= keys[i].t) { const a = keys[i - 1], b = keys[i]; const f = b.t > a.t ? ease((t - a.t) / (b.t - a.t)) : 1; return a.v + (b.v - a.v) * f; }
    }
    return keys[keys.length - 1].v;
  };
}

/** 由具名的點組出 33 個關節點 [x, y, z, vis]。 */
function assemble(P, o = {}) {
  const lm = Array.from({ length: 33 }, () => [0, 0, 0, 0.9]);
  const set = (i, p, z, v) => { lm[i] = [p[0], p[1], z, v]; };
  const nearL = o.near !== 'R';
  const vL = o.visL ?? (o.front ? 0.97 : nearL ? 0.97 : 0.72), vR = o.visR ?? (o.front ? 0.97 : nearL ? 0.72 : 0.97);
  const zL = o.front ? 0 : nearL ? -0.2 : 0.2, zR = -zL;
  const vf = o.faceVis ?? 0.97;
  set(0, P.nose, -0.3, vf);
  set(1, P.leye, -0.3, vf); set(2, P.leye, -0.3, vf); set(3, P.leye, -0.3, vf);
  set(4, P.reye, -0.3, vf); set(5, P.reye, -0.3, vf); set(6, P.reye, -0.3, vf);
  set(7, P.lear, zL, vf * 0.95); set(8, P.rear, zR, vf * 0.95);
  set(9, P.mouthL, -0.3, vf); set(10, P.mouthR, -0.3, vf);
  const L = { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, ank: 27, heel: 29, toe: 31, pinky: 17, index: 19, thumb: 21 };
  const R = { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, ank: 28, heel: 30, toe: 32, pinky: 18, index: 20, thumb: 22 };
  for (const [S, pre, z, v] of [[L, 'l', zL, vL], [R, 'r', zR, vR]]) {
    for (const k of ['sh', 'el', 'wr', 'hip', 'kn', 'ank', 'heel', 'toe']) set(S[k], P[pre + k], z, v);
    for (const k of ['pinky', 'index', 'thumb']) set(S[k], P[pre + 'wr'], z, v * 0.9);
  }
  if (o.override) for (const [i, vv] of Object.entries(o.override)) lm[i][3] = vv;
  return lm;
}
function jitter(lm, sigma, g) {
  for (const p of lm) { p[0] += sigma * g(); p[1] += sigma * g(); }
  return lm;
}

/**
 * 側面的坐／站姿勢。ax：腳踝 x、floorY：地面 y、H（像素）、facing：+1 面向畫面右方。
 * knee：膝角（髖–膝–踝），hip：髖角（肩–髖–膝），shank：小腿前傾（度）。arms：'cross'（雙手抱胸）｜'side'｜{ swing }。
 * 回傳具名的點（像素）。
 */
export function sidePose({ ax, floorY, H, facing = 1, knee, hip, shank = 0, arms = 'cross', stepL = 0, stepR = 0, liftL = 0, liftR = 0, depthSep = 0.012, turn = 0 }) {
  const X = (x) => ax + facing * x * H, Y = (y) => floorY - y * H;
  const A = [0, BODY.ankleH];
  const K = [A[0] + BODY.shank * Math.cos(rad(90 - shank)), A[1] + BODY.shank * Math.sin(rad(90 - shank))];
  const thighDir = 270 - shank - knee;
  const Pp = [K[0] + BODY.thigh * dir(thighDir)[0], K[1] + BODY.thigh * dir(thighDir)[1]];
  const trunkDir = thighDir + 180 + hip;
  const S = [Pp[0] + BODY.trunk * dir(trunkDir)[0], Pp[1] + BODY.trunk * dir(trunkDir)[1]];
  const nose = [S[0] + BODY.head * dir(trunkDir - 18)[0], S[1] + BODY.head * dir(trunkDir - 18)[1]];
  const ear = [S[0] + 0.105 * dir(trunkDir + 6)[0], S[1] + 0.105 * dir(trunkDir + 6)[1]];
  const fw = dir(trunkDir - 90), dn = dir(trunkDir + 180);
  let el, wr;
  if (arms === 'cross') {
    el = [S[0] + 0.13 * dn[0] + 0.06 * fw[0], S[1] + 0.13 * dn[1] + 0.06 * fw[1]];
    wr = [S[0] + 0.07 * dn[0] + 0.07 * fw[0], S[1] + 0.07 * dn[1] + 0.07 * fw[1]];
  } else {
    const sw = typeof arms === 'object' ? arms.swing || 0 : 0;
    const ad = 270 + sw;
    el = [S[0] + BODY.upperArm * dir(ad)[0], S[1] + BODY.upperArm * dir(ad)[1]];
    wr = [el[0] + BODY.forearm * dir(ad + 10)[0], el[1] + BODY.forearm * dir(ad + 10)[1]];
  }
  const P = {};
  const put = (pre, dx, step, lift, armSign) => {
    const sx = (x) => x + dx;
    // 走路時每隻腳的腳踝前後位移 step（H 單位），lift 抬高
    const a = [A[0] + step, A[1] + lift], k = [K[0] + step * 0.5, K[1] + lift * 0.5];
    P[pre + 'ank'] = [X(sx(a[0])), Y(a[1])];
    P[pre + 'heel'] = [X(sx(a[0] - BODY.heelBack)), Y(a[1] - 0.035)];
    P[pre + 'toe'] = [X(sx(a[0] + BODY.footFwd)), Y(a[1] - 0.04)];
    P[pre + 'kn'] = [X(sx(k[0])), Y(k[1])];
    P[pre + 'hip'] = [X(sx(Pp[0])), Y(Pp[1])];
    const shx = turn ? Math.sin(rad(turn)) * BODY.shoulderHalf * armSign : 0;
    P[pre + 'sh'] = [X(sx(S[0])) + shx * H, Y(S[1])];
    P[pre + 'el'] = [X(sx(el[0] + (arms === 'cross' ? 0 : step * 0))) + shx * H, Y(el[1])];
    P[pre + 'wr'] = [X(sx(wr[0])) + shx * H, Y(wr[1])];
    P[pre + 'ear'] = [X(sx(ear[0])) + shx * 0.5 * H, Y(ear[1])];
  };
  put('l', 0, stepL, liftL, 1);
  put('r', -depthSep, stepR, liftR, -1);
  if (turn) { const hx = Math.sin(rad(turn)) * BODY.hipHalf * H; P.lhip[0] += hx; P.rhip[0] -= hx; }
  P.nose = [X(nose[0]), Y(nose[1])];
  P.leye = [X(nose[0] - 0.02), Y(nose[1] + 0.012)]; P.reye = [X(nose[0] - 0.025), Y(nose[1] + 0.012)];
  P.mouthL = [X(nose[0] - 0.012), Y(nose[1] - 0.03)]; P.mouthR = [X(nose[0] - 0.016), Y(nose[1] - 0.03)];
  return P;
}

/** 正面的站姿（受測者的左邊在畫面右邊）。lift：抬腳高度（H 單位），hands：'side'｜'hips'｜'off'。 */
export function frontPose({ cx, floorY, H, liftL = 0, liftR = 0, swayX = 0, hands = 'side', handsOffL = 0, supportShift = null }) {
  const X = (x) => cx + x * H, Y = (y) => floorY - y * H;
  const P = {};
  const legX = 0.06;
  const hipY = BODY.ankleH + BODY.shank + BODY.thigh, shY = hipY + BODY.trunk;
  for (const [pre, s, lift] of [['l', 1, liftL], ['r', -1, liftR]]) {
    const sh = supportShift && supportShift.side === pre ? supportShift : { dx: 0, dy: 0 };
    const ax = s * legX + sh.dx, ay = BODY.ankleH + lift + sh.dy;
    P[pre + 'ank'] = [X(ax), Y(ay)];
    P[pre + 'heel'] = [X(ax - s * 0.005), Y(ay - 0.035)];
    P[pre + 'toe'] = [X(ax + s * 0.01), Y(ay - 0.04)];
    P[pre + 'kn'] = [X(s * legX + sh.dx * 0.5), Y(BODY.ankleH + BODY.shank + lift * 0.6)];
    P[pre + 'hip'] = [X(s * BODY.hipHalf + swayX * 0.5), Y(hipY)];
    P[pre + 'sh'] = [X(s * BODY.shoulderHalf + swayX), Y(shY)];
    if (hands === 'hips') {
      const off = pre === 'l' ? handsOffL : 0;
      P[pre + 'wr'] = [X(s * (BODY.hipHalf + 0.03 + off * 0.25) + swayX * 0.5), Y(hipY + 0.02 + off * 0.2)];
      P[pre + 'el'] = [X(s * (BODY.shoulderHalf + 0.08 + off * 0.1) + swayX * 0.7), Y(shY - 0.15 + off * 0.1)];
    } else {
      P[pre + 'el'] = [X(s * (BODY.shoulderHalf + 0.03) + swayX), Y(shY - BODY.upperArm)];
      P[pre + 'wr'] = [X(s * (BODY.shoulderHalf + 0.04) + swayX), Y(shY - BODY.upperArm - BODY.forearm)];
    }
    P[pre + 'ear'] = [X(s * 0.045 + swayX), Y(shY + 0.12)];
  }
  P.nose = [X(swayX), Y(shY + BODY.head)];
  P.leye = [X(0.02 + swayX), Y(shY + BODY.head + 0.015)]; P.reye = [X(-0.02 + swayX), Y(shY + BODY.head + 0.015)];
  P.mouthL = [X(0.018 + swayX), Y(shY + BODY.head - 0.03)]; P.mouthR = [X(-0.018 + swayX), Y(shY + BODY.head - 0.03)];
  return P;
}

// 由 knee、hip 角度推出的髖高（H 單位），給「u」的換算用
function hipHeight(knee, hip, shank) {
  const thighDir = 270 - shank - knee;
  return BODY.ankleH + BODY.shank * Math.cos(rad(shank)) + BODY.thigh * Math.sin(rad(thighDir));
}
// 坐站的進度 p（0 坐、1 站）→ 關節角度
const stsAngles = (p) => ({ knee: 90 + 85 * p, hip: 85 + 92 * p - 38 * Math.sin(Math.PI * p), shank: 8 * (1 - p) });
function uOfP(p) { const a = stsAngles(p), a0 = stsAngles(0), a1 = stsAngles(1); return (hipHeight(a.knee, a.hip, a.shank) - hipHeight(a0.knee, a0.hip, a0.shank)) / (hipHeight(a1.knee, a1.hip, a1.shank) - hipHeight(a0.knee, a0.hip, a0.shank)); }
/** 讓髖高比例 u 等於目標值的進度 p（二分法）。 */
export function pForU(u) { let lo = 0, hi = 1; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (uOfP(m) < u) lo = m; else hi = m; } return (lo + hi) / 2; }
export { uOfP };

function frameTimes(duration, fps) { const n = Math.floor(duration * fps + 1e-6) + 1; return Array.from({ length: n }, (_, i) => i / fps); }

/**
 * 30 秒椅子坐站。cycles：[{ rise, hold, sit, rest, peakU = 1, dipU = 0 }]（秒；dipU > 0 表示沒坐回去）。
 * o：{ fps = 30, lead = 1（開頭坐著的秒數）, tail（最後坐著的秒數）, duration（影片總長，預設依 cycles 算）, seed, noise = 0.004, facing, armsOut（手離開胸前的時段 [[t0,t1]]）, view: 'side'|'front' }
 * truth：{ tStart, stands: [{ tStart, tPeak, tEnd, peakU, dipAfter }] }
 */
export function synthSts(o = {}) {
  const fps = o.fps ?? 30, W = 960, Hh = 540, H = 380, floorY = 500, ax = 430;
  const cycles = o.cycles || Array.from({ length: 12 }, () => ({}));
  const lead = o.lead ?? 1;
  const keys = [{ t: 0, v: 0 }, { t: lead, v: 0 }];
  let t = lead;
  const stands = [];
  for (const c0 of cycles) {
    const c = { rise: 0.9, hold: 0.2, sit: 1.1, rest: 0.3, peakU: 1, dipU: 0, ...c0 };
    const pPeak = c.peakU >= 1 ? 1 : pForU(c.peakU), pDip = c.dipU > 0 ? pForU(c.dipU) : 0;
    const st = { tStart: t, tPeak: t + c.rise, peakU: c.peakU };
    keys.push({ t: t + c.rise, v: pPeak }, { t: t + c.rise + c.hold, v: pPeak });
    t += c.rise + c.hold + c.sit;
    keys.push({ t, v: pDip });
    st.tEnd = t; st.dipAfter = c.dipU;
    t += c.rest;
    keys.push({ t, v: pDip });
    stands.push(st);
  }
  const duration = o.duration ?? t + (o.tail ?? 1);
  const p = track(keys);
  const g = gauss(o.seed ?? 11), sigma = (o.noise ?? 0.004) * H;
  const frames = frameTimes(duration, fps).map((tt) => {
    const a = stsAngles(p(tt));
    const out = o.armsOut && o.armsOut.some(([a0, a1]) => tt >= a0 && tt <= a1);
    let P;
    if (o.view === 'front') {
      // 正面：膝角在畫面上看不出來；只把髖的高度換成同一個 u
      const u = uOfP(p(tt));
      P = frontPose({ cx: 480, floorY, H, hands: 'side' });
      const hip0 = hipHeight(90, 85, 8), hip1 = hipHeight(175, 177, 0);
      const dy = (1 - (hip0 + (hip1 - hip0) * u) / hip1) * (BODY.ankleH + BODY.shank + BODY.thigh) * H;
      for (const k of ['lhip', 'rhip', 'lsh', 'rsh', 'lel', 'rel', 'lwr', 'rwr', 'lear', 'rear', 'nose', 'leye', 'reye', 'mouthL', 'mouthR']) P[k][1] += dy;
      for (const k of ['lkn', 'rkn']) P[k][1] += dy * 0.35;
    } else {
      P = sidePose({ ax, floorY, H, facing: o.facing ?? 1, ...a, arms: out ? 'side' : 'cross' });
    }
    return { t: tt, lm: jitter(assemble(P, { front: o.view === 'front' }), sigma, g), world: null };
  });
  return { frames, width: W, height: Hh, fps, H, truth: { tStart: lead, stands, duration } };
}

/**
 * 起身行走（側面）。o：{ fps, rise = 1.2, out = 3.0, turn = 1.3, back = 2.7, turnSit = 1.2, turnAt = 2.75（轉身時髖的位置，公尺）, lead = 1, tail = 1.5,
 *   pxPerM = 160, jumps：[t…]（這些時間點身分跳到另一個人）, noise, seed }
 * 椅子前緣標記 s = 0（畫面 x = x0），路徑長度 L = 3 m 的標記在 x0 + L·pxPerM。
 * truth：{ tStart, tStop, total, phases: { rise, out, turn, back, turnSit }（各段結束的時間）, toeMax（公尺）, markers }
 */
export function synthTug(o = {}) {
  const fps = o.fps ?? 30, W = 960, Hh = 540, pxPerM = o.pxPerM ?? 160, H = 1.5 * pxPerM, floorY = 500, x0 = 150, L = o.L ?? 3;
  const lead = o.lead ?? 1, rise = o.rise ?? 1.2, out = o.out ?? 3.0, turn = o.turn ?? 1.3, back = o.back ?? 2.7, turnSit = o.turnSit ?? 1.2, tail = o.tail ?? 1.5;
  const turnAt = o.turnAt ?? 2.75, sSeat = -0.32, sStand = 0.05, sBackEnd = 0.35;
  const tR = lead + rise, tO = tR + out, tT = tO + turn, tB = tT + back, tS = tB + turnSit;
  const duration = tS + tail;
  // 髖的位置 s(t)（公尺）、站起進度 p、轉身角度（0 面向右、180 面向左）
  const sOf = track([{ t: 0, v: sSeat }, { t: lead, v: sSeat }, { t: tR, v: sStand }, { t: tB, v: sBackEnd }, { t: tS, v: sSeat }]);
  // 走路段：梯形速度（加速 0.4 s、等速、減速 0.4 s）；轉身時原地不動
  const ramp = 0.4, trap = (x, a, b) => (x <= a || x >= b ? 0 : Math.min(1, (x - a) / ramp, (b - x) / ramp));
  const vO = (turnAt - sStand) / (out - ramp), vB = (turnAt - sBackEnd) / (back - ramp);
  const lin = (t) => {
    if (t > tR && t < tO) { const x = t - tR, T = out; const area = x <= ramp ? x * x / (2 * ramp) : x >= T - ramp ? (T - ramp) - (T - x) ** 2 / (2 * ramp) : x - ramp / 2; return sStand + vO * area; }
    if (t >= tO && t <= tT) return turnAt;
    if (t > tT && t < tB) { const x = t - tT, T = back; const area = x <= ramp ? x * x / (2 * ramp) : x >= T - ramp ? (T - ramp) - (T - x) ** 2 / (2 * ramp) : x - ramp / 2; return turnAt - vB * area; }
    return sOf(t);
  };
  void trap;
  const pOf = track([{ t: 0, v: 0 }, { t: lead, v: 0 }, { t: tR, v: 1 }, { t: tB + turnSit * 0.25, v: 1 }, { t: tS, v: 0 }]);
  const turnOf = track([{ t: 0, v: 0 }, { t: tO, v: 0 }, { t: tT, v: 180 }, { t: tB, v: 180 }, { t: tB + turnSit * 0.7, v: 360 }, { t: tS + 10, v: 360 }]);
  const g = gauss(o.seed ?? 21), sigma = (o.noise ?? 0.004) * H;
  let toeMax = -Infinity;
  const frames = frameTimes(duration, fps).map((t) => {
    const s = lin(t), p = pOf(t), th = turnOf(t) % 360;
    const facing = Math.cos(rad(th)) >= 0 ? 1 : -1;
    const a = stsAngles(p);
    const walking = (t > tR && t < tB + turnSit * 0.25);
    const amp = (t > tR + 0.3 && t < tO) || (t > tT && t < tB - 0.2) ? 0.2 : walking ? 0.07 : 0;
    const ph = 2 * Math.PI * 0.9 * t;
    const stepL = amp * Math.sin(ph), stepR = -amp * Math.sin(ph);
    // 腳踝的位置相對於髖：坐著時腳在髖前面 0.37 m（膝蓋與腳），站著時在正下方
    const ankS = s + (1 - p) * 0.37;
    const P = sidePose({ ax: x0 + ankS * pxPerM, floorY, H, facing, ...a, arms: { swing: 12 * Math.sin(ph) }, stepL: stepL * facing, stepR: stepR * facing, liftL: walking ? Math.max(0, 0.03 * Math.cos(ph)) : 0, liftR: walking ? Math.max(0, -0.03 * Math.cos(ph)) : 0, turn: Math.sin(rad(th)) !== 0 ? th : 0 });
    // 坐著時：髖在 sSeat，所以把整個人平移，讓髖的 x 等於 s
    const hipX = (P.lhip[0] + P.rhip[0]) / 2, want = x0 + s * pxPerM, dx = want - hipX;
    for (const k in P) P[k] = [P[k][0] + dx, P[k][1]];
    for (const k of ['ltoe', 'rtoe']) toeMax = Math.max(toeMax, t > tO - 1 && t < tT ? (P[k][0] - x0) / pxPerM : -Infinity);
    let lm = assemble(P, {});
    // 身分跳動：換成另一個位置的人（例如旁邊的保護者）
    if (o.jumps && o.jumps.some(tj => Math.abs(t - tj) < 0.5 / fps)) lm = lm.map(q => [q[0] + 0.6 * H, q[1], q[2], q[3]]);
    return { t, lm: jitter(lm, sigma, g), world: null };
  });
  // 真值：把規格 5.2 的分段定義直接套在沒有雜訊的模型上（1 ms 取樣）
  const dt = 0.001, T = [], U = [], Sv = [];
  for (let tt = 0; tt <= duration; tt += dt) { T.push(tt); U.push(uOfP(pOf(tt))); Sv.push(lin(tt)); }
  const at = (tt) => Math.min(T.length - 1, Math.max(0, Math.round(tt / dt)));
  const vS = (i) => (Sv[Math.min(Sv.length - 1, i + 1)] - Sv[Math.max(0, i - 1)]) / (2 * dt);
  let iUp = T.findIndex(tt => tt >= lead && U[at(tt)] >= 0.9);
  let iMax = iUp; for (let i = iUp; i <= at(tS); i++) if (Sv[i] > Sv[iMax]) iMax = i;
  let iSit = iMax; while (iSit < at(tS) && !(U[iSit] < 0.9 && Sv[iSit] < 0.8)) iSit++;
  const vOut = (Sv[iMax] - Sv[iUp]) / ((iMax - iUp) * dt), vBack = (Sv[iMax] - Sv[iSit]) / ((iSit - iMax) * dt);
  let iT0 = iMax; while (iT0 > iUp && vS(iT0) < 0.3 * vOut) iT0--;
  let iT1 = iMax; while (iT1 < iSit && -vS(iT1) < 0.3 * vBack) iT1++;
  return {
    frames, width: W, height: Hh, fps, H, pxPerM,
    markers: [{ x: x0, y: floorY }, { x: x0 + L * pxPerM, y: floorY }], L,
    truth: {
      tStart: lead, tStop: tS, total: tS - lead,
      phases: { rise: T[iUp], out: T[iT0], turn: T[iT1], back: T[iSit], turnSit: tS },
      toeMax, speedOut: (Sv[iT0] - Sv[iUp]) / ((iT0 - iUp) * dt), speedBack: (Sv[iT1] - Sv[iSit]) / ((iSit - iT1) * dt),
    },
  };
}

/**
 * 單腳站立（正面）。o：{ fps, lead = 1（雙腳站的秒數）, attempts: [{ side: 'L'|'R', hold（秒）, lift = 0.3（抬腳的秒數）, height = 0.12（H）, end: 'foot_down'|'support_moved'|'hands_off'|'video_end', moveAt（站到第幾秒時支撐腳跳一下）, handsOffAt, rest = 1.5 }],
 *   hands = 'side'|'hips', sway = 0.01（H）, noise, seed, tail = 1 }
 * truth：{ attempts: [{ side, tStart, tStop, reason }], g }
 */
export function synthSls(o = {}) {
  const fps = o.fps ?? 30, W = 540, Hh = 960, H = 700, floorY = 900, cx = 270, thr = 0.02;
  const lead = o.lead ?? 1;
  const attempts = o.attempts || [{ side: 'L', hold: 23.4 }];
  const g = gauss(o.seed ?? 31), sigma = (o.noise ?? 0.004) * H;
  const segs = [];
  let t = lead;
  for (const a0 of attempts) {
    const a = { lift: 0.3, height: 0.12, rest: 1.5, end: 'foot_down', ...a0 };
    // 抬腳：t → t+lift 從 0 升到 height（cosine）；truth 的起點＝離地超過 0.02 H 的時刻
    const fr = Math.acos(1 - 2 * thr / a.height) / Math.PI;   // (1-cos(πx))/2 = thr/height
    const tUp = t, tHold = t + a.lift, tDown = tHold + Math.max(0, a.hold - a.lift * (1 - fr) - a.lift * fr * 0);
    const seg = { ...a, tUp, tHold, tStart: tUp + a.lift * fr };
    seg.tStopTrue = seg.tStart + a.hold;
    seg.tDownStart = seg.tStopTrue - a.lift * (1 - fr);
    seg.tDownEnd = seg.tDownStart + a.lift;
    if (a.end === 'video_end') { seg.tDownStart = Infinity; seg.tDownEnd = Infinity; }
    segs.push(seg);
    t = (Number.isFinite(seg.tDownEnd) ? seg.tDownEnd : seg.tStopTrue) + a.rest;
    void tDown;
  }
  const lastEnd = segs.length ? (Number.isFinite(segs[segs.length - 1].tDownEnd) ? segs[segs.length - 1].tDownEnd : segs[segs.length - 1].tStopTrue) : lead;
  const duration = o.duration ?? (segs.some(s => s.end === 'video_end') ? segs[segs.length - 1].tStopTrue : lastEnd + (o.tail ?? 1));
  const truth = { attempts: [], g: floorY };
  for (const s of segs) {
    let tStop = Math.min(s.tStopTrue, duration), reason = s.end;
    // 真值依規格的定義：支撐腳腳踝離開原位 > 0.04 H；手腕離同側髖 > 0.35 × 軀幹長
    const solve = (f) => { for (let x = 0; x < 2; x += 0.001) if (f(x)) return x; return 0; };
    if (s.end === 'support_moved') tStop = s.tStart + s.moveAt + solve(x => Math.hypot(0.08 * ease(x / 0.25), 0.06 * Math.sin(Math.PI * Math.min(1, x / 0.25))) > 0.04);
    if (s.end === 'hands_off') tStop = s.tStart + s.handsOffAt + solve(x => { const o = ease(x / 0.2); return Math.hypot(0.03 + 0.25 * o, 0.02 + 0.2 * o) > 0.35 * BODY.trunk; });
    if (s.end === 'video_end') tStop = duration;
    truth.attempts.push({ side: s.side, tStart: s.tStart, tStop, reason, hold: tStop - s.tStart });
  }
  const frames = frameTimes(duration, fps).map((tt) => {
    let liftL = 0, liftR = 0, shift = null, handsOffL = 0;
    for (const s of segs) {
      let h = 0;
      if (tt >= s.tUp && tt < s.tHold) h = s.height * ease((tt - s.tUp) / s.lift);
      else if (tt >= s.tHold && tt < s.tDownStart) h = s.height;
      else if (tt >= s.tDownStart && tt < s.tDownEnd) h = s.height * (1 - ease((tt - s.tDownStart) / s.lift));
      if (h > 0) { if (s.side === 'L') liftL = h; else liftR = h; }
      if (s.end === 'support_moved' && s.moveAt != null) {
        const tm = s.tStart + s.moveAt;
        // 支撐腳跳一下並落在旁邊 0.08 H 的地方
        if (tt >= tm) { const f = ease((tt - tm) / 0.25); shift = { side: s.side === 'L' ? 'r' : 'l', dx: (s.side === 'L' ? -1 : 1) * 0.08 * f, dy: 0.06 * Math.sin(Math.PI * Math.min(1, (tt - tm) / 0.25)) }; if (tt > s.tDownEnd) shift = null; }
      }
      if (s.end === 'hands_off' && s.handsOffAt != null) { const tm = s.tStart + s.handsOffAt; if (tt >= tm && tt < s.tDownEnd) handsOffL = ease((tt - tm) / 0.2); }
    }
    const swayX = (o.sway ?? 0.01) * Math.sin(2 * Math.PI * 0.7 * tt);
    const P = frontPose({ cx, floorY, H, liftL, liftR, swayX, hands: o.hands || 'side', handsOffL, supportShift: shift });
    return { t: tt, lm: jitter(assemble(P, { front: true }), sigma, g), world: null };
  });
  return { frames, width: W, height: Hh, fps, H, truth: { ...truth, duration } };
}

// ---------- 伏地挺身（側面，頭朝畫面右方） ----------
function pushupPose({ wx, floorY, H, elbow, sag = 0, knees = false }) {
  const ua = BODY.upperArm, fa = BODY.forearm, tau = 5;
  // 前臂幾乎垂直（往腳的方向傾 5°）、手肘固定；上臂依手肘角轉動，所以彎下去時肩會往前
  const W0 = [wx, floorY - 0.02 * H];
  const ex = [W0[0] - fa * H * Math.sin(rad(tau)), W0[1] - fa * H * Math.cos(rad(tau))];
  const phi = 90 - tau;
  const S = [ex[0] + ua * H * Math.cos(rad(phi - elbow)), ex[1] + ua * H * Math.sin(rad(phi - elbow))];
  const len = knees ? (BODY.trunk + BODY.thigh) * H : (BODY.trunk + BODY.thigh + BODY.shank) * H;
  const endY = knees ? floorY - 0.03 * H : floorY - BODY.ankleH * H;
  const dy = endY - S[1];
  const E = [S[0] - Math.sqrt(Math.max(1, len * len - dy * dy)), endY];   // 腳踝（或膝蓋）
  const ux = (E[0] - S[0]) / len, uy = (E[1] - S[1]) / len;
  let nx = -uy, ny = ux; if (ny < 0) { nx = -nx; ny = -ny; }                 // 往地面的法向量
  const fr = BODY.trunk / (knees ? BODY.trunk + BODY.thigh : BODY.trunk + BODY.thigh + BODY.shank);
  const Hp = [S[0] + ux * len * fr + nx * sag * len, S[1] + uy * len * fr + ny * sag * len];
  let K, A;
  if (knees) { K = E; A = [K[0] - BODY.shank * H * 0.85, K[1] - BODY.shank * H * 0.5]; }
  else { K = [(Hp[0] + E[0]) / 2, (Hp[1] + E[1]) / 2]; A = E; }
  const nose = [S[0] + 0.12 * H, S[1] - 0.02 * H];
  const P = {};
  for (const [pre, dz] of [['l', 0], ['r', -0.01 * H]]) {
    P[pre + 'sh'] = [S[0] + dz, S[1]]; P[pre + 'el'] = [ex[0] + dz, ex[1]]; P[pre + 'wr'] = [W0[0] + dz, W0[1]];
    P[pre + 'hip'] = [Hp[0] + dz, Hp[1]]; P[pre + 'kn'] = [K[0] + dz, K[1]]; P[pre + 'ank'] = [A[0] + dz, A[1]];
    P[pre + 'heel'] = [A[0] + dz - 0.02 * H, A[1] - 0.04 * H]; P[pre + 'toe'] = [A[0] + dz + 0.03 * H, A[1] + 0.035 * H];
    P[pre + 'ear'] = [S[0] + 0.08 * H, S[1] - 0.04 * H];
  }
  P.nose = nose; P.leye = [nose[0] - 0.01 * H, nose[1] - 0.015 * H]; P.reye = P.leye;
  P.mouthL = [nose[0] - 0.005 * H, nose[1] + 0.025 * H]; P.mouthR = P.mouthL;
  return P;
}

/**
 * 伏地挺身。reps：[{ bottom = 85, top = 172, sag = 0, down = 0.8, up = 0.7, hold = 0.4 }]（角度是手肘）。
 * o：{ fps, lead = 1, knees = false, noise, seed, tail = 1, elbowVis（靠鏡頭側肩肘腕的可見度）, view }
 * truth：{ reps: [{ tStart, tBottom, tUp, bottom, top, sag }] }
 */
export function synthPushup(o = {}) {
  const fps = o.fps ?? 30, W = 960, Hh = 540, H = 430, floorY = 480, wx = 640;
  const reps = o.reps || Array.from({ length: 10 }, () => ({}));
  const lead = o.lead ?? 1, top0 = o.top0 ?? 172;
  const keys = [{ t: 0, v: top0 }, { t: lead, v: top0 }], sagKeys = [{ t: 0, v: 0 }];
  const truth = [];
  let t = lead, prevTop = top0;
  for (const r0 of reps) {
    const r = { bottom: 85, top: 172, sag: 0, down: 0.8, up: 0.7, hold: 0.4, ...r0 };
    const tr = { tStart: t, tBottom: t + r.down, bottom: r.bottom, top: r.top, sag: r.sag, from: prevTop };
    keys.push({ t: t + r.down, v: r.bottom }, { t: t + r.down + r.up, v: r.top });
    if (r.sag) sagKeys.push({ t: t + 0.05, v: 0 }, { t: t + 0.25, v: r.sag }, { t: t + r.down + r.up - 0.1, v: r.sag }, { t: t + r.down + r.up + 0.1, v: 0 });
    tr.tTop = t + r.down + r.up;
    t += r.down + r.up + r.hold;
    keys.push({ t, v: r.top });
    prevTop = r.top;
    truth.push(tr);
  }
  sagKeys.push({ t: t + 10, v: 0 });
  const duration = t + (o.tail ?? 1);
  const el = track(keys), sg = track(sagKeys.sort((a, b) => a.t - b.t));
  const g = gauss(o.seed ?? 41), sigma = (o.noise ?? 0.004) * H;
  const frames = frameTimes(duration, fps).map((tt) => {
    const P = pushupPose({ wx, floorY, H, elbow: el(tt), sag: sg(tt), knees: !!o.knees });
    const override = o.elbowVis != null ? { 11: o.elbowVis, 13: o.elbowVis, 15: o.elbowVis } : null;
    return { t: tt, lm: jitter(assemble(P, { override }), sigma, g), world: null };
  });
  return { frames, width: W, height: Hh, fps, H, truth: { reps: truth, duration } };
}

// ---------- 引體向上（正面或背面） ----------
function pullupPose({ cx, wristY, H, rise, swing = 0, kneeBend = 0 }) {
  const grip = 0.18, hangV = Math.sqrt(0.36 * 0.36 - 0.06 * 0.06);
  const shY = wristY + (hangV - rise) * H;
  const P = {};
  const bulge = 0.03 + 0.25 * rise;
  for (const [pre, s] of [['l', 1], ['r', -1]]) {
    const Wp = [cx + s * grip * H, wristY], Sp = [cx + s * BODY.shoulderHalf * H + swing * 0.3 * H, shY];
    const mx = (Wp[0] + Sp[0]) / 2, my = (Wp[1] + Sp[1]) / 2;
    let px = -(Wp[1] - Sp[1]), py = Wp[0] - Sp[0]; const pl = Math.hypot(px, py) || 1; px /= pl; py /= pl;
    if (px * s < 0) { px = -px; py = -py; }       // 往外
    P[pre + 'wr'] = Wp; P[pre + 'sh'] = Sp; P[pre + 'el'] = [mx + px * bulge * H, my + py * bulge * H];
    const hipY = shY + BODY.trunk * H, hx = cx + s * BODY.hipHalf * H + swing * H;
    P[pre + 'hip'] = [hx, hipY];
    const kn = [hx + kneeBend * 0.1 * H, hipY + BODY.thigh * H * (1 - kneeBend * 0.15)];
    P[pre + 'kn'] = kn;
    const an = [kn[0] - kneeBend * BODY.shank * H * 0.6, kn[1] + BODY.shank * H * (1 - kneeBend * 0.4)];
    P[pre + 'ank'] = an; P[pre + 'heel'] = [an[0], an[1] + 0.02 * H]; P[pre + 'toe'] = [an[0] + s * 0.01 * H, an[1] + 0.04 * H];
    P[pre + 'ear'] = [cx + s * 0.045 * H + swing * 0.3 * H, shY - 0.12 * H];
  }
  const nx = cx + swing * 0.3 * H, ny = shY - BODY.head * H;
  P.nose = [nx, ny]; P.leye = [nx + 0.02 * H, ny - 0.015 * H]; P.reye = [nx - 0.02 * H, ny - 0.015 * H];
  P.mouthL = [nx + 0.018 * H, ny + 0.03 * H]; P.mouthR = [nx - 0.018 * H, ny + 0.03 * H];
  return P;
}
/** 下巴相對於槓的高度（H 單位，負＝下巴高過槓）與 rise 的關係：chinY − barY = (hangV − rise) − 0.055 + 0.02。 */
export const PULLUP_GEOM = { hangV: Math.sqrt(0.36 * 0.36 - 0.06 * 0.06), chinBelowSh: 0.13 - 0.03 - 0.045, barAboveWrist: 0.02 };
export function riseForChin(chinMinusBar) { return PULLUP_GEOM.hangV - PULLUP_GEOM.chinBelowSh + PULLUP_GEOM.barAboveWrist - chinMinusBar; }

/**
 * 引體向上。reps：[{ chin = −0.06（下巴減槓，H 單位，負＝過槓）, bottomRise = 0（下一下之前放到多低）, up = 0.9, down = 0.9, hold = 0.6, swing, kneeBend }]。
 * o：{ fps, lead = 1.2, back = false（背面拍：臉看不到）, noise, seed, tail }
 * truth：{ reps: [{ tStart, tTop, tEnd, chin, noHangAfter }] }
 */
export function synthPullup(o = {}) {
  const fps = o.fps ?? 30, W = 540, Hh = 960, H = 560, cx = 270, wristY = 150;
  const reps = o.reps || Array.from({ length: 8 }, () => ({}));
  const lead = o.lead ?? 1.2;
  const keys = [{ t: 0, v: 0 }, { t: lead, v: 0 }], swingKeys = [{ t: 0, v: 0 }], kneeKeys = [{ t: 0, v: 0 }];
  const truth = [];
  let t = lead;
  for (const r0 of reps) {
    const r = { chin: -0.06, bottomRise: 0, up: 0.9, down: 0.9, hold: 0.6, swing: 0, kneeBend: 0, ...r0 };
    const rise = riseForChin(r.chin);
    const tr = { tStart: t, tTop: t + r.up, chin: r.chin, noHangAfter: r.bottomRise > 0.03 };
    keys.push({ t: t + r.up, v: rise }, { t: t + r.up + 0.15, v: rise });
    if (r.swing) swingKeys.push({ t, v: 0 }, { t: t + r.up * 0.5, v: r.swing }, { t: t + r.up + 0.15, v: 0 });
    if (r.kneeBend) kneeKeys.push({ t, v: 0 }, { t: t + r.up * 0.6, v: r.kneeBend }, { t: t + r.up + r.down, v: 0 });
    t += r.up + 0.15 + r.down;
    keys.push({ t, v: r.bottomRise });
    tr.tEnd = t;
    t += r.hold;
    keys.push({ t, v: r.bottomRise });
    truth.push(tr);
  }
  keys.push({ t: t + 0.4, v: 0 });
  const duration = t + (o.tail ?? 1.2);
  const ri = track(keys), sw = track(swingKeys.concat([{ t: duration + 1, v: 0 }]).sort((a, b) => a.t - b.t)), kb = track(kneeKeys.concat([{ t: duration + 1, v: 0 }]).sort((a, b) => a.t - b.t));
  const g = gauss(o.seed ?? 51), sigma = (o.noise ?? 0.004) * H;
  const frames = frameTimes(duration, fps).map((tt) => {
    const P = pullupPose({ cx, wristY, H, rise: ri(tt), swing: sw(tt), kneeBend: kb(tt) });
    return { t: tt, lm: jitter(assemble(P, { front: true, faceVis: o.back ? 0.08 : 0.97 }), sigma, g), world: null };
  });
  return { frames, width: W, height: Hh, fps, H, barY: wristY - 0.02 * H, truth: { reps: truth, duration } };
}

/** 降取樣（例如 30 → 10 fps）。 */
export function decimate(s, every) { return { ...s, frames: s.frames.filter((_, i) => i % every === 0), fps: s.fps / every }; }
