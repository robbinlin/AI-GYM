// 羽球跳躍與起跳功率（docs/badminton/SCIENCE_SPEC.md B.3、B.1 jumpPower、C.1）：
//   滯空法的 ± 對照規格的表、30 % 規則、Sayers 的換算與 ±、合成細看（auto/sim-pose.js）上的偵測、滯空誤差、髖部上升的涵蓋率、落地屈膝、
//   兩法一致／不一致、事件統計（確認＝量測、否決不算），最後「故意改壞一行」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as JUMP from '../../js/sports/badminton/sci-jump.js';
import { simulatePose, simDetail } from '../../js/sports/badminton/auto/sim-pose.js';
import { poseSeries, seriesNoise } from '../../js/sports/badminton/auto/track-hi.js';
import { buildSci, applySci, setEventOk, nudgeEvent } from '../../js/sports/badminton/sci-events.js';
import { G } from '../../js/core/jump.js';
import { runMutants, median, quantile } from './badminton-sci-helpers.mjs';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);
const tfOf = (h) => Math.sqrt(8 * h / G);

// ---------- 公式 ----------
const checkTable = (M) => {
  // 規格 B.3 的表（1 個標準差，cm）
  const T = { 25: [5.6, 6.9, 7.9, 8.9], 30: [4.7, 5.7, 6.6, 7.4], 60: [1.2, 1.4, 1.7, 1.8], 120: [0.6, 0.7, 0.8, 0.9] };
  for (const [fps, row] of Object.entries(T)) [0.2, 0.3, 0.4, 0.5].forEach((h, i) => {
    const e = M.flightHeightEst(tfOf(h), +fps);
    close(e.value, h, 1e-6, `${fps} fps ${h} m 的高度`);
    close(e.err * 100, row[i], 0.06, `${fps} fps ${h * 100} cm 的 ±`);
  });
};
test('滯空法：h = g·tf²／8，± 和規格 B.3 的表相同（25／30／60／120 fps）', () => checkTable(JUMP));

const check30 = (M) => {
  // 相對誤差 = σ_tf·√(g/2h)：25 fps 約 17 cm 以下超過 30 %、30 fps 約 12 cm
  assert.equal(M.flightHeightEst(tfOf(0.16), 25).show, false);
  assert.match(M.flightHeightEst(tfOf(0.16), 25).reason, /估不準/);
  assert.equal(M.flightHeightEst(tfOf(0.18), 25).show, true);
  assert.equal(M.flightHeightEst(tfOf(0.11), 30).show, false);
  assert.equal(M.flightHeightEst(tfOf(0.13), 30).show, true);
  // 一端的誤差：≤ 30 fps 一格、≥ 50 fps 半格
  close(M.flightSdEnd(25), 0.04, 1e-12); close(M.flightSdEnd(60), 0.5 / 60, 1e-12); close(M.flightSdEnd(40), 0.75 / 40, 1e-12);
};
test('滯空法：30 % 規則（25 fps 低於約 17 cm、30 fps 低於約 12 cm 不顯示高度）', () => check30(JUMP));

const checkPower = (M) => {
  const h = M.flightHeightEst(tfOf(0.3), 25);
  const p = M.jumpPowerEst(h, 70);
  close(p.value, 60.7 * 30 + 45.3 * 70 - 2055, 0.5, '70 kg、30 cm 的功率');
  close(p.value, 2937, 1);
  close(p.err, Math.hypot(355, 60.7 * h.err * 100), 0.5, '功率的 ±');
  close(p.err, 549, 2);
  assert.equal(p.show, true); assert.equal(p.level, 'estimate');
  assert.match(p.note, /外推/); assert.match(p.note, /不是量到的力/);
  // 50 kg、20 cm（± 5.6 cm）→ ±34 %，不顯示
  const p2 = M.jumpPowerEst(M.flightHeightEst(tfOf(0.2), 25), 50);
  assert.equal(p2.show, false); assert.match(p2.reason, /3[345] %/);
  // 沒填體重：「填體重後顯示」，不是 0
  const p3 = M.jumpPowerEst(h, null);
  assert.equal(p3.show, false); assert.equal(p3.value, null); assert.match(p3.reason, /填體重後顯示/);
  // 高度不顯示：功率也不算
  assert.equal(M.jumpPowerEst(M.flightHeightEst(tfOf(0.12), 25), 70).show, false);
  const kg = M.perKg(p, 70); close(kg.value, p.value / 70, 1e-9); close(kg.err, p.err / 70, 1e-9);
};
test('起跳功率（Sayers）：70 kg、30 ± 6.9 cm → 2937 ± 549 W；50 kg、20 cm → ±34 % 不顯示；沒填體重寫「填體重後顯示」', () => checkPower(JUMP));

