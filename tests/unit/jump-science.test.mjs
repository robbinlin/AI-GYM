// 垂直跳的運科估計值（docs/SPORTS_SCIENCE_SPEC.md B.2、D.1）：合成真值測試＋「故意改壞會被抓到」。
// 這裡證明的是「公式與誤差傳遞算得對」，不是和測力板比對的準確度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as JS from '../../js/core/jump-science.js';
import { computeJumpResults, jumpsToCsv } from '../../js/core/jump-session.js';
import { makeJumpFrames } from '../../js/core/jump-demo.js';
import { G } from '../../js/core/jump.js';
import { JUMP_GATES } from '../../js/core/science-gates.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.join(here, '../../js/core');
const rawOf = (s) => ({ source: 'video', width: s.width, height: s.height, fps: s.fps, slow: 1, frames: s.frames, bar: null, settings: { exercise: 'cmj', heightM: s.heightM } });
const memo = new Map();
function jumpRes(fps, jumps, extra = {}) {
  const k = JSON.stringify([fps, jumps, extra]);
  if (!memo.has(k)) { const s = makeJumpFrames({ fps, noisePx: 1.0, seed: 21, jumps, ...extra }); memo.set(k, { s, res: computeJumpResults(rawOf(s)) }); }
  return memo.get(k);
}

/** 一跳的假資料（只有 jumpScience 會讀的欄位）。 */
const fakeRes = (j, o = {}) => ({ ok: true, jumps: [{ index: 1, heightM: 0.40, heightErrM: 0.012, flightS: Math.sqrt(8 * 0.40 / G), vTakeoff: G * Math.sqrt(8 * 0.40 / G) / 2, confidence: 'high', cm: { depthM: 0.30, eccS: 0.40, conS: 0.25, tOnset: 1, tBottom: 1.4, timeToTakeoffS: 0.65, rsiMod: 0.4 / 0.65 }, contactS: null, rsi: null, notes: [], ...j }], quality: { fps: 60, dt: 1 / 60, ...o.quality }, view: { level: 'good', yawDeg: 5 }, ...o });

