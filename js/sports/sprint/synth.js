// 短跑的合成跑者（示範與單元測試共用）。純函式，不碰 DOM。
// 世界座標（公尺）：X 沿跑道（跑的方向為 dir）、Y 往上、Z 往鏡頭（0＝標記所在的線）。針孔相機投影到畫面（像素，y 往下）。
// 給定每一次觸地的時刻、觸地時間與髖的速度曲線，產生兩隻腳（腳跟、腳尖）、膝、髖、肩、手、頭的關節點：
// 觸地期間腳在世界座標不動、騰空期間走平滑弧線（著地前有往下的速度，著地時刻在格與格之間也定義得清楚）。
import { rng } from '../shared/rng.js';

export const BODY = { thigh: 0.46, shin: 0.45, foot: 0.21, torso: 0.55, head: 0.24, upper: 0.30, fore: 0.28 };
// 這個合成跑者相當於多高的人：節段長度加總（踝–膝＋膝–髖＋髖–肩＋肩–鼻 ≈ 0.45＋0.46＋0.55＋0.27 m）÷ 一般人體比例 0.89
export const STATURE_M = 1.94;
const D2R = Math.PI / 180;
const smooth = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/**
 * o：{ mode: 'start'|'fly', fps, steps（觸地次數）, contact0, contact1（第一次與最後一次的觸地時間，秒）, flight0, flight1,
 *      vmax, tau（起跑的加速時間常數）, staticSec（起跑前靜止）, clearance（第一個動作到前腳離開起跑架）, rearOff（第一個動作到後腳離地）,
 *      camDist（鏡頭到標記線，公尺）, camX（鏡頭正對的位置）, yawDeg（鏡頭左右偏轉）, runnerZ（跑者偏離標記線，往鏡頭為正）,
 *      markers: [公尺…], noiseFrac（關節點雜訊 ÷ 身高像素）, swapFrac（左右標籤對調的影格比例）, seed, dir,
 *      liftContact（把第幾次觸地的腳抬高＝漏一步）, panAt（鏡頭在這個時刻開始平移）, panPx, towardCam（朝鏡頭跑：yaw 很大）, dropFrac, width, height, slow }
 * 回傳 { frames, markers: [{ x, y, m }], cam, truth: { contacts, start, splits, hipX(t), H }, width, height, fps, dir,
 *        project(X, Y, Z)（同一支鏡頭的針孔投影：世界公尺 → [畫面 x, y]，沒有雜訊與平移） }
 */
