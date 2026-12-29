// 短跑 v2 的質心與質心速度（P3；docs/sprint/SPEC_V2.md 6.4、6.2 的 comSpeed、11.2 的 T-COM、T-SPD、T-COV）。全部是合成資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEGMENTS, COM_DEFAULTS, comSeries, comSpeed, localQuad } from '../../js/sports/sprint/com.js';
import { synthRun, flyRun, startRun30, knownCalib, markerCalib } from '../../js/sports/sprint/synth-run.js';
import { GATES_VALIDATED, SCALE_MAX } from '../../js/sports/sprint/gates.js';

const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
const near = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 對 ${b}（容許 ${tol}）`);
const RUNS = { 起跑: (o) => synthRun({ mode: 'start', ...o }), 飛行區: flyRun, '30 m 加速': startRun30 };
const NONIDEAL = { osc: 0.35, landingCurv: 0.5, accelRamp: 0.1, swingScale: 0.5, kpCorr: 0.05, occlude: true, jitterT: 0.3, dropT: 0.05, blurLag: 0.004, armGone: 0.5 };
/** 跑一次：位置誤差（每格）與速度誤差（離頭尾半步以上的每格；真值＝一步的平均速度）。 */
function run(d, calib = knownCalib(d)) {
  const c = comSeries(d.frames, { fps: d.fps }), s = comSpeed(c, calib, { stepSec: d.truth.stepSec, fps: d.fps, dirSign: d.dir });
  const h = d.truth.stepSec / 2, end = c.t[c.t.length - 1] - h, pos = [], v = [], vErr = [];
  c.t.forEach((t, i) => { pos.push(s.xM[i] - d.truth.comX(t)); if (t > h && t < end) { v.push(s.v[i] - d.truth.comV(t)); vErr.push(s.vErr[i]); } });
  return { c, s, pos, v, vErr };
}

test('de Leva 1996 表 4：質量加總、對照規格寫的男性值、軀幹與小腿用關節中心的端點', () => {
  assert.equal(SEGMENTS.length, 12);
  near(SEGMENTS.reduce((s, q) => s + q.mass.M, 0), 100, 0.02); near(SEGMENTS.reduce((s, q) => s + q.mass.F, 0), 100, 0.02);
  const S = Object.fromEntries(SEGMENTS.map(s => [s.id, s]));
  for (const [id, m, f] of [['head', 6.94, 6.68], ['trunk', 43.46, 42.57], ['upper0', 2.71, 2.55], ['fore0', 2.23, 1.94], ['thigh1', 14.16, 14.78], ['shank1', 4.33, 4.81], ['foot1', 1.37, 1.29]]) { near(S[id].mass.M, m, 1e-9, id); near(S[id].mass.F, f, 1e-9, id); }
  assert.deepEqual([S.trunk.cm, S.shank0.cm, S.thigh0.cm], [{ F: 37.82, M: 43.10 }, { F: 43.52, M: 43.95 }, { F: 36.12, M: 40.95 }]);
  // 前臂＋手手算（男）：手的質心在肘之後 100 ＋ 79.00 × 86.2 ÷ 268.9 ＝ 125.32 %；(1.62 × 45.74 ＋ 0.61 × 125.32) ÷ 2.23 ＝ 67.51 %
  near(S.fore0.cm.M, 67.51, 0.01);
});

test('T-COM：質心水平位置，同一組參數 ≤ 0.02 m、真值用不同參數 ≤ 0.04 m（理想與非理想形狀）', (t) => {
  for (const [name, mk] of Object.entries(RUNS)) for (const [shape, extra] of [['理想', {}], ['非理想', { ...NONIDEAL, jitterT: 0 }]]) {      // 時間戳抖動是「時間標錯」不是「位置量錯」（30 fps、9 m/s 時 0.3 格就是 0.09 m），放在 T-SPD、T-SPL、T-FLY、T-COV 檢查
    const worst = { same: 0, other: 0 };
    for (const fps of [120, 30]) for (let seed = 1; seed <= 4; seed++) for (const [k, set] of [['same', { truthSet: 'same', truthJitter: 0 }], ['other', { truthSet: seed % 2 ? 'M' : 'F' }]]) {
      const r = run(mk({ fps, seed, ...extra, ...set })); assert.equal(r.c.source, 'com');
      worst[k] = Math.max(worst[k], rms(r.pos));
      if (shape === '理想') assert.ok(Math.max(...r.pos.map(Math.abs)) <= (k === 'same' ? 0.02 : 0.04), `${name} ${fps} fps 種子 ${seed} ${k} 單格`);
    }
    t.diagnostic(`${name}（${shape}）：均方根最大 同一組 ${worst.same.toFixed(4)} m、不同組 ${worst.other.toFixed(4)} m`);
    assert.ok(worst.same <= 0.02 && worst.other <= 0.04, `${name} ${shape} ${JSON.stringify(worst)}`);
  }
});

test('T-SPD：質心速度對步平均真值，120 fps、雜訊 0.004 H、有步內起伏，均方根 ≤ 0.15 m/s（非理想形狀另外報）', (t) => {
  for (const [name, mk] of Object.entries(RUNS)) for (const [shape, extra] of [['理想＋起伏', { osc: 0.35 }], ['非理想', NONIDEAL]]) {
    const e = []; for (let seed = 1; seed <= 8; seed++) e.push(rms(run(mk({ fps: 120, seed, ...extra })).v));
    t.diagnostic(`${name}（${shape}）：均方根最大 ${Math.max(...e).toFixed(3)} m/s`);
    assert.ok(Math.max(...e) <= 0.15, `${name} ${shape} ${Math.max(...e)}`);
  }
});

test('速度的 ±：√(σ_v0² ＋ (v·σ_scale)²) 手算；σ_com 包含男女兩組的差；比例尺誤差算不出來就沒有 ±', () => {
  const d = flyRun({ fps: 120 }), c = comSeries(d.frames, { fps: 120 }), o = { stepSec: 0.22, fps: 120, dirSign: 1 };
  const s = comSpeed(c, knownCalib(d, { rel: 0.02 }), o), i = 60;
  near(s.vErr[i], Math.hypot(0.25, s.v[i] * 0.02), 1e-6); assert.ok(s.vErr[i] > 0.3 && s.vErr[i] < 0.32);
  assert.ok(s.sdM >= 0.03 && s.sdM < 0.04); assert.ok(c.sexDiffPx > 0);
  const lean = synthRun({ mode: 'start', fps: 120 }), cl = comSeries(lean.frames, { fps: 120 }), sl = comSpeed(cl, knownCalib(lean), o);
  const mpp = 1 / Math.abs(lean.project(1, 1, 0)[0] - lean.project(0, 1, 0)[0]);
  near(sl.sdM, Math.hypot(0.03, cl.sexDiffPx * mpp), 2e-4);
  const bad = comSpeed(c, { ...knownCalib(d), scaleRel: () => NaN }, o); assert.ok(bad.vErr.every(Number.isNaN));
  assert.equal(comSpeed(c, null, o), null);
  assert.ok(!Object.keys({ ...c }).includes('sexDiffPx'), '內部資料不會跟著複製到結果');
});

test('往左跑、標記的公尺數往反方向變：速度都是往跑的方向為正', () => {
  for (const dir of [1, -1]) {
    const d = flyRun({ dir, fps: 60 }), c = comSeries(d.frames, { fps: 60 }), k = knownCalib(d), flip = { ...k, toM: (x, y) => 10 - k.toM(x, y) };
    for (const calib of [k, flip]) near(comSpeed(c, calib, { stepSec: 0.22, fps: 60, dirSign: dir }).v[40], 9, 0.3, `dir ${dir}`);
  }
});

test('左右標籤對調：質心不變', () => {
  const d = flyRun({ fps: 60, noiseFrac: 0 }), a = comSeries(d.frames, { fps: 60 });
  const sw = d.frames.map((f, i) => (i % 9 < 5 ? f : { ...f, lm: f.lm.map((p, j) => (j === 0 || j < 7 || (j > 8 && j < 11) ? p : f.lm[j % 2 ? j + 1 : j - 1])) }));
  const b = comSeries(sw, { fps: 60 }); assert.equal(b.source, 'com');
  assert.ok(Math.max(...a.x.map((x, i) => Math.abs(x - b.x[i]))) < 0.03 * d.truth.H);
});

test('補洞：看不到的手臂補「相對髖的位置」，質心不會留在原地；髖不見的影格沒有質心', () => {
  const d = flyRun({ fps: 120, noiseFrac: 0, truthSet: 'same', truthJitter: 0 }), n = d.frames.length;
  const hide = (ids, from, to) => d.frames.map((f, i) => (i >= from && i < to ? { ...f, lm: f.lm.map((p, j) => (ids.includes(j) ? [p[0], p[1], p[2], 0.1] : p)) } : f));
  // 遠側手臂前 0.5 秒看不到（2 節）：不算「補的」，誤差仍小
  const arm = comSeries(hide([14, 16], 0, 60), { fps: 120 }), k = knownCalib(d);
  assert.equal(arm.source, 'com'); assert.equal(arm.filledPct, 0);
  for (let i = 0; i < 60; i++) near(k.toM(arm.x[i], arm.y[i]), d.truth.comX(arm.t[i]), 0.03, `第 ${i} 格`);
  // 3 節看不到、剛好在 0.1 秒兩側
  assert.equal(comSeries(hide([14, 16, 31], 40, 51), { fps: 120 }).filledPct, 0);
  near(comSeries(hide([14, 16, 31], 40, 60), { fps: 120 }).filledPct, 20 / n, 1e-9);
  // 髖不見 0.25 秒 → 那幾格沒有值；頭尾沒有人 → 沒有值
  const hip = comSeries(hide([23, 24], 40, 70), { fps: 120 }); assert.ok(hip.x.slice(40, 70).every(Number.isNaN) && Number.isFinite(hip.x[39]) && Number.isFinite(hip.x[70]));
  const none = d.frames.map((f, i) => (i < 20 || i > n - 10 ? { ...f, lm: null } : f)), e = comSeries(none, { fps: 120 });
  assert.ok(e.x.slice(0, 20).every(Number.isNaN) && Number.isNaN(e.x[n - 1]) && Number.isFinite(e.x[20]) && e.x.length === n);
});

test('補的影格 > 30 % → 整支改用髖、± 變大；剛好 30 % 以內不改', () => {
  const d = flyRun({ fps: 120 }), n = d.frames.length;
  const mk = (pct) => { const to = 20 + Math.floor(n * pct); return comSeries(d.frames.map((f, i) => (i >= 20 && i < to ? { ...f, lm: f.lm.map((p, j) => ([13, 15, 14].includes(j) ? [p[0], p[1], p[2], 0.1] : p)) } : f)), { fps: 120 }); };
  const a = mk(0.29), b = mk(0.33); assert.equal(a.source, 'com'); assert.equal(b.source, 'hip'); assert.ok(a.filledPct <= COM_DEFAULTS.maxFilledPct && b.filledPct > COM_DEFAULTS.maxFilledPct);
  const o = { stepSec: 0.22, fps: 120, dirSign: 1 }, sa = comSpeed(a, knownCalib(d), o), sb = comSpeed(b, knownCalib(d), o);
  assert.ok(sb.sdM > sa.sdM + 0.1 && sb.vErr[60] > sa.vErr[60]);
  near(b.x[60], (d.frames[60].lm[23][0] + d.frames[60].lm[24][0]) / 2, 1e-9);
});

test('頭：看不到兩耳時整支改用鼻子，不逐格換；沒有腳點的姿勢來源把腳的質量放在腳踝', () => {
  const d = flyRun({ fps: 60, noiseFrac: 0 }), vis = (ids) => d.frames.map(f => ({ ...f, lm: f.lm.map((p, j) => (ids.includes(j) ? [NaN, NaN, 0, 0] : p)) }));
  const a = comSeries(d.frames, { fps: 60 }), nose = comSeries(vis([7, 8]), { fps: 60 }), feet = comSeries(vis([29, 30, 31, 32]), { fps: 60 });
  assert.equal(nose.source, 'com'); assert.equal(feet.source, 'com');
  const jump = (c) => Math.max(...c.x.slice(1).map((x, i) => Math.abs(x - c.x[i]))); assert.ok(jump(nose) < jump(a) * 1.05);
  assert.ok(Math.max(...a.x.map((x, i) => Math.abs(x - feet.x[i]))) < 5);
});

test('空的、沒有人的影格不當機', () => {
  for (const fr of [[], [{ t: 0, lm: null }, { t: 0.1, lm: null }]]) { const c = comSeries(fr, { fps: 30 }); assert.equal(c.x.length, fr.length); assert.equal(c.source, 'hip'); assert.equal(comSpeed(c, { toM: (x) => x, scaleRel: () => 0.01 }, { fps: 30, dirSign: 1 }), null); }
});

test('localQuad：二次曲線完全還原（含頭尾、不等間隔），洞的兩邊分開算', () => {
  const t = Array.from({ length: 40 }, (_, i) => i * 0.02 + (i % 3) * 0.004), v = t.map(x => 3 + 2 * x - 5 * x * x); v[20] = NaN;
  const p = localQuad(t, v, 0.2, 0), q = localQuad(t, v, 0.2, 1);
  t.forEach((x, i) => { if (i === 20) return assert.ok(Number.isNaN(q[i])); near(p[i], v[i], 1e-9); near(q[i], 2 - 10 * x, 1e-7); });
});

test('T-COV comSpeed：± 的 2σ 涵蓋 ≥ 90 %（每種非理想形狀開與關、點歪的標記、跑者偏離標記線）', (t) => {
  const shapes = [['理想', {}], ...Object.entries({ ...NONIDEAL, zDrift: 0.02 }).map(([k, v]) => [k, { [k]: v }]), ['全部', { ...NONIDEAL, zDrift: 0.02 }]];
  let n = 0, hit = 0, e2 = 0, sd = 0;
  for (const [name, sh] of shapes) for (const mk of [RUNS.起跑, RUNS.飛行區]) {
    let a = 0, b = 0;
    for (const fps of [120, 60]) for (let seed = 1; seed <= 4; seed++) {
      const d = mk({ fps, seed, truthSet: seed % 2 ? 'M' : 'F', runnerZ: [0.15, -0.15, 0.25, -0.05][seed - 1], ...sh }), { calib } = markerCalib(d, { seed });
      const r = run(d, calib); r.v.forEach((e, i) => { if (i % 6) return; a++; b += Math.abs(e) <= 2 * r.vErr[i]; e2 += e * e; sd += r.vErr[i]; });
    }
    assert.ok(b / a >= 0.9, `${name}：${(b / a).toFixed(3)}`); n += a; hit += b;
  }
  t.diagnostic(`涵蓋率 ${(100 * hit / n).toFixed(1)} %（${n} 點）；± 平均 ${(sd / n).toFixed(3)}、均方根誤差 ${Math.sqrt(e2 / n).toFixed(3)} m/s`);
  assert.ok(sd / n < 3 * Math.sqrt(e2 / n), '± 沒有放大到超過實際誤差的 3 倍');
});
test('comSpeed 的閘門前提：比例尺 10 % 上限由 gates.js 管，這裡不擋', () => {
  const d = flyRun({ fps: 60 }), c = comSeries(d.frames, { fps: 60 }), s = comSpeed(c, knownCalib(d, { rel: SCALE_MAX * 2 }), { stepSec: 0.22, fps: 60, dirSign: 1 });
  assert.ok(s.v.every(Number.isFinite) && s.vErr[30] > 1.8); assert.ok(GATES_VALIDATED.comSpeed.com);
});
