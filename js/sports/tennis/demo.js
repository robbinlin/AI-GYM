// 合成的揮拍動作：用簡化的人體模型產生一段已知參數的動作。
// 用途：單元測試（答案已知）、首頁的「看示範」。這不是真人資料。
import { add, sub, mul, norm, cross, len, dot, lerp, smoothstep, bump, rotY, UP, DEG } from './vec.js';

const DIM = { hipHalf: 0.15, shHalf: 0.19, trunk: 0.50, upper: 0.30, fore: 0.26, hand: 0.09, thigh: 0.44, shank: 0.43, ankleH: 0.08 };
export const GOOD = { turn: 70, knee: 122, lean: 6, finish: 0.16, offPrep: true, offImpact: true };
export const BAD = { turn: 22, knee: 152, lean: 24, finish: -0.16, offPrep: false, offImpact: false };

function catmull(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];
  let k = 0; while (keys[k + 1][0] < t) k++;
  const p0 = keys[Math.max(0, k - 1)][1], p1 = keys[k][1], p2 = keys[k + 1][1], p3 = keys[Math.min(keys.length - 1, k + 2)][1];
  const u = (t - keys[k][0]) / (keys[k + 1][0] - keys[k][0]), u2 = u * u, u3 = u2 * u;
  return [0, 1, 2].map(i => 0.5 * ((2 * p1[i]) + (-p0[i] + p2[i]) * u + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * u2 + (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * u3));
}
function twoBone(root, target, l1, l2, pole) {
  let v = sub(target, root); let d = len(v);
  const max = (l1 + l2) * 0.985;
  if (d > max) { v = mul(norm(v), max); d = max; }
  const end = add(root, v), axis = norm(v);
  let bend = norm(sub(pole, mul(axis, dot(pole, axis))));
  if (len(bend) < 1e-6) bend = [0, -1, 0];
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  return { mid: add(add(root, mul(axis, a)), mul(bend, h)), end };
}

