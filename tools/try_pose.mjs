// 用姿勢資料檔檢查姿勢指標與無槓模式：node tools/try_pose.mjs <pose.json> [身高m]
import fs from 'node:fs';
import { analyzeView, poseSeries, repPoseMetrics, shoulderProxySamples, mPerPxFromHeight } from '../js/core/pose-metrics.js';
import { buildKinematics, detectReps, summarizeSet } from '../js/core/reps.js';
import { diagnoseSquat } from '../js/core/diagnose.js';
for (const file of process.argv.slice(2).filter(a => a.endsWith('.json'))) {
  const pose = JSON.parse(fs.readFileSync(file, 'utf8'));
  const frames = pose.frames;
  const view = analyzeView(frames);
  const mpp = mPerPxFromHeight(frames, 1.72);
  const k = buildKinematics(shoulderProxySamples(frames, view), { mPerPx: mpp });
  const reps = detectReps(k, { minRomM: 0.12 });
  const series = poseSeries(frames, view);
  const pm = repPoseMetrics(series, reps);
  const sum = summarizeSet(reps);
  const d = diagnoseSquat(reps, pm, { hasBar: false, view, summary: sum, scaleSource: 'height' });
  console.log(`\n${file.split('/').pop()}  side=${view.side} facing=${view.facing} yaw≈${view.yawDeg.toFixed(0)}° (${view.level}) reps=${reps.length}`);
  reps.forEach((r, i) => { const p = pm[i]; console.log(`  #${r.index} t=${r.tStart.toFixed(2)}-${r.tEnd.toFixed(2)} rom=${(r.rom * 100).toFixed(0)}cm mv=${r.mv.toFixed(2)} pv=${r.pv.toFixed(2)} | thigh=${p?.thighAtBottom.toFixed(0)}° knee=${p?.kneeMin.toFixed(0)}° hip=${p?.hipMin.toFixed(0)}° trunk@btm=${p?.trunkAtBottom.toFixed(0)}° trunkRise=${p?.trunkRiseEarly.toFixed(1)}° hipLead=${p?.hipLead.toFixed(2)}`); });
  console.log('  main:', d.main.map(i => i.title + '[' + i.reps + ']').join(' | ') || '-', ' notes:', d.notes.map(i => i.title).join(' | ') || '-', ' good:', d.good.map(i => i.title).join(' | ') || '-');
}
