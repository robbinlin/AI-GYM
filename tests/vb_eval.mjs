// 排球模組的評估工具（單元測試與 tests/vb_report.mjs 共用）：拿模擬真值和分析結果比對。
import { hungarian } from '../js/sports/volleyball/linalg.js';
import { project, imageToGround, calibrate, withGroundSigma } from '../js/sports/volleyball/calib.js';
import { trackPlayers, trackAt } from '../js/sports/volleyball/tracker.js';
import { analyzeVolleyball } from '../js/sports/volleyball/session.js';
import { simulateMatch, simCamera, simCalibClicks, makeRng, countCrossings, IDS_8_2, IDS_CORNERS } from '../js/sports/volleyball/sim.js';
import { HALF_LEN, HALF_WID } from '../js/sports/volleyball/court.js';
import { trajectory } from '../js/sports/volleyball/physics.js';
import { fitSegment } from '../js/sports/volleyball/ball.js';

/** 校正誤差：地面格點（1 m 間距，含界外 1 m）用真相機投影、估計相機反投影回地面，距離的 RMS（m）。 */
export function calibErrors(est, truthCam) {
  let s = 0, n = 0, worst = 0;
  for (let x = -HALF_LEN - 1; x <= HALF_LEN + 1; x += 1) for (let y = -HALF_WID - 1; y <= HALF_WID + 1; y += 1) {
    const q = project(truthCam, [x, y, 0]);
    if (!q || q[0] < 0 || q[0] > truthCam.width || q[1] < 0 || q[1] > truthCam.height) continue;
    const g = imageToGround(est, q[0], q[1], 0);
    const d = g ? Math.hypot(g[0] - x, g[1] - y) : 99;
    s += d * d; n++; worst = Math.max(worst, d);
  }
  const C = truthCam.C, dC = Math.hypot(est.C[0] - C[0], est.C[1] - C[1], est.C[2] - C[2]);
  return { groundRms: Math.sqrt(s / n), groundMax: worst, camPosRel: dC / Math.hypot(C[0], C[1], C[2]), focalRel: Math.abs(est.f - truthCam.f) / truthCam.f };
}

/**
 * 追蹤評估（CLEAR-MOT）：在每個偵測時刻，真值球員與可見追蹤用匈牙利法配對（距離門檻 thr m）。
 * camera 有給時，腳點不在畫面內的真值球員不列入（標準作法：只評估視野內的目標）。
 * 回傳 { rmse, mota, idsw, fn, fp, gt, teamOk, teamErrors, majority }。
 * idsw：某位真值球員配到的追蹤 id 和上一次配到的不同（含斷掉後換新 id）。
 */
export function evalTracking(tracks, detFrames, { thr = 1.0, tMax = Infinity, camera = null } = {}) {
  const vis = tracks.filter(t => t.visible);
  let se = 0, nm = 0, fn = 0, fp = 0, idsw = 0, gt = 0;
  const lastId = new Map(), votes = new Map();
  for (const fr of detFrames) {
    if (fr.t > tMax) break;
    const hyp = [];
    for (const tr of vis) { const p = trackAt(tr, fr.t, 0); if (p) hyp.push({ tr, p }); }
    // 不在畫面裡（腳點投影在影像外）的球員不列入真值：追蹤不可能看到他
    const g = camera ? fr.players.filter(p => { const q = project(camera, [p.x, p.y, 0]); return q && q[0] >= 0 && q[0] <= camera.width && q[1] >= 0 && q[1] <= camera.height; }) : fr.players;
    gt += g.length;
    const cost = g.map(a => hyp.map(h => { const d = Math.hypot(a.x - h.p[0], a.y - h.p[1]); return d <= thr ? d : Infinity; }));
    const asg = hungarian(cost);
    const usedH = new Set();
    g.forEach((a, i) => {
      if (asg[i] < 0) { fn++; return; }
      const h = hyp[asg[i]]; usedH.add(asg[i]);
      const d = cost[i][asg[i]];
      se += d * d; nm++;
      const prev = lastId.get(a.id);
      if (prev !== undefined && prev !== h.tr.id) idsw++;
      lastId.set(a.id, h.tr.id);
      const key = h.tr.id;
      if (!votes.has(key)) votes.set(key, new Map());
      const m = votes.get(key); m.set(a.id, (m.get(a.id) || 0) + 1);
    });
    fp += hyp.length - usedH.size;
  }
  // 分隊：每條可見追蹤，依它最常配到的真值球員的隊伍判斷
  const teamOf = new Map(detFrames[0].players.map(p => [p.id, p.team]));
  let teamErrors = 0;
  const majority = new Map();
  for (const tr of vis) {
    const m = votes.get(tr.id);
    if (!m) continue;
    let best = null, bc = 0;
    for (const [id, c] of m) if (c > bc) { bc = c; best = id; }
    majority.set(tr.id, best);
    if (teamOf.get(best) !== tr.team) teamErrors++;
  }
  return { rmse: Math.sqrt(se / Math.max(1, nm)), mota: 1 - (fn + fp + idsw) / gt, idsw, fn, fp, gt, matched: nm, teamOk: teamErrors === 0, teamErrors, majority };
}

