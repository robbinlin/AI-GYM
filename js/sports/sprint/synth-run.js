// 短跑 v2 的合成資料包裝（P3，只給單元測試用）：在 synth.js 的跑者外面加質心真值、非理想形狀與「已知比例尺」。純函式。規格：docs/sprint/SPEC_V2.md 11.1。
// 做法：跑沒有雜訊的 synthSprint，把每個關節點用已知的鏡頭反投影回世界座標，改動之後再投影、加雜訊。這樣不必改 synth.js（P1 的檔）。
//
//   synthRun(o) → synthSprint 的回傳值，frames 換成改過的，truth 多了 comX(t)（質心真值，沿線公尺）、comV(t)（以一步為窗的平均速度）、cross(m)（質心通過 m 公尺的時刻）
//     o：synthSprint 的選項，加上
//       truthSet：'same'（和 com.js 同一組：男女平均）| 'F' | 'M'（預設）；truthJitter：每個節段的質量與質心位置另外乘 1 ± 這個比例（預設 0.1）
//       osc：一步之內質心速度起伏的振幅（m/s）；kpCorr：雜訊的時間常數（秒；0＝每格獨立）；occlude：兩腿交叉時遠側腿可見度下降、雜訊 ×3；
//       jitterT：時間戳抖動（格的比例）；dropT：掉格的比例；blurLag：腳點（踝、跟、尖）落後的時間（秒；規格 11.1 的 k × 快門時間）；zDrift：每往前 1 公尺往鏡頭偏幾公尺；armGone：遠側手臂看不到的比例
//   flyRun(o)：飛行區（預設 10 m 區、9 m/s、長邊 1920、鏡頭 12 m）；startRun30(o)：30 m 加速（遠機位）
//   knownCalib(d)：真正的鏡頭反投影（沒有誤差的比例尺）；markerCalib(d, o)：用（點歪的）標記解出來的比例尺，帶 plane、marker 兩項誤差
import { synthSprint } from './synth.js';
import { buildGround } from './ground.js';
import { rng } from '../shared/rng.js';

const D2R = Math.PI / 180;
// 每個關節點離跑者中線多遠（往鏡頭為正；和 synth.js 相同）
const Z = (() => { const z = new Array(33).fill(0); for (const [a, b] of [[11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24]]) { z[a] = 0.06; z[b] = -0.06; } for (const [a, b] of [[25, 26], [27, 28], [29, 30], [31, 32]]) { z[a] = 0.03; z[b] = -0.03; } z[7] = 0.07; z[8] = -0.07; return z; })();

// 質心真值用的節段表：從 de Leva 1996 表 4（第 1228 頁）另外打一份，不從 com.js 匯入，抄錯時兩邊不會一起錯。
// 小腿用表的第一部分（KJC → LMAL），手是獨立的一節（沿前臂方向伸直）。[起點, 終點, 質量 F, 質量 M, 質心 % F, 質心 % M]
const TRUTH = [
  ['head', 'head', 6.68, 6.94, 0, 0], ['sh', 'hip', 42.57, 43.46, 37.82, 43.10],
  ...[0, 1].flatMap(s => [
    [11 + s, 13 + s, 2.55, 2.71, 57.54, 57.72], [13 + s, 15 + s, 1.38, 1.62, 45.59, 45.74],
    [13 + s, 15 + s, 0.56, 0.61, 100 + 74.74 * 78.0 / 264.3, 100 + 79.00 * 86.2 / 268.9],
    [23 + s, 25 + s, 14.78, 14.16, 36.12, 40.95], [25 + s, 27 + s, 4.81, 4.33, 44.16, 44.59], [29 + s, 31 + s, 1.29, 1.37, 40.14, 44.15],
  ]),
];

