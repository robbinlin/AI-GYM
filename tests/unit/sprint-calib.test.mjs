// 短跑 v2 的校正（docs/sprint/SPEC_V2.md 第 4 節、11.2 的 T-CAL1–5、T-GATE、T-COV）。全部是合成資料。
// 單一公式的檢查在 sprint-mutation-p2.mjs（同時給「故意改壞」用），這裡跑全部的檢查，加上範圍比較大的格子與整條流程。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, scene, scaleErr } from './sprint-mutation-p2.mjs';
import { rng } from '../../js/sports/shared/rng.js';
import { buildCalib } from '../../js/sports/sprint/calib.js';
import { buildGround } from '../../js/sports/sprint/ground.js';
import { synthCalib, heightFor } from '../../js/sports/sprint/synth-calib.js';
import { synthSprint } from '../../js/sports/sprint/synth.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { analyzeSprint } from '../../js/sports/sprint/session.js';

const copy = { load: (f) => import(`../../js/sports/sprint/${f}`) };
for (const [name, fn] of CHECKS.filter(([n]) => !/modeRefusal|姿勢轉接/.test(n))) test(`sprint 校正：${name}`, () => fn(copy));

const run = (o, a = {}) => { const d = synthCalib({ mode: 'fly', fps: 120, steps: 6, clip: true, ...o }); return [d, analyzeSprintV2(d.frames, { mode: 'pass', markers: d.markers, width: d.width, tier: 'full', ...a })]; };
/** 真的著地點（畫面內的）換算出來的每一步步長對真值的相對誤差，與 calib 說的相對誤差。 */
const steps = (d, c) => {
  const p = d.truth.contacts.map(k => ({ X: k.toe, x: d.image(k.toe, 0, d.runnerZ)[0] })).filter(k => k.x > 30 && k.x < d.width - 30);
  return p.slice(1).map((k, i) => ({ e: Math.abs(c.toMeters(k.x) - c.toMeters(p[i].x)) / Math.abs(k.X - p[i].X) - 1, rel: Math.max(c.scaleRel(k.x), c.scaleRel(p[i].x)) }));
};

test('T-CAL1 放法 (b)：跑者偏道中央 ±0.3 m、鏡頭 8 m，每一步 ≤ 1.5 %（走完整流程）', () => {
  for (const runnerZ of [-0.3, 0.3]) for (const seed of [3, 4, 5]) for (const mode of ['fly', 'start']) {
    const [d, r] = run({ place: 'b', runnerZ, seed, mode, fps: 240 }, { mode: mode === 'fly' ? 'pass' : 'start' });
    for (const { e } of steps(d, r.calib)) assert.ok(Math.abs(e) <= 0.015, `${runnerZ} ${seed} ${mode}：${e}`);
    // 不修正（把中點當成跑者的線）會差 0.3 ÷ 8
    const mid = buildGround(d.markers.map(p => ({ x: (p.x + p.xFar) / 2, y: (p.y + p.yFar) / 2, m: p.m })), d.width);
    assert.ok(steps(d, { toMeters: mid.toMeters, scaleRel: () => 0 }).every(s => Math.abs(s.e) > 0.03));
  }
});
test('T-CAL2 放法 (c)：偏 0.61 m，修正後 ≤ 1.5 %、不修正 ≥ 6 %', () => {
  for (const side of ['near', 'far']) for (const seed of [3, 4, 5]) {
    const o = { place: 'c', side, seed }, d = synthCalib({ mode: 'fly', fps: 120, steps: 6, clip: true, ...o }), [, r] = run(o, { D: { value: d.D } });
    for (const { e } of steps(d, r.calib)) assert.ok(Math.abs(e) <= 0.015, `${side}：${e}`);
    const raw = buildGround(d.markers, d.width);
    for (const { e } of steps(d, { toMeters: raw.toMeters, scaleRel: () => 0 })) assert.ok(Math.abs(e) >= 0.06 && Math.sign(e) === (side === 'near' ? -1 : 1), `${side} 不修正：${e}`);
  }
});
test('T-CAL4 身高換算：± 涵蓋身體比例和 K 不一致 ±5 % 的情況；上線分級不給長度', () => {
  for (const err of [-0.05, 0, 0.05]) for (const yawDeg of [0, 10]) {
    const [d, r] = run({ yawDeg, clip: 0.1 }, { markers: null, heightM: heightFor(0.77, err) });
    assert.ok(r.calib.kind === 'height' && r.quality.lengthOk);
    for (const { e, rel } of steps(d, r.calib)) assert.ok(Math.abs(e - ((1 / (1 + err)) - 1)) <= 0.05 && Math.abs(e) <= 2 * rel, `${err} ${yawDeg}：${e}`);
  }
  const [, r] = run({}, { markers: null, heightM: heightFor(0.77), tier: undefined });
  assert.ok(r.ok && r.calib.noLength.id === 'height_hidden' && r.base.steps.every(s => s.lengthM === null));
});

