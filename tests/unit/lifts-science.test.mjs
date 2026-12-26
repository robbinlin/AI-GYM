// 槓鈴動作的運科估計值（docs/SPORTS_SCIENCE_SPEC.md B.1、D.1）：合成真值測試＋「故意改壞會被抓到」。
// 合成資料是已知答案的等加速—等速—減速槓鈴軌跡（lifts-science-synth.mjs），加 1 px 的高斯雜訊。
// 這裡證明的是「算法在已知訊號上算得對、誤差範圍是算出來的」，不是和線性位置感測器比對的準確度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { computeResults, repsToCsv } from '../../js/core/session.js';
import * as LIFT from '../../js/core/lift-science.js';
import * as LVP from '../../js/core/lvp.js';
import { LIFT_GATES } from '../../js/core/science-gates.js';
import { powerRaw, POWER_REPS, rng, gauss, G } from './lifts-science-synth.mjs';
import { synthBarRaw } from './lifts-baseline-util.mjs';
import { makeDemoRaw } from '../../js/core/demo.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.join(here, '../../js/core');

const cache = new Map();
function run(fps, seed, extra = {}) {
  const key = JSON.stringify([fps, seed, extra]);
  if (!cache.has(key)) {
    const { raw, truth, pAt } = powerRaw({ fps, reps: POWER_REPS, seed, noisePx: 1, ...extra });
    cache.set(key, { raw, truth, pAt, res: computeResults(raw) });
  }
  return cache.get(key);
}

