// 籃球投籃的合成動作（規格 12.1）：已知參數的跳投／定點投籃，給單元測試與「看示範」。這不是真人資料。
// 右手投籃；側面（side）：投籃的人面向畫面右邊（籃框在右），投籃手那一側朝鏡頭；正面（front）：面向鏡頭。
import { bodyPose, makeRaw, project, dirOf, ease, FACE_CAMERA, DEFAULT_CAM, mirrorPose } from '../swing/synth.js';
import { add, mul, norm, cross, rotY, UP, DEG, J, sides } from '../swing/vec.js';
import { ang2, tiltSigned, elevation, shMid2, hipMid2 } from '../swing/plane.js';

export const G = 9.80665;
export const SHOT_DEFAULT = {
  dipDepth: 0.14,      // 下沉時骨盆往下（公尺）
  tDip: -0.55,         // 下沉最低（相對出手，秒）
  jump: 0.25,          // 跳躍高度（公尺）；0＝定點投籃
  dtApex: -0.03,       // 出手相對最高點（秒，負＝上升時出手）
  hold: 0.12,          // 定點停留（秒）；0＝一段式
  spUp: 0.24,          // 定點時手腕在肩中點上方（公尺）
  spFwd: 0.08,         // 定點時手腕在肩中點前方
  relElev: 62,         // 出手時手臂仰角（度）
  drift: 0.05,         // 落地往前飄（公尺）
  lean: 3,             // 出手時軀幹前傾
};
/** 一次投籃（右手、本地座標），t 相對出手的秒數。 */
export function shotPose(t, P, facing) {
  const S = { ...SHOT_DEFAULT, ...P };
  const F0 = dirOf(facing), R0 = norm(cross(F0, UP));
  const h0 = 0.08 + 0.87 * 0.998;                     // 站直時的骨盆高
  const tf = S.jump > 0 ? Math.sqrt(8 * S.jump / G) : 0;
  const tAP = -S.dtApex, tTO = tAP - tf / 2, tLD = tAP + tf / 2;
  const tStart = S.tDip - 0.5;
  // 骨盆高度
  let y;
  if (t < tStart) y = h0;
  else if (t < S.tDip) y = h0 - S.dipDepth * ease(tStart, S.tDip, t);
  else if (S.jump > 0 && t < tTO) y = h0 - S.dipDepth * (1 - ease(S.tDip, tTO, t));
  else if (S.jump > 0 && t < tLD) { const u = t - tTO, v0 = G * tf / 2; y = h0 + v0 * u - 0.5 * G * u * u; }
  else if (S.jump > 0) y = h0 - 0.08 * Math.sin(Math.PI * Math.min(1, (t - tLD) / 0.35));
  else y = h0 - S.dipDepth * (1 - ease(S.tDip, Math.min(-0.05, S.tDip + 0.4), t));
  const fly = S.jump > 0 && t >= tTO && t < tLD ? (t - tTO) / tf : S.jump > 0 && t >= tLD ? 1 : 0;
  const fwd = S.drift * fly;
  const lift = Math.max(0, y - h0);
  const root = add([0, y, 0], mul(F0, fwd - 0.03));
  const ankL = add(add(mul(R0, -0.13), [0, 0.08 + lift, 0]), mul(F0, fwd)), ankR = add(add(mul(R0, 0.13), [0, 0.08 + lift, 0]), mul(F0, fwd + 0.05));
  // 投籃手：拿球 → 定點（停 hold 秒）→ 出手（加速到出手、之後減速）
  const shC = add(root, [0, 0.5, 0]);
  const shR = add(shC, mul(R0, 0.19));
  const pt = (f, u, l = 0) => add(add(add(shC, mul(F0, f)), [0, u, 0]), mul(R0, l));
  const hold0 = [0.28, -0.30, 0.12], sp = [S.spFwd, S.spUp, 0.16];
  const re = S.relElev / DEG, ext = [Math.cos(re) * 0.62, Math.sin(re) * 0.62, 0.19];   // 比手臂長一點：出手後手肘伸到底就停住
  const fin = [Math.cos(re) * 0.50 + 0.03, Math.sin(re) * 0.50 - 0.08, 0.19];
  const tExt = 0.11;                                  // 從定點伸直到出手的時間
  const tDec = 0.03;                                  // 出手後手肘再伸直到底的時間（手速從峰值降到 0）
  // 伸直的進度：手速從 0 直線升到出手（峰值），再直線降到 0（三角形的速度曲線，出手就是手速峰值）
  const prog = (t0, tt) => { const tot = (0 - t0) / 2 + tDec / 2; if (tt <= t0) return 0; if (tt <= 0) return ((tt - t0) ** 2 / (2 * (0 - t0))) / tot; if (tt <= tDec) return ((0 - t0) / 2 + tt - tt * tt / (2 * tDec)) / tot; return 1; };
  const tSPend = -tExt, tSP0 = tSPend - S.hold, tLift0 = S.tDip - 0.4;
  let w;
  if (S.hold > 0) {
    if (t < tLift0) w = hold0;
    else if (t < tSP0) {
      // 球先往前上方舉，再往後上方帶到定點（手腕離肩膀最近的時候就是定點，手肘彎最多）
      const way = [0.36, 0.30, 0.15], tm = tLift0 + (tSP0 - tLift0) * 0.55;
      if (t < tm) { const u = ease(tLift0, tm, t); w = hold0.map((v, i) => v + (way[i] - v) * u); } else { const u = ease(tm, tSP0, t); w = way.map((v, i) => v + (sp[i] - v) * u); }
    }
    else if (t < tSPend) w = sp;
    else if (t < tDec) { const u = prog(tSPend, t); w = sp.map((v, i) => v + (ext[i] - v) * u); }
    else if (t < 0.45) { const u = ease(tDec, 0.25, t); w = ext.map((v, i) => v + (fin[i] - v) * u); }
    else { const u = ease(0.45, 1.1, t); w = fin.map((v, i) => v + (hold0[i] - v) * u); }
  } else {
    // 一段式：球一路從下巴往上推，手肘一路伸直（中間不停）
    const chin = [0.20, 0.08, 0.16];
    if (t < S.tDip - 0.6) w = hold0;
    else if (t < S.tDip) { const u = ease(S.tDip - 0.6, S.tDip, t); w = hold0.map((v, i) => v + (chin[i] - v) * u); }
    else if (t < tDec) {
      // 下沉之後手肘一路慢慢伸直（不停），最後 0.12 秒才加速出手
      const u = t < -0.12 ? 0.2 * (t - S.tDip) / (-0.12 - S.tDip) : 0.2 + 0.8 * prog(-0.12, t);
      w = chin.map((v, i) => v + (ext[i] - v) * u);
    }
    else if (t < 0.45) { const u = ease(tDec, 0.25, t); w = ext.map((v, i) => v + (fin[i] - v) * u); }
    else { const u = ease(0.45, 1.1, t); w = fin.map((v, i) => v + (hold0[i] - v) * u); }
  }
  const wrR = pt(w[0], w[1], w[2]);
  const offOn = t < 0.02 ? 1 : t > 0.6 ? ease(0.6, 1.1, t) : Math.max(0, 1 - (t - 0.02) / 0.2);
  const wrL = add(pt(w[0] - 0.02, w[1] - 0.06, -0.05), mul(UP, -0.4 * (1 - offOn)));
  return bodyPose({ facing, root, lean: S.lean * Math.min(1, Math.max(0, (t - S.tDip) / 0.4 + 0.5)), ankL, ankR, wrL, wrR, kneePole: F0,
    poleR: add(mul(F0, 0.2), mul(UP, -1)), poleL: add(mul(F0, 0.2), add(mul(UP, -1), mul(R0, -0.6))), handDirR: add(mul(F0, 0.3), UP) });
}
export const FACING = { side: 0, front: FACE_CAMERA };
/** spec：{ shots: [參數…], view, gap, fps, phase, hand, noisePx, noise, cameraDeg, blur, spikes, seed, pxScale } → raw（另帶 releases） */
export function makeShotRaw(spec = {}) {
  const shots = spec.shots || [{}], view = spec.view || 'side', facing = FACING[view] ?? 0;
  const lead = spec.lead ?? 1.8, gaps = Array.isArray(spec.gap) ? spec.gap : shots.map(() => spec.gap ?? 3.0);
  const rel = []; let t = lead; for (let k = 0; k < shots.length; k++) { rel.push(t); t += gaps[k] ?? 3.0; }
  const duration = rel[rel.length - 1] + (spec.tail ?? 1.6);
  const poseAt = (tt) => { let k = rel.findIndex(x => x + 1.2 >= tt); if (k < 0) k = rel.length - 1; return shotPose(tt - rel[k], shots[k], facing); };
  const raw = makeRaw({ ...spec, poseAt, duration, fps: spec.fps || 120, sport: 'basketball', action: 'shot', view, cam: { ...DEFAULT_CAM, W: 1280, H: 720, scale: 280, ...(spec.cam || {}) } });
  raw.releases = rel.map(x => x + (spec.phase || 0) / (spec.fps || 120));
  return raw;
}
/** 答案：設計的事件時刻；畫面量測的指標在設計的事件時刻、對無雜訊的畫面座標套定義。 */
export function shotTruth(spec = {}) {
  const shots = spec.shots || [{}], view = spec.view || 'side', facing = FACING[view];
  const raw = makeShotRaw({ ...spec, noise: 0, noisePx: 0 });
  const cam = { ...DEFAULT_CAM, W: 1280, H: 720, scale: spec.pxScale || 280, ...(spec.cam || {}) };
  const U = 1.70 * cam.scale;
  return shots.map((sh, k) => {
    const S = { ...SHOT_DEFAULT, ...sh }, r = raw.releases[k];
    const img = (rel) => { let p = shotPose(rel, S, facing); if (spec.hand === 'L') p = mirrorPose(p); return project(p, cam); };
    const tf = S.jump > 0 ? Math.sqrt(8 * S.jump / G) : 0, tAP = -S.dtApex;
    const hit = sides(spec.hand === 'L' ? 'L' : 'R').hit;
    const pR = img(0), pD = img(S.tDip), pS = img(-0.16 - 1e-4);
    const ground = img(-2)[J.rHeel][1];
    const ev = { REL: r, DIP: r + S.tDip, SP: S.hold > 0 ? r - 0.16 : null };
    if (S.jump > 0) Object.assign(ev, { TO: r + tAP - tf / 2, LD: r + tAP + tf / 2, AP: r + tAP });
    const knee = (p) => Math.min(ang2(p[J.lHip], p[J.lKnee], p[J.lAnk]), ang2(p[J.rHip], p[J.rKnee], p[J.rAnk]));
    return {
      events: ev, U,
      kneeDip: knee(pD), spH: (pS[J.nose][1] - pS[hit.wr][1]) / U, spElbow: ang2(pS[hit.sh], pS[hit.el], pS[hit.wr]), spHold: S.hold,
      relH: (ground - pR[hit.wr][1]) / U, relElbow: ang2(pR[hit.sh], pR[hit.el], pR[hit.wr]), relKnee: ang2(pR[hit.hip], pR[hit.knee], pR[hit.ank]),
      armElev: elevation(pR[hit.sh], pR[hit.wr]), trunkREL: tiltSigned(hipMid2(pR), shMid2(pR), spec.hand === 'L' && view === 'side' ? -1 : 1),
      dtApex: S.jump > 0 ? S.dtApex : null, relPhase: S.jump > 0 ? (tf / 2 - tAP) / tf : null, jumpH: S.jump > 0 ? S.jump * 100 : null,
      drift: S.jump > 0 ? S.drift * 1.0 / 1.70 : null,
    };
  });
}
/** 首頁「看示範」：同一個人連續 8 球（側面），出手時機與高度各有一點不同。 */
export function demoShotRaw(view = 'side') {
  return makeShotRaw({
    view, fps: 120, noisePx: 1.2, noise: 0.01, seed: 8,
    shots: [{}, { dtApex: 0.0 }, { dtApex: -0.06, relElev: 58 }, { jump: 0.22 }, { dtApex: 0.05, spUp: 0.25 }, { relElev: 65 }, { hold: 0, jump: 0.2 }, { dtApex: -0.02 }],
  });
}
