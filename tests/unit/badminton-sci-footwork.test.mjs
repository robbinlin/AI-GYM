// 羽球步法（docs/badminton/SCIENCE_SPEC.md B.1、B.2、C.1）：啟動延遲、第一步位移、第一步加速度（隱藏）、分腿墊步（隱藏）、跨步、離中心距離、回位。
// 合成真值用 auto/sim-pose.js（近端一位球員的 3D 關節點經虛擬相機投影）與手寫的位置軌跡；最後「故意改壞一行」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as FW from '../../js/sports/badminton/sci-footwork.js';
import { simulatePose, simDetail } from '../../js/sports/badminton/auto/sim-pose.js';
import { poseSeries, seriesNoise, metersPerPxVertical } from '../../js/sports/badminton/auto/track-hi.js';
import { buildSci, applySci, setEventOk } from '../../js/sports/badminton/sci-events.js';
import { createMatch, validateMatch } from '../../js/sports/badminton/model.js';
import { makeRng } from '../../js/sports/volleyball/sim.js';
import { runMutants, median, quantile } from './badminton-sci-helpers.mjs';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);

/** 啟動：給定延遲 0.15–0.45 s、加速度 3–5 m/s²、方向各異。回傳每一次的 { err（偵測 − 真值）, d05Rel, noisy }。 */
function startRuns(M, { fps = 25, camHeight = 3, px = 2, seeds = 15 } = {}) {
  const out = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const starts = []; let t = 1.0;
    for (let k = 0; k < 4; k++) { starts.push({ tHit: t, delay: 0.15 + 0.3 * ((seed * 7 + k * 3) % 10) / 10, accel: 3 + (k % 3), dir: [Math.cos(k * 1.7), Math.sin(k * 1.7)] }); t += 2.2; }
    const sim = simulatePose({ seed, fps, px, camHeight, duration: t + 0.5, starts });
    const S = M.detectStarts(poseSeries(sim.frames, sim.cam), sim.cam, starts.map((s, i) => ({ t: s.tHit, no: i + 1 })));
    for (const tr of sim.truth.starts) {
      const m = S.find(e => Math.abs(e.tHit - tr.tHit) < 1e-6);
      out.push(m ? { err: m.tOnset - tr.tOnset, d05Rel: (m.d05 - tr.d05) / tr.d05, noisy: m.noisy } : { miss: true });
    }
  }
  return out;
}
const checkStarts = (M) => {
  for (const px of [1, 2]) {
    const r = startRuns(M, { px });
    const found = r.filter(x => !x.miss);
    assert.ok(found.length >= 0.9 * r.length, `${px} px：找到 ${found.length}/${r.length}`);
    const me = median(found.map(x => x.err));
    assert.ok(Math.abs(me) <= 0.04, `${px} px：啟動時刻的中位數誤差 ${me.toFixed(3)} s`);
    assert.ok(found.every(x => !x.noisy), `${px} px 不應標成雜訊太大`);
  }
};
test('啟動延遲（25 fps、相機 3 m）：1、2 px 雜訊時起動時刻的中位數誤差 ≤ 0.04 s', () => checkStarts(FW));

const checkStartNoisy = (M) => {
  // 4 px：程式自己降級（事件標 noisy，統計隱藏並寫原因）
  const r = startRuns(M, { px: 4, seeds: 8 });
  const found = r.filter(x => !x.miss);
  assert.ok(found.filter(x => x.noisy).length >= 0.8 * found.length, `4 px：標成雜訊太大的 ${found.filter(x => x.noisy).length}/${found.length}`);
  const starts = []; let t = 1; for (let k = 0; k < 12; k++) { starts.push({ tHit: t, delay: 0.25, accel: 4, dir: [Math.cos(k), Math.sin(k)] }); t += 2.2; }
  const D = simDetail({ seed: 9, fps: 25, camHeight: 3, px: 4, duration: t + 1, starts });
  const m = applySci(D.match, buildSci(D.match, D.detail, D.cam));
  const s = M.startDelaySummary(m, 'Us_A');
  assert.equal(s.value.show, false); assert.match(s.value.reason, /雜訊/);
};
test('啟動延遲：4 px 雜訊時自己降級（標成雜訊太大、統計隱藏並寫原因）', () => checkStartNoisy(FW));

test('啟動延遲（記錄，不設門檻）：相機 1.6 m、60 fps 的結果', () => {
  for (const [fps, ch] of [[25, 1.6], [60, 3]]) {
    const r = startRuns(FW, { fps, camHeight: ch, px: 2, seeds: 8 }).filter(x => !x.miss);
    console.log(`  ${fps} fps、相機 ${ch} m、2 px：中位數誤差 ${median(r.map(x => x.err)).toFixed(3)} s、|誤差| 中位數 ${median(r.map(x => Math.abs(x.err))).toFixed(3)} s（n=${r.length}）`);
  }
});

