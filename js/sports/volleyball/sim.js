// 排球回合模擬器：真值（球員路徑、含阻力的球軌跡、觸球、落地、回合）＋經已知相機投影、帶雜訊的觀測
// （球員框、球候選點、校正點擊）。同一個種子永遠產生同樣的結果。測試與「先看示範」共用，不用任何 Node 專屬 API。
import { HALF_LEN, HALF_WID, NET_HEIGHT, BALL_R, DRAG_K, landmarks, otherTeam } from './court.js';
import { cameraFromPose, project } from './calib.js';
import { propagate, shoot, untilHeight } from './physics.js';

// ---- 亂數 ----
export function makeRng(seed = 1) {
  let s = (seed >>> 0) || 0x9e3779b9;
  const next = () => {   // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  const normal = (m = 0, sd = 1) => {
    if (spare != null) { const v = spare; spare = null; return m + sd * v; }
    let u = 0, v = 0;
    while (u <= 1e-12) u = next();
    v = next();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return m + sd * r * Math.cos(2 * Math.PI * v);
  };
  return {
    next, normal,
    uniform: (a, b) => a + (b - a) * next(),
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
  };
}

// ---- 機位 ----
/** 驗收用的兩種機位（1280×720）：端線後方 7 m、高 3 m；側面離邊線 14 m、高 2.5 m。 */
export const CAMERAS = {
  endline: { position: [-16, 0, 3], lookAt: [0, 0, 1.4], hfovDeg: 68, width: 1280, height: 720 },
  side: { position: [0, -18.5, 2.5], lookAt: [0, 0, 1.2], hfovDeg: 70, width: 1280, height: 720 },
};
export function simCamera(spec) { return cameraFromPose(typeof spec === 'string' ? CAMERAS[spec] : spec); }

/**
 * 校正點擊：把地標投影到影像再加高斯雜訊（σ px）。ids 預設為 8 個地面點（四角＋進攻線四端）＋ 2 個網頂點。
 */
export const IDS_8_2 = ['cornerA-', 'cornerA+', 'cornerB-', 'cornerB+', 'attackA-', 'attackA+', 'attackB-', 'attackB+', 'net-', 'net+'];
export const IDS_CORNERS = ['cornerA-', 'cornerA+', 'cornerB-', 'cornerB+'];
export function simCalibClicks(cam, { ids = IDS_8_2, sigma = 1.5, rng = makeRng(1), netHeight = NET_HEIGHT.men } = {}) {
  const out = [];
  for (const l of landmarks(netHeight)) {
    if (!ids.includes(l.id)) continue;
    const q = project(cam, l.p);
    if (!q) continue;
    out.push({ id: l.id, u: q[0] + rng.normal(0, sigma), v: q[1] + rng.normal(0, sigma) });
  }
  return out;
}

// ---- 球員 ----
const ROLES = ['S', 'OH', 'MB', 'OPP', 'OH', 'MB'];   // 5-1 陣容：舉球、主攻、副攻、副攻舉（對角）、主攻、副攻
const A_MAX = 9.0;                                       // 規劃移動的最大加速度（m/s²）

/** 在球場座標裡，A 隊（x<0）面向 +x，右手邊是 −y。B 隊鏡像。 */
const mir = (team, x, y) => (team === 'A' ? [x, y] : [-x, -y]);

/** 比賽中依角色的站位（以 A 隊表示，x<0）。前排換到專位時會和隊友交錯。 */
function spotFor(team, role, front, phase) {
  const BR = [-6.5, -2.8], BM = [-7.2, 0], BL = [-6.5, 2.8];
  const SET = [-1.0, -1.2];
  let p;
  if (phase === 'offense') {
    if (role === 'S') p = SET;
    else if (front) p = role === 'MB' ? [-3.0, 0] : role === 'OPP' ? [-3.5, -3.0] : [-3.5, 3.0];   // 準備助跑
    else p = role === 'OPP' ? BR : role === 'OH' ? BM : BL;
  } else {   // defense：前排在網前準備攔網，後排防守
    if (front) p = role === 'MB' ? [-0.8, 0] : (role === 'S' || role === 'OPP') ? [-0.8, -2.6] : [-0.8, 2.6];
    else p = (role === 'S' || role === 'OPP') ? BR : role === 'OH' ? BM : BL;
  }
  return mir(team, p[0], p[1]);
}

/** 輪轉位置 1–6 的基本站位（以 A 隊表示）。1 右後、2 右前、3 中前、4 左前、5 左後、6 中後。 */
const BASE = { 1: [-7.0, -3.0], 2: [-1.6, -3.0], 3: [-1.6, 0], 4: [-1.6, 3.0], 5: [-7.0, 3.0], 6: [-7.0, 0] };
const isFront = (pos) => pos >= 2 && pos <= 4;

