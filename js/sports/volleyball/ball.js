// 球的 3D 軌跡（單一鏡頭）：候選點 → 影像上的短軌跡 → 彈道擬合（線性初值 → 含阻力的 LM）→ 選點與分段
// → 相鄰飛行段在觸球點位置連續（聯合 LM）→ 短而快的段加端點軟先驗 → 共變異數與信心等級 → 觸球、落地、過網。
// 單一鏡頭看不出深度，但飛行中的球只受重力與阻力，彈道的形狀決定了尺度。
import { BALL_R, DRAG_K, G, HALF_LEN, HALF_WID, NET_HEIGHT, REACH_MAX } from './court.js';
import { project, imageRay } from './calib.js';
import { trajectory, propagate, untilHeight } from './physics.js';
import { solve, inverse, lm } from './linalg.js';
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export const BALL_DEFAULTS = {
  pxSigma: 1.5,          // 候選點位置雜訊（px）
  k: DRAG_K,             // 阻力係數（0 = 不含阻力，給對照用）
  minObs: 6,             // 一段飛行最少觀測數
  maxGap: 4,             // 影像軌跡最多連續漏幾格
  shortObs: 14,          // 觀測數 ≤ 這個的段視為「短段」，加端點先驗
  contactGap: 0.5,       // 兩段之間間隔 ≤ 這個（秒）才可能是同一次觸球的前後
  contSigma: 0.04,       // 觸球點位置連續的軟約束（m）
  priorH: 0.7,           // 端點靠近球員的水平先驗（m，短段）
  priorHLong: 1.5,       // 長段起點的水平先驗（m）：資料通常已經把深度定住，先驗只在深度很不準時起作用
  reachSigma: 0.05,      // 觸球點高度必須在 0–REACH_MAX（越界的懲罰，m）
  bridgeGap: 1.6,        // 球飛出畫面（上緣或兩側）又回來：間隔在這個秒數內就試著當成同一條彈道
  bridgeBack: 3,         // 接回時往回找幾段（中間夾的段在球飛出畫面的時段裡，不是球）
  bodyReject: true,
  endContacts: true,     // 鏈的終點在球員手邊（之後球不見了）記成 kind 'end' 的觸球
  endGap: 0.4,           // ……之後這麼多秒內沒有新的飛行開始（s）
  endMinAir: 0.25,       // ……外推到落地還要這麼久以上（s；不然是落地）
  endFrameMargin: 0.03,  // ……最後看到的位置離畫面邊緣至少這個比例（不然是飛出畫面）
  endClipMargin: 0.4,    // ……離影片結束至少這麼久（s）
  junctionInit: true,    // 聯合精修前，用較長鄰段的接點位置重設短段的初值      // 丟掉黏在人框上一起移動的低信心段
  kRange: [0.6, 1.5],    // 阻力係數的不確定範圍（倍數）：球速的不確定度要包含阻力模型誤差
  manualWeight: 3,       // 使用者點的球位置，雜訊是自動候選點的 1/3
  linkBonus: 10,         // 選段時，和前一段接得起來的加分（以觀測數計）
  useScore: true,        // 選段時用偵測分數加權
  staticPx: 3,           // 靜止假候選點：位置變動 ≤ 這麼多 px
  staticFrames: 8,       // ……而且連續出現這麼多格（0 = 不過濾）
  usePriors: true,
  useChain: true,
};

// ---- 投影與線性初值 ----
function projRows(cam) { return cam.P; }

/**
 * 不含阻力（或以上一輪的阻力位移當已知項）的線性最小平方：
 * X(τ) = p + v·τ + ½g·τ² + D(τ)，每個觀測給 2 條對 (p, v) 線性的方程，以上一輪的深度加權成近似像素誤差。
 * obs：[{ t, u, v, w }]（w = 1/σ）。回傳 { p, v } 或 null。
 */
export function linearBallistic(obs, cam, tref, k = DRAG_K, iters = 4) {
  const P = projRows(cam);
  let sol = null, depth = obs.map(() => 1), D = obs.map(() => [0, 0, 0]);
  for (let it = 0; it < iters; it++) {
    const A = Array.from({ length: 6 }, () => new Array(6).fill(0)), b = new Array(6).fill(0);
    obs.forEach((o, i) => {
      const tau = o.t - tref;
      const c = [D[i][0], D[i][1], D[i][2] - 0.5 * G * tau * tau];
      for (const [row, val] of [[0, o.u], [1, o.v]]) {
        const a = [P[row][0] - val * P[2][0], P[row][1] - val * P[2][1], P[row][2] - val * P[2][2]];
        const a4 = P[row][3] - val * P[2][3];
        const s = (o.w || 1) / depth[i];
        const r = [a[0] * s, a[1] * s, a[2] * s, a[0] * tau * s, a[1] * tau * s, a[2] * tau * s];
        const rhs = -(a4 + a[0] * c[0] + a[1] * c[1] + a[2] * c[2]) * s;
        for (let m = 0; m < 6; m++) { b[m] += r[m] * rhs; for (let n = 0; n < 6; n++) A[m][n] += r[m] * r[n]; }
      }
    });
    const x = solve(A, b);
    if (!x) return sol;
    sol = { p: [x[0], x[1], x[2]], v: [x[3], x[4], x[5]] };
    // 更新深度權重與阻力位移
    const times = obs.map(o => o.t);
    const traj = k > 0 && it >= 1 ? trajectory(sol.p, sol.v, tref, times, k) : null;
    obs.forEach((o, i) => {
      const tau = o.t - tref;
      const X0 = [sol.p[0] + sol.v[0] * tau, sol.p[1] + sol.v[1] * tau, sol.p[2] + sol.v[2] * tau - 0.5 * G * tau * tau];
      const X = traj ? traj.P[i] : X0;
      const w = P[2][0] * X[0] + P[2][1] * X[1] + P[2][2] * X[2] + P[2][3];
      depth[i] = w > 0.3 ? w : 0.3;
      if (traj) D[i] = [X[0] - X0[0], X[1] - X0[1], X[2] - X0[2]];
    });
  }
  return sol;
}

/** 單段彈道的 LM 精修（含阻力的數值積分）。回傳 { p, v, cost, rmsPx, J, JtJ, r }。 */
export function refineBallistic(obs, cam, tref, init, k = DRAG_K, extra = null) {
  const times = obs.map(o => o.t);
  const iw = [0, Math.floor(obs.length / 2), obs.length - 1];
  const fn = (q) => {
    const { P } = trajectory([q[0], q[1], q[2]], [q[3], q[4], q[5]], tref, times, k);
    const r = [];
    obs.forEach((o, i) => {
      const uv = project(cam, P[i]);
      if (!uv) { r.push(1e3, 1e3); return; }
      r.push((uv[0] - o.u) * (o.w || 1), (uv[1] - o.v) * (o.w || 1));
    });
    // 物理範圍是硬約束（以只在越界時才有值的懲罰項實作）：球在比賽區內、在相機前方、不在地面以下
    if (FIT_OPTS.walls) for (const i of iw) r.push(...wallRes(P[i], cam));
    if (FIT_OPTS.radius) r.push(...radiusRes(obs, P, cam));
    if (extra) for (const e of extra([q[0], q[1], q[2]], [q[3], q[4], q[5]])) r.push(e);
    return r;
  };
  const sol = lm(fn, [...init.p, ...init.v], { maxIter: 30, step: [1e-4, 1e-4, 1e-4, 1e-4, 1e-4, 1e-4] });
  const nObsRes = obs.length * 2;
  let ssObs = 0;
  for (let i = 0; i < nObsRes; i++) ssObs += sol.r[i] * sol.r[i];
  // rmsPx：每個觀測的平均像素誤差（還原權重）
  let ssPx = 0;
  obs.forEach((o, i) => { const w = o.w || 1; ssPx += (sol.r[2 * i] ** 2 + sol.r[2 * i + 1] ** 2) / (w * w); });
  return { p: sol.p.slice(0, 3), v: sol.p.slice(3, 6), cost: sol.cost, chi2: ssObs, rmsPx: Math.sqrt(ssPx / obs.length), JtJ: sol.JtJ, r: sol.r, ok: sol.ok };
}

/**
 * 物理範圍（比賽區）：球在 |x| ≤ 13、|y| ≤ 9、−0.15 ≤ z ≤ 14 m，離相機至少 1.5 m。
 * 越界時回傳 4 個懲罰殘差（每 5 cm 越界等於 1 個 σ），否則全是 0。
 */
export const PLAY_AREA = { x: 13, y: 9, zMin: -0.15, zMax: 14, minDepth: 1.5 };
function wallRes(X, cam) {
  const A = PLAY_AREA, w = 0.05;
  const d = cam.P[2][0] * X[0] + cam.P[2][1] * X[1] + cam.P[2][2] * X[2] + cam.P[2][3];
  const over = (v, lim) => (Math.abs(v) > lim ? (Math.abs(v) - lim) / w : 0);
  return [over(X[0], A.x), over(X[1], A.y), X[2] < A.zMin ? (A.zMin - X[2]) / w : X[2] > A.zMax ? (X[2] - A.zMax) / w : 0, d < A.minDepth ? (A.minDepth - d) / w : 0];
}
function inPlayArea(X, cam) { return wallRes(X, cam).every(v => v === 0); }

export const FIT_OPTS = { multiStart: true, walls: true, radius: false };   // radius：實驗性，預設關（量測見報告：模擬回合結束偵測變差）
/**
 * 球的像素半徑當作深度量測：ln r ≈ ln(f·BALL_R/深度) + radiusBias，σ = radiusSigma。
 * 半徑誤差在相鄰格之間高度相關（動態模糊、偵測器偏差），所以把每段的有效觀測數上限設為 radiusMaxN：σ 依 √(n/radiusMaxN) 放大。
 */