export function synthSprint(o = {}) {
  const mode = o.mode ?? 'start', fps = o.fps ?? 240, dir = o.dir ?? 1;
  const R = rng(o.seed ?? 3);
  const W = o.width ?? 1280, Hh = o.height ?? 720;
  const N = o.steps ?? 6;
  const c0 = o.contact0 ?? 0.20, c1 = o.contact1 ?? 0.12, f0 = o.flight0 ?? 0.05, f1 = o.flight1 ?? 0.11;
  const vmax = o.vmax ?? 9.5, tau = o.tau ?? 1.3;
  const t0 = mode === 'start' ? (o.staticSec ?? 1.0) : 0;
  const clearance = o.clearance ?? 0.38, rearOffDt = o.rearOff ?? 0.18;
  // ---- 髖的水平位置與高度（起跑：靜止 → 指數加速；途中：等速） ----
  const xStart = -0.55 * dir, vFly = o.vFly ?? 8.5, xFly0 = o.xFly0 ?? -2.6 * dir;
  const hipX = (t) => {
    if (mode === 'fly') return xFly0 + dir * vFly * t;
    const s0 = Math.max(0, t - t0);
    // accelRamp > 0：加速度不是一開始就跳到最大，而是在 r 秒內線性增加（第一輪審查第 5 項的情境；預設 0）
    const r = o.accelRamp ?? 0;
    const s = r > 0 ? Math.sqrt(2 * (s0 < r ? s0 ** 3 / (6 * r) : r * r / 6 + (r / 2) * (s0 - r) + (s0 - r) ** 2 / 2)) : s0;
    return xStart + dir * vmax * (s - tau * (1 - Math.exp(-s / tau)));
  };
  const hipV = (t) => (mode === 'fly' ? vFly : t < t0 ? 0 : Math.abs(hipX(t + 1e-4) - hipX(t - 1e-4)) / 2e-4);
  const hipY = (t) => (mode === 'fly' ? 0.95 : 0.56 + 0.38 * (1 - Math.exp(-Math.max(0, t - t0) / 0.55)));
  const trunkDeg = (t) => (mode === 'fly' ? 12 : 12 + 60 * Math.exp(-Math.max(0, t - t0) / 0.45));
  // ---- 觸地表 ----
  const contacts = [];
  const blockFront = { toe: -0.40 * dir, foot: 0 }, blockRear = { toe: -0.75 * dir, foot: 1 };
  let tFrontOff = null, tRearOff = null;
  let tt;
  if (mode === 'start') { tRearOff = t0 + rearOffDt; tFrontOff = t0 + clearance; tt = tFrontOff + (o.flight00 ?? 0.06); }
  else tt = o.firstTouch ?? 0.12;
  for (let k = 0; k < N; k++) {
    const u = N > 1 ? k / (N - 1) : 0;
    const c = c0 + (c1 - c0) * u, f = f0 + (f1 - f0) * u;
    const ahead = (mode === 'start' ? -0.02 + 0.22 * u : 0.28) * dir;
    const foot = mode === 'start' ? (k % 2 === 0 ? 1 : 0) : k % 2;
    contacts.push({ index: k + 1, foot, tTouch: tt, tOff: tt + c, toe: hipX(tt) + ahead, lifted: o.liftContact === k + 1 });
    tt += c + f;
  }
  const tEnd = (o.tailSec ?? 0.15) + contacts[N - 1].tOff;
  // 每隻腳的時間表：[{ kind: 'stance'|'block', t0, t1, toe }]
  const plan = [[], []];
  if (mode === 'start') { plan[0].push({ kind: 'block', t0: -1, t1: tFrontOff, toe: blockFront.toe }); plan[1].push({ kind: 'block', t0: -1, t1: tRearOff, toe: blockRear.toe }); }
  else { plan[1].push({ kind: 'stance', t0: -1, t1: 0.02, toe: hipX(0.02) - 0.55 * dir }); plan[0].push({ kind: 'stance', t0: -1, t1: -0.2, toe: hipX(-0.2) - 0.1 * dir }); }
  for (const c of contacts) plan[c.foot].push({ kind: 'stance', t0: c.tTouch, t1: c.tOff, toe: c.toe, lifted: c.lifted });
  plan[0].push({ kind: 'stance', t0: 1e9, t1: 1e9, toe: 0 }); plan[1].push({ kind: 'stance', t0: 1e9, t1: 1e9, toe: 0 });
  const footAt = (fi, t) => {
    const P = plan[fi];
    for (let j = 0; j < P.length - 1; j++) {
      const a = P[j], b = P[j + 1];
      if (t <= a.t1 && t >= a.t0) {
        if (a.kind === 'block') return { toe: [a.toe, 0.06], heel: [a.toe - dir * 0.17, 0.17], ground: true };
        if (a.lifted) return { toe: [a.toe, 0.09], heel: [a.toe - dir * BODY.foot, 0.13], ground: false };
        return { toe: [a.toe, 0], heel: [a.toe - dir * BODY.foot, 0.035], ground: true };
      }
      if (t > a.t1 && t < b.t0) {
        if (b.t0 > 1e8) { const dt = t - a.t1; const x = a.toe + dir * hipV(t) * 1.6 * dt; return { toe: [x, 0.25 * Math.min(1, dt / 0.1)], heel: [x - dir * BODY.foot, 0.3], ground: false }; }
        const u = (t - a.t1) / (b.t0 - a.t1);
        const x = a.toe + (b.toe - a.toe) * smooth(u);
        const hmax = (0.22 + 0.1 * Math.min(1, Math.abs(b.toe - a.toe) / 2)) * (o.swingScale ?? 1);
        const y0 = a.kind === 'block' ? 0.06 : 0;
        // landingCurv（0–1）：著地前的下降從「等速」（sin）漸漸變成「著地時垂直速度為 0」（sin²）（第一輪審查第 5 項的情境；預設 0）
        const sn = Math.sin(Math.PI * u), cv = o.landingCurv ?? 0;
        const y = (y0 * (1 - u)) + hmax * ((1 - cv) * sn + cv * sn * sn);
        return { toe: [x, y], heel: [x - dir * BODY.foot, y + 0.07 * Math.sin(Math.PI * u) + 0.035 * (1 - Math.sin(Math.PI * u))], ground: false };
      }
    }
    return { toe: [P[0].toe, 0], heel: [P[0].toe - dir * BODY.foot, 0.035], ground: true };
  };
  // ---- 相機 ----
  const camD = o.camDist ?? 8, camX = o.camX ?? 2.2 * dir, camY = o.camY ?? 1.0;
  const psi = (o.yawDeg ?? 0) * D2R;
  const f = (W / 2) / Math.tan(32.5 * D2R);
  const fwd = [Math.sin(psi), 0, -Math.cos(psi)], right = [Math.cos(psi), 0, Math.sin(psi)];
  const proj = (X, Y, Z) => {
    const d = [X - camX, Y - camY, Z - camD];
    const depth = d[0] * fwd[0] + d[2] * fwd[2];
    return [W / 2 + f * (d[0] * right[0] + d[2] * right[2]) / depth, Hh / 2 - f * d[1] / depth];
  };
  const runnerZ = o.runnerZ ?? 0;
  const markers = (o.markers ?? [0, 2.5, 5]).map(m => { const p = proj(m * dir, 0, 0); return { x: p[0], y: p[1], m }; });
  // ---- 逐格 ----
  const Hpx = f * 1.66 / camD;   // 腳踝到鼻子約 1.66 m（身高 1.80）
  const noise = (o.noiseFrac ?? 0.004) * Hpx;
  const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += R(); return (u - 3) * Math.SQRT2; };
  const frames = [], cam = [];
  const dt = 1 / fps;
  const kneeOf = (hip, ank) => {
    const dx = ank[0] - hip[0], dy = ank[1] - hip[1], d = Math.hypot(dx, dy), Lt = BODY.thigh, Ls = BODY.shin;
    if (d >= Lt + Ls - 1e-6) return [hip[0] + dx * Lt / (Lt + Ls), hip[1] + dy * Lt / (Lt + Ls)];
    const a = (Lt * Lt - Ls * Ls + d * d) / (2 * d), hgt = Math.sqrt(Math.max(0, Lt * Lt - a * a));
    const mx = hip[0] + a * dx / d, my = hip[1] + a * dy / d;
    const c1 = [mx + hgt * dy / d, my - hgt * dx / d], c2 = [mx - hgt * dy / d, my + hgt * dx / d];
    return (c1[0] - c2[0]) * dir > 0 ? c1 : c2;     // 膝在前
  };
  for (let k = 0; k * dt <= tEnd; k++) {
    const t = k * dt;
    const hx = hipX(t), hy = hipY(t), tr = trunkDeg(t) * D2R;
    const S = [hx + dir * BODY.torso * Math.sin(tr), hy + BODY.torso * Math.cos(tr)];
    const feet = [footAt(0, t), footAt(1, t)];
    const joints = feet.map(ft => { const ank = [ft.heel[0] + dir * 0.05, Math.max(ft.heel[1], ft.toe[1]) + 0.075]; return { ...ft, ank, knee: kneeOf([hx, hy], ank) }; });
    // 手臂：靜止時垂直撐地，跑起來後和對側的腿反向擺
    const swing = mode === 'start' && t < t0 ? null : Math.sin(2 * Math.PI * (t - t0) / Math.max(0.3, 2 * (c0 + f0)));
    const arm = (sgn) => {
      if (swing == null) { const wr = [S[0], 0.02]; return { el: [(S[0] + wr[0]) / 2 + dir * 0.03, (S[1] + wr[1]) / 2], wr }; }
      const a = sgn * swing * 0.9;
      const el = [S[0] + dir * BODY.upper * Math.sin(a), S[1] - BODY.upper * Math.cos(a)];
      const b = a + 1.4;
      return { el, wr: [el[0] + dir * BODY.fore * Math.sin(b), el[1] - BODY.fore * Math.cos(b)] };
    };
    const arms = [arm(1), arm(-1)];
    const head = [S[0] + dir * BODY.head * Math.sin(tr) * 0.8, S[1] + BODY.head * Math.max(0.5, Math.cos(tr))];
    const lm = Array.from({ length: 33 }, () => [0, 0, 0, 0.9]);
    const zf = [0.03 + runnerZ, -0.03 + runnerZ];   // 腳 0 靠鏡頭一點、腳 1 遠一點（都幾乎在標記線上）
    const zb = [0.06, -0.06];
    const pan = o.panAt != null && t >= o.panAt ? (o.panPx ?? 20) * Math.min(1, (t - o.panAt) / 0.2) : 0;
    const put = (i, X, Y, Z, vis = 0.92) => { const p = proj(X, Y, Z); lm[i] = [p[0] + gauss() * noise - pan, p[1] + gauss() * noise, -Z, vis]; };
    const side = (s) => ({ sh: 11 + s, el: 13 + s, wr: 15 + s, hip: 23 + s, kn: 25 + s, ank: 27 + s, heel: 29 + s, toe: 31 + s });
    // 朝鏡頭跑：肩、髖的左右兩側在畫面上水平分開（像從正面看）
    const wx = o.towardCam ? [0.19, 0.12] : [0, 0];
    for (const s of [0, 1]) {
      const I = side(s), j = joints[s], a = arms[s], z = zb[s] + runnerZ, sg = s ? -1 : 1;
      put(I.sh, S[0] + sg * wx[0], S[1], z); put(I.el, a.el[0] + sg * wx[0], a.el[1], z); put(I.wr, a.wr[0] + sg * wx[0], a.wr[1], z);
      put(I.hip, hx + sg * wx[1], hy, z); put(I.kn, j.knee[0], j.knee[1], zf[s]); put(I.ank, j.ank[0], j.ank[1], zf[s]);
      put(I.heel, j.heel[0], j.heel[1], zf[s]); put(I.toe, j.toe[0], j.toe[1], zf[s]);
    }
    put(0, head[0] + dir * 0.1, head[1], runnerZ); put(7, head[0] - dir * 0.02, head[1] + 0.02, runnerZ + 0.07); put(8, head[0] - dir * 0.02, head[1] + 0.02, runnerZ - 0.07, 0.6);
    for (const i of [1, 2, 3, 4, 5, 6, 9, 10]) put(i, head[0] + dir * 0.08, head[1] + 0.03, runnerZ);
    for (const [i, j] of [[17, 15], [19, 15], [21, 15], [18, 16], [20, 16], [22, 16]]) lm[i] = [lm[j][0], lm[j][1], lm[j][2], lm[j][3]];
    // 左右標籤隨機對調
    if (o.swapFrac && R() < o.swapFrac) for (const [a, b] of [[11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32], [7, 8]]) { const x = lm[a]; lm[a] = lm[b]; lm[b] = x; }
    const drop = o.dropFrac && R() < o.dropFrac;
    frames.push({ t, tv: t * (o.slow ?? 1), lm: drop ? null : lm, world: null });
    cam.push({ t, dx: -pan, dy: 0, n: 6, spread: 0.3 });
  }
  // ---- 真值 ----
  const splits = (o.markers ?? [0, 2.5, 5]).map(m => {
    let lo = 0, hi = tEnd + 5;
    if ((hipX(hi) - m * dir) * dir < 0) return { m, t: null };
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if ((hipX(mid) - m * dir) * dir < 0) lo = mid; else hi = mid; }
    return { m, tAbs: (lo + hi) / 2 };
  });
  const tRef = mode === 'start' ? t0 : splits[0]?.tAbs;
  for (const s of splits) s.t = s.tAbs != null && tRef != null ? s.tAbs - tRef : null;
  const truth = {
    contacts: contacts.map(c => {
      // 著地那一刻的小腿角（膝在踝的前方＝跑的方向為正）與軀幹角（往前傾為正），用世界座標算
      const ft = footAt(c.foot, c.tTouch), ank = [ft.heel[0] + dir * 0.05, Math.max(ft.heel[1], ft.toe[1]) + 0.075], kn = kneeOf([hipX(c.tTouch), hipY(c.tTouch)], ank);
      return { ...c, xM: c.toe * dir, shinDeg: Math.atan2((kn[0] - ank[0]) * dir, kn[1] - ank[1]) / D2R, trunkDeg: trunkDeg(c.tTouch) };
    }), H: Hpx,
    start: mode === 'start' ? { tFirstMove: t0, tRearOff, tFrontOff, clearanceSec: tFrontOff - t0, firstStepM: Math.abs(contacts[0].toe - blockFront.toe), vAtClear: hipV(tFrontOff) } : null,
    splits, hipX, hipV,
  };
  return { frames, markers, cam, truth, width: W, height: Hh, fps, dir, project: proj };
}

/** 示範資料：起跑，240 fps，6 步，3 個標記（0、2.5、5 m）。 */
export function demoSprint(o = {}) { return synthSprint({ mode: 'start', fps: 240, steps: 6, seed: 21, markers: [0, 2.5, 5], ...o }); }
