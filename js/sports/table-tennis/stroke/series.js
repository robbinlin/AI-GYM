// 把逐格偵測結果整理成固定每秒 60 格、y 朝上的 3D 關節序列（功能 C，規格 8.3）。
// 以網球的 js/sports/tennis/series.js（buildSeries）為範本：網球是每秒 30 格；桌球要 60 格，另外多回傳原始的取樣率與可見度。
// 平台請求（docs/table-tennis/PLATFORM_REQUESTS.md）：網球的 buildSeries 已經接受 opts.fps，
// 但桌球不能跨運動 import，所以先在這裡寫一份；平台把它搬到 js/sports/shared/ 後改成重新匯出。
// raw.frames：[{ t（秒，已除以慢動作倍率）, tv（影片時間）, lm: [[x,y,z,v]×33]|null, world: [[x,y,z]×33]|null }]
// MediaPipe 的世界座標以髖中點為原點、y 朝下；這裡把 y、z 反號。
export const FPS_TT = 60;
export const J = { nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lPinky: 17, rPinky: 18, lIndex: 19, rIndex: 20, lThumb: 21, rThumb: 22, lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnk: 27, rAnk: 28, lHeel: 29, rHeel: 30, lToe: 31, rToe: 32 };
/** 依持拍手取出「持拍側／非持拍側」的關節編號。 */
export function sides(hand) {
  const R = { sh: J.rSh, el: J.rEl, wr: J.rWr, hip: J.rHip, knee: J.rKnee, ank: J.rAnk };
  const L = { sh: J.lSh, el: J.lEl, wr: J.lWr, hip: J.lHip, knee: J.lKnee, ank: J.lAnk };
  return hand === 'L' ? { hit: L, off: R } : { hit: R, off: L };
}

function lerpPose(a, b, u, dims) {
  const out = new Array(33);
  for (let j = 0; j < 33; j++) { const p = a[j], q = b[j], o = new Array(dims); for (let k = 0; k < dims; k++) o[k] = p[k] + (q[k] - p[k]) * u; out[j] = o; }
  return out;
}

/**
 * 回傳 { fps, n, t0, world: [[x,y,z]×33]×n, img: [[x,y,z,v]×33]×n, tv, gap, filled, detected, total, srcFps }
 * world 做 smooth 格（預設 3 格，60 fps 下約 0.05 秒）移動平均；沒偵測到人的格用前後格線性內插補齊。srcFps：原始影格的平均取樣率。
 */
export function buildSeries(raw, { fps = FPS_TT, smooth = 3 } = {}) {
  const src = raw.frames.filter(f => f.world && f.lm);
  const total = raw.frames.length;
  const srcFps = total > 1 ? (total - 1) / Math.max(1e-6, raw.frames[total - 1].t - raw.frames[0].t) : 0;
  if (src.length < 8) return { fps, n: 0, world: [], img: [], tv: new Float64Array(0), gap: new Uint8Array(0), filled: 0, detected: src.length, total, srcFps };
  const t0 = src[0].t, t1 = src[src.length - 1].t;
  const n = Math.max(1, Math.floor((t1 - t0) * fps + 1e-6) + 1);
  const world = new Array(n), img = new Array(n), tv = new Float64Array(n), gap = new Uint8Array(n);
  const srcDt = total > 1 ? (raw.frames[total - 1].t - raw.frames[0].t) / (total - 1) : 1 / fps;
  let k = 0, filled = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / fps;
    while (k < src.length - 2 && src[k + 1].t <= t) k++;
    const a = src[k], b = src[Math.min(k + 1, src.length - 1)];
    const span = b.t - a.t;
    const u = span > 1e-9 ? Math.max(0, Math.min(1, (t - a.t) / span)) : 0;
    if (span > srcDt * 1.6) { filled++; gap[i] = 1; }
    const w = lerpPose(a.world, b.world, u, 3);
    for (let j = 0; j < 33; j++) { w[j][1] = -w[j][1]; w[j][2] = -w[j][2]; }
    world[i] = w;
    img[i] = lerpPose(a.lm, b.lm, u, 4);
    tv[i] = (a.tv ?? a.t) + ((b.tv ?? b.t) - (a.tv ?? a.t)) * u;
  }
  const half = Math.floor(smooth / 2);
  const sm = new Array(n);
  for (let i = 0; i < n; i++) {
    const out = new Array(33);
    const lo = Math.max(0, i - half), hi = Math.min(n - 1, i + half), cnt = hi - lo + 1;
    for (let j = 0; j < 33; j++) { let x = 0, y = 0, z = 0; for (let q = lo; q <= hi; q++) { const p = world[q][j]; x += p[0]; y += p[1]; z += p[2]; } out[j] = [x / cnt, y / cnt, z / cnt]; }
    sm[i] = out;
  }
  return { fps, n, t0, world: sm, img, tv, gap, filled, detected: src.length, total, srcFps };
}