/** 一格的姿勢（本地座標：x＝球員右手邊、y＝上、z＝球網方向的反向，也就是面向 −z）。t：距離擊球的格數。 */
function poseLocal(t, P, kind) {
  const fh = kind !== 'backhand1' && kind !== 'backhand2';
  const sw = fh ? 1 : -1;                       // 反拍：揮拍在身體左側、轉向相反
  const F = [0, 0, -1], R = [1, 0, 0];
  const L3 = (lat, up, fwd) => [lat, up, -fwd];
  // 肩膀轉動（度，往引拍方向為負）
  let psi;
  const T = P.turn;
  if (kind === 'serve') psi = -55 * bump(t, -30, -12, 2) + 40 * smoothstep(0, 10, t) * (1 - smoothstep(20, 32, t));
  else if (kind === 'backhand1') {
    // 單手反拍：擊球時肩膀還是側身（約 35°），之後才慢慢打開
    psi = t < -9 ? T * smoothstep(-30, -13, t) : t < 0 ? T - (T - 35) * smoothstep(-9, 0, t) : 35 - 45 * smoothstep(0, 12, t) * (1 - smoothstep(20, 32, t)) - 35 * smoothstep(20, 32, t);
  } else {
    psi = t < -9 ? -T * smoothstep(-30, -13, t) : t < 0 ? -T + (T + 8) * smoothstep(-9, 0, t) : 8 + 67 * smoothstep(0, 10, t) * (1 - smoothstep(20, 32, t)) - 8 * smoothstep(20, 32, t);
    psi *= sw;
  }
  const psiP = psi * 0.55;
  const kneeTarget = 162 - (162 - P.knee) * bump(t, -28, -9, 4);
  const lean = 5 + (P.lean - 5) * bump(t, -12, 0, 10);
  const ankles = [L3(-0.20, DIM.ankleH, 0.12), L3(0.24, DIM.ankleH, 0)];
  // 找一個髖高，讓比較彎的那條腿剛好是目標膝角
  const hipsAt = (h) => { const c = L3(0, h, 0.05); return [rotY(add(c, mul(R, -DIM.hipHalf)), c, psiP), rotY(add(c, mul(R, DIM.hipHalf)), c, psiP), c]; };
  const kneeOf = (hip, ank) => { const d = Math.min(len(sub(ank, hip)), DIM.thigh + DIM.shank - 1e-4); return Math.acos(Math.max(-1, Math.min(1, (DIM.thigh ** 2 + DIM.shank ** 2 - d * d) / (2 * DIM.thigh * DIM.shank)))) * DEG; };
  let lo = 0.45, hi = 0.95;
  for (let it = 0; it < 30; it++) { const h = (lo + hi) / 2; const [hl, hr] = hipsAt(h); if (Math.min(kneeOf(hl, ankles[0]), kneeOf(hr, ankles[1])) < kneeTarget) lo = h; else hi = h; }
  const [hipL, hipR, hipC] = hipsAt((lo + hi) / 2);
  const Fp = rotY(F, [0, 0, 0], psiP), Fs = rotY(F, [0, 0, 0], psi), Rs = rotY(R, [0, 0, 0], psi);
  const kneeL = twoBone(hipL, ankles[0], DIM.thigh, DIM.shank, Fp).mid, kneeR = twoBone(hipR, ankles[1], DIM.thigh, DIM.shank, Fp).mid;
  const lr = lean / DEG;
  const shC = add(hipC, add(mul(UP, DIM.trunk * Math.cos(lr)), mul(Fs, DIM.trunk * Math.sin(lr))));
  const shL = add(shC, mul(Rs, -DIM.shHalf)), shR = add(shC, mul(Rs, DIM.shHalf));
  const Fh = rotY(F, [0, 0, 0], psi * 0.35), Rh = rotY(R, [0, 0, 0], psi * 0.35);
  const nose = add(shC, add(mul(UP, 0.17), mul(Fh, 0.09)));
  const earL = add(shC, add(mul(UP, 0.19), mul(Rh, -0.075))), earR = add(shC, add(mul(UP, 0.19), mul(Rh, 0.075)));
  // 持拍手（右手）手腕的路徑，相對肩中點
  let hitKeys, offKeys;
  if (kind === 'serve') {
    hitKeys = [[-36, [0.15, -0.25, 0.28]], [-22, [0.30, -0.30, 0.05]], [-12, [0.34, 0.16, -0.14]], [-5, [0.18, 0.02, -0.28]], [0, [0.20, 0.62, 0.22]], [5, [0.02, 0.10, 0.45]], [10, [-0.22, -0.32, 0.30]], [20, [-0.20, -0.35, 0.22]], [34, [0.15, -0.25, 0.28]]];
    offKeys = [[-36, [-0.05, -0.25, 0.30]], [-14, [-0.12, 0.45, 0.28]], [-4, [-0.15, 0.20, 0.25]], [2, [-0.12, -0.18, 0.18]], [34, [-0.05, -0.25, 0.30]]];
  } else if (!fh) {
    const fin = P.finish;
    hitKeys = [[-36, [0.12, -0.25, 0.30]], [-22, [-0.20, -0.15, 0.10]], [-13, [-0.38, -0.12, -0.20]], [-5, [-0.36, -0.40, -0.25]], [0, [-0.05, -0.30, 0.45]], [4, [0.30, Math.min(0.0, fin + 0.1), 0.42]], [9, [0.48, fin, 0.10]], [20, [0.48, fin - 0.03, 0.0]], [34, [0.12, -0.25, 0.30]]];
    offKeys = [[-36, [0.02, -0.25, 0.30]], [-22, [-0.28, -0.18, 0.05]], [-8, [-0.32, -0.20, -0.10]], [0, [-0.34, -0.25, -0.22]], [10, [-0.36, -0.22, -0.28]], [22, [-0.2, -0.3, 0.1]], [34, [0.02, -0.25, 0.30]]];
  } else {
    const fin = P.finish;
    hitKeys = [[-36, [0.12, -0.25, 0.30]], [-22, [0.38, -0.12, 0.05]], [-13, [0.48, -0.10, -0.32]], [-5, [0.45, -0.45, -0.35]], [0, [0.42, -0.28, 0.38]], [4, [0.05, Math.min(0.02, fin + 0.1), 0.50]], [9, [-0.22, fin, 0.22]], [20, [-0.24, fin - 0.03, 0.12]], [34, [0.12, -0.25, 0.30]]];
    const prep = P.offPrep ? [0.15, -0.05, 0.40] : [-0.22, -0.50, 0.04];
    const imp = P.offImpact ? [-0.10, -0.20, 0.20] : [-0.36, -0.26, -0.30];
    offKeys = [[-36, [0.02, -0.25, 0.30]], [-24, prep], [-8, prep], [0, imp], [8, imp], [20, [-0.2, -0.3, 0.1]], [34, [0.02, -0.25, 0.30]]];
  }
  let hk = catmull(hitKeys, t);
  const ok = catmull(offKeys, t);
  // 指定擊球格的手腕位置（揮拍空間的測試用）：把設計擊球格前後一段路徑平滑地平移過去，擊球格剛好落在指定位置
  if (P.contactSide != null || P.contactFront != null || P.contactUp != null) {
    // 擊球前後 6 格整段平移（速度不變，擊球格與揮拍方向不變），再往外平滑地接回原本的路徑
    const base = catmull(hitKeys, 0), w = smoothstep(-15, -6, t) * (1 - smoothstep(5, 13, t));
    const want = [P.contactSide ?? base[0], P.contactUp ?? base[1], P.contactFront ?? base[2]];
    hk = hk.map((v, k) => v + (want[k] - base[k]) * w);
  }
  let wrR = add(shC, L3(hk[0], hk[1], hk[2])), wrL = add(shC, L3(ok[0], ok[1], ok[2]));
  const armR = twoBone(shR, wrR, DIM.upper, DIM.fore, add(mul(UP, -1), mul(Rs, 0.5)));
  if (kind === 'backhand2') { const w = smoothstep(-26, -18, t) * (1 - smoothstep(4, 9, t)); wrL = lerp(wrL, add(armR.end, [0, 0.09, 0]), w); }
  const armL = twoBone(shL, wrL, DIM.upper, DIM.fore, add(mul(UP, -1), mul(Rs, -0.5)));
  const p = Array.from({ length: 33 }, () => [0, 0, 0]);
  const hand = (wr, el, side) => { const d = norm(sub(wr, el)); return [add(wr, mul(d, DIM.hand)), add(add(wr, mul(d, DIM.hand * 0.85)), mul(Rs, 0.03 * side)), add(add(wr, mul(d, DIM.hand * 0.5)), mul(UP, 0.03))]; };
  const hl = hand(armL.end, armL.mid, -1), hr = hand(armR.end, armR.mid, 1);
  p[0] = nose; p[7] = earL; p[8] = earR;
  for (const i of [1, 2, 3, 4, 5, 6, 9, 10]) p[i] = add(nose, [0, i < 7 ? 0.03 : -0.04, 0]);
  p[11] = shL; p[12] = shR; p[13] = armL.mid; p[14] = armR.mid; p[15] = armL.end; p[16] = armR.end;
  p[19] = hl[0]; p[17] = hl[1]; p[21] = hl[2]; p[20] = hr[0]; p[18] = hr[1]; p[22] = hr[2];
  p[23] = hipL; p[24] = hipR; p[25] = kneeL; p[26] = kneeR; p[27] = ankles[0]; p[28] = ankles[1];
  for (const [ank, heel, toe] of [[27, 29, 31], [28, 30, 32]]) { p[heel] = add(p[ank], [0, -0.07, 0.05]); p[toe] = add(p[ank], [0, -0.07, -0.18]); }
  return p;
}

