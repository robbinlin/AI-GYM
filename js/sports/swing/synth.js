// 合成人形與投影（規格 12.1）：做法照 js/sports/tennis/demo.js（體節尺寸、兩節骨骼解算、鏡射、投影成 raw），另寫一份。
// 用途：單元測試（答案已知）與首頁的「看示範」。這不是真人資料。純函式，不碰 DOM。
// 內部 3D 座標：x 向右、y 向上、z 朝鏡頭，地面 y = 0（公尺）。鏡頭沿 −z 看，畫面用正投影。
import { add, sub, mul, norm, cross, len, dot, rotY, rotAxis, UP, DEG, SWAP, clamp } from './vec.js';

export const DIM = { hipHalf: 0.15, shHalf: 0.19, trunk: 0.50, upper: 0.30, fore: 0.26, hand: 0.09, thigh: 0.44, shank: 0.43, ankleH: 0.08, neck: 0.17 };
/** 合成人形的身高（公尺，腳底到頭頂，約略）。 */
export const SYNTH_HEIGHT = DIM.ankleH + DIM.shank + DIM.thigh + DIM.trunk + DIM.neck + 0.10;

/** 方位角（度，heading 的慣例：+x 為 0，從上往下看逆時針為正）→ 水平單位向量。 */
export const dirOf = (deg) => [Math.cos(deg / DEG), 0, -Math.sin(deg / DEG)];
/** 面向鏡頭（+z）的方位角。 */
export const FACE_CAMERA = -90;

export function twoBone(root, target, l1, l2, pole) {
  let v = sub(target, root); let d = len(v);
  const max = (l1 + l2) * 0.999;
  if (d > max) { v = mul(norm(v), max); d = max; }
  if (d < 1e-6) { v = [0, -1e-6, 0]; d = 1e-6; }
  const end = add(root, v), axis = norm(v);
  let bend = norm(sub(pole, mul(axis, dot(pole, axis))));
  if (len(bend) < 1e-6) bend = norm(cross(axis, [1, 0, 0]));
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  return { mid: add(add(root, mul(axis, a)), mul(bend, h)), end };
}

/**
 * 一格的姿勢。P：
 *   facing（身體正前方的方位角，度）, root（骨盆中心）, pelvisYaw（骨盆繞鉛直軸，相對 facing，度）,
 *   lean（脊柱往前倒，度）, side（脊柱往身體右側倒，度）, trunkYaw（肩線繞脊柱轉，相對 facing，度）, headYaw（頭，預設 trunkYaw × 0.4）,
 *   ankL、ankR（腳踝位置）, footL、footR（腳尖方向的方位角，預設和骨盆同向）, kneePole（膝蓋往哪個方向彎，預設骨盆前方）,
 *   wrL、wrR（手腕目標位置）, poleL、poleR（手肘往哪個方向彎；預設往下、往外）, handDirL、handDirR（手掌方向；預設前臂方向）
 * 回傳 33 個關節的 3D 位置（MediaPipe 的編號）。手伸不到時手腕會被夾住（twoBone）。
 */
