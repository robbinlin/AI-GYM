// 匹克球自動分析的合成真值檢查（docs/SPORTS_SCIENCE_SPEC.md C.3 第 4 點）：給 pickleball-auto.test.mjs 與 pickleball-auto-mutation.test.mjs 共用。
// 觀測用羽球的模擬器（badminton/auto/sim.js；測試檔不受「不 import 別的運動」的限制，docs/PLATFORM.md 14.5）：
// 羽球雙打場地的外框和匹克球場相同（13.40 × 6.10 vs 13.41 × 6.10 m），所以把模擬的觀測交給匹克球的分析（匹克球的地標校正、
// 匹克球的非截擊區），真值的位置、進入非截擊區的次數、搭檔間距都可以從模擬的真值軌跡算出來。
// 注意：模擬的是羽球的移動方式（不是匹克球的戰術），所以這裡證明的是「程式算得對」，不是匹克球的動作有多像。
//
// 容許值（寫測試之前就訂好，來源是 C.3 第 2 點的實拍門檻，合成資料用同一組）：
//   位置中位數誤差：近端 ≤ 0.5 m、遠端 ≤ 1.0 m；進入非截擊區次數：Σ|估計 − 真值| ÷ Σ真值 ≤ 15 %；
//   搭檔間距（橫向、縱向的中位數）：近端 ≤ 0.5 m、遠端 ≤ 1.0 m；時間比例（間距 > 3.5 m、一起上網）：相差 ≤ 0.15。
import { simulateObservations, simCamera, makeRng, SIM_CAMERAS } from '../../js/sports/badminton/auto/sim.js';
import { project } from '../../js/sports/volleyball/calib.js';
import { landmarks } from '../../js/sports/pickleball/court.js';
import { externalLoad, splitRuns } from '../../js/sports/shared/external-load.js';

export const TOL = { posNear: 0.5, posFar: 1.0, entriesRel: 0.15, spacingNear: 0.5, spacingFar: 1.0, share: 0.15 };
const TRUTH_CODE = { Us0: 'Us_A', Us1: 'Us_B', Opp0: 'Opp_1', Opp1: 'Opp_2' };
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };

/** 匹克球的地標點（模擬相機投影＋σ px 雜訊，畫面外的不點）。 */
export function pickleballClicks(cam, { sigma = 1.5, rng = makeRng(1) } = {}) {
  const out = [];
  for (const l of landmarks()) {
    const q = project(cam, l.p);
    if (!q || q[0] < 0 || q[0] > cam.width || q[1] < 0 || q[1] > cam.height) continue;
    out.push({ id: l.id, u: q[0] + rng.normal(0, sigma), v: q[1] + rng.normal(0, sigma) });
  }
  return out;
}

/** 一組模擬：seed → { sim, input（給 analyzePickleball）, truth:{ players:{ code: samples }, windows } }。 */
export function simCase(seed, o = {}) {
  const cams = Object.keys(SIM_CAMERAS);
  const camera = o.camera ?? cams[seed % cams.length];
  const nearTeam = o.nearTeam ?? (seed % 2 ? 'Us' : 'Opp');
  const sim = simulateObservations({ seed, rallies: o.rallies ?? 6, camera, discipline: 'MD', nearTeam, audio: o.audio ?? true });
  const cam = simCamera(camera);
  const calibPoints = pickleballClicks(cam, { rng: makeRng(seed * 17 + 3) });
  const players = {};
  for (const [code, tc] of Object.entries(TRUTH_CODE)) players[code] = sim.truth.players[tc].map(([t, x, y]) => ({ t, x, y, sx: 0, sy: 0, sig: 0, far: false }));
  const windows = sim.truth.rallies.map(r => [r.tStart, r.tEnd]);
  return { seed, camera, nearTeam, sim, input: { frames: sim.frames, calibPoints, width: 1280, height: 720, fps: sim.fps, audio: sim.audio, nearTeam }, truth: { players, windows, rallies: sim.truth.rallies } };
}

/** 真值軌跡在時刻 t 的位置（線性內插）。 */
export function truthAt(arr, t) {
  let lo = 0, hi = arr.length - 1;
  if (t < arr[0].t || t > arr[hi].t) return null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m].t <= t) lo = m; else hi = m; }
  const a = arr[lo], b = arr[hi], u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}

/**
 * 每隊的身分對應（估計的甲乙 ↔ 真值的 A／B）：整段固定一種，取位置誤差中位數總和比較小的排列。
 * 回傳 { map:{ 估計 code: 真值 code（TRUTH 的鍵，Us0…）}, err:{ code:[誤差…] }, near:[…], far:[…] }。
 */
export function positionErrors(players, truth) {
  const map = {}, errs = {}, near = [], far = [];
  for (const team of ['Us', 'Opp']) {
    const codes = [`${team}0`, `${team}1`];
    const evalPerm = (perm) => codes.map((c, k) => {
      const est = players.find(p => p.code === c).samples.filter(q => q.x != null);
      return est.map(q => { const g = truthAt(truth.players[perm[k]], q.t); return g ? { e: Math.hypot(q.x - g.x, q.y - g.y), far: q.far } : null; }).filter(Boolean);
    });
    const a = evalPerm(codes), b = evalPerm([codes[1], codes[0]]);
    const tot = (x) => x.reduce((s, l) => s + (median(l.map(z => z.e)) ?? 99), 0);
    const best = tot(a) <= tot(b) ? { e: a, perm: codes } : { e: b, perm: [codes[1], codes[0]] };
    codes.forEach((c, k) => { map[c] = best.perm[k]; errs[c] = best.e[k]; for (const z of best.e[k]) (z.far ? far : near).push(z.e); });
  }
  return { map, errs, near: median(near), far: median(far), nNear: near.length, nFar: far.length };
}
export { median };

