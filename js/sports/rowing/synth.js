// 划船機的合成骨架（示範與單元測試共用）。純函式，不碰 DOM。
// 簡化的側面人體：大腿、小腿、軀幹、上臂、前臂固定長度，腳踝固定在腳踏板上，座椅（髖）高度固定。
// 每一槳給定入水／結束時刻、角度與「腿、背、手」各自的起訖比例，逐格反推關節點；
// 膝角、軀幹角、肘角本身就照「平滑進度（smoothstep）」變化，所以順序指標的真值可以直接算出來。
// 座標：畫面 x 往右、y 往下（像素）。dir＝+1 表示「往後拉」是畫面的 +x（飛輪在左邊）。
import { rng } from '../shared/rng.js';

export const BODY = { shin: 120, thigh: 125, torso: 150, upper: 80, fore: 72, seatDy: 30, head: 46 };
export const LEG = BODY.shin + BODY.thigh;

const D2R = Math.PI / 180;
const smooth = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
/** 進度：u 在 [a, b] 之間由 0 平滑到 1。 */
export const prog = (u, [a, b]) => smooth((u - a) / Math.max(1e-9, b - a));
/** 進度第一次到 q 的時刻（u），給測試算 t10／t90 的真值。 */
export function progInv(q, [a, b]) {
  let lo = 0, hi = 1;
  for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (smooth(m) < q) lo = m; else hi = m; }
  return a + (b - a) * (lo + hi) / 2;
}

export const STROKE_DEFAULTS = {
  kneeCatch: null,        // null＝由 shinCatch 反推
  shinCatch: 0,           // 入水點小腿角（°；膝在踝的前方＝往飛輪為正）
  kneeFinish: 174,
  trunkCatch: 25,         // 往飛輪前傾為正
  trunkFinish: -15,
  elbowCatch: 176,
  elbowFinish: 72,
  handCatchDy: 100,       // 入水點手腕在腳踝上方多少像素
  handFinishDy: 112,      // 結束點手腕在腳踝上方多少像素
  drive: { legs: [0, 0.6], back: [0.3, 0.8], arms: [0.6, 1.0] },
  rec: { arms: [0, 0.3], back: [0.2, 0.55], legs: [0.45, 1.0] },
  shootDeg: 0,            // 「屁股先滑」：拉槳前段軀幹額外前傾的角度（肩膀留在原地）
  shootWin: 0.45,
  recPause: 0,            // 回槳途中停頓（秒），停在 recPauseAt（回槳的比例）
  recPauseAt: 0.32,
};