test('T-CAL5 4.7 的拒絕：每一條各有觸發與不觸發（其餘在單項檢查裡）', () => {
  const idOf = (a) => buildCalib(a).noLength?.id ?? null;
  const base = scene({}), mk = (fn) => ({ ...base.args, markers: base.markers.map(fn) });
  // v1 的條件原樣
  assert.equal(idOf(mk((p, i) => (i === 1 ? { ...p, m: 4.6 } : p))), 'residual');            // 隱含偏轉 > 15°
  assert.equal(idOf(mk((p, i) => (i === 1 ? { ...p, m: 0 } : p))), 'same_m');
  assert.equal(idOf(mk((p) => ({ ...p, x: 600, y: 500 }))), 'overlap');
  assert.equal(idOf({ ...base.args, markers: base.markers.slice(0, 1) }), 'few');
  const four = scene({ marks: [0, 1.5, 3, 5] });
  assert.equal(idOf(four.args), null);
  assert.equal(idOf({ ...four.args, markers: four.markers.map((p, i) => (i === 2 ? { ...p, m: 3.3 } : p)) }), 'residual');    // 殘差 > 5 cm
  // 鏡頭移動由 v1 判斷，v2 一樣不給長度
  const d = base; const r = analyzeSprintV2(d.frames, { mode: 'pass', markers: d.markers, width: d.width, tier: 'full', cam: { known: true, moving: true } });
  assert.ok(r.ok && !r.quality.lengthOk && r.steps.every(s => s.m.length.value === null));
  // 兩端沒點在跑者那一道：不給；腳只是踩出去一點：警告
  const b = scene({ place: 'b' });
  assert.equal(idOf(b.args), null);
  assert.equal(idOf({ ...b.args, markers: b.markers.map((p, i) => (i === 0 ? { ...p, y: p.y + 120, yFar: p.yFar + 120 } : p)) }), 'cross_miss');
  const out = scene({ place: 'b', runnerZ: 1.1 }), co = buildCalib(out.args);
  assert.ok(co.ok && co.warnings.some(w => w.id === 'cross_outside'));
  for (const [x1, x2] of [[0, 2], [2, 5]]) assert.ok(Math.abs(scaleErr(out, co, x1, x2)) <= 0.015);
  // 身高換算
  const H = (o, fn) => { const s = scene(o); return { ...s.args, markers: null, heightM: heightFor(0.77), frames: fn ? s.frames.map(fn) : s.frames }; };
  assert.equal(idOf(H({})), null); assert.equal(idOf({ ...H({}), heightM: undefined }), 'no_markers'); assert.equal(idOf({ ...H({}), heightM: 0 }), 'no_markers');
  const hide = (lo, hi) => (f) => (f.lm && f.lm[23][0] > lo && f.lm[23][0] < hi ? { ...f, lm: f.lm.map((p, i) => (i === 11 ? [p[0], p[1], p[2], 0.3] : p)) } : f);
  assert.equal(idOf(H({}, hide(420, 1280))), 'height_cover'); assert.equal(idOf(H({}, hide(700, 1000))), null);
  assert.equal(idOf(H({ yawDeg: 15, clip: 0.05 })), 'height_ends'); assert.equal(idOf(H({ yawDeg: 9, clip: 0.1 })), null);
  assert.equal(idOf(H({ noiseFrac: 0.05 })), 'height_spread'); assert.equal(idOf(H({ noiseFrac: 0.01 })), null);
});

test('T-GATE 比例尺 10 %：走完整流程，超過的一側結果物件裡沒有任何長度與速度', () => {
  const lens = (D) => { const [, r] = run({}, { D: { value: D, sd: 0.01 } }); return r; };
  const ok = lens(1.9), no = lens(1.4);
  assert.ok(ok.quality.lengthOk && ok.quality.scaleRel < 0.10 && ok.base.steps[0].lengthM > 0);
  assert.ok(!no.quality.lengthOk && no.calib.noLength.id === 'scale' && no.calib.toMeters === null && no.calib.parts.plane > 0.10);
  assert.ok(no.base.steps.every(s => s.lengthM === null && s.speed === null) && no.base.contacts.every(c => c.xM === null) && no.base.steps[0].freq > 0);
  assert.ok(no.base.quality.problems.some(p => p.id === 'ground_scale'));
});