// ---------- 手寫的合成軌跡（答案可以手算） ----------
/** 離網距離 d(t) 的軌跡（x 固定、我方半場 y = −d），每 dt 一個樣本；sy：縱向不確定度。 */
export function trackOf(dFn, { t0 = 0, t1 = 10, dt = 0.08, x = 0, sy = 0.05, team = 'Us' } = {}) {
  const out = [];
  for (let t = t0; t <= t1 + 1e-9; t += dt) { const d = dFn(t); out.push({ t: +t.toFixed(4), x, y: team === 'Us' ? -d : d, sig: sy * Math.SQRT2, sx: sy, sy, far: team !== 'Us', meas: true }); }
  return out;
}

/**
 * 公式的檢查（手算答案）。M：auto-metrics.js 的匯出（正常版或故意改壞的版本）。回傳不符合的地方（空陣列＝通過）。
 * 每一項的答案寫在旁邊；容許值是「數值方法本身的誤差」，不是看結果訂的。
 */
export function metricChecks(M) {
  const bad = [];
  const near = (name, got, want, tol) => { if (!(Math.abs(got - want) <= tol)) bad.push(`${name}：得到 ${got}，應該是 ${want}（±${tol}）`); };
  const eq = (name, got, want) => { if (got !== want) bad.push(`${name}：得到 ${got}，應該是 ${want}`); };
  const W = [[0, 100]];
  // 1. 遲滯：在線上（2.13 ± 0.25）來回抖動 10 秒：0 次；走進去到 1.5 m：1 次；在 1.9 ± 0.2（跨過進入門檻 1.83 很多次、沒出過 2.43）：仍然 1 次
  eq('線上抖動不算進入', M.kitchenEntries(trackOf(t => 2.13 + 0.25 * Math.sin(t * 7)), W).count, 0);
  const walkIn = trackOf(t => (t < 2 ? 4 : t < 4 ? 4 - (t - 2) * 1.25 : t < 8 ? 1.9 + 0.2 * Math.sin((t - 4) * 9) : 1.9 + (t - 8) * 1.2), { t1: 11 });
  const k1 = M.kitchenEntries(walkIn, W);
  eq('進去一次（中間在進入門檻附近抖動）', k1.count, 1);
  // 進去的時刻：d 從 4 以 1.25 m/s 往下，穿過 2.13 在 t = 2 + (4 − 2.13)/1.25 = 3.496；出來：t = 8 + (2.13 − 1.9)/1.2 = 8.1917
  near('進入的時刻（穿過非截擊區線）', k1.entries[0]?.tIn ?? NaN, 3.496, 0.01);
  near('出來的時刻', k1.entries[0]?.tOut ?? NaN, 8.1917, 0.01);
  near('停留時間', k1.entries[0]?.dwell ?? NaN, 8.1917 - 3.496, 0.02);
  // 先快後慢地走進去：2 m/s 從 4 m 走到 2.0 m（t = 3），再以 0.25 m/s 走到 1.5 m：穿過 2.13 在 t = 2 + (4 − 2.13)/2 = 2.935
  const slow = M.kitchenEntries(trackOf(t => (t < 2 ? 4 : t < 3 ? 4 - 2 * (t - 2) : Math.max(1.5, 2.0 - 0.25 * (t - 3))), { t1: 8 }), W);
  near('先快後慢：進入的時刻是穿過非截擊區線的那一刻', slow.entries[0]?.tIn ?? NaN, 2.935, 0.01);
  // 出來要退到 2.43 m 以後：進去（1.5）→ 退到 2.3（線後、但沒過出來的門檻）→ 再進去（1.5）：只算 1 次
  eq('沒退過出來的門檻不算第二次', M.kitchenEntries(trackOf(t => (t < 2 ? 3 : t < 4 ? 1.5 : t < 6 ? 2.3 : t < 8 ? 1.5 : 3), { t1: 10 }), W).count, 1);
  near('停留時間的平均＝那一次的停留時間', k1.dwellMean?.value ?? NaN, k1.entries[0]?.dwell ?? NaN, 1e-9);
  // 2. 進出兩次：d = 3 − 2 sin(…) 在 1.0 與 5.0 之間：週期 6.283 s 的正弦，10 秒裡 d < 1.83 的段落 2 段（t≈0.6 與 6.9 附近）
  const two = trackOf(t => 3 - 2 * Math.sin(t), { t1: 10 });
  eq('正弦進出：兩次', M.kitchenEntries(two, W).count, 2);
  // 3. 次數的 ±：門檻部分——乾淨的進出（最深 1.0 m，遠低於門檻、σ = 0.05）→ ≈0；最深剛好在進入門檻 1.83 的一段 → p = 0.5，± = 0.5。
  //    全部的 ± ＝ √(門檻部分² ＋ (KITCHEN_MODEL·N)²)
  const kTwo = M.kitchenEntries(two, W);
  near('乾淨的進出：門檻部分 ≈ 0', kTwo.errThreshold, 0, 1e-6);
  near('乾淨的進出：± ＝ 模型誤差 0.18 × 2', kTwo.err, M.KITCHEN_MODEL * 2, 1e-6);
  const edge = trackOf(t => 1.83 + Math.abs(t - 5) * 0.5, { t1: 10, sy: 0.1 });
  const kEdge = M.kitchenEntries(edge, W);
  near('最深剛好在門檻上：門檻部分 = 0.5', kEdge.errThreshold, 0.5, 0.02);
  near('最深剛好在門檻上：± ＝ √(0.5² ＋ (0.18·N)²)', kEdge.err, Math.hypot(kEdge.errThreshold, M.KITCHEN_MODEL * kEdge.count), 1e-9);
  // 一開始就在區裡（1.5 m）、之後走出來（σ = 0.2）：不算一次進入，也不是候選（± = 0，不會變成「估不準」）
  const kIn = M.kitchenEntries(trackOf(t => (t < 3 ? 1.5 : Math.min(5, 1.5 + (t - 3) * 2)), { t1: 8, sy: 0.2 }), W);
  eq('一開始在區裡：不算一次進入', kIn.count, 0);
  near('一開始在區裡：± = 0', kIn.err, 0, 1e-9);
  eq('一開始在區裡：不是候選', kIn.candidates, 0);
  // 4. 到網前：回合 0–12 秒，從 6.7 m 以 2 m/s 往網前走（t ≥ 1 開始）：到 2.63 m 在 t = 1 + (6.7 − 2.63)/2 = 3.035
  const run = trackOf(t => Math.max(1.0, t < 1 ? 6.7 : 6.7 - (t - 1) * 2), { t1: 12 });
  const tn = M.toNetTimes(run, [{ tStart: 0, tEnd: 12 }], { startSd: 0 })[0];
  near('到網前的時間', tn?.at ?? NaN, 3.035, 0.01);
  // 不確定度：σ_y ÷ v = 0.05 / 2 = 0.025 s 與取樣 0.08／√12 = 0.0231 s 的平方和 = 0.034
  near('到網前的 ±', tn?.sd ?? NaN, Math.hypot(0.025, 0.08 / Math.sqrt(12)), 0.003);
  near('到網前的 ±（自動切分的開始 ±0.5 秒）', M.toNetTimes(run, [{ tStart: 0, tEnd: 12 }], { startSd: 0.5 })[0]?.sd ?? NaN, Math.hypot(0.025, 0.08 / Math.sqrt(12), 0.5), 0.003);
  near('到網前的 ±（回合自己帶 sdStart）', M.toNetTimes(run, [{ tStart: 0, tEnd: 12, sdStart: 0 }], { startSd: 0.5 })[0]?.sd ?? NaN, Math.hypot(0.025, 0.08 / Math.sqrt(12)), 0.003);
  // 回合開始 3 秒後才第一次看到這個人（已經在網前）：不知道他什麼時候到的，不算「開始時就在網前」
  const late = trackOf(() => 2.3, { t0: 3, t1: 8 });
  const tl = M.toNetTimes(late, [{ tStart: 0, tEnd: 8 }])[0];
  eq('很晚才看到：不算開始時就在網前', tl?.atStart, false);
  eq('很晚才看到：沒有到網前的時間', tl?.at, null);
  // 停留要連續：兩個在範圍裡的樣本之間缺了 1 秒，不算停留了 0.24 秒
  const gappy = [...trackOf(() => 5, { t1: 2 }), { t: 2.1, x: 0, y: -2.5, sig: 0.07, sx: 0.05, sy: 0.05, far: false, meas: true }, { t: 3.1, x: 0, y: -2.5, sig: 0.07, sx: 0.05, sy: 0.05, far: false, meas: true }, ...trackOf(() => 5, { t0: 3.2, t1: 6 })];
  eq('停留要連續（中間缺樣本）', M.toNetTimes(gappy, [{ tStart: 0, tEnd: 6 }])[0]?.at, null);
  // 中位數的 ±：中間那一個的不確定度（有相同的值時也不會變成 0）；兩個時 √(a² ＋ b²)／2
  const me = M.medianEst([{ value: 3, sd: 0.2 }, { value: 3, sd: 0.2 }, { value: 5, sd: 0.1 }]);
  near('中位數（有相同的值）', me.value, 3, 1e-12); near('中位數的 ±（有相同的值）', me.err, 0.2, 1e-12);
  const me2 = M.medianEst([{ value: 4, sd: 0.4 }, { value: 2, sd: 0.3 }]);
  near('中位數（兩個）', me2.value, 3, 1e-12); near('中位數的 ±（兩個）', me2.err, 0.25, 1e-12);
  const startNear = M.toNetTimes(trackOf(() => 2.3, { t1: 5 }), [{ tStart: 0, tEnd: 5 }])[0];
  eq('回合開始就在網前', startNear?.atStart, true);
  const spike = trackOf(t => (Math.abs(t - 2) < 0.01 ? 2.5 : 5), { t1: 5 });
  eq('只有一個樣本跳進去不算到網前', M.toNetTimes(spike, [{ tStart: 0, tEnd: 5 }])[0]?.at, null);
  eq('沒到網前', M.toNetTimes(trackOf(() => 5, { t1: 5 }), [{ tStart: 0, tEnd: 5 }])[0]?.at, null);
  // 5. 搭檔間距：甲在 x = −1.2、乙在 x = +1.3，縱向甲 2.5、乙 3.4（離網）→ 橫向 2.5、縱向 0.9、間距 2.66（< 3.5）；兩人離網都 ≤ 3.13 的比例：乙 3.4 > 3.13 → 0
  const a = trackOf(() => 2.5, { x: -1.2, t1: 10 }), b = trackOf(() => 3.4, { x: 1.3, t1: 10 });
  const ps = M.partnerSpacing(a, b, W);
  near('橫向間距', ps.lateral?.median ?? NaN, 2.5, 1e-9);
  near('縱向落差', ps.depth?.median ?? NaN, 0.9, 1e-9);
  near('間距 > 3.5 m 的比例', ps.wideShare?.value ?? NaN, 0, 1e-9);
  near('一起上網的比例（乙在 3.4 m）', ps.together?.value ?? NaN, 0, 1e-9);
  near('橫向間距的 ±（兩人各 0.05）', ps.lateral?.err ?? NaN, Math.hypot(0.05, 0.05), 1e-9);
  const c2 = trackOf(() => 2.0, { x: 1.3, t1: 10 });
  near('一起上網的比例（兩人都在 2.5／2.0 m）', M.partnerSpacing(a, c2, W).together?.value ?? NaN, 1, 1e-9);
  const wide = trackOf(() => 2.5, { x: 2.5, t1: 10 });   // 橫向 3.7 > 3.5
  near('間距 > 3.5 m 的比例（3.7 m）', M.partnerSpacing(a, wide, W).wideShare?.value ?? NaN, 1, 1e-9);
  // 6. 工作／休息：回合 [0,10]、[20,26]、[40,48]：工作 24、休息 10 + 14 = 24、比值 1、平均回合 8；
  //    每個邊界 ±0.5：平均回合的 ± = 0.5·√6／3 = 0.408；平均休息的 ± = 0.5·√4／2 = 0.5
  // 回合間隔超過 30 秒（換局、長暫停）不算休息：[0,10]、[20,26]、[66,70] → 休息只有 10 秒
  near('超過 30 秒的間隔不算休息', M.workRest([{ tStart: 0, tEnd: 10 }, { tStart: 20, tEnd: 26 }, { tStart: 66, tEnd: 70 }]).meanRest?.value ?? NaN, 10, 1e-6);
  // 每個邊界自己的不確定度：全部是人工標的（0）→ ± 0、不是自動的
  const wrH = M.workRest([{ tStart: 0, tEnd: 10, sdStart: 0, sdEnd: 0 }, { tStart: 20, tEnd: 26, sdStart: 0, sdEnd: 0 }]);
  near('人工標的邊界：± 0', wrH.meanRally?.err ?? NaN, 0, 1e-12); eq('人工標的邊界：不是自動的', wrH.auto, false);
  const wrM = M.workRest([{ tStart: 0, tEnd: 10, sdStart: 0, sdEnd: 0.5 }, { tStart: 20, tEnd: 26, sdStart: 0, sdEnd: 0 }]);
  near('一個自動的邊界：平均回合的 ± ＝ 0.5／2', wrM.meanRally?.err ?? NaN, 0.25, 1e-4); eq('一個自動的邊界：算自動的', wrM.auto, true);
  const wr = M.workRest([{ tStart: 0, tEnd: 10 }, { tStart: 20, tEnd: 26 }, { tStart: 40, tEnd: 48 }]);
  near('平均回合時間', wr.meanRally?.value ?? NaN, 8, 1e-6);
  near('平均休息時間', wr.meanRest?.value ?? NaN, 12, 1e-6);
  near('工作／休息比', wr.ratio?.value ?? NaN, 1, 1e-6);
  near('平均回合時間的 ±', wr.meanRally?.err ?? NaN, 0.5 * Math.sqrt(6) / 3, 1e-4);
  near('平均休息時間的 ±', wr.meanRest?.err ?? NaN, 0.5, 1e-4);
  // 7. 移動距離：沿 x 等速 1.5 m/s 來回（每 4 秒折返，6 m），沒有雜訊：真值 20 秒 = 30 m。
  //    距離本身是共用 externalLoad 的（這裡逐位相同）；它的 0.4 秒低通在急折返時少算約 5 %（platform 14.3 第 2 點），記在 TEST_REPORT。
  const zig = [];
  for (let t = 0; t <= 20 + 1e-9; t += 0.08) { const ph = (t % 8) / 8; const x = -3 + 6 * (ph < 0.5 ? ph * 2 : 2 - ph * 2); zig.push({ t: +t.toFixed(3), x, y: -4, sig: 0, sx: 0, sy: 0, far: false, meas: true }); }
  const L0 = M.playerLoad(zig, { calSig: 0 });
  near('移動距離＝共用 externalLoad（區間 1.0／2.0／3.5）', L0.load.distance, externalLoad(zig.map(q => ({ t: q.t, x: q.x, y: q.y })), { zones: [1.0, 2.0, 3.5] }).distance, 1e-9);
  near('移動距離大致是真值（−8 % 以內，急折返的低通損失）', L0.load.distance, 30 * 0.96, 30 * 0.04);
  near('沒有雜訊時「雜訊造成的偏高量」是 0', L0.noiseDist, 0, 1e-6);
  const R = makeRng(21), still = [];
  for (let t = 0; t <= 60; t += 0.08) still.push({ t: +t.toFixed(3), x: R.normal(0, 0.15), y: -4 + R.normal(0, 0.15), sig: 0.2, sx: 0.15, sy: 0.15, far: false });
  const Ls = M.playerLoad(still, { calSig: 0 });
  if (!(Ls.noiseDist > 5 && Ls.noiseDist < 60)) bad.push(`站著不動、σ = 0.15：雜訊造成的偏高量 ${Ls.noiseDist}，應該在 5–60 m（實際累積 ${Ls.load.distance.toFixed(1)} m）`);
  // 比例尺：δ = 0.1 m → 相對 √2·0.1／13.41 = 1.05 %
  near('比例尺的相對不確定度', M.playerLoad(zig, { calSig: 0.1 }).scaleRel, Math.SQRT2 * 0.1 / 13.41, 1e-9);
  // 距離的 ±：沒有比例尺與雜訊時，就是模型誤差（近端 DIST_MODEL.near × 距離）
  near('距離的 ± ＝ 模型誤差（近端）', L0.distErr, M.DIST_MODEL.near * L0.load.distance, 1e-6);
  // 速度區間的 ±：沒有比例尺時，就是 ZONE_MODEL × 被追蹤的時間
  L0.zoneErr.forEach((e, i) => near(`速度區間 ${i} 的 ±（模型誤差）`, e, M.ZONE_MODEL.near[i] * L0.load.time, 1e-9));
  // 遠端半場：信心低、用遠端的模型誤差
  const zigFar = zig.map(q => ({ ...q, y: 4, far: true }));
  const Lf = M.playerLoad(zigFar, { calSig: 0 });
  eq('遠端：信心低', Lf.lowConf, true); eq('遠端：用遠端的模型', Lf.side, 'far');
  near('遠端的距離 ±', Lf.distErr, M.DIST_MODEL.far * Lf.load.distance, 1e-6);
  // 搭檔間距的 ±：縱向 = √(σa² ＋ σb²)；兩人距離 3.52 m（門檻 3.5、間距不確定度 0.07）→ 比例的 ± = 0.5；兩人都在 3.15 m（門檻 3.13、σ 0.05）→ ± = 0.5
  near('縱向落差的 ±', ps.depth?.err ?? NaN, Math.hypot(0.05, 0.05), 1e-9);
  const wa = trackOf(() => 2.5, { x: -1.76, t1: 10 }), wb = trackOf(() => 2.5, { x: 1.76, t1: 10 });
  near('間距比例的 ±（剛好在門檻上）', M.partnerSpacing(wa, wb, W).wideShare?.err ?? NaN, 0.5, 1e-9);
  const ta = trackOf(() => 3.15, { x: -1, t1: 10 }), tb = trackOf(() => 3.15, { x: 1, t1: 10 });
  near('一起上網比例的 ±（剛好在門檻上）', M.partnerSpacing(ta, tb, W).together?.err ?? NaN, 0.5, 1e-9);
  // 整場的數字：到網前的中位數不含「開始時就在網前」（三個回合：兩次開始就在、一次 3.035 秒走到）；身分互換的風險
  const rallies3 = [{ tStart: 0, tEnd: 12 }, { tStart: 20, tEnd: 32 }, { tStart: 40, tEnd: 52 }];
  const atNet = (t) => (t < 20 ? 2.3 : t < 40 ? 2.3 : Math.max(1.0, t < 41 ? 6.7 : 6.7 - (t - 41) * 2));
  const mk = (code, d) => ({ code, team: code.startsWith('Us') ? 'Us' : 'Opp', calSig: 0, samples: trackOf(d, { t1: 52, team: code.startsWith('Us') ? 'Us' : 'Opp', x: code.endsWith('0') ? -1 : 1 }) });
  const players = [mk('Us0', atNet), mk('Us1', () => 6.5), mk('Opp0', () => 6.5), mk('Opp1', () => 6.4)];
  const am = M.autoMetrics({ players, rallies: rallies3, span: { t0: 0, t1: 52 }, swapRisk: { Us: [], Opp: [] } });
  near('到網前的中位數不含開始就在網前的回合', am.perPlayer.Us0.toNet.value ?? NaN, 3.035, 0.01);
  const amSw = M.autoMetrics({ players, rallies: rallies3, span: { t0: 0, t1: 52 }, swapRisk: { Us: [7.2], Opp: [] } });
  // 身分沒有在真實影片上驗證過：不論有沒有互換的記號，個人的次數、停留、到網前、距離、速度區間一律不顯示
  for (const res of [am, amSw]) for (const code of ['Us0', 'Us1', 'Opp0', 'Opp1']) {
    const p = res.perPlayer[code];
    for (const k of ['kitchen', 'dwell', 'toNet', 'dist']) if (p[k].show !== false || !p[k].swapHidden) bad.push(`${code} 的 ${k} 還分開顯示`);
    if (!p.zones.every(z => z.time.show === false)) bad.push(`${code} 的速度區間還分開顯示`);
    if (res.teams[code.slice(0, -1)].split !== false) bad.push(`${code.slice(0, -1)} 被分開了`);
  }
  eq('兩人合計：進入次數相加', amSw.teams.Us.kitchen.value, am.perPlayer.Us0.kitchen.value + am.perPlayer.Us1.kitchen.value);
  // 兩人合計的 ±：兩人的 ± 平方和（手算）
  const kU0 = M.kitchenEntries(players[0].samples, rallies3.map(r => [r.tStart, r.tEnd])), kU1 = M.kitchenEntries(players[1].samples, rallies3.map(r => [r.tStart, r.tEnd]));
  near('兩人合計：進入次數的 ±', amSw.teams.Us.kitchen.err, Math.hypot(kU0.err, kU1.err), 1e-9);
  const lU0 = M.playerLoad(players[0].samples, { calSig: 0 }), lU1 = M.playerLoad(players[1].samples, { calSig: 0 });
  near('兩人合計：移動距離', amSw.teams.Us.dist.value, lU0.load.distance + lU1.load.distance, 1e-9);
  near('兩人合計：移動距離的 ±', amSw.teams.Us.dist.err, Math.hypot(lU0.distErr, lU1.distErr), 1e-9);
  near('兩人合計：速度區間的 ±', amSw.teams.Us.zones[0].time.err, Math.hypot(lU0.zoneErr[0], lU1.zoneErr[0]), 1e-9);
  eq('舊紀錄沒有 swapRisk：當成有風險', M.autoMetrics({ players, rallies: rallies3, span: { t0: 0, t1: 52 } }).teams.Us.split, false);
  // 人工標的回合時間是量測，有自動補上的邊界就是估計
  const amH = M.autoMetrics({ players, rallies: rallies3.map(r => ({ ...r, sdStart: 0, sdEnd: 0 })), span: { t0: 0, t1: 52 }, swapRisk: { Us: [], Opp: [] } }, { tagged: true });
  eq('人工標的回合時間：量測', amH.workRest.meanRally?.level, 'measure');
  const amA = M.autoMetrics({ players, rallies: rallies3.map((r, i) => ({ ...r, sdStart: 0, sdEnd: i === 1 ? 0.5 : 0 })), span: { t0: 0, t1: 52 }, swapRisk: { Us: [], Opp: [] } }, { tagged: true });
  eq('有一個自動補上的邊界：估計', amA.workRest.meanRally?.level, 'estimate');
  return bad;
}

