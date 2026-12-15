// 排球模組（M1）的單元測試：數學元件、模擬器、校正、追蹤、球的 3D 軌跡、事件，以及 SPEC §7 M1 驗收表的每一列。
// 驗收列都用固定種子、兩種機位（端線後方高 3 m、側面高 2.5 m；1280×720），下游一律用「估計」的相機（校正誤差會傳下去）。
// 多種子的完整數字見 `node tests/vb_report.mjs`。達不到的門檻照 SPEC §6 處理：保留規格門檻並標成 TODO（會執行、會印出結果，
// 但不讓整個測試失敗），另外加一個依實測訂的「調整後門檻」斷言（會失敗），兩者的實測數字與原因寫在註解。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { solve, inverse, hungarian, lm, rodrigues, orthonormalize, det3 } from '../../js/sports/volleyball/linalg.js';
import { landmarks, inCourt, DRAG_K, G, NET_HEIGHT } from '../../js/sports/volleyball/court.js';
import { propagate, trajectory, shoot, untilHeight } from '../../js/sports/volleyball/physics.js';
import { cameraFromPose, makeCamera, project, imageToGround, imageRay, groundSigmaOf, calibrate, calibrateAspect, homographyDLT, withGroundSigma } from '../../js/sports/volleyball/calib.js';
import { simulateMatch, simCamera, simCalibClicks, makeRng, countCrossings, CAMERAS, IDS_8_2 } from '../../js/sports/volleyball/sim.js';
import { trackPlayers, measurementOf, playersAt, trackAt } from '../../js/sports/volleyball/tracker.js';
import { solveBall, fitSegment, linearBallistic, CONF_RULES, staticCandidates } from '../../js/sports/volleyball/ball.js';
import { buildEvents, reachCandidates, serveKinematicsOK, EVENT_DEFAULTS } from '../../js/sports/volleyball/events.js';
import { analyzeVolleyball, sanitizeFrames } from '../../js/sports/volleyball/session.js';
import { RELABELINGS } from '../../js/sports/volleyball/court.js';
import { scoreReal, REAL_DUMPS, scoreDev, DEV_CLIPS, loadReal } from '../vb_real.mjs';
import { caseCalib, caseTracking, caseMatch, estimatedCamera, evalTracking, summarize } from '../vb_eval.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} 得到 ${a}，預期 ${b} ±${tol}`);
const CAMS = ['endline', 'side'];
const PASS_TYPES = ['set', 'reception', 'dig', 'receive'];
const FAST_TYPES = ['serve', 'attack'];

// 完整回合案例很花時間（每個機位約 20–30 秒），同一個機位只跑一次給多個測試共用
const matchCache = new Map();
const match = (camera) => {
  if (!matchCache.has(camera)) matchCache.set(camera, caseMatch(1, camera, { rallies: 20 }));
  return matchCache.get(camera);
};

// ---------------------------------------------------------------- 數學元件

test('線性代數：解方程、反矩陣、Rodrigues、正交化、匈牙利法', () => {
  const A = [[4, 1, 0], [1, 3, 1], [0, 1, 2]], b = [1, 2, 3];
  const x = solve(A, b);
  A.forEach((r, i) => near(r[0] * x[0] + r[1] * x[1] + r[2] * x[2], b[i], 1e-12));
  const Ai = inverse(A);
  near(Ai[0][0] * A[0][0] + Ai[0][1] * A[1][0] + Ai[0][2] * A[2][0], 1, 1e-12);
  assert.equal(solve([[1, 2], [2, 4]], [1, 2]), null, '奇異矩陣回傳 null');
  const R = rodrigues([0, 0, Math.PI / 2]);
  near(R[0][1], -1, 1e-12); near(det3(R), 1, 1e-12);
  const Q = orthonormalize([[1, 0.01, 0], [0, 1, 0.02], [0.01, 0, 1]]);
  near(det3(Q), 1, 1e-9);
  // 匈牙利法：最小成本配對（Infinity 不可配）
  const asg = hungarian([[4, 1, 3], [2, 0, 5], [3, 2, 2]]);
  assert.deepEqual(asg, [1, 0, 2]);
  assert.deepEqual(hungarian([[Infinity, 1], [Infinity, 2]]), [1, -1]);
  // LM：擬合指數曲線
  const ts = [0, 1, 2, 3, 4], ys = ts.map(t => 2 * Math.exp(-0.5 * t));
  const sol = lm((p) => ts.map((t, i) => p[0] * Math.exp(-p[1] * t) - ys[i]), [1, 0.1]);
  near(sol.p[0], 2, 1e-6); near(sol.p[1], 0.5, 1e-6);
});

test('物理：k = 0 時等於拋物線；有阻力時減速；打靶法命中目標；落地時間', () => {
  const p = [0, 0, 1], v = [10, 2, 5];
  const [x] = propagate(p, v, 1.2, 0);
  near(x[0], 12, 1e-9); near(x[1], 2.4, 1e-9); near(x[2], 1 + 6 - 0.5 * G * 1.44, 1e-9);
  const [, vd] = propagate(p, [25, 0, 0], 0.5, DRAG_K);
  assert.ok(Math.hypot(...vd) < 25 - 2, `阻力應讓 25 m/s 的球 0.5 s 內明顯減速，得到 ${Math.hypot(...vd)}`);
  // 20 m/s 時阻力減速度約 0.023×400 ≈ 9 m/s²，和重力同一個量級（SPEC ⑤）
  near(DRAG_K * 400, 9.2, 0.5);
  const v0 = shoot([-9, 0, 3], [6, 1, 0.1], 0.8);
  const [hit] = propagate([-9, 0, 3], v0, 0.8);
  near(hit[0], 6, 1e-4); near(hit[2], 0.1, 1e-4);
  const u = untilHeight([0, 0, 2], [0, 0, 0], 0.105, 3, 0);
  near(u.t, Math.sqrt(2 * (2 - 0.105) / G), 1e-3);
  // trajectory 對亂序時間和往回積分都正確
  const tr = trajectory(p, v, 0.5, [1.0, 0.0, 0.7], 0);
  near(tr.P[1][0], 0 - 5, 1e-9);
});

// ---------------------------------------------------------------- 模擬器

test('模擬器：同一個種子結果完全相同；可在瀏覽器載入（不用 Node 專屬 API）', () => {
  const a = simulateMatch({ seed: 7, rallies: 2 }), b = simulateMatch({ seed: 7, rallies: 2 });
  assert.equal(JSON.stringify(a.raw.frames.slice(0, 400)), JSON.stringify(b.raw.frames.slice(0, 400)));
  assert.deepEqual(a.truth.contacts, b.truth.contacts);
  const c = simulateMatch({ seed: 8, rallies: 2 });
  assert.notEqual(JSON.stringify(c.truth.contacts), JSON.stringify(a.truth.contacts));
  for (const f of ['sim.js', 'physics.js', 'calib.js', 'linalg.js', 'court.js', 'tracker.js', 'ball.js', 'events.js', 'stats.js', 'session.js']) {
    const src = readFileSync(new URL(`../../js/sports/volleyball/${f}`, import.meta.url), 'utf8');
    assert.ok(!/from 'node:|require\(|process\.|Buffer\b/.test(src), `${f} 不應使用 Node 專屬 API`);
  }
});

test('模擬器：球的飛行含二次阻力（數值積分），回合結構與真值一致', () => {
  const { truth } = simulateMatch({ seed: 3, rallies: 20 });
  // 飛行用含阻力的積分：任一時刻 ballAt 的加速度 = g − k|v|v
  const f = truth.flights.find(x => x.type === 'attack');
  const t = (f.t0 + f.t1) / 2, h = 1e-3;
  const a = truth.ballAt(t - h).v.map((vv, i) => (truth.ballAt(t + h).v[i] - vv) / (2 * h));
  const v = truth.ballAt(t).v, s = Math.hypot(...v);
  near(a[0], -DRAG_K * s * v[0], 0.05); near(a[2], -G - DRAG_K * s * v[2], 0.05);
  // 回合：發球 → 接發 → 舉球 → 攻擊 → 防守／落地；有攔網、有界內也有界外
  const types = new Set(truth.contacts.map(c => c.type));
  for (const ty of ['serve', 'reception', 'set', 'attack', 'dig', 'block']) assert.ok(types.has(ty), `缺少 ${ty}`);
  assert.ok(truth.landings.some(l => l.in) && truth.landings.some(l => !l.in), '要有界內與界外落地');
  for (const r of truth.rallies) assert.equal(truth.contacts[r.contacts[0]].type, 'serve');
  // 球過網：發球與攻擊段在網上方通過
  const crossings = truth.flights.filter(x => x.type === 'serve' || x.type === 'attack').length;
  assert.ok(crossings > 20);
  // 觸球者在觸球時就在球的下方（水平 1 m 內）
  const far = truth.contacts.filter(c => { const q = truth.playerAt(c.playerId, c.t); return Math.hypot(q[0] - c.p[0], q[1] - c.p[1]) > 1.0; });
  assert.ok(far.length <= 1, `觸球者離球超過 1 m 的有 ${far.length} 次`);
  // 球速範圍合理（發球 15–25、攻擊 ≤ 30 m/s）
  for (const x of truth.flights) assert.ok(Math.hypot(...x.v0) < 30, `${x.type} 初速 ${Math.hypot(...x.v0)}`);
});

test('模擬器：球員移動合理（速度、加速度、不重疊），且 30 秒內交錯至少 6 次', () => {
  for (const camera of CAMS) {
    const { truth } = simulateMatch({ seed: 2, camera, duration: 30, jumps: false });
    assert.ok(countCrossings(truth.detFrames) >= 6);
    const dt = 0.02;
    let vmax = 0, minSep = Infinity, accBig = 0, nAcc = 0;
    for (let t = 1; t < 29; t += dt) {
      const ps = truth.players.map(p => truth.playerAt(p.id, t));
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) minSep = Math.min(minSep, Math.hypot(ps[i][0] - ps[j][0], ps[i][1] - ps[j][1]));
      for (const p of truth.players) {
        const a = truth.playerAt(p.id, t - dt), b = truth.playerAt(p.id, t), c = truth.playerAt(p.id, t + dt);
        vmax = Math.max(vmax, Math.hypot(c[0] - a[0], c[1] - a[1]) / (2 * dt));
        const acc = Math.hypot(c[0] - 2 * b[0] + a[0], c[1] - 2 * b[1] + a[1]) / (dt * dt);
        nAcc++; if (acc > 15) accBig++;
      }
    }
    assert.ok(vmax < 8, `${camera} 最高速度 ${vmax}`);
    assert.ok(minSep > 0.4, `${camera} 兩人最近距離 ${minSep}`);
    assert.ok(accBig / nAcc < 0.005, `${camera} 加速度 > 15 m/s² 的比例 ${accBig / nAcc}`);
  }
});