export const RADIUS_MODEL = { sigma: 0.3, bias: 0.04, maxN: 4 };
function radiusRes(obs, X, cam) {
  const out = [];
  const rs = obs.filter(o => o.c && Number.isFinite(o.c.r) && o.c.r > 0);
  if (!rs.length || !cam.f) return out;
  const sig = RADIUS_MODEL.sigma * Math.sqrt(Math.max(1, rs.length / RADIUS_MODEL.maxN));
  obs.forEach((o, i) => {
    if (!(o.c && Number.isFinite(o.c.r) && o.c.r > 0)) return;
    const d = cam.P[2][0] * X[i][0] + cam.P[2][1] * X[i][1] + cam.P[2][2] * X[i][2] + cam.P[2][3];
    out.push(d > 0.3 ? (Math.log(o.c.r) - Math.log((cam.fr || cam.f) * BALL_R / d) - RADIUS_MODEL.bias) / sig : 10);
  });
  return out;
}
/** 一段觀測的彈道擬合（線性初值 → LM；線性初值不合理或擬合不好時改用多起點）。回傳 fit 物件或 null。 */
export function fitSegment(obs, cam, k = DRAG_K, multiStart = FIT_OPTS.multiStart) {
  if (obs.length < 3) return null;
  const tref = obs[Math.floor(obs.length / 2)].t;
  const sig = 1 / (obs[0].w || 1);
  let best = null;
  const init = linearBallistic(obs, cam, tref, k);
  if (init && init.p.every(Number.isFinite) && init.v.every(Number.isFinite)) {
    best = { ...refineBallistic(obs, cam, tref, init, k), tref, k, init };
    if (best.rmsPx < 2.5 * sig && fitInArea(best, obs, cam)) return best;
  }
  if (!multiStart) return best;
  // 多起點：線性解在深度方向退化（例如球在近處、幾乎沿視線飛）時，LM 會卡在比賽區外或相機後方的解
  for (const s of multiStartInits(obs, cam, tref, k, 3)) {
    const f = { ...refineBallistic(obs, cam, tref, s, k), tref, k, init: s };
    const score = (x) => x.cost + (fitInArea(x, obs, cam) ? 0 : 1e6);
    if (!best || score(f) < score(best)) best = f;
  }
  return best;
}
function fitInArea(f, obs, cam) {
  const ts = [obs[0].t, obs[Math.floor(obs.length / 2)].t, obs[obs.length - 1].t];
  if (!f.p.every(Number.isFinite) || !f.v.every(Number.isFinite)) return false;
  const { P } = trajectory(f.p, f.v, f.tref, ts, f.k);
  // 「在比賽區內」要真的在裡面，不是被範圍約束壓在邊界上（壓在邊界上表示資料其實要求在外面：多半不是球）
  return P.every(X => wallRes(X, cam).every(v => v < 0.2));
}

/**
 * 多起點初值：第一個與最後一個觀測的視線上各取一串深度（點落在比賽區內、高度 0–8 m），兩兩配對，
 * 用不含阻力的拋物線（起點、終點、飛行時間決定初速）算整段的重投影誤差，回傳誤差最小的幾組 { p, v }（tref 時刻）。
 */
function multiStartInits(obs, cam, tref, k, nKeep) {
  const o0 = obs[0], o1 = obs[obs.length - 1], T = o1.t - o0.t;
  if (!(T > 0)) return [];
  const along = (o) => {
    const { origin: c, dir: d } = imageRay(cam, o.u, o.v), out = [];
    for (let s = 2; s <= 45; s *= 1.12) {
      const X = [c[0] + s * d[0], c[1] + s * d[1], c[2] + s * d[2]];
      if (Math.abs(X[0]) <= PLAY_AREA.x && Math.abs(X[1]) <= PLAY_AREA.y && X[2] >= 0 && X[2] <= 8) out.push(X);
    }
    return out;
  };
  const A = along(o0), B = along(o1), cands = [];
  for (const a of A) for (const b of B) {
    const v = [(b[0] - a[0]) / T, (b[1] - a[1]) / T, (b[2] - a[2]) / T + 0.5 * G * T];
    if (Math.hypot(...v) > 40) continue;
    let ss = 0;
    for (const o of obs) {
      const tau = o.t - o0.t, X = [a[0] + v[0] * tau, a[1] + v[1] * tau, a[2] + v[2] * tau - 0.5 * G * tau * tau];
      const uv = project(cam, X);
      if (!uv) { ss = Infinity; break; }
      ss += (uv[0] - o.u) ** 2 + (uv[1] - o.v) ** 2;
    }
    if (Number.isFinite(ss)) cands.push({ ss, a, v });
  }
  cands.sort((x, y) => x.ss - y.ss);
  return cands.slice(0, nKeep).map(({ a, v }) => {
    const dt = tref - o0.t;
    return { p: [a[0] + v[0] * dt, a[1] + v[1] * dt, a[2] + v[2] * dt - 0.5 * G * dt * dt], v: [v[0], v[1], v[2] - G * dt] };
  });
}

/** 擬合是否物理上合理：段內高度、速度、位置都在可能範圍，且在相機前方。 */
function plausible(fit, obs, cam) {
  const ts = [obs[0].t, obs[Math.floor(obs.length / 2)].t, obs[obs.length - 1].t];
  const { P, V } = trajectory(fit.p, fit.v, fit.tref, ts, fit.k);
  for (let i = 0; i < ts.length; i++) {
    const X = P[i], s = Math.hypot(...V[i]);
    if (!(X[2] > -0.5 && X[2] < 16 && Math.abs(X[0]) < 26 && Math.abs(X[1]) < 20 && s < 45)) return false;
    const d = cam.P[2][0] * X[0] + cam.P[2][1] * X[1] + cam.P[2][2] * X[2] + cam.P[2][3];
    if (!(d > 1)) return false;
  }
  return true;
}

// ---- 影像上的短軌跡 ----
/**
 * 靜止的假候選點：同一個位置（離第一次出現 ≤ staticPx）連續出現 ≥ staticFrames 格（中間最多漏 2 格）的候選點，
 * 多半是記分板、燈、牆上的圖案，不是飛行中的球（飛行中的球 8 格內一定移動超過幾個像素）。回傳要丟掉的 Set(f*1024+i)。
 */
export function staticCandidates(frames, staticPx = 3, staticFrames = 8) {
  const clusters = [], out = new Set();
  frames.forEach((fr, f) => {
    (fr.balls || []).forEach((b, i) => {
      let best = null, bd = staticPx;
      for (const c of clusters) {
        if (f - c.lastF > 3 || c.lastF === f) continue;
        const d = Math.hypot(b.u - c.u, b.v - c.v);
        if (d <= bd) { bd = d; best = c; }
      }
      if (best) { best.members.push(f * 1024 + i); best.lastF = f; } else clusters.push({ u: b.u, v: b.v, f0: f, lastF: f, members: [f * 1024 + i] });
    });
    // 太久沒出現的群集移出，免得越積越多
    if (f % 50 === 0) for (let k = clusters.length - 1; k >= 0; k--) if (f - clusters[k].lastF > 3) { const c = clusters[k]; if (c.lastF - c.f0 + 1 >= staticFrames) for (const m of c.members) out.add(m); clusters.splice(k, 1); }
  });
  for (const c of clusters) if (c.lastF - c.f0 + 1 >= staticFrames) for (const m of c.members) out.add(m);
  return out;
}

function buildCandidates(frames, opts, fps, P) {
  const stat = P.staticFrames > 0 ? staticCandidates(frames, P.staticPx, P.staticFrames) : new Set();
  const C = frames.map((fr, f) => (fr.balls || []).map((b, i) => ({ f, i, t: fr.t, u: b.u, v: b.v, r: b.r, score: b.score, used: false, manual: false })).filter(c => !stat.has(c.f * 1024 + c.i)));
  C.nStatic = stat.size;
  // 使用者點的球位置：放到最近的一格，該格其他候選點移除（使用者說球在這裡）
  for (const bp of opts.ballPoints || []) {
    let f = Math.round(bp.t * fps);
    if (frames[f] && Math.abs(frames[f].t - bp.t) > 0.6 / fps) f = frames.findIndex(fr => Math.abs(fr.t - bp.t) <= 0.6 / fps);
    if (f < 0 || !frames[f]) continue;
    C[f] = [{ f, i: -1, t: frames[f].t, u: bp.u, v: bp.v, used: false, manual: true }];
  }
  return C;
}

function grow2D(C, seed, P) {
  const pts = seed.slice();
  const fit2 = (list) => {
    // 以時間為自變數，最近 8 點做加權二次（點少時一次）擬合，外推到下一格
    const L = list.slice(-8), n = L.length, t0 = L[n - 1].t;
    const deg = n >= 5 ? 2 : 1;
    const solveAxis = (key) => {
      const m = deg + 1, A = Array.from({ length: m }, () => new Array(m).fill(0)), b = new Array(m).fill(0);
      for (const p of L) { const x = p.t - t0, ph = [1, x, x * x]; for (let i = 0; i < m; i++) { b[i] += ph[i] * p[key]; for (let j = 0; j < m; j++) A[i][j] += ph[i] * ph[j]; } }
      return solve(A, b) || [L[n - 1][key], 0, 0];
    };
    return { cu: solveAxis('u'), cv: solveAxis('v'), t0 };
  };
  const extend = (dir) => {
    let miss = 0;
    let f = dir > 0 ? pts[pts.length - 1].f + 1 : pts[0].f - 1;
    while (f >= 0 && f < C.length && miss <= P.maxGap) {
      const ordered = dir > 0 ? pts : pts.slice().reverse();
      const m = fit2(ordered);
      const x = C[f][0] ? C[f][0].t - m.t0 : 0;
      const pu = m.cu[0] + m.cu[1] * x + (m.cu[2] || 0) * x * x, pv = m.cv[0] + m.cv[1] * x + (m.cv[2] || 0) * x * x;
      const last = ordered[ordered.length - 1], prev = ordered[ordered.length - 2];
      const speed = prev ? Math.hypot(last.u - prev.u, last.v - prev.v) / Math.max(1, Math.abs(last.f - prev.f)) : 20;
      const df = Math.abs(f - last.f);
      const gate = 4 * P.pxSigma + 0.12 * speed * df + 1.5 * df;
      let best = null, bd = gate;
      for (const c of C[f]) { if (c.used) continue; const d = Math.hypot(c.u - pu, c.v - pv); if (d < bd || (c.manual && d < 3 * gate)) { bd = c.manual ? -1 : d; best = c; } }
      if (best) { if (dir > 0) pts.push(best); else pts.unshift(best); miss = 0; } else miss++;
      f += dir;
    }
  };
  extend(1); extend(-1);
  return pts;
}

