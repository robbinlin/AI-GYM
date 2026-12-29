// 短跑 v2 的力—速度曲線（P3；docs/sprint/SPEC_V2.md 第 7 節、11.2 的 T-FV1–T-FV3）。全部是合成資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FV_KEYS, FV_DEFAULTS, fitMonoExp, fvProfile, fvFromSplits, fvFromVideo, aeroK } from '../../js/sports/sprint/fv.js';
import { gateEst, levelFor, GATES, FPS_BANDS } from '../../js/sports/sprint/gates.js';
import { est } from '../../js/sports/shared/estimate.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { sprintCsv, summaryText, historyRecord } from '../../js/sports/sprint/session.js';
import { startRun30 } from '../../js/sports/sprint/synth-run.js';
import { rng } from '../../js/sports/shared/rng.js';
import { ANTHRO, CASES, runner, simulate } from './sprint-fv-mc.mjs';

const near = (a, b, tol, msg = '') => assert.ok(a != null && Math.abs(a - b) <= tol, `${msg} ${a} 對 ${b}（容許 ${tol}）`);
const mono = (vm, tau) => runner('mono', vm, tau);
const curve = (r, xmax, shift = 0) => { const ts = [], xs = []; for (let t = 0; r.x(t) <= xmax; t += 1 / 60) { ts.push(t + shift); xs.push(r.x(t)); } return [ts, xs]; };
const splitsOf = (r, ms = [10, 20, 30]) => ms.map(m => ({ m, t: r.tAt(m) }));

test('空氣阻力手算：75 kg、1.80 m、20 °C、760 Torr', () => {
  // ρ = 1.293 × 273/293 = 1.2047；A_f = 0.2025 × 1.8^0.725 × 75^0.425 × 0.266 = 0.5168 m²；k = 0.5 × ρ × A_f × 0.9 = 0.2801
  near(1.293 * 273 / 293, 1.2047, 1e-4); near(0.2025 * Math.exp(0.725 * Math.log(1.8)) * Math.exp(0.425 * Math.log(75)) * 0.266, 0.5168, 2e-4);
  near(aeroK(ANTHRO), 0.2801, 2e-4);
  near(aeroK({ ...ANTHRO, tempC: 0 }) / aeroK(ANTHRO), 293 / 273, 1e-9); near(aeroK({ ...ANTHRO, pressTorr: 380 }) / aeroK(ANTHRO), 0.5, 1e-9);
});

test('T-FV1 手算例：v_max 9.5、τ 1.3、75 kg、不含空氣阻力 → F0 548 N、P_max 1302 W（≤ 1 %）', () => {
  const p = fvProfile({ vmax: 9.5, tau: 1.3 }, { ...ANTHRO, pressTorr: 0 });      // 氣壓 0 ＝ 沒有空氣
  near(p.F0, 75 * 9.5 / 1.3, 5.48); near(p.F0, 548, 5.48); near(p.V0, 9.5, 0.095); near(p.Pmax, 1302, 13.02); near(p.Sfv, -548 / 9.5, 0.6);
  // t = 0.3 s：v = 9.5(1 − e^(−0.3/1.3)) = 1.957、F = 548 × e^(−0.3/1.3) = 435.1 N → RF = 435.1 ÷ √(435.1² + 735.75²) = 50.9 %
  near(p.RFmax, 50.9, 0.1); assert.ok(p.DRF < -6 && p.DRF > -8);
  const air = fvProfile({ vmax: 9.5, tau: 1.3 }, ANTHRO); assert.ok(air.V0 > 9.5 && air.V0 < 10.2 && Math.abs(air.F0 / p.F0 - 1) < 0.02, '有空氣阻力時 V0 比 v_max 大一點');
});

test('T-FV1：沒有雜訊的單一指數曲線、30 m：F0、V0、P_max ≤ 2 %；時間位移也還原', () => {
  for (const [vm, tau] of [[7, 1.0], [9.5, 1.3], [11.5, 1.6]]) for (const shift of [0, 0.12, -0.08]) {
    const r = mono(vm, tau), f = fitMonoExp(...curve(r, 30, shift), { delay: true }), p = fvProfile(f, ANTHRO);
    near(f.vmax, vm, 1e-3 * vm); near(f.tau, tau, 1e-3 * tau); near(f.d, shift, 1e-3); assert.ok(f.rms < 1e-3);
    for (const k of ['F0', 'V0', 'Pmax']) near(p[k] / r.truth[k], 1, 0.02, k);
  }
  const g = fitMonoExp(...curve(mono(9, 1.2), 30), {}); near(g.vmax, 9, 1e-6); assert.equal(g.d, 0);
});

test('擬合：點太少、不是加速、亂七八糟的資料 → null，不丟錯', () => {
  for (const a of [[[], []], [[1, 2], [3, 9]], [[1, 2, 3], [10, 20, 30]], [[1, 2, 3], [0, 0, 0]], [[NaN, 1, 2], [1, 2, NaN]], [undefined, undefined]]) assert.equal(fitMonoExp(...a, {}), null, JSON.stringify(a));
  assert.equal(fitMonoExp([1, 2, 3], [3, 9, 17], { delay: true }), null, '擬合 d 至少要 4 點');
  for (const o of [{}, undefined, { massKg: 75 }, { heightM: 1.8 }, { massKg: 0, heightM: 1.8 }, { massKg: 75, heightM: 180 }]) assert.equal(fvProfile({ vmax: 9, tau: 1.2 }, o), null);
  assert.equal(fvProfile(null, ANTHRO), null);
});