export const fmt = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : String(v));

/**
 * 觸球與事件評估。res：analyzeVolleyball 的結果；truth：模擬真值；trackToGt：追蹤 id → 真值球員 id。
 * 真值觸球和偵測到的事件（不含拋球）用匈牙利法依時間配對（窗 0.25 s）。比例的分母都是「全部真值觸球」（沒配到的算錯）。
 * 回傳 { n, timeOk（|Δt| ≤ 0.07 s 的比例）, playerOk, typeOk, falseEvents, dtList, endOk, winnerOk, nRallies, confusion }。
 */
export function evalEvents(res, truth, trackToGt, { tol = 0.07, win = 0.25 } = {}) {
  const gt = truth.contacts.filter(c => c.t <= truth.duration);
  const ev = res.events.filter(e => e.type !== 'toss');
  const cost = gt.map(g => ev.map(e => { const d = Math.abs(e.t - g.t); return d <= win ? d : Infinity; }));
  const asg = hungarian(cost);
  let timeOk = 0, playerOk = 0, typeOk = 0;
  const dtList = [], confusion = {};
  const matchedEv = new Set();
  gt.forEach((g, i) => {
    if (asg[i] < 0) { confusion[`${g.type}→(漏)`] = (confusion[`${g.type}→(漏)`] || 0) + 1; return; }
    const e = ev[asg[i]]; matchedEv.add(asg[i]);
    const dt = Math.abs(e.t - g.t); dtList.push(dt);
    if (dt <= tol) timeOk++;
    if (e.player != null && trackToGt(e.player) === g.playerId) playerOk++;
    if (e.type === g.type) typeOk++;
    else confusion[`${g.type}→${e.type}`] = (confusion[`${g.type}→${e.type}`] || 0) + 1;
  });
  const falseEvents = ev.filter((_, j) => !matchedEv.has(j)).map(e => ({ t: e.t, type: e.type, conf: e.confidence }));
  // 回合結束：真值落地時間 ±0.3 s 內有偵測到的回合結束，且界內／界外一致
  let endOk = 0, winnerOk = 0;
  const gtR = truth.rallies.filter(r => r.landing && r.landing.t <= truth.duration);
  for (const r of gtR) {
    const d = res.rallies.find(x => Math.abs(x.end - r.landing.t) <= 0.3 && (x.endReason === 'in') === r.landing.in);
    if (d) { endOk++; if (d.winner === r.winner) winnerOk++; }
  }
  const n = gt.length;
  return { n, timeOk: timeOk / n, playerOk: playerOk / n, typeOk: typeOk / n, falseEvents, dtList, endOk: endOk / Math.max(1, gtR.length), winnerOk: winnerOk / Math.max(1, gtR.length), nRallies: gtR.length, nDetRallies: res.rallies.length, confusion };
}

/**
 * 球的評估。ball：solveBall 的結果；truth：模擬真值；cam：分析用的相機（給不含阻力的重擬合）。
 * 每個輸出的飛行段對到「段內真球觀測最多的那一段真值飛行」，回傳每段一筆：
 *   { type, nObs, trueFrac, conf, prior, rmse3d, apexErr, apexErr3d, v0Err, v0ErrNoDrag, v0ErrDragRefit }
 *   rmse3d：段內各觀測時刻的擬合位置和真值的 3D 距離 RMS（只算落在該真值飛行時間內的時刻）。
 *   apexErr：真值最高點落在段內時，擬合最高點和真值最高點的高度差；apexErr3d 為 3D 距離。
 *   v0Err：段起點（觸球後）擬合球速和真值球速的相對誤差。
 *   v0ErrNoDrag／v0ErrDragRefit：同一組觀測，不含阻力（k = 0）／含阻力重擬合（無先驗、不串鏈）的起點球速相對誤差。
 * 另回傳 inlier：{ precision（內點中真球的比例）, recall（可見真球被選為內點的比例）}。
 */