class Path {
  constructor(p0, rng) {
    this.w = [{ t: -1e9, p: p0, move: 0 }];
    this.sway = { ax: rng.uniform(0.04, 0.12), ay: rng.uniform(0.04, 0.12), fx: rng.uniform(0.25, 0.6), fy: rng.uniform(0.25, 0.6), px: rng.uniform(0, 6.28), py: rng.uniform(0, 6.28) };
    this.vPeak = rng.uniform(5.0, 6.5);
  }
  last() { return this.w[this.w.length - 1]; }
  /** 移動到 p，最早 tFrom 出發；回傳抵達時間。 */
  moveTo(p, tFrom, minDur = 0.5) {
    const L = this.last();
    const d = Math.hypot(p[0] - L.p[0], p[1] - L.p[1]);
    const dur = Math.max(minDur, 1.875 * d / this.vPeak, Math.sqrt(5.77 * d / A_MAX));
    const t0 = Math.max(tFrom, L.t);
    this.w.push({ t: t0 + dur, p, move: dur });
    return t0 + dur;
  }
  /**
   * 在 t 時刻到 p（觸球）。tNow 是做這個決定的時刻：tNow 之後才要出發的移動全部取消重排；
   * 進行中的移動不改（避免瞬移）。來不及就把 p 往出發點拉近到跑得到的地方；
   * 若進行中的移動在 t 之後才結束，觸球點就是該移動在 t 時刻的位置。回傳實際的 p（不含晃動）。
   */
  arriveAt(p, t, tNow, vMax = 7.0) {
    while (this.w.length > 1 && this.last().t - this.last().move >= tNow) this.w.pop();
    const L = this.last();
    if (L.t >= t - 0.05) return this.base(t);
    const t0 = Math.max(L.t, tNow), avail = t - t0;
    let q = p;
    const d = Math.hypot(p[0] - L.p[0], p[1] - L.p[1]);
    // min-jerk 移動：最高速度 1.875·d/T、最大加速度 5.77·d/T²，兩者都要在上限內
    const dmax = Math.min(vMax * avail / 1.875, A_MAX * avail * avail / 5.77);
    if (d > dmax) q = [L.p[0] + (p[0] - L.p[0]) * dmax / d, L.p[1] + (p[1] - L.p[1]) * dmax / d];
    const dd = Math.hypot(q[0] - L.p[0], q[1] - L.p[1]);
    const dur = Math.min(avail, Math.max(0.35, 1.875 * dd / this.vPeak, Math.sqrt(5.77 * dd / A_MAX)));
    this.w.push({ t, p: q, move: dur });
    return q;
  }
  /** 不含晃動的位置。 */
  base(t) {
    const w = this.w;
    let i = w.length - 1;
    while (i > 0 && w[i].t - w[i].move > t) i--;
    // w[i] 是最後一個已出發的移動
    const W = w[i];
    if (i === 0 || t >= W.t) return W.p;
    const prev = w[i - 1].p, tau = (t - (W.t - W.move)) / W.move;
    const s = tau * tau * tau * (10 - 15 * tau + 6 * tau * tau);
    return [prev[0] + (W.p[0] - prev[0]) * s, prev[1] + (W.p[1] - prev[1]) * s];
  }
  at(t) {
    const p = this.base(t);
    const S = this.sway;
    return [p[0] + S.ax * Math.sin(S.fx * 6.283 * t + S.px), p[1] + S.ay * Math.sin(S.fy * 6.283 * t + S.py)];
  }
}

// 擬真偵測器：vis = [{ id, bx: { foot, h }, depth }]（id < 0 為場外人員）
function realisticDets(vis, rr, flick, D, hists) {
  const histOf = (id) => {
    if (!hists.has(id)) {
      const base = id < 0 ? 5 : (id <= 6 ? 1 : 3);   // 兩隊、場外人員的主色不同
      const h = Array.from({ length: 8 }, (_, i) => 0.05 + (i === base ? 3 : i === base + 1 ? 1 : 0) + rr.uniform(0, 0.4));
      hists.set(id, h);
    }
    return hists.get(id).map(v => Math.max(0.01, v * (1 + rr.normal(0, 0.15))));
  };
  const out = [], used = new Set();
  const sorted = vis.slice().sort((a, b) => a.depth - b.depth);
  for (const a of sorted) {
    // 閃爍：漏檢成串出現（馬可夫鏈：進入漏檢 0.12，持續漏檢 0.6）
    const st = flick.get(a.id) || false;
    const miss = st ? rr.chance(0.6) : rr.chance(0.12);
    flick.set(a.id, miss);
    if (miss || used.has(a.id)) continue;
    // 併框：後面（較遠）的人和這個人在影像上重疊，30% 機會併成一個框（腳點取較近者的框底）
    const other = sorted.find(o => o !== a && !used.has(o.id) && o.depth > a.depth && Math.abs(o.bx.foot[0] - a.bx.foot[0]) < 0.3 * a.bx.h && Math.abs(o.bx.foot[1] - a.bx.foot[1]) < 0.4 * a.bx.h);
    let h = a.bx.h * (1 + rr.normal(0, 0.04)), w = 0.42 * h, fu = a.bx.foot[0], fv = a.bx.foot[1];
    if (other && rr.chance(0.3)) { used.add(other.id); w = Math.abs(other.bx.foot[0] - fu) + 0.42 * h; fu = (fu + other.bx.foot[0]) / 2; }
    // 腳點誤差：對數常態，中位數 4.5% 框高、p90 約 22%；多半是框切在腳上方（腳點偏高）
    // 誤差在時間上高度相關（實拍的逐格抖動只有約 1% 框高，但相對真值的偏差大）：每人一個 AR(1) 狀態（相關 0.9／偵測格）
    const key = 'b' + a.id, prevB = flick.get(key) || { z: rr.normal(0, 1), sgn: rr.chance(0.8) ? -1 : 1 };
    const z = 0.9 * prevB.z + Math.sqrt(1 - 0.81) * rr.normal(0, 1);
    flick.set(key, { z, sgn: prevB.sgn });
    const e = Math.min(h * Math.exp(Math.log(0.045) + 1.24 * z), 0.6 * h);
    fv += prevB.sgn * e;
    fu += 0.3 * e * Math.sign(z) + rr.normal(0, D.sigma);
    fv += rr.normal(0, D.sigma);
    used.add(a.id);
    out.push({ x: fu - w / 2, y: fv - h, w, h, score: rr.uniform(0.4, 0.98), hist: histOf(a.id) });
    // 切框：3% 機會多一個只有上半身的框
    if (rr.chance(0.03)) out.push({ x: fu - w / 2, y: fv - h, w, h: 0.5 * h, score: rr.uniform(0.3, 0.6), hist: histOf(a.id) });
  }
  const nf = rr.int(0, D.falseMax);
  for (let i = 0; i < nf; i++) {
    const a = vis[rr.int(0, Math.max(0, vis.length - 1))];
    if (!a) break;
    const h = a.bx.h * rr.uniform(0.4, 0.9), w = 0.42 * h;
    out.push({ x: a.bx.foot[0] + rr.normal(0, 3 * h) - w / 2, y: a.bx.foot[1] + rr.normal(0, 0.5 * h) - h, w, h, score: rr.uniform(0.3, 0.6), hist: histOf(-99) });
  }
  return out;
}