export function bodyPose(P) {
  const F0 = dirOf(P.facing ?? FACE_CAMERA);
  const R0 = norm(cross(F0, UP));
  const C = P.root;
  const Rp = rotY(R0, [0, 0, 0], P.pelvisYaw || 0), Fp = rotY(F0, [0, 0, 0], P.pelvisYaw || 0);
  const hipL = sub(C, mul(Rp, DIM.hipHalf)), hipR = add(C, mul(Rp, DIM.hipHalf));
  // 脊柱：先往前倒（繞 R0），再往右側倒（繞前方）
  let a = rotAxis(UP, [0, 0, 0], R0, -(P.lean || 0));
  const Ff = norm(cross(a, R0));
  a = norm(rotAxis(a, [0, 0, 0], Ff, P.side || 0));
  let Rs0 = norm(sub(R0, mul(a, dot(R0, a))));
  const Rs = norm(rotAxis(Rs0, [0, 0, 0], a, P.trunkYaw || 0));
  const Fs = norm(cross(a, Rs));
  const shC = add(C, mul(a, DIM.trunk));
  const shL = sub(shC, mul(Rs, DIM.shHalf)), shR = add(shC, mul(Rs, DIM.shHalf));
  const Rh = norm(rotAxis(Rs0, [0, 0, 0], a, P.headYaw ?? (P.trunkYaw || 0) * 0.4)), Fh = norm(cross(a, Rh));
  const nose = add(shC, add(mul(a, DIM.neck), mul(Fh, 0.09)));
  const earL = add(shC, add(mul(a, 0.19), mul(Rh, -0.075))), earR = add(shC, add(mul(a, 0.19), mul(Rh, 0.075)));
  // 腿
  const kp = P.kneePole || add(Fp, [0, 0.0, 0]);
  const legL = twoBone(hipL, P.ankL, DIM.thigh, DIM.shank, kp), legR = twoBone(hipR, P.ankR, DIM.thigh, DIM.shank, kp);
  // 手
  const poleL = P.poleL || add(mul(UP, -1), mul(Rs, -0.6)), poleR = P.poleR || add(mul(UP, -1), mul(Rs, 0.6));
  const armL = twoBone(shL, P.wrL, DIM.upper, DIM.fore, poleL), armR = twoBone(shR, P.wrR, DIM.upper, DIM.fore, poleR);
  const handPts = (wr, el, sgn, hd) => {
    const d = hd ? norm(hd) : norm(sub(wr, el));
    return [add(wr, mul(d, DIM.hand)), add(add(wr, mul(d, DIM.hand * 0.85)), mul(Rs, 0.03 * sgn)), add(add(wr, mul(d, DIM.hand * 0.5)), mul(UP, 0.03))];
  };
  const hl = handPts(armL.end, armL.mid, -1, P.handDirL), hr = handPts(armR.end, armR.mid, 1, P.handDirR);
  const p = Array.from({ length: 33 }, () => [0, 0, 0]);
  p[0] = nose;
  const eyeOff = (s) => add(nose, add(mul(a, 0.035), mul(Rh, 0.032 * s)));
  p[1] = eyeOff(-0.6); p[2] = eyeOff(-1); p[3] = eyeOff(-1.4); p[4] = eyeOff(0.6); p[5] = eyeOff(1); p[6] = eyeOff(1.4);
  p[7] = earL; p[8] = earR;
  p[9] = add(nose, add(mul(a, -0.04), mul(Rh, -0.025))); p[10] = add(nose, add(mul(a, -0.04), mul(Rh, 0.025)));
  p[11] = shL; p[12] = shR; p[13] = armL.mid; p[14] = armR.mid; p[15] = armL.end; p[16] = armR.end;
  p[19] = hl[0]; p[17] = hl[1]; p[21] = hl[2]; p[20] = hr[0]; p[18] = hr[1]; p[22] = hr[2];
  p[23] = hipL; p[24] = hipR; p[25] = legL.mid; p[26] = legR.mid; p[27] = legL.end; p[28] = legR.end;
  const fdir = (deg) => (deg == null ? Fp : dirOf(deg));
  for (const [ank, heel, toe, fd] of [[27, 29, 31, fdir(P.footL)], [28, 30, 32, fdir(P.footR)]]) {
    const base = add(p[ank], [0, -(DIM.ankleH - 0.01), 0]);
    p[heel] = add(base, mul(fd, -0.05)); p[toe] = add(base, mul(fd, 0.18));
  }
  return p;
}

/** 左右鏡射（x 反號、左右關節對調）：左手版的動作。 */
export function mirrorPose(p) {
  const q = p.map(v => [-v[0], v[1], v[2]]);
  for (const [a, b] of SWAP) { const t = q[a]; q[a] = q[b]; q[b] = t; }
  return q;
}

/** 投影設定：W、H（畫面像素）、scale（每公尺幾個像素）、ground（地面在畫面的 y）、cx（畫面中央對應的 x）。 */
export const DEFAULT_CAM = { W: 1280, H: 720, scale: 300, groundFrac: 0.92 };
export function project(p, cam) {
  const c = { ...DEFAULT_CAM, ...cam };
  const gy = c.ground ?? c.H * c.groundFrac;
  return p.map(v => [c.W / 2 + (v[0] - (c.cx || 0)) * c.scale, gy - v[1] * c.scale, -v[2], 1]);
}

/** 可重現的亂數（線性同餘）；回傳近似常態的亂數產生器。 */
export function rng(seed = 7) {
  let s = (seed >>> 0) || 7;
  const u = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  return { u, n: () => { const a = Math.max(1e-12, u()), b = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); } };
}

/**
 * 產生一段合成影片的偵測結果（和真實分析同樣的 raw 格式）。
 * spec：{ poseAt(t) → 33 點（內部座標，右手版）, duration（秒）, fps, phase（0–1 格：動作相對影格的偏移）,
 *         hand（'L'＝鏡射）, cameraDeg（整個人繞鉛直軸轉，模擬鏡頭方位偏掉）, depthScale（世界座標的深度倍率）,
 *         noise（世界座標，公尺）, noisePx（畫面座標，像素）, cam（投影設定）, hide: [{ joints, from, to（秒）, v }],
 *         blur: { speed（m/s，手腕超過就模糊）, v（降到的可見度） }, spikes: [{ joint, t, dur, dx（公尺） }], seed, slow（模擬慢動作檔）,
 *         sport, action, view }
 * frames 的 t＝i ÷ fps；動作用 poseAt(t − phase ÷ fps) 算，所以事件的真實時刻＝設計時刻 ＋ phase ÷ fps。
 */