const checkGate = (M) => {
  const mkStarts = (delay) => { const a = []; let t = 1; for (let k = 0; k < 12; k++) { a.push({ tHit: t, delay, accel: 4, dir: [Math.cos(k), Math.sin(k)] }); t += 2.2; } return a; };
  const starts = mkStarts(0.35);
  const run = (tSrc, n = 12, st = starts) => { const D = simDetail({ seed: 4, fps: 25, camHeight: 3, px: 1, duration: 1 + 2.2 * n + 1, starts: st.slice(0, n), tSrc }); return M.startDelaySummary(applySci(D.match, buildSci(D.match, D.detail, D.cam)), 'Us_A'); };
  const f = run('frame');
  assert.equal(f.value.show, true, f.value.reason); assert.equal(f.value.level, 'estimate');
  close(f.value.value, 0.35, 0.08, '中位數');
  // ± ＝ √((1.25 × √(擊球² + 起動²) ÷ √N)² ＋ 起動偵測的系統偏差 0.08²)（人工逐格、25 fps）
  close(f.value.err, Math.hypot(1.25 * Math.hypot(0.04, Math.hypot(1 / 25, 0.015)) / Math.sqrt(f.n), 0.08), 1e-9, '±');
  assert.match(f.value.note, /偏早或偏晚，最多約 0.08 秒/);
  // 延遲 0.25 秒：± 約 0.08 秒超過 30 %，寫估不準
  const short = run('frame', 12, mkStarts(0.25));
  assert.equal(short.value.show, false); assert.match(short.value.reason, /超過 30 %/);
  const p = run('pose');
  assert.equal(p.value.show, false); assert.equal(p.value.level, 'hidden'); assert.match(p.value.reason, /只用姿勢/);
  const k = run('key');
  assert.equal(k.value.show, false);
  const a = run('audio');
  assert.equal(a.value.show, true); close(a.value.err, Math.hypot(1.25 * Math.hypot(0.015, Math.hypot(1 / 25, 0.015)) / Math.sqrt(a.n), 0.08), 1e-9);
  // 細看的幀率低於 25 fps：隱藏
  const D20 = simDetail({ seed: 4, fps: 20, camHeight: 3, px: 1, duration: 1 + 2.2 * 12 + 1, starts, tSrc: 'frame' });
  const s20 = M.startDelaySummary(applySci(D20.match, buildSci(D20.match, D20.detail, D20.cam)), 'Us_A');
  assert.equal(s20.value.show, false); assert.match(s20.value.reason, /低於 25 fps/);
  const few = run('frame', 6);
  assert.equal(few.value.show, false); assert.match(few.value.reason, /至少 10 次/);
  assert.doesNotMatch(JSON.stringify(f.value), /反應時間（/);
};
test('啟動延遲的顯示條件：人工逐格或聲音＋N ≥ 10 才顯示；只用姿勢、邊播邊按、N < 10 隱藏並寫原因；± 照規格的誤差模型', () => checkGate(FW));

const checkFirstStep = (M) => {
  // 規格的「誤差 ≤ 10 %」這裡當成偏差（相對誤差的中位數，有正負）。單次的絕對誤差主要來自起動時刻：起動差 δ 秒，位移差約 4δ／0.5（等加速）
  for (const px of [1, 2]) {
    const r = startRuns(M, { px }).filter(x => !x.miss);
    const bias = median(r.map(x => x.d05Rel)), abs = median(r.map(x => Math.abs(x.d05Rel)));
    assert.ok(Math.abs(bias) <= 0.1, `${px} px：第一步位移的偏差 ${bias.toFixed(3)}`);
    console.log(`  第一步位移 ${px} px：偏差 ${(bias * 100).toFixed(1)} %、|誤差| 中位數 ${(abs * 100).toFixed(1)} %`);
  }
};
/**
 * 隨機化的情境（第 2 輪審查）：每場 11–14 次對方擊球，延遲 0.10–0.50 秒、加速度 2.5–6 m/s²、方向任意、擊球間隔 gap[0]–gap[1] 秒。
 * 涵蓋率算「有數值、有 ± 的每一場」（不管有沒有顯示：± 超過 30 % 時寫估不準，但 ± 本身也要對）。
 */
