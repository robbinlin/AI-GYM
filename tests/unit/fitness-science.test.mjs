// 伏地挺身的運科數據（docs/SPORTS_SCIENCE_SPEC.md B.7、A.5、D.1）：合成真值測試＋「故意改壞會被抓到」。
// 伏地挺身是「只給數字」：這裡也檢查結果裡沒有任何有效／無效的判定被帶進新數據。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as FS from '../../js/sports/fitness/science.js';
import { SCIENCE_GATES } from '../../js/sports/fitness/science-gates.js';
import { synthPushup } from '../../js/sports/fitness/synth.js';
import { analyzePushup } from '../../js/sports/fitness/pushup.js';
import { applyEdits, emptyEdits } from '../../js/sports/fitness/edit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/fitness');
const memo = new Map();
function pushRun(o, opts = {}) {
  const k = JSON.stringify([o, opts]);
  if (!memo.has(k)) { const s = synthPushup(o); const auto = analyzePushup(s.frames, { width: s.width, height: s.height, ...opts }); memo.set(k, { s, view: applyEdits(auto, emptyEdits()) }); }
  return memo.get(k);
}
// 越做越慢：下降與推起同時乘上 f（形狀不變，偵測的起訖點落在同樣的比例上，所以疲勞指數的真值可以手算）
const slowing = (n, k = 0.06) => Array.from({ length: n }, (_, i) => ({ down: 0.8 * (1 + k * i), up: 0.7 * (1 + k * i), hold: 0.4 }));
const fakeView = (reps, o = {}) => ({ test: 'pushup', conf: 'high', mode: 'elbow', quality: { fps: 30, view: { level: 'good', yawDeg: 5, side: 'L' } }, reps, ...o });
const rep = (i, tStart, tPeak, tUp, extra = {}) => ({ index: i, tStart, tPeak, tUp, tEnd: tUp + 0.1, inWindow: true, valid: null, values: { bottom: 85, top: 170 }, ...extra });

