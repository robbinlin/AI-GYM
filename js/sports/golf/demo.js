// 高爾夫的合成揮桿（規格 12.1）：已知參數的動作，給單元測試（答案已知）與「看示範」。這不是真人資料。
// 右手球員；正面（front）：球員面向鏡頭，目標在畫面右邊；後方沿目標線（side）：球員面向畫面右邊，球在右邊。
import { bodyPose, makeRaw, project, dirOf, ease, easeIn, easeOut, keyed, FACE_CAMERA, DEFAULT_CAM, mirrorPose } from '../swing/synth.js';
import { add, sub, mul, norm, cross, rotY, UP, DEG, J, mid2 } from '../swing/vec.js';
import { ang2, tiltSigned, shMid2, hipMid2, head2 } from '../swing/plane.js';

/** 一次揮桿的參數（預設值是「常見範圍」裡的一組）。時間都是秒；角度是度；移動量是公尺。 */
export const GOLF_DEFAULT = {
  tBack: 0.85, tDown: 0.28, tAddr: 1.0,
  shTurn: 90, hipTurn: 45,
  spineAD: 35, knee: 155,            // 準備：軀幹前傾、膝蓋角（ang2，180＝伸直）
  sideAD: 8, sideImp: 22,            // 脊柱往遠離目標那一側倒
  spineTopD: 0, spineImpD: 0,        // 前傾的變化（負＝起身）
  hipSwayTop: 0.03, hipSwayImp: -0.04, // 骨盆左右（遠離目標為正，公尺）
  hipToBall: 0.0,                    // 擊球時骨盆往球的方向（公尺）
  headDrop: 0.0,                     // 擊球時骨盆（連帶頭）往下（公尺）
  impAhead: 0.0,                     // 擊球時手比準備位置更靠目標（公尺，測 IMP 的偏差）
  topArc: 165,                       // 上桿頂點手在揮桿圓上轉了幾度
  handLift: 0,                       // 手的整條路徑往上移（公尺；測「準備時手要夠低」的檢查用）
};

const RAD = 0.55, PLANE = 50;          // 揮桿圓的半徑、圓面相對鉛直往後倒的角度
/**
 * 一次揮桿（右手、本地座標：目標在 −R0 方向）。t：相對擊球的秒數。回傳 33 點。
 * facing：身體正前方的方位角（正面＝面向鏡頭；後方＝面向畫面右邊）。
 */
export function golfPose(t, P, facing) {
  const G = { ...GOLF_DEFAULT, ...P };
  const F0 = dirOf(facing), R0 = norm(cross(F0, UP));         // R0：身體右側＝遠離目標
  const tTA = -(G.tBack + G.tDown), tTOP = -G.tDown;
  const phTop = G.topArc, phFin = 200, tFin = phFin / phTop * G.tDown / 1.0;
  // 手在揮桿圓上的角度（0＝準備位置；正＝往遠離目標、往上）
  const ahead = Math.asin(Math.max(-0.9, Math.min(0.9, G.impAhead / RAD))) * DEG;
  let ph;
  if (t < tTA) ph = 0;
  else if (t < tTOP) ph = phTop * ease(tTA, tTOP, t);
  else if (t < 0) ph = phTop + (-ahead - phTop) * easeIn(tTOP, 0, t);
  else ph = -ahead - (phFin - ahead) * easeOut(0, tFin, t);
  const turn = (v0, top, imp, fin) => (t < tTA ? v0 : t < tTOP ? v0 + (top - v0) * ease(tTA, tTOP, t) : t < 0 ? top + (imp - top) * ease(tTOP, 0, t) : imp + (fin - imp) * ease(0, 0.6, t));
  const trunkYaw = -turn(0, G.shTurn, -20, -100);       // 右手球員上桿往順時針（從上面看）
  const pelvisYaw = -turn(0, G.hipTurn, -35, -80);
  const lean = turn(G.spineAD, G.spineAD + G.spineTopD, G.spineAD + G.spineImpD, 12);
  const side = turn(G.sideAD, G.sideAD, G.sideImp, 5);
  const sway = turn(0, G.hipSwayTop, G.hipSwayImp, -0.10);
  const toBall = turn(0, 0, G.hipToBall, G.hipToBall);
  const drop = turn(0, 0, G.headDrop, 0);
  // 腳與骨盆
  const ankL = add(mul(R0, -0.22), [0, 0.08, 0]), ankR = add(mul(R0, 0.22), [0, 0.08, 0]);
  const thighShank = 0.44 + 0.43, kn = G.knee / DEG;
  const legLen = Math.sqrt(0.44 ** 2 + 0.43 ** 2 - 2 * 0.44 * 0.43 * Math.cos(kn));
  const hipBack = Math.sin(G.spineAD / DEG) * 0.12;
  const rootH = 0.08 + Math.sqrt(Math.max(0.1, legLen ** 2 - 0.22 ** 2 - hipBack ** 2)) * 0.995 + 0 * thighShank;
  const root = add(add([0, rootH - drop, 0], mul(R0, sway)), mul(F0, -hipBack + toBall));
  // 手：準備時的肩中點前方的揮桿圓
  const shC0 = add([0, rootH, 0], add(mul(F0, -hipBack + Math.sin(G.spineAD / DEG) * 0.5), [0, Math.cos(G.spineAD / DEG) * 0.5, 0]));
  const upP = norm(add(mul(UP, Math.cos(PLANE / DEG)), mul(F0, -Math.sin(PLANE / DEG))));
  const O = add(add(shC0, mul(F0, 0.06)), [0, G.handLift, 0]);
  const r = ph / DEG;
  const H = add(O, add(mul(R0, RAD * Math.sin(r)), mul(upP, -RAD * Math.cos(r))));
  const grip = norm(add(mul(R0, -Math.cos(r)), mul(upP, -Math.sin(r))));   // 握把方向（左手在上）
  const wrL = add(H, mul(grip, -0.035)), wrR = add(H, mul(grip, 0.035));
  return bodyPose({ facing, root, pelvisYaw, trunkYaw, lean, side, ankL, ankR, wrL, wrR, kneePole: F0, poleL: add(mul(UP, -1), mul(R0, -0.3)), poleR: add(mul(UP, -1), mul(R0, 0.3)) });
}