function findTracklets(C, P) {
  const out = [];
  const N = C.length;
  const tryTriplet = (a, b, c) => {
    // b 應該在 a、c 的時間內插點附近（等速），容許透視造成的加速度
    const ta = a.t, tb = b.t, tc = c.t, s = (tb - ta) / (tc - ta);
    const mu = a.u + (c.u - a.u) * s, mv = a.v + (c.v - a.v) * s;
    const span = Math.hypot(c.u - a.u, c.v - a.v);
    return Math.hypot(b.u - mu, b.v - mv) < 3 * P.pxSigma + 0.06 * span && span < 220;
  };
  const patterns = [[1, 2], [1, 3], [2, 3], [2, 4]];
  for (let f = 0; f < N; f++) {
    for (const [d1, d2] of patterns) {
      if (f + d2 >= N) continue;
      for (const a of C[f]) {
        if (a.used) continue;
        for (const c of C[f + d2]) {
          if (c.used || a.used) continue;
          for (const b of C[f + d1]) {
            if (b.used || a.used || c.used) continue;
            if (!tryTriplet(a, b, c)) continue;
            const pts = grow2D(C, [a, b, c], P);
            if (pts.length >= P.minObs) { for (const p of pts) p.used = true; out.push(pts); }
            break;
          }
        }
      }
    }
  }
  return out;
}

/** 快速擬合（只做線性初值＋阻力修正，不跑 LM），給切點搜尋用。 */
function quickFit(obs, cam, k) {
  if (obs.length < 3) return null;
  const tref = obs[Math.floor(obs.length / 2)].t;
  const init = linearBallistic(obs, cam, tref, k, 3);
  if (!init || !init.p.every(Number.isFinite)) return null;
  const { P: X } = trajectory(init.p, init.v, tref, obs.map(o => o.t), k);
  const r = [];
  let chi2 = 0, ssPx = 0;
  obs.forEach((o, i) => {
    const uv = project(cam, X[i]);
    const du = uv ? uv[0] - o.u : 1e3, dv = uv ? uv[1] - o.v : 1e3;
    r.push(du * o.w, dv * o.w);
    chi2 += (du * du + dv * dv) * o.w * o.w; ssPx += du * du + dv * dv;
  });
  return { p: init.p, v: init.v, tref, k, r, chi2, rmsPx: Math.sqrt(ssPx / obs.length) };
}

// 一串觀測若一條彈道擬合不好，就找最佳切點分成兩段（遞迴）；回傳擬合良好的段（已做 LM）
function splitFit(pts, cam, P, depth = 0) {
  const obs = pts.map(c => ({ t: c.t, u: c.u, v: c.v, w: (c.manual ? P.manualWeight : 1) / P.pxSigma, c }));
  const good = (f, o) => f && f.rmsPx < 2.2 * P.pxSigma && maxRes(f, o) < 5 * P.pxSigma && plausible(f, o, cam) && fitInArea(f, o, cam);
  const q = quickFit(obs, cam, P.k);
  if (q && q.rmsPx < 3 * P.pxSigma) {
    const fit = fitSegment(obs, cam, P.k);
    if (good(fit, obs)) return [{ obs, fit }];
  }
  // 端點常混進觸球後或別的物體的點：先試著從兩端剝掉最多 3 點
  if (q && obs.length > P.minObs + 1) {
    let a = 0, b = obs.length, cur = q;
    for (let k = 0; k < 3 && b - a > P.minObs; k++) {
      const ra = Math.hypot(cur.r[0], cur.r[1]), rb = Math.hypot(cur.r[cur.r.length - 2], cur.r[cur.r.length - 1]);
      if (ra > rb) a++; else b--;
      const sub = obs.slice(a, b);
      cur = quickFit(sub, cam, P.k);
      if (!cur) break;
      if (cur.rmsPx < 3 * P.pxSigma) {
        const fit = fitSegment(sub, cam, P.k);
        if (good(fit, sub)) return [{ obs: sub, fit }];
      }
    }
  }
  if (depth > 5 || obs.length < 2 * 4) return [];
  // 找切點：兩邊各自快速擬合的總代價最小（先粗後細）
  const costAt = (i) => {
    const fa = quickFit(obs.slice(0, i), cam, P.k), fb = quickFit(obs.slice(i), cam, P.k);
    return fa && fb ? fa.chi2 + fb.chi2 : Infinity;
  };
  const step = Math.max(1, Math.floor(obs.length / 12));
  let best = null;
  for (let i = 4; i <= obs.length - 4; i += step) { const c = costAt(i); if (!best || c < best.c) best = { i, c }; }
  if (!best) return [];
  if (step > 1) for (let i = Math.max(4, best.i - step + 1); i <= Math.min(obs.length - 4, best.i + step - 1); i++) { if (i === best.i) continue; const c = costAt(i); if (c < best.c) best = { i, c }; }
  if (!Number.isFinite(best.c)) return [];
  return [...splitFit(pts.slice(0, best.i), cam, P, depth + 1), ...splitFit(pts.slice(best.i), cam, P, depth + 1)];
}
function maxRes(fit, obs) {
  let m = 0;
  obs.forEach((o, i) => { m = Math.max(m, Math.hypot(fit.r[2 * i], fit.r[2 * i + 1]) / (o.w || 1)); });
  return m;
}

// 用 3D 模型把段往前後延伸（補回 2D 階段漏接的點），並吸收同一條彈道上被切斷的下一段
function extend3D(seg, C, cam, P, owner) {
  for (const dir of [1, -1]) {
    let miss = 0;
    let f = dir > 0 ? seg.obs[seg.obs.length - 1].c.f + 1 : seg.obs[0].c.f - 1;
    while (f >= 0 && f < C.length && miss <= P.maxGap) {
      if (owner[f] && owner[f] !== seg) break;
      const t = C[f][0]?.t;
      if (t === undefined) { miss++; f += dir; continue; }
      const { P: X } = trajectory(seg.fit.p, seg.fit.v, seg.fit.tref, [t], seg.fit.k);
      const uv = project(cam, X[0]);
      let best = null, bd = 3.5 * P.pxSigma;
      if (uv) for (const c of C[f]) { if (c.used && !c.manual) continue; const d = Math.hypot(c.u - uv[0], c.v - uv[1]); if (d < bd) { bd = d; best = c; } }
      if (best) {
        const o = { t: best.t, u: best.u, v: best.v, w: (best.manual ? P.manualWeight : 1) / P.pxSigma, c: best };
        const obs2 = dir > 0 ? [...seg.obs, o] : [o, ...seg.obs];
        const fit2 = fitSegment(obs2, cam, P.k);
        if (fit2 && fit2.rmsPx < 2.2 * P.pxSigma && maxRes(fit2, obs2) < 5 * P.pxSigma) {
          best.used = true; seg.obs = obs2; seg.fit = fit2; owner[f] = seg; miss = 0;
        } else break;
      } else miss++;
      f += dir;
    }
  }
}

// ---- 共變異數與信心 ----
function segmentUncertainty(seg, cov, cam, extraRel = 0) {
  const f = seg.fit;
  const ts = seg.obs.map(o => o.t);
  const tStart = seg.tStart ?? ts[0];
  const times = [tStart, ...ts];
  const base = trajectory(f.p, f.v, f.tref, times, f.k);
  const h = 1e-4;
  const JX = [], JS = [];
  const s0 = Math.hypot(...base.V[0]);
  for (let j = 0; j < 6; j++) {
    const q = [...f.p, ...f.v]; q[j] += h;
    const tr = trajectory(q.slice(0, 3), q.slice(3), f.tref, times, f.k);
    JX.push(tr.P.map((X, i) => [(X[0] - base.P[i][0]) / h, (X[1] - base.P[i][1]) / h, (X[2] - base.P[i][2]) / h]));
    JS.push((Math.hypot(...tr.V[0]) - s0) / h);
  }
  let vs = 0;
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) vs += JS[a] * cov[a][b] * JS[b];
  let sp = 0, depthVar = 0;
  const mid = Math.floor(ts.length / 2) + 1;
  for (let i = 1; i < times.length; i++) {
    let tr = 0;
    const C3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) s += JX[a][i][r] * cov[a][b] * JX[b][i][c];
      C3[r][c] = s;
    }
    tr = C3[0][0] + C3[1][1] + C3[2][2];
    sp += tr;
    if (i === mid) {
      const X = base.P[i], C = cam.C;
      const d = [X[0] - C[0], X[1] - C[1], X[2] - C[2]], n = Math.hypot(...d);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) depthVar += d[r] / n * C3[r][c] * d[c] / n;
    }
  }
  const sigmaPos = Math.sqrt(sp / ts.length), sigmaDepth = Math.sqrt(Math.max(0, depthVar));
  const relSpeed = Math.sqrt(Math.max(0, vs)) / Math.max(s0, 1e-6);
  // 校正誤差造成的系統誤差（相機位置與焦距的相對誤差），以平方和加進去
  return { sigmaPos: Math.hypot(sigmaPos, extraRel * 10), sigmaDepth, relSpeed: Math.hypot(relSpeed, extraRel), relSpeedData: relSpeed, speed0: s0 };
}

export const CONF_RULES = { highRel: 0.04, highPos: 0.10, highObs: 10, medRel: 0.10, medPos: 0.30, chi2Max: 2.5, dragRelMax: 0.10, profileDepth: 0.5, profileHigh: 9, profileLow: 1 };

/**
 * 深度剖面：把段中間時刻的球沿視線前後移 profileDepth（m）、其他參數重擬合（只用像素觀測，不含先驗），
 * 回傳兩側 χ² 增加量的較小值。局部共變異數若正確（σ ≤ highPos），移 5σ 時 Δχ² 應遠大於 profileHigh。
 */
function depthProfileDchi2(s, cam, pxSigma) {
  const f = s.fit, C = cam.C, R = CONF_RULES;
  const obs = s.obs.map(o => ({ t: o.t, u: o.u, v: o.v, w: 1 / pxSigma }));
  const base = refineBallistic(obs, cam, f.tref, { p: f.p, v: f.v }, f.k);
  const X = base.p, d0 = Math.hypot(X[0] - C[0], X[1] - C[1], X[2] - C[2]);
  let best = Infinity;
  for (const del of [R.profileDepth, -R.profileDepth]) {
    const sc = (d0 + del) / d0;
    const init = { p: X.map((x, i) => C[i] + sc * (x - C[i])), v: base.v.map(v => v * sc) };
    const pin = (p) => [(Math.hypot(p[0] - C[0], p[1] - C[1], p[2] - C[2]) - (d0 + del)) / 0.005];
    const g = refineBallistic(obs, cam, f.tref, init, f.k, pin);
    best = Math.min(best, g.chi2 - base.chi2);
  }
  return Number.isFinite(best) ? best : 0;
}