/**
 * 併入標記與重播的檢查。X：auto-merge.js 的匯出；Mo：model.js（createMatch、addRally、updateShot）。回傳不符合的地方。
 */
export function mergeChecks(X, Mo) {
  const bad = [];
  let m = Mo.createMatch({ discipline: 'XD', title: 't', now: '2026-12-25T00:00:00.000Z', id: 'pb-test-0002' });
  m = Mo.addRally(m, { tStart: 10, tEnd: 16, winner: 'Us', kind: 'point' });
  m = Mo.addRally(m, { tStart: 30, tEnd: null, winner: 'Opp', kind: 'point', shots: [{ t: 30.2 }, { t: 31.5 }, { t: 32.4 }] });
  m = Mo.updateShot(m, 1, 2, { startZone: 4 });   // 第 2 拍的落點由第 3 拍的起點推出來（不是人工直接填的）
  m = Mo.addRally(m, { tStart: null, tEnd: null, winner: 'Us', kind: 'point', shots: [{ t: 60.2 }, { t: 61.5 }, { t: 62.4 }] });
  const out = X.mergeAutoIntoMatch(m, [{ tStart: 10.4, tEnd: 15.9 }, { tStart: 29.8, tEnd: 36 }, { tStart: 50, tEnd: 55 }, { tStart: 61.0, tEnd: 61.9 }]);
  if (out.added !== 1 || out.filled !== 2 || out.kept !== 1) bad.push(`併入的計數 ${out.added}/${out.filled}/${out.kept}，應該是 1/2/1`);
  const r4 = out.match.rallies.find(r => r.shots.length === 3 && r.shots[0].t === 60.2);
  if (!r4 || r4.tStart !== 60.2 || r4.tEnd !== 62.4) bad.push(`補上的時間把人工記的拍切在外面：${r4?.tStart}–${r4?.tEnd}，應該是 60.2–62.4`);
  const tk = (out.times || []).map(x => `${x.kind}${x.t}`).sort().join(' ');
  if (tk !== 'end36 end55 end62.4 start50 start60.2') bad.push(`記下來的自動邊界 ${tk}`);
  const tr = X.taggedRallies(out.match, { times: out.times });
  const sds = tr.map(r => `${r.sdStart}/${r.sdEnd}`).join(' ');
  if (sds !== '0/0 0/0.5 0.5/0.5 0.5/0.5') bad.push(`回合邊界的不確定度 ${sds}，應該是 0/0 0/0.5 0.5/0.5 0.5/0.5`);
  const sdsU = X.taggedRallies(out.match, null).map(r => `${r.sdStart}/${r.sdEnd}`).join(' ');
  if (sdsU !== '0.5/0.5 0.5/0.5 0.5/0.5 0.5/0.5') bad.push(`不知道哪些是自動的（沒有 merged）時應該全部當成自動的：${sdsU}`);
  const sdsN = X.taggedRallies(out.match, { times: [] }).map(r => `${r.sdStart}/${r.sdEnd}`).join(' ');
  if (sdsN !== '0/0 0/0 0.5/0.5 0/0') bad.push(`merged.times 漏記時，備註還是自動的新回合仍然是自動的：${sdsN}`);
  if (out.match.rallies[1]?.tEnd !== 36) bad.push('缺的結束時間沒補上');
  if (out.match.rallies[2]?.winner !== null || out.match.rallies[2]?.note !== X.AUTO_NOTE) bad.push('新增的回合不該有得分方、要有備註');
  const players = ['Us0', 'Us1', 'Opp0', 'Opp1'].map((code, k) => ({ code, team: code.startsWith('Us') ? 'Us' : 'Opp', samples: trackOf(() => 4, { t1: 60, x: k % 2 ? 1 : -1, team: code.startsWith('Us') ? 'Us' : 'Opp' }) }));
  const rp = X.buildReplay({ players, span: { t0: 0, t1: 60 } }, m);
  if (rp.shots.length !== 0) bad.push(`沒有人工填的落點卻畫了 ${rp.shots.length} 條弧線`);
  for (let t = 0; t <= 60; t += 3) if (X.sampleAt(rp, t).ball !== null) { bad.push('重播畫了球'); break; }
  // 紀錄存起來再讀回來：身分互換與併入的邊界都要留著；壞掉的 merged 被拒絕
  const rec = X.toRecord({ players: players.map(p => ({ ...p, calSig: 0 })), rallies: [{ tStart: 1, tEnd: 5 }], span: { t0: 0, t1: 60 }, fps: 12.5, nearTeam: 'Us', swapRisk: { Us: [3.2], Opp: [] } },
    { id: 'abcd1234', merged: { matchId: 'pb-x', times: [{ kind: 'start', t: 1 }] } });
  const back = X.fromRecord(rec);
  if (JSON.stringify(back.swapRisk) !== JSON.stringify({ Us: [3.2], Opp: [] })) bad.push(`讀回來的身分互換不對：${JSON.stringify(back.swapRisk)}`);
  if (JSON.stringify(back.merged) !== JSON.stringify({ matchId: 'pb-x', times: [{ kind: 'start', t: 1 }] })) bad.push(`讀回來的併入邊界不對：${JSON.stringify(back.merged)}`);
  if (!X.validateRecord(rec).ok) bad.push(`正常的紀錄被拒絕：${X.validateRecord(rec).errors}`);
  for (const broken of [{ matchId: 'pb-x', times: 'x' }, { matchId: 'pb-x', times: [{ kind: 'mid', t: 1 }] }, { times: [] }]) if (X.validateRecord({ ...rec, merged: broken }).ok) bad.push(`壞掉的 merged 沒有被拒絕：${JSON.stringify(broken)}`);
  if (X.validateRecord({ ...rec, swapRisk: { Us: 'x' } }).ok) bad.push('壞掉的 swapRisk 沒有被拒絕');
  const m2 = Mo.updateShot(m, 1, 0, { endZone: 5 });   // 人工直接填的落點
  const rp2 = X.buildReplay({ players, span: { t0: 0, t1: 60 } }, m2);
  if (rp2.shots.length !== 1 || rp2.shots[0].end !== null) bad.push(`人工落點：弧線 ${rp2.shots.length} 條、落點圈預設 ${rp2.shots[0]?.end}（應該 1 條、不畫圈）`);
  if (X.buildReplay({ players, span: { t0: 0, t1: 60 } }, m2, { marks: true }).shots[0]?.end !== 'in') bad.push('勾選之後沒有落點圈');
  return bad;
}

