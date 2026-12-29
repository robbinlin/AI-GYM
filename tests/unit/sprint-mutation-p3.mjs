// 短跑 v2 的「故意改壞」清單：P3（com.js、zones.js、fv.js）。由 sprint-mutation.test.mjs 執行。
//   MUTANTS：[{ file: 'xxx.js'（js/sports/sprint/ 底下）, name: '改壞了什麼', pairs: [[原來的字串, 改成], …] }]
//   CHECKS：[[名稱, async (copy) => { const M = await copy.load('xxx.js'); assert.…; }]]
//     一律用 copy.load 載入要檢查的模組（直接 import 會拿到沒有改壞的原檔）。沒有改壞時每一項都要通過；每一處改壞至少讓一項失敗。
import assert from 'node:assert/strict';
import { synthRun, flyRun, knownCalib } from '../../js/sports/sprint/synth-run.js';

const near = (a, b, tol, msg = '') => assert.ok(a != null && Math.abs(a - b) <= tol, `${msg} ${a} 對 ${b}（容許 ${tol}）`);
const cache = {}, make = (k, f) => (cache[k] ??= f());
const START = () => make('start', () => synthRun({ mode: 'start', fps: 60, noiseFrac: 0, truthSet: 'same', truthJitter: 0 }));
const FLY = (o = {}) => make(`fly${JSON.stringify(o)}`, () => flyRun({ fps: 120, noiseFrac: 0, truthSet: 'same', truthJitter: 0, ...o }));
const hide = (d, ids, a, b) => d.frames.map((f, i) => (i >= a && i < b ? { ...f, lm: f.lm.map((p, j) => (ids.includes(j) ? [p[0], p[1], p[2], 0.1] : p)) } : f));
const opt = (d) => ({ stepSec: d.truth.stepSec, fps: d.fps, dirSign: d.dir });
/** 等速 9 m/s 通過 0 與 10 m，可以手算。 */
const line = (fps = 240) => { const t = Array.from({ length: 1.6 * fps }, (_, i) => i / fps), xM = t.map(x => -2 + 9 * x); return { com: { t, x: xM.map(m => m * 100), y: t.map(() => 0), xM, v: t.map(() => 9), vErr: t.map(() => 0.3), sdM: 0.03 }, calib: { kind: 'markers', toM: (x) => x / 100, scaleRel: () => 0.02, parts: { plane: 0.0125 } }, markers: [{ x: 0, y: 0, m: 0 }, { x: 1000, y: 0, m: 10 }] }; };
const AN = { massKg: 75, heightM: 1.8 };
const X = (t, vm, tau) => vm * (t + tau * Math.exp(-t / tau) - tau);
const SPLITS = [[10, 2.0866], [20, 3.3246], [30, 4.4166]].map(([m, t]) => { let a = t - 1, b = t + 1; for (let i = 0; i < 50; i++) { const c = (a + b) / 2; if (X(c, 9.5, 1.3) < m) a = c; else b = c; } return { m, t: a }; });