function confidenceOf(u, seg, P) {
  const R = CONF_RULES;
  const dof = Math.max(1, 2 * seg.obs.length - 6);
  const chiOk = seg.chi2 / dof < R.chi2Max;
  // 阻力模型誤差：k 在 kRange 範圍內重擬合時速度變化超過 10%，速度就不可信，最多 low（審查 S4）
  if ((u.relSpeedDrag ?? 0) > R.dragRelMax) return 'low';
  // 高信心：資料本身（不含先驗）就把速度定住，而且擬合殘差正常
  if (chiOk && seg.obs.length >= R.highObs && u.relSpeed <= R.highRel && u.sigmaPos <= R.highPos && (u.relSpeedNoPrior ?? u.relSpeed) <= 1.5 * R.highRel) return 'high';
  if (chiOk && u.relSpeed <= R.medRel && u.sigmaPos <= R.medPos) return 'medium';
  return 'low';
}

// ---- 先驗 ----
function rayAnchor(cam, uv, players, zMin = -0.2, zMax = REACH_MAX + 0.2) {
  const { origin: o, dir: d } = imageRay(cam, uv[0], uv[1]);
  const hh = d[0] * d[0] + d[1] * d[1];
  let best = null;
  for (const p of players || []) {
    const s = hh > 1e-9 ? ((p.x - o[0]) * d[0] + (p.y - o[1]) * d[1]) / hh : 0;
    if (s <= 0) continue;
    const q = [o[0] + s * d[0], o[1] + s * d[1], o[2] + s * d[2]];
    const dh = Math.hypot(q[0] - p.x, q[1] - p.y);
    if (dh < 1.5 && q[2] > zMin && q[2] < zMax && (!best || dh < best.dh)) best = { player: p, dh, q };
  }
  return best;
}

/**
 * 主函式。frames：[{ t, balls:[{u,v,r,score}] }]（全幀率）。cam：校正結果。
 * ctx：{ fps, netHeight, playersAt(t) → [{id, team, x, y}] }。
 * opts（使用者修正）：ballPoints:[{t,u,v}]、contactsAdd:[t…]、contactsRemove:[key…]。
 * params：覆寫 BALL_DEFAULTS。
 */
export function solveBall(frames, cam, ctx = {}, opts = {}, params = {}) {
  // 候選點若是在縮小的影像上找的（raw.meta.ballWidth），座標放大回原尺寸後量化誤差也跟著放大：雜訊估計依比例調大
  const P = { ...BALL_DEFAULTS, ...(ctx.pxSigma ? { pxSigma: ctx.pxSigma } : {}), ...params };
  P.width = ctx.width || cam.width || 1280; P.height = ctx.height || cam.height || 720;
  P.clipStart = ctx.clipStart ?? (frames.length ? frames[0].t : 0);
  P.clipEnd = ctx.clipEnd ?? (frames.length ? frames[frames.length - 1].t : 0);
  const fps = ctx.fps || estimateFps(frames);
  const netH = ctx.netHeight ?? NET_HEIGHT.men;
  const playersAt = ctx.playersAt || (() => []);
  const C = buildCandidates(frames, opts, fps, P);
  const personFrames = frames.filter(f => Array.isArray(f.persons) && f.persons.length);

  // 1. 影像短軌跡 → 2. 彈道分段
  const tracklets = findTracklets(C, P);
  let segs = [];
  for (const tl of tracklets) for (const s of splitFit(tl, cam, P)) if (s.obs.length >= P.minObs) segs.push(s);
  // 除錯用：params.debug 給一個陣列時，記下選段前的 tracklet 與各段
  if (P.debug) P.debug.push({ tracklets: tracklets.map(tl => tl.map(c => [c.f, c.i])), segs: segs.map(s => s.obs.map(o => [o.c.f, o.c.i])), rms: segs.map(s => s.fit.rmsPx) });
  // 3. 同一時間只有一顆球：在時間上互不重疊的段裡，選總分最大的組合（見 selectSegments）
  for (const s of segs) s.wSel = selectionWeight(s, cam, P.useScore);
  segs = selectSegments(segs, cam, P, fps);
  for (const row of C) for (const c of row) c.used = false;
  const owner = new Array(C.length).fill(null);
  for (const s of segs) { for (const o of s.obs) o.c.used = true; for (let f = s.obs[0].c.f; f <= s.obs[s.obs.length - 1].c.f; f++) owner[f] = s; }
  const kept = segs;
  segs = kept.sort((a, b) => a.obs[0].t - b.obs[0].t);
  for (const s of segs) extend3D(s, C, cam, P, owner);
  segs = mergeCollinear(segs, cam, P);
  segs = bridgeOutOfFrame(segs, cam, P);

  // 4. 使用者：新增觸球（在該時刻把段切開）、刪除觸球（把前後兩段併成一段）
  for (const t of opts.contactsAdd || []) {
    const i = segs.findIndex(s => s.obs[0].t < t && s.obs[s.obs.length - 1].t > t);
    if (i < 0) continue;
    const s = segs[i];
    const a = s.obs.filter(o => o.t <= t), b = s.obs.filter(o => o.t > t);
    if (a.length < 3 || b.length < 3) continue;
    const fa = fitSegment(a, cam, P.k), fb = fitSegment(b, cam, P.k);
    if (!fa || !fb) continue;
    segs.splice(i, 1, { obs: a, fit: fa, manualSplit: true }, { obs: b, fit: fb, manualSplit: true });
  }
  const removeKeys = new Set(opts.contactsRemove || []);
  for (let i = 0; i < segs.length - 1; i++) {
    const key = segs[i + 1].obs[0].c.f;
    if (!removeKeys.has(key)) continue;
    const obs = [...segs[i].obs, ...segs[i + 1].obs];
    const fit = fitSegment(obs, cam, P.k);
    if (!fit) continue;
    segs.splice(i, 2, { obs, fit, manualMerge: true });
    i--;
  }
  for (const s of segs) { s.chi2 = s.fit.chi2; s.key = s.obs[0].c.f; }

  for (const s of segs) s.fit0 = s.fit;
  const calRel = Number.isFinite(cam.sigmaC) ? Math.hypot(cam.sigmaC / Math.max(1, Math.hypot(...cam.C)), (cam.sigmaF || 0) / cam.f) : 0;
  // 5. 串成觸球鏈：前一段的結尾和後一段的開頭在影像上接得起來；聯合精修；6. 每段的不確定度與信心
  const buildChains = (list) => {
    const chs = [];
    for (const s of list) {
      s.fit = s.fit0;
      const last = chs[chs.length - 1], prev = last && last[last.length - 1];
      if (prev && P.useChain && linkable(prev, s, cam, P)) last.push(s); else chs.push([s]);
    }
    for (const ch of chs) ch[0].entry = isEntry(ch[0], cam, P, playersAt);
    for (let k = 0; k < chs.length; k++) {
      const ch = chs[k];
      refineChain(ch, cam, P, playersAt, fps);
      // 保險：聯合精修後某段的重投影誤差明顯變差（連續條件把它拉歪了），就在它兩側斷開，各自重算
      if (ch.length < 2) continue;
      const worse = ch.map(s => s.rmsPx > Math.max(1.6 * s.fit0.rmsPx, s.fit0.rmsPx + 1.2, 1.6 * P.pxSigma));
      if (P.debug) P.debug.push({ chainSplit: ch.map((s, j) => ({ t0: +s.obs[0].t.toFixed(2), rms: +s.rmsPx.toFixed(2), rms0: +s.fit0.rmsPx.toFixed(2), worse: worse[j] })) });
      if (!worse.some(Boolean)) continue;
      const parts = [[ch[0]]];
      for (let j = 1; j < ch.length; j++) { if (worse[j] || worse[j - 1]) parts.push([ch[j]]); else parts[parts.length - 1].push(ch[j]); }
      for (const part of parts) { for (const s of part) s.fit = s.fit0; part[0].entry = isEntry(part[0], cam, P, playersAt); }
      chs.splice(k, 1, ...parts);
      k--;
      if (parts.length === 1) { refineChain(parts[0], cam, P, playersAt, fps); k++; }
    }
    for (const ch of chs) for (const s of ch) {
      const u = segmentUncertainty(s, s.cov, cam, calRel);
      if (s.covNoPrior) { const un = segmentUncertainty(s, s.covNoPrior, cam, calRel); u.relSpeedNoPrior = un.relSpeedData; u.sigmaPosNoPrior = un.sigmaPos; }
      // 阻力模型誤差：k 在 kRange 範圍內各自重擬合，起點球速的變化併入不確定度
      const dr = dragRange(s, cam, P, u);
      u.speedRangeK = dr.range; u.relSpeedDrag = dr.rel; u.relSpeedNoDrag = u.relSpeed;
      u.relSpeed = Math.hypot(u.relSpeed, dr.rel);
      if (u.relSpeedNoPrior != null) u.relSpeedNoPrior = Math.hypot(u.relSpeedNoPrior, dr.rel);
      s.unc = u;
      s.confidence = confidenceOf(u, s, P);
      // high 還要通過深度剖面檢查：共變異數只看局部曲率，沿視線方向的 χ² 若很平（例如近處幾乎垂直的拋球），
      // 局部 σ 會嚴重低估（實例：端線種子 5 拋球，σ 0.07 m、實際誤差 3 m、深度移 0.5 m 時 Δχ² 只有 0.2）
      if (s.confidence === 'high') {
        u.depthDchi2 = depthProfileDchi2(s, cam, P.pxSigma);
        if (u.depthDchi2 < CONF_RULES.profileLow) s.confidence = 'low';
        else if (u.depthDchi2 < CONF_RULES.profileHigh) s.confidence = 'medium';
      }
    }
    return chs;
  };
  let chains = buildChains(segs);
  // 精修後物理上不合理的段，以及只由低信心短段組成的孤立鏈（多半是假候選點湊出來的），丟掉後重串一次
  const bad = new Set();
  for (const ch of chains) {
    // 使用者手動合併／切開的段不丟（照使用者的意思保留，信心等級會反映擬合得好不好）
    for (const s of ch) if (!saneSegment(s) && !s.manualMerge && !s.manualSplit) bad.add(s);
    const manual = ch.some(s => s.manualMerge || s.manualSplit || s.obs.some(o => o.c.manual));
    // 接回畫面外的段（飛出上緣又回來、前後兩段在同一條彈道上）本身就是真球的強證據，不算孤立的假段
    if (!manual && !ch.some(s => s.bridged) && ch.every(s => s.confidence === 'low') && ch.reduce((a, s) => a + s.obs.length, 0) < 20) for (const s of ch) bad.add(s);
    // 黏在某個人身上（頭、手、膝蓋）一起移動的低信心段：真球會相對於人移動
    if (!manual && P.bodyReject) for (const s of ch) if (s.confidence === 'low' && bodyLike(s, personFrames)) bad.add(s);
  }
  if (P.debug) P.debug.push({ selected: segs.map(s => ({ ch: chains.findIndex(c => c.includes(s)), rms: +s.rmsPx?.toFixed(2), rms0: +s.fit0.rmsPx.toFixed(2), t0: s.obs[0].t, t1: s.obs[s.obs.length - 1].t, n: s.obs.length, conf: s.confidence, sane: saneSegment(s), bad: bad.has(s), sp: s.unc.sigmaPos, rs: s.unc.relSpeed })) });
  if (bad.size) { segs = segs.filter(s => !bad.has(s)); chains = buildChains(segs); }
  const segments = chains.flat();
  const contacts = [], landings = [], crossings = [];
  for (const ch of chains) {
    ch.forEach((s, j) => {
      const prev = ch[j - 1];
      if (!prev) {
        const t = s.tStart;
        const X = evalSeg(s, t);
        // 鏈的起點：有證據是觸球（有球員在視線附近、可觸及的高度）才算 start；從畫面外飛進來、影片一開始就在飛、
        // 或附近沒有球員的，算 entry（球從這裡開始被看到，不是觸球）
        contacts.push(makeContact({ key: s.key, t, p: X.p, vIn: null, vOut: X.v, kind: s.entry ? 'entry' : 'start', segIn: null, segOut: s, sigmaP: posSigmaAt(s, t) }, playersAt));
      } else {
        const t = s.tStart, A = evalSeg(prev, t), B = evalSeg(s, t);
        const p = [(A.p[0] + B.p[0]) / 2, (A.p[1] + B.p[1]) / 2, (A.p[2] + B.p[2]) / 2];
        const sa = posSigmaAt(prev, t), sb = posSigmaAt(s, t);
        // 兩側段的估計合併
        const sigmaP = sa.map((x, i) => 1 / Math.sqrt(1 / (x * x) + 1 / (sb[i] * sb[i])));
        contacts.push(makeContact({ key: s.key, t, p, vIn: A.v, vOut: B.v, kind: 'touch', segIn: prev, segOut: s, sigmaP }, playersAt));
      }
      crossings.push(...netCrossings(s, netH));
    });
    // 鏈的最後一段：往後外推到落地
    const s = ch[ch.length - 1];
    const tl = s.obs[s.obs.length - 1].t;
    const E = evalSeg(s, tl);
    const hit = untilHeight(E.p, E.v, BALL_R, 2.0, s.fit.k);
    if (hit) landings.push(makeLanding({ key: s.key, t: tl + hit.t, p: hit.p, v: hit.v, extrapolated: hit.t, seg: s }));
  }
  // 鏈的終點：球在畫面中間、還在半空、視線上有球員碰得到的地方不見了，之後 endGap 秒內也沒有新的飛行接上
  // → 多半是被那位球員碰到後沒再偵測到（被身體擋住、飛出畫面上緣）。記成 kind 'end' 的觸球（沒有 vOut），
  // 要不要當成事件由事件層依可觸及證據決定。實拍（端線低機位）漏掉的觸球大多是這一種。
  if (P.endContacts) {
    const starts = chains.map(ch => ch[0].tStart);
    const mu = P.endFrameMargin * (P.width || 0), mv = P.endFrameMargin * (P.height || 0);
    for (const ch of chains) {
      const s = ch[ch.length - 1], oL = s.obs[s.obs.length - 1], tl = oL.t;
      const why = (r) => { if (P.debugEnd) P.debugEnd.push({ t: tl, key: s.key, uv: [oL.u, oL.v], why: r }); };
      if (P.clipEnd - tl < P.endClipMargin) { why('clipEnd'); continue; }                       // 影片結束，不是球不見
      if (P.width && !(oL.u > mu && oL.u < P.width - mu && oL.v > mv && oL.v < P.height - mv)) { why('frame'); continue; }   // 飛出畫面
      if (starts.some(t => t !== ch[0].tStart && t > tl - 0.05 && t - tl < P.endGap)) { why('nextStart'); continue; }        // 接著就有新的飛行：那一段的起點就是這次觸球
      const E = evalSeg(s, tl);
      const hit = untilHeight(E.p, E.v, BALL_R, 2.0, s.fit.k);
      // 快落地了：多半是落地；但低手救球也長這樣，所以還是記下來（nearFloor），事件層看「之後球還在玩」才用
      const nearFloor = !!hit && hit.t < P.endMinAir;
      const pl = playersAt(tl);
      if (!pl || !pl.length || !rayAnchor(cam, [oL.u, oL.v], pl)) { why('noPlayer'); continue; }
      why(nearFloor ? 'ok nearFloor' : 'ok');
      contacts.push(makeContact({ key: `e${oL.c.f}`, t: tl, p: E.p, vIn: E.v, vOut: null, kind: 'end', segIn: s, segOut: null, sigmaP: posSigmaAt(s, tl), nearFloor, landT: hit ? tl + hit.t : tl }, playersAt));
    }
    contacts.sort((a, b) => a.t - b.t);
  }
  // 觸球裡「落在地上」的（球碰地反彈）轉成落地
  for (let i = contacts.length - 1; i >= 0; i--) {
    const c = contacts[i];
    if (c.kind !== 'touch') continue;
    // 落地反彈：觸球點貼地、而且高度夠準（不準的段貼地多半只是深度錯）
    const floor = c.p[2] < 0.3 && c.vIn[2] < 0 && c.vOut[2] > 0 && (!c.player || c.p[2] < 0.2 || c.playerDist > 1.0) && c.sigmaP[2] < 0.3;
    if (floor) {
      landings.push(makeLanding({ key: c.key, t: c.t, p: [c.p[0], c.p[1], BALL_R], v: c.vIn, extrapolated: 0, seg: c.segIn, bounce: true }));
      c.kind = 'floor';
    }
  }
  landings.sort((a, b) => a.t - b.t);
  const inlierSet = new Set();
  for (const s of segments) for (const o of s.obs) if (o.c.i >= 0) inlierSet.add(o.c.f * 64 + o.c.i);
  return {
    segments: segments.map(s => publicSegment(s)),
    contacts: contacts.filter(c => c.kind !== 'floor').map(publicContact),
    floorContacts: contacts.filter(c => c.kind === 'floor').map(publicContact),
    landings, crossings, chains: chains.map(ch => ch.map(s => s.key)),
    inliers: [...inlierSet].map(x => ({ f: Math.floor(x / 64), i: x % 64 })),
    evalAt: (t) => { for (const s of segments) if (t >= s.tStart - 1e-9 && t <= s.tEnd + 1e-9) return evalSeg(s, t); return null; },
    params: P, staticCandidates: C.nStatic,
  };
}

