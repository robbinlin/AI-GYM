// 揮擊／投擲核心（棒壘球、籃球投籃、高爾夫共用）：向量、角度、關節編號。
// 照 js/sports/tennis/vec.js 與 series.js 的介面另寫一份（規格 4.1：運動之間不互相 import）。純函式，不碰 DOM。
// 3D 座標慣例：x 向右、y 向上、z 朝鏡頭（series.js 已把 MediaPipe 的世界座標轉好）。
// 畫面座標慣例：x 向右、y 向下（像素）。
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const norm = (a) => { const l = len(a); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
export const horiz = (a) => [a[0], 0, a[2]];
export const UP = [0, 1, 0];
export const DEG = 180 / Math.PI;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 夾角（度）。 */
export function angleBetween(a, b) {
  const la = len(a), lb = len(b);
  if (la < 1e-9 || lb < 1e-9) return NaN;
  return Math.acos(clamp(dot(a, b) / (la * lb), -1, 1)) * DEG;
}
/** 以 b 為頂點、a-b-c 的夾角（度，3D）。 */
export const jointAngle = (a, b, c) => angleBetween(sub(a, b), sub(c, b));
/** 把角度收進 (-180, 180]。 */
export function wrapDeg(d) { d = ((d + 180) % 360 + 360) % 360 - 180; return d === -180 ? 180 : d; }
/** 繞通過 pivot 的鉛直軸旋轉（度，從上往下看逆時針為正）。 */
export function rotY(p, pivot, deg) {
  const r = deg / DEG, c = Math.cos(r), s = Math.sin(r);
  const x = p[0] - pivot[0], z = p[2] - pivot[2];
  return [pivot[0] + x * c + z * s, p[1], pivot[2] - x * s + z * c];
}
/** 繞通過 pivot 的任意單位軸旋轉（度，右手定則）。 */
export function rotAxis(p, pivot, axis, deg) {
  const r = deg / DEG, c = Math.cos(r), s = Math.sin(r);
  const v = sub(p, pivot), k = axis;
  const kv = cross(k, v), kd = dot(k, v);
  return [
    pivot[0] + v[0] * c + kv[0] * s + k[0] * kd * (1 - c),
    pivot[1] + v[1] * c + kv[1] * s + k[1] * kd * (1 - c),
    pivot[2] + v[2] * c + kv[2] * s + k[2] * kd * (1 - c),
  ];
}
/** 水平向量的方位角（度）：從上往下看，+x 為 0，逆時針為正。 */
export const heading = (v) => Math.atan2(-v[2], v[0]) * DEG;
export const smoothstep = (a, b, x) => { if (a === b) return x >= b ? 1 : 0; const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---- 畫面（2D）----
export const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const mid2 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
export const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---- 關節編號（MediaPipe Pose 的 33 點）----
export const J = { nose: 0, lEye: 2, rEye: 5, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lPinky: 17, rPinky: 18, lIndex: 19, rIndex: 20, lThumb: 21, rThumb: 22, lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnk: 27, rAnk: 28, lHeel: 29, rHeel: 30, lToe: 31, rToe: 32 };
const SIDE_R = { sh: J.rSh, el: J.rEl, wr: J.rWr, index: J.rIndex, pinky: J.rPinky, thumb: J.rThumb, hip: J.rHip, knee: J.rKnee, ank: J.rAnk, heel: J.rHeel, toe: J.rToe, ear: J.rEar };
const SIDE_L = { sh: J.lSh, el: J.lEl, wr: J.lWr, index: J.lIndex, pinky: J.lPinky, thumb: J.lThumb, hip: J.lHip, knee: J.lKnee, ank: J.lAnk, heel: J.lHeel, toe: J.lToe, ear: J.lEar };
/** 依慣用手取出「慣用手側（hit）／另一側（off）」的關節編號。 */
export function sides(hand) { return hand === 'L' ? { hit: SIDE_L, off: SIDE_R } : { hit: SIDE_R, off: SIDE_L }; }
/** 左右對調的關節對（鏡射用）。 */
export const SWAP = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];