export function evalBall(ball, truth, cam, { pxSigma = 1.5 } = {}) {
  const segs = [];
  let tp = 0, nIn = 0;
  for (const s of ball.segments) {
    const tr = s.obs.filter(o => truth.ballTruthIdx[o.f] === o.i);
    nIn += s.obs.length; tp += tr.length;
    // 對應的真值飛行
    const cnt = new Map();
    for (const o of tr) { const fl = flightAt(truth, o.t); if (fl) cnt.set(fl, (cnt.get(fl) || 0) + 1); }
    let fl = null, bc = 0;
    for (const [f, c] of cnt) if (c > bc) { bc = c; fl = f; }
    if (!fl) { segs.push({ type: null, nObs: s.obs.length, trueFrac: 0, conf: s.confidence }); continue; }
    const times = s.obs.map(o => o.t).filter(t => t >= fl.t0 && t <= fl.t1);
    const { P } = trajectory(s.p, s.v, s.tref, times, s.k);
    let se = 0;
    times.forEach((t, i) => { const g = truth.ballAt(t).p; se += (P[i][0] - g[0]) ** 2 + (P[i][1] - g[1]) ** 2 + (P[i][2] - g[2]) ** 2; });
    const rmse3d = Math.sqrt(se / Math.max(1, times.length));
    // 最高點
    let apexErr = null, apexErr3d = null;
    const ga = apexOf(fl.p0, fl.v0, fl.t0, fl.t1, truth.k);
    if (ga && ga.t > s.tStart && ga.t < s.tEnd && ga.t > fl.t0 + 0.05 && ga.t < fl.t1 - 0.05) {
      const fa = apexOf(s.p, s.v, s.tref, s.tEnd, s.k, s.tStart);
      if (fa) { apexErr = Math.abs(fa.p[2] - ga.p[2]); apexErr3d = Math.hypot(fa.p[0] - ga.p[0], fa.p[1] - ga.p[1], fa.p[2] - ga.p[2]); }
    }
    // 起點球速
    const t0 = Math.max(s.tStart, fl.t0 + 1e-3);
    const vTrue = Math.hypot(...truth.ballAt(t0).v);
    const { V } = trajectory(s.p, s.v, s.tref, [t0], s.k);
    const v0Err = Math.abs(Math.hypot(...V[0]) - vTrue) / vTrue;
    // 同一組觀測，含阻力／不含阻力重擬合
    const obs = s.obs.map(o => ({ c: { f: o.f, i: o.i }, t: o.t, u: o.u, v: o.v, w: 1 / pxSigma }));
    const refit = (k) => { const f = fitSegment(obs, cam, k); if (!f) return null; const { V: W } = trajectory(f.p, f.v, f.tref, [t0], k); return Math.abs(Math.hypot(...W[0]) - vTrue) / vTrue; };
    segs.push({ type: fl.type, flight: fl, nObs: s.obs.length, trueFrac: tr.length / s.obs.length, conf: s.confidence, prior: !!(s.prior && (s.prior.start != null || s.prior.end)), rmse3d, apexErr, apexErr3d, v0Err, v0ErrNoDrag: refit(0), v0ErrDragRefit: refit(truth.k) });
  }
  // 可見的真球觀測數
  let vis = 0;
  for (let f = 0; f < truth.ballTruthIdx.length; f++) if (truth.ballTruthIdx[f] >= 0) vis++;
  return { segs, inlier: { precision: tp / Math.max(1, nIn), recall: tp / Math.max(1, vis), n: nIn } };
}

function flightAt(truth, t) {
  for (const f of truth.flights) if (t >= f.t0 && t <= f.t1) return f;
  return null;
}
// 從 tref 狀態在 [tA, tB] 內找最高點（密集取樣）
function apexOf(p, v, tref, tB, k, tA = tref) {
  const n = Math.max(8, Math.ceil((tB - tA) * 400));
  const ts = Array.from({ length: n + 1 }, (_, i) => tA + (tB - tA) * i / n);
  const { P } = trajectory(p, v, tref, ts, k);
  let bi = 0;
  for (let i = 1; i <= n; i++) if (P[i][2] > P[bi][2]) bi = i;
  if (bi === 0 || bi === n) return null;   // 最高點在端點：這段沒有經過最高點
  return { t: ts[bi], p: P[bi] };
}

