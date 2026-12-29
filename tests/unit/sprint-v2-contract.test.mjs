// 短跑 v2 的資料契約（docs/sprint/SPEC_V2.md 第 10 節、12 節 P0）。全部是合成資料。
// 「樁檔」的檢查只在該檔檔頭還有【樁檔】時跑；各包換成真的之後把那三個字拿掉，其他檢查（形狀、不外流、不顯示就沒有數字）永遠要通過。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { synthSprint, demoSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { analyzeSprint } from '../../js/sports/sprint/session.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { GATES } from '../../js/sports/sprint/gates.js';
import { SPRINT } from './sprint-mutation-util.mjs';
import { ests, walk } from './sprint-mutation-p0.mjs';

const isStub = (f) => fs.readFileSync(path.join(SPRINT, f), 'utf8').includes('【樁檔】');
const API = {                                   // 第 10 節的介面：檔案 → 匯出（f＝函式與最少的參數個數）
  'uncert.js': { UNCERT_DEFAULTS: 'object', eventInputs: 2, footSigma: 2, keypointSigma: 2 },
  'stride.js': { strideMetrics: 1, strideSummary: 1, startMetrics: 1 },
  'angles.js': { ANGLE_KEYS: 'object', anglesAt: 3 },
  'asym.js': { asymmetry: 1 },
  'sanity.js': { SANITY_RANGES: 'object', sanityCheck: 1 },
  'pose-source.js': { normalizePose: 1 },
  'calib.js': { buildCalib: 0, fitGroundLine: 1 },
  'presets.js': { TRACK_PRESETS: 'object' },
  'modes.js': { MODES: 'object', modeRefusal: 3 },
  'com.js': { SEGMENTS: 'object', comSeries: 1, comSpeed: 2 },
  'zones.js': { crossings: 3, splits: 1, flyZone: 2 },
  'fv.js': { fitMonoExp: 2, fvProfile: 1, fvFromSplits: 1 },
  'gates.js': { GATES: 'object', GATES_VALIDATED: 'object', levelFor: 2 },
  'session-v2.js': { analyzeSprintV2: 1 },
};
test('sprint v2 契約：第 10 節每個檔案的匯出都在、簽名相符', async () => {
  for (const [f, names] of Object.entries(API)) {
    const M = await import(`../../js/sports/sprint/${f}`);
    for (const [n, k] of Object.entries(names)) {
      assert.equal(typeof M[n], typeof k === 'number' ? 'function' : k, `${f} 的 ${n}`);
      if (typeof k === 'number') assert.equal(M[n].length, k, `${f} 的 ${n} 的必要參數個數`);
    }
  }
});

