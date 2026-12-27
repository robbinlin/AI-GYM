// 「細看」的幾何（docs/badminton/SCIENCE_SPEC.md A.6、B.3）：近端球員每一格的姿勢 → 地面位置、各關節點的鉛直高度；以及 match.track.hi。純函式。
// 座標：球場座標（近端 y < 0）。相機：calibrateBadminton 的結果（有 P）。
//
//   heightOnVertical(cam, x, y, v) → z：影像點的縱座標 v，落在地面點 (x, y) 正上方那條鉛直線上的高度（公尺）。
//     鉛直線的投影是影像上的一條線，P·(x, y, z, 1) = A + z·B，v = (A₁ + z·B₁)／(A₂ + z·B₂) → z = (A₁ − v·A₂)／(v·B₂ − B₁)。
//   poseSeries(frames, cam) → [{ t, ok, L:{x,y}, R:{x,y}, mid:{x,y}, lm }]：每一格兩腳踝反投影到腳踝高度的平面（站在地上時的地面位置）。
//   seriesNoise(series) → { sigmaP（地面位置雜訊 m）, sigmaPx（關節點抖動 px）}：二次差分的 MAD（站著與慢慢移動時的抖動）。
//   buildTrackHi(perPlayer, { hz, maxHz }) → match.track.hi：{ hz, players:{ 代碼: [[t, x, y, conf]…] } }（比賽座標、公分取整）。
import { imageToGroundXY, toMatchFrame } from './court.js';

export const ANKLE_Z = 0.08;
export const MIN_VIS = 0.3;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
export const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
export const quantile = (a, q) => { const b = a.filter(fin).slice().sort((p, r) => p - r); if (!b.length) return null; const x = (b.length - 1) * q, i = Math.floor(x), f = x - i; return i + 1 < b.length ? b[i] + (b[i + 1] - b[i]) * f : b[i]; };
export const mad = (a) => { const m = median(a); return m == null ? null : 1.4826 * median(a.map(v => Math.abs(v - m))); };

/** 地面點 (x, y) 正上方、影像縱座標 v 的那一點的高度（公尺）。算不出來回傳 NaN。 */
export function heightOnVertical(cam, x, y, v) {
  const P = cam.P;
  const A1 = P[1][0] * x + P[1][1] * y + P[1][3], A2 = P[2][0] * x + P[2][1] * y + P[2][3];
  const B1 = P[1][2], B2 = P[2][2];
  const den = v * B2 - B1;
  return Math.abs(den) < 1e-12 ? NaN : (A1 - v * A2) / den;
}
/** 鉛直線上 1 px 對應的高度（公尺／px），在高度 z 附近。 */
export function metersPerPxVertical(cam, x, y, z) {
  const P = cam.P;
  const w = P[2][0] * x + P[2][1] * y + P[2][2] * z + P[2][3];
  const v = (P[1][0] * x + P[1][1] * y + P[1][2] * z + P[1][3]) / w;
  return Math.abs(heightOnVertical(cam, x, y, v + 0.5) - heightOnVertical(cam, x, y, v - 0.5));
}

const vis = (p) => p && p[2] >= MIN_VIS && fin(p[0]) && fin(p[1]);

/**
 * 每一格的腳點：兩腳踝（27 左、28 右）各自反投影到腳踝高度（ANKLE_Z）的水平面。站在地上時就是腳的地面位置；離地時會偏遠（之後由跳躍偵測修正）。
 * frames：[{ t, lm }]（lm 為 null＝這一格沒有姿勢）。
 */
export function poseSeries(frames, cam) {
  return frames.map(f => {
    const lm = f.lm;
    const o = { t: f.t, ok: false, lm: lm || null, L: null, R: null, mid: null };
    if (!lm || !vis(lm[27]) || !vis(lm[28]) || !vis(lm[23]) || !vis(lm[24])) return o;
    const L = imageToGroundXY(cam, lm[27][0], lm[27][1], ANKLE_Z), R = imageToGroundXY(cam, lm[28][0], lm[28][1], ANKLE_Z);
    if (!L || !R) return o;
    o.L = L; o.R = R; o.mid = { x: (L.x + R.x) / 2, y: (L.y + R.y) / 2 }; o.ok = true;
    return o;
  });
}

/** 二次差分（間隔 k 格）的穩健標準差 ÷ √6：相鄰幾格的抖動，慢慢移動影響不大。 */
function d2Sigma(vals, k = 1) {
  const d = [];
  for (let i = k; i + k < vals.length; i++) if (fin(vals[i - k]) && fin(vals[i]) && fin(vals[i + k])) d.push(vals[i + k] - 2 * vals[i] + vals[i - k]);
  return d.length >= 8 ? mad(d) / Math.sqrt(6) : null;
}
/** 位置與關節點的雜訊：sigmaP（兩腳中點的地面位置，m）、sigmaPx（髖、腳踝在影像上的抖動，px）。 */
export function seriesNoise(series) {
  const xs = series.map(s => (s.ok ? s.mid.x : null)), ys = series.map(s => (s.ok ? s.mid.y : null));
  const sx = d2Sigma(xs), sy = d2Sigma(ys);
  const px = [23, 24, 27, 28].map(j => d2Sigma(series.map(s => (s.lm && vis(s.lm[j]) ? s.lm[j][1] : null)))).filter(fin);
  return { sigmaP: fin(sx) && fin(sy) ? Math.hypot(sx, sy) / Math.SQRT2 : null, sigmaPx: px.length ? median(px) : null };
}

/**
 * match.track.hi：每位近端球員在回合中的腳點（比賽座標，取到 0.01 m）與信心（姿勢的可見度）。
 * perPlayer：{ 代碼: [{ t, x, y（球場座標）, conf, nearTeam }] }；hz：細看的幀率；maxHz：存不下時降成這個（例如 6.25），每 k 筆取一筆。
 */
export function buildTrackHi(perPlayer, { hz, maxHz = null } = {}) {
  const k = maxHz && hz > maxHz ? Math.max(1, Math.round(hz / maxHz)) : 1;
  const players = {};
  for (const [code, arr] of Object.entries(perPlayer)) {
    const s = arr.filter(q => fin(q.t) && fin(q.x) && fin(q.y)).sort((a, b) => a.t - b.t);
    const out = [];
    let last = -Infinity;
    s.forEach((q, i) => {
      if (i % k) return;
      if (!(q.t > last)) return;
      const p = toMatchFrame({ x: q.x, y: q.y }, q.nearTeam || 'Us');
      out.push([Math.round(q.t * 1000) / 1000, Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, Math.round((fin(q.conf) ? q.conf : 1) * 100) / 100]);
      last = q.t;
    });
    if (out.length) players[code] = out;
  }
  return { hz: +(hz / k).toFixed(3), players };
}
