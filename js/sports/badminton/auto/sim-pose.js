// 「細看」的合成真值（docs/badminton/SCIENCE_SPEC.md C.1）：近端一位球員的 3D 關節點，依腳本加入起跳（拋體重心、已知滯空、可選落地屈膝）、
// 分腿墊步、跨步（已知步幅與髖降）、啟動（已知延遲與加速度）、跑動（單腳離地），經虛擬相機（高 1.6／3／5 m）投影，
// 幀率 25／30／60，加像素雜訊、掉點、起落地附近的模糊（那兩格雜訊加倍）。輸出 A.6 的 detail 格式與真值。純函式，Node 與瀏覽器共用。
//
//   simulatePose(opts) → { fps, cam, camHeight, frames:[{ t, lm:[[u,v,vis]×33]|null }], truth }
//     opts：{ seed, fps（預設 25）, camHeight（預設 1.6）, camera（cameraFromPose 的參數，優先）, px（像素雜訊 σ，預設 2）, drop（掉點比例，預設 0.05）,
//             blur（起落地附近雜訊加倍，預設 true）, duration（秒）, t0（預設 0）, H（身高，預設 1.78）, base:{x,y}（站位，球場座標、近端 y<0）,
//             path(t) → {x,y}（另給地面軌跡，例如 sim.js 的真值；有給時 base／starts／runs 不用）,
//             jumps:[{ t（起跳時刻）, h（重心上升 m）, bent（落地屈膝 m，0＝和起跳同姿勢）}], splits:[{ t（落地時刻）, h }],
//             lunges:[{ t（最低點）, stride（兩腳距離 m）, drop（髖降比例）, dir:[dx,dy] }], starts:[{ tHit, delay, accel, dir:[dx,dy], dur }],
//             runs:[{ t0, t1, speed, dir:[dx,dy] }] }
//     truth：{ H, hipZ0, legLen, jumps:[{ tTo, tLand, tf, h, hipRise, bent }], splits:[{ tTo, tLand, h }], lunges:[{ t, stride, hipDrop, dropFrac }],
//              starts:[{ tHit, tOnset, d05 }], ground:[[t, x, y]]（兩腳中點，球場座標）}
//   simDetail(opts) → { match, detail, cam, truth, sim }：一個單打回合（近端＝我方），對方擊球在每一次啟動的 tHit、自己擊球在每一跳與跨步
import { makeRng } from '../../volleyball/sim.js';
import { project } from '../../volleyball/calib.js';
import { simCamera } from './sim.js';
import { HALF_LEN } from './court.js';
import { createMatch, validateMatch } from '../model.js';
import { playersOf } from '../vocab.js';

export const G = 9.80665;
const ANKLE_Z = 0.08, HEEL_Z = 0.05, TOE_Z = 0.03, STANCE_W = 0.34;

/** 虛擬相機：近端底線後方 2.5 m、高 h。 */
export function poseCamera(h = 1.6, size = { width: 1280, height: 720 }) {
  return simCamera({ position: [0.25, -HALF_LEN - 2.5, h], lookAt: [0, -1.2, h > 2.2 ? 0.4 : 0.9], hfovDeg: 70 }, size);
}

const smooth01 = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const unitV = (d) => { const n = Math.hypot(d[0], d[1]) || 1; return [d[0] / n, d[1] / n]; };

/** 一跳的時間結構：起跳速度、滯空（落地屈膝 bent 公尺時重心落得比起跳低 bent 才著地）。 */
export function jumpTiming(h, bent = 0) {
  const v0 = Math.sqrt(2 * G * h);
  const tf = (v0 + Math.sqrt(v0 * v0 + 2 * G * bent)) / G;
  return { v0, tf };
}

