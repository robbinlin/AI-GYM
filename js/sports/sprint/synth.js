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
 * 非理想形狀（docs/sprint/SPEC_V2.md 11.1；每一個都是獨立的參數，預設 0＝關掉，關掉時輸出逐位不變；用到的亂數是另一條序列，不影響關節點雜訊）：
 *      landingCurv、accelRamp、swingScale（第一輪審查加的）
 *      heelRise（公尺，例 0.10：腳跟從不觸地、後半段再抬高這麼多）、footSlip（公尺，例 0.01：觸地期間腳滑動 ±這麼多）、
 *      kpCorr（秒，例 0.05：關節點雜訊改成一階自迴歸，這是時間常數；離散不變）、
 *      occlude（0–1：兩腿交叉時遠側腿可見度 0.3、雜訊 ×3；每次交叉有這個機率左右腿的標籤對調，而且遠側腿被拉到近側腿上）、
 *      blurLag（k：腳點落後 k × 腳速 × 快門時間；shutterSec 預設半格）、jitterT（格：時間戳抖動的標準差；另外掉 jitterT ÷ 5 的影格）、
 *      strideOsc（m/s，例 0.3：一步之內質心水平速度的起伏；上下起伏是它的 0.1 秒倍）、zDrift（每公尺往鏡頭偏多少公尺）、
 *      contactAsym（兩腳觸地時間的差 ÷ 平均，奇數步的腳比較長；步的時間不變）、
 *      flyDecel（每秒速度變化的比例，例 0.02；'fly' 才有作用）
 *    規格清單之外、照 docs/sprint/POSE_FEASIBILITY.md 的真實影片結果加的：
 *      toePeel（秒：真正離地前這麼久，腳尖關節點就開始離開地面——真實影片的離地平均早 25 毫秒）、
 *      kpBias（公尺，標準差：每次觸地腳的關節點整段偏一個固定量——真實影片的腳尖誤差約身高的 2–3 %）、rollDeg（鏡頭沒放平，度）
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
  const decel = o.flyDecel ?? 0, osc = o.strideOsc ?? 0;
  const hipBase = (t) => {
    if (mode === 'fly') return xFly0 + dir * vFly * (decel ? t + decel * t * t / 2 : t);
    const s0 = Math.max(0, t - t0);
    // accelRamp > 0：加速度不是一開始就跳到最大，而是在 r 秒內線性增加（第一輪審查第 5 項的情境；預設 0）
    const r = o.accelRamp ?? 0;
    const s = r > 0 ? Math.sqrt(2 * (s0 < r ? s0 ** 3 / (6 * r) : r * r / 6 + (r / 2) * (s0 - r) + (s0 - r) ** 2 / 2)) : s0;
    return xStart + dir * vmax * (s - tau * (1 - Math.exp(-s / tau)));
  };
  // strideOsc：速度在著地那一刻最快、觸地後半最慢；位移在每次著地時回到 0，所以著地點與步長的真值不變。[階段 0–1, 這一步的秒數]
  const phase = (t) => {
    const n = contacts.length;
    if (n < 2 || (mode === 'start' && t <= contacts[0].tTouch)) return null;
    let i = 0; while (i + 2 < n && contacts[i + 1].tTouch <= t) i++;
    const T = contacts[i + 1].tTouch - contacts[i].tTouch, u = (t - contacts[i].tTouch) / T;
    return [u - Math.floor(u), T];
  };
  const hipX = !osc ? hipBase : (t) => { const p = phase(t); return hipBase(t) + (p ? dir * osc * p[1] / (2 * Math.PI) * Math.sin(2 * Math.PI * p[0]) : 0); };
  const hipV = (t) => (mode === 'fly' && (decel || osc) ? Math.abs(hipX(t + 1e-4) - hipX(t - 1e-4)) / 2e-4 : mode === 'fly' ? vFly : t < t0 ? 0 : Math.abs(hipX(t + 1e-4) - hipX(t - 1e-4)) / 2e-4);
  const hipY0 = (t) => (mode === 'fly' ? 0.95 : 0.56 + 0.38 * (1 - Math.exp(-Math.max(0, t - t0) / 0.55)));
  const hipY = !osc ? hipY0 : (t) => { const p = phase(t); return hipY0(t) - (p ? 0.1 * osc * Math.cos(2 * Math.PI * (p[0] - 0.28)) * (mode === 'fly' ? 1 : smooth((t - contacts[0].tTouch) / 0.1)) : 0); };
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
    const c2 = c0 + (c1 - c0) * u, half = c2 * (o.contactAsym ?? 0) / 2 * (k % 2 ? -1 : 1);
    const c = c2 + half, f = f0 + (f1 - f0) * u - half;
    const ahead = (mode === 'start' ? -0.02 + 0.22 * u : 0.28) * dir;
    const foot = mode === 'start' ? (k % 2 === 0 ? 1 : 0) : k % 2;
    contacts.push({ index: k + 1, foot, tTouch: tt, tOff: tt + c, toe: hipBase(tt) + ahead, lifted: o.liftContact === k + 1 });
    tt += c + f;
  }
  const tEnd = (o.tailSec ?? 0.15) + contacts[N - 1].tOff;
  // 每隻腳的時間表：[{ kind: 'stance'|'block', t0, t1, toe }]
  const plan = [[], []];
  if (mode === 'start') { plan[0].push({ kind: 'block', t0: -1, t1: tFrontOff, toe: blockFront.toe }); plan[1].push({ kind: 'block', t0: -1, t1: tRearOff, toe: blockRear.toe }); }
  else { plan[1].push({ kind: 'stance', t0: -1, t1: 0.02, toe: hipX(0.02) - 0.55 * dir }); plan[0].push({ kind: 'stance', t0: -1, t1: -0.2, toe: hipX(-0.2) - 0.1 * dir }); }
  for (const c of contacts) plan[c.foot].push({ kind: 'stance', t0: c.tTouch, t1: c.tOff, toe: c.toe, lifted: c.lifted });
  plan[0].push({ kind: 'stance', t0: 1e9, t1: 1e9, toe: 0 }); plan[1].push({ kind: 'stance', t0: 1e9, t1: 1e9, toe: 0 });
  // 觸地期間的非理想形狀：slip＝這次觸地滑動的方向與大小、bias＝關節點整段的偏移（真值不含）
  const R2 = rng((o.seed ?? 3) + 7919);
  const gauss2 = () => { let u = 0; for (let i = 0; i < 6; i++) u += R2(); return (u - 3) * Math.SQRT2; };
  const heelUp = o.heelRise ?? 0, peel = o.toePeel ?? 0;
  const shaped = !!(heelUp || peel || o.footSlip || o.kpBias);
  if (shaped) for (const P of plan) for (const q of P) {
    const st = q.kind === 'stance' && !q.lifted;
    q.slip = st ? (o.footSlip ?? 0) * (R2() < 0.5 ? -1 : 1) : 0; q.bias = st ? (o.kpBias ?? 0) * gauss2() : 0;
    q.h0 = st && heelUp ? 0.04 : 0; q.h1 = st && heelUp ? 0.04 + heelUp : 0;
    q.py = st && peel ? 1.6 * peel : 0; q.px = st && peel ? 1.2 * peel * dir : 0;   // 提早離開地面：真正離地時腳尖已經抬高、前移這麼多
  }
  const biasAt = (fi, t) => {
    const P = plan[fi]; let j = 0; while (j + 1 < P.length && P[j + 1].t0 <= t) j++;
    const a = P[j], b = P[j + 1];
    return !b || t <= a.t1 || b.t0 > 1e8 ? a.bias : a.bias + (b.bias - a.bias) * smooth((t - a.t1) / (b.t0 - a.t1));
  };
  const heelOf = (toe, h) => [toe[0] - dir * Math.sqrt(Math.max(0, BODY.foot ** 2 - h * h)), toe[1] + h];
  /** 有非理想形狀時的腳；用不到的情形回傳 null（照原本的走）。 */
  const footShaped = (fi, t) => {
    const P = plan[fi];
    for (let j = 0; j < P.length - 1; j++) {
      const a = P[j], b = P[j + 1];
      if (t <= a.t1 && t >= a.t0) {
        if (a.kind === 'block' || a.lifted) return null;
        const T = Math.min(0.2, a.t1 - a.t0), u = Math.max(0, 1 - (a.t1 - t) / T), w = peel ? Math.max(0, 1 - (a.t1 - t) / peel) ** 2 : 0;
        const toe = [a.toe + a.slip * (2 * u - 1) + a.px * w, a.py * w];
        return { toe, heel: heelOf(toe, 0.035 + a.h0 + (a.h1 - a.h0) * smooth((u - 0.5) * 2)), ground: true };
      }
      if (t > a.t1 && t < b.t0 && b.t0 < 1e8) {
        const u = (t - a.t1) / (b.t0 - a.t1), x0 = a.toe + a.slip + a.px, x1 = b.toe - b.slip;
        const y0 = a.kind === 'block' ? 0.06 : a.py, sn = Math.sin(Math.PI * u), cv = o.landingCurv ?? 0;
        const hmax = (0.22 + 0.1 * Math.min(1, Math.abs(b.toe - a.toe) / 2)) * (o.swingScale ?? 1);
        const toe = [x0 + (x1 - x0) * smooth(u), y0 * (1 - u) + hmax * ((1 - cv) * sn + cv * sn * sn)];
        const e = (a.h1 + (b.h0 - a.h1) * smooth(u));
        return { toe, heel: heelOf(toe, Math.min(0.2, 0.035 + 0.035 * sn + e)), ground: false };
      }
    }
    return null;
  };
  const footAt = (fi, t) => {
    const g = shaped ? footShaped(fi, t) : null;
    if (g) return g;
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
  const roll = (o.rollDeg ?? 0) * D2R;
  const proj0 = (X, Y, Z) => {
    const d = [X - camX, Y - camY, Z - camD];
    const depth = d[0] * fwd[0] + d[2] * fwd[2];
    return [W / 2 + f * (d[0] * right[0] + d[2] * right[2]) / depth, Hh / 2 - f * d[1] / depth];
  };
  const proj = !roll ? proj0 : (X, Y, Z) => { const [x, y] = proj0(X, Y, Z), a = x - W / 2, b = y - Hh / 2; return [W / 2 + a * Math.cos(roll) - b * Math.sin(roll), Hh / 2 + a * Math.sin(roll) + b * Math.cos(roll)]; };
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
  const zDrift = o.zDrift ?? 0, occ = o.occlude ?? 0, lag = (o.blurLag ?? 0) * (o.shutterSec ?? 0.5 / fps);
  const rho = o.kpCorr ? Math.exp(-dt / o.kpCorr) : 0, ar = rho ? Array.from({ length: 33 }, () => [gauss2(), gauss2()]) : null;
  const FAR = [26, 28, 30, 32];   // 遠側腿（腳 1）的膝、踝、跟、尖
  let crossing = false, crossSwap = false;
  for (let k = 0; k * dt <= tEnd; k++) {
    const t = k * dt;
    const hx = hipX(t), hy = hipY(t), tr = trunkDeg(t) * D2R;
    const S = [hx + dir * BODY.torso * Math.sin(tr), hy + BODY.torso * Math.cos(tr)];
    const feet = [footAt(0, t), footAt(1, t)];
    if (lag) feet.forEach((ft, s) => { const a = footAt(s, t - 1e-4), b = footAt(s, t + 1e-4); for (const q of ['toe', 'heel']) for (const j of [0, 1]) ft[q][j] -= lag * (b[q][j] - a[q][j]) / 2e-4; });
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
    const cross = occ > 0 && Math.abs(joints[0].ank[0] - joints[1].ank[0]) < 0.2;
    if (cross && !crossing) crossSwap = R2() < occ;
    crossing = cross;
    const put = (i, X, Y, Z, vis = 0.92) => {
      if (zDrift) Z += zDrift * X * dir;
      const p = proj(X, Y, Z);
      let gx = gauss(), gy = gauss();
      if (ar) { const q = Math.sqrt(1 - rho * rho), A = ar[i]; A[0] = rho * A[0] + q * gx; A[1] = rho * A[1] + q * gy; gx = A[0]; gy = A[1]; }
      const m = cross && FAR.includes(i) ? 3 * noise : noise;
      lm[i] = [p[0] + gx * m - pan, p[1] + gy * m, -Z, cross && FAR.includes(i) ? 0.3 : vis];
    };
    const kb = (s) => (o.kpBias ? biasAt(s, t) : 0);
    const side = (s) => ({ sh: 11 + s, el: 13 + s, wr: 15 + s, hip: 23 + s, kn: 25 + s, ank: 27 + s, heel: 29 + s, toe: 31 + s });
    // 朝鏡頭跑：肩、髖的左右兩側在畫面上水平分開（像從正面看）
    const wx = o.towardCam ? [0.19, 0.12] : [0, 0];
    for (const s of [0, 1]) {
      const I = side(s), j = joints[s], a = arms[s], z = zb[s] + runnerZ, sg = s ? -1 : 1;
      put(I.sh, S[0] + sg * wx[0], S[1], z); put(I.el, a.el[0] + sg * wx[0], a.el[1], z); put(I.wr, a.wr[0] + sg * wx[0], a.wr[1], z);
      put(I.hip, hx + sg * wx[1], hy, z); put(I.kn, j.knee[0], j.knee[1], zf[s]); put(I.ank, j.ank[0] + kb(s), j.ank[1], zf[s]);
      put(I.heel, j.heel[0] + kb(s), j.heel[1], zf[s]); put(I.toe, j.toe[0] + kb(s), j.toe[1], zf[s]);
    }
    put(0, head[0] + dir * 0.1, head[1], runnerZ); put(7, head[0] - dir * 0.02, head[1] + 0.02, runnerZ + 0.07); put(8, head[0] - dir * 0.02, head[1] + 0.02, runnerZ - 0.07, 0.6);
    for (const i of [1, 2, 3, 4, 5, 6, 9, 10]) put(i, head[0] + dir * 0.08, head[1] + 0.03, runnerZ);
    for (const [i, j] of [[17, 15], [19, 15], [21, 15], [18, 16], [20, 16], [22, 16]]) lm[i] = [lm[j][0], lm[j][1], lm[j][2], lm[j][3]];
    if (cross && crossSwap) for (const b of FAR) { const near = lm[b - 1], far = lm[b].map((v, q) => (q < 2 ? 0.4 * v + 0.6 * near[q] : v)); lm[b - 1] = far; lm[b] = near; }
    // 左右標籤隨機對調
    if (o.swapFrac && R() < o.swapFrac) for (const [a, b] of [[11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32], [7, 8]]) { const x = lm[a]; lm[a] = lm[b]; lm[b] = x; }
    const drop = o.dropFrac && R() < o.dropFrac;
    frames.push({ t, tv: t * (o.slow ?? 1), lm: drop ? null : lm, world: null });
    cam.push({ t, dx: -pan, dy: 0, n: 6, spread: 0.3 });
  }
  if (o.jitterT) {
    // 時間戳是「記錄的時刻」：和畫面真正的時刻差一點；另外掉幾格（影格清單裡直接沒有）
    for (const f of frames) { const d = gauss2() * o.jitterT * dt; f.t += Math.max(-0.45 * dt, Math.min(0.45 * dt, d)); f.tv = f.t * (o.slow ?? 1); }
    const keep = frames.map((_, i) => i === 0 || i === frames.length - 1 || R2() >= o.jitterT / 5);
    for (const a of [frames, cam]) a.splice(0, a.length, ...a.filter((_, i) => keep[i]));
    cam.forEach((c, i) => { c.t = frames[i].t; });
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
    /** 任何時刻的 2D 角度真值（度；鏡頭正對時側面看到的）：foot 是 0｜1。 */
    anglesAt: (t, foot) => {
      const ft = footAt(foot, t), hp = [hipX(t), hipY(t)], ank = [ft.heel[0] + dir * 0.05, Math.max(ft.heel[1], ft.toe[1]) + 0.075], kn = kneeOf(hp, ank);
      const thigh = Math.atan2((kn[0] - hp[0]) * dir, hp[1] - kn[1]) / D2R, shank = Math.atan2((kn[0] - ank[0]) * dir, kn[1] - ank[1]) / D2R, trunk = trunkDeg(t);
      return { trunk, thigh, shank, knee: 180 - Math.abs(thigh + shank), hip: 180 - Math.abs(thigh + trunk) };
    },
  };
  return { frames, markers, cam, truth, width: W, height: Hh, fps, dir, project: proj };
}

/** 示範資料：起跑，240 fps，6 步，3 個標記（0、2.5、5 m）。 */
export function demoSprint(o = {}) { return synthSprint({ mode: 'start', fps: 240, steps: 6, seed: 21, markers: [0, 2.5, 5], ...o }); }