const checks = [
  ['節奏：下數 ÷（最後推起 − 第一次下降）× 60，和既有的 summary.tempo 相同', ({ fs: m }) => {
    for (const fps of [30, 60]) {
      const { s, view } = pushRun({ fps });
      const sci = m.pushupScience(view, s.frames, { fps });
      assert.equal(sci.cadence.level, 'measure');
      assert.ok(Math.abs(sci.cadence.value - view.summary.tempo) < 0.06, `${sci.cadence.value} vs ${view.summary.tempo}`);
      // 手算：每一下 0.8 + 0.7 + 0.4 = 1.9 秒的週期，10 下
      const rt = m.repTimes(view);
      assert.ok(Math.abs(sci.cadence.value - 10 / (rt[9].tUp - rt[0].tStart) * 60) < 1e-9);
      assert.ok(Math.abs(sci.cadence.value - 60 / 1.9) < 0.08 * 60 / 1.9, '大約每 1.9 秒一下');
    }
  }],
  ['每 15 秒一段：依推起的時刻分段，最後一段不滿 15 秒時用實際長度換算（逐位手算）', ({ fs: m }) => {
    const reps = Array.from({ length: 12 }, (_, i) => ({ tStart: 2 * i, tUp: 2 * i + 1.5 }));
    const b = m.cadenceBins(reps, 15);
    // 推起：1.5, 3.5, …, 23.5；t0 = 0；第一段 [0,15) 有 1.5…13.5 共 7 下；第二段 [15, 23.5] 有 15.5…23.5 共 5 下
    assert.equal(b.length, 2);
    assert.equal(b[0].count, 7); assert.equal(b[1].count, 5);
    assert.ok(Math.abs(b[0].perMin - 28) < 1e-9);
    assert.ok(Math.abs(b[1].perMin - 5 / 8.5 * 60) < 1e-9);
    assert.equal(b[1].partial, true);
  }],
  ['疲勞指數：（最後 3 下 − 最前 3 下）÷ 最前 3 下（手算）；少於 8 下不顯示', ({ fs: m }) => {
    assert.ok(Math.abs(m.fatigueIndex([1, 1, 1, 1.1, 1.2, 1.3, 1.3, 1.3]) - 0.3) < 1e-12);
    const short = m.pushupScience(fakeView(Array.from({ length: 7 }, (_, i) => rep(i + 1, 2 * i, 2 * i + 0.8, 2 * i + 1.5))), [], { fps: 30 });
    assert.equal(short.fatigue.show, false);
    assert.match(short.fatigue.reason, /至少要 8 下/);
  }],
  ['疲勞指數：合成遞減節奏（每下慢 6 %）走完整條流程，和手算的真值差在 2 個 ± 內；± 由每一下 起訖各 ±1 格傳遞', ({ fs: m }) => {
    for (const fps of [30, 60]) {
      const { s, view } = pushRun({ fps, reps: slowing(12) });
      const sci = m.pushupScience(view, s.frames, { fps });
      const f = (i) => 1 + 0.06 * i, truth = ((f(9) + f(10) + f(11)) / 3 - (f(0) + f(1) + f(2)) / 3) / ((f(0) + f(1) + f(2)) / 3) * 100;
      assert.equal(sci.fatigue.level, 'estimate');
      assert.ok(sci.fatigue.show, sci.fatigue.reason);
      assert.ok(Math.abs(sci.fatigue.value - truth) <= 2 * sci.fatigue.err, `${fps} fps：${sci.fatigue.value.toFixed(1)} ± ${sci.fatigue.err.toFixed(1)}，真值 ${truth.toFixed(1)}`);
      const durs = m.repTimes(view).map(r => r.dur);
      // ± 的手算：F = B/A − 1，A、B 各是 3 下的平均（每一下的起訖各 ± dt，時間長度 ± dt·√2）→ σ_F = √((σ_B/A)² + (B·σ_A/A²)²)，σ_A = σ_B = dt·√2/√3
      const A = durs.slice(0, 3).reduce((a, b) => a + b, 0) / 3, B = durs.slice(-3).reduce((a, b) => a + b, 0) / 3, sd = (1 / fps) * Math.SQRT2 / Math.sqrt(3);
      const hand = Math.hypot(sd / A, B * sd / (A * A)) * 100;
      assert.ok(Math.abs(sci.fatigue.err - hand) < 1e-4, `${sci.fatigue.err} vs ${hand}`);
      assert.ok(sci.halfRatio.value < 1, '後半段比較慢');
    }
  }],
  ['疲勞指數在 0 附近（節奏穩定的組）照樣顯示：用絕對誤差（± ≤ 10 個百分點），不會出現「±Infinity %」', ({ fs: m }) => {
    for (const fps of [30, 60]) {
      const { s, view } = pushRun({ fps });   // 10 下、每一下一樣快
      const sci = m.pushupScience(view, s.frames, { fps });
      assert.equal(sci.fatigue.show, true, sci.fatigue.reason);
      assert.ok(Math.abs(sci.fatigue.value) < 5, `${sci.fatigue.value}`);
      assert.ok(sci.fatigue.err <= 10 && sci.fatigue.err > 0);
      assert.ok(!/Infinity/.test(JSON.stringify(sci.fatigue)));
    }
    // 每秒 5 格、每一下 0.5 秒：± 超過 10 個百分點 → 不顯示，原因寫百分點
    const v = fakeView(Array.from({ length: 8 }, (_, i) => rep(i + 1, i, i + 0.25, i + 0.5)), { quality: { fps: 5, view: { level: 'good', yawDeg: 5, side: 'L' } } });
    const wide = m.pushupScience(v, [], { fps: 5 });
    assert.equal(wide.fatigue.show, false); assert.match(wide.fatigue.reason, /個百分點/);
  }],
  ['最長停頓：相鄰兩下之間停在撐直位置的最長時間', ({ fs: m }) => {
    const v = fakeView([rep(1, 0, 0.8, 1.5), rep(2, 2.0, 2.8, 3.5), rep(3, 6.0, 6.8, 7.5), rep(4, 8.0, 8.8, 9.5)]);
    const sci = m.pushupScience(v, [], { fps: 30 });
    assert.ok(Math.abs(sci.pause.value - 2.5) < 1e-12);
    assert.equal(sci.pauseAfter, 2);
    assert.equal(sci.pause.level, 'measure');
  }],
  ['手肘角度範圍：側面拍時是估計 ±（由這支影片的手肘角抖動算出）；斜拍（> 40°）與肩高模式不顯示', ({ fs: m }) => {
    const { s, view } = pushRun({ fps: 30 });
    const sci = m.pushupScience(view, s.frames, { fps: 30 });
    assert.equal(sci.rom.level, 'estimate');
    assert.ok(Math.abs(sci.rom.value - (172 - 85)) <= 8, `${sci.rom.value}`);
    assert.ok(sci.rom.err > 0 && Number.isFinite(sci.rom.err));
    assert.ok(Math.abs(sci.rom.err / (Math.SQRT2 * sci.rom.inputs.sd.value) - 1) < 1e-5, '最低與最高各一份手肘角的抖動');
    const noisy = pushRun({ fps: 30, noise: 0.012, seed: 5 });
    const sn = m.pushupScience(noisy.view, noisy.s.frames, { fps: 30 });
    assert.ok(sn.rom.err > sci.rom.err, '抖動大的影片 ± 比較大');
    const ob = m.pushupScience({ ...view, quality: { ...view.quality, view: { ...view.quality.view, yawDeg: 45 } } }, s.frames, { fps: 30 });
    assert.equal(ob.rom.level, 'hidden');
    const sh = m.pushupScience({ ...view, mode: 'shoulder' }, s.frames, { fps: 30 });
    assert.equal(sh.rom.level, 'hidden');
    // 抖動量不出來（沒有影格）：不叫使用者去「填」什麼
    const nf = m.pushupScience(view, [], { fps: 30 });
    assert.equal(nf.rom.show, false); assert.ok(!/^填/.test(nf.rom.reason), nf.rom.reason);
  }],
  ['機械功：隱藏（程式與測試保留）；公式 0.7 × 體重 × g × 肩部位移 × 下數', ({ fs: m }) => {
    assert.ok(Math.abs(m.pushupWork({ bm: 70, dropM: 0.3, reps: 10 }) - 0.7 * 70 * 9.81 * 0.3 * 10) < 1e-9);
    const { s, view } = pushRun({ fps: 30 });
    const sci = m.pushupScience(view, s.frames, { fps: 30, bodyMassKg: 70, shoulderDropM: 0.3 });
    assert.equal(sci.work.level, 'hidden'); assert.equal(sci.work.show, false);
  }],
  ['節奏條：每一下一格，寬度比例＝這一下的時間 ÷ 全部的時間；手動新增的那一下沒有時間長度、不畫', ({ fs: m }) => {
    const v = fakeView([rep(1, 0, 0.8, 1.5), rep(2, 2.0, 3.0, 4.0), { index: 3, tStart: 5, tPeak: 5, tUp: 5, added: true, inWindow: true }]);
    const c = m.rhythmCells(v);
    assert.equal(c.length, 2);
    assert.ok(Math.abs(c[0].frac - 1.5 / 3.5) < 1e-12 && Math.abs(c[1].frac - 2 / 3.5) < 1e-12);
    assert.ok(Math.abs(c[0].downFrac - 0.8 / 1.5) < 1e-12);
  }],
  ['回放的計數：推起的時刻過了才算一下；計時模式給 60 秒窗剩下的秒數', ({ fs: m }) => {
    const v = fakeView([rep(1, 0, 0.8, 1.5), rep(2, 2.0, 2.8, 3.5)], { timing: { tStart: 0, tStop: 60 } });
    assert.deepEqual(m.playbackCount(v, 1.4), { done: 0, total: 2, left: 58.6 });
    assert.equal(m.playbackCount(v, 1.5).done, 1);
    assert.equal(m.playbackCount(v, 70).left, 0);
    assert.equal(m.playbackCount({ ...v, timing: null }, 1).left, null);
  }],
];