/**
 * 選段：段的區間 [第一格, 最後一格] 不得重疊（同一時間只有一顆球），在這個限制下求總分最大的組合。
 * 分數 = 觀測數，另外每一個「和前一段在影像上接得起來」（像觸球前後）的相鄰關係加分（見下）。
 * 真球的段會一段接一段，假候選點湊出來的段通常孤立，所以同樣長度時真球勝出。動態規劃 O(n²)。
 */
function selectSegments(segs, cam, P, fps) {
  // 權重：像素半徑和擬合深度相符的觀測算 1，不相符的算 0.25
  const S = segs.map(s => ({ s, a: s.obs[0].c.f, b: s.obs[s.obs.length - 1].c.f, w: s.wSel ?? s.obs.length })).sort((x, y) => x.b - y.b || x.a - y.a);
  const n = S.length, best = new Array(n).fill(0), from = new Array(n).fill(-1);
  const prefBest = new Array(n).fill(0), prefArg = new Array(n).fill(-1);   // 前 i+1 段中 best 的最大值
  const maxGapF = P.contactGap * fps;
  for (let i = 0; i < n; i++) {
    let v = S[i].w, arg = -1;
    // 不相連：取所有結束在 a_i 之前的段的最佳值
    let lo = 0, hi = i;
    // 允許頭尾重疊 OVERLAP 格（段尾常多吃進一兩個假點），選完再修掉
    while (lo < hi) { const m = (lo + hi) >> 1; if (S[m].b < S[i].a + OVERLAP) lo = m + 1; else hi = m; }
    if (lo > 0) { v = S[i].w + prefBest[lo - 1]; arg = prefArg[lo - 1]; }
    // 相連：前一段剛結束且接得起來
    for (let j = lo - 1; j >= 0 && S[i].a - S[j].b <= maxGapF; j--) {
      // 加分不超過兩段中較短者觀測數的一半：幾段很短的假段互相接起來不會因此勝過一整段真球
      const cand = best[j] + S[i].w + Math.min(P.linkBonus, 0.5 * Math.min(S[i].w, S[j].w));
      if (cand > v && linkable(S[j].s, S[i].s, cam, P)) { v = cand; arg = j; }
    }
    best[i] = v; from[i] = arg;
    prefBest[i] = i > 0 && prefBest[i - 1] >= v ? prefBest[i - 1] : v;
    prefArg[i] = i > 0 && prefBest[i - 1] >= v ? prefArg[i - 1] : i;
  }
  const out = [];
  for (let i = n ? prefArg[n - 1] : -1; i >= 0; i = from[i]) out.push(S[i].s);
  out.reverse();
  // 重疊的格：從殘差較大的一邊拿掉，重新擬合
  for (let j = 1; j < out.length; j++) {
    const A = out[j - 1], B = out[j], fB = B.obs[0].c.f;
    if (A.obs[A.obs.length - 1].c.f < fB) continue;
    const resA = A.obs.filter(o => o.c.f >= fB).length;
    const keepA = A.obs.filter(o => o.c.f < fB);
    if (keepA.length >= P.minObs && resA > 0) {
      const fit = fitSegment(keepA, cam, P.k);
      if (fit) { A.obs = keepA; A.fit = fit; continue; }
    }
    const fA = A.obs[A.obs.length - 1].c.f, keepB = B.obs.filter(o => o.c.f > fA);
    const fit = keepB.length >= P.minObs ? fitSegment(keepB, cam, P.k) : null;
    if (fit) { B.obs = keepB; B.fit = fit; } else { out.splice(j, 1); j--; }
  }
  return out;
}
const OVERLAP = 6;

/**
 * 半徑一致性：依擬合的 3D 位置算每個觀測的深度，球應有的像素半徑 f·R/深度；
 * 偵測到的半徑在 0.6–1.7 倍之間算相符（動態模糊會讓半徑偏大）。沒有半徑的候選點一律算相符。回傳相符的觀測數。
 */
