// 短跑 v2 的通過時刻、分段、飛行區（P3；docs/sprint/SPEC_V2.md 6.2、11.2 的 T-SPL、T-FLY、T-COV）。全部是合成資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comSeries, comSpeed } from '../../js/sports/sprint/com.js';
import { crossings, splits, flyZone, ZONE_DEFAULTS } from '../../js/sports/sprint/zones.js';
import { UNCERT_DEFAULTS } from '../../js/sports/sprint/uncert.js';
import { gateEst } from '../../js/sports/sprint/gates.js';
import { analyzeSprint } from '../../js/sports/sprint/session.js';
import { synthRun, flyRun, startRun30, knownCalib, markerCalib } from '../../js/sports/sprint/synth-run.js';
import { sprintCopy } from './sprint-mutation-util.mjs';

const near = (a, b, tol, msg = '') => assert.ok(a != null && Math.abs(a - b) <= tol, `${msg} ${a} 對 ${b}（容許 ${tol}）`);
const NONIDEAL = { osc: 0.35, landingCurv: 0.5, accelRamp: 0.1, swingScale: 0.5, kpCorr: 0.05, occlude: true, jitterT: 0.3, dropT: 0.05, blurLag: 0.004, armGone: 0.5 };
function run(d, calib = knownCalib(d), markers = d.markers) {
  const c = comSeries(d.frames, { fps: d.fps }), com = { ...c, ...comSpeed(c, calib, { stepSec: d.truth.stepSec, fps: d.fps, dirSign: d.dir }) };
  const cross = crossings(com, calib, markers), o = { fps: d.fps, calib };
  return { com, cross, o, truth: cross.map(x => d.truth.cross(x.m)) };
}
/** 可以手算的例子：等速 v 通過；sdM、比例尺照給。 */
function line({ v = 9, fps = 240, sec = 1.6, sdM = 0.03, plane = 0.0125, x0 = -2, dv = 0, kind = 'markers' } = {}) {
  const t = Array.from({ length: Math.round(sec * fps) + 1 }, (_, i) => i / fps), xM = t.map(x => x0 + v * x + dv * x * x / 2);
  return { com: { t, x: xM.map(m => m * 100), y: t.map(() => 0), xM, v: t.map(x => v + dv * x), vErr: t.map(() => 0.3), sdM }, calib: { kind, toM: (x) => x / 100, scaleRel: () => 0.02, parts: { plane } }, markers: [{ x: 0, y: 0, m: 0 }, { x: 1000, y: 0, m: 10 }] };
}

test('通過時刻：格與格之間內插；標記依公尺數排序、重複的只算一次；沒有通過是 null', () => {
  const L = line({ fps: 30 });
  const c = crossings(L.com, L.calib, [L.markers[1], L.markers[0], L.markers[0], { x: 3000, y: 0, m: 30 }]);
  assert.deepEqual(c.map(x => x.m), [0, 10, 30]); near(c[0].t, 2 / 9, 1e-9); near(c[1].t, 12 / 9, 1e-9); assert.deepEqual(c[2], { m: 30, t: null, sdX: null, v: null });
  near(c[0].v, 9, 1e-9); near(c[0].sdX, Math.hypot(0.03, 0.02), 1e-9);       // 點選 2 像素 × 0.01 m
  assert.deepEqual(crossings({ t: [0], x: [1], y: [1], xM: null, v: null }, L.calib, L.markers).map(x => x.t), [null, null]);
  // 起跑前在標記附近因為雜訊來回：算真正離開的那一次
  const w = line({ fps: 30 }); w.com.xM = w.com.t.map((t, i) => (i < 20 ? (i % 2 ? 0.01 : -0.01) : (i - 20) * 0.1 - 0.005)); near(crossings(w.com, w.calib, w.markers)[0].t, 20.05 / 30, 1e-6);
  const gap = line({ fps: 30 }); gap.com.xM[6] = NaN; assert.equal(crossings(gap.com, gap.calib, gap.markers)[0].t, null);
});

