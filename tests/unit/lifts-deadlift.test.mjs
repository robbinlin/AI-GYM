// 硬舉：合成資料（有真值）上的指標與每條規則（docs/lifts/SPEC.md 8.1）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDeadliftRaw } from '../../js/core/exercises/synth.js';
import { computeResults, repsToCsv } from '../../js/core/session.js';
import { MODULES } from '../../js/core/exercises/index.js';
// 測完整實作（不論上線分級）
const M = { module: MODULES.deadlift };

const base = { up: 1.1, down: 1.3, top: 0.6, floor: 1.0, hipShoot: 0, barFwd: 0.02, drift: 0.01 };
const set = (o, n = 5) => Array.from({ length: n }, () => ({ ...base, ...o }));
const run = (reps, opts = {}) => { const { raw, truth } = makeDeadliftRaw({ fps: 30, reps, ...opts }); return { res: computeResults(raw, M), truth, raw }; };
const ids = (res) => [...res.diag.main, ...res.diag.notes].map(i => i.id);

for (const fps of [30, 60]) {
  test(`硬舉 5 下（含一下中途停住）@${fps} fps：下數、MV、髖先起、起槓角度、飄離`, () => {
    const { raw, truth } = makeDeadliftRaw({ fps });
    const res = computeResults(raw, M);
    assert.equal(res.reps.length, 5);
    res.reps.forEach((r, i) => {
      const t = truth[i], p = res.poseReps[i];
      assert.ok(Math.abs(r.mv / t.mv - 1) <= 0.04, `rep ${i + 1} MV ${r.mv} vs ${t.mv}`);
      assert.ok(Math.abs(p.hipLead - t.hipLead) <= 0.05, `rep ${i + 1} hipLead ${p.hipLead} vs ${t.hipLead}`);
      assert.ok(Math.abs(p.hipStart - t.hipStart) <= 3, `hip ${p.hipStart} vs ${t.hipStart}`);
      assert.ok(Math.abs(p.kneeStart - t.kneeStart) <= 3, `knee ${p.kneeStart} vs ${t.kneeStart}`);
      assert.ok(Math.abs(p.trunkStart - t.trunkStart) <= 3, `trunk ${p.trunkStart} vs ${t.trunkStart}`);
      assert.ok(Math.abs(p.barDriftCm - t.barDriftCm) <= 1.5, `drift ${p.barDriftCm} vs ${t.barDriftCm}`);
      assert.ok(Math.abs(p.barVsFootStartCm - t.barVsFootStartCm) <= 1.5, `fwd ${p.barVsFootStartCm} vs ${t.barVsFootStartCm}`);
    });
    // 停住那一下算 1 下並標 dl_hitch
    assert.ok(res.reps[4].hitch && res.reps[4].hitchSec > 0.08);
    assert.ok([...res.diag.main, ...res.diag.notes].some(d => d.id === 'dl_hitch' && d.reps.includes(5)));
    assert.ok(res.reps.slice(0, 4).every(r => !(r.hitchSec > 0.08)));
  });
}

const RULES = [
  ['dl_hip_shoot', { hipShoot: 1.0 }, { hipShoot: 0 }],
  ['dl_bar_fwd_start', { barFwd: 0.10 }, { barFwd: 0.02 }],
  ['dl_bar_drift', { drift: 0.10 }, { drift: 0.02 }],
  ['dl_soft_lock', { lockDeficit: 0.25 }, { lockDeficit: 0 }],
  ['dl_over_lean', { lean: -20 }, { lean: -3 }],
  ['dl_hitch', { hitch: true, up: 1.8 }, { hitch: false }],
];
for (const [id, hit, miss] of RULES) {
  test(`硬舉規則 ${id}：門檻上方觸發、下方不觸發`, () => {
    const a = run(set(hit)), b = run(set(miss));
    assert.ok(ids(a.res).includes(id), `${id} should fire: ${ids(a.res)}`);
    assert.ok(!ids(b.res).includes(id), `${id} should not fire: ${ids(b.res)}`);
    if (id !== 'dl_hitch') assert.ok(a.res.diag.main.some(d => d.id === id), '至少 2 下 → 主要問題');
  });
}

test('硬舉：同一問題只有 1 下 → 不列為主要問題', () => {
  const reps = set({}); reps[2] = { ...base, barFwd: 0.10 };
  const { res } = run(reps);
  assert.ok(res.diag.notes.some(d => d.id === 'dl_bar_fwd_start'));
  assert.ok(!res.diag.main.some(d => d.id === 'dl_bar_fwd_start'));
});

test('硬舉：拍攝角度偏離側面太多 → 姿勢規則不評，並說明', () => {
  const { raw } = makeDeadliftRaw({ fps: 30, reps: set({ hipShoot: 1.0, barFwd: 0.10 }) });
  // 遠側的肩、髖往後拉開（像斜角拍），角度估計會變差
  for (const f of raw.frames) for (const i of [11, 23]) f.lm[i][0] -= 90;
  const res = computeResults(raw, M);
  assert.equal(res.view.level, 'poor');
  assert.ok(!ids(res).some(i => ['dl_hip_shoot', 'dl_bar_fwd_start', 'dl_soft_lock', 'dl_over_lean', 'dl_bar_drift'].includes(i)), ids(res).join());
  assert.ok(res.diag.warnings.some(w => w.id === 'view'));
});

test('硬舉：膝蓋看不清楚（可見度不足 70%）→ 姿勢規則不評；勾選相撲站姿 → 姿勢規則不評', () => {
  const { raw } = makeDeadliftRaw({ fps: 30, reps: set({ hipShoot: 1.0 }) });
  for (const f of raw.frames) f.lm[26][3] = 0.2;
  const r1 = computeResults(raw, M);
  assert.ok(!ids(r1).includes('dl_hip_shoot'));
  assert.ok(r1.diag.warnings.some(w => w.id === 'pose_vis'));
  const { raw: raw2 } = makeDeadliftRaw({ fps: 30, reps: set({ hipShoot: 1.0 }) });
  raw2.settings.sumo = true;
  const r2 = computeResults(raw2, M);
  assert.ok(!ids(r2).includes('dl_hip_shoot'));
  assert.ok(r2.diag.warnings.some(w => w.id === 'sumo'));
});

test('硬舉：沒有姿勢 → 只有槓鈴的規則（中途停住、速度）', () => {
  const { raw } = makeDeadliftRaw({ fps: 30, poseless: true });
  const res = computeResults(raw, M);
  assert.equal(res.reps.length, 5);
  assert.ok(ids(res).includes('dl_hitch'));
  assert.ok(!ids(res).some(i => ['dl_hip_shoot', 'dl_bar_drift'].includes(i)));
  assert.ok(res.diag.warnings.some(w => w.id === 'no_pose'));
});

test('硬舉 CSV：多出硬舉的欄位，筆數等於下數', () => {
  const { res } = run(set({}));
  const lines = repsToCsv(res, { loadKg: 140 }).trim().split('\n').filter(l => !l.startsWith('#'));
  const head = lines[0].split(',');
  assert.ok(head.includes('hip_lead') && head.includes('hitch_s') && head.includes('bar_drift_cm'));
  assert.equal(lines.length - 1, res.reps.length);
  for (const l of lines.slice(1)) assert.equal(l.split(',').length, head.length);
});
