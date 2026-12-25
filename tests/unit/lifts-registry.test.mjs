// 動作登記表與 L0 重構的等價檢查（docs/lifts/SPEC.md 4.3）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXERCISES, EXERCISE_IDS, getExercise, menuOptions, JUMP_ID, MODULES, legacyOf } from '../../js/core/exercises/index.js';
import { makeDemoRaw } from '../../js/core/demo.js';
import { computeResults, repsToCsv, summaryText } from '../../js/core/session.js';
import { digest, synthBarRaw } from './lifts-baseline-util.mjs';
import { V1RM_DEFAULT } from '../../js/core/lvp.js';
import { barAnchor } from '../../js/core/plate-init.js';
import { computeBaseline } from './lifts-baseline-util.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('每個動作模組的欄位齊全', () => {
  for (const id of EXERCISE_IDS) {
    const e = EXERCISES[id];
    assert.equal(e.id, id);
    for (const k of ['name', 'label']) assert.ok(typeof e[k] === 'string' && e[k].length, `${id}.${k}`);
    assert.ok(['rep', 'olympic'].includes(e.kind), `${id}.kind`);
    assert.ok(['full', 'numbers', 'off'].includes(e.release), `${id}.release`);
    assert.ok(e.minRomM > 0, `${id}.minRomM`);
    assert.ok(e.v1rm === null || e.v1rm > 0, `${id}.v1rm`);
    for (const c of ['poseDiag', 'repScore', 'poseOnly', 'live', 'lvp', 'footRef']) assert.equal(typeof e.capabilities[c], 'boolean', `${id}.capabilities.${c}`);
    for (const f of ['barAnchor', 'segment', 'poseMetrics', 'diagnose']) assert.equal(typeof e[f], 'function', `${id}.${f}`);
    for (const f of ['score', 'csv', 'summary', 'demo']) assert.ok(e[f] === null || typeof e[f] === 'function', `${id}.${f}`);
    assert.ok(Array.isArray(e.guide) && e.guide.length >= 3, `${id}.guide`);
    assert.ok(e.tracker && 'searchR' in e.tracker, `${id}.tracker`);
    assert.equal(typeof e.thresholds, 'object');
    if (e.kind === 'olympic') { assert.equal(typeof e.analyze, 'function'); assert.equal(e.v1rm, null); assert.equal(e.capabilities.lvp, false); }
  }
  assert.ok(!(JUMP_ID in EXERCISES));
  assert.equal(getExercise('none').id, 'other');
  assert.equal(getExercise(undefined).id, 'other');
});

test('L0：示範資料與合成軌跡的 computeResults、CSV、摘要和重構前逐位相同', () => {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/lifts/squat_baseline.json'), 'utf8'));
  const now = computeBaseline();
  for (const k of Object.keys(base)) assert.deepStrictEqual(now[k], base[k], k);
});

test('L0：負荷–速度的預設 v1RM 表和重構前相同（奧舉不在表裡）', () => {
  assert.deepEqual(V1RM_DEFAULT, { squat: 0.30, bench: 0.17, deadlift: 0.25, other: 0.30 });
});

test('L0：自動找槓片的參考點：深蹲用肩，其他動作用手腕（函式簽名不變）', () => {
  const lm = Array.from({ length: 33 }, (_, i) => [i * 10, i * 5, 0, 0.9]);
  assert.deepEqual(barAnchor(lm, 'squat', 'L'), { x: 110, y: 55 });
  assert.deepEqual(barAnchor(lm, 'squat', 'R'), { x: 120, y: 60 });
  for (const ex of ['bench', 'deadlift', 'snatch', 'cnj', 'other', 'cmj', undefined]) {
    const a = barAnchor(lm, ex, 'L');
    assert.ok(Math.abs(a.x - 155) < 1e-9 && Math.abs(a.y - 77.5) < 1e-9, String(ex));
  }
});

test('選單：值和舊設定相同、垂直跳在最後、「不上線」的動作不出現', () => {
  const vals = menuOptions().map(o => o.value);
  for (const v of ['squat', 'bench', 'deadlift', 'other', 'cmj']) assert.ok(vals.includes(v), v);
  assert.equal(vals[vals.length - 1], 'cmj');
  for (const id of EXERCISE_IDS) assert.equal(vals.includes(id), !(EXERCISES[id].kind === 'olympic' && EXERCISES[id].release === 'off'), id);
  for (const o of menuOptions()) if (o.value !== 'cmj') assert.equal(o.text, getExercise(o.value).label);
});

test('L0：介面與核心不再用 exercise === "squat" 分支（只剩查表）', () => {
  const files = [
    ...fs.readdirSync(path.join(ROOT, 'js/core')).filter(f => f.endsWith('.js')).map(f => 'js/core/' + f),
    ...fs.readdirSync(path.join(ROOT, 'js/core/exercises')).filter(f => f.endsWith('.js') && f !== 'squat.js').map(f => 'js/core/exercises/' + f),
    ...fs.readdirSync(path.join(ROOT, 'js/app')).filter(f => /^lift-.*\.js$/.test(f)).map(f => 'js/app/' + f),
    'js/app/analyze.js',
  ];
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/=== 'squat'|!== 'squat'/.test(src), f);
  }
});

test('上線分級「不上線」的臥推、硬舉：退回重構前的行為（數字、CSV、摘要逐位相同）', () => {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/lifts/legacy_bench_deadlift.json'), 'utf8'));
  for (const ex of ['bench', 'deadlift']) {
    const mod = legacyOf(MODULES[ex]);
    assert.ok(mod.label.includes('只有速度'));
    for (const [nm, raw] of [['demo', (() => { const r = makeDemoRaw(); r.settings.exercise = ex; return r; })()], ['synth', synthBarRaw(ex, 30)]]) {
      const res = computeResults(raw, { module: mod });
      const o = { res: digest(res), csv: repsToCsv(res, { loadKg: 100 }), summary: summaryText(res, { loadKg: 100 }) };
      assert.deepStrictEqual(o, base[nm + '_' + ex], nm + ' ' + ex);
    }
  }
});
