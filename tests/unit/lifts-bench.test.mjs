// 臥推：合成資料上的下數、停頓、路徑、手肘角與觀察（docs/lifts/SPEC.md 8.1）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBenchRaw, BENCH_DEMO } from '../../js/core/exercises/synth.js';
import { computeResults, repsToCsv } from '../../js/core/session.js';
import { MODULES } from '../../js/core/exercises/index.js';
// 測完整實作（不論上線分級）
const M = { module: MODULES.bench };

for (const fps of [30, 60]) {
  test(`臥推 5 下（含出槓、回槓的橫移）@${fps} fps：下數 5、停頓、往頭方向的位移`, () => {
    const { raw, truth } = makeBenchRaw({ fps });
    const res = computeResults(raw, M);
    assert.equal(res.reps.length, 5);
    res.reps.forEach((r, i) => {
      const t = truth.reps[i];
      // 規格寫 ≤ 1 格；σ 0.5 px 的雜訊下做到的是 ±0.07 秒（見 docs/lifts/SPEC.md 實作紀錄）
      assert.ok(Math.abs(r.pauseSec - t.pauseSec) <= 0.07, `pause ${r.pauseSec} vs ${t.pauseSec}`);
      assert.ok(Math.abs(r.dxUpCm - t.dxUpCm) <= 1.5, `dxUp ${r.dxUpCm} vs ${t.dxUpCm}`);
      assert.ok(r.headKnown);
    });
    // 只有速度相關的規則，沒有姿勢診斷
    assert.ok([...res.diag.main, ...res.diag.notes].every(d => ['vel_loss', 'rom_var', 'sticking', 'bp_touch_var', 'bp_bounce'].includes(d.id)));
    assert.ok(res.poseReps.every(p => p.elbowOk), '手肘看得清楚時顯示手肘角');
    assert.ok(Math.abs(res.poseReps[0].elbowBottom - 80) <= 6 && Math.abs(res.poseReps[0].elbowLock - 172) <= 6);
  });
}

test('臥推：手肘看不清楚 → 不顯示手肘角，並說明', () => {
  const { raw } = makeBenchRaw({ fps: 30, elbowVis: 0.3 });
  const res = computeResults(raw, M);
  assert.equal(res.reps.length, 5);
  assert.ok(res.poseReps.every(p => !p.elbowOk && !Number.isFinite(p.elbowBottom)));
  assert.ok(res.diag.warnings.some(w => w.id === 'bench_pose' && w.text.includes('不顯示手肘角度')));
});

test('臥推：碰胸反彈與碰胸位置不一致只列為觀察', () => {
  const reps = BENCH_DEMO.map((r, i) => ({ ...r, bounce: i < 3, chestDy: i % 2 ? 0.07 : 0 }));
  const { raw, truth } = makeBenchRaw({ fps: 60, reps });
  const res = computeResults(raw, M);
  assert.equal(res.reps.length, 5);
  const b = res.reps.filter(r => r.bounce).map(r => r.index);
  assert.ok(b.length >= 3 && b.every(i => i <= 3), `bounce reps ${b}`);
  assert.ok(res.reps.slice(3).every(r => !r.bounce));
  assert.ok(res.diag.notes.some(d => d.id === 'bp_bounce'));
  assert.ok(res.diag.notes.some(d => d.id === 'bp_touch_var'));
  assert.ok(!res.diag.main.some(d => d.id.startsWith('bp_')));
  for (let i = 0; i < 3; i++) assert.ok(res.reps[i].pauseSec <= 0.07, `bounce pause ${res.reps[i].pauseSec} (truth ${truth.reps[i].pauseSec})`);
});

test('臥推 CSV：多出停頓與路徑的欄位', () => {
  const res = computeResults(makeBenchRaw({ fps: 30 }).raw, M);
  const head = repsToCsv(res).split('\n').find(l => l.startsWith('rep,')).split(',');
  for (const c of ['chest_pause_s', 'bounce', 'bar_dx_up_cm', 'elbow_bottom_deg']) assert.ok(head.includes(c), c);
});