export function synthRun(o = {}) {
  const dir = o.dir ?? 1;
  const base = { width: 1280, height: 720, camDist: 8, camX: 2.2 * dir, camY: 1.0, yawDeg: 0, runnerZ: 0, fps: 240, ...o };
  // 這幾個形狀由這裡自己做；synth.js 有同名（意思或單位不同）的參數，不關掉會做兩次，反投影也會用到錯的時刻
  const d = synthSprint({ ...base, noiseFrac: 0, swapFrac: 0, dropFrac: 0, kpCorr: 0, occlude: 0, jitterT: 0, blurLag: 0, zDrift: 0 });
  const { width: W, height: Hh } = d, f = (W / 2) / Math.tan(32.5 * D2R), psi = base.yawDeg * D2R;
  const zAt = (i) => Z[i] + base.runnerZ;
  const unproject = (px, py, z) => {
    const u = (px - W / 2) / f, dz = z - base.camDist, cs = Math.cos(psi), sn = Math.sin(psi);
    const dx = dz * (-u * cs - sn) / (cs - u * sn), depth = dx * sn - dz * cs;
    return [base.camX + dx, base.camY - (py - Hh / 2) * depth / f];
  };
  const world = d.frames.map(fr => fr.lm.map((p, i) => unproject(p[0], p[1], zAt(i))));
  const T = d.frames.map(fr => fr.t), N = T.length;
  // 一步之內的速度起伏：觸地前半減速、後半加速，位移在每次著地回到 0；腳不動、膝動一半
  const cs = d.truth.contacts, stepSec = (cs[cs.length - 1].tTouch - cs[0].tTouch) / (cs.length - 1);
  const osc = (t) => {
    if (!o.osc || t < cs[0].tTouch) return 0;
    let k = 0; while (k + 1 < cs.length && cs[k + 1].tTouch <= t) k++;
    const len = k + 1 < cs.length ? cs[k + 1].tTouch - cs[k].tTouch : stepSec;
    return -dir * o.osc * len / (2 * Math.PI) * Math.sin(2 * Math.PI * (t - cs[k].tTouch) / len);
  };
  world.forEach((w, k) => { const s = osc(T[k]); w.forEach((p, i) => { p[0] += s * (i >= 27 ? 0 : i >= 25 ? 0.5 : 1); }); });
  // 質心真值
  const R = rng((o.seed ?? 3) * 7919 + 13), g = o.truthSet ?? 'M', j = o.truthJitter ?? 0.1;
  const wob = {}, wobble = (id) => (wob[id] ??= 1 + j * (2 * R() - 1));
  const parts = TRUTH.map(([a, b, mF, mM, cF, cM], i) => {
    const side = i >= 2 ? (i - 2) % 6 : `x${i}`;                                    // 左右兩側用同一組擾動
    const pick = (x, y) => (g === 'same' ? (x + y) / 2 : g === 'F' ? x : y);
    return { a, b, mass: pick(mF, mM) * wobble(`m${side}`), cm: pick(cF, cM) / 100 * wobble(`c${side}`) };
  });
  const total = parts.reduce((s, p) => s + p.mass, 0);
  const pt = (w, id) => { const [a, b] = { head: [7, 8], sh: [11, 12], hip: [23, 24] }[id] ?? [id, id]; return (w[a][0] + w[b][0]) / 2; };
  const cx = world.map(w => dir * parts.reduce((s, p) => { const a = pt(w, p.a); return s + p.mass * (a + (pt(w, p.b) - a) * p.cm); }, 0) / total);
  const comX = (t) => { const u = Math.max(0, Math.min(N - 1, (t - T[0]) * base.fps)), i = Math.min(N - 2, Math.floor(u)); return cx[i] + (cx[i + 1] - cx[i]) * (u - i); };
  const comV = (t, w = stepSec) => (comX(t + w / 2) - comX(t - w / 2)) / w;
  const cross = (m) => { for (let i = 1; i < N; i++) if (cx[i - 1] < m && cx[i] >= m) return T[i - 1] + (T[i] - T[i - 1]) * (m - cx[i - 1]) / (cx[i] - cx[i - 1]); return null; };
  // 雜訊與遮擋
  const G = rng((o.seed ?? 3) * 104729 + 7), gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += G(); return (u - 3) * Math.SQRT2; };
  const sd = (o.noiseFrac ?? 0.004) * d.truth.H, rho = o.kpCorr ? Math.exp(-1 / base.fps / o.kpCorr) : 0;
  const state = Array.from({ length: 33 }, () => [0, 0].map(() => gauss() * sd));
  let frames = d.frames.map((fr, k) => {
    const lag = o.blurLag ? Math.min(k, 1) : 0;
    const cross2 = o.occlude && Math.abs(world[k][25][0] - world[k][26][0]) < 0.12;
    const lm = world[k].map((p, i) => {
      const st = state[i].map((_, c) => (state[i][c] = rho * state[i][c] + Math.sqrt(1 - rho * rho) * gauss() * sd));
      const q = lag && i >= 27 ? [0, 1].map(c => p[c] - (p[c] - world[k - 1][i][c]) * base.fps * o.blurLag) : p;
      const z = zAt(i) + (o.zDrift ?? 0) * p[0] * dir;
      const px = d.project(q[0], q[1], z), hidden = cross2 && [26, 28, 30, 32].includes(i), m = hidden ? 3 : 1;
      const gone = o.armGone && [14, 16].includes(i) && k % 40 < 40 * o.armGone;
      return [px[0] + st[0] * m, px[1] + st[1] * m, -z, hidden || gone ? 0.3 : fr.lm[i][3]];
    });
    return { ...fr, lm };
  });
  if (o.jitterT) frames = frames.map((fr, k) => {
    // 影格真正拍到的時刻和標的時間差一點：內容照舊，時間戳移動
    const t = fr.t + (k ? (2 * G() - 1) * o.jitterT / base.fps : 0); return { ...fr, t, tv: t };
  });
  if (o.dropT) frames = frames.filter((_, k) => k === 0 || G() >= o.dropT);
  return { ...d, frames, opts: base, unproject, truth: { ...d.truth, stepSec, comX, comV, cross } };
}

