import { synthFrames, makeTrajectory } from './synth.mjs';
import { detectPlates } from '../js/core/plate.js';
import { createPlateTracker } from '../js/core/ncc.js';
const REPS = [{ depth: 0.55, down: 1.3, pause: 0.10, up: 0.75 }, { depth: 0.55, down: 1.3, pause: 0.10, up: 0.85 }];
const extra = JSON.parse(process.argv[2] || '{}');
const cfg = { w: 1280, h: 720, fps: 30, rPx: 100, plateM: 0.45, reps: REPS, style: 'dark', noise: 3, shutter: 0.5, rotate: 0.15, seed: 7, ...extra };
cfg.traj = makeTrajectory({ reps: cfg.reps, driftX: 0.02 });
let trk = null, i = 0, shown = 0;
for (const fr of synthFrames(cfg)) {
  if (!trk) { const c = detectPlates(fr.gray, fr.w, fr.h, { hint: { x: fr.truth.cx + 40, y: fr.truth.cy - 30 }, hintReach: 250, hintSigma: 120, rMin: 50, rMax: 180 })[0]; console.log('init', c.cx.toFixed(1), c.cy.toFixed(1), c.r.toFixed(1), 'truth', fr.truth.cx.toFixed(1), fr.truth.cy.toFixed(1), 'rings', c.rings.map(r => r.toFixed(0)).join(',')); trk = createPlateTracker(fr.gray, fr.w, fr.h, c); continue; }
  const r = trk.track(fr.gray, fr.w, fr.h); i++;
  const e = Math.hypot(r.cx - fr.truth.cx, r.cy - fr.truth.cy);
  if ((e > 3 || r.mode === "flow" || r.mode === "lost") && shown < 6) { shown++; console.log(i, 't', fr.t.toFixed(2), r.mode, 'conf', r.conf.toFixed(2), 'err', e.toFixed(1), 'truth', fr.truth.cx.toFixed(0), fr.truth.cy.toFixed(0), 'v', trk.state.vx.toFixed(1), trk.state.vy.toFixed(1)); }
}