export const FACING = { front: FACE_CAMERA, side: 0 };
/**
 * 一段合成影片。spec：{ swings: [參數…], view（'front'｜'side'）, gap（兩次之間的秒數，可給陣列）, fps, phase, hand, cameraDeg, depthScale, noise, noisePx, pxScale, hide, blur, spikes, seed }
 * 回傳 raw，另外帶 impacts（每次的設計擊球時刻，raw 的時間）。
 */
export function makeGolfRaw(spec = {}) {
  const swings = spec.swings || [{}];
  const view = spec.view || 'front';
  const facing = FACING[view] ?? FACE_CAMERA;
  const lead = spec.lead ?? 2.4, tail = spec.tail ?? 1.4;
  const gaps = Array.isArray(spec.gap) ? spec.gap : swings.map(() => spec.gap ?? 4.5);
  const impacts = [];
  let t = lead;
  for (let k = 0; k < swings.length; k++) { impacts.push(t); t += gaps[k] ?? 3.6; }
  const duration = impacts[impacts.length - 1] + tail;
  const poseAt = (tt) => {
    // 收桿後 1 秒內算前一次；之後算下一次（從前一次的收桿姿勢慢慢回到準備姿勢）
    let k = impacts.findIndex(x => x + 1.0 >= tt); if (k < 0) k = impacts.length - 1;
    // 兩次之間：前一次收桿後慢慢回到準備姿勢（用下一次的參數，在準備時間之前做完）
    const P = { ...GOLF_DEFAULT, ...swings[k] };
    const rel = tt - impacts[k];
    const tTA = -(P.tBack + P.tDown);
    if (k > 0 && rel < tTA) {
      const prevImp = impacts[k - 1], back = tt - prevImp;
      const start = 1.0, end = (impacts[k] + tTA - P.tAddr) - prevImp;
      if (back < end) {
        const a = golfPose(Math.min(back, start), { ...GOLF_DEFAULT, ...swings[k - 1] }, facing), b = golfPose(tTA - 0.5, P, facing);
        const u = ease(start, end, back);
        return a.map((v, j) => [v[0] + (b[j][0] - v[0]) * u, v[1] + (b[j][1] - v[1]) * u, v[2] + (b[j][2] - v[2]) * u]);
      }
    }
    return golfPose(rel, P, facing);
  };
  const raw = makeRaw({ ...spec, poseAt, duration, fps: spec.fps || 120, sport: 'golf', action: 'swing', view, cam: { ...DEFAULT_CAM, W: 1280, H: 720, ...(spec.cam || {}) } });
  const sh = (spec.phase || 0) / (spec.fps || 120);
  raw.impacts = impacts.map(x => x + sh);
  return raw;
}