export function makeRaw(spec) {
  const fps = spec.fps || 120, n = Math.floor((spec.duration || 4) * fps) + 1;
  const cam = { ...DEFAULT_CAM, ...(spec.cam || {}) };
  if (spec.pxScale) cam.scale = spec.pxScale;
  const R = rng(spec.seed || 11);
  const ds = spec.depthScale ?? 1, nz = spec.noise || 0, npx = spec.noisePx || 0;
  const shift = (spec.phase || 0) / fps;
  const slow = spec.slow || 1;
  const frames = [];
  let prev = null;
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    let p = spec.poseAt(t - shift);
    if (spec.hand === 'L') p = mirrorPose(p);
    if (spec.cameraDeg) { const c = [(p[23][0] + p[24][0]) / 2, 0, (p[23][2] + p[24][2]) / 2]; p = p.map(v => rotY(v, c, spec.cameraDeg)); }
    for (const sp of spec.spikes || []) if (t >= sp.t && t < sp.t + (sp.dur || 1 / fps)) { p = p.map(v => v.slice()); p[sp.joint][0] += sp.dx ?? 0.6; }
    const hc = [(p[23][0] + p[24][0]) / 2, (p[23][1] + p[24][1]) / 2, (p[23][2] + p[24][2]) / 2];
    const world = p.map(v => [v[0] - hc[0] + R.n() * nz, -(v[1] - hc[1]) + R.n() * nz, -(v[2] - hc[2]) * ds + R.n() * nz]);
    const lm = project(p, cam).map(v => [v[0] + R.n() * npx, v[1] + R.n() * npx, v[2], 1]);
    for (const hd of spec.hide || []) if (t >= hd.from && t <= hd.to) for (const j of hd.joints) lm[j][3] = hd.v ?? 0;
    if (spec.blur && prev) {
      for (const [wr, el, ix] of [[15, 13, 19], [16, 14, 20]]) {
        const sp = Math.hypot(p[wr][0] - prev[wr][0], p[wr][1] - prev[wr][1], p[wr][2] - prev[wr][2]) * fps;
        if (sp > spec.blur.speed) for (const j of [wr, el, ix, ix - 2, ix + 2]) lm[j][3] = spec.blur.v ?? 0.3;
      }
    }
    prev = p;
    frames.push({ t, tv: t * slow, lm, world });
  }
  return {
    sport: spec.sport || 'swing', action: spec.action || null, view: spec.view || null, source: 'demo', demo: true,
    width: cam.W, height: cam.H, fps, fileFps: fps / slow, slow, frames, windows: [{ a: 0, b: (n - 1) / fps }],
    coarse: null, camera: null, timing: { model: 'demo', delegate: '—', msPerFrame: 0 }, settings: { hand: spec.hand || 'R', slow, heightM: null },
  };
}

// ---- 時間曲線的小工具 ----
/** 0→1 的平滑過渡（三次，頭尾速度 0）。 */
export const ease = (a, b, t) => { if (b <= a) return t >= b ? 1 : 0; const u = clamp((t - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
/** 0→1 的加速（頭速度 0，尾速度最大）：u²。 */
export const easeIn = (a, b, t) => { if (b <= a) return t >= b ? 1 : 0; const u = clamp((t - a) / (b - a), 0, 1); return u * u; };
/** 0→1 的減速（頭速度最大，尾速度 0）：1 − (1 − u)²。 */
export const easeOut = (a, b, t) => { if (b <= a) return t >= b ? 1 : 0; const u = clamp((t - a) / (b - a), 0, 1); return 1 - (1 - u) * (1 - u); };
/** 分段的關鍵影格：keys＝[[t, 值或陣列, 緩動（'ease'｜'in'｜'out'｜'lin'，用在這一段往下一個 key）], …]。 */
export function keyed(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let k = 0; k < keys.length - 1; k++) {
    const [ta, va, kind] = keys[k], [tb, vb] = keys[k + 1];
    if (t <= tb) {
      const f = kind === 'in' ? easeIn(ta, tb, t) : kind === 'out' ? easeOut(ta, tb, t) : kind === 'lin' ? clamp((t - ta) / Math.max(1e-9, tb - ta), 0, 1) : ease(ta, tb, t);
      return Array.isArray(va) ? va.map((x, i) => x + (vb[i] - x) * f) : va + (vb - va) * f;
    }
  }
  return keys[keys.length - 1][1];
}
