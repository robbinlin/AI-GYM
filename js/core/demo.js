// 示範資料：用簡單的人體連桿模型「模擬」一組 5 下的背蹲舉，不是真人影片。
// 用途是讓人不必上傳影片就能看到完整的結果畫面。資料會走和真實影片完全相同的計算流程。

const L = { shank: 0.43, thigh: 0.44, trunk: 0.52, neck: 0.20, upper: 0.30, fore: 0.26, footBack: 0.06, footFwd: 0.19, ankleH: 0.08 };
const rad = d => d * Math.PI / 180;
const mj = p => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * p * (10 - 15 * p + 6 * p * p));

// 每一下：下降秒數、停頓、起身秒數、深度（1 = 髖略低於膝）、fault（髖先起與槓鈴前飄的程度 0–1）
const SET = [
  { down: 1.5, pause: 0.12, up: 0.86, depth: 1.00, fault: 0.0 },
  { down: 1.5, pause: 0.12, up: 0.90, depth: 1.00, fault: 0.05 },
  { down: 1.6, pause: 0.15, up: 0.97, depth: 0.98, fault: 0.15 },
  { down: 1.6, pause: 0.20, up: 1.10, depth: 0.95, fault: 0.75 },
  { down: 1.7, pause: 0.25, up: 1.30, depth: 0.90, fault: 1.0 },
];

function stateAt(t) {
  // 回傳 { d: 腿的彎曲程度 0–1, lean: 額外前傾, fwd: 槓鈴往前的偏移（m） }
  let t0 = 1.0;
  for (const r of SET) {
    const tDown = t0, tBot = tDown + r.down, tUp = tBot + r.pause, tEnd = tUp + r.up;
    if (t < tDown) return { d: 0, legs: 0, fwd: 0 };
    if (t < tBot) { const p = mj((t - tDown) / r.down); return { d: p * r.depth, legs: p * r.depth, fwd: 0.012 * Math.sin(Math.PI * p) }; }
    if (t < tUp) return { d: r.depth, legs: r.depth, fwd: 0 };
    if (t < tEnd) {
      const q = (t - tUp) / r.up, p = mj(q);
      const bump = Math.sin(Math.PI * Math.min(1, q / 0.7)) ** 2 * (q < 0.7 ? 1 : 0);
      // 髖先起：腿伸得比整體快，槓鈴同時往前
      return { d: r.depth * (1 - p), legs: Math.max(0, r.depth * (1 - p) - 0.2 * r.fault * bump), fwd: 0.075 * r.fault * bump };
    }
    t0 = tEnd + 1.1;
  }
  return { d: 0, legs: 0, fwd: 0 };
}

export const DEMO_DURATION = (() => { let t = 1.0; for (const r of SET) t += r.down + r.pause + r.up + 1.1; return t + 0.3; })();

function poseAt(t) {
  const st = stateAt(t);
  const shin = rad(3 + 30 * st.legs), thigh = rad(2 + 98 * st.legs);
  const ankle = [0, L.ankleH];
  const knee = [ankle[0] + L.shank * Math.sin(shin), ankle[1] + L.shank * Math.cos(shin)];
  const hip = [knee[0] - L.thigh * Math.sin(thigh), knee[1] + L.thigh * Math.cos(thigh)];
  // 槓鈴目標：足中上方（加上偏移）；肩膀高度由整體彎曲程度 d 決定，反推軀幹角度
  const barX = 0.06 + st.fwd;
  const shX = barX + 0.02;
  const lean = Math.asin(Math.max(-0.2, Math.min(0.95, (shX - hip[0]) / L.trunk)));
  const sh = [hip[0] + L.trunk * Math.sin(lean), hip[1] + L.trunk * Math.cos(lean)];
  const bar = [sh[0] - 0.02, sh[1] + 0.03];
  const headDir = lean * 0.55;
  const nose = [sh[0] + L.neck * Math.sin(headDir) + 0.09, sh[1] + L.neck * Math.cos(headDir) - 0.02];
  const ear = [nose[0] - 0.10, nose[1] + 0.01];
  const wrist = [bar[0] - 0.01, bar[1] - 0.02];
  const elbow = [wrist[0] - 0.10, wrist[1] - 0.24];
  const heel = [-L.footBack, 0.02], toe = [L.footFwd, 0.01];
  return { ankle, knee, hip, sh, bar, nose, ear, wrist, elbow, heel, toe };
}