// ---------- 合成細看 ----------
/** 一組混合腳本：兩跳（一次落地屈膝）、一次跨步、一次墊步、一段跑動。 */
function mixed(seed, fps, camHeight, px, extra = {}) {
  return simulatePose({
    seed, fps, camHeight, px, duration: 8,
    jumps: [{ t: 1.5, h: 0.2 + 0.03 * (seed % 6) }, { t: 4.2, h: 0.28 + 0.02 * (seed % 5), bent: seed % 2 ? 0.1 : 0 }],
    lunges: [{ t: 2.8, stride: 1.1, drop: 0.25, dir: [0.3, 1] }], splits: [{ t: 6.0, h: 0.05 }],
    runs: [{ t0: 6.5, t1: 7.6, speed: 2.5, dir: [1, 0.2] }], ...extra,
  });
}
function evalDetect(M, { fps, camHeight, px, seeds = 20 }) {
  let tp = 0, fp = 0, fn = 0; const tfErr = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const sim = mixed(seed, fps, camHeight, px);
    const ser = poseSeries(sim.frames, sim.cam), nz = seriesNoise(ser);
    const J = M.detectJumps(ser, sim.cam, { sigmaPx: nz.sigmaPx, sigmaP: nz.sigmaP });
    const used = new Set();
    for (const tj of sim.truth.jumps) {
      const k = J.findIndex((e, q) => !used.has(q) && Math.abs(e.tTo - tj.tTo) < 0.15);
      if (k < 0) { fn++; continue; }
      used.add(k); tp++; tfErr.push(Math.abs(J[k].tf - tj.tf) * fps);
    }
    fp += J.length - used.size;
  }
  return { recall: tp / (tp + fn), precision: tp / Math.max(1, tp + fp), tfMedFrames: median(tfErr), tf90: quantile(tfErr, 0.9) };
}
const checkDetect25 = (M) => {
  const r = evalDetect(M, { fps: 25, camHeight: 1.6, px: 2 });
  assert.ok(r.recall >= 0.9 && r.precision >= 0.9, `25 fps、2 px：召回 ${r.recall}、精確 ${r.precision}`);
  assert.ok(r.tfMedFrames <= 1, `25 fps 滯空誤差中位數 ${r.tfMedFrames} 格`);
};
test('起跳偵測（25 fps、2 px、頭部高度機位；混入跨步、墊步、跑動）：召回與精確 ≥ 90 %，滯空誤差中位數 ≤ 1 格', () => checkDetect25(JUMP));
const checkMoving = (M) => {
  // 跑動中起跳（水平 2.5 m/s）：騰空的地面位置要用起跳點與落地點內插，否則高度與時刻都偏
  const err = [];
  for (let seed = 1; seed <= 10; seed++) {
    const sim = simulatePose({ seed, fps: 25, camHeight: 1.6, px: 2, duration: 4, jumps: [{ t: 1.8, h: 0.3 }], runs: [{ t0: 1.0, t1: 2.8, speed: 2.5, dir: [0.4, 1] }] });
    const J = M.detectJumps(poseSeries(sim.frames, sim.cam), sim.cam);
    assert.equal(J.length, 1, `種子 ${seed}：跑動中的一跳偵測到 ${J.length} 次`);
    err.push(Math.abs(J[0].tf - sim.truth.jumps[0].tf) * 25);
  }
  // 已知的限制（TEST_REPORT.md）：跑動中起跳時擺動腳先離地，起跳點的地面位置偏遠，離地時刻偏晚、滯空偏短約 1.5 格
  assert.ok(median(err) <= 2, `跑動中起跳的滯空誤差中位數 ${median(err)} 格`);
};
test('跑動中起跳（水平 2.5 m/s、往網前）：偵測到、滯空誤差中位數 ≤ 2 格（已知偏短約 1.5 格，見 TEST_REPORT）', () => checkMoving(JUMP));
const checkSplitNotJump = (M) => {
  // 墊步（離地 6–8 cm）不是起跳：兩腳同時離地也一樣
  let flights = 0, jumps = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const sim = simulatePose({ seed, fps: 30, camHeight: 1.6, px: 1, duration: 4, splits: [{ t: 1.5, h: 0.06 + 0.02 * (seed % 2) }, { t: 3.0, h: 0.07 }] });
    const ser = poseSeries(sim.frames, sim.cam);
    flights += M.detectFlights(ser, sim.cam, { minThr: 0.012, noiseK: 3, edgeK: 1.5 }).length;
    jumps += M.detectJumps(ser, sim.cam).length;
  }
  assert.ok(flights >= 12, `墊步的兩腳離地找到 ${flights}/16`);
  assert.equal(jumps, 0, '墊步被當成起跳');
};
test('墊步（6–8 cm）：找得到兩腳同時離地，但不算起跳', () => checkSplitNotJump(JUMP));
test('起跳偵測（60 fps、2 px、相機 3 m）：滯空誤差中位數 ≤ 0.5 格；30 fps、相機 3 m 召回與精確 ≥ 90 %', () => {
  const r60 = evalDetect(JUMP, { fps: 60, camHeight: 3, px: 2, seeds: 12 });
  assert.ok(r60.tfMedFrames <= 0.5, `60 fps 滯空誤差中位數 ${r60.tfMedFrames} 格`);
  assert.ok(r60.recall >= 0.9 && r60.precision >= 0.9, `60 fps：召回 ${r60.recall}、精確 ${r60.precision}`);
  const r30 = evalDetect(JUMP, { fps: 30, camHeight: 3, px: 2, seeds: 12 });
  assert.ok(r30.recall >= 0.9 && r30.precision >= 0.9, `30 fps：召回 ${r30.recall}、精確 ${r30.precision}`);
});