const SWAP = [[11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32], [7, 8], [1, 4], [2, 5], [3, 6], [9, 10]];
function mirror(p) {
  const q = p.map(v => [-v[0], v[1], v[2]]);
  for (const [a, b] of SWAP) { const t = q[a]; q[a] = q[b]; q[b] = t; }
  return q;
}

/**
 * 產生一段合成影片的偵測結果（和真實分析同樣的 raw 格式）。
 * spec：{ strokes: [{ kind, ...參數 }], hand, gap（兩拍間隔格數）, headingDeg（球網方向，0＝畫面右方，90＝遠離鏡頭）, fps, noise,
 *         depthScale（世界座標的深度相對髖中點乘上這個倍數，模擬單一鏡頭的深度誤差；不影響畫面座標）,
 *         pxScale（畫面上 1 公尺幾個像素，預設 330）,
 *         hide: [{ joints: [編號…], from, to（格，含）, v（可見度） }] }
 * 每一拍可以多給 contactSide、contactFront、contactUp：擊球格持拍手腕相對肩中點的橫向（往持拍手那一側為正）、前方（往球網）、高度（公尺）。
 * 這些參數都沒給時，輸出和以前完全一樣。
 */
export function makeTennisRaw(spec = {}) {
  const strokes = spec.strokes || [{ kind: 'forehand', ...GOOD }];
  const gap = spec.gap || 75, fps = spec.fps || 30, lead = spec.lead ?? 45, tail = spec.tail ?? 45;
  const n = lead + (strokes.length - 1) * gap + tail + 1;
  const centers = strokes.map((_, k) => lead + k * gap);
  const head = spec.headingDeg ?? 0;
  const W = 720, H = 1280, scale = spec.pxScale ?? 330, ds = spec.depthScale ?? 1;
  let seed = spec.seed || 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 - 0.5; };
  const frames = [];
  for (let i = 0; i < n; i++) {
    let k = 0; for (let j = 1; j < centers.length; j++) if (Math.abs(i - centers[j]) < Math.abs(i - centers[k])) k = j;
    const st = strokes[k];
    let p = poseLocal(Math.max(-36, Math.min(34, i - centers[k])), { ...GOOD, ...st }, st.kind || 'forehand');
    if (spec.hand === 'L') p = mirror(p);
    // 本地（面向 −z）→ 世界：繞鉛直軸轉到指定的球網方向
    p = p.map(v => rotY(v, [0, 0, 0], head - 90));
    const hc = [(p[23][0] + p[24][0]) / 2, (p[23][1] + p[24][1]) / 2, (p[23][2] + p[24][2]) / 2];
    const nz = spec.noise || 0;
    const world = p.map(v => [v[0] - hc[0] + rnd() * nz, -(v[1] - hc[1]) + rnd() * nz, -(v[2] - hc[2]) * ds + rnd() * nz]);
    const lm = p.map(v => [W / 2 + v[0] * scale, H * 0.78 - v[1] * scale, -v[2], 1]);
    for (const hd of spec.hide || []) if (i >= hd.from && i <= hd.to) for (const j of hd.joints) lm[j][3] = hd.v ?? 0;
    frames.push({ t: i / fps, tv: i / fps, lm, world });
  }
  return { sport: 'tennis', source: 'demo', demo: true, width: W, height: H, fps, frames, centers, timing: { model: 'demo', delegate: '—', msPerFrame: 0 }, settings: { hand: spec.hand || 'R' } };
}