test('模擬器：偵測是影像上的框（底邊中點＝腳點），雜訊在像素上加；球候選點含假點與漏檢', () => {
  const { truth, raw } = simulateMatch({ seed: 4, camera: 'endline', duration: 20, jumps: false, det: { occlusion: false } });
  const cam = truth.camera;
  const det = raw.frames.filter(f => f.persons);
  near(det.length / (raw.frames.length / raw.fps), 12, 0.6, '偵測每秒約 12 格');
  // 每個真球員的投影腳點附近（2σ=4 px 的幾倍內）應有一個框底邊中點
  let found = 0, tot = 0, err2 = 0;
  for (const fr of truth.detFrames) {
    const persons = raw.frames[Math.round(fr.t * raw.fps)].persons;
    for (const p of fr.players) {
      const q = project(cam, [p.x, p.y, 0]);
      if (!q || q[0] < 30 || q[0] > 1250 || q[1] < 30 || q[1] > 690) continue;
      tot++;
      const d = Math.min(...persons.map(b => Math.hypot(b.x + b.w / 2 - q[0], b.y + b.h - q[1])));
      if (d < 10) { found++; err2 += d * d; }
    }
  }
  near(found / tot, 0.9, 0.04, '漏檢約 10%');
  near(Math.sqrt(err2 / found), 2.0 * Math.SQRT2, 0.6, '腳點像素雜訊 σ = 2 px（每軸）');
  // 球：真球漏檢約 15%，每格約 5 個假點
  const fl = truth.flights.filter(f => f.type !== 'bounce');
  let inFlight = 0, seen = 0, nCand = 0;
  for (let f = 0; f < raw.frames.length; f++) {
    nCand += raw.frames[f].balls.length;
    const t = f / raw.fps;
    if (!fl.some(x => t >= x.t0 && t <= x.t1)) continue;
    const q = project(cam, truth.ballAt(t).p);
    if (!q || q[0] < 0 || q[0] > 1280 || q[1] < 0 || q[1] > 720) continue;
    inFlight++; if (truth.ballTruthIdx[f] >= 0) seen++;
  }
  near(seen / inFlight, 0.85, 0.04, '真球偵測率');
  assert.ok(nCand / raw.frames.length > 4, '每格平均 4 個以上候選點');
});

// ---------------------------------------------------------------- 校正

test('校正：無雜訊時精確還原相機；groundSigma 非等向、遠處較大', () => {
  for (const camera of CAMS) {
    const cam = simCamera(camera);
    const est = calibrate(simCalibClicks(cam, { sigma: 0 }), {});
    near(est.f, cam.f, 1e-3 * cam.f, `${camera} 焦距`);
    for (let i = 0; i < 3; i++) near(est.C[i], cam.C[i], 1e-3, `${camera} 相機位置`);
    assert.equal(est.quality, 'good');
    const g = imageToGround(est, ...project(cam, [3, -2, 0]), 0);
    near(g[0], 3, 1e-4); near(g[1], -2, 1e-4);
    // groundSigma：遠端 > 近端；沿視線方向 > 垂直視線方向
    const nearS = groundSigmaOf(cam, camera === 'endline' ? -7 : 0, camera === 'endline' ? 0 : -4), farS = groundSigmaOf(cam, camera === 'endline' ? 8 : 0, camera === 'endline' ? 0 : 4);
    assert.ok(farS.major > 2 * nearS.major, `${camera} 遠處 ${farS.major} 近處 ${nearS.major}`);
    assert.ok(farS.major > 3 * farS.minor, `${camera} 非等向：${farS.major} vs ${farS.minor}`);
  }
  // DLT：四點以上的單應矩陣
  const H = homographyDLT([[0, 0], [1, 0], [1, 1], [0, 1]], [[10, 10], [20, 10], [22, 21], [9, 20]]);
  assert.equal(H.length, 3);
});

test('校正：點錯的點讓重投影誤差變大、品質判定為 poor', () => {
  const cam = simCamera('endline');
  const pts = simCalibClicks(cam, { sigma: 1.5, rng: makeRng(5) });
  pts[2] = { ...pts[2], u: pts[2].u + 40 };
  const est = calibrate(pts, {});
  assert.ok(est.rmsPx > 6, `rmsPx ${est.rmsPx}`);
  assert.equal(est.quality, 'poor');
});

// 驗收：校正 8+2，σ = 1.5 px（種子 1–5，兩種機位）
// 相機位置 < 5%、焦距 < 5%：達標（10 種子實測最差約 1.5%／1.6%）。
test('驗收 校正 8+2：相機位置誤差 < 5%、焦距誤差 < 5%', () => {
  for (const camera of CAMS) for (let seed = 1; seed <= 5; seed++) {
    const r = caseCalib(seed, camera).full;
    assert.ok(r.camPosRel < 0.05, `${camera} 種子 ${seed} 相機位置誤差 ${r.camPosRel}`);
    assert.ok(r.focalRel < 0.05, `${camera} 種子 ${seed} 焦距誤差 ${r.focalRel}`);
  }
});

// 地面重投影誤差 RMS < 0.08 m：未達標。定義：球場（含界外 1 m）上 1 m 間距的格點，用真相機投影到影像、再用估計相機反投影回地面，
// 距離的 RMS。30 個種子實測：端線 平均 0.073、p90 0.127、最差 0.140 m（57% 的種子 < 0.08）；側面 平均 0.119、p90 0.196、
// 最差 0.244 m（13% < 0.08）。無雜訊時誤差為 0，只放 8 個地面點也一樣（端線 0.03–0.16 m），所以是點擊雜訊 1.5 px 經過
// 遠處每 px 0.2 m 以上的放大造成的，不是解法的偏差：側面機位在 2.5 m 高、離邊線 14 m 處（要拍到整個球場的近端兩角，
// 65–70° 的鏡頭只能退到這麼遠），遠邊線的視線幾乎貼地。規格門檻保留為 TODO；調整後門檻（會失敗）：端線 < 0.15 m、側面 < 0.25 m。
test('驗收 校正 8+2：地面重投影誤差 RMS < 0.08 m（規格門檻）', { todo: '未達標：點擊雜訊在遠處被放大，見註解與 vb_report' }, () => {
  for (const camera of CAMS) for (let seed = 1; seed <= 5; seed++) {
    const r = caseCalib(seed, camera).full;
    assert.ok(r.groundRms < 0.08, `${camera} 種子 ${seed} 地面誤差 ${r.groundRms.toFixed(3)} m`);
  }
});
test('驗收 校正 8+2：地面重投影誤差（調整後門檻：端線 < 0.15 m、側面 < 0.25 m）', () => {
  for (const camera of CAMS) for (let seed = 1; seed <= 5; seed++) {
    const r = caseCalib(seed, camera).full;
    assert.ok(r.groundRms < (camera === 'endline' ? 0.15 : 0.25), `${camera} 種子 ${seed} 地面誤差 ${r.groundRms.toFixed(3)} m`);
  }
});

// 只有 4 個角：地面誤差 RMS < 0.20 m。焦距由單應矩陣的正交條件推（推不出來時用預設視角）。
// 種子 1–10 實測：端線 平均 0.115、最差 0.288 m（8/10 達標，種子 1、2 為 0.288、0.239）；側面 平均 0.138、最差 0.216 m（9/10）。
// 4 個點剛好決定單應矩陣，沒有多餘的點可以平均掉點擊雜訊，所以個別種子會超過。規格門檻保留為 TODO；
// 調整後門檻（會失敗）：10 個種子中至少 8 個 < 0.20 m，且全部 < 0.30 m。
test('驗收 校正 4 角：地面誤差 RMS < 0.20 m（規格門檻，每個種子）', { todo: '未達標：個別種子 0.22–0.29 m，見註解' }, () => {
  for (const camera of CAMS) for (let seed = 1; seed <= 10; seed++) {
    const r = caseCalib(seed, camera).corners;
    assert.ok(r.groundRms < 0.20, `${camera} 種子 ${seed} 地面誤差 ${r.groundRms.toFixed(3)} m`);
  }
});
test('驗收 校正 4 角：地面誤差（調整後門檻：10 個種子至少 8 個 < 0.20 m、全部 < 0.30 m）', () => {
  for (const camera of CAMS) {
    const x = Array.from({ length: 10 }, (_, i) => caseCalib(i + 1, camera).corners.groundRms);
    assert.ok(x.filter(v => v < 0.20).length >= 8, `${camera} ${x.map(v => v.toFixed(3)).join(' ')}`);
    assert.ok(Math.max(...x) < 0.30, `${camera} 最差 ${Math.max(...x)}`);
  }
});

// ---------------------------------------------------------------- 追蹤

test('追蹤：量測雜訊取自 groundSigma（遠處、沿視線方向較大）', () => {
  const cam = estimatedCamera(simCamera('endline'), 1);
  const box = (x, y) => { const q = project(cam, [x, y, 0]); return { x: q[0] - 20, y: q[1] - 100, w: 40, h: 100 }; };
  const a = measurementOf(cam, box(-6, 0)), b = measurementOf(cam, box(7, 0));
  assert.ok(b.R[0][0] > 4 * a.R[0][0], `遠處 x 方向變異數 ${b.R[0][0]} vs 近處 ${a.R[0][0]}`);
  assert.ok(b.R[0][0] > 4 * b.R[1][1], '端線機位：沿視線（x）方向的雜訊遠大於橫向（y）');
});

