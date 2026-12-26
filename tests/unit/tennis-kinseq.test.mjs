// 網球的運科估計（docs/SPORTS_SCIENCE_SPEC.md A.2、B.3；js/sports/tennis/science.js）。
// 真值：tests/unit/shared-synth.mjs 的 synthSwing（各段峰值的時刻與大小是給定的），包成網球的 raw（MediaPipe 的 y 朝下、以髖為原點），
// 經過網球的整套分析（analyzeTennis：30 fps 的序列、找揮拍、拍型）之後，再由 tennisScience 從原始影格算動力鏈。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSwing } from './shared-synth.mjs';
import { analyzeTennis } from '../../js/sports/tennis/session.js';
import { demoTennisRaw, makeTennisRaw } from '../../js/sports/tennis/demo.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as SCI0 from '../../js/sports/tennis/science.js';
import { TENNIS_GATES } from '../../js/sports/tennis/gates.js';
import { gateOf, fmtEst } from '../../js/sports/shared/estimate.js';
import { kinematicSequence } from '../../js/sports/shared/kinseq.js';

const ORDER = ['pelvis', 'trunk', 'arm', 'hand'];
const TRUE_T = { pelvis: 1.0, trunk: 1.04, arm: 1.08, hand: 1.12 };
/** synthSwing → 網球的 raw：世界座標改成 MediaPipe 的慣例（y 朝下、z 反號、以髖中點為原點），畫面座標用簡單的正交投影。 */
function tennisRaw({ fps, noise = 0, seed = 3, times = TRUE_T, v = 16, hand = 'R' }) {
  const S = synthSwing({ fps, dur: 2.0, noise, seed, hand, pelvis: { t: times.pelvis }, trunk: { t: times.trunk }, arm: { t: times.arm }, hand: { t: times.hand, v } });
  const frames = S.frames.map(f => {
    const w = f.world, hc = [(w[23][0] + w[24][0]) / 2, (w[23][1] + w[24][1]) / 2, (w[23][2] + w[24][2]) / 2];
    const world = w.map(p => [p[0] - hc[0], -(p[1] - hc[1]), -(p[2] - hc[2])]);
    const lm = w.map(p => [360 + p[0] * 300, 1100 - p[1] * 300, -p[2], 1]);
    return { t: f.t, tv: f.t, lm, world };
  });
  return { raw: { sport: 'tennis', source: 'test', width: 720, height: 1280, fps, frames, timing: {}, settings: { hand } }, S };
}
const STATURE = 0.42 + 0.45 + 0.5 + 0.25 * 1.55;   // synthSwing 的骨架：小腿 0.42、大腿 0.45、軀幹 0.50、肩到鼻子 0.25