for (const [name, fn] of checks) test(name, () => fn({ fs: FS }));

test('閘門表：機械功隱藏，疲勞與角度範圍是估計，其餘量測', () => {
  const g = SCIENCE_GATES.pushup;
  assert.equal(g.work, 'hidden');
  assert.equal(g.fatigue, 'estimate'); assert.equal(g.rom, 'estimate');
  for (const k of ['cadence', 'cadence15', 'repDur', 'pause']) assert.equal(g[k], 'measure');
});

test('只給數字：新數據裡沒有有效／無效的判定', () => {
  const { s, view } = pushRun({ fps: 30 });
  const sci = FS.pushupScience(view, s.frames, { fps: 30 });
  const text = JSON.stringify(sci);
  assert.ok(!/"valid"/.test(text) && !/有效|無效/.test(text));
});

// ---------- 故意改壞 ----------
function mutate(pairs, dir, k) {
  let src = fs.readFileSync(path.join(DIR, 'science.js'), 'utf8');
  for (const [from, to] of pairs) { assert.ok(src.includes(from), `找不到要改壞的地方：${from.slice(0, 60)}`); src = src.replace(from, to); }
  src = src.replace(/from '(\.{1,2}\/[^']+)'/g, (_, p) => `from '${pathToFileURL(path.resolve(DIR, p)).href}'`);
  const f = path.join(dir, `science-${k}.mjs`);
  fs.writeFileSync(f, src);
  return import(pathToFileURL(f).href);
}
const MUTANTS = [
  ['節奏少乘 60', [['est(isNum(span) && span > 0 ? n / span * 60 : NaN', 'est(isNum(span) && span > 0 ? n / span : NaN']]],
  ['分段用下降的時刻', [['const k = Math.min(n - 1, Math.floor((r.tUp - t0) / binSec));', 'const k = Math.min(n - 1, Math.floor((r.tStart - t0) / binSec));']]],
  ['最後一段也當滿 15 秒', [['b.perMin = len > 0.5 ? b.count / len * 60 : null;', 'b.perMin = b.count / binSec * 60;']]],
  ['疲勞指數沒除最前 3 下', [['return (b - a) / a;', 'return b - a;']]],
  ['疲勞指數用相對誤差（0 附近就估不準）', [['      out.fatigue.show = !tooWide;\n', '      out.fatigue.show = !tooWide && Math.abs(out.fatigue.err / out.fatigue.value) <= 0.3;\n']]],
  ['疲勞指數的絕對上限改成 50 個百分點', [['fatigueMaxErrPp: 10,', 'fatigueMaxErrPp: 50,']]],
  ['角度範圍的抖動量不出來時叫人去填', [['      missing: [],   // 抖動量不出來', '      // 抖動量不出來']]],
  ['疲勞指數的門檻改成 6 下', [['fatigueMinReps: 8,', 'fatigueMinReps: 6,']]],
  ['停頓取成最短', [['if (!(p <= pause)) { pause = p;', 'if (!(p >= pause)) { pause = p;']]],
  ['斜拍也給角度範圍', [['const oblique = !vw || vw.yawDeg > FIT_SCI.yawMax || view.mode === \'shoulder\';', 'const oblique = !vw || view.mode === \'shoulder\';']]],
  ['角度範圍的 ± 少了一邊', [['bottom: { value: 0, sd: sa ?? NaN } });', 'bottom: { value: 0, sd: 0 } });']]],
  ['節奏條的寬度沒正規化', [['frac: total > 0 ? r.dur / total : 0,', 'frac: r.dur,']]],
  ['推起前就算一下', [['const done = reps.filter(r => t >= r.tUp).length;', 'const done = reps.filter(r => t >= r.tStart).length;']]],
  ['機械功打開（不經過閘門表）', [["out.work = gated(g, 'work', est(bm && isNum(o.shoulderDropM) ? pushupWork({ bm, dropM: o.shoulderDropM, reps: n }) : NaN, NaN, { level: 'hidden',", "out.work = ((x) => x)(est(bm && isNum(o.shoulderDropM) ? pushupWork({ bm, dropM: o.shoulderDropM, reps: n }) : NaN, 1, { level: 'estimate',"]]],
];
test(`故意改壞 fitness/science.js 的公式（${MUTANTS.length} 處），檢查都會抓到`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-sci-mut-'));
  try {
    for (const [k, [name, pairs]] of MUTANTS.entries()) {
      const mod = await mutate(pairs, dir, k);
      const failed = [];
      for (const [cname, fn] of checks) { try { fn({ fs: mod }); } catch { failed.push(cname); } }
      assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