/** 髖部上升：虛擬相機 1.6／3／5 m，± 涵蓋真值 ≥ 90 %（規格 B.3）。 */
const checkHipCover = (M) => {
  for (const ch of [1.6, 3, 5]) {
    let n = 0, cov = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const sim = simulatePose({ seed: 100 + seed, fps: 30, camHeight: ch, px: 2, duration: 3, jumps: [{ t: 1.2, h: 0.2 + 0.2 * (seed % 5) / 4 }] });
      const ser = poseSeries(sim.frames, sim.cam), nz = seriesNoise(ser);
      const J = M.detectJumps(ser, sim.cam, { sigmaPx: nz.sigmaPx, sigmaP: nz.sigmaP });
      if (!J.length) continue;
      n++;
      if (Math.abs(J[0].hipRise - sim.truth.jumps[0].hipRise) <= 2 * J[0].sdHip) cov++;
    }
    assert.ok(n >= 22 && cov / n >= 0.9, `相機 ${ch} m：± 涵蓋 ${cov}/${n}`);
  }
};
const check60 = (M, seeds = 40) => {
  // 50／60 fps、3／4 px、相機 1.6／3／5 m：表的半格太樂觀，端點誤差至少「2 × 腳的高度雜訊 ÷ 起跳速度」（第 2 輪審查：1 倍時 60–88 %）
  for (const fps of [50, 60]) for (const ch of [1.6, 3, 5]) for (const px of [3, 4]) {
    let n = 0, cov = 0;
    for (let seed = 1; seed <= seeds; seed++) {
      const h = 0.18 + 0.4 * ((seed * 13) % 37) / 37;
      const sim = simulatePose({ seed: 17000 + seed * 3 + fps, fps, camHeight: ch, px, duration: 3, jumps: [{ t: 1.2, h }] });
      const J = M.detectJumps(poseSeries(sim.frames, sim.cam), sim.cam);
      const e0 = J.find(x => Math.abs(x.tTo - sim.truth.jumps[0].tTo) < 0.2);
      if (!e0) continue;
      n++;
      const e = M.jumpHeightOf(e0, fps).flight;
      if (Math.abs(e.value - h) <= 2 * e.err) cov++;
    }
    console.log(`  ${fps} fps、${px} px、相機 ${ch} m：滯空法 ±2σ 涵蓋 ${cov}/${n}`);
    assert.ok(n >= 0.8 * seeds && cov / n >= 0.9, `${fps} fps、${px} px、相機 ${ch} m：涵蓋 ${cov}/${n}`);
  }
};
test('滯空法的 ±（50／60 fps、3／4 px、相機 1.6／3／5 m）：±2σ 涵蓋 ≥ 90 %', () => check60(JUMP));

