// 各動作的合成資料：槓鈴軌跡（解析式，事件與峰值由參數指定）＋對應的簡化側面骨架。示範與單元測試共用。
// 不是真人影片，也不是真的力學模型：骨架只是讓角度、可見度、面向這些輸入有已知答案，槓鈴路徑另外指定。
// 座標：身體座標 x 往選手面對的方向為正、y 向上（公尺，地面為 0）；畫面座標由 toPx 換算（選手面向畫面右方，右側靠近鏡頭）。

const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;
const mj = p => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * p * (10 - 15 * p + 6 * p * p));
const mjV = p => (p <= 0 || p >= 1 ? 0 : 30 * p * p * (1 - p) * (1 - p));
const smooth = u => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

export const BODY = { shank: 0.43, thigh: 0.44, trunk: 0.52, neck: 0.20, ankleH: 0.08, footBack: 0.06, footFwd: 0.19, arm: 0.70 };

/** 可重現的亂數：uniform() 在 [-0.5, 0.5)，gauss() 是標準常態。 */
export function makeRng(seed = 1) {
  let s = seed >>> 0;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  return { uniform: () => u() - 0.5, gauss: () => { const a = Math.max(1e-12, u()), b = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); } };
}

// ---------- 速度關鍵格 → 位置（解析式） ----------
// 每一段的形狀 S(u)（u 在 0..1），速度 v = v0 + (v1 − v0)·S(u)；I(u) = ∫S 給位置。
const SHAPES = {
  smooth: { S: u => u * u * (3 - 2 * u), I: u => u ** 3 - u ** 4 / 2, dS0: 0, dS1: 0 },
  in: { S: u => u * u, I: u => u ** 3 / 3, dS0: 0, dS1: 2 },
  out: { S: u => 1 - (1 - u) ** 2, I: u => u * u - u ** 3 / 3, dS0: 2, dS1: 0 },
  lin: { S: u => u, I: u => u * u / 2, dS0: 1, dS1: 1 },
};
/**
 * keys：[{ t, v, shape? }]（shape 是「到這一格為止」那一段的形狀，第一格不用）。p0：第一格的位置。
 * 回傳 { pos(t), vel(t), acc(t), at: [每一格的位置] }；第一格之前與最後一格之後速度為該格的值（通常是 0）。
 */
export function velocityPath(keys, p0 = 0) {
  const at = [p0];
  for (let i = 1; i < keys.length; i++) { const a = keys[i - 1], b = keys[i], T = b.t - a.t; at.push(at[i - 1] + T * (a.v + (b.v - a.v) * SHAPES[b.shape || 'smooth'].I(1))); }
  const seg = (t) => { let i = 1; while (i < keys.length - 1 && t > keys[i].t) i++; return i; };
  const pos = (t) => {
    if (t <= keys[0].t) return at[0] + (t - keys[0].t) * keys[0].v;
    const L = keys.length - 1;
    if (t >= keys[L].t) return at[L] + (t - keys[L].t) * keys[L].v;
    const i = seg(t), a = keys[i - 1], b = keys[i], T = b.t - a.t, u = (t - a.t) / T;
    return at[i - 1] + T * (a.v * u + (b.v - a.v) * SHAPES[b.shape || 'smooth'].I(u));
  };
  const vel = (t) => {
    if (t <= keys[0].t) return keys[0].v;
    const L = keys.length - 1;
    if (t >= keys[L].t) return keys[L].v;
    const i = seg(t), a = keys[i - 1], b = keys[i], u = (t - a.t) / (b.t - a.t);
    return a.v + (b.v - a.v) * SHAPES[b.shape || 'smooth'].S(u);
  };
  return { pos, vel, at };
}

/** 位置關鍵格（平滑步階）：[{ t, v }] → f(t)。第一格之前、最後一格之後維持端點的值。 */
export function keyed(keys) {
  return (t) => {
    if (t <= keys[0].t) return keys[0].v;
    for (let i = 1; i < keys.length; i++) if (t <= keys[i].t) { const a = keys[i - 1], b = keys[i]; return a.v + (b.v - a.v) * smooth((t - a.t) / (b.t - a.t)); }
    return keys[keys.length - 1].v;
  };
}

// ---------- 骨架 ----------
/** 由小腿傾角 shin、膝角 knee、髖角 hip（度）算出踝、膝、髖、肩（身體座標）。trunk = 軀幹前傾角。 */
export function legsAndTrunk({ shin, knee, hip, ankleX = 0 }) {
  const th = 180 - knee - shin;     // 大腿偏離鉛直（膝在髖前方為正）
  const lean = 180 - hip - th;      // 軀幹前傾
  const ankle = [ankleX, BODY.ankleH];
  const kn = [ankle[0] + BODY.shank * Math.sin(rad(shin)), ankle[1] + BODY.shank * Math.cos(rad(shin))];
  const hp = [kn[0] - BODY.thigh * Math.sin(rad(th)), kn[1] + BODY.thigh * Math.cos(rad(th))];
  const sh = [hp[0] + BODY.trunk * Math.sin(rad(lean)), hp[1] + BODY.trunk * Math.cos(rad(lean))];
  return { ankle, knee: kn, hip: hp, sh, lean, thighFromVertical: th };
}