/** 一組數字的平均、中位數、最大、分位數。 */
export function summarize(xs) {
  const a = xs.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return { n: 0, mean: NaN, median: NaN, max: NaN, min: NaN, p90: NaN };
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  return { n: a.length, mean: a.reduce((s, x) => s + x, 0) / a.length, median: q(0.5), max: a[a.length - 1], min: a[0], p90: q(0.9) };
}

// ---- 驗收案例（單元測試與報告共用；每個案例由種子與機位決定） ----

/** 校正案例：8+2 點與只有 4 角，點擊雜訊 σ = 1.5 px。 */
export function caseCalib(seed, camera) {
  const cam = simCamera(camera);
  const full = calibrate(simCalibClicks(cam, { ids: IDS_8_2, sigma: 1.5, rng: makeRng(1000 + seed) }), { width: cam.width, height: cam.height });
  const corners = calibrate(simCalibClicks(cam, { ids: IDS_CORNERS, sigma: 1.5, rng: makeRng(2000 + seed) }), { width: cam.width, height: cam.height });
  return { full: { ...calibErrors(full, cam), rmsPx: full.rmsPx, quality: full.quality }, corners: { ...calibErrors(corners, cam), rmsPx: corners.rmsPx, focalFallback: corners.focalFallback } };
}

/** 估計相機：8+2 點、σ = 1.5 px 的模擬點擊（下游各階段都用它，不用真相機）。 */
export function estimatedCamera(truthCam, seed) {
  return withGroundSigma(calibrate(simCalibClicks(truthCam, { ids: IDS_8_2, sigma: 1.5, rng: makeRng(3000 + seed) }), { width: truthCam.width, height: truthCam.height }));
}

/** 追蹤案例：30 秒、12 人、漏檢 10%、每格誤檢 0–2、偵測雜訊在影像上 σ = 2 px。occlusion 為額外條件（規格未要求）。 */
export function caseTracking(seed, camera, { occlusion = false, duration = 30, det = {} } = {}) {
  const { truth, raw } = simulateMatch({ seed, camera, duration, jumps: false, det: { occlusion, ...det } });
  const cam = estimatedCamera(truth.camera, seed);
  const { tracks } = trackPlayers(raw.frames, cam, {});
  const ev = evalTracking(tracks, truth.detFrames, { camera: truth.camera });
  const vis = tracks.filter(t => t.visible);
  const meanOff = vis.filter(t => { const n = t.x.length, mx = t.x.reduce((a, b) => a + b, 0) / n, my = t.y.reduce((a, b) => a + b, 0) / n; return Math.abs(mx) > 11 || Math.abs(my) > 6.5; }).length;
  // 同一側同時可見的最多條數
  let maxSide = 0;
  for (let t = 0; t < duration; t += 0.25) for (const sd of [-1, 1]) { const n = vis.filter(tr => tr.start <= t && tr.end >= t && Math.sign(tr.x[Math.min(tr.x.length - 1, Math.max(0, tr.t.findIndex(x => x >= t)))]) === sd).length; maxSide = Math.max(maxSide, n); }
  const cover = vis.reduce((a, t) => a + (t.end - t.start), 0) / (12 * duration);
  return { ...ev, crossings: countCrossings(truth.detFrames), nTracks: vis.length, meanOff, maxSide, cover };
}

/** 完整回合案例：rallies 個回合，估計相機，analyzeVolleyball 全流程。 */
export function caseMatch(seed, camera, { rallies = 20, trueCamera = false } = {}) {
  const { truth, raw } = simulateMatch({ seed, camera, rallies, jumps: false, det: { occlusion: false } });
  // trueCamera 只給診斷用（把校正誤差拿掉看剩下多少）；驗收一律用估計相機
  const cam = trueCamera ? withGroundSigma({ ...truth.camera }) : estimatedCamera(truth.camera, seed);
  const t0 = Date.now();
  const res = analyzeVolleyball(raw, cam);
  const ms = Date.now() - t0;
  const trk = evalTracking(res.tracks, truth.detFrames, { camera: truth.camera });
  const ev = evalEvents(res, truth, (id) => trk.majority.get(id));
  const ball = evalBall(res.ball, truth, cam);
  return { truth, raw, cam, res, ms, trk, ev, ball };
}