// 驗收：追蹤 30 s、12 人、groundSigma 雜訊（影像上 2 px）、漏檢 10%、每格誤檢 0–2、交錯 ≥ 6 次，種子 1–10、兩種機位。
// 實測：RMSE 最差 0.19 m、MOTA 最差 0.99、分隊全對；ID 交換 19/20 段 ≤ 2，端線種子 7 為 4 次（遠端網前三人在 14.7 s 附近交錯，
// 遠端沿視線方向的雜訊約 0.3–0.5 m，和三人間距同量級）。ID 交換的規格門檻保留為 TODO；調整後門檻（會失敗）：每段 ≤ 4、20 段中至少 18 段 ≤ 2。
// 這裡的模擬關掉了跳躍（跳躍補償是 M4）與「被前面的人擋住」的漏檢；開啟遮擋的數字見 vb_report 的額外列。
const trackCache = new Map();
const tracking = (camera) => {
  if (!trackCache.has(camera)) trackCache.set(camera, Array.from({ length: 10 }, (_, i) => caseTracking(i + 1, camera)));
  return trackCache.get(camera);
};
for (const camera of CAMS) {
  test(`驗收 追蹤（${camera}，種子 1–10）：RMSE < 0.30 m、MOTA ≥ 0.90、分隊全對`, () => {
    tracking(camera).forEach((r, i) => {
      assert.ok(r.crossings >= 6, `種子 ${i + 1} 交錯 ${r.crossings} 次`);
      assert.ok(r.rmse < 0.30, `種子 ${i + 1} RMSE ${r.rmse}`);
      assert.ok(r.mota >= 0.90, `種子 ${i + 1} MOTA ${r.mota}`);
      assert.ok(r.teamOk, `種子 ${i + 1} 分隊錯 ${r.teamErrors} 條`);
    });
  });
}
test('驗收 追蹤：ID 交換 ≤ 2（規格門檻，每一段）', { todo: '未達標：端線種子 7 為 4 次，見註解' }, () => {
  for (const camera of CAMS) tracking(camera).forEach((r, i) => assert.ok(r.idsw <= 2, `${camera} 種子 ${i + 1} ID 交換 ${r.idsw}`));
});
test('驗收 追蹤：ID 交換（調整後門檻：每段 ≤ 4、20 段至少 18 段 ≤ 2）', () => {
  const all = CAMS.flatMap(c => tracking(c).map(r => r.idsw));
  assert.ok(Math.max(...all) <= 4, `ID 交換 ${all.join(' ')}`);
  assert.ok(all.filter(x => x <= 2).length >= 18, `ID 交換 ${all.join(' ')}`);
});

test('追蹤修正：隱藏、合併、換隊、改名、救回；拿掉修正後還原', () => {
  const { truth, raw } = simulateMatch({ seed: 5, camera: 'side', duration: 15, jumps: false, det: { occlusion: false } });
  const cam = estimatedCamera(truth.camera, 5);
  const base = trackPlayers(raw.frames, cam, {}).tracks;
  const sig = (ts) => JSON.stringify(ts.map(t => [t.id, t.team, t.visible, t.name, t.n]));
  const vis = base.filter(t => t.visible), off = base.find(t => t.offCourt);
  assert.ok(off, '場外人員應被標成 offCourt');
  assert.equal(off.visible, false);
  const a = vis[0], b = vis[1];
  const opts = { hideTracks: [a.id], teamOf: { [b.id]: b.team === 'A' ? 'B' : 'A' }, names: { [b.id]: '7 號' }, restore: [off.id], mergeTracks: [[vis[2].id, vis[3].id]] };
  const mod = trackPlayers(raw.frames, cam, opts).tracks;
  assert.equal(mod.find(t => t.id === a.id).visible, false, '隱藏');
  assert.equal(mod.find(t => t.id === b.id).team, opts.teamOf[b.id], '換隊');
  assert.equal(mod.find(t => t.id === b.id).name, '7 號', '改名');
  assert.equal(mod.find(t => t.id === off.id).visible, true, '救回');
  assert.equal(mod.find(t => t.id === vis[3].id), undefined, '被合併的追蹤消失');
  assert.ok(mod.find(t => t.id === vis[2].id).n > vis[2].n, '合併後量測變多');
  assert.notEqual(sig(mod), sig(base));
  assert.equal(sig(trackPlayers(raw.frames, cam, {}).tracks), sig(base), '拿掉修正後還原');
});

// ---------------------------------------------------------------- 球

test('球：線性（不含阻力）初值＋LM（含阻力）從乾淨觀測還原初速', () => {
  for (const camera of CAMS) {
    const cam = simCamera(camera);
    const p0 = [-8, 1, 3], v0 = shoot(p0, [5, -2, 0.5], 0.9);
    const times = Array.from({ length: 20 }, (_, i) => i / 30);
    const { P } = trajectory(p0, v0, 0, times);
    const rng = makeRng(2);
    const obs = P.map((X, i) => { const q = project(cam, X); return { t: times[i], u: q[0] + rng.normal(0, 1.5), v: q[1] + rng.normal(0, 1.5), w: 1 / 1.5, c: { f: i, i: 0 } }; });
    const init = linearBallistic(obs, cam, times[10], 0, 1);
    assert.ok(init && init.p.every(Number.isFinite));
    const fit = fitSegment(obs, cam);
    const { V } = trajectory(fit.p, fit.v, fit.tref, [0]);
    near(Math.hypot(...V[0]) / Math.hypot(...v0), 1, 0.05, `${camera} 初速比`);
    assert.ok(fit.rmsPx < 2.5);
  }
});

// 驗收：每格 1 個真球＋5 個假候選點，真球漏檢 15% → 內點正確率 ≥ 90%（20 回合，估計相機）
for (const camera of CAMS) {
  test(`驗收 球 選點（${camera}）：內點正確率 ≥ 90%`, () => {
    const r = match(camera);
    assert.ok(r.ball.inlier.precision >= 0.90, `內點正確率 ${r.ball.inlier.precision}`);
    assert.ok(r.ball.inlier.recall >= 0.80, `真球被選為內點的比例 ${r.ball.inlier.recall}`);
  });
}

// 驗收：傳球／舉球（≥ 15 個觀測，σ = 1.5 px）。只看內點八成以上是真球的段。以下的「實測」都是 vb_report 種子 1–10、每種子 20 回合。
// 最高點（高度）誤差 < 0.25 m：每一段都達標（最差 0.12 m）。
// 初速誤差 < 10%：多數段達標（端線 457/477、側面 465/475，p90 約 3%），但個別段因串鏈或觸球時間錯誤可到 200% 以上。
// 規格門檻（每一段）保留為 TODO；調整後門檻（會失敗）：至少 95% 的段 < 10%。
// 3D 位置 RMSE < 0.35 m：未達標。單一鏡頭的深度只能從重力造成的影像曲率推：σ = 1.5 px、30 個觀測、1 秒的飛行，
// 在 20 m 外的深度精度約 0.3 m（影像上的重力加速度 f·g/Z ≈ 450 px/s²，曲率估計約 ±7 px/s²），短的飛行更差；
// 校正的深度偏差再疊上去。用真相機時側面機位 p90 仍有 0.44–0.61 m。誤差幾乎全在沿視線方向，高度誤差很小。
// 實測：端線 平均 0.228、p90 0.50、最差 3.84 m（407/477 段 < 0.35）；側面 平均 0.207、p90 0.40、最差 1.76 m（409/475）。
// 規格門檻保留為 TODO；調整後門檻（會失敗）：中位數 < 0.35 m、p90 < 0.65 m，且誤差 ≥ 1 m 的段不得標成 high（見發／扣的測試）。
for (const camera of CAMS) {
  test(`驗收 球 傳／舉（${camera}）：最高點高度誤差 < 0.25 m（每一段）`, () => {
    const segs = match(camera).ball.segs.filter(s => PASS_TYPES.includes(s.type) && s.nObs >= 15 && s.trueFrac >= 0.8);
    assert.ok(segs.length >= 30, `段數 ${segs.length}`);
    const apex = segs.map(s => s.apexErr).filter(x => x != null);
    assert.ok(apex.length >= 10);
    assert.ok(Math.max(...apex) < 0.25, `最高點誤差最差 ${Math.max(...apex)}`);
  });
  test(`驗收 球 傳／舉（${camera}）：初速誤差 < 10%（規格門檻，每一段）`, { todo: '未達標：個別段串鏈錯誤，見註解' }, () => {
    const v0 = match(camera).ball.segs.filter(s => PASS_TYPES.includes(s.type) && s.nObs >= 15 && s.trueFrac >= 0.8).map(s => s.v0Err);
    assert.ok(Math.max(...v0) < 0.10, `最差 ${Math.max(...v0)}，${v0.filter(x => x >= 0.10).length}/${v0.length} 段超過`);
  });
  test(`驗收 球 傳／舉（${camera}）：初速誤差（調整後門檻：至少 90% 的段 < 10%）`, () => {
    const v0 = match(camera).ball.segs.filter(s => PASS_TYPES.includes(s.type) && s.nObs >= 15 && s.trueFrac >= 0.8).map(s => s.v0Err);
    const bad = v0.filter(x => x >= 0.10).length;
    assert.ok(bad / v0.length <= 0.10, `初速誤差 ≥ 10% 的段 ${bad}/${v0.length}，最差 ${Math.max(...v0)}`);
  });
  test(`驗收 球 傳／舉（${camera}）：3D 位置 RMSE < 0.35 m（規格門檻，每一段）`, { todo: '未達標：單鏡頭深度精度的物理限制，見註解' }, () => {
    const segs = match(camera).ball.segs.filter(s => PASS_TYPES.includes(s.type) && s.nObs >= 15 && s.trueFrac >= 0.8);
    const worst = Math.max(...segs.map(s => s.rmse3d));
    assert.ok(worst < 0.35, `最差 ${worst.toFixed(3)} m，平均 ${summarize(segs.map(s => s.rmse3d)).mean.toFixed(3)} m`);
  });
  test(`驗收 球 傳／舉（${camera}）：3D 位置 RMSE（調整後門檻：中位數 < 0.35 m、p90 < 0.65 m）`, () => {
    const z = summarize(match(camera).ball.segs.filter(s => PASS_TYPES.includes(s.type) && s.nObs >= 15 && s.trueFrac >= 0.8).map(s => s.rmse3d));
    assert.ok(z.median < 0.35, `中位數 ${z.median}`);
    assert.ok(z.p90 < 0.65, `p90 ${z.p90}`);
  });
}