/** 肩到腕之間放一個手肘，使肩–肘–腕夾角正好是 elbowDeg（等腰三角形；手肘放在 side 指定的那一側）。 */
export function placeElbow(sh, wr, elbowDeg, side = -1) {
  const dx = wr[0] - sh[0], dy = wr[1] - sh[1], d = Math.hypot(dx, dy) || 1e-6;
  const mx = (sh[0] + wr[0]) / 2, my = (sh[1] + wr[1]) / 2;
  const off = elbowDeg >= 179.9 ? 0 : (d / 2) / Math.tan(rad(elbowDeg) / 2);
  const nx = -dy / d, ny = dx / d;
  return [mx + side * nx * off, my + side * ny * off];
}

function headFrom(sh, lean) { const nose = [sh[0] + BODY.neck * Math.sin(rad(lean * 0.55)) + 0.09, sh[1] + BODY.neck * Math.cos(rad(lean * 0.55)) - 0.02]; return { nose, ear: [nose[0] - 0.10, nose[1] + 0.01] }; }

/**
 * 身體座標的關節 → 33 點的姿勢影格（畫面像素）。近側（右）可見度 0.96，遠側往右下偏 5 px、可見度 0.55。
 * vis：{ 關節名: 可見度 } 覆蓋近側的可見度（例如 { knee: 0.2 }）。
 */
function poseFrame(p, toPx, rng, vis = {}) {
  const lm = new Array(33).fill(null).map(() => [0, 0, 0, 0]);
  const world = new Array(33).fill(null).map(() => [0, 0, 0]);
  const hipMid = p.hip;
  const set = (idx, pt, z, near, v) => {
    const j = [rng.uniform() * 1.2, rng.uniform() * 1.2];
    const q = toPx(pt);
    lm[idx] = [q[0] + (near ? j[0] : j[0] + 5), q[1] + (near ? j[1] : j[1] - 4), near ? -0.1 : 0.1, v ?? (near ? 0.96 : 0.55)];
    world[idx] = [pt[0] - hipMid[0], -(pt[1] - hipMid[1]), z];
  };
  const pairs = [[12, 11, 'sh', 0.19], [14, 13, 'elbow', 0.30], [16, 15, 'wrist', 0.36], [24, 23, 'hip', 0.13], [26, 25, 'knee', 0.17], [28, 27, 'ankle', 0.16], [30, 29, 'heel', 0.15], [32, 31, 'toe', 0.19], [8, 7, 'ear', 0.08]];
  for (const [r, l, key, z] of pairs) { set(r, p[key], -z, true, vis[key]); set(l, p[key], z, false, vis[key] != null ? Math.min(0.55, vis[key]) : undefined); }
  set(0, p.nose, 0, true);
  for (const k of [1, 2, 3, 4, 5, 6, 9, 10]) { lm[k] = [lm[0][0] - 4, lm[0][1] - 4, 0, 0.9]; world[k] = [world[0][0] - 0.02, world[0][1] - 0.02, 0]; }
  for (const k of [17, 18, 19, 20, 21, 22]) { const w = k % 2 ? 15 : 16; lm[k] = lm[w].slice(); world[k] = world[w].slice(); }
  return { lm, world };
}

/** 共同的取樣：每格呼叫 bodyAt(t) → { joints, bar:[x,y], vis? }，產生 raw（格式同真實分析）。 */
function sampleRaw({ fps, duration, W, H, pxPerM, originX, floorY, bodyAt, plateM = 0.45, noisePx = 0.5, seed = 7, exercise, heightM = 1.75, loadKg = 0, lost = null, lostMode = 'lost', poseless = false }) {
  const toPx = (pt) => [originX + pt[0] * pxPerM, floorY - pt[1] * pxPerM];
  const rng = makeRng(seed);
  const frames = [], samples = [];
  const n = Math.round(duration * fps);
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    const b = bodyAt(t);
    if (poseless) frames.push({ t, lm: null, world: null });
    else { const pf = poseFrame(b.joints, toPx, rng, b.vis || {}); frames.push({ t, lm: pf.lm, world: pf.world }); }
    const q = toPx(b.bar);
    const gone = lost && lost(t);
    samples.push(gone ? { t, x: NaN, y: NaN, conf: 0, found: false, mode: lostMode } : { t, x: q[0] + rng.gauss() * noisePx, y: q[1] + rng.gauss() * noisePx, conf: 0.97, found: true, mode: 'rim' });
  }
  return {
    source: 'demo', width: W, height: H, fps, frames,
    bar: { r: (plateM / 2) * pxPerM, scaleR: (plateM / 2) * pxPerM, samples },
    settings: { exercise, plateM, loadKg, heightM },
    demo: { pxPerM, floorY, originX },
  };
}

// =====================================================================
// 硬舉
// =====================================================================
/**
 * reps：[{ up, down, top, floor, hipShoot(0–1), barFwd(m，起槓時槓鈴在足中前方), drift(m), hitch(bool), lockDeficit(0–1), lean(°，鎖定時軀幹角，負＝後仰) }]
 * 回傳 { raw, truth: [{ tStart, tEnd, mv, pv, rom, tLift, hipStart, kneeStart, trunkStart, barVsFootStartCm, hipLead, barDriftCm, lockHip, lockKnee, lockLean, hitch }] }
 */