const checks = [
  ['Sayers：h、BM 給定值逐位核對（60.7·h + 45.3·BM − 2055）；Harman 只在公式展開處', ({ js }) => {
    assert.ok(Math.abs(js.sayers(40, 75) - 3770.5) < 1e-9);
    assert.ok(Math.abs(js.harman(40, 75) - 3354) < 1e-9);
    const s = js.jumpScience(fakeRes({}), { bodyMassKg: 75 }).jumps[0];
    assert.ok(Math.abs(s.ppSayers.value - js.sayers(40, 75)) < 1e-6);
    assert.ok(Math.abs(s.ppSayersWkg.value - js.sayers(40, 75) / 75) < 1e-6);
    assert.equal(s.ppHarman.level, 'hidden');
    assert.match(s.ppSayers.note, /Harman/);
    assert.match(s.ppSayers.note, /2\.7 %/, '說明要寫 Sayers 用蹲跳資料推得、套在反向跳約高估 2.7 %');
  }],
  ['Sayers 的 ±：公式的估計標準誤 355 W、高度每 1 cm 61 W、體重 ±0.5 kg，平方和合併', ({ js }) => {
    const s = js.jumpScience(fakeRes({}), { bodyMassKg: 75 }).jumps[0];
    const want = Math.hypot(355, 60.7 * 1.2, 45.3 * 0.5);
    assert.ok(Math.abs(s.ppSayers.err - want) < 0.05, `${s.ppSayers.err} vs ${want}`);
    const s2 = js.jumpScience(fakeRes({ heightErrM: 0.04 }), { bodyMassKg: 75 }).jumps[0];
    assert.ok(s2.ppSayers.err > s.ppSayers.err + 10, '高度的誤差變大，± 跟著變大');
  }],
  ['沒填體重：功率、衝量、平均力都顯示「填體重後顯示」，不是 0 或 NaN', ({ js }) => {
    const s = js.jumpScience(fakeRes({}), {}).jumps[0];
    for (const k of ['ppSayers', 'ppSayersWkg', 'impulse', 'fMean', 'pMeanJump']) {
      assert.equal(s[k].show, false, k); assert.equal(s[k].reason, '填體重後顯示', k); assert.equal(s[k].value, null, k);
    }
    assert.equal(s.vTo.show, true, '起跳速度不需要體重');
  }],
  ['淨衝量 = BM·vTo（恆等式）；± 是起跳速度的誤差 × 體重 ⊕ 體重的誤差 × 起跳速度', ({ js }) => {
    const r = fakeRes({});
    const j = r.jumps[0];
    const s = js.jumpScience(r, { bodyMassKg: 80 }).jumps[0];
    assert.ok(Math.abs(s.impulse.value - 80 * j.vTakeoff) < 1e-9);
    const dtf = j.heightErrM * 4 / (G * j.flightS);
    const want = Math.hypot(80 * G / 2 * dtf, j.vTakeoff * 0.5);
    assert.ok(Math.abs(s.impulse.err - want) < 1e-6);
    assert.match(s.impulse.note, /不是量到的力/);
  }],
  ['Samozino：合成等加速推蹬，F̄、P̄ 和手算的差 ≤ 3 %', ({ js }) => {
    for (const [bm, hpo, vTo] of [[70, 0.30, 2.6], [90, 0.42, 2.2], [55, 0.25, 2.9]]) {
      const a = vTo * vTo / (2 * hpo);        // 等加速度：v² = 2·a·h_po
      const Ftrue = bm * (G + a), vbar = vTo / 2, Ptrue = Ftrue * vbar;
      const h = vTo * vTo / (2 * G);
      const r = js.samozino({ bm, h, hpo });
      assert.ok(Math.abs(r.F / Ftrue - 1) <= 0.03, `F ${r.F} vs ${Ftrue}`);
      assert.ok(Math.abs(r.P / Ptrue - 1) <= 0.03, `P ${r.P} vs ${Ptrue}`);
      assert.ok(Math.abs(r.v / vbar - 1) <= 1e-9);
    }
  }],
  ['Samozino：推蹬距離差 ±4 cm 時，± 範圍涵蓋真值', ({ js }) => {
    for (const [hpo, h] of [[0.30, 0.35], [0.40, 0.25], [0.25, 0.45]]) for (const d of [0.04, -0.04]) {
      const bm = 75;
      const truth = js.samozino({ bm, h, hpo });
      const r = fakeRes({ heightM: h, heightErrM: 0.005, flightS: Math.sqrt(8 * h / G), cm: { depthM: hpo + d, eccS: 0.4, conS: 0.25, tOnset: 1, tBottom: 1.4 } });
      const s = js.jumpScience(r, { bodyMassKg: bm }).jumps[0];
      assert.equal(s.fMean.level, 'estimate');
      assert.ok(Math.abs(s.fMean.value - truth.F) <= s.fMean.err, `h_po ${hpo}${d > 0 ? '+' : ''}${d}：F ${s.fMean.value.toFixed(0)} ± ${s.fMean.err.toFixed(0)}，真值 ${truth.F.toFixed(0)}`);
      assert.ok(Math.abs(s.pMeanJump.value - truth.P) <= s.pMeanJump.err, `h_po ${hpo}${d > 0 ? '+' : ''}${d}：P`);
    }
  }],
  ['Samozino：沒有下蹲、可信度低、拍攝角度偏時隱藏', ({ js }) => {
    assert.equal(js.jumpScience(fakeRes({ cm: null }), { bodyMassKg: 70 }).jumps[0].fMean.level, 'hidden');
    assert.equal(js.jumpScience(fakeRes({ confidence: 'low' }), { bodyMassKg: 70 }).jumps[0].pMeanJump.level, 'hidden');
    assert.equal(js.jumpScience(fakeRes({}, { view: { level: 'poor', yawDeg: 50 } }), { bodyMassKg: 70 }).jumps[0].fMean.level, 'hidden');
    assert.equal(js.jumpScience(fakeRes({}), { bodyMassKg: 70 }).jumps[0].fMean.level, 'estimate');
  }],
  ['RSI：每秒 60 格以上是量測；30 格是估計 ±（觸地時間 ±1 格）', ({ js }) => {
    const j = { contactS: 0.20, rsi: 0.40 / 0.20 };
    const hi = js.jumpScience(fakeRes(j), {}).jumps[0];
    assert.equal(hi.rsi.level, 'measure');
    const lo = js.jumpScience(fakeRes(j, { quality: { fps: 30, dt: 1 / 30 } }), {}).jumps[0];
    assert.equal(lo.rsi.level, 'estimate');
    const want = 2 * Math.hypot(0.012 / 0.40, (1 / 30) / 0.20);
    assert.ok(Math.abs(lo.rsi.err - want) < 1e-6, `${lo.rsi.err} vs ${want}`);
  }],
  ['離心：向心時間比 = 下蹲時間 ÷ 推蹬時間，兩段各 ±1 格', ({ js }) => {
    const s = js.jumpScience(fakeRes({}), {}).jumps[0];
    assert.ok(Math.abs(s.eccRatio.value - 0.40 / 0.25) < 1e-12);
    const want = Math.hypot((1 / 60) / 0.25, 0.40 / 0.25 ** 2 * (1 / 60));
    assert.ok(Math.abs(s.eccRatio.err - want) < 1e-6);
  }],
  ['離心：合成反向跳的下蹲速度峰值（餘弦下蹲：深度 × π ÷（2 × 下蹲秒數）），60 fps 誤差 ≤ 10 %，± 含比例尺 10 %', ({ js }) => {
    for (const [depth, down] of [[0.30, 0.45], [0.36, 0.55]]) {
      const { res } = jumpRes(60, [{ at: 1.0, height: 0.33, depth, down }]);
      assert.equal(res.jumps.length, 1);
      const s = js.jumpScience(res, {}).jumps[0];
      const truth = depth * Math.PI / (2 * down);
      assert.ok(Math.abs(s.downV.value / truth - 1) <= 0.10, `${s.downV.value.toFixed(3)} vs ${truth.toFixed(3)}`);
      assert.ok(s.downV.err >= 0.1 * s.downV.value - 1e-9, '± 至少有比例尺的 10 %');
    }
  }],
  ['CSV：運科欄位接在既有欄位後面；沒填體重時功率欄留空，體重欄留空', ({ js }) => {
    const { res } = jumpRes(60, [{ at: 1.0, height: 0.33 }]);
    const csv0 = jumpsToCsv(res);
    const sci = js.jumpScience(res, {});
    const c1 = jumpsToCsv(res, { science: js.jumpScienceCsv(sci) });
    assert.ok(c1.startsWith(csv0.split('\n').slice(0, 3).join('\n')));
    const head = c1.split('\n').find(l => l.startsWith('jump,'));
    assert.ok(head.endsWith(',peak_power_sayers_w,peak_power_sayers_err_w,peak_power_w_per_kg,net_impulse_ns,net_impulse_err_ns,mean_force_n,mean_force_err_n,mean_power_w,mean_power_err_w,ecc_con_ratio,peak_down_velocity_mps,body_mass_kg'));
    const row = c1.split('\n')[c1.split('\n').indexOf(head) + 1].split(',');
    assert.equal(row[row.length - 1], '');
    assert.equal(row[row.length - 12], '', '沒有體重時功率留空');
    assert.equal(jumpsToCsv(res), csv0, '沒有要求運科欄位時和以前逐位相同');
  }],
];

