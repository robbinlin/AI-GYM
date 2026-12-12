// 模擬瀏覽器預掃：抽 N 格（分析 960、偵測 1280）→ autoPlate。
// node tools/try_auto.mjs <影片> <pose.json> [N] [輸出圖] [exercise]
import { grayFrames, saveDebug } from './frames.mjs';
import { autoPlate } from '../js/core/plate-init.js';
import { bodyHeightPx } from '../js/core/pose-metrics.js';
import { loadPose, poseAt } from './pose_util.mjs';
const [file, poseFile, nArg, out, exercise = 'squat'] = process.argv.slice(2);
const N = Number(nArg || 12);
const pose = loadPose(poseFile);
const dur = pose.frames[pose.frames.length - 1].t;
const samples = [];
let W, H;
const HI = Number(process.env.HI || 1280);
const hiGrays = []; let hW, hH;
for (let i = 0; i < N; i++) {
  const t = (i / (N - 1)) * Math.max(0, dur - 0.05);
  for await (const g of grayFrames(file, { maxSide: 960, start: Math.max(0, t - 0.001), duration: 0.2 })) {
    W = g.w; H = g.h;
    const pf = poseAt(pose, t);
    const k = g.w / pose.width;
    samples.push({ t, gray: g.gray, lm: pf ? pf.lm.map(p => [p[0] * k, p[1] * k, p[2], p[3]]) : null });
    break;
  }
  for await (const g of grayFrames(file, { maxSide: HI, start: Math.max(0, t - 0.001), duration: 0.2 })) { hW = g.w; hH = g.h; hiGrays.push(g.gray); break; }
}
const prep = { W, H, samples, exercise, bodyH: bodyHeightPx(samples.filter(s => s.lm)), hi: { W: hW, H: hH, k: hW / W, grays: hiGrays } };
const t0 = performance.now();
const r = autoPlate(prep, { debug: !!process.env.DEBUG });
console.log(file.split('/').pop(), `N=${N}`, r ? `FOUND (${r.cx.toFixed(0)},${r.cy.toFixed(0)}) r=${r.r.toFixed(1)} sample=${r.sampleIndex} support=${r.support}/${r.sampled} cov=${r.coverage.toFixed(2)} chain=${Object.keys(r.perSample).length}` : 'not found', `${(performance.now() - t0).toFixed(0)}ms bodyH=${prep.bodyH.toFixed(0)} r/bodyH=${r ? (r.r / prep.bodyH).toFixed(3) : '-'}`);
if (out && r) saveDebug(out, samples[r.sampleIndex].gray, W, H, [{ type: 'circle', cx: r.cx, cy: r.cy, r: r.r, color: [255, 40, 40] }]);