test('飛行區的 σ_t 手算：質心與點選、平面、時刻三項的平方和；速度再加區長', () => {
  const L = line(), c = crossings(L.com, L.calib, L.markers), z = flyZone(c, L.com, { fps: 240, calib: L.calib });
  const sx = Math.hypot(0.03, 0.02), st = Math.sqrt(2 * (sx / 9) ** 2 + (0.0125 * 10 / 9) ** 2 + 2 * (0.3 / 240) ** 2);
  near(z.time.value, 10 / 9, 1e-9); near(z.time.err, st, 1e-6); near(z.lengthM, 10, 0);
  near(z.speed.value, 9, 1e-6); near(z.speed.err, 9 * Math.hypot(st / (10 / 9), 0.01 / 10), 1e-4);
  const p = flyZone(c, L.com, { fps: 240, calib: { ...L.calib, kind: 'preset' } }); near(p.speed.err, 9 * Math.hypot(st / (10 / 9), 0.02 / 10), 1e-4);
  // 規格 6.2 的例子：10 m、9 m/s、D = 12 m、橫線標記（σ_Δz = 0.10 m）→ 約 ±0.010 s、±1 %
  const e = line({ plane: 0.10 / 12 }), q = flyZone(crossings(e.com, e.calib, e.markers), e.com, { fps: 240, calib: e.calib }); near(q.time.err, 0.010, 0.002); near(q.speed.err / q.speed.value, 0.01, 0.002);
});

test('分段的 ± 手算；第一個標記沒有前一段；沒有第一個動作就沒有從起點算的時間', () => {
  const L = line(), c = crossings(L.com, L.calib, L.markers), s = splits(c, { tStart: 0.1, fps: 240, calib: L.calib });
  assert.equal(s[0].segment.value, null); assert.ok(!s[0].segment.show && s[0].segment.reason);
  near(s[1].segment.value, 10 / 9, 1e-9); near(s[1].segment.err, flyZone(c, L.com, { fps: 240, calib: L.calib }).time.err, 1e-12);
  near(s[1].fromStart.value, 12 / 9 - 0.1, 1e-9);
  near(s[1].fromStart.err, Math.sqrt(UNCERT_DEFAULTS.onsetSec ** 2 + (0.3 / 240) ** 2 + (0.03 ** 2 + 0.02 ** 2) / 81 + (0.0125 * 5 / 9) ** 2), 1e-6);
  for (const tStart of [null, undefined, NaN]) { const q = splits(c, { tStart, fps: 240, calib: L.calib }); assert.ok(q.every(x => x.fromStart.value === null && !x.fromStart.show && x.fromStart.reason)); }
  const early = splits(c, { tStart: 0.5, fps: 240, calib: L.calib }); assert.equal(early[0].fromStart.value, null, '第一個動作之前就過了標記');
  assert.deepEqual(splits([], {}), []);
});

test('平面誤差、質心誤差缺一個就算不出 ±：不顯示，不當成 0', () => {
  for (const f of [(L) => { L.calib.parts.plane = null; }, (L) => { delete L.calib.parts; }, (L) => { L.com.sdM = null; }]) {
    const L = line(); f(L); const c = crossings(L.com, L.calib, L.markers), z = flyZone(c, L.com, { fps: 240, calib: L.calib }), s = splits(c, { tStart: 0.1, fps: 240, calib: L.calib });
    for (const e of [z.time, z.speed, s[1].segment, s[1].fromStart]) assert.ok(e.err === null && !e.show, JSON.stringify(e.reason));
  }
});

test('區頭、區尾與「還在加速」：差 > 0.3 m/s 而且超過兩者合併的 ±', () => {
  const at = (dv, vErr = 0.1) => { const L = line({ dv, v: 8, sec: 2.5 }); L.com.vErr.fill(vErr); const c = crossings(L.com, L.calib, L.markers); return flyZone(c, L.com, { fps: 240, calib: L.calib }); };
  assert.equal(at(0).accelerating, false); assert.equal(at(0.24).accelerating, false); assert.equal(at(0.3).accelerating, true); assert.equal(at(0.3, 0.5).accelerating, false); assert.equal(at(-1).accelerating, false);
  const z = at(0.5); assert.ok(z.vExit.value > z.vEntry.value + 0.4 && z.vEntry.err === 0.1);
  const L = line({ dv: 1 }), c = crossings(L.com, L.calib, L.markers); L.com.v = null; L.com.vErr = null;
  assert.equal(flyZone(c, L.com, { fps: 240, calib: L.calib }).accelerating, null);
});

test('少於兩個標記、有一個沒通過 → null', () => {
  const L = line({ sec: 0.8 }), c = crossings(L.com, L.calib, L.markers);
  assert.equal(flyZone(c, L.com, { fps: 240, calib: L.calib }), null); assert.equal(flyZone(c.slice(0, 1), L.com, { fps: 240, calib: L.calib }), null); assert.equal(flyZone([], L.com, {}), null);
});