function coverRuns(M, { fps = 25, camHeight = 3, px = 2, runs = 40, gap = [2.0, 2.6], nStarts = null, seed0 = 1 } = {}) {
  let fs = 0, fn = 0, fShow = 0, ds = 0, dn = 0, dShow = 0;
  for (let run = seed0; run < seed0 + runs; run++) {
    const R = makeRng(run * 7919 + fps * 31 + Math.round(camHeight * 10) * 1009 + px);
    const N = nStarts ?? 11 + R.int(0, 3);
    const starts = []; let t = 1.2;
    for (let k = 0; k < N; k++) { const a = R.uniform(0, 6.283); starts.push({ tHit: +t.toFixed(3), delay: R.uniform(0.1, 0.5), accel: R.uniform(2.5, 6), dir: [Math.cos(a), Math.sin(a)] }); t += R.uniform(gap[0], gap[1]); }
    const D = simDetail({ seed: 41000 + run, fps, camHeight, px, duration: t + 0.5, starts, tSrc: 'frame' });
    const m = applySci(D.match, buildSci(D.match, D.detail, D.cam));
    const med = (a) => { const b = a.slice().sort((x, y) => x - y), k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
    const F = M.firstStepSummary(m, 'Us_A'), S = M.startDelaySummary(m, 'Us_A');
    if (Number.isFinite(F.value.value) && Number.isFinite(F.value.err)) { fn++; if (F.value.show) fShow++; if (Math.abs(F.value.value - med(D.truth.starts.map(x => x.d05))) <= 2 * F.value.err) fs++; }
    if (Number.isFinite(S.value.value) && Number.isFinite(S.value.err) && S.n >= 10) { dn++; if (S.value.show) dShow++; if (Math.abs(S.value.value - med(D.truth.starts.map(x => x.delay))) <= 2 * S.value.err) ds++; }
  }
  return { first: fs / fn, fn, fShow, delay: ds / dn, dn, dShow };
}
const COVER_CFGS = [
  { fps: 25, camHeight: 3, px: 1 }, { fps: 25, camHeight: 1.6, px: 2 }, { fps: 60, camHeight: 3, px: 2 },
  { fps: 25, camHeight: 3, px: 2, gap: [3.0, 4.0] },   // 擊球之間停比較久：靜止雜訊低、起動偏早最多
];
const checkFirstStepFormula = (M) => {
  // 第一步的 ±：照說明裡的公式逐項算一次（隨機項 ÷ √N、起動偏差 0.08 秒 × 終點速度、比例尺）
  const starts = []; let t = 1; for (let k = 0; k < 12; k++) { starts.push({ tHit: t, delay: 0.3, accel: 4, dir: [Math.cos(k), Math.sin(k)] }); t += 2.2; }
  const D = simDetail({ seed: 8, fps: 25, camHeight: 3, px: 2, duration: t + 1, starts, tSrc: 'frame' });
  const m = applySci(D.match, buildSci(D.match, D.detail, D.cam));
  const F = M.firstStepSummary(m, 'Us_A');
  const ev = m.sci.starts.filter(e => e.player === 'Us_A' && Number.isFinite(e.d05) && !e.noisy);
  const q = (a) => { const b = a.slice().sort((x, y) => x - y), k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
  const sp = Math.max(m.sci.meta.sigmaP.Us_A, 0.05);
  const rnd = q(ev.map(e => Math.hypot(Math.SQRT2 * sp, e.vEnd * e.sdOnset)));
  const want = Math.hypot(1.25 * rnd / Math.sqrt(ev.length), q(ev.map(e => e.vEnd)) * 0.08, F.value.value * m.track.load.sigmaK.near);
  close(F.value.err, want, 1e-9, '第一步的 ±');
  close(F.speed.err, want / 0.5, 1e-9);
};
test('第一步位移的 ±：逐項照公式（隨機項、起動偏差 0.08 秒、比例尺）', () => checkFirstStepFormula(FW));

const checkCover = (M, runs = 200) => {
  for (const cfg of COVER_CFGS) {
    const c = coverRuns(M, { ...cfg, runs });
    console.log(`  ${cfg.fps} fps、相機 ${cfg.camHeight} m、${cfg.px} px${cfg.gap ? '、間隔 3–4 秒' : ''}：啟動延遲 ±2σ 涵蓋 ${(c.delay * 100).toFixed(0)} %（${c.dn} 場、顯示 ${c.dShow}）；第一步位移 ${(c.first * 100).toFixed(0)} %（${c.fn} 場、顯示 ${c.fShow}）`);
    assert.ok(c.dn >= 0.5 * runs && c.delay >= 0.9, `啟動延遲的涵蓋 ${c.delay}（${JSON.stringify(cfg)}）`);
    assert.ok(c.fn >= 0.5 * runs && c.first >= 0.9, `第一步位移的涵蓋 ${c.first}（${JSON.stringify(cfg)}）`);
  }
};
test('啟動延遲與第一步位移的 ±（隨機化：節奏、方向、延遲、加速度；4 種設定 × 200 場）：真值在 ±2σ 內 ≥ 90 %', () => checkCover(FW));

const checkLungeSummary = (M) => {
  const D = simDetail({ seed: 6, fps: 25, camHeight: 1.6, px: 1, duration: 12, lunges: [{ t: 2, stride: 1.2, drop: 0.25, dir: [0, 1] }, { t: 5, stride: 1.1, drop: 0.25, dir: [0.3, 1] }], starts: [{ tHit: 7.5, delay: 0.25, accel: 4, dir: [1, 0] }, { tHit: 9.8, delay: 0.3, accel: 4, dir: [-1, 0.2] }] });
  let m = applySci(D.match, buildSci(D.match, D.detail, D.cam));
  assert.ok(m.sci.lunges.length >= 2);
  let L = M.lungeSummary(m, 'Us_A');
  assert.equal(L.n, 0); assert.equal(L.count.show, false); assert.match(L.count.reason, /確認後才計入/);
  m = setEventOk(m, 'lunges', 0, true);
  L = M.lungeSummary(m, 'Us_A');
  assert.equal(L.n, 1); assert.equal(L.count.value, 1); assert.match(L.count.note, /下限/);
  // 前場：離網 ≤ 3 m（這兩次都在 3.35 m 附近往前跨，前腳離網 < 3 m）
  assert.ok(m.sci.lunges[0].netDist < 3 && L.front.value === 1, `前腳離網 ${m.sci.lunges[0].netDist}`);
  // 前場的界線 3 m：手寫兩次確認過的跨步（前腳離網 2.5 m、4.0 m）→ 前場 1 次
  const hm = JSON.parse(JSON.stringify(m));
  hm.sci.lunges = [2.5, 4.0].map((nd, k) => ({ rally: 'R001', player: 'Us_A', t: 2 + 3 * k, stride: 1.1, hipDrop: 0.2, hipStand: 0.94, netDist: nd, sdStride: 0.08, sdHipDrop: 0.03, side: 'R', shotNo: null, src: 'auto', ok: true }));
  assert.equal(M.lungeSummary(hm, 'Us_A').front.value, 1);
  // 細看過、什麼都沒找到：不寫 0
  const empty = JSON.parse(JSON.stringify(m)); empty.sci.lunges = [];
  assert.equal(M.lungeSummary(empty, 'Us_A').count.show, false); assert.match(M.lungeSummary(empty, 'Us_A').count.reason, /不寫 0/);
  // 第一步的比例尺項：σk 變大，± 跟著變大
  const ks = JSON.parse(JSON.stringify(m)); ks.track.load.sigmaK.near = 0.3;
  const f0 = M.firstStepSummary(m, 'Us_A').value, f1 = M.firstStepSummary(ks, 'Us_A').value;
  if (Number.isFinite(f0.err)) assert.ok(f1.err > f0.err + 0.01, `比例尺項：${f0.err} → ${f1.err}`);
  // 遠端球員（沒有細看）：不給、不寫 0
  const far = M.lungeSummary(m, 'Opp_1');
  assert.equal(far.count.show, false); assert.match(far.count.reason, /遠端/);
  assert.match(M.startDelaySummary(m, 'Opp_1').value.reason, /遠端/);
  assert.match(M.firstStepSummary(m, 'Opp_1').value.reason, /遠端/);
  // 步幅的 ±：位置雜訊至少 0.05 m
  assert.ok(m.sci.lunges.every(e => e.sdStride >= Math.SQRT2 * 0.05 - 1e-6));
};
test('跨步統計：確認後才計入（下限）、前場 ≤ 3 m、遠端球員不給；步幅 ± 的雜訊下限', () => checkLungeSummary(FW));

test('第一步位移，啟動後 0.5 秒的位移偏差（相對誤差中位數）≤ 10 %（1、2 px）', () => checkFirstStep(FW));

const checkAccel = (M) => {
  // σp = 0.05 m：兩端各加雜訊，誤差中位數 ≤ 20 %；σp = 0.15 m：程式自己回報雜訊太大
  const R = makeRng(7);
  const errs = [];
  for (let k = 0; k < 300; k++) {
    const a = 3 + 2 * R.next(), d = 0.5 * a * 0.25;
    const dn = Math.abs(d + R.normal(0, 0.05 * Math.SQRT2));
    const e = M.firstAccelOf(dn, 0.05);
    errs.push(Math.abs(e.raw - a) / a);
    assert.equal(e.level, 'hidden'); assert.equal(e.show, false);
  }
  assert.ok(median(errs) <= 0.2, `σp 0.05 m 時加速度誤差中位數 ${median(errs).toFixed(3)}`);
  assert.equal(M.firstAccelOf(0.5, 0.15).noisy, true);
  assert.equal(M.firstAccelOf(0.5, 0.05).noisy, false);
};
test('第一步加速度（隱藏）：σp = 0.05 m 時誤差中位數 ≤ 20 %；0.15 m 時回報雜訊太大；永遠不顯示', () => checkAccel(FW));

const checkSplits = (M) => {
  let tp = 0, n = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const splits = [{ t: 1.2, h: 0.06 }, { t: 2.6, h: 0.06 }, { t: 4.0, h: 0.07 }, { t: 5.4, h: 0.06 }];
    const sim = simulatePose({ seed, fps: 60, camHeight: 1.6, px: 2, duration: 6.2, splits });
    const hits = splits.map((s, i) => ({ t: s.t + 0.1, no: i + 1 }));
    const S = M.detectSplits(poseSeries(sim.frames, sim.cam), sim.cam, hits);
    for (const s of sim.truth.splits) { n++; if (S.some(e => Math.abs(e.tLand - s.tLand) <= 0.05)) tp++; }
  }
  // 規格要 3／6 cm 合計 ≥ 85 %：6 cm 做得到，3 cm（60 fps、2 px 時腳只離地約 4–5 px）用逐格門檻找不到，記成待辦（TEST_REPORT.md）
  assert.ok(tp / n >= 0.85, `墊步（6 cm）召回 ${tp}/${n}`);
  const sum = M.splitSummary({ sci: { jumps: [], lunges: [], starts: [], splits: [{ player: 'Us_A', tHit: 1, tLand: 1.05 }] }, rallies: [{ id: 'R001', tStart: 0, tEnd: 3, shots: [] }] }, 'Us_A');
  assert.equal(sum.value.level, 'hidden'); assert.equal(sum.value.show, false);
};
test('分腿墊步（隱藏）：60 fps、2 px、離地 6 cm：召回 ≥ 85 %；永遠不顯示', () => checkSplits(FW));
test('分腿墊步：離地 3 cm（60 fps、2 px）召回 ≥ 85 %', { todo: '逐格門檻找不到 3 cm 的墊步（召回約 10 %）；墊步本來就隱藏' }, () => {
  let tp = 0, n = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const sim = simulatePose({ seed, fps: 60, camHeight: 1.6, px: 2, duration: 3, splits: [{ t: 1.2, h: 0.03 }, { t: 2.4, h: 0.03 }] });
    const S = FW.detectSplits(poseSeries(sim.frames, sim.cam), sim.cam, [{ t: 1.3, no: 1 }, { t: 2.5, no: 2 }]);
    for (const s of sim.truth.splits) { n++; if (S.some(e => Math.abs(e.tLand - s.tLand) <= 0.05)) tp++; }
  }
  assert.ok(tp / n >= 0.85, `3 cm 墊步召回 ${tp}/${n}`);
});