export function makeDeadliftRaw(opts = {}) {
  const fps = opts.fps ?? 30, W = opts.width ?? 540, H = opts.height ?? 720;
  const plateM = 0.45, rPx = opts.rPx ?? 40, pxPerM = 2 * rPx / plateM;
  const R = plateM / 2;
  const reps = opts.reps ?? DEADLIFT_DEMO;
  const midFoot = (BODY.footFwd - BODY.footBack) / 2;
  const legs = (e) => ({ shin: 14 * (1 - e), th: 65 * (1 - e) });
  const hipAt = (e) => { const L = legs(e); const knee = 180 - L.shin - L.th; return legsAndTrunk({ shin: L.shin, knee, hip: 180 }); };
  // 時間表
  let t = opts.lead ?? 1.0;
  const plan = [];
  for (const r of reps) {
    const eTop = 1 - (r.lockDeficit ?? 0);
    const g = hipAt(eTop);
    const lean = r.lean ?? 0;
    const shTopY = g.hip[1] + BODY.trunk * Math.cos(rad(lean));
    const rom = shTopY - BODY.arm - R;
    const p = { ...r, eTop, rom, t0: t };
    p.t1 = t + r.up; p.t2 = p.t1 + (r.top ?? 0.5); p.t3 = p.t2 + (r.down ?? 1.2); p.t4 = p.t3 + (r.floor ?? 0.8);
    plan.push(p); t = p.t4;
  }
  const duration = t + 0.3;
  // 一下之內：上升進度 p(t)（0–1，可含中途停住）。速度剖面：槓鈴離地時就有加速度（不是 min-jerk 那種慢慢起步），
  // 過膝附近速度略降，之後加速到峰值，最後減速停住。進度和速度都是解析式。
  const profile = (hitch) => {
    const K = hitch
      ? [{ t: 0, v: 0 }, { t: 0.20, v: 0.6, shape: 'out' }, { t: 0.38, v: 0, shape: 'in' }, { t: 0.44, v: -0.25, shape: 'lin' }, { t: 0.50, v: 0, shape: 'lin' }, { t: 0.75, v: 1, shape: 'out' }, { t: 1, v: 0, shape: 'in' }]
      : [{ t: 0, v: 0 }, { t: 0.25, v: 0.55, shape: 'out' }, { t: 0.45, v: 0.50 }, { t: 0.75, v: 1 }, { t: 1, v: 0, shape: 'in' }];
    const unit = velocityPath(K, 0);
    const P1 = unit.pos(1);
    return { pos: u => unit.pos(Math.max(0, Math.min(1, u))) / P1, vel: u => unit.vel(Math.max(0, Math.min(1, u))) / P1 };
  };
  for (const r of plan) r.prof = profile(!!r.hitch);
  const upProgress = (r, tt) => r.prof.pos((tt - r.t0) / r.up);
  const stateAt = (tt) => {
    for (const r of plan) {
      if (tt < r.t0) return { r, p: 0, e: 0, phase: 'floor', lean: null };
      if (tt < r.t1) {
        const p = upProgress(r, tt);
        // 髖先起：腿伸得比槓鈴上升快（前 80% 的行程）
        const lead = p < 0.8 ? (r.hipShoot ?? 0) * 0.45 * Math.sin(Math.PI * p / 0.8) : 0;
        return { r, p, e: Math.min(r.eTop, Math.max(0, (p + lead) * r.eTop)), phase: 'up' };
      }
      if (tt < r.t2) return { r, p: 1, e: r.eTop, phase: 'top' };
      if (tt < r.t3) { const p = 1 - mj((tt - r.t2) / (r.t3 - r.t2)); return { r, p, e: r.eTop * p, phase: 'down' }; }
      if (tt < r.t4) return { r, p: 0, e: 0, phase: 'floor' };
    }
    const r = plan[plan.length - 1];
    return { r, p: 0, e: 0, phase: 'floor' };
  };
  const bodyAt = (tt) => {
    const { r, p, e } = stateAt(tt);
    const L = legs(e);
    const knee = 180 - L.shin - L.th;
    const bar = [midFoot + (r.barFwd ?? 0.02) + (r.drift ?? 0) * Math.sin(Math.PI * Math.min(1, Math.max(0, p))) * (tt >= r.t0 && tt < r.t1 ? 1 : 0), R + p * r.rom];
    // 軀幹：肩膀高度 = 槓鈴高度 + 手臂長，反推前傾角（到頂時用指定的鎖定角）
    const base = legsAndTrunk({ shin: L.shin, knee, hip: 180 });
    const shY = bar[1] + BODY.arm;
    let lean = deg(Math.acos(Math.max(-1, Math.min(1, (shY - base.hip[1]) / BODY.trunk))));
    if (p >= 0.999) lean = r.lean ?? 0; else if (shY - base.hip[1] >= BODY.trunk) lean = 0;
    const hipAng = 180 - L.th - lean;
    const g = legsAndTrunk({ shin: L.shin, knee, hip: hipAng });
    const wrist = [bar[0], bar[1]];
    const elbow = placeElbow(g.sh, wrist, 178, -1);
    const hd = headFrom(g.sh, lean);
    return { joints: { ankle: g.ankle, knee: g.knee, hip: g.hip, sh: g.sh, elbow, wrist, heel: [-BODY.footBack, 0.02], toe: [BODY.footFwd, 0.01], ...hd }, bar, angles: { knee, hip: hipAng, trunk: lean } };
  };
  const raw = sampleRaw({ fps, duration, W, H, pxPerM, originX: W * 0.42, floorY: H - 60, bodyAt, plateM, noisePx: opts.noisePx ?? 0.5, seed: opts.seed ?? 11, exercise: 'deadlift', loadKg: opts.loadKg ?? 140, heightM: 1.75, poseless: opts.poseless, lost: opts.lost });
  // 真值（解析式，細格）
  const truth = plan.map((r) => {
    const ang0 = bodyAt(r.t0).angles, j0 = bodyAt(r.t0).joints;
    const dtf = 1 / 2000;
    let tLift = r.t0; for (let tt = r.t0; tt < r.t1; tt += dtf) if (bodyAt(tt).bar[1] - R > 0.01) { tLift = tt; break; }
    let pv = 0; for (let tt = r.t0; tt < r.t1; tt += dtf) { const v = (bodyAt(tt + dtf).bar[1] - bodyAt(tt).bar[1]) / dtf; if (v > pv) pv = v; }
    const hip = tt => bodyAt(tt).joints.hip[1], sh = tt => bodyAt(tt).joints.sh[1];
    const tq = r.t0 + 0.4 * r.up;
    const hipFrac = (hip(tq) - hip(r.t0)) / (hip(r.t1) - hip(r.t0)), shFrac = (sh(tq) - sh(r.t0)) / (sh(r.t1) - sh(r.t0));
    let drift = -Infinity; for (let tt = r.t0; tt < r.t1; tt += dtf) { const d = bodyAt(tt).bar[0] - bodyAt(r.t0).bar[0]; if (d > drift) drift = d; }
    const top = bodyAt(r.t1 + 0.05).angles;
    return { tStart: r.t0, tEnd: r.t1, rom: r.rom, mv: r.rom / r.up, pv, tLift, hipStart: ang0.hip, kneeStart: ang0.knee, trunkStart: ang0.trunk, barVsFootStartCm: (bodyAt(r.t0).bar[0] - (j0.heel[0] + j0.toe[0]) / 2) * 100, hipLead: hipFrac - shFrac, barDriftCm: drift * 100, lockHip: top.hip, lockKnee: top.knee, lockLean: top.trunk, hitch: !!r.hitch };
  });
  return { raw, truth };
}