export function simulatePose(opts = {}) {
  const R = makeRng((opts.seed ?? 1) * 4099 + 7);
  const fps = opts.fps ?? 25, dt = 1 / fps;
  const camHeight = opts.camHeight ?? 1.6;
  const cam = opts.cam || (opts.camera ? simCamera(opts.camera) : poseCamera(camHeight));
  const px = opts.px ?? 2, drop = opts.drop ?? 0.05, blur = opts.blur !== false;
  const H = opts.H ?? 1.78, hipZ0 = 0.53 * H, legLen = hipZ0;
  const t0 = opts.t0 ?? 0, duration = opts.duration ?? 6;
  const base = opts.base || { x: 0.3, y: -3.35 };
  const jumps = (opts.jumps || []).map(j => ({ ...j, bent: j.bent || 0, ...jumpTiming(j.h, j.bent || 0) }));
  const splits = (opts.splits || []).map(s => { const tf = 2 * Math.sqrt(2 * G * s.h) / G; return { ...s, tTo: s.t - tf, tf }; });
  const lunges = (opts.lunges || []).map(l => ({ ...l, dir: unitV(l.dir || [0, 1]) }));
  const starts = (opts.starts || []).map(s => ({ dur: 0.5, accel: 4, ...s, dir: unitV(s.dir || [1, 0]), tOnset: s.tHit + s.delay }));
  const runs = (opts.runs || []).map(r => ({ ...r, dir: unitV(r.dir || [1, 0]) }));

  // ---------- 地面上的身體位置（兩腳中點）----------
  const sway = [0, 1].map(() => ({ a: R.uniform(0.01, 0.025), w: R.uniform(0.6, 1.6), p: R.uniform(0, 6.3) }));
  function bodyGround(t) {
    if (opts.path) return opts.path(t);
    let x = base.x, y = base.y;
    for (const w of sway) { x += w.a * Math.sin(w.w * t + w.p); y += w.a * Math.cos(w.w * 0.7 * t + w.p); }
    for (const s of starts) {
      const u = t - s.tOnset;
      if (u <= 0) continue;
      // 等加速 dur 秒，之後等速 0.25 秒、再減速到停（啟動的真值只看前 0.5 秒）
      const v1 = s.accel * s.dur, uc = Math.min(u, s.dur);
      let d = 0.5 * s.accel * uc * uc;
      if (u > s.dur) { const u2 = Math.min(u - s.dur, 0.25); d += v1 * u2; }
      if (u > s.dur + 0.25) { const u3 = Math.min(u - s.dur - 0.25, v1 / 6); d += v1 * u3 - 3 * u3 * u3; }
      x += s.dir[0] * d; y += s.dir[1] * d;
    }
    for (const r of runs) {
      const u = Math.max(0, Math.min(t, r.t1) - r.t0);
      x += r.dir[0] * r.speed * u; y += r.dir[1] * r.speed * u;
    }
    for (const l of lunges) {
      const u = t - l.t;
      // 跨步：身體往前移步幅的一半，之後回來
      const out = u < -0.3 ? 0 : u < 0 ? smooth01((u + 0.3) / 0.3) : u < 0.15 ? 1 : 1 - smooth01((u - 0.15) / 0.45);
      x += l.dir[0] * (l.stride - STANCE_W) / 2 * out; y += l.dir[1] * (l.stride - STANCE_W) / 2 * out;
    }
    return { x, y };
  }

  // ---------- 垂直：身體的上升（跳）、屈膝下降、腳的離地高度 ----------
  function vertical(t) {
    let zb = 0, crouch = 0, tuck = 0, fL = 0, fR = 0, air = false;
    for (const j of jumps) {
      const u = t - j.t;
      if (u > -0.35 && u <= 0) crouch = Math.max(crouch, 0.1 * Math.sin(Math.PI * (u + 0.35) / 0.35));   // 反向動作
      if (u > 0 && u < j.tf) {
        air = true;
        zb = j.v0 * u - 0.5 * G * u * u;
        // 落地屈膝：下降段腳往上收 bent，著地時重心比起跳低 bent
        tuck = j.bent * smooth01((u - j.v0 / G) / Math.max(1e-3, j.tf - j.v0 / G));
      }
      if (u >= j.tf && u < j.tf + 0.5) crouch = Math.max(crouch, (j.bent + 0.02) * (1 - smooth01((u - j.tf) / 0.5)));
    }
    for (const s of splits) {
      const u = t - s.tTo;
      if (u > 0 && u < s.tf) { air = true; const v0 = Math.sqrt(2 * G * s.h); zb = v0 * u - 0.5 * G * u * u; }
    }
    for (const l of lunges) {
      const u = t - l.t;
      const k = u < -0.3 ? 0 : u < 0 ? smooth01((u + 0.3) / 0.3) : u < 0.15 ? 1 : 1 - smooth01((u - 0.15) / 0.45);
      crouch = Math.max(crouch, l.drop * hipZ0 * k);
    }
    if (air) { fL = Math.max(0, zb + tuck); fR = fL; }
    else {
      // 跑動：兩腳輪流，擺動腳離地（單腳），不是起跳
      for (const r of runs) {
        if (t < r.t0 || t > r.t1) continue;
        const ph = ((t - r.t0) / 0.32) % 2;
        const sw = Math.sin(Math.PI * (ph % 1));
        if (ph < 1) fL = Math.max(fL, 0.12 * sw); else fR = Math.max(fR, 0.12 * sw);
      }
    }
    return { zb: air ? zb : 0, crouch, fL, fR, air };
  }

  // 兩腳的地面位置：站姿寬 STANCE_W（左右），跨步時前腳沿 dir 跨出
  function feet(t, g) {
    let fx = 0, fy = 1;   // 面向網（+y）
    const lx = -fy, ly = fx;
    let L = { x: g.x + lx * STANCE_W / 2, y: g.y + ly * STANCE_W / 2 }, Rr = { x: g.x - lx * STANCE_W / 2, y: g.y - ly * STANCE_W / 2 };
    for (const l of lunges) {
      const u = t - l.t;
      const out = u < -0.3 ? 0 : u < 0 ? smooth01((u + 0.3) / 0.3) : u < 0.15 ? 1 : 1 - smooth01((u - 0.15) / 0.45);
      if (!out) continue;
      // 右腳在前（持拍手同側）：兩腳從站姿移到沿 dir 相距 stride 的位置（最低點時兩腳距離剛好是 stride）
      const Rt = { x: g.x + l.dir[0] * l.stride / 2, y: g.y + l.dir[1] * l.stride / 2 }, Lt = { x: g.x - l.dir[0] * l.stride / 2, y: g.y - l.dir[1] * l.stride / 2 };
      Rr = { x: Rr.x + (Rt.x - Rr.x) * out, y: Rr.y + (Rt.y - Rr.y) * out };
      L = { x: L.x + (Lt.x - L.x) * out, y: L.y + (Lt.y - L.y) * out };
    }
    return { L, R: Rr };
  }

  // ---------- 3D 關節點 ----------
  function joints(t) {
    const g = bodyGround(t), v = vertical(t), f = feet(t, g);
    const hipZ = hipZ0 - v.crouch + v.zb;
    const up = (z) => z - v.crouch + v.zb;
    const P = new Array(33);
    const mx = (f.L.x + f.R.x) / 2, my = (f.L.y + f.R.y) / 2;
    P[0] = [mx, my + 0.09, up(0.93 * H)];
    for (let k = 1; k <= 6; k++) P[k] = [mx + (k <= 3 ? 1 : -1) * (0.02 + 0.01 * (k % 3)), my + 0.08, up(0.95 * H)];
    P[7] = [mx + 0.08, my, up(0.94 * H)]; P[8] = [mx - 0.08, my, up(0.94 * H)];
    P[9] = [mx + 0.025, my + 0.08, up(0.9 * H)]; P[10] = [mx - 0.025, my + 0.08, up(0.9 * H)];
    P[11] = [mx + 0.2, my, up(0.82 * H)]; P[12] = [mx - 0.2, my, up(0.82 * H)];
    P[13] = [mx + 0.27, my + 0.1, up(0.65 * H)]; P[14] = [mx - 0.27, my + 0.1, up(0.65 * H)];
    P[15] = [mx + 0.28, my + 0.25, up(0.55 * H)]; P[16] = [mx - 0.28, my + 0.25, up(0.55 * H)];
    for (let k = 17; k <= 22; k++) { const s = k % 2 ? P[15] : P[16]; P[k] = [s[0], s[1] + 0.06, s[2] - 0.03]; }
    P[23] = [mx + 0.12, my, hipZ]; P[24] = [mx - 0.12, my, hipZ];
    const foot = (F, fz, s) => ({ a: [F.x, F.y, ANKLE_Z + fz], h: [F.x, F.y - 0.07, HEEL_Z + fz], o: [F.x, F.y + 0.15, TOE_Z + fz] });
    const fl = foot(f.L, v.fL, 1), fr = foot(f.R, v.fR, -1);
    P[25] = [(P[23][0] + fl.a[0]) / 2, (P[23][1] + fl.a[1]) / 2 + 0.05, (P[23][2] + fl.a[2]) / 2];
    P[26] = [(P[24][0] + fr.a[0]) / 2, (P[24][1] + fr.a[1]) / 2 + 0.05, (P[24][2] + fr.a[2]) / 2];
    P[27] = fl.a; P[28] = fr.a; P[29] = fl.h; P[30] = fr.h; P[31] = fl.o; P[32] = fr.o;
    return { P, g: { x: mx, y: my }, v, hipZ };
  }

  // ---------- 逐格投影 ----------
  const edges = [];
  for (const j of jumps) edges.push(j.t, j.t + j.tf);
  for (const s of splits) edges.push(s.tTo, s.t);
  const frames = [], ground = [];
  const nF = Math.floor(duration * fps);
  for (let i = 0; i <= nF; i++) {
    const t = +(t0 + i * dt).toFixed(5);
    const J = joints(t);
    ground.push([t, +J.g.x.toFixed(4), +J.g.y.toFixed(4)]);
    if (R.next() < drop) { frames.push({ t, lm: null }); continue; }
    const near = blur && edges.some(e => Math.abs(t - e) <= dt * 1.01);
    const s = px * (near ? 2 : 1);
    const lm = J.P.map(X => { const q = project(cam, X); return q ? [q[0] + R.normal(0, s), q[1] + R.normal(0, s), 0.9] : [0, 0, 0]; });
    frames.push({ t, lm });
  }

  // ---------- 真值 ----------
  const gAt = (t) => { const k = Math.max(0, Math.min(ground.length - 1, Math.round((t - t0) * fps))); return ground[k]; };
  const truth = {
    H, hipZ0, legLen, camHeight,
    jumps: jumps.map(j => ({ tTo: j.t, tLand: j.t + j.tf, tf: j.tf, h: j.h, hipRise: j.h, bent: j.bent })),
    splits: splits.map(s => ({ tTo: s.tTo, tLand: s.t, h: s.h })),
    lunges: lunges.map(l => ({ t: l.t, stride: l.stride, dropFrac: l.drop, hipDrop: l.drop * hipZ0 })),
    starts: starts.map(s => {
      const a = bodyGround(s.tOnset), b = bodyGround(s.tOnset + 0.5);
      return { tHit: s.tHit, tOnset: s.tOnset, delay: s.delay, d05: Math.hypot(b.x - a.x, b.y - a.y) };
    }),
    ground,
  };
  void gAt;
  return { fps, cam, camHeight, frames, truth };
}