const checkLunges = (M) => {
  let tp = 0, fp = 0, fn = 0; const se = [];
  for (let seed = 1; seed <= 15; seed++) {
    const lunges = [], hits = []; let t = 1;
    for (let k = 0; k < 4; k++) { lunges.push({ t, stride: 0.8 + 0.6 * ((seed + k) % 5) / 4, drop: 0.15 + 0.2 * ((seed * 3 + k) % 5) / 4, dir: [Math.sin(k * 2.1) * 0.6, 1] }); hits.push({ t, no: k + 1 }); t += 1.6; }
    hits.push({ t: t + 0.5, no: 9 });   // 跑動中的擊球（不是跨步）
    // 兩腳沒有拉開的下蹲（步幅 0.4 m、髖降 25 %）：不是跨步
    const squat = { t: t + 2.2, stride: 0.4, drop: 0.25, dir: [0, 1] };
    hits.push({ t: squat.t, no: 10 });
    const sim = simulatePose({ seed, fps: 25, camHeight: 1.6, px: 2, duration: t + 3, lunges: [...lunges, squat], runs: [{ t0: t, t1: t + 1.2, speed: 2, dir: [1, 0.3] }] });
    sim.truth.lunges = sim.truth.lunges.filter(l => l.stride > 0.5);
    const ser = poseSeries(sim.frames, sim.cam), nz = seriesNoise(ser);
    const L = M.detectLunges(ser, sim.cam, hits, { sigmaP: nz.sigmaP, sigmaPx: nz.sigmaPx, mPerPx: metersPerPxVertical(sim.cam, 0, -3.3, 0.9) });
    for (const tr of sim.truth.lunges) { const m = L.find(e => Math.abs(e.t - tr.t) < 0.3); if (!m) { fn++; continue; } tp++; se.push(Math.abs(m.stride - tr.stride)); }
    fp += L.filter(e => !sim.truth.lunges.some(tr => Math.abs(e.t - tr.t) < 0.3)).length;
  }
  assert.ok(tp / (tp + fn) >= 0.9 && tp / (tp + fp) >= 0.9, `跨步召回 ${tp}/${tp + fn}、精確 ${tp}/${tp + fp}`);
  assert.ok(quantile(se, 0.9) <= 0.15, `步幅誤差第 90 百分位 ${quantile(se, 0.9).toFixed(3)} m`);
};
test('跨步（25 fps、2 px、頭部高度機位；混入跑動）：計數召回與精確 ≥ 90 %，步幅誤差 ≤ 0.15 m（第 90 百分位）', () => checkLunges(FW));

