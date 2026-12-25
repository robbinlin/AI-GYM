// 硬舉平均速度和合成真值的誤差（docs/lifts/TEST_REPORT.md 第 1 節的表就是這支印的）。用法：node tools/e2e_lifts_accuracy.mjs
// 兩種合成剖面：tests/synth.mjs 的 min-jerk（synthBarRaw，雜訊種子 99）、exercises/synth.js 的「離地就有加速度」（makeDeadliftRaw，種子 11，σ 0.5 px，下面寫死的 5 下）。
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const R = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')).href + '/';
const { computeResults } = await import(R + 'js/core/session.js');
const { MODULES, EXERCISES } = await import(R + 'js/core/exercises/index.js');
const S = await import(R + 'js/core/exercises/synth.js');
const { synthBarRaw } = await import(R + 'tests/unit/lifts-baseline-util.mjs');
const { makeTrajectory } = await import(R + 'tests/synth.mjs');
const REPS = [{ depth: 0.55, down: 1.3, pause: 0.10, up: 0.75 }, { depth: 0.55, down: 1.3, pause: 0.10, up: 0.85 }, { depth: 0.54, down: 1.4, pause: 0.15, up: 1.00 }, { depth: 0.53, down: 1.4, pause: 0.20, up: 1.25 }, { depth: 0.52, down: 1.5, pause: 0.25, up: 1.60 }];
const truthMJ = makeTrajectory({ reps: REPS, driftX: 0.02 }).truth.map(t => t.mv);
const pct = (a, b) => ((a / b - 1) * 100).toFixed(1);
for (const fps of [30, 60]) {
  const res = computeResults(synthBarRaw('deadlift', fps), { module: EXERCISES.deadlift });
  console.log(`min-jerk ${fps}fps shipped:`, res.reps.map((r, i) => pct(r.mv, truthMJ[i])).join(' '), '| refined:', res.reps.map((r, i) => pct(r.mvRefined, truthMJ[i])).join(' '));
}
for (const fps of [30, 60]) {
  const base = { up: 1.1, down: 1.3, top: 0.6, floor: 1.0 };
  const { raw, truth } = S.makeDeadliftRaw({ fps, seed: 11, noisePx: 0.5, reps: [{ ...base, up: 0.9 }, base, { ...base, up: 1.3 }, { ...base, up: 1.6 }, { ...base, up: 2.0 }] });
  const res = computeResults(raw, { module: EXERCISES.deadlift });
  console.log(`const-accel ${fps}fps shipped:`, res.reps.map((r, i) => pct(r.mv, truth[i].mv)).join(' '), '| refined:', res.reps.map((r, i) => pct(r.mvRefined, truth[i].mv)).join(' '));
}