// ---- 回合 ----
/**
 * 模擬整段比賽。opts：
 *   seed、camera（'endline'|'side'|相機參數）、fps（30）、duration（秒，至少這麼長；預設依 rallies）、rallies（回合數）、
 *   netHeight、k（阻力係數）、jumps（是否模擬跳躍，預設 true）、
 *   ball：{ sigma 1.5 px, miss 0.15, nFalse 5, falseMix:[clutter, body, static] }，
 *   det：{ fps 12, sigma 2 px（腳點）, miss 0.10, falseMax 2, offCourt 2（場外人員數）, occlusion true,
 *          realistic false：真實偵測器的毛病（閃爍漏檢、框切掉腳造成腳點誤差（中位數約 4.5% 框高、p90 約 22%，時間上高度相關）、
 *          一人被切成兩框、靠近的兩人併成一框、每個框附顏色直方圖 hist）。用獨立的亂數序列，關掉時結果和舊版完全相同 }。
 * 回傳 { truth, raw, camera }。
 */
export function simulateMatch(opts = {}) {
  const rng = makeRng(opts.seed ?? 1);
  const camSpec = typeof opts.camera === 'object' ? opts.camera : CAMERAS[opts.camera || 'endline'];
  const cam = cameraFromPose(camSpec);
  const fps = opts.fps || 30;
  const netH = opts.netHeight ?? NET_HEIGHT.men;
  const k = opts.k ?? DRAG_K;
  const jumpsOn = opts.jumps ?? true;
  const nRallies = opts.rallies ?? (opts.duration ? 1000 : 5);
  const tEnd = opts.duration ?? Infinity;

  // 球員
  const players = [];
  for (const team of ['A', 'B']) for (let i = 0; i < 6; i++) players.push({ id: players.length + 1, team, slot: i, role: ROLES[i], height: rng.uniform(1.75, 2.0), jumps: [] });
  const rot = { A: 0, B: 0 };   // 輪轉：slot i 在位置 ((i + rot) % 6) + 1
  const posOf = (pl) => ((pl.slot + 6 - rot[pl.team]) % 6) + 1;
  for (const pl of players) { const b = BASE[posOf(pl)]; pl.path = new Path(mir(pl.team, b[0], b[1]), rng); }
  const teamPl = (team) => players.filter(p => p.team === team);
  const byPos = (team, pos) => teamPl(team).find(p => posOf(p) === pos);

  const flights = [], contacts = [], landings = [], rallies = [];
  let t = 1.0, serving = rng.chance(0.5) ? 'A' : 'B';

  const addJump = (pl, tc, h) => { if (jumpsOn) pl.jumps.push({ t0: tc - 0.33, dur: 0.66, h }); };
  const setPhase = (team, phase, tFrom) => {
    for (const pl of teamPl(team)) {
      const front = isFront(posOf(pl));
      const p = spotFor(team, pl.role, front, phase);
      pl.path.moveTo([p[0] + rng.normal(0, 0.25), p[1] + rng.normal(0, 0.25)], tFrom + rng.uniform(0, 0.25));
    }
  };

  // 飛行：從 p0 在 t0 出發，T 秒後到 p1
  const fly = (p0, p1, T, t0, type, from) => {
    const v0 = shoot(p0, p1, T, k);
    const f = { t0, t1: t0 + T, p0, v0, type, from };
    flights.push(f);
    return f;
  };
  // 檢查過網：回傳 { ok, z, y }
  const crossCheck = (p0, v0, T) => {
    let cp = p0, cv = v0, tt = 0;
    const h = 1 / 300;
    while (tt < T) {
      const [np, nv] = propagate(cp, cv, h, k, h);
      if ((cp[0] < 0) !== (np[0] < 0)) {
        const a = cp[0] / (cp[0] - np[0]);
        const z = cp[2] + a * (np[2] - cp[2]), y = cp[1] + a * (np[1] - cp[1]);
        return { crosses: true, ok: z > netH + BALL_R + 0.05 && Math.abs(y) < HALF_WID - BALL_R, z, y };
      }
      cp = np; cv = nv; tt += h;
    }
    return { crosses: false, ok: true };
  };
  const speedOf = (v) => Math.hypot(v[0], v[1], v[2]);
  // 依目標球速找飛行時間：取低弧線那一支（時間由短往長掃，球速先降後升；取第一個降到目標以下的區間再二分）。
  // 目標球速低於能達到的最低球速時，取最低球速的時間。
  const timeForSpeed = (p0, p1, speed) => {
    const sp = (T) => speedOf(shoot(p0, p1, T, k));
    let a = 0.15, sa = sp(a);
    if (sa <= speed) return a;
    for (let T = a + 0.05; T <= 3.0; T += 0.05) {
      const sT = sp(T);
      if (sT <= speed) {
        let lo = a, hi = T;
        for (let it = 0; it < 8; it++) { const m = (lo + hi) / 2; if (sp(m) <= speed) hi = m; else lo = m; }
        return hi;
      }
      if (sT > sa) return a;   // 已過最低點
      a = T; sa = sT;
    }
    return a;
  };
  const handPoint = (pl, tc, z, toward, off = 0.3) => {
    const q = pl.path.at(tc);
    const d = Math.hypot(toward[0] - q[0], toward[1] - q[1]) || 1;
    return [q[0] + off * (toward[0] - q[0]) / d, q[1] + off * (toward[1] - q[1]) / d, z];
  };
  const ownSide = (team, p, margin = 0.3) => (team === 'A' ? p[0] <= -margin : p[0] >= margin);

  for (let r = 0; r < nRallies && t < tEnd; r++) {
    const rally = { index: r, serveTeam: serving, contacts: [], t0: t };
    const recv = otherTeam(serving);
    // 準備：發球隊在基本站位，發球員走到端線後；接發隊接發站位
    const server = byPos(serving, 1);
    const sgn = serving === 'A' ? -1 : 1;
    const servePos = [sgn * rng.uniform(10.0, 11.0), sgn * -rng.uniform(1.0, 3.5) * (rng.chance(0.3) ? -1 : 1)];
    for (const pl of teamPl(serving)) {
      if (pl === server) continue;
      const b = BASE[posOf(pl)];
      const q = mir(serving, b[0], b[1]);
      pl.path.moveTo([q[0] + rng.normal(0, 0.3), q[1] + rng.normal(0, 0.3)], t);
    }
    let tReady = server.path.moveTo(servePos, t, 1.0);
    for (const pl of teamPl(recv)) {
      const pos = posOf(pl), b = BASE[pos];
      let q = mir(recv, b[0], b[1]);
      if (pl.role === 'S') q = mir(recv, -2.2, -1.8);
      else if (isFront(pos)) q = mir(recv, -4.2, b[1]);
      else q = mir(recv, -6.3, b[1]);
      tReady = Math.max(tReady, pl.path.moveTo([q[0] + rng.normal(0, 0.3), q[1] + rng.normal(0, 0.3)], t));
    }
    // 拋球
    const jumpServe = rng.chance(0.35);
    const tToss = Math.max(tReady + rng.uniform(0.8, 1.6), t + 2.5);
    const sp = server.path.at(tToss);
    const dirIn = -sgn;   // 往球場內的 x 方向
    const tossFrom = [sp[0] + dirIn * 0.25, sp[1], jumpServe ? 1.9 : 1.5];
    const zc = jumpServe ? rng.uniform(3.0, 3.35) : rng.uniform(2.55, 2.9);
    const apex = zc + (jumpServe ? rng.uniform(1.0, 1.8) : rng.uniform(0.3, 0.8));
    const vup = Math.sqrt(2 * 9.81 * (apex - tossFrom[2]));
    const Ttoss = (vup + Math.sqrt(2 * 9.81 * (apex - zc))) / 9.81;
    const tServe = tToss + Ttoss;
    const fwd = jumpServe ? rng.uniform(0.8, 1.4) : rng.uniform(0.05, 0.3);
    if (jumpServe) server.path.arriveAt([sp[0] + dirIn * fwd, sp[1]], tServe, tToss);
    let cur = [tossFrom[0] + dirIn * fwd, tossFrom[1], zc];
    fly(tossFrom, cur, Ttoss, tToss, 'toss', server.id);
    if (jumpServe) addJump(server, tServe, rng.uniform(0.5, 0.75));
    let tc = tServe;
    const pushContact = (pl, type, p, tt) => {
      const c = { t: tt, p, playerId: pl.id, team: pl.team, type, rally: r };
      contacts.push(c); rally.contacts.push(contacts.length - 1);
      return c;
    };
    pushContact(server, 'serve', cur, tc);
    // 發球後：雙方換到比賽站位（前排換位會產生交錯）
    setPhase(serving, 'defense', tc + 0.2);

    // 狀態機：決定下一個觸球
    let lastTeam = serving, lastType = 'serve', touches = 0, attacker = server;
    let ended = false, guard = 0, exchanges = 0;
    while (!ended && guard++ < 40) {
      // ---- 發球或攻擊：飛向對方（或出界／落地／攔網）----
      if (lastType === 'serve' || lastType === 'attack') {
        const def = otherTeam(lastTeam);
        const fromP = cur;
        const roll = rng.next();
        const isServe = lastType === 'serve';
        const speed = isServe ? (jumpServe ? rng.uniform(19, 25) : rng.uniform(15, 20)) : rng.uniform(17, 27);
        let outcome;
        if (isServe) outcome = roll < 0.08 ? 'out' : roll < 0.16 ? 'kill' : 'dig';
        else outcome = exchanges >= 2 ? (roll < 0.75 ? 'kill' : 'out') : roll < 0.3 ? 'kill' : roll < 0.4 ? 'out' : roll < 0.58 ? 'block' : 'dig';
        let target = null, T = 0, toucher = null, v0 = null;
        for (let attempt = 0; attempt < 40; attempt++) {
          const sg = def === 'A' ? -1 : 1;
          if (outcome === 'kill') target = [sg * rng.uniform(1.5, 8.6), rng.uniform(-4.2, 4.2), BALL_R];
          else if (outcome === 'out') target = rng.chance(0.5) ? [sg * rng.uniform(9.4, 11), rng.uniform(-4, 4), BALL_R] : [sg * rng.uniform(3, 8.5), (rng.chance(0.5) ? 1 : -1) * rng.uniform(4.9, 6.5), BALL_R];
          else if (outcome === 'block') {
            toucher = teamPl(def).filter(p => isFront(posOf(p))).sort((a, b) => Math.abs(a.path.at(tc)[1] - fromP[1]) - Math.abs(b.path.at(tc)[1] - fromP[1]))[0];
            target = [sg * rng.uniform(0.12, 0.3), fromP[1] + rng.uniform(-0.6, 0.6), rng.uniform(2.75, 3.1)];
          } else {
            const cand = teamPl(def).filter(p => !isFront(posOf(p)) || (isServe && p.role !== 'S' && p.role !== 'MB'));
            toucher = rng.pick(cand.length ? cand : teamPl(def));
            const q = toucher.path.at(tc + 0.6);
            target = [q[0] + rng.normal(0, 0.6), q[1] + rng.normal(0, 0.6), rng.uniform(0.45, 1.0)];
            if (!ownSide(def, target, 1.0)) continue;
          }
          const dist = Math.hypot(target[0] - fromP[0], target[1] - fromP[1], target[2] - fromP[2]);
          T = outcome === 'block' ? Math.max(dist / (speed * 0.95), dist / 26) : timeForSpeed(fromP, target, speed);
          if (toucher && outcome !== 'block') {
            const q = toucher.path.arriveAt([target[0], target[1]], tc + T, tc);
            target = [q[0] + rng.normal(0, 0.2), q[1] + rng.normal(0, 0.2), target[2]];
          } else if (toucher) {
            const q = toucher.path.arriveAt([target[0] + (def === 'A' ? -0.35 : 0.35), target[1]], tc + T, tc);
            target = [target[0], q[1] + rng.normal(0, 0.15), target[2]];
            T = Math.max(T, Math.hypot(target[0] - fromP[0], target[1] - fromP[1], target[2] - fromP[2]) / 26);
          }
          v0 = shoot(fromP, target, T, k);
          const cc = crossCheck(fromP, v0, T);
          if (cc.crosses && cc.ok) break;
          v0 = null;
        }
        if (!v0) { outcome = 'kill'; const sg = def === 'A' ? -1 : 1; target = [sg * 6, 0, BALL_R]; T = timeForSpeed(fromP, target, 12); toucher = null; }
        // 對方換防守站位、本方換進攻／保護站位
        setPhase(def, 'defense', tc + 0.1);
        if (outcome === 'kill' || outcome === 'out') {
          const f = fly(fromP, target, T, tc, lastType === 'serve' ? 'serve' : 'attack', lastType === 'serve' ? server.id : attacker.id);
          endRally(f, rally);
          ended = true; break;
        }
        fly(fromP, target, T, tc, isServe ? 'serve' : 'attack', isServe ? server.id : attacker.id);
        tc += T; cur = target;
        if (outcome === 'block') {
          addJump(toucher, tc, rng.uniform(0.45, 0.7));
          pushContact(toucher, 'block', cur, tc);
          lastTeam = def; lastType = 'block';
          // 攔網後的去向：攔死（落在攻方場內）、彈回攻方（攻方再接）、軟化進守方（守方防守）
          const r2 = rng.next();
          const att = otherTeam(def), sa = att === 'A' ? -1 : 1;
          if (r2 < 0.4) {
            const tgt = [sa * rng.uniform(0.5, 3.0), cur[1] + rng.uniform(-2, 2), BALL_R];
            const Tb = timeForSpeed(cur, tgt, rng.uniform(6, 10));
            const f = fly(cur, tgt, Tb, tc, 'block', toucher.id);
            endRally(f, rally); ended = true; break;
          }
          const toTeam = r2 < 0.7 ? att : def;
          const cand = teamPl(toTeam).filter(p => p !== toucher);
          const rec = rng.pick(cand);
          const Tb = rng.uniform(1.0, 1.5);
          const q0 = rec.path.at(tc + Tb);
          let tgt = [q0[0], q0[1], rng.uniform(0.6, 1.1)];
          if (!ownSide(toTeam, tgt, 1.5)) tgt = [(toTeam === 'A' ? -1 : 1) * rng.uniform(2.5, 5), q0[1], tgt[2]];
          const q = rec.path.arriveAt([tgt[0], tgt[1]], tc + Tb, tc);
          tgt = [q[0] + rng.normal(0, 0.2), q[1] + rng.normal(0, 0.2), tgt[2]];
          fly(cur, tgt, Tb, tc, 'block', toucher.id);
          tc += Tb; cur = tgt;
          pushContact(rec, toTeam === att ? 'receive' : 'dig', cur, tc);
          lastTeam = toTeam; lastType = toTeam === att ? 'receive' : 'dig'; touches = 1; attacker = rec;
          setPhase(toTeam, 'offense', tc + 0.1);
          continue;
        }
        pushContact(toucher, isServe ? 'reception' : 'dig', cur, tc);
        lastTeam = def; lastType = isServe ? 'reception' : 'dig'; touches = 1; attacker = toucher;
        setPhase(def, 'offense', tc + 0.1);
        continue;
      }
      // ---- 本方第 1 次觸球之後：舉球 ----
      if (touches === 1) {
        const team = lastTeam;
        const setter = teamPl(team).find(p => p.role === 'S' && p.id !== attacker.id) || teamPl(team).find(p => p.role === 'OPP' && p.id !== attacker.id);
        const T = rng.uniform(1.15, 1.65);
        const sp0 = spotFor(team, 'S', true, 'offense');
        const q = setter.path.arriveAt([sp0[0] + rng.normal(0, 0.4), sp0[1] + rng.normal(0, 0.5)], tc + T, tc);
        const tgt = [q[0], q[1], rng.uniform(2.45, 2.85)];
        if (!ownSide(team, tgt, 0.4)) tgt[0] = team === 'A' ? -0.6 : 0.6;
        fly(cur, tgt, T, tc, lastType, attacker.id);
        tc += T; cur = tgt;
        pushContact(setter, 'set', cur, tc);
        touches = 2; lastType = 'set'; attacker = setter;
        continue;
      }
      // ---- 第 2 次之後：攻擊手 ----
      if (touches === 2) {
        const team = lastTeam;
        const hitters = teamPl(team).filter(p => isFront(posOf(p)) && p.id !== attacker.id);
        const hit = rng.pick(hitters.length ? hitters : teamPl(team).filter(p => p.id !== attacker.id));
        const quick = hit.role === 'MB' && rng.chance(0.6);
        const T = quick ? rng.uniform(0.45, 0.65) : rng.uniform(0.95, 1.45);
        const s = team === 'A' ? -1 : 1;
        const want = hit.role === 'MB' ? [s * rng.uniform(0.6, 1.2), cur[1] + rng.uniform(-1.2, 1.2)] : hit.role === 'OPP' ? [s * rng.uniform(0.8, 1.8), s * -rng.uniform(2.5, 3.8)] : [s * rng.uniform(0.8, 1.8), s * rng.uniform(2.5, 3.8)];
        const q = hit.path.arriveAt([want[0] + s * 0.35, want[1]], tc + T, tc);
        const tgt = [q[0] - s * 0.35, q[1], rng.uniform(3.0, 3.35)];
        fly(cur, tgt, T, tc, 'set', attacker.id);
        tc += T; cur = tgt;
        addJump(hit, tc, rng.uniform(0.55, 0.8));
        pushContact(hit, 'attack', cur, tc);
        touches = 3; lastType = 'attack'; attacker = hit; exchanges++;
        continue;
      }
      break;
    }
    // 回合結束後：得分方發球，換發時輪轉
    rally.t1 = rally.landing ? rally.landing.t : tc;
    rallies.push(rally);
    if (rally.winner && rally.winner !== serving) { serving = rally.winner; rot[serving] = (rot[serving] + 1) % 6; }
    t = (rally.ballOut ?? tc) + rng.uniform(1.0, 2.0);
    if (opts.duration && r === nRallies - 1) break;
  }

  // 回合以落地結束：飛行終點就是落點（目標設在 z = 球半徑），之後反彈一小段就消失（球被撿走）
  function endRally(f, rally) {
    const [pe, v1] = propagate(f.p0, f.v0, f.t1 - f.t0, k);
    const inside = Math.abs(pe[0]) <= HALF_LEN && Math.abs(pe[1]) <= HALF_WID;
    const lastC = contacts[contacts.length - 1];
    const sideTeam = pe[0] < 0 ? 'A' : 'B';
    const land = { t: f.t1, p: pe, v: v1, in: inside, winner: inside ? otherTeam(sideTeam) : otherTeam(lastC.team), rally: rally.index };
    landings.push(land);
    rally.landing = land; rally.winner = land.winner;
    const vb = [v1[0] * 0.6, v1[1] * 0.6, -v1[2] * 0.55];
    const [pb, vb2] = propagate(pe, vb, 0.02, k);
    const hit = untilHeight(pb, vb2, BALL_R, 2, k);
    const Tb = Math.min(hit ? hit.t + 0.02 : 0.8, rng.uniform(0.5, 0.9));
    flights.push({ t0: f.t1, t1: f.t1 + Tb, p0: pe, v0: vb, type: 'bounce', from: null });
    rally.ballOut = f.t1 + Tb;
  }

  const duration = Math.max(t, opts.duration || 0);
  const nFrames = Math.floor(duration * fps);

  // ---- 真值取樣 ----
  const jumpZ = (pl, tt) => {
    for (const j of pl.jumps) if (tt >= j.t0 && tt <= j.t0 + j.dur) { const a = (tt - j.t0) / j.dur; return 4 * j.h * a * (1 - a); }
    return 0;
  };
  // 身體不能重疊：以 50 Hz 取樣路徑，兩人距離小於 MIN_SEP 就往兩邊推開，再把推開量在時間上平滑（避免瞬移）
  const SEP_DT = 0.02, MIN_SEP = 0.75, nS = Math.ceil(duration / SEP_DT) + 2;
  const base = players.map(pl => Array.from({ length: nS }, (_, i) => pl.path.at(i * SEP_DT)));
  let off = players.map(() => Array.from({ length: nS }, () => [0, 0]));
  for (let iter = 0; iter < 12; iter++) {
    const push = players.map(() => Array.from({ length: nS }, () => [0, 0]));
    for (let s = 0; s < nS; s++) for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) {
      const a = base[i][s], b = base[j][s];
      const ax = a[0] + off[i][s][0], ay = a[1] + off[i][s][1], bx = b[0] + off[j][s][0], by = b[1] + off[j][s][1];
      let dx = ax - bx, dy = ay - by, d = Math.hypot(dx, dy);
      if (d >= MIN_SEP * 1.15) continue;
      if (d < 1e-6) { dx = 1; dy = 0; d = 1e-6; }
      const m = (MIN_SEP * 1.15 - d) / 2;
      push[i][s][0] += m * dx / d; push[i][s][1] += m * dy / d;
      push[j][s][0] -= m * dx / d; push[j][s][1] -= m * dy / d;
    }
    // 時間平滑（±0.5 s 三角窗）
    const hw = Math.round(0.5 / SEP_DT);
    off = off.map((o, i) => o.map((v, s) => {
      let sx = 0, sy = 0, sw = 0;
      for (let k = -hw; k <= hw; k++) {
        const q = s + k; if (q < 0 || q >= nS) continue;
        const w = hw + 1 - Math.abs(k);
        sx += w * push[i][q][0]; sy += w * push[i][q][1]; sw += w;
      }
      return [v[0] + 1.2 * sx / sw, v[1] + 1.2 * sy / sw];
    }));
  }
  const playerAt = (id, tt) => {
    const pl = players[id - 1], q = pl.path.at(tt);
    const f = Math.max(0, Math.min(nS - 1.001, tt / SEP_DT)), i0 = Math.floor(f), a = f - i0, o = off[id - 1];
    return [q[0] + o[i0][0] * (1 - a) + o[i0 + 1][0] * a, q[1] + o[i0][1] * (1 - a) + o[i0 + 1][1] * a, jumpZ(pl, tt)];
  };
  flights.sort((a, b) => a.t0 - b.t0);
  const ballAt = (tt) => {
    for (const f of flights) if (tt >= f.t0 && tt <= f.t1) { const [p, v] = propagate(f.p0, f.v0, tt - f.t0, k); return { p, v, flight: f }; }
    return null;
  };

  // ---- 觀測：球員框（約 12 Hz）與球候選點（每格）----
  const B = { sigma: 1.5, miss: 0.15, nFalse: 5, falseMix: [0.4, 0.4, 0.2], ...(opts.ball || {}) };
  const D = { fps: 12, sigma: 2.0, miss: 0.10, falseMax: 2, offCourt: 2, occlusion: true, ...(opts.det || {}) };
  const W = cam.width, Hh = cam.height;
  const inImg = (q, m = 0) => q && q[0] >= -m && q[0] < W + m && q[1] >= -m && q[1] < Hh + m;
  const offCourtPeople = [[0.3, -6.2], [-5.5, 6.8], [9.8, -5.6], [-9.8, 5.6]].slice(0, D.offCourt).map((p, i) => ({ id: -(i + 1), p, height: 1.75 }));
  const statics = Array.from({ length: 4 }, () => [rng.uniform(0, W), rng.uniform(0, Hh * 0.6)]);
  const sources = [];
  const frames = [], ballTruthIdx = new Int32Array(nFrames).fill(-1);
  const detTimes = new Set();
  for (let kf = 0; ; kf++) { const fi = Math.round(kf * fps / D.fps); if (fi >= nFrames) break; detTimes.add(fi); }
  const boxOf = (x, y, zf, hgt) => {
    const foot = project(cam, [x, y, zf]), head = project(cam, [x, y, zf + hgt]);
    if (!foot || !head) return null;
    return { foot, h: foot[1] - head[1] };
  };
  const truthPlayersPerDet = [];
  // 擬真偵測器模式：獨立亂數、每人的閃爍狀態、每人的衣服顏色直方圖（同隊相近）
  const rr = makeRng((opts.seed ?? 1) * 7919 + 17), flick = new Map(), hists = new Map();
  const depthOf = (X) => cam.R[2][0] * X[0] + cam.R[2][1] * X[1] + cam.R[2][2] * X[2] + cam.t[2];
  for (let fi = 0; fi < nFrames; fi++) {
    const tt = fi / fps;
    const fr = { t: tt, persons: null, balls: [] };
    // 球
    const b = ballAt(tt);
    if (b && b.p[2] > -0.05) {
      const q = project(cam, b.p);
      if (inImg(q) && !rng.chance(B.miss)) {
        // 半徑：動態模糊讓偵測到的半徑偏大一點
        fr.balls.push({ u: q[0] + rng.normal(0, B.sigma), v: q[1] + rng.normal(0, B.sigma), r: Math.max(1.5, cam.f * BALL_R / depthOf(b.p) * rng.uniform(0.8, 1.3)), score: rng.uniform(0.5, 1), _true: true });
      }
    }
    // 假候選點：一組「來源」，每個有壽命；雜點每格重抽
    while (sources.length < B.nFalse) {
      const r2 = rng.next(), mix = B.falseMix;
      if (r2 < mix[0]) sources.push({ kind: 'clutter', until: tt });
      // 身上的（頭、手、膝蓋）：像素半徑和同深度的球差不多；靜止的（燈、看板）：半徑固定
      else if (r2 < mix[0] + mix[1]) sources.push({ kind: 'body', pl: rng.int(1, 12), dz: rng.uniform(1.2, 2.3), dx: rng.normal(0, 0.25), dy: rng.normal(0, 0.25), rs: rng.uniform(0.8, 1.5), until: tt + rng.uniform(0.3, 2.0) });
      else sources.push({ kind: 'static', q: rng.pick(statics), r: rng.uniform(2.5, 7), until: tt + rng.uniform(0.5, 3.0) });
    }
    for (const s of sources) {
      let q = null, r = rng.uniform(2, 7);
      if (s.kind === 'clutter') q = [rng.uniform(0, W), rng.uniform(Hh * 0.2, Hh)];
      else if (s.kind === 'body') {
        const pp = playerAt(s.pl, tt), X = [pp[0] + s.dx, pp[1] + s.dy, pp[2] + s.dz];
        q = project(cam, X);
        if (q) { q = [q[0] + rng.normal(0, 1.0), q[1] + rng.normal(0, 1.0)]; r = Math.max(1.5, cam.f * BALL_R * s.rs / depthOf(X) * rng.uniform(0.9, 1.1)); }
      } else { q = [s.q[0] + rng.normal(0, 0.7), s.q[1] + rng.normal(0, 0.7)]; r = s.r * rng.uniform(0.9, 1.1); }
      if (inImg(q)) fr.balls.push({ u: q[0], v: q[1], r, score: rng.uniform(0.2, 0.9) });
    }
    for (let i = sources.length - 1; i >= 0; i--) if (sources[i].until <= tt) sources.splice(i, 1);
    // 打亂順序並記下真球的索引
    for (let i = fr.balls.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [fr.balls[i], fr.balls[j]] = [fr.balls[j], fr.balls[i]]; }
    fr.balls = fr.balls.slice(0, 10);
    fr.balls.forEach((c, i) => { if (c._true) ballTruthIdx[fi] = i; delete c._true; });
    // 球員框
    if (detTimes.has(fi)) {
      const gt = [];
      const vis = [];
      for (const pl of players) {
        const p = playerAt(pl.id, tt);
        gt.push({ id: pl.id, team: pl.team, x: p[0], y: p[1], z: p[2] });
        const bx = boxOf(p[0], p[1], p[2], pl.height);
        if (!bx || !inImg(bx.foot, 20)) continue;
        const depth = cam.R[2][0] * p[0] + cam.R[2][1] * p[1] + cam.t[2];
        vis.push({ id: pl.id, bx, depth });
      }
      for (const oc of offCourtPeople) {
        const bx = boxOf(oc.p[0] + rng.normal(0, 0.05), oc.p[1] + rng.normal(0, 0.05), 0, oc.height);
        if (bx && inImg(bx.foot, 20)) vis.push({ id: oc.id, bx, depth: 1e3 });
      }
      const persons = [];
      if (D.realistic) { persons.push(...realisticDets(vis, rr, flick, D, hists)); fr.persons = persons; truthPlayersPerDet.push({ t: tt, players: gt }); frames.push(fr); continue; }
      for (const a of vis) {
        if (rng.chance(D.miss)) continue;
        if (D.occlusion && a.id > 0) {
          // 被前面（離相機較近）的人擋住大半時，有一半機會漏檢
          const occ = vis.some(o => o !== a && o.depth < a.depth && Math.abs(o.bx.foot[0] - a.bx.foot[0]) < 0.25 * a.bx.h && o.bx.foot[1] > a.bx.foot[1] - 0.3 * a.bx.h);
          if (occ && rng.chance(0.5)) continue;
        }
        const h = a.bx.h * (1 + rng.normal(0, 0.04)), w = 0.42 * h;
        const fu = a.bx.foot[0] + rng.normal(0, D.sigma), fv = a.bx.foot[1] + rng.normal(0, D.sigma);
        persons.push({ x: fu - w / 2, y: fv - h, w, h, score: rng.uniform(0.5, 0.98) });
      }
      const nf = rng.int(0, D.falseMax);
      for (let i = 0; i < nf; i++) {
        const gx = rng.uniform(-HALF_LEN - 2, HALF_LEN + 2), gy = rng.uniform(-HALF_WID - 2, HALF_WID + 2);
        const bx = boxOf(gx, gy, 0, rng.uniform(1.0, 1.9));
        if (!bx || !inImg(bx.foot)) continue;
        const h = bx.h, w = 0.42 * h;
        persons.push({ x: bx.foot[0] - w / 2, y: bx.foot[1] - h, w, h, score: rng.uniform(0.3, 0.7) });
      }
      for (let i = persons.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [persons[i], persons[j]] = [persons[j], persons[i]]; }
      fr.persons = persons;
      truthPlayersPerDet.push({ t: tt, players: gt });
    }
    frames.push(fr);
  }

  // 真值：每段飛行在影格上的觀測數（給測試挑「傳球／舉球」「發球／扣球」）
  for (const f of flights) {
    let n = 0;
    for (let fi = Math.ceil(f.t0 * fps); fi <= Math.floor(f.t1 * fps) && fi < nFrames; fi++) if (ballTruthIdx[fi] >= 0) n++;
    f.nObs = n;
  }
  const truth = {
    camera: cam, cameraSpec: camSpec, netHeight: netH, k, fps, duration: nFrames / fps,
    players: players.map(p => ({ id: p.id, team: p.team, role: p.role, height: p.height })),
    playerAt, ballAt, flights, contacts, landings, rallies, ballTruthIdx, detFrames: truthPlayersPerDet,
    offCourtPeople,
  };
  truth.crossings = countCrossings(truthPlayersPerDet);
  const raw = { fps, width: cam.width, height: cam.height, netHeight: netH, frames, simulated: true };
  return { truth, raw, camera: cam };
}