// ---------- 檢查（同一組檢查也用在「改壞」測試：每一處改壞都要讓至少一項失敗） ----------
const checks = [
  ['pMean：同一個時間窗的真值，30／60 fps、1 px 雜訊，誤差 ≤ 5 %', ({ lift }) => {
    for (const fps of [30, 60]) for (const seed of [1, 2, 3, 4, 5]) {
      const { raw, res, pAt } = run(fps, seed);
      const sci = lift.liftScience(res, raw, { loadKg: 100 });
      res.reps.forEach((r, i) => {
        const ts = res.kin.t.slice(r.iStart, r.iEnd + 1);
        const truth = ts.reduce((s, t) => s + pAt(t), 0) / ts.length;
        const e = sci.reps[i].pMean;
        assert.equal(e.level, 'estimate');
        assert.ok(Math.abs(e.value / truth - 1) <= 0.05, `${fps} fps 種子 ${seed} 第 ${i + 1} 下：${e.value.toFixed(0)} vs ${truth.toFixed(0)}`);
      });
    }
  }],
  ['pPeak（閘門關著，程式保留）：60 fps、1 px 雜訊，和手算的峰值 m·(g + a₁)·vMax 誤差 ≤ 12 %', ({ lift }) => {
    for (let seed = 1; seed <= 20; seed++) {
      const { raw, res, truth } = run(60, seed);
      const sci = lift.liftScience(res, raw, { loadKg: 100 });
      sci.reps.forEach((r, i) => {
        assert.equal(r.pPeakRaw.level, 'estimate', '60 fps 以上程式算得出來');
        assert.ok(Math.abs(r.pPeakRaw.value / truth[i].pPeak - 1) <= 0.12, `種子 ${seed} 第 ${i + 1} 下：${r.pPeakRaw.value.toFixed(0)} vs ${truth[i].pPeak.toFixed(0)}`);
      });
    }
  }],
  ['pPeak：閘門是隱藏，任何幀率都不出現在介面與 CSV；每秒不到 60 格程式本身也不算', ({ lift }) => {
    for (const fps of [30, 60]) {
      const { raw, res } = run(fps, 4);
      const sci = lift.liftScience(res, raw, { loadKg: 100 });
      for (const r of sci.reps) { assert.equal(r.pPeak.level, 'hidden'); assert.equal(r.pPeak.show, false); }
      assert.ok(!lift.scienceCsv(sci).header.includes('peak_power_w'));
      if (fps === 30) for (const r of sci.reps) assert.equal(r.pPeakRaw.level, 'hidden');
    }
  }],
  ['pPeak 的 ± 有算進這支影片的雜訊：雜訊大的影片 ± 比較大，而且大於只有比例尺與速度的那一份', ({ lift }) => {
    const lo = run(60, 4, { noisePx: 0.25 }), hi = run(60, 4, { noisePx: 1 });
    const a = lift.liftScience(lo.res, lo.raw, { loadKg: 100 }).reps[1].pPeakRaw, b = lift.liftScience(hi.res, hi.raw, { loadKg: 100 }).reps[1].pPeakRaw;
    const base = Math.hypot(0.01 / 0.45, 0.04);
    assert.ok(a.err / a.value > base + 0.002, `低雜訊：${(a.err / a.value).toFixed(4)} vs ${base.toFixed(4)}`);
    assert.ok(b.err / b.value > a.err / a.value + 0.01, `雜訊大：${(b.err / b.value).toFixed(4)}，雜訊小：${(a.err / a.value).toFixed(4)}`);
  }],
  ['可能含停頓的那一下：向心窗中間（頭尾的起步與收尾以外）速度低於 0.05 m/s 超過 0.08 秒 → 標出來、平均功率不給數字；沒有雜訊、平滑的示範資料都不標', ({ lift }) => {
    const demo = makeDemoRaw(), dres = computeResults(demo);
    assert.deepEqual(lift.liftScience(dres, demo, { loadKg: 100 }).holdReps, [], '示範的深蹲（平滑的剖面）一下都不標');
    const clean = run(60, 1, { noisePx: 0 });
    const c = lift.liftScience(clean.res, clean.raw, { loadKg: 100 });
    assert.deepEqual(c.holdReps, []);
    assert.ok(c.reps.every(r => r.pMean.show));
    let bad = 0, caught = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const { raw, res, truth } = run(60, seed);
      const sci = lift.liftScience(res, raw, { loadKg: 100, bodyMassKg: 80 });
      sci.reps.forEach((r, i) => {
        if (Math.abs(res.reps[i].mv / (truth[i].rom / truth[i].T) - 1) > 0.10) { bad++; if (r.hold.flag) caught++; }
        if (r.hold.flag) { assert.equal(r.pMean.show, false); assert.equal(r.pMean.reason, lift.HOLD_TEXT); assert.equal(r.pSys.show, false); }
        else assert.equal(r.pMean.show, true);
      });
      if (sci.holdReps.length) {
        assert.equal(sci.set.rir.ok, false);
        if (lift.rirEstimate(res.reps, 0.30).ok) assert.match(sci.set.rir.reason, /可能含停頓/);
      }
    }
    assert.ok(bad >= 10 && caught / bad >= 0.95, `平均速度錯 10 % 以上的 ${bad} 下抓到 ${caught}`);
    const k = { vy: [0.01, 0.3, 0.04, 0.04, 0.04, 0.3, 0.02], dt: 1 / 30 };
    assert.equal(lift.holdSuspect(k, { iStart: 0, iEnd: 6 }).flag, true, '中間 3 格 × 1/30 秒 = 0.1 秒 > 0.08');
    assert.ok(Math.abs(lift.holdSuspect(k, { iStart: 0, iEnd: 6 }).sec - 0.1) < 1e-12, '頭尾的低速不算');
    assert.equal(lift.holdSuspect(k, { iStart: 0, iEnd: 4 }).flag, false, '結尾連續的低速是正常的收尾');
    assert.equal(lift.holdSuspect({ ...k, vy: [0.3, 0.04, 0.04, 0.3] }, { iStart: 0, iEnd: 3 }).flag, false, '2 格 = 0.067 秒');
  }],
  ['± 是誤差傳遞算出來的：pMean 的相對誤差 ≈ √(比例尺² + 速度²)，換槓片直徑就跟著變', ({ lift }) => {
    const { raw, res } = run(60, 1);
    const a = lift.liftScience(res, raw, { loadKg: 100, plateM: 0.45 }).reps[0].pMean;
    const want = Math.hypot(0.01 / 0.45, 0.04);   // 每下速度 4 %（docs/lifts/TEST_REPORT.md 第 1 節的合成結果）；寫死在這裡，常數改了要一起改
    assert.ok(Math.abs(a.err / a.value - want) < 0.004, `相對誤差 ${(a.err / a.value).toFixed(4)} vs ${want.toFixed(4)}`);
    const b = lift.liftScience(res, raw, { loadKg: 100, plateM: 0.20 }).reps[0].pMean;
    const want2 = Math.hypot(0.01 / 0.20, 0.04);
    assert.ok(Math.abs(b.err / b.value - want2) < 0.006, `小槓片：${(b.err / b.value).toFixed(4)} vs ${want2.toFixed(4)}`);
    // 峰值的 ± 比平均的大（多了微分放大的雜訊與平滑的影響）
    const p = lift.liftScience(res, raw, { loadKg: 100 }).reps[0].pPeakRaw;
    assert.ok(p.err / p.value > a.err / a.value, '峰值的相對誤差要比平均大');
  }],
  ['功率的公式：P = m·(g + a)·v（逐點手算）', ({ lift }) => {
    const v = [0, 0.5, 1.0, 0.5], a = [2, 3, 0, -1];
    const s = lift.powerStats(v, a, 50);
    const p = v.map((x, i) => 50 * (G + a[i]) * x);
    assert.ok(Math.abs(s.mean - p.reduce((q, x) => q + x, 0) / 4) < 1e-9);
    assert.ok(Math.abs(s.max - Math.max(...p)) < 1e-9);
    assert.equal(s.iMax, 2);
    const k = lift.powerStats(v, a, 50, 1.1, 1);
    const pk = v.map((x, i) => 50 * (G + 1.1 * a[i]) * (1.1 * x));
    assert.ok(Math.abs(k.mean - pk.reduce((q, x) => q + x, 0) / 4) < 1e-9, '比例尺同時乘在速度與加速度上');
  }],
  ['沒填重量 → 「填這組重量後顯示」；pSys 沒填體重 → 「填體重後顯示」（不是 0 或 NaN）', ({ lift }) => {
    const { raw, res } = run(60, 4);
    const sci = lift.liftScience(res, raw, {});
    const r = sci.reps[0];
    assert.equal(r.pMean.show, false); assert.equal(r.pMean.reason, '填這組重量後顯示'); assert.equal(r.pMean.value, null);
    const s2 = lift.liftScience(res, raw, { loadKg: 100 }).reps[0];
    assert.equal(s2.pSys.show, false); assert.equal(s2.pSys.reason, '填體重後顯示');
    const s3 = lift.liftScience(res, raw, { loadKg: 100, bodyMassKg: 80 }).reps[0];
    assert.equal(s3.pSys.show, true);
  }],
  ['pSys：只有深蹲；數字 = 平均功率 ×（m + 0.9·BM）÷ m，係數改動時照比例變；誤差含 ±0.05·BM', ({ lift }) => {
    const { raw, res } = run(60, 2);
    const s = lift.liftScience(res, raw, { loadKg: 100, bodyMassKg: 80 });
    for (const r of s.reps) {
      assert.ok(Math.abs(r.pSys.value - r.pMean.value * (100 + 0.9 * 80) / 100) < 1e-6 * r.pSys.value);
      assert.ok(r.pSys.err > r.pMean.err * (100 + 0.9 * 80) / 100, '系統功率的 ± 要含體重係數的不確定度');
    }
    const old = lift.LIFT_SCI.sysCoef;
    try {
      lift.LIFT_SCI.sysCoef = 0.8;
      const t = lift.liftScience(res, raw, { loadKg: 100, bodyMassKg: 80 });
      assert.ok(Math.abs(t.reps[0].pSys.value / t.reps[0].pMean.value - (100 + 0.8 * 80) / 100) < 1e-9);
    } finally { lift.LIFT_SCI.sysCoef = old; }
    const dl = powerRaw({ fps: 60, reps: POWER_REPS, seed: 2, exercise: 'deadlift' });
    const dres = computeResults(dl.raw);
    const d = lift.liftScience(dres, dl.raw, { loadKg: 100, bodyMassKg: 80 });
    assert.ok(d.reps.length && d.reps.every(r => r.pSys === null), '硬舉不提供系統功率');
  }],
  ['速度流失：到第幾下第一次超過 10／20／30 %（逐位手算）', ({ lift }) => {
    const reps = [0.80, 0.90, 0.80, 0.74, 0.62, 0.55].map((mv, i) => ({ index: i + 1, mv }));
    const m = lift.vlMarks(reps, [10, 20, 30]);
    // 到那一下為止最快的是第 2 下 0.90：0.80 → 11.1 %、0.74 → 17.8 %、0.62 → 31.1 %、0.55 → 38.9 %
    assert.deepEqual(m, [{ pct: 10, rep: 3 }, { pct: 20, rep: 5 }, { pct: 30, rep: 5 }]);
    assert.deepEqual(lift.vlMarks(reps.slice(0, 2), [10]), [{ pct: 10, rep: null }]);
    // 剛好 10 %、20 %（浮點數算出來是 9.999…、19.999…）也算「超過」
    const edge = [1.0, 0.9, 0.8].map((mv, i) => ({ index: i + 1, mv }));
    assert.deepEqual(lift.vlMarks(edge, [10, 20]), [{ pct: 10, rep: 2 }, { pct: 20, rep: 3 }]);
  }],
  ['動作時間：離心＋底部停頓＋向心，整組加總（逐位手算）', ({ lift }) => {
    const reps = [{ index: 1, duration: 0.8, ecc: { duration: 1.2, pause: 0.3 } }, { index: 2, duration: 1.0, ecc: { duration: 1.1, pause: -0.02 } }, { index: 3, duration: 0.9, ecc: null }];
    const t = lift.tutOf(reps);
    assert.ok(Math.abs(t.per[0].total - 2.3) < 1e-12);
    assert.ok(Math.abs(t.per[1].total - 2.1) < 1e-12, '負的停頓當 0');
    assert.ok(Math.abs(t.per[2].total - 0.9) < 1e-12);
    assert.ok(Math.abs(t.total - 5.3) < 1e-12);
    assert.equal(t.complete, false);
  }],
  ['RIR：四個條件缺一就不給（< 4 下、沒有變慢、R² < 0.7、最快的一下在最後兩下）', ({ lift }) => {
    const mk = (vs) => vs.map((mv, i) => ({ index: i + 1, mv }));
    assert.equal(lift.rirEstimate(mk([0.8, 0.7, 0.6]), 0.3).ok, false);
    assert.equal(lift.rirEstimate(mk([0.6, 0.65, 0.7, 0.75, 0.8]), 0.3).ok, false);
    assert.equal(lift.rirEstimate(mk([0.8, 0.6, 0.79, 0.62, 0.78, 0.6]), 0.3).ok, false);
    const late = Array.from({ length: 60 }, (_, i) => 1.0 - 0.015 * (i + 1)); late[58] = 1.0;   // 直線 R² 仍 ≥ 0.7，但最快的是倒數第二下
    const lr = lift.rirEstimate(mk(late), 0.3);
    assert.equal(lr.ok, false, '最快的一下是倒數第二下');
    assert.match(lr.reason, /最後兩下/);
    const ok = lift.rirEstimate(mk([0.80, 0.76, 0.72, 0.68, 0.64, 0.60]), 0.3);
    assert.equal(ok.ok, true);
    // 直線 v = 0.84 − 0.04·n → 到 0.30 是第 13.5 下 → 13.5 − 6 = 7.5 → 取整數 8
    assert.ok(Math.abs(ok.nFail - 13.5) < 1e-9);
    assert.equal(ok.rir, 8);
    assert.equal(ok.e.value, 8);
    assert.ok(ok.e.err > 0, '± 是算出來的（v1RM 的不確定度 ÷ 斜率）');
    assert.ok(Math.abs(ok.e.err - 0.05 / 0.04) < 1e-6, '殘差是 0 時，± 只剩 σ_v1RM ÷ |b|');
    assert.equal(ok.e.show, true, '誤差 1.25 下 ≤ 外推下數 13.5 的 30 %：顯示（RIR 本身 8 下，相對誤差的規則套在外推下數上）');
    // 已經接近 1RM 速度：RIR 取整數是 0，照樣顯示（不會因為除以 0 被當成估不準）
    const near = lift.rirEstimate(mk([0.50, 0.46, 0.42, 0.38, 0.34, 0.31]), 0.3);
    assert.equal(near.ok, true); assert.equal(near.rir, 0); assert.equal(near.e.show, true, near.e.reason);
    // 外推太遠：誤差超過外推下數的 30 % → 不顯示數字、說明原因
    // 絕對上限：外推下數 21、誤差 5 下（在 30 % 以內，但超過 3 下）→ 不顯示
    const long = lift.rirEstimate(mk([0.50, 0.49, 0.48, 0.47, 0.46, 0.45, 0.44, 0.43]), 0.3, 0.05);
    assert.equal(long.ok, true); assert.ok(long.sd > 3 && long.sd < 0.3 * long.nFail, `sd ${long.sd} nFail ${long.nFail}`);
    assert.equal(long.e.show, false); assert.match(long.e.reason, /超過 3 下/);
    // 使用者改了 1RM 時的速度：外推跟著改
    const v2 = lift.rirEstimate(mk([0.80, 0.76, 0.72, 0.68, 0.64, 0.60]), 0.40, 0.05);
    assert.ok(Math.abs(v2.nFail - 11) < 1e-9);
    const far = lift.rirEstimate(mk([0.42, 0.39, 0.36, 0.33]), 0.3, 0.05);   // 外推下數 5，誤差至少 0.05 ÷ 0.03 ≈ 1.7 下 > 30 %
    assert.equal(far.ok, true); assert.equal(far.e.show, false); assert.match(far.e.reason, /估不準/);
  }],
  ['RIR：合成線性遞減的組加 ±0.03 m/s（高斯）雜訊，給了數字的有 90 % 以上落在真值 ±2 下內', ({ lift }) => {
    const profiles = [{ n: 6, v0: 0.80, b: -0.05 }, { n: 8, v0: 0.84, b: -0.04 }, { n: 5, v0: 0.71, b: -0.06 }];
    const r = rng(2024);
    for (const p of profiles) {
      const nFail = (0.30 - p.v0) / p.b, truth = nFail - p.n;
      let given = 0, within = 0;
      for (let k = 0; k < 400; k++) {
        const reps = Array.from({ length: p.n }, (_, i) => ({ index: i + 1, mv: p.v0 + p.b * (i + 1) + 0.03 * gauss(r) }));
        const e = lift.rirEstimate(reps, 0.30);
        if (!e.ok) continue;
        given++;
        if (Math.abs(e.rir - truth) <= 2) within++;
      }
      assert.ok(given >= 200, `${p.n} 下：條件成立的只有 ${given}/400`);
      assert.ok(within / given >= 0.9, `${p.n} 下（真值 ${truth.toFixed(1)}）：${within}/${given} 在 ±2 下內`);
    }
  }],
  ['1RM 信心帶：兩個重量只給點估計；三個重量以上 ± 是 delta 法算的', ({ lvp }) => {
    const two = lvp.fitLoadVelocity([{ load: 60, v: 0.9 }, { load: 100, v: 0.6 }], 0.3);
    const b2 = lvp.e1rmBand(two, 0.05);
    assert.equal(b2.twoPoint, true);
    const pts = [{ load: 40, v: 1.05 }, { load: 70, v: 0.78 }, { load: 100, v: 0.66 }];
    const fit = lvp.fitLoadVelocity(pts, 0.3);
    const b = lvp.e1rmBand(fit, 0.05);
    // 手算
    const L = [40, 70, 100], V = [1.05, 0.78, 0.66], Lm = 70, n = 3;
    const sxx = L.reduce((s, x) => s + (x - Lm) ** 2, 0);
    const sse = L.reduce((s, x, i) => s + (V[i] - (fit.intercept + fit.slope * x)) ** 2, 0);
    const sd = Math.sqrt((sse / (n - 2)) / fit.slope ** 2 * (1 / n + (fit.e1rm - Lm) ** 2 / sxx) + (0.05 / fit.slope) ** 2);
    assert.ok(sse / (n - 2) > 0.03 ** 2, '這組的殘差大於下限，不用 0.03');
    assert.ok(Math.abs(b.sd - sd) < 1e-9);
    // 95 %：Student t，自由度用 Welch–Satterthwaite（σ_v1RM 當成已知）
    const A = (sse / (n - 2)) / fit.slope ** 2 * (1 / n + (fit.e1rm - Lm) ** 2 / sxx), B = (0.05 / fit.slope) ** 2;
    const df = (A + B) ** 2 / (A * A / (n - 2));
    assert.ok(Math.abs(b.df - df) < 1e-9);
    assert.ok(Math.abs(b.half95 - lvp.tQuantile(0.975, df) * sd) < 1e-9);
    assert.ok(Math.abs(b.lo - (fit.e1rm - b.half95)) < 1e-9);
    // t 分位數的已知值
    for (const [d, q] of [[1, 12.706], [2, 4.303], [4, 2.776], [10, 2.228], [1e9, 1.960]]) assert.ok(Math.abs(lvp.tQuantile(0.975, d) - q) < 0.001, `t(${d})`);
    // 殘差比下限小：用 0.03、自由度無限大（t = 1.96）
    const tight = lvp.e1rmBand(lvp.fitLoadVelocity([{ load: 40, v: 1.0 }, { load: 70, v: 0.805 }, { load: 100, v: 0.61 }], 0.3), 0.05);
    assert.equal(tight.floored, true); assert.ok(Math.abs(tight.sUsed - 0.03) < 1e-12);
    {
      // 用了下限，自由度照樣是 n − 2 的 Welch–Satterthwaite（不是無限大）
      const f = lvp.fitLoadVelocity([{ load: 40, v: 1.0 }, { load: 70, v: 0.805 }, { load: 100, v: 0.61 }], 0.3);
      const Lm = 70, sxx = 1800, A = 0.03 ** 2 / f.slope ** 2 * (1 / 3 + (f.e1rm - Lm) ** 2 / sxx), B = (0.05 / f.slope) ** 2;
      assert.ok(Math.abs(tight.df - (A + B) ** 2 / (A * A)) < 1e-9);
      assert.ok(tight.t > 1.97);
    }
    // 重量跨距不到推估 1RM 的 30 %：narrow
    assert.equal(lvp.e1rmBand(lvp.fitLoadVelocity([{ load: 60, v: 0.86 }, { load: 70, v: 0.80 }, { load: 80, v: 0.73 }], 0.3), 0.05).narrow, true);
  }],
  ['1RM 信心帶的涵蓋率：已知直線＋已知殘差＋個人 v1RM 的差異，每種 1000 組資料，涵蓋真值 ≥ 90 %（規格的上限 98 % 在 3 個重量與 σ_v = 0 時超過：殘差有下限、自由度照 n − 2，帶子偏寬，寫在報告）', ({ lvp }) => {
    const cases = [];
    for (const loads of [[40, 70, 100], [40, 60, 80, 100], [40, 55, 70, 85, 100, 115]]) { cases.push([loads, 0.03, 0.05]); cases.push([loads, 0.03, 0]); }
    cases.push([[40, 70, 100], 0.06, 0.02], [[40, 60, 80, 100], 0.06, 0.02], [[40, 55, 70, 85, 100, 115], 0.06, 0.02]);
    for (const [loads, s, sv] of cases) {
      const r = rng(77 + loads.length);
      let cover = 0, N = 0;
      for (let k = 0; k < 1000; k++) {
        const a = 1.25, b = -0.0065, v1True = 0.30 + sv * gauss(r);
        const truth = (v1True - a) / b;
        const pts = loads.map(L => ({ load: L, v: a + b * L + s * gauss(r) }));
        const fit = lvp.fitLoadVelocity(pts, 0.30);
        if (!fit || fit.invalid) continue;
        const band = lvp.e1rmBand(fit, sv);
        N++;
        if (truth >= band.lo && truth <= band.hi) cover++;
      }
      const c = cover / N;
      assert.ok(N >= 990, `有效的資料組 ${N}`);
      assert.ok(c >= 0.90, `${loads.length} 個重量、殘差 ${s}、σ_v1RM ${sv}：涵蓋率 ${(c * 100).toFixed(1)} %`);
      if (loads.length >= 6 && sv > 0) assert.ok(c <= 0.98, `6 個重量：涵蓋率 ${(c * 100).toFixed(1)} % 不應該超過 98 %`);
    }
  }],
  ['1RM 信心帶：畫面上會顯示的那幾組（跨距 ≥ 30 %、帶子 ≤ 30 %）涵蓋率也 ≥ 85 %（3／4／6 個重量 × 三種情境，每種 2000 組）', ({ lvp }) => {
    for (const loads of [[40, 70, 100], [40, 60, 80, 100], [40, 55, 70, 85, 100, 115]]) for (const [s, sv] of [[0.03, 0.05], [0.045, 0.03], [0.06, 0.02]]) {
      const r = rng(500 + loads.length);
      let shown = 0, cover = 0;
      for (let k = 0; k < 2000; k++) {
        const a = 1.25, b = -0.0065, truth = (0.30 + sv * gauss(r) - a) / b;
        const fit = lvp.fitLoadVelocity(loads.map(L => ({ load: L, v: a + b * L + s * gauss(r) })), 0.30);
        if (!fit || fit.invalid) continue;
        const band = lvp.e1rmBand(fit, sv);
        if (band.narrow || !(band.half95 / band.e1rm <= 0.3)) continue;
        shown++; if (truth >= band.lo && truth <= band.hi) cover++;
      }
      if (shown < 40) continue;   // 幾乎不顯示的情境，比例太少、不判定
      assert.ok(cover / shown >= 0.85, `${loads.length} 個重量、殘差 ${s}、σ_v ${sv}：顯示 ${shown} 組，涵蓋 ${(cover / shown * 100).toFixed(1)} %`);
    }
  }],
  ['liftScience 用使用者改過的 1RM 速度與它的不確定度（保留次數跟著變）', ({ lift }) => {
    const mk = (vs) => vs.map((mv, i) => ({ index: i + 1, mv }));
    const reps = mk([0.80, 0.76, 0.72, 0.68, 0.64, 0.60]).map(r => ({ ...r, iStart: 0, iEnd: 2, duration: 0.8, ecc: null }));
    const res = { ok: true, kind: 'rep', exercise: 'squat', reps, summary: { bestRep: 1, lossFromBestPct: 25, pctOfBest: reps.map(r => r.mv / 0.8 * 100) }, kin: { vy: [0.5, 0.6, 0.5], ay: [0, 0, 0], dt: 1 / 60, fps: 60, win: 15, t: [0, 1 / 60, 2 / 60] }, scaleSource: 'height', hasBar: false, quality: { fps: 60 }, module: { v1rm: 0.30 } };
    const a = lift.liftScience(res, null, {}).set.rir, b = lift.liftScience(res, null, { v1rm: 0.40, v1rmSd: 0.02 }).set.rir;
    assert.ok(Math.abs(a.nFail - 13.5) < 1e-9 && Math.abs(b.nFail - 11) < 1e-9, '1RM 速度 0.40：外推到第 11 下');
    assert.ok(Math.abs(a.sd - 0.05 / 0.04) < 1e-6 && Math.abs(b.sd - 0.02 / 0.04) < 1e-6, '不確定度 0.02：± 跟著變小');
    assert.ok(lift.liftScience(res, null, { v1rmSd: 0 }).set.rir.sd < 1e-9, '不確定度 0 也接受（殘差是 0 時 ± 是 0）');
  }],
  ['CSV：沒有要求運科欄位時和以前逐位相同；要求時多出平均功率等欄；體重欄只在有用到體重（深蹲的系統功率）時才有', ({ lift }) => {
    const raw = synthBarRaw('squat', 60);
    const res = computeResults(raw);
    const before = repsToCsv(res, { loadKg: 100 });
    const sci = lift.liftScience(res, raw, { loadKg: 100, bodyMassKg: 82 });
    const after = repsToCsv(res, { loadKg: 100, science: lift.scienceCsv(sci) });
    assert.notEqual(after, before);
    const head = after.split('\n').find(l => l.startsWith('rep,'));
    assert.ok(head.endsWith(',mean_power_w,mean_power_err_w,system_power_w,system_power_err_w,tut_s,possible_pause,body_mass_kg'), head);
    const row = after.split('\n')[after.split('\n').indexOf(head) + 1].split(',');
    assert.equal(row[row.length - 1], '82');
    assert.equal(repsToCsv(res, { loadKg: 100 }), before);
    const dl = synthBarRaw('deadlift', 60), dres = computeResults(dl);
    const dcsv = lift.scienceCsv(lift.liftScience(dres, dl, { loadKg: 140, bodyMassKg: 82 }));
    assert.ok(!dcsv.header.includes('body_mass_kg') && !dcsv.rows.flat().includes('82'), '硬舉沒有用到體重：不匯出');
    // 畫面上不給數字的（可能含停頓）CSV 也留空
    const { raw: r1, res: s1 } = run(60, 1);
    const sc1 = lift.liftScience(s1, r1, { loadKg: 100 });
    const c1 = lift.scienceCsv(sc1);
    const iFlag = sc1.reps.findIndex(r => r.hold.flag), iOk = sc1.reps.findIndex(r => !r.hold.flag);
    assert.ok(iFlag >= 0 && iOk >= 0);
    assert.equal(c1.rows[iFlag][0], ''); assert.equal(c1.rows[iFlag][1], ''); assert.equal(c1.rows[iFlag][c1.header.indexOf('possible_pause')], 1);
    assert.notEqual(c1.rows[iOk][0], '');
  }],
];