test('髖部上升（幾何法）：相機 1.6／3／5 m，±2σ 涵蓋真值 ≥ 90 %', () => checkHipCover(JUMP));

test('滯空法的 ±：200 次合成（25 fps、2 px、不屈膝），真值落在 ±2σ 內的比例（90–99 %；100 % 表示保守）', () => {
  let n = 0, cov = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const h = 0.18 + 0.3 * ((seed * 37) % 100) / 100;
    const sim = simulatePose({ seed: 500 + seed, fps: 25, camHeight: 1.6, px: 2, duration: 2.6, jumps: [{ t: 1.0, h }] });
    const J = JUMP.detectJumps(poseSeries(sim.frames, sim.cam), sim.cam);
    if (!J.length) continue;
    n++;
    const e = JUMP.flightHeightEst(J[0].tf, 25);
    if (Math.abs(e.value - h) <= 2 * e.err) cov++;
  }
  assert.ok(n >= 190, `偵測到 ${n}/200`);
  // 規格：90–99 %；每端 1 格的誤差是刻意保守的（遠距離、動態模糊），合成資料上會接近 100 %（TEST_REPORT.md 記錄）
  assert.ok(cov / n >= 0.9, `涵蓋 ${cov}/${n}`);
});

const checkBent = (M) => {
  let flagged = 0, falseFlag = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const a = simulatePose({ seed, fps: 30, camHeight: 1.6, px: 2, duration: 3, jumps: [{ t: 1.2, h: 0.3, bent: 0.12 }] });
    const b = simulatePose({ seed, fps: 30, camHeight: 1.6, px: 2, duration: 3, jumps: [{ t: 1.2, h: 0.3, bent: 0 }] });
    const ja = M.detectJumps(poseSeries(a.frames, a.cam), a.cam)[0], jb = M.detectJumps(poseSeries(b.frames, b.cam), b.cam)[0];
    if (ja?.bent) flagged++;
    if (jb?.bent) falseFlag++;
    // 落地屈膝時滯空法高估（真值 30 cm）
    if (ja) assert.ok(M.flightHeightEst(ja.tf, 30).value > 0.3, '落地屈膝時滯空法應該高估');
  }
  assert.ok(flagged >= 10, `落地屈膝被標出 ${flagged}/12`);
  assert.ok(falseFlag <= 1, `沒有屈膝卻被標 ${falseFlag}/12`);
};
test('落地屈膝：滯空法高估、bent 旗標抓得到（12 個種子 ≥ 10），同姿勢落地幾乎不誤標', () => checkBent(JUMP));