/**
 * auto-analyze.js 的檢查（手算答案）。A：auto-analyze.js 的匯出（正常版或故意改壞的版本）；cam：一個模擬相機。
 */
export function analyzeChecks(A, cam) {
  const bad = [];
  if (A.pixelSd({ rmsPx: 4 }) !== Math.hypot(A.FOOT_PX, 4)) bad.push(`腳點像素誤差沒有含校正的重投影誤差：${A.pixelSd({ rmsPx: 4 })}`);
  // 一段、近端是我方：近端（球場座標 y < 0）的人 far = false，遠端的 far = true；比賽座標的我方 y < 0
  const mk = (side, slot, x, y) => ({ side, slot, stature: null, samples: Array.from({ length: 20 }, (_, k) => ({ t: k * 0.08, x, y, conf: 1, meas: true })) });
  for (const nearTeam of ['Us', 'Opp']) {
    const tracks = { nearTeam, segments: [{ t0: 0, t1: 1.6, nearTeam, slots: [mk('N', 0, -1, -4), mk('N', 1, 1, -5), mk('F', 0, -1, 4), mk('F', 1, 1, 5)] }] };
    const pl = A.playerTracks(tracks, cam);
    const nearP = pl.filter(p => p.team === nearTeam), farP = pl.filter(p => p.team !== nearTeam);
    if (!nearP.every(p => p.samples.every(q => q.far === false))) bad.push(`近端（${nearTeam}）的人被標成遠端`);
    if (!farP.every(p => p.samples.every(q => q.far === true))) bad.push(`遠端的人沒有標成遠端（近端 ${nearTeam}）`);
    if (!pl.filter(p => p.team === 'Us').every(p => p.samples.every(q => q.y < 0))) bad.push(`比賽座標的我方不在 y < 0（近端 ${nearTeam}）`);
    // 遠端的位置不確定度比近端大
    const sig = (arr) => arr[0].samples[0].sy;
    if (!(sig(farP) > sig(nearP))) bad.push('遠端的縱向位置不確定度應該比近端大');
  }
  const risk = A.swapRiskOf({ nearTeam: 'Opp', segments: [{ nearTeam: 'Opp', swaps: [{ t: 3, side: 'N' }, { t: 9, side: 'F' }] }] });
  if (JSON.stringify(risk) !== JSON.stringify({ Us: [9], Opp: [3] })) bad.push(`身分互換的時刻分錯隊：${JSON.stringify(risk)}`);
  return bad;
}