function selectionWeight(s, cam, useScore = true) {
  const { P: X } = trajectory(s.fit.p, s.fit.v, s.fit.tref, s.obs.map(o => o.t), s.fit.k);
  let w = 0;
  s.obs.forEach((o, i) => {
    // 偵測分數（有的話）：0.5 + score，平均約 1
    const sc = o.c.manual ? 1.5 : useScore && Number.isFinite(o.c.score) ? 0.5 + o.c.score : 1;
    if (!(o.c.r > 0) || o.c.manual) { w += sc; return; }
    const d = cam.R[2][0] * X[i][0] + cam.R[2][1] * X[i][1] + cam.R[2][2] * X[i][2] + cam.t[2];
    if (d <= 0) return;
    const ratio = o.c.r / ((cam.fr || cam.f) * BALL_R / d);
    w += (ratio >= 0.6 && ratio <= 1.7 ? 1 : 0.25) * sc;
  });
  return w;
}

// 候選點相對於最近的人框（以框高正規化、以框頂中點為原點）的位置；不在任何框附近時回傳 null
function offsetToBox(o, personFrames) {
  let lo = 0, hi = personFrames.length - 1;
  if (hi < 0) return null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (personFrames[m].t <= o.t) lo = m; else hi = m; }
  const fr = Math.abs(personFrames[lo].t - o.t) <= Math.abs(personFrames[hi].t - o.t) ? personFrames[lo] : personFrames[hi];
  if (Math.abs(fr.t - o.t) > 0.15) return null;
  let best = null, bd = Infinity;
  for (const b of fr.persons) {
    const du = (o.u - (b.x + b.w / 2)) / b.h, dv = (o.v - b.y) / b.h;
    if (Math.abs(du) > 0.6 || dv < -0.5 || dv > 1.0) continue;
    const d = Math.hypot(du, dv - 0.25);
    if (d < bd) { bd = d; best = [du, dv]; }
  }
  return best;
}
// 段內幾乎每個觀測都落在同一個人框附近，而且相對位置幾乎不變（標準差 < 0.12 框高）：是身體部位，不是球
function bodyLike(s, personFrames) {
  if (!personFrames.length) return false;
  const off = s.obs.map(o => offsetToBox(o, personFrames));
  const ok = off.filter(Boolean);
  if (ok.length < 0.85 * off.length || ok.length < 5) return false;
  const sd = (k) => { const m = ok.reduce((a, q) => a + q[k], 0) / ok.length; return Math.sqrt(ok.reduce((a, q) => a + (q[k] - m) ** 2, 0) / ok.length); };
  return sd(0) < 0.12 && sd(1) < 0.12;
}

function saneSegment(s) {
  if (s.obs.some(o => o.c.manual)) return true;
  const n = 8, ts = Array.from({ length: n + 1 }, (_, i) => s.tStart + (s.tEnd - s.tStart) * i / n);
  const { P, V } = trajectory(s.fit.p, s.fit.v, s.fit.tref, ts, s.fit.k);
  for (let i = 0; i <= n; i++) if (!(P[i][2] > -0.5 && P[i][2] < 16 && Math.hypot(...V[i]) < 45 && Math.abs(P[i][0]) < 26 && Math.abs(P[i][1]) < 20)) return false;
  return s.unc.sigmaPos < 3 && (s.unc.relSpeedNoDrag ?? s.unc.relSpeed) < 0.5;
}

function estimateFps(frames) {
  if (frames.length < 2) return 30;
  return Math.round((frames.length - 1) / (frames[frames.length - 1].t - frames[0].t));
}

function evalSeg(s, t) {
  const { P, V } = trajectory(s.fit.p, s.fit.v, s.fit.tref, [t], s.fit.k);
  return { p: P[0], v: V[0] };
}

function mergeCollinear(segs, cam, P) {
  const out = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev) {
      const gap = s.obs[0].t - prev.obs[prev.obs.length - 1].t;
      if (gap > 0 && gap < 0.4) {
        const obs = [...prev.obs, ...s.obs];
        const fit = fitSegment(obs, cam, P.k);
        if (fit && fit.rmsPx < 1.6 * P.pxSigma && maxRes(fit, obs) < 4.5 * P.pxSigma && plausible(fit, obs, cam)) {
          out[out.length - 1] = { obs, fit };
          continue;
        }
      }
    }
    out.push(s);
  }
  return out;
}

// 前一段外推、後一段回推，在間隔內影像距離最近處 < 門檻 → 同一個觸球點的前後
function linkable(a, b, cam, P) {
  const ta = a.obs[a.obs.length - 1].t, tb = b.obs[0].t;
  if (tb - ta > P.contactGap || tb <= ta) return false;
  const best = closestApproach(a, b, cam);
  return best.d < 25 + 60 * (tb - ta);
}
function closestApproach(a, b, cam) {
  const ta = a.obs[a.obs.length - 1].t, tb = b.obs[0].t;
  let best = { d: Infinity, t: (ta + tb) / 2 };
  const n = 12;
  const ts = Array.from({ length: n + 1 }, (_, i) => ta + (tb - ta) * i / n);
  const A = trajectory(a.fit.p, a.fit.v, a.fit.tref, ts, a.fit.k), B = trajectory(b.fit.p, b.fit.v, b.fit.tref, ts, b.fit.k);
  ts.forEach((t, i) => {
    const ua = project(cam, A.P[i]), ub = project(cam, B.P[i]);
    if (!ua || !ub) return;
    const d = Math.hypot(ua[0] - ub[0], ua[1] - ub[1]);
    if (d < best.d) best = { d, t };
  });
  return best;
}

/**
 * 一條觸球鏈的聯合 LM：每段 6 個參數（tref 時的位置、速度）＋每個觸球點的時間。
 * 殘差：所有觀測的重投影誤差／σ；觸球點兩側位置連續；短段的端點先驗（起點靠近球員且高度可觸及；
 * 終點在地面或另一位球員附近）。收斂後算每段的參數共變異數（含與不含先驗）。
 */