export const DEADLIFT_DEMO = [
  { up: 1.05, down: 1.3, top: 0.6, floor: 1.0, hipShoot: 0.0, barFwd: 0.02, drift: 0.01 },
  { up: 1.15, down: 1.3, top: 0.6, floor: 1.0, hipShoot: 0.1, barFwd: 0.02, drift: 0.015 },
  { up: 1.30, down: 1.3, top: 0.6, floor: 1.0, hipShoot: 0.9, barFwd: 0.03, drift: 0.08 },
  { up: 1.55, down: 1.3, top: 0.6, floor: 1.0, hipShoot: 1.0, barFwd: 0.03, drift: 0.09 },
  { up: 2.10, down: 1.4, top: 0.6, floor: 1.0, hipShoot: 0.6, barFwd: 0.03, drift: 0.04, hitch: true },
];

// =====================================================================
// 臥推
// =====================================================================
/**
 * reps：[{ down, pause, up, rom, xBottom(m，最低點往腳的方向), bounce(bool) }]
 * 槓鈴從架上（頭的那一端）出槓、橫移到肩膀上方，做完再回槓。
 * 回傳 { raw, truth: { reps: [{ tStart, tEnd, mv, rom, pauseSec, dxUpCm, bounce }], headSign } }
 */
export function makeBenchRaw(opts = {}) {
  const fps = opts.fps ?? 30, W = opts.width ?? 720, H = opts.height ?? 540;
  const plateM = 0.45, rPx = opts.rPx ?? 40, pxPerM = 2 * rPx / plateM;
  const reps = opts.reps ?? BENCH_DEMO;
  const shoulder = [0, 0.50], chestY = 0.62, rackX = -0.14;
  // 槓鈴 x：正＝往腳的方向（選手頭朝畫面左邊，所以「往頭的方向」是 x 變小）
  const L0 = opts.lead ?? 0.8;
  const top1 = chestY + (reps[0].rom ?? 0.42), rackY = top1 + 0.03;
  const keysY = [{ t: 0, v: rackY }, { t: L0, v: rackY }, { t: L0 + 0.3, v: rackY + 0.03 }, { t: L0 + 1.0, v: rackY + 0.03 }, { t: L0 + 1.5, v: top1 }];
  const keysX = [{ t: 0, v: rackX }, { t: L0 + 0.3, v: rackX }, { t: L0 + 1.0, v: 0 }];
  let t = L0 + 1.5;
  const truthReps = [];
  const segs = [];
  for (const r of reps) {
    const bottom = chestY + (r.chestDy ?? 0);
    const top = bottom + (r.rom ?? 0.42);
    const tb = t + r.down, tu = tb + (r.bounce ? 0 : (r.pause ?? 0.2)), te = tu + r.up;
    const s = { t0: t, tb, tu, te, top, bottom, xb: r.xBottom ?? 0.06, bounce: !!r.bounce };
    if (s.bounce) {
      // 碰胸反彈：下放到底不停，速度在 0.16 秒內反轉
      const rom = top - bottom, vp = 2 * rom / r.down, vu = 2 * rom / r.up;
      s.path = velocityPath([{ t: s.t0, v: 0 }, { t: tb - 0.08, v: -vp, shape: 'smooth' }, { t: tb, v: 0, shape: 'lin' }, { t: tb + 0.08, v: vu, shape: 'lin' }, { t: te, v: 0, shape: 'smooth' }], top);
    }
    else {
      // 下放到胸口時是等減速停住、推起時一開始就有加速度（不是 min-jerk 那種慢慢起步）
      const rom = top - bottom, d = r.down, u = r.up;
      const vp = rom / (0.5667 * d), vu = rom / (0.5583 * u);
      s.dn = velocityPath([{ t: s.t0, v: 0 }, { t: s.t0 + 0.6 * d, v: -vp, shape: 'smooth' }, { t: tb, v: 0, shape: 'in' }], top);
      s.upP = velocityPath([{ t: tu, v: 0 }, { t: tu + 0.35 * u, v: vu, shape: 'out' }, { t: te, v: 0, shape: 'smooth' }], bottom);
    }
    segs.push(s);
    t = te + (r.rest ?? 0.6);
  }
  const last = segs[segs.length - 1];
  // 回槓：往上 6 cm、橫移回架子、放到掛鉤上（比頂端高 3 cm）
  const tRack0 = t, tRack1 = tRack0 + 0.3, tRack2 = tRack1 + 0.7, tRack3 = tRack2 + 0.4;
  const duration = tRack3 + 0.6;
  const yRack = keyed([{ t: tRack0, v: last.top }, { t: tRack1, v: last.top + 0.06 }, { t: tRack2, v: last.top + 0.06 }, { t: tRack3, v: last.top + 0.03 }]);
  const xRack = keyed([{ t: tRack1, v: 0 }, { t: tRack2, v: rackX }]);
  const yPre = keyed(keysY), xPre = keyed(keysX);
  const yAt = (tt) => {
    if (tt < segs[0].t0) return yPre(tt);
    for (const s of segs) {
      if (tt < s.t0) return s.top;   // 兩下之間在頂端
      if (tt <= s.te) {
        if (s.bounce) return s.path.pos(tt);
        if (tt < s.tb) return s.dn.pos(tt);
        if (tt < s.tu) return s.bottom;
        return s.upP.pos(tt);
      }
    }
    return yRack(tt);
  };
  const xAt = (tt) => {
    if (tt < segs[0].t0) return xPre(tt);
    for (const s of segs) {
      if (tt < s.t0) return 0;
      if (tt <= s.te) {
        const y = yAt(tt), f = Math.max(0, Math.min(1, (s.top - y) / (s.top - s.bottom)));
        // 下放時直線往腳的方向，推起時多往頭的方向回去（J 形）
        return tt <= s.tb ? s.xb * f : s.xb * f ** 1.6;
      }
    }
    return xRack(tt);
  };
  const elbowDeg = (y) => 80 + 92 * Math.max(0, Math.min(1, (y - chestY) / 0.42));
  const bodyAt = (tt) => {
    const bar = [xAt(tt), yAt(tt)];
    const sh = shoulder, wrist = [bar[0] + 0.0, bar[1] - 0.02];
    const elbow = placeElbow(sh, wrist, Math.min(178, elbowDeg(bar[1])), 1);
    const hip = [0.50, 0.50], knee = [0.92, 0.52], ankle = [1.02, 0.08];
    const joints = { sh, elbow, wrist, hip, knee, ankle, heel: [0.97, 0.03], toe: [1.20, 0.05], nose: [-0.22, 0.60], ear: [-0.18, 0.56] };
    return { joints, bar, vis: opts.elbowVis != null ? { elbow: opts.elbowVis } : {} };
  };
  const raw = sampleRaw({ fps, duration, W, H, pxPerM, originX: W * 0.35, floorY: H - 40, bodyAt, plateM, noisePx: opts.noisePx ?? 0.5, seed: opts.seed ?? 21, exercise: 'bench', loadKg: opts.loadKg ?? 80, heightM: 1.75, poseless: opts.poseless });
  // 真值
  const dtf = 1 / 2000;
  for (const s of segs) {
    const vAt = (tt) => (yAt(tt + dtf) - yAt(tt - dtf)) / (2 * dtf);
    // 胸口停頓：最低點附近 |vy| < 0.03 的連續時間（和程式同一個定義，用解析式算）
    // 胸口停頓：槓鈴靜止在胸口的時間（反彈＝0）
    const pauseSec = s.tu - s.tb;
    const tStart = s.bounce ? s.tb : s.tu;
    truthReps.push({ tStart, tEnd: s.te, rom: s.top - s.bottom, mv: (s.top - s.bottom) / (s.te - tStart), pauseSec, dxUpCm: -(xAt(s.te) - xAt(tStart)) * 100, bounce: s.bounce, xBottomCm: s.xb * 100 });
  }
  return { raw, truth: { reps: truthReps, headSign: -1, rackX } };
}