for (const [name, fn] of checks) test(name, () => fn({ lift: LIFT, lvp: LVP }));

test('閘門表：每一項都標了等級；pPeak 隱藏、rir 在表上是估計，由程式依條件降級', () => {
  for (const k of ['pMean', 'pPeak', 'pSys', 'e1rm', 'vl', 'vlMarks', 'rir', 'tut', 'lvQuality']) assert.ok(['measure', 'estimate', 'hidden'].includes(LIFT_GATES[k]), k);
  assert.equal(LIFT_GATES.pPeak, 'hidden');
  assert.equal(LIFT_GATES.vl, 'measure');
  assert.equal(LIFT_GATES.tut, 'measure');
});

test('奧舉、沒有逐下數據時不給（不會丟錯）', () => {
  assert.equal(LIFT.liftScience({ ok: true, kind: 'olympic', reps: [] }, null, {}).ok, false);
  assert.equal(LIFT.liftScience({ ok: false }, null, {}).ok, false);
});

test('沒有追蹤槓片（用身高估計的速度）時，功率不給並說明原因', () => {
  const { raw } = run(60, 1);
  const res = computeResults(raw);
  const fake = { ...res, scaleSource: 'height', hasBar: false };
  const s = LIFT.liftScience(fake, raw, { loadKg: 100 });
  assert.equal(s.reps[0].pMean.show, false);
  assert.match(s.reps[0].pMean.reason, /追蹤槓片/);
});