for (const [name, fn] of checks) test(name, () => fn({ js: JS }));

test('閘門表：起跳速度量測、Harman 只列在公式、其餘估計', () => {
  assert.equal(JUMP_GATES.vTo, 'measure');
  assert.equal(JUMP_GATES.ppHarman, 'hidden');
  for (const k of ['ppSayers', 'impulse', 'fMean', 'pMeanJump', 'eccCon']) assert.equal(JUMP_GATES[k], 'estimate');
});

test('只量不當通過條件：合成跳躍走完整條流程時，用下蹲深度當推蹬距離的偏差（模型會踮腳 10 cm）', () => {
  const { res, s } = jumpRes(60, [{ at: 1.0, height: 0.35, depth: 0.30 }]);
  const sci = JS.jumpScience(res, { bodyMassKg: 75 }).jumps[0];
  const hpoTrue = 0.30 + 0.10, h = s.truth[0].heightM;
  const F = JS.samozino({ bm: 75, h, hpo: hpoTrue }).F;
  console.log(`推蹬距離用下蹲深度 ${(res.jumps[0].cm.depthM * 100).toFixed(1)} cm（真的推蹬距離 ${(hpoTrue * 100).toFixed(0)} cm）：F̄ ${sci.fMean.value.toFixed(0)} ± ${sci.fMean.err.toFixed(0)} N，以真推蹬距離算 ${F.toFixed(0)} N（${((sci.fMean.value / F - 1) * 100).toFixed(1)} %）`);
});