export const BENCH_DEMO = [
  { down: 1.1, pause: 0.45, up: 0.85, rom: 0.42, xBottom: 0.06 },
  { down: 1.1, pause: 0.40, up: 0.95, rom: 0.42, xBottom: 0.06 },
  { down: 1.0, pause: 0.30, up: 1.10, rom: 0.42, xBottom: 0.07 },
  { down: 1.0, pause: 0.30, up: 1.30, rom: 0.41, xBottom: 0.08 },
  { down: 1.0, pause: 0.30, up: 1.70, rom: 0.40, xBottom: 0.09 },
];

// =====================================================================
// 抓舉、挺舉
// =====================================================================
/**
 * 一次抓舉或上膊的關鍵格（相對 t0，秒）。y 是槓鈴升高（相對起點，公尺），x 是往前的位移（公尺）。
 * 預設：PV 2.0 m/s、最高點升高 1.25 m、下落 15 cm、S 形路徑（先往身體靠 4 cm，第二拉往前 4 cm，接槓 +1 cm）。
 */
export function olympicPlan(o = {}) {
  const T = { pull1: 0.50, trans: 0.15, pull2: 0.25, rise: 0.41, drop: 0.30, stand: 1.4, ...o.T };
  const v1 = o.vKnee1 ?? 1.2, v2 = o.vKnee2 ?? 1.0, pv = o.pv ?? 2.0;
  const t0 = 0, tK1 = t0 + T.pull1, tK2 = tK1 + T.trans, tPV = tK2 + T.pull2, tPeak = tPV + T.rise;
  // 下落：線性減速接到負速度，再線性停住（接槓是突然停住）
  const yK1 = T.pull1 * v1 * (2 / 3), yK2 = yK1 + T.trans * (v1 + v2) / 2, yPV = yK2 + T.pull2 * (v2 + pv) / 2;
  const hMax = o.hMax ?? 1.25;
  // 調整第二拉之後的上升時間，讓最高點正好是 hMax：Δ = T·(pv + (0 − pv)/3) → T = Δ / (2pv/3)
  const rise = Math.max(0.12, (hMax - yPV) / (2 * pv / 3));
  const tPeak2 = tPV + rise;
  const drop = o.drop ?? 0.15;
  const vd = 2 * drop / T.drop;
  const tCatch = tPeak2 + T.drop;
  const standRise = o.standRise ?? 0.60;   // 站起時槓鈴再升高多少
  const vr = 2 * standRise / T.stand;
  const tStand = tCatch + T.stand;
  const keys = [
    { t: t0, v: 0 }, { t: tK1, v: v1, shape: 'out' }, { t: tK2, v: v2 }, { t: tPV, v: pv }, { t: tPeak2, v: 0, shape: 'in' },
    { t: tPeak2 + T.drop / 2, v: -vd, shape: 'lin' }, { t: tCatch, v: 0, shape: 'lin' },
    { t: tCatch + T.stand / 2, v: vr, shape: 'smooth' }, { t: tStand, v: 0, shape: 'smooth' },
  ];
  return { keys, ev: { tLiftoff: t0, tKnee1: tK1, tKnee2: tK2, tPV, tPeak: tPeak2, tCatch, tStand }, pv, hMax, drop };
}