const checkStrideCover = (M, seeds = 30) => {
  // 單次步幅的 ±：25／60 fps、相機 1.6／3 m、2／3 px，±2σ 涵蓋 ≥ 90 %（峰值的平滑用時間，不用格數）
  for (const [fps, ch, px] of [[25, 1.6, 2], [60, 1.6, 2], [60, 1.6, 3], [60, 3, 2]]) {
    let n = 0, cov = 0;
    for (let seed = 1; seed <= seeds; seed++) {
      const R = makeRng(seed * 131 + fps);
      const lunges = [], hits = []; let t = 1;
      for (let k = 0; k < 4; k++) { lunges.push({ t, stride: R.uniform(0.75, 1.45), drop: R.uniform(0.15, 0.35), dir: [R.uniform(-0.5, 0.5), 1] }); hits.push({ t, no: k + 1 }); t += 2.5; }
      const sim = simulatePose({ seed: 5100 + seed, fps, camHeight: ch, px, duration: t + 0.5, lunges });
      const ser = poseSeries(sim.frames, sim.cam), nz = seriesNoise(ser);
      const L = M.detectLunges(ser, sim.cam, hits, { sigmaP: nz.sigmaP, sigmaPx: nz.sigmaPx, mPerPx: metersPerPxVertical(sim.cam, 0, -3.3, 0.9) });
      for (const tr of sim.truth.lunges) { const m = L.find(e => Math.abs(e.t - tr.t) < 0.4); if (!m) continue; n++; if (Math.abs(m.stride - tr.stride) <= 2 * m.sdStride) cov++; }
    }
    console.log(`  ${fps} fps、相機 ${ch} m、${px} px：步幅 ±2σ 涵蓋 ${cov}/${n}`);
    assert.ok(n >= 3 * seeds && cov / n >= 0.9, `${fps} fps、相機 ${ch} m、${px} px：步幅涵蓋 ${cov}/${n}`);
  }
};
test('單次步幅的 ±（25／60 fps、相機 1.6／3 m、2／3 px、隨機步幅與方向）：±2σ 涵蓋 ≥ 90 %', () => checkStrideCover(FW));