const checkMerge = (M) => {
  const r = M.mergeFlights([{ tTo: 52.76, tLand: 53.34, tf: 0.58 }, { tTo: 52.86, tLand: 53.32, tf: 0.46 }, { tTo: 60, tLand: 60.4, tf: 0.4 }]);
  assert.equal(r.length, 2); assert.equal(r[0].tf, 0.58);
};
test('重疊的起跳區間併成一跳（實拍看過同一跳被找到兩次）', () => checkMerge(JUMP));
const handSci = (jumps) => {
  const m = simDetail({ seed: 1, fps: 60, camHeight: 3, px: 1, duration: 8 }).match;
  return { ...m, sci: { version: 1, fps: 60, bodyPx: { Us_A: 220 }, jumps, lunges: [], starts: [], splits: [], meta: { coverage: { Us_A: [m.rallies[0].id] } } } };
};
const jmp = (tTo, h, o = {}) => ({ rally: 'R001', player: 'Us_A', tTo, tLand: +(tTo + tfOf(h)).toFixed(4), tf: +tfOf(h).toFixed(4), sdTf: 0.012, src: 'auto', ok: true, fps: 60, ...o });
const checkStats = (M) => {
  // 兩法不一致的那一跳（滯空 40 cm、髖部 100 cm）不進中位數、最高與功率；一致的 30 cm 那一跳照算
  const m = handSci([jmp(1, 0.3, { hipRise: 0.3, sdHip: 0.02 }), jmp(4, 0.4, { hipRise: 1.0, sdHip: 0.01 })]);
  const s = M.jumpSummary(m, 'Us_A', { bodyMassKg: 70 });
  assert.equal(s.count.value, 2);
  close(s.max.value, 0.3, 0.005, '最高不取不一致的那一跳');
  close(s.power.inputs.h.value, 30, 0.5, '功率用一致的那一跳');
  // 什麼都沒找到：不寫 0
  const z = M.jumpSummary(handSci([]), 'Us_A', {});
  assert.equal(z.count.show, false); assert.match(z.count.reason, /不寫 0/);
  // 起跳殺球的「待確認」只算殺球的那幾跳
  const p = M.jumpSummary(handSci([jmp(1, 0.3, { ok: null, smash: true }), jmp(4, 0.3, { ok: null }), jmp(6, 0.3, { ok: true })]), 'Us_A', {});
  assert.equal(p.smash.show, false); assert.match(p.smash.reason, /自動找到 1 次/);
};
test('跳躍統計：兩法不一致的那一跳不進最高與功率；沒找到不寫 0；起跳殺球的待確認只算殺球', () => checkStats(JUMP));
const checkPick = (M) => {
  // 兩法一致：取 ± 小的；不一致（差 > 2 個合成標準差）：兩個都列、標不一致
  const e = { tf: tfOf(0.3), hipRise: 0.3, sdHip: 0.005 };
  // 幾何法只在 > 30 fps、兩法一致、沒有人工修正時當主數字；25 fps 一律滯空法
  assert.equal(M.jumpHeightOf(e, 25).method, 'flight');
  const a = M.jumpHeightOf(e, 60);
  assert.equal(a.method, 'hip'); assert.equal(a.inconsistent, false); assert.equal(a.main.value, 0.3);
  const b = M.jumpHeightOf({ ...e, hipRise: 0.4 }, 60);
  assert.equal(b.inconsistent, true); assert.equal(b.method, 'flight', '不一致時不讓幾何法當主數字');
  assert.equal(M.jumpHeightOf({ ...e, nudged: true }, 60).method, 'flight', '人工修正過邊界：只用滯空法');
  const c = M.jumpHeightOf({ ...e, sdHip: 0.2 }, 60);
  assert.equal(c.method, 'flight');
  // 25 fps 滯空法估不準（低於約 17 cm）時高度不顯示，不拿幾何法替代
  const d = M.jumpHeightOf({ tf: tfOf(0.14), hipRise: 0.14, sdHip: 0.01 }, 25);
  assert.equal(d.main.show, false); assert.match(d.main.reason, /只算次數/);
};
test('顯示哪一個：兩法都算，主數字用 ± 較小的；不一致時兩個都列；25 fps 低跳不顯示高度', () => checkPick(JUMP));