function refineChain(ch, cam, P, playersAt, fps) {
  const nS = ch.length, nL = nS - 1;
  const half = 0.5 / fps;
  // 觸球時間的範圍與初值
  const lims = [];
  for (let l = 0; l < nL; l++) {
    const a = ch[l], b = ch[l + 1];
    const lo = a.obs[a.obs.length - 1].t, hi = b.obs[0].t;
    const ca = closestApproach(a, b, cam);
    lims.push({ lo: lo - 0.4 * half, hi: hi + 0.4 * half, init: Math.min(hi, Math.max(lo, ca.t)) });
  }
  // 接點重設初值：單段擬合的深度可能錯（短而快的段尤其如此），聯合 LM 會卡在局部解。
  // 用較長的鄰段在觸球時刻的位置當作錨點重擬合；資料仍擬合得好、而且接點差距明顯變小時，改用這個初值
  if (P.junctionInit) {
    const reinit = (j, from, tc) => {
      const s = ch[j], nb = ch[from];
      if (nb.obs.length < s.obs.length) return;
      const pJ = evalSegFit(nb.fit, tc).p;
      const gap0 = Math.hypot(...sub3(evalSegFit(s.fit, tc).p, pJ));
      if (gap0 < 0.5) return;
      const ex = (p, v) => { const X = trajectory(p, v, s.fit.tref, [tc], s.fit.k).P[0]; return [(X[0] - pJ[0]) / 0.15, (X[1] - pJ[1]) / 0.15, (X[2] - pJ[2]) / 0.15]; };
      const inits = [{ p: s.fit.p, v: s.fit.v }];
      // 另一個初值：起點放在錨點，速度由前兩個觀測方向的線性解給
      const lin = linearBallistic(s.obs, cam, s.fit.tref, s.fit.k);
      if (lin) inits.push(lin);
      let best = null;
      for (const init of inits) {
        const f = refineBallistic(s.obs, cam, s.fit.tref, init, s.fit.k, ex);
        if (f.p.every(Number.isFinite) && (!best || f.cost < best.cost)) best = f;
      }
      if (!best) return;
      const f = { ...best, tref: s.fit.tref, k: s.fit.k };
      const gap1 = Math.hypot(...sub3(evalSegFit(f, tc).p, pJ));
      if (P.debug) P.debug.push({ reinit: { t0: +s.obs[0].t.toFixed(2), from, gap0: +gap0.toFixed(2), gap1: +gap1.toFixed(2), rms0: +s.fit.rmsPx.toFixed(2), rms1: +f.rmsPx.toFixed(2) } });
      if (f.rmsPx < Math.max(1.3 * s.fit.rmsPx, s.fit.rmsPx + 0.5, 1.5 * P.pxSigma) && gap1 < 0.5 * gap0) s.fit = f;
    };
    for (let j = 1; j < nS; j++) reinit(j, j - 1, lims[j - 1].init);
    for (let j = nS - 2; j >= 0; j--) reinit(j, j + 1, lims[j].init);
  }
  const toTheta = (l, t) => { const { lo, hi } = lims[l]; const a = Math.min(0.999, Math.max(0.001, (t - lo) / (hi - lo))); return Math.log(a / (1 - a)); };
  const fromTheta = (l, th) => { const { lo, hi } = lims[l]; return lo + (hi - lo) / (1 + Math.exp(-th)); };
  // 先驗：短段才加
  const priors = ch.map((s, j) => {
    if (!P.usePriors) return null;
    const short = s.obs.length <= P.shortObs;
    const o0 = s.obs[0], o1 = s.obs[s.obs.length - 1];
    const tS = j > 0 ? lims[j - 1].init : o0.t - half;
    // 鏈的第一段若是「從畫面外飛進來」（entry），起點不是觸球，不加起點先驗
    if (j === 0 && s.entry) return null;
    const aS = rayAnchor(cam, [o0.u, o0.v], playersAt(tS));
    // 長段：只有在視線附近有球員時才加（很弱的）起點先驗。
    // 鏈中段（j > 0）的起點已由前一段的連續條件定住：只加弱先驗（強先驗在找錯球員時會把正確的接點拉歪）
    if (!short && !aS) return null;
    const pr = { start: { anchor: aS ? [aS.player.x, aS.player.y] : null, playerId: aS?.player.id, sigma: short && j === 0 ? P.priorH : P.priorHLong }, end: null, short };
    if (short && j === nS - 1) {
      // 沒有下一段：終點在地面或另一位球員附近，挑代價小的假設
      const tE = o1.t + half;
      const aE = rayAnchor(cam, [o1.u, o1.v], playersAt(tE), 0.2);
      const hyps = [{ kind: 'ground' }];
      if (aE) hyps.push({ kind: 'player', anchor: [aE.player.x, aE.player.y], playerId: aE.player.id });
      let best = null;
      for (const h of hyps) {
        const ex = (p, v) => endPriorRes(s, p, v, h, o1.t, P);
        const f = refineBallistic(s.obs, cam, s.fit.tref, { p: s.fit.p, v: s.fit.v }, s.fit.k, (p, v) => [...startPriorRes(s, p, v, pr.start, tS, P), ...ex(p, v)]);
        if (!best || f.cost < best.cost) best = { cost: f.cost, h };
      }
      pr.end = best.h;
    }
    return pr;
  });
  const nP = 6 * nS + nL;
  const p0 = [];
  for (const s of ch) p0.push(...s.fit.p, ...s.fit.v);
  for (let l = 0; l < nL; l++) p0.push(toTheta(l, lims[l].init));
  const unpack = (q, j) => ({ p: [q[6 * j], q[6 * j + 1], q[6 * j + 2]], v: [q[6 * j + 3], q[6 * j + 4], q[6 * j + 5]] });
  const tcOf = (q, l) => fromTheta(l, q[6 * nS + l]);
  const segWalls = (q, j) => { const s = ch[j], { p, v } = unpack(q, j); const { P: X } = trajectory(p, v, s.fit.tref, [s.obs[0].t, s.obs[s.obs.length - 1].t], s.fit.k); return [...wallRes(X[0], cam), ...wallRes(X[1], cam)]; };

  const blockSeg = (q, j, withPrior) => {
    const s = ch[j], { p, v } = unpack(q, j);
    const tS = j > 0 ? tcOf(q, j - 1) : s.obs[0].t - half;
    const tE = j < nL ? tcOf(q, j) : s.obs[s.obs.length - 1].t + half;
    const times = s.obs.map(o => o.t);
    const { P: X } = trajectory(p, v, s.fit.tref, times, s.fit.k);
    const r = [];
    s.obs.forEach((o, i) => {
      const uv = project(cam, X[i]);
      if (!uv) { r.push(1e3, 1e3); return; }
      r.push((uv[0] - o.u) * o.w, (uv[1] - o.v) * o.w);
    });
    const pr = priors[j];
    if (pr && withPrior) {
      r.push(...startPriorRes(s, p, v, pr.start, tS, P));
      if (pr.end) r.push(...endPriorRes(s, p, v, pr.end, tE - half, P));
      else r.push(0, 0, 0);
    }
    // 半徑當深度量測（放在最後；共變異數「不含先驗」時保留這些列）
    if (FIT_OPTS.radius) r.push(...radiusRes(s.obs, X, cam));
    return r;
  };
  let cs = P.contSigma;
  const blockLink = (q, l) => {
    const a = ch[l], b = ch[l + 1], t = tcOf(q, l);
    const A = unpack(q, l), B = unpack(q, l + 1);
    const [pa] = propagate(A.p, A.v, t - a.fit.tref, a.fit.k);
    const [pb] = propagate(B.p, B.v, t - b.fit.tref, b.fit.k);
    // 觸球點必須碰得到：高度 0–REACH_MAX（硬約束，懲罰項）
    const z = (pa[2] + pb[2]) / 2, rz = z > REACH_MAX + 0.1 ? (z - REACH_MAX - 0.1) / P.reachSigma : z < 0 ? -z / P.reachSigma : 0;
    return [(pa[0] - pb[0]) / cs, (pa[1] - pb[1]) / cs, (pa[2] - pb[2]) / cs, rz];
  };
  const run = (withPrior, init, maxIter = 40) => {
    const blocks = (q) => {
      const segR = ch.map((_, j) => blockSeg(q, j, withPrior));
      const linkR = [];
      for (let l = 0; l < nL; l++) linkR.push([...blockLink(q, l), (q[6 * nS + l] - p0[6 * nS + l]) / 4]);
      // 每段觀測頭尾的位置在比賽區內（硬約束）
      ch.forEach((s, j) => linkR.push(segWalls(q, j)));
      return { segR, linkR };
    };
    // 觸球時間參數（θ，經 sigmoid 對應到間隔內）加很弱的先驗，避免飽和時 JᵀJ 奇異
    // 數值爆掉（假段的初值速度極大時積分會溢位）就換成很大的有限值，讓 LM 仍能往回走
    const fin = (x) => (Number.isFinite(x) ? x : 1e4);
    const flat = (B) => [...B.segR.flat(), ...B.linkR.flat()].map(fin);
    const fn = (q) => flat(blocks(q));
    // 稀疏 Jacobian：段參數只影響自己的觀測與兩側的連續項；觸球時間影響兩側段（先驗用到端點時間）與該連續項
    const jac = (q, r) => {
      const B0 = blocks(q);
      const offS = [], offL = [];
      let o = 0;
      B0.segR.forEach(x => { offS.push(o); o += x.length; });
      B0.linkR.forEach(x => { offL.push(o); o += x.length; });
      const J = r.map(() => new Array(nP).fill(0));
      const put = (off, base, nw, col, h) => { for (let i = 0; i < base.length; i++) { const d = (fin(nw[i]) - fin(base[i])) / h; J[off + i][col] = Number.isFinite(d) ? d : 0; } };
      for (let c = 0; c < nP; c++) {
        const h = c < 6 * nS ? 1e-5 * Math.max(1, Math.abs(q[c])) : 1e-4;
        const q2 = q.slice(); q2[c] += h;
        if (c < 6 * nS) {
          const j = Math.floor(c / 6);
          put(offS[j], B0.segR[j], blockSeg(q2, j, withPrior), c, h);
          if (j > 0) put(offL[j - 1], B0.linkR[j - 1], [...blockLink(q2, j - 1), B0.linkR[j - 1][4]], c, h);
          if (j < nL) put(offL[j], B0.linkR[j], [...blockLink(q2, j), B0.linkR[j][4]], c, h);
          put(offL[nL + j], B0.linkR[nL + j], segWalls(q2, j), c, h);
        } else {
          const l = c - 6 * nS;
          put(offL[l], B0.linkR[l], [...blockLink(q2, l), (q2[c] - p0[c]) / 4], c, h);
          if (withPrior) { put(offS[l], B0.segR[l], blockSeg(q2, l, true), c, h); put(offS[l + 1], B0.segR[l + 1], blockSeg(q2, l + 1, true), c, h); }
        }
      }
      return J;
    };
    return lm(fn, init, { maxIter, jac });
  };
  // 連續條件由鬆到緊（1 m → 0.2 m → contSigma）：兩段各自擬合的深度可能差很多，一開始就用緊的連續條件容易卡在局部極小
  let sol;
  if (nL > 0) {
    cs = 1.0; sol = run(true, p0, 15);
    cs = 0.2; sol = run(true, sol.p, 15);
    cs = P.contSigma;
  }
  sol = run(true, sol ? sol.p : p0);
  const q = sol.p;
  // 共變異數（含先驗；殘差已除以 σ，再乘上 max(1, χ²/自由度) 以保守）
  // 共變異數放大倍數用每段自己的 χ²／自由度（整條鏈一起算的話，一個接不好的觸球會把所有段的不確定度一起放大）
  const covAll = sol.JtJ ? regInverse(sol.JtJ) : null;
  // 不含先驗的共變異數：同一點上的 Jacobian 去掉先驗列
  let covNoPrior = null;
  if (priors.some(Boolean) && sol.J) {
    const rowsKeep = [];
    let o = 0;
    ch.forEach((s, j) => {
      const nRad = FIT_OPTS.radius ? radiusRes(s.obs, s.obs.map(() => [0, 0, 1e3]), cam).length : 0;
      const nPr = priors[j] ? 6 : 0, len = 2 * s.obs.length + nPr + nRad;
      for (let i = 0; i < 2 * s.obs.length; i++) rowsKeep.push(o + i);
      for (let i = 0; i < nRad; i++) rowsKeep.push(o + 2 * s.obs.length + nPr + i);
      o += len;
    });
    for (let i = o; i < sol.J.length; i++) rowsKeep.push(i);
    const A = Array.from({ length: nP }, () => new Array(nP).fill(0));
    for (const ri of rowsKeep) { const row = sol.J[ri]; for (let a = 0; a < nP; a++) if (row[a]) for (let b = 0; b < nP; b++) A[a][b] += row[a] * row[b]; }
    covNoPrior = regInverse(A);
  }
  ch.forEach((s, j) => {
    const { p, v } = unpack(q, j);
    s.fit = { ...s.fit, p, v };
    s.tStart = j > 0 ? tcOf(q, j - 1) : s.obs[0].t - half;
    s.tEnd = j < nL ? tcOf(q, j) : s.obs[s.obs.length - 1].t + half;
    // 這段自己的殘差
    const r = blockSeg(q, j, false);
    let ss = 0, ssPx = 0;
    s.obs.forEach((o, i) => { ss += r[2 * i] ** 2 + r[2 * i + 1] ** 2; ssPx += (r[2 * i] ** 2 + r[2 * i + 1] ** 2) / (o.w * o.w); });
    s.chi2 = ss; s.rmsPx = Math.sqrt(ssPx / s.obs.length);
    const scale = Math.max(1, ss / Math.max(1, 2 * s.obs.length - 6));
    const sub = (M) => M ? Array.from({ length: 6 }, (_, a) => Array.from({ length: 6 }, (_, b) => M[6 * j + a][6 * j + b] * scale)) : null;
    s.cov = sub(covAll) || Array.from({ length: 6 }, (_, a) => Array.from({ length: 6 }, (_, b) => (a === b ? 1e4 : 0)));
    s.covNoPrior = sub(covNoPrior);
    s.prior = priors[j];
  });
}

/** 段在時刻 t 的位置標準差 [σx, σy, σz]（由參數共變異數傳播）。 */
function posSigmaAt(s, t) {
  const f = s.fit, h = 1e-4, base = evalSeg(s, t).p, J = [];
  for (let j = 0; j < 6; j++) {
    const q = [...f.p, ...f.v]; q[j] += h;
    const { P: X } = trajectory(q.slice(0, 3), q.slice(3), f.tref, [t], f.k);
    J.push([(X[0][0] - base[0]) / h, (X[0][1] - base[1]) / h, (X[0][2] - base[2]) / h]);
  }
  const out = [0, 0, 0];
  for (let r = 0; r < 3; r++) { let v = 0; for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) v += J[a][r] * s.cov[a][b] * J[b][r]; out[r] = Math.sqrt(Math.max(v, 1e-6)); }
  return out;
}

/**
 * 鏈的起點是不是「球開始被看到」而不是觸球：影片開頭 0.25 秒內就在飛、往回外推 0.12 秒已經在畫面外
 * （從上緣或兩側飛進來）、或有球員資料但沒有任何球員在起點視線附近可觸及的高度。
 */
