// 短跑 v2 的三種模式（docs/sprint/SPEC_V2.md 第 2 節、4.7 的 flyzone 一列）。合成資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS } from './sprint-mutation-p2.mjs';
import { MODES } from '../../js/sports/sprint/modes.js';
import { synthCalib, heightFor } from '../../js/sports/sprint/synth-calib.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';

const copy = { load: (f) => import(`../../js/sports/sprint/${f}`) };
for (const [name, fn] of CHECKS.filter(([n]) => /modeRefusal/.test(n))) test(`sprint 模式：${name}`, () => fn(copy));

test('sprint 模式：需求表', () => {
  assert.deepEqual(Object.keys(MODES), ['start', 'flyzone', 'pass']);
  for (const [id, m] of Object.entries(MODES)) assert.ok(m.id === id && m.name && m.footage && m.measures && m.marks[0] === 0);
  assert.deepEqual([MODES.start.longSide, MODES.flyzone.longSide, MODES.pass.longSide], [1280, 1920, 1280]);
  assert.ok(MODES.flyzone.needsMarkers && !MODES.flyzone.heightOk && MODES.pass.heightOk);
});
test('sprint 模式：飛行區走完整流程，拒絕時建議途中跑、沒有數字；同一支影片改用途中跑就過', () => {
  const d = synthCalib({ mode: 'fly', fps: 120, steps: 7, marks: [0, 10], place: 'b', camDist: 12, camX: 5, xFly0: -0.8, width: 1920, height: 1080 });
  const go = (mode, a = {}) => analyzeSprintV2(d.frames, { mode, markers: d.markers, width: 1920, tier: 'full', ...a });
  const ok = go('flyzone'); assert.ok(ok.ok && ok.calib.D.source === 'lines');
  // 標記項與平面項合起來 < 3 %（原本比的是總和；第一輪審查第 14 項之後，2 個標記的透視項固定照 σ_ψ ≥ 3° 算，總和變大）
  const { marker, plane, persp } = ok.calib.parts, sum = Math.hypot(marker, plane, persp); assert.ok(Math.hypot(marker, plane) < 0.03 && persp > 0.03 && Math.abs(ok.quality.scaleRel - sum) < 1e-9 && sum < 0.08, JSON.stringify(ok.calib.parts));
  for (const [a, id] of [[{ markers: null }, 'fly_markers'], [{ markers: null, heightM: heightFor(0.77) }, 'fly_markers'], [{ wide: true }, 'fly_scale']]) {
    const r = go('flyzone', a);
    assert.ok(!r.ok && r.refused.id === id && r.refused.suggest === 'pass' && r.refused.text.includes('途中跑') && r.summary === null && r.steps.length === 0);
    assert.ok(go('pass', a).ok);
  }
});