const checkSummary = (M) => {
  const D = simDetail({ seed: 2, fps: 25, camHeight: 1.6, px: 2, duration: 9, jumps: [{ t: 1.5, h: 0.32 }, { t: 4.0, h: 0.3 }, { t: 6.5, h: 0.35 }] });
  const b = buildSci(D.match, D.detail, D.cam);
  let m = applySci(D.match, b);
  assert.equal(m.sci.jumps.length, 3);
  let s = M.jumpSummary(m, 'Us_A', { bodyMassKg: 70 });
  // 自動找到的起跳確認後才計入（REQUIRE_CONFIRM；實拍的誤報多）
  assert.equal(M.REQUIRE_CONFIRM, true);
  assert.equal(s.n, 0); assert.equal(s.pending, 3); assert.equal(s.count.show, false); assert.match(s.count.reason, /確認後才計入/);
  assert.equal(s.power.show, false);
  // 確認一筆：那一筆算量測；全部確認 → 3 次（量測）；否決一筆 → 不算
  m = setEventOk(m, 'jumps', 0, true);
  s = M.jumpSummary(m, 'Us_A', {});
  assert.equal(s.count.value, 1); assert.equal(s.count.level, 'measure'); assert.match(s.count.note, /另有 2 次/);
  for (let i = 0; i < 3; i++) m = setEventOk(m, 'jumps', i, true);
  s = M.jumpSummary(m, 'Us_A', { bodyMassKg: 70 });
  assert.equal(s.count.level, 'measure'); assert.equal(s.count.value, 3);
  assert.ok(s.smash.value >= 1, '起跳和自己的殺球重疊');
  assert.equal(s.power.show, true, s.power.reason);
  m = setEventOk(m, 'jumps', 1, false);
  s = M.jumpSummary(m, 'Us_A', {});
  assert.equal(s.count.value, 2); assert.equal(s.pending, 0, '否決的不是「待確認」');
  // 前後一格修正：tf 重算
  const before = m.sci.jumps[0].tf;
  const m2 = nudgeEvent(m, 'jumps', 0, 'land', 1);
  close(m2.sci.jumps[0].tf, before + 0.04, 1e-3); assert.equal(m2.sci.jumps[0].src, 'manual');
  // 中位數的 ±：1.25 × 單跳的 ± ÷ √N（3 跳）
  const H = s.heights.filter(x => x.main.show && !x.inconsistent);
  if (H.length >= 2) close(s.median.err, 1.25 * quantile(H.map(x => x.main.err), 0.5) / Math.sqrt(H.length), 1e-9, '中位數的 ±');
  // 修正邊界：幾何法拿掉
  assert.equal(m2.sci.jumps[0].hipRise, null); assert.equal(m2.sci.jumps[0].nudged, true);
  // 否決後再修正邊界：仍然是否決
  const m3 = nudgeEvent(setEventOk(m, 'jumps', 2, false), 'jumps', 2, 'to', 1);
  assert.equal(m3.sci.jumps[2].ok, false);
  // 沒有細看：資料不足；遠端球員：不算
  const none = M.jumpSummary(D.match, 'Us_A', {});
  assert.equal(none.has, false); assert.match(none.count.reason, /資料不足/);
  const far = M.jumpSummary(m, 'Opp_1', {});
  assert.equal(far.has, false); assert.match(far.count.reason, /遠端/);
  // 沒填體重：功率寫「填體重後顯示」
  assert.match(M.jumpSummary(m, 'Us_A', {}).power.reason, /填體重後顯示/);
};
test('跳躍統計：細看事件 → 次數（未確認＝估計 ±1、全確認＝量測）、否決不算、前後一格修正、沒有細看與遠端球員的原因', () => checkSummary(JUMP));