/**
 * 計算球員交錯次數：同一對球員的左右（或前後）順序對調，且對調當下另一個方向的距離 < 1 m。
 * （兩人的路徑在 1 m 內交叉而過，最容易造成追蹤 ID 交換。）
 */
export function countCrossings(detFrames) {
  let n = 0;
  if (detFrames.length < 2) return 0;
  const m = detFrames[0].players.length;
  for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
    // 遲滯：差距超過 0.4 m 才算確定的順序，避免兩人並排晃動時重複計數
    let sx = 0, sy = 0, minDy = Infinity, minDx = Infinity;
    for (const fr of detFrames) {
      const a = fr.players[i], b = fr.players[j];
      const dx = a.x - b.x, dy = a.y - b.y;
      minDy = Math.min(minDy, Math.abs(dy)); minDx = Math.min(minDx, Math.abs(dx));
      // minDy：上一次確定 x 順序以來 |dy| 的最小值（含這一格）
      if (Math.abs(dx) > 0.4) {
        const s = Math.sign(dx);
        if (sx && s !== sx && minDy < 1.0) n++;
        sx = s; minDy = Math.abs(dy);
      }
      if (Math.abs(dy) > 0.4) {
        const s = Math.sign(dy);
        if (sy && s !== sy && minDx < 1.0) n++;
        sy = s; minDx = Math.abs(dx);
      }
    }
  }
  return n;
}