/**
 * 揮拍空間的答案（測試用）：同樣的 spec，無雜訊的姿勢在每一拍的設計擊球格，
 * 以真正的球網方向為準，持拍手腕離軀幹中心的橫向距離與前後位置（除以軀幹長）。
 * 回傳 [{ side, front, T }]，每拍一個。手臂伸不到時合成器會把手腕夾住，所以答案要從這裡拿，不要從參數換算。
 */
export function spacingTruth(spec = {}) {
  const strokes = spec.strokes || [{ kind: 'forehand', ...GOOD }];
  return strokes.map((st) => {
    const P = { ...GOOD, ...st }, kind = st.kind || 'forehand';
    const pose = (t) => { const p = poseLocal(t, P, kind); return spec.hand === 'L' ? mirror(p) : p; };
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const Ts = [];
    for (let t = -36; t <= 34; t++) { const p = pose(t); Ts.push(len(sub(mid(p[11], p[12]), mid(p[23], p[24])))); }
    Ts.sort((a, b) => a - b);
    const T = Ts[Math.floor(Ts.length / 2)];
    const p = pose(0), wr = spec.hand === 'L' ? 15 : 16;
    const C = mid(mid(p[11], p[12]), mid(p[23], p[24]));
    const d = [p[wr][0] - C[0], 0, p[wr][2] - C[2]];
    const f = [0, 0, -1];                       // 本地座標裡球網在 −z
    const l = [f[2], 0, -f[0]];
    return { side: Math.abs(dot(d, l)) / T, front: dot(d, f) / T, T };
  });
}

/** 首頁「看示範」用的一段：5 拍正拍，其中幾拍刻意加入問題。 */
export function demoTennisRaw() {
  return makeTennisRaw({
    headingDeg: 20,
    strokes: [
      { kind: 'forehand', ...GOOD },
      { kind: 'forehand', ...GOOD, turn: 28, knee: 150 },
      { kind: 'forehand', ...GOOD, turn: 30, knee: 146, finish: -0.14 },
      { kind: 'forehand', ...GOOD, knee: 148, lean: 21, offImpact: false },
      { kind: 'forehand', ...GOOD, turn: 26, finish: -0.12, offImpact: false },
    ],
  });
}