test('sci-jump.js：故意改壞一行，檢查都會抓到', async () => {
  const checks = [['統計 2', checkStats], ['合併', checkMerge], ['60 fps', (M) => check60(M, 15)], ['表', checkTable], ['30 %', check30], ['功率', checkPower], ['偵測', checkDetect25], ['跑動', checkMoving], ['墊步', checkSplitNotJump], ['屈膝', checkBent], ['兩法', checkPick], ['統計', checkSummary]];
  await runMutants('sci-jump.js', [
    ['g／8 寫成 g／4', [['G * x * x / 8', 'G * x * x / 4']]],
    ['σ_tf 少了 √2', [['const sdTf = Math.SQRT2 * Math.max(flightSdEnd(fps),', 'const sdTf = Math.max(flightSdEnd(fps),']]],
    ['中位數的 ± 沒有除以 √N', [['* median(shownH.map(x => x.main.err)) / Math.sqrt(shownH.length) : NaN;', '* median(shownH.map(x => x.main.err)) : NaN;']]],
    ['不一致也讓幾何法當主數字', [['const hipOk = hip.show && !inconsistent0 && !e.nudged && fps > 30 && hip.err < flight.err;', 'const hipOk = hip.show && hip.err < flight.err;']]],
    ['雜訊大時端點誤差不放大', [['const sdEnd = Math.max(flightSdEnd(1 / dt), EDGE_NOISE_K * sigH / v0);', 'const sdEnd = flightSdEnd(1 / dt);']]],
    ['重疊的起跳不合併', [['    if (L && f.tTo < L.tLand) { if (f.tf > L.tf) merged[merged.length - 1] = f; }', '    if (false) { }']]],
    ['不一致的也進統計', [['const shownH = heights.filter(x => x.main.show && !x.inconsistent);', 'const shownH = heights.filter(x => x.main.show);']]],
    ['沒找到寫 0', [['    if (list.length === 0 && pending === 0) {', '    if (false) {']]],
    ['殺球的待確認用全部', [["all.filter(e => e.smash).length - smashes.length),", "pending),"]]],
    ['端點雜訊項 1 倍', [['export const EDGE_NOISE_K = 2;', 'export const EDGE_NOISE_K = 1;']]],
    ['≤ 30 fps 用半格', [['const frames = fps <= 30 ? 1 :', 'const frames = fps <= 30 ? 0.5 :']]],
    ['Sayers 少了 355 W', [['{ extra: [JUMP_SCI.sayersSeeW] }', '{ extra: [] }']]],
    ['高度沒有換成公分', [['const hCm = hEst.value * 100, sdCm = hEst.err * 100;', 'const hCm = hEst.value, sdCm = hEst.err;']]],
    ['騰空的地面位置不內插（用起跳點）', [['const hL = footHeight(cam, s.lm, \'L\', lerpP(A.L, B.L, u), bias);', 'const hL = footHeight(cam, s.lm, \'L\', A.L, bias);'], ['const hR = footHeight(cam, s.lm, \'R\', lerpP(A.R, B.R, u), bias);', 'const hR = footHeight(cam, s.lm, \'R\', A.R, bias);']]],
    ['否決的也算', [['export const counted = (e) => e.ok !== false;', 'export const counted = (e) => true;']]],
    ['沒確認也計入', [['export const REQUIRE_CONFIRM = true;', 'export const REQUIRE_CONFIRM = false;']]],
    ['墊步也算起跳', [['f.peakFoot >= P.minRise && f.peakFoot >= P.consistency', 'f.peakFoot >= 0 && f.peakFoot >= P.consistency']]],
    ['只要一隻腳離地', [['return Math.min(hL, hR);', 'return Math.max(hL, hR);']]],
    ['屈膝判斷反了', [['hipTo - hipLand > Math.max(P.bentMin', 'hipLand - hipTo > Math.max(P.bentMin']]],
    ['主數字取 ± 大的', [['const hipOk = hip.show && !inconsistent0 && !e.nudged && fps > 30 && hip.err < flight.err;', 'const hipOk = hip.show && !inconsistent0 && !e.nudged && fps > 30 && hip.err > flight.err;']]],
    ['確認過的也算估計', [["level: u > 0 ? 'estimate' : 'measure'", "level: 'estimate'"]]],
  ], checks);
});