const CHECKS = [
  ['閘門表：動力鏈與手速是估計、擊球密度是量測、峰值角速度隱藏；不認得的鍵一律隱藏', (SCI) => {
  assert.equal(gateOf(TENNIS_GATES, 'seqOrder'), 'estimate');
  assert.equal(gateOf(TENNIS_GATES, 'seqGap'), 'estimate');
  assert.equal(gateOf(TENNIS_GATES, 'handSpeed'), 'estimate');
  assert.equal(gateOf(TENNIS_GATES, 'strokeRate'), 'measure');
  assert.equal(gateOf(TENNIS_GATES, 'consist'), 'estimate');
  assert.equal(gateOf(TENNIS_GATES, 'segPeakOmega'), 'hidden');
  assert.equal(gateOf(TENNIS_GATES, 'xStretch'), 'hidden');
  assert.ok(Object.isFrozen(TENNIS_GATES));
  }],

  ['120／240 fps 的網球 raw：經過網球分析後，順序全對、由近到遠、峰值與間隔誤差 ≤ 1 格', (SCI) => {
  for (const [fps, noise] of [[120, 0.002], [240, 0.001]]) for (let seed = 1; seed <= 5; seed++) {
    const { raw } = tennisRaw({ fps, noise, seed });
    const res = analyzeTennis(raw, { hand: 'R' });
    assert.ok(res.ok && res.strokes.length === 1, `fps=${fps} 找到 ${res.strokes.length} 拍`);
    const sci = SCI.tennisScience(raw, res, { heightM: STATURE });
    assert.ok(Math.abs(sci.fps - fps) < 0.5, `fps ${sci.fps}`);
    const k = sci.strokes[0].kin;
    assert.equal(k.resolvable, true, k.reason);
    assert.deepEqual(k.order, ORDER, `fps=${fps} seed=${seed}`);
    assert.equal(k.proximalToDistal, true);
    for (const p of k.peaks) assert.ok(Math.abs(p.t - TRUE_T[p.seg]) * fps <= 1, `${fps} ${p.seg} 差 ${((p.t - TRUE_T[p.seg]) * fps).toFixed(2)} 格`);
    k.gaps.forEach((g, i) => { const tg = (TRUE_T[ORDER[i + 1]] - TRUE_T[ORDER[i]]) * 1000; assert.ok(Math.abs(g.ms - tg) <= 1000 / fps, `${g.a}→${g.b} ${g.ms.toFixed(1)} vs ${tg}`); });
    // 時間窗包住四段的峰值，而且從擊球前開始（不含收拍）
    const w = sci.strokes[0].window;
    assert.ok(w.t0 < TRUE_T.pelvis && w.t1 >= TRUE_T.hand && w.t1 < TRUE_T.hand + 0.1, JSON.stringify(w));
  }
  }],

  ['60 fps 與網球的示範資料（30 fps）：回報「幀率不足」，不給順序；手速也不給數字', (SCI) => {
  const { raw } = tennisRaw({ fps: 60, noise: 0.002 });
  const res = analyzeTennis(raw, { hand: 'R' });
  const sci = SCI.tennisScience(raw, res, { heightM: 1.7 });
  const k = sci.strokes[0].kin;
  assert.equal(k.resolvable, false); assert.equal(k.order, null); assert.equal(k.gaps, null);
  assert.match(k.reason, /幀率不足/);
  assert.equal(sci.strokes[0].handSpeed.show, true, '60 fps 手速可以給');
  const demo = demoTennisRaw(), dres = analyzeTennis(demo);
  const ds = SCI.tennisScience(demo, dres, { heightM: 1.7 });
  assert.equal(ds.strokes.length, dres.strokes.length);
  for (const s of ds.strokes) { assert.equal(s.kin.resolvable, false); assert.match(s.kin.reason, /幀率不足/); assert.equal(s.handSpeed.show, false); assert.match(s.handSpeed.reason, /幀率不足/); }
  }],

  ['手的峰值速度：120 fps 誤差 ≤ 10 %；± 是誤差傳遞算的（隨輸入改變）；沒填身高 →「填身高後顯示」，不是 0 或 NaN', (SCI) => {
  for (const v of [12, 18]) {
    const { raw } = tennisRaw({ fps: 120, noise: 0.002, v });
    const res = analyzeTennis(raw, { hand: 'R' });
    const sci = SCI.tennisScience(raw, res, { heightM: STATURE });
    assert.ok(Math.abs(sci.stature - STATURE) < 0.01, `模型身高 ${sci.stature}`);
    const e = sci.strokes[0].handSpeed;
    assert.equal(e.show, true, e.reason);
    assert.ok(Math.abs(e.value - v) / v <= 0.10, `手速 ${e.value} vs ${v}`);
    // ± ＝ √((0.10)² + (0.05)² + (0.01/H)²) × 值（一階誤差傳遞）
    const rel = Math.sqrt(0.10 ** 2 + 0.05 ** 2 + (0.01 / STATURE) ** 2);   // 規格 B.3 的誤差模型（寫死，不從模組的常數算）
    assert.ok(Math.abs(e.err - e.value * rel) < 1e-4 * e.value, `${e.err} vs ${e.value * rel}`);
    assert.match(fmtEst(e, { unit: 'm/s', digits: 1 }), /± .*（估計）/);
    // 身高加倍 → 手速加倍
    const e2 = SCI.tennisScience(raw, res, { heightM: STATURE * 2 }).strokes[0].handSpeed;
    assert.ok(Math.abs(e2.value - 2 * e.value) < 1e-6 * e.value);
    const none = SCI.tennisScience(raw, res, {}).strokes[0].handSpeed;
    assert.equal(none.show, false); assert.equal(none.value, null); assert.equal(none.reason, '填身高後顯示');
  }
  assert.match(SCI.HAND_TITLE, /不是拍頭／桿頭速度/);
  }],

  ['手速的幀率門檻（60 fps）：30 fps 的中央差分把 16 m/s 的峰值壓低超過 15 %（所以 30 fps 不給數字）', (SCI) => {
  const lows = [];
  for (let seed = 1; seed <= 4; seed++) {
    const S = synthSwing({ fps: 30, dur: 2, seed, pelvis: { t: 1.0 }, trunk: { t: 1.04 }, arm: { t: 1.08 }, hand: { t: 1.12 + seed / 120, v: 16 } });
    const r = kinematicSequence(S.frames, { fps: 30 });
    lows.push(1 - r.peaks.find(p => p.seg === 'hand').value / 16);
  }
  assert.ok(Math.min(...lows) > 0.15, `30 fps 壓低 ${lows.map(x => (x * 100).toFixed(0) + '%').join('、')}`);
  const S60 = synthSwing({ fps: 60, dur: 2, pelvis: { t: 1.0 }, trunk: { t: 1.04 }, arm: { t: 1.08 }, hand: { t: 1.12, v: 16 } });
  const low60 = 1 - kinematicSequence(S60.frames, { fps: 60 }).peaks.find(p => p.seg === 'hand').value / 16;
  assert.ok(low60 < 0.10, `60 fps 壓低 ${(low60 * 100).toFixed(1)} %`);
  }],

  ['幀率容許 0.5 fps：119.88 列得出順序；不足時的說明是整數門檻、不叫人拍慢動作；幀率看影格間隔，不看標示', (SCI) => {
    const { raw } = tennisRaw({ fps: 119.88, noise: 0.002 });
    const res = analyzeTennis(raw, { hand: 'R' });
    const k = SCI.tennisScience(raw, res, { heightM: STATURE }).strokes[0].kin;
    assert.equal(k.resolvable, true, k.reason); assert.deepEqual(k.order, ORDER);
    const demo = demoTennisRaw(), ds = SCI.tennisScience(demo, analyzeTennis(demo), {});
    assert.equal(ds.strokes[0].kin.reason, '幀率不足（每秒 30 格；要每秒 120 格以上），不列順序。');
    // 標示寫 30、影格其實是每秒 240 格 → 用 240
    const t2 = tennisRaw({ fps: 240, noise: 0.001 }); t2.raw.fps = 30;
    const s2 = SCI.tennisScience(t2.raw, analyzeTennis(t2.raw, { hand: 'R' }), { heightM: STATURE });
    assert.ok(Math.abs(s2.fps - 240) < 0.5, `${s2.fps}`); assert.equal(s2.strokes[0].kin.resolvable, true);
  }],
  ['骨盆、軀幹的峰值角速度：程式算得出來（合成資料誤差 ≤ 10 %），但閘門是隱藏：show:false', (SCI) => {
  const { raw, S } = tennisRaw({ fps: 240, noise: 0.001 });
  const res = analyzeTennis(raw, { hand: 'R' });
  const om = SCI.tennisScience(raw, res, { heightM: STATURE }).strokes[0].segPeakOmega;
  for (const seg of ['pelvis', 'trunk']) {
    assert.equal(om[seg].level, 'hidden'); assert.equal(om[seg].show, false);
    assert.ok(Math.abs(om[seg].value - S.truth[seg].value) / S.truth[seg].value <= 0.10, `${seg} ${om[seg].value} vs ${S.truth[seg].value}`);
  }
  }],

  ['擊球密度：(拍數 − 1) ÷ 第一拍到最後一拍 × 60，逐位核對；只有 1 拍不給數字', (SCI) => {
  for (const gap of [60, 75, 90]) {
    const raw = makeTennisRaw({ strokes: [{}, {}, {}, {}], gap }), res = analyzeTennis(raw);
    assert.equal(res.strokes.length, 4);
    const r = SCI.strokeRate(res);
    const span = (res.strokes[3].c - res.strokes[0].c) / res.S.fps;
    assert.equal(r.level, 'measure'); assert.equal(r.show, true);
    assert.ok(Math.abs(r.value - 3 / span * 60) < 1e-9, `${r.value}`);
    assert.ok(Math.abs(r.value - 30 / gap * 60) < 2, `gap ${gap} 格 → ${r.value.toFixed(1)} 拍／分`);
  }
  const one = SCI.strokeRate(analyzeTennis(makeTennisRaw({ strokes: [{}] })));
  assert.equal(one.show, false); assert.equal(one.value, null); assert.match(one.reason, /至少要 2 拍/);
  }],

  ['一致性：同一拍型 ≥ 5 拍才給數字；√(sd² − σ0²) 逐位核對；在雜訊以內不給數字；不到 5 拍隱藏', (SCI) => {
  // 示範資料：5 拍正拍
  const res = analyzeTennis(demoTennisRaw());
  const rows = SCI.tennisConsistency(res);
  assert.ok(rows.length >= 3);
  for (const r of rows) {
    assert.equal(r.type, 'forehand'); assert.equal(r.n >= 5, true);
    const vals = res.strokes.map(s => s.metrics[r.key]).filter(Number.isFinite);
    const m = vals.reduce((a, b) => a + b, 0) / vals.length, sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / (vals.length - 1));
    assert.ok(Math.abs(r.sd - sd) < 1e-9);
    if (sd <= r.sigma0) { assert.equal(r.e.show, false); assert.match(r.e.reason, /雜訊以內/); }
    else {
      assert.equal(r.e.show || /估不準/.test(r.e.reason), true, r.e.reason);
      assert.ok(Math.abs(r.e.value - Math.sqrt(sd * sd - r.sigma0 * r.sigma0)) < 1e-9);
      assert.ok(r.e.err > 0);
    }
  }
  // 5 拍時標準差本身的抽樣誤差就有 1／√8 ≈ 35 %，超過共同規則的 30 %：一律「估不準」（規格門檻「≥ 5 拍」實際要約 7 拍以上才看得到數字）
  for (const r of rows.filter(x => !x.below)) assert.match(r.e.reason, /估不準/);
  const eight = { strokes: [30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140].map(v => ({ type: 'forehand', metrics: { turn: v } })) };
  const e8 = SCI.tennisConsistency(eight).find(r => r.key === 'turn');
  assert.equal(e8.e.show, true, e8.e.reason);
  // 已知變異：轉肩 5 拍 = 50、60、70、80、90（sd = 15.81），σ0 = 8 → 13.64
  const fake = { strokes: [50, 60, 70, 80, 90].map((v, i) => ({ type: 'forehand', metrics: { turn: v } })) };
  const t = SCI.tennisConsistency(fake).find(r => r.key === 'turn');
  assert.ok(Math.abs(t.e.value - Math.sqrt(250 - 64)) < 1e-9, `${t.e.value}`);
  const four = SCI.tennisConsistency({ strokes: fake.strokes.slice(0, 4) }).find(r => r.key === 'turn');
  assert.equal(four.e.level, 'hidden'); assert.equal(four.e.show, false);
  }],

  ['一致性用和兩次對照一樣的拍子與指標：不完整的拍不算、揮拍空間信心低不算、「只列參考」的（肩髖扭轉、手肘）不列', (SCI) => {
    const vals = [60, 61, 62, 63, 64, 65, 60, 61, 62, 63, 64, 65];
    const strokes = vals.map(v => ({ type: 'forehand', partial: false, metrics: { turn: v, xfactor: v, elbow: v, space: 1 }, sp: { conf: 'high' } }));
    strokes.push({ type: 'forehand', partial: true, metrics: { turn: 150, xfactor: 150, elbow: 150, space: 1 }, sp: { conf: 'high' } });
    const rows = SCI.tennisConsistency({ strokes });
    const turn = rows.find(r => r.key === 'turn');
    assert.equal(turn.n, 12, '不完整的那一拍不算');
    assert.ok(!rows.some(r => r.key === 'xfactor' || r.key === 'elbow'), rows.map(r => r.key).join());
    const lowSp = strokes.map((s, i) => ({ ...s, sp: { conf: i < 4 ? 'low' : 'high' } }));
    assert.equal(SCI.tennisConsistency({ strokes: lowSp }).find(r => r.key === 'space').n, 8);
  }],
  ['閘門關掉時介面拿不到：seqOrder 改成 hidden → seq 是 null；handSpeed 改成 hidden → 不顯示', (SCI) => {
  const { raw } = tennisRaw({ fps: 240, noise: 0.001 });
  const res = analyzeTennis(raw, { hand: 'R' });
  const sci = SCI.tennisScience(raw, res, { heightM: STATURE, gates: { ...TENNIS_GATES, seqOrder: 'hidden', handSpeed: 'hidden' } });
  assert.equal(sci.strokes[0].seq, null);
  assert.equal(sci.strokes[0].handSpeed.show, false); assert.equal(sci.strokes[0].handSpeed.level, 'hidden');
  }],

  ['既有的網球分析不受影響：analyzeTennis 的結果和加上 science 之前逐項相同（示範資料）', (SCI) => {
  const raw = demoTennisRaw();
  const a = analyzeTennis(raw);
  SCI.tennisScience(raw, a, { heightM: 1.7 });
  const b = analyzeTennis(demoTennisRaw());
  assert.deepEqual(a.strokes.map(s => [s.c, s.type, s.metrics, s.flags]), b.strokes.map(s => [s.c, s.type, s.metrics, s.flags]));
  }],
];