export function flyRun(o = {}) {
  const len = o.zoneM ?? 10, v = o.vFly ?? 9;
  const steps = Math.ceil((len + 4) / (v * 0.22));
  return synthRun({ mode: 'fly', width: 1920, height: 1080, camDist: 12, camX: (len / 2) * (o.dir ?? 1), markers: [0, len], xFly0: -2 * (o.dir ?? 1), vFly: v, steps, contact0: 0.10, contact1: 0.10, flight0: 0.12, flight1: 0.12, ...o });
}
export const startRun30 = (o = {}) => synthRun({ mode: 'start', width: 3840, height: 2160, camDist: 27, camX: 15 * (o.dir ?? 1), markers: [0, 5, 10, 20, 30], steps: 20, contact0: 0.18, contact1: 0.10, flight0: 0.05, flight1: 0.12, ...o });

/** 沒有誤差的比例尺：真正的鏡頭反投影到跑者的平面。parts.plane、scaleRel 照給的數字回報（預設 1 %）。 */
export function knownCalib(d, o = {}) {
  const dir = d.dir, rel = o.rel ?? 0.01, z = d.opts.runnerZ;
  const toM = (x, y) => dir * d.unproject(x, y ?? 0, z)[0], ms = d.markers.map(m => m.m);
  return { kind: 'markers', ok: true, toM, toMeters: (x) => toM(x, 0), groundY: (x) => d.project(d.unproject(x, 0, 0)[0], 0, 0)[1], span: [Math.min(...ms), Math.max(...ms)], scaleRel: () => rel, parts: { marker: 0, plane: o.plane ?? rel, persp: 0, height: null }, yawDeg: 0, D: null, warnings: [], noLength: null };
}
/** 用標記解的比例尺（v1 的 buildGround）。o：{ clicks（點歪了幾像素的標準差）, sdZ（σ_Δz，公尺）, seed }。回傳 { calib, markers }。 */
export function markerCalib(d, o = {}) {
  const R = rng((o.seed ?? 3) * 31337 + 5), gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += R(); return (u - 3) * Math.SQRT2; };
  const c = o.clicks ?? 2, sdZ = o.sdZ ?? 0.15;
  const markers = d.markers.map(m => ({ ...m, x: m.x + c * gauss(), y: m.y + c * gauss() * 0.5 }));
  const G = buildGround(markers, d.width), ms = markers.map(m => m.m), xs = markers.map(m => m.x);
  const marker = Math.hypot(c * Math.SQRT2 / Math.abs(Math.max(...xs) - Math.min(...xs)), 0.01 / (Math.max(...ms) - Math.min(...ms))), plane = sdZ / d.opts.camDist;
  return { markers, calib: { kind: 'markers', ok: G.ok, toM: (x) => G.toMeters(x), toMeters: G.toMeters, groundY: G.groundY, span: G.span, scaleRel: () => Math.hypot(marker, plane), parts: { marker, plane, persp: 0, height: null }, yawDeg: 0, D: null, warnings: [], noLength: null } };
}