test('fvSplits：沒填體重或身高 → 「填體重、身高後顯示」，不是 0 或 NaN', () => {
  const s = splitsOf(mono(9.5, 1.3));
  for (const [a, text] of [[undefined, '填體重、身高後顯示'], [{ massKg: 75 }, '填身高後顯示'], [{ heightM: 1.8 }, '填體重後顯示'], [{ massKg: 75, heightM: 180 }, '填身高後顯示'], [{ massKg: 0, heightM: NaN }, '填體重、身高後顯示']]) {
    const r = fvFromSplits(s, a); assert.equal(r.ok, false); assert.equal(r.reason, text);
    for (const k of FV_KEYS) { assert.ok(r[k].value === null && r[k].err === null && !r[k].show); assert.equal(r[k].reason, text); assert.equal(gateEst('fvSplits', { tier: 'full' }, r[k]).reason, text); }
  }
});

test('fvSplits：最後一個分段 < 25 m、少於 3 個、重複、時間倒退 → 拒絕，沒有任何數字', () => {
  const r = mono(9.5, 1.3);
  assert.ok(fvFromSplits(splitsOf(r, [5, 15, 25]), ANTHRO).ok);
  const bad = [splitsOf(r, [5, 15, 24.9]), splitsOf(r, [2.5, 5, 7.5, 10]), splitsOf(r, [10, 30]), [], null, [...splitsOf(r), { m: 30, t: 5 }], [{ m: 10, t: 2 }, { m: 20, t: 1.9 }, { m: 30, t: 4 }], [{ m: 10, t: 1 }, { m: 20, t: 2 }, { m: 30, t: 3 }]];
  for (const s of bad) { const x = fvFromSplits(s, ANTHRO); assert.equal(x.ok, false); assert.ok(x.reason); for (const k of FV_KEYS) assert.ok(x[k].value === null && !x[k].show && x[k].reason === x.reason); }
  assert.deepEqual(fvFromSplits(splitsOf(r).reverse(), ANTHRO).F0.value, fvFromSplits(splitsOf(r), ANTHRO).F0.value, '順序不影響');
});

test('fvSplits：除以體重；± 等於直接擾動每一個時間與起點的平方和；上線分級是隱藏', () => {
  const r = mono(9.5, 1.3), s = splitsOf(r), x = fvFromSplits(s, ANTHRO);
  near(x.F0.value, r.truth.F0 / 75, 1e-4); near(x.Pmax.value, r.truth.Pmax / 75, 1e-3); near(x.V0.value, r.truth.V0, 1e-4); near(x.Sfv.value, r.truth.Sfv / 75, 1e-4); near(x.RFmax.value, r.truth.RFmax, 1e-3);
  const calc = (d) => fvProfile(fitMonoExp(s.map((p, i) => p.t + d[i]), s.map(p => p.m), {}), ANTHRO).F0 / 75, h = 1e-3;
  const part = (d, sd) => ((calc(d.map(v => v * h)) - calc(d.map(v => -v * h))) / 2 / h * sd) ** 2;
  near(x.F0.err, Math.sqrt(part([1, 0, 0], 0.01) + part([0, 1, 0], 0.01) + part([0, 0, 1], 0.01) + part([1, 1, 1], 0.02)), 1e-3);
  assert.ok(fvFromSplits(s.map(p => ({ ...p, sd: 0.05 })), ANTHRO).F0.err > 3 * fvFromSplits(s, { ...ANTHRO, startSd: 0 }).F0.err);
  for (const k of FV_KEYS) { assert.ok(x[k].level === 'estimate' && x[k].err > 0 && x[k].note.includes('不包含')); assert.ok(gateEst('fvSplits', { tier: 'full' }, x[k]).show); assert.equal(gateEst('fvSplits', {}, x[k]).value, null); }
});

test('T-FV2：分段 10／20／30 m、每點 ±0.01 s、起點 ±0.02 s，1000 次：± 的 2σ 涵蓋真值 ≥ 90 %', (t) => {
  const R = rng(5), g = () => { let u = 0; for (let i = 0; i < 12; i++) u += R(); return u - 6; }, A = Object.fromEntries(FV_KEYS.map(k => [k, { hit: 0, z2: 0 }]));
  for (let n = 0; n < 1000; n++) {
    const r = mono(8 + 2.5 * R(), 1 + 0.5 * R()), s0 = 0.02 * g(), x = fvFromSplits(splitsOf(r).map(p => ({ m: p.m, t: p.t + s0 + 0.01 * g() })), ANTHRO);
    assert.ok(x.ok);
    for (const k of FV_KEYS) { const e = x[k].value - r.truth[k] / (['F0', 'Pmax', 'Sfv'].includes(k) ? 75 : 1); A[k].hit += Math.abs(e) <= 2 * x[k].err; A[k].z2 += (e / x[k].err) ** 2; }
  }
  t.diagnostic(FV_KEYS.map(k => `${k} ${(A[k].hit / 10).toFixed(1)} %`).join('、'));
  for (const k of FV_KEYS) { assert.ok(A[k].hit >= 900, `${k} ${A[k].hit}`); assert.ok(A[k].z2 / 1000 > 0.5, `${k} 的 ± 沒有過大`); }
});

