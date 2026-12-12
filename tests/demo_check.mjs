import { makeDemoRaw } from '../js/core/demo.js';
import { computeResults, repsToCsv } from '../js/core/session.js';
const raw = makeDemoRaw();
const r = computeResults(raw);
if (!r.ok) { console.log('FAIL', r.error); process.exit(1); }
console.log('frames', raw.frames.length, 'view', r.view.side, r.view.facing, r.view.yawDeg.toFixed(0), r.view.level, 'reps', r.reps.length, 'loss', r.summary.lossFromBestPct.toFixed(0) + '%');
r.reps.forEach((q, i) => { const p = r.poseReps[i]; console.log(`#${q.index} mv=${q.mv.toFixed(2)} mpv=${q.mpv.toFixed(2)} pv=${q.pv.toFixed(2)} rom=${(q.rom * 100).toFixed(0)} dur=${q.duration.toFixed(2)} ecc=${q.ecc?.duration.toFixed(2)} xr=${(q.xRange * 100).toFixed(1)} | thigh=${p.thighAtBottom.toFixed(0)} knee=${p.kneeMin.toFixed(0)} trunkB=${p.trunkAtBottom.toFixed(0)} rise=${p.trunkRiseEarly.toFixed(1)} lead=${p.hipLead.toFixed(2)} barFwd=${(p.barVsFootMaxFwd * 100).toFixed(1)}`); });
for (const g of ['main', 'notes', 'good', 'warnings']) console.log(g + ':', r.diag[g].map(i => i.title + (i.reps ? '[' + i.reps + ']' : '')).join(' | ') || '-');
console.log(r.diag.main.map(i => i.data).join('\n'));
console.log('problems', r.problems);
console.log(repsToCsv(r, { loadKg: 100 }).split('\n').slice(0, 9).join('\n'));