export const CHECKS = [
  ['節段表：12 節、男性質量加總 100 %、女性 99.99 %', async (copy) => {
    const { SEGMENTS } = await copy.load('com.js'); assert.equal(SEGMENTS.length, 12);
    near(SEGMENTS.reduce((s, q) => s + q.mass.M, 0), 100, 0.005); near(SEGMENTS.reduce((s, q) => s + q.mass.F, 0), 99.99, 0.005);
    near(SEGMENTS.find(s => s.id === 'fore0').cm.M, 67.51, 0.01);
  }],
  ['質心位置與速度（起跑、飛行區；真值用另外打的同一組參數）', async (copy) => {
    const { comSeries, comSpeed } = await copy.load('com.js');
    for (const d of [START(), FLY(), FLY({ dir: -1 })]) {
      const c = comSeries(d.frames, { fps: d.fps }), k = knownCalib(d, { rel: 0.02 }), s = comSpeed(c, k, opt(d)); assert.equal(c.source, 'com');
      const n = c.t.length; for (let i = 8; i < n - 8; i++) { near(k.toM(c.x[i], c.y[i]), d.truth.comX(c.t[i]), 0.006, `位置 ${i}`); near(s.xM[i], d.truth.comX(c.t[i]), 0.02); }
      const i = n >> 1; near(s.v[i], d.truth.comV(c.t[i]), 0.12, '速度'); near(s.vErr[i], Math.hypot(0.25, 0.02 * s.v[i]), 1e-6);
      assert.ok(s.sdM > 0.03 && s.sdM < 0.05);
    }
    // σ_com 手算：0.03 ⊕ 男女兩組差 4 像素 × 0.01 m
    const t = Array.from({ length: 30 }, (_, i) => i / 60), L = { t, x: t.map(q => 900 * q), y: t.map(() => 0), source: 'com', sexDiffPx: 4 };
    near(comSpeed(L, { toM: (x) => x / 100, scaleRel: () => 0.02 }, { stepSec: 0.22, fps: 60, dirSign: 1 }).sdM, 0.05, 1e-9);
    // 窗長＝步的時間（限 0.18–0.30 秒）：x ＝ t³ 時二次多項式的速度多出 0.6 × 半窗長²
    const T = Array.from({ length: 481 }, (_, i) => i / 240), Q = { t: T, x: T.map(q => q ** 3), y: T.map(() => 0), source: 'com', sexDiffPx: 0 };
    for (const [stepSec, h] of [[0.2, 0.1], [0.05, 0.09], [0.6, 0.15]]) near(comSpeed(Q, { toM: (x) => x, scaleRel: () => 0.02 }, { stepSec, fps: 240, dirSign: 1 }).v[240] - 3, 0.6 * h * h, 5e-4, `窗長 ${stepSec}`);
    // 男女平均：只用一組時差了兩組差的一半
    const { SEGMENTS } = await copy.load('com.js'), d = START(), c = comSeries(d.frames, { fps: 60 }), lm = d.frames[5].lm;      // 起跑前靜止的一格
    const mid = (ids) => ids.reduce((q, i) => q + lm[i][0], 0) / ids.length, of = (g) => { let a = 0, w = 0; for (const q of SEGMENTS) { a += q.mass[g] * (mid(q.from) + (mid(q.to) - mid(q.from)) * q.cm[g] / 100); w += q.mass[g]; } return a / w; };
    near(c.x[5], (of('F') + of('M')) / 2, 1e-6, '質心是兩組的平均'); assert.ok(Math.abs(of('F') - of('M')) > 0.1 && c.sexDiffPx > 0);
  }],
  ['補洞、改用髖', async (copy) => {
    const { comSeries, comSpeed } = await copy.load('com.js'), d = FLY(), k = knownCalib(d), n = d.frames.length;
    const a = comSeries(hide(d, [14, 16], 0, 60), { fps: 120 }); assert.equal(a.source, 'com'); assert.equal(a.filledPct, 0); near(k.toM(a.x[0], a.y[0]), d.truth.comX(0), 0.03);
    near(comSeries(hide(d, [14, 16, 31], 40, 60), { fps: 120 }).filledPct, 20 / n, 1e-9); assert.equal(comSeries(hide(d, [14, 16, 31], 40, 50), { fps: 120 }).filledPct, 0);
    const b = comSeries(hide(d, [13, 14, 15], 20, 20 + Math.floor(n * 0.33)), { fps: 120 }); assert.equal(b.source, 'hip');
    assert.ok(comSpeed(b, k, opt(d)).sdM > 0.15 && comSpeed(b, k, opt(d)).vErr[60] > 0.29);
    assert.ok(comSeries(hide(d, [23, 24], 40, 70), { fps: 120 }).x.slice(40, 70).every(Number.isNaN));
    assert.ok(comSpeed(a, { ...k, scaleRel: () => NaN }, opt(d)).vErr.every(Number.isNaN));
  }],
  ['通過時刻、分段、飛行區（手算）', async (copy) => {
    const { crossings, splits, flyZone } = await copy.load('zones.js');
    const L = line(), c = crossings(L.com, L.calib, L.markers), o = { fps: 240, calib: L.calib }, z = flyZone(c, L.com, o), s = splits(c, { tStart: 0.1, ...o });
    const sx = Math.hypot(0.03, 0.02), st = Math.sqrt(2 * (sx / 9) ** 2 + (0.125 / 9) ** 2 + 2 * (0.3 / 240) ** 2);
    near(c[0].t, 2 / 9, 1e-9); near(c[0].sdX, sx, 1e-9); near(z.time.value, 10 / 9, 1e-9); near(z.time.err, st, 1e-7); near(z.speed.err, 9 * Math.hypot(st * 0.9, 0.001), 1e-5);
    near(s[1].segment.err, st, 1e-7); near(s[1].fromStart.value, 12 / 9 - 0.1, 1e-9); near(s[1].fromStart.err, Math.sqrt(0.043 ** 2 + (0.3 / 240) ** 2 + (sx / 9) ** 2 + (0.0625 / 9) ** 2), 1e-6);
    const M = line(30), m = crossings(M.com, M.calib, M.markers); near(m[0].t, 2 / 9, 1e-9);
    const w = line(30); w.com.xM = w.com.t.map((_, i) => (i < 20 ? (i % 2 ? 0.01 : -0.01) : (i - 20) * 0.1 - 0.005)); near(crossings(w.com, w.calib, w.markers)[0].t, 20.05 / 30, 1e-6);
    const q = line(); q.calib.parts.plane = null; assert.equal(flyZone(crossings(q.com, q.calib, q.markers), q.com, { fps: 240, calib: q.calib }).time.show, false);
    const pre = flyZone(c, L.com, { fps: 240, calib: { ...L.calib, kind: 'preset' } }); near(pre.speed.err, 9 * Math.hypot(st * 0.9, 0.002), 1e-5);
    const acc = (dv, e) => { const y = line(); y.com.v = y.com.t.map(t => 9 + dv * (t - 2 / 9)); y.com.vErr.fill(e); return flyZone(crossings(y.com, y.calib, y.markers), y.com, { fps: 240, calib: y.calib }).accelerating; };
    assert.deepEqual([acc(0.4, 0.1), acc(0.4, 0.4), acc(0.2, 0.01), acc(-1, 0.1)], [true, false, false, false]);
    assert.equal(flyZone(crossings(L.com, L.calib, [L.markers[0], { x: 3000, y: 0, m: 30 }]), L.com, o), null);
  }],
  ['力—速度：手算例、空氣阻力、擬合', async (copy) => {
    const F = await copy.load('fv.js');
    near(F.aeroK(AN), 0.2801, 2e-4); near(F.aeroK({ ...AN, tempC: 0 }) / F.aeroK(AN), 293 / 273, 1e-9); near(F.aeroK({ ...AN, pressTorr: 380 }) / F.aeroK(AN), 0.5, 1e-9);
    const p = F.fvProfile({ vmax: 9.5, tau: 1.3 }, { ...AN, pressTorr: 0 }); near(p.F0, 548.08, 0.1); near(p.V0, 9.5, 1e-3); near(p.Pmax, 1301.7, 0.3); near(p.Sfv, -57.69, 0.01); near(p.RFmax, 50.9, 0.05); near(p.DRF, -7.02, 0.02);
    const a = F.fvProfile({ vmax: 9.5, tau: 1.3 }, AN); near(a.V0, 9.925, 0.01); near(a.F0, 542.1, 0.5);
    const ts = Array.from({ length: 200 }, (_, i) => i / 50), xs = ts.map(t => X(t, 9.5, 1.3));
    const f = F.fitMonoExp(ts.map(t => t + 0.12), xs, { delay: true }); near(f.d, 0.12, 1e-4); near(f.tau, 1.3, 1e-4); near(f.vmax, 9.5, 1e-3);
    assert.equal(F.fitMonoExp([1, 2, 3], [10, 20, 30], {}), null);
  }],
  ['fvSplits、fvVideo', async (copy) => {
    const F = await copy.load('fv.js'), r = F.fvFromSplits(SPLITS, AN); assert.ok(r.ok);
    near(r.F0.value, 7.228, 0.002); near(r.F0.err, 0.2549 + 0.11 * 7.228, 0.001); near(r.Pmax.value, 17.936, 0.005); near(r.V0.value, 9.925, 0.002); near(r.V0.err, 0.1709 + 0.05 * 9.925, 0.001); near(r.Pmax.err, 0.3954 + 0.09 * 17.936, 0.002); near(r.Sfv.err, 0.0371 + 0.13 * 0.7283, 0.001); near(r.RFmax.err, 0.9042 + 0.10 * 50.998, 0.005); near(r.DRF.err, 0.3031 + 0.11 * 6.5223, 0.002); assert.ok(r.F0.inputs.model.sd > 0 && /模型/.test(r.F0.note));
    assert.equal(F.fvFromSplits(SPLITS).F0.reason, '填體重、身高後顯示'); assert.equal(F.fvFromSplits(SPLITS, { massKg: 75, heightM: 180 }).reason, '填身高後顯示');
    assert.equal(F.fvFromSplits([{ m: 5, t: 1.4 }, ...SPLITS.slice(0, 2)], AN).ok, false); assert.equal(F.fvFromSplits([SPLITS[0], SPLITS[2]], AN).ok, false);
    // 計時的起點：光柵在起跑後 0.5 公尺（距離、時間都從光柵算）；鳴槍含 0.15 秒反應時間
    const tAt = (m) => { let a = 0, b = 14; for (let i = 0; i < 60; i++) { const q = (a + b) / 2; if (X(q, 9.5, 1.3) < m) a = q; else b = q; } return a; }, t0 = tAt(0.5), gate = [10, 20, 30].map(m => ({ m, t: tAt(m + 0.5) - t0 })), g = F.fvFromSplits(gate, { ...AN, clock: 'gate', setbackM: 0.5 });
    near(g.F0.value, 7.228, 0.01); near(g.V0.value, 9.925, 0.01); assert.ok(g.F0.inputs.back.sd > 0 && !('start' in g.F0.inputs)); assert.ok(F.fvFromSplits(gate, AN).F0.value > 1.6 * 7.228, '當成第一個動作起算會高估');
    const rt = F.fvFromSplits(SPLITS.map(p => ({ ...p, t: p.t + 0.15 })), { ...AN, clock: 'reaction', reactionSec: 0.15 }); near(rt.F0.value, r.F0.value, 1e-6); near(rt.F0.err, r.F0.err, 1e-4);
    assert.equal(F.fvFromSplits(gate, { ...AN, clock: 'gate' }).reason, '填起跑位置到第一道光柵的距離後顯示'); assert.equal(F.fvFromSplits(gate, { ...AN, clock: 'reaction' }).reason, '填反應時間後顯示'); near(F.fvFromSplits(SPLITS, { ...AN, clock: 'gate', setbackM: 0 }).F0.value, r.F0.value, 1e-9);
    const v = F.fvFromVideo(SPLITS, AN); for (const k of F.FV_KEYS) assert.ok(v[k].level === 'hidden' && v[k].value === null);
  }],
];

