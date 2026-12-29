// 短跑 v2 的姿勢來源轉接（docs/sprint/SPEC_V2.md 第 3 節）。合成資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS } from './sprint-mutation-p2.mjs';
import { normalizePose } from '../../js/sports/sprint/pose-source.js';
import { synthSprint } from '../../js/sports/sprint/synth.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';

const copy = { load: (f) => import(`../../js/sports/sprint/${f}`) };
for (const [name, fn] of CHECKS.filter(([n]) => /姿勢轉接/.test(n))) test(`sprint 姿勢來源：${name}`, () => fn(copy));

// 33 點 → 各來源的編號（和 pose-source.js 分開寫的一份）
const HALPE = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 0, 11, 23, 31, 32, 31, 32, 29, 30];
const as = (frames, idx) => frames.map(f => ({ t: f.t, tv: f.tv, lm: f.lm && idx.map(i => [f.lm[i][0], f.lm[i][1], f.lm[i][3]]) }));
const d = synthSprint({ mode: 'fly', fps: 120, steps: 7 }), opts = { mode: 'pass', markers: d.markers, width: d.width, tier: 'full' };

test('sprint 姿勢來源：mediapipe 來回，影格是同一個陣列', () => {
  const r = normalizePose(d.frames, { source: 'mediapipe', model: 'heavy' });
  assert.ok(r.frames === d.frames); assert.deepEqual(r.meta, { source: 'mediapipe', model: 'heavy', hasFeet: true, hasWorld: false });
});
test('sprint 姿勢來源：halpe26 來回，分析結果和 mediapipe 相同；上線分級沒有登記這個來源，全部不顯示', () => {
  const frames = as(d.frames, HALPE), r = normalizePose(frames, { source: 'halpe26' });
  r.frames.forEach((f, k) => { for (const i of [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]) assert.deepEqual([f.lm[i][0], f.lm[i][1], f.lm[i][3]], [0, 1, 3].map(j => d.frames[k].lm[i][j])); });
  const a = analyzeSprintV2(frames, { ...opts, pose: { source: 'halpe26' } }), b = analyzeSprintV2(d.frames, opts);
  assert.deepEqual(a.base.steps.map(s => [s.tTouch, s.lengthM]), b.base.steps.map(s => [s.tTouch, s.lengthM]));
  const rel = analyzeSprintV2(frames, { ...opts, tier: undefined, pose: { source: 'halpe26' } });
  assert.ok(rel.steps.every(s => Object.values(s.m).every(e => e.level === 'hidden')));
});
test('sprint 姿勢來源：coco17 沒有腳點，不做觸地偵測、不當機', () => {
  const frames = as(d.frames, HALPE.slice(0, 17)), r = analyzeSprintV2(frames, { ...opts, pose: { source: 'coco17' } });
  assert.ok(r.ok && !r.pose.hasFeet && !r.pose.hasWorld && r.steps.length === 0 && r.base === null && r.calib.ok);
  for (const [i, f] of normalizePose(frames, { source: 'coco17' }).frames.entries()) for (const k of [11, 23, 25, 27]) assert.deepEqual(f.lm[k].slice(0, 2), d.frames[i].lm[k].slice(0, 2));
});