// 驗收：發球／扣球（8–14 個觀測，使用端點先驗）初速誤差 < 20%；信心等級不得標成 high 而誤差超過門檻。
// 實測：側面 115/115 段 < 20%（最差 13.2%）；端線 104/117（平均 9.4%、p90 25%、最差 64%）。端線機位的發／扣球大多沿視線方向飛，
// 8–14 個觀測幾乎看不到深度方向的速度，只能靠端點先驗（觸球者位置）撐住，先驗錯（觸球者追蹤偏 0.5 m 以上）時速度就偏。
// 這些段的信心等級都是 medium 或 low（端線 high 0 段）。端線的規格門檻保留為 TODO；調整後門檻（會失敗）：至少 85% 的段 < 20%。
const fastSegs = (camera) => match(camera).ball.segs.filter(s => FAST_TYPES.includes(s.type) && s.nObs >= 8 && s.nObs <= 14 && s.trueFrac >= 0.8);
test('驗收 球 發／扣（side）：初速誤差 < 20%（每一段）', () => {
  const fast = fastSegs('side');
  assert.ok(fast.length >= 8, `段數 ${fast.length}`);
  assert.ok(Math.max(...fast.map(s => s.v0Err)) < 0.20, `初速誤差最差 ${Math.max(...fast.map(s => s.v0Err))}`);
});
test('驗收 球 發／扣（endline）：初速誤差 < 20%（規格門檻，每一段）', { todo: '未達標：沿視線方向飛的短段，見註解' }, () => {
  const fast = fastSegs('endline');
  assert.ok(Math.max(...fast.map(s => s.v0Err)) < 0.20, `最差 ${Math.max(...fast.map(s => s.v0Err))}，${fast.filter(s => s.v0Err >= 0.20).length}/${fast.length} 段超過`);
});
test('驗收 球 發／扣（endline）：初速誤差（調整後門檻：至少 85% 的段 < 20%）', () => {
  const fast = fastSegs('endline');
  assert.ok(fast.length >= 8, `段數 ${fast.length}`);
  assert.ok(fast.filter(s => s.v0Err < 0.20).length >= 0.85 * fast.length, `${fast.filter(s => s.v0Err < 0.20).length}/${fast.length} 段 < 20%`);
});
for (const camera of CAMS) {
  test(`驗收 球 發／扣（${camera}）：用了端點先驗、沒有「high 但誤差超標」（信心校準）`, () => {
    const r = match(camera);
    const fast = fastSegs(camera);
    assert.ok(fast.filter(s => s.prior).length >= fast.length * 0.8, '短段應使用端點先驗');
    assert.equal(fast.filter(s => s.conf === 'high' && s.v0Err >= 0.20).length, 0);
    // 信心校準（全部的段）：標 high 的段初速誤差 < 10% 且 3D RMSE < 0.35 m
    const hi = r.ball.segs.filter(s => s.conf === 'high' && s.trueFrac >= 0.8);
    const bad = hi.filter(s => s.v0Err >= 0.10 || s.rmse3d >= 0.35);
    assert.equal(bad.length, 0, `high 但誤差超標：${JSON.stringify(bad.map(s => [s.type, s.v0Err.toFixed(3), s.rmse3d.toFixed(3)]))}`);
    // 反過來：誤差大的段應被標成 low 或 medium（不只是平均好）
    const big = r.ball.segs.filter(s => s.trueFrac >= 0.8 && (s.v0Err >= 0.3 || s.rmse3d >= 1.0));
    assert.ok(big.every(s => s.conf !== 'high'));
    assert.ok(CONF_RULES.highRel <= 0.05);
  });
}

// 信心校準的反例（審查第 2 輪 P5）：端線種子 5 有一段近處、幾乎垂直的拋球（10 個觀測），局部共變異數給位置 σ 0.07 m，
// 實際 3D 誤差 3.1 m、初速誤差 34%：沿視線方向的 χ² 幾乎是平的。加了深度剖面檢查（移 0.5 m 的 Δχ² < 9 就不給 high）後，
// 這一段的 Δχ² = 0.2 → low；其他 high 段最小 Δχ² 17.8（種子 1、3、5 量的）。
test('信心校準（端線種子 5）：high 段都在保證內、深度剖面平的段不會是 high', () => {
  const r = caseMatch(5, 'endline', { rallies: 20 });
  const hi = r.ball.segs.filter(s => s.conf === 'high' && s.trueFrac >= 0.8);
  assert.ok(hi.length >= 20, `high ${hi.length} 段`);
  const bad = hi.filter(s => s.v0Err >= 0.10 || s.rmse3d >= 0.35);
  assert.equal(bad.length, 0, `high 但誤差超標：${JSON.stringify(bad.map(s => [s.type, s.nObs, s.v0Err.toFixed(3), s.rmse3d.toFixed(3)]))}`);
  const segs = r.res.ball.segments;
  assert.ok(segs.filter(s => s.confidence === 'high').every(s => s.depthDchi2 >= CONF_RULES.profileHigh));
});

// 驗收：阻力模型。同一組觀測（每個輸出的段）分別用含阻力與不含阻力重擬合，比較起點球速誤差。
// 用中位數比較：不含阻力的擬合在少數段會發散（端線最差到 10⁵ 倍），平均值沒有意義。實測（中位數／p90）見 vb_report。
for (const camera of CAMS) {
  test(`驗收 阻力模型（${camera}）：含阻力的球速誤差明顯較小`, () => {
    const segs = match(camera).ball.segs.filter(s => s.nObs >= 8 && s.trueFrac >= 0.8 && s.v0ErrNoDrag != null && s.v0ErrDragRefit != null);
    const fast = segs.filter(s => FAST_TYPES.includes(s.type));
    const m = (xs) => summarize(xs).median;
    const withDrag = m(segs.map(s => s.v0ErrDragRefit)), noDrag = m(segs.map(s => s.v0ErrNoDrag));
    const fd = m(fast.map(s => s.v0ErrDragRefit)), fn = m(fast.map(s => s.v0ErrNoDrag));
    console.log(`# ${camera} 初速誤差中位數：含阻力 ${(withDrag * 100).toFixed(1)}%、不含 ${(noDrag * 100).toFixed(1)}%（${segs.length} 段）；發／扣 含 ${(fd * 100).toFixed(1)}%、不含 ${(fn * 100).toFixed(1)}%（${fast.length} 段）`);
    assert.ok(withDrag < 0.8 * noDrag, `含阻力 ${withDrag} vs 不含 ${noDrag}`);
    assert.ok(fd < 0.8 * fn, `發／扣 含阻力 ${fd} vs 不含 ${fn}`);
    // 用最後輸出的段（含串鏈與先驗）比較也一樣
    assert.ok(m(segs.map(s => s.v0Err)) < 0.8 * noDrag);
  });
}

test('球的修正：使用者點的球位置、新增觸球、刪除觸球；拿掉後還原', () => {
  const { truth, raw } = simulateMatch({ seed: 6, camera: 'side', rallies: 2, jumps: false, det: { occlusion: false } });
  const cam = truth.camera;
  const players = (t) => truth.players.map(p => { const q = truth.playerAt(p.id, t); return { id: p.id, team: p.team, x: q[0], y: q[1] }; });
  const ctx = { fps: raw.fps, playersAt: players };
  const base = solveBall(raw.frames, cam, ctx, {});
  const sig = (b) => JSON.stringify(b.segments.map(s => [s.key, s.nObs]));
  // 新增觸球：在一段長飛行的中間切開 → 多一個觸球
  const long = base.segments.find(s => s.nObs >= 30);
  const tMid = (long.obs[10].t + long.obs[11].t) / 2;
  const added = solveBall(raw.frames, cam, ctx, { contactsAdd: [tMid] });
  assert.equal(added.contacts.length, base.contacts.length + 1);
  assert.ok(added.contacts.some(c => Math.abs(c.t - tMid) < 0.05));
  // 刪除觸球：把一個 touch 前後兩段併成一段
  const touch = base.contacts.find(c => c.kind === 'touch');
  const removed = solveBall(raw.frames, cam, ctx, { contactsRemove: [touch.key] });
  assert.equal(removed.contacts.length, base.contacts.length - 1);
  assert.ok(!removed.contacts.some(c => c.key === touch.key));
  // 使用者點球：在某段漏檢的格子補上點 → 該段多出手動觀測
  const fMiss = [];
  for (let f = long.obs[0].f; f <= long.obs[long.obs.length - 1].f; f++) if (!long.obs.some(o => o.f === f)) fMiss.push(f);
  assert.ok(fMiss.length > 0);
  const pts = fMiss.map(f => { const q = project(cam, truth.ballAt(f / raw.fps).p); return { t: f / raw.fps, u: q[0], v: q[1] }; });
  const clicked = solveBall(raw.frames, cam, ctx, { ballPoints: pts });
  const seg = clicked.segments.find(s => s.obs.some(o => o.manual));
  assert.ok(seg && seg.obs.filter(o => o.manual).length === pts.length);
  // 全部拿掉 → 和原本一樣
  assert.equal(sig(solveBall(raw.frames, cam, ctx, {})), sig(base));
  assert.notEqual(sig(added), sig(base));
});

// ---------------------------------------------------------------- 觸球與事件

// 驗收：完整回合 ×20（種子固定）：觸球時間誤差 ≤ 0.07 s 的比例 ≥ 90%、觸球者正確 ≥ 85%；事件類型正確 ≥ 90%、回合結束偵測 ≥ 90%。
// 分母是全部真值觸球（漏掉的算錯）。觸球者正確＝事件的追蹤 id 對到的真值球員（追蹤 id 以多數決對到真值）就是觸球者。
// 未達標。種子 1–10 實測（平均／最差）：
//   端線：時間 91.0%／86.2%、觸球者 78.4%／69.1%、類型 83.4%／75.0%、回合結束 79.0%／65.0%
//   側面：時間 95.5%／90.7%、觸球者 85.3%／77.6%、類型 91.8%／84.1%、回合結束 93.0%／80.0%
// 原因（看過失敗的個案）：球段漏掉或串錯一個觸球後，後面的觸球隊別、類型（第幾觸）跟著錯，回合結束也會錯過或多切；
// 觸球者錯多半是遠端兩人相距 1 m 內、遠端追蹤沿視線方向偏 0.3–0.5 m；端線機位深度方向（x）不準，
// 觸球是否過網、在哪一邊最容易判錯。規格門檻保留為 TODO（種子 1 的數字會印出來）；
// 調整後門檻（會失敗）是回歸下限＝10 個種子的最差值再減 0.03，不是目標：
const EVENT_FLOOR = {
  endline: { timeOk: 0.83, playerOk: 0.66, typeOk: 0.72, endOk: 0.62 },
  side: { timeOk: 0.87, playerOk: 0.74, typeOk: 0.81, endOk: 0.77 },
};
for (const camera of CAMS) {
  test(`驗收 觸球與事件（${camera}，20 回合）：規格門檻`, { todo: '未達標：見註解與 vb_report' }, () => {
    const e = match(camera).ev;
    console.log(`# ${camera} 觸球 ${e.n} 次：時間 ${(e.timeOk * 100).toFixed(1)}%、觸球者 ${(e.playerOk * 100).toFixed(1)}%、類型 ${(e.typeOk * 100).toFixed(1)}%、回合結束 ${(e.endOk * 100).toFixed(1)}%、多出 ${e.falseEvents.length} 個`);
    assert.ok(e.timeOk >= 0.90, `時間 ${e.timeOk}`);
    assert.ok(e.playerOk >= 0.85, `觸球者 ${e.playerOk}`);
    assert.ok(e.typeOk >= 0.90, `類型 ${e.typeOk}`);
    assert.ok(e.endOk >= 0.90, `回合結束 ${e.endOk}`);
  });
  test(`驗收 觸球與事件（${camera}，20 回合）：調整後門檻（回歸下限）`, () => {
    const e = match(camera).ev, fl = EVENT_FLOOR[camera];
    assert.ok(e.n >= 100);
    for (const k of Object.keys(fl)) assert.ok(e[k] >= fl[k], `${k} ${e[k]} < ${fl[k]}`);
  });
}

