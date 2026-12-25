// 追蹤器的快速移動：一個以 2.5 m/s 上升的槓片（docs/lifts/SPEC.md 8.1）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScene, renderFrame } from '../synth.mjs';
import { createPlateTracker } from '../../js/core/ncc.js';
import { EXERCISES } from '../../js/core/exercises/index.js';

function run(fps, searchR) {
  const w = 360, h = 520, r = 40, pxPerM = 2 * r / 0.45;
  const scene = makeScene({ w, h, style: 'dark', clutter: 10, posts: [0.1], seed: 3 });
  // min-jerk 上升 1.2 m、0.9 秒 → 峰值速度 1.875 × 1.2 / 0.9 = 2.5 m/s
  const mj = u => (u <= 0 ? 0 : u >= 1 ? 1 : u ** 3 * (10 - 15 * u + 6 * u * u));
  const pos = t => 1.2 * mj((t - 0.3) / 0.9), vel = t => { const u = (t - 0.3) / 0.9; return u <= 0 || u >= 1 ? 0 : 1.2 / 0.9 * 30 * u * u * (1 - u) * (1 - u); };
  const cx = w * 0.5, cy0 = h - 60;
  const n = Math.round(1.6 * fps);
  let tracker = null, ok = 0, err = 0;
  for (let i = 0; i < n; i++) {
    const t = i / fps, cy = cy0 - pos(t) * pxPerM;
    const gray = renderFrame(scene, { cx, cy, r, blurY: -vel(t) * pxPerM * 0.5 / fps, noise: 3 });
    if (!tracker) { tracker = createPlateTracker(gray, w, h, { cx, cy, r }, searchR ? { search: Math.max(12, searchR * r) } : {}); ok++; continue; }
    const q = tracker.track(gray, w, h, null, null);
    if (q.found && q.conf >= 0.3 && Math.hypot(q.cx - cx, q.cy - cy) < r * 0.15) ok++;
    if (q.found) err = Math.max(err, Math.hypot(q.cx - cx, q.cy - cy));
  }
  return { pct: ok / n, err };
}

for (const fps of [30, 60]) {
  test(`追蹤：槓片以 2.5 m/s 上升 @${fps} fps，奧舉的搜尋範圍（0.8 × 半徑）追蹤率 ≥ 95%`, () => {
    const r = run(fps, EXERCISES.snatch.tracker.searchR);
    assert.ok(r.pct >= 0.95, JSON.stringify(r));
  });
}