for (const [name, fn] of CHECKS) test(`tennis science：${name}`, () => fn(SCI0));

// 故意改壞 science.js 的每一個公式：寫成暫存檔載入，上面的檢查至少要有一項失敗
const TENNIS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../js/sports/tennis');
const MUTANTS = [
  ['擊球密度用拍數（不是間隔數）', [['const v = n >= 2 && span > 0 ? (n - 1) / span * 60 : null;', 'const v = n >= 2 && span > 0 ? n / span * 60 : null;']]],
  ['一致性沒有扣掉雜訊下限', [['Math.sqrt(Math.max(0, x * x - s0 * s0))', 'Math.sqrt(Math.max(0, x * x))']]],
  ['一致性不到 5 拍也給', [['if (n < CONSIST_MIN) row.e', 'if (false) row.e']]],
  ['手速沒有除以模型身高', [['const p = propagate(({ v: a, H, U }) => a * H / U, inputs);', 'const p = propagate(({ v: a, H, U }) => a * H, inputs);']]],
  ['手速不檢查幀率', [['if (!(fps >= HAND_MIN_FPS - FPS_TOL)) return est(', 'if (false) return est(']]],
  ['模型身高的脖子係數', [['median(seg.neck) * 1.55;', 'median(seg.neck);']]],
  ['前揮開始找最快的一格', [['if (sp[i] < sp[bi]) bi = i;', 'if (sp[i] > sp[bi]) bi = i;']]],
  ['時間窗的終點早了 2 格', [['return { t0: tOf(bi), t1: tOf(s.c) + 1 / S.fps, iStart: bi };', 'return { t0: tOf(bi), t1: tOf(s.c) - 2 / S.fps, iStart: bi };']]],
  ['動力鏈的幀率不容許 0.5', [['minFps: SEQ_MIN_FPS - FPS_TOL });', 'minFps: SEQ_MIN_FPS });']]],
  ['幀率用標示的', [['const fps = rawFps(raw?.frames);', 'const fps = raw?.fps;']]],
  ['一致性算進不完整的拍', [['const vals = list.filter(s => !s.partial &&', 'const vals = list.filter(s => true &&']]],
  ['一致性列出只列參考的指標', [['export const CONSIST_METRICS = FOCUS_METRICS.filter(k => METRIC[k] && !METRIC[k].refOnly);', "export const CONSIST_METRICS = [...FOCUS_METRICS, 'xfactor'];"]]],
  ['手速誤差的比例尺項', [['HAND_ERR = { scaleRel: 0.05,', 'HAND_ERR = { scaleRel: 0,']]],
  ['手速誤差的深度項', [['modelRel: 0.10,', 'modelRel: 0.01,']]],
  ['用錯手', [['const kin = kinematicSequence(frames, { fps, window, hand: res.hand, minFps', "const kin = kinematicSequence(frames, { fps, window, hand: 'L', minFps"]]],
  ['峰值角速度不看閘門', [['segPeakOmega: segOmegaEst(kin, omegaLevel),', "segPeakOmega: segOmegaEst(kin, 'estimate'),"]]],
];
test(`tennis science.js：故意改壞每一個公式，檢查都會抓到（${MUTANTS.length} 處）`, async () => {
  const src = fs.readFileSync(path.join(TENNIS, 'science.js'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tennis-mut-'));
  try {
    for (const [k, [name, pairs]] of MUTANTS.entries()) {
      let m = src;
      for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${name}）：原檔改過了，請更新這個測試`); m = m.replace(from, to); }
      m = m.replace(/from '(\.{1,2}\/[^']+)'/g, (_, rel) => `from '${pathToFileURL(path.resolve(TENNIS, rel)).href}'`);
      const f = path.join(dir, `science-${k}.mjs`);
      fs.writeFileSync(f, m);
      const mod = await import(pathToFileURL(f).href);
      const failed = [];
      for (const [cname, fn] of CHECKS) { try { fn(mod); } catch { failed.push(cname); } }
      assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