/**
 * 產生示範用的原始資料（格式同真實分析）。
 * opts: { fps = 30, width = 540, height = 720, loadKg = 100 }
 */
export function makeDemoRaw(opts = {}) {
  const fps = opts.fps ?? 30, W = opts.width ?? 540, H = opts.height ?? 720;
  const pxPerM = 330, floorY = H - 70, originX = W * 0.46;
  const px = (p, dx = 0, dy = 0) => [originX + p[0] * pxPerM + dx, floorY - p[1] * pxPerM + dy];
  const frames = [], samples = [];
  const n = Math.round(DEMO_DURATION * fps);
  // 小幅、可重現的抖動，模擬偵測雜訊
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    const p = poseAt(t);
    const lm = new Array(33).fill(null).map(() => [0, 0, 0, 0]);
    const world = new Array(33).fill(null).map(() => [0, 0, 0]);
    const hipMid = p.hip;
    const set = (idx, pt, z, near) => {
      const j = [rnd() * 1.2, rnd() * 1.2];
      const q = px(pt, near ? j[0] : j[0] + 5, near ? j[1] : j[1] - 4);
      lm[idx] = [q[0], q[1], near ? -0.1 : 0.1, near ? 0.96 : 0.55];
      // 世界座標：x 向前、y 向下、z 為左右（公尺，原點在髖中心）
      world[idx] = [pt[0] - hipMid[0], -(pt[1] - hipMid[1]), z];
    };
    // 人面向畫面右方，右側靠近鏡頭
    const pairs = [[12, 11, p.sh, 0.19], [14, 13, p.elbow, 0.30], [16, 15, p.wrist, 0.36], [24, 23, p.hip, 0.13], [26, 25, p.knee, 0.17], [28, 27, p.ankle, 0.16], [30, 29, p.heel, 0.15], [32, 31, p.toe, 0.19], [8, 7, p.ear, 0.08]];
    for (const [r, l, pt, z] of pairs) { set(r, pt, -z, true); set(l, pt, z, false); }
    set(0, p.nose, 0, true);
    for (const k of [1, 2, 3, 4, 5, 6, 9, 10]) { lm[k] = [lm[0][0] - 4, lm[0][1] - 4, 0, 0.9]; world[k] = [world[0][0] - 0.02, world[0][1] - 0.02, 0]; }
    for (const k of [17, 18, 19, 20, 21, 22]) { const w = k % 2 ? 15 : 16; lm[k] = lm[w].slice(); world[k] = world[w].slice(); }
    frames.push({ t, lm, world });
    const b = px(p.bar, rnd() * 0.5, rnd() * 0.5);
    samples.push({ t, x: b[0], y: b[1], conf: 0.97, found: true, mode: 'rim' });
  }
  return {
    source: 'demo', width: W, height: H, fps, frames,
    bar: { r: 0.225 * pxPerM, samples },
    settings: { exercise: 'squat', plateM: 0.45, loadKg: opts.loadKg ?? 100, heightM: 1.75 },
    demo: { pxPerM, floorY, originX },
  };
}

/** 示範用的歷史紀錄（同樣是模擬的），讓負荷–速度曲線有東西可畫。 */
export const DEMO_HISTORY = [
  { exercise: 'squat', loadKg: 60, bestMv: 1.10, reps: 5, demo: true },
  { exercise: 'squat', loadKg: 80, bestMv: 0.95, reps: 5, demo: true },
  { exercise: 'squat', loadKg: 110, bestMv: 0.70, reps: 3, demo: true },
];