test('事件修正：改類型、強制回合結束；拿掉後還原', () => {
  const r = match('side');
  const ctx = { netHeight: NET_HEIGHT.men };
  const base = buildEvents(r.res.ball, {}, ctx);
  const sig = (x) => JSON.stringify([x.events.map(e => [e.key, e.type]), x.rallies.map(q => [q.start, q.end, q.winner])]);
  const ev = base.events.find(e => e.type === 'set');
  const lab = buildEvents(r.res.ball, { labels: { [ev.key]: 'attack' } }, ctx);
  assert.equal(lab.events.find(e => e.key === ev.key).type, 'attack');
  assert.equal(lab.events.find(e => e.key === ev.key).reason, '使用者修正');
  const R0 = base.rallies[0];
  const tEnd = (R0.start + R0.end) / 2;
  const forced = buildEvents(r.res.ball, { rallyEnds: [{ t: tEnd, winner: 'A' }] }, ctx);
  assert.equal(forced.rallies.length, base.rallies.length + 1, '強制結束會把回合切成兩個');
  assert.equal(forced.rallies[0].endReason, 'manual');
  assert.equal(forced.rallies[0].winner, 'A');
  assert.equal(sig(buildEvents(r.res.ball, {}, ctx)), sig(base));
  assert.notEqual(sig(lab), sig(base));
});

test('整合：analyzeVolleyball 可直接吃校正點；統計合理', () => {
  const { truth, raw } = simulateMatch({ seed: 9, camera: 'endline', rallies: 3, jumps: false });
  const res = analyzeVolleyball(raw, { points: simCalibClicks(truth.camera, { ids: IDS_8_2, rng: makeRng(9) }) });
  assert.equal(res.ok, true);
  assert.equal(res.calib.quality, 'good');
  assert.ok(res.tracks.filter(t => t.visible).length >= 10);
  assert.ok(res.events.some(e => e.type === 'serve'));
  for (const p of res.stats.players) { assert.ok(p.distance >= 0); assert.ok(!(p.maxSpeed > 10)); }
  // 只看非 low 的發球速（low 不進統計，SPEC ⑦）。種子 9 端線第 3 回合的拋球被誤標成發球（low，7.3 m/s），屬事件錯誤，
  // 由事件驗收列反映，這裡不算。
  // 審查 S4 之後：阻力係數在 0.6–1.5 倍範圍內重擬合，長的發球段速度變化常超過 10%（本例 14–20 m/s），
  // 依規定只能是 low，不進統計。這裡改驗：每個發球都有速度範圍；非 low 的才進統計且速度合理；
  // low 的發球必須是因為不確定度（含阻力）過大，而不是被無故降級。
  assert.ok(res.stats.ball.serves.length >= 1, '至少量到一次發球速度');
  for (const s of res.stats.ball.serves) {
    const seg = res.ball.segments.find(g => g.key === s.key) || res.ball.segments.find(g => Math.abs(g.tStart - s.t) < 0.05);
    if (s.confidence === 'low') assert.ok(seg && seg.relSpeed > 0.1 || seg.sigmaPos > 0.3 || seg.confidence === 'low', '低信心要有理由');
    else assert.ok(s.speed > 12 && s.speed < 30, `發球速 ${s.speed}`);
    if (seg) assert.ok(Array.isArray(seg.speedRangeK) && seg.speedRangeK.length === 2);
  }
  const ok = res.stats.ball.serves.filter(s => s.confidence !== 'low');
  if (ok.length) assert.ok(res.stats.ball.serveSpeedMean > 12 && res.stats.ball.serveSpeedMean < 30);
  assert.equal(analyzeVolleyball(raw, null).ok, false);
  assert.ok(inCourt(0, 0) && !inCourt(10, 0));
  assert.equal(landmarks().length, 12);
  assert.ok(CAMERAS.endline && CAMERAS.side);
  assert.ok(playersAt(res.tracks, 5).length > 0);
  assert.ok(evalTracking(res.tracks, truth.detFrames, { camera: truth.camera }).mota > 0.8);
});


// ================================================================ 審查第 1 輪新增

test('靜止候選點：同一位置（3 px 內）連續 ≥ 8 格的候選點被濾掉，會動的不濾', () => {
  const frames = Array.from({ length: 20 }, (_, f) => ({ t: f / 25, persons: null, balls: [
    { u: 504 + 0.5 * Math.sin(f), v: 104, r: 4, score: 0.5 },          // 記分板上的亮點
    { u: 100 + 15 * f, v: 300 - 4 * f, r: 6, score: 0.9 },              // 真的球
  ] }));
  const st = staticCandidates(frames, 3, 8);
  for (let f = 0; f < 20; f++) { assert.ok(st.has(f * 1024 + 0), `第 ${f} 格靜止點`); assert.ok(!st.has(f * 1024 + 1), `第 ${f} 格真球`); }
  // 只出現 5 格的不算靜止
  const short = frames.map((fr, f) => ({ ...fr, balls: f < 5 ? fr.balls : [fr.balls[1]] }));
  assert.equal([...staticCandidates(short, 3, 8)].filter(k => k % 1024 === 0).length, 0);
});

test('校正：標點左右／前後標反時自動改正並回報；相機在地面以下一律 ok:false', () => {
  for (const camera of CAMS) {
    const cam = simCamera(camera);
    const clicks = simCalibClicks(cam, { ids: IDS_8_2, rng: makeRng(3) });
    const base = calibrate(clicks, { width: cam.width, height: cam.height });
    assert.equal(base.ok, true); assert.ok(!base.relabeled);
    // 左右標反（y 鏡像）：自動改正，相機位置和沒標反時一樣
    const mapY = RELABELINGS.mirrorY;
    const swapped = clicks.map(p => ({ ...p, id: mapY(p.id) }));
    const fixed = calibrate(swapped, { width: cam.width, height: cam.height });
    assert.equal(fixed.ok, true, camera);
    assert.equal(fixed.relabeled, 'mirrorY', `${camera} 應回報改正方式`);
    near(Math.hypot(...fixed.C.map((v, i) => v - base.C[i])), 0, 0.05, `${camera} 改正後相機位置`);
    assert.ok(fixed.C[2] > 0.3);
  }
  // 沒有任何對應方式能讓相機在地面以上：回傳理由，不回傳相機
  const cam = simCamera('endline');
  // 相機真的在地面以下 3 m 往上看：所有對應方式解出來的相機都在地面以下
  const under = cameraFromPose({ ...CAMERAS.endline, position: [-16, 0, -3], lookAt: [0, 0, 1.4] });
  const clicks = simCalibClicks(under, { ids: IDS_8_2, rng: makeRng(3) });
  assert.ok(clicks.length >= 8);
  const r = calibrate(clicks, { width: cam.width, height: cam.height });
  assert.equal(r.ok, false); assert.equal(r.reason, 'camera_below_floor');
});

test('輸入防呆：空影格、persons 為 null、NaN／負座標、沒有球候選點都不丟例外', () => {
  const { truth, raw } = simulateMatch({ seed: 4, camera: 'endline', rallies: 1, jumps: false });
  const cam = estimatedCamera(truth.camera, 4);
  assert.equal(analyzeVolleyball({ ...raw, frames: [] }, cam).ok, false);
  assert.equal(analyzeVolleyball({ ...raw, frames: [] }, cam).reason, 'no_frames');
  assert.equal(analyzeVolleyball(null, cam).ok, false);
  const broken = raw.frames.map((f, i) => i % 7 === 0 ? { t: f.t, persons: null, balls: null }
    : i % 11 === 0 ? { ...f, persons: [{ x: NaN, y: 1, w: 2, h: 3 }, { x: 10, y: 10, w: -5, h: 3 }], balls: [{ u: NaN, v: 3 }, { u: -40, v: -20, r: 3 }] }
    : { ...f, balls: [] });
  const res = analyzeVolleyball({ ...raw, frames: broken }, cam);
  assert.equal(res.ok, true);
  assert.equal(res.ball.segments.length, 0, '沒有球候選點 → 沒有段');
  assert.ok(res.quality.dropped.persons > 0 && res.quality.dropped.balls > 0);
  const s = sanitizeFrames([{ t: 2, balls: [] }, { t: NaN }, { t: 1, persons: [{ x: 1, y: 1, w: 1, h: 1 }] }]);
  assert.deepEqual(s.frames.map(f => f.t), [1, 2]);
  assert.equal(s.dropped.frames, 1);
});

