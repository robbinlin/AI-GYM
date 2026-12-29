// 短跑 v2 的資料契約（docs/sprint/SPEC_V2.md 第 10 節、12 節 P0）。全部是合成資料。
// 各包都已經換成真的模組：形狀、不外流、不顯示就沒有數字永遠要通過，也不可以再出現【樁檔】。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { synthSprint, demoSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { analyzeSprint } from '../../js/sports/sprint/session.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { GATES } from '../../js/sports/sprint/gates.js';
import { sprintCsvV2 } from '../../js/sports/sprint/export.js';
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
    if (!r.ok) { assert.ok(mode === 'flyzone' && r.refused.id.startsWith('fly_'), `${tag} 被拒絕：${r.refused.text}`); continue; }     // 只有飛行區的模式需求可以拒絕這組標記
    checkShape(r, mode);
    walk(r, (k, v, p) => { assert.ok(!['internal', 'det', 'tracks', 'per', 'hraw', 'v1Ground', 'footSd', 'sdM'].includes(k), `${tag}：內部資料 ${p}`); if (!tier && k === 'tOff') assert.equal(v, null, `${tag}：${p}`); });
    for (const [p, e] of ests(r)) if (!e.show) assert.ok(e.value === null && e.err === null && !Object.keys(e.inputs).length, `${tag}：${p} 不顯示但留著數字`);
  }
});
test('sprint v2 契約：沒有任何模組還是樁檔（e2e 的替身因此不會啟用）', () => {
  assert.deepEqual(fs.readdirSync(SPRINT).filter(f => f.endsWith('.js') && isStub(f)), []);
});
test('sprint v2 契約：由右往左跑（標記沿跑的方向遞增或遞減）→ v2 的速度、著地距離、前傾都是往跑的方向為正，和由左往右相同；v1 反號的欄位不外流到輸出', () => {
  const near = (a, b, tol, what) => assert.ok(a != null && b != null && Math.abs(a - b) <= tol, `${what}：${a} 對 ${b}`);
  const go = (mode, dir, rev, tier = 'full') => {
    const d = synthSprint({ mode: mode === 'pass' ? 'fly' : 'start', steps: 6, dir }), markers = rev ? d.markers.map(m => ({ ...m, m: 10 - m.m })) : d.markers;
    const r = analyzeSprintV2(d.frames, { mode, markers, width: d.width, tier }); assert.ok(r.ok, `${mode} ${dir} ${rev}`); return r;
  };
  for (const mode of ['start', 'pass']) {
    const L = go(mode, 1, false);
    for (const [dir, rev] of [[-1, false], [-1, true], [1, true]]) {
      const r = go(mode, dir, rev), tag = `${mode} ${dir} ${rev}`, top = (x) => Math.max(...x.com.v.filter(Number.isFinite));
      assert.ok(Math.min(...r.com.v.filter(Number.isFinite)) > -0.3, tag); near(top(r), top(L), 0.3, `${tag} 質心速度`);
      near(r.summary.meanSpeed.value, L.summary.meanSpeed.value, 0.1, `${tag} 平均速度`); near(r.summary.length.value, L.summary.length.value, 0.03, `${tag} 步長`);
      for (const k of mode === 'start' ? ['trunk', 'shank'] : ['trunk']) near(r.steps[1].angles.td[k].value, L.steps[1].angles.td[k].value, 3, `${tag} ${k}`);
      if (mode === 'start') {
        near(r.start.vAtClear.value, L.start.vAtClear.value, 0.15, `${tag} 離地時的速度`); near(r.start.trunkAtClear.value, L.start.trunkAtClear.value, 3, `${tag} 離地時的前傾`);
        near(r.steps[0].m.tdDist.value, L.steps[0].m.tdDist.value, 0.03, `${tag} 著地距離`);
      }
      // v1 的 hip.v、start.vAtClear、touchAheadOfHipM 方向可能是反的（v1 不改）：CSV 的速度欄只能是 v2 的值
      const csv = sprintCsvV2(r).replace(/^\uFEFF/, '').trim().split('\r\n').filter(l => l[0] !== '#').map(l => l.split(',')), at = csv[0].indexOf('速度_公尺每秒');
      const v = csv.slice(1).map(l => l[at]).filter(Boolean).map(Number); assert.ok(v.length > 2 && v.every(x => x > 0), `${tag} CSV ${v}`);
    }
  }
  const src = ['app/sprint-main.js', 'app/sprint-result.js', 'app/sprint-card.js', 'app/sprint-compare.js', 'app/sprint-freeze.js', 'app/sprint-history.js', 'sports/sprint/export.js'].map(f => fs.readFileSync(path.join(SPRINT, '../..', f), 'utf8')).join('\n');
  assert.ok(!/base\??\.hip\b|base\??\.start|touchAheadOfHipM|base\??\.steps\??\.?\[[^\]]+\]\??\.(?!notes|conf)/.test(src), '介面與輸出不讀 v1 的這幾個欄位');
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