/** 給定膝角，求髖、膝的位置（腳踝 A、座椅高度固定）。 */
function legIK(kneeDeg, A, dir) {
  const { shin: Ls, thigh: Lt, seatDy } = BODY;
  const k = Math.min(179.5, Math.max(20, kneeDeg)) * D2R;
  const AH = Math.sqrt(Ls * Ls + Lt * Lt - 2 * Ls * Lt * Math.cos(k));
  const dy = seatDy;
  const dx = Math.sqrt(Math.max(1, AH * AH - dy * dy));
  const P = [A[0] + dir * dx, A[1] - dy];
  // 膝：以 A 半徑 Ls、以 P 半徑 Lt 的兩圓交點，取上面那個
  const K = circleX(A, Ls, P, Lt, (a, b) => (a[1] < b[1] ? a : b));
  return { P, K };
}
function circleX(c1, r1, c2, r2, choose) {
  const dx = c2[0] - c1[0], dy = c2[1] - c1[1], d = Math.hypot(dx, dy);
  if (d < 1e-9) return [c1[0], c1[1] - r1];
  const dd = Math.min(d, r1 + r2 - 1e-6);
  const a = (r1 * r1 - r2 * r2 + dd * dd) / (2 * dd);
  const hh = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const mx = c1[0] + a * dx / d, my = c1[1] + a * dy / d;
  const p1 = [mx + hh * dy / d, my - hh * dx / d], p2 = [mx - hh * dy / d, my + hh * dx / d];
  return choose(p1, p2);
}
/** 小腿角（°）→ 膝角：二分法。 */
export function kneeForShin(shinDeg, dir = 1) {
  const A = [0, 0];
  const shinOf = (kn) => { const { K } = legIK(kn, A, dir); return Math.atan2((K[0] - A[0]) * -dir, A[1] - K[1]) / D2R; };
  let lo = 30, hi = 179;   // 膝角越小，小腿越往前傾（shin 越大）
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (shinOf(m) > shinDeg) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/** 某一刻的姿勢（角度）→ 近側關節點。 */
function poseAt(st, A, dir) {
  const { P, K } = legIK(st.knee, A, dir);
  const tr = st.trunk * D2R;
  const S = [P[0] - dir * BODY.torso * Math.sin(tr), P[1] - BODY.torso * Math.cos(tr)];
  const e = st.elbow * D2R;
  const d = Math.sqrt(BODY.upper ** 2 + BODY.fore ** 2 - 2 * BODY.upper * BODY.fore * Math.cos(e));
  const hy = A[1] - st.handDy;
  const vy = hy - S[1];
  const hx = Math.sqrt(Math.max(0, d * d - vy * vy));
  const W = [S[0] - dir * hx, S[1] + Math.max(-d, Math.min(d, vy))];
  const E = circleX(S, BODY.upper, W, BODY.fore, (a, b) => (a[1] > b[1] ? a : b));
  return { A, K, P, S, E, W };
}

/** 一個時刻 → 姿勢角度（拉槳 phase='drive'、回槳 'rec'，u 是該階段的比例 0–1）。 */
function stateAt(sp, phase, u) {
  const kc = sp.kneeCatch ?? kneeForShin(sp.shinCatch, 1);
  if (phase === 'drive') {
    const pl = prog(u, sp.drive.legs), pb = prog(u, sp.drive.back), pa = prog(u, sp.drive.arms);
    let trunk = sp.trunkCatch + (sp.trunkFinish - sp.trunkCatch) * pb;
    if (sp.shootDeg) trunk += sp.shootDeg * Math.sin(Math.PI * Math.min(1, u / sp.shootWin));
    return { knee: kc + (sp.kneeFinish - kc) * pl, trunk, elbow: sp.elbowCatch + (sp.elbowFinish - sp.elbowCatch) * pa, handDy: sp.handCatchDy + (sp.handFinishDy - sp.handCatchDy) * pa };
  }
  const pa = prog(u, sp.rec.arms), pb = prog(u, sp.rec.back), pl = prog(u, sp.rec.legs);
  return { knee: sp.kneeFinish + (kc - sp.kneeFinish) * pl, trunk: sp.trunkFinish + (sp.trunkCatch - sp.trunkFinish) * pb, elbow: sp.elbowFinish + (sp.elbowCatch - sp.elbowFinish) * pa, handDy: sp.handFinishDy + (sp.handCatchDy - sp.handFinishDy) * pa };
}

/** 一槳（無雜訊）的行程：s(結束) − s(入水)，單位腿長。 */
export function strokeLength(params = {}) {
  const sp = { ...STROKE_DEFAULTS, ...params };
  const A = [0, 0];
  const c = poseAt(stateAt(sp, 'drive', 0), A, 1), f = poseAt(stateAt(sp, 'drive', 1), A, 1);
  return (f.W[0] - c.W[0]) / LEG;
}
/** 找讓行程等於 target 的入水小腿角（測試用）。 */
export function shinForLength(target, params = {}) {
  let lo = -40, hi = 30;    // 小腿越往前（shin 越大）行程越長
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (strokeLength({ ...params, shinCatch: m }) < target) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/** 近側關節點 → 33 個點（含遠側、臉、腳）。yawDeg＞0 時遠側往旁邊錯開（模擬不是正側面）。 */
function toLandmarks(p, o, R) {
  const { dir, side, yawDeg, noise, vis } = o;
  const near = side === 'L' ? { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, ank: 27, heel: 29, toe: 31, ear: 7 } : { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, ank: 28, heel: 30, toe: 32, ear: 8 };
  const far = side === 'L' ? { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, ank: 28, heel: 30, toe: 32, ear: 8 } : { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, ank: 27, heel: 29, toe: 31, ear: 7 };
  const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += R(); return (u - 3) * Math.SQRT2; };
  const nz = () => noise * gauss();
  const lm = Array.from({ length: 33 }, () => [0, 0, 0, 0.5]);
  const set = (i, q, v, z) => { lm[i] = [q[0] + nz(), q[1] + nz(), z, v]; };
  const sy = Math.sin(yawDeg * D2R);
  const offSh = 0.75 * BODY.torso * sy, offHip = 0.5 * BODY.torso * sy;
  const heel = [p.A[0] + dir * 8, p.A[1] + 14], toe = [p.A[0] - dir * 20, p.A[1] - 6];
  const v = (k) => vis[k] ?? vis.default;
  set(near.sh, p.S, v('sh'), -0.1); set(near.el, p.E, v('el'), -0.1); set(near.wr, p.W, v('wr'), -0.15);
  set(near.hip, p.P, v('hip'), -0.1); set(near.kn, p.K, v('kn'), -0.1); set(near.ank, p.A, v('ank'), -0.1);
  set(near.heel, heel, v('ank'), -0.1); set(near.toe, toe, v('ank'), -0.1);
  const vf = (k) => Math.min(0.6, v(k));
  set(far.sh, [p.S[0] + offSh, p.S[1] - 2], vf('sh'), 0.1); set(far.el, [p.E[0] + offSh, p.E[1]], vf('el'), 0.1); set(far.wr, [p.W[0] + offSh * 0.6, p.W[1]], vf('wr'), 0.05);
  set(far.hip, [p.P[0] + offHip, p.P[1] - 1], vf('hip'), 0.1); set(far.kn, [p.K[0] + offHip, p.K[1]], vf('kn'), 0.1); set(far.ank, [p.A[0] + offHip, p.A[1]], vf('ank'), 0.1);
  set(far.heel, [heel[0] + offHip, heel[1]], vf('ank'), 0.1); set(far.toe, [toe[0] + offHip, toe[1]], vf('ank'), 0.1);
  // 頭：沿軀幹往上，鼻子在前（往飛輪）
  const ux = (p.S[0] - p.P[0]) / BODY.torso, uy = (p.S[1] - p.P[1]) / BODY.torso;
  const headC = [p.S[0] + ux * BODY.head, p.S[1] + uy * BODY.head];
  set(0, [headC[0] - dir * 14, headC[1] + 2], 0.95, -0.2);
  set(near.ear, [headC[0] + dir * 4, headC[1]], 0.9, -0.1); set(far.ear, [headC[0] + dir * 4 + offSh * 0.5, headC[1]], 0.5, 0.1);
  for (const i of [1, 2, 3, 4, 5, 6]) set(i, [headC[0] - dir * 10, headC[1] - 6], 0.9, -0.2);
  set(9, [headC[0] - dir * 12, headC[1] + 12], 0.9, -0.2); set(10, [headC[0] - dir * 12 + offSh * 0.3, headC[1] + 12], 0.7, -0.2);
  for (const [i, j] of [[17, near.wr], [19, near.wr], [21, near.wr]]) lm[i] = [lm[j][0] - dir * 6, lm[j][1] + 2, lm[j][2], lm[j][3] * 0.9];
  for (const [i, j] of [[18, far.wr], [20, far.wr], [22, far.wr]]) lm[i] = [lm[j][0] - dir * 6, lm[j][1] + 2, lm[j][2], lm[j][3] * 0.9];
  return lm;
}

/**
 * 產生一段划船的影格。
 * o：{ strokes: 完整槳數（入水到下一個入水）, spm, ratio（回槳 ÷ 拉槳）, fps, dir（±1）, side（'L'｜'R'）,
 *      perStroke(i) → 這一槳的參數覆寫（STROKE_DEFAULTS 的欄位，及 spm、ratio）, noise（像素，預設腿長的 0.5%）,
 *      seed, yawDeg, vis（{ default, wr, ank… }）, dropFrac（隨機掉格比例）, jitter（時間抖動，格的比例）,
 *      preSec（開頭上機、調腳帶的小動作秒數）, origin（腳踝位置）, width, height }
 * 回傳 { frames, truth: { strokes: [{ tCatch, tFinish, tNextCatch, driveSec, recoverySec, spm, ratio, length, params }], dir, fps }, width, height }
 */
export function synthRowing(o = {}) {
  const fps = o.fps ?? 30, dir = o.dir ?? 1, n = o.strokes ?? 20;
  const R = rng(o.seed ?? 7);
  const W = o.width ?? 960, H = o.height ?? 540;
  const A = o.origin ?? [dir > 0 ? 330 : W - 330, 420];
  const lo = { dir, side: o.side ?? 'L', yawDeg: o.yawDeg ?? 4, noise: o.noise ?? LEG * 0.005, vis: { default: 0.95, ...(o.vis || {}) } };
  const params = (i) => ({ ...STROKE_DEFAULTS, ...(o.base || {}), ...(o.perStroke ? o.perStroke(i) || {} : {}) });
  // 時間表：開頭小動作 → 半個回槳 → n 槳 → 最後一槳的拉槳＋一點回槳
  const segs = [];   // { t0, t1, phase, sp, pauseAt?, pause? }
  let t = 0;
  const pre = o.preSec ?? 0;
  const sp0 = params(0);
  const cyc = (sp) => { const spm = sp.spm ?? o.spm ?? 24, ratio = sp.ratio ?? o.ratio ?? 2; const T = 60 / spm; return { D: T / (1 + ratio), Rc: T * ratio / (1 + ratio) }; };
  if (pre > 0) { segs.push({ t0: 0, t1: pre, phase: 'fidget', sp: sp0 }); t = pre; }
  { const { Rc } = cyc(sp0); segs.push({ t0: t, t1: t + Rc * 0.5, phase: 'rec', sp: sp0, u0: 0.5 }); t += Rc * 0.5; }
  const truth = [];
  for (let i = 0; i <= n; i++) {
    const sp = params(i);
    const { D, Rc } = cyc(sp);
    const tc = t;
    segs.push({ t0: t, t1: t + D, phase: 'drive', sp }); t += D;
    const tf = t;
    if (i === n) { segs.push({ t0: t, t1: t + Rc * 0.35, phase: 'rec', sp, u1: 0.35 }); t += Rc * 0.35; break; }
    const pause = sp.recPause || 0;
    segs.push({ t0: t, t1: t + Rc + pause, phase: 'rec', sp, pause, pauseAt: sp.recPauseAt, Rc }); t += Rc + pause;
    truth.push({ index: i + 1, tCatch: tc, tFinish: tf, tNextCatch: t, driveSec: tf - tc, recoverySec: t - tf, spm: 60 / (t - tc), ratio: (t - tf) / (tf - tc), length: strokeLength(sp), params: sp });
  }
  const tEnd = t;
  const frames = [];
  const dt = 1 / fps;
  let si = 0;
  for (let k = 0; ; k++) {
    let tt = k * dt;
    if (tt > tEnd) break;
    if (o.jitter) tt = Math.max(0, tt + (R() - 0.5) * o.jitter * dt);
    while (si < segs.length - 1 && tt >= segs[si].t1) si++;
    const sg = segs[si];
    let st;
    if (sg.phase === 'fidget') {
      const sp = sg.sp, w = 2 * Math.PI * 0.6 * (tt - sg.t0);
      const base = stateAt(sp, 'rec', 0.5);
      st = { ...base, trunk: base.trunk + 9 * Math.sin(w), elbow: Math.max(110, base.elbow - 30 * (0.5 + 0.5 * Math.sin(w * 1.7))), handDy: base.handDy + 6 * Math.sin(w) };
    } else {
      let u;
      if (sg.phase === 'rec' && sg.pause) {
        const Rc = sg.Rc, x = tt - sg.t0, at = sg.pauseAt * Rc;
        u = x < at ? x / Rc : x < at + sg.pause ? sg.pauseAt : (x - sg.pause) / Rc;
      } else {
        const u0 = sg.u0 ?? 0, u1 = sg.u1 ?? 1;
        u = u0 + (u1 - u0) * (tt - sg.t0) / Math.max(1e-9, sg.t1 - sg.t0);
      }
      st = stateAt(sg.sp, sg.phase, Math.min(1, Math.max(0, u)));
    }
    const p = poseAt(st, A, dir);
    const drop = o.dropFrac && R() < o.dropFrac;
    frames.push({ t: tt, tv: tt * (o.slow ?? 1), lm: drop ? null : toLandmarks(p, lo, R), world: null });
  }
  return { frames, truth: { strokes: truth, dir, fps }, width: W, height: H };
}

/** 示範資料：20 槳、槳頻約 24、後段略為疲勞（行程變短、結束點後仰變少）、有一點雜訊。 */
export function demoRowing() {
  return synthRowing({
    strokes: 20, spm: 24, ratio: 1.9, fps: 30, seed: 11, preSec: 1.5,
    perStroke: (i) => ({ spm: 24 + Math.sin(i * 1.3) * 0.6 + (i > 13 ? 0.8 : 0), trunkFinish: -15 + Math.max(0, i - 12) * 1.1, shinCatch: 2 - Math.max(0, i - 12) * 1.3, drive: { legs: [0, 0.6], back: [0.22, 0.8], arms: [0.55, 1.0] } }),
  });
}
