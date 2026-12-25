// 硬舉：合成資料（有真值）上的指標與每條規則（docs/lifts/SPEC.md 8.1）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDeadliftRaw } from '../../js/core/exercises/synth.js';
import { computeResults, repsToCsv } from '../../js/core/session.js';
import { MODULES, EXERCISES, legacyOf } from '../../js/core/exercises/index.js';
import { synthBarRaw } from './lifts-baseline-util.mjs';
import { makeDemoRaw } from '../../js/core/demo.js';
// 測完整實作（不論上線分級）
const M = { module: MODULES.deadlift };

const base = { up: 1.1, down: 1.3, top: 0.6, floor: 1.0, hipShoot: 0, barFwd: 0.02, drift: 0.01 };
const set = (o, n = 5) => Array.from({ length: n }, () => ({ ...base, ...o }));
const run = (reps, opts = {}) => { const { raw, truth } = makeDeadliftRaw({ fps: 30, reps, ...opts }); return { res: computeResults(raw, M), truth, raw }; };
const ids = (res) => [...res.diag.main, ...res.diag.notes].map(i => i.id);

for (const fps of [30, 60]) {
  test(`硬舉 5 下（含一下中途停住）@${fps} fps：下數、髖先起、起槓角度、飄離`, () => {
    const { raw, truth } = makeDeadliftRaw({ fps });
    const res = computeResults(raw, M);
    assert.equal(res.reps.length, 5);
    res.reps.forEach((r, i) => {
      const t = truth[i], p = res.poseReps[i];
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

// 平均速度的定義和舊版相同（review F1）：存下的負荷–速度紀錄不能因為換版而變。
// 修正後的起訖點另外存（tStartRefined／tEndRefined／mvRefined），不取代 mv。準確度見 docs/lifts/TEST_REPORT.md（兩種合成剖面都量過）。
test('硬舉的平均速度、時間、峰值、行程和舊版的切分逐位相同', () => {
  const legacy = { module: legacyOf(MODULES.deadlift) };
  const cases = [synthBarRaw('deadlift', 30), synthBarRaw('deadlift', 60), (() => { const r = makeDemoRaw(); r.settings.exercise = 'deadlift'; return r; })(), makeDeadliftRaw({ fps: 30, reps: set({}) }).raw];
  for (const raw of cases) {
    const a = computeResults(raw, M), b = computeResults(raw, legacy);
    assert.equal(a.reps.length, b.reps.length);
    a.reps.forEach((r, i) => { for (const k of ['tStart', 'tEnd', 'duration', 'mv', 'mpv', 'pv', 'rom', 'timeToPeak']) assert.equal(r[k], b.reps[i][k], `${k} rep ${i + 1}`); });
    assert.deepEqual(a.summary, b.summary);
    // 修正後的值只另外存，在原本的一下之內
    for (const r of a.reps) if (Number.isFinite(r.tStartRefined)) assert.ok(r.tStartRefined >= r.tStart - 1e-9 && r.tEndRefined <= r.tEnd + 1e-9 && r.tEndRefined > r.tStartRefined && r.mvRefined >= r.mv - 1e-9);
  }
});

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

// ---------- 上線的樣子（EXERCISES.deadlift，「只給數字」）：拒絕規則照樣跑（review F3） ----------
const SHIP = { module: EXERCISES.deadlift };
const shipCsv = (res) => { const lines = repsToCsv(res).trim().split('\n').filter(l => !l.startsWith('#')); const head = lines[0].split(','); return lines.slice(1).map(l => Object.fromEntries(l.split(',').map((v, i) => [head[i], v]))); };

test('只給數字：腿看不清楚 → 姿勢數字拿掉（CSV 空白）並說明', () => {
  const { raw } = makeDeadliftRaw({ fps: 30, reps: set({}) });
  for (const f of raw.frames) for (const i of [23, 24, 25, 26, 27, 28]) f.lm[i][3] = 0.2;
  const res = computeResults(raw, SHIP);
  assert.equal(res.diag.judged.pose, false);
  assert.ok(res.diag.warnings.some(w => w.id === 'pose_vis'));
  for (const row of shipCsv(res)) { assert.equal(row.hip_start_deg, ''); assert.equal(row.hip_lead, ''); assert.equal(row.lock_knee_deg, ''); }
});

test('只給數字：鏡頭在動、無法補償 → 飄離拿掉並說明', () => {
  const { raw } = makeDeadliftRaw({ fps: 30, reps: set({}) });
  const res0 = computeResults(raw, SHIP);
  const moving = { known: true, moving: true, compensated: false, reliable: false };
  const d = EXERCISES.deadlift.diagnose(res0.reps, res0.poseReps, { hasBar: true, view: res0.view, summary: res0.summary, frames: raw.frames, camera: moving });
  assert.equal(d.judged.path, false);
  assert.equal(d.judged.pose, true);
  assert.ok(d.warnings.some(w => w.id === 'camera_path'));
});

test('只給數字：槓片橢圓推估偏 40° → 姿勢與飄離都拿掉，提醒引用的是 40°', () => {
  const { raw } = makeDeadliftRaw({ fps: 30, reps: set({}) });
  raw.bar.ellipse = { q: 0.77, yawDeg: 40, a: 31, b: 40, cx: 0, cy: 0 };
  const res = computeResults(raw, SHIP);
  assert.equal(res.diag.judged.pose, false); assert.equal(res.diag.judged.path, false);
  assert.ok(res.diag.warnings.some(w => w.id === 'view' && w.text.includes('40°')), JSON.stringify(res.diag.warnings.map(w => w.text)));
  for (const row of shipCsv(res)) assert.equal(row.bar_drift_cm, '');
});

test('只給數字：勾選相撲站姿 → 姿勢數字拿掉並說明；勾選框照樣顯示', () => {
  const { raw } = makeDeadliftRaw({ fps: 30, reps: set({}) });
  raw.settings.sumo = true;
  const res = computeResults(raw, SHIP);
  assert.equal(res.diag.judged.pose, false);
  assert.ok(res.diag.warnings.some(w => w.id === 'sumo'));
  assert.equal(EXERCISES.deadlift.capabilities.sumo, true);
});

// 第 2 輪審查 R2-1：中途停住的那一下，次數、平均速度、速度流失也要和舊版相同；整下的數字只另存
test('中途停住：次數、每下平均速度、速度流失和舊版相同；停住的那一下標出來，整下的數字另存在 hitchWhole', () => {
  const legacy = { module: legacyOf(MODULES.deadlift) };
  for (const [fps, seed] of [[30, 11], [30, 5], [60, 11], [60, 77]]) {
    const { raw } = makeDeadliftRaw({ fps, seed });
    for (const mod of [SHIP, M]) {
      const a = computeResults(raw, mod), b = computeResults(raw, legacy);
      assert.equal(a.reps.length, b.reps.length, `${fps}/${seed}`);
      a.reps.forEach((r, i) => { for (const k of ['tStart', 'tEnd', 'duration', 'mv', 'mpv', 'pv', 'rom']) assert.equal(r[k], b.reps[i][k], `${fps}/${seed} ${k} rep ${i + 1}`); });
      assert.deepEqual(a.summary, b.summary);
      const h = a.reps[4];
      assert.ok(h.hitchWhole && h.hitchSec > 0.08, `${fps}/${seed} hitch marked`);
      assert.ok(h.hitchWhole.mv < h.mv && h.hitchWhole.tStart < h.tStart && h.hitchWhole.tEnd === h.tEnd);
      assert.ok(a.reps.slice(0, 4).every(r => !r.hitchWhole));
    }
    const res = computeResults(raw, SHIP);
    assert.ok(res.diag.warnings.some(w => w.id === 'hitch_note' && w.text.includes('第 5 下')));
    const row = repsToCsv(res).trim().split('\n').filter(l => !l.startsWith('#'));
    const head = row[0].split(','), last = row[row.length - 1].split(',');
    assert.ok(Number(last[head.indexOf('hitch_whole_mean_velocity_m_s')]) > 0);
  }
});