/**
 * 合成抓舉／挺舉。opts:
 *   type: 'snatch' | 'cnj'；attempts：試舉次數；fps；kneeVis（近側膝可見度）；lost(t)：追丟的時間；jerk：挺舉要不要有上挺
 *   path：{ back, fwd, catch }（cm）；footJump（cm，接槓時腳往前跳）；earlyArm（提早彎手）
 * 回傳 { raw, truth: [{ type, ev, pv, hMax, drop, dxBackCm, dxCatchCm, dxFwdCm, dxLoopCm, jerk?: { ev, pv2 } }] }
 */
export function makeOlympicRaw(opts = {}) {
  const type = opts.type ?? 'snatch';
  const fps = opts.fps ?? 60, W = opts.width ?? 540, H = opts.height ?? 960;
  const plateM = 0.45, rPx = opts.rPx ?? 40, pxPerM = 2 * rPx / plateM, R = plateM / 2;
  const nAtt = opts.attempts ?? 1;
  const clean = type === 'cnj';
  const P0 = clean
    ? olympicPlan({ pv: 1.75, hMax: 1.05, drop: 0.20, standRise: 0.40, vKnee1: 1.1, vKnee2: 0.95, ...opts.plan })
    : olympicPlan({ ...opts.plan });
  const path = { back: -4, fwd: 4, catch: 1, ...opts.path };
  const attempts = [];
  let t = opts.lead ?? 1.0;
  for (let a = 0; a < nAtt; a++) {
    const ev = Object.fromEntries(Object.entries(P0.ev).map(([k, v]) => [k, v + t]));
    const keys = P0.keys.map(k => ({ ...k, t: k.t + t }));
    const vp = velocityPath(keys, 0);
    const att = { t0: t, ev, vp, pv: P0.pv, hMax: P0.hMax, drop: P0.drop };
    let tEnd = ev.tStand + 0.8;
    if (clean && opts.jerk !== false) {
      // 上挺：架槓靜止 → 預蹲 12 cm（0.30 秒）→ 停 0.05 秒 → 上挺 PV2 1.6 → 最高點 → 下落 6 cm 接槓 → 站起
      const r0 = ev.tStand + 1.0, yRack = vp.pos(ev.tStand);
      const dipT = 0.30, dip = opts.dip ?? 0.12, vdip = 2 * dip / dipT;
      const pv2 = opts.pv2 ?? 1.6;
      const tDipLow = r0 + dipT, tDrive0 = tDipLow + 0.05, tPV2 = tDrive0 + 0.18;
      const rise2 = 0.16;
      const tPeak2 = tPV2 + rise2;
      const drop2 = 0.06, dT2 = 0.20, vd2 = 2 * drop2 / dT2;
      const tCatch2 = tPeak2 + dT2, tStand2 = tCatch2 + 1.2;
      const yDipLow = yRack - dip, yPV2 = yDipLow + 0.18 * pv2 * (2 / 3);
      const yPeak2 = yPV2 + rise2 * pv2 * (2 / 3);
      const standUp = (yRack + 0.52) - (yPeak2 - drop2);
      const vr2 = 2 * Math.max(0.01, standUp) / 1.2;
      const jk = [{ t: r0, v: 0 }, { t: r0 + dipT / 2, v: -vdip, shape: 'smooth' }, { t: tDipLow, v: 0, shape: 'smooth' }, { t: tDrive0, v: 0, shape: 'lin' }, { t: tPV2, v: pv2, shape: 'out' }, { t: tPeak2, v: 0, shape: 'in' }, { t: tPeak2 + dT2 / 2, v: -vd2, shape: 'lin' }, { t: tCatch2, v: 0, shape: 'lin' }, { t: tCatch2 + 0.6, v: vr2, shape: 'smooth' }, { t: tStand2, v: 0, shape: 'smooth' }];
      const jp = velocityPath(jk, yRack);
      att.jerk = { ev: { tDip0: r0, tDipLow, tPV2, tPeak2, tCatch2, tStand2 }, pv2, jp, yRack, dip };
      tEnd = tStand2 + 0.8;
    }
    // 放下：槓鈴回到地上
    att.tDrop0 = tEnd; att.tDrop1 = tEnd + 0.9;
    attempts.push(att);
    t = att.tDrop1 + (opts.rest ?? 2.0);
  }
  const duration = t - (opts.rest ?? 2.0) + 1.0;
  const yAt = (tt) => {
    for (const a of attempts) {
      if (tt < a.t0) return 0;
      if (a.jerk && tt >= a.jerk.ev.tDip0 && tt < a.tDrop0) return a.jerk.jp.pos(tt);
      if (tt < a.tDrop0) return a.vp.pos(Math.min(tt, a.ev.tStand + 0.001));
      if (tt < a.tDrop1) { const y1 = a.jerk ? a.jerk.jp.pos(a.tDrop0) : a.vp.pos(a.ev.tStand); return y1 * (1 - smooth((tt - a.tDrop0) / (a.tDrop1 - a.tDrop0))); }
    }
    return 0;
  };
  const xAt = (tt) => {
    for (const a of attempts) {
      if (tt < a.t0) return 0;
      const e = a.ev;
      if (tt <= a.tDrop1) {
        return keyed([{ t: e.tLiftoff, v: 0 }, { t: e.tKnee1, v: path.back * 0.75 / 100 }, { t: e.tKnee2, v: path.back / 100 }, { t: e.tPV, v: path.back / 200 }, { t: e.tPeak, v: path.fwd / 100 }, { t: e.tCatch, v: path.catch / 100 }, { t: e.tStand, v: 0 }])(tt);
      }
    }
    return 0;
  };
  // 骨架的角度關鍵格（度）
  const angKeys = (a) => {
    const e = a.ev;
    const knee = [{ t: e.tLiftoff, v: 82 }, { t: e.tKnee1, v: 152 }, { t: e.tKnee2, v: 134 }, { t: e.tPV, v: 176 }, { t: e.tPeak, v: 120 }, { t: e.tCatch, v: clean ? 60 : 52 }, { t: e.tStand, v: 176 }];
    const hip = [{ t: e.tLiftoff, v: 62 }, { t: e.tKnee1, v: 98 }, { t: e.tKnee2, v: 128 }, { t: e.tPV, v: 178 }, { t: e.tPeak, v: 130 }, { t: e.tCatch, v: clean ? 62 : 58 }, { t: e.tStand, v: 177 }];
    const shin = [{ t: e.tLiftoff, v: 16 }, { t: e.tKnee1, v: 2 }, { t: e.tKnee2, v: 12 }, { t: e.tPV, v: 2 }, { t: e.tPeak, v: 15 }, { t: e.tCatch, v: 32 }, { t: e.tStand, v: 2 }];
    const elbow = [{ t: e.tLiftoff, v: 176 }, { t: e.tPV - (opts.earlyArm ? 0.35 : 0.0), v: 176 }, { t: e.tPV - (opts.earlyArm ? 0.15 : -0.05), v: opts.earlyArm ? 140 : 176 }, { t: e.tPeak, v: clean ? 60 : 120 }, { t: e.tCatch, v: clean ? 40 : 176 }, { t: e.tStand, v: clean ? 40 : 177 }];
    return { knee: keyed(knee), hip: keyed(hip), shin: keyed(shin), elbow: keyed(elbow) };
  };
  attempts.forEach(a => { a.ang = angKeys(a); });
  const footJump = (opts.footJump ?? 0) / 100;
  const bodyAt = (tt) => {
    let a = attempts[0];
    for (const q of attempts) if (tt >= q.t0 - 0.5) a = q;
    const bar = [0.02 + xAt(tt), R + yAt(tt)];
    const e = a.ev;
    let knee = a.ang.knee(tt), hip = a.ang.hip(tt), shin = a.ang.shin(tt), elbowA = a.ang.elbow(tt);
    // 放下之後回到站姿
    if (tt >= a.tDrop0) { const f = smooth((tt - a.tDrop0) / 0.9); knee = 176 - f * 80; hip = 177 - f * 110; shin = 2 + f * 12; }
    if (a.jerk && tt >= a.jerk.ev.tDip0 && tt < a.tDrop0) {
      // 上挺：預蹲（膝 155°）→ 伸直 → 分腿接槓（膝 140°）→ 站直
      const j = a.jerk.ev;
      knee = keyed([{ t: j.tDip0, v: 176 }, { t: j.tDipLow, v: 152 }, { t: j.tPV2, v: 176 }, { t: j.tCatch2, v: 140 }, { t: j.tStand2, v: 176 }])(tt);
      hip = keyed([{ t: j.tDip0, v: 177 }, { t: j.tDipLow, v: 160 }, { t: j.tPV2, v: 178 }, { t: j.tCatch2, v: 165 }, { t: j.tStand2, v: 177 }])(tt);
      shin = keyed([{ t: j.tDip0, v: 2 }, { t: j.tDipLow, v: 14 }, { t: j.tPV2, v: 2 }, { t: j.tCatch2, v: 10 }, { t: j.tStand2, v: 2 }])(tt);
      elbowA = keyed([{ t: j.tDip0, v: 40 }, { t: j.tPV2, v: 120 }, { t: j.tCatch2, v: 177 }])(tt);
    }
    const ax = tt >= e.tCatch - 0.05 && tt < a.tDrop1 ? footJump * smooth((tt - (e.tCatch - 0.05)) / 0.1) : 0;
    const g = legsAndTrunk({ shin, knee, hip, ankleX: ax });
    const wrist = [bar[0], bar[1]];
    const elbow = placeElbow(g.sh, wrist, Math.max(20, Math.min(178, elbowA)), bar[1] > g.sh[1] ? -1 : 1);
    const hd = headFrom(g.sh, g.lean);
    const vis = opts.kneeVis != null ? { knee: opts.kneeVis } : {};
    return { joints: { ankle: g.ankle, knee: g.knee, hip: g.hip, sh: g.sh, elbow, wrist, heel: [ax - BODY.footBack, 0.02], toe: [ax + BODY.footFwd, 0.01], ...hd }, bar, vis, angles: { knee, hip, trunk: g.lean } };
  };
  const raw = sampleRaw({ fps, duration, W, H, pxPerM, originX: W * 0.45, floorY: H - 50, bodyAt, plateM, noisePx: opts.noisePx ?? 0.5, seed: opts.seed ?? 31, exercise: type, loadKg: opts.loadKg ?? 70, heightM: 1.75, lost: opts.lost, poseless: opts.poseless, lostMode: opts.lostMode });
  const truth = attempts.map((a) => {
    const e = a.ev, xf = tt => xAt(tt) * 100;
    const fine = (t0, t1, fn) => { let best = null; for (let tt = t0; tt <= t1; tt += 1 / 2000) { const v = xf(tt); if (best == null || fn(v, best)) best = v; } return best; };
    const dxBack = fine(e.tLiftoff, e.tPV, (v, b) => v < b);
    const fwdMax = fine(e.tKnee2, e.tPeak, (v, b) => v > b);
    const out = { type, ev: e, pv: a.pv, hMax: a.hMax, drop: a.drop, dxBackCm: dxBack, dxFwdCm: fwdMax - dxBack, dxCatchCm: xf(e.tCatch), dxLoopCm: fwdMax - xf(e.tCatch), footMoveCm: footJump * 100 };
    if (a.jerk) out.jerk = { ev: a.jerk.ev, pv2: a.jerk.pv2, dip: a.jerk.dip };
    return out;
  });
  return { raw, truth };
}

/** 示範資料：一支影片兩次抓舉（第二次刻意往前跳、接槓偏前）。 */
export function snatchDemoRaw() {
  return makeOlympicRaw({ type: 'snatch', fps: 60, attempts: 1, loadKg: 70 }).raw;
}
export function cnjDemoRaw() {
  return makeOlympicRaw({ type: 'cnj', fps: 60, attempts: 1, loadKg: 90 }).raw;
}
export function deadliftDemoRaw() { return makeDeadliftRaw({ fps: 30 }).raw; }
export function benchDemoRaw() { return makeBenchRaw({ fps: 30 }).raw; }