test('往左跑、公尺數往反方向變：時間都是正的、區頭是先通過的那一個', () => {
  for (const dir of [1, -1]) {
    const d = flyRun({ dir, fps: 120 }), k = knownCalib(d), flip = { ...k, toM: (x, y) => 10 - k.toM(x, y) }, mk = d.markers.map(m => ({ ...m, m: 10 - m.m }));
    for (const [cal, m] of [[k, d.markers], [flip, mk]]) {
      const r = run(d, cal, m), z = flyZone(r.cross, r.com, r.o), s = splits(r.cross, { tStart: null, ...r.o });
      near(z.time.value, 10 / 9, 0.01); near(s[1].segment.value, 10 / 9, 0.01); near(z.vEntry.value, 9, 0.3); assert.ok(z.time.err > 0);
    }
  }
});

test('T-SPL：標記之間的時間，120 fps ≤ 0.010 s（真值用不同的節段參數）', (t) => {
  for (const [name, mk] of [['起跑 0／2.5／5 m', (o) => synthRun({ mode: 'start', ...o })], ['30 m 加速 0／5／10／20／30 m', startRun30]]) for (const [shape, extra] of [['理想', {}], ['非理想', NONIDEAL]]) {
    let worst = 0;
    for (let seed = 1; seed <= 8; seed++) { const r = run(mk({ fps: 120, seed, truthSet: seed % 2 ? 'M' : 'F', ...extra })); const s = splits(r.cross, { tStart: null, ...r.o }); s.slice(1).forEach((q, i) => { assert.ok(q.segment.value != null); worst = Math.max(worst, Math.abs(q.segment.value - (r.truth[i + 1] - r.truth[i]))); }); }
    t.diagnostic(`${name}（${shape}）：最大 ${worst.toFixed(4)} s`); assert.ok(worst <= 0.010, `${name} ${shape} ${worst}`);
  }
});

test('T-FLY：10 m、9 m/s：≥ 120 fps ≤ 0.010 s、30／60 fps ≤ 0.020 s、速度 ≤ 1.5 %', (t) => {
  for (const [shape, extra] of [['理想', {}], ['非理想', NONIDEAL]]) for (const fps of [240, 120, 60, 30]) {
    let wt = 0, wv = 0;
    for (let seed = 1; seed <= 6; seed++) { const r = run(flyRun({ fps, seed, truthSet: seed % 2 ? 'M' : 'F', ...extra })), z = flyZone(r.cross, r.com, r.o), T = r.truth[1] - r.truth[0]; wt = Math.max(wt, Math.abs(z.time.value - T)); wv = Math.max(wv, Math.abs(z.speed.value / (10 / T) - 1)); }
    t.diagnostic(`${shape} ${fps} fps：時間 ${wt.toFixed(4)} s、速度 ${(wv * 100).toFixed(2)} %`);
    assert.ok(wt <= (fps >= 120 ? 0.010 : 0.020) && wv <= 0.015, `${shape} ${fps}：${wt} ${wv}`);
  }
});

test('T-COV splitSeg、splitStart、flyTime、flySpeed：± 的 2σ 涵蓋 ≥ 90 %（形狀開與關、標記點歪 2 像素、跑者偏離 σ = 0.15 m）', (t) => {
  const shapes = [{}, ...Object.entries({ ...NONIDEAL, zDrift: 0.02 }).map(([k, v]) => ({ [k]: v })), { accelRamp: 0.15 }, { ...NONIDEAL, zDrift: 0.02 }];
  // 偏離標記線的量用常態分布的分位點，不用亂數：8 個種子剛好代表 σ = 0.15 m 的分布
  const zq = [-1.53, 0.16, 0.89, -0.49, 1.53, -0.16, -0.89, 0.49], A = {}, per = {};
  const add = (k, e, x) => { const a = (A[k] ??= { n: 0, hit: 0, e2: 0, sd: 0 }); a.n++; a.hit += Math.abs(e) <= 2 * x.err; a.e2 += e * e; a.sd += x.err; };
  shapes.forEach((sh, si) => { for (const fps of [120, 60]) for (let seed = 1; seed <= 8; seed++) {
    const o = { fps, seed: seed + 10 * si, truthSet: seed % 2 ? 'M' : 'F', runnerZ: 0.15 * zq[(seed + si) % 8], ...sh };
    const f = flyRun(o), mf = markerCalib(f, { seed: o.seed }), r = run(f, mf.calib, mf.markers), z = flyZone(r.cross, r.com, r.o), T = r.truth[1] - r.truth[0];
    add('flyTime', z.time.value - T, z.time); add('flySpeed', z.speed.value - 10 / T, z.speed);
    const s = synthRun({ mode: 'start', ...o }), ms = markerCalib(s, { seed: o.seed }), q = run(s, ms.calib, ms.markers);
    const st = analyzeSprint(s.frames, { mode: 'start', markers: ms.markers, fps, width: s.width, tier: 'full', keepDet: true }).internal.start;
    splits(q.cross, { tStart: st.tFirstMove, ...q.o }).forEach((x, i) => { if (i) { const e = x.segment.value - (q.truth[i] - q.truth[i - 1]), w = (per[si] ??= [0, 0]); add('splitSeg', e, x.segment); w[1]++; if (Math.abs(e) <= 2 * x.segment.err) w[0]++; } add('splitStart', x.fromStart.value - (q.truth[i] - s.truth.start.tFirstMove), x.fromStart); });
  } });
  // 上線分級看得到的項目：每一種形狀單獨看也要 ≥ 90 %（gates.js 的 GATES）
  const worst = Math.min(...Object.values(per).map(([h, n]) => h / n)); t.diagnostic(`splitSeg 最不利的形狀：${(100 * worst).toFixed(1)} %`); assert.ok(worst >= 0.9, `splitSeg ${worst}`);
  for (const [k, a] of Object.entries(A)) {
    const e = Math.sqrt(a.e2 / a.n), sd = a.sd / a.n;
    t.diagnostic(`${k}：涵蓋率 ${(100 * a.hit / a.n).toFixed(1)} %（${a.n}）；± 平均 ${sd.toFixed(4)}、均方根誤差 ${e.toFixed(4)}`);
    assert.ok(a.hit / a.n >= 0.9, `${k} ${a.hit / a.n}`); assert.ok(sd < 3 * e, `${k} 偏保守`);
  }
});

