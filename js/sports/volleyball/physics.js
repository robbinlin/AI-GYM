// 球的飛行物理：a = g − k·|v|·v（重力＋二次阻力），RK4 數值積分。ball.js（擬合）與 sim.js（模擬）共用。
import { G, DRAG_K } from './court.js';

export const H_STEP = 1 / 60;    // 積分步長上限（秒）；RK4 在 1/60 秒步長下 1.5 秒飛行的位置誤差約 1e-8 m

function accel(v, k) {
  const s = Math.hypot(v[0], v[1], v[2]);
  return [-k * s * v[0], -k * s * v[1], -G - k * s * v[2]];
}

/** 從狀態 (p, v) 積分 dt 秒（dt 可為負，往回積分）。回傳 [p, v]。 */
export function propagate(p, v, dt, k = DRAG_K, hMax = H_STEP) {
  if (dt === 0) return [p.slice(), v.slice()];
  const n = Math.max(1, Math.ceil(Math.abs(dt) / hMax)), h = dt / n;
  let x0 = p[0], x1 = p[1], x2 = p[2], v0 = v[0], v1 = v[1], v2 = v[2];
  for (let i = 0; i < n; i++) {
    // RK4（展開寫，避免配置陣列）
    let s = Math.hypot(v0, v1, v2);
    const a10 = -k * s * v0, a11 = -k * s * v1, a12 = -G - k * s * v2;
    const w0 = v0 + 0.5 * h * a10, w1 = v1 + 0.5 * h * a11, w2 = v2 + 0.5 * h * a12;
    s = Math.hypot(w0, w1, w2);
    const a20 = -k * s * w0, a21 = -k * s * w1, a22 = -G - k * s * w2;
    const y0 = v0 + 0.5 * h * a20, y1 = v1 + 0.5 * h * a21, y2 = v2 + 0.5 * h * a22;
    s = Math.hypot(y0, y1, y2);
    const a30 = -k * s * y0, a31 = -k * s * y1, a32 = -G - k * s * y2;
    const z0 = v0 + h * a30, z1 = v1 + h * a31, z2 = v2 + h * a32;
    s = Math.hypot(z0, z1, z2);
    const a40 = -k * s * z0, a41 = -k * s * z1, a42 = -G - k * s * z2;
    x0 += h / 6 * (v0 + 2 * w0 + 2 * y0 + z0);
    x1 += h / 6 * (v1 + 2 * w1 + 2 * y1 + z1);
    x2 += h / 6 * (v2 + 2 * w2 + 2 * y2 + z2);
    v0 += h / 6 * (a10 + 2 * a20 + 2 * a30 + a40);
    v1 += h / 6 * (a11 + 2 * a21 + 2 * a31 + a41);
    v2 += h / 6 * (a12 + 2 * a22 + 2 * a32 + a42);
  }
  return [[x0, x1, x2], [v0, v1, v2]];
}

/**
 * 從 tref 時的狀態 (p, v) 算出各時刻的位置與速度。times 不必排序。
 * 往前、往後各自連續積分（不重算），所以 n 個時刻的成本約等於整段長度的一次積分。
 */
export function trajectory(p, v, tref, times, k = DRAG_K) {
  const idx = times.map((t, i) => i);
  const fw = idx.filter(i => times[i] >= tref).sort((a, b) => times[a] - times[b]);
  const bw = idx.filter(i => times[i] < tref).sort((a, b) => times[b] - times[a]);
  const P = new Array(times.length), V = new Array(times.length);
  for (const list of [fw, bw]) {
    let cp = p, cv = v, ct = tref;
    for (const i of list) {
      [cp, cv] = propagate(cp, cv, times[i] - ct, k);
      ct = times[i];
      P[i] = cp; V[i] = cv;
    }
  }
  return { P, V };
}

/**
 * 打靶法：求初速 v 使球從 p0 出發、T 秒後到達 p1（含阻力）。牛頓法＋數值 Jacobian。
 */
export function shoot(p0, p1, T, k = DRAG_K) {
  let v = [(p1[0] - p0[0]) / T, (p1[1] - p0[1]) / T, (p1[2] - p0[2] + 0.5 * G * T * T) / T];
  for (let it = 0; it < 12; it++) {
    const [x] = propagate(p0, v, T, k);
    const F = [x[0] - p1[0], x[1] - p1[1], x[2] - p1[2]];
    if (Math.hypot(...F) < 1e-6) break;
    const J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let j = 0; j < 3; j++) {
      const w = v.slice(); w[j] += 1e-5;
      const [y] = propagate(p0, w, T, k);
      for (let i = 0; i < 3; i++) J[i][j] = (y[i] - x[i]) / 1e-5;
    }
    const d = solve3(J, F);
    if (!d) break;
    v = [v[0] - d[0], v[1] - d[1], v[2] - d[2]];
  }
  return v;
}

function solve3(A, b) {
  const det = A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  if (Math.abs(det) < 1e-15) return null;
  const inv = [
    [A[1][1] * A[2][2] - A[1][2] * A[2][1], A[0][2] * A[2][1] - A[0][1] * A[2][2], A[0][1] * A[1][2] - A[0][2] * A[1][1]],
    [A[1][2] * A[2][0] - A[1][0] * A[2][2], A[0][0] * A[2][2] - A[0][2] * A[2][0], A[0][2] * A[1][0] - A[0][0] * A[1][2]],
    [A[1][0] * A[2][1] - A[1][1] * A[2][0], A[0][1] * A[2][0] - A[0][0] * A[2][1], A[0][0] * A[1][1] - A[0][1] * A[1][0]],
  ];
  return inv.map(r => (r[0] * b[0] + r[1] * b[1] + r[2] * b[2]) / det);
}

/** 從狀態往前積分直到 z ≤ zStop（或超過 tMax 秒）。回傳 { t（相對）, p, v } 或 null。 */
export function untilHeight(p, v, zStop, tMax = 3, k = DRAG_K, h = 1 / 600) {
  let cp = p, cv = v, t = 0;
  if (cp[2] <= zStop) return { t: 0, p: cp, v: cv };
  while (t < tMax) {
    const [np, nv] = propagate(cp, cv, h, k, h);
    if (np[2] <= zStop) {
      // 線性內插到 z = zStop
      const a = (cp[2] - zStop) / (cp[2] - np[2]);
      return { t: t + a * h, p: [cp[0] + a * (np[0] - cp[0]), cp[1] + a * (np[1] - cp[1]), zStop], v: [cv[0] + a * (nv[0] - cv[0]), cv[1] + a * (nv[1] - cv[1]), cv[2] + a * (nv[2] - cv[2])] };
    }
    cp = np; cv = nv; t += h;
  }
  return null;
}

export { accel };