// ---------- 故意改壞 ----------
function mutate(file, pairs, dir, k) {
  let src = fs.readFileSync(path.join(CORE, file), 'utf8');
  for (const [from, to] of pairs) { assert.ok(src.includes(from), `找不到要改壞的地方（${file}）：${from.slice(0, 60)}`); src = src.replace(from, to); }
  src = src.replace(/from '(\.{1,2}\/[^']+)'/g, (_, p) => `from '${pathToFileURL(path.resolve(CORE, p)).href}'`);
  const f = path.join(dir, `${file.replace('.js', '')}-${k}.mjs`);
  fs.writeFileSync(f, src);
  return import(pathToFileURL(f).href);
}
const MUTANTS = [
  ['Sayers 的體重係數寫成 Harman 的', [['export const sayers = (hCm, bm) => 60.7 * hCm + 45.3 * bm - 2055;', 'export const sayers = (hCm, bm) => 60.7 * hCm + 36.0 * bm - 2055;']]],
  ['Sayers 的估計標準誤沒有合併', [['{ extra: [P.sayersSeeW] }', '{ extra: [] }']]],
  ['Sayers 的說明漏了 2.7 %', [["原文指出套用在反向跳資料時約高估 2.7 %。", "。"]]],
  ['Samozino 少了 +1', [['const F = bm * G * (h / hpo + 1);', 'const F = bm * G * (h / hpo);']]],
  ['Samozino 的平均速度少除 2', [['const v = Math.sqrt((G * h) / 2);', 'const v = Math.sqrt(G * h);']]],
  ['推蹬距離的誤差只取一階（不對稱的那一邊沒有算到）', [['return { value: v0, err: Math.hypot(base.err, Math.max(up, dn)) };', 'return { value: v0, err: Math.hypot(base.err, Math.min(up, dn)) };']]],
  ['可信度低也給推蹬期的力', [["const lvSam = j.cm && !lowConf ? 'estimate' : 'hidden';", "const lvSam = j.cm ? 'estimate' : 'hidden';"]]],
  ['衝量用滯空時間當速度', [['im = propagate(({ b, tf }) => b * (G * tf) / 2,', 'im = propagate(({ b, tf }) => b * tf,']]],
  ['RSI 在 30 格也當量測', [['rsiMeasureFps: 59,', 'rsiMeasureFps: 20,']]],
  ['離心時間比反過來', [['rr = propagate(({ e, c }) => e / c,', 'rr = propagate(({ e, c }) => c / e,']]],
  ['下蹲速度沒有乘比例尺的不確定度', [['s: { value: 1, sd: P.scaleRelSd } }', 's: { value: 1, sd: 0 } }']]],
  ['下蹲速度取成上升', [["if (t[i] >= t0 - 1e-9 && t[i] <= t1 + 1e-9 && -v[i] > best) { best = -v[i]; iBest = i; }", "if (t[i] >= t0 - 1e-9 && t[i] <= t1 + 1e-9 && v[i] > best) { best = v[i]; iBest = i; }"]]],
];
test(`故意改壞 jump-science.js 的公式（${MUTANTS.length} 處），檢查都會抓到`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jump-sci-mut-'));
  try {
    for (const [k, [name, pairs]] of MUTANTS.entries()) {
      const mod = await mutate('jump-science.js', pairs, dir, k);
      const failed = [];
      for (const [cname, fn] of checks) { try { fn({ js: mod }); } catch { failed.push(cname); } }
      assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
