// 只測運動學（不經影像）：真值位置加上追蹤等級的雜訊，看不同平滑視窗下 MV/PV 誤差。
import { makeTrajectory } from './synth.mjs';
import { buildKinematics, detectReps } from '../js/core/reps.js';
const REPS = [{ depth: 0.55, down: 1.3, pause: 0.1, up: 0.75 }, { depth: 0.55, down: 1.3, pause: 0.1, up: 0.85 }, { depth: 0.54, down: 1.4, pause: 0.15, up: 1.0 }, { depth: 0.53, down: 1.4, pause: 0.2, up: 1.25 }, { depth: 0.52, down: 1.5, pause: 0.25, up: 1.6 }, { depth: 0.5, down: 1.5, pause: 0.3, up: 2.4 }];
const traj = makeTrajectory({ reps: REPS });
let seed = 3; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.73;
for (const fps of [24, 30, 60, 120]) for (const smoothSec of [0.2, 0.25, 0.3]) for (const noiseMm of [0.5, 1.5, 3]) {
  const acc = { mv: [], pv: [], mvp: [], pvp: [] };
  for (let trial = 0; trial < 20; trial++) {
    const samples = [];
    for (let i = 0; i < traj.total * fps; i++) { const t = i / fps; samples.push({ t, x: 0, y: -(traj.pos(t) * 1000 + gauss() * noiseMm) }); }
    const k = buildKinematics(samples, { mPerPx: 0.001, smoothSec });
    const reps = detectReps(k);
    traj.truth.forEach(tr => { const r = reps.find(q => Math.abs(q.tStart - tr.tStart) < 0.4); if (r) { acc.mv.push(Math.abs(r.mv - tr.mv)); acc.pv.push(Math.abs(r.pv - tr.pv)); acc.mvp.push((r.mv - tr.mv) / tr.mv * 100); acc.pvp.push((r.pv - tr.pv) / tr.pv * 100); } });
  }
  const m = a => a.reduce((s, v) => s + v, 0) / a.length;
  console.log(`fps=${fps} smooth=${smoothSec}s noise=${noiseMm}mm  n=${acc.mv.length}/${20 * REPS.length}  MV MAE=${m(acc.mv).toFixed(4)} bias=${m(acc.mvp).toFixed(2)}% maxAbs=${Math.max(...acc.mvp.map(Math.abs)).toFixed(1)}%  PV MAE=${m(acc.pv).toFixed(4)} bias=${m(acc.pvp).toFixed(2)}% maxAbs=${Math.max(...acc.pvp.map(Math.abs)).toFixed(1)}%`);
}