/**
 * 一個單打回合的合成細看：近端（我方 Us_A）的 detail、對方擊球（每次啟動的 tHit）與自己擊球（每一跳的最高點附近、每次跨步的最低點）組成的比賽紀錄。
 * opts：simulatePose 的參數，另加 tSrc（對方擊球時刻的來源，預設 'frame'）。回傳 { match, detail, cam, truth, sim }。
 */
export function simDetail(opts = {}) {
  const sim = simulatePose(opts);
  const T = sim.truth;
  const hits = [];
  for (const s of T.starts) hits.push({ t: s.tHit, team: 'Opp' });
  for (const j of T.jumps) hits.push({ t: (j.tTo + j.tLand) / 2, team: 'Us', type: '重殺' });
  for (const l of T.lunges) hits.push({ t: l.t, team: 'Us', type: '放網' });
  hits.sort((a, b) => a.t - b.t);
  // 擊球隊伍由發球方輪流推出來：照時間排好以後，讓隊伍交替（缺的那一方補一拍在中間）
  const seq = [];
  for (const h of hits) {
    if (seq.length && seq.at(-1).team === h.team) seq.push({ t: (seq.at(-1).t + h.t) / 2, team: h.team === 'Us' ? 'Opp' : 'Us', filler: true });
    seq.push(h);
  }
  const t0 = sim.frames[0].t, t1 = sim.frames.at(-1).t;
  const st = seq[0]?.team || 'Us', rt = st === 'Us' ? 'Opp' : 'Us';
  const m0 = createMatch({ discipline: 'MS', firstServer: { team: st, player: playersOf(st, 'MS')[0] }, firstReceiver: { team: rt, player: playersOf(rt, 'MS')[0] }, now: '2026-01-01T00:00:00.000Z', id: 'bm-sim-pose' });
  // 和自動分析接受後的紀錄一樣：有 match.track（每 0.2 秒一筆、比賽座標＝球場座標，近端是我方）與 track.load
  const lo = T.ground.filter((q, i) => i % Math.max(1, Math.round(sim.fps / 5)) === 0).map(q => [q[0], q[1], q[2]]);
  m0.track = { hz: 5, players: { Us_A: lo, Opp_1: lo.map(q => [q[0], -q[1], 3.35 + 0.3 * Math.sin(q[0])]) }, load: { nearTeam: 'Us', sigmaK: { near: 0.02, far: 0.06 } } };
  m0.rallies = [{ tStart: t0, tEnd: t1, shots: seq.map(s => ({ t: +s.t.toFixed(3), type: s.type || null, tSrc: opts.tSrc || 'frame', ...(opts.tSrc === 'audio' || opts.tSrc === 'pose' ? { auto: { conf: 0.8, fields: ['t', 'team', 'player'] } } : {}) })), winner: 'Us' }];
  const v = validateMatch(m0);
  if (!v.ok) throw new Error(v.errors.join('；'));
  const match = v.match;
  const rid = match.rallies[0].id;
  const detail = { fps: sim.fps, rallies: { [rid]: { Us_A: { t: sim.frames.map(f => f.t), lm: sim.frames.map(f => f.lm) } } } };
  return { match, detail, cam: sim.cam, truth: T, sim };
}