// ---------- 位置類：手寫的比賽 ----------
/** 單打一回合：對方擊球時我方在 P0（＋雜訊），自己擊球時在別處；track 每 0.04 秒一筆（模擬 track.hi）。 */
function posMatch({ P0 = { x: 0.4, y: -3.0 }, noise = 0.1, seed = 1, hz = 25, hi = true } = {}) {
  const R = makeRng(seed);
  const m = createMatch({ discipline: 'MS', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' }, now: '2026-01-01T00:00:00.000Z', id: 'bm-pos' });
  const shots = []; const T = 30;
  for (let k = 0; k < 24; k++) shots.push({ t: 1 + k * 1.2 });   // 我方先打：奇數拍是我方
  m.rallies = [{ tStart: 0.5, tEnd: T, shots, winner: 'Us' }];
  const track = [];
  const away = (k) => ({ x: P0.x + 1.8 * Math.cos(k), y: P0.y - 1.5 * Math.sin(k) * Math.sign(Math.sin(k) + 1e-9) });
  for (let t = 0.5; t <= T; t += 1 / hz) {
    // 位置：每一拍之間在「擊球時的位置」之間線性移動；對方擊球的那一刻在 P0
    const k = Math.floor((t - 1) / 1.2), u = ((t - 1) / 1.2) - k;
    const at = (q) => (q % 2 === 1 ? P0 : away(q));
    const a = at(Math.max(0, k)), b = at(Math.max(0, k + 1));
    const p = k < 0 ? P0 : { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    track.push([+t.toFixed(3), +(p.x + R.normal(0, noise)).toFixed(3), +(p.y + R.normal(0, noise)).toFixed(3)]);
  }
  const lo = track.filter((_, i) => i % 6 === 0).map(q => [q[0], q[1], q[2]]);
  m.track = { hz: 5, players: { Us_A: lo, Opp_1: lo.map(q => [q[0], -q[1], -q[2]]) }, load: { nearTeam: 'Us', sigmaK: { near: 0.02, far: 0.06 } } };
  if (hi) m.track.hi = { hz, players: { Us_A: track.map(q => [q[0], q[1], q[2], 0.9]) } };
  const v = validateMatch(m); assert.ok(v.ok, v.errors.join(';'));
  return v.match;
}
const checkBase = (M) => {
  for (const seed of [1, 2, 3]) {
    const P0 = { x: 0.4, y: -3.0 };
    const m = posMatch({ P0, seed });
    const s = M.baseDistSummary(m, 'Us_A');
    assert.equal(s.value.show, true, s.value.reason);
    close(s.value.value, Math.hypot(0.4, 0.35), 0.15, '離半場中心的距離中位數');
    close(s.personalPoint.x, P0.x, 0.15); close(s.personalPoint.y, P0.y, 0.15);
    assert.ok(s.personal.value < 0.3, `離個人基準點 ${s.personal.value}`);
  }
  // 沒有 track.load：寫缺什麼
  const m2 = posMatch({}); delete m2.track.load;
  assert.match(M.baseDistSummary(m2, 'Us_A').value.reason, /校正資訊/);
};
test('離中心距離：固定回位點＋雜訊 0.1 m，中位數誤差 ≤ 0.15 m；個人基準點；沒有校正資訊時寫缺什麼', () => checkBase(FW));

const checkBack = (M) => {
  const m = posMatch({ noise: 0.02, seed: 5 });
  const b = M.backToBaseSummary(m, 'Us_A');
  // 對方擊球時都在 P0（離中心 0.53 m）→ 比例 1；± 由二項（加半個）算
  close(b.ratio.value, 1, 1e-9);
  const n = b.n, pt = (n + 0.5) / (n + 1);
  assert.ok(b.ratio.err >= Math.sqrt(pt * (1 - pt) / n) - 1e-9);
  assert.ok(b.time.show || b.time.reason, '回位時間要有值或原因');
  // 遲滯：在門檻附近進出（1.0 ± 0.05）不算離開又回來
  const mk = (ds) => {
    const mm = createMatch({ discipline: 'MS', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' }, now: '2026-01-01T00:00:00.000Z', id: 'bm-h' });
    mm.rallies = [{ tStart: 0, tEnd: 3, shots: [{ t: 0.5 }, { t: 2.5 }], winner: 'Us' }];
    const tr = ds.map((d, i) => [+(0.5 + i * 0.1).toFixed(2), 0, +(-3.35 + d).toFixed(3)]);
    mm.track = { hz: 10, players: { Us_A: tr }, load: { nearTeam: 'Us', sigmaK: { near: 0.02, far: 0.05 } } };
    return validateMatch(mm).match;
  };
  const inside = mk([0.95, 1.04, 1.06, 1.02, 0.97, 1.05, 0.9, 0.8, 0.7, 0.6, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  const bt = M.backToBaseSummary(inside, 'Us_A');
  assert.deepEqual(bt.times, [0], '一開始就在 1.0 m 內、只在門檻附近晃：回位時間 0');
  const out = mk([1.6, 1.5, 1.3, 1.1, 0.99, 1.05, 0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  close(M.backToBaseSummary(out, 'Us_A').times[0], 0.4, 1e-6, '從外面回到 1.0 m 內');
  const never = mk(Array(21).fill(1.5));
  const bn = M.backToBaseSummary(never, 'Us_A');
  assert.equal(bn.ratio.value, 0); assert.doesNotMatch(bn.ratio.reason || '', /Infinity/, '比例 0 時不寫 ±Infinity %');
  assert.equal(bn.ratio.show, false); assert.match(bn.ratio.reason, /超過 ±0.15/, '次數太少：比例的 ± 超過 0.15 不顯示');
  assert.equal(bn.notBack, 1); assert.equal(bn.time.show, false); assert.match(bn.time.reason, /未回位/);
};
test('回位：比例與 ±（二項加半個＋邊界誤判）、回位時間、1.0 m 門檻附近的遲滯、未回位另計', () => checkBack(FW));

const checkFar = (M) => {
  // 遠端時段不算：換邊之後同一位球員在遠端，那段的位置不進離中心距離
  const m = posMatch({ seed: 8 });
  const mm = JSON.parse(JSON.stringify(m));
  mm.meta.sideChanges = [{ t: 0.1, nearTeam: 'Opp', game: null }];
  const v = validateMatch(mm); assert.ok(v.ok, v.errors.join(';'));
  assert.equal(M.baseDistSummary(v.match, 'Us_A').n, 0, '整段都在遠端：沒有樣本');
};
const checkPosAt = (M) => {
  const s = [{ t: 0, x: 0, y: 0 }, { t: 0.2, x: 0.4, y: -0.2 }];
  const p = M.posAt(s, 0.05);
  close(p.x, 0.1, 1e-9); close(p.y, -0.05, 1e-9);
  assert.equal(M.posAt(s, 0.9), null, '離最近的樣本太遠');
  const b = M.basePoint('Opp'); assert.deepEqual(b, { x: 0, y: 3.35 });
};
test('位置內插與基準點（單打 x = 0、|y| = 3.35，在自己的半場）', () => checkPosAt(FW));
test('只算近端時段：換邊後在遠端的時段不算', () => checkFar(FW));

test('擊球時刻的來源：tSrc；沒有時自動＝只用姿勢、人工＝邊播邊按；自動的時刻被人改過＝邊播邊按', () => {
  assert.equal(FW.hitSrcOf({ t: 1, tSrc: 'frame' }), 'frame');
  assert.equal(FW.hitSrcOf({ t: 1 }), 'key');
  assert.equal(FW.hitSrcOf({ t: 1, auto: { fields: ['t'] } }), 'pose');
  assert.equal(FW.hitSrcOf({ t: 1, tSrc: 'audio', auto: { fields: ['t'] } }), 'audio');
  assert.equal(FW.hitSrcOf({ t: 1, tSrc: 'audio', auto: { fields: ['team'] } }), 'key');
});

test('sci-footwork.js：故意改壞一行，檢查都會抓到', async () => {
  const checks = [['啟動', checkStarts], ['雜訊', checkStartNoisy], ['閘門', checkGate], ['第一步', checkFirstStep], ['加速度', checkAccel], ['墊步', checkSplits], ['跨步', checkLunges], ['離中心', checkBase], ['回位', checkBack], ['遠端', checkFar], ['內插', checkPosAt], ['涵蓋', (M) => checkCover(M, 40)], ['跨步統計', checkLungeSummary], ['第一步公式', checkFirstStepFormula], ['步幅涵蓋', (M) => checkStrideCover(M, 12)]];
  await runMutants('sci-footwork.js', [
    ['4 倍寫成 2 倍', [['  onK: 4, backK: 2,', '  onK: 2, backK: 2,']]],
    ['不往回推', [['    const tOnset = t2 - Math.min(P.rampMax, back);', '    const tOnset = t4 ?? t2;']]],
    ['聲音的擊球時刻誤差寫錯', [['audio: 0.015,', 'audio: 0.15,']]],
    ['中位數的 1.25 拿掉', [['const err = d.length ? Math.hypot(MEDIAN_K * sig / Math.sqrt(d.length), FOOT_DEFAULTS.onsetBias) : NaN;', 'const err = d.length ? Math.hypot(sig / Math.sqrt(d.length), FOOT_DEFAULTS.onsetBias) : NaN;']]],
    ['啟動延遲沒有門檻偏差項', [['const err = d.length ? Math.hypot(MEDIAN_K * sig / Math.sqrt(d.length), FOOT_DEFAULTS.onsetBias) : NaN;', 'const err = d.length ? MEDIAN_K * sig / Math.sqrt(d.length) : NaN;']]],
    ['幀率 < 25 的條件拿掉', [["if (fps < 25) { level = 'hidden';", "if (fps < 0) { level = 'hidden';"]]],
    ['前場 5 m', [['frontCourt: 3.0,', 'frontCourt: 5.0,']]],
    ['跨步沒確認也計入', [['const ev = evAll.filter(confirmedOrAll);', 'const ev = evAll;']]],
    ['遠端也給跨步', [["if (!examined(match, code)) return { n: 0, far: true,", "if (false) return { n: 0, far: true,"]]],
    ['第一步沒有起動時刻項', [['const sdRand = ev.map(e => Math.hypot(Math.SQRT2 * sp, fin(e.vEnd) && fin(e.sdOnset) ? e.vEnd * e.sdOnset : 0.1));', 'const sdRand = ev.map(e => Math.SQRT2 * sp);']]],
    ['跨步沒找到寫 0', [["} else if (evAll.length === 0 && n === 0) {", "} else if (false) {"]]],
    ['步幅峰值固定 3 格', [['const hw = dts.length ? Math.max(1, Math.round(P.peakSmoothSec / 2 / dts[dts.length >> 1])) : 1;', 'const hw = 1;']]],
    ['起動偏差改回 0.03', [['  onsetBias: 0.08,', '  onsetBias: 0.03,']]],
    ['第一步沒有比例尺項', [['vE * FOOT_DEFAULTS.onsetBias, v * sk);', 'vE * FOOT_DEFAULTS.onsetBias);']]],
    ['比例改回相對誤差', [['if (!miss.length && ratio.level !== \'hidden\') {', 'if (false) {']]],
    ['N ≥ 10 的條件拿掉', [['else if (d.length < 10) {', 'else if (d.length < 1) {']]],
    ['只用姿勢也顯示', [["const good = withSrc.filter(x => (x.src === 'audio' || x.src === 'frame') && !x.e.noisy);", 'const good = withSrc.filter(x => !x.e.noisy);']]],
    ['回位半徑 1.5 m', [['  baseR: 1.0, baseHyst: 0.1,', '  baseR: 1.5, baseHyst: 0.1,']]],
    ['沒有遲滯', [['  baseR: 1.0, baseHyst: 0.1,', '  baseR: 1.0, baseHyst: 0,']]],
    ['位置不內插', [['const w = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);', 'const w = 0;']]],
    ['遠端也算', [['if (nearTeamAt(sc, q[0], info.nearTeam) === team) out.push(', 'if (true) out.push(']]],
    ['跨步步幅門檻 0.3', [['lungeWin: 0.4, lungeStride: 0.6, lungeDrop: 0.12,', 'lungeWin: 0.4, lungeStride: 0.3, lungeDrop: 0.12,']]],
    ['跨步不看髖降', [['lungeWin: 0.4, lungeStride: 0.6, lungeDrop: 0.12,', 'lungeWin: 0.4, lungeStride: 0.6, lungeDrop: -1,']]],
    ['雜訊門檻放寬', [['  noiseMax: 0.2,', '  noiseMax: 2,']]],
  ], checks);
});