/**
 * 答案（規格 12.1：從沒有雜訊的骨架算，不從參數換算）：每次揮桿的事件時刻與各指標。
 * 轉角類（shTurn、hipTurn、xfactor）是動作本身的參數（要量的「真的轉角」）；其餘是在設計的事件時刻、對無雜訊的畫面座標套定義。
 */
export function golfTruth(spec = {}) {
  const swings = spec.swings || [{}];
  const view = spec.view || 'front', facing = FACING[view];
  const raw = makeGolfRaw({ ...spec, noise: 0, noisePx: 0, hide: [], blur: null, spikes: [] });
  const cam = { ...DEFAULT_CAM, W: 1280, H: 720, ...(spec.cam || {}) };
  if (spec.pxScale) cam.scale = spec.pxScale;
  const U = 1.70 * cam.scale;
  return swings.map((sw, k) => {
    const P = { ...GOLF_DEFAULT, ...sw };
    const imp = raw.impacts[k];
    const ev = { TA: imp - P.tBack - P.tDown, TOP: imp - P.tDown, IMP: imp, AD: imp - P.tBack - P.tDown - 0.05 };
    const img = (rel) => { let p = golfPose(rel, P, facing); if (spec.hand === 'L') p = mirrorPose(p); if (spec.cameraDeg) { const c = [(p[23][0] + p[24][0]) / 2, 0, (p[23][2] + p[24][2]) / 2]; p = p.map(v => rotY(v, c, spec.cameraDeg)); } return project(p, cam); };
    const pAD = img(-P.tBack - P.tDown - 0.1), pTOP = img(-P.tDown), pIMP = img(0);
    const tgt = spec.hand === 'L' ? -1 : 1;
    const ball = view === 'side' ? (spec.hand === 'L' ? -1 : 1) : 1;
    const hd = (p) => head2(p);
    let up = 0, down = 0;
    for (let rel = -P.tBack - P.tDown - 0.1; rel <= 0; rel += 0.002) { const d = (hd(pAD)[1] - hd(img(rel))[1]) / U; up = Math.max(up, d); down = Math.max(down, -d); }
    const tilt = (p, s) => tiltSigned(hipMid2(p), shMid2(p), s);
    const knee = (p) => (2 * 180 - ang2(p[J.lHip], p[J.lKnee], p[J.lAnk]) - ang2(p[J.rHip], p[J.rKnee], p[J.rAnk])) / 2;
    return {
      events: ev,
      tBack: P.tBack, tDown: P.tDown, tempo: P.tBack / P.tDown,
      headUp: up, headDown: down,
      headSwayTop: (hd(pTOP)[0] - hd(pAD)[0]) / U * -tgt, headSwayImp: (hd(pIMP)[0] - hd(pAD)[0]) / U * -tgt,
      hipSwayTop: (hipMid2(pTOP)[0] - hipMid2(pAD)[0]) / U * -tgt, hipSwayImp: (hipMid2(pIMP)[0] - hipMid2(pAD)[0]) / U * -tgt,
      shTurn: P.shTurn, hipTurn: P.hipTurn, xfactor: P.shTurn - P.hipTurn,
      sideTiltImp: tilt(pIMP, -tgt),
      spineAD: tilt(pAD, ball), kneeAD: knee(pAD), spineTop: tilt(pTOP, ball) - tilt(pAD, ball), spineImp: tilt(pIMP, ball) - tilt(pAD, ball),
      hipToBall: (hipMid2(pIMP)[0] - hipMid2(pAD)[0]) / U * ball, headFwd: (hd(pIMP)[0] - hd(pAD)[0]) / U * ball,
      U,
    };
  });
}

/** 首頁「看示範」：5 次揮桿（正面），節奏與轉身各有不同。 */
export function demoGolfRaw(view = 'front') {
  return makeGolfRaw({
    view, fps: 120, noisePx: 1.2, noise: 0.01, seed: 5,
    swings: [
      {},
      { tBack: 0.92, tDown: 0.27, shTurn: 95, hipTurn: 48 },
      { tBack: 0.70, tDown: 0.30, shTurn: 78, hipTurn: 50, hipSwayTop: 0.07 },
      { tBack: 0.88, tDown: 0.29, shTurn: 92, hipTurn: 44, spineImpD: -9, hipToBall: 0.06 },
      { tBack: 0.80, tDown: 0.26, shTurn: 88, hipTurn: 42 },
    ],
  });
}