test('T-COV 步長：各種放法、標記數、傾斜、偏轉、偏離、點選與皮尺誤差下，真值落在 ±2σ 內 ≥ 90 %', () => {
  const R = rng(2024), g = () => { let u = 0; for (let i = 0; i < 12; i++) u += R(); return u - 6; };
  const T = {}, put = (k, l) => { const t = (T[k] ??= { n: 0, in: 0, rel: 0, e2: 0 }); for (const s of l) { t.n++; t.in += Math.abs(s.e) <= 2 * s.rel; t.rel += s.rel; t.e2 += s.e ** 2; } };
  for (let i = 0; i < 12; i++) for (const rollDeg of [0, 3]) {
    const o = { rollDeg, clickPx: 2, tapeM: 0.01, clickSeed: 100 + i, seed: 3 + i, side: i % 2 ? 'near' : 'far', ...(i % 4 < 2 ? {} : { landingCurv: 0.5, swingScale: 0.6 }) };
    for (const [marks, yaws] of [[[0, 2.5, 5], [0, 5, -10]], [[0, 5], [0, 3, -3]]]) for (const yawDeg of yaws) for (const [place, sd] of [['a', 0.15], ['b', 0.3], ['c', 0.2]]) {
      const toeLiftM = i % 3 === 2 ? 0.02 : 0, p = { ...o, toeLiftM, marks, yawDeg, place, runnerZ: g() * sd }, D = synthD(p) * (1 + 0.1 * g());
      const [d, r] = run(p, { D: i % 3 ? { value: D } : null });
      if (r.ok && !r.calib.noLength) for (const k of [`${marks.length} 個標記 (${place})`, `偏轉 ${Math.abs(yawDeg)}°`, `傾斜 ${rollDeg}°`, i % 4 < 2 && !toeLiftM ? '理想形狀' : '非理想形狀', ...(toeLiftM ? [`腳尖點高 2 公分 (${place})`] : [])]) put(k, steps(d, r.calib));
    }
    for (const yawDeg of [0, 8]) { const [d, r] = run({ ...o, yawDeg, clip: 0.05 }, { markers: null, heightM: heightFor(0.77, 0.05 * g()) }); if (!r.calib.noLength) put('身高換算', steps(d, r.calib)); }
  }
  for (const [k, t] of Object.entries(T)) {
    const rel = t.rel / t.n, rms = Math.sqrt(t.e2 / t.n), line = `${k}：n = ${t.n}，涵蓋 ${(100 * t.in / t.n).toFixed(1)} %，± ${(100 * rel).toFixed(1)} %，均方根誤差 ${(100 * rms).toFixed(1)} %`;
    if (process.env.REPORT) console.log(line);
    assert.ok(t.n >= 60 && t.in / t.n >= 0.90 && rel < 3 * rms, line);
  }
});
const synthD = (o) => 8 - (o.place === 'c' ? (o.side === 'near' ? 0.61 : -0.61) : 0);

test('沒有標記、鏡頭傾斜 3°：v2 入口用斜線，觸地次數全對、著地時刻 ≤ v1 門檻；v1 入口不變', () => {
  for (const fps of [240, 120, 60, 30]) for (const rollDeg of [0, 3, -3]) {
    const d = synthCalib({ mode: 'fly', fps, steps: 6, rollDeg }), r = analyzeSprintV2(d.frames, { mode: 'pass', width: d.width, tier: 'full' });
    assert.equal(r.base.contacts.length, 6, `${fps} ${rollDeg}`);
    if (fps >= 120) r.base.contacts.forEach((c, i) => assert.ok(Math.abs(c.tTouch - d.truth.contacts[i].tTouch) <= (fps === 240 ? 0.006 : 0.012), `${fps} ${rollDeg} 第 ${i + 1} 次`));
  }
});
test('v1 的 markers 放法 (a) 走 v2：三種模式、有沒有偏轉，步長逐位相同', () => {
  for (const [m2, m1] of [['start', 'start'], ['pass', 'fly']]) for (const yawDeg of [0, 7]) {
    const d = synthSprint({ mode: m1, yawDeg }), a = { markers: d.markers, width: d.width, tier: 'full' };
    assert.deepEqual(analyzeSprintV2(d.frames, { ...a, mode: m2 }).base.steps.map(s => s.lengthM), analyzeSprint(d.frames, { ...a, mode: m1 }).steps.map(s => s.lengthM));
  }
});
test('不改傳進來的標記與影格；放法缺了遠端就當成 (a)', () => {
  const d = scene({ place: 'b' }), before = JSON.stringify(d.markers); buildCalib(d.args); assert.equal(JSON.stringify(d.markers), before);
  const c = buildCalib({ ...d.args, markers: d.markers.map(({ xFar, yFar, ...p }) => p) });
  assert.equal(c.v1Ground, null);
});
test('sprint 校正：沒有被拒絕的標記校正一定有數字的 parts.plane（分段與飛行區的 ± 靠它；沒有就不顯示）；身高換算沒有標記平面，是 null', () => {
  const D8 = { value: 8, sd: 0.8 }; let n = 0;
  for (const place of ['a', 'b', 'c', ['a', 'b', 'a']]) for (const marks of [[0, 5], [0, 2.5, 5]]) for (const D of [null, D8]) for (const preset of [null, 'any']) for (const dir of [1, -1]) {
    if (Array.isArray(place) && marks.length !== 3) continue;
    const [, r] = run({ place, marks, dir }, { D, preset }), tag = JSON.stringify([place, marks, D, preset, dir]);
    if (!r.quality.lengthOk) continue;
    n++;
    assert.ok(Number.isFinite(r.calib.parts.plane) && r.calib.parts.plane > 0, tag); assert.ok(r.splits.filter(s => s.segment.show).length >= 1, tag);
  }
  assert.ok(n >= 45, `只檢查到 ${n} 組`);
  const [, h] = run({}, { markers: null, heightM: heightFor(0.77) }); assert.ok(h.quality.lengthOk && h.calib.parts.plane === null && h.splits.length === 0);
});