/** 跨切鏡頭的身分接回（手寫的兩段）：第二段的 slot 順序相反，接回後要換回來。 */
export function identityCheck(A) {
  const bad = [];
  const mk = (side, slot, x, y, t0, t1) => ({ side, slot, stature: null, samples: Array.from({ length: Math.round((t1 - t0) / 0.08) }, (_, k) => ({ t: t0 + k * 0.08, x, y, conf: 1, meas: true })) });
  const tracks = { nearTeam: 'Us', segments: [
    { t0: 0, t1: 5, nearTeam: 'Us', slots: [mk('N', 0, -1.5, -5, 0, 5), mk('N', 1, 1.5, -5, 0, 5), mk('F', 0, -1, 5, 0, 5), mk('F', 1, 1, 5, 0, 5)] },
    { t0: 8, t1: 12, nearTeam: 'Us', slots: [mk('N', 0, 1.4, -5.2, 8, 12), mk('N', 1, -1.6, -4.9, 8, 12), mk('F', 0, -1.1, 5, 8, 12), mk('F', 1, 1.1, 5, 8, 12)] },
  ] };
  const links = A.linkIdentities(tracks);
  if (JSON.stringify(links[1].map.Us) !== '[1,0]') bad.push(`第二段沒有接回身分：${JSON.stringify(links[1].map.Us)}`);
  return bad;
}