// 信心等級的保證（兩個機位同一個意思，審查 S6-i）：
//   high   ⇒ 初速誤差 < 10% 而且 3D RMSE < 0.35 m（每一段都要成立）
//   medium ⇒ 初速誤差 < 20% 而且 3D RMSE < 1.0 m（統計上：至少 95% 的段成立；實測每個機位 20 回合約 1 段例外）
//   阻力係數在 0.6–1.5 倍範圍內重擬合，球速變化 > 10% 的段一定是 low（審查 S4）
// 側面機位沒有 high：沿視線方向（橫越球場）的深度由校正誤差主導（calRel × 距離），達不到 high 的位置門檻。
for (const camera of CAMS) {
  test(`信心等級（${camera}）：medium 的誤差保證、阻力範圍 > 10% 一定是 low`, () => {
    const r = match(camera);
    const med = r.ball.segs.filter(s => s.conf === 'medium' && s.trueFrac >= 0.8);
    const okMed = med.filter(s => s.v0Err < 0.20 && s.rmse3d < 1.0);
    console.log(`# ${camera} medium ${okMed.length}/${med.length} 在保證內；high ${r.ball.segs.filter(s => s.conf === 'high').length} 段`);
    assert.ok(med.length >= 10);
    // 回歸下限 90%（實測：端線 49/49、側面 78/84 = 93%）；95% 的目標見下一個 TODO 測試
    assert.ok(okMed.length >= 0.90 * med.length, `medium 保證：${okMed.length}/${med.length}`);
    const segs = r.res.ball.segments;
    assert.ok(segs.every(s => Array.isArray(s.speedRangeK) && Number.isFinite(s.relSpeedDrag)));
    const wide = segs.filter(s => s.relSpeedDrag > CONF_RULES.dragRelMax);
    assert.ok(wide.length > 0, '應該有阻力範圍很寬的段（長的發球）');
    assert.ok(wide.every(s => s.confidence === 'low'));
  });
}

// 側面機位的 medium 例外（種子 1、20 回合，6 段）：5 段是回合結束後的反彈段、1 段扣球，3D 誤差 1.2–2.7 m，
// 但含先驗與不含先驗的位置 σ 都只有 0.2–0.3 m：擬合落在沿視線方向的錯誤局部解，共變異數（局部曲率）看不出來。
for (const camera of CAMS) {
  test(`信心等級（${camera}）：medium ⇒ 初速 < 20%、RMSE < 1 m（至少 95% 的段）`, camera === 'side' ? { todo: '未達標：側面 78/84（93%），錯誤局部解的段被標 medium，見註解' } : {}, () => {
    const med = match(camera).ball.segs.filter(s => s.conf === 'medium' && s.trueFrac >= 0.8);
    const okMed = med.filter(s => s.v0Err < 0.20 && s.rmse3d < 1.0);
    assert.ok(okMed.length >= 0.95 * med.length, `${okMed.length}/${med.length}`);
  });
}

test('追蹤（擬真偵測器：閃爍、10 fps、切框／併框、腳點誤差和框高成比例）：每隊同時最多 6 條、沒有場外的可見追蹤、片段數有限', () => {
  for (const camera of CAMS) for (const seed of [1, 2]) {
    const r = caseTracking(seed, camera, { occlusion: true, det: { realistic: true, fps: 10 } });
    // 實測（種子 1–3）：可見追蹤 13–18 條、每隊同時最多 6 條、場外 0 條；沒有補空檔時是 37–60 條
    assert.ok(r.maxSide <= 6, `${camera} ${seed} 每隊同時 ${r.maxSide} 條`);
    assert.equal(r.meanOff, 0);
    assert.ok(r.nTracks <= 20, `${camera} ${seed} 可見追蹤 ${r.nTracks} 條`);
  }
});

test('追蹤：補空檔把片段接起來（片段變少），而且不因此多出跨網的追蹤', () => {
  const { truth, raw } = simulateMatch({ seed: 2, camera: 'endline', duration: 30, jumps: false, det: { realistic: true, fps: 10 } });
  const cam = estimatedCamera(truth.camera, 2);
  const onAll = trackPlayers(raw.frames, cam).tracks, offAll = trackPlayers(raw.frames, cam, {}, { closeGap: 0 }).tracks;
  const on = onAll.filter(t => t.visible), off = offAll.filter(t => t.visible);
  assert.ok(on.length < off.length, `補空檔 ${on.length} 條、不補 ${off.length} 條`);
  // 跨網：兩側都有 ≥ 5% 的樣本離網 2.5 m 以上。擬真偵測器下，網前兩隊球員重疊（併框）時線上追蹤本身就會對調 ID，
  // 不補空檔也有；這裡只保證補空檔不增加這種追蹤（補空檔本身拒絕跨網的配對）。算全部追蹤（含不顯示的），
  // 因為不補空檔時有些跨網的片段太短而不顯示，只算可見的會誤判。
  const crossing = (list) => list.filter(tr => { let a = 0, b = 0; tr.x.forEach(x => { if (x < -2.5) a++; if (x > 2.5) b++; }); return Math.min(a, b) > 0.05 * tr.x.length; }).length;
  assert.ok(crossing(onAll) <= crossing(offAll), `跨網追蹤：補 ${crossing(onAll)}、不補 ${crossing(offAll)}`);
});

// 實拍回歸：tekma 片段，B 隊在 1.5 s 發球、之後是同一個回合到影片結束、球沒落地（衍生資料與授權見 tests/fixtures/volleyball/README.md）。
// 標註第 2 版（tekma_truth.json）：逐格看全畫面重做。第 1 版只看球的特寫，把開頭的發球標成「回合進行中」、好幾個觸球的隊伍標反，
// 前兩輪依第 1 版算的「隊伍正確 5–7/14」「發球數 = 0」都不可信，已作廢。
// 實測（兩份偵測結果，標註第 2 版）：回合 1、發球 1（B，正確）、位置不合理 0、可見追蹤 17、場外 0、覆蓋 0.89、多出事件 1；
// 觸球召回（high+med）17/21 與 16/21、隊伍正確 16/19 與 15/18、類型正確 15/19 與 12/18。
// 可見追蹤 17 而不是 16：補空檔拒絕會造成明顯跨網的配對（拿掉這條規則是 15 條，但其中幾條追蹤跨網，身分是錯的）。
const realCache = new Map();
const real = (n) => { if (!realCache.has(n)) realCache.set(n, scoreReal(n)); return realCache.get(n); };
for (const n of REAL_DUMPS) {
  test(`實拍回歸（${n}）：一個回合、開頭的 B 隊發球有找到而且只有這一個發球、事件位置合理、追蹤不破碎`, () => {
    const r = real(n);
    assert.equal(r.rallies, 1); assert.equal(r.serves, 1); assert.ok(r.serveOk, '發球的時間或隊伍不對');
    assert.equal(r.implausible, 0);
    // 回歸下限（現況）：可見追蹤 ≤ 18（實測 17）；目標 ≤ 16 見下面的 TODO
    assert.ok(r.visibleTracks <= 18, `可見追蹤 ${r.visibleTracks}`);
    assert.equal(r.offCourtTracks, 0);
    assert.ok(r.coverage >= 0.85, `覆蓋 ${r.coverage}`);
    assert.ok(r.extra <= 4, `多出事件 ${r.extra}`);
    assert.ok(r.res.ball.staticCandidates > 0 || r.res.quality.staticCandidates > 0, '核心的靜止點過濾仍在作用（(1192,336) 附近的漂移點）');
    // 回歸下限（現況，不是目標）：召回 high+med ≥ 15/21、隊伍正確 ≥ 80%、類型正確 ≥ 60%
    assert.ok(r.recallHM >= 15, `召回 ${r.recallHM}/${r.nHM}`);
    assert.ok(r.sideOk >= 0.8 * r.sideN, `隊伍 ${r.sideOk}/${r.sideN}`);
    assert.ok(r.typeOk >= 0.6 * r.typeN, `類型 ${r.typeOk}/${r.typeN}`);
  });
  test(`實拍目標（${n}）：觸球召回 high+med ≥ 17/21、隊伍正確 ≥ 80%、可見追蹤 ≤ 16`, { todo: '未達標：可見追蹤 17；第二份偵測結果的召回 16/21；見報告' }, () => {
    const r = real(n);
    assert.ok(r.visibleTracks <= 16, `可見追蹤 ${r.visibleTracks}`);
    assert.ok(r.recallHM >= 17, `召回 ${r.recallHM}/${r.nHM}`);
    assert.ok(r.sideOk >= 0.8 * r.sideN, `隊伍 ${r.sideOk}/${r.sideN}`);
  });
}

// ---------------------------------------------------------------- 審查第 2 輪

test('可觸及候選：視線經過球員可觸及範圍才是候選；擬合深度只在可信時（下限小）有作用', () => {
  const cam = withGroundSigma(cameraFromPose({ position: [-16, 0, 3], lookAt: [0, 0, 1] }));
  const pl = [{ id: 1, team: 'A', x: -4, y: 1 }, { id: 2, team: 'B', x: 4, y: -2 }];
  const uv = project(cam, [-4, 1.3, 2.5]);
  const cs = reachCandidates(cam, uv, pl);
  assert.equal(cs[0].id, 1);
  assert.ok(cs[0].miss < 0.4 && Math.abs(cs[0].z - 2.5) < 0.3, JSON.stringify(cs[0]));
  assert.ok(!cs.some(c => c.id === 2), '視線離 B 球員 3 m：不是候選');
  // 側向偏 2 m：沒有候選
  assert.equal(reachCandidates(cam, project(cam, [-4, 3.3, 2.5]), pl).length, 0);
  // 太高（視線在他那裡 5 m 高）：不是候選
  assert.equal(reachCandidates(cam, project(cam, [-4, 1, 5.5]), pl).filter(c => c.id === 1).length, 0);
  // 擬合深度：擬合點在 9 m 外，下限 0.3 m（深度可信）→ 分數幾乎是 0；下限 5 m（深度不可信）→ 幾乎不受影響
  const far = { p: [5, 1.3, 2.5], sigmaP: [0.1, 0.1, 0.1] };
  const tight = reachCandidates(cam, uv, pl, {}, { ...far, floor: 0.3 }).find(c => c.id === 1);
  const loose = reachCandidates(cam, uv, pl, {}, { ...far, floor: 5 }).find(c => c.id === 1);
  assert.ok(!tight || tight.score < 0.01, `深度可信時應排除：${tight && tight.score}`);
  assert.ok(loose && loose.score > 0.1 && loose.score > 0.1 * cs[0].score, `深度不可信時應保留：${loose && loose.score}`);
});