test('只量不當通過條件：從頭到尾（含既有的逐下切分）和向心期手算真值的差（寫進 TEST_REPORT）', () => {
  const rows = [];
  for (const fps of [30, 60]) {
    const errs = [], cover = [];
    for (let seed = 1; seed <= 20; seed++) {
      const { raw, res, truth } = run(fps, seed);
      const sci = LIFT.liftScience(res, raw, { loadKg: 100 });
      sci.reps.forEach((r, i) => { errs.push(r.pMean.value / truth[i].pMean - 1); });
      if (fps === 60) sci.reps.forEach((r, i) => cover.push(Math.abs(r.pPeak.value - truth[i].pPeak) <= r.pPeak.err));
    }
    const s = errs.map(e => e * 100).sort((a, b) => a - b);
    rows.push(`${fps} fps：pMean 對向心期真值 中位數 ${s[s.length >> 1].toFixed(1)} %，最小 ${s[0].toFixed(1)} %，最大 ${s[s.length - 1].toFixed(1)} %${cover.length ? `；pPeak 的 ±1σ 涵蓋真值 ${(cover.filter(Boolean).length / cover.length * 100).toFixed(0)} %` : ''}`);
  }
  // pPeak 的限制（閘門關著的原因）：雜訊與加速度轉角的銳利度
  for (const px of [0, 0.5, 1]) for (const a1 of [2, 3, 4, 6]) {
    const reps = POWER_REPS.map(r => ({ ...r, a1 }));
    const errs = [];
    let cover = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const { raw, truth } = powerRaw({ fps: 60, reps, seed, noisePx: px });
      const res = computeResults(raw);
      const sci = LIFT.liftScience(res, raw, { loadKg: 100 });
      sci.reps.forEach((r, i) => { const p = r.pPeakRaw; errs.push(p.value / truth[i].pPeak - 1); if (Math.abs(p.value - truth[i].pPeak) <= p.err) cover++; });
    }
    const e = errs.map(x => x * 100).sort((x, y) => x - y);
    rows.push(`pPeak 60 fps ${px} px a₁ ${a1}：${e[0].toFixed(1)} … ${e[e.length - 1].toFixed(1)} %，±1σ 涵蓋 ${(cover / errs.length * 100).toFixed(0)} %`);
  }
  console.log(rows.join('\n'));
});