function isEntry(s, cam, P, playersAt) {
  const o0 = s.obs[0];
  if (o0.t - P.clipStart < 0.25) return true;
  const back = evalSeg(s, o0.t - 0.12).p, uv = project(cam, back);
  if (!uv || uv[0] < 0 || uv[0] > P.width || uv[1] < 0 || uv[1] > P.height) return true;
  const pl = playersAt(o0.t);
  if (pl && pl.length && !rayAnchor(cam, [o0.u, o0.v], pl)) return true;
  return false;
}

/** 阻力係數在 k·kRange 範圍內各自重擬合（這段自己的觀測），回傳起點球速的範圍與相對變化（相對於目前的值）。 */
function dragRange(s, cam, P, u) {
  const t0 = s.tStart, s0 = Math.hypot(...evalSeg(s, t0).v);
  let lo = s0, hi = s0;
  // 重擬合時把 tref 的位置用目前估計的不確定度綁住（資料定不住深度的段，不讓它因為換 k 而漂到別的解）
  const tie = Math.max(0.2, u.sigmaPos);
  for (const m of P.kRange) {
    const k = s.fit.k * m;
    if (!(k > 0)) continue;
    const f = refineBallistic(s.obs, cam, s.fit.tref, { p: s.fit.p, v: s.fit.v }, k, (p) => [(p[0] - s.fit.p[0]) / tie, (p[1] - s.fit.p[1]) / tie, (p[2] - s.fit.p[2]) / tie]);
    if (!f.p.every(Number.isFinite) || !f.v.every(Number.isFinite)) continue;
    const [, V] = propagate(f.p, f.v, t0 - s.fit.tref, k);
    const sp = Math.hypot(...V);
    if (Number.isFinite(sp)) { lo = Math.min(lo, sp); hi = Math.max(hi, sp); }
  }
  return { range: [lo, hi], rel: s0 > 0 ? Math.max(s0 - lo, hi - s0) / s0 : 0 };
}

/**
 * 球飛出畫面（上緣或兩側）又回來：前一段往後外推在間隔內出了畫面、後一段往前回推也在畫面外，
 * 間隔 ≤ bridgeGap 秒，兩段的觀測合起來用一條彈道擬合得好 → 合成一段（不是觸球）。
 */
function bridgeOutOfFrame(segs, cam, P) {
  const out = [];
  const outside = (s, t) => { const uv = project(cam, evalSegFit(s.fit, t).p); return !uv || uv[0] < -5 || uv[0] > P.width + 5 || uv[1] < -5 || uv[1] > P.height + 5; };
  for (const s of segs) {
    let done = false;
    // 往回找（最多 bridgeBack 段）：中間夾著的段若在「球在畫面外」的時段裡卻在畫面內，就不是球（同一時間只有一顆球），接起來時一併丟掉
    for (let back = 1; back <= Math.min(P.bridgeBack, out.length) && !done; back++) {
      const prev = out[out.length - back];
      const ta = prev.obs[prev.obs.length - 1].t, tb = s.obs[0].t, gap = tb - ta;
      if (!(gap > 0.08 && gap <= P.bridgeGap)) continue;
      const tm = (ta + tb) / 2;
      if (!(outside(prev, tm) || outside(s, tm))) continue;
      const obs = [...prev.obs, ...s.obs];
      const fit = fitSegment(obs, cam, P.k);
      if (!(fit && fit.rmsPx < 2.2 * P.pxSigma && maxRes(fit, obs) < 5 * P.pxSigma && plausible(fit, obs, cam) && outside({ fit }, tm))) continue;
      const between = out.slice(out.length - back + 1);
      if (!between.every(b => b.obs.every(o => outside({ fit }, o.t)))) continue;
      out.splice(out.length - back, back, { obs, fit, bridged: true });
      done = true;
    }
    if (!done) out.push(s);
  }
  return out;
}
function evalSegFit(fit, t) { const { P, V } = trajectory(fit.p, fit.v, fit.tref, [t], fit.k); return { p: P[0], v: V[0] }; }

// 加一點相對的對角正則化再求逆：某一段幾乎不受約束（奇異）時，數值誤差不會擴散到整條鏈的其他段
function regInverse(M) {
  const n = M.length;
  let mx = 0;
  for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(M[i][i]));
  const A = M.map((row, i) => row.map((v, j) => (i === j ? v + 1e-12 * mx + 1e-12 : v)));
  const inv = inverse(A);
  if (!inv || !inv.every(row => row.every(Number.isFinite))) return null;
  return inv;
}

function startPriorRes(s, p, v, pr, tS, P) {
  const [X] = propagate(p, v, tS - s.fit.tref, s.fit.k);
  const r = [];
  if (pr && pr.anchor) r.push((X[0] - pr.anchor[0]) / (pr.sigma || P.priorH), (X[1] - pr.anchor[1]) / (pr.sigma || P.priorH));
  else r.push(0, 0);
  r.push(X[2] > REACH_MAX ? (X[2] - REACH_MAX) / 0.1 : X[2] < 0 ? X[2] / 0.1 : 0);
  return r;
}
function endPriorRes(s, p, v, h, tLast, P) {
  if (h.kind === 'ground') {
    // 終點在地面：從最後一個觀測往後，z 降到球半徑的位置要在 0.5 秒內（以 z 在最後觀測後 0.1 s 的值近似）
    const [X, V] = propagate(p, v, tLast - s.fit.tref, s.fit.k);
    // 到地面的時間（拋物線近似）
    const a = -0.5 * G, b = V[2], c = X[2] - BALL_R;
    const disc = b * b - 4 * a * c;
    const tg = disc > 0 ? (-b - Math.sqrt(disc)) / (2 * a) : 1;
    return [Math.max(0, tg - 0.25) / 0.1, 0, 0];
  }
  const [X] = propagate(p, v, tLast - s.fit.tref, s.fit.k);
  return [(X[0] - h.anchor[0]) / P.priorH, (X[1] - h.anchor[1]) / P.priorH, X[2] > REACH_MAX ? (X[2] - REACH_MAX) / 0.1 : X[2] < 0 ? X[2] / 0.1 : 0];
}

function makeContact(c, playersAt) {
  const pl = playersAt(c.t) || [];
  let best = null;
  for (const p of pl) {
    const d = Math.hypot(p.x - c.p[0], p.y - c.p[1]);
    // 同側優先：觸球點離網超過 0.5 m 時，對面半場的球員不算
    if (Math.abs(c.p[0]) > 0.5 && Math.sign(p.x) !== Math.sign(c.p[0]) && Math.abs(p.x) > 0.3) continue;
    if (d <= 1.5 && c.p[2] > -0.2 && c.p[2] < REACH_MAX + 0.3 && (!best || d < best.d)) best = { p, d };
  }
  return { ...c, player: best ? best.p.id : null, playerTeam: best ? best.p.team : null, playerDist: best ? best.d : null };
}
function makeLanding(l) {
  return { ...l, in: Math.abs(l.p[0]) <= HALF_LEN && Math.abs(l.p[1]) <= HALF_WID };
}
function netCrossings(s, netH) {
  const out = [];
  const t0 = s.tStart, t1 = s.tEnd, n = Math.max(4, Math.ceil((t1 - t0) * 120));
  const ts = Array.from({ length: n + 1 }, (_, i) => t0 + (t1 - t0) * i / n);
  const { P } = trajectory(s.fit.p, s.fit.v, s.fit.tref, ts, s.fit.k);
  for (let i = 1; i <= n; i++) {
    if ((P[i - 1][0] < 0) === (P[i][0] < 0)) continue;
    const a = P[i - 1][0] / (P[i - 1][0] - P[i][0]);
    const y = P[i - 1][1] + a * (P[i][1] - P[i - 1][1]), z = P[i - 1][2] + a * (P[i][2] - P[i - 1][2]);
    // 過網高度：球的下緣減網頂。在標誌桿之間過網卻低於網頂（負值）物理上不可能（會打到網），
    // 表示這段的深度擬合錯了：輸出 null 並標 implausible，不夾成 0 也不輸出負數
    const cl = z - BALL_R - netH, outsideAntenna = Math.abs(y) > HALF_WID;
    const implausible = !outsideAntenna && cl < 0;
    out.push({ t: ts[i - 1] + a * (ts[i] - ts[i - 1]), y, z, clearance: implausible ? null : cl, implausible, outsideAntenna, toward: P[i][0] > 0 ? 'B' : 'A', segKey: s.key });
  }
  return out;
}
function publicSegment(s) {
  return {
    key: s.key, tStart: s.tStart, tEnd: s.tEnd, p: s.fit.p, v: s.fit.v, tref: s.fit.tref, k: s.fit.k,
    nObs: s.obs.length, rmsPx: s.rmsPx, confidence: s.confidence, cov: s.cov,
    sigmaPos: s.unc.sigmaPos, sigmaDepth: s.unc.sigmaDepth, relSpeed: s.unc.relSpeed, relSpeedNoPrior: s.unc.relSpeedNoPrior ?? null,
    speed0: s.unc.speed0, sigmaPosNoPrior: s.unc.sigmaPosNoPrior ?? null, prior: s.prior ? { start: s.prior.start?.playerId ?? null, end: s.prior.end?.kind ?? null } : null,
    obs: s.obs.map(o => ({ f: o.c.f, i: o.c.i, t: o.t, u: o.u, v: o.v, r: o.c.r ?? null, manual: o.c.manual })),
    manual: !!(s.manualSplit || s.manualMerge),
    entry: !!s.entry, bridged: !!s.bridged, relSpeedDrag: s.unc.relSpeedDrag, speedRangeK: s.unc.speedRangeK, depthDchi2: s.unc.depthDchi2 ?? null,
  };
}
function publicContact(c) {
  const conf = (s) => (s ? s.confidence : null);
  return { key: c.key, t: c.t, p: c.p, sigmaP: c.sigmaP, vIn: c.vIn, vOut: c.vOut, kind: c.kind, player: c.player, playerTeam: c.playerTeam, playerDist: c.playerDist, confIn: conf(c.segIn), confOut: conf(c.segOut), segIn: c.segIn ? c.segIn.key : null, segOut: c.segOut ? c.segOut.key : null, ...(c.kind === 'end' ? { nearFloor: !!c.nearFloor, landT: c.landT } : {}) };
}

/** 在擬合的段上取時刻 t 的狀態（給統計與 viewer）。 */
export function segmentState(seg, t) {
  const { P, V } = trajectory(seg.p, seg.v, seg.tref, [t], seg.k);
  return { p: P[0], v: V[0] };
}
