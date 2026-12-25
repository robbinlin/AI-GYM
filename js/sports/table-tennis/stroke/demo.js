// 合成的桌球揮拍練習（功能 C 的示範與單元測試）：用簡化的人體模型產生一段已知參數的多球練習。這不是真人資料。
// 每一拍：正手／反手 × 攻球／拉球，已知擊球時刻、手腕路徑、轉肩、膝蓋角度。輸出 runPosePass 格式的 raw（MediaPipe 慣例：y 朝下）。
import { rng } from '../../shared/rng.js';
import { add, sub, mul, norm, len, rotY, DEG } from './vec.js';

function catmull(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];
  let k = 0; while (keys[k + 1][0] < t) k++;
  const p0 = keys[Math.max(0, k - 1)][1], p1 = keys[k][1], p2 = keys[k + 1][1], p3 = keys[Math.min(keys.length - 1, k + 2)][1];
  const u = (t - keys[k][0]) / (keys[k + 1][0] - keys[k][0]), u2 = u * u, u3 = u2 * u;
  return [0, 1, 2].map(i => 0.5 * ((2 * p1[i]) + (-p0[i] + p2[i]) * u + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * u2 + (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * u3));
}
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const bump = (x, a, p, b) => (x <= p ? smooth(a, p, x) : 1 - smooth(p, b, x));

const READY = [0.22, -0.38, -0.28];
/** 持拍手腕相對肩中點的關鍵點（本地座標：x＝持拍側、y＝上、z＝後方；面向 −z）。t：距擊球的秒數。 */
function wristKeys(kind, style, sc = 1) {
  const loop = style === 'loop';
  if (kind === 'FH') return [
    [-0.40, READY], [-0.13, [0.50, loop ? -0.78 : -0.40, 0.10]], [0, [0.30 * sc, -0.30, -0.35 * sc]],
    [0.12, loop ? [0.05, 0.18, -0.30] : [-0.05, -0.20, -0.42]], [0.36, READY],
  ];
  return [
    [-0.40, READY], [-0.12, [-0.24, loop ? -0.72 : -0.42, -0.12]], [0, [0.02 * sc, -0.30, -0.42 * sc]],
    [0.12, loop ? [0.26, 0.10, -0.36] : [0.32, -0.16, -0.42]], [0.36, READY],
  ];
}

/**
 * 產生一段練習。opts：{ seed, fps（拍攝幀率，預設 120）, plan: [{ kind:'FH'|'BH', style:'drive'|'loop', n }], interval（秒，預設 0.85）,
 *   hand（'R'／'L'）, knee（引拍膝角，預設 140）, turn（正手引拍轉肩，預設 45）, noise（公尺，預設 0.003）, lowVisLegs（下半身可見度低，模擬球桌擋住）, lean }
 * 回傳 { raw, truth: [{ t, kind, style }] }。
 */
