// 短跑 v2 校正的合成案例：包住 synth.js，加上標記的三種放法、鏡頭傾斜（滾轉）、點選與皮尺誤差、身體比例和 K 不一致。純函式，只給測試用。
// synth.js 的腿不是剛體：腳離髖太遠時，髖–膝–踝會被拉直並拉長到 1.8 m 以上（v1 的觸地偵測不受影響）。身高換算與體型梯度靠的正是節段長度不變，
// 所以這裡把拉長的腿縮回真正的長度（只動膝與踝；腳跟、腳尖不動，觸地與著地點不變）。rawLegs: true 可以關掉。
// 世界座標同 synth.js：X 沿跑道、Z 往鏡頭為正（0＝道中央）。跑者偏離道中央用 synth.js 的 runnerZ。
import { rng } from '../shared/rng.js';
import { synthSprint, BODY } from './synth.js';

/** 合成跑者的 大腿＋小腿＋軀幹（公尺）。 */
export const BODY_SUM = BODY.thigh + BODY.shin + BODY.torso;
/** 要填多少身高，才會讓 K × 身高 × (1 + err) 等於合成跑者的實際長度；err＝這個人的身體比例和 K 差多少。 */
export const heightFor = (K, err = 0) => BODY_SUM / (K * (1 + err));

/**
 * o：synthSprint 的參數，加上 { marks: [公尺…], place: 'a'|'b'|'c' 或逐個標記的陣列, side: 'near'|'far', offsetM（標記實際離道中央多遠，也是填給程式的偏移）,
 *      trueOffsetM（實際的偏移和填的不同時）, laneWidthM, rollDeg（鏡頭滾轉，繞畫面中心）, clickPx（點選誤差的標準差）, tapeM（填的距離的標準差）, clickSeed, rawLegs, toeLiftM（腳尖、腳跟的關節點比真正貼地的位置高多少）, clip（true 或畫面寬的比例：髖離畫面邊緣不到 3 %／這個比例的影格沒有人） }
 * 回傳 synthSprint 的結果，markers 換成帶放法的；另有 image(X, Y, Z)（含滾轉的投影）、D（鏡頭到標記平面，依 calib.js 的定義）。
 */
export function synthCalib(o = {}) {
  const marks = o.marks ?? [0, 2.5, 5], dir = o.dir ?? 1, s = synthSprint({ ...o, rollDeg: 0, markers: marks });     // 滾轉由這裡轉（標記要在轉之後才點）；synth.js 也有同名的參數，不關掉會轉兩次
  const r = (o.rollDeg ?? 0) * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r), cx = s.width / 2, cy = s.height / 2;
  const turn = ([x, y]) => [cx + (x - cx) * cs - (y - cy) * sn, cy + (x - cx) * sn + (y - cy) * cs];
  const image = (X, Y, Z) => turn(s.project(X, Y, Z));
  const R = rng(o.clickSeed ?? 99), gauss = () => { let u = 0; for (let i = 0; i < 12; i++) u += R(); return u - 6; };
  const click = (X, Z) => { const p = image(X, 0, Z); return [p[0] + gauss() * (o.clickPx ?? 0), p[1] + gauss() * (o.clickPx ?? 0)]; };
  const w = o.laneWidthM ?? 1.22, off = o.offsetM ?? 0.61, side = o.side ?? 'near', zc = (side === 'near' ? 1 : -1) * (o.trueOffsetM ?? off);
  const markers = marks.map((m0, i) => {
    const place = Array.isArray(o.place) ? o.place[i] : o.place ?? 'a', X = m0 * dir, m = m0 + (i ? gauss() * (o.tapeM ?? 0) : 0);
    if (place === 'b') { const n = click(X, w / 2), q = click(X, -w / 2); return { x: n[0], y: n[1], xFar: q[0], yFar: q[1], laneWidthM: w, m, place }; }
    const p = click(X, place === 'c' ? zc : 0);
    return place === 'c' ? { x: p[0], y: p[1], m, place, side, offsetM: off } : { x: p[0], y: p[1], m, place };
  });
  if (!o.rawLegs) s.frames = s.frames.map(rigidLegs(o, s));
  if (o.toeLiftM) { const up = o.toeLiftM * (s.width / 2) / Math.tan(32.5 * Math.PI / 180) / (o.camDist ?? 8); s.frames = s.frames.map(p => (p.lm ? { ...p, lm: p.lm.map((q, i) => (i >= 29 ? [q[0], q[1] - up, q[2], q[3]] : q)) } : p)); }
  const edge = (o.clip === true ? 0.03 : o.clip ?? 0) * s.width;
  if (edge) s.frames = s.frames.map(p => (p.lm && (p.lm[23][0] < edge || p.lm[23][0] > s.width - edge) ? { ...p, lm: null } : p));
  const frames = r ? s.frames.map(f => ({ ...f, lm: f.lm && f.lm.map(p => { const q = turn(p); return [q[0], q[1], p[2], p[3]]; }) })) : s.frames;
  const camDist = o.camDist ?? 8;
  return { ...s, frames, markers, image, runnerZ: o.runnerZ ?? 0, D: markers.every(p => p.place === 'c') ? camDist - zc : camDist };
}

/** 畫面 → 跑者平面（Z＝runnerZ）的世界座標，把超過 大腿＋小腿 的腿縮回來，再投影回畫面。 */
function rigidLegs(o, s) {
  const psi = (o.yawDeg ?? 0) * Math.PI / 180, z = o.runnerZ ?? 0, D = (o.camDist ?? 8) - z, camX = o.camX ?? 2.2 * (o.dir ?? 1), camY = o.camY ?? 1.0;
  const f = (s.width / 2) / Math.tan(32.5 * Math.PI / 180), Lt = BODY.thigh, Ls = BODY.shin;
  const world = (p) => { const th = Math.atan((p[0] - s.width / 2) / f); return [camX + D * Math.tan(th + psi), camY + (s.height / 2 - p[1]) / f * D * Math.cos(th) / Math.cos(th + psi)]; };
  return (fr) => {
    if (!fr.lm) return fr;
    const lm = fr.lm.slice();
    for (const [h, k, a] of [[23, 25, 27], [24, 26, 28]]) {
      const H = world(lm[h]), A = world(lm[a]), d = Math.hypot(A[0] - H[0], A[1] - H[1]);
      if (d <= Lt + Ls) continue;
      for (const [i, L] of [[k, Lt], [a, Lt + Ls]]) { const q = s.project(H[0] + (A[0] - H[0]) * L / d, H[1] + (A[1] - H[1]) * L / d, z); lm[i] = [q[0], q[1], lm[i][2], lm[i][3]]; }
    }
    return { ...fr, lm };
  };
}