// 短片段（同一場比賽，各從發球前 2–5 s 開始；沒有 _v2 的是舊版觀測層的偵測結果，_v2 是最終版觀測層）：
// 發球要找到、隊伍要對，不能多出發球前拿球的「回合」，得分方要對。這些片段在調整規則時用過，不是盲測。
// 標註第 2 版：serve.t 是擊球的時刻（第 1 版標的是拋球）。
// 實測：8 份裡 7 份找到發球（時間差 ≤ 0.04 s）且隊伍正確；有接發球的 6 份裡找到 4 份（r2_v2、r3_v2 沒找到）；8 份的得分方都正確。
// 已知沒過的一份（tekma_r3_v2）：發球那段飛行的球完全沒被偵測到，核心看不到發球，把回合標成「進行中」，見下面的 TODO。
const SERVE_UNSEEN = new Set(['tekma_r3_v2']);
for (const n of DEV_CLIPS) {
  test(`實拍短片段（${n}）：${SERVE_UNSEEN.has(n) ? '只有一個回合、沒有假發球、得分方正確' : '找到發球（±0.35 s）而且隊伍正確、只有一個回合、沒有多的發球、得分方正確'}`, () => {
    const r = scoreDev(n);
    console.log(`# ${n}：${r.events.join(' ')}`);
    assert.equal(r.rallies, 1, `回合數 ${r.rallies}（發球前拿球、拍球不是回合）`);
    if (SERVE_UNSEEN.has(n)) assert.equal(r.serves, 0);
    else {
      assert.ok(r.serveFound, `沒找到發球：${r.events.join(' ')}`);
      assert.ok(r.serveTeamOk, '發球隊伍錯');
      assert.equal(r.serves, 1);
    }
    if (r.winnerTruth) assert.equal(r.winner, r.winnerTruth, '得分方');
    if (r.extra != null) assert.equal(r.extra, 0, `多出的事件：${r.events.join(' ')}`);
  });
}
test('實拍短片段目標：發球那段飛行沒被偵測到時（tekma_r3_v2）仍然找到發球', { todo: '未達標：沒有球的觀測就沒有發球事件；要靠觀測層補偵測或使用者手動補點' }, () => {
  const r = scoreDev('tekma_r3_v2');
  assert.ok(r.serveFound && r.serveTeamOk, r.events.join(' '));
});
test('實拍短片段目標：有接發球的 6 份都找到接發球', { todo: '未達標：tekma_r2_v2、tekma_r3_v2 沒找到（那裡沒有球段，或時間差超過 0.4 s）' }, () => {
  for (const n of DEV_CLIPS) { const r = scoreDev(n); if (r.hasReception) assert.ok(r.receiveFound && r.receiveTeamOk, `${n}：${r.events.join(' ')}`); }
});

test('發球（模擬，種子 1）：真值發球以正確隊伍標成發球的比例 ≥ 90%，假發球 ≤ 1', () => {
  // 實測（種子 1–2）：端線 19/20、18/20（假 0、2），側面 20/20、19/20（假 0、0）
  for (const camera of CAMS) {
    const r = match(camera);
    const ts = r.truth.contacts.filter(c => c.type === 'serve');
    const hit = ts.filter(s => r.res.events.some(e => e.type === 'serve' && Math.abs(e.t - s.t) < 0.2 && e.team === s.team)).length;
    const fake = r.res.events.filter(e => e.type === 'serve' && !ts.some(s => Math.abs(e.t - s.t) < 0.2)).length;
    assert.ok(hit >= 0.9 * ts.length, `${camera} 發球 ${hit}/${ts.length}`);
    assert.ok(fake <= 1, `${camera} 假發球 ${fake}`);
  }
});

test('物理上不可能的值輸出 null（不夾值）：觸球高度 < 0 或 > 3.9 m → height null、信心 low；標誌桿內過網低於網頂 → clearance null', () => {
  const cases = [...REAL_DUMPS.map(n => real(n).res), ...CAMS.map(c => match(c).res)];
  let nNullH = 0, nNullC = 0;
  for (const res of cases) {
    for (const e of res.events) {
      if (e.height == null) { nNullH++; assert.equal(e.confidence, 'low'); assert.equal(e.implausible, true); }
      else assert.ok(e.height >= 0 && e.height <= 3.9, `高度 ${e.height}`);
    }
    for (const c of res.ball.crossings) {
      if (c.clearance == null) { nNullC++; assert.ok(c.implausible); }
      else if (!c.outsideAntenna) assert.ok(c.clearance >= 0, `過網高度 ${c.clearance}`);
    }
    for (const x of res.stats.ball.netCrossings) if (x.clearance == null) assert.equal(x.confidence, 'low');
    for (const p of res.stats.players) for (const h of p.contactHeights) assert.ok(Number.isFinite(h) && h >= 0);
  }
  // 這些資料裡確實有不合理的值（實拍 26.90 s 的觸球高度 −0.17 m、模擬端線的過網），測試才有意義
  assert.ok(nNullH >= 1 && nNullC >= 1, `null 高度 ${nNullH}、null 過網 ${nNullC}`);
});

test('typeAuto：沒有修正時 type 一律等於 typeAuto；改類型只改那一個事件的 type', () => {
  for (const res of [...REAL_DUMPS.map(n => real(n).res), ...CAMS.map(c => match(c).res)]) {
    assert.ok(res.events.every(e => e.type === e.typeAuto), res.events.filter(e => e.type !== e.typeAuto).map(e => `${e.t}:${e.type}/${e.typeAuto}`).join(' '));
  }
  const r = match('side');
  const ev = r.res.events.find(e => e.type === 'set');
  const res2 = analyzeVolleyball(r.raw, r.cam, { labels: { [ev.key]: 'attack' } });
  const diff = res2.events.filter(e => e.type !== e.typeAuto);
  assert.equal(diff.length, 1); assert.equal(diff[0].key, ev.key); assert.equal(diff[0].typeAuto, 'set');
});

test('實拍：每隊任何時刻最多 6 條可見追蹤', () => {
  for (const n of REAL_DUMPS) {
    const res = real(n).res;
    const t0 = Math.min(...res.tracks.map(t => t.start)), t1 = Math.max(...res.tracks.map(t => t.end));
    for (let t = t0; t <= t1; t += 0.05) for (const team of ['A', 'B']) {
      const k = res.tracks.filter(tr => tr.visible && tr.team === team && trackAt(tr, t, 0)).length;
      assert.ok(k <= 6, `${n} ${team} 在 ${t.toFixed(2)} s 有 ${k} 條`);
    }
  }
});

test('段尾觸球（實拍）：可以刪除；改的類型在同一段新增觸球後還在；沒有後續飛行的攻擊列在統計裡但沒有數值', () => {
  const { raw, points } = loadReal('tekma_lite2');
  const run = (opts = {}) => analyzeVolleyball(raw, { points }, opts);
  const base = run();
  const ends = base.events.filter(e => String(e.key).startsWith('e'));
  assert.ok(ends.length >= 2, `段尾觸球事件只有 ${ends.length} 個`);
  const e = ends[1];
  // 刪除
  const rm = run({ contactsRemove: [e.key] });
  assert.ok(!rm.events.some(x => x.key === e.key), '刪除後還在');
  assert.equal(rm.events.length, base.events.length - 1);
  // 改類型，再在同一段前面新增一個觸球：key 不變、類型還在
  const other = e.typeAuto === 'set' ? 'dig' : 'set';
  const lab = run({ labels: { [e.key]: other }, contactsAdd: [e.t - 0.6] });
  const got = lab.events.find(x => x.key === e.key);
  assert.ok(got, '新增觸球後段尾觸球的 key 變了');
  assert.equal(got.type, other);
  assert.equal(got.typeAuto, e.typeAuto);
  // 統計：每個攻擊事件都列出來；段尾的沒有球速（null），不進平均
  const attacks = base.events.filter(x => x.type === 'attack');
  assert.equal(base.stats.ball.attacks.length, attacks.length);
  for (const a of base.stats.ball.attacks) {
    if (String(a.key).startsWith('e')) { assert.equal(a.speed, null); assert.equal(a.confidence, 'low'); }
    else assert.ok(a.speed > 0);
  }
  assert.ok(!/NaN|undefined/.test(JSON.stringify(base.stats)));
});

// ---------------------------------------------------------------- 側面機位：沒看到擊球的發球

test('發球（模擬，側面機位，擊球前後 0.25 s 沒有球的觀測）：往回外推補上的發球隊伍都對、信心 low、沒有假發球', () => {
  // 實測（種子 1–3，各 6 回合，共 18 個發球）：修正前找到 9 個，修正後 12 個（其中 3 個是外推補上的）；假發球 0
  let hit = 0, inferred = 0, total = 0;
  for (const seed of [1, 2, 3]) {
    const { truth, raw } = simulateMatch({ seed, camera: 'side', rallies: 6, jumps: false, det: { occlusion: false } });
    const cam = estimatedCamera(truth.camera, seed);
    const serves = truth.contacts.filter(c => c.type === 'serve');
    const frames = raw.frames.map(f => serves.some(s => f.t > s.t - 1.5 && f.t < s.t + 0.25) ? { ...f, balls: [] } : f);
    const res = analyzeVolleyball({ ...raw, frames }, cam, {}, {});
    total += serves.length;
    for (const e of res.events.filter(e => e.type === 'serve')) {
      const s = serves.find(s => Math.abs(e.t - s.t) < 0.3);
      assert.ok(s, `種子 ${seed}：${e.t.toFixed(2)} s 的發球不是真的`);
      assert.equal(e.team, s.team, `種子 ${seed}：發球隊伍`);
      hit++;
      if (/外推/.test(e.reason || '')) { inferred++; assert.equal(e.confidence, 'low'); assert.ok(Math.abs(e.t - s.t) < 0.2, `外推的發球時間差 ${(e.t - s.t).toFixed(2)} s`); }
    }
  }
  assert.ok(inferred >= 3, `外推補上的發球 ${inferred}`);
  assert.ok(hit >= 11, `發球 ${hit}/${total}`);
});

// ---- 得分方、回合切分、發球的擊球點檢查、像素長寬比（實拍邊線機位找到的四個問題） ----