test('閘門：飛行區與分段在幀率、比例尺、模式的邊界兩側（數字不在結果物件裡）', () => {
  const L = line(), c = crossings(L.com, L.calib, L.markers), z = flyZone(c, L.com, { fps: 240, calib: L.calib }), s = splits(c, { tStart: 0.1, fps: 240, calib: L.calib });
  const ctx = (o) => ({ tier: 'full', fps: 240, scaleKind: 'markers', scaleRel: 0.02, mode: 'flyzone', ...o });
  for (const [key, e, o, on] of [['flyTime', z.time, { fps: 24 }, true], ['flyTime', z.time, { fps: 23 }, false], ['flySpeed', z.speed, { scaleRel: 0.10 }, true], ['flySpeed', z.speed, { scaleRel: 0.101 }, false], ['flyTime', z.time, { scaleKind: 'height' }, false], ['flyTime', z.time, { tier: undefined }, false],
    ['splitStart', s[1].fromStart, { mode: 'start', fps: 50 }, true], ['splitStart', s[1].fromStart, { mode: 'start', fps: 49 }, false], ['splitSeg', s[1].segment, { fps: 24 }, true]]) {
    const g = gateEst(key, ctx(o), e); assert.equal(g.show, on, `${key} ${JSON.stringify(o)}`); assert.equal(g.value === null, !on);
  }
});

test('接進 session-v2：校正換成已知比例尺時，飛行區、分段、速度曲線都有數字而且接近真值', async () => {
  const c = sprintCopy({ 'calib.js': `import { buildGround } from './ground.js';\nexport const fitGroundLine = () => null;\nexport function buildCalib(o) { const G = buildGround(o.markers, o.width);
    return { kind: 'markers', ok: true, toM: (x) => G.toMeters(x), toMeters: G.toMeters, groundY: G.groundY, span: G.span, scaleRel: () => 0.02, parts: { marker: 0.005, plane: 0.0125, persp: 0, height: null }, yawDeg: 0, D: null, warnings: [], noLength: null, marks: o.markers, width: o.width, v1Ground: null }; }` });
  try {
    const { analyzeSprintV2 } = await c.load('session-v2.js');
    const d = flyRun({ fps: 120 }), r = analyzeSprintV2(d.frames, { mode: 'flyzone', markers: d.markers, width: d.width, tier: 'full' });
    assert.ok(r.ok && r.com.source === 'com' && r.com.level === 'estimate'); near(r.fly.time.value, d.truth.cross(10) - d.truth.cross(0), 0.01); near(r.fly.speed.value, 9, 0.135); assert.equal(r.fly.accelerating, false);
    assert.ok(r.com.v.length === d.frames.length && !('sexDiffPx' in r.com));
    const s = synthRun({ mode: 'start', fps: 120 }), q = analyzeSprintV2(s.frames, { mode: 'start', markers: s.markers, width: s.width, tier: 'full' });
    q.splits.slice(1).forEach(x => { assert.ok(x.segment.show && x.fromStart.show); near(x.fromStart.value, s.truth.cross(x.m) - s.truth.start.tFirstMove, 0.03); });
    const pub = analyzeSprintV2(d.frames, { mode: 'flyzone', markers: d.markers, width: d.width });
    assert.ok(pub.com.v === null && pub.fly.time.value === null && pub.fly.speed.value === null);
  } finally { c.dispose(); }
});