const m = (file, name, ...pairs) => ({ file, name, pairs });
const C = 'com.js', Z = 'zones.js', V = 'fv.js';
export const MUTANTS = [
  m(C, '質心少一節（兩隻小腿）', ["    seg(`shank${s}`, [25 + s], [27 + s], T4.shank.mass, T4.shank.cm),\n", '']),
  m(C, '四肢只算一側', ['...[0, 1].flatMap(s => [', '...[0, 0].flatMap(s => [']),
  m(C, '軀幹的質心從髖算起', ["seg('trunk', [11, 12], [23, 24]", "seg('trunk', [23, 24], [11, 12]"]),
  m(C, '手的質量沒有放在腕之後', ['(100 + h.cm[k] * h.mm[k] / f.mm[k])', '100']),
  m(C, '大腿的質量打錯', ['mass: [14.78, 14.16]', 'mass: [14.78, 10.00]']),
  m(C, '只用男性的係數', ['x[k] = (both.F.x[k] + both.M.x[k]) / 2', 'x[k] = both.M.x[k]']),
  m(C, '速度用髖', ["return finish(x, y, 'com', pct,", "return finish(hip.x, hip.y, 'com', pct,"]),
  m(C, '補洞時補畫面位置（手臂留在原地）', ['x = j.x.map((v, k) => v - hip.x[k])', 'x = j.x.slice()'], ['return { x: x.map((v, k) => v + hip.x[k])', 'return { x: x.slice()']),
  m(C, '補的影格太多也不改用髖', ['if (pct > P.maxFilledPct || !nd)', 'if (!nd)']),
  m(C, '3 節才算補的，改成 2 節', ['filledSegs: 3', 'filledSegs: 2']),
  m(C, '髖不見時照樣給質心', ['if (!ok(k)) continue;', ''], ['const ok = (k) => first', 'const ok = (k) => true || first']),
  m(C, '速度的 ± 少了比例尺', ['o.v * (1 + o.scale) + o.v0', 'o.v + o.v0']),
  m(C, '速度的 ± 少了 σ_v0', ['+ o.v0 + o.hip', '+ o.hip']),
  m(C, '速度的 ± 平方和改成相加', ["sd: hip ? P.hipOffsetM : 0 } }).err : NaN));", "sd: 0 } }).contrib : NaN)).map(q => q.v0 + q.scale);"]),
  m(C, '比例尺誤差算不出來時當成 0', ['if (!(calib.scaleRel(x[i]) >= 0)) vErr[i] = NaN;', '']),
  m(C, 'σ_com 少了男女兩組的差', ['sd: (com.sexDiffPx ?? 0) * mPerPx', 'sd: 0']),
  m(C, '改用髖時 ± 沒有變大', ['const hip = com.source', 'const hip = false && com.source']),
  m(C, '往左跑時速度變負的', ['* (dirSign < 0 ? -1 : 1)', '']),
  m(C, '窗長沒有跟著步的時間（固定 0.6 秒）', ['clamp(stepSec, ...P.winSec) : P.winDefault', '0.6 : 0.6']),
  m(Z, '通過時刻不內插', ['t: t[i - 1] + (t[i] - t[i - 1]) * u, sdX', 't: t[i], sdX']),
  m(Z, '取第一次通過', ['let i = xM.length - 1;\n    for (; i > 0; i--)', 'let i = 1;\n    for (; i < xM.length; i++)']),
  m(Z, 'σ_t 少了平面項', ['+ o.plane * L / vm', '']),
  m(Z, 'σ_t 的平面項沒有乘距離', ['o.plane * L / vm', 'o.plane / vm']),
  m(Z, 'σ_t 只算一端的位置誤差', ['- o.x1 / a.v', '']),
  m(Z, '兩端的時刻誤差只算一個', ['t1: { value: a.t, sd: ZONE_DEFAULTS.crossFrames / fps', 't1: { value: a.t, sd: 0']),
  m(Z, '平面誤差沒有給時當成 0', ['calib.parts.plane : NaN', 'calib.parts.plane : 0']),
  m(Z, '點選誤差沒有算', ['err(UNCERT_DEFAULTS.clickPx * mPerPx)', 'err(0)']),
  m(Z, '從起點算的時間沒有算起點的誤差', ['sd: UNCERT_DEFAULTS.onsetSec', 'sd: 0']),
  m(Z, '從起點算的時間沒有平面項', ['+ o.plane * far / c.v', '']),
  m(Z, '飛行區速度少了皮尺', ["L: { value: z.L, sd: lengthSd", "L: { value: z.L, sd: 0"]),
  m(Z, '跑道預設的距離誤差用皮尺的', ["calib?.kind === 'preset' ? UNCERT_DEFAULTS.presetM", "calib?.kind === 'preset' ? UNCERT_DEFAULTS.tapeM"]),
  m(Z, '還在加速：不看 ±', ['&& d.value > d.err', '']),
  m(Z, '還在加速：不看 0.3 m/s', ['d.value > ZONE_DEFAULTS.accelMin && ', '']),
  m(V, 'P_max = F0·V0/2', ['Pmax: F0 * V0 / 4', 'Pmax: F0 * V0 / 2']),
  m(V, 'A_f 的指數對調', ['heightM ** 0.725 * massKg ** 0.425', 'heightM ** 0.425 * massKg ** 0.725']),
  m(V, 'ρ 少了氣溫項', [' * (273 / (273 + tempC))', '']),
  m(V, 'ρ 少了氣壓項', [' * (pressTorr / 760)', '']),
  m(V, 'C_d 換成 1', ['Cd: 0.9', 'Cd: 1.0']),
  m(V, '力沒有加空氣阻力', ['* ex + k * v * v', '* ex']),
  m(V, 'S_fv 的正負號', ['Sfv: -F0 / V0', 'Sfv: F0 / V0']),
  m(V, 'RF 從 0 秒開始取', ['rfFromSec: 0.3', 'rfFromSec: 0']),
  m(V, 'RF 用體重（公斤）而不是重量（牛頓）', ['Math.hypot(F, massKg * P.g)', 'Math.hypot(F, massKg)']),
  m(V, '時間位移沒有擬合', ['nd = delay ? d + q[2] : 0', 'nd = delay ? d : 0']),
  m(V, '光柵起跑：分段的位置沒有加上起跑位置到光柵的距離', ['ms.map(m => m + o.back)', 'ms']),
  m(V, '光柵起跑：當成第一個動作起算', ["const gate = clock === 'gate' && setbackM > 0", 'const gate = false']),
  m(V, '光柵起跑：時間位移的範圍不夠', ['gateDelay: [-1.5, 0]', 'gateDelay: [-0.3, 0]']),
  m(V, '反應時間的正負號', ['value: -rt', 'value: rt']),
  m(V, '起跑位置到光柵的誤差沒有算', ['sd: P.setbackSd', 'sd: 0']),
  m(V, '沒有除以體重', ['p[k] / (perKg[k] ? massKg : 1)', 'p[k]']),
  m(V, '起點的誤差沒有傳遞', ['o[`t${i}`] + o.start', 'o[`t${i}`]']),
  m(V, '模型誤差沒有加', ['r.err + model', 'r.err']),
  m(V, '模型誤差改用平方和', ['r.err + model', 'Math.hypot(r.err, model)']),
  m(V, '模型誤差隨分段數變小', ['const model = FV_MODEL_REL[k] * Math.abs(r.value)', 'const model = FV_MODEL_REL[k] * Math.abs(r.value) / Math.sqrt(s.length)']),
  m(V, '模型誤差沒有取絕對值（S_fv、D_RF 是負的）', ['FV_MODEL_REL[k] * Math.abs(r.value)', 'FV_MODEL_REL[k] * r.value']),
  ...['F0', 'V0', 'Pmax', 'Sfv', 'RFmax', 'DRF'].map(k => m(V, `${k} 沒有模型誤差`, [new RegExp(`${k}: 0\\.\\d+`).exec('F0: 0.11, V0: 0.05, Pmax: 0.09, Sfv: 0.13, RFmax: 0.10, DRF: 0.11')[0], `${k}: 0`])),
  m(V, '最後一個分段不用到 25 m', ['minLastM: 25', 'minLastM: 5']),
  m(V, '兩個分段就給', ['minSplits: 3', 'minSplits: 2'], ['delay ? 4 : 3', 'delay ? 4 : 2']),
  m(V, '身高填公分照樣算', ['heightM: [1, 2.5]', 'heightM: [1, 250]']),
  m(V, 'fvVideo 給數字', ["return { ok: false, reason, ...all(() => hiddenEst(reason)) };", "return { ok: true, reason, ...all(() => est(7, 0.1)) };"]),
];