test('T-FV3：重做第 7 節的模擬——影片 10 m 的誤差遠大於 30 m 的分段；真值不是單一指數時更差', (t) => {
  const N = 120, get = (i, truth) => simulate({ ...CASES[i][1], truth }, N), say = (i, r) => t.diagnostic(`${CASES[i][0]}：F0 ${(r.F0.med * 100).toFixed(0)} %［${(r.F0.lo * 100).toFixed(0)}, ${(r.F0.hi * 100).toFixed(0)}］ S_fv ${(r.Sfv.med * 100).toFixed(0)} %［${(r.Sfv.lo * 100).toFixed(0)}, ${(r.Sfv.hi * 100).toFixed(0)}］`);
  const v0 = get(0, 'mono'), v1 = get(1, 'mono'), h = get(2, 'mono'), s = get(4, 'mono'); [[0, v0], [1, v1], [2, h], [4, s]].forEach(a => say(...a));
  assert.ok(v0.F0.med > 0.04 && v0.Sfv.med > 0.1, '起點晚認出 30 ms、不擬合 d：F0 與斜率有系統偏差');
  assert.ok(Math.abs(v1.F0.med) < 0.03 && v1.F0.half > 0.06 && v1.Sfv.half > 0.1); assert.ok(h.F0.half > 1.3 * v1.F0.half && h.Pmax.half > 0.2);
  assert.ok(s.F0.half < 0.6 * v1.F0.half && s.V0.half < 0.04);
  // 真值不是單一指數：連擬合 d 都有系統偏差（單一指數時中位數接近 0）→ 規劃時的數字偏樂觀，fvVideo 維持隱藏
  const b1 = get(1, 'bi'), b4 = get(4, 'bi'); say(1, b1); say(4, b4);
  assert.ok(Math.abs(b1.Sfv.med) > 0.05 && Math.abs(b1.V0.med) > 0.02); assert.ok(Math.abs(b4.F0.med) > 0.04, '分段也有模型本身的誤差');
});

test('fvVideo：任何輸入、任何分級都是 hidden，而且沒有數字', () => {
  for (const source of ['mediapipe', 'halpe26', undefined]) for (const tier of ['full', undefined]) for (const fps of [...FPS_BANDS, 1000]) for (const mode of ['start', 'flyzone', 'pass']) for (const scope of ['step', 'mean']) {
    const ctx = { source, tier, fps, mode, scope, n: 99, nPerFoot: 99, durSec: 99, scaleKind: 'markers', scaleRel: 0, feetOk: true };
    assert.equal(levelFor('fvVideo', ctx), 'hidden'); const e = gateEst('fvVideo', ctx, est(7.3, 0.001, { level: 'measure' })); assert.ok(e.level === 'hidden' && !e.show && e.value === null);
  }
  for (const a of [[], [{ t: [0, 1, 2], xM: [0, 10, 30] }, ANTHRO], [splitsOf(mono(9, 1.2)), ANTHRO]]) { const r = fvFromVideo(...a); assert.equal(r.ok, false); for (const k of FV_KEYS) assert.ok(r[k].level === 'hidden' && r[k].value === null && r[k].err === null && !Object.keys(r[k].inputs).length); }
  assert.ok(Object.values(GATES).every(g => g.fvVideo === 'hidden'));
});

test('沒有任何路徑把影片的力—速度帶到結果、摘要、CSV、紀錄；影片分析的模組都不 import fv.js', () => {
  const d = startRun30({ fps: 60, width: 1920, height: 1080, camDist: 14, camX: 7.5, markers: [0, 5, 10], steps: 9 });
  for (const tier of ['full', undefined]) {
    const r = analyzeSprintV2(d.frames, { mode: 'start', markers: d.markers, width: d.width, tier, heightM: 1.8, massKg: 75 }); assert.ok(r.ok);
    const text = [JSON.stringify(r), sprintCsv(r.base), summaryText(r.base), JSON.stringify(historyRecord(r.base))].join('\n');
    assert.ok(!/"(fv\w*|F0|V0|Pmax|Sfv|RFmax|DRF|tau|vmax)"|力.速度|W\/kg|N\/kg/.test(text));
  }
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../js');
  const files = fs.readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.js') && !f.endsWith(path.join('sprint', 'fv.js')));
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    if (/sprint/.test(f)) assert.ok(!/fitMonoExp|fvProfile|fvFromVideo/.test(src), `${f} 用到了沒有遮蔽的力—速度計算`);
    if (/sports\/sprint\//.test(f)) assert.ok(!/from '\.\/fv\.js'/.test(src), f);
  }
  assert.equal(FV_DEFAULTS.minLastM, 25);
});