test('得分方（模擬，每個回合的最後一擊到落地都沒有球的觀測）：有下一球發球可對照的回合用發球方判，全對；不用這條規則時大多判錯', () => {
  // 實拍最常見的失敗：扣球／攔網沒追到，系統拿更早的那段飛行（多半是舉球）外推落點，得分方判反。
  // 實測（種子 1–3，各 6 回合）：端線 新 17 對 2 錯／舊 4 對 15 錯；側面 新 16 對 2 錯／舊 5 對 13 錯。新規則錯的都是片段最後一個回合（沒有下一球）。
  for (const camera of ['endline', 'side']) {
    const on = { right: 0, wrong: 0, nsRight: 0, nsWrong: 0 }, off = { right: 0, wrong: 0 };
    for (const seed of [1, 2, 3]) {
      const { truth, raw } = simulateMatch({ seed, camera, rallies: 6, jumps: false, det: { occlusion: false } });
      const cam = estimatedCamera(truth.camera, seed);
      const tr = truth.rallies;
      const lastC = tr.map(x => { const cs = truth.contacts.filter(c => c.rally === x.index); return cs.length > 1 ? cs[cs.length - 1] : null; });
      const frames = raw.frames.map(f => tr.some((x, i) => lastC[i] && f.t > lastC[i].t - 0.15 && f.t < x.landing.t + 0.3) ? { ...f, balls: [] } : f);
      for (const [acc, params] of [[on, {}], [off, { events: { winnerFromNextServe: false } }]]) {
        const res = analyzeVolleyball({ ...raw, frames }, cam, {}, params);
        res.rallies.forEach((r, i) => {
          const m = tr.find(x => Math.abs(r.start - x.t0) < 2.5 || (r.start > x.t0 - 1 && r.start < x.landing.t));
          if (!m || !r.winner) return;
          const ok = r.winner === m.winner;
          acc[ok ? 'right' : 'wrong']++;
          if (acc === on && r.winnerSource === 'next_serve') { on[ok ? 'nsRight' : 'nsWrong']++; assert.ok(i + 1 < res.rallies.length, '最後一個回合不會用下一球的發球方'); }
          if (acc === off) assert.notEqual(r.winnerSource, 'next_serve');
        });
      }
    }
    assert.equal(on.nsWrong, 0, `${camera}：由下一球發球方判的得分方錯了 ${on.nsWrong} 個`);
    assert.ok(on.nsRight >= 13, `${camera}：由下一球發球方判的回合 ${on.nsRight}`);
    assert.ok(on.right >= 15, `${camera}：新規則判對 ${on.right}、判錯 ${on.wrong}`);
    assert.ok(off.right <= 8, `${camera}：不用這條規則時判對 ${off.right}（這個測試要在舊規則下會錯才有意義）`);
  }
});

test('回合切分（模擬，側面機位，回合中段 1–2 秒沒有球的觀測）：沒看到發球的後半段接回同一個回合，回合數等於真值', () => {
  // 實測（種子 3、4、5，各 6 回合）：不接回 8＋8＋7＝23 個回合，接回後 6＋6＋6＝18
  let on = 0, off = 0, truthN = 0, merged = 0;
  for (const seed of [3, 4, 5]) {
    const { truth, raw } = simulateMatch({ seed, camera: 'side', rallies: 6, jumps: false, det: { occlusion: false } });
    const cam = estimatedCamera(truth.camera, seed);
    const frames = raw.frames.map(f => truth.rallies.some(x => { const cs = truth.contacts.filter(c => c.rally === x.index); return cs.length >= 6 && f.t > cs[2].t + 0.25 && f.t < cs[4].t + 0.1; }) ? { ...f, balls: [] } : f);
    truthN += truth.rallies.length;
    off += analyzeVolleyball({ ...raw, frames }, cam, {}, { events: { mergeAfterExtrap: false } }).rallies.length;
    const res = analyzeVolleyball({ ...raw, frames }, cam, {}, {});
    on += res.rallies.length; merged += res.rallies.filter(r => r.merged).length;
    for (const r of res.rallies) assert.ok(!r.inProgress || r.index === 0, `種子 ${seed}：第 ${r.index + 1} 個回合沒看到發球卻被當成新回合`);
  }
  assert.equal(on, truthN, `接回後的回合數 ${on}，真值 ${truthN}`);
  assert.ok(off >= truthN + 3, `不接回時的回合數 ${off}（這個測試要在舊規則下會多出回合才有意義）`);
  assert.ok(merged >= 3, `接回的回合 ${merged}`);
});

test('發球的擊球點與球速（側面機位才檢查）：實拍量到的發球都通過，場外救回來的高球不通過；端線機位不檢查', () => {
  const side = [0, -19, 7], end = [-16, 0, 3];
  // 實拍（邊線機位）量到的發球：擊球點、擊球後速度、發球隊
  const real = [
    [[8.62, 2.79, 2.73], [-15.54, -3.85, 5.05], 'B'], [[7.15, 1.12, 2.91], [-14.63, -1.6, 3.8], 'B'],
    [[-9.39, 4.18, 2.22], [19.26, -1.27, 3.56], 'A'], [[-8.43, 0.27, 3.18], [14.14, 0.32, 4.6], 'A'], [[-8.32, 0.69, 2.96], [14.35, 1.21, 6.14], 'A'],
  ];
  for (const [p, v, team] of real) assert.ok(serveKinematicsOK(p, v, team, side), `發球 ${p} 應該通過`);
  // 場外救回來的高球（被看成拋球之後的「擊球」）：不在後場、往對方的水平速度只有 2.3 m/s
  const lobP = [-3.3, -8.16, 2.38], lobV = [2.32, 4.13, 7.22];
  assert.equal(serveKinematicsOK(lobP, lobV, 'A', side), false);
  assert.equal(serveKinematicsOK([-8.5, 0, 2.5], [2.3, 0, 7], 'A', side), false, '後場但球沒有往對方快速飛');
  assert.equal(serveKinematicsOK([-1.0, 0, 2.5], [9, 0, 4], 'A', side), false, '球速夠但擊球點在網前（往回外推到端線要 0.9 s）');
  // 擊球那一下沒看到、第一次看到球時已經飛了 0.25 s（離端線 4.5 m）：仍然是發球
  assert.equal(serveKinematicsOK([-4.5, 1, 2.9], [18, 0.5, 2], 'A', side), true);
  assert.equal(serveKinematicsOK([-8.5, 0, 2.5], [-15, 0, 4], 'A', side), false, '往自己的後方飛');
  // 端線機位：x 是深度，不可信，不檢查
  assert.equal(serveKinematicsOK(lobP, lobV, 'A', end), true);
  assert.equal(serveKinematicsOK(lobP, lobV, 'A', null), true);
  // 關掉這條檢查時，模擬比賽找到的發球不變（確認它沒有擋掉真的發球）
  for (const camera of ['side', 'endline']) {
    const { truth, raw } = simulateMatch({ seed: 2, camera, rallies: 6, jumps: true, det: { occlusion: false } });
    const cam = estimatedCamera(truth.camera, 2);
    const sv = (params) => analyzeVolleyball(raw, cam, {}, params).events.filter(e => e.type === 'serve').map(e => `${e.t.toFixed(2)}${e.team}`).join(' ');
    const a = sv({}), b = sv({ events: { serveKin: false } });
    assert.equal(a, b, `${camera}：有沒有這條檢查，發球應該一樣`);
    assert.ok(a.split(' ').length >= 4, `${camera}：發球 ${a}`);
  }
});

test('像素長寬比：影片被橫向壓窄或拉寬時自動估出倍數並修正；正方形像素不會誤判；只有地面點時不估', () => {
  const W = 1920, H = 1080;
  const poses = { side: { position: [0.3, -19, 6.5], lookAt: [0, 0, 1.0], hfovDeg: 50 }, corner: { position: [-15, -9, 5], lookAt: [0, 0, 1.2], hfovDeg: 62 }, endline: { position: [-17, 0.4, 4], lookAt: [0, 0, 1.4], hfovDeg: 60 } };
  const stretch = (cam, a) => makeCamera({ f: cam.f, R: cam.R, t: cam.t, width: W, height: H, aspect: a });
  for (const [name, pose] of Object.entries(poses)) {
    const sq = cameraFromPose({ ...pose, width: W, height: H });
    for (const a of [0.84, 1.19, 1.3333]) {
      const truthCam = stretch(sq, a);
      // 投影與反投影互為反函數（含 aspect）
      const q = project(truthCam, [3, -2, 0]); const g = imageToGround(truthCam, q[0], q[1]);
      near(g[0], 3, 1e-6); near(g[1], -2, 1e-6);
      near(q[0] - W / 2, (project(sq, [3, -2, 0])[0] - W / 2) * a, 1e-6, '橫向座標是正方形像素時的 a 倍');
      for (const seed of [1, 2]) {
        const pts = simCalibClicks(truthCam, { ids: IDS_8_2, sigma: 1.5, rng: makeRng(700 + seed) });
        const c = calibrate(pts, { width: W, height: H });
        assert.ok(c.ok && c.quality === 'good', `${name} a=${a}：${c.ok ? c.quality + ' ' + c.rmsPx.toFixed(1) : c.reason}`);
        near(c.aspect, a, 0.03, `${name} 種子 ${seed}：估出的倍數`);
        assert.ok(c.warnings && /不是正方形/.test(c.warnings[0]), '要有說明');
        const dC = Math.hypot(c.C[0] - truthCam.C[0], c.C[1] - truthCam.C[1], c.C[2] - truthCam.C[2]);
        assert.ok(dC < 1.2, `${name} a=${a} 種子 ${seed}：相機位置差 ${dC.toFixed(2)} m`);
        // 修正後場內的點投影誤差小（用真相機比）
        for (const X of [[-6, 3, 0], [4, -4, 0], [0, 0, 2.43], [7, 2, 3]]) { const u = project(c, X), v = project(truthCam, X); assert.ok(Math.hypot(u[0] - v[0], u[1] - v[1]) < 12, `${name} a=${a}：${X} 投影差 ${Math.hypot(u[0] - v[0], u[1] - v[1]).toFixed(1)} px`); }
      }
    }
    // 正方形像素：不會去估（aspect 維持 1，沒有警告）
    for (const seed of [1, 2, 3]) {
      const c = calibrate(simCalibClicks(sq, { ids: IDS_8_2, sigma: 2.5, rng: makeRng(800 + seed) }), { width: W, height: H });
      assert.equal(c.aspect, 1, `${name} 種子 ${seed}：正方形像素被誤判成 ${c.aspect}`);
      assert.ok(!c.warnings);
    }
  }
  // 只有地面點：7 個參數幾乎都配得上，看不出像素不是正方形 → 不估（已知限制：這時算出來的相機位置與焦距是偏的）
  const g = simCalibClicks(stretch(cameraFromPose({ ...poses.side, width: W, height: H }), 0.84), { ids: IDS_8_2.filter(id => !/net|ant/i.test(id)), sigma: 1.0, rng: makeRng(9) });
  assert.equal(calibrateAspect(g, { width: W, height: H }), null);
  assert.equal(calibrate(g, { width: W, height: H }).aspect, 1);
});