/**
 * 給一場已經有 match.track、track.load 的紀錄（例如自動分析的結果）造一份合成細看 detail：每一回合的近端球員沿著紀錄裡的位置移動，
 * 每回合在自己的第一拍起跳（h），第二拍跨步。cam：那場的相機（球場座標）。回傳 { fps, rallies:{ id:{ 代碼:{ t, lm } } } }（介面的測試入口用）。
 */
export function simDetailFor(match, cam, o = {}) {
  const fps = o.fps ?? 25;
  const info = match.track?.load; if (!info) return { fps, rallies: {} };
  const sc = match.meta.sideChanges || [];
  const nearAt = (t) => { let n = info.nearTeam; for (const c of sc) if (c.t <= t) n = c.nearTeam; return n; };
  const detail = { fps, rallies: {} };
  match.rallies.forEach((r, ri) => {
    if (!(r.tEnd > r.tStart)) return;
    const near = nearAt((r.tStart + r.tEnd) / 2);
    const codes = playersOf(near, match.meta.discipline).map(p => `${near}_${p}`);
    detail.rallies[r.id] = {};
    for (const code of codes) {
      const arr = match.track.players[code] || [];
      if (arr.length < 2) continue;
      const at = (t) => { let a = arr[0], b = arr[arr.length - 1]; for (const q of arr) { if (q[0] <= t) a = q; if (q[0] >= t) { b = q; break; } } const w = b[0] === a[0] ? 0 : Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0]))); const p = { x: a[1] + (b[1] - a[1]) * w, y: a[2] + (b[2] - a[2]) * w }; return near === 'Opp' ? { x: -p.x, y: -p.y } : p; };
      const own = r.shots.filter(x => `${x.team}_${x.player}` === code && Number.isFinite(x.t) && x.t - r.tStart > 0.6 && r.tEnd - x.t > 0.8);
      const jumps = own[0] ? [{ t: own[0].t - 0.2, h: o.h ?? 0.32 }] : [];
      const lunges = own[1] ? [{ t: own[1].t, stride: 1.15, drop: 0.25, dir: [0, 1] }] : [];
      const sim = simulatePose({ seed: (o.seed ?? 1) * 101 + ri * 7 + code.length, fps, cam, px: o.px ?? 1.5, drop: 0.03, t0: r.tStart, duration: r.tEnd - r.tStart, path: at, jumps, lunges });
      detail.rallies[r.id][code] = { t: sim.frames.map(f => f.t), lm: sim.frames.map(f => f.lm) };
    }
  });
  return detail;
}
