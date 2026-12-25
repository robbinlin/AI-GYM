// 小型 3D 向量工具（陣列 [x,y,z]）。座標慣例：x 向右、y 向上、z 朝鏡頭。
// 以網球的 js/sports/tennis/vec.js 為範本複製（平台不允許跨運動 import；已寫進 docs/table-tennis/PLATFORM_REQUESTS.md，請平台搬到 js/sports/shared/ 後改成重新匯出）。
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

/** 夾角（度）。 */
export function angleBetween(a, b) {
  const la = len(a), lb = len(b);
  if (la < 1e-9 || lb < 1e-9) return NaN;
  return Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (la * lb)))) * DEG;
}
/** 以 b 為頂點、a-b-c 的夾角（度）。 */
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
export const smoothstep = (a, b, x) => { if (a === b) return x >= b ? 1 : 0; const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** 從 a 升到 peak、再降到 b 的平滑權重。 */
export const bump = (x, a, peak, b) => (x <= peak ? smoothstep(a, peak, x) : 1 - smoothstep(peak, b, x));