/**
 * 模型誤差的校正（auto-metrics.js 的 DIST_MODEL、KITCHEN_MODEL、ZONE_MODEL 就是這個函式在第 1–16 組上的結果，四捨五入到 3 位）。
 * 對每一組模擬、每一位球員（估計的甲乙依整段的最佳對應接到真值）：
 *   距離：(估計 − 真值路徑長) ÷ 真值路徑長，真值在估計的同一批時刻取樣（同樣的空檔）；
 *   非截擊區：(估計 − 真值) ÷ max(真值, 1)，都在真值的回合裡算；
 *   速度區間：(估計 − 真值) ÷ 被追蹤的時間，真值用同一個 externalLoad 算（區間的定義就是低通後的速度）。
 * 分近端／遠端取均方根。回傳 { near:{ dist, kitchen, zones[], n }, far:{…}, rows:[{ seed, code, side, dist:{ est, err, truth }, kitchen:{ est, err, truth } }] }。
 * A、M：auto-analyze.js、auto-metrics.js 的匯出。
 */
export function modelErrors(A, M, seeds) {
  const acc = { near: { d: [], k: [], z: [] }, far: { d: [], k: [], z: [] } }, rows = [];
  for (const seed of seeds) {
    const c = simCase(seed);
    const res = A.analyzePickleball(c.input, { params: {} });
    const pe = positionErrors(res.players, c.truth);
    for (const p of res.players) {
      const tr = c.truth.players[pe.map[p.code]];
      const trS = p.samples.map(q => { if (q.x == null) return { t: q.t, x: null, y: null }; const g = truthAt(tr, q.t); return g ? { t: q.t, x: g.x, y: g.y } : { t: q.t, x: null, y: null }; });
      let path = 0;
      for (const run of splitRuns(trS)) for (let i = 1; i < run.length; i++) path += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
      const L = M.playerLoad(p.samples, { calSig: p.calSig });
      const T = externalLoad(trS, { zones: M.LOAD_ZONES });
      const k = M.kitchenEntries(p.samples, c.truth.windows), kt = M.kitchenEntries(tr, c.truth.windows).count;
      const side = L.side, a = acc[side];
      a.d.push((L.load.distance - path) / path);
      a.k.push((k.count - kt) / Math.max(kt, 1));
      a.z.push(L.load.zones.map((z, i) => (z.time - T.zones[i].time) / L.load.time));
      rows.push({ seed, code: p.code, team: p.team, side, dist: { est: L.load.distance, err: L.distErr, truth: path }, kitchen: { est: k.count, err: k.err, truth: kt } });
    }
  }
  const rms = (v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0) / Math.max(1, v.length));
  const out = { rows };
  for (const side of ['near', 'far']) { const a = acc[side]; out[side] = { n: a.d.length, dist: rms(a.d), kitchen: rms(a.k), zones: [0, 1, 2, 3].map(i => rms(a.z.map(z => z[i]))) }; }
  return out;
}