// ---------- 故意改壞：每一處都要讓上面至少一項檢查失敗 ----------
function mutate(file, pairs, dir, k) {
  let src = fs.readFileSync(path.join(CORE, file), 'utf8');
  for (const [from, to] of pairs) { assert.ok(src.includes(from), `找不到要改壞的地方（${file}）：${from.slice(0, 60)}`); src = src.replace(from, to); }
  src = src.replace(/from '(\.{1,2}\/[^']+)'/g, (_, p) => `from '${pathToFileURL(path.resolve(CORE, p)).href}'`);
  const f = path.join(dir, `${file.replace('.js', '')}-${k}.mjs`);
  fs.writeFileSync(f, src);
  return import(pathToFileURL(f).href);
}
const MUTANTS = [
  ['lift-science.js', '功率少了重力', [['const p = m * (G + k * a[i]) * (k * v[i]);', 'const p = m * (k * a[i]) * (k * v[i]);']]],
  ['lift-science.js', '平均功率除錯分母', [['return { mean: v.length ? sum / v.length : NaN,', 'return { mean: v.length ? sum / (v.length + 3) : NaN,']]],
  ['lift-science.js', '比例尺只乘一次', [['const p = m * (G + k * a[i]) * (k * v[i]);', 'const p = m * (G + a[i]) * (k * v[i]);']]],
  ['lift-science.js', '峰值門檻改成 30 格', [['peakMinFps: 59,', 'peakMinFps: 29,']]],
  ['lift-science.js', '比例尺的不確定度沒有用槓片直徑換算', [['const ksSd = P.plateSdM / plateM;', 'const ksSd = P.plateSdM;']]],
  ['lift-science.js', '系統功率的係數寫死', [['powerStats(v, a, m + c * b, ks, kv).mean', 'powerStats(v, a, m + 0.9 * b, ks, kv).mean']]],
  ['lift-science.js', '系統功率不看體重有沒有填（沒填時當 0 kg）', [['pSys = est(load && bm ? ps.value : NaN', 'pSys = est(load ? ps.value : NaN'], ["bm: { value: bm, sd: P.bmSdKg, unit: 'kg', label: '體重', digits: 1 }", "bm: { value: bm ?? 0, sd: P.bmSdKg, unit: 'kg', label: '體重', digits: 1 }"]]],
  ['lift-science.js', '速度流失沒有用到那一下為止最快的', [['if (v > best) best = v;', 'if (best < 0) best = v;']]],
  ['lift-science.js', '停頓是負的也照加', [['pause: r.ecc ? Math.max(0, r.ecc.pause) : null, con: r.duration, total: (r.ecc ? r.ecc.duration + Math.max(0, r.ecc.pause) : 0)', 'pause: r.ecc ? r.ecc.pause : null, con: r.duration, total: (r.ecc ? r.ecc.duration + r.ecc.pause : 0)']]],
  ['lift-science.js', 'RIR 不檢查 R²', [['if (!(fit.r2 >= P.rirMinR2))', 'if (false)']]],
  ['lift-science.js', 'RIR 不檢查最快的一下在哪裡', [['if (iBest >= n - P.rirLastTwo)', 'if (false)']]],
  ['lift-science.js', 'RIR 外推下數沒減已做下數', [['const raw = nFail - n;', 'const raw = nFail;']]],
  ['lift-science.js', 'RIR 的 ± 少了 v1RM 的不確定度', [['+ (v1rmSd / fit.b) ** 2);', ');']]],
  ['lift-science.js', 'RIR 外推太遠也顯示', [['  e.show = !tooWide;\n', '  e.show = true;\n']]],
  ['lvp.js', '1RM 信心帶沒有乘 t', [['const half95 = t * sd;', 'const half95 = sd;']]],
  ['lvp.js', '1RM 信心帶用 1.96（不用 t）', [['const t = tQuantile(0.975, df);', 'const t = 1.96;']]],
  ['lvp.js', '殘差沒有下限', [['const floored = s2raw < LV_RESID_FLOOR ** 2;', 'const floored = false;']]],
  ['lift-science.js', '不用使用者改過的 1RM 速度', [['const v1rm = Number(input.v1rm) > 0 ? Number(input.v1rm) : res.module?.v1rm;', 'const v1rm = res.module?.v1rm;']]],
  ['lift-science.js', '不用使用者改過的不確定度', [["const v1rmSd = Number(input.v1rmSd) >= 0 && input.v1rmSd !== '' && input.v1rmSd != null ? Number(input.v1rmSd) : P.v1rmSd;", 'const v1rmSd = P.v1rmSd;']]],
  ['lvp.js', '用了下限時自由度當成無限大', [['const df = !(A > 0) ? Infinity', 'const df = floored || !(A > 0) ? Infinity']]],
  ['lvp.js', '跨距不檢查', [['narrow: !(fit.span >= LV_MIN_SPAN)', 'narrow: false']]],
  ['lift-science.js', '停頓偵測的門檻改成 0.5 秒', [['holdInnerSec: 0.08,', 'holdInnerSec: 0.5,']]],
  ['lift-science.js', '停頓偵測把頭尾的收尾也算進去', [['  let a = rep.iStart; while (a <= rep.iEnd && k.vy[a] < P.holdVThr) a++;\n  let b = rep.iEnd; while (b >= a && k.vy[b] < P.holdVThr) b--;\n', '  const a = rep.iStart, b = rep.iEnd;\n']]],
  ['lift-science.js', '可能含停頓也給功率', [['if (!e || !hold.flag ||', 'if (true ||']]],
  ['lift-science.js', '可能含停頓也給 RIR', [['if (rir?.ok && holdReps.length)', 'if (false)']]],
  ['lift-science.js', 'RIR 沒有絕對上限', [['|| !(sd <= P.rirMaxSd);', ';']]],
  ['lift-science.js', 'pPeak 的雜訊與平滑兩項沒有合併', [['const extra = fin(sigA) && load ? [load * Math.hypot(vp * sigA, (G + ap) * sigV), smoothSens] : [NaN];', 'const extra = fin(sigA) && load ? [0, 0] : [NaN];']]],
  ['lift-science.js', '速度的追蹤誤差改成 1 %', [['velRelSd: 0.04,', 'velRelSd: 0.01,']]],
  ['lift-science.js', 'CSV 不看能不能顯示', [["const f = (e, d = 0) => (e && e.show && e.level !== 'hidden'", "const f = (e, d = 0) => (e && e.level !== 'hidden'"]]],
  ['lift-science.js', '硬舉也匯出體重', [["...(hasSys ? ['body_mass_kg'] : [])];", "'body_mass_kg'];"], ["...(hasSys ? [sci.bodyMassKg != null ? String(sci.bodyMassKg) : ''] : [])]);", "sci.bodyMassKg != null ? String(sci.bodyMassKg) : '']);"]]],
  ['lift-science.js', '速度流失剛好在門檻上不算', [['if (best > 0 && (best - v) / best * 100 >= pct - 1e-9)', 'if (best > 0 && (best - v) / best * 100 > pct)']]],
  ['lvp.js', '1RM 信心帶少了 v1RM 的不確定度', [['B = (sv / b) ** 2;', 'B = 0;']]],
  ['lvp.js', '殘差變異數用 n 當自由度', [['const s2raw = sse / (n - 2);', 'const s2raw = sse / n;']]],
  ['lvp.js', '兩個重量也給信心帶', [['if (n < 3) return { twoPoint: true, e1rm: fit.e1rm, n };', 'if (n < 2) return { twoPoint: true, e1rm: fit.e1rm, n };']]],
];
test(`故意改壞 lift-science.js、lvp.js 的公式（${MUTANTS.length} 處），檢查都會抓到`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-sci-mut-'));
  try {
    for (const [k, [file, name, pairs]] of MUTANTS.entries()) {
      const mod = await mutate(file, pairs, dir, k);
      const mods = { lift: file === 'lift-science.js' ? mod : LIFT, lvp: file === 'lvp.js' ? mod : LVP };
      const failed = [];
      for (const [cname, fn] of checks) { try { fn(mods); } catch { failed.push(cname); } }
      assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