const run = (mode, o = {}, a = {}) => { const d = synthSprint({ mode: mode === 'start' ? 'start' : 'fly', steps: 7, ...o }); return analyzeSprintV2(d.frames, { mode, markers: d.markers, width: d.width, heightM: STATURE_M, ...a }); };
const keys = (o) => Object.keys(o).sort();
const TOP = ['v', 'ok', 'refused', 'mode', 'base', 'pose', 'calib', 'steps', 'asym', 'com', 'splits', 'fly', 'start', 'sanity', 'summary', 'quality'].sort();
const isEst = (e, p) => assert.ok(e && 'level' in e && 'show' in e && 'value' in e && 'err' in e && 'reason' in e, `${p} 不是 est`);
const M_KEYS = ['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'tdDist', 'duty', 'fcRatio'];

function checkShape(r, mode) {
  assert.deepEqual(keys(r), TOP);
  assert.ok(r.v === 2 && r.ok && r.refused === null && r.mode === mode && r.base.ok);
  for (const k of ['source', 'model', 'hasFeet', 'hasWorld', 'sigmaKpPx']) assert.ok(k in r.pose, `pose.${k}`);
  for (const k of ['kind', 'ok', 'toM', 'toMeters', 'groundY', 'span', 'scaleRel', 'parts', 'yawDeg', 'D', 'warnings', 'noLength']) assert.ok(k in r.calib, `calib.${k}`);
  assert.deepEqual(keys(r.calib.parts), ['height', 'marker', 'persp', 'plane']);
  assert.ok(r.steps.length >= 3);
  r.steps.forEach((s, i) => {
    assert.ok(s.index === i + 1 && 'AB'.includes(s.foot) && Number.isFinite(s.tTouch) && 'tOff' in s && Array.isArray(s.flags));
    assert.deepEqual(keys(s.m), [...M_KEYS].sort()); for (const k of M_KEYS) isEst(s.m[k], `m.${k}`);
    assert.deepEqual(keys(s.angles), ['mid', 'td', 'to']);
    for (const p of ['td', 'mid', 'to']) { assert.deepEqual(keys(s.angles[p]), ['hip', 'knee', 'shank', 'thigh', 'trunk']); for (const k in s.angles[p]) isEst(s.angles[p][k], `${p}.${k}`); }
  });
  if (mode === 'start') assert.equal(r.asym, null);
  else { assert.deepEqual(keys(r.asym), ['contact', 'flight', 'length', 'stepTime']); for (const a of Object.values(r.asym)) { isEst(a.est, 'asym'); assert.ok(['A', 'B', 'none', 'few', null].includes(a.verdict)); } }
  for (const k of ['t', 'x', 'y', 'xM', 'v', 'vErr', 'source', 'filledPct']) assert.ok(k in r.com, `com.${k}`);
  for (const s of r.splits) { assert.ok(Number.isFinite(s.m)); isEst(s.fromStart, 'fromStart'); isEst(s.segment, 'segment'); }
  if (mode !== 'flyzone') assert.equal(r.fly, null);
  else if (r.fly) for (const k of ['time', 'speed', 'vEntry', 'vExit']) isEst(r.fly[k], `fly.${k}`);
  if (mode !== 'start') assert.equal(r.start, null); else if (r.start) for (const k in r.start) isEst(r.start[k], `start.${k}`);
  assert.ok(Array.isArray(r.sanity));
}

test('sprint v2 契約：三種模式 × 四種幀率 × 兩種分級都是第 10 節的形狀；內部資料不外流；不顯示就沒有數字', () => {
  for (const mode of ['start', 'flyzone', 'pass']) for (const fps of [240, 120, 60, 30]) for (const tier of ['full', undefined]) {
    const r = run(mode, { fps }, { tier }), tag = `${mode} ${fps} ${tier}`;
    if (!r.ok) { assert.ok(!isStub('modes.js'), `${tag} 被拒絕：${r.refused.text}`); continue; }     // P2 的模式需求可能拒絕這組標記
    checkShape(r, mode);
    walk(r, (k, v, p) => { assert.ok(!['internal', 'det', 'tracks', 'per', 'hraw', 'v1Ground', 'footSd', 'sdM'].includes(k), `${tag}：內部資料 ${p}`); if (!tier && k === 'tOff') assert.equal(v, null, `${tag}：${p}`); });
    for (const [p, e] of ests(r)) if (!e.show) assert.ok(e.value === null && e.err === null && !Object.keys(e.inputs).length, `${tag}：${p} 不顯示但留著數字`);
  }
});
test('sprint v2 契約：樁檔狀態下，還沒換成真的的指標全部是 hidden', () => {
  const owner = [[/^\.(steps\.\d+\.m|summary|start)\./, 'stride.js'], [/\.angles\./, 'angles.js'], [/^\.asym\./, 'asym.js'], [/^\.(splits|fly)\./, 'zones.js']];
  for (const mode of ['start', 'flyzone', 'pass']) for (const tier of ['full', undefined]) {
    const r = run(mode, {}, { tier }); if (!r.ok) continue;
    let n = 0;
    for (const [p, e] of ests(r)) { const f = owner.find(([re]) => re.test(p))?.[1]; assert.ok(f, p); n++; if (isStub(f)) assert.equal(e.level, 'hidden', p); }
    assert.ok(n > 100);
    if (isStub('com.js')) assert.ok(r.com.v === null && r.com.source === 'hip');
  }
});
test('sprint v2 契約：放法 (a) 時 base 和 v1 的 analyzeSprint 相同（pass、flyzone 以 fly 呼叫）', () => {
  for (const [mode, m1, o] of [['start', 'start', {}], ['pass', 'fly', {}], ['flyzone', 'fly', {}], ['pass', 'fly', { yawDeg: 8 }]]) for (const tier of ['full', undefined]) {
    const d = synthSprint({ mode: m1, steps: 7, ...o }), a = { markers: d.markers, width: d.width, heightM: STATURE_M, tier, edits: { remove: [2] } };
    const r = analyzeSprintV2(d.frames, { ...a, mode }); if (!r.ok) continue;
    const v1 = analyzeSprint(d.frames, { ...a, mode: m1 }); delete v1.det;
    // P2 可能改用 v1Ground 餵同樣的地面：比數字，不比 ground 物件本身
    delete v1.ground; const b = { ...r.base }; delete b.ground;
    assert.deepEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(v1)), `${mode} ${tier}`);
  }
});
test('sprint v2 契約：拒絕時形狀相同、沒有數字；空的影格不當機；沒有標記只有時間類', () => {
  for (const r of [analyzeSprintV2([], {}), analyzeSprintV2(null, { mode: 'pass' }), run('pass', { camDist: 18 }, { tier: 'full' })]) {
    assert.deepEqual(keys(r), TOP); assert.ok(!r.ok && r.refused.id && r.refused.text); assert.equal(ests(r).length, 0);
    walk(r, (k) => assert.ok(!['internal', 'det', 'v1Ground'].includes(k)));
  }
  const r = run('pass', {}, { markers: null, heightM: undefined, tier: 'full' });
  assert.ok(r.ok && r.calib.kind === 'none' && r.calib.noLength && !r.quality.lengthOk);
  assert.ok(r.base.steps.every(s => s.lengthM === null) && r.steps.every(s => s.m.length.value === null));
});
test('sprint v2 契約：不改傳進來的影格與標記；上線分級的閘門只登記有證據的來源', () => {
  const d = demoSprint({ fps: 60 }), before = JSON.stringify([d.frames, d.markers]);
  analyzeSprintV2(d.frames, { markers: d.markers, width: d.width, tier: 'full' });
  assert.equal(JSON.stringify([d.frames, d.markers]), before);
  assert.deepEqual(Object.keys(GATES), ['mediapipe']);
});
test('sprint 合成器的 project：標記與腳尖投影後和畫面上的位置相同（沒有雜訊）', () => {
  const d = synthSprint({ noiseFrac: 0, yawDeg: 6, fps: 60 });
  for (const m of d.markers) assert.deepEqual(d.project(m.m, 0, 0), [m.x, m.y]);
  const c = d.truth.contacts[2], f = d.frames.find(x => x.t > c.tTouch + 0.02), [x, y] = d.project(c.toe, 0, c.foot ? -0.03 : 0.03);
  assert.ok(Math.hypot(f.lm[31 + c.foot][0] - x, f.lm[31 + c.foot][1] - y) < 1e-9);
});