export function demoSession(opts = {}) {
  const rand = rng(opts.seed ?? 3);
  const fps = opts.fps ?? 120;
  const plan = opts.plan ?? [{ kind: 'FH', style: 'loop', n: 10 }, { kind: 'BH', style: 'drive', n: 10 }];
  const interval = opts.interval ?? 0.85;
  const hand = opts.hand === 'L' ? 'L' : 'R';
  const kneeT = opts.knee ?? 140, turnT = opts.turn ?? 45, leanT = opts.lean ?? 18;
  const noise = opts.noise ?? 0.003;
  const truth = [];
  let t = 0.9;
  for (const p of plan) for (let k = 0; k < p.n; k++) { truth.push({ t: +t.toFixed(4), kind: p.kind, style: p.style }); t += interval * (0.92 + 0.16 * rand()); }
  const dur = t + 0.6;
  const gauss = () => { let u = 0, v = 0; while (u === 0) u = rand(); while (v === 0) v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const frames = [];
  const n = Math.floor(dur * fps);
  for (let i = 0; i < n; i++) {
    const tt = i / fps;
    // 正在進行的一拍（擊球前 0.40 秒到擊球後 0.36 秒）；兩拍之間回到準備姿勢
    const s = truth.find(x => tt >= x.t - 0.40 && tt <= x.t + 0.36) || null;
    const dt = s ? tt - s.t : 9;
        // 肩膀轉動（度）：正手引拍往後轉 turnT、擊球轉回 +10；反手引拍往前轉 15、擊球轉回
    const psi = !s ? 0 : s.kind === 'FH'
      ? (dt < 0 ? -turnT * bump(dt, -0.40, -0.13, 0.02) + 10 * smooth(-0.12, 0, dt) : 10 * (1 - smooth(0.05, 0.36, dt)))
      : (dt < 0 ? 15 * bump(dt, -0.40, -0.12, 0.02) - 8 * smooth(-0.1, 0, dt) : -8 * (1 - smooth(0.05, 0.36, dt)));
    const hx0 = hand === 'L' ? -1 : 1;
    const psiM = psi * hx0;   // 左手持拍：轉動方向相反
    const psiH = psiM * 0.5;
    const kneeAng = 165 - (165 - kneeT) * (s ? bump(dt, -0.40, -0.13, 0.36) : 0);
    const theta = (180 - kneeAng) / 2 / DEG;
    const lean = leanT / DEG;
    const O = [0, 0, 0];
    const hipL = rotY([-0.15, 0, 0], O, psiH), hipR = rotY([0.15, 0, 0], O, psiH);
    const legs = (hip, side) => {
      const knee = add(hip, [0.02 * side, -0.42 * Math.cos(theta), -0.42 * Math.sin(theta)]);
      const ank = add(knee, [0.02 * side, -0.42 * Math.cos(theta), 0.42 * Math.sin(theta)]);
      return { knee, ank, heel: add(ank, [0, -0.04, 0.05]), toe: add(ank, [0, -0.06, -0.15]) };
    };
    const LL = legs(hipL, -1), RL = legs(hipR, 1);
    const shC = [0, 0.5 * Math.cos(lean), -0.5 * Math.sin(lean)];
    const shL = add(shC, rotY([-0.19, 0, 0], O, psiM)), shR = add(shC, rotY([0.19, 0, 0], O, psiM));
    const nose = add(shC, rotY([0, 0.16, -0.10], O, psiM * 0.4)), earL = add(shC, rotY([-0.07, 0.19, 0], O, psiM * 0.4)), earR = add(shC, rotY([0.07, 0.19, 0], O, psiM * 0.4));
    // 持拍手腕（本地座標 → 世界：左手持拍時 x 反向）
    const wl = !s ? READY : catmull(wristKeys(s.kind, s.style), dt);
    const hx = hand === 'L' ? -1 : 1;
    const wHit = add(shC, [wl[0] * hx, wl[1], wl[2]]);
    const wOff = add(shC, [-0.22 * hx, -0.40, -0.25]);
    const elbowOf = (sh, wr, out) => {
      const d = sub(wr, sh), L = Math.min(len(d), 0.56);
      const m = add(sh, mul(d, 0.5));
      const h = Math.sqrt(Math.max(0, 0.29 * 0.29 - (L / 2) ** 2));
      const bend = norm([out, -1, 0.3]);
      return add(m, mul(bend, h));
    };
    const shHit = hand === 'L' ? shL : shR, shOff = hand === 'L' ? shR : shL;
    const elHit = elbowOf(shHit, wHit, hx), elOff = elbowOf(shOff, wOff, -hx);
    const P = new Array(33).fill(null).map(() => [0, 0, 0]);
    const set = (j, p) => { P[j] = p; };
    set(0, nose); for (const j of [1, 2, 3]) set(j, add(nose, [-0.03, 0.02, 0])); for (const j of [4, 5, 6]) set(j, add(nose, [0.03, 0.02, 0]));
    set(7, earL); set(8, earR); set(9, add(nose, [-0.02, -0.04, 0])); set(10, add(nose, [0.02, -0.04, 0]));
    set(11, shL); set(12, shR);
    const [lEl, rEl, lWr, rWr] = hand === 'L' ? [elHit, elOff, wHit, wOff] : [elOff, elHit, wOff, wHit];
    set(13, lEl); set(14, rEl); set(15, lWr); set(16, rWr);
    for (const [j, w] of [[17, lWr], [19, lWr], [21, lWr], [18, rWr], [20, rWr], [22, rWr]]) set(j, add(w, [0, -0.05, -0.02]));
    set(23, hipL); set(24, hipR); set(25, LL.knee); set(26, RL.knee); set(27, LL.ank); set(28, RL.ank);
    set(29, LL.heel); set(30, RL.heel); set(31, LL.toe); set(32, RL.toe);
    const world = P.map(p => [p[0] + gauss() * noise, -(p[1] + gauss() * noise), -(p[2] + gauss() * noise)]);
    const lm = P.map((p, j) => [640 + 300 * p[0], 420 - 300 * p[1], p[2], opts.lowVisLegs && j >= 25 ? 0.3 : 0.95]);
    frames.push({ t: +tt.toFixed(5), tv: +tt.toFixed(5), lm, world });
  }
  return { raw: { frames, fps, fpsNative: fps, fpsMeasured: true, slow: 1, width: 1280, height: 720, duration: dur, poseUnavailable: null }, truth };
}

/** 把 raw 抽格成較低的幀率（每 k 格取一格；幀率驗證用）。 */
export function decimate(raw, k) {
  return { ...raw, frames: raw.frames.filter((_, i) => i % k === 0), fps: raw.fps / k, fpsNative: raw.fpsNative / k };
}
